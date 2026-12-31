// Asking the sim about the trips the last assignment routed (M5-25, #489):
// which route a pair of zones was given, which pairs cross a road segment,
// and which pops are on a pair. For the traffic overlay's panel (#482) and
// the cars on screen (#483): cars are drawn from routes the sim has already
// assigned (CLAUDE.md rule 8).
//
// No route is kept for any pair: storing one for every pair of about 2,300
// zones would be far too large. State keeps instead the times the last pass
// routed on (`TrafficState.routed`), and every answer here searches again,
// with the pass's own searches, rules and edge prices (assign.ts: a near
// trip from its own zone, a long one through its group's search, #478), on
// those times, and the junctions at the factors on their delays it routed
// on (`TrafficState.routedFactor`, M5.7-11). With one period routed a day,
// each period's times are from the last job that routed it.
// What it cannot keep is everything else the pass read on its start tick:
// the answers read the zones and the junctions as they are now. So an
// answer gives back the route the pass loaded while the city is as it was
// then, and drifts from it as the city changes before the next job lands:
//
// - A segment a command touched since reads its free-flow time, as the
//   next job will start from.
// - A zone's centre is the middle of its buildings, which grow and go with
//   no command, so its joins' start times move, and with them, at a near
//   tie, the join a route leaves or arrives at. The test town, growing,
//   shows none of this between a job's start and the next landing
//   (assigned-trips.test.ts).
// - A node's junction type follows its roads, so a road built at a node
//   reprices the edges into it.
// - `segmentTrips` and `tripPops` build the trips from the pops as they are
//   now, so their cars drift from the pass's as pops move in, out and
//   between jobs.
//
// - `assignedRoute` reads only the roads, the buildings' lots and the
//   traffic, which a client's copy holds exactly, so it runs on the mirror
//   too and the client can route a car itself. `AssignedRoutes` answers
//   many pairs from one build of the zones and the junction delays.
// - `segmentTrips` and `tripPops` read the pops, which only the sim has
//   (a delta carries no pop rows, pops/delta.ts), so a client asks the sim
//   worker (protocol.ts). Both build the trip table from the pops as they
//   are now. `segmentTrips` routes every origin again, about one pass of
//   searches. `tripPops` picks by a hash of the pop and the tick, never the
//   sim's generator. `tripPopsMany` answers many pairs from one build of the
//   trip table and one read of the pops, as `tripPops` answers each (#541).
//   With the pops they give the trucks on a freight pair (M5.7-15): the
//   building each leaves and reaches, picked by a hash of the pair, the
//   truck and the tick, and what it carries.
//
// None of them writes state: asking never changes the state hash.

import { BUILDING_TYPES } from "../buildings/balance";
import { BUILDING_ALIVE, BUILDING_LANDMARK } from "../buildings/buildings";
import { NO_HOME, NO_WORK, POP_ALIVE, workersFor } from "../pops/pops";
import { segmentIdLimit } from "../roads/network";
import type { SimState } from "../state";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { assignmentInput, junctionDelays, junctionTypeCodes, mainRoadEdges, pairRoute, prepareAssignment, routePairs, routedFigures, routerOf, turnCosts, wayCosts, type RoutedInput, type Router, type RouteGraph, type ZoneSearch } from "./assign";
import { roadTypeOf } from "../roads/types";
import { FORWARD, ROUTED_PASSES, TRAFFIC_DIRECTIONS, TRAFFIC_FIGURES, TRAFFIC_PERIODS, carsWorth, isRoadSegment, passWeightOf, trafficIndex, trafficRoutedTime, type TrafficState } from "./traffic";
import { MODES, MODE_DRIVING, SHARE_UNITS, splitPair, type ModeSplitter } from "./modes";
import { CAR_UNITS, OUTSIDE_DESTINATION, SHIFT_WORK, modeSplitterFor, tripZonesOf, tripsInput, tripsOf, type ClassTrips, type TripTable } from "./trips";
import { NO_ZONE, TRAFFIC_ZONES, buildTrafficZones, type TrafficZones } from "./zones";
import { BusSearch, busNetworkOf } from "../transit/bus-trips";
import { CyclingSearch, cyclingNetworkOf } from "./cycling";
import { lineExtraWaits } from "../transit/crowding";

const P = TRAFFIC_PERIODS;
const ROUTE_STEP = TRAFFIC_BALANCE.assignment.routeStepSeconds.value;

/** A question the sim cannot answer, and why. */
export interface TripQueryRefusal {
  ok: false;
  reason: string;
}

// ---- Checking a question ----

function whole(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v);
}

/** Null when `period` is a period's index, or what is wrong with it. */
function checkPeriod(period: unknown): string | null {
  return whole(period) && period >= 0 && period < P ? null : `the period must be a whole number from 0 to ${P - 1}`;
}

/**
 * Null when `origin` to `destination` in `period` is a pair of zones `state`
 * can be asked about, or what is wrong with it. Either end is a traffic
 * zone or `OUTSIDE_DESTINATION + k` for outside connection k, an import
 * starting at one (M5.7-07), but not both: no trip goes from one connection
 * to another.
 */
export function checkZonePair(state: Readonly<SimState>, origin: unknown, destination: unknown, period: unknown): string | null {
  const most = OUTSIDE_DESTINATION + state.connections.length;
  if (!whole(origin) || origin < 0 || origin >= most) return `the origin must be a traffic zone or an outside connection, from 0 to ${most - 1}`;
  if (!whole(destination) || destination < 0 || destination >= most) return `the destination must be a traffic zone or an outside connection, from 0 to ${most - 1}`;
  if (origin >= OUTSIDE_DESTINATION && destination >= OUTSIDE_DESTINATION) return "the origin and the destination cannot both be outside connections";
  return checkPeriod(period);
}

// ---- The routes ----

/** The route the last pass gave a pair: its nodes from the origin's start join to where it reaches the destination, the segment between each two, and the seconds to there from the origin zone's centre. */
export interface AssignedRoute {
  nodes: Int32Array;
  segments: Int32Array;
  seconds: number;
}

