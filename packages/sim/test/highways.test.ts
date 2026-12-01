// M5-06: highways, elevated roads and tunnels in the sim. The highway is
// buildable from its milestone and meets other roads only at its ends; a
// raised road and a tunnel cost their multiples of the ground; an elevated
// road takes the buildings under its deck and a tunnel takes none.

import { describe, expect, it } from "vitest";
import {
  CONNECTION_BALANCE,
  HIGHWAY_SIDE,
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  LINE,
  MILESTONES,
  NONE,
  ROAD_LEVEL_COSTS,
  ROAD_TYPES,
  TIME_BALANCE,
  ZONING_BALANCE,
  connectionEnd,
  createBareState,
  createState,
  grantFor,
  isBuilding,
  levelCostMultiplier,
  lockNote,
  planBulldoze,
  planRoad,
  previewBuildRoad,
  previewPlan,
  roadTypeIndex,
  roadTypeLock,
  segmentEnds,
  segmentCostMultiplier,
  segmentUpkeepPerYear,
  step,
  terrainOf,
  unlockMilestone,
  type Command,
  type DroppedCommand,
  type PlanItemInput,
  type RoadType,
  type SimState,
} from "../src/index";
import { lotCentres } from "../src/buildings/where";
import { boundsBlocks, buildBlockIndex, listBlocks } from "../src/roads/blocks";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { cloneState } from "../src/state";
import { placesAlong } from "../src/zoning/cells";
import { credited } from "./credited";
import { holdDemand } from "./demand-helper";
import { funded } from "./funds";
import { submit } from "./seen-ends";

const SEED = 2026;
const CELL = ZONING_BALANCE.cellSize;
const DAY = TIME_BALANCE.ticksPerDay;
const HIGHWAY = roadTypeIndex("highway");
const STREET = ROAD_TYPES[roadTypeIndex("street")] as RoadType;
const AVENUE = ROAD_TYPES[roadTypeIndex("avenue")] as RoadType;
/** Milestones up to and including the one that opens the highway, and the one that opens the freeway program. */
const HIGHWAYS_OPEN = unlockMilestone("highways") + 1;
const PROGRAM_OPEN = unlockMilestone("freewayProgram") + 1;

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

/** Submits `c`, which must be accepted, and steps until it has applied. */
function ok(state: SimState, type: string, payload: unknown, playerId = "p1"): void {
  const c = command(type, payload, playerId);
  expect(submit(state, c), type).toEqual({ ok: true });
  const dropped: DroppedCommand[] = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

/** Why the sim refuses `c`. */
function refused(state: SimState, type: string, payload: unknown): string {
  const result = submit(state, command(type, payload));
  if (result.ok) throw new Error(`${type} was accepted`);
  return result.reason;
}

type P = [number, number];
const rawRoad = (from: P, to: P, type = "street", level?: string) => ({
  from: { x: from[0], z: from[1] },
  to: { x: to[0], z: to[1] },
  type,
  ...(level ? { level } : {}),
});
/** Seed 2026's ground is gentle enough for a highway's 6% grade south of z 3200, so the bare-city tests draw 1,700 m north of where they read. */
const NORTH = 1700;
const road = (from: P, to: P, type = "street", level?: string) => rawRoad([from[0], from[1] - NORTH], [to[0], to[1] - NORTH], type, level);

/** Live road segments of type `type`. */
function segmentsOfType(state: SimState, type: number): number[] {
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(state.roads); seg++) if (isSegment(state.roads, seg) && state.roads.segType[seg] === type) out.push(seg);
  return out;
}

/** A funded bare city with the highway open: a highway along z 4500 from x 4000 to 4600. */
function withHighway(milestones = HIGHWAYS_OPEN): SimState {
  const state = credited(funded(createBareState(SEED)), milestones);
  ok(state, "BuildRoad", road([4000, 4500], [4600, 4500], "highway"));
  return state;
}

