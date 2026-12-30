// M5.7-12 (#954): queues that spill back. After the blend and the
// junctions' factors, the job walks back from each direction over capacity
// and adds delay to the directions that feed it, shared by the cars each
// sends and falling with distance, kept apart from the BPR time in state.
// The next job routes on the time with it.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roadTypeIndex } from "../src/roads/balance";
import { addNode, addSegment, type RoadNetwork } from "../src/roads/network";
import { cloneState, createBareState, type SimState } from "../src/state";
import { hashState, step } from "../src/index";
import { runJob, type JobData, type JobRunner } from "../src/jobs/jobs";
import { TRAFFIC_BALANCE, checkTrafficBalance } from "../src/traffic/balance";
import { applyAssignment, applyAssignmentPart, assignPeriod, assignmentInput, checkAssignmentOutput, countShopping, passCosts, prepareAssignment, wayCosts, type AssignmentWork } from "../src/traffic/assign";
import { spillBack } from "../src/traffic/spill-back";
import { BACKWARD, FORWARD, MORNING_PEAK, SPILL_STEPS, TRAFFIC_PERIODS, applyTrafficDelta, checkTraffic, trafficCapacity, trafficDelta, trafficIndex, trafficLoad, trafficSpill, trafficTime } from "../src/traffic/traffic";
import { CAR_UNITS, type ClassTrips, type TripTable, noWalking } from "../src/traffic/trips";
import { TRAFFIC_ZONES, trafficZoneAt } from "../src/traffic/zones";
import { congestedBasis } from "../src/travel-times";
import TRAFFIC_JSON from "../balance/traffic.json" with { type: "json" };
import TIME from "../balance/time.json" with { type: "json" };
import { commuteTown } from "./commute-town";
import { assignmentOn } from "./assignment-switch";

const STREET = roadTypeIndex("street");
const P = TRAFFIC_PERIODS;
const MORNING = MORNING_PEAK;
const DAY = TIME.ticksPerDay;
const START = TRAFFIC_BALANCE.assignment.startTick.value;
const SPILL = TRAFFIC_BALANCE.spillBack;

/** Runs `body` with spill-back's `secondsPerLoad` at `value`, and puts it back after. */
function withPerLoad<T>(value: number, body: () => T): T {
  const was = SPILL.secondsPerLoad.value;
  SPILL.secondsPerLoad.value = value;
  try {
    return body();
  } finally {
    SPILL.secondsPerLoad.value = was;
  }
}

/**
 * A street over capacity from `j` to `k`, the bottleneck, fed at `j` by a
 * street from the west, from `p1`, and one from the north, from `p2`, each
 * 200 m. A third street, from `q`, feeds the west one at `p1`, two
 * junctions back from the bottleneck's. And one more from `r` feeds that,
 * 400 m on, past where the delay reaches.
 */
function feeders(net: RoadNetwork) {
  const r = addNode(net, 1000, 1000, 0);
  const q = addNode(net, 1400, 1000, 0);
  const p1 = addNode(net, 1600, 1000, 0);
  const j = addNode(net, 1800, 1000, 0);
  const k = addNode(net, 2000, 1000, 0);
  const p2 = addNode(net, 1800, 800, 0);
  return {
    far: addSegment(net, r, q, { type: STREET }),
    back: addSegment(net, q, p1, { type: STREET }),
    west: addSegment(net, p1, j, { type: STREET }),
    north: addSegment(net, p2, j, { type: STREET }),
    bottleneck: addSegment(net, j, k, { type: STREET }),
  };
}

