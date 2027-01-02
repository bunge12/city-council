// The routing graph and the pathfinder: how to get from here to there on
// the network.
//
// The graph has one directed edge per direction per segment. Edge `2 * seg`
// runs from the segment's node A to node B and edge `2 * seg + 1` from B to
// A. A one-way runs from A to B (network.ts), so its B to A edge is missing.
// Each edge holds its travel time in seconds, or NO_EDGE. The time comes
// from an edge cost function kept apart from the search: M1 prices an edge
// at free-flow time, its length over its type's speed, and M5's congested
// graph (junctions.ts) adds the delay of the junction it enters, without
// touching the search.
//
// The graph is derived data (PRD, "Derived data"), cached by network object
// like the spatial index. It is built from the arrays on first use, kept
// current through the observer hooks in network.ts and by `applyRoadDelta`
// on a client's copy, and holds only per-edge numbers, so a graph kept
// current equals one built from scratch.
// Which edges leave a node is read from the network's own lists.
//
// The search is Dijkstra over a binary heap. Every tie breaks by id: the heap
// pops the lower node id of two at the same time, and of two ways into a node
// at the same time the one over the lower segment id wins. So the route never
// depends on the order segments were built in, the order of a node's list, or
// the machine.
//
// Where a highway ramp meets a highway the search keeps to the carriageway
// the ramp joins, and where two highway segments meet it keeps going
// (carriageways.ts). It walks such a node as two: its own id
// for carriageway 0 and its id plus the node id limit for carriageway 1, and
// a way leaves only from the carriageway its segment leaves.
//
// Routes feed later sim modules (M3 commutes), so only exact arithmetic
// (CLAUDE.md rule 6).

import routingBalance from "../../balance/routing.json" with { type: "json" };
import { roadTypeFlags, roadTypeOf, type RoadTypeFlags } from "./types";
import { carriagewaysAt, type NodeCarriageways } from "./carriageways";
import { nearestOnQuad, quadPoint, segmentQuad, subControl } from "./curve";
import {
  NETWORK_PATH,
  NETWORK_RAIL,
  NETWORK_ROAD,
  NONE,
  curveLength,
  isNode,
  isSegment,
  nextSegmentAt,
  nodeIdLimit,
  observeNetwork,
  segmentIdLimit,
  type RoadNetwork,
} from "./network";
import { NETWORKS_ALL, NETWORKS_ROAD, nearestPointOnSegment, roadIndexOf } from "./spatial";
import { DerivedCache } from "../derived-cache";

/** An edge that does not exist: a dead segment, or the wrong way along a one-way. */
export const NO_EDGE = -1;

/**
 * Seconds to travel the whole of segment `seg`, forward from node A to node
 * B or back from B to A. Only called for a live segment and a direction it
 * allows. Must be positive. The free-flow cost depends only on the
 * segment's own fields; the congested cost (junctions.ts) also on the
 * segments at the node the edge enters, so its graph refreshes the edges at
 * both nodes of a segment that changes.
 */
export type EdgeCost = (net: RoadNetwork, seg: number, forward: boolean) => number;

/** Speeds for the networks that have no types yet, from `balance/routing.json`. */
export interface RoutingBalance {
  networkSpeedKmh: Record<"rail" | "path", { speedKmh: number; source: string; placeholder?: boolean }>;
  /** The table of travel times between zones (travel-times.ts). */
  travelTimes: {
    /** Seconds between two buildings in the same zone. */
    sameZoneSeconds: number;
    /** Road nodes a rebuild of the table may settle in a tick, which sets the tick it is ready by. */
    rebuildSettlesPerTick: number;
  };
}

