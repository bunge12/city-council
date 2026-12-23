// Two parallel roads from one centre line (M5.6-09, PRD "Parallel road
// tool"). `parallelPair` turns the line a player drew, a road type and the
// gap between the two roads' edges into two `BuildRoad` payloads, one on
// each side. The tool's preview and the `BuildRoadPair` command both call
// it, so what the player sees is what is built.
//
// A straight line moves out along its normal. A curve becomes, on each
// side, the quadratic whose ends sit on the normals at the centre line's
// ends and whose control point is where the two offset tangent lines cross.
// Its ends and its directions there are exact; between them it drifts from
// a true offset curve, more the tighter the curve.
//
// Traffic keeps right. On a one-way type the road on the right of the drawn
// direction runs forward and the one on the left runs back; `swap` turns
// both round. A two-way type gives two two-way roads, both drawn forward.
//
// Where the centre line ends on an existing road, each side ends where its
// own line meets that road, not where the normal at the centre's end puts
// it, so a pair drawn across a street at an angle meets it in two T
// junctions. A side whose end lands on a node, such as the free end of an
// earlier pair, joins that node as any road does.
//
// Where the centre line's end sits between the free ends of an earlier
// pair (`pairEndNear`), each side ends on the free end on its own side, so
// a pair carries on from another whatever gap or type either was drawn
// with. The road tool snaps the centre line there.
//
// Feeds command validation, so only add, subtract, multiply, divide and
// Math.sqrt (CLAUDE.md rule 6).

import { ROAD_BUILD, type RoadType } from "./balance";
import { BUILD_LEVELS } from "./levels";
import { isPoint, nodeLevels, onNewLayer, readLevel, type BuildPoint, type BuildRoadPayload } from "./build";
import { nearestOnQuad, quadMeetings, quadPoint, segmentQuad, straightQuad } from "./curve";
import { LEVEL_GROUND, NETWORK_ROAD, segmentsAt, type RoadNetwork } from "./network";
import { NETWORKS_ROAD, nearestNode, roadIndexOf, segmentsInBox } from "./spatial";
import { roadTypeById } from "./types";

/** What a `BuildRoadPair` carries besides its player. */
export interface BuildRoadPairPayload {
  /** The centre line's start, end and, for a curve, control point, as `BuildRoad`'s. */
  from: BuildPoint;
  to: BuildPoint;
  control?: BuildPoint;
  /** A road type id, built-in or `custom:N`. Both roads are of this type. */
  type: string;
  /** Metres between the two roads' facing edges. At least `pairMinGap` in roads.json. */
  gap: number;
  /** True turns both one-ways round: the left one runs forward and the right one back. */
  swap?: boolean;
  /** The level at the start and the end, as `BuildRoad`'s. Ground if left out. */
  level?: string;
  toLevel?: string;
}

/** Two roads that make a pair, the right-hand one first, as the command builds them. */
export interface PairRoads {
  type: RoadType;
  /** Metres from the centre line to each road's centre line. */
  offset: number;
  /** The right-hand road of the drawn direction, then the left-hand one. */
  roads: [BuildRoadPayload, BuildRoadPayload];
}

export type PairResult = { ok: true; pair: PairRoads } | { ok: false; reason: string };

/** Which side of the drawn direction a road of a pair is on, for a reason. */
export const PAIR_SIDES = ["right-hand", "left-hand"] as const;

/** The narrowest gap between the edges of a pair of `type`: the floor in roads.json, or wider where a road crossing the pair would leave too short a piece between its two junctions. */
export function pairMinGap(type: Pick<RoadType, "width">): number {
  return Math.max(ROAD_BUILD.pairMinGap, ROAD_BUILD.minLength - type.width);
}

interface Centre {
  from: BuildPoint;
  to: BuildPoint;
  control: BuildPoint | null;
  type: string;
  gap: number;
  swap: boolean;
  level: number;
  toLevel: number;
}

