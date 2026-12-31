// Assignment (M5-13, PRD "Assignment"): the trips load onto the roads as
// flows, and each road segment gets a volume and a congested time in each
// period and each direction (M5-29, #568).
//
// A background job (jobs/jobs.ts, M5-11), once a game day. On its start
// tick `input` copies the trips' input (trips.ts), the node lists, and the
// volumes and times in state as they hold for each segment (traffic.ts).
// Each job routes the periods `schedule` in traffic.json gives its start's
// game day (`assignmentPeriods`, #569), and a period it does not route
// keeps its figures. `run` builds the traffic zones and the trip table from
// the copy once, then for each period:
//
// 1. routes the trips on the congested graph: a road edge costs the
//    segment's time in state the way the edge drives it, plus the delay
//    of the junction it enters
//    (roads/junctions.ts), in whole route steps of `routeStepSeconds`, an
//    eighth of a second: a difference in congestion smaller than that never
//    moves a route, which a fixed blend share would otherwise flip between
//    near-equal routes every day. A trip to a destination within
//    `nearZones` of its origin is routed by a search from its origin zone's
//    joins, each at its start time (zones.ts). A longer trip shares one
//    search with every long trip from its group of `groupZones` by
//    `groupZones` zones, started from all the group's joins at once, and
//    drives from its own zone to the join that search's route leaves the
//    group from (#478, `assignPeriod`). A search runs until every node its
//    destinations can arrive at is settled. A destination zone is reached at
//    the join where the drive to it plus the join's start time is least,
//    the lower node on a tie; an outside connection at its node;
// 2. puts each pair's cars, commutes, shopping and freight together, on
//    every segment of its route, in the direction the route drives it: an
//    all-or-nothing pass. A truck, a freight trip, loads as `carsPerTruck`
//    cars (M5.7-08), so the volume is in cars' worth and the freight part
//    beside it counts trucks. The routes from one search form a tree, so the
//    cars are carried back up it from each destination's node, in whole
//    thousandths of a car, and sum exactly in any order. A trip inside one
//    zone goes on the zone's own streets, those of a joining type on the
//    ground at its joining nodes, shared out by length, and on a two-way
//    street half each way. A pair no route joins (a one-way the wrong way:
//    the trips count a road joined both ways) puts its cars nowhere;
// 3. blends the pass into the volumes the city has, new = old + share x
//    (pass - old), the freight part apart. The share is `blendShareOf` the
//    period's age as it was on the start tick (M5.7-10): a half while the
//    age is under `blendHold` in traffic.json, then less each pass down to
//    `blendFloor`, so near-equal routes stop taking turns. Then each direction's time is the BPR curve on its blended
//    volume, t = t0 x (1 + alpha x (v/c)^4), the fourth power as two
//    multiplications and c the lanes that way times `capacityPerLane` over
//    the period's hours (#568).
//
// Beside the trip table, `run` works out the day's balance once (trade.ts,
// M5.7-06): what the city makes, uses, imports and exports, by zone. It
// lands with the zones' figures on the last part.
//
// `apply` writes the output to every segment no command touched since the
// job started (traffic.ts), and the rest read as empty at free-flow time
// until the next job. It lands in `landTicks` parts, one a tick, each every
// `landTicks`th segment id, the last `landAfterTicks` after the start
// (#592), so no one step carries the whole of it.
//
// The periods are independent once the table is built, so the job splits
// into one part a period (`ASSIGNMENT_JOB.parts`, #569), apart from the parts it lands in. A host with
// several job workers builds the table in one, hands each other worker the
// roads, the zones, the table and its periods' figures, and puts the parts
// back together in period order. Each part is a pure function of what it is
// handed, which is the same on every host, so the output is the same bytes
// whether one worker, four or the step itself ran it.
//
// The search breaks every tie by id as M1's does (routing.ts): of two ways
// into a node at the same time the one over the lower segment wins, and
// every edge costs at least a step, so the order it settles nodes due at
// the same time changes nothing. So the route, and with it the output,
// never depends on the machine or on where the job ran. Nothing is kept
// from one job to the next but state. Exact arithmetic only (CLAUDE.md
// rule 6).

import { junctionDelaySeconds, junctionTypeOf } from "../roads/junctions";
import { mainRoadOf } from "../roads/main-road";
import { LEVEL_GROUND, NETWORK_ROAD, NODE_ALIVE, NODE_SWITCHED, NONE, SEG_ALIVE, SEG_FIXED, nodeIdLimit, segmentIdLimit, type RoadNetwork } from "../roads/network";
import { carriagewaysOf } from "../roads/carriageways";
import { SPLIT_NONE, roadTypeFlags, roadTypesOf, type HasRoadTypes } from "../roads/types";
import { freeFlowTime } from "../roads/routing";
import type { SimState } from "../state";
import TIME from "../../balance/time.json" with { type: "json" };
import type { BackgroundJobKind, JobArray, JobData, JobParts } from "../jobs/jobs";
import { JUNCTION_TYPES, PERIODS, TRAFFIC_BALANCE } from "./balance";
import { shopJobsByZone } from "../economy/tax";
import { FORWARD, MORNING_PEAK, ROUTED_PASSES, SPILL_STEPS, blendShareOf, carsWorth, TRAFFIC_FIGURES, TRAFFIC_PERIODS, directionLanes, finiteFigures, tradeProblem, trafficIndex, trafficSlots, type TrafficState } from "./traffic";
import { CAR_UNITS, OUTSIDE_DESTINATION, TRIP_CLASSES, noTrips, noWalking, piecesOf, tripZonesOf, tripsInput, tripsOf, type ClassTrips, type TripTable, type TripsInput } from "./trips";
import { NO_ZONE, TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, trafficZoneAt, type TrafficZones } from "./zones";
import { tradeOf, type TradeBalance } from "./trade";
import { addJunctionLoad, addMainRoads, factorAt, junctionFactorOf, packFactor, refactorJunctions, writeJunctionFactors, type JunctionRoads } from "./junction-load";
import { spillBack, type SpillRoads } from "./spill-back";
import { TURN_BACK, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, turnAt } from "./turns";
import { MODES, MODE_BUS, MODE_CYCLING, MODE_DRIVING, MODE_WALKING } from "./modes";
import { BIKE_OUTPUT_KEYS, CyclingSearch, bikeOutputOf, bikeTripsOf, bikeTripsOfOutput, checkBikeTrips, createBikeTrips, cyclingNetworkOf, type BikeOutput } from "./cycling";
import { BUS_OUTPUT_KEYS, BusSearch, busNetworkOf, busOutputOf, busRidersOf, busTripsOfOutput, checkBusTrips, createBusTrips, type BusOutput } from "../transit/bus-trips";
import { landedCrowds } from "../transit/crowding";
import { HELD_LINE_KEYS, LINE_OUTPUT_KEYS, checkLineOutput, createLinePaths, landedLinePaths, lineOutputOf, linePathsOfOutput, linesInput, routeLines, type HeldLines, type LineOutput, type LinePathState, type LinesInput } from "../transit/line-paths";

const P = TRAFFIC_PERIODS;
/** Figures a segment has in state's per-period arrays: each period's two directions. */
const FIGURES = TRAFFIC_FIGURES;

/** What the job copies out of state on its start tick, but the figures. */
export interface AssignmentRoads extends TripsInput {
  /** The node lists the search walks (roads/network.ts). */
  nodeFirstSeg: Int32Array;
  segNextA: Int32Array;
  segNextB: Int32Array;
  segLength: Float64Array;
  /** Each node's height, for the hills a bike climbs (M6-11, cycling.ts). */
  nodeHeight: Float64Array;
  /** Each segment's control point, for the direction a ramp joins a highway in (roads/carriageways.ts). */
  segCX: Float64Array;
  segCZ: Float64Array;
  /** The start tick. */
  start: Float64Array;
  /** The periods this job routes, ascending: those its start's game day is given (`assignmentPeriods`). */
  periods: Float64Array;
  /** By period, every period: its age on the start tick (`TrafficState.blendAge`, M5.7-10), which sets the share its pass is blended at. */
  blendAge: Float64Array;
  /**
   * By node and period, every period, `node * TRAFFIC_PERIODS + period`:
   * the factor on each junction's delay on the start tick
   * (`TrafficState.junctionFactor`, M5.7-11), which the pass routes on. A
   * node past its end reads 1. In whole steps over 1 (`packFactor`).
   */
  junctionFactor: Uint16Array;
}

/**
 * What the job's work reads: its input with the figures of the periods it
 * routes picked out of state's (`routedFigures`).
 */
export interface RoutedInput extends AssignmentRoads {
  /**
   * By segment, period routed and direction, `figureIndex(seg, k, dir, n)`
   * for the `k`th of the `n` periods in `periods`: the volume, its freight
   * part and the time of the segment driven that way, as they hold on the
   * start tick (traffic.ts), 0 for a segment that is not a live road. The
   * time is the BPR time with the delay spilled back onto it then
   * (`TrafficState.spill`, M5.7-12): what the pass routes on. For
   * one period that is by edge, `2 * seg + dir` as `RouteRows` names them;
   * for all four it is state's own order (`trafficIndex`).
   */
  volume: Float64Array;
  freight: Float64Array;
  time: Float64Array;
}

/**
 * What the job copies out of state on its start tick. The figures are
 * state's own, every period, in one copy each: picking out the periods
 * routed and mending the segments that do not hold their figures is the
 * work's (`routedFigures`), not the step's: done in the step, segment by
 * segment, that took about 1.7 ms of the start tick's 2.8 ms on the 200,000
 * city, and the whole copies take about 0.9 ms (#612).
 */
export interface AssignmentInput extends AssignmentRoads, LinesInput, HeldLines {
  /** State's `volume`, `freight` and `time` for the segment ids below the id limit, in state's order (`trafficIndex`), or all of them where they are shorter. */
  heldVolume: Float64Array;
  heldFreight: Float64Array;
  heldTime: Float64Array;
  /** State's `spill` the same way (M5.7-12): whole hundredths of a second, which `routedFigures` adds to the time. */
  heldSpill: Uint16Array;
  /** State's stamps for the segment ids below the id limit, or all of them where they are fewer: a segment stamped at or after `heldFrom` does not hold its figures. */
  stamp: Float64Array;
  /** State's `from`, one figure: -1 before any assignment landed. */
  heldFrom: Float64Array;
}

/**
 * The roads a search walks and prices: the job's copy, or a network itself
 * with its outside connections (routes.ts, #489).
 */
export type RouteGraph = Pick<
  AssignmentInput,
  "nodeX" | "nodeZ" | "nodeFlags" | "nodeFirstSeg" | "segNextA" | "segNextB" | "segA" | "segB" | "segCX" | "segCZ" | "segType" | "segNetwork" | "segFlags" | "connections" | "typeClass" | "typeSlots" | "typeNumber"
>;

/**
 * What the job gives: by `figureIndex(seg, k, dir, n)`, for every segment id
 * when it started and the `k`th of the `n` periods it routed. `apply` keeps
 * the other periods' figures.
 */
export interface AssignmentOutput extends JobData, LineOutput, BusOutput, BikeOutput {
  /** The start tick, for `apply` to tell which segments changed since, and the periods routed, ascending. */
  start: Float64Array;
  periods: Float64Array;
  volume: Float64Array;
  freight: Float64Array;
  time: Float64Array;
  /** The times the pass routed on: `input.time`, the spilled back delay in it. */
  routed: Float64Array;
  /**
   * The delay the pass's directions over capacity hand back onto the ones
   * that feed them, in whole hundredths of a second (M5.7-12,
   * spill-back.ts), worked out from the blended volumes. The next job routes
   * on `time` plus it. Empty in the output of a job saved before version 59,
   * which lands none.
   */
  spill: Uint16Array;
  /**
   * By node and period routed, `node * n + k`, for every node id when it
   * started (M5.7-11): the factor on the junction's delay from the load the
   * blended volumes put into it (junction-load.ts), which the next job routes
   * on. Empty in the output of a job saved before version 57, which leaves
   * the periods it routed at 1.
   */
  junctionFactor: Float64Array;
  /** By traffic zone, from the trip table (#480): shopping cars a day bound for its shops, in thousandths. */
  shopTrips: Float64Array;
  /** The city's shopping cars a day, in thousandths: bound for a shop, with none in reach, or with no road. One figure. */
  shopTripsMade: Float64Array;
  /**
   * By traffic zone and mode (M6-07, `TrafficState.modeTrips`): the trips a
   * day out of the zone by each mode, in thousandths of a person. Empty in
   * the output of a job saved before version 63, which lands none.
   */
  modeTrips: Float64Array;
  /** By traffic zone and period routed, `zone * n + k`: its freight's vehicle-seconds on its routes at the times routed on, and on the same routes at free-flow times (#480). */
  freightCongested: Float64Array;
  freightFree: Float64Array;
  /**
   * The day's balance (M5.7-06, trade.ts): by traffic zone, `TRADE_FIGURES`
   * each, and the city's totals, in whole thousandths of a load. Empty in
   * the output of a job saved before version 53, which lands none.
   */
  trade: Float64Array;
  tradeTotals: Float64Array;
}

/** Where the figure of segment `seg`, the `k`th of `n` periods and direction `dir` is in a job's input and output: by edge for one period, state's own order for all four. */
export function figureIndex(seg: number, k: number, dir: number, n: number): number {
  return (seg * n + k) * 2 + dir;
}

/**
 * The periods the job started on `tick` routes, ascending: those
 * traffic.json `schedule` gives its game day, the days taken in turn
 * (#569). Read at each call, as `GROUP_SIDE` is, so a run that changes the
 * schedule after the sim loaded routes by the new one.
 */
export function assignmentPeriods(tick: number): readonly number[] {
  const days = TRAFFIC_BALANCE.assignment.schedule.days;
  const day = days[Math.floor(tick / TIME.ticksPerDay) % days.length] ?? [];
  return day.map((name) => PERIODS.indexOf(name));
}

/** Whether the job started on `tick` routes period `period`. */
export function assignmentRoutes(tick: number, period: number): boolean {
  return assignmentPeriods(tick).includes(period);
}

/**
 * Copies what the job reads out of `state` as it is now, to route the
 * periods `periods`, ascending: those the start's game day is given unless
 * named. Fresh arrays; writes nothing.
 */
export function assignmentInput(state: SimState, periods: readonly number[] = assignmentPeriods(state.tick)): AssignmentInput {
  const net = state.roads;
  const segs = segmentIdLimit(net);
  const t = state.traffic;
  const figures = Math.min(t.volume.length, segs * FIGURES);
  return {
    ...tripsInput(state),
    nodeFirstSeg: net.nodeFirstSeg.slice(0, nodeIdLimit(net)),
    segNextA: net.segNextA.slice(0, segs),
    segNextB: net.segNextB.slice(0, segs),
    segLength: net.segLength.slice(0, segs),
    nodeHeight: net.nodeHeight.slice(0, nodeIdLimit(net)),
    segCX: net.segCX.slice(0, segs),
    segCZ: net.segCZ.slice(0, segs),
    heldVolume: t.volume.slice(0, figures),
    heldFreight: t.freight.slice(0, figures),
    heldTime: t.time.slice(0, figures),
    heldSpill: t.spill.slice(0, Math.min(t.spill.length, figures)),
    stamp: t.stamp.slice(0, Math.min(t.stamp.length, segs)),
    heldFrom: Float64Array.of(t.from),
    start: Float64Array.of(state.tick),
    periods: Float64Array.from(periods),
    blendAge: t.blendAge.slice(),
    junctionFactor: t.junctionFactor.slice(),
    // The stops and lines, whose paths the job finds (M6-08).
    ...linesInput(state.stops, state.lines, state.linePaths, state.lineCrowds),
  };
}

