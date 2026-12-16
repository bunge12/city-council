// The interchange generator (M5.6-12, #823): it reads the roads at a point
// and drafts an interchange as plan items that plan mode accepts. These
// tests draw the roads, draft, and build the draft as a plan.

import { describe, expect, it } from "vitest";
import {
  DIAMOND_RAMPS,
  ROAD_TYPES,
  heightAt,
  isWaterAt,
  mapSize,
  terrainOf,
  createBareState,
  deserialize,
  draftInterchange,
  hashState,
  planItems,
  previewPlan,
  serialize,
  step,
  type Command,
  type CommandResult,
  type DiamondRamp,
  type InterchangeDraft,
  type InterchangeOptions,
  type SimState,
} from "../src/index";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import { NONE, isNode, isSegment, nodeIdLimit, segmentsAt, type RoadNetwork } from "../src/roads/network";
import { roadTypeOf } from "../src/roads/types";
import { nextInt } from "../src/rng";
import { diamondInterchange } from "../src/roads/interchange";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";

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

interface Layout {
  /** Degrees from the highway to the road. */
  angle: number;
  /** The highway's level, and the road's. */
  highway?: "elevated1" | "ground";
  road?: "ground" | "tunnel" | "elevated1";
  /** How far each road runs from the crossing at its own level, metres. */
  flat?: number;
  /** The highway's road type, and the road's. */
  highwayType?: string;
  roadType?: string;
  /** A control point offset across the highway's middle piece, for a curved highway. */
  bend?: number;
  /** The highway drawn east to west, not west to east. */
  reversed?: boolean;
}

/**
 * A highway and a road crossing at (X, Z), the road at `angle` degrees from
 * the highway. Each runs `flat` metres each side of the crossing at its own
 * level, and a raised one climbs from the ground 400 m further out. Built
 * with BuildRoad on a funded, credited city.
 */
function crossing(layout: Layout, state: SimState = city()): SimState {
  const { angle, highway = "elevated1", road = "ground", flat = 500, highwayType = "highway", roadType = "street", bend = 0, reversed = false } = layout;
  const rad = (angle * Math.PI) / 180;
  const p = (along: number, dx: number, dz: number) => ({ x: Math.round(X + along * dx), z: Math.round(Z + along * dz) });
  const draw = (dx: number, dz: number, level: string, type: string, curve = 0) => {
    const climb = 400;
    const pieces: [number, number, string, string][] = level === "ground" ? [[-flat - climb, flat + climb, "ground", "ground"]] : [
      [-flat - climb, -flat, "ground", level],
      [-flat, flat, level, level],
      [flat, flat + climb, level, "ground"],
    ];
    for (const [a, b, la, lb] of pieces) {
      const payload: Record<string, unknown> = { from: p(a, dx, dz), to: p(b, dx, dz), type, level: la, toLevel: lb };
      if (curve !== 0 && la === lb) payload["control"] = { x: Math.round(X + ((a + b) / 2) * dx - curve * dz), z: Math.round(Z + ((a + b) / 2) * dz + curve * dx) };
      ok(state, command("BuildRoad", payload), `the ${type} from ${a} to ${b}`);
    }
  };
  draw(reversed ? -1 : 1, 0, highway, highwayType, bend);
  draw(Math.cos(rad), Math.sin(rad), road, roadType);
  return state;
}

/** An elevated highway east-west and a street north-south crossing at (x, z), or false where the sim refuses one of them. */
function tryCrossing(state: SimState, x: number, z: number): boolean {
  const roads = [
    { from: { x: x - 900, z }, to: { x: x - 500, z }, type: "highway", level: "ground", toLevel: "elevated1" },
    { from: { x: x - 500, z }, to: { x: x + 500, z }, type: "highway", level: "elevated1", toLevel: "elevated1" },
    { from: { x: x + 500, z }, to: { x: x + 900, z }, type: "highway", level: "elevated1", toLevel: "ground" },
    { from: { x, z: z - 900 }, to: { x, z: z + 900 }, type: "street" },
  ];
  return roads.every((payload) => run(state, command("BuildRoad", payload)).ok);
}

