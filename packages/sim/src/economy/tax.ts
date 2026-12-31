// The tax sweep and property tax (M4-05, PRD "M4 Economy").
//
// Homes pay a yearly property tax on their value, a day at a time. Once a
// game day the TAX system visits each building, a slice a tick, as the
// vacancy check does (buildings/vacancy.ts): tick k of the day visits the
// ids that leave k over `ticksPerDay`, in id order. The visits follow from
// the tick alone, so every machine visits the same buildings on the same
// tick, a save mid-day carries on where it stopped, and no tick pays for
// more than its slice of the city.
//
// On its visit a building pays that day's share of its yearly tax, with the
// exact daily share of M4-02 (`dailyShare`), read from its value and the
// rate as they are that day. Land value is derived and moves when a factory
// goes up or the centre moves, so the visit reads it fresh and no running
// sum of property value has to be rebuilt.
//
// Residential tax is the residential rate, from state (M4-02; the command
// that sets it is M4-07), times the building's value (economy/value.ts), on
// the share of its floor space that is homes: all of a house or a tower,
// part of a mixed building. A building pays only while people live in it,
// read from who lives there on the visit, not from the vacancy check's
// flag: the tax sweep visits each id on the same tick as the vacancy check
// and runs before it, so a home people moved back into still carries
// yesterday's BUILDING_VACANT and would miss a day. A vacant building has
// nobody in it and pays nothing; an abandoned one offers no room and pays
// nothing either, and neither does a workplace.
//
// Business tax (M4-06) is charged on the same visit, so the cost of
// finding each building is paid once. Business tax follows activity (M5-16,
// #480), read from what the last assignment job left in state for the
// building's traffic zone, so the visit makes no pass of its own:
//
// - A shop pays the commercial rate on its sales: its share of the city's
//   shopping trips times the residents' spending. The residents' spending
//   is what M4 had their spending power keep busy, `spendingPower` times
//   `shopJobsPerSpending` shop jobs at `salesPerJob` each, read from the
//   running totals. The trips are whole zones' (traffic/trips.ts): each
//   zone's shops receive their share of every origin's shopping, by the
//   people working there, so each shop takes its zone's trips times its
//   shop jobs filled over the zone's shop jobs filled when the job landed
//   (`shopJobsByZone`): a mixed building's office jobs take no share. Shop
//   jobs filled since then share the zone's trips at the next landing, so
//   until then a zone that grew sells a little over its share. Its share is that over all the shopping trips the city's homes
//   make, those with no shop in reach and no road included, so spending that
//   finds no shop is lost. A shop job sells at most `salesPerJob`, as in M4,
//   so a town with too few shops does not have them sell all its spending:
//   the rest is spent elsewhere, and the commercial bar asks for shops. A
//   shop no trips reach pays nothing.
// - An office pays the office rate on its output, its office jobs filled
//   times `outputPerJob.office`, as in M4.
// - A factory pays the industrial rate on its output, its jobs filled times
//   `outputPerJob.industrial`, cut by its zone's freight delay: the
//   freight's time on its routes over their free-flow time. Up to
//   `freightDelayThreshold` in economy.json nothing is cut; past it the
//   output is the threshold over the delay, so freight twice as slow as the
//   threshold ships half. A materials plant pays the same way.
//
// The daily balance (M5.7-06, traffic/trade.ts) cuts what the chain earns
// (M5.7-14, PRD "What it does to money and demand"), read by traffic zone
// from the last balance in state:
//
// - A factory's output is cut by `importCut.factory` times the share of its
//   zone's raw materials that came from outside the city, and a shop's
//   sales, a mixed building's included, by `importCut.shop` times the share
//   of its zone's goods that did. A need nothing met, in a zone whose road
//   reaches no outside connection, counts as imported, so cutting the road
//   to the outside never raises what a building earns. A plant takes
//   nothing in and is not cut.
// - Exports earn what output earns. A factory or a plant whose road reaches
//   an outside connection, read on the visit, sells all it makes: what the
//   city does not take leaves by the connection. One whose road reaches
//   none earns only on the share of what its zone made that takers in the
//   city took, and what nothing took earns nothing, so a factory cut off
//   earns on what local shops take, from the visit after the cut. Before any
//   balance landed, and where the balance has nothing made in its zone, a
//   building that grew since, it earns nothing while cut off, as a factory
//   did before M5.7.
//
// A workplace nobody works in pays nothing. A mixed building pays the
// residential and commercial rates (M4.md): the commercial rate on its
// shops' sales and its offices' output. The rates stay as M4 set them.
//
// Each line's yearly figure is charged with its own exact daily share, so a
// year of visits adds up to the yearly figure on every line. Only add,
// multiply, divide and floor, in one fixed order, so every host agrees
// (rule 6).

