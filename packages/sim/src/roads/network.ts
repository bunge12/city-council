// The road graph: nodes and segments in typed arrays indexed by id
// (CLAUDE.md rule 7). Road, rail and path share it; the network type sets
// which one a segment belongs to.
//
// Each array is a view whose length is the high-water mark of ids handed
// out. Its buffer is bigger and doubles when full, but the spare room is
// outside the view, so the state hash, a save and a clone all see the same
// bytes whatever the capacity. A removed id stays inside the view with every
// field zeroed and goes on a free list. Ids come back off that list last in,
// first out, so the order depends only on the commands applied.
//
// Each node keeps a linked list of the segments that touch it: the head is
// `nodeFirstSeg` and each segment links on through `segNextA` (at its node
// A) or `segNextB` (at its node B). -1 ends a list.
//
// While a journal is open (`startJournal`), every change is also written
// down as plain data, so undo (undo.ts) can reverse it exactly. A node or
// segment the command removed and did not hand out again is held when the
// journal closes: its row stays zeroed but its id comes off the free list,
// so nothing else can take it and undo can put it back under the same id.
// The undo record that removed it holds it, and frees it when the record is
// forgotten. An id a command frees and reuses itself, as a split does, is
// handed out exactly as without a journal.
//
// Only exact arithmetic here (rule 6): two machines must agree on lengths.

import { checkRoadTypeTable, createRoadTypeTable, roadTypeOf, type RoadTypeTable } from "./types";
import { CURVE_STEPS, curvePolyline } from "./curve";
import { DerivedCache } from "../derived-cache";

/**
 * A segment's vertical level at each end (issue 22, PRD "Levels and grade
 * separation"). Ground, tunnel and the two elevated levels sit a fixed
 * height above or below the ground under them, from `levels` in
 * `roads.json`. A bridge is its own level: its deck height comes from the
 * water under it (bridge.ts), and it is a bridge at both ends. The values
 * are what saves hold, so never renumber them.
 */
export const LEVEL_GROUND = 0;
export const LEVEL_BRIDGE = 1;
export const LEVEL_TUNNEL = 2;
export const LEVEL_ELEVATED_1 = 3;
export const LEVEL_ELEVATED_2 = 4;
/**
 * A bridge and a tunnel on an even grade, built by the road tool's Auto
 * level (#967). Like a bridge over water, each runs between two nodes on the
 * ground and is the same level at both ends, but its surface is the straight
 * line between its two nodes' heights by distance along it: over a valley
 * that is a bridge on piers, through a hill a tunnel.
 */
export const LEVEL_VIADUCT = 5;
export const LEVEL_BORE = 6;
export const LEVEL_COUNT = 7;

/**
 * Whether `level` is a span: a bridge over water, or a bridge or tunnel on an
 * even grade. A span runs between two nodes on the ground, is that level at
 * both ends, and is never split, so nothing joins it between its ends.
 */
export function isSpanLevel(level: number): boolean {
  return level === LEVEL_BRIDGE || level === LEVEL_VIADUCT || level === LEVEL_BORE;
}

/** Whether a segment with these end levels is a span at one end only, which is never allowed. */
export function halfSpan(levelA: number, levelB: number): boolean {
  return (isSpanLevel(levelA) || isSpanLevel(levelB)) && levelA !== levelB;
}

/** Whether `level` is one of the level values. */
export function isLevel(level: number): boolean {
  return Number.isInteger(level) && level >= 0 && level < LEVEL_COUNT;
}

/** Whether segment `seg` has the same level `level` at both ends. */
export function segmentAtLevel(net: RoadNetwork, seg: number, level: number): boolean {
  return net.segLevelA[seg] === level && net.segLevelB[seg] === level;
}

/** Which network a segment belongs to. M1 builds only road. */
export const NETWORK_ROAD = 0;
export const NETWORK_RAIL = 1;
export const NETWORK_PATH = 2;
const NETWORK_COUNT = 3;

/** Node flags. */
export const NODE_ALIVE = 1;
/** The player cannot remove this node, as at an outside connection. */
export const NODE_FIXED = 2;
/** The player put traffic lights on this junction, whatever the road types say (M5.7-20, roads/junctions.ts). */
export const NODE_SIGNALS = 4;
/** The player gave this junction yield signs. Never together with NODE_SIGNALS. */
export const NODE_YIELDS = 8;
/**
 * The player gave this junction a main road, whose traffic does not stop
 * while the other roads yield (M6-25). Never together with the two above.
 * NODE_MAIN_WAYS holds which two roads it runs along.
 */
export const NODE_MAIN_ROAD = 32;
/**
 * The directions the main road leaves the junction in, two whole numbers of
 * NODE_WAY_BITS bits each (roads/main-road.ts), the lower number in the
 * lower bits: 0 without NODE_MAIN_ROAD, and never the same twice with it.
 * Directions and not segment ids, which change when a road is split.
 */
export const NODE_WAY_BITS = 10;
export const NODE_WAY_SHIFT = 8;
export const NODE_MAIN_WAYS = ((1 << (2 * NODE_WAY_BITS)) - 1) << NODE_WAY_SHIFT;
/** The bits that hold the player's choice at a junction: none of them set where they made none. */
export const NODE_CHOICE = NODE_SIGNALS | NODE_YIELDS | NODE_MAIN_ROAD | NODE_MAIN_WAYS;
/**
 * The player's choice here has changed at some time, undone since or not. A
 * job in flight may have priced the junction as the other type, so its
 * landing works these junctions out again (traffic/assign.ts). It stays
 * until the node goes.
 */
export const NODE_SWITCHED = 16;

/** Whether `choice` is a choice `setNodeChoice` takes: none, lights, yield signs, or a main road with its two directions. */
export function isNodeChoice(choice: unknown): choice is number {
  if (choice === 0 || choice === NODE_SIGNALS || choice === NODE_YIELDS) return true;
  if (typeof choice !== "number" || !Number.isInteger(choice) || choice < 0 || choice > NODE_CHOICE) return false;
  if ((choice & ~(NODE_MAIN_ROAD | NODE_MAIN_WAYS)) !== 0 || (choice & NODE_MAIN_ROAD) === 0) return false;
  const most = (1 << NODE_WAY_BITS) - 1;
  return ((choice >> NODE_WAY_SHIFT) & most) < ((choice >> (NODE_WAY_SHIFT + NODE_WAY_BITS)) & most);
}

/** Segment flags. */
export const SEG_ALIVE = 1;
/** The player cannot remove or change this segment, as at an outside connection. */
export const SEG_FIXED = 2;

/** Marks the end of a list. */
export const NONE = -1;

/** A strip that fronted no block when its road was built (`segTierL`). It claims after every tier. */
export const NO_TIER = 0x7fffffff;

