// Where each zoning cell is and whether it is blocked (M2-03). Derived data
// (PRD, "Derived data"): rebuilt from the road graph and the terrain, never
// saved or hashed. Only the zone and density of each cell are state
// (cells.ts).
//
// A cell is blocked when
//   - any corner leaves the map,
//   - its centre or any corner is water,
//   - the ground at its centre is steeper than `maxSlope` in zoning.json,
//   - it folds over itself on the inside of a bend too tight for it,
//   - the surface of another road on the ground, a bridge or an
//     elevated level covers it, whatever its network: road, rail or path.
//     The pieces a split cut from its own road are not another road
//     (`sameAnchor`): a junction rounded to the build grid can lean their
//     surface a few centimetres over its cells near the cut. An elevated
//     deck needs the ground under it clear of buildings (M5-06), so its
//     cells grow nothing while it stands and a new one takes the
//     buildings there. A tunnel covers nothing,
//   - it overlaps a cell that claimed the ground first, by more than the
//     sliver two strips facing across a block may share (`cellsOverlap`,
//     shape.ts), since snapping road ends to the build grid can leave such a
//     block a few centimetres short of whole cells (#348),
//   - or the cell in front of it, nearer the road in its column, is not
//     open, so it is cut off from its road (#341). Nothing could build on
//     it, so it holds no ground and takes no paint.
// Cells claim ground in a fixed order (`claimsBefore`): the older segment
// first, by build order. Between roads of one age, the pieces of a split and
// the streets of a grid, the strip on the lower tier of the block it fronted
// when its road was built (`segTierL`, roads/frontage.ts), so a block's long
// sides take its corners from its ends; and
// between strips that front a block, the row nearer its road, so two strips
// facing across a block too shallow for both split it row by row (#341).
// Then the anchor that starts further west, then further north, then by its
// other end and control point. On one anchor, its left side, then the cell
// nearer its start, then nearer the road. None of that changes when a road
// is cut. A cell that is blocked for any reason claims
// nothing, so the next cell in the order can have that ground.
//
// The result is the same as walking every cell in that order once and
// giving each the ground no earlier cell holds. `buildCellIndex` does that.
// After the roads change, `update` finds the segments that changed, from the
// ones the network reported adding or removing, each compared with the copy
// the index took last time. A new cell on the same anchor cell as a removed
// one, with the same road width, has the same corners and the same place in
// the claim order, so it starts from that cell's status. The rest are
// walked again: new cells with nothing to start from, the cells a surface
// that went used to block, the cells a removed cell held ground against,
// and then, in claim order, any cell whose overlapping neighbour gained or
// lost its claim. Cells a new surface covers are blocked without a walk.
// Each cell is looked at only after every cell that claims before it is
// settled, so the answer is the one a full walk gives, whatever order the
// changes came in. A change too big for one tick is walked a slice a step
// (`stepCells`, `settleCells`).

//
// `update` also lays out the zone and density arrays in state for the new
// roads (cells.ts). An unchanged segment keeps its run. A changed one takes,
// cell by cell, the zone of the removed cell on the same anchor cell,
// whatever the road's width: so a split, an upgrade, a reverse and an undo
// that joins pieces again all keep each zone on its ground.
//
// Shapes use only exact arithmetic (shape.ts), so every machine walks the
// same cells to the same answer (CLAUDE.md rule 6).

import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "../chunks";
import type { RoadType } from "../roads/balance";
import { roadTypesOf } from "../roads/types";
import {
  LEVEL_TUNNEL,
  LEVEL_BORE,
  NONE,
  NETWORK_ROAD,
  NO_TIER,
  SEG_ALIVE,
  isNode,
  isSegment,
  nextSegmentAt,
  observeNetwork,
  readAnchor,
  segmentIdLimit,
  type RoadNetwork,
  type SegmentRow,
} from "../roads/network";
import type { SimState } from "../state";
import { terrainOf } from "../terrain/cache";
import { isWaterAt, mapSize, slopeAt, type Terrain } from "../terrain/terrain";
import { ZONING_BALANCE } from "./balance";
import { CELL_KEY_STRIDE, noteCellsRelaid } from "./cell-changes";
import { cellsPerPlace, fromLocal, zonableFields, type CellRef, type CellState } from "./cells";
import { forJournalCells, journalCells, journalFits, readJournals } from "./zone-undo";
import {
  STATION_FLOATS,
  anchorSpan,
  anchorStationsInto,
  ceilOf,
  cellCornersInto,
  measureCurve,
  type MeasuredCurve,
  isConvexQuad,
  quadBoxInto,
  quadCentre,
  quadContains,
  quadsOverlap,
  cellsOverlap,
  stationCount,
  stationsInto,
  surfaceInto,
} from "./shape";
import { DerivedCache } from "../derived-cache";

/** Road types by number, as `roadTypesOf` gives them. */
type RoadTypes = readonly (RoadType | undefined)[];

/** Why a cell can or cannot be zoned. The values are not saved. */
export const CELL_OPEN = 0;
/** A corner is off the map. */
export const CELL_OFF_MAP = 1;
/** The centre or a corner is water. */
export const CELL_WATER = 2;
/** The ground at its centre is steeper than `maxSlope`. */
export const CELL_STEEP = 3;
/** A road, rail or path surface covers it. */
export const CELL_ROAD = 4;
/** It folds over itself on the inside of a bend too tight for it. */
export const CELL_BEND = 5;
/** It overlaps an open cell that claims the ground first: an older road's, or an earlier one of its own road on the inside of a bend. */
export const CELL_TAKEN = 6;
/** The cell in front of it, nearer the road in its column, is not open, so it is cut off from its road (#341). */
export const CELL_CUT = 7;
/** Its road has no sidewalk on its side, so that side cannot be zoned (M5.6-02). */
export const CELL_NO_SIDEWALK = 8;
/** Not yet walked. Never left behind by a walk. */
const UNSET = 255;

/** Side of a bucket in the grid that finds cells and surfaces near a point, metres. */
const BUCKET = 32;
/**
 * A cell's key is `segment * KEY_STRIDE + its place in the segment's run`,
 * and a surface piece's `segment * KEY_STRIDE + piece`.
 */
const KEY_STRIDE = CELL_KEY_STRIDE;
/** Station gaps per surface piece of a straight segment. A curve has one piece per gap, to follow it. */
const STRAIGHT_PIECE = 4;
const DEPTH = ZONING_BALANCE.zoneDepthCells;
const CELL = ZONING_BALANCE.cellSize;

/** One segment as the index last saw it. */
interface SegShape {
  a: number;
  b: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  cx: number;
  cz: number;
  type: number;
  network: number;
  levelA: number;
  levelB: number;
  order: number;
  length: number;
  /** Half the road's width, metres. */
  half: number;
  /** Whether its left and its right side, looking from A to B, can be zoned (M5.6-02). */
  zoneLeft: boolean;
  zoneRight: boolean;
  straight: boolean;
  /** Places along, when it has cells; 0 otherwise. */
  places: number;
  /** Its cell anchor, as the network holds it, field by field: a big city has tens of thousands of shapes, and every object costs the garbage collector. */
  anchorAX: number;
  anchorAZ: number;
  anchorCX: number;
  anchorCZ: number;
  anchorBX: number;
  anchorBZ: number;
  anchorTA: number;
  anchorTB: number;
  /** The first anchor cell this segment has, counted from the anchor's start. */
  from: number;
  /** Whether node A is at the anchor's far end, so places count down the anchor. */
  reversed: boolean;
  /**
   * The shape's numbers, in one array over one buffer that `status` shares:
   * first the anchor stations `from` to `from + places`, which the cells
   * span; then, from `surfaceAt`, its surface pieces, eight floats each as
   * `surfaceInto` writes them; then, from `boxesAt`, the box around each
   * piece, four floats each. Null when it has neither cells nor a surface.
   */
  data: Float64Array | null;
  /**
   * Surface pieces, when its surface covers cells: anything but a tunnel
   * at either end (M5-06). A straight segment's pieces are STRAIGHT_PIECE station gaps
   * long, a curve's one, so each piece's box is small and a long road is
   * not tested whole.
   */
  pieces: number;
  surfaceAt: number;
  boxesAt: number;
  /** Each cell's CELL_ value, in run order. Null when it has no cells. */
  status: Uint8Array | null;
  /** The tier of the strip on its left and right, from its row (`segTierL`): `NO_TIER` where it fronted no block. */
  tierL: number;
  tierR: number;
}

/** Surface piece `k` of `s`, as a view on its data. */
function surfacePiece(s: SegShape, k: number): Float64Array {
  const at = s.surfaceAt + k * 8;
  return (s.data as Float64Array).subarray(at, at + 8);
}

/**
 * Whether two shapes measure cells on the same anchor and build order, as
 * `anchorKeyOf` compares them: the pieces of one road a split cut. Each
 * piece's surface follows its own nodes, and a junction on a straight road
 * is rounded to the build grid, so near the cut a piece's surface can lean
 * a few centimetres over the anchor's cell line. A cell treats its sibling
 * pieces' surfaces as its own and only touches them.
 */
function sameAnchor(p: SegShape, q: SegShape): boolean {
  return (
    p.order === q.order &&
    p.anchorAX === q.anchorAX &&
    p.anchorAZ === q.anchorAZ &&
    p.anchorBX === q.anchorBX &&
    p.anchorBZ === q.anchorBZ &&
    p.anchorCX === q.anchorCX &&
    p.anchorCZ === q.anchorCZ
  );
}

/** The anchor's road and build order as text: two shapes with the same key measure cells on the same road. */
function anchorKeyOf(s: SegShape): string {
  return `${s.order},${s.anchorAX},${s.anchorAZ},${s.anchorCX},${s.anchorCZ},${s.anchorBX},${s.anchorBZ}`;
}

/**
 * Lists by bucket, only for buckets that hold something. A map rather than
 * an array of every bucket, so a city with few roads costs little to index.
 */
type Buckets = BucketLists;

/**
 * Lists of numbers by bucket, kept in a few typed arrays as linked lists:
 * `heads[bucket]` is the first entry, `next[entry]` the one after it, -1 at
 * the end, and `keys[entry]` the number. A big city files millions of
 * cells, and kept outside the garbage collector's heap they cost it nothing
 * to scan or move. Order within a list means nothing.
 */
class BucketLists {
  heads: Int32Array;
  keys = new Float64Array(1024);
  next = new Int32Array(1024);
  /**
   * 1 where the entry is in its cell's home bucket, the one the cell's
   * centre is in. A cell is filed in every bucket it touches, and a scan
   * that wants each cell once skips the others without working out where
   * the cell is (issue #204).
   */
  home = new Uint8Array(1024);
  private free = -1;
  private used = 0;
  constructor(buckets: number) {
    this.heads = new Int32Array(buckets).fill(-1);
  }

  add(bucket: number, value: number, home = 0): void {
    let e = this.free;
    if (e >= 0) this.free = this.next[e] ?? -1;
    else {
      if (this.used === this.keys.length) {
        const keys = new Float64Array(this.keys.length * 2);
        keys.set(this.keys);
        const next = new Int32Array(this.next.length * 2);
        next.set(this.next);
        const homes = new Uint8Array(this.home.length * 2);
        homes.set(this.home);
        this.keys = keys;
        this.next = next;
        this.home = homes;
      }
      e = this.used++;
    }
    this.keys[e] = value;
    this.next[e] = this.heads[bucket] ?? -1;
    this.home[e] = home;
    this.heads[bucket] = e;
  }

  remove(bucket: number, value: number): void {
    let prev = -1;
    for (let e = this.heads[bucket] ?? -1; e >= 0; prev = e, e = this.next[e] ?? -1) {
      if (this.keys[e] !== value) continue;
      if (prev < 0) this.heads[bucket] = this.next[e] ?? -1;
      else this.next[prev] = this.next[e] ?? -1;
      this.next[e] = this.free;
      this.free = e;
      return;
    }
    throw new Error(`${value} is missing from a cell bucket`);
  }
}

/**
 * The work a change of roads leaves: tasks that find the cells it reaches,
 * run in order, then the cells to walk in claim order.
 */
interface SettleJob {
  queue: ClaimQueue;
  seeds: Seed[];
  nextSeed: number;
  /**
   * Set by the step whose command made this job too big for one tick, which
   * has spent its time laying the change out. Its walk starts on the next
   * step. Walked in fewer or more steps, a change settles to the same cells.
   */
  fresh?: boolean;
}

/**
 * One task of a settling job, with what it counts for against a slice of
 * `settleCellsPerTick`, in cells walked. The weights are in zoning.json,
 * since they decide `cellsReadyAt`, which is state.
 */
interface Seed {
  run: () => void;
  cost: number;
}

/** What filing or unfiling a shape's cells and surface counts for. */
function fileCost(s: SegShape): number {
  return (s.status?.length ?? 0) * ZONING_BALANCE.settleFiledCellCost + s.pieces * ZONING_BALANCE.settleSurfacePieceCost;
}

/** The cells of one network. Derived data: not state. */
export interface CellIndex {
  readonly net: RoadNetwork;
  readonly terrain: Terrain;
  /** Buckets along each side. Bucket (i, j) is at `j * perSide + i`. */
  readonly perSide: number;
  /** Keys of the cells whose box touches each bucket, in no particular order. */
  readonly cellBuckets: Buckets;
  /** The same for open cells only, the ones that hold ground. */
  readonly openBuckets: Buckets;
  /** Keys of the surface pieces whose box touches each bucket, in no particular order. */
  readonly surfaceBuckets: Buckets;
  /** Each segment id as last seen, null where none was live. */
  segs: (SegShape | null)[];
  /** Segment ids the network has added or removed since the index last looked. */
  touched: Set<number>;
  /** A change of roads still settling; null when settled. */
  pending: SettleJob | null;
  /**
   * The zone and density buffers state held before the last change, kept to
   * write the next layout into. A layout is about 6 MB on a big city, and a
   * new one for every road would keep the garbage collector busy enough to
   * stall the sim for tens of milliseconds at a time.
   */
  spare: { offset: Int32Array; zone: Uint8Array; density: Uint8Array } | null;
  /**
   * Zoning an undo is bringing back with the segments it puts back
   * (zone-undo.ts), for the next layout to give them. Set and used within
   * one command, so never there across a tick.
   */
  restore: Int32Array | null;
  /**
   * True for a client's copy of a city, whose zone and density arrays are
   * laid out by cell deltas (delta.ts) and not here.
   */
  follows: boolean;
  /**
   * The 500 m chunks holding a cell that came, went or changed status since
   * `followCells` last asked. Null until it first asks: the sim keeps none.
   */
  dirty: Set<number> | null;
  /**
   * What changed for the grower's candidates (buildings/candidates.ts)
   * since it last looked: segments laid out again, the nodes at their ends
   * before and after, and the front cells, at depth 0, of other segments
   * whose status changed, as `segment * KEY_STRIDE + column`, and the
   * columns whose cells behind the front did. Null until the grower first
   * builds its candidates.
   */
  watch: CellWatch | null;
  /**
   * What changed for the building index (buildings/where.ts) since it last
   * looked: each segment laid out again with the shape it had when the
   * index last looked, the nodes at their ends before and after, and the
   * segments with a cell that stopped being open. Null until the building
   * index is first built.
   */
  buildingWatch: BuildingWatch | null;
}

/** A segment as the cell index last saw it. Opaque outside this module. */
export type OldShape = SegShape;

/** See `CellIndex.buildingWatch`. */
export interface BuildingWatch {
  /** By segment id laid out again, its shape before the first of those changes, or null if it was not live. */
  relaid: Map<number, OldShape | null>;
  nodes: Set<number>;
  /** Segments with a cell whose status changed to anything but CELL_OPEN. */
  blocked: Set<number>;
}

// The sets in an index and its watches live as long as the index, so V8
// keeps them in the old generation. Clearing such a set, or growing it past
// its table, gives it a new table there too, garbage that only a major
// collection takes back. So each is replaced by a new set where it would be
// cleared: the new one is young, and filled and emptied again before it
// gets old. Cleared, they were most of what the old generation took in
// during the soak, and set off most of the major collections on the sim's
// thread (issue #209).