import { TIME_BALANCE, yearDays } from "../calendar";
import { BUILDINGS_BALANCE, BUILDING_TYPES, type BuildingType } from "../buildings/balance";
import { BUILDING_ABANDONED, BUILDING_ALIVE, BUILDING_LANDMARK } from "../buildings/buildings";
import { jobsByKind, lotJobs, type JobsByKind } from "../buildings/jobs";
import { DEMAND_BALANCE } from "../demand/balance";
import { spendingPower } from "../demand/demand";
import { zoneFreightDelay, type TrafficState } from "../traffic/traffic";
import { NO_ZONE, TRAFFIC_ZONES, buildingTrafficZone, trafficZoneAt } from "../traffic/zones";
import { tradeIndex, type TradeGood } from "../traffic/trade-figures";
import { NO_BUILDING, buildingChunks, lotCentres } from "../buildings/where";
import { buildingValues } from "../landvalue/land-value";
import { roadReaches } from "../pops/room";
import { popIndexOf } from "../pops/where";
import { outsideReachByNode } from "../roads/outside";
import type { SimState } from "../state";
import { kindsOf, type StatTotals } from "../stats/stats";
import type { System } from "../step";
import { ECONOMY, ECONOMY_SLIDERS } from "./balance";
import { TAX_LINES, dailyShare, moveMoney } from "./budget";
import { homesAndValue, type HomesAndValue } from "./value";

/** Each rate's place in `BudgetState.taxRates`. */
const RESIDENTIAL = ECONOMY_SLIDERS.indexOf("residential");
const COMMERCIAL = ECONOMY_SLIDERS.indexOf("commercial");
const OFFICE = ECONOMY_SLIDERS.indexOf("office");
const INDUSTRIAL = ECONOMY_SLIDERS.indexOf("industrial");

/** A building's yearly tax by line, whole dollars, in `ECONOMY_SLIDERS` order: residential, commercial, office, industrial. */
export type TaxByLine = [number, number, number, number];

/** A building's jobs filled by kind, the base its business tax follows. */
export interface JobsFilled {
  commercial: number;
  office: number;
  industrial: number;
}

/** What the business tax reads beside a building's jobs filled: the rates, and what its shops sell and its freight's delay leaves its factory. */
export interface BusinessTaxTerms {
  /** The four tax rates, in `ECONOMY_SLIDERS` order (`BudgetState.taxRates`). */
  rates: ArrayLike<number>;
  /** The residents' spending, whole dollars a year (`residentsSpending`): the city's. */
  spending: number;
  /** Sales a year for each shop job filled in the building (`shopSalesPerJob`), from its zone's shopping trips. */
  salesPerJob: number;
  /** The share of its output a factory's freight delay leaves it, from 0 to 1 (`freightOutputShare`). */
  freightShare: number;
  /** Whether the building's road reaches an outside connection, which a factory or plant needs to pay where the balance does not say what it sold. */
  reachesOutside: boolean;
  /** Of the raw materials its zone's factories needed, the share from outside the city, from 0 to 1 (`outsideShare`). 0 for a plant. */
  materialsShare: number;
  /** Of the goods its zone's shops needed, the share from outside the city, from 0 to 1 (`outsideShare`). */
  goodsShare: number;
  /** Of what a factory or plant's zone made, the share that was taken, from 0 to 1 (`soldShare`). */
  soldShare: number;
}

/**
 * The yearly residential tax, in whole dollars, of a building of `type`
 * with room for `residents` and `jobs` jobs, on land of value `landValue`,
 * at `rate`: the rate times its value, on the share of its floor space that
 * is homes. 0 for a building with no homes.
 */
