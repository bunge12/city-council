// Traffic zones (M5-10, PRD "Traffic zones"): where trips start and end.
//
// The map is cut into a fixed grid of squares `zones.sizeMetres` across,
// 48 x 48 on the 12 km map, numbered `row * TRAFFIC_ZONES_PER_SIDE + column`
// as chunks are, the row from z and the column from x. A building is in the
// square its lot's centre is in, so no road moves it, as with M3's travel
// zones. A point off the map is in the nearest edge square.
//
// A zone joins the road graph at its joining nodes. Only a node of a ground
// road of kind road can join (`joinsZones`, M5.6-02): a node with
// at least one such segment that is on the ground at both ends. A node
// only on a highway, a bridge, an elevated road, a tunnel or a ramp, and an
// outside connection's fixed nodes, never join, so no trip starts on a
// highway or a deck. A zone joins at every such node inside it. A zone with
// buildings and no such node inside joins at the nearest one anywhere,
// measured from its centre, the lower id on a tie. A zone with neither
// joins nowhere, and its buildings put no trips on the network (#476 says
// what happens to them).
//
// Each joining node has a weight, the zone's buildings that load onto the
// network there, so a zone's weights add up to its buildings. A building
// counts once: at the end of the segment its lot's first cell fronts that
// is one of its zone's joining nodes, the nearer to its lot's centre if
// both are, the lower id on a tie. Where neither end is, as for a lot whose
// centre is across a zone edge from its street's nodes, it counts at its
// zone's joining node nearest its lot's centre. A zone that joins at its
// nearest node outside gives that node all its buildings. And each joining node has a start
// time, the drive from the zone's centre to it in a straight line at street
// speed. The centre is the middle of the zone's buildings' lot centres, or
// in a zone with none, of its joining nodes. Assignment (#477) starts one
// search per origin zone from all its joining nodes at once, each at its
// start time, never one search per node.
//
// Derived data (PRD, "Derived data"): never saved or hashed. It is built
// from state each time it is asked for, so it is always current with the
// roads and buildings; only the assignment job asks, once a game day. The
// bench (traffic-zones.bench.ts) times the build: about 4 ms on the 30,000
// segment city and 14 to 20 ms on the scale town and its 60,000 buildings,
// too long for the step's 20 ms tick, so the job builds it in its work, from
// the roads and buildings it copied on its start tick (#475), not in the step:
// `zoneLotsOf` and the road arrays are that copy, and `buildTrafficZonesFrom`
// the build from it.
//
// Exact arithmetic only (CLAUDE.md rule 6): sums, products, one division
// and `Math.sqrt`.

import { NO_BUILDING, buildingChunk, forPlacedBuildings, lotCentres } from "../buildings/where";
import { BUILDING_ALIVE } from "../buildings/buildings";
import { roadTypeIndex, ROAD_TYPES } from "../roads/balance";
import { roadTypeFlags, type HasRoadTypes } from "../roads/types";
import {
  LEVEL_GROUND,
  NETWORK_ROAD,
  NODE_ALIVE,
  NODE_FIXED,
  NONE,
  SEG_ALIVE,
  SEG_FIXED,
  isNode,
  nextSegmentAt,
  segmentAtLevel,
  type RoadNetwork,
} from "../roads/network";
import type { SimState } from "../state";
import { TERRAIN_BALANCE, mapSize } from "../terrain/terrain";
import { TRAFFIC_BALANCE } from "./balance";

/** Side of a traffic zone in metres. */
export const TRAFFIC_ZONE_SIZE = TRAFFIC_BALANCE.zones.sizeMetres.value;

/** Traffic zones along each side of the map: 48 on the 12 km map. */
export const TRAFFIC_ZONES_PER_SIDE = mapSize(TERRAIN_BALANCE) / TRAFFIC_ZONE_SIZE;

/** Traffic zones on the map. */
export const TRAFFIC_ZONES = TRAFFIC_ZONES_PER_SIDE * TRAFFIC_ZONES_PER_SIDE;