/** By segment, period and direction (`trafficIndex`), the seconds pass `pass` routed on, 0 the last (#1001), for every segment id of `state`'s network. */
function routedTimes(state: Readonly<SimState>, segs: number, pass = 0): Float64Array {
  const time = new Float64Array(segs * TRAFFIC_FIGURES);
  for (let seg = 0; seg < segs; seg++) {
    if (!isRoadSegment(state.roads, seg)) continue;
    for (let p = 0; p < P; p++) for (let dir = 0; dir < TRAFFIC_DIRECTIONS; dir++) time[trafficIndex(seg, p, dir)] = trafficRoutedTime(state, seg, p, dir, pass);
  }
  return time;
}

/**
 * The kept passes of period `period` whose routes carry any of its volumes
 * (#1001), each with its share of them over all the kept passes' together:
 * the last alone where no earlier pass has a weight, as in a save from
 * before version 57.
 */
export function routedPasses(traffic: Readonly<TrafficState>, period: number): { pass: number; share: number }[] {
  let total = 0;
  for (let pass = 0; pass < ROUTED_PASSES; pass++) total += passWeightOf(traffic, pass, period);
  const out: { pass: number; share: number }[] = [];
  for (let pass = 0; pass < ROUTED_PASSES; pass++) {
    const w = passWeightOf(traffic, pass, period);
    if (w > 0) out.push({ pass, share: w / total });
  }
  return out.length > 0 ? out : [{ pass: 0, share: 1 }];
}

/**
 * The routes the last pass gave, for any number of pairs of zones, from one
 * build of the zones and the junction delays: for a client that routes
 * many cars. It reads `state` when it is made and when a period is first
 * asked for; make a new one after the roads, the buildings or the traffic
 * change. Not state.
 */
export class AssignedRoutes {
  private readonly router: Router;
  /** By pass (#1001), the times it routed on, worked out when a route of it is first asked for. */
  private readonly times: (Float64Array | null)[] = Array.from({ length: ROUTED_PASSES }, () => null);
  /** By pass and period, `pass * TRAFFIC_PERIODS + period`, the edges' prices. */
  private readonly costs: (Float64Array | null)[] = Array.from({ length: ROUTED_PASSES * P }, () => null);
  /** By period, the turns' prices (M5.7-13): every kept pass prices them at the last pass's factors, as its junctions. */
  private readonly turns: (Float64Array | null)[] = Array.from({ length: P }, () => null);
  /** The factors the last pass routed on (M5.7-11). Every kept pass prices its junctions with them: earlier passes' factors are not kept. */
  private readonly factors: Uint16Array;
  private readonly landed: boolean;

  constructor(private readonly state: Readonly<SimState>) {
    const net = state.roads;
    const graph: RouteGraph = {
      nodeX: net.nodeX,
      nodeZ: net.nodeZ,
      nodeFlags: net.nodeFlags,
      nodeFirstSeg: net.nodeFirstSeg,
      segNextA: net.segNextA,
      segNextB: net.segNextB,
      segA: net.segA,
      segB: net.segB,
      segCX: net.segCX,
      segCZ: net.segCZ,
      segType: net.segType,
      segNetwork: net.segNetwork,
      segFlags: net.segFlags,
      connections: state.connections,
      typeClass: net.types.typeClass,
      typeSlots: net.types.typeSlots,
      typeNumber: net.types.typeNumber,
    };
    const types = junctionTypeCodes(net);
    this.router = routerOf(graph, buildTrafficZones(state as SimState), junctionDelays(net), types, mainRoadEdges(net, types));
    this.factors = state.traffic.routedFactor;
    this.landed = state.traffic.from >= 0;
  }

  /**
   * The route the last pass gave `origin` to `destination` in `period`, or
   * null where it gave none: before any assignment landed, for a trip
   * inside one zone, which the pass shares over the zone's own streets, and
   * for a pair no road joins. `pass` is a kept pass (#1001), 0 the last, 1
   * the one before and so on: the route that pass gave. Throws on a pair
   * `checkZonePair` refuses or a pass that is not kept.
   */
  route(origin: number, destination: number, period: number, pass = 0): AssignedRoute | null {
    const problem = checkZonePair(this.state, origin, destination, period);
    if (problem !== null) throw new RangeError(problem);
    if (!whole(pass) || pass < 0 || pass >= ROUTED_PASSES) throw new RangeError(`the pass must be a whole number from 0 to ${ROUTED_PASSES - 1}`);
    if (!this.landed || origin === destination) return null;
    let cost = this.costs[pass * P + period] ?? null;
    if (cost === null) {
      let time = this.times[pass] ?? null;
      if (time === null) {
        time = routedTimes(this.state, this.state.roads.segFlags.length, pass);
        this.times[pass] = time;
      }
      // The junctions at the factors the last pass routed on (M5.7-11), not those its landing left.
      cost = wayCosts(this.router, time, period, P, this.factors, period);
      this.costs[pass * P + period] = cost;
    }
    let turn = this.turns[period] ?? null;
    if (turn === null) {
      turn = turnCosts(this.router, this.factors, period);
      this.turns[period] = turn;
    }
    const route = pairRoute(this.router, cost, origin, destination, turn);
    if (route === null) return null;
    return { nodes: Int32Array.from(route.nodes), segments: Int32Array.from(route.segments), seconds: route.steps * ROUTE_STEP };
  }
}

/**
 * The route the last assignment's pass gave `origin` to `destination` in
 * `period`, from the times it routed on and its search; see
 * `AssignedRoutes.route`. Runs on a client's copy as on the sim's state.
 */
export function assignedRoute(state: Readonly<SimState>, origin: number, destination: number, period: number, pass = 0): AssignedRoute | null {
  return new AssignedRoutes(state).route(origin, destination, period, pass);
}

// ---- The pairs on a segment ----