/** See `CellIndex.watch`. */
export interface CellWatch {
  segs: Set<number>;
  nodes: Set<number>;
  fronts: Set<number>;
  /** Columns of other segments with a cell behind the front whose status changed, as `segment * KEY_STRIDE + column` (M3-25). */
  columns: Set<number>;
}

// Scratch space. The sim runs on one thread, and no two users of one of
// these are ever live at once.
const quadA = new Float64Array(8);
const boxA = new Float64Array(4);
const quadB = new Float64Array(8);
const boxB = new Float64Array(4);
const quadW = new Float64Array(8);
const boxW = new Float64Array(4);
const quadD = new Float64Array(8);

const keyOf = (seg: number, local: number): number => seg * KEY_STRIDE + local;
const segOfKey = (key: number): number => Math.floor(key / KEY_STRIDE);

// ---- Segment shapes ----

/** Segment `id` of `net` as the index keeps it, or null if it is not live. */
function shapeOf(net: RoadNetwork, id: number): SegShape | null {
  if (!isSegment(net, id)) return null;
  const a = net.segA[id] ?? 0;
  const b = net.segB[id] ?? 0;
  return shapeOfRow(
    roadTypesOf(net),
    {
      a,
      b,
      type: net.segType[id] ?? 0,
      network: net.segNetwork[id] ?? 0,
      levelA: net.segLevelA[id] ?? 0,
      levelB: net.segLevelB[id] ?? 0,
      flags: net.segFlags[id] ?? 0,
      cx: net.segCX[id] ?? 0,
      cz: net.segCZ[id] ?? 0,
      length: net.segLength[id] ?? 0,
      order: net.segOrder[id] ?? 0,
      anchor: readAnchor(net, id),
      tierL: net.segTierL[id] ?? NO_TIER,
      tierR: net.segTierR[id] ?? NO_TIER,
    },
    net.nodeX[a] ?? 0,
    net.nodeZ[a] ?? 0,
    net.nodeX[b] ?? 0,
    net.nodeZ[b] ?? 0,
  );
}

/** The shape of a segment with row `row` between nodes at (ax, az) and (bx, bz), whether or not the network holds it now. */
function shapeOfRow(types: RoadTypes, row: SegmentRow, ax: number, az: number, bx: number, bz: number): SegShape {
  const { a, b, cx, cz, type, network, levelA, levelB, length, anchor } = row;
  const roadType = types[type];
  let places = 0;
  let from = 0;
  let reversed = false;
  let anchorRoad: MeasuredCurve | null = null;
  if (zonableFields(types, network, type, levelA, levelB)) {
    anchorRoad = measureCurve(anchor.ax, anchor.az, anchor.cx, anchor.cz, anchor.bx, anchor.bz);
    const span = anchorSpan(anchorRoad, anchor.tA, anchor.tB, CELL);
    places = span.to - span.from;
    from = span.from;
    reversed = span.reversed;
  }
  // Everything but a tunnel covers the ground under it (M5-06), on an even grade too (#967).
  const onSurface = (level: number) => level !== LEVEL_TUNNEL && level !== LEVEL_BORE;
  const covers = onSurface(levelA) || onSurface(levelB);
  // The surface's stations go in a buffer kept between shapes: only the
  // pieces made from them are kept, and a grid at the cap lays out
  // hundreds of shapes (issue #204).
  const road = covers ? measureCurve(ax, az, cx, cz, bx, bz) : null;
  const stationFloats = road ? stationCount(road, CELL) * STATION_FLOATS : 0;
  if (stationFloats > surfaceStations.length) surfaceStations = new Float64Array(2 * stationFloats);
  const stations = surfaceStations;
  if (road) stationsInto(road, CELL, stations);
  const straight = cx === (ax + bx) / 2 && cz === (az + bz) / 2;
  // Rail and paths have no width table yet, so they read the road type
  // with their index, as their segments do until they get their own.
  const half = (roadType?.width ?? 0) / 2;
  // Everything the shape keeps in one buffer, with a view for each part: a
  // big city has tens of thousands of shapes, and the garbage collector
  // pays for every buffer it tracks.
  const last = road ? stationFloats / STATION_FLOATS - 1 : 0;
  const step = straight ? STRAIGHT_PIECE : 1;
  const pieces = road ? ceilOf(last / step) : 0;
  const cellFloats = places > 0 ? (places + 1) * STATION_FLOATS : 0;
  const floats = cellFloats + pieces * 12;
  const statusBytes = places > 0 ? places * cellsPerPlace() : 0;
  const buffer = new ArrayBuffer(floats * 8 + statusBytes);
  const data = floats > 0 ? new Float64Array(buffer, 0, floats) : null;
  if (data && anchorRoad && places > 0) anchorStationsInto(anchorRoad, from, from + places, CELL, data);
  const surfaceAt = cellFloats;
  const boxesAt = cellFloats + pieces * 8;
  if (data) {
    for (let i = 0; i < pieces; i++) {
      surfaceInto(stations, i * step, Math.min(last, (i + 1) * step), half, data, surfaceAt + i * 8);
      quadBoxInto(data, data, surfaceAt + i * 8, boxesAt + i * 4);
    }
  }
  return {
    a,
    b,
    ax,
    az,
    bx,
    bz,
    cx,
    cz,
    type,
    network,
    levelA,
    levelB,
    order: row.order,
    length,
    half,
    zoneLeft: roadType?.zoneLeft === true,
    zoneRight: roadType?.zoneRight === true,
    straight,
    places,
    anchorAX: anchor.ax,
    anchorAZ: anchor.az,
    anchorCX: anchor.cx,
    anchorCZ: anchor.cz,
    anchorBX: anchor.bx,
    anchorBZ: anchor.bz,
    anchorTA: anchor.tA,
    anchorTB: anchor.tB,
    from,
    reversed,
    data,
    pieces,
    surfaceAt,
    boxesAt,
    status: statusBytes > 0 ? new Uint8Array(buffer, floats * 8, statusBytes).fill(UNSET) : null,
    tierL: row.tierL,
    tierR: row.tierR,
  };
}

/** The tier of the strip cell `local` of `s` is in. */
function tierAt(s: SegShape, local: number): number {
  return ((local - (local % DEPTH)) / DEPTH) & 1 ? s.tierR : s.tierL;
}

/** The surface stations `shapeOfRow` makes pieces from. Not state. */
let surfaceStations = new Float64Array(1024);

/** Whether segment `id` of `net` is exactly what `s` recorded. */
function sameAsNet(s: SegShape | null, net: RoadNetwork, id: number): boolean {
  if (!isSegment(net, id)) return s === null;
  if (s === null) return false;
  const a = net.segA[id] ?? 0;
  const b = net.segB[id] ?? 0;
  return (
    s.a === a &&
    s.b === b &&
    isNode(net, a) &&
    s.ax === net.nodeX[a] &&
    s.az === net.nodeZ[a] &&
    s.bx === net.nodeX[b] &&
    s.bz === net.nodeZ[b] &&
    s.cx === net.segCX[id] &&
    s.cz === net.segCZ[id] &&
    s.type === net.segType[id] &&
    s.network === net.segNetwork[id] &&
    s.levelA === net.segLevelA[id] &&
    s.levelB === net.segLevelB[id] &&
    s.order === net.segOrder[id] &&
    s.length === net.segLength[id] &&
    s.anchorAX === net.segAnchorAX[id] &&
    s.anchorAZ === net.segAnchorAZ[id] &&
    s.anchorCX === net.segAnchorCX[id] &&
    s.anchorCZ === net.segAnchorCZ[id] &&
    s.anchorBX === net.segAnchorBX[id] &&
    s.anchorBZ === net.segAnchorBZ[id] &&
    s.anchorTA === net.segAnchorTA[id] &&
    s.anchorTB === net.segAnchorTB[id] &&
    (!s.status || (s.tierL === net.segTierL[id] && s.tierR === net.segTierR[id]))
  );
}

/**
 * Writes cell `local` of segment shape `s` into `out`. The corners are the
 * anchor cell's, so they are the same bits as the cell of any other piece
 * of the anchor on that ground. On the hot path, so the name is unpacked
 * inline.
 */
function cellQuad(s: SegShape, local: number, out: Float64Array): void {
  const depth = local % DEPTH;
  const rest = (local - depth) / DEPTH;
  const place = rest >> 1;
  const side = rest & 1;
  const j = s.reversed ? s.places - 1 - place : place;
  cellCornersInto(s.data as Float64Array, j, s.reversed ? 1 - side : side, s.half + depth * CELL, s.half + (depth + 1) * CELL, out);
}

/** Where anchor cell `k`, on anchor side `side` at `depth`, sits in `s`'s run, or -1 if `s` does not have it. */
function localOfAnchorCell(s: SegShape, k: number, side: number, depth: number): number {
  const j = k - s.from;
  if (j < 0 || j >= s.places) return -1;
  const place = s.reversed ? s.places - 1 - j : j;
  return (place * 2 + (s.reversed ? 1 - side : side)) * DEPTH + depth;
}

/**
 * Calls `visit` with the first local index in `s` and in `o` of every run
 * of `DEPTH` cells the two shapes share: one run per anchor cell both own
 * and per side of the anchor. Within a run, depth d is `+ d` in both.
 */
function forSharedRuns(s: SegShape, o: SegShape, visit: (sLocal: number, oLocal: number) => void): void {
  const lo = s.from > o.from ? s.from : o.from;
  const sEnd = s.from + s.places;
  const oEnd = o.from + o.places;
  const hi = sEnd < oEnd ? sEnd : oEnd;
  for (let k = lo; k < hi; k++) {
    for (let side = 0; side < 2; side++) visit(localOfAnchorCell(s, k, side, 0), localOfAnchorCell(o, k, side, 0));
  }
}

/** Anchor cells an anchor may have, more than any map holds: the stride of a side in `anchorOrdinal`. */
const ANCHOR_SIDE_STRIDE = 1 << 24;

/**
 * A cell's place in its anchor's claim order: side on the anchor, then
 * anchor cell, then depth. Unpacked inline, since every claim comparison
 * needs it.
 */
function anchorOrdinal(s: SegShape, local: number): number {
  const depth = local % DEPTH;
  const rest = (local - depth) / DEPTH;
  const place = rest >> 1;
  const side = rest & 1;
  const k = s.reversed ? s.from + s.places - 1 - place : s.from + place;
  return ((s.reversed ? 1 - side : side) * ANCHOR_SIDE_STRIDE + k) * DEPTH + depth;
}

/**
 * Whether cell `pl` of `p` (key `pk`) claims ground before cell `ql` of `q`
 * (key `qk`). The older road first. Between roads of one age, the pieces of
 * a split and the streets of a grid, the strip on the lower tier of the
 * block it fronted when built (roads/frontage.ts), so the long sides of a
 * block take its corners; then,
 * between strips that front a block, the row nearer its road, so two
 * strips facing across a shallow block split it evenly. Then the anchor
 * that starts further west, then further north, then by its other end and
 * control point. On one anchor, its left side, then the cell nearer its
 * start, then nearer the road. None of that changes when a road is cut,
 * so the pieces of a split claim in the order their parent did. Last, the lower key, which only two roads laid exactly
 * on top of each other could need.
 */
function claimsBefore(p: SegShape, pl: number, pk: number, q: SegShape, ql: number, qk: number): boolean {
  if (p.order !== q.order) return p.order < q.order;
  const pt = tierAt(p, pl);
  const qt = tierAt(q, ql);
  if (pt !== qt) return pt < qt;
  if (pt !== NO_TIER) {
    const pd = pl % DEPTH;
    const qd = ql % DEPTH;
    if (pd !== qd) return pd < qd;
  }
  if (p.anchorAX !== q.anchorAX) return p.anchorAX < q.anchorAX;
  if (p.anchorAZ !== q.anchorAZ) return p.anchorAZ < q.anchorAZ;
  if (p.anchorBX !== q.anchorBX) return p.anchorBX < q.anchorBX;
  if (p.anchorBZ !== q.anchorBZ) return p.anchorBZ < q.anchorBZ;
  if (p.anchorCX !== q.anchorCX) return p.anchorCX < q.anchorCX;
  if (p.anchorCZ !== q.anchorCZ) return p.anchorCZ < q.anchorCZ;
  const po = anchorOrdinal(p, pl);
  const qo = anchorOrdinal(q, ql);
  if (po !== qo) return po < qo;
  return pk < qk;
}

/** Whether cell `key` claims ground before cell `other`. */
function claimsFirst(index: CellIndex, key: number, other: number): boolean {
  const ps = segOfKey(key);
  const qs = segOfKey(other);
  const p = index.segs[ps];
  const q = index.segs[qs];
  if (!p || !q) return key < other;
  return claimsBefore(p, key - ps * KEY_STRIDE, key, q, other - qs * KEY_STRIDE, other);
}

// ---- Buckets ----

function bucketOf(index: CellIndex, v: number): number {
  const c = Math.floor(v / BUCKET);
  return c < 0 ? 0 : c >= index.perSide ? index.perSide - 1 : c;
}

/** Calls `visit` with every bucket the box in `box` touches. */
function forBuckets(index: CellIndex, box: Float64Array, visit: (bucket: number) => void): void {
  const i0 = bucketOf(index, box[0] ?? 0);
  const i1 = bucketOf(index, box[2] ?? 0);
  const j0 = bucketOf(index, box[1] ?? 0);
  const j1 = bucketOf(index, box[3] ?? 0);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) visit(j * index.perSide + i);
}

function boxesTouch(p: Float64Array, q: Float64Array): boolean {
  return (p[0] ?? 0) <= (q[2] ?? 0) && (q[0] ?? 0) <= (p[2] ?? 0) && (p[1] ?? 0) <= (q[3] ?? 0) && (q[1] ?? 0) <= (p[3] ?? 0);
}

function bucketPush(lists: Buckets, bucket: number, value: number): void {
  lists.add(bucket, value);
}

function bucketDrop(lists: Buckets, bucket: number, value: number): void {
  lists.remove(bucket, value);
}

/** Files or unfiles cell `local` of `s` in `lists`. */
function fileCell(index: CellIndex, lists: Buckets, seg: number, s: SegShape, local: number, add: boolean): void {
  cellQuad(s, local, quadA);
  quadBoxInto(quadA, boxA);
  // `quadCentre`, without an object for each of the thousands of cells a change files.
  const q = quadA;
  const x = ((q[0] ?? 0) + (q[2] ?? 0) + (q[4] ?? 0) + (q[6] ?? 0)) / 4;
  const z = ((q[1] ?? 0) + (q[3] ?? 0) + (q[5] ?? 0) + (q[7] ?? 0)) / 4;
  if (index.dirty) index.dirty.add(chunkAt(x, z));
  const key = keyOf(seg, local);
  if (!add) {
    forBuckets(index, boxA, (bucket) => bucketDrop(lists, bucket, key));
    return;
  }
  const home = bucketOf(index, z) * index.perSide + bucketOf(index, x);
  forBuckets(index, boxA, (bucket) => lists.add(bucket, key, bucket === home ? 1 : 0));
}

/** Files or unfiles every cell of `s`, and its open cells in the open buckets. */
function fileCells(index: CellIndex, seg: number, s: SegShape, add: boolean): void {
  const status = s.status;
  if (!status) return;
  for (let local = 0; local < status.length; local++) {
    fileCell(index, index.cellBuckets, seg, s, local, add);
    if (status[local] === CELL_OPEN) fileCell(index, index.openBuckets, seg, s, local, add);
  }
}

function fileSurface(index: CellIndex, seg: number, s: SegShape, add: boolean): void {
  const data = s.data;
  if (!data) return;
  for (let k = 0; k < s.pieces; k++) {
    const key = keyOf(seg, k);
    const at = s.boxesAt + k * 4;
    forBuckets(index, data.subarray(at, at + 4), (bucket) => (add ? bucketPush : bucketDrop)(index.surfaceBuckets, bucket, key));
  }
}

// ---- Walking one cell ----

/**
 * Whether any surface covers quad `q`, whose box is `box`, a cell of
 * segment `seg`, whose shape is `own`: any but its own road's, segment
 * `seg` and the other pieces of its anchor (`sameAnchor`).
 */