function readPairPayload(payload: unknown): Centre | string {
  if (typeof payload !== "object" || payload === null) return "BuildRoadPair needs a centre line, a road type and a gap";
  const p = payload as Record<string, unknown>;
  if (!isPoint(p["from"]) || !isPoint(p["to"])) return "BuildRoadPair needs a start and an end, each with a finite x and z";
  if (typeof p["type"] !== "string") return "BuildRoadPair needs a road type";
  const gap = p["gap"];
  if (typeof gap !== "number" || !Number.isFinite(gap)) return "BuildRoadPair needs the gap between the roads, in metres";
  const swap = p["swap"];
  if (swap !== undefined && typeof swap !== "boolean") return "A pair's swap is true or false";
  const level = readLevel(p["level"], LEVEL_GROUND);
  if (typeof level === "string") return level;
  const toLevel = readLevel(p["toLevel"], level);
  if (typeof toLevel === "string") return toLevel;
  const control = p["control"];
  if (control !== undefined && !isPoint(control)) return "A curved pair's control point needs a finite x and z";
  return {
    from: p["from"],
    to: p["to"],
    control: control ?? null,
    type: p["type"],
    gap,
    swap: swap === true,
    level,
    toLevel,
  };
}

/** The level key `BuildRoad` reads for `level`. */
function levelKey(level: number): string {
  for (const [key, value] of Object.entries(BUILD_LEVELS)) if (value === level) return key;
  return "ground";
}

/** (x, z) scaled to length 1, or null for a zero vector. */
function unit(x: number, z: number): { x: number; z: number } | null {
  const len = Math.sqrt(x * x + z * z);
  return len > 0 ? { x: x / len, z: z / len } : null;
}

/**
 * Where the side end `p`, whose line runs along `t`, meets the road the
 * centre line's end `e` sits on, or `p` itself. Unchanged when `p` lands on
 * a node, as the free end of an earlier pair, or the centre's end is on no
 * road. The road is the segments within the merge distance of `e` and, on
 * through their nodes, every segment on the same level that comes within
 * `reach` of `e`, so a junction or a split between `e` and the side's
 * meeting does not hide it. Of the meetings, the one nearest `p`.
 */
function endOnRoad(net: RoadNetwork, e: BuildPoint, p: BuildPoint, t: { x: number; z: number }, reach: number, level: number): BuildPoint {
  const index = roadIndexOf(net);
  const merge = ROAD_BUILD.mergeDistance;
  if (nearestNode(index, p.x, p.z, merge, NETWORKS_ROAD, nodeLevels(level))) return p;
  const probe = straightQuad(p.x - t.x * reach, p.z - t.z * reach, p.x + t.x * reach, p.z + t.z * reach);
  const queue: number[] = [];
  const seen = new Set<number>();
  for (const seg of segmentsInBox(index, e.x - merge, e.z - merge, e.x + merge, e.z + merge, NETWORKS_ROAD, 1 << level)) {
    if (!onNewLayer(net, seg, level) || nearestOnQuad(segmentQuad(net, seg), e.x, e.z).d2 > merge * merge) continue;
    seen.add(seg);
    queue.push(seg);
  }
  let best = p;
  let bestD2 = Infinity;
  for (let i = 0; i < queue.length; i++) {
    const seg = queue[i] ?? 0;
    for (const m of quadMeetings(probe, segmentQuad(net, seg)).at) {
      const at = quadPoint(probe, m.t);
      const d2 = (at.x - p.x) * (at.x - p.x) + (at.z - p.z) * (at.z - p.z);
      if (d2 < bestD2) {
        best = at;
        bestD2 = d2;
      }
    }
    for (const node of [net.segA[seg] ?? 0, net.segB[seg] ?? 0]) {
      for (const next of segmentsAt(net, node)) {
        if (seen.has(next)) continue;
        seen.add(next);
        if (onNewLayer(net, next, level) && nearestOnQuad(segmentQuad(net, next), e.x, e.z).d2 <= reach * reach) queue.push(next);
      }
    }
  }
  return best;
}

/** The free ends of an earlier pair, as `pairEndNear` finds them. */
export interface PairEnd {
  /** Halfway between the two ends. */
  x: number;
  z: number;
  /** The unit direction a road carrying the pair on leaves in: out of the ends, away from the roads. */
  dx: number;
  dz: number;
  /** The two end nodes. */
  ends: [number, number];
}

/** How far apart the two free ends' outward directions may turn and still count as a pair's, as a cosine: about 10 degrees. */
const PAIR_END_PARALLEL = 0.985;

/**
 * The road a node is the free end of at `level`, with the unit direction
 * out of it away from the road, or null when the node is a junction, a
 * joint or not on that level.
 */