/** Every problem with a routing balance file, or none. */
export function checkRoutingBalance(data: unknown): string[] {
  const errors: string[] = [];
  const speeds = (data as { networkSpeedKmh?: unknown } | null)?.networkSpeedKmh;
  if (typeof speeds !== "object" || speeds === null) return ["networkSpeedKmh is missing"];
  for (const network of ["rail", "path"]) {
    const entry = (speeds as Record<string, unknown>)[network] as Record<string, unknown> | undefined;
    const speed = entry?.["speedKmh"];
    if (typeof speed !== "number" || !Number.isFinite(speed) || speed <= 0) {
      errors.push(`networkSpeedKmh.${network}.speedKmh must be a positive number`);
    }
    if (typeof entry?.["source"] !== "string" || entry["source"] === "") errors.push(`networkSpeedKmh.${network}.source is missing`);
  }
  const travel = (data as { travelTimes?: unknown }).travelTimes as Record<string, unknown> | undefined;
  if (typeof travel !== "object" || travel === null) return [...errors, "travelTimes is missing"];
  const same = travel["sameZoneSeconds"];
  if (!Number.isInteger(same) || (same as number) < 1 || (same as number) > 0xfffe) errors.push("travelTimes.sameZoneSeconds must be a whole number of seconds from 1 to 65534");
  const settles = travel["rebuildSettlesPerTick"];
  if (!Number.isSafeInteger(settles) || (settles as number) < 1) errors.push("travelTimes.rebuildSettlesPerTick must be a positive whole number");
  return errors;
}

const routingProblems = checkRoutingBalance(routingBalance);
if (routingProblems.length > 0) throw new TypeError(`balance/routing.json: ${routingProblems.join("; ")}`);

/** The routing balance file as written. */
export const ROUTING_BALANCE: RoutingBalance = routingBalance;

/** Metres per second in a km/h. Seconds are metres times 3.6 over km/h. */
const KMH_TO_MS = 3.6;

/** Free-flow speed of segment `seg` in km/h: its road type's, or its network's. */
export function freeFlowSpeedKmh(net: RoadNetwork, seg: number): number {
  const network = net.segNetwork[seg] ?? NETWORK_ROAD;
  if (network === NETWORK_RAIL) return ROUTING_BALANCE.networkSpeedKmh.rail.speedKmh;
  if (network === NETWORK_PATH) return ROUTING_BALANCE.networkSpeedKmh.path.speedKmh;
  const type = roadTypeOf(net, net.segType[seg] ?? 0);
  if (!type) throw new RangeError(`segment ${seg} has unknown road type ${net.segType[seg]}`);
  return type.speedKmh;
}

/** The M1 edge cost: free-flow time, the segment's length over its speed. The same both ways. */
export const freeFlowTime: EdgeCost = (net, seg) => ((net.segLength[seg] ?? 0) * KMH_TO_MS) / freeFlowSpeedKmh(net, seg);

/** Whether segment `seg` can be travelled from B back to A. A one-way cannot. */
function allowsBackward(net: RoadNetwork, seg: number): boolean {
  if (net.segNetwork[seg] !== NETWORK_ROAD) return true;
  return !(roadTypeOf(net, net.segType[seg] ?? 0)?.oneWay ?? false);
}

/** The routing graph of one network. Derived data: not state. */
export interface RoutingGraph {
  readonly net: RoadNetwork;
  readonly cost: EdgeCost;
  /**
   * Seconds along each edge, or NO_EDGE. Edge `2 * seg` is A to B, `2 * seg + 1`
   * is B to A. Entries past twice the segment id limit are NO_EDGE.
   */
  edgeTime: Float64Array;
  // Scratch for the search, grown as needed. Not part of the graph's answer.
  scratch: SearchScratch;
}

interface SearchScratch {
  /**
   * By place: a node, or a node's second carriageway at its id plus the
   * node id limit. Best time to each place found by the search stamped
   * `stamp[place]`.
   */
  time: Float64Array;
  /** The segment that best time arrived over, or NONE for a start. */
  via: Int32Array;
  /** The search a node's entries belong to. Older ones read as unvisited. */
  stamp: Uint32Array;
  done: Uint8Array;
  search: number;
  heapTime: Float64Array;
  heapNode: Int32Array;
}

