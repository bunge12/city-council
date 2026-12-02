// A car's path on screen (M5-19): the roads of its trip as one polyline in
// its lane, with the real seconds to each point. Worked out once, when the
// car is spawned, never per frame: a frame only looks a time up in it.
//
// No three.js here, so this can be tested in Node.

import { CARS } from "./config";
import { roadTypeOf, segPath, type RoadNet, type SegPath } from "./road-geometry";

/**
 * One stretch of a car's trip on one road segment: from `from` to `to`
 * metres from the segment's node A, in the order driven, so `from > to`
 * when it is driven from B to A. `speed` is in real metres a second.
 */
export interface PathPiece {
  seg: number;
  from: number;
  to: number;
  speed: number;
}

/** A car's path: its points, in order, with the distance and the real seconds from the start to each. */
export interface CarPath {
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** Metres along the path to each point. */
  dist: Float64Array;
  /** Real seconds from the start to each point. */
  time: Float64Array;
  /** The segment the stretch ending at each point is on; the first point's is the first piece's. */
  seg: Int32Array;
  /** Metres from end to end. */
  length: number;
  /** Real seconds from end to end. */
  duration: number;
}

/**
 * The real speed, metres a second, of a car on a road `metres` long that the
 * traffic takes `seconds` of game time to cross: its congested speed times
 * `scale` (CARS.carTimeScale). A road with no time gives 0, and the car waits.
 */
export function pieceSpeed(metres: number, seconds: number, scale: number = CARS.carTimeScale): number {
  return seconds > 0 && metres > 0 ? (metres / seconds) * scale : 0;
}

/**
 * How far right of a road's centre line, in metres and facing the way it is
 * driven, a car in lane `lane` drives: on a two-way road half the lanes go
 * each way and lane 0 is the one next to the centre line; a one-way road's
 * lanes span it, lane 0 on the left.
 */
export function laneOffset(lanes: number, oneWay: boolean, lane: number, laneWidth: number = CARS.laneWidth): number {
  if (oneWay) {
    const n = Math.max(1, lanes);
    const k = Math.min(n - 1, Math.max(0, lane));
    return -(n * laneWidth) / 2 + (k + 0.5) * laneWidth;
  }
  const each = Math.max(1, Math.floor(lanes / 2));
  const k = Math.min(each - 1, Math.max(0, lane));
  return (k + 0.5) * laneWidth;
}

/** How many lanes a car on segment `seg` may pick from, the way it is driven. */
export function lanesOneWay(net: RoadNet, seg: number): number {
  const type = roadTypeOf(net, seg);
  return type.oneWay ? Math.max(1, type.lanes) : Math.max(1, Math.floor(type.lanes / 2));
}

/**
 * The path through `pieces`, in lane `lane` of each road (as far as it has
 * lanes), on the surface `heightOf` gives for each segment at a distance
 * from its node A. A piece at speed 0 is crossed at once: a road the
 * traffic has no time for is drawn, not waited on.
 */
export function carPath(net: RoadNet, pieces: readonly PathPiece[], heightOf: (path: SegPath) => (s: number) => number, lane: number): CarPath {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const dist: number[] = [];
  const time: number[] = [];
  const segs: number[] = [];
  for (const piece of pieces) {
    const f = segPath(net, piece.seg);
    const type = roadTypeOf(net, piece.seg);
    const forward = piece.to >= piece.from;
    const offset = laneOffset(type.lanes, type.oneWay, lane);
    const height = heightOf(f);
    const lo = Math.max(0, Math.min(f.length, Math.min(piece.from, piece.to)));
    const hi = Math.max(0, Math.min(f.length, Math.max(piece.from, piece.to)));
    // Straight or curved, a point every few metres, so the car follows the ground between its nodes.
    const at = f.stations(lo, hi, CARS.pathStep);
    if (!forward) at.reverse();
    for (const s of at) {
      const fr = f.frame(s);
      // The frame's normal (-dz, dx) is to the right of A to B with y up (as the junction signals
      // take it in road-geometry.ts); a car keeps to the right of the way it drives.
      const side = forward ? offset : -offset;
      const x = fr.x + fr.nx * side;
      const z = fr.z + fr.nz * side;
      const y = height(s) + CARS.lift;
      const last = xs.length - 1;
      if (last >= 0) {
        const d = Math.hypot(x - (xs[last] ?? 0), z - (zs[last] ?? 0));
        if (d < 1e-6) continue;
        dist.push((dist[last] ?? 0) + d);
        time.push((time[last] ?? 0) + (piece.speed > 0 ? d / piece.speed : 0));
      } else {
        dist.push(0);
        time.push(0);
      }
      xs.push(x);
      ys.push(y);
      zs.push(z);
      segs.push(piece.seg);
    }
  }
  return {
    x: Float64Array.from(xs),
    y: Float64Array.from(ys),
    z: Float64Array.from(zs),
    dist: Float64Array.from(dist),
    time: Float64Array.from(time),
    seg: Int32Array.from(segs),
    length: dist[dist.length - 1] ?? 0,
    duration: time[time.length - 1] ?? 0,
  };
}

