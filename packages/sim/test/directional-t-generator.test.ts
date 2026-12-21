// The directional T (M5.6-15, #826): where a highway ends on another at one
// level, the generator can draft the trumpet's two slip ramps and two
// sweeping ramps that hook over the through highway, one each side of the
// ending highway, on two levels. These tests draw the highways, draft, and build the draft as a
// plan.

import { describe, expect, it, vi } from "vitest";
import {
  TRUMPET_RAMPS,
  createBareState,
  deserialize,
  draftInterchange,
  hashState,
  heightAlong,
  planItems,
  previewPlan,
  segmentShape,
  serialize,
  step,
  type Command,
  type CommandResult,
  type InterchangeDraft,
  type InterchangeOptions,
  type PlanRoadInput,
  type SimState,
} from "../src/index";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import { NONE, isNode, isSegment, nodeIdLimit, segmentsAt, type RoadNetwork } from "../src/roads/network";
import { roadTypeOf } from "../src/roads/types";
import { BUILD_LEVELS } from "../src/roads/levels";
import { nextInt } from "../src/rng";
import { terrainOf } from "../src/terrain/cache";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";
import { beforeTheRule } from "./same-level-rule";

vi.mock("../src/roads/same-level", async (importOriginal) => (await import("./same-level-rule")).sameLevelRuleMock(await importOriginal()));

const [X, Z] = [5500, 1500];
let seq = 0;
const command = (type: string, payload: unknown, playerId = "p1"): Command => ({ seq: ++seq, playerId, type, payload });

function run(state: SimState, c: Command): CommandResult {
  const result = submit(state, c);
  if (!result.ok) return result;
  step(state);
  while (state.pending.length > 0) step(state);
  return result;
}

function ok(state: SimState, c: Command, what = c.type): void {
  expect(run(state, c), what).toEqual({ ok: true });
}

const city = () => credited(funded(createBareState(2026)));

type Level = "tunnel" | "ground" | "elevated1" | "elevated2";

interface Tee {
  /** Degrees from the through highway (drawn west to east) to the ending one. */
  angle: number;
  /** The level both are at. */
  level?: Level;
  /** How far the ending highway runs from the junction at that level, metres. */
  length?: number;
}

/** How far the through highway runs level each side of the junction, and how far past that one off the ground climbs from it. */
const OUT = 1500;
const CLIMB = 500;

/**
 * A through highway west to east through (X, Z), OUT each side at `level`,
 * and a highway ending on it there at `angle`, `length` long at that level.
 * One off the ground climbs from it CLIMB further out.
 */
function tee(layout: Tee, state: SimState = city()): SimState {
  const { angle, level = "ground", length = 1200 } = layout;
  const rad = (angle * Math.PI) / 180;
  const [bx, bz] = [Math.cos(rad), Math.sin(rad)];
  const at = (u: number, dx: number, dz: number) => ({ x: Math.round(X + u * dx), z: Math.round(Z + u * dz) });
  const build = (from: { x: number; z: number }, to: { x: number; z: number }, la: string, lb: string) =>
    ok(state, command("BuildRoad", { from, to, type: "highway", level: la, toLevel: lb }), `the highway from ${from.x},${from.z} to ${to.x},${to.z}`);
  if (level === "ground") build(at(-OUT, 1, 0), at(OUT, 1, 0), "ground", "ground");
  else {
    build(at(-OUT - CLIMB, 1, 0), at(-OUT, 1, 0), "ground", level);
    build(at(-OUT, 1, 0), at(OUT, 1, 0), level, level);
    build(at(OUT, 1, 0), at(OUT + CLIMB, 1, 0), level, "ground");
  }
  // The highway ending on the other at one level stands only in a city saved before M5.6-14.
  beforeTheRule(() => build(at(0, bx, bz), at(length, bx, bz), level, level));
  if (level !== "ground") build(at(length, bx, bz), at(length + CLIMB, bx, bz), level, "ground");
  return state;
}

function draft(state: SimState, options: InterchangeOptions = {}): InterchangeDraft {
  const result = draftInterchange(state, X, Z, { template: "directionalT", ...options });
  if (!result.ok) expect.fail(result.reason);
  return result;
}

