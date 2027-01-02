// A walker's way along the sidewalks (M6-15, PRD "Pedestrians"), found by
// the client on its copy of the roads. The sim says who walks and from
// where to where (`zoneWalks`); this only draws it, so two players need not
// see one person take the same streets.
//
// A walker keeps to one side of a road: the search runs over the ends of
// each road's two sides. Along a side to its other end; round the corner of
// a junction to the next road's near side, which crosses nothing; and over
// a road to its other side, at a junction of three or more roads only. At a
// dead end the corner runs round the road's end. No one walks along a
// highway, a ramp or a tunnel, crosses a highway, or goes over to the
// island of a roundabout.
//
// No three.js here, so this can be tested in Node.

import { LEVEL_BRIDGE, TRAFFIC_BALANCE, bridgeDeckLevel, heightAt, type Terrain } from "@city-council/sim";
import { ROADS, WALKERS } from "../render/config";
import type { CarPath, Crossing } from "../render/car-path";
import { crossingsOf, isBelow, isRaised, liveRoadSegment, nodeBelow, roadHeightAlong, roadSegmentsAt, roadTypeOf, segPath, trimAt, type Junction, type RoadNet, type SegPath } from "../render/road-geometry";
import { roadside } from "../render/road-strips";

/** Metres a second a person walks: the sim's own, which its trip times take. */
export const WALKING_SPEED = TRAFFIC_BALANCE.modes.walkingSpeed.value;

export type Side = -1 | 1;

/**
 * Where a walk starts or ends: beside segment `seg`, `along` metres from its
 * node A, on its right side looking from A to B (1), its left (-1), or
 * whichever is nearer the way (0). `door` is a point off the sidewalk it
 * comes from or goes to, as a lot's front, at height `y` where it is not on the ground.
 */
export interface WalkEnd {
  seg: number;
  side: Side | 0;
  along: number;
  door?: { x: number; y?: number; z: number };
}

/** A stretch walked beside one road, from `from` to `to` metres from its node A. */
export interface WalkAlong {
  kind: "along";
  seg: number;
  side: Side;
  from: number;
  to: number;
}

/** Road `seg` crossed at its node A (`end` 0) or B (1), from `side` to the other. */
export interface WalkAcross {
  kind: "across";
  seg: number;
  end: number;
  side: Side;
}

/** A walk's steps in order. Between two on different roads the walker rounds the corner from one to the next. */
export interface WalkRoute {
  steps: (WalkAlong | WalkAcross)[];
  /** The metres the search made it, by the roads' centre lines. */
  metres: number;
}

/** Whether people walk beside road `seg`: not a highway or a ramp, nor under the ground. */
export function walkable(net: RoadNet, seg: number): boolean {
  if (!liveRoadSegment(net, seg) || isBelow(net, seg)) return false;
  const kind = roadTypeOf(net, seg).kind;
  return kind !== "highway" && kind !== "highwayRamp";
}

/** Whether people cross road `seg` at a junction: any but a highway, a ring, which would lead to its island, and one under the ground. */
function crossable(net: RoadNet, seg: number): boolean {
  if (isBelow(net, seg)) return false;
  const kind = roadTypeOf(net, seg).kind;
  return kind !== "highway" && kind !== "roundabout";
}

/** One end of one side of a road, as a number: node A or B's end (0 or 1), and the side. */
const endId = (seg: number, end: number, side: Side): number => seg * 4 + end * 2 + (side > 0 ? 1 : 0);
const segOf = (id: number): number => id >> 2;
const endOf = (id: number): number => (id >> 1) & 1;
const sideOf = (id: number): Side => ((id & 1) === 1 ? 1 : -1);

/** Finds walks on the roads as they are, keeping what it has read of each node until `clear`. */
export class WalkFinder {
  /** By node: its roads by angle, as `junctionAt` orders them, each as `seg * 2 + end`. */
  private readonly arms = new Map<number, readonly number[]>();

  clear(): void {
    this.arms.clear();
  }

