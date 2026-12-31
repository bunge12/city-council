// Trips (M5-12, PRD "M5 Traffic" and "Traffic zones"): the car trips the
// city's pops and workplaces make between traffic zones in each period.
//
// `tripsInput` runs in the step on the assignment job's start tick and
// copies what the trips read out of state into typed arrays: the roads, the
// buildings' lots and types, the pops, the outside connections and the free
// flow travel table. `tripsOf` is a pure function of that copy, so it runs in
// the job's work (#475), in a worker or inline, never in the step. Assignment
// (#477) calls both.
//
// Three classes of trip, each its own sparse table, so freight can be routed
// and its delay read apart (#480, and M9's truck ban):
//
// - Commutes. Each live pop with a home and a job sends its workers from its
//   home's zone to its workplace's zone, `commutesPerWorker` a day, and back.
//   The trips out spread over the periods by `periods.share.commuteOut` and
//   the trips home by `commuteHome`, so the morning peak's commutes are the
//   evening peak's turned round, in a different amount. A pop working in an
//   industrial building, a factory or a materials plant, works shifts: its
//   trips go by `industryCommuteOut` and `industryCommuteHome` instead,
//   with a real share at midday and at night (M5.7-09). Cars are workers
//   over `peoplePerCar.commute`.
// - Shopping. Each household makes `shoppingPerHousehold` trips a day by its
//   wealth. A pop in a density 1 home, a house's, a plex's or a corner
//   walk-up's, is one household, as its newcomers are drawn at 1 to 4
//   people. A pop in a denser home is a block of people, and shops as its
//   people over `peoplePerHousehold` households, at least one. The trips go to the shop zones, those with people
//   working in commercial or mixed buildings, within
//   `sparse.longestDriveSeconds.shopping` of free-flow drive, the nearest
//   `sparse.destinationsPerOrigin` of them. Each takes a share by its shop
//   workers times the weight of the drive to it, the curve job matching uses
//   (`jobWeight`). The share is the expected one, with no draw from the
//   generator. Cars are trips over `peoplePerCar.shopping`, spread over the
//   periods by `periods.share.shopping`.
// - Freight (M5.7-07). Every flow of the day's balance (trade.ts) is
//   freight, one trip for each truck load: raw materials from a zone of
//   materials plants to a zone of factories, goods from a zone of factories
//   to a zone of shops, exports from the zone that made them to an outside
//   connection and imports from an outside connection to the zone that
//   takes them. Exports and imports split between the connections the
//   zone's road reaches by the weight of the drive to each, each share
//   rounded down and the largest taking what that leaves. Each office
//   makes `freightPerJob.office` trips a day for each person working
//   there, almost none, outside the balance: they go to the shop zones,
//   split as shopping is with freight's own longest drive, or are counted.
//   A pair adds up every flow on it by the day, in whole thousandths, and
//   then spreads the day over the periods by `periods.share.freight`, the
//   period with the largest share taking what the rounding leaves, so the
//   trips add up to the balance's flows exactly (`FreightLoads`). Each pair
//   keeps the part of its loads that carries raw materials
//   (`freightMaterials`); the rest carries goods.
//
// Jobs here are people working, not the jobs a building offers: a shop or a
// factory nobody works at is closed, draws no shoppers and ships nothing.
//
// The drive times are M3's free-flow travel table (travel-times.ts), the
// last whole one, read through a 500 m travel zone for each 250 m traffic
// zone: the one its busiest join's node is in, with `sameZoneSeconds`
// inside one. Issue #479 makes that table congested, and these splits
// follow it. The table measures each 500 m zone from one source node,
// which may be on another piece of road than a traffic zone's buildings
// load onto, so it can say "no route" for a pair a road joins. Such a pair
// reads the straight line between the zones' centres at street speed.
//
// A trip has a route when a road joins its two ends: some piece of road
// (one-ways joining both ways, as in roads/outside.ts) holds a join of each
// zone that buildings load onto (zones.ts). A trip with none, from a zone no
// road joins or between pieces of road that do not meet, is dropped and
// counted, by class, in cars a day (`droppedCars`). Shopping and an
// office's freight from a zone a road joins, with no shop zone within the longest
// drive on its road, has nowhere to go: it is counted apart
// (`unservedCars`), so a new town with no shops yet does not read as cut off. A trip inside one zone stays on the
// zone's own row, for assignment to load onto the local streets.
//
// The table: for each class, rows by origin zone, each row's destinations
// ascending, and for each pair its cars in each period in thousandths of a
// car, whole numbers (`CAR_UNITS`). Each figure is rounded once from a sum
// taken in a fixed order, so every host gives the same bytes and adds them
// up the same. A freight destination of `TRAFFIC_ZONES + k` is outside
// connection `k`, and the freight table has a row for each connection after
// the zones', its imports. A pair whose four periods all round to nothing is
// left out. The balance's flows are joined by road by its own rules, so the
// table drops none of its freight. A pair joined only against a one-way
// has no route in assignment, an import as any other trip.
//
// Exact arithmetic only (CLAUDE.md rule 6): sums, products, division and
// `Math.floor`.

import { copyRoadTypeRows } from "../roads/types";
import { BUILDING_TYPES } from "../buildings/balance";
import { BUILDING_ALIVE, BUILDING_LANDMARK } from "../buildings/buildings";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "../chunks";
import type { JobData } from "../jobs/jobs";
import { jobWeight } from "../pops/matching";
import { NO_HOME, NO_WORK, POP_ALIVE, workersFor } from "../pops/pops";
import { NETWORK_ROAD, NODE_ALIVE, NONE, SEG_ALIVE, nodeIdLimit, segmentIdLimit } from "../roads/network";
import { ROUTING_BALANCE } from "../roads/routing";
import type { SimState } from "../state";
import { NO_ROUTE_SECONDS, TRAVEL_ZONES, readableTravelTimes } from "../travel-times";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { LOAD_UNITS, TRADE_GOODS, tradeIndex } from "./trade-figures";
import { tradeOf, type TradeBalance } from "./trade";
import { MODES, MODE_BUS, MODE_CYCLING, MODE_DRIVING, MODE_WALKING, SHARE_UNITS, WEALTH_BANDS, modeSplitterOf, splitPairModes, type ModeSplitter } from "./modes";
import type { CyclingSearch } from "./cycling";
import type { BusSearch } from "../transit/bus-trips";
import { NO_ZONE, STREET_SECONDS_PER_METRE, TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, buildTrafficZonesFrom, zoneLotsOf, type TrafficZones } from "./zones";

/** The classes of trip, each a table of its own. */
export const TRIP_CLASSES = ["commute", "shopping", "freight"] as const;
export type TripClass = (typeof TRIP_CLASSES)[number];

/** A table's cars are whole thousandths of a car. */
export const CAR_UNITS = 1000;

/** A freight destination of `OUTSIDE_DESTINATION + k` is outside connection `k`, and so is a freight origin. */
export const OUTSIDE_DESTINATION = TRAFFIC_ZONES;

// A load of the daily balance is one freight trip, both in thousandths.
if (LOAD_UNITS !== CAR_UNITS) throw new RangeError("trips: a load and a car must be counted in the same units");