/**
 * The pairs whose route in the last pass crosses a segment, by origin then
 * destination ascending, then direction, with their vehicles, the trucks
 * among them, the cars' worth they load the road with, a truck as
 * `CARS_PER_TRUCK` cars (M5.7-08), and the direction they drive it (#568):
 * `FORWARD`, from node A to node B, or `BACKWARD`.
 */
export interface SegmentTrips {
  ok: true;
  origin: Int32Array;
  destination: Int32Array;
  /** Vehicles, cars and trucks each once. */
  cars: Float64Array;
  /** Trucks among `cars`. */
  freight: Float64Array;
  /** Cars' worth: `cars` with each truck counted as `CARS_PER_TRUCK` cars, as the pass loads it. */
  load: Float64Array;
  dir: Uint8Array;
  /**
   * The kept pass whose route a car of the pair drives over the segment
   * (#1001): of those whose route crosses it that way, the one that puts the
   * most of the pair's cars there, the later on a tie.
   */
  pass: Uint8Array;
}

/** The assignment's input as it would be now for period `period`, with the times the last pass routed on in place of the congested ones. */
function routedInput(state: SimState, period: number): RoutedInput {
  const input = routedFigures(assignmentInput(state, [period]));
  input.time = passTimes(state, period, 0, input.time.length);
  return input;
}

/** By edge, `2 * seg + dir`, as an input holds its times: the seconds pass `pass` routed on in period `period`, for `edges` edges. */
function passTimes(state: SimState, period: number, pass: number, edges: number): Float64Array {
  const all = routedTimes(state, segmentIdLimit(state.roads), pass);
  return Float64Array.from({ length: edges }, (_, e) => all[trafficIndex(e >> 1, period, e & 1)] ?? 0);
}

/**
 * The pairs of zones whose route in `period` crosses road segment
 * `segment` either way, with their cars: every origin with trips routed again on the
 * times each kept pass routed on, with its search (#1001). Each pass's
 * cars count at its share of the passes' weight together (`routedPasses`),
 * and a pair on the segment in more than one pass is listed once a
 * direction with its cars from each added up, and the pass that put the
 * most there. A trip inside one zone is on the segment when it is one of
 * the zone's own streets, with its share of them by length, as the pass
 * loads it. So while the pops and the city are as the passes found them,
 * the cars' worth adds up to the kept passes' volume on the segment in
 * their proportions, each direction's pairs to that direction's (#568):
 * near the blended volume the city has, which the passes before them make
 * up the rest of. A trip inside one zone goes half each way on a two-way
 * street and all from A to B on a one-way, as the pass loads it. The trips
 * are the pops' as they are now (see the top of the file). About one pass
 * of searches a kept pass, run where it is asked, which on the sim worker
 * holds up the steps. Changes nothing.
 */
export function segmentTrips(state: SimState, segment: number, period: number): SegmentTrips | TripQueryRefusal {
  if (!whole(segment) || !isRoadSegment(state.roads, segment)) return { ok: false, reason: "the segment is not a road" };
  const problem = checkPeriod(period);
  if (problem !== null) return { ok: false, reason: problem };
  if (state.traffic.from < 0) return { ok: false, reason: "no assignment has landed yet" };
  const input = routedInput(state, period);
  // The bus on the lines' landed paths (M6-09), so the table splits as the job's did.
  const work = prepareAssignment(input, undefined, state.linePaths);
  // By origin, destination and direction: the pair's figures, and the cars each pass put there.
  type Entry = { o: number; d: number; dir: number; cars: number; freight: number; load: number; best: number; most: number };
  const entries = new Map<number, Entry>();
  const zones = OUTSIDE_DESTINATION + state.connections.length;
  let pass = 0;
  let share = 1;
  const add = (o: number, d: number, c: number, f: number, dir: number): void => {
    const key = (o * zones + d) * TRAFFIC_DIRECTIONS + dir;
    let e = entries.get(key);
    if (!e) {
      e = { o, d, dir, cars: 0, freight: 0, load: 0, best: pass, most: -1 };
      entries.set(key, e);
    }
    const cars = (share * c) / CAR_UNITS;
    e.cars += cars;
    e.freight += (share * f) / CAR_UNITS;
    e.load += (share * carsWorth(c, f)) / CAR_UNITS;
    // The passes go from the earliest to the last, so a tie goes to the later.
    if (cars >= e.most) {
      e.most = cars;
      e.best = pass;
    }
  };
  const oneWay = roadTypeOf(input, input.segType[segment] ?? 0)?.oneWay === true;
  const passes = routedPasses(state.traffic, period).reverse();
  // The turns at the last pass's factors, as its junctions (M5.7-13).
  const turns = turnCosts(work, state.traffic.routedFactor, period);
  for (const p of passes) {
    pass = p.pass;
    share = p.share;
    const time = p.pass === 0 ? input.time : passTimes(state, period, p.pass, input.time.length);
    // By search: which of the nodes it settled have a route that crosses the segment.
    const crossing = new Map<ZoneSearch, Uint8Array>();
    const marks = (search: ZoneSearch): Uint8Array => {
      let into = crossing.get(search);
      if (!into) {
        into = new Uint8Array(work.rows.real.length);
        crossing.set(search, into);
      }
      return into;
    };
    routePairs(work, period, wayCosts(work, time, 0, 1, state.traffic.routedFactor, period), {
      searched: (search) => search.crossings(segment, marks(search)),
      inside: (o, c, f) => {
        for (let k = work.ownFirst[o] ?? 0; k < (work.ownFirst[o + 1] ?? 0); k++) {
          if (work.ownSeg[k] !== segment) continue;
          const own = work.ownShare[k] ?? 0;
          if (own <= 0) continue;
          // Half each way on a two-way street, all of it A to B on a one-way, as the pass loads it.
          if (oneWay) add(o, o, c * own, f * own, FORWARD);
          else for (let dir = 0; dir < TRAFFIC_DIRECTIONS; dir++) add(o, o, c * own * 0.5, f * own * 0.5, dir);
        }
      },
      route: (o, d, c, f, local, node, group, arrive) => {
        // 1 plus the direction where the route crosses the segment, 0 where it does not.
        const mark = (marks(local)[node] ?? 0) || (group !== null ? (marks(group)[arrive] ?? 0) : 0);
        if (mark !== 0) add(o, d, c, f, mark - 1);
      },
    }, turns);
  }
  // By origin, then destination: the walk goes group by group.
  const order = [...entries.values()].sort((a, b) => a.o - b.o || a.d - b.d || a.dir - b.dir);
  return {
    ok: true,
    origin: Int32Array.from(order, (e) => e.o),
    destination: Int32Array.from(order, (e) => e.d),
    cars: Float64Array.from(order, (e) => e.cars),
    freight: Float64Array.from(order, (e) => e.freight),
    load: Float64Array.from(order, (e) => e.load),
    dir: Uint8Array.from(order, (e) => e.dir),
    pass: Uint8Array.from(order, (e) => e.best),
  };
}