/** No zone, for a building whose lot is not there. */
export const NO_ZONE = -1;

/** Seconds a metre takes at street speed: 3.6 over its km/h. */
export const STREET_SECONDS_PER_METRE = 3.6 / (ROAD_TYPES[roadTypeIndex("street")] as { speedKmh: number }).speedKmh;

/** By road type index, whether its nodes may join a zone. */

/** The zone's row or column for a coordinate, off-map ones held to the edge. */
function zoneIndex(v: number): number {
  const i = Math.floor(v / TRAFFIC_ZONE_SIZE);
  return i < 0 ? 0 : i >= TRAFFIC_ZONES_PER_SIDE ? TRAFFIC_ZONES_PER_SIDE - 1 : i;
}

/** The traffic zone the point (x, z) is in, an off-map point in the nearest edge zone. */
export function trafficZoneAt(x: number, z: number): number {
  return zoneIndex(z) * TRAFFIC_ZONES_PER_SIDE + zoneIndex(x);
}

/**
 * Whether node `node` can join a traffic zone: a live node that is not
 * fixed, with a live, unfixed road segment of a joining type that is on the
 * ground at both ends.
 */
export function canJoinTrafficZone(net: RoadNetwork, node: number): boolean {
  if (!isNode(net, node) || ((net.nodeFlags[node] ?? 0) & NODE_FIXED) !== 0) return false;
  const joins = roadTypeFlags(net).ownStreet;
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
    if (net.segNetwork[seg] !== NETWORK_ROAD || ((net.segFlags[seg] ?? 0) & SEG_FIXED) !== 0) continue;
    if (joins[net.segType[seg] ?? 0] !== 1) continue;
    if (segmentAtLevel(net, seg, LEVEL_GROUND)) return true;
  }
  return false;
}

/**
 * Every zone's joining nodes, weights and start times, and every building's
 * zone. Plain typed arrays; a zone's joins are in ascending node id.
 */
export interface TrafficZones {
  /** By building id: the zone its lot's centre is in, or NO_ZONE where it is not live or its lot is not there. */
  buildingZone: Int32Array;
  /** By zone: its buildings. */
  buildings: Int32Array;
  /** By zone: its centre, the middle of its buildings or else of its joining nodes. 0 for a zone that joins nowhere with no buildings. */
  centreX: Float64Array;
  centreZ: Float64Array;
  /** By zone: 1 where it has no joining node inside and joins at the nearest one outside. */
  outside: Uint8Array;
  /** Zone `z`'s joins are `first[z]` up to `first[z + 1]`. */
  first: Int32Array;
  /** By join: the node. */
  node: Int32Array;
  /** By join: how many of the zone's buildings load onto the network at the node. A zone's weights add up to its `buildings`. */
  weight: Int32Array;
  /** By join: seconds from the zone's centre to the node at street speed. */
  startSeconds: Float64Array;
}

/** One zone's joins, for tests and for a reader that wants one zone. */
export interface ZoneJoin {
  node: number;
  weight: number;
  startSeconds: number;
}

/** Zone `zone`'s joins in `zones`, ascending node id. */
export function zoneJoins(zones: TrafficZones, zone: number): ZoneJoin[] {
  const out: ZoneJoin[] = [];
  for (let k = zones.first[zone] ?? 0; k < (zones.first[zone + 1] ?? 0); k++) {
    out.push({ node: zones.node[k] ?? NONE, weight: zones.weight[k] ?? 0, startSeconds: zones.startSeconds[k] ?? 0 });
  }
  return out;
}

/** The traffic zone of building `id`, or NO_ZONE where it is not live or its lot is not there. */
export function buildingTrafficZone(state: SimState, id: number): number {
  const b = state.buildings;
  if (!Number.isInteger(id) || id < 0 || id >= b.flags.length || ((b.flags[id] ?? 0) & BUILDING_ALIVE) === 0) return NO_ZONE;
  if (buildingChunk(state, id) === NO_BUILDING) return NO_ZONE;
  const { x, z } = lotCentres(state);
  return trafficZoneAt(x[id] ?? 0, z[id] ?? 0);
}