describe("the highway", () => {
  it("is refused before its milestone, with the milestone that opens it, and builds once it is reached", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN - 1);
    const lock = `The highway is locked until the ${MILESTONES[HIGHWAYS_OPEN - 1]?.name} milestone, at 10,000 residents`;
    expect(roadTypeLock(state, "highway")).toBe(lock);
    expect(lockNote(state, "highways")).toBe(lock);
    expect(roadTypeLock(state, "street")).toBeNull();
    expect(refused(state, "BuildRoad", road([4000, 4500], [4600, 4500], "highway"))).toBe(lock);
    credited(state, HIGHWAYS_OPEN);
    ok(state, "BuildRoad", road([4000, 4500], [4600, 4500], "highway"));
    expect(segmentsOfType(state, HIGHWAY)).toHaveLength(1);
  });

  it("refuses a street across it at grade, and a street ending on its side", () => {
    const state = withHighway();
    expect(refused(state, "BuildRoad", road([4300, 4300], [4300, 4700]))).toBe(HIGHWAY_SIDE);
    expect(refused(state, "BuildRoad", road([4300, 4300], [4300, 4500]))).toBe(HIGHWAY_SIDE);
    // An avenue and a one-way the same.
    expect(refused(state, "BuildRoad", road([4300, 4700], [4300, 4500], "avenue"))).toBe(HIGHWAY_SIDE);
    expect(refused(state, "BuildRoad", road([4300, 4700], [4300, 4500], "oneWay"))).toBe(HIGHWAY_SIDE);
    expect(segmentsOfType(state, HIGHWAY)).toHaveLength(1);
  });

  it("builds a street across it as an overpass, with no junction", () => {
    const state = withHighway();
    ok(state, "BuildRoad", road([4300, 4300], [4300, 4700], "street", "elevated1"));
    expect(segmentsOfType(state, HIGHWAY)).toHaveLength(1);
    const over = segmentsOfType(state, roadTypeIndex("street"));
    expect(over).toHaveLength(1);
    expect(state.roads.segLevelA[over[0] ?? -1]).toBe(LEVEL_ELEVATED_1);
  });

  it("may end on a node of any road, and meets another highway anywhere", () => {
    const state = withHighway();
    // A street from the highway's end: the highway ends on a node of the street.
    ok(state, "BuildRoad", road([4600, 4500], [4600, 4300]));
    // A highway ending on a street's side.
    ok(state, "BuildRoad", road([4800, 4300], [4800, 4700]));
    ok(state, "BuildRoad", road([4700, 4700], [4800, 4500], "highway"));
    // A highway joining the first one's side.
    ok(state, "BuildRoad", road([4200, 4900], [4200, 4500], "highway"));
    expect(segmentsOfType(state, HIGHWAY)).toHaveLength(4);
    // A highway continuing through the node a street already joins would carry that street on its length.
    expect(refused(state, "BuildRoad", road([4600, 4500], [4600, 4900], "highway"))).toBe(HIGHWAY_SIDE);
    // Nor may a highway cross a street at grade.
    expect(refused(state, "BuildRoad", road([4700, 4600], [5000, 4600], "highway"))).toBe(HIGHWAY_SIDE);
  });

  it("holds an upgrade to the same rule at the nodes it reaches", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(state, "BuildRoad", road([4000, 4500], [4600, 4500]));
    ok(state, "BuildRoad", road([4300, 4300], [4300, 4500]));
    const [west, east] = segmentsOfType(state, roadTypeIndex("street")).filter((s) => state.roads.nodeZ[state.roads.segB[s] ?? -1] === 4500 - NORTH && state.roads.nodeZ[state.roads.segA[s] ?? -1] === 4500 - NORTH);
    expect(west).not.toBeUndefined();
    expect(refused(state, "UpgradeRoad", { segments: [west, east], type: "highway" })).toBe(HIGHWAY_SIDE);
    // One of them alone ends at the junction, which is allowed.
    ok(state, "UpgradeRoad", { segments: [west], type: "highway" });
    expect(segmentsOfType(state, HIGHWAY)).toHaveLength(1);
  });

  it("is not put back by an undo through a junction another player has joined a street to since", () => {
    const state = withHighway();
    ok(state, "BuildRoad", road([4600, 4500], [4900, 4500], "highway"));
    const [, second] = segmentsOfType(state, HIGHWAY).filter((s) => state.roads.nodeX[state.roads.segB[s] ?? -1] === 4900 || state.roads.nodeX[state.roads.segA[s] ?? -1] === 4900);
    const east = second ?? segmentsOfType(state, HIGHWAY).find((s) => state.roads.nodeX[state.roads.segB[s] ?? -1] === 4900 || state.roads.nodeX[state.roads.segA[s] ?? -1] === 4900);
    if (east === undefined) throw new Error("no east highway");
    ok(state, "BulldozeRoad", { segments: [east] });
    // With the east half gone the highway ends at x 4600, and another player's street may join it there.
    ok(state, "BuildRoad", road([4600, 4500], [4600, 4300]), "p2");
    expect(refused(state, "Undo", {})).toBe("Cannot undo: a road now joins the highway this would put back, and only a highway may join a highway along its length");
  });

  it("has no zoning cells, and nor do an elevated road and a tunnel, which bound no block either", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    // A square of highway, one of elevated streets and one of tunnels: none has a cell, and only the highway, on the ground, closes a block.
    const square = (x: number, z: number, type: string, level?: string) => {
      ok(state, "BuildRoad", road([x, z], [x + 400, z], type, level));
      ok(state, "BuildRoad", road([x + 400, z], [x + 400, z + 400], type, level));
      ok(state, "BuildRoad", road([x + 400, z + 400], [x, z + 400], type, level));
      ok(state, "BuildRoad", road([x, z + 400], [x, z], type, level));
    };
    square(3600, 4000, "highway");
    square(4300, 4000, "street", "elevated1");
    square(5000, 4000, "avenue", "tunnel");
    let segs = 0;
    for (let seg = 0; seg < segmentIdLimit(state.roads); seg++) {
      if (!isSegment(state.roads, seg)) continue;
      segs++;
      expect(placesAlong(state.roads, seg), `segment ${seg}`).toBe(0);
      expect(boundsBlocks(state.roads, seg), `segment ${seg}`).toBe(state.roads.segType[seg] === HIGHWAY);
    }
    expect(segs).toBe(12);
    expect(listBlocks(buildBlockIndex(state.roads))).toHaveLength(1);
  });
});

