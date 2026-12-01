// Assignment (M5-13, PRD "Assignment"): the trips load onto the roads as
// flows, and each road segment gets a volume and a congested time in each
// period, once a game day.
//
// A background job (jobs/jobs.ts, M5-11). On its start tick `input` copies
// the trips' input (trips.ts), the node lists the search walks, and the
// volumes and times in state as they hold for each segment (traffic.ts).
// `run` builds the traffic zones and the trip table from that copy, then
// for each period:
//
// 1. routes each origin zone with trips, one search started from all its
//    joining nodes at once, each at its start time (zones.ts), on the
//    congested graph: a road edge costs the segment's time in state plus
//    the delay of the junction it enters (roads/junctions.ts), to the
//    nearest `routeStepSeconds`, an eighth of a second: a difference in
//    congestion smaller than that never moves a route, which a fixed blend
//    share would otherwise flip between near-equal routes every day. The search
//    runs until every node its destinations can arrive at is settled.
//    A destination zone is reached at the join where the drive to it plus
//    the join's start time is least, the lower node on a tie; an outside
//    connection at its node;
// 2. puts each pair's cars, commutes, shopping and freight together, on
//    every segment of its route: an all-or-nothing pass. The routes from
//    one origin form a tree, so the cars are carried back up it from each
//    destination's node, in whole thousandths of a car, and sum exactly in
//    any order. A trip inside one zone goes on the zone's own streets,
//    those of a joining type on the ground at its joining nodes, shared
//    out by length. A pair no route joins (a one-way the wrong way: the
//    trips count a road joined both ways) puts its cars nowhere;
// 3. blends the pass into the volumes the city has, new = old + share x
//    (pass - old), with `blendShare` from traffic.json, the freight part
//    apart; then each segment's time is the BPR curve on the blended
//    volume, t = t0 x (1 + alpha x (v/c)^4), the fourth power as two
//    multiplications and c the segment's capacity over the period's hours.
//
// `apply` writes the output on the land tick to every segment no command
// touched since the job started (traffic.ts), and the rest read as empty
// at free-flow time until the next job.
//
// The search breaks every tie by id as M1's does (routing.ts): of two
// nodes at the same time the lower is settled first, and of two ways into
// a node at the same time the one over the lower segment wins. So the
// route, and with it the output, never depends on the machine or on where
// the job ran. Exact arithmetic only (CLAUDE.md rule 6).

import { ROAD_TYPES } from "../roads/balance";
import { junctionDelaySeconds, junctionTypeOf } from "../roads/junctions";
import { LEVEL_GROUND, NETWORK_ROAD, NODE_ALIVE, NONE, SEG_ALIVE, SEG_FIXED, nodeIdLimit, segmentIdLimit, type RoadNetwork } from "../roads/network";
import { freeFlowTime } from "../roads/routing";
import type { SimState } from "../state";
import TIME from "../../balance/time.json" with { type: "json" };
import type { BackgroundJobKind, JobData } from "../jobs/jobs";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { TRAFFIC_PERIODS, isRoadSegment, trafficFreight, trafficTime, trafficVolume } from "./traffic";
import { CAR_UNITS, OUTSIDE_DESTINATION, TRIP_CLASSES, tripZonesOf, tripsInput, tripsOf, type ClassTrips, type TripTable, type TripsInput } from "./trips";
import { TRAFFIC_ZONES, type TrafficZones } from "./zones";

const P = TRAFFIC_PERIODS;

/** What the job copies out of state on its start tick. */
export interface AssignmentInput extends TripsInput {
  /** The node lists the search walks (roads/network.ts). */
  nodeFirstSeg: Int32Array;
  segNextA: Int32Array;
  segNextB: Int32Array;
  segLength: Float64Array;
  /** By segment and period: the volume, its freight part and the time as they hold now (traffic.ts), 0 for a segment that is not a live road. */
  volume: Float64Array;
  freight: Float64Array;
  time: Float64Array;
  /** The start tick. */
  start: Float64Array;
}