/** Adds `d`'s items to a new plan, checks the preview's price, builds it, and checks every item was built at that price. */
function buildDraft(state: SimState, d: InterchangeDraft): void {
  ok(state, command("CreatePlan", { name: "Directional T" }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("AddPlanItems", { plan, items: d.items }));
  const items = planItems(state.plans, plan);
  const preview = previewPlan(state, plan, items);
  if (!preview.ok) expect.fail(preview.reason);
  expect(preview.items.map((i) => i.reason)).toEqual(d.items.map(() => null));
  const before = state.budget.treasury;
  ok(state, command("BuildPlan", { plan, items }));
  expect(before - state.budget.treasury).toBe(preview.netCost);
}

function nodeNear(net: RoadNetwork, x: number, z: number): number {
  for (let n = 0; n < nodeIdLimit(net); n++) {
    const dx = (net.nodeX[n] ?? 0) - x;
    const dz = (net.nodeZ[n] ?? 0) - z;
    if (isNode(net, n) && dx * dx + dz * dz <= 25) return n;
  }
  return NONE;
}

/** Whether a route from `from` to `to` exists that never turns round at a dead end on the way, and the ramp pieces it takes. */
function turns(net: RoadNetwork, from: number, to: number): { ok: boolean; ramps: number } {
  const route = findRoute(routingGraphOf(net), from, to);
  if (!route.ok) return { ok: false, ramps: 0 };
  const ramp = (s: number) => roadTypeOf(net, net.segType[s] ?? 0)?.kind === "highwayRamp";
  const { segments, forward } = route.route;
  segments.forEach((s, i) => {
    if (ramp(s)) expect(forward[i], `ramp ${s} driven backward`).toBe(true);
  });
  return { ok: route.route.nodes.slice(1, -1).every((n) => segmentsAt(net, n).length > 1), ramps: segments.filter(ramp).length };
}

/** That the four turns between the highways route, the two across taking a sweeping ramp, and the through highway still runs through. */
function checkTurns(state: SimState, angle: number, level: Level = "ground"): void {
  const net = state.roads;
  const rad = (angle * Math.PI) / 180;
  const out = level === "ground" ? OUT : OUT + CLIMB;
  const reach = level === "ground" ? 1200 : 1200 + CLIMB;
  const [w, e] = [nodeNear(net, X - out, Z), nodeNear(net, X + out, Z)];
  const end = nodeNear(net, Math.round(X + reach * Math.cos(rad)), Math.round(Z + reach * Math.sin(rad)));
  for (const n of [w, e, end]) expect(n).not.toBe(NONE);
  const taken = [turns(net, w, end), turns(net, end, w), turns(net, e, end), turns(net, end, e)];
  for (const t of taken) expect(t.ok).toBe(true);
  // A slip ramp is one piece; a sweeping ramp its climbing leg, three pieces round and its run across and down: more than four.
  const counts = taken.map((t) => t.ramps);
  expect(counts.filter((n) => n >= 1 && n <= 2), `ramp pieces taken: ${counts.join(", ")}`).toHaveLength(2);
  expect(counts.filter((n) => n >= 5), `ramp pieces taken: ${counts.join(", ")}`).toHaveLength(2);
  for (const [a, b] of [
    [w, e],
    [e, w],
  ] as const) {
    const through = turns(net, a, b);
    expect(through.ok).toBe(true);
    expect(through.ramps).toBe(0);
  }
}

/** A built segment as a polyline of `n` steps, each point with its road surface height. */
function polyline(state: SimState, seg: number, n = 24): { x: number; z: number; y: number }[] {
  const shape = segmentShape(state.roads, seg);
  const { q } = shape;
  const out: { x: number; z: number; y: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const v = 1 - u;
    out.push({ x: v * v * q.ax + 2 * v * u * q.cx + u * u * q.bx, z: v * v * q.az + 2 * v * u * q.cz + u * u * q.bz, y: heightAlong(terrainOf(state.seed), shape, u) });
  }
  return out;
}

/** Every place two built segments cross without a shared node, with the heights of their surfaces there. */
function crossings(state: SimState): { a: number; b: number; gap: number }[] {
  const net = state.roads;
  const segs: number[] = [];
  for (let s = 0; s < net.segA.length; s++) if (isSegment(net, s)) segs.push(s);
  const lines = new Map(segs.map((s) => [s, polyline(state, s)]));
  const found: { a: number; b: number; gap: number }[] = [];
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i] ?? 0;
      const b = segs[j] ?? 0;
      const shared = [net.segA[a], net.segB[a]].filter((n) => n === net.segA[b] || n === net.segB[b]);
      const p = lines.get(a) ?? [];
      const q = lines.get(b) ?? [];
      for (let k = 0; k + 1 < p.length; k++) {
        for (let m = 0; m + 1 < q.length; m++) {
          const [p0, p1, q0, q1] = [p[k], p[k + 1], q[m], q[m + 1]] as [typeof p[0], typeof p[0], typeof p[0], typeof p[0]];
          const rx = p1.x - p0.x;
          const rz = p1.z - p0.z;
          const sx = q1.x - q0.x;
          const sz = q1.z - q0.z;
          const den = rx * sz - rz * sx;
          if (den === 0) continue;
          const t = ((q0.x - p0.x) * sz - (q0.z - p0.z) * sx) / den;
          const u = ((q0.x - p0.x) * rz - (q0.z - p0.z) * rx) / den;
          if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
          const x = p0.x + t * rx;
          const z = p0.z + t * rz;
          // Not where they meet at a node they share.
          if (shared.some((n) => ((net.nodeX[n ?? 0] ?? 0) - x) ** 2 + ((net.nodeZ[n ?? 0] ?? 0) - z) ** 2 < 100)) continue;
          const ya = p0.y + t * (p1.y - p0.y);
          const yb = q0.y + u * (q1.y - q0.y);
          found.push({ a, b, gap: Math.abs(ya - yb) });
        }
      }
    }
  }
  return found;
}

