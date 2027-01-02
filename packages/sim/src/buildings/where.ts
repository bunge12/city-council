// Where buildings stand (M2-09, M2-11). Derived data (PRD, "Derived data"):
// which building stands on each cell, and which 500 m chunk each building
// is in, built from the buildings in state and the cells, never saved or
// hashed.
//
// A building's row names its lot by its first column and its size
// (buildings.ts). The lot's cells are found by walking the strip from that
// column (`nextColumn`), across a segment end where the road runs straight
// on, so they follow from the roads as they are.
//
// The index is kept by segment: for each segment a building stands on, the
// building on each cell of its run. It is built on first use and kept
// current after, as buildings come and go and as the roads change. A change
// of roads tells it which segments were laid out again and the nodes at
// their ends (`CellIndex.buildingWatch`). Only the buildings filed on those
// segments, or on the segments a lot could reach from those nodes
// (`segmentsNear`, as the grower's candidates do), are filed again, so a
// street across a grown city costs the buildings near it and not all of
// them.
//
// On the sim, filing again first moves each such building's row onto the
// ground it stood on (`columnMover`): a split, a join, an upgrade and a
// reverse renumber the cells under a building but keep them. A building
// whose first cell has no segment any more, or whose lot the strip no
// longer holds, is lost, and the sim removes it (upkeep.ts). Each building
// filed again waits to be checked against the cells' status once they
// settle, with any building on a segment where a cell stopped being open.
// A client's copy (`CellIndex.follows`) only files: its rows come from the
// sim.
//
// A through-lot (M2-14) is two lots, one on each of two back-to-back
// strips, and stands while both do. Each is filed on its own strip's cells
// and followed across a change of roads from its own first column, so a
// building whose back road goes is lost like one whose front road goes.

import { BUILDING_ABANDONED, BUILDING_ALIVE, BUILDING_ARRAYS, BUILDING_LANDMARK, BUILDING_STATION, BUILDING_VACANT, type BuildingState } from "./buildings";
import { noteColumns, noteFrontColumns, noteLandValueBox, segmentsNear } from "./candidates";
import { noteBuildingChanged } from "./changes";
import { buildingJobs, lotJobs } from "./jobs";
import { propertyValue } from "../economy/value";
import type { SimState } from "../state";
import {
  CELL_OPEN,
  chunkAt,
  columnExists,
  columnMover,
  columnStatus,
  laidOutCells,
  lotCorners,
  nextColumn,
  syncCells,
  type CellIndex,
  type Column,
} from "../zoning/cell-index";
import { ZONING_BALANCE } from "../zoning/balance";
import { CELL_KEY_STRIDE } from "../zoning/cell-changes";
import { localIndex, segmentOfSlot } from "../zoning/cells";
import { anchorSpan, measureCurve } from "../zoning/shape";
import { readAnchor } from "../roads/network";
import { createPollutionGrid, pollutionSourceOf, stampPollution } from "../landvalue/pollution";
import { catchUpRoadNoise, createRoadNoise, roadNoiseBehind, type RoadNoise } from "../landvalue/road-noise";
import { catchUpStopValue, createStopValue, stopValueBehind, type StopValue } from "../landvalue/bus-stops";
import type { LandGrids } from "../landvalue/grids";
import { LAND_VALUE_BALANCE, falloff } from "../landvalue/balance";
import { waterDistanceAt } from "../landvalue/water";
import { CHUNKS_PER_SIDE } from "../chunks";
import { DerivedCache } from "../derived-cache";

const DEPTH = ZONING_BALANCE.zoneDepthCells;
/** Copied, as candidates.ts copies it: under the test runner each read of an import costs a property read (issue #306). */
const STRIDE = CELL_KEY_STRIDE;

/** No building on a cell, or no chunk for a building whose lot is not there. */
export const NO_BUILDING = -1;

interface BuildingIndex {
  /** The cell index this was built for. A new one means a new city. */
  cellIndex: CellIndex;
  /** The buildings it indexes, which key the grower's candidates it tells of pollution changes. */
  buildings: BuildingState;
  /** By segment id: the building on each cell of its run, or NO_BUILDING. Null where no building stands. */
  segCells: (Int32Array | null)[];
  /** By building id: the chunk its lot's centre is in, or NO_BUILDING. */
  chunk: number[];
  /**
   * Building ids by chunk, for `buildingsInChunk`. Built from `chunk` on its
   * first call and kept current after; null until then. Only a view asks,
   * so the sim, which never does, does not pay for it on a bulldoze of
   * thousands (issue #306).
   */
  byChunk: Map<number, Set<number>> | null;
  /** By building id: its lot's centre, where `chunk` is not NO_BUILDING. Typed, so a pass over many homes reads them fast (M3-25). */
  x: Float64Array;
  z: Float64Array;
  /**
   * By building id: the land value points water gives its lot's centre, or
   * -1 where its lot is not there (M3-25), kept so the newcomers' draw need
   * not search the terrain for every home.
   */
  water: Float64Array;
  /**
   * By building id: its land value as `buildingValues` worked it out
   * (landvalue/land-value.ts), or -1 when it must be worked out again: the
   * building was filed, pollution changed within reach of it, or the centre
   * moved from `valueCentre`. A cache of a function of state, so the
   * newcomers' draw need not work out every home's value on every tick.
   */
  value: Float64Array;
  valueCentre: { x: number; z: number; weight: number };
  /** By building id: the 500 m chunk its lot's centre is in, and that chunk's `chunkEpoch` when its value was kept. */
  valueChunk: Int32Array;
  valueEpoch: Int32Array;
  /** By chunk: bumped when pollution, road noise, congestion or a served stop changes within reach of it, which makes every value kept for a building in it stale. */
  chunkEpoch: Int32Array;
  /** By building id: the industrial density it was filed with (landvalue/pollution.ts), or 0. */
  source: number[];
  /**
   * Pollution from every filed industrial building, by square (M3-13).
   * Built on first use, then stamped as buildings are filed and unfiled.
   */
  pollution: Int32Array | null;
  /**
   * Road noise by square and congestion by segment (M5-17), built on first
   * use, then brought up to date when an assignment lands or a command
   * touches a road (landvalue/road-noise.ts).
   */
  roadNoise: RoadNoise | null;
  /**
   * The points of the nearest served bus stop by square (M6-13), built on
   * first use, then brought up to date when a landing writes the lines'
   * paths or a stop is removed (landvalue/bus-stops.ts).
   */
  stopValue: StopValue | null;
  /** By building id: the jobs and the room in homes it was filed with, for `sums`. */
  jobs: number[];
  room: number[];
  /**
   * Over every building filed with a lot centre: jobs, jobs times x, jobs
   * times z, room, room times x and room times z, x and z in eighths of a
   * metre rounded (`eighths`). Whole numbers, so the same in any order: the
   * city centre reads them (landvalue/land-value.ts, M3-13).
   */
  sums: Float64Array;
  /** By building id: the segment, front cell and depth filed of each column it holds, three numbers a column. */
  filed: (number[] | null)[];
  /**
   * Buildings to check once the cells settle: filed again since the last
   * check, or, in an index built afresh, any whose lot did not stand.
   */
  toCheck: Set<number>;
  /** Buildings whose ground a change of roads took, for the sim to remove. Never on a copy. */
  lost: Set<number>;
}