/**
 * The roads a search walks and prices: the job's copy, or a network itself
 * with its outside connections (routes.ts, #489).
 */
export type RouteGraph = Pick<AssignmentInput, "nodeFlags" | "segA" | "segB" | "segType" | "segNetwork" | "segFlags" | "nodeFirstSeg" | "segNextA" | "segNextB" | "connections">;

/** What the job gives: by segment and period, for every segment id when it started. */
export interface AssignmentOutput extends JobData {
  /** The start tick, for `apply` to tell which segments changed since. */
  start: Float64Array;
  volume: Float64Array;
  freight: Float64Array;
  time: Float64Array;
  /** The times the pass routed on: `input.time`. */
  routed: Float64Array;
}

/** Copies what the job reads out of `state` as it is now. Fresh arrays; writes nothing. */
export function assignmentInput(state: SimState): AssignmentInput {
  const net = state.roads;
  const segs = segmentIdLimit(net);
  const volume = new Float64Array(segs * P);
  const freight = new Float64Array(segs * P);
  const time = new Float64Array(segs * P);
  for (let seg = 0; seg < segs; seg++) {
    if (!isRoadSegment(net, seg)) continue;
    for (let p = 0; p < P; p++) {
      volume[seg * P + p] = trafficVolume(state, seg, p);
      freight[seg * P + p] = trafficFreight(state, seg, p);
      time[seg * P + p] = trafficTime(state, seg, p);
    }
  }
  return {
    ...tripsInput(state),
    nodeFirstSeg: net.nodeFirstSeg.slice(0, nodeIdLimit(net)),
    segNextA: net.segNextA.slice(0, segs),
    segNextB: net.segNextB.slice(0, segs),
    segLength: net.segLength.slice(0, segs),
    volume,
    freight,
    time,
    start: Float64Array.of(state.tick),
  };
}

// ---- Rules read from the balance ----

/** By road type: vehicles an hour over all its lanes. */
const CAPACITY_PER_HOUR = Float64Array.from(ROAD_TYPES, (t) => t.lanes * t.capacityPerLane);
/** By road type: whether it runs one way, A to B. */
const ONE_WAY = Uint8Array.from(ROAD_TYPES, (t) => (t.oneWay ? 1 : 0));
/** By road type: whether its ground segments are a zone's own streets. */
const OWN_STREET = Uint8Array.from(ROAD_TYPES, (t) => (TRAFFIC_BALANCE.zones.joinRoadTypes.includes(t.id) ? 1 : 0));
/** Edges are priced to whole steps of this many seconds: 1 over a power of two, so sums of them are exact. */
const ROUTE_STEP = TRAFFIC_BALANCE.assignment.routeStepSeconds.value;
const STEPS_PER_SECOND = 1 / ROUTE_STEP;

/** `seconds` to the nearest route step, half a step up: what the search prices an edge at. At least one step, so no edge is free. */
export function routeSeconds(seconds: number): number {
  const steps = Math.floor(seconds * STEPS_PER_SECOND + 0.5);
  return (steps < 1 ? 1 : steps) * ROUTE_STEP;
}

/** A join's start time to the nearest route step, which may be none. */
function startSeconds(seconds: number): number {
  return Math.floor(seconds * STEPS_PER_SECOND + 0.5) * ROUTE_STEP;
}

/** By period: its hours. */
const HOURS = PERIODS.map((p) => TRAFFIC_BALANCE.periods.hours[p]);

const NO_EDGE = -1;

// ---- The work ----

/** What every period's pass shares: the trips, the zones and the roads. */
export interface AssignmentWork {
  input: AssignmentInput;
  zones: TrafficZones;
  table: TripTable;
  /** By node: the delay of the junction there. */
  delay: Float64Array;
  /** By zone: its own streets are `ownFirst[z]` up to `ownFirst[z + 1]` in `ownSeg`, ascending, each with its share of the zone's length. */
  ownFirst: Int32Array;
  ownSeg: Int32Array;
  ownShare: Float64Array;
  search: ZoneSearch;
  output: AssignmentOutput;
}