describe("a directional T drafted where a highway ends on another", () => {
  it.each([60, 90, 120])("builds at %d degrees at the price previewPlan gave, and every turn routes", (angle) => {
    const state = tee({ angle });
    const d = draft(state);
    expect(d.template).toBe("directionalT");
    expect(d.fits).toEqual(["trumpet", "directionalT"]);
    expect(d.names.filter((n) => n === "cut")).toHaveLength(1);
    expect(new Set(d.names)).toEqual(new Set(["cut", ...TRUMPET_RAMPS]));
    buildDraft(state, d);
    checkTurns(state, angle);
  });

  it("keeps the trumpet as the default for a T, and offers both", () => {
    const d = draftInterchange(tee({ angle: 90 }), X, Z);
    expect(d.ok && d.template).toBe("trumpet");
    expect(d.ok && d.fits).toEqual(["trumpet", "directionalT"]);
  });

  it.each([60, 90, 120])("stands on two levels at %d degrees: every two surfaces that cross are at least the clearance apart", (angle) => {
    const state = tee({ angle });
    buildDraft(state, draft(state));
    const found = crossings(state);
    const clearance = 6.5;
    for (const c of found) expect(c.gap, `segments ${c.a} and ${c.b}`).toBeGreaterThanOrEqual(clearance - 1e-6);
    // Each sweeping ramp crosses the through highway, and nothing else crosses: two crossings.
    expect(found).toHaveLength(2);
    const net = state.roads;
    const levels = new Set<number>();
    for (let s = 0; s < net.segA.length; s++) if (isSegment(net, s)) levels.add(net.segLevelA[s] ?? 0).add(net.segLevelB[s] ?? 0);
    expect([...levels].sort()).toEqual([BUILD_LEVELS["ground"], BUILD_LEVELS["elevated1"]].sort());
  });

  it("hooks each sweeping ramp over the through highway on its own side of the ending highway, at the first level", () => {
    const d = draft(tee({ angle: 90 }));
    const pieces = (name: string) => d.items.filter((_, i) => d.names[i] === name) as PlanRoadInput[];
    const top = (ps: PlanRoadInput[]) => new Set(ps.flatMap((p) => p.levels ?? []));
    expect(top(pieces("farExit"))).toEqual(new Set(["ground", "elevated1"]));
    expect(top(pieces("farEntry"))).toEqual(new Set(["ground", "elevated1"]));
    // The ending highway runs south from the junction: one ramp stays east of it, the other west, and neither goes far north.
    const xs = (ps: PlanRoadInput[]) => ps.flatMap((p) => [p.from.x, p.to.x]);
    const zs = (ps: PlanRoadInput[]) => ps.flatMap((p) => [p.from.z, p.to.z, p.control?.z ?? p.from.z]);
    const exitX = xs(pieces("farExit"));
    const entryX = xs(pieces("farEntry"));
    expect(Math.min(...exitX) >= X || Math.max(...exitX) <= X).toBe(true);
    expect(Math.min(...entryX) >= X || Math.max(...entryX) <= X).toBe(true);
    expect(Math.sign(exitX.reduce((a, b) => a + b - X, 0))).toBe(-Math.sign(entryX.reduce((a, b) => a + b - X, 0)));
    for (const name of ["farExit", "farEntry"]) expect(Math.min(...zs(pieces(name)))).toBeGreaterThan(Z - 100);
    expect(pieces("nearExit")).toHaveLength(1);
    expect(pieces("nearEntry")).toHaveLength(1);
  });

  it("passes under a raised through highway, a level below it", () => {
    const state = tee({ angle: 90, level: "elevated2" });
    const d = draft(state);
    const levels = new Set((d.items as PlanRoadInput[]).flatMap((p) => p.levels ?? []));
    expect(levels).toEqual(new Set(["elevated2", "elevated1"]));
    buildDraft(state, d);
    checkTurns(state, 90, "elevated2");
  });

  it("passes under a T on elevated level 1 on the ground, and over it at elevated level 2", () => {
    for (const cross of ["under", "over"] as const) {
      const state = tee({ angle: 90, level: "elevated1" });
      const d = draft(state, { cross });
      expect(new Set((d.items as PlanRoadInput[]).flatMap((p) => p.levels ?? []))).toEqual(new Set(["elevated1", cross === "under" ? "ground" : "elevated2"]));
      buildDraft(state, d);
      checkTurns(state, 90, "elevated1");
    }
  });

  it("refuses where there is no level to cross on, with its reason", () => {
    const under = draftInterchange(tee({ angle: 90 }), X, Z, { template: "directionalT", cross: "under" });
    expect(under.ok).toBe(true);
    const over = draftInterchange(tee({ angle: 90, level: "elevated2" }), X, Z, { template: "directionalT", cross: "over" });
    expect(over.ok ? "" : over.reason).toBe("Nothing is built above elevated level 2: a directional T's ramps can only pass under the highway");
  });

  it("refuses a crossing at 45 degrees with its reason", () => {
    expect(draftInterchange(tee({ angle: 45 }), X, Z, { template: "directionalT" })).toEqual({ ok: false, reason: "The highways meet at less than 60 degrees: a directional T needs them to meet at 60 to 120" });
  });
});

