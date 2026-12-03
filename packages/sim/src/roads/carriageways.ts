// Carriageways at a highway merge: where a highway ramp meets a highway,
// traffic keeps to the side of the highway the ramp joins.
//
// A highway is one two-way segment, and where a ramp joins it the network
// has one node, with no carriageways. Without this a car off an on-ramp
// could take the highway in either direction, across the opposite lanes,
// and one could leave the highway onto an off-ramp pointing back the way
// it came. So a search treats such a node as two: one for each carriageway.
//
// A node is split when its road segments are one or two highways and one
// or more highway ramps, and nothing else. Each carriageway is named by
// the highway it leaves over: with two highways, carriageway 0 arrives
// over the higher segment id and leaves over the lower, and carriageway 1
// the other way. With one, carriageway 0 leaves over it and carriageway 1
// arrives over it.
//
// With two, a ramp joins or leaves the carriageway it points along: the
// one whose direction at the node its own direction of travel there is
// nearer, the direction its arrows show. A ramp nearly square to the
// highway, within `SQUARE` of it, points along neither, and joins the
// carriageway on its side of the highway. Traffic keeps right, as the cars
// on screen do, so that is the one running with the ramp on its right. A
// lone highway's carriageways are told apart by the ramp's direction of
// travel: an on-ramp joins the one leaving, an off-ramp leaves the one
// arriving.
//
// A one-way ramp has only one way at the node, so it needs one carriageway.
// A two-way road at a merge is a highway, and a node with three highway
// segments is a junction between highways, not split.
//
// Derived data, built from the arrays, never saved. Only add, subtract,
// multiply, divide and Math.sqrt (CLAUDE.md rule 6).

import { ROAD_TYPES } from "./balance";
import { NETWORK_ROAD, NONE, SEG_ALIVE, type RoadNetwork } from "./network";

const HIGHWAY = ROAD_TYPES.findIndex((t) => t.id === "highway");
const RAMP = ROAD_TYPES.findIndex((t) => t.id === "highwayRamp");
const RAMP_ONE_WAY = ROAD_TYPES[RAMP]?.oneWay ?? false;

/**
 * How far a ramp's direction of travel must point along a highway, as the
 * cosine of its angle to it, for it to join the carriageway it points
 * along rather than the one on its side: about 75 degrees from the highway.
 */
export const SQUARE = 0.25;

/** The fields the rule reads. A network has them, and so does the assignment job's copy. */
export type CarriagewayRoads = Pick<RoadNetwork, "nodeX" | "nodeZ" | "segA" | "segB" | "segCX" | "segCZ" | "segType" | "segNetwork" | "segFlags">;

/** The fields to walk one node's segments. */
export type CarriagewayNodeRoads = CarriagewayRoads & Pick<RoadNetwork, "nodeFirstSeg" | "segNextA" | "segNextB">;

/** The carriageway of each segment at a split node. */
export interface NodeCarriageways {
  /** The node's road segments, ascending. */
  segments: number[];
  /** For each: the carriageway, 0 or 1, a way over it arrives on at the node, and the one a way over it leaves from. */
  arrive: number[];
  leave: number[];
}

/** Whether segment `seg` is a live road of a type a split node may have. */
function mergeRoad(roads: CarriagewayRoads, seg: number): boolean {
  if (((roads.segFlags[seg] ?? 0) & SEG_ALIVE) === 0 || roads.segNetwork[seg] !== NETWORK_ROAD) return false;
  const type = roads.segType[seg] ?? 0;
  return type === HIGHWAY || (type === RAMP && RAMP_ONE_WAY);
}

/** Whether segment `seg` is a live road. */
function liveRoad(roads: CarriagewayRoads, seg: number): boolean {
  return ((roads.segFlags[seg] ?? 0) & SEG_ALIVE) !== 0 && roads.segNetwork[seg] === NETWORK_ROAD;
}

/** The direction away from `node` along segment `seg`, toward its control point, of length 1, or (0, 0) where it has none. */
function away(roads: CarriagewayRoads, seg: number, node: number): [number, number] {
  const dx = (roads.segCX[seg] ?? 0) - (roads.nodeX[node] ?? 0);
  const dz = (roads.segCZ[seg] ?? 0) - (roads.nodeZ[node] ?? 0);
  const length = Math.sqrt(dx * dx + dz * dz);
  return length > 0 ? [dx / length, dz / length] : [0, 0];
}

/**
 * The carriageways at `node`, whose live road segments are `segments` in
 * ascending id, or null where the node is not split.
 */