/** The trips, the zones, the junction delays and each zone's own streets, from the input. */
export function prepareAssignment(input: AssignmentInput): AssignmentWork {
  const zones = tripZonesOf(input);
  const table = tripsOf(input, zones);
  const nodes = input.nodeFlags.length;
  const segs = input.segFlags.length;
  // The copy has every field the junction rule reads.
  const delay = junctionDelays(input as unknown as RoadNetwork);

  // Each zone's own streets: the live, unfixed ground segments of a joining type at its joins.
  const ownFirst = new Int32Array(TRAFFIC_ZONES + 1);
  const own: number[] = [];
  const share: number[] = [];
  const seen = new Int32Array(segs).fill(NONE);
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    const found: number[] = [];
    for (let k = zones.first[z] ?? 0; k < (zones.first[z + 1] ?? 0); k++) {
      const node = zones.node[k] ?? NONE;
      for (let seg = input.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = input.segA[seg] === node ? (input.segNextA[seg] ?? NONE) : (input.segNextB[seg] ?? NONE)) {
        if (seen[seg] === z || !ownStreet(input, seg)) continue;
        seen[seg] = z;
        found.push(seg);
      }
    }
    found.sort((a, b) => a - b);
    let total = 0;
    for (const seg of found) total += input.segLength[seg] ?? 0;
    for (const seg of found) {
      own.push(seg);
      share.push(total > 0 ? (input.segLength[seg] ?? 0) / total : 0);
    }
    ownFirst[z + 1] = own.length;
  }

  const output: AssignmentOutput = {
    start: input.start.slice(),
    volume: new Float64Array(segs * P),
    freight: new Float64Array(segs * P),
    time: new Float64Array(segs * P),
    routed: input.time.slice(),
  };
  return { input, zones, table, delay, ownFirst, ownSeg: Int32Array.from(own), ownShare: Float64Array.from(share), search: new ZoneSearch(nodes), output };
}

/** By node of `net`: the delay of the junction there, 0 where there is none. */
export function junctionDelays(net: RoadNetwork): Float64Array {
  const nodes = net.nodeFlags.length;
  const delay = new Float64Array(nodes);
  for (let node = 0; node < nodes; node++) if (((net.nodeFlags[node] ?? 0) & NODE_ALIVE) !== 0) delay[node] = junctionDelaySeconds(junctionTypeOf(net, node));
  return delay;
}

function ownStreet(input: AssignmentInput, seg: number): boolean {
  const flags = input.segFlags[seg] ?? 0;
  return (
    (flags & SEG_ALIVE) !== 0 &&
    (flags & SEG_FIXED) === 0 &&
    input.segNetwork[seg] === NETWORK_ROAD &&
    OWN_STREET[input.segType[seg] ?? 0] === 1 &&
    input.segLevelA[seg] === LEVEL_GROUND &&
    input.segLevelB[seg] === LEVEL_GROUND
  );
}

/**
 * By edge, `2 * seg` from A to B and `2 * seg + 1` back: the congested cost
 * in period `period`, the segment's time and the delay of the junction the
 * edge enters to the nearest route step, or NO_EDGE.
 */
export function congestedEdges(work: AssignmentWork, period: number): Float64Array {
  return routeEdges(work.input, work.input.time, work.delay, period);
}

/**
 * `congestedEdges` on any roads: `time` holds each segment's seconds by
 * segment and period, `delay` each node's junction delay.
 */