  private armsAt(net: RoadNet, node: number): readonly number[] {
    let arms = this.arms.get(node);
    if (!arms) {
      arms = roadSegmentsAt(net, node)
        .map((seg) => {
          const fromA = net.segA[seg] === node;
          const { dx, dz } = segPath(net, seg).leaving(fromA);
          return { seg, end: fromA ? 0 : 1, angle: Math.atan2(dz, dx) };
        })
        .sort((p, q) => p.angle - q.angle || p.seg - q.seg)
        .map((a) => a.seg * 2 + a.end);
      this.arms.set(node, arms);
    }
    return arms;
  }

  /**
   * The end of a road's side round the corner from `id`. Seen from the node,
   * the side of a road toward the next road by angle is its right looking
   * from A to B where it leaves from node A, and its left from node B.
   */
  private corner(net: RoadNet, id: number): number {
    const seg = segOf(id);
    const end = endOf(id);
    const arms = this.armsAt(net, (end === 0 ? net.segA[seg] : net.segB[seg]) ?? -1);
    const at = arms.indexOf(seg * 2 + end);
    const ahead = (sideOf(id) > 0) === (end === 0);
    const next = arms[(at + (ahead ? 1 : arms.length - 1)) % arms.length] ?? seg * 2 + end;
    const nextEnd = next & 1;
    // Its side toward this road: the other way round from the one this road's is.
    return endId(next >> 1, nextEnd, (ahead ? nextEnd === 1 : nextEnd === 0) ? 1 : -1);
  }

  /** The way from `from` to `to`, or null where the sidewalks do not join them within the search's reach. */
  find(net: RoadNet, from: WalkEnd, to: WalkEnd): WalkRoute | null {
    if (!walkable(net, from.seg) || !walkable(net, to.seg)) return null;
    const sides = (e: WalkEnd): Side[] => (e.side === 0 ? [1, -1] : [e.side]);
    // Along one side of one road.
    if (from.seg === to.seg) {
      const side = sides(from).find((s) => sides(to).includes(s));
      if (side !== undefined) return { steps: [{ kind: "along", seg: from.seg, side, from: from.along, to: to.along }], metres: Math.abs(to.along - from.along) };
    }
    const length = (seg: number): number => net.segLength[seg] ?? 0;
    const goal = segPath(net, to.seg).point(Math.min(length(to.seg), Math.max(0, to.along)));
    const left = (id: number): number => {
      const node = (endOf(id) === 0 ? net.segA[segOf(id)] : net.segB[segOf(id)]) ?? 0;
      return Math.hypot((net.nodeX[node] ?? 0) - goal.x, (net.nodeZ[node] ?? 0) - goal.z);
    };
    const best = new Map<number, number>();
    const before = new Map<number, number>();
    const done = new Set<number>();
    const heap = new Heap();
    const reach = (id: number, cost: number, prev: number): void => {
      if (cost >= (best.get(id) ?? Infinity)) return;
      best.set(id, cost);
      before.set(id, prev);
      heap.push(cost + left(id), id);
    };
    const L = length(from.seg);
    for (const s of sides(from)) {
      reach(endId(from.seg, 0, s), from.along, -1);
      reach(endId(from.seg, 1, s), L - from.along, -1);
    }
    const last = new Map<number, number>();
    for (const s of sides(to)) {
      last.set(endId(to.seg, 0, s), to.along);
      last.set(endId(to.seg, 1, s), length(to.seg) - to.along);
    }
    let found = -1;
    let metres = Infinity;
    for (let looked = 0; looked < WALKERS.searchMost; looked++) {
      const next = heap.pop();
      if (!next || next.key >= metres) break;
      const id = next.id;
      if (done.has(id)) continue;
      done.add(id);
      const cost = best.get(id) ?? Infinity;
      const rest = last.get(id);
      if (rest !== undefined && cost + rest < metres) {
        metres = cost + rest;
        found = id;
      }
      const seg = segOf(id);
      const end = endOf(id);
      const side = sideOf(id);
      if (walkable(net, seg)) reach(endId(seg, 1 - end, side), cost + length(seg), id);
      const node = (end === 0 ? net.segA[seg] : net.segB[seg]) ?? -1;
      if (nodeBelow(net, node)) continue;
      reach(this.corner(net, id), cost + WALKERS.cornerMetres, id);
      if (this.armsAt(net, node).length >= 3 && crossable(net, seg)) reach(endId(seg, end, side > 0 ? -1 : 1), cost + roadTypeOf(net, seg).width + WALKERS.crossingMetres, id);
    }
    if (found < 0) return null;
    const ids: number[] = [];
    for (let id = found; id >= 0; id = before.get(id) ?? -1) ids.push(id);
    ids.reverse();
    const first = ids[0] as number;
    const at = (id: number): number => (endOf(id) === 0 ? 0 : length(segOf(id)));
    const steps: WalkRoute["steps"] = [{ kind: "along", seg: from.seg, side: sideOf(first), from: from.along, to: at(first) }];
    for (let i = 1; i < ids.length; i++) {
      const a = ids[i - 1] as number;
      const b = ids[i] as number;
      if (segOf(a) !== segOf(b)) continue;
      if (endOf(a) !== endOf(b)) steps.push({ kind: "along", seg: segOf(a), side: sideOf(a), from: at(a), to: at(b) });
      // The end of a dead end's other side is round its corner, not over it.
      else if (this.corner(net, a) !== b) steps.push({ kind: "across", seg: segOf(a), end: endOf(a), side: sideOf(a) });
    }
    steps.push({ kind: "along", seg: to.seg, side: sideOf(found), from: at(found), to: to.along });
    return { steps, metres };
  }
}

