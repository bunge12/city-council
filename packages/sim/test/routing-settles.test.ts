// M5.7-10 (#952): routing that settles. Each period's figures have an age,
// the passes of it blended since the blend last started again, and the
// share of a pass blended in halves each pass once the age is past the hold
// (`blendShareOf`), down to a floor. A road change starts every age again,
// so a new road still takes most of its load in a few game days.
//
// On the commute town (commute-town.ts), with a bypass beside its avenue,
// the two near-equal routes took turns carrying the whole morning: at a
// fixed half the avenue's fuller direction swung by about 1.2 of capacity
// every game day, without end.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withoutWalking } from "./modes-helper";
import { cloneState } from "../src/state";
import { hashState, step, submit, type SimState } from "../src/index";
import { roadTypeIndex } from "../src/roads/balance";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { runJob, type JobData, type JobRunner } from "../src/jobs/jobs";
import { applyAssignment, assignmentInput, assignmentRoutes, runAssignment } from "../src/traffic/assign";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { MORNING_PEAK, ROUTED_PASSES, TRAFFIC_PERIODS, blendShareOf, passWeightOf, trafficLoad, trafficVolume } from "../src/traffic/traffic";
import { AssignedRoutes, segmentTrips } from "../src/traffic/routes";
import TIME from "../balance/time.json" with { type: "json" };
import { AVENUE_NORTH, AVENUE_SOUTH, BYPASS_NORTH, BYPASS_SOUTH, commuteTown, send } from "./commute-town";
import { assignmentOn } from "./assignment-switch";

const DAY = TIME.ticksPerDay;
const START = TRAFFIC_BALANCE.assignment.startTick.value;
const HOLD = TRAFFIC_BALANCE.assignment.blendHold.value;
const FLOOR = TRAFFIC_BALANCE.assignment.blendFloor.value;

let restore: () => void = () => undefined;
let town: SimState;
beforeAll(() => {
  restore = assignmentOn();
  town = commuteTown(3);
}, 300_000);
afterAll(() => restore());

/** The live avenue segments of the straight road at `x` between the two grids. */
function straight(state: SimState, x: number): number[] {
  const r = state.roads;
  const avenue = roadTypeIndex("avenue");
  const on = (node: number) => Math.abs((r.nodeX[node] ?? 0) - x) < 1 && (r.nodeZ[node] ?? 0) >= AVENUE_NORTH.z - 1 && (r.nodeZ[node] ?? 0) <= AVENUE_SOUTH.z + 1;
  const found: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(r); seg++) if (isSegment(r, seg) && r.segType[seg] === avenue && on(r.segA[seg] ?? 0) && on(r.segB[seg] ?? 0)) found.push(seg);
  if (found.length === 0) throw new Error(`no avenue between the grids at x ${x}`);
  return found;
}

/** By segment of `road`, each direction's morning load: volume over capacity. */
function loads(state: SimState, road: readonly number[]): number[] {
  return road.flatMap((seg) => [trafficLoad(state, seg, MORNING_PEAK, 0), trafficLoad(state, seg, MORNING_PEAK, 1)]);
}

/** The largest move of any of `road`'s morning loads from `before` to now, as a share of capacity. */
function largestMove(state: SimState, road: readonly number[], before: readonly number[]): number {
  return Math.max(...loads(state, road).map((load, i) => Math.abs(load - (before[i] ?? 0))));
}

/** The morning load of `road`'s fuller direction, averaged over its segments. */
function roadLoad(state: SimState, road: readonly number[]): number {
  let sum = 0;
  for (const seg of road) sum += Math.max(trafficLoad(state, seg, MORNING_PEAK, 0), trafficLoad(state, seg, MORNING_PEAK, 1));
  return sum / road.length;
}

/** Steps until the next job that routed the morning peak has landed: every game day's. */
function morningLanding(state: SimState): void {
  const from = state.traffic.from;
  for (let k = 0; k < 3 * DAY; k++) {
    step(state);
    if (state.traffic.from !== from && assignmentRoutes(state.traffic.from, MORNING_PEAK)) return;
  }
  throw new Error("no morning peak assignment landed in three game days");
}

