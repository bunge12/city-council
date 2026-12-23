// The bottleneck list (M5.7-03, PRD "Traffic fixes in the client"): the
// stretches of road most over capacity in one period, worst first, by the
// overlay's average of the last few game days (traffic-average.ts).
//
// A way is one direction of one segment. A way is over when its average
// cars are more than its capacity that way. Two over ways in a row are one
// stretch when the first ends at the node the second starts from, and either
// that node joins only their two segments, or the second carries straight on
// from the first through a junction along the same road: the same road type,
// each the other's straightest way on within `STRAIGHT_ON` of dead ahead.
// Since each way then has at most one way before it and one after, the
// stretches are runs that never branch, and each way is in one stretch.
//
// A stretch is scored by how far past capacity it is on average, by length,
// times its length: the sum over its ways of (ratio - 1) times the way's
// length in metres. The worst `BOTTLENECKS.most` are listed.
//
// Read from the mirror's copy of the city and the page's average only;
// nothing is asked of the sim, and nothing here is state.

import { BACKWARD, FORWARD, TRAFFIC_DIRECTIONS, isRoadSegment, roadTypeOf, trafficCapacity, type SimState } from "@city-council/sim";
import { boundOf } from "./traffic-load";

/** Where a way's average cars come from: `TrafficAverage`, or a stand-in in tests. */
export interface AverageVolumes {
  volume(seg: number, period: number, dir: number): number | null;
}

/** A stretch of road over capacity, as the list shows it. */
export interface Bottleneck {
  /** Its segments in the order driven, and the node each is entered from, so `nodes[i]` to `nodes[i + 1]` is `segments[i]`. */
  segments: number[];
  nodes: number[];
  /** Each segment's direction, `FORWARD` from its node A to its node B or `BACKWARD`. */
  dirs: number[];
  /** The road type most of its length is, by its index. */
  roadType: number;
  /** Metres. */
  length: number;
  /** Its average cars over its capacity, weighted by length: 1.25 is 25% over. */
  ratio: number;
  /** What it is listed by: (ratio - 1) times length, summed over its segments. */
  score: number;
  /** "northbound" and so on, from its first node to its last, or along its first segment for a loop. */
  bound: string;
  /** The middle of its run, metres along it, and how far its ends lie apart across the map, for the camera. */
  centre: { x: number; z: number };
  extent: number;
}

/** How the list is drawn up. */
export const BOTTLENECKS = {
  /** At most this many entries show. */
  most: 20,
  /** A way carries on through a junction when it turns less than this, in radians, from dead ahead: 30 degrees. */
  straightOn: Math.PI / 6,
} as const;

/**
 * The road segments at each node, in typed arrays built in one pass over
 * the segments (each node's run of `list` from `start[node]` to
 * `start[node + 1]`), and the unit direction each segment leaves each of its
 * ends in, along its curve's tangent there: so linking the ways over
 * capacity walks no linked list and makes no objects.
 */
interface Junctions {
  start: Int32Array;
  list: Int32Array;
  /** By segment: x and z leaving node A, then x and z leaving node B. */
  leave: Float32Array;
}

function junctionsOf(state: Readonly<SimState>): Junctions {
  const r = state.roads;
  const segments = r.segFlags.length;
  const nodes = r.nodeFlags.length;
  const start = new Int32Array(nodes + 1);
  for (let seg = 0; seg < segments; seg++) {
    if (!isRoadSegment(r, seg)) continue;
    const a = (r.segA[seg] ?? 0) + 1;
    const b = (r.segB[seg] ?? 0) + 1;
    start[a] = (start[a] ?? 0) + 1;
    if (b !== a) start[b] = (start[b] ?? 0) + 1;
  }
  for (let n = 0; n < nodes; n++) start[n + 1] = (start[n + 1] ?? 0) + (start[n] ?? 0);
  const fill = start.slice(0, nodes);
  const list = new Int32Array(start[nodes] ?? 0);
  const leave = new Float32Array(segments * 4);
  for (let seg = 0; seg < segments; seg++) {
    if (!isRoadSegment(r, seg)) continue;
    const a = r.segA[seg] ?? 0;
    const b = r.segB[seg] ?? 0;
    const ia = fill[a] ?? 0;
    list[ia] = seg;
    fill[a] = ia + 1;
    if (b !== a) {
      const ib = fill[b] ?? 0;
      list[ib] = seg;
      fill[b] = ib + 1;
    }
    const ax = r.nodeX[a] ?? 0;
    const az = r.nodeZ[a] ?? 0;
    const bx = r.nodeX[b] ?? 0;
    const bz = r.nodeZ[b] ?? 0;
    let cx = r.segCX[seg] ?? 0;
    let cz = r.segCZ[seg] ?? 0;
    // A control point on an end: the chord, from both ends.
    if ((cx - ax) * (cx - ax) + (cz - az) * (cz - az) < 1e-6 || (cx - bx) * (cx - bx) + (cz - bz) * (cz - bz) < 1e-6) {
      cx = (ax + bx) / 2;
      cz = (az + bz) / 2;
    }
    const la = Math.sqrt((cx - ax) * (cx - ax) + (cz - az) * (cz - az)) || 1;
    const lb = Math.sqrt((cx - bx) * (cx - bx) + (cz - bz) * (cz - bz)) || 1;
    leave[seg * 4] = (cx - ax) / la;
    leave[seg * 4 + 1] = (cz - az) / la;
    leave[seg * 4 + 2] = (cx - bx) / lb;
    leave[seg * 4 + 3] = (cz - bz) / lb;
  }
  return { start, list, leave };
}

