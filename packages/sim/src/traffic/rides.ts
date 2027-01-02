// The people on bikes (M6-16, PRD "Cycling as built"): who rides in a
// period on the pairs of traffic zones asked about, for a client to draw on
// the streets. The job counts no cyclists by street, only each pair's trips
// by bike (`state.bikeTrips`). A client has those, so it knows which pairs
// may pass its view, and asks here for the pops on them.
//
// As `zoneWalks` does for the people on foot, this builds the zones, the
// split and the bus network the assignment job builds, without its whole
// trip table, and lists the riders on the pairs asked about:
//
// - The commutes of each pop whose home and workplace are a listed pair's
//   ends, out and back.
// - The shopping trips from a listed pair's origin to its destination, a
//   wealth band at a time.
//
// It picks from the list at even steps of people, so each pick stands for
// the same number of them. A shopping pick then takes a home by its
// households and a shop by the people working there. Every choice comes
// from a hash with the tick, never the sim's generator, and nothing is
// written to state.

import { NO_HOME, NO_WORK, POP_ALIVE } from "../pops/pops";
import type { SimState } from "../state";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { MODES, MODE_CYCLING, SHARE_UNITS, WEALTH_BANDS, splitPair } from "./modes";
import { NO_PLACE, TRIP_HOME, TRIP_SHOPPING, TRIP_TO_WORK, checkPeriod, draw, landedBusSearch, type TripQueryRefusal } from "./routes";
import { SHIFT_WORK, findShops, householdsOf, joined, modeSplitterFor, nearest, peopleWorking, piecesOf, shopZonesOf, travelZonesOf, tripZonesOf, tripsInput, weighed, zonePiecesOf } from "./trips";
import { WALKS_LIMIT, evenPicks, pickBy, shopsByZone } from "./walks";
import { NO_ZONE, TRAFFIC_ZONES } from "./zones";

/** The most pairs of zones one `pairRides` question may list, a limit on the question and not a balance figure. It may ask for `WALKS_LIMIT` picks, as `zoneWalks` may. */
export const RIDE_PAIRS_LIMIT = 400;

/**
 * The people riding a bike in a period on the pairs asked about. By pick, in
 * no order that means anything: the pop, its trip (`TRIP_TO_WORK`,
 * `TRIP_HOME` or `TRIP_SHOPPING`), its size, its home building, and its
 * workplace or shop.
 */
export interface PairRides {
  ok: true;
  /** People in the period on all the trips picked from, and the number each pick stands for. */
  people: number;
  each: number;
  pop: Int32Array;
  trip: Uint8Array;
  size: Uint8Array;
  home: Int32Array;
  place: Int32Array;
}

const SALT_STEP = 21;
const SALT_HOME = 22;
const SALT_SHOP = 23;

/** Null for a question `pairRides` can answer, or what is wrong with it. */
function problemWith(pairs: readonly unknown[], period: number, count: number): string | null {
  // As it came, from a worker port or a socket.
  if (!Array.isArray(pairs)) return "the pairs must be a list of [origin, destination]";
  if (pairs.length > RIDE_PAIRS_LIMIT) return `a question may list at most ${RIDE_PAIRS_LIMIT} pairs`;
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i] as unknown;
    if (!Array.isArray(pair) || pair.length !== 2) return "the pairs must be a list of [origin, destination]";
    for (const z of pair as unknown[]) if (typeof z !== "number" || !Number.isSafeInteger(z) || z < 0 || z >= TRAFFIC_ZONES) return "a pair must be two traffic zones";
  }
  if (!Number.isSafeInteger(count) || count < 1 || count > WALKS_LIMIT) return `the count must be a whole number from 1 to ${WALKS_LIMIT}`;
  return checkPeriod(period);
}

/**
 * Up to `count` picks of the people riding in `period` on `pairs`, each an
 * origin and a destination zone, each pick standing for the same number of
 * people. A pair listed twice counts once. Changes nothing.
 */