/** Capacity of an array's first buffer. */
const INITIAL_CAPACITY = 16;

/** The road graph. Plain fields and typed arrays only. */
export interface RoadNetwork {
  /** Metres east. */
  nodeX: Float64Array;
  /** Metres south, the terrain's z. */
  nodeZ: Float64Array;
  /** Height in metres. */
  nodeHeight: Float64Array;
  /** NODE_ALIVE, NODE_FIXED, and the player's choice at a junction, NODE_SIGNALS, NODE_YIELDS or NODE_MAIN_ROAD with its NODE_MAIN_WAYS, with NODE_SWITCHED. */
  nodeFlags: Int32Array;
  /** First segment touching the node, or NONE. */
  nodeFirstSeg: Int32Array;
  /** Removed node ids, the next one to reuse last. */
  nodeFree: Int32Array;

  segA: Int32Array;
  segB: Int32Array;
  /** Next segment in node A's list, or NONE. */
  segNextA: Int32Array;
  /** Next segment in node B's list, or NONE. */
  segNextB: Int32Array;
  /** The road type's number (roads/types.ts): a built-in type, or a custom one in `types`. Rail and path get their own tables later. */
  segType: Uint8Array;
  /** NETWORK_ROAD, NETWORK_RAIL or NETWORK_PATH. */
  segNetwork: Uint8Array;
  /**
   * The level at node A and at node B: LEVEL_GROUND and the rest. They
   * differ only on a ramp, which M5 builds; every M1 segment has one level.
   */
  segLevelA: Uint8Array;
  segLevelB: Uint8Array;
  /** SEG_ALIVE, SEG_FIXED. */
  segFlags: Uint8Array;
  /**
   * The quadratic curve's control point. A straight segment has it exactly
   * at the midpoint of its nodes.
   */
  segCX: Float64Array;
  segCZ: Float64Array;
  /** Length in plan, metres. */
  segLength: Float64Array;
  /**
   * Build order: a lower number is an older segment (M2-01). Each new
   * segment takes `segOrderNext`. The pieces of a split keep their
   * parent's number, and an upgrade or a reverse leaves it alone, so the
   * number says when the road was first built there. Two segments share a
   * number only as pieces of one split road. Where two roads compete for
   * the same ground, the older keeps its cells (PRD, "M2 Zoning and
   * buildings").
   */
  segOrder: Float64Array;
  /**
   * The cell anchor (M2-03): the road a segment's zoning cells are measured
   * along. A new segment is its own anchor; the pieces of a split keep their
   * parent's, so cutting a road leaves its cells exactly where they were.
   * The anchor is a quadratic curve from (AX, AZ) through (CX, CZ) to
   * (BX, BZ), and `segAnchorTA` and `segAnchorTB` are the curve parameters
   * at this segment's node A and node B. A reverse swaps the two.
   */
  segAnchorAX: Float64Array;
  segAnchorAZ: Float64Array;
  segAnchorCX: Float64Array;
  segAnchorCZ: Float64Array;
  segAnchorBX: Float64Array;
  segAnchorBZ: Float64Array;
  segAnchorTA: Float64Array;
  segAnchorTB: Float64Array;
  /**
   * The tier of the strip of zoning cells on the segment's left and right,
   * from the side of the block it fronted when its road was built (#341,
   * zoning/frontage.ts), or `NO_TIER` where it fronted none. Between
   * segments of one build order the lower tier claims ground first. Set
   * once, by the command that builds the road, and kept by the pieces of a
   * split, so a later road never moves ground between older strips.
   */
  segTierL: Int32Array;
  segTierR: Int32Array;
  /** Removed segment ids, the next one to reuse last. */
  segFree: Int32Array;
  /** The build order number the next new segment takes. Above every live segment's. */
  segOrderNext: number;
  /**
   * The custom road types the city's players made (M5.6-06, roads/types.ts).
   * Replaced, never changed in place, by `CreateRoadType` and
   * `DeleteRoadType`. Not journaled: undo never touches it.
   */
  types: RoadTypeTable;
}

export type AnyTypedArray = Float64Array | Int32Array | Uint8Array;

/**
 * Derived data that follows a network: the spatial index, later the routing
 * graph. Told after a node or segment is added and before one is removed,
 * while its fields still hold their values. A segment changed in place
 * (`restyleSegment`) is reported as removed before the change and added
 * after it.
 */
export interface NetworkObserver {
  nodeAdded(id: number): void;
  nodeRemoving(id: number): void;
  segmentAdded(id: number): void;
  segmentRemoving(id: number): void;
  /** After the player's choice at a junction changed (`setNodeChoice`). Its roads are as they were. */
  nodeSwitched?(id: number): void;
}

// Observers by network object. Not state: a network loaded, cloned or
// replayed is a new object with none, and its derived data is rebuilt from
// the arrays. A DerivedCache, so a network nobody holds takes its observers with it once another is read.
const observers = new DerivedCache<RoadNetwork, NetworkObserver[]>();

/** Tells `observer` about every later change to `net` made through this module. */
export function observeNetwork(net: RoadNetwork, observer: NetworkObserver): void {
  const list = observers.get(net);
  if (list) list.push(observer);
  else observers.set(net, [observer]);
}

/** A network with no nodes or segments. */
export function createRoadNetwork(): RoadNetwork {
  return {
    nodeX: new Float64Array(0),
    nodeZ: new Float64Array(0),
    nodeHeight: new Float64Array(0),
    nodeFlags: new Int32Array(0),
    nodeFirstSeg: new Int32Array(0),
    nodeFree: new Int32Array(0),
    segA: new Int32Array(0),
    segB: new Int32Array(0),
    segNextA: new Int32Array(0),
    segNextB: new Int32Array(0),
    segType: new Uint8Array(0),
    segNetwork: new Uint8Array(0),
    segLevelA: new Uint8Array(0),
    segLevelB: new Uint8Array(0),
    segFlags: new Uint8Array(0),
    segCX: new Float64Array(0),
    segCZ: new Float64Array(0),
    segLength: new Float64Array(0),
    segOrder: new Float64Array(0),
    segAnchorAX: new Float64Array(0),
    segAnchorAZ: new Float64Array(0),
    segAnchorCX: new Float64Array(0),
    segAnchorCZ: new Float64Array(0),
    segAnchorBX: new Float64Array(0),
    segAnchorBZ: new Float64Array(0),
    segAnchorTA: new Float64Array(0),
    segAnchorTB: new Float64Array(0),
    segTierL: new Int32Array(0),
    segTierR: new Int32Array(0),
    segFree: new Int32Array(0),
    segOrderNext: 0,
    types: createRoadTypeTable(),
  };
}

