// M5-23 (#487): save and resume through traffic. A scripted session on seed
// 2026, credited and funded: the assignment town's quarter of homes, shops,
// offices and factories (assignment-quarter.ts) off the north outside
// connection, a diamond interchange south of it whose street joins the
// quarter, a plan of two avenues of which one is built, and a second plan
// whose corridor is reserved over ground zoned beside it. The daily
// assignment runs in the step (the inline runner), and the travel table
// rebuilds slowly, a few nodes a step, so a rebuild spans many ticks.
//
// It runs once straight through, and again saved and loaded half way,
// between an assignment's start and land ticks, on a tick of its landing,
// during a travel table rebuild, and through the autosave's path. Every run
// must end on the same state hash, and the log replays to it from the seed.

import { describe, expect, it } from "vitest";
import {
  ROUTING_BALANCE,
  TIME_BALANCE,
  captureState,
  createCaptureBuffers,
  createState,
  deserialize,
  hashState,
  isPlan,
  planItems,
  planName,
  replayFrom,
  reservedCells,
  roadTypeIndex,
  serialize,
  serializeDetachedSteps,
  step,
  travelTimesReady,
  type SimState,
  type SnapshotBuffer,
} from "../src/index";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { diamondInterchange } from "../src/roads/interchange";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { credited } from "./credited";
import { FULL_DEMAND, holdDemand } from "./demand-helper";
import { funded } from "./funds";
import { submit } from "./seen-ends";
import { withValue } from "./with-value";

const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
/** Game days in the session: enough for a dozen assignments, every period routed more than once. */
const DAYS = 14;
const STEPS = DAYS * DAY;
const START = TRAFFIC_BALANCE.assignment.startTick.value;
const LAND = TRAFFIC_BALANCE.assignment.landAfterTicks.value;
/** Nodes a travel rebuild settles a step: few, so a rebuild takes many ticks and save points fall inside one. */
const SLOW_REBUILD = 40;

/** The assignment town's quarter (assignment-quarter.ts): 4 by 4 street blocks south of the north connection's stub. */
const STUB = { x: 5592, z: 200 };
const GATE = { x: 5592, z: 960 };
const SPACING = 96;
const QX = GATE.x - 2 * SPACING;
const QUARTER = ["rcri", "rorr", "rrcr", "orri"];
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };
/** The quarter's south edge, where the interchange's street joins it. */
const SOUTH = GATE.z + 4 * SPACING;
/** The interchange's centre: its street runs north from here to the quarter's south edge. */
const DIAMOND_AT = { x: GATE.x, z: SOUTH + 400 };

/** The first plan: an avenue east from the quarter's middle row, then south. Only the first item is built. */
const PLAN_ONE: unknown[] = [
  { kind: "road", from: { x: QX + 4 * SPACING, z: GATE.z + 2 * SPACING }, to: { x: QX + 4 * SPACING + 300, z: GATE.z + 2 * SPACING }, type: "avenue" },
  { kind: "road", from: { x: QX + 4 * SPACING + 300, z: GATE.z + 2 * SPACING }, to: { x: QX + 4 * SPACING + 300, z: SOUTH + 200 }, type: "avenue" },
];
/** The second plan: an avenue beside the interchange's street, over ground zoned for homes. Its corridor is reserved. */
const PLAN_TWO: unknown[] = [{ kind: "road", from: { x: DIAMOND_AT.x + 40, z: SOUTH + 40 }, to: { x: DIAMOND_AT.x + 40, z: SOUTH + 180 }, type: "avenue" }];
/** Homes east of the interchange's street, north of the highway, under the second plan and beside it. */
const BESIDE_DIAMOND = { zone: "residential", density: 1, rects: [{ from: { x: DIAMOND_AT.x + 33, z: SOUTH + 30 }, to: { x: DIAMOND_AT.x + 33, z: SOUTH + 190 }, width: 54 }] };

/** When the plans are drawn, built and reserved. */
const PLAN_DAY = 3;
const RESERVE_DAY = 5;