describe("the freeway program", () => {
  it("pays its share of a highway's construction once it opens, and nothing before", () => {
    const before = withHighway(PROGRAM_OPEN - 1);
    const p = planRoad(before.roads, terrainOf(SEED), road([4000, 4800], [4600, 4800], "highway"));
    if (!p.ok) throw new Error(p.reason);
    const cost = p.plan.cost;
    expect(grantFor(before, HIGHWAY, cost)).toBe(0);
    const c0 = before.budget.month[LINE.construction] ?? 0;
    ok(before, "BuildRoad", road([4000, 4800], [4600, 4800], "highway"));
    expect((before.budget.month[LINE.construction] ?? 0) - c0).toBe(cost);

    const after = withHighway(PROGRAM_OPEN);
    const grant = Math.floor(cost * 0.8);
    expect(grantFor(after, HIGHWAY, cost)).toBe(grant);
    // A street is not covered.
    expect(grantFor(after, roadTypeIndex("street"), 1000)).toBe(0);
    const preview = previewBuildRoad(after, road([4000, 4800], [4600, 4800], "highway"));
    if (!preview.ok) throw new Error(preview.reason);
    expect(preview).toMatchObject({ grant, price: cost - grant });
    const line = after.budget.month[LINE.construction] ?? 0;
    ok(after, "BuildRoad", road([4000, 4800], [4600, 4800], "highway"));
    // The program's share never reaches the treasury: the construction line carries the city's part.
    expect((after.budget.month[LINE.construction] ?? 0) - line).toBe(cost - grant);
    // Undo gives back what the city paid, and no more.
    ok(after, "Undo", {});
    expect(after.budget.month[LINE.construction] ?? 0).toBe(line);
  });

  it("shows on a plan's grants line, and the net cost takes it off", () => {
    const state = credited(funded(createBareState(SEED)), PROGRAM_OPEN);
    ok(state, "CreatePlan", { name: "Bypass" });
    ok(state, "AddPlanItems", { plan: 0, items: [{ kind: "road", from: { x: 4000, z: 4800 - NORTH }, to: { x: 4600, z: 4800 - NORTH }, type: "highway" } as PlanItemInput] });
    const p = previewPlan(state, 0);
    if (!p.ok) throw new Error(p.reason);
    const cost = p.construction.total;
    expect(cost).toBeGreaterThan(0);
    expect(p.grants).toMatchObject({ total: Math.floor(cost * 0.8), lines: [{ program: "freeway", share: 0.8, shared: cost }] });
    expect(p.netCost).toBe(cost - Math.floor(cost * 0.8));
  });
});

