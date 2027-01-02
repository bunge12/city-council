// The grower's candidates in land value order (M3-25, #184, PRD "Land
// value"). The grower takes the free front cell of a zone with the highest
// land value first, and of two the same value the lower cell, the one that
// comes first in slot order. So the order follows from state alone, as the
// candidates do (candidates.ts), and a city loaded mid-growth takes the
// same cells as one that never stopped.
//
// Derived data, kept beside the candidates and current with them, so the
// grower never scans the city for its best cell. A cell's value is
// `base + road + water + centre - pollution - congestion - noise`, held to
// 0..100 (landvalue/land-value.ts). Its road and water points, `s` here, do
// not change while the cell is a candidate, since a change of roads looks at
// its segment again. The centre moves once a game month, pollution moves
// with industry, and congestion and noise when an assignment lands or a
// road changes (M5-17), so those are read when the order is asked.
//
// The candidates of each zone are kept in squares of `TILE` metres. Each
// square keeps the best of its own candidates, its value and key, good
// until the centre moves, pollution, noise or congestion changes on the square or that
// candidate leaves. A query takes the best of the squares whose best is
// good, then looks again at the others whose bound could beat it, highest
// bound first. A square's bound is its highest `s` plus the centre's points
// at the square's nearest point: pollution, congestion and noise only take away, and the centre
// gives most where it is nearest. So a query costs a pass over the zone's
// squares and a look at the few whose best is stale.
//
// A cell where no lot fits is set aside (`setAside`): it leaves the order
// until its ground changes, so the grower does not try it again on every
// building (PRD "The grower"). Whether a lot fits at a cell follows from the
// cells, the buildings and the roads, and a try spends nothing from the
// generator, so a set-aside cell is only a cell the grower would try and
// pass over. It must come back whenever a try could now succeed, or a city
// loaded from a save, which has none set aside, would part from one that
// never stopped. A try at a cell reads its own strip, out to the ends of the
// free run it lies on (lots.ts, `freeFrontage`), and for a through-lot the
// strip across the block and which block each strip faces. So zoning
// painted, a building added and a building removed each bring back the
// cells on the runs their columns touch (`bringBackNear`), and zoning or a
// removal also the set-aside cells whose try looked across the block, where
// its segment meets the box round what the try read there. A change of
// roads does the same from the cells whose status it changed, at any depth,
// from the ends of each segment it laid out again, whose own cells come
// back new, and from each building it filed again.
//
// What a try read is noted when the cell is set aside (#426, lots.ts,
// `LotReads`), not guessed from its zone. On a strip too short for a
// through-lot the finder never looks across the block, so such a cell comes
// back only for its own run, as a plain cell does. One that looked across
// notes a box round all it read there, the ground near the back of its
// strip and each segment whose cells it read out to `CELL_SLACK`, and only
// a change on a segment that meets it brings the cell back
// (`bringBackThroughNear`). A try whose every block test passed finds
// nothing with other blocks either. A try a block test turned a
// through-lot away from, most often because its strip faces no block,
// waits on the sides of roads whose blocks it read: a change of roads can
// close a block or join two anywhere round them, far from any cell it
// changed, so it comes back once one of those sides faces something new,
// its face walked again by the block index (`bringBackBlocked`,
// roads/blocks.ts). Until #426 every set-aside cell of a zone and density
// that grows through-lots, C3 and I3, came back on every change of roads
// anywhere in the city, and on zoning within 1.2 km. In a soak city of
// 470,000 there were 300 to 450 of them, and the grower spent 10 to 22 ms
// a tick trying them all again a few ticks after each road command.

import { roadAccessId } from "../roads/types";
import type { SimState } from "../state";
import { terrainOf } from "../terrain/cache";
import { TERRAIN_BALANCE, mapSize } from "../terrain/terrain";
import { LAND_VALUE_BALANCE, LAND_VALUE_MAX, falloff } from "../landvalue/balance";
import { pollutionAt } from "../landvalue/pollution";
import { stopPointsAt } from "../landvalue/bus-stops";
import { congestionOf, noiseAt } from "../landvalue/road-noise";
import type { LandGrids } from "../landvalue/grids";
import { waterDistanceAt } from "../landvalue/water";
import { CELL_KEY_STRIDE } from "../zoning/cell-changes";
import { frontCellCornersIn, nextColumnInto, type CellIndex, type Column } from "../zoning/cell-index";
import type { RoadNetwork } from "../roads/network";
import { ZONING_BALANCE } from "../zoning/balance";
import { CELL_SLACK, FRONTAGE_REACH, type LotReads } from "./lots";
import { blockWalks, faceWalkedSince, type BlockIndex } from "../roads/blocks";