/** The commands of the session, by the step they are sent on. Each must apply. */
function script(): Map<number, { type: string; payload: unknown } | ((state: SimState) => { type: string; payload: unknown })> {
  const s = new Map<number, { type: string; payload: unknown } | ((state: SimState) => { type: string; payload: unknown })>();
  s.set(0, { type: "BuildRoad", payload: { from: STUB, to: GATE, type: "street" } });
  s.set(1, {
    type: "BuildRoadGrid",
    payload: {
      origin: { x: QX, z: GATE.z },
      along: { x: QX + 4 * SPACING, z: GATE.z },
      across: { x: QX, z: GATE.z + 4 * SPACING },
      depth: SPACING - 10,
      width: SPACING - 10,
      type: "street",
    },
  });
  QUARTER.forEach((line, row) =>
    [...line].forEach((letter, col) => {
      const bx = QX + col * SPACING;
      const mid = GATE.z + row * SPACING + SPACING / 2;
      s.set(2 + row * 4 + col, { type: "ZoneCells", payload: { zone: LETTER[letter], density: 1, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] } });
    }),
  );
  // The interchange from day 1, a road a step.
  diamondInterchange(DIAMOND_AT.x, DIAMOND_AT.z).forEach((road, i) => s.set(DAY + 20 + i, { type: "BuildRoad", payload: road.payload }));
  // Day 3: the first plan, drawn, then one of its two items built.
  s.set(PLAN_DAY * DAY + 30, { type: "CreatePlan", payload: { name: "East avenue" } });
  s.set(PLAN_DAY * DAY + 31, (state) => ({ type: "AddPlanItems", payload: { plan: planNamed(state, "East avenue"), items: PLAN_ONE } }));
  s.set((PLAN_DAY + 1) * DAY + 50, (state) => {
    const plan = planNamed(state, "East avenue");
    return { type: "BuildPlan", payload: { plan, items: [planItems(state.plans, plan)[0]] } };
  });
  // Day 5: the second plan, over ground zoned for homes, its corridor reserved.
  s.set(RESERVE_DAY * DAY + 5, { type: "CreatePlan", payload: { name: "Interchange avenue" } });
  s.set(RESERVE_DAY * DAY + 6, (state) => ({ type: "AddPlanItems", payload: { plan: planNamed(state, "Interchange avenue"), items: PLAN_TWO } }));
  s.set(RESERVE_DAY * DAY + 7, (state) => ({ type: "SetPlanReserved", payload: { plan: planNamed(state, "Interchange avenue"), reserved: true } }));
  s.set(RESERVE_DAY * DAY + 8, { type: "ZoneCells", payload: BESIDE_DIAMOND });
  // A street across the quarter's south-west block's back on day 9, so a rebuild starts in the second half.
  s.set(9 * DAY + 60, { type: "BuildRoad", payload: { from: { x: QX - 200, z: SOUTH }, to: { x: QX, z: SOUTH }, type: "street" } });
  return s;
}

/** The id of the live plan named `name`. */
function planNamed(state: SimState, name: string): number {
  for (let id = 0; id < state.plans.planFlags.length; id++) if (isPlan(state.plans, id) && planName(state.plans, id) === name) return id;
  throw new Error(`no plan named ${name}`);
}

const SCRIPT = script();

/**
 * One step `i` of the session: the command the script has for it, then a
 * step. Two runs that reach step `i` with the same state send the same
 * command, so a run loaded half way sends what the straight one did. The
 * speed changes every five game days and a half.
 */
function drive(state: SimState, i: number): void {
  const entry = SCRIPT.get(i);
  const command = typeof entry === "function" ? entry(state) : entry;
  if (command) {
    const result = submit(state, { seq: 2 * i, playerId: i < RESERVE_DAY * DAY ? "p1" : "p2", ...command });
    if (!result.ok) throw new Error(`step ${i}: ${command.type} refused: ${result.reason}`);
  }
  if (i % 550 === 11) {
    const speed = [1, 4, 2][(i / 550) % 3 | 0];
    const result = submit(state, { seq: 2 * i + 1, playerId: "p1", type: "SetSpeed", payload: { speed } });
    if (!result.ok) throw new Error(`step ${i}: SetSpeed refused: ${result.reason}`);
  }
  step(state);
}

/** The balance the session runs under: every bar held full, and slow travel rebuilds. */
function inSession<T>(body: () => T): T {
  return withValue(ROUTING_BALANCE.travelTimes, "rebuildSettlesPerTick", SLOW_REBUILD, () => holdDemand(FULL_DEMAND, body));
}

const base = (): SimState => credited(funded(createState(SEED)));

function run(state: SimState, from: number, to: number): SimState {
  inSession(() => {
    for (let i = from; i < to; i++) drive(state, i);
  });
  return state;
}

function finish(steps: Generator<undefined, Uint8Array, undefined>): Uint8Array {
  for (;;) {
    const part = steps.next();
    if (part.done) return part.value;
  }
}

/** What the straight run saw on the way, to show each part of it had work to do. */
interface Seen {
  /** Steps on which an assignment was in flight: started and not yet landed. */
  inFlight: number[];
  /** Steps on which an assignment was landing: past its first land tick and before its last. */
  landing: number[];
  /** Steps on which the travel table was rebuilding. */
  rebuilding: number[];
  /** Assignments landed, by the change of `traffic.from`. */
  landed: number;
  /** Most highway and highway ramp segments standing. */
  highways: number;
  ramps: number;
}