// ---- The pops on a pair ----

/** The most pops one `tripPops` question may ask for. A limit on the question, not a balance figure. */
export const TRIP_POPS_LIMIT = 100;

/** A pop's trip on a pair: from home to work, from work home, or from home to the shops. */
export const TRIP_TO_WORK = 0;
export const TRIP_HOME = 1;
export const TRIP_SHOPPING = 2;

/** No building, for a shopping trip to a zone whose shops have closed since. */
export const NO_PLACE = -1;

/**
 * Pops on a pair in a period, the most likely first, with the pair's cars
 * then: all of them, and the freight part, which no pop drives. By pop: its
 * id, its trip (`TRIP_TO_WORK`, `TRIP_HOME` or `TRIP_SHOPPING`), its size,
 * its home building, and its workplace or the shop it goes to.
 *
 * By truck, where the pair carries freight in the period (M5.7-15): the
 * building it leaves and the one it reaches, `NO_PLACE` at an outside
 * connection or in a zone with no building of the kind, and its load,
 * `LOAD_MATERIALS` or `LOAD_GOODS`.
 */
export interface TripPops {
  ok: true;
  cars: number;
  freight: number;
  pop: Int32Array;
  trip: Uint8Array;
  size: Uint8Array;
  home: Int32Array;
  place: Int32Array;
  truckFrom: Int32Array;
  truckTo: Int32Array;
  truckLoad: Uint8Array;
}

/** A truck's load (M5.7-15): goods, an office's freight included, or raw materials. */
export const LOAD_GOODS = 0;
export const LOAD_MATERIALS = 1;

/** By building type: 1 for a commercial or mixed building, which shoppers go to (trips.ts). */
const SHOP = Uint8Array.from(BUILDING_TYPES, (t) => (t.zone === "commercial" || t.zone === "mixed" ? 1 : 0));
const DENSITY = Uint8Array.from(BUILDING_TYPES, (t) => t.density);
/**
 * By building type and load, the buildings that ship it and those that take
 * it (M5.7-15, PRD "The chain"): raw materials leave a materials plant for a
 * factory, goods leave a factory, or an office for its own freight, for a
 * shop or a mixed building. 2 for an office, which ships goods only where
 * its zone has no factory with people working.
 */
const SHIPS = [Uint8Array.from(BUILDING_TYPES, (t) => (t.makes === "goods" ? 1 : t.zone === "office" ? 2 : 0)), Uint8Array.from(BUILDING_TYPES, (t) => (t.makes === "materials" ? 1 : 0))];
const TAKES = [Uint8Array.from(BUILDING_TYPES, (t) => (t.takes === "goods" ? 1 : 0)), Uint8Array.from(BUILDING_TYPES, (t) => (t.takes === "materials" ? 1 : 0))];

/** Cars in thousandths on `origin` to `destination` in `period` in a class's table. */
function pairCars(trips: ClassTrips, origin: number, destination: number, period: number): number {
  for (let i = trips.first[origin] ?? 0; i < (trips.first[origin + 1] ?? 0); i++) if (trips.to[i] === destination) return trips.cars[i * P + period] ?? 0;
  return 0;
}

/** The index of `origin` to `destination` in a class's table, or -1. */
function pairIndex(trips: ClassTrips, origin: number, destination: number): number {
  for (let i = trips.first[origin] ?? 0; i < (trips.first[origin + 1] ?? 0); i++) if (trips.to[i] === destination) return i;
  return -1;
}

/** Cars in thousandths on all of `origin`'s row in `period`. */
function rowCars(trips: ClassTrips, origin: number, period: number): number {
  let sum = 0;
  for (let i = trips.first[origin] ?? 0; i < (trips.first[origin + 1] ?? 0); i++) sum += trips.cars[i * P + period] ?? 0;
  return sum;
}

/** Spreads the bits of a 32-bit word (murmur3's finaliser): integer operations only. */
function mix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** A number in (0, 1] from `a`, `b`, the tick and a salt alone: the same on every host, and nothing drawn from the sim's generator. */
function draw(a: number, b: number, tick: number, salt: number): number {
  let h = mix((a ^ Math.imul(salt, 0x9e3779b9)) >>> 0);
  h = mix((h ^ b) >>> 0);
  h = mix((h ^ tick) >>> 0);
  h = mix((h ^ Math.floor(tick / 4294967296)) >>> 0);
  return (h + 1) / 4294967296;
}

const SALT_POP = 1;
const SALT_SHOP = 2;
const SALT_LOAD = 3;
const SALT_FROM = 4;
const SALT_TO = 5;

