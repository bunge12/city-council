// Travel times between zones (M3-23, issue #177): how long it takes to
// drive between any two parts of the city, cheap enough to ask many times
// a game day. Congested since M5-15 (#479).
//
// The map is cut into travel zones, one per 500 m chunk. Each zone is
// measured from its source: of the nodes in it with a road segment, the
// one nearest its middle, the lower id on a tie. A zone with no such node
// has no source, and every trip to or from it answers "no route". The
// table holds, for every two zones, the seconds from one source to the
// other by the quickest road route at the morning peak, rounded to the
// second: one search from each source gives a row. An edge costs its
// segment's congested time in the morning peak the way the edge drives it
// (#568) plus the delay of the
// junction it enters (roads/junctions.ts, #488), times the factor the
// morning's load into it gives (traffic/junction-load.ts, M5.7-11). Two buildings in one zone
// get `sameZoneSeconds` from routing.json instead, so a pop can work next
// door.
//
// The times a rebuild reads are copied into state when it starts,
// `state.travelBasis`, and its rows read that copy, never the times in
// state, which a landing changes part way through. A segment the copy has
// no time for reads its free-flow time, as does every segment of a city
// saved before version 46, which holds no copy. A rebuild starts on a
// change of roads and on the step an assignment of the morning peak lands
// while none is running (`travelAfterAssignment`); one that lands while a
// rebuild runs starts nothing. Every change of roads takes a new copy, so
// the copy always matches the roads, and it stays in state after the
// rebuild is done: the table in use is the one it built.
//
// The table is derived data (PRD, "Derived data"): never saved or hashed,
// built from the roads and `state.travelBasis` alone, so a table kept
// current equals one built afresh. Only `state.travelReadyAt`,
// `state.travelLast` and `state.travelBasis` are state. A rebuild gets the
// tick by which the table is rebuilt, from the size of
// the work: zones with a source times road nodes, over
// `rebuildSettlesPerTick`. Small cities rebuild at once. A big one
// starts over three steps (`START_STEPS`): it leaves the step after the
// change to the zoning cells, finds each zone's source on the next and
// compacts the road graph on the one after. Then it settles up to
// `rebuildSettlesPerTick` nodes a step over that many ticks, stopping a
// row's search part way when the share runs out and carrying it on in the
// next step, and the step whose tick is last before the ready tick
// finishes it, so the table is whole on that tick on every machine
// (CLAUDE.md rule 5). A change while one rebuilds starts it again. A step
// that applied a command reading the zoning cells leaves its share to the
// steps after it (#602), which changes only which steps build the rows.
//
// Nothing in the sim may read the table before the ready tick
// (`travelTimesReady`): it is being built over. A reader that cannot wait,
// as job matching cannot while a player keeps changing the roads (#313),
// reads the last whole table instead (`readableTravelTimes`). The step
// that applies a change copies it into `state.travelLast`, which a save
// carries, because a city loaded in between has only the roads as they are
// now and could not build it again. It is taken at the first change of a
// tick at which nothing was being rebuilt, kept through changes while the
// rebuild runs, and let go at the end of the first step that is not paused
// at or after the ready tick (`endTravelStep`). So it is the table as it
// stood before the tick's first command, whether the host applied that
// tick's commands over several paused steps or a replay in one.
//
// The bike's rows (M6-11, #1065). The table holds a second row for every
// zone, after the car rows: the seconds riding from the zone's bike source,
// the node nearest its middle that a bike rides from, to each zone's bike
// source, penalties in (traffic/cycling.ts), out to the longest ride and
// UNREACHED past it. They are searched on the same compacted graph, an edge
// costing its bike seconds, Infinity where a bike does not ride it. They
// read no traffic, so a rebuild that a landing starts, with the roads as
// the table was built for, keeps the bike rows it has and builds the car
// rows alone; only a change of roads gives the bike rows ticks of their
// own (`rebuildTicks`). A search from every traffic zone in the assignment
// job did not fit the job's budget on the city of 500,000, so the bike is
// read on the travel table's 500 m zones.
//
// Exact arithmetic only (CLAUDE.md rule 6): sums of edge times, squared
// distances and `Math.floor`.

import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "./chunks";
import { NO_BUILDING, buildingChunk } from "./buildings/where";
import { carriagewaysOf } from "./roads/carriageways";
import { SPLIT_NONE, roadTypeFlags } from "./roads/types";
import { JUNCTION_MIN_ROADS, junctionDelaySeconds, junctionTypeOf } from "./roads/junctions";
import { NETWORK_ROAD, NODE_MAIN_ROAD, NONE, SEG_ALIVE, nodeIdLimit, observeNetwork, segmentIdLimit, type RoadNetwork } from "./roads/network";
import { NO_EDGE, ROUTING_BALANCE, freeFlowTime, routingGraphOf } from "./roads/routing";
import type { SimState } from "./state";
import { FORWARD, MORNING_PEAK, SPILL_STEPS, TRAFFIC_FIGURES, TRAFFIC_PERIODS, trafficIndex } from "./traffic/traffic";
import { addJunctionLoad, addMainRoads } from "./traffic/junction-load";
import { DerivedCache } from "./derived-cache";
import { bikeRides, bikeWaysOf, longestRideMetres, longestRideSeconds } from "./traffic/cycling";


/** Travel zones on the map: one per 500 m chunk, numbered as chunks are. */
export const TRAVEL_ZONES = CHUNKS_PER_SIDE * CHUNKS_PER_SIDE;

/**
 * The last whole table, held in state while a rebuild runs (#313): the
 * table and sources as they were before the change, and the tick of the
 * last change while it was held.
 */
export interface TravelLast {
  /** Seconds from zone `a` to zone `b` at `a * TRAVEL_ZONES + b`, as `travelTimeTable` gives them, then the bike's rows (M6-11) at `(TRAVEL_ZONES + a) * TRAVEL_ZONES + b`. */
  table: Uint16Array;
  /** Each zone's source node, or NONE, then each zone's bike source. */
  sources: Int32Array;
  /** The tick of the change that copied it, or of the last change while it was held. */
  tick: number;
}

/**
 * The road graph a dirty rebuild builds its table on, compacted from the
 * roads it began from, as a save stores it (`state.travelGraph`, #605): a
 * city loaded from the save has only the roads as they are now. The
 * `CompactGraph` and the sources a `Rebuild` reads.
 */
export interface TravelGraph {
  /** Edges out of compact node `i` are `first[i]` up to `first[i + 1]`: one more than the nodes. */
  first: Int32Array;
  /** Where each edge goes, as a compact node. */
  to: Int32Array;
  /** Seconds along each edge. */
  time: Float64Array;
  /** Seconds riding each edge (M6-11), Infinity where a bike does not ride it. */
  bikeTime: Float64Array;
  /** For each compact node, the zone it is the source of, or -1. */
  zoneOf: Int32Array;
  /** For each compact node, the zone it is the bike source of, or -1. */
  bikeZoneOf: Int32Array;
  /** Each zone's source node, or NONE, then each zone's bike source. */
  sources: Int32Array;
  /** Each zone's source as a compact node, or -1. */
  compactSources: Int32Array;
  /** Each zone's source's second carriageway as a compact node, or -1. */
  secondSources: Int32Array;
  /** Each zone's bike source as a compact node, or -1. */
  bikeSources: Int32Array;
}

/** A table entry for a pair of zones with no route between them. */
const UNREACHED = 0xffff;
/** The longest time a table entry holds, in seconds: about 18 hours. */
const LONGEST = 0xfffe;

/** The road graph of a rebuild, compacted to the nodes with a road segment, as it was when the rebuild started. */
interface CompactGraph {
  /** Compact nodes, in ascending node id, then a second for each split carriageway node (roads/carriageways.ts). */
  readonly size: number;
  /** Edges out of compact node `i` are `first[i]` up to `first[i + 1]`. */
  readonly first: Int32Array;
  /** Where each edge goes, as a compact node. */
  readonly to: Int32Array;
  /** Seconds along each edge. */
  readonly time: Float64Array;
  /** Seconds riding each edge (M6-11), Infinity where a bike does not ride it. */
  readonly bikeTime: Float64Array;
  /** For each compact node, the zone it is the source of, or -1. Both of a split source node's carriageways are. */
  readonly zoneOf: Int32Array;
  /** For each compact node, the zone it is the bike source of, or -1. */
  readonly bikeZoneOf: Int32Array;
}

/**
 * A rebuild of the table, a row at a time. A row's search may stop part way
 * at the end of a step and carry on in the next, so a step settles no more
 * nodes than its share whatever the size of a row (#326).
 */
interface Rebuild {
  readonly graph: CompactGraph;
  /** Each zone's source node, or NONE, then each zone's bike source. */
  readonly sources: Int32Array;
  /** Each zone's source as a compact node, or -1. */
  readonly compactSources: Int32Array;
  /** Each zone's source's second carriageway as a compact node, where the source is split, or -1. A row starts from both. */
  readonly secondSources: Int32Array;
  /** Each zone's bike source as a compact node, or -1. */
  readonly bikeSources: Int32Array;
  /**
   * The rows to build: the zones with a source, ascending, then, where the
   * bike's rows are built, `TRAVEL_ZONES` plus each zone with a bike
   * source. A row's number times `TRAVEL_ZONES` is where it starts.
   */
  readonly rows: Int32Array;
  /** How many of `rows` are the car's, before the bike's. */
  readonly carRows: number;
  /** The network's events when the graph was compacted, or -1 for a graph a save stored: what the bike's rows, once built, are for. */
  readonly bikeAt: number;
  /** The longest ride a bike row searches, in seconds (`longestRideSeconds`). */
  readonly bikeLimit: number;
  /** The rows include the bike's. */
  readonly bikes: boolean;
  /** How many of `rows` are built. */
  done: number;
  /** Row `done` has its search under way: its start pushed and its part of the table cleared. */
  open: boolean;
  /** Entries in the open row's heap (`heapTime`, `heapNode`). */
  heapSize: number;
  /** Sources the open row's search has still to settle. */
  left: number;
  /** Nodes the last row's search reached, at the start of `reached`: the only ones whose `dist` is not Infinity. */
  reachedCount: number;
  readonly table: Uint16Array;
}

