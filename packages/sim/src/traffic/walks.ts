// The people on foot (M6-15, PRD "Pedestrians"): who walks in or out of the
// traffic zones a client's view shows, for it to draw on the sidewalks. A
// walk is a pop's whole trip on foot, or the two ends of a trip by bus, from
// a building to the stop it boards at and from the stop it leaves at to a
// building.
//
// The client asks each time its view settles, so this must be quick. The
// whole trip table takes about 300 ms on the 500,000 city; this reads only
// the trips with an end in the zones asked about. It builds the zones, the
// split and the bus network the assignment job builds (assign.ts), then puts
// each trip's people on foot and by bus in one list:
//
// - The commutes, there and back, of a pop whose home or workplace is in the
//   zones: all of those who live there or in the `COMMUTER_ORIGINS` home
//   zones nearest, and an even sample of the zones further off, counted up
//   to all of them.
// - The shopping trips from each home zone to each of its shop zones, a
//   wealth band at a time, where either is in the zones: from the
//   `SHOPPER_ORIGINS` home zones nearest them, the asked zones first. A
//   shopper from further off is left out.
//
// It picks from the list at even steps of people, so each pick stands for
// the same number of them, a zone is picked from in proportion to its
// trips, and a trip of many people may be picked more than once. A shopping
// pick then takes a home by its households and a shop by the people working
// there. Every choice comes from a hash with the tick, never the sim's
// generator, and nothing is written to state.
//
// The split and the shares are the job's own (modes.ts, trips.ts) on the
// city as it is now, so the people add up to the trip table's trips on foot,
// and on average over the ticks to those by bus. The trips are the pops' as they are now (routes.ts).

import { BUILDING_TYPES } from "../buildings/balance";
import { BUILDING_ALIVE, BUILDING_LANDMARK } from "../buildings/buildings";
import { NO_HOME, NO_WORK, POP_ALIVE } from "../pops/pops";
import { NONE } from "../roads/network";
import type { SimState } from "../state";
import type { BusLeg, BusSearch, BusTripState } from "../transit/bus-trips";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { MODES, MODE_BUS, MODE_WALKING, SHARE_UNITS, WEALTH_BANDS, splitPair } from "./modes";
import { NO_PLACE, TRIP_HOME, TRIP_SHOPPING, TRIP_TO_WORK, checkPeriod, draw, landedBusSearch, type TripQueryRefusal } from "./routes";
import { SHIFT_WORK, findShops, householdsOf, joined, modeSplitterFor, nearest, peopleWorking, piecesOf, shopZonesOf, travelZonesOf, tripZonesOf, tripsInput, weighed, zonePiecesOf } from "./trips";
import { NO_ZONE, TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE } from "./zones";

/** The most traffic zones one `zoneWalks` question may list, and the most picks it may ask for. Limits on the question, not balance figures. */
export const WALK_ZONES_LIMIT = 64;
export const WALKS_LIMIT = 2000;

/** The home zones whose shoppers may walk in the zones asked about: the nearest this many with anyone living there. A bound on the question's cost. */
export const SHOPPER_ORIGINS = 300;

/**
 * The home zones outside those asked about whose commuters are read: the
 * nearest this many, where most who walk live, and an even sample of as
 * many of the rest, each counted for those it stands for. The bus is
 * searched from each, so this too bounds the question's cost.
 */
export const COMMUTER_ORIGINS = 75;

/**
 * The people on foot in a period in and out of the zones asked about. By
 * pick, in no order that means anything: the pop, its trip (`TRIP_TO_WORK`,
 * `TRIP_HOME` or `TRIP_SHOPPING`), its size, its home building, its
 * workplace or shop, and for a trip by bus the stop it boards first and the
 * one it leaves last, `NONE` (-1) for a trip all on foot.
 */
export interface ZoneWalks {
  ok: true;
  /** People in the period on all the trips picked from, and the number each pick stands for. */
  people: number;
  each: number;
  pop: Int32Array;
  trip: Uint8Array;
  size: Uint8Array;
  home: Int32Array;
  place: Int32Array;
  board: Int32Array;
  leave: Int32Array;
}

const SALT_STEP = 11;
const SALT_HOME = 12;
const SALT_SHOP = 13;
const SALT_ORIGIN = 14;