describe("raised and buried roads", () => {
  it("cost their multiples of the same road on the ground, to build, to take up and to keep", () => {
    const state = funded(createBareState(SEED));
    const terrain = terrainOf(SEED);
    const at = (level?: string) => {
      const p = planRoad(state.roads, terrain, road([4200, 4500], [4500, 4500], "street", level));
      if (!p.ok) throw new Error(p.reason);
      return p.plan;
    };
    const ground = at();
    const raised = at("elevated1");
    const higher = at("elevated2");
    const tunnel = at("tunnel");
    expect(raised.length).toBe(ground.length);
    expect(ground.cost).toBe(Math.round(ground.length * STREET.buildCostPerMetre));
    expect(raised.cost).toBe(Math.round(ground.length * STREET.buildCostPerMetre * ROAD_LEVEL_COSTS.elevated.multiplier));
    expect(higher.cost).toBe(raised.cost);
    expect(tunnel.cost).toBe(Math.round(ground.length * STREET.buildCostPerMetre * ROAD_LEVEL_COSTS.tunnel.multiplier));
    expect(ROAD_LEVEL_COSTS.elevated.multiplier).toBeGreaterThan(1);
    expect(ROAD_LEVEL_COSTS.tunnel.multiplier).toBeGreaterThan(ROAD_LEVEL_COSTS.elevated.multiplier);
    expect(levelCostMultiplier(LEVEL_GROUND, STREET)).toBe(1);
    expect(segmentCostMultiplier(LEVEL_GROUND, LEVEL_TUNNEL, STREET)).toBe(ROAD_LEVEL_COSTS.tunnel.multiplier);

    // Built side by side, each bulldozes and keeps at its multiple.
    ok(state, "BuildRoad", road([4200, 4500], [4500, 4500]));
    ok(state, "BuildRoad", road([4200, 4600], [4500, 4600], "street", "elevated1"));
    ok(state, "BuildRoad", road([4200, 4700], [4500, 4700], "street", "tunnel"));
    const [g, e, t] = [0, 1, 2];
    expect([g, e, t].map((s) => state.roads.segLevelA[s])).toEqual([LEVEL_GROUND, LEVEL_ELEVATED_1, LEVEL_TUNNEL]);
    const length = state.roads.segLength[g] ?? 0;
    for (const [seg, multiple] of [
      [g, 1],
      [e, ROAD_LEVEL_COSTS.elevated.multiplier],
      [t, ROAD_LEVEL_COSTS.tunnel.multiplier],
    ] as const) {
      expect(state.roads.segLength[seg]).toBe(length);
      expect(segmentUpkeepPerYear(state.roads, seg)).toBe(Math.round(length * STREET.buildCostPerMetre * multiple * STREET.upkeepShare));
      const p = planBulldoze(state.roads, { segments: [seg], ends: [segmentEnds(state.roads, seg)], types: ["street"] });
      if (!p.ok) throw new Error(p.reason);
      expect(p.plan.demolition).toBe(Math.round(length * STREET.demolitionCostPerMetre * multiple));
    }
  });
});

/**
 * A street from the first outside connection's stub, a row of houses grown
 * along its right side over 20 game days, and the paths along the middle
 * of that row, where a road over or under it would run.
 */
