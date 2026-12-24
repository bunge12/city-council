// The daily balance (M5.7-06, PRD "Local first, then trade"): once a game
// day, what the city makes, uses, imports and exports, local supply first.
//
// A pure function of the assignment job's copy of state (trips.ts), run in
// the job's work beside the trip table, so it runs in a worker or inline
// and never in the step. It works by traffic zone, from the people working
// in each zone's buildings, as the trip table does: an empty factory makes
// nothing. The rates a job are `chain.perJob` in traffic.json. A building
// type's place in the chain is `makes` and `takes` in buildings.json: a
// materials plant makes raw materials, a factory takes raw materials and
// makes goods, and shops and mixed buildings take goods.
//
// In this order:
//
// 1. Each zone of factories takes raw materials from the nearest zones of
//    plants by drive, as shopping picks its shops (trips.ts): the nearest
//    `sparse.destinationsPerOrigin` that a road joins it to within
//    `sparse.longestDriveSeconds.freight`, each weighted by what it makes
//    times job matching's weight for the drive (`jobWeight`). A zone's own
//    plants are among them. The need is split by those weights, each share
//    rounded down to a whole thousandth of a load and the largest share,
//    the lower zone id on a tie, taking what the rounding left.
// 2. A zone of plants asked for more than it makes cuts every taker by the
//    same ratio, each cut share rounded down and what that leaves given to
//    its takers in order, so a short maker is taken whole. What a factory still needs is
//    imported, and what a plant has left is exported. A zone whose road
//    reaches no outside connection neither imports nor exports: its need
//    left is unmet and what it has left is unsold. There is no second
//    round: a factory can import while a plant further off exports.
// 3. A zone's factories make goods in proportion to the raw materials they
//    got, local and imported, rounded down. Unmet raw materials make no
//    goods, and the balance does not go back to cut them when shops take
//    fewer goods.
// 4. Each zone of shops takes goods from the nearest zones of factories the
//    same way, the same cut applies, and what is left is imported or
//    exported, or unmet or unsold in a zone that reaches no connection.
//
// Exports and imports have no longest drive, as freight to outside has none
// today. Every figure is a whole number of thousandths of a load, worked
// out in a fixed order with only the arithmetic CLAUDE.md rule 6 allows, so
// every host gives the same bytes. trade-figures.ts has their layout.

import { BUILDING_TYPES } from "../buildings/balance";
import { BUILDING_ALIVE, BUILDING_LANDMARK } from "../buildings/buildings";
import { NONE } from "../roads/network";
import { kindsOf } from "../stats/stats";
import { TRAFFIC_BALANCE } from "./balance";
import { LOAD_UNITS, TRADE_FIGURES, TRADE_FLOWS, type TradeFlow } from "./trade-figures";
import { findShops, nearest, onPiece, peopleWorking, piecesOf, shopZonesOf, travelZonesOf, weighed, zonePiecesOf, type TripsInput, type ZonePieces } from "./trips";
import { NO_ZONE, TRAFFIC_ZONES, type TrafficZones } from "./zones";

/**
 * One thing's loads from makers in the city to takers in it: by link, the
 * maker's zone, the taker's zone and the loads a day in whole thousandths,
 * none of them 0. In the order the balance settles them: by taker zone,
 * then maker zone, both ascending. A zone's own makers are a link from it
 * to itself.
 */
export interface TradeLinks {
  from: Int32Array;
  to: Int32Array;
  loads: Float64Array;
}

/** What the balance gives: each zone's figures, and the city's, laid out as trade-figures.ts says, and the loads between zones that the trip table carries as freight (trips.ts, M5.7-07). */
export interface TradeBalance {
  /** By zone, `TRADE_FIGURES` each (`tradeIndex`). */
  zones: Float64Array;
  /** The city's: every zone's added up. */
  totals: Float64Array;
  /** By thing in `TRADE_GOODS` order: its loads from makers to takers in the city. Each zone's `local` is its links in added up, and its `supplied` its links out. */
  links: TradeLinks[];
}

/** A building type's place in the chain. */
const MAKES_MATERIALS = 1;
const MAKES_GOODS = 2;
const TAKES_GOODS = 3;
const ROLE = Uint8Array.from(BUILDING_TYPES, (t) => (t.makes === "materials" ? MAKES_MATERIALS : t.makes === "goods" ? MAKES_GOODS : t.takes === "goods" ? TAKES_GOODS : 0));

const FLOWS = TRADE_FLOWS.length;
const at = (flow: TradeFlow): number => TRADE_FLOWS.indexOf(flow);
const NEED = at("need");
const MADE = at("made");
const LOCAL = at("local");
const SUPPLIED = at("supplied");
const IMPORTED = at("imported");
const EXPORTED = at("exported");
const UNMET = at("unmet");
const UNSOLD = at("unsold");