function covered(index: CellIndex, seg: number, own: SegShape, q: Float64Array, box: Float64Array, skip?: ReadonlySet<number>): boolean {
  const minX = box[0] ?? 0;
  const minZ = box[1] ?? 0;
  const maxX = box[2] ?? 0;
  const maxZ = box[3] ?? 0;
  const i0 = bucketOf(index, minX);
  const i1 = bucketOf(index, maxX);
  const j0 = bucketOf(index, minZ);
  const j1 = bucketOf(index, maxZ);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const list = index.surfaceBuckets;
      for (let e = list.heads[j * index.perSide + i] ?? -1; e >= 0; e = list.next[e] ?? -1) {
        const piece = list.keys[e] ?? 0;
        const other = Math.floor(piece / KEY_STRIDE);
        if (other === seg || skip?.has(other)) continue;
        const s = index.segs[other];
        const data = s?.data;
        if (!s || !data) continue;
        const k = piece - other * KEY_STRIDE;
        const b = s.boxesAt + k * 4;
        if ((data[b] ?? 0) > maxX || (data[b + 2] ?? 0) < minX || (data[b + 1] ?? 0) > maxZ || (data[b + 3] ?? 0) < minZ) continue;
        if (quadsOverlap(q, surfacePiece(s, k)) && !sameAnchor(own, s)) return true;
      }
    }
  }
  return false;
}

/** What the ground alone says of quad `q`, whose box is `box`: off the map, water, steep, a fold, or open. */
function groundStatus(t: Terrain, q: Float64Array, box: Float64Array): number {
  const size = mapSize(t);
  if ((box[0] ?? 0) < 0 || (box[1] ?? 0) < 0 || (box[2] ?? 0) > size || (box[3] ?? 0) > size) return CELL_OFF_MAP;
  const { x, z } = quadCentre(q);
  if (isWaterAt(t, x, z)) return CELL_WATER;
  for (let i = 0; i < 8; i += 2) if (isWaterAt(t, q[i] ?? 0, q[i + 1] ?? 0)) return CELL_WATER;
  if (slopeAt(t, x, z) > ZONING_BALANCE.maxSlope) return CELL_STEEP;
  if (!isConvexQuad(q)) return CELL_BEND;
  return CELL_OPEN;
}

/** Whether the side of shape `s` that its cell `local` is on can be zoned: its outermost slot is a sidewalk (M5.6-02). */
function sideZoned(s: SegShape, local: number): boolean {
  return Math.floor(local / DEPTH) % 2 === 0 ? s.zoneLeft : s.zoneRight;
}

/** The CELL_ value of cell `local` of segment `seg`, given the cells that claim before it. */
function walkCell(index: CellIndex, seg: number, s: SegShape, local: number): number {
  const q = quadW;
  const box = boxW;
  cellQuad(s, local, q);
  quadBoxInto(q, box);
  const minX = box[0] ?? 0;
  const minZ = box[1] ?? 0;
  const maxX = box[2] ?? 0;
  const maxZ = box[3] ?? 0;
  // A side whose outermost slot is not a sidewalk is never zoned, whatever the ground.
  if (!sideZoned(s, local)) return CELL_NO_SIDEWALK;
  const ground = groundStatus(index.terrain, q, box);
  if (ground !== CELL_OPEN) return ground;
  if (covered(index, seg, s, q, box)) return CELL_ROAD;
  // Cut off from its road. The cell in front claims first, so it is settled.
  if (local % DEPTH > 0 && (s.status as Uint8Array)[local - 1] !== CELL_OPEN) return CELL_CUT;
  // Lost to an open cell that claims first and overlaps it.
  const key = keyOf(seg, local);
  const i0 = bucketOf(index, minX);
  const i1 = bucketOf(index, maxX);
  const j0 = bucketOf(index, minZ);
  const j1 = bucketOf(index, maxZ);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const list = index.openBuckets;
      for (let e = list.heads[j * index.perSide + i] ?? -1; e >= 0; e = list.next[e] ?? -1) {
        const other = list.keys[e] ?? 0;
        if (other === key) continue;
        const otherSeg = Math.floor(other / KEY_STRIDE);
        const o = index.segs[otherSeg];
        if (!o || !claimsBefore(o, other - otherSeg * KEY_STRIDE, other, s, local, key)) continue;
        cellQuad(o, other - otherSeg * KEY_STRIDE, quadB);
        quadBoxInto(quadB, boxB);
        if ((boxB[0] ?? 0) > maxX || (boxB[2] ?? 0) < minX || (boxB[1] ?? 0) > maxZ || (boxB[3] ?? 0) < minZ) continue;
        // One status whoever the winner is: the buckets are in no order, so
        // a label taken from the first overlap found would depend on it.
        if (cellsOverlap(q, quadB)) return CELL_TAKEN;
      }
    }
  }
  return CELL_OPEN;
}

/** Sets a cell's status, keeping the open buckets in step. */
function setStatus(index: CellIndex, seg: number, s: SegShape, local: number, now: number): void {
  const status = s.status as Uint8Array;
  const was = status[local];
  status[local] = now;
  if (index.dirty && was !== now) {
    cellQuad(s, local, quadD);
    const { x, z } = quadCentre(quadD);
    index.dirty.add(chunkAt(x, z));
  }
  if ((was === CELL_OPEN) !== (now === CELL_OPEN)) fileCell(index, index.openBuckets, seg, s, local, now === CELL_OPEN);
  if (index.watch && was !== now) {
    if (local % DEPTH === 0) index.watch.fronts.add(seg * KEY_STRIDE + local / DEPTH);
    else index.watch.columns.add(seg * KEY_STRIDE + Math.floor(local / DEPTH));
  }
  if (index.buildingWatch && was !== now && now !== CELL_OPEN) index.buildingWatch.blocked.add(seg);
}

/** Cell statuses as bits, for picking which cells to look at again. */
const BIT_OPEN = 1 << CELL_OPEN;
/** The bit an UNSET cell counts as in the masks below. */
const UNSET_BIT = 9;
/** Cells a new surface can block: ones it does not already find blocked by ground, a fold or a road. */
const NOT_UNDER_ROAD = BIT_OPEN | (1 << CELL_TAKEN) | (1 << CELL_CUT) | (1 << UNSET_BIT);
/** Cells a removed surface can free: ones blocked by a road. */
const UNDER_ROAD = 1 << CELL_ROAD;
/** Cells that lost ground to another cell. A fold depends on its own shape only. */
const LOST_GROUND = 1 << CELL_TAKEN;

/**
 * Calls `visit` with the key of every cell in the buckets whose status is
 * one of the bits in `statuses` and that overlaps quad `q`, whose box is
 * `box`, leaving out the cells `skip` picks. `q` is a cell when `isCell`,
 * and overlaps as `cellsOverlap` says, or else a road surface, and overlaps
 * as `quadsOverlap` says. A
 * cell in several buckets is visited once per bucket. The status is read
 * first, so most cells cost no geometry.
 */
function forOverlappingCells(
  index: CellIndex,
  q: Float64Array,
  box: Float64Array,
  statuses: number,
  isCell: boolean,
  visit: (key: number) => void,
  skip?: (key: number, seg: number) => boolean,
): void {
  const list = index.cellBuckets;
  forBuckets(index, box, (bucket) => {
    for (let e = list.heads[bucket] ?? -1; e >= 0; e = list.next[e] ?? -1) {
      const key = list.keys[e] ?? 0;
      const seg = segOfKey(key);
      if (skip?.(key, seg)) continue;
      const s = index.segs[seg];
      const local = key - seg * KEY_STRIDE;
      const status = s?.status?.[local] ?? UNSET;
      if (!s || ((1 << (status === UNSET ? UNSET_BIT : status)) & statuses) === 0) continue;
      cellQuad(s, local, quadB);
      quadBoxInto(quadB, boxB);
      if (boxesTouch(box, boxB) && (isCell ? cellsOverlap(q, quadB) : quadsOverlap(q, quadB))) visit(key);
    }
  });
}

// ---- Building and keeping current ----

/** Every cell of `net` walked from scratch. */
export function buildCellIndex(net: RoadNetwork, terrain: Terrain): CellIndex {
  const perSide = ceilOf(mapSize(terrain) / BUCKET);
  const index: CellIndex = {
    net,
    terrain,
    perSide,
    cellBuckets: new BucketLists(perSide * perSide),
    openBuckets: new BucketLists(perSide * perSide),
    surfaceBuckets: new BucketLists(perSide * perSide),
    segs: [],
    touched: new Set<number>(),
    pending: null,
    spare: null,
    restore: null,
    follows: false,
    dirty: null,
    watch: null,
    buildingWatch: null,
  };
  const limit = segmentIdLimit(net);
  /** Strips with cells, as `2 * segment + side on the anchor`. */
  const strips: number[] = [];
  for (let id = 0; id < limit; id++) {
    const s = shapeOf(net, id);
    index.segs.push(s);
    if (!s) continue;
    fileSurface(index, id, s, true);
    if (s.status) {
      fileCells(index, id, s, true);
      strips.push(2 * id, 2 * id + 1);
    }
  }
  // In claim order. A strip's cells at one depth go in their anchor's
  // order, and the pieces of one anchor never share an anchor cell, so
  // sorting strips by their front cell nearest the anchor's start sorts the
  // cells of every depth. Strips of one age and tier claim a row at a time
  // when they front a block, and a whole strip at a time when not.
  const frontOf = (strip: number) => {
    const s = index.segs[strip >> 1] as SegShape;
    return localOfAnchorCell(s, s.from, strip & 1, 0);
  };
  const fronts = new Map<number, number>();
  for (const strip of strips) fronts.set(strip, frontOf(strip));
  strips.sort((p, q) => {
    const a = index.segs[p >> 1] as SegShape;
    const b = index.segs[q >> 1] as SegShape;
    const pl = fronts.get(p) ?? 0;
    const ql = fronts.get(q) ?? 0;
    return claimsBefore(a, pl, keyOf(p >> 1, pl), b, ql, keyOf(q >> 1, ql)) ? -1 : 1;
  });
  const walkRow = (strip: number, depth: number) => {
    const id = strip >> 1;
    const s = index.segs[id] as SegShape;
    for (let j = 0; j < s.places; j++) {
      const local = localOfAnchorCell(s, s.from + j, strip & 1, depth);
      setStatus(index, id, s, local, walkCell(index, id, s, local));
    }
  };
  for (let i = 0; i < strips.length; ) {
    const head = index.segs[(strips[i] ?? 0) >> 1] as SegShape;
    const tier = tierAt(head, fronts.get(strips[i] ?? 0) ?? 0);
    let end = i + 1;
    while (end < strips.length) {
      const s = index.segs[(strips[end] ?? 0) >> 1] as SegShape;
      if (s.order !== head.order || tierAt(s, fronts.get(strips[end] ?? 0) ?? 0) !== tier) break;
      end++;
    }
    if (tier === NO_TIER) {
      for (let k = i; k < end; k++) {
        const strip = strips[k] ?? 0;
        const s = index.segs[strip >> 1] as SegShape;
        for (let j = 0; j < s.places; j++) {
          for (let depth = 0; depth < DEPTH; depth++) {
            const local = localOfAnchorCell(s, s.from + j, strip & 1, depth);
            setStatus(index, strip >> 1, s, local, walkCell(index, strip >> 1, s, local));
          }
        }
      }
    } else {
      for (let depth = 0; depth < DEPTH; depth++) for (let k = i; k < end; k++) walkRow(strips[k] ?? 0, depth);
    }
    i = end;
  }
  return index;
}

/** A cell waiting to be walked, with the segment shape it was queued under. */
interface Waiting {
  key: number;
  shape: SegShape;
}

/**
 * A queue of cells to walk, the one that claims first at the front. Each
 * entry keeps the shape its segment had when it was queued and is ordered
 * by that, so a change of roads that arrives while a walk is under way
 * leaves the queue in order: the entries of a replaced segment are skipped
 * when they come up, and its new cells are queued afresh.
 */
class ClaimQueue {
  private readonly heap: Waiting[] = [];
  /** For each segment with cells waiting, the shape they were queued under and a mark per cell. */
  private readonly waiting = new Map<number, { shape: SegShape; marks: Uint8Array }>();
  constructor(private readonly index: CellIndex) {}

  private marksOf(seg: number, shape: SegShape): Uint8Array {
    const known = this.waiting.get(seg);
    if (known?.shape === shape) return known.marks;
    const marks = new Uint8Array(shape.status?.length ?? 0);
    this.waiting.set(seg, { shape, marks });
    return marks;
  }

  /** Whether cell `key` of shape `shape` is waiting to be walked. Its segment's current shape when left out. */
  has(key: number, shape?: SegShape): boolean {
    const seg = Math.floor(key / KEY_STRIDE);
    const known = this.waiting.get(seg);
    const s = shape ?? this.index.segs[seg];
    return known !== undefined && known.shape === s && known.marks[key - seg * KEY_STRIDE] === 1;
  }

  /** Queues `key` of its segment's current shape unless it is waiting already. */
  push(key: number): void {
    const seg = Math.floor(key / KEY_STRIDE);
    const shape = this.index.segs[seg];
    if (!shape?.status) return;
    const marks = this.marksOf(seg, shape);
    const local = key - seg * KEY_STRIDE;
    if (marks[local] === 1) return;
    marks[local] = 1;
    const item = { key, shape };
    const heap = this.heap;
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!entryFirst(item, heap[parent] as Waiting)) break;
      heap[i] = heap[parent] as Waiting;
      i = parent;
    }
    heap[i] = item;
  }

  /** Whether nothing is left to walk. */
  empty(): boolean {
    return this.heap.length === 0;
  }

  /** The next cell to walk, still a cell of its segment's current shape, or undefined when none is left. */
  pop(): number | undefined {
    for (;;) {
      const item = this.popEntry();
      if (!item) return undefined;
      const seg = Math.floor(item.key / KEY_STRIDE);
      const known = this.waiting.get(seg);
      if (known?.shape === item.shape) known.marks[item.key - seg * KEY_STRIDE] = 0;
      // A segment replaced since: its new cells are queued on their own.
      if (this.index.segs[seg] === item.shape) return item.key;
    }
  }

  private popEntry(): Waiting | undefined {
    const heap = this.heap;
    const top = heap[0];
    const last = heap.pop();
    if (heap.length === 0 || last === undefined) return top;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= heap.length) break;
      const r = l + 1;
      const child = r < heap.length && entryFirst(heap[r] as Waiting, heap[l] as Waiting) ? r : l;
      if (!entryFirst(heap[child] as Waiting, last)) break;
      heap[i] = heap[child] as Waiting;
      i = child;
    }
    heap[i] = last;
    return top;
  }
}

/** Whether queue entry `p` claims before `q`, each by the shape it was queued under. */
function entryFirst(p: Waiting, q: Waiting): boolean {
  const ps = Math.floor(p.key / KEY_STRIDE);
  const qs = Math.floor(q.key / KEY_STRIDE);
  return claimsBefore(p.shape, p.key - ps * KEY_STRIDE, p.key, q.shape, q.key - qs * KEY_STRIDE, q.key);
}

/** A segment the roads changed, as it was before. */
interface Before {
  id: number;
  shape: SegShape | null;
  /** Where its cells were in the zone and density arrays. */
  start: number;
}

/**
 * Brings `index` up to date with its network and returns the new cell state
 * for `cells`, the old one, or null when no segment changed.
 *
 * A new segment's cell that lies on the same anchor cell as a removed
 * segment's, with the same road width, has the same corners to the bit, so
 * it starts from the removed cell's status instead of being walked: that is
 * what keeps a road cut by a long grid cheap. Claim order goes by anchor
 * cell, not by segment id (`claimsBefore`), so such a cell claims in the
 * same place in the order as the cell it replaces.
 */