/** A table and the rebuild under way, for one network. Derived data: not state. */
interface TravelTimes {
  readonly net: RoadNetwork;
  /**
   * A segment came or went since the command being applied started
   * (`startTravelWatch`). Read only around commands: a check that builds
   * and takes back, as `submit` does for a BuildRoadGrid, sets it too.
   */
  touched: boolean;
  /** A command applied this step changed the roads, or a host said so (`markRoadsChanged`). */
  changed: boolean;
  /** Seconds from zone `a` to zone `b` at `a * TRAVEL_ZONES + b`, once built, then the bike's rows. */
  table: Uint16Array | null;
  /** Each zone's source node in `table`, or NONE, then each zone's bike source. Null while the table is being rebuilt in place. */
  sources: Int32Array | null;
  /**
   * The network's events (`events`) the bike's rows in `table` were built
   * for, or -1 while they are for none. A rebuild on the same roads keeps
   * them: they read no traffic, so they would come out the same.
   */
  bikeAt: number;
  rebuild: Rebuild | null;
  /**
   * Steps still to go before a rebuild that is due builds its first row,
   * `START_STEPS` down to 1, or 0 when none is due. The roads stay as they
   * were: a change before then starts it again.
   */
  waiting: number;
  /** The sources the start found, for the step that compacts the graph. Null until then. */
  found: Int32Array | null;
  /** Segments that came or went, counted from the network's events, as it stood when `found` was taken. */
  foundAt: number;
  /** The node id limit when `found` was taken: the marks reach no further. */
  foundLimit: number;
  /** Segments that came or went since the network was first watched. */
  events: number;
  /**
   * How many live road segments end at each node, kept from the network's
   * events, so the step that applies a change of roads knows the size of
   * the rebuild without a pass over the network. A node's place never
   * changes while it has segments.
   */
  roadDegree: Int32Array;
  /** How many nodes in each zone a road reaches. */
  zoneRoadNodes: Int32Array;
  /** Nodes a road reaches, and zones with at least one: the rebuild's size. */
  roadNodes: number;
  roadZones: number;
  /**
   * By node: the delay of the junction there (roads/junctions.ts, #488),
   * which every edge into it pays, 0 where there is none. 0 with a main
   * road too (M6-25), where not every edge pays the same: what the roads
   * that yield pay is in the rebuild's copy of the times (`addMainRoads`). Kept from the
   * network's events, so a rebuild reads it and works out no junction:
   * on the 30,000 segment city that took the step that compacts the graph
   * from about 1.6 ms to 6 ms (#479).
   */
  junctionDelay: Float64Array;
  // Buffers kept between rebuilds, so a rebuild makes no garbage: the road
  // node marks, the compacted graph and the searches' scratch.
  mark: Uint8Array;
  index: Int32Array;

  first: Int32Array;
  cursor: Int32Array;
  to: Int32Array;
  time: Float64Array;
  bikeTime: Float64Array;
  zoneOf: Int32Array;
  bikeZoneOf: Int32Array;
  /** By node: a bike rides a segment ending there, for the bike sources. */
  bikeMark: Uint8Array;
  /** Scratch: each segment's ride each way (`bikeRides`), kept between rebuilds. */
  bikeRide: Float64Array;
  dist: Float64Array;
  /** The nodes a row's search reached, so the next row resets only those and not the whole of `dist` (#326). */
  reached: Int32Array;
  /** Nodes the last step's share settled. For tests. */
  stepSettled: number;
  /**
   * Nodes of the rebuild under way that a step left to the steps after it,
   * as one that applied a command reading the zoning cells does (#602):
   * each step after settles up to a `MAKE_UP_STEPS`th of a share more until
   * none is owed, and at most `MOST_OWED` shares are. Derived, as the rows built so far are: the step before the
   * ready tick finishes the rebuild whatever is owed.
   */
  owed: number;
  /**
   * The graph the last rebuild compacted and its sources, which state
   * copies when a change marks the rebuild dirty (#605). Its arrays, the
   * kept buffers among them, stay that graph until the next compaction.
   */
  compacted: { graph: CompactGraph; sources: Int32Array; compactSources: Int32Array; secondSources: Int32Array; bikeSources: Int32Array } | null;
  heapTime: Float64Array;
  heapNode: Int32Array;
}

const live = new DerivedCache<RoadNetwork, TravelTimes>();

/** The travel times of `net`, watching it for changes from now on, with no table built yet if it has none. */
function watched(net: RoadNetwork): TravelTimes {
  let tt = live.get(net);
  if (!tt) {
    const made: TravelTimes = {
      net,
      touched: false,
      changed: false,
      table: null,
      sources: null,
      bikeAt: -1,
      rebuild: null,
      waiting: 0,
      found: null,
      foundAt: 0,
      foundLimit: 0,
      events: 0,
      roadDegree: new Int32Array(0),
      zoneRoadNodes: new Int32Array(TRAVEL_ZONES),
      roadNodes: 0,
      roadZones: 0,
      junctionDelay: new Float64Array(0),
      mark: new Uint8Array(0),
      index: new Int32Array(0),
      first: new Int32Array(0),
      cursor: new Int32Array(0),
      to: new Int32Array(0),
      time: new Float64Array(0),
      bikeTime: new Float64Array(0),
      zoneOf: new Int32Array(0),
      bikeZoneOf: new Int32Array(0),
      bikeMark: new Uint8Array(0),
      bikeRide: new Float64Array(0),
      dist: new Float64Array(0),
      reached: new Int32Array(0),
      stepSettled: 0,
      owed: 0,
      compacted: null,
      heapTime: new Float64Array(64),
      heapNode: new Int32Array(64),
    };
    observeNetwork(net, {
      nodeAdded: () => undefined,
      nodeRemoving: () => undefined,
      segmentAdded: (seg) => {
        made.touched = true;
        made.events++;
        countSegment(made, seg, 1);
        refreshEnds(made, seg);
      },
      // The segment is out of its nodes' lists by now, but in a restyle, which reports it added again straight after.
      segmentRemoving: (seg) => {
        made.touched = true;
        made.events++;
        countSegment(made, seg, -1);
        refreshEnds(made, seg);
      },
      // Lights for yield signs or back (M5.7-20): another delay at the junction, so another table, as for a change of roads.
      nodeSwitched: (node) => {
        made.touched = true;
        refreshDelay(made, node);
      },
    });
    const { segFlags } = net;
    for (let seg = 0; seg < segFlags.length; seg++) if (((segFlags[seg] ?? 0) & SEG_ALIVE) !== 0) countSegment(made, seg, 1);
    for (let node = 0; node < made.roadDegree.length; node++) if ((made.roadDegree[node] ?? 0) >= JUNCTION_MIN_ROADS) refreshDelay(made, node);
    live.set(net, made);
    tt = made;
  }
  return tt;
}

/**
 * Counts live segment `seg` in or out of the rebuild's size: each end a
 * road reaches, and each zone that has one.
 */
function countSegment(tt: TravelTimes, seg: number, by: 1 | -1): void {
  const net = tt.net;
  if (net.segNetwork[seg] !== NETWORK_ROAD) return;
  for (const node of [net.segA[seg] ?? 0, net.segB[seg] ?? 0]) {
    if (node >= tt.roadDegree.length) {
      const grown = new Int32Array(Math.max(64, 2 * node + 2));
      grown.set(tt.roadDegree);
      tt.roadDegree = grown;
    }
    const before = tt.roadDegree[node] ?? 0;
    tt.roadDegree[node] = before + by;
    // A node joins the count with its first road segment and leaves it with its last.
    if (by === 1 ? before !== 0 : before !== 1) continue;
    tt.roadNodes += by;
    const zone = zoneAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0);
    const inZone = tt.zoneRoadNodes[zone] ?? 0;
    tt.zoneRoadNodes[zone] = inZone + by;
    if (by === 1 ? inZone === 0 : inZone === 1) tt.roadZones += by;
  }
}

/** Works out the delay of the junction at `node` again: none with fewer road segments than a junction needs. */
function refreshDelay(tt: TravelTimes, node: number): void {
  if (node >= tt.junctionDelay.length) {
    const grown = new Float64Array(Math.max(64, 2 * node + 2));
    grown.set(tt.junctionDelay);
    tt.junctionDelay = grown;
  }
  const type = (tt.roadDegree[node] ?? 0) < JUNCTION_MIN_ROADS ? "none" : junctionTypeOf(tt.net, node);
  tt.junctionDelay[node] = type === "mainRoad" ? 0 : junctionDelaySeconds(type);
}

/** The junctions at both ends of segment `seg`, which it joins or leaves. Any segment counts: a junction's type reads the roads alone. */
function refreshEnds(tt: TravelTimes, seg: number): void {
  refreshDelay(tt, tt.net.segA[seg] ?? 0);
  refreshDelay(tt, tt.net.segB[seg] ?? 0);
}