/** `x` rounded to the nearest whole number, halves up; `x` is at least 0. */
function round(x: number): number {
  return Math.floor(x + 0.5);
}

/** What one thing's settling reads: the roads, the zones' pieces and drives, and the zones that reach an outside connection. */
interface Reach {
  input: TripsInput;
  zones: TrafficZones;
  zp: ZonePieces;
  travelOf: Int32Array;
  /** By zone: 1 where a road it loads onto reaches an outside connection. */
  outside: Uint8Array;
}

/**
 * Settles one thing: the takers' `need` met by the makers' `made` by zone,
 * both in whole thousandths, local first, then trade. Writes the thing's
 * eight figures of each zone into `out` from `offset` on.
 */
function settle(reach: Reach, made: Float64Array, need: Float64Array, out: Float64Array, offset: number): TradeLinks {
  const B = TRAFFIC_BALANCE;
  const makers: number[] = [];
  for (let z = 0; z < TRAFFIC_ZONES; z++) if ((made[z] ?? 0) > 0) makers.push(z);
  const makerZones = shopZonesOf(makers, reach.travelOf);
  const near = nearest(B.sparse.longestDriveSeconds.values.freight, B.sparse.destinationsPerOrigin.value);

  // Each taker's need split over its nearest makers, in taker order.
  const pairTaker: number[] = [];
  const pairMaker: number[] = [];
  const pairAsk: number[] = [];
  const asked = new Float64Array(TRAFFIC_ZONES);
  for (let o = 0; o < TRAFFIC_ZONES && makers.length > 0; o++) {
    const want = need[o] ?? 0;
    if (want <= 0) continue;
    findShops(reach.input, reach.zones, reach.zp, reach.travelOf, o, makerZones, null, near);
    const { dest, weight } = weighed(near, made);
    let total = 0;
    for (const w of weight) total += w;
    if (!(total > 0)) continue;
    const first = pairAsk.length;
    let given = 0;
    let largest = -1;
    for (let i = 0; i < dest.length; i++) {
      const share = Math.floor((want * (weight[i] ?? 0)) / total);
      pairTaker.push(o);
      pairMaker.push(dest[i] ?? 0);
      pairAsk.push(share);
      given += share;
      // `dest` ascends, so the first of equal shares is the lower zone id.
      if (largest < 0 || share > (pairAsk[largest] ?? 0)) largest = pairAsk.length - 1;
    }
    pairAsk[largest] = (pairAsk[largest] ?? 0) + (want - given);
    for (let k = first; k < pairAsk.length; k++) asked[pairMaker[k] ?? 0] = (asked[pairMaker[k] ?? 0] ?? 0) + (pairAsk[k] ?? 0);
  }

  // A maker asked for more than it makes cuts every taker by the same ratio,
  // rounded down; what the rounding left goes to its takers in pair order,
  // each up to what it asked, so a maker that is short is taken whole.
  const pairGot = new Float64Array(pairAsk.length);
  const left = new Float64Array(TRAFFIC_ZONES);
  for (let z = 0; z < TRAFFIC_ZONES; z++) if ((asked[z] ?? 0) > (made[z] ?? 0)) left[z] = made[z] ?? 0;
  for (let k = 0; k < pairAsk.length; k++) {
    const m = pairMaker[k] ?? 0;
    const ask = pairAsk[k] ?? 0;
    const has = made[m] ?? 0;
    const wanted = asked[m] ?? 0;
    const got = wanted > has ? Math.floor((ask * has) / wanted) : ask;
    pairGot[k] = got;
    if (wanted > has) left[m] = (left[m] ?? 0) - got;
  }
  for (let k = 0; k < pairAsk.length; k++) {
    const m = pairMaker[k] ?? 0;
    const rest = left[m] ?? 0;
    if (rest <= 0) continue;
    const room = (pairAsk[k] ?? 0) - (pairGot[k] ?? 0);
    const more = room < rest ? room : rest;
    pairGot[k] = (pairGot[k] ?? 0) + more;
    left[m] = rest - more;
  }
  const linkFrom: number[] = [];
  const linkTo: number[] = [];
  const linkLoads: number[] = [];
  for (let k = 0; k < pairAsk.length; k++) {
    const m = pairMaker[k] ?? 0;
    const got = pairGot[k] ?? 0;
    if (got > 0) {
      linkFrom.push(m);
      linkTo.push(pairTaker[k] ?? 0);
      linkLoads.push(got);
    }
    const t = offset + (pairTaker[k] ?? 0) * TRADE_FIGURES;
    out[t + LOCAL] = (out[t + LOCAL] ?? 0) + got;
    const s = offset + m * TRADE_FIGURES;
    out[s + SUPPLIED] = (out[s + SUPPLIED] ?? 0) + got;
  }

  // What is left is trade, or unmet and unsold where no road leads out.
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    const f = offset + z * TRADE_FIGURES;
    const want = need[z] ?? 0;
    const has = made[z] ?? 0;
    out[f + NEED] = want;
    out[f + MADE] = has;
    const short = want - (out[f + LOCAL] ?? 0);
    const left = has - (out[f + SUPPLIED] ?? 0);
    if (reach.outside[z] === 1) {
      out[f + IMPORTED] = short;
      out[f + EXPORTED] = left;
    } else {
      out[f + UNMET] = short;
      out[f + UNSOLD] = left;
    }
  }
  return { from: Int32Array.from(linkFrom), to: Int32Array.from(linkTo), loads: Float64Array.from(linkLoads) };
}