export function routeEdges(graph: RouteGraph, time: Float64Array, delay: Float64Array, period: number): Float64Array {
  const segs = graph.segFlags.length;
  const edge = new Float64Array(2 * segs).fill(NO_EDGE);
  for (let seg = 0; seg < segs; seg++) {
    if (((graph.segFlags[seg] ?? 0) & SEG_ALIVE) === 0 || graph.segNetwork[seg] !== NETWORK_ROAD) continue;
    const t = time[seg * P + period] ?? 0;
    edge[2 * seg] = routeSeconds(t + (delay[graph.segB[seg] ?? 0] ?? 0));
    if (ONE_WAY[graph.segType[seg] ?? 0] !== 1) edge[2 * seg + 1] = routeSeconds(t + (delay[graph.segA[seg] ?? 0] ?? 0));
  }
  return edge;
}

/** Adds `trips`' row for `origin` into `into`: thousandths of a car in `period` by destination. */
function rowOf(trips: ClassTrips, origin: number, period: number, into: Map<number, number>): void {
  for (let i = trips.first[origin] ?? 0; i < (trips.first[origin + 1] ?? 0); i++) {
    const cars = trips.cars[i * P + period] ?? 0;
    if (cars === 0) continue;
    const to = trips.to[i] ?? 0;
    into.set(to, (into.get(to) ?? 0) + cars);
  }
}

/**
 * Each origin zone with trips in `period`, in ascending order, routed on
 * `edge`: `visit` gets the origin, its cars and its freight by destination
 * in thousandths of a car, and its destinations ascending when any lies
 * outside the zone, in which case `work.search` holds the routes to them
 * until `visit` returns. Null when every trip stays inside the zone, and no
 * search ran. What the pass loads (`passOf`) and what a query asks of it
 * (routes.ts, #489) walk the same origins, the same way.
 */
export function routeOrigins(
  work: AssignmentWork,
  period: number,
  edge: Float64Array,
  visit: (origin: number, cars: ReadonlyMap<number, number>, freight: ReadonlyMap<number, number>, dests: readonly number[] | null) => void,
): void {
  const { input, zones, table, search } = work;
  const all = new Map<number, number>();
  const cargo = new Map<number, number>();
  for (let o = 0; o < TRAFFIC_ZONES; o++) {
    all.clear();
    cargo.clear();
    for (const c of TRIP_CLASSES) rowOf(table[c], o, period, all);
    rowOf(table.freight, o, period, cargo);
    if (all.size === 0) continue;
    if (all.size === 1 && all.has(o)) {
      visit(o, all, cargo, null);
      continue;
    }
    const dests = [...all.keys()].sort((a, b) => a - b);
    search.run(input, edge, zones, o, dests);
    visit(o, all, cargo, dests);
  }
}

/** One period's all-or-nothing pass, before the blend: by segment, thousandths of a car, and of them freight. Whole numbers on routes, shares of them on a zone's own streets. */
export function passOf(work: AssignmentWork, period: number): { cars: Float64Array; freight: Float64Array } {
  const { input, zones, search } = work;
  const segs = input.segFlags.length;
  const pass = new Float64Array(segs);
  const passFreight = new Float64Array(segs);
  routeOrigins(work, period, congestedEdges(work, period), (o, all, cargo, dests) => {
    // A trip inside the zone goes on its own streets.
    const inside = all.get(o) ?? 0;
    if (inside > 0) {
      const insideFreight = cargo.get(o) ?? 0;
      for (let k = work.ownFirst[o] ?? 0; k < (work.ownFirst[o + 1] ?? 0); k++) {
        const seg = work.ownSeg[k] ?? 0;
        const s = work.ownShare[k] ?? 0;
        pass[seg] = (pass[seg] ?? 0) + inside * s;
        passFreight[seg] = (passFreight[seg] ?? 0) + insideFreight * s;
      }
    }
    if (dests === null) return;
    for (const d of dests) {
      if (d === o) continue;
      const node = arrivalNode(search, zones, input, d);
      if (node === NONE) continue;
      search.load(node, all.get(d) ?? 0, cargo.get(d) ?? 0);
    }
    search.carry(input, pass, passFreight);
  });
  return { cars: pass, freight: passFreight };
}

