// M5.7-11 (#953): junction delay that grows with load. A junction's delay is
// its type's seconds times a factor from the load entering it, by the curve
// in traffic.json, worked out by the job from the volumes it blends and
// routed on by the next one. The factors the last pass routed on are kept
// beside its times, so its routes can be found again.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roadTypeIndex } from "../src/roads/balance";
import { addNode, addSegment, type RoadNetwork } from "../src/roads/network";
import { junctionTypeOf } from "../src/roads/junctions";
import { cloneState, createBareState, type SimState } from "../src/state";
import { hashState, step } from "../src/index";
import { runJob, type JobData, type JobRunner } from "../src/jobs/jobs";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, assignPeriod, assignmentInput, countShopping, junctionDelays, pairRoute, prepareAssignment, wayCosts, type AssignmentWork } from "../src/traffic/assign";
import { checkTrafficBalance } from "../src/traffic/balance";
import { FACTOR_STEPS, factorAt, junctionLoads, loadFactor, packFactor } from "../src/traffic/junction-load";
import { FORWARD, MORNING_PEAK, TRAFFIC_PERIODS, applyTrafficDelta, checkTrafficDelta, endTrafficWatch, startTrafficWatch, trafficCapacity, trafficDelta, trafficVolume } from "../src/traffic/traffic";
import { assignedRoute } from "../src/traffic/routes";
import { CAR_UNITS, type ClassTrips, type TripTable, noWalking } from "../src/traffic/trips";
import { TRAFFIC_ZONES, trafficZoneAt } from "../src/traffic/zones";
import { congestedBasis } from "../src/travel-times";
import TRAFFIC_JSON from "../balance/traffic.json" with { type: "json" };
import TIME from "../balance/time.json" with { type: "json" };
import { commuteTown } from "./commute-town";
import { assignmentOn } from "./assignment-switch";

const STREET = roadTypeIndex("street");
const AVENUE = roadTypeIndex("avenue");
const P = TRAFFIC_PERIODS;
const MORNING = MORNING_PEAK;
const CURVE = TRAFFIC_BALANCE.junctions.loadFactor.signals;
const SIGNALS = TRAFFIC_BALANCE.junctions.delaySeconds.signals.value;
const DAY = TIME.ticksPerDay;
const START = TRAFFIC_BALANCE.assignment.startTick.value;

