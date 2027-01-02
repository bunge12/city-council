// The split between modes (M6-07, PRD "M6 Public transport: buses"): how a
// trip between two traffic zones is shared between the ways it can be made,
// by what each costs the person in time and money.
//
// For a pair of zones, a purpose and a wealth band, each mode offered gets a
// cost in perceived seconds (`modes` in traffic.json):
//
// - Driving: the drive's seconds at the congested weight, plus the parking
//   search at the destination at the parking weight, plus the driving cost
//   over the trip's distance and the parking price, both turned into
//   seconds by the band's value of time. Always offered: a pair the trips
//   count has a road between its zones.
// - Walking: the straight line between the zones' centres times the detour
//   factor, over the walking speed, at the walking weight. Offered up to the
//   longest walk, its weight falling in a straight line to nothing over the
//   last `walkFadeMetres`. A trip inside one zone walks `sameZoneWalkMetres`.
//
// - The bus (M6-09): the least perceived seconds by bus between the zones
//   (transit/bus-trips.ts), the walks to and from the stops, the waits and
//   the rides at their weights, plus the fare turned into seconds by the
//   band's value of time. Offered where a bus reaches.
//
// - The bike (M6-11): the ride's seconds between the zones, penalties in
//   (cycling.ts), plus `endsSeconds`, at the cycling weight. Read from the
//   travel table's bike rows (travel-times.ts) as the drive is read from
//   its car rows, short rides included (`splitBikeSeconds`). Offered where
//   the table's ride reaches, its weight falling in a straight line to
//   nothing over the last `rideFadeMetres` of the longest ride, as the ride
//   counts metres: its seconds at the bike's speed. Inside one traffic zone
//   it rides `sameZoneWalkMetres`, as the walk does, so the share by bike
//   has no step where a pair crosses into the next zone; `endsSeconds`
//   keeps such a ride dearer than the walk.
//
// The drive's seconds come from the travel table, the morning peak's (M3,
// congested since #479). A long drive reads it between the zones' travel
// zones, as the shopping trips do. A short one, any trip walking is offered
// to, cannot: the table's 500 m zones give every pair inside one the same
// `sameZoneSeconds`, and a pair 250 m apart across a boundary the drive
// between the two zones' source nodes, two minutes or more on a busy
// city's streets. Read straight, the share on foot stepped by 15 points
// where a pair crossed into the next travel zone ("Coarse times for short
// trips", M6.md). So a short drive goes its metres along the streets at its
// origin's seconds a metre, from the table's drives to the eight travel
// zones around it: congestion and junctions still slow it, and it grows
// with the distance as the walk does. Walking fades out before the longest
// walk, so the change from one reading to the other moves no share.
//
// Parking at a destination rises with the people living and working in its
// traffic zone, by the curve's points, read in straight lines between them
// and flat past the last.
//
// The split: a mode's weight is 1 over (1 plus (its cost over the cheapest,
// less 1, times `sharpness`) squared), so two modes at the same cost take
// half each and one at twice the cheapest, at a sharpness of 4, about a
// seventeenth of what it would take at the same cost. Its share is its weight over the sum, in whole
// thousandths, each rounded down and the largest share, the lower mode on a
// tie, taking what is left, so they add up to 1,000 exactly.
//
// Exact arithmetic only (CLAUDE.md rule 6): sums, products, division,
// `Math.sqrt` and `Math.floor`.

import { CHUNKS_PER_SIDE } from "../chunks";
import { NONE } from "../roads/network";
import { NO_ROUTE_SECONDS, TRAVEL_ZONES } from "../travel-times";
import { TRAFFIC_BALANCE } from "./balance";
import { STREET_SECONDS_PER_METRE, TRAFFIC_ZONES, type TrafficZones } from "./zones";
import { streetRidePerMetre } from "./cycling";

import { MODES, MODE_BUS, MODE_CYCLING, MODE_DRIVING, MODE_WALKING } from "./mode-list";

export { MODES, MODE_BUS, MODE_CYCLING, MODE_DRIVING, MODE_WALKING, type Mode } from "./mode-list";

/** A share is whole thousandths of a pair's trips. */
export const SHARE_UNITS = 1000;

/** A mode's cost when it is not offered. */
export const NOT_OFFERED = Infinity;