/**
 * `input` with the figures of the periods it routes picked out of state's,
 * as `RoutedInput` lays them out: a segment that holds its figures
 * (`trafficHolds`) has them, a live road segment that does not has no cars
 * and its free-flow time, and anything else 0. The work's first step, in
 * the worker. An input that has its figures picked already is returned as
 * it is.
 */
export function routedFigures(input: AssignmentInput | RoutedInput): RoutedInput {
  if (!("heldVolume" in input)) return input;
  const { heldVolume: held, heldFreight, heldTime, heldSpill, stamp, heldFrom, ...rest } = input;
  const segs = input.segFlags.length;
  const n = input.periods.length;
  const size = 2 * n * segs;
  const from = heldFrom[0] ?? -1;
  const { segFlags, segNetwork } = input;
  const figures = held.length;
  const spilled = heldSpill.length;
  const stamps = stamp.length;
  // Every period is state's own order: the figures come over in one copy
  // each, and the loop below mends the segments where they do not hold.
  const all = n === P && Array.prototype.every.call(input.periods, (p: number, k: number) => p === k);
  const volume = new Float64Array(size);
  const freight = new Float64Array(size);
  const time = new Float64Array(size);
  const copied = all && from >= 0 ? Math.min(figures, size) : 0;
  if (copied > 0) {
    volume.set(held.subarray(0, copied));
    freight.set(heldFreight.subarray(0, copied));
    time.set(heldTime.subarray(0, copied));
  }
  // Where each period's pair sits in a segment's figures: `trafficIndex(seg, period, FORWARD)` less the segment's start.
  const offset = Int32Array.from(input.periods, (p) => trafficIndex(0, p, FORWARD));
  // The free-flow time reads the type, network and length, which the input has.
  const net = input as unknown as RoadNetwork;
  for (let seg = 0; seg < segs; seg++) {
    const at = 2 * n * seg;
    const road = ((segFlags[seg] ?? 0) & SEG_ALIVE) !== 0 && segNetwork[seg] === NETWORK_ROAD;
    const holds = road && from >= 0 && (seg + 1) * FIGURES <= figures && (seg < stamps ? (stamp[seg] ?? 0) : 0) < from;
    if (holds) {
      const base = seg * FIGURES;
      for (let k = 0; k < n; k++) {
        const i = base + (offset[k] as number);
        const o = at + 2 * k;
        if (!all) {
          volume[o] = held[i] as number;
          freight[o] = heldFreight[i] as number;
          time[o] = heldTime[i] as number;
          volume[o + 1] = held[i + 1] as number;
          freight[o + 1] = heldFreight[i + 1] as number;
          time[o + 1] = heldTime[i + 1] as number;
        }
        // The delay the jams ahead spilled back onto it (M5.7-12): the pass routes on the time with it.
        const forward = i < spilled ? (heldSpill[i] as number) : 0;
        const backward = i + 1 < spilled ? (heldSpill[i + 1] as number) : 0;
        if (forward > 0) time[o] = (time[o] as number) + forward / SPILL_STEPS;
        if (backward > 0) time[o + 1] = (time[o + 1] as number) + backward / SPILL_STEPS;
      }
    } else if (road) {
      const t0 = freeFlowTime(net, seg, true);
      for (let o = at; o < at + 2 * n; o++) {
        volume[o] = 0;
        freight[o] = 0;
        time[o] = t0;
      }
    } else if (at < copied) {
      for (let o = at; o < at + 2 * n; o++) volume[o] = freight[o] = time[o] = 0;
    }
  }
  return { ...rest, volume, freight, time };
}

// ---- Rules read from the balance ----

/**
 * By road type number and direction, `2 * type + dir`: vehicles an hour
 * over the lanes that way, the city's custom types included, read from the
 * balance on each pass, so a test may change one (#568).
 */
const capacityPerHour = (roads: HasRoadTypes): Float64Array => {
  const types = roadTypesOf(roads);
  return Float64Array.from({ length: 2 * types.length }, (_, k) => {
    const t = types[k >> 1];
    return t ? directionLanes(t, k & 1) * t.capacityPerLane : 0;
  });
};
/** Edges are priced to whole steps of this many seconds: 1 over a power of two, so sums of them are exact. */
const ROUTE_STEP = TRAFFIC_BALANCE.assignment.routeStepSeconds.value;
const STEPS_PER_SECOND = 1 / ROUTE_STEP;

/** `seconds` in whole route steps, to the nearest, half a step up: what the search prices an edge at. At least one step, so no edge is free. */
export function routeSteps(seconds: number): number {
  const steps = Math.floor(seconds * STEPS_PER_SECOND + 0.5);
  return steps < 1 ? 1 : steps;
}

/** `seconds` to the nearest route step: `routeSteps` in seconds. */
export function routeSeconds(seconds: number): number {
  return routeSteps(seconds) * ROUTE_STEP;
}

/** A join's start time in whole route steps, to the nearest, which may be none. */
function startSteps(seconds: number): number {
  return Math.floor(seconds * STEPS_PER_SECOND + 0.5);
}

/** By period: its hours. */
const HOURS = PERIODS.map((p) => TRAFFIC_BALANCE.periods.hours[p]);

// ---- The work ----

/**
 * What routing reads, whoever asks: the job's pass, or a question about
 * the routes it gave (routes.ts, #489), so both route by the same rules.
 */
export interface Router {
  graph: RouteGraph;
  /** The roads as the search walks them. */
  rows: RouteRows;
  zones: TrafficZones;
  /** By way of `rows`: the delay at no load of the junction it drives into, 0 where it does on the main road there (M6-25). */
  delay: Float64Array;
  /**
   * By turn of `rows` (`RouteRows.turnFirst`), the seconds it adds at no
   * load (M5.7-13): its junction's delay times the turn's factor less one,
   * `junctions.turnFactor` in traffic.json. 0 for every turn where the
   * router was given no junction types.
   */
  turnSeconds: Float64Array;
  /** By outside connection: the zone its node is in. */
  connectionZone: Int32Array;
  /** The group searches, and each zone's own. */
  search: ZoneSearch;
  local: ZoneSearch;
}

/**
 * A router over `graph`, whose zones are `zones`, junction delays `delay`
 * and junction types `types` (`junctionTypeCodes`), both by the network's
 * node, and whose main roads are `onMain` (`mainRoadEdges`). With no types
 * every turn is free, as before M5.7-13.
 */
export function routerOf(graph: RouteGraph, zones: TrafficZones, delay: Float64Array, types: Uint8Array = NO_TYPES, onMain: Uint8Array = NO_EDGES): Router {
  const rows = routeRowsOf(graph);
  const { real } = rows;
  // A carriageway's second node is on its node's piece of road and has its junction.
  const ownPiece = piecesOf(graph);
  const piece = Int32Array.from(real, (node) => ownPiece[node] ?? NONE);
  return {
    graph,
    rows,
    zones,
    delay: Float64Array.from(rows.to, (n, w) => (onMain[rows.edge[w] ?? 0] === 1 ? 0 : (delay[real[n] ?? 0] ?? 0))),
    turnSeconds: turnSecondsOf(graph, rows, delay, types, onMain),
    connectionZone: Int32Array.from(graph.connections, (node) => (node >= 0 ? trafficZoneAt(graph.nodeX[node] ?? 0, graph.nodeZ[node] ?? 0) : NO_ZONE)),
    search: new ZoneSearch(real, piece),
    local: new ZoneSearch(real, piece),
  };
}

/** What every period's pass shares: the trips, the zones and the roads. */
export interface AssignmentWork extends Router {
  input: RoutedInput;
  table: TripTable;
  /** The day's balance the table's freight came from, where the table was built here: null in a part on another worker, which is handed the table. */
  trade: TradeBalance | null;
  /** By zone: its own streets are `ownFirst[z]` up to `ownFirst[z + 1]` in `ownSeg`, ascending, each with its share of the zone's length. */
  ownFirst: Int32Array;
  ownSeg: Int32Array;
  ownShare: Float64Array;
  /** By node: its junction's type (`junctionTypeCodes`). */
  types: Uint8Array;
  output: AssignmentOutput;
  /** The bus's search and the lines' paths, while the riders on them are still to count (`countRiders`); null once counted, or where no line runs. */
  riders: { bus: BusSearch; paths: LinePathState } | null;
}

/**
 * The trips, the zones, the junction delays and each zone's own streets,
 * from the input. The zones and the trip table are built from it unless
 * `built` hands them over, as a part on another worker has them (#569).
 * An input with state's figures routes the lines; one routed on a pass's
 * times, as the trip questions build, reads `landed`, the paths that
 * landed, so its table offers the bus as the job's did (M6-09).
 */
export function prepareAssignment(given: AssignmentInput | RoutedInput, built?: { zones: TrafficZones; table: TripTable }, landed?: LinePathState): AssignmentWork {
  const input = routedFigures(given);
  const zones = built?.zones ?? tripZonesOf(input);
  // The copy has every field the junction rule reads.
  // Each node's junction type is worked out once, for its delay and its turns.
  const types = junctionTypeCodes(input as unknown as RoadNetwork);
  const delay = delaysOfTypes(types);
  // By way, 1 where it drives into a junction on its main road (M6-25): the cars' router and the lines' ride times both cost it no delay there.
  const onMain = mainRoadEdges(input as unknown as RoadNetwork, types);
  // Each line's path, hop times and wait (M6-08), found once where the work is prepared from state's copy: a part on another worker has none to find.
  // A question that routes on state's figures hands over the paths that landed instead (`landed`).
  const paths = !built && "heldTime" in given ? routeLines(given as AssignmentInput, delay, onMain) : (landed ?? createLinePaths());
  // The bus in the split (M6-09): the lines' stops and hops as the search rides them, where a line runs.
  const network = built ? null : busNetworkOf(input as unknown as AssignmentInput, paths, zones);
  const bus = network ? new BusSearch(network) : null;
  // The bike in the split (M6-11): the roads it rides, searched from each origin zone once.
  const bike = built ? null : new CyclingSearch(cyclingNetworkOf(input, zones));
  // The freight comes from the day's balance, worked out once here for both.
  const trade = built ? null : tradeOf(input, zones);
  const table = built?.table ?? tripsOf(input, zones, trade ?? undefined, bus, bike);
  const segs = input.segFlags.length;

  // Each zone's own streets: the live, unfixed ground segments of a joining type at its joins.
  const ownFirst = new Int32Array(TRAFFIC_ZONES + 1);
  const own: number[] = [];
  const share: number[] = [];
  const seen = new Int32Array(segs).fill(NONE);
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    if ((zones.first[z] ?? 0) === (zones.first[z + 1] ?? 0)) {
      ownFirst[z + 1] = own.length;
      continue;
    }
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

  // A segment that is not a live road keeps 0 everywhere; `assignPeriod` writes the rest.
  const n = input.periods.length;
  const output: AssignmentOutput = {
    start: input.start.slice(),
    periods: input.periods.slice(),
    volume: input.volume.slice(),
    freight: input.freight.slice(),
    time: input.time.slice(),
    routed: input.time.slice(),
    shopTrips: new Float64Array(TRAFFIC_ZONES),
    shopTripsMade: new Float64Array(1),
    freightCongested: new Float64Array(TRAFFIC_ZONES * n),
    freightFree: new Float64Array(TRAFFIC_ZONES * n),
    trade: new Float64Array(0),
    tradeTotals: new Float64Array(0),
    junctionFactor: new Float64Array(input.nodeFlags.length * n),
    spill: new Uint16Array(input.volume.length),
    modeTrips: new Float64Array(TRAFFIC_ZONES * MODES.length),
    // The riders go in once counted (`countRiders`).
    ...lineOutputOf(paths),
    ...busOutputOf(createBusTrips()),
    // The trips by bike go in with the zones' figures (`countModes`).
    ...bikeOutputOf(createBikeTrips()),
  };
  return {
    ...routerOf(input, zones, delay, types, onMain),
    input,
    table,
    trade,
    ownFirst,
    ownSeg: Int32Array.from(own),
    ownShare: Float64Array.from(share),
    types,
    output,
    riders: bus ? { bus, paths } : null,
  };
}

/**
 * The riders on the lines' hops and stops, and the pairs by bus kept for
 * state, into the work's output (M6-09), once. Only the output reads them,
 * so the worker that took the job counts them while its helpers route
 * (`ASSIGNMENT_PARTS.runHere`), off their path, or `finish` does.
 */
export function countRiders(work: AssignmentWork): void {
  const pending = work.riders;
  if (pending === null) return;
  work.riders = null;
  const { bus, paths } = pending;
  const { table, input, output } = work;
  const riders = busRidersOf(bus, table.bus ? [table.bus.commute, table.bus.shopping] : [], paths.pathFirst.length, paths.from.length, input.start[0] ?? 0);
  Object.assign(output, lineOutputOf({ ...paths, hopRiders: riders.hopRiders, riders: riders.lineRiders }), busOutputOf(riders.trips));
}

/** By node of `net`: its junction's type, as its place in JUNCTION_TYPES, 0 (none) where there is none. */
export function junctionTypeCodes(net: RoadNetwork): Uint8Array {
  const nodes = net.nodeFlags.length;
  const types = new Uint8Array(nodes);
  for (let node = 0; node < nodes; node++) if (((net.nodeFlags[node] ?? 0) & NODE_ALIVE) !== 0) types[node] = JUNCTION_TYPES.indexOf(junctionTypeOf(net, node));
  return types;
}

/** No edge on a main road. */
const NO_EDGES = new Uint8Array(0);

/**
 * By edge of `net`, `2 * seg` into its node B and one more into its node A:
 * 1 where the segment is on the main road of the junction there (M6-25),
 * whichever way it is driven. `types` is `junctionTypeCodes` of it. Empty
 * where no junction has a main road, as in most cities.
 */
export function mainRoadEdges(net: RoadNetwork, types: Uint8Array): Uint8Array {
  const code = JUNCTION_TYPES.indexOf("mainRoad");
  let edges = NO_EDGES;
  for (let node = 0; node < types.length; node++) {
    if (types[node] !== code) continue;
    if (edges.length === 0) edges = new Uint8Array(2 * net.segFlags.length);
    for (const seg of mainRoadOf(net, node) ?? []) edges[2 * seg + (net.segB[seg] === node ? 0 : 1)] = 1;
  }
  return edges;
}

/** No junction types: every node none, so every turn free. */
const NO_TYPES = new Uint8Array(0);

/** By junction type's place in JUNCTION_TYPES, then turn kind (turns.ts): the factor less one, 0 for none and for the way back. */
const TURN_EXTRA = JUNCTION_TYPES.map((type) => {
  const extra = new Float64Array(4);
  if (type === "none") return extra;
  const { values } = TRAFFIC_BALANCE.junctions.turnFactor[type];
  extra[TURN_STRAIGHT] = values.straight - 1;
  extra[TURN_RIGHT] = values.right - 1;
  extra[TURN_LEFT] = values.left - 1;
  return extra;
});

/**
 * By turn of `rows`: the seconds it adds at no load, its junction's delay
 * times its factor less one (M5.7-13). The junction is the network node's,
 * a carriageway's second node sharing it. A left from a one-way onto a
 * one-way crosses no oncoming side, and takes the right's factor.
 *
 * From the main road of a junction that has one (`onMain`, M6-25) the way in
 * paid nothing. Following the main road stays free, round a corner too, and
 * so does a right off it; a left off it crosses the oncoming side, and costs
 * `mainRoad.leftOff` of the yielding roads' delay.
 */