/** Elements the buffer behind `array` can hold from the view's start. */
export function capacityOf(array: AnyTypedArray): number {
  return (array.buffer.byteLength - array.byteOffset) / array.BYTES_PER_ELEMENT;
}

/**
 * A view of `array`'s data with `length` elements. Reuses the buffer when it
 * has room and otherwise copies into one of double the capacity. Elements
 * past the old length are whatever the buffer holds; callers write them.
 */
export function resized<T extends AnyTypedArray>(array: T, length: number): T {
  const Type = array.constructor as new (bufferOrLength: ArrayBufferLike | number, offset?: number, length?: number) => T;
  const capacity = capacityOf(array);
  if (length <= capacity) return new Type(array.buffer, array.byteOffset, length);
  let next = Math.max(INITIAL_CAPACITY, capacity);
  while (next < length) next *= 2;
  const grown = new Type(next);
  grown.set(array);
  return new Type(grown.buffer, 0, length);
}

/**
 * Gives every node and segment array room for its next id, as the first
 * id past the end would: a copy into a buffer of double the capacity. A
 * city loaded from a snapshot has arrays of exactly their length, so the
 * first road built after the load copied every one of them inside that
 * step (issue #364). A host calls this at load (`prepareDerived`), so the
 * copy lands there. Values and lengths are unchanged, so state reads,
 * saves and hashes the same.
 */
export function reserveRoadRoom(net: RoadNetwork): void {
  const arrays = net as unknown as Record<string, AnyTypedArray>;
  for (const key of [...NODE_ARRAYS, ...SEG_ARRAYS]) {
    const array = arrays[key] as AnyTypedArray;
    if (capacityOf(array) > array.length) continue;
    arrays[key] = resized(resized(array, array.length + 1), array.length);
  }
}

/** Number of node ids handed out, removed ones included. */
export function nodeIdLimit(net: RoadNetwork): number {
  return net.nodeFlags.length;
}

/** Number of segment ids handed out, removed ones included. */
export function segmentIdLimit(net: RoadNetwork): number {
  return net.segFlags.length;
}

export function isNode(net: RoadNetwork, id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < net.nodeFlags.length && ((net.nodeFlags[id] ?? 0) & NODE_ALIVE) !== 0;
}

export function isSegment(net: RoadNetwork, id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < net.segFlags.length && ((net.segFlags[id] ?? 0) & SEG_ALIVE) !== 0;
}

function countAlive(flags: Uint8Array | Int32Array, alive: number): number {
  let n = 0;
  for (const f of flags) if ((f & alive) !== 0) n++;
  return n;
}

/** Live nodes. Counts the flags, since held ids are on no free list. */
export function nodeCount(net: RoadNetwork): number {
  return countAlive(net.nodeFlags, NODE_ALIVE);
}

/** Live segments. Counts the flags, since held ids are on no free list. */
export function segmentCount(net: RoadNetwork): number {
  return countAlive(net.segFlags, SEG_ALIVE);
}

/** The per-node arrays, every one indexed by node id. */
export const NODE_ARRAYS = ["nodeX", "nodeZ", "nodeHeight", "nodeFlags", "nodeFirstSeg"] as const;
/** The per-segment arrays, every one indexed by segment id. */
export const SEG_ARRAYS = [
  "segA",
  "segB",
  "segNextA",
  "segNextB",
  "segType",
  "segNetwork",
  "segLevelA",
  "segLevelB",
  "segFlags",
  "segCX",
  "segCZ",
  "segLength",
  "segOrder",
  "segAnchorAX",
  "segAnchorAZ",
  "segAnchorCX",
  "segAnchorCZ",
  "segAnchorBX",
  "segAnchorBZ",
  "segAnchorTA",
  "segAnchorTB",
  "segTierL",
  "segTierR",
] as const;

/** Every field of one segment, as plain data. */
export interface SegmentRow {
  a: number;
  b: number;
  type: number;
  network: number;
  levelA: number;
  levelB: number;
  flags: number;
  cx: number;
  cz: number;
  length: number;
  /** Build order, `segOrder`. */
  order: number;
  /** The cell anchor, `segAnchorAX` to `segAnchorTB`. */
  anchor: SegmentAnchor;
  /** `segTierL` and `segTierR`. */
  tierL: number;
  tierR: number;
}

/** The road a segment's cells are measured along, and where on it the segment's ends are. */
export interface SegmentAnchor {
  ax: number;
  az: number;
  cx: number;
  cz: number;
  bx: number;
  bz: number;
  /** Curve parameter at the segment's node A. */
  tA: number;
  /** Curve parameter at the segment's node B. */
  tB: number;
}

/** Segment `id`'s cell anchor. */
export function readAnchor(net: RoadNetwork, id: number): SegmentAnchor {
  return {
    ax: net.segAnchorAX[id] ?? 0,
    az: net.segAnchorAZ[id] ?? 0,
    cx: net.segAnchorCX[id] ?? 0,
    cz: net.segAnchorCZ[id] ?? 0,
    bx: net.segAnchorBX[id] ?? 0,
    bz: net.segAnchorBZ[id] ?? 0,
    tA: net.segAnchorTA[id] ?? 0,
    tB: net.segAnchorTB[id] ?? 0,
  };
}

function writeAnchor(net: RoadNetwork, id: number, a: SegmentAnchor): void {
  net.segAnchorAX[id] = a.ax;
  net.segAnchorAZ[id] = a.az;
  net.segAnchorCX[id] = a.cx;
  net.segAnchorCZ[id] = a.cz;
  net.segAnchorBX[id] = a.bx;
  net.segAnchorBZ[id] = a.bz;
  net.segAnchorTA[id] = a.tA;
  net.segAnchorTB[id] = a.tB;
}

function sameAnchor(p: SegmentAnchor, q: SegmentAnchor): boolean {
  return (
    Object.is(p.ax, q.ax) &&
    Object.is(p.az, q.az) &&
    Object.is(p.cx, q.cx) &&
    Object.is(p.cz, q.cz) &&
    Object.is(p.bx, q.bx) &&
    Object.is(p.bz, q.bz) &&
    Object.is(p.tA, q.tA) &&
    Object.is(p.tB, q.tB)
  );
}

/**
 * One change a journal wrote down. `grown` is true when the id came from
 * growing the arrays rather than off the free list. `fresh` is true when a
 * new segment took its build order from `segOrderNext` rather than from the
 * segment it was split from. `atA` and `atB` are
 * where a removed segment stood in its nodes' lists, counted from the head.
 *
 * Ids are reused, so an id written here may later name something else. A
 * removed segment therefore carries where its end nodes stood (`ax` to
 * `bz`), and a restyle the ends the segment had before it (`a`, `b`). Undo
 * refuses when they no longer match (M1 review, issue 80). A switched
 * junction carries where it stands (`x`, `z`) for the same reason.
 */