function update(index: CellIndex, cells: CellState): { cells: CellState; work: number; folded: boolean } | null {
  const net = index.net;
  const limit = segmentIdLimit(net);
  const oldLimit = index.segs.length;
  const restore = index.restore;
  index.restore = null;
  // Nearly every call, from a query between changes: nothing to look at, and no garbage made finding that out (issue 166).
  // So nothing is allocated above this line. The list below lives on into
  // the walk, so V8 learns to make it in the old generation: made before
  // this return, the empty lists the grower's queries threw away were most
  // of what the old generation took in, and set off most of its major
  // collections (issue #209).
  if (index.touched.size === 0 && limit === oldLimit) return null;
  const changed: Before[] = [];
  const look = [...index.touched];
  // A new set rather than clear(): see `CellWatch`.
  index.touched = new Set();
  for (let id = Math.min(limit, oldLimit); id < Math.max(limit, oldLimit); id++) look.push(id);
  look.sort((p, r) => p - r);
  for (let i = 0; i < look.length; i++) {
    const id = look[i] as number;
    if (i > 0 && look[i - 1] === id) continue;
    const s = index.segs[id] ?? null;
    if (!sameAsNet(s, net, id)) changed.push({ id, shape: s, start: id < oldLimit ? (cells.offset[id] ?? 0) : 0 });
  }
  if (changed.length === 0 && limit === oldLimit) return null;
  noteCellsRelaid(net, changed);
  if (index.watch) {
    const { segs, nodes } = index.watch;
    for (const { id, shape } of changed) {
      segs.add(id);
      if (shape) nodes.add(shape.a).add(shape.b);
      if (isSegment(net, id)) nodes.add(net.segA[id] ?? 0).add(net.segB[id] ?? 0);
    }
  }
  if (index.buildingWatch) {
    const { relaid, nodes } = index.buildingWatch;
    for (const { id, shape } of changed) {
      if (!relaid.has(id)) relaid.set(id, shape);
      if (shape) nodes.add(shape.a).add(shape.b);
      if (isSegment(net, id)) nodes.add(net.segA[id] ?? 0).add(net.segB[id] ?? 0);
    }
  }
  // A change still settling is folded into this one rather than finished
  // here, which could take far longer than a tick. Its tasks run now, so
  // the buckets match the shapes, and its cells still to walk join this
  // walk. The walk is right from any statuses, so long as every cell that
  // may be wrong is in the queue or is sent there by a neighbour that
  // changes, and that holds for both changes' cells.
  const earlier = index.pending;
  const queue = earlier ? finishTasks(earlier) : new ClaimQueue(index);
  const box = new Float64Array(4);
  const q = new Float64Array(8);
  const seedOverlapping = (quad: Float64Array, statuses: number, isCell: boolean) => {
    quadBoxInto(quad, box);
    forOverlappingCells(index, quad, box, statuses, isCell, (key) => queue.push(key), (key) => queue.has(key));
  };
  // A surface that comes can only block a cell, and one that goes can only free one.
  const seedUnderSurface = (s: SegShape, statuses: number) => {
    for (let k = 0; k < s.pieces; k++) seedOverlapping(surfacePiece(s, k), statuses, false);
  };

  // Removed shapes with cells, by the anchor they measure them on.
  const byAnchor = new Map<string, Before[]>();
  for (const c of changed) {
    if (!c.shape?.status) continue;
    const key = anchorKeyOf(c.shape);
    const list = byAnchor.get(key);
    if (list) list.push(c);
    else byAnchor.set(key, [c]);
  }

  // Finding the cells a change reaches is left to the job, a task at a
  // time, in this order, before its walk starts. Nothing reads the buckets
  // until the job is done: a query, a step's slice and the next change all
  // finish it first.
  const seeds: Seed[] = [];
  // The old shapes leave the buckets.
  for (const { id, shape } of changed) {
    if (!shape) continue;
    seeds.push({
      run: () => {
        fileCells(index, id, shape, false);
        fileSurface(index, id, shape, false);
      },
      cost: fileCost(shape),
    });
  }

  // The new shapes arrive, each cell starting from the removed cell on its
  // ground where there is one.
  index.segs.length = limit;
  for (let id = oldLimit; id < limit; id++) index.segs[id] = null;
  /** For each removed shape, the cells a new cell took over as they were. */
  const kept = new Map<Before, Uint8Array>();
  /** New cells on no removed cell's ground: counted from the shapes alone, whatever has been walked. */
  let fresh = 0;
  for (const { id } of changed) {
    if (id >= limit) continue;
    const s = shapeOf(net, id);
    index.segs[id] = s;
    if (!s) continue;
    const status = s.status;
    const sources = status ? byAnchor.get(anchorKeyOf(s)) : undefined;
    if (status && !sources) fresh += status.length;
    if (status && sources) {
      // The first removed shape, in order, that has a cell's anchor cell
      // gives it its status. A run of depths at a time.
      const got = new Uint8Array(status.length);
      for (const b of sources) {
        const o = b.shape as SegShape;
        if (o.half !== s.half) continue;
        const from = o.status as Uint8Array;
        let marks = kept.get(b);
        forSharedRuns(s, o, (sl, ol) => {
          // A strip on another tier claims in another place in the order, so it is walked.
          if (tierAt(s, sl) !== tierAt(o, ol)) return;
          // A side that gains or loses its sidewalk in a restyle opens or closes its cells, so they are walked (#901).
          if (sideZoned(s, sl) !== sideZoned(o, ol)) return;
          for (let d = 0; d < DEPTH; d++) {
            const local = sl + d;
            if (got[local] === 1) continue;
            got[local] = 1;
            // A cell an earlier change had still to walk has no settled status to give.
            status[local] = queue.has(keyOf(b.id, ol + d), o) ? UNSET : (from[ol + d] ?? UNSET);
            if (!marks) {
              marks = new Uint8Array(from.length);
              kept.set(b, marks);
            }
            marks[ol + d] = 1;
          }
        });
      }
      for (let local = 0; local < status.length; local++) if (got[local] === 0) fresh++;
    }
    seeds.push({
      run: () => {
        fileSurface(index, id, s, true);
        fileCells(index, id, s, true);
      },
      cost: fileCost(s),
    });
  }

  // Cells with nothing to start from are walked. Queued by the job, ahead
  // of the surface tasks that skip queued cells: a big grid has thousands.
  // Their walks are counted in `fresh` already, but queuing them is work of
  // its own, about what filing them is: 1.7 ms in one step of a grid at the
  // cap on the scale cities while it counted nothing (#358).
  for (const { id } of changed) {
    const status = index.segs[id]?.status;
    if (!status) continue;
    seeds.push({
      run: () => {
        for (let local = 0; local < status.length; local++) if (status[local] === UNSET) queue.push(keyOf(id, local));
      },
      cost: status.length * ZONING_BALANCE.settleFiledCellCost,
    });
  }
  // Cells under a surface that went may be free now, and are walked.
  for (const { shape } of changed) {
    if (!shape || shape.pieces === 0) continue;
    seeds.push({ run: () => seedUnderSurface(shape, UNDER_ROAD), cost: shape.pieces * ZONING_BALANCE.settleSurfacePieceCost });
  }
  // Cells under a surface that came are blocked by it, whatever claims
  // first, unless they were already blocked by their own shape: no walk
  // needed. One that held ground lets it go to the cells after it.
  const quadC = new Float64Array(8);
  for (const { id } of changed) {
    const shape = index.segs[id];
    if (!shape) continue;
    for (let k = 0; k < shape.pieces; k++) seeds.push({ cost: ZONING_BALANCE.settleSurfacePieceCost, run: () => {
      const piece = surfacePiece(shape, k);
      quadBoxInto(piece, box);
      const pieceBox = Float64Array.from(box);
      forOverlappingCells(
        index,
        piece,
        pieceBox,
        NOT_UNDER_ROAD,
        false,
        (key) => {
          const seg = segOfKey(key);
          const c = index.segs[seg] as SegShape;
          const local = key - seg * KEY_STRIDE;
          cellQuad(c, local, quadC);
          if (!isConvexQuad(quadC)) return;
          const was = c.status?.[local];
          setStatus(index, seg, c, local, CELL_ROAD);
          if (was !== CELL_OPEN) return;
          // The cell behind it is cut off now.
          if (local % DEPTH < DEPTH - 1 && !queue.has(key + 1)) queue.push(key + 1);
          quadBoxInto(quadC, box);
          forOverlappingCells(
            index,
            quadC,
            box,
            LOST_GROUND,
            true,
            (other) => {
              if (claimsFirst(index, key, other)) queue.push(other);
            },
            (other) => queue.has(other),
          );
        },
        // Its own road's cells, on any piece of its anchor, only touch its surface, and fresh cells are walked anyway.
        (key, seg) => {
          if (seg === id || queue.has(key)) return true;
          const c = index.segs[seg];
          return !!c && sameAnchor(c, shape);
        },
      );
    } });
  }
  // Cells that lost ground to a cell that went and that no cell took over.
  for (const c of changed) {
    const status = c.shape?.status;
    if (!status) continue;
    const marks = kept.get(c);
    // Counted already, as the removed cells nothing took over.
    seeds.push({
      cost: 0,
      run: () => {
        for (let local = 0; local < status.length; local++) {
          if (status[local] !== CELL_OPEN || marks?.[local] === 1) continue;
          cellQuad(c.shape as SegShape, local, q);
          seedOverlapping(q, LOST_GROUND, true);
        }
      },
    });
  }
  index.pending = { queue, seeds, nextSeed: 0 };
  // The tasks count too: what each counts for follows from the shapes as well.
  let work = 0;
  for (const seed of seeds) work += seed.cost;
  // How big the change is, so every machine that applies it agrees how many
  // ticks it may take to settle: the new cells with nothing to start from,
  // and the removed cells no new cell took over. Both follow from the road
  // shapes alone, not from how far an earlier change has settled.
  work += fresh;
  for (const c of changed) {
    const gone = c.shape?.status;
    if (!gone) continue;
    const marks = kept.get(c);
    for (let local = 0; local < gone.length; local++) if (marks?.[local] !== 1) work++;
  }
  // A copy's cells came laid out in the delta that brought the roads.
  return { cells: index.follows ? cells : relayout(index, cells, changed, byAnchor, restore), work, folded: earlier !== null };
}

/**
 * Runs the tasks still to run of a change still settling, so the buckets
 * match the shapes before the next change replaces any, and returns its
 * queue for the next change to add to.
 */
function finishTasks(job: SettleJob): ClaimQueue {
  while (job.nextSeed < job.seeds.length) (job.seeds[job.nextSeed++] as Seed).run();
  return job.queue;
}

/**
 * Walks up to `limit` of the cells a change left to walk, in claim order.
 * A cell that gains or loses its claim sends every later cell it overlaps
 * round again. Returns whether the change has settled.
 */
function drain(index: CellIndex, limit: number): boolean {
  const job = index.pending;
  if (!job) return true;
  const queue = job.queue;
  let walked = 0;
  // Every seeding task runs before the first cell is walked.
  while (job.nextSeed < job.seeds.length) {
    if (walked >= limit) return false;
    const seed = job.seeds[job.nextSeed++] as Seed;
    seed.run();
    walked += seed.cost;
  }
  const q = new Float64Array(8);
  const box = new Float64Array(4);
  while (walked < limit) {
    const key = queue.pop();
    if (key === undefined) break;
    walked++;
    const seg = segOfKey(key);
    const s = index.segs[seg];
    if (!s?.status) continue;
    const local = key - seg * KEY_STRIDE;
    const was = s.status[local];
    const now = walkCell(index, seg, s, local);
    setStatus(index, seg, s, local, now);
    if ((was === CELL_OPEN) === (now === CELL_OPEN)) continue;
    // The cell behind it is cut off, or no longer, with it.
    if (local % DEPTH < DEPTH - 1) queue.push(key + 1);
    cellQuad(s, local, q);
    quadBoxInto(q, box);
    // A cell that now holds ground can only take it from open cells; one
    // that let it go can only give it to cells that lost ground.
    forOverlappingCells(
      index,
      q,
      box,
      now === CELL_OPEN ? BIT_OPEN : LOST_GROUND,
      true,
      (other) => {
        if (claimsFirst(index, key, other)) queue.push(other);
      },
      (other) => queue.has(other),
    );
  }
  if (!queue.empty()) return false;
  index.pending = null;
  return true;
}

/**
 * The zone and density arrays laid out for the roads `index` now has. An
 * unchanged segment keeps its run. A changed one takes, cell by cell, the
 * zone of the removed cell on the same anchor cell, whatever the road's
 * width: so a split, an upgrade, a reverse and an undo that joins pieces
 * again all keep each zone on its ground.
 */
function relayout(
  index: CellIndex,
  cells: CellState,
  changed: readonly Before[],
  byAnchor: ReadonlyMap<string, Before[]>,
  restore: Int32Array | null,
): CellState {
  const limit = index.segs.length;
  // Not cleared: every entry is written below.
  const offset = offsetBuffer(index.spare?.offset, cells.offset, limit + 1);
  // Up to the first changed id the runs start where they did.
  const first = Math.min(changed[0]?.id ?? limit, limit, cells.offset.length - 1);
  offset.set(cells.offset.subarray(0, first + 1));
  // After it, a stretch of unchanged runs moves by however much the
  // changed runs before it grew or shrank.
  let total = offset[first] ?? 0;
  let id = first;
  const oldLimit = cells.offset.length - 1;
  for (let c = 0; c <= changed.length; c++) {
    const next = Math.min(changed[c]?.id ?? limit, limit);
    // Ids past the old limit that are still unchanged were never live, and have no cells.
    const known = Math.min(next, oldLimit);
    if (id < known) {
      const shift = total - (cells.offset[id] ?? 0);
      for (; id < known; id++) offset[id] = (cells.offset[id] ?? 0) + shift;
      total = (cells.offset[known] ?? 0) + shift;
    }
    for (; id < next; id++) offset[id] = total;
    if (next >= limit) break;
    offset[next] = total;
    total += index.segs[next]?.status?.length ?? 0;
    id = next + 1;
  }
  offset[limit] = total;
  const zone = layoutBuffer(index.spare?.zone, cells.zone, total);
  const density = layoutBuffer(index.spare?.density, cells.density, total);
  // Unchanged segments between two changed ones have their runs side by
  // side in both layouts, so each stretch is one copy.
  let stretch = 0;
  const copyStretch = (end: number) => {
    if (end > stretch) {
      const from = cells.offset[stretch] ?? 0;
      const upTo = cells.offset[end] ?? 0;
      zone.set(cells.zone.subarray(from, upTo), offset[stretch] ?? 0);
      density.set(cells.density.subarray(from, upTo), offset[stretch] ?? 0);
    }
  };
  for (const c of changed) {
    if (c.id >= limit) break;
    // The old layout has runs up to `oldLimit` only. A new id past it can be
    // the first changed one, when the id before it came and went in the same
    // change, as the middle of a cut stretch does: reading the old offsets
    // past their end copied nothing, and every run since the last changed
    // segment kept what the reused buffer held from an older layout (#916).
    copyStretch(Math.min(c.id, oldLimit));
    stretch = c.id + 1;
  }
  copyStretch(Math.min(limit, oldLimit));
  const restoring = restore ? new Map(readJournals(restore).map((j) => [j.seg, j])) : null;
  for (const c of changed) {
    if (c.id >= limit) continue;
    const s = index.segs[c.id];
    const status = s?.status;
    if (!s || !status) continue;
    // The buffers are not cleared, so a changed run starts unzoned here.
    const to = offset[c.id] ?? 0;
    zone.fill(0, to, to + status.length);
    density.fill(0, to, to + status.length);
    const sources = byAnchor.get(anchorKeyOf(s)) ?? [];
    const back = restoring?.get(c.id);
    if (sources.length === 0 && !back) continue;
    // The first removed shape, in order, that has a cell's anchor cell gives it its zone.
    const got = new Uint8Array(status.length);
    for (const b of sources) {
      forSharedRuns(s, b.shape as SegShape, (sl, ol) => {
        for (let d = 0; d < DEPTH; d++) {
          if (got[sl + d] === 1) continue;
          got[sl + d] = 1;
          zone[to + sl + d] = cells.zone[b.start + ol + d] ?? 0;
          density[to + sl + d] = cells.density[b.start + ol + d] ?? 0;
        }
      });
    }
    // A cell no removed cell carried a zone to takes the one an undo brings back for it.
    if (restore && back && journalCells(restore, back) === status.length && journalFits(index.net, back)) {
      forJournalCells(restore, back, status.length, (local, z, d) => {
        if (got[local] === 1) return;
        zone[to + local] = z;
        density[to + local] = d;
      });
    }
  }
  // State lets go of the old arrays, so they become the spare.
  index.spare = { offset: cells.offset, zone: cells.zone, density: cells.density };
  return { offset, zone, density };
}