/**
 * Up to `count` pops whose trip in `period` is on `origin` to
 * `destination`, picked in proportion to the cars each puts on the pair
 * with priority sampling: each candidate's cars over a draw in (0, 1] from
 * its id, its trip and the tick, the highest first, the lower id on a tie.
 * A pop on the pair two ways, to work and to the shops, counts once, by
 * whichever of its trips draws the higher priority. A pop commutes on the pair when its home and its workplace
 * are in the pair's zones, either way round, and the trip table has the
 * pair's commutes, its cars in the period by its workplace's shares, a
 * factory's or a plant's shifts or the day's hours (M5.7-09); it shops on the pair when its home is in the origin and
 * the table sends the origin's shoppers to the destination, its share the
 * pair's part of the origin's shopping cars. Each trip counts only its pop's
 * wealth band's driving share on the pair, by the split of the trip to work
 * for a commute (M6-07): a pop that walks is not in a car. A shopper's shop is one of the
 * destination's shops with people working, picked by their number the same
 * way. The trips are the pops' as they are now. Changes nothing.
 */
export function tripPops(state: SimState, origin: number, destination: number, period: number, count: number): TripPops | TripQueryRefusal {
  const problem = checkZonePair(state, origin, destination, period) ?? checkCount(count);
  if (problem !== null) return { ok: false, reason: problem };
  const input = tripsInput(state);
  const zones = tripZonesOf(input);
  const bus = landedBusSearch(state, zones);
  const bike = bikeSearch(state, zones);
  return pickPops(state, zones.buildingZone, tripsOf(input, zones, undefined, bus, bike), modeSplitterFor(input, zones), bus, bike, [origin], [destination], period, count)[0] as TripPops;
}

/** The most pairs one `tripPopsMany` question may list. A limit on the question, not a balance figure. */
export const TRIP_POPS_PAIRS_LIMIT = 200;

/** A `tripPopsMany` answer: by pair listed, in the order listed, what `tripPops` gives for it. */
export interface TripPopsMany {
  ok: true;
  pairs: (TripPops | TripQueryRefusal)[];
}

/**
 * `tripPops` for each of `pairs`, each an origin and a destination, in
 * `period`, up to `count` pops each (#541). It builds the trip table once
 * and reads the pops once, filing each pop under every listed pair it is
 * on, so many pairs cost about what one does. For each pair it gives
 * exactly what `tripPops` gives, a refusal included, and a pair listed
 * twice gets an equal answer twice, each its own copy. It refuses the question as a whole
 * only when `pairs` is not a list of pairs or lists more than
 * `TRIP_POPS_PAIRS_LIMIT`. Changes nothing.
 */
export function tripPopsMany(state: SimState, pairs: readonly (readonly [number, number])[], period: number, count: number): TripPopsMany | TripQueryRefusal {
  // Checked as it came, from a worker port or a socket.
  if (!Array.isArray(pairs)) return { ok: false, reason: "the pairs must be a list of [origin, destination]" };
  // The length first, so a long list is refused before it is read.
  if (pairs.length > TRIP_POPS_PAIRS_LIMIT) return { ok: false, reason: `a question may list at most ${TRIP_POPS_PAIRS_LIMIT} pairs` };
  // By index, so a sparse list's holes are refused too.
  for (let i = 0; i < pairs.length; i++) {
    const pair: unknown = pairs[i];
    if (!Array.isArray(pair) || pair.length !== 2) return { ok: false, reason: "the pairs must be a list of [origin, destination]" };
  }
  const listed = pairs as readonly (readonly [unknown, unknown])[];
  const countProblem = checkCount(count);
  const answers: (TripPops | TripQueryRefusal | null)[] = listed.map(([o, d]) => {
    const problem = checkZonePair(state, o, d, period) ?? countProblem;
    return problem === null ? null : { ok: false, reason: problem };
  });
  // Each pair asked about once, whatever times it is listed.
  const slot = new Map<number, number>();
  const origins: number[] = [];
  const destinations: number[] = [];
  const at = listed.map(([o, d], i) => {
    if (answers[i] !== null) return -1;
    const key = (o as number) * (OUTSIDE_DESTINATION + state.connections.length) + (d as number);
    let s = slot.get(key);
    if (s === undefined) {
      s = origins.length;
      slot.set(key, s);
      origins.push(o as number);
      destinations.push(d as number);
    }
    return s;
  });
  if (origins.length > 0) {
    const input = tripsInput(state);
    const zones = tripZonesOf(input);
    const bus = landedBusSearch(state, zones);
    const bike = bikeSearch(state, zones);
    const picked = pickPops(state, zones.buildingZone, tripsOf(input, zones, undefined, bus, bike), modeSplitterFor(input, zones), bus, bike, origins, destinations, period, count);
    // A pair listed twice gets an answer of its own, equal to the first.
    const given = new Set<number>();
    at.forEach((s, i) => {
      if (s < 0) return;
      const answer = picked[s] as TripPops;
      answers[i] = given.has(s)
        ? { ...answer, pop: answer.pop.slice(), trip: answer.trip.slice(), size: answer.size.slice(), home: answer.home.slice(), place: answer.place.slice(), truckFrom: answer.truckFrom.slice(), truckTo: answer.truckTo.slice(), truckLoad: answer.truckLoad.slice() }
        : answer;
      given.add(s);
    });
  }
  return { ok: true, pairs: answers as (TripPops | TripQueryRefusal)[] };
}

/** Null when `count` is a number of pops one question may ask for, or what is wrong with it. */
function checkCount(count: unknown): string | null {
  return whole(count) && count >= 1 && count <= TRIP_POPS_LIMIT ? null : `the count must be a whole number from 1 to ${TRIP_POPS_LIMIT}`;
}

/**
 * The pops `tripPops` gives on each pair `origins[k]` to `destinations[k]`,
 * from one read of the pops: the picking `tripPops` and `tripPopsMany`
 * share. The pairs are checked and listed once each; `zoneOf` and `table`
 * are the zones and the trip table of the city as it is now.
 */
/**
 * The bus search on the lines as they last landed (M6-09), for a question
 * that builds its own trip table: the stops and buses as they are now, so
 * the table splits as the job's did while the lines stay as it found them.
 * A full line's extra wait (M6-10) is the one it has now, which the landing
 * worked out from the job's riders: on a full line the question answers the
 * next job's split, not the one that landed.
 * Null where no line runs.
 */