function newScratch(): SearchScratch {
  return {
    time: new Float64Array(0),
    via: new Int32Array(0),
    stamp: new Uint32Array(0),
    done: new Uint8Array(0),
    search: 0,
    heapTime: new Float64Array(16),
    heapNode: new Int32Array(16),
  };
}

function ensureEdges(graph: RoutingGraph, seg: number): void {
  const need = 2 * (seg + 1);
  if (graph.edgeTime.length >= need) return;
  let size = Math.max(16, graph.edgeTime.length);
  while (size < need) size *= 2;
  const grown = new Float64Array(size).fill(NO_EDGE);
  grown.set(graph.edgeTime);
  graph.edgeTime = grown;
}

/** Works out both edges of segment `seg` from its fields as they are now. */
export function refreshRoutingSegment(graph: RoutingGraph, seg: number): void {
  const { net } = graph;
  ensureEdges(graph, seg);
  if (!isSegment(net, seg)) {
    graph.edgeTime[2 * seg] = NO_EDGE;
    graph.edgeTime[2 * seg + 1] = NO_EDGE;
    return;
  }
  graph.edgeTime[2 * seg] = graph.cost(net, seg, true);
  graph.edgeTime[2 * seg + 1] = allowsBackward(net, seg) ? graph.cost(net, seg, false) : NO_EDGE;
}

/** Marks both edges of segment `seg` missing. */
function dropRoutingSegment(graph: RoutingGraph, seg: number): void {
  if (2 * seg + 1 >= graph.edgeTime.length) return;
  graph.edgeTime[2 * seg] = NO_EDGE;
  graph.edgeTime[2 * seg + 1] = NO_EDGE;
}

/**
 * A new routing graph over `net` as it is now, priced with `cost`. It does
 * not follow later changes; for that, use `routingGraphOf`.
 */
export function buildRoutingGraph(net: RoadNetwork, cost: EdgeCost = freeFlowTime): RoutingGraph {
  const limit = segmentIdLimit(net);
  const graph: RoutingGraph = { net, cost, edgeTime: new Float64Array(Math.max(16, 2 * limit)).fill(NO_EDGE), scratch: newScratch() };
  for (let seg = 0; seg < limit; seg++) if (isSegment(net, seg)) refreshRoutingSegment(graph, seg);
  return graph;
}

// Live graphs by network object, as with the spatial index.
const live = new DerivedCache<RoadNetwork, RoutingGraph>();

/**
 * The free-flow routing graph of `net`, kept current through every change
 * made with the functions in network.ts. Built on first use.
 */
export function routingGraphOf(net: RoadNetwork): RoutingGraph {
  let graph = live.get(net);
  if (!graph) {
    const built = buildRoutingGraph(net);
    observeNetwork(net, {
      nodeAdded: () => undefined,
      nodeRemoving: () => undefined,
      segmentAdded: (id) => refreshRoutingSegment(built, id),
      segmentRemoving: (id) => dropRoutingSegment(built, id),
    });
    live.set(net, built);
    graph = built;
  }
  return graph;
}

/** The routing graph of `net` if one has been built, or null. For `applyRoadDelta`. */
export function existingRoutingGraph(net: RoadNetwork): RoutingGraph | null {
  return live.get(net) ?? null;
}

/**
 * Whether two graphs over the same network give every edge the same time.
 * Spare room past twice the segment id limit is ignored.
 */
export function sameRoutingGraph(p: RoutingGraph, q: RoutingGraph): boolean {
  const limit = 2 * Math.max(segmentIdLimit(p.net), segmentIdLimit(q.net));
  for (let e = 0; e < Math.max(p.edgeTime.length, q.edgeTime.length, limit); e++) {
    const a = p.edgeTime[e] ?? NO_EDGE;
    const b = q.edgeTime[e] ?? NO_EDGE;
    if (!(a === b)) return false;
  }
  return true;
}