const live = new DerivedCache<BuildingState, BuildingIndex>();

/**
 * The `width` columns of a lot from `first` on, or null if `first` is not
 * there or the strip ends before that many.
 */
export function lotColumns(index: CellIndex, first: Column, width: number): Column[] | null {
  if (!columnExists(index, first)) return null;
  const cols: Column[] = [first];
  for (let i = 1; i < width; i++) {
    const next = nextColumn(index, cols[i - 1] as Column);
    if (!next) return null;
    cols.push(next);
  }
  return cols;
}

/** The column a front cell key names, as `segment * CELL_KEY_STRIDE + column` (`unfile`). */
function columnOfKey(key: number): Column {
  const seg = Math.floor(key / STRIDE);
  const rest = key - seg * STRIDE;
  return { seg, side: rest & 1, place: rest >> 1, dir: 0 };
}

/** The first column of building `id` as its row names it. */
function firstColumnOf(b: BuildingState, id: number): Column {
  return { seg: b.firstSeg[id] ?? 0, side: b.firstSide[id] ?? 0, place: b.firstPlace[id] ?? 0, dir: b.dir[id] ?? 0 };
}

/** The back lot's first column of building `id` as its row names it. Only for a through-lot. */
function backColumnOf(b: BuildingState, id: number): Column {
  return { seg: b.backSeg[id] ?? 0, side: b.backSide[id] ?? 0, place: b.backPlace[id] ?? 0, dir: b.backDir[id] ?? 0 };
}

/**
 * A lot as the finder and the index walk it: `width` columns from `first`,
 * `depth` cells back, and on a through-lot the back lot, `width` columns
 * from its own first column on the strip behind, `back.depth` cells back
 * from its road.
 */
export interface LotShape {
  first: Column;
  width: number;
  /** Cells on the first strip. */
  depth: number;
  back: { first: Column; depth: number } | null;
}

/** The fields a row or a new building names its lot by. */
interface LotFields {
  firstSeg: number;
  firstSide: number;
  firstPlace: number;
  dir: number;
  width: number;
  depth: number;
  backSeg: number;
  backSide: number;
  backPlace: number;
  backDir: number;
  backDepth: number;
}

/** The lot `spec` names. */
export function lotShapeOf(spec: LotFields): LotShape {
  return {
    first: { seg: spec.firstSeg, side: spec.firstSide, place: spec.firstPlace, dir: spec.dir },
    width: spec.width,
    depth: spec.depth - spec.backDepth,
    back: spec.backDepth > 0 ? { first: { seg: spec.backSeg, side: spec.backSide, place: spec.backPlace, dir: spec.backDir }, depth: spec.backDepth } : null,
  };
}

/** The lot building `id`'s row names. */
function shapeOfBuilding(b: BuildingState, id: number): LotShape {
  const total = b.depth[id] ?? 0;
  const backDepth = b.backDepth[id] ?? 0;
  return {
    first: firstColumnOf(b, id),
    width: b.width[id] ?? 0,
    depth: total - backDepth,
    back: backDepth > 0 ? { first: backColumnOf(b, id), depth: backDepth } : null,
  };
}

/** Each part of a lot, front then back, as its columns and depth; or null if the strips do not hold it. */
function lotParts(index: CellIndex, shape: LotShape): { cols: Column[]; depth: number }[] | null {
  const front = lotColumns(index, shape.first, shape.width);
  if (!front) return null;
  const parts = [{ cols: front, depth: shape.depth }];
  if (shape.back) {
    const back = lotColumns(index, shape.back.first, shape.width);
    if (!back) return null;
    parts.push({ cols: back, depth: shape.back.depth });
  }
  return parts;
}

/**
 * The corners of a lot's ground as `lotCorners` gives them: at the road and
 * at the back of the first column's near edge, then at the back and at the
 * road of the last column's far edge. On a through-lot the back is the far
 * road's edge, so the four corners hold both strips. Null if the strips do
 * not hold the lot.
 */
export function lotShapeCorners(index: CellIndex, shape: LotShape): number[] | null {
  const front = lotCorners(index, shape.first, shape.width, shape.depth);
  if (!front || !shape.back) return front;
  const back = lotCorners(index, shape.back.first, shape.width, shape.back.depth);
  if (!back) return null;
  // The back lot's first column stands across the block from the front's,
  // so its near edge is at the same end.
  return [front[0] ?? 0, front[1] ?? 0, back[0] ?? 0, back[1] ?? 0, back[6] ?? 0, back[7] ?? 0, front[6] ?? 0, front[7] ?? 0];
}

const isLive = (b: BuildingState, id: number): boolean => ((b.flags[id] ?? 0) & BUILDING_ALIVE) !== 0;

/** Files building `id` on its lot's cells. Returns false, filing nothing, if the strip does not hold the lot. */
function file(bi: BuildingIndex, b: BuildingState, id: number): boolean {
  const shape = shapeOfBuilding(b, id);
  const index = bi.cellIndex;
  // Filed twice without an unfile between, the pollution would count twice.
  unstamp(bi, id);
  bi.chunk[id] = NO_BUILDING;
  fitPlaces(bi, id);
  bi.water[id] = -1;
  bi.value[id] = -1;
  const parts = lotParts(index, shape);
  if (!parts) {
    bi.filed[id] = null;
    return false;
  }
  const rec: number[] = [];
  for (const { cols, depth } of parts) {
    for (const col of cols) {
      const start = localIndex(col.side, col.place, 0);
      let cells = bi.segCells[col.seg];
      if (!cells) {
        cells = new Int32Array(index.segs[col.seg]?.status?.length ?? 0).fill(NO_BUILDING);
        bi.segCells[col.seg] = cells;
      }
      for (let d = 0; d < depth && d < DEPTH; d++) if (cells[start + d] === NO_BUILDING) cells[start + d] = id;
      rec.push(col.seg, start, depth);
    }
  }
  bi.filed[id] = rec;
  const corners = lotShapeCorners(index, shape);
  if (!corners) return true;
  const x = ((corners[0] ?? 0) + (corners[2] ?? 0) + (corners[4] ?? 0) + (corners[6] ?? 0)) / 4;
  const z = ((corners[1] ?? 0) + (corners[3] ?? 0) + (corners[5] ?? 0) + (corners[7] ?? 0)) / 4;
  const chunk = chunkAt(x, z);
  bi.chunk[id] = chunk;
  bi.x[id] = x;
  bi.z[id] = z;
  bi.water[id] = falloff(LAND_VALUE_BALANCE.water, waterDistanceAt(index.terrain, x, z));
  bi.valueChunk[id] = chunk;
  if (bi.byChunk) addToChunk(bi.byChunk, chunk, id);
  // The lot's jobs and room, abandoned or not (M3-24): the building is
  // filed at different times on a city that ran and on one loaded from its
  // save, and the middles the city centre is worked out from must agree.
  const jobs = lotJobs(b, id);
  const room = b.residents[id] ?? 0;
  bi.jobs[id] = jobs;
  bi.room[id] = room;
  addSums(bi.sums, x, z, jobs, room, 1);
  // A landmark's type is not a building type, and it gives off nothing (M4-13).
  const source = ((b.flags[id] ?? 0) & BUILDING_LANDMARK) !== 0 ? 0 : pollutionSourceOf(b.type[id] ?? 0);
  bi.source[id] = source;
  if (source > 0 && bi.pollution) stampPollution(bi.pollution, x, z, source, 1);
  if (source > 0) pollutionMoved(bi, x, z, source);
  return true;
}

