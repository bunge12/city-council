// The cloverleaf (M5.6-15, #826): where two highways cross on different
// levels, the generator drafts four leaf loops and four outer ramps that bow
// in toward the crossing, as plan items plan mode accepts. These tests draw the highways, draft, and build
// the draft as a plan.

import { writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  BALANCE_STAMP,
  CLOVERLEAF_RAMPS,
  INTERCHANGE_BALANCE,
  createBareState,
  createState,
  creditMilestones,
  fundCity,
  deserialize,
  draftInterchange,
  hashState,
  planItems,
  previewPlan,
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
import { NONE, curveLength, isNode, isSegment, nodeIdLimit, segmentsAt, type RoadNetwork } from "../src/roads/network";
import { roadTypeOf } from "../src/roads/types";
import { nextInt } from "../src/rng";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";
import { beforeTheRule } from "./same-level-rule";
import fixtureJson from "./fixtures/replay/cloverleaf.json";
import { expectReplay, type ReplayFixture } from "./replay-helper";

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

/** How far each highway runs level from the crossing, and how far past that a raised one climbs from the ground. */
const FLAT = 600;
const CLIMB = 400;

interface Layout {
  /** Degrees from the first highway (west to east) to the second. */
  angle: number;
  first?: "elevated1" | "ground" | "tunnel";
  second?: "elevated1" | "ground" | "tunnel";
  secondType?: string;
  /** A control point offset across the first highway's level stretch, for a curved first highway. */
  bend?: number;
}

/** Two highways crossing at (X, Z), the second at `angle` degrees from the first, each level for FLAT metres each side of the crossing. */
function crossing(layout: Layout, state: SimState = city()): SimState {
  const { angle, first = "elevated1", second = "ground", secondType = "highway", bend = 0 } = layout;
  const rad = (angle * Math.PI) / 180;
  const draw = (dx: number, dz: number, level: string, type: string, curve = 0) => {
    const p = (u: number) => ({ x: Math.round(X + u * dx), z: Math.round(Z + u * dz) });
    const pieces: [number, number, string, string][] =
      level === "ground" && curve === 0
        ? [[-FLAT - CLIMB, FLAT + CLIMB, "ground", "ground"]]
        : [
            [-FLAT - CLIMB, -FLAT, "ground", level],
            [-FLAT, FLAT, level, level],
            [FLAT, FLAT + CLIMB, level, "ground"],
          ];
    for (const [a, b, la, lb] of pieces) {
      const payload: Record<string, unknown> = { from: p(a), to: p(b), type, level: la, toLevel: lb };
      if (curve !== 0 && a === -FLAT) payload["control"] = { x: Math.round(X - curve * dz), z: Math.round(Z + curve * dx) };
      ok(state, command("BuildRoad", payload), `the ${type} from ${a} to ${b}`);
    }
  };
  draw(1, 0, first, "highway", bend);
  draw(Math.cos(rad), Math.sin(rad), second, secondType);
  return state;
}

function draft(state: SimState, options: InterchangeOptions = {}): InterchangeDraft {
  const result = draftInterchange(state, X, Z, options);
  if (!result.ok) expect.fail(result.reason);
  return result;
}

/** Adds `d`'s items to a new plan, checks the preview's price, builds it, and checks every item was built at that price. */
function buildDraft(state: SimState, d: InterchangeDraft): void {
  ok(state, command("CreatePlan", { name: "Cloverleaf" }));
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
  for (let n = 0; n < nodeIdLimit(net); n++) if (isNode(net, n) && ((net.nodeX[n] ?? 0) - x) ** 2 + ((net.nodeZ[n] ?? 0) - z) ** 2 <= 25) return n;
  return NONE;
}

/** Whether a route from `from` to `to` exists that never turns round at a dead end on the way. */
function turns(net: RoadNetwork, from: number, to: number): { ok: boolean; loops: number; first: number } {
  const route = findRoute(routingGraphOf(net), from, to);
  if (!route.ok) return { ok: false, loops: 0, first: NONE };
  const ramp = (s: number) => roadTypeOf(net, net.segType[s] ?? 0)?.kind === "highwayRamp";
  const { segments, forward } = route.route;
  segments.forEach((s, i) => {
    if (ramp(s)) expect(forward[i], `ramp ${s} driven backward`).toBe(true);
  });
  return { ok: route.route.nodes.slice(1, -1).every((n) => segmentsAt(net, n).length > 1), loops: segments.filter(ramp).length, first: segments.find(ramp) ?? NONE };
}

/** The four ends of the two highways, west, east, then the second's two. */
function ends(net: RoadNetwork, angle: number): number[] {
  const rad = (angle * Math.PI) / 180;
  const out = FLAT + CLIMB;
  return [
    nodeNear(net, X - out, Z),
    nodeNear(net, X + out, Z),
    nodeNear(net, Math.round(X - out * Math.cos(rad)), Math.round(Z - out * Math.sin(rad))),
    nodeNear(net, Math.round(X + out * Math.cos(rad)), Math.round(Z + out * Math.sin(rad))),
  ];
}

/** That every turn between the two highways routes, eight of them, and both highways still run through. */
function checkTurns(state: SimState, angle: number): void {
  const net = state.roads;
  const [w, e, s1, s2] = ends(net, angle) as [number, number, number, number];
  for (const n of [w, e, s1, s2]) expect(n).not.toBe(NONE);
  // Each turn takes a ramp of its own: an outer ramp for a right turn, a loop for a left.
  const taken: number[] = [];
  const firsts: number[] = [];
  for (const a of [w, e]) {
    for (const b of [s1, s2]) {
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        const turn = turns(net, from, to);
        expect(turn.ok, `from ${from} to ${to}`).toBe(true);
        taken.push(turn.loops);
        firsts.push(turn.first);
      }
    }
  }
  // A ramp is four to six items, and the sim may cut a climbing one in two.
  for (const n of taken) expect(n, `ramp pieces taken by the eight turns: ${taken.join(", ")}`).toBeGreaterThanOrEqual(4);
  for (const n of taken) expect(n, `ramp pieces taken by the eight turns: ${taken.join(", ")}`).toBeLessThanOrEqual(8);
  expect(new Set(firsts).size).toBe(8);
  for (const [a, b] of [
    [w, e],
    [e, w],
    [s1, s2],
    [s2, s1],
  ] as const) {
    const through = turns(net, a, b);
    expect(through.ok).toBe(true);
    // Straight through: no ramp taken.
    expect(through.loops).toBe(0);
  }
}