// ---- The search ----

/** A route along the network. */
export interface Route {
  /** Segments in the order travelled. */
  segments: number[];
  /** For each segment, whether it is travelled from its node A to node B. */
  forward: boolean[];
  /**
   * Nodes passed, in order. A route between nodes starts and ends with them,
   * so it has one more node than segments. A route between points has only
   * the nodes between its first and last segment.
   */
  nodes: number[];
  /** Plan length in metres. */
  distance: number;
  /** Travel time in seconds. */
  time: number;
}

/** Where a route between points meets the network. */
export interface RouteEnd {
  segment: number;
  /** Curve parameter from the segment's node A to node B, 0 to 1. */
  t: number;
  x: number;
  z: number;
  /** How far the point given was from the network, in metres. */
  offset: number;
}

/** A route between two points, with where each end joins the network. */
export interface PointRoute extends Route {
  start: RouteEnd;
  end: RouteEnd;
}

export type RouteResult<R extends Route = Route> = { ok: true; route: R } | { ok: false; reason: string };

/** The reason given when the network does not join the two ends. */
export const NO_ROUTE = "no route";

function checkNetworks(networks: number): void {
  if (!Number.isInteger(networks) || networks < 0 || networks > NETWORKS_ALL) throw new RangeError(`bad network filter ${networks}`);
}

function onNetworks(net: RoadNetwork, seg: number, networks: number): boolean {
  return ((1 << (net.segNetwork[seg] ?? 0)) & networks) !== 0;
}

/** Whether (t1, n1) comes before (t2, n2): earlier time, then lower node id. */
function before(t1: number, n1: number, t2: number, n2: number): boolean {
  return t1 < t2 || (t1 === t2 && n1 < n2);
}

/** Road types a split node may hold: a way over any other cannot reach one. */
class Search {
  private size = 0;
  /** The node id limit: a place at or past it is a node's second carriageway. */
  readonly limit: number;
  /** By type number: the types a split node may hold (highways and ramps), and which are highways and one-way ramps. */
  private readonly flags: RoadTypeFlags;
  constructor(
    private readonly graph: RoutingGraph,
    private readonly s: SearchScratch,
  ) {
    const nodes = nodeIdLimit(graph.net);
    this.limit = nodes;
    this.flags = roadTypeFlags(graph.net);
    if (s.time.length < 2 * nodes) {
      const cap = Math.max(16, nodes * 4);
      s.time = new Float64Array(cap);
      s.via = new Int32Array(cap);
      s.stamp = new Uint32Array(cap);
      s.done = new Uint8Array(cap);
    }
    s.search = (s.search + 1) >>> 0;
    if (s.search === 0) {
      // Wrapped: clear the stamps so no old search reads as this one.
      s.stamp.fill(0);
      s.search = 1;
    }
  }

  /** The node of place `place`. */
  nodeOf(place: number): number {
    return place >= this.limit ? place - this.limit : place;
  }

  /** The carriageways at `node`, or null where it is not split. */
  sidesAt(node: number): NodeCarriageways | null {
    return carriagewaysAt(this.graph.net, this.flags.split, node);
  }

  /** The place a way over segment `seg` arrives at, entering `node`. */
  arrival(node: number, seg: number): number {
    if (this.flags.merge[this.graph.net.segType[seg] ?? 0] !== 1) return node;
    const sides = this.sidesAt(node);
    if (!sides) return node;
    return sides.arrive[sides.segments.indexOf(seg)] === 1 ? node + this.limit : node;
  }

  /**
   * Whether a way over segment `seg` may leave place `place`: from the
   * carriageway the segment leaves at a split node, from anywhere else. A
   * rail or path segment at a split node is in neither carriageway's list
   * and leaves from carriageway 0, as `trace` takes it.
   */
  leaves(place: number, seg: number, sides: NodeCarriageways | null): boolean {
    if (!sides) return true;
    return (sides.leave[sides.segments.indexOf(seg)] ?? 0) === (place >= this.limit ? 1 : 0);
  }

