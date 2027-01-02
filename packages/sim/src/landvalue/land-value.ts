// Land value (M3-13, PRD "Land value"). Every zoning cell has a value from 0
// to 100: `base` plus seven parts from landvalue.json, each a whole number
// of points.
//   - Road access, from the type of the road the cell fronts.
//   - Distance to water, from the terrain (water.ts).
//   - Distance to the city centre, from the centre in state.
//   - A served bus stop nearby (M6-13): from the stops and the lines' paths
//     in state, on a grid of the same squares as pollution (bus-stops.ts).
//   - Pollution from industry nearby, which subtracts: a grid of squares the
//     building index keeps as buildings come and go (pollution.ts).
//   - Congestion on the road the cell fronts, and noise from the roads
//     nearby, which subtract (M5-17): from the volumes in state, kept by
//     segment and on a grid of the same squares (road-noise.ts).
//
// Only the centre is state. Everything else follows from the roads, the
// terrain, the buildings and the traffic in state, so a value is worked out when it is
// asked for and never saved, like where a cell is. There is no pass over the
// map to save the place of: a factory built on a tick lowers the values
// around it from that tick, on every machine and after a reload. Pollution
// is integer points summed per square, so it is the same however the grid
// was built (pollution.ts).
//
// The centre is the middle of the city's jobs, weighted by the jobs each
// building offers (buildings/jobs.ts), or of its homes, weighted by room,
// while it has no jobs. The building index keeps the sums it needs. The land value system works it out on the first
// settled tick at or after `centre.due`: the first tick of each game month,
// or, while the city has no centre, of each game day, so the first houses
// give it one. It waits while a change of roads settles, since it reads
// where each lot is.

import { TIME_BALANCE, gameDate } from "../calendar";
import { isBuilding } from "../buildings/buildings";
import { jobAndHomeMiddles, landGrids, lotCentres } from "../buildings/where";
import type { Terrain } from "../terrain/terrain";
import { builtInLike, roadAccessId, roadTypesOf } from "../roads/types";
import type { SimState } from "../state";
import type { System } from "../step";
import { terrainOf } from "../terrain/cache";
import { cellCorners, cellsSettled, type ChunkCellShapes } from "../zoning/cell-index";
import { segmentOfSlot, type CellRef } from "../zoning/cells";
import { LAND_VALUE_BALANCE, LAND_VALUE_MAX, falloff } from "./balance";
import { stopPointsAt } from "./bus-stops";
import type { LandGrids } from "./grids";
import { pollutionAt, pollutionSide } from "./pollution";
import { congestionOf, noiseAt } from "./road-noise";
import { waterDistanceAt } from "./water";

/** Name the timer hook reports for the land value system. */
export const LAND_VALUE_SYSTEM = "landValue";

/** The first tick of the game day after the one `tick` is on. */
function nextDay(tick: number): number {
  const t = TIME_BALANCE.ticksPerDay;
  return (Math.floor(tick / t) + 1) * t;
}

/** The first tick of the game month after the one `tick` is on. */
export function nextMonth(tick: number): number {
  const date = gameDate(tick);
  const days = TIME_BALANCE.monthDays[date.month - 1] ?? 0;
  return (date.dayNumber + days - date.day + 1) * TIME_BALANCE.ticksPerDay;
}

/**
 * The middle of the jobs of the buildings in `state`, or of their homes
 * when none offers a job, and what it weighs. From whole-number sums the
 * building index keeps as buildings come and go, with each lot's centre
 * rounded to an eighth of a metre (buildings/where.ts), so it costs the
 * same on a town as on a village and is the same on every machine.
 */
export function findCentre(state: SimState): { x: number; z: number; weight: number } {
  const m = jobAndHomeMiddles(state);
  if (m.jobs > 0) return { x: m.jobX, z: m.jobZ, weight: m.jobs };
  if (m.room > 0) return { x: m.roomX, z: m.roomZ, weight: m.room };
  return { x: 0, z: 0, weight: 0 };
}

/** Works the centre out again, as the header says, when it is due and the cells have settled. */
export function updateCentre(state: SimState): void {
  if (state.tick < state.centre.due || !cellsSettled(state)) return;
  const found = findCentre(state);
  state.centre = { ...found, due: found.weight > 0 ? nextMonth(state.tick) : nextDay(state.tick) };
}

/** The land value system: keeps the city centre. Values themselves are worked out when asked for. */
export const LAND_VALUE: System = { name: LAND_VALUE_SYSTEM, run: updateCentre };

export { falloff };