export type NetworkOp =
  | { op: "addNode"; id: number; grown: boolean }
  | { op: "removeNode"; id: number; x: number; z: number; height: number; flags: number }
  | { op: "addSeg"; id: number; grown: boolean; fresh: boolean; row: SegmentRow }
  | { op: "removeSeg"; id: number; row: SegmentRow; atA: number; atB: number; ax: number; az: number; bx: number; bz: number }
  | { op: "restyle"; id: number; from: number; to: number; reverse: boolean; a: number; b: number }
  | { op: "switch"; id: number; from: number; to: number; x: number; z: number };

// Open journals by network object. Only open while one command applies, so
// never part of state.
const journals = new DerivedCache<RoadNetwork, NetworkOp[]>();

/** Starts writing down every change to `net`, and holding removed ids. */
export function startJournal(net: RoadNetwork): void {
  journals.set(net, []);
}

/**
 * Stops the journal `startJournal` opened and returns what it wrote, oldest
 * first. Ids the command removed and left removed come off the free list,
 * held for undo (see `heldByOps`).
 */
export function endJournal(net: RoadNetwork): NetworkOp[] {
  const ops = journals.get(net) ?? [];
  journals.delete(net);
  const held = heldByOps(ops);
  claimAll(net, "nodeFree", held.nodes);
  claimAll(net, "segFree", held.segs);
  return ops;
}

/**
 * The ids a journal's command removed and did not hand out again, in the
 * order they were removed. They are held for its undo record.
 */
export function heldByOps(ops: readonly NetworkOp[]): HeldIds {
  const nodes = new Map<number, boolean>();
  const segs = new Map<number, boolean>();
  for (const op of ops) {
    if (op.op === "addNode" || op.op === "removeNode") {
      nodes.delete(op.id);
      nodes.set(op.id, op.op === "removeNode");
    } else if (op.op === "addSeg" || op.op === "removeSeg") {
      segs.delete(op.id);
      segs.set(op.id, op.op === "removeSeg");
    }
  }
  const removed = (m: Map<number, boolean>) => [...m].filter(([, gone]) => gone).map(([id]) => id);
  return { nodes: removed(nodes), segs: removed(segs) };
}

/** Whether a journal is open on `net`. */
export function journalOpen(net: RoadNetwork): boolean {
  return journals.has(net);
}

/**
 * Where the journal open on `net` has got to: how many changes it holds.
 * For a rehearsal that builds several things under one journal and needs
 * to know which changes each made (plans/preview.ts). 0 with none open.
 */
export function journalMark(net: RoadNetwork): number {
  return journals.get(net)?.length ?? 0;
}

/** The changes the journal open on `net` wrote since `journalMark` gave `mark`, oldest first. Empty with none open. */
export function journalSince(net: RoadNetwork, mark: number): readonly NetworkOp[] {
  return journals.get(net)?.slice(mark) ?? [];
}

/**
 * Takes back every change the journal open on `net` wrote since `mark`,
 * newest first, and drops them from it, so the network and the journal
 * are as they were at the mark. For a rehearsal that leaves one thing out
 * and goes on with the next.
 */
export function rewindJournal(net: RoadNetwork, mark: number): void {
  const ops = journals.get(net);
  if (!ops || ops.length <= mark) return;
  const undone = ops.splice(mark);
  // Closed while the changes are taken back: a restyle's reverse is a restyle, which would write itself down.
  journals.delete(net);
  try {
    reverseOps(net, undone);
  } finally {
    journals.set(net, ops);
  }
}

function journal(net: RoadNetwork, op: NetworkOp): void {
  journals.get(net)?.push(op);
}

/** Every field of segment `id`. */
export function readSegment(net: RoadNetwork, id: number): SegmentRow {
  return {
    a: net.segA[id] ?? NONE,
    b: net.segB[id] ?? NONE,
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
  };
}

/** Whether two rows hold the same values. */
export function sameRow(p: SegmentRow, q: SegmentRow): boolean {
  return (
    p.a === q.a &&
    p.b === q.b &&
    p.type === q.type &&
    p.network === q.network &&
    p.levelA === q.levelA &&
    p.levelB === q.levelB &&
    p.flags === q.flags &&
    Object.is(p.cx, q.cx) &&
    Object.is(p.cz, q.cz) &&
    Object.is(p.length, q.length) &&
    p.order === q.order &&
    sameAnchor(p.anchor, q.anchor) &&
    p.tierL === q.tierL &&
    p.tierR === q.tierR
  );
}

/** Takes an id off the free list, or grows every array by one. */
function allocate(net: RoadNetwork, freeKey: "nodeFree" | "segFree", keys: readonly (keyof RoadNetwork)[]): { id: number; grown: boolean } {
  const free = net[freeKey];
  if (free.length > 0) {
    const id = free[free.length - 1] ?? 0;
    net[freeKey] = resized(free, free.length - 1);
    return { id, grown: false };
  }
  const id = (net[keys[0] as keyof RoadNetwork] as AnyTypedArray).length;
  for (const key of keys) {
    (net as unknown as Record<string, AnyTypedArray>)[key] = resized(net[key] as AnyTypedArray, id + 1);
  }
  return { id, grown: true };
}

function pushFree(net: RoadNetwork, freeKey: "nodeFree" | "segFree", id: number): void {
  const free = resized(net[freeKey], net[freeKey].length + 1);
  free[free.length - 1] = id;
  net[freeKey] = free;
}

function release(net: RoadNetwork, freeKey: "nodeFree" | "segFree", keys: readonly (keyof RoadNetwork)[], id: number): void {
  for (const key of keys) (net[key] as AnyTypedArray)[id] = 0;
  pushFree(net, freeKey, id);
}

/**
 * The exact reverse of `allocate`, for undo. The row must be zeroed. An id
 * that came from growing the arrays shrinks them again while it is still the
 * last; otherwise it goes back on the free list.
 */
function unallocate(net: RoadNetwork, freeKey: "nodeFree" | "segFree", keys: readonly (keyof RoadNetwork)[], id: number, grown: boolean): void {
  const length = (net[keys[0] as keyof RoadNetwork] as AnyTypedArray).length;
  if (grown && id === length - 1) {
    for (const key of keys) {
      (net as unknown as Record<string, AnyTypedArray>)[key] = resized(net[key] as AnyTypedArray, id);
    }
  } else {
    pushFree(net, freeKey, id);
  }
}

/** Takes `id` off the free list if it is there. A held id is on no list. */
function claim(net: RoadNetwork, freeKey: "nodeFree" | "segFree", id: number): void {
  const free = net[freeKey];
  const at = free.lastIndexOf(id);
  if (at < 0) return;
  const next = new Int32Array(free.length - 1);
  next.set(free.subarray(0, at));
  next.set(free.subarray(at + 1), at);
  net[freeKey] = next;
}