/**
 * An array of `length` for a new layout: a view on the spare buffer when it
 * is big enough and not the one state holds now, else a new buffer with
 * room to grow. A spare holds an old layout, and `relayout` writes every
 * cell over it rather than clearing 2.9 million first. Like the network's
 * arrays, the view is exactly `length` long, so saves, hashes and copies
 * see only the cells.
 */
function layoutBuffer(spare: Uint8Array | undefined, current: Uint8Array, length: number): Uint8Array {
  if (spare && spare.buffer !== current.buffer && spare.buffer.byteLength >= length) {
    return new Uint8Array(spare.buffer, 0, length);
  }
  return new Uint8Array(new ArrayBuffer(ceilOf(length * 1.25) + 1024), 0, length);
}

/**
 * The offsets of a new layout, as `layoutBuffer` gives the zones: on the
 * spare buffer when it can be. A new one for each road change was about
 * 80 MB an hour of buffers in the soak, enough to set off major
 * collections on the sim's thread (issue #209).
 */
function offsetBuffer(spare: Int32Array | undefined, current: Int32Array, length: number): Int32Array {
  if (spare && spare.buffer !== current.buffer && spare.buffer.byteLength >= length * 4) {
    return new Int32Array(spare.buffer, 0, length);
  }
  return new Int32Array(new ArrayBuffer((ceilOf(length * 1.25) + 256) * 4), 0, length);
}

// Live indexes by network object, like the spatial index and the blocks. A
// network loaded from a save, cloned or replayed is a new object, so it
// gets a fresh index built from its arrays.
const live = new DerivedCache<RoadNetwork, CellIndex>();

/**
 * The cell index of `state`'s roads, built on first use, without walking
 * any change the roads have had since it last looked. A state whose roads
 * were changed without a step, as a test may, and whose index was never
 * built, has its cells laid out afresh here: a segment keeps its zones if it
 * has as many cells as it had, and starts unzoned otherwise.
 */
function indexOf(state: SimState): { index: CellIndex; built: boolean } {
  const known = live.get(state.roads);
  if (known) return { index: known, built: false };
  const index = buildCellIndex(state.roads, terrainOf(state.seed));
  const touch = (id: number) => index.touched.add(id);
  observeNetwork(state.roads, { nodeAdded: () => undefined, nodeRemoving: () => undefined, segmentAdded: touch, segmentRemoving: touch });
  live.set(state.roads, index);
  state.cells = fitCells(index, state.cells);
  return { index, built: true };
}

/**
 * The cell index of `state`'s roads with every cell settled, and the cells
 * in state laid out for the roads as they are now. Every query goes
 * through here, so a query never sees cells older than the roads, nor a
 * change half walked.
 */
export function syncCells(state: SimState): CellIndex {
  const { index, built } = indexOf(state);
  if (!built) state.cells = update(index, state.cells)?.cells ?? state.cells;
  drain(index, Infinity);
  return index;
}

/**
 * Gives the cell index the spare buffers a road change lays the cells out
 * into, as the first change would make them. Without them the first road
 * built after a load allocated a new zone, density and offset array for
 * every cell of the city inside that step (issue #364). A host calls this
 * at load (`prepareDerived`). The spare is never read, only written over.
 */
export function reserveCellSpare(state: SimState): void {
  const index = live.get(state.roads);
  if (!index || index.spare) return;
  const cells = state.cells;
  index.spare = {
    offset: offsetBuffer(undefined, cells.offset, cells.offset.length),
    zone: layoutBuffer(undefined, cells.zone, cells.zone.length),
    density: layoutBuffer(undefined, cells.density, cells.density.length),
  };
}

/**
 * The cell index of `state`'s roads with the cells in state laid out for
 * the roads as they are now, but without walking any change still
 * settling: segment shapes and runs are current, statuses may not be. For
 * the building index (buildings/where.ts), which follows the shapes and
 * must not walk a big change in one step, past the tick budget the slicing
 * protects.
 */
export function laidOutCells(state: SimState): CellIndex {
  const { index, built } = indexOf(state);
  if (built) drain(index, Infinity);
  else state.cells = update(index, state.cells)?.cells ?? state.cells;
  return index;
}

/**
 * Makes sure `state`'s roads have a cell index that has seen every change
 * so far, so the next change is laid out from the cells as they are now.
 * For an undo about to bring segments back with their zoning.
 */
export function readyCells(state: SimState): void {
  laidOutCells(state);
}

/**
 * Gives the segments an undo has just put back the zoning `journals` hold,
 * at the next layout: each cell no removed cell carries a zone to takes the
 * journal's. Call `readyCells` before the undo changes the roads.
 */
export function restoreZones(state: SimState, journals: Int32Array): void {
  const index = live.get(state.roads);
  if (index) index.restore = journals;
}

/**
 * Brings the cells up to date after a command that may have changed the
 * roads (commands.ts). The zone and density arrays in state are laid out
 * for the new roads at once. A change that walks no more than
 * `settleCellsPerTick` cells settles at once too. A bigger one is given
 * `state.cellsReadyAt`, the tick by which it must be settled, from its size
 * and the tick an earlier change settles by, so every machine gives it the
 * same tick; until then `settleCells` walks one slice of it a step. A change
 * that arrives while another settles joins its walk. Nothing in the sim may read whether a cell
 * is blocked before that tick (`cellsSettled`).
 */
export function stepCells(state: SimState): void {
  const { index, built } = indexOf(state);
  if (built) return;
  const result = update(index, state.cells);
  // No road changed: any change still settling carries on at its own pace.
  if (!result) return;
  const { cells, work, folded } = result;
  state.cells = cells;
  // The walk can send cells round again past its counted size, so the
  // ready tick allows for that, and the last step is not left a pile.
  const ticks = ceilOf((work * ZONING_BALANCE.settleRewalkAllowance) / ZONING_BALANCE.settleCellsPerTick);
  if (ticks <= 1) {
    // While an earlier change is still settling, by the state's own clock,
    // this one adds its tick to the wait, so its work has a slice of its
    // own. From state alone: a city loaded mid-settle, which settled at
    // load and has nothing pending, extends it just the same.
    if (state.cellsReadyAt > state.tick) state.cellsReadyAt += ticks;
    // Settled at once, unless it joined a walk still under way.
    if (!folded) drain(index, Infinity);
    return;
  }
  // A big change gets ticks of its own after any earlier change's, so the
  // two never have to share a tick's slice. From state alone, so a city
  // loaded mid-settle, which settled everything at load, agrees. The step
  // that applies it walks nothing (`settleCells`), so it is one tick more
  // than the slices: without it a change of two slices was walked whole by
  // the one step after, at twice a slice and more (#358).
  const from = state.cellsReadyAt > state.tick ? state.cellsReadyAt : state.tick;
  state.cellsReadyAt = from + 1 + ticks;
  if (index.pending) index.pending.fresh = true;
}

/**
 * Walks one slice of a change still settling, once a step, paused or not.
 * The step that applied a change too big for one tick walks none of it:
 * laying the change out was that step's work. The step whose tick is the
 * last before `state.cellsReadyAt` walks whatever is left, however much
 * that is, so the cells are settled on that tick on every machine,
 * whatever its speed (CLAUDE.md rule 5).
 */
export function settleCells(state: SimState): void {
  const index = live.get(state.roads);
  if (!index?.pending) return;
  const last = state.tick + 1 >= state.cellsReadyAt;
  if (index.pending.fresh && !last) {
    index.pending.fresh = false;
    return;
  }
  drain(index, last ? Infinity : ZONING_BALANCE.settleCellsPerTick);
}

/** Whether the sim may read which cells are blocked: no change of roads is still settling. */
export function cellsSettled(state: SimState): boolean {
  return state.tick >= state.cellsReadyAt;
}

/**
 * Whether the walk of every change so far is done, which can be before
 * `cellsSettled`: paused steps walk too, while the clock stands still. For
 * a view deciding when to show cells, never for the sim, whose rules must
 * not depend on how many paused steps a host ran.
 */
export function cellsWalked(state: SimState): boolean {
  const index = live.get(state.roads);
  return !index?.pending;
}

/**
 * Whether `syncCells` would leave `state` as it is: the cell index exists,
 * no change of roads is waiting to be laid out, no undo's zoning is waiting
 * to come back with it, and no change is still walking.
 * For derived data catching up between reads (derived.ts), which must
 * never be what lays cells out in state, since a city loaded from a save
 * that has not built that data would lay them out later and hash
 * differently meanwhile.
 */
export function cellsLaidOut(state: SimState): boolean {
  const index = live.get(state.roads);
  return !!index && !index.pending && !index.restore && index.touched.size === 0 && index.segs.length === segmentIdLimit(index.net);
}

/** `cells` as they are when they fit the roads, or laid out afresh as `syncCells` says. */
function fitCells(index: CellIndex, cells: CellState): CellState {
  const limit = index.segs.length;
  let fits = cells.offset.length === limit + 1 && (cells.offset[0] ?? 0) === 0;
  for (let id = 0; fits && id < limit; id++) {
    fits = (cells.offset[id + 1] ?? 0) - (cells.offset[id] ?? 0) === (index.segs[id]?.status?.length ?? 0);
  }
  if (fits && cells.zone.length === (cells.offset[limit] ?? 0)) return cells;
  const offset = new Int32Array(limit + 1);
  let total = 0;
  for (let id = 0; id < limit; id++) {
    offset[id] = total;
    total += index.segs[id]?.status?.length ?? 0;
  }
  offset[limit] = total;
  const zone = new Uint8Array(total);
  const density = new Uint8Array(total);
  for (let id = 0; id < limit && id + 1 < cells.offset.length; id++) {
    const from = cells.offset[id] ?? 0;
    const count = (cells.offset[id + 1] ?? 0) - from;
    if (count !== (offset[id + 1] ?? 0) - (offset[id] ?? 0) || from < 0 || from + count > cells.zone.length) continue;
    zone.set(cells.zone.subarray(from, from + count), offset[id] ?? 0);
    density.set(cells.density.subarray(from, from + count), offset[id] ?? 0);
  }
  return { offset, zone, density };
}

/**
 * For a client's copy of a city, after a delta's road rows and cells are
 * copied into `state` (delta.ts): brings the copy's cell index up to date,
 * if it has one, and returns the 500 m chunks, as `cj * CHUNKS_PER_SIDE + ci`
 * ascending, holding a cell that came, went, changed status or is one of
 * `painted`. `segs` are the segment ids whose rows the delta carried, and
 * `painted` the keys, `segment * CELL_KEY_STRIDE + place in its run`, of
 * cells whose zone the delta set.
 *
 * A copy nobody has asked about cells yet has no index, and building one
 * costs as much as a whole walk, so none is built here and no chunk is
 * returned: nothing has been drawn that could need drawing again. The first
 * query builds the index from the copy as it then is.
 */
export function followCells(state: SimState, segs: ArrayLike<number>, painted: ArrayLike<number>): number[] {
  const index = live.get(state.roads);
  if (!index) return [];
  index.follows = true;
  index.dirty ??= new Set();
  for (let i = 0; i < segs.length; i++) index.touched.add(segs[i] as number);
  syncCells(state);
  const q = new Float64Array(8);
  for (let i = 0; i < painted.length; i++) {
    const key = painted[i] as number;
    const seg = segOfKey(key);
    const s = index.segs[seg];
    const local = key - seg * KEY_STRIDE;
    if (!s?.status || local >= s.status.length) continue;
    cellQuad(s, local, q);
    const { x, z } = quadCentre(q);
    index.dirty.add(chunkAt(x, z));
  }
  const chunks = [...index.dirty].sort((a, b) => a - b);
  // A new set rather than clear(): see `CellWatch`.
  index.dirty = new Set();
  return chunks;
}

// ---- Queries ----

/** One cell: its name, where it sits in the zone and density arrays, and whether it can be zoned. */
export interface CellInfo extends CellRef {
  /** Index in `state.cells.zone` and `state.cells.density`. */
  index: number;
  /** CELL_OPEN, or why it is blocked. */
  status: number;
}

function infoOf(index: CellIndex, cells: CellState, key: number): CellInfo {
  const segment = segOfKey(key);
  const local = key - segment * KEY_STRIDE;
  const { side, place, depth } = fromLocal(local);
  return {
    segment,
    side,
    place,
    depth,
    index: (cells.offset[segment] ?? 0) + local,
    status: index.segs[segment]?.status?.[local] ?? UNSET,
  };
}

function checkPoint(x: number, z: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(z)) throw new RangeError(`point (${x}, ${z}) is not finite`);
}

/**
 * The cell whose ground holds point (x, z), edges included, or null. Where
 * cells overlap, an open cell before a blocked one, then the one that claims
 * first.
 */
export function cellAt(state: SimState, x: number, z: number): CellInfo | null {
  checkPoint(x, z);
  const index = syncCells(state);
  const bucket = bucketOf(index, z) * index.perSide + bucketOf(index, x);
  let best = -1;
  let bestOpen = false;
  const q = new Float64Array(8);
  const list = index.cellBuckets;
  for (let e = list.heads[bucket] ?? -1; e >= 0; e = list.next[e] ?? -1) {
    const key = list.keys[e] ?? 0;
    const seg = segOfKey(key);
    const s = index.segs[seg];
    if (!s) continue;
    const local = key - seg * KEY_STRIDE;
    cellQuad(s, local, q);
    if (!quadContains(q, x, z)) continue;
    const open = s.status?.[local] === CELL_OPEN;
    if (best < 0 || (open && !bestOpen) || (open === bestOpen && claimsFirst(index, key, best))) {
      best = key;
      bestOpen = open;
    }
  }
  return best < 0 ? null : infoOf(index, state.cells, best);
}

/** Keys of the cells in the buckets over the box whose centres `keep` takes, by segment and then run order. */
function keysInBox(index: CellIndex, minX: number, minZ: number, maxX: number, maxZ: number, keep: (x: number, z: number) => boolean): number[] {
  const box = Float64Array.of(minX, minZ, maxX, maxZ);
  const found = new Set<number>();
  const q = new Float64Array(8);
  const list = index.cellBuckets;
  forBuckets(index, box, (bucket) => {
    for (let e = list.heads[bucket] ?? -1; e >= 0; e = list.next[e] ?? -1) {
      const key = list.keys[e] ?? 0;
      if (found.has(key)) continue;
      const seg = segOfKey(key);
      const s = index.segs[seg];
      if (!s) continue;
      cellQuad(s, key - seg * KEY_STRIDE, q);
      const { x, z } = quadCentre(q);
      if (keep(x, z)) found.add(key);
    }
  });
  return [...found].sort((p, r) => p - r);
}

/**
 * Every cell whose centre lies inside the rectangle, edges included, open or
 * blocked, by segment id and then place, side and depth.
 */
export function cellsInBox(state: SimState, minX: number, minZ: number, maxX: number, maxZ: number): CellInfo[] {
  checkPoint(minX, minZ);
  checkPoint(maxX, maxZ);
  if (minX > maxX || minZ > maxZ) throw new RangeError("the box's minimum is past its maximum");
  const index = syncCells(state);
  const keys = keysInBox(index, minX, minZ, maxX, maxZ, (x, z) => x >= minX && x <= maxX && z >= minZ && z <= maxZ);
  return keys.map((key) => infoOf(index, state.cells, key));
}

/**
 * How far past a bucket's own ground `WholeBuckets.covers` is asked about,
 * metres. A centre in the bucket is then at least this far inside whatever
 * the grown ground is inside, so a test that passes on the grown corners
 * passes on the centre too, with room to spare for rounding.
 */
export const WHOLE_MARGIN = 1;

/** A bucket the caller can answer for whole: see `forOpenCellsInBoxes`. */
export interface WholeBuckets {
  /**
   * True if every point of the box from (minX, minZ) to (maxX, maxZ) is one
   * `visit` would take, given the first `n` of `boxes`, the boxes that
   * touch the bucket. False whenever unsure: the cells are then visited one
   * by one.
   */
  covers(minX: number, minZ: number, maxX: number, maxZ: number, boxes: Int32Array, n: number): boolean;
  /** Takes the open cell at `slot`, as `visit` would have. */
  take(slot: number): void;
}

