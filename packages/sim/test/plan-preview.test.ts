// M5-02: checking and pricing a plan. `previewPlan` gives, for the city as
// it is now, what a plan or some of its items would cost and which items
// can still be built, priced by the functions the road commands charge
// with.

import { describe, expect, it } from "vitest";
import {
  BUILDINGS_BALANCE,
  upgradeCapReason,
  COST_SHARING,
  CONNECTION_BALANCE,
  ECONOMY,
  ITEM_BUILDING_GONE,
  ITEM_ROAD_GONE,
  ITEM_STRETCH_TAKEN,
  NONE,
  TIME_BALANCE,
  ZONING_BALANCE,
  buildingPeople,
  checkProgressionBalance,
  compensationFor,
  connectionEnd,
  costsReason,
  createState,
  gridClearsReason,
  hashState,
  isBuilding,
  jobsFilled,
  planItems,
  previewBuildRoad,
  previewBulldozeRoad,
  buildingsMatter,
  previewPlan,
  rehearsePlan,
  previewUpgradeRoad,
  roadTypeIndex,
  roadUpkeepPerYear,
  seeBuilding,
  segmentEnds,
  serialize,
  step,
  submit,
  type Command,
  type PlanItemInput,
  type PlanPreview,
  type SimState,
} from "../src/index";
import progression from "../balance/progression.json" with { type: "json" };
import { chunkAt } from "../src/zoning/cell-index";
import { cloneState } from "../src/state";
import { credited } from "./credited";
import { holdDemand } from "./demand-helper";
import { funded } from "./funds";

const SEED = 2026;
const CELL = ZONING_BALANCE.cellSize;
const DAY = TIME_BALANCE.ticksPerDay;

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