// The rules are read from the balance on each call, not once at load, so a
// balance run's `--set` or a test can change one (`withoutWalking` and `withLongestWalk` in test/modes-helper.ts).
const M = TRAFFIC_BALANCE.modes;
const NO_ROUTE = NO_ROUTE_SECONDS;
const NO_NODE = NONE;
const TRAVEL_ZONE_COUNT = TRAVEL_ZONES;
const MODE_COUNT = MODES.length;

/** Every mode's weight at its full size. */
const FULL = new Float64Array(MODES.length).fill(1);

/**
 * Splits a trip between the modes by `cost`, perceived seconds by mode,
 * `NOT_OFFERED` for a mode the trip cannot take, into `out`, whole
 * thousandths by mode that add up to 1,000. A mode not offered takes none.
 * With none offered, driving takes it all. `scale` multiplies each mode's
 * weight, 1 for all by default: a walk near the longest fades by it.
 */
export function splitShares(cost: ArrayLike<number>, out: Uint16Array, scale: ArrayLike<number> = FULL): void {
  let cheapest = NOT_OFFERED;
  for (let m = 0; m < MODE_COUNT; m++) if ((cost[m] ?? NOT_OFFERED) < cheapest) cheapest = cost[m] ?? NOT_OFFERED;
  out.fill(0);
  if (cheapest === NOT_OFFERED) {
    out[MODE_DRIVING] = SHARE_UNITS;
    return;
  }
  const weight = [0, 0, 0, 0];
  let total = 0;
  for (let m = 0; m < MODE_COUNT; m++) {
    const c = cost[m] ?? NOT_OFFERED;
    if (c === NOT_OFFERED) continue;
    // A free mode, the cheapest, against which every mode that costs anything is infinitely dear.
    let w: number;
    if (cheapest <= 0) w = c <= 0 ? 1 : 0;
    else {
      const x = (c / cheapest - 1) * M.sharpness.value;
      w = 1 / (1 + x * x);
    }
    w *= scale[m] ?? 1;
    weight[m] = w;
    total += w;
  }
  let given = 0;
  let largest = -1;
  for (let m = 0; m < MODE_COUNT; m++) {
    const w = weight[m] ?? 0;
    if (w <= 0) continue;
    const share = Math.floor((SHARE_UNITS * w) / total);
    out[m] = share;
    given += share;
    if (largest < 0 || share > (out[largest] ?? 0)) largest = m;
  }
  // Every weight faded to nothing: driving, offered to every pair, takes it all.
  if (largest < 0) {
    out[MODE_DRIVING] = SHARE_UNITS;
    return;
  }
  out[largest] = (out[largest] ?? 0) + (SHARE_UNITS - given);
}

/** `x` on a curve through `(xs[i], ys[i])`, xs ascending from 0, read in straight lines between the points and flat past the last. */
function onCurve(xs: readonly number[], ys: readonly number[], x: number): number {
  const last = xs.length - 1;
  if (x >= (xs[last] ?? 0)) return ys[last] ?? 0;
  let i = 1;
  while (i < last && x >= (xs[i] ?? 0)) i++;
  const x0 = xs[i - 1] ?? 0;
  const x1 = xs[i] ?? 0;
  const y0 = ys[i - 1] ?? 0;
  const y1 = ys[i] ?? 0;
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/** Parking at a destination whose traffic zone has `people` living and working in it: the seconds to find a space and its price in dollars. */
export function parkingAt(people: number): { seconds: number; price: number } {
  const p = people > 0 ? people : 0;
  return { seconds: onCurve(M.parking.people, M.parking.searchSeconds, p), price: onCurve(M.parking.people, M.parking.price, p) };
}

/** What the split reads besides the pair: each zone's centre and travel zone, the copied travel table, and each destination's parking. */
export interface ModeSplitter {
  zones: TrafficZones;
  /** By traffic zone: the travel zone its drives are read from (`travelZonesOf`, trips.ts). */
  travelOf: Int32Array;
  travelTable: Uint16Array;
  travelSources: Int32Array;
  /** By travel zone: the seconds a metre of a short drive from it (`localPerMetreOf`). */
  localPerMetre: Float64Array;
  /** By travel zone: the seconds a metre of a short ride from it (`bikePerMetreOf`), Infinity where no bike rides from it. */
  bikePerMetre: Float64Array;
  /** By traffic zone: the parking search's seconds and price there. */
  parkSeconds: Float64Array;
  parkPrice: Float64Array;
  /** The bus fare, dollars a trip, from the job's copy of state (M6-12). */
  fare: number;
}

/**
 * The splitter for a city, from its zones, each zone's travel zone, the
 * copied travel table and its sources, by zone the people living and
 * working there, and the bus fare in dollars.
 */
export function modeSplitterOf(
  zones: TrafficZones,
  travelOf: Int32Array,
  travel: { travelTable: Uint16Array; travelSources: Int32Array; nodeX: Float64Array; nodeZ: Float64Array },
  people: Float64Array,
  fare: number,
): ModeSplitter {
  const parkSeconds = new Float64Array(TRAFFIC_ZONES);
  const parkPrice = new Float64Array(TRAFFIC_ZONES);
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    const { seconds, price } = parkingAt(people[z] ?? 0);
    parkSeconds[z] = seconds;
    parkPrice[z] = price;
  }
  return { zones, travelOf, travelTable: travel.travelTable, travelSources: travel.travelSources, localPerMetre: localPerMetreOf(travel, travel.nodeX, travel.nodeZ), bikePerMetre: bikePerMetreOf(travel, travel.nodeX, travel.nodeZ), parkSeconds, parkPrice, fare };
}

