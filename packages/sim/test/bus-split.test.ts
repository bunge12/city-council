// M6-09 (#1063): the bus in the split. A trip between two traffic zones may
// go by bus where a stop is in reach at both ends: the job searches the
// lines from each origin zone, offers the bus beside driving and walking,
// and puts each pair's riders on the hops and stops they ride.
//
// The towns are the commute town (commute-town.ts): homes on a grid, a
// 2 km avenue south to a grid of offices and shops, and nothing else, so
// every commute drives the avenue. Stops run down the avenue, which has bus
// lanes so a bus rides at free flow while the cars queue beside it.

import { beforeAll, describe, expect, it } from "vitest";
import { INLINE_JOBS, TIME_BALANCE, hashState, planPlaceBusStation, planPlaceStop, step, type SimState } from "../src/index";
import { placesAlong } from "../src/zoning/cells";
import { MODES, MODE_BUS, MODE_DRIVING } from "../src/traffic/modes";
import { MORNING_PEAK, TRAFFIC_PERIODS, trafficVolume } from "../src/traffic/traffic";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, assignmentInput, passOf, prepareAssignment, runAssignment } from "../src/traffic/assign";
import { CAR_UNITS, TRIP_CLASSES, tripZonesOf, type ClassTrips } from "../src/traffic/trips";
import { segmentTrips, tripPops } from "../src/traffic/routes";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { BusSearch, busNetworkOf, checkBusTrips, legHops } from "../src/transit/bus-trips";
import { runJob, type JobData, type JobRunner } from "../src/jobs/jobs";
import { cloneState } from "../src/state";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { roadTypeIndex } from "../src/roads/balance";
import { AVENUE_NORTH, AVENUE_SOUTH, GATE, commuteTown } from "./commute-town";
import { submit } from "./seen-ends";

const DAY = TIME_BALANCE.ticksPerDay;
const P = TRAFFIC_PERIODS;
const BUS = TRAFFIC_BALANCE.modes.bus;

let seq = 10_000;

/** Sends a command, steps until it applies, and fails if it was refused or dropped. */
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  expect(result, type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(seq);
}

function place(state: SimState, x: number, z: number): number {
  const plan = planPlaceStop(state, { x, z });
  if (!plan.ok) return expect.fail(`no stop at ${x},${z}: ${plan.reason}`);
  send(state, "PlaceStop", { x, z });
  return plan.plan.id;
}

/** Makes a line through `stops` and returns its id: the lowest free. */
function line(state: SimState, stops: number[], buses = 4): number {
  let id = 0;
  while (id < state.lines.made.length && (state.lines.made[id] ?? -1) >= 0) id++;
  send(state, "CreateLine", { stops });
  if (buses !== 1) send(state, "SetLineBuses", { line: id, buses });
  return id;
}

function days(state: SimState, n: number): void {
  for (let k = 0; k < n * DAY; k++) step(state);
}

/** The avenue's segments, from the homes to the workplaces. */
function avenue(state: SimState): number[] {
  const r = state.roads;
  const types = [roadTypeIndex("avenue"), roadTypeIndex("avenueBus")];
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(r); seg++) {
    if (isSegment(r, seg) && types.includes(r.segType[seg] ?? -1) && Math.abs((r.nodeX[r.segA[seg] ?? 0] ?? 0) - AVENUE_NORTH.x) < 1) out.push(seg);
  }
  return out;
}

/** Places a bus station for six lines on the avenue's lot whose stop stands nearest z = `z`, and returns its stop. */
function stationBeside(state: SimState, z: number): number {
  let best: { station: string; segment: number; side: number; place: number } | null = null;
  let bestD = Infinity;
  for (const segment of avenue(state)) {
    for (const side of [0, 1]) {
      for (let p = 0; p < placesAlong(state.roads, segment); p++) {
        const payload = { station: "busStation6", segment, side, place: p };
        const plan = planPlaceBusStation(state, payload);
        if (!plan.ok || plan.plan.refusal !== null) continue;
        const d = Math.abs(plan.plan.stop.z - z);
        if (d < bestD) {
          best = payload;
          bestD = d;
        }
      }
    }
  }
  if (best === null || bestD > 60) return expect.fail(`no lot for a station near z = ${z}`);
  const plan = planPlaceBusStation(state, best);
  if (!plan.ok) return expect.fail(plan.reason);
  send(state, "PlaceBusStation", best);
  return plan.plan.stop.id;
}

/** The avenue's busiest morning figure, cars both ways. */
function avenueMorning(state: SimState): number {
  let most = 0;
  for (const seg of avenue(state)) most = Math.max(most, trafficVolume(state, seg, MORNING_PEAK, 0) + trafficVolume(state, seg, MORNING_PEAK, 1));
  return most;
}

