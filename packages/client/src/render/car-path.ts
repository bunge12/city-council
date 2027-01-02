// A car's path on screen (M5-19): the roads of its trip as one polyline in
// its lane, with the real seconds to each point. Worked out once, when the
// car is spawned, never per frame: a frame only looks a time up in it.
//
// No three.js here, so this can be tested in Node.

import { ROAD_WIDTH_CLASSES, type RoadType } from "@city-council/sim";
import { CARS, LONGEST_CAR_HALF } from "./config";
import { allForward, drivingOffsets } from "./road-strips";
import { crossingsOf, roadTypeOf, segPath, taperOf, trimAt, type Junction, type RoadNet, type SegPath, type Taper } from "./road-geometry";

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

/**
 * Where a car's path crosses a junction of three or more roads: the node,
 * the road it comes in on and the one it leaves on, and the metres along the
 * path where it enters the junction (its road's cut) and where it leaves it.
 * `line` is where it stops if it has to wait: short of the zebra on the road
 * it comes in on, or at the cut where there is none (#1119).
 */
export interface Crossing {
  node: number;
  from: number;
  to: number;
  line: number;
  entry: number;
  exit: number;
}

/** Where a car moves over to the lane of its exit: metres along its path, and the side it moves to, 1 for its right. */
export interface LaneMove {
  from: number;
  to: number;
  side: 1 | -1;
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
  /** The junctions it crosses, in the order driven. */
  crossings: Crossing[];
  /** Where it moves over to leave a highway (#1122), in the order driven. */
  moves: LaneMove[];
}

/**
 * The real speed, metres a second, of a car on a road `metres` long that the
 * traffic takes `seconds` of game time to cross: its congested speed times
 * `scale` (CARS.carTimeScale). A road with no time gives 0, which `carPath`
 * takes as no limit of its own.
 */
export function pieceSpeed(metres: number, seconds: number, scale: number = CARS.carTimeScale): number {
  return seconds > 0 && metres > 0 ? (metres / seconds) * scale : 0;
}

/**
 * How far right of a road's centre line, in metres and facing the way it is
 * driven, a car in lane `lane` drives: the middle of that lane in the road's
 * row of slots (M5.6-03). On a two-way road lane 0 is the one nearest the
 * centre line; a one-way road's lanes span it, lane 0 on the left. A lane
 * past the last is the last.
 */
export function laneOffset(type: RoadType, forward: boolean, lane: number): number {
  const offsets = drivingOffsets(type, forward);
  return offsets[Math.min(offsets.length - 1, Math.max(0, lane))] ?? 0;
}

/** How many lanes a car on segment `seg` may pick from, the way it is driven. */
export function lanesOneWay(net: RoadNet, seg: number): number {
  // Counted from the row of slots (M5.6-03): a one-way's lanes all run forward.
  return Math.max(1, drivingOffsets(roadTypeOf(net, seg), true).length);
}

/** A point of a way off the road, metres. */
export interface OffRoadPoint {
  x: number;
  y: number;
  z: number;
}

/** A way off the road at one end of a path: out of a bus station's bay or into one (M6-24). */
export interface OffRoad {
  /** Metres from node A of the path's first or last segment where the way meets the lane. */
  at: number;
  /** Its corners past the lane, in the order away from the road. The last is where the path starts or ends. */
  way: readonly OffRoadPoint[];
  /** Real metres a second it is driven at, at most. */
  speed: number;
  /** Metres from a corner its curve starts and ends, at most. */
  round: number;
}

/** How a car's path is laid out, past its pieces and lane. */
export interface CarPathOptions {
  /** The junction at a node, or null. A path is cut back from a node it turns at by the junction's trim. */
  junction?: (node: number) => Junction | null;
  /** Real metres a second squared a car speeds up at. Infinity takes each piece at its own speed throughout, from start to end. */
  accel?: number;
  /** Real metres a second squared a car brakes at. */
  brake?: number;
  /** How far right of a road's centre line it keeps, facing the way it drives, in place of the lane `lane` picks: a bus's (M6-14). */
  offsetOf?: (type: RoadType, forward: boolean) => number;
  /** The way the path comes onto its first road by, and the one it leaves its last road by. */
  leave?: OffRoad | null;
  enter?: OffRoad | null;
}

