import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { createState, deserialize, hashState, serialize, step, submit, type SimState } from "../src/index";
import { TIME_BALANCE } from "../src/index";
import { NONE, isSegment, segmentIdLimit } from "../src/roads/network";
import { freeFlowTime } from "../src/roads/routing";
import { INLINE_JOBS, runJob, type JobData, type JobRunner } from "../src/jobs/jobs";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, assignmentInput, runAssignment } from "../src/traffic/assign";
import { replayFrom } from "../src/replay";
import { TRAFFIC_PERIODS, isRoadSegment, trafficStamp, trafficTime, trafficVolume } from "../src/traffic/traffic";
import { assignmentOn } from "./assignment-switch";
import { credited } from "./credited";
import { FULL_DEMAND, holdDemand } from "./demand-helper";

// M5-13 (#477): assignment in a town that runs. A small town grown on seed
// 2026 south of its north outside connection, as the trips' (trips.test.ts):
// a street in from the connection's stub and a quarter of 4 by 4 street
// blocks of homes, shops, offices and factories, grown for a month with
// every bar held full.

const DAY = TIME_BALANCE.ticksPerDay;
const START = TRAFFIC_BALANCE.assignment.startTick.value;
const LAND = TRAFFIC_BALANCE.assignment.landAfterTicks.value;
const MORNING = 0;
const P = TRAFFIC_PERIODS;
const STUB = { x: 5592, z: 200 };
const GATE = { x: 5592, z: 960 };
const SPACING = 96;
const QUARTER = ["rcri", "rorr", "rrcr", "orri"];
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const command = { seq: ++seq, playerId: "p1", type, payload };
  const result = submit(state, command);
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(command.seq);
}

/** Queues a command for the next step, which applies it before that tick's jobs. */
function queue(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
}

/** The dog-leg the detour town is reached by instead of the straight street. */
const BEND = { x: 6200, z: 580 };

/** The town, reached from the stub by the straight street, or by a dog-leg east of it. */
function grownTown(access: "direct" | "detour" = "direct"): SimState {
  const state = credited(createState(2026));
  if (access === "direct") send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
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
    depth: SPACING - 10,
    width: SPACING - 10,
    type: "street",
  });
  QUARTER.forEach((line, row) =>
    [...line].forEach((letter, col) => {
      const bx = x + col * SPACING;
      const mid = z + row * SPACING + SPACING / 2;
      send(state, "ZoneCells", { zone: LETTER[letter], density: 1, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] });
    }),
  );
  holdDemand(FULL_DEMAND, () => {
    for (let k = 0; k < 30 * DAY; k++) step(state);
  });
  return state;
}

/** Steps until the step that lands the next assignment has run. */
function untilLanded(state: SimState, runner: JobRunner = INLINE_JOBS): void {
  const from = state.traffic.from;
  for (let k = 0; k < 2 * DAY && state.traffic.from === from; k++) step(state, undefined, runner);
  expect(state.traffic.from).not.toBe(from);
}

/** Steps to the tick a job starts on, without running it: the next step starts it. */
function toStartTick(state: SimState): void {
  while (state.tick % DAY !== START) step(state);
}

/** Every live road segment's morning volume. */
function morning(state: SimState): Float64Array {
  return Float64Array.from({ length: segmentIdLimit(state.roads) }, (_, seg) => (isRoadSegment(state.roads, seg) ? trafficVolume(state, seg, MORNING) : 0));
}