/** `a` if it holds `n`, or a bigger one of the same kind. What it held is not kept. */
function room<T extends Int32Array | Float64Array | Uint8Array>(a: T, n: number, make: (n: number) => T): T {
  return a.length >= n ? a : make(Math.max(n, 2 * a.length));
}

/**
 * Marks in `tt.mark` every node a live road segment ends at, the nodes a
 * road reaches, and returns how many there are. One pass over the
 * segments, into a buffer kept between rebuilds.
 */
function markRoadNodes(tt: TravelTimes): number {
  const net = tt.net;
  const limit = nodeIdLimit(net);
  tt.mark = room(tt.mark, limit, (n) => new Uint8Array(n));
  const mark = tt.mark;
  mark.fill(0, 0, limit);
  const { segFlags, segNetwork, segA, segB } = net;
  // Imported constants as locals: under the test runner, which the bench
  // and the soak time, each read of an import is a property read (#306).
  const alive = SEG_ALIVE;
  const road = NETWORK_ROAD;
  for (let seg = 0; seg < segFlags.length; seg++) {
    if (((segFlags[seg] ?? 0) & alive) === 0 || segNetwork[seg] !== road) continue;
    mark[segA[seg] ?? 0] = 1;
    mark[segB[seg] ?? 0] = 1;
  }
  let nodes = 0;
  for (let node = 0; node < limit; node++) nodes += mark[node] ?? 0;
  return nodes;
}

/** The zone a point is in, as `chunkAt` gives it: off-map points in the nearest edge zone. */
function zoneAt(x: number, z: number): number {
  const side = CHUNKS_PER_SIDE;
  const size = CHUNK_SIZE;
  let i = Math.floor(x / size);
  let j = Math.floor(z / size);
  if (i < 0) i = 0;
  else if (i >= side) i = side - 1;
  if (j < 0) j = 0;
  else if (j >= side) j = side - 1;
  return j * side + i;
}

/** Each zone's source node, or NONE, and how many nodes have a road segment. From the roads alone. */
function findSources(tt: TravelTimes): { sources: Int32Array; nodes: number } {
  const net = tt.net;
  const nodes = markRoadNodes(tt);
  const mark = tt.mark;
  const none = NONE;
  const side = CHUNKS_PER_SIDE;
  const size = CHUNK_SIZE;
  const sources = new Int32Array(TRAVEL_ZONES).fill(none);
  const best = new Float64Array(TRAVEL_ZONES);
  const limit = nodeIdLimit(net);
  const { nodeX, nodeZ } = net;
  for (let node = 0; node < limit; node++) {
    if (mark[node] === 0) continue;
    const x = nodeX[node] ?? 0;
    const z = nodeZ[node] ?? 0;
    const zone = zoneAt(x, z);
    const dx = x - ((zone % side) + 0.5) * size;
    const dz = z - (Math.floor(zone / side) + 0.5) * size;
    const d = dx * dx + dz * dz;
    // Ascending ids, so a tie keeps the lower.
    if (sources[zone] === none || d < (best[zone] ?? 0)) {
      sources[zone] = node;
      best[zone] = d;
    }
  }
  return { sources, nodes };
}

/**
 * How many ticks of rows rebuilding the table for the roads as they are is
 * given, at least 1: zones a road reaches times nodes it reaches, over the
 * settles a tick, and with `bikes`, a change of roads, the most the bike's
 * rows may settle (`bikeRowsMost`). From the roads alone, so every machine
 * agrees.
 */
function rebuildTicks(tt: TravelTimes, bikes: boolean): number {
  const per = ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick;
  const work = tt.roadZones * tt.roadNodes + (bikes ? bikeRowsMost(tt) : 0);
  const ticks = Math.floor((work + per - 1) / per);
  return ticks < 1 ? 1 : ticks;
}

/**
 * The most nodes the bike's rows settle (M6-11). A row settles no node
 * further from its source than the longest ride at the least a metre costs
 * on the roads there are: each metre costs its time at the bike's speed
 * times one plus the comfort penalty of its road type and a hill penalty of
 * 0 or more, so the ride reaches no further than `longestRideMetres` over
 * the least one plus comfort penalty of any type a bike rides that has a
 * segment. With no protected lane anywhere that is about half the longest
 * ride. For each zone a road reaches, the road nodes in the zones any part
 * of which is that near any part of it, from sums along each row of zones,
 * so a step pays a pass over the zones and one over the segments' types,
 * whatever the size of the roads. An upper bound, so the rows are done by
 * the step before the ready tick, as the car rows are (#326).
 */
function bikeRowsMost(tt: TravelTimes): number {
  const net = tt.net;
  const ways = bikeWaysOf(net);
  const { segType, segFlags, segNetwork } = net;
  let least = Infinity;
  const seen = new Uint8Array(256);
  for (let seg = 0; seg < segFlags.length; seg++) {
    if (((segFlags[seg] ?? 0) & SEG_ALIVE) === 0 || segNetwork[seg] !== NETWORK_ROAD) continue;
    const type = segType[seg] ?? 0;
    if (seen[type] === 1) continue;
    seen[type] = 1;
    const r = ways.ridden[type] ?? 0;
    if (r === 0) continue;
    const forward = ways.comfortForward[type] ?? 0;
    const back = ways.comfortBack[type] ?? 0;
    const comfort = r === 2 || forward < back ? forward : back;
    if (comfort < least) least = comfort;
  }
  if (least === Infinity) return 0;
  const reachMetres = longestRideMetres() / (1 + least);
  const side = CHUNKS_PER_SIDE;
  const size = CHUNK_SIZE;
  const reach = Math.floor(reachMetres / size) + 1;
  // Road nodes in zones up to column i of row j, at j * (side + 1) + i + 1.
  const w = side + 1;
  const sum = new Float64Array(w * side);
  const counts = tt.zoneRoadNodes;
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) sum[j * w + i + 1] = (sum[j * w + i] ?? 0) + (counts[j * side + i] ?? 0);
  }
  // For each row offset, how many columns either way a zone that near may be.
  const across = new Int32Array(reach + 1);
  for (let dj = 0; dj <= reach; dj++) {
    // Zones dj rows apart are at least dj - 1 zones apart along that way, as are zones di columns apart.
    const gapZ = dj > 1 ? (dj - 1) * size : 0;
    let half = -1;
    for (let di = 0; di <= reach; di++) {
      const gapX = di > 1 ? (di - 1) * size : 0;
      if (gapX * gapX + gapZ * gapZ > reachMetres * reachMetres) break;
      half = di;
    }
    across[dj] = half;
  }
  let most = 0;
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      if ((counts[j * side + i] ?? 0) === 0) continue;
      for (let dj = -reach; dj <= reach; dj++) {
        const row = j + dj;
        const half = across[dj < 0 ? -dj : dj] ?? -1;
        if (row < 0 || row >= side || half < 0) continue;
        const i0 = i - half < 0 ? 0 : i - half;
        const i1 = i + half + 1 > side ? side : i + half + 1;
        most += (sum[row * w + i1] ?? 0) - (sum[row * w + i0] ?? 0);
      }
    }
  }
  return most;
}

/**
 * The copy a rebuild with none given reads (M6-25): the free-flow times with
 * what each road that yields to a main road pays at no load, which is not in
 * `junctionDelay`. Empty, so every edge reads its free-flow time, where no
 * junction has a main road.
 */
function mainRoadBasis(net: RoadNetwork): Float32Array {
  if (!net.nodeFlags.some((flags) => (flags & NODE_MAIN_ROAD) !== 0)) return new Float32Array(0);
  const { segFlags, segNetwork } = net;
  const basis = new Float32Array(2 * segmentIdLimit(net));
  for (let seg = 0; 2 * seg < basis.length; seg++) if (((segFlags[seg] ?? 0) & SEG_ALIVE) !== 0 && segNetwork[seg] === NETWORK_ROAD) basis[2 * seg] = basis[2 * seg + 1] = freeFlowTime(net, seg, true);
  addMainRoads(basis, net, new Uint16Array(0), TRAFFIC_PERIODS, MORNING_PEAK);
  return basis;
}

/**
 * The road graph of `net` as it is now, compacted to the nodes a road
 * reaches, in ascending id, with each zone's source marked. Reads the
 * nodes `findSources` has just marked, so the caller runs it first. Two
 * passes over the segments: one counts each node's edges, one files them.
 * Into buffers kept between rebuilds, so the graph itself makes no
 * garbage; the carriageway split (roads/carriageways.ts) allocates a
 * little for each node a highway reaches.
 */