  /** Offers each place of `node` as a start at `time`: both carriageways of a split node. */
  offerStart(node: number, time: number): void {
    this.offer(node, time, NONE);
    if (this.sidesAt(node)) this.offer(node + this.limit, time, NONE);
  }

  private seen(node: number): boolean {
    return this.s.stamp[node] === this.s.search;
  }

  timeTo(node: number): number {
    return this.seen(node) ? (this.s.time[node] ?? Infinity) : Infinity;
  }

  viaOf(node: number): number {
    return this.s.via[node] ?? NONE;
  }

  /** Offers `node` reached at `time` over segment `via` (NONE for a start). Keeps the earlier, then the lower segment id. */
  offer(node: number, time: number, via: number): void {
    const s = this.s;
    if (this.seen(node)) {
      if (s.done[node]) return;
      const old = s.time[node] ?? Infinity;
      if (time > old || (time === old && via >= (s.via[node] ?? NONE))) return;
      s.via[node] = via;
      if (time === old) return;
      s.time[node] = time;
    } else {
      s.stamp[node] = s.search;
      s.done[node] = 0;
      s.time[node] = time;
      s.via[node] = via;
    }
    this.push(time, node);
  }

  private push(time: number, node: number): void {
    const s = this.s;
    if (this.size === s.heapTime.length) {
      const t = new Float64Array(this.size * 2);
      t.set(s.heapTime);
      const n = new Int32Array(this.size * 2);
      n.set(s.heapNode);
      s.heapTime = t;
      s.heapNode = n;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pt = s.heapTime[parent] ?? 0;
      const pn = s.heapNode[parent] ?? 0;
      if (!before(time, node, pt, pn)) break;
      s.heapTime[i] = pt;
      s.heapNode[i] = pn;
      i = parent;
    }
    s.heapTime[i] = time;
    s.heapNode[i] = node;
  }

  /** The next node to settle, or NONE when there is none. Stale heap entries are skipped. */
  pop(): number {
    const s = this.s;
    while (this.size > 0) {
      const time = s.heapTime[0] ?? 0;
      const node = s.heapNode[0] ?? 0;
      const lastTime = s.heapTime[--this.size] ?? 0;
      const lastNode = s.heapNode[this.size] ?? 0;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= this.size) break;
        const r = l + 1;
        let c = l;
        if (r < this.size && before(s.heapTime[r] ?? 0, s.heapNode[r] ?? 0, s.heapTime[l] ?? 0, s.heapNode[l] ?? 0)) c = r;
        if (!before(s.heapTime[c] ?? 0, s.heapNode[c] ?? 0, lastTime, lastNode)) break;
        s.heapTime[i] = s.heapTime[c] ?? 0;
        s.heapNode[i] = s.heapNode[c] ?? 0;
        i = c;
      }
      s.heapTime[i] = lastTime;
      s.heapNode[i] = lastNode;
      if (s.done[node] || time !== s.time[node]) continue;
      s.done[node] = 1;
      return node;
    }
    return NONE;
  }

  /** Offers every place one edge on from settled place `place`. */
  relax(place: number, networks: number): void {
    const { net, edgeTime } = this.graph;
    const base = this.s.time[place] ?? 0;
    const node = this.nodeOf(place);
    const sides = this.sidesAt(node);
    for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
      if (!onNetworks(net, seg, networks)) continue;
      const forward = net.segA[seg] === node;
      const cost = edgeTime[forward ? 2 * seg : 2 * seg + 1] ?? NO_EDGE;
      if (cost === NO_EDGE || !this.leaves(place, seg, sides)) continue;
      this.offer(this.arrival((forward ? net.segB[seg] : net.segA[seg]) ?? NONE, seg), base + cost, seg);
    }
  }

  /** The segments and nodes back from `place` to a start, in travel order. */
  trace(place: number): { segments: number[]; forward: boolean[]; nodes: number[] } {
    const { net } = this.graph;
    const segments: number[] = [];
    const forward: boolean[] = [];
    const nodes: number[] = [this.nodeOf(place)];
    for (let at = place, seg = this.viaOf(at); seg !== NONE; seg = this.viaOf(at)) {
      const fwd = net.segB[seg] === this.nodeOf(at);
      const back = (fwd ? net.segA[seg] : net.segB[seg]) ?? NONE;
      // The place it left from: the carriageway its segment leaves at a split node.
      const sides = this.sidesAt(back);
      at = sides && sides.leave[sides.segments.indexOf(seg)] === 1 ? back + this.limit : back;
      segments.push(seg);
      forward.push(fwd);
      nodes.push(back);
    }
    segments.reverse();
    forward.reverse();
    nodes.reverse();
    return { segments, forward, nodes };
  }
}