/** About where along `route`'s roads' centre lines the walker is at share `u` of the way, 0 to 1, for a look at whether it is in view before the walk is laid out. */
export function roughlyAt(net: RoadNet, route: WalkRoute, u: number): { x: number; z: number } {
  const along = route.steps.filter((s) => s.kind === "along");
  let left = u * along.reduce((sum, s) => sum + Math.abs(s.to - s.from), 0);
  for (const s of along) {
    const length = Math.abs(s.to - s.from);
    if (left <= length || s === along[along.length - 1]) return segPath(net, s.seg).point(s.from + (s.to > s.from ? 1 : -1) * Math.min(left, length));
    left -= length;
  }
  return { x: 0, z: 0 };
}

/** A binary heap of ids by key, the lowest first. */
class Heap {
  private readonly keys: number[] = [];
  private readonly ids: number[] = [];

  push(key: number, id: number): void {
    let i = this.keys.length;
    this.keys.push(key);
    this.ids.push(id);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if ((this.keys[up] ?? 0) <= key) break;
      this.keys[i] = this.keys[up] ?? 0;
      this.ids[i] = this.ids[up] ?? 0;
      i = up;
    }
    this.keys[i] = key;
    this.ids[i] = id;
  }

  pop(): { key: number; id: number } | null {
    const top = { key: this.keys[0] ?? 0, id: this.ids[0] ?? 0 };
    const key = this.keys.pop();
    const id = this.ids.pop();
    if (key === undefined || id === undefined) return null;
    const n = this.keys.length;
    if (n === 0) return top;
    let i = 0;
    for (;;) {
      let down = 2 * i + 1;
      if (down >= n) break;
      if (down + 1 < n && (this.keys[down + 1] ?? 0) < (this.keys[down] ?? 0)) down++;
      if ((this.keys[down] ?? 0) >= key) break;
      this.keys[i] = this.keys[down] ?? 0;
      this.ids[i] = this.ids[down] ?? 0;
      i = down;
    }
    this.keys[i] = key;
    this.ids[i] = id;
    return top;
  }
}

/** A stretch of a road's side that something stands on, as a bus shelter: walkers pass between it and the kerb. */
export interface Narrow {
  side: Side;
  from: number;
  to: number;
}

export interface WalkPathOptions {
  junction: (node: number) => Junction | null;
  /** Where across the sidewalk they walk, 0 to 1: from the kerb's trees and lights to the lots. */
  across: number;
  /** Metres a second they are drawn walking at. */
  speed: number;
  /** What stands on `seg`'s sidewalks. */
  narrow?: (seg: number) => readonly Narrow[];
}