/**
 * Takes every id in `ids` off the free list in one pass, keeping the order
 * of the rest. An id is on the list at most once. One pass, because a
 * command can remove thousands of segments and `claim` copies the list for
 * each.
 */
function claimAll(net: RoadNetwork, freeKey: "nodeFree" | "segFree", ids: readonly number[]): void {
  if (ids.length === 0) return;
  const gone = new Set(ids);
  const free = net[freeKey];
  const next = new Int32Array(free.length);
  let n = 0;
  for (let i = 0; i < free.length; i++) {
    const id = free[i] as number;
    if (!gone.has(id)) next[n++] = id;
  }
  net[freeKey] = next.slice(0, n);
}

/** Puts held ids on the free list, nodes then segments, each in the order given. */
export function releaseHeld(net: RoadNetwork, nodes: readonly number[], segs: readonly number[]): void {
  for (const id of nodes) pushFree(net, "nodeFree", id);
  for (const id of segs) pushFree(net, "segFree", id);
}

function checkFinite(name: string, value: number): void {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be a finite number, got ${value}`);
}

/** Adds a node and returns its id. */
export function addNode(net: RoadNetwork, x: number, z: number, height: number, fixed = false): number {
  checkFinite("x", x);
  checkFinite("z", z);
  checkFinite("height", height);
  const { id, grown } = allocate(net, "nodeFree", NODE_ARRAYS);
  net.nodeX[id] = x;
  net.nodeZ[id] = z;
  net.nodeHeight[id] = height;
  net.nodeFlags[id] = NODE_ALIVE | (fixed ? NODE_FIXED : 0);
  net.nodeFirstSeg[id] = NONE;
  journal(net, { op: "addNode", id, grown });
  for (const observer of observers.get(net) ?? []) observer.nodeAdded(id);
  return id;
}

/**
 * Removes a node. It must have no segments and must not be fixed: remove
 * its segments first, and fixed nodes never go.
 */
export function removeNode(net: RoadNetwork, id: number): void {
  if (!isNode(net, id)) throw new RangeError(`node ${id} does not exist`);
  if (((net.nodeFlags[id] ?? 0) & NODE_FIXED) !== 0) throw new RangeError(`node ${id} is fixed`);
  if (net.nodeFirstSeg[id] !== NONE) throw new RangeError(`node ${id} still has segments`);
  journal(net, {
    op: "removeNode",
    id,
    x: net.nodeX[id] ?? 0,
    z: net.nodeZ[id] ?? 0,
    height: net.nodeHeight[id] ?? 0,
    flags: net.nodeFlags[id] ?? 0,
  });
  for (const observer of observers.get(net) ?? []) observer.nodeRemoving(id);
  release(net, "nodeFree", NODE_ARRAYS, id);
}

/**
 * Sets the player's choice at node `id`: NODE_SIGNALS, NODE_YIELDS,
 * NODE_MAIN_ROAD with its two directions (`packMainRoad`, M6-25), or 0 for
 * none (M5.7-20). What the junction makes of it is `junctionTypeOf`'s rule.
 */
export function setNodeChoice(net: RoadNetwork, id: number, choice: number): void {
  if (!isNode(net, id)) throw new RangeError(`node ${id} does not exist`);
  if (!isNodeChoice(choice)) throw new RangeError(`bad junction choice ${choice}`);
  const flags = net.nodeFlags[id] ?? 0;
  journal(net, { op: "switch", id, from: flags & NODE_CHOICE, to: choice, x: net.nodeX[id] ?? 0, z: net.nodeZ[id] ?? 0 });
  net.nodeFlags[id] = (flags & ~NODE_CHOICE) | choice | NODE_SWITCHED;
  for (const observer of observers.get(net) ?? []) observer.nodeSwitched?.(id);
}

/** What a new segment is, besides its two nodes. */
export interface SegmentSpec {
  /** The road type's number (roads/types.ts). */
  type: number;
  network?: number;
  /** The level at both ends, or at node A when `levelB` is given. Ground if left out. */
  level?: number;
  /** The level at node B, for a ramp. Defaults to `level`. */
  levelB?: number;
  /** Control point. Leave out both for a straight segment. */
  cx?: number;
  cz?: number;
  /** Sets SEG_FIXED. */
  fixed?: boolean;
  /**
   * Build order to keep, for a piece of a split segment: its parent's
   * number. Left out, the segment is new and takes `segOrderNext`.
   */
  order?: number;
  /**
   * Cell anchor to keep, for a piece of a split segment: its parent's road,
   * with the parameters of the piece's ends on it. Left out, the segment is
   * its own anchor, from parameter 0 at node A to 1 at node B.
   */
  anchor?: SegmentAnchor;
  /** Strip tiers to keep, for a piece of a split segment: its parent's. Left out, `NO_TIER`. */
  tierL?: number;
  tierR?: number;
}

/**
 * Plan length of the quadratic curve from (ax, az) through control point
 * (cx, cz) to (bx, bz). A control point exactly at the midpoint is a
 * straight line. A curve is measured as the polyline `curvePolyline` lays,
 * with only exact operations, so every engine gets the same number.
 */
export function curveLength(ax: number, az: number, cx: number, cz: number, bx: number, bz: number): number {
  if (cx === (ax + bx) / 2 && cz === (az + bz) / 2) {
    const dx = bx - ax;
    const dz = bz - az;
    return Math.sqrt(dx * dx + dz * dz);
  }
  return curvePolyline(ax, az, cx, cz, bx, bz)[CURVE_STEPS] ?? 0;
}

/** Adds a segment from node `a` to node `b` and returns its id. */
export function addSegment(net: RoadNetwork, a: number, b: number, spec: SegmentSpec): number {
  if (!isNode(net, a)) throw new RangeError(`node ${a} does not exist`);
  if (!isNode(net, b)) throw new RangeError(`node ${b} does not exist`);
  if (a === b) throw new RangeError(`a segment cannot start and end at node ${a}`);
  const network = spec.network ?? NETWORK_ROAD;
  const level = spec.level ?? LEVEL_GROUND;
  const levelB = spec.levelB ?? level;
  if (!Number.isInteger(spec.type) || spec.type < 0 || spec.type > 255) throw new RangeError(`bad segment type ${spec.type}`);
  if (!Number.isInteger(network) || network < 0 || network >= NETWORK_COUNT) throw new RangeError(`bad network ${network}`);
  if (!isLevel(level)) throw new RangeError(`bad level ${level}`);
  if (!isLevel(levelB)) throw new RangeError(`bad level ${levelB}`);
  if (halfSpan(level, levelB)) throw new RangeError("a bridge or a tunnel on an even grade is the same level at both ends");
  if (network === NETWORK_ROAD && roadTypeOf(net, spec.type) === undefined) throw new RangeError(`no road type ${spec.type}`);
  if ((spec.cx === undefined) !== (spec.cz === undefined)) throw new RangeError("give both cx and cz, or neither");
  const ax = net.nodeX[a] ?? 0;
  const az = net.nodeZ[a] ?? 0;
  const bx = net.nodeX[b] ?? 0;
  const bz = net.nodeZ[b] ?? 0;
  const cx = spec.cx ?? (ax + bx) / 2;
  const cz = spec.cz ?? (az + bz) / 2;
  checkFinite("cx", cx);
  checkFinite("cz", cz);
  const fresh = spec.order === undefined;
  const order = spec.order ?? net.segOrderNext;
  if (!fresh && !(Number.isSafeInteger(order) && order >= 0 && order < net.segOrderNext)) {
    throw new RangeError(`segment order ${order} was never handed out`);
  }

  const { id, grown } = allocate(net, "segFree", SEG_ARRAYS);
  net.segA[id] = a;
  net.segB[id] = b;
  net.segType[id] = spec.type;
  net.segNetwork[id] = network;
  net.segLevelA[id] = level;
  net.segLevelB[id] = levelB;
  net.segFlags[id] = SEG_ALIVE | (spec.fixed ? SEG_FIXED : 0);
  net.segCX[id] = cx;
  net.segCZ[id] = cz;
  net.segLength[id] = curveLength(ax, az, cx, cz, bx, bz);
  net.segOrder[id] = order;
  writeAnchor(net, id, spec.anchor ?? { ax, az, cx, cz, bx, bz, tA: 0, tB: 1 });
  net.segTierL[id] = spec.tierL ?? NO_TIER;
  net.segTierR[id] = spec.tierR ?? NO_TIER;
  if (fresh) net.segOrderNext = order + 1;
  // Newest first in each node's list.
  net.segNextA[id] = net.nodeFirstSeg[a] ?? NONE;
  net.nodeFirstSeg[a] = id;
  net.segNextB[id] = net.nodeFirstSeg[b] ?? NONE;
  net.nodeFirstSeg[b] = id;
  if (journals.has(net)) journal(net, { op: "addSeg", id, grown, fresh, row: readSegment(net, id) });
  for (const observer of observers.get(net) ?? []) observer.segmentAdded(id);
  return id;
}

/**
 * Gives segment `id`, which the command now applying added, the tiers of
 * its strips (#341). Its `addSeg` entry in the open journal takes them too,
 * so an undo finds the row the command left. Observers are not told: the
 * tiers move nothing they keep, and the cell index and the delta recorder
 * read the row only after the command, having heard of the segment when it
 * was added.
 */
export function setSegmentTiers(net: RoadNetwork, id: number, tierL: number, tierR: number): void {
  if (!isSegment(net, id)) throw new RangeError(`segment ${id} does not exist`);
  if (!Number.isSafeInteger(tierL) || !Number.isSafeInteger(tierR) || tierL < 0 || tierR < 0 || tierL > NO_TIER || tierR > NO_TIER) {
    throw new RangeError(`bad tiers ${tierL}, ${tierR}`);
  }
  net.segTierL[id] = tierL;
  net.segTierR[id] = tierR;
  const ops = journals.get(net);
  if (!ops) return;
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i] as NetworkOp;
    if (op.op === "addSeg" && op.id === id) {
      op.row.tierL = tierL;
      op.row.tierR = tierR;
      return;
    }
  }
  throw new RangeError(`segment ${id} was not added by the command now applying`);
}

/** The segment after `seg` in `node`'s list, or NONE. */
export function nextSegmentAt(net: RoadNetwork, seg: number, node: number): number {
  return (net.segA[seg] === node ? net.segNextA[seg] : net.segNextB[seg]) ?? NONE;
}

/** Points whichever link of `seg` belongs to `node` at `next`. */
function setNextAt(net: RoadNetwork, seg: number, node: number, next: number): void {
  if (net.segA[seg] === node) net.segNextA[seg] = next;
  else net.segNextB[seg] = next;
}

/** Takes `seg` out of `node`'s list and returns where it stood, counted from the head. */
function unlink(net: RoadNetwork, seg: number, node: number): number {
  let prev = NONE;
  let at = net.nodeFirstSeg[node] ?? NONE;
  let place = 0;
  while (at !== NONE && at !== seg) {
    prev = at;
    at = nextSegmentAt(net, at, node);
    place++;
  }
  if (at === NONE) throw new Error(`segment ${seg} is missing from node ${node}'s list`);
  const next = nextSegmentAt(net, seg, node);
  if (prev === NONE) net.nodeFirstSeg[node] = next;
  else setNextAt(net, prev, node, next);
  return place;
}