function landedBusSearch(state: SimState, zones: TrafficZones): BusSearch | null {
  const net = busNetworkOf({ stopX: state.stops.x, stopZ: state.stops.z, stopFlags: state.stops.flags, lineBuses: state.lines.buses, lineExtraWait: lineExtraWaits(state.lines, state.lineCrowds) }, state.linePaths, zones);
  return net ? new BusSearch(net) : null;
}

/** The bike's search on the roads as they are now (M6-11), for a question that builds its own trip table, as the job builds it. */
function bikeSearch(state: SimState, zones: TrafficZones): CyclingSearch {
  return new CyclingSearch(cyclingNetworkOf(state.roads, zones));
}

function pickPops(state: SimState, zoneOf: Int32Array, table: TripTable, splitter: ModeSplitter, bus: BusSearch | null, bike: CyclingSearch, origins: readonly number[], destinations: readonly number[], period: number, count: number): TripPops[] {
  const n = origins.length;
  const B = TRAFFIC_BALANCE;
  const { flags, home, work, size, children, wealth } = state.pops;
  const perCommute = B.trips.commutesPerWorker.value / B.trips.peoplePerCar.values.commute;
  const periodName = PERIODS[period] as (typeof PERIODS)[number];
  // A pop working in an industrial building works shifts and commutes by the industry shares, as the trip table counts it (trips.ts, M5.7-09).
  const outShare = [B.periods.share.commuteOut[periodName] * perCommute, B.periods.share.industryCommuteOut[periodName] * perCommute];
  const homeShare = [B.periods.share.commuteHome[periodName] * perCommute, B.periods.share.industryCommuteHome[periodName] * perCommute];
  const shoppingRate = [B.trips.shoppingPerHousehold.values.low, B.trips.shoppingPerHousehold.values.medium, B.trips.shoppingPerHousehold.values.high];
  const perHousehold = B.trips.peoplePerHousehold.value;
  const buildingType = state.buildings.type;
  const tick = state.tick;
  const most = OUTSIDE_DESTINATION + state.connections.length;
  const modeShares = new Uint16Array(MODES.length);
  // A pair's perceived seconds by bus, each pair searched once (M6-09).
  const busSeconds = new Map<number, number>();
  const busTo = (o: number, d: number): number => {
    if (!bus) return Infinity;
    const key = o * TRAFFIC_ZONES + d;
    let seconds = busSeconds.get(key);
    if (seconds === undefined) {
      bus.from(o);
      seconds = bus.secondsTo(d);
      busSeconds.set(key, seconds);
    }
    return seconds;
  };
  // And by bike (M6-11).
  const bikeSeconds = new Map<number, number>();
  const bikeTo = (o: number, d: number): number => {
    const key = o * TRAFFIC_ZONES + d;
    let seconds = bikeSeconds.get(key);
    if (seconds === undefined) {
      bike.from(o);
      seconds = bike.secondsTo(d);
      bikeSeconds.set(key, seconds);
    }
    return seconds;
  };

  const answers: TripPops[] = [];
  // The pairs a pop's commute may be on, by origin and destination, and the pairs its shopping may be on, by origin.
  const commutePair = new Map<number, number>();
  const shoppingPairs = new Map<number, number[]>();
  const shopShare = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const origin = origins[k] ?? 0;
    const destination = destinations[k] ?? 0;
    const commuteCars = pairCars(table.commute, origin, destination, period);
    const shoppingCars = pairCars(table.shopping, origin, destination, period);
    const freightCars = pairCars(table.freight, origin, destination, period);
    answers.push({
      ok: true,
      cars: (commuteCars + shoppingCars + freightCars) / CAR_UNITS,
      freight: freightCars / CAR_UNITS,
      pop: new Int32Array(0),
      trip: new Uint8Array(0),
      size: new Uint8Array(0),
      home: new Int32Array(0),
      place: new Int32Array(0),
      truckFrom: new Int32Array(0),
      truckTo: new Int32Array(0),
      truckLoad: new Uint8Array(0),
    });
    if (commuteCars > 0) commutePair.set(origin * most + destination, k);
    // The origin's shopping trips in every mode, walkers as cars' worth: each pop's offer below takes its own driving share (M6-07).
    const shopRow = shoppingCars > 0 ? rowCars(table.shopping, origin, period) + (rowCars(table.walking.shopping, origin, period) + (table.bus ? rowCars(table.bus.shopping, origin, period) : 0) + (table.cycling ? rowCars(table.cycling.shopping, origin, period) : 0)) / B.trips.peoplePerCar.values.shopping : 0;
    shopShare[k] = shopRow > 0 ? ((B.periods.share.shopping[periodName] / B.trips.peoplePerCar.values.shopping) * shoppingCars) / shopRow : 0;
    if ((shopShare[k] ?? 0) > 0) {
      const list = shoppingPairs.get(origin);
      if (list) list.push(k);
      else shoppingPairs.set(origin, [k]);
    }
  }

  // Every candidate trip on each pair, with its priority.
  const candPop: number[][] = answers.map(() => []);
  const candTrip: number[][] = answers.map(() => []);
  const candPriority: number[][] = answers.map(() => []);
  const offer = (k: number, p: number, trip: number, cars: number): void => {
    if (!(cars > 0)) return;
    (candPop[k] as number[]).push(p);
    (candTrip[k] as number[]).push(trip);
    (candPriority[k] as number[]).push(cars / draw(p, trip, tick, SALT_POP));
  };
  if (commutePair.size > 0 || shoppingPairs.size > 0) {
    for (let p = 0; p < flags.length; p++) {
      if (((flags[p] ?? 0) & POP_ALIVE) === 0) continue;
      const h = home[p] ?? NO_HOME;
      if (h === NO_HOME) continue;
      const hz = zoneOf[h] ?? NO_ZONE;
      if (hz === NO_ZONE) continue;
      const w = work[p] ?? NO_WORK;
      if (commutePair.size > 0 && w !== NO_WORK) {
        const wz = zoneOf[w] ?? NO_ZONE;
        if (wz !== NO_ZONE) {
          const out = commutePair.get(hz * most + wz);
          const back = commutePair.get(wz * most + hz);
          if (out !== undefined || back !== undefined) {
            // Only its band's driving share drives, both ways, by the split of its trip to work (M6-07).
            splitPair(splitter, hz, wz, wealth[p] ?? 0, modeShares, busTo(hz, wz), bikeTo(hz, wz));
            const workers = (workersFor(size[p] ?? 0, children[p] ?? 0) * (modeShares[MODE_DRIVING] ?? 0)) / SHARE_UNITS;
            const shift = SHIFT_WORK[buildingType[w] ?? 0] ?? 0;
            if (out !== undefined) offer(out, p, TRIP_TO_WORK, workers * (outShare[shift] ?? 0));
            if (back !== undefined) offer(back, p, TRIP_HOME, workers * (homeShare[shift] ?? 0));
          }
        }
      }
      const shopping = shoppingPairs.get(hz);
      if (shopping) {
        const s = size[p] ?? 0;
        const households = (DENSITY[buildingType[h] ?? 0] ?? 1) <= 1 || s <= perHousehold ? 1 : s / perHousehold;
        const rate = households * (shoppingRate[wealth[p] ?? 0] ?? 0);
        for (const k of shopping) {
          splitPair(splitter, hz, destinations[k] ?? 0, wealth[p] ?? 0, modeShares, busTo(hz, destinations[k] ?? 0), bikeTo(hz, destinations[k] ?? 0));
          offer(k, p, TRIP_SHOPPING, (rate * (shopShare[k] ?? 0) * (modeShares[MODE_DRIVING] ?? 0)) / SHARE_UNITS);
        }
      }
    }
  }

  // The most likely pops on each pair, each pop once.
  const picked: number[][] = answers.map((_, k) => {
    const pops = candPop[k] as number[];
    const trips = candTrip[k] as number[];
    const priority = candPriority[k] as number[];
    const order = pops.map((_, i) => i);
    order.sort((a, b) => (priority[b] ?? 0) - (priority[a] ?? 0) || (pops[a] ?? 0) - (pops[b] ?? 0) || (trips[a] ?? 0) - (trips[b] ?? 0));
    const chosen: number[] = [];
    const taken = new Set<number>();
    for (const i of order) {
      if (chosen.length === count) break;
      const p = pops[i] ?? 0;
      if (taken.has(p)) continue;
      taken.add(p);
      chosen.push(i);
    }
    return chosen;
  });

  // The shops and the people working at each, in the destinations with a shopper picked.
  const shopZones = new Set<number>();
  picked.forEach((chosen, k) => {
    if (chosen.some((i) => candTrip[k]?.[i] === TRIP_SHOPPING)) shopZones.add(destinations[k] ?? 0);
  });
  const shopsIn = new Map<number, { id: number; working: number }[]>();
  if (shopZones.size > 0) {
    const working = new Map<number, number>();
    for (let p = 0; p < flags.length; p++) {
      if (((flags[p] ?? 0) & POP_ALIVE) === 0) continue;
      const w = work[p] ?? NO_WORK;
      if (w === NO_WORK || !shopZones.has(zoneOf[w] ?? NO_ZONE)) continue;
      working.set(w, (working.get(w) ?? 0) + workersFor(size[p] ?? 0, children[p] ?? 0));
    }
    const bf = state.buildings.flags;
    for (const z of shopZones) shopsIn.set(z, []);
    for (const [id, people] of working) {
      if (!(people > 0) || ((bf[id] ?? 0) & (BUILDING_ALIVE | BUILDING_LANDMARK)) !== BUILDING_ALIVE || SHOP[buildingType[id] ?? 0] !== 1) continue;
      shopsIn.get(zoneOf[id] ?? NO_ZONE)?.push({ id, working: people });
    }
    for (const shops of shopsIn.values()) shops.sort((a, b) => a.id - b.id);
  }
  const shopFor = (p: number, zone: number): number => {
    let best = NO_PLACE;
    let most = -1;
    for (const { id, working } of shopsIn.get(zone) ?? []) {
      const priority = working / draw(p, id, tick, SALT_SHOP);
      if (priority > most) {
        best = id;
        most = priority;
      }
    }
    return best;
  };

  answers.forEach((answer, k) => {
    const chosen = picked[k] as number[];
    if (chosen.length === 0) return;
    const pops = candPop[k] as number[];
    const trips = candTrip[k] as number[];
    answer.pop = Int32Array.from(chosen, (i) => pops[i] ?? 0);
    answer.trip = Uint8Array.from(chosen, (i) => trips[i] ?? 0);
    answer.size = Uint8Array.from(answer.pop, (p) => size[p] ?? 0);
    answer.home = Int32Array.from(answer.pop, (p) => home[p] ?? NO_HOME);
    answer.place = Int32Array.from(chosen, (i) => {
      const p = pops[i] ?? 0;
      return trips[i] === TRIP_SHOPPING ? shopFor(p, destinations[k] ?? 0) : (work[p] ?? NO_WORK);
    });
  });
  pickTrucks(state, zoneOf, table, origins, destinations, count, answers);
  return answers;
}