/**
 * One period's pass: routes and loads every origin's trips, then blends
 * the pass into the volumes and works out the times, into `work.output`.
 * The passes of different periods share nothing but the input.
 */
export function assignPeriod(work: AssignmentWork, period: number): void {
  const { input, output } = work;
  const segs = input.segFlags.length;
  const { cars: pass, freight: passFreight } = passOf(work, period);

  // Blend, then the BPR curve.
  const share = TRAFFIC_BALANCE.assignment.blendShare.value;
  const alpha = TRAFFIC_BALANCE.congestion.alpha;
  const hours = HOURS[period] ?? 0;
  const net = input as unknown as RoadNetwork;
  for (let seg = 0; seg < segs; seg++) {
    if (((input.segFlags[seg] ?? 0) & SEG_ALIVE) === 0 || input.segNetwork[seg] !== NETWORK_ROAD) continue;
    const i = seg * P + period;
    const old = input.volume[i] ?? 0;
    const oldFreight = input.freight[i] ?? 0;
    const v = old + share * ((pass[seg] ?? 0) / CAR_UNITS - old);
    const f = oldFreight + share * ((passFreight[seg] ?? 0) / CAR_UNITS - oldFreight);
    output.volume[i] = v;
    output.freight[i] = f;
    const r = v / ((CAPACITY_PER_HOUR[input.segType[seg] ?? 0] ?? 1) * hours);
    const r2 = r * r;
    output.time[i] = freeFlowTime(net, seg, true) * (1 + alpha * r2 * r2);
  }
}

/** Where destination `d` is reached: an outside connection's node, or the zone's join with the least drive plus start time, the lower node on a tie. NONE when none was reached. */
export function arrivalNode(search: ZoneSearch, zones: TrafficZones, graph: Pick<RouteGraph, "connections">, d: number): number {
  if (d >= OUTSIDE_DESTINATION) {
    const node = graph.connections[d - OUTSIDE_DESTINATION] ?? NONE;
    return node !== NONE && search.reached(node) ? node : NONE;
  }
  let best = NONE;
  let bestTime = Infinity;
  for (let k = zones.first[d] ?? 0; k < (zones.first[d + 1] ?? 0); k++) {
    const node = zones.node[k] ?? NONE;
    if (!search.reached(node)) continue;
    const t = search.timeTo(node) + startSeconds(zones.startSeconds[k] ?? 0);
    if (t < bestTime) {
      best = node;
      bestTime = t;
    }
  }
  return best;
}

/** The whole job's work: every period's pass on one input. A pure function of `input`. */
export function runAssignment(input: AssignmentInput): AssignmentOutput {
  const work = prepareAssignment(input);
  for (let p = 0; p < P; p++) assignPeriod(work, p);
  return work.output;
}

/**
 * Writes `output` into state: the figures of every live road segment no
 * command touched since the job started, and empty figures at free-flow
 * time for the rest (traffic.ts). Every array is new.
 */
export function applyAssignment(state: SimState, output: AssignmentOutput): void {
  const net = state.roads;
  const start = output.start[0] ?? 0;
  const segs = segmentIdLimit(net);
  const had = output.volume.length / P;
  const volume = new Float64Array(segs * P);
  const freight = new Float64Array(segs * P);
  const time = new Float64Array(segs * P);
  const routed = new Float64Array(segs * P);
  const { stamp } = state.traffic;
  for (let seg = 0; seg < segs; seg++) {
    if (!isRoadSegment(net, seg)) continue;
    const kept = seg < had && (seg < stamp.length ? (stamp[seg] ?? 0) : 0) < start && (output.time[seg * P] ?? 0) > 0;
    const t0 = kept ? 0 : freeFlowTime(net, seg, true);
    for (let p = 0; p < P; p++) {
      const i = seg * P + p;
      if (kept) {
        volume[i] = output.volume[i] ?? 0;
        freight[i] = output.freight[i] ?? 0;
        time[i] = output.time[i] ?? 0;
        routed[i] = output.routed[i] ?? 0;
      } else {
        time[i] = t0;
        routed[i] = t0;
      }
    }
  }
  state.traffic = { stamp, from: start, volume, freight, time, routed };
}