/** The straight metres between the centres of zones `o` and `d`, `sameZoneWalkMetres` inside one zone. */
export function straightMetres(zones: TrafficZones, o: number, d: number): number {
  if (o === d) return M.sameZoneWalkMetres.value;
  const dx = (zones.centreX[d] ?? 0) - (zones.centreX[o] ?? 0);
  const dz = (zones.centreZ[d] ?? 0) - (zones.centreZ[o] ?? 0);
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * The seconds the split reads for the drive from zone `o` to zone `d`,
 * `metres` along the streets. A trip walking is offered to drives its
 * metres at its origin's seconds a metre (`localPerMetre`), so the drive
 * grows with the distance as the walk does. A longer one reads the travel
 * table between the zones' travel zones, or where it has no route, street
 * speed.
 */
export function splitDriveSeconds(s: ModeSplitter, o: number, d: number, metres: number): number {
  const a = s.travelOf[o] ?? 0;
  if (metres < M.longestWalkMetres.value) return metres * (s.localPerMetre[a] ?? STREET_SECONDS_PER_METRE);
  const b = s.travelOf[d] ?? 0;
  if (s.travelSources.length > 0 && s.travelSources[a] !== NO_NODE && s.travelSources[b] !== NO_NODE) {
    const t = a === b ? NO_ROUTE : (s.travelTable[a * TRAVEL_ZONE_COUNT + b] ?? NO_ROUTE);
    if (t !== NO_ROUTE) return t;
  }
  return metres * STREET_SECONDS_PER_METRE;
}

/**
 * By travel zone: the seconds a metre of a short drive from it, the travel
 * table's drives to the eight travel zones around it over the metres along
 * the streets between their sources, so the congestion, the junctions and
 * the way the roads wind there all count. Never quicker than street speed.
 * Street speed where the table has no drive to a neighbour.
 */
export function localPerMetreOf(travel: { travelTable: Uint16Array; travelSources: Int32Array }, nodeX: Float64Array, nodeZ: Float64Array): Float64Array {
  const { travelTable, travelSources } = travel;
  const out = new Float64Array(TRAVEL_ZONE_COUNT).fill(STREET_SECONDS_PER_METRE);
  if (travelSources.length === 0) return out;
  const side = CHUNKS_PER_SIDE;
  const detour = M.detourFactor.value;
  for (let a = 0; a < TRAVEL_ZONE_COUNT; a++) {
    const from = travelSources[a] ?? NO_NODE;
    if (from === NO_NODE) continue;
    const ax = a % side;
    const az = Math.floor(a / side);
    let seconds = 0;
    let metres = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bx = ax + dx;
        const bz = az + dz;
        if ((dx === 0 && dz === 0) || bx < 0 || bz < 0 || bx >= side || bz >= side) continue;
        const b = bz * side + bx;
        const to = travelSources[b] ?? NO_NODE;
        const t = to === NO_NODE ? NO_ROUTE : (travelTable[a * TRAVEL_ZONE_COUNT + b] ?? NO_ROUTE);
        if (t === NO_ROUTE) continue;
        const ex = (nodeX[to] ?? 0) - (nodeX[from] ?? 0);
        const ez = (nodeZ[to] ?? 0) - (nodeZ[from] ?? 0);
        seconds += t;
        metres += Math.sqrt(ex * ex + ez * ez) * detour;
      }
    }
    if (metres > 0 && seconds / metres > STREET_SECONDS_PER_METRE) out[a] = seconds / metres;
  }
  return out;
}