function compact(tt: TravelTimes, sources: Int32Array, basis: Float32Array | null): Compacted {
  const net = tt.net;
  const { edgeTime } = routingGraphOf(net);
  const mark = tt.mark;
  const limit = nodeIdLimit(net);
  tt.index = room(tt.index, limit, (n) => new Int32Array(n));
  const index = tt.index;
  let n = 0;
  for (let node = 0; node < limit; node++) if (mark[node] !== 0) index[node] = n++;
  // A node where a highway ramp meets a highway, or two highway segments
  // meet, is two, one for each carriageway (roads/carriageways.ts): its
  // second after every node.
  const typeSplit = roadTypeFlags(net).split;
  const sides = carriagewaysOf(net, typeSplit);
  const split = sides.nodes;
  const second = new Map<number, number>();
  for (const node of split) if (mark[node] !== 0) second.set(node, n++);
  // Only for a segment of a type a split node holds: the rest go straight from node to node.
  const from = (node: number, end: number): number => (sides.leave.get(end) === 1 ? second.get(node) : undefined) ?? index[node] ?? 0;
  const into = (node: number, end: number): number => (sides.arrive.get(end) === 1 ? second.get(node) : undefined) ?? index[node] ?? 0;
  const splits = split.length > 0;
  const { segType } = net;
  // The delay of the junction a car enters at each node (#488), on every edge into it, kept from the network's events.
  const delay = tt.junctionDelay;
  const based = basis ?? mainRoadBasis(net);
  const copied = based.length;
  tt.first = room(tt.first, n + 1, (k) => new Int32Array(k));
  tt.cursor = room(tt.cursor, n, (k) => new Int32Array(k));
  const first = tt.first;
  const cursor = tt.cursor;
  first.fill(0, 0, n + 1);
  const { segFlags, segNetwork, segA, segB } = net;
  // Imported constants as locals, as in `markRoadNodes`.
  const alive = SEG_ALIVE;
  const road = NETWORK_ROAD;
  const noEdge = NO_EDGE;
  for (let seg = 0; seg < segFlags.length; seg++) {
    if (((segFlags[seg] ?? 0) & alive) === 0 || segNetwork[seg] !== road) continue;
    if ((edgeTime[2 * seg] ?? noEdge) !== noEdge) {
      const i = (splits && typeSplit[segType[seg] ?? 0] !== SPLIT_NONE ? from(segA[seg] ?? 0, 2 * seg) : (index[segA[seg] ?? 0] ?? 0)) + 1;
      first[i] = (first[i] ?? 0) + 1;
    }
    if ((edgeTime[2 * seg + 1] ?? noEdge) !== noEdge) {
      const i = (splits && typeSplit[segType[seg] ?? 0] !== SPLIT_NONE ? from(segB[seg] ?? 0, 2 * seg + 1) : (index[segB[seg] ?? 0] ?? 0)) + 1;
      first[i] = (first[i] ?? 0) + 1;
    }
  }
  for (let i = 0; i < n; i++) {
    first[i + 1] = (first[i + 1] ?? 0) + (first[i] ?? 0);
    cursor[i] = first[i] ?? 0;
  }
  const edges = first[n] ?? 0;
  tt.to = room(tt.to, edges, (k) => new Int32Array(k));
  tt.time = room(tt.time, edges, (k) => new Float64Array(k));
  tt.bikeTime = room(tt.bikeTime, edges, (k) => new Float64Array(k));
  const to = tt.to;
  const time = tt.time;
  const bikeTime = tt.bikeTime;
  // The bike's seconds each way (M6-11), and the nodes a bike rides from.
  tt.bikeRide = room(tt.bikeRide, 2 * segFlags.length, (k) => new Float64Array(k));
  const bikeRide = tt.bikeRide;
  bikeRides(bikeWaysOf(net), net, bikeRide);
  tt.bikeMark = room(tt.bikeMark, limit, (k) => new Uint8Array(k));
  const bikeMark = tt.bikeMark;
  bikeMark.fill(0, 0, limit);
  for (let seg = 0; seg < segFlags.length; seg++) {
    if (((segFlags[seg] ?? 0) & alive) === 0 || segNetwork[seg] !== road) continue;
    const nodeA = segA[seg] ?? 0;
    const nodeB = segB[seg] ?? 0;
    const a = index[nodeA] ?? 0;
    const b = index[nodeB] ?? 0;
    // Where each way leaves and arrives: the node, or at a split node its carriageway.
    const sided = splits && typeSplit[segType[seg] ?? 0] !== SPLIT_NONE;
    const outA = sided ? from(nodeA, 2 * seg) : a;
    const outB = sided ? from(nodeB, 2 * seg + 1) : b;
    const inA = sided ? into(nodeA, 2 * seg) : a;
    const inB = sided ? into(nodeB, 2 * seg + 1) : b;
    // Each way's congested time as the rebuild's copy holds it, by edge (#568), or its free-flow time where the copy has none.
    const heldForward = 2 * seg + 1 < copied ? (based[2 * seg] ?? 0) : 0;
    const heldBack = 2 * seg + 1 < copied ? (based[2 * seg + 1] ?? 0) : 0;
    const forward = edgeTime[2 * seg] ?? noEdge;
    if (forward !== noEdge) {
      const e = cursor[outA] ?? 0;
      cursor[outA] = e + 1;
      to[e] = inB;
      time[e] = (heldForward > 0 ? heldForward : forward) + (delay[nodeB] ?? 0);
      const ride = bikeRide[2 * seg] ?? Infinity;
      bikeTime[e] = ride;
      if (ride < Infinity) bikeMark[nodeA] = bikeMark[nodeB] = 1;
    }
    const back = edgeTime[2 * seg + 1] ?? noEdge;
    if (back !== noEdge) {
      const e = cursor[outB] ?? 0;
      cursor[outB] = e + 1;
      to[e] = inA;
      time[e] = (heldBack > 0 ? heldBack : back) + (delay[nodeA] ?? 0);
      const ride = bikeRide[2 * seg + 1] ?? Infinity;
      bikeTime[e] = ride;
      if (ride < Infinity) bikeMark[nodeA] = bikeMark[nodeB] = 1;
    }
  }
  tt.zoneOf = room(tt.zoneOf, n, (k) => new Int32Array(k));
  const zoneOf = tt.zoneOf;
  zoneOf.fill(-1, 0, n);
  const compactSources = new Int32Array(TRAVEL_ZONES).fill(-1);
  const secondSources = new Int32Array(TRAVEL_ZONES).fill(-1);
  for (let zone = 0; zone < TRAVEL_ZONES; zone++) {
    const s = sources[zone] ?? NONE;
    if (s === NONE) continue;
    const c = index[s] ?? -1;
    compactSources[zone] = c;
    zoneOf[c] = zone;
    const other = second.get(s);
    if (other === undefined) continue;
    secondSources[zone] = other;
    zoneOf[other] = zone;
  }
  // Each zone's bike source (M6-11): of the nodes in it a bike rides from,
  // the one nearest its middle, the lower id on a tie, as `findSources`
  // finds the car's.
  tt.bikeZoneOf = room(tt.bikeZoneOf, n, (k) => new Int32Array(k));
  const bikeZoneOf = tt.bikeZoneOf;
  bikeZoneOf.fill(-1, 0, n);
  const all = new Int32Array(2 * TRAVEL_ZONES).fill(NONE);
  all.set(sources.subarray(0, TRAVEL_ZONES));
  const bikeSources = new Int32Array(TRAVEL_ZONES).fill(-1);
  const best = new Float64Array(TRAVEL_ZONES);
  const { nodeX, nodeZ } = net;
  const side = CHUNKS_PER_SIDE;
  const size = CHUNK_SIZE;
  for (let node = 0; node < limit; node++) {
    if (bikeMark[node] === 0) continue;
    const x = nodeX[node] ?? 0;
    const z = nodeZ[node] ?? 0;
    const zone = zoneAt(x, z);
    const dx = x - ((zone % side) + 0.5) * size;
    const dz = z - (Math.floor(zone / side) + 0.5) * size;
    const d = dx * dx + dz * dz;
    if (all[TRAVEL_ZONES + zone] === NONE || d < (best[zone] ?? 0)) {
      all[TRAVEL_ZONES + zone] = node;
      best[zone] = d;
    }
  }
  for (let zone = 0; zone < TRAVEL_ZONES; zone++) {
    const node = all[TRAVEL_ZONES + zone] ?? NONE;
    if (node === NONE) continue;
    const c = index[node] ?? -1;
    bikeSources[zone] = c;
    bikeZoneOf[c] = zone;
  }
  return { graph: { size: n, first, to, time, bikeTime, zoneOf, bikeZoneOf }, sources: all, compactSources, secondSources, bikeSources, bikeAt: tt.events };
}

/** A graph `compact` gave or a save stored, with its sources. */
interface Compacted {
  graph: CompactGraph;
  /** Each zone's source node, or NONE, then each zone's bike source. */
  sources: Int32Array;
  compactSources: Int32Array;
  secondSources: Int32Array;
  bikeSources: Int32Array;
  /** The network's events it was compacted at, or -1 for a graph a save stored. */
  bikeAt: number;
}

/**
 * The steps a rebuild too big for one step takes before its first row
 * (#496). The functions that start one run only on a change of roads, and
 * an engine drops the compiled code of a function that has not run for a
 * few collections, so after a quiet spell they run several times slower:
 * on the city of 200,000 residents, about 5 ms to find the sources and 9 ms
 * to compact the graph, against 0.7 ms and 1 ms. Together, in the step
 * after the change, they landed on the slice of zoning cells the new road
 * sent round, and that step passed the tick. So:
 *
 * 1. the step after the change builds nothing, and is left to the cells;
 * 2. the next finds each zone's source;
 * 3. the next compacts the graph.
 *
 * Not balance: no machine may tell them apart, and the ready tick counts
 * them in.
 */
const START_STEPS = 3;

/**
 * The steps a rebuild makes up a share over that a step left to them
 * (#602). On the steps of the soak's city of 200,000 that applied a
 * ZoneCells or a BulldozeBuilding, the command took 2 to 12 ms and the
 * rebuild's share 2 to 6 ms on the slowest CI runners, and together they
 * passed the 20 ms tick. Such a step now settles nothing, and the next
 * eight each settle an eighth of a share more. Not balance: it moves no
 * tick, only which steps build the rows.
 */
const MAKE_UP_STEPS = 8;

/**
 * The shares a rebuild may owe at once (`MAKE_UP_STEPS`). A step that
 * leaves its share while this many are owed settles its own as any step
 * does. It was one until #1014: the step that lands the traffic job's last
 * part leaves its share, and the next step starts the next job and may
 * apply a ZoneCells, so with one share owed that step paid the command,
 * the job's input and a share and a half together.
 */