function freeEnd(net: RoadNetwork, node: number, level: number): { dx: number; dz: number } | null {
  const segs = segmentsAt(net, node);
  if (segs.length !== 1) return null;
  const seg = segs[0] ?? 0;
  if (net.segNetwork[seg] !== NETWORK_ROAD) return null;
  const atA = net.segA[seg] === node;
  if ((atA ? net.segLevelA[seg] : net.segLevelB[seg]) !== level) return null;
  const q = segmentQuad(net, seg);
  // The tangent into the road at this end, toward the control point, or the far end where the two sit together.
  const nx = atA ? q.ax : q.bx;
  const nz = atA ? q.az : q.bz;
  const inward = unit(q.cx - nx, q.cz - nz) ?? unit((atA ? q.bx : q.ax) - nx, (atA ? q.bz : q.az) - nz);
  return inward ? { dx: -inward.x, dz: -inward.z } : null;
}

/**
 * The free ends of an earlier pair whose midpoint lies within `radius` of
 * (x, z) at `level`, the nearest such: two road ends facing the same way,
 * side by side across that way, at most `spread` metres apart. Null when
 * there are none. Ties go to the lower node ids, so the answer never depends
 * on the order the index returns them in. Both ends must be of one road
 type.
 */
export function pairEndNear(net: RoadNetwork, x: number, z: number, radius: number, level: number, spread: number): PairEnd | null {
  const index = roadIndexOf(net);
  const r = radius + spread / 2;
  const ends: { node: number; seg: number; x: number; z: number; dx: number; dz: number }[] = [];
  const seen = new Set<number>();
  for (const seg of segmentsInBox(index, x - r, z - r, x + r, z + r, NETWORKS_ROAD, 1 << level)) {
    for (const node of [net.segA[seg] ?? 0, net.segB[seg] ?? 0]) {
      if (seen.has(node)) continue;
      seen.add(node);
      const out = freeEnd(net, node, level);
      if (out) ends.push({ node, seg: segmentsAt(net, node)[0] ?? 0, x: net.nodeX[node] ?? 0, z: net.nodeZ[node] ?? 0, ...out });
    }
  }
  ends.sort((p, q) => p.node - q.node);
  let best: PairEnd | null = null;
  let bestD2 = radius * radius;
  for (let i = 0; i < ends.length; i++) {
    const p = ends[i];
    if (!p) continue;
    for (let j = i + 1; j < ends.length; j++) {
      const q = ends[j];
      if (!q) continue;
      // A pair's two roads are of one type; two streets that happen to end side by side are not a pair.
      if (net.segType[p.seg] !== net.segType[q.seg]) continue;
      if (p.dx * q.dx + p.dz * q.dz < PAIR_END_PARALLEL) continue;
      const sx = q.x - p.x;
      const sz = q.z - p.z;
      const apart = Math.sqrt(sx * sx + sz * sz);
      if (!(apart > 0) || apart > spread) continue;
      const out = unit(p.dx + q.dx, p.dz + q.dz);
      // Side by side: one end no more than the merge distance ahead of the other.
      if (!out || Math.abs(sx * out.x + sz * out.z) > ROAD_BUILD.mergeDistance) continue;
      const mx = (p.x + q.x) / 2;
      const mz = (p.z + q.z) / 2;
      const d2 = (mx - x) * (mx - x) + (mz - z) * (mz - z);
      if (d2 > bestD2 || (best && d2 === bestD2)) continue;
      best = { x: mx, z: mz, dx: out.x, dz: out.z, ends: [p.node, q.node] };
      bestD2 = d2;
    }
  }
  return best;
}

/** How nearly the new pair must run on from an earlier pair's ends for its sides to join them, as a cosine: within about 45 degrees. */
const PAIR_CARRY_ON = 0.7;

/**
 * The side end of a pair whose centre end `e` sits between the free ends
 * of an earlier pair: the end on side `s` of normal `n`, or null when `e`
 * sits between none. `out` is the way the new pair leaves `e`: it must
 * carry the earlier pair on, out of its ends, and not double back or turn
 * across it, where neither end is clearly on one side.
 */