/**
 * The trucks on each pair with freight in `period` (M5.7-15), into
 * `answers`: `count` of them, each a load of the pair's raw materials or
 * goods by their share of its day, and a building of the kind that ships
 * that load in the origin zone and one of the kind that takes it in the
 * destination, each picked in proportion to the people working there with
 * priority sampling on a draw from the pair, the truck and the tick, as
 * shoppers find their shops. An end at an outside connection, or in a zone
 * with no such building with people working, is `NO_PLACE`.
 */
function pickTrucks(state: SimState, zoneOf: Int32Array, table: TripTable, origins: readonly number[], destinations: readonly number[], count: number, answers: TripPops[]): void {
  const most = OUTSIDE_DESTINATION + state.connections.length;
  const tick = state.tick;
  const zones = new Set<number>();
  const loaded: number[] = [];
  answers.forEach((answer, k) => {
    if (!(answer.freight > 0)) return;
    loaded.push(k);
    if ((origins[k] ?? 0) < OUTSIDE_DESTINATION) zones.add(origins[k] ?? 0);
    if ((destinations[k] ?? 0) < OUTSIDE_DESTINATION) zones.add(destinations[k] ?? 0);
  });
  if (loaded.length === 0) return;
  // The people working at each building in those zones, by zone, in id order.
  const { flags, work, size, children } = state.pops;
  const working = new Map<number, number>();
  for (let p = 0; p < flags.length; p++) {
    if (((flags[p] ?? 0) & POP_ALIVE) === 0) continue;
    const w = work[p] ?? NO_WORK;
    if (w === NO_WORK || !zones.has(zoneOf[w] ?? NO_ZONE)) continue;
    working.set(w, (working.get(w) ?? 0) + workersFor(size[p] ?? 0, children[p] ?? 0));
  }
  const bf = state.buildings.flags;
  const buildingType = state.buildings.type;
  const inZone = new Map<number, { id: number; working: number; type: number }[]>();
  for (const [id, people] of working) {
    if (!(people > 0) || ((bf[id] ?? 0) & (BUILDING_ALIVE | BUILDING_LANDMARK)) !== BUILDING_ALIVE) continue;
    const z = zoneOf[id] ?? NO_ZONE;
    const list = inZone.get(z);
    const entry = { id, working: people, type: buildingType[id] ?? 0 };
    if (list) list.push(entry);
    else inZone.set(z, [entry]);
  }
  for (const list of inZone.values()) list.sort((a, b) => a.id - b.id);
  /** The building of zone `zone` picked for truck `truck` of pair `pair` among those `kind` marks, the first rank found first; `NO_PLACE` with none. */
  const pick = (zone: number, kind: Uint8Array, pair: number, truck: number, salt: number): number => {
    if (zone >= OUTSIDE_DESTINATION) return NO_PLACE;
    const list = inZone.get(zone) ?? [];
    for (const rank of [1, 2]) {
      let best = NO_PLACE;
      let top = -1;
      for (const b of list) {
        if (kind[b.type] !== rank) continue;
        const priority = b.working / draw(pair, b.id + truck * 1048576, tick, salt);
        if (priority > top) {
          best = b.id;
          top = priority;
        }
      }
      if (best !== NO_PLACE) return best;
    }
    return NO_PLACE;
  };
  for (const k of loaded) {
    const answer = answers[k] as TripPops;
    const origin = origins[k] ?? 0;
    const destination = destinations[k] ?? 0;
    const i = pairIndex(table.freight, origin, destination);
    let day = 0;
    for (let p = 0; p < P; p++) day += table.freight.cars[i * P + p] ?? 0;
    const materials = day > 0 ? (table.freightMaterials[i] ?? 0) / day : 0;
    const pair = origin * most + destination;
    answer.truckFrom = new Int32Array(count);
    answer.truckTo = new Int32Array(count);
    answer.truckLoad = new Uint8Array(count);
    for (let j = 0; j < count; j++) {
      // A draw in (0, 1]: raw materials when it falls within their share.
      const load = draw(pair, j, tick, SALT_LOAD) <= materials ? LOAD_MATERIALS : LOAD_GOODS;
      answer.truckLoad[j] = load;
      answer.truckFrom[j] = pick(origin, SHIPS[load] as Uint8Array, pair, j, SALT_FROM);
      answer.truckTo[j] = pick(destination, TAKES[load] as Uint8Array, pair, j, SALT_TO);
    }
  }
}