/** A lot centre's coordinate in whole eighths of a metre, so sums of them are exact. */
function eighths(v: number): number {
  return Math.floor(v * 8 + 0.5);
}

function addSums(sums: Float64Array, x: number, z: number, jobs: number, room: number, sign: 1 | -1): void {
  if (jobs === 0 && room === 0) return;
  const qx = eighths(x);
  const qz = eighths(z);
  sums[0] = (sums[0] ?? 0) + sign * jobs;
  sums[1] = (sums[1] ?? 0) + sign * jobs * qx;
  sums[2] = (sums[2] ?? 0) + sign * jobs * qz;
  sums[3] = (sums[3] ?? 0) + sign * room;
  sums[4] = (sums[4] ?? 0) + sign * room * qx;
  sums[5] = (sums[5] ?? 0) + sign * room * qz;
}

/**
 * Pollution from an industrial building of density `density` at (x, z) came
 * or went: the grower's candidates look again there, and the land values
 * kept for buildings within reach are worked out again. A value reads the
 * pollution square its lot's centre is in, so the reach takes in a square
 * more than the stamp's radius. The chunks in reach move to a new epoch,
 * so a pass costs nine numbers however many buildings stand there.
 */
function pollutionMoved(bi: BuildingIndex, x: number, z: number, density: number): void {
  const radius = LAND_VALUE_BALANCE.industry[density - 1]?.radius ?? 0;
  const r = radius + LAND_VALUE_BALANCE.squareSize;
  valuesMoved(bi, x - r, z - r, x + r, z + r);
}

/**
 * Land values may have changed for points in the box from (x0, z0) to
 * (x1, z1): the grower's candidates look again there, and the chunks the box
 * touches move to a new epoch, which makes the values kept for buildings
 * in them stale.
 */
function valuesMoved(bi: BuildingIndex, x0: number, z0: number, x1: number, z1: number): void {
  noteLandValueBox(bi.buildings, x0, z0, x1, z1);
  const c0 = chunkAt(x0, z0);
  const c1 = chunkAt(x1, z1);
  const side = CHUNKS_PER_SIDE;
  for (let cz = Math.floor(c0 / side); cz <= Math.floor(c1 / side); cz++) {
    for (let cx = c0 % side; cx <= c1 % side; cx++) bi.chunkEpoch[cz * side + cx] = (bi.chunkEpoch[cz * side + cx] ?? 0) + 1;
  }
}

/** Makes room in the index's typed arrays for building `id`. */
function fitPlaces(bi: BuildingIndex, id: number): void {
  if (id < bi.x.length) return;
  const size = Math.max(64, id + 1, bi.x.length * 2);
  const grow = (a: Float64Array, fill: number) => {
    const out = new Float64Array(size).fill(fill);
    out.set(a);
    return out;
  };
  bi.x = grow(bi.x, 0);
  bi.z = grow(bi.z, 0);
  bi.water = grow(bi.water, -1);
  bi.value = grow(bi.value, -1);
  const growInt = (a: Int32Array) => {
    const out = new Int32Array(size);
    out.set(a);
    return out;
  };
  bi.valueChunk = growInt(bi.valueChunk);
  bi.valueEpoch = growInt(bi.valueEpoch);
}

/** Takes building `id`'s pollution off the grid, and its jobs and room off the sums, from where it was filed. */
function unstamp(bi: BuildingIndex, id: number): void {
  if ((bi.chunk[id] ?? NO_BUILDING) !== NO_BUILDING) {
    addSums(bi.sums, bi.x[id] ?? 0, bi.z[id] ?? 0, bi.jobs[id] ?? 0, bi.room[id] ?? 0, -1);
    bi.jobs[id] = 0;
    bi.room[id] = 0;
  }
  const source = bi.source[id] ?? 0;
  if (source === 0) return;
  if (bi.pollution) stampPollution(bi.pollution, bi.x[id] ?? 0, bi.z[id] ?? 0, source, -1);
  pollutionMoved(bi, bi.x[id] ?? 0, bi.z[id] ?? 0, source);
  bi.source[id] = 0;
}

/**
 * Takes building `id` off the cells it was filed on, from what `file`
 * kept, so it works whatever the row or the roads say now. Adds to `keys`
 * the columns it held, as `segment * CELL_KEY_STRIDE + column`, and
 * returns it.
 */
function unfile(bi: BuildingIndex, id: number, keys: number[] = []): number[] {
  const rec = bi.filed[id];
  if (rec) {
    const segCells = bi.segCells;
    for (let i = 0; i < rec.length; i += 3) {
      const seg = rec[i] as number;
      const start = rec[i + 1] as number;
      const depth = rec[i + 2] as number;
      // A column's front cell is at a multiple of DEPTH in the run.
      keys.push(seg * STRIDE + start / DEPTH);
      const cells = segCells[seg];
      if (!cells) continue;
      const end = Math.min(start + Math.min(depth, DEPTH), cells.length);
      for (let k = start; k < end; k++) if (cells[k] === id) cells[k] = NO_BUILDING;
    }
  }
  bi.filed[id] = null;
  unstamp(bi, id);
  const chunk = bi.chunk[id] ?? NO_BUILDING;
  if (chunk !== NO_BUILDING) bi.byChunk?.get(chunk)?.delete(id);
  bi.chunk[id] = NO_BUILDING;
  if (id < bi.water.length) {
    bi.water[id] = -1;
    bi.value[id] = -1;
  }
  return keys;
}

/** A building index for `cellIndex`, every live building filed in id order. */
function build(b: BuildingState, cellIndex: CellIndex): BuildingIndex {
  const bi: BuildingIndex = {
    cellIndex,
    buildings: b,
    segCells: new Array<Int32Array | null>(cellIndex.segs.length).fill(null),
    chunk: [],
    byChunk: null,
    x: new Float64Array(0),
    z: new Float64Array(0),
    water: new Float64Array(0),
    value: new Float64Array(0),
    valueCentre: { x: 0, z: 0, weight: 0 },
    valueChunk: new Int32Array(0),
    valueEpoch: new Int32Array(0),
    chunkEpoch: new Int32Array(CHUNKS_PER_SIDE * CHUNKS_PER_SIDE),
    source: [],
    pollution: null,
    roadNoise: null,
    stopValue: null,
    jobs: [],
    room: [],
    sums: new Float64Array(6),
    filed: [],
    toCheck: new Set(),
    lost: new Set(),
  };
  for (let id = 0; id < b.flags.length; id++) {
    if (!isLive(b, id)) continue;
    file(bi, b, id);
    if (!stands(cellIndex, b, id)) bi.toCheck.add(id);
  }
  return bi;
}

/** Adds to `out` every building filed on segment `seg`. */
function collect(bi: BuildingIndex, seg: number, out: Set<number>): void {
  const cells = bi.segCells[seg];
  if (!cells) return;
  for (const id of cells) if (id !== NO_BUILDING) out.add(id);
}