/**
 * The seconds the split reads for the ride from zone `o` to zone `d`,
 * `metres` along the streets (M6-11), or `NOT_OFFERED`: from a travel zone
 * no bike rides from, or past the table's longest ride. A ride as short as a trip walking is offered to goes its metres at
 * its origin's seconds a metre (`bikePerMetre`), for the reason a short
 * drive does; a longer one reads the travel table's bike row between the
 * zones' travel zones.
 */
export function splitBikeSeconds(s: ModeSplitter, o: number, d: number, metres: number): number {
  const a = s.travelOf[o] ?? 0;
  const perMetre = s.bikePerMetre[a] ?? NOT_OFFERED;
  if (!(perMetre < NOT_OFFERED)) return NOT_OFFERED;
  const b = s.travelOf[d] ?? 0;
  if (a === b || metres < M.longestWalkMetres.value) return metres * perMetre;
  const t = s.travelTable[(TRAVEL_ZONE_COUNT + a) * TRAVEL_ZONE_COUNT + b] ?? NO_ROUTE;
  return t === NO_ROUTE ? NOT_OFFERED : t;
}

/**
 * By travel zone: the seconds a metre of a short ride from it (M6-11), the
 * travel table's rides to the eight travel zones around it over the metres
 * along the streets between their bike sources, so bike lanes and hills
 * there count. Never quicker than the bike's speed on the flat, and a
 * street's with no lane where the table has no ride to a neighbour.
 * Infinity where the zone has no bike source, and everywhere for a table
 * with no bike rows.
 */
export function bikePerMetreOf(travel: { travelTable: Uint16Array; travelSources: Int32Array }, nodeX: Float64Array, nodeZ: Float64Array): Float64Array {
  const { travelTable, travelSources } = travel;
  const Z = TRAVEL_ZONE_COUNT;
  const out = new Float64Array(Z).fill(NOT_OFFERED);
  if (travelSources.length < 2 * Z) return out;
  const side = CHUNKS_PER_SIDE;
  const detour = M.detourFactor.value;
  const fastest = 1 / M.cycling.speed.value;
  const street = streetRidePerMetre();
  for (let a = 0; a < Z; a++) {
    const from = travelSources[Z + a] ?? NO_NODE;
    if (from === NO_NODE) continue;
    const ax = a % side;
    const az = Math.floor(a / side);
    let seconds = 0;
    let metres = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bx = ax + dx;
        const bz = az + dz;
        if ((dx === 0 && dz === 0) || bx < 0 || bz < 0 || bx >= side || bz >= side) continue;
        const b = bz * side + bx;
        const to = travelSources[Z + b] ?? NO_NODE;
        const t = to === NO_NODE ? NO_ROUTE : (travelTable[(Z + a) * Z + b] ?? NO_ROUTE);
        if (t === NO_ROUTE) continue;
        const ex = (nodeX[to] ?? 0) - (nodeX[from] ?? 0);
        const ez = (nodeZ[to] ?? 0) - (nodeZ[from] ?? 0);
        seconds += t;
        metres += Math.sqrt(ex * ex + ez * ez) * detour;
      }
    }
    const pace = metres > 0 ? seconds / metres : street;
    out[a] = pace > fastest ? pace : fastest;
  }
  return out;
}

/** Scratch for `splitPair`'s costs and weights. */
const COST = new Float64Array(MODE_COUNT);
const SCALE = new Float64Array(MODE_COUNT);