export function pairRides(state: SimState, pairs: readonly (readonly [number, number])[], period: number, count: number): PairRides | TripQueryRefusal {
  const problem = problemWith(pairs, period, count);
  if (problem !== null) return { ok: false, reason: problem };
  const input = tripsInput(state);
  const tz = tripZonesOf(input);
  const zoneOf = tz.buildingZone;
  const pieces = zonePiecesOf(tz, piecesOf(input));
  const { popWorkers, working } = peopleWorking(input);
  const travelOf = travelZonesOf(tz, input.nodeX, input.nodeZ);
  const splitter = modeSplitterFor(input, tz, working, travelOf);
  const bus = landedBusSearch(state, tz);
  const { flags, home, work, size, wealth } = state.pops;
  const { buildingType } = input;

  const listed = new Set<number>();
  /** By origin zone asked about, its destinations. */
  const shopsAsked = new Map<number, Set<number>>();
  /** The zones a listed pair's commuters may live in: either end, as a commute home starts at work. */
  const homes = new Uint8Array(TRAFFIC_ZONES);
  for (const [o, d] of pairs) {
    listed.add(o * TRAFFIC_ZONES + d);
    homes[o] = 1;
    homes[d] = 1;
    const to = shopsAsked.get(o);
    if (to) to.add(d);
    else shopsAsked.set(o, new Set([d]));
  }

  const B = TRAFFIC_BALANCE;
  const name = PERIODS[period] as (typeof PERIODS)[number];
  const share = B.periods.share;
  const perWorker = B.trips.commutesPerWorker.value;
  const outShare = [share.commuteOut[name] * perWorker, share.industryCommuteOut[name] * perWorker];
  const homeShare = [share.commuteHome[name] * perWorker, share.industryCommuteHome[name] * perWorker];

  // The list: each trip's riders, which trip it is, and what it is of: a commute's pop, or shopping's home zone and band.
  const people: number[] = [];
  const trips: number[] = [];
  const who: number[] = [];
  /** A shopping trip's shop zone. */
  const to: number[] = [];
  let total = 0;
  const add = (n: number, trip: number, of: number, dest: number): void => {
    if (!(n > 0)) return;
    total += n;
    people.push(n);
    trips.push(trip);
    who.push(of);
    to.push(dest);
  };
  const modeShares = new Uint16Array(MODES.length);

  // The pops of those zones by home zone and band, each a chain in ascending order.
  const atHome = new Float64Array(TRAFFIC_ZONES * WEALTH_BANDS);
  const firstPop = new Int32Array(TRAFFIC_ZONES * WEALTH_BANDS).fill(-1);
  const nextPop = new Int32Array(flags.length);
  for (let p = flags.length - 1; p >= 0; p--) {
    if (((flags[p] ?? 0) & POP_ALIVE) === 0) continue;
    const h = home[p] ?? NO_HOME;
    const hz = h === NO_HOME ? NO_ZONE : (zoneOf[h] ?? NO_ZONE);
    if (hz === NO_ZONE || homes[hz] !== 1) continue;
    const at = hz * WEALTH_BANDS + (wealth[p] ?? 0);
    atHome[at] = (atHome[at] ?? 0) + householdsOf(size[p] ?? 0, buildingType[h] ?? 0);
    nextPop[p] = firstPop[at] ?? -1;
    firstPop[at] = p;
  }
  const { shopWorkers, firstShop, nextShop, shopZoneList } = shopsByZone(state, working, zoneOf);
  const shopZones = shopZonesOf(shopZoneList, travelOf);
  const near = nearest(B.sparse.longestDriveSeconds.values.shopping, B.sparse.destinationsPerOrigin.value);
  const rate = [B.trips.shoppingPerHousehold.values.low, B.trips.shoppingPerHousehold.values.medium, B.trips.shoppingPerHousehold.values.high];

  /** The share of zone `o`'s trips of `band` to zone `d` that ride. The bus is searched from `o` once however many it is asked of in turn. */
  const rides = (o: number, d: number, band: number): number => {
    bus?.from(o);
    splitPair(splitter, o, d, band, modeShares, bus ? bus.secondsTo(d) : Infinity);
    return (modeShares[MODE_CYCLING] ?? 0) / SHARE_UNITS;
  };
  /** From the home zone in hand, a commute's share by bike by work zone and band: pops of one band on one pair split alike. */
  const splits = new Map<number, number>();
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    if (homes[z] !== 1) continue;
    splits.clear();
    for (let band = 0; band < WEALTH_BANDS; band++) {
      for (let p = firstPop[z * WEALTH_BANDS + band] ?? -1; p >= 0; p = nextPop[p] ?? -1) {
        const w = work[p] ?? NO_WORK;
        const wz = w === NO_WORK ? NO_ZONE : (zoneOf[w] ?? NO_ZONE);
        if (wz === NO_ZONE || (popWorkers[p] ?? 0) === 0) continue;
        const out = listed.has(z * TRAFFIC_ZONES + wz);
        const back = listed.has(wz * TRAFFIC_ZONES + z);
        if (!out && !back) continue;
        const key = wz * WEALTH_BANDS + band;
        let split = splits.get(key);
        if (split === undefined) splits.set(key, (split = joined(pieces, z, wz) ? rides(z, wz, band) : 0));
        const shift = SHIFT_WORK[buildingType[w] ?? 0] ?? 0;
        const riders = (popWorkers[p] ?? 0) * split;
        if (out) add(riders * (outShare[shift] ?? 0), TRIP_TO_WORK, p, wz);
        if (back) add(riders * (homeShare[shift] ?? 0), TRIP_HOME, p, z);
      }
    }
    const asked = shopsAsked.get(z);
    if (!asked) continue;
    findShops(input, tz, pieces, travelOf, z, shopZones, near, null);
    const { dest, weight } = weighed(near, shopWorkers);
    let sum = 0;
    for (const w of weight) sum += w;
    if (!(sum > 0)) continue;
    dest.forEach((d, i) => {
      if (!asked.has(d)) return;
      for (let band = 0; band < WEALTH_BANDS; band++) {
        const trips = ((atHome[z * WEALTH_BANDS + band] ?? 0) * (rate[band] ?? 0) * share.shopping[name] * (weight[i] ?? 0)) / sum;
        if (trips > 0) add(trips * rides(z, d, band), TRIP_SHOPPING, z * WEALTH_BANDS + band, d);
      }
    });
  }

  const picks = evenPicks(people, total, count, draw(period, pairs.length, state.tick, SALT_STEP));
  const n = picks.length;
  const out: PairRides = { ok: true, people: total, each: total / count, pop: new Int32Array(n), trip: new Uint8Array(n), size: new Uint8Array(n), home: new Int32Array(n), place: new Int32Array(n) };
  picks.forEach((i, k) => {
    const trip = trips[i] ?? TRIP_TO_WORK;
    let p = who[i] ?? 0;
    let place: number;
    if (trip === TRIP_SHOPPING) {
      const row = p;
      p = pickBy(firstPop[row] ?? -1, nextPop, (q) => householdsOf(size[q] ?? 0, buildingType[home[q] ?? 0] ?? 0), draw(row, k, state.tick, SALT_HOME));
      place = pickBy(firstShop[to[i] ?? 0] ?? -1, nextShop, (id) => working[id] ?? 0, draw(p, k, state.tick, SALT_SHOP));
    } else place = work[p] ?? NO_PLACE;
    out.pop[k] = p;
    out.trip[k] = trip;
    out.size[k] = size[p] ?? 0;
    out.home[k] = home[p] ?? NO_HOME;
    out.place[k] = place;
  });
  return out;
}