/** Metres from the centre line of a road of `f`'s type a walker keeps on `side`, `across` its sidewalk, or past its edge where it has none. */
export function walkOffset(f: SegPath, side: Side, across: number, tight = false): number {
  const { kerb, sidewalk } = roadside(f.type, side);
  const W = WALKERS.across;
  if (sidewalk <= 0) return kerb + W.shoulder;
  return kerb + sidewalk * (tight ? W.pastShelter : W.from + (W.to - W.from) * across);
}

/** One stretch as laid out, cut back from the junctions at its ends. */
interface Leg {
  f: SegPath;
  side: Side;
  from: number;
  to: number;
  height: (s: number) => number;
  /** On the ground, where a point's height is the ground's under it. */
  ground: boolean;
  lift: number;
  narrow: readonly Narrow[];
}

/**
 * The points of `route`, on the sidewalks as they are drawn, as a path a
 * frame looks a time up in (`placeAt`). `crossings` are the roads crossed:
 * each names its node, its road as both `from` and `to`, and the metres
 * along the path where the walker steps off the kerb and back onto one.
 */
export function walkPath(net: RoadNet, terrain: Terrain, route: WalkRoute, from: WalkEnd, to: WalkEnd, options: WalkPathOptions): CarPath {
  const deck = bridgeDeckLevel(terrain.waterLevel);
  const { junction, across } = options;
  const legOf = (seg: number, side: Side, a: number, b: number): Leg => {
    const f = segPath(net, seg);
    const ground = !isRaised(net, seg) && net.segLevelA[seg] !== LEVEL_BRIDGE;
    return { f, side, from: a, to: b, height: roadHeightAlong(net, terrain, f, deck, undefined, junction), ground, lift: roadside(f.type, side).sidewalk > 0 ? ROADS.sidewalks.kerbHeight : 0, narrow: options.narrow?.(seg) ?? [] };
  };
  const cutAt = (f: SegPath, end: number): number => Math.min(f.length / 2, trimAt(junction((end === 0 ? net.segA[f.seg] : net.segB[f.seg]) ?? -1), f.seg));

  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const segs: number[] = [];
  const marks: { node: number; seg: number; entry: number; exit: number }[] = [];
  const push = (x: number, y: number, z: number, seg: number): void => {
    const n = xs.length - 1;
    if (n >= 0 && Math.hypot(x - (xs[n] ?? 0), z - (zs[n] ?? 0)) < 0.05) return;
    xs.push(x);
    ys.push(y);
    zs.push(z);
    segs.push(seg);
  };
  /** The point `o` metres out on leg `l`'s side at `s`, `lift` over the ground or the deck. */
  const at = (l: Leg, s: number, o: number, lift = l.lift): { x: number; y: number; z: number } => {
    const c = l.f.frame(s);
    const x = c.x + c.nx * o * l.side;
    const z = c.z + c.nz * o * l.side;
    return { x, y: (l.ground ? heightAt(terrain, x, z) : l.height(s)) + lift, z };
  };
  const offsetAt = (l: Leg, s: number): number => walkOffset(l.f, l.side, across, l.narrow.some((n) => n.side === l.side && s >= n.from && s <= n.to));

  let prev: Leg | null = null;
  /** Lays leg `l`'s points, after the corner from the last leg's unless it is `joined` to it already. */
  const lay = (l: Leg, joined: boolean): void => {
    const lo = Math.min(l.from, l.to);
    const hi = Math.max(l.from, l.to);
    // Points either side of what stands on the sidewalk, so the walker goes round it.
    const extra = l.narrow.filter((n) => n.side === l.side).flatMap((n) => [n.from - 1.5, n.from, n.to, n.to + 1.5]);
    const stops = [...new Set([...l.f.stations(lo, hi, WALKERS.pathStep), ...extra.filter((s) => s > lo && s < hi)])].sort((p, q) => p - q);
    if (l.to < l.from) stops.reverse();
    if (stops.length === 0) stops.push(l.from);
    const first = at(l, stops[0] ?? l.from, offsetAt(l, stops[0] ?? l.from));
    if (prev && !joined) round(prev, l, first);
    for (const s of stops) {
      const p = at(l, s, offsetAt(l, s));
      push(p.x, p.y, p.z, l.f.seg);
    }
    prev = l;
  };
  /** The corner from the last point, on `a`, to `p`, the first on `b`: a curve toward where the two sides' lines meet. */
  const round = (a: Leg, b: Leg, p: { x: number; y: number; z: number }): void => {
    const n = xs.length - 1;
    if (n < 0) return;
    const [x0, y0, z0] = [xs[n] ?? 0, ys[n] ?? 0, zs[n] ?? 0];
    const chord = Math.hypot(p.x - x0, p.z - z0);
    if (chord < 0.3) return;
    const da = travel(a, a.to);
    const db = travel(b, b.from);
    let cx = (x0 + p.x) / 2;
    let cz = (z0 + p.z) / 2;
    /** Metres before and after the point the two lines meet at that the curve starts and ends. */
    let reach = Infinity;
    let [t, u] = [0, 0];
    if (a.f.seg === b.f.seg) {
      // Round a dead end, past the road's end.
      cx += da.x * chord * 0.6;
      cz += da.z * chord * 0.6;
    } else {
      const det = da.x * db.z - da.z * db.x;
      if (Math.abs(det) > 0.05) {
        t = ((p.x - x0) * db.z - (p.z - z0) * db.x) / det;
        u = -((p.x - x0) * da.z - (p.z - z0) * da.x) / det;
        // Ahead of the one and behind the other, and not far off as where two roads run nearly straight on.
        if (t > 0 && u > 0 && t < 2 * chord && u < 2 * chord) {
          cx = x0 + da.x * t;
          cz = z0 + da.z * t;
          // Round the outside of a bend the sidewalk runs on to a corner of its own; round the inside of one, and a
          // junction's corner, it follows the kerb's arc from cut to cut.
          const fr = a.f.frame(a.to);
          if ((db.x * fr.nx + db.z * fr.nz) * a.side < 0) reach = WALKERS.outerCorner;
        }
      }
    }
    // The curve's own ends: the last point and the first, or `reach` from where the lines meet.
    const [r0, r1] = [Math.min(t, reach), Math.min(u, reach)];
    const curved = t > 0 && reach < Infinity;
    const [ax, az] = curved ? [cx - da.x * r0, cz - da.z * r0] : [x0, z0];
    const [bx, bz] = curved ? [cx + db.x * r1, cz + db.z * r1] : [p.x, p.z];
    const steps = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / WALKERS.cornerStep));
    const ground = a.ground && b.ground;
    const lift = Math.max(a.lift, b.lift);
    for (let k = curved ? 0 : 1; k < (curved ? steps + 1 : steps); k++) {
      const q = k / steps;
      const v = 1 - q;
      const x = v * v * ax + 2 * v * q * cx + q * q * bx;
      const z = v * v * az + 2 * v * q * cz + q * q * bz;
      push(x, ground ? heightAt(terrain, x, z) + lift : y0 + (p.y - y0) * q, z, q < 0.5 ? a.f.seg : b.f.seg);
    }
  };
  /** Where road `seg` is crossed at its end `end`: the middle of its zebra, or just past the junction's cut. */
  const crossingAt = (f: SegPath, end: number): number => {
    const t0 = cutAt(f, 0);
    const t1 = f.length - cutAt(f, 1);
    const zebra = crossingsOf(net, f.seg, f, t0, t1, junction)[end === 0 ? "a" : "b"];
    if (zebra) return (zebra[0] + zebra[1]) / 2;
    const s = Math.min(f.length / 2, cutAt(f, end) + WALKERS.pastCut);
    return end === 0 ? s : f.length - s;
  };
  const cross = (seg: number, end: number, side: Side, s: number): void => {
    const near = legOf(seg, side, s, s);
    const far = legOf(seg, side > 0 ? -1 : 1, s, s);
    const kerbNear = roadside(near.f.type, near.side).kerb;
    const kerbFar = roadside(far.f.type, far.side).kerb;
    const put = (l: Leg, o: number, lift: number): void => {
      const p = at(l, s, o, lift);
      push(p.x, p.y, p.z, seg);
    };
    put(near, kerbNear + 0.1, near.lift);
    const entry = xs.length - 1;
    put(near, kerbNear - 0.1, 0);
    put(near, 0, 0);
    put(far, kerbFar - 0.1, 0);
    put(far, kerbFar + 0.1, far.lift);
    marks.push({ node: (end === 0 ? net.segA[seg] : net.segB[seg]) ?? -1, seg, entry, exit: xs.length - 1 });
    prev = far;
  };

  const door = (d: WalkEnd["door"], l: { seg: number; side: Side }): void => {
    if (!d) return;
    push(d.x, d.y ?? heightAt(terrain, d.x, d.z) + (roadside(roadTypeOf(net, l.seg), l.side).sidewalk > 0 ? ROADS.sidewalks.kerbHeight : 0), d.z, l.seg);
  };

  // Each step as laid out: the stretches cut back from the junctions they turn at, and run on to where a road is crossed.
  const { steps } = route;
  const first = steps[0];
  const last = steps[steps.length - 1];
  if (first) door(from.door, first);
  const cutOf = (f: SegPath, end: number): number => (end === 0 ? cutAt(f, 0) : f.length - cutAt(f, 1));
  const crossedAt = (step: WalkAlong | WalkAcross | undefined, seg: number, end: number): number | null => (step?.kind === "across" && step.seg === seg && step.end === end ? crossingAt(segPath(net, seg), end) : null);
  steps.forEach((step, i) => {
    const f = segPath(net, step.seg);
    const [before, after] = [steps[i - 1], steps[i + 1]];
    if (step.kind === "across") {
      const s = crossingAt(f, step.end);
      // Come round the corner to a road only to cross it: along it from the corner to the crossing, and back to the next corner.
      if (before?.seg !== step.seg) lay(legOf(step.seg, step.side, cutOf(f, step.end), s), false);
      cross(step.seg, step.end, step.side, s);
      if (after?.seg !== step.seg) lay(legOf(step.seg, step.side > 0 ? -1 : 1, s, cutOf(f, step.end)), true);
      return;
    }
    const forward = step.to >= step.from;
    const crossed = i > 0 ? crossedAt(before, step.seg, forward ? 0 : 1) : null;
    let a = i === 0 ? step.from : (crossed ?? cutOf(f, forward ? 0 : 1));
    let b = i === steps.length - 1 ? step.to : (crossedAt(after, step.seg, forward ? 1 : 0) ?? cutOf(f, forward ? 1 : 0));
    // A start or an end inside a junction's cut goes straight between its door and the corner.
    if (forward ? b < a : b > a) {
      if (i === 0 && after?.kind !== "across") b = a;
      else if (i === steps.length - 1 && crossed === null) a = b;
    }
    lay(legOf(step.seg, step.side, a, b), i === 0 || crossed !== null);
  });
  if (last) door(to.door, last);
  return timed(xs, ys, zs, segs, marks, options.speed);

  /** The way walked on leg `l` at `s`. */
  function travel(l: Leg, s: number): { x: number; z: number } {
    const fr = l.f.frame(s);
    return l.to >= l.from ? { x: fr.dx, z: fr.dz } : { x: -fr.dx, z: -fr.dz };
  }
}

function timed(xs: number[], ys: number[], zs: number[], segs: number[], marks: { node: number; seg: number; entry: number; exit: number }[], speed: number): CarPath {
  const n = xs.length;
  const dist = new Float64Array(n);
  for (let i = 1; i < n; i++) dist[i] = (dist[i - 1] ?? 0) + Math.hypot((xs[i] ?? 0) - (xs[i - 1] ?? 0), (zs[i] ?? 0) - (zs[i - 1] ?? 0));
  const length = n > 0 ? (dist[n - 1] ?? 0) : 0;
  const crossings: Crossing[] = marks.map((m) => ({ node: m.node, from: m.seg, to: m.seg, line: dist[m.entry] ?? 0, entry: dist[m.entry] ?? 0, exit: dist[m.exit] ?? 0 }));
  return { x: Float64Array.from(xs), y: Float64Array.from(ys), z: Float64Array.from(zs), dist, time: dist.map((d) => d / speed), seg: Int32Array.from(segs), length, duration: length / speed, crossings, moves: [] };
}