/** By building type: 1 for a commercial or mixed building, which shoppers go to (trips.ts). */
const SHOP = Uint8Array.from(BUILDING_TYPES, (t) => (t.zone === "commercial" || t.zone === "mixed" ? 1 : 0));

/** A trip's kind in the list: a commute by its pop, or shopping by its home zone. */
const COMMUTE = 0;
const SHOPPING = 1;

/** Null for a question `zoneWalks` can answer, or what is wrong with it. */
function problemWith(zones: readonly unknown[], period: number, count: number): string | null {
  // As it came, from a worker port or a socket.
  if (!Array.isArray(zones)) return "the zones must be a list of traffic zones";
  if (zones.length > WALK_ZONES_LIMIT) return `a question may list at most ${WALK_ZONES_LIMIT} zones`;
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i] as unknown;
    if (typeof z !== "number" || !Number.isSafeInteger(z) || z < 0 || z >= TRAFFIC_ZONES) return "the zones must be a list of traffic zones";
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > WALKS_LIMIT) return `the count must be a whole number from 1 to ${WALKS_LIMIT}`;
  return checkPeriod(period);
}

/**
 * Up to `count` picks of the people on foot in `period` on trips with an end
 * in one of `zones`, each standing for the same number of people. See the
 * top of the file. Changes nothing.
 */