/** The live segment whose ends are nearest `a` and `b`. */
function segmentNear(state: SimState, a: { x: number; z: number }, b: { x: number; z: number }): number {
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

// The daily job ships off until #478; every test here runs it.
let restore: () => void = () => undefined;
let town: SimState;
beforeAll(() => {
  restore = assignmentOn();
  town = grownTown();
}, 300_000);
afterAll(() => restore());

describe("assignment in a town (#477)", () => {
  it("lands once a game day, on the tick chosen when it started", () => {
    const state = cloneState(town);
    toStartTick(state);
    step(state);
    const job = state.jobs.flight.find((j) => j.kind === "assignment");
    expect(job?.start).toBe(state.tick - 1);
    expect(job?.land).toBe(state.tick - 1 + LAND);
    while (state.tick <= (job?.land ?? 0)) step(state);
    expect(state.traffic.from).toBe(job?.start);
    expect(state.jobs.flight.some((j) => j.kind === "assignment")).toBe(false);
    expect(morning(state).some((v) => v > 0)).toBe(true);
  });

  it("settles over ten game days with nothing changing, each day's change smaller than the last", () => {
    // The city held still: the same city each day, one job a day on it, as
    // a town where nothing moves would run.
    const state = cloneState(town);
    let before = morning(state);
    const changes: number[] = [];
    for (let day = 0; day < 10; day++) {
      const input = assignmentInput(state);
      const output = runAssignment(input);
      state.tick += DAY;
      applyAssignment(state, output);
      const now = morning(state);
      let change = 0;
      for (let seg = 0; seg < now.length; seg++) change += Math.abs((now[seg] ?? 0) - (before[seg] ?? 0));
      changes.push(change);
      before = now;
    }
    expect(changes[0]).toBeGreaterThan(0);
    for (let k = 1; k < changes.length; k++) expect(changes[k], `day ${k + 1}: ${changes.join(", ")}`).toBeLessThan(changes[k - 1] as number);
    expect(changes.at(-1) as number).toBeLessThan((changes[0] as number) / 10);
  });

  it("moves traffic off the old route onto a bypass over the next game days", () => {
    // Reached by the dog-leg, which carries everything bound out of town.
    const state = grownTown("detour");
    for (let k = 0; k < 4; k++) untilLanded(state);
    const old = segmentNear(state, STUB, BEND);
    const oldBefore = trafficVolume(state, old, MORNING);
    expect(oldBefore).toBeGreaterThan(0);
    // The bypass: the straight street from the stub to the town.
    send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
    const bypass = segmentNear(state, STUB, GATE);
    expect(trafficVolume(state, bypass, MORNING)).toBe(0);
    const olds = [oldBefore];
    const bypasses = [0];
    for (let k = 0; k < 3; k++) {
      untilLanded(state);
      olds.push(trafficVolume(state, old, MORNING));
      bypasses.push(trafficVolume(state, bypass, MORNING));
    }
    // The first job to start after the build lands its first blend on the bypass.
    for (let k = 1; k < olds.length; k++) {
      expect(olds[k], `old route: ${olds.join(", ")}`).toBeLessThan(olds[k - 1] as number);
      expect(bypasses[k], `bypass: ${bypasses.join(", ")}`).toBeGreaterThan(bypasses[k - 1] as number);
    }
    expect(bypasses.at(-1) as number).toBeGreaterThan(olds.at(-1) as number);
  });

  it("lands nothing on a segment changed between a job's start and land ticks, nor on one that took its id", () => {
    const state = cloneState(town);
    for (let k = 0; k < 2; k++) untilLanded(state);
    // Two busy streets in the grid: one split by a new street onto its middle, one bulldozed.
    const r = state.roads;
    const busy = [...morning(state).entries()].filter(([seg, v]) => v > 0 && (r.segFlags[seg] ?? 0) === 1).sort((p, q) => (q[1] as number) - (p[1] as number));
    const ends = (seg: number) => ({ a: r.segA[seg] ?? 0, b: r.segB[seg] ?? 0 });
    const split = busy.map(([seg]) => seg).find((seg) => (r.segLength[seg] ?? 0) > 60) as number;
    const gone = busy.map(([seg]) => seg).find((seg) => seg !== split && ends(seg).a !== ends(split).a && ends(seg).b !== ends(split).b && ends(seg).a !== ends(split).b && ends(seg).b !== ends(split).a) as number;
    const kept = busy.map(([seg]) => seg).find((seg) => seg !== split && seg !== gone) as number;
    expect([split, gone, kept].every((s) => s !== undefined)).toBe(true);
    const keptBefore = trafficVolume(state, kept, MORNING);

    toStartTick(state);
    step(state);
    const job = state.jobs.flight.find((j) => j.kind === "assignment");
    expect(job).toBeDefined();
    // Between start and land: a street from off the grid onto the split segment's middle, and the bulldozer.
    const sa = { x: r.nodeX[ends(split).a] ?? 0, z: r.nodeZ[ends(split).a] ?? 0 };
    const sb = { x: r.nodeX[ends(split).b] ?? 0, z: r.nodeZ[ends(split).b] ?? 0 };
    const mid = { x: (sa.x + sb.x) / 2, z: (sa.z + sb.z) / 2 };
    const across = sa.x === sb.x ? { x: mid.x + 30, z: mid.z } : { x: mid.x, z: mid.z + 30 };
    send(state, "BuildRoad", { from: across, to: mid, type: "street" });
    // The split's first piece took the old id back.
    expect(isSegment(r, split)).toBe(true);
    expect(trafficStamp(state.traffic, split)).toBe(state.tick - 1);
    const ga = ends(gone);
    send(state, "BulldozeRoad", { segments: [gone], ends: [[r.nodeX[ga.a], r.nodeZ[ga.a], r.nodeX[ga.b], r.nodeZ[ga.b]]], types: ["street"] });
    expect(isSegment(r, gone)).toBe(false);
    // Before the land tick, the changed segment reads empty at free-flow, whatever the arrays still hold for its id.
    expect(trafficVolume(state, split, MORNING)).toBe(0);
    expect(state.tick).toBeLessThan(job?.land as number);
    while (state.tick <= (job?.land as number)) step(state);
    expect(state.traffic.from).toBe(job?.start);
    // After the land tick: the new piece on the old id is empty at its free-flow time, and so is what the arrays hold for it.
    expect(trafficVolume(state, split, MORNING)).toBe(0);
    for (let p = 0; p < P; p++) {
      expect(state.traffic.volume[split * P + p]).toBe(0);
      expect(state.traffic.time[split * P + p]).toBe(freeFlowTime(state.roads, split, true));
      expect(state.traffic.volume[gone * P + p] ?? 0).toBe(0);
    }
    expect(trafficTime(state, split, MORNING)).toBe(freeFlowTime(state.roads, split, true));
    // A segment nobody touched got the job's volume.
    expect(trafficVolume(state, kept, MORNING)).toBeGreaterThan(0);
    expect(trafficVolume(state, kept, MORNING)).not.toBe(keptBefore);
    // The next job, started after the change, gives the new piece its first blend.
    untilLanded(state);
    expect(trafficVolume(state, split, MORNING) + trafficVolume(state, split, 1) + trafficVolume(state, split, 2)).toBeGreaterThan(0);
  });

  it("gives the same city run inline, with a slow worker and through a save between start and land", () => {
    const base = cloneState(town);
    toStartTick(base);
    const inline = cloneState(base);
    // A runner that holds every input and only runs it when its land tick asks: the latest a worker can be.
    const held = new Map<number, JobData>();
    const late: JobRunner = { start: (job, input) => void held.set(job.id, input), take: (job) => runJob(job.kind, held.get(job.id) as JobData) };
    const slow = cloneState(base);
    const saved = cloneState(base);
    for (let k = 0; k < 2 * DAY; k++) {
      step(inline);
      step(slow, undefined, late);
      step(saved);
      expect(hashState(slow), `tick ${inline.tick}`).toBe(hashState(inline));
      expect(hashState(saved)).toBe(hashState(inline));
      // Save and load between the first job's start and land ticks.
      if (saved.tick === base.tick + LAND / 2) {
        const loaded = deserialize(serialize(saved)).state;
        expect(hashState(loaded)).toBe(hashState(saved));
        Object.assign(saved, loaded);
      }
    }
    expect(inline.traffic.from).toBeGreaterThan(base.tick - 1);
  });

  it("replays to the same state hash, volumes and stamps included", () => {
    // A city saved as the run begins, then three game days with roads built
    // and bulldozed on them, replayed from the save.
    const start = cloneState(town);
    const live = cloneState(town);
    const logFrom = live.log.length;
    const corner = { x: GATE.x + 2 * SPACING, z: GATE.z + 4 * SPACING };
    for (let k = 0; k < 3 * DAY; k++) {
      if (k === START + 3) queue(live, "BuildRoad", { from: corner, to: { x: corner.x + 120, z: corner.z + 60 }, type: "street" });
      step(live);
    }
    expect(live.traffic.from).toBeGreaterThan(start.tick);
    const replayed = replayFrom(start, live.log.slice(logFrom), live.tick);
    expect(hashState(replayed)).toBe(hashState(live));
    expect(replayed.traffic.stamp).toEqual(live.traffic.stamp);
    expect(replayed.traffic.volume).toEqual(live.traffic.volume);
  });

  it("gives the same output from the same input on every run", () => {
    const state = cloneState(town);
    const input = assignmentInput(state);
    const a = runAssignment(input);
    const b = runAssignment(assignmentInput(state));
    for (const key of ["volume", "freight", "time", "routed"] as const) expect(Buffer.from(a[key].buffer).equals(Buffer.from(b[key].buffer))).toBe(true);
    // The freight part is kept apart and never more than the whole.
    for (let i = 0; i < a.volume.length; i++) expect(a.freight[i] as number).toBeLessThanOrEqual((a.volume[i] as number) + 1e-9);
    expect(a.freight.some((v) => v > 0)).toBe(true);
  });
});