/** A cell's value and the parts it is made of, each in whole points. */
export interface LandValue {
  /** `base + road + water + centre + busStop - pollution - congestion - noise`, held between 0 and 100. */
  value: number;
  base: number;
  /** From the type of road the cell fronts. */
  road: number;
  /** From how near water is. */
  water: number;
  /** From how near the city centre is; 0 for a city with no centre. */
  centre: number;
  /** From how near a stop a running bus line serves is (M6-13). */
  busStop: number;
  /** Taken off by industry nearby, up to `maxPollution`. */
  pollution: number;
  /** Taken off for the volume over capacity of the road the cell fronts in the morning peak (M5-17). */
  congestion: number;
  /** Taken off by the noise of the roads nearby, up to `maxNoise` (M5-17). */
  noise: number;
}

/**
 * The value of land at (x, z) fronting a road of type `roadType` (its place
 * in `ROAD_TYPES`), and its parts. `seg` is the segment it fronts, whose
 * congestion it takes, or -1 for none. For a cell, `landValueAt`.
 */
export function landValueAtPoint(state: SimState, x: number, z: number, roadType: number, seg = -1): LandValue {
  return valueWith(state, terrainOf(state.seed), landGrids(state), x, z, roadType, seg);
}

/** `landValueAtPoint` with the terrain and the grids looked up already, for a pass over many points. */
function valueWith(state: SimState, terrain: Terrain, grids: LandGrids, x: number, z: number, roadType: number, seg: number): LandValue {
  const lv = LAND_VALUE_BALANCE;
  const id = roadAccessId(state.roads, roadType);
  const road = id === undefined ? 0 : (lv.roadAccess[id] ?? 0);
  const water = falloff(lv.water, waterDistanceAt(terrain, x, z));
  const c = state.centre;
  const centre = c.weight > 0 ? falloff(lv.centre, Math.sqrt((x - c.x) * (x - c.x) + (z - c.z) * (z - c.z))) : 0;
  const busStop = stopPointsAt(grids.busStop, x, z);
  const pollution = Math.min(lv.maxPollution, Math.max(0, pollutionAt(grids.pollution, x, z)));
  const congestion = congestionOf(grids.congestion, seg);
  const noise = Math.min(lv.maxNoise, Math.max(0, noiseAt(grids.noise, x, z)));
  const value = Math.min(LAND_VALUE_MAX, Math.max(0, lv.base + road + water + centre + busStop - pollution - congestion - noise));
  return { value, base: lv.base, road, water, centre, busStop, pollution, congestion, noise };
}

/**
 * By the order of `shapes`, as `cellShapesInChunk` gives a chunk's cells,
 * each cell's value, as `landValueAt` gives it: measured at the centre of
 * its corners, fronting its own segment's road. For a view that colours a
 * whole chunk at once (the client's land value overlay, M3-18), without a
 * cell lookup per cell.
 */
export function landValuesOfShapes(state: SimState, shapes: ChunkCellShapes): Uint8Array {
  const { slots, corners } = shapes;
  const out = new Uint8Array(slots.length);
  const terrain = terrainOf(state.seed);
  const grids = landGrids(state);
  const offset = state.cells.offset;
  let seg = -1;
  for (let k = 0; k < slots.length; k++) {
    seg = segmentOfSlot(offset, slots[k] ?? 0, seg);
    const o = k * 8;
    const x = ((corners[o] ?? 0) + (corners[o + 2] ?? 0) + (corners[o + 4] ?? 0) + (corners[o + 6] ?? 0)) / 4;
    const z = ((corners[o + 1] ?? 0) + (corners[o + 3] ?? 0) + (corners[o + 5] ?? 0) + (corners[o + 7] ?? 0)) / 4;
    out[k] = valueWith(state, terrain, grids, x, z, state.roads.segType[seg] ?? 0, seg).value;
  }
  return out;
}

/**
 * The land value of each of the buildings `ids` (M3-25): the value at its
 * lot's centre, fronting the road of its lot's first cell, as
 * `landValueAtPoint` gives it. A building whose lot is not there, or no
 * building, is worth 0. For the arrivals system, which asks of every home
 * with room on each tick people are due: the building index keeps each
 * value until its building is filed again, pollution, road noise or
 * congestion or a served stop changes within reach of it or the centre moves (buildings/where.ts), so most are read, not
 * worked out. Written into `into` when it is long enough, for a caller that
 * keeps one between ticks rather than make one each.
 */