/** Submits, which must be accepted, and steps until it has applied. */
function ok(state: SimState, type: string, payload: unknown): void {
  const c = command(type, payload);
  expect(submit(state, c), type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

/** A paused, funded city with one street from (4200, 4450) to (4500, 4450). */
function paused(): SimState {
  const state = funded(createState(SEED));
  ok(state, "BuildRoad", { from: { x: 4200, z: 4450 }, to: { x: 4500, z: 4450 }, type: "street" });
  ok(state, "SetSpeed", { speed: 0 });
  return state;
}

/** The segment whose ends are exactly these. */
function segmentAt(state: SimState, ax: number, az: number, bx: number, bz: number): number {
  const net = state.roads;
  for (let seg = 0; seg < net.segFlags.length; seg++) {
    const [px, pz, qx, qz] = segmentEnds(net, seg);
    if (px === ax && pz === az && qx === bx && qz === bz && (net.segFlags[seg] ?? 0) !== 0) return seg;
  }
  throw new Error("no such segment");
}

const streetOf = (state: SimState) => segmentAt(state, 4200, 4450, 4500, 4450);

/** A new plan holding `items`. Returns its id. */
function plan(state: SimState, items: PlanItemInput[], name = "Plan"): number {
  const before = new Set(state.plans.planFlags.keys());
  ok(state, "CreatePlan", { name });
  let id = 0;
  while (before.has(id) && (state.plans.planFlags[id] ?? 0) !== 0) id++;
  if (items.length > 0) ok(state, "AddPlanItems", { plan: id, items });
  return id;
}

function preview(state: SimState, id: number, items?: number[]): PlanPreview {
  const p = previewPlan(state, id, items);
  if (!p.ok) throw new Error(p.reason);
  return p;
}

const avenue = (fx: number, fz: number, tx: number, tz: number, extra: Partial<PlanItemInput> = {}): PlanItemInput =>
  ({ kind: "road", from: { x: fx, z: fz }, to: { x: tx, z: tz }, type: "avenue", ...extra }) as PlanItemInput;

function upgradeOf(state: SimState, seg: number, type = "avenue", section?: [number, number]): PlanItemInput {
  const item: PlanItemInput = { kind: "upgrade", segment: seg, ends: segmentEnds(state.roads, seg), seen: "street", type };
  if (section) item.section = section;
  return item;
}

function removalOf(state: SimState, seg: number, section?: [number, number]): PlanItemInput {
  const item: PlanItemInput = { kind: "removeRoad", segment: seg, ends: segmentEnds(state.roads, seg), seen: "street" };
  if (section) item.section = section;
  return item;
}

// ---- A town, for the buildings in a plan's way ----

interface Street {
  x: number;
  z: number;
  dx: number;
  dz: number;
  seg: number;
}

/** A street `places` cells long from the stub end of seed 2026's first outside connection, which runs into dry ground. */
function street(state: SimState, places: number): Street {
  const r = state.roads;
  const edge = state.connections[0] ?? NONE;
  const inner = connectionEnd(r, edge);
  const dx = ((r.nodeX[inner] ?? 0) - (r.nodeX[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
  const dz = ((r.nodeZ[inner] ?? 0) - (r.nodeZ[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
  const x = r.nodeX[inner] ?? 0;
  const z = r.nodeZ[inner] ?? 0;
  const segsBefore = r.segA.length;
  ok(state, "BuildRoad", { from: { x, z }, to: { x: x + dx * CELL * places, z: z + dz * CELL * places }, type: "street" });
  return { x, z, dx, dz, seg: segsBefore };
}

function zone(state: SimState, s: Street, p0: number, width: number, depth: number, side: 1 | -1): void {
  const off = side * (5 + (CELL * depth) / 2);
  const nx = -s.dz * off;
  const nz = s.dx * off;
  const a = CELL * p0 + 2;
  const b = CELL * (p0 + width) - 2;
  const rects = [{ from: { x: s.x + s.dx * a + nx, z: s.z + s.dz * a + nz }, to: { x: s.x + s.dx * b + nx, z: s.z + s.dz * b + nz }, width: CELL * depth - 4 }];
  ok(state, "ZoneCells", { zone: "residential", density: 1, rects });
}

function grow(state: SimState, days: number): void {
  holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
    for (let i = 0; i < days * DAY; i++) step(state);
  });
}

/** A street with houses on both sides, grown 20 game days with demand held up. Built once; each test takes a copy. */
function grownTown(): { state: SimState; s: Street } {
  const state = credited(funded(createState(SEED)));
  const s = street(state, 30);
  zone(state, s, 0, 30, 6, 1);
  zone(state, s, 0, 30, 6, -1);
  grow(state, 20);
  state.speed = 0;
  return { state, s };
}

const town = grownTown();
const fresh = () => ({ state: cloneState(town.state), s: town.s });

/** A road square across the town's street at `place` cells along it, reaching `reach` metres each side. */
function across(s: Street, place: number, reach = 90): { from: { x: number; z: number }; to: { x: number; z: number } } {
  const at = CELL * place;
  return {
    from: { x: s.x + s.dx * at - s.dz * reach, z: s.z + s.dz * at + s.dx * reach },
    to: { x: s.x + s.dx * at + s.dz * reach, z: s.z + s.dz * at - s.dx * reach },
  };
}

describe("previewPlan", () => {
  it("prices a plan of one road as the road tool prices the road, and changes nothing", () => {
    const { state, s } = fresh();
    const { from, to } = across(s, 6.5);
    const id = plan(state, [{ kind: "road", from, to, type: "street" }]);
    const hash = hashState(state);
    const bytes = serialize(state);
    const p = preview(state, id);
    expect(hashState(state)).toBe(hash);
    expect(serialize(state)).toEqual(bytes);
    const road = previewBuildRoad(state, { from, to, type: "street" });
    if (!road.ok) throw new Error(road.reason);
    expect(road.clears.ids.length).toBeGreaterThan(0);
    expect(p.items).toEqual([{ id: 0, kind: "road", reason: null, cost: road.plan.cost, length: road.plan.length, buildings: road.clears.ids }]);
    expect(p.construction).toEqual({ lines: [{ kind: "road", type: roadTypeIndex("street"), level: 0, length: road.plan.length, cost: road.plan.cost }], total: road.plan.cost });
    expect(p.eminentDomain.compensation).toEqual(road.clears.compensation);
    expect(p.eminentDomain.buildings.map((b) => b.id)).toEqual(road.clears.ids);
    const people = (b: number) => buildingPeople(state, b);
    const filled = (b: number) => jobsFilled(state, b);
    for (const b of p.eminentDomain.buildings) expect(b.compensation).toBe(compensationFor(state, [b.id], people, filled).total);
    expect(p.grants).toEqual({ lines: [], total: 0 });
    expect(p.netCost).toBe(road.price);
    expect(p.netCost).toBe(p.construction.total + p.eminentDomain.compensation.total - p.grants.total);
    expect(p.refusal).toBe(road.refusal);
    expect(p.treasury).toBe(state.budget.treasury);
    expect(p.available).toBe(state.budget.treasury + ECONOMY.overdraft);
    expect(p.covered).toBe(true);
    expect(p.shortBy).toBe(0);
    expect(p.chunks).toContain(chunkAt(from.x, from.z));
    expect(p.chunks).toContain(chunkAt(to.x, to.z));
  });

  it("prices roads joined to each other as each would be built after the one before", () => {
    const state = paused();
    const id = plan(state, [avenue(4300, 4300, 4300, 4600), avenue(4300, 4600, 4500, 4600)]);
    const p = preview(state, id);
    expect(p.items.map((i) => i.reason)).toEqual([null, null]);
    // Built one after the other on a copy, as the plan rehearses them.
    const built = cloneState(state);
    built.speed = 1;
    const first = previewBuildRoad(built, { from: { x: 4300, z: 4300 }, to: { x: 4300, z: 4600 }, type: "avenue" });
    if (!first.ok) throw new Error(first.reason);
    ok(built, "BuildRoad", { from: { x: 4300, z: 4300 }, to: { x: 4300, z: 4600 }, type: "avenue" });
    const second = previewBuildRoad(built, { from: { x: 4300, z: 4600 }, to: { x: 4500, z: 4600 }, type: "avenue" });
    if (!second.ok) throw new Error(second.reason);
    // The second joins the first's end: one node there, not two.
    expect(second.plan.stops[0]?.node).not.toBe(NONE);
    expect(p.items.map((i) => i.cost)).toEqual([first.plan.cost, second.plan.cost]);
    expect(p.construction.total).toBe(first.plan.cost + second.plan.cost);
    expect(p.construction.lines).toEqual([{ kind: "road", type: roadTypeIndex("avenue"), level: 0, length: first.plan.length + second.plan.length, cost: first.plan.cost + second.plan.cost }]);
    // The yearly upkeep of the two avenues once built, and of the street's pieces where the first crosses it.
    ok(built, "BuildRoad", { from: { x: 4300, z: 4600 }, to: { x: 4500, z: 4600 }, type: "avenue" });
    expect(p.upkeepChange).toBe(roadUpkeepPerYear(built.roads) - roadUpkeepPerYear(state.roads));
    expect(p.upkeepChange).toBeGreaterThan(0);
  });

  it("lists the buildings an upgrade to another width takes, and their compensation, as the upgrade tool does (M5.6-05)", () => {
    const { state, s } = fresh();
    const seen = { segments: [s.seg], ends: [segmentEnds(state.roads, s.seg)], types: ["street"], sections: [[0.2, 0.6]] as [number, number][] };
    for (const [type, takes] of [
      ["avenue", true],
      ["oneWay", false],
    ] as const) {
      const id = plan(state, [upgradeOf(state, s.seg, type, [0.2, 0.6])], type);
      const tool = previewUpgradeRoad(state, { ...seen, type });
      if (!tool.ok) throw new Error(tool.reason);
      const p = preview(state, id);
      expect(tool.clears.ids.length > 0, type).toBe(takes);
      expect(p.items[0]?.buildings).toEqual(tool.clears.ids);
      expect(p.eminentDomain.buildings.map((b) => b.id)).toEqual(tool.clears.ids);
      expect(p.eminentDomain.compensation).toEqual(tool.clears.compensation);
      expect(p.netCost).toBe(tool.price);
    }
    // Built, the plan takes them on its tick, and its undo is refused as the upgrade's would be.
    const id = plan(state, [upgradeOf(state, s.seg, "avenue", [0.2, 0.6])], "Build it");
    const p = preview(state, id);
    const treasury = state.budget.treasury;
    ok(state, "BuildPlan", { plan: id });
    for (const b of p.eminentDomain.buildings) expect(isBuilding(state.buildings, b.id)).toBe(false);
    expect(treasury - state.budget.treasury).toBe(p.netCost);
    expect(submit(state, command("Undo", {})).ok).toBe(false);
  });

  it("flags an upgrade item that would take more buildings than one change may, as the upgrade tool refuses it (M5.6-05)", () => {
    const { state, s } = fresh();
    const tool = previewUpgradeRoad(state, { segments: [s.seg], ends: [segmentEnds(state.roads, s.seg)], types: ["street"], type: "avenue" });
    if (!tool.ok) throw new Error(tool.reason);
    const n = tool.clears.ids.length;
    expect(n).toBeGreaterThan(1);
    const was = BUILDINGS_BALANCE.bulldozeMaxBuildings;
    (BUILDINGS_BALANCE as { bulldozeMaxBuildings: number }).bulldozeMaxBuildings = n - 1;
    try {
      const id = plan(state, [upgradeOf(state, s.seg, "avenue")]);
      const p = preview(state, id);
      expect(p.items[0]).toMatchObject({ reason: upgradeCapReason(n), buildings: [] });
      expect(p.eminentDomain.buildings).toEqual([]);
      expect(submit(state, command("BuildPlan", { plan: id })).ok).toBe(false);
    } finally {
      (BUILDINGS_BALANCE as { bulldozeMaxBuildings: number }).bulldozeMaxBuildings = was;
    }
  });

  it("prices an upgrade and a removal as their own tools do", () => {
    const state = paused();
    const seg = streetOf(state);
    const up = plan(state, [upgradeOf(state, seg, "avenue", [0.25, 0.75])], "Upgrade");
    const down = plan(state, [removalOf(state, seg)], "Removal");
    const upgrade = previewUpgradeRoad(state, { segments: [seg], ends: [segmentEnds(state.roads, seg)], types: ["street"], type: "avenue", sections: [[0.25, 0.75]] });
    const removal = previewBulldozeRoad(state, { segments: [seg], ends: [segmentEnds(state.roads, seg)], types: ["street"] });
    if (!upgrade.ok || !removal.ok) throw new Error("refused");
    const u = preview(state, up);
    expect(u.items[0]).toMatchObject({ kind: "upgrade", reason: null, cost: upgrade.plan.cost, length: upgrade.plan.length });
    expect(u.construction.lines).toEqual([{ kind: "upgrade", type: roadTypeIndex("avenue"), level: 0, length: upgrade.plan.length, cost: upgrade.plan.cost }]);
    expect(u.netCost).toBe(upgrade.price);
    const r = preview(state, down);
    expect(r.items[0]).toMatchObject({ kind: "removeRoad", reason: null, cost: removal.plan.cost, length: removal.plan.length });
    expect(r.construction.lines).toEqual([{ kind: "removeRoad", type: roadTypeIndex("street"), level: 0, length: removal.plan.length, cost: removal.plan.cost }]);
    expect(r.netCost).toBe(removal.price);
    // A removed road costs nothing a year to keep any more.
    expect(r.upkeepChange).toBe(-roadUpkeepPerYear(state.roads));
  });

  it("prices two changes to stretches of one road, the second carried onto the piece the first left (#652)", () => {
    const state = paused();
    const seg = streetOf(state);
    const ends = segmentEnds(state.roads, seg);
    const id = plan(state, [upgradeOf(state, seg, "avenue", [0.2, 0.5]), removalOf(state, seg, [0.75, 1])]);
    const p = preview(state, id);
    expect(p.items.map((i) => [i.kind, i.reason])).toEqual([
      ["upgrade", null],
      ["removeRoad", null],
    ]);
    // Each as its own tool prices it on the road as the one before left it.
    const upgrade = previewUpgradeRoad(state, { segments: [seg], ends: [ends], types: ["street"], type: "avenue", sections: [[0.2, 0.5]] });
    if (!upgrade.ok) throw new Error(upgrade.reason);
    const after = cloneState(state);
    after.speed = 1;
    ok(after, "UpgradeRoad", { segments: [seg], ends: [ends], types: ["street"], type: "avenue", sections: [[0.2, 0.5]] });
    // The street from 4200 is cut at 4260 and 4350: the last piece runs 4350 to 4500, and 0.75 of the whole is 0.5 of it.
    const last = segmentAt(after, 4350, 4450, 4500, 4450);
    const removal = previewBulldozeRoad(after, { segments: [last], ends: [segmentEnds(after.roads, last)], types: ["street"], sections: [[0.5, 1]] });
    if (!removal.ok) throw new Error(removal.reason);
    expect(p.items[0]?.cost).toBe(upgrade.plan.cost);
    expect(p.items[1]).toMatchObject({ cost: removal.plan.cost, length: removal.plan.length });
    expect(removal.plan.length).toBeCloseTo(75, 6);
    expect(p.construction.lines.map((l) => l.kind)).toEqual(["upgrade", "removeRoad"]);
  });

  it("carries a stretch that meets the one before at a mark the grid snapped (#652)", () => {
    const state = paused();
    const seg = streetOf(state);
    // 0.49999 of the 300 m street is 3 mm short of 4350, where the first item's cut snaps to.
    const id = plan(state, [upgradeOf(state, seg, "avenue", [0.2, 0.49999]), removalOf(state, seg, [0.49999, 1])]);
    const p = preview(state, id);
    expect(p.items.map((i) => i.reason)).toEqual([null, null]);
    expect(p.items[1]?.length).toBeCloseTo(150, 6);
  });

  it("flags a second change to a road that overlaps a stretch the first already changes (#652)", () => {
    const state = paused();
    const seg = streetOf(state);
    const id = plan(state, [upgradeOf(state, seg, "avenue", [0.2, 0.5]), removalOf(state, seg, [0.4, 1]), removalOf(state, seg, [0, 0.2])]);
    const p = preview(state, id);
    expect(p.items.map((i) => [i.kind, i.reason])).toEqual([
      ["upgrade", null],
      ["removeRoad", ITEM_STRETCH_TAKEN],
      ["removeRoad", null],
    ]);
  });

  it("rehearses an upgrade before a road that cuts the same stretch, and prices both", () => {
    const state = paused();
    const seg = streetOf(state);
    // Drawn first, so a lower id: still rehearsed after the upgrade.
    const id = plan(state, [avenue(4350, 4300, 4350, 4600), upgradeOf(state, seg)]);
    const p = preview(state, id);
    expect(p.items.map((i) => [i.kind, i.reason])).toEqual([
      ["road", null],
      ["upgrade", null],
    ]);
    const upgrade = previewUpgradeRoad(state, { segments: [seg], ends: [segmentEnds(state.roads, seg)], types: ["street"], type: "avenue" });
    if (!upgrade.ok) throw new Error(upgrade.reason);
    const after = cloneState(state);
    after.speed = 1;
    ok(after, "UpgradeRoad", { segments: [seg], ends: [segmentEnds(state.roads, seg)], types: ["street"], type: "avenue" });
    const road = previewBuildRoad(after, { from: { x: 4350, z: 4300 }, to: { x: 4350, z: 4600 }, type: "avenue" });
    if (!road.ok) throw new Error(road.reason);
    // It crosses the avenue the upgrade made: a junction on the way.
    expect(road.plan.stops.length).toBe(3);
    expect(p.items[1]?.cost).toBe(upgrade.plan.cost);
    expect(p.items[0]?.cost).toBe(road.plan.cost);
    expect(p.construction.total).toBe(upgrade.plan.cost + road.plan.cost);
  });

  it("finds the eminent domain line risen by the compensation of a building that grew in the plan's path", () => {
    const state = credited(funded(createState(SEED)));
    const s = street(state, 30);
    zone(state, s, 0, 30, 6, 1);
    const { from, to } = across(s, 12.5);
    const id = plan(state, [{ kind: "road", from, to, type: "street" }]);
    const before = preview(state, id);
    expect(before.eminentDomain.buildings).toEqual([]);
    expect(before.eminentDomain.compensation.total).toBe(0);
    grow(state, 20);
    state.speed = 0;
    const after = preview(state, id);
    expect(after.items[0]?.reason).toBeNull();
    expect(after.eminentDomain.buildings.length).toBeGreaterThan(0);
    const people = (b: number) => buildingPeople(state, b);
    const filled = (b: number) => jobsFilled(state, b);
    const grown = compensationFor(state, after.eminentDomain.buildings.map((b) => b.id), people, filled);
    expect(grown.total).toBeGreaterThan(0);
    expect(after.eminentDomain.compensation.total - before.eminentDomain.compensation.total).toBe(grown.total);
    expect(after.netCost - before.netCost).toBe(grown.total);
    expect(after.items[0]?.buildings).toEqual(after.eminentDomain.buildings.map((b) => b.id));
  });

  it("flags an upgrade whose road was bulldozed, which drops out of the totals", () => {
    const state = paused();
    const seg = streetOf(state);
    const id = plan(state, [upgradeOf(state, seg), avenue(4300, 4300, 4300, 4200)]);
    const road = preview(state, id).items[1];
    state.speed = 1;
    ok(state, "BulldozeRoad", { segments: [seg], ends: [segmentEnds(state.roads, seg)], types: ["street"] });
    const p = preview(state, id);
    expect(p.items[0]).toEqual({ id: 0, kind: "upgrade", reason: ITEM_ROAD_GONE, cost: 0, length: 0, buildings: [] });
    expect(p.items[1]).toEqual(road);
    expect(p.construction.lines.map((l) => l.kind)).toEqual(["road"]);
    expect(p.construction.total).toBe(road?.cost);
  });

  it("flags an upgrade whose road changed since it was planned", () => {
    const state = paused();
    const seg = streetOf(state);
    const id = plan(state, [upgradeOf(state, seg)]);
    state.speed = 1;
    ok(state, "BuildRoad", { from: { x: 4400, z: 4300 }, to: { x: 4400, z: 4600 }, type: "street" });
    expect(preview(state, id).items[0]?.reason).toBe(ITEM_ROAD_GONE);
  });

  it("reports a plan short of money as a whole, with no item flagged for it", () => {
    const state = paused();
    const id = plan(state, [avenue(4300, 4300, 4300, 4200), avenue(4400, 4300, 4400, 4200)]);
    const full = preview(state, id);
    // Enough for one avenue, not both.
    state.budget.treasury = (full.items[0]?.cost ?? 0) - ECONOMY.overdraft + 1;
    const p = preview(state, id);
    expect(p.items.map((i) => i.reason)).toEqual([null, null]);
    expect(p.netCost).toBe(full.netCost);
    expect(p.covered).toBe(false);
    expect(p.shortBy).toBe(p.netCost - p.available);
    expect(p.shortBy).toBeGreaterThan(0);
    expect(p.refusal).toBe(costsReason(p.netCost, p.available));
    // The first alone is covered.
    expect(preview(state, id, [planItems(state.plans, id)[0] ?? 0]).covered).toBe(true);
  });

  it("prices only the items asked for, and refuses items of another plan", () => {
    const state = paused();
    const id = plan(state, [avenue(4300, 4300, 4300, 4200), avenue(4400, 4300, 4400, 4200)]);
    const other = plan(state, [avenue(4250, 4300, 4250, 4200)], "Other");
    const both = preview(state, id);
    const one = preview(state, id, [1]);
    expect(one.items).toEqual([both.items[1]]);
    expect(one.construction.total).toBe(both.items[1]?.cost);
    expect(previewPlan(state, id, [planItems(state.plans, other)[0] ?? 0])).toEqual({ ok: false, reason: "Item 2 is not in plan 0" });
    expect(previewPlan(state, id, [1, 1])).toEqual({ ok: false, reason: "Item 1 is named twice" });
    expect(previewPlan(state, 7)).toEqual({ ok: false, reason: "There is no plan 7" });
  });

  it("flags a road the sim would refuse now, with the sim's reason", () => {
    const state = paused();
    // Along the street it would lie on.
    // And a ramp too short for the climb to elevated level 2 (issue #471).
    const id = plan(state, [avenue(4250, 4450, 4450, 4450), avenue(4300, 4300, 4300, 4200, { levels: ["ground", "elevated2"] } as Partial<PlanItemInput>)]);
    const p = preview(state, id);
    const along = previewBuildRoad(state, { from: { x: 4250, z: 4450 }, to: { x: 4450, z: 4450 }, type: "avenue" });
    expect(along.ok).toBe(false);
    expect(p.items[0]?.reason).toBe(along.ok ? null : along.reason);
    const ramp = previewBuildRoad(state, { from: { x: 4300, z: 4300 }, to: { x: 4300, z: 4200 }, type: "avenue", toLevel: "elevated2" });
    expect(ramp.ok).toBe(false);
    expect(p.items[1]?.reason).toBe(ramp.ok ? null : ramp.reason);
    expect(p.items[1]?.reason).toMatch(/^Too short for its ramp: an avenue needs at least 116 m/);
    expect(p.construction.total).toBe(0);
    expect(p.netCost).toBe(0);
  });

  it("prices a building removal at its compensation, and flags it once the building is gone", () => {
    const { state } = fresh();
    let house = -1;
    for (let b = 0; b < state.buildings.flags.length && house < 0; b++) if (isBuilding(state.buildings, b) && buildingPeople(state, b) > 0) house = b;
    const seen = seeBuilding(state.buildings, house);
    if (!seen) throw new Error("no house");
    const id = plan(state, [{ kind: "removeBuilding", ...seen, ends: segmentEnds(state.roads, seen.segment) }]);
    const p = preview(state, id);
    const alone = compensationFor(state, [house], (b) => buildingPeople(state, b), (b) => jobsFilled(state, b));
    expect(p.items[0]).toEqual({ id: 0, kind: "removeBuilding", reason: null, cost: 0, length: 0, buildings: [house] });
    expect(p.eminentDomain.compensation).toEqual(alone);
    expect(p.netCost).toBe(alone.total);
    state.speed = 1;
    ok(state, "BulldozeBuilding", { buildings: [seen] });
    const gone = preview(state, id);
    expect(gone.items[0]?.reason).toBe(ITEM_BUILDING_GONE);
    expect(gone.netCost).toBe(0);
  });

  it("flags a grid street over a building, which a grid never demolishes, and prices a drawn road over one", () => {
    const { state, s } = fresh();
    const { from, to } = across(s, 6.5);
    const id = plan(state, [
      { kind: "road", from, to, type: "street", grid: true },
      { kind: "road", ...across(s, 18.5), type: "street" },
    ]);
    const p = preview(state, id);
    const road = previewBuildRoad(state, { from, to, type: "street" });
    if (!road.ok) throw new Error(road.reason);
    expect(p.items[0]?.reason).toBe(gridClearsReason(road.clears.ids.length));
    expect(p.items[0]?.cost).toBe(0);
    expect(p.items[1]?.reason).toBeNull();
    expect(p.items[1]?.buildings.length).toBeGreaterThan(0);
    expect(p.eminentDomain.buildings.map((b) => b.id)).toEqual(p.items[1]?.buildings);
    expect(p.construction.total).toBe(p.items[1]?.cost);
  });

  it("does not flag a grid street for the buildings a road of the same plan takes where the street crosses it", () => {
    const { state, s } = fresh();
    const road = across(s, 6.5);
    // Square to that road and clear of the lots, 75 m off the town's street, crossing the road on open ground.
    const off = 75;
    const at = (place: number) => ({ x: s.x + s.dx * CELL * place - s.dz * off, z: s.z + s.dz * CELL * place + s.dx * off });
    const id = plan(state, [
      { kind: "road", ...road, type: "street" },
      { kind: "road", from: at(2), to: at(11), type: "street", grid: true },
    ]);
    const p = preview(state, id);
    expect(p.items[0]?.buildings.length).toBeGreaterThan(0);
    expect(p.items.map((i) => i.reason)).toEqual([null, null]);
  });

  it("leaves a running city exactly as it would be without any rehearsal", () => {
    const { state: a, s } = fresh();
    const id = plan(a, [{ kind: "road", ...across(s, 6.5), type: "avenue" }, upgradeOf(a, s.seg, "avenue", [0.5, 0.75])]);
    a.speed = 1;
    const b = cloneState(a);
    for (let i = 0; i < 3 * DAY; i++) {
      if (i % 7 === 0) expect(rehearsePlan(a, id).ok).toBe(true);
      step(a);
      step(b);
    }
    expect(hashState(a)).toBe(hashState(b));
  });

  it("says which buildings that came or went could change a rehearsal", () => {
    const { state, s } = fresh();
    const id = plan(state, [{ kind: "road", ...across(s, 6.5), type: "street" }]);
    const r = rehearsePlan(state, id);
    if (!r.ok) throw new Error(r.reason);
    expect(r.boxes).toHaveLength(4);
    expect(buildingsMatter(state, r, [])).toBe(false);
    expect(buildingsMatter(state, r, [r.buildings[0] ?? -1])).toBe(true);
    // A house at the far end of the street, 200 m along it, is out of reach.
    let far = -1;
    const lot = (b: number) => state.buildings.firstPlace[b] ?? 0;
    for (let b = 0; b < state.buildings.flags.length; b++) if (isBuilding(state.buildings, b) && state.buildings.firstSeg[b] === s.seg && lot(b) > 25) far = b;
    expect(far).toBeGreaterThanOrEqual(0);
    expect(buildingsMatter(state, r, [far])).toBe(false);
  });

  it("is empty for a plan with no items", () => {
    const state = paused();
    const p = preview(state, plan(state, []));
    expect(p).toMatchObject({ items: [], construction: { lines: [], total: 0 }, netCost: 0, upkeepChange: 0, covered: true, chunks: [], boxes: [] });
  });
});

describe("cost-sharing programs", () => {
  it("are none in M5's balance, as the milestone grants stand for higher governments' help with highways (#470), and a listed one must name road types, a share and an unlock", () => {
    expect((progression as Record<string, unknown>)["costSharing"]).toBeUndefined();
    expect(COST_SHARING).toEqual([]);
    expect(checkProgressionBalance(progression)).toEqual([]);
    const good = { id: "freeway", name: "Freeway program", roadTypes: ["avenue"], share: 0.5, unlock: "largerLoans", source: "Placeholder" };
    expect(checkProgressionBalance({ ...progression, costSharing: [good] })).toEqual([]);
    expect(checkProgressionBalance({ ...progression, costSharing: [{ ...good, roadTypes: ["runway"], share: 2, unlock: "moon" }] })).toEqual([
      'costSharing[0].roadTypes names "runway", which is not a road type in roads.json',
      "costSharing[0].share must be a share from 0 to 1",
      'costSharing[0].unlock names "moon", which is not one of density2, density3, cityHall, largerLoans, highways',
    ]);
  });
});