function turnSecondsOf(graph: RouteGraph, rows: RouteRows, delay: Float64Array, types: Uint8Array, onMain: Uint8Array): Float64Array {
  const seconds = new Float64Array(rows.turnKind.length);
  if (types.length === 0) return seconds;
  const { oneWay } = roadTypeFlags(graph);
  const { first, to, seg, real, turnFirst, turnKind, edge } = rows;
  const leftOff = TRAFFIC_BALANCE.junctions.mainRoad.leftOff.value;
  for (let w = 0; w < to.length; w++) {
    const n = to[w] ?? 0;
    const node = real[n] ?? 0;
    const flat = delay[node] ?? 0;
    if (flat === 0) continue;
    const extra = TURN_EXTRA[types[node] ?? 0] as Float64Array;
    const fromOneWay = oneWay[graph.segType[seg[w] ?? 0] ?? 0] === 1;
    const base = (turnFirst[w] ?? 0) - (first[n] ?? 0);
    const fromMain = onMain[edge[w] ?? 0] === 1;
    for (let v = first[n] ?? 0; v < (first[n + 1] ?? 0); v++) {
      let kind = turnKind[base + v] ?? TURN_BACK;
      if (fromMain) {
        // The way out's own edge back into this node says whether its road is the main one.
        const offLeft = kind === TURN_LEFT && onMain[(edge[v] ?? 0) ^ 1] !== 1 && !(fromOneWay && oneWay[graph.segType[seg[v] ?? 0] ?? 0] === 1);
        seconds[base + v] = offLeft ? flat * leftOff : 0;
        continue;
      }
      if (kind === TURN_LEFT && fromOneWay && oneWay[graph.segType[seg[v] ?? 0] ?? 0] === 1) kind = TURN_RIGHT;
      seconds[base + v] = flat * (extra[kind] ?? 0);
    }
  }
  return seconds;
}

/**
 * By turn of `router.rows`: its cost in whole route steps, to the nearest,
 * which may be none (M5.7-13). Its seconds at no load times its junction's
 * factor in `factors`, by node and period as state keeps them, period
 * `factorPeriod`'s, as `wayCosts` prices the junction's own delay: none, or
 * a node past its end, reads 1. Empty where every turn is free, so the
 * search adds nothing.
 */
export function turnCosts(router: Router, factors: Uint16Array = NO_FACTORS, factorPeriod = 0): Float64Array {
  const { rows, turnSeconds } = router;
  const { to, real, turnFirst } = rows;
  let any = false;
  const cost = new Float64Array(turnSeconds.length);
  for (let w = 0; w < to.length; w++) {
    const start = turnFirst[w] ?? 0;
    const end = turnFirst[w + 1] ?? 0;
    let factor = 0;
    for (let t = start; t < end; t++) {
      const seconds = turnSeconds[t] ?? 0;
      if (seconds === 0) continue;
      if (factor === 0) factor = factorAt(factors, real[to[w] ?? 0] ?? 0, P, factorPeriod);
      const steps = startSteps(seconds * factor);
      cost[t] = steps;
      if (steps > 0) any = true;
    }
  }
  return any ? cost : NO_TURNS;
}

/** By node: the delay of the junction of type `types` (`junctionTypeCodes`) there, 0 where there is none. */
function delaysOfTypes(types: Uint8Array): Float64Array {
  const seconds = JUNCTION_TYPES.map((type) => junctionDelaySeconds(type));
  return Float64Array.from(types, (type) => seconds[type] ?? 0);
}

/** By node of `net`: the delay of the junction there, 0 where there is none. With a main road, what the roads that yield to it pay (`mainRoadEdges`). */
export function junctionDelays(net: RoadNetwork): Float64Array {
  const nodes = net.nodeFlags.length;
  const delay = new Float64Array(nodes);
  for (let node = 0; node < nodes; node++) if (((net.nodeFlags[node] ?? 0) & NODE_ALIVE) !== 0) delay[node] = junctionDelaySeconds(junctionTypeOf(net, node));
  return delay;
}

function ownStreet(input: RoutedInput, seg: number): boolean {
  const flags = input.segFlags[seg] ?? 0;
  return (
    (flags & SEG_ALIVE) !== 0 &&
    (flags & SEG_FIXED) === 0 &&
    input.segNetwork[seg] === NETWORK_ROAD &&
    roadTypeFlags(input).ownStreet[input.segType[seg] ?? 0] === 1 &&
    input.segLevelA[seg] === LEVEL_GROUND &&
    input.segLevelB[seg] === LEVEL_GROUND
  );
}

/**
 * By way of `router.rows`: the congested cost in whole route steps, the
 * segment's time the way it is driven plus the delay of the junction the
 * way enters, which a carriageway's second node shares. `time` holds
 * `periods` figures a segment, each a pair of directions, and the pair
 * read is `period`'s: a job's input holds one period, by edge, state's
 * traffic every period (`trafficIndex`). The delay is the junction's at no
 * load times its factor in `factors`, by node and period as state keeps
 * them, period `factorPeriod`'s (M5.7-11): none, or a node past its end,
 * reads 1.
 */
export function wayCosts(router: Router, time: Float64Array, period = 0, periods = 1, factors: Uint16Array = NO_FACTORS, factorPeriod = 0): Float64Array {
  const { delay, rows } = router;
  const { real } = rows;
  const cost = new Float64Array(rows.to.length);
  for (let w = 0; w < cost.length; w++) {
    const seg = rows.seg[w] ?? 0;
    const to = rows.to[w] ?? 0;
    const atNoLoad = delay[w] ?? 0;
    // Times 1 where the factor is 1, so a city with no load routes to the bit as before M5.7-11.
    const junction = atNoLoad > 0 ? atNoLoad * factorAt(factors, real[to] ?? 0, P, factorPeriod) : 0;
    cost[w] = routeSteps((time[(seg * periods + period) * 2 + ((rows.edge[w] ?? 0) & 1)] ?? 0) + junction);
  }
  return cost;
}

/** No factors: every junction at its delay at no load. */
const NO_FACTORS = new Uint16Array(0);

/** The costs the pass of the `k`th period `work` routes searches on: its times, and its junctions at the factors on their delays as the job started (M5.7-11). */
export function passCosts(work: AssignmentWork, k = 0): Float64Array {
  const { input } = work;
  return wayCosts(work, input.time, k, input.periods.length, input.junctionFactor, input.periods[k] ?? 0);
}

/** The turns' costs the pass of the `k`th period `work` routes searches on (M5.7-13): at the junctions' factors as the job started, as `passCosts`. */
export function passTurns(work: AssignmentWork, k = 0): Float64Array {
  return turnCosts(work, work.input.junctionFactor, work.input.periods[k] ?? 0);
}

/** The zone destination `d` is in: its own, or for an outside connection the zone its node is in. */
function zoneOfDestination(work: Router, d: number): number {
  return d >= OUTSIDE_DESTINATION ? (work.connectionZone[d - OUTSIDE_DESTINATION] ?? NO_ZONE) : d;
}

/** Whether destination `d` is near origin zone `o`: within `nearZones` zones of it along both axes. A trip from an outside connection is routed from it alone, and is never near. */
export function nearTrip(work: Router, o: number, d: number): boolean {
  const z = zoneOfDestination(work, d);
  if (z === NO_ZONE || o >= OUTSIDE_DESTINATION) return false;
  const dr = Math.floor(z / TRAFFIC_ZONES_PER_SIDE) - Math.floor(o / TRAFFIC_ZONES_PER_SIDE);
  const dc = (z % TRAFFIC_ZONES_PER_SIDE) - (o % TRAFFIC_ZONES_PER_SIDE);
  const r = TRAFFIC_BALANCE.assignment.nearZones.value;
  return dr <= r && dr >= -r && dc <= r && dc >= -r;
}

/** Groups along each side of the map, and the zones of group `g`, ascending. */
const GROUP_SIDE = (): number => TRAFFIC_BALANCE.assignment.groupZones.value;
const groupsPerSide = (): number => Math.ceil(TRAFFIC_ZONES_PER_SIDE / GROUP_SIDE());
function groupZones(g: number): number[] {
  const side = GROUP_SIDE();
  const per = groupsPerSide();
  const r0 = Math.floor(g / per) * side;
  const c0 = (g % per) * side;
  const out: number[] = [];
  for (let r = r0; r < Math.min(r0 + side, TRAFFIC_ZONES_PER_SIDE); r++) for (let c = c0; c < Math.min(c0 + side, TRAFFIC_ZONES_PER_SIDE); c++) out.push(r * TRAFFIC_ZONES_PER_SIDE + c);
  return out;
}

/** The group zone `zone` is in. */
export function groupOf(zone: number): number {
  const side = GROUP_SIDE();
  return Math.floor(Math.floor(zone / TRAFFIC_ZONES_PER_SIDE) / side) * groupsPerSide() + Math.floor((zone % TRAFFIC_ZONES_PER_SIDE) / side);
}

/** Begins a group search: from every join of group `g`'s zones at once, at no start time. Aim it, then `go`. */
function beginGroup(work: Router, search: ZoneSearch, g: number): void {
  const { zones } = work;
  search.begin();
  for (const z of groupZones(g)) for (let k = zones.first[z] ?? 0; k < (zones.first[z + 1] ?? 0); k++) search.start(zones.node[k] ?? NONE, 0);
}

/** One origin zone's trips in a period: by destination, ascending, its cars and their freight part in thousandths, whether it is near, and for a long trip where the group search arrives and leaves the group. */
interface OriginRow {
  o: number;
  to: Int32Array;
  cars: Float64Array;
  freight: Float64Array;
  near: Uint8Array;
  arrive: Int32Array;
  leave: Int32Array;
}

// The arrays of a row with no trips, shared: it is never written to.
const NO_TO = new Int32Array(0);
const NO_FIGURES = new Float64Array(0);
const NO_NEAR = new Uint8Array(0);

/** Zone `o`'s trips in period `period`, every class together, into a row; `scratch` is by destination, zero, and left zero. */
function originRow(work: AssignmentWork, o: number, period: number, scratch: { cars: Float64Array; freight: Float64Array }): OriginRow {
  // Most of the map's zones have no trips. Their row is empty, with nothing allocated for it.
  let pairs = 0;
  for (const c of TRIP_CLASSES) pairs += (work.table[c].first[o + 1] ?? 0) - (work.table[c].first[o] ?? 0);
  if (pairs === 0) return { o, to: NO_TO, cars: NO_FIGURES, freight: NO_FIGURES, near: NO_NEAR, arrive: NO_TO, leave: NO_TO };
  const dests: number[] = [];
  const add = (trips: ClassTrips, into: Float64Array, list: boolean): void => {
    for (let i = trips.first[o] ?? 0; i < (trips.first[o + 1] ?? 0); i++) {
      const cars = trips.cars[i * P + period] ?? 0;
      if (cars === 0) continue;
      const to = trips.to[i] ?? 0;
      if (list && (scratch.cars[to] ?? 0) === 0) dests.push(to);
      into[to] = (into[to] ?? 0) + cars;
    }
  };
  for (const c of TRIP_CLASSES) add(work.table[c], scratch.cars, true);
  add(work.table.freight, scratch.freight, false);
  dests.sort((x, y) => x - y);
  const n = dests.length;
  const row: OriginRow = { o, to: Int32Array.from(dests), cars: new Float64Array(n), freight: new Float64Array(n), near: new Uint8Array(n), arrive: new Int32Array(n).fill(NONE), leave: new Int32Array(n).fill(NONE) };
  for (let k = 0; k < n; k++) {
    const d = dests[k] ?? 0;
    row.cars[k] = scratch.cars[d] ?? 0;
    row.freight[k] = scratch.freight[d] ?? 0;
    scratch.cars[d] = 0;
    scratch.freight[d] = 0;
    row.near[k] = d === o || nearTrip(work, o, d) ? 1 : 0;
  }
  return row;
}

/**
 * The pass of the `k`th period the job routes: routes and loads every
 * origin's trips, then blends the pass into the volumes and works out the
 * times, into `work.output`.
 *
 * Group by group, each the zones of a square of `groupZones` on a side:
 *
 * 1. One search from every join of the group's zones at once, aimed at
 *    every destination of the group's long trips. Each long trip arrives
 *    as any trip does, and leaves the group at the join the search's route
 *    to it starts from.
 * 2. For each zone of the group with trips: a trip inside it goes on its
 *    own streets; then one search from its joins at their start times,
 *    aimed at its near destinations and at the joins its long trips leave
 *    the group from. A near trip is routed on it to its destination, and a
 *    long trip to the join it leaves from and then on the group's route. A
 *    long trip whose join this search cannot reach (a one-way the wrong
 *    way) is routed from the zone alone, by one more search.
 *
 * `routePairs` walks every pair this way, for the pass (`passOf`) and for
 * a question about it (routes.ts, #489), and `pairRoute` routes one pair by
 * the same rules.
 */
export function assignPeriod(work: AssignmentWork, k = 0): void {
  const { cars, freight } = passOf(work, k);
  blendPeriod(work, k, cars, freight);
  factorPeriod(work, k);
  spillPeriod(work, k);
}

/**
 * Works out the delay the directions over capacity in the `k`th period the
 * job routes hand back onto the directions that feed them, from the blended
 * volumes `blendPeriod` left, into `work.output.spill` (M5.7-12,
 * spill-back.ts). Worked out here, in the job, since a walk crosses
 * segments the landing writes in different parts.
 */
export function spillPeriod(work: AssignmentWork, k: number): void {
  const { input, output } = work;
  const n = input.periods.length;
  const { volume, spill } = output;
  const added = spillBack(input as unknown as SpillRoads, input.periods[k] ?? 0, (seg, dir) => volume[figureIndex(seg, k, dir, n)] ?? 0);
  const segs = added.length >> 1;
  for (let seg = 0; seg < segs; seg++) {
    spill[figureIndex(seg, k, FORWARD, n)] = added[2 * seg] as number;
    spill[figureIndex(seg, k, FORWARD, n) + 1] = added[2 * seg + 1] as number;
  }
}

/**
 * Works out each node's factor on its junction's delay in the `k`th period
 * the job routes, from the blended volumes `blendPeriod` left, into
 * `work.output` (M5.7-11, junction-load.ts). Worked out here, in the job,
 * since a junction needs all its roads and the landing writes them a part
 * at a time; it lands with the last part.
 */
export function factorPeriod(work: AssignmentWork, k: number): void {
  const { input, output } = work;
  const n = input.periods.length;
  const volume = output.volume;
  writeJunctionFactors(input as unknown as JunctionRoads, work.types, input.periods[k] ?? 0, (seg, dir) => volume[figureIndex(seg, k, dir, n)] ?? 0, output.junctionFactor, n, k);
}

/**
 * What each zone's shops receive, into `work.output` (#480): every period's
 * shopping trips bound for the zone, the whole day's, in thousandths of a
 * car's worth, and the city's shopping in all, with what found no shop in
 * reach or no road. A shopper on foot counts as a driver does (M6-07), as
 * people over `peoplePerCar.shopping`, so a walkable district keeps its
 * sales.
 */
export function countShopping(work: AssignmentWork): void {
  const { table, output } = work;
  const shopTrips = output.shopTrips;
  shopTrips.fill(0);
  let received = 0;
  const perCar = TRAFFIC_BALANCE.trips.peoplePerCar.values.shopping;
  for (const [trips, scale] of [
    [table.shopping, 1],
    [table.walking.shopping, 1 / perCar],
    [(table.bus ?? NO_BUS).shopping, 1 / perCar],
    [(table.cycling ?? NO_BUS).shopping, 1 / perCar],
  ] as const) {
    for (let k = 0; k < trips.to.length; k++) {
      let day = 0;
      for (let p = 0; p < P; p++) day += trips.cars[k * P + p] ?? 0;
      day *= scale;
      const d = trips.to[k] ?? 0;
      shopTrips[d] = (shopTrips[d] ?? 0) + day;
      received += day;
    }
  }
  output.shopTripsMade[0] = received + (table.unservedCars[1] ?? 0) + (table.droppedCars[1] ?? 0);
}