/** What `tripsInput` copies out of state: plain typed arrays, so it moves to a worker by transfer. */
export interface TripsInput extends JobData {
  nodeX: Float64Array;
  nodeZ: Float64Array;
  nodeFlags: Int32Array;
  segA: Int32Array;
  segB: Int32Array;
  segType: Uint8Array;
  segNetwork: Uint8Array;
  segLevelA: Uint8Array;
  segLevelB: Uint8Array;
  segFlags: Uint8Array;
  /** The rows of the city's custom road types (roads/types.ts, M5.6-06), so the job works out a custom type's numbers as the sim does. */
  typeClass: Uint8Array;
  typeSlots: Uint8Array;
  typeNumber: Int32Array;
  /** By building id: 1 for a live building whose lot is there. */
  lotPlaced: Uint8Array;
  lotX: Float64Array;
  lotZ: Float64Array;
  lotFirstSeg: Int32Array;
  buildingFlags: Uint8Array;
  buildingType: Uint16Array;
  popFlags: Uint8Array;
  popHome: Int32Array;
  popWork: Int32Array;
  popSize: Uint8Array;
  popChildren: Uint8Array;
  popWealth: Uint8Array;
  /** The outside connections' edge nodes. */
  connections: Int32Array;
  /** M3's last whole travel table and its sources, both empty before the first is built. */
  travelTable: Uint16Array;
  travelSources: Int32Array;
}

/** One class's sparse table. */
export interface ClassTrips {
  /** Origin zone `o`'s pairs are `first[o]` up to `first[o + 1]`. */
  first: Int32Array;
  /** By pair: the destination, ascending within a row. */
  to: Int32Array;
  /** By pair and period, `pair * PERIODS.length + period`: cars in thousandths. */
  cars: Uint32Array;
}

/** The trips made on foot (M6-07): a sparse table by purpose, in the shape of a class's, its `cars` whole thousandths of a person. They load no road. */
export interface WalkingTrips {
  commute: ClassTrips;
  shopping: ClassTrips;
}

/** The trip table: one sparse table a class, and what was dropped. */
export interface TripTable {
  /** Each class's cars are the driving share alone (M6-07); freight always drives. */
  commute: ClassTrips;
  shopping: ClassTrips;
  /** Its rows go on past the zones': origin `OUTSIDE_DESTINATION + k` is outside connection `k`, whose trips are imports. */
  freight: ClassTrips;
  /** By freight pair: of its loads a day, in thousandths, those that carry raw materials; the rest carry goods, an office's freight included (M5.7-07). */
  freightMaterials: Uint32Array;
  /** By class in `TRIP_CLASSES` order: cars a day, in thousandths, with no route. */
  droppedCars: Float64Array;
  /** By class: cars a day, in thousandths, from a zone a road joins with no shop zone within the longest drive. A commute always has its workplace. */
  unservedCars: Float64Array;
  /** The people who walk, by pair, in each period (M6-07). */
  walking: WalkingTrips;
  /** The people who take the bus, by pair, in each period (M6-09), in the walking table's shape. Every pair's way by bus is found from its origin (transit/bus-trips.ts). Left out, none: a table built by hand of cars alone. */
  bus?: WalkingTrips;
  /** The people who ride a bike, by pair, in each period (M6-11), in the walking table's shape. Every pair's ride is found from its origin (cycling.ts). Left out, none. */
  cycling?: WalkingTrips;
}

/** A class's table with no pairs. */
export function noTrips(): ClassTrips {
  return { first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) };
}

/** Copies what `tripsOf` reads out of `state` as it is now. Fresh arrays; writes nothing. */
export function tripsInput(state: SimState): TripsInput {
  const net = state.roads;
  const nodes = nodeIdLimit(net);
  const segs = segmentIdLimit(net);
  const lots = zoneLotsOf(state);
  const b = state.buildings;
  const buildings = b.flags.length;
  const p = state.pops;
  const pops = p.flags.length;
  const travel = readableTravelTimes(state);
  return {
    nodeX: net.nodeX.slice(0, nodes),
    nodeZ: net.nodeZ.slice(0, nodes),
    nodeFlags: net.nodeFlags.slice(0, nodes),
    segA: net.segA.slice(0, segs),
    segB: net.segB.slice(0, segs),
    segType: net.segType.slice(0, segs),
    segNetwork: net.segNetwork.slice(0, segs),
    segLevelA: net.segLevelA.slice(0, segs),
    segLevelB: net.segLevelB.slice(0, segs),
    segFlags: net.segFlags.slice(0, segs),
    ...copyRoadTypeRows(net),
    lotPlaced: lots.placed,
    lotX: lots.x,
    lotZ: lots.z,
    lotFirstSeg: lots.firstSeg,
    buildingFlags: b.flags.slice(0, buildings),
    buildingType: b.type.slice(0, buildings),
    popFlags: p.flags.slice(0, pops),
    popHome: p.home.slice(0, pops),
    popWork: p.work.slice(0, pops),
    popSize: p.size.slice(0, pops),
    popChildren: p.children.slice(0, pops),
    popWealth: p.wealth.slice(0, pops),
    connections: state.connections.slice(),
    travelTable: travel ? travel.table.slice() : new Uint16Array(0),
    travelSources: travel ? travel.sources.slice() : new Int32Array(0),
  };
}

// --- Rules read from the balance -------------------------------------------------

const BUILDING_ZONE: readonly string[] = BUILDING_TYPES.map((t) => t.zone);

/** By building type: 1 for a commercial or mixed building, whose workers draw shoppers and freight. */
const SHOP = Uint8Array.from(BUILDING_ZONE, (z) => (z === "commercial" || z === "mixed" ? 1 : 0));

/** By building type: 1 for an industrial building, a factory or a materials plant, whose workers commute by the industry shares (M5.7-09). */
export const SHIFT_WORK = Uint8Array.from(BUILDING_ZONE, (z) => (z === "industrial" ? 1 : 0));

/** By building type: its density. */
const DENSITY = Uint8Array.from(BUILDING_TYPES, (t) => t.density);

/** By building type: an office's freight trips a day for each person working there, outside the daily balance; 0 for every other type. */
function officeFreightRates(): Float64Array {
  const r = TRAFFIC_BALANCE.trips.freightPerJob.values;
  return Float64Array.from(BUILDING_ZONE, (z) => (z === "office" ? r.office : 0));
}

/** `x` rounded to the nearest whole number, halves up; `x` is at least 0. */
function round(x: number): number {
  return Math.floor(x + 0.5);
}

// --- Where roads join ----------------------------------------------------------

/**
 * By node: the piece of road it is on, named by the lowest node id in it, or
 * NONE for a node with no live road segment. Road segments join their ends
 * either way, a one-way too.
 */
export function piecesOf(input: Pick<TripsInput, "nodeFlags" | "segA" | "segB" | "segNetwork" | "segFlags">): Int32Array {
  const { nodeFlags, segA, segB, segNetwork, segFlags } = input;
  const n = nodeFlags.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root] as number;
    while (parent[x] !== root) {
      const next = parent[x] as number;
      parent[x] = root;
      x = next;
    }
    return root;
  };
  const onRoad = new Uint8Array(n);
  for (let seg = 0; seg < segFlags.length; seg++) {
    if (((segFlags[seg] ?? 0) & SEG_ALIVE) === 0 || segNetwork[seg] !== NETWORK_ROAD) continue;
    const a = segA[seg] ?? 0;
    const b = segB[seg] ?? 0;
    onRoad[a] = 1;
    onRoad[b] = 1;
    const ra = find(a);
    const rb = find(b);
    // The lower id is the root, so a piece is named by its lowest node.
    if (ra < rb) parent[rb] = ra;
    else if (rb < ra) parent[ra] = rb;
  }
  const piece = new Int32Array(n).fill(NONE);
  for (let i = 0; i < n; i++) {
    if (onRoad[i] === 1 && ((nodeFlags[i] ?? 0) & NODE_ALIVE) !== 0) piece[i] = find(i);
  }
  return piece;
}

/** By zone, the pieces of road its buildings load onto: zone `z`'s are `first[z]` up to `first[z + 1]`, ascending. */
export interface ZonePieces {
  first: Int32Array;
  piece: Int32Array;
}

