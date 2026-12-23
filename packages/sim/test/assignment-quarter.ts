// The assignment town (M5-13, #477): a small town grown on seed 2026 south
// of its north outside connection, as the trips' (trips.test.ts): a street
// in from the connection's stub and a quarter of 4 by 4 street blocks of
// homes, shops, offices and factories, grown for a month with every bar
// held full. Shared by the assignment's tests and the trip queries' (#489).
// The daily job ships off until #478: a test that wants it on calls
// `assignmentOn` before growing the town.

import { expect } from "vitest";
import { createState, step, submit, type SimState } from "../src/index";
import { TIME_BALANCE } from "../src/index";
import { NONE, isSegment, segmentIdLimit } from "../src/roads/network";
import { INLINE_JOBS, type JobRunner } from "../src/jobs/jobs";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { assignmentRoutes } from "../src/traffic/assign";
import { TRAFFIC_PERIODS, isRoadSegment, trafficRoadVolume } from "../src/traffic/traffic";
import { credited } from "./credited";
import { FULL_DEMAND, holdDemand } from "./demand-helper";

export const DAY = TIME_BALANCE.ticksPerDay;
export const START = TRAFFIC_BALANCE.assignment.startTick.value;
export const LAND = TRAFFIC_BALANCE.assignment.landAfterTicks.value;
/** The ticks a job lands over, the last `LAND` after its start (#592). */
export const PARTS = TRAFFIC_BALANCE.assignment.landTicks.value;
export const MORNING = 0;
export const P = TRAFFIC_PERIODS;
export const STUB = { x: 5592, z: 200 };
export const GATE = { x: 5592, z: 960 };
export const SPACING = 96;
const QUARTER = ["rcri", "rorr", "rrcr", "orri"];
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };

let seq = 0;
export function send(state: SimState, type: string, payload: unknown): void {
  const command = { seq: ++seq, playerId: "p1", type, payload };
  const result = submit(state, command);
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(command.seq);
}

/** Queues a command for the next step, which applies it before that tick's jobs. */
export function queue(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
}

/** The dog-leg the detour town is reached by instead of the straight street. */
export const BEND = { x: 6200, z: 580 };

/**
 * The town, reached from the stub by the straight street, or by a dog-leg
 * east of it; the straight road a street unless `link` says otherwise. Its
 * blocks are zoned from `map`, rows north to south, by the letters of
 * `QUARTER`; any other letter leaves a block unzoned.
 */
export function grownTown(access: "direct" | "detour" = "direct", link = "street", map: readonly string[] = QUARTER): SimState {
  const state = credited(createState(2026));
  if (access === "direct") send(state, "BuildRoad", { from: STUB, to: GATE, type: link });
  else {
    send(state, "BuildRoad", { from: STUB, to: BEND, type: "street" });
    send(state, "BuildRoad", { from: BEND, to: GATE, type: "street" });
  }
  const x = GATE.x - 2 * SPACING;
  const z = GATE.z;
  send(state, "BuildRoadGrid", {
    origin: { x, z },
    along: { x: x + 4 * SPACING, z },
    across: { x, z: z + 4 * SPACING },
    depth: SPACING - 12,
    width: SPACING - 12,
    type: "street",
  });
  map.forEach((line, row) =>
    [...line].forEach((letter, col) => {
      if (LETTER[letter]) zoneBlock(state, col, row, LETTER[letter]);
    }),
  );
  holdDemand(FULL_DEMAND, () => {
    for (let k = 0; k < 30 * DAY; k++) step(state);
  });
  return state;
}

/** Zones block `col`, `row` of the town's quarter, counted from its north-west corner, with `zone` at density 1. */
export function zoneBlock(state: SimState, col: number, row: number, zone: string): void {
  const bx = GATE.x - 2 * SPACING + col * SPACING;
  const mid = GATE.z + row * SPACING + SPACING / 2;
  send(state, "ZoneCells", { zone, density: 1, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] });
}

/** Steps until the step that lands the next assignment has run. */
export function untilLanded(state: SimState, runner: JobRunner = INLINE_JOBS): void {
  const from = state.traffic.from;
  for (let k = 0; k < 2 * DAY && state.traffic.from === from; k++) step(state, undefined, runner);
  expect(state.traffic.from).not.toBe(from);
}

/** Steps to the tick a job starts on, without running it: the next step starts it. */
export function toStartTick(state: SimState): void {
  while (state.tick % DAY !== START) step(state);
}

/** Every live road segment's volume in `period`, both directions together, the morning peak unless given. */
export function morning(state: SimState, period = MORNING): Float64Array {
  return Float64Array.from({ length: segmentIdLimit(state.roads) }, (_, seg) => (isRoadSegment(state.roads, seg) ? trafficRoadVolume(state, seg, period) : 0));
}

/** Steps until a job that routed period `period` has landed: each job routes the periods the schedule gives its game day (#569). */
export function untilPeriodLanded(state: SimState, period: number): void {
  for (let k = 0; k < P; k++) {
    untilLanded(state);
    if (assignmentRoutes(state.traffic.from, period)) return;
  }
  throw new Error(`no job routed period ${period} in ${P} landings`);
}

/** The live segment whose ends are nearest `a` and `b`. */
export function segmentNear(state: SimState, a: { x: number; z: number }, b: { x: number; z: number }): number {
  const r = state.roads;
  let best = NONE;
  let bestD = Infinity;
  for (let seg = 0; seg < segmentIdLimit(r); seg++) {
    if (!isSegment(r, seg)) continue;
    const na = r.segA[seg] ?? 0;
    const nb = r.segB[seg] ?? 0;
    const d1 = Math.hypot((r.nodeX[na] ?? 0) - a.x, (r.nodeZ[na] ?? 0) - a.z) + Math.hypot((r.nodeX[nb] ?? 0) - b.x, (r.nodeZ[nb] ?? 0) - b.z);
    const d2 = Math.hypot((r.nodeX[nb] ?? 0) - a.x, (r.nodeZ[nb] ?? 0) - a.z) + Math.hypot((r.nodeX[na] ?? 0) - b.x, (r.nodeZ[na] ?? 0) - b.z);
    const d = Math.min(d1, d2);
    if (d < bestD) {
      best = seg;
      bestD = d;
    }
  }
  return best;
}
