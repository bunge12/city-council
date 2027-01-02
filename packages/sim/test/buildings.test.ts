import { describe, expect, it } from "vitest";
import {
  BUILDINGS_BALANCE,
  BUILDING_TYPES,
  CELL_LEFT,
  CELL_OPEN,
  NO_BUILDING,
  ROAD_TYPES,
  ZONING_BALANCE,
  applyBuildingDelta,
  buildingInfo,
  buildingOnSlot,
  buildingsInChunk,
  cellAt,
  cellSlot,
  cellStatuses,
  checkBuildingsBalance,
  createState,
  deserialize,
  drainBuildingDelta,
  drainCellDelta,
  drainRoadChanges,
  findLot,
  hashState,
  isBuilding,
  readBuilding,
  recordBuildingChanges,
  recordCellChanges,
  recordRoadChanges,
  serialize,
  step,
  submit,
  type CellRef,
  type Command,
  type Lot,
  type SimState,
  applyStatsDelta,
  encodeStatsDelta,
} from "../src/index";
import buildingsJson from "../balance/buildings.json";
import { BUILDING_ARRAYS, addBuilding, removeBuilding, removeBuildings } from "../src/buildings/buildings";
import { candidateSets, frontsWaiting, noteFrontColumns } from "../src/buildings/candidates";
import { buildingsOnSlots, cellBuildings, segmentBuildings } from "../src/buildings/where";
import { CELL_KEY_STRIDE } from "../src/zoning/cell-changes";
import { nextInt, seedRng } from "../src/rng";
import { cloneState } from "../src/state";
import { nextColumn, syncCells } from "../src/zoning/cell-index";
import { fromLocal, localIndex } from "../src/zoning/cells";
import { credited } from "./credited";