export function zonePiecesOf(zones: TrafficZones, nodePiece: Int32Array): ZonePieces {
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  const out: number[] = [];
  const seen: number[] = [];
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    const start = zones.first[z] ?? 0;
    const end = zones.first[z + 1] ?? 0;
    // Most of the map's zones have no joins: they load onto no piece.
    if (start === end) {
      first[z + 1] = out.length;
      continue;
    }
    seen.length = 0;
    for (let k = start; k < end; k++) {
      if ((zones.weight[k] ?? 0) <= 0) continue;
      const p = nodePiece[zones.node[k] ?? 0] ?? NONE;
      if (p !== NONE && !seen.includes(p)) seen.push(p);
    }
    seen.sort((a, b) => a - b);
    out.push(...seen);
    first[z + 1] = out.length;
  }
  return { first, piece: Int32Array.from(out) };
}

/** Whether a piece of road holds a loading join of zone `a` and one of zone `b`. */
function joined(zp: ZonePieces, a: number, b: number): boolean {
  let i = zp.first[a] ?? 0;
  const iEnd = zp.first[a + 1] ?? 0;
  let j = zp.first[b] ?? 0;
  const jEnd = zp.first[b + 1] ?? 0;
  while (i < iEnd && j < jEnd) {
    const p = zp.piece[i] ?? 0;
    const q = zp.piece[j] ?? 0;
    if (p === q) return true;
    if (p < q) i++;
    else j++;
  }
  return false;
}

/** Whether zone `a` loads onto the piece `piece`. */
export function onPiece(zp: ZonePieces, a: number, piece: number): boolean {
  for (let i = zp.first[a] ?? 0; i < (zp.first[a + 1] ?? 0); i++) if (zp.piece[i] === piece) return true;
  return false;
}

// --- Drive times ---------------------------------------------------------------

/** The 500 m travel zone the point (x, z) is in, an off-map point in the nearest edge one. */
export function travelZoneAt(x: number, z: number): number {
  const clamp = (v: number): number => {
    const i = Math.floor(v / CHUNK_SIZE);
    return i < 0 ? 0 : i >= CHUNKS_PER_SIDE ? CHUNKS_PER_SIDE - 1 : i;
  };
  return clamp(z) * CHUNKS_PER_SIDE + clamp(x);
}

// Imported numbers used in the hot loops, as local constants: a test
// runner's module transform reads an imported binding through a getter.
const NO_NODE = NONE;
const NO_ROUTE = NO_ROUTE_SECONDS;
const TRAVEL_ZONE_COUNT = TRAVEL_ZONES;
/** The longest drive a table entry holds, one below NO_ROUTE_SECONDS. */
const LONGEST_SECONDS = NO_ROUTE_SECONDS - 1;

/**
 * By traffic zone: the travel zone its drives are read from, the one its
 * busiest join's node is in, the lower id on a tie, so a zone whose square
 * shares a travel zone with no road still reads the drive from where its
 * buildings load. A zone that joins nowhere reads its square's middle.
 */
export function travelZonesOf(zones: TrafficZones, nodeX: Float64Array, nodeZ: Float64Array): Int32Array {
  const out = SQUARE_MIDDLES.slice();
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    if ((zones.first[z] ?? 0) === (zones.first[z + 1] ?? 0)) continue;
    let best = NO_NODE;
    let most = -1;
    for (let k = zones.first[z] ?? 0; k < (zones.first[z + 1] ?? 0); k++) {
      const w = zones.weight[k] ?? 0;
      const n = zones.node[k] ?? NO_NODE;
      if (w > most || (w === most && n < best)) {
        best = n;
        most = w;
      }
    }
    if (best !== NO_NODE) out[z] = travelZoneAt(nodeX[best] ?? 0, nodeZ[best] ?? 0);
  }
  return out;
}