/** One piece of a path as laid out: the stretch of its segment driven, its lane and its speed. */
interface Leg {
  f: SegPath;
  seg: number;
  forward: boolean;
  /** Metres from node A where the car starts and ends this piece, cut back at the junctions it turns at. */
  start: number;
  end: number;
  /** Metres right of the centre line, the way it drives, of its own lane on this road. */
  own: number;
  /** Its way over to the lane it leaves the highway from, if it takes an exit ahead. */
  exit: ExitLane | null;
  /** Real metres a second, Infinity where the traffic gives the road no time. */
  speed: number;
  height: (s: number) => number;
}

/** How a car on a highway gets into the lane its exit leaves from (#1122), on one leg of its way there. */
interface ExitLane {
  /** Metres right of the centre line of that lane on this leg. */
  offset: number;
  /** Metres from the leg's far node to where the car leaves the highway. */
  beyond: number;
  /** Metres before that point at which it starts to move over, and by which it is in the lane. */
  starts: number;
  settled: number;
}

/** Metres right of the centre line, the way it drives, a car on leg `l` is at `s`. */
function offsetAt(l: Leg, s: number): number {
  return l.exit ? l.own + (l.exit.offset - l.own) * ease(movedOver(l, l.exit, s)) : l.own;
}

/** How far through its way over to its exit's lane a car on leg `l` is at `s`: 0 or less before it starts, 1 or more once there. */
function movedOver(l: Leg, e: ExitLane, s: number): number {
  return (e.starts - e.beyond - (l.forward ? l.f.length - s : s)) / (e.starts - e.settled);
}

/** Whether `s` is at node A (`atA`) or node B of a road `length` long. */
function atNode(s: number, length: number, atA: boolean): boolean {
  return atA ? s <= 1e-6 : s >= length - 1e-6;
}

/** The unit direction a car drives on leg `l` at `s`. */
function legDirection(l: Leg, s: number): { x: number; z: number } {
  const fr = l.f.frame(s);
  return l.forward ? { x: fr.dx, z: fr.dz } : { x: -fr.dx, z: -fr.dz };
}

/** Smooth from 0 to 1 over [0, 1]: a lane change that starts and ends along the road. */
function ease(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return t * t * (3 - 2 * t);
}

/** Whether a road of `type` is a highway or a ramp, which a car leaves by an exit. A roundabout's ring is neither. */
function isHighway(type: RoadType): boolean {
  return type.kind === "highway" || type.kind === "highwayRamp";
}

/**
 * Whether a highway runs on along `on` rather than `off`, as far as their types say: 1 if it does, -1 if it runs on
 * along `off`, 0 where they do not say. A highway is the way on past a ramp, and the one with more lanes past another.
 */
function runsOn(on: RoadType, off: RoadType): number {
  if (!isHighway(on) || !isHighway(off)) return 0;
  if (on.kind !== off.kind) return on.kind === "highway" ? 1 : -1;
  return Math.sign(drivingOffsets(on, true).length - drivingOffsets(off, true).length);
}

/**
 * Which side a car going from leg `a` to leg `b` leaves the highway on: 1 for the right, -1 for the left, or 0 where it
 * takes no exit. It is an exit where `a` is a highway or a ramp that runs on along another road: by their types
 * (`runsOn`), since a highway may bend where a ramp leaves straight on, and where those do not say, the straighter.
 */
function exitSide(net: RoadNet, a: Leg, b: Leg, junction: Junction | null): number {
  if (!isHighway(a.f.type) || !junction || junction.segs.length < 3) return 0;
  const node = (a.forward ? net.segB[a.seg] : net.segA[a.seg]) ?? -1;
  if (((b.forward ? net.segA[b.seg] : net.segB[b.seg]) ?? -1) !== node) return 0;
  const came = legDirection(a, a.forward ? a.f.length : 0);
  const out = legDirection(b, b.forward ? 0 : b.f.length);
  const off = came.x * out.x + came.z * out.z;
  let straightest: number = CARS.exitLane.onwardCos;
  let side = 0;
  for (const seg of junction.segs) {
    if (seg === a.seg || seg === b.seg) continue;
    const f = segPath(net, seg);
    const atA = net.segA[seg] === node;
    // A one-way road that comes in here is no way on.
    if (!atA && allForward(f.type)) continue;
    const fr = f.frame(atA ? 0 : f.length);
    const on = atA ? { x: fr.dx, z: fr.dz } : { x: -fr.dx, z: -fr.dz };
    const cos = came.x * on.x + came.z * on.z;
    const more = runsOn(f.type, b.f.type);
    if (cos <= straightest || more < 0 || (more === 0 && cos <= off)) continue;
    straightest = cos;
    // With y up, (-z, x) is to the right of (x, z).
    side = on.x * out.z - on.z * out.x >= 0 ? 1 : -1;
  }
  return side;
}