function distanceOf(net: RoadNetwork, segments: readonly number[]): number {
  let d = 0;
  for (const seg of segments) d += net.segLength[seg] ?? 0;
  return d;
}

/**
 * The quickest route from node `from` to node `to` over segments on a
 * network in the filter, or "no route". Of routes with the same time, the
 * one the id tie-breaks pick. A node to itself is a route of no segments.
 */
export function findRoute(graph: RoutingGraph, from: number, to: number, networks: number = NETWORKS_ROAD): RouteResult {
  const { net } = graph;
  checkNetworks(networks);
  if (!isNode(net, from)) throw new RangeError(`node ${from} does not exist`);
  if (!isNode(net, to)) throw new RangeError(`node ${to} does not exist`);
  const search = new Search(graph, graph.scratch);
  search.offerStart(from, 0);
  for (let place = search.pop(); place !== NONE; place = search.pop()) {
    if (search.nodeOf(place) === to) {
      const path = search.trace(place);
      return { ok: true, route: { ...path, distance: distanceOf(net, path.segments), time: search.timeTo(place) } };
    }
    search.relax(place, networks);
  }
  return { ok: false, reason: NO_ROUTE };
}

/** Plan length of segment `seg` from node A to parameter `t`. */
function lengthTo(net: RoadNetwork, seg: number, t: number): number {
  if (t <= 0) return 0;
  const full = net.segLength[seg] ?? 0;
  if (t >= 1) return full;
  const q = segmentQuad(net, seg);
  if (q.cx === (q.ax + q.bx) / 2 && q.cz === (q.az + q.bz) / 2) return full * t;
  const c = subControl(q, 0, t);
  const p = quadPoint(q, t);
  const part = curveLength(q.ax, q.az, c.x, c.z, p.x, p.z);
  // Both lengths come from polylines, so keep the part within the whole.
  return part > full ? full : part;
}

/** A point's place on the network, as a length along its segment from node A. */
interface Attach extends RouteEnd {
  /** Metres from node A to the point along the segment. */
  along: number;
}

function attach(graph: RoutingGraph, x: number, z: number, radius: number, networks: number): Attach | null {
  const near = nearestPointOnSegment(roadIndexOf(graph.net), x, z, radius, networks);
  if (!near) return null;
  return { segment: near.segment, t: near.t, x: near.x, z: near.z, offset: near.distance, along: lengthTo(graph.net, near.segment, near.t) };
}

/** Joins (x, z) to segment `seg`, whatever else is near. */
function attachTo(graph: RoutingGraph, x: number, z: number, seg: number): Attach | null {
  if (!isSegment(graph.net, seg)) return null;
  const near = nearestOnQuad(segmentQuad(graph.net, seg), x, z);
  return { segment: seg, t: near.t, x: near.x, z: near.z, offset: Math.sqrt(near.d2), along: lengthTo(graph.net, seg, near.t) };
}