/** By traffic zone: the travel zone its square's middle is in, which a zone that joins nowhere reads. */
const SQUARE_MIDDLES = Int32Array.from({ length: TRAFFIC_ZONES }, (_, z) =>
  travelZoneAt(((z % TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE, (Math.floor(z / TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE),
);

/** Free-flow seconds between travel zones `a` and `b` from the copied table, NO_ROUTE_SECONDS for none. */
export function driveSeconds(input: TripsInput, a: number, b: number): number {
  const { travelTable, travelSources } = input;
  if (travelSources.length === 0 || travelSources[a] === NO_NODE || travelSources[b] === NO_NODE) return NO_ROUTE;
  if (a === b) return ROUTING_BALANCE.travelTimes.sameZoneSeconds;
  return travelTable[a * TRAVEL_ZONE_COUNT + b] ?? NO_ROUTE;
}

/**
 * Whole seconds to drive from (x1, z1) to (x2, z2) in a straight line at
 * street speed, for a pair a road joins that the travel table has no route
 * for: its 500 m zones measure from source nodes that may be on another
 * piece of road than the zones' own buildings load onto.
 */
export function straightSeconds(x1: number, z1: number, x2: number, z2: number): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const seconds = round(Math.sqrt(dx * dx + dz * dz) * STREET_SECONDS_PER_METRE);
  return seconds < LONGEST_SECONDS ? seconds : LONGEST_SECONDS;
}

// --- Building the table ----------------------------------------------------------

/** A class's table as it is built, row by row in origin order. */
interface RowWriter {
  /** Adds a pair to origin `origin`'s row, which must be this row or a later one, destinations ascending. All-zero pairs are left out. */
  add(origin: number, dest: number, c0: number, c1: number, c2: number, c3: number): void;
  /** The finished table. */
  done(): ClassTrips;
}

/** A writer for a table of at most `most` pairs. */
function rowWriter(most: number): RowWriter {
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  const to = new Int32Array(most);
  const cars = new Uint32Array(most * PERIODS.length);
  let pairs = 0;
  let row = 0;
  const open = (origin: number): void => {
    while (row < origin) first[++row] = pairs;
  };
  return {
    add(origin, dest, c0, c1, c2, c3) {
      open(origin);
      if (c0 === 0 && c1 === 0 && c2 === 0 && c3 === 0) return;
      to[pairs] = dest;
      const at = pairs * PERIODS.length;
      cars[at] = c0;
      cars[at + 1] = c1;
      cars[at + 2] = c2;
      cars[at + 3] = c3;
      pairs++;
    },
    done() {
      open(TRAFFIC_ZONES);
      return { first, to: to.slice(0, pairs), cars: cars.slice(0, pairs * PERIODS.length) };
    },
  };
}

/**
 * Freight by the day, as it is found, then laid out as a class's table. A
 * pair's loads add up over every flow that puts some on it, in whole
 * thousandths, which sum exactly in any order; then the day is spread over
 * the periods by `share`, each period's part rounded down and the period
 * with the largest share, the earlier on a tie, taking what that leaves.
 * So a pair's periods add up to its day exactly and nothing rounds away.
 */
class FreightLoads {
  private origin: number[] = [];
  private dest: number[] = [];
  private loads: number[] = [];
  private materials: number[] = [];

  /** Adds `loads` a day from `origin` to `dest`, both whole thousandths, `materials` of them raw materials. */
  add(origin: number, dest: number, loads: number, materials: number): void {
    if (!(loads > 0)) return;
    this.origin.push(origin);
    this.dest.push(dest);
    this.loads.push(loads);
    this.materials.push(materials);
  }

  /** The table, with rows for `origins` origins, and by pair its raw materials a day. */
  table(origins: number, share: readonly number[]): { trips: ClassTrips; materials: Uint32Array } {
    const { origin, dest, loads, materials } = this;
    const n = origin.length;
    // Every destination is below `origins`, so the key orders by origin, then destination.
    const key = Float64Array.from({ length: n }, (_, i) => (origin[i] ?? 0) * origins + (dest[i] ?? 0));
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => (key[a] ?? 0) - (key[b] ?? 0) || a - b);
    let largest = 0;
    for (let p = 1; p < share.length; p++) if ((share[p] ?? 0) > (share[largest] ?? 0)) largest = p;
    const first = new Int32Array(origins + 1);
    const to: number[] = [];
    const cars: number[] = [];
    const carried: number[] = [];
    let row = 0;
    for (let i = 0; i < n; ) {
      const k = key[order[i] ?? 0] ?? 0;
      const o = origin[order[i] ?? 0] ?? 0;
      const d = dest[order[i] ?? 0] ?? 0;
      let day = 0;
      let raw = 0;
      for (; i < n && key[order[i] ?? 0] === k; i++) {
        day += loads[order[i] ?? 0] ?? 0;
        raw += materials[order[i] ?? 0] ?? 0;
      }
      while (row < o) first[++row] = to.length;
      to.push(d);
      carried.push(raw);
      let given = 0;
      const at = cars.length;
      for (let p = 0; p < share.length; p++) {
        const c = p === largest ? 0 : Math.floor(day * (share[p] ?? 0));
        cars.push(c);
        given += c;
      }
      cars[at + largest] = day - given;
    }
    while (row < origins) first[++row] = to.length;
    return { trips: { first, to: Int32Array.from(to), cars: Uint32Array.from(cars) }, materials: Uint32Array.from(carried) };
  }
}

// A shop zone's place in an origin's nearest, packed in one number so the
// smaller is the nearer: its drive in seconds, then its straight distance in
// zone sides squared, then its id. Each part fits its bits on the 48 by 48
// grid, and the whole stays below 2^53, so the number is exact.
const ID_BITS = 4096;
const DISTANCE_BITS = 8192;
if (TRAFFIC_ZONES > ID_BITS || 2 * (TRAFFIC_ZONES_PER_SIDE - 1) * (TRAFFIC_ZONES_PER_SIDE - 1) >= DISTANCE_BITS) {
  throw new RangeError("trips: the traffic zone grid is too large to rank destinations in one number");
}
const SECONDS_BITS = ID_BITS * DISTANCE_BITS;

/** One kind's nearest shop zones for an origin: up to `keep` ranks, nearest first. */
export interface Nearest {
  readonly longest: number;
  readonly rank: Float64Array;
  count: number;
}

export function nearest(longest: number, keep: number): Nearest {
  return { longest, rank: new Float64Array(keep), count: 0 };
}

/** Puts `rank` in `n` if it is among the nearest, the farthest falling off the end. */
function offer(n: Nearest, rank: number): void {
  const { rank: ranks } = n;
  let at = n.count < ranks.length ? n.count++ : ranks.length - 1;
  while (at > 0 && rank < (ranks[at - 1] ?? 0)) {
    ranks[at] = ranks[at - 1] ?? 0;
    at--;
  }
  ranks[at] = rank;
}

/** Whether `rank` would go into `n`. */
function wouldTake(n: Nearest, seconds: number, rank: number): boolean {
  return seconds <= n.longest && (n.count < n.rank.length || rank < (n.rank[n.rank.length - 1] ?? 0));
}

/** The shop zones, ascending, each with its travel zone and its place on the grid. */
export interface ShopZones {
  zone: Int32Array;
  travel: Int32Array;
  column: Int32Array;
  rowOf: Int32Array;
}

export function shopZonesOf(zones: readonly number[], travelOf: Int32Array): ShopZones {
  return {
    zone: Int32Array.from(zones),
    travel: Int32Array.from(zones, (z) => travelOf[z] ?? 0),
    column: Int32Array.from(zones, (z) => z % TRAFFIC_ZONES_PER_SIDE),
    rowOf: Int32Array.from(zones, (z) => Math.floor(z / TRAFFIC_ZONES_PER_SIDE)),
  };
}

/**
 * Fills `shop` and `cargo`, either of which may be null, with origin `o`'s
 * nearest shop zones within each one's longest drive that a road joins to
 * it, in one pass over the shop zones.
 */
export function findShops(input: TripsInput, zones: TrafficZones, zp: ZonePieces, travelOf: Int32Array, o: number, shops: ShopZones, shop: Nearest | null, cargo: Nearest | null): void {
  if (shop) shop.count = 0;
  if (cargo) cargo.count = 0;
  const { travelTable, travelSources } = input;
  const from = travelOf[o] ?? 0;
  const tableHasFrom = travelSources.length > 0 && travelSources[from] !== NO_NODE;
  const longest = Math.max(shop?.longest ?? -1, cargo?.longest ?? -1);
  const same = ROUTING_BALANCE.travelTimes.sameZoneSeconds;
  const row = from * TRAVEL_ZONE_COUNT;
  const col = o % TRAFFIC_ZONES_PER_SIDE;
  const line = Math.floor(o / TRAFFIC_ZONES_PER_SIDE);
  const x = zones.centreX[o] ?? 0;
  const z = zones.centreZ[o] ?? 0;
  const { zone, travel, column, rowOf } = shops;
  for (let i = 0; i < zone.length; i++) {
    const to = travel[i] ?? 0;
    const d = zone[i] ?? 0;
    let seconds = !tableHasFrom || travelSources[to] === NO_NODE ? NO_ROUTE : to === from ? same : (travelTable[row + to] ?? NO_ROUTE);
    // Known to be joined: checked already, for a pair the table has no route for.
    let known = false;
    if (seconds === NO_ROUTE) {
      if (!joined(zp, o, d)) continue;
      known = true;
      seconds = straightSeconds(x, z, zones.centreX[d] ?? 0, zones.centreZ[d] ?? 0);
    }
    if (seconds > longest) continue;
    const di = (column[i] ?? 0) - col;
    const dj = (rowOf[i] ?? 0) - line;
    const rank = seconds * SECONDS_BITS + (di * di + dj * dj) * ID_BITS + d;
    const toShop = shop !== null && wouldTake(shop, seconds, rank);
    const toCargo = cargo !== null && wouldTake(cargo, seconds, rank);
    if ((!toShop && !toCargo) || (!known && !joined(zp, o, d))) continue;
    if (toShop) offer(shop, rank);
    if (toCargo) offer(cargo, rank);
  }
}

/** `n`'s shop zones in ascending id, each with its weight: its shop workers times `jobWeight` of the drive. */
export function weighed(n: Nearest, shopWorkers: Float64Array): { dest: number[]; weight: number[] } {
  const ranks = [...n.rank.subarray(0, n.count)];
  const dest = ranks.map((r) => r % ID_BITS).sort((a, b) => a - b);
  const seconds = new Map(ranks.map((r) => [r % ID_BITS, Math.floor(r / SECONDS_BITS)]));
  return { dest, weight: dest.map((d) => (shopWorkers[d] ?? 0) * jobWeight(seconds.get(d) ?? 0)) };
}

/**
 * Adds origin `o`'s shopping trips a day, `bandTrips` by wealth band, split
 * by `weight` over `dest`, to `out`: each band's trips to a destination
 * split between the modes by its shares there (M6-07), the drivers as cars
 * and the walkers as people, spread over the periods by `share`.
 */
/** The bus's perceived seconds from one origin to each zone (M6-09), or the bike's ride (M6-11): its search run from there, or a row kept from it. */
interface BusCosts {
  secondsTo(d: number): number;
}

/** Modes a band's shares hold, `MODES.length * band + mode` (`splitPairModes`). */
const MODE_COUNT = MODES.length;

function addSplit(
  out: { dest: number; cars: number[]; walkers: number[]; riders: number[]; cyclists: number[] }[],
  splitter: ModeSplitter,
  o: number,
  dest: readonly number[],
  weight: readonly number[],
  bandTrips: readonly number[],
  /** Scratch for `splitPairModes`. */
  shares: Uint16Array,
  share: readonly number[],
  /** The bus's costs from `o` (M6-09), or null where no line runs. */
  bus: BusCosts | null,
  /** The bike's rides from `o` (M6-11), or null for none. */
  bike: BusCosts | null,
): void {
  const perCar = TRAFFIC_BALANCE.trips.peoplePerCar.values.shopping;
  let total = 0;
  for (const w of weight) total += w;
  for (let i = 0; i < dest.length; i++) {
    const d = dest[i] ?? 0;
    let drive = 0;
    let walk = 0;
    let ride = 0;
    let cycle = 0;
    splitPairModes(splitter, o, d, bus ? bus.secondsTo(d) : Infinity, bike ? bike.secondsTo(d) : Infinity, shares);
    for (let band = 0; band < WEALTH_BANDS; band++) {
      const trips = bandTrips[band] ?? 0;
      if (trips <= 0) continue;
      const day = (trips * (weight[i] ?? 0)) / total;
      const at = MODE_COUNT * band;
      drive += day * (shares[at + MODE_DRIVING] ?? 0);
      walk += day * (shares[at + MODE_WALKING] ?? 0);
      ride += day * (shares[at + MODE_BUS] ?? 0);
      cycle += day * (shares[at + MODE_CYCLING] ?? 0);
    }
    const cars = drive / SHARE_UNITS / perCar;
    const walkers = walk / SHARE_UNITS;
    const riders = ride / SHARE_UNITS;
    const cyclists = cycle / SHARE_UNITS;
    out.push({
      dest: d,
      cars: share.map((s) => round(cars * s * CAR_UNITS)),
      walkers: share.map((s) => round(walkers * s * CAR_UNITS)),
      riders: share.map((s) => round(riders * s * CAR_UNITS)),
      cyclists: share.map((s) => round(cyclists * s * CAR_UNITS)),
    });
  }
}

/** Origin-to-destination pairs with two counts each, by origin, destinations ascending. */
interface PairCounts {
  first: Int32Array;
  to: Int32Array;
  count: Float64Array;
  /** The part of the pair's count on shifts, apart from `count`: workers in an industrial building. */
  shift: Float64Array;
}

/** `pairs` turned round: rows by destination, each listing its origins ascending. */
function transpose(pairs: PairCounts): PairCounts {
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (let k = 0; k < pairs.to.length; k++) {
    const d = pairs.to[k] ?? 0;
    first[d + 1] = (first[d + 1] ?? 0) + 1;
  }
  for (let z = 0; z < TRAFFIC_ZONES; z++) first[z + 1] = (first[z] ?? 0) + (first[z + 1] ?? 0);
  const fill = first.slice(0, TRAFFIC_ZONES);
  const to = new Int32Array(pairs.to.length);
  const count = new Float64Array(pairs.to.length);
  const shift = new Float64Array(pairs.to.length);
  for (let o = 0; o < TRAFFIC_ZONES; o++) {
    for (let k = pairs.first[o] ?? 0; k < (pairs.first[o + 1] ?? 0); k++) {
      const d = pairs.to[k] ?? 0;
      const at = fill[d] ?? 0;
      to[at] = o;
      count[at] = pairs.count[k] ?? 0;
      shift[at] = pairs.shift[k] ?? 0;
      fill[d] = at + 1;
    }
  }
  return { first, to, count, shift };
}

/** By pop, its workers if it has a job, and by building, the people working there: what the trips and the daily balance (trade.ts) count as jobs. */
export function peopleWorking(input: Pick<TripsInput, "popFlags" | "popWork" | "popSize" | "popChildren" | "buildingFlags">): { popWorkers: Float64Array; working: Float64Array } {
  const { popFlags, popWork, popSize, popChildren, buildingFlags } = input;
  const popWorkers = new Float64Array(popFlags.length);
  const working = new Float64Array(buildingFlags.length);
  for (let p = 0; p < popFlags.length; p++) {
    if (((popFlags[p] ?? 0) & POP_ALIVE) === 0) continue;
    const work = popWork[p] ?? NO_WORK;
    if (work === NO_WORK) continue;
    const workers = workersFor(popSize[p] ?? 0, popChildren[p] ?? 0);
    popWorkers[p] = workers;
    working[work] = (working[work] ?? 0) + workers;
  }
  return { popWorkers, working };
}

/**
 * The split between modes for the city `input` was copied from (M6-07):
 * parking at a destination reads the people living in its zone and those
 * working there, `working` by building (`peopleWorking`).
 */
export function modeSplitterFor(input: TripsInput, zones: TrafficZones, working: Float64Array = peopleWorking(input).working, travelOf: Int32Array = travelZonesOf(zones, input.nodeX, input.nodeZ)): ModeSplitter {
  const { popFlags, popHome, popSize, buildingFlags } = input;
  const zoneOf = zones.buildingZone;
  const people = new Float64Array(TRAFFIC_ZONES);
  for (let p = 0; p < popFlags.length; p++) {
    if (((popFlags[p] ?? 0) & POP_ALIVE) === 0) continue;
    const home = popHome[p] ?? NO_HOME;
    const zone = home === NO_HOME ? NO_ZONE : (zoneOf[home] ?? NO_ZONE);
    if (zone !== NO_ZONE) people[zone] = (people[zone] ?? 0) + (popSize[p] ?? 0);
  }
  for (let id = 0; id < buildingFlags.length; id++) {
    const w = working[id] ?? 0;
    const zone = zoneOf[id] ?? NO_ZONE;
    if (w > 0 && zone !== NO_ZONE) people[zone] = (people[zone] ?? 0) + w;
  }
  return modeSplitterOf(zones, travelOf, input, people);
}

/**
 * The commutes' table from the trips out, `out`, and the trips home,
 * `back`, both in workers: `perWorker` trips a day each way, spread over the
 * periods by the commute shares or a factory's shifts (M5.7-09), in
 * thousandths.
 */
function commuteTable(out: PairCounts, back: PairCounts, perWorker: number): ClassTrips {
  const B = TRAFFIC_BALANCE;
  const commutes = rowWriter(out.to.length + back.to.length);
  const outShare = PERIODS.map((p) => B.periods.share.commuteOut[p] * perWorker * CAR_UNITS);
  const homeShare = PERIODS.map((p) => B.periods.share.commuteHome[p] * perWorker * CAR_UNITS);
  const shiftOutShare = PERIODS.map((p) => B.periods.share.industryCommuteOut[p] * perWorker * CAR_UNITS);
  const shiftHomeShare = PERIODS.map((p) => B.periods.share.industryCommuteHome[p] * perWorker * CAR_UNITS);
  const c = [0, 0, 0, 0];
  for (let o = 0; o < TRAFFIC_ZONES; o++) {
    // Merge the trips out of `o` with the trips home to `o`, by destination.
    let i = out.first[o] ?? 0;
    const iEnd = out.first[o + 1] ?? 0;
    let j = back.first[o] ?? 0;
    const jEnd = back.first[o + 1] ?? 0;
    while (i < iEnd || j < jEnd) {
      const di = i < iEnd ? (out.to[i] ?? 0) : Infinity;
      const dj = j < jEnd ? (back.to[j] ?? 0) : Infinity;
      const d = di < dj ? di : dj;
      const going = di === d ? (out.count[i] ?? 0) : 0;
      const goingShift = di === d ? (out.shift[i++] ?? 0) : 0;
      const coming = dj === d ? (back.count[j] ?? 0) : 0;
      const comingShift = dj === d ? (back.shift[j++] ?? 0) : 0;
      for (let p = 0; p < PERIODS.length; p++) {
        c[p] = round(going * (outShare[p] ?? 0) + goingShift * (shiftOutShare[p] ?? 0)) + round(coming * (homeShare[p] ?? 0) + comingShift * (shiftHomeShare[p] ?? 0));
      }
      commutes.add(o, d, c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 0);
    }
  }
  return commutes.done();
}

/** The traffic zones of the city `input` was copied from: what `tripsOf` builds, for assignment (#477) to build once and pass in. */
export function tripZonesOf(input: TripsInput): TrafficZones {
  return buildTrafficZonesFrom(input, { placed: input.lotPlaced, x: input.lotX, z: input.lotZ, firstSeg: input.lotFirstSeg });
}

/**
 * The trip table for the city `input` was copied from. `zones` are
 * `tripZonesOf(input)`, built here unless the caller has them. A pure function of
 * `input`, which it does not change: the same input gives the same bytes on
 * every host and every run.
 */
export function tripsOf(input: TripsInput, zones: TrafficZones = tripZonesOf(input), trade?: TradeBalance, bus: BusSearch | null = null, bike: CyclingSearch | null = null): TripTable {
  const B = TRAFFIC_BALANCE;
  const nodePiece = piecesOf(input);
  const zp = zonePiecesOf(zones, nodePiece);
  const zoneOf = zones.buildingZone;
  const { popFlags, popHome, popWork, popSize, popWealth, buildingFlags, buildingType } = input;
  const dropped = new Float64Array(TRIP_CLASSES.length);

  const { popWorkers, working } = peopleWorking(input);

  // --- Commutes: workers by home zone and work zone, the pops in id order.
  const commuteHome = new Int32Array(popFlags.length).fill(NO_ZONE);
  const commuteWork = new Int32Array(popFlags.length);
  const commuteWorkers = new Float64Array(popFlags.length);
  const commuteShift = new Uint8Array(popFlags.length);
  const perOrigin = new Int32Array(TRAFFIC_ZONES + 1);
  let droppedWorkers = 0;
  for (let p = 0; p < popFlags.length; p++) {
    if (((popFlags[p] ?? 0) & POP_ALIVE) === 0) continue;
    const home = popHome[p] ?? NO_HOME;
    const work = popWork[p] ?? NO_WORK;
    const workers = popWorkers[p] ?? 0;
    if (home === NO_HOME || work === NO_WORK || workers === 0) continue;
    const a = zoneOf[home] ?? NO_ZONE;
    const b = zoneOf[work] ?? NO_ZONE;
    if (a === NO_ZONE || b === NO_ZONE || !joined(zp, a, b)) {
      droppedWorkers += workers;
      continue;
    }
    commuteHome[p] = a;
    commuteWork[p] = b;
    commuteWorkers[p] = workers;
    commuteShift[p] = SHIFT_WORK[buildingType[work] ?? 0] ?? 0;
    perOrigin[a + 1] = (perOrigin[a + 1] ?? 0) + 1;
  }
  for (let z = 0; z < TRAFFIC_ZONES; z++) perOrigin[z + 1] = (perOrigin[z] ?? 0) + (perOrigin[z + 1] ?? 0);
  const byOrigin = new Int32Array(perOrigin[TRAFFIC_ZONES] ?? 0);
  {
    const fill = perOrigin.slice(0, TRAFFIC_ZONES);
    for (let p = 0; p < popFlags.length; p++) {
      const a = commuteHome[p] ?? NO_ZONE;
      if (a === NO_ZONE) continue;
      byOrigin[fill[a] ?? 0] = p;
      fill[a] = (fill[a] ?? 0) + 1;
    }
  }
  // --- The split between modes (M6-07, modes.ts).
  const travelOf = travelZonesOf(zones, input.nodeX, input.nodeZ);
  const splitter = modeSplitterFor(input, zones, working, travelOf);
  // By band and mode (`splitPairModes`).
  const bandShares = new Uint16Array(MODE_COUNT * WEALTH_BANDS);

  // Each zone's office freight and shop workers, for shopping and freight below; the shop zones' bus costs are kept from the commutes' searches.
  const freightRate = officeFreightRates();
  const officeFreight = new Float64Array(TRAFFIC_ZONES);
  const shopWorkers = new Float64Array(TRAFFIC_ZONES);
  for (let id = 0; id < buildingFlags.length; id++) {
    if (((buildingFlags[id] ?? 0) & (BUILDING_ALIVE | BUILDING_LANDMARK)) !== BUILDING_ALIVE) continue;
    const people = working[id] ?? 0;
    if (people === 0) continue;
    const type = buildingType[id] ?? 0;
    const zone = zoneOf[id] ?? NO_ZONE;
    const freight = people * (freightRate[type] ?? 0);
    if (zone === NO_ZONE) {
      dropped[2] = (dropped[2] ?? 0) + freight;
      continue;
    }
    officeFreight[zone] = (officeFreight[zone] ?? 0) + freight;
    if (SHOP[type] === 1) shopWorkers[zone] = (shopWorkers[zone] ?? 0) + people;
  }
  // By origin the commutes searched from: the zones the bus reaches and its seconds to each, `BusSearch.costsReached`, so shopping need not search from it again (M6-09).
  const busKept: (Float64Array | undefined)[] = [];
  // And the bike's rides to the shop zones (M6-11, `CyclingSearch.costsReached`).
  const bikeKept: (Float64Array | undefined)[] = [];
  const shopMask = new Uint8Array(bike ? TRAFFIC_ZONES : 0);
  for (let z = 0; z < shopMask.length; z++) if ((shopWorkers[z] ?? 0) > 0) shopMask[z] = 1;

  // By work zone and wealth band, `zone * WEALTH_BANDS + band`: the workers on day hours and the workers on shifts, kept apart so each sum is taken in pop order alone.
  const sum = new Float64Array(TRAFFIC_ZONES * WEALTH_BANDS);
  const sumShift = new Float64Array(TRAFFIC_ZONES * WEALTH_BANDS);
  const seen = new Uint8Array(TRAFFIC_ZONES);
  const touched: number[] = [];
  const pairFirst = new Int32Array(TRAFFIC_ZONES + 1);
  const pairTo: number[] = [];
  const pairCount: number[] = [];
  const pairShift: number[] = [];
  const walkCount: number[] = [];
  const walkShift: number[] = [];
  const busCount: number[] = [];
  const busShift: number[] = [];
  const bikeCount: number[] = [];
  const bikeShift: number[] = [];
  for (let a = 0; a < TRAFFIC_ZONES; a++) {
    if ((perOrigin[a] ?? 0) === (perOrigin[a + 1] ?? 0)) {
      pairFirst[a + 1] = pairTo.length;
      continue;
    }
    touched.length = 0;
    for (let k = perOrigin[a] ?? 0; k < (perOrigin[a + 1] ?? 0); k++) {
      const p = byOrigin[k] ?? 0;
      const b = commuteWork[p] ?? 0;
      if (seen[b] === 0) {
        seen[b] = 1;
        touched.push(b);
      }
      const at = b * WEALTH_BANDS + (popWealth[p] ?? 0);
      if (commuteShift[p] === 1) sumShift[at] = (sumShift[at] ?? 0) + (commuteWorkers[p] ?? 0);
      else sum[at] = (sum[at] ?? 0) + (commuteWorkers[p] ?? 0);
    }
    touched.sort((x, y) => x - y);
    // The bus from the home zone: a zone it reaches reaches it back, so the way home is there too (transit/bus-trips.ts).
    bus?.from(a);
    if (bus) busKept[a] = bus.costsReached();
    // The bike from the home zone (M6-11): the ride there prices the commute both ways.
    if (bike) {
      bike.from(a);
      bikeKept[a] = bike.costsReached(shopMask);
    }
    for (const b of touched) {
      // Each band's workers split by the band's shares: the drivers go by car, the walkers on foot, the riders by bus.
      let drive = 0;
      let driveShift = 0;
      let walk = 0;
      let walkShifts = 0;
      let ride = 0;
      let rideShifts = 0;
      let cycle = 0;
      let cycleShifts = 0;
      splitPairModes(splitter, a, b, bus ? bus.secondsTo(b) : Infinity, bike ? bike.secondsTo(b) : Infinity, bandShares);
      for (let band = 0; band < WEALTH_BANDS; band++) {
        const at = b * WEALTH_BANDS + band;
        const day = sum[at] ?? 0;
        const shift = sumShift[at] ?? 0;
        if (day === 0 && shift === 0) continue;
        const byCar = bandShares[MODE_COUNT * band + MODE_DRIVING] ?? 0;
        const onFoot = bandShares[MODE_COUNT * band + MODE_WALKING] ?? 0;
        const byBus = bandShares[MODE_COUNT * band + MODE_BUS] ?? 0;
        const byBike = bandShares[MODE_COUNT * band + MODE_CYCLING] ?? 0;
        cycle += day * byBike;
        cycleShifts += shift * byBike;
        drive += day * byCar;
        driveShift += shift * byCar;
        walk += day * onFoot;
        walkShifts += shift * onFoot;
        ride += day * byBus;
        rideShifts += shift * byBus;
        sum[at] = 0;
        sumShift[at] = 0;
      }
      pairTo.push(b);
      pairCount.push(drive / SHARE_UNITS);
      pairShift.push(driveShift / SHARE_UNITS);
      walkCount.push(walk / SHARE_UNITS);
      walkShift.push(walkShifts / SHARE_UNITS);
      busCount.push(ride / SHARE_UNITS);
      busShift.push(rideShifts / SHARE_UNITS);
      bikeCount.push(cycle / SHARE_UNITS);
      bikeShift.push(cycleShifts / SHARE_UNITS);
      seen[b] = 0;
    }
    pairFirst[a + 1] = pairTo.length;
  }
  const to = Int32Array.from(pairTo);
  const out: PairCounts = { first: pairFirst, to, count: Float64Array.from(pairCount), shift: Float64Array.from(pairShift) };
  const walkOut: PairCounts = { first: pairFirst, to, count: Float64Array.from(walkCount), shift: Float64Array.from(walkShift) };
  const perWorker = B.trips.commutesPerWorker.value / B.trips.peoplePerCar.values.commute;
  const commutes = commuteTable(out, transpose(out), perWorker);
  const walkingCommutes = commuteTable(walkOut, transpose(walkOut), B.trips.commutesPerWorker.value);
  const busOut: PairCounts = { first: pairFirst, to, count: Float64Array.from(busCount), shift: Float64Array.from(busShift) };
  const busCommutes = commuteTable(busOut, transpose(busOut), B.trips.commutesPerWorker.value);
  const bikeOut: PairCounts = { first: pairFirst, to, count: Float64Array.from(bikeCount), shift: Float64Array.from(bikeShift) };
  const bikeCommutes = commuteTable(bikeOut, transpose(bikeOut), B.trips.commutesPerWorker.value);
  dropped[0] = round(droppedWorkers * 2 * perWorker * CAR_UNITS);

  // --- Shopping and freight made by each zone, and where they can go.
  const shoppingRate = [B.trips.shoppingPerHousehold.values.low, B.trips.shoppingPerHousehold.values.medium, B.trips.shoppingPerHousehold.values.high];
  const perHousehold = B.trips.peoplePerHousehold.value;
  // By zone and wealth band, `zone * WEALTH_BANDS + band`, so each band splits by its own costs (M6-07).
  const shopTrips = new Float64Array(TRAFFIC_ZONES * WEALTH_BANDS);
  let droppedShopTrips = 0;
  for (let p = 0; p < popFlags.length; p++) {
    if (((popFlags[p] ?? 0) & POP_ALIVE) === 0) continue;
    const home = popHome[p] ?? NO_HOME;
    if (home === NO_HOME) continue;
    const zone = zoneOf[home] ?? NO_ZONE;
    const size = popSize[p] ?? 0;
    // A pop in a density 1 home is a household; a larger block of people in flats or a tower is several.
    const households = (DENSITY[buildingType[home] ?? 0] ?? 1) <= 1 || size <= perHousehold ? 1 : size / perHousehold;
    const band = popWealth[p] ?? 0;
    const trips = households * (shoppingRate[band] ?? 0);
    if (zone === NO_ZONE) droppedShopTrips += trips;
    else shopTrips[zone * WEALTH_BANDS + band] = (shopTrips[zone * WEALTH_BANDS + band] ?? 0) + trips;
  }
  dropped[1] = droppedShopTrips / B.trips.peoplePerCar.values.shopping;
  const shopZoneList: number[] = [];
  for (let z = 0; z < TRAFFIC_ZONES; z++) if ((shopWorkers[z] ?? 0) > 0) shopZoneList.push(z);
  const shopZones = shopZonesOf(shopZoneList, travelOf);

  const keep = B.sparse.destinationsPerOrigin.value;
  const longest = B.sparse.longestDriveSeconds.values;
  const shoppingShare = PERIODS.map((p) => B.periods.share.shopping[p]);
  const shopping = rowWriter(TRAFFIC_ZONES * keep);
  const walkingShopping = rowWriter(TRAFFIC_ZONES * keep);
  const busShopping = rowWriter(TRAFFIC_ZONES * keep);
  const bikeShopping = rowWriter(TRAFFIC_ZONES * keep);
  const row: { dest: number; cars: number[]; walkers: number[]; riders: number[]; cyclists: number[] }[] = [];
  const bandTrips = [0, 0, 0];
  // Freight goes by the day, in whole thousandths, and is spread over the periods once each pair has all of it.
  const freightLoads = new FreightLoads();

  const shopNear = nearest(longest.shopping, keep);
  const cargoNear = nearest(longest.freight, keep);
  const unserved = new Float64Array(TRIP_CLASSES.length);
  // A kept origin's bus costs laid out by zone while its shopping splits, Infinity elsewhere.
  const keptSeconds = new Float64Array(bus ? TRAFFIC_ZONES : 0).fill(Infinity);
  const keptCosts: BusCosts = { secondsTo: (d) => keptSeconds[d] ?? Infinity };
  const keptRides = new Float64Array(bike ? TRAFFIC_ZONES : 0).fill(Infinity);
  const keptBike: BusCosts = { secondsTo: (d) => keptRides[d] ?? Infinity };
  for (let o = 0; o < TRAFFIC_ZONES; o++) {
    let trips = 0;
    for (let band = 0; band < WEALTH_BANDS; band++) {
      bandTrips[band] = shopTrips[o * WEALTH_BANDS + band] ?? 0;
      trips += bandTrips[band] ?? 0;
    }
    const vehicles = officeFreight[o] ?? 0;
    if (trips <= 0 && vehicles <= 0) continue;
    // A zone no road joins has no route anywhere; one with a road and no shop in reach has nowhere to go.
    const roaded = (zp.first[o + 1] ?? 0) > (zp.first[o] ?? 0);
    findShops(input, zones, zp, travelOf, o, shopZones, trips > 0 ? shopNear : null, vehicles > 0 ? cargoNear : null);
    if (trips > 0) {
      const cars = trips / B.trips.peoplePerCar.values.shopping;
      const { dest, weight } = weighed(shopNear, shopWorkers);
      // The commutes' search from this zone where it ran, the search again where it did not.
      const kept = busKept[o];
      if (bus && !kept) bus.from(o);
      if (kept) for (let i = 0; i < kept.length; i += 2) keptSeconds[kept[i] ?? 0] = kept[i + 1] ?? Infinity;
      const keptRide = bikeKept[o];
      if (bike && !keptRide) bike.from(o);
      if (keptRide) for (let i = 0; i < keptRide.length; i += 2) keptRides[keptRide[i] ?? 0] = keptRide[i + 1] ?? Infinity;
      if (weight.some((w) => w > 0)) addSplit(row, splitter, o, dest, weight, bandTrips, bandShares, shoppingShare, kept ? keptCosts : bus, keptRide ? keptBike : bike);
      else if (roaded) unserved[1] = (unserved[1] ?? 0) + cars;
      else dropped[1] = (dropped[1] ?? 0) + cars;
      if (kept) for (let i = 0; i < kept.length; i += 2) keptSeconds[kept[i] ?? 0] = Infinity;
      if (keptRide) for (let i = 0; i < keptRide.length; i += 2) keptRides[keptRide[i] ?? 0] = Infinity;
      for (const { dest: d, cars: c, walkers: w, riders: r, cyclists: y } of row) {
        shopping.add(o, d, c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 0);
        walkingShopping.add(o, d, w[0] ?? 0, w[1] ?? 0, w[2] ?? 0, w[3] ?? 0);
        busShopping.add(o, d, r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 0);
        bikeShopping.add(o, d, y[0] ?? 0, y[1] ?? 0, y[2] ?? 0, y[3] ?? 0);
      }
      row.length = 0;
    }
    if (vehicles > 0) {
      // An office's freight, outside the balance, all goes to its shops.
      const { dest, weight } = weighed(cargoNear, shopWorkers);
      let total = 0;
      for (const w of weight) total += w;
      if (total > 0) for (let i = 0; i < dest.length; i++) freightLoads.add(o, dest[i] ?? 0, round((vehicles * (weight[i] ?? 0) * CAR_UNITS) / total), 0);
      else if (roaded) unserved[2] = (unserved[2] ?? 0) + vehicles;
      else dropped[2] = (dropped[2] ?? 0) + vehicles;
    }
  }

  // --- Freight from the daily balance (trade.ts, M5.7-07): every load a truck, so a load is a trip.
  const { connections } = input;
  const connectionPiece = Int32Array.from(connections, (n) => nodePiece[n] ?? NONE);
  const connectionTravel = Int32Array.from(connections, (n) => travelZoneAt(input.nodeX[n] ?? 0, input.nodeZ[n] ?? 0));
  const balance = trade ?? tradeOf(input, zones);
  const outWeight = new Float64Array(connections.length);
  /** Fills `outWeight` with the weight of the drive from zone `z` to each connection its road reaches, 0 for the rest; their sum. */
  const weighConnections = (z: number): number => {
    let total = 0;
    const from = travelOf[z] ?? 0;
    for (let k = 0; k < connections.length; k++) {
      outWeight[k] = 0;
      if (!onPiece(zp, z, connectionPiece[k] ?? NONE)) continue;
      // Joined by road: the table's drive, or where it has none, the straight one.
      const table = driveSeconds(input, from, connectionTravel[k] ?? 0);
      const node = connections[k] ?? 0;
      const seconds = table !== NO_ROUTE ? table : straightSeconds(zones.centreX[z] ?? 0, zones.centreZ[z] ?? 0, input.nodeX[node] ?? 0, input.nodeZ[node] ?? 0);
      outWeight[k] = jobWeight(seconds);
      total += outWeight[k] ?? 0;
    }
    return total;
  };
  const shares = new Float64Array(connections.length);
  /** Splits `loads` over the connections by `outWeight`, whose sum is `total`: each share rounded down and the largest, the lower connection on a tie, taking what that leaves, so they add up to `loads`. */
  const splitOutside = (loads: number, total: number): void => {
    let given = 0;
    let largest = -1;
    for (let k = 0; k < connections.length; k++) {
      const share = (outWeight[k] ?? 0) > 0 ? Math.floor((loads * (outWeight[k] ?? 0)) / total) : 0;
      shares[k] = share;
      given += share;
      if ((outWeight[k] ?? 0) > 0 && (largest < 0 || share > (shares[largest] ?? 0))) largest = k;
    }
    if (largest >= 0) shares[largest] = (shares[largest] ?? 0) + (loads - given);
  };
  for (let g = 0; g < TRADE_GOODS.length; g++) {
    const isMaterials = TRADE_GOODS[g] === "materials";
    const links = balance.links[g];
    if (links) {
      for (let k = 0; k < links.loads.length; k++) {
        const loads = links.loads[k] ?? 0;
        freightLoads.add(links.from[k] ?? 0, links.to[k] ?? 0, loads, isMaterials ? loads : 0);
      }
    }
    const good = TRADE_GOODS[g] ?? "goods";
    for (let z = 0; z < TRAFFIC_ZONES; z++) {
      const imported = balance.zones[tradeIndex(z, good, "imported")] ?? 0;
      const exported = balance.zones[tradeIndex(z, good, "exported")] ?? 0;
      if (imported <= 0 && exported <= 0) continue;
      // The balance trades only where a road reaches a connection, so the weights are never all 0; were they, the loads are counted dropped.
      const total = weighConnections(z);
      if (!(total > 0)) {
        dropped[2] = (dropped[2] ?? 0) + (imported + exported) / CAR_UNITS;
        continue;
      }
      if (imported > 0) {
        splitOutside(imported, total);
        for (let k = 0; k < connections.length; k++) if ((shares[k] ?? 0) > 0) freightLoads.add(OUTSIDE_DESTINATION + k, z, shares[k] ?? 0, isMaterials ? (shares[k] ?? 0) : 0);
      }
      if (exported > 0) {
        splitOutside(exported, total);
        for (let k = 0; k < connections.length; k++) if ((shares[k] ?? 0) > 0) freightLoads.add(z, OUTSIDE_DESTINATION + k, shares[k] ?? 0, isMaterials ? (shares[k] ?? 0) : 0);
      }
    }
  }
  const { trips: freight, materials: freightMaterials } = freightLoads.table(TRAFFIC_ZONES + connections.length, PERIODS.map((p) => B.periods.share.freight[p]));

  dropped[1] = round((dropped[1] ?? 0) * CAR_UNITS);
  dropped[2] = round((dropped[2] ?? 0) * CAR_UNITS);
  for (let c = 0; c < unserved.length; c++) unserved[c] = round((unserved[c] ?? 0) * CAR_UNITS);
  return {
    commute: commutes,
    shopping: shopping.done(),
    freight,
    freightMaterials,
    droppedCars: dropped,
    unservedCars: unserved,
    walking: { commute: walkingCommutes, shopping: walkingShopping.done() },
    bus: { commute: busCommutes, shopping: busShopping.done() },
    cycling: { commute: bikeCommutes, shopping: bikeShopping.done() },
  };
}

/** Bytes the table's arrays hold. */
export function tripTableBytes(table: TripTable): number {
  let bytes = table.droppedCars.byteLength + table.unservedCars.byteLength + table.freightMaterials.byteLength;
  for (const c of TRIP_CLASSES) bytes += table[c].first.byteLength + table[c].to.byteLength + table[c].cars.byteLength;
  const bus = table.bus ?? noWalking();
  const bike = table.cycling ?? noWalking();
  for (const w of [table.walking.commute, table.walking.shopping, bus.commute, bus.shopping, bike.commute, bike.shopping]) bytes += w.first.byteLength + w.to.byteLength + w.cars.byteLength;
  return bytes;
}

/** The table's arrays as one flat object, for a job's output or a byte comparison. */
export function tripTableData(table: TripTable): JobData {
  const data: JobData = { droppedCars: table.droppedCars, unservedCars: table.unservedCars, freightMaterials: table.freightMaterials };
  const bus = table.bus ?? noWalking();
  const bike = table.cycling ?? noWalking();
  for (const c of TRIP_CLASSES) {
    data[`${c}First`] = table[c].first;
    data[`${c}To`] = table[c].to;
    data[`${c}Cars`] = table[c].cars;
  }
  for (const c of ["commute", "shopping"] as const) {
    data[`${c}WalkFirst`] = table.walking[c].first;
    data[`${c}WalkTo`] = table.walking[c].to;
    data[`${c}Walkers`] = table.walking[c].cars;
    data[`${c}BusFirst`] = bus[c].first;
    data[`${c}BusTo`] = bus[c].to;
    data[`${c}Riders`] = bus[c].cars;
    data[`${c}BikeFirst`] = bike[c].first;
    data[`${c}BikeTo`] = bike[c].to;
    data[`${c}Cyclists`] = bike[c].cars;
  }
  return data;
}

/** No one on foot: a table built by hand of cars alone. */
export function noWalking(): WalkingTrips {
  return { commute: noTrips(), shopping: noTrips() };
}