export function buildingValues(state: SimState, ids: readonly number[], into?: Float64Array): Float64Array {
  const lv = LAND_VALUE_BALANCE;
  // The grids first: bringing them up to date makes stale the values kept where they moved.
  const { pollution: grid, noise, congestion, busStop } = landGrids(state);
  const { x, z, water: waterPoints, value: kept, valueCentre, valueChunk, valueEpoch, chunkEpoch } = lotCentres(state);
  const b = state.buildings;
  const segType = state.roads.segType;
  const road = roadTypesOf(state.roads).map((t) => (t ? (lv.roadAccess[builtInLike(t).id] ?? 0) : 0));
  const c = state.centre;
  // The values kept are for one centre: a move, once a game month, means working each out again.
  if (valueCentre.weight !== c.weight || valueCentre.x !== c.x || valueCentre.z !== c.z) {
    kept.fill(-1);
    valueCentre.x = c.x;
    valueCentre.z = c.z;
    valueCentre.weight = c.weight;
  }
  const q = lv.squareSize;
  const side = pollutionSide();
  const out = into && into.length >= ids.length ? into : new Float64Array(ids.length);
  const n = kept.length;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i] as number;
    // Nearly every home, nearly every tick: a value kept is one for a live building whose lot is there.
    // Good while pollution, noise and congestion have not changed within reach of its chunk since.
    const known = id >= 0 && id < n && valueEpoch[id] === chunkEpoch[valueChunk[id] as number] ? (kept[id] as number) : -1;
    if (known >= 0) {
      out[i] = known;
      continue;
    }
    // Kept by the building index as it files the lot, from the same distance `landValueAtPoint` reads; -1 where the lot is not there.
    const water = id >= 0 && id < n ? (waterPoints[id] as number) : -1;
    if (water < 0 || !isBuilding(b, id)) {
      out[i] = 0;
      continue;
    }
    const px = x[id] as number;
    const pz = z[id] as number;
    const centre = c.weight > 0 ? falloff(lv.centre, Math.sqrt((px - c.x) * (px - c.x) + (pz - c.z) * (pz - c.z))) : 0;
    // `pollutionAt`, inline: this runs over every home with room.
    const si = Math.floor(px / q);
    const sj = Math.floor(pz / q);
    const pol = si < 0 || sj < 0 || si >= side || sj >= side ? 0 : (grid[sj * side + si] as number);
    const pollution = Math.min(lv.maxPollution, Math.max(0, pol));
    const seg = b.firstSeg[id] ?? 0;
    const points = road[segType[seg] ?? 0] ?? 0;
    const noisy = si < 0 || sj < 0 || si >= side || sj >= side ? 0 : (noise[sj * side + si] as number);
    const traffic = congestionOf(congestion, seg) + Math.min(lv.maxNoise, Math.max(0, noisy));
    const stop = si < 0 || sj < 0 || si >= side || sj >= side ? 0 : (busStop[sj * side + si] as number);
    const v = Math.min(LAND_VALUE_MAX, Math.max(0, lv.base + points + water + centre + stop - pollution - traffic));
    kept[id] = v;
    valueEpoch[id] = chunkEpoch[valueChunk[id] as number] as number;
    out[i] = v;
  }
  return out;
}

/**
 * Works out and keeps the land value of every live building, so a host's
 * load pays for them and not the first game day after it. A load starts
 * with none kept, and the tax sweep's ticks each worked out their whole
 * slice afresh that day: on the scale city of 500,000 the first was its
 * heaviest tick (issue #454). Derived: it changes no state.
 */
export function prepareLandValues(state: SimState): void {
  const b = state.buildings;
  const ids: number[] = [];
  for (let id = 0; id < b.flags.length; id++) if (isBuilding(b, id)) ids.push(id);
  if (ids.length > 0) buildingValues(state, ids);
}

/** The land value of building `id`, as `buildingValues` gives it. */
export function buildingValue(state: SimState, id: number): number {
  return buildingValues(state, [id])[0] ?? 0;
}

/**
 * The value of the zoning cell `ref` names, measured at its centre, and the
 * parts that make it up, or null if there is no such cell. A blocked cell
 * has a value too: what its ground would be worth.
 */
export function landValueAt(state: SimState, ref: CellRef): LandValue | null {
  const q = cellCorners(state, ref);
  if (!q) return null;
  const x = ((q[0] ?? 0) + (q[2] ?? 0) + (q[4] ?? 0) + (q[6] ?? 0)) / 4;
  const z = ((q[1] ?? 0) + (q[3] ?? 0) + (q[5] ?? 0) + (q[7] ?? 0)) / 4;
  return landValueAtPoint(state, x, z, state.roads.segType[ref.segment] ?? 0, ref.segment);
}
