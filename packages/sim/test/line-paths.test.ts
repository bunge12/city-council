// M6-08 (#1062): a line's path and its wait. The assignment job routes each
// line from stop to stop at free-flow time on its copy of the roads, times
// each hop in every period from the figures it copied, and the landing
// writes them, so the wait is the morning round trip over the line's buses.

import { describe, expect, it } from "vitest";
import {
  INLINE_JOBS,
  hashState,
  isLine,
  lineBroken,
  linePathOf,
  lineRoundTrip,
  lineWait,
  planPlaceStop,
  step,
  hopStops,
  createBareState,
  type Command,
  type CommandResult,
  type SimState,
} from "../src/index";
import { MORNING_PEAK, TRAFFIC_FIGURES, TRAFFIC_PERIODS } from "../src/traffic/traffic";
import { applyAssignment, assignmentInput, runAssignment } from "../src/traffic/assign";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { freeFlowTime } from "../src/roads/routing";
import { runJob, type JobData, type JobRunner } from "../src/jobs/jobs";
import { cloneState } from "../src/state";
import { isSegment } from "../src/roads/network";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit, withEnds } from "./seen-ends";

const P = TRAFFIC_PERIODS;
const DWELL = TRAFFIC_BALANCE.modes.bus.dwellSeconds.value;

/** Flat ground, where the stops' tests build. */
const [X, Z] = [5500, 1500];

let seq = 0;
const command = (type: string, payload: unknown): Command => ({ seq: ++seq, playerId: "p1", type, payload });

function run(state: SimState, c: Command): CommandResult {
  const result = submit(state, c);
  if (!result.ok) return result;
  let dropped = step(state);
  while (state.pending.length > 0) dropped = step(state);
  const lost = dropped[0];
  return lost ? { ok: false, reason: lost.reason } : result;
}

function ok(state: SimState, c: Command): void {
  expect(run(state, c), c.type).toEqual({ ok: true });
}

const city = (): SimState => credited(funded(createBareState(2026)));

function road(state: SimState, x0: number, z0: number, x1: number, z1: number, type = "street"): void {
  ok(state, command("BuildRoad", { from: { x: x0, z: z0 }, to: { x: x1, z: z1 }, type }));
}

/** The live segment from (x0, z0) to (x1, z1), either way. */
function segmentBetween(state: SimState, x0: number, z0: number, x1: number, z1: number): number {
  const net = state.roads;
  const at = (node: number, x: number, z: number) => Math.abs((net.nodeX[node] ?? 0) - x) < 1 && Math.abs((net.nodeZ[node] ?? 0) - z) < 1;
  for (let seg = 0; seg < net.segFlags.length; seg++) {
    if (!isSegment(net, seg)) continue;
    const a = net.segA[seg] ?? -1;
    const b = net.segB[seg] ?? -1;
    if ((at(a, x0, z0) && at(b, x1, z1)) || (at(a, x1, z1) && at(b, x0, z0))) return seg;
  }
  return expect.fail(`no segment from ${x0},${z0} to ${x1},${z1}`);
}

function place(state: SimState, x: number, z: number): number {
  const plan = planPlaceStop(state, { x, z });
  if (!plan.ok) return expect.fail(plan.reason);
  ok(state, command("PlaceStop", { x, z }));
  return plan.plan.id;
}

function makeLine(state: SimState, stops: number[]): number {
  let id = 0;
  while (isLine(state.lines, id)) id++;
  ok(state, command("CreateLine", { stops }));
  return id;
}

/** Runs the assignment job on the state as it is and lands it whole, as a game day's job does. */
function land(state: SimState): void {
  applyAssignment(state, runAssignment(assignmentInput(state)));
}

/** The segments a hop's path drives, and whether each is driven from A to B. */
function driven(path: readonly number[]): { seg: number; forward: boolean }[] {
  return path.map((edge) => ({ seg: edge >> 1, forward: (edge & 1) === 0 }));
}