const MOST_OWED = 2;

/** The first half of starting a rebuild: each zone's source, and the road nodes marked for `compact`. */
function findStart(tt: TravelTimes): void {
  tt.found = findSources(tt).sources;
  tt.foundAt = tt.events;
  tt.foundLimit = nodeIdLimit(tt.net);
}

/**
 * Finds the sources, unless `findStart` has for the roads as they are, and
 * compacts the graph for a rebuild from the roads as they are now, and
 * starts it with no rows built. A segment that came and went since the
 * sources were found, as a command's check may build and take back, finds
 * them again: the marks `compact` reads are theirs. So does a node added
 * since, which the marks do not reach.
 */
function startRebuild(tt: TravelTimes, basis: Float32Array | null): void {
  if (tt.found === null || tt.foundAt !== tt.events || tt.foundLimit !== nodeIdLimit(tt.net)) findStart(tt);
  const sources = tt.found as Int32Array;
  tt.found = null;
  startRows(tt, compact(tt, sources, basis));
}

/**
 * Starts the rows of a rebuild on `compacted`, a graph `compact` gave or a
 * save stored (#605), with no row built, and keeps it in `tt.compacted`, for
 * a save of a dirty rebuild. The bike's rows are left out where the table
 * holds them for these roads already (`bikeAt`): they read no traffic.
 */
function startRows(tt: TravelTimes, compacted: Compacted): void {
  const { graph, sources, compactSources, secondSources, bikeSources, bikeAt } = compacted;
  tt.compacted = { graph, sources, compactSources, secondSources, bikeSources };
  const rows: number[] = [];
  for (let zone = 0; zone < TRAVEL_ZONES; zone++) if ((compactSources[zone] ?? -1) >= 0) rows.push(zone);
  const carRows = rows.length;
  const bikes = !(tt.table !== null && bikeAt >= 0 && tt.bikeAt === bikeAt);
  if (bikes) {
    for (let zone = 0; zone < TRAVEL_ZONES; zone++) if ((bikeSources[zone] ?? -1) >= 0) rows.push(TRAVEL_ZONES + zone);
    // Built over in place from here: they are for no roads until done.
    tt.bikeAt = -1;
  }
  tt.dist = room(tt.dist, graph.size, (k) => new Float64Array(k));
  tt.reached = room(tt.reached, graph.size, (k) => new Int32Array(k));
  // Once a rebuild, in the step that compacts the graph. Each row after
  // resets only the nodes the row before it reached.
  tt.dist.fill(Infinity, 0, graph.size);
  // Built in place over the table in use: nothing reads it until the rebuild is done (`tableOf`).
  tt.table ??= new Uint16Array(2 * TRAVEL_ZONES * TRAVEL_ZONES);
  tt.sources = null;
  tt.rebuild = { graph, sources, compactSources, secondSources, bikeSources, rows: Int32Array.from(rows), carRows, bikeAt, bikes, bikeLimit: longestRideSeconds(), done: 0, open: false, heapSize: 0, left: 0, reachedCount: 0, table: tt.table };
}

/**
 * Starts the search for row `done` of the rebuild: its source pushed,
 * every other node unreached, its part of the table cleared. Resets only
 * the nodes the row before it reached, so a row costs what its search
 * does: a row from a small island of road opens in a few writes, not one
 * for every node in the city.
 */
function openRow(tt: TravelTimes, r: Rebuild): void {
  const zone = r.rows[r.done] ?? 0;
  const bike = zone >= TRAVEL_ZONES;
  const dist = tt.dist;
  const reached = tt.reached;
  for (let k = 0; k < r.reachedCount; k++) dist[reached[k] ?? 0] = Infinity;
  const start = bike ? (r.bikeSources[zone - TRAVEL_ZONES] ?? -1) : (r.compactSources[zone] ?? -1);
  dist[start] = 0;
  reached[0] = start;
  r.reachedCount = 1;
  tt.heapTime[0] = 0;
  tt.heapNode[0] = start;
  r.heapSize = 1;
  // A source where a ramp meets a highway starts from both carriageways. A bike's never does.
  const other = bike ? -1 : (r.secondSources[zone] ?? -1);
  if (other >= 0) {
    dist[other] = 0;
    reached[1] = other;
    r.reachedCount = 2;
    tt.heapTime[1] = 0;
    tt.heapNode[1] = other;
    r.heapSize = 2;
  }
  r.left = bike ? r.rows.length - r.carRows : r.carRows;
  const row = zone * TRAVEL_ZONES;
  r.table.fill(UNREACHED, row, row + TRAVEL_ZONES);
  r.open = true;
}

/**
 * Carries on the search for the open row, one search from its source over
 * the compacted graph, until every source is settled, nothing more can be
 * reached or `budget` nodes are settled. Returns the nodes it settled.
 * Closes the row when its search is done. Ties need no rule: only times are
 * kept, and the quickest time to a node is the same whichever way reaches
 * it first, so where a step stops changes nothing in the table.
 */
function searchRow(tt: TravelTimes, r: Rebuild, budget: number): number {
  const zone = r.rows[r.done] ?? 0;
  const bike = zone >= TRAVEL_ZONES;
  const { first, to } = r.graph;
  // A bike's row rides its own times to its own sources (M6-11), out to the longest ride.
  const time = bike ? r.graph.bikeTime : r.graph.time;
  const zoneOf = bike ? r.graph.bikeZoneOf : r.graph.zoneOf;
  const limit = bike ? r.bikeLimit : Infinity;
  const dist = tt.dist;
  const reached = tt.reached;
  let reachedCount = r.reachedCount;
  let heapTime = tt.heapTime;
  let heapNode = tt.heapNode;
  let heapSize = r.heapSize;
  let left = r.left;
  const row = zone * TRAVEL_ZONES;
  const table = r.table;
  let settled = 0;
  while (heapSize > 0 && left > 0 && settled < budget) {
    const t = heapTime[0] ?? 0;
    const u = heapNode[0] ?? 0;
    // Pop: move the last entry down from the top.
    heapSize--;
    const lt = heapTime[heapSize] ?? 0;
    const ln = heapNode[heapSize] ?? 0;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= heapSize) break;
      if (c + 1 < heapSize && (heapTime[c + 1] ?? 0) < (heapTime[c] ?? 0)) c++;
      if ((heapTime[c] ?? 0) >= lt) break;
      heapTime[i] = heapTime[c] ?? 0;
      heapNode[i] = heapNode[c] ?? 0;
      i = c;
    }
    heapTime[i] = lt;
    heapNode[i] = ln;
    // A stale entry: the node was reached sooner since it was pushed, or settled.
    if (t !== dist[u]) continue;
    dist[u] = -1 - t;
    settled++;
    const target = zoneOf[u] ?? -1;
    // A split source's second carriageway, settled after the first, finds its zone done.
    if (target >= 0 && table[row + target] === UNREACHED) {
      const seconds = Math.floor(t + 0.5);
      table[row + target] = seconds > LONGEST ? LONGEST : seconds;
      if (--left === 0) break;
    }
    const end = first[u + 1] ?? 0;
    for (let e = first[u] ?? 0; e < end; e++) {
      const v = to[e] ?? 0;
      const nt = t + (time[e] ?? 0);
      // A settled node holds -1 minus its time, below any time.
      const was = dist[v] ?? 0;
      // Past the longest ride, or a way a bike does not ride (Infinity), goes nowhere.
      if (!(nt < was) || nt > limit) continue;
      if (was === Infinity) reached[reachedCount++] = v;
      dist[v] = nt;
      if (heapSize === heapTime.length) {
        const grownTime = new Float64Array(heapSize * 2);
        grownTime.set(heapTime);
        const grownNode = new Int32Array(heapSize * 2);
        grownNode.set(heapNode);
        heapTime = tt.heapTime = grownTime;
        heapNode = tt.heapNode = grownNode;
      }
      let j = heapSize++;
      while (j > 0) {
        const p = (j - 1) >> 1;
        if ((heapTime[p] ?? 0) <= nt) break;
        heapTime[j] = heapTime[p] ?? 0;
        heapNode[j] = heapNode[p] ?? 0;
        j = p;
      }
      heapTime[j] = nt;
      heapNode[j] = v;
    }
  }
  r.heapSize = heapSize;
  r.left = left;
  r.reachedCount = reachedCount;
  if (heapSize === 0 || left === 0) {
    r.open = false;
    r.done++;
  }
  return settled;
}

/**
 * Builds more of the rebuild, row after row, until `budget` nodes are
 * settled, and puts the table in place once every row is built.
 */
function advance(tt: TravelTimes, budget: number): void {
  const r = tt.rebuild;
  tt.stepSettled = 0;
  if (!r) return;
  let settled = 0;
  while (r.done < r.rows.length && settled < budget) {
    if (!r.open) openRow(tt, r);
    settled += searchRow(tt, r, budget - settled);
  }
  tt.stepSettled = settled;
  if (r.done < r.rows.length) return;
  tt.table = r.table;
  tt.sources = r.sources;
  if (r.bikes) tt.bikeAt = r.bikeAt;
  tt.rebuild = null;
}

/** Rebuilds the whole table now, from the roads as they are. */
function rebuildNow(tt: TravelTimes, basis: Float32Array | null): void {
  tt.changed = false;
  tt.owed = 0;
  tt.waiting = 0;
  tt.found = null;
  startRebuild(tt, basis);
  advance(tt, Infinity);
}