export function zoneWalks(state: SimState, zones: readonly number[], period: number, count: number): ZoneWalks | TripQueryRefusal {
  const problem = problemWith(zones, period, count);
  if (problem !== null) return { ok: false, reason: problem };
  const input = tripsInput(state);
  const tz = tripZonesOf(input);
  const zoneOf = tz.buildingZone;
  const pieces = zonePiecesOf(tz, piecesOf(input));
  const { popWorkers, working } = peopleWorking(input);
  const travelOf = travelZonesOf(tz, input.nodeX, input.nodeZ);
  const splitter = modeSplitterFor(input, tz, working, travelOf);
  const bus = landedBusSearch(state, tz);
  const asked = new Uint8Array(TRAFFIC_ZONES);
  for (const z of zones) asked[z] = 1;

  const { flags, home, work, size, wealth } = state.pops;
  const { buildingType } = input;
  const B = TRAFFIC_BALANCE;
  const name = PERIODS[period] as (typeof PERIODS)[number];
  const share = B.periods.share;
  const perWorker = B.trips.commutesPerWorker.value;
  const outShare = [share.commuteOut[name] * perWorker, share.industryCommuteOut[name] * perWorker];
  const homeShare = [share.commuteHome[name] * perWorker, share.industryCommuteHome[name] * perWorker];

  // The list: each trip's people on foot or by bus, its kind, and what it is of.
  const people: number[] = [];
  const kind: number[] = [];
  const who: number[] = [];
  /** A shopping trip's shop zone, or which of a commute's two trips it is. */
  const to: number[] = [];
  const how: number[] = [];
  let total = 0;
  const add = (n: number, k: number, of: number, dest: number, mode: number): void => {
    if (!(n > 0)) return;
    total += n;
    people.push(n);
    kind.push(k);
    who.push(of);
    to.push(dest);
    how.push(mode);
  };
  const modeShares = new Uint16Array(MODES.length);

  // The pops by home zone and band, and the shops by zone, each a chain in ascending order: read once here, then only where asked about.
  const atHome = new Float64Array(TRAFFIC_ZONES * WEALTH_BANDS);
  const firstPop = new Int32Array(TRAFFIC_ZONES * WEALTH_BANDS).fill(-1);
  const nextPop = new Int32Array(flags.length);
  /** The same of those whose commute has an end in the zones asked about. */
  const firstCommuter = new Int32Array(TRAFFIC_ZONES * WEALTH_BANDS).fill(-1);
  const nextCommuter = new Int32Array(flags.length);
  for (let p = flags.length - 1; p >= 0; p--) {
    if (((flags[p] ?? 0) & POP_ALIVE) === 0) continue;
    const h = home[p] ?? NO_HOME;
    const hz = h === NO_HOME ? NO_ZONE : (zoneOf[h] ?? NO_ZONE);
    if (hz === NO_ZONE) continue;
    const at = hz * WEALTH_BANDS + (wealth[p] ?? 0);
    atHome[at] = (atHome[at] ?? 0) + householdsOf(size[p] ?? 0, buildingType[h] ?? 0);
    nextPop[p] = firstPop[at] ?? -1;
    firstPop[at] = p;
    const w = work[p] ?? NO_WORK;
    const wz = w === NO_WORK ? NO_ZONE : (zoneOf[w] ?? NO_ZONE);
    if (wz === NO_ZONE || (popWorkers[p] ?? 0) === 0 || (asked[hz] !== 1 && asked[wz] !== 1)) continue;
    nextCommuter[p] = firstCommuter[at] ?? -1;
    firstCommuter[at] = p;
  }
  const { shopWorkers, firstShop, nextShop, shopZoneList } = shopsByZone(state, working, zoneOf);
  const shopZones = shopZonesOf(shopZoneList, travelOf);
  const near = nearest(B.sparse.longestDriveSeconds.values.shopping, B.sparse.destinationsPerOrigin.value);
  const rate = [B.trips.shoppingPerHousehold.values.low, B.trips.shoppingPerHousehold.values.medium, B.trips.shoppingPerHousehold.values.high];
  const shoppersFrom = new Uint8Array(TRAFFIC_ZONES);
  const homes = nearestHomes(zones, atHome);
  for (const z of homes.slice(0, SHOPPER_ORIGINS)) shoppersFrom[z] = 1;

  /** A commute's share on foot and by bus from the home zone in hand, by work zone and band. Pops of one band on one pair split alike. */
  const splits = new Map<number, readonly [number, number]>();
  const commutesOf = (hz: number, band: number, times: number): void => {
    for (let p = firstCommuter[hz * WEALTH_BANDS + band] ?? -1; p >= 0; p = nextCommuter[p] ?? -1) {
      const w = work[p] ?? 0;
      const wz = zoneOf[w] ?? 0;
      let split = splits.get(wz * WEALTH_BANDS + band);
      if (split === undefined) {
        split = [0, 0];
        if (joined(pieces, hz, wz)) {
          bus?.from(hz);
          splitPair(splitter, hz, wz, band, modeShares, bus ? bus.secondsTo(wz) : Infinity);
          split = [modeShares[MODE_WALKING] ?? 0, modeShares[MODE_BUS] ?? 0];
        }
        splits.set(wz * WEALTH_BANDS + band, split);
      }
      const shift = SHIFT_WORK[buildingType[w] ?? 0] ?? 0;
      const workers = ((popWorkers[p] ?? 0) * times) / SHARE_UNITS;
      for (let i = 0; i < 2; i++) {
        const n = workers * (split[i] ?? 0);
        const mode = i === 0 ? MODE_WALKING : MODE_BUS;
        // For a commute `to` holds which trip it is, not a zone.
        add(n * (outShare[shift] ?? 0), COMMUTE, p, TRIP_TO_WORK, mode);
        add(n * (homeShare[shift] ?? 0), COMMUTE, p, TRIP_HOME, mode);
      }
    }
  };
  const shoppingFrom = (o: number): void => {
    findShops(input, tz, pieces, travelOf, o, shopZones, near, null);
    const { dest, weight } = weighed(near, shopWorkers);
    let sum = 0;
    for (const w of weight) sum += w;
    if (!(sum > 0) || (asked[o] !== 1 && !dest.some((d) => asked[d] === 1))) return;
    bus?.from(o);
    dest.forEach((d, i) => {
      if (asked[o] !== 1 && asked[d] !== 1) return;
      const busSeconds = bus ? bus.secondsTo(d) : Infinity;
      for (let band = 0; band < WEALTH_BANDS; band++) {
        const trips = ((atHome[o * WEALTH_BANDS + band] ?? 0) * (rate[band] ?? 0) * share.shopping[name] * (weight[i] ?? 0)) / sum / SHARE_UNITS;
        if (!(trips > 0)) continue;
        splitPair(splitter, o, d, band, modeShares, busSeconds);
        for (const mode of [MODE_WALKING, MODE_BUS]) add(trips * (modeShares[mode] ?? 0), SHOPPING, o * WEALTH_BANDS + band, d, mode);
      }
    });
  };
  // How many times over each home zone's commutes count: once if asked about or near, and those of the rest that are read for the others too.
  const times = new Float64Array(TRAFFIC_ZONES);
  const from = homes.filter((z) => firstCommuter.subarray(z * WEALTH_BANDS, (z + 1) * WEALTH_BANDS).some((p) => p >= 0));
  const close = from.filter((z) => asked[z] === 1).length + COMMUTER_ORIGINS;
  for (const z of from.slice(0, close)) times[z] = 1;
  const every = Math.max(1, (from.length - close) / COMMUTER_ORIGINS);
  const start = every > 1 ? (1 - draw(period, zones.length, state.tick, SALT_ORIGIN)) * every : 0;
  for (let at = close + start; at < from.length; at += every) times[from[Math.floor(at)] ?? 0] = every;
  // A home zone at a time, its commutes then its shopping, so the bus is searched from each zone once.
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    if (splits.size > 0) splits.clear();
    for (let band = 0; band < WEALTH_BANDS; band++) if ((times[z] ?? 0) > 0) commutesOf(z, band, times[z] ?? 0);
    if (shoppersFrom[z] === 1) shoppingFrom(z);
  }

  const each = total / count;
  const picks = evenPicks(people, total, count, draw(period, zones.length, state.tick, SALT_STEP));

  const homeZone = (p: number): number => zoneOf[home[p] ?? 0] ?? NO_ZONE;
  const n = picks.length;
  const out: ZoneWalks = { ok: true, people: total, each, pop: new Int32Array(n), trip: new Uint8Array(n), size: new Uint8Array(n), home: new Int32Array(n), place: new Int32Array(n), board: new Int32Array(n).fill(NONE), leave: new Int32Array(n).fill(NONE) };
  picks.forEach((i, k) => {
    let p: number;
    let place: number;
    let from: number;
    let dest: number;
    let trip: number;
    if (kind[i] === COMMUTE) {
      p = who[i] ?? 0;
      place = work[p] ?? NO_PLACE;
      trip = to[i] ?? TRIP_TO_WORK;
      const [hz, wz] = [homeZone(p), zoneOf[place] ?? 0];
      [from, dest] = trip === TRIP_HOME ? [wz, hz] : [hz, wz];
    } else {
      const row = who[i] ?? 0;
      trip = TRIP_SHOPPING;
      from = Math.floor(row / WEALTH_BANDS);
      dest = to[i] ?? 0;
      p = pickBy(firstPop[row] ?? -1, nextPop, (q) => householdsOf(size[q] ?? 0, buildingType[home[q] ?? 0] ?? 0), draw(row, k, state.tick, SALT_HOME));
      place = pickBy(firstShop[dest] ?? -1, nextShop, (id) => working[id] ?? 0, draw(p, k, state.tick, SALT_SHOP));
    }
    out.pop[k] = p;
    out.trip[k] = trip;
    out.size[k] = size[p] ?? 0;
    out.home[k] = home[p] ?? NO_HOME;
    out.place[k] = place;
    if (how[i] === MODE_BUS && bus) {
      const way = landedStops(state.busTrips, bus, from, dest) ?? stopsOf(bus, from, dest);
      out.board[k] = way[0];
      out.leave[k] = way[1];
    }
  });
  return out;
}