/** The nodes that can join a zone, filed by the zone they are in. */
export interface FiledJoinNodes {
  /** By node id: the zone it is in, or NO_ZONE where it cannot join. */
  nodeZone: Int32Array;
  /** Zone `z`'s nodes are `inZone[inFirst[z]]` up to `inZone[inFirst[z + 1]]`, ascending id. */
  inFirst: Int32Array;
  inZone: Int32Array;
}

/**
 * The road arrays the zones are built from: the network's own, or the copy
 * a job took of them on its start tick (trips.ts).
 */
export type ZoneRoads = Pick<RoadNetwork, "nodeX" | "nodeZ" | "nodeFlags" | "segA" | "segB" | "segType" | "segNetwork" | "segLevelA" | "segLevelB" | "segFlags"> & HasRoadTypes;

/**
 * The buildings the zones are built from, by building id: 1 in `placed` for
 * a live building whose lot is there, its lot's centre, and the segment its
 * lot's first cell fronts.
 */
export interface ZoneLots {
  placed: Uint8Array;
  x: Float64Array;
  z: Float64Array;
  firstSeg: Int32Array;
}

/** Every building's lot as the zones read it, from `state` as it is now: fresh arrays, a copy. */
export function zoneLotsOf(state: SimState): ZoneLots {
  const n = state.buildings.flags.length;
  const placed = new Uint8Array(n);
  const x = new Float64Array(n);
  const z = new Float64Array(n);
  forPlacedBuildings(state, (id, lx, lz) => {
    placed[id] = 1;
    x[id] = lx;
    z[id] = lz;
  });
  return { placed, x, z, firstSeg: state.buildings.firstSeg.slice(0, n) };
}

/** Files every node of `net` that can join a zone by the zone it is in. */
export function fileJoinNodes(net: ZoneRoads): FiledJoinNodes {
  const limit = net.nodeFlags.length;
  // A node joins when one of its segments lets it (`canJoinTrafficZone`):
  // one pass over the segments marks them, rather than a walk of every node's list.
  const joins = new Uint8Array(limit);
  const segs = net.segFlags.length;
  const ownStreet = roadTypeFlags(net).ownStreet;
  for (let seg = 0; seg < segs; seg++) {
    if (((net.segFlags[seg] ?? 0) & (SEG_ALIVE | SEG_FIXED)) !== SEG_ALIVE || net.segNetwork[seg] !== NETWORK_ROAD) continue;
    if (ownStreet[net.segType[seg] ?? 0] !== 1 || net.segLevelA[seg] !== LEVEL_GROUND || net.segLevelB[seg] !== LEVEL_GROUND) continue;
    joins[net.segA[seg] ?? 0] = 1;
    joins[net.segB[seg] ?? 0] = 1;
  }
  const nodeZone = new Int32Array(limit).fill(NO_ZONE);
  const inFirst = new Int32Array(TRAFFIC_ZONES + 1);
  for (let node = 0; node < limit; node++) {
    if (joins[node] !== 1 || ((net.nodeFlags[node] ?? 0) & (NODE_ALIVE | NODE_FIXED)) !== NODE_ALIVE) continue;
    const zone = trafficZoneAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0);
    nodeZone[node] = zone;
    inFirst[zone + 1] = (inFirst[zone + 1] ?? 0) + 1;
  }
  for (let zone = 0; zone < TRAFFIC_ZONES; zone++) inFirst[zone + 1] = (inFirst[zone] ?? 0) + (inFirst[zone + 1] ?? 0);
  const inZone = new Int32Array(inFirst[TRAFFIC_ZONES] ?? 0);
  const fill = inFirst.slice(0, TRAFFIC_ZONES);
  for (let node = 0; node < limit; node++) {
    const zone = nodeZone[node] ?? NO_ZONE;
    if (zone === NO_ZONE) continue;
    inZone[fill[zone] ?? 0] = node;
    fill[zone] = (fill[zone] ?? 0) + 1;
  }
  return { nodeZone, inFirst, inZone };
}