/**
 * Whether chord p crosses chord q inside both, more than 2 m from any of
 * `ends`: the ends of the ramps, snapped to the build grid, sit on a
 * highway's line only to within the grid's step.
 */
function cross(p: PlanRoadInput, q: { from: { x: number; z: number }; to: { x: number; z: number } }, ends: readonly { x: number; z: number }[] = []): boolean {
  const rx = p.to.x - p.from.x;
  const rz = p.to.z - p.from.z;
  const sx = q.to.x - q.from.x;
  const sz = q.to.z - q.from.z;
  const den = rx * sz - rz * sx;
  if (den === 0) return false;
  const t = ((q.from.x - p.from.x) * sz - (q.from.z - p.from.z) * sx) / den;
  const u = ((q.from.x - p.from.x) * rz - (q.from.z - p.from.z) * rx) / den;
  if (!(t > 0.01 && t < 0.99 && u > 0.01 && u < 0.99)) return false;
  const x = p.from.x + t * rx;
  const z = p.from.z + t * rz;
  return ends.every((e) => (e.x - x) ** 2 + (e.z - z) ** 2 > 4);
}

describe("a cloverleaf drafted where two highways cross on different levels", () => {
  for (const angle of [60, 90, 120]) {
    it(`builds four loops and four outer ramps at ${angle} degrees, at the price previewPlan gave, and routes all eight turns`, () => {
      const state = crossing({ angle });
      const d = draft(state);
      expect(d.template).toBe("cloverleaf");
      expect(new Set(d.names)).toEqual(new Set(CLOVERLEAF_RAMPS));
      // A loop: its leg off, three or four pieces round (the first two as one where the first alone is too short to climb), and its leg on.
      expect(d.names.filter((n) => n === "loop1").length).toBeGreaterThanOrEqual(5);
      expect(d.names.filter((n) => n === "loop1").length).toBeLessThanOrEqual(6);
      // An outer ramp: its leg off, its curve in two halves, and its leg on.
      expect(d.names.filter((n) => n === "outer1")).toHaveLength(4);
      buildDraft(state, d);
      checkTurns(state, angle);
    });
  }

  for (const angle of [60, 75, 90, 105, 120]) {
    it(`crosses no highway and no other ramp with any ramp at ${angle} degrees, following each curve`, () => {
      const d = draft(crossing({ angle }));
      const rad = (angle * Math.PI) / 180;
      const highways = [
        { from: { x: X - 2000, z: Z }, to: { x: X + 2000, z: Z } },
        { from: { x: X - 2000 * Math.cos(rad), z: Z - 2000 * Math.sin(rad) }, to: { x: X + 2000 * Math.cos(rad), z: Z + 2000 * Math.sin(rad) } },
      ];
      // Each ramp as short chords along its curve.
      const chords: { name: string; c: PlanRoadInput }[] = [];
      const ends = (d.items as PlanRoadInput[]).flatMap((r) => [r.from, r.to]);
      d.items.forEach((item, i) => {
        if (item.kind !== "road") return;
        const ctl = item.control ?? { x: (item.from.x + item.to.x) / 2, z: (item.from.z + item.to.z) / 2 };
        const at = (t: number) => ({ x: (1 - t) ** 2 * item.from.x + 2 * t * (1 - t) * ctl.x + t * t * item.to.x, z: (1 - t) ** 2 * item.from.z + 2 * t * (1 - t) * ctl.z + t * t * item.to.z });
        for (let k = 0; k < 8; k++) chords.push({ name: `${d.names[i]} piece ${i}`, c: { ...item, from: at(k / 8), to: at((k + 1) / 8) } });
      });
      for (const { name, c } of chords) for (const h of highways) expect(cross(c, h, ends), `${name} across a highway`).toBe(false);
      for (let i = 0; i < chords.length; i++) for (let k = i + 1; k < chords.length; k++) expect(cross(chords[i]?.c as PlanRoadInput, chords[k]?.c as PlanRoadInput, ends), `${chords[i]?.name} and ${chords[k]?.name}`).toBe(false);
    });
  }

  it("lays the first quadrant's loop clockwise of the first highway as drawn, turning right", () => {
    const d = draft(crossing({ angle: 90 }));
    const loop = d.items.filter((_, i) => d.names[i] === "loop1") as PlanRoadInput[];
    // East is the first highway as drawn, south is clockwise of it: the loop stands south-east of the crossing.
    for (const piece of loop.slice(1, -1)) {
      expect(piece.to.x).toBeGreaterThan(X);
      expect(piece.to.z).toBeGreaterThan(Z);
    }
    // It leaves the first highway (z = Z) and comes back to the second (x = X).
    expect(loop[0]?.from.z).toBe(Z);
    expect(loop[loop.length - 1]?.to.x).toBe(X);
    // Right turns: each piece round bends clockwise, seen from above with z south.
    for (const piece of loop.slice(1, -1)) {
      const c = piece.control ?? piece.from;
      const crossZ = (c.x - piece.from.x) * (piece.to.z - c.z) - (c.z - piece.from.z) * (piece.to.x - c.x);
      expect(crossZ).toBeGreaterThan(0);
    }
  });

  it("climbs each loop between the highways' levels on its first piece round, and each outer ramp on the first half of its curve", () => {
    const d = draft(crossing({ angle: 90 }));
    const roads = d.items as PlanRoadInput[];
    const need = INTERCHANGE_BALANCE.cloverleaf.climbMargin * 47;
    for (const name of CLOVERLEAF_RAMPS) {
      const ramp = roads.filter((_, i) => d.names[i] === name);
      const climbs = ramp.map((r, i) => ({ r, i })).filter(({ r }) => r.levels?.[0] !== r.levels?.[1]);
      expect(climbs.map(({ i }) => i), name).toEqual([1]);
      const r = (climbs[0] as { r: PlanRoadInput }).r;
      const c = r.control ?? r.from;
      expect(curveLength(r.from.x, r.from.z, c.x, c.z, r.to.x, r.to.z), name).toBeGreaterThanOrEqual(need);
      expect(new Set(r.levels)).toEqual(new Set(["ground", "elevated1"]));
    }
  });

  it("leaves and joins each highway at 30 degrees, close to the fan", () => {
    const d = draft(crossing({ angle: 90 }));
    for (const [i, r] of (d.items as PlanRoadInput[]).entries()) {
      // A leg is straight, from or to a node on a highway: one end has x = X or z = Z.
      if (r.control) continue;
      const dx = Math.abs(r.to.x - r.from.x);
      const dz = Math.abs(r.to.z - r.from.z);
      const off = Math.min(dx, dz) / Math.max(dx, dz);
      expect(off, `${d.names[i]} piece ${i}`).toBeCloseTo(INTERCHANGE_BALANCE.cloverleaf.fan, 1);
    }
  });

  it("builds with the first highway on the ground and the second raised, and with one in a tunnel", () => {
    for (const layout of [
      { angle: 90, first: "ground", second: "elevated1" },
      { angle: 90, first: "ground", second: "tunnel" },
    ] as const) {
      const state = crossing(layout);
      buildDraft(state, draft(state));
      checkTurns(state, 90);
    }
  });

  it.each([200, 500])("lays a cloverleaf along a first highway curving with a %d m control offset, and every turn routes (#930)", (bend) => {
    // The curve passes half its control offset off the chord at the crossing.
    const state = crossing({ angle: 90, bend });
    const result = draftInterchange(state, X, Z + bend / 2);
    if (!result.ok) expect.fail(result.reason);
    expect(result.template).toBe("cloverleaf");
    buildDraft(state, result);
    checkTurns(state, 90);
  });

  it("refuses two highways on one level, a crossing at 45 degrees, and a one-way highway, each with its reason", () => {
    const flat = city();
    ok(flat, command("BuildRoad", { from: { x: X - 1000, z: Z }, to: { x: X + 1000, z: Z }, type: "highway" }));
    // Two highways crossing on one level stand only in a city saved before M5.6-14.
    beforeTheRule(() => ok(flat, command("BuildRoad", { from: { x: X, z: Z - 1000 }, to: { x: X, z: Z + 1000 }, type: "highway" })));
    for (const options of [{}, { template: "cloverleaf" as const }]) {
      const same = draftInterchange(flat, X + 5, Z + 5, options);
      expect(same.ok).toBe(false);
      if (!same.ok) expect(same.reason).toContain("Raise or lower one first");
    }
    const sharp = draftInterchange(crossing({ angle: 45 }), X, Z);
    expect(sharp.ok).toBe(false);
    if (!sharp.ok) expect(sharp.reason).toContain("less than 60 degrees");
    const oneWay = draftInterchange(crossing({ angle: 90, secondType: "highwayOneWay" }), X, Z);
    expect(oneWay.ok).toBe(false);
    if (!oneWay.ok) expect(oneWay.reason).toContain("two-way highways");
  });
});

