// M5-03: building a plan and reserving its corridor. `BuildPlan` builds a
// whole plan or some of its items as one command, charged once by the
// figures `previewPlan` gives, and one undo takes it back unless it took
// buildings. `SetPlanReserved` keeps new buildings off the ground a plan's
// roads would take.

import { describe, expect, it } from "vitest";
import {
  CONNECTION_BALANCE,
  ECONOMY,
  LINE,
  NONE,
  PLAN_RESERVED,
  TIME_BALANCE,
  ZONING_BALANCE,
  connectionEnd,
  costsReason,
  createState,
  deserialize,
  hashState,
  isPlan,
  planItems,
  planName,
  planPlayer,
  previewBuildRoad,
  previewPlan,
  readItem,
  replayFrom,
  roadTypeIndex,
  reservedCells,
  reservedSlots,
  segmentEnds,
  serialize,
  step,
  submit,
  type Command,
  type PlanItemInput,
  type PlanPreview,
  type SimState,
} from "../src/index";
import { planUndo, tookReason } from "../src/undo";
import { readPlan } from "../src/plans/plans";
import { segmentBuildings } from "../src/buildings/where";
import { ITEM_ROAD_GONE } from "../src/plans/preview";
import { buildingCount, isBuilding } from "../src/buildings/buildings";
import { CELL_KEY_STRIDE } from "../src/zoning/cell-changes";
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
function ok(state: SimState, type: string, payload: unknown, playerId = "p1"): void {
  const c = command(type, payload, playerId);
  expect(submit(state, c), type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

/** Submits, which must be refused with `reason`, and checks nothing changed. */
function refused(state: SimState, type: string, payload: unknown, reason: string | RegExp, playerId = "p1"): void {
  const hash = hashState(state);
  const result = submit(state, command(type, payload, playerId));
  expect(result.ok, type).toBe(false);
  if (!result.ok) expect(result.reason).toMatch(reason);
  expect(hashState(state)).toBe(hash);
}

/** A funded city with one street from (4200, 4450) to (4500, 4450), the game running. */
function city(): SimState {
  const state = funded(createState(SEED));
  ok(state, "BuildRoad", { from: { x: 4200, z: 4450 }, to: { x: 4500, z: 4450 }, type: "street" });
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
function plan(state: SimState, items: PlanItemInput[], name = "Plan", playerId = "p1"): number {
  ok(state, "CreatePlan", { name }, playerId);
  let id = state.plans.planFlags.length - 1;
  for (let i = 0; i < state.plans.planFlags.length; i++) {
    if (isPlan(state.plans, i) && planName(state.plans, i) === name) id = i;
  }
  if (items.length > 0) ok(state, "AddPlanItems", { plan: id, items }, playerId);
  return id;
}

function preview(state: SimState, id: number, items?: number[]): PlanPreview {
  const p = previewPlan(state, id, items);
  if (!p.ok) throw new Error(p.reason);
  return p;
}

const avenue = (fx: number, fz: number, tx: number, tz: number): PlanItemInput => ({ kind: "road", from: { x: fx, z: fz }, to: { x: tx, z: tz }, type: "avenue" });

const month = (state: SimState, line: keyof typeof LINE) => state.budget.month[LINE[line]] ?? 0;

/** Every live segment as its ends and type, sorted, for comparing networks. */
function roads(state: SimState): string[] {
  const net = state.roads;
  const out: string[] = [];
  for (let seg = 0; seg < net.segFlags.length; seg++) if ((net.segFlags[seg] ?? 0) !== 0) out.push(`${segmentEnds(net, seg).join(",")}:${net.segType[seg]}`);
  return out.sort();
}

describe("BuildPlan", () => {
  it("builds a whole plan in one command, moving the treasury by exactly previewPlan's net cost, in one log entry", () => {
    const state = city();
    const seg = streetOf(state);
    const id = plan(state, [
      avenue(4300, 4300, 4300, 4200),
      avenue(4300, 4200, 4450, 4200),
      { kind: "removeRoad", segment: seg, ends: segmentEnds(state.roads, seg), seen: "street", section: [0.5, 1] },
    ]);
    const p = preview(state, id);
    expect(p.items.map((i) => i.reason)).toEqual([null, null, null]);
    const treasury = state.budget.treasury;
    const entries = state.log.length;
    const construction = month(state, "construction");
    const demolition = month(state, "demolition");
    ok(state, "BuildPlan", { plan: id });
    expect(state.budget.treasury).toBe(treasury - p.netCost);
    expect(state.log.length).toBe(entries + 1);
    expect(state.log.at(-1)?.type).toBe("BuildPlan");
    // One charge on each line, from the preview's own lines.
    const roadsCost = p.construction.lines.filter((l) => l.kind !== "removeRoad").reduce((n, l) => n + l.cost, 0);
    const removals = p.construction.lines.filter((l) => l.kind === "removeRoad").reduce((n, l) => n + l.cost, 0);
    expect(month(state, "construction") - construction).toBe(roadsCost);
    expect(month(state, "demolition") - demolition).toBe(removals);
    // The plan goes with its last items, and its roads are built.
    expect(isPlan(state.plans, id)).toBe(false);
    expect(segmentAt(state, 4300, 4300, 4300, 4200)).toBeGreaterThanOrEqual(0);
    expect(() => segmentAt(state, 4200, 4450, 4500, 4450)).toThrow();
    expect(state.undo.at(-1)?.type).toBe("BuildPlan");
  });

  it("builds two items of five, charging those two items' preview and leaving three in the plan", () => {
    const state = city();
    const id = plan(state, [0, 1, 2, 3, 4].map((k) => avenue(4250 + k * 50, 4300, 4250 + k * 50, 4200)));
    const items = planItems(state.plans, id);
    const chosen = [items[1] ?? 0, items[3] ?? 0];
    const p = preview(state, id, chosen);
    const rest = items.filter((i) => !chosen.includes(i));
    const restRows = rest.map((i) => readItem(state.plans, i));
    const treasury = state.budget.treasury;
    ok(state, "BuildPlan", { plan: id, items: chosen });
    expect(state.budget.treasury).toBe(treasury - p.netCost);
    expect(planItems(state.plans, id)).toEqual(rest);
    expect(rest.map((i) => readItem(state.plans, i))).toEqual(restRows);
  });

  it("leaves the rest of a plan built in part joined to the roads it built, priced as a road there would be", () => {
    const state = city();
    const id = plan(state, [avenue(4300, 4300, 4300, 4600), avenue(4300, 4600, 4500, 4600)]);
    const [first, second] = planItems(state.plans, id);
    ok(state, "BuildPlan", { plan: id, items: [first] });
    const p = preview(state, id);
    expect(p.items.map((i) => [i.id, i.reason])).toEqual([[second, null]]);
    const road = previewBuildRoad(state, { from: { x: 4300, z: 4600 }, to: { x: 4500, z: 4600 }, type: "avenue" });
    if (!road.ok) throw new Error(road.reason);
    // It starts on the node the built avenue ends at, not beside it.
    expect(road.plan.stops[0]?.node).not.toBe(NONE);
    expect(p.netCost).toBe(road.price);
    ok(state, "BuildPlan", { plan: id });
    expect(segmentAt(state, 4300, 4600, 4500, 4600)).toBeGreaterThanOrEqual(0);
  });

  it("is refused whole when one item is flagged, and when the treasury cannot pay", () => {
    const state = city();
    const seg = streetOf(state);
    const id = plan(state, [avenue(4300, 4300, 4300, 4200), { kind: "upgrade", segment: seg, ends: segmentEnds(state.roads, seg), seen: "street", type: "avenue" }]);
    const [road, upgrade] = planItems(state.plans, id);
    const p = preview(state, id, [road ?? 0]);
    // Enough for the road alone, and not a dollar more.
    state.budget.treasury = p.netCost - ECONOMY.overdraft - 1;
    refused(state, "BuildPlan", { plan: id, items: [road] }, costsReason(p.netCost, p.netCost - 1));
    state.budget.treasury += 1;
    // The street the upgrade names is cut by a new road: the upgrade is flagged, and the whole build refused.
    ok(state, "BuildRoad", { from: { x: 4400, z: 4500 }, to: { x: 4400, z: 4400 }, type: "street" });
    state.budget.treasury = 10 ** 12;
    expect(preview(state, id).items.map((i) => i.reason)).toEqual([null, ITEM_ROAD_GONE]);
    refused(state, "BuildPlan", { plan: id }, `Item ${upgrade} cannot be built: ${ITEM_ROAD_GONE}`);
    // The road alone still builds.
    ok(state, "BuildPlan", { plan: id, items: [road] });
  });

  it("refuses a plan or items that are not there, and a plan with nothing in it", () => {
    const state = city();
    const id = plan(state, [avenue(4300, 4300, 4300, 4200)]);
    const empty = plan(state, [], "Empty");
    refused(state, "BuildPlan", { plan: 9 }, "There is no plan 9");
    refused(state, "BuildPlan", { plan: empty }, `Plan ${empty} has nothing to build`);
    refused(state, "BuildPlan", { plan: id, items: [5] }, `Item 5 is not in plan ${id}`);
    refused(state, "BuildPlan", { plan: id, items: [] }, /one or more item ids/);
    refused(state, "BuildPlan", { plan: id, items: [0, 0] }, "Item 0 is named twice");
  });

  it("is undone whole: the roads go, the treasury is refunded on each line, and the items are back as they were", () => {
    const state = city();
    const seg = streetOf(state);
    const id = plan(state, [avenue(4300, 4300, 4300, 4200), { kind: "removeRoad", segment: seg, ends: segmentEnds(state.roads, seg), seen: "street", section: [0.6, 1] }]);
    const items = planItems(state.plans, id);
    const rows = items.map((i) => readItem(state.plans, i));
    const network = roads(state);
    const treasury = state.budget.treasury;
    const lines = [month(state, "construction"), month(state, "demolition")];
    const row = readPlan(state.plans, id);
    ok(state, "BuildPlan", { plan: id });
    expect(roads(state)).not.toEqual(network);
    expect(isPlan(state.plans, id)).toBe(false);
    ok(state, "Undo", {});
    expect(roads(state)).toEqual(network);
    // The plan the build emptied is made again, at its id, as it was.
    expect(readPlan(state.plans, id)).toEqual(row);
    expect(state.budget.treasury).toBe(treasury);
    expect([month(state, "construction"), month(state, "demolition")]).toEqual(lines);
    expect(planItems(state.plans, id)).toEqual(items);
    expect(items.map((i) => readItem(state.plans, i))).toEqual(rows);
  });

  it("builds and undoes two changes to stretches of one road, as the preview priced them (#652)", () => {
    const state = city();
    const seg = streetOf(state);
    const ends = segmentEnds(state.roads, seg);
    const id = plan(state, [
      { kind: "upgrade", segment: seg, ends, seen: "street", type: "avenue", section: [0.2, 0.5] },
      { kind: "removeRoad", segment: seg, ends, seen: "street", section: [0.75, 1] },
    ]);
    const p = preview(state, id);
    expect(p.items.map((i) => i.reason)).toEqual([null, null]);
    const network = roads(state);
    const treasury = state.budget.treasury;
    ok(state, "BuildPlan", { plan: id });
    expect(state.budget.treasury).toBe(treasury - p.netCost);
    const street = roadTypeIndex("street");
    const av = roadTypeIndex("avenue");
    // Cut at 4260, 4350 and 4425: the middle stretch an avenue, the last quarter gone.
    expect(roads(state).filter((r) => /^\d+,4450,\d+,4450:/.test(r))).toEqual([`4200,4450,4260,4450:${street}`, `4260,4450,4350,4450:${av}`, `4350,4450,4425,4450:${street}`].sort());
    ok(state, "Undo", {});
    expect(roads(state)).toEqual(network);
    expect(state.budget.treasury).toBe(treasury);
  });

  it("makes the plan again with its old name and drawer when it was deleted before the undo", () => {
    const state = city();
    const id = plan(state, [avenue(4300, 4300, 4300, 4200), avenue(4400, 4300, 4400, 4200)], "Bypass");
    ok(state, "SetPlanReserved", { plan: id, reserved: true });
    const items = planItems(state.plans, id);
    const rows = items.map((i) => readItem(state.plans, i));
    ok(state, "BuildPlan", { plan: id, items: [items[0]] });
    // Another player deletes what is left, and draws a plan of their own in its place.
    ok(state, "DeletePlan", { plan: id }, "p2");
    const other = plan(state, [avenue(4600, 4300, 4600, 4200)], "Other", "p2");
    expect(other).toBe(id);
    ok(state, "Undo", {});
    const back = [...Array(state.plans.planFlags.length).keys()].filter((i) => isPlan(state.plans, i) && planName(state.plans, i) === "Bypass");
    expect(back).toHaveLength(1);
    const made = back[0] ?? -1;
    expect(made).not.toBe(other);
    expect(planPlayer(state.plans, made)).toBe("p1");
    expect((state.plans.planFlags[made] ?? 0) & PLAN_RESERVED).toBe(PLAN_RESERVED);
    const put = planItems(state.plans, made);
    expect(put).toHaveLength(1);
    expect(readItem(state.plans, put[0] ?? 0).slice(1)).toEqual((rows[0] ?? []).slice(1));
    expect(() => segmentAt(state, 4300, 4300, 4300, 4200)).toThrow();
    // The other player's plan is as they drew it.
    expect(planName(state.plans, other)).toBe("Other");
    expect(planItems(state.plans, other)).toHaveLength(1);
  });

  it("keeps its undo record through a save, and the undo still applies after a load", () => {
    const state = city();
    const id = plan(state, [avenue(4300, 4300, 4300, 4200)]);
    ok(state, "BuildPlan", { plan: id });
    const loaded = deserialize(serialize(state)).state;
    expect(hashState(loaded)).toBe(hashState(state));
    expect(loaded.undo.at(-1)?.built?.items).toEqual(state.undo.at(-1)?.built?.items);
    ok(loaded, "Undo", {});
    expect(planItems(loaded.plans, id)).toHaveLength(1);
  });
});

// ---- A town, for buildings ----

interface Street {
  x: number;
  z: number;
  dx: number;
  dz: number;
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
  ok(state, "BuildRoad", { from: { x, z }, to: { x: x + dx * CELL * places, z: z + dz * CELL * places }, type: "street" });
  return { x, z, dx, dz };
}

function zone(state: SimState, s: Street, p0: number, width: number, depth: number, side: 1 | -1, kind = "residential"): void {
  const off = side * (5 + (CELL * depth) / 2);
  const nx = -s.dz * off;
  const nz = s.dx * off;
  const a = CELL * p0 + 2;
  const b = CELL * (p0 + width) - 2;
  const rects = [{ from: { x: s.x + s.dx * a + nx, z: s.z + s.dz * a + nz }, to: { x: s.x + s.dx * b + nx, z: s.z + s.dz * b + nz }, width: CELL * depth - 4 }];
  ok(state, "ZoneCells", { zone: kind, density: 1, rects });
}

function grow(state: SimState, days: number): void {
  holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
    for (let i = 0; i < days * DAY; i++) step(state);
  });
}

/** A road square across the street at `place` cells along it, reaching `reach` metres each side. */
function across(s: Street, place: number, reach = 90): { from: { x: number; z: number }; to: { x: number; z: number } } {
  const at = CELL * place;
  return {
    from: { x: s.x + s.dx * at - s.dz * reach, z: s.z + s.dz * at + s.dx * reach },
    to: { x: s.x + s.dx * at + s.dz * reach, z: s.z + s.dz * at - s.dx * reach },
  };
}

/** A zoned street 30 cells long, both sides six deep, with nothing grown yet. */
function zonedStreet(): { state: SimState; s: Street } {
  const state = credited(funded(createState(SEED)));
  const s = street(state, 30);
  zone(state, s, 0, 30, 6, 1);
  zone(state, s, 0, 30, 6, -1);
  return { state, s };
}

/** How many cells of segment `seg` have a building on them. */
function buildingsOnSegment(state: SimState, seg: number): number {
  return Array.from(segmentBuildings(state)[seg] ?? []).filter((b) => b >= 0).length;
}

/** The buildings standing on the cells `keys` name, as `segment * CELL_KEY_STRIDE + place in its run`. */
function buildingsOn(state: SimState, keys: readonly number[]): number[] {
  const on = segmentBuildings(state);
  const out = new Set<number>();
  for (const key of keys) {
    const seg = Math.floor(key / CELL_KEY_STRIDE);
    const id = on[seg]?.[key - seg * CELL_KEY_STRIDE] ?? -1;
    if (id >= 0) out.add(id);
  }
  return [...out];
}

describe("a build that took buildings", () => {
  it("cannot be undone, and says so", () => {
    const { state, s } = zonedStreet();
    grow(state, 20);
    const { from, to } = across(s, 12.5);
    const id = plan(state, [{ kind: "road", from, to, type: "street" }]);
    const p = preview(state, id);
    const taken = p.eminentDomain.buildings.map((b) => b.id);
    expect(taken.length).toBeGreaterThan(0);
    ok(state, "BuildPlan", { plan: id });
    for (const b of taken) expect(isBuilding(state.buildings, b)).toBe(false);
    expect(state.undo.at(-1)?.took).toBe(taken.length);
    expect(planUndo(state, "p1")).toEqual({ ok: false, reason: tookReason(taken.length) });
    // Sent anyway, it waits for the cells and is then dropped with that reason.
    const network = roads(state);
    submit(state, command("Undo", {}));
    for (let i = 0; i < 5; i++) step(state);
    expect(state.log.at(-1)?.type).toBe("BuildPlan");
    expect(roads(state)).toEqual(network);
  });
});

describe("a build that takes buildings", () => {
  /** A zoned street grown 20 days, and a plan removing the second half of it, whose houses go with it. */
  function removal(): { state: SimState; id: number } {
    const { state } = zonedStreet();
    grow(state, 20);
    const net = state.roads;
    let seg = -1;
    for (let s = 0; s < net.segFlags.length; s++) if ((net.segFlags[s] ?? 0) !== 0 && net.segType[s] === 0 && buildingsOnSegment(state, s) > 0) seg = s;
    const id = plan(state, [{ kind: "removeRoad", segment: seg, ends: segmentEnds(net, seg), seen: "street", section: [0.5, 1] }]);
    return { state, id };
  }

  it("charges the compensation previewPlan shows, and the treasury moves by its net cost", () => {
    const { state, id } = removal();
    const p = preview(state, id);
    expect(p.eminentDomain.buildings.length).toBeGreaterThan(0);
    state.speed = 0;
    const treasury = state.budget.treasury;
    const compensation = month(state, "compensation");
    ok(state, "BuildPlan", { plan: id });
    expect(month(state, "compensation") - compensation).toBe(p.eminentDomain.compensation.total);
    expect(state.budget.treasury).toBe(treasury - p.netCost);
  });

  it("changes nothing when it is refused on the tick it would apply", () => {
    const { state, id } = removal();
    state.speed = 0;
    expect(submit(state, command("BuildPlan", { plan: id }))).toEqual({ ok: true });
    // The money goes between the check and the step.
    state.budget.treasury = -ECONOMY.overdraft;
    const before = cloneState(state);
    before.pending = [];
    step(state);
    expect(state.log.at(-1)?.type).not.toBe("BuildPlan");
    for (let i = 0; i < 5; i++) {
      step(state);
      step(before);
    }
    expect(hashState(state)).toBe(hashState(before));
  });
});

describe("SetPlanReserved", () => {
  it("turns a plan's reservation on and off, is off on a new plan, and is undone like any plan command", () => {
    const state = city();
    const id = plan(state, [avenue(4300, 4300, 4300, 4200)]);
    expect((state.plans.planFlags[id] ?? 0) & PLAN_RESERVED).toBe(0);
    refused(state, "SetPlanReserved", { plan: id, reserved: false }, "is not reserved");
    refused(state, "SetPlanReserved", { plan: id, reserved: "yes" }, "true or false");
    ok(state, "SetPlanReserved", { plan: id, reserved: true });
    expect((state.plans.planFlags[id] ?? 0) & PLAN_RESERVED).toBe(PLAN_RESERVED);
    refused(state, "SetPlanReserved", { plan: id, reserved: true }, "reserved already");
    ok(state, "Undo", {});
    expect((state.plans.planFlags[id] ?? 0) & PLAN_RESERVED).toBe(0);
  });
});

describe("a reserved corridor", () => {
  it("keeps anything new from growing on its cells for a game month under positive demand, while the cells beside it fill", () => {
    const { state, s } = zonedStreet();
    const { from, to } = across(s, 12.5);
    const id = plan(state, [{ kind: "road", from, to, type: "avenue" }]);
    // Without the reservation, houses grow on that ground.
    const open = cloneState(state);
    ok(state, "SetPlanReserved", { plan: id, reserved: true });
    const cells = reservedCells(state);
    expect(cells.length).toBeGreaterThan(20);
    // The same cells as slots in `state.cells`, as the client's zoning overlay hatches them (M5-05).
    expect(reservedSlots(state)).toEqual(cells.map((key) => {
      const seg = Math.floor(key / 2_097_152);
      return (state.cells.offset[seg] ?? 0) + key - seg * 2_097_152;
    }));
    grow(state, 30);
    grow(open, 30);
    expect(buildingsOn(open, cells).length).toBeGreaterThan(0);
    expect(buildingsOn(state, cells)).toEqual([]);
    // The rest of the street fills as it does without the plan.
    expect(buildingCount(state.buildings)).toBeGreaterThan(10);
    // The cells stay zoned, and painting them is allowed.
    zone(state, s, 10, 6, 6, 1, "commercial");
  });

  it("leaves a building that already stands there, and lets growth back on once the reservation goes, as a loaded copy would", () => {
    const { state, s } = zonedStreet();
    grow(state, 1);
    // One corridor where houses stand already, and one where nothing does yet.
    const built = plan(state, [{ kind: "road", ...across(s, 12.5), type: "avenue" }], "Built");
    const empty = plan(state, [{ kind: "road", ...across(s, 25.5), type: "avenue" }], "Empty");
    const builtCells = reservedCellsOf(state, built);
    const standing = buildingsOn(state, builtCells);
    const emptyCells = reservedCellsOf(state, empty);
    expect(standing.length).toBeGreaterThan(0);
    expect(buildingsOn(state, emptyCells)).toEqual([]);
    ok(state, "SetPlanReserved", { plan: built, reserved: true });
    ok(state, "SetPlanReserved", { plan: empty, reserved: true });
    grow(state, 20);
    // What stood there before stands still, and nothing new joined anything.
    expect(buildingsOn(state, builtCells).sort()).toEqual([...standing].sort());
    expect(buildingsOn(state, emptyCells)).toEqual([]);
    ok(state, "SetPlanReserved", { plan: empty, reserved: false });
    // A copy loaded from a save has nothing set aside: the live city must grow the same city.
    const loaded = deserialize(serialize(state)).state;
    grow(state, 20);
    grow(loaded, 20);
    expect(hashState(state)).toBe(hashState(loaded));
    expect(buildingsOn(state, emptyCells).length).toBeGreaterThan(0);
  });

  it("replays to the same state hash as the city that ran live", () => {
    const start = credited(funded(createState(SEED)));
    const state = cloneState(start);
    holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => playReserved(state));
    const replayed = holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => replayFrom(cloneState(start), state.log, state.tick));
    expect(state.log.map((e) => e.type)).toContain("BuildPlan");
    expect(hashState(replayed)).toBe(hashState(state));
  });
});

/** Zones a street, reserves a plan across it, builds part of it, undoes that and stops reserving, with days of growth between. */
function playReserved(state: SimState): void {
  {
    const s = street(state, 30);
    zone(state, s, 0, 30, 6, 1);
    zone(state, s, 0, 30, 6, -1);
    const { from, to } = across(s, 12.5);
    const id = plan(state, [{ kind: "road", from, to, type: "avenue" }, { kind: "road", from: across(s, 20.5).from, to: across(s, 20.5).to, type: "street" }]);
    ok(state, "SetPlanReserved", { plan: id, reserved: true });
    grow(state, 6);
    ok(state, "BuildPlan", { plan: id, items: [planItems(state.plans, id)[1]] });
    grow(state, 2);
    ok(state, "Undo", {});
    grow(state, 2);
    ok(state, "SetPlanReserved", { plan: id, reserved: false });
    grow(state, 4);
  }
}

/** The cells plan `id`'s roads would take, as if it were reserved, on a copy. */
function reservedCellsOf(state: SimState, id: number): number[] {
  const copy = cloneState(state);
  ok(copy, "SetPlanReserved", { plan: id, reserved: true });
  return reservedCells(copy);
}