/** The zones of `asked` with anyone at home, and after them the others with anyone, the nearest one of them first, the lower id first on a tie. */
function nearestHomes(asked: readonly number[], atHome: Float64Array): number[] {
  const S = TRAFFIC_ZONES_PER_SIDE;
  const found: { z: number; far: number }[] = [];
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    let any = false;
    for (let band = 0; band < WEALTH_BANDS; band++) any ||= (atHome[z * WEALTH_BANDS + band] ?? 0) > 0;
    if (!any) continue;
    let far = Infinity;
    for (const a of asked) {
      const dx = (a % S) - (z % S);
      const dz = Math.floor(a / S) - Math.floor(z / S);
      far = Math.min(far, dx * dx + dz * dz);
    }
    if (far < Infinity) found.push({ z, far });
  }
  found.sort((p, q) => p.far - q.far || p.z - q.z);
  return found.map((f) => f.z);
}

/** The shops with people working by zone: the people working in each zone's, a chain of them in ascending order, and the zones with any. */
export function shopsByZone(state: SimState, working: Float64Array, zoneOf: Int32Array): { shopWorkers: Float64Array; firstShop: Int32Array; nextShop: Int32Array; shopZoneList: number[] } {
  const shopWorkers = new Float64Array(TRAFFIC_ZONES);
  const firstShop = new Int32Array(TRAFFIC_ZONES).fill(-1);
  const { flags, type } = state.buildings;
  const nextShop = new Int32Array(flags.length);
  for (let id = flags.length - 1; id >= 0; id--) {
    if ((working[id] ?? 0) <= 0 || SHOP[type[id] ?? 0] !== 1 || ((flags[id] ?? 0) & (BUILDING_ALIVE | BUILDING_LANDMARK)) !== BUILDING_ALIVE) continue;
    const z = zoneOf[id] ?? NO_ZONE;
    if (z === NO_ZONE) continue;
    shopWorkers[z] = (shopWorkers[z] ?? 0) + (working[id] ?? 0);
    nextShop[id] = firstShop[z] ?? -1;
    firstShop[z] = id;
  }
  const shopZoneList: number[] = [];
  for (let z = 0; z < TRAFFIC_ZONES; z++) if ((shopWorkers[z] ?? 0) > 0) shopZoneList.push(z);
  return { shopWorkers, firstShop, nextShop, shopZoneList };
}