/** No trips by bus, for a table built by hand. */
const NO_BUS = noWalking();

/**
 * Each zone's trips a day out of it by mode, into `work.output` (M6-07):
 * commutes both ways and shopping, in thousandths of a person. A row's cars
 * carry `peoplePerCar` people each; the walking, bus and bike tables hold people (M6-09, M6-11).
 * And the pairs by bike, merged by origin and destination, for state.
 * Freight is no one's trip, and the trips with no shop in reach or no road
 * are left out: no mode made them.
 */
export function countModes(work: AssignmentWork): void {
  const { table, output } = work;
  const out = output.modeTrips;
  out.fill(0);
  const M = MODES.length;
  const perCar = TRAFFIC_BALANCE.trips.peoplePerCar.values;
  for (const [trips, mode, people] of [
    [table.commute, MODE_DRIVING, perCar.commute],
    [table.shopping, MODE_DRIVING, perCar.shopping],
    [table.walking.commute, MODE_WALKING, 1],
    [table.walking.shopping, MODE_WALKING, 1],
    [(table.bus ?? NO_BUS).commute, MODE_BUS, 1],
    [(table.bus ?? NO_BUS).shopping, MODE_BUS, 1],
    [(table.cycling ?? NO_BUS).commute, MODE_CYCLING, 1],
    [(table.cycling ?? NO_BUS).shopping, MODE_CYCLING, 1],
  ] as const) {
    for (let o = 0; o < TRAFFIC_ZONES; o++) {
      let day = 0;
      const end = trips.first[o + 1] ?? 0;
      for (let k = trips.first[o] ?? 0; k < end; k++) for (let p = 0; p < P; p++) day += trips.cars[k * P + p] ?? 0;
      if (day > 0) out[o * M + mode] = (out[o * M + mode] ?? 0) + day * people;
    }
  }
  // The pairs by bike, kept for state (M6-11).
  const bike = table.cycling;
  if (bike) Object.assign(output, bikeOutputOf(bikeTripsOf([bike.commute, bike.shopping], work.input.start[0] ?? 0)));
}

/** What `routePairs` tells a walker, pair by pair. */
export interface PairWalker {
  /** A search has just run; its routes hold until it runs again. */
  searched?(search: ZoneSearch): void;
  /** Zone `o`'s trips inside it, in thousandths of a car and of freight: they go on its own streets. */
  inside(o: number, cars: number, freight: number): void;
  /**
   * The trips from `o` to `d`, in thousandths of a car and of freight, on
   * their route: in `local` to `node`, and for a long trip on from there in
   * `group` to `arrive`, where it reaches its destination.
   */
  route(o: number, d: number, cars: number, freight: number, local: ZoneSearch, node: number, group: ZoneSearch | null, arrive: number): void;
  /** Every pair on `search`'s routes has been told. */
  done?(search: ZoneSearch): void;
}

/**
 * Walks every pair of zones with trips in `period`, routed on `cost`
 * (`wayCosts`) and `turn` (`turnCosts`), group by group as `assignPeriod`
 * describes. A pair no route joins is not told.
 */
export function routePairs(work: AssignmentWork, period: number, cost: Float64Array, walker: PairWalker, turn: Float64Array = NO_TURNS): void {
  const { input, zones, search, local } = work;
  const space = OUTSIDE_DESTINATION + input.connections.length;
  const scratch = { cars: new Float64Array(space), freight: new Float64Array(space) };
  const groups = groupsPerSide() * groupsPerSide();
  // By zone: 1 where it has trips of any class. Most of the map's zones have none, and their rows would be empty.
  const busy = new Uint8Array(TRAFFIC_ZONES);
  for (const c of TRIP_CLASSES) {
    const { first } = work.table[c];
    for (let z = 0; z < TRAFFIC_ZONES; z++) if ((first[z] ?? 0) !== (first[z + 1] ?? 0)) busy[z] = 1;
  }
  for (let g = 0; g < groups; g++) {
    const rows: OriginRow[] = [];
    for (const o of groupZones(g)) if (busy[o] === 1) rows.push(originRow(work, o, period, scratch));
    if (rows.length === 0) continue;
    // 1. The group's long trips.
    const anyLong = rows.some((row) => row.near.includes(0));
    if (anyLong) {
      beginGroup(work, search, g);
      for (const row of rows) for (let k = 0; k < row.to.length; k++) if (row.near[k] === 0) search.aimAt(input, zones, row.to[k] ?? 0);
      search.go(work.rows, cost, turn);
      search.findRoots();
      walker.searched?.(search);
      for (const row of rows) {
        for (let k = 0; k < row.to.length; k++) {
          if (row.near[k] === 1) continue;
          const arrive = arrivalNode(search, zones, input, row.to[k] ?? 0);
          row.arrive[k] = arrive;
          if (arrive !== NONE) row.leave[k] = search.rootOf(arrive);
        }
      }
    }
    // 2. Each zone's own search.
    for (const row of rows) {
      const { o, to, cars, freight, near, arrive, leave } = row;
      let aims = 0;
      let alone = 0;
      for (let k = 0; k < to.length; k++) {
        if ((to[k] ?? 0) === o) walker.inside(o, cars[k] ?? 0, freight[k] ?? 0);
        else if (near[k] === 1 || leave[k] !== NONE) aims++;
      }
      if (aims === 0) continue;
      local.begin();
      local.startFrom(zones, o);
      for (let k = 0; k < to.length; k++) {
        const d = to[k] ?? 0;
        if (d === o) continue;
        if (near[k] === 1) local.aimAt(input, zones, d);
        else if (leave[k] !== NONE) local.aim(leave[k] ?? NONE);
      }
      local.go(work.rows, cost, turn);
      walker.searched?.(local);
      for (let k = 0; k < to.length; k++) {
        const d = to[k] ?? 0;
        if (d === o) continue;
        if (near[k] === 1) {
          const node = arrivalNode(local, zones, input, d);
          if (node !== NONE) walker.route(o, d, cars[k] ?? 0, freight[k] ?? 0, local, node, null, NONE);
        } else if (leave[k] !== NONE) {
          if (local.reached(leave[k] ?? NONE)) walker.route(o, d, cars[k] ?? 0, freight[k] ?? 0, local, leave[k] ?? NONE, search, arrive[k] ?? NONE);
          else {
            // A join this zone cannot reach: the trip is routed from the zone alone.
            near[k] = 2;
            alone++;
          }
        }
      }
      walker.done?.(local);
      if (alone === 0) continue;
      local.begin();
      local.startFrom(zones, o);
      for (let k = 0; k < to.length; k++) if (near[k] === 2) local.aimAt(input, zones, to[k] ?? 0);
      local.go(work.rows, cost, turn);
      walker.searched?.(local);
      for (let k = 0; k < to.length; k++) {
        if (near[k] !== 2) continue;
        const node = arrivalNode(local, zones, input, to[k] ?? 0);
        if (node !== NONE) walker.route(o, to[k] ?? 0, cars[k] ?? 0, freight[k] ?? 0, local, node, null, NONE);
      }
      walker.done?.(local);
    }
    if (anyLong) walker.done?.(search);
  }
  // 3. Imports (M5.7-07): each outside connection's trips, by one search from its node as a truck arrives there.
  for (let c = 0; c < input.connections.length; c++) {
    const node = input.connections[c] ?? NONE;
    const row = originRow(work, OUTSIDE_DESTINATION + c, period, scratch);
    if (node === NONE || row.to.length === 0) continue;
    startAtConnection(local, node);
    for (const d of row.to) if (d < OUTSIDE_DESTINATION) local.aimAt(input, zones, d);
    local.go(work.rows, cost, turn);
    walker.searched?.(local);
    for (let k = 0; k < row.to.length; k++) {
      const d = row.to[k] ?? 0;
      if (d >= OUTSIDE_DESTINATION) continue;
      const arrive = arrivalNode(local, zones, input, d);
      if (arrive !== NONE) walker.route(OUTSIDE_DESTINATION + c, d, row.cars[k] ?? 0, row.freight[k] ?? 0, local, arrive, null, NONE);
    }
    walker.done?.(local);
  }
}

/** Begins `search` from an outside connection's node, at no start time: where an import arrives on the map. */
function startAtConnection(search: ZoneSearch, node: number): void {
  search.begin();
  search.start(node, 0);
}

/**
 * The all-or-nothing pass of the `k`th period the job routes, before the
 * blend: by edge, `2 * seg + dir`, thousandths of a car's worth, each truck
 * `carsPerTruck` of them (`carsWorth`), and the trucks among them. Whole
 * numbers on routes, shares of them on a zone's own streets.
 *
 * It also times each origin zone's freight on its routes into
 * `work.output` (#480): the route steps to where each trip arrives at the
 * times routed on, and on the same route at free-flow times, each edge's
 * free-flow time plus its junction's delay to the nearest step, as the
 * search prices them, both from the same start time. Each is weighted by
 * the pair's freight, summed in whole thousandths of a vehicle times whole
 * steps in the order the pairs are walked, and turned into vehicle-seconds
 * once at the end. Freight inside one zone has no route and is not timed.
 */
export function passOf(work: AssignmentWork, k = 0): { cars: Float64Array; freight: Float64Array } {
  const segs = work.input.segFlags.length;
  const n = work.input.periods.length;
  const period = work.input.periods[k] ?? 0;
  const pass = new Float64Array(2 * segs);
  const passFreight = new Float64Array(2 * segs);
  const net = work.input as unknown as RoadNetwork;
  const segFree = new Float64Array(segs);
  for (let seg = 0; seg < segs; seg++) if (((work.input.segFlags[seg] ?? 0) & SEG_ALIVE) !== 0 && work.input.segNetwork[seg] === NETWORK_ROAD) segFree[seg] = freeFlowTime(net, seg, true);
  // By zone, into the output's figures for this period, `zone * n + k`, at the end.
  const congested = new Float64Array(TRAFFIC_ZONES);
  const free = new Float64Array(TRAFFIC_ZONES);
  // The turns at free flow, for the freight's time on the same route at free-flow times.
  const freeTurn = turnCosts(work);
  routePairs(work, period, passCosts(work, k), {
    inside: (o, vehicles, freight) => {
      const cars = carsWorth(vehicles, freight);
      for (let j = work.ownFirst[o] ?? 0; j < (work.ownFirst[o + 1] ?? 0); j++) {
        const seg = work.ownSeg[j] ?? 0;
        const share = work.ownShare[j] ?? 0;
        // Half each way on a two-way street, all of it A to B on a one-way (#568): a halving is exact.
        if (roadTypeFlags(work.input).oneWay[work.input.segType[seg] ?? 0] === 1) {
          pass[2 * seg] = (pass[2 * seg] ?? 0) + cars * share;
          passFreight[2 * seg] = (passFreight[2 * seg] ?? 0) + freight * share;
        } else {
          for (let e = 2 * seg; e < 2 * seg + 2; e++) {
            pass[e] = (pass[e] ?? 0) + cars * share * 0.5;
            passFreight[e] = (passFreight[e] ?? 0) + freight * share * 0.5;
          }
        }
      }
    },
    route: (o, d, vehicles, freight, local, node, group, arrive) => {
      const cars = carsWorth(vehicles, freight);
      local.load(node, cars, freight);
      group?.load(arrive, cars, freight);
      if (freight === 0) return;
      const atTimes = local.stepsTo(node) + (group ? group.stepsTo(arrive) : 0);
      const atFree = local.freeStepsTo(node, segFree, work.delay, work.rows, freeTurn) + (group ? group.freeStepsTo(arrive, segFree, work.delay, work.rows, freeTurn) : 0);
      // The zone that ships it and the zone that receives it, each where it is a zone (M5.7-07).
      if (o < TRAFFIC_ZONES) {
        congested[o] = (congested[o] ?? 0) + freight * atTimes;
        free[o] = (free[o] ?? 0) + freight * atFree;
      }
      if (d < TRAFFIC_ZONES) {
        congested[d] = (congested[d] ?? 0) + freight * atTimes;
        free[d] = (free[d] ?? 0) + freight * atFree;
      }
    },
    done: (search) => search.carry(pass, passFreight),
  }, passTurns(work, k));
  const toSeconds = ROUTE_STEP / CAR_UNITS;
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    work.output.freightCongested[z * n + k] = (congested[z] ?? 0) * toSeconds;
    work.output.freightFree[z * n + k] = (free[z] ?? 0) * toSeconds;
  }
  return { cars: pass, freight: passFreight };
}

/** Blends the pass into the volumes of the `k`th period the job routes, then works out each direction's time from the BPR curve on its own volume and capacity, into `work.output`. */
export function blendPeriod(work: AssignmentWork, k: number, pass: Float64Array, passFreight: Float64Array): void {
  const { input, output } = work;
  const segs = input.segFlags.length;
  const n = input.periods.length;
  // Blend at the share the period's age on the start tick gives (M5.7-10), then the BPR curve.
  const share = blendShareOf(input.blendAge[input.periods[k] ?? 0] ?? 0);
  const alpha = TRAFFIC_BALANCE.congestion.alpha;
  const hours = HOURS[input.periods[k] ?? 0] ?? 0;
  const capacity = capacityPerHour(input);
  const net = input as unknown as RoadNetwork;
  for (let seg = 0; seg < segs; seg++) {
    if (((input.segFlags[seg] ?? 0) & SEG_ALIVE) === 0 || input.segNetwork[seg] !== NETWORK_ROAD) continue;
    const t0 = freeFlowTime(net, seg, true);
    const type = input.segType[seg] ?? 0;
    for (let dir = 0; dir < 2; dir++) {
      const e = 2 * seg + dir;
      const i = figureIndex(seg, k, dir, n);
      const old = input.volume[i] ?? 0;
      const oldFreight = input.freight[i] ?? 0;
      const v = old + share * ((pass[e] ?? 0) / CAR_UNITS - old);
      const f = oldFreight + share * ((passFreight[e] ?? 0) / CAR_UNITS - oldFreight);
      output.volume[i] = v;
      output.freight[i] = f;
      // The way back along a one-way has no lanes and no cars: it keeps its free-flow time.
      const c = (capacity[2 * type + dir] ?? 0) * hours;
      const r = c > 0 ? v / c : 0;
      const r2 = r * r;
      output.time[i] = t0 * (1 + alpha * r2 * r2);
    }
  }
}

/** A pair's route: its nodes from the origin's start join to where it reaches the destination, the segment between each two, and route steps to there from the origin zone's centre. */
export interface PairRoute {
  nodes: number[];
  segments: number[];
  steps: number;
}

/**
 * The route the trips from zone `origin` to destination `destination` (a
 * zone, or OUTSIDE_DESTINATION plus a connection) are given on `cost`
 * (`wayCosts`), by the rules `routePairs` walks them by. Null for a trip
 * inside one zone, which goes on the zone's own streets, and for a pair no
 * route joins. `turn` is each turn's cost (`turnCosts`). Uses `router`'s
 * searches.
 */