describe("a cloverleaf's options", () => {
  it("drops one loop: the plan builds the other seven ramps", () => {
    const state = crossing({ angle: 90 });
    const d = draft(state, { keep: CLOVERLEAF_RAMPS.filter((r) => r !== "loop1") });
    expect(d.names).not.toContain("loop1");
    buildDraft(state, d);
  });

  it("moves the outer ramps out, and refuses them inside the loops or out of range", () => {
    const state = crossing({ angle: 90 });
    const near = draft(state);
    const outer = near.items[near.names.indexOf("outer1")] as PlanRoadInput;
    const at = Math.max(Math.abs(outer.from.x - X) + Math.abs(outer.from.z - Z), Math.abs(outer.to.x - X) + Math.abs(outer.to.z - Z));
    const far = draft(state, { leave: 300 });
    const farOuter = far.items[far.names.indexOf("outer1")] as PlanRoadInput;
    expect(Math.abs(farOuter.from.x - X) + Math.abs(farOuter.from.z - Z)).toBeGreaterThan(at);
    const inside = draftInterchange(state, X, Z, { leave: 100 });
    expect(inside.ok).toBe(false);
    if (!inside.ok) expect(inside.reason).toContain("outside its loops");
    const tooFar = draftInterchange(state, X, Z, { leave: 5000 });
    expect(tooFar.ok).toBe(false);
    buildDraft(state, far);
  });

  it("refuses an unknown ramp and none kept", () => {
    const state = crossing({ angle: 90 });
    const unknown = draftInterchange(state, X, Z, { keep: ["exit1"] });
    expect(unknown.ok).toBe(false);
    const none = draftInterchange(state, X, Z, { keep: [] });
    expect(none.ok).toBe(false);
  });
});