/** Brings `bi` up to date with the changes of roads its cell index has seen since it last looked, as the header says. */
function catchUp(state: SimState, bi: BuildingIndex): void {
  const index = bi.cellIndex;
  const watch = index.buildingWatch;
  if (!watch || (watch.relaid.size === 0 && watch.nodes.size === 0)) return;
  const b = state.buildings;
  const affected = new Set<number>();
  for (const seg of watch.relaid.keys()) collect(bi, seg, affected);
  const near = new Set<number>();
  for (const node of watch.nodes) segmentsNear(index, state.roads, node, near);
  for (const seg of near) collect(bi, seg, affected);
  const ids = [...affected].sort((p, q) => p - q);
  // The columns each held, for the grower's candidates: a through-lot whose
  // back road went held columns on a road that did not change, which the
  // candidates would not otherwise look at again.
  const held: Column[] = [];
  for (const id of ids) {
    for (const key of unfile(bi, id)) held.push(columnOfKey(key));
  }
  noteColumns(state, held);
  bi.segCells.length = index.segs.length;
  for (let seg = 0; seg < bi.segCells.length; seg++) bi.segCells[seg] ??= null;
  for (const seg of watch.relaid.keys()) if (seg < bi.segCells.length) bi.segCells[seg] = null;
  if (!index.follows) {
    const move = columnMover(index, watch.relaid.keys());
    /** Moves one of a row's first columns onto its ground; false if the ground has no segment any more. */
    const follow = (id: number, col: Column, set: (to: Column) => void): boolean => {
      if (!watch.relaid.has(col.seg)) return true;
      const old = watch.relaid.get(col.seg) ?? null;
      const to = old ? move(old, col) : null;
      if (!to) return false;
      if (to.seg === col.seg && to.side === col.side && to.place === col.place && to.dir === col.dir) return true;
      set(to);
      noteBuildingChanged(b, id);
      return true;
    };
    for (const id of ids) {
      if (!isLive(b, id)) continue;
      const kept = follow(id, firstColumnOf(b, id), (to) => {
        b.firstSeg[id] = to.seg;
        b.firstSide[id] = to.side;
        b.firstPlace[id] = to.place;
        b.dir[id] = to.dir;
      });
      const backKept =
        (b.backDepth[id] ?? 0) === 0 ||
        follow(id, backColumnOf(b, id), (to) => {
          b.backSeg[id] = to.seg;
          b.backSide[id] = to.side;
          b.backPlace[id] = to.place;
          b.backDir[id] = to.dir;
        });
      if (!kept || !backKept) bi.lost.add(id);
    }
  }
  for (const id of ids) {
    if (!isLive(b, id) || bi.lost.has(id)) continue;
    if (file(bi, b, id)) bi.toCheck.add(id);
    else if (!index.follows) bi.lost.add(id);
  }
  // New ones rather than clear(): see `CellWatch` in zoning/cell-index.ts.
  watch.relaid = new Map();
  watch.nodes = new Set();
}

/**
 * The building index of `state`, with the cells settled and laid out for
 * the roads as they are now, built on first use and caught up with any
 * change of roads since. Buildings are filed in id order, so where two lots
 * overlap, which a well-run city never has, the lower id holds the cell.
 */
function indexOf(state: SimState, settle = true): { bi: BuildingIndex; cellIndex: CellIndex } {
  // Filing follows the segment shapes alone, so a change still settling
  // need not be walked to file. Building the index afresh lists the
  // buildings whose lot does not stand, which needs the statuses.
  const known = live.get(state.buildings);
  const cellIndex = settle || !known ? syncCells(state) : laidOutCells(state);
  const b = state.buildings;
  let bi = known;
  if (!bi || bi.cellIndex !== cellIndex) {
    cellIndex.buildingWatch = { relaid: new Map(), nodes: new Set(), blocked: new Set() };
    bi = build(b, cellIndex);
    live.set(b, bi);
  } else {
    catchUp(state, bi);
  }
  return { bi, cellIndex };
}

/** Builds the building index now if there is none, so a host's load pays for it and not a tick. */
export function prepareBuildingIndex(state: SimState): void {
  indexOf(state);
}

/**
 * Why a building of this zone and density cannot stand on the lot, or null
 * if every one of its cells is there, open, zoned that way and free of
 * buildings. `addBuilding` checks this, so two lots never overlap and the
 * index gives the same answer kept current or built afresh. A null zone
 * takes cells however they are zoned, for a landmark's plan (M4-13).
 */
export function lotProblem(state: SimState, shape: LotShape, zone: number | null, density: number | null): string | null {
  const { bi, cellIndex } = indexOf(state);
  const parts = lotParts(cellIndex, shape);
  if (!parts) return "the strip ends before the lot does";
  const cells = state.cells;
  for (const { cols, depth } of parts) for (const col of cols) {
    const local = localIndex(col.side, col.place, 0);
    const start = (cells.offset[col.seg] ?? 0) + local;
    const held = bi.segCells[col.seg];
    for (let d = 0; d < depth; d++) {
      if (columnStatus(cellIndex, col, d) !== CELL_OPEN) return `a cell of the lot on segment ${col.seg} is blocked`;
      if (zone !== null && (cells.zone[start + d] !== zone || cells.density[start + d] !== density)) return `a cell of the lot on segment ${col.seg} is not zoned for it`;
      if (held && held[local + d] !== NO_BUILDING) return `a cell of the lot on segment ${col.seg} has a building`;
    }
  }
  return null;
}

/**
 * Whether building `id`'s lot is all there and every cell of it open, with
 * the cells as they are now. Its zoning does not count: a rezoned building
 * stands (PRD, "Rezoning").
 */
export function lotStands(state: SimState, id: number): boolean {
  return stands(syncCells(state), state.buildings, id);
}

function stands(cellIndex: CellIndex, b: BuildingState, id: number): boolean {
  const parts = lotParts(cellIndex, shapeOfBuilding(b, id));
  if (!parts) return false;
  for (const { cols, depth } of parts) for (const col of cols) for (let d = 0; d < depth; d++) if (columnStatus(cellIndex, col, d) !== CELL_OPEN) return false;
  return true;
}

/**
 * Whether every cell of building `id`'s lot is there, open and zoned for
 * the zone and density it was built under, with the cells as they are now:
 * whether an abandoned building may come back into use (M3-24).
 */
export function lotZonedFor(state: SimState, id: number): boolean {
  const b = state.buildings;
  const cellIndex = syncCells(state);
  const parts = lotParts(cellIndex, shapeOfBuilding(b, id));
  if (!parts) return false;
  const cells = state.cells;
  const zone = b.zone[id] ?? 0;
  const density = b.density[id] ?? 0;
  for (const { cols, depth } of parts) for (const col of cols) {
    const start = (cells.offset[col.seg] ?? 0) + localIndex(col.side, col.place, 0);
    for (let d = 0; d < depth; d++) {
      if (columnStatus(cellIndex, col, d) !== CELL_OPEN) return false;
      if (cells.zone[start + d] !== zone || cells.density[start + d] !== density) return false;
    }
  }
  return true;
}

/**
 * The density building `id`'s ground is zoned up to, or 0 (M3-14): every
 * cell of its lot is there, open, of the zone it was built under and of one
 * density, higher than the one it was built under. Redevelopment (redevelop.ts)
 * replaces such a building. Reads the first cell first, so a building on
 * ground still zoned for it, nearly every one, costs one read.
 */