const OUTPUT_KEYS = ["start", "volume", "freight", "time", "routed"] as const;

/** Null when `output` is an output this job gives, or what is wrong with it. */
export function checkAssignmentOutput(output: unknown, start?: number): string | null {
  if (typeof output !== "object" || output === null) return "it is not an object";
  const o = output as Record<string, unknown>;
  if (Object.keys(o).length !== OUTPUT_KEYS.length || !OUTPUT_KEYS.every((key) => o[key] instanceof Float64Array)) return "it is not the start tick and four Float64Arrays by segment and period";
  const from = (o["start"] as Float64Array)[0];
  if ((o["start"] as Float64Array).length !== 1 || !Number.isSafeInteger(from) || (from as number) < 0) return "its start tick is not a whole number";
  if (start !== undefined && from !== start) return "its start tick is not its job's";
  const length = (o["volume"] as Float64Array).length;
  if (length % P !== 0) return "its arrays are not whole segments";
  for (const key of ["volume", "freight", "time", "routed"] as const) {
    const array = o[key] as Float64Array;
    if (array.length !== length) return "its arrays differ in length";
    for (const v of array) if (!(v >= 0 && v < Infinity)) return `its ${key} holds a figure that is not a finite number of at least 0`;
  }
  return null;
}

/**
 * Whether the assignment job starts on the tick `state` is at: `startTick`
 * of each game day, while none is in flight, and only while `enabled` is on
 * in traffic.json. It is off until #478 makes the job fit its window.
 */
function assignmentDue(state: SimState): boolean {
  return TRAFFIC_BALANCE.assignment.enabled && state.tick % TIME.ticksPerDay === TRAFFIC_BALANCE.assignment.startTick.value && !state.jobs.flight.some((job) => job.kind === "assignment");
}

/** The assignment job kind. */
export const ASSIGNMENT_JOB: BackgroundJobKind = {
  due: assignmentDue,
  input: assignmentInput,
  started: () => undefined,
  run: (input) => runAssignment(input as AssignmentInput),
  apply: (state, output) => applyAssignment(state, output as AssignmentOutput),
  checkOutput: checkAssignmentOutput,
  landAfterTicks: TRAFFIC_BALANCE.assignment.landAfterTicks.value,
};

// ---- The search ----

/**
 * One search per origin zone, from all its joins at their start times, to
 * every node its destinations arrive at. Dijkstra over a binary heap, with
 * M1's ties (routing.ts). Its arrays are kept from one search to the next
 * and told apart by a search number, so nothing one search leaves changes
 * the next one's answer.
 */
export class ZoneSearch {
  private time: Float64Array;
  private via: Int32Array;
  private stamp: Uint32Array;
  private done: Uint8Array;
  private search = 0;
  private heapTime = new Float64Array(64);
  private heapNode = new Int32Array(64);
  private size = 0;
  /** Nodes in the order they were settled. */
  private order: Int32Array;
  private settled = 0;
  /** By node: whether it is a node this search must settle, and thousandths of a car and of freight to carry from it. */
  private target: Uint32Array;
  private carsAt: Float64Array;
  private freightAt: Float64Array;

  constructor(nodes: number) {
    this.time = new Float64Array(nodes);
    this.via = new Int32Array(nodes);
    this.stamp = new Uint32Array(nodes);
    this.done = new Uint8Array(nodes);
    this.order = new Int32Array(nodes);
    this.target = new Uint32Array(nodes);
    this.carsAt = new Float64Array(nodes);
    this.freightAt = new Float64Array(nodes);
  }