/**
 * Fills `out` with the shares by mode, in thousandths, of a trip from zone
 * `o` to zone `d` by a pop of wealth band `band`. Commutes and shopping read
 * the same costs today; the purpose is kept so they can part. Walking is
 * offered by distance alone: the caller asks only for pairs the travel table
 * joins (a commute's `joined`, shopping's nearest destinations). The bus is
 * offered where `busSeconds`, the bus search's perceived seconds for the
 * pair (M6-09), is given, and the bike where the travel table's ride
 * reaches (`splitBikeSeconds`, M6-11): the same shares `splitPairModes`
 * gives the band.
 */
export function splitPair(s: ModeSplitter, o: number, d: number, band: number, out: Uint16Array, busSeconds = NOT_OFFERED): void {
  const W = M.perceivedWeight.values;
  const metres = straightMetres(s.zones, o, d) * M.detourFactor.value;
  const v = M.valueOfTime.values;
  const perDollar = 3600 / (band === 2 ? v.high : band === 1 ? v.medium : v.low);
  const drive = splitDriveSeconds(s, o, d, metres);
  const money = (metres * M.drivingCostPerKm.value) / 1000 + (s.parkPrice[d] ?? 0);
  COST.fill(NOT_OFFERED);
  SCALE.fill(1);
  COST[MODE_DRIVING] = W.drivingCongested * drive + W.parking * (s.parkSeconds[d] ?? 0) + money * perDollar;
  const longest = M.longestWalkMetres.value;
  if (metres < longest) {
    COST[MODE_WALKING] = (W.walking / M.walkingSpeed.value) * metres;
    // The last stretch before the longest walk fades walking out, so its share reaches nothing there without a step.
    const fade = M.walkFadeMetres.value;
    if (fade > 0 && metres > longest - fade) SCALE[MODE_WALKING] = (longest - metres) / fade;
  }
  if (busSeconds < NOT_OFFERED) COST[MODE_BUS] = busSeconds + s.fare * perDollar;
  const bikeSeconds = splitBikeSeconds(s, o, d, metres);
  const bike = bikeScale(bikeSeconds);
  if (bike > 0) {
    COST[MODE_CYCLING] = bikeCost(bikeSeconds);
    SCALE[MODE_CYCLING] = bike;
  }
  splitShares(COST, out, SCALE);
}

/** The perceived seconds of a ride of `seconds` (M6-11, `splitBikeSeconds`): the ride and its ends at the cycling weight. */
export function bikeCost(seconds: number): number {
  const C = M.cycling;
  return C.perceivedWeight.value * (seconds + C.endsSeconds.value);
}

/** Cycling's weight in the split for a ride of `seconds` (M6-11): 1, falling to 0 over the last `rideFadeMetres` of the longest ride, 0 past it or where not offered. */
export function bikeScale(seconds: number): number {
  if (!(seconds < NOT_OFFERED)) return 0;
  const C = M.cycling;
  const metres = seconds * C.speed.value;
  const longest = C.longestRideMetres.value;
  if (metres >= longest) return 0;
  const fade = C.rideFadeMetres.value;
  return fade > 0 && metres > longest - fade ? (longest - metres) / fade : 1;
}

/**
 * `splitPair` for every wealth band at once, driving and walking alone, as
 * the trip table asks it: into `out`, by band, `2 * band` driving's share
 * and `2 * band + 1` walking's, in thousandths. The same shares as
 * `splitPair` gives each band, the same arithmetic in the same order, with
 * the distance, the drive and the walk worked out once for the three.
 */
