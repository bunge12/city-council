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
// Feeds command validation, so only add, subtract, multiply, divide and
// Math.sqrt (CLAUDE.md rule 6).

import { ROAD_BUILD, type RoadType } from "./balance";
import { BUILD_LEVELS } from "./levels";
import { isPoint, nodeLevels, onNewLayer, readLevel, type BuildPoint, type BuildRoadPayload } from "./build";
import { nearestOnQuad, quadMeetings, quadPoint, segmentQuad, straightQuad } from "./curve";
import { LEVEL_GROUND, segmentsAt, type RoadNetwork } from "./network";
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

  const side = (s: 1 | -1): { from: BuildPoint; to: BuildPoint; control: BuildPoint | null } => {
    const from = endOnRoad(net, a, { x: a.x + s * d * nA.x, z: a.z + s * d * nA.z }, tA, reach, c.level);
    const to = endOnRoad(net, b, { x: b.x + s * d * nB.x, z: b.z + s * d * nB.z }, tB, reach, c.toLevel);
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