/**
 * The nearest node to (x, z) that can join a zone, the lower id on a tie,
 * or NONE: a search of the zones in rings outward from the point's own, over
 * the nodes `filed` by zone. A node in ring r is at least (r - 1) zone sides
 * away, so the search stops once that is past the best found.
 */
export function nearestJoinNode(net: ZoneRoads, filed: FiledJoinNodes, x: number, z: number): number {
  const { inFirst, inZone } = filed;
  const n = TRAFFIC_ZONES_PER_SIDE;
  const ci = zoneIndex(x);
  const cj = zoneIndex(z);
  let best = NONE;
  let bestD2 = Infinity;
  for (let r = 0; r < n; r++) {
    const near = (r - 1) * TRAFFIC_ZONE_SIZE;
    if (best !== NONE && near > 0 && near * near > bestD2) break;
    for (let j = cj - r; j <= cj + r; j++) {
      if (j < 0 || j >= n) continue;
      const edge = j === cj - r || j === cj + r;
      for (let i = ci - r; i <= ci + r; i += edge ? 1 : 2 * r) {
        if (i < 0 || i >= n) continue;
        const zone = j * n + i;
        for (let k = inFirst[zone] ?? 0; k < (inFirst[zone + 1] ?? 0); k++) {
          const node = inZone[k] ?? NONE;
          const dx = (net.nodeX[node] ?? 0) - x;
          const dz = (net.nodeZ[node] ?? 0) - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2 || (d2 === bestD2 && node < best)) {
            best = node;
            bestD2 = d2;
          }
        }
      }
    }
  }
  return best;
}

/**
 * Builds every zone's joins from `state` as it is now. A new object each
 * call, nothing kept, so it is current with every change of roads or
 * buildings before it.
 */
export function buildTrafficZones(state: SimState): TrafficZones {
  return buildTrafficZonesFrom(state.roads, zoneLotsOf(state));
}

/**
 * Every zone's joins from road and building arrays alone: what the
 * assignment job runs in its work, on what it copied on its start tick.
 */