export function zonedUpTo(state: SimState, id: number): number {
  const b = state.buildings;
  const cells = state.cells;
  const zone = b.zone[id] ?? 0;
  const built = b.density[id] ?? 0;
  const firstSeg = b.firstSeg[id] ?? 0;
  const front = (cells.offset[firstSeg] ?? 0) + localIndex(b.firstSide[id] ?? 0, b.firstPlace[id] ?? 0, 0);
  const up = cells.density[front] ?? 0;
  if (cells.zone[front] !== zone || up <= built) return 0;
  const cellIndex = syncCells(state);
  const parts = lotParts(cellIndex, shapeOfBuilding(b, id));
  if (!parts) return 0;
  for (const { cols, depth } of parts) for (const col of cols) {
    const start = (cells.offset[col.seg] ?? 0) + localIndex(col.side, col.place, 0);
    for (let d = 0; d < depth; d++) {
      if (columnStatus(cellIndex, col, d) !== CELL_OPEN) return 0;
      if (cells.zone[start + d] !== zone || cells.density[start + d] !== up) return 0;
    }
  }
  return up;
}

/** How a building's ground is zoned against what it was built under, for the readout (M3-14). */
export interface BuildingGround {
  /**
   * "as-built": every cell is zoned as it was built. "zoned-up": every cell
   * is zoned up to a higher density of its zone, one density for every cell,, so it may redevelop.
   * "existing-use": anything else, so it stands as a permitted existing use
   * and the ground rebuilds under its zoning once it is abandoned.
   */
  kind: "as-built" | "zoned-up" | "existing-use";
  /** The zone number and density of the lot's first cell: what the ground would rebuild as. Zone 0 is no zone. */
  zone: number;
  density: number;
}

/** How building `id`'s ground is zoned, as `BuildingGround` says, or null if there is no such building or its lot is not there. */
export function buildingGround(state: SimState, id: number): BuildingGround | null {
  const b = state.buildings;
  if (!Number.isInteger(id) || id < 0 || id >= b.flags.length || !isLive(b, id)) return null;
  const cellIndex = syncCells(state);
  const shape = shapeOfBuilding(b, id);
  if (!lotParts(cellIndex, shape)) return null;
  const cells = state.cells;
  const front = (cells.offset[shape.first.seg] ?? 0) + localIndex(shape.first.side, shape.first.place, 0);
  const zone = cells.zone[front] ?? 0;
  const density = cells.density[front] ?? 0;
  const kind = lotZonedFor(state, id) ? "as-built" : zonedUpTo(state, id) > 0 ? "zoned-up" : "existing-use";
  return { kind, zone, density };
}

/**
 * The slots in `state.cells` of every cell of the lot `shape` names, front
 * strip then back, column by column from the road; or null if the strips
 * do not hold it.
 */
export function lotSlots(state: SimState, shape: LotShape): number[] | null {
  const parts = lotParts(syncCells(state), shape);
  if (!parts) return null;
  const offset = state.cells.offset;
  const out: number[] = [];
  for (const { cols, depth } of parts) for (const col of cols) {
    const start = (offset[col.seg] ?? 0) + localIndex(col.side, col.place, 0);
    for (let d = 0; d < depth; d++) out.push(start + d);
  }
  return out;
}

/** `lotSlots` of building `id`'s lot. */
export function buildingSlots(state: SimState, id: number): number[] | null {
  return lotSlots(state, shapeOfBuilding(state.buildings, id));
}

/** The current index, if there is one, without building or catching it up. */
function current(state: SimState): BuildingIndex | null {
  return live.get(state.buildings) ?? null;
}

/** Files a building just added, if the index exists. Otherwise the next question builds it. */
export function fileBuilding(state: SimState, id: number): void {
  if (!current(state)) return;
  const { bi } = indexOf(state);
  file(bi, state.buildings, id);
}

/**
 * Unfiles a building about to be removed, or whose row is about to change,
 * if the index exists. Returns the columns it held, so the grower can look
 * at them again.
 */
export function unfileBuilding(state: SimState, id: number): Column[] {
  if (!current(state)) return [];
  const { bi } = indexOf(state, false);
  bi.toCheck.delete(id);
  bi.lost.delete(id);
  const cols: Column[] = [];
  for (const key of unfile(bi, id)) cols.push(columnOfKey(key));
  return cols;
}

/**
 * Unfiles buildings about to be removed, as `unfileBuilding` does each,
 * catching the index up once for all of them, and tells the grower's
 * candidates which columns they held. For a command that clears thousands
 * at once (issue #162).
 */
export function unfileBuildings(state: SimState, ids: readonly number[]): void {
  if (!current(state)) return;
  const { bi } = indexOf(state, false);
  const keys: number[] = [];
  // Both are empty nearly always: a building waits in them only until the cells settle.
  const toCheck = bi.toCheck.size > 0 ? bi.toCheck : null;
  const lost = bi.lost.size > 0 ? bi.lost : null;
  for (const id of ids) {
    toCheck?.delete(id);
    lost?.delete(id);
    unfile(bi, id, keys);
  }
  noteFrontColumns(state, keys);
}

/** The chunk building `id` was filed in, or NO_BUILDING, without building the index. For deltas. */
export function filedChunk(state: SimState, id: number): number {
  const bi = current(state);
  return bi && bi.cellIndex === syncCells(state) ? (bi.chunk[id] ?? NO_BUILDING) : NO_BUILDING;
}

/** Whether the building index exists and fits the cells, so a delta can report chunks. */
export function hasBuildingIndex(state: SimState): boolean {
  const bi = current(state);
  return !!bi && bi.cellIndex === syncCells(state);
}

/** By segment id, the building on each cell of its run, or null where none stands. Read only. */
export function segmentBuildings(state: SimState): readonly (Int32Array | null)[] {
  return indexOf(state).bi.segCells;
}

/** The building standing on the cell at `slot` of `state.cells.zone`, or NO_BUILDING. */
export function buildingOnSlot(state: SimState, slot: number): number {
  const { bi } = indexOf(state);
  const offset = state.cells.offset;
  if (!(Number.isInteger(slot) && slot >= 0 && slot < (offset[offset.length - 1] ?? 0))) return NO_BUILDING;
  // The last segment whose run starts at or before the slot.
  let lo = 0;
  let hi = offset.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((offset[mid] ?? 0) <= slot) lo = mid;
    else hi = mid;
  }
  return bi.segCells[lo]?.[slot - (offset[lo] ?? 0)] ?? NO_BUILDING;
}

/**
 * The building standing on each cell of `slots`, slots of `state.cells.zone`,
 * in the same order, NO_BUILDING where none stands or the slot is not a
 * cell's. For a view that draws one chunk at a time: the cost follows the
 * cells asked about, not the city (issue #163).
 */
export function buildingsOnSlots(state: SimState, slots: ArrayLike<number>): Int32Array {
  const { bi } = indexOf(state);
  const offset = state.cells.offset;
  const end = offset[offset.length - 1] ?? 0;
  const out = new Int32Array(slots.length).fill(NO_BUILDING);
  // A chunk's slots come a segment's run at a time, so the last segment found is tried first.
  let seg = -1;
  for (let k = 0; k < slots.length; k++) {
    const slot = slots[k] ?? -1;
    if (!(Number.isInteger(slot) && slot >= 0 && slot < end)) continue;
    seg = segmentOfSlot(offset, slot, seg);
    out[k] = bi.segCells[seg]?.[slot - (offset[seg] ?? 0)] ?? NO_BUILDING;
  }
  return out;
}