// Scratch for `forOpenCellsInBoxes`, kept between calls. Not state.
let boxRanges = new Int32Array(64);
let boxHits = new Int32Array(16);
let bucketBoxes = new Int32Array(16);
/** For each bucket, the call that last read it, so buckets under two boxes are read once. */
let bucketSeen = new Int32Array(0);
let bucketCall = 0;

/**
 * Calls `visit` once with every open cell whose centre lies in at least one
 * of the `count` boxes in `boxes`, four numbers each (min x, min z, max x,
 * max z), with the cell's slot in `cells`, its centre, and the boxes it
 * lies in: the first `hitCount` of `hits`, in the order given. Each bucket
 * a box touches is read once, however many boxes touch it, and only those
 * buckets: a stroke laid out in an L or along a diagonal reads no more than
 * its own rectangles cover. A cell `skip` picks costs no geometry. Does not
 * bring the index up to date: the caller has called `syncCells`. For a
 * ZoneCells stroke of many rectangles (zone.ts).
 *
 * `whole`, when given, is asked about each bucket away from the map's edge
 * that holds open cells, with the bucket's ground grown by `WHOLE_MARGIN`
 * metres each way and the boxes that touch it. When it answers true, every
 * centre in the bucket is one `visit` would take, so each open cell filed
 * there as its home, and not picked by `skip`, goes to `whole.take` without
 * its corners being worked out (issue #496). A stroke at the cap covers
 * thousands of buckets, nearly all of them whole.
 */
export function forOpenCellsInBoxes(
  index: CellIndex,
  cells: CellState,
  boxes: Float64Array,
  count: number,
  skip: (slot: number) => boolean,
  visit: (slot: number, x: number, z: number, hits: Int32Array, hitCount: number) => void,
  whole?: WholeBuckets,
): void {
  if (count === 0) return;
  const edge = index.perSide - 1;
  if (boxRanges.length < count * 4) boxRanges = new Int32Array(count * 4);
  if (boxHits.length < count) boxHits = new Int32Array(count);
  if (bucketBoxes.length < count) bucketBoxes = new Int32Array(count);
  const buckets = index.perSide * index.perSide;
  if (bucketSeen.length < buckets) bucketSeen = new Int32Array(buckets);
  // A fresh mark for this call; on wrapping round, every bucket is unread again.
  if (++bucketCall > 0x3fffffff) {
    bucketSeen.fill(0);
    bucketCall = 1;
  }
  const call = bucketCall;
  const seen = bucketSeen;
  const ranges = boxRanges;
  const hits = boxHits;
  const here = bucketBoxes;
  for (let b = 0; b < count; b++) {
    const bi0 = bucketOf(index, boxes[4 * b] ?? 0);
    const bj0 = bucketOf(index, boxes[4 * b + 1] ?? 0);
    const bi1 = bucketOf(index, boxes[4 * b + 2] ?? 0);
    const bj1 = bucketOf(index, boxes[4 * b + 3] ?? 0);
    ranges[4 * b] = bi0;
    ranges[4 * b + 1] = bj0;
    ranges[4 * b + 2] = bi1;
    ranges[4 * b + 3] = bj1;
  }
  const q = quadW;
  const list = index.openBuckets;
  for (let box = 0; box < count; box++) {
    for (let j = ranges[4 * box + 1] ?? 0; j <= (ranges[4 * box + 3] ?? -1); j++) {
      for (let i = ranges[4 * box] ?? 0; i <= (ranges[4 * box + 2] ?? -1); i++) {
        const bucket = j * index.perSide + i;
        if (seen[bucket] === call) continue;
        seen[bucket] = call;
        const head = list.heads[bucket] ?? -1;
        if (head < 0) continue;
        // The boxes that touch this bucket.
        let n = 0;
        for (let b = 0; b < count; b++) {
          if (i >= (ranges[4 * b] ?? 0) && j >= (ranges[4 * b + 1] ?? 0) && i <= (ranges[4 * b + 2] ?? 0) && j <= (ranges[4 * b + 3] ?? 0)) here[n++] = b;
        }
        if (n === 0) continue;
        // A bucket on the map's edge also homes centres past it (`bucketOf` clamps), so it is never whole.
        if (whole && i > 0 && j > 0 && i < edge && j < edge && whole.covers(i * BUCKET - WHOLE_MARGIN, j * BUCKET - WHOLE_MARGIN, (i + 1) * BUCKET + WHOLE_MARGIN, (j + 1) * BUCKET + WHOLE_MARGIN, here, n)) {
          for (let e = head; e >= 0; e = list.next[e] ?? -1) {
            if (list.home[e] !== 1) continue;
            const key = list.keys[e] ?? 0;
            const seg = segOfKey(key);
            if (!index.segs[seg]) continue;
            const slot = (cells.offset[seg] ?? 0) + key - seg * KEY_STRIDE;
            if (!skip(slot)) whole.take(slot);
          }
          continue;
        }
        for (let e = head; e >= 0; e = list.next[e] ?? -1) {
          // A cell is filed in every bucket it touches: it is taken in the one its centre is in.
          if (list.home[e] !== 1) continue;
          const key = list.keys[e] ?? 0;
          const seg = segOfKey(key);
          const s = index.segs[seg];
          if (!s) continue;
          const local = key - seg * KEY_STRIDE;
          const slot = (cells.offset[seg] ?? 0) + local;
          if (skip(slot)) continue;
          cellQuad(s, local, q);
          const x = ((q[0] ?? 0) + (q[2] ?? 0) + (q[4] ?? 0) + (q[6] ?? 0)) / 4;
          const z = ((q[1] ?? 0) + (q[3] ?? 0) + (q[5] ?? 0) + (q[7] ?? 0)) / 4;
          let hitCount = 0;
          for (let k = 0; k < n; k++) {
            const b = here[k] ?? 0;
            if (x < (boxes[4 * b] ?? 0) || z < (boxes[4 * b + 1] ?? 0) || x > (boxes[4 * b + 2] ?? 0) || z > (boxes[4 * b + 3] ?? 0)) continue;
            hits[hitCount++] = b;
          }
          if (hitCount > 0) visit(slot, x, z, hits, hitCount);
        }
      }
    }
  }
}

/**
 * The keys, `segment * CELL_KEY_STRIDE + place in its run`, of every open
 * cell with a corner within `radius` metres of point (x, z), ascending. Does
 * not bring the index up to date: the caller has called `syncCells`. For the
 * lot finder's through-lots (buildings/lots.ts).
 */
export function openCellsNear(index: CellIndex, x: number, z: number, radius: number): number[] {
  const box = Float64Array.of(x - radius, z - radius, x + radius, z + radius);
  const found = new Set<number>();
  const q = quadW;
  const r2 = radius * radius;
  const list = index.openBuckets;
  forBuckets(index, box, (bucket) => {
    for (let e = list.heads[bucket] ?? -1; e >= 0; e = list.next[e] ?? -1) {
      const key = list.keys[e] ?? 0;
      if (found.has(key)) continue;
      const seg = segOfKey(key);
      const s = index.segs[seg];
      if (!s) continue;
      cellQuad(s, key - seg * KEY_STRIDE, q);
      for (let c = 0; c < 8; c += 2) {
        const dx = (q[c] ?? 0) - x;
        const dz = (q[c + 1] ?? 0) - z;
        if (dx * dx + dz * dz <= r2) {
          found.add(key);
          break;
        }
      }
    }
  });
  return [...found].sort((p, r) => p - r);
}

/** The chunk a point is in, as `cj * CHUNKS_PER_SIDE + ci`, off-map points in the nearest edge chunk. */
export function chunkAt(x: number, z: number): number {
  const clamp = (v: number) => {
    const c = Math.floor(v / CHUNK_SIZE);
    return c < 0 ? 0 : c >= CHUNKS_PER_SIDE ? CHUNKS_PER_SIDE - 1 : c;
  };
  return clamp(z) * CHUNKS_PER_SIDE + clamp(x);
}

/**
 * Every cell whose centre is in 500 m chunk `chunk`, numbered as
 * `chunkOfNode` numbers them, open or blocked, in the order `cellsInBox`
 * gives. A cell off the map belongs to the nearest edge chunk, so each cell
 * is in exactly one chunk.
 */
export function cellsInChunk(state: SimState, chunk: number): CellInfo[] {
  const index = syncCells(state);
  return keysInChunk(index, chunk).map((key) => infoOf(index, state.cells, key));
}

/**
 * The cells of 500 m chunk `chunk`, as `cellsInChunk` finds them and in its
 * order, laid out flat for drawing: where each sits in `state.cells.zone`
 * and `state.cells.density`, its CELL_ value, and its corners as
 * `cellCorners` gives them, eight numbers a cell.
 */
export interface ChunkCellShapes {
  slots: Int32Array;
  statuses: Uint8Array;
  corners: Float64Array;
}

/** Every cell in chunk `chunk` with its corners, in one pass. See `ChunkCellShapes`. */
export function cellShapesInChunk(state: SimState, chunk: number): ChunkCellShapes {
  const index = syncCells(state);
  const keys = keysInChunk(index, chunk);
  const slots = new Int32Array(keys.length);
  const statuses = new Uint8Array(keys.length);
  const corners = new Float64Array(keys.length * 8);
  const q = quadW;
  keys.forEach((key, k) => {
    const seg = segOfKey(key);
    const s = index.segs[seg];
    const local = key - seg * KEY_STRIDE;
    slots[k] = (state.cells.offset[seg] ?? 0) + local;
    statuses[k] = s?.status?.[local] ?? UNSET;
    if (s) {
      cellQuad(s, local, q);
      corners.set(q, k * 8);
    }
  });
  return { slots, statuses, corners };
}

/** Keys of the cells whose centres are in chunk `chunk`, as `cellsInChunk` orders them. */
function keysInChunk(index: CellIndex, chunk: number): number[] {
  if (!Number.isInteger(chunk) || chunk < 0 || chunk >= CHUNKS_PER_SIDE * CHUNKS_PER_SIDE) throw new RangeError(`no chunk ${chunk}`);
  const ci = chunk % CHUNKS_PER_SIDE;
  const cj = (chunk - ci) / CHUNKS_PER_SIDE;
  // An edge chunk reaches out over the edge buckets, which hold everything off the map.
  const far = CHUNKS_PER_SIDE * CHUNK_SIZE * 4;
  const minX = ci === 0 ? -far : ci * CHUNK_SIZE;
  const minZ = cj === 0 ? -far : cj * CHUNK_SIZE;
  const maxX = ci === CHUNKS_PER_SIDE - 1 ? far : (ci + 1) * CHUNK_SIZE;
  const maxZ = cj === CHUNKS_PER_SIDE - 1 ? far : (cj + 1) * CHUNK_SIZE;
  return keysInBox(index, minX, minZ, maxX, maxZ, (x, z) => chunkAt(x, z) === chunk);
}

/** The corners of the cell `ref` names, as x0, z0, ..., x3, z3, or null if there is no such cell. */
export function cellCorners(state: SimState, ref: CellRef): number[] | null {
  const index = syncCells(state);
  const s = index.segs[ref.segment];
  if (!s?.status || !Number.isInteger(ref.place) || ref.place < 0 || ref.place >= s.places) return null;
  if ((ref.side !== 0 && ref.side !== 1) || !Number.isInteger(ref.depth) || ref.depth < 0 || ref.depth >= DEPTH) return null;
  const q = new Float64Array(8);
  cellQuad(s, (ref.place * 2 + ref.side) * DEPTH + ref.depth, q);
  return Array.from(q);
}

/**
 * The corners of the front cell of column `col` (`place * 2 + side`) of
 * segment `seg` as `index` has it, as `cellCorners` gives them, or null,
 * written into `out` when given.
 * Reads the index as it is and settles nothing, for derived data kept
 * inside a step (buildings/lot-order.ts, M3-25).
 */
export function frontCellCornersIn(index: CellIndex, seg: number, col: number, out: Float64Array = new Float64Array(8)): Float64Array | null {
  const s = index.segs[seg];
  if (!s?.status || !Number.isInteger(col) || col < 0 || col >= s.places * 2) return null;
  cellQuad(s, col * DEPTH, out);
  return out;
}

/**
 * Every cell's CELL_ value, in the order of `state.cells.zone`. For tests
 * and tools that compare whole cities.
 */
export function cellStatuses(state: SimState): Uint8Array {
  const index = syncCells(state);
  const out = new Uint8Array(state.cells.zone.length);
  for (let id = 0; id < index.segs.length; id++) {
    const status = index.segs[id]?.status;
    if (status) out.set(status, state.cells.offset[id] ?? 0);
  }
  return out;
}

// ---- Columns, for lots (M2-09) ----

/**
 * A column of cells: one place on one side of a segment, every depth from
 * the road's edge back. `dir` is the way a walk along the road is going
 * from it: 0 toward node B, where places count up, 1 toward node A.
 */
export interface Column {
  seg: number;
  side: number;
  place: number;
  dir: number;
}

/** Two points closer than this, in metres, are one point: the 1 cm shapes go by. */
const SAME_POINT_SQ = 0.0001;

/**
 * Writes the edge of a column that faces `toward` (0 toward node B, 1
 * toward node A), `depth` cells deep, as inner x, z then outer x, z: the
 * corner at the road's edge and the corner at the back of cell `depth - 1`.
 */
function columnEdge(s: SegShape, side: number, place: number, toward: number, depth: number, out: Float64Array): void {
  // A cell's corners go by its anchor: 0 and 3 at the station nearer the
  // anchor's start, 1 and 2 at the next, inner then outer. Places count
  // down the anchor on a reversed segment.
  const ahead = toward === 0 ? !s.reversed : s.reversed;
  const local = (place * 2 + side) * DEPTH;
  cellQuad(s, local, quadD);
  out[0] = quadD[ahead ? 2 : 0] ?? 0;
  out[1] = quadD[ahead ? 3 : 1] ?? 0;
  cellQuad(s, local + depth - 1, quadD);
  out[2] = quadD[ahead ? 4 : 6] ?? 0;
  out[3] = quadD[ahead ? 5 : 7] ?? 0;
}

const edgeA = new Float64Array(4);
const edgeB = new Float64Array(4);

/** Whether two edges as `columnEdge` writes them are one edge, inner to inner and outer to outer. */
function sameEdge(p: Float64Array, q: Float64Array): boolean {
  const ax = (p[0] ?? 0) - (q[0] ?? 0);
  const az = (p[1] ?? 0) - (q[1] ?? 0);
  const bx = (p[2] ?? 0) - (q[2] ?? 0);
  const bz = (p[3] ?? 0) - (q[3] ?? 0);
  const d0 = ax * ax + az * az;
  const d1 = bx * bx + bz * bz;
  return d0 <= SAME_POINT_SQ && d1 <= SAME_POINT_SQ;
}

/**
 * The column after `col` going its way along the road, or null where the
 * strip ends. Within a segment that is the next place. At a segment's end
 * it is the end column of another segment at that node whose facing edge
 * is this column's far edge, inner corner on inner corner and outer on
 * outer, to 1 cm: a road that runs straight on with the same width, such as
 * the two pieces a T-junction across the street cut a road into. Where
 * roads meet at an angle or change width, the edges part and the strip
 * ends. Where two candidates match, which only overlapping roads could
 * give, the lower segment id.
 */
export function nextColumn(index: CellIndex, col: Column): Column | null {
  const out: Column = { seg: 0, side: 0, place: 0, dir: 0 };
  return nextColumnInto(index, col, out) ? out : null;
}

/**
 * `nextColumn` written into `out`, which may be `col` itself: true when
 * there is a next column, false with `out` as it was when there is none.
 * For walks that keep no column they pass, so a step makes no garbage
 * (issue 166).
 */