describe("the walk back from a road over capacity (#954)", () => {
  const state = createBareState(1);
  const town = feeders(state.roads);
  const capacity = trafficCapacity(state.roads, town.bottleneck, MORNING, FORWARD);
  // The bottleneck at 1.5 of its capacity; the west street sends three times the cars of the north one.
  const volumes = new Map<string, number>([
    [`${town.bottleneck}:0`, 1.5 * capacity],
    [`${town.west}:0`, 300],
    [`${town.north}:0`, 100],
    [`${town.back}:0`, 300],
    [`${town.far}:0`, 300],
    // Ways away from the bottleneck feed nothing.
    [`${town.west}:1`, 500],
    [`${town.bottleneck}:1`, 500],
  ]);
  const volumeOf = (seg: number, dir: number) => volumes.get(`${seg}:${dir}`) ?? 0;
  const added = spillBack(state.roads, MORNING, volumeOf);
  const at = (seg: number, dir = FORWARD) => added[2 * seg + dir] as number;
  const reach = SPILL.reachMetres.value;
  const handed = SPILL.secondsPerLoad.value * 0.5;

  it("adds delay to both streets that feed it, in proportion to the cars each sends", () => {
    expect(at(town.west)).toBeGreaterThan(0);
    expect(at(town.north)).toBeGreaterThan(0);
    expect(at(town.west)).toBe(3 * at(town.north));
    // A quarter and three quarters of what it hands back, less the fall over the 100 m to each one's middle, in whole hundredths.
    expect(at(town.west)).toBe(Math.floor(handed * 0.75 * (1 - 100 / reach) * SPILL_STEPS + 0.5));
    expect(at(town.north)).toBe(Math.floor(handed * 0.25 * (1 - 100 / reach) * SPILL_STEPS + 0.5));
  });

  it("adds less to a street two junctions back, and nothing past its reach", () => {
    expect(at(town.back)).toBeGreaterThan(0);
    expect(at(town.back)).toBeLessThan(at(town.west));
    // All the west street's share goes on back, falling to its middle, 300 m from the bottleneck.
    expect(at(town.back)).toBe(Math.floor(handed * 0.75 * (1 - 300 / reach) * SPILL_STEPS + 0.5));
    // The one past it starts 400 m back and its middle is 600 m back: the delay reaches no further.
    expect(at(town.far)).toBe(0);
  });

  it("adds nothing to the bottleneck itself, to ways leaving it, or to a road under capacity's feeders", () => {
    expect(at(town.bottleneck)).toBe(0);
    expect(at(town.bottleneck, BACKWARD)).toBe(0);
    expect(at(town.west, BACKWARD)).toBe(0);
    const under = spillBack(state.roads, MORNING, (seg, dir) => (seg === town.bottleneck && dir === FORWARD ? capacity : volumeOf(seg, dir)));
    expect(under.every((v) => v === 0)).toBe(true);
  });

  it("adds what two bottlenecks hand back onto one street, up to the most one way can gain", () => {
    // The west street over capacity too: the back street gains from both.
    const both = spillBack(state.roads, MORNING, (seg, dir) => (seg === town.west && dir === FORWARD ? 2 * capacity : volumeOf(seg, dir)));
    const fromWest = Math.floor(SPILL.secondsPerLoad.value * 1 * (1 - 100 / reach) * SPILL_STEPS + 0.5);
    const westShare = (2 * capacity) / (2 * capacity + 100);
    expect(both[2 * town.back]).toBe(Math.floor(handed * westShare * (1 - 300 / reach) * SPILL_STEPS + 0.5) + fromWest);
    const most = SPILL.mostSeconds.value;
    SPILL.mostSeconds.value = 10;
    try {
      const capped = spillBack(state.roads, MORNING, (seg, dir) => (seg === town.west && dir === FORWARD ? 2 * capacity : volumeOf(seg, dir)));
      expect(Math.max(...capped)).toBe(10 * SPILL_STEPS);
    } finally {
      SPILL.mostSeconds.value = most;
    }
  });

  it("hands nothing round a block to the ways leaving the bottleneck's head, and walks a jammed grid once a junction", () => {
    // A block of 100 m streets: j to k over capacity, then on round k to m, m to n and n back to j.
    const block = createBareState(1).roads;
    const [j, k, m, n] = [addNode(block, 0, 0, 0), addNode(block, 100, 0, 0), addNode(block, 100, 100, 0), addNode(block, 0, 100, 0)];
    const jk = addSegment(block, j, k, { type: STREET });
    const km = addSegment(block, k, m, { type: STREET });
    const mn = addSegment(block, m, n, { type: STREET });
    const nj = addSegment(block, n, j, { type: STREET });
    const over = trafficCapacity(block, jk, MORNING, FORWARD) * 2;
    const round = spillBack(block, MORNING, (seg, dir) => (dir === FORWARD ? (seg === jk ? over : 200) : 0));
    expect(round[2 * nj]).toBeGreaterThan(0);
    expect(round[2 * mn]).toBeGreaterThan(0);
    expect(round[2 * km]).toBe(0);

    // A grid of 25 m blocks with every way over capacity: each walk reaches each junction once, so it stays quick.
    const grid = createBareState(1).roads;
    const side = 40;
    const ids: number[] = [];
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) ids.push(addNode(grid, 25 * x, 25 * y, 0));
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        if (x + 1 < side) addSegment(grid, ids[y * side + x] as number, ids[y * side + x + 1] as number, { type: STREET });
        if (y + 1 < side) addSegment(grid, ids[y * side + x] as number, ids[(y + 1) * side + x] as number, { type: STREET });
      }
    }
    const jammed = spillBack(grid, MORNING, () => 10_000);
    expect(jammed.some((v) => v > 0)).toBe(true);
    expect(Math.max(...jammed)).toBe(SPILL.mostSeconds.value * SPILL_STEPS);
  });

  it("adds nothing with secondsPerLoad at 0, and the balance check refuses a reach of 0 or a part segment", () => {
    expect(withPerLoad(0, () => spillBack(state.roads, MORNING, volumeOf)).every((v) => v === 0)).toBe(true);
    const withSpill = (key: string, value: number) => checkTrafficBalance({ ...TRAFFIC_JSON, spillBack: { ...TRAFFIC_JSON.spillBack, [key]: { ...(TRAFFIC_JSON.spillBack as unknown as Record<string, object>)[key], value } } });
    expect(withSpill("reachMetres", 600)).toEqual([]);
    expect(withSpill("reachMetres", 0).join()).toMatch(/reachMetres/);
    expect(withSpill("mostSegments", 2.5).join()).toMatch(/mostSegments/);
    expect(withSpill("secondsPerLoad", -1).join()).toMatch(/secondsPerLoad/);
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
 * A street from zone A, in the west, east to zone B over a long run of
 * 250 m pieces, so the trips from A cross the zones between and load every
 * piece: the last piece, into B, is the bottleneck when a second street
 * from the north, from zone C, joins it at its start.
 */
function corridor(net: RoadNetwork) {
  const nodes = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => addNode(net, 125 + 250 * i, 1125, 0));
  const pieces = nodes.slice(1).map((n, i) => addSegment(net, nodes[i] as number, n, { type: STREET }));
  const join = nodes[7] as number;
  const north = addNode(net, 125 + 250 * 7, 625, 0);
  const side = addSegment(net, north, join, { type: STREET });
  return { pieces, side, a: trafficZoneAt(125, 1125), b: trafficZoneAt(125 + 250 * 8, 1125), c: trafficZoneAt(125 + 250 * 7, 625) };
}

describe("delay spilled back in the job, in state and on the next day's routing (#954)", () => {
  it("lands the delay apart from the BPR time, and the next job routes on the time with it", () => {
    const state = createBareState(1);
    const town = corridor(state.roads);
    const capacity = trafficCapacity(state.roads, town.pieces[7] as number, MORNING, FORWARD);
    const table = commutes(pairs([
      { from: town.a, to: town.b, cars: Math.round(0.9 * capacity) },
      { from: town.c, to: town.b, cars: Math.round(0.6 * capacity) },
    ]));
    day(state, table);
    day(state, table);
    const last = town.pieces[7] as number;
    expect(trafficLoad(state, last, MORNING, FORWARD)).toBeGreaterThan(1);
    // Both streets into the bottleneck gain delay, in seconds a figure apart from the time.
    const feeder = town.pieces[6] as number;
    const spilled = trafficSpill(state, feeder, MORNING, FORWARD);
    expect(spilled).toBeGreaterThan(0);
    expect(trafficSpill(state, town.side, MORNING, FORWARD)).toBeGreaterThan(0);
    expect(trafficSpill(state, last, MORNING, FORWARD)).toBe(0);
    expect(state.traffic.spill[trafficIndex(feeder, MORNING, FORWARD)]).toBe(spilled * SPILL_STEPS);
    // The output checks pass, and the state's traffic too.
    expect(checkTraffic(state.traffic, state.tick + 1)).toBeNull();
    // The next job routes on the BPR time plus the delay.
    const next = workOn(state, table);
    expect(next.input.time[2 * feeder]).toBe(trafficTime(state, feeder, MORNING, FORWARD) + spilled);
    expect(passCosts(next)).toEqual(wayCosts(next, next.input.time, 0, 1, next.input.junctionFactor, MORNING));
    // The travel table reads the morning's time with it.
    const without = cloneState(state);
    without.traffic = { ...without.traffic, spill: new Uint16Array(state.traffic.spill.length) };
    expect((congestedBasis(state)[2 * feeder] as number) - (congestedBasis(without)[2 * feeder] as number)).toBeCloseTo(spilled, 4);
    // And the routes the pass gave are found on the time it routed on: the BPR time and the delay as it started.
    day(state, table);
    expect(state.traffic.routed[trafficIndex(feeder, MORNING, FORWARD)]).toBe(next.input.time[2 * feeder]);
  });

  it("goes to a client's copy with a landing, whole or in parts", () => {
    const state = createBareState(1);
    const town = corridor(state.roads);
    const capacity = trafficCapacity(state.roads, town.pieces[7] as number, MORNING, FORWARD);
    const table = commutes(pairs([
      { from: town.a, to: town.b, cars: Math.round(1.3 * capacity) },
      { from: town.c, to: town.b, cars: Math.round(0.9 * capacity) },
    ]));
    const client = cloneState(state);
    const sent = state.traffic;
    day(state, table);
    const delta = structuredClone(trafficDelta(sent, state.traffic));
    client.traffic = applyTrafficDelta(client.traffic, delta as NonNullable<typeof delta>);
    expect(Math.max(...client.traffic.spill)).toBeGreaterThan(0);
    expect(hashState(client.traffic)).toBe(hashState(state.traffic));
    // A landing in parts writes each part's segments' delay into the copy's own arrays.
    const before = state.traffic;
    state.tick += 100;
    const work = workOn(state, table);
    countShopping(work);
    assignPeriod(work);
    expect(checkAssignmentOutput(work.output)).toBeNull();
    for (let part = 0; part < 3; part++) {
      const sentPart = state.traffic;
      applyAssignmentPart(state, work.output, part, 3);
      const d = structuredClone(trafficDelta(sentPart, state.traffic, { parts: 3, landed: [part] }));
      if (d) client.traffic = applyTrafficDelta(client.traffic, d);
    }
    expect(state.traffic).not.toBe(before);
    expect(hashState(client.traffic)).toBe(hashState(state.traffic));
  });

  it("adds no delay and leaves the city's hash as without the pass when no road is over capacity", () => {
    const run = (perLoad: number) =>
      withPerLoad(perLoad, () => {
        const state = createBareState(1);
        const town = corridor(state.roads);
        const capacity = trafficCapacity(state.roads, town.pieces[7] as number, MORNING, FORWARD);
        const table = commutes(pairs([
          { from: town.a, to: town.b, cars: Math.round(0.5 * capacity) },
          { from: town.c, to: town.b, cars: Math.round(0.3 * capacity) },
        ]));
        for (let k = 0; k < 4; k++) day(state, table);
        expect(trafficLoad(state, town.pieces[7] as number, MORNING, FORWARD)).toBeLessThan(1);
        return state;
      });
    const on = run(SPILL.secondsPerLoad.value);
    expect(on.traffic.spill.every((v) => v === 0)).toBe(true);
    expect(hashState(on)).toBe(hashState(run(0)));
  });
});

describe("delay spilled back on a city that grows (#954)", () => {
  let restore: () => void = () => undefined;
  let town: SimState;
  beforeAll(() => {
    restore = assignmentOn();
    town = commuteTown(3);
  }, 300_000);
  afterAll(() => restore());

  it("gives the same city with the job's worker fast, late and inline", () => {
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
    // The one avenue every commute drives is over capacity in the morning, and the roads that feed it gain delay.
    expect(Math.max(...Array.from(inline.traffic.spill).filter((_, i) => Math.floor(i / 2) % P === MORNING))).toBeGreaterThan(0);
  }, 300_000);
});