/** By slot in `state.cells.zone`, the building on each cell or NO_BUILDING. A new array each call. For tests. */
export function cellBuildings(state: SimState): Int32Array {
  return flatten(state, indexOf(state).bi);
}

function flatten(state: SimState, bi: BuildingIndex): Int32Array {
  const { offset, zone } = state.cells;
  const out = new Int32Array(zone.length).fill(NO_BUILDING);
  bi.segCells.forEach((cells, seg) => cells && out.set(cells.subarray(0, (offset[seg + 1] ?? 0) - (offset[seg] ?? 0)), offset[seg] ?? 0));
  return out;
}

/** What `buildingIndexSets` compares, for one index. */
interface IndexSet {
  cells: Int32Array;
  chunks: number[];
  /** The land value pollution grid (M3-13). */
  pollution: Int32Array;
  /** The sums the city centre reads (M3-13). */
  sums: number[];
}

/**
 * The index as kept and as built afresh from state: the building on every
 * cell by slot, the chunk of every building, the pollution grid and the
 * centre's sums, for tests that check the two never part. One fresh build
 * for all of them, as a soundness check runs this often.
 */
export function buildingIndexSets(state: SimState): { kept: IndexSet; fresh: IndexSet } {
  const { bi, cellIndex } = indexOf(state);
  const fresh = build(state.buildings, cellIndex);
  const set = (x: BuildingIndex): IndexSet => ({
    cells: flatten(state, x),
    chunks: Array.from(state.buildings.flags, (_, id) => (isLive(state.buildings, id) ? (x.chunk[id] ?? NO_BUILDING) : NO_BUILDING)),
    pollution: pollutionOf(x).slice(),
    sums: Array.from(x.sums),
  });
  return { kept: set(bi), fresh: set(fresh) };
}

const BOTH_SIDES = [true, true] as const;

/** What `sidewalkSidesLost` reads of a road type. */
type Sidewalks = { zonable: boolean; zoneLeft: boolean; zoneRight: boolean };

/**
 * Which sides of a segment, left then right as it is before the change,
 * have a sidewalk on type `from` and none on type `to` (#901): their cells
 * close. `reverse` swaps the segment's ends, so its left gets `to`'s right
 * edge.
 */
export function sidewalkSidesLost(from: Sidewalks, to: Sidewalks, reverse: boolean): [boolean, boolean] {
  if (!from.zonable) return [false, false];
  const left = to.zonable && (reverse ? to.zoneRight : to.zoneLeft);
  const right = to.zonable && (reverse ? to.zoneLeft : to.zoneRight);
  return [from.zoneLeft && !left, from.zoneRight && !right];
}

/**
 * The ids of the buildings filed on segment `seg` with a cell on its left
 * side (`sides[0]`) or its right (`sides[1]`), ascending.
 */
export function buildingsOnSides(state: SimState, seg: number, sides: readonly [boolean, boolean]): number[] {
  const { bi } = indexOf(state);
  const cells = bi.segCells[seg];
  if (!cells) return [];
  const out = new Set<number>();
  for (let local = 0; local < cells.length; local++) {
    if (!sides[Math.floor(local / DEPTH) % 2]) continue;
    const id = cells[local] ?? NO_BUILDING;
    if (id !== NO_BUILDING) out.add(id);
  }
  return [...out].sort((p, q) => p - q);
}

/** The ids of the buildings filed on any of `segs`, ascending. */
export function buildingsOnSegments(state: SimState, segs: Iterable<number>): number[] {
  const { bi } = indexOf(state);
  const out = new Set<number>();
  for (const seg of segs) collect(bi, seg, out);
  return [...out].sort((p, q) => p - q);
}

/**
 * The ids of the buildings filed on segment `seg` with a cell on the
 * stretch from curve parameter `from` to `to` along it, ascending: those a
 * cut there would leave on the piece between (roads/edit.ts). Each cell
 * goes to the piece its anchor cell falls in, as when the cut is made.
 */
export function buildingsOnStretch(state: SimState, seg: number, from: number, to: number, sides: readonly [boolean, boolean] = BOTH_SIDES): number[] {
  const { bi } = indexOf(state);
  const cells = bi.segCells[seg];
  if (!cells) return [];
  const net = state.roads;
  const anchor = readAnchor(net, seg);
  const road = measureCurve(anchor.ax, anchor.az, anchor.cx, anchor.cz, anchor.bx, anchor.bz);
  const along = (u: number) => (u === 0 ? anchor.tA : u === 1 ? anchor.tB : anchor.tA + u * (anchor.tB - anchor.tA));
  const CELL = ZONING_BALANCE.cellSize;
  const all = anchorSpan(road, anchor.tA, anchor.tB, CELL);
  const part = anchorSpan(road, along(from), along(to), CELL);
  const places = all.to - all.from;
  const out = new Set<number>();
  for (let place = 0; place < places; place++) {
    const k = all.reversed ? all.from + places - 1 - place : all.from + place;
    if (k < part.from || k >= part.to) continue;
    for (let side = 0; side < 2; side++) {
      if (!sides[side]) continue;
      for (let depth = 0; depth < DEPTH; depth++) {
        const id = cells[localIndex(side, place, depth)] ?? NO_BUILDING;
        if (id !== NO_BUILDING) out.add(id);
      }
    }
  }
  return [...out].sort((p, q) => p - q);
}

/**
 * `buildingsOnCells` as the building index stands now, kept through a
 * change of roads made after it: the buildings on cells of the index as it
 * was. For a command that builds and then asks what its build would clear,
 * before the cells are laid out for it (`buildGridOnOpenGround`). Good
 * until the building index is next queried, so ask before anything else
 * reads it.
 */
export function buildingsOnCellsBefore(state: SimState): (keys: readonly number[], stride: number) => number[] {
  const segCells = indexOf(state).bi.segCells.slice();
  return (keys, stride) => {
    const out = new Set<number>();
    for (const key of keys) {
      const seg = Math.floor(key / stride);
      const id = segCells[seg]?.[key - seg * stride] ?? NO_BUILDING;
      if (id !== NO_BUILDING) out.add(id);
    }
    return [...out].sort((p, q) => p - q);
  };
}

/** The ids of the buildings filed on any cell of `keys`, as `segment * CELL_KEY_STRIDE + place in its run`, ascending. */
export function buildingsOnCells(state: SimState, keys: readonly number[], stride: number): number[] {
  const { bi } = indexOf(state);
  const out = new Set<number>();
  for (const key of keys) {
    const seg = Math.floor(key / stride);
    const id = bi.segCells[seg]?.[key - seg * stride] ?? NO_BUILDING;
    if (id !== NO_BUILDING) out.add(id);
  }
  return [...out].sort((p, q) => p - q);
}

/** Whether the sim has buildings to remove or check (upkeep.ts), without building the index. */
export function buildingWorkDue(state: SimState): boolean {
  const bi = current(state);
  if (!bi) return state.buildings.flags.length > 0;
  const watch = bi.cellIndex.buildingWatch;
  return bi.toCheck.size > 0 || bi.lost.size > 0 || (!!watch && (watch.blocked.size > 0 || watch.relaid.size > 0 || watch.nodes.size > 0));
}