function endOnPair(net: RoadNetwork, e: BuildPoint, out: { x: number; z: number }, n: { x: number; z: number }, s: 1 | -1, level: number, spread: number): BuildPoint | null {
  const found = pairEndNear(net, e.x, e.z, ROAD_BUILD.mergeDistance, level, spread);
  if (!found || out.x * found.dx + out.z * found.dz < PAIR_CARRY_ON) return null;
  for (const node of found.ends) {
    const x = net.nodeX[node] ?? 0;
    const z = net.nodeZ[node] ?? 0;
    if (s * ((x - found.x) * n.x + (z - found.z) * n.z) > 0) return { x, z };
  }
  return null;
}

/**
 * The two roads of a pair drawn along `payload`'s centre line, or why there
 * is none. Reads the road type from `net`, which holds the city's own
 * types, and the roads the ends may meet. Changes nothing. Whether each
 * road can be built is `BuildRoad`'s to say.
 */
export function parallelPair(net: RoadNetwork, payload: unknown): PairResult {
  const c = readPairPayload(payload);
  if (typeof c === "string") return { ok: false, reason: c };
  const type = roadTypeById(net, c.type);
  if (!type) return { ok: false, reason: `There is no road type "${c.type}"` };
  const floor = pairMinGap(type);
  if (!(c.gap >= floor))
    return {
      ok: false,
      reason: `The gap between the two roads must be at least ${floor} m`,
    };
  const d = (type.width + c.gap) / 2;

  // The directions at the two ends, along the drawn line.
  const a = c.from;
  const b = c.to;
  const ctrl = c.control;
  const tA = ctrl ? unit(ctrl.x - a.x, ctrl.z - a.z) : unit(b.x - a.x, b.z - a.z);
  const tB = ctrl ? unit(b.x - ctrl.x, b.z - ctrl.z) : tA;
  if (!tA || !tB)
    return {
      ok: false,
      reason: ctrl ? "A curved pair's control point cannot sit on an end" : "Too short: the two ends are the same point",
    };
  // To the right of travel is (-tz, tx), with north toward -z.
  const nA = { x: -tA.z, z: tA.x };
  const nB = { x: -tB.z, z: tB.x };
  // The offset tangent lines cross at the control point moved out along the bisector of the two normals.
  const miter = 1 + nA.x * nB.x + nA.z * nB.z;
  if (ctrl && !(miter > 1e-6)) return { ok: false, reason: "The curve turns too far for a pair" };
  const reach = 3 * d + ROAD_BUILD.mergeDistance;
  // An earlier pair's free ends this far apart still take this pair on: up to twice this pair's own spacing.
  const spread = 4 * d;

  const side = (s: 1 | -1): { from: BuildPoint; to: BuildPoint; control: BuildPoint | null } => {
    const from = endOnPair(net, a, tA, nA, s, c.level, spread) ?? endOnRoad(net, a, { x: a.x + s * d * nA.x, z: a.z + s * d * nA.z }, tA, reach, c.level);
    const to = endOnPair(net, b, { x: -tB.x, z: -tB.z }, nB, s, c.toLevel, spread) ?? endOnRoad(net, b, { x: b.x + s * d * nB.x, z: b.z + s * d * nB.z }, tB, reach, c.toLevel);
    const control = ctrl
      ? {
          x: ctrl.x + (s * d * (nA.x + nB.x)) / miter,
          z: ctrl.z + (s * d * (nA.z + nB.z)) / miter,
        }
      : null;
    return { from, to, control };
  };
  const road = (line: ReturnType<typeof side>, forward: boolean): BuildRoadPayload => {
    const out: BuildRoadPayload = forward ? { from: line.from, to: line.to, type: c.type } : { from: line.to, to: line.from, type: c.type };
    if (line.control) out.control = line.control;
    const start = forward ? c.level : c.toLevel;
    const end = forward ? c.toLevel : c.level;
    if (start !== LEVEL_GROUND || end !== LEVEL_GROUND) {
      out.level = levelKey(start);
      out.toLevel = levelKey(end);
    }
    return out;
  };
  // A two-way type runs both ways on either side, so both are drawn forward.
  const rightForward = !type.oneWay || !c.swap;
  const leftForward = !type.oneWay || c.swap;
  return {
    ok: true,
    pair: {
      type,
      offset: d,
      roads: [road(side(1), rightForward), road(side(-1), leftForward)],
    },
  };
}