function rowOfHouses(): { state: SimState; from: P; to: P } {
  const state = credited(funded(createState(SEED)));
  const r = state.roads;
  const edge = state.connections[0] ?? NONE;
  const inner = connectionEnd(r, edge);
  const dx = ((r.nodeX[inner] ?? 0) - (r.nodeX[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
  const dz = ((r.nodeZ[inner] ?? 0) - (r.nodeZ[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
  const x = r.nodeX[inner] ?? 0;
  const z = r.nodeZ[inner] ?? 0;
  ok(state, "BuildRoad", rawRoad([x, z], [x + dx * CELL * 30, z + dz * CELL * 30]));
  const off = 5 + (CELL * 6) / 2;
  const nx = -dz * off;
  const nz = dx * off;
  const along = (k: number): P => [x + dx * CELL * k + nx, z + dz * CELL * k + nz];
  const [a, b] = [along(2), along(28)];
  ok(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: a[0], z: a[1] }, to: { x: b[0], z: b[1] }, width: CELL * 6 - 4 }] });
  holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
    for (let i = 0; i < 20 * DAY; i++) step(state);
  });
  return { state, from: along(0), to: along(30) };
}

function liveBuildings(state: SimState): number[] {
  const out: number[] = [];
  for (let id = 0; id < state.buildings.flags.length; id++) if (isBuilding(state.buildings, id)) out.push(id);
  return out;
}

describe("the ground under a raised road and over a tunnel", () => {
  const town = rowOfHouses();

  it("an elevated road over a row of houses takes them with eminent domain, and nothing grows under it", () => {
    const state = cloneState(town.state);
    const before = liveBuildings(state);
    expect(before.length).toBeGreaterThan(4);
    const payload = rawRoad(town.from, town.to, "avenue", "elevated1");
    const preview = previewBuildRoad(state, payload);
    if (!preview.ok) throw new Error(preview.reason);
    expect(preview.clears.ids.length).toBeGreaterThan(0);
    expect(preview.clears.compensation.total).toBeGreaterThan(0);
    const compensation = state.budget.month[LINE.compensation] ?? 0;
    const construction = state.budget.month[LINE.construction] ?? 0;
    ok(state, "BuildRoad", payload);
    const built = state.tick;
    expect((state.budget.month[LINE.compensation] ?? 0) - compensation).toBe(preview.clears.compensation.total);
    expect((state.budget.month[LINE.construction] ?? 0) - construction).toBe(preview.plan.cost);
    expect(preview.price).toBe(preview.plan.cost + preview.clears.compensation.total);
    for (const id of preview.clears.ids) expect(isBuilding(state.buildings, id), `building ${id}`).toBe(false);
    // The cells under the deck stay zoned but grow nothing while it stands.
    holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
      for (let i = 0; i < 10 * DAY; i++) step(state);
    });
    // Whatever grew since stands clear of the deck: off its line by more than its half width.
    const [fx, fz] = town.from;
    const [tx, tz] = town.to;
    const len = Math.sqrt((tx - fx) * (tx - fx) + (tz - fz) * (tz - fz));
    const centres = lotCentres(state);
    const grown = liveBuildings(state).filter((id) => (state.buildings.builtAt[id] ?? 0) >= built);
    for (const id of grown) {
      const x = centres.x[id] ?? 0;
      const z = centres.z[id] ?? 0;
      const off = Math.abs((tx - fx) * (z - fz) - (tz - fz) * (x - fx)) / len;
      expect(off, `building ${id}`).toBeGreaterThan(AVENUE.width / 2);
    }
  });

  it("a tunnel under the same row charges no compensation and leaves the houses standing", () => {
    const state = cloneState(town.state);
    const before = liveBuildings(state);
    const payload = rawRoad(town.from, town.to, "avenue", "tunnel");
    const preview = previewBuildRoad(state, payload);
    if (!preview.ok) throw new Error(preview.reason);
    expect(preview.clears.ids).toEqual([]);
    expect(preview.clears.compensation.total).toBe(0);
    const compensation = state.budget.month[LINE.compensation] ?? 0;
    const construction = state.budget.month[LINE.construction] ?? 0;
    ok(state, "BuildRoad", payload);
    expect(state.budget.month[LINE.compensation] ?? 0).toBe(compensation);
    expect((state.budget.month[LINE.construction] ?? 0) - construction).toBe(preview.plan.cost);
    for (const id of before) expect(isBuilding(state.buildings, id), `building ${id}`).toBe(true);
  });
});