/** The buildings a change of roads took the ground of, ascending, and forgets them. */
export function takeLostBuildings(state: SimState): number[] {
  const { bi } = indexOf(state, false);
  const ids = [...bi.lost].sort((p, q) => p - q);
  // A new set rather than clear(): see `CellWatch` in zoning/cell-index.ts.
  if (bi.lost.size > 0) bi.lost = new Set();
  return ids;
}

/**
 * The buildings to check against the cells now, ascending, and forgets
 * them: the ones waiting (`BuildingIndex.toCheck`) and the ones on a
 * segment where a cell stopped being open. Only once the cells have
 * settled.
 */
export function takeBuildingsToCheck(state: SimState): number[] {
  const { bi, cellIndex } = indexOf(state);
  const watch = cellIndex.buildingWatch;
  const set = bi.toCheck;
  if (watch) for (const seg of watch.blocked) collect(bi, seg, set);
  const ids = [...set].sort((p, q) => p - q);
  bi.toCheck = new Set();
  // A new set rather than clear(): see `CellWatch` in zoning/cell-index.ts.
  if (watch && watch.blocked.size > 0) watch.blocked = new Set();
  return ids;
}

/** `bi`'s pollution grid, built from every filed industrial building if it has none yet. */
function pollutionOf(bi: BuildingIndex): Int32Array {
  if (bi.pollution) return bi.pollution;
  const grid = createPollutionGrid();
  for (let id = 0; id < bi.source.length; id++) {
    const source = bi.source[id] ?? 0;
    if (source > 0) stampPollution(grid, bi.x[id] ?? 0, bi.z[id] ?? 0, source, 1);
  }
  bi.pollution = grid;
  return grid;
}

/**
 * Pollution from industry by square (landvalue/pollution.ts), with the
 * buildings filed as they stand now. Read only. Derived: it follows from
 * the buildings in state and the cells, whenever it is first built.
 */
export function pollutionGrid(state: SimState): Int32Array {
  // Filing follows the segment shapes alone, so a change still settling
  // need not be walked here, inside whatever tick or pointer move asked.
  return pollutionOf(indexOf(state, false).bi);
}

/**
 * The pollution grid as kept and as built afresh from state, for tests
 * that check the two never part.
 */
export function pollutionSets(state: SimState): { kept: Int32Array; fresh: Int32Array } {
  const { bi, cellIndex } = indexOf(state);
  const kept = pollutionOf(bi).slice();
  return { kept, fresh: pollutionOf(build(state.buildings, cellIndex)) };
}

/**
 * `bi`'s road noise, brought up to date with `state`: built from every
 * segment if it has none yet, else caught up with the landings and road
 * commands since. Each change tells the grower's candidates and the values
 * kept for buildings where it was. `partLanded` as for `catchUpLandGrids`.
 */
function roadNoiseOf(bi: BuildingIndex, state: SimState, partLanded = false): RoadNoise {
  let noise = bi.roadNoise;
  if (!noise) {
    noise = createRoadNoise();
    catchUpRoadNoise(noise, state);
    bi.roadNoise = noise;
    // Anything worked out before had no traffic in it: all of it again.
    valuesMoved(bi, -Infinity, -Infinity, Infinity, Infinity);
    return noise;
  }
  if (roadNoiseBehind(noise, state)) catchUpRoadNoise(noise, state, (x0, z0, x1, z1) => valuesMoved(bi, x0, z0, x1, z1), partLanded);
  return noise;
}

/**
 * `bi`'s served stop points, brought up to date with `state`: built from
 * every stop if it has none yet, else caught up with the landings and stop
 * changes since. Each change tells the grower's candidates and the values
 * kept for buildings where it was.
 */
function stopValueOf(bi: BuildingIndex, state: SimState): StopValue {
  let value = bi.stopValue;
  if (!value) {
    value = createStopValue();
    bi.stopValue = value;
    catchUpStopValue(value, state, (x0, z0, x1, z1) => valuesMoved(bi, x0, z0, x1, z1));
    return value;
  }
  if (stopValueBehind(value, state)) catchUpStopValue(value, state, (x0, z0, x1, z1) => valuesMoved(bi, x0, z0, x1, z1));
  return value;
}

/**
 * The grids a land value reads, current with state: pollution from
 * industry, road noise and served bus stops by square, and congestion by segment. Read only.
 * Derived: each follows from state, whenever it is first built.
 * `partLanded` as for `catchUpLandGrids`.
 */
export function landGrids(state: SimState, partLanded = false): LandGrids {
  // As for the pollution grid: filing follows the segment shapes alone.
  const { bi } = indexOf(state, false);
  const noise = roadNoiseOf(bi, state, partLanded);
  const stops = stopValueOf(bi, state);
  return { pollution: pollutionOf(bi), noise: noise.grid, congestion: noise.congestion, busStop: stops.grid };
}

/** Whether the road noise and congestion are built and behind the traffic in state, or the served stop points behind the stops and lines' paths, without catching them up: for tests (#626). */
export function landGridsBehind(state: SimState): boolean {
  const bi = current(state);
  return (bi?.roadNoise != null && roadNoiseBehind(bi.roadNoise, state)) || (bi?.stopValue != null && stopValueBehind(bi.stopValue, state));
}

/** The served stop points by square as kept and as built afresh from state, for tests that check the two never part (M6-13). */
export function stopValueSets(state: SimState): { kept: Uint8Array; fresh: Uint8Array } {
  const kept = landGrids(state).busStop.slice();
  const fresh = createStopValue();
  catchUpStopValue(fresh, state);
  return { kept, fresh: fresh.grid };
}

/**
 * Brings the road noise and congestion up to date with the traffic in
 * state, if the building index and its road noise are built and behind.
 * The step calls it right after background jobs land (derived.ts,
 * `catchUpAfterJobs`), so the catch-up of an assignment's landing part is
 * paid where the part lands, and not by the first system to read a land
 * value on that tick: that was the tax sweep, whose slice it put at 20 to 40
 * times its usual cost (#626). Builds nothing: a city that has never asked
 * builds them on first use. `partLanded` says this tick's part of a landing
 * is in state already, as it is when the step calls it, so the next
 * catch-up need not walk that part again (#1049).
 */
export function catchUpLandGrids(state: SimState, partLanded = false): void {
  if (landGridsBehind(state)) landGrids(state, partLanded);
}

/**
 * The road noise grid and congestion as kept and as built afresh from
 * state, for tests that check the two never part.
 */
export function roadNoiseSets(state: SimState): { kept: { noise: Int32Array; congestion: Uint8Array }; fresh: { noise: Int32Array; congestion: Uint8Array } } {
  const kept = landGrids(state);
  const fresh = createRoadNoise();
  catchUpRoadNoise(fresh, state);
  const n = Math.max(kept.congestion.length, fresh.congestion.length);
  const pad = (c: Uint8Array) => {
    const out = new Uint8Array(n);
    out.set(c);
    return out;
  };
  return { kept: { noise: kept.noise.slice(), congestion: pad(kept.congestion) }, fresh: { noise: fresh.grid, congestion: pad(fresh.congestion) } };
}

/**
 * The city's jobs and room in homes, each with the middle of the lots
 * that hold them, from the sums the index keeps: the same numbers on every
 * machine however the index was built. A middle is 0, 0 where its weight is.
 */