describe("the cloverleaf generator", () => {
  it("returns the same items on two runs and across a save and load, and changes nothing", () => {
    const state = crossing({ angle: 75 });
    const hash = hashState(state);
    const a = draft(state);
    expect(draft(state)).toEqual(a);
    expect(hashState(state)).toBe(hash);
    const loaded = deserialize(serialize(state)).state;
    expect(draftInterchange(loaded, X, Z)).toEqual(a);
  });

  it("builds every plan it returns, over angles, levels and outer distances drawn by the state's generator", () => {
    const rng = city().rng;
    const levels = [
      ["elevated1", "ground"],
      ["ground", "tunnel"],
      ["ground", "elevated1"],
    ] as const;
    for (let k = 0; k < 6; k++) {
      const angle = 60 + nextInt(rng, 61);
      const [first, second] = levels[k % levels.length] as (typeof levels)[number];
      const state = crossing({ angle, first, second });
      const base = draftInterchange(state, X, Z);
      if (!base.ok) expect.fail(`at ${angle} degrees, ${first} over ${second}: ${base.reason}`);
      const outer = base.items[base.names.indexOf("outer1")] as PlanRoadInput;
      const shortest = Math.ceil(Math.hypot(outer.from.x - X, outer.from.z - Z));
      const leave = Math.min(INTERCHANGE_BALANCE.cloverleaf.max - 100, shortest + nextInt(rng, 200));
      const result = draftInterchange(state, X, Z, { leave });
      if (!result.ok) expect.fail(`at ${angle} degrees, ${first} over ${second}, leave ${leave}: ${result.reason}`);
      buildDraft(state, result);
    }
  });
});

