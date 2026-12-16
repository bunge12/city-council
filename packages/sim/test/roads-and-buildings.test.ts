import { describe, expect, it } from "vitest";
import {
  BUILDING_CHANGED,
  BUILDINGS_BALANCE,
  BUILDING_TYPES,
  buildingPeople,
  ROAD_TYPES,
  TIME_BALANCE,
  ZONING_BALANCE,
  buildingInfo,
  cellAt,
  createState,
  deserialize,
  findLot,
  hashState,
  isBuilding,
  previewBuildRoad,
  gridClearsReason,
  previewBuildRoadGrid,
  previewBulldozeRoad,
  previewUpgradeRoad,
  segmentTypeId,
  readBuilding,
  serialize,
  step,
  type BuildingRow,
  type Command,
  type Lot,
  type SimState,
  applyBuildingDelta,
  applyCellDelta,
  applyRoadDelta,
  drainBuildingDelta,
  drainCellDelta,
  drainRoadChanges,
  encodeRoadDelta,
  prepareDerived,
  recordBuildingChanges,
  recordCellChanges,
  recordRoadChanges,
  replay,
} from "../src/index";
import { holdEach } from "./hold-each";
import { submit, withEnds } from "./seen-ends";
import { enqueue } from "../src/commands";
import { buildRoad, planRoad } from "../src/roads/build";
import { terrainOf } from "../src/terrain/cache";
import fixtureJson from "./fixtures/replay/roads-and-buildings.json";
import { expectReplay, runFixture, type ReplayFixture } from "./replay-helper";
import { BUILDING_ABANDONED, BUILDING_VACANT, addBuilding, checkBuildings } from "../src/buildings/buildings";
import { addPop } from "../src/pops/pops";
import { candidateSets } from "../src/buildings/candidates";
import { buildingIndexSets, lotStands, segmentBuildings } from "../src/buildings/where";
import { nextInt, seedRng } from "../src/rng";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { cellsSettled, cellsWalked, syncCells } from "../src/zoning/cell-index";
import { credited } from "./credited";

