// Junction delay that grows with load (M5.7-11, #953, PRD "Traffic that
// settles and queues").
//
// A junction's delay is its type's seconds (roads/junctions.ts) times a
// factor that rises with the load entering it, by its type's curve in
// `loadFactor` in traffic.json (M5.7-20): points joined by straight lines, 1 at no load and flat past
// the last point.
//
// The load entering a junction in a period is the cars' worth on every
// direction of its road segments that drives into it, over what those
// directions can carry in the period: their volume over capacity, weighted
// by capacity, which is the sum of the volumes over the sum of the
// capacities. Not the fullest of them: a signal shares its green between
// its approaches, so a busy cross road holds up the main road too, and the
// fullest approach alone would let one jammed side street price a whole
// avenue's junction, and flip the price from one approach to another as
// their loads cross. The weighted mean moves smoothly with every approach,
// and a priority junction's or a merge's main road, which carries most of
// the capacity, sets most of it.
//
// At a junction with a main road (M6-25, roads/main-road.ts) the main road's
// cars pay nothing and the delay is what a car from one of the other roads
// waits. It waits for gaps in the main road's traffic, so the load there is
// the main road's cars an hour, however wide it is, with the yielding roads'
// own (`mainRoadLoad`).
//
// The assignment job works the factor out for each node and period it
// routes, from the blended volumes it leaves (assign.ts), and it lands with
// the job's last part in `TrafficState.junctionFactor`. The next job routes
// on it, and the travel table reads the morning's. The factor the pass
// routed on is kept beside it in `routedFactor`, for the routes the last
// pass gave (routes.ts).
//
// A junction the player has switched between lights and yield signs (M5.7-20)
// gets its factor from the volumes in state, at the switch and at every
// landing after it (`refactorJunctions`): a job in flight when the player
// switched it worked its factor out by the other type's curve.
//
// Only add, subtract, multiply, divide and compare (CLAUDE.md rule 6), in
// segment id order, so every machine gets the same factor to the bit.

import { NETWORK_ROAD, NODE_MAIN_ROAD, NONE, SEG_ALIVE, isNode, nextSegmentAt, nodeIdLimit } from "../roads/network";
import { roadTypeOf, roadTypesOf, type HasRoadTypes } from "../roads/types";
import { JUNCTION_TYPES, PERIODS, TRAFFIC_BALANCE } from "./balance";
import { BACKWARD, FORWARD, TRAFFIC_PERIODS, directionLanes, trafficCapacity, trafficHolds, trafficVolume, type TrafficState } from "./traffic";
import { canSwitch, junctionDelaySeconds, junctionTypeOf, mainRoadAt, type JunctionChoice } from "../roads/junctions";
import { mainRoadsAt, type MainRoad } from "../roads/main-road";
import type { SimState } from "../state";
import type { RoadNetwork } from "../roads/network";
import type { JunctionType } from "./balance";

/**
 * The factor on the seconds of a junction of type `type` at `load`, its
 * volume over capacity entering it: 1 for none, and otherwise its curve's points joined by straight lines, 1 at no load and
 * the last point's factor past it. Read from the balance on each call, so a
 * test may change it.
 */
export function loadFactor(type: JunctionType, load: number): number {
  if (type === "none") return 1;
  const { loads, factors } = TRAFFIC_BALANCE.junctions.loadFactor[type];
  if (!(load > 0)) return factors[0] ?? 1;
  for (let i = 1; i < loads.length; i++) {
    const hi = loads[i] as number;
    if (load > hi) continue;
    const lo = loads[i - 1] as number;
    const from = factors[i - 1] as number;
    return from + ((factors[i] as number) - from) * ((load - lo) / (hi - lo));
  }
  return factors[factors.length - 1] ?? 1;
}

/** The roads a junction's load reads: the network or the job's copy of it. */
export type JunctionRoads = HasRoadTypes & {
  readonly nodeFlags: ArrayLike<number>;
  readonly segFlags: ArrayLike<number>;
  readonly segNetwork: ArrayLike<number>;
  readonly segA: ArrayLike<number>;
  readonly segB: ArrayLike<number>;
  readonly segType: ArrayLike<number>;
};

