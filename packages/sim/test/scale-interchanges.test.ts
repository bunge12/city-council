// M5.6-18 (#829): the PRD's exit test drafts its interchanges on the scale
// city's highway. The walkthrough builds a small city of its own, so this
// test builds each template once on the 50,000 resident scale city, from its
// generator, at the price its plan gave.
//
// The scale city's highway runs east to west along z = 6912, raised to the
// first elevated level over the streets of three gap columns, at x = 5376,
// 6912 and 8448, each with M5-24's hand-built diamond (scale.ts,
// `buildHighway`). Each case takes one of those apart first, with the
// bulldozer's own command, and drafts in its place:
//
// - x = 6912: the diamond's ramps go, and the generator drafts a diamond
//   over the street left under the highway.
// - x = 5376: the ramps and the street go, and a new highway drawn from the
//   south, climbing onto the highway's level, ends on it: Make interchange's
//   draft, a trumpet.
// - x = 8448: the ramps and the street go, a highway on the ground takes the
//   street's place under the raised one, and the generator drafts a
//   cloverleaf where they cross.
//
// The city is paused for the builds: a paused step applies a command and
// leaves the tick, so nothing but the build is charged.

import { beforeAll, describe, expect, it } from "vitest";
import {
  draftInterchange,
  planItems,
  previewPlan,
  roadTypeIndex,
  roadTypeOf,
  step,
  submit,
  type BuildRoadPayload,
  type GeneratedScaleCity,
  type InterchangeDraft,
  type InterchangeOptions,
  type SimState,
} from "../src/index";
import { generate } from "./scale-cities";

const HIGHWAY_Z = 6912;
const STREETS = { diamond: 6912, trumpet: 5376, cloverleaf: 8448 } as const;
/** The gap column's street under the highway runs this far either side of it, its ramps' landings 200 m out. */
const STREET_REACH = 400;
const RAMP = roadTypeIndex("highwayRamp");
const STREET = roadTypeIndex("street");
const HIGHWAY = roadTypeIndex("highway");

let city: GeneratedScaleCity;
let seq = 0;

beforeAll(() => {
  city = generate(50_000);
  seq = city.state.log.reduce((most, e) => Math.max(most, e.seq), 0);
  ok(city.state, "SetSpeed", { speed: 0 });
}, 180_000);

function ok(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  expect(result, type).toEqual({ ok: true });
  do step(state);
  while (state.pending.length > 0);
}

const live = (state: SimState, s: number) => ((state.roads.segFlags[s] ?? 0) & 1) !== 0;
const ends = (state: SimState, s: number) => {
  const r = state.roads;
  return { ax: r.nodeX[r.segA[s] ?? 0] ?? 0, az: r.nodeZ[r.segA[s] ?? 0] ?? 0, bx: r.nodeX[r.segB[s] ?? 0] ?? 0, bz: r.nodeZ[r.segB[s] ?? 0] ?? 0 };
};

/** Live segments of `type` with both ends within `reach` of the crossing at (x, HIGHWAY_Z). */
function near(state: SimState, x: number, type: number, reach = STREET_REACH): number[] {
  const out: number[] = [];
  for (let s = 0; s < state.roads.segFlags.length; s++) {
    if (!live(state, s) || state.roads.segType[s] !== type) continue;
    const e = ends(state, s);
    if (Math.max(Math.abs(e.ax - x), Math.abs(e.bx - x), Math.abs(e.az - HIGHWAY_Z), Math.abs(e.bz - HIGHWAY_Z)) <= reach) out.push(s);
  }
  return out;
}

/** The street down the gap column at `x`, under the highway: the pieces on that line. */
const streetAt = (state: SimState, x: number) => near(state, x, STREET).filter((s) => ends(state, s).ax === x && ends(state, s).bx === x);