export function splitPairBands(s: ModeSplitter, o: number, d: number, out: Uint16Array): void {
  const W = M.perceivedWeight.values;
  const metres = straightMetres(s.zones, o, d) * M.detourFactor.value;
  const drive = splitDriveSeconds(s, o, d, metres);
  const money = (metres * M.drivingCostPerKm.value) / 1000 + (s.parkPrice[d] ?? 0);
  const timeCost = W.drivingCongested * drive + W.parking * (s.parkSeconds[d] ?? 0);
  const longest = M.longestWalkMetres.value;
  const fade = M.walkFadeMetres.value;
  const walk = metres < longest ? (W.walking / M.walkingSpeed.value) * metres : NOT_OFFERED;
  const scale = metres < longest && fade > 0 && metres > longest - fade ? (longest - metres) / fade : 1;
  const sharpness = M.sharpness.value;
  const v = M.valueOfTime.values;
  for (let band = 0; band < WEALTH_BANDS; band++) {
    const car = timeCost + money * (3600 / (band === 2 ? v.high : band === 1 ? v.medium : v.low));
    let byCar = SHARE_UNITS;
    let onFoot = 0;
    if (walk !== NOT_OFFERED) {
      // As splitShares weighs two modes, driving's first.
      const cheapest = walk < car ? walk : car;
      let wd: number;
      let ww: number;
      if (cheapest <= 0) {
        wd = car <= 0 ? 1 : 0;
        ww = walk <= 0 ? 1 : 0;
      } else {
        const xd = (car / cheapest - 1) * sharpness;
        const xw = (walk / cheapest - 1) * sharpness;
        wd = 1 / (1 + xd * xd);
        ww = 1 / (1 + xw * xw);
      }
      ww *= scale;
      const total = 0 + wd + ww;
      if (ww > 0) {
        const sd = wd > 0 ? Math.floor((SHARE_UNITS * wd) / total) : 0;
        const sw = Math.floor((SHARE_UNITS * ww) / total);
        // The remainder to the larger, driving on a tie; to walking alone where driving weighs nothing.
        if (wd > 0 && sd >= sw) {
          byCar = SHARE_UNITS - sw;
          onFoot = sw;
        } else {
          byCar = sd;
          onFoot = SHARE_UNITS - sd;
        }
      }
    }
    out[2 * band] = byCar;
    out[2 * band + 1] = onFoot;
  }
}

/**
 * `splitPair` for every wealth band at once with the bus offered too
 * (M6-09), its perceived seconds `busSeconds` before the fare
 * (transit/bus-trips.ts): into `out`, by band, `3 * band` driving's share,
 * `3 * band + 1` walking's and `3 * band + 2` the bus's, in thousandths. The
 * fare, the city's from the job's copy of state (M6-12), is turned into
 * seconds by the band's value of time. With the bus not
 * offered, `splitPairBands`'s shares and none by bus.
 */
export function splitPairBandsWithBus(s: ModeSplitter, o: number, d: number, busSeconds: number, out: Uint16Array): void {
  if (!(busSeconds < NOT_OFFERED)) {
    splitPairBands(s, o, d, PAIR_BANDS);
    for (let band = 0; band < WEALTH_BANDS; band++) {
      out[3 * band] = PAIR_BANDS[2 * band] ?? 0;
      out[3 * band + 1] = PAIR_BANDS[2 * band + 1] ?? 0;
      out[3 * band + 2] = 0;
    }
    return;
  }
  const W = M.perceivedWeight.values;
  const metres = straightMetres(s.zones, o, d) * M.detourFactor.value;
  const drive = splitDriveSeconds(s, o, d, metres);
  const money = (metres * M.drivingCostPerKm.value) / 1000 + (s.parkPrice[d] ?? 0);
  const timeCost = W.drivingCongested * drive + W.parking * (s.parkSeconds[d] ?? 0);
  const longest = M.longestWalkMetres.value;
  const fade = M.walkFadeMetres.value;
  const fare = s.fare;
  const v = M.valueOfTime.values;
  SCALE.fill(1);
  if (metres < longest && fade > 0 && metres > longest - fade) SCALE[MODE_WALKING] = (longest - metres) / fade;
  for (let band = 0; band < WEALTH_BANDS; band++) {
    const perDollar = 3600 / (band === 2 ? v.high : band === 1 ? v.medium : v.low);
    COST.fill(NOT_OFFERED);
    COST[MODE_DRIVING] = timeCost + money * perDollar;
    if (metres < longest) COST[MODE_WALKING] = (W.walking / M.walkingSpeed.value) * metres;
    COST[MODE_BUS] = busSeconds + fare * perDollar;
    splitShares(COST, SHARES, SCALE);
    out[3 * band] = SHARES[MODE_DRIVING] ?? 0;
    out[3 * band + 1] = SHARES[MODE_WALKING] ?? 0;
    out[3 * band + 2] = SHARES[MODE_BUS] ?? 0;
  }
}

/**
 * `splitPair` for every wealth band at once with the bus and the bike
 * offered too (M6-11): into `out`, by band, `MODES.length * band + mode`,
 * in thousandths. `busSeconds` is the bus search's perceived seconds before
 * the fare, `NOT_OFFERED` where it does not reach; the ride is the travel
 * table's (`splitBikeSeconds`). With the bike not offered,
 * `splitPairBandsWithBus`'s shares and none by bike.
 */