describe("the factor on a junction's delay by its load (#953)", () => {
  it("is 1 at no load", () => {
    expect(loadFactor("signals", 0)).toBe(1);
    expect(CURVE.loads[0]).toBe(0);
    expect(CURVE.factors[0]).toBe(1);
  });

  it("is each point's factor at its load", () => {
    CURVE.loads.forEach((load, i) => expect(loadFactor("signals", load), `load ${load}`).toBe(CURVE.factors[i]));
  });

  it("is on the straight line between two points", () => {
    for (let i = 1; i < CURVE.loads.length; i++) {
      const lo = CURVE.loads[i - 1] as number;
      const hi = CURVE.loads[i] as number;
      const f0 = CURVE.factors[i - 1] as number;
      const f1 = CURVE.factors[i] as number;
      expect(loadFactor("signals", (lo + hi) / 2)).toBeCloseTo((f0 + f1) / 2, 12);
      expect(loadFactor("signals", lo + (hi - lo) / 4)).toBeCloseTo(f0 + (f1 - f0) / 4, 12);
    }
    // Rising all the way: a busier junction never costs less.
    let last = 1;
    for (let load = 0; load <= 2; load += 0.01) {
      const f = loadFactor("signals", load);
      expect(f).toBeGreaterThanOrEqual(last);
      last = f;
    }
  });

  it("stays at the last point's factor past it", () => {
    const top = CURVE.factors[CURVE.factors.length - 1] as number;
    const end = CURVE.loads[CURVE.loads.length - 1] as number;
    expect(loadFactor("signals", end + 0.01)).toBe(top);
    expect(loadFactor("signals", end * 3)).toBe(top);
  });

  it("is kept in state in whole 1,024ths over 1, to the nearest, and read back exactly", () => {
    expect(packFactor(1)).toBe(0);
    expect(packFactor(0.5)).toBe(0);
    expect(packFactor(1.5)).toBe(FACTOR_STEPS / 2);
    expect(packFactor(1 + 1 / FACTOR_STEPS / 3)).toBe(0);
    expect(packFactor(1 + (2 / FACTOR_STEPS) * 0.75)).toBe(2);
    expect(packFactor(100)).toBe(0xffff);
    const kept = Uint16Array.of(0, FACTOR_STEPS, 3, 0xffff);
    expect([0, 1, 2, 3].map((node) => factorAt(kept, node, 1, 0))).toEqual([1, 2, 1 + 3 / FACTOR_STEPS, 1 + 0xffff / FACTOR_STEPS]);
    // Past the end, as for a node made since, it reads 1.
    expect(factorAt(kept, 4, 1, 0)).toBe(1);
    expect(factorAt(new Uint16Array(0), 0, P, MORNING)).toBe(1);
  });

  it("is a curve the balance check accepts, and one that starts above 1, falls, or has a load out of order is refused", () => {
    const withCurve = (loads: number[], factors: number[]) => checkTrafficBalance({ ...TRAFFIC_JSON, junctions: { ...TRAFFIC_JSON.junctions, loadFactor: { ...TRAFFIC_JSON.junctions.loadFactor, priority: { ...TRAFFIC_JSON.junctions.loadFactor.priority, loads, factors } } } });
    expect(withCurve([0, 1], [1, 2])).toEqual([]);
    expect(withCurve([0, 1], [1.5, 2]).join()).toMatch(/must start at 1/);
    expect(withCurve([0.1, 1], [1, 2]).join()).toMatch(/must start at 0/);
    expect(withCurve([0, 1, 2], [1, 3, 2]).join()).toMatch(/never fall/);
    expect(withCurve([0, 1, 1], [1, 2, 3]).join()).toMatch(/must rise/);
    expect(withCurve([0], [1]).join()).toMatch(/two or more/);
    expect(withCurve([0, 1], [1]).join()).toMatch(/as many loads as factors/);
    expect(withCurve([0, 1], [1, 65]).join()).toMatch(/at most 64/);
  });
});

/** One class's table holding `cars` cars from each `from` zone to its `to` zone in the morning peak. */
function pairs(list: { from: number; to: number; cars: number }[]): ClassTrips {
  const sorted = [...list].sort((a, b) => a.from - b.from || a.to - b.to);
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (const pair of sorted) for (let z = pair.from + 1; z <= TRAFFIC_ZONES; z++) first[z] = (first[z] ?? 0) + 1;
  const cars = new Uint32Array(P * sorted.length);
  sorted.forEach((pair, k) => (cars[k * P + MORNING] = pair.cars * CAR_UNITS));
  return { first, to: Int32Array.from(sorted, (pair) => pair.to), cars };
}

function emptyClass(): ClassTrips {
  return { first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) };
}