const FIXTURE_TREASURY = 1_000_000_000;

/** The fixture's session: an elevated highway over one on the ground, and a cloverleaf without its first loop drafted there and built from its plan. */
function playSession(): SimState {
  // The log keeps each command's seq, so the session numbers its own.
  seq = 0;
  const state = createState(2026);
  fundCity(state, FIXTURE_TREASURY);
  creditMilestones(state);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  for (const payload of [
    { from: { x: X - 1000, z: Z }, to: { x: X - 600, z: Z }, type: "highway", level: "ground", toLevel: "elevated1" },
    { from: { x: X - 600, z: Z }, to: { x: X + 600, z: Z }, type: "highway", level: "elevated1" },
    { from: { x: X + 600, z: Z }, to: { x: X + 1000, z: Z }, type: "highway", level: "elevated1", toLevel: "ground" },
    { from: { x: X, z: Z - 900 }, to: { x: X, z: Z + 900 }, type: "highway" },
  ])
    ok(state, command("BuildRoad", payload));
  at(10);
  const d = draft(state, { keep: CLOVERLEAF_RAMPS.filter((r) => r !== "loop1") });
  ok(state, command("CreatePlan", { name: "Cloverleaf interchange 1" }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("AddPlanItems", { plan, items: d.items }));
  ok(state, command("BuildPlan", { plan, items: planItems(state.plans, plan) }));
  at(20);
  return state;
}

/** Records the fixture again: `WRITE_CLOVERLEAF_FIXTURE=1 pnpm exec vitest run test/cloverleaf-generator.test.ts`. */
function writeFixture(): void {
  const state = playSession();
  const out: ReplayFixture = {
    description:
      "A cloverleaf on seed 2026 (M5.6-15, #826). p1 builds an elevated highway east to west over one on the ground north to south, then drafts a cloverleaf at their crossing without its first quadrant's loop and builds it from its plan.",
    seed: 2026,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
    treasury: FIXTURE_TREASURY,
    credited: true,
  };
  writeFileSync(new URL("./fixtures/replay/cloverleaf.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

const fixture = fixtureJson as ReplayFixture;

describe("replay fixture cloverleaf", () => {
  it("replays to its recorded hash", () => {
    if (process.env["WRITE_CLOVERLEAF_FIXTURE"]) writeFixture();
    const state = expectReplay(fixture);
    expect(state.log.map((e) => e.type)).toEqual(["BuildRoad", "BuildRoad", "BuildRoad", "BuildRoad", "CreatePlan", "AddPlanItems", "BuildPlan"]);
    const net = state.roads;
    let ramps = 0;
    for (let s = 0; s < net.segA.length; s++) if (isSegment(net, s) && roadTypeOf(net, net.segType[s] ?? 0)?.kind === "highwayRamp") ramps++;
    // Three loops of five pieces at least, and four outer ramps of four.
    expect(ramps).toBeGreaterThanOrEqual(3 * 5 + 4 * 4);
  });

  it("matches the same commands played live", () => {
    expect(hashState(playSession())).toBe(fixture.hash);
  });
});