export function nextColumnInto(index: CellIndex, col: Column, out: Column): boolean {
  const seg = col.seg;
  const colSide = col.side;
  const colPlace = col.place;
  const dir = col.dir;
  const s = index.segs[seg];
  if (!s?.status) return false;
  const place = colPlace + (dir === 0 ? 1 : -1);
  if (place >= 0 && place < s.places) {
    out.seg = seg;
    out.side = colSide;
    out.place = place;
    out.dir = dir;
    return true;
  }
  const node = dir === 0 ? s.b : s.a;
  columnEdge(s, colSide, colPlace, dir, DEPTH, edgeA);
  const net = index.net;
  // The best so far, the lowest segment id; NONE for none yet.
  let bestSeg = NONE;
  let bestSide = 0;
  let bestPlace = 0;
  let bestDir = 0;
  for (let other = net.nodeFirstSeg[node] ?? NONE; other !== NONE; other = nextSegmentAt(net, other, node)) {
    if (other === seg || (bestSeg !== NONE && other > bestSeg)) continue;
    const o = index.segs[other];
    if (!o?.status || o.places === 0) continue;
    // Leaving through node A means walking toward node B, and the other way.
    const fromA = o.a === node;
    const oPlace = fromA ? 0 : o.places - 1;
    const oDir = fromA ? 0 : 1;
    for (let side = 0; side < 2; side++) {
      columnEdge(o, side, oPlace, 1 - oDir, DEPTH, edgeB);
      if (!sameEdge(edgeA, edgeB)) continue;
      bestSeg = other;
      bestSide = side;
      bestPlace = oPlace;
      bestDir = oDir;
    }
  }
  if (bestSeg === NONE) return false;
  out.seg = bestSeg;
  out.side = bestSide;
  out.place = bestPlace;
  out.dir = bestDir;
  return true;
}

/**
 * Whether `col` names a column a segment has. A building row that has not
 * caught up with a change of roads may not.
 */
export function columnExists(index: CellIndex, col: Column): boolean {
  const s = index.segs[col.seg];
  return !!s?.status && (col.side === 0 || col.side === 1) && Number.isInteger(col.place) && col.place >= 0 && col.place < s.places;
}

/**
 * As `cellSlot` (cells.ts) for the cell at `side`, `place` and `depth` of
 * `segment`, from the places `index` keeps rather than measuring the
 * segment again, which allocates. `index` must be the one `syncCells` gave
 * for `cells`, so its shapes are the roads' as they are now. For the
 * grower's queries, which ask this many times a draw (issue 166).
 */
export function cellSlotIn(index: CellIndex, cells: CellState, segment: number, side: number, place: number, depth: number): number {
  if (!Number.isInteger(segment) || segment < 0 || segment >= cells.offset.length - 1) return -1;
  if (side !== 0 && side !== 1) return -1;
  if (!Number.isInteger(depth) || depth < 0 || depth >= DEPTH) return -1;
  if (!Number.isInteger(place) || place < 0 || place >= (index.segs[segment]?.places ?? 0)) return -1;
  const start = cells.offset[segment] ?? 0;
  const local = (place * 2 + side) * DEPTH + depth;
  return local < (cells.offset[segment + 1] ?? 0) - start ? start + local : -1;
}

/** The CELL_ value of the cell at `depth` in `col`, or -1 if there is none. */
export function columnStatus(index: CellIndex, col: Column, depth: number): number {
  const s = index.segs[col.seg];
  if (!s?.status) return -1;
  return s.status[(col.place * 2 + col.side) * DEPTH + depth] ?? -1;
}

/**
 * The corners of the ground `width` columns from `first` on cover, `depth`
 * cells back, as x0, z0, ..., x3, z3: the near edge of the first column at
 * the road and at the back, then the far edge of the last at the back and
 * at the road. Null if the strip ends before `width` columns. On a curve
 * the four corners are those of the cells, so the shape fans out with
 * them.
 */
export function lotCorners(index: CellIndex, first: Column, width: number, depth: number): number[] | null {
  if (!columnExists(index, first) || depth < 1 || depth > DEPTH) return null;
  const cols: Column[] = [first];
  for (let i = 1; i < width; i++) {
    const next = nextColumn(index, cols[i - 1] as Column);
    if (!next) return null;
    cols.push(next);
  }
  const last = cols[width - 1] as Column;
  const s0 = index.segs[first.seg];
  const s1 = index.segs[last.seg];
  if (!s0?.status || !s1?.status) return null;
  const near = new Float64Array(4);
  const far = new Float64Array(4);
  columnEdge(s0, first.side, first.place, 1 - first.dir, depth, near);
  columnEdge(s1, last.side, last.place, last.dir, depth, far);
  return [near[0] ?? 0, near[1] ?? 0, near[2] ?? 0, near[3] ?? 0, far[2] ?? 0, far[3] ?? 0, far[0] ?? 0, far[1] ?? 0];
}

// ---- Following buildings across a change of roads ----

/**
 * A function that names, on the roads `index` has now, the column that
 * stood on the same anchor cell as `col` did on segment shape `old`, going
 * the same way along the road, or null when no segment has that ground any
 * more. `relaid` are the segments laid out again since `old` was current:
 * the only ones whose cells can have taken that ground over. A split, a
 * join, an upgrade and a reverse all keep each cell's anchor cell
 * (`relayout`), so a building's first column follows its ground through
 * them.
 */
export function columnMover(index: CellIndex, relaid: Iterable<number>): (old: OldShape, col: Column) => Column | null {
  const byAnchor = new Map<string, number[]>();
  for (const id of relaid) {
    const s = index.segs[id];
    if (!s?.status) continue;
    const key = anchorKeyOf(s);
    const list = byAnchor.get(key);
    if (list) list.push(id);
    else byAnchor.set(key, [id]);
  }
  for (const list of byAnchor.values()) list.sort((p, q) => p - q);
  return (old, col) => {
    if (!old.status || col.place < 0 || col.place >= old.places) return null;
    const k = old.reversed ? old.from + old.places - 1 - col.place : old.from + col.place;
    const anchorSide = old.reversed ? 1 - col.side : col.side;
    // Toward the anchor's far end, or back toward its start.
    const forward = (col.dir === 0) !== old.reversed;
    for (const id of byAnchor.get(anchorKeyOf(old)) ?? []) {
      const s = index.segs[id] as SegShape;
      const local = localOfAnchorCell(s, k, anchorSide, 0);
      if (local < 0) continue;
      const rest = local / DEPTH;
      return { seg: id, side: rest & 1, place: rest >> 1, dir: forward !== s.reversed ? 0 : 1 };
    }
    return null;
  };
}

/**
 * The keys, `segment * CELL_KEY_STRIDE + place in its run`, of the open
 * cells of `index` that the surfaces of segments `segs` of `net` would
 * cover, as a change of roads that brought those segments would find them
 * (`update`): a surface piece overlapping a cell that is not a fold. For a
 * preview: `net` may hold a change `index` has not seen, and nothing in the
 * index changes. A cell on the same anchor as one of the segments is its
 * own road's, cut from it by a split, and only touches its surface.
 */
export function openCellsUnder(index: CellIndex, net: RoadNetwork, segs: readonly number[]): number[] {
  const out = new Set<number>();
  const box = new Float64Array(4);
  const quad = new Float64Array(8);
  for (const id of segs) {
    const shape = shapeOf(net, id);
    if (!shape) continue;
    for (let k = 0; k < shape.pieces; k++) {
      const piece = surfacePiece(shape, k);
      quadBoxInto(piece, box);
      const pieceBox = Float64Array.from(box);
      forOverlappingCells(
        index,
        piece,
        pieceBox,
        BIT_OPEN,
        false,
        (key) => {
          const seg = segOfKey(key);
          cellQuad(index.segs[seg] as SegShape, key - seg * KEY_STRIDE, quad);
          if (isConvexQuad(quad)) out.add(key);
        },
        (key, seg) => {
          if (out.has(key)) return true;
          const o = index.segs[seg];
          return o ? sameAnchor(o, shape) : true;
        },
      );
    }
  }
  return [...out].sort((p, q) => p - q);
}

/**
 * The surface pieces a road not yet built would lay: from (ax, az) through
 * (cx, cz) to (bx, bz), of road type `type`, at `levelA` and `levelB`.
 * Eight floats a piece, as `openCellsUnder` tests a segment's, so a planned
 * road covers the cells its segment would once built. Empty when its
 * surface covers no cells, as a tunnel's or a raised road's does not. For
 * a plan's reserved corridor (plans/reserve.ts, M5-03).
 */
export function plannedSurface(types: RoadTypes, ax: number, az: number, cx: number, cz: number, bx: number, bz: number, type: number, levelA: number, levelB: number): Float64Array {
  const row: SegmentRow = {
    a: 0,
    b: 1,
    type,
    network: NETWORK_ROAD,
    levelA,
    levelB,
    flags: SEG_ALIVE,
    cx,
    cz,
    length: 0,
    order: 0,
    anchor: { ax, az, cx, cz, bx, bz, tA: 0, tB: 1 },
    tierL: NO_TIER,
    tierR: NO_TIER,
  };
  const shape = shapeOfRow(types, row, ax, az, bx, bz);
  if (!shape.data || shape.pieces === 0) return new Float64Array(0);
  return shape.data.slice(shape.surfaceAt, shape.surfaceAt + shape.pieces * 8);
}

/** Writes the corners of cell `local` of segment `seg` as `index` lays it out into `out`, eight floats. False when the segment has no such cell. */
export function cellQuadInto(index: CellIndex, seg: number, local: number, out: Float64Array): boolean {
  const s = index.segs[seg];
  if (!s || !s.status || local < 0 || local >= s.status.length) return false;
  cellQuad(s, local, out);
  return true;
}

/** Whether a cell whose corners are `cell` lies under the surface piece `piece`, as `openCellsUnder` finds one. */
export function cellUnderPiece(piece: Float64Array, cell: Float64Array): boolean {
  return quadsOverlap(piece, cell) && isConvexQuad(cell);
}

/**
 * The keys of the open cells of `index` whose quads lie under any of the
 * surface pieces in `pieces`, eight floats each, ascending: as
 * `openCellsUnder` finds them for a road's surface, with no road of its
 * own to leave out. Changes nothing.
 */
export function openCellsUnderPieces(index: CellIndex, pieces: Float64Array): number[] {
  const out = new Set<number>();
  const box = new Float64Array(4);
  const quad = new Float64Array(8);
  for (let at = 0; at + 8 <= pieces.length; at += 8) {
    const piece = pieces.subarray(at, at + 8);
    quadBoxInto(piece, box);
    const pieceBox = Float64Array.from(box);
    forOverlappingCells(index, piece, pieceBox, BIT_OPEN, false, (key) => {
      const seg = segOfKey(key);
      cellQuad(index.segs[seg] as SegShape, key - seg * KEY_STRIDE, quad);
      if (isConvexQuad(quad)) out.add(key);
    });
  }
  return [...out].sort((p, q) => p - q);
}