/** Puts `seg` into `node`'s list at `place` from the head, or at the tail if the list is shorter. */
function linkAt(net: RoadNetwork, seg: number, node: number, place: number): void {
  let prev = NONE;
  let at = net.nodeFirstSeg[node] ?? NONE;
  for (let i = 0; i < place && at !== NONE; i++) {
    prev = at;
    at = nextSegmentAt(net, at, node);
  }
  setNextAt(net, seg, node, at);
  if (prev === NONE) net.nodeFirstSeg[node] = seg;
  else setNextAt(net, prev, node, seg);
}

/** Removes a segment. Its nodes stay. */
export function removeSegment(net: RoadNetwork, id: number): void {
  if (!isSegment(net, id)) throw new RangeError(`segment ${id} does not exist`);
  const row = readSegment(net, id);
  const atA = unlink(net, id, row.a);
  const atB = unlink(net, id, row.b);
  journal(net, {
    op: "removeSeg",
    id,
    row,
    atA,
    atB,
    ax: net.nodeX[row.a] ?? 0,
    az: net.nodeZ[row.a] ?? 0,
    bx: net.nodeX[row.b] ?? 0,
    bz: net.nodeZ[row.b] ?? 0,
  });
  for (const observer of observers.get(net) ?? []) observer.segmentRemoving(id);
  release(net, "segFree", SEG_ARRAYS, id);
}

// ---- The reverse of each change, for undo ----
//
// Each one undoes exactly what its forward change did, so a change and its
// reverse in turn leave the arrays, the free lists and every node's list as
// they were. Callers check first that the reverse makes sense: undo.ts
// does. None of them is written to a journal.

/** Reverses `addNode`. The node must have no segments. */
export function unaddNode(net: RoadNetwork, id: number, grown: boolean): void {
  if (!isNode(net, id)) throw new RangeError(`node ${id} does not exist`);
  if (net.nodeFirstSeg[id] !== NONE) throw new RangeError(`node ${id} still has segments`);
  for (const observer of observers.get(net) ?? []) observer.nodeRemoving(id);
  for (const key of NODE_ARRAYS) net[key][id] = 0;
  unallocate(net, "nodeFree", NODE_ARRAYS, id, grown);
}