/**
 * The trips a day made on foot out of traffic zone `zone` (M6-07), by the
 * zone each goes to, ascending: commutes, to work from the zone's homes and
 * home from its workplaces, and shopping from its homes, in people, as the
 * trip table has them now. They load no road, so no other question lists
 * them. The trips are the pops' as they are now (see the top of the file).
 * Changes nothing.
 */
export interface ZoneWalking {
  ok: true;
  zone: number;
  destination: Int32Array;
  commute: Float64Array;
  shopping: Float64Array;
}

/** `ZoneWalking` for `zone`: one trip table, built where it is asked. */
export function zoneWalking(state: SimState, zone: number): ZoneWalking | TripQueryRefusal {
  if (!whole(zone) || zone < 0 || zone >= TRAFFIC_ZONES) return { ok: false, reason: "the zone is not a traffic zone" };
  const input = tripsInput(state);
  const zones = tripZonesOf(input);
  const { commute, shopping } = tripsOf(input, zones, undefined, landedBusSearch(state, zones), bikeSearch(state, zones)).walking;
  const P = TRAFFIC_PERIODS;
  const day = (trips: ClassTrips, k: number): number => {
    let sum = 0;
    for (let p = 0; p < P; p++) sum += trips.cars[k * P + p] ?? 0;
    return sum / CAR_UNITS;
  };
  const destination: number[] = [];
  const walks: [number[], number[]] = [[], []];
  // The two rows merged by destination, each ascending.
  let i = commute.first[zone] ?? 0;
  const iEnd = commute.first[zone + 1] ?? 0;
  let j = shopping.first[zone] ?? 0;
  const jEnd = shopping.first[zone + 1] ?? 0;
  while (i < iEnd || j < jEnd) {
    const di = i < iEnd ? (commute.to[i] ?? 0) : Infinity;
    const dj = j < jEnd ? (shopping.to[j] ?? 0) : Infinity;
    const d = Math.min(di, dj);
    destination.push(d);
    walks[0].push(di === d ? day(commute, i++) : 0);
    walks[1].push(dj === d ? day(shopping, j++) : 0);
  }
  return { ok: true, zone, destination: Int32Array.from(destination), commute: Float64Array.from(walks[0]), shopping: Float64Array.from(walks[1]) };
}