/** Seconds to travel `metres` of segment `seg` in the given direction, at the edge's rate. */
function partTime(graph: RoutingGraph, seg: number, forward: boolean, metres: number): number {
  const full = graph.net.segLength[seg] ?? 0;
  const edge = graph.edgeTime[forward ? 2 * seg : 2 * seg + 1] ?? NO_EDGE;
  if (edge === NO_EDGE || full <= 0) return NO_EDGE;
  return (edge * metres) / full;
}

/** Options for `findRouteBetween`. */
export interface PointRouteOptions {
  /** Networks a route may use. Road only by default. */
  networks?: number;
  /** How far, in metres, a point may be from the network it joins. No limit by default. */
  radius?: number;
  /**
   * The segment the start, or the end, stands on, where the caller knows it,
   * as a bus stop does: the point joins there, though a road over or under
   * it is as near.
   */
  fromSegment?: number;
  toSegment?: number;
}

/**
 * The quickest route from point (fromX, fromZ) to point (toX, toZ). Each
 * point joins the network at the nearest point on a segment on a network in
 * the filter, and may leave it in either direction the segment allows. A
 * start and end on the same segment may go straight along it, or around if
 * that is quicker or the segment is a one-way pointing the other way.
 */
export function findRouteBetween(
  graph: RoutingGraph,
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  options: PointRouteOptions = {},
): RouteResult<PointRoute> {
  const networks = options.networks ?? NETWORKS_ROAD;
  const radius = options.radius ?? Infinity;
  checkNetworks(networks);
  const start = options.fromSegment === undefined ? attach(graph, fromX, fromZ, radius, networks) : attachTo(graph, fromX, fromZ, options.fromSegment);
  if (!start) return { ok: false, reason: "no road near the start" };
  const end = options.toSegment === undefined ? attach(graph, toX, toZ, radius, networks) : attachTo(graph, toX, toZ, options.toSegment);
  if (!end) return { ok: false, reason: "no road near the end" };
  return routeAttached(graph, start, end, networks, Infinity);
}

/** Options for `findRouteAlong`. */
export interface AlongRouteOptions {
  /** Networks a route may use. Road only by default. */
  networks?: number;
  /** The longest route looked for, in seconds: the search stops there and finds none past it. No limit by default. */
  maxTime?: number;
}

/**
 * The quickest route from `fromAlong` metres along segment `fromSeg` from
 * its node A to `toAlong` metres along segment `toSeg`, as
 * `findRouteBetween` finds one between two points that join the network
 * there: each end may leave, or be reached, in either direction its segment
 * allows, so a place on a one-way is reached by driving round to it. For a
 * bus stop, which knows its segment and how far along it stands (M6-08).
 * "no route" where none joins them within `maxTime` seconds.
 */
export function findRouteAlong(graph: RoutingGraph, fromSeg: number, fromAlong: number, toSeg: number, toAlong: number, options: AlongRouteOptions = {}): RouteResult<PointRoute> {
  const networks = options.networks ?? NETWORKS_ROAD;
  checkNetworks(networks);
  const start = attachAlong(graph, fromSeg, fromAlong, networks);
  if (!start) return { ok: false, reason: "no road at the start" };
  const end = attachAlong(graph, toSeg, toAlong, networks);
  if (!end) return { ok: false, reason: "no road at the end" };
  return routeAttached(graph, start, end, networks, options.maxTime ?? Infinity);
}

/** The place `along` metres along segment `seg` from node A, kept within the segment, or null where it is not a live segment on a network in the filter. Its point is left at node A: only the search's figures read it. */
function attachAlong(graph: RoutingGraph, seg: number, along: number, networks: number): Attach | null {
  const { net } = graph;
  if (!isSegment(net, seg) || !onNetworks(net, seg, networks)) return null;
  const length = net.segLength[seg] ?? 0;
  const at = along < 0 ? 0 : along > length ? length : along;
  const a = net.segA[seg] ?? NONE;
  return { segment: seg, t: length > 0 ? at / length : 0, x: net.nodeX[a] ?? 0, z: net.nodeZ[a] ?? 0, offset: 0, along: at };
}