/**
 * The day's balance for the city `input` was copied from, whose traffic
 * zones are `zones`. A pure function of them, which it does not change: the
 * same input gives the same bytes on every host.
 */
export function tradeOf(input: TripsInput, zones: TrafficZones): TradeBalance {
  const rates = TRAFFIC_BALANCE.chain.perJob.values;
  const nodePiece = piecesOf(input);
  const zp = zonePiecesOf(zones, nodePiece);
  const travelOf = travelZonesOf(zones, input.nodeX, input.nodeZ);

  // A zone reaches the outside where a piece of road it loads onto holds an outside connection.
  const connectionPieces = Int32Array.from(input.connections, (n) => nodePiece[n] ?? NONE);
  const outside = new Uint8Array(TRAFFIC_ZONES);
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    if ((zp.first[z] ?? 0) === (zp.first[z + 1] ?? 0)) continue;
    for (const piece of connectionPieces) {
      if (piece !== NONE && onPiece(zp, z, piece)) {
        outside[z] = 1;
        break;
      }
    }
  }

  // People working by zone at plants, factories and shops, in building id order.
  const { working } = peopleWorking(input);
  const { buildingFlags, buildingType } = input;
  const plantJobs = new Float64Array(TRAFFIC_ZONES);
  const factoryJobs = new Float64Array(TRAFFIC_ZONES);
  const shopJobs = new Float64Array(TRAFFIC_ZONES);
  for (let id = 0; id < buildingFlags.length; id++) {
    if (((buildingFlags[id] ?? 0) & (BUILDING_ALIVE | BUILDING_LANDMARK)) !== BUILDING_ALIVE) continue;
    const people = working[id] ?? 0;
    const zone = zones.buildingZone[id] ?? NO_ZONE;
    if (people === 0 || zone === NO_ZONE) continue;
    const role = ROLE[buildingType[id] ?? 0] ?? 0;
    if (role === MAKES_MATERIALS) plantJobs[zone] = (plantJobs[zone] ?? 0) + people;
    else if (role === MAKES_GOODS) factoryJobs[zone] = (factoryJobs[zone] ?? 0) + people;
    // A mixed building's office workers, at density 3, take no goods: only its shop jobs, as the tax counts them.
    else if (role === TAKES_GOODS) shopJobs[zone] = (shopJobs[zone] ?? 0) + (kindsOf(buildingType[id] ?? 0, people)?.commercial ?? 0);
  }
  // A plain loop: `Float64Array.from` with a map function walks an iterator, and this runs four times a day over every zone of the map.
  const thousandths = (jobs: Float64Array, rate: number): Float64Array => {
    const out = new Float64Array(jobs.length);
    for (let z = 0; z < jobs.length; z++) out[z] = round((jobs[z] ?? 0) * rate * LOAD_UNITS);
    return out;
  };

  const reach: Reach = { input, zones, zp, travelOf, outside };
  const figures = new Float64Array(TRAFFIC_ZONES * TRADE_FIGURES);
  // Raw materials first: the goods a factory makes follow what it got.
  const materialsNeed = thousandths(factoryJobs, rates.factoryTakes);
  const materials = settle(reach, thousandths(plantJobs, rates.plantMakes), materialsNeed, figures, 0);
  const goodsFull = thousandths(factoryJobs, rates.factoryMakes);
  const goodsMade = new Float64Array(TRAFFIC_ZONES);
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    const want = materialsNeed[z] ?? 0;
    const full = goodsFull[z] ?? 0;
    const f = z * TRADE_FIGURES;
    const got = (figures[f + LOCAL] ?? 0) + (figures[f + IMPORTED] ?? 0);
    // Whole thousandths times whole thousandths stay exact, so a factory that got all it needs makes all it can.
    goodsMade[z] = want > 0 ? Math.floor((full * got) / want) : full;
  }
  const goods = settle(reach, goodsMade, thousandths(shopJobs, rates.shopTakes), figures, FLOWS);

  const totals = new Float64Array(TRADE_FIGURES);
  for (let z = 0; z < TRAFFIC_ZONES; z++) for (let i = 0; i < TRADE_FIGURES; i++) totals[i] = (totals[i] ?? 0) + (figures[z * TRADE_FIGURES + i] ?? 0);
  return { zones: figures, totals, links: [materials, goods] };
}