/**
 * Starts watching the roads for one command (commands.ts, `applyPending`).
 * Only a command the step applies counts as a change of roads, through
 * `endTravelWatch`: a dropped BuildRoadGrid that a street refused built
 * the streets before it and took them back, and a check before a step
 * may build and take back too. Neither leaves the roads changed, and a
 * replay, which sees neither, must give `travelReadyAt` the same ticks.
 */
export function startTravelWatch(state: SimState): void {
  const tt = watched(state.roads);
  tt.touched = false;
  // A change may need the table as it stands to hold as the last whole one
  // (`stepTravel`), and once the command has applied the roads it was
  // built from are gone. So it is built now if nothing has built it, while
  // nothing is being rebuilt. A host's load has built it already; a city
  // that has run from its first tick builds it here, on its first command,
  // with next to no roads. Not while this step's earlier command changed
  // the roads: the table is still the one from before that.
  // On the ready tick of a dirty rebuild, before its step starts the next,
  // the table is the dirty one's, for the roads it began from (#605).
  if (!tt.changed && state.tick >= state.travelReadyAt && (!tt.table || !tt.sources || tt.rebuild || tt.waiting)) {
    if (state.travelDirty) finishDirty(state, tt);
    else rebuildNow(tt, state.travelBasis);
  }
  // A change now would mark the running rebuild dirty (#605), and it needs
  // the graph of the roads it began from, which are gone once the command
  // applies. A rebuild past its start steps has compacted it, unless the
  // city never asked for a table and its rebuild only gave the ready tick:
  // then the table is built whole now, while the roads are those.
  else if (!tt.changed && !state.travelDirty && marksDirty(state) && !tt.rebuild && !tt.waiting && (!tt.table || !tt.sources)) rebuildNow(tt, state.travelBasis);
}

/**
 * Whether a change of roads now marks the running rebuild dirty (#605):
 * one runs, and its start steps are over, so it has compacted the graph of
 * the roads it began from. A change in its start steps, before any row is
 * built, starts it again, as a change on the tick it began always did.
 */
function marksDirty(state: SimState): boolean {
  return state.tick < state.travelReadyAt && state.tick > state.travelStart + START_STEPS;
}

/** A copy of the graph `tt` last compacted and its sources, as `state.travelGraph` holds it (#605). */
function copyGraph(tt: TravelTimes): TravelGraph {
  const c = tt.compacted;
  if (!c) throw new Error("a dirty travel rebuild with no compacted graph");
  const { size, first, to, time, bikeTime, zoneOf, bikeZoneOf } = c.graph;
  const edges = first[size] ?? 0;
  return {
    first: first.slice(0, size + 1),
    to: to.slice(0, edges),
    time: time.slice(0, edges),
    bikeTime: bikeTime.slice(0, edges),
    zoneOf: zoneOf.slice(0, size),
    bikeZoneOf: bikeZoneOf.slice(0, size),
    sources: c.sources.slice(),
    compactSources: c.compactSources.slice(),
    secondSources: c.secondSources.slice(),
    bikeSources: c.bikeSources.slice(),
  };
}

/** Ends the watch `startTravelWatch` began: a command that applied and touched a segment changed the roads. */
export function endTravelWatch(state: SimState, applied: boolean): void {
  const tt = watched(state.roads);
  if (applied && tt.touched) tt.changed = true;
  tt.touched = false;
}

/**
 * Tells the travel times the roads changed outside a command, which no
 * game does (CLAUDE.md rule 2). For tests that build a network directly.
 * The next step gives the change its ready tick, as it would a command's.
 */
export function markRoadsChanged(state: SimState): void {
  watched(state.roads).changed = true;
}

/**
 * Starts a rebuild of the table for the roads as they are and the congested
 * times as they stand (#479), as a change of roads or a landing of the
 * morning peak's assignment asks: copies each segment's congested time into
 * `state.travelBasis`, which the rows read, and gives `state.travelReadyAt`
 * the tick the table is rebuilt by. A small rebuild is done at once, and a
 * bigger one starts over the next `START_STEPS` steps and builds rows from
 * the one after. The table is kept current only once something has built
 * it: a city that never asked has nothing to keep.
 */
function beginRebuild(state: SimState, tt: TravelTimes, basis: Float32Array = congestedBasis(state), roadsChanged = true): void {
  const kept = tt.table !== null;
  // Copied before anything builds over it, from the table as it stood
  // before the tick's first command. A copy this tick already took, in an
  // earlier paused step, is that table. One from an earlier tick, still
  // held because the game paused on or before its ready tick, is older,
  // and the table is whole again. A change during a rebuild keeps the
  // copy it holds, or goes without one when it holds none (a city saved
  // before version 27).
  //
  // A change during a rebuild stamps the copy with this tick: a small
  // change can bring the ready tick back to this one, and a later paused
  // step on it must still see the copy as this tick's, as a replay, which
  // applies the tick's commands in one step, does.
  const held = state.travelLast;
  if (state.tick < state.travelReadyAt) {
    if (held) held.tick = state.tick;
  } else if (held?.tick !== state.tick && tt.table && tt.sources && !tt.rebuild && !tt.waiting) {
    state.travelLast = { table: tt.table.slice(), sources: tt.sources.slice(), tick: state.tick };
  }
  state.travelBasis = basis;
  state.travelStart = state.tick;
  state.travelDirty = false;
  state.travelGraph = null;
  // A landing's rebuild keeps the bike's rows it has (`startRows`), so only a change of roads gives them ticks.
  const ticks = rebuildTicks(tt, roadsChanged);
  tt.rebuild = null;
  tt.owed = 0;
  tt.waiting = 0;
  tt.found = null;
  if (ticks <= 1) {
    // Rebuilt in this step, so readable now, even while an earlier rebuild
    // was due later. Set outright, from the roads as they end the step
    // alone: a replay applies a tick's commands in one step, where the host
    // may have applied them over several paused steps.
    state.travelReadyAt = state.tick;
    if (kept) {
      startRebuild(tt, state.travelBasis);
      advance(tt, Infinity);
    }
    return;
  }
  // This step and the `START_STEPS` after it build no rows, so the rows
  // get `ticks` steps of their own after them.
  state.travelReadyAt = state.tick + ticks + 1 + START_STEPS;
  tt.waiting = kept ? START_STEPS : 0;
}

/**
 * By edge, `2 * seg + dir` for each segment id and direction (#568): each
 * live road segment's congested time in the morning peak the way the edge
 * drives it, as the traffic in state holds it (traffic.ts), its free-flow
 * time where no job's figures hold, and 0 for every other id, with the
 * delay the jams ahead spill back onto it (M5.7-12), plus what the
 * load adds to the junction the edge enters, its delay at no load times the
 * morning's factor less one (M5.7-11): the table adds the delay at no load
 * itself. What a rebuild reads (#479). Rounded to a 32-bit float, about 8 bytes a segment
 * in a save.
 */
export function congestedBasis(state: SimState): Float32Array {
  const net = state.roads;
  const segs = segmentIdLimit(net);
  const basis = new Float32Array(2 * segs);
  // `trafficTime` each way, over locals: one check of whether the figures
  // hold and at most one free-flow time a segment. Two calls a segment ran
  // both twice on every road command's step, and made it 1.4 ms slower on
  // the 200,000 city (#568). `trafficHolds` and `trafficIndex` are written
  // out too: as calls, the loop took about 1.5 ms of a road command's step
  // there with every segment holding its figures (#602).
  const { time, spill, stamp, from } = state.traffic;
  const spilled = spill.length;
  const stamps = stamp.length;
  const covered = from >= 0 ? Math.floor(time.length / TRAFFIC_FIGURES) : 0;
  const at0 = trafficIndex(0, MORNING_PEAK, FORWARD);
  const alive = SEG_ALIVE;
  const road = NETWORK_ROAD;
  const { segFlags, segNetwork } = net;
  for (let seg = 0; seg < segs; seg++) {
    if (((segFlags[seg] as number) & alive) === 0 || segNetwork[seg] !== road) continue;
    const e = 2 * seg;
    if (seg < covered && (seg < stamps ? (stamp[seg] as number) : 0) < from) {
      const at = seg * TRAFFIC_FIGURES + at0;
      // With the delay the jams ahead spill back onto it (M5.7-12), as the next job routes on it.
      basis[e] = (time[at] as number) + (at < spilled ? (spill[at] as number) / SPILL_STEPS : 0);
      basis[e + 1] = (time[at + 1] as number) + (at + 1 < spilled ? (spill[at + 1] as number) / SPILL_STEPS : 0);
    } else basis[e] = basis[e + 1] = freeFlowTime(net, seg, true);
  }
  // A junction's delay at no load the table adds itself; the load adds the rest, on the way in (M5.7-11).
  addJunctionLoad(basis, net, watched(net).junctionDelay, state.traffic.junctionFactor, TRAFFIC_PERIODS, MORNING_PEAK);
  addMainRoads(basis, net, state.traffic.junctionFactor, TRAFFIC_PERIODS, MORNING_PEAK);
  return basis;
}

/** Whether two copies of the congested times hold the same time for every edge. */
function sameBasis(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  for (let e = 0; e < a.length; e++) if (a[e] !== b[e]) return false;
  return true;
}

/**
 * After an assignment that routed the morning peak has landed, in the step
 * of its land tick (step.ts, #479): starts a rebuild on its congested times
 * if none is running, so job matching and the commutes follow congestion at
 * the pace a rebuild allows. One that lands while a rebuild runs starts
 * nothing, and the rebuild under way keeps the copy it took. Nor does one
 * whose times are the copy the last rebuild read, as on roads with no
 * traffic: the table in use was built from them, and a rebuild would build
 * it again, on a big city over many steps.
 */