export function pairRoute(router: Router, cost: Float64Array, origin: number, destination: number, turn: Float64Array = NO_TURNS): PairRoute | null {
  const { graph, zones, search, local, rows } = router;
  if (destination === origin) return null;
  if (origin >= OUTSIDE_DESTINATION) {
    // An import, from its connection's node alone, as `routePairs` routes it.
    const start = graph.connections[origin - OUTSIDE_DESTINATION] ?? NONE;
    if (start === NONE || destination >= OUTSIDE_DESTINATION) return null;
    startAtConnection(local, start);
    local.aimAt(graph, zones, destination);
    local.go(rows, cost, turn);
    const node = arrivalNode(local, zones, graph, destination);
    return node === NONE ? null : { ...local.routeTo(node), steps: local.stepsTo(node) };
  }
  const alone = (): PairRoute | null => {
    local.begin();
    local.startFrom(zones, origin);
    local.aimAt(graph, zones, destination);
    local.go(rows, cost, turn);
    const node = arrivalNode(local, zones, graph, destination);
    return node === NONE ? null : { ...local.routeTo(node), steps: local.stepsTo(node) };
  };
  if (nearTrip(router, origin, destination)) return alone();
  beginGroup(router, search, groupOf(origin));
  search.aimAt(graph, zones, destination);
  search.go(rows, cost, turn);
  search.findRoots();
  const arrive = arrivalNode(search, zones, graph, destination);
  if (arrive === NONE) return null;
  const leave = search.rootOf(arrive);
  local.begin();
  local.startFrom(zones, origin);
  local.aim(leave);
  local.go(rows, cost, turn);
  if (!local.reached(leave)) return alone();
  const first = local.routeTo(leave);
  const then = search.routeTo(arrive);
  return { nodes: [...first.nodes, ...then.nodes.slice(1)], segments: [...first.segments, ...then.segments], steps: local.stepsTo(leave) + search.stepsTo(arrive) };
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
    const t = search.stepsTo(node) + startSteps(zones.startSeconds[k] ?? 0);
    if (t < bestTime) {
      best = node;
      bestTime = t;
    }
  }
  return best;
}

/**
 * The day's balance into `work.output` (M5.7-06, trade.ts), from the copy
 * the job took and its zones. Run once a job, beside the trip table, where
 * the copy is whole: never in a part on another worker.
 */
export function countTrade(work: AssignmentWork): void {
  const { zones, totals } = work.trade ?? tradeOf(work.input, work.zones);
  work.output.trade = zones;
  work.output.tradeTotals = totals;
}

/** The whole job's work: the pass of each period it routes, in turn, on one input. A pure function of `input`. */
export function runAssignment(input: AssignmentInput): AssignmentOutput {
  const work = prepareAssignment(input);
  countShopping(work);
  countModes(work);
  countTrade(work);
  countRiders(work);
  for (let k = 0; k < input.periods.length; k++) assignPeriod(work, k);
  return work.output;
}

// ---- The job in parts (#569) ----

const ZONE_FIELDS = ["buildingZone", "buildings", "centreX", "centreZ", "outside", "first", "node", "weight", "startSeconds"] as const;
const CLASS_FIELDS = ["first", "to", "cars"] as const;
/**
 * What a part on another worker does not need of the input: the trips' own
 * inputs, the lots, pops and travel table, which only the trip table's build
 * reads. Every other field goes with each share, under `in.`, so a field the
 * search comes to read, such as the control points #580 added for where a
 * ramp joins a highway, goes too without a list here to keep up.
 */
const LEFT_OUT: readonly string[] = [
  "lotPlaced",
  "lotX",
  "lotZ",
  "lotFirstSeg",
  "buildingFlags",
  "buildingType",
  "popFlags",
  "popHome",
  "popWork",
  "popSize",
  "popChildren",
  "popWealth",
  "travelTable",
  "travelSources",
  // The heights, which only the bike's search reads (M6-11).
  "nodeHeight",
  // The stops and lines, which only the prepared work routes (M6-08).
  "stopSeg",
  "stopAlong",
  "stopFlags",
  "lineFlags",
  "lineMade",
  "lineFirst",
  "lineCount",
  "lineStops",
  "lineExtraWait",
  ...HELD_LINE_KEYS,
];
/** The figures a part carries by period, and what it gives back. */
const PERIOD_FIGURES = ["volume", "freight", "time"] as const;
const PART_OUTPUT = ["volume", "freight", "time", "routed", "spill", "freightCongested", "freightFree", "junctionFactor"] as const;

/**
 * Of `from`, laid out by `figureIndex` over its `n` periods: the periods
 * `ks` of them, laid out over `ks.length`. `per` figures a period for each
 * thing it holds them for: 2 a segment, 1 a zone.
 */
function pickPeriods(from: Float64Array, n: number, ks: readonly number[], per: number): Float64Array {
  const m = ks.length;
  const things = from.length / (n * per);
  const out = new Float64Array(things * m * per);
  for (let s = 0; s < things; s++) {
    for (let j = 0; j < m; j++) {
      const a = (s * n + (ks[j] ?? 0)) * per;
      const b = (s * m + j) * per;
      for (let d = 0; d < per; d++) out[b + d] = from[a + d] ?? 0;
    }
  }
  return out;
}

/** Writes `from`, laid out over the periods `ks`, back into `into`, laid out over all `n`: the reverse of `pickPeriods`. */
function putPeriods(into: Float64Array | Uint16Array, n: number, ks: readonly number[], per: number, from: Float64Array | Uint16Array): void {
  const m = ks.length;
  const things = into.length / (n * per);
  for (let s = 0; s < things; s++) {
    for (let j = 0; j < m; j++) {
      const a = (s * n + (ks[j] ?? 0)) * per;
      const b = (s * m + j) * per;
      for (let d = 0; d < per; d++) into[a + d] = from[b + d] ?? 0;
    }
  }
}

/** The job's parts: one a period it routes. The shared work is the zones and the trip table, built once (#569). */
export const ASSIGNMENT_PARTS: JobParts<AssignmentWork> = {
  prepare: (input) => {
    const work = prepareAssignment(input as AssignmentInput);
    countShopping(work);
    countModes(work);
    countTrade(work);
    return work;
  },
  count: (work) => work.input.periods.length,
  share: (work, ks) => {
    const { input, zones, table } = work;
    const n = input.periods.length;
    const shared: JobData = {};
    // Copies, so moving them leaves the work whole.
    const own: readonly string[] = [...LEFT_OUT, ...PERIOD_FIGURES, "periods", "start"];
    const fields = input as unknown as Record<string, JobArray>;
    for (const key of Object.keys(fields)) if (!own.includes(key)) shared[`in.${key}`] = (fields[key] as JobArray).slice();
    for (const key of ZONE_FIELDS) shared[`zones.${key}`] = zones[key].slice();
    for (const c of TRIP_CLASSES) for (const key of CLASS_FIELDS) shared[`${c}.${key}`] = table[c][key].slice();
    shared["table.droppedCars"] = table.droppedCars.slice();
    shared["table.unservedCars"] = table.unservedCars.slice();
    shared["table.freightMaterials"] = table.freightMaterials.slice();
    for (const key of PERIOD_FIGURES) shared[`in.${key}`] = pickPeriods(input[key], n, ks, 2);
    shared["in.start"] = input.start.slice();
    shared["in.periods"] = Float64Array.from(ks, (k) => input.periods[k] ?? 0);
    return shared;
  },
  runShare: (shared) => {
    const arrays = shared as Record<string, JobArray>;
    const input: Record<string, JobArray> = {};
    for (const key of Object.keys(arrays)) if (key.startsWith("in.")) input[key.slice(3)] = arrays[key] as JobArray;
    // What only the trip table's build reads: it is built already.
    for (const key of LEFT_OUT) input[key] = new Uint8Array(0);
    const zones = Object.fromEntries(ZONE_FIELDS.map((key) => [key, arrays[`zones.${key}`]])) as unknown as TrafficZones;
    const classes = Object.fromEntries(TRIP_CLASSES.map((c) => [c, Object.fromEntries(CLASS_FIELDS.map((key) => [key, arrays[`${c}.${key}`]]))])) as unknown as Record<(typeof TRIP_CLASSES)[number], ClassTrips>;
    const table: TripTable = {
      ...classes,
      freightMaterials: arrays["table.freightMaterials"] as Uint32Array,
      droppedCars: arrays["table.droppedCars"] as Float64Array,
      unservedCars: arrays["table.unservedCars"] as Float64Array,
      // Only the prepared work counts the walkers (`countShopping`); a part routes cars alone.
      walking: { commute: noTrips(), shopping: noTrips() },
      bus: { commute: noTrips(), shopping: noTrips() },
    };
    const work = prepareAssignment(input as unknown as RoutedInput, { zones, table });
    for (let k = 0; k < work.input.periods.length; k++) assignPeriod(work, k);
    const { output } = work;
    return Object.fromEntries(PART_OUTPUT.map((key) => [key, output[key]]));
  },
  runHere: (work, ks) => {
    countRiders(work);
    for (const k of ks) assignPeriod(work, k);
  },
  takeShare: (work, ks, done) => {
    const { output } = work;
    const n = work.input.periods.length;
    // By segment, a pair of directions a period; by zone or node, one figure a period.
    for (const key of PART_OUTPUT) putPeriods(output[key], n, ks, key === "volume" || key === "freight" || key === "time" || key === "routed" || key === "spill" ? 2 : 1, done[key] as Float64Array | Uint16Array);
  },
  finish: (work) => {
    countRiders(work);
    return work.output;
  },
};

/** `array` at length `size`: itself when it has it, else a new array with as much of it as fits. */
function sized<T extends Float64Array | Uint16Array>(array: T, size: number): T {
  if (array.length === size) return array;
  const out = (array instanceof Uint16Array ? new Uint16Array(size) : new Float64Array(size)) as T;
  out.set(array.length > size ? array.subarray(0, size) : array);
  return out;
}

/** Writes `output` into state at once, in one part (`applyAssignmentPart`). */
export function applyAssignment(state: SimState, output: AssignmentOutput): void {
  applyAssignmentPart(state, output, 0, 1);
}

/**
 * Writes part `part` of `parts` of `output` into state (#592): the figures
 * of every segment id `seg` with `seg % parts === part`, one part a tick on
 * the job's `landTicks` ticks. A live road segment no command touched since
 * the job started gets the job's figures in the periods it routed, and in
 * any other period the figures it held when the job started, which are
 * what state still holds for it: nothing writes them between landings, and
 * one changed before the job started reads as empty at free flow
 * (traffic.ts). Any other segment is empty at free flow in every period.
 *
 * Until the last part `from` stays the last job's start, so each segment
 * reads its own figures throughout: one whose part has landed the new ones,
 * the rest the old. A segment that a command touched after the last job
 * started and before this one reads as empty at free flow until the last
 * part, on which `from` becomes this job's start and the zones' figures
 * land. Each part puts a new traffic object in state, so road noise and
 * congestion catch up with it (landvalue/road-noise.ts), and a host sends
 * that part's segments' figures on its tick (`trafficDelta` in traffic.ts).
 *
 * Written into state's arrays where they still fit the roads, and into new
 * ones only when the room they keep for segment ids (`trafficSlots`) moved:
 * on the first part, or past their end on a later one. Four fresh arrays of every segment and period
 * each game day made the sim thread's collector run a full collection every
 * few days, and its work landed in other systems' steps (#478). Nothing
 * outside the sim shares these arrays: a delta, a snapshot and a save each
 * copy them.
 */
export function applyAssignmentPart(state: SimState, output: AssignmentOutput, part: number, parts: number): void {
  const old = state.traffic;
  const start = output.start[0] ?? 0;
  const figures = landFigures(state, output, part, parts);
  if (part < parts - 1) {
    // A new object with the old `from`: this part's segments read the new figures, the rest the old.
    state.traffic = { ...old, ...figures };
    return;
  }
  // The zones' figures (#480): the shopping from this job's table, and the freight times of the periods it routed, any other period's kept.
  const ks = output.periods;
  const n = ks.length;
  const zoneTimes = TRAFFIC_ZONES * P;
  const freightCongested = old.freightCongested.length === zoneTimes ? old.freightCongested.slice() : new Float64Array(zoneTimes);
  const freightFree = old.freightFree.length === zoneTimes ? old.freightFree.slice() : new Float64Array(zoneTimes);
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    for (let k = 0; k < n; k++) {
      freightCongested[z * P + (ks[k] ?? 0)] = output.freightCongested[z * n + k] ?? 0;
      freightFree[z * P + (ks[k] ?? 0)] = output.freightFree[z * n + k] ?? 0;
    }
  }
  // The delay spilled back goes last, where version 59 put it (M5.7-12).
  const { spill, ...landed } = figures;
  state.traffic = {
    stamp: old.stamp,
    from: start,
    periodFrom: periodsLanded(old.periodFrom, output),
    ...landed,
    passWeight: passesWeighed(old, output),
    shopTrips: output.shopTrips,
    // Counted from state on the last part's tick, as the tax visit reads each shop's (#480).
    shopWorkers: shopJobsByZone(state),
    shopTripsMade: output.shopTripsMade[0] ?? 0,
    freightCongested,
    freightFree,
    trade: output.trade,
    tradeTotals: output.tradeTotals,
    blendAge: blendAged(old, output),
    blendFrom: old.blendFrom,
    ...factorsLanded(old, output, changedNodes(state.roads, old.stamp, start)),
    spill,
    // Last, where version 63 put it. A job saved before counted none: the last figures stay until the next landing.
    modeTrips: output.modeTrips.length > 0 ? output.modeTrips : old.modeTrips,
  };
  // Each line's path and hop times (M6-08), for the lines as they are now: one changed since the job started keeps what it had.
  const heldPaths = state.linePaths;
  state.linePaths = landedLinePaths(state.lines, state.stops, heldPaths, linePathsOfOutput(output));
  // The trips by bus (M6-09), whole.
  state.busTrips = busTripsOfOutput(output, start);
  // Each line's crowding and extra wait (M6-10), from the riders that landed.
  state.lineCrowds = landedCrowds(state.lines, state.linePaths, heldPaths, state.lineCrowds, start);
  // The trips by bike (M6-11), whole, last in state.
  state.bikeTrips = bikeTripsOfOutput(output, start);
  // A junction the player has switched may have been the other type when the job started (M5.7-20).
  refactorJunctions(state, switchedJunctions(state.roads), false);
}

/** The nodes whose junction the player has switched, undone since or not (M5.7-20), ascending. */
function switchedJunctions(net: RoadNetwork): number[] {
  const nodes: number[] = [];
  const { nodeFlags } = net;
  const switched = NODE_SWITCHED;
  for (let node = 0; node < nodeFlags.length; node++) if (((nodeFlags[node] as number) & switched) !== 0) nodes.push(node);
  return nodes;
}

/**
 * Nodes at the end of a live road segment a command stamped at or after
 * `start`, 1 each, the rest 0. The job priced them on roads that have
 * changed since, so their factors land as 1, as such a segment's figures
 * land empty.
 */
function changedNodes(net: RoadNetwork, stamp: Float64Array, start: number): Uint8Array {
  const changed = new Uint8Array(nodeIdLimit(net));
  const segs = Math.min(segmentIdLimit(net), stamp.length);
  const { segFlags, segNetwork, segA, segB } = net;
  for (let seg = 0; seg < segs; seg++) {
    if ((stamp[seg] as number) < start || ((segFlags[seg] as number) & SEG_ALIVE) === 0 || segNetwork[seg] !== NETWORK_ROAD) continue;
    changed[segA[seg] as number] = 1;
    changed[segB[seg] as number] = 1;
  }
  return changed;
}

/**
 * The factors on the junctions' delays once `output` has landed (M5.7-11):
 * in each period it routed, the job's as `junctionFactor`, and as
 * `routedFactor` the ones it routed on. Those are `junctionFactor` as it
 * stands until now: one job runs at a time and lands before the next starts
 * (`landAfterTicks` under a day, checked in balance), so this job's are the
 * first to land since it started, and a road command in between only resets
 * the nodes it touched (`endTrafficWatch`), whose routes changed anyway. A
 * node `changed` marks lands at 1. The other periods keep both. Sized to the
 * nodes the job saw, or what was held where that is more; a node in neither
 * reads 1. An output saved before version 57 has none, and leaves the
 * periods it routed at 1.
 */