// M2-11: roads, rezoning and buildings.

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000)
// (build-road.test.ts).
const SEED = 2026;
const CELL = ZONING_BALANCE.cellSize;
const DAY = TIME_BALANCE.ticksPerDay;
const typeId = (index: number) => BUILDING_TYPES[index]?.id;
const halfWidth = (id: string) => (ROAD_TYPES.find((t) => t.id === id)?.width ?? 0) / 2;

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}
/** Submits `c` and steps once; it must apply. */
function ok(state: SimState, c: Command): void {
  expect(submit(state, c), c.type).toEqual({ ok: true });
  step(state);
  // A command that reads the cells waits while a change of roads settles.
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${c.type} should apply`).toBe(c.seq);
}
const road = (from: [number, number], to: [number, number], type = "street") =>
  command("BuildRoad", { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type });

/** A street running east from (4200, 4600) for 24 cells, its north strip from z 4595 back, its south strip from z 4605 on. */
function street(): SimState {
  const state = credited(createState(SEED));
  ok(state, road([4200, 4600], [4392, 4600]));
  return state;
}

/** Zones `d` cells deep along the street from place `p0` for `w` places, on the north side, the south side or both. */
function zone(state: SimState, zoneId: string, density: number, p0: number, w: number, d: number, sides: "north" | "south" | "both" = "north"): void {
  const x0 = 4200 + CELL * p0 + 2;
  const x1 = 4200 + CELL * (p0 + w) - 2;
  const rect = (edge: number, sign: number) => {
    const z = edge + (sign * CELL * d) / 2;
    return { from: { x: x0, z }, to: { x: x1, z }, width: CELL * d - 4 };
  };
  const rects = [];
  if (sides !== "south") rects.push(rect(4595, -1));
  if (sides !== "north") rects.push(rect(4605, 1));
  ok(state, command("ZoneCells", { zone: zoneId, density, rects }));
}

/** Fills every free front cell along the street with the largest lot it has, west to east, both sides. */
function fill(state: SimState): number[] {
  const ids: number[] = [];
  for (const z of [4591, 4609]) {
    for (let x = 4204; x < 4392; x += CELL) {
      const cell = cellAt(state, x, z);
      if (!cell) continue;
      const result = findLot(state, { segment: cell.segment, side: cell.side, place: cell.place, depth: 0 });
      if (result.ok) ids.push(build(state, result.lot));
    }
  }
  return ids;
}

function build(state: SimState, lot: Lot): number {
  const type = BUILDING_TYPES[lot.type];
  if (!type) throw new Error("no such type");
  return addBuilding(state, { ...lot, residents: type.residents[1], variant: 0 });
}

function live(state: SimState): number[] {
  const out: number[] = [];
  for (let id = 0; id < state.buildings.flags.length; id++) if (isBuilding(state.buildings, id)) out.push(id);
  return out;
}

function rows(state: SimState): BuildingRow[] {
  return live(state).map((id) => readBuilding(state.buildings, id));
}

/** The x range a building's lot covers. */
function xRange(state: SimState, id: number): [number, number] {
  const corners = buildingInfo(state, id)?.corners;
  if (!corners) throw new Error(`building ${id} has no lot`);
  const xs = [corners[0], corners[2], corners[4], corners[6]] as number[];
  return [Math.min(...xs), Math.max(...xs)];
}

/**
 * Every building stands on cells that are all there and open, its row
 * names a cell its segment has, and the building index kept current agrees
 * with one built afresh. What every test here ends on.
 */
/**
 * The pollution grids kept and built afresh hold the same points. A plain
 * loop with the first square that differs, not toEqual: the grid has
 * 140,625 squares, and a deep compare of it on every soundness check took
 * the random road test past 5 s on CI.
 */
function expectSameGrid(kept: Int32Array, fresh: Int32Array): void {
  expect(kept.length).toBe(fresh.length);
  let at = 0;
  while (at < kept.length && kept[at] === fresh[at]) at++;
  if (at < kept.length) expect({ square: at, points: kept[at] }).toEqual({ square: at, points: fresh[at] });
}

function expectSound(state: SimState): void {
  expect(checkBuildings(state.buildings, state.roads, state.tick)).toBeNull();
  // Once the step on the tick the cells settle by has run: that step removes
  // what a change blocked (upkeep.ts), so between the step before it and it
  // the cells are settled and those buildings still stand.
  if (cellsSettled(state) && state.tick > state.cellsReadyAt) for (const id of live(state)) expect(lotStands(state, id), `building ${id} stands`).toBe(true);
  const { kept, fresh } = buildingIndexSets(state);
  expect(kept.chunks).toEqual(fresh.chunks);
  expect(Array.from(kept.cells)).toEqual(Array.from(fresh.cells));
  const candidates = candidateSets(state, syncCells(state), () => segmentBuildings(state));
  expect(candidates.kept).toEqual(candidates.fresh);
  // The land value grid and the sums the city centre reads (M3-13).
  expectSameGrid(kept.pollution, fresh.pollution);
  expect(kept.sums).toEqual(fresh.sums);
  expect(hashState(deserialize(serialize(state)).state)).toBe(hashState(state));
}

/** A street with houses on both sides of it, R1 four deep. */
function housesBothSides(): { state: SimState; ids: number[] } {
  const state = street();
  zone(state, "residential", 1, 0, 24, 4, "both");
  const ids = fill(state);
  expect(ids.length).toBeGreaterThan(10);
  return { state, ids };
}

describe("a road that goes", () => {
  it("takes its cells and every building on them, and leaves no building pointing at a missing cell", () => {
    const { state, ids } = housesBothSides();
    // A second street, with houses of its own, that stays.
    ok(state, road([4200, 4800], [4392, 4800]));
    ok(state, command("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4779 }, to: { x: 4390, z: 4779 }, width: 28 }] }));
    const others: number[] = [];
    for (let x = 4204; x < 4392; x += CELL) {
      const cell = cellAt(state, x, 4791);
      const result = cell && findLot(state, { segment: cell.segment, side: cell.side, place: cell.place, depth: 0 });
      if (result?.ok) others.push(build(state, result.lot));
    }
    const first = cellAt(state, 4300, 4591)?.segment as number;
    const payload = { segments: [first] };
    const preview = previewBulldozeRoad(state, withEnds(state.roads, payload));
    expect(preview.ok && preview.clears.ids).toEqual(ids);
    ok(state, command("BulldozeRoad", payload));
    for (const id of ids) expect(isBuilding(state.buildings, id), `building ${id}`).toBe(false);
    expect(live(state)).toEqual(others);
    expectSound(state);
  });

  it("is not taken by an undo of the build while its buildings stand (#369)", () => {
    const { state, ids } = housesBothSides();
    // The first undo takes back the zoning and leaves the houses (issue 111). The second, of the street, is refused.
    ok(state, command("Undo", {}));
    expect(live(state)).toEqual(ids);
    expect(submit(state, command("Undo", {}))).toEqual({ ok: false, reason: "Cannot undo: buildings stand on that road" });
    expect(live(state)).toEqual(ids);
    expectSound(state);
  });

  it("frees the ground for the grower once its buildings are gone", () => {
    const { state } = housesBothSides();
    ok(state, command("BulldozeRoad", { segments: [cellAt(state, 4300, 4591)?.segment as number] }));
    ok(state, road([4200, 4600], [4392, 4600]));
    expect(live(state)).toEqual([]);
    expectSound(state);
  });
});

describe("a road that comes", () => {
  it("clears only the houses with a cell under it, as its preview says", () => {
    const { state, ids } = housesBothSides();
    // A household in every other house, so the preview's residents are people and not room.
    for (const [i, home] of ids.entries()) if (i % 2 === 0) addPop(state, { home, size: 2, education: 1, wealth: 1, children: 0, satisfaction: 60 });
    const payload = { from: { x: 4296, z: 4500 }, to: { x: 4296, z: 4700 }, type: "street" };
    const preview = previewBuildRoad(state, payload);
    if (!preview.ok) throw new Error(preview.reason);
    // The houses in the new street's way, by their ground.
    const half = halfWidth("street");
    const inTheWay = ids.filter((id) => {
      const [lo, hi] = xRange(state, id);
      return lo < 4296 + half && hi > 4296 - half;
    });
    expect(inTheWay.length).toBeGreaterThan(0);
    expect(preview.clears.ids).toEqual(inTheWay);
    // The people living there, not the room the houses hold (M3-12).
    expect(preview.clears.residents).toBe(inTheWay.reduce((n, id) => n + buildingPeople(state, id), 0));
    expect(preview.clears.residents).toBeGreaterThan(0);
    // The preview took its rehearsal back.
    expect(hashState(state)).toBe(hashState(deserialize(serialize(state)).state));
    ok(state, command("BuildRoad", payload));
    expect(live(state)).toEqual(ids.filter((id) => !inTheWay.includes(id)));
    expectSound(state);
  });

  it("refuses a grid whose streets cross houses, and builds nothing (M4-09)", () => {
    const { state } = housesBothSides();
    const payload = { origin: { x: 4248, z: 4520 }, along: { x: 4344, z: 4520 }, across: { x: 4248, z: 4680 }, depth: 68, width: 84, type: "street" };
    const preview = previewBuildRoadGrid(state, payload);
    if (!preview.ok) throw new Error(preview.reason);
    const n = preview.clears.ids.length;
    expect(n).toBeGreaterThan(0);
    expect(preview.refusal).toBe(gridClearsReason(n));
    const before = live(state);
    const hash = hashState(state);
    expect(submit(state, command("BuildRoadGrid", payload))).toEqual({ ok: false, reason: gridClearsReason(n) });
    expect(hashState(state)).toBe(hash);
    expect(live(state)).toEqual(before);
    expectSound(state);
  });

  it("refuses to undo a bulldoze while houses stand where the road was, and undoes it once they are cleared (M2 review, #147)", () => {
    const state = street();
    // A street from the north meets this one at x 4296.
    ok(state, road([4296, 4450], [4296, 4600]));
    const across = cellAt(state, 4296 + halfWidth("street") + 2, 4500)?.segment as number;
    ok(state, command("BulldozeRoad", { segments: [across] }, "p2"));
    // The ground under it is free now: zone it and build on it.
    zone(state, "residential", 1, 0, 24, 4, "north");
    const ids = fill(state);
    const half = halfWidth("street");
    const under = ids.filter((id) => {
      const [lo, hi] = xRange(state, id);
      return lo < 4296 + half && hi > 4296 - half;
    });
    expect(under.length).toBeGreaterThan(0);
    expect(submit(state, command("Undo", {}, "p2"))).toEqual({ ok: false, reason: "Cannot undo: buildings now stand on ground that road would take back" });
    const b = state.buildings;
    ok(state, command("BulldozeBuilding", { buildings: under.map((id) => ({ id, segment: b.firstSeg[id], side: b.firstSide[id], place: b.firstPlace[id], builtAt: b.builtAt[id] })) }));
    ok(state, command("Undo", {}, "p2"));
    expect(live(state)).toEqual(ids.filter((id) => !under.includes(id)));
    expectSound(state);
  });

  it("splits a street under a building's frontage and leaves the building standing on the same ground", () => {
    const state = street();
    zone(state, "residential", 3, 9, 6, 6);
    const tower = build(state, lotAt(state, 4300, 4591));
    expect(typeId(state.buildings.type[tower] ?? 0)).toBe("high-tower");
    zone(state, "residential", 1, 15, 9, 4);
    const houses = fill(state);
    const before = live(state).map((id) => buildingInfo(state, id)?.corners);
    // A street from the south meets this one at x 4296, under the tower's frontage across the road.
    ok(state, road([4296, 4600], [4296, 4700]));
    expect(live(state)).toEqual([tower, ...houses].sort((p, q) => p - q));
    expect(live(state).map((id) => buildingInfo(state, id)?.corners)).toEqual(before);
    // The houses east of the cut now name the new piece.
    const piece = cellAt(state, 4380, 4591)?.segment as number;
    expect(houses.some((id) => state.buildings.firstSeg[id] === piece)).toBe(true);
    expectSound(state);
    // Undone, the street is one piece again and every building is back on its first segment.
    ok(state, command("Undo", {}));
    expect(live(state).map((id) => buildingInfo(state, id)?.corners)).toEqual(before);
    expectSound(state);
  });
});

/** The cell at depth 0 whose ground holds the point. */
function cellRef(state: SimState, x: number, z: number) {
  const cell = cellAt(state, x, z);
  if (!cell) throw new Error(`no cell at ${x}, ${z}`);
  return { segment: cell.segment, side: cell.side, place: cell.place, depth: 0 };
}

function lotAt(state: SimState, x: number, z: number): Lot {
  const result = findLot(state, cellRef(state, x, z));
  if (!result.ok) throw new Error(result.reason);
  return result.lot;
}

describe("an upgrade", () => {
  it("to another width takes every building on both sides at the eminent domain price, on its tick, and keeps the zoning (M5.6-05)", () => {
    const { state, ids } = housesBothSides();
    const seg = cellAt(state, 4300, 4591)?.segment as number;
    const zoned = () => Array.from(state.cells.zone).filter((z) => z !== 0).length;
    const zones = zoned();
    const payload = { segments: [seg], type: "avenue" };
    const preview = previewUpgradeRoad(state, withEnds(state.roads, payload));
    if (!preview.ok) expect.fail(preview.reason);
    expect(preview.clears.ids).toEqual(ids);
    expect(preview.clears.compensation.total).toBeGreaterThan(0);
    const before = state.budget.treasury;
    ok(state, command("UpgradeRoad", payload));
    expect(live(state)).toEqual([]);
    expect(before - state.budget.treasury).toBe(preview.price);
    while (!cellsSettled(state)) step(state);
    // The cells are relaid at the new edge with their zones, for the grower to build again.
    expect(zoned()).toBe(zones);
    expect(fill(state).length).toBeGreaterThan(0);
    const north = (buildingInfo(state, live(state).find((id) => (buildingInfo(state, id)?.corners?.[1] ?? 0) < 4600) as number)?.corners ?? []) as number[];
    expect(north[1]).toBeCloseTo(4600 - halfWidth("avenue"));
    expectSound(state);
  });

  it("to a narrower width takes them too; inside one width class it takes none and moves none", () => {
    const state = credited(createState(SEED));
    ok(state, road([4200, 4600], [4392, 4600], "avenue"));
    zone(state, "residential", 1, 0, 24, 4, "both");
    const ids = fill(state);
    expect(ids.length).toBeGreaterThan(10);
    const seg = cellAt(state, 4300, 4591)?.segment as number;
    const narrow = previewUpgradeRoad(state, withEnds(state.roads, { segments: [seg], type: "street" }));
    expect(narrow.ok && narrow.clears.ids).toEqual([...ids].sort((a, b) => a - b));
    ok(state, command("UpgradeRoad", { segments: [seg], type: "street" }));
    expect(live(state)).toEqual([]);
    while (!cellsSettled(state)) step(state);
    const again = fill(state);
    expect(again.length).toBeGreaterThan(10);
    // A street and a one-way are one class wide: nothing moves and nothing is taken.
    const before = rows(state);
    const same = previewUpgradeRoad(state, withEnds(state.roads, { segments: [seg], type: "oneWay" }));
    expect(same.ok && same.clears.ids).toEqual([]);
    ok(state, command("UpgradeRoad", { segments: [seg], type: "oneWay" }));
    expect(live(state)).toEqual([...again].sort((a, b) => a - b));
    expect(rows(state)).toEqual(before);
    expectSound(state);
  });

  it("keeps them when a one-way is reversed, their rows renumbered from the new node A", () => {
    const state = credited(createState(SEED));
    ok(state, road([4200, 4600], [4392, 4600], "oneWay"));
    zone(state, "residential", 1, 0, 24, 4, "both");
    const ids = fill(state);
    const before = rows(state);
    const seg = cellAt(state, 4300, 4591)?.segment as number;
    ok(state, command("UpgradeRoad", { segments: [seg], type: "oneWay" }));
    expect(live(state)).toEqual(ids);
    // The ends swap, so each lot's first cell is on the other side, counted from the other end, and the lot runs back toward node A.
    const places = 24;
    expect(rows(state)).toEqual(before.map((r) => ({ ...r, firstSide: 1 - r.firstSide, firstPlace: places - 1 - r.firstPlace, dir: 1 - r.dir })));
    expectSound(state);
  });
});

describe("rezoning built land", () => {
  // The cleared lot grows shops, which need commercial demand (M3-07).
  holdEach();
  it("leaves the building standing; cleared, the lot grows under the new zoning", () => {
    const state = street();
    zone(state, "residential", 1, 0, 2, 4);
    // Since M3-21 the grower may have built the house on the tick that zoned it, 50 a day at full demand.
    const [house] = [...live(state), ...fill(state)];
    expect(typeId(state.buildings.type[house as number] ?? 0)).toBe("single-family-home");
    const row = readBuilding(state.buildings, house as number);
    // Rezoned to C2, then cleared: the house stays both times.
    zone(state, "commercial", 2, 0, 2, 4);
    expect(readBuilding(state.buildings, house as number)).toEqual(row);
    ok(state, command("ZoneCells", { zone: "none", rects: [{ from: { x: 4202, z: 4579 }, to: { x: 4214, z: 4579 }, width: 28 }] }));
    expect(readBuilding(state.buildings, house as number)).toEqual(row);
    zone(state, "commercial", 2, 0, 2, 4);
    // The grower finds nothing to build while it stands.
    const until = state.tick + 3 * DAY;
    while (state.tick < until) step(state);
    expect(live(state)).toEqual([house]);
    ok(state, command("BulldozeBuilding", { buildings: [{ id: house, segment: row.firstSeg, side: row.firstSide, place: row.firstPlace, builtAt: row.builtAt }] }));
    expect(live(state)).toEqual([]);
    const later = state.tick + 3 * DAY;
    while (state.tick < later && live(state).length === 0) step(state);
    const [shop] = live(state);
    expect(shop).toBeDefined();
    expect(BUILDING_TYPES[state.buildings.type[shop as number] ?? 0]).toMatchObject({ zone: "commercial", density: 2 });
    expectSound(state);
  });
});

describe("BulldozeBuilding", () => {
  function housed(): { state: SimState; ids: number[] } {
    const state = street();
    zone(state, "residential", 1, 0, 8, 4);
    return { state, ids: fill(state) };
  }
  const seen = (state: SimState, id: number) => ({
    id,
    segment: state.buildings.firstSeg[id],
    side: state.buildings.firstSide[id],
    place: state.buildings.firstPlace[id],
    builtAt: state.buildings.builtAt[id],
  });

  it("removes the buildings it names and frees their ground at once", () => {
    const { state, ids } = housed();
    const [a, b, ...rest] = ids as [number, number, ...number[]];
    ok(state, command("BulldozeBuilding", { buildings: [seen(state, b), seen(state, a)] }));
    expect(live(state)).toEqual(rest);
    // Freed in ascending id order, so the next building takes b's id.
    expect(Array.from(state.buildings.free)).toEqual([a, b]);
    expect(findLot(state, cellRef(state, 4204, 4591)).ok).toBe(true);
    expectSound(state);
  });

  it("refuses a building that changed since the player saw it, with a reason", () => {
    const { state, ids } = housed();
    const id = ids[0] as number;
    const stale = seen(state, id);
    ok(state, command("BulldozeBuilding", { buildings: [stale] }));
    // Gone: refused.
    expect(submit(state, command("BulldozeBuilding", { buildings: [stale] }))).toEqual({ ok: false, reason: BUILDING_CHANGED });
    // Its id handed to a building on other ground: refused too.
    const cell = cellRef(state, 4300, 4609);
    zone(state, "residential", 1, 10, 4, 4, "south");
    const result = findLot(state, cellRef(state, 4300, 4609));
    if (!result.ok) throw new Error(result.reason);
    expect(build(state, result.lot)).toBe(id);
    expect(cell.side).toBe(1);
    expect(submit(state, command("BulldozeBuilding", { buildings: [stale] }))).toEqual({ ok: false, reason: BUILDING_CHANGED });
    expect(isBuilding(state.buildings, id)).toBe(true);
  });

  it("refuses a building cleared and built again on the same lot under the same id (M2 review, #147)", () => {
    const { state, ids } = housed();
    const id = ids[0] as number;
    const row = readBuilding(state.buildings, id);
    const stale = seen(state, id);
    ok(state, command("BulldozeBuilding", { buildings: [stale] }));
    // The grower's next building on that lot takes the freed id and starts from the same first cell.
    expect(addBuilding(state, row)).toBe(id);
    expect(seen(state, id)).toEqual({ ...stale, builtAt: state.tick });
    expect(submit(state, command("BulldozeBuilding", { buildings: [stale] }))).toEqual({ ok: false, reason: BUILDING_CHANGED });
    expect(isBuilding(state.buildings, id)).toBe(true);
  });

  it("refuses the whole command when one building of it changed", () => {
    const { state, ids } = housed();
    const [a, b] = ids as [number, number];
    const c = command("BulldozeBuilding", { buildings: [seen(state, a), { ...seen(state, b), place: 99 }] });
    expect(submit(state, c)).toEqual({ ok: false, reason: BUILDING_CHANGED });
    expect(live(state)).toEqual(ids);
  });

  it("refuses a malformed payload, a building named twice and too many buildings", () => {
    const { state, ids } = housed();
    const a = seen(state, ids[0] as number);
    for (const payload of [{}, { buildings: [] }, { buildings: [{ id: 0 }] }, { buildings: [{ ...a, id: 0.5 }] }, { buildings: "all" }]) {
      expect(submit(state, command("BulldozeBuilding", payload)).ok, JSON.stringify(payload)).toBe(false);
    }
    expect(submit(state, command("BulldozeBuilding", { buildings: [a, a] }))).toEqual({ ok: false, reason: `Building ${a.id} is named twice` });
    const many = Array.from({ length: BUILDINGS_BALANCE.bulldozeMaxBuildings + 1 }, (_, i) => ({ ...a, id: i }));
    expect(submit(state, command("BulldozeBuilding", { buildings: many })).ok).toBe(false);
  });

  it("drops a second clear of the same building, since the first changed it", () => {
    const { state, ids } = housed();
    const a = seen(state, ids[0] as number);
    const first = command("BulldozeBuilding", { buildings: [a] });
    const second = command("BulldozeBuilding", { buildings: [a] }, "p2");
    expect(submit(state, first)).toEqual({ ok: true });
    expect(submit(state, second)).toEqual({ ok: true });
    // One clear a tick (`cellCommandsPerTick`, M2 review #147): the second is checked on the next.
    expect(step(state)).toEqual([]);
    expect(step(state)).toEqual([{ seq: second.seq, playerId: "p2", type: "BulldozeBuilding", reason: BUILDING_CHANGED }]);
  });
});

describe("a big change of roads", () => {
  /**
   * A city of houses, and streets across it, all applied on one tick, too
   * big a change to settle in it. Not a grid, which never demolishes (M4-09).
   */
  function roadsOverHouses(): { state: SimState; payloads: unknown[] } {
    const state = credited(createState(SEED));
    for (const z of [4500, 4600, 4700, 4800]) ok(state, road([4150, z], [4650, z]));
    const rects = [];
    for (const x of [4152, 4402]) for (const z of [4550, 4750]) rects.push({ from: { x, z }, to: { x: x + 246, z }, width: 200 });
    ok(state, command("ZoneCells", { zone: "residential", density: 1, rects }));
    for (const z of [4500, 4600, 4700, 4800]) {
      for (const side of [-1, 1]) {
        for (let x = 4154; x < 4650; x += CELL) {
          const cell = cellAt(state, x, z + side * 9);
          const result = cell && findLot(state, { segment: cell.segment, side: cell.side, place: cell.place, depth: 0 });
          if (result?.ok) build(state, result.lot);
        }
      }
    }
    const payloads = [4176, 4256, 4336, 4416, 4496, 4576].map((x) => ({ from: { x, z: 4450 }, to: { x, z: 4850 }, type: "street" }));
    return { state, payloads };
  }

  it("removes the buildings it pays for on its own tick, settles its cells over the ticks after, and a city saved mid-settle does the same", () => {
    const { state, payloads } = roadsOverHouses();
    // Each road's preview on the city as it stands; the six cross no lot of another's.
    const cleared = new Set<number>();
    for (const payload of payloads) {
      const preview = previewBuildRoad(state, payload);
      if (!preview.ok) throw new Error(preview.reason);
      for (const id of preview.clears.ids) cleared.add(id);
    }
    expect(cleared.size).toBeGreaterThan(0);
    const before = live(state);
    for (const payload of payloads) expect(submit(state, command("BuildRoad", payload)).ok).toBe(true);
    step(state);
    expect(state.log.slice(-payloads.length).map((e) => e.type)).toEqual(payloads.map(() => "BuildRoad"));
    const ready = state.cellsReadyAt;
    expect(ready).toBeGreaterThan(state.tick + 1);
    // Following the roads did not walk their cells in one step, past the tick budget.
    expect(cellsWalked(state)).toBe(false);
    // The buildings the roads paid for went with the commands, on their tick, not when the cells
    // settle: a road removed before then would have given their ground back (M4 review, #456).
    const after = before.filter((id) => !cleared.has(id));
    expect(live(state)).toEqual(after);
    step(state);
    expect(cellsWalked(state)).toBe(false);
    // One copy saved now and one saved on the last tick before the cells settle.
    const early = deserialize(serialize(state)).state;
    let late: SimState | null = null;
    while (state.tick <= ready) {
      if (state.tick === ready) late = deserialize(serialize(state)).state;
      const tick = state.tick;
      step(state);
      step(early);
      if (late && late.tick === tick) step(late);
      expect(hashState(early), `tick ${tick}`).toBe(hashState(state));
      if (late) expect(hashState(late), `tick ${tick}`).toBe(hashState(state));
    }
    expect(cellsWalked(state)).toBe(true);
    // The rehearsal found every one: none is left for the settle to take.
    expect(live(state)).toEqual(after);
    expectSound(state);
  });

  it("removes a building on a blocked cell that no command paid for on the tick its cells settle by, and a city saved mid-settle does the same", () => {
    // The same roads laid by the sim's own road code, outside a command, as a change no rehearsal saw:
    // the buildings on their ground are left for the settle to find (buildings/upkeep.ts). That path
    // still clears anything a command's rehearsal missed, and is the one a load mid-settle derives.
    const { state, payloads } = roadsOverHouses();
    const cleared = new Set<number>();
    for (const payload of payloads) {
      const preview = previewBuildRoad(state, payload);
      if (!preview.ok) throw new Error(preview.reason);
      for (const id of preview.clears.ids) cleared.add(id);
    }
    expect(cleared.size).toBeGreaterThan(0);
    const before = live(state);
    // Planned by the road code alone, which reads no cells, so no rehearsal walks the roads laid before.
    const terrain = terrainOf(state.seed);
    for (const payload of payloads) {
      const plan = planRoad(state.roads, terrain, payload);
      if (!plan.ok) throw new Error(plan.reason);
      buildRoad(state.roads, terrain, plan.plan);
    }
    // A command in the step lays the cells out for the change and gives it its ticks, as one that built them would.
    expect(submit(state, command("NoOp", {})).ok).toBe(true);
    step(state);
    const ready = state.cellsReadyAt;
    expect(ready).toBeGreaterThan(state.tick + 1);
    expect(cellsWalked(state)).toBe(false);
    // Mid-settle: nothing the roads block has gone yet.
    step(state);
    expect(cellsWalked(state)).toBe(false);
    expect(live(state)).toEqual(before);
    // One copy saved now and one saved on the last tick before the cells settle.
    const early = deserialize(serialize(state)).state;
    let late: SimState | null = null;
    let goneAt = -1;
    while (state.tick <= ready) {
      if (state.tick === ready) late = deserialize(serialize(state)).state;
      const tick = state.tick;
      step(state);
      step(early);
      if (late && late.tick === tick) step(late);
      if (goneAt < 0 && live(state).length < before.length) goneAt = tick;
      expect(hashState(early), `tick ${tick}`).toBe(hashState(state));
      if (late) expect(hashState(late), `tick ${tick}`).toBe(hashState(state));
    }
    expect(goneAt).toBe(ready);
    expect(live(state)).toEqual(before.filter((id) => !cleared.has(id)));
    expectSound(state);
  });
});

describe("the building index across changes of roads", () => {
  // Random zones of every kind, grown to 40 buildings: hold every bar up (M3-07).
  holdEach();
  it("kept current agrees with one built afresh, through random roads, bulldozes, undos, upgrades and growth", () => {
    const state = credited(createState(SEED));
    for (const z of [4500, 4600, 4700]) ok(state, road([4150, z], [4650, z]));
    for (const x of [4200, 4400, 4600]) ok(state, road([x, 4450], [x, 4750]));
    // A stroke waits for the streets' cells to settle (M2 review, #147).
    while (!cellsSettled(state)) step(state);
    const zones = ["residential", "commercial", "office", "industrial", "mixed"];
    const rng = seedRng(106);
    for (let i = 0; i < 6; i++) {
      const x = 4150 + nextInt(rng, 400);
      const z = 4450 + nextInt(rng, 250);
      ok(state, command("ZoneCells", { zone: zones[nextInt(rng, 5)], density: 1 + nextInt(rng, 3), rects: [{ from: { x, z }, to: { x: x + 200, z }, width: 120 }] }));
    }
    while (live(state).length < 40) step(state);
    for (let round = 0; round < 30; round++) {
      const pick = nextInt(rng, 5);
      const limit = segmentIdLimit(state.roads);
      const segs = Array.from({ length: limit }, (_, s) => s).filter((s) => isSegment(state.roads, s));
      const seg = segs[nextInt(rng, segs.length)] as number;
      let c: Command;
      if (pick === 0) {
        const x = 4150 + CELL * nextInt(rng, 60);
        c = road([x, 4450], [x + CELL * nextInt(rng, 10), 4750]);
      } else if (pick === 1) {
        const z = 4450 + CELL * nextInt(rng, 35);
        c = road([4150, z], [4650, z + CELL * nextInt(rng, 4)]);
      } else if (pick === 2) c = command("BulldozeRoad", { segments: [seg] });
      else if (pick === 3) c = command("UpgradeRoad", { segments: [seg], type: nextInt(rng, 2) === 0 ? "avenue" : "street" });
      else c = command("Undo", {});
      submit(state, c);
      step(state);
      expectSound(state);
      for (let i = 0; i < 1 + nextInt(rng, DAY); i++) step(state);
      expectSound(state);
    }
  });
});

describe("a change of width takes the buildings beside it (M5.6-05)", () => {
  holdEach();

  /** The buildings standing now, each as its id and the tick it was built: an id the command frees can be built again on its tick. */
  const standing = (state: SimState) => live(state).map((id) => `${id}@${state.buildings.builtAt[id]}`);
  /** The ids of the buildings that stood in `before` and are gone now. */
  const lostSince = (state: SimState, before: readonly string[]) => {
    const now = new Set(standing(state));
    return before.filter((key) => !now.has(key)).map((key) => Number(key.split("@")[0]));
  };

  /** Steps until the cells settle and the step on their tick has run, so upkeep has removed anything it would. */
  const settle = (state: SimState) => {
    while (!cellsSettled(state) || state.tick <= state.cellsReadyAt) step(state);
  };

  /**
   * Previews `payload`, applies it, and checks that the buildings removed on
   * the command's tick are the preview's, and that settling the cells after
   * removes no other. Returns the preview's ids.
   */
  function upgradeAndCheck(state: SimState, payload: { segments: number[]; type: string; sections?: [number, number][] }, paused = false): number[] | null {
    settle(state);
    // A tick on, so whatever grows on the command's tick has a later built tick than all that stood before it.
    step(state);
    const seen = withEnds(state.roads, payload);
    const preview = previewUpgradeRoad(state, seen);
    if (!preview.ok) return null;
    const before = standing(state);
    const treasury = state.budget.treasury;
    state.speed = paused ? 0 : 1;
    expect(submit(state, command("UpgradeRoad", seen))).toEqual({ ok: true });
    step(state);
    while (state.pending.length > 0) step(state);
    expect(lostSince(state, before), "taken on the command's tick").toEqual(preview.clears.ids);
    // Paused, nothing else moves money or people on the command's tick, so it costs what the preview said.
    if (paused) expect(treasury - state.budget.treasury).toBe(preview.price);
    state.speed = 1;
    settle(state);
    expect(lostSince(state, before), "nothing else lost once the cells settle").toEqual(preview.clears.ids);
    expectSound(state);
    return preview.clears.ids;
  }

  /** Builds on every free front cell of every segment, both sides: the largest lot each has. */
  function fillAll(state: SimState): number[] {
    const ids: number[] = [];
    for (let seg = 0; seg < segmentIdLimit(state.roads); seg++) {
      if (!isSegment(state.roads, seg)) continue;
      for (const side of [0, 1]) {
        for (let place = 0; place < 64; place++) {
          const result = findLot(state, { segment: seg, side, place, depth: 0 });
          if (result.ok) ids.push(build(state, result.lot));
        }
      }
    }
    return ids;
  }

  it("counts the buildings on a cross street whose ground the widened road's cells claim back", () => {
    const state = credited(createState(SEED));
    ok(state, road([4200, 4600], [4392, 4600]));
    ok(state, road([4300, 4450], [4300, 4750]));
    settle(state);
    ok(state, command("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4600 }, to: { x: 4390, z: 4600 }, width: 190 }] }));
    settle(state);
    expect(fillAll(state).length).toBeGreaterThan(10);
    const west = cellAt(state, 4250, 4591)?.segment as number;
    const taken = upgradeAndCheck(state, { segments: [west], type: "largeAvenue" }, true);
    if (!taken) expect.fail("the widening was refused");
    // Some of what it takes stands on the cross street, not on the road widened.
    expect(taken.some((id) => state.buildings.firstSeg[id] !== west)).toBe(true);
  });

  it("counts a lot that runs across the end of a short widened stretch, and takes it on the tick", () => {
    const state = street();
    zone(state, "residential", 2, 0, 24, 4, "both");
    expect(fillAll(state).length).toBeGreaterThan(4);
    const seg = cellAt(state, 4300, 4591)?.segment as number;
    // About 20 m of the 192 m street.
    const taken = upgradeAndCheck(state, { segments: [seg], type: "avenue", sections: [[0.45, 0.55]] });
    if (!taken) expect.fail("the widening was refused");
    expect(taken.length).toBeGreaterThan(0);
    // At least one lot reaches past the stretch's ends, at x 4286.4 and 4305.6.
    expect(taken.some((id) => state.buildings.firstPlace[id] !== undefined)).toBe(true);
  });

  it("counts the buildings on a shore whose relaid cells would land on water, and takes them on the tick", () => {
    // Seed 2026's shore: north of this street is water (cells.test.ts).
    const state = credited(createState(SEED));
    ok(state, road([3620, 7220], [3780, 7220]));
    settle(state);
    ok(state, command("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 3622, z: 7220 }, to: { x: 3778, z: 7220 }, width: 120 }] }));
    settle(state);
    const ids = fillAll(state);
    const seg = cellAt(state, 3700, 7229)?.segment as number;
    const north = ids.filter((id) => state.buildings.firstSide[id] === 0);
    expect(north.length).toBeGreaterThan(0);
    const taken = upgradeAndCheck(state, { segments: [seg], type: "largeAvenue" }, true);
    if (!taken) expect.fail("the widening was refused");
    expect(taken).toEqual([...ids].sort((p, q) => p - q));
  });

  it("refuses over the cap, in the preview and the command, with the count", () => {
    const state = street();
    zone(state, "residential", 1, 0, 24, 4, "both");
    const ids = fillAll(state);
    const seg = cellAt(state, 4300, 4591)?.segment as number;
    const was = BUILDINGS_BALANCE.bulldozeMaxBuildings;
    (BUILDINGS_BALANCE as { bulldozeMaxBuildings: number }).bulldozeMaxBuildings = ids.length - 1;
    try {
      const seen = withEnds(state.roads, { segments: [seg], type: "avenue" });
      const reason = `This would take ${ids.length} buildings, and one change can take ${ids.length - 1}. Change a shorter stretch`;
      expect(previewUpgradeRoad(state, seen)).toEqual({ ok: false, reason });
      expect(submit(state, command("UpgradeRoad", seen))).toEqual({ ok: false, reason });
    } finally {
      (BUILDINGS_BALANCE as { bulldozeMaxBuildings: number }).bulldozeMaxBuildings = was;
    }
  });

  it("the preview's buildings are the ones the command removes, through random upgrades over a grown town, paused and running", () => {
    const state = credited(createState(SEED));
    for (const z of [4500, 4600, 4700]) ok(state, road([4150, z], [4650, z]));
    for (const x of [4200, 4400, 4600]) ok(state, road([x, 4450], [x, 4750]));
    settle(state);
    const zones = ["residential", "commercial", "office", "mixed"];
    const rng = seedRng(816);
    for (let i = 0; i < 6; i++) {
      const x = 4150 + nextInt(rng, 400);
      const z = 4450 + nextInt(rng, 250);
      ok(state, command("ZoneCells", { zone: zones[nextInt(rng, zones.length)], density: 1 + nextInt(rng, 3), rects: [{ from: { x, z }, to: { x: x + 200, z }, width: 120 }] }));
    }
    settle(state);
    fillAll(state);
    const types = ["street", "avenue", "largeAvenue", "oneWay", "oneWay3"];
    let applied = 0;
    let took = 0;
    for (let round = 0; round < 24; round++) {
      const segs = Array.from({ length: segmentIdLimit(state.roads) }, (_, s) => s).filter((s) => isSegment(state.roads, s));
      const seg = segs[nextInt(rng, segs.length)] as number;
      const from = nextInt(rng, 3) === 0 ? null : nextInt(rng, 60) / 100;
      const payload = { segments: [seg], type: types[nextInt(rng, types.length)] as string, ...(from === null ? {} : { sections: [[from, from + 0.1 + nextInt(rng, 30) / 100] as [number, number]] }) };
      const taken = upgradeAndCheck(state, payload, round % 2 === 0);
      if (taken) {
        applied++;
        took += taken.length;
      }
      // The grower builds again on the relaid cells.
      for (let i = 0; i < nextInt(rng, DAY); i++) step(state);
    }
    expect(applied).toBeGreaterThan(10);
    expect(took).toBeGreaterThan(0);
  });
});

/**
 * The commands behind fixtures/replay/roads-and-buildings.json, stepped
 * live, picking what to clear from the city as it is then, as a player
 * would. On seed 2026: p1 builds a street, zones R1 four deep along its
 * north side and p2 R1 three deep along its south side. Twelve days of
 * growth, then p2 runs a street south from x 4336, which splits the first
 * one under the houses across it and clears the houses in its way. p1
 * clears its lowest-numbered house on the north side with BulldozeBuilding,
 * then runs a street north from x 4280 through its houses. p2 bulldozes its
 * street. Six days on its undo is refused, since houses grew on the ground
 * meanwhile; p2 clears them and undoes. Twenty-four days. Until M3-07 the
 * south side was C1; a city with no residents now wants no shops.
 */
function playSession(): SimState {
  const state = credited(createState(SEED));
  let n = 0;
  const send = (type: string, payload: unknown, playerId = "p1") => {
    expect(submit(state, { seq: ++n, playerId, type, payload }), type).toEqual({ ok: true });
  };
  const until = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  send("BuildRoad", { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" });
  until(1);
  send("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4579 }, to: { x: 4390, z: 4579 }, width: 28 }] });
  send("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4617 }, to: { x: 4390, z: 4617 }, width: 20 }] }, "p2");
  until(12 * DAY);
  send("BuildRoad", { from: { x: 4336, z: 4600 }, to: { x: 4336, z: 4700 }, type: "street" }, "p2");
  until(13 * DAY);
  const north = live(state).filter((id) => state.buildings.firstSide[id] === 0 && state.buildings.zone[id] === 1);
  const house = north[0] as number;
  send("BulldozeBuilding", {
    buildings: [
      {
        id: house,
        segment: state.buildings.firstSeg[house],
        side: state.buildings.firstSide[house],
        place: state.buildings.firstPlace[house],
        builtAt: state.buildings.builtAt[house],
      },
    ],
  });
  until(14 * DAY);
  send("BuildRoad", { from: { x: 4280, z: 4500 }, to: { x: 4280, z: 4600 }, type: "street" });
  until(16 * DAY);
  send("BulldozeRoad", withEnds(state.roads, { segments: [cellAt(state, 4343, 4680)?.segment as number] }), "p2");
  until(22 * DAY);
  // Houses grew on the cells where the street was, so the undo would clear
  // them, and it is refused (M2 review, #147). p2 clears them and undoes.
  expect(submit(state, { seq: ++n, playerId: "p2", type: "Undo", payload: {} }).ok).toBe(false);
  const half = halfWidth("street");
  const inTheWay = live(state).filter((id) => {
    const [lo, hi] = xRange(state, id);
    return lo < 4336 + half && hi > 4336 - half && (buildingInfo(state, id)?.corners?.[1] ?? 0) > 4600;
  });
  expect(inTheWay.length).toBeGreaterThan(0);
  const b = state.buildings;
  send("BulldozeBuilding", { buildings: inTheWay.map((id) => ({ id, segment: b.firstSeg[id], side: b.firstSide[id], place: b.firstPlace[id], builtAt: b.builtAt[id] })) }, "p2");
  until(22 * DAY + 1);
  send("Undo", {}, "p2");
  until(24 * DAY);
  return state;
}

const fixture = fixtureJson as ReplayFixture;

describe("replay fixture roads-and-buildings", () => {
  it("replays to its recorded hash", () => {
    const state = expectReplay(fixture);
    expect(state.log).toEqual(fixture.log);
    expectSound(state);
  });

  it("matches the same commands stepped live", () => {
    const state = playSession();
    expect(state.log).toEqual(fixture.log);
    expect(hashState(state)).toBe(fixture.hash);
  });

  it("builds, grows and clears along the way", () => {
    const at = (tick: number) => replay(fixture.seed, fixture.log, tick);
    const count = (s: SimState) => live(s).length;
    // Side 0 is the north side of the first street, side 1 the south.
    const bySide = (s: SimState, side: number) => live(s).filter((id) => s.buildings.firstSide[id] === side).length;
    // Grown on both sides by day 12.
    const grown = at(1200);
    expect(bySide(grown, 0)).toBeGreaterThan(0);
    expect(bySide(grown, 1)).toBeGreaterThan(0);
    // The street south clears houses on its side, and the houses across the split stand.
    const split = at(1201);
    expect(bySide(split, 1)).toBeLessThan(bySide(grown, 1));
    expect(bySide(split, 0)).toBe(bySide(grown, 0));
    // BulldozeBuilding clears one house.
    expect(count(at(1301))).toBe(count(at(1300)) - 1);
    // The street north clears houses.
    expect(bySide(at(1401), 0)).toBeLessThan(bySide(at(1400), 0));
    // The undo of the bulldoze waits for the houses on its ground to be cleared (M2 review, #147).
    expect(count(at(2201))).toBeLessThan(count(at(2200)));
    expect(fixture.log.filter((e) => e.type === "Undo").map((e) => e.tick)).toEqual([2201]);
  });

  /** Replays the fixture, saving and loading the city at `at` and stepping on from the copy. */
  function replaySavedAt(at: number): SimState {
    let state = credited(createState(fixture.seed));
    let next = 0;
    while (state.tick < fixture.untilTick) {
      if (state.tick === at && state.log.length === next) {
        state = deserialize(serialize(state)).state;
        at = -1;
      }
      for (let e = fixture.log[next]; e && e.tick <= state.tick; e = fixture.log[++next]) enqueue(state, e);
      step(state);
    }
    return state;
  }

  it.each([600, 1201, 1350, 1601, 2100, 2201])("hashes the same saved and loaded at tick %d", (at) => {
    expect(hashState(replaySavedAt(at))).toBe(fixture.hash);
  });

  it("gives the same hash replayed twice", () => {
    expect(runFixture(fixture).hash).toBe(runFixture(fixture).hash);
  });
});

describe("a client's copy", () => {
  /** A copy of `state` that follows it by deltas, as the mirror does. */
  function follow(state: SimState): { copy: SimState; sync: () => void } {
    const copy = deserialize(serialize(state)).state;
    prepareDerived(copy);
    recordRoadChanges(state.roads);
    recordCellChanges(state);
    recordBuildingChanges(state);
    // Asked about buildings, so it keeps its building index.
    buildingIndexSets(copy);
    const sync = () => {
      const changes = drainRoadChanges(state.roads);
      const roads = changes ? encodeRoadDelta(state.roads, changes) : null;
      if (roads) expect(typeof applyRoadDelta(copy.roads, roads)).not.toBe("string");
      const cells = drainCellDelta(state);
      if (roads || cells) expect(typeof applyCellDelta(copy, cells, roads ? [...roads.segIds] : [])).not.toBe("string");
      const buildings = drainBuildingDelta(state);
      if (buildings) expect(typeof applyBuildingDelta(copy, buildings)).not.toBe("string");
    };
    return { copy, sync };
  }

  it("keeps its building index right through a reverse, a split and a bulldoze", () => {
    const state = credited(createState(SEED));
    ok(state, road([4200, 4600], [4304, 4600], "oneWay"));
    ok(state, road([4304, 4600], [4392, 4600], "oneWay"));
    zone(state, "residential", 1, 0, 24, 4, "both");
    fill(state);
    const { copy, sync } = follow(state);
    const check = () => {
      sync();
      expect(rows(copy)).toEqual(rows(state));
      const { kept, fresh } = buildingIndexSets(copy);
      expect(Array.from(kept.cells)).toEqual(Array.from(fresh.cells));
      expect(kept.chunks).toEqual(fresh.chunks);
      expect(Array.from(kept.cells)).toEqual(Array.from(buildingIndexSets(state).kept.cells));
      expect(kept.sums).toEqual(fresh.sums);
      expect(kept.sums).toEqual(buildingIndexSets(state).kept.sums);
      expectSameGrid(kept.pollution, fresh.pollution);
    };
    ok(state, command("UpgradeRoad", { segments: [cellAt(state, 4350, 4591)?.segment as number], type: "oneWay" }));
    check();
    ok(state, road([4256, 4600], [4256, 4700]));
    check();
    ok(state, command("BulldozeRoad", { segments: [cellAt(state, 4230, 4591)?.segment as number] }));
    check();
  });
});

describe("undo of a bulldoze over ground built on since (M2 review, #147)", () => {
  /** p1's street at z 4600, bulldozed by p1, and p2's street 32 m north of it, inside the ground the first one's cells held. */
  function bulldozedThenBuiltBeside(): SimState {
    const state = street();
    const seg = cellAt(state, 4300, 4591)?.segment as number;
    ok(state, command("BulldozeRoad", withEnds(state.roads, { segments: [seg] })));
    ok(state, command("BuildRoad", { from: { x: 4200, z: 4568 }, to: { x: 4392, z: 4568 }, type: "street" }, "p2"));
    while (!cellsSettled(state)) step(state);
    return state;
  }

  it("is refused when buildings stand on ground the street would take back", () => {
    const state = bulldozedThenBuiltBeside();
    // p2 zones the south side of its street, over where the first street and its cells were.
    ok(state, command("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4597 }, to: { x: 4390, z: 4597 }, width: 46 }] }, "p2"));
    const until = state.tick + 20 * DAY;
    while (state.tick < until && live(state).length === 0) step(state);
    expect(live(state).length).toBeGreaterThan(0);
    const before = hashState(state);
    expect(submit(state, command("Undo", {}))).toEqual({ ok: false, reason: "Cannot undo: buildings now stand on ground that road would take back" });
    expect(hashState(state)).toBe(before);
    // Once p2's buildings there are cleared, the undo goes through.
    const b = state.buildings;
    const seen = live(state).map((id) => ({ id, segment: b.firstSeg[id], side: b.firstSide[id], place: b.firstPlace[id], builtAt: b.builtAt[id] }));
    ok(state, command("BulldozeBuilding", { buildings: seen }, "p2"));
    ok(state, command("Undo", {}));
    expectSound(state);
  });

  it("goes through when only empty ground, or zoning, lies there", () => {
    const state = bulldozedThenBuiltBeside();
    ok(state, command("Undo", {}));
    expect(cellAt(state, 4300, 4591)).not.toBeNull();
    expectSound(state);
  });

  it("is held, not refused, while a change of roads settles, and checked once the cells settle", () => {
    const state = bulldozedThenBuiltBeside();
    ok(state, command("BuildRoadGrid", { origin: { x: 4104, z: 4704 }, along: { x: 4680, z: 4704 }, across: { x: 4104, z: 4992 }, depth: 84, width: 84, type: "street" }, "p2"));
    expect(cellsSettled(state)).toBe(false);
    const undo = command("Undo", {});
    expect(submit(state, undo)).toEqual({ ok: true });
    step(state);
    expect(state.pending.map((c) => c.seq)).toEqual([undo.seq]);
    while (state.pending.length > 0) step(state);
    expect(state.log.at(-1)?.seq).toBe(undo.seq);
    expect(state.log.at(-1)?.tick).toBe(state.cellsReadyAt);
  });
});

describe("undo of a narrowing over ground built on since (M2 review, #147)", () => {
  it("is refused when the road's wider cells would take back ground a tower now stands on", () => {
    const state = credited(createState(SEED));
    ok(state, road([4200, 4600], [4392, 4600], "avenue"));
    // p2's street 108 m north: the avenue's deepest cells overlap its sixth row, and win it, being older.
    ok(state, command("BuildRoad", { from: { x: 4200, z: 4492 }, to: { x: 4392, z: 4492 }, type: "street" }, "p2"));
    const seg = cellAt(state, 4300, 4591)?.segment as number;
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: [seg], type: "street" })));
    while (!cellsSettled(state)) step(state);
    // A street's cells stop 4 m nearer: p2's sixth row is free, and p2 zones it R3.
    ok(state, command("ZoneCells", { zone: "residential", density: 3, rects: [{ from: { x: 4202, z: 4521 }, to: { x: 4390, z: 4521 }, width: 46 }] }, "p2"));
    const deep = (s: SimState) => live(s).filter((id) => (s.buildings.depth[id] ?? 0) === 6);
    const until = state.tick + 60 * DAY;
    while (state.tick < until && deep(state).length === 0) step(state);
    expect(deep(state).length).toBeGreaterThan(0);
    expect(submit(state, command("Undo", {}))).toEqual({ ok: false, reason: "Cannot undo: buildings now stand on ground that road would take back" });
  });
});

describe("undo of a road buildings stand on (#369)", () => {
  const STANDS_ON = { ok: false, reason: "Cannot undo: buildings stand on that road" };
  const ref = (s: SimState, id: number) => {
    const b = s.buildings;
    return { id, segment: b.firstSeg[id], side: b.firstSide[id], place: b.firstPlace[id], builtAt: b.builtAt[id] };
  };
  /** Steps until houses stand, at most 20 game days. */
  function grow(state: SimState): void {
    const until = state.tick + 20 * DAY;
    while (state.tick < until && live(state).length === 0) step(state);
    expect(live(state).length).toBeGreaterThan(0);
  }

  it("is refused while houses grown on the street stand, and goes through once they are bulldozed", () => {
    const state = street();
    zone(state, "residential", 1, 0, 24, 3, "both");
    grow(state);
    // The zone stroke is newest and comes back without touching the houses.
    const houses = live(state);
    ok(state, command("Undo", {}));
    expect(live(state)).toEqual(houses);
    const records = state.undo.length;
    const before = hashState(state);
    expect(submit(state, command("Undo", {}))).toEqual(STANDS_ON);
    expect(hashState(state)).toBe(before);
    expect(state.undo.length).toBe(records);
    ok(state, command("BulldozeBuilding", { buildings: live(state).map((id) => ref(state, id)) }));
    ok(state, command("Undo", {}));
    expect(cellAt(state, 4300, 4591)).toBeNull();
    expect(state.undo.length).toBe(0);
    expectSound(state);
  });

  it("counts vacant and abandoned buildings", () => {
    const state = street();
    zone(state, "residential", 1, 0, 24, 3, "north");
    const ids = fill(state);
    expect(ids.length).toBeGreaterThan(0);
    // Only the street's record is left; every building on it empty.
    ok(state, command("Undo", {}));
    for (const id of ids) {
      state.buildings.residents[id] = 0;
      state.buildings.flags[id] = (state.buildings.flags[id] ?? 0) | BUILDING_VACANT | BUILDING_ABANDONED;
    }
    expect(submit(state, command("Undo", {}))).toEqual(STANDS_ON);
  });

  it("is refused to one player when another's houses stand on their street", () => {
    const state = street();
    // p2 zones along p1's street and houses grow.
    ok(state, command("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4580 }, to: { x: 4390, z: 4580 }, width: 26 }] }, "p2"));
    grow(state);
    const before = hashState(state);
    expect(submit(state, command("Undo", {}))).toEqual(STANDS_ON);
    expect(hashState(state)).toBe(before);
    ok(state, command("BulldozeBuilding", { buildings: live(state).map((id) => ref(state, id)) }, "p2"));
    ok(state, command("Undo", {}));
    expectSound(state);
  });

  it("is refused for a widening that took buildings, and goes through for one that took none (M5.6-05)", () => {
    const state = street();
    zone(state, "residential", 1, 0, 24, 3, "north");
    expect(fill(state).length).toBeGreaterThan(0);
    const seg = cellAt(state, 4300, 4591)?.segment as number;
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: [seg], type: "avenue" })));
    expect(live(state)).toEqual([]);
    while (!cellsSettled(state)) step(state);
    expect(submit(state, command("Undo", {}))).toMatchObject({ ok: false, reason: expect.stringContaining("buildings never come back") });
    // A bare street widened and taken back.
    ok(state, road([4200, 4800], [4392, 4800]));
    const bare = cellAt(state, 4300, 4791)?.segment as number;
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: [bare], type: "avenue" })));
    while (!cellsSettled(state)) step(state);
    ok(state, command("Undo", {}));
    while (!cellsSettled(state)) step(state);
    expect(segmentTypeId(state.roads, bare)).toBe("street");
    expectSound(state);
  });

  it("goes through for an upgrade or a bulldoze of a section: the street comes back whole and keeps its buildings", () => {
    const state = street();
    // Houses short of the street's east end, so the bulldozed stretch takes none: one that took any could not be undone (M4-09).
    zone(state, "residential", 1, 0, 18, 3, "north");
    expect(fill(state).length).toBeGreaterThan(0);
    for (const type of ["UpgradeRoad", "BulldozeRoad"]) {
      const seg = cellAt(state, 4300, 4591)?.segment as number;
      // Past the houses: a widening takes every building beside its stretch (M5.6-05), and one that took any could not be undone.
      const payload = type === "UpgradeRoad" ? { segments: [seg], type: "avenue", sections: [[0.85, 1]] } : { segments: [seg], sections: [[0.9, 1]] };
      const preview = type === "BulldozeRoad" ? previewBulldozeRoad(state, withEnds(state.roads, payload)) : previewUpgradeRoad(state, withEnds(state.roads, payload));
      expect(preview.ok && preview.clears.ids).toEqual([]);
      ok(state, command(type, withEnds(state.roads, payload)));
      while (!cellsSettled(state)) step(state);
      const kept = live(state);
      expect(kept.length).toBeGreaterThan(0);
      // The command split the street: the undo removes the pieces and puts the street back.
      expect(state.undo.at(-1)?.ops.some((op) => op.op === "addSeg")).toBe(true);
      ok(state, command("Undo", {}));
      while (!cellsSettled(state)) step(state);
      expect(live(state)).toEqual(kept);
      expectSound(state);
    }
  });

  it("goes through for a road that crossed a built street: the street's pieces join again and keep their buildings", () => {
    const state = street();
    zone(state, "residential", 1, 0, 24, 3, "north");
    const ids = fill(state);
    expect(ids.length).toBeGreaterThan(0);
    // Only the street's record is p1's; p2's crossing road splits the street.
    ok(state, command("Undo", {}));
    ok(state, command("BuildRoad", { from: { x: 4296, z: 4700 }, to: { x: 4296, z: 4600 }, type: "street" }, "p2"));
    while (!cellsSettled(state)) step(state);
    const kept = live(state);
    expect(kept.length).toBeGreaterThan(0);
    ok(state, command("Undo", {}, "p2"));
    while (!cellsSettled(state)) step(state);
    expect(live(state)).toEqual(kept);
    expectSound(state);
  });
});