// M2-09: buildings in state, building types and the lot finder.

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000)
// (build-road.test.ts).
const SEED = 2026;
const CELL = ZONING_BALANCE.cellSize;
const DEPTH = ZONING_BALANCE.zoneDepthCells;
const typeId = (index: number) => BUILDING_TYPES[index]?.id;

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}
function ok(state: SimState, c: Command): void {
  expect(submit(state, c), c.type).toEqual({ ok: true });
  step(state);
  // A command that reads the cells waits while a change of roads settles.
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${c.type} should apply`).toBe(c.seq);
}
const road = (from: [number, number], to: [number, number], extra: Record<string, unknown> = {}) =>
  command("BuildRoad", { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type: "street", ...extra });

/** A street running east from (4200, 4600) for 24 cells. Its left strip is north of it, from z 4595 back to 4547. */
function street(): SimState {
  const state = credited(createState(SEED));
  ok(state, road([4200, 4600], [4392, 4600]));
  return state;
}

/** The centre of the cell at place `p` along x from 4200 and `k` deep in the north strip of `street`. */
const north = (p: number, k: number): [number, number] => [4200 + CELL * p + CELL / 2, 4595 - CELL * k - CELL / 2];

/**
 * Zones the north strip of `street` from place `p0` for `w` places, `d`
 * cells deep, with one ZoneCells command.
 */
function zoneNorth(state: SimState, zone: string, density: number, p0: number, w: number, d: number): void {
  const [x0, zMid0] = north(p0, 0);
  const [x1] = north(p0 + w - 1, 0);
  const z = zMid0 - (CELL * (d - 1)) / 2;
  ok(
    state,
    command("ZoneCells", {
      zone,
      density,
      rects: [{ from: { x: x0 - 2, z }, to: { x: x1 + 2, z }, width: CELL * (d - 1) + 4 }],
    }),
  );
}

/** The cell whose ground holds the point. */
function refAt(state: SimState, [x, z]: [number, number]): CellRef {
  const cell = cellAt(state, x, z);
  if (!cell) throw new Error(`no cell at ${x}, ${z}`);
  return { segment: cell.segment, side: cell.side, place: cell.place, depth: cell.depth };
}

function lotAt(state: SimState, at: [number, number]): Lot {
  const result = findLot(state, refAt(state, at));
  if (!result.ok) throw new Error(`no lot: ${result.reason}`);
  return result.lot;
}

/** Adds the building a lot fits, with the type's low residents. */
function build(state: SimState, lot: Lot, variant = 0): number {
  const type = BUILDING_TYPES[lot.type];
  if (!type) throw new Error("no such type");
  return addBuilding(state, { ...lot, residents: type.residents[0], variant });
}

describe("building types", () => {
  it("are all well formed in the balance file", () => {
    expect(checkBuildingsBalance(buildingsJson)).toEqual([]);
    expect(BUILDINGS_BALANCE.types.length).toBe(BUILDING_TYPES.length);
  });

  it("refuse a type missing any field", () => {
    for (const field of ["id", "name", "zone", "density", "width", "depth", "residents", "jobsPerCell"]) {
      const types = buildingsJson.types.map((t, i) => (i === 3 ? Object.fromEntries(Object.entries(t).filter(([key]) => key !== field)) : t));
      const errors = checkBuildingsBalance({ ...buildingsJson, types });
      expect(errors.some((e) => e.includes(`types[3].${field} is missing`)), field).toBe(true);
    }
  });

  it("refuse two types of one zone and density that take the same lot shape", () => {
    const types = buildingsJson.types.map((t) => ({ ...t }));
    // Plexes reach down to 2 x 4, which single family homes take.
    const plex = types.findIndex((t) => t.id === "plex");
    types[plex] = { ...(types[plex] as (typeof types)[number]), width: [2, 3] };
    const errors = checkBuildingsBalance({ ...buildingsJson, types });
    expect(errors.some((e) => /"plex" and "single-family-home" both take a 2 x \d lot/.test(e))).toBe(true);
    // The same shape in another density is fine.
    const other = buildingsJson.types.map((t) => (t.id === "plex" ? { ...t, density: 2, width: [6, 6], depth: [6, 6] } : t));
    expect(checkBuildingsBalance({ ...buildingsJson, types: other })).toEqual([]);
  });

  it("refuse unknown zones and densities, and lots past the size limits", () => {
    const bad = (patch: Record<string, unknown>) => checkBuildingsBalance({ ...buildingsJson, types: [{ ...buildingsJson.types[0], ...patch }] });
    expect(bad({ zone: "farm" })).toEqual([expect.stringMatching(/zone "farm" is not a zone/)]);
    expect(bad({ density: 4 })).toEqual([expect.stringMatching(/density 4 is not a density/)]);
    expect(bad({ width: [1, BUILDINGS_BALANCE.maxLotWidth + 1] })).toEqual([expect.stringMatching(/width/)]);
    expect(bad({ depth: [0, 2] })).toEqual([expect.stringMatching(/depth/)]);
    expect(bad({ depth: [3, DEPTH + 1] })).toEqual([expect.stringMatching(/depth/)]);
    expect(bad({ residents: [4, 1] })).toEqual([expect.stringMatching(/residents/)]);
  });

  it("give three or four types to every density of commercial, office, industrial and mixed, as proposals", () => {
    for (const zone of ["commercial", "office", "industrial", "mixed"]) {
      for (const density of [1, 2, 3]) {
        // Through-lot types (M2-14) come on top, on lots no strip holds alone.
        // Materials plants (M5.7-05) grow on the same lots as factories, so they are counted apart, below.
        const types = BUILDING_TYPES.filter((t) => t.zone === zone && t.density === density && !t.throughLot && t.makes !== "materials");
        expect(types.length, `${zone} ${density}`).toBeGreaterThanOrEqual(3);
        expect(types.length, `${zone} ${density}`).toBeLessThanOrEqual(4);
        expect(types.every((t) => t.proposal === true)).toBe(true);
      }
    }
    // The six housing types are the PRD's, not proposals.
    expect(BUILDING_TYPES.filter((t) => t.zone === "residential").map((t) => [t.id, t.proposal ?? false])).toEqual([
      ["single-family-home", false],
      ["plex", false],
      ["townhomes", false],
      ["apartments", false],
      ["low-tower", false],
      ["high-tower", false],
    ]);
  });
});

describe("the chain (M5.7-05)", () => {
  const industrial = BUILDING_TYPES.filter((t) => t.zone === "industrial");
  /** The lot shapes, as "width x depth", the types `types` take at `density`, through-lots apart. */
  const shapes = (types: readonly (typeof BUILDING_TYPES)[number][], density: number, through: boolean): Set<string> => {
    const out = new Set<string>();
    for (const t of types) {
      if (t.density !== density || (t.throughLot ?? false) !== through) continue;
      for (let w = t.width[0]; w <= t.width[1]; w++) for (let d = t.depth[0]; d <= t.depth[1]; d++) out.add(`${w} x ${d}`);
    }
    return out;
  };

  it("gives every industrial type a kind, a shop or mixed building goods to take, and homes and offices nothing", () => {
    for (const t of BUILDING_TYPES) {
      if (t.zone === "industrial") {
        expect(["materials", "goods"], t.id).toContain(t.makes);
        expect(t.takes, t.id).toBe(t.makes === "goods" ? "materials" : undefined);
      } else if (t.zone === "commercial" || t.zone === "mixed") {
        expect([t.makes, t.takes], t.id).toEqual([undefined, "goods"]);
      } else {
        expect([t.makes, t.takes], t.id).toEqual([undefined, undefined]);
      }
    }
  });

  it("keeps the eleven industrial types a saved city may hold factories, and appends the plants after them", () => {
    const before = ["workshop", "yard-depot", "small-factory", "light-industrial-unit", "warehouse", "medium-factory", "tank-farm", "processing-plant", "large-factory", "distribution-centre", "heavy-plant"];
    expect(industrial.filter((t) => t.makes === "goods").map((t) => t.id)).toEqual(before);
    const lastFactory = Math.max(...industrial.filter((t) => t.makes === "goods").map((t) => t.index));
    // The last type before M5.7 is the heavy plant, at 47: a building stores its type by its place.
    expect(lastFactory).toBe(47);
    for (const t of industrial.filter((p) => p.makes === "materials")) expect(t.index, t.id).toBeGreaterThan(lastFactory);
  });

  it("gives every density a plant and a factory, a plant for every lot a factory takes, and plant jobs in the factories' range", () => {
    for (const density of [1, 2, 3]) {
      const factories = industrial.filter((t) => t.makes === "goods" && t.density === density);
      const plants = industrial.filter((t) => t.makes === "materials" && t.density === density);
      expect(factories.length, `I${density}`).toBeGreaterThan(0);
      expect(plants.length, `I${density}`).toBeGreaterThan(0);
      for (const through of [false, true]) {
        const plantShapes = shapes(plants, density, through);
        for (const shape of shapes(factories, density, through)) expect(plantShapes.has(shape), `I${density} ${shape}${through ? " through" : ""}`).toBe(true);
      }
      const rates = factories.map((t) => t.jobsPerCell);
      for (const t of plants) {
        expect(t.jobsPerCell, t.id).toBeGreaterThanOrEqual(Math.min(...rates));
        expect(t.jobsPerCell, t.id).toBeLessThanOrEqual(Math.max(...rates));
        expect(t.proposal, t.id).toBe(true);
      }
    }
    expect(BUILDINGS_BALANCE.industryKindMargin).toBe(0.1);
  });

  it("lets a plant take a factory's lot shape, but not two types of one kind", () => {
    const types = buildingsJson.types.map((t) => ({ ...t }));
    const sawmill = types.findIndex((t) => t.id === "sawmill");
    expect(checkBuildingsBalance({ ...buildingsJson, types })).toEqual([]);
    // The gravel yard takes 1 to 2 wide; a sawmill reaching down to 2 wide meets it.
    types[sawmill] = { ...(types[sawmill] as (typeof types)[number]), width: [2, 4] };
    const errors = checkBuildingsBalance({ ...buildingsJson, types });
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(e).toMatch(/"sawmill" and "gravel-yard" both take a 2 x \d lot in industrial density 1 and make materials/);
  });

  it("refuses an industrial type with no kind, a factory taking nothing, a plant taking something, and a home in the chain", () => {
    const patched = (id: string, patch: Record<string, unknown>, drop: string[] = []) => {
      const types = buildingsJson.types.map((t) => (t.id === id ? Object.fromEntries(Object.entries({ ...t, ...patch }).filter(([k]) => !drop.includes(k))) : t));
      return checkBuildingsBalance({ ...buildingsJson, types });
    };
    expect(patched("workshop", {}, ["makes", "takes"])).toEqual([expect.stringMatching(/industrial and must say what it makes/)]);
    expect(patched("workshop", {}, ["takes"])).toEqual([expect.stringMatching(/makes goods and must take materials/)]);
    expect(patched("sawmill", { takes: "goods" })).toEqual([expect.stringMatching(/makes materials and takes in nothing/)]);
    expect(patched("sawmill", { makes: "steel" })).toEqual([expect.stringMatching(/makes must be one of materials, goods/)]);
    expect(patched("corner-store", {}, ["takes"])).toEqual([expect.stringMatching(/commercial and must take goods/)]);
    expect(patched("apartments", { takes: "goods" })).toEqual([expect.stringMatching(/outside the chain/)]);
    expect(checkBuildingsBalance({ ...buildingsJson, industryKindMargin: 1.5 })).toEqual(["industryKindMargin must be a number from 0 to 1"]);
  });
});

describe("the lot finder", () => {
  // Each row of the PRD's housing table, at its smallest and its largest lot.
  const rows: [string, number, number, number][] = [];
  const add = (id: string, density: number, [w0, w1]: number[], [d0, d1]: number[]) => {
    rows.push([id, density, w0 as number, d0 as number], [id, density, w1 as number, d1 as number]);
  };
  add("single-family-home", 1, [1, 2], [2, 4]);
  add("plex", 1, [3, 3], [3, 5]);
  add("townhomes", 2, [1, 5], [2, 3]);
  add("apartments", 2, [3, 4], [4, 6]);
  add("low-tower", 3, [4, 4], [4, 6]);
  add("high-tower", 3, [5, 6], [5, 6]);

  it.each(rows)("gives a %s on a lot zoned R%d, %d wide and %d deep", (id, density, w, d) => {
    const state = street();
    zoneNorth(state, "residential", density, 4, w, d);
    // From the cell at the road at either end of the lot, and its far corner.
    for (const [p, k] of [
      [4, 0],
      [4 + w - 1, 0],
      [4 + w - 1, d - 1],
    ] as const) {
      const lot = lotAt(state, north(p, k));
      expect(typeId(lot.type)).toBe(id);
      expect([lot.width, lot.depth]).toEqual([w, d]);
    }
  });

  it("gives townhomes on a shallow R2 strip and apartments on a deep one", () => {
    const shallow = street();
    zoneNorth(shallow, "residential", 2, 0, 24, 3);
    const town = lotAt(shallow, north(10, 0));
    expect(typeId(town.type)).toBe("townhomes");
    expect([town.width, town.depth]).toEqual([5, 3]);

    const deep = street();
    zoneNorth(deep, "residential", 2, 0, 24, 6);
    const flats = lotAt(deep, north(10, 0));
    expect(typeId(flats.type)).toBe("apartments");
    expect([flats.width, flats.depth]).toEqual([4, 6]);
  });

  it("gives a wide R1 lot a plex and a narrow one a house", () => {
    const wide = street();
    zoneNorth(wide, "residential", 1, 0, 24, 6);
    expect(typeId(lotAt(wide, north(8, 0)).type)).toBe("plex");
    const narrow = street();
    zoneNorth(narrow, "residential", 1, 8, 2, 6);
    const house = lotAt(narrow, north(8, 0));
    expect(typeId(house.type)).toBe("single-family-home");
    expect([house.width, house.depth]).toEqual([2, 4]);
  });

  it("finds nothing on an R3 lot of 3 x 6, and says why", () => {
    const state = street();
    zoneNorth(state, "residential", 3, 4, 3, 6);
    // From the road, and from the back, where only a lot 6 deep holds the cell.
    for (const [at, depth] of [
      [north(4, 0), 4],
      [north(6, 5), 6],
    ] as const) {
      expect(findLot(state, refAt(state, at))).toEqual({
        ok: false,
        problem: "too-narrow",
        reason: `R3 needs a lot at least 4 wide and ${depth} deep; the zoned ground here is 3 wide`,
        need: { width: 4, depth },
        room: { width: 3, depth: 6 },
      });
    }
  });

  it("says when the zoned ground is too shallow", () => {
    const state = street();
    zoneNorth(state, "residential", 3, 4, 8, 3);
    const result = findLot(state, refAt(state, north(6, 0)));
    expect(result.ok === false && result.problem).toBe("too-shallow");
    expect(result.ok === false && result.reason).toBe("R3 needs a lot at least 4 wide and 4 deep; the zoned ground here is 3 deep");
  });

  it("says when a cell is further back than any type of its zone reaches", () => {
    const state = street();
    zoneNorth(state, "commercial", 1, 0, 24, 6);
    // No C1 type is deeper than 4, so the 5th and 6th rows never build.
    for (const k of [4, 5]) {
      expect(findLot(state, refAt(state, north(8, k)))).toEqual({
        ok: false,
        problem: "too-deep",
        reason: `No C1 building reaches ${k + 1} cells back from the road; the deepest lot is 4`,
      });
    }
    expect(findLot(state, refAt(state, north(8, 3))).ok).toBe(true);
  });

  it("counts only the types that reach a deep cell in what it says is needed", () => {
    const state = street();
    // R2 two wide and six deep: apartments reach the 5th row but need 3 wide.
    zoneNorth(state, "residential", 2, 4, 2, 6);
    expect(findLot(state, refAt(state, north(4, 4)))).toEqual({
      ok: false,
      problem: "too-narrow",
      reason: "R2 needs a lot at least 3 wide and 5 deep; the zoned ground here is 2 wide",
      need: { width: 3, depth: 5 },
      room: { width: 2, depth: 6 },
    });
    // From the road the same ground takes townhomes.
    expect(typeId(lotAt(state, north(4, 0)).type)).toBe("townhomes");
  });

  it("refuses to add a building over another, or on ground not zoned for it", () => {
    const state = street();
    zoneNorth(state, "residential", 2, 0, 8, 6);
    const lot = lotAt(state, north(0, 0));
    build(state, lot);
    expect(() => build(state, lot)).toThrow(/has a building/);
    expect(() => build(state, { ...lot, firstPlace: 2 })).toThrow(/has a building/);
    const house = BUILDING_TYPES.findIndex((t) => t.id === "single-family-home");
    expect(() => build(state, { ...lot, type: house, firstPlace: 5, width: 1, depth: 2 })).toThrow(/not zoned for it/);
    expect(() => build(state, { ...lot, firstPlace: 22, width: 4 })).toThrow(/strip ends|not zoned/);
    expect(state.buildings.flags).toHaveLength(1);
  });

  it("refuses a cell that does not exist, is unzoned, blocked, built on or cut off from the road", () => {
    const state = street();
    const ref = refAt(state, north(4, 0));
    expect(findLot(state, { ...ref, place: 999 })).toMatchObject({ ok: false, problem: "no-cell" });
    expect(findLot(state, ref)).toMatchObject({ ok: false, problem: "unzoned" });
    zoneNorth(state, "residential", 1, 0, 24, 6);
    // A street across the strip blocks the cells under it.
    ok(state, road([4300, 4600], [4300, 4520]));
    expect(findLot(state, refAt(state, [4300, 4580]))).toMatchObject({ ok: false, problem: "blocked" });
    const lot = lotAt(state, north(2, 0));
    build(state, lot);
    expect(findLot(state, refAt(state, north(2, 0)))).toMatchObject({ ok: false, problem: "built", reason: "A building stands here" });
    // A cell behind a built one is cut off from the road.
    expect(findLot(state, refAt(state, north(lot.firstPlace, lot.depth)))).toMatchObject({ ok: false, problem: "off-road" });
  });

  it("fits a lot beside a building, never over it", () => {
    const state = street();
    zoneNorth(state, "residential", 2, 0, 9, 6);
    const first = lotAt(state, north(0, 0));
    expect([first.firstPlace, first.width, first.depth]).toEqual([0, 4, 6]);
    build(state, first);
    // Five places are left: room for apartments of four. Of the lots that
    // hold the cell asked about, the one that starts first along the strip.
    expect(lotAt(state, north(8, 0)).firstPlace).toBe(5);
    const second = lotAt(state, north(4, 0));
    expect(typeId(second.type)).toBe("apartments");
    expect([second.firstPlace, second.width]).toEqual([4, 4]);
    build(state, second);
    // One place is left: one townhome.
    const last = lotAt(state, north(8, 0));
    expect(typeId(last.type)).toBe("townhomes");
    expect([last.firstPlace, last.width, last.depth]).toEqual([8, 1, 3]);
  });

  it("runs a lot across a T-junction on the far side of the street", () => {
    const state = street();
    // A street from the south side meets it at x 4296, which splits it.
    ok(state, road([4296, 4600], [4296, 4700]));
    zoneNorth(state, "residential", 3, 9, 6, 6);
    const lot = lotAt(state, north(9, 0));
    expect(typeId(lot.type)).toBe("high-tower");
    expect([lot.width, lot.depth]).toEqual([6, 6]);
    // Its columns are on both pieces.
    const index = syncCells(state);
    const segs = new Set<number>([lot.firstSeg]);
    let col: ReturnType<typeof nextColumn> = { seg: lot.firstSeg, side: lot.firstSide, place: lot.firstPlace, dir: lot.dir };
    for (let i = 1; i < lot.width; i++) {
      col = col && nextColumn(index, col);
      if (col) segs.add(col.seg);
    }
    expect(segs.size).toBe(2);
    const id = build(state, lot);
    // Every cell of it says so, on both pieces.
    for (let p = 9; p < 15; p++) {
      for (let k = 0; k < 6; k++) {
        const cell = cellAt(state, ...north(p, k));
        expect(cell && buildingOnSlot(state, cell.index), `${p}, ${k}`).toBe(id);
      }
    }
    expect(buildingOnSlot(state, (cellAt(state, ...north(15, 0)) as { index: number }).index)).toBe(NO_BUILDING);
  });

  it("keeps a building across the street from a junction cut into a diagonal avenue", () => {
    // The junction is rounded to the build grid, a few centimetres off the
    // avenue's line, so near it the surface of the piece before it leans
    // over the far strip. The cell there that straddles the junction is the
    // next piece's, and it must stay open: it is still the same road's.
    const state = credited(createState(SEED));
    const [px, pz, qx, qz] = [4250, 4900, 4550, 4420];
    const length = Math.hypot(qx - px, qz - pz);
    const [ux, uz] = [(qx - px) / length, (qz - pz) / length];
    const half = (ROAD_TYPES.find((t) => t.id === "avenue")?.width ?? 0) / 2;
    /** The centre of the cell `p` places along the avenue and `k` deep on its side to (uz, -ux). */
    const at = (p: number, k: number): [number, number] => {
      const along = CELL * p + CELL / 2;
      const out = half + CELL * k + CELL / 2;
      return [px + ux * along + uz * out, pz + uz * along - ux * out];
    };
    ok(state, road([px, pz], [qx, qz], { type: "avenue" }));
    const [ax, az] = at(17.7, (DEPTH - 1) / 2);
    const [bx, bz] = at(23.3, (DEPTH - 1) / 2);
    ok(state, command("ZoneCells", { zone: "residential", density: 3, rects: [{ from: { x: ax, z: az }, to: { x: bx, z: bz }, width: CELL * DEPTH - 4 }] }));
    const lot = lotAt(state, at(18, 0));
    expect([lot.width, lot.depth]).toEqual([6, 6]);
    const id = build(state, lot);
    // A street from the other side, meeting the avenue a third of the way into place 21.
    const along = CELL * 21.3;
    const [sx, sz] = [px + ux * along, pz + uz * along];
    ok(state, road([sx, sz], [sx - uz * 150, sz + ux * 150]));
    for (let i = 0; i < 50; i++) step(state);
    expect(isBuilding(state.buildings, id)).toBe(true);
    for (let p = 18; p < 24; p++) {
      for (let k = 0; k < DEPTH; k++) {
        const cell = cellAt(state, ...at(p, k));
        expect(cell?.status, `${p}, ${k}`).toBe(CELL_OPEN);
        expect(cell && buildingOnSlot(state, cell.index), `${p}, ${k}`).toBe(id);
      }
    }
  });

  it("runs a lot across two streets drawn end to end in a straight line", () => {
    const state = credited(createState(SEED));
    ok(state, road([4200, 4600], [4296, 4600]));
    ok(state, road([4296, 4600], [4392, 4600]));
    zoneNorth(state, "residential", 3, 9, 6, 6);
    const lot = lotAt(state, north(14, 5));
    expect(typeId(lot.type)).toBe("high-tower");
    expect(lot.width).toBe(6);
  });

  it("stops a strip where the road turns a corner", () => {
    const state = credited(createState(SEED));
    ok(state, road([4200, 4600], [4296, 4600]));
    ok(state, road([4296, 4600], [4296, 4700]));
    const index = syncCells(state);
    const ref = refAt(state, north(11, 0));
    // The last column on either side of the first street leads nowhere.
    for (const side of [0, 1]) expect(nextColumn(index, { seg: ref.segment, side, place: ref.place, dir: ref.place === 0 ? 1 : 0 })).toBeNull();
  });

  it("fits lots wider than one cell along a curve", () => {
    const state = credited(createState(SEED));
    ok(state, road([4150, 4700], [4450, 4700], { control: { x: 4300, z: 4550 } }));
    // Zone every open cell of the strip on the outside of the bend R3.
    const statuses = cellStatuses(state);
    const zoned: number[] = [];
    statuses.forEach((s, slot) => {
      if (s === CELL_OPEN) zoned.push(slot);
    });
    for (const slot of zoned) {
      state.cells.zone[slot] = 1;
      state.cells.density[slot] = 3;
    }
    const seg = cellAt(state, 4300, 4612)?.segment ?? -1;
    for (const side of [0, 1]) {
      const result = findLot(state, { segment: seg, side, place: 10, depth: 0 });
      expect(result.ok && result.lot.width, `side ${side}`).toBeGreaterThanOrEqual(5);
    }
  });
});

describe("buildings in state", () => {
  /** A street with R2 apartments and townhomes along its north side. */
  function built(): { state: SimState; ids: number[] } {
    const state = street();
    zoneNorth(state, "residential", 2, 0, 12, 6);
    const ids = [build(state, lotAt(state, north(0, 0)), 1), build(state, lotAt(state, north(4, 0)), 2)];
    return { state, ids };
  }

  it("holds each building's lot, type and numbers in flat arrays, with no class instances, maps or closures", () => {
    const { state, ids } = built();
    expect(ids).toEqual([0, 1]);
    expect(readBuilding(state.buildings, 1)).toEqual({
      id: 1,
      firstSeg: refAt(state, north(4, 0)).segment,
      firstSide: CELL_LEFT,
      firstPlace: 4,
      dir: 0,
      width: 4,
      depth: 6,
      backSeg: 0,
      backSide: 0,
      backPlace: 0,
      backDir: 0,
      backDepth: 0,
      zone: 1,
      density: 2,
      type: BUILDING_TYPES.findIndex((t) => t.id === "apartments"),
      residents: 50,
      variant: 2,
      builtAt: state.tick,
      vacant: false,
      abandoned: false,
      statusSince: state.tick,
      paid: 0,
      landmark: false,
      station: false,
    });
    expect(Object.getPrototypeOf(state.buildings)).toBe(Object.prototype);
    for (const [key, value] of Object.entries(state.buildings)) {
      expect(ArrayBuffer.isView(value), key).toBe(true);
      expect(typeof value).not.toBe("function");
    }
    expect(cloneState(state).buildings).toEqual(state.buildings);
  });

  it("serialises, deserialises and hashes the same with buildings", () => {
    const { state } = built();
    const back = deserialize(serialize(state)).state;
    expect(hashState(back)).toBe(hashState(state));
    expect(back.buildings).toEqual(state.buildings);
    expect(hashState(cloneState(state))).toBe(hashState(state));
    // The loaded city knows which cells are built on.
    const slot = (cellAt(back, ...north(5, 3)) as { index: number }).index;
    expect(buildingOnSlot(back, slot)).toBe(1);
    expect(hashState(back)).not.toBe(hashState(street()));
  });

  it("frees an id on removal and hands it out again", () => {
    const { state, ids } = built();
    removeBuilding(state, ids[0] as number);
    expect(isBuilding(state.buildings, 0)).toBe(false);
    expect(Array.from(state.buildings.free)).toEqual([0]);
    expect(state.buildings.flags[0]).toBe(0);
    expect(state.buildings.type[0]).toBe(0);
    expect(buildingOnSlot(state, (cellAt(state, ...north(0, 0)) as { index: number }).index)).toBe(NO_BUILDING);
    // The ground is free again.
    const lot = lotAt(state, north(0, 0));
    expect(build(state, lot)).toBe(0);
    expect(state.buildings.free).toHaveLength(0);
    expect(deserialize(serialize(state)).state.buildings).toEqual(state.buildings);
  });

  /** A street with six houses along its north side, and the grower's candidates kept, so they follow each removal. */
  function row(): { state: SimState; ids: number[] } {
    const state = street();
    zoneNorth(state, "residential", 2, 0, 24, 6);
    const ids = [0, 4, 8, 12, 16, 20].map((p) => build(state, lotAt(state, north(p, 0))));
    candidateSets(state, syncCells(state), () => segmentBuildings(state));
    return { state, ids };
  }
  const candidatesOf = (state: SimState) => candidateSets(state, syncCells(state), () => segmentBuildings(state));

  it("removes many buildings at once as it would one at a time (issue #162)", () => {
    const one = row();
    const many = row();
    const gone = [1, 2, 4].map((i) => many.ids[i] as number);
    for (const id of gone) removeBuilding(one.state, id);
    removeBuildings(many.state, gone);
    expect(many.state.buildings).toEqual(one.state.buildings);
    expect(Array.from(many.state.buildings.free)).toEqual(gone);
    expect(cellBuildings(many.state)).toEqual(cellBuildings(one.state));
    const { kept, fresh } = candidatesOf(many.state);
    expect(kept).toEqual(fresh);
    expect(kept).toEqual(candidatesOf(one.state).kept);
    expect(kept.length).toBeGreaterThan(candidatesOf(row().state).kept.length);
  });

  it("refuses, changing nothing, a removal that names a building twice or one that is not there", () => {
    const { state, ids } = row();
    const before = cloneState(state);
    const [a, b] = ids as [number, number];
    expect(() => removeBuildings(state, [a, b, a])).toThrow(`building ${a} is named twice`);
    expect(() => removeBuildings(state, [a, 99])).toThrow("building 99 does not exist");
    expect(state.buildings).toEqual(before.buildings);
    expect(cellBuildings(state)).toEqual(cellBuildings(before));
    removeBuildings(state, []);
    expect(state.buildings).toEqual(before.buildings);
  });

  it("clears every field of a removed building's row", () => {
    const { state, ids } = built();
    const id = ids[1] as number;
    const arrays = state.buildings as unknown as Record<string, { [i: number]: number }>;
    // Every field set, so a field the removal forgot would show.
    for (const key of BUILDING_ARRAYS) (arrays[key] as { [i: number]: number })[id] = 1;
    removeBuildings(state, [id]);
    for (const key of BUILDING_ARRAYS) expect(arrays[key]?.[id], key).toBe(0);
  });

  it("keeps the grower's candidates right through more notes than it keeps repeats of", () => {
    const { state, ids } = row();
    const seg = refAt(state, north(0, 0)).segment;
    // Each front column on the north side named again and again, as strokes made while paused would.
    const keys: number[] = [];
    for (let i = 0; i < (1 << 20) + 1000; i++) keys.push(seg * CELL_KEY_STRIDE + (i % 24) * 2 + CELL_LEFT);
    noteFrontColumns(state, keys);
    // The repeats went: 48 front columns, a few noted since the drop.
    expect(frontsWaiting(state)).toBeLessThan(2000);
    removeBuildings(state, [ids[0] as number]);
    const { kept, fresh } = candidatesOf(state);
    expect(kept).toEqual(fresh);
    expect(frontsWaiting(state)).toBe(0);
  });

  it("drops repeats now and then, not on every note, when a city has more front cells than the cap", () => {
    const { state } = row();
    // More distinct keys than the cap, on segment ids the city does not have, so looking at them changes nothing.
    // Dropping repeats on every note past the cap would sort a million keys a million times, and the test would time out.
    const far = state.roads.segA.length + 10;
    const distinct = (1 << 20) + (1 << 19);
    const keys: number[] = [];
    for (let i = 0; i < distinct; i++) keys.push((far + (i >> 10)) * CELL_KEY_STRIDE + (i & 1023));
    noteFrontColumns(state, keys);
    noteFrontColumns(state, keys.slice(0, 1 << 19));
    expect(frontsWaiting(state)).toBeGreaterThanOrEqual(distinct);
    expect(frontsWaiting(state)).toBeLessThanOrEqual(distinct + (1 << 19));
    const { kept, fresh } = candidatesOf(state);
    expect(kept).toEqual(fresh);
  }, 20_000);

  it("refuses a save whose buildings are malformed", () => {
    const { state } = built();
    const refused = (change: (s: SimState) => void, reason: RegExp) => {
      const copy = cloneState(state);
      change(copy);
      expect(() => deserialize(serialize(copy))).toThrow(reason);
    };
    refused((s) => void (s.buildings.type[0] = 9999), /buildings are malformed: building 0 has an unknown type/);
    refused((s) => void (s.buildings.width[1] = 6), /lot does not fit its type/);
    refused((s) => void (s.buildings.firstSeg[0] = 999), /segment that is not there/);
    refused((s) => void (s.buildings.builtAt[0] = s.tick + 1), /built on a bad tick/);
    refused((s) => void (s.buildings.free = Int32Array.of(0)), /free list is malformed/);
    refused((s) => void (s.buildings.zone = s.buildings.zone.slice(1)), /arrays differ in length/);
    refused((s) => {
      removeBuilding(s, 0);
      s.buildings.residents[0] = 3;
    }, /free id 0 has a row/);
  });

  it("keeps which building stands where as a fresh copy of the city works it out", () => {
    const state = street();
    zoneNorth(state, "residential", 1, 0, 24, 6);
    ok(state, command("ZoneCells", { zone: "commercial", density: 2, rects: [{ from: { x: 4204, z: 4610 }, to: { x: 4388, z: 4610 }, width: 12 }] }));
    const rng = seedRng(104);
    const slots = Array.from(state.cells.zone.keys());
    const chunks = new Set<number>();
    for (let i = 0; i < 60; i++) {
      const live = Array.from(state.buildings.flags.keys()).filter((id) => isBuilding(state.buildings, id));
      if (live.length > 0 && nextInt(rng, 3) === 0) {
        removeBuilding(state, live[nextInt(rng, live.length)] as number);
      } else {
        const slot = slots[nextInt(rng, slots.length)] as number;
        const result = findLot(state, refOfSlot(state, slot));
        if (result.ok) build(state, result.lot, nextInt(rng, 4));
      }
      const fresh = cloneState(state);
      expect(cellBuildings(state)).toEqual(cellBuildings(fresh));
      // The same answer slot by slot, in any order, for a view that asks a chunk at a time (issue #163).
      const all = cellBuildings(state);
      const asked = Int32Array.from(all.keys()).reverse();
      expect(Array.from(buildingsOnSlots(state, asked))).toEqual(Array.from(asked, (slot) => all[slot]));
      expect(Array.from(buildingsOnSlots(state, Int32Array.of(-1, all.length)))).toEqual([NO_BUILDING, NO_BUILDING]);
      for (let id = 0; id < state.buildings.flags.length; id++) expect(buildingInfo(state, id)).toEqual(buildingInfo(fresh, id));
      // Asked of `state` from the first step, so its buildings by chunk are
      // kept as buildings come and go; the fresh copy's are built on asking
      // (issue #306). Every chunk a building has been in, gone or not.
      for (let id = 0; id < state.buildings.flags.length; id++) {
        const chunk = buildingInfo(state, id)?.chunk ?? NO_BUILDING;
        if (chunk !== NO_BUILDING) chunks.add(chunk);
      }
      for (const chunk of chunks) expect(buildingsInChunk(state, chunk)).toEqual(buildingsInChunk(fresh, chunk));
    }
    expect(chunks.size).toBeGreaterThan(0);
    expect(state.buildings.free.length).toBeGreaterThan(0);
    expect(state.buildings.flags.length - state.buildings.free.length).toBeGreaterThan(2);
  });

  it("files each building in the chunk its lot's centre is in", () => {
    const { state, ids } = built();
    const info = buildingInfo(state, ids[1] as number);
    if (!info?.corners) throw new Error("no corners");
    // The lot runs 4 places from x 4232, from the road's edge 6 cells back.
    const xs = [0, 2, 4, 6].map((i) => info.corners?.[i] ?? 0);
    const zs = [1, 3, 5, 7].map((i) => info.corners?.[i] ?? 0);
    expect(Math.min(...xs)).toBeCloseTo(4232, 6);
    expect(Math.max(...xs)).toBeCloseTo(4264, 6);
    expect(Math.max(...zs)).toBeCloseTo(4594, 6);
    expect(Math.min(...zs)).toBeCloseTo(4546, 6);
    expect(buildingsInChunk(state, info.chunk)).toEqual(ids);
    expect(buildingInfo(state, 7)).toBeNull();
  });
});

describe("building deltas", () => {
  it("hold one added building and nothing else", () => {
    const state = street();
    zoneNorth(state, "residential", 1, 0, 6, 6);
    recordRoadChanges(state.roads);
    recordCellChanges(state);
    recordBuildingChanges(state);
    const id = build(state, lotAt(state, north(0, 0)));
    const delta = drainBuildingDelta(state);
    expect(delta?.ids).toEqual(Int32Array.of(id));
    expect(delta?.limit).toBe(1);
    expect(delta?.free).toBeUndefined();
    expect(delta?.rows.type).toEqual(Uint16Array.of(state.buildings.type[id] ?? 0));
    expect(drainCellDelta(state)).toBeNull();
    expect(drainRoadChanges(state.roads)).toBeNull();
    expect(drainBuildingDelta(state)).toBeNull();
  });

  it("bring a copy of the city to the same buildings, and say which chunks changed", () => {
    const state = street();
    zoneNorth(state, "residential", 2, 0, 24, 6);
    const copy = cloneState(state);
    recordBuildingChanges(state);
    // A copy that has never been asked about buildings learns of no chunk.
    const a = build(state, lotAt(state, north(0, 0)));
    const b = build(state, lotAt(state, north(4, 0)));
    expect(applyBuildingDelta(copy, drainBuildingDelta(state) ?? fail())).toEqual([]);
    expect(copy.buildings).toEqual(state.buildings);
    // Once asked, it does.
    const chunk = buildingInfo(copy, a)?.chunk ?? -1;
    expect(buildingsInChunk(copy, chunk)).toEqual([a, b]);
    removeBuilding(state, a);
    const c = build(state, lotAt(state, north(12, 0)));
    expect(c).toBe(a);
    const delta = drainBuildingDelta(state) ?? fail();
    expect(Array.from(delta.ids)).toEqual([a]);
    expect(applyBuildingDelta(copy, delta)).toEqual([chunk]);
    expect(copy.buildings).toEqual(state.buildings);
    // The statistics travel beside the rows (M3-04).
    expect(applyStatsDelta(copy.stats, encodeStatsDelta(state.stats, copy.stats.next))).not.toBeTypeOf("string");
    expect(hashState(copy)).toBe(hashState(state));
    const slot = (cellAt(copy, ...north(0, 0)) as { index: number }).index;
    expect(buildingOnSlot(copy, slot)).toBe(NO_BUILDING);
    expect(buildingOnSlot(copy, slot + localIndex(0, 12, 0))).toBe(buildingOnSlot(state, slot + localIndex(0, 12, 0)));
  });

  it("refuse rows that do not fit the copy", () => {
    const state = street();
    zoneNorth(state, "residential", 1, 0, 6, 6);
    const copy = cloneState(state);
    recordBuildingChanges(state);
    build(state, lotAt(state, north(0, 0)));
    const delta = drainBuildingDelta(state) ?? fail();
    expect(applyBuildingDelta(copy, { ...delta, ids: Int32Array.of() })).toMatch(/rows differ|no rows/);
    expect(applyBuildingDelta(copy, { ...delta, rows: { ...delta.rows, type: Uint16Array.of(9999) } })).toMatch(/unknown type/);
    expect(copy.buildings.flags).toHaveLength(0);
  });
});

/** The name of the cell at `slot` of `state.cells.zone`. */
function refOfSlot(state: SimState, slot: number): CellRef {
  const offset = state.cells.offset;
  let seg = 0;
  while (seg + 1 < offset.length && (offset[seg + 1] ?? 0) <= slot) seg++;
  return { segment: seg, ...fromLocal(slot - (offset[seg] ?? 0)) };
}

function fail(): never {
  throw new Error("expected a delta");
}

// The slot helper the tests above rely on agrees with the sim's.
it("names cells by slot as cellSlot does", () => {
  const state = street();
  const ref = refAt(state, north(3, 2));
  expect(cellSlot(state.roads, state.cells, ref)).toBe((cellAt(state, ...north(3, 2)) as { index: number }).index);
});