/**
 * Plans the lanes of a car's legs before each exit it takes (#1122): it leaves a highway only from the lane beside the
 * exit, the rightmost for an exit on the right, and moves over to it before it gets there, a lane at a time's worth of
 * road. Where it came onto the highway too near the exit for that, it drives in that lane from the start.
 */
function planExits(net: RoadNet, legs: readonly Leg[], share: number, junction: (node: number) => Junction | null): void {
  const { settled: near, spread, changeMetres } = CARS.exitLane;
  for (let e = 0; e < legs.length - 1; e++) {
    const last = legs[e] as Leg;
    if (!isHighway(last.f.type)) continue;
    const j = junction((last.forward ? net.segB[last.seg] : net.segA[last.seg]) ?? -1);
    const side = exitSide(net, last, legs[e + 1] as Leg, j);
    if (side === 0) continue;
    const lanes = lanesOneWay(net, last.seg);
    const lane = Math.floor(share * lanes);
    // Where in its lane's share the car falls spreads out the places the cars move over.
    const settled = near + spread * (share * lanes - lane);
    const starts = settled + changeMetres * Math.max(1, side > 0 ? lanes - 1 - lane : lane);
    // Back from where the exit's junction begins, over the highway it comes along, to where it came onto it.
    let beyond = -trimAt(j, last.seg);
    let first = e + 1;
    for (let i = e; i >= 0; i--) {
      const l = legs[i] as Leg;
      if (!isHighway(l.f.type) || l.exit || beyond >= starts) break;
      const on = lanesOneWay(net, l.seg);
      l.exit = { offset: laneOffset(l.f.type, l.forward, side > 0 ? on - 1 : 0), beyond, starts, settled };
      first = i;
      beyond += Math.abs((l.forward ? l.f.length : 0) - l.start);
      const before = legs[i - 1];
      if (!before) break;
      // A turn at a junction is where it came on, from a ramp or another highway; a bend between two pieces is not.
      const d0 = legDirection(before, before.end);
      const d1 = legDirection(l, l.start);
      const turned = d0.x * d1.x + d0.z * d1.z <= CARS.straightCos;
      if (turned && (junction((l.forward ? net.segA[l.seg] : net.segB[l.seg]) ?? -1)?.segs.length ?? 0) >= 3) break;
    }
    if (beyond >= starts) continue;
    for (const l of legs.slice(first, e + 1)) l.own = l.exit?.offset ?? l.own;
  }
}

/**
 * The path through `pieces`, on the surface `heightOf` gives for each
 * segment at a distance from its node A. `lane` is a share in [0, 1) of each
 * road's lanes the way it is driven: the car keeps to lane
 * floor(lane × lanes) of every road, and changes lane gently on a straight
 * run where the count changes. Before an exit from a highway it moves over
 * to the lane beside it (`planExits`). Where the car turns at a node the path stops
 * where its road meets the junction and joins the next road's lane on a
 * curve, taken no faster than `CARS.turnGrip` allows. Speed changes at
 * `accel` and `brake` at most, from rest at the start and to rest at the
 * end. A piece at speed 0 has no limit of its own: a road the traffic has
 * no time for is not waited on.
 */