/** The side of a square the order keeps candidates in, in metres. */
const TILE = 256;
/** Squares along each side of the map. */
const SIDE = Math.ceil(mapSize(TERRAIN_BALANCE) / TILE);
const ZONES = ZONING_BALANCE.zones.length;
/** No square: a column that is not in the order. */
const NO_TILE = -1;

interface Tile {
  /** Where on the map: column and row of squares. */
  tx: number;
  tz: number;
  /** The zone number whose candidates it keeps. */
  zone: number;
  /** Its candidates, as `segment * CELL_KEY_STRIDE + column`, with their road and water points and where each cell's centre is. */
  keys: number[];
  s: number[];
  x: number[];
  z: number[];
  /** At least the highest `s` of its candidates: it is not lowered when one leaves, so it stays a bound. */
  maxS: number;
  /** The order's `epoch` the best below was found for, or -1 when it must be looked for again. */
  epoch: number;
  bestValue: number;
  bestKey: number;
  /**
   * Set when its best leaves while the best is good: the grower took it or
   * set it aside. The next look ranks every candidate (`rankKeys`).
   */
  bestTaken: boolean;
  /**
   * Its candidates as the last look found them, by value from the highest,
   * the lower key of two the same, and each value: while nothing has been
   * filed in the square and its values hold (`rankEpoch`), the best of the
   * candidates still in it is the first of these still in it (#1018).
   */
  rankKeys: number[];
  rankValues: number[];
  /** Where in `rankKeys` the best was taken from. */
  rankAt: number;
  /** The order's `epoch` the ranking holds for, or -1 when it holds for none. */
  rankEpoch: number;
}

/** Per segment: what the order knows of each column, by `place * 2 + side`. */
interface SegColumns {
  /** The square it is filed in, as `tz * SIDE + tx`, or NO_TILE. */
  tile: Int32Array;
  /** Its place in the square's lists. */
  pos: Int32Array;
  /** Its zone number, while it is a candidate, filed or set aside; 0 otherwise. */
  zone: Uint8Array;
  /** 1 while set aside. */
  aside: Uint8Array;
  /** The order's `setAsideCount` when it was last set aside. */
  stamp: Int32Array;
  s: Int16Array;
  x: Float64Array;
  z: Float64Array;
  /**
   * 1 once `s`, `x` and `z` have been worked out. They follow from the
   * segment's cells and the terrain alone, which hold until the segment is
   * laid out again and `resetSegment` starts it afresh, so a column rezoned
   * from one zone to another is filed again without working them out again
   * (issue #496).
   */
  placed: Uint8Array;
}