export function buildTrafficZonesFrom(net: ZoneRoads, lots: ZoneLots): TrafficZones {

  // The nodes that can join, filed by the zone they are in, ascending id.
  const limit = net.nodeFlags.length;
  const filed = fileJoinNodes(net);
  const { nodeZone, inFirst, inZone } = filed;

  // Each building's zone, and each zone's buildings and the sum of their centres, in id order.
  const { x: lotX, z: lotZ, placed } = lots;
  const buildingZone = new Int32Array(placed.length).fill(NO_ZONE);
  const buildings = new Int32Array(TRAFFIC_ZONES);
  const sumX = new Float64Array(TRAFFIC_ZONES);
  const sumZ = new Float64Array(TRAFFIC_ZONES);
  for (let id = 0; id < placed.length; id++) {
    if (placed[id] !== 1) continue;
    const x = lotX[id] ?? 0;
    const z = lotZ[id] ?? 0;
    const zone = trafficZoneAt(x, z);
    buildingZone[id] = zone;
    buildings[zone] = (buildings[zone] ?? 0) + 1;
    sumX[zone] = (sumX[zone] ?? 0) + x;
    sumZ[zone] = (sumZ[zone] ?? 0) + z;
  }

  // Centres, and the nearest node for a zone with buildings and no node inside.
  const centreX = new Float64Array(TRAFFIC_ZONES);
  const centreZ = new Float64Array(TRAFFIC_ZONES);
  const outside = new Uint8Array(TRAFFIC_ZONES);
  const nearest = new Int32Array(TRAFFIC_ZONES).fill(NONE);
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (let zone = 0; zone < TRAFFIC_ZONES; zone++) {
    const count = buildings[zone] ?? 0;
    const lo = inFirst[zone] ?? 0;
    const hi = inFirst[zone + 1] ?? 0;
    if (count > 0) {
      centreX[zone] = (sumX[zone] ?? 0) / count;
      centreZ[zone] = (sumZ[zone] ?? 0) / count;
    } else if (hi > lo) {
      let x = 0;
      let z = 0;
      for (let k = lo; k < hi; k++) {
        const node = inZone[k] ?? 0;
        x += net.nodeX[node] ?? 0;
        z += net.nodeZ[node] ?? 0;
      }
      centreX[zone] = x / (hi - lo);
      centreZ[zone] = z / (hi - lo);
    }
    let joins = hi - lo;
    if (joins === 0 && count > 0) {
      const node = nearestJoinNode(net, filed, centreX[zone] ?? 0, centreZ[zone] ?? 0);
      if (node !== NONE) {
        nearest[zone] = node;
        outside[zone] = 1;
        joins = 1;
      }
    }
    first[zone + 1] = (first[zone] ?? 0) + joins;
  }

  const total = first[TRAFFIC_ZONES] ?? 0;
  const node = new Int32Array(total);
  const weight = new Int32Array(total);
  const startSeconds = new Float64Array(total);
  // By node: its place in `node`, for the weights.
  const joinAt = new Int32Array(limit).fill(NONE);
  for (let zone = 0; zone < TRAFFIC_ZONES; zone++) {
    const at = first[zone] ?? 0;
    if (outside[zone] === 1) {
      node[at] = nearest[zone] ?? NONE;
      weight[at] = buildings[zone] ?? 0;
    } else {
      const lo = inFirst[zone] ?? 0;
      for (let k = lo; k < (inFirst[zone + 1] ?? 0); k++) {
        const n = inZone[k] ?? NONE;
        node[at + k - lo] = n;
        joinAt[n] = at + k - lo;
      }
    }
    for (let k = at; k < (first[zone + 1] ?? 0); k++) {
      const n = node[k] ?? 0;
      const dx = (net.nodeX[n] ?? 0) - (centreX[zone] ?? 0);
      const dz = (net.nodeZ[n] ?? 0) - (centreZ[zone] ?? 0);
      startSeconds[k] = Math.sqrt(dx * dx + dz * dz) * STREET_SECONDS_PER_METRE;
    }
  }

  // Weights: each building once, at the nearer end of the segment it
  // fronts that joins its zone, else at its zone's join nearest its lot.
  for (let id = 0; id < buildingZone.length; id++) {
    const zone = buildingZone[id] ?? NO_ZONE;
    if (zone === NO_ZONE || outside[zone] === 1) continue;
    const x = lotX[id] ?? 0;
    const z = lotZ[id] ?? 0;
    const seg = lots.firstSeg[id] ?? 0;
    let best = NONE;
    let bestD2 = Infinity;
    // The street's two ends, then, where neither joins the zone, every join of the zone.
    const ends = 2;
    const lo = inFirst[zone] ?? 0;
    const hi = inFirst[zone + 1] ?? 0;
    for (let k = 0; k < ends + hi - lo; k++) {
      if (k === ends && best !== NONE) break;
      const n = k === 0 ? (net.segA[seg] ?? NONE) : k === 1 ? (net.segB[seg] ?? NONE) : (inZone[lo + k - ends] ?? NONE);
      if (n === NONE || (nodeZone[n] ?? NO_ZONE) !== zone) continue;
      const dx = (net.nodeX[n] ?? 0) - x;
      const dz = (net.nodeZ[n] ?? 0) - z;
      const d = dx * dx + dz * dz;
      if (d < bestD2 || (d === bestD2 && n < best)) {
        best = n;
        bestD2 = d;
      }
    }
    const k = best === NONE ? NONE : (joinAt[best] ?? NONE);
    if (k !== NONE) weight[k] = (weight[k] ?? 0) + 1;
  }

  return { buildingZone, buildings, centreX, centreZ, outside, first, node, weight, startSeconds };
}