/** Reverses `removeNode`: brings back a held or free node id with the fields it had. */
export function restoreNode(net: RoadNetwork, id: number, x: number, z: number, height: number, flags: number): void {
  if (!Number.isInteger(id) || id < 0 || id >= net.nodeFlags.length || isNode(net, id)) throw new RangeError(`node ${id} cannot be restored`);
  claim(net, "nodeFree", id);
  net.nodeX[id] = x;
  net.nodeZ[id] = z;
  net.nodeHeight[id] = height;
  net.nodeFlags[id] = flags;
  net.nodeFirstSeg[id] = NONE;
  for (const observer of observers.get(net) ?? []) observer.nodeAdded(id);
}

/**
 * Reverses `addSegment`. A `fresh` segment that took the newest build order
 * number gives it back, so the next new segment takes it again. One with an
 * older number leaves the counter alone: a newer segment holds a higher one.
 */
export function unaddSegment(net: RoadNetwork, id: number, grown: boolean, fresh: boolean): void {
  if (!isSegment(net, id)) throw new RangeError(`segment ${id} does not exist`);
  if (fresh && net.segOrder[id] === net.segOrderNext - 1) net.segOrderNext--;
  unlink(net, id, net.segA[id] ?? NONE);
  unlink(net, id, net.segB[id] ?? NONE);
  for (const observer of observers.get(net) ?? []) observer.segmentRemoving(id);
  for (const key of SEG_ARRAYS) net[key][id] = 0;
  unallocate(net, "segFree", SEG_ARRAYS, id, grown);
}

/**
 * Reverses `removeSegment`: brings back a held or free segment id with the
 * fields it had, at the place it had in each node's list.
 */
export function restoreSegment(net: RoadNetwork, id: number, row: SegmentRow, atA: number, atB: number): void {
  if (!Number.isInteger(id) || id < 0 || id >= net.segFlags.length || isSegment(net, id)) throw new RangeError(`segment ${id} cannot be restored`);
  if (!isNode(net, row.a) || !isNode(net, row.b) || row.a === row.b) throw new RangeError(`segment ${id} has bad nodes`);
  claim(net, "segFree", id);
  net.segA[id] = row.a;
  net.segB[id] = row.b;
  net.segType[id] = row.type;
  net.segNetwork[id] = row.network;
  net.segLevelA[id] = row.levelA;
  net.segLevelB[id] = row.levelB;
  net.segFlags[id] = row.flags;
  net.segCX[id] = row.cx;
  net.segCZ[id] = row.cz;
  net.segLength[id] = row.length;
  net.segOrder[id] = row.order;
  writeAnchor(net, id, row.anchor);
  net.segTierL[id] = row.tierL;
  net.segTierR[id] = row.tierR;
  linkAt(net, id, row.a, atA);
  linkAt(net, id, row.b, atB);
  for (const observer of observers.get(net) ?? []) observer.segmentAdded(id);
}

/**
 * Changes a segment in place: gives it road type `type` and, with `reverse`,
 * swaps its two ends so it runs the other way, each keeping its level. A
 * one-way runs from node A to node B. The id, shape, length, levels and place
 * in each node's list stay.
 * Observers see the segment go and come back, so derived data refiles it.
 */
export function restyleSegment(net: RoadNetwork, id: number, type: number, reverse: boolean): void {
  if (!isSegment(net, id)) throw new RangeError(`segment ${id} does not exist`);
  if (!Number.isInteger(type) || type < 0 || type > 255) throw new RangeError(`bad segment type ${type}`);
  if (net.segNetwork[id] === NETWORK_ROAD && roadTypeOf(net, type) === undefined) throw new RangeError(`no road type ${type}`);
  journal(net, { op: "restyle", id, from: net.segType[id] ?? 0, to: type, reverse, a: net.segA[id] ?? NONE, b: net.segB[id] ?? NONE });
  for (const observer of observers.get(net) ?? []) observer.segmentRemoving(id);
  net.segType[id] = type;
  if (reverse) {
    // Each node's list follows the link on its own end, so swapping the
    // links with the ends keeps both lists as they were.
    const a = net.segA[id] ?? NONE;
    const nextA = net.segNextA[id] ?? NONE;
    net.segA[id] = net.segB[id] ?? NONE;
    net.segNextA[id] = net.segNextB[id] ?? NONE;
    net.segB[id] = a;
    net.segNextB[id] = nextA;
    const levelA = net.segLevelA[id] ?? 0;
    net.segLevelA[id] = net.segLevelB[id] ?? 0;
    net.segLevelB[id] = levelA;
    // The cells stay on their ground: the anchor's ends swap with the nodes.
    const tA = net.segAnchorTA[id] ?? 0;
    net.segAnchorTA[id] = net.segAnchorTB[id] ?? 0;
    net.segAnchorTB[id] = tA;
    // Its left is now the side that was its right.
    const tierL = net.segTierL[id] ?? NO_TIER;
    net.segTierL[id] = net.segTierR[id] ?? NO_TIER;
    net.segTierR[id] = tierL;
  }
  for (const observer of observers.get(net) ?? []) observer.segmentAdded(id);
}

/**
 * Runs the reverse of each change in `ops`, newest first, as a journal wrote
 * them. Built and then reversed with nothing in between, the network is byte
 * for byte what it was. The caller checks first that the reverse makes sense.
 */
export function reverseOps(net: RoadNetwork, ops: readonly NetworkOp[]): void {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i] as NetworkOp;
    switch (op.op) {
      case "addNode":
        unaddNode(net, op.id, op.grown);
        break;
      case "removeNode":
        restoreNode(net, op.id, op.x, op.z, op.height, op.flags);
        break;
      case "addSeg":
        unaddSegment(net, op.id, op.grown, op.fresh);
        break;
      case "removeSeg":
        restoreSegment(net, op.id, op.row, op.atA, op.atB);
        break;
      case "restyle":
        restyleSegment(net, op.id, op.from, op.reverse);
        break;
      case "switch":
        setNodeChoice(net, op.id, op.from);
        break;
    }
  }
}

/** The segments touching `node`, newest first. */
export function segmentsAt(net: RoadNetwork, node: number): number[] {
  if (!isNode(net, node)) throw new RangeError(`node ${node} does not exist`);
  const out: number[] = [];
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) out.push(seg);
  return out;
}

/** The node at the other end of `seg` from `node`. */
export function otherEnd(net: RoadNetwork, seg: number, node: number): number {
  return (net.segA[seg] === node ? net.segB[seg] : net.segA[seg]) ?? NONE;
}

