// Road geometry, as plain typed arrays. No three.js here, so the shapes can
// be tested in Node.
//
// Everything is built from the mirror's read-only copy of the road graph and
// the terrain. The sim knows nothing about meshes, and nothing here is saved.
//
// A road segment is a strip between its two nodes, cut back at each end by
// the junction there. A junction is one polygon around its node that meets
// every strip's cut edge exactly, so strips and junctions tile the road area
// with no gaps and no overlaps. The polygon is a fan from the node:
//
// - Between two neighbouring roads whose angle is under 180 degrees, the
//   kerbs meet at a corner. Each road is cut back far enough to clear the
//   corner on both of its sides.
// - Between two roads more than 180 degrees apart, the outer kerbs are
//   joined by a miter point, or by a bevel at the node when the miter would
//   reach too far.
// - A road with nothing on the other side (a dead end) ends square at its
//   node, with no junction.
//
// Positions are world metres. Pieces of a strip are split at chunk lines and
// every piece belongs to the chunk holding its middle, and a junction belongs
// to its node's chunk. So each chunk's mesh is built on its own from the
// graph, and a vertex on a chunk line is computed the same way on both sides.
//
// A segment is the straight line between its nodes, or one quadratic curve
// through its control point (issue 09). Either way it is drawn along a path
// measured in metres from node A: a curve is cut into short straight pieces,
// closer together where it bends harder, and fewer for the city band's
// lines than for the street-level surface. A junction cuts a curved road
// back along the curve, and its polygon meets the cut edge exactly where the
// strip ends, so there is no gap.
//
// A bridge (issue 11) is drawn at its deck's height, which the sim's
// `bridgeDeckHeight` gives from its bank nodes and the water, not on the
// ground: the deck, a fascia and railing along each edge, and piers from
// under the deck down to the ground or the lake bed below.
//
// A segment on another level (issue 22) is drawn the same way at its own
// height, `levelOffset` above the ground under it, with piers along it when
// it is above the ground. A junction whose roads are all on one such level
// is drawn at that height too. A tunnel is drawn below the ground, where the
// terrain hides it until M5's underground view.

import {
  CHUNKS_PER_SIDE,
  CHUNK_SIZE,
  LEVEL_BRIDGE,
  LEVEL_BORE,
  LEVEL_VIADUCT,
  evenGradeHeight,
  isSpanLevel,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  NETWORK_ROAD,
  NODE_ALIVE,
  NONE,
  ROAD_TYPES,
  ROAD_WIDTH_CLASSES,
  roadTypeById,
  roadTypeOf as simRoadTypeOf,
  SEG_ALIVE,
  bridgeDeckHeight,
  bridgeDeckLevel,
  bridgeRamps,
  heightAt,
  isStraight,
  junctionTypeOf,
  mainRoadAt,
  levelOffset,
  minRadius,
  quadPoint,
  segmentQuad,
  type Quad,
  type RoadNetwork,
  type RoadType,
  type Terrain,
} from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { ROADS, ROAD_LOOK, STREET_PROPS } from "./config";
import { allForward, bandHex, bikeKerbs, drivingOffsets, edgeSidewalk, isPaved, laneCentres, parkingRows, roadside, sideLanes, slotPaint, stripsOf, surfaceBands, type PaintRole, type SurfaceBand } from "./road-strips";
import { normalAt } from "./terrain-chunks";
import { isRingSeg, ringIslandOf, ringSegsFrom, type RingIsland } from "./ring-islands";

/** The road graph as the client holds it. */
export type RoadNet = ReadonlyDeep<RoadNetwork>;

// ---------------------------------------------------------------------------
// Reading the graph

export function liveRoadSegment(net: RoadNet, seg: number): boolean {
  return seg >= 0 && seg < net.segFlags.length && ((net.segFlags[seg] ?? 0) & SEG_ALIVE) !== 0 && net.segNetwork[seg] === NETWORK_ROAD;
}

export function liveNode(net: RoadNet, node: number): boolean {
  return node >= 0 && node < net.nodeFlags.length && ((net.nodeFlags[node] ?? 0) & NODE_ALIVE) !== 0;
}

/**
 * How far above the ground under it segment `seg` is drawn, `s` metres
 * along it, when it is on a level other than the ground and not a bridge.
 * Runs evenly from one end's level to the other's on a ramp.
 */
export function levelLift(net: RoadNet, seg: number, s: number, length: number): number {
  const a = levelOffset(net.segLevelA[seg] ?? LEVEL_GROUND);
  const b = levelOffset(net.segLevelB[seg] ?? LEVEL_GROUND);
  return length > 0 ? a + ((b - a) * s) / length : a;
}

/**
 * `levelLift` as a segment is drawn between its junction cuts, `t0` and
 * `t1` metres from node A: on a ramp the height runs evenly from one end's
 * level at one cut to the other's at the other, so the ramp meets the
 * junction at each end level with it. The sim's ramp runs from node to
 * node, and a junction cut back a few metres would otherwise leave the
 * ramp's deck that much above or below the junction, a step at its foot.
 */
export function cutLift(net: RoadNet, seg: number, s: number, t0: number, t1: number, length: number): number {
  if (t1 - t0 <= 1e-6) return levelLift(net, seg, s, length);
  const a = levelOffset(net.segLevelA[seg] ?? LEVEL_GROUND);
  const b = levelOffset(net.segLevelB[seg] ?? LEVEL_GROUND);
  const u = (s - t0) / (t1 - t0);
  return a + (b - a) * (u < 0 ? 0 : u > 1 ? 1 : u);
}

/** Whether segment `seg` is off the ground at either end and not a bridge: an elevated road, a tunnel or a ramp. */
export function isRaised(net: RoadNet, seg: number): boolean {
  // A bridge or tunnel on an even grade (#967) is drawn as a deck at its line, as an elevated road is.
  const a = net.segLevelA[seg] ?? LEVEL_GROUND;
  const b = net.segLevelB[seg] ?? LEVEL_GROUND;
  return a !== LEVEL_BRIDGE && (a !== LEVEL_GROUND || b !== LEVEL_GROUND);
}

/**
 * How far above the ground a junction at `node` is drawn: the height of the
 * level its road segments all have there, or 0 when they are on the ground
 * or do not agree.
 */
export function nodeLift(net: RoadNet, node: number): number {
  let level = -1;
  for (const seg of roadSegmentsAt(net, node)) {
    const here = (net.segA[seg] === node ? net.segLevelA[seg] : net.segLevelB[seg]) ?? LEVEL_GROUND;
    if (level === -1) level = here;
    else if (level !== here) return 0;
  }
  return level === -1 || isSpanLevel(level) ? 0 : levelOffset(level);
}

/** Road segments at `node`, in list order. */
export function roadSegmentsAt(net: RoadNet, node: number): number[] {
  const out: number[] = [];
  if (!liveNode(net, node)) return out;
  let steps = 0;
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE && steps <= net.segFlags.length; steps++) {
    if (liveRoadSegment(net, seg)) out.push(seg);
    seg = (net.segA[seg] === node ? net.segNextA[seg] : net.segNextB[seg]) ?? NONE;
  }
  return out;
}

export function roadTypeOf(net: RoadNet, seg: number): RoadType {
  return simRoadTypeOf(net as RoadNetwork, net.segType[seg] ?? 0) ?? (ROAD_TYPES[0] as RoadType);
}

/**
 * The type with id `id` in `net`, a built-in one or one of the city's own
 * (M5.6-07), as the sim looks it up, or a built-in one by id with no
 * network yet. A custom type deleted since it was picked reads as a street,
 * which the tray then goes back to.
 */
export function roadTypeNamed(net: RoadNet | null, id: string): RoadType {
  const type = net ? roadTypeById(net as RoadNetwork, id) : ROAD_TYPES.find((t) => t.id === id);
  return type ?? (ROAD_TYPES[0] as RoadType);
}

/** Chunk index `cj * CHUNKS_PER_SIDE + ci` holding (x, z), with off-map points in the nearest edge chunk. */
export function chunkAt(x: number, z: number): number {
  const last = CHUNKS_PER_SIDE - 1;
  const ci = Math.min(last, Math.max(0, Math.floor(x / CHUNK_SIZE)));
  const cj = Math.min(last, Math.max(0, Math.floor(z / CHUNK_SIZE)));
  return cj * CHUNKS_PER_SIDE + ci;
}

/** A point on a road's centre line, its unit direction toward node B and its left normal, (-dz, dx). */
export interface PathFrame {
  x: number;
  z: number;
  dx: number;
  dz: number;
  nx: number;
  nz: number;
}

/**
 * A road segment's centre line, by distance `s` in metres from node A. A
 * straight one is the line between its nodes. A curve is measured along a
 * dense polyline, and a distance maps to the curve parameter through it, so
 * every point drawn is on the true curve.
 */
export class SegPath {
  readonly seg: number;
  readonly type: RoadType;
  readonly half: number;
  /** Length along the centre line, metres. */
  readonly length: number;
  readonly curved: boolean;
  /** Node A. */
  readonly ax: number;
  readonly az: number;
  /** Straight only: the unit direction from A to B. */
  readonly dx: number;
  readonly dz: number;
  /** Tightest radius, metres. Infinity when straight. */
  readonly radius: number;
  private readonly quad: Quad;
  /** Curve only: distance from A at parameter i / steps. */
  private readonly dist: Float64Array;
  private readonly steps: number;

  constructor(net: RoadNet, seg: number) {
    const quad = segmentQuad(net as RoadNetwork, seg);
    this.seg = seg;
    this.quad = quad;
    this.type = roadTypeOf(net, seg);
    this.half = this.type.width / 2;
    this.ax = quad.ax;
    this.az = quad.az;
    this.curved = !isStraight(quad);
    if (!this.curved) {
      const ex = quad.bx - quad.ax;
      const ez = quad.bz - quad.az;
      const length = Math.sqrt(ex * ex + ez * ez);
      this.length = length;
      this.dx = length > 0 ? ex / length : 1;
      this.dz = length > 0 ? ez / length : 0;
      this.radius = Infinity;
      this.dist = new Float64Array(0);
      this.steps = 0;
      return;
    }
    const hull = Math.hypot(quad.cx - quad.ax, quad.cz - quad.az) + Math.hypot(quad.bx - quad.cx, quad.bz - quad.cz);
    const steps = Math.min(ROADS.curves.maxTableSteps, Math.max(32, Math.ceil(hull / ROADS.curves.tableStep)));
    const dist = new Float64Array(steps + 1);
    let prev = quadPoint(quad, 0);
    for (let i = 1; i <= steps; i++) {
      const p = quadPoint(quad, i / steps);
      dist[i] = (dist[i - 1] ?? 0) + Math.hypot(p.x - prev.x, p.z - prev.z);
      prev = p;
    }
    this.steps = steps;
    this.dist = dist;
    this.length = dist[steps] ?? 0;
    const d = quadDirection(quad, 0);
    this.dx = d.dx;
    this.dz = d.dz;
    this.radius = minRadius(quad);
  }

  /** The curve parameter at distance `s` from node A. */
  private paramAt(s: number): number {
    const { dist, steps } = this;
    if (s <= 0) return 0;
    if (s >= this.length) return 1;
    let lo = 0;
    let hi = steps;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((dist[mid] ?? 0) <= s) lo = mid;
      else hi = mid;
    }
    const d0 = dist[lo] ?? 0;
    const d1 = dist[lo + 1] ?? d0;
    return (lo + (d1 > d0 ? (s - d0) / (d1 - d0) : 0)) / steps;
  }

  /** Distance from node A at curve parameter `t`. */
  distanceAt(t: number): number {
    if (!this.curved) return t * this.length;
    const k = t * this.steps;
    const i = Math.min(this.steps - 1, Math.max(0, Math.floor(k)));
    const d0 = this.dist[i] ?? 0;
    const d1 = this.dist[i + 1] ?? d0;
    return d0 + (d1 - d0) * (k - i);
  }

  /** The point at distance `s` from node A. */
  point(s: number): { x: number; z: number } {
    if (!this.curved) return { x: this.ax + this.dx * s, z: this.az + this.dz * s };
    return quadPoint(this.quad, this.paramAt(s));
  }

  /** The point, direction and left normal at distance `s` from node A. */
  frame(s: number): PathFrame {
    if (!this.curved) return { x: this.ax + this.dx * s, z: this.az + this.dz * s, dx: this.dx, dz: this.dz, nx: -this.dz, nz: this.dx };
    const t = this.paramAt(s);
    const p = quadPoint(this.quad, t);
    const d = quadDirection(this.quad, t);
    return { x: p.x, z: p.z, dx: d.dx, dz: d.dz, nx: -d.dz, nz: d.dx };
  }

  /** The unit direction leaving node A (`fromA`) or node B, away from the node. */
  leaving(fromA: boolean): { dx: number; dz: number } {
    if (!this.curved) return fromA ? { dx: this.dx, dz: this.dz } : { dx: -this.dx, dz: -this.dz };
    const d = quadDirection(this.quad, fromA ? 0 : 1);
    return fromA ? d : { dx: -d.dx, dz: -d.dz };
  }

  /**
   * Distances from `s0` to `s1` where the road is cut into pieces, in
   * ascending order: both ends, every chunk line crossing between, and
   * enough in between that no piece is longer than `step` or, on a curve,
   * turns through more than `turn` radians. Each piece lies in one chunk.
   */
  stations(s0: number, s1: number, step: number, turn: number = ROADS.curves.surfaceTurn): number[] {
    if (!this.curved) return stations(this.ax, this.az, this.dx, this.dz, s0, s1, step);
    const bend = Math.max(ROADS.curves.minPiece, this.radius * turn);
    const spacing = step > 0 ? Math.min(step, bend) : bend;
    const out = [s0, s1];
    for (let s = Math.floor(s0 / spacing + 1) * spacing; s < s1; s += spacing) out.push(s);
    for (const t of chunkLineParams(this.quad)) {
      const s = this.distanceAt(t);
      if (s > s0 && s < s1) out.push(s);
    }
    return mergeStations(out, s1);
  }
}

/** The unit direction of a curve at parameter `t`. */
function quadDirection(q: Quad, t: number): { dx: number; dz: number } {
  let vx = q.cx - q.ax + t * (q.ax - 2 * q.cx + q.bx);
  let vz = q.cz - q.az + t * (q.az - 2 * q.cz + q.bz);
  let len = Math.hypot(vx, vz);
  if (len < 1e-12) {
    // The control point sits on an end, so the direction there is toward the other end.
    vx = q.bx - q.ax;
    vz = q.bz - q.az;
    len = Math.hypot(vx, vz) || 1;
  }
  return { dx: vx / len, dz: vz / len };
}

/** Parameters strictly inside (0, 1) where a curve crosses a chunk line. */
function chunkLineParams(q: Quad): number[] {
  const out: number[] = [];
  for (const [a, c, b] of [
    [q.ax, q.cx, q.bx],
    [q.az, q.cz, q.bz],
  ] as const) {
    // a(1-t)^2 + 2c t(1-t) + b t^2 = k: (a - 2c + b) t^2 + 2(c - a) t + (a - k) = 0.
    const lo = Math.ceil(Math.min(a, b, c) / CHUNK_SIZE);
    const hi = Math.floor(Math.max(a, b, c) / CHUNK_SIZE);
    const qa = a - 2 * c + b;
    const qb = 2 * (c - a);
    for (let k = lo; k <= hi; k++) {
      const qc = a - k * CHUNK_SIZE;
      const roots: number[] = [];
      if (Math.abs(qa) < 1e-12) {
        if (Math.abs(qb) > 1e-12) roots.push(-qc / qb);
      } else {
        const disc = qb * qb - 4 * qa * qc;
        if (disc >= 0) {
          const r = Math.sqrt(disc);
          roots.push((-qb - r) / (2 * qa), (-qb + r) / (2 * qa));
        }
      }
      for (const t of roots) if (t > 0 && t < 1) out.push(t);
    }
  }
  return out;
}

/** Sorts stations and drops any too close to the one before, keeping `s1` exactly. */
function mergeStations(out: number[], s1: number): number[] {
  out.sort((x, y) => x - y);
  const merged: number[] = [];
  for (const t of out) {
    const prev = merged[merged.length - 1];
    if (prev === undefined || t - prev > 1e-6) merged.push(t);
    else if (t === s1) merged[merged.length - 1] = s1;
  }
  return merged;
}

/** Segment `seg`'s path. */
export function segPath(net: RoadNet, seg: number): SegPath {
  return new SegPath(net, seg);
}

/**
 * Distances along a line where it crosses a chunk line, strictly between
 * `t0` and `t1`, plus `t0`, `t1` and every multiple of `step` between, in
 * ascending order. Each gap between two stations lies in one chunk.
 */
export function stations(ax: number, az: number, dx: number, dz: number, t0: number, t1: number, step: number): number[] {
  const out = [t0, t1];
  if (step > 0) for (let t = Math.floor(t0 / step + 1) * step; t < t1; t += step) out.push(t);
  for (const [p, d] of [
    [ax, dx],
    [az, dz],
  ] as const) {
    if (Math.abs(d) < 1e-12) continue;
    const from = p + d * t0;
    const to = p + d * t1;
    const lo = Math.ceil(Math.min(from, to) / CHUNK_SIZE);
    const hi = Math.floor(Math.max(from, to) / CHUNK_SIZE);
    for (let k = lo; k <= hi; k++) {
      const t = (k * CHUNK_SIZE - p) / d;
      if (t > t0 && t < t1) out.push(t);
    }
  }
  // Drop stations too close to the one before; keep t1 exactly.
  return mergeStations(out, t1);
}

/** Chunks the pieces of `path` between `s0` and `s1` lie in. */
function pathChunks(path: SegPath, s0: number, s1: number, into: Set<number>): void {
  const st = path.stations(s0, s1, 0);
  if (st.length < 2) {
    const p = path.point(s0);
    into.add(chunkAt(p.x, p.z));
  }
  for (let k = 0; k + 1 < st.length; k++) {
    const p = path.point(((st[k] ?? 0) + (st[k + 1] ?? 0)) / 2);
    into.add(chunkAt(p.x, p.z));
  }
}

/** Chunks a straight line from (ax, az) through `length` metres along (dx, dz) passes through. */
export function lineChunks(ax: number, az: number, dx: number, dz: number, length: number, into: Set<number>): void {
  const st = stations(ax, az, dx, dz, 0, length, 0);
  if (st.length < 2) into.add(chunkAt(ax, az));
  for (let k = 0; k + 1 < st.length; k++) {
    const mid = ((st[k] ?? 0) + (st[k + 1] ?? 0)) / 2;
    into.add(chunkAt(ax + dx * mid, az + dz * mid));
  }
}

// ---------------------------------------------------------------------------
// Junctions

/** The shape where roads meet at a node. */
export interface Junction {
  node: number;
  x: number;
  z: number;
  /** Road segments at the node, by angle. */
  segs: number[];
  /** How far each road in `segs` is cut back from the node, metres. */
  trims: number[];
  /** Polygon around the node, x and z pairs in angle order. Empty when no polygon is needed. */
  ring: number[];
  /** The widest road type at the node, which colours the polygon. */
  type: RoadType;
  /**
   * The outer edge of the corner between each road in `segs` and the next,
   * as x and z pairs from the first road's left edge at its cut to the next
   * road's right edge at its cut, along `ring`. Empty when there is no
   * polygon. The sidewalk round the corner runs inside it.
   */
  kerbs: number[][];
  /**
   * Where a narrow road runs on into a wide one: the narrow road's index in
   * `segs`. Over `trims[taper]` metres back from the node its kerbs widen
   * out to the wide road's, along its own centre line, by `taperShape`. Two
   * roads of one width laid out differently across, as a highway and a large
   * avenue, taper too: then it is the road the change is drawn on.
   */
  taper?: number;
  /**
   * Where narrow roads leave a road that runs on through the node, as a
   * ramp leaves a highway: one gore per narrow road. The through road is
   * not cut back, `ring` and `kerbs` hold nothing to fill, and each gore is
   * drawn on its own.
   */
  gores?: Gore[];
  /**
   * Where the road running on through the node bends there, as one drawn
   * in pieces does: each half is cut back only to where its inner kerbs
   * meet, and this fills the wedge between the two cuts out to where the
   * outer kerbs meet, with no rounded corner and the solid lines carried
   * across. Set with `gores`, which may be empty when no narrow road leaves.
   */
  bend?: Bend;
  /** Set with `gores`: the two halves of the road that runs on through the node, as indices in `segs`. */
  pair?: [number, number];
  /**
   * Where the usual junction cuts a road back past a plain node, as where a
   * ramp starts on a short piece: per road in `segs`, the cut on the pieces
   * after it. The road's own piece is then cut back all the way.
   */
  carried?: (Carried | undefined)[];
  /** At a node between two roads that another junction's cut runs on past: that junction's node. It draws nothing of its own. */
  within?: number;
  /**
   * Where junctions stand too close for the corners of each, they are drawn
   * as one. On the one of them that draws it: every one of them, itself
   * included, and the roads that lead away from them all in order round
   * `ring`, by junction and place in its `segs`. `kerbs` then runs from
   * each of those roads to the next. The others draw nothing.
   */
  joined?: { members: Junction[]; roads: { member: number; road: number }[] };
  /** At each junction drawn as one with others: the one that draws them all, and whether each of its `segs` leads to another of them. */
  partOf?: { lead: number; inner: boolean[] };
}

/** A cut that lies past a node between two roads (`carryNode`), on the piece after a road's own. */
interface Carried {
  /** The piece the cut lies on, and how far past its start. */
  next: number;
  beyond: number;
  /** The node `next` starts at, the end of it nearer the junction. */
  plain: number;
  /** The pieces between the road's own and `next`, cut all the way back. */
  over?: number[];
}

/** The mitred joint of a through road bent at a junction's node. */
export interface Bend {
  /** The two halves' indices in the junction's `segs`. */
  through: [number, number];
  /** The wedge between their cuts, x and z pairs in angle order round the node. */
  ring: number[];
  /** Its outer edge, from one half's outer kerb at its cut round the corner to the other's, as x and z pairs. */
  outer: number[];
}

/** The triangle between a through road's kerb and a narrow road leaving it. */
export interface Gore {
  /** The narrow road's index in the junction's `segs`, and the through road's whose kerb it leaves. */
  branch: number;
  through: number;
  /** Which kerb of the through road it leaves: 1 its left, -1 its right, looking away from the node. */
  side: number;
  /**
   * x and z pairs: where the narrow road's leading kerb crosses the through
   * road's kerb, points along that kerb when it curves, its cut corner on
   * that kerb, then its cut corner on the other kerb, which lies on the
   * through road's kerb.
   */
  points: number[];
  /**
   * x and z pairs along the through road's kerb, from the first of `points`
   * toward the last, between them. Empty when the through road is straight
   * there, where the kerb is the straight line between the two.
   */
  kerb: number[];
  /**
   * Metres from the node along the through road between which its railing
   * on `side` opens. Below zero where a steep narrow road's leading kerb
   * meets the through road's behind the node: that much opens on `back`.
   */
  open: [number, number];
  /** The other half of the through road, the far side of the node, in `segs`. */
  back: number;
  /**
   * Where the narrow road is cut back past a plain node, on the piece after
   * it: that piece's id, and how far past the node the cut lies. The
   * narrow road's own piece is then cut back all the way to that node.
   */
  next?: number;
  beyond?: number;
  /** With `next`: the plain node it starts at, the end of it nearer the junction. */
  plain?: number;
  /** With `next`: the pieces between the narrow road and `next`, past plain nodes, cut all the way back. */
  over?: number[];
}

/** A piece of a road past a node it runs on over: its path, the node `at` it starts at, and whether that is its node A. */
interface Link {
  seg: number;
  fromA: boolean;
  path: SegPath;
  at: number;
}

interface Arm {
  seg: number;
  /** The node at the road's other end. */
  far: number;
  /** Unit direction away from the node, and left normal. */
  dx: number;
  dz: number;
  nx: number;
  nz: number;
  half: number;
  length: number;
  angle: number;
  type: RoadType;
  /** The road's path, and whether it leaves this node from its node A. */
  path: SegPath;
  fromA: boolean;
  /** Set where the junction may cut the road back past nodes between two roads: the pieces after its own, in order. */
  chain?: Link[] | undefined;
  /** With `chain`: how the kerbs run over each node between two of its pieces, in order. */
  joints?: Joint[] | undefined;
}

/**
 * How a road's kerbs run over the node between two of its pieces: mitred
 * where it bends there, and widened over the end of the narrower piece as a
 * taper does where the two differ in width.
 */
interface Joint {
  /** Metres along the road from the junction's node. */
  at: number;
  /** 1 where the road turns to its left there, seen from the junction, so its left kerb is the inner one; -1 to its right. */
  turn: number;
  /** How far each way of the node along the road the mitre reaches, metres. */
  reach: number;
  /** Half the width of the piece before and after, and how far from the node the narrower of the two widens. */
  before: number;
  after: number;
  widen: number;
}

/** Whether arm `a`'s kerbs may leave the straight line it leaves the node on. */
function armBends(a: Arm): boolean {
  return a.path.curved || a.chain !== undefined;
}

function armsAt(net: RoadNet, node: number): Arm[] {
  const arms: Arm[] = [];
  for (const seg of roadSegmentsAt(net, node)) {
    const path = segPath(net, seg);
    const fromA = net.segA[seg] === node;
    const { dx, dz } = path.leaving(fromA);
    const far = (fromA ? net.segB[seg] : net.segA[seg]) ?? NONE;
    arms.push({ seg, far, dx, dz, nx: -dz, nz: dx, half: path.half, length: path.length, angle: Math.atan2(dz, dx), type: path.type, path, fromA });
  }
  // By angle, ties by id, so the order never depends on list order.
  arms.sort((p, q) => p.angle - q.angle || p.seg - q.seg);
  return arms;
}

/**
 * Where the left kerb of `i` meets the right kerb of `j`, as distances along
 * each arm from the node. Null when the kerbs are parallel.
 */
function kerbMeet(i: Arm, j: Arm): { ti: number; tj: number } | null {
  // node + n_i h_i + t d_i = node - n_j h_j + s d_j
  const rx = -(j.nx * j.half + i.nx * i.half);
  const rz = -(j.nz * j.half + i.nz * i.half);
  const det = -(i.dx * j.dz - i.dz * j.dx);
  if (Math.abs(det) < 1e-9) return null;
  let ti = (-rx * j.dz + j.dx * rz) / det;
  let tj = (i.dx * rz - i.dz * rx) / det;
  if (!armBends(i) && !armBends(j)) return { ti, tj };
  // A curved kerb bends away from its tangent. Meet the kerbs' tangent
  // lines where they are now, step to that meeting, and repeat.
  for (let k = 0; k < KERB_STEPS; k++) {
    const p = armKerb(i, ti, 1);
    const q = armKerb(j, tj, -1);
    const d = -(p.dx * q.dz - p.dz * q.dx);
    if (Math.abs(d) < 1e-9) break;
    const ex = q.x - p.x;
    const ez = q.z - p.z;
    const a = (-ex * q.dz + q.dx * ez) / d;
    const b = (p.dx * ez - p.dz * ex) / d;
    ti += a;
    tj += b;
    if (Math.abs(a) < 1e-7 && Math.abs(b) < 1e-7) break;
  }
  return { ti, tj };
}

/** Steps that walk a corner along two curved kerbs. */
const KERB_STEPS = 12;

/**
 * A kerb of arm `a` at distance `t` from the node: left with `side` 1,
 * right with -1. The point, and the direction away from the node. Before
 * the node and on a straight road, along the line the road leaves on; past
 * its end, along the pieces in its `chain` if it has one, then straight on.
 */
function armKerb(a: Arm, t: number, side: number): { x: number; z: number; dx: number; dz: number } {
  const node = a.path.frame(a.fromA ? 0 : a.path.length);
  if (!armBends(a) || t <= 0) {
    return { x: node.x + a.dx * t + a.nx * a.half * side, z: node.z + a.dz * t + a.nz * a.half * side, dx: a.dx, dz: a.dz };
  }
  if (a.chain) return chainKerb(a, t, side);
  const on = Math.min(t, a.path.length);
  const f = a.path.frame(a.fromA ? on : a.path.length - on);
  const s = (a.fromA ? side : -side) * a.path.half;
  return { x: f.x + f.nx * s, z: f.z + f.nz * s, dx: a.fromA ? f.dx : -f.dx, dz: a.fromA ? f.dz : -f.dz };
}

/** The centre line of arm `a` and the pieces in its `chain`, `t` metres from the node, with the direction away from it and the piece's half width. Past the last piece, straight on. */
function chainCentre(a: Arm, t: number): { x: number; z: number; dx: number; dz: number; half: number } {
  let path = a.path;
  let fromA = a.fromA;
  let u = t;
  for (const c of a.chain ?? []) {
    if (u <= path.length) break;
    u -= path.length;
    path = c.path;
    fromA = c.fromA;
  }
  const on = Math.max(0, Math.min(u, path.length));
  const f = path.frame(fromA ? on : path.length - on);
  const dx = fromA ? f.dx : -f.dx;
  const dz = fromA ? f.dz : -f.dz;
  // Past the end of a chain, straight on, so a meeting that lies there is found and not taken for one at the end.
  const over = u - on;
  return { x: f.x + dx * over, z: f.z + dz * over, dx, dz, half: path.half };
}

/** `armKerb` for an arm with a `chain`: its kerbs run on over the nodes between its pieces without a break (`Joint`). */
function chainKerb(a: Arm, t: number, side: number): { x: number; z: number; dx: number; dz: number } {
  let widened = 0;
  let c: { x: number; z: number; dx: number; dz: number; half: number } | undefined;
  for (const j of a.joints ?? []) {
    const past = t - j.at;
    const narrow = past < 0 ? j.before < j.after : j.after < j.before;
    if (narrow && Math.abs(past) < j.widen) {
      const own = Math.min(j.before, j.after);
      widened = Math.max(widened, own + (Math.max(j.before, j.after) - own) * taperShape(1 - Math.abs(past) / j.widen));
    }
    if (Math.abs(past) >= j.reach) continue;
    // Inside the bend both pieces' kerbs stop at the corner where they meet; outside each runs on past the node to theirs.
    const before = past <= 0;
    const rel = side === j.turn ? (before ? -j.reach : j.reach) : before ? j.reach + 2 * past : 2 * past - j.reach;
    const edge = before ? j.at - 1e-6 : j.at + 1e-6;
    // Along the piece on its own side of the node, or past its end on the line it meets the node on.
    c = chainCentre(a, before ? Math.min(edge, j.at + rel) : Math.max(edge, j.at + rel));
    const on = before ? Math.max(0, rel) : Math.min(0, rel);
    c = { ...c, x: c.x + c.dx * on, z: c.z + c.dz * on };
  }
  c ??= chainCentre(a, t);
  const h = Math.max(c.half, widened) * side;
  return { x: c.x - c.dz * h, z: c.z + c.dx * h, dx: c.dx, dz: c.dz };
}

/** How far a rounded corner between two arms `gap` radians apart cuts each back past where their kerbs meet, metres. */
function cornerCut(a: Arm, b: Arm, gap: number): number {
  return Math.min(ROADS.corners.maxCut, Math.min(cornerRadius(a.type), cornerRadius(b.type)) / Math.tan(gap / 2));
}

/**
 * Whether a junction's cut may run on past `node`: only two roads meet
 * there, neither a roundabout's ring, a bridge or a tunnel. What is drawn
 * at such a node, a bend or a change of type or width, is left out where a
 * cut runs past it.
 */
export function carryNode(net: RoadNet, node: number): boolean {
  const segs = roadSegmentsAt(net, node);
  return (
    segs.length === 2 &&
    segs.every((s) => {
      const level = (net.segA[s] === node ? net.segLevelA[s] : net.segLevelB[s]) ?? 0;
      return !isRingSeg(net, s) && !isSpanLevel(level) && level !== LEVEL_TUNNEL;
    })
  );
}

/** The road's kerbs over the node `at` metres along it where piece `p` runs on into `q`, each read away from the junction. */
function jointOf(at: number, p: { path: SegPath; fromA: boolean }, q: { path: SegPath; fromA: boolean }): Joint {
  const into = p.path.leaving(!p.fromA);
  const out = q.path.leaving(q.fromA);
  // Along the road the piece before runs into the node, which is the other way to leaving it.
  const dx = -into.dx;
  const dz = -into.dz;
  const cross = dx * out.dz - dz * out.dx;
  const cos = dx * out.dx + dz * out.dz;
  const [before, after] = [p.path.half, q.path.half];
  const half = Math.max(before, after);
  // The tangent of half the bend; a hairpin's corner is cut off.
  const tan = Math.min(JOINT_MITRE, Math.abs(cross) / Math.max(1e-6, 1 + cos));
  const widen = Math.min(Math.abs(before - after) * ROADS.taper.ratio, before < after ? p.path.length : q.path.length);
  return { at, turn: cross >= 0 ? 1 : -1, reach: Math.min(half * tan, p.path.length, q.path.length), before, after, widen };
}

/** Furthest the mitre at a joint reaches along the road, in half widths. */
const JOINT_MITRE = 1.5;

/** Arm `a` with the pieces of road after its own, past nodes where only two roads meet, as far as a junction may cut it back; how far it is along them, and on past them, to the next junction; and the node there. */
interface Run {
  arm: Arm;
  length: number;
  end: number;
  /** The piece the run ends on. */
  last: number;
}

/** The run of arm `a` from `node`, or null where its own piece is all of it that a cut may take, unless it is only to be `measured`. */
function runOn(net: RoadNet, node: number, a: Arm, measured = false): Run | null {
  if ((a.length >= ROADS.maxTrim && !measured) || net.segLevelA[a.seg] !== net.segLevelB[a.seg] || !carryNode(net, a.far)) return null;
  const chain: Link[] = [];
  const joints: Joint[] = [];
  let length = a.length;
  let at = a.far;
  // Past as far as a cut goes, the road is only measured, for how much of it the junction at its other end may want.
  const within = () => length < ROADS.maxTrim;
  let prev: { seg: number; path: SegPath; fromA: boolean } = a;
  for (;;) {
    const n = roadSegmentsAt(net, at).find((seg) => seg !== prev.seg);
    if (n === undefined || n === a.seg) return null;
    const path = segPath(net, n);
    const link = { seg: n, fromA: net.segA[n] === at, path, at };
    if (within()) {
      joints.push(jointOf(length, prev, link));
      chain.push(link);
    }
    length += path.length;
    at = (link.fromA ? net.segB[n] : net.segA[n]) ?? NONE;
    prev = link;
    // A piece that changes level is the last, and keeps the rest of itself to climb in.
    if (length >= 2 * ROADS.maxTrim || net.segLevelA[n] !== net.segLevelB[n] || !carryNode(net, at)) break;
  }
  return at === node ? null : { arm: { ...a, chain, joints }, length, end: at, last: prev.seg };
}

type Meet = ReturnType<typeof cornerMeet>;

/** Where each of `arms`, in angle order `gaps` apart, parts from the next. */
function cornerMeets(arms: readonly Arm[], gaps: readonly number[]): Meet[] {
  return arms.map((a, i) => cornerMeet(a, arms[(i + 1) % arms.length] as Arm, gaps[i] ?? 0));
}

/** How far each of `arms` must be cut back for its corners with its neighbours, which part at `meets`, were it long enough. */
function cornerNeeds(arms: readonly Arm[], meets: readonly Meet[]): number[] {
  const needs = arms.map(() => 0);
  for (const [i, meet] of meets.entries()) {
    const n = (i + 1) % arms.length;
    const eased = flareRoom(arms, i, meet);
    if (eased) needs[eased.arm] = Math.max(needs[eased.arm] ?? 0, eased.room);
    if (!meet || (meet.ti < 0 && meet.tj < 0) || meet.ti > ROADS.maxTrim || meet.tj > ROADS.maxTrim) continue;
    const cut = meet.ti >= 0 && meet.tj >= 0 ? cornerCut(arms[i] as Arm, arms[n] as Arm, meet.gap) : 0;
    needs[i] = Math.max(needs[i] ?? 0, Math.min(ROADS.maxTrim, meet.ti + cut));
    needs[n] = Math.max(needs[n] ?? 0, Math.min(ROADS.maxTrim, meet.tj + cut));
  }
  return needs;
}

/** Of arm `i` and the next, which part at `meet`, the narrower where it runs on past the outside of the wider one's corner, and how far it must be cut back for its kerb to ease out to there (`flareOf`). */
function flareRoom(arms: readonly Arm[], i: number, meet: Meet | undefined): { arm: number; room: number } | null {
  if (meet || arms.length < 3) return null;
  const n = (i + 1) % arms.length;
  const [a, b] = [arms[i] as Arm, arms[n] as Arm];
  const f = a.half > b.half ? flareOf(b, -1, a, 1, ROADS.maxTrim) : flareOf(a, 1, b, -1, ROADS.maxTrim);
  return f ? { arm: f.arm === a ? i : n, room: Math.min(ROADS.maxTrim, f.from + f.out * FLARE_ROOM) } : null;
}

/** Metres of a narrow road for each metre its kerb eases out, at the least, where it has them. */
const FLARE_ROOM = 2.5;

/** How far the corners of `arms`, all the roads at `node`, need road `seg` cut back. */
function needAt(net: RoadNet, node: number, arms: readonly Arm[], seg: number): number {
  const run = arms.map((a) => runOn(net, node, a)?.arm ?? a);
  const gaps = arms.map((a, i) => gapAngle(a, arms[(i + 1) % arms.length] as Arm));
  return cornerNeeds(run, cornerMeets(run, gaps))[arms.findIndex((a) => a.seg === seg)] ?? 0;
}

/**
 * How much of a run of road `length` metres long the junction at its near
 * end may take: half, or all that the one at `end`, reached by piece `last`,
 * leaves where that needs less than its own half. Their cuts never overlap.
 */
function fairShare(net: RoadNet, length: number, end: number, last: number): number {
  const arms = armsAt(net, end);
  if (arms.length < 2) return length;
  if (arms.length === 2) return Math.max(length / 2, length - ownCut(net, end, last));
  const gored = goreJunction(net, end, net.nodeX[end] ?? 0, net.nodeZ[end] ?? 0, arms);
  if (gored) return Math.max(0, length - cutAlong(net, gored, last));
  return Math.max(length / 2, length - needAt(net, end, arms, last));
}

/** True where the junction at `node` may take a cut of road `seg`, `length` metres long, that depends on the junction at its other end. */
function leansOn(net: RoadNet, node: number, seg: number, length: number): boolean {
  const arms = armsAt(net, node);
  if (arms.length < 3) return false;
  if (goreJunction(net, node, net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0, arms)) return true;
  return needAt(net, node, arms, seg) > length / 2;
}

/**
 * The arms of the usual junction at a node, those too short for the cut
 * their corners need given the pieces of road after them (`chain`), past
 * nodes where only two roads meet, so the cut is carried on there. Without
 * it a road that starts on a short piece runs on through the corners to the
 * node, its railings across the lanes of the roads beside it, whatever the
 * piece after it is: another type, another width, or one that bends off.
 * `shares` gets how much of itself each arm that needs more than half of
 * its own piece may give up (`fairShare`).
 */
function chainedArms(net: RoadNet, node: number, arms: Arm[], gaps: readonly number[], shares: Map<number, number>): { arms: Arm[]; meets?: Meet[]; needs?: number[]; runs?: (Run | null)[] } {
  // While another junction asks whether this one's gores reach it, only gores matter. Nor at a node between two roads:
  // `carriedCut` looks for a cut only where three or more meet.
  if (asking || arms.length < 3) return { arms };
  const runs = arms.map((a) => runOn(net, node, a));
  const run = arms.map((a, i) => runs[i]?.arm ?? a);
  const meets = cornerMeets(run, gaps);
  const needs = cornerNeeds(run, meets);
  const out = arms.map((a, i) => {
    const need = needs[i] ?? 0;
    if (need <= a.length / 2) return a;
    const run = runs[i];
    if (!run) {
      // A road that changes level keeps half of itself to climb in.
      if (roadSegmentsAt(net, a.far).length > 2 && net.segLevelA[a.seg] === net.segLevelB[a.seg]) shares.set(a.seg, fairShare(net, a.length, a.far, a.seg));
      return a;
    }
    // Only where a corner needs it: every other arm stays as it was.
    if (need <= (plainNode(net, a.far, ROADS.gores.chainBend) ? a.length : Math.min(a.length / 2, a.length - ownCut(net, a.far, a.seg)))) return a;
    const climbs = net.segLevelA[run.last] !== net.segLevelB[run.last];
    const onward = roadSegmentsAt(net, run.end).length;
    const share = climbs && onward > 1 ? run.length / 2 : fairShare(net, run.length, run.end, run.last);
    if (share <= a.length) return a;
    shares.set(a.seg, Math.min(share, ROADS.maxTrim));
    return run.arm;
  });
  return { arms: out, needs, runs, ...(out.every((a, i) => a === run[i]) ? { meets } : {}) };
}

/** How far the node between two roads at `node` cuts back `seg` when no other junction's cut runs past it. */
function ownCut(net: RoadNet, node: number, seg: number): number {
  const j = betweenTwo(net, node);
  return j ? (j.trims[j.segs.indexOf(seg)] ?? 0) : 0;
}

/**
 * The cut `trim` metres along arm `a`, moved clear of what is drawn at the
 * nodes its road runs on over: past the far side of a bend or a taper it
 * lands in, or short of it where `share` leaves no room for that. With
 * `wide`, clear of all a bend there may take when it does not know how far
 * this cut comes.
 */
function clearOfJoints(net: RoadNet, a: Arm, trim: number, share: number, wide = false): number {
  const taken = (node: number, seg: number) => Math.max(ownCut(net, node, seg), wide ? needAt(net, node, armsAt(net, node), seg) : 0);
  const zones: { near: number; far: number }[] = [];
  let prev: { seg: number; far: number } = a;
  let along = a.length;
  for (const [k, c] of (a.chain ?? []).entries()) {
    const { at, reach } = a.joints?.[k] ?? { at: along, reach: 0 };
    zones.push({ near: at - Math.max(reach, taken(c.at, prev.seg)), far: at + Math.max(reach, taken(c.at, c.seg)) });
    along += c.path.length;
    prev = { seg: c.seg, far: (c.fromA ? net.segB[c.seg] : net.segA[c.seg]) ?? NONE };
  }
  // The node past the last piece a cut may reach may still take some of that piece.
  if (wide && a.chain?.length && roadSegmentsAt(net, prev.far).length === 2) zones.push({ near: along - taken(prev.far, prev.seg), far: Infinity });
  let cut = Math.min(trim, share);
  // Once moved back it only goes further back, so this ends.
  let back = false;
  for (let moved = true; moved; ) {
    moved = false;
    for (const { near, far } of zones) {
      if (cut <= near + 1e-6 || cut >= far || cut <= 0) continue;
      back ||= far > share;
      cut = back ? Math.max(0, near) : far;
      moved = true;
    }
  }
  return cut;
}

/**
 * Where arms `a` and `b`, `gap` radians apart at the node, part: how far
 * along each their facing kerbs cross for the last time, and the angle they
 * cross at. As `kerbMeet` where both are straight. A curved road, or one
 * that runs on over several pieces, can turn back toward its neighbour, so
 * there the crossings are looked for along both kerbs.
 */
function cornerMeet(a: Arm, b: Arm, gap: number): { ti: number; tj: number; gap: number } | null {
  if (!armBends(a) && !armBends(b)) {
    const meet = gap < Math.PI - STRAIGHT ? kerbMeet(a, b) : null;
    return meet && { ...meet, gap };
  }
  const p = kerbLine(a, 1);
  const q = kerbLine(b, -1);
  const best = lastCrossing(p, q);
  if (!best && gap < Math.PI - STRAIGHT) {
    // Two roads still over one another as far out as a cut may go are one surface up to there.
    const i = endOver(p, b, q);
    if (i) return { ti: i.own, tj: i.other, gap: Math.PI };
    const j = endOver(q, a, p);
    if (j) return { ti: j.other, tj: j.own, gap: Math.PI };
  }
  if (!best) {
    // Kerbs that never cross past the node meet behind it, if at all, on the lines they leave it on.
    const meet = gap < Math.PI - STRAIGHT ? kerbMeet({ ...a, path: a.path, chain: undefined }, { ...b, chain: undefined }) : null;
    return meet && (meet.ti < 0 || meet.tj < 0) ? { ...meet, gap } : null;
  }
  const d = armKerb(a, best.ti, 1);
  const e = armKerb(b, best.tj, -1);
  const angle = Math.acos(Math.max(-1, Math.min(1, d.dx * e.dx + d.dz * e.dz)));
  return { ...best, gap: Math.max(LEAST_CORNER, angle) };
}

/** Where two kerbs cross for the last time, as distances along each, or null where they do not. */
function lastCrossing(p: readonly KerbPoint[], q: readonly KerbPoint[]): { ti: number; tj: number } | null {
  let best: { ti: number; tj: number } | null = null;
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const c of q) {
    x0 = Math.min(x0, c.x);
    x1 = Math.max(x1, c.x);
    z0 = Math.min(z0, c.z);
    z1 = Math.max(z1, c.z);
  }
  for (let i = p.length - 1; i > 0 && !best; i--) {
    const p0 = p[i - 1] as KerbPoint;
    const p1 = p[i] as KerbPoint;
    // Most of one kerb lies clear of all of the other.
    if (Math.max(p0.x, p1.x) < x0 || Math.min(p0.x, p1.x) > x1 || Math.max(p0.z, p1.z) < z0 || Math.min(p0.z, p1.z) > z1) continue;
    const ex = p1.x - p0.x;
    const ez = p1.z - p0.z;
    for (let j = q.length - 1; j > 0; j--) {
      const q0 = q[j - 1] as KerbPoint;
      const q1 = q[j] as KerbPoint;
      const fx = q1.x - q0.x;
      const fz = q1.z - q0.z;
      const det = ex * fz - ez * fx;
      if (Math.abs(det) < 1e-12) continue;
      const gx = q0.x - p0.x;
      const gz = q0.z - p0.z;
      const u = (gx * fz - gz * fx) / det;
      const v = (gx * ez - gz * ex) / det;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      best = { ti: p0.t + (p1.t - p0.t) * u, tj: q0.t + (q1.t - q0.t) * v };
      break;
    }
  }
  return best;
}

/** The least angle, radians, a corner's arc is sized for: kerbs that part nearly along each other give up `corners.maxCut` at most anyway. */
const LEAST_CORNER = 0.1;

/** Where the last point of one road's kerb `line` lies on road `on`, whose facing kerb is `kerb`: how far along each that is. Null when it lies off it. */
function endOver(line: readonly KerbPoint[], on: Arm, kerb: readonly KerbPoint[]): { own: number; other: number } | null {
  const end = line[line.length - 1] as KerbPoint;
  let near = kerb[0] as KerbPoint;
  // On a straight road the kerb is its two ends.
  if (!armBends(on)) {
    const s = armKerb(on, 0, 0);
    const t = (end.x - s.x) * on.dx + (end.z - s.z) * on.dz;
    return t >= 0 && t <= (kerb[kerb.length - 1] as KerbPoint).t && Math.abs((end.x - s.x) * -on.dz + (end.z - s.z) * on.dx) < on.half ? { own: end.t, other: t } : null;
  }
  for (const p of kerb) if (Math.hypot(p.x - end.x, p.z - end.z) < Math.hypot(near.x - end.x, near.z - end.z)) near = p;
  // `kerb` is the right one of the road after `line`'s, or the left one of the road before it.
  const c = armKerb(on, near.t, 0);
  const across = Math.abs((end.x - c.x) * -c.dz + (end.z - c.z) * c.dx);
  const along = Math.abs((end.x - c.x) * c.dx + (end.z - c.z) * c.dz);
  return across < on.half && along <= KERB_RUN_STEP ? { own: end.t, other: near.t } : null;
}

interface KerbPoint {
  t: number;
  x: number;
  z: number;
}

/** Points along arm `a`'s kerb on `side`, from the node as far as a junction may cut it back. */
function kerbLine(a: Arm, side: number): KerbPoint[] {
  const length = (a.chain ?? []).reduce((sum, c) => sum + c.path.length, a.length);
  const cap = Math.min(ROADS.maxTrim, length);
  const steps = armBends(a) ? Math.max(1, Math.ceil(cap / KERB_RUN_STEP)) : 1;
  const out: KerbPoint[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = (cap * k) / steps;
    const p = armKerb(a, t, side);
    out.push({ t, x: p.x, z: p.z });
  }
  return out;
}

/** Where a cut `into` metres past the end of an arm's own piece lies on the pieces in its `chain`. */
function carriedOn(chain: readonly Link[], into: number): Carried | undefined {
  let left = into;
  if (into < -1e-6) return undefined;
  for (const [k, c] of chain.entries()) {
    // A cut at the very end of a piece takes the node there with it.
    if (left < c.path.length - 1e-6 || k === chain.length - 1) {
      return { next: c.seg, beyond: Math.max(0, Math.min(left, c.path.length)), plain: c.at, ...(k > 0 ? { over: chain.slice(0, k).map((q) => q.seg) } : {}) };
    }
    left -= c.path.length;
  }
  return undefined;
}

/** The cut junction `j` carries past the plain node at the end of road `seg`, whether a gore's or a corner's. */
function carriedFrom(j: Junction | null, seg: number): Carried | undefined {
  if (!j) return undefined;
  const own = j.carried?.[j.segs.indexOf(seg)];
  if (own) return own;
  const g = j.gores?.find((q) => q.next !== undefined && j.segs[q.branch] === seg);
  return g?.next === undefined ? undefined : { next: g.next, beyond: g.beyond ?? 0, plain: g.plain ?? NONE, ...(g.over ? { over: g.over } : {}) };
}

/** How much of road `seg` and the pieces after it junction `j` takes in all. */
function cutAlong(net: RoadNet, j: Junction, seg: number): number {
  const c = carriedFrom(j, seg);
  let cut = trimAt(j, seg) + (c?.beyond ?? 0);
  for (const q of c?.over ?? []) cut += segPath(net, q).length;
  return cut;
}

/** The piece of road junction `j`'s cut on its road `i` lies on: the road itself, or one after it where the cut runs on past its end. `trim` is how far along it the cut lies from its end nearer the junction, which is its node A with `fromA`. */
function cutPiece(net: RoadNet, j: Junction, i: number): { seg: number; f: SegPath; fromA: boolean; trim: number } {
  const c = j.carried?.[i];
  const seg = c ? c.next : (j.segs[i] ?? 0);
  return { seg, f: segPath(net, seg), fromA: net.segA[seg] === (c ? c.plain : j.node), trim: c ? c.beyond : (j.trims[i] ?? 0) };
}

/** Angle from arm `i` round to arm `j`, in (0, 2pi]. */
function gapAngle(i: Arm, j: Arm): number {
  let g = j.angle - i.angle;
  while (g <= 0) g += 2 * Math.PI;
  return g;
}

/** Near 180 degrees, two kerbs are one straight line and need no corner. */
const STRAIGHT = 1e-4;

/** The junction at `node`, or null if fewer than two roads meet there. `known` gives the ones already worked out, where the caller keeps them: a node a junction's cut may run past asks for that junction. */
export function junctionAt(net: RoadNet, node: number, known?: (node: number) => Junction | null): Junction | null {
  const arms = armsAt(net, node);
  if (arms.length < 2) return null;
  const x = net.nodeX[node] ?? 0;
  const z = net.nodeZ[node] ?? 0;
  if (carryNode(net, node) || plainNode(net, node, ROADS.gores.chainBend)) {
    const carried = carriedCut(net, node, x, z, arms, carrying || asking ? undefined : known);
    if (carried) return carried;
  }
  const joined = arms.length > 2 && !asking ? joinedAt(net, node, arms) : null;
  if (joined) return joined;
  const stub = arms.length > 2 ? arms.findIndex((a) => arms.some((b) => liesUnder(net, a, b))) : -1;
  if (stub < 0) return ownJunction(net, node, x, z, arms);
  // The rest meet as if it were not there; it is cut back all the way, last among the roads.
  const under = arms[stub] as Arm;
  const j = ownJunction(net, node, x, z, arms.filter((a) => a !== under));
  return { ...j, segs: [...j.segs, under.seg], trims: [...j.trims, under.length] };
}

/** Junctions with a road this long between them, metres, never need drawing as one. */
const CLOSE = 90;

/** The least of a road between two junctions, metres, that is worth drawing: less is a scrap of lane line in the middle of a crossing. */
const SCRAP = 4;

/** Where a road between two junctions closes a loop with others too short to draw, the least of it, metres, that is drawn on its own. */
const SLIVER = 12;

/** Most junctions drawn as one. A tighter knot than this keeps to one each. */
const MOST_JOINED = 6;

/** Where a road leads, past nodes between two roads. */
interface Way {
  far: number;
  last: number;
  length: number;
}

/** How far each road at `node` must be cut back for its corners (`cornerNeeds`), or null where the node is never drawn with another as one. */
interface Crowded {
  /** Its roads, each with the pieces after its own (`runOn`). */
  arms: Arm[];
  runs: (Run | null)[];
  /** Where each road leads: how far along it the next junction is, which one, and by which piece it gets there. */
  ways: Way[];
  gaps: number[];
  needs: number[];
}

function crowdedAt(net: RoadNet, node: number, seen: Map<number, Crowded | null>): Crowded | null {
  let c = seen.get(node);
  if (c === undefined) seen.set(node, (c = crowding(net, node)));
  return c;
}

function crowding(net: RoadNet, node: number): Crowded | null {
  const arms = armsAt(net, node);
  if (arms.length < 3) return null;
  const level = (a: Arm) => (a.fromA ? net.segLevelA[a.seg] : net.segLevelB[a.seg]) ?? LEVEL_GROUND;
  const at = level(arms[0] as Arm);
  if (isSpanLevel(at) || at === LEVEL_TUNNEL || arms.some((a) => level(a) !== at || isRingSeg(net, a.seg))) return null;
  if (goreJunction(net, node, net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0, arms)) return null;
  if (arms.some((a) => arms.some((b) => liesUnder(net, a, b)))) return null;
  const runs = arms.map((a) => runOn(net, node, a));
  const run = arms.map((a, i) => runs[i]?.arm ?? a);
  const gaps = arms.map((a, i) => gapAngle(a, arms[(i + 1) % arms.length] as Arm));
  const ways = arms.map((a, i): Way => {
    const r = runs[i];
    return r ? { far: r.end, last: r.last, length: r.length } : { far: a.far, last: a.seg, length: a.length };
  });
  return { arms: run, runs, ways, gaps, needs: cornerNeeds(run, cornerMeets(run, gaps)) };
}

/** Whether the junctions at the ends of road `i` of `node` want more of it than there is, so they are drawn as one. */
function tooClose(net: RoadNet, node: number, i: number, seen: Map<number, Crowded | null>, spare = SCRAP): boolean {
  const here = crowdedAt(net, node, seen);
  const way = here?.ways[i];
  if (!way || way.length >= CLOSE || way.far === node || net.segLevelA[way.last] !== net.segLevelB[way.last]) return false;
  const seg = here.arms[i]?.seg ?? NONE;
  if (net.segLevelA[seg] !== net.segLevelB[seg]) return false;
  const there = crowdedAt(net, way.far, seen);
  const back = there ? wayBack(there, node, seg) : -1;
  return back >= 0 && (here.needs[i] ?? 0) + (there?.needs[back] ?? 0) + spare > way.length;
}

/** Whether the corners either side of road `a` at `node` and at the next junction along it come near each other: a quick look, which most junctions end at. */
function nearAnother(net: RoadNet, node: number, arms: readonly Arm[], a: Arm): boolean {
  if (a.length >= CLOSE) return false;
  let [at, last, length] = [a.far, a.seg, a.length];
  // As far as `runOn` goes.
  while (length < CLOSE && at !== node && net.segLevelA[last] === net.segLevelB[last] && carryNode(net, at)) {
    const seg = roadSegmentsAt(net, at).find((s) => s !== last);
    if (seg === undefined) return false;
    length += segPath(net, seg).length;
    at = (net.segA[seg] === at ? net.segB[seg] : net.segA[seg]) ?? NONE;
    last = seg;
  }
  if (length >= CLOSE || at === node || roadSegmentsAt(net, at).length < 3) return false;
  const here = needBeside(net, node, arms, a.seg);
  return here + SLIVER + ROADS.maxTrim > length && here + SLIVER + needBeside(net, at, armsAt(net, at), last) > length;
}

/** How far the corners either side of road `seg` need it cut back: `needAt`, without the other corners. */
function needBeside(net: RoadNet, node: number, arms: readonly Arm[], seg: number): number {
  const i = arms.findIndex((a) => a.seg === seg);
  const k = arms.length;
  const three = [arms[(i + k - 1) % k] as Arm, arms[i] as Arm, arms[(i + 1) % k] as Arm];
  const run = three.map((a) => runOn(net, node, a)?.arm ?? a) as [Arm, Arm, Arm];
  const gap = (n: 0 | 1) => gapAngle(three[n] as Arm, three[n + 1] as Arm);
  return cornerNeeds(run, [cornerMeet(run[0], run[1], gap(0)), cornerMeet(run[1], run[2], gap(1)), null])[1] ?? 0;
}

/** The road at `there` that leads to `node`, where it arrives by piece `seg`, or -1. */
function wayBack(there: Crowded, node: number, seg: number): number {
  return there.ways.findIndex((w) => w.far === node && w.last === seg);
}

/** Whether the junctions at the ends of road `i` of `node` are drawn as one: they are too close, or nearly so with a third that is too close to either. */
function joins(net: RoadNet, node: number, i: number, seen: Map<number, Crowded | null>): boolean {
  if (tooClose(net, node, i, seen)) return true;
  if (!tooClose(net, node, i, seen, SLIVER)) return false;
  const here = crowdedAt(net, node, seen)?.ways ?? [];
  const far = here[i]?.far ?? NONE;
  const there = crowdedAt(net, far, seen)?.ways ?? [];
  return here.some((w, k) => {
    if (w.far === far || !tooClose(net, node, k, seen, SLIVER)) return false;
    return there.some((q, m) => q.far === w.far && tooClose(net, far, m, seen, SLIVER) && (tooClose(net, node, k, seen) || tooClose(net, far, m, seen)));
  });
}

/** The nodes whose junctions may be drawn as one with any of `changed`, now or before the change. */
function closeAround(net: RoadNet, changed: ReadonlySet<number>): Set<number> {
  const out = new Set<number>();
  const seen = new Map<number, Crowded | null>();
  let frontier = [...changed];
  for (let hop = 0; hop < MOST_JOINED && frontier.length > 0; hop++) {
    const next: number[] = [];
    for (const node of frontier) {
      for (const [i, a] of armsAt(net, node).entries()) {
        const r = a.length < CLOSE ? runOn(net, node, a) : null;
        const [length, far] = r ? [r.length, r.end] : [a.length, a.far];
        if (length >= CLOSE || changed.has(far) || out.has(far) || roadSegmentsAt(net, far).length < 3) continue;
        // Between two nodes that did not change, nothing did.
        if (!changed.has(node) && !tooClose(net, node, i, seen, SLIVER)) continue;
        out.add(far);
        next.push(far);
      }
    }
    frontier = next;
  }
  return out;
}

/** A place in plan. */
interface Spot {
  x: number;
  z: number;
}

/** The way from one road that leads away from junctions drawn as one to the next round them: along the sides of the roads between them it passes, each from its start on that way. */
interface Turn {
  from: { node: number; i: number };
  to: { node: number; i: number };
  walls: { arm: Arm; back: Arm; length: number; gap: number }[];
  /** The angle at the last node, from the last of `walls` or from the first road, to the second road. */
  gap: number;
}

/** A corner between two kerbs, the left of one road and the right of the next: how far along each it lies, and how much more its arc takes. `meet` is null where they do not meet. */
interface Corner {
  a: Arm;
  b: Arm;
  meet: Meet;
  cut: number;
  gap: number;
  /** The length of the road between two of the junctions that `a` or `b` is, if either is. */
  lengthA?: number;
  lengthB?: number;
  /** Whether it is one on past the roads between, so it may lie behind the node of either. */
  past?: boolean;
}

/**
 * The junction at `node` where it and others are too close for the corners
 * of each (`tooClose`): all of them drawn as one, by the one with the
 * lowest id, with one outline round the roads that lead away. Null where it
 * is on its own, or where they have no such outline.
 */
function joinedAt(net: RoadNet, node: number, arms: readonly Arm[]): Junction | null {
  if (!arms.some((a) => nearAnother(net, node, arms, a))) return null;
  const seen = new Map<number, Crowded | null>();
  if (!crowdedAt(net, node, seen)?.ways.some((_, i) => joins(net, node, i, seen))) return null;
  const at = (n: number) => crowdedAt(net, n, seen) as Crowded;
  const inner = (n: number, i: number) => members.includes(at(n).ways[i]?.far ?? NONE) && joins(net, n, i, seen);
  const members = [node];
  for (let k = 0; k < members.length; k++) {
    const n = members[k] ?? NONE;
    for (const [i, w] of at(n).ways.entries()) if (!members.includes(w.far) && joins(net, n, i, seen)) members.push(w.far);
    if (members.length > MOST_JOINED) return null;
  }
  members.sort((p, q) => p - q);
  // Round the outside, from each road that leads away to the next.
  const turns: Turn[] = [];
  const total = members.reduce((sum, n) => sum + at(n).arms.filter((_, i) => !inner(n, i)).length, 0);
  let from: Turn["from"] | undefined;
  for (const n of members) {
    const i = at(n).arms.findIndex((_, i) => !inner(n, i));
    if (i >= 0) {
      from = { node: n, i };
      break;
    }
  }
  if (!from) return null;
  const first = from;
  do {
    let n: number = from.node;
    let i: number = from.i;
    const walls: Turn["walls"] = [];
    for (;;) {
      const here = at(n);
      const gap = here.gaps[i] ?? 0;
      i = (i + 1) % here.arms.length;
      const a = here.arms[i] as Arm;
      const way = here.ways[i] as Way;
      if (!inner(n, i)) {
        turns.push({ from, to: { node: n, i }, walls, gap });
        from = { node: n, i };
        break;
      }
      if (walls.length > 2 * MOST_JOINED) return null;
      const far = at(way.far);
      const back = wayBack(far, n, a.seg);
      walls.push({ arm: a, back: far.arms[back] as Arm, length: way.length, gap });
      n = way.far;
      i = back;
    }
  } while ((from.node !== first.node || from.i !== first.i) && turns.length <= total);
  // Roads inside a loop of them are not on the way round.
  if (turns.length !== total) return null;

  const arm = (r: Turn["from"]) => at(r.node).arms[r.i] as Arm;
  // How far road `r` runs straight on behind its node, along one between the junctions.
  const behind = (r: Turn["from"]) => {
    const a = at(r.node).arms[r.i] as Arm;
    const b = at(r.node).arms.find((q, i) => inner(r.node, i) && !q.chain && Math.abs(q.half - a.half) < 0.01 && q.dx * a.dx + q.dz * a.dz < -0.999);
    return b?.length ?? 0;
  };
  const corners = turns.map((t) => cornersOf(arm(t.from), t, arm(t.to), behind(t.from), behind(t.to)));
  // How far each road is cut back: for the corner either side of it, or what the junction at its other end leaves.
  const n = turns.length;
  const trims = turns.map((t, i) => {
    const a = arm(t.from);
    const before = corners[(i + n - 1) % n] as Corner[];
    const need = Math.max(0, reachOf((corners[i] as Corner[])[0] as Corner, true), reachOf(before[before.length - 1] as Corner, false));
    const own = at(t.from.node).needs[t.from.i] ?? 0;
    const run = at(t.from.node).runs[t.from.i];
    let share = run ? partOf(net, need, own, run.length, run.end, run.last, seen) : partOf(net, need, own, a.length, a.far, a.seg, seen);
    // Another junction's cut may come past the end of a road too long for this one's to.
    const past = run ? null : runOn(net, t.from.node, a, true);
    if (past) share = Math.min(share, partOf(net, need, own, past.length, past.end, past.last, seen));
    share = Math.min(share, ROADS.maxTrim);
    return a.chain ? clearOfJoints(net, a, need, share, need > own) : Math.min(need, share);
  });

  // From the right edge of each road's cut to the left edge of the next one's, without the loops a turn makes where two of the roads overlap.
  const ways = turns.map((t, i) => {
    const [a, b] = [arm(t.from), arm(t.to)];
    const [cut, next] = [trims[i] ?? 0, trims[(i + 1) % n] ?? 0];
    const way: Spot[] = [armKerb(a, cut, -1), armKerb(a, cut, 1)];
    outlineTurn(way, corners[i] as Corner[], cut, next);
    way.push(armKerb(b, next, -1), armKerb(b, next, 1));
    return unlooped(way);
  });
  const ring: number[] = [];
  const cuts: [number, number][] = [];
  for (const way of ways) {
    const start = ring.length / 2;
    for (const p of way) if (ring.length < 2 || Math.hypot((ring[ring.length - 2] ?? 0) - p.x, (ring[ring.length - 1] ?? 0) - p.z) >= 1e-4) ring.push(p.x, p.z);
    cuts.push([Math.max(0, Math.min(start, ring.length / 2 - 1)), ring.length / 2 - 1]);
  }
  if (crossesItself(ring)) return null;
  const kerbs = cuts.map(([from, to]) => ringSlice(ring, from, to));

  let widest = (at(node).arms[0] as Arm).type;
  for (const m of members) for (const a of at(m).arms) if (a.type.width > widest.width) widest = a.type;
  const drawn = members.map((m): Junction => {
    const { arms } = at(m);
    const all = arms.map((a, i) => {
      const turn = turns.findIndex((t) => t.from.node === m && t.from.i === i);
      return turn < 0 ? (at(m).ways[i]?.length ?? a.length) / 2 : (trims[turn] ?? 0);
    });
    const carried = arms.map((a, i) => (a.chain ? carriedOn(a.chain, (all[i] ?? 0) - a.length) : undefined));
    return {
      node: m,
      x: net.nodeX[m] ?? 0,
      z: net.nodeZ[m] ?? 0,
      segs: arms.map((a) => a.seg),
      trims: arms.map((a, i) => Math.min(all[i] ?? 0, a.length)),
      ring: [],
      type: widest,
      kerbs: arms.map(() => []),
      partOf: { lead: members[0] ?? m, inner: arms.map((_, i) => inner(m, i)) },
      ...(carried.some((c) => c) ? { carried } : {}),
    };
  });
  const own = drawn[members.indexOf(node)] as Junction;
  if (node !== members[0]) return own;
  const roads = turns.map((t) => ({ member: members.indexOf(t.from.node), road: t.from.i }));
  return { ...own, ring, kerbs, joined: { members: drawn, roads } };
}

/**
 * How much of a road `length` metres long, to the junction at `end` by its
 * piece `last`, junctions drawn as one may take where they want `need`. The
 * junction at `end` reckons with `own`, what the one the road starts from
 * would need alone, so that is what this one keeps where the two want more
 * than there is. Where the other is drawn as one with more junctions too,
 * and may want more in the same way, each gets half of what neither needs.
 */
function partOf(net: RoadNet, need: number, own: number, length: number, end: number, last: number, seen: Map<number, Crowded | null>): number {
  const arms = armsAt(net, end);
  if (net.segLevelA[last] !== net.segLevelB[last]) return arms.length > 1 ? length / 2 : length;
  const share = fairShare(net, length, end, last);
  if (need <= own || arms.length < 2) return share;
  const theirs = arms.length > 2 ? needAt(net, end, arms, last) : ownCut(net, end, last);
  if (own + theirs < length && crowdedAt(net, end, seen)?.ways.some((_, i) => joins(net, end, i, seen))) return Math.min(share, own + (length - own - theirs) / 2);
  if (theirs > length / 2) return Math.min(share, Math.max(Math.min(own, length / 2), length - theirs));
  return share;
}

/** How much of its road corner `c` takes: of the one before it, or of the one after. */
function reachOf(c: Corner, before: boolean): number {
  if (c.meet) return c.past ? (before ? c.meet.ti : c.meet.tj) + c.cut : Math.max(0, before ? c.meet.ti : c.meet.tj) + c.cut;
  const f = flareBetween(c, ROADS.maxTrim, ROADS.maxTrim);
  return f && f.arm === (before ? c.a : c.b) ? f.from + f.out * FLARE_ROOM : 0;
}

function flareBetween(c: Corner, before: number, after: number): Flare | undefined {
  return c.a.half > c.b.half ? flareOf(c.b, -1, c.a, 1, after) : flareOf(c.a, 1, c.b, -1, before);
}

/** The corners on the way of turn `t` from road `a` to road `b`: one, where the two overlap out past the roads between their nodes, or one at each node passed. */
function cornersOf(a: Arm, t: Turn, b: Arm, behindA: number, behindB: number): Corner[] {
  const corner = (p: Arm, q: Arm, gap: number): Corner => {
    const meet = cornerMeet(p, q, gap);
    return { a: p, b: q, meet, gap, cut: meet && meet.ti >= 0 && meet.tj >= 0 ? cornerCut(p, q, meet.gap) : 0 };
  };
  if (t.walls.length === 0) return [corner(a, b, t.gap)];
  const past = (backA: number, backB: number): Corner[] | null => {
    const from = (r: Arm, side: number, back: number) => {
      const { x, z } = armKerb(r, -back, side);
      return back > 0 ? [{ t: -back, x, z }, ...kerbLine(r, side)] : kerbLine(r, side);
    };
    const cross = lastCrossing(from(a, 1, backA), from(b, -1, backB));
    if (!cross) return null;
    const d = armKerb(a, cross.ti, 1);
    const e = armKerb(b, cross.tj, -1);
    const gap = Math.max(LEAST_CORNER, Math.acos(Math.max(-1, Math.min(1, d.dx * e.dx + d.dz * e.dz))));
    return [{ a, b, meet: { ...cross, gap }, gap, cut: cornerCut(a, b, gap), past: true }];
  };
  const direct = past(0, 0);
  if (direct) return direct;
  const out: Corner[] = [];
  let on = a;
  for (const w of t.walls) {
    out.push({ ...corner(on, w.arm, w.gap), lengthA: t.walls[out.length - 1]?.length ?? 0, lengthB: w.length });
    on = w.back;
  }
  out.push({ ...corner(on, b, t.gap), lengthA: t.walls[out.length - 1]?.length ?? 0 });
  // Where a corner lies under the first road or the last as it runs on behind its node, the two meet past the roads between.
  const under = (r: Arm, back: number, p: Spot) => {
    const o = armKerb(r, 0, 0);
    const [x, z] = [p.x - o.x, p.z - o.z];
    const along = x * r.dx + z * r.dz;
    return back > 0 && along <= 0 && along >= -back && Math.abs(x * r.nx + z * r.nz) < r.half;
  };
  const spots = out.map((c) => armKerb(c.b, Math.max(0, c.meet?.tj ?? 0), -1));
  if (spots.slice(1).some((p) => under(a, behindA, p)) || spots.slice(0, -1).some((p) => under(b, behindB, p))) {
    const over = past(behindA, behindB);
    if (over) return over;
  }
  // The corners at either end of a road between them share its side.
  for (const [k, w] of t.walls.entries()) {
    const [c, d] = [out[k] as Corner, out[k + 1] as Corner];
    const room = w.length - Math.max(0, c.meet?.tj ?? 0) - Math.max(0, d.meet?.ti ?? 0);
    const want = c.cut + d.cut;
    if (want <= room || want <= 0) continue;
    const scale = Math.max(0, room) / want;
    c.cut *= scale;
    d.cut *= scale;
  }
  return out;
}

/** Adds to `way` the outline round `corners`, from the first one's first road, cut back `cut0`, to the last one's second road, cut back `cut1`; the edges of the two cuts are left out. */
function outlineTurn(way: Spot[], corners: readonly Corner[], cut0: number, cut1: number): void {
  const push = (p: Spot) => way.push(p);
  /** Along arm `a`'s kerb where it bends, between two distances. */
  const run = (a: Arm, from: number, to: number, side: number) => {
    if (!armBends(a)) return;
    const pts: number[] = [];
    kerbRun(pts, a, from, to, side);
    for (let k = 0; k < pts.length; k += 2) push({ x: pts[k] ?? 0, z: pts[k + 1] ?? 0 });
  };
  // How far along the road it is on the outline has got, from that road's own node.
  let gone = cut0;
  for (const [k, c] of corners.entries()) {
    const start = k === 0;
    const end = k === corners.length - 1;
    // The road before is walked toward this corner's node, from its far end where it lies between two of them.
    const from = start ? gone : (c.lengthA ?? 0) - gone;
    const next = corners[k + 1];
    // A flare on a road between two of them leaves the next corner its room.
    const limit = end ? cut1 : (c.lengthB ?? 0);
    const free = next ? Math.max(0, limit - Math.max(0, next.meet?.ti ?? 0) - next.cut) : limit;
    const { meet } = c;
    if (meet && (c.past || (meet.ti >= 0 && meet.tj >= 0))) {
      if (meet.ti > from + 1e-6 || meet.tj > limit + 1e-6) {
        // No room for it: straight across from one road to the next.
        if (!end) push(armKerb(c.b, Math.min(meet.tj, limit), -1));
        gone = Math.min(meet.tj, limit);
        continue;
      }
      const ta = Math.min(from, meet.ti + c.cut);
      const tb = Math.min(limit, meet.tj + c.cut);
      run(c.a, from, ta, 1);
      const [p, q] = [armKerb(c.a, ta, 1), armKerb(c.b, tb, -1)];
      const sharp = armKerb(c.a, meet.ti, 1);
      push(p);
      const pts: number[] = [];
      if (c.cut > 1e-3) roundCorner(pts, p, q, armBends(c.a) || armBends(c.b) ? (tangentMeet(p, q) ?? sharp) : sharp);
      for (let i = 0; i < pts.length; i += 2) push({ x: pts[i] ?? 0, z: pts[i + 1] ?? 0 });
      push(q);
      gone = tb;
    } else {
      const flare = flareBetween(c, from, free);
      const point = c.gap > Math.PI + STRAIGHT ? mitreOf(c) : null;
      if (flare) {
        const pts: number[] = [];
        if (flare.arm === c.a) run(c.a, from, flare.to, 1);
        else run(c.a, from, 0, 1);
        if (flare.arm === c.b) push(armKerb(c.a, 0, 1));
        flareRun(pts, flare, flare.arm === c.a ? 1 : -1, flare.arm === c.a);
        for (let i = 0; i < pts.length; i += 2) push({ x: pts[i] ?? 0, z: pts[i + 1] ?? 0 });
        if (flare.arm === c.a) push(armKerb(c.b, 0, -1));
        gone = flare.arm === c.b ? flare.to : 0;
      } else {
        run(c.a, from, 0, 1);
        if (point) push(point);
        else {
          push(armKerb(c.a, 0, 1));
          push(armKerb(c.b, 0, -1));
        }
        gone = 0;
      }
    }
    if (end) run(c.b, gone, cut1, -1);
  }
}

/** Where the kerbs round the outside of corner `c` meet, behind the node, unless that is too far out. */
function mitreOf(c: Corner): { x: number; z: number } | null {
  const meet = kerbMeet({ ...c.a, chain: undefined }, { ...c.b, chain: undefined });
  if (!meet || meet.ti > 0 || meet.tj > 0) return null;
  const p = armKerb(c.a, meet.ti, 1);
  const o = armKerb(c.a, 0, 0);
  return Math.hypot(p.x - o.x, p.z - o.z) <= ROADS.miterLimit * Math.max(c.a.half, c.b.half) ? p : null;
}

/**
 * `way`, from the right edge of one road's cut past its left edge to the
 * next road's cut, right edge and left, with each loop it makes across
 * itself cut off at the crossing. The outermost points are left out.
 */
function unlooped(way: readonly Spot[]): Spot[] {
  const pts = way.filter((p, i) => i === 0 || Math.hypot(p.x - (way[i - 1] as Spot).x, p.z - (way[i - 1] as Spot).z) > 1e-4);
  for (let i = 0; i + 2 < pts.length; i++) {
    for (let j = pts.length - 2; j > i + 1; j--) {
      const p = piecesCross(pts[i] as Spot, pts[i + 1] as Spot, pts[j] as Spot, pts[j + 1] as Spot);
      if (!p) continue;
      pts.splice(i + 1, j - i, p);
      break;
    }
  }
  return pts.slice(1, -1);
}

/** Where the pieces `a` to `b` and `c` to `d` cross, or null. */
function piecesCross(a: Spot, b: Spot, c: Spot, d: Spot): Spot | null {
  const [ux, uz, vx, vz] = [b.x - a.x, b.z - a.z, d.x - c.x, d.z - c.z];
  const cross = ux * vz - uz * vx;
  if (Math.abs(cross) < 1e-9) return null;
  const s = ((c.x - a.x) * vz - (c.z - a.z) * vx) / cross;
  const t = ((c.x - a.x) * uz - (c.z - a.z) * ux) / cross;
  return s >= 0 && s <= 1 && t >= 0 && t <= 1 ? { x: a.x + ux * s, z: a.z + uz * s } : null;
}

/** Whether (x, z) lies inside polygon `ring`. */
function insideRing(ring: readonly number[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, k = ring.length - 2; i < ring.length; k = i, i += 2) {
    const [ax, az, bx, bz] = [ring[k] ?? 0, ring[k + 1] ?? 0, ring[i] ?? 0, ring[i + 1] ?? 0];
    if (az > z !== bz > z && x < ax + ((bx - ax) * (z - az)) / (bz - az)) inside = !inside;
  }
  return inside;
}

/** Whether polygon `ring` crosses itself. */
function crossesItself(ring: readonly number[]): boolean {
  const n = ring.length / 2;
  const at = (k: number) => [ring[(k % n) * 2] ?? 0, ring[(k % n) * 2 + 1] ?? 0] as const;
  const side = (p: readonly [number, number], q: readonly [number, number], r: readonly [number, number]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < n; i++) {
    const [a, b] = [at(i), at(i + 1)];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [c, d] = [at(j), at(j + 1)];
      if (side(a, b, c) * side(a, b, d) < -1e-6 && side(c, d, a) * side(c, d, b) < -1e-6) return true;
    }
  }
  return false;
}

/** Whether arm `a` is a dead end that never comes out from road `b`, as a stub left where a ramp was taken away: there is nothing of it to draw. */
function liesUnder(net: RoadNet, a: Arm, b: Arm): boolean {
  if (a === b || roadSegmentsAt(net, a.far).length > 1 || a.half > b.half || a.length > b.length || net.segLevelA[a.seg] !== net.segLevelB[a.seg]) return false;
  // The two leave the node together, and its far end is still on the other.
  return a.dx * b.dx + a.dz * b.dz > 0 && endOver([{ t: a.length, ...armKerb(a, a.length, 0) }], b, kerbLine(b, 1)) !== null;
}

/** What is drawn at `node`, where two roads meet, when no other junction's cut runs past it. It looks at nothing past the two roads' ends, so a junction there may ask it. */
function betweenTwo(net: RoadNet, node: number): Junction | null {
  const arms = armsAt(net, node);
  if (arms.length !== 2) return null;
  const outer = between;
  between = true;
  try {
    return ownJunction(net, node, net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0, arms);
  } finally {
    between = outer;
  }
}

/** Set while `betweenTwo` works out a node, which asks nothing of the one after it. */
let between = false;

/** The junction at `node` where `atNode` meet, leaving aside a cut another junction carries past it. */
function ownJunction(net: RoadNet, node: number, x: number, z: number, atNode: Arm[]): Junction {
  let arms = atNode;
  const k = arms.length;
  const trims = arms.map(() => 0);
  const gaps = arms.map((a, i) => gapAngle(a, arms[(i + 1) % k] as Arm));
  const at = (a: Arm, t: number) =>
    armBends(a) ? armKerb(a, t, 1) : { x: x + a.dx * t + a.nx * a.half, z: z + a.dz * t + a.nz * a.half };

  // First the corners under 180 degrees, which set how far each road is cut back.
  const corners: ({ x: number; z: number } | "bevel" | null)[] = arms.map(() => null);
  // Corners whose kerbs turn through an arc rather than meet at a point,
  // and how far along each kerb the arc's ends lie: before the cut, when
  // another corner cuts the road back further.
  const rounded = arms.map(() => false);
  const arcFrom = arms.map(() => 0);
  const arcTo = arms.map(() => 0);
  const taper = taperArms(net, arms, gaps);
  if (taper) return taperJunction(node, x, z, arms, taper);
  const gored = goreJunction(net, node, x, z, arms);
  if (gored) return gored;
  const shares = new Map<number, number>();
  const chained = chainedArms(net, node, arms, gaps, shares);
  arms = chained.arms;
  // Only where a road bends or runs on over pieces of itself may kerbs over 180 degrees apart at the node meet past it.
  const parts = chained.meets ?? cornerMeets(arms, gaps);
  const meets = arms.map((a, i) => parts[i] ?? ((gaps[i] ?? 0) > Math.PI + STRAIGHT ? kerbMeet({ ...a, chain: undefined }, { ...(arms[(i + 1) % k] as Arm), chain: undefined }) : null));
  for (let i = 0; i < k; i++) {
    const meet = parts[i];
    const eased = flareRoom(arms, i, parts[i]);
    if (eased) trims[eased.arm] = Math.max(trims[eased.arm] ?? 0, eased.room);
    if (!meet) continue;
    const gap = meet.gap;
    if ((meet.ti < 0 && meet.tj < 0) || meet.ti > ROADS.maxTrim || meet.tj > ROADS.maxTrim) continue;
    const a = arms[i] as Arm;
    const b = arms[(i + 1) % k] as Arm;
    // Room for the arc: each kerb gives up the arc's tangent length past the sharp corner.
    let cut = 0;
    if (meet.ti >= 0 && meet.tj >= 0) {
      cut = cornerCut(a, b, gap);
      rounded[i] = cut > 1e-3;
      arcFrom[i] = meet.ti + cut;
      arcTo[i] = meet.tj + cut;
    }
    trims[i] = Math.max(trims[i] ?? 0, Math.min(ROADS.maxTrim, meet.ti + cut));
    trims[(i + 1) % k] = Math.max(trims[(i + 1) % k] ?? 0, Math.min(ROADS.maxTrim, meet.tj + cut));
    corners[i] = at(a, meet.ti);
  }
  // A short road cannot give more than half its length to each end, or all
  // of it when the far end is a dead end. A plain node at the far end cuts
  // nothing, so the road gives up to half its run on past it to the next
  // junction, or, where a gore's cut is carried past that node, what the
  // cut leaves. A road that changes level gives half as much, and keeps the
  // rest to climb in. Where that leaves a corner short of the cut, the
  // kerbs join straight across.
  for (let i = 0; i < k; i++) {
    const a = arms[i] as Arm;
    const past = shares.get(a.seg);
    if (past !== undefined) {
      trims[i] = clearOfJoints(net, a, trims[i] ?? 0, past);
      continue;
    }
    const farSegs = roadSegmentsAt(net, a.far).length;
    const plain = farSegs > 1 && plainNode(net, a.far);
    const climbs = net.segLevelA[a.seg] !== net.segLevelB[a.seg];
    const beyond = farSegs > 1 && plainNode(net, a.far, ROADS.gores.chainBend);
    const carried = !beyond ? 0 : k > 2 ? plainCut(net, a.far, a.seg) : between ? 0 : ownCut(net, a.far, a.seg);
    let share = farSegs > 1 ? a.length / 2 : a.length;
    if (carried > 0) share = (a.length - carried) / (climbs ? 2 : 1);
    // With no cut carried there, half the run on to the next junction, which may hold gores of its own.
    else if (plain && !climbs) share = Math.min(a.length, throughRun(net, a.seg, node).share);
    trims[i] = Math.min(trims[i] ?? 0, share);
    // The junction at the road's other end took this one to need no more than `needs` says (`fairShare`).
    const need = chained.needs?.[i];
    if (need === undefined || (trims[i] ?? 0) <= need + 1e-6) continue;
    const run = chained.runs?.[i];
    const [length, end, last] = run ? [run.length, run.end, run.last] : [a.length, a.far, a.seg];
    const other = armsAt(net, end);
    if (need < length / 2 && other.length > 2 && needAt(net, end, other, last) > length / 2) trims[i] = need;
  }
  // A dropped corner's curved kerbs are not traced back toward the node either.
  const dropped = arms.map(() => false);
  for (let i = 0; i < k; i++) {
    const meet = meets[i];
    if (!corners[i] || !meet) continue;
    if ((trims[i] ?? 0) < meet.ti - 1e-9 || (trims[(i + 1) % k] ?? 0) < meet.tj - 1e-9) {
      corners[i] = null;
      dropped[i] = true;
    }
  }

  const flareAt = (i: number): Flare | undefined => {
    const n = (i + 1) % k;
    const [a, b] = [arms[i] as Arm, arms[n] as Arm];
    return a.half > b.half ? flareOf(b, -1, a, 1, trims[n] ?? 0) : flareOf(a, 1, b, -1, trims[i] ?? 0);
  };
  // Then the corners over 180 degrees, round the outside. A miter point is
  // used only when it is near and lies on neither road's strip, so it fills
  // the outer corner without covering road the strips already draw.
  for (let i = 0; i < k; i++) {
    const gap = gaps[i] ?? 0;
    if (gap <= Math.PI + STRAIGHT || parts[i]) continue;
    const a = arms[i] as Arm;
    const b = arms[(i + 1) % k] as Arm;
    const meet = meets[i];
    corners[i] = "bevel";
    // A narrower road's kerb eases out to a wider one's corner rather than run on to a point.
    if (k > 2 && flareAt(i)) continue;
    if (!meet || meet.ti > (trims[i] ?? 0) || meet.tj > (trims[(i + 1) % k] ?? 0)) continue;
    const p = at(a, meet.ti);
    const reach = Math.sqrt((p.x - x) * (p.x - x) + (p.z - z) * (p.z - z));
    if (reach <= ROADS.miterLimit * Math.max(a.half, b.half)) corners[i] = p;
  }

  // A wide road's kerbs at the node can stand out past a narrow
  // neighbour's, as at a sharp fork. Every kerb corner at the node that
  // lies on no other road's strip, past its cut, goes into the polygon
  // below. A corner it falls in stays sharp, so the polygon still reaches it.
  const onStrip = (px: number, pz: number) =>
    arms.some((b, i) => {
      const t = px * b.dx + pz * b.dz;
      const o = px * b.nx + pz * b.nz;
      return t > (trims[i] ?? 0) + 1e-6 && Math.abs(o) < b.half - 1e-6;
    });
  /** The corner between arm i and the next that the ray from the node through (px, pz) passes, or -1. */
  const cornerOf = (px: number, pz: number): number => {
    const ang = Math.atan2(pz, px);
    for (let i = 0; i < k; i++) {
      let off = ang - (arms[i] as Arm).angle;
      while (off < 0) off += 2 * Math.PI;
      while (off >= 2 * Math.PI) off -= 2 * Math.PI;
      if (off > 1e-9 && off < (gaps[i] ?? 0) - 1e-9) return i;
    }
    return -1;
  };
  // Not one that would stick out between two other roads: past the road's own end there, it would be a spike of asphalt.
  const kerbCorners: [number, number][] = [];
  for (const [i, a] of arms.entries()) {
    for (const side of [1, -1]) {
      const px = a.nx * a.half * side;
      const pz = a.nz * a.half * side;
      const c = cornerOf(px, pz);
      if (!onStrip(px, pz) && (k === 2 || c < 0 || c === i || (c + 1) % k === i)) kerbCorners.push([px, pz]);
    }
  }

  // Where each road's right and left edge at its cut went into the ring, by vertex.
  const rightCut = arms.map(() => 0);
  const leftCut = arms.map(() => 0);
  // Where a wide road ends beside a narrower one round the outside of a corner.
  const flares = arms.map((_, i): Flare | undefined => {
    if (k < 3 || (corners[i] !== "bevel" && (corners[i] || parts[i] || dropped[i]))) return undefined;
    return flareAt(i);
  });
  const makeRing = (): number[] => {
    const ring: number[] = [];
    for (let i = 0; i < k; i++) {
      const a = arms[i] as Arm;
      const t = trims[i] ?? 0;
      if (armBends(a)) {
        // A curved kerb bends away from the straight line between the corner
        // and the cut, so the polygon follows it there.
        const before = (i + k - 1) % k;
        if (!dropped[before] && flares[before]?.arm !== a) kerbRun(ring, a, kerbStart(corners[before], rounded[before] ? Math.min(arcTo[before] ?? 0, t) : undefined, meets[before]?.tj), t, -1);
        // The strip's cut edge, on the curve: the same points the strip ends on.
        const right = armKerb(a, t, -1);
        const left = armKerb(a, t, 1);
        rightCut[i] = ring.length / 2;
        ring.push(right.x, right.z);
        leftCut[i] = ring.length / 2;
        ring.push(left.x, left.z);
        if (!dropped[i] && flares[i]?.arm !== a) kerbRun(ring, a, t, kerbStart(corners[i], rounded[i] ? Math.min(arcFrom[i] ?? 0, t) : undefined, meets[i]?.ti), 1);
      } else {
        rightCut[i] = ring.length / 2;
        ring.push(x + a.dx * t - a.nx * a.half, z + a.dz * t - a.nz * a.half);
        leftCut[i] = ring.length / 2;
        ring.push(x + a.dx * t + a.nx * a.half, z + a.dz * t + a.nz * a.half);
      }
      const c = corners[i];
      if (c === "bevel") {
        const b = arms[(i + 1) % k] as Arm;
        // The narrower road's kerb eases out to the wider one's corner over its cut, with no step between them.
        const flare = flares[i];
        if (flare?.arm === a) flareRun(ring, flare, 1, true);
        else ring.push(x + a.nx * a.half, z + a.nz * a.half);
        if (flare?.arm === b) flareRun(ring, flare, -1, false);
        else ring.push(x - b.nx * b.half, z - b.nz * b.half);
      } else if (c && rounded[i]) {
        const b = arms[(i + 1) % k] as Arm;
        const tb = trims[(i + 1) % k] ?? 0;
        const ta = Math.min(arcFrom[i] ?? 0, t);
        const tc = Math.min(arcTo[i] ?? 0, tb);
        const from = kerbAt(a, ta, 1, x, z);
        const to = kerbAt(b, tc, -1, x, z);
        // On a curved kerb the arc leaves along the kerb, so it bends toward where the kerbs' tangents there meet.
        const control = armBends(a) || armBends(b) ? (tangentMeet(armKerb(a, ta, 1), armKerb(b, tc, -1)) ?? c) : c;
        if (ta < t - 1e-6) ring.push(from.x, from.z);
        roundCorner(ring, from, to, control);
        if (tc < tb - 1e-6) ring.push(to.x, to.z);
      } else if (c) {
        ring.push(c.x, c.z);
      } else if (flares[i]) {
        const flare = flares[i] as Flare;
        flareRun(ring, flare, flare.arm === a ? 1 : -1, flare.arm === a);
      }
    }
    return ring;
  };
  let ring = makeRing();
  // A rounded corner that leaves a kerb corner outside stays sharp, as the
  // polygon reached it before corners were rounded.
  for (let pass = 0; pass < k; pass++) {
    let changed = false;
    for (const [px, pz] of kerbCorners) {
      const i = cornerOf(px, pz);
      if (i < 0 || !rounded[i] || outsideAt(ring, px, pz, x, z) < 0) continue;
      rounded[i] = false;
      changed = true;
    }
    if (!changed) break;
    ring = makeRing();
  }
  // Take in each of those kerb corners that lies outside the polygon so
  // far, so no road is left uncovered.
  for (const [px, pz] of kerbCorners) {
    const at = widen(ring, px, pz, x, z);
    if (at < 0) continue;
    for (const cuts of [leftCut, rightCut]) for (let i = 0; i < k; i++) if ((cuts[i] ?? 0) >= at) cuts[i] = (cuts[i] ?? 0) + 1;
  }
  // Each corner's outer edge, those points included, so a railing or a sidewalk runs round the surface and not across it.
  const kerbs = arms.map((_, i) => ringSlice(ring, leftCut[i] ?? 0, rightCut[(i + 1) % k] ?? 0));
  let widest = arms[0] as Arm;
  for (const a of arms) if (a.half > widest.half) widest = a;
  // A cut past a road's own piece takes all of it, and the rest off the pieces after.
  const carried = arms.map((a, i) => (a.chain ? carriedOn(a.chain, (trims[i] ?? 0) - a.length) : undefined));

  const own = arms.map((a, i) => (a.chain ? Math.min(trims[i] ?? 0, a.length) : (trims[i] ?? 0)));
  return { node, x, z, segs: arms.map((a) => a.seg), trims: own, ring, type: widest.type, kerbs, ...(carried.some((c) => c) ? { carried } : {}) };
}

/** Vertices `from` to `to` of `ring`, both included, wrapping past its end, as x and z pairs. */
function ringSlice(ring: readonly number[], from: number, to: number): number[] {
  const n = ring.length / 2;
  const out: number[] = [];
  if (n === 0) return out;
  for (let v = from, steps = 0; steps <= n; v = (v + 1) % n, steps++) {
    out.push(ring[v * 2] ?? 0, ring[v * 2 + 1] ?? 0);
    if (v === to) break;
  }
  return out;
}

/** A kerb of arm `a` at distance `t` from the node at (x, z): left with `side` 1, right with -1. */
function kerbAt(a: Arm, t: number, side: number, x: number, z: number): { x: number; z: number } {
  if (armBends(a)) return armKerb(a, t, side);
  return { x: x + a.dx * t + a.nx * a.half * side, z: z + a.dz * t + a.nz * a.half * side };
}

/** Where two kerbs' tangent lines meet, each running back toward the node from its point. Null when they do not meet in front. */
function tangentMeet(p: { x: number; z: number; dx: number; dz: number }, q: { x: number; z: number; dx: number; dz: number }): { x: number; z: number } | null {
  const det = -(p.dx * q.dz - p.dz * q.dx);
  if (Math.abs(det) < 1e-9) return null;
  const ex = q.x - p.x;
  const ez = q.z - p.z;
  const a = (-ex * q.dz + q.dx * ez) / det;
  const b = (p.dx * ez - p.dz * ex) / det;
  // Both back toward the node from the cut, not out along the road.
  if (a > 1e-6 || b > 1e-6) return null;
  return { x: p.x + p.dx * a, z: p.z + p.dz * a };
}

/**
 * How far from the node a kerb runs straight from its corner: from the
 * sharp corner, from the end of its arc when the corner is rounded, or
 * from the node when it is bevelled, mitred or open.
 */
function kerbStart(corner: { x: number; z: number } | "bevel" | null | undefined, arcEnd: number | undefined, meet: number | undefined): number {
  if (arcEnd !== undefined && corner && corner !== "bevel") return arcEnd;
  if (corner && corner !== "bevel") return Math.max(0, meet ?? 0);
  return 0;
}

/** Points on arm `a`'s kerb on `side`, strictly between distances `from` and `to` from the node, in that order, about every 2 m. */
function kerbRun(ring: number[], a: Arm, from: number, to: number, side: number): void {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return;
  const span = to - from;
  const n = Math.ceil(Math.abs(span) / KERB_RUN_STEP);
  for (let s = 1; s < n; s++) {
    const p = armKerb(a, from + (span * s) / n, side);
    ring.push(p.x, p.z);
  }
}

/** A narrow road's kerb eased out to the corner of a wider road that ends beside it: from `out` metres past its own kerb at `from` metres along it to none at `to`. */
interface Flare {
  arm: Arm;
  out: number;
  from: number;
  to: number;
}

/** How arm `a`'s kerb on `side` eases out to the corner of the wider arm `w` on `wSide`, within its cut `trim`. Undefined where the corner lies inside its kerb or there is no room. */
function flareOf(a: Arm, side: number, w: Arm, wSide: number, trim: number): Flare | undefined {
  const px = w.nx * w.half * wSide;
  const pz = w.nz * w.half * wSide;
  const out = (px * a.nx + pz * a.nz) * side - a.half;
  const from = Math.max(0, px * a.dx + pz * a.dz);
  const to = Math.min(trim, from + out * ROADS.taper.ratio);
  return out > 0.1 && to - from > out / 2 ? { arm: a, out, from, to } : undefined;
}

/** Points along a flared kerb on `side`, from the cut toward the node with `inward`, else away from it. */
function flareRun(ring: number[], f: Flare, side: number, inward: boolean): void {
  const steps = Math.max(2, Math.ceil(f.to / KERB_RUN_STEP));
  const pts: [number, number][] = [];
  for (let s = 0; s <= steps; s++) {
    const t = f.from + ((f.to - f.from) * s) / steps;
    const p = armKerb(f.arm, t, side);
    const o = f.out * taperShape(1 - s / steps) * side;
    pts.push([p.x - p.dz * o, p.z + p.dx * o]);
  }
  if (inward) pts.reverse();
  for (const [px, pz] of pts) ring.push(px, pz);
}

/** Metres between points the junction polygon takes along a curved kerb. */
const KERB_RUN_STEP = 2;

/** The city band's line colour, as hex, for a road of `type`, by its kind and class (`ROADS.cityLines`); undefined for a road it draws no line for. */
export function cityLineColour(type: RoadType): number | undefined {
  if (type.kind !== "road") return ROADS.cityLines.colours.highway;
  return type.class === "small" ? undefined : ROADS.cityLines.colours.avenue;
}

/** The kerb radius of a corner on a road of `type`, metres. */
function cornerRadius(type: RoadType): number {
  return ROADS.corners.radius[type.class] ?? ROADS.corners.radiusDefault;
}

/**
 * Whether the two roads at a node are a taper: different widths, or one
 * width but another place for the kerbs or the median, bent by no more than
 * `ROADS.taper.maxBend`. Returns which of the two is narrow, and how much of
 * it the taper takes. Of two roads of one width, the one with the narrower
 * sidewalks takes the change, so a highway changes before the avenue's
 * buildings start, then the one with fewer lanes; never a bridge or a bore,
 * so two of those meet with no taper. Where the road that takes it is too
 * short for its inner kerb to come round the bend without folding back, the
 * two meet at the usual junction.
 */
function taperArms(net: RoadNet, arms: readonly Arm[], gaps: readonly number[]): { narrow: number; length: number } | null {
  if (arms.length !== 2) return null;
  const [a, b] = arms as [Arm, Arm];
  const bend = Math.abs((gaps[0] ?? Math.PI) - Math.PI);
  if (bend > ROADS.taper.maxBend) return null;
  /** The taper's length where it moves a kerb by `shift` metres over `ratio` metres each: no more than half the road, or all of it up to a dead end. */
  const lengthOn = (n: Arm, shift: number, ratio: number) =>
    Math.min(ROADS.maxTrim, shift * ratio, roadSegmentsAt(net, n.far).length > 1 ? n.length / 2 : n.length);
  const wider = Math.abs(a.half - b.half);
  if (wider >= 1e-6) {
    const narrow = a.half < b.half ? 0 : 1;
    return { narrow, length: lengthOn(arms[narrow] as Arm, wider, ROADS.taper.ratio) };
  }
  const shift = sectionShift(a, b);
  if (shift < 1e-6) return null;
  const order = sidewalkWidth(a.type) - sidewalkWidth(b.type) || a.type.lanes - b.type.lanes || a.seg - b.seg;
  // A bridge or a bore is drawn at its own height, and the taper on the ground at the node's: it goes on the other road.
  const spans = arms.map((p) => isSpanLevel(net.segLevelA[p.seg] ?? 0));
  if (spans[0] && spans[1]) return null;
  const narrow = spans[0] ? 1 : spans[1] ? 0 : order < 0 ? 0 : 1;
  const length = lengthOn(arms[narrow] as Arm, shift, ROADS.taper.sameWidthRatio);
  return length > bend * a.half ? { narrow, length } : null;
}

/** How far the kerbs and the sides of the median lie from one two-way road's places to another's of the same width, metres: the furthest of them. 0 where either is one-way. */
function sectionShift(a: Arm, b: Arm): number {
  if (a.type.id === b.type.id || a.type.oneWay || b.type.oneWay) return 0;
  const p = sectionOf(a.type, a.fromA ? 1 : -1);
  // Seen from the first road, the other runs the other way.
  const q = sectionOf(b.type, b.fromA ? -1 : 1);
  return Math.max(Math.abs(carriageHalf(a.type) - carriageHalf(b.type)), Math.abs(p.split[0] - q.split[0]), Math.abs(p.split[1] - q.split[1]));
}

/**
 * How far a taper has widened, 0 at the narrow road's cut and 1 at the
 * node, from `u`, the share of the taper's length covered from the cut. It
 * leaves both roads' kerbs along them, so neither end has a kink.
 */
export function taperShape(u: number): number {
  const v = u <= 0 ? 0 : u >= 1 ? 1 : u;
  return v * v * (3 - 2 * v);
}

/**
 * A road at `s` metres from its node, as an arm leaving it: the point
 * `offset` metres to the left of its centre line there, looking away from
 * the node (right when negative), curved or straight.
 */
export function taperPoint(path: SegPath, fromA: boolean, s: number, offset: number): { x: number; z: number } {
  const f = path.frame(fromA ? s : path.length - s);
  const side = fromA ? 1 : -1;
  return { x: f.x + f.nx * offset * side, z: f.z + f.nz * offset * side };
}

/** Metres between the stations a taper is drawn through. */
export const TAPER_STEP = 2;

/**
 * The narrow road of a taper, from its node to its cut `length` metres
 * along it. Each station lies on the narrow road's centre line, and is
 * drawn square to a normal that turns from the wide road's at the node to
 * the narrow road's own at the cut, so a bent taper meets the wide road's
 * cut edge exactly. Offsets are to the left looking away from the node.
 */
export class Taper {
  /** Turn of the normal at the node, radians, from the narrow road's own to the wide road's. */
  private readonly turn: number;

  constructor(
    readonly path: SegPath,
    readonly fromA: boolean,
    readonly length: number,
    readonly narrowHalf: number,
    readonly wideHalf: number,
    /** The wide road's unit direction away from the node. */
    wideDx: number,
    wideDz: number,
  ) {
    const f = this.raw(0);
    // Seen from the narrow road, the wide road runs back toward the node, so its left is the wide road's right.
    const tx = wideDz;
    const tz = -wideDx;
    this.turn = Math.atan2(f.nx * tz - f.nz * tx, f.nx * tx + f.nz * tz);
  }

  private raw(s: number): { x: number; z: number; nx: number; nz: number } {
    const f = this.path.frame(this.fromA ? s : this.path.length - s);
    const side = this.fromA ? 1 : -1;
    return { x: f.x, z: f.z, nx: f.nx * side, nz: f.nz * side };
  }

  /** The centre line and turned normal at `s` metres from the node. */
  frame(s: number): { x: number; z: number; nx: number; nz: number } {
    const f = this.raw(s);
    const a = this.length > 0 ? this.turn * (1 - s / this.length) : this.turn;
    if (a === 0) return f;
    const c = Math.cos(a);
    const n = Math.sin(a);
    return { x: f.x, z: f.z, nx: f.nx * c - f.nz * n, nz: f.nx * n + f.nz * c };
  }

  /** How far the kerbs have widened at `s`, 0 at the cut and 1 at the node. */
  widened(s: number): number {
    return taperShape(this.length > 0 ? 1 - s / this.length : 1);
  }

  /** Centre line to kerb at `s`. */
  half(s: number): number {
    return this.narrowHalf + (this.wideHalf - this.narrowHalf) * this.widened(s);
  }

  /** The point `offset` metres to the left of the centre line at `s`. */
  point(s: number, offset: number): { x: number; z: number } {
    const f = this.frame(s);
    return { x: f.x + f.nx * offset, z: f.z + f.nz * offset };
  }

  /** Distances from the node it is drawn through, from 0 to its length, about `TAPER_STEP` apart. */
  stations(): number[] {
    const steps = Math.max(1, Math.ceil(this.length / TAPER_STEP));
    const out: number[] = [];
    for (let k = 0; k <= steps; k++) out.push((this.length * k) / steps);
    return out;
  }
}

/** The taper of junction `j`, or null when it has none. */
export function taperOf(net: RoadNet, j: Junction): Taper | null {
  if (j.taper === undefined) return null;
  const seg = j.segs[j.taper] ?? 0;
  const wide = j.segs[1 - j.taper] ?? 0;
  const wPath = segPath(net, wide);
  const { dx, dz } = wPath.leaving(net.segA[wide] === j.node);
  return new Taper(segPath(net, seg), net.segA[seg] === j.node, j.trims[j.taper] ?? 0, segPath(net, seg).half, wPath.half, dx, dz);
}

/**
 * The junction where narrow road `arms[narrow]` runs on into a wide one.
 * The wide road runs to the node. The narrow road is cut back by its
 * taper's length, and its kerbs widen from there to the wide road's, so a
 * curved road tapers along its curve. The surface is drawn from the
 * taper's stations, not as a fan; `ring` is its outline.
 */
function taperJunction(node: number, x: number, z: number, arms: readonly Arm[], { narrow, length }: { narrow: number; length: number }): Junction {
  const n = arms[narrow] as Arm;
  const w = arms[1 - narrow] as Arm;
  const trims = [0, 0];
  trims[narrow] = length;
  const taper = new Taper(n.path, n.fromA, length, n.half, w.half, w.dx, w.dz);
  const st = taper.stations();
  const ring: number[] = [];
  const cuts = [
    [0, 0],
    [0, 0],
  ];
  for (let i = 0; i < 2; i++) {
    const c = cuts[i] as number[];
    if (i === narrow) {
      // The right kerb from the wide road's left corner, which is its first point, out to the cut and back on the left.
      for (let k = 1; k < st.length - 1; k++) {
        const p = taper.point(st[k] ?? 0, -taper.half(st[k] ?? 0));
        ring.push(p.x, p.z);
      }
      const r = taper.point(length, -n.half);
      const l = taper.point(length, n.half);
      c[0] = ring.length / 2;
      ring.push(r.x, r.z);
      c[1] = ring.length / 2;
      ring.push(l.x, l.z);
      for (let k = st.length - 2; k >= 1; k--) {
        const p = taper.point(st[k] ?? 0, taper.half(st[k] ?? 0));
        ring.push(p.x, p.z);
      }
    } else {
      c[0] = ring.length / 2;
      ring.push(x - w.nx * w.half, z - w.nz * w.half);
      c[1] = ring.length / 2;
      ring.push(x + w.nx * w.half, z + w.nz * w.half);
    }
  }
  const kerbs = [0, 1].map((i) => ringSlice(ring, (cuts[i] as number[])[1] ?? 0, (cuts[1 - i] as number[])[0] ?? 0));
  return { node, x, z, segs: arms.map((a) => a.seg), trims, ring, type: w.type, kerbs, taper: narrow };
}

/** Set while `plainCut` asks a neighbour, so that neighbour's own question goes unasked rather than loop. */
let carrying = false;

/**
 * How far a gore's cut carried past plain node `node` cuts back `seg`,
 * the piece on from it: 0 when none does. A question asked while one is
 * being answered gets 0.
 */
function plainCut(net: RoadNet, node: number, seg: number): number {
  if (carrying) return 0;
  carrying = true;
  try {
    const j = junctionAt(net, node);
    return j ? (j.trims[j.segs.indexOf(seg)] ?? 0) : 0;
  } finally {
    carrying = false;
  }
}

/**
 * Whether a gore at `node` cuts `seg`, one of its narrow roads, all the way
 * back and runs on past the plain node at its far end. Where three or more
 * roads meet at `node`, its junction is worked out, unless a question of
 * this kind is being answered already: then it is taken to be one, so
 * neither side carries a gore into the other's.
 */
function carriesOnto(net: RoadNet, node: number, seg: number): boolean {
  if (roadSegmentsAt(net, node).length < 3) return false;
  if (asking) return true;
  asking = true;
  try {
    const j = junctionAt(net, node);
    return !!j?.gores?.some((g) => g.next !== undefined && j.segs[g.branch] === seg);
  } finally {
    asking = false;
  }
}

/** Set while `carriesOnto` asks a neighbour. */
let asking = false;

/**
 * At plain node `node`, where a road that a gore or a corner cuts back past it
 * runs on: the cut on the piece after it, and nothing drawn of its own.
 * Null when no cut lies past it.
 */
function carriedCut(net: RoadNet, node: number, x: number, z: number, arms: readonly Arm[], known?: (node: number) => Junction | null): Junction | null {
  for (const a of arms) {
    // Back along the road past plain nodes, as far as a gore's cut may reach, to the junction it starts at. Only a
    // node where three or more roads meet can cut past here; a plain node there would ask back here.
    let seg = a.seg;
    let far = a.far;
    let run = a.length;
    while (run < ROADS.maxTrim && (carryNode(net, far) || plainNode(net, far, ROADS.gores.chainBend))) {
      const n = roadSegmentsAt(net, far).find((q) => q !== seg);
      if (n === undefined || n === a.seg) break;
      seg = n;
      far = (net.segA[n] === far ? net.segB[n] : net.segA[n]) ?? NONE;
      run += segPath(net, n).length;
    }
    if (run >= ROADS.maxTrim || roadSegmentsAt(net, far).length < 3) continue;
    const g = carriedFrom(known ? known(far) : junctionAt(net, far), seg);
    if (!g) continue;
    // The piece on from here: cut back to the cut where it lies on it, all the way where the cut lies past it.
    const onward = arms.find((b) => b.seg !== a.seg);
    if (!onward) continue;
    let cut = 0;
    if (onward.seg === g.next && g.plain === node) cut = g.beyond;
    else if (g.over?.includes(onward.seg)) cut = onward.length;
    else continue;
    const trims = arms.map((b) => (b.seg === onward.seg ? cut : 0));
    return { node, x, z, segs: arms.map((b) => b.seg), trims, ring: [], type: a.type, kerbs: arms.map(() => []), within: far };
  }
  return null;
}

/**
 * The junction where narrower roads leave a road that runs on through the
 * node, as ramps leave a highway along its length, or null when the node
 * is not one. The two widest roads must be one type, in line at the node
 * to within `ROADS.gores.maxBend`, with no sidewalks, and every other road
 * narrower, with none either. The through road is not cut back, so its
 * lanes run on. Where it bends at the node, as a road drawn in pieces
 * does, each half is cut back only to where its inner kerbs meet and a
 * mitred wedge fills the outside of the bend (`Bend`), with no narrow
 * road leaving too. Each narrow road is cut back where its trailing kerb crosses the through
 * road's, found along its own curve, and a gore fills the space between
 * its leading kerb, its cut and the through road's kerb. A steep narrow
 * road's leading kerb meets the through road's behind the node, and its
 * gore starts there. Each half of the through road runs on past plain
 * nodes (`plainNode`) to the next junction. A narrow road whose gore would
 * not fit leaves the node to the usual junction: one that leaves too
 * shallow, that is too short to give up its cut, or whose gore would run
 * past the end of a half that stops there, past the middle of one that
 * meets a usual junction, or, where it meets another junction of gores,
 * past that junction's cut or over one of its gores on the same side.
 * `depth` is how many junctions along each half are judged in turn: the
 * next junction is judged with its own neighbours at one less, and at
 * none it fits any gore. Where the next junction would get the usual
 * junction, the gore keeps to the middle of the run, short of any cut it
 * makes there.
 */
function goreJunction(net: RoadNet, node: number, x: number, z: number, arms: readonly Arm[], depth = GORE_DEPTH): Junction | null {
  const k = arms.length;
  if (k < 2) return null;
  // Only the widest roads can run through: two ramps leaving in line on either side are not a through road.
  const widestHalf = Math.max(...arms.map((a) => a.half));
  // Where narrow roads leave too, the through road may bend further, as where a highway forks.
  const maxBend = k > 2 ? ROADS.gores.maxForkBend : ROADS.gores.maxBend;
  // At a fork, one-way roads of the same width run through whatever their types, as where a one-way highway splits
  // into two ramps: the pair most in line runs on, and the others leave from its side.
  const fork = (a: Arm, b: Arm) => k > 2 && a.type.oneWay && b.type.oneWay && Math.abs(a.half - b.half) < 1e-6;
  const pairs: { i: number; j: number; line: number }[] = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const a = arms[i] as Arm;
      const b = arms[j] as Arm;
      const line = -(a.dx * b.dx + a.dz * b.dz);
      if (a.half < widestHalf - 1e-6 || (a.type.id !== b.type.id && !fork(a, b)) || line < Math.cos(maxBend)) continue;
      pairs.push({ i, j, line });
    }
  }
  // Two pairs with no road in common are a crossing, not a road running through.
  for (const p of pairs) for (const q of pairs) if (p.i !== q.i && p.i !== q.j && p.j !== q.i && p.j !== q.j) return null;
  pairs.sort((p, q) => q.line - p.line || p.i - q.i || p.j - q.j);
  const best = pairs[0];
  if (!best) return null;
  const pair: [number, number] = [best.i, best.j];
  const [p0, p1] = pair;
  const t0 = arms[p0] as Arm;
  const t1 = arms[p1] as Arm;
  if (sidewalkWidth(t0.type) > 0 || sidewalkWidth(t1.type) > 0) return null;
  const trims = arms.map(() => 0);
  const kerbs: number[][] = arms.map(() => []);
  const gores: Gore[] = [];
  // How far the through road bends at the node. Within `straight` it is one line, as a road split there is.
  const turn = Math.acos(Math.max(-1, Math.min(1, -(t0.dx * t1.dx + t0.dz * t1.dz))));
  const bent = turn > ROADS.gores.straight;
  if (k === 2 && !bent) return null;
  /** How much of a road a junction at this end of it may take: half, or all of it up to a dead end. */
  const shareOf = (arm: Arm) => (roadSegmentsAt(net, arm.far).length > 1 ? arm.length / 2 : arm.length);
  /** The pieces of the through road from the node along each half, on past nodes where it only runs on in line. */
  const runs = new Map<number, ThroughRun>();
  const runOf = (i: number): ThroughRun => {
    let r = runs.get(i);
    if (!r) {
      r = throughRun(net, (arms[i] as Arm).seg, node);
      runs.set(i, r);
    }
    return r;
  };
  /** Where each half's run ends at another junction of gores, how far along it that junction's cut and gores lie. */
  const ahead = new Map<number, RunEnd | null>();
  const endOf = (i: number): RunEnd | null => {
    let e = ahead.get(i);
    if (e === undefined) {
      e = runEnd(net, runOf(i), depth - 1);
      ahead.set(i, e);
    }
    return e;
  };
  /** Whether a gore may open `from` to `to` metres along half `i`'s run on its `side`. */
  const fits = (i: number, side: number, from: number, to: number): boolean => {
    if (depth <= 0) return true;
    const run = runOf(i);
    const end = endOf(i);
    if (!end) return to <= run.share;
    if (to > end.cut + end.pass) return false;
    return end.gores.every((q) => q.side !== side || to <= q.from || q.to <= from);
  };
  let bend: Bend | undefined;
  /** On the outside of a bend, each half's outer kerb, and how far along the half it meets the other's: behind the node. */
  const outerMeet = new Map<number, { side: number; u: number }>();
  if (bent) {
    // Inside the bend the two halves' kerbs meet in front of the node, and each is cut back to there; outside they meet behind it.
    const [ia, ib] = gapAngle(t0, t1) < Math.PI ? [p0, p1] : [p1, p0];
    const a = arms[ia] as Arm;
    const b = arms[ib] as Arm;
    const inside = kerbMeet(a, b);
    const outside = kerbMeet(b, a);
    if (!inside || !outside || inside.ti < 0 || inside.tj < 0) return null;
    if (inside.ti > shareOf(a) || inside.tj > shareOf(b)) return null;
    trims[ia] = inside.ti;
    trims[ib] = inside.tj;
    outerMeet.set(ia, { side: -1, u: outside.tj });
    outerMeet.set(ib, { side: 1, u: outside.ti });
    // In angle order: a's right edge at its cut, the inside corner where a's left kerb meets b's right,
    // b's left edge at its cut, back along b's left kerb to where it meets a's right, and along that to a's cut.
    const aRight = kerbAt(a, inside.ti, -1, x, z);
    const corner = kerbAt(a, inside.ti, 1, x, z);
    const bLeft = kerbAt(b, inside.tj, 1, x, z);
    const apex = kerbAt(b, outside.ti, 1, x, z);
    const outer = [bLeft.x, bLeft.z];
    if (b.path.curved) kerbRun(outer, b, inside.tj, 0, 1);
    outer.push(apex.x, apex.z);
    if (a.path.curved) kerbRun(outer, a, 0, inside.ti, -1);
    outer.push(aRight.x, aRight.z);
    const ring = [aRight.x, aRight.z, corner.x, corner.z, ...outer.slice(0, -2)];
    bend = { through: [ia, ib], ring, outer };
  }
  for (let i = 0; i < k; i++) {
    if (i === p0 || i === p1) continue;
    const b = arms[i] as Arm;
    // A road as wide as the through road leaves it only at a fork of one-way roads, where one half brings the traffic the other takes on.
    const forks = fork(b, t0) && t1.type.oneWay && t0.fromA !== t1.fromA;
    if ((b.half >= t0.half - 1e-6 && !forks) || sidewalkWidth(b.type) > 0) return null;
    // The through road's half the narrow road leans toward, and which of its kerbs it leaves.
    const leans = b.dx * t0.dx + b.dz * t0.dz >= b.dx * t1.dx + b.dz * t1.dz ? p0 : p1;
    /** The gore measured against half `through`'s kerb, or null where it would not fit there. */
    const measure = (through: number) => {
      const t = arms[through] as Arm;
      const back = through === p0 ? p1 : p0;
      // Where the through road bends at the node, the gore is measured against the half it leans toward, its kerb run on straight behind the node.
      const road = throughRoad(runOf(through).legs, runOf(back).legs, x, z, bent);
      const across = b.dx * t.nx + b.dz * t.nz;
      if (Math.abs(across) < ROADS.gores.minSine) return null;
      const side = across >= 0 ? 1 : -1;
      // The narrow road's kerb that reaches the through road's kerb first.
      // Square to the through road both reach it together, and the one behind leads, as it does for one leaning only just.
      const lead = b.nx * t.nx + b.nz * t.nz >= -1e-9 ? side : -side;
      // How much of itself the narrow road can give up: all of it to a dead end, all but what the junction at a bend in
      // it takes there, and half where other roads meet. Past a plain node, where it only runs on in line, it may be
      // cut back onto the pieces after it, as one drawn in short pieces is, up to the last, which gives up half of
      // itself or all of it to a dead end.
      const farSegs = roadSegmentsAt(net, b.far);
      let share = b.length;
      /** The pieces after the narrow road past plain nodes, each with the node it starts at. */
      const chain: Link[] = [];
      if (farSegs.length > 1 && plainNode(net, b.far, ROADS.gores.chainBend)) {
        let at = b.far;
        let prev = b.seg;
        let run = b.length;
        for (;;) {
          const n = roadSegmentsAt(net, at).find((seg) => seg !== prev);
          if (n === undefined || n === b.seg) break;
          const path = segPath(net, n);
          const fromA = net.segA[n] === at;
          const nfar = (fromA ? net.segB[n] : net.segA[n]) ?? NONE;
          // Not where a gore at the piece's far end could be carried back the other way to meet this one.
          if (carriesOnto(net, nfar, n)) break;
          chain.push({ seg: n, fromA, path, at });
          const onward = roadSegmentsAt(net, nfar).length;
          if (onward > 1 && run + path.length < ROADS.maxTrim && plainNode(net, nfar, ROADS.gores.chainBend)) {
            run += path.length;
            share = run;
            at = nfar;
            prev = n;
            continue;
          }
          // Half of the last piece where anything runs on past it, so a gore from its far end has room too.
          share = run + (onward > 1 ? path.length / 2 : path.length);
          break;
        }
      } else if (farSegs.length === 2) {
        share = b.length - ownCut(net, b.far, b.seg);
      } else if (farSegs.length > 2) {
        share = b.length / 2;
      }
      const cap = Math.min(ROADS.maxTrim, share);
      /** The narrow road's kerb on `s`, `d` metres along it from the node: on the pieces after it past its far end. */
      const kerbOf = (d: number, s: number): { x: number; z: number } => {
        if (chain.length === 0 || d <= b.length) return kerbAt(b, d, s, x, z);
        let u = d - b.length;
        for (const [k, c] of chain.entries()) {
          if (u > c.path.length && k < chain.length - 1) {
            u -= c.path.length;
            continue;
          }
          const v = Math.min(u, c.path.length);
          const f = c.path.frame(c.fromA ? v : c.path.length - v);
          const o = c.path.half * (c.fromA ? s : -s);
          return { x: f.x + f.nx * o, z: f.z + f.nz * o };
        }
        return kerbAt(b, d, s, x, z);
      };
      /** How far past the through road's kerb the narrow road's kerb on `s` is, `d` metres along it. */
      const past = (d: number, s: number) => {
        const q = kerbOf(d, s);
        return throughPlace(road, q.x, q.z).lat * side - t.half;
      };
      const first = crossing(past, lead, cap);
      const clear = crossing(past, -lead, cap);
      if (first === null || clear === null || first > clear + 1e-6) return null;
      const p = kerbOf(first, lead);
      const c1 = kerbOf(clear, lead);
      const c2 = kerbOf(clear, -lead);
      const a0 = throughPlace(road, p.x, p.z).u;
      const a1 = throughPlace(road, c2.x, c2.z).u;
      // Leaning away from this half, it leaves the other one's side.
      if (a1 <= a0) return null;
      // A steep narrow road's leading kerb meets the through road's behind the
      // node, on its other half. Each half runs on past nodes where the road
      // only continues in line, as where it was drawn or split in pieces. A
      // gore that runs past the middle of either half so counted, or past its
      // end where nothing else meets there, is left to the usual junction.
      if (!fits(through, side, Math.max(0, a0), a1) || (a0 < 0 && !fits(back, -side, 0, -a0))) return null;
      // Where the through road bends, a gore that starts before its half's cut lies over the joint, measured
      // against that half's kerb run on straight: only while that strays from the other half's by little. On the
      // outside of the bend that kerb is the wedge's edge back to where the outer kerbs meet, and strays only past it.
      const o = outerMeet.get(through);
      const from = o && o.side === side ? Math.min(trims[through] ?? 0, o.u) : (trims[through] ?? 0);
      const before = Math.max(0, from - a0);
      if (bent && before > 0 && before * Math.sin(turn) > ROADS.gores.bendSlack) return null;
      return { through, t, back, road, side, lead, chain, first, clear, p, c1, c2, a0, a1, kerbOf, curved: b.path.curved || (chain.length > 0 && clear > b.length) };
    };
    // Where the through road bends, a narrow road leaving on the outside of the bend that does not fit against the
    // half it leans toward may fit against the other's kerb run on straight past the node.
    const m = measure(leans) ?? (bent ? measure(leans === p0 ? p1 : p0) : null);
    if (!m) return null;
    const { through, t, back, road, side, lead, chain, first, clear, p, c1, c2, a0, a1, kerbOf, curved } = m;
    trims[i] = Math.min(clear, b.length);
    // The leading kerb, followed along a curve, then the cut.
    const points = [p.x, p.z];
    if (curved) {
      // Along the curve, onto the piece after the narrow road where the gore runs on past its far end.
      const steps = Math.ceil((clear - first) / KERB_RUN_STEP);
      for (let k = 1; k < steps; k++) {
        const q = kerbOf(first + ((clear - first) * k) / steps, lead);
        points.push(q.x, q.z);
      }
    }
    points.push(c1.x, c1.z, c2.x, c2.z);
    // Along a curved through road, its kerb between the gore's tip and the cut's far corner, at the
    // stations its own surface is drawn at, so the gore's edge is the road's edge exactly. The road
    // has a station at each end of the opening too, which are the gore's tip and far corner.
    const kerb: number[] = [];
    if (road.curved && a1 > a0) {
      const us = throughStations(road).filter((u) => u > a0 + 1e-3 && u < a1 - 1e-3);
      for (const u of us) {
        const q = throughKerb(road, u, side, t.half);
        kerb.push(q.x, q.z);
      }
    }
    // Where the cut lies past the narrow road's far end, the piece it lies on, and those before it, cut all the way back.
    const carried = clear > b.length ? carriedOn(chain, clear - b.length) : undefined;
    gores.push({ branch: i, through, side, points, kerb, open: [a0, a1], back, ...(carried ?? {}) });
    // The gore's outer edge is the narrow road's kerb run on to the through road's: from its left edge at the cut, or to its right.
    const edge = points.slice(0, -2);
    const slot = lead === 1 ? i : (i + k - 1) % k;
    if ((kerbs[slot] ?? []).length === 0) kerbs[slot] = lead === 1 ? reversePairs(edge) : edge;
  }
  // Two narrow roads leaving one kerb of the through road whose gores share any of it would overlap.
  const onAxis = gores.map((g) => (g.through === p0 ? { side: g.side, from: g.open[0], to: g.open[1] } : { side: -g.side, from: -g.open[1], to: -g.open[0] }));
  // The next junctions' gores that run on past this node, which only one that runs straight through lets them,
  // must not overlap any of this one's on the same side either.
  const own = onAxis.length;
  if (depth > 0 && own > 0) {
    for (const [i, sign] of [
      [p0, 1],
      [p1, -1],
    ] as const) {
      for (const q of endOf(i)?.gores ?? []) {
        if (q.from >= 0) continue;
        if (bent) return null;
        onAxis.push(sign === 1 ? { side: q.side, from: q.from, to: q.to } : { side: -q.side, from: -q.to, to: -q.from });
      }
    }
  }
  for (let i = 0; i < own; i++) {
    for (let k = i + 1; k < onAxis.length; k++) {
      const a = onAxis[i];
      const b = onAxis[k];
      if (a && b && a.side === b.side && a.from < b.to && b.from < a.to) return null;
    }
  }
  let widest = t0;
  for (const a of arms) if (a.half > widest.half) widest = a;
  return { node, x, z, segs: arms.map((a) => a.seg), trims, ring: [], type: widest.type, kerbs, gores, pair: [p0, p1], ...(bend ? { bend } : {}) };
}

/**
 * The least distance along a road, up to `cap`, at which `past(d, side)`
 * turns from below zero to zero or more: where that kerb crosses a line.
 * Null when it does not within `cap`.
 */
function crossing(past: (d: number, side: number) => number, side: number, cap: number): number | null {
  if (past(0, side) >= 0) return 0;
  const step = 1;
  let lo = 0;
  for (let d = step; ; d += step) {
    const hi = Math.min(d, cap);
    if (past(hi, side) >= 0) {
      let a = lo;
      let b = hi;
      for (let n = 0; n < 40; n++) {
        const m = (a + b) / 2;
        if (past(m, side) >= 0) b = m;
        else a = m;
      }
      return b;
    }
    if (hi >= cap) return null;
    lo = hi;
  }
}

/** One piece of a through road's half, walked away from the junction's node: from its node A when `fromA`. */
interface Leg {
  path: SegPath;
  fromA: boolean;
}

/** One half of a through road: its pieces from the node, and how much of them a gore at the node may take. */
interface ThroughRun {
  legs: Leg[];
  share: number;
  /** The junction the run stops at and its length there, unless it stops at a dead end or short of the next junction. */
  end: { node: number; length: number } | null;
}

/** How far a through road's half is followed past nodes where it only runs on: well past any gore's reach. */
const RUN_LIMIT = 4 * ROADS.maxTrim;

/**
 * Whether only two pieces of one road meet at `node`, in line to within
 * `ROADS.gores.straight`, with no sidewalks: where a highway was drawn in
 * pieces, or split where a ramp left it before, and runs straight on. Such
 * a node draws nothing of its own, and a gore may run on past it.
 */
export function plainNode(net: RoadNet, node: number, bend: number = ROADS.gores.straight): boolean {
  const segs = roadSegmentsAt(net, node);
  if (segs.length !== 2) return false;
  const [p, q] = segs.map((seg) => segPath(net, seg)) as [SegPath, SegPath];
  if (p.type.id !== q.type.id || sidewalkWidth(p.type) > 0) return false;
  const a = p.leaving(net.segA[p.seg] === node);
  const b = q.leaving(net.segA[q.seg] === node);
  return a.dx * b.dx + a.dz * b.dz <= -Math.cos(bend);
}

/**
 * The pieces of road from `node` along `seg` and on past plain nodes, until
 * a node that is not plain or `RUN_LIMIT` metres, and how much of them a
 * junction at `node` may take: half, or all of them up to a dead end. Where
 * the walk stops short of the next junction, half of `RUN_LIMIT`, so the
 * junctions at either end of a long run never take the same stretch.
 */
function throughRun(net: RoadNet, seg: number, node: number): ThroughRun {
  const legs: Leg[] = [];
  let length = 0;
  let at = node;
  let cur = seg;
  for (;;) {
    const path = segPath(net, cur);
    const fromA = net.segA[cur] === at;
    legs.push({ path, fromA });
    length += path.length;
    const far = (fromA ? net.segB[cur] : net.segA[cur]) ?? NONE;
    if (length >= RUN_LIMIT) return { legs, share: RUN_LIMIT / 2, end: null };
    if (far === node || !plainNode(net, far)) {
      const meets = roadSegmentsAt(net, far).length > 1;
      return { legs, share: meets ? length / 2 : length, end: meets && far !== node ? { node: far, length } : null };
    }
    const next = roadSegmentsAt(net, far).find((s) => s !== cur);
    if (next === undefined) return { legs, share: length / 2, end: null };
    at = far;
    cur = next;
  }
}

/** The junction of gores a through road's run meets at its far end, as seen along the run. */
interface RunEnd {
  /** How far along the run that junction cuts the road back to. */
  cut: number;
  /** How far past it a gore may run on, where the road runs straight on through it uncut: its share of the half beyond. */
  pass: number;
  /** Its gores' openings on the run, from and to metres along it, and their side looking along it. */
  gores: { side: number; from: number; to: number }[];
}

/** How many junctions along a highway a gore is judged against in turn: the next one, judged against its own next ones. */
const GORE_DEPTH = 2;

/**
 * The junction of gores at run `run`'s far end, as `goreJunction` finds it
 * judged `depth` junctions on, or null where the run stops at a dead end,
 * short of its next junction, or at a junction of another kind.
 */
function runEnd(net: RoadNet, run: ThroughRun, depth: number): RunEnd | null {
  if (!run.end) return null;
  const { node, length } = run.end;
  const arms = armsAt(net, node);
  if (arms.length < 2) return null;
  const k = arms.length;
  if (taperArms(net, arms, arms.map((a, i) => gapAngle(a, arms[(i + 1) % k] as Arm)))) return null;
  const j = goreJunction(net, node, net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0, arms, depth);
  if (!j?.gores) return null;
  const via = (run.legs[run.legs.length - 1] as Leg).path.seg;
  const at = j.segs.indexOf(via);
  const gores: RunEnd["gores"] = [];
  for (const g of j.gores) {
    // Along the run toward that node is the other way to looking away from it, so each side is the other.
    if (g.through === at) gores.push({ side: -g.side, from: length - g.open[1], to: length - Math.max(0, g.open[0]) });
    else if (g.back === at && g.open[0] < 0) gores.push({ side: g.side, from: length + g.open[0], to: length });
  }
  // Where the road runs straight on through that junction uncut, a gore may run on past it, clear of its gores beyond.
  let pass = 0;
  const pair = j.pair;
  if (pair && !j.bend && (pair[0] === at || pair[1] === at)) {
    const other = pair[0] === at ? pair[1] : pair[0];
    // Past the node a gore takes the road to run on straight from there, so
    // on a curve only as far as it strays from the curve by `bendSlack`.
    const beyond = throughRun(net, j.segs[other] ?? 0, node);
    const radius = Math.min(...beyond.legs.map((l) => (l.path.curved ? l.path.radius : Infinity)));
    pass = Math.min(beyond.share, Math.sqrt(2 * radius * ROADS.gores.bendSlack));
    for (const g of j.gores) {
      if (g.through === other) gores.push({ side: g.side, from: length + Math.max(0, g.open[0]), to: length + g.open[1] });
      else if (g.back === other && g.open[0] < 0) gores.push({ side: -g.side, from: length, to: length - g.open[0] });
    }
  }
  // A gore that cuts the last piece all the way back and runs on onto those before it cuts them too.
  const onRun = new Set(run.legs.map((l) => l.path.seg));
  const c = carriedFrom(j, via);
  let carried = 0;
  for (const seg of c?.over ?? []) if (onRun.has(seg)) carried += segPath(net, seg).length;
  if (c && onRun.has(c.next)) carried += c.beyond;
  return { cut: length - (j.trims[at] ?? 0) - carried, pass, gores };
}

/**
 * A road that runs on through a node: the half `ahead` leaves the node on,
 * and the half `behind` on the other side, which is in line with it there,
 * each one piece or more.
 */
interface ThroughRoad {
  ahead: Leg[];
  behind: Leg[];
  /** The node. */
  x: number;
  z: number;
  /** Whether any piece curves. */
  curved: boolean;
  /** Whether behind the node the road is `ahead` run on straight, as where it bends there, rather than `behind`. */
  extend: boolean;
}

function throughRoad(ahead: Leg[], behind: Leg[], x: number, z: number, extend = false): ThroughRoad {
  const curved = ahead.some((l) => l.path.curved) || (!extend && behind.some((l) => l.path.curved));
  return { ahead, behind, x, z, curved, extend };
}

/** The through road of junction `j`'s gore `g`, as `goreJunction` measured it. */
function goreRoad(net: RoadNet, j: Junction, g: Gore): ThroughRoad {
  const ahead = throughRun(net, j.segs[g.through] ?? 0, j.node).legs;
  const behind = throughRun(net, j.segs[g.back] ?? 0, j.node).legs;
  return throughRoad(ahead, behind, j.x, j.z, j.bend !== undefined);
}

/**
 * The piece of through road `r` `u` metres from the node, toward `ahead`
 * (below zero, along `behind`, even where it bends there), and the distance
 * from its node A there. Past the last piece, its far end.
 */
function throughLeg(r: ThroughRoad, u: number): { leg: Leg; t: number; over: number } {
  const legs = u >= 0 ? r.ahead : r.behind;
  let away = Math.abs(u);
  let leg = legs[0] as Leg;
  for (let k = 0; k < legs.length; k++) {
    leg = legs[k] as Leg;
    if (away <= leg.path.length || k === legs.length - 1) break;
    away -= leg.path.length;
  }
  const s = Math.min(away, leg.path.length);
  return { leg, t: leg.fromA ? s : leg.path.length - s, over: away - s };
}

/**
 * The centre of through road `r` `u` metres from the node, toward `ahead`
 * (below zero, along `behind`), and its direction of increasing `u`. Past
 * either half's last piece the road runs on straight.
 */
function throughCentre(r: ThroughRoad, u: number): { x: number; z: number; dx: number; dz: number } {
  if (u < 0 && r.extend) {
    const first = r.ahead[0] as Leg;
    const d = first.path.leaving(first.fromA);
    const f = first.path.frame(first.fromA ? 0 : first.path.length);
    return { x: f.x + d.dx * u, z: f.z + d.dz * u, dx: d.dx, dz: d.dz };
  }
  const { leg, t, over } = throughLeg(r, u);
  const fromA = leg.fromA;
  const f = leg.path.frame(t);
  // The direction away from the node along this half, then that of increasing `u`.
  const ax = fromA ? f.dx : -f.dx;
  const az = fromA ? f.dz : -f.dz;
  const sign = u >= 0 ? 1 : -1;
  return { x: f.x + ax * over, z: f.z + az * over, dx: ax * sign, dz: az * sign };
}

/** The stations through road `r`'s two halves are drawn at, as `throughCentre` counts them, in order. */
function throughStations(r: ThroughRoad): number[] {
  const along = (legs: readonly Leg[], sign: number): number[] => {
    const out: number[] = [];
    let from = 0;
    for (const { path, fromA } of legs) {
      for (const s of path.stations(0, path.length, ROADS.sampleStep)) out.push(sign * (from + (fromA ? s : path.length - s)));
      from += path.length;
    }
    return out;
  };
  const stations = [...(r.extend ? [] : along(r.behind, -1)), ...along(r.ahead, 1)].sort((p, q) => p - q);
  return stations.filter((u, i) => i === 0 || u - (stations[i - 1] ?? 0) > 1e-6);
}

/** The point on through road `r`'s kerb `u` metres from the node: its left with `side` 1, its right with -1, looking along `ahead`. */
function throughKerb(r: ThroughRoad, u: number, side: number, half: number): { x: number; z: number } {
  const c = throughCentre(r, u);
  return { x: c.x - c.dz * half * side, z: c.z + c.dx * half * side };
}

/**
 * Where point (px, pz) lies beside through road `r`: `u` metres along it
 * from the node, as `throughCentre` counts them, and `lat` metres left of
 * its centre line, looking along `ahead`.
 */
function throughPlace(r: ThroughRoad, px: number, pz: number): { u: number; lat: number } {
  const first = r.ahead[0] as Leg;
  const d = first.path.leaving(first.fromA);
  if (!r.curved) {
    const ex = px - r.x;
    const ez = pz - r.z;
    return { u: ex * d.dx + ez * d.dz, lat: ez * d.dx - ex * d.dz };
  }
  // The station whose square line through the centre passes through the point, by the secant method.
  const g = (u: number) => {
    const c = throughCentre(r, u);
    return (px - c.x) * c.dx + (pz - c.z) * c.dz;
  };
  let u0 = (px - r.x) * d.dx + (pz - r.z) * d.dz;
  let g0 = g(u0);
  let u1 = u0 + g0;
  for (let k = 0; k < THROUGH_STEPS; k++) {
    const g1 = g(u1);
    if (Math.abs(g1) < 1e-7 || Math.abs(g1 - g0) < 1e-12) break;
    const u2 = u1 - (g1 * (u1 - u0)) / (g1 - g0);
    u0 = u1;
    g0 = g1;
    u1 = u2;
  }
  const c = throughCentre(r, u1);
  return { u: u1, lat: (pz - c.z) * c.dx - (px - c.x) * c.dz };
}

/** Most secant steps `throughPlace` takes. */
const THROUGH_STEPS = 30;

/** x and z pairs in the opposite order. */
function reversePairs(xz: readonly number[]): number[] {
  const out: number[] = [];
  for (let k = xz.length - 2; k >= 0; k -= 2) out.push(xz[k] ?? 0, xz[k + 1] ?? 0);
  return out;
}

/**
 * Pushes the inside points of a kerb's arc round a corner onto `ring`,
 * from `from` on one road's kerb to `to` on the next, bending toward the
 * sharp corner `c` the kerbs would make. A quadratic with `c` as its
 * control point leaves each kerb along it, so the turn has no kink.
 */
function roundCorner(ring: number[], from: { x: number; z: number }, to: { x: number; z: number }, c: { x: number; z: number }): void {
  const steps = ROADS.corners.steps;
  for (let s = 1; s < steps; s++) {
    const u = s / steps;
    const w0 = (1 - u) * (1 - u);
    const w1 = 2 * u * (1 - u);
    const w2 = u * u;
    ring.push(w0 * from.x + w1 * c.x + w2 * to.x, w0 * from.z + w1 * c.z + w2 * to.z);
  }
}

/**
 * Inserts point (x + px, z + pz) into `ring`, a polygon star-shaped about
 * (x, z) in angle order, if it lies outside it. The polygon stays star-shaped.
 * Returns the vertex it became, or -1.
 */
function widen(ring: number[], px: number, pz: number, x: number, z: number): number {
  const at = outsideAt(ring, px, pz, x, z);
  if (at >= 0) ring.splice(at * 2, 0, x + px, z + pz);
  return at;
}

/**
 * Where point (x + px, z + pz) would go into `ring`, a polygon star-shaped
 * about (x, z) in angle order, as a vertex index, when it lies outside it.
 * -1 when it lies inside.
 */
function outsideAt(ring: readonly number[], px: number, pz: number, x: number, z: number): number {
  const n = ring.length / 2;
  const reach = Math.sqrt(px * px + pz * pz);
  if (reach === 0) return -1;
  const ux = px / reach;
  const uz = pz / reach;
  for (let k = 0; k < n; k++) {
    const ax = (ring[k * 2] ?? 0) - x;
    const az = (ring[k * 2 + 1] ?? 0) - z;
    const bx = (ring[((k + 1) % n) * 2] ?? 0) - x;
    const bz = (ring[((k + 1) % n) * 2 + 1] ?? 0) - z;
    // Ray s * u meets a + w * (b - a)?
    const ex = bx - ax;
    const ez = bz - az;
    const det = uz * ex - ux * ez;
    if (Math.abs(det) < 1e-12) continue;
    const s = (az * ex - ax * ez) / det;
    const w = (ux * az - uz * ax) / det;
    if (s <= 0 || w < 0 || w > 1) continue;
    // The edge the ray crosses, and the side of the ring the point is on.
    return reach > s + 1e-6 ? k + 1 : -1;
  }
  return -1;
}

/**
 * The triangles that fill `ring` round the node at (x, z), as indices of its
 * points, -1 for the node. A fan from the node where every point can be
 * seen from it. Where one cannot, as where a road curves back round its
 * neighbour before they part, the ring's ears are cut off one by one.
 */
export function ringTriangles(ring: readonly number[], x: number, z: number): [number, number, number][] {
  const n = ring.length / 2;
  const px = (k: number) => ring[k * 2] ?? 0;
  const pz = (k: number) => ring[k * 2 + 1] ?? 0;
  /** Twice the area of the triangle a, b, c, above zero where it turns the way the ring does. */
  const turn = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const out: [number, number, number][] = [];
  let seen = true;
  let round = 0;
  for (let k = 0; k < n; k++) {
    const m = (k + 1) % n;
    const t = turn(x, z, px(k), pz(k), px(m), pz(m));
    if (t < -FOLD) seen = false;
    round += Math.atan2(t, (px(k) - x) * (px(m) - x) + (pz(k) - z) * (pz(m) - z));
    out.push([-1, k, m]);
  }
  if (seen && round < 2 * Math.PI + 1) return out;
  out.length = 0;
  const left: number[] = [];
  for (let k = 0; k < n; k++) {
    const p = left[left.length - 1];
    if (p === undefined || Math.hypot(px(k) - px(p), pz(k) - pz(p)) > 1e-6) left.push(k);
  }
  while (left.length > 3 && Math.hypot(px(left[0] ?? 0) - px(left[left.length - 1] ?? 0), pz(left[0] ?? 0) - pz(left[left.length - 1] ?? 0)) <= 1e-6) left.pop();
  while (left.length > 3) {
    const m = left.length;
    let ear = -1;
    let best = -Infinity;
    for (let k = 0; k < m; k++) {
      const [a, b, c] = [left[(k + m - 1) % m] ?? 0, left[k] ?? 0, left[(k + 1) % m] ?? 0];
      const area = turn(px(a), pz(a), px(b), pz(b), px(c), pz(c));
      if (area < -1e-9) continue;
      const holds = left.some((q) => {
        if (q === a || q === b || q === c) return false;
        const [qx, qz] = [px(q), pz(q)];
        return turn(px(a), pz(a), px(b), pz(b), qx, qz) > 1e-9 && turn(px(b), pz(b), px(c), pz(c), qx, qz) > 1e-9 && turn(px(c), pz(c), px(a), pz(a), qx, qz) > -1e-9;
      });
      if (holds) continue;
      // The roundest ear first, so no long sliver crosses a slope.
      const around = Math.hypot(px(b) - px(a), pz(b) - pz(a)) + Math.hypot(px(c) - px(b), pz(c) - pz(b)) + Math.hypot(px(a) - px(c), pz(a) - pz(c));
      const good = area / (around * around);
      if (good > best) {
        best = good;
        ear = k;
      }
    }
    // A ring that crosses itself runs out of ears: what is left is a sliver.
    if (ear < 0) break;
    out.push([left[(ear + m - 1) % m] ?? 0, left[ear] ?? 0, left[(ear + 1) % m] ?? 0]);
    left.splice(ear, 1);
  }
  if (left.length === 3) out.push([left[0] ?? 0, left[1] ?? 0, left[2] ?? 0]);
  return out;
}

/** Twice the area, square metres, a triangle of a ring's fan may fold back by before the ring is filled another way. */
const FOLD = 0.05;

/** How far `seg` is cut back at `node`, given the junction there. */
export function trimAt(junction: Junction | null, seg: number): number {
  if (!junction) return 0;
  const i = junction.segs.indexOf(seg);
  return i < 0 ? 0 : (junction.trims[i] ?? 0);
}

// ---------------------------------------------------------------------------
// Mesh building

/** Linear RGB from sRGB hex, as the renderer's working space wants. */
export function linearRgb(hex: number): [number, number, number] {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return [f((hex >> 16) & 255), f((hex >> 8) & 255), f(hex & 255)];
}

class Mesh {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];
  /** City lines only: the side each vertex is pushed to, and the road's half-width. */
  readonly sides: number[] = [];
  readonly halves: number[] = [];
  /** With `withSegs`: the road segment each vertex draws, or -1 for a junction or anything else no one segment owns (issue #482). */
  readonly segs: number[] = [];
  /** With `withSegs`: which side of its segment each vertex is on, 1 where cars drive from A to B, -1 the other side, 0 for neither (#568). */
  readonly trafficSides: number[] = [];
  /** With `withWear`: the share of its paint each vertex's segment has lost (M5.5-07). */
  readonly wears: number[] = [];
  /** The segment the next vertices draw, and the side of it they are on: the sign, and how far across the road as its size, metres from the centre line. */
  seg = -1;
  side = 0;
  /** The share of its paint the next vertices have lost, with `withWear`. */
  wear = 0;
  vertices = 0;

  constructor(
    readonly withSegs = false,
    readonly withWear = false,
  ) {}

  vertex(x: number, y: number, z: number, rgb: readonly number[]): number {
    this.positions.push(x, y, z);
    this.colors.push(rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0);
    if (this.withSegs) {
      this.segs.push(this.seg);
      this.trafficSides.push(this.side);
    }
    if (this.withWear) this.wears.push(this.wear);
    return this.vertices++;
  }

  /** A triangle that faces up, whichever way round its corners come. */
  triangle(a: number, b: number, c: number): void {
    const p = this.positions;
    const ax = p[a * 3] ?? 0;
    const az = p[a * 3 + 2] ?? 0;
    const cross = ((p[b * 3 + 2] ?? 0) - az) * ((p[c * 3] ?? 0) - ax) - ((p[b * 3] ?? 0) - ax) * ((p[c * 3 + 2] ?? 0) - az);
    if (Math.abs(cross) < 1e-9) return;
    if (cross > 0) this.indices.push(a, b, c);
    else this.indices.push(a, c, b);
  }

  quad(a: number, b: number, c: number, d: number): void {
    // a-b along one side, d-c along the other.
    this.triangle(a, b, c);
    this.triangle(a, c, d);
  }

  done(): MeshArrays {
    return {
      positions: Float32Array.from(this.positions),
      normals: Float32Array.from(this.normals),
      colors: Float32Array.from(this.colors),
      sides: Float32Array.from(this.sides),
      halves: Float32Array.from(this.halves),
      segs: Float32Array.from(this.segs),
      trafficSides: Float32Array.from(this.trafficSides),
      wears: Float32Array.from(this.wears),
      indices: this.vertices > 0xffff ? Uint32Array.from(this.indices) : Uint16Array.from(this.indices),
    };
  }
}

/** One mesh's arrays. `normals` is empty for unlit meshes; `sides` and `halves` are for city lines only; `segs` for the surface and the city lines only. */
export interface MeshArrays {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  sides: Float32Array;
  halves: Float32Array;
  /** By vertex, the road segment it draws, or -1 for none, which the traffic colour reads (issue #482). Empty when the mesh keeps none. */
  segs: Float32Array;
  /**
   * By vertex, beside `segs`: above 0 on the side of its segment where cars
   * drive from A to B, below 0 on the other, 0 for neither. Interpolated
   * across the road, it changes sign on the centre line, and the traffic
   * colour reads each half's own direction (#568). On the road surface its
   * size is the metres from the centre line, which the asphalt's wheel
   * tracks read (M5.5-07); on the city lines it is 1. Empty when the mesh
   * keeps no segments.
   */
  trafficSides: Float32Array;
  /** By vertex, the share of its paint the segment it is painted on has lost (`paintWear`, M5.5-07). Markings only; empty elsewhere. */
  wears: Float32Array;
  indices: Uint16Array | Uint32Array;
}

/** A chunk's road geometry: one mesh per zoom band layer. */
export interface RoadChunkGeometry {
  /** Road surfaces and junctions. */
  surface: MeshArrays;
  /** Lane markings and one-way arrows. */
  markings: MeshArrays;
  /** The marks in bus and bike lanes and the lines beside them (M6-02), apart from `markings` since Low and the district band leave them out. */
  laneMarks: MeshArrays;
  /** Avenues and highways as lines, for the city band. */
  lines: MeshArrays;
  /** Tunnel portals (M5-09): above the ground, so drawn with the roads on it even when the tunnel's own road is not. */
  portals: MeshArrays;
  /** The mound of earth each portal is set into, drawn with the terrain's material. Its normals are its own; its colours are unused. */
  cover: MeshArrays;
  /** Segments and junctions drawn. */
  segments: number;
  junctions: number;
  /** Traffic lights and yield signs to stand in this chunk: x, y, z and turn about y for each, `PROP_STRIDE` numbers apiece. */
  signals: Float32Array;
  yields: Float32Array;
  /** The bridge piers in this chunk that stand in water, for their wakes (M5.5-06): x, z and the radius of the pier's footprint, `WAKE_STRIDE` numbers apiece. */
  wakes: Float32Array;
}

/**
 * The share of its paint a road's markings have lost (M5.5-07): between the
 * type's `least` and `most` in `ROAD_LOOK.paintWear`, by a hash of `id`, so
 * each street wears its own amount on every load and for every player, with
 * no state. `id` is twice a segment's id, or twice a node's plus one for
 * the paint at a junction.
 */
export function paintWear(id: number, typeId: string): number {
  let h = Math.imul(id ^ 0x2c1b3c6d, 0x297a2d39);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  const u = (h >>> 0) / 4294967296;
  const w = ROAD_LOOK.paintWear[typeId] ?? ROAD_LOOK.paintWearDefault;
  return w.least + (w.most - w.least) * u;
}

/** Numbers per prop in `RoadChunkGeometry.signals`, `yields` and `lamps`: x, y, z and turn about y. */
export const PROP_STRIDE = 4;

/** Numbers per pier in `RoadChunkGeometry.wakes`: x, z and the radius of its footprint, metres. */
export const WAKE_STRIDE = 3;

/** A square tile of a chunk's mesh: its column and row in the chunk, and the triangles whose middle falls in it. */
export interface MeshTile {
  col: number;
  row: number;
  arrays: MeshArrays;
}

/**
 * Splits `a` into square tiles `size` metres on a side, `perSide` to a side,
 * starting at (x0, z0), so a renderer can draw only the tiles near the camera
 * (issue 264). Each triangle goes whole to the tile its middle falls in, or
 * the nearest edge tile, with copies of only the vertices it uses. Tiles with
 * no triangles are left out. Triangle order within a tile is kept.
 */
export function tileMesh(a: MeshArrays, x0: number, z0: number, size: number, perSide: number): MeshTile[] {
  const tris = a.indices.length / 3;
  const pos = a.positions;
  const tileOf = new Int32Array(tris);
  const counts = new Int32Array(perSide * perSide);
  const clamp = (v: number) => Math.min(perSide - 1, Math.max(0, Math.floor(v)));
  for (let t = 0; t < tris; t++) {
    let x = 0;
    let z = 0;
    for (let k = 0; k < 3; k++) {
      const v = a.indices[t * 3 + k] ?? 0;
      x += pos[v * 3] ?? 0;
      z += pos[v * 3 + 2] ?? 0;
    }
    const tile = clamp((x / 3 - x0) / size) + perSide * clamp((z / 3 - z0) / size);
    tileOf[t] = tile;
    counts[tile] = (counts[tile] ?? 0) + 1;
  }
  // Triangles by tile, in their order within each (a counting sort).
  const starts = new Int32Array(counts.length + 1);
  for (let tile = 0; tile < counts.length; tile++) starts[tile + 1] = (starts[tile] ?? 0) + (counts[tile] ?? 0);
  const order = new Int32Array(tris);
  const fill = starts.slice(0, counts.length);
  for (let t = 0; t < tris; t++) {
    const tile = tileOf[t] ?? 0;
    order[fill[tile] ?? 0] = t;
    fill[tile] = (fill[tile] ?? 0) + 1;
  }
  const out: MeshTile[] = [];
  const remap = new Int32Array(pos.length / 3).fill(-1);
  for (let tile = 0; tile < counts.length; tile++) {
    if ((counts[tile] ?? 0) === 0) continue;
    const used: number[] = [];
    const indices: number[] = [];
    for (let i = starts[tile] ?? 0; i < (starts[tile + 1] ?? 0); i++) {
      const t = order[i] ?? 0;
      for (let k = 0; k < 3; k++) {
        const v = a.indices[t * 3 + k] ?? 0;
        if (remap[v] === -1) {
          remap[v] = used.length;
          used.push(v);
        }
        indices.push(remap[v] ?? 0);
      }
    }
    const pick = (src: Float32Array, width: number): Float32Array => {
      if (src.length === 0) return new Float32Array(0);
      const dst = new Float32Array(used.length * width);
      for (let i = 0; i < used.length; i++) dst.set(src.subarray((used[i] ?? 0) * width, ((used[i] ?? 0) + 1) * width), i * width);
      return dst;
    };
    out.push({
      col: tile % perSide,
      row: Math.floor(tile / perSide),
      arrays: {
        positions: pick(a.positions, 3),
        normals: pick(a.normals, 3),
        colors: pick(a.colors, 3),
        sides: pick(a.sides, 2),
        halves: pick(a.halves, 1),
        segs: pick(a.segs, 1),
        trafficSides: pick(a.trafficSides, 1),
        wears: pick(a.wears, 1),
        indices: used.length > 0xffff ? Uint32Array.from(indices) : Uint16Array.from(indices),
      },
    });
    for (const v of used) remap[v] = -1;
  }
  return out;
}

/**
 * Writes into `out` the props of `data` standing within `within` metres of
 * (x, z) across the ground, in their order, and returns how many there are
 * (issue 264). `out` must hold all of `data`.
 */
export function propsWithin(data: Float32Array, x: number, z: number, within: number, out: Float32Array): number {
  const r2 = within * within;
  let n = 0;
  for (let o = 0; o < data.length; o += PROP_STRIDE) {
    const dx = (data[o] ?? 0) - x;
    const dz = (data[o + 2] ?? 0) - z;
    if (dx * dx + dz * dz > r2) continue;
    out.set(data.subarray(o, o + PROP_STRIDE), n * PROP_STRIDE);
    n++;
  }
  return n;
}

/** Whether `type` gets zebra crossings. */
function crosses(type: RoadType): boolean {
  return ROADS.crossings.types.includes(type.id);
}

/**
 * Where segment `seg`'s zebra crossings lie, as distances from node A: one
 * at each end that is a junction of three or more roads, when the segment
 * is on the ground and of a type that has them, and the crossing with a gap
 * each side fits between the cut and the segment's middle. `t0` and `t1`
 * are the cuts. Null at an end with none. Each end depends only on its own
 * junction, since a junction never cuts a road back past its middle, so a
 * change at one end never moves the crossing at the other.
 */
export function crossingsOf(
  net: RoadNet,
  seg: number,
  f: SegPath,
  t0: number,
  t1: number,
  junctions: (node: number) => Junction | null,
): { a: [number, number] | null; b: [number, number] | null } {
  const none = { a: null, b: null };
  if (!crosses(f.type) || isRaised(net, seg) || net.segLevelA[seg] === LEVEL_BRIDGE) return none;
  const c = ROADS.crossings;
  // Where a junction's cut runs on past the node onto this road, its crossing lies past the cut here.
  const at = (node: number) => {
    const j = junctions(node);
    return !!j && (j.segs.length >= 3 || (j.within !== undefined && trimAt(j, seg) > 0 && trimAt(j, seg) < f.length)) && nodeLift(net, node) === 0;
  };
  const room = 2 * c.gap + c.length;
  const atA = f.length / 2 - t0 >= room && at(net.segA[seg] ?? NONE);
  const atB = t1 - f.length / 2 >= room && at(net.segB[seg] ?? NONE);
  return {
    a: atA ? [t0 + c.gap, t0 + c.gap + c.length] : null,
    b: atB ? [t1 - c.gap - c.length, t1 - c.gap] : null,
  };
}

/**
 * The surface colour of a road of `type`, as hex. A type of the player's own
 * (M5.6-06) has no colour listed, and takes the built-in type's that it is
 * most like: its kind's, and for a plain road the one-way's, the street's
 * or the avenue's by class. So a two-lane ramp of one's own is a ramp's grey,
 * not a street's paler one.
 */
export function surfaceHex(type: RoadType): number {
  const own = ROADS.surface[type.id];
  if (own !== undefined) return own;
  const like = type.kind === "road" ? (type.oneWay ? "oneWay" : type.class === "small" ? "street" : "avenue") : type.kind === "roundabout" ? "roundabout1" : type.kind;
  return ROADS.surface[like] ?? ROADS.surfaceDefault;
}

const surfaceColour = (type: RoadType) => linearRgb(surfaceHex(type));

/**
 * Metres of a road of `type`'s width each sidewalk takes, 0 for none: the sidewalk slot at its edges (M5.6-03).
 * Every built-in row has the same sidewalk both sides or none; a row with a sidewalk on one side only, which the
 * road builder (#818) will allow, draws none until the sidewalks are drawn a side at a time.
 */
export function sidewalkWidth(type: RoadType): number {
  return Math.min(edgeSidewalk(type, -1), edgeSidewalk(type, 1));
}

/** Half the width of a road of `type`'s carriageway, between its kerbs: its width less the sidewalks. */
export function carriageHalf(type: RoadType): number {
  return type.width / 2 - sidewalkWidth(type);
}

/** A painted line along a road: offset from the centre along the frame normal (-dz, dx), which is to the right of A to B, colour, dashed or solid, and what it marks. */
interface Paint {
  offset: number;
  rgb: readonly number[];
  dashed: boolean;
  role: PaintRole;
}

/** The lines painted on a road of `type`, from its row of slots (`slotPaint`, M5.6-03). */
export function paintFor(type: RoadType): Paint[] {
  const white = linearRgb(ROADS.markings.white);
  const yellow = linearRgb(ROADS.markings.yellow);
  return slotPaint(type).map((p) => ({ offset: p.offset, rgb: p.colour === "white" ? white : yellow, dashed: p.dashed, role: p.role }));
}

/** How far in from the kerb of a road of `type` its white edge line is, or undefined for a road with none: where a gore's channelizing line starts. */
function edgeLineInset(type: RoadType): number | undefined {
  let inset: number | undefined;
  for (const p of slotPaint(type)) {
    if (p.role !== "edge" || p.dashed || p.colour !== "white") continue;
    const d = type.width / 2 - Math.abs(p.offset);
    inset = inset === undefined ? d : Math.min(inset, d);
  }
  return inset;
}

/** A two-way road across, as a taper reads it: offsets to one side of its centre line, chosen by `sectionOf`'s `sign`. */
interface Section {
  /** The gap between the two directions' lanes, from its lower offset to its higher: a median, or no width where they meet. */
  split: [number, number];
  /** The concrete or grass in that gap, or null for none. */
  median: SurfaceBand | null;
  /** The lines where the two directions meet, by offset: the centre line's, or the lines along each side of a median. */
  centre: Paint[];
  /** The rest of the lines on the lower side (0) and the higher (1): the lane lines from the centre out, and the outermost edge line, if any. */
  sides: [SectionSide, SectionSide];
}

interface SectionSide {
  lanes: number[];
  edge: number | null;
}

/** The layout of a two-way road of `type`, with offsets along its frame normal for `sign` 1 and against it for -1. */
function sectionOf(type: RoadType, sign: 1 | -1): Section {
  // Lanes run backward left of the split and forward right of it (roads.json, `widthClasses`).
  let lo = -Infinity;
  let hi = Infinity;
  for (const s of stripsOf(type)) {
    if (s.direction === "backward") lo = Math.max(lo, s.to);
    if (s.direction === "forward") hi = Math.min(hi, s.from);
  }
  const split: [number, number] = sign > 0 ? [lo, hi] : [-hi, -lo];
  const band = surfaceBands(type).find((b) => !isPaved(b.surface) && b.from >= lo - 1e-9 && b.to <= hi + 1e-9);
  const median = band ? (sign > 0 ? band : { surface: band.surface, from: -band.to, to: -band.from }) : null;
  const centre: Paint[] = [];
  const sides: [SectionSide, SectionSide] = [
    { lanes: [], edge: null },
    { lanes: [], edge: null },
  ];
  for (const p of paintFor(type)) {
    // A bus or bike lane stops at the taper, as at any junction, and its line with it (M6-02).
    if (p.role === "sideLane") continue;
    const offset = p.offset * sign;
    if (p.role === "centre" || (offset > split[0] && offset < split[1])) {
      centre.push({ ...p, offset });
      continue;
    }
    const side = sides[offset > split[0] ? 1 : 0] as SectionSide;
    if (p.role === "lane") side.lanes.push(offset);
    else if (side.edge === null || Math.abs(offset) > Math.abs(side.edge)) side.edge = offset;
  }
  centre.sort((a, b) => a.offset - b.offset);
  sides[0].lanes.sort((a, b) => b - a);
  sides[1].lanes.sort((a, b) => a - b);
  return { split, median, centre, sides };
}

/** The sections of the narrow and the wide road of taper `t`, both with offsets as the taper's, to the left looking away from the node. */
function taperSections(t: Taper, wide: RoadType, wideFromA: boolean): { n: Section; w: Section } {
  return { n: sectionOf(t.path.type, t.fromA ? 1 : -1), w: sectionOf(wide, wideFromA ? -1 : 1) };
}

/** Whether the lines where two roads' directions meet are the same paint, so a taper carries each into the other's. */
function sameCentre(n: Section, w: Section): boolean {
  return n.centre.length === w.centre.length && n.centre.every((p, i) => p.dashed === w.centre[i]?.dashed && p.rgb.every((c, k) => c === w.centre[i]?.rgb[k]));
}

/**
 * The median over taper `t`: its edges at `s` metres from the node, and its
 * colours at the cut and the node; null when neither road has one. Between
 * two medians its edges run from one's to the other's. Where only one road
 * has one it narrows to a point between the other's directions, by the far
 * end of the taper, or by half way where the centre lines change there.
 */
function taperMedian(t: Taper, { n, w }: { n: Section; w: Section }, raised: boolean): { at: (s: number) => [number, number]; from: readonly number[]; to: readonly number[] } | null {
  const a = n.median;
  const b = w.median;
  if (!a && !b) return null;
  // Off the ground a verge is a strip of the deck's concrete, as along a road.
  const colour = (m: SurfaceBand) => linearRgb(bandHex(raised ? "median" : m.surface, 0));
  const point = (o: Section): [number, number] => {
    const mid = (o.split[0] + o.split[1]) / 2;
    return [mid, mid];
  };
  const cut = a ? [a.from, a.to] : point(n);
  const node = b ? [b.from, b.to] : point(w);
  const half = t.length / 2;
  const share = (a && b) || sameCentre(n, w) ? (s: number) => t.widened(s) : a ? (s: number) => taperShape((t.length - s) / half) : (s: number) => taperShape(1 - s / half);
  const from = colour((a ?? b) as SurfaceBand);
  const to = colour((b ?? a) as SurfaceBand);
  const edge = (k: number, s: number) => (cut[k] ?? 0) + ((node[k] ?? 0) - (cut[k] ?? 0)) * share(s);
  return { at: (s) => [edge(0, s), edge(1, s)], from, to };
}

/**
 * Draws taper `t` of junction `j` onto `surface` as quads between its
 * stations, its colour fading from the narrow road's at the cut to the
 * wide road's at the node and a median narrowing to a point or into the
 * other road's, then its lines onto `markings`. `at` makes a surface
 * vertex. `raised` is whether it is off the ground.
 */
function drawTaper(
  surface: Mesh,
  markings: Mesh,
  t: Taper,
  j: Junction,
  at: (x: number, z: number, rgb: readonly number[]) => number,
  wideFromA: boolean,
  raised: boolean,
): void {
  const st = t.stations();
  const twoWay = !t.path.type.oneWay && !j.type.oneWay;
  const sections = twoWay ? taperSections(t, j.type, wideFromA) : null;
  const median = sections && t.length > 0 ? taperMedian(t, sections, raised) : null;
  const from = surfaceColour(t.path.type);
  const to = surfaceColour(j.type);
  const hr: number[] = [];
  const hl: number[] = [];
  let prev: number[] | null = null;
  const fade = (a: readonly number[], b: readonly number[], w: number) => [0, 1, 2].map((c) => (a[c] ?? 0) + ((b[c] ?? 0) - (a[c] ?? 0)) * w);
  for (const s of st) {
    const w = t.widened(s);
    const rgb = fade(from, to, w);
    const h = t.half(s);
    const r = t.point(s, -h);
    const l = t.point(s, h);
    const vr = at(r.x, r.z, rgb);
    const vl = at(l.x, l.z, rgb);
    const yr = surface.positions[vr * 3 + 1] ?? 0;
    const yl = surface.positions[vl * 3 + 1] ?? 0;
    hr.push(yr);
    hl.push(yl);
    // Pairs of vertices from right to left, a band of the surface between each two.
    const row = [vr];
    if (median) {
      const [m0, m1] = median.at(s);
      const concrete = fade(median.from, median.to, w);
      /** A vertex between the kerbs, on the plane across them, as a road's own bands are. */
      const between = (o: number, c: readonly number[]) => {
        const p = t.point(s, o);
        const v = at(p.x, p.z, c);
        surface.positions[v * 3 + 1] = yr + ((yl - yr) * (o + h)) / (2 * h);
        return v;
      };
      row.push(between(m0, rgb), between(m0, concrete), between(m1, concrete), between(m1, rgb));
    }
    row.push(vl);
    for (let k = 0; prev && k < row.length; k += 2) surface.quad(prev[k] ?? 0, row[k] ?? 0, row[k + 1] ?? 0, prev[k + 1] ?? 0);
    prev = row;
  }
  /** The surface's height at `s` from the node and `o` left of the centre line, on the plane across each station. */
  const y = (s: number, o: number): number => {
    const steps = st.length - 1;
    const f = t.length > 0 ? Math.min(steps, Math.max(0, (s / t.length) * steps)) : 0;
    const k = Math.min(steps - 1, Math.floor(f));
    const across = (i: number) => {
      const h = t.half(st[i] ?? 0);
      return (hr[i] ?? 0) + ((hl[i] ?? 0) - (hr[i] ?? 0)) * ((o + h) / (2 * h));
    };
    if (steps < 1) return across(0);
    return across(k) + (across(k + 1) - across(k)) * (f - k);
  };
  if (sections) taperMarkings(markings, t, j.type, sections, y);
}

/**
 * The lane lines over taper `t` into a road of type `wide`, carried from
 * where the narrow road's stop at its cut to where the wide road's start
 * at the node, widening as the kerbs do. Each lane line meets the wide
 * road's line as many lanes from the centre; the line of a lane only the
 * wide road has runs the third of the taper by the wide road, bending
 * toward the narrow road's edge line, and the wide road's own edge line
 * starts from that line too when the narrow road has none. Dashes keep the narrow road's
 * spacing. The lines along a median close up into a double centre line as it
 * narrows (`taperMedian`). Where the two roads' centre lines differ, each is
 * drawn over its own half. `y` is the surface's height at a distance from
 * the node and an offset.
 */
function taperMarkings(mesh: Mesh, t: Taper, wide: RoadType, { n, w }: { n: Section; w: Section }, y: (s: number, o: number) => number): void {
  const length = t.length;
  if (length < 1) return;
  const path = t.path;
  const m = ROADS.markings;
  const white = linearRgb(m.white);
  /** Lines as offsets at the cut and at the node. With a `span`, only between those distances from the node; `within` it, the whole shift from one offset to the other is made there. */
  const lines: { from: number; to: number; rgb: readonly number[]; dashed: boolean; span?: [number, number]; within?: boolean }[] = [];
  for (const k of [0, 1] as const) {
    const a = n.sides[k];
    const b = w.sides[k];
    const sign = k === 1 ? 1 : -1;
    // A line that is not there starts or ends where the edge line would be.
    const aEdge = a.edge ?? sign * (carriageHalf(path.type) - m.edgeInset);
    const bEdge = b.edge ?? sign * (carriageHalf(wide) - m.edgeInset);
    for (let i = 0; i < Math.max(a.lanes.length, b.lanes.length); i++) {
      // The line of a lane that only one road has stops a third of the way from that road, as the merge starts.
      const span: [number, number] | undefined = i >= a.lanes.length ? [0, length / 3] : i >= b.lanes.length ? [(2 * length) / 3, length] : undefined;
      lines.push({ from: a.lanes[i] ?? aEdge, to: b.lanes[i] ?? bEdge, rgb: white, dashed: true, ...(span ? { span } : {}) });
    }
    if (a.edge !== null || b.edge !== null) lines.push({ from: aEdge, to: bEdge, rgb: white, dashed: false });
  }
  if (sameCentre(n, w)) {
    n.centre.forEach((p, i) => lines.push({ from: p.offset, to: w.centre[i]?.offset ?? p.offset, rgb: p.rgb, dashed: p.dashed }));
  } else {
    const o = m.doubleGap / 2 + m.width / 2;
    /** Where line `i` of road `r` is by half way: the two along a median close up between the other road's directions. */
    const closed = (r: Section, other: Section, i: number) =>
      r.centre.length === 2 && r.split[1] > r.split[0] ? (other.split[0] + other.split[1]) / 2 + (i === 0 ? -o : o) : (r.centre[i]?.offset ?? 0);
    n.centre.forEach((p, i) => lines.push({ from: p.offset, to: closed(n, w, i), rgb: p.rgb, dashed: p.dashed, span: [length / 2, length], within: true }));
    w.centre.forEach((p, i) => lines.push({ from: closed(w, n, i), to: p.offset, rgb: p.rgb, dashed: p.dashed, span: [0, length / 2], within: true }));
  }
  const st = t.stations();
  const period = m.dash + m.gap;
  const lift = ROADS.markingLift;
  /** Paints one line from `s0` to `s1` metres from the node, with `at` giving its offset there. */
  const stroke = (s0: number, s1: number, at: (s: number) => number, rgb: readonly number[]) => {
    const pts = [s0, ...st.filter((s) => s > s0 + 1e-3 && s < s1 - 1e-3), s1];
    const edge = (s: number): [number, number] => {
      const o = at(s);
      const a = t.point(s, o - m.width / 2);
      const b = t.point(s, o + m.width / 2);
      return [mesh.vertex(a.x, y(s, o - m.width / 2) + lift, a.z, rgb), mesh.vertex(b.x, y(s, o + m.width / 2) + lift, b.z, rgb)];
    };
    let prev = edge(s0);
    for (let k = 1; k < pts.length; k++) {
      const next = edge(pts[k] ?? 0);
      mesh.quad(prev[0], next[0], next[1], prev[1]);
      prev = next;
    }
  };
  // Dashes at the narrow road's places along its own length, so they run on from its strip.
  const toPath = (s: number) => (t.fromA ? s : path.length - s);
  for (const line of lines) {
    const [lo, hi] = line.span ?? [0, length];
    const at = (s: number) => line.from + (line.to - line.from) * (line.within ? taperShape((hi - s) / (hi - lo)) : t.widened(s));
    if (!line.dashed) {
      stroke(lo, hi, at, line.rgb);
      continue;
    }
    const p0 = Math.min(toPath(lo), toPath(hi));
    const p1 = Math.max(toPath(lo), toPath(hi));
    for (let start = Math.floor(p0 / period) * period; start < p1; start += period) {
      const a = Math.max(p0, start);
      const b = Math.min(p1, start + m.dash);
      if (b - a <= 1e-3) continue;
      const sa = t.fromA ? a : path.length - b;
      const sb = t.fromA ? b : path.length - a;
      stroke(sa, sb, at, line.rgb);
    }
  }
}

/**
 * Merge arrows on the wide road of taper junction `j`, in each lane that
 * ends where it narrows into the taper, for traffic driving toward it on
 * the right. Each runs along its lane and bends toward the lane that goes
 * on, tip `mergeArrow.before` metres short of the node. None on a bridge,
 * where a one-way meets, or on a wide road too short to hold one.
 */
function mergeArrows(mesh: Mesh, net: RoadNet, terrain: Terrain, j: Junction): void {
  if (j.taper === undefined) return;
  const wideSeg = j.segs[1 - j.taper] ?? 0;
  const narrowType = roadTypeOf(net, j.segs[j.taper] ?? 0);
  if (net.segLevelA[wideSeg] === LEVEL_BRIDGE || isEvenGrade(net, wideSeg) || narrowType.oneWay || j.type.oneWay) return;
  const path = segPath(net, wideSeg);
  const fromA = net.segA[wideSeg] === j.node;
  const raised = isRaised(net, wideSeg);
  const m = ROADS.markings;
  const a = m.mergeArrow;
  const keep = Math.max(1, Math.floor(narrowType.lanes / 2));
  const lanes = Math.floor(path.type.lanes / 2);
  if (lanes <= keep) return;
  // Lane centres from the centre line out, as the row of slots lays them (M5.6-03).
  const centres = drivingOffsets(path.type, true);
  // Along the lane toward the taper, then turned toward the centre line.
  const tx = Math.cos(a.turn);
  const tz = Math.sin(a.turn);
  const tail = a.before + a.straight + (a.bend + m.arrowHead.length) * tx;
  if (tail > path.length / 2) return;
  const white = linearRgb(m.white);
  const lift = ROADS.markingLift;
  for (let k = keep; k < lanes; k++) {
    // Traffic driving toward the node keeps to the negative side of the road's normal there.
    const centre = centres[k] ?? 0;
    /** A point `along` metres from the tail toward the taper and `inward` toward the centre line, on the strip's surface. */
    const at = (along: number, inward: number): number => {
      const s = tail - along;
      const p = taperPoint(path, fromA, s, inward - centre);
      const t = fromA ? s : path.length - s;
      let h = heightAt(terrain, p.x, p.z);
      if (raised) {
        const c = path.point(t);
        h = heightAt(terrain, c.x, c.z) + levelLift(net, wideSeg, t, path.length);
      }
      return mesh.vertex(p.x, h + lift, p.z, white);
    };
    const sw = m.arrowShaft.width / 2;
    // The straight part, then the bent part, square to their own directions.
    const bx = a.straight + a.bend * tx;
    const bz = a.bend * tz;
    mesh.quad(at(0, -sw), at(a.straight, -sw), at(a.straight, sw), at(0, sw));
    mesh.quad(at(a.straight + sw * tz, -sw * tx), at(bx + sw * tz, bz - sw * tx), at(bx - sw * tz, bz + sw * tx), at(a.straight - sw * tz, sw * tx));
    const hw = m.arrowHead.width / 2;
    mesh.triangle(at(bx + hw * tz, bz - hw * tx), at(bx + m.arrowHead.length * tx, bz + m.arrowHead.length * tz), at(bx - hw * tz, bz + hw * tx));
  }
}

/** Heights of one piece of a strip: right and left kerb at its start and end. */
interface Piece {
  t0: number;
  t1: number;
  r0: number;
  l0: number;
  r1: number;
  l1: number;
}

/** Height on a strip piece at distance `t` and offset `o` from the centre, on the plane the surface draws. */
function pieceHeight(f: SegPath, p: Piece, t: number, o: number): number {
  const u = p.t1 > p.t0 ? (t - p.t0) / (p.t1 - p.t0) : 0;
  const v = (o + f.half) / (2 * f.half);
  const h0 = p.r0 + (p.l0 - p.r0) * v;
  const h1 = p.r1 + (p.l1 - p.r1) * v;
  return h0 + (h1 - h0) * u;
}

/** Builds the road meshes of chunk `chunk` from the segments and nodes that might draw in it. */
export function buildRoadChunk(
  net: RoadNet,
  terrain: Terrain,
  chunk: number,
  segs: Iterable<number>,
  nodes: Iterable<number>,
  junctions: (node: number) => Junction | null = (node) => junctionAt(net, node),
): RoadChunkGeometry {
  const surface = new Mesh(true);
  const markings = new Mesh(false, true);
  const laneMarks = new Mesh(false, true);
  const lines = new Mesh(true);
  const portals = new Mesh();
  const cover = new Mesh();
  const normal = new Float32Array(3);
  const m = ROADS.markings;
  let segCount = 0;
  let junctionCount = 0;
  const signals: number[] = [];
  const yields: number[] = [];
  const wakes: number[] = [];

  const ground = (mesh: Mesh, x: number, z: number, rgb: readonly number[]): number => {
    const v = mesh.vertex(x, heightAt(terrain, x, z), z, rgb);
    normalAt(terrain, x, z, normal, 0);
    mesh.normals.push(normal[0] ?? 0, normal[1] ?? 1, normal[2] ?? 0);
    return v;
  };

  const deck = bridgeDeckLevel(terrain.waterLevel);
  const sorted = [...segs].sort((a, b) => a - b);
  for (const seg of sorted) {
    if (!liveRoadSegment(net, seg)) continue;
    const { f, t0, t1, isBridge, raised, bridge, deckAt, body, cross, openings } = segmentDraw(net, terrain, seg, deck, junctions);
    const st = body;
    const below = isBelow(net, seg);
    const groundUnder = (t: number): number => {
      const p = f.point(t);
      return heightAt(terrain, p.x, p.z);
    };
    /** A surface vertex: on the ground, or on a bridge's deck facing straight up. */
    const onRoad = (x: number, z: number, t: number): number => {
      if (!bridge) return ground(surface, x, z, rgb);
      const v = surface.vertex(x, deckAt(t), z, rgb);
      surface.normals.push(0, 1, 0);
      return v;
    };
    const inChunk = (mid: number) => {
      const p = f.point(mid);
      return chunkAt(p.x, p.z) === chunk;
    };
    const lineColour = cityLineColour(f.type);
    const lineRgb = lineColour === undefined ? null : linearRgb(lineColour);
    const rgb = surfaceColour(f.type);
    const asphaltHex = surfaceHex(f.type);
    // The surface across the road from its row of slots (M5.6-03): asphalt, a concrete median, a grass verge.
    // A deck carries the same row, but no grass: off the ground a verge is a strip of the deck's concrete.
    const bands = surfaceBands(f.type).map((b) => {
      const surface = bridge && b.surface === "verge" ? "median" : b.surface;
      return { ...b, rgb: surface === "asphalt" ? rgb : linearRgb(bandHex(surface, asphaltHex)) };
    });
    // Where a gore opens a side, the bands outside its outermost paving, a verge or a median slot of concrete, are
    // drawn as asphalt there: traffic crosses them to leave or join (#996).
    const pavedBands = bands.filter((b) => isPaved(b.surface));
    const leftmost = Math.max(...pavedBands.map((b) => b.to));
    const rightmost = Math.min(...pavedBands.map((b) => b.from));
    const outside = (b: SurfaceBand, side: number) =>
      !isPaved(b.surface) && (side > 0 ? b.from >= leftmost - 1e-6 : b.to <= rightmost + 1e-6);
    const paints = paintFor(f.type);
    // The edge lines that give way where a road leaves or joins across a gore: the outermost on each side.
    const outerEdge = Math.max(0, ...paints.filter((p) => p.role === "edge").map((p) => Math.abs(p.offset)));
    markings.wear = paintWear(seg * 2, f.type.id);
    laneMarks.wear = markings.wear;
    // Lane lines and arrows stop short of a crossing.
    const paintFrom = cross.a ? cross.a[1] + m.width + ROADS.crossings.gap : t0;
    const paintTo = cross.b ? cross.b[0] - m.width - ROADS.crossings.gap : t1;
    // Where this road joins a ring, its traffic gives way: teeth across the lanes that bring it in (#828).
    const giveWay = isRingSeg(net, seg) ? { a: false, b: false } : { a: entersRing(net, net.segA[seg] ?? NONE), b: entersRing(net, net.segB[seg] ?? NONE) };
    let drew = false;

    // City lines run the whole centre line; they are one colour and unlit, so overlaps at junctions do not show.
    if (lineRgb) {
      // Far away, so a curve gets fewer pieces than its surface.
      const lst = f.stations(0, f.length, ROADS.cityLines.sampleStep, ROADS.curves.lineTurn);
      let prev: [number, number] | null = null;
      for (let k = 0; k + 1 < lst.length; k++) {
        const s0 = lst[k] ?? 0;
        const s1 = lst[k + 1] ?? 0;
        const mid = (s0 + s1) / 2;
        if (!inChunk(mid)) {
          prev = null;
          continue;
        }
        const pair = (t: number): [number, number] => {
          const { x, z, nx, nz } = f.frame(t);
          const y = bridge ? deckAt(t) : heightAt(terrain, x, z);
          // Cars from A to B keep to the +n side (car-path.ts), so that half takes their colour (#568).
          lines.side = -1;
          const r = lines.vertex(x, y, z, lineRgb);
          lines.sides.push(-nx, -nz);
          lines.halves.push(f.half);
          lines.side = 1;
          const l = lines.vertex(x, y, z, lineRgb);
          lines.sides.push(nx, nz);
          lines.halves.push(f.half);
          lines.side = 0;
          return [r, l];
        };
        lines.seg = seg;
        const start = prev ?? pair(s0);
        const end = pair(s1);
        lines.seg = -1;
        // Wound to face up once the sides are pushed apart.
        lines.indices.push(start[0], end[1], end[0], start[0], start[1], end[1]);
        prev = end;
        drew = true;
      }
    }

    // Surface and paint between the cuts.
    if (t1 - t0 > 1e-3) {
      const body = [t0, ...st.filter((t) => t > t0 + 1e-6 && t < t1 - 1e-6), t1];
      type Across = { v: number[]; hr: number; hl: number };
      let prev: Across | null = null;
      let prevOpen = 0;
      /** A vertex of a band of the surface at height `y`: facing the ground's way on the ground, straight up on a deck. */
      const bandVertex = (x: number, y: number, z: number, c: readonly number[]): number => {
        const v = surface.vertex(x, y, z, c);
        if (bridge) surface.normals.push(0, 1, 0);
        else {
          normalAt(terrain, x, z, normal, 0);
          surface.normals.push(normal[0] ?? 0, normal[1] ?? 1, normal[2] ?? 0);
        }
        return v;
      };
      for (let k = 0; k + 1 < body.length; k++) {
        const s0 = body[k] ?? 0;
        const s1 = body[k + 1] ?? 0;
        const mid = (s0 + s1) / 2;
        if (!inChunk(mid)) {
          prev = null;
          continue;
        }
        const edge = (t: number, open: number): Across => {
          const { x: cx, z: cz, nx, nz } = f.frame(t);
          if (bands.length === 1) {
            // Cars from A to B keep to the +n side (car-path.ts), so that half takes their colour (#568).
            // As far across as the edge is, so the asphalt finds its wheel tracks (M5.5-07); the traffic colour reads only the sign.
            surface.seg = seg;
            surface.side = -f.half;
            const r = onRoad(cx - nx * f.half, cz - nz * f.half, t);
            surface.side = f.half;
            const l = onRoad(cx + nx * f.half, cz + nz * f.half, t);
            surface.side = 0;
            surface.seg = -1;
            const p = surface.positions;
            return { v: [r, l], hr: p[r * 3 + 1] ?? 0, hl: p[l * 3 + 1] ?? 0 };
          }
          // Several bands across, from the row of slots (M5.6-03): the outer edges stand on the ground or the deck,
          // and the edges between lie on the plane across them, so the paint's plane (`pieceHeight`) stays on top.
          const hr = bridge ? deckAt(t) : heightAt(terrain, cx - nx * f.half, cz - nz * f.half);
          const hl = bridge ? deckAt(t) : heightAt(terrain, cx + nx * f.half, cz + nz * f.half);
          const v: number[] = [];
          for (const band of bands) {
            // Only paving takes the segment's traffic colour; a median or a verge keeps its own. A bus lane takes it too:
            // its red beside the overlay's would read as a jam (M6-02).
            surface.seg = isPaved(band.surface) ? seg : -1;
            // A band on one side of the centre line, beside a median, lays its wheel tracks out from its inner edge.
            const inner = band.from >= 0 ? band.from : band.to <= 0 ? -band.to : 0;
            const sign = band.from + band.to > 0 ? 1 : -1;
            for (const o of [band.from, band.to]) {
              // The traffic colour reads the sign, and the asphalt's wheel tracks the size; at the inner edge it leans into the band.
              const lateral = Math.abs(o) - inner;
              surface.side = inner > 0 || o === 0 ? sign * Math.max(lateral, 1e-3) : o;
              // Bicycles wear no wheel tracks: a bike lane is all lane edge, where the asphalt has none.
              if (band.surface === "bikeLane") surface.side = sign * 0.05;
              const y = hr + ((hl - hr) * (o + f.half)) / (2 * f.half);
              const opened = (open & 1 && outside(band, 1)) || (open & 2 && outside(band, -1));
              v.push(bandVertex(cx + nx * o, y, cz + nz * o, opened ? rgb : band.rgb));
            }
          }
          surface.side = 0;
          surface.seg = -1;
          return { v, hr, hl };
        };
        // Which sides a gore opens along this piece: 1 the left, 2 the right. A change starts the bands afresh, in their new colours.
        const open = (opensAt(openings, 1, mid) ? 1 : 0) | (opensAt(openings, -1, mid) ? 2 : 0);
        const start = prev && prevOpen === open ? prev : edge(s0, open);
        const end = edge(s1, open);
        prevOpen = open;
        for (let b = 0; b * 2 + 1 < start.v.length; b++) {
          surface.quad(start.v[b * 2] ?? 0, end.v[b * 2] ?? 0, end.v[b * 2 + 1] ?? 0, start.v[b * 2 + 1] ?? 0);
        }
        prev = end;
        drew = true;
        const piece: Piece = { t0: s0, t1: s1, r0: start.hr, l0: start.hl, r1: end.hr, l1: end.hl };
        for (const paint of paints) {
          // Where a ramp leaves or joins across a gore, the edge line on its side is dashed: traffic crosses it.
          const merge = !paint.dashed && paint.role === "edge" && Math.abs(paint.offset) >= outerEdge - 1e-6 && opensAt(openings, paint.offset > 0 ? 1 : -1, mid);
          paintPiece(paint.role === "sideLane" ? laneMarks : markings, f, piece, merge ? { ...paint, dashed: true } : paint, m.width, paintFrom, paintTo);
        }
        if (allForward(f.type)) arrows(markings, f, piece, paintFrom, paintTo);
        bayMarks(markings, f, piece, paintFrom, paintTo);
        sideLaneMarks(laneMarks, f, piece, paintFrom, paintTo);
        for (const span of [cross.a, cross.b]) if (span) zebra(markings, f, piece, span);
        if (giveWay.a) yieldTeeth(markings, f, piece, paintFrom, false);
        if (giveWay.b) yieldTeeth(markings, f, piece, paintTo, true);
        // No railings where a road dips below the ground on its way into a tunnel: the portal stands there instead.
        if (bridge && !(below && Math.min(deckAt(s0) - groundUnder(s0), deckAt(s1) - groundUnder(s1)) < ROADS.bridges.deckDepth)) bridgeSides(surface, f, s0, s1, deckAt, (side) => opensAt(openings, side, mid));
      }
    }
    if (isBridge) {
      for (const t of pierStations(f.length, deckAt, deck)) {
        const p = f.point(t);
        if (chunkAt(p.x, p.z) !== chunk) continue;
        const ground = heightAt(terrain, p.x, p.z);
        pier(surface, f, t, deckAt(t), ground);
        // A pier standing in the water leaves a wake (M5.5-06).
        if (ground < terrain.waterLevel) wakes.push(p.x, p.z, pierRadius(f));
      }
    } else if (raised) {
      for (const t of raisedPierStations(f.length)) {
        const p = f.point(t);
        const ground = heightAt(terrain, p.x, p.z);
        const top = deckAt(t);
        // A pier only where the deck stands above the ground: none under a tunnel or a ramp's foot.
        if (chunkAt(p.x, p.z) === chunk && top - ROADS.bridges.deckDepth > ground) {
          pier(surface, f, t, top, ground);
          // A bridge on an even grade (#967) can stand in water too, and its piers leave a wake as a bridge's do.
          if (ground < terrain.waterLevel) wakes.push(p.x, p.z, pierRadius(f));
        }
      }
    }
    // A portal where a road goes down into a tunnel meets the ground (M5-09), and at each end of a tunnel on an even grade (#967).
    for (const mouth of below ? portalsAt(net, seg, f.length, t0, t1) : []) {
      const p = f.point(mouth.t);
      if (chunkAt(p.x, p.z) === chunk) {
        const reach = coverReach(f.length, mouth.t, mouth.facing, (t) => groundUnder(t) - deckAt(t));
        const wings = wingReach(net, seg, mouth, t0, t1);
        portal(portals, cover, f, mouth.t, mouth.facing, heightAt(terrain, p.x, p.z), reach, wings, (x, z) => heightAt(terrain, x, z));
      }
    }
    if (drew) segCount++;
  }

  // The islands in the rings with a piece here: each piece draws its own wedge, in the chunk its node A is in.
  const islands = new Map<number, RingIsland | null>();
  const ringPieces: number[] = [];
  for (const node of nodes) {
    if (!liveNode(net, node) || chunkAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0) !== chunk) continue;
    for (const s of roadSegmentsAt(net, node)) if (net.segA[s] === node && isRingSeg(net, s)) ringPieces.push(s);
  }
  for (const seg of ringPieces.sort((p, q) => p - q)) {
    let island = islands.get(seg);
    if (island === undefined) {
      island = ringIslandOf(net, seg);
      for (const s of island?.segs ?? [seg]) islands.set(s, island);
    }
    if (!island) continue;
    // No one segment's traffic colours the island.
    surface.seg = -1;
    surface.side = 0;
    islandWedge(surface, terrain, island, island.segs.indexOf(seg));
  }

  for (const node of [...nodes].sort((p, q) => p - q)) {
    if (!liveNode(net, node) || chunkAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0) !== chunk) continue;
    const j = junctions(node);
    if (j) markings.wear = paintWear(node * 2 + 1, j.type.id);
    laneMarks.wear = markings.wear;
    // City line caps: fill the corner where two lines meet.
    const lineArms = roadSegmentsAt(net, node).filter((s) => cityLineColour(roadTypeOf(net, s)) !== undefined);
    if (lineArms.length > 0) {
      let widest = roadTypeOf(net, lineArms[0] ?? 0);
      for (const s of lineArms) if (roadTypeOf(net, s).width > widest.width) widest = roadTypeOf(net, s);
      const lineRgb = linearRgb(cityLineColour(widest) ?? 0);
      const x = net.nodeX[node] ?? 0;
      const z = net.nodeZ[node] ?? 0;
      const y = heightAt(terrain, x, z) + nodeLift(net, node);
      const centre = lines.vertex(x, y, z, lineRgb);
      lines.sides.push(0, 0);
      lines.halves.push(widest.width / 2);
      const ring: number[] = [];
      const sides = ROADS.cityLines.capSides;
      for (let k = 0; k < sides; k++) {
        const ang = (k / sides) * 2 * Math.PI;
        ring.push(lines.vertex(x, y, z, lineRgb));
        lines.sides.push(Math.cos(ang), Math.sin(ang));
        lines.halves.push(widest.width / 2);
      }
      for (let k = 0; k < sides; k++) lines.indices.push(centre, ring[(k + 1) % sides] ?? 0, ring[k] ?? 0);
    }
    if (j) props(net, terrain, j, junctions, signals, yields);
    if (j?.gores) {
      const before = surface.indices.length;
      for (const g of j.gores) drawGore(surface, markings, net, terrain, j, g, deck, junctions, ground);
      if (j.bend) drawBend(surface, markings, laneMarks, net, terrain, j, j.bend, ground);
      if (surface.indices.length > before) junctionCount++;
      continue;
    }
    if (!j || j.ring.length < 6) continue;
    const rgb = surfaceColour(j.type);
    const lift = nodeLift(net, node);
    const deckY = junctionDeck(net, terrain, j, lift);
    const atJunction = (x: number, z: number, c: readonly number[] = rgb): number => {
      if (lift === 0) return ground(surface, x, z, c);
      // Level with the decks that meet here, which take the ground under their centre lines.
      const v = surface.vertex(x, deckY(x, z), z, c);
      surface.normals.push(0, 1, 0);
      return v;
    };
    const before = surface.indices.length;
    const taper = taperOf(net, j);
    if (taper) {
      const wide = j.segs[1 - (j.taper ?? 0)] ?? 0;
      drawTaper(surface, markings, taper, j, atJunction, net.segA[wide] === node, lift !== 0);
      mergeArrows(markings, net, terrain, j);
    } else {
      const centre = atJunction(j.x, j.z);
      const ring: number[] = [];
      for (let k = 0; k < j.ring.length; k += 2) ring.push(atJunction(j.ring[k] ?? 0, j.ring[k + 1] ?? 0));
      const vertex = (k: number) => (k < 0 ? centre : (ring[k] ?? 0));
      for (const [a, b, c] of ringTriangles(j.ring, j.x, j.z)) surface.triangle(vertex(a), vertex(b), vertex(c));
    }
    if (lift > 0) junctionSides(surface, net, terrain, j, deckY);
    if (surface.indices.length > before) junctionCount++;
  }

  return {
    surface: surface.done(),
    markings: markings.done(),
    laneMarks: laneMarks.done(),
    lines: lines.done(),
    portals: portals.done(),
    cover: cover.done(),
    segments: segCount,
    junctions: junctionCount,
    signals: Float32Array.from(signals),
    yields: Float32Array.from(yields),
    wakes: Float32Array.from(wakes),
  };
}

/**
 * Whether segment `seg` goes below the ground at either end: a tunnel, or a
 * ramp down into one. The underground view (M5-09) draws these in full and
 * the rest as outlines, so the road layer keeps them in meshes of their own.
 */
export function isBelow(net: RoadNet, seg: number): boolean {
  return net.segLevelA[seg] === LEVEL_TUNNEL || net.segLevelB[seg] === LEVEL_TUNNEL || net.segLevelA[seg] === LEVEL_BORE;
}

/** Whether segment `seg` is a bridge or a tunnel on an even grade (#967), built on the road tool's Auto level. */
export function isEvenGrade(net: RoadNet, seg: number): boolean {
  const level = net.segLevelA[seg];
  return level === LEVEL_VIADUCT || level === LEVEL_BORE;
}

/** Whether the junction at `node` is drawn below the ground: every road meeting there is in a tunnel. */
export function nodeBelow(net: RoadNet, node: number): boolean {
  return nodeLift(net, node) < 0;
}

/**
 * The kerbs of chunk `chunk`'s roads as thin lines, for the underground view
 * (M5-09): each road's two edges between its cuts, at the height its surface
 * is drawn, and each junction's corners. Pairs of vertices, one line each.
 * Roads in `segs` and junctions in `nodes` that go below the ground are left
 * out: the view draws those in full.
 */
export function buildOutlineChunk(
  net: RoadNet,
  terrain: Terrain,
  chunk: number,
  segs: Iterable<number>,
  nodes: Iterable<number>,
  junctions: (node: number) => Junction | null = (node) => junctionAt(net, node),
): MeshArrays {
  const out = new Mesh();
  const rgb = linearRgb(ROADS.underground.outline);
  const deck = bridgeDeckLevel(terrain.waterLevel);
  const line = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): void => {
    out.indices.push(out.vertex(ax, ay, az, rgb), out.vertex(bx, by, bz, rgb));
  };
  for (const seg of [...segs].sort((a, b) => a - b)) {
    if (!liveRoadSegment(net, seg) || isBelow(net, seg)) continue;
    const { f, t0, t1, bridge, deckAt, body } = segmentDraw(net, terrain, seg, deck, junctions);
    if (t1 - t0 <= 1e-3) continue;
    const st = [t0, ...body.filter((t) => t > t0 + 1e-6 && t < t1 - 1e-6), t1];
    const edges = (t: number): [number, number, number, number, number, number] => {
      const { x, z, nx, nz } = f.frame(t);
      const rx = x - nx * f.half;
      const rz = z - nz * f.half;
      const lx = x + nx * f.half;
      const lz = z + nz * f.half;
      return [rx, bridge ? deckAt(t) : heightAt(terrain, rx, rz), rz, lx, bridge ? deckAt(t) : heightAt(terrain, lx, lz), lz];
    };
    let prev: [number, number, number, number, number, number] | null = null;
    for (let k = 0; k + 1 < st.length; k++) {
      const s0 = st[k] ?? 0;
      const s1 = st[k + 1] ?? 0;
      const mid = f.point((s0 + s1) / 2);
      if (chunkAt(mid.x, mid.z) !== chunk) {
        prev = null;
        continue;
      }
      const a = prev ?? edges(s0);
      const b = edges(s1);
      line(a[0], a[1], a[2], b[0], b[1], b[2]);
      line(a[3], a[4], a[5], b[3], b[4], b[5]);
      prev = b;
    }
  }
  for (const node of [...nodes].sort((p, q) => p - q)) {
    if (!liveNode(net, node) || chunkAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0) !== chunk || nodeBelow(net, node)) continue;
    const j = junctions(node);
    if (!j) continue;
    const lift = nodeLift(net, node);
    const deckY = junctionDeck(net, terrain, j, lift);
    const y = (x: number, z: number) => (lift === 0 ? heightAt(terrain, x, z) : deckY(x, z));
    for (const kerb of j.bend ? [...j.kerbs, j.bend.outer] : j.kerbs) {
      for (let k = 0; k + 3 < kerb.length; k += 2) {
        const ax = kerb[k] ?? 0;
        const az = kerb[k + 1] ?? 0;
        const bx = kerb[k + 2] ?? 0;
        const bz = kerb[k + 3] ?? 0;
        line(ax, y(ax, az), az, bx, y(bx, bz), bz);
      }
    }
  }
  return out.done();
}

/** What every pass that draws along a segment needs to know of it, worked out once and the same way for each. */
interface SegmentDraw {
  f: SegPath;
  /** The cuts at node A and B, as distances from A. */
  t0: number;
  t1: number;
  isBridge: boolean;
  raised: boolean;
  /** Drawn as a deck rather than draped on the ground. */
  bridge: boolean;
  /** The deck's height at distance `t` along a bridge, or along a raised road over the ground under its centre line. */
  deckAt: (t: number) => number;
  /** Where the road is cut into pieces, from 0 to its length. */
  body: number[];
  cross: { a: [number, number] | null; b: [number, number] | null };
  /** Where its railing opens for a gore at either end: the side (1 left, -1 right, from A to B) and distances from A. */
  openings: Opening[];
}

/** A stretch of one side of a road where a gore opens its railing. */
interface Opening {
  side: number;
  from: number;
  to: number;
  /** Whether the gore is reached from the segment's node A, or from its B. */
  fromA: boolean;
}

/**
 * The openings in segment `seg`'s railings for gores, as distances from its
 * node A: those of the junction at each of its ends, or where an end is a
 * plain node, of the first junction past it along the road, whose gores
 * may run on over it.
 */
function openingsOf(net: RoadNet, seg: number, length: number, junctions: (node: number) => Junction | null): Opening[] {
  const out: Opening[] = [];
  for (const end of [net.segA[seg] ?? NONE, net.segB[seg] ?? NONE]) {
    const fromA = net.segA[seg] === end;
    // The junction's node, the piece of road it is reached by, and how far along the road from it `seg` starts.
    let node = end;
    let via = seg;
    let before = 0;
    for (;;) {
      const j = junctions(node);
      if (j?.gores) {
        for (const g of j.gores) {
          // Behind the node, on the through road's other half, its side seen from the node is the other one.
          const ahead = j.segs[g.through] === via;
          if (!ahead && !(j.segs[g.back] === via && g.open[0] < 0)) continue;
          const [o0, o1] = ahead ? [Math.max(0, g.open[0]) - before, g.open[1] - before] : [-before, -g.open[0] - before];
          const side = ahead ? g.side : -g.side;
          const from = Math.max(0, Math.min(length, fromA ? o0 : length - o1));
          const to = Math.max(0, Math.min(length, fromA ? o1 : length - o0));
          if (to - from > 1e-3) out.push({ side: fromA ? side : -side, from, to, fromA });
        }
      }
      if (before >= RUN_LIMIT) break;
      // On past a plain node, or a junction the road runs straight on through uncut, whose gores' neighbours' may pass it.
      let next: number | undefined;
      if (j?.gores) {
        const at = j.segs.indexOf(via);
        const pair = j.pair;
        if (!pair || j.bend || (pair[0] !== at && pair[1] !== at)) break;
        next = j.segs[pair[0] === at ? pair[1] : pair[0]];
      } else {
        if (!plainNode(net, node)) break;
        next = roadSegmentsAt(net, node).find((s) => s !== via);
      }
      if (next === undefined || next === seg) break;
      before += segPath(net, next).length;
      node = (net.segA[next] === node ? net.segB[next] : net.segA[next]) ?? NONE;
      via = next;
    }
  }
  return out;
}

/** Whether `t` metres from node A lies in an opening on `side`. */
function opensAt(openings: readonly Opening[], side: number, t: number): boolean {
  return openings.some((o) => o.side === side && t > o.from && t < o.to);
}

/**
 * Between which distances from its node A an elevated ramp's deck climbs or
 * drops, given its cuts `t0` and `t1`: it stays level past a cut for as
 * long as a gore opens its side there, so a road leaving it parts from it
 * level and traffic between the two crosses no step (#996). What is left
 * to climb over is no steeper than `ROADS.gores.maxGrade`; a ramp too short
 * for that stays level as far as it can, never less than its cuts.
 */
function climbSpan(net: RoadNet, seg: number, length: number, t0: number, t1: number, openings: readonly Opening[]): { t0: number; t1: number } {
  const a = levelOffset(net.segLevelA[seg] ?? LEVEL_GROUND);
  const b = levelOffset(net.segLevelB[seg] ?? LEVEL_GROUND);
  if (a === b || a < 0 || b < 0 || t1 - t0 <= 1e-6) return { t0, t1 };
  let more0 = 0;
  let more1 = 0;
  for (const o of openings) {
    if (o.fromA) more0 = Math.max(more0, o.to - t0);
    else more1 = Math.max(more1, t1 - o.from);
  }
  const spare = Math.max(0, t1 - t0 - Math.abs(b - a) / ROADS.gores.maxGrade);
  const share = more0 + more1 > spare ? spare / (more0 + more1) : 1;
  return { t0: Math.max(0, t0 + more0 * share), t1: Math.min(length, t1 - more1 * share) };
}

/**
 * The height segment `f.seg`'s surface is drawn at, `t` metres from node A:
 * a bridge's deck, or the ground under the centre line lifted by the road's
 * level. `deck` is `bridgeDeckLevel` of the map's water. A ramp runs between
 * the junction cuts at its ends (`cutLift`), or from where the gores that
 * open its sides there end (`climbSpan`): `climb` when the caller has them,
 * else from `junctions`.
 */
export function roadHeightAlong(
  net: RoadNet,
  terrain: Terrain,
  f: SegPath,
  deck: number,
  climb?: { t0: number; t1: number },
  junctions: (node: number) => Junction | null = (node) => junctionAt(net, node),
): (t: number) => number {
  const seg = f.seg;
  const a = net.segA[seg] ?? 0;
  const b = net.segB[seg] ?? 0;
  const hA = net.nodeHeight[a] ?? 0;
  const hB = net.nodeHeight[b] ?? 0;
  if (net.segLevelA[seg] === LEVEL_BRIDGE) return (t) => bridgeDeckHeight(hA, hB, f.length, t, deck, f.type.maxSlope);
  // A bridge or tunnel on an even grade runs straight between its nodes' heights (#967).
  if (isEvenGrade(net, seg)) return (t) => evenGradeHeight(hA, hB, f.length, t);
  const ramp = net.segLevelA[seg] !== net.segLevelB[seg];
  const { t0, t1 } =
    climb ??
    (ramp
      ? climbSpan(net, seg, f.length, trimAt(junctions(a), seg), f.length - trimAt(junctions(b), seg), openingsOf(net, seg, f.length, junctions))
      : { t0: 0, t1: f.length });
  return (t) => {
    const p = f.point(t);
    return heightAt(terrain, p.x, p.z) + cutLift(net, seg, t, t0, t1, f.length);
  };
}

function segmentDraw(net: RoadNet, terrain: Terrain, seg: number, deck: number, junctions: (node: number) => Junction | null): SegmentDraw {
  const f = segPath(net, seg);
  const a = net.segA[seg] ?? 0;
  const b = net.segB[seg] ?? 0;
  const t0 = trimAt(junctions(a), seg);
  const t1 = f.length - trimAt(junctions(b), seg);
  const isBridge = net.segLevelA[seg] === LEVEL_BRIDGE;
  const raised = isRaised(net, seg);
  const hA = net.nodeHeight[a] ?? 0;
  const hB = net.nodeHeight[b] ?? 0;
  const openings = openingsOf(net, seg, f.length, junctions);
  const climb = climbSpan(net, seg, f.length, t0, t1, openings);
  const deckAt = roadHeightAlong(net, terrain, f, deck, climb);
  let body = f.stations(0, f.length, ROADS.sampleStep);
  if (isBridge) {
    // A station where each ramp meets the level deck, so the kink is drawn where it is.
    const ramps = bridgeRamps(hA, hB, f.length, deck, f.type.maxSlope);
    body = [...body, ramps.a, f.length - ramps.b].filter((t) => t > 1e-3 && t < f.length - 1e-3);
    body = [0, ...body, f.length].sort((p, q) => p - q).filter((t, i, all) => i === 0 || t - (all[i - 1] ?? 0) > 1e-3);
  }
  if (openings.length > 0) {
    // A station at each end of an opening, so the railing stops where the gore starts, and where a ramp held level there starts to climb.
    const ends = [...openings.flatMap((o) => [o.from, o.to]), climb.t0, climb.t1].filter((t) => t > 1e-3 && t < f.length - 1e-3);
    body = [...body, ...ends].sort((p, q) => p - q).filter((t, i, all) => i === 0 || t - (all[i - 1] ?? 0) > 1e-3);
  }
  const cross = crossingsOf(net, seg, f, t0, t1, junctions);
  return { f, t0, t1, isBridge, raised, bridge: isBridge || raised, deckAt, body, cross, openings };
}

/** A chunk's street furniture: built apart from its roads, and only near the camera. */
export interface StreetChunkGeometry {
  /** Sidewalks and their kerbs, and the kerbs of protected bike lanes (M6-02), over the road surface. */
  sidewalks: MeshArrays;
  /** Street lights: x, y, z and turn about y for each, `PROP_STRIDE` numbers apiece, each turned so its arm reaches over the road. */
  lamps: Float32Array;
}

/**
 * Builds the sidewalks and street lights of chunk `chunk` (issue 151), from
 * the same segments and nodes as its roads. A sidewalk's vertices lie on
 * the plane the road's surface draws, with the surface's own normals, so
 * the two meet exactly however the ground lies.
 */
export function buildStreetChunk(
  net: RoadNet,
  terrain: Terrain,
  chunk: number,
  segs: Iterable<number>,
  nodes: Iterable<number>,
  junctions: (node: number) => Junction | null = (node) => junctionAt(net, node),
): StreetChunkGeometry {
  const sidewalks = new Mesh();
  const lamps: number[] = [];
  const normal = new Float32Array(3);
  const upright: readonly [number, number, number] = [0, 1, 0];
  /** The terrain's normal at (x, z), as the road surface draped there takes it. */
  const groundNormal = (x: number, z: number): readonly [number, number, number] => {
    normalAt(terrain, x, z, normal, 0);
    return [normal[0] ?? 0, normal[1] ?? 1, normal[2] ?? 0];
  };
  const deck = bridgeDeckLevel(terrain.waterLevel);
  for (const seg of [...segs].sort((a, b) => a - b)) {
    if (!liveRoadSegment(net, seg)) continue;
    const { f, t0, t1, bridge, deckAt, body: st, cross, openings } = segmentDraw(net, terrain, seg, deck, junctions);
    const inChunk = (mid: number) => {
      const p = f.point(mid);
      return chunkAt(p.x, p.z) === chunk;
    };
    const w = sidewalkWidth(f.type);
    if (w > 0 && t1 - t0 > 1e-3) {
      const body = [t0, ...st.filter((t) => t > t0 + 1e-6 && t < t1 - 1e-6), t1];
      /** The sidewalks across the road at `t`, on the surface's plane there, from its height at each edge. */
      const across = (t: number): WalkEnd => {
        const c = f.frame(t);
        const rx = c.x - c.nx * f.half;
        const rz = c.z - c.nz * f.half;
        const lx = c.x + c.nx * f.half;
        const lz = c.z + c.nz * f.half;
        const hr = bridge ? deckAt(t) : heightAt(terrain, rx, rz);
        const hl = bridge ? deckAt(t) : heightAt(terrain, lx, lz);
        // One normal for both sides: the ground hardly turns across a road, and the lookup is the dearest part.
        const n = bridge ? upright : groundNormal(c.x, c.z);
        return walkAcross(sidewalks, f, c, w, hr, hl, n, n);
      };
      let prev: WalkEnd | null = null;
      for (let k = 0; k + 1 < body.length; k++) {
        const s0 = body[k] ?? 0;
        const s1 = body[k + 1] ?? 0;
        const mid = (s0 + s1) / 2;
        if (!inChunk(mid)) {
          prev = null;
          continue;
        }
        const start = prev ?? across(s0);
        const end = across(s1);
        walkPiece(sidewalks, start, end, f.frame(mid));
        prev = end;
      }
    }
    if (bikeKerbs(f.type).length > 0 && t1 - t0 > 1e-3) {
      // On the pieces the surface draws, so the kerb stands on its planes, and short of a crossing as the paint is.
      const body = [t0, ...st.filter((t) => t > t0 + 1e-6 && t < t1 - 1e-6), t1];
      const from = cross.a ? cross.a[1] + ROADS.crossings.gap : t0;
      const to = cross.b ? cross.b[0] - ROADS.crossings.gap : t1;
      const height = (t: number, side: -1 | 1): number => {
        if (bridge) return deckAt(t);
        const c = f.frame(t);
        return heightAt(terrain, c.x + c.nx * f.half * side, c.z + c.nz * f.half * side);
      };
      // None across the mouth of a gore, which traffic crosses to leave. The pieces are cut at its ends.
      const open = (k: number, side: number): boolean => k >= 0 && k + 1 < body.length && opensAt(openings, side, ((body[k] ?? 0) + (body[k + 1] ?? 0)) / 2);
      for (let k = 0; k + 1 < body.length; k++) {
        const s0 = body[k] ?? 0;
        const s1 = body[k + 1] ?? 0;
        if (!inChunk((s0 + s1) / 2)) continue;
        const piece = { t0: s0, t1: s1, r0: height(s0, -1), l0: height(s0, 1), r1: height(s1, -1), l1: height(s1, 1) };
        for (const strip of bikeKerbs(f.type)) {
          const side = strip.from + strip.to > 0 ? 1 : -1;
          if (open(k, side)) continue;
          bikeKerbPiece(sidewalks, f, piece, strip, open(k - 1, side) ? s0 : from, open(k + 1, side) ? s1 : to);
        }
      }
    }
    // No lights in a tunnel.
    if (isBelow(net, seg)) continue;
    // None in front of a tunnel's portal at either end, which would stand in its opening.
    const mouthClear = (node: number): number => (roadSegmentsAt(net, node).some((s) => s !== seg && isBelow(net, s)) ? ROADS.portals.lampClear : 0);
    const from = (cross.a ? cross.a[1] : t0) + ROADS.lamps.clear + mouthClear(net.segA[seg] ?? NONE);
    const to = (cross.b ? cross.b[0] : t1) - ROADS.lamps.clear - mouthClear(net.segB[seg] ?? NONE);
    for (const lamp of lampStations(f, from, to)) {
      // A cut past the road's middle, as one carried onto the next piece, takes the lights on the far half too.
      if (lamp.t < t0 || lamp.t > t1) continue;
      const c = f.frame(lamp.t);
      if (chunkAt(c.x, c.z) !== chunk) continue;
      // None in the mouth of a gore, where a ramp leaves.
      if (openings.some((o) => o.side === lamp.side && lamp.t > o.from - ROADS.lamps.clear && lamp.t < o.to + ROADS.lamps.clear)) continue;
      const o = lampOffset(f.type, lamp.side, bridge);
      const x = c.x + c.nx * o * lamp.side;
      const z = c.z + c.nz * o * lamp.side;
      // The arm, +x in the light's own frame, reaches back over the road toward its centre line.
      lamps.push(x, bridge ? deckAt(lamp.t) : heightAt(terrain, x, z), z, Math.atan2(c.nz * lamp.side, -c.nx * lamp.side));
    }
  }
  for (const node of [...nodes].sort((p, q) => p - q)) {
    if (!liveNode(net, node) || chunkAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0) !== chunk) continue;
    const j = junctions(node);
    if (!j) continue;
    const lift = nodeLift(net, node);
    // Off the ground, on the junction's surface, which meets each deck at its cut.
    const flat = lift === 0 ? null : junctionDeck(net, terrain, j, lift);
    /** The unit direction from (x, z), on road `i`'s edge at its cut, across to its centre line there. */
    const road = (i: number) => {
      const r = j.joined?.roads[i];
      return r ? cutPiece(net, j.joined?.members[r.member] ?? j, r.road) : cutPiece(net, j, i);
    };
    const inward = (i: number, x: number, z: number): { x: number; z: number } => {
      const { f, fromA, trim } = road(i);
      const c = f.point(fromA ? trim : f.length - trim);
      const len = Math.hypot(c.x - x, c.z - z) || 1;
      return { x: (c.x - x) / len, z: (c.z - z) / len };
    };
    // A road left out of the corners, a stub that lies under another, comes last and has none.
    const k = j.kerbs.length;
    for (let i = 0; i < k; i++) {
      const from = sidewalkWidth(road(i).f.type);
      const to = sidewalkWidth(road((i + 1) % k).f.type);
      if (from <= 0 && to <= 0) continue;
      const edge = j.kerbs[i] ?? [];
      const n = edge.length;
      if (n < 4) continue;
      // The ends meet each road's own sidewalk at its cut, so they step in square to that road.
      const ends = { first: inward(i, edge[0] ?? 0, edge[1] ?? 0), last: inward((i + 1) % k, edge[n - 2] ?? 0, edge[n - 1] ?? 0) };
      cornerSidewalk(sidewalks, edge, from, to, ends, (x, z) => (flat ? flat(x, z) : heightAt(terrain, x, z)), flat === null ? groundNormal : () => upright, j.taper !== undefined);
    }
  }
  return { sidewalks: sidewalks.done(), lamps: Float32Array.from(lamps) };
}

/**
 * Where street lights stand along `f`, between distances `from` and `to`
 * from node A: every `ROADS.lamps.spacing` metres for its type, at places
 * fixed from node A, on both sides for a `bothSides` type and on
 * alternate sides for the rest, starting on the right. `side` is 1 for the
 * left and -1 for the right. Each place on the first half of the road
 * checks only `from`, and on the second half only `to`, so what one end's
 * junction does moves no light on the other end's half.
 */
export function lampStations(f: SegPath, from: number, to: number): { t: number; side: -1 | 1 }[] {
  const L = ROADS.lamps;
  const type = f.type;
  const spacing = L.spacing[type.kind === "road" ? type.class : "highway"];
  if (spacing === undefined || spacing <= 0) return [];
  const both = type.kind === "highway" || (type.kind === "road" && L.bothSides.includes(type.class));
  const out: { t: number; side: -1 | 1 }[] = [];
  for (let k = 0, t = spacing / 2; t < f.length; k++, t += spacing) {
    if (t <= f.length / 2 ? t < from : t > to) continue;
    if (both) out.push({ t, side: -1 }, { t, side: 1 });
    else out.push({ t, side: k % 2 === 0 ? -1 : 1 });
  }
  return out;
}

/**
 * One sidewalk of one segment where street props may stand (M5.5-10,
 * street-props.ts): between distances `from` and `to` from node A, clear of
 * the junction's cut and its crossing at each end as the street lights keep
 * clear (`lampStations`), and out of `gores`, the stretches where a ramp
 * leaves on this side. `lamps` holds the distances of the street lights on
 * this side. `side` is 1 for the frame's normal side and -1 for the other.
 */
export interface KerbRun {
  seg: number;
  f: SegPath;
  side: 1 | -1;
  from: number;
  to: number;
  gores: readonly (readonly [number, number])[];
  lamps: readonly number[];
}

/**
 * How far out from the centre line a street light stands on the left (-1) or right (+1) of a road of `type`, read
 * from its row (M5.6-03): onto the sidewalk from its kerb; with none, in a verge beyond the shoulder's edge, or else
 * just past that edge on the ground and just inside it on a deck.
 */
export function lampOffset(type: RoadType, side: -1 | 1, bridge: boolean): number {
  const r = roadside(type, side);
  if (r.sidewalk > 0) return r.kerb + ROADS.lamps.inset;
  if (r.verge && r.verge.middle > r.kerb) return r.verge.middle;
  return bridge ? r.kerb - ROADS.lamps.inset : r.kerb + ROADS.lamps.shoulder;
}

/** Whether the left (-1) or right (+1) side of a road of `type` has anywhere for street props: a sidewalk, parking, or a verge a whole slot wide (road-strips.ts, `roadside`). */
export function holdsProps(type: RoadType, side: -1 | 1): boolean {
  // A roundabout's ring holds none for now: its island and what stands round it are M5.6-17 (#828).
  if (type.kind === "roundabout") return false;
  const r = roadside(type, side);
  return r.sidewalk > 0 || r.parking.length > 0 || (r.verge !== null && r.verge.width >= ROAD_WIDTH_CLASSES.slotWidth - 1e-9);
}

/**
 * The roadsides of the segments in `segs` that reach chunk `chunk`, each
 * side its own run: only roads on the ground, only sides with a sidewalk,
 * parking or a whole verge (`holdsProps`), none on a bridge or a raised
 * road and none in a tunnel. Props past `chunk` are left to its neighbours
 * (street-props.ts).
 */
export function kerbRuns(net: RoadNet, terrain: Terrain, segs: Iterable<number>, junctions: (node: number) => Junction | null = (node) => junctionAt(net, node)): KerbRun[] {
  const out: KerbRun[] = [];
  for (const seg of [...segs].sort((a, b) => a - b)) {
    const span = roadsideSpan(net, terrain, seg, junctions);
    if (!span) continue;
    const { f, from, to, openings, lamps, clear } = span;
    if (!clear) continue;
    for (const side of [1, -1] as const) {
      if (!holdsProps(f.type, side)) continue;
      out.push({
        seg,
        f,
        side,
        from,
        to,
        gores: openings.filter((o) => o.side === side).map((o) => [o.from, o.to] as const),
        lamps: lamps.filter((l) => l.side === side).map((l) => l.t),
      });
    }
  }
  return out;
}

/** The stretch of a road on the ground where things may stand beside it, metres along it from node A, clear of its junctions, their crossings and any tunnel's mouth, and its street lights. */
export interface RoadsideSpan {
  f: SegPath;
  from: number;
  to: number;
  openings: readonly Opening[];
  lamps: readonly { t: number; side: -1 | 1 }[];
  /** False for a road so short that the cuts of its two junctions leave nothing of it. */
  clear: boolean;
}

/** Segment `seg`'s roadsides, or null for a bridge, a raised road, a tunnel or a dead segment. */
export function roadsideSpan(net: RoadNet, terrain: Terrain, seg: number, junctions: (node: number) => Junction | null = (node) => junctionAt(net, node)): RoadsideSpan | null {
  if (!liveRoadSegment(net, seg)) return null;
  if (net.segLevelA[seg] === LEVEL_TUNNEL || net.segLevelB[seg] === LEVEL_TUNNEL) return null;
  const { f, t0, t1, bridge, cross, openings } = segmentDraw(net, terrain, seg, bridgeDeckLevel(terrain.waterLevel), junctions);
  if (bridge) return null;
  const mouthClear = (node: number): number => (roadSegmentsAt(net, node).some((s) => s !== seg && isBelow(net, s)) ? ROADS.portals.lampClear : 0);
  const from = (cross.a ? cross.a[1] : t0) + mouthClear(net.segA[seg] ?? NONE);
  const to = (cross.b ? cross.b[0] : t1) - mouthClear(net.segB[seg] ?? NONE);
  return { f, from, to, openings, lamps: lampStations(f, from + ROADS.lamps.clear, to - ROADS.lamps.clear), clear: t1 - t0 > 1e-3 };
}

/** A bridge's or a raised road's deck as a line along its middle, x and z in turn, and its half width (M5.5-10). */
export interface DeckLine {
  points: Float32Array;
  half: number;
}

/**
 * The decks of the segments in `segs` that are bridges or raised roads, so
 * a street tree under one is left out (street-props.ts): along each from
 * the cut at A to the cut at B.
 */
export function deckLines(net: RoadNet, terrain: Terrain, segs: Iterable<number>, junctions: (node: number) => Junction | null = (node) => junctionAt(net, node)): DeckLine[] {
  const deck = bridgeDeckLevel(terrain.waterLevel);
  const out: DeckLine[] = [];
  for (const seg of [...segs].sort((a, b) => a - b)) {
    if (!liveRoadSegment(net, seg)) continue;
    if (net.segLevelA[seg] === LEVEL_TUNNEL || net.segLevelB[seg] === LEVEL_TUNNEL) continue;
    const { f, t0, t1, bridge } = segmentDraw(net, terrain, seg, deck, junctions);
    if (!bridge || t1 - t0 <= 1e-3) continue;
    const st = f.stations(t0, t1, ROADS.sampleStep);
    const points = new Float32Array(st.length * 2);
    st.forEach((t, k) => {
      const p = f.point(t);
      points[2 * k] = p.x;
      points[2 * k + 1] = p.z;
    });
    out.push({ points, half: f.half });
  }
  return out;
}

/** A sidewalk's vertices across a road at one station, left side then right: the top's outer edge, its inner edge at the kerb, and the kerb's foot. */
type WalkEnd = { outer: number; inner: number; foot: number }[];

/**
 * The sidewalks' vertices across road `f` at frame `c`, `w` metres wide: a
 * top `kerbHeight` over the surface, from the road's edge in to the kerb,
 * and the kerb's foot on the carriageway. The top's inner edge serves the
 * top and the kerb's face, so the kerb reads as a bevel: three vertices a
 * side. `hr` and `hl` are the surface's heights at its right and left
 * edges here, and `nr` and `nl` its normals there, which the top takes.
 */
function walkAcross(
  mesh: Mesh,
  f: SegPath,
  c: PathFrame,
  w: number,
  hr: number,
  hl: number,
  nr: readonly [number, number, number],
  nl: readonly [number, number, number],
): WalkEnd {
  const { top, kerb } = walkColours();
  const h = ROADS.sidewalks.kerbHeight;
  const half = f.half;
  const inner = half - w;
  // The surface is a plane across the road, from its right edge to its left.
  const slope = (hl - hr) / (2 * half);
  const out: WalkEnd = [];
  for (let side = 1; side >= -1; side -= 2) {
    const n = side > 0 ? nl : nr;
    const sx = c.nx * side;
    const sz = c.nz * side;
    const yo = hr + slope * (half * side + half);
    const yi = hr + slope * (inner * side + half);
    out.push({
      outer: lit(mesh, c.x + sx * half, yo + h, c.z + sz * half, top, n),
      inner: lit(mesh, c.x + sx * inner, yi + h, c.z + sz * inner, kerb, n),
      // The kerb faces the carriageway.
      foot: lit(mesh, c.x + sx * inner, yi, c.z + sz * inner, kerb, [-sx, 0, -sz]),
    });
  }
  return out;
}

/** The sidewalk's colours in linear RGB, worked out once. */
let walkRgb: { top: readonly number[]; kerb: readonly number[] } | null = null;
function walkColours(): { top: readonly number[]; kerb: readonly number[] } {
  walkRgb ??= { top: linearRgb(ROADS.sidewalks.top), kerb: linearRgb(ROADS.sidewalks.kerb) };
  return walkRgb;
}

/** The sidewalks' tops and kerb faces between stations `a` and `b`; `c` is the frame between them. */
function walkPiece(mesh: Mesh, a: WalkEnd, b: WalkEnd, c: PathFrame): void {
  for (let k = 0; k < 2; k++) {
    const side = k === 0 ? 1 : -1;
    const u = a[k] as WalkEnd[number];
    const v = b[k] as WalkEnd[number];
    face(mesh, u.inner, v.inner, v.outer, u.outer, upright3);
    face(mesh, u.foot, v.foot, v.inner, u.inner, [-c.nx * side, 0, -c.nz * side]);
  }
}

const upright3: readonly [number, number, number] = [0, 1, 0];

/**
 * The sidewalk round one corner of a junction, inside `edge`: the corner's
 * outer edge as x and z pairs, running round the junction the way its ring
 * does, so the junction lies on its left. Its width runs from `from` metres
 * at the first point to `to` at the last, by distance along the edge (on a
 * `taper`, along the S-curve its lines take, `taperShape`), and
 * it stands `kerbHeight` over the ground `height` gives, with a kerb face
 * on its inner edge as along a road. `ends` are the directions in from its
 * first and last points, square to the roads they meet, so the corner
 * ends where each road's own sidewalk does.
 */
function cornerSidewalk(
  mesh: Mesh,
  edge: readonly number[],
  from: number,
  to: number,
  ends: { first: { x: number; z: number }; last: { x: number; z: number } },
  height: (x: number, z: number) => number,
  up: (x: number, z: number) => readonly [number, number, number],
  taper = false,
): void {
  // Drop points that repeat the one before, so every step has a direction.
  const pts: number[] = [];
  for (let k = 0; k < edge.length; k += 2) {
    const x = edge[k] ?? 0;
    const z = edge[k + 1] ?? 0;
    const n = pts.length;
    if (n > 0 && Math.hypot(x - (pts[n - 2] ?? 0), z - (pts[n - 1] ?? 0)) < 1e-3) continue;
    pts.push(x, z);
  }
  const n = pts.length / 2;
  if (n < 2) return;
  const along = [0];
  for (let k = 1; k < n; k++) along.push((along[k - 1] ?? 0) + Math.hypot((pts[k * 2] ?? 0) - (pts[k * 2 - 2] ?? 0), (pts[k * 2 + 1] ?? 0) - (pts[k * 2 - 1] ?? 0)));
  const total = along[n - 1] ?? 0;
  if (total < 1e-2) return;
  const S = ROADS.sidewalks;
  const { top, kerb } = walkColours();
  /** The unit step from point k to k + 1, and its left normal, toward the junction. */
  const left = (k: number) => {
    const ex = (pts[k * 2 + 2] ?? 0) - (pts[k * 2] ?? 0);
    const ez = (pts[k * 2 + 3] ?? 0) - (pts[k * 2 + 1] ?? 0);
    const len = Math.hypot(ex, ez) || 1;
    return { x: -ez / len, z: ex / len };
  };
  let prev: { outer: number; inner: number; foot: number } | null = null;
  for (let k = 0; k < n; k++) {
    const a = left(Math.max(0, k - 1));
    const b = left(Math.min(n - 2, k));
    let mx = a.x + b.x;
    let mz = a.z + b.z;
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-6) {
      mx = b.x;
      mz = b.z;
    } else {
      mx /= ml;
      mz /= ml;
    }
    let cos = mx * b.x + mz * b.z;
    const end = k === 0 ? ends.first : k === n - 1 ? ends.last : null;
    if (end) {
      mx = end.x;
      mz = end.z;
      cos = 1;
    }
    // A mitre keeps the width across the bend, up to twice it at a sharp one.
    const share = (along[k] ?? 0) / total;
    const w = (from + (to - from) * (taper ? taperShape(share) : share)) / Math.max(0.5, cos);
    const x = pts[k * 2] ?? 0;
    const z = pts[k * 2 + 1] ?? 0;
    const ix = x + mx * w;
    const iz = z + mz * w;
    const ground = height(ix, iz);
    // One normal serves both edges of the top, a few metres apart.
    const normal = up(x, z);
    const v = {
      outer: lit(mesh, x, height(x, z) + S.kerbHeight, z, top, normal),
      inner: lit(mesh, ix, ground + S.kerbHeight, iz, kerb, normal),
      foot: lit(mesh, ix, ground, iz, kerb, [mx, 0, mz]),
    };
    if (prev) {
      face(mesh, prev.inner, v.inner, v.outer, prev.outer, upright3);
      face(mesh, prev.foot, v.foot, v.inner, prev.inner, [mx, 0, mz]);
    }
    prev = v;
  }
}

/**
 * The wedge of island `island` behind its piece `piece`: grass in the
 * verge's colour from the centre out to the kerb, `kerbHeight` over the
 * ground, and the kerb's face in concrete down to the ring's surface. The wedge runs
 * to the first point of the next piece, so the wedges meet.
 */
function islandWedge(mesh: Mesh, terrain: Terrain, island: RingIsland, piece: number): void {
  const n = island.edgeSeg.length;
  const at: number[] = [];
  for (let k = 0; k < n; k++) if (island.edgeSeg[k] === piece) at.push(k);
  if (at.length === 0) return;
  at.push(((at[at.length - 1] ?? 0) + 1) % n);
  const h = ROADS.sidewalks.kerbHeight;
  const grass = linearRgb(ROADS.strips.verge);
  // Concrete, which the surfaces' look knows by the median's colour: in the sidewalks' kerb colour it would take asphalt's.
  const kerb = linearRgb(ROADS.strips.median);
  const top = (x: number, z: number) => lit(mesh, x, heightAt(terrain, x, z) + h, z, grass, upright3);
  const centre = top(island.x, island.z);
  let prev: { mid: number; top: number; edge: number; foot: number; nx: number; nz: number } | null = null;
  for (const k of at) {
    const x = island.edge[k * 2] ?? 0;
    const z = island.edge[k * 2 + 1] ?? 0;
    const ground = heightAt(terrain, x, z);
    const d = Math.hypot(x - island.x, z - island.z) || 1;
    // The kerb faces out, onto the ring.
    const nx = (x - island.x) / d;
    const nz = (z - island.z) / d;
    const v = {
      // Half way in, so the grass follows the ground across a wide island.
      mid: top((island.x + x) / 2, (island.z + z) / 2),
      top: lit(mesh, x, ground + h, z, grass, upright3),
      edge: lit(mesh, x, ground + h, z, kerb, [nx, 0, nz]),
      foot: lit(mesh, x, ground, z, kerb, [nx, 0, nz]),
      nx,
      nz,
    };
    if (prev) {
      mesh.triangle(centre, prev.mid, v.mid);
      mesh.quad(prev.mid, prev.top, v.top, v.mid);
      face(mesh, prev.foot, v.foot, v.edge, prev.edge, [(prev.nx + nx) / 2, 0, (prev.nz + nz) / 2]);
    }
    prev = v;
  }
}

/**
 * The traffic lights or yield signs at junction `j`, pushed onto `signals`
 * or `yields`. The sim decides which, by `junctionTypeOf` (#488): lights at
 * signals, and yield signs at priority, on the road joining a ring at a
 * roundabout, and on every road but the main one where a junction has a main
 * road (M6-25), so what is drawn is what the sim's
 * routes are charged for. Each road that brings traffic in gets one,
 * outside the kerb on that traffic's right, just back from the crossing,
 * turned to face it. A spot on another road is left empty.
 */
function props(
  net: RoadNet,
  terrain: Terrain,
  j: Junction,
  junctions: (node: number) => Junction | null,
  signals: number[],
  yields: number[],
): void {
  const type = junctionTypeOf(net as RoadNetwork, j.node);
  // At a ring's junction the road joining it gives way, and the ring does not (#828).
  const into = type === "signals" ? signals : type === "priority" || type === "roundabout" || type === "mainRoad" ? yields : null;
  if (!into) return;
  const main = mainRoadAt(net as RoadNetwork, j.node);
  const onRing = type !== "signals" && main === null && j.segs.some((s) => isRingSeg(net, s));
  const P = ROADS.props;
  const arms = j.segs.map((s) => {
    const f = segPath(net, s);
    return { f, ...f.leaving(net.segA[s] === j.node) };
  });
  const ring = j.partOf ? (junctions(j.partOf.lead)?.ring ?? []) : [];
  for (let i = 0; i < arms.length; i++) {
    // Traffic does not stop between junctions drawn as one.
    if (j.partOf?.inner[i]) continue;
    // On the piece of road the junction's cut lies on, where the traffic stops.
    const a = cutPiece(net, j, i);
    // A one-way runs from node A to node B, so it brings traffic in only at B.
    if (a.f.type.oneWay && a.fromA) continue;
    // The main road gets no sign: its traffic drives through.
    if (main?.includes(a.seg)) continue;
    // A ring has the priority wherever a road meets it, so its pieces get no sign.
    if (onRing && isRingSeg(net, a.seg)) continue;
    const trim = a.trim;
    const other = a.fromA ? (net.segB[a.seg] ?? NONE) : (net.segA[a.seg] ?? NONE);
    const t0 = a.fromA ? trim : trimAt(junctions(other), a.seg);
    const t1 = a.fromA ? a.f.length - trimAt(junctions(other), a.seg) : a.f.length - trim;
    const cross = crossingsOf(net, a.seg, a.f, t0, t1, junctions);
    const span = a.fromA ? cross.a : cross.b;
    const back = trim + (span ? ROADS.crossings.gap + ROADS.crossings.length : 0) + P.setback;
    if (back > a.f.length / 2) continue;
    const fr = a.f.frame(a.fromA ? back : a.f.length - back);
    // The frame runs from node A; turn it to run away from this node.
    const dx = a.fromA ? fr.dx : -fr.dx;
    const dz = a.fromA ? fr.dz : -fr.dz;
    // Incoming traffic runs toward the node, along (-dx, -dz). Its right,
    // forward cross up in this right-handed frame with y up, is (dz, -dx).
    // On the sidewalk, or with none, at the shoulder's edge (M5.6-03): in a verge beyond it, or on the ground just past it.
    const out = roadside(a.f.type, a.fromA ? -1 : 1).kerb + P.kerbGap;
    const x = fr.x + dz * out;
    const z = fr.z - dx * out;
    const clear = arms.every((b, k) => {
      if (k === i) return true;
      const px = x - j.x;
      const pz = z - j.z;
      const t = px * b.dx + pz * b.dz;
      const o = -px * b.dz + pz * b.dx;
      return !(t > -P.kerbGap && t < b.f.length && Math.abs(o) < b.f.half + P.kerbGap / 2);
    });
    if (!clear || insideRing(ring, x, z)) continue;
    into.push(x, heightAt(terrain, x, z), z, Math.atan2(dx, dz));
  }
}

/**
 * A quad facing `normal`: its corners in order around it, wound so the
 * front face is the side `normal` points to.
 */
function face(mesh: Mesh, a: number, b: number, c: number, d: number, normal: readonly [number, number, number]): void {
  const p = mesh.positions;
  const at = (v: number, k: number) => p[v * 3 + k] ?? 0;
  const ux = at(b, 0) - at(a, 0);
  const uy = at(b, 1) - at(a, 1);
  const uz = at(b, 2) - at(a, 2);
  const vx = at(c, 0) - at(a, 0);
  const vy = at(c, 1) - at(a, 1);
  const vz = at(c, 2) - at(a, 2);
  const dot = (uy * vz - uz * vy) * normal[0] + (uz * vx - ux * vz) * normal[1] + (ux * vy - uy * vx) * normal[2];
  if (dot >= 0) mesh.indices.push(a, b, c, a, c, d);
  else mesh.indices.push(a, c, b, a, d, c);
}

/** A vertex with its own normal. */
function lit(mesh: Mesh, x: number, y: number, z: number, rgb: readonly number[], n: readonly [number, number, number]): number {
  const v = mesh.vertex(x, y, z, rgb);
  mesh.normals.push(n[0], n[1], n[2]);
  return v;
}

/** How far each way of a deck's edge the strip under its seam with a gore reaches, in metres; it lies half that below. */
const SEAM_STRIP = 0.05;

/**
 * Both edges of a bridge piece from `s0` to `s1`: a fascia from under the
 * deck up to a railing, the railing's inner face and its top, and the
 * deck's underside between the fascias.
 */
function bridgeSides(mesh: Mesh, f: SegPath, s0: number, s1: number, deckAt: (t: number) => number, open: (side: number) => boolean = () => false): void {
  const b = ROADS.bridges;
  const rgb = linearRgb(b.railing);
  const under = linearRgb(b.underside);
  const f0 = f.frame(s0);
  const f1 = f.frame(s1);
  const y0 = deckAt(s0);
  const y1 = deckAt(s1);
  const outer = f.half + b.railingThickness;
  for (const side of [1, -1]) {
    // Outward from the road on this side, in plan.
    const n0: [number, number, number] = [f0.nx * side, 0, f0.nz * side];
    const n1: [number, number, number] = [f1.nx * side, 0, f1.nz * side];
    const at = (fr: PathFrame, o: number, y: number, n: readonly [number, number, number], colour = rgb) =>
      lit(mesh, fr.x + fr.nx * side * o, y, fr.z + fr.nz * side * o, colour, n);
    if (open(side)) {
      // Where a gore leaves, no railing or fascia: the gore's own deck runs on from this one's edge, and it draws any wall between the two.
      // A narrow strip of asphalt lies just under the two edges, so no pinhole between them shows the ground below.
      const asphalt = surfaceColour(f.type);
      const flat: [number, number, number] = [0, 1, 0];
      const s = SEAM_STRIP;
      face(mesh, at(f0, f.half - s, y0 - s / 2, flat, asphalt), at(f1, f.half - s, y1 - s / 2, flat, asphalt), at(f1, f.half + s, y1 - s / 2, flat, asphalt), at(f0, f.half + s, y0 - s / 2, flat, asphalt), flat);
      continue;
    }
    // Outer face, from under the deck to the top of the railing.
    face(mesh, at(f0, outer, y0 - b.deckDepth, n0), at(f1, outer, y1 - b.deckDepth, n1), at(f1, outer, y1 + b.railingHeight, n1), at(f0, outer, y0 + b.railingHeight, n0), n0);
    // Inner face, from the deck up.
    const in0: [number, number, number] = [-n0[0], 0, -n0[2]];
    const in1: [number, number, number] = [-n1[0], 0, -n1[2]];
    face(mesh, at(f0, f.half, y0, in0), at(f1, f.half, y1, in1), at(f1, f.half, y1 + b.railingHeight, in1), at(f0, f.half, y0 + b.railingHeight, in0), in0);
    // The railing's top.
    const up: [number, number, number] = [0, 1, 0];
    face(mesh, at(f0, f.half, y0 + b.railingHeight, up), at(f1, f.half, y1 + b.railingHeight, up), at(f1, outer, y1 + b.railingHeight, up), at(f0, outer, y0 + b.railingHeight, up), up);
  }
  const down: [number, number, number] = [0, -1, 0];
  const u = (fr: PathFrame, side: number, y: number) =>
    lit(mesh, fr.x + fr.nx * side * outer, y - b.deckDepth, fr.z + fr.nz * side * outer, under, down);
  face(mesh, u(f0, 1, y0), u(f1, 1, y1), u(f1, -1, y1), u(f0, -1, y0), down);
}

/**
 * The height of junction `j`'s surface at (x, z), lifted `lift` metres off
 * the ground. Each raised road's deck takes the ground under its centre
 * line, so the junction takes it too: a point is given the height of the
 * centre line of the road whose end it lies on, as far along it as it
 * is, up to the cut. Every road's cut edge then meets the junction at its own deck's
 * height, with no step between them on sloping ground.
 */
export function junctionDeck(net: RoadNet, terrain: Terrain, j: Junction, lift: number): (x: number, z: number) => number {
  if (j.joined) return deckOver(net, terrain, j.joined.members, j, lift);
  return deckOver(net, terrain, [j], j, lift);
}

/** The roads of junction `j` as strips from its node to where each is cut. */
function deckArms(net: RoadNet, j: Junction): { f: SegPath; fromA: boolean; length: number; x: number; z: number; dx: number; dz: number }[] {
  return j.segs.flatMap((seg, i) => {
    const f = segPath(net, seg);
    const fromA = net.segA[seg] === j.node;
    const trim = j.trims[i] ?? 0;
    // Where the cut lies past the road's own piece, the pieces on to it, each from its end nearer the node.
    const c = j.carried?.[i];
    const pieces = [{ f, fromA, length: trim }];
    let at = (fromA ? net.segB[seg] : net.segA[seg]) ?? NONE;
    for (const n of c ? [...(c.over ?? []), c.next] : []) {
      const path = segPath(net, n);
      const from = net.segA[n] === at;
      pieces.push({ f: path, fromA: from, length: n === c?.next ? c.beyond : path.length });
      at = (from ? net.segB[n] : net.segA[n]) ?? NONE;
    }
    // Each piece is the strip along the line it starts on, as a road's own piece is.
    return pieces.map((q) => {
      const start = q.f.point(q.fromA ? 0 : q.f.length);
      return { ...q, x: start.x, z: start.z, ...q.f.leaving(q.fromA) };
    });
  });
}

/** `junctionDeck` over the roads of `members`, junctions drawn as the one `at`. */
function deckOver(net: RoadNet, terrain: Terrain, members: readonly Junction[], at: Junction, lift: number): (x: number, z: number) => number {
  const arms = members.flatMap((m) => deckArms(net, m));
  const j = at;
  const atNode = heightAt(terrain, j.x, j.z) + lift;
  return (x, z) => {
    const px = x - j.x;
    const pz = z - j.z;
    if (px * px + pz * pz < 1e-12) return atNode;
    // The road whose end, the strip from the node to its cut, the point lies on
    // or nearest to: a road's cut corner is on its own end however far it
    // projects onto a neighbour. Ties, inside where ends overlap, go to the
    // road the point lies furthest along.
    let best = arms[0];
    let bestMiss = Infinity;
    let bestAlong = -Infinity;
    for (const a of arms) {
      const ex = x - a.x;
      const ez = z - a.z;
      const along = ex * a.dx + ez * a.dz;
      const across = Math.abs(-ex * a.dz + ez * a.dx);
      const miss = Math.max(0, across - a.f.half) + Math.max(0, along - a.length) + Math.max(0, -along);
      if (miss < bestMiss - 1e-6 || (miss < bestMiss + 1e-6 && along > bestAlong)) {
        bestMiss = miss;
        bestAlong = along;
        best = a;
      }
    }
    if (!best) return atNode;
    const t = Math.max(0, Math.min(best.length, bestAlong));
    const p = best.f.point(best.fromA ? t : best.f.length - t);
    return heightAt(terrain, p.x, p.z) + lift;
  };
}

/**
 * The edges of a raised junction: a fascia and railing along each of its
 * kerbs, an underside, and a pier under the node, so it reads as part of
 * the decks that meet there and not a sheet laid between them.
 */
function junctionSides(mesh: Mesh, net: RoadNet, terrain: Terrain, j: Junction, deckY: (x: number, z: number) => number): void {
  const b = ROADS.bridges;
  for (const kerb of j.kerbs) {
    for (let k = 0; k + 3 < kerb.length; k += 2) {
      const a = { x: kerb[k] ?? 0, z: kerb[k + 1] ?? 0 };
      const c = { x: kerb[k + 2] ?? 0, z: kerb[k + 3] ?? 0 };
      // Outward from the junction across this piece of kerb, in plan.
      let nx = -(c.z - a.z);
      let nz = c.x - a.x;
      const len = Math.sqrt(nx * nx + nz * nz);
      if (len < 1e-3) continue;
      nx /= len;
      nz /= len;
      // Junctions drawn as one have no one middle, but their outline always runs the same way round.
      if (j.joined || nx * ((a.x + c.x) / 2 - j.x) + nz * ((a.z + c.z) / 2 - j.z) < 0) {
        nx = -nx;
        nz = -nz;
      }
      railingPiece(mesh, a, c, deckY(a.x, a.z), deckY(c.x, c.z), nx, nz);
    }
  }
  const under = linearRgb(b.underside);
  const down: [number, number, number] = [0, -1, 0];
  const n = j.ring.length / 2;
  const centre = lit(mesh, j.x, deckY(j.x, j.z) - b.deckDepth, j.z, under, down);
  const low: number[] = [];
  for (let k = 0; k < n; k++) {
    const x = j.ring[k * 2] ?? 0;
    const z = j.ring[k * 2 + 1] ?? 0;
    low.push(lit(mesh, x, deckY(x, z) - b.deckDepth, z, under, down));
  }
  const vertex = (k: number) => (k < 0 ? centre : (low[k] ?? 0));
  for (const [p, q, r] of ringTriangles(j.ring, j.x, j.z)) face(mesh, vertex(p), vertex(q), vertex(r), vertex(r), down);
  // A pier under the node, or each of them, across the widest road.
  for (const m of j.joined?.members ?? [j]) {
    let widest = m.segs[0] ?? 0;
    for (const seg of m.segs) if (roadTypeOf(net, seg).width > roadTypeOf(net, widest).width) widest = seg;
    const f = segPath(net, widest);
    const top = deckY(m.x, m.z);
    const groundY = heightAt(terrain, m.x, m.z);
    if (top - b.deckDepth > groundY) pier(mesh, f, net.segA[widest] === m.node ? 0 : f.length, top, groundY);
  }
}

/**
 * A fascia from under the deck to a railing's top, the railing's inner
 * face and its top, along a deck's edge from `a` to `c`, at deck heights
 * `ya` and `yb`, with (nx, nz) the unit outward normal in plan.
 */
function railingPiece(mesh: Mesh, a: { x: number; z: number }, c: { x: number; z: number }, ya: number, yb: number, nx: number, nz: number): void {
  const b = ROADS.bridges;
  const rail = linearRgb(b.railing);
  const th = b.railingThickness;
  const rh = b.railingHeight;
  const up: [number, number, number] = [0, 1, 0];
  const v = (q: { x: number; z: number }, o: number, y: number, nn: readonly [number, number, number]) => lit(mesh, q.x + nx * o, y, q.z + nz * o, rail, nn);
  const out: [number, number, number] = [nx, 0, nz];
  const inn: [number, number, number] = [-nx, 0, -nz];
  face(mesh, v(a, th, ya - b.deckDepth, out), v(c, th, yb - b.deckDepth, out), v(c, th, yb + rh, out), v(a, th, ya + rh, out), out);
  face(mesh, v(a, 0, ya, inn), v(c, 0, yb, inn), v(c, 0, yb + rh, inn), v(a, 0, ya + rh, inn), inn);
  face(mesh, v(a, 0, ya + rh, up), v(c, 0, yb + rh, up), v(c, th, yb + rh, up), v(a, th, ya + rh, up), up);
}

/**
 * Gore `g` of junction `j`: the triangle between the through road's kerb
 * and the narrow road leaving it. Each corner is at the height of the road
 * it lies on, so the gore meets the through road's deck along its kerb and
 * the narrow road's at its cut. Off the ground it gets the narrow road's
 * fascia and railing along its outer edge, an underside, and a wall along
 * the through road's kerb where the narrow road has already climbed or
 * dropped away from the through road's deck; a step of a few centimetres
 * between them is asphalt.
 */
function drawGore(
  mesh: Mesh,
  markings: Mesh,
  net: RoadNet,
  terrain: Terrain,
  j: Junction,
  g: Gore,
  deck: number,
  junctions: (node: number) => Junction | null,
  ground: (mesh: Mesh, x: number, z: number, rgb: readonly number[]) => number,
): void {
  const bSeg = j.segs[g.branch] ?? 0;
  const tSeg = j.segs[g.through] ?? 0;
  const bd = segmentDraw(net, terrain, bSeg, deck, junctions);
  const td = segmentDraw(net, terrain, tSeg, deck, junctions);
  const n = g.points.length / 2;
  const pts: { x: number; z: number }[] = [];
  for (let k = 0; k < n; k++) pts.push({ x: g.points[k * 2] ?? 0, z: g.points[k * 2 + 1] ?? 0 });
  // The leading kerb from the through road's kerb to the cut, then the cut's far corner.
  const edge = pts.slice(0, -1);
  const p = pts[0] as { x: number; z: number };
  const c2 = pts[n - 1] as { x: number; z: number };
  const rgb = surfaceColour(bd.f.type);
  const shoulder = edgeLineInset(bd.f.type);
  // Along a curved through road, its kerb from the tip to the cut's far corner.
  const kerb: { x: number; z: number }[] = [];
  for (let k = 0; k + 1 < g.kerb.length; k += 2) kerb.push({ x: g.kerb[k] ?? 0, z: g.kerb[k + 1] ?? 0 });
  if (!bd.bridge && !td.bridge) {
    const vs = pts.map((q) => ground(mesh, q.x, q.z, rgb));
    if (kerb.length === 0) for (let k = 0; k + 1 < edge.length; k++) mesh.triangle(vs[n - 1] ?? 0, vs[k] ?? 0, vs[k + 1] ?? 0);
    else zipGore(mesh, edge, vs.slice(0, -1), [p, ...kerb, c2], [vs[0] ?? 0, ...kerb.map((q) => ground(mesh, q.x, q.z, rgb)), vs[n - 1] ?? 0]);
    if (shoulder !== undefined) channelLine(markings, pts, pts.map((_, k) => mesh.positions[(vs[k] ?? 0) * 3 + 1] ?? 0), shoulder);
    gorePaint(markings, net, j, g, (x, z) => heightAt(terrain, x, z));
    return;
  }
  const road = goreRoad(net, j, g);
  if (kerb.length === 0 && td.bridge) {
    // Along a straight one too, a point wherever its deck has one, so the two edges meet over uneven ground with no gap between.
    const from = throughPlace(road, p.x, p.z).u;
    const to = throughPlace(road, c2.x, c2.z).u;
    const between = throughStations(road).filter((u) => u > Math.min(from, to) + 1e-3 && u < Math.max(from, to) - 1e-3);
    if (from > to) between.reverse();
    for (const u of between) kerb.push(throughKerb(road, u, g.side, td.f.half));
  }
  // The through road's height under a point: the deck of the piece beside it, which may lie past a plain node, or behind the node.
  const draws = new Map<number, SegmentDraw>([[tSeg, td]]);
  const onThrough = (q: { x: number; z: number }) => {
    const { leg, t } = throughLeg(road, throughPlace(road, q.x, q.z).u);
    let d = draws.get(leg.path.seg);
    if (!d) {
      d = segmentDraw(net, terrain, leg.path.seg, deck, junctions);
      draws.set(leg.path.seg, d);
    }
    return d.bridge ? d.deckAt(t) : heightAt(terrain, q.x, q.z);
  };
  const trim = j.trims[g.branch] ?? 0;
  // Where the cut lies past a plain node, on the piece after it, that piece's deck there.
  const nd = g.next !== undefined ? segmentDraw(net, terrain, g.next, deck, junctions) : null;
  const cut = (q: { x: number; z: number }) => {
    if (nd && g.next !== undefined) {
      const plain = g.plain ?? (net.segA[bSeg] === j.node ? net.segB[bSeg] : net.segA[bSeg]);
      const t = net.segA[g.next] === plain ? (g.beyond ?? 0) : nd.f.length - (g.beyond ?? 0);
      return nd.bridge ? nd.deckAt(t) : heightAt(terrain, q.x, q.z);
    }
    return bd.bridge ? bd.deckAt(net.segA[bSeg] === j.node ? trim : bd.f.length - trim) : heightAt(terrain, q.x, q.z);
  };
  // Along the leading kerb the height runs evenly from the through road's deck to the cut's.
  const yp = onThrough(p);
  const yc = cut(pts[n - 2] as { x: number; z: number });
  const run: number[] = [0];
  for (let k = 1; k < edge.length; k++) run.push((run[k - 1] ?? 0) + Math.hypot((edge[k] as { x: number }).x - (edge[k - 1] as { x: number }).x, (edge[k] as { z: number }).z - (edge[k - 1] as { z: number }).z));
  const total = run[run.length - 1] ?? 0;
  const ys = edge.map((_, k) => (total > 0 ? yp + ((yc - yp) * (run[k] ?? 0)) / total : yc));
  const y2 = cut(c2);
  ys.push(y2);
  const up: [number, number, number] = [0, 1, 0];
  const top = pts.map((q, k) => lit(mesh, q.x, ys[k] ?? 0, q.z, rgb, up));
  const y2t = onThrough(c2);
  // Whether the narrow road has left the through road's deck behind by its cut, rather than differing only by the
  // slope of the ground between their centre lines.
  const walled = Math.abs(y2t - y2) > ROADS.gores.smallStep;
  // Along the through road's kerb the gore lies on its deck, or where the narrow road has left that behind, runs evenly from the tip's height to the cut's far corner's.
  const side = [p, ...kerb, c2];
  const sideRun: number[] = [0];
  for (let k = 1; k < side.length; k++) sideRun.push((sideRun[k - 1] ?? 0) + Math.hypot((side[k] as { x: number }).x - (side[k - 1] as { x: number }).x, (side[k] as { z: number }).z - (side[k - 1] as { z: number }).z));
  const sideTotal = sideRun[sideRun.length - 1] ?? 0;
  const sideYs = side.map((q, k) => (!walled && k > 0 && k < side.length - 1 ? onThrough(q) : sideTotal > 0 ? yp + ((y2 - yp) * (sideRun[k] ?? 0)) / sideTotal : y2));
  const kerbTop = kerb.map((q, k) => lit(mesh, q.x, sideYs[k + 1] ?? 0, q.z, rgb, up));
  const drawn = mesh.indices.length;
  if (kerb.length === 0) for (let k = 0; k + 1 < edge.length; k++) mesh.triangle(top[n - 1] ?? 0, top[k] ?? 0, top[k + 1] ?? 0);
  else zipGore(mesh, edge, top.slice(0, -1), side, [top[0] ?? 0, ...kerbTop, top[n - 1] ?? 0]);
  // On the gore's own surface, the height of its triangles there; on the through road's, its deck's.
  const tops = mesh.indices.slice(drawn);
  const goreY = (x: number, z: number) => meshHeight(mesh, tops, x, z);
  if (shoulder !== undefined) channelLine(markings, pts, ys, shoulder, goreY);
  gorePaint(markings, net, j, g, (x, z) => goreY(x, z) ?? onThrough({ x, z }));

  const b = ROADS.bridges;
  const rail = linearRgb(b.railing);
  const under = linearRgb(b.underside);
  const down: [number, number, number] = [0, -1, 0];
  const low = pts.map((q, k) => lit(mesh, q.x, (ys[k] ?? 0) - b.deckDepth, q.z, under, down));
  if (kerb.length > 0) {
    const kerbLow = kerb.map((q, k) => lit(mesh, q.x, (sideYs[k + 1] ?? 0) - b.deckDepth, q.z, under, down));
    zipGore(mesh, edge, low.slice(0, -1), side, [low[0] ?? 0, ...kerbLow, low[n - 1] ?? 0], down);
  }
  for (let k = 0; k + 1 < edge.length; k++) {
    if (kerb.length === 0) face(mesh, low[n - 1] ?? 0, low[k] ?? 0, low[k + 1] ?? 0, low[k + 1] ?? 0, down);
    const a = edge[k] as { x: number; z: number };
    const c = edge[k + 1] as { x: number; z: number };
    const ya = ys[k] ?? 0;
    const yb = ys[k + 1] ?? 0;
    // Outward from the gore across this piece of its outer edge, in plan.
    let nx = -(c.z - a.z);
    let nz = c.x - a.x;
    const len = Math.hypot(nx, nz);
    if (len < 1e-3) continue;
    nx /= len;
    nz /= len;
    if (nx * (c2.x - a.x) + nz * (c2.z - a.z) > 0) {
      nx = -nx;
      nz = -nz;
    }
    railingPiece(mesh, a, c, ya, yb, nx, nz);
  }
  // Where the narrow road has left the through road's deck behind, a wall between the two along the kerb.
  if (Math.abs(y2t - y2) > 1e-3) {
    // Traffic crosses a small step, so it is the road's own colour, not a strip of concrete across the lanes.
    const wall = walled ? rail : rgb;
    let mx = -(c2.z - p.z);
    let mz = c2.x - p.x;
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-3) return;
    mx /= ml;
    mz /= ml;
    // Into the gore across the kerb, and the wall faces whichever side is lower.
    const inside = edge[Math.min(1, edge.length - 1)] as { x: number; z: number };
    if (mx * (inside.x - p.x) + mz * (inside.z - p.z) < 0) {
      mx = -mx;
      mz = -mz;
    }
    const nn: [number, number, number] = y2 < y2t ? [mx, 0, mz] : [-mx, 0, -mz];
    /** The step from the gore's deck at `a` and `c` to the through road's, at `c` and `a`, and under it the one between their undersides, facing the other way. */
    const wallPiece = (a: XZ, c: XZ, [aGore, cGore]: [number, number], [cRoad, aRoad]: [number, number], normal: [number, number, number]) => {
      const quad = (drop: number, colour: readonly number[], facing: readonly [number, number, number]) => {
        const v = (q: XZ, y: number) => lit(mesh, q.x, y - drop, q.z, colour, facing);
        face(mesh, v(a, aGore), v(c, cGore), v(c, cRoad), v(a, aRoad), facing);
      };
      quad(0, wall, normal);
      quad(b.deckDepth, rail, [-normal[0], 0, -normal[2]]);
    };
    if (kerb.length === 0) {
      wallPiece(p, c2, [yp, y2], [y2t, yp], nn);
      return;
    }
    // Along a curved kerb, a piece of wall between each two of its points, from the gore's edge down or up to the through road's deck,
    // each facing square to its piece: away from the through road where the gore is lower, toward it where it is higher.
    for (let k = 0; k + 1 < side.length; k++) {
      const a = side[k] as { x: number; z: number };
      const c = side[k + 1] as { x: number; z: number };
      const aGore = sideYs[k] ?? 0;
      const cGore = sideYs[k + 1] ?? 0;
      const aRoad = k === 0 ? aGore : onThrough(a);
      const cRoad = onThrough(c);
      let px = -(c.z - a.z);
      let pz = c.x - a.x;
      const pl = Math.hypot(px, pz);
      if (pl < 1e-6) continue;
      px /= pl;
      pz /= pl;
      const mid = throughCentre(road, throughPlace(road, (a.x + c.x) / 2, (a.z + c.z) / 2).u);
      // Out from the through road on the gore's side, its left normal times the side.
      if (px * -mid.dz * g.side + pz * mid.dx * g.side < 0) {
        px = -px;
        pz = -pz;
      }
      const pn: [number, number, number] = cGore < cRoad ? [px, 0, pz] : [-px, 0, -pz];
      wallPiece(a, c, [aGore, cGore], [cRoad, aRoad], pn);
    }
  }
}

/**
 * Whether (x, z) lies in one of junction `j`'s gores' openings off the
 * through road's kerb: more than `from` metres out from its centre line on
 * the gore's side, between its tip and its far corner, as `goreJunction`
 * measured them.
 */
/** Each gore's through road, kept while the gore is: `inGoreOpening` asks for it at every step of a railing. */
const goreRoads = new WeakMap<Gore, ThroughRoad>();

function inGoreOpening(net: RoadNet, j: Junction, x: number, z: number, from = 0): boolean {
  for (const g of j.gores ?? []) {
    let road = goreRoads.get(g);
    if (!road) {
      road = goreRoad(net, j, g);
      goreRoads.set(g, road);
    }
    const q = throughPlace(road, x, z);
    if (q.u > g.open[0] && q.u < g.open[1] && q.lat * g.side > from) return true;
  }
  return false;
}

/**
 * The mitred joint `b` of a through road bent at junction `j`'s node: the
 * wedge between its two halves' cuts, level with their decks where they
 * are raised, with a railing along its outer edge but where a gore opens
 * it, and the through road's solid lines carried across, each from one
 * half's cut to the other's, meeting where they would run on to.
 */
type XZ = { x: number; z: number };

/** Twice the signed area of `poly` in x and z. */
function area2(poly: readonly XZ[]): number {
  let a = 0;
  for (let k = 0; k < poly.length; k++) {
    const p = poly[k] as XZ;
    const q = poly[(k + 1) % poly.length] as XZ;
    a += p.x * q.z - q.x * p.z;
  }
  return a;
}

/** `poly` turned, if need be, to wind the way `like` does. */
function windLike(poly: readonly XZ[], like: readonly XZ[]): XZ[] {
  return area2(poly) * area2(like) < 0 ? [...poly].reverse() : [...poly];
}

/** The part of convex `poly` on the side of the line from `a` to `b` that `sign` names: 1 its left, -1 its right (Sutherland and Hodgman). */
function clipSide(poly: readonly XZ[], a: XZ, b: XZ, sign: number): XZ[] {
  const side = (p: XZ) => sign * ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x));
  const out: XZ[] = [];
  for (let k = 0; k < poly.length; k++) {
    const p = poly[k] as XZ;
    const q = poly[(k + 1) % poly.length] as XZ;
    const sp = side(p);
    const sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const u = sp / (sp - sq);
      out.push({ x: p.x + (q.x - p.x) * u, z: p.z + (q.z - p.z) * u });
    }
  }
  return out;
}

/** The parts of convex `poly` outside convex `hole`, as convex pieces that keep `poly`'s winding; slivers left out. */
export function outsideConvex(poly: readonly XZ[], hole: readonly XZ[]): XZ[][] {
  // A mitre on the inside of a bend can meet a corner it shares: drop the repeated points, whose edges have no side.
  const kept = hole.filter((p, k) => {
    const q = hole[(k + 1) % hole.length] as XZ;
    return Math.hypot(q.x - p.x, q.z - p.z) > 1e-6;
  });
  if (kept.length < 3) return [[...poly]];
  const h = area2(kept) > 0 ? kept : [...kept].reverse();
  if (Math.abs(area2(h)) < 1e-9) return [[...poly]];
  const out: XZ[][] = [];
  let rest: XZ[] = [...poly];
  for (let k = 0; k < h.length && rest.length >= 3; k++) {
    const a = h[k] as XZ;
    const b = h[(k + 1) % h.length] as XZ;
    const outside = clipSide(rest, a, b, -1);
    if (outside.length >= 3 && Math.abs(area2(outside)) > 1e-6) out.push(outside);
    rest = clipSide(rest, a, b, 1);
  }
  return out;
}

function drawBend(
  surface: Mesh,
  markings: Mesh,
  laneMarks: Mesh,
  net: RoadNet,
  terrain: Terrain,
  j: Junction,
  b: Bend,
  ground: (mesh: Mesh, x: number, z: number, rgb: readonly number[]) => number,
): void {
  const lift = nodeLift(net, j.node);
  // Only the two halves meet in the wedge: the narrow roads leaving across gores keep to their own.
  const halves = { ...j, segs: b.through.map((i) => j.segs[i] ?? 0), trims: b.through.map((i) => j.trims[i] ?? 0) };
  const deckY = junctionDeck(net, terrain, halves, lift);
  const y = (x: number, z: number) => (lift === 0 ? heightAt(terrain, x, z) : deckY(x, z));
  const rgb = surfaceColour(j.type);
  const at = (x: number, z: number): number => {
    if (lift === 0) return ground(surface, x, z, rgb);
    const v = surface.vertex(x, deckY(x, z), z, rgb);
    surface.normals.push(0, 1, 0);
    return v;
  };
  if (lift > 0) {
    const r = ROADS.bridges;
    for (let k = 0; k + 3 < b.outer.length; k += 2) {
      const a = { x: b.outer[k] ?? 0, z: b.outer[k + 1] ?? 0 };
      const c = { x: b.outer[k + 2] ?? 0, z: b.outer[k + 3] ?? 0 };
      let nx = -(c.z - a.z);
      let nz = c.x - a.x;
      const len = Math.hypot(nx, nz);
      if (len < 1e-3) continue;
      nx /= len;
      nz /= len;
      if (nx * ((a.x + c.x) / 2 - j.x) + nz * ((a.z + c.z) / 2 - j.z) < 0) {
        nx = -nx;
        nz = -nz;
      }
      // In short steps, so the railing stops where a gore's opening starts rather than a whole piece early or late.
      const steps = Math.max(1, Math.ceil(len / ROADS.gores.railStep));
      const at = (s: number) => ({ x: a.x + ((c.x - a.x) * s) / steps, z: a.z + ((c.z - a.z) * s) / steps });
      for (let s = 0; s < steps; s++) {
        const p = at(s);
        const q = at(s + 1);
        if (inGoreOpening(net, j, (p.x + q.x) / 2, (p.z + q.z) / 2)) continue;
        railingPiece(surface, p, q, deckY(p.x, p.z), deckY(q.x, q.z), nx, nz);
      }
    }
    const under = linearRgb(r.underside);
    const down: [number, number, number] = [0, -1, 0];
    const low: number[] = [];
    for (let k = 0; k + 1 < b.ring.length; k += 2) {
      const x = b.ring[k] ?? 0;
      const z = b.ring[k + 1] ?? 0;
      low.push(lit(surface, x, deckY(x, z) - r.deckDepth, z, under, down));
    }
    const mid = lit(surface, j.x, deckY(j.x, j.z) - r.deckDepth, j.z, under, down);
    for (let k = 0; k < low.length; k++) face(surface, mid, low[k] ?? 0, low[(k + 1) % low.length] ?? 0, low[(k + 1) % low.length] ?? 0, down);
    // A pier under the node, as a usual raised junction has: the halves stand none at their ends.
    const seg = j.segs[b.through[0]] ?? 0;
    const f = segPath(net, seg);
    const top = deckY(j.x, j.z);
    const groundY = heightAt(terrain, j.x, j.z);
    if (top - r.deckDepth > groundY) pier(surface, f, net.segA[seg] === j.node ? 0 : f.length, top, groundY);
  }

  // Each solid line, as an offset across the half to the left of the way away from the node, at its cut.
  const ends = b.through.map((i) => {
    const seg = j.segs[i] ?? 0;
    const f = segPath(net, seg);
    const fromA = net.segA[seg] === j.node;
    const trim = j.trims[i] ?? 0;
    const fr = f.frame(fromA ? trim : f.length - trim);
    const sign = fromA ? 1 : -1;
    return { f, x: fr.x, z: fr.z, nx: fr.nx * sign, nz: fr.nz * sign, dx: fr.dx * sign, dz: fr.dz * sign, sign };
  });
  const [ea, eb] = ends as [(typeof ends)[number], (typeof ends)[number]];
  const width = ROADS.markings.width;
  const markLift = ROADS.markingLift;
  /** Where the line `o` across the first half's cut, toward the node, meets the line `-o` across the second's. */
  const mitre = (o: number) => {
    const pa = { x: ea.x + ea.nx * o, z: ea.z + ea.nz * o };
    const pb = { x: eb.x - eb.nx * o, z: eb.z - eb.nz * o };
    // pa - s (ea.dx, ea.dz) = pb - t (eb.dx, eb.dz)
    const det = -ea.dx * eb.dz + ea.dz * eb.dx;
    let m = { x: (pa.x + pb.x) / 2, z: (pa.z + pb.z) / 2 };
    if (Math.abs(det) > 1e-9) {
      const rx = pb.x - pa.x;
      const rz = pb.z - pa.z;
      const s = (rx * eb.dz - rz * eb.dx) / det;
      m = { x: pa.x - ea.dx * s, z: pa.z - ea.dz * s };
    }
    return { pa, pb, m };
  };
  // The median, the verges and any bus or bike lane run on across the wedge (M5.6-03, M6-02): each band that is not asphalt, where the other half has
  // the same band, as a mitred strip in the colours the halves draw it in. The wedge's asphalt is cut around them.
  const asphaltHex = surfaceHex(ea.f.type);
  const bandsB = surfaceBands(eb.f.type);
  const patches: { poly: XZ[]; rgb: readonly number[] }[] = [];
  /** How far out the paving reaches on the side `o` is on, as `mitre` counts it. */
  const paved = (o: number) =>
    Math.max(...surfaceBands(ea.f.type).filter((q) => isPaved(q.surface)).map((q) => Math.max(q.from * ea.sign * Math.sign(o), q.to * ea.sign * Math.sign(o))));
  for (const band of surfaceBands(ea.f.type)) {
    if (band.surface === "asphalt") continue;
    const o0 = Math.min(band.from * ea.sign, band.to * ea.sign);
    const o1 = Math.max(band.from * ea.sign, band.to * ea.sign);
    const matches = bandsB.some((q) => {
      const q0 = Math.min(q.from * eb.sign, q.to * eb.sign);
      const q1 = Math.max(q.from * eb.sign, q.to * eb.sign);
      return q.surface === band.surface && Math.abs(q0 + o1) < 1e-6 && Math.abs(q1 + o0) < 1e-6;
    });
    if (!matches) continue;
    const lo = mitre(o0);
    const hi = mitre(o1);
    // Outside the asphalt where a gore opens that side, traffic crosses it: left asphalt, as along the halves.
    const across = Math.min(Math.abs(o0), Math.abs(o1));
    if (across >= paved(o0 + o1) - 1e-6 && [lo, hi].some((e) => [e.pa, e.m, e.pb].some((q) => inGoreOpening(net, j, q.x, q.z, across - 0.5)))) continue;
    const kind = lift > 0 && band.surface === "verge" ? "median" : band.surface;
    const rgb = linearRgb(bandHex(kind, asphaltHex));
    patches.push({ poly: [lo.pa, lo.m, hi.m, hi.pa], rgb }, { poly: [lo.m, lo.pb, hi.pb, hi.m], rgb });
  }
  const ringPts: XZ[] = [];
  for (let k = 0; k + 1 < b.ring.length; k += 2) ringPts.push({ x: b.ring[k] ?? 0, z: b.ring[k + 1] ?? 0 });
  // On the ground, a point the cut makes takes its height across the fan triangle it lies in, not from the ground
  // under it: on the wedge's edge that is the line the road's own cut runs along, so no crack opens between them.
  const middle = { x: j.x, z: j.z };
  const fanHeight = (q: XZ): number => {
    for (let k = 0; k < ringPts.length; k++) {
      const a = middle;
      const p1 = ringPts[k] as XZ;
      const p2 = ringPts[(k + 1) % ringPts.length] as XZ;
      const det = (p1.x - a.x) * (p2.z - a.z) - (p2.x - a.x) * (p1.z - a.z);
      if (Math.abs(det) < 1e-12) continue;
      const u = ((q.x - a.x) * (p2.z - a.z) - (p2.x - a.x) * (q.z - a.z)) / det;
      const v = ((p1.x - a.x) * (q.z - a.z) - (q.x - a.x) * (p1.z - a.z)) / det;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      return (1 - u - v) * y(a.x, a.z) + u * y(p1.x, p1.z) + v * y(p2.x, p2.z);
    }
    return y(q.x, q.z);
  };
  const fan = (poly: readonly XZ[], colour: readonly number[]) => {
    const vs = poly.map((q) => {
      if (lift === 0) {
        const v = ground(surface, q.x, q.z, colour);
        surface.positions[v * 3 + 1] = fanHeight(q);
        return v;
      }
      const v = surface.vertex(q.x, deckY(q.x, q.z), q.z, colour);
      surface.normals.push(0, 1, 0);
      return v;
    });
    for (let k = 1; k + 1 < vs.length; k++) surface.triangle(vs[0] ?? 0, vs[k] ?? 0, vs[k + 1] ?? 0);
  };
  if (patches.length === 0) {
    const centre = at(j.x, j.z);
    const ring = ringPts.map((q) => at(q.x, q.z));
    for (let k = 0; k < ring.length; k++) surface.triangle(centre, ring[k] ?? 0, ring[(k + 1) % ring.length] ?? 0);
  } else {
    // The wedge's fan, less the patches, in convex pieces that keep its triangles' winding.
    for (let k = 0; k < ringPts.length; k++) {
      let pieces: XZ[][] = [[middle, ringPts[k] as XZ, ringPts[(k + 1) % ringPts.length] as XZ]];
      for (const patch of patches) pieces = pieces.flatMap((piece) => outsideConvex(piece, patch.poly));
      for (const piece of pieces) fan(piece, rgb);
    }
    for (const patch of patches) fan(windLike(patch.poly, ringPts), patch.rgb);
  }
  for (const paint of paintFor(ea.f.type)) {
    if (paint.dashed) continue;
    const o = paint.offset * ea.sign;
    // The same line on the other half: its offset there, from that half's way away from the node, is `-o`.
    const match = paintFor(eb.f.type).some((q) => !q.dashed && Math.abs(q.offset * eb.sign + o) < 1e-6 && q.rgb.every((c, i) => c === paint.rgb[i]));
    if (!match) continue;
    const lo = mitre(o - width / 2);
    const hi = mitre(o + width / 2);
    // Only the edge line by a gore gives way to it, as along the halves; the centre lines run on.
    const edges = paintFor(ea.f.type).filter((q) => q.role === "edge").map((q) => Math.abs(q.offset));
    const kerbward = edges.length > 0 ? Math.max(...edges) - 0.5 : carriageHalf(ea.f.type) / 2;
    if (inGoreOpening(net, j, lo.m.x, lo.m.z, kerbward) || inGoreOpening(net, j, hi.m.x, hi.m.z, kerbward)) continue;
    const mesh = paint.role === "sideLane" ? laneMarks : markings;
    const v = (q: { x: number; z: number }) => mesh.vertex(q.x, y(q.x, q.z) + markLift, q.z, paint.rgb);
    mesh.quad(v(lo.pa), v(lo.m), v(hi.m), v(hi.pa));
    mesh.quad(v(lo.m), v(lo.pb), v(hi.pb), v(hi.m));
  }
}

/**
 * A gore along a curved through road: the polygon from its tip along its
 * outer edge `edge` to the cut's near corner, then back along the through
 * road's kerb `side`, from the tip to the cut's far corner, with the
 * vertices `ev` and `sv` drawn at them. Both lines start at the tip. The
 * kerb bends toward the gore on one side of a curve and away on the other,
 * so the polygon is cut into ears rather than fanned, and no triangle
 * strays over the through road. With `normal`, the triangles face it.
 */
function zipGore(
  mesh: Mesh,
  edge: readonly { x: number; z: number }[],
  ev: readonly number[],
  side: readonly { x: number; z: number }[],
  sv: readonly number[],
  normal?: readonly [number, number, number],
): void {
  const pts: { x: number; z: number }[] = [...edge];
  const ids: number[] = [...ev];
  for (let k = side.length - 1; k >= 1; k--) {
    pts.push(side[k] as { x: number; z: number });
    ids.push(sv[k] ?? 0);
  }
  const cross = (a: { x: number; z: number }, b: { x: number; z: number }, c: { x: number; z: number }) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  let area = 0;
  for (let k = 0; k < pts.length; k++) {
    const a = pts[k] as { x: number; z: number };
    const b = pts[(k + 1) % pts.length] as { x: number; z: number };
    area += a.x * b.z - b.x * a.z;
  }
  const turn = area >= 0 ? 1 : -1;
  const tri = (a: number, b: number, c: number) => {
    if (a === b || b === c || a === c) return;
    if (normal) face(mesh, a, b, c, c, normal);
    else mesh.triangle(a, b, c);
  };
  const left = [...pts.keys()];
  let guard = left.length * left.length;
  while (left.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let k = 0; k < left.length; k++) {
      const i0 = left[(k + left.length - 1) % left.length] ?? 0;
      const i1 = left[k] ?? 0;
      const i2 = left[(k + 1) % left.length] ?? 0;
      const a = pts[i0] as { x: number; z: number };
      const b = pts[i1] as { x: number; z: number };
      const c = pts[i2] as { x: number; z: number };
      const c0 = cross(a, b, c) * turn;
      if (c0 < -1e-9) continue;
      // An ear holds no other corner of the polygon.
      let holds = false;
      if (c0 > 1e-9) {
        for (const m of left) {
          if (m === i0 || m === i1 || m === i2) continue;
          const q = pts[m] as { x: number; z: number };
          if (cross(a, b, q) * turn > 1e-9 && cross(b, c, q) * turn > 1e-9 && cross(c, a, q) * turn > 1e-9) {
            holds = true;
            break;
          }
        }
      }
      if (holds) continue;
      // A corner in a straight line with its neighbours goes without a triangle.
      if (c0 > 1e-9) tri(ids[i0] ?? 0, ids[i1] ?? 0, ids[i2] ?? 0);
      left.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (left.length === 3) tri(ids[left[0] ?? 0] ?? 0, ids[left[1] ?? 0] ?? 0, ids[left[2] ?? 0] ?? 0);
}

/**
 * A gore's channelizing line: a wide white line from the narrow road's edge
 * line at its cut, `inset` metres in from its leading kerb, along the
 * gore's outer edge to its tip, where it meets the through road's kerb.
 * `pts` are the gore's points, the leading kerb from the tip to the cut and
 * then the cut's far corner, and `ys` their heights. Each point of the line
 * takes its height from the gore's triangle it lies over, so it sits on
 * the surface however the ground lies.
 */
function channelLine(mesh: Mesh, pts: readonly { x: number; z: number }[], ys: readonly number[], inset: number, surfaceY?: (x: number, z: number) => number | undefined): void {
  const m = ROADS.markings;
  const n = pts.length;
  const edge = pts.slice(0, -1);
  const c = pts[n - 1];
  if (!c || edge.length < 2) return;
  const run: number[] = [0];
  for (let k = 1; k < edge.length; k++) {
    const a = edge[k - 1] as { x: number; z: number };
    const b = edge[k] as { x: number; z: number };
    run.push((run[k - 1] ?? 0) + Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.z - a.z) * (b.z - a.z)));
  }
  const total = run[run.length - 1] ?? 0;
  if (total < 1) return;
  const white = linearRgb(m.white);
  const width = m.width * m.channel;
  const up: [number, number, number] = [0, 1, 0];
  /** The height over gore triangle `k`, between the cut's far corner and edge points `k` and `k + 1`, at (x, z). */
  const planeY = (k: number, x: number, z: number): number => {
    const a = edge[k] as { x: number; z: number };
    const b = edge[k + 1] as { x: number; z: number };
    const p = { x, z };
    const area = (u: { x: number; z: number }, v: { x: number; z: number }, w: { x: number; z: number }) => (v.x - u.x) * (w.z - u.z) - (w.x - u.x) * (v.z - u.z);
    const whole = area(a, b, c);
    if (Math.abs(whole) < 1e-9) return ys[k] ?? 0;
    const wa = area(p, b, c) / whole;
    const wb = area(a, p, c) / whole;
    return wa * (ys[k] ?? 0) + wb * (ys[k + 1] ?? 0) + (1 - wa - wb) * (ys[n - 1] ?? 0);
  };
  let prev: [number, number] | null = null;
  for (let k = 0; k < edge.length; k++) {
    // Into the gore, square to the piece of kerb at this point.
    const piece = Math.min(k, edge.length - 2);
    const a = edge[piece] as { x: number; z: number };
    const b = edge[piece + 1] as { x: number; z: number };
    let nx = -(b.z - a.z);
    let nz = b.x - a.x;
    const len = Math.sqrt(nx * nx + nz * nz);
    if (len < 1e-6) continue;
    nx /= len;
    nz /= len;
    if (nx * (c.x - a.x) + nz * (c.z - a.z) < 0) {
      nx = -nx;
      nz = -nz;
    }
    const q = edge[k] as { x: number; z: number };
    const mid = (inset * (run[k] ?? 0)) / total;
    const v = (o: number): number => {
      const x = q.x + nx * o;
      const z = q.z + nz * o;
      return mesh.vertex(x, (surfaceY?.(x, z) ?? planeY(piece, x, z)) + ROADS.markingLift, z, white);
    };
    const pair: [number, number] = [v(Math.max(0, mid - width / 2)), v(mid + width / 2)];
    if (prev) face(mesh, prev[0], pair[0], pair[1], prev[1], up);
    prev = pair;
  }
}

/** The height at (x, z) of the triangles of `mesh` that `indices` name, or undefined off them all. */
function meshHeight(mesh: Mesh, indices: readonly number[], x: number, z: number): number | undefined {
  const at = (v: number, k: number) => mesh.positions[v * 3 + k] ?? 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] ?? 0;
    const b = indices[i + 1] ?? 0;
    const c = indices[i + 2] ?? 0;
    const bx = at(b, 0) - at(a, 0);
    const bz = at(b, 2) - at(a, 2);
    const cx = at(c, 0) - at(a, 0);
    const cz = at(c, 2) - at(a, 2);
    const whole = bx * cz - cx * bz;
    if (Math.abs(whole) < 1e-9) continue;
    const px = x - at(a, 0);
    const pz = z - at(a, 2);
    const u = (px * cz - cx * pz) / whole;
    const v = (bx * pz - px * bz) / whole;
    if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
    return at(a, 1) + u * (at(b, 1) - at(a, 1)) + v * (at(c, 1) - at(a, 1));
  }
  return undefined;
}

/**
 * The painted gore of gore `g` (#828): where the narrow road leaves or joins
 * the through road, the wedge between the through road's edge line and the
 * narrow road's edge line on the through road's side, carried back along
 * the narrow road from its cut until the two lines meet, as
 * `goreOutline` finds it. Its two sides are painted (a wide channelizing
 * line along the narrow road's, the through road's edge line along the
 * other) and chevrons fill it, their points toward the traffic coming
 * (MUTCD 3B.24): toward the tip where the narrow road leaves, toward the
 * cut where it joins. `heightAt` is the road's height under a point.
 */
function gorePaint(mesh: Mesh, net: RoadNet, j: Junction, g: Gore, heightAt: (x: number, z: number) => number): void {
  const outline = goreOutline(net, j, g);
  if (!outline) return;
  const { tip, cut, edgeLine } = outline;
  const m = ROADS.markings;
  const C = m.gore;
  const white = linearRgb(m.white);
  const up: [number, number, number] = [0, 1, 0];
  const lift = ROADS.markingLift;
  // A painted bar from a to b, `width` across, flat on the road.
  const bar = (a: XZ, b: XZ, width: number) => {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.sqrt(dx * dx + dz * dz);
    if (len < 1e-3) return;
    const ox = (-dz / len) * (width / 2);
    const oz = (dx / len) * (width / 2);
    const v = (x: number, z: number) => mesh.vertex(x, heightAt(x, z) + lift, z, white);
    // In pieces of at most `C.step`, so a long line follows the ground or the deck under it.
    const n = Math.max(1, Math.ceil(len / C.step));
    let prev: [number, number] | null = null;
    for (let k = 0; k <= n; k++) {
      const x = a.x + (dx * k) / n;
      const z = a.z + (dz * k) / n;
      const pair: [number, number] = [v(x - ox, z - oz), v(x + ox, z + oz)];
      if (prev) face(mesh, prev[0], pair[0], pair[1], prev[1], up);
      prev = pair;
    }
  };
  bar(tip, cut, m.width * m.channel);
  for (let k = 0; k + 1 < edgeLine.length; k++) bar(edgeLine[k] as XZ, edgeLine[k + 1] as XZ, m.width);
  for (const [a, b] of goreChevrons(outline)) bar(a, b, C.width);
}

/**
 * The arms of the chevrons in a painted gore, each from its chevron's point
 * to where it meets the gore's edge: points `ROADS.markings.gore.spacing`
 * apart along the line half way between the gore's two sides, each arm
 * `angle` off that line, running on downstream from its point. So the
 * points face the traffic coming: back toward the tip where the narrow
 * road leaves, toward the cut where it joins.
 */
export function goreChevrons(outline: GoreOutline): [XZ, XZ][] {
  const C = ROADS.markings.gore;
  const { tip, cut, nose, edge, leaves } = outline;
  const polygon = [tip, cut, nose, edge];
  const u = unitXZ(cut.x - tip.x, cut.z - tip.z);
  const v = unitXZ(edge.x - tip.x, edge.z - tip.z);
  const axis = unitXZ(u.x + v.x, u.z + v.z);
  let length = 0;
  for (const q of polygon) length = Math.max(length, (q.x - tip.x) * axis.x + (q.z - tip.z) * axis.z);
  const back = leaves ? 1 : -1;
  const cos = Math.cos(C.angle);
  const sin = Math.sin(C.angle);
  const arms = [1, -1].map((turn) => ({ x: back * (axis.x * cos - axis.z * sin * turn), z: back * (axis.z * cos + axis.x * sin * turn) }));
  const out: [XZ, XZ][] = [];
  for (let a = C.first; a < length; a += C.spacing) {
    const point = { x: tip.x + axis.x * a, z: tip.z + axis.z * a };
    for (const arm of arms) {
      const span = clipToPolygon(point, { x: point.x + arm.x * length * 2, z: point.z + arm.z * length * 2 }, polygon);
      if (!span) continue;
      // Along a curved through road the gore's side is its edge line, not the chord from tip to edge: stop there.
      const end = firstCrossing(span[0], span[1], outline.edgeLine) ?? span[1];
      if (Math.hypot(end.x - span[0].x, end.z - span[0].z) >= C.width) out.push([span[0], end]);
    }
  }
  return out;
}

function unitXZ(x: number, z: number): XZ {
  const len = Math.sqrt(x * x + z * z) || 1;
  return { x: x / len, z: z / len };
}

/** The painted gore's corners, and the through road's edge line along it, as `gorePaint` paints them. */
export interface GoreOutline {
  /** Where the narrow road's edge line, carried back along it, meets the through road's edge line. */
  tip: XZ;
  /** The narrow road's edge line at its cut. */
  cut: XZ;
  /** The cut's corner on the through road's kerb, where the two kerbs part. */
  nose: XZ;
  /** The through road's edge line abreast of the nose. */
  edge: XZ;
  /** Points along the through road's edge line from `tip` to `edge`. */
  edgeLine: XZ[];
  /** Whether the narrow road's traffic leaves the through road here, rather than joining it. */
  leaves: boolean;
}

/**
 * The painted gore of gore `g` of junction `j`: between the through road's
 * edge line on the gore's side and the narrow road's edge line on its side
 * nearer the through road, carried back straight from the narrow road's cut
 * toward the node until it meets the through road's. Null where either
 * road has no edge line there, or the lines do not meet within
 * `ROADS.markings.gore.reach` metres.
 */
export function goreOutline(net: RoadNet, j: Junction, g: Gore): GoreOutline | null {
  const n = g.points.length / 2;
  if (n < 3) return null;
  const at = (k: number): XZ => ({ x: g.points[k * 2] ?? 0, z: g.points[k * 2 + 1] ?? 0 });
  const nose = at(n - 1);
  const bSeg = j.segs[g.branch] ?? 0;
  // The narrow road's frame at its cut, which may lie on the piece after a plain node.
  let f = segPath(net, bSeg);
  let t: number;
  let towardNode: number;
  if (g.next !== undefined) {
    const plain = g.plain ?? (net.segA[bSeg] === j.node ? net.segB[bSeg] : net.segA[bSeg]);
    f = segPath(net, g.next);
    const fromPlain = net.segA[g.next] === plain;
    t = fromPlain ? (g.beyond ?? 0) : f.length - (g.beyond ?? 0);
    towardNode = fromPlain ? -1 : 1;
  } else {
    const fromA = net.segA[bSeg] === j.node;
    const trim = j.trims[g.branch] ?? 0;
    t = fromA ? trim : f.length - trim;
    towardNode = fromA ? -1 : 1;
  }
  const leaves = net.segA[bSeg] === j.node;
  const c = f.frame(t);
  // The narrow road's edge line on the side of its cut that lies on the through road's kerb.
  const side = (nose.x - c.x) * c.nx + (nose.z - c.z) * c.nz >= 0 ? 1 : -1;
  const inset = edgeInsetOn(f.type, side);
  if (inset === undefined) return null;
  const cut = { x: nose.x - c.nx * side * inset, z: nose.z - c.nz * side * inset };
  const dir = { x: c.dx * towardNode, z: c.dz * towardNode };
  const road = goreRoad(net, j, g);
  const place = throughPlace(road, nose.x, nose.z);
  const s = place.lat >= 0 ? 1 : -1;
  const throughType = segPath(net, j.segs[g.through] ?? 0).type;
  const throughInset = edgeInsetOn(throughType, 0);
  if (throughInset === undefined) return null;
  const line = Math.abs(place.lat) - throughInset;
  // How far the narrow road's line, carried back, lies outside the through road's: zero where they meet.
  const outside = (d: number) => s * throughPlace(road, cut.x + dir.x * d, cut.z + dir.z * d).lat - line;
  const reach = ROADS.markings.gore.reach;
  if (outside(0) <= 0 || outside(reach) > 0) return null;
  let lo = 0;
  let hi: number = reach;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (outside(mid) > 0) lo = mid;
    else hi = mid;
  }
  const tip = { x: cut.x + dir.x * hi, z: cut.z + dir.z * hi };
  // The through road's edge line from abreast of the tip to abreast of the nose.
  const onLine = (u: number): XZ => {
    const p = throughCentre(road, u);
    return { x: p.x - p.dz * s * line, z: p.z + p.dx * s * line };
  };
  const u0 = throughPlace(road, tip.x, tip.z).u;
  const u1 = place.u;
  const steps = Math.max(1, Math.ceil(Math.abs(u1 - u0) / 2));
  const edgeLine: XZ[] = [];
  for (let k = 0; k <= steps; k++) edgeLine.push(onLine(u0 + ((u1 - u0) * k) / steps));
  const edge = edgeLine[edgeLine.length - 1] as XZ;
  edgeLine[0] = tip;
  return { tip, cut, nose, edge, edgeLine, leaves };
}

/**
 * How far in from its kerb on `side` (1 the side its frame's normal points
 * to, -1 the other) a road of `type` has its solid edge line, or with `side`
 * 0 its white one on either side, nearest the kerb; undefined if it has none.
 */
function edgeInsetOn(type: RoadType, side: number): number | undefined {
  let inset: number | undefined;
  for (const p of slotPaint(type)) {
    if (p.role !== "edge" || p.dashed) continue;
    if (side === 0 ? p.colour !== "white" : Math.sign(p.offset) !== side) continue;
    const d = type.width / 2 - Math.abs(p.offset);
    inset = inset === undefined ? d : Math.min(inset, d);
  }
  return inset;
}

/** Where the segment from `a` to `b` first crosses polyline `line`, past its start, or null if it does not. */
function firstCrossing(a: XZ, b: XZ, line: readonly XZ[]): XZ | null {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let best = Infinity;
  for (let k = 0; k + 1 < line.length; k++) {
    const p = line[k] as XZ;
    const q = line[k + 1] as XZ;
    const ex = q.x - p.x;
    const ez = q.z - p.z;
    const den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p.x - a.x) * ez - (p.z - a.z) * ex) / den;
    const u = ((p.x - a.x) * dz - (p.z - a.z) * dx) / den;
    if (t > 1e-6 && t <= 1 && u >= 0 && u <= 1) best = Math.min(best, t);
  }
  return best === Infinity ? null : { x: a.x + dx * best, z: a.z + dz * best };
}

/** The part of the segment from `a` to `b` inside convex polygon `polygon`, either way round, or null if none. */
function clipToPolygon(a: XZ, b: XZ, polygon: readonly XZ[]): [XZ, XZ] | null {
  let area = 0;
  for (let k = 0; k < polygon.length; k++) {
    const p = polygon[k] as XZ;
    const q = polygon[(k + 1) % polygon.length] as XZ;
    area += p.x * q.z - q.x * p.z;
  }
  const turn = area >= 0 ? 1 : -1;
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  for (let k = 0; k < polygon.length; k++) {
    const p = polygon[k] as XZ;
    const q = polygon[(k + 1) % polygon.length] as XZ;
    // Inward normal of edge p to q.
    const nx = -(q.z - p.z) * turn;
    const nz = (q.x - p.x) * turn;
    const num = (a.x - p.x) * nx + (a.z - p.z) * nz;
    const den = dx * nx + dz * nz;
    if (Math.abs(den) < 1e-12) {
      if (num < 0) return null;
      continue;
    }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return [
    { x: a.x + dx * t0, z: a.z + dz * t0 },
    { x: a.x + dx * t1, z: a.z + dz * t1 },
  ];
}

/**
 * Where segment `seg`'s portal stands, if it goes down into a tunnel from
 * somewhere that is not one (M5-09): `t` metres from node A, where its
 * height over the ground under it runs through zero, kept between the
 * junction cuts `t0` and `t1`, and which way along the road the opening
 * faces, toward node B (1) or toward node A (-1). Null for a tunnel all the
 * way along, or a road that never goes under.
 */
export function portalsAt(net: RoadNet, seg: number, length: number, t0: number, t1: number): { t: number; facing: 1 | -1 }[] {
  // A tunnel on an even grade leaves the ground at both its ends, where the junctions are cut (#967).
  if (net.segLevelA[seg] === LEVEL_BORE) {
    const from = t1 - t0 > 1e-6 ? t0 : 0;
    const to = t1 - t0 > 1e-6 ? t1 : length;
    return [
      { t: from, facing: -1 },
      { t: to, facing: 1 },
    ];
  }
  const one = portalAt(net, seg, length, t0, t1);
  return one ? [one] : [];
}

export function portalAt(net: RoadNet, seg: number, length: number, t0: number, t1: number): { t: number; facing: 1 | -1 } | null {
  const a = levelOffset(net.segLevelA[seg] ?? LEVEL_GROUND);
  const b = levelOffset(net.segLevelB[seg] ?? LEVEL_GROUND);
  if ((a < 0) === (b < 0)) return null;
  // The ramp is drawn running between the cuts (`cutLift`), so it reaches the ground there.
  const from = t1 - t0 > 1e-6 ? t0 : 0;
  const to = t1 - t0 > 1e-6 ? t1 : length;
  const t = Math.min(Math.max(from + ((to - from) * a) / (a - b), t0), t1);
  // The opening faces the end that is not underground, where the road comes from.
  return { t, facing: a >= 0 ? -1 : 1 };
}

/**
 * How far out along the approach a portal's wing walls may run, for the
 * portal `mouth` on segment `seg` cut at `t0` and `t1`. Up to
 * `ROADS.portals.wingLength`, but where the road coming in starts at a
 * junction, no further than the junction's cut, so they never stand out
 * over the junction or the road it meets. A road that only runs on through
 * the node, or none, leaves them their full length.
 */
export function wingReach(net: RoadNet, seg: number, mouth: { t: number; facing: 1 | -1 }, t0: number, t1: number): number {
  const full = ROADS.portals.wingLength;
  const node = (mouth.facing < 0 ? net.segA[seg] : net.segB[seg]) ?? NONE;
  if (roadSegmentsAt(net, node).length <= 2) return full;
  const room = mouth.facing < 0 ? mouth.t - t0 : t1 - mouth.t;
  return Math.min(Math.max(room, 0), full);
}

/**
 * How far behind a portal's face, at `t` along a segment `length` long and
 * facing along it by `facing`, its earth cover reaches: to where the ramp
 * behind it is `ROADS.portals.cover.hideDepth` metres under the ground, by
 * `depth(t)`, so the terrain hides the rest. Kept between the cover's
 * `minLength` and `maxLength` past the headwall.
 */
export function coverReach(length: number, t: number, facing: 1 | -1, depth: (t: number) => number): number {
  const c = ROADS.portals.cover;
  const k = ROADS.portals;
  const most = k.thickness + c.maxLength;
  let s = 0;
  for (; s < most; s += 1) {
    const at = t - facing * s;
    // Past the ramp's far end the road is in the tunnel, well under the ground.
    if (at < 0 || at > length || depth(at) >= c.hideDepth) break;
  }
  return Math.min(Math.max(s, k.thickness + c.minLength), most);
}

/**
 * A tunnel portal on `f` at `t` metres along it, its opening facing along
 * the road by `facing`, on ground at height `g`: a headwall across the road
 * with a dark opening as wide as the road, and a wing wall each side
 * sloping down to the ground over `wings` metres along the approach, none
 * when that is under a metre. Behind it is a mound of
 * earth in `cover`, as wide as the headwall and held by a side wall each
 * side, that reaches `reach` metres back from its face, over the ramp
 * behind it, with `groundAt` the terrain's height. No earth lies beside the
 * road. See `ROADS.portals`.
 */
function portal(mesh: Mesh, cover: Mesh, f: SegPath, t: number, facing: 1 | -1, g: number, reach: number, wings: number, groundAt: (x: number, z: number) => number): void {
  const k = ROADS.portals;
  const concrete = linearRgb(k.concrete);
  const cap = linearRgb(k.cap);
  const dark = linearRgb(k.inside);
  const fr = f.frame(t);
  // Out along the approach, and across the road.
  const ox = fr.dx * facing;
  const oz = fr.dz * facing;
  const at = (out: number, across: number): [number, number] => [fr.x + ox * out + fr.nx * across, fr.z + oz * out + fr.nz * across];
  const v = (out: number, across: number, y: number, rgb: readonly number[], n: readonly [number, number, number]) => {
    const [x, z] = at(out, across);
    return lit(mesh, x, y, z, rgb, n);
  };
  const toward: [number, number, number] = [ox, 0, oz];
  const away: [number, number, number] = [-ox, 0, -oz];
  const side = (s: number): [number, number, number] => [fr.nx * s, 0, fr.nz * s];
  const up: [number, number, number] = [0, 1, 0];
  const down: [number, number, number] = [0, -1, 0];
  const low = g - k.footing;
  /** A block from `o0` to `o1` out along the approach, `c0` to `c1` across, `y0` to `y1` up: its four sides, its top and its underside. */
  const block = (o0: number, o1: number, c0: number, c1: number, y0: number, y1: number): void => {
    face(mesh, v(o1, c0, y0, concrete, toward), v(o1, c1, y0, concrete, toward), v(o1, c1, y1, concrete, toward), v(o1, c0, y1, concrete, toward), toward);
    face(mesh, v(o0, c0, y0, concrete, away), v(o0, c1, y0, concrete, away), v(o0, c1, y1, concrete, away), v(o0, c0, y1, concrete, away), away);
    face(mesh, v(o0, c1, y0, concrete, side(1)), v(o1, c1, y0, concrete, side(1)), v(o1, c1, y1, concrete, side(1)), v(o0, c1, y1, concrete, side(1)), side(1));
    face(mesh, v(o0, c0, y0, concrete, side(-1)), v(o1, c0, y0, concrete, side(-1)), v(o1, c0, y1, concrete, side(-1)), v(o0, c0, y1, concrete, side(-1)), side(-1));
    face(mesh, v(o0, c0, y1, cap, up), v(o1, c0, y1, cap, up), v(o1, c1, y1, cap, up), v(o0, c1, y1, cap, up), up);
    face(mesh, v(o0, c0, y0, concrete, down), v(o1, c0, y0, concrete, down), v(o1, c1, y0, concrete, down), v(o0, c1, y0, concrete, down), down);
  };
  const half = f.half;
  const outer = half + k.wing;
  const back = -k.thickness;
  // The headwall: a pier each side of the opening and the lintel over it.
  block(back, 0, half, outer, low, g + k.height);
  block(back, 0, -outer, -half, low, g + k.height);
  block(back, 0, -half, half, g + k.opening, g + k.height);
  // The dark inside, at the back of the opening so its sides and lintel show their depth, hiding the road as it goes down.
  const inside = back + 0.05;
  face(mesh, v(inside, -half, low, dark, toward), v(inside, half, low, dark, toward), v(inside, half, g + k.opening, dark, toward), v(inside, -half, g + k.opening, dark, toward), toward);
  // A wing wall each side, its top sloping from the headwall's down to the ground.
  const w = wings;
  const top0 = g + k.height;
  const top1 = g + 0.3;
  for (const s of w < 1 ? [] : [1, -1]) {
    const c0 = s * (outer - k.wingThickness);
    const c1 = s * outer;
    face(mesh, v(0, c1, low, concrete, side(s)), v(w, c1, low, concrete, side(s)), v(w, c1, top1, concrete, side(s)), v(0, c1, top0, concrete, side(s)), side(s));
    face(mesh, v(0, c0, low, concrete, side(-s)), v(w, c0, low, concrete, side(-s)), v(w, c0, top1, concrete, side(-s)), v(0, c0, top0, concrete, side(-s)), side(-s));
    const slope: [number, number, number] = [ox * (top0 - top1) / w, 1, oz * (top0 - top1) / w];
    const len = Math.hypot(slope[0], slope[1], slope[2]);
    const n: [number, number, number] = [slope[0] / len, slope[1] / len, slope[2] / len];
    face(mesh, v(0, c0, top0, cap, n), v(w, c0, top1, cap, n), v(w, c1, top1, cap, n), v(0, c1, top0, cap, n), n);
    face(mesh, v(w, c0, low, concrete, toward), v(w, c1, low, concrete, toward), v(w, c1, top1, concrete, toward), v(w, c0, top1, concrete, toward), toward);
  }

  // The earth, only behind the headwall and only as wide as it, between two side walls: none beside the road. Its height over the ground at `out` along the approach.
  const c = k.cover;
  const crest = k.height - c.below;
  const level = back - c.plateau;
  const tail = Math.max(reach - c.plateau - k.thickness, 1);
  const rise = (out: number): number => {
    if (out >= level) return crest;
    // Falling from the crest to just under the ground, level at the top and easing out at the foot.
    const u = Math.min((level - out) / tail, 1);
    return crest * (1 - u) * (1 - u) * (1 + 2 * u) - c.sink * u;
  };
  // Near the headwall the earth sits on its ground, so it meets the wall's top evenly however the ground slopes across; further back, on the terrain.
  const onTerrain = (out: number): number => Math.min(Math.max((back - out) / (c.plateau + k.thickness), 0), 1);
  const behind: number[] = [back];
  for (let o = level; o > -reach; o -= c.step) behind.push(o);
  behind.push(-reach);
  const ground = (out: number, across: number, h: number, terrainShare: number): [number, number, number] => {
    const [x, z] = at(out, across);
    return [x, g + (groundAt(x, z) - g) * terrainShare + h, z];
  };
  // Over the road, from one side wall's inner face to the other's. Smooth normals, facing up.
  const inner = outer - k.wingThickness;
  const cols = Math.max(2, Math.ceil((2 * inner) / c.step) + 1);
  const pts = behind.map((o) => Array.from({ length: cols }, (_, j) => ground(o, -inner + (2 * inner * j) / (cols - 1), rise(o), onTerrain(o))));
  const ids: number[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const row: number[] = [];
    for (let j = 0; j < cols; j++) {
      const p = pts[i]?.[j] ?? [0, 0, 0];
      const a = pts[Math.max(i - 1, 0)]?.[j] ?? p;
      const b = pts[Math.min(i + 1, pts.length - 1)]?.[j] ?? p;
      const l = pts[i]?.[Math.max(j - 1, 0)] ?? p;
      const r = pts[i]?.[Math.min(j + 1, cols - 1)] ?? p;
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = r[0] - l[0], vy = r[1] - l[1], vz = r[2] - l[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (ny < 0) [nx, ny, nz] = [-nx, -ny, -nz];
      const len = Math.hypot(nx, ny, nz) || 1;
      row.push(lit(cover, p[0], p[1], p[2], concrete, [nx / len, ny / len, nz / len]));
    }
    ids.push(row);
  }
  for (let i = 0; i + 1 < ids.length; i++)
    for (let j = 0; j + 1 < cols; j++) face(cover, ids[i]?.[j] ?? 0, ids[i + 1]?.[j] ?? 0, ids[i + 1]?.[j + 1] ?? 0, ids[i]?.[j + 1] ?? 0, up);
  // A side wall each side, on from the headwall's back as far as the earth: its top `below` over the earth, stepping down with it, its foot `footing` under the ground.
  for (const s of [1, -1]) {
    const c0 = s * inner;
    const c1 = s * outer;
    const top = (o: number, across: number) => ground(o, across, rise(o) + c.below, onTerrain(o));
    const foot = (o: number, across: number) => ground(o, across, -k.footing, onTerrain(o));
    const at3 = (p: [number, number, number], rgb: readonly number[], n: readonly [number, number, number]) => lit(mesh, p[0], p[1], p[2], rgb, n);
    for (let i = 0; i + 1 < behind.length; i++) {
      const o0 = behind[i] ?? 0;
      const o1 = behind[i + 1] ?? 0;
      const n = side(s);
      face(mesh, at3(foot(o0, c1), concrete, n), at3(foot(o1, c1), concrete, n), at3(top(o1, c1), concrete, n), at3(top(o0, c1), concrete, n), n);
      // The inner face shows over the earth by `below`.
      const m = side(-s);
      const e0 = ground(o0, c0, rise(o0), onTerrain(o0));
      const e1 = ground(o1, c0, rise(o1), onTerrain(o1));
      face(mesh, at3(e0, concrete, m), at3(e1, concrete, m), at3(top(o1, c0), concrete, m), at3(top(o0, c0), concrete, m), m);
      // The cap, sloping as the wall steps down.
      const t0 = top(o0, c1);
      const t1 = top(o1, c1);
      const dx = t1[0] - t0[0], dy = t1[1] - t0[1], dz = t1[2] - t0[2];
      const run = Math.hypot(dx, dz) || 1;
      const tilt = dy / run;
      const cn: [number, number, number] = [(-dx / run) * tilt, 1, (-dz / run) * tilt];
      const cl = Math.hypot(cn[0], cn[1], cn[2]);
      const capN: [number, number, number] = [cn[0] / cl, cn[1] / cl, cn[2] / cl];
      face(mesh, at3(top(o0, c0), cap, capN), at3(top(o1, c0), cap, capN), at3(t1, cap, capN), at3(t0, cap, capN), capN);
    }
    // Its end, where it meets the ground.
    const oe = behind[behind.length - 1] ?? 0;
    face(mesh, at3(foot(oe, c0), concrete, away), at3(foot(oe, c1), concrete, away), at3(top(oe, c1), concrete, away), at3(top(oe, c0), concrete, away), away);
  }
}

/**
 * Where a bridge's piers stand, metres along it: evenly spaced, at most
 * `ROADS.bridges.pierSpacing` apart, along the level deck. None where the
 * ramps run, which meet the ground at the bank nodes.
 */
export function pierStations(length: number, deckAt: (t: number) => number, deck: number): number[] {
  let from = 0;
  while (from < length && deckAt(from) < deck - 1e-6) from += 1;
  let to = length;
  while (to > from && deckAt(to) < deck - 1e-6) to -= 1;
  const span = to - from;
  if (span <= 0) return [];
  const gaps = Math.max(1, Math.ceil(span / ROADS.bridges.pierSpacing));
  const out: number[] = [];
  for (let k = 0; k <= gaps; k++) out.push(from + (span * k) / gaps);
  return out;
}

/** Where a raised road's piers stand, metres along it: evenly spaced, at most `ROADS.bridges.pierSpacing` apart, not at its ends. */
export function raisedPierStations(length: number): number[] {
  const gaps = Math.max(1, Math.ceil(length / ROADS.bridges.pierSpacing));
  const out: number[] = [];
  for (let k = 1; k < gaps; k++) out.push((length * k) / gaps);
  return out.length > 0 ? out : [length / 2];
}

/** The radius of the circle round a pier's footprint under road `f`, metres: from its middle to a corner. */
export function pierRadius(f: Pick<SegPath, "half">): number {
  const b = ROADS.bridges;
  return Math.hypot(b.pierThickness / 2, f.half * b.pierWidthShare);
}

/** A pier at `t` along a bridge: a box from under the deck at `top` down into the ground at `bottom`. */
function pier(mesh: Mesh, f: SegPath, t: number, top: number, bottom: number): void {
  const b = ROADS.bridges;
  const fr = f.frame(t);
  const rgb = linearRgb(b.pier);
  const hy = top - b.deckDepth;
  const lo = bottom - b.pierFooting;
  if (hy <= lo) return;
  const along = b.pierThickness / 2;
  const across = f.half * b.pierWidthShare;
  const corner = (sa: number, sc: number, y: number, n: readonly [number, number, number]) =>
    lit(mesh, fr.x + fr.dx * along * sa + fr.nx * across * sc, y, fr.z + fr.dz * along * sa + fr.nz * across * sc, rgb, n);
  const sides: [number, number, number, number][] = [
    [1, -1, 1, 1],
    [-1, 1, -1, -1],
    [-1, 1, 1, 1],
    [1, -1, -1, -1],
  ];
  // Each side as (along, across) at its two corners: the two faces across the road, then the two along it.
  for (const [a0, c0, a1, c1] of sides) {
    const n: [number, number, number] =
      a0 === a1 ? [fr.dx * a0, 0, fr.dz * a0] : [fr.nx * c0, 0, fr.nz * c0];
    face(mesh, corner(a0, c0, lo, n), corner(a1, c1, lo, n), corner(a1, c1, hy, n), corner(a0, c0, hy, n), n);
  }
}

/** A flat quad painted on a strip piece: from `ta` to `tb` along, from `o0` to `o1` across. */
function paintQuad(mesh: Mesh, f: SegPath, p: Piece, ta: number, tb: number, o0: number, o1: number, rgb: readonly number[]): void {
  const lift = ROADS.markingLift;
  const at = (t: number, o: number) => {
    const c = f.frame(t);
    return mesh.vertex(c.x + c.nx * o, pieceHeight(f, p, t, o) + lift, c.z + c.nz * o, rgb);
  };
  mesh.quad(at(ta, o0), at(tb, o0), at(tb, o1), at(ta, o1));
}

/** A painted line on a strip piece, only where it lies between `from` and `to` along the segment. */
function paintPiece(mesh: Mesh, f: SegPath, p: Piece, paint: Paint, width: number, from: number, to: number): void {
  const o0 = paint.offset - width / 2;
  const o1 = paint.offset + width / 2;
  const lo = Math.max(p.t0, from);
  const hi = Math.min(p.t1, to);
  if (hi - lo <= 1e-3) return;
  if (!paint.dashed) {
    paintQuad(mesh, f, p, lo, hi, o0, o1, paint.rgb);
    return;
  }
  const period = ROADS.markings.dash + ROADS.markings.gap;
  // Dashes sit at fixed places along the segment, so they line up across pieces.
  for (let start = Math.floor(lo / period) * period; start < hi; start += period) {
    const ta = Math.max(lo, start);
    const tb = Math.min(hi, start + ROADS.markings.dash);
    if (tb - ta > 1e-3) paintQuad(mesh, f, p, ta, tb, o0, o1, paint.rgb);
  }
}

/**
 * The bay marks across each row of parking (M5.6-03, road-strips.ts `parkingRows`): a white line across the row
 * every `STREET_PROPS.parked.kerbSlot` metres from node A, so each car parked along the kerb (street-props.ts) stands
 * between two. Only between `from` and `to`, as the lane lines.
 */
function bayMarks(mesh: Mesh, f: SegPath, p: Piece, from: number, to: number): void {
  const rows = parkingRows(f.type);
  if (rows.length === 0) return;
  const slot = STREET_PROPS.parked.kerbSlot;
  const w = ROADS.markings.width;
  const white = linearRgb(ROADS.markings.white);
  const lo = Math.max(p.t0, from);
  const hi = Math.min(p.t1, to);
  for (let t = Math.ceil((lo + w / 2) / slot) * slot; t + w / 2 <= hi; t += slot) {
    for (const row of rows) paintQuad(mesh, f, p, t - w / 2, t + w / 2, row.from, row.to, white);
  }
}

/** The bars of a zebra crossing from `span[0]` to `span[1]` along the segment, the part on piece `p`. */
function zebra(mesh: Mesh, f: SegPath, p: Piece, span: readonly [number, number]): void {
  const lo = Math.max(p.t0, span[0]);
  const hi = Math.min(p.t1, span[1]);
  if (hi - lo <= 1e-3) return;
  const c = ROADS.crossings;
  const white = linearRgb(ROADS.markings.white);
  const usable = 2 * carriageHalf(f.type) - 2 * c.margin;
  const count = Math.max(1, Math.floor((usable + c.space) / (c.bar + c.space)));
  const total = count * c.bar + (count - 1) * c.space;
  for (let k = 0; k < count; k++) {
    const o = -total / 2 + k * (c.bar + c.space);
    paintQuad(mesh, f, p, lo, hi, o, o + c.bar, white);
  }
}

/** Whether node `node` is where a road joins a ring and gives way to it. */
export function entersRing(net: RoadNet, node: number): boolean {
  // Most nodes touch no ring, and finding that out is cheaper than the junction's type.
  if (node === NONE || !liveNode(net, node) || !roadSegmentsAt(net, node).some((s) => isRingSeg(net, s))) return false;
  // A ring's own junction, or a node where more roads meet it, at which the sim counts the ring as the priority road.
  const type = junctionTypeOf(net as RoadNetwork, node);
  return type === "roundabout" || type === "priority";
}

/**
 * A row of yield teeth (MUTCD 3B.16) across the lanes that bring traffic to
 * the end of road `f` at `at`: toward node B when `towardB`, else toward A.
 * Each tooth is a triangle whose base lies on the line at `at` and whose
 * point faces the traffic coming. Painted only on the piece `p` that holds
 * the row.
 */
function yieldTeeth(mesh: Mesh, f: SegPath, p: Piece, at: number, towardB: boolean): void {
  const Y = ROADS.markings.yieldTeeth;
  // The point sits back along the road from the base, the way the traffic comes from.
  const tip = towardB ? at - Y.depth : at + Y.depth;
  // On the piece that holds the row's base line, its points reaching onto the piece before if they must.
  if (towardB ? at <= p.t0 || at > p.t1 + 1e-6 : at < p.t0 - 1e-6 || at >= p.t1) return;
  const white = linearRgb(ROADS.markings.white);
  const lift = ROADS.markingLift;
  const vertex = (t: number, o: number) => {
    const c = f.frame(t);
    return mesh.vertex(c.x + c.nx * o, pieceHeight(f, p, t, o) + lift, c.z + c.nz * o, white);
  };
  const half = Y.laneWidth / 2;
  for (const lane of laneCentres(f.type)) {
    if (lane.direction !== (towardB ? "forward" : "backward")) continue;
    const count = Math.max(1, Math.floor((2 * half + Y.gap) / (Y.base + Y.gap)));
    const span = count * Y.base + (count - 1) * Y.gap;
    for (let k = 0; k < count; k++) {
      const o = lane.offset - span / 2 + k * (Y.base + Y.gap);
      mesh.triangle(vertex(at, o), vertex(at, o + Y.base), vertex(tip, o + Y.base / 2));
    }
  }
}

/**
 * Where marks `length` metres long start along a road painted from `t0` to `t1`: `spacing` metres apart at fixed
 * places along the stretch, centred in it when only one fits, and none on a stretch too short for one.
 */
function markPlaces(t0: number, t1: number, length: number, spacing: number): number[] {
  const usable = t1 - t0 - length;
  if (usable < 2) return [];
  const count = Math.max(1, Math.floor(usable / spacing) + 1);
  const first = t0 + (usable - (count - 1) * spacing) / 2;
  return Array.from({ length: count }, (_, n) => first + n * spacing);
}

/** A stroke of a painted mark, metres as its reader sees it from below: across to the right and up the road, from (x0, y0) to (x1, y1). */
type Stroke = readonly [x0: number, y0: number, x1: number, y1: number];

/**
 * The strokes of "BUS" along their middles, centred on (0, 0). The B's corners on the right are cut back, so it
 * does not read as an 8.
 */
function busStrokes(): Stroke[] {
  const { length, letter, gap, stroke } = ROADS.sideLanes.bus;
  const x = letter / 2 - stroke / 2;
  const y = length / 2 - stroke / 2;
  const cut = stroke;
  const step = letter + gap;
  const at = (dx: number, s: Stroke): Stroke => [s[0] + dx, s[1], s[2] + dx, s[3]];
  const h = stroke / 2;
  const b: Stroke[] = [
    [-x, -y - h, -x, y + h],
    ...[-y, 0, y].map((v): Stroke => [-x + h, v, x - cut / 2, v]),
    [x, h + cut / 2, x, y - cut / 2],
    [x, -y + cut / 2, x, -h - cut / 2],
  ];
  const u: Stroke[] = [
    [-x, -y - h, -x, y + h],
    [x, -y - h, x, y + h],
    [-x + h, -y, x - h, -y],
  ];
  const s: Stroke[] = [
    ...[-y, 0, y].map((v): Stroke => [-x - h, v, x + h, v]),
    [-x, h, -x, y - h],
    [x, -y + h, x, -h],
  ];
  return [...b.map((k) => at(-step, k)), ...u, ...s.map((k) => at(step, k))];
}

/** The strokes of a bicycle seen from its side, centred on (0, 0): two wheels, the frame, the bars and the saddle. */
function bikeStrokes(): Stroke[] {
  const { length, width } = ROADS.sideLanes.bike;
  // Drawn 1 wide and 0.75 tall, then stretched to its width and length.
  const r = 0.21;
  const hub = 0.29;
  const out: Stroke[] = [];
  const sides = 10;
  for (const cx of [-hub, hub]) {
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * 2 * Math.PI;
      const b = ((k + 1) / sides) * 2 * Math.PI;
      out.push([cx + r * Math.cos(a), r + r * Math.sin(a), cx + r * Math.cos(b), r + r * Math.sin(b)]);
    }
  }
  out.push(
    // The chain stay, the seat tube, the seat stay, the top tube, the down tube and the fork.
    [-hub, r, -0.03, r],
    [-0.03, r, -0.14, 0.66],
    [-hub, r, -0.12, 0.56],
    [-0.12, 0.56, 0.19, 0.56],
    [-0.03, r, 0.19, 0.56],
    [hub, r, 0.17, 0.72],
    // The saddle and the bars.
    [-0.23, 0.67, -0.06, 0.67],
    [0.17, 0.72, 0.29, 0.73],
  );
  return out.map(([x0, y0, x1, y1]) => [x0 * width, (y0 / 0.75 - 0.5) * length, x1 * width, (y1 / 0.75 - 0.5) * length]);
}

/** Both marks' strokes, worked out once. */
let markStrokes: Record<"bus" | "bike", readonly Stroke[]> | null = null;

/**
 * The marks in a road's bus and bike lanes (M6-02): "BUS" and a bicycle, at the same places along every such lane,
 * each the right way up for the traffic in its own. A mark belongs to the piece its middle is on.
 */
function sideLaneMarks(mesh: Mesh, f: SegPath, p: Piece, t0: number, t1: number): void {
  const lanes = sideLanes(f.type);
  if (lanes.length === 0) return;
  const S = ROADS.sideLanes;
  markStrokes ??= { bus: busStrokes(), bike: bikeStrokes() };
  const white = linearRgb(ROADS.markings.white);
  const lift = ROADS.markingLift;
  const length = Math.max(S.bus.length, S.bike.length * S.bike.most);
  for (const start of markPlaces(t0, t1, length, S.spacing)) {
    const middle = start + length / 2;
    if (middle < p.t0 || middle >= p.t1) continue;
    for (const lane of lanes) {
      const way = lane.direction === "forward" ? 1 : -1;
      const size = lane.mark === "bus" ? 1 : Math.min(S.bike.most, lane.width / (ROAD_WIDTH_CLASSES.slotWidth / 2));
      const half = (lane.mark === "bus" ? S.bus.stroke : S.bike.stroke * size) / 2;
      const vertex = (x: number, y: number) => {
        const t = middle + way * y;
        const o = lane.offset + way * x;
        const c = f.frame(t);
        return mesh.vertex(c.x + c.nx * o, pieceHeight(f, p, t, o) + lift, c.z + c.nz * o, white);
      };
      for (const [x0, y0, x1, y1] of markStrokes[lane.mark]) {
        const len = Math.hypot(x1 - x0, y1 - y0);
        const nx = (-(y1 - y0) / len) * half;
        const ny = ((x1 - x0) / len) * half;
        const [ax, ay, bx, by] = [x0 * size, y0 * size, x1 * size, y1 * size];
        mesh.quad(vertex(ax - nx, ay - ny), vertex(bx - nx, by - ny), vertex(bx + nx, by + ny), vertex(ax + nx, ay + ny));
      }
    }
  }
}

/**
 * The raised kerb `strip` of a protected bike lane on piece `p` (M6-02): `kerbHeight` over the surface with a face
 * each side, between `from` and `to` along the segment, and an end where it stops there.
 */
function bikeKerbPiece(mesh: Mesh, f: SegPath, p: Piece, strip: { from: number; to: number }, from: number, to: number): void {
  const lo = Math.max(p.t0, from);
  const hi = Math.min(p.t1, to);
  if (hi - lo <= 1e-3) return;
  const { kerb } = walkColours();
  const h = ROADS.sidewalks.kerbHeight;
  const vertex = (t: number, o: number, up: number, n: readonly [number, number, number]) => {
    const c = f.frame(t);
    return lit(mesh, c.x + c.nx * o, pieceHeight(f, p, t, o) + up, c.z + c.nz * o, kerb, n);
  };
  const c = f.frame((lo + hi) / 2);
  face(mesh, vertex(lo, strip.from, h, upright3), vertex(hi, strip.from, h, upright3), vertex(hi, strip.to, h, upright3), vertex(lo, strip.to, h, upright3), upright3);
  for (const [o, side] of [[strip.from, -1], [strip.to, 1]] as const) {
    const n: [number, number, number] = [c.nx * side, 0, c.nz * side];
    face(mesh, vertex(lo, o, 0, n), vertex(hi, o, 0, n), vertex(hi, o, h, n), vertex(lo, o, h, n), n);
  }
  for (const [t, way, end] of [[lo, -1, lo === from], [hi, 1, hi === to]] as const) {
    if (!end) continue;
    const e = f.frame(t);
    const n: [number, number, number] = [e.dx * way, 0, e.dz * way];
    face(mesh, vertex(t, strip.from, 0, n), vertex(t, strip.to, 0, n), vertex(t, strip.to, h, n), vertex(t, strip.from, h, n), n);
  }
}

/**
 * One-way arrows in every lane, pointing from node A to node B. An arrow
 * belongs to the piece its tail is on. The sim gives one-ways no direction
 * of their own until issue 12, so A to B is the direction.
 */
function arrows(mesh: Mesh, f: SegPath, p: Piece, t0: number, t1: number): void {
  const m = ROADS.markings;
  const length = m.arrowShaft.length + m.arrowHead.length;
  const white = linearRgb(m.white);
  const lanes = laneCentres(f.type);
  const lift = ROADS.markingLift;
  for (const tail of markPlaces(t0, t1, length, m.arrowSpacing)) {
    if (tail < p.t0 || tail >= p.t1) continue;
    for (const { offset: o } of lanes) {
      const neck = tail + m.arrowShaft.length;
      const tip = neck + m.arrowHead.length;
      const sw = m.arrowShaft.width / 2;
      paintQuad(mesh, f, p, tail, neck, o - sw, o + sw, white);
      const at = (t: number, off: number) => {
        const c = f.frame(t);
        return mesh.vertex(c.x + c.nx * off, pieceHeight(f, p, t, off) + lift, c.z + c.nz * off, white);
      };
      const hw = m.arrowHead.width / 2;
      mesh.triangle(at(neck, o - hw), at(tip, o), at(neck, o + hw));
    }
  }
}

// ---------------------------------------------------------------------------
// What a change touches

/**
 * Furthest along a road, from its node, that a junction changes what is
 * drawn: its sharpest corner, the room for a rounded kerb past it, and the
 * crossing and the lane lines that stop short of it.
 */
const JUNCTION_REACH =
  ROADS.maxTrim +
  ROADS.corners.maxCut +
  3 * ROADS.crossings.gap +
  ROADS.crossings.length +
  Math.max(ROADS.markings.width, ROADS.lamps.clear);

/** Segment `seg`'s type and levels, which decide how wide it is and what meets it. */
function segKind(net: RoadNet, seg: number): string {
  return `${net.segType[seg]},${net.segLevelA[seg]},${net.segLevelB[seg]}`;
}

/**
 * Which chunks each road segment and node draws in, kept current from the
 * mirror's deltas. Client-side derived data, rebuilt from the graph on a
 * snapshot.
 */
export class RoadChunks {
  /** Per chunk: road segments with a piece there, and nodes there. */
  readonly chunkSegs: Set<number>[] = [];
  readonly chunkNodes: Set<number>[] = [];
  /** What each indexed segment was when indexed: its ends, its type and levels as one key, and its chunks. */
  private readonly segs = new Map<number, { a: number; b: number; kind: string; chunks: number[] }>();
  private readonly nodes = new Map<number, number>();

  constructor() {
    for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
      this.chunkSegs.push(new Set());
      this.chunkNodes.push(new Set());
    }
  }

  /** Forgets everything and indexes `net` afresh. */
  reset(net: RoadNet): void {
    for (const s of this.chunkSegs) s.clear();
    for (const s of this.chunkNodes) s.clear();
    this.segs.clear();
    this.nodes.clear();
    for (let node = 0; node < net.nodeFlags.length; node++) this.indexNode(net, node);
    for (let seg = 0; seg < net.segFlags.length; seg++) this.indexSeg(net, seg);
  }

  private indexNode(net: RoadNet, node: number): void {
    if (!liveNode(net, node)) return;
    const chunk = chunkAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0);
    this.nodes.set(node, chunk);
    this.chunkNodes[chunk]?.add(node);
  }

  private indexSeg(net: RoadNet, seg: number): void {
    if (!liveRoadSegment(net, seg)) return;
    const f = segPath(net, seg);
    const chunks = new Set<number>();
    if (f.curved) {
      // Every chunk a piece is drawn in, cut exactly as the surface and the lines are.
      for (const st of [f.stations(0, f.length, ROADS.sampleStep), f.stations(0, f.length, ROADS.cityLines.sampleStep, ROADS.curves.lineTurn)]) {
        for (let k = 0; k + 1 < st.length; k++) {
          const p = f.point(((st[k] ?? 0) + (st[k + 1] ?? 0)) / 2);
          chunks.add(chunkAt(p.x, p.z));
        }
      }
    } else {
      lineChunks(f.ax, f.az, f.dx, f.dz, f.length, chunks);
    }
    const list = [...chunks].sort((p, q) => p - q);
    this.segs.set(seg, { a: net.segA[seg] ?? NONE, b: net.segB[seg] ?? NONE, kind: segKind(net, seg), chunks: list });
    for (const c of list) this.chunkSegs[c]?.add(seg);
  }

  private unindexNode(node: number, into: Set<number>): void {
    const chunk = this.nodes.get(node);
    if (chunk === undefined) return;
    into.add(chunk);
    this.chunkNodes[chunk]?.delete(node);
    this.nodes.delete(node);
  }

  private unindexSeg(seg: number, into: Set<number>, ends: Set<number>): void {
    const old = this.segs.get(seg);
    if (!old) return;
    for (const c of old.chunks) {
      into.add(c);
      this.chunkSegs[c]?.delete(seg);
    }
    ends.add(old.a);
    ends.add(old.b);
    this.segs.delete(seg);
  }

  /**
   * Chunks the junction at `node` can reach: its own, and each road's
   * stretch it may cut back or open a gore over, which runs on past plain
   * nodes, but no further than `junctionAt` lets it cut. A ramp between two
   * levels it reaches whole: the deck climbs over what the cuts and gores
   * at its ends leave of it (`climbSpan`), so they move all of it.
   * With `changed`, the cuts it had before are not known, and each may have
   * been as long as any cut is.
   */
  private junctionReach(net: RoadNet, node: number, into: Set<number>, changed: boolean): void {
    if (!liveNode(net, node)) return;
    into.add(chunkAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0));
    for (const seg of roadSegmentsAt(net, node)) {
      const run = throughRun(net, seg, node);
      // Half its run, or half its first piece, as before; past plain nodes,
      // a gore or a cut carried there may take every piece but the last and half of that.
      const legs = run.legs;
      const last = legs[legs.length - 1]?.path.length ?? 0;
      const most = legs.length > 1 ? legs.reduce((sum, l) => sum + l.path.length, 0) - last / 2 : last / 2;
      let left = Math.min(JUNCTION_REACH, Math.max(run.share, most));
      for (const { path: f, fromA } of run.legs) {
        if (left <= 0) break;
        this.rampReach(net, f.seg, into);
        const reach = Math.min(left, f.length);
        if (f.curved) {
          if (fromA) pathChunks(f, 0, reach, into);
          else pathChunks(f, f.length - reach, f.length, into);
        } else {
          const away = fromA ? 1 : -1;
          lineChunks(fromA ? f.ax : f.ax + f.dx * f.length, fromA ? f.az : f.az + f.dz * f.length, f.dx * away, f.dz * away, reach, into);
        }
        left -= reach;
      }
      // A cut carried along a road past nodes where only two roads meet, as where it was drawn in short pieces:
      // every piece as far as a cut may reach, and the nodes between them, which it leaves undrawn. Only where
      // the corners here need more than the half of the first piece taken above.
      if (!changed && !leansOn(net, node, seg, segPath(net, seg).length)) continue;
      let at = node;
      let on = seg;
      for (let run = 0; run < ROADS.maxTrim; ) {
        const f = segPath(net, on);
        this.rampReach(net, on, into);
        const reach = Math.min(ROADS.maxTrim - run, f.length);
        if (net.segA[on] === at) pathChunks(f, 0, reach, into);
        else pathChunks(f, f.length - reach, f.length, into);
        run += f.length;
        const far = (net.segA[on] === at ? net.segB[on] : net.segA[on]) ?? NONE;
        if (!carryNode(net, far) && !plainNode(net, far, ROADS.gores.chainBend)) break;
        into.add(chunkAt(net.nodeX[far] ?? 0, net.nodeZ[far] ?? 0));
        const n = roadSegmentsAt(net, far).find((q) => q !== on);
        if (n === undefined || n === seg) break;
        at = far;
        on = n;
      }
    }
  }

  /** Every chunk of segment `seg` if it is a ramp between two levels. */
  private rampReach(net: RoadNet, seg: number, into: Set<number>): void {
    if (net.segLevelA[seg] === net.segLevelB[seg]) return;
    for (const c of this.segs.get(seg)?.chunks ?? []) into.add(c);
  }

  /**
   * The junctions a change at `node` may move: along each road from it, the
   * next junction past any nodes where only two roads meet, whose cut may
   * run on over those and shares the road with the one at its other end
   * (`fairShare`), as far as two cuts together go. Along a road with no sidewalks, such as a highway, the
   * next junction past plain nodes too, however far, whose gores are judged
   * against those at the run's other end.
   */
  private runEnds(net: RoadNet, node: number, into: Set<number>): void {
    if (!liveNode(net, node)) return;
    for (const seg of roadSegmentsAt(net, node)) {
      const walked = sidewalkWidth(roadTypeOf(net, seg)) > 0;
      if (!walked) {
        const run = throughRun(net, seg, node);
        const last = run.legs[run.legs.length - 1] as Leg;
        into.add((last.fromA ? net.segB[last.path.seg] : net.segA[last.path.seg]) ?? NONE);
      }
      // A cut also runs on over nodes where a road bends or changes type, which end a through road's run.
      let at = node;
      let on = seg;
      let pieces = 1;
      let far = 0;
      for (; far < 2 * ROADS.maxTrim; pieces++) {
        far += segPath(net, on).length;
        at = (net.segA[on] === at ? net.segB[on] : net.segA[on]) ?? NONE;
        const next = carryNode(net, at) || plainNode(net, at, ROADS.gores.chainBend) ? roadSegmentsAt(net, at).find((q) => q !== on) : undefined;
        if (next === undefined || next === seg) break;
        on = next;
      }
      // Straight along one street, only a junction that wants more than its half of it, so a street grid's edits redraw
      // no more than they touch.
      if (walked && pieces === 1 && !leansOn(net, at, on, far)) continue;
      into.add(at);
    }
  }

  /**
   * Re-indexes the nodes and segments a delta named, now that `net` holds
   * the new rows, and returns the chunks whose road meshes must rebuild:
   * where each changed segment was and is, and where each junction at a
   * changed node, or at either end of a changed segment, reaches.
   */
  apply(net: RoadNet, nodeIds: Iterable<number>, segIds: Iterable<number>): Set<number> {
    const dirty = new Set<number>();
    const ends = new Set<number>();
    const nodes = [...nodeIds];
    const segs = [...segIds];
    // Many of the roads and nodes a delta names are as they were, next to the ones that changed.
    const changed = new Set<number>();
    for (const seg of segs) {
      const old = this.segs.get(seg);
      const now = liveRoadSegment(net, seg) ? { a: net.segA[seg] ?? NONE, b: net.segB[seg] ?? NONE, kind: segKind(net, seg) } : undefined;
      if (old && now && old.a === now.a && old.b === now.b && old.kind === now.kind) continue;
      for (const s of [old, now]) if (s) changed.add(s.a).add(s.b);
    }
    // Junctions reach the same chunks before the change as after it, for
    // every road that stays, so the old reach is the new one plus the
    // removed roads' own chunks, which unindexing adds.
    for (const seg of segs) this.unindexSeg(seg, dirty, ends);
    for (const node of nodes) this.unindexNode(node, dirty);
    for (const node of nodes) this.indexNode(net, node);
    for (const seg of segs) {
      this.indexSeg(net, seg);
      if (liveRoadSegment(net, seg)) {
        for (const c of this.segs.get(seg)?.chunks ?? []) dirty.add(c);
        ends.add(net.segA[seg] ?? NONE);
        ends.add(net.segB[seg] ?? NONE);
      }
    }
    // A changed node or road can also change a gore at the next junction along a road running on past plain nodes.
    // A gore is judged against the next junctions along the highway in turn, so a change can reach that many on.
    const touched = new Set([...nodes, ...ends]);
    let frontier = [...touched].filter((n) => changed.has(n));
    for (let hop = 0; hop <= GORE_DEPTH && frontier.length > 0; hop++) {
      const next = new Set<number>();
      for (const node of frontier) {
        const ends = new Set<number>();
        this.runEnds(net, node, ends);
        for (const n of ends) {
          next.add(n);
          changed.add(n);
        }
      }
      frontier = [...next].filter((n) => !touched.has(n));
      for (const n of frontier) touched.add(n);
    }
    for (const node of closeAround(net, changed)) {
      touched.add(node);
      changed.add(node);
    }
    for (const node of touched) this.junctionReach(net, node, dirty, changed.has(node));
    // A ring closed or cut open at a node makes or breaks its whole island, which its pieces draw in their chunks.
    for (const node of touched) {
      for (const seg of ringSegsFrom(net, node)) {
        for (const c of this.segs.get(seg)?.chunks ?? []) dirty.add(c);
        const a = net.segA[seg] ?? NONE;
        dirty.add(chunkAt(net.nodeX[a] ?? 0, net.nodeZ[a] ?? 0));
      }
    }
    return dirty;
  }
}

// ---------------------------------------------------------------------------
// Where decoration must not stand

/** Bits in a road mask cell. */
export const MASK_TREES = 1;
export const MASK_GRASS = 2;

/** Cells along each side of a chunk's road mask. */
export const MASK_SIDE = Math.ceil(CHUNK_SIZE / ROADS.maskCell);

/**
 * Which cells of chunk `chunk` are too close to a road for a tree or a tuft
 * of grass, as `MASK_*` bits per cell, row by row along z. Null when no road
 * comes near. `segs` are the road segments that might come near: those with
 * pieces in this chunk or its neighbours. `rings` are the polygons of the
 * junctions that might: a rounded kerb or a taper reaches past the strips.
 */
export function roadMask(net: RoadNet, chunk: number, segs: Iterable<number>, rings: Iterable<readonly number[]> = []): Uint8Array | null {
  const ci = chunk % CHUNKS_PER_SIDE;
  const cj = Math.floor(chunk / CHUNKS_PER_SIDE);
  const x0 = ci * CHUNK_SIZE;
  const z0 = cj * CHUNK_SIZE;
  const cell = ROADS.maskCell;
  // A cell is masked when any point of it could be within the clearance.
  const slack = (cell * Math.SQRT2) / 2;
  let mask: Uint8Array | null = null;
  for (const seg of segs) {
    if (!liveRoadSegment(net, seg)) continue;
    const f = segPath(net, seg);
    const treeReach = f.half + ROADS.decorClearance.trees + slack;
    const grassReach = f.half + ROADS.decorClearance.grass + slack;
    // A curve is checked piece by piece, each a straight line.
    const st = f.curved ? f.stations(0, f.length, ROADS.sampleStep) : [0, f.length];
    for (let k = 0; k + 1 < st.length; k++) {
      const p0 = f.point(st[k] ?? 0);
      const p1 = f.point(st[k + 1] ?? 0);
      const ex0 = p1.x - p0.x;
      const ez0 = p1.z - p0.z;
      const length = Math.hypot(ex0, ez0);
      const dx = f.curved ? (length > 0 ? ex0 / length : 1) : f.dx;
      const dz = f.curved ? (length > 0 ? ez0 / length : 0) : f.dz;
      const piece = f.curved ? length : f.length;
      const bx = p0.x + dx * piece;
      const bz = p0.z + dz * piece;
      const i0 = Math.max(0, Math.floor((Math.min(p0.x, bx) - treeReach - x0) / cell));
      const i1 = Math.min(MASK_SIDE - 1, Math.floor((Math.max(p0.x, bx) + treeReach - x0) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(p0.z, bz) - treeReach - z0) / cell));
      const j1 = Math.min(MASK_SIDE - 1, Math.floor((Math.max(p0.z, bz) + treeReach - z0) / cell));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const px = x0 + (i + 0.5) * cell - p0.x;
          const pz = z0 + (j + 0.5) * cell - p0.z;
          const t = Math.min(piece, Math.max(0, px * dx + pz * dz));
          const ex = px - dx * t;
          const ez = pz - dz * t;
          const d = Math.sqrt(ex * ex + ez * ez);
          if (d > treeReach) continue;
          mask ??= new Uint8Array(MASK_SIDE * MASK_SIDE);
          const m = j * MASK_SIDE + i;
          mask[m] = (mask[m] ?? 0) | MASK_TREES | (d <= grassReach ? MASK_GRASS : 0);
        }
      }
    }
  }
  const treeReach = ROADS.decorClearance.trees + slack;
  const grassReach = ROADS.decorClearance.grass + slack;
  for (const ring of rings) {
    const n = ring.length / 2;
    if (n < 3) continue;
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      minX = Math.min(minX, ring[k * 2] ?? 0);
      maxX = Math.max(maxX, ring[k * 2] ?? 0);
      minZ = Math.min(minZ, ring[k * 2 + 1] ?? 0);
      maxZ = Math.max(maxZ, ring[k * 2 + 1] ?? 0);
    }
    const i0 = Math.max(0, Math.floor((minX - treeReach - x0) / cell));
    const i1 = Math.min(MASK_SIDE - 1, Math.floor((maxX + treeReach - x0) / cell));
    const j0 = Math.max(0, Math.floor((minZ - treeReach - z0) / cell));
    const j1 = Math.min(MASK_SIDE - 1, Math.floor((maxZ + treeReach - z0) / cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = ringDistance(ring, x0 + (i + 0.5) * cell, z0 + (j + 0.5) * cell);
        if (d > treeReach) continue;
        mask ??= new Uint8Array(MASK_SIDE * MASK_SIDE);
        const m = j * MASK_SIDE + i;
        mask[m] = (mask[m] ?? 0) | MASK_TREES | (d <= grassReach ? MASK_GRASS : 0);
      }
    }
  }
  return mask;
}

/** Distance from (x, z) to the polygon `ring`, x and z pairs in order: 0 inside it. */
export function ringDistance(ring: readonly number[], x: number, z: number): number {
  const n = ring.length / 2;
  let inside = false;
  let best = Infinity;
  for (let k = 0, l = n - 1; k < n; l = k++) {
    const ax = ring[l * 2] ?? 0;
    const az = ring[l * 2 + 1] ?? 0;
    const bx = ring[k * 2] ?? 0;
    const bz = ring[k * 2 + 1] ?? 0;
    if (az > z !== bz > z && x < ax + ((z - az) * (bx - ax)) / (bz - az)) inside = !inside;
    const ex = bx - ax;
    const ez = bz - az;
    const len2 = ex * ex + ez * ez;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - ex * t, z - az - ez * t));
  }
  return inside ? 0 : best;
}

/** True when world point (x, z) in chunk `chunk` falls in a masked cell with `bit` set. */
export function masked(mask: Uint8Array | null, chunk: number, x: number, z: number, bit: number): boolean {
  if (!mask) return false;
  const ci = chunk % CHUNKS_PER_SIDE;
  const cj = Math.floor(chunk / CHUNKS_PER_SIDE);
  const i = Math.floor((x - ci * CHUNK_SIZE) / ROADS.maskCell);
  const j = Math.floor((z - cj * CHUNK_SIZE) / ROADS.maskCell);
  if (i < 0 || j < 0 || i >= MASK_SIDE || j >= MASK_SIDE) return false;
  return ((mask[j * MASK_SIDE + i] ?? 0) & bit) !== 0;
}

/** Chunk `chunk` and its up to eight neighbours. */
export function neighbourhood(chunk: number): number[] {
  const ci = chunk % CHUNKS_PER_SIDE;
  const cj = Math.floor(chunk / CHUNKS_PER_SIDE);
  const out: number[] = [];
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const i = ci + di;
      const j = cj + dj;
      if (i >= 0 && j >= 0 && i < CHUNKS_PER_SIDE && j < CHUNKS_PER_SIDE) out.push(j * CHUNKS_PER_SIDE + i);
    }
  }
  return out;
}