export function residentialTaxOf(type: Pick<BuildingType, "zone" | "density">, residents: number, jobs: number, landValue: number, rate: number): number {
  return residentialTaxOfKinds(jobsByKind(type, jobs), residents, landValue, rate);
}

const space: HomesAndValue = { homes: 0, total: 0, value: 0 };

/** `residentialTaxOf` with the building's jobs already split by kind, making no object, for the sweep (issue #454). */
function residentialTaxOfKinds(byKind: Readonly<JobsByKind>, residents: number, landValue: number, rate: number): number {
  homesAndValue(byKind, residents, landValue, space);
  if (space.homes <= 0 || space.total <= 0) return 0;
  return Math.max(0, Math.floor(((space.value * space.homes) / space.total) * rate));
}

/**
 * The residents' spending, whole dollars a year, from the running totals:
 * the shop jobs their spending power keeps busy (M3-06) at `salesPerJob`
 * each, what M4 had the city's shops sell once there were enough of them.
 * Shared out among the shops by the shopping trips they receive (#480).
 */
export function residentsSpending(totals: StatTotals): number {
  return spendingPower(totals) * DEMAND_BALANCE.shopJobsPerSpending * ECONOMY.business.salesPerJob;
}

/**
 * Sales a year for each shop job filled in traffic zone `zone` (#480): the
 * zone's share of the city's shopping trips, from the last assignment job,
 * times `spending`, over the zone's shop jobs filled when that job landed,
 * and at most `salesPerJob`, what a shop job sold in M4: a few shops cannot
 * sell a whole town's spending. 0 for a zone no shopping reaches, and
 * before any job landed.
 */
export function shopSalesPerJob(traffic: Readonly<TrafficState>, zone: number, spending: number): number {
  if (zone === NO_ZONE || traffic.shopTripsMade <= 0) return 0;
  const trips = traffic.shopTrips[zone] ?? 0;
  const workers = traffic.shopWorkers[zone] ?? 0;
  if (trips <= 0 || workers <= 0) return 0;
  const perJob = (spending * trips) / traffic.shopTripsMade / workers;
  const most = ECONOMY.business.salesPerJob;
  return perJob < most ? perJob : most;
}

/** By building type: 1 where its job mix gives shops a share, so some of its jobs are shops' (`jobsByKind`). */
let shopTypes = new Uint8Array(0);
let shopTypesMix: unknown = null;

function typesWithShops(): Uint8Array {
  // Made again when the job mix is replaced whole, as `kindsOf` does.
  if (shopTypesMix !== BUILDINGS_BALANCE.jobMix) {
    shopTypes = Uint8Array.from(BUILDING_TYPES, (t) => ((BUILDINGS_BALANCE.jobMix[t.zone]?.[t.density - 1]?.commercial ?? 0) > 0 ? 1 : 0));
    shopTypesMix = BUILDINGS_BALANCE.jobMix;
  }
  return shopTypes;
}

/**
 * By traffic zone: the shop jobs filled in it now, the commercial part of
 * each live building's jobs filled, as the tax visit multiplies its sales
 * by. Counted from state on the assignment's land tick (#480), so it agrees
 * with the shops the visits that day read, but for jobs filled since.
 */
export function shopJobsByZone(state: SimState): Float64Array {
  const out = new Float64Array(TRAFFIC_ZONES);
  const b = state.buildings;
  const { filled } = popIndexOf(state);
  const where = lotsWhere(state);
  const shops = typesWithShops();
  for (let id = 0; id < b.flags.length; id++) {
    const people = filled[id] ?? 0;
    // A type whose job mix has no shops has none however many jobs it fills: this runs on the landing's last tick (#1049).
    if (people <= 0 || shops[b.type[id] ?? 0] !== 1 || !mayPay(b.flags[id] ?? 0)) continue;
    const shop = kindsOf(b.type[id] ?? 0, people)?.commercial ?? 0;
    if (shop <= 0) continue;
    const zone = zoneOfLot(where, id);
    if (zone !== NO_ZONE) out[zone] = (out[zone] ?? 0) + shop;
  }
  return out;
}