/**
 * By node of `roads`: the volume over capacity entering it in period
 * `period`, the cars' worth `volumeOf(seg, dir)` gives each direction of a
 * live road segment that drives into the node, A to B into B and B to A
 * into A, summed over the capacity of those directions in the period. 0 at
 * a node nothing drives into.
 */
export function junctionLoads(roads: JunctionRoads, period: number, volumeOf: (seg: number, dir: number) => number): Float64Array {
  const nodes = roads.nodeFlags.length;
  const types = roadTypesOf(roads);
  const hours = TRAFFIC_BALANCE.periods.hours[PERIODS[period] ?? "morningPeak"];
  // By type and direction: vehicles an hour.
  const perHour = Float64Array.from({ length: 2 * types.length }, (_, k) => {
    const t = types[k >> 1];
    return t ? directionLanes(t, k & 1) * t.capacityPerLane : 0;
  });
  const volume = new Float64Array(nodes);
  const capacity = new Float64Array(nodes);
  const { segFlags, segNetwork, segA, segB, segType } = roads;
  for (let seg = 0; seg < segFlags.length; seg++) {
    if (((segFlags[seg] as number) & SEG_ALIVE) === 0 || segNetwork[seg] !== NETWORK_ROAD) continue;
    const type = segType[seg] as number;
    const forward = perHour[2 * type + FORWARD] ?? 0;
    if (forward > 0) {
      const b = segB[seg] as number;
      volume[b] = (volume[b] as number) + volumeOf(seg, FORWARD);
      capacity[b] = (capacity[b] as number) + forward;
    }
    const backward = perHour[2 * type + BACKWARD] ?? 0;
    if (backward > 0) {
      const a = segA[seg] as number;
      volume[a] = (volume[a] as number) + volumeOf(seg, BACKWARD);
      capacity[a] = (capacity[a] as number) + backward;
    }
  }
  const load = new Float64Array(nodes);
  for (let node = 0; node < nodes; node++) {
    const c = (capacity[node] as number) * hours;
    load[node] = c > 0 ? (volume[node] as number) / c : 0;
  }
  return load;
}

/**
 * Writes the factor at each node of `roads` in period `period` into
 * `into`, at `node * stride + offset`: `loadFactor` of `junctionLoads`, by
 * the node's type in `types`, its place in JUNCTION_TYPES. A main road's
 * junctions take `mainRoadLoad` instead (M6-25); `roads` holds the node lists
 * it walks, as the network and the job's copy both do.
 */
export function writeJunctionFactors(roads: JunctionRoads, types: Uint8Array, period: number, volumeOf: (seg: number, dir: number) => number, into: Float64Array, stride: number, offset: number): void {
  const load = junctionLoads(roads, period, volumeOf);
  for (let node = 0; node < load.length; node++) {
    const type = JUNCTION_TYPES[types[node] ?? 0] ?? "none";
    const net = roads as unknown as RoadNetwork;
    const at = type === "mainRoad" ? mainRoadLoad(net, node, mainRoadAt(net, node) ?? NO_MAIN, period, volumeOf) : (load[node] as number);
    into[node * stride + offset] = loadFactor(type, at);
  }
}

/** Stands for no main road. */
const NO_MAIN: MainRoad = [NONE, NONE];

/**
 * The load on the junction at `node` with the main road `main` (M6-25), as
 * its yielding roads feel it: the main road's cars an hour into it, plus
 * `sideWeight` times the cars an hour in each lane the others drive in on,
 * over `carsPerHour`. `volumeOf` gives a segment's cars' worth in the period
 * each way, null for one with no figures, which counts for nothing.
 */
export function mainRoadLoad(net: RoadNetwork, node: number, main: MainRoad, period: number, volumeOf: (seg: number, dir: number) => number | null): number {
  const { carsPerHour, sideWeight } = TRAFFIC_BALANCE.junctions.mainRoad;
  const hours = TRAFFIC_BALANCE.periods.hours[PERIODS[period] ?? "morningPeak"];
  let onMain = 0;
  let onSide = 0;
  let sideLanes = 0;
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
    if (net.segNetwork[seg] !== NETWORK_ROAD) continue;
    const dir = net.segB[seg] === node ? FORWARD : BACKWARD;
    const type = roadTypeOf(net, net.segType[seg] ?? 0);
    const lanes = type ? directionLanes(type, dir) : 0;
    const cars = lanes > 0 ? volumeOf(seg, dir) : null;
    if (cars === null) continue;
    if (main.includes(seg)) onMain += cars;
    else {
      onSide += cars;
      sideLanes += lanes;
    }
  }
  return (onMain + (sideLanes > 0 ? (sideWeight.value * onSide) / sideLanes : 0)) / (hours * carsPerHour.value);
}