/** The least cosine of the turn from dead ahead a way carries on through a junction within. */
const STRAIGHT_COS = Math.cos(BOTTLENECKS.straightOn);

/**
 * The segment at junction `node` that carries straight on from `seg`, the
 * same road type and the nearest to dead ahead within
 * `BOTTLENECKS.straightOn`, or -1.
 */
function straightOn(state: Readonly<SimState>, j: Junctions, node: number, seg: number): number {
  const r = state.roads;
  const type = r.segType[seg] ?? 0;
  const k = r.segA[seg] === node ? 0 : 2;
  const inX = j.leave[seg * 4 + k] ?? 0;
  const inZ = j.leave[seg * 4 + k + 1] ?? 0;
  let best = -1;
  let bestCos = STRAIGHT_COS;
  for (let i = j.start[node] ?? 0; i < (j.start[node + 1] ?? 0); i++) {
    const other = j.list[i] ?? -1;
    if (other === seg || (r.segType[other] ?? 0) !== type) continue;
    const m = r.segA[other] === node ? 0 : 2;
    // Dead ahead is opposite the way `seg` leaves the node.
    const cos = -(inX * (j.leave[other * 4 + m] ?? 0) + inZ * (j.leave[other * 4 + m + 1] ?? 0));
    if (cos > bestCos) {
      best = other;
      bestCos = cos;
    }
  }
  return best;
}

/**
 * The segment a way along `seg` into `node` carries on along: the other
 * one where `node` joins only two road segments, the one straight on along
 * the same road where it is a junction and each is the other's straightest,
 * or -1.
 */
function wayOn(state: Readonly<SimState>, j: Junctions, node: number, seg: number): number {
  const from = j.start[node] ?? 0;
  const count = (j.start[node + 1] ?? 0) - from;
  if (count === 2) return j.list[from] === seg ? (j.list[from + 1] ?? -1) : (j.list[from] ?? -1);
  if (count < 3) return -1;
  const ahead = straightOn(state, j, node, seg);
  return ahead >= 0 && straightOn(state, j, node, ahead) === seg ? ahead : -1;
}

/**
 * The stretches over capacity in `period` by `average`, worst first, at
 * most `most`. A way with no average yet is not over. On the 30,000
 * segment city it reads every way once, walks only the ways over, and
 * builds entries only for the stretches it lists.
 */
export function bottlenecks(state: Readonly<SimState>, period: number, average: AverageVolumes, most: number = BOTTLENECKS.most): Bottleneck[] {
  const r = state.roads;
  const segments = r.segFlags.length;
  const D = TRAFFIC_DIRECTIONS;
  // Each road type's capacity each way in the period, and whether it is one-way, looked up once a type.
  const types = new Map<number, { cap: [number, number]; oneWay: boolean }>();
  // By way (seg * 2 + dir): its ratio of average cars to capacity, 0 where it is not over.
  const ratio = new Float64Array(segments * D);
  const overWays: number[] = [];
  for (let seg = 0; seg < segments; seg++) {
    if (!isRoadSegment(r, seg) || r.segA[seg] === r.segB[seg]) continue;
    const typeNo = r.segType[seg] ?? 0;
    let type = types.get(typeNo);
    if (!type) {
      type = { cap: [trafficCapacity(r, seg, period, FORWARD), trafficCapacity(r, seg, period, BACKWARD)], oneWay: roadTypeOf(r, typeNo)?.oneWay ?? false };
      types.set(typeNo, type);
    }
    for (let dir = 0; dir < (type.oneWay ? 1 : D); dir++) {
      const cap = type.cap[dir] ?? 0;
      if (!(cap > 0)) continue;
      const v = average.volume(seg, period, dir);
      if (v === null || v <= cap) continue;
      ratio[seg * D + dir] = v / cap;
      overWays.push(seg * D + dir);
    }
  }
  if (overWays.length === 0) return [];

  // The way after each over way, -1 for none, and whether one comes before it.
  const j = junctionsOf(state);
  const next = new Int32Array(segments * D).fill(-1);
  const hasPrev = new Uint8Array(segments * D);
  for (const way of overWays) {
    const seg = (way - (way % D)) / D;
    const node = way % D === FORWARD ? (r.segB[seg] ?? 0) : (r.segA[seg] ?? 0);
    const then = wayOn(state, j, node, seg);
    if (then < 0 || then === seg) continue;
    const thenWay = then * D + (r.segA[then] === node ? FORWARD : BACKWARD);
    if (!((ratio[thenWay] ?? 0) > 0)) continue;
    next[way] = thenWay;
    hasPrev[thenWay] = 1;
  }

  // Each run, from an over way with none before it, then the loops left, scored as it is walked.
  const seen = new Uint8Array(segments * D);
  const runs: { start: number; score: number; length: number }[] = [];
  const walk = (start: number) => {
    let score = 0;
    let length = 0;
    for (let way = start; way >= 0 && !seen[way]; way = next[way] ?? -1) {
      seen[way] = 1;
      const len = r.segLength[(way - (way % D)) / D] ?? 0;
      score += ((ratio[way] ?? 1) - 1) * len;
      length += len;
    }
    runs.push({ start, score, length });
  };
  for (const way of overWays) if (!hasPrev[way]) walk(way);
  for (const way of overWays) if (!seen[way]) walk(way);

  // Worst first; on a tie, the longer, then the lowest first way, so the order never depends on how the list was walked.
  runs.sort((p, q) => q.score - p.score || q.length - p.length || p.start - q.start);
  return runs.slice(0, most).map((run) => {
    const ways: number[] = [run.start];
    for (let way = next[run.start] ?? -1; way >= 0 && way !== run.start; way = next[way] ?? -1) ways.push(way);
    return stretchOf(state, ways, ratio);
  });
}