/** Up to `count` of the trips with `people` on them, `total` in all, by index, at even steps of people from a start `u` in (0, 1] of a step in. A trip of many may come more than once. */
export function evenPicks(people: readonly number[], total: number, count: number, u: number): number[] {
  const picks: number[] = [];
  if (!(total > 0)) return picks;
  const each = total / count;
  let next = u * each;
  let sum = 0;
  for (let i = 0; i < people.length; i++) {
    sum += people[i] ?? 0;
    while (next <= sum && picks.length < count) {
      picks.push(i);
      next += each;
    }
  }
  return picks;
}

/** One of the chain from `first` on through `next`, in proportion to `weight`, by `u` in (0, 1]; `NO_PLACE` for an empty chain. */
export function pickBy(first: number, next: Int32Array, weight: (id: number) => number, u: number): number {
  let sum = 0;
  for (let id = first; id >= 0; id = next[id] ?? -1) sum += weight(id);
  let left = u * sum;
  let last = NO_PLACE;
  for (let id = first; id >= 0; id = next[id] ?? -1) {
    left -= weight(id);
    if (left <= 0) return id;
    last = id;
  }
  return last;
}

/**
 * `stopsOf` as the last landing kept it for its pairs, which costs no
 * search. Null for a pair it had no one on, and where either stop is no
 * longer one a running line calls at in reach of its zone: a stop or line
 * may have gone since, and a new stop may have taken an old one's id.
 */
function landedStops(trips: BusTripState, bus: BusSearch, from: number, dest: number): readonly [number, number] | null {
  const { first, id } = bus.net.zoneStops;
  const inReach = (zone: number, stop: number): boolean => {
    for (let k = first[zone] ?? 0; k < (first[zone + 1] ?? 0); k++) if (id[k] === stop) return true;
    return false;
  };
  for (let k = trips.first[from] ?? 0; k < (trips.first[from + 1] ?? 0); k++) {
    if (trips.to[k] !== dest) continue;
    const [board, leave] = [trips.board[k] ?? NONE, trips.leave[k] ?? NONE];
    return inReach(from, board) && inReach(dest, leave) ? [board, leave] : null;
  }
  return null;
}

/** The stop a trip by bus from zone `from` to zone `dest` boards at first and the one it leaves at last. */
function stopsOf(bus: BusSearch, from: number, dest: number): readonly [number, number] {
  bus.from(from);
  const legs = bus.legsTo(dest);
  const first = legs[0];
  const last: BusLeg | undefined = legs[legs.length - 1];
  if (!first || !last) return [NONE, NONE];
  const net = bus.net;
  const line = net.hopLine[last.board] ?? 0;
  const hop = net.hopFirst[line] ?? 0;
  return [net.hopStop[first.board] ?? NONE, net.hopStop[hop + ((last.last - hop + 1) % (net.hopCount[line] ?? 1))] ?? NONE];
}