/**
 * Steps a factor of 1 is split into where state keeps it: a factor is kept
 * as the whole steps it is over 1, to the nearest, in 16 bits, so up to
 * almost 65 (`packFactor`). A step is a 1,024th, about a 70th of a second on
 * a 15 s signal: far under the route step of an eighth of a second (#477).
 * It was a 4,096th until snapshot version 60, when yield signs' curve went
 * past the 17 that holds (M5.7-20).
 */
export const FACTOR_STEPS = 1024;

/** The most a kept factor can be over 1, in steps. */
const MOST_STEPS = 0xffff;

/** `factor` as state keeps it: the whole steps over 1, to the nearest, half a step up, 0 for 1 or under and at most 16 bits. */
export function packFactor(factor: number): number {
  const steps = Math.floor((factor - 1) * FACTOR_STEPS + 0.5);
  return steps < 0 ? 0 : steps > MOST_STEPS ? MOST_STEPS : steps;
}

/**
 * The factor at node `node` in `factors`, kept in steps (`packFactor`) by
 * node with `stride` figures each and this one at `offset`: 1 past its end,
 * for a node made since it was worked out, and in an empty one, a city's
 * before any job worked it out. Exact: a step is a power of two.
 */
export function factorAt(factors: Uint16Array, node: number, stride: number, offset: number): number {
  const i = node * stride + offset;
  return i < factors.length ? 1 + (factors[i] as number) / FACTOR_STEPS : 1;
}

/**
 * Adds to each edge of `basis`, by edge `2 * seg + dir` as the travel table
 * reads it (travel-times.ts), the seconds the load adds to the junction it
 * enters: its no-load `delay` times the factor less one. Live road segments
 * only. A main road's junction has a `delay` of 0 here: `addMainRoads` adds
 * its delay to the roads that yield. A copy of the morning's times plus this is what the table's edges
 * cost: the congested time, plus the delay at no load the table adds itself,
 * plus this.
 */
export function addJunctionLoad(
  basis: Float32Array,
  roads: Pick<JunctionRoads, "segFlags" | "segNetwork" | "segA" | "segB">,
  delay: Float64Array,
  factors: Uint16Array,
  stride: number,
  offset: number,
): void {
  if (factors.length === 0) return;
  // By node, what the load adds there, once; then two reads a segment. Read
  // a segment at a time, the factors took about 0.7 ms on the 500,000 city,
  // on every road command's step.
  const nodes = Math.min(delay.length, Math.floor(factors.length / stride));
  const adds = new Float64Array(nodes);
  let any = false;
  for (let node = 0; node < nodes; node++) {
    const steps = factors[node * stride + offset] as number;
    const atNoLoad = delay[node] as number;
    if (steps === 0 || atNoLoad === 0) continue;
    adds[node] = atNoLoad * (steps / FACTOR_STEPS);
    any = true;
  }
  if (!any) return;
  const { segFlags, segNetwork, segA, segB } = roads;
  const segs = Math.min(segFlags.length, basis.length >> 1);
  const alive = SEG_ALIVE;
  const road = NETWORK_ROAD;
  for (let seg = 0; seg < segs; seg++) {
    if (((segFlags[seg] as number) & alive) === 0 || segNetwork[seg] !== road) continue;
    const b = segB[seg] as number;
    if (b < nodes) {
      const add = adds[b] as number;
      if (add > 0) basis[2 * seg] = (basis[2 * seg] as number) + add;
    }
    const a = segA[seg] as number;
    if (a < nodes) {
      const add = adds[a] as number;
      if (add > 0) basis[2 * seg + 1] = (basis[2 * seg + 1] as number) + add;
    }
  }
}