function commutes(c: ClassTrips): TripTable {
  return { commute: c, shopping: emptyClass(), freight: emptyClass(), freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
}

/** The work of a job started now on `state` to route the morning peak, its trips replaced by `table`. */
function workOn(state: SimState, table: TripTable): AssignmentWork {
  const work = prepareAssignment(assignmentInput(state, [MORNING]));
  work.table = table;
  return work;
}

/** A game day's job for the morning peak, landed at once. */
function day(state: SimState, table: TripTable): void {
  state.tick += 100;
  const work = workOn(state, table);
  countShopping(work);
  assignPeriod(work);
  applyAssignment(state, work.output);
}

/**
 * Two equal routes from A to B, a north and a south street, each through a
 * signal halfway: an avenue crosses the north one, from C in the north to D,
 * a dead end between the two routes, and an avenue stub off the south one
 * makes it a signal too. The north is built first, so on a tie its lower ids
 * win. Each route turns off within the rows of zones A's and B's groups
 * share, so the group's search (#478) starts on both alike.
 */
function twoSignals(net: RoadNetwork) {
  const a = addNode(net, 125, 1125, 0);
  const b = addNode(net, 2125, 1125, 0);
  const n0 = addNode(net, 125, 900, 0);
  const north = addNode(net, 1125, 900, 0);
  const n1 = addNode(net, 2125, 900, 0);
  const s0 = addNode(net, 125, 1350, 0);
  const south = addNode(net, 1125, 1350, 0);
  const s1 = addNode(net, 2125, 1350, 0);
  const northSegs = [addSegment(net, a, n0, { type: STREET }), addSegment(net, n0, north, { type: STREET }), addSegment(net, north, n1, { type: STREET }), addSegment(net, n1, b, { type: STREET })];
  const southSegs = [addSegment(net, a, s0, { type: STREET }), addSegment(net, s0, south, { type: STREET }), addSegment(net, south, s1, { type: STREET }), addSegment(net, s1, b, { type: STREET })];
  const c = addNode(net, 1125, 600, 0);
  const d = addNode(net, 1125, 1100, 0);
  const cross = [addSegment(net, c, north, { type: AVENUE }), addSegment(net, north, d, { type: AVENUE })];
  addSegment(net, south, addNode(net, 1125, 1600, 0), { type: AVENUE });
  return {
    north,
    south,
    northSegs,
    southSegs,
    cross,
    a: trafficZoneAt(125, 1125),
    b: trafficZoneAt(2125, 1125),
    c: trafficZoneAt(1125, 600),
    d: trafficZoneAt(1125, 1100),
  };
}

describe("junction delay that grows with load on a hand-built network (#953)", () => {
  it("takes the load entering a junction as its approaches' volume over their capacity, weighted by capacity", () => {
    const state = createBareState(1);
    const town = twoSignals(state.roads);
    // Every way into the north signal: the two street halves and the two avenue halves.
    const volume = new Map<string, number>([
      [`${town.northSegs[1]}:0`, 300],
      [`${town.northSegs[2]}:1`, 100],
      [`${town.cross[0]}:0`, 2000],
      [`${town.cross[1]}:1`, 0],
      // Ways out of it count for nothing.
      [`${town.northSegs[2]}:0`, 5000],
    ]);
    const load = junctionLoads(state.roads, MORNING, (seg, dir) => volume.get(`${seg}:${dir}`) ?? 0);
    const cap = (seg: number, dir: number) => trafficCapacity(state.roads, seg, MORNING, dir);
    const capacity = cap(town.northSegs[1] as number, 0) + cap(town.northSegs[2] as number, 1) + cap(town.cross[0] as number, 0) + cap(town.cross[1] as number, 1);
    expect(load[town.north]).toBeCloseTo(2400 / capacity, 12);
    // A node nothing drives into has none.
    expect(load[town.south]).toBe(0);
  });

  it("sends traffic away from the signal whose cross road is busier, after a few game days", () => {
    const share = (crossCars: number): number => {
      const state = createBareState(1);
      const town = twoSignals(state.roads);
      expect(junctionTypeOf(state.roads, town.north)).toBe("signals");
      expect(junctionTypeOf(state.roads, town.south)).toBe("signals");
      const trips = [{ from: town.a, to: town.b, cars: 300 }];
      if (crossCars > 0) trips.push({ from: town.c, to: town.d, cars: crossCars });
      const table = commutes(pairs(trips));
      for (let k = 0; k < 6; k++) day(state, table);
      const n = trafficVolume(state, town.northSegs[1] as number, MORNING, FORWARD);
      const s = trafficVolume(state, town.southSegs[1] as number, MORNING, FORWARD);
      expect(n + s).toBeGreaterThan(250);
      return n / (n + s);
    };
    // With a quiet cross road the two take turns and share it out.
    const quiet = share(0);
    // With the north signal's cross road busy, most of it goes south.
    const busy = share(4000);
    expect(busy).toBeLessThan(0.2);
    expect(busy).toBeLessThan(quiet - 0.2);
  });

  it("gives the last pass's route from assignedRoute, on state and on a client's copy, after a landing changed the loads", () => {
    const state = createBareState(1);
    const town = twoSignals(state.roads);
    const table = commutes(pairs([
      { from: town.a, to: town.b, cars: 300 },
      { from: town.c, to: town.d, cars: 4000 },
    ]));
    const northRoute = (route: { segments: Int32Array } | null) => route !== null && Array.from(route.segments).includes(town.northSegs[1] as number);
    const southRoute = (route: { segments: Int32Array } | null) => route !== null && Array.from(route.segments).includes(town.southSegs[1] as number);
    // A client holds the traffic as sent before the landing.
    const client = cloneState(state);
    const sent = state.traffic;
    // The first pass finds the two routes the same and takes the north.
    day(state, table);
    expect(trafficVolume(state, town.northSegs[1] as number, MORNING, FORWARD)).toBeGreaterThan(0);
    expect(trafficVolume(state, town.southSegs[1] as number, MORNING, FORWARD)).toBe(0);
    // Its landing worked the north signal's factor out from the cross road's load.
    const factor = factorAt(state.traffic.junctionFactor, town.north, P, MORNING);
    expect(factor).toBeGreaterThan(1.05);
    expect(factorAt(state.traffic.junctionFactor, town.south, P, MORNING)).toBe(1);
    // It routed at no load.
    expect(factorAt(state.traffic.routedFactor, town.north, P, MORNING)).toBe(1);
    // The next job, which routes on the factors as they are now, would send the pair south.
    const next = workOn(state, table);
    const now = pairRoute(next, wayCosts(next, next.input.time, 0, 1, next.input.junctionFactor, MORNING), town.a, town.b);
    expect(southRoute(now ? { segments: Int32Array.from(now.segments) } : null)).toBe(true);
    // But the route the last pass gave is the north one, on state ...
    expect(northRoute(assignedRoute(state, town.a, town.b, MORNING))).toBe(true);
    // ... and on a client's copy, which took the landing as a delta, as sent.
    const delta = structuredClone(trafficDelta(sent, state.traffic));
    expect(delta).toBeDefined();
    client.traffic = applyTrafficDelta(client.traffic, delta as NonNullable<typeof delta>);
    expect(client.traffic.routedFactor).toEqual(state.traffic.routedFactor);
    expect(northRoute(assignedRoute(client, town.a, town.b, MORNING))).toBe(true);
    expect(hashState(client.traffic)).toBe(hashState(state.traffic));

    // The next pass routes on the north signal's factor and goes south; its route is the south one now.
    day(state, table);
    expect(factorAt(state.traffic.routedFactor, town.north, P, MORNING)).toBe(factor);
    expect(southRoute(assignedRoute(state, town.a, town.b, MORNING))).toBe(true);
  });

  it("puts a junction's factors back to 1 when a command changes a road at it, on state and on a client's copy", () => {
    const state = createBareState(1);
    const town = twoSignals(state.roads);
    const table = commutes(pairs([
      { from: town.a, to: town.b, cars: 300 },
      { from: town.c, to: town.d, cars: 4000 },
    ]));
    day(state, table);
    day(state, table);
    expect(factorAt(state.traffic.junctionFactor, town.north, P, MORNING)).toBeGreaterThan(1.05);
    expect(factorAt(state.traffic.routedFactor, town.north, P, MORNING)).toBeGreaterThan(1.05);
    const client = cloneState(state);
    const sent = state.traffic;
    const before = { junction: state.traffic.junctionFactor.slice(), routed: state.traffic.routedFactor.slice() };
    // A new street off the north signal, as a command builds it.
    state.tick += 1;
    startTrafficWatch(state);
    addSegment(state.roads, town.north, addNode(state.roads, 1400, 700, 0), { type: STREET });
    endTrafficWatch(state, true);
    for (let p = 0; p < P; p++) {
      expect(factorAt(state.traffic.junctionFactor, town.north, P, p)).toBe(1);
      expect(factorAt(state.traffic.routedFactor, town.north, P, p)).toBe(1);
    }
    // In new arrays, every other node's as it was.
    expect(state.traffic.junctionFactor).not.toBe(sent.junctionFactor);
    for (let i = 0; i < before.junction.length; i++) {
      if (Math.floor(i / P) === town.north) continue;
      expect(state.traffic.junctionFactor[i]).toBe(before.junction[i]);
      expect(state.traffic.routedFactor[i]).toBe(before.routed[i]);
    }
    // The client takes the reset with the stamps.
    const delta = structuredClone(trafficDelta(sent, state.traffic));
    expect(delta?.factors).toBeDefined();
    expect(checkTrafficDelta(delta, state.tick, client.traffic)).toBeNull();
    client.traffic = applyTrafficDelta(client.traffic, delta as NonNullable<typeof delta>);
    expect(hashState(client.traffic)).toBe(hashState(state.traffic));
  });

  it("lands a factor of 1 at a junction a command changed while the job ran", () => {
    const state = createBareState(1);
    const town = twoSignals(state.roads);
    const table = commutes(pairs([{ from: town.c, to: town.d, cars: 4000 }]));
    state.tick += 100;
    const work = workOn(state, table);
    countShopping(work);
    assignPeriod(work);
    // After the job started, before it lands.
    state.tick += 1;
    startTrafficWatch(state);
    addSegment(state.roads, town.north, addNode(state.roads, 1400, 700, 0), { type: STREET });
    endTrafficWatch(state, true);
    expect(work.output.junctionFactor[town.north]).toBeGreaterThan(1.05);
    applyAssignment(state, work.output);
    expect(factorAt(state.traffic.junctionFactor, town.north, P, MORNING)).toBe(1);
  });

  it("adds the morning's load at a junction to the travel table's times into it", () => {
    const state = createBareState(1);
    const town = twoSignals(state.roads);
    const flat = congestedBasis(state);
    day(state, commutes(pairs([{ from: town.c, to: town.d, cars: 4000 }])));
    const factor = factorAt(state.traffic.junctionFactor, town.north, P, MORNING);
    expect(factor).toBeGreaterThan(1);
    const basis = congestedBasis(state);
    // The way from n0 into the north signal: its time plus the delay the load adds, the table adding the flat delay itself.
    const into = town.northSegs[1] as number;
    const time = state.traffic.time[(into * P + MORNING) * 2 + FORWARD] as number;
    expect(basis[2 * into]).toBe(Math.fround(Math.fround(time) + SIGNALS * (factor - 1)));
    // The way out of it, into n0, which is no junction, has nothing added.
    expect(basis[2 * into + 1]).toBe(Math.fround(state.traffic.time[(into * P + MORNING) * 2 + 1] as number));
    expect(flat[2 * into]).toBe(Math.fround(time));
    expect(junctionDelays(state.roads)[town.north]).toBe(SIGNALS);
  });
});

describe("junction factors on a city that grows (#953)", () => {
  let restore: () => void = () => undefined;
  let town: SimState;
  beforeAll(() => {
    restore = assignmentOn();
    town = commuteTown(3);
  }, 300_000);
  afterAll(() => restore());

  it("lands factors over 1 where traffic enters a junction, and gives the same city with the job's worker fast, late and inline", () => {
    const base = cloneState(town);
    while (base.tick % DAY !== START) step(base);
    const inline = cloneState(base);
    const slow = cloneState(base);
    const fast = cloneState(base);
    const held = new Map<number, JobData>();
    const late: JobRunner = { start: (job, input) => void held.set(job.id, input), take: (job) => runJob(job.kind, held.get(job.id) as JobData) };
    const done = new Map<number, JobData>();
    const early: JobRunner = { start: (job, input) => void done.set(job.id, runJob(job.kind, input)), take: (job) => done.get(job.id) as JobData };
    for (let k = 0; k < 2 * DAY; k++) {
      step(inline);
      step(slow, undefined, late);
      step(fast, undefined, early);
      expect(hashState(slow), `tick ${inline.tick}`).toBe(hashState(inline));
      expect(hashState(fast), `tick ${inline.tick}`).toBe(hashState(inline));
    }
    // In steps over 1: any step is a factor over 1.
    const morning = Array.from(inline.traffic.junctionFactor).filter((_, i) => i % P === MORNING);
    expect(morning.length).toBeGreaterThan(0);
    expect(Math.max(...morning)).toBeGreaterThan(0);
    // The second day's job routed on the first's factors.
    expect(Math.max(...Array.from(inline.traffic.routedFactor).filter((_, i) => i % P === MORNING))).toBeGreaterThan(0);
  }, 300_000);
});