describe("a directional T's options", () => {
  it("moves its slip ramps along the through highway", () => {
    const state = tee({ angle: 90 });
    const base = draft(state);
    const moved = draft(state, { leave: 420 });
    const slipEnd = (d: InterchangeDraft) => (d.items[d.names.indexOf("nearExit")] as PlanRoadInput).from.x;
    expect(slipEnd(moved)).toBeLessThan(slipEnd(base));
    buildDraft(state, moved);
    checkTurns(state, 90);
    for (const c of crossings(state)) expect(c.gap).toBeGreaterThanOrEqual(6.5 - 1e-6);
  });

  it("cuts the ending highway further back", () => {
    const state = tee({ angle: 90 });
    const d = draft(state, { land: 400 });
    buildDraft(state, d);
    checkTurns(state, 90);
  });

  it("is its own mirror image, so the trumpet's loop on the right changes nothing", () => {
    const state = tee({ angle: 90 });
    const d = draft(state, { loop: "right" });
    expect(new Set(d.items.map((i) => JSON.stringify(i)))).toEqual(new Set(draft(state).items.map((i) => JSON.stringify(i))));
    buildDraft(state, d);
    checkTurns(state, 90);
    for (const c of crossings(state)) expect(c.gap).toBeGreaterThanOrEqual(6.5 - 1e-6);
  });

  it("drops a sweeping ramp", () => {
    const state = tee({ angle: 90 });
    const d = draft(state, { keep: ["nearExit", "nearEntry", "farExit"] });
    expect(d.names).not.toContain("farEntry");
    buildDraft(state, d);
  });

  it("refuses an unknown ramp and none kept", () => {
    const state = tee({ angle: 90 });
    expect(draftInterchange(state, X, Z, { template: "directionalT", keep: ["loop1"] })).toEqual({ ok: false, reason: 'A directional T has no ramp "loop1"' });
    expect(draftInterchange(state, X, Z, { template: "directionalT", keep: [] })).toEqual({ ok: false, reason: "A directional T needs at least one ramp" });
  });
});