/**
 * Adds to each edge of `basis` into a junction with a main road (M6-25) from
 * a road that yields the whole delay there, no-load seconds and all, at the
 * node's factor in `factors`; the main road's edges take nothing. The travel
 * table reads every other junction's no-load delay by node, one figure for
 * every way in (travel-times.ts), so these stand at 0 there and come in here.
 * The nodes whose flags name a main road are few, and only they are walked.
 */
export function addMainRoads(basis: Float32Array, net: RoadNetwork, factors: Uint16Array, stride: number, offset: number): void {
  const flat = junctionDelaySeconds("mainRoad");
  const { nodeFlags } = net;
  const mainRoad = NODE_MAIN_ROAD;
  for (let node = 0; node < nodeFlags.length; node++) {
    if (((nodeFlags[node] as number) & mainRoad) === 0) continue;
    const main = mainRoadAt(net, node);
    if (main === null) continue;
    const seconds = flat * factorAt(factors, node, stride, offset);
    for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
      if (net.segNetwork[seg] !== NETWORK_ROAD || main.includes(seg)) continue;
      const edge = 2 * seg + (net.segB[seg] === node ? 0 : 1);
      if (edge < basis.length) basis[edge] = (basis[edge] as number) + seconds;
    }
  }
}

/** A junction's delay in a period, as the next day's routing prices it (M5.7-11): its type's flat seconds, the factor its load gives, and the two multiplied. With a main road, a car from a road that yields pays it and the main road's do not (M6-25). */
export interface JunctionDelay {
  type: Exclude<JunctionType, "none">;
  flat: number;
  factor: number;
  seconds: number;
}

/**
 * The delay at `node` in `period`, for a readout, or null where the node is
 * no junction. The factor is the one the last landing left, 1 before any.
 */
export function junctionDelayAt(state: { roads: RoadNetwork; traffic: Pick<TrafficState, "junctionFactor"> }, node: number, period: number): JunctionDelay | null {
  if (!isNode(state.roads, node)) return null;
  const type = junctionTypeOf(state.roads, node);
  if (type === "none") return null;
  const flat = junctionDelaySeconds(type);
  const factor = factorAt(state.traffic.junctionFactor, node, TRAFFIC_PERIODS, period);
  return { type, flat, factor, seconds: flat * factor };
}

/**
 * The load entering the junction at `node` in `period`, from the volumes in
 * state: `junctionLoads` for one node. A road with no figures of its own,
 * changed since they were worked out, counts for nothing on either side.
 */
export function junctionLoadAt(state: Readonly<Pick<SimState, "roads" | "traffic">>, node: number, period: number): number {
  return junctionLoadOf(state.roads, node, period, volumesIn(state, period));
}

/** The volumes in state in `period`, by segment and direction, null for a segment with no figures. */
function volumesIn(state: Readonly<Pick<SimState, "roads" | "traffic">>, period: number): (seg: number, dir: number) => number | null {
  return (seg, dir) => (trafficHolds(state.traffic, seg) ? trafficVolume(state as SimState, seg, period, dir) : null);
}

/**
 * The factor on the delay of the junction at `node` in `period`, by the type
 * it has now, over the volumes `volumeOf` gives a segment each way.
 */
export function junctionFactorOf(net: RoadNetwork, node: number, period: number, volumeOf: (seg: number, dir: number) => number | null): number {
  const type = junctionTypeOf(net, node);
  const main = type === "mainRoad" ? mainRoadAt(net, node) : null;
  return loadFactor(type, main ? mainRoadLoad(net, node, main, period, volumeOf) : junctionLoadOf(net, node, period, volumeOf));
}

/** `junctionLoadAt` over the volumes `volumeOf` gives a segment each way, null for one with no figures. */
export function junctionLoadOf(net: RoadNetwork, node: number, period: number, volumeOf: (seg: number, dir: number) => number | null): number {
  let volume = 0;
  let capacity = 0;
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
    if (net.segNetwork[seg] !== NETWORK_ROAD) continue;
    const dir = net.segB[seg] === node ? FORWARD : BACKWARD;
    const cars = volumeOf(seg, dir);
    if (cars === null) continue;
    const room = trafficCapacity(net, seg, period, dir);
    if (room === 0) continue;
    volume += cars;
    capacity += room;
  }
  return capacity > 0 ? volume / capacity : 0;
}

