// The main road at a junction (M6-25): which two of its roads the player gave
// the way to, and which two the sim offers first.
//
// The main road's traffic drives through without a stop and every other road
// at the junction yields to it (traffic/junction-load.ts has what that
// costs). It always runs along two roads: straight across, or round a corner.
// At a T one road yields, at a crossing two, and where five roads meet three.
//
// The choice is kept in the node's flags as the two directions the main road
// leaves in (network.ts, NODE_MAIN_WAYS), not as segment ids. A road split,
// upgraded or drawn again keeps its direction at the node and stays the main
// road, where its segment id may be new. When a road the choice names is
// gone, the main road is the one the sim would offer (the first of `mainRoadsAt`), until
// a road leaves in that direction again.
//
// Only add, subtract, multiply, divide, `Math.floor` and compare (CLAUDE.md
// rule 6): every machine must pick the same two roads.

import { NETWORK_ROAD, NODE_MAIN_ROAD, NODE_WAY_BITS, NODE_WAY_SHIFT, NONE, nextSegmentAt, type RoadNetwork } from "./network";
import { roadTypeOf } from "./types";
import { TURN_STRAIGHT, turnAt } from "../traffic/turns";

/** The two segments a main road runs along at a junction, the lower id first. */
export type MainRoad = readonly [number, number];

/** Whole numbers a full turn is split into. */
const WAYS = 1 << NODE_WAY_BITS;

/** How far a road's direction may be from the one kept and still be the main road: a sixteenth of a turn. */
const WAY_REACH = WAYS / 16;

/**
 * The direction (dx, dz) as a whole number from 0 up to WAYS, rising round
 * the full turn. Not an angle, which would need `Math.atan2`: the point where
 * the direction crosses the square |x| + |z| = 1, by how far round it lies.
 */
export function wayNumber(dx: number, dz: number): number {
  const ax = dx < 0 ? -dx : dx;
  const az = dz < 0 ? -dz : dz;
  const sum = ax + az;
  if (!(sum > 0)) return 0;
  const quarter = dx > 0 && dz >= 0 ? az / sum : dx <= 0 && dz > 0 ? 1 + ax / sum : dx < 0 ? 2 + az / sum : 3 + ax / sum;
  return Math.floor(quarter * (WAYS / 4)) % WAYS;
}

/** The direction segment `seg` leaves node `node` in, as `wayNumber`. */
function wayOf(net: RoadNetwork, node: number, seg: number): number {
  return wayNumber((net.segCX[seg] ?? 0) - (net.nodeX[node] ?? 0), (net.segCZ[seg] ?? 0) - (net.nodeZ[node] ?? 0));
}

/** The road segments at `node`, ascending. */
function roadsAt(net: RoadNetwork, node: number): number[] {
  const out: number[] = [];
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) if (net.segNetwork[seg] === NETWORK_ROAD) out.push(seg);
  return out.sort((a, b) => a - b);
}

/** Lanes of `seg` that bring traffic to `node`, or that take it away. */
function lanesAt(net: RoadNetwork, node: number, seg: number, into: boolean): number {
  const type = roadTypeOf(net, net.segType[seg] ?? 0);
  if (!type) return 0;
  return (net.segB[seg] === node) === into ? type.lanesForward : type.lanesBackward;
}

/** Whether traffic can drive through `node` from one of the two roads onto the other, either way round. Two roads that leave in the same direction cannot be told apart by it, and do not count. */
function runsThrough(net: RoadNetwork, node: number, a: number, b: number): boolean {
  return a !== b && wayOf(net, node, a) !== wayOf(net, node, b) && ((lanesAt(net, node, a, true) > 0 && lanesAt(net, node, b, false) > 0) || (lanesAt(net, node, b, true) > 0 && lanesAt(net, node, a, false) > 0));
}

/** Vehicles an hour a road carries, both ways together. */
function roadCapacity(net: RoadNetwork, seg: number): number {
  const type = roadTypeOf(net, net.segType[seg] ?? 0);
  return type ? (type.lanesForward + type.lanesBackward) * type.capacityPerLane : 0;
}

/**
 * Every main road the junction at `node` could have, the best first: the pair
 * whose smaller road carries the most, so an avenue comes before the street
 * across it; then a pair that runs straight on before one that turns a
 * corner; then the busier by `carsOn`, a road's cars, where it is given; then
 * the bigger pair, and the lower segment ids.
 */
export function mainRoadsAt(net: RoadNetwork, node: number, carsOn: (seg: number) => number = () => 0): MainRoad[] {
  const roads = roadsAt(net, node);
  const pairs: { road: MainRoad; least: number; straight: boolean; cars: number; both: number }[] = [];
  for (let i = 0; i < roads.length; i++) {
    for (let j = i + 1; j < roads.length; j++) {
      const a = roads[i] as number;
      const b = roads[j] as number;
      if (!runsThrough(net, node, a, b)) continue;
      const [ca, cb] = [roadCapacity(net, a), roadCapacity(net, b)];
      pairs.push({ road: [a, b], least: ca < cb ? ca : cb, straight: turnAt(net, node, a, b) === TURN_STRAIGHT, cars: carsOn(a) + carsOn(b), both: ca + cb });
    }
  }
  pairs.sort((p, q) => q.least - p.least || Number(q.straight) - Number(p.straight) || q.cars - p.cars || q.both - p.both || p.road[0] - q.road[0] || p.road[1] - q.road[1]);
  return pairs.map((p) => p.road);
}

/** The road at `node` leaving nearest direction `way`, within `WAY_REACH`, or NONE. */
function roadToward(net: RoadNetwork, node: number, roads: readonly number[], way: number): number {
  let best = NONE;
  let bestD = WAY_REACH + 1;
  for (const seg of roads) {
    const d = wayOf(net, node, seg) - way;
    const round = d < 0 ? -d : d;
    const off = round > WAYS / 2 ? WAYS - round : round;
    if (off >= bestD) continue;
    best = seg;
    bestD = off;
  }
  return best;
}

/**
 * The main road at `node`, or null where the player gave it none or no two
 * roads there carry traffic through. Says nothing of whether the roads make
 * a junction that can have one: `junctionTypeOf` does (junctions.ts).
 */
export function mainRoadOf(net: RoadNetwork, node: number): MainRoad | null {
  const flags = net.nodeFlags[node] ?? 0;
  if ((flags & NODE_MAIN_ROAD) === 0) return null;
  const roads = roadsAt(net, node);
  const a = roadToward(net, node, roads, (flags >> NODE_WAY_SHIFT) & (WAYS - 1));
  const b = roadToward(net, node, roads, (flags >> (NODE_WAY_SHIFT + NODE_WAY_BITS)) & (WAYS - 1));
  if (a !== NONE && b !== NONE && runsThrough(net, node, a, b)) return a < b ? [a, b] : [b, a];
  return mainRoadsAt(net, node)[0] ?? null;
}

/** Whether `a` and `b` are two roads at `node` a main road can run along. */
export function canBeMainRoad(net: RoadNetwork, node: number, a: number, b: number): boolean {
  const roads = roadsAt(net, node);
  return roads.includes(a) && roads.includes(b) && runsThrough(net, node, a, b);
}

/** The choice `setNodeChoice` takes for a main road along `road`. */
export function packMainRoad(net: RoadNetwork, node: number, road: MainRoad): number {
  const a = wayOf(net, node, road[0]);
  const b = wayOf(net, node, road[1]);
  return NODE_MAIN_ROAD | ((a < b ? a : b) << NODE_WAY_SHIFT) | ((a < b ? b : a) << (NODE_WAY_SHIFT + NODE_WAY_BITS));
}