describe("the share of a pass blended in (#952)", () => {
  it("is the starting half while the age is under the hold, then halves each pass down to the floor", () => {
    const start = TRAFFIC_BALANCE.assignment.blendShare.value;
    expect(start).toBe(0.5);
    for (let age = 0; age < HOLD; age++) expect(blendShareOf(age)).toBe(start);
    expect(blendShareOf(HOLD)).toBe(0.25);
    expect(blendShareOf(HOLD + 1)).toBe(0.125);
    expect(blendShareOf(HOLD + 2)).toBe(0.0625);
    expect(blendShareOf(HOLD + 3)).toBe(FLOOR);
    expect(blendShareOf(1000)).toBe(FLOOR);
  });
});

describe("routing that settles on the commute town (#952)", () => {
  it("moves the load on its two near-equal routes less each game day after the hold, and by under a tenth of capacity after ten days, where a fixed half swaps it", () => {
    const state = cloneState(town);
    send(state, "BuildRoad", { from: BYPASS_NORTH, to: BYPASS_SOUTH, type: "avenue" });
    const road = [...straight(state, AVENUE_NORTH.x), ...straight(state, BYPASS_NORTH.x)];
    const fixed = cloneState(state);
    // The city held still: the same city each day and one job a day on it.
    const days = (city: SimState, n: number): number[] => {
      const moves: number[] = [];
      let before = loads(city, road);
      for (let d = 0; d < n; d++) {
        const output = runAssignment(assignmentInput(city, [MORNING_PEAK]));
        city.tick += DAY;
        applyAssignment(city, output);
        moves.push(largestMove(city, road, before));
        before = loads(city, road);
      }
      return moves;
    };
    const moves = days(state, 10);
    expect(Array.from(state.traffic.blendAge)).toEqual([10, 0, 0, 0]);
    // Past the first passes after the hold, each day's move is under the last one's in the hold.
    for (let d = HOLD + 1; d < moves.length; d++) expect(moves[d], `day ${d + 1}: ${moves.map((m) => m.toFixed(3)).join(", ")}`).toBeLessThan(moves[HOLD - 1] as number);
    for (let d = HOLD + 1; d < HOLD + 3; d++) expect(moves[d], `day ${d + 1}: ${moves.map((m) => m.toFixed(3)).join(", ")}`).toBeLessThan(moves[d - 1] as number);
    expect(moves.at(-1) as number).toBeLessThan(0.1);
    // With the share held at a half, as before, the routes swap by more than capacity on day 10.
    const hold = TRAFFIC_BALANCE.assignment.blendHold.value;
    TRAFFIC_BALANCE.assignment.blendHold.value = 1000;
    try {
      expect(days(fixed, 10).at(-1) as number).toBeGreaterThan(1);
    } finally {
      TRAFFIC_BALANCE.assignment.blendHold.value = hold;
    }
  }, 300_000);

  it("puts most of a bypass's settled load on it within three game days when it is built on day 10", () => {
    const state = cloneState(town);
    for (let d = 0; d < 10; d++) morningLanding(state);
    expect(state.traffic.blendAge[MORNING_PEAK]).toBeGreaterThanOrEqual(HOLD + 3);
    // Built early in the next game day, before its job starts, which then sees it.
    while (state.tick % DAY >= START - 2) step(state);
    send(state, "BuildRoad", { from: BYPASS_NORTH, to: BYPASS_SOUTH, type: "avenue" });
    expect(state.tick % DAY).toBeLessThan(START);
    expect(Array.from(state.traffic.blendAge)).toEqual([0, 0, 0, 0]);
    const bypass = straight(state, BYPASS_NORTH.x);
    // The day before's job, in flight, lands without it.
    morningLanding(state);
    expect(roadLoad(state, bypass)).toBe(0);
    // The jobs of the day it was built and the two after, which land by the third day after.
    for (let d = 0; d < 3; d++) morningLanding(state);
    expect(Math.floor(state.tick / DAY) - Math.floor(state.traffic.blendFrom / DAY)).toBe(3);
    const byDay13 = roadLoad(state, bypass);
    // Settled: a month on, the floor's moves left well under the tenth of capacity a day they started at.
    for (let d = 0; d < 30; d++) morningLanding(state);
    const settled = roadLoad(state, bypass);
    expect(settled).toBeGreaterThan(0.5);
    expect(byDay13 / settled, `${byDay13.toFixed(3)} of ${settled.toFixed(3)}`).toBeGreaterThan(0.75);
  }, 300_000);

  it("leaves every age at zero when a road is built while a job is in flight, and the next job blends at the starting share", () => {
    const state = cloneState(town);
    for (let d = 0; d < HOLD + 2; d++) morningLanding(state);
    while (state.tick % DAY !== START) step(state);
    step(state);
    const job = state.jobs.flight.find((j) => j.kind === "assignment");
    expect(job).toBeDefined();
    const aged = Array.from(state.traffic.blendAge);
    expect(aged[MORNING_PEAK]).toBeGreaterThanOrEqual(HOLD + 2);
    send(state, "BuildRoad", { from: BYPASS_NORTH, to: BYPASS_SOUTH, type: "avenue" });
    const built = state.traffic.blendFrom;
    expect(built).toBeGreaterThan(job?.start as number);
    expect(state.jobs.flight.some((j) => j.id === job?.id), "still in flight").toBe(true);
    expect(Array.from(state.traffic.blendAge)).toEqual([0, 0, 0, 0]);
    // It lands, and leaves the ages where the change put them.
    while (state.traffic.from !== job?.start) step(state);
    expect(Array.from(state.traffic.blendAge)).toEqual([0, 0, 0, 0]);
    // The next job reads age zero, blends at the starting half and lands an age of one in each period it routed.
    while (state.tick % DAY !== START) step(state);
    const input = assignmentInput(state);
    expect(Array.from(input.blendAge)).toEqual([0, 0, 0, 0]);
    expect(blendShareOf(input.blendAge[MORNING_PEAK] as number)).toBe(0.5);
    morningLanding(state);
    expect(state.traffic.blendFrom).toBe(built);
    for (let p = 0; p < TRAFFIC_PERIODS; p++) expect(state.traffic.blendAge[p], `period ${p}`).toBe(assignmentRoutes(state.traffic.from, p) ? 1 : 0);
  }, 300_000);

  it("gives the same city with the job's worker fast, late and inline, through a road built while a job is in flight", () => {
    const base = cloneState(town);
    for (let d = 0; d < HOLD + 1; d++) morningLanding(base);
    while (base.tick % DAY !== START) step(base);
    const inline = cloneState(base);
    const slow = cloneState(base);
    const fast = cloneState(base);
    // A runner that holds every input and only runs it when its land tick asks: the latest a worker can be.
    const held = new Map<number, JobData>();
    const late: JobRunner = { start: (job, input) => void held.set(job.id, input), take: (job) => runJob(job.kind, held.get(job.id) as JobData) };
    // One that runs each job the moment it starts: the earliest.
    const done = new Map<number, JobData>();
    const early: JobRunner = { start: (job, input) => void done.set(job.id, runJob(job.kind, input)), take: (job) => done.get(job.id) as JobData };
    const seq = Math.max(...base.log.map((e) => e.seq)) + 1;
    for (let k = 0; k < 2 * DAY; k++) {
      // The bypass, queued on the same tick in each, while the first job is in flight.
      if (k === 30) for (const city of [inline, slow, fast]) expect(submit(city, { seq, playerId: "p1", type: "BuildRoad", payload: { from: BYPASS_NORTH, to: BYPASS_SOUTH, type: "avenue" } }).ok).toBe(true);
      step(inline);
      step(slow, undefined, late);
      step(fast, undefined, early);
      expect(hashState(slow), `tick ${inline.tick}`).toBe(hashState(inline));
      expect(hashState(fast), `tick ${inline.tick}`).toBe(hashState(inline));
    }
    expect(inline.traffic.blendFrom).toBe(base.tick + 30);
    expect(inline.traffic.blendAge[MORNING_PEAK]).toBe(1);
  }, 300_000);
});