/**
 * Works out both factors of the junctions `nodes` again from the volumes in
 * state, by the types they have now, in every period (M5.7-20). In new
 * arrays, since a host may still hold the old ones to find what changed.
 * With `routed` false the factors the last pass routed on stay, as at a
 * landing, whose pass did route on them.
 */
export function refactorJunctions(state: SimState, nodes: readonly number[], routed = true): void {
  if (nodes.length === 0) return;
  const { traffic } = state;
  const size = Math.max(traffic.junctionFactor.length, nodeIdLimit(state.roads) * TRAFFIC_PERIODS);
  const junctionFactor = new Uint16Array(size);
  const routedFactor = new Uint16Array(size);
  junctionFactor.set(traffic.junctionFactor);
  routedFactor.set(traffic.routedFactor);
  for (const node of nodes) {
    for (let p = 0; p < TRAFFIC_PERIODS; p++) {
      const i = node * TRAFFIC_PERIODS + p;
      junctionFactor[i] = packFactor(junctionFactorOf(state.roads, node, p, volumesIn(state, p)));
      if (routed) routedFactor[i] = junctionFactor[i] as number;
    }
  }
  state.traffic = { ...traffic, junctionFactor, routedFactor };
}

/** What a main road costs at a junction (M6-25), at the traffic it carries now. */
export interface MainRoadCost {
  /** The two segments it runs along. */
  road: MainRoad;
  /** Seconds a car from a road that yields waits. The main road's cars wait for nothing. */
  side: number;
  /** Seconds a car, over every car that drives in; over the roads that bring traffic in, each alike, where no car has. */
  average: number;
}

/** What a junction the player can switch has now, and the seconds each choice costs a car there: with a main road, the average car. */
export interface JunctionSwitch {
  type: JunctionChoice;
  seconds: Record<JunctionChoice, number>;
  /** The main road it has, or null. */
  main: MainRoad | null;
  /** Every main road it could have, the one to offer first at the front (`mainRoadsAt`). Empty where traffic cannot run through. */
  mains: MainRoadCost[];
}

/** Every choice at the junction at `node` in `period`, at the traffic it carries now, or null where the player cannot switch it. */
export function junctionSwitchAt(state: Readonly<Pick<SimState, "roads" | "traffic">>, node: number, period: number): JunctionSwitch | null {
  const net = state.roads;
  const type = junctionTypeOf(net, node);
  if (!canSwitch(type)) return null;
  const volumeOf = volumesIn(state, period);
  const load = junctionLoadOf(net, node, period, volumeOf);
  const at = (choice: JunctionChoice): number => junctionDelaySeconds(choice) * loadFactor(choice, load);
  const into = (seg: number, p: number): number => (trafficHolds(state.traffic, seg) ? trafficVolume(state as SimState, seg, p, net.segB[seg] === node ? FORWARD : BACKWARD) : 0);
  // The busier road is offered first by its whole day, so the offer does not move with the period shown.
  const day = (seg: number): number => {
    let cars = 0;
    for (let p = 0; p < TRAFFIC_PERIODS; p++) cars += into(seg, p);
    return cars;
  };
  const mains = mainRoadsAt(net, node, day).map((road): MainRoadCost => {
    const side = junctionDelaySeconds("mainRoad") * loadFactor("mainRoad", mainRoadLoad(net, node, road, period, volumeOf));
    let all = 0;
    let yielding = 0;
    let ways = 0;
    let yieldingWays = 0;
    for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
      if (net.segNetwork[seg] !== NETWORK_ROAD) continue;
      const type = roadTypeOf(net, net.segType[seg] ?? 0);
      if (!type || directionLanes(type, net.segB[seg] === node ? FORWARD : BACKWARD) === 0) continue;
      const cars = into(seg, period);
      all += cars;
      ways++;
      if (road.includes(seg)) continue;
      yielding += cars;
      yieldingWays++;
    }
    return { road, side, average: all > 0 ? (side * yielding) / all : ways > 0 ? (side * yieldingWays) / ways : 0 };
  });
  const main = mainRoadAt(net, node);
  const shown = main ? mains.find((m) => m.road[0] === main[0] && m.road[1] === main[1]) : mains[0];
  return { type, seconds: { signals: at("signals"), priority: at("priority"), mainRoad: shown?.average ?? 0 }, main, mains };
}