/**
 * Of thing `good` that the buildings of traffic zone `zone` needed in the
 * last daily balance, the share that came from outside the city: imported,
 * or unmet in a zone whose road reaches no outside connection, which costs
 * what an import costs (M5.7-14). 0 for a zone that needed none, and before
 * any balance landed.
 */
export function outsideShare(traffic: Readonly<TrafficState>, zone: number, good: TradeGood): number {
  if (zone === NO_ZONE || traffic.trade.length === 0) return 0;
  const need = traffic.trade[tradeIndex(zone, good, "need")] ?? 0;
  if (!(need > 0)) return 0;
  const outside = (traffic.trade[tradeIndex(zone, good, "imported")] ?? 0) + (traffic.trade[tradeIndex(zone, good, "unmet")] ?? 0);
  return outside >= need ? 1 : outside / need;
}

/**
 * The share of what a building making thing `good` in traffic zone `zone`
 * sells (M5.7-14): all of it while its road reaches an outside connection
 * (`reachesOutside`), since what the city does not take is exported, and
 * otherwise the share of what the zone made in the last daily balance that
 * takers in the city took. 0 for a building cut off where the balance has
 * nothing made in its zone, and before any balance landed.
 */
export function soldShare(traffic: Readonly<TrafficState>, zone: number, good: TradeGood, reachesOutside: boolean): number {
  if (reachesOutside) return 1;
  if (zone === NO_ZONE || traffic.trade.length === 0) return 0;
  const made = traffic.trade[tradeIndex(zone, good, "made")] ?? 0;
  if (!(made > 0)) return 0;
  const supplied = traffic.trade[tradeIndex(zone, good, "supplied")] ?? 0;
  return supplied >= made ? 1 : supplied <= 0 ? 0 : supplied / made;
}

/** The share of its output a factory makes with freight `delay` times as slow as at free flow: all of it up to `freightDelayThreshold`, then the threshold over the delay. */
export function freightOutputShare(delay: number): number {
  const threshold = ECONOMY.business.freightDelayThreshold;
  return delay <= threshold ? 1 : threshold / delay;
}

/** Where the buildings' lots are, as the building index files them: read once a sweep, so a visit makes no object. */
export interface LotsWhere {
  x: ArrayLike<number>;
  z: ArrayLike<number>;
  chunk: ArrayLike<number>;
}

/** The lots as `state`'s building index files them now. */
export function lotsWhere(state: SimState): LotsWhere {
  const { x, z } = lotCentres(state);
  return { x, z, chunk: buildingChunks(state) };
}

/** Building `id`'s traffic zone, as the trips file it: the zone its lot's centre is in, or NO_ZONE where its lot is not there. */
function zoneOfLot(where: LotsWhere, id: number): number {
  if ((where.chunk[id] ?? NO_BUILDING) === NO_BUILDING) return NO_ZONE;
  return trafficZoneAt(where.x[id] ?? 0, where.z[id] ?? 0);
}

/**
 * Building `id`'s freight delay (#485): its traffic zone's, as the business
 * tax cuts its factory output by. 1 where its lot is not filed, its zone
 * ships nothing, or no job has routed it. A client reads it from its copy,
 * whose traffic figures the deltas carry.
 */
export function buildingFreightDelay(state: SimState, id: number): number {
  const zone = buildingTrafficZone(state, id);
  return zone === NO_ZONE ? 1 : zoneFreightDelay(state.traffic, zone);
}

/**
 * Sets the activity terms for live building `id` from its traffic zone's
 * figures, for its jobs `filled`: its shops' sales a job and the share of
 * their goods imported, and its factory's or plant's freight share, the
 * share of its raw materials imported and the share of what it made that
 * sold. `terms.reachesOutside` is read as set. Only what the jobs need is
 * looked up.
 */