  /** Whether `node` was settled by the last search. */
  reached(node: number): boolean {
    return node >= 0 && this.stamp[node] === this.search && this.done[node] === 1;
  }

  /** Seconds to `node` in the last search, from the zone's centre. */
  timeTo(node: number): number {
    return this.reached(node) ? (this.time[node] ?? Infinity) : Infinity;
  }

  /** The segment the last search reached `node` over, NONE at a start. */
  viaOf(node: number): number {
    return this.reached(node) ? (this.via[node] ?? NONE) : NONE;
  }

  /**
   * Marks in `into`, by node, 1 for every node the last search settled
   * whose route crosses segment `seg`, and 0 for every other node it
   * settled. Nodes it did not settle are left as they were.
   */
  crossings(graph: RouteGraph, seg: number, into: Uint8Array): void {
    // A node is settled after the node its route comes from.
    for (let i = 0; i < this.settled; i++) {
      const node = this.order[i] ?? 0;
      const via = this.via[node] ?? NONE;
      if (via === NONE) {
        into[node] = 0;
        continue;
      }
      const back = (graph.segB[via] === node ? graph.segA[via] : graph.segB[via]) ?? NONE;
      into[node] = via === seg || into[back] === 1 ? 1 : 0;
    }
  }

  /** The last search's route to settled `node`: its nodes from the start join to `node`, and the segment between each two. */
  routeTo(graph: RouteGraph, node: number): { nodes: Int32Array; segments: Int32Array } {
    const nodes: number[] = [node];
    const segments: number[] = [];
    for (let at = node, via = this.viaOf(at); via !== NONE; via = this.viaOf(at)) {
      at = (graph.segB[via] === at ? graph.segA[via] : graph.segB[via]) ?? NONE;
      segments.push(via);
      nodes.push(at);
    }
    return { nodes: Int32Array.from(nodes.reverse()), segments: Int32Array.from(segments.reverse()) };
  }

  /** Searches from zone `origin`'s joins until every node `dests` arrive at is settled, or nothing is left. */
  run(input: RouteGraph, edge: Float64Array, zones: TrafficZones, origin: number, dests: readonly number[]): void {
    this.search = (this.search + 1) >>> 0;
    if (this.search === 0) {
      this.stamp.fill(0);
      this.target.fill(0);
      this.search = 1;
    }
    this.size = 0;
    this.settled = 0;
    // The nodes to settle before stopping.
    let left = 0;
    const mark = (node: number): void => {
      if (node < 0 || this.target[node] === this.search) return;
      this.target[node] = this.search;
      left++;
    };
    for (const d of dests) {
      if (d === origin) continue;
      if (d >= OUTSIDE_DESTINATION) mark(input.connections[d - OUTSIDE_DESTINATION] ?? NONE);
      else for (let k = zones.first[d] ?? 0; k < (zones.first[d + 1] ?? 0); k++) mark(zones.node[k] ?? NONE);
    }
    for (let k = zones.first[origin] ?? 0; k < (zones.first[origin + 1] ?? 0); k++) this.offer(zones.node[k] ?? NONE, startSeconds(zones.startSeconds[k] ?? 0), NONE);
    while (left > 0) {
      const node = this.pop();
      if (node === NONE) break;
      this.order[this.settled++] = node;
      if (this.target[node] === this.search) left--;
      const base = this.time[node] ?? 0;
      for (let seg = input.nodeFirstSeg[node] ?? NONE; seg !== NONE; ) {
        const forward = input.segA[seg] === node;
        const cost = edge[forward ? 2 * seg : 2 * seg + 1] ?? NO_EDGE;
        if (cost !== NO_EDGE) this.offer((forward ? input.segB[seg] : input.segA[seg]) ?? NONE, base + cost, seg);
        seg = (forward ? input.segNextA[seg] : input.segNextB[seg]) ?? NONE;
      }
    }
  }