describe("the directional T generator", () => {
  it("returns the same items on two runs and across a save and load, and changes nothing", () => {
    const state = tee({ angle: 75 });
    const before = hashState(state);
    const a = draft(state);
    expect(hashState(state)).toBe(before);
    expect(draft(state)).toEqual(a);
    expect(draft(deserialize(serialize(state)).state)).toEqual(a);
  });

  it.each([74, 106])("keeps a sweeping ramp's climb where its end moves onto the junction's node, at %d degrees", (angle) => {
    const state = tee({ angle });
    buildDraft(state, draft(state));
    checkTurns(state, angle);
  });

  it.each([
    [60, 325],
    [60, 360],
    [120, 325],
    [65, 435],
    [115, 500],
  ])("moves a sweeping ramp whole where its end would land beside the junction's node, at %d degrees and a %d m cut back", (angle, land) => {
    const state = tee({ angle });
    const d = draft(state, { land });
    // Each piece leaves the way the one before it arrived: no kink where the leg meets the turn.
    for (const name of ["farExit", "farEntry"]) {
      const ps = d.items.filter((_, i) => d.names[i] === name) as PlanRoadInput[];
      for (let k = 1; k < ps.length - 1; k++) {
        const prev = ps[k - 1] as PlanRoadInput;
        const here = ps[k] as PlanRoadInput;
        const inX = prev.to.x - (prev.control ?? prev.from).x;
        const inZ = prev.to.z - (prev.control ?? prev.from).z;
        const outX = (here.control ?? here.to).x - here.from.x;
        const outZ = (here.control ?? here.to).z - here.from.z;
        const cos = (inX * outX + inZ * outZ) / Math.hypot(inX, inZ) / Math.hypot(outX, outZ);
        expect(cos, `${name} piece ${k}`).toBeGreaterThan(0.999);
      }
    }
    buildDraft(state, d);
    checkTurns(state, angle);
  });

  it("builds every plan it returns, over angles, cut backs and slip ramps drawn by the state's generator", () => {
    const rng = city().rng;
    let built = 0;
    for (let i = 0; i < 6; i++) {
      const angle = 60 + nextInt(rng, 61);
      const land = 200 + nextInt(rng, 301);
      const state = tee({ angle });
      const result = draftInterchange(state, X, Z, { template: "directionalT", land });
      if (!result.ok) {
        // Refusals inside the fit rules come only from the cut back's reach, as the generator's own reason.
        expect(result.reason, `angle ${angle}, land ${land}`).toMatch(/^A directional T's ending highway must be cut back further/);
        continue;
      }
      buildDraft(state, result);
      checkTurns(state, angle);
      for (const c of crossings(state)) expect(c.gap, `angle ${angle}, land ${land}`).toBeGreaterThanOrEqual(6.5 - 1e-6);
      built++;
    }
    expect(built).toBeGreaterThan(3);
  });
});