function factorsLanded(old: Readonly<TrafficState>, output: AssignmentOutput, changed: Uint8Array): Pick<TrafficState, "junctionFactor" | "routedFactor"> {
  const ks = output.periods;
  const n = ks.length;
  const nodes = Math.max(output.junctionFactor.length / n, old.junctionFactor.length / P, old.routedFactor.length / P);
  // 0 is a factor of 1.
  const junctionFactor = new Uint16Array(nodes * P);
  const routedFactor = new Uint16Array(nodes * P);
  junctionFactor.set(old.junctionFactor);
  routedFactor.set(old.routedFactor);
  const given = output.junctionFactor;
  for (let k = 0; k < n; k++) {
    const p = ks[k] as number;
    for (let node = 0; node < nodes; node++) {
      const i = node * P + p;
      routedFactor[i] = i < old.junctionFactor.length ? (old.junctionFactor[i] as number) : 0;
      const j = node * n + k;
      // In whole steps, as state keeps it: the job works it out in full.
      junctionFactor[i] = j < given.length && changed[node] !== 1 ? packFactor(given[j] as number) : 0;
    }
  }
  return { junctionFactor, routedFactor };
}

/**
 * Each period's age once `output` has landed (M5.7-10): one more for each
 * period it routed, the rest as they were. A road changed since its job
 * started leaves every age at zero, where the change put it: the pass did
 * not see the new road, so the next job blends at the starting share. A
 * change on the start tick itself, which the job did see, counts the same,
 * as its stamp makes the segment read empty: one more pass at the start. Read on the last
 * part's tick, fixed when the job started, so a late worker changes nothing.
 */
function blendAged(old: Readonly<TrafficState>, output: AssignmentOutput): Float64Array {
  if (old.blendFrom >= (output.start[0] ?? 0)) return old.blendAge;
  const out = old.blendAge.slice();
  for (const p of output.periods) out[p] = (out[p] ?? 0) + 1;
  return out;
}

/**
 * Each kept pass's weight in its period's volumes once `output` has landed
 * (#1001): in each period it routed, the new pass takes the share it was
 * blended at and each earlier pass keeps what that share left of its own,
 * one place further back; the rest as they were. The share is the one the
 * age on the last part's tick gives, which is the age the job read on its
 * start tick unless a road changed while it ran. Then the age is back at
 * zero and the new pass is weighed at the starting share, more than it was
 * blended at, until the next landings move it back. The weights only pick
 * which routes the drawn cars drive, so that day's cars lean to the newest
 * routes and nothing the sim works out changes.
 */
function passesWeighed(old: Readonly<TrafficState>, output: AssignmentOutput): Float64Array {
  const out = old.passWeight.slice();
  for (const p of output.periods) {
    const share = blendShareOf(old.blendAge[p] ?? 0);
    for (let pass = ROUTED_PASSES - 1; pass > 0; pass--) out[pass * P + p] = (old.passWeight[(pass - 1) * P + p] ?? 0) * (1 - share);
    out[p] = share;
  }
  return out;
}

/** `periodFrom` once `output` has landed: each period it routed from its job's start, from its output and not the schedule (#569), the rest as they were. */
function periodsLanded(periodFrom: Float64Array, output: AssignmentOutput): Float64Array {
  const out = periodFrom.slice();
  for (const p of output.periods) out[p] = output.start[0] ?? 0;
  return out;
}

/**
 * The congested times a rebuild of the travel times reads when it starts
 * part way through a morning peak's landing (#592): those the whole landing
 * leaves, as the remaining parts will write them. Null when no such landing
 * is under way: no part has landed yet, or the last one has, or the job
 * did not route the morning peak, whose landing leaves the morning's times
 * as they read. The travel system runs before the jobs in a step, so the parts
 * landed are those of the steps before this tick's.
 */
export function landingBasis(state: SimState, delay: Float64Array): Float32Array | null {
  for (const job of state.jobs.flight) {
    if (job.kind !== "assignment" || job.land >= state.tick || job.output === null) continue;
    const output = job.output as AssignmentOutput;
    const k = output.periods.indexOf(MORNING_PEAK);
    if (k < 0) return null;
    return landedBasis(state, output, k, delay);
  }
  return null;
}

/**
 * `congestedBasis` of `state` as the whole of `output`, a job that routed
 * the morning peak as its period `morning`, leaves it once its last part lands, read straight from
 * the output and the stamps: a live road segment the job kept
 * (`landFigures`) reads the job's times each way, and every other one its
 * free-flow time, since once `from` moves to the job's start a segment
 * stamped since reads free flow and one the job did not keep is written at
 * free flow. Each read as `congestedBasis` reads it, with what the job's
 * factors add to the junction each way enters over `delay`, each node's
 * delay at no load (M5.7-11). Copying the four
 * per-period arrays to land the output on them took about 8 MB on the
 * 200,000 city every time a change of roads met a morning landing.
 */
function landedBasis(state: SimState, output: AssignmentOutput, morning: number, delay: Float64Array): Float32Array {
  const net = state.roads;
  const segs = segmentIdLimit(net);
  const basis = new Float32Array(2 * segs);
  const start = output.start[0] ?? 0;
  const n = output.periods.length;
  const had = output.volume.length / (2 * n);
  const { time: outTime, spill: outSpill } = output;
  const { stamp } = state.traffic;
  const stamps = stamp.length;
  const { segFlags, segNetwork } = net;
  for (let seg = 0; seg < segs; seg++) {
    if (((segFlags[seg] as number) & SEG_ALIVE) === 0 || segNetwork[seg] !== NETWORK_ROAD) continue;
    const e = 2 * seg;
    const stamped = seg < stamps ? (stamp[seg] as number) : 0;
    // Kept as `landFigures` keeps it, by its first period's time; the morning's pair sits `morning` pairs on.
    if (seg < had && stamped < start && (outTime[2 * n * seg] as number) > 0) {
      const at = 2 * (n * seg + morning);
      // With the delay the jams ahead spill back onto it (M5.7-12).
      basis[e] = (outTime[at] as number) + ((outSpill[at] ?? 0) as number) / SPILL_STEPS;
      basis[e + 1] = (outTime[at + 1] as number) + ((outSpill[at + 1] ?? 0) as number) / SPILL_STEPS;
    } else basis[e] = basis[e + 1] = freeFlowTime(net, seg, true);
  }
  // The morning's factors alone, packed as state keeps them: the only ones
  // the load reads. All of them through `Uint16Array.from` and a callback
  // took about 5 ms on the 200,000 city, on a step that may apply a road
  // command or land a part as well (#1014).
  const given = output.junctionFactor;
  const nodes = Math.floor(given.length / n);
  const factors = new Uint16Array(nodes);
  for (let node = 0; node < nodes; node++) factors[node] = packFactor(given[node * n + morning] as number);
  // The junctions the last part works out again by the type they have now
  // (M5.7-20), from the volumes the whole landing leaves.
  const { volume: outVolume } = output;
  const landed = (seg: number, dir: number): number | null => {
    if (seg < stamps && (stamp[seg] as number) >= start) return null;
    return seg < had && (outTime[2 * n * seg] as number) > 0 ? (outVolume[2 * (n * seg + morning) + dir] as number) : 0;
  };
  for (const node of switchedJunctions(net)) {
    if (node < nodes) factors[node] = packFactor(junctionFactorOf(net, node, MORNING_PEAK, landed));
  }
  addJunctionLoad(basis, net, delay, factors, 1, 0);
  addMainRoads(basis, net, factors, 1, 0);
  return basis;
}

/**
 * Writes the figures of part `part` of `parts` of `output` into the arrays
 * of `state.traffic`, or into new ones where they no longer fit the roads,
 * and returns the arrays (`applyAssignmentPart`).
 */
function landFigures(state: SimState, output: AssignmentOutput, part: number, parts: number): Pick<TrafficState, "volume" | "freight" | "time" | "routed" | "routedEarlier" | "routedEarliest" | "spill"> {
  const net = state.roads;
  const old = state.traffic;
  const start = output.start[0] ?? 0;
  const ks = output.periods;
  const n = ks.length;
  const segs = segmentIdLimit(net);
  const had = output.volume.length / (2 * n);
  // Room for the segment ids, rounded up (`trafficSlots`), so a landing makes them new only when the id limit passes a multiple of `TRAFFIC_ROOM`.
  const slots = trafficSlots(segs);
  const size = slots * FIGURES;
  // Sized to the roads on the first part. A later part only grows them, for
  // a segment a command made past their end since.
  const resize = part === 0 ? old.volume.length !== size : old.volume.length < size;
  const volume = resize ? sized(old.volume, size) : old.volume;
  const freight = resize ? sized(old.freight, size) : old.freight;
  const time = resize ? sized(old.time, size) : old.time;
  const routed = resize ? sized(old.routed, size) : old.routed;
  const routedEarlier = resize ? sized(old.routedEarlier, size) : old.routedEarlier;
  const routedEarliest = resize ? sized(old.routedEarliest, size) : old.routedEarliest;
  // A save from before version 59 grew none: sized like the rest (M5.7-12).
  const spill = resize || old.spill.length < size ? sized(old.spill, size) : old.spill;
  const { stamp } = old;
  // `isRoadSegment` and `trafficHolds(old, seg)` written out over locals, as in `assignmentInput`.
  const { segFlags, segNetwork } = net;
  const oldFrom = old.from;
  const oldFigures = old.volume.length;
  const stamps = stamp.length;
  // The job's figures and the old ones over locals too: read through the
  // objects, eight a segment since #568, they made the land tick's step
  // about a millisecond slower on the 200,000 city; with three periods a
  // job, about 4 ms (#569).
  const { volume: outVolume, freight: outFreight, time: outTime, routed: outRouted, spill: outSpill } = output;
  // By period routed, where its pair sits in a segment's figures.
  const offset = Int32Array.from(ks, (p) => trafficIndex(0, p, FORWARD));
  // Every id the arrays hold, past the id limit too, which holds nothing.
  for (let seg = part; seg < slots; seg += parts) {
    const at = seg * FIGURES;
    if (seg >= segFlags.length || ((segFlags[seg] ?? 0) & SEG_ALIVE) === 0 || segNetwork[seg] !== NETWORK_ROAD) {
      for (let i = at; i < at + FIGURES; i++) volume[i] = freight[i] = time[i] = routed[i] = routedEarlier[i] = routedEarliest[i] = spill[i] = 0;
      continue;
    }
    const stamped = seg < stamps ? (stamp[seg] ?? 0) : 0;
    const kept = seg < had && stamped < start && (outTime[2 * n * seg] as number) > 0;
    // Read before anything below writes: `held` looks at `old.from` and the stamps, not the figures.
    const held = kept && oldFrom >= 0 && (seg + 1) * FIGURES <= oldFigures && stamped < oldFrom;
    // A held segment's other periods keep what they hold, which a new array copied.
    if (!held) {
      // The free-flow time only where a figure needs it: working it out for every segment made the land tick's step slow (#478).
      const t0 = freeFlowTime(net, seg, true);
      for (let i = at; i < at + FIGURES; i++) {
        volume[i] = 0;
        freight[i] = 0;
        time[i] = t0;
        routed[i] = t0;
        routedEarlier[i] = t0;
        routedEarliest[i] = t0;
        spill[i] = 0;
      }
    }
    if (kept) {
      let e = 2 * n * seg;
      for (let k = 0; k < n; k++, e += 2) {
        const i = at + (offset[k] as number);
        // The passes before move one place back (#1001): a held segment's times, a new one's free flow.
        routedEarliest[i] = routedEarlier[i] as number;
        routedEarliest[i + 1] = routedEarlier[i + 1] as number;
        routedEarlier[i] = routed[i] as number;
        routedEarlier[i + 1] = routed[i + 1] as number;
        volume[i] = outVolume[e] as number;
        freight[i] = outFreight[e] as number;
        time[i] = outTime[e] as number;
        routed[i] = outRouted[e] as number;
        spill[i] = outSpill[e] ?? 0;
        volume[i + 1] = outVolume[e + 1] as number;
        freight[i + 1] = outFreight[e + 1] as number;
        time[i + 1] = outTime[e + 1] as number;
        routed[i + 1] = outRouted[e + 1] as number;
        spill[i + 1] = outSpill[e + 1] ?? 0;
      }
    }
  }
  return { volume, freight, time, routed, routedEarlier, routedEarliest, spill };
}

const OUTPUT_KEYS = ["start", "periods", "volume", "freight", "time", "routed", "spill", "shopTrips", "shopTripsMade", "modeTrips", "freightCongested", "freightFree", "trade", "tradeTotals", "junctionFactor"] as const;
/** The line figures' keys (M6-08), each its own kind of array (`checkLineOutput`). */
const LINE_KEYS = Object.keys(LINE_OUTPUT_KEYS);
/** The trips by bus's keys (M6-09, `checkBusTrips`). */
const BUS_KEYS = Object.keys(BUS_OUTPUT_KEYS);
/** The trips by bike's keys (M6-11, `checkBikeTrips`). */
const BIKE_KEYS = Object.keys(BIKE_OUTPUT_KEYS);

/** Null when `output` is an output this job gives, or what is wrong with it. */
export function checkAssignmentOutput(output: unknown, start?: number): string | null {
  if (typeof output !== "object" || output === null) return "it is not an object";
  const o = output as Record<string, unknown>;
  if (
    Object.keys(o).length !== OUTPUT_KEYS.length + LINE_KEYS.length + BUS_KEYS.length + BIKE_KEYS.length ||
    !OUTPUT_KEYS.every((key) => o[key] instanceof (key === "spill" ? Uint16Array : Float64Array)) ||
    !LINE_KEYS.every((key) => key in o) ||
    !BUS_KEYS.every((key) => key in o) ||
    !BIKE_KEYS.every((key) => key in o)
  )
    return "it is not the start tick, the periods, Float64Arrays by segment, the spill's Uint16Array, the zones' figures, the lines', the trips by bus and by bike";
  const from = (o["start"] as Float64Array)[0];
  if ((o["start"] as Float64Array).length !== 1 || !Number.isSafeInteger(from) || (from as number) < 0) return "its start tick is not a whole number";
  if (start !== undefined && from !== start) return "its start tick is not its job's";
  const periods = o["periods"] as Float64Array;
  const n = periods.length;
  if (n === 0 || n > P) return "its periods are not one to four periods";
  for (let k = 0; k < n; k++) {
    const p = periods[k] as number;
    if (!Number.isSafeInteger(p) || p < 0 || p >= P || (k > 0 && p <= (periods[k - 1] as number))) return "its periods are not periods, ascending";
  }
  const length = (o["volume"] as Float64Array).length;
  if (length % (2 * n) !== 0) return "its arrays are not two directions a segment in each period";
  for (const key of ["volume", "freight", "time", "routed", "spill"] as const) {
    const array = o[key] as Float64Array | Uint16Array;
    // An output saved before version 59 has no delay spilled back (M5.7-12): it lands none.
    if (key === "spill" && array.length === 0) continue;
    if (array.length !== length) return "its arrays differ in length";
    if (array instanceof Float64Array && !finiteFigures(array)) return `its ${key} holds a figure that is not a finite number of at least 0`;
  }
  for (const [key, per] of [["shopTrips", 1], ["freightCongested", n], ["freightFree", n]] as const) {
    const array = o[key] as Float64Array;
    if (array.length !== TRAFFIC_ZONES * per) return `its ${key} is not one figure a traffic zone${per > 1 ? " and period" : ""}`;
    if (!finiteFigures(array)) return `its ${key} holds a figure that is not a finite number of at least 0`;
  }
  const modeTrips = o["modeTrips"] as Float64Array;
  if (modeTrips.length !== 0 && modeTrips.length !== TRAFFIC_ZONES * MODES.length) return "its modeTrips is not one figure a traffic zone and mode";
  if (!finiteFigures(modeTrips)) return "its modeTrips holds a figure that is not a finite number of at least 0";
  const made = o["shopTripsMade"] as Float64Array;
  if (made.length !== 1 || !((made[0] as number) >= 0 && (made[0] as number) < Infinity)) return "its shopping trips made are not one finite number of at least 0";
  const factors = o["junctionFactor"] as Float64Array;
  if (factors.length % n !== 0) return "its junctions' factors are not one a node and period";
  for (let i = 0; i < factors.length; i++) {
    const f = factors[i] as number;
    if (!(f >= 1 && f < Infinity)) return "its junctions' factors hold a figure that is not a finite number of at least 1";
  }
  const lineProblem = checkLineOutput(o);
  if (lineProblem !== null) return `its lines' figures are malformed: ${lineProblem}`;
  const busProblem = checkBusTrips(Object.fromEntries(Object.entries(BUS_OUTPUT_KEYS).map(([key, field]) => [field, o[key]])), false);
  if (busProblem !== null) return `its trips by bus are malformed: ${busProblem}`;
  const bikeProblem = checkBikeTrips(Object.fromEntries(Object.entries(BIKE_OUTPUT_KEYS).map(([key, field]) => [field, o[key]])), false);
  if (bikeProblem !== null) return `its trips by bike are malformed: ${bikeProblem}`;
  return tradeProblem(o["trade"] as Float64Array, o["tradeTotals"] as Float64Array);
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
  apply: (state, output, part, parts) => applyAssignmentPart(state, output as AssignmentOutput, part, parts),
  checkOutput: checkAssignmentOutput,
  landAfterTicks: TRAFFIC_BALANCE.assignment.landAfterTicks.value,
  parts: ASSIGNMENT_PARTS as JobParts,
  landTicks: TRAFFIC_BALANCE.assignment.landTicks.value,
};