export function setActivityTerms(state: SimState, id: number, filled: Readonly<JobsFilled>, terms: BusinessTaxTerms, where: LotsWhere): void {
  terms.salesPerJob = 0;
  terms.freightShare = 1;
  terms.goodsShare = 0;
  terms.materialsShare = 0;
  terms.soldShare = terms.reachesOutside ? 1 : 0;
  if (filled.commercial <= 0 && filled.industrial <= 0) return;
  const zone = zoneOfLot(where, id);
  if (filled.commercial > 0) {
    terms.salesPerJob = shopSalesPerJob(state.traffic, zone, terms.spending);
    terms.goodsShare = outsideShare(state.traffic, zone, "goods");
  }
  if (filled.industrial > 0 && zone !== NO_ZONE) {
    terms.freightShare = freightOutputShare(zoneFreightDelay(state.traffic, zone));
    const plant = BUILDING_TYPES[state.buildings.type[id] ?? 0]?.makes === "materials";
    terms.soldShare = soldShare(state.traffic, zone, plant ? "materials" : "goods", terms.reachesOutside);
    if (!plant) terms.materialsShare = outsideShare(state.traffic, zone, "materials");
  }
}

/**
 * The yearly business tax, in whole dollars, of a building of `type` with
 * `filled` jobs filled, into `out` at the commercial, office and industrial
 * places; the residential place is left alone. A shop pays the commercial
 * rate on its sales, cut on the goods it imports, an office the office rate
 * on its output, and a factory or plant the industrial rate on its output,
 * cut by its freight's delay and on what it did not sell, and a factory on
 * the raw materials it imports (M5.7-14). A mixed building pays the
 * commercial rate on all of it, onto the commercial line. Without
 * `imports`, nothing is cut for imports: what the building would pay if
 * its zone's needs were all met in the city.
 */
export function businessTaxOf(type: Pick<BuildingType, "zone" | "makes">, filled: JobsFilled, terms: BusinessTaxTerms, out: TaxByLine = [0, 0, 0, 0], imports = true): TaxByLine {
  const b = ECONOMY.business;
  const shopCut = imports ? 1 - b.importCut.shop * terms.goodsShare : 1;
  const factoryCut = imports && type.makes !== "materials" ? 1 - b.importCut.factory * terms.materialsShare : 1;
  const sales = filled.commercial * terms.salesPerJob * shopCut;
  const officeOutput = filled.office * b.outputPerJob.office;
  const factoryOutput = filled.industrial > 0 ? filled.industrial * b.outputPerJob.industrial * terms.freightShare * terms.soldShare * factoryCut : 0;
  const rates = terms.rates;
  if (type.zone === "mixed") {
    out[COMMERCIAL] = Math.floor((sales + officeOutput + factoryOutput) * (rates[COMMERCIAL] ?? 0));
    out[OFFICE] = 0;
    out[INDUSTRIAL] = 0;
  } else {
    out[COMMERCIAL] = Math.floor(sales * (rates[COMMERCIAL] ?? 0));
    out[OFFICE] = Math.floor(officeOutput * (rates[OFFICE] ?? 0));
    out[INDUSTRIAL] = Math.floor(factoryOutput * (rates[INDUSTRIAL] ?? 0));
  }
  return out;
}

/** Whether building `flags` may pay: standing, not abandoned and not a landmark, which the city owns (M4-13). Who lives or works in it is the sweep's question. */
export function mayPay(flags: number): boolean {
  return (flags & BUILDING_ALIVE) !== 0 && (flags & (BUILDING_ABANDONED | BUILDING_LANDMARK)) === 0;
}

const NO_JOBS: JobsFilled = { commercial: 0, office: 0, industrial: 0 };

/** The jobs filled in building `id`: the sim's pop index, or the counts a client's copy keeps (M3-05). */
export type JobsFilledIn = (id: number) => number;

/**
 * What building `id` pays a year, by line, in whole dollars, at the city's
 * rates and the land value at its lot today: residential tax while people
 * live in it, and business tax on the jobs filled there today. All zero for
 * a free id or an abandoned building. For the hover readout and the budget
 * overlay (M4-18). The residential place does not ask whether anyone lives
 * there today, so a vacant home shows what it would pay: the sweep asks.
 * `jobsFilled` gives the jobs filled; a client's copy holds no pop rows, so
 * it passes the counts its mirror keeps (M4-16). Given `livedIn`, the people
 * living in each building, a home nobody lives in pays no residential tax,
 * as the sweep charges it: the hover readout passes it, so a vacant home
 * does not read as income the city gets.
 */