function straightRun(): { state: SimState; seen: Seen } {
  const state = base();
  const seen: Seen = { inFlight: [], landing: [], rebuilding: [], landed: 0, highways: 0, ramps: 0 };
  const highway = roadTypeIndex("highway");
  const ramp = roadTypeIndex("highwayRamp");
  let from = state.traffic.from;
  inSession(() => {
    for (let i = 0; i < STEPS; i++) {
      drive(state, i);
      const job = state.jobs.flight.find((j) => j.kind === "assignment");
      if (job) (state.tick < job.land ? seen.inFlight : seen.landing).push(i + 1);
      if (!travelTimesReady(state)) seen.rebuilding.push(i + 1);
      if (state.traffic.from !== from) {
        seen.landed++;
        from = state.traffic.from;
      }
    }
  });
  const net = state.roads;
  for (let seg = 0; seg < segmentIdLimit(net); seg++) {
    if (!isSegment(net, seg)) continue;
    if (net.segType[seg] === highway) seen.highways++;
    if (net.segType[seg] === ramp) seen.ramps++;
  }
  return { state, seen };
}

/** A save point inside `steps` past `after`, so it lands in the second half when it can. */
const pick = (steps: readonly number[], after: number): number => steps.find((s) => s > after) ?? steps.at(-1) ?? -1;

describe("M5 close-out: save and resume through plans, a reserved corridor, an interchange and the daily assignment", () => {
  const { state: straight, seen } = straightRun();
  const want = hashState(straight);
  const half = STEPS / 2;

  it("the straight run builds part of a plan, reserves a corridor, builds an interchange and lands an assignment a day", () => {
    expect(seen.landed, "assignments landed").toBeGreaterThanOrEqual(DAYS - 2);
    expect(seen.highways, "highway segments").toBeGreaterThan(0);
    expect(seen.ramps, "highway ramp segments: four ramps").toBeGreaterThanOrEqual(4);
    const east = planNamed(straight, "East avenue");
    expect(planItems(straight.plans, east), "the first plan keeps its unbuilt item").toHaveLength(1);
    expect(straight.log.filter((e) => e.type === "BuildPlan"), "one build").toHaveLength(1);
    expect(reservedCells(straight).length, "cells under the reserved corridor").toBeGreaterThan(0);
    expect(seen.inFlight.length, "steps with an assignment in flight").toBeGreaterThan(0);
    expect(seen.landing.length, "steps with an assignment landing in parts").toBeGreaterThan(0);
    expect(seen.rebuilding.some((s) => s > half), "a travel rebuild in the second half").toBe(true);
    let volume = 0;
    for (const v of straight.traffic.volume) volume += v;
    expect(volume, "cars on the roads").toBeGreaterThan(0);
    expect(START).toBeGreaterThanOrEqual(0);
    expect(LAND).toBeGreaterThan(0);
  });

  it("half way, save, load, the rest ends on the straight hash", () => {
    let s = run(base(), 0, half);
    s = deserialize(serialize(s)).state;
    run(s, half, STEPS);
    expect(hashState(s)).toBe(want);
  });

  const points: [string, () => number][] = [
    ["between an assignment's start and land ticks", () => pick(seen.inFlight, half)],
    ["on a tick of an assignment's landing", () => pick(seen.landing, half)],
    ["during a travel table rebuild", () => pick(seen.rebuilding, half)],
    ["between the plan's build and the reserve", () => PLAN_DAY * DAY + 75],
    ["right after the corridor is reserved", () => RESERVE_DAY * DAY + 8],
  ];
  for (const [what, at] of points) {
    it(`a save ${what} ends on the straight hash`, () => {
      const point = at();
      expect(point, what).toBeGreaterThan(0);
      let s = run(base(), 0, point);
      s = deserialize(serialize(s)).state;
      run(s, point, STEPS);
      expect(hashState(s)).toBe(want);
    });
  }

  it("a reload every two game days through the autosave path, with kept buffers, ends on the straight hash", () => {
    const capture = createCaptureBuffers();
    const out: SnapshotBuffer = { buffer: null };
    let s = base();
    for (let at = 0; at < STEPS; at += 2 * DAY + 37) {
      run(s, at, Math.min(STEPS, at + 2 * DAY + 37));
      s = deserialize(finish(serializeDetachedSteps(captureState(s, capture), out)).slice()).state;
    }
    expect(hashState(s)).toBe(want);
  });

  it("the log replays to the straight hash from the seed alone", () => {
    const replayed = inSession(() => replayFrom(base(), straight.log, straight.tick));
    expect(hashState(replayed)).toBe(want);
  });
});