describe("a line's path (#1062)", () => {
  it("drives a line along one avenue on the avenue's segments, out on them and back on the same ones the other way", () => {
    const state = city();
    road(state, X - 600, Z, X, Z, "avenue");
    road(state, X, Z, X + 600, Z, "avenue");
    // A side street, so the avenue's middle node is a junction.
    road(state, X, Z, X, Z + 400);
    const west = segmentBetween(state, X - 600, Z, X, Z);
    const east = segmentBetween(state, X, Z, X + 600, Z);
    const [a, b, c] = [place(state, X - 400, Z), place(state, X + 100, Z), place(state, X + 400, Z)];
    const line = makeLine(state, [a, b, c]);
    expect(linePathOf(state, line)).toBeNull();
    land(state);
    const row = linePathOf(state, line);
    if (row === null) return expect.fail("no figures landed");
    expect(row.from).toBe(state.traffic.from);
    expect(row.loop).toBe(false);
    expect(row.served).toBe(3);
    expect(hopStops(row)).toEqual([
      [a, b],
      [b, c],
      [c, b],
      [b, a],
    ]);
    const [ab, bc, cb, ba] = row.hops.map((hop) => driven(hop.path)) as [ReturnType<typeof driven>, ReturnType<typeof driven>, ReturnType<typeof driven>, ReturnType<typeof driven>];
    const aToB = (net: SimState["roads"], seg: number) => (net.nodeX[net.segA[seg] ?? 0] ?? 0) < (net.nodeX[net.segB[seg] ?? 0] ?? 0);
    const eastward = (seg: number) => aToB(state.roads, seg);
    expect(ab).toEqual([
      { seg: west, forward: eastward(west) },
      { seg: east, forward: eastward(east) },
    ]);
    expect(bc).toEqual([{ seg: east, forward: eastward(east) }]);
    expect(cb).toEqual([{ seg: east, forward: !eastward(east) }]);
    expect(ba).toEqual([
      { seg: east, forward: !eastward(east) },
      { seg: west, forward: !eastward(west) },
    ]);
    // At free flow on an empty city, a hop's ride is its drive, the junction it passes and the dwell.
    for (const hop of row.hops) for (let p = 0; p < P; p++) expect(hop.time[p]).toBeGreaterThan(DWELL);
    expect(lineBroken(state, line)).toBe(false);
  });

  it("drives a loop round once and back to its first stop", () => {
    const state = city();
    const S = 500;
    road(state, X, Z, X + S, Z);
    road(state, X + S, Z, X + S, Z + S);
    road(state, X + S, Z + S, X, Z + S);
    road(state, X, Z + S, X, Z);
    const stops = [place(state, X + S / 2, Z), place(state, X + S, Z + S / 2), place(state, X + S / 2, Z + S), place(state, X, Z + S / 2)];
    const first = stops[0] as number;
    const line = makeLine(state, [...stops, first]);
    land(state);
    const row = linePathOf(state, line);
    if (row === null) return expect.fail("no figures landed");
    expect(row.loop).toBe(true);
    expect(row.served).toBe(5);
    expect(hopStops(row).map(([from]) => from)).toEqual(stops);
    expect(hopStops(row).at(-1)?.[1]).toBe(first);
    // Each hop turns one corner of the square: two segments, half of each.
    for (const hop of row.hops) expect(hop.path.length).toBe(2);
    // The loop's round trip is four hops; out and back on the same stops would be six.
    const trip = lineRoundTrip(state, line);
    expect(trip).toBeCloseTo(row.hops.reduce((t, hop) => t + (hop.time[MORNING_PEAK] ?? 0), 0), 9);
  });

  it("drives another way after the next landing when the road between two stops is bulldozed, and breaks at the stop it cannot reach where there is none", () => {
    const state = city();
    road(state, X - 600, Z, X - 200, Z);
    road(state, X - 200, Z, X + 200, Z);
    road(state, X + 200, Z, X + 600, Z);
    // A way round the middle piece, and a stop past the end of the avenue's east piece that only the middle piece reaches.
    road(state, X - 200, Z, X - 200, Z + 300);
    road(state, X - 200, Z + 300, X + 200, Z + 300);
    road(state, X + 200, Z + 300, X + 200, Z);
    const [a, b] = [place(state, X - 400, Z), place(state, X + 400, Z)];
    const line = makeLine(state, [a, b]);
    land(state);
    const middle = segmentBetween(state, X - 200, Z, X + 200, Z);
    const before = linePathOf(state, line);
    expect(before?.hops[0]?.path.map((e) => e >> 1)).toContain(middle);
    ok(state, command("BulldozeRoad", withEnds(state.roads, { segments: [middle] })));
    // Until the next landing the line keeps the path it had.
    expect(linePathOf(state, line)?.hops[0]?.path).toEqual(before?.hops[0]?.path);
    land(state);
    const after = linePathOf(state, line);
    if (after === null) return expect.fail("no figures landed");
    expect(after.served).toBe(2);
    for (const hop of after.hops) {
      expect(hop.path.map((e) => e >> 1)).not.toContain(middle);
      expect(hop.path.map((e) => e >> 1)).toContain(segmentBetween(state, X - 200, Z + 300, X + 200, Z + 300));
    }
    expect(lineBroken(state, line)).toBe(false);
  });

  it("breaks a line at the first stop it cannot reach, and runs out and back on the stops before it", () => {
    const state = city();
    road(state, X - 600, Z, X - 200, Z);
    road(state, X - 200, Z, X + 200, Z);
    road(state, X + 200, Z, X + 600, Z);
    const [a, b, c] = [place(state, X - 500, Z), place(state, X - 300, Z), place(state, X + 400, Z)];
    const line = makeLine(state, [a, b, c]);
    land(state);
    expect(linePathOf(state, line)?.served).toBe(3);
    ok(state, command("BulldozeRoad", withEnds(state.roads, { segments: [segmentBetween(state, X - 200, Z, X + 200, Z)] })));
    land(state);
    const row = linePathOf(state, line);
    if (row === null) return expect.fail("no figures landed");
    expect(row.stops).toEqual([a, b, c]);
    expect(row.served).toBe(2);
    expect(hopStops(row)).toEqual([
      [a, b],
      [b, a],
    ]);
    expect(lineBroken(state, line)).toBe(true);
    expect(lineWait(state, line)).not.toBeNull();
  });

  it("serves a stop on a one-way in both legs, driving round to come at it the way the road runs", () => {
    const state = city();
    // One way east along the top; two-way streets down, along the bottom and back up.
    road(state, X, Z, X + 600, Z, "oneWay");
    road(state, X + 600, Z, X + 600, Z + 300);
    road(state, X + 600, Z + 300, X, Z + 300);
    road(state, X, Z + 300, X, Z);
    const oneWay = segmentBetween(state, X, Z, X + 600, Z);
    const top = place(state, X + 300, Z);
    const bottom = place(state, X + 300, Z + 300);
    const line = makeLine(state, [top, bottom]);
    land(state);
    const row = linePathOf(state, line);
    if (row === null) return expect.fail("no figures landed");
    expect(row.served).toBe(2);
    const [out, back] = row.hops.map((hop) => driven(hop.path));
    // Out: on along the one-way, the way it runs. Back: round to its start and onto it, the same way.
    expect(out?.[0]).toEqual({ seg: oneWay, forward: true });
    expect(back?.at(-1)).toEqual({ seg: oneWay, forward: true });
    for (const leg of [out, back]) for (const s of leg ?? []) if (s.seg === oneWay) expect(s.forward).toBe(true);
  });

  it("gives a bus on a jammed avenue the cars' time, and on the same avenue with bus lanes its free-flow time", () => {
    const state = city();
    road(state, X - 600, Z, X + 600, Z, "avenue");
    road(state, X - 600, Z + 400, X + 600, Z + 400, "avenueBus");
    const plain = [place(state, X - 300, Z), place(state, X + 300, Z)];
    const bus = [place(state, X - 300, Z + 400), place(state, X + 300, Z + 400)];
    const lines = [makeLine(state, plain), makeLine(state, bus)];
    step(state);
    // Every segment jammed to five minutes each way in every period, as a landing before this one left it.
    const figures = state.roads.segFlags.length * TRAFFIC_FIGURES;
    const time = new Float64Array(figures).fill(300);
    state.traffic = { ...state.traffic, from: state.tick, time, volume: new Float64Array(figures), freight: new Float64Array(figures) };
    land(state);
    for (const [k, line] of lines.entries()) {
      const row = linePathOf(state, line);
      if (row === null) return expect.fail("no figures landed");
      const stops = k === 0 ? plain : bus;
      const seg = state.stops.seg[stops[0] as number] as number;
      expect(state.stops.seg[stops[1] as number]).toBe(seg);
      expect(row.hops[0]?.path).toHaveLength(1);
      const share = Math.abs((state.stops.along[stops[1] as number] as number) - (state.stops.along[stops[0] as number] as number)) / 8 / (state.roads.segLength[seg] as number);
      const each = k === 0 ? 300 : freeFlowTime(state.roads, seg, true);
      for (const hop of row.hops) for (let p = 0; p < P; p++) expect(hop.time[p]).toBeCloseTo(DWELL + each * share, 6);
    }
    expect(lineRoundTrip(state, lines[0] as number)).toBeGreaterThan((lineRoundTrip(state, lines[1] as number) ?? Infinity) * 3);
  });

  it("costs a bus no junction delay where it drives along the main road, and the yielding roads' delay where it crosses it (M6-25)", () => {
    const hop = (main: "avenue" | "street") => {
      const state = city();
      road(state, X - 600, Z, X, Z, "avenue");
      road(state, X, Z, X + 600, Z, "avenue");
      road(state, X, Z - 400, X, Z);
      road(state, X, Z, X, Z + 400);
      const west = segmentBetween(state, X - 600, Z, X, Z);
      const east = segmentBetween(state, X, Z, X + 600, Z);
      const north = segmentBetween(state, X, Z - 400, X, Z);
      const south = segmentBetween(state, X, Z, X, Z + 400);
      const node = state.roads.segB[west] === state.roads.segA[east] || state.roads.segB[west] === state.roads.segB[east] ? (state.roads.segB[west] as number) : (state.roads.segA[west] as number);
      ok(state, command("SetJunction", { node, x: X, z: Z, type: "mainRoad", main: main === "avenue" ? [west, east] : [north, south] }));
      const line = makeLine(state, [place(state, X - 300, Z), place(state, X + 300, Z)]);
      land(state);
      const row = linePathOf(state, line);
      if (row === null) return expect.fail("no figures landed");
      const drive = (seg: number) => freeFlowTime(state.roads, seg, true) * (300 / (state.roads.segLength[seg] as number));
      return { time: row.hops[0]?.time[MORNING_PEAK] as number, drive: drive(west) + drive(east) };
    };
    const along = hop("avenue");
    const across = hop("street");
    expect(along.time).toBeCloseTo(DWELL + along.drive, 6);
    expect(across.time).toBeGreaterThan(along.time + 1);
  });

  it("halves the wait when the buses double", () => {
    const state = city();
    road(state, X - 600, Z, X + 600, Z, "avenue");
    const line = makeLine(state, [place(state, X - 500, Z), place(state, X, Z + 0), place(state, X + 500, Z)]);
    land(state);
    const trip = lineRoundTrip(state, line) as number;
    expect(trip).toBeGreaterThan(0);
    expect(lineWait(state, line)).toBe(Math.floor(trip + 0.5));
    ok(state, command("SetLineBuses", { line, buses: 2 }));
    expect(lineWait(state, line)).toBe(Math.floor(trip / 2 + 0.5));
    ok(state, command("SetLineBuses", { line, buses: 4 }));
    expect(lineWait(state, line)).toBe(Math.floor(trip / 4 + 0.5));
  });

  it("keeps what a line had when it changed since the job started, and takes nothing for one made since", () => {
    const state = city();
    road(state, X - 600, Z, X + 600, Z, "avenue");
    const [a, b, c] = [place(state, X - 500, Z), place(state, X, Z), place(state, X + 500, Z)];
    const line = makeLine(state, [a, b]);
    land(state);
    const first = linePathOf(state, line);
    step(state);
    const input = assignmentInput(state);
    ok(state, command("SetLineStops", { line, stops: [a, b, c] }));
    const later = makeLine(state, [b, c]);
    applyAssignment(state, runAssignment(input));
    expect(linePathOf(state, line)).toEqual(first);
    expect(linePathOf(state, later)).toBeNull();
    land(state);
    expect(linePathOf(state, line)?.stops).toEqual([a, b, c]);
    expect(linePathOf(state, later)?.served).toBe(2);
    // A deleted line's figures go at the next landing, and read as none at once.
    ok(state, command("DeleteLine", { line: later }));
    expect(linePathOf(state, later)).toBeNull();
    land(state);
    expect(state.linePaths.from.length).toBe(1);
  });

  it("keeps a line's path while no road near it changes, with its times worked out again, and looks again when one near it does", () => {
    const state = city();
    road(state, X - 600, Z, X - 400, Z);
    road(state, X + 400, Z, X + 600, Z);
    // The only way between the two stubs: down, along and back up.
    road(state, X - 400, Z, X - 400, Z + 400);
    road(state, X - 400, Z + 400, X + 400, Z + 400);
    road(state, X + 400, Z + 400, X + 400, Z);
    const bottom = segmentBetween(state, X - 400, Z + 400, X + 400, Z + 400);
    const line = makeLine(state, [place(state, X - 500, Z), place(state, X + 500, Z)]);
    land(state);
    const first = linePathOf(state, line);
    expect(first?.hops[0]?.path.map((e) => e >> 1)).toContain(bottom);
    // A road well past the reach of the box round its stops: the path stays, from the new job.
    const reach = TRAFFIC_BALANCE.modes.bus.rerouteMetres.value;
    road(state, X - 600, Z + 400 + reach + 200, X + 600, Z + 400 + reach + 200);
    step(state);
    land(state);
    const kept = linePathOf(state, line);
    expect(kept?.from).toBe(state.traffic.from);
    expect(kept?.from).toBeGreaterThan(first?.from ?? Infinity);
    expect(kept?.hops).toEqual(first?.hops);
    // A shortcut between the two stubs, near: the next landing takes it.
    road(state, X - 400, Z, X + 400, Z);
    step(state);
    land(state);
    const after = linePathOf(state, line);
    expect(after?.hops[0]?.path.map((e) => e >> 1)).not.toContain(bottom);
    expect(after?.hops[0]?.path.map((e) => e >> 1)).toContain(segmentBetween(state, X - 400, Z, X + 400, Z));
  });

  it("routes a line again when a stop is removed and another placed under its id, though no road changed", () => {
    const state = city();
    road(state, X - 600, Z, X + 600, Z, "avenue");
    const [a, b, c] = [place(state, X - 300, Z), place(state, X + 200, Z), place(state, X + 500, Z)];
    const line = makeLine(state, [a, b, c]);
    land(state);
    ok(state, command("RemoveStop", { stop: b }));
    // The lowest free id: b's, on the far side of a.
    expect(place(state, X - 500, Z)).toBe(b);
    ok(state, command("SetLineStops", { line, stops: [a, b, c] }));
    step(state);
    land(state);
    const row = linePathOf(state, line);
    if (row === null) return expect.fail("no figures landed");
    expect(row.placeAlong[1]).toBe(state.stops.along[b]);
    // a to b now drives west, and every ride is a real one.
    for (const hop of row.hops) for (let p = 0; p < P; p++) expect(hop.time[p]).toBeGreaterThan(DWELL);
    expect(hopStops(row)[0]).toEqual([a, b]);
  });

  it("calls a loop that cannot close broken, and a line left with one stop not", () => {
    const state = city();
    // One way east along the top, and nothing back: the loop cannot close.
    road(state, X - 600, Z, X + 600, Z, "oneWay");
    const [a, b, c] = [place(state, X - 400, Z), place(state, X, Z), place(state, X + 400, Z)];
    const loop = makeLine(state, [a, b, c, a]);
    land(state);
    expect(linePathOf(state, loop)?.loop).toBe(false);
    expect(lineBroken(state, loop)).toBe(true);
    ok(state, command("SetLineStops", { line: loop, stops: [a, b] }));
    ok(state, command("RemoveStop", { stop: b }));
    step(state);
    land(state);
    expect(linePathOf(state, loop)?.hops).toEqual([]);
    expect(lineBroken(state, loop)).toBe(false);
  });

  it("gives the same city with the job's worker fast, late and inline", () => {
    const base = city();
    road(base, X - 600, Z, X + 600, Z, "avenue");
    road(base, X, Z, X, Z + 600);
    makeLine(base, [place(base, X - 500, Z), place(base, X + 300, Z), place(base, X, Z + 400)]);
    const held = new Map<number, JobData>();
    const late: JobRunner = { start: (job, input) => void held.set(job.id, input), take: (job) => runJob(job.kind, held.get(job.id) as JobData) };
    const done = new Map<number, JobData>();
    const fast: JobRunner = { start: (job, input) => void done.set(job.id, runJob(job.kind, input)), take: (job) => done.get(job.id) as JobData };
    const inline = cloneState(base);
    const slow = cloneState(base);
    const quick = cloneState(base);
    for (let k = 0; k < 250; k++) {
      step(inline, undefined, INLINE_JOBS);
      step(slow, undefined, late);
      step(quick, undefined, fast);
      expect(hashState(slow), `tick ${inline.tick}`).toBe(hashState(inline));
      expect(hashState(quick), `tick ${inline.tick}`).toBe(hashState(inline));
    }
    expect(linePathOf(inline, 0)?.served).toBe(3);
  });
});