/** The city's trips a day by mode, in whole thousandths of a person, as the traffic keeps them. */
function tripsByMode(state: SimState): number[] {
  const out = new Array<number>(MODES.length).fill(0);
  const m = state.traffic.modeTrips;
  for (let i = 0; i < m.length; i++) out[i % MODES.length] = (out[i % MODES.length] ?? 0) + (m[i] ?? 0);
  return out;
}

/** The zones the bus trips start from, ascending. */
const trips = (state: SimState): number[] => {
  const out: number[] = [];
  for (let o = 0; o < TRAFFIC_ZONES; o++) if ((state.busTrips.first[o + 1] ?? 0) > (state.busTrips.first[o] ?? 0)) out.push(o);
  return out;
};

const busShare = (state: SimState): number => {
  const t = tripsByMode(state);
  return (t[MODE_BUS] ?? 0) / ((t[MODE_BUS] ?? 0) + (t[MODE_DRIVING] ?? 0));
};

const sum = (a: ArrayLike<number>): number => Array.from(a).reduce((x, y) => x + y, 0);

/** The stops a stop's figures by period add up to a day. */
const daily = (figures: Float64Array, stop: number): number => sum(figures.subarray(stop * P, stop * P + P));

/** Down the avenue every 380 m, from inside the homes' grid to inside the workplaces': eight stops, north to south. */
const STOP_Z = [1110, 1490, 1870, 2250, 2630, 3010, 3390, 3770];

interface Town {
  state: SimState;
  stops: number[];
}

/** The commute town zoned at `density`, the avenue given bus lanes, stops down it and three days run with no line. */
function busTown(density: number): Town {
  const state = commuteTown(density);
  send(state, "UpgradeRoad", { segments: avenue(state), type: "avenueBus" });
  expect(AVENUE_SOUTH.z).toBeLessThan(STOP_Z.at(-1) ?? 0);
  const stops = STOP_Z.map((z) => place(state, GATE.x, z));
  days(state, 3);
  return { state, stops };
}

let jammed: Town;
let sparse: Town;

beforeAll(() => {
  jammed = busTown(3);
  sparse = busTown(1);
}, 600_000);