// ---- The search ----

/**
 * The roads the search walks, as compressed rows: node `n`'s ways out are
 * `first[n]` up to `first[n + 1]`, each to node `to` over segment `seg`,
 * the edge `edge` (`2 * seg` from A to B, `2 * seg + 1` back). Only edges a
 * car may drive: live road segments, a one-way only from A to B. Built once
 * a job from its input; the periods differ only in what each way costs.
 */
export interface RouteRows {
  first: Int32Array;
  to: Int32Array;
  seg: Int32Array;
  edge: Int32Array;
  /** By node: 1 where it has one road and one way in over it, so the search reaches it only from the node at the road's other end. */
  deadEnd: Uint8Array;
  /**
   * The turns (M5.7-13, turns.ts): way `w`'s, from it on to each way out of
   * the node it arrives at, are `turnFirst[w]` on, one for each way out of
   * `to[w]` in the order of the rows, so the turn onto way `v` is
   * `turnFirst[w] + v - first[to[w]]`. `turnKind` is each one's kind.
   */
  turnFirst: Int32Array;
  turnKind: Uint8Array;
  /**
   * By way: `turnFirst[w] - first[to[w]]`, so the turn from way `w` onto
   * way `v` is `turnBase[w] + v`. The search reads it as it reaches a node,
   * in way order, rather than by the way in once the node is settled, which
   * is a read far from the last (#1048).
   */
  turnBase: Int32Array;
  /**
   * By node of the rows: the network's node it is. The rows have the
   * network's nodes, then a second node for each carriageway split in two,
   * whose ids the search's routes give as the node's own.
   */
  real: Int32Array;
}

/**
 * The ways out of every node of `input`'s roads, in segment order at each
 * node. A node where a highway ramp meets a highway, or two highway
 * segments meet, is two, one for each carriageway (roads/carriageways.ts):
 * the node itself and a second past the network's nodes, so a car keeps to
 * the side of the highway its ramp joins and no route turns across the
 * highway there.
 */
export function routeRowsOf(input: RouteGraph): RouteRows {
  const nodes = input.nodeFlags.length;
  const segs = input.segFlags.length;
  const { split, oneWay } = roadTypeFlags(input);
  const sides = carriagewaysOf(input, split);
  const total = nodes + sides.nodes.length;
  const real = new Int32Array(total);
  for (let n = 0; n < nodes; n++) real[n] = n;
  const second = new Int32Array(nodes).fill(NONE);
  sides.nodes.forEach((node, k) => {
    second[node] = nodes + k;
    real[nodes + k] = node;
  });
  // The node a way over segment end `end` at `node` leaves from, and the one it arrives at.
  // Only a segment of a type a split node holds has an end at one.
  const splits = sides.nodes.length > 0;
  const from = (node: number, end: number): number =>
    splits && split[input.segType[end >> 1] ?? 0] !== SPLIT_NONE && sides.leave.get(end) === 1 ? (second[node] ?? node) : node;
  const into = (node: number, end: number): number =>
    splits && split[input.segType[end >> 1] ?? 0] !== SPLIT_NONE && sides.arrive.get(end) === 1 ? (second[node] ?? node) : node;
  const first = new Int32Array(total + 1);
  const drivable = (seg: number): boolean => ((input.segFlags[seg] ?? 0) & SEG_ALIVE) !== 0 && input.segNetwork[seg] === NETWORK_ROAD;
  for (let seg = 0; seg < segs; seg++) {
    if (!drivable(seg)) continue;
    const a = from(input.segA[seg] ?? 0, 2 * seg) + 1;
    first[a] = (first[a] ?? 0) + 1;
    if (oneWay[input.segType[seg] ?? 0] === 1) continue;
    const b = from(input.segB[seg] ?? 0, 2 * seg + 1) + 1;
    first[b] = (first[b] ?? 0) + 1;
  }
  for (let n = 0; n < total; n++) first[n + 1] = (first[n + 1] ?? 0) + (first[n] ?? 0);
  const ways = first[total] ?? 0;
  const to = new Int32Array(ways);
  const seg = new Int32Array(ways);
  const edge = new Int32Array(ways);
  const fill = first.slice(0, total);
  for (let s = 0; s < segs; s++) {
    if (!drivable(s)) continue;
    const a = input.segA[s] ?? 0;
    const b = input.segB[s] ?? 0;
    const fromA = from(a, 2 * s);
    let w = fill[fromA] ?? 0;
    fill[fromA] = w + 1;
    to[w] = into(b, 2 * s + 1);
    seg[w] = s;
    edge[w] = 2 * s;
    if (oneWay[input.segType[s] ?? 0] === 1) continue;
    const fromB = from(b, 2 * s + 1);
    w = fill[fromB] ?? 0;
    fill[fromB] = w + 1;
    to[w] = into(a, 2 * s);
    seg[w] = s;
    edge[w] = 2 * s + 1;
  }
  const roads = new Int32Array(nodes);
  const waysIn = new Int32Array(total);
  for (let s = 0; s < segs; s++) {
    if (!drivable(s)) continue;
    const a = input.segA[s] ?? 0;
    const b = input.segB[s] ?? 0;
    roads[a] = (roads[a] ?? 0) + 1;
    roads[b] = (roads[b] ?? 0) + 1;
  }
  for (let w = 0; w < ways; w++) waysIn[to[w] ?? 0] = (waysIn[to[w] ?? 0] ?? 0) + 1;
  // A split node has two roads at least, so it is never a dead end.
  const deadEnd = new Uint8Array(total);
  for (let n = 0; n < nodes; n++) if (roads[n] === 1 && waysIn[n] === 1) deadEnd[n] = 1;
  // Every turn: from each way, onto each way out of the node it arrives at, by the network's node there.
  const turnFirst = new Int32Array(ways + 1);
  for (let w = 0; w < ways; w++) {
    const n = to[w] ?? 0;
    turnFirst[w + 1] = (turnFirst[w] ?? 0) + (first[n + 1] ?? 0) - (first[n] ?? 0);
  }
  const turnKind = new Uint8Array(turnFirst[ways] ?? 0);
  for (let w = 0; w < ways; w++) {
    const n = to[w] ?? 0;
    const at = real[n] ?? 0;
    const base = (turnFirst[w] ?? 0) - (first[n] ?? 0);
    for (let v = first[n] ?? 0; v < (first[n + 1] ?? 0); v++) turnKind[base + v] = turnAt(input, at, seg[w] ?? 0, seg[v] ?? 0);
  }
  const turnBase = new Int32Array(ways);
  for (let w = 0; w < ways; w++) turnBase[w] = (turnFirst[w] ?? 0) - (first[to[w] ?? 0] ?? 0);
  return { first, to, seg, edge, deadEnd, real, turnFirst, turnKind, turnBase };
}

/** A node's `viaTurn` where it was reached over no way, a start: none of its ways out pays a turn. */
const NO_TURN_BASE = 0x7fffffff;

/** No turn costs: every turn free, as before M5.7-13. */
const NO_TURNS = new Float64Array(0);

/** Buckets in the search's ring, a power of two and a multiple of 32: 128 s of route steps. */
const RING = 1024;
const RING_MASK = RING - 1;
const RING_WORDS = RING >>> 5;
/** `next` of a node waiting in the far heap rather than in a bucket. */
const FAR = -2;

/**
 * One search per origin zone, from all its joins at their start times, to
 * every node its destinations arrive at. Times are whole route steps, so
 * the queue is Dial's: a ring of RING buckets one step wide, each a list of
 * the nodes due at that time, holding every node due less than RING steps
 * after the time the search is at. A node due later, past an edge congested
 * beyond that, waits in a binary heap and moves into its bucket once the
 * search comes within RING steps of it, so the ring never grows with the
 * congestion. Every edge costs at least one step, so nodes due at the same
 * time cannot reach each other, and the order the search takes them from
 * one bucket changes no time and no route: of two ways into a node at the
 * same time the one over the lower segment wins, as routing.ts has it. A
 * dead end, a node with one way in and no other road, is settled as soon as
 * its one neighbour is, since nothing can reach it sooner. Its arrays are
 * kept from one search to the next and told apart by a search number, so
 * nothing one search leaves changes the next one's answer.
 */
export class ZoneSearch {
  /** By node: route steps from the zone's centre, whole numbers. */
  private time: Float64Array;
  /** By node: the segment and the node it was reached over, NONE at a start, and the direction it drove the segment, 0 from A to B (#568). */
  private via: Int32Array;
  private parent: Int32Array;
  private viaDir: Uint8Array;
  /** By node: the way of the rows it was reached over, NONE at a start, whose turn onto each way out `go` adds (M5.7-13). */
  private viaWay: Int32Array;
  /** By node: `RouteRows.turnBase` of `viaWay`, NO_TURN_BASE at a start, written only by a search with turns (#1048). */
  private viaTurn: Int32Array;
  /** By node: the start its route leaves from, once `findRoots` has run. */
  private root: Int32Array;
  /** By node: twice the search number while queued, and one more once settled. */
  private mark: Uint32Array;
  private search = 0;
  /** The bucket ring: the first node due in each bucket, a bit for each bucket that holds one, and by node the next and the one before in its bucket. */
  private head = new Int32Array(RING).fill(NONE);
  private full = new Int32Array(RING_WORDS);
  private next: Int32Array;
  private prev: Int32Array;
  /** Nodes in the ring. */
  private inRing = 0;
  /** The far heap: due times and nodes, earliest first. An entry whose node has since been offered sooner is passed over. */
  private farTime = new Float64Array(64);
  private farNode = new Int32Array(64);
  private farSize = 0;
  /** Nodes in the order they were settled. */
  private order: Int32Array;
  private settled = 0;
  /** Nodes aimed at and not yet settled, and the time the search is at. */
  private left = 0;
  private at = -1;
  /** By node: whether it is a node this search must settle, and thousandths of a car and of freight to carry from it. */
  private target: Uint32Array;
  private carsAt: Float64Array;
  private freightAt: Float64Array;
  /**
   * By node: the piece of road it is on, named by a node (trips.ts); and by
   * that node, whether a start of this search is on the piece. A search
   * aims only at nodes on a piece a start is on: one on another piece is
   * never reached, and aiming at it would walk every road before stopping.
   */
  private piece: Int32Array;
  private onPiece: Uint32Array;
  /** By node: route steps to it at free-flow times along the route the search found, and the search number once worked out (`freeStepsTo`, #480). */
  private freeAt: Float64Array;
  private freeMark: Uint32Array;
  private climb: number[] = [];

  /** By node of the search: the network's node it is (`RouteRows.real`). */
  private real: Int32Array;

  /** A search over the nodes of rows whose `real` is `real`, and the piece of road each is on. */
  constructor(real: Int32Array, piece: Int32Array) {
    const nodes = real.length;
    this.real = real;
    this.freeAt = new Float64Array(nodes);
    this.freeMark = new Uint32Array(nodes);
    this.piece = piece;
    this.onPiece = new Uint32Array(nodes);
    this.time = new Float64Array(nodes);
    this.via = new Int32Array(nodes);
    this.parent = new Int32Array(nodes);
    this.viaDir = new Uint8Array(nodes);
    this.viaWay = new Int32Array(nodes);
    this.viaTurn = new Int32Array(nodes);
    this.root = new Int32Array(nodes);
    this.mark = new Uint32Array(nodes);
    this.next = new Int32Array(nodes);
    this.prev = new Int32Array(nodes);
    this.order = new Int32Array(nodes);
    this.target = new Uint32Array(nodes);
    this.carsAt = new Float64Array(nodes);
    this.freightAt = new Float64Array(nodes);
  }

  /** Whether `node` was settled by the last search. */
  reached(node: number): boolean {
    return node >= 0 && this.mark[node] === 2 * this.search + 1;
  }

  /** Route steps to `node` in the last search, from the zone's centre, or Infinity. */
  stepsTo(node: number): number {
    return this.reached(node) ? (this.time[node] ?? 0) : Infinity;
  }

  /**
   * Route steps to settled `node` along the route the last search found, at
   * free-flow times: the start time of the start it leaves from, then each
   * edge's `segFree` seconds plus the delay it pays at the junction it enters, by way (`Router.delay`), to
   * the nearest step as `wayCosts` prices them, and each turn's `freeTurn`
   * steps on `rows` (`turnCosts` at no load, M5.7-13), none where it is
   * empty. Infinity if not reached. Worked out once a node a search, so
   * routes sharing a stem walk it once.
   */
  freeStepsTo(node: number, segFree: Float64Array, delay: Float64Array, rows?: RouteRows, freeTurn: Float64Array = NO_TURNS): number {
    if (!this.reached(node)) return Infinity;
    const { via, viaWay, parent, freeAt, freeMark, climb } = this;
    const turns = rows !== undefined && freeTurn.length > 0;
    const search = this.search;
    let n = node;
    while (freeMark[n] !== search) {
      if ((via[n] ?? NONE) === NONE) {
        freeAt[n] = this.time[n] ?? 0;
        freeMark[n] = search;
        break;
      }
      climb.push(n);
      n = parent[n] ?? NONE;
    }
    let t = freeAt[n] ?? 0;
    while (climb.length > 0) {
      const c = climb.pop() as number;
      t += routeSteps((segFree[via[c] ?? 0] ?? 0) + (delay[viaWay[c] ?? 0] ?? 0));
      // The turn at the node it was reached from, by the way that node was reached over: none from a start.
      const p = parent[c] ?? NONE;
      const wayIn = turns ? (viaWay[p] ?? NONE) : NONE;
      if (wayIn !== NONE && rows) t += freeTurn[(rows.turnFirst[wayIn] ?? 0) + (viaWay[c] ?? 0) - (rows.first[p] ?? 0)] ?? 0;
      freeAt[c] = t;
      freeMark[c] = search;
    }
    return t;
  }