/** A segment an undo would put back: its row and where its two nodes stood, as the undo record keeps them. */
export interface ReturningSegment {
  id: number;
  row: SegmentRow;
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

// Scratch for `openCellsTakenBy`, apart from the buffers `forOverlappingCells` and `covered` use. Not state.
const takenQuad = new Float64Array(8);
const takenOther = new Float64Array(8);
const takenBox = new Float64Array(4);

/**
 * The open cells that segments coming back would take from the roads there
 * now (M2 review, #147): the cells under their surfaces, as
 * `openCellsUnder` finds them, and the cells one of their own cells
 * overlaps and claims first, by the claim order the walk uses, when no
 * surface covers that cell of theirs. For an undo, to refuse taking ground
 * that buildings stand on. Cells of the segments in `skip`, which the same
 * undo removes or changes, and cells on the same anchor as a returning
 * segment are left out, and their surfaces cover nothing. It does not
 * check water and slope under the
 * returning cells, so it can name a cell such a cell would not in fact
 * take: it errs towards refusing. `index` must be settled. Changes nothing.
 */
export function openCellsTakenBy(index: CellIndex, segs: readonly ReturningSegment[], skip: ReadonlySet<number>): number[] {
  const out = new Set<number>();
  const types = roadTypesOf(index.net);
  for (const seg of segs) {
    const shape = shapeOfRow(types, seg.row, seg.ax, seg.az, seg.bx, seg.bz);
    // Compared field by field: a key string built for every cell the walk looks at cost most of the walk (M5.6-05).
    // Whether a road's cells are left out depends on the road alone, so it is worked out once a road for each
    // segment coming back, not for every cell the walk looks at in every bucket it passes (#878).
    const gen = nextLeaveGeneration(index.segs.length);
    const leaveOut = (key: number, other: number) => {
      if (leaveStamp[other] !== gen) {
        leaveStamp[other] = gen;
        const o = index.segs[other];
        leaveRoad[other] = skip.has(other) || !o || sameAnchor(o, shape) ? 1 : 0;
      }
      return leaveRoad[other] === 1 || out.has(key);
    };
    for (let k = 0; k < shape.pieces; k++) {
      const piece = surfacePiece(shape, k);
      quadBoxInto(piece, takenBox);
      forOverlappingCells(
        index,
        piece,
        takenBox,
        BIT_OPEN,
        false,
        (key) => {
          const other = segOfKey(key);
          cellQuad(index.segs[other] as SegShape, key - other * KEY_STRIDE, takenOther);
          if (isConvexQuad(takenOther)) out.add(key);
        },
        leaveOut,
      );
    }
    // A run of DEPTH cells at a time, one place on one side: the open cells of other roads near the run are
    // picked from those near the whole segment, and each cell of the run is tested against them
    // (M5.6-05: a look a cell made the walk over a widening at the cap take most of a tick).
    const count = shape.places * cellsPerPlace();
    // The open cells near the whole segment, with their corners and boxes, from one look through the buckets
    // rather than one a run: neighbouring runs share most of their buckets (#878).
    takenSegBox[0] = Infinity;
    takenSegBox[1] = Infinity;
    takenSegBox[2] = -Infinity;
    takenSegBox[3] = -Infinity;
    for (let local = 0; local < count; local++) {
      cellQuad(shape, local, takenQuad);
      if (!isConvexQuad(takenQuad)) continue;
      quadBoxInto(takenQuad, takenBox);
      growBox(takenSegBox, takenBox);
    }
    const candidates = takenSegBox[0] === Infinity ? 0 : nearOpenCellsWithShapes(index, takenSegBox, leaveOut);
    for (let first = 0; first < count && candidates > 0; first += DEPTH) {
      // A side with no sidewalk has no open cells to claim with (#901).
      if (!sideZoned(shape, first)) continue;
      takenRunBox[0] = Infinity;
      takenRunBox[1] = Infinity;
      takenRunBox[2] = -Infinity;
      takenRunBox[3] = -Infinity;
      let cells = 0;
      // A fold claims nothing.
      for (let local = first; local < first + DEPTH && local < count; local++) {
        cellQuad(shape, local, takenQuad);
        if (!isConvexQuad(takenQuad)) continue;
        quadBoxInto(takenQuad, takenBox);
        takenRun[cells] = local;
        takenRunQuads.set(takenQuad, cells * 8);
        takenRunBoxes.set(takenBox, cells * 4);
        cells++;
        growBox(takenRunBox, takenBox);
      }
      if (cells === 0) continue;
      // Nor does a cell under a road. A road the same undo removes covers nothing once it applies.
      const roads = nearSurfaces(index, seg.id, shape, takenRunBox, skip);
      let kept = 0;
      takenRunBox[0] = Infinity;
      takenRunBox[1] = Infinity;
      takenRunBox[2] = -Infinity;
      takenRunBox[3] = -Infinity;
      for (let c = 0; c < cells; c++) {
        const quad = takenRunQuads.subarray(c * 8, c * 8 + 8);
        const box = takenRunBoxes.subarray(c * 4, c * 4 + 4);
        let under = false;
        for (let r = 0; r < roads.length && !under; r += 4) {
          if ((roads[r] ?? 0) > (box[2] ?? 0) || (roads[r + 2] ?? 0) < (box[0] ?? 0) || (roads[r + 1] ?? 0) > (box[3] ?? 0) || (roads[r + 3] ?? 0) < (box[1] ?? 0)) continue;
          under = quadsOverlap(quad, roadPieces[r / 4] as Float64Array);
        }
        if (under) continue;
        if (kept !== c) {
          takenRun[kept] = takenRun[c] ?? 0;
          takenRunQuads.copyWithin(kept * 8, c * 8, c * 8 + 8);
          takenRunBoxes.copyWithin(kept * 4, c * 4, c * 4 + 4);
        }
        growBox(takenRunBox, takenRunBoxes.subarray(kept * 4, kept * 4 + 4));
        kept++;
      }
      cells = kept;
      if (cells === 0) continue;
      let near = 0;
      for (let n = 0; n < candidates; n++) {
        const at = n * 4;
        if ((nearBoxes[at] ?? 0) <= (takenRunBox[2] ?? 0) && (takenRunBox[0] ?? 0) <= (nearBoxes[at + 2] ?? 0) && (nearBoxes[at + 1] ?? 0) <= (takenRunBox[3] ?? 0) && (takenRunBox[1] ?? 0) <= (nearBoxes[at + 3] ?? 0)) nearRun[near++] = n;
      }
      for (let c = 0; c < cells && near > 0; c++) {
        const local = takenRun[c] ?? 0;
        const key = seg.id * KEY_STRIDE + local;
        const quad = takenRunQuads.subarray(c * 8, c * 8 + 8);
        const box = takenRunBoxes.subarray(c * 4, c * 4 + 4);
        for (let m = 0; m < near; m++) {
          const n = nearRun[m] ?? 0;
          const other = nearKeys[n] ?? 0;
          if (out.has(other)) continue;
          for (let i = 0; i < 4; i++) boxB[i] = nearBoxes[n * 4 + i] ?? 0;
          if (!boxesTouch(box, boxB)) continue;
          for (let i = 0; i < 8; i++) quadB[i] = nearQuads[n * 8 + i] ?? 0;
          const os = segOfKey(other);
          if (cellsOverlap(quad, quadB) && claimsBefore(shape, local, key, index.segs[os] as SegShape, other - os * KEY_STRIDE, other)) out.add(other);
        }
      }
    }
  }
  return [...out].sort((p, q) => p - q);
}

// Whether `openCellsTakenBy` leaves out a road's cells, by segment id: `leaveRoad` holds the answer when
// `leaveStamp` holds the generation of the segment coming back it was worked out for. Not state.
let leaveStamp = new Uint32Array(0);
let leaveRoad = new Uint8Array(0);
let leaveGeneration = 0;

/** A new generation for `leaveStamp`, with room for `segments` ids, so no answer from before it is read again. */
function nextLeaveGeneration(segments: number): number {
  if (leaveStamp.length < segments) {
    const size = Math.max(segments, leaveStamp.length * 2, 1024);
    leaveStamp = new Uint32Array(size);
    leaveRoad = new Uint8Array(size);
    leaveGeneration = 0;
  }
  leaveGeneration += 1;
  if (leaveGeneration > 0xfffffff0) {
    leaveStamp.fill(0);
    leaveGeneration = 1;
  }
  return leaveGeneration;
}

// The open cells `nearOpenCellsWithShapes` found last: their keys, corners (eight numbers each) and boxes
// (four each), by the same place, and the places of those near one run. Grown as needed. Not state.
let nearKeys = new Float64Array(1024);
let nearQuads = new Float64Array(1024 * 8);
let nearBoxes = new Float64Array(1024 * 4);
let nearRun = new Int32Array(1024);
const takenSegBox = new Float64Array(4);
const nearSeen = new Set<number>();

/**
 * The keys of the open cells of `index` whose boxes touch `box`, but those `skip` leaves out, each cell once though it is filed in several buckets, with its corners and box kept in
 * `nearQuads` and `nearBoxes`. Returns how many it found, the first entries of `nearKeys`.
 */
function nearOpenCellsWithShapes(index: CellIndex, box: Float64Array, skip: (key: number, seg: number) => boolean): number {
  let found = 0;
  nearSeen.clear();
  const list = index.cellBuckets;
  forBuckets(index, box, (bucket) => {
    for (let e = list.heads[bucket] ?? -1; e >= 0; e = list.next[e] ?? -1) {
      const key = list.keys[e] ?? 0;
      const seg = segOfKey(key);
      const s = index.segs[seg];
      if (!s || (s.status?.[key - seg * KEY_STRIDE] ?? UNSET) !== CELL_OPEN || skip(key, seg) || nearSeen.has(key)) continue;
      nearSeen.add(key);
      cellQuad(s, key - seg * KEY_STRIDE, quadB);
      quadBoxInto(quadB, boxB);
      if (!boxesTouch(box, boxB)) continue;
      if (found === nearKeys.length) {
        const grownKeys = new Float64Array(found * 2);
        grownKeys.set(nearKeys);
        nearKeys = grownKeys;
        const grownQuads = new Float64Array(found * 16);
        grownQuads.set(nearQuads);
        nearQuads = grownQuads;
        const grownBoxes = new Float64Array(found * 8);
        grownBoxes.set(nearBoxes);
        nearBoxes = grownBoxes;
        nearRun = new Int32Array(found * 2);
      }
      nearKeys[found] = key;
      nearQuads.set(quadB, found * 8);
      nearBoxes.set(boxB, found * 4);
      found++;
    }
  });
  return found;
}

// Scratch for one run of cells in `openCellsTakenBy`. Not state.
const takenRun = new Int32Array(DEPTH);
const takenRunQuads = new Float64Array(DEPTH * 8);
const takenRunBoxes = new Float64Array(DEPTH * 4);
const takenRunBox = new Float64Array(4);

/** Widens `box` to hold `other`. */
function growBox(box: Float64Array, other: Float64Array): void {
  box[0] = Math.min(box[0] ?? 0, other[0] ?? 0);
  box[1] = Math.min(box[1] ?? 0, other[1] ?? 0);
  box[2] = Math.max(box[2] ?? 0, other[2] ?? 0);
  box[3] = Math.max(box[3] ?? 0, other[3] ?? 0);
}

// The surface pieces `nearSurfaces` found last, one a box. Not state.
const roadPieces: Float64Array[] = [];

/**
 * The boxes of the surface pieces of other roads that touch `box`, four
 * numbers each, with the pieces themselves in `roadPieces` by the same
 * place: those `covered` would test a cell in `box` against. Not segment
 * `seg`'s own, nor a road in `skip`, nor one on `own`'s anchor.
 */
function nearSurfaces(index: CellIndex, seg: number, own: SegShape, box: Float64Array, skip?: ReadonlySet<number>): number[] {
  const found: number[] = [];
  roadPieces.length = 0;
  const minX = box[0] ?? 0;
  const minZ = box[1] ?? 0;
  const maxX = box[2] ?? 0;
  const maxZ = box[3] ?? 0;
  const seen = new Set<number>();
  const list = index.surfaceBuckets;
  forBuckets(index, box, (bucket) => {
    for (let e = list.heads[bucket] ?? -1; e >= 0; e = list.next[e] ?? -1) {
      const piece = list.keys[e] ?? 0;
      const other = Math.floor(piece / KEY_STRIDE);
      if (other === seg || skip?.has(other) || seen.has(piece)) continue;
      const s = index.segs[other];
      const data = s?.data;
      if (!s || !data) continue;
      const k = piece - other * KEY_STRIDE;
      const b = s.boxesAt + k * 4;
      if ((data[b] ?? 0) > maxX || (data[b + 2] ?? 0) < minX || (data[b + 1] ?? 0) > maxZ || (data[b + 3] ?? 0) < minZ) continue;
      if (sameAnchor(own, s)) continue;
      seen.add(piece);
      found.push(data[b] ?? 0, data[b + 1] ?? 0, data[b + 2] ?? 0, data[b + 3] ?? 0);
      roadPieces.push(surfacePiece(s, k));
    }
  });
  return found;
}

/**
 * The corners of the cells new segments `segs` of `net` would open, eight
 * numbers a cell, for the road and grid tools' previews: what a player
 * could zone once the road is built. `net` holds a change `index` has not
 * seen, as in `openCellsUnder`; nothing in the index changes. `segs` must
 * be segments with build orders newer than any the index holds, so every
 * cell already there claims first. `lost` holds the keys of the open cells
 * their surfaces cover, which claim nothing once the road is built.
 *
 * This is the walk the step does, cut short. First the old cells that lost
 * ground to a cell in `lost` are walked again, in claim order: one opens
 * when no new surface covers it and no open old cell, or one opened before
 * it, claims first and overlaps it. Then each new cell, in claim order, is
 * open when the ground allows it, no surface but its own covers it, and no
 * open old cell overlaps it, nor a new cell opened before it. The step goes
 * on from there: an old cell that opens takes ground from old cells after
 * it, which can free more. The preview stops at the first round, so it can
 * be wrong where a chain of old cells lies across each other's ground, and
 * the step's walk has the final say. The rehearsed roads carry the tiers
 * the command would give them, so the new strips claim as they will.
 */
export function newCellsOf(index: CellIndex, net: RoadNetwork, segs: readonly number[], lost: ReadonlySet<number>): Float64Array {
  // An open cell behind one the new surfaces cover is cut off from its road, and holds no ground either.
  const gone = new Set(lost);
  for (const key of lost) {
    const seg = segOfKey(key);
    const status = index.segs[seg]?.status;
    for (let k = key + 1; status && (k - seg * KEY_STRIDE) % DEPTH > 0 && status[k - seg * KEY_STRIDE] === CELL_OPEN; k++) gone.add(k);
  }
  const shapes: { id: number; s: SegShape }[] = [];
  for (const id of segs) {
    const s = shapeOf(net, id);
    if (s) shapes.push({ id, s });
  }
  const box = new Float64Array(4);
  const q = new Float64Array(8);
  const other = new Float64Array(8);
  const otherBox = new Float64Array(4);
  /** Buckets of quads, eight numbers each in `quads`, for the overlap tests. */
  const filed = () => ({ quads: [] as number[], buckets: new Map<number, number[]>() });
  const file = (into: ReturnType<typeof filed>, quad: Float64Array, quadBox: Float64Array) => {
    const at = into.quads.length / 8;
    for (let i = 0; i < 8; i++) into.quads.push(quad[i] ?? 0);
    forBuckets(index, quadBox, (bucket) => {
      const list = into.buckets.get(bucket);
      if (list) list.push(at);
      else into.buckets.set(bucket, [at]);
    });
  };
  const overlapsAny = (from: ReturnType<typeof filed>, quad: Float64Array, quadBox: Float64Array): boolean => {
    let hit = false;
    forBuckets(index, quadBox, (bucket) => {
      if (hit) return;
      for (const at of from.buckets.get(bucket) ?? []) {
        for (let i = 0; i < 8; i++) other[i] = from.quads[at * 8 + i] ?? 0;
        quadBoxInto(other, otherBox);
        if (boxesTouch(quadBox, otherBox) && cellsOverlap(quad, other)) {
          hit = true;
          return;
        }
      }
    });
    return hit;
  };
  // The new surfaces, filed by bucket as (shape, piece) pairs, so a grid's thousands of cells test only the pieces near them.
  const surfaces = new Map<number, number[]>();
  shapes.forEach(({ s }, n) => {
    const data = s.data;
    if (!data) return;
    for (let k = 0; k < s.pieces; k++) {
      forBuckets(index, data.subarray(s.boxesAt + k * 4, s.boxesAt + k * 4 + 4), (bucket) => {
        const list = surfaces.get(bucket);
        if (list) list.push(n, k);
        else surfaces.set(bucket, [n, k]);
      });
    }
  });
  /** Whether a new surface covers `quad`, a cell of shape `own`, other than its own road's (`sameAnchor`). */
  const underNew = (quad: Float64Array, quadBox: Float64Array, own: SegShape): boolean => {
    let hit = false;
    forBuckets(index, quadBox, (bucket) => {
      if (hit) return;
      const list = surfaces.get(bucket);
      if (!list) return;
      for (let e = 0; e < list.length && !hit; e += 2) {
        const n = list[e] ?? 0;
        const o = shapes[n]?.s as SegShape;
        if (sameAnchor(o, own)) continue;
        const k = list[e + 1] ?? 0;
        const b = o.boxesAt + k * 4;
        const data = o.data as Float64Array;
        if ((data[b] ?? 0) > (quadBox[2] ?? 0) || (data[b + 2] ?? 0) < (quadBox[0] ?? 0) || (data[b + 1] ?? 0) > (quadBox[3] ?? 0) || (data[b + 3] ?? 0) < (quadBox[1] ?? 0)) continue;
        if (quadsOverlap(quad, surfacePiece(o, k))) hit = true;
      }
    });
    return hit;
  };
  // Old cells that lost ground to a cell the new roads cover may have it back.
  const candidates = new Set<number>();
  for (const key of gone) {
    const seg = segOfKey(key);
    cellQuad(index.segs[seg] as SegShape, key - seg * KEY_STRIDE, q);
    quadBoxInto(q, box);
    forOverlappingCells(index, q, box, LOST_GROUND, true, (k) => candidates.add(k));
  }
  const reopened = filed();
  const reopenedKeys = new Set<number>();
  /** Whether old cell `key` would hold ground again, filing it if so. */
  const reopen = (key: number): boolean => {
    const seg = segOfKey(key);
    const shape = index.segs[seg] as SegShape;
    const local = key - seg * KEY_STRIDE;
    // Cut off unless the cell in front holds its ground.
    const frontHolds = (shape.status?.[local - 1] === CELL_OPEN && !gone.has(key - 1)) || reopenedKeys.has(key - 1);
    if (local % DEPTH > 0 && !frontHolds) return false;
    cellQuad(shape, local, q);
    quadBoxInto(q, box);
    const qBox = box;
    if (underNew(q, qBox, shape)) return false;
    let blocked = false;
    forOverlappingCells(
      index,
      q,
      qBox,
      BIT_OPEN,
      true,
      () => {
        blocked = true;
      },
      (k, ks) => blocked || gone.has(k) || !claimsBefore(index.segs[ks] as SegShape, k - ks * KEY_STRIDE, k, shape, local, key),
    );
    if (blocked || overlapsAny(reopened, q, qBox)) return false;
    file(reopened, q, qBox);
    reopenedKeys.add(key);
    return true;
  };
  for (const key of [...candidates].sort((p, r) => (claimsFirst(index, p, r) ? -1 : 1))) {
    if (!reopen(key)) continue;
    // The cells behind it that were cut off with it are not any more.
    const seg = segOfKey(key);
    const status = index.segs[seg]?.status;
    for (let k = key + 1; status && (k - seg * KEY_STRIDE) % DEPTH > 0 && status[k - seg * KEY_STRIDE] === CELL_CUT; k++) if (!reopen(k)) break;
  }
  // Every new cell, in claim order.
  const cells: { n: number; local: number }[] = [];
  shapes.forEach(({ s }, n) => {
    const count = s.places * cellsPerPlace();
    for (let local = 0; local < count; local++) cells.push({ n, local });
  });
  const keyOfCell = (c: { n: number; local: number }) => keyOf(shapes[c.n]?.id ?? 0, c.local);
  cells.sort((p, r) => {
    const ps = shapes[p.n]?.s as SegShape;
    const rs = shapes[r.n]?.s as SegShape;
    return claimsBefore(ps, p.local, keyOfCell(p), rs, r.local, keyOfCell(r)) ? -1 : 1;
  });
  const opened = filed();
  const openedCells = new Set<number>();
  for (const c of cells) {
    const { id, s } = shapes[c.n] as { id: number; s: SegShape };
    // Cut off unless the cell in front opened: it claims first, so it has been looked at.
    if (c.local % DEPTH > 0 && !openedCells.has(keyOfCell(c) - 1)) continue;
    if (!sideZoned(s, c.local)) continue;
    cellQuad(s, c.local, q);
    quadBoxInto(q, box);
    if (groundStatus(index.terrain, q, box) !== CELL_OPEN) continue;
    if (covered(index, id, s, q, box)) continue;
    const qBox = box;
    if (underNew(q, qBox, s)) continue;
    // Any old open cell claims first, unless the new roads cover it.
    let blocked = false;
    forOverlappingCells(
      index,
      q,
      qBox,
      BIT_OPEN,
      true,
      () => {
        blocked = true;
      },
      (key) => blocked || gone.has(key),
    );
    if (blocked || overlapsAny(reopened, q, qBox) || overlapsAny(opened, q, qBox)) continue;
    file(opened, q, qBox);
    openedCells.add(keyOfCell(c));
  }
  return Float64Array.from(opened.quads);
}