/** A set-aside cell whose try looked across the block: the box round what it read there (lots.ts, `LotReads`), which a change inside brings it back for. */
interface ThroughWait {
  key: number;
  /** Its column's `stamp` when it was set aside. */
  stamp: number;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** A set-aside cell whose try a block test turned a through-lot away from: the sides of roads whose blocks it read, which bring it back when one faces something new (#426). */
interface BlockWait {
  key: number;
  /** Its column's `stamp` when it was set aside, so a wait left from before it last came back is known. */
  stamp: number;
  /** The block index's `blockWalks` when it was set aside. */
  walks: number;
  /** Each side of a road whose block its try read, once, as `LotReads.sides` has them. */
  sides: Int32Array;
}

export interface LotOrder {
  /** By zone number, 0 unused: the squares with candidates of that zone. */
  tiles: Map<number, Tile>[];
  /** By segment id. */
  segs: (SegColumns | null)[];
  /** Bumped when the centre moves, which makes every square's best stale. */
  epoch: number;
  /** The centre the epoch is for. */
  cx: number;
  cz: number;
  cw: number;
  /** Candidates set aside now. */
  asideCount: number;
  /** Set-aside cells whose try looked across the block for a through-lot (M2-14, #426), with the box round what it read there. One may be listed after it came back; its stamp says. */
  asideThrough: ThroughWait[];
  /** Set-aside cells whose try a block test turned a through-lot away from, and what each waits on (#426). One may be listed after it came back; its stamp says. */
  asideBlocks: BlockWait[];
  /** The block index the waits in `asideBlocks` read, and its `blockWalks` when they were last looked at. */
  blockIndex: BlockIndex | null;
  blockWalks: number;
  /** Cells tried and set aside, ever: for tests that count the grower's tries. */
  setAsideCount: number;
  /**
   * Candidates added since the grower last asked, as keys, not yet filed in
   * a square: working out where each is and its points waits for the
   * grower's next ask (`fileWaiting`), so a command that frees thousands of
   * cells does not pay for it in its own step. A key may be listed twice, or
   * after it stopped being a candidate; its columns say.
   */
  waiting: number[];
}

export function createLotOrder(): LotOrder {
  return { tiles: Array.from({ length: ZONES + 1 }, () => new Map<number, Tile>()), segs: [], epoch: 0, cx: 0, cz: 0, cw: 0, asideCount: 0, asideThrough: [], asideBlocks: [], blockIndex: null, blockWalks: 0, setAsideCount: 0, waiting: [] };
}

/** Makes room in the order for a segment with `columns` columns, dropping whatever it held. Its candidates must be taken out first. */
export function resetSegment(order: LotOrder, seg: number, columns: number): void {
  while (order.segs.length <= seg) order.segs.push(null);
  if (columns === 0) {
    order.segs[seg] = null;
    return;
  }
  order.segs[seg] = {
    tile: new Int32Array(columns).fill(NO_TILE),
    pos: new Int32Array(columns),
    zone: new Uint8Array(columns),
    aside: new Uint8Array(columns),
    stamp: new Int32Array(columns),
    s: new Int16Array(columns),
    x: new Float64Array(columns),
    z: new Float64Array(columns),
    placed: new Uint8Array(columns),
  };
}

/** Takes every candidate of `seg` out of the order. */
export function dropSegment(order: LotOrder, seg: number): void {
  const cols = order.segs[seg];
  if (!cols) return;
  for (let col = 0; col < cols.zone.length; col++) if ((cols.zone[col] ?? 0) !== 0) removeCandidate(order, seg, col);
}

/** The base, road and water points of land at (x, z) fronting a road of type `roadType`. */
function staticPoints(state: SimState, x: number, z: number, roadType: number): number {
  const lv = LAND_VALUE_BALANCE;
  const id = roadAccessId(state.roads, roadType);
  const road = id === undefined ? 0 : (lv.roadAccess[id] ?? 0);
  return lv.base + road + falloff(lv.water, waterDistanceAt(terrainOf(state.seed), x, z));
}

/** Scratch for a cell's corners, one call at a time. */
const quad = new Float64Array(8);

/** Most keys `waiting` holds before they are filed without waiting for the grower, so a city that never grows does not gather them forever. */
const MOST_WAITING = 1 << 20;

/** Adds the candidate at column `col` of `seg`, of zone `zone`, to the order, to be filed on the grower's next ask. */
export function addCandidate(order: LotOrder, state: SimState, index: CellIndex, seg: number, col: number, zone: number): void {
  const cols = order.segs[seg];
  if (!cols) throw new Error(`segment ${seg} has no columns in the lot order`);
  cols.zone[col] = zone;
  cols.aside[col] = 0;
  order.waiting.push(seg * CELL_KEY_STRIDE + col);
  if (order.waiting.length > MOST_WAITING) fileWaiting(order, state, index);
}

/** Files every candidate waiting, as the header of `waiting` says. */
export function fileWaiting(order: LotOrder, state: SimState, index: CellIndex): void {
  const waiting = order.waiting;
  if (waiting.length === 0) return;
  order.waiting = [];
  for (const key of waiting) {
    const seg = Math.floor(key / CELL_KEY_STRIDE);
    const col = key - seg * CELL_KEY_STRIDE;
    const cols = order.segs[seg];
    if (!cols || (cols.zone[col] ?? 0) === 0 || cols.tile[col] !== NO_TILE || cols.aside[col] === 1) continue;
    if (cols.placed[col] === 1) file(order, seg, col);
    else place(order, state, index, seg, col);
  }
}

/** Works out where candidate `col` of `seg` is and its road and water points, and files it. */
function place(order: LotOrder, state: SimState, index: CellIndex, seg: number, col: number): void {
  const cols = order.segs[seg] as SegColumns;
  const q = frontCellCornersIn(index, seg, col, quad);
  if (!q) throw new Error(`no cell at column ${col} of segment ${seg}`);
  // As `landValueAt` measures a cell: at the mean of its corners.
  const x = ((q[0] ?? 0) + (q[2] ?? 0) + (q[4] ?? 0) + (q[6] ?? 0)) / 4;
  const z = ((q[1] ?? 0) + (q[3] ?? 0) + (q[5] ?? 0) + (q[7] ?? 0)) / 4;
  cols.s[col] = staticPoints(state, x, z, state.roads.segType[seg] ?? 0);
  cols.x[col] = x;
  cols.z[col] = z;
  cols.placed[col] = 1;
  file(order, seg, col);
}

/** Puts a candidate the order holds the details of into its square. */
function file(order: LotOrder, seg: number, col: number): void {
  const cols = order.segs[seg] as SegColumns;
  const x = cols.x[col] ?? 0;
  const z = cols.z[col] ?? 0;
  const tx = Math.min(SIDE - 1, Math.max(0, Math.floor(x / TILE)));
  const tz = Math.min(SIDE - 1, Math.max(0, Math.floor(z / TILE)));
  const at = tz * SIDE + tx;
  const zone = cols.zone[col] ?? 0;
  const tiles = order.tiles[zone] as Map<number, Tile>;
  let tile = tiles.get(at);
  if (!tile) {
    tile = { tx, tz, zone, keys: [], s: [], x: [], z: [], maxS: -Infinity, epoch: -1, bestValue: -1, bestKey: Infinity, bestTaken: false, rankKeys: [], rankValues: [], rankAt: 0, rankEpoch: -1 };
    tiles.set(at, tile);
  }
  const s = cols.s[col] ?? 0;
  const key = seg * CELL_KEY_STRIDE + col;
  cols.tile[col] = at;
  cols.pos[col] = tile.keys.length;
  tile.keys.push(key);
  tile.s.push(s);
  tile.x.push(x);
  tile.z.push(z);
  if (s > tile.maxS) tile.maxS = s;
  // A best that is good stays good with one more candidate only if it still beats it, which needs its value: look again.
  tile.epoch = -1;
  tile.rankEpoch = -1;
}

/** Takes a filed candidate out of its square, leaving its details. */
function unfile(order: LotOrder, seg: number, col: number): void {
  const cols = order.segs[seg] as SegColumns;
  const at = cols.tile[col] ?? NO_TILE;
  if (at === NO_TILE) return;
  const tiles = order.tiles[cols.zone[col] ?? 0] as Map<number, Tile>;
  const tile = tiles.get(at) as Tile;
  const pos = cols.pos[col] ?? 0;
  const last = tile.keys.length - 1;
  const key = tile.keys[pos] as number;
  if (pos !== last) {
    const moved = tile.keys[last] as number;
    tile.keys[pos] = moved;
    tile.s[pos] = tile.s[last] as number;
    tile.x[pos] = tile.x[last] as number;
    tile.z[pos] = tile.z[last] as number;
    const mseg = Math.floor(moved / CELL_KEY_STRIDE);
    (order.segs[mseg] as SegColumns).pos[moved - mseg * CELL_KEY_STRIDE] = pos;
  }
  tile.keys.pop();
  tile.s.pop();
  tile.x.pop();
  tile.z.pop();
  if (tile.keys.length === 0) tiles.delete(at);
  else if (tile.bestKey === key && tile.epoch === order.epoch) {
    tile.epoch = -1;
    tile.bestTaken = true;
  } else if (tile.bestKey === key) tile.epoch = -1;
  cols.tile[col] = NO_TILE;
}

/** Takes the candidate at column `col` of `seg` out of the order, set aside or not. */
export function removeCandidate(order: LotOrder, seg: number, col: number): void {
  const cols = order.segs[seg];
  if (!cols || (cols.zone[col] ?? 0) === 0) return;
  unfile(order, seg, col);
  if (cols.aside[col] === 1) order.asideCount--;
  cols.zone[col] = 0;
  cols.aside[col] = 0;
}

/**
 * Sets the candidate at column `col` of `seg` aside, as the header says: it
 * leaves the order until its ground changes. `reads` is what its try read
 * beyond its strip (lots.ts), and `blocks` the block index it read them in.
 */
export function setAside(order: LotOrder, seg: number, col: number, reads: Readonly<LotReads>, blocks: BlockIndex): void {
  const cols = order.segs[seg];
  if (!cols || (cols.zone[col] ?? 0) === 0 || cols.aside[col] === 1) return;
  unfile(order, seg, col);
  cols.aside[col] = 1;
  order.asideCount++;
  order.setAsideCount++;
  cols.stamp[col] = order.setAsideCount;
  const key = seg * CELL_KEY_STRIDE + col;
  // A city that grows and builds no roads would keep the waits of cells that came back since: let go of them once they outnumber the rest.
  if (order.asideThrough.length > 2 * order.asideCount + 64) order.asideThrough = order.asideThrough.filter((w) => waitStands(order, w));
  if (order.asideBlocks.length > 2 * order.asideCount + 64) order.asideBlocks = order.asideBlocks.filter((w) => waitStands(order, w));
  if (reads.across && reads.x0 <= reads.x1) order.asideThrough.push({ key, stamp: order.setAsideCount, x0: reads.x0, z0: reads.z0, x1: reads.x1, z1: reads.z1 });
  if (!reads.blocks) return;
  // Waits read in another index, as after a load into new roads, can tell nothing: they come back.
  if (order.blockIndex !== blocks) {
    bringBackAllBlocked(order);
    order.blockIndex = blocks;
    order.blockWalks = blockWalks(blocks);
  }
  const sides = Int32Array.from(reads.sides).sort();
  let n = 0;
  for (let i = 0; i < sides.length; i++) if (i === 0 || sides[i] !== sides[n - 1]) sides[n++] = sides[i] ?? 0;
  order.asideBlocks.push({ key, stamp: order.setAsideCount, walks: blockWalks(blocks), sides: sides.subarray(0, n) });
}

/** Whether `wait`'s cell is still set aside under it, and not back since. */
function waitStands(order: LotOrder, wait: { key: number; stamp: number }): boolean {
  const seg = Math.floor(wait.key / CELL_KEY_STRIDE);
  const col = wait.key - seg * CELL_KEY_STRIDE;
  const cols = order.segs[seg];
  return !!cols && cols.aside[col] === 1 && cols.stamp[col] === wait.stamp;
}

/** Brings back every cell in `asideBlocks`. */
function bringBackAllBlocked(order: LotOrder): void {
  for (const wait of order.asideBlocks) {
    const seg = Math.floor(wait.key / CELL_KEY_STRIDE);
    bringBack(order, seg, wait.key - seg * CELL_KEY_STRIDE);
  }
  order.asideBlocks = [];
}

/** Puts a set-aside candidate back in the order. */
function bringBack(order: LotOrder, seg: number, col: number): void {
  const cols = order.segs[seg];
  if (!cols || cols.aside[col] !== 1) return;
  cols.aside[col] = 0;
  order.asideCount--;
  file(order, seg, col);
}

/** Scratch for `bringBackNear`'s walks. */
const walkCol: Column = { seg: 0, side: 0, place: 0, dir: 0 };

/**
 * Scratch for `sortedBatch`. Not state. A stroke at the cap notes tens of
 * thousands of columns, and their keys are past 2^31: a set of them boxed
 * every key, megabytes of garbage a stroke on the scale city (issue #496).
 */
let batchScratch = new Float64Array(1024);

/** `keys` sorted, each once, as a view on scratch that the next call writes over. */
function sortedBatch(keys: readonly number[]): Float64Array {
  if (batchScratch.length < keys.length) batchScratch = new Float64Array(Math.max(keys.length, 2 * batchScratch.length));
  const sorted = batchScratch.subarray(0, keys.length);
  for (let i = 0; i < keys.length; i++) sorted[i] = keys[i] as number;
  sorted.sort();
  let n = 0;
  for (let i = 0; i < sorted.length; i++) if (n === 0 || sorted[i] !== sorted[n - 1]) sorted[n++] = sorted[i] as number;
  return sorted.subarray(0, n);
}

/** Whether sorted `batch` holds `key`. */
function inBatch(batch: Float64Array, key: number): boolean {
  let lo = 0;
  let hi = batch.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = batch[mid] as number;
    if (at === key) return true;
    if (at < key) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/** How far a walk reaches from a change: a try reads one column past its own walk to tell an open run from an end. */
const WALK_REACH = FRONTAGE_REACH + 2;

/**
 * Brings back the set-aside candidates a change at each column of `keys`
 * could let a lot fit at (header): the column itself, and from it each way
 * along the strip, on while the columns are candidates, as far as a try's
 * walk to an end of its frontage reaches. A walk stops at another column of
 * `keys`, whose own walk reaches further that way. So a building added
 * stops the walks at its own columns and brings back the runs beside it,
 * and ground zoned or freed brings back the run it joins. Cells whose try
 * looked across the block read the strip there too: unless only buildings
 * were added, which cannot make a lot fit, those whose box round what they
 * read there meets a change come back as well (`bringBackThroughNear`).
 */
export function bringBackNear(order: LotOrder, index: CellIndex, net: RoadNetwork, keys: readonly number[], added: boolean): void {
  if (order.asideCount === 0 || keys.length === 0) return;
  const batch = sortedBatch(keys);
  if (!added && order.asideThrough.length > 0) bringBackThroughNear(order, net, batch);
  for (let i = 0; i < batch.length; i++) {
    const key = batch[i] as number;
    const seg = Math.floor(key / CELL_KEY_STRIDE);
    const col = key - seg * CELL_KEY_STRIDE;
    bringBack(order, seg, col);
    for (let dir = 0; dir < 2; dir++) {
      walkCol.seg = seg;
      walkCol.side = col % 2;
      walkCol.place = (col - (col % 2)) / 2;
      walkCol.dir = dir;
      for (let left = WALK_REACH; left > 0 && nextColumnInto(index, walkCol, walkCol); left--) {
        const at = walkCol.place * 2 + walkCol.side;
        const cols = order.segs[walkCol.seg];
        if (!cols || (cols.zone[at] ?? 0) === 0 || inBatch(batch, walkCol.seg * CELL_KEY_STRIDE + at)) break;
        bringBack(order, walkCol.seg, at);
      }
    }
  }
}

/** The side of a square of `changedTiles`, in metres: under a try's box across a block, about 200 m, so a box covers a few and a change beside it few more. */
const CHANGE_TILE = 64;
const CHANGE_SIDE = Math.ceil(mapSize(TERRAIN_BALANCE) / CHANGE_TILE);
/** Scratch for `bringBackThroughNear`: the squares a change touched, marked with `changedMark`. Not state. */
const changedTiles = new Int32Array(CHANGE_SIDE * CHANGE_SIDE);
let changedMark = 0;

/** The square of `changedTiles` a coordinate falls in, held to the map. */
const changeTile = (v: number): number => Math.min(CHANGE_SIDE - 1, Math.max(0, Math.floor(v / CHANGE_TILE)));

/**
 * Brings back the set-aside cells whose try looked across the block, where
 * the box round what it read there (`ThroughWait`) meets a segment of a
 * column of `keys`, out to `CELL_SLACK` (lots.ts), which holds every cell of
 * it at any depth. A change of cells is noted under its own segment, so a
 * box it misses read none of the cells it changed. The segments are marked
 * on a grid of squares and each box looks at the squares it covers, so
 * changes far apart cost no more than changes together.
 */
function bringBackThroughNear(order: LotOrder, net: RoadNetwork, keys: Float64Array): void {
  changedMark++;
  if (changedMark === 0x7fffffff) {
    changedTiles.fill(0);
    changedMark = 1;
  }
  const mark = changedMark;
  let last = -1;
  for (let i = 0; i < keys.length; i++) {
    const seg = Math.floor((keys[i] as number) / CELL_KEY_STRIDE);
    if (seg === last) continue;
    last = seg;
    const a = net.segA[seg] ?? -1;
    const b = net.segB[seg] ?? -1;
    const ax = net.nodeX[a] ?? 0;
    const az = net.nodeZ[a] ?? 0;
    const bx = net.nodeX[b] ?? 0;
    const bz = net.nodeZ[b] ?? 0;
    const cx = net.segCX[seg] ?? 0;
    const cz = net.segCZ[seg] ?? 0;
    const tx0 = changeTile(Math.min(ax, bx, cx) - CELL_SLACK);
    const tx1 = changeTile(Math.max(ax, bx, cx) + CELL_SLACK);
    const tz0 = changeTile(Math.min(az, bz, cz) - CELL_SLACK);
    const tz1 = changeTile(Math.max(az, bz, cz) + CELL_SLACK);
    for (let tz = tz0; tz <= tz1; tz++) for (let tx = tx0; tx <= tx1; tx++) changedTiles[tz * CHANGE_SIDE + tx] = mark;
  }
  const kept: ThroughWait[] = [];
  for (const wait of order.asideThrough) {
    const seg = Math.floor(wait.key / CELL_KEY_STRIDE);
    const col = wait.key - seg * CELL_KEY_STRIDE;
    const cols = order.segs[seg];
    // Back since, and maybe set aside again with a wait of its own.
    if (!cols || cols.aside[col] !== 1 || cols.stamp[col] !== wait.stamp) continue;
    let hit = false;
    const tx0 = changeTile(wait.x0);
    const tx1 = changeTile(wait.x1);
    const tz1 = changeTile(wait.z1);
    for (let tz = changeTile(wait.z0); tz <= tz1 && !hit; tz++) for (let tx = tx0; tx <= tx1 && !hit; tx++) hit = changedTiles[tz * CHANGE_SIDE + tx] === mark;
    if (hit) bringBack(order, seg, col);
    else kept.push(wait);
  }
  order.asideThrough = kept;
}

/**
 * Brings back each set-aside cell whose try a block test turned a
 * through-lot away from, if a side of a road whose block it read faces
 * something new: its face was walked again since (roads/blocks.ts). A
 * change of roads can close a block or join two anywhere round them, far
 * from any cell it changed, so only the faces tell. One whose sides all
 * face what they faced would read the same blocks again and fail again.
 * A look at the index's count of walks when nothing was walked since the
 * last call.
 */
export function bringBackBlocked(order: LotOrder, blocks: BlockIndex): void {
  if (order.asideBlocks.length === 0) return;
  if (order.blockIndex !== blocks) {
    bringBackAllBlocked(order);
    order.blockIndex = blocks;
    order.blockWalks = blockWalks(blocks);
    return;
  }
  const walks = blockWalks(blocks);
  if (walks === order.blockWalks) return;
  order.blockWalks = walks;
  const kept: BlockWait[] = [];
  for (const wait of order.asideBlocks) {
    const seg = Math.floor(wait.key / CELL_KEY_STRIDE);
    const col = wait.key - seg * CELL_KEY_STRIDE;
    const cols = order.segs[seg];
    // Back since, and maybe set aside again with a wait of its own.
    if (!cols || cols.aside[col] !== 1 || cols.stamp[col] !== wait.stamp) continue;
    let walked = false;
    for (let i = 0; i < wait.sides.length && !walked; i++) walked = faceWalkedSince(blocks, wait.sides[i] ?? 0, wait.walks);
    if (walked) bringBack(order, seg, col);
    else kept.push(wait);
  }
  order.asideBlocks = kept;
}

/** The centre's points at distance `d`. */
function centrePoints(d: number): number {
  return falloff(LAND_VALUE_BALANCE.centre, d);
}

/** Moves the order to the centre in `state`, making every square's best stale if it moved. */
function followCentre(order: LotOrder, state: SimState): void {
  const c = state.centre;
  const w = c.weight > 0 ? 1 : 0;
  if (order.cw === w && (w === 0 || (order.cx === c.x && order.cz === c.z))) return;
  order.cx = c.x;
  order.cz = c.z;
  order.cw = w;
  order.epoch++;
}

/** The most a candidate of `tile` can be worth. */
function tileBound(order: LotOrder, tile: Tile): number {
  // A served bus stop may add its points anywhere (M6-13).
  const stop = LAND_VALUE_BALANCE.busStop.points;
  if (order.cw === 0) return Math.min(LAND_VALUE_MAX, tile.maxS + stop);
  const x0 = tile.tx * TILE;
  const z0 = tile.tz * TILE;
  const dx = Math.max(0, x0 - order.cx, order.cx - (x0 + TILE));
  const dz = Math.max(0, z0 - order.cz, order.cz - (z0 + TILE));
  return Math.min(LAND_VALUE_MAX, tile.maxS + stop + centrePoints(Math.sqrt(dx * dx + dz * dz)));
}

/** Finds `tile`'s best candidate afresh, and its highest `s`. */
function lookAgain(order: LotOrder, tile: Tile, grids: LandGrids): void {
  const { pollution: grid, noise, congestion, busStop } = grids;
  const lv = LAND_VALUE_BALANCE;
  const { keys, s, x, z } = tile;
  const centred = order.cw !== 0;
  const cx = order.cx;
  const cz = order.cz;
  let bestValue = -1;
  let bestKey = Infinity;
  let maxS = -Infinity;
  const rank = tile.bestTaken;
  const values = rank ? rankScratch : null;
  if (values) values.length = 0;
  for (let i = 0; i < keys.length; i++) {
    const si = s[i] as number;
    if (si > maxS) maxS = si;
    const xi = x[i] as number;
    const zi = z[i] as number;
    const centre = centred ? centrePoints(Math.sqrt((xi - cx) * (xi - cx) + (zi - cz) * (zi - cz))) : 0;
    const pollution = Math.min(lv.maxPollution, Math.max(0, pollutionAt(grid, xi, zi)));
    const key = keys[i] as number;
    const traffic = congestionOf(congestion, Math.floor(key / CELL_KEY_STRIDE)) + Math.min(lv.maxNoise, Math.max(0, noiseAt(noise, xi, zi)));
    const value = Math.min(LAND_VALUE_MAX, Math.max(0, si + centre + stopPointsAt(busStop, xi, zi) - pollution - traffic));
    values?.push(value);
    if (value > bestValue || (value === bestValue && key < bestKey)) {
      bestValue = value;
      bestKey = key;
    }
  }
  tile.bestValue = bestValue;
  tile.bestKey = bestKey;
  tile.maxS = maxS;
  tile.epoch = order.epoch;
  tile.bestTaken = false;
  if (!values) {
    tile.rankEpoch = -1;
    return;
  }
  // Its best was taken while good, as the grower's tries at cells with no
  // lot take one after another from the same square: rank them all once, so
  // each try after reads the next instead of looking at every candidate
  // again. On the soak's city a step of 20 to 50 such tries spent 9 to 15 ms
  // in these looks (#1018).
  const ranked = Array.from(keys.keys());
  ranked.sort((p, q) => (values[q] as number) - (values[p] as number) || (keys[p] as number) - (keys[q] as number));
  tile.rankKeys = ranked.map((i) => keys[i] as number);
  tile.rankValues = ranked.map((i) => values[i] as number);
  tile.rankAt = 0;
  tile.rankEpoch = order.epoch;
}

/**
 * Takes `tile`'s best from its ranking, which holds (`rankEpoch`): the first
 * candidate ranked from `rankAt` on that is still filed in the square.
 */
function nextRanked(order: LotOrder, tile: Tile): void {
  const at = tile.tz * SIDE + tile.tx;
  const keys = tile.rankKeys;
  let i = tile.rankAt;
  for (; i < keys.length; i++) {
    const key = keys[i] as number;
    const seg = Math.floor(key / CELL_KEY_STRIDE);
    const col = key - seg * CELL_KEY_STRIDE;
    const cols = order.segs[seg];
    if (cols && cols.tile[col] === at && cols.zone[col] === tile.zone) break;
  }
  tile.rankAt = i;
  tile.bestTaken = false;
  tile.epoch = order.epoch;
  if (i < keys.length) {
    tile.bestValue = tile.rankValues[i] as number;
    tile.bestKey = keys[i] as number;
  } else {
    tile.bestValue = -1;
    tile.bestKey = Infinity;
  }
}

/** Scratch for `lookAgain`: each candidate's value, as it ranks them. */
const rankScratch: number[] = [];

/** Scratch for `bestCandidate`: the squares to look at again. */
const stale: Tile[] = [];
const staleBound: number[] = [];

/**
 * The key of the candidate of zone number `zone`, or of every zone for 0,
 * with the highest land value, the lower key of two the same; or -1 for
 * none. `grid` is the pollution and road noise grids and the congestion
 * by segment (buildings/where.ts).
 */
export function bestCandidate(order: LotOrder, state: SimState, index: CellIndex, zone: number, grid: LandGrids): number {
  fileWaiting(order, state, index);
  followCentre(order, state);
  let bestValue = -1;
  let bestKey = Infinity;
  stale.length = 0;
  staleBound.length = 0;
  const from = zone === 0 ? 1 : zone;
  const to = zone === 0 ? ZONES : zone;
  for (let z = from; z <= to; z++) {
    for (const tile of (order.tiles[z] as Map<number, Tile>).values()) {
      if (tile.epoch !== order.epoch && tile.rankEpoch === order.epoch) nextRanked(order, tile);
      if (tile.epoch === order.epoch) {
        if (tile.bestValue > bestValue || (tile.bestValue === bestValue && tile.bestKey < bestKey)) {
          bestValue = tile.bestValue;
          bestKey = tile.bestKey;
        }
        continue;
      }
      stale.push(tile);
      staleBound.push(tileBound(order, tile));
    }
  }
  if (stale.length > 0) {
    // Highest bound first, so the first looks raise the best and the rest are passed over. Only those that can reach the best so far.
    const ids: number[] = [];
    for (let i = 0; i < stale.length; i++) if ((staleBound[i] as number) >= bestValue) ids.push(i);
    ids.sort((p, q) => (staleBound[q] as number) - (staleBound[p] as number));
    for (const i of ids) {
      // A square bound to the best's value may still hold the same value on a lower key.
      if ((staleBound[i] as number) < bestValue) break;
      const tile = stale[i] as Tile;
      lookAgain(order, tile, grid);
      if (tile.bestValue > bestValue || (tile.bestValue === bestValue && tile.bestKey < bestKey)) {
        bestValue = tile.bestValue;
        bestKey = tile.bestKey;
      }
    }
    stale.length = 0;
  }
  return bestValue < 0 ? -1 : bestKey;
}

/**
 * Tells the order that pollution changed around (x, z), out to `radius`
 * metres: the squares that reach that far have a stale best. Each pollution
 * square is read at a cell's centre, so the box takes in one more square.
 */
export function notePollution(order: LotOrder, x: number, z: number, radius: number): void {
  const r = radius + LAND_VALUE_BALANCE.squareSize;
  noteBox(order, x - r, z - r, x + r, z + r);
}

/**
 * Tells the order that land values may have changed for cells whose
 * centres lie in the box from (x0, z0) to (x1, z1): the squares it touches
 * have a stale best. Road noise and congestion use it (M5-17).
 */
export function noteBox(order: LotOrder, x0: number, z0: number, x1: number, z1: number): void {
  const tx0 = Math.max(0, Math.floor(x0 / TILE));
  const tx1 = Math.min(SIDE - 1, Math.floor(x1 / TILE));
  const tz0 = Math.max(0, Math.floor(z0 / TILE));
  const tz1 = Math.min(SIDE - 1, Math.floor(z1 / TILE));
  for (let zone = 1; zone <= ZONES; zone++) {
    const tiles = order.tiles[zone] as Map<number, Tile>;
    if (tiles.size === 0) continue;
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const tile = tiles.get(tz * SIDE + tx);
        if (tile) {
          tile.epoch = -1;
          tile.rankEpoch = -1;
        }
      }
    }
  }
}

/** Whether column `col` of `seg` is set aside. For tests. */
export function isSetAside(order: LotOrder, seg: number, col: number): boolean {
  return order.segs[seg]?.aside[col] === 1;
}