const ARRAY_TYPES: Readonly<Record<Exclude<keyof RoadNetwork, "segOrderNext" | "types">, new (n: number) => AnyTypedArray>> = {
  nodeX: Float64Array,
  nodeZ: Float64Array,
  nodeHeight: Float64Array,
  nodeFlags: Int32Array,
  nodeFirstSeg: Int32Array,
  nodeFree: Int32Array,
  segA: Int32Array,
  segB: Int32Array,
  segNextA: Int32Array,
  segNextB: Int32Array,
  segType: Uint8Array,
  segNetwork: Uint8Array,
  segLevelA: Uint8Array,
  segLevelB: Uint8Array,
  segFlags: Uint8Array,
  segCX: Float64Array,
  segCZ: Float64Array,
  segLength: Float64Array,
  segOrder: Float64Array,
  segAnchorAX: Float64Array,
  segAnchorAZ: Float64Array,
  segAnchorCX: Float64Array,
  segAnchorCZ: Float64Array,
  segAnchorBX: Float64Array,
  segAnchorBZ: Float64Array,
  segAnchorTA: Float64Array,
  segAnchorTB: Float64Array,
  segTierL: Int32Array,
  segTierR: Int32Array,
  segFree: Int32Array,
};

/** Ids an undo record holds: removed, on no free list, waiting to come back. */
export interface HeldIds {
  nodes: readonly number[];
  segs: readonly number[];
}

/**
 * Why `value` is not a well-formed network, or null if it is. For loading a
 * save: a network that passes cannot make the graph functions throw or loop.
 * `held` lists the ids undo records hold, which are neither live nor free.
 */
export function checkRoadNetwork(value: unknown, held: HeldIds = { nodes: [], segs: [] }): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "it is not an object";
  const net = value as Record<string, unknown>;
  for (const [key, Type] of Object.entries(ARRAY_TYPES)) {
    if (!(net[key] instanceof Type)) return `${key} is not a ${Type.name}`;
  }
  const extra = Object.keys(net).find((key) => !(key in ARRAY_TYPES) && key !== "segOrderNext" && key !== "types");
  if (extra !== undefined) return `it has an unknown field "${extra}"`;
  const typesProblem = checkRoadTypeTable(net["types"]);
  if (typesProblem !== null) return `its custom road types are malformed: ${typesProblem}`;
  const orderNext = net["segOrderNext"];
  if (!Number.isSafeInteger(orderNext) || (orderNext as number) < 0) return "segOrderNext is not a whole number";
  const n = net as unknown as RoadNetwork;
  const nodes = n.nodeFlags.length;
  const segs = n.segFlags.length;
  if (NODE_ARRAYS.some((key) => n[key].length !== nodes)) return "its node arrays differ in length";
  if (SEG_ARRAYS.some((key) => n[key].length !== segs)) return "its segment arrays differ in length";

  const checkFree = (free: Int32Array, kept: readonly number[], limit: number, alive: (id: number) => boolean): string | null => {
    const seen = new Uint8Array(limit);
    for (const id of free) {
      if (id < 0 || id >= limit || seen[id] || alive(id)) return "its free list is malformed";
      seen[id] = 1;
    }
    for (const id of kept) {
      if (!Number.isInteger(id) || id < 0 || id >= limit || seen[id] || alive(id)) return `held id ${id} is live, free or held twice`;
      seen[id] = 1;
    }
    for (let id = 0; id < limit; id++) if (!seen[id] && !alive(id)) return `id ${id} is neither live, free nor held`;
    return null;
  };
  const freeProblem =
    checkFree(n.nodeFree, held.nodes, nodes, (id) => isNode(n, id)) ??
    checkFree(n.segFree, held.segs, segs, (id) => isSegment(n, id));
  if (freeProblem) return freeProblem;

  for (let node = 0; node < nodes; node++) {
    const flags = n.nodeFlags[node] ?? 0;
    if ((flags & ~(NODE_ALIVE | NODE_FIXED | NODE_CHOICE | NODE_SWITCHED)) !== 0 || !isNodeChoice(flags & NODE_CHOICE) || ((flags & NODE_CHOICE) !== 0 && (flags & NODE_SWITCHED) === 0)) return `node ${node} has bad flags`;
  }

  // Each live segment must be in both of its nodes' lists exactly once, and
  // the lists must hold nothing else. Walking with a step budget means a
  // cycle cannot hang the check.
  const inList = new Uint8Array(segs);
  for (let node = 0; node < nodes; node++) {
    if (!isNode(n, node)) continue;
    let steps = 0;
    for (let seg = n.nodeFirstSeg[node] ?? NONE; seg !== NONE; ) {
      if (!isSegment(n, seg) || (n.segA[seg] !== node && n.segB[seg] !== node)) return `node ${node}'s list is malformed`;
      if (++steps > segs * 2) return `node ${node}'s list has a cycle`;
      inList[seg] = (inList[seg] ?? 0) + 1;
      seg = nextSegmentAt(n, seg, node);
    }
  }
  for (let seg = 0; seg < segs; seg++) {
    if (!isSegment(n, seg)) continue;
    const a = n.segA[seg] ?? NONE;
    const b = n.segB[seg] ?? NONE;
    if (!isNode(n, a) || !isNode(n, b) || a === b) return `segment ${seg} has bad nodes`;
    if (inList[seg] !== 2) return `segment ${seg} is not in its nodes' lists`;
    const levelA = n.segLevelA[seg] ?? 0;
    const levelB = n.segLevelB[seg] ?? 0;
    if ((n.segNetwork[seg] ?? 0) >= NETWORK_COUNT || levelA >= LEVEL_COUNT || levelB >= LEVEL_COUNT) {
      return `segment ${seg} has a bad network or level`;
    }
    if (halfSpan(levelA, levelB)) return `segment ${seg} is a bridge or a tunnel at one end only`;
    if (n.segNetwork[seg] === NETWORK_ROAD && roadTypeOf(n, n.segType[seg] ?? 0) === undefined) {
      return `segment ${seg} has an unknown road type`;
    }
    const order = n.segOrder[seg] ?? 0;
    if (!Number.isSafeInteger(order) || order < 0 || order >= n.segOrderNext) return `segment ${seg} has a bad build order`;
    if ((n.segTierL[seg] ?? 0) < 0 || (n.segTierR[seg] ?? 0) < 0) return `segment ${seg} has a bad strip tier`;
    const anchor = readAnchor(n, seg);
    if (![anchor.ax, anchor.az, anchor.cx, anchor.cz, anchor.bx, anchor.bz].every(Number.isFinite)) return `segment ${seg} has a bad cell anchor`;
    if (!(anchor.tA >= 0 && anchor.tA <= 1 && anchor.tB >= 0 && anchor.tB <= 1)) return `segment ${seg} has a bad cell anchor`;
  }
  return null;
}