  /** Puts `cars` thousandths of a car, `freight` of them freight, at `node`, to carry back to the origin. */
  load(node: number, cars: number, freight: number): void {
    this.carsAt[node] = (this.carsAt[node] ?? 0) + cars;
    this.freightAt[node] = (this.freightAt[node] ?? 0) + freight;
  }

  /** Carries every load back up the tree of routes onto the segments it crosses, into `pass` and `passFreight`, and clears it. */
  carry(input: RouteGraph, pass: Float64Array, passFreight: Float64Array): void {
    for (let i = this.settled - 1; i >= 0; i--) {
      const node = this.order[i] ?? 0;
      const cars = this.carsAt[node] ?? 0;
      if (cars === 0) continue;
      const freight = this.freightAt[node] ?? 0;
      this.carsAt[node] = 0;
      this.freightAt[node] = 0;
      const seg = this.via[node] ?? NONE;
      if (seg === NONE) continue;
      pass[seg] = (pass[seg] ?? 0) + cars;
      passFreight[seg] = (passFreight[seg] ?? 0) + freight;
      const back = (input.segB[seg] === node ? input.segA[seg] : input.segB[seg]) ?? NONE;
      this.carsAt[back] = (this.carsAt[back] ?? 0) + cars;
      this.freightAt[back] = (this.freightAt[back] ?? 0) + freight;
    }
  }

  /** Offers `node` reached at `time` over `via` (NONE for a start): the earlier time, then the lower segment, as routing.ts. */
  private offer(node: number, time: number, via: number): void {
    if (node < 0) return;
    if (this.stamp[node] === this.search) {
      if (this.done[node]) return;
      const old = this.time[node] ?? Infinity;
      if (time > old || (time === old && via >= (this.via[node] ?? NONE))) return;
      this.via[node] = via;
      if (time === old) return;
      this.time[node] = time;
    } else {
      this.stamp[node] = this.search;
      this.done[node] = 0;
      this.time[node] = time;
      this.via[node] = via;
    }
    this.push(time, node);
  }

  private push(time: number, node: number): void {
    if (this.size === this.heapTime.length) {
      const t = new Float64Array(this.size * 2);
      t.set(this.heapTime);
      const n = new Int32Array(this.size * 2);
      n.set(this.heapNode);
      this.heapTime = t;
      this.heapNode = n;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pt = this.heapTime[parent] ?? 0;
      const pn = this.heapNode[parent] ?? 0;
      if (!before(time, node, pt, pn)) break;
      this.heapTime[i] = pt;
      this.heapNode[i] = pn;
      i = parent;
    }
    this.heapTime[i] = time;
    this.heapNode[i] = node;
  }

  private pop(): number {
    const ht = this.heapTime;
    const hn = this.heapNode;
    while (this.size > 0) {
      const time = ht[0] ?? 0;
      const node = hn[0] ?? 0;
      const lastTime = ht[--this.size] ?? 0;
      const lastNode = hn[this.size] ?? 0;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= this.size) break;
        const r = l + 1;
        let c = l;
        if (r < this.size && before(ht[r] ?? 0, hn[r] ?? 0, ht[l] ?? 0, hn[l] ?? 0)) c = r;
        if (!before(ht[c] ?? 0, hn[c] ?? 0, lastTime, lastNode)) break;
        ht[i] = ht[c] ?? 0;
        hn[i] = hn[c] ?? 0;
        i = c;
      }
      ht[i] = lastTime;
      hn[i] = lastNode;
      if (this.done[node] || time !== this.time[node]) continue;
      this.done[node] = 1;
      return node;
    }
    return NONE;
  }
}

/** Whether (t1, n1) comes before (t2, n2): earlier time, then lower node id. */
function before(t1: number, n1: number, t2: number, n2: number): boolean {
  return t1 < t2 || (t1 === t2 && n1 < n2);
}