function draft(state: SimState, options: InterchangeOptions = {}, x = X, z = Z): InterchangeDraft {
  const result = draftInterchange(state, x, z, options);
  if (!result.ok) expect.fail(result.reason);
  return result;
}

/** Adds `d`'s items to a new plan, checks the preview's price, builds it, and checks every item was built at that price. */
function buildDraft(state: SimState, d: InterchangeDraft): void {
  ok(state, command("CreatePlan", { name: "Interchange" }));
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

/** The ramp pieces of `net` that join a highway: one a ramp, since a ramp is split where it lands. */
const ramps = (net: RoadNetwork) => {
  const kind = (s: number) => roadTypeOf(net, net.segType[s] ?? 0)?.kind;
  const out: number[] = [];
  for (let seg = 0; seg < net.segType.length; seg++) {
    if (!isSegment(net, seg) || kind(seg) !== "highwayRamp") continue;
    const ends = [net.segA[seg] ?? NONE, net.segB[seg] ?? NONE];
    if (ends.some((n) => segmentsAt(net, n).some((s) => kind(s) === "highway"))) out.push(seg);
  }
  return out;
};

/** Every node of `net` within `r` of (x, z). */
function nodesNear(net: RoadNetwork, x: number, z: number, r: number): number[] {
  const out: number[] = [];
  for (let n = 0; n < nodeIdLimit(net); n++) if (isNode(net, n) && ((net.nodeX[n] ?? 0) - x) ** 2 + ((net.nodeZ[n] ?? 0) - z) ** 2 <= r * r) out.push(n);
  return out;
}

/** The node nearest (x, z). */
function nodeNear(net: RoadNetwork, x: number, z: number): number {
  const [n = NONE] = nodesNear(net, x, z, 5);
  return n;
}

describe("a diamond drafted on the roads the player drew", () => {
  it("lays the fixed diamond's four ramps where a highway crosses a street at right angles", () => {
    const state = crossing({ angle: 90 });
    const d = draft(state);
    expect(d.template).toBe("diamond");
    expect(d.fits).toEqual(["diamond"]);
    expect(d.names).toEqual([...DIAMOND_RAMPS]);
    // Where diamondInterchange puts them, the highway drawn west to east and
    // the street north to south, but curved: each leaves the highway at 45
    // degrees and meets the street square, which the fixed diamond's straight
    // ramps do not, so the same layout also builds at 60 and 120 degrees.
    const at = (x: number, z: number) => ({ x: X + x, z: Z + z });
    expect(d.items).toEqual([
      { kind: "road", from: at(-300, 0), to: at(0, 200), control: at(-100, 200), type: "highwayRamp", levels: ["elevated1", "ground"] },
      { kind: "road", from: at(0, -200), to: at(-300, 0), control: at(-100, -200), type: "highwayRamp", levels: ["ground", "elevated1"] },
      { kind: "road", from: at(0, 200), to: at(300, 0), control: at(100, 200), type: "highwayRamp", levels: ["ground", "elevated1"] },
      { kind: "road", from: at(300, 0), to: at(0, -200), control: at(100, -200), type: "highwayRamp", levels: ["elevated1", "ground"] },
    ]);
    buildDraft(state, d);
    expect(ramps(state.roads)).toHaveLength(4);
  });

  it.each([60, 90, 120])("builds at %d degrees, and every turn it promises routes", (angle) => {
    const state = crossing({ angle });
    const d = draft(state);
    buildDraft(state, d);
    const net = state.roads;
    const graph = routingGraphOf(net);
    const rad = (angle * Math.PI) / 180;
    const highwayEnds = [nodeNear(net, X - 900, Z), nodeNear(net, X + 900, Z)];
    const roadEnds = [nodeNear(net, Math.round(X - 900 * Math.cos(rad)), Math.round(Z - 900 * Math.sin(rad))), nodeNear(net, Math.round(X + 900 * Math.cos(rad)), Math.round(Z + 900 * Math.sin(rad)))];
    for (const n of [...highwayEnds, ...roadEnds]) expect(n).not.toBe(NONE);
    for (const r of roadEnds) {
      for (const h of highwayEnds) {
        expect(findRoute(graph, r, h).ok, `road end ${r} to highway end ${h}`).toBe(true);
        expect(findRoute(graph, h, r).ok, `highway end ${h} to road end ${r}`).toBe(true);
      }
    }
    // No route between any two ends drives a ramp against its direction, or
    // goes from one ramp straight onto another where they meet the highway.
    const isRamp = (s: number) => roadTypeOf(net, net.segType[s] ?? 0)?.kind === "highwayRamp";
    const onHighway = (n: number) => segmentsAt(net, n).some((s) => roadTypeOf(net, net.segType[s] ?? 0)?.kind === "highway");
    const ends = [...highwayEnds, ...roadEnds];
    for (const from of ends) {
      for (const to of ends) {
        if (from === to) continue;
        const route = findRoute(graph, from, to);
        if (!route.ok) continue;
        const { segments, forward, nodes } = route.route;
        segments.forEach((s, i) => {
          if (isRamp(s)) expect(forward[i], `ramp ${s} driven backward from ${from} to ${to}`).toBe(true);
          const next = segments[i + 1];
          if (next !== undefined && isRamp(s) && isRamp(next)) expect(onHighway(nodes[i + 1] ?? NONE), `ramp ${s} to ramp ${next} at the highway`).toBe(false);
        });
      }
    }
  });

  it("joins each ramp to the highway at a node of two highway pieces and two ramps, and lands two on the road each side", () => {
    const state = crossing({ angle: 90 });
    buildDraft(state, draft(state));
    const net = state.roads;
    const kinds = (n: number) => segmentsAt(net, n).map((s) => roadTypeOf(net, net.segType[s] ?? 0)?.kind ?? "").sort();
    expect(kinds(nodeNear(net, X - 300, Z))).toEqual(["highway", "highway", "highwayRamp", "highwayRamp"]);
    expect(kinds(nodeNear(net, X + 300, Z))).toEqual(["highway", "highway", "highwayRamp", "highwayRamp"]);
  });

  it("refuses at 45 degrees, on a curved highway, and away from any crossing, with the reason", () => {
    expect(draftInterchange(crossing({ angle: 45 }), X, Z)).toEqual({ ok: false, reason: "The highway and the road meet at less than 60 degrees: a diamond needs them to cross at 60 to 120" });
    const curved = draftInterchange(crossing({ angle: 90, bend: 40 }), X, Z + 20);
    expect(curved.ok ? "" : curved.reason).toMatch(/highway is not straight/);
    expect(draftInterchange(crossing({ angle: 90 }), X + 200, Z + 200)).toEqual({ ok: false, reason: "There is no highway here" });
    expect(draftInterchange(crossing({ angle: 90 }), X + 200, Z)).toEqual({ ok: false, reason: "No road crosses the highway here" });
  });

  it("finds the fixed diamond's four ramps on its own highway and street, which climb right from the ramps' junctions", () => {
    const state = city();
    const fixed = diamondInterchange(X, Z);
    for (const r of fixed) if (r.payload.type !== "highwayRamp") ok(state, command("BuildRoad", r.payload), r.name);
    const d = draft(state);
    const ends = (item: (typeof d.items)[number]) => (item.kind === "road" ? [item.from, item.to, item.levels] : []);
    const expected = fixed.filter((r) => r.payload.type === "highwayRamp").map((r) => [r.payload.from, r.payload.to, [r.payload.level, r.payload.toLevel]]);
    // The same four ramps as diamondInterchange's, in its order: north-west, south-west, north-east, south-east.
    expect(d.items.map(ends)).toEqual(expected);
    buildDraft(state, d);
    expect(ramps(state.roads)).toHaveLength(4);
  });

  it("puts each ramp on the side its traffic drives with the highway drawn east to west", () => {
    const state = crossing({ angle: 90, reversed: true });
    const d = draft(state);
    const at = (x: number, z: number) => ({ x: X + x, z: Z + z });
    // Traffic along the highway's direction (west) drives on its right, the north side: the first exit leaves east of the street and lands north.
    expect(d.items.map((i) => (i.kind === "road" ? [i.from, i.to] : []))).toEqual([
      [at(300, 0), at(0, -200)],
      [at(0, 200), at(300, 0)],
      [at(0, -200), at(-300, 0)],
      [at(-300, 0), at(0, 200)],
    ]);
    buildDraft(state, d);
    expect(ramps(state.roads)).toHaveLength(4);
  });

  it("refuses where the highway changes level too close to the crossing", () => {
    const result = draftInterchange(crossing({ angle: 90, flat: 250 }), X, Z);
    expect(result.ok ? "" : result.reason).toMatch(/highway changes level/);
  });

  it("refuses a one-way road", () => {
    const result = draftInterchange(crossing({ angle: 90, roadType: "oneWay" }), X, Z);
    expect(result.ok ? "" : result.reason).toMatch(/two-way road/);
  });

  it("refuses a one-way highway, whose other direction the ramps would serve", () => {
    const state = city();
    expect(run(state, command("CreateRoadType", { name: "One-way highway", class: "medium", slots: ["shoulder", "highwayLane-forward", "highwayLane-forward", "highwayLane-forward", "highwayLane-forward", "shoulder"] }))).toEqual({ ok: true });
    const result = draftInterchange(crossing({ angle: 90, highwayType: "custom:1" }, state), X, Z);
    expect(result.ok ? "" : result.reason).toMatch(/two-way highway/);
  });

  it("builds over a highway on the ground", () => {
    const state = crossing({ angle: 90, highway: "ground", road: "elevated1" });
    buildDraft(state, draft(state));
    expect(ramps(state.roads)).toHaveLength(4);
  });

  it("builds under a highway on the ground, with the road in a tunnel", () => {
    const state = crossing({ angle: 90, highway: "ground", road: "tunnel" });
    const d = draft(state);
    expect(d.items[0]).toMatchObject({ levels: ["ground", "tunnel"] });
    buildDraft(state, d);
  });

  it("builds over an avenue", () => {
    const state = crossing({ angle: 100, roadType: "avenue" });
    buildDraft(state, draft(state));
    expect(ramps(state.roads)).toHaveLength(4);
  });
});

describe("a diamond's options", () => {
  it("drops a ramp: the plan builds the other three", () => {
    const state = crossing({ angle: 90 });
    const keep: DiamondRamp[] = ["exit1", "entry1", "exit2"];
    const d = draft(state, { keep });
    expect(d.names).toEqual(["exit1", "entry1", "exit2"]);
    buildDraft(state, d);
    expect(ramps(state.roads)).toHaveLength(3);
  });

  it("moves the ramps along each road", () => {
    const state = crossing({ angle: 90, flat: 500 });
    const d = draft(state, { leave: 360, land: 250 });
    expect(d.items[0]).toMatchObject({ from: { x: X - 360, z: Z }, to: { x: X, z: Z + 250 } });
    buildDraft(state, d);
  });

  it("refuses ramps that would leave the highway before the road at a sharp angle, where they would cross", () => {
    const result = draftInterchange(crossing({ angle: 60 }), X, Z, { leave: 120, land: 600 });
    expect(result.ok ? "" : result.reason).toMatch(/must leave the highway at least 42\d m before their landing/);
  });

  it("refuses ramps moved out of range, an unknown ramp, and none kept", () => {
    const state = crossing({ angle: 90 });
    expect(draftInterchange(state, X, Z, { leave: 50 })).toEqual({ ok: false, reason: "A diamond's ramps leave the highway between 120 and 600 m from the crossing" });
    expect(draftInterchange(state, X, Z, { land: 900 })).toEqual({ ok: false, reason: "A diamond's ramps land on the road between 120 and 600 m from the crossing" });
    expect(draftInterchange(state, X, Z, { keep: ["exit3" as DiamondRamp] })).toEqual({ ok: false, reason: 'A diamond has no ramp "exit3"' });
    expect(draftInterchange(state, X, Z, { keep: [] })).toEqual({ ok: false, reason: "A diamond needs at least one ramp" });
  });

  it("refuses ramps that run past where the highway is straight and level", () => {
    const result = draftInterchange(crossing({ angle: 90 }), X, Z, { leave: 580 });
    expect(result.ok ? "" : result.reason).toMatch(/highway changes level/);
  });
});

describe("the generator", () => {
  it("never returns a plan the sim refuses: beside water and on slopes it builds or says why", () => {
    // Crossings whose two roads lie on dry ground no steeper than they can
    // be built, picked on the first seeds where a ramp's corner of the
    // diamond holds water, or where the highway's line climbs near its grade
    // limit.
    const reach = 900;
    const gradeOf = (id: string) => (ROAD_TYPES.find((r) => r.id === id) as { maxSlope: number }).maxSlope;
    const highwayGrade = gradeOf("highway");
    const streetGrade = gradeOf("street");
    const wet: [number, number, number][] = [];
    const steep: [number, number, number][] = [];
    for (let seed = 1; seed <= 12 && (wet.length < 3 || steep.length < 3); seed++) {
      const t = terrainOf(seed);
      const size = mapSize(t);
      const dry = (x: number, z: number) => x > 0 && z > 0 && x < size && z < size && !isWaterAt(t, x, z);
      const steepest = (x: number, z: number, dx: number, dz: number) => {
        let g = 0;
        for (let u = -reach; u < reach; u += 50) g = Math.max(g, Math.abs(heightAt(t, x + (u + 50) * dx, z + (u + 50) * dz) - heightAt(t, x + u * dx, z + u * dz)) / 50);
        return g;
      };
      for (let x = reach + 100; x < size - reach - 100; x += 100) {
        for (let z = reach + 100; z < size - reach - 100; z += 100) {
          let ok = true;
          for (let u = -reach; u <= reach && ok; u += 50) ok = dry(x + u, z) && dry(x, z + u);
          if (!ok) continue;
          const grade = steepest(x, z, 1, 0);
          if (grade > 0.8 * highwayGrade || steepest(x, z, 0, 1) > 0.8 * streetGrade) continue;
          let water = false;
          for (let a = -350; a <= 350 && !water; a += 25) for (let b = -250; b <= 250 && !water; b += 25) if (a !== 0 && b !== 0 && !dry(x + a, z + b)) water = true;
          if (water && wet.length < 3) wet.push([seed, x, z]);
          else if (!water && grade > 0.55 * highwayGrade && steep.length < 3) steep.push([seed, x, z]);
        }
      }
    }
    expect(wet.length, "crossings beside water").toBeGreaterThan(0);
    expect(steep.length, "crossings on a slope").toBeGreaterThan(0);
    let drafted = 0;
    for (const [seed, x, z] of [...wet, ...steep]) {
      const state = credited(funded(createBareState(seed)));
      // The sim may refuse the crossing itself, on ground too steep for it: there is nothing to draft at.
      if (!tryCrossing(state, x, z)) continue;
      const result = draftInterchange(state, x, z);
      if (result.ok) {
        buildDraft(state, result);
        drafted++;
      } else {
        expect(result.reason).toMatch(/cannot be built|not straight|changes level/);
      }
    }
    expect(drafted, "crossings drafted and built").toBeGreaterThan(0);
  });

  it("returns the same items on two runs and across a save and load, and changes nothing", () => {
    const state = crossing({ angle: 80 });
    const before = hashState(state);
    const a = draft(state);
    const b = draft(state);
    expect(b).toEqual(a);
    expect(hashState(state)).toBe(before);
    const loaded = deserialize(serialize(state)).state;
    expect(draft(loaded)).toEqual(a);
  });

  it("builds every plan it returns, over angles, levels and offsets drawn by the state's generator", () => {
    const rng = city().rng;
    let built = 0;
    const levels = [
      ["elevated1", "ground"],
      ["ground", "tunnel"],
      ["ground", "elevated1"],
    ] as const;
    for (let k = 0; k < 6; k++) {
      // Anywhere in the options' ranges, the shortest ramps and the longest included, so some fall back to straight.
      const angle = 60 + nextInt(rng, 61);
      const land = 120 + nextInt(rng, 481);
      const shift = Math.ceil(land * Math.abs(Math.cos((angle * Math.PI) / 180)));
      const leave = Math.min(600, shift + 120 + nextInt(rng, 481));
      const [highway, road] = levels[k % levels.length] as (typeof levels)[number];
      const state = crossing({ angle, highway, road, flat: 1000 });
      const result = draftInterchange(state, X, Z, { leave, land });
      if (!result.ok) expect.fail(`at ${angle} degrees, leave ${leave}, land ${land}, ${highway} over ${road}: ${result.reason}`);
      buildDraft(state, result);
      built++;
    }
    expect(built).toBe(6);
  });
});