export function carPath(net: RoadNet, pieces: readonly PathPiece[], heightOf: (path: SegPath) => (s: number) => number, lane: number, options: CarPathOptions = {}): CarPath {
  const accel = options.accel ?? CARS.accel;
  const brake = options.brake ?? CARS.brake;
  const share = Math.min(1 - 1e-9, Math.max(0, lane));
  // A piece of next to no length is where one leg of a trip meets the next at a node, on whichever road the
  // pathfinder named there (#547). Laid out, it would turn into that road's lane and back: it is left out.
  const driven = pieces.filter((p) => Math.abs(p.to - p.from) >= CARS.leastPiece);
  const legs: Leg[] = (driven.length > 0 ? driven : pieces.slice(0, 1)).map((piece) => {
    const f = segPath(net, piece.seg);
    const type = roadTypeOf(net, piece.seg);
    const forward = piece.to >= piece.from;
    const lanes = lanesOneWay(net, piece.seg);
    return {
      f,
      seg: piece.seg,
      forward,
      start: Math.max(0, Math.min(f.length, piece.from)),
      end: Math.max(0, Math.min(f.length, piece.to)),
      own: options.offsetOf ? options.offsetOf(type, forward) : laneOffset(type, forward, Math.floor(share * lanes)),
      speed: piece.speed > 0 ? piece.speed : Infinity,
      height: heightOf(f),
      exit: null,
    };
  });
  // A vehicle with a place of its own across the road, a bus, keeps it: that is the lane by the kerb already.
  if (options.junction && !options.offsetOf) planExits(net, legs, share, options.junction);

  /**
   * The taper a car crosses from leg `a` to leg `b`, or null where there is none whose lines carry its lane on: its
   * lanes on the two are at most a lane apart. `toNode` is whether it drives the tapered road toward the node, and
   * `round` how far each side of the node it rounds the bend there, 0 where the roads run straight on.
   */
  const taperAcross = (a: Leg, b: Leg): { taper: Taper; toNode: boolean; round: number } | null => {
    const node = (a.forward ? net.segB[a.seg] : net.segA[a.seg]) ?? -1;
    if (Math.abs(offsetAt(a, a.end) - offsetAt(b, b.start)) >= ROAD_WIDTH_CLASSES.slotWidth) return null;
    if (!atNode(a.end, a.f.length, !a.forward) || !atNode(b.start, b.f.length, b.forward)) return null;
    const j = options.junction?.(node);
    const taper = j ? taperOf(net, j) : null;
    if (!taper || taper.length <= 0) return null;
    const d0 = legDirection(a, a.end);
    const d1 = legDirection(b, b.start);
    const bent = d0.x * d1.x + d0.z * d1.z <= CARS.straightCos;
    return { taper, toNode: taper.path.seg === a.seg, round: bent ? Math.min(CARS.taperRound, taper.length / 3) : 0 };
  };
  const tapers = legs.map((l, i) => (i > 0 ? taperAcross(legs[i - 1] as Leg, l) : null));

  // Cut each piece back from a node it turns at, by the junction's trim, so the turn is made in the junction.
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i] as Leg;
    const length = l.f.length;
    const endNode = l.forward ? net.segB[l.seg] : net.segA[l.seg];
    const startNode = l.forward ? net.segA[l.seg] : net.segB[l.seg];
    let cutEnd = i < legs.length - 1 && atNode(l.end, length, !l.forward) && options.junction ? trimAt(options.junction(endNode ?? -1), l.seg) : 0;
    let cutStart = i > 0 && atNode(l.start, length, l.forward) && options.junction ? trimAt(options.junction(startNode ?? -1), l.seg) : 0;
    // A short piece keeps at least a fifth of itself.
    const room = Math.abs(l.end - l.start) * 0.8;
    // The road a taper widens into is not cut, but a bend there is rounded on it too.
    const before = tapers[i];
    const after = tapers[i + 1];
    if (before?.toNode) cutStart = before.round;
    if (after && !after.toNode) cutEnd = after.round;
    // Too short for its cuts, it is not cut back to the taper's end, so it takes the plain curve.
    if (cutStart + cutEnd > room) {
      if (before) tapers[i] = null;
      if (after) tapers[i + 1] = null;
    }
    const scale = cutStart + cutEnd > room && cutStart + cutEnd > 0 ? room / (cutStart + cutEnd) : 1;
    const dir = l.forward ? 1 : -1;
    l.start += dir * cutStart * scale;
    l.end -= dir * cutEnd * scale;
  }

  // Where a junction's cut runs on past a short piece onto the next (`Junction.carried`), the junction's own surface
  // lies over that piece: it is left out, and the turn runs from one cut to the other. Never the first piece or the last.
  const taken = new Set<number>();
  if (options.junction) {
    for (const [i, l] of legs.entries()) {
      for (const [node, step] of [
        [l.forward ? net.segB[l.seg] : net.segA[l.seg], -1],
        [l.forward ? net.segA[l.seg] : net.segB[l.seg], 1],
      ] as const) {
        // Toward the junction the pieces taken lie before this one, away from it after.
        if (step < 0 ? i === legs.length - 1 : i === 0) continue;
        const j = options.junction(node ?? -1);
        const c = j?.carried?.[j.segs.indexOf(l.seg)];
        if (!c) continue;
        for (let k = i; k > 0 && k < legs.length - 1 && (k === i || c.over?.includes(legs[k]?.seg ?? -1)); k += step) taken.add(k);
      }
    }
  }

  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const segs: number[] = [];
  const limit: number[] = [];
  const push = (x: number, y: number, z: number, seg: number, speed: number): void => {
    const last = xs.length - 1;
    if (last >= 0 && Math.hypot(x - (xs[last] ?? 0), z - (zs[last] ?? 0)) < 1e-6) return;
    xs.push(x);
    ys.push(y);
    zs.push(z);
    segs.push(seg);
    limit.push(speed);
  };

  // Where the path crosses a junction, as indices of its points until the distances are known.
  const marks: { node: number; from: number; to: number; back: number; entry: number; exit: number }[] = [];
  const moves: { from: number; to: number; side: 1 | -1 }[] = [];
  let prev: Leg | null = null;
  // Of the pieces left out since `prev`: the junction they lie in, and the roads there the car comes in and leaves on.
  let through = null as { node: number; from: number; to: number } | null;
  for (const [i, l] of legs.entries()) {
    if (taken.has(i)) {
      const [a, b] = l.forward ? [net.segA[l.seg], net.segB[l.seg]] : [net.segB[l.seg], net.segA[l.seg]];
      const incoming = (options.junction?.(b ?? -1)?.segs.length ?? 0) >= 3;
      if (incoming) through = { node: b ?? -1, from: l.seg, to: -1 };
      else if (!through || through.to < 0) {
        const leaves = (options.junction?.(a ?? -1)?.segs.length ?? 0) >= 3;
        if (leaves) through = { node: a ?? -1, from: through?.from ?? prev?.seg ?? -1, to: l.seg };
      }
      continue;
    }
    const across = tapers[i] ?? null;
    // On a straight run the car eases from its last road's lane to this one's; at a turn the curve joins them.
    let from = offsetAt(l, l.start);
    if (prev) {
      const d0 = legDirection(prev, prev.end);
      const d1 = legDirection(l, l.start);
      if (d0.x * d1.x + d0.z * d1.z > CARS.straightCos && !across && !crossesOver(prev, l)) from = offsetAt(prev, prev.end);
    }
    const lo = Math.min(l.start, l.end);
    const hi = Math.max(l.start, l.end);
    const at = l.f.stations(lo, hi, CARS.pathStep);
    if (!l.forward) at.reverse();
    const span = Math.min(CARS.laneChangeMetres, (hi - lo) / 2);
    let joined = prev === null;
    for (const s of at) {
      const fr = l.f.frame(s);
      const u = span > 0 ? Math.abs(s - l.start) / span : 1;
      const to = offsetAt(l, s);
      const offset = from + (to - from) * ease(u);
      // The frame's normal (-dz, dx) is to the right of A to B with y up (as the junction signals
      // take it in road-geometry.ts); a car keeps to the right of the way it drives.
      const side = l.forward ? offset : -offset;
      const x = fr.x + fr.nx * side;
      const z = fr.z + fr.nz * side;
      const y = l.height(s) + CARS.lift;
      if (prev && !joined) {
        joined = true;
        const node = through?.node ?? (prev.forward ? net.segB[prev.seg] : net.segA[prev.seg]) ?? -1;
        const j = options.junction?.(node) ?? null;
        const entry = xs.length - 1;
        if (across) crossTaper(across, prev, l, x, y, z);
        else turn(prev, l, x, y, z);
        push(x, y, z, l.seg, l.speed);
        if (j && j.segs.length >= 3 && entry >= 0) marks.push({ node, from: through?.from ?? prev.seg, to: through && through.to >= 0 ? through.to : l.seg, back: zebraBack(prev), entry, exit: xs.length - 1 });
        continue;
      }
      push(x, y, z, l.seg, l.speed);
      const over = l.exit && Math.abs(l.exit.offset - l.own) > 0.1 ? movedOver(l, l.exit, s) : 1;
      if (l.exit && over > 0 && over < 1) {
        const side = l.exit.offset > l.own ? 1 : -1;
        const last = moves.at(-1);
        // One move runs on over the pieces of the highway.
        if (last && last.side === side && xs.length - 1 - last.to <= 2) last.to = xs.length - 1;
        else moves.push({ from: Math.max(0, xs.length - 2), to: xs.length - 1, side });
      }
    }
    prev = l;
    through = null;
  }

  /** Where a car waits for a junction it enters at `entry` with a zebra `back` metres before that: at the cut if it sets out too near to stand short of the zebra. */
  function lineOf(entry: number, back: number): number {
    return entry - back > LONGEST_CAR_HALF + CARS.stopShort ? entry - back : entry;
  }

  /** Metres before the end of leg `l` that the zebra at the junction it ends at starts, 0 where there is none. */
  function zebraBack(l: Leg): number {
    const junction = options.junction;
    if (!junction) return 0;
    const cut = (node: number | undefined) => Math.min(l.f.length / 2, trimAt(junction(node ?? -1), l.seg));
    const zebra = crossingsOf(net, l.seg, l.f, cut(net.segA[l.seg]), l.f.length - cut(net.segB[l.seg]), junction)[l.forward ? "b" : "a"];
    if (!zebra) return 0;
    return Math.max(0, l.forward ? l.end - zebra[0] : zebra[1] - l.end);
  }

  /**
   * Whether a car running straight on from leg `a` to `b` moves across inside the junction between them, not past it:
   * where its line on `a` lies outside every lane of `b`, as a ramp's does on a highway's median, and there is room.
   */
  function crossesOver(a: Leg, b: Leg): boolean {
    const lanes = drivingOffsets(b.f.type, b.forward);
    // On a lane's very edge, as from a two-lane ramp in line with a highway, half the car is on the median.
    if (lanes.some((o) => Math.abs(o - offsetAt(a, a.end)) < ROAD_WIDTH_CLASSES.slotWidth / 2 - 1e-6)) return false;
    const p = a.f.frame(a.end);
    const q = b.f.frame(b.start);
    return Math.hypot(q.x - p.x, q.z - p.z) >= CARS.laneChangeMetres / 2;
  }

  /**
   * The car's way over a taper from `a` to (x, y, z), the first point on `b`: along the taper's own lines, moving
   * across as they do, and round the node on a curve where the roads bend there.
   */
  function crossTaper({ taper, toNode, round }: { taper: Taper; toNode: boolean; round: number }, a: Leg, b: Leg, x: number, y: number, z: number): void {
    const l = toNode ? a : b;
    const narrow = toNode ? offsetAt(a, a.end) : offsetAt(b, b.start);
    const wideOffset = toNode ? offsetAt(b, b.start) : offsetAt(a, a.end);
    const along = (s: number) => (taper.fromA ? s : taper.path.length - s);
    /** Its place `s` metres from the node: right of the centre line the way it drives, which is the taper's left driving away from the node. */
    const place = (s: number) => {
      const offset = narrow + (wideOffset - narrow) * taper.widened(s);
      const p = taper.point(s, toNode ? -offset : offset);
      return { x: p.x, y: l.height(along(s)) + CARS.lift, z: p.z };
    };
    const steps = Math.max(1, Math.ceil((taper.length - round) / CARS.pathStep));
    const at = Array.from({ length: steps + 1 }, (_, k) => round + ((taper.length - round) * k) / steps);
    if (toNode) {
      for (const s of at.reverse()) {
        const p = place(s);
        push(p.x, p.y, p.z, a.seg, a.speed);
      }
      if (round > 0) turn({ ...a, end: along(round) }, b, x, y, z);
      return;
    }
    const first = place(round);
    if (round > 0) turn(a, { ...b, start: along(round) }, first.x, first.y, first.z);
    for (const s of at) {
      const p = place(s);
      push(p.x, p.y, p.z, b.seg, b.speed);
    }
  }

  /** The curve from the last point laid out, on `a`, to (x, y, z), the first on `b`. */
  function turn(a: Leg, b: Leg, x: number, y: number, z: number): void {
    const last = xs.length - 1;
    if (last < 0) return;
    const x0 = xs[last] ?? 0;
    const y0 = ys[last] ?? 0;
    const z0 = zs[last] ?? 0;
    const chord = Math.hypot(x - x0, z - z0);
    if (chord < 0.3) return;
    const d0 = legDirection(a, a.end);
    const d1 = legDirection(b, b.start);
    const cos = Math.max(-1, Math.min(1, d0.x * d1.x + d0.z * d1.z));
    const angle = Math.acos(cos);
    // The radius of the arc through both ends that leaves along one direction and arrives along the other.
    const sinHalf = Math.sin(angle / 2);
    const radius = sinHalf > 1e-3 ? chord / (2 * sinHalf) : Infinity;
    const speed = Math.min(a.speed, b.speed, Math.sqrt(CARS.turnGrip * radius) * CARS.carTimeScale);
    // A cubic between the two ends, its handles along the way the car leaves and the way it arrives.
    const k = chord * CARS.turnHandle;
    const c1x = x0 + d0.x * k;
    const c1z = z0 + d0.z * k;
    const c2x = x - d1.x * k;
    const c2z = z - d1.z * k;
    const steps = Math.max(2, Math.ceil(chord / CARS.turnStep));
    for (let j = 1; j < steps; j++) {
      const t = j / steps;
      const u = 1 - t;
      const px = u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x;
      const pz = u * u * u * z0 + 3 * u * u * t * c1z + 3 * u * t * t * c2z + t * t * t * z;
      push(px, y0 + (y - y0) * t, pz, t < 0.5 ? a.seg : b.seg, speed);
    }
    // The end of the road before the turn is reached at the turn's speed.
    limit[last] = Math.min(limit[last] ?? Infinity, speed);
  }

  /** The points of way `w` off leg `l` at (`x`, `y`, `z`), the path's first or last point on its road, going away from it: `dir` 1 for the way driven on from there, -1 for the one driven before it. */
  function offRoad(w: OffRoad, l: Leg, x: number, y: number, z: number, dir: 1 | -1): { x: number; y: number; z: number; speed: number }[] {
    const fr = l.f.frame(w.at);
    const side = (l.forward ? 1 : -1) * offsetAt(l, w.at);
    const lane = { x: fr.x + fr.nx * side, y: l.height(w.at) + CARS.lift, z: fr.z + fr.nz * side };
    const on = legDirection(l, w.at);
    const corners: OffRoadPoint[] = [{ x, y, z }];
    // A road too short to reach the corner in its lane: the way starts from where the path stands.
    if (((lane.x - x) * on.x + (lane.z - z) * on.z) * dir > 0.5) corners.push(lane);
    corners.push(...w.way);
    /** Whether the way turns at corner `i`: not at its ends, nor at a point it only passes, whose stretch the next turn has whole. */
    const turns = (i: number): boolean => {
      const [p, q, r] = [corners[i - 1], corners[i], corners[i + 1]];
      if (!p || !q || !r) return false;
      const [a, b] = [Math.hypot(q.x - p.x, q.z - p.z), Math.hypot(r.x - q.x, r.z - q.z)];
      return (q.x - p.x) * (r.x - q.x) + (q.z - p.z) * (r.z - q.z) <= CARS.straightCos * a * b;
    };
    const out: { x: number; y: number; z: number; speed: number }[] = [];
    for (let i = 1; i < corners.length; i++) {
      const [p, q, r] = [corners[i - 1] as OffRoadPoint, corners[i] as OffRoadPoint, corners[i + 1]];
      if (!r) {
        out.push({ ...q, speed: w.speed });
        break;
      }
      const [a, b] = [Math.hypot(q.x - p.x, q.z - p.z), Math.hypot(r.x - q.x, r.z - q.z)];
      if (a < 1e-6 || b < 1e-6) continue;
      if (!turns(i)) {
        out.push({ ...q, speed: w.speed });
        continue;
      }
      // A stretch between two turns is half each one's.
      const t = Math.min(w.round, turns(i - 1) ? a / 2 : a, turns(i + 1) ? b / 2 : b);
      const speed = Math.min(w.speed, Math.sqrt(CARS.turnGrip * t) * CARS.carTimeScale);
      const steps = Math.max(3, Math.ceil((2 * t) / CARS.turnStep));
      for (let k = 0; k <= steps; k++) {
        const u = k / steps;
        const [e, f, g] = [(1 - u) * (1 - u), 2 * u * (1 - u), u * u];
        // From `t` before the corner to `t` past it, drawn in to the corner between.
        const [u0, u1] = [1 - t / a, t / b];
        const mix = (m: number, c: number, o: number): number => e * (m + (c - m) * u0) + f * c + g * (c + (o - c) * u1);
        out.push({ x: mix(p.x, q.x, r.x), y: mix(p.y, q.y, r.y), z: mix(p.z, q.z, r.z), speed });
      }
    }
    return out;
  }

  const [first, final] = [legs[0], legs[legs.length - 1]];
  if (options.leave && first && xs.length > 0) {
    const points = offRoad(options.leave, first, xs[0] ?? 0, ys[0] ?? 0, zs[0] ?? 0, -1).reverse();
    xs.unshift(...points.map((p) => p.x));
    ys.unshift(...points.map((p) => p.y));
    zs.unshift(...points.map((p) => p.z));
    segs.unshift(...points.map(() => first.seg));
    limit.unshift(...points.map((p) => p.speed));
    for (const m of marks) {
      m.entry += points.length;
      m.exit += points.length;
    }
    for (const m of moves) {
      m.from += points.length;
      m.to += points.length;
    }
  }
  if (options.enter && final && xs.length > 0) {
    const last = xs.length - 1;
    for (const p of offRoad(options.enter, final, xs[last] ?? 0, ys[last] ?? 0, zs[last] ?? 0, 1)) push(p.x, p.y, p.z, final.seg, p.speed);
  }

  const n = xs.length;
  const dist = new Float64Array(n);
  for (let i = 1; i < n; i++) dist[i] = (dist[i - 1] ?? 0) + Math.hypot((xs[i] ?? 0) - (xs[i - 1] ?? 0), (zs[i] ?? 0) - (zs[i - 1] ?? 0));
  const time = new Float64Array(n);
  if (accel === Infinity) {
    // Each stretch at the speed of the point it ends at.
    for (let i = 1; i < n; i++) {
      const v = limit[i] ?? Infinity;
      time[i] = (time[i - 1] ?? 0) + (v < Infinity ? ((dist[i] ?? 0) - (dist[i - 1] ?? 0)) / v : 0);
    }
  } else {
    // The fastest speed at each point that keeps under every limit, speeding up and braking no harder than allowed.
    const v = Float64Array.from(limit);
    if (n > 0) {
      v[0] = 0;
      v[n - 1] = 0;
    }
    for (let i = 1; i < n; i++) v[i] = Math.min(v[i] ?? 0, Math.sqrt((v[i - 1] ?? 0) ** 2 + 2 * accel * ((dist[i] ?? 0) - (dist[i - 1] ?? 0))));
    for (let i = n - 2; i >= 0; i--) v[i] = Math.min(v[i] ?? 0, Math.sqrt((v[i + 1] ?? 0) ** 2 + 2 * brake * ((dist[i + 1] ?? 0) - (dist[i] ?? 0))));
    for (let i = 1; i < n; i++) {
      const sum = (v[i - 1] ?? 0) + (v[i] ?? 0);
      const d = (dist[i] ?? 0) - (dist[i - 1] ?? 0);
      time[i] = (time[i - 1] ?? 0) + (sum > 0 && sum < Infinity ? (2 * d) / sum : 0);
    }
  }
  return {
    x: Float64Array.from(xs),
    y: Float64Array.from(ys),
    z: Float64Array.from(zs),
    dist,
    time,
    seg: Int32Array.from(segs),
    length: n > 0 ? (dist[n - 1] ?? 0) : 0,
    duration: n > 0 ? (time[n - 1] ?? 0) : 0,
    crossings: marks.map((m) => ({ node: m.node, from: m.from, to: m.to, line: lineOf(dist[m.entry] ?? 0, m.back), entry: dist[m.entry] ?? 0, exit: dist[m.exit] ?? 0 })),
    moves: moves.map((m) => ({ from: dist[m.from] ?? 0, to: dist[m.to] ?? 0, side: m.side })),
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

/** The side a car `seconds` into `path` is moving over to for its exit: 1 its right, -1 its left, 0 where it is not. */
export function movingOver(path: CarPath, seconds: number): number {
  if (path.moves.length === 0) return 0;
  const d = distanceAt(path, seconds);
  return path.moves.find((m) => d >= m.from && d <= m.to)?.side ?? 0;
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

/** Real metres a second a car `seconds` into `path` is driving: the stretch it is on, Infinity on a stretch taken at once. */
export function speedAt(path: CarPath, seconds: number): number {
  const n = path.x.length;
  if (n < 2) return 0;
  const t = Math.max(0, Math.min(path.duration, seconds));
  const i = Math.min(n - 2, pointBefore(path, t));
  const dt = (path.time[i + 1] ?? 0) - (path.time[i] ?? 0);
  const dd = (path.dist[i + 1] ?? 0) - (path.dist[i] ?? 0);
  return dt > 0 ? dd / dt : Infinity;
}