describe("the routes the cars drive on a road the blend keeps busy (#1001)", () => {
  /** Both directions' cars' worth that `segmentTrips` gives segment `seg` in the morning. */
  const asked = (state: SimState, seg: number): number => {
    const trips = segmentTrips(state, seg, MORNING_PEAK);
    if (!trips.ok) throw new Error(trips.reason);
    return trips.load.reduce((a, b) => a + b, 0);
  };
  /** Both directions' blended morning volume of `seg`. */
  const blended = (state: SimState, seg: number): number => trafficVolume(state, seg, MORNING_PEAK, 0) + trafficVolume(state, seg, MORNING_PEAK, 1);
  /** `state` with the last pass alone weighed, as a city before version 57 has it. */
  const lastAlone = (state: SimState): SimState => {
    const passWeight = new Float64Array(state.traffic.passWeight.length);
    passWeight.fill(1, 0, TRAFFIC_PERIODS);
    return { ...state, traffic: { ...state.traffic, passWeight } };
  };

  // Every commute driving, as the town was built to have it: with some on foot the two routes no longer take turns
  // carrying the whole morning (M6-07), and the case this test holds the answers to does not come up.
  it("gives each road the pairs of the last three passes, near its blended volume, where the last pass alone left one nearly empty", () => withoutWalking(() => {
    const state = cloneState(town);
    send(state, "BuildRoad", { from: BYPASS_NORTH, to: BYPASS_SOUTH, type: "avenue" });
    const roads = [straight(state, AVENUE_NORTH.x)[0] as number, straight(state, BYPASS_NORTH.x)[0] as number];
    let emptied = 0;
    const ratios = new Map<number, number[]>();
    for (let d = 0; d < 20; d++) {
      morningLanding(state);
      // The weights are each pass's share of the blend: the last at the share it was blended at.
      let sum = 0;
      for (let pass = 0; pass < ROUTED_PASSES; pass++) sum += passWeightOf(state.traffic, pass, MORNING_PEAK);
      expect(sum).toBeLessThanOrEqual(1);
      if (d < 10) continue;
      for (const seg of roads) {
        const volume = blended(state, seg);
        const ratio = asked(state, seg) / volume;
        // Three passes stand in for some twenty-five the blend holds once it has settled, so a day is a rough sample
        // of it: each pass may send nearly everyone down either road. No day may leave a road near empty, and over the
        // days the two must agree.
        expect(ratio, `day ${d + 1}, segment ${seg}`).toBeGreaterThan(0.2);
        expect(ratio, `day ${d + 1}, segment ${seg}`).toBeLessThan(2.2);
        ratios.set(seg, [...(ratios.get(seg) ?? []), ratio]);
        // The last pass alone, as the cars had it before: a busy road with next to none of its cars.
        if (asked(lastAlone(state), seg) < 0.1 * volume) emptied++;
      }
    }
    for (const [seg, of] of ratios) {
      const mean = of.reduce((a, b) => a + b, 0) / of.length;
      expect(mean, `segment ${seg}, on average`).toBeGreaterThan(0.75);
      expect(mean, `segment ${seg}, on average`).toBeLessThan(1.25);
    }
    expect(emptied, "a day the last pass put almost nobody on one of the two roads").toBeGreaterThan(0);
  }), 300_000);

  it("routes a pair on the pass a segment's answer names, and that route crosses the segment", () => {
    const state = cloneState(town);
    send(state, "BuildRoad", { from: BYPASS_NORTH, to: BYPASS_SOUTH, type: "avenue" });
    for (let d = 0; d < HOLD + 6; d++) morningLanding(state);
    const routes = new AssignedRoutes(state);
    let earlier = 0;
    for (const seg of [straight(state, AVENUE_NORTH.x)[0] as number, straight(state, BYPASS_NORTH.x)[0] as number]) {
      const trips = segmentTrips(state, seg, MORNING_PEAK);
      if (!trips.ok) throw new Error(trips.reason);
      for (let i = 0; i < trips.origin.length; i++) {
        const o = trips.origin[i] as number;
        const d = trips.destination[i] as number;
        if (o === d) continue;
        const pass = trips.pass[i] as number;
        if (pass > 0) earlier++;
        const route = routes.route(o, d, MORNING_PEAK, pass);
        expect(route && Array.from(route.segments).includes(seg), `pair ${o} to ${d} on pass ${pass}`).toBe(true);
      }
    }
    expect(earlier, "a pair found on an earlier pass").toBeGreaterThan(0);
    expect(() => routes.route(0, 1, MORNING_PEAK, ROUTED_PASSES)).toThrow(RangeError);
  }, 300_000);
});
