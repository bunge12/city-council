// The interchange generator (M5.6-12, #823): it reads the roads at a point
// and drafts an interchange as plan items that plan mode accepts. These
// tests draw the roads, draft, and build the draft as a plan.

import { describe, expect, it, vi } from "vitest";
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
  type TrumpetRamp,
  TRUMPET_RAMPS,
  INTERCHANGE_BALANCE,
  type InterchangeDraft,
  type InterchangeOptions,
  type SimState,
} from "../src/index";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import { NONE, isNode, isSegment, nodeIdLimit, segmentsAt, type RoadNetwork } from "../src/roads/network";
import { roadTypeOf } from "../src/roads/types";
import { junctionDelaySeconds, junctionTypeOf } from "../src/roads/junctions";
import { heightAlong, segmentShape } from "../src/roads/levels";
import { segmentQuad } from "../src/roads/curve";
import { nextInt } from "../src/rng";

import { diamondInterchange } from "../src/roads/interchange";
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
  /** The same for the road's, for a curved road. */
  roadBend?: number;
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
  const { angle, highway = "elevated1", road = "ground", flat = 500, highwayType = "highway", roadType = "street", bend = 0, roadBend = 0, reversed = false } = layout;
  const rad = (angle * Math.PI) / 180;
  const p = (along: number, dx: number, dz: number) => ({ x: Math.round(X + along * dx), z: Math.round(Z + along * dz) });
  const draw = (dx: number, dz: number, level: string, type: string, curve = 0) => {
    const climb = 400;
    const pieces: [number, number, string, string][] = level === "ground" ? (curve !== 0 ? [[-flat - climb, -flat, "ground", "ground"], [-flat, flat, "ground", "ground"], [flat, flat + climb, "ground", "ground"]] : [[-flat - climb, flat + climb, "ground", "ground"]]) : [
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
  draw(Math.cos(rad), Math.sin(rad), road, roadType, roadBend);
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

/**
 * That no route between any two of `ends` drives a ramp against its
 * direction, or goes from one ramp straight onto another where they meet a
 * highway.
 */
function checkRamps(net: RoadNetwork, graph: ReturnType<typeof routingGraphOf>, ends: readonly number[]): void {
  const isRamp = (s: number) => roadTypeOf(net, net.segType[s] ?? 0)?.kind === "highwayRamp";
  const onHighway = (n: number) => segmentsAt(net, n).some((s) => roadTypeOf(net, net.segType[s] ?? 0)?.kind === "highway");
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
}

let spots: [number, number, number, "wet" | "steep"][] | undefined;

/**
 * Crossing points whose two lines lie on dry ground no steeper than a road
 * can be built, picked on the first seeds where a ramp's corner holds water,
 * or where the highway's line climbs near its grade limit: three of each.
 */
function sweepSpots(): [number, number, number, "wet" | "steep"][] {
  if (spots) return spots;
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
  spots = [...wet.map((p): [number, number, number, "wet"] => [...p, "wet"]), ...steep.map((p): [number, number, number, "steep"] => [...p, "steep"])];
  return spots;
}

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
    checkRamps(net, graph, [...highwayEnds, ...roadEnds]);
  });

  it("joins each ramp to the highway at a node of two highway pieces and two ramps, and lands two on the road each side", () => {
    const state = crossing({ angle: 90 });
    buildDraft(state, draft(state));
    const net = state.roads;
    const kinds = (n: number) => segmentsAt(net, n).map((s) => roadTypeOf(net, net.segType[s] ?? 0)?.kind ?? "").sort();
    expect(kinds(nodeNear(net, X - 300, Z))).toEqual(["highway", "highway", "highwayRamp", "highwayRamp"]);
    expect(kinds(nodeNear(net, X + 300, Z))).toEqual(["highway", "highway", "highwayRamp", "highwayRamp"]);
  });

  it.each([
    ["a highway curving gently", { angle: 90, bend: 60 }, 0, 30],
    ["a highway curving at about 420 m radius", { angle: 90, bend: 600 }, 0, 300],
    // Tight enough that ramps laid between the two roads' frames once turned to cross the highway at a shallow angle.
    ["a highway curving at about 280 m radius", { angle: 90, bend: 900 }, 0, 450],
    // The street's curve crosses the highway 158 m west of the chord's crossing.
    ["a street curving across a highway at 70 degrees", { angle: 70, roadBend: 300 }, -158, 0],
  ] as const)("lays a diamond along %s and builds it (#930)", (_, layout, dx, dz) => {
    // A curved highway passes its control point's offset halfway out from the chord at the crossing.
    const state = crossing(layout);
    const d = draft(state, {}, X + dx, Z + dz);
    expect(d.template).toBe("diamond");
    expect(new Set(d.names)).toEqual(new Set(DIAMOND_RAMPS));
    buildDraft(state, d);
    expect(ramps(state.roads).length).toBeGreaterThanOrEqual(4);
  });

  it("drafts a second diamond 1 km along a highway that has one, and refuses a second at the same crossing (#968)", () => {
    // A raised highway over two streets 1 km apart.
    const state = city();
    ok(state, command("BuildRoad", { from: { x: X - 1400, z: Z }, to: { x: X - 1000, z: Z }, type: "highway", level: "ground", toLevel: "elevated1" }));
    ok(state, command("BuildRoad", { from: { x: X - 1000, z: Z }, to: { x: X + 1600, z: Z }, type: "highway", level: "elevated1", toLevel: "elevated1" }));
    ok(state, command("BuildRoad", { from: { x: X + 1600, z: Z }, to: { x: X + 2000, z: Z }, type: "highway", level: "elevated1", toLevel: "ground" }));
    for (const sx of [0, 1000]) ok(state, command("BuildRoad", { from: { x: X + sx, z: Z - 600 }, to: { x: X + sx, z: Z + 600 }, type: "street" }));
    buildDraft(state, draft(state));
    expect(draftInterchange(state, X, Z)).toEqual({ ok: false, reason: "Ramps already join the highway or the road at this crossing" });
    const next = draft(state, {}, X + 1000, Z);
    expect(next.template).toBe("diamond");
    buildDraft(state, next);
    expect(ramps(state.roads)).toHaveLength(8);
  });

  it("refuses at 45 degrees, and away from any crossing, with the reason", () => {
    expect(draftInterchange(crossing({ angle: 45 }), X, Z)).toEqual({ ok: false, reason: "The highway and the road meet at less than 60 degrees: a diamond needs them to cross at 60 to 120" });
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

  it("falls back to its shortest ramps where the highway changes level too close to the crossing for its own, and refuses lengths that do not fit (#968)", () => {
    const state = crossing({ angle: 90, flat: 250 });
    const d = draft(state);
    expect([d.leave, d.land]).toEqual([INTERCHANGE_BALANCE.diamond.min, INTERCHANGE_BALANCE.diamond.min]);
    const asked = draftInterchange(state, X, Z, { leave: 300 });
    expect(asked.ok ? "" : asked.reason).toMatch(/highway changes level/);
    buildDraft(state, d);
    expect(ramps(state.roads)).toHaveLength(4);
  });

  it("refuses a one-way road", () => {
    const result = draftInterchange(crossing({ angle: 90, roadType: "oneWay" }), X, Z);
    expect(result.ok ? "" : result.reason).toMatch(/two-way road/);
  });

  it("refuses a one-way highway, whose other direction the ramps would serve", () => {
    const state = city();
    expect(run(state, command("CreateRoadType", { name: "Wide one-way highway", class: "medium", slots: ["shoulder", "highwayLane-forward", "highwayLane-forward", "highwayLane-forward", "highwayLane-forward", "shoulder"] }))).toEqual({ ok: true });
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
    const spots = sweepSpots();
    expect(spots.filter((s) => s[3] === "wet").length, "crossings beside water").toBeGreaterThan(0);
    expect(spots.filter((s) => s[3] === "steep").length, "crossings on a slope").toBeGreaterThan(0);
    let drafted = 0;
    for (const [seed, x, z] of spots) {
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

interface Tee {
  /** Degrees from the through highway (drawn west to east) to the ending one. */
  angle: number;
  /** The level both are at. */
  level?: "ground" | "elevated1" | "elevated2";
  /** How far the ending highway runs from the junction at that level, metres. */
  length?: number;
  /** For a through highway built as a pair of one-way highways on the ground, the gap between them, metres; `swap` as `BuildRoadPair`'s. */
  pair?: { gap: number; swap?: boolean };
  /** A control point offset across the through highway's middle, for a curved one. */
  bend?: number;
}

/**
 * A through highway west to east through (X, Z), 1,500 m each side at
 * `level`, and a highway ending on it there at `angle`, `length` long at
 * that level. A raised one climbs from the ground 400 m further out.
 */
function tee(layout: Tee, state: SimState = city()): SimState {
  const { angle, level = "ground", length = 1200, bend = 0, pair } = layout;
  const rad = (angle * Math.PI) / 180;
  const [bx, bz] = [Math.cos(rad), Math.sin(rad)];
  const at = (u: number, dx: number, dz: number) => ({ x: Math.round(X + u * dx), z: Math.round(Z + u * dz) });
  const build = (from: { x: number; z: number }, to: { x: number; z: number }, la: string, lb: string, control?: { x: number; z: number }) =>
    ok(state, command("BuildRoad", { from, to, type: "highway", level: la, toLevel: lb, ...(control ? { control } : {}) }), `the highway from ${from.x},${from.z} to ${to.x},${to.z}`);
  if (pair) ok(state, command("BuildRoadPair", { from: at(-1500, 1, 0), to: at(1500, 1, 0), type: "highwayOneWay", gap: pair.gap, swap: pair.swap ?? false }), "the pair");
  else if (level === "ground") build(at(-1500, 1, 0), at(1500, 1, 0), "ground", "ground", bend ? { x: X, z: Z + bend } : undefined);
  else {
    build(at(-1900, 1, 0), at(-1500, 1, 0), "ground", level);
    build(at(-1500, 1, 0), at(1500, 1, 0), level, level, bend ? { x: X, z: Z + bend } : undefined);
    build(at(1500, 1, 0), at(1900, 1, 0), level, "ground");
  }
  // A curved through highway's middle is bend / 2 off the straight line; on a pair, the ending highway meets the near one.
  const near = pair ? pair.gap / 2 + PAIR_WIDTH / 2 : bend / 2;
  const foot = (u: number) => ({ x: Math.round(X + u * bx), z: Math.round(Z + near + u * bz) });
  // The highway ending on the other at one level stands only in a city saved before M5.6-14.
  beforeTheRule(() => build(foot(0), foot(length), level, level));
  if (level !== "ground") build(foot(length), foot(length + 400), level, "ground");
  return state;
}

/**
 * A highway from the west running straight to 60 m past (X, Z), then
 * turning a quarter circle of `radius` metres, north for a positive radius,
 * south toward the ending highway for a negative one, as two 45 degree
 * pieces and on; the ending highway comes from the south.
 */
/** Where `bent(radius)`'s through highway ends past its turn. */
const BENT_END = (radius: number) => {
  const r = Math.abs(radius);
  const north = radius > 0 ? -1 : 1;
  return { x: X + 60 + r, z: Z + north * r + north * 800 };
};

function bent(radius: number): SimState {
  const state = city();
  const r = Math.abs(radius);
  const north = radius > 0 ? -1 : 1;
  const k = r * (Math.SQRT2 - 1);
  const a = { x: X + 60, z: Z };
  // The circle's centre, and the turn's points at 45 and 90 degrees with the control points between.
  const cz = Z - north * -r;
  const at45 = { x: Math.round(X + 60 + r * Math.SQRT1_2), z: Math.round(cz - north * r * Math.SQRT1_2) };
  const at90 = { x: X + 60 + r, z: cz };
  const build = (from: { x: number; z: number }, to: { x: number; z: number }, control?: { x: number; z: number }) =>
    ok(state, command("BuildRoad", { from, to, type: "highway", ...(control ? { control } : {}) }), `the highway from ${from.x},${from.z} to ${to.x},${to.z}`);
  build({ x: X - 1500, z: Z }, a);
  build(a, at45, { x: Math.round(X + 60 + k), z: Z });
  build(at45, at90, { x: at90.x, z: Math.round(Z + north * (r - k)) });
  build(at90, BENT_END(radius));
  beforeTheRule(() => build({ x: X, z: Z }, { x: X, z: Z + 1200 }));
  return state;
}

/** A one-way highway's width, metres. */
const PAIR_WIDTH = ROAD_TYPES.find((t) => t.id === "highwayOneWay")?.width ?? 0;

/** Builds a trumpet's draft and checks every turn it promises routes: each way along the through highway onto the ending one, and back. */
function buildTrumpet(state: SimState, d: InterchangeDraft, angle: number, level = "ground", ends?: { x: number; z: number }[]): void {
  buildDraft(state, d);
  const net = state.roads;
  const rad = (angle * Math.PI) / 180;
  const out = level === "ground" ? 1500 : 1900;
  const through = (ends ?? [{ x: X - out, z: Z }, { x: X + out, z: Z }]).map((p) => nodeNear(net, p.x, p.z));
  const reach = level === "ground" ? 1200 : 1600;
  const ending = nodeNear(net, Math.round(X + reach * Math.cos(rad)), Math.round(Z + reach * Math.sin(rad)));
  for (const n of [...through, ending]) expect(n).not.toBe(NONE);
  const graph = routingGraphOf(net);
  for (const h of through) {
    expect(turns(net, graph, ending, h), `ending highway to through end ${h}`).toBe(true);
    expect(turns(net, graph, h, ending), `through end ${h} to the ending highway`).toBe(true);
  }
  expect(turns(net, graph, through[0] ?? NONE, through[1] ?? NONE)).toBe(true);
  expect(turns(net, graph, through[1] ?? NONE, through[0] ?? NONE)).toBe(true);
  checkRamps(net, graph, [...through, ending]);
}

/**
 * Whether a route from `from` to `to` exists that never turns round at a
 * dead end on the way: a car may turn at a highway's dead end, so a route
 * that does could stand in for a ramp that is missing or on the wrong side.
 */
function turns(net: RoadNetwork, graph: ReturnType<typeof routingGraphOf>, from: number, to: number): boolean {
  const route = findRoute(graph, from, to);
  if (!route.ok) return false;
  return route.route.nodes.slice(1, -1).every((n) => segmentsAt(net, n).length > 1);
}

describe("a trumpet drafted where a highway ends on another", () => {
  it.each([60, 90, 120])("builds at %d degrees, and every turn routes", (angle) => {
    const state = tee({ angle });
    const d = draft(state);
    expect(d.template).toBe("trumpet");
    expect(d.fits).toEqual(["trumpet", "directionalT"]);
    expect(d.junction?.node).toBe(nodeNear(state.roads, X, Z));
    expect(d.names.filter((n) => n === "cut")).toHaveLength(1);
    expect(new Set(d.names)).toEqual(new Set(["cut", ...TRUMPET_RAMPS]));
    buildTrumpet(state, d, angle);
  });

  it("cuts the ending highway back to where all four ramps meet it, and leaves the through highway whole", () => {
    const state = tee({ angle: 90 });
    buildTrumpet(state, draft(state), 90);
    const net = state.roads;
    const kinds = (n: number) => segmentsAt(net, n).map((s) => roadTypeOf(net, net.segType[s] ?? 0)?.kind ?? "").sort();
    const land = INTERCHANGE_BALANCE.trumpet.land;
    expect(kinds(nodeNear(net, X, Z + land))).toEqual(["highway", "highwayRamp", "highwayRamp", "highwayRamp", "highwayRamp"]);
    // The junction is gone: the through highway runs on, with no road off it there.
    expect(kinds(nodeNear(net, X, Z)).filter((k) => k !== "highwayRamp")).toEqual(["highway", "highway"]);
  });

  it("builds raised, with the ramps across passing under", () => {
    const state = tee({ angle: 90, level: "elevated1" });
    const d = draft(state);
    expect(d.items.some((i) => i.kind === "road" && i.levels?.includes("ground"))).toBe(true);
    buildTrumpet(state, d, 90, "elevated1");
  });

  it("refuses at 45 degrees, on a through highway curving too tightly, and where no highway ends on another, with the reason", () => {
    expect(draftInterchange(tee({ angle: 45 }), X, Z)).toEqual({ ok: false, reason: "The highways meet at less than 60 degrees: a trumpet needs them to meet at 60 to 120" });
    const tight = bent(80);
    const curved = draftInterchange(tight, X, Z);
    expect(curved.ok ? "" : curved.reason).toMatch(/through highway curves too tightly within the interchange: its ramps need a curve of at least 100 m radius/);
    // With the loop and the cut back the player chose, the generator tries no other.
    const inside = draftInterchange(bent(-130), X, Z, { loop: "left", land: 250 });
    expect(inside.ok ? "" : inside.reason).toBe("The through highway curves too tightly toward the ramps on its inside for the interchange to fit");
    expect(draftInterchange(city(), X, Z, { template: "trumpet" })).toEqual({ ok: false, reason: "No highway ends on another here" });
  });

  it.each([
    [250, "away from"],
    [400, "away from"],
    [-600, "toward"],
  ])("lays a trumpet and a directional T along a through highway curving at %d m radius %s the ending one, and builds them", (radius) => {
    for (const template of ["trumpet", "directionalT"] as const) {
      const state = bent(radius);
      const d = draft(state, { template });
      expect(d.template).toBe(template);
      buildTrumpet(state, d, 90, "ground", [{ x: X - 1500, z: Z }, BENT_END(radius)]);
    }
  });

  it.each([150, 300])("drafts a trumpet where the ending highway curves away %d m over its last kilometre, and builds it (#930)", (off) => {
    // What is cut away is never kept, so it may curve; where it is cut back to it still heads at the through highway.
    const state = city();
    ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highway" }));
    beforeTheRule(() => ok(state, command("BuildRoad", { from: { x: X, z: Z }, control: { x: X, z: Z + 500 }, to: { x: X + off, z: Z + 1000 }, type: "highway" })));
    const d = draft(state);
    expect(d.template).toBe("trumpet");
    buildDraft(state, d);
  });

  it("refuses a standing ending highway that runs along the through highway where the ramps would meet it", () => {
    const state = city();
    ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highway" }));
    // It leaves at a right angle, then swings round to run east 250 m out.
    beforeTheRule(() => {
      ok(state, command("BuildRoad", { from: { x: X, z: Z }, to: { x: X, z: Z + 100 }, type: "highway" }));
      ok(state, command("BuildRoad", { from: { x: X, z: Z + 100 }, control: { x: X, z: Z + 250 }, to: { x: X + 400, z: Z + 250 }, type: "highway" }));
    });
    // Left to itself the generator cuts back shorter, to 150 m, where it still heads square enough; at 250 m it does not.
    expect(draft(state).land).toBe(INTERCHANGE_BALANCE.trumpet.min);
    const result = draftInterchange(state, X, Z, { land: 250 });
    expect(result.ok ? "" : result.reason).toMatch(/ending highway must still head at the through highway at 60 to 120 degrees/);
  });

  it("refuses a one-way highway, and a cut-back too close for the ramps across to climb", () => {
    const state = city();
    expect(run(state, command("CreateRoadType", { name: "Wide one-way highway", class: "medium", slots: ["shoulder", "highwayLane-forward", "highwayLane-forward", "highwayLane-forward", "highwayLane-forward", "shoulder"] }))).toEqual({ ok: true });
    ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highway" }));
    ok(state, command("BuildRoad", { from: { x: X, z: Z }, to: { x: X, z: Z + 1200 }, type: "custom:1" }));
    expect(draftInterchange(state, X, Z)).toEqual({ ok: false, reason: "A trumpet needs a two-way ending highway: its ramps serve both directions" });
    const close = draftInterchange(tee({ angle: 60 }), X, Z, { template: "trumpet", land: 150 });
    expect(close.ok ? "" : close.reason).toMatch(/must be cut back at least \d+ m from the through highway/);
  });

  it("cuts back through a joint in the ending highway, each stretch named with its own type", () => {
    const state = tee({ angle: 90, length: 100 });
    ok(state, command("BuildRoad", { from: { x: X, z: Z + 100 }, to: { x: X, z: Z + 1200 }, type: "highway" }));
    const d = draft(state);
    expect(d.names.filter((n) => n === "cut")).toHaveLength(2);
    buildTrumpet(state, d, 90);
  });

  it("refuses an ending highway too short to cut back, or with a junction inside the trumpet", () => {
    // Too short for its own cut back, it takes the shortest (#968); shorter still, it is refused with what that needs.
    expect(draft(tee({ angle: 90, length: 200 })).land).toBe(INTERCHANGE_BALANCE.trumpet.min);
    const short = draftInterchange(tee({ angle: 90, length: 150 }), X, Z);
    expect(short.ok ? "" : short.reason).toMatch(/too short for a trumpet: it needs 160 m/);
    const state = tee({ angle: 90 });
    beforeTheRule(() => ok(state, command("BuildRoad", { from: { x: X, z: Z + 150 }, to: { x: X + 600, z: Z + 150 }, type: "highway" })));
    const joined = draftInterchange(state, X, Z);
    expect(joined.ok ? "" : joined.reason).toMatch(/junction 150 m from the end/);
  });
});

describe("a trumpet's options", () => {
  it("puts the loop on the right: the far side's traffic comes on round it", () => {
    const state = tee({ angle: 90 });
    const left = draft(state);
    const right = draft(state, { loop: "right" });
    // The loop is the ramp of seven pieces: five round the loop, one across, one down to the cut-back end.
    const pieces = (d: InterchangeDraft, name: string) => d.names.filter((n) => n === name).length;
    expect([pieces(left, "farExit"), pieces(left, "farEntry")]).toEqual([7, 6]);
    expect([pieces(right, "farExit"), pieces(right, "farEntry")]).toEqual([6, 7]);
    // And it lies on the side named, seen from the ending highway facing the junction: left is west here.
    const middle = (d: InterchangeDraft, name: string) => {
      const xs = d.items.filter((_, i) => d.names[i] === name).flatMap((i) => (i.kind === "road" ? [i.from.x, i.to.x] : []));
      return xs.reduce((a, b) => a + b, 0) / xs.length;
    };
    expect(middle(left, "farExit")).toBeLessThan(X);
    expect(middle(right, "farEntry")).toBeGreaterThan(X);
    buildTrumpet(state, right, 90);
  });

  it.each([60, 120])("puts the loop on the right at %d degrees", (angle) => {
    const state = tee({ angle });
    buildTrumpet(state, draft(state, { loop: "right" }), angle);
  });

  it("drops a ramp: the plan builds the other three", () => {
    const keep: TrumpetRamp[] = ["nearExit", "nearEntry", "farExit"];
    const state = tee({ angle: 90 });
    const d = draft(state, { keep });
    expect(new Set(d.names)).toEqual(new Set(["cut", ...keep]));
    buildDraft(state, d);
    // The turn the dropped ramp carried, from the ending highway onto the far side, west, is gone; the others stay.
    const net = state.roads;
    const graph = routingGraphOf(net);
    const [west, east, ending] = [nodeNear(net, X - 1500, Z), nodeNear(net, X + 1500, Z), nodeNear(net, X, Z + 1200)];
    expect(turns(net, graph, ending, west)).toBe(false);
    expect(turns(net, graph, ending, east)).toBe(true);
    expect(turns(net, graph, west, ending)).toBe(true);
    expect(turns(net, graph, east, ending)).toBe(true);
  });

  it("moves the ramps along each road", () => {
    const state = tee({ angle: 90 });
    const d = draft(state, { leave: 380, land: 330 });
    buildTrumpet(state, d, 90);
    expect(segmentsAt(state.roads, nodeNear(state.roads, X, Z + 330))).toHaveLength(5);
    for (const x of [X - 380, X + 380]) {
      const kinds = segmentsAt(state.roads, nodeNear(state.roads, x, Z)).map((s) => roadTypeOf(state.roads, state.roads.segType[s] ?? 0)?.kind);
      expect(kinds, `the slip ramp at ${x}`).toContain("highwayRamp");
    }
  });

  it("passes the ramps across under a highway on the ground, and over a raised one", () => {
    const ground = tee({ angle: 90 });
    const under = draft(ground, { cross: "under" });
    expect(under.items.some((i) => i.kind === "road" && i.levels?.includes("tunnel"))).toBe(true);
    buildTrumpet(ground, under, 90);
    const raised = tee({ angle: 90, level: "elevated1" });
    const over = draft(raised, { cross: "over" });
    expect(over.items.some((i) => i.kind === "road" && i.levels?.includes("elevated2"))).toBe(true);
    buildTrumpet(raised, over, 90, "elevated1");
  });

  it("refuses ramps moved out of range, an unknown ramp, none kept, and a diamond at a T", () => {
    const state = tee({ angle: 90 });
    expect(draftInterchange(state, X, Z, { land: 100 })).toEqual({ ok: false, reason: "A trumpet's ramps meet the ending highway between 150 and 600 m from the junction" });
    const far = draftInterchange(state, X, Z, { leave: 700 });
    expect(far.ok ? "" : far.reason).toMatch(/^Here a trumpet's slip ramps can leave and join the through highway \d+ to \d+ m either side/);
    expect(draftInterchange(state, X, Z, { keep: ["exit1"] })).toEqual({ ok: false, reason: 'A trumpet has no ramp "exit1"' });
    expect(draftInterchange(state, X, Z, { keep: [] })).toEqual({ ok: false, reason: "A trumpet needs at least one ramp" });
    const diamond = draftInterchange(state, X, Z, { template: "diamond" });
    expect(diamond.ok).toBe(false);
  });
});

/**
 * The least height between the surfaces of any two road pieces of `net`
 * that cross in plan without sharing a node, metres, sampling each curve in
 * 48 straight parts: Infinity where none cross.
 */
function leastClearance(state: SimState): number {
  const net = state.roads;
  const terrain = terrainOf(state.seed);
  const parts = 48;
  const lines: { seg: number; u0: number; u1: number; ax: number; az: number; bx: number; bz: number }[] = [];
  for (let seg = 0; seg < net.segType.length; seg++) {
    if (!isSegment(net, seg)) continue;
    const q = segmentQuad(net, seg);
    const at = (u: number) => ({ x: (1 - u) * (1 - u) * q.ax + 2 * (1 - u) * u * q.cx + u * u * q.bx, z: (1 - u) * (1 - u) * q.az + 2 * (1 - u) * u * q.cz + u * u * q.bz });
    for (let k = 0; k < parts; k++) {
      const a = at(k / parts);
      const b = at((k + 1) / parts);
      lines.push({ seg, u0: k / parts, u1: (k + 1) / parts, ax: a.x, az: a.z, bx: b.x, bz: b.z });
    }
  }
  let least = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const p = lines[i] as (typeof lines)[number];
    for (let k = i + 1; k < lines.length; k++) {
      const q = lines[k] as (typeof lines)[number];
      if (p.seg === q.seg) continue;
      const shared = [net.segA[p.seg], net.segB[p.seg]].some((n) => n === net.segA[q.seg] || n === net.segB[q.seg]);
      if (shared) continue;
      const rx = p.bx - p.ax;
      const rz = p.bz - p.az;
      const sx = q.bx - q.ax;
      const sz = q.bz - q.az;
      const den = rx * sz - rz * sx;
      if (den === 0) continue;
      const t = ((q.ax - p.ax) * sz - (q.az - p.az) * sx) / den;
      const u = ((q.ax - p.ax) * rz - (q.az - p.az) * rx) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const hp = heightAlong(terrain, segmentShape(net, p.seg), p.u0 + t * (p.u1 - p.u0));
      const hq = heightAlong(terrain, segmentShape(net, q.seg), q.u0 + u * (q.u1 - q.u0));
      least = Math.min(least, Math.abs(hp - hq));
    }
  }
  return least;
}

/** The levels the ramps of draft `d` take across the through highway: the level of each piece that runs level and is not at `flat`. */
const acrossLevels = (d: InterchangeDraft, flat: string): string[] => [
  ...new Set(d.items.flatMap((i) => (i.kind === "road" && i.type === "highwayRamp" && i.levels && i.levels[0] === i.levels[1] && i.levels[0] !== flat ? [i.levels[0]] : []))),
];

describe("a trumpet's level across the through highway (M5.6-14)", () => {
  it.each([
    ["ground", "over", "elevated1"],
    ["ground", "under", "tunnel"],
    ["elevated1", "under", "ground"],
    ["elevated1", "over", "elevated2"],
    ["elevated2", "under", "elevated1"],
  ] as const)("on %s, %s: its ramps cross at %s, every turn routes and every crossing clears", (level, cross, across) => {
    const state = tee({ angle: 90, level });
    const d = draft(state, { cross });
    expect(d.cross).toBe(cross);
    expect(acrossLevels(d, level)).toEqual([across]);
    buildTrumpet(state, d, 90, level);
    expect(leastClearance(state)).toBeGreaterThanOrEqual(6.5);
  });

  it.each(["trumpet", "directionalT"] as const)("goes over on the ground and under a raised highway by default, and says each way clears: %s", (template) => {
    const ground = draft(tee({ angle: 90 }), { template });
    expect(ground.cross).toBe("over");
    expect(ground.crosses).toEqual({ over: null, under: null });
    const raised = draft(tee({ angle: 90, level: "elevated1" }), { template });
    expect(raised.cross).toBe("under");
    expect(raised.crosses).toEqual({ over: null, under: null });
  });

  it("goes under at elevated level 2, and says nothing is built above it", () => {
    const state = tee({ angle: 90, level: "elevated2" });
    const d = draft(state);
    expect(d.cross).toBe("under");
    expect(d.crosses?.over).toBe("Nothing is built above elevated level 2: a trumpet's ramps can only pass under the highway");
    expect(draftInterchange(state, X, Z, { cross: "over" })).toEqual({ ok: false, reason: "Nothing is built above elevated level 2: a trumpet's ramps can only pass under the highway" });
    const directional = draft(state, { template: "directionalT" });
    expect(acrossLevels(directional, "elevated2")).toEqual(["elevated1"]);
    buildTrumpet(state, directional, 90, "elevated2");
    expect(leastClearance(state)).toBeGreaterThanOrEqual(6.5);
  });

  it("refuses highways meeting in a tunnel, with the reason", () => {
    const state = city();
    beforeTheRule(() => {
      ok(state, command("BuildRoad", { from: { x: X - 1900, z: Z }, to: { x: X - 1500, z: Z }, type: "highway", level: "ground", toLevel: "tunnel" }));
      ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highway", level: "tunnel", toLevel: "tunnel" }));
      ok(state, command("BuildRoad", { from: { x: X, z: Z }, to: { x: X, z: Z + 1200 }, type: "highway", level: "tunnel", toLevel: "tunnel" }));
    });
    expect(draftInterchange(state, X, Z)).toEqual({ ok: false, reason: "The highways meet in a tunnel: a trumpet's ramps cannot cross a highway there" });
  });

  it("offers the other way where a road stands in the way of the default one, and refuses with the reason where neither clears", () => {
    // Where the default trumpet's loop crosses to the near side, 30 m out on the far side: a street climbing to elevated level 1
    // passes too close under the ramp that goes over, and one dropping to a tunnel too close over the ramp that goes under.
    const probe = draft(tee({ angle: 90 }));
    const xs = probe.items.flatMap((i) => (i.kind === "road" && i.levels?.[0] === "elevated1" && i.levels[1] === "elevated1" && i.from.x === i.to.x ? [i.from.x] : []));
    expect(xs).toHaveLength(2);
    // A short street, one ramp from the ground, half way between levels where the loop's ramp crosses it.
    const x0 = Math.min(...xs);
    const street = (state: SimState, z: number, to: "elevated1" | "tunnel") => ok(state, command("BuildRoad", { from: { x: x0 - 40, z }, to: { x: x0 + 40, z }, type: "street", level: "ground", toLevel: to }));
    const blocked = tee({ angle: 90 });
    street(blocked, Z - 30, "elevated1");
    const d = draft(blocked);
    expect(d.cross).toBe("under");
    expect(d.crosses?.over).toMatch(/cannot be built: /);
    expect(d.crosses?.under).toBeNull();
    buildTrumpet(blocked, d, 90);

    // Raised, the default is under, at ground level: a street climbing there takes it, and the ramps go over instead.
    const raised = tee({ angle: 90, level: "elevated1" });
    const rx = Math.min(...draft(raised).items.flatMap((i) => (i.kind === "road" && i.levels?.[0] === "ground" && i.levels[1] === "ground" && i.from.x === i.to.x ? [i.from.x] : [])));
    ok(raised, command("BuildRoad", { from: { x: rx - 40, z: Z - 30 }, to: { x: rx + 40, z: Z - 30 }, type: "street", level: "ground", toLevel: "elevated1" }));
    const up = draft(raised);
    expect(up.cross).toBe("over");
    expect(up.crosses?.under).toMatch(/cannot be built: /);
    buildTrumpet(raised, up, 90, "elevated1");

    const neither = tee({ angle: 90 });
    street(neither, Z - 30, "elevated1");
    street(neither, Z - 45, "tunnel");
    // With the loop and the cut back given, as the panel sends them once the player sets them: left to itself the generator would move the loop.
    const refused = draftInterchange(neither, X, Z, { loop: "left", land: 250 });
    expect(refused.ok ? "" : refused.reason).toMatch(/cannot be built: /);
    expect(draftInterchange(neither, X, Z, { cross: "under" }).ok).toBe(false);
  });

  it("leaves no junction where the T was: the old node joins two pieces of the through highway, and costs no delay", () => {
    const state = tee({ angle: 90 });
    const joint = nodeNear(state.roads, X, Z);
    expect(junctionDelaySeconds(junctionTypeOf(state.roads, joint))).toBeGreaterThan(0);
    buildTrumpet(state, draft(state), 90);
    const net = state.roads;
    expect(isNode(net, joint)).toBe(true);
    expect(segmentsAt(net, joint).map((s) => roadTypeOf(net, net.segType[s] ?? 0)?.id)).toEqual(["highway", "highway"]);
    expect(junctionTypeOf(net, joint)).toBe("none");
    expect(junctionDelaySeconds(junctionTypeOf(net, joint))).toBe(0);
  });
});

describe("a trumpet on a through highway built as a pair of one-way highways (M5.6-14)", () => {
  /** Every turn routes between the ending highway and each carriageway's two ends, and along each carriageway. */
  function pairRoutes(state: SimState, gap: number): void {
    const net = state.roads;
    const off = gap / 2 + PAIR_WIDTH / 2;
    const ends = [nodeNear(net, X - 1500, Z + off), nodeNear(net, X + 1500, Z + off), nodeNear(net, X - 1500, Z - off), nodeNear(net, X + 1500, Z - off)];
    const ending = nodeNear(net, X, Z + off + 1200);
    for (const n of [...ends, ending]) expect(n).not.toBe(NONE);
    const graph = routingGraphOf(net);
    // Each carriageway runs one way, so from the ending highway a car reaches each carriageway's downstream end, and
    // each upstream end reaches the ending highway.
    const downstream = ends.filter((n) => findRoute(graph, ending, n).ok);
    const upstream = ends.filter((n) => findRoute(graph, n, ending).ok);
    expect(downstream).toHaveLength(2);
    expect(upstream).toHaveLength(2);
    for (const n of downstream) expect(turns(net, graph, ending, n), `ending highway to ${n}`).toBe(true);
    for (const n of upstream) expect(turns(net, graph, n, ending), `${n} to the ending highway`).toBe(true);
    checkRamps(net, graph, [...ends, ending]);
  }

  it.each([2, 6, 48, 96])("builds a trumpet with each ramp on the carriageway its traffic uses, %d m apart", (gap) => {
    const state = tee({ angle: 90, pair: { gap } });
    const off = gap / 2 + PAIR_WIDTH / 2;
    const d = draft(state, {}, X, Z + off);
    expect(d.template).toBe("trumpet");
    const net = state.roads;
    // The far side's ramps join the far carriageway; the slip ramps the near one.
    const zs = (name: string) => d.items.filter((_, k) => d.names[k] === name).flatMap((i) => (i.kind === "road" ? [i.from.z, i.to.z] : []));
    expect(zs("farExit")).toContain(Z - off);
    expect(zs("farEntry")).toContain(Z - off);
    expect(zs("nearExit")).toContain(Z + off);
    expect(zs("nearEntry")).toContain(Z + off);
    buildDraft(state, d);
    pairRoutes(state, gap);
    expect(leastClearance(state)).toBeGreaterThanOrEqual(6.5);
    expect(net.segType.length).toBeGreaterThan(0);
  });

  it("builds the directional T and the loop on the right on a pair", () => {
    for (const options of [{ template: "directionalT" }, { loop: "right" }] as const) {
      const state = tee({ angle: 90, pair: { gap: 6 } });
      buildDraft(state, draft(state, options, X, Z + 3 + PAIR_WIDTH / 2));
      pairRoutes(state, 6);
    }
  });

  it("refuses a lone one-way highway and a pair turned the wrong way round, with the reason", () => {
    const lone = city();
    ok(lone, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highwayOneWay" }));
    beforeTheRule(() => ok(lone, command("BuildRoad", { from: { x: X, z: Z }, to: { x: X, z: Z + 1200 }, type: "highway" })));
    expect(draftInterchange(lone, X, Z)).toEqual({ ok: false, reason: "The through highway is one-way: a trumpet needs a two-way highway, or a pair of one-way highways at one level within 120 m of each other" });
    const swapped = tee({ angle: 90, pair: { gap: 6, swap: true } });
    const off = 3 + PAIR_WIDTH / 2;
    const result = draftInterchange(swapped, X, Z + off);
    expect(result.ok ? "" : result.reason).toMatch(/^The one-way highway the ending highway meets carries traffic the wrong way/);
  });
});

describe("the trumpet generator", () => {
  it("returns the same items on two runs and across a save and load, and changes nothing", () => {
    const state = tee({ angle: 75 });
    const before = hashState(state);
    const a = draft(state);
    expect(draft(state)).toEqual(a);
    expect(hashState(state)).toBe(before);
    expect(draft(deserialize(serialize(state)).state)).toEqual(a);
  });

  it("builds every plan it returns, over angles, levels, sides and offsets drawn by the state's generator", () => {
    const rng = city().rng;
    let built = 0;
    for (let k = 0; k < 12; k++) {
      const angle = 60 + nextInt(rng, 61);
      const level = nextInt(rng, 2) === 0 ? "ground" : "elevated1";
      const loop = nextInt(rng, 2) === 0 ? "left" : "right";
      const cross = nextInt(rng, 2) === 0 ? "over" : "under";
      const land = 150 + nextInt(rng, 301);
      // A slip ramp's leave, when given, has a range that depends on land: the draft says it. Half the runs leave it to the draft.
      const leave = nextInt(rng, 2) === 0 ? undefined : Math.round(land * (0.8 + nextInt(rng, 9) / 10));
      const state = tee({ angle, level, length: 1200 });
      const result = draftInterchange(state, X, Z, leave === undefined ? { loop, land, cross } : { loop, land, cross, leave });
      if (!result.ok && leave !== undefined && /can leave and join the through highway/.test(result.reason)) {
        continue;
      }
      if (!result.ok) expect.fail(`at ${angle} degrees, ${level}, loop ${loop}, ${cross}, land ${land}, leave ${leave}: ${result.reason}`);
      buildTrumpet(state, result, angle, level);
      built++;
    }
    expect(built).toBeGreaterThanOrEqual(9);
  });

  it("never returns a plan the sim refuses: beside water and on slopes it builds or says why", () => {
    let drafted = 0;
    for (const [seed, x, z] of sweepSpots()) {
      const state = credited(funded(createBareState(seed)));
      const roads = [
        { from: { x: x - 900, z }, to: { x: x + 900, z }, type: "highway" },
        { from: { x, z }, to: { x, z: z + 900 }, type: "highway" },
      ];
      if (!beforeTheRule(() => roads.every((payload) => run(state, command("BuildRoad", payload)).ok))) continue;
      const result = draftInterchange(state, x, z);
      if (result.ok) {
        buildDraft(state, result);
        drafted++;
      } else expect(result.reason).toMatch(/cannot be built|not straight|changes level/);
    }
    expect(drafted, "trumpets drafted and built").toBeGreaterThan(0);
  });
});