/** Where a car is: its point, the way it faces as an angle from +x toward +z, and the segment it is on. */
export interface CarPlace {
  x: number;
  y: number;
  z: number;
  heading: number;
  seg: number;
}

/** The index of the last point at or before `seconds` along `path`, by its times. */
function pointBefore(path: CarPath, seconds: number): number {
  const time = path.time;
  let lo = 0;
  let hi = time.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((time[mid] ?? 0) <= seconds) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Where a car `seconds` into `path` is, written into `out`. Before the start
 * it is at the first point and past the end at the last. Returns `out`.
 */
export function placeAt(path: CarPath, seconds: number, out: CarPlace): CarPlace {
  const n = path.x.length;
  if (n === 0) return out;
  const t = Math.max(0, Math.min(path.duration, seconds));
  const i = n === 1 ? 0 : Math.min(n - 2, pointBefore(path, t));
  const j = Math.min(n - 1, i + 1);
  const t0 = path.time[i] ?? 0;
  const t1 = path.time[j] ?? t0;
  const u = t1 > t0 ? (t - t0) / (t1 - t0) : t >= t1 ? 1 : 0;
  const x0 = path.x[i] ?? 0;
  const z0 = path.z[i] ?? 0;
  const x1 = path.x[j] ?? x0;
  const z1 = path.z[j] ?? z0;
  out.x = x0 + (x1 - x0) * u;
  out.y = (path.y[i] ?? 0) + ((path.y[j] ?? 0) - (path.y[i] ?? 0)) * u;
  out.z = z0 + (z1 - z0) * u;
  if (j !== i) out.heading = Math.atan2(z1 - z0, x1 - x0);
  out.seg = path.seg[j] ?? -1;
  return out;
}

/** Metres along `path` a car is `seconds` into it. */
export function distanceAt(path: CarPath, seconds: number): number {
  const n = path.x.length;
  if (n < 2) return 0;
  const t = Math.max(0, Math.min(path.duration, seconds));
  const i = Math.min(n - 2, pointBefore(path, t));
  const t0 = path.time[i] ?? 0;
  const t1 = path.time[i + 1] ?? t0;
  const d0 = path.dist[i] ?? 0;
  const d1 = path.dist[i + 1] ?? d0;
  return t1 > t0 ? d0 + ((d1 - d0) * (t - t0)) / (t1 - t0) : t >= t1 ? d1 : d0;
}

/** Real seconds into `path` at which a car is `metres` along it. */
export function secondsAt(path: CarPath, metres: number): number {
  const dist = path.dist;
  const n = dist.length;
  if (n < 2) return 0;
  const m = Math.max(0, Math.min(path.length, metres));
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((dist[mid] ?? 0) <= m) lo = mid;
    else hi = mid;
  }
  const d0 = dist[lo] ?? 0;
  const d1 = dist[lo + 1] ?? d0;
  const t0 = path.time[lo] ?? 0;
  const t1 = path.time[lo + 1] ?? t0;
  return d1 > d0 ? t0 + ((t1 - t0) * (m - d0)) / (d1 - d0) : t0;
}