/** The quickest route between two places on the network, no slower than `maxTime` seconds: `findRouteBetween`'s search once both ends are joined. */
function routeAttached(graph: RoutingGraph, start: Attach, end: Attach, networks: number, maxTime: number): RouteResult<PointRoute> {
  const { net } = graph;
  const sLen = net.segLength[start.segment] ?? 0;
  const eLen = net.segLength[end.segment] ?? 0;
  const sA = net.segA[start.segment] ?? NONE;
  const sB = net.segB[start.segment] ?? NONE;
  const eA = net.segA[end.segment] ?? NONE;
  const eB = net.segB[end.segment] ?? NONE;
  const ends = { start: strip(start), end: strip(end) };

  // Straight along one segment, when the direction is allowed.
  let best: PointRoute | null = null;
  // A route found slower than `maxTime` is no route: the search stops there.
  let bestTime = maxTime;
  if (start.segment === end.segment) {
    const forward = end.along >= start.along;
    const metres = forward ? end.along - start.along : start.along - end.along;
    const time = partTime(graph, start.segment, forward, metres);
    if (time !== NO_EDGE && time <= bestTime) {
      best = { segments: [start.segment], forward: [forward], nodes: [], distance: metres, time, ...ends };
      bestTime = time;
    }
  }

  // Otherwise leave the start's segment at one end, cross the network, and
  // come onto the end's segment at one of its ends.
  const search = new Search(graph, graph.scratch);
  const toB = partTime(graph, start.segment, true, sLen - start.along);
  const toA = partTime(graph, start.segment, false, start.along);
  if (toB !== NO_EDGE) search.offer(search.arrival(sB, start.segment), toB, NONE);
  if (toA !== NO_EDGE) search.offer(search.arrival(sA, start.segment), toA, NONE);
  // Seconds from each end of the end's segment to the end point.
  const fromA = partTime(graph, end.segment, true, end.along);
  const fromB = partTime(graph, end.segment, false, eLen - end.along);
  let bestPlace = NONE;
  let bestNode = NONE;
  for (let place = search.pop(); place !== NONE; place = search.pop()) {
    const reached = search.timeTo(place);
    if (reached > bestTime) break;
    const node = search.nodeOf(place);
    for (const [at, last] of [
      [eA, fromA],
      [eB, fromB],
    ] as const) {
      if (node !== at || last === NO_EDGE) continue;
      // Onto the end's segment only from the carriageway it leaves.
      if (!search.leaves(place, end.segment, search.sidesAt(node))) continue;
      const total = reached + last;
      // A tie keeps what was found first: the straight run, then the node settled first.
      if (total < bestTime) {
        bestTime = total;
        bestPlace = place;
        bestNode = node;
        best = null;
      }
    }
    search.relax(place, networks);
  }
  if (bestNode !== NONE) {
    const path = search.trace(bestPlace);
    const first = path.nodes[0] ?? NONE;
    const leaveForward = first === sB;
    const arriveForward = bestNode === eA;
    // The search starts at the ends of the start's segment and stops at the
    // ends of the end's segment, so the two partial segments go on either
    // side of the path. When both points share a segment and the route goes
    // around, that segment is first and last.
    const segments = [start.segment, ...path.segments, end.segment];
    const forward = [leaveForward, ...path.forward, arriveForward];
    const distance =
      (leaveForward ? sLen - start.along : start.along) + distanceOf(net, path.segments) + (arriveForward ? end.along : eLen - end.along);
    best = { segments, forward, nodes: path.nodes, distance, time: bestTime, ...ends };
  }
  return best ? { ok: true, route: best } : { ok: false, reason: NO_ROUTE };
}

function strip(a: Attach): RouteEnd {
  return { segment: a.segment, t: a.t, x: a.x, z: a.z, offset: a.offset };
}