/** Bulldozes `segments` with the bulldozer's command. */
function bulldoze(state: SimState, segments: number[]): void {
  expect(segments.length).toBeGreaterThan(0);
  ok(state, "BulldozeRoad", {
    segments,
    ends: segments.map((s) => {
      const e = ends(state, s);
      return [e.ax, e.az, e.bx, e.bz];
    }),
    types: segments.map((s) => roadTypeOf(state.roads, state.roads.segType[s] ?? 0)?.id),
  });
}

function draft(state: SimState, x: number, options: InterchangeOptions = {}): InterchangeDraft {
  const result = draftInterchange(state, x, HIGHWAY_Z, options);
  if (!result.ok) expect.fail(result.reason);
  return result;
}

/** Stores `d` as a plan, prices it with `previewPlan` as the tool does, builds it, and checks the treasury fell by exactly that price and every item was built. */
function buildAtItsPrice(state: SimState, d: InterchangeDraft): number {
  ok(state, "CreatePlan", { name: d.template });
  const plan = state.plans.planFlags.length - 1;
  ok(state, "AddPlanItems", { plan, items: d.items });
  const items = planItems(state.plans, plan);
  const preview = previewPlan(state, plan, items);
  if (!preview.ok) expect.fail(preview.reason);
  expect(preview.items.map((i) => i.reason), "every item builds").toEqual(d.items.map(() => null));
  const before = state.budget.treasury;
  const tick = state.tick;
  ok(state, "BuildPlan", { plan, items });
  expect(state.tick, "paused").toBe(tick);
  expect(before - state.budget.treasury).toBe(preview.netCost);
  expect(planItems(state.plans, plan), "every item built").toEqual([]);
  return preview.netCost;
}

describe("each interchange template built from its generator on the 50,000 resident scale city's highway (#829)", () => {
  it("a diamond over the street under the highway, once M5-24's hand-built one is gone", () => {
    const state = city.state;
    const x = STREETS.diamond;
    bulldoze(state, near(state, x, RAMP));
    const d = draft(state, x);
    expect(d.template).toBe("diamond");
    expect(d.items).toHaveLength(4);
    const rampsBefore = near(state, x, RAMP, 500).length;
    expect(buildAtItsPrice(state, d)).toBeGreaterThan(0);
    expect(near(state, x, RAMP, 500).length).toBeGreaterThanOrEqual(rampsBefore + 4);
  });

  it("a trumpet where a new highway, drawn to end on the raised highway at its level, takes Make interchange", () => {
    const state = city.state;
    const x = STREETS.trumpet;
    bulldoze(state, [...near(state, x, RAMP), ...streetAt(state, x)]);
    expect(streetAt(state, x)).toEqual([]);
    const road: BuildRoadPayload = { from: { x, z: HIGHWAY_Z - 380 }, to: { x, z: HIGHWAY_Z }, type: "highway", level: "ground", toLevel: "elevated1" };
    const d = draft(state, x, { road });
    expect(d.template).toBe("trumpet");
    const highways = near(state, x, HIGHWAY, 700).length;
    expect(buildAtItsPrice(state, d)).toBeGreaterThan(0);
    expect(near(state, x, RAMP, 700).length).toBeGreaterThanOrEqual(4);
    // The new highway was built with its ramps, as far as where they meet it.
    expect(near(state, x, HIGHWAY, 700).length).toBeGreaterThan(highways);
  });

  it("a cloverleaf where a highway on the ground crosses under the raised one", () => {
    const state = city.state;
    const x = STREETS.cloverleaf;
    bulldoze(state, [...near(state, x, RAMP), ...streetAt(state, x)]);
    // Dead ends 20 m inside where the street's ends were, clear of the streets it joined: a highway meets no street.
    ok(state, "BuildRoad", { from: { x, z: HIGHWAY_Z - 380 }, to: { x, z: HIGHWAY_Z + 380 }, type: "highway" });
    const d = draft(state, x);
    expect(d.template).toBe("cloverleaf");
    expect(buildAtItsPrice(state, d)).toBeGreaterThan(0);
    expect(near(state, x, RAMP, 600).length).toBeGreaterThanOrEqual(4 * 5 + 4 * 4);
  });
});