  /** Seconds to `node` in the last search, from the zone's centre. */
  timeTo(node: number): number {
    return this.stepsTo(node) * ROUTE_STEP;
  }

  /** The segment the last search reached `node` over, NONE at a start. */
  viaOf(node: number): number {
    return this.reached(node) ? (this.via[node] ?? NONE) : NONE;
  }

  /** The start the last search's route to `node` leaves from, NONE if not reached. Call `findRoots` after the search first. */
  rootOf(node: number): number {
    return this.reached(node) ? (this.root[node] ?? NONE) : NONE;
  }

  /** Works out the start every settled node's route leaves from, in the order they were settled: each after the node it was reached from. */
  findRoots(): void {
    const { order, parent, root } = this;
    for (let i = 0; i < this.settled; i++) {
      const node = order[i] ?? 0;
      const from = parent[node] ?? NONE;
      root[node] = from === NONE ? node : (root[from] ?? NONE);
    }
  }

  /** The last search's route to settled `node`: its nodes from the start it leaves to `node`, and the segment between each two. Empty when not reached. A carriageway's second node is given as the network's node. */
  routeTo(node: number): { nodes: number[]; segments: number[] } {
    const nodes: number[] = [];
    const segments: number[] = [];
    if (!this.reached(node)) return { nodes, segments };
    nodes.push(this.real[node] ?? node);
    for (let n = node; (this.via[n] ?? NONE) !== NONE; n = this.parent[n] ?? NONE) {
      segments.push(this.via[n] ?? NONE);
      const back = this.parent[n] ?? NONE;
      nodes.push(this.real[back] ?? back);
    }
    return { nodes: nodes.reverse(), segments: segments.reverse() };
  }

  /**
   * Marks in `into`, by node, for every node the last search settled whose
   * route crosses segment `seg`, 1 plus the direction it drives it (#568):
   * 1 from A to B, 2 back. A route crosses a segment once at most. Every
   * other node it settled gets 0, and nodes it did not settle are left as
   * they were.
   */
  crossings(seg: number, into: Uint8Array): void {
    // A node is settled after the node its route comes from.
    for (let i = 0; i < this.settled; i++) {
      const node = this.order[i] ?? 0;
      const via = this.via[node] ?? NONE;
      into[node] = via === NONE ? 0 : via === seg ? 1 + (this.viaDir[node] ?? 0) : (into[this.parent[node] ?? 0] ?? 0);
    }
  }

  /**
   * Searches from zone `origin`'s joins at their start times until every
   * node `dests` arrive at is settled, or nothing is left. `cost` is each of
   * `graph`'s ways in route steps (`wayCosts`).
   */
  run(input: RouteGraph, rows: RouteRows, cost: Float64Array, zones: TrafficZones, origin: number, dests: readonly number[]): void {
    this.begin();
    this.startFrom(zones, origin);
    for (const d of dests) if (d !== origin) this.aimAt(input, zones, d);
    this.go(rows, cost);
  }

  /** Begins a new search: no start and no target yet, and an empty queue. */
  begin(): void {
    this.search++;
    if (2 * this.search + 1 > 0xffffffff) {
      this.mark.fill(0);
      this.target.fill(0);
      this.onPiece.fill(0);
      this.freeMark.fill(0);
      this.search = 1;
    }
    // The buckets the last search left nodes in, from their bits.
    const { head, full } = this;
    for (let word = 0; this.inRing > 0 && word < RING_WORDS; word++) {
      for (let bits = full[word] ?? 0; bits !== 0; bits &= bits - 1) head[(word << 5) | (31 - Math.clz32(bits & -bits))] = NONE;
      full[word] = 0;
    }
    this.inRing = 0;
    this.farSize = 0;
    this.left = 0;
    this.at = -1;
    this.settled = 0;
  }

  /** Makes `node` one the search must settle before it stops, unless no start is on its piece of road: the starts come first. */
  aim(node: number): void {
    if (node < 0 || this.target[node] === this.search) return;
    const piece = this.piece[node] ?? NONE;
    if (piece < 0 || this.onPiece[piece] !== this.search) return;
    this.target[node] = this.search;
    this.left++;
  }

  /** Aims at every node destination `d` can arrive at: a zone's joins, or an outside connection's node. */
  aimAt(input: Pick<RouteGraph, "connections">, zones: TrafficZones, d: number): void {
    if (d >= OUTSIDE_DESTINATION) this.aim(input.connections[d - OUTSIDE_DESTINATION] ?? NONE);
    else for (let k = zones.first[d] ?? 0; k < (zones.first[d + 1] ?? 0); k++) this.aim(zones.node[k] ?? NONE);
  }

  /** Starts from zone `zone`'s joins, each at its start time. */
  startFrom(zones: TrafficZones, zone: number): void {
    for (let k = zones.first[zone] ?? 0; k < (zones.first[zone + 1] ?? 0); k++) this.start(zones.node[k] ?? NONE, startSteps(zones.startSeconds[k] ?? 0));
  }

  /** Starts from `node` at `steps`: the earlier time, then no segment over a segment, as routing.ts. All starts come before `go`. */
  start(node: number, steps: number): void {
    if (node < 0) return;
    const seen = 2 * this.search;
    if (this.mark[node] === seen) {
      const old = this.time[node] ?? 0;
      if (steps >= old) return;
      this.dequeue(node, old);
    }
    this.mark[node] = seen;
    const piece = this.piece[node] ?? NONE;
    if (piece >= 0) this.onPiece[piece] = this.search;
    this.via[node] = NONE;
    this.viaWay[node] = NONE;
    this.viaTurn[node] = NO_TURN_BASE;
    this.parent[node] = NONE;
    if (this.at < 0 || steps < this.at) {
      // An earlier start: the ring's window moves back to it, so what is in the ring goes to the far heap and comes back as the search reaches it.
      this.at = steps;
      this.spill();
    }
    this.enqueue(node, steps);
  }

  /**
   * Runs the search begun until every node aimed at is settled, or nothing
   * is left. `cost` is each way's cost in route steps (`wayCosts`), and
   * `turn` each turn's (M5.7-13, `RouteRows.turnFirst`), whole steps too,
   * added to the way out by the way the node was reached over: none from a
   * start, and none at all where it is empty.
   */
  go(rows: RouteRows, cost: Float64Array, turn: Float64Array = NO_TURNS): void {
    const search = this.search;
    const seen = 2 * search;
    const settledMark = seen + 1;
    const { time, via, parent, viaDir, viaWay, viaTurn, mark, head, full, next, prev, order, target } = this;
    const { first, to, seg, edge, deadEnd, turnBase: turnBaseOf } = rows;
    const turns = turn.length > 0;
    let { settled, left, at, inRing } = this;
    while (left > 0 && (inRing > 0 || this.farSize > 0)) {
      if (inRing === 0) at = Math.max(at, this.farTime[0] ?? at);
      // Into the ring: every far node now due within one turn of it.
      if (this.farSize > 0 && (this.farTime[0] ?? Infinity) < at + RING) {
        this.inRing = inRing;
        this.pull(at);
        inRing = this.inRing;
      }
      if (inRing === 0) continue;
      let b = at & RING_MASK;
      let node = head[b] ?? NONE;
      if (node === NONE) {
        // On to the next bucket that holds a node: every node in the ring is due within one turn of it.
        let word = b >>> 5;
        let bits = ((full[word] ?? 0) >>> (b & 31)) << (b & 31);
        while (bits === 0) {
          word = (word + 1) & (RING_WORDS - 1);
          bits = full[word] ?? 0;
        }
        const nb = (word << 5) | (31 - Math.clz32(bits & -bits));
        at += (nb - b) & RING_MASK;
        b = nb;
        // A far node due before that bucket comes in first.
        if (this.farSize > 0 && (this.farTime[0] ?? Infinity) < at + RING) continue;
        node = head[b] ?? NONE;
      }
      // Off the front of its bucket.
      const after = next[node] ?? NONE;
      head[b] = after;
      if (after !== NONE) prev[after] = NONE;
      else full[b >>> 5] = (full[b >>> 5] ?? 0) & ~(1 << (b & 31));
      inRing--;
      mark[node] = settledMark;
      order[settled++] = node;
      if (target[node] === search) left--;
      // Where the turns onto this node's ways out start, less its first way: none from a start.
      // Every node settled here was started or reached in this search, so with turns its viaTurn is this search's.
      const turnBase = turns ? (viaTurn[node] ?? NO_TURN_BASE) : NO_TURN_BASE;
      const turned = turnBase !== NO_TURN_BASE;
      for (let w = first[node] ?? 0, end = first[node + 1] ?? 0; w < end; w++) {
        const n = to[w] ?? 0;
        const m = mark[n] ?? 0;
        if (m === settledMark) continue;
        const t = at + (cost[w] ?? 0) + (turned ? (turn[turnBase + w] ?? 0) : 0);
        const s = seg[w] ?? 0;
        if (m === seen) {
          const old = time[n] ?? 0;
          if (t > old || (t === old && s >= (via[n] ?? NONE))) continue;
          via[n] = s;
          viaWay[n] = w;
          if (turns) viaTurn[n] = turnBaseOf[w] ?? 0;
          parent[n] = node;
          viaDir[n] = (edge[w] ?? 0) & 1;
          if (t === old) continue;
          // Out of its bucket; a far node's heap entry is left, and passed over when it comes up.
          const before = prev[n] ?? NONE;
          const later = next[n] ?? NONE;
          if (later !== FAR) {
            if (before === NONE) {
              const ob = old & RING_MASK;
              head[ob] = later;
              if (later === NONE) full[ob >>> 5] = (full[ob >>> 5] ?? 0) & ~(1 << (ob & 31));
            } else next[before] = later;
            if (later !== NONE) prev[later] = before;
            inRing--;
          }
        } else {
          via[n] = s;
          viaWay[n] = w;
          if (turns) viaTurn[n] = turnBaseOf[w] ?? 0;
          parent[n] = node;
          viaDir[n] = (edge[w] ?? 0) & 1;
          if (deadEnd[n] === 1) {
            // Nothing else reaches it: settled now, after the node it hangs from.
            mark[n] = settledMark;
            time[n] = t;
            order[settled++] = n;
            if (target[n] === search) left--;
            continue;
          }
          mark[n] = seen;
        }
        if (t - at < RING) {
          time[n] = t;
          const nb = t & RING_MASK;
          const h = head[nb] ?? NONE;
          next[n] = h;
          prev[n] = NONE;
          if (h !== NONE) prev[h] = n;
          else full[nb >>> 5] = (full[nb >>> 5] ?? 0) | (1 << (nb & 31));
          head[nb] = n;
          inRing++;
        } else {
          this.at = at;
          this.enqueue(n, t);
        }
      }
    }
    this.settled = settled;
    this.left = left;
    this.at = at;
    this.inRing = inRing;
  }

  /** Puts `cars` thousandths of a car's worth, and `freight` thousandths of a truck among them, at `node`, to carry back to the origin. */
  load(node: number, cars: number, freight: number): void {
    this.carsAt[node] = (this.carsAt[node] ?? 0) + cars;
    this.freightAt[node] = (this.freightAt[node] ?? 0) + freight;
  }

  /** Carries every load back up the tree of routes onto the edges it drives, `2 * seg + dir`, into `pass` and `passFreight`, and clears it. */
  carry(pass: Float64Array, passFreight: Float64Array): void {
    const { order, carsAt, freightAt, via, parent, viaDir } = this;
    for (let i = this.settled - 1; i >= 0; i--) {
      const node = order[i] ?? 0;
      const cars = carsAt[node] ?? 0;
      if (cars === 0) continue;
      const freight = freightAt[node] ?? 0;
      carsAt[node] = 0;
      freightAt[node] = 0;
      const seg = via[node] ?? NONE;
      if (seg === NONE) continue;
      const e = 2 * seg + (viaDir[node] ?? 0);
      pass[e] = (pass[e] ?? 0) + cars;
      passFreight[e] = (passFreight[e] ?? 0) + freight;
      const back = parent[node] ?? NONE;
      carsAt[back] = (carsAt[back] ?? 0) + cars;
      freightAt[back] = (freightAt[back] ?? 0) + freight;
    }
  }

  /** Queues `node` at `t` steps, at or after the time the search is at: in its bucket within one turn of the ring, else in the far heap. */
  private enqueue(node: number, t: number): void {
    this.time[node] = t;
    if (t - this.at < RING) {
      const b = t & RING_MASK;
      const h = this.head[b] ?? NONE;
      this.next[node] = h;
      this.prev[node] = NONE;
      if (h !== NONE) this.prev[h] = node;
      else this.full[b >>> 5] = (this.full[b >>> 5] ?? 0) | (1 << (b & 31));
      this.head[b] = node;
      this.inRing++;
      return;
    }
    this.next[node] = FAR;
    if (this.farSize === this.farTime.length) {
      const times = new Float64Array(this.farSize * 2);
      times.set(this.farTime);
      const nodes = new Int32Array(this.farSize * 2);
      nodes.set(this.farNode);
      this.farTime = times;
      this.farNode = nodes;
    }
    let i = this.farSize++;
    while (i > 0) {
      const up = (i - 1) >> 1;
      const ut = this.farTime[up] ?? 0;
      if (ut <= t) break;
      this.farTime[i] = ut;
      this.farNode[i] = this.farNode[up] ?? 0;
      i = up;
    }
    this.farTime[i] = t;
    this.farNode[i] = node;
  }

  /** Takes queued `node`, due at `old`, out of its bucket; one in the far heap is left there, and passed over when it comes up. */
  private dequeue(node: number, old: number): void {
    const before = this.prev[node] ?? NONE;
    const after = this.next[node] ?? NONE;
    if (after === FAR) return;
    if (before === NONE) {
      const b = old & RING_MASK;
      this.head[b] = after;
      if (after === NONE) this.full[b >>> 5] = (this.full[b >>> 5] ?? 0) & ~(1 << (b & 31));
    } else this.next[before] = after;
    if (after !== NONE) this.prev[after] = before;
    this.inRing--;
  }

  /** Moves every node in the ring to the far heap: the window is to move back. Only while starting. */
  private spill(): void {
    if (this.inRing === 0) return;
    const moved: number[] = [];
    for (let b = 0; b < RING; b++) for (let n = this.head[b] ?? NONE; n !== NONE; n = this.next[n] ?? NONE) moved.push(n);
    this.head.fill(NONE);
    this.full.fill(0);
    this.inRing = 0;
    for (const n of moved) this.enqueue(n, this.time[n] ?? 0);
  }

  /** Moves every far node due within one turn of the ring from `at` into its bucket, passing over entries for nodes since queued sooner. */
  private pull(at: number): void {
    const seen = 2 * this.search;
    this.at = at;
    while (this.farSize > 0 && (this.farTime[0] ?? Infinity) < at + RING) {
      const t = this.farTime[0] ?? 0;
      const node = this.farNode[0] ?? 0;
      // Off the top of the heap.
      const lastTime = this.farTime[--this.farSize] ?? 0;
      const lastNode = this.farNode[this.farSize] ?? 0;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= this.farSize) break;
        const r = l + 1;
        const c = r < this.farSize && (this.farTime[r] ?? 0) < (this.farTime[l] ?? 0) ? r : l;
        if ((this.farTime[c] ?? 0) >= lastTime) break;
        this.farTime[i] = this.farTime[c] ?? 0;
        this.farNode[i] = this.farNode[c] ?? 0;
        i = c;
      }
      this.farTime[i] = lastTime;
      this.farNode[i] = lastNode;
      if (this.mark[node] === seen && this.next[node] === FAR && this.time[node] === t) this.enqueue(node, t);
    }
  }
}