export function travelAfterAssignment(state: SimState): void {
  if (state.tick < state.travelReadyAt) return;
  const basis = congestedBasis(state);
  if (state.travelBasis && sameBasis(basis, state.travelBasis)) return;
  const tt = watched(state.roads);
  // The table as it stands is the last whole one job matching reads while
  // the rebuild runs, so it is built now if nothing has built it, as a city
  // loaded without `prepareDerived` has not; `startTravelWatch` does the same
  // before a change of roads. From the copy the last rebuild read.
  if (!tt.table || !tt.sources || tt.rebuild || tt.waiting) {
    if (state.travelDirty) finishDirty(state, tt);
    else rebuildNow(tt, state.travelBasis);
  }
  beginRebuild(state, tt, basis, false);
}

/** What is wrong with a saved `travelBasis`, or null. */
export function checkTravelBasis(value: unknown): string | null {
  if (value === null) return null;
  if (!(value instanceof Float32Array)) return "it is not a Float32Array or null";
  if (value.length % 2 !== 0) return "it is not two directions a segment";
  for (const t of value) if (!(t >= 0 && t < Infinity)) return "it holds a time that is not a finite number of seconds of at least 0";
  return null;
}

/**
 * Once a step, paused or not, after the commands. If the roads changed,
 * starts a rebuild (`beginRebuild`). Otherwise settles one share of the
 * nodes of a rebuild under way, or all that is left on the step before the
 * ready tick. A step that applied a command reading the zoning cells
 * (`state.cellReads`) settles none, and the steps after it make its share
 * up (`MAKE_UP_STEPS`, #602): the command and a share together passed the
 * tick on slow machines. Which steps build the rows is derived, so this
 * moves no tick: the table is whole on the ready tick as before.
 *
 * `landingBasis` gives the congested times a rebuild reads while a morning
 * peak's assignment is part way through landing, or null when none is
 * (`landingBasis` in traffic/assign.ts, #592). The parts landed so far hold
 * the new times and the rest the old, and the last part starts no rebuild
 * while this one runs (`travelAfterAssignment`), so a rebuild that read
 * that mix would leave job matching on it for days. It reads the times the
 * whole landing leaves instead. Passed in, so this file need not know the jobs.
 *
 * `jobEnds` is true on a step that will land the last part of a background
 * job (`jobEndsLandingNext` in jobs/jobs.ts). That step pays the part, what
 * the job's kind does once its whole output holds, and the land-value
 * catch-up after it: on the soak's city of 200,000 about 8 ms on the
 * development container and 12 ms on CI's slowest runners, and with a
 * share of the rows on top it passed the tick (#1014). It leaves its share
 * to the steps after it, as a step that applied a command does.
 */
export function stepTravel(state: SimState, landingBasis: (state: SimState, delay: Float64Array) => Float32Array | null = () => null, jobEnds = false): void {
  const tt = watched(state.roads);
  tt.stepSettled = 0;
  const changed = tt.changed;
  if (tt.changed) {
    tt.changed = false;
    if (marksDirty(state)) {
      // A change once the running rebuild's start steps are over marks it
      // dirty and moves no tick (#605): the rebuild finishes the table for
      // the roads it began from, and its ready tick starts the next. State
      // takes a copy of the graph it builds on, about 1 MB on the city of
      // 200,000, once a dirty rebuild: a city saved, loaded or copied from
      // here has only the roads as they are now. Nothing compacts again
      // until the ready tick, so `tt.compacted` is that graph. Only
      // `markRoadsChanged`, which no game calls, gets here with no graph
      // taken from the roads it began from: those roads are then built from
      // as they are.
      if (!state.travelDirty) {
        if (tt.waiting > 0) {
          tt.waiting = 0;
          startRebuild(tt, state.travelBasis);
        } else if (!tt.rebuild && (!tt.table || !tt.sources)) rebuildNow(tt, state.travelBasis);
        state.travelGraph = copyGraph(tt);
        state.travelDirty = true;
      }
    } else {
      // Nothing running, or a change in its start steps, before any row is
      // built: it starts again. A change on the tick it began does, so a
      // host that applies a tick's commands over paused steps and a replay
      // that applies them in one step agree.
      beginRebuild(state, tt, landingBasis(state, tt.junctionDelay) ?? congestedBasis(state));
      return;
    }
  }
  if (state.travelDirty && state.tick >= state.travelReadyAt) {
    // The dirty rebuild's table is whole, for the roads it began from: it
    // is the last whole one while the next, from the roads as they are,
    // runs from this tick.
    finishDirty(state, tt);
    beginRebuild(state, tt, landingBasis(state, tt.junctionDelay) ?? congestedBasis(state));
    return;
  }
  const ticksLeft = state.travelReadyAt - state.tick;
  if (tt.waiting > 0) {
    if (ticksLeft > 1) {
      // One part of the start is this step's share (`START_STEPS`).
      const part = tt.waiting--;
      if (part === 2) findStart(tt);
      else if (part === 1) startRebuild(tt, state.travelBasis);
      return;
    }
    // The last step before the ready tick, as after a load part way: all of it now.
    tt.waiting = 0;
    startRebuild(tt, state.travelBasis);
  }
  const r = tt.rebuild;
  if (!r) return;
  if (ticksLeft <= 1) {
    advance(tt, Infinity);
    return;
  }
  // A step's share: no row settles more nodes than a road reaches, and the
  // ticks were given at one share a tick for every row, so the rows are
  // done by the last step and it has at most a share left (#326).
  const share = ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick;
  // A step that applied a command reading the zoning cells leaves its
  // share to the steps after it, unless `MOST_OWED` are owed already (#602), and so
  // does one that changed the roads while a rebuild runs (#605): before
  // #605 that step started a new rebuild and built no rows, and paying the
  // command, the copy of the graph and a share together passed the tick on
  // CI's runners. So does one that lands a job's last part (#1014).
  if ((state.cellReads > 0 || changed || jobEnds) && tt.owed + share <= MOST_OWED * share) {
    tt.owed += share;
    return;
  }
  const extra = tt.owed < share / MAKE_UP_STEPS ? tt.owed : Math.ceil(share / MAKE_UP_STEPS);
  advance(tt, share + extra);
  tt.owed = tt.rebuild ? Math.max(0, tt.owed - Math.max(0, tt.stepSettled - share)) : 0;
}

/**
 * At the end of a step that is not paused, after job matching and before
 * the tick moves on: lets the last whole table go once the rebuild is
 * ready. A paused step keeps it, as a later command on the same tick may
 * still need it (`stepTravel`). So a small change, ready in its own step,
 * holds no copy past the step that applied it unless the game is paused.
 */
export function endTravelStep(state: SimState): void {
  if (state.travelLast && state.tick >= state.travelReadyAt) state.travelLast = null;
}

/**
 * Whether the sim may read travel times: no change of roads is still being
 * rebuilt. Before then a reader does without them.
 */
export function travelTimesReady(state: SimState): boolean {
  return state.tick >= state.travelReadyAt;
}

/**
 * The table a reader that cannot wait for a rebuild may use: the table for
 * the roads as they are once it is ready, until then the last whole one
 * (`state.travelLast`), or null when the city holds none, as one saved
 * mid-rebuild before version 27 does. Arranged as `travelTimeTable`'s.
 * Read only.
 */
export function readableTravelTimes(state: SimState): { table: Uint16Array; sources: Int32Array } | null {
  if (travelTimesReady(state)) return tableOf(state);
  const last = state.travelLast;
  return last ? { table: last.table, sources: last.sources } : null;
}

/** What is wrong with a saved `travelLast`, or null. */
export function checkTravelLast(value: unknown, tick: number): string | null {
  if (value === null) return null;
  if (typeof value !== "object" || value === undefined) return "it is not a table or null";
  const { table, sources, tick: at, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length !== 0) return "it has fields it should not";
  if (!(table instanceof Uint16Array) || table.length !== 2 * TRAVEL_ZONES * TRAVEL_ZONES) return "its table is not one entry for each pair of zones, by car and by bike";
  if (!(sources instanceof Int32Array) || sources.length !== 2 * TRAVEL_ZONES) return "its sources are not one for each zone, by car and by bike";
  if (!Number.isSafeInteger(at) || (at as number) < 0 || (at as number) > tick) return "the tick it was copied on is not a whole number up to the city's tick";
  return null;
}

/**
 * The table, whole and built on first use: for the roads as they are now,
 * or, while the rebuild is dirty (#605), for the roads it began from.
 */
function tableOf(state: SimState): { table: Uint16Array; sources: Int32Array } {
  const tt = watched(state.roads);
  // Between a command that changed the roads and `stepTravel` in the same
  // step: a read here would rebuild and swallow the change, and the step
  // would never give it a ready tick.
  if (tt.changed) throw new Error("the roads changed in this step and the travel times have not caught up");
  if (state.travelDirty) finishDirty(state, tt);
  // A change the step has not seen yet, or a rebuild cut short: only outside the step.
  else if (!tt.table || !tt.sources || tt.rebuild || tt.waiting) rebuildNow(tt, state.travelBasis);
  return { table: tt.table as Uint16Array, sources: tt.sources as Int32Array };
}

/**
 * Makes the table of a dirty rebuild whole (#605): the rows still to build,
 * or, in a city loaded from a save or copied, whose travel times hold none,
 * all of them, on the graph state took when the rebuild turned dirty
 * (`state.travelGraph`). The roads have changed since, so they cannot.
 */