export function buildingTaxByLine(state: SimState, id: number, out: TaxByLine = [0, 0, 0, 0], jobsFilled?: JobsFilledIn, livedIn?: JobsFilledIn): TaxByLine {
  out.fill(0);
  const b = state.buildings;
  if (!mayPay(b.flags[id] ?? 0)) return out;
  const type = BUILDING_TYPES[b.type[id] ?? 0];
  if (!type) return out;
  const rates = state.budget.taxRates;
  const filled = jobsFilled ? jobsFilled(id) : (popIndexOf(state).filled[id] ?? 0);
  if (filled > 0) {
    const kinds = kindsOf(b.type[id] ?? 0, filled) ?? NO_JOBS;
    const terms = buildingTerms(state, id);
    setActivityTerms(state, id, kinds, terms, lotsWhere(state));
    businessTaxOf(type, kinds, terms, out);
  }
  if ((b.residents[id] ?? 0) > 0 && (livedIn === undefined || livedIn(id) > 0)) {
    const land = buildingValues(state, [id])[0] ?? 0;
    out[RESIDENTIAL] = residentialTaxOf(type, b.residents[id] ?? 0, lotJobs(b, id), land, rates[RESIDENTIAL] ?? 0);
  }
  return out;
}

/** The business tax terms of building `id` as the readout reads them: the city's rates and spending, and whether its road reaches outside. The activity terms are set by `setActivityTerms`. */
function buildingTerms(state: SimState, id: number): BusinessTaxTerms {
  return {
    rates: state.budget.taxRates,
    spending: residentsSpending(state.stats.totals),
    salesPerJob: 0,
    freightShare: 1,
    reachesOutside: roadReaches(state, outsideReachByNode(state), id),
    materialsShare: 0,
    goodsShare: 0,
    soldShare: 0,
  };
}

/**
 * What the imports take from building `id`'s tax a year, whole dollars
 * (M5.7-14): its business tax if its zone's raw materials and goods were
 * all met in the city, less what it pays. 0 for a building that takes
 * nothing from the chain or whose zone imports nothing, and before any
 * balance landed. `jobsFilled` as `buildingTaxByLine`'s. For the hover
 * readout.
 */
export function buildingImportCut(state: SimState, id: number, jobsFilled?: JobsFilledIn): number {
  const b = state.buildings;
  if (!mayPay(b.flags[id] ?? 0) || state.traffic.trade.length === 0) return 0;
  const type = BUILDING_TYPES[b.type[id] ?? 0];
  if (!type?.takes) return 0;
  const filled = jobsFilled ? jobsFilled(id) : (popIndexOf(state).filled[id] ?? 0);
  if (filled <= 0) return 0;
  const kinds = kindsOf(b.type[id] ?? 0, filled) ?? NO_JOBS;
  const terms = buildingTerms(state, id);
  setActivityTerms(state, id, kinds, terms, lotsWhere(state));
  if (terms.goodsShare === 0 && terms.materialsShare === 0) return 0;
  const paid = businessTaxOf(type, kinds, terms, [0, 0, 0, 0]);
  const whole = businessTaxOf(type, kinds, terms, [0, 0, 0, 0], false);
  const took = whole[1] + whole[2] + whole[3] - (paid[1] + paid[2] + paid[3]);
  return took > 0 ? took : 0;
}

/** What building `id` pays a year in tax on every line together, in whole dollars (`buildingTaxByLine`). */
export function buildingTaxPerYear(state: SimState, id: number, jobsFilled?: JobsFilledIn, livedIn?: JobsFilledIn): number {
  const by = buildingTaxByLine(state, id, [0, 0, 0, 0], jobsFilled, livedIn);
  return by[0] + by[1] + by[2] + by[3];
}

/**
 * What live building `id` of `type` is charged a year, by line, into
 * `out`, as the sweep charges it on a visit: business tax on its `workers`
 * jobs filled, and residential tax at land value `land` when people live
 * in it, or none when `land` is null. `terms.rates` and `terms.spending`
 * are read as given; `terms.reachesOutside` is set from `reach`, and the
 * sales and freight share from the building's traffic zone. For the sweep
 * and the budget overlay (M4-18), so the two never disagree. `where` is
 * `lotsWhere(state)`, read once by the caller.
 */