describe("the bus in the split (M6-09)", () => {
  it("takes riders onto a line beside a jammed road, and the road's morning volume falls", () => {
    const none = cloneState(jammed.state);
    days(none, 3);
    expect(tripsByMode(none)[MODE_BUS]).toBe(0);
    const ridden = cloneState(jammed.state);
    line(ridden, jammed.stops);
    days(ridden, 3);
    expect(ridden.linePaths.riders[0]).toBeGreaterThan(0);
    // Most commuters leave their cars for the bus lane, and the avenue carries well under three quarters of its cars.
    expect(busShare(ridden)).toBeGreaterThan(0.5);
    expect(avenueMorning(ridden)).toBeLessThan(0.7 * avenueMorning(none));
  });

  it("takes far fewer riders onto the same line beside an empty road", () => {
    const busy = cloneState(jammed.state);
    line(busy, jammed.stops);
    days(busy, 3);
    const quiet = cloneState(sparse.state);
    line(quiet, sparse.stops);
    days(quiet, 3);
    expect(avenueMorning(quiet)).toBeLessThan(0.1 * avenueMorning(busy));
    expect(quiet.linePaths.riders[0]).toBeGreaterThan(0);
    expect(quiet.linePaths.riders[0] ?? 0).toBeLessThan(0.1 * (busy.linePaths.riders[0] ?? 0));
    expect(busShare(quiet)).toBeLessThan(0.5 * busShare(busy));
  });

  it("takes more riders onto a line with more buses, which waits less", () => {
    const few = cloneState(sparse.state);
    line(few, sparse.stops, 2);
    days(few, 3);
    const many = cloneState(sparse.state);
    line(many, sparse.stops, 8);
    days(many, 3);
    expect(many.linePaths.riders[0] ?? 0).toBeGreaterThan(1.3 * (few.linePaths.riders[0] ?? 0));
  });

  it("takes riders from homes on one line to jobs on another, changing at the stop both lines share, with no station", () => {
    const state = cloneState(jammed.state);
    const s = jammed.stops;
    const north = line(state, s.slice(0, 4));
    const south = line(state, s.slice(3));
    days(state, 3);
    expect(state.linePaths.riders[north]).toBeGreaterThan(0);
    expect(state.linePaths.riders[south]).toBeGreaterThan(0);
    // People board in the homes on the north line and leave in the workplaces on the south one.
    const trips = state.busTrips;
    let across = 0;
    for (let k = 0; k < trips.to.length; k++) if (s.indexOf(trips.board[k] ?? -1) < 3 && s.indexOf(trips.leave[k] ?? -1) > 3) across += trips.people[k] ?? 0;
    expect(across).toBeGreaterThan(0);
    // They change at the shared stop, onto the south line, and nowhere else.
    const shared = s[3] ?? -1;
    expect(daily(state.busTrips.stopChange, shared)).toBeGreaterThan(0);
    expect(sum(state.busTrips.stopChange)).toBe(daily(state.busTrips.stopChange, shared));
  });

  it("takes riders from one line to another whose stop is 100 m away, walking between them, with no station", () => {
    const state = cloneState(jammed.state);
    const s = jammed.stops;
    const near = place(state, GATE.x, (STOP_Z[3] ?? 0) + 100);
    const north = line(state, s.slice(0, 4));
    const south = line(state, [near, ...s.slice(4)]);
    expect(BUS.transferMetres.value).toBeGreaterThanOrEqual(100);
    days(state, 3);
    expect(state.linePaths.riders[north]).toBeGreaterThan(0);
    expect(state.linePaths.riders[south]).toBeGreaterThan(0);
    // The south line calls at no stop of the north line's: those who change walk between the two, onto the south line on the way to work and onto the north one on the way home, and change nowhere else.
    const changes = state.busTrips.stopChange;
    expect(daily(changes, near)).toBeGreaterThan(0);
    expect(daily(changes, s[3] ?? -1)).toBeGreaterThan(0);
    expect(sum(changes)).toBe(daily(changes, near) + daily(changes, s[3] ?? -1));
  });

  it("carries more riders from one line to another where they meet at a bus station than where they meet at two kerb stops 100 m apart (#1079)", () => {
    const s = jammed.stops;
    // People who board on the north line in the homes and leave the south line in the workplaces.
    const through = (state: SimState): number => {
      const t = state.busTrips;
      let n = 0;
      for (let k = 0; k < t.to.length; k++) if (s.slice(0, 3).includes(t.board[k] ?? -1) && s.slice(4).includes(t.leave[k] ?? -1)) n += t.people[k] ?? 0;
      return n;
    };
    const kerbs = cloneState(jammed.state);
    const near = place(kerbs, GATE.x, (STOP_Z[3] ?? 0) + 100);
    line(kerbs, s.slice(0, 4));
    line(kerbs, [near, ...s.slice(4)]);
    days(kerbs, 3);
    const station = cloneState(jammed.state);
    const stop = stationBeside(station, STOP_Z[3] ?? 0);
    line(station, [...s.slice(0, 3), stop]);
    line(station, [stop, ...s.slice(4)]);
    days(station, 3);
    expect(through(kerbs)).toBeGreaterThan(0);
    expect(through(station)).toBeGreaterThan(through(kerbs));
    // They change inside the station, with no walk.
    expect(daily(station.busTrips.stopChange, stop)).toBeGreaterThan(0);
    expect(sum(station.busTrips.stopChange)).toBe(daily(station.busTrips.stopChange, stop));
  });

  it("takes a trip that needs a change less than a direct one of the same ride, and changes no more than mostChanges times", () => {
    const direct = cloneState(jammed.state);
    line(direct, jammed.stops);
    days(direct, 3);
    const changing = cloneState(jammed.state);
    line(changing, jammed.stops.slice(0, 4));
    line(changing, jammed.stops.slice(3));
    days(changing, 3);
    const byBus = (state: SimState) => tripsByMode(state)[MODE_BUS] ?? 0;
    expect(byBus(changing)).toBeGreaterThan(0);
    expect(byBus(changing)).toBeLessThan(byBus(direct));

    // Four lines end to end down the avenue: a rider from the first to the last needs three changes, one more than allowed.
    expect(BUS.mostChanges.value).toBe(2);
    const chain = cloneState(jammed.state);
    const s = jammed.stops;
    for (const part of [s.slice(0, 3), s.slice(2, 5), s.slice(4, 7), s.slice(6)]) line(chain, part);
    days(chain, 3);
    const input = assignmentInput(chain);
    const net = busNetworkOf(input, chain.linePaths, tripZonesOf(input));
    if (!net) return expect.fail("no bus network");
    const search = new BusSearch(net);
    let reached = 0;
    let most = 0;
    const firstStop = net.zoneStops;
    let fromFirst = -1;
    for (let o = 0; o < TRAFFIC_ZONES; o++) {
      if ((firstStop.first[o] ?? 0) === (firstStop.first[o + 1] ?? 0)) continue;
      search.from(o);
      for (let d = 0; d < TRAFFIC_ZONES; d++) {
        const legs = search.legsTo(d);
        if (legs.length === 0) continue;
        reached++;
        most = Math.max(most, legs.length);
      }
      // A zone whose only stop is the first.
      const only = firstStop.id.subarray(firstStop.first[o] ?? 0, firstStop.first[o + 1] ?? 0);
      if (only.length === 1 && only[0] === s[0]) fromFirst = o;
    }
    expect(reached).toBeGreaterThan(0);
    expect(most).toBe(BUS.mostChanges.value + 1);
    // From a zone that reaches only the first stop, no zone reaching only the last is reached.
    if (fromFirst >= 0) {
      search.from(fromFirst);
      for (let d = 0; d < TRAFFIC_ZONES; d++) {
        const only = firstStop.id.subarray(firstStop.first[d] ?? 0, firstStop.first[d + 1] ?? 0);
        if (only.length === 1 && only[0] === s[7]) expect(search.legsTo(d)).toEqual([]);
      }
    }
  });

  it("puts each pair's riders on every hop it rides: the hops add up to the trips by bus exactly", () => {
    const state = cloneState(jammed.state);
    const s = jammed.stops;
    line(state, s.slice(0, 4));
    line(state, s.slice(3));
    days(state, 3);
    const trips = state.busTrips;
    const paths = state.linePaths;
    // Each rider boards once and leaves once: the stops add up to the pairs, and the pairs to the city's trips by bus.
    expect(sum(trips.people)).toBe(tripsByMode(state)[MODE_BUS]);
    expect(sum(trips.stopBoard)).toBe(sum(trips.people));
    expect(sum(trips.stopLeave)).toBe(sum(trips.people));
    // A line's riders are those who board it, first or after a change.
    expect(sum(paths.riders)).toBe(sum(trips.stopBoard) + sum(trips.stopChange));
    // Each pair's people on each hop of each line they ride, by the job's own search: the hops' riders over a day.
    const input = assignmentInput(state);
    const net = busNetworkOf(input, paths, tripZonesOf(input));
    if (!net) return expect.fail("no bus network");
    const search = new BusSearch(net);
    const expected = new Float64Array(paths.hopTime.length / P);
    for (let o = 0; o < TRAFFIC_ZONES; o++) {
      for (let k = trips.first[o] ?? 0; k < (trips.first[o + 1] ?? 0); k++) {
        search.from(o);
        const legs = search.legsTo(trips.to[k] ?? 0);
        expect(legs.length).toBeGreaterThan(0);
        for (const leg of legs) for (const h of legHops(net, leg)) expected[h] = (expected[h] ?? 0) + (trips.people[k] ?? 0);
      }
    }
    const landed = new Float64Array(expected.length);
    for (let h = 0; h < landed.length; h++) landed[h] = daily(paths.hopRiders, h);
    expect(Array.from(landed)).toEqual(Array.from(expected));
    expect(sum(landed)).toBeGreaterThan(0);
  });

  it("holds each line's riders within a tenth from one day to the next after the first ten, in a town left alone for thirty days", () => {
    const state = cloneState(sparse.state);
    const s = sparse.stops;
    line(state, s.slice(0, 4));
    line(state, s.slice(3));
    const riders: number[][] = [];
    for (let day = 0; day < 30; day++) {
      days(state, 1);
      riders.push(Array.from(state.linePaths.riders));
    }
    for (let day = 11; day < 30; day++) {
      for (let l = 0; l < 2; l++) {
        const was = riders[day - 1]?.[l] ?? 0;
        const now = riders[day]?.[l] ?? 0;
        expect(was, `line ${l} day ${day}`).toBeGreaterThan(0);
        expect(Math.abs(now - was), `line ${l} day ${day}`).toBeLessThanOrEqual(0.1 * was);
      }
    }
  });

  it("keeps no riders on a line whose stops changed while the job ran, only the path it had", () => {
    const state = cloneState(jammed.state);
    const s = jammed.stops;
    const changed = line(state, s);
    days(state, 3);
    expect(state.linePaths.riders[changed]).toBeGreaterThan(0);
    const hops = state.linePaths.hopCount[changed];
    // A job starts, then the line loses its last stop while it runs: the job's riders are for the line as it was.
    const input = assignmentInput(state);
    send(state, "SetLineStops", { line: changed, stops: s.slice(0, -1) });
    applyAssignment(state, runAssignment(input));
    expect(state.linePaths.hopCount[changed]).toBe(hops);
    expect(state.linePaths.riders[changed]).toBe(0);
    expect(sum(state.linePaths.hopRiders)).toBe(0);
    expect(sum(state.busTrips.people)).toBeGreaterThan(0);
  });

  it("refuses bus trips whose pairs name a stop past the stops' figures", () => {
    const state = cloneState(jammed.state);
    line(state, jammed.stops);
    days(state, 3);
    const trips = state.busTrips;
    expect(checkBusTrips(trips)).toBeNull();
    const board = trips.board.slice();
    board[0] = trips.stopBoard.length / P;
    expect(checkBusTrips({ ...trips, board })).toMatch(/malformed stop/);
  });

  it("answers the trip questions on the same table the job built, with the bus in it", () => {
    const state = cloneState(jammed.state);
    line(state, jammed.stops.slice(0, 4));
    line(state, jammed.stops.slice(3));
    days(state, 3);
    // A morning job landed whole, so the lines' paths in state are the ones it found.
    const input = assignmentInput(state, [MORNING_PEAK]);
    applyAssignment(state, runAssignment(input));
    const work = prepareAssignment(input);
    expect(work.table.bus).toBeDefined();
    const pairCars = (t: ClassTrips, o: number, d: number): number => {
      for (let i = t.first[o] ?? 0; i < (t.first[o + 1] ?? 0); i++) if (t.to[i] === d) return t.cars[i * P + MORNING_PEAK] ?? 0;
      return 0;
    };
    // Every pair from a zone of homes the bus serves: the cars the question counts are the job's, bus riders left out.
    const home = trips(state).find((o) => (state.busTrips.first[o + 1] ?? 0) > (state.busTrips.first[o] ?? 0));
    if (home === undefined) return expect.fail("no zone of homes rides the bus");
    let asked = 0;
    for (let i = work.table.commute.first[home] ?? 0; i < (work.table.commute.first[home + 1] ?? 0); i++) {
      const d = work.table.commute.to[i] ?? 0;
      const answer = tripPops(state, home, d, MORNING_PEAK, 1);
      if (!answer.ok) return expect.fail(answer.reason);
      let cars = 0;
      for (const c of TRIP_CLASSES) cars += pairCars(work.table[c], home, d);
      expect(answer.cars, `${home} to ${d}`).toBe(cars / CAR_UNITS);
      asked++;
    }
    expect(asked).toBeGreaterThan(0);
    // The cars on the avenue's busiest segment add up to the pass's, as without a bus (#568).
    const pass = passOf(work);
    const seg = avenue(state).sort((a, b) => (pass.cars[2 * b] ?? 0) + (pass.cars[2 * b + 1] ?? 0) - (pass.cars[2 * a] ?? 0) - (pass.cars[2 * a + 1] ?? 0))[0] ?? 0;
    const answer = segmentTrips(state, seg, MORNING_PEAK);
    if (!answer.ok) return expect.fail(answer.reason);
    for (let dir = 0; dir < 2; dir++) {
      const load = answer.load.reduce((sum, c, i) => (answer.dir[i] === dir ? sum + c : sum), 0);
      expect(load, `direction ${dir}`).toBeCloseTo((pass.cars[2 * seg + dir] ?? 0) / CAR_UNITS, 9);
    }
  });

  it("gives the same city with the job's worker fast, late and inline", () => {
    const base = cloneState(sparse.state);
    line(base, sparse.stops.slice(0, 4));
    line(base, sparse.stops.slice(3));
    const held = new Map<number, JobData>();
    const late: JobRunner = { start: (job, input) => void held.set(job.id, input), take: (job) => runJob(job.kind, held.get(job.id) as JobData) };
    const done = new Map<number, JobData>();
    const fast: JobRunner = { start: (job, input) => void done.set(job.id, runJob(job.kind, input)), take: (job) => done.get(job.id) as JobData };
    const inline = cloneState(base);
    const slow = cloneState(base);
    const quick = cloneState(base);
    for (let k = 0; k < 2 * DAY + 20; k++) {
      step(inline, undefined, INLINE_JOBS);
      step(slow, undefined, late);
      step(quick, undefined, fast);
      if (k % 5 !== 0 && inline.busTrips.from === slow.busTrips.from) continue;
      expect(hashState(slow), `tick ${inline.tick}`).toBe(hashState(inline));
      expect(hashState(quick), `tick ${inline.tick}`).toBe(hashState(inline));
    }
    expect(inline.busTrips.from).toBeGreaterThan(base.tick);
    expect(sum(inline.busTrips.people)).toBeGreaterThan(0);
    expect(hashState(slow)).toBe(hashState(inline));
    expect(hashState(quick)).toBe(hashState(inline));
  });
});