function finishDirty(state: SimState, tt: TravelTimes): void {
  if (!tt.rebuild && tt.table && tt.sources && !tt.waiting) return;
  if (!tt.rebuild) {
    const saved = state.travelGraph;
    if (!saved) throw new Error("a dirty travel rebuild with no graph in state");
    const graph: CompactGraph = { size: saved.zoneOf.length, first: saved.first, to: saved.to, time: saved.time, bikeTime: saved.bikeTime, zoneOf: saved.zoneOf, bikeZoneOf: saved.bikeZoneOf };
    tt.waiting = 0;
    tt.found = null;
    startRows(tt, { graph, sources: saved.sources, compactSources: saved.compactSources, secondSources: saved.secondSources, bikeSources: saved.bikeSources, bikeAt: -1 });
  }
  advance(tt, Infinity);
}

/** What is wrong with a saved `travelStart`, `travelDirty` and `travelGraph`, or null. */
export function checkTravelRebuild(start: unknown, dirty: unknown, saved: unknown, tick: number, readyAt: number): string | null {
  if (!Number.isSafeInteger(start) || (start as number) < -1 || (start as number) > tick) return "the tick its rebuild started on is not -1 or a whole number up to the city's tick";
  if (typeof dirty !== "boolean") return "whether its rebuild is dirty is not true or false";
  if (dirty && tick > readyAt) return "its rebuild is dirty after its ready tick";
  if (dirty !== (saved !== null)) return dirty ? "its rebuild is dirty with no graph: a save stores it" : "it has a rebuild's graph with no dirty rebuild";
  if (saved === null) return null;
  if (typeof saved !== "object" || saved === undefined) return "its rebuild's graph is not a graph or null";
  const { first, to, time, bikeTime, zoneOf, bikeZoneOf, sources, compactSources, secondSources, bikeSources, ...rest } = saved as Record<string, unknown>;
  if (Object.keys(rest).length !== 0) return "its rebuild's graph has fields it should not";
  if (!(zoneOf instanceof Int32Array) || !(first instanceof Int32Array) || first.length !== zoneOf.length + 1) return "its rebuild's graph does not have one edge start for each node and one more";
  const size = zoneOf.length;
  if (!(to instanceof Int32Array) || !(time instanceof Float64Array) || to.length !== time.length) return "its rebuild's graph does not have one end and one time for each edge";
  if (first[0] !== 0 || first[size] !== to.length) return "its rebuild's graph's edges do not start at 0 and end with the last";
  for (let i = 0; i < size; i++) if ((first[i] as number) > (first[i + 1] as number)) return "its rebuild's graph's edge starts go back";
  for (const v of to) if (!(v >= 0 && v < size)) return "its rebuild's graph has an edge to no node";
  for (const t of time) if (!(t >= 0 && t < Infinity)) return "its rebuild's graph has an edge time that is not a finite number of seconds of at least 0";
  if (!(bikeTime instanceof Float64Array) || bikeTime.length !== to.length) return "its rebuild's graph does not have one bike time for each edge";
  for (const t of bikeTime) if (!(t >= 0)) return "its rebuild's graph has a bike time that is not a number of seconds of at least 0, or Infinity";
  if (!(bikeZoneOf instanceof Int32Array) || bikeZoneOf.length !== size) return "its rebuild's graph does not have one bike zone for each node";
  for (const z of zoneOf) if (!(z >= -1 && z < TRAVEL_ZONES)) return "its rebuild's graph has a node the source of no zone";
  for (const z of bikeZoneOf) if (!(z >= -1 && z < TRAVEL_ZONES)) return "its rebuild's graph has a node the bike source of no zone";
  if (!(sources instanceof Int32Array) || sources.length !== 2 * TRAVEL_ZONES) return "its rebuild's graph's sources are not one for each zone, by car and by bike";
  for (const [name, a] of [["compactSources", compactSources], ["secondSources", secondSources], ["bikeSources", bikeSources]] as const) {
    if (!(a instanceof Int32Array) || a.length !== TRAVEL_ZONES) return `its rebuild's graph's ${name} are not one for each zone`;
  }
  for (const a of [compactSources, secondSources, bikeSources] as Int32Array[]) for (const v of a) if (!(v >= -1 && v < size)) return "its rebuild's graph has a source that is no node";
  return null;
}

/** Builds the whole table again now, as a load does. For the bench. */
export function rebuildTravelTimesNow(state: SimState): void {
  rebuildNow(watched(state.roads), state.travelBasis);
}

/** Builds the table now if there is none, so a host's load pays for it and not a tick. */
export function prepareTravelTimes(state: SimState): void {
  tableOf(state);
}

function checkZone(zone: number): void {
  if (!Number.isInteger(zone) || zone < 0 || zone >= TRAVEL_ZONES) throw new RangeError(`no travel zone ${zone}`);
}

/**
 * Seconds to drive from zone `from` to zone `to` at the morning peak, or null for no
 * route: a zone with no road, or no way between them. Within one zone, the
 * fixed `sameZoneSeconds`. Throws while the table is still being rebuilt
 * (`travelTimesReady`).
 */
export function zoneTravelTime(state: SimState, from: number, to: number): number | null {
  checkZone(from);
  checkZone(to);
  if (!travelTimesReady(state)) throw new Error("travel times are still being rebuilt after a change of roads");
  const { table, sources } = tableOf(state);
  if (sources[from] === NONE || sources[to] === NONE) return null;
  if (from === to) return ROUTING_BALANCE.travelTimes.sameZoneSeconds;
  const seconds = table[from * TRAVEL_ZONES + to] ?? UNREACHED;
  return seconds === UNREACHED ? null : seconds;
}

/** The travel zone of building `id`: the chunk its lot's centre is in. Throws for no such building. */
export function buildingTravelZone(state: SimState, id: number): number {
  const zone = buildingChunk(state, id);
  if (zone === NO_BUILDING) throw new RangeError(`building ${id} does not exist`);
  return zone;
}

/** The entry `travelTimeTable` holds for a pair of zones with no route between them. */
export const NO_ROUTE_SECONDS = UNREACHED;

/**
 * The whole table and each zone's source, for a reader that asks many
 * times a tick (job matching, M3-09): seconds from zone `a` to zone `b` at
 * `a * TRAVEL_ZONES + b`, NO_ROUTE_SECONDS for no route, and a zone with
 * no source (NONE) answers no route to or from anywhere. Within one zone
 * a reader gives `sameZoneSeconds`, as `zoneTravelTime` does, whatever
 * the table holds there. Read only: the arrays are the table's own. Throws
 * while the table is still being rebuilt (`travelTimesReady`).
 */
export function travelTimeTable(state: SimState): { table: Uint16Array; sources: Int32Array } {
  if (!travelTimesReady(state)) throw new Error("travel times are still being rebuilt after a change of roads");
  return tableOf(state);
}

/** Seconds to drive from building `from` to building `to` at the morning peak, read from their zones, or null for no route. */
export function buildingTravelTime(state: SimState, from: number, to: number): number | null {
  return zoneTravelTime(state, buildingTravelZone(state, from), buildingTravelZone(state, to));
}

/** Each zone's source node, NONE for a zone with none. For tests and the debug view. */
export function travelZoneSources(state: SimState): Int32Array {
  return tableOf(state).sources.slice(0, TRAVEL_ZONES);
}

/** Each zone's bike source node (M6-11), NONE for a zone with none. For tests. */
export function bikeZoneSources(state: SimState): Int32Array {
  return tableOf(state).sources.slice(TRAVEL_ZONES);
}

/**
 * Seconds riding from zone `from` to zone `to` (M6-11), penalties in, from
 * the table's bike rows, or null past the longest ride or where either zone
 * has no bike source. Null within one zone. Throws while the table is
 * still being rebuilt (`travelTimesReady`). For tests.
 */
export function zoneRideTime(state: SimState, from: number, to: number): number | null {
  checkZone(from);
  checkZone(to);
  if (!travelTimesReady(state)) throw new Error("travel times are still being rebuilt after a change of roads");
  const { table, sources } = tableOf(state);
  if (from === to || sources[TRAVEL_ZONES + from] === NONE || sources[TRAVEL_ZONES + to] === NONE) return null;
  const seconds = table[(TRAVEL_ZONES + from) * TRAVEL_ZONES + to] ?? UNREACHED;
  return seconds === UNREACHED ? null : seconds;
}

/** The rebuild's size as kept from the network's events: nodes and zones a road reaches, and the most the bike's rows settle (M6-11). For tests. */
export function travelRebuildSize(state: SimState): { nodes: number; zones: number; bikeMost: number } {
  const tt = watched(state.roads);
  return { nodes: tt.roadNodes, zones: tt.roadZones, bikeMost: bikeRowsMost(tt) };
}

/** Nodes the last step's share of a rebuild settled, 0 for a step that built no rows. For tests. */
export function travelStepSettled(state: SimState): number {
  return watched(state.roads).stepSettled;
}

/** Bytes the table holds, and the buffers kept for rebuilding it. For the bench. */
export function travelTimesBytes(state: SimState): { table: number; buffers: number } {
  const tt = live.get(state.roads);
  if (!tt) return { table: 0, buffers: 0 };
  const buffers = [tt.mark, tt.index, tt.junctionDelay, tt.first, tt.cursor, tt.to, tt.time, tt.bikeTime, tt.zoneOf, tt.bikeZoneOf, tt.bikeMark, tt.dist, tt.reached, tt.heapTime, tt.heapNode];
  return { table: (tt.table?.byteLength ?? 0) + (tt.sources?.byteLength ?? 0), buffers: buffers.reduce((sum, a) => sum + a.byteLength, 0) };
}