export function yearlyTaxDue(
  state: SimState,
  id: number,
  type: BuildingType,
  workers: number,
  land: number | null,
  terms: BusinessTaxTerms,
  reach: Uint8Array,
  where: LotsWhere,
  out: TaxByLine,
): TaxByLine {
  const b = state.buildings;
  out.fill(0);
  if (workers > 0) {
    const kinds = kindsOf(b.type[id] ?? 0, workers) ?? NO_JOBS;
    terms.reachesOutside = roadReaches(state, reach, id);
    setActivityTerms(state, id, kinds, terms, where);
    businessTaxOf(type, kinds, terms, out);
  }
  // The split of its jobs by kind from the cache stats keeps, so the visit makes no object (issue #454).
  if (land !== null) out[RESIDENTIAL] = residentialTaxOfKinds(kindsOf(b.type[id] ?? 0, lotJobs(b, id)) ?? NO_JOBS, b.residents[id] ?? 0, land, terms.rates[RESIDENTIAL] ?? 0);
  return out;
}

/** The ids of the slice a tick pays, and their land values: reused across ticks. Derived scratch, never state. */
const slice: number[] = [];
const homes: number[] = [];
let landValues = new Float64Array(0);
const yearly: TaxByLine = [0, 0, 0, 0];
const due: TaxByLine = [0, 0, 0, 0];
const sweepTerms: BusinessTaxTerms = { rates: [], spending: 0, salesPerJob: 0, freightShare: 1, reachesOutside: false, materialsShare: 0, goodsShare: 0, soldShare: 0 };

/**
 * The tax system's work for one tick: each building of the day's slice
 * pays the day's share of its yearly tax, line by line: residential tax if
 * people live in it, business tax if people work in it. A visit makes no
 * object: a young-generation collection starts on an allocation, and one set
 * off inside the sweep's tick took 2 ms, twice the sweep's share (issue #454).
 */
export function collectTax(state: SimState): void {
  const perDay = TIME_BALANCE.ticksPerDay;
  const b = state.buildings;
  const { flags, residents } = b;
  const index = popIndexOf(state);
  const { people, filled } = index;
  slice.length = 0;
  homes.length = 0;
  for (let id = state.tick % perDay; id < flags.length; id += perDay) {
    if (!mayPay(flags[id] ?? 0)) continue;
    const home = (residents[id] ?? 0) > 0 && (people[id] ?? 0) > 0;
    if (!home && (filled[id] ?? 0) <= 0) continue;
    slice.push(id);
    if (home) homes.push(id);
  }
  if (slice.length === 0) return;
  if (landValues.length < homes.length) landValues = new Float64Array(Math.max(homes.length, landValues.length * 2));
  const land = homes.length > 0 ? buildingValues(state, homes, landValues) : landValues;
  const rates = state.budget.taxRates;
  const day = Math.floor(state.tick / perDay) % yearDays();
  const reach = outsideReachByNode(state);
  const where = lotsWhere(state);
  sweepTerms.rates = rates;
  sweepTerms.spending = residentsSpending(state.stats.totals);
  const terms = sweepTerms;
  due.fill(0);
  let h = 0;
  for (let i = 0; i < slice.length; i++) {
    const id = slice[i] as number;
    const type = BUILDING_TYPES[b.type[id] ?? 0];
    const isHome = homes[h] === id;
    if (!type) {
      if (isHome) h++;
      continue;
    }
    yearlyTaxDue(state, id, type, filled[id] ?? 0, isHome ? (land[h++] ?? 0) : null, terms, reach, where, yearly);
    for (let line = 0; line < 4; line++) if (yearly[line] !== 0) due[line] = (due[line] as number) + dailyShare(yearly[line] as number, day);
  }
  for (let line = 0; line < 4; line++) if (due[line] !== 0) moveMoney(state, TAX_LINES[line] as (typeof TAX_LINES)[number], due[line] as number);
}

/** The name the timer hook reports for the tax sweep, as the debug panel shows it. */
export const TAX_SYSTEM = "tax";

export const TAX: System = { name: TAX_SYSTEM, run: collectTax };