export function jobAndHomeMiddles(state: SimState): { jobs: number; jobX: number; jobZ: number; room: number; roomX: number; roomZ: number } {
  const sums = indexOf(state).bi.sums;
  const [jobs = 0, jx = 0, jz = 0, room = 0, rx = 0, rz = 0] = sums;
  const mid = (sum: number, weight: number) => (weight > 0 ? sum / weight / 8 : 0);
  return { jobs, jobX: mid(jx, jobs), jobZ: mid(jz, jobs), room, roomX: mid(rx, room), roomZ: mid(rz, room) };
}

/** The index's sums as kept and as built afresh from state, for tests that check the two never part. */
export function middleSums(state: SimState): { kept: number[]; fresh: number[] } {
  const { bi, cellIndex } = indexOf(state);
  return { kept: Array.from(bi.sums), fresh: Array.from(build(state.buildings, cellIndex).sums) };
}

/**
 * Calls `visit` with every live building whose lot is there and its lot's
 * centre, in id order, so sums over them come out the same on every
 * machine.
 */
export function forPlacedBuildings(state: SimState, visit: (id: number, x: number, z: number) => void): void {
  const { bi } = indexOf(state);
  const b = state.buildings;
  for (let id = 0; id < b.flags.length; id++) {
    if (!isLive(b, id) || (bi.chunk[id] ?? NO_BUILDING) === NO_BUILDING) continue;
    visit(id, bi.x[id] ?? 0, bi.z[id] ?? 0);
  }
}

/**
 * By building id: where its lot's centre is, the land value points water
 * gives it, -1 where its lot is not there, and the value kept for it, -1
 * where it must be worked out again, with the centre those values are for.
 * The index's own arrays, good until the next change of buildings or roads.
 * For land value (landvalue/land-value.ts, M3-25), which reads many at once
 * and alone writes `value` and `valueCentre`.
 */
export function lotCentres(state: SimState): {
  x: Float64Array;
  z: Float64Array;
  water: Float64Array;
  value: Float64Array;
  valueCentre: { x: number; z: number; weight: number };
  valueChunk: Int32Array;
  valueEpoch: Int32Array;
  chunkEpoch: Int32Array;
} {
  // As for the pollution grid: filing follows the segment shapes alone.
  const { bi } = indexOf(state, false);
  return { x: bi.x, z: bi.z, water: bi.water, value: bi.value, valueCentre: bi.valueCentre, valueChunk: bi.valueChunk, valueEpoch: bi.valueEpoch, chunkEpoch: bi.chunkEpoch };
}

/** The 500 m chunk building `id`'s lot centre is in, or NO_BUILDING for no such building. */
export function buildingChunk(state: SimState, id: number): number {
  const b = state.buildings;
  if (!Number.isInteger(id) || id < 0 || id >= b.flags.length || !isLive(b, id)) return NO_BUILDING;
  // Filing needs only the shapes, so a change of cells still settling is not walked for it.
  return indexOf(state, false).bi.chunk[id] ?? NO_BUILDING;
}

/**
 * By building id: the 500 m chunk its lot's centre is in, NO_BUILDING for
 * none, for a reader that asks of every building in a pass (job matching,
 * M3-09). Read only: the array is the index's own, and good until the next
 * change of buildings or roads.
 */
export function buildingChunks(state: SimState): readonly number[] {
  return indexOf(state, false).bi.chunk;
}

/** The ids of the buildings whose lot's centre is in 500 m chunk `chunk`, ascending. */
export function buildingsInChunk(state: SimState, chunk: number): number[] {
  const { bi } = indexOf(state);
  if (!bi.byChunk) {
    bi.byChunk = new Map();
    for (let id = 0; id < bi.chunk.length; id++) {
      const at = bi.chunk[id] ?? NO_BUILDING;
      if (at !== NO_BUILDING) addToChunk(bi.byChunk, at, id);
    }
  }
  return [...(bi.byChunk.get(chunk) ?? [])].sort((p, q) => p - q);
}

function addToChunk(byChunk: Map<number, Set<number>>, chunk: number, id: number): void {
  let set = byChunk.get(chunk);
  if (!set) byChunk.set(chunk, (set = new Set()));
  set.add(id);
}

/** One building as a view draws it: its row and the four corners of its lot. */
export interface BuildingInfo {
  id: number;
  firstSeg: number;
  firstSide: number;
  firstPlace: number;
  dir: number;
  width: number;
  /** The whole lot's depth, both strips together on a through-lot. */
  depth: number;
  backSeg: number;
  backSide: number;
  backPlace: number;
  backDir: number;
  /** Cells of `depth` on the back strip of a through-lot; 0 for a lot on one strip. */
  backDepth: number;
  zone: number;
  density: number;
  type: number;
  residents: number;
  /** The jobs it offers, from its type and lot (jobs.ts); 0 for a type with none. Not a column: derived from the row. */
  jobs: number;
  /** What it is worth in whole dollars, from its floor space and the land value at its lot's centre (economy/value.ts, M4-01). Not a column. */
  value: number;
  variant: number;
  builtAt: number;
  /**
   * The lot's corners as x0, z0, ..., x3, z3: at the road and at the back of
   * its first column's near edge, then at the back and at the road of its
   * last column's far edge. On a through-lot the back is the far road's
   * edge, so the corners hold both strips. Null if the lot's cells are not
   * there.
   */
  corners: number[] | null;
  /** The 500 m chunk its lot's centre is in, or NO_BUILDING. */
  chunk: number;
  /** Whether it stands vacant, and whether it is abandoned (M3-24), from its flags. Not columns: the readout and the renderer read them (M3-17). */
  vacant: boolean;
  abandoned: boolean;
  /** Whether it is a landmark, whose `type` is its place in `ECONOMY.landmarks`, not in `BUILDING_TYPES` (M4-13), or a bus station. */
  landmark: boolean;
  /** Whether it is a bus station, beside `landmark`, whose `type` is its place in `ECONOMY.busStations` (M6-23). */
  station: boolean;
}

/** Building `id` with its lot's corners, or null if there is no such building. */
export function buildingInfo(state: SimState, id: number): BuildingInfo | null {
  const b = state.buildings;
  if (!Number.isInteger(id) || id < 0 || id >= b.flags.length || !isLive(b, id)) return null;
  const { bi, cellIndex } = indexOf(state);
  const row = Object.fromEntries(BUILDING_ARRAYS.filter((key) => key !== "flags").map((key) => [key, b[key][id] ?? 0])) as Omit<
    BuildingInfo,
    "id" | "jobs" | "value" | "corners" | "chunk" | "vacant" | "abandoned" | "landmark" | "station"
  >;
  const flags = b.flags[id] ?? 0;
  return {
    id,
    ...row,
    jobs: buildingJobs(b, id),
    value: propertyValue(state, id),
    corners: lotShapeCorners(cellIndex, shapeOfBuilding(b, id)),
    chunk: bi.chunk[id] ?? NO_BUILDING,
    vacant: (flags & BUILDING_VACANT) !== 0,
    abandoned: (flags & BUILDING_ABANDONED) !== 0,
    landmark: (flags & BUILDING_LANDMARK) !== 0,
    station: (flags & BUILDING_STATION) !== 0,
  };
}