export function splitPairModes(s: ModeSplitter, o: number, d: number, busSeconds: number, out: Uint16Array): void {
  const metres = straightMetres(s.zones, o, d) * M.detourFactor.value;
  const bikeSeconds = splitBikeSeconds(s, o, d, metres);
  const bike = bikeScale(bikeSeconds);
  if (!(bike > 0)) {
    splitPairBandsWithBus(s, o, d, busSeconds, BUS_BANDS);
    for (let band = 0; band < WEALTH_BANDS; band++) {
      const at = MODE_COUNT * band;
      out[at + MODE_DRIVING] = BUS_BANDS[3 * band] ?? 0;
      out[at + MODE_WALKING] = BUS_BANDS[3 * band + 1] ?? 0;
      out[at + MODE_BUS] = BUS_BANDS[3 * band + 2] ?? 0;
      out[at + MODE_CYCLING] = 0;
    }
    return;
  }
  const W = M.perceivedWeight.values;
  const drive = splitDriveSeconds(s, o, d, metres);
  const money = (metres * M.drivingCostPerKm.value) / 1000 + (s.parkPrice[d] ?? 0);
  const timeCost = W.drivingCongested * drive + W.parking * (s.parkSeconds[d] ?? 0);
  const longest = M.longestWalkMetres.value;
  const fade = M.walkFadeMetres.value;
  const fare = s.fare;
  const v = M.valueOfTime.values;
  const ride = bikeCost(bikeSeconds);
  SCALE.fill(1);
  if (metres < longest && fade > 0 && metres > longest - fade) SCALE[MODE_WALKING] = (longest - metres) / fade;
  SCALE[MODE_CYCLING] = bike;
  for (let band = 0; band < WEALTH_BANDS; band++) {
    const perDollar = 3600 / (band === 2 ? v.high : band === 1 ? v.medium : v.low);
    COST.fill(NOT_OFFERED);
    COST[MODE_DRIVING] = timeCost + money * perDollar;
    if (metres < longest) COST[MODE_WALKING] = (W.walking / M.walkingSpeed.value) * metres;
    if (busSeconds < NOT_OFFERED) COST[MODE_BUS] = busSeconds + fare * perDollar;
    COST[MODE_CYCLING] = ride;
    splitShares(COST, SHARES, SCALE);
    for (let m = 0; m < MODE_COUNT; m++) out[MODE_COUNT * band + m] = SHARES[m] ?? 0;
  }
}

/** Scratch for `splitPairBandsWithBus` and `splitPairModes`. */
const PAIR_BANDS = new Uint16Array(2 * 3);
const BUS_BANDS = new Uint16Array(3 * 3);
const SHARES = new Uint16Array(MODE_COUNT);

/** The bands a pop's wealth can be in (pops.wealth). */
export const WEALTH_BANDS = 3;

/**
 * The series the statistics history keeps of the split (M6-07): each mode's
 * share of the city's trips a day, commutes and shopping, in whole
 * thousandths, in `MODES` order.
 */
export const MODE_SERIES = ["drivingShare", "busShare", "cyclingShare", "walkingShare"] as const;
export type ModeSeries = (typeof MODE_SERIES)[number];
export type ModeSample = Record<ModeSeries, number>;

/**
 * Each mode's share of the trips in `modeTrips`, the zones' trips by mode
 * (`TrafficState.modeTrips`), every zone's added up, as the history keeps
 * them: whole thousandths, each rounded to the nearest. All 0 before any
 * landing and in a city with no trips.
 */
export function modeSample(modeTrips: Float64Array): ModeSample {
  const M = MODES.length;
  const byMode = new Float64Array(M);
  for (let i = 0; i < modeTrips.length; i++) byMode[i % M] = (byMode[i % M] ?? 0) + (modeTrips[i] ?? 0);
  let all = 0;
  for (let m = 0; m < M; m++) all += byMode[m] ?? 0;
  const share = (m: number): number => (all > 0 ? Math.floor(((byMode[m] ?? 0) * SHARE_UNITS) / all + 0.5) : 0);
  return { drivingShare: share(MODE_DRIVING), busShare: share(MODE_BUS), cyclingShare: share(MODE_CYCLING), walkingShare: share(MODE_WALKING) };
}