/** The entry for `ways` in the order driven, with each way's `ratio`. */
function stretchOf(state: Readonly<SimState>, ways: readonly number[], ratio: Float64Array): Bottleneck {
  const r = state.roads;
  const D = TRAFFIC_DIRECTIONS;
  const segments: number[] = [];
  const dirs: number[] = [];
  const nodes: number[] = [];
  let length = 0;
  let weighted = 0;
  let score = 0;
  const byType = new Map<number, number>();
  for (const way of ways) {
    const seg = Math.floor(way / D);
    const dir = way % D;
    const len = r.segLength[seg] ?? 0;
    const k = ratio[way] ?? 1;
    segments.push(seg);
    dirs.push(dir);
    nodes.push(dir === FORWARD ? (r.segA[seg] ?? 0) : (r.segB[seg] ?? 0));
    length += len;
    weighted += k * len;
    score += (k - 1) * len;
    const type = r.segType[seg] ?? 0;
    byType.set(type, (byType.get(type) ?? 0) + len);
  }
  const lastSeg = segments[segments.length - 1] ?? 0;
  const lastDir = dirs[dirs.length - 1] ?? FORWARD;
  nodes.push(lastDir === FORWARD ? (r.segB[lastSeg] ?? 0) : (r.segA[lastSeg] ?? 0));
  let roadType = r.segType[segments[0] ?? 0] ?? 0;
  let most = -1;
  for (const [type, len] of byType) {
    if (len > most || (len === most && type < roadType)) {
      most = len;
      roadType = type;
    }
  }
  const first = nodes[0] ?? 0;
  const last = nodes[nodes.length - 1] ?? 0;
  // A loop ends where it starts: its way is its first segment's.
  const to = first === last ? (nodes[1] ?? first) : last;
  const bound = boundOf((r.nodeX[to] ?? 0) - (r.nodeX[first] ?? 0), (r.nodeZ[to] ?? 0) - (r.nodeZ[first] ?? 0));
  // The middle by distance along the run: the node where it is passed, or between two, by straight line.
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const n of nodes) {
    const x = r.nodeX[n] ?? 0;
    const z = r.nodeZ[n] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  let centre = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
  let walked = 0;
  for (let i = 0; i < segments.length; i++) {
    const len = r.segLength[segments[i] ?? 0] ?? 0;
    if (walked + len >= length / 2) {
      const t = len > 0 ? (length / 2 - walked) / len : 0;
      const a = nodes[i] ?? 0;
      const b = nodes[i + 1] ?? 0;
      centre = { x: (r.nodeX[a] ?? 0) + ((r.nodeX[b] ?? 0) - (r.nodeX[a] ?? 0)) * t, z: (r.nodeZ[a] ?? 0) + ((r.nodeZ[b] ?? 0) - (r.nodeZ[a] ?? 0)) * t };
      break;
    }
    walked += len;
  }
  return { segments, nodes, dirs, roadType, length, ratio: length > 0 ? weighted / length : (ratio[ways[0] ?? 0] ?? 1), score, bound, centre, extent: Math.hypot(maxX - minX, maxZ - minZ) };
}