function classify(roads: CarriagewayRoads, node: number, segments: readonly number[]): NodeCarriageways | null {
  const highways: number[] = [];
  let ramps = 0;
  for (const seg of segments) {
    if (!mergeRoad(roads, seg) || roads.segA[seg] === roads.segB[seg]) return null;
    if (roads.segType[seg] === HIGHWAY) highways.push(seg);
    else ramps++;
  }
  if (ramps === 0 || highways.length === 0 || highways.length > 2) return null;
  const h0 = highways[0] ?? NONE;
  const h1 = highways[1] ?? NONE;
  // The direction carriageway 0 runs at the node, from the second highway to the first, of length 1.
  let tx = 0;
  let tz = 0;
  if (h1 !== NONE) {
    const [ax, az] = away(roads, h0, node);
    const [bx, bz] = away(roads, h1, node);
    tx = ax - bx;
    tz = az - bz;
    const length = Math.sqrt(tx * tx + tz * tz);
    if (length > 0) {
      tx /= length;
      tz /= length;
    }
  }
  const arrive: number[] = [];
  const leave: number[] = [];
  for (const seg of segments) {
    if (seg === h0) {
      leave.push(0);
      arrive.push(1);
      continue;
    }
    if (seg === h1) {
      leave.push(1);
      arrive.push(0);
      continue;
    }
    // A ramp runs one way, from its node A to its node B.
    const out = roads.segA[seg] === node;
    let side: number;
    if (h1 === NONE) side = out ? 1 : 0;
    else {
      const [rx, rz] = away(roads, seg, node);
      // Its direction of travel is away from the node leaving it, toward it arriving.
      const along = out ? rx * tx + rz * tz : -(rx * tx + rz * tz);
      // To the right of carriageway 0 is (-tz, tx), with north toward -z.
      if (along >= SQUARE || along <= -SQUARE) side = along > 0 ? 0 : 1;
      else side = rz * tx - rx * tz >= 0 ? 0 : 1;
    }
    arrive.push(side);
    leave.push(side);
  }
  return { segments: [...segments], arrive, leave };
}

/** The carriageways at `node` of a network, or null where it is not split. Walks its segments once. */
export function carriagewaysAt(roads: CarriagewayNodeRoads, node: number): NodeCarriageways | null {
  // A first walk with no array: most nodes have a street, and a node along a highway no ramp.
  let ramps = 0;
  for (let seg = roads.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = roads.segA[seg] === node ? (roads.segNextA[seg] ?? NONE) : (roads.segNextB[seg] ?? NONE)) {
    if (!liveRoad(roads, seg)) continue;
    if (!mergeRoad(roads, seg)) return null;
    if (roads.segType[seg] !== HIGHWAY) ramps++;
  }
  if (ramps === 0) return null;
  const segments: number[] = [];
  for (let seg = roads.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = roads.segA[seg] === node ? (roads.segNextA[seg] ?? NONE) : (roads.segNextB[seg] ?? NONE)) {
    if (liveRoad(roads, seg)) segments.push(seg);
  }
  segments.sort((a, b) => a - b);
  return classify(roads, node, segments);
}

/** Every split node of a set of roads, and the carriageway of each segment end there. */
export interface Carriageways {
  /** The split nodes, ascending. */
  nodes: Int32Array;
  /**
   * By segment end, `2 * seg` at its node A and `2 * seg + 1` at its node B:
   * the carriageway, 0 or 1, a way over the segment arrives on at that end,
   * and the one a way over it leaves from. 0 at a node not split.
   */
  arrive: Uint8Array;
  leave: Uint8Array;
}

/** The carriageways of every node of `roads`: two passes over the segments, and one more over the nodes a highway reaches. */
export function carriagewaysOf(roads: CarriagewayRoads): Carriageways {
  const segs = roads.segFlags.length;
  const arrive = new Uint8Array(2 * segs);
  const leave = new Uint8Array(2 * segs);
  // The nodes at an end of a highway, each with its live road segments, ascending.
  const at = new Map<number, number[]>();
  for (let seg = 0; seg < segs; seg++) {
    if (!liveRoad(roads, seg) || roads.segType[seg] !== HIGHWAY) continue;
    at.set(roads.segA[seg] ?? NONE, []);
    at.set(roads.segB[seg] ?? NONE, []);
  }
  if (at.size > 0) {
    for (let seg = 0; seg < segs; seg++) {
      if (!liveRoad(roads, seg)) continue;
      at.get(roads.segA[seg] ?? NONE)?.push(seg);
      const b = roads.segB[seg] ?? NONE;
      if (b !== roads.segA[seg]) at.get(b)?.push(seg);
    }
  }
  const nodes: number[] = [];
  for (const node of [...at.keys()].sort((a, b) => a - b)) {
    const split = classify(roads, node, at.get(node) ?? []);
    if (!split) continue;
    nodes.push(node);
    split.segments.forEach((seg, k) => {
      const end = roads.segA[seg] === node ? 2 * seg : 2 * seg + 1;
      arrive[end] = split.arrive[k] ?? 0;
      leave[end] = split.leave[k] ?? 0;
    });
  }
  return { nodes: Int32Array.from(nodes), arrive, leave };
}
