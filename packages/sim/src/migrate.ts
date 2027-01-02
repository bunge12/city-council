import { createBuildings } from "./buildings/buildings";
import { TIME_BALANCE } from "./calendar";
import { NO_LEAVING, createPops } from "./pops/pops";
import { STAT_TOTALS, emptyModes, emptyMoney, emptyTrade, recountTotals, statsFor } from "./stats/stats";
import { ECONOMY, ECONOMY_SLIDERS } from "./economy/balance";
import { chargesAtDefaults, fareAtDefault, noLoans } from "./economy/budget";
import { DEMAND_BARS, DEMAND_PARTS, createDemand } from "./demand/demand";
import { createJobs } from "./jobs/jobs";
import { createPlans } from "./plans/plans";
import { creditedFor } from "./progression/milestones";
import { placeConnections } from "./roads/connections";
import { NETWORK_ROAD, NONE, NO_TIER, createRoadNetwork, isNode, isSegment, type RoadNetwork } from "./roads/network";
import { terrainOf } from "./terrain/cache";
import { SNAPSHOT_VERSION, type SimState } from "./state";
import { FORWARD, TRAFFIC_FIGURES, TRAFFIC_PERIODS, createTraffic, earlierPasses, noBlendAge, noJunctionFactors, noModeTrips, noSpill, noTradeFigures, noZoneFigures, trafficIndex } from "./traffic/traffic";
import { ROAD_TYPES } from "./roads/balance";
import { createRoadTypeTable } from "./roads/types";
import { freeFlowTime } from "./roads/routing";
import { unzonedCells } from "./zoning/cells";
import { createStops } from "./transit/stops";
import { createLines } from "./transit/lines";
import { LINE_OUTPUT_KEYS, createLinePaths, noLineOutput } from "./transit/line-paths";
import { BUS_OUTPUT_KEYS, busOutputOf, createBusTrips } from "./transit/bus-trips";
import { createLineCrowds } from "./transit/crowding";
import { BIKE_OUTPUT_KEYS, bikeOutputOf, createBikeTrips } from "./traffic/cycling";
import { NO_ROUTE_SECONDS, TRAVEL_ZONES } from "./travel-times";

type Migration = (old: Record<string, unknown>) => Record<string, unknown>;

/** Upgrades state from the version it is keyed by to the next one. */
const MIGRATIONS: Readonly<Record<number, Migration>> = {
  // Version 2 adds the activity log.
  1: (old) => ({ ...old, version: 2, log: [], logOffset: 0 }),
  // Version 3 adds the road graph, empty.
  2: (old) => ({ ...old, version: 3, roads: createRoadNetwork() }),
  // Version 4 adds every player's undo history, empty. Ids a version 3
  // network removed are all on its free lists, so none is held.
  3: (old) => ({ ...old, version: 4, undo: [] }),
  // Version 5 adds the outside connections, placed as a new city of the
  // seed places them but clear of the roads the save already has. They go
  // into its network under new ids and nothing is journalled, so undo
  // never takes them back.
  //
  // Placing them runs today's road code, so the network takes today's level
  // fields, build order, cell anchors and strip tiers first (see versions
  // 6, 9, 10 and 28).
  4: (old) => {
    old = stripTiers(cellAnchors(buildOrder(levelsAtBothEnds(old))));
    const roads = old["roads"] as RoadNetwork;
    const connections = placeConnections(roads, terrainOf(old["seed"] as number), old["seed"] as number);
    return { ...old, version: 5, roads, connections };
  },
  // Version 6 stores a level at each end of a segment, so a ramp can change
  // level along its length (issue 22). See `levelsAtBothEnds`.
  5: (old) => ({ ...levelsAtBothEnds(old), version: 6 }),
  // Version 7 has each undo op say which road it means, not only its id:
  // a removed segment where its end nodes stood, a restyle the ends the
  // segment had (M1 review, issue 80). See `opsWithEnds`.
  6: (old) => ({ ...old, version: 7, undo: opsWithEnds(old) }),
  // Version 8 adds the stamp of the balance the city was created under
  // (balance-stamp.ts). An older save does not say, so its stamp is empty
  // and it is not taken to replay from its log.
  7: (old) => ({ ...old, version: 8, balance: "" }),
  // Version 9 gives every segment a build order number, so the older of two
  // roads can keep its cells (M2-01). See `buildOrder`.
  8: (old) => ({ ...buildOrder(old), version: 9 }),
  // Version 10 adds the zoning cells along every zonable road, all unzoned,
  // and the cell anchor each segment measures them along (M2-03). Nothing
  // could be painted before them. See `cellAnchors`.
  9: (old) => {
    const next = cellAnchors(old);
    return { ...next, version: 10, cells: unzonedCells(next["roads"] as RoadNetwork), cellsReadyAt: 0 };
  },
  // Version 11 adds the buildings, none of them (M2-09). Nothing could grow
  // before them.
  10: (old) => ({ ...old, version: 11, buildings: createBuildings() }),
  // Version 12 gives each building the back lot of a through-lot (M2-14).
  // No building before it had one, so every back field is 0.
  11: (old) => ({ ...old, version: 12, buildings: withBackLots(old["buildings"]) }),
  // Version 13 adds the grower's plan for the day (issue 135). A version 12
  // city grew one building a day, so the day it was saved on keeps that
  // quota. Its free cells are counted as none, so the next day's plan sees
  // them as new and gives them a full `fillDays`.
  12: (old) => {
    const day = Math.floor((old["tick"] as number) / TIME_BALANCE.ticksPerDay);
    return { ...old, version: 13, growth: { quota: 1, day, deadline: day + 1, free: 0, used: 0 } };
  },
  // Version 14 gives every undo record the zoning it brings back (issue
  // 111). No record before it held any: a ZoneCells left none, and a
  // bulldozed road came back unzoned, as it still does for these.
  13: (old) => ({ ...old, version: 14, undo: ((old["undo"] ?? []) as Record<string, unknown>[]).map((record) => ({ ...record, zones: new Int32Array(0) })) }),
  // Version 15 (M2 review, #147) lets a ZoneCells undo record carry the id
  // of the stroke it is a part of. It is optional, and no record before it
  // had one: each part of a split stroke stays a step of its own. It also
  // adds `cellReads`, the cell commands applied this tick, which starts at
  // none.
  14: (old) => ({ ...old, version: 15, cellReads: 0 }),
  // Version 16 adds the pops, none of them, and the daily sweep's limit,
  // 0 (M3-03). Nothing could create a pop before them.
  15: (old) => ({ ...old, version: 16, pops: createPops() }),
  // Version 17 adds the city centre land value measures from (M3-13). An
  // older city has none yet and is due one on the tick it was saved on, so
  // the first settled step after loading works it out from its buildings.
  16: (old) => ({ ...old, version: 17, centre: { x: 0, z: 0, weight: 0, due: old["tick"] as number } }),
  // Version 18 adds the city statistics (M3-04): the running totals counted
  // from the city's buildings and pops, the highest population today's, the
  // yearly counts at 0 and the history empty. Its first sample is taken on
  // the next month's first tick.
  17: (old) => ({ ...old, version: 18, stats: statsFor(old as unknown as SimState) }),
  // Version 19 adds `travelReadyAt`, the tick from which the travel times
  // between zones may be read (issue #177). A city saved before it has no
  // rebuild under way: its table is built from its roads at load.
  18: (old) => ({ ...old, version: 19, travelReadyAt: 0 }),
  // Version 20 adds the demand bars (M3-06), all at 0. They take their first
  // step toward what the city's totals say on the next day's first tick.
  19: (old) => ({ ...old, version: 20, demand: createDemand() }),
  // Version 21 drops the grower's plan for the day (M3-07). The grower's
  // pace now follows the demand bars, which are already in state, so it
  // keeps no plan of its own. The buildings stay as they are.
  20: (old) => {
    const { growth, ...rest } = old;
    void growth;
    return { ...rest, version: 21 };
  },
  // Version 22 adds the day's plan of arrivals to the pops (M3-08). Nobody
  // could arrive before it, so nobody is owed.
  21: (old) => ({ ...old, version: 22, pops: { ...(old["pops"] as Record<string, unknown>), owed: 0 } }),
  // Version 23 (M3-10) gives every pop the game days its satisfaction has
  // been low, none yet, and the pops the day's plan of departures, nobody.
  // The statistics gain the residents' summed satisfaction, counted from
  // the pops, with a history of zeros as long as the others, and the
  // residential bar gains its satisfaction part at 0, which takes its
  // first step on the next day's first tick.
  22: (old) => ({ ...old, version: 23, pops: popsWithDaysLow(old["pops"]), stats: statsWithSatisfaction(old), demand: demandWithSatisfaction(old["demand"]) }),
  // Version 24 (M3-24) gives every building the tick it became what it is.
  // No building was vacant or abandoned before it, so each is in use since
  // the tick it was built, and its flags stay as they are.
  23: (old) => ({ ...old, version: 24, buildings: withStatusSince(old["buildings"]) }),
  // Version 25 adds the queue of displaced pops (M3-12), empty: before it a
  // removed home took its pops with it, so nobody is waiting for a home.
  24: (old) => ({ ...old, version: 25, pops: { ...(old["pops"] as Record<string, unknown>), displaced: new Int32Array(0) } }),
  // Version 26 adds `redevelopedToday`, the buildings redevelopment replaced
  // or cleared since the day's first tick (M3-14). A city saved before it
  // had no redevelopment, so none today.
  25: (old) => ({ ...old, version: 26, redevelopedToday: 0 }),
  // Version 27 adds the last whole travel-time table, held while a rebuild
  // runs so job matching need not stop (#313). A city saved before it has
  // none: if a rebuild was under way, nobody is matched until it is ready,
  // as before.
  26: (old) => ({ ...old, version: 27, travelLast: null }),
  // Version 28 adds the tiers of each segment's strips of zoning cells
  // (#341). A city saved before it never had them, so every strip, live or
  // in the undo history, fronted no block: its cells claim as they did, and
  // nothing a player built moves.
  27: (old) => ({ ...stripTiers(old), version: 28 }),
  // Version 29 gives every pop the game days of grace it has left before
  // the residential bar counts its workers as unemployed (#361), and the
  // statistics the unemployed workers still in their grace, with a history
  // of zeros as long as the others. A city saved before it had no grace, so
  // every pop has settled in, none is left, and the bar reads what it did.
  28: (old) => ({ ...old, version: 29, pops: popsWithGrace(old["pops"]), stats: statsWithNewcomers(old["stats"]) }),
  // Version 30 adds the treasury and the ledger (M4-02), and the money
  // series of the statistics' history. A city saved before it had no money:
  // it is given the starting grant, as its opening balance and on no line,
  // an empty ledger, the tax rates at their defaults, and money series of
  // zeros as long as the rest of its history.
  29: (old) => ({ ...old, version: 30, stats: statsWithMoney(old["stats"]), budget: version30Budget(ECONOMY.startingGrant) }),
  // Version 31 keeps the money each command moved (M4-03): beside each live
  // log entry, and on each undo record. Nothing cost money before it, so
  // every amount is 0, and an undo of an older command moves none.
  30: (old) => ({
    ...old,
    version: 31,
    undo: (old["undo"] as Record<string, unknown>[]).map((record) => ({ ...record, spent: 0 })),
    logSpent: (old["log"] as unknown[]).map(() => 0),
  }),
  // Version 32 gives each demand bar a last part for what is already
  // waiting, homes still filling or open jobs (#420), at 0. The bar reads
  // what it did, and the part takes its first step on the next day.
  31: (old) => ({ ...old, version: 32, demand: demandWithWaiting(old["demand"]) }),
  // Version 33 adds the development charges (M4-08): a ledger line for
  // mixed, after industrial's, at 0 in both months; the five rates at their
  // defaults. Nothing was charged before it.
  32: (old) => ({ ...old, version: 33, budget: budgetWithCharges(old["budget"]) }),
  // Version 34 keeps the expropriations of the last game year, marks each
  // building the city has paid to clear, and counts on each undo record the
  // buildings its command took (M4-09). Clearing a building cost nothing
  // before it and left no record, so an older city has no records, no
  // building paid for, and undo records that took none: they undo as they
  // did.
  33: (old) => ({
    ...old,
    version: 34,
    undo: (old["undo"] as Record<string, unknown>[]).map((record) => ({ ...record, took: 0 })),
    buildings: buildingsWithPaid(old["buildings"]),
    expropriations: [],
  }),
  // Version 35 gives each demand bar a part for its zone's tax rate (M4-07),
  // at 0, after its other weighted parts. The bar reads what it did, and the
  // part takes its first step on the next day, from the rates the city has.
  34: (old) => ({ ...old, version: 35, demand: demandWithTax(old["demand"]) }),
  // Version 36 marks each pop displaced by the city or by its home's owner
  // (M4-10): who, the tick and the people displaced with it. Nothing was
  // marked before it, so an older city's pops carry no mark, and only
  // its expropriation records lower its neighbours' satisfaction.
  35: (old) => ({ ...old, version: 36, pops: popsWithDisplacedMarks(old["pops"]) }),
  // Version 37 adds the milestones reached (M4-12). A city saved before them
  // is credited with every milestone its highest population passed, without
  // their grants, so a city zoned at densities 2 and 3 keeps painting them.
  // Its starting grant it had from version 30.
  36: (old) => ({ ...old, version: 37, milestones: creditedFor((old["stats"] as { highestPopulation: number }).highestPopulation) }),
  // Version 38 adds the open loans to the budget (M4-11). A city saved before
  // them borrowed nothing.
  37: (old) => ({ ...old, version: 38, budget: { ...(old["budget"] as object), ...noLoans() } }),
  // Version 39 lets a building row be a landmark (M4-13): BUILDING_LANDMARK
  // in its flags, and its type a place in the landmarks rather than the
  // building types. No city had one before it, so nothing else changes. The
  // bump keeps a save with City Hall in it from an older build, which would
  // refuse the flag or read its type as a house.
  38: (old) => ({ ...old, version: 39 }),
  // Version 40 moves the tax rates of a city still at the defaults before
  // M4-19 onto the defaults M4-19 set, a rate at a time (#394). The rates
  // live in state, and M4-19 priced the other city spending against the new
  // ones: a city left at 1%, 2%, 1% and 1% would pay $4,700 a resident with
  // about half the tax. A rate the player moved off its old default stays
  // as they set it. The shape does not change; the bump marks which saves
  // have been moved, so a save is moved once.
  39: (old) => ({ ...old, version: 40, budget: budgetAtTunedRates(old["budget"]) }),
  // Version 41 adds the plans (M5-01). A city saved before them has none.
  40: (old) => ({ ...old, version: 41, plans: createPlans() }),
  // Version 42 adds the background jobs in flight (M5-11), none of them, and
  // the test job never asked for. Nothing ran in the background before it.
  41: (old) => ({ ...old, version: 42, jobs: createJobs() }),
  // Version 43 lets an undo record carry what a BuildPlan took out of its
  // plan and charged (M5-03, `built`). No command could build a plan
  // before it, so no record has one and nothing changes but the version.
  // The bump keeps a save holding such a record from an older build, which
  // would read it as a road command's and refund it on the wrong line.
  42: (old) => ({ ...old, version: 43 }),
  // Version 44 adds the traffic on the roads (M5-13). A city saved before it
  // has had no assignment: every segment is empty at its free-flow time, and
  // stamped 0, as if no command had touched it since.
  43: (old) => ({ ...old, version: 44, traffic: createTraffic((old["roads"] as { segFlags: Uint8Array }).segFlags.length) }),
  // Version 45 (M5-16, #480): the traffic gains, by zone, the shopping its
  // shops receive and its freight's times, and the commercial and industrial
  // bars a part for freight delay. A city saved before has had no job that
  // gave them, so they start empty, as before any job lands, and the part at
  // 0, just before the tax part.
  44: (old) => ({ ...old, version: 45, traffic: { ...(old["traffic"] as object), ...noZoneFigures() }, demand: demandWithFreightDelay(old["demand"]) }),
  // Version 46 adds commutes (M5-15): each pop's, none until the sweep reads
  // it, the running totals of them at 0 with a history of zeros, the
  // residential bar's commute part at 0, and the copy of congested times the
  // travel table's last rebuild read, none, so the table reads free-flow
  // times until the next rebuild starts.
  45: (old) => ({
    ...old,
    version: 46,
    pops: popsWithCommutes(old["pops"]),
    stats: statsWithCommutes(old["stats"]),
    demand: demandWithCommute(old["demand"]),
    travelBasis: null,
  }),
  // Version 47 (M5-29, #568) gives each segment's traffic a figure for each
  // direction, and the travel table's copy of congested times one for each
  // way. A city saved before had one volume for both directions together,
  // so it splits evenly between them on a two-way road, each half against
  // half the lanes, which keeps its time; on a one-way all of it is A to B,
  // and the way back is empty at its free-flow time, as a job leaves it.
  // An assignment in flight, whose output a save stores, splits the same way
  // (#591): its output held one figure a segment for the period it routed.
  46: (old) => ({
    ...old,
    version: 47,
    traffic: trafficByDirection(old["traffic"], old["roads"] as RoadNetwork),
    travelBasis: basisByDirection(old["travelBasis"]),
    jobs: jobsByDirection(old["jobs"], old["roads"] as RoadNetwork),
  }),
  // Version 48 (#592) lands an assignment in parts, one a tick, from its
  // job's land tick to its last: `land` is the first part's tick, and a
  // save between them holds the parts landed so far and the job's output.
  // The shape is the same, so nothing moves. A job saved before has its land
  // tick on its last, so it lands whole, in one part. The version moves so
  // an older build refuses a save made part way through a landing as one
  // from a newer build, not as a damaged one.
  47: (old) => ({ ...old, version: 48 }),
  // Version 49 (M5-30, #569) lets an assignment job route several periods:
  // its saved output names them in `periods`, its figures laid out over
  // them. A job saved before routed one, named in `period`, laid out by
  // edge, which is that layout for one period: only the name changes. A
  // job part way through landing keeps the parts it has landed; its output
  // lands the rest as before. The traffic gains, by period, the start tick
  // of the last job that routed it and finished landing (`periodFrom`),
  // worked out from the rule before it.
  48: (old) => ({ ...old, version: 49, jobs: jobsWithPeriods(old["jobs"]), traffic: trafficWithPeriodFrom(old["traffic"]) }),
  // Version 50 (#605) stops a change of roads starting a running travel
  // rebuild again: it marks it dirty, and the rebuild finishes the table
  // for the roads it started from before a new one starts. State gains the
  // tick the last rebuild started on, -1 where an older build did not keep
  // it, the dirty flag and the graph a dirty rebuild builds on. An older
  // save's rebuild, if one runs, is for the roads as they are. Saved on a
  // paused tick of a rebuild's start steps, the next change on it marks the
  // rebuild dirty where the build that saved it started it again: the
  // start tick was not kept to tell.
  49: (old) => ({ ...old, version: 50, travelStart: -1, travelDirty: false, travelGraph: null }),
  // Version 51 (M5.6-01, #812) puts every road on a width class: a street
  // and a one-way 12 m wide, a highway 24 m, a highway ramp 12 m. Widths
  // are read from the balance, not stored, and cells sit on a segment's
  // anchors, so the shape is the same and every lot moves out with its
  // road's edge on its own. A lot the wider roads leave no room for is
  // removed once the save is read (`removeBuildingsOffTheirLots`, called
  // by `deserialize` for a save from before this version).
  50: (old) => ({ ...old, version: 51 }),
  // Version 52 (M5.6-06, #817) adds the city's custom road types, a table
  // on the road network, empty in every older city.
  51: (old) => ({ ...old, version: 52, roads: { ...(old["roads"] as Record<string, unknown>), types: createRoadTypeTable() } }),
  // Version 53 (M5.7-06, #948) adds the daily balance. The traffic gains
  // each zone's figures and the city's, empty until the first landing
  // fills them, and the statistics a history of the shares imported, a 0
  // for each month already sampled. An assignment in flight, whose output
  // a save stores, gives an empty balance when it lands: it was started
  // before there was one to work out.
  52: (old) => ({
    ...old,
    version: 53,
    stats: statsWithTrade(old["stats"]),
    traffic: { ...withoutKeys(old["traffic"], ["trade", "tradeTotals"]), ...noTradeFigures() },
    jobs: jobsWithTrade(old["jobs"]),
  }),
  // Version 54 (M5.7-06, #948) adds the kind of industry the grower built
  // last, which it keeps building while the city's imports are balanced. A
  // city saved before has grown its industry by a draw: it starts at a
  // factory, which a city with no balance landed builds too.
  53: (old) => ({ ...old, version: 54, lastIndustry: "factory" }),
  // Version 55 (M5.7-14, #956) replaces the industrial bar's `goodsNeeded`
  // part, which counted factory jobs against shop jobs, with `imports`,
  // which reads what the city brings in from outside. The old part goes,
  // the bar's value with it, and the new one starts at nothing and moves
  // toward its target a day at a time, as every part does. Opening such a
  // save says once that its factories now import (`TRADE_COSTS_VERSION`).
  54: (old) => ({ ...old, version: 55, demand: demandWithImports(old["demand"]) }),
  // Version 56 (M5.7-10, #952) gives each period an age, the passes of it
  // blended since the blend last started again, and the tick of the last
  // road change, which starts it again. A city saved before starts every
  // age at zero with no road change, so its next passes blend at the
  // starting share, as every pass before did.
  // A migration before it ran today's `createTraffic`, which holds them
  // already: taken out, they go back at the end, where a city made today
  // holds them.
  55: (old) => ({ ...old, version: 56, traffic: { ...withoutKeys(old["traffic"], ["blendAge", "blendFrom"]), ...noBlendAge() } }),
  // Version 57 (M5.7-11, #953) makes a junction's delay grow with the load
  // entering it. The traffic gains each node's factor on its junction's
  // delay in each period, and the factors the last pass routed on, both
  // empty, which read 1: a city saved before routes its next job on each
  // type's flat seconds, as every job before did, and its first landing
  // works the factors out. An assignment in flight, whose output a save
  // stores, gives none and leaves the periods it routed at 1. As at
  // version 56, a migration before it ran today's `createTraffic`, which
  // holds them already: taken out, they go back at the end.
  56: (old) => ({
    ...old,
    version: 57,
    traffic: { ...withoutKeys(old["traffic"], ["junctionFactor", "routedFactor"]), ...noJunctionFactors() },
    jobs: jobsWithFactors(old["jobs"]),
  }),
  // Version 58 (#1001) keeps the times of the two passes before the last and
  // each kept pass's weight in its period's volumes, so the cars on screen
  // drive the routes of all three. A city saved before has only its last
  // pass's: the earlier ones start as copies of it with no weight, so its
  // cars drive the last pass's routes, as before, until the next landings
  // move them back. A migration before it ran today's `createTraffic`:
  // taken out, they go back here.
  57: (old) => {
    const traffic = withoutKeys(old["traffic"], ["routedEarlier", "routedEarliest", "passWeight"]);
    const routed = traffic["routed"] instanceof Float64Array ? traffic["routed"] : new Float64Array(0);
    return { ...old, version: 58, traffic: { ...traffic, ...earlierPasses(routed) } };
  },
  // Version 59 (M5.7-12, #954) spills the delay of a road over capacity
  // back onto the roads that feed it. The traffic gains the delay spilled
  // back onto each segment, period and direction, empty, which reads 0: a
  // city saved before routes its next job on the BPR times alone, as every
  // job before did, and its first landing sizes it and works the delay out.
  // An assignment in flight, whose output a save stores, gives none and
  // lands none. As at version 58, a migration before it ran today's
  // `createTraffic`, which holds it already: taken out, it goes back at the
  // end.
  58: (old) => ({ ...old, version: 59, traffic: { ...withoutKeys(old["traffic"], ["spill"]), ...noSpill() }, jobs: jobsWithSpill(old["jobs"]) }),
  // Version 60 (M5.7-20, #1031) lets the player pick lights or yield signs
  // at a junction, kept in two bits of the node's flags that no city saved
  // before has set, so every junction stays what its roads make it. The
  // factors on the junctions' delays go from 4,096ths over 1 to 1,024ths,
  // for yield signs' own curve, which goes past the 17 the finer steps
  // held: each kept one is rounded to the new steps. The next landing works
  // them out again.
  59: (old) => ({ ...old, version: 60, traffic: trafficInCoarserSteps(old["traffic"]) }),
  // Version 61 (M6-03, #1057) adds bus stops, last: a city saved before
  // holds none, and no undo record keeps any.
  60: (old) => ({ ...old, version: 61, stops: createStops() }),
  // Version 62 (M6-04, #1058) adds bus lines, last: a city saved before
  // holds none, and no undo record keeps a stop's place in one.
  61: (old) => ({ ...old, version: 62, lines: createLines() }),
  // Version 63 (M6-07, #1061) keeps each traffic zone's trips a day by mode
  // and a statistics series of each mode's share. A city saved before has
  // no trips by mode until its first landing, which walks; its history's
  // months before read 0 for every mode. An assignment in flight, whose
  // output a save stores, counted none and lands none. Migrations before it
  // ran today's `createTraffic` and `createStats`, which hold them already:
  // taken out, they go back at the end.
  62: (old) => ({
    ...old,
    version: 63,
    traffic: { ...withoutKeys(old["traffic"], ["modeTrips"]), ...noModeTrips() },
    stats: statsWithModes(old["stats"]),
    jobs: jobsWithModeTrips(old["jobs"]),
  }),
  // Version 64 (M6-25, #1098) keeps a junction's main road in its node's
  // flags, which take 32 bits for it. No junction saved before has one.
  63: (old) => ({ ...old, version: 64, ...withWideNodeFlags(old["roads"] as RoadNetwork | undefined) }),
  // Version 65 (M6-08, #1062) keeps each line's path and hop times, last: a
  // city saved before has none until its first landing. An assignment in
  // flight, whose output a save stores, found none and lands none, so every
  // line keeps what it had.
  64: (old) => ({ ...old, version: 65, jobs: jobsWithLineOutput(old["jobs"]), linePaths: createLinePaths() }),
  // Version 66 (M6-09, #1063) puts the bus in the split: each line's riders
  // by hop and a day, and the trips by bus with each stop's riders, last. A
  // city saved before has no riders until its first landing. An assignment
  // in flight, whose output a save stores, found none: its lines land with
  // no riders and its trips by bus are none.
  65: (old) => ({ ...withoutKeys(old, ["busTrips"]), version: 66, jobs: jobsWithBusOutput(old["jobs"]), linePaths: linePathsWithRiders(old["linePaths"]), busTrips: createBusTrips() }),
  // Version 67 (M6-10, #1064) fills a line: each line's crowding and the
  // extra wait a full line gains, last. A city saved before has no full
  // line until its first landing, and its jobs in flight need nothing: the
  // landing works the crowding out from the riders their output holds.
  66: (old) => ({ ...withoutKeys(old, ["lineCrowds"]), version: 67, lineCrowds: createLineCrowds() }),
  // Version 68 (M6-23, #1079) adds bus stations: each stop names the
  // building of the station it belongs to, NONE for a kerb stop. A city
  // saved before holds none, so every stop it has is a kerb stop. A building
  // row may now be a bus station, which no saved city holds.
  67: (old) => ({ ...old, version: 68, stops: stopsWithBuildings(old["stops"]) }),
  // Version 69 (M6-12, #1066) adds the fares and the buses' running cost: a
  // transit fares line after the loans taken, the last income line, and a
  // transit operating line at the end, both at 0 in both months, and the
  // fare at its default, last in the budget. Nothing was charged before it.
  68: (old) => ({ ...old, version: 69, budget: budgetWithTransit(old["budget"]) }),
  // Version 70 (M6-11, #1065) puts the bike in the split: the trips by bike
  // between zones, last. A city saved before has none until its first
  // landing. An assignment in flight, whose output a save stores, found
  // none and lands none.
  // A new state stamped with an old version keeps what it has: its trips by bike, last, and its bike rows.
  69: (old) => ({
    ...withoutKeys(old, ["bikeTrips"]),
    version: 70,
    jobs: jobsWithBikeOutput(old["jobs"]),
    travelLast: travelLastWithBikes(old["travelLast"]),
    travelGraph: travelGraphWithBikes(old["travelGraph"]),
    bikeTrips: typeof old["bikeTrips"] === "object" && old["bikeTrips"] !== null ? old["bikeTrips"] : createBikeTrips(),
  }),
};

/** Version 67 stops, each a kerb stop with no building (M6-23). */
function stopsWithBuildings(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const stops = value as { flags?: unknown };
  const n = stops.flags instanceof Uint8Array ? stops.flags.length : 0;
  return { ...withoutKeys(value, ["building"]), building: new Int32Array(n).fill(-1) };
}

/** Where version 69 puts the transit fares line: after the loans taken, the last income line of version 68. Fixed, so a later change of lines cannot move it. */
const VERSION_69_FARES_LINE = 11;

/** `ledger` of version 68's lines with version 69's transit lines at 0: fares in their place after the loans taken, operating last. */
function withTransitLines(ledger: Float64Array): Float64Array {
  const at = VERSION_69_FARES_LINE;
  const out = new Float64Array(ledger.length + 2);
  out.set(ledger.subarray(0, at), 0);
  out.set(ledger.subarray(at), at + 1);
  return out;
}

/** A version 68 budget with the version 69 fields, in the order a new state has them. */
function budgetWithTransit(value: unknown): unknown {
  // Left as it is when it is no budget: the load's check refuses it.
  if (typeof value !== "object" || value === null || !((value as { month?: unknown }).month instanceof Float64Array) || !((value as { lastMonth?: unknown }).lastMonth instanceof Float64Array)) return value;
  const budget = value as Record<string, unknown> & { month: Float64Array; lastMonth: Float64Array };
  // A budget that already has a fare is in version 69's shape (a test's save of a new state stamped with an old version): its ledger has the transit lines.
  if (typeof budget["fare"] === "number") return value;
  return { ...budget, month: withTransitLines(budget.month), lastMonth: withTransitLines(budget.lastMonth), ...fareAtDefault() };
}

/** A version 69 last whole travel table with the bike's rows after the car's (M6-11): none reached, no zone with a bike source. */
export function travelLastWithBikes(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const last = value as { table?: unknown; sources?: unknown };
  if (!(last.table instanceof Uint16Array) || !(last.sources instanceof Int32Array)) return value;
  // A table that has its bike rows already, in a new state stamped with an old version, stays as it is.
  if (last.sources.length !== TRAVEL_ZONES) return value;
  const table = new Uint16Array(2 * last.table.length).fill(NO_ROUTE_SECONDS);
  table.set(last.table);
  const sources = new Int32Array(2 * last.sources.length).fill(NONE);
  sources.set(last.sources);
  return { ...last, table, sources };
}

/**
 * A version 69 dirty rebuild's graph with the bike's parts (M6-11): no edge
 * a bike rides and no bike source, so its table has no bike rides until the
 * rebuild after it, which builds them from the roads.
 */
export function travelGraphWithBikes(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const g = value as { time?: unknown; zoneOf?: unknown; sources?: unknown; compactSources?: unknown };
  if (!(g.time instanceof Float64Array) || !(g.zoneOf instanceof Int32Array) || !(g.sources instanceof Int32Array) || !(g.compactSources instanceof Int32Array)) return value;
  if ("bikeTime" in g) return value;
  const sources = new Int32Array(2 * g.sources.length).fill(NONE);
  sources.set(g.sources);
  return {
    ...g,
    bikeTime: new Float64Array(g.time.length).fill(Infinity),
    bikeZoneOf: new Int32Array(g.zoneOf.length).fill(-1),
    sources,
    bikeSources: new Int32Array(g.compactSources.length).fill(-1),
  };
}

/** Version 69 jobs with each assignment in flight's output given no trips by bike (M6-11). */
export function jobsWithBikeOutput(value: unknown): unknown {
  const jobs = value as { flight?: unknown } | null;
  if (!jobs || !Array.isArray(jobs.flight)) return value;
  const flight = jobs.flight.map((job: unknown) => {
    const j = job as { kind?: unknown; output?: unknown };
    if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
    if (Object.keys(BIKE_OUTPUT_KEYS).every((key) => key in (j.output as object))) return job;
    return { ...j, output: { ...withoutKeys(j.output, Object.keys(BIKE_OUTPUT_KEYS)), ...bikeOutputOf(createBikeTrips()) } };
  });
  return { ...jobs, flight };
}

/** Version 65 line figures with no riders on any hop or line (M6-09). */
function linePathsWithRiders(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const paths = value as { from?: unknown; hopTime?: unknown };
  const lines = paths.from instanceof Float64Array ? paths.from.length : 0;
  const hopFigures = paths.hopTime instanceof Float64Array ? paths.hopTime.length : 0;
  return { ...withoutKeys(value, ["hopRiders", "riders"]), hopRiders: new Float64Array(hopFigures), riders: new Float64Array(lines) };
}

/** Version 65 jobs with each assignment in flight's output given no riders and no trips by bus (M6-09). */
export function jobsWithBusOutput(value: unknown): unknown {
  const jobs = value as { flight?: unknown } | null;
  if (!jobs || !Array.isArray(jobs.flight)) return value;
  const flight = jobs.flight.map((job: unknown) => {
    const j = job as { kind?: unknown; output?: unknown };
    if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
    const o = j.output as Record<string, unknown>;
    const lines = o["lineFrom"] instanceof Float64Array ? o["lineFrom"].length : 0;
    const hopFigures = o["lineHopTime"] instanceof Float64Array ? o["lineHopTime"].length : 0;
    return { ...j, output: { ...withoutKeys(o, [...Object.keys(BUS_OUTPUT_KEYS), "lineHopRiders", "lineRiders"]), lineHopRiders: new Float64Array(hopFigures), lineRiders: new Float64Array(lines), ...busOutputOf(createBusTrips()) } };
  });
  return { ...jobs, flight };
}

/** Version 63 roads with their node flags in 32 bits (M6-25). */
function withWideNodeFlags(roads: RoadNetwork | undefined): { roads?: RoadNetwork } {
  return roads ? { roads: { ...roads, nodeFlags: Int32Array.from(roads.nodeFlags) } } : {};
}

/** Version 64 jobs with each assignment in flight's output given no line figures (M6-08): empty, which lands none. Without the riders version 66 adds. */
export function jobsWithLineOutput(value: unknown): unknown {
  const jobs = value as { flight?: unknown } | null;
  if (!jobs || !Array.isArray(jobs.flight)) return value;
  const flight = jobs.flight.map((job: unknown) => {
    const j = job as { kind?: unknown; output?: unknown };
    if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
    return { ...j, output: { ...withoutKeys(j.output, Object.keys(LINE_OUTPUT_KEYS)), ...withoutKeys(noLineOutput(), ["lineHopRiders", "lineRiders"]) } };
  });
  return { ...jobs, flight };
}

/** Version 62 statistics with a mode history of 0s as long as the rest (M6-07). */
function statsWithModes(value: unknown): unknown {
  const stats = withoutKeys(value, ["modes"]);
  const population = (stats["history"] as Record<string, Int32Array> | undefined)?.["population"];
  return { ...stats, modes: emptyModes(population?.length ?? 0) };
}

/** Version 62 jobs with each assignment in flight's output given no trips by mode (M6-07): empty, which lands none. */
export function jobsWithModeTrips(value: unknown): unknown {
  const jobs = value as { flight?: unknown } | null;
  if (!jobs || !Array.isArray(jobs.flight)) return value;
  const flight = jobs.flight.map((job: unknown) => {
    const j = job as { kind?: unknown; output?: unknown };
    if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
    return { ...j, output: { ...withoutKeys(j.output, ["modeTrips"]), modeTrips: new Float64Array(0) } };
  });
  return { ...jobs, flight };
}

/**
 * The snapshot version from which imports cost a share of what factories and
 * shops earn (M5.7-14). A city saved before it is told so once, when it is
 * first opened (`Snapshot.savedBeforeImportCosts`): saved again, it is at
 * this version or later.
 */
export const TRADE_COSTS_VERSION = 55;

/** Version 59 traffic with both junction factors in 1,024ths over 1, from 4,096ths, to the nearest. */
function trafficInCoarserSteps(value: unknown): unknown {
  const traffic = value as Record<string, unknown>;
  const coarser = (steps: unknown): unknown => (steps instanceof Uint16Array ? Uint16Array.from(steps, (s) => Math.floor((s + 2) / 4)) : steps);
  return { ...traffic, junctionFactor: coarser(traffic["junctionFactor"]), routedFactor: coarser(traffic["routedFactor"]) };
}

/** Version 54 demand bars with the industrial bar's `goodsNeeded` part replaced by `imports`, at 0, in `DEMAND_PARTS` order, and the bar's value the sum of what is left. */
function demandWithImports(value: unknown): Record<string, unknown> {
  const demand = value as Record<string, { value: number; parts: Record<string, number> }>;
  const industrial = demand["industrial"] as { value: number; parts: Record<string, number> };
  const parts: Record<string, number> = {};
  for (const name of DEMAND_PARTS.industrial) parts[name] = name === "imports" ? 0 : (industrial.parts[name] ?? 0);
  // The route and waiting parts took away what the others added with
  // `goodsNeeded` in them: each takes away no more than what is left, as
  // the demand system would have them, so the bar does not sit below zero
  // for the weeks those parts take to move.
  let others = 0;
  for (const name of DEMAND_PARTS.industrial) if (name !== "outsideRoute" && name !== "jobsOpen") others += parts[name] ?? 0;
  const route = parts["outsideRoute"] ?? 0;
  if (route < 0) parts["outsideRoute"] = others > 0 ? -others : 0;
  const above = others + (parts["outsideRoute"] ?? 0);
  const waiting = parts["jobsOpen"] ?? 0;
  parts["jobsOpen"] = waiting < 0 ? (above > 0 ? Math.max(waiting, -above) : 0) : 0;
  const sum = above + (parts["jobsOpen"] ?? 0);
  return { ...demand, industrial: { value: sum > 100 ? 100 : sum < -100 ? -100 : sum, parts } };
}

/**
 * `value`, an object, without `keys`. A migration before version 53 ran
 * today's `createTraffic` or `statsFor`, which hold the daily balance's
 * fields already: taken out, they go back at the end, where a city made
 * today holds them.
 */
function withoutKeys(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const key of keys) Reflect.deleteProperty(out, key);
  return out;
}

/** Version 52 statistics with version 53's history of the shares imported, a 0 for each month sampled (#948). */
function statsWithTrade(value: unknown): Record<string, unknown> {
  const stats = withoutKeys(value, ["trade"]);
  return { ...stats, trade: emptyTrade((stats["history"] as Record<string, Int32Array>)["population"]?.length ?? 0) };
}

/** Version 52 jobs with version 53's: an assignment's output gains an empty balance (#948). */
export function jobsWithTrade(value: unknown): unknown {
  const jobs = value as { flight?: unknown } | null;
  if (!jobs || !Array.isArray(jobs.flight)) return value;
  const flight = jobs.flight.map((job: unknown) => {
    const j = job as { kind?: unknown; output?: unknown };
    if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
    return { ...j, output: { ...(j.output as object), ...noTradeFigures() } };
  });
  return { ...jobs, flight };
}

/** Version 56 jobs with each assignment in flight's output given no junction factors (M5.7-11), which land as 1. */
export function jobsWithFactors(value: unknown): unknown {
  const jobs = value as { flight?: unknown } | null;
  if (!jobs || !Array.isArray(jobs.flight)) return value;
  const flight = jobs.flight.map((job: unknown) => {
    const j = job as { kind?: unknown; output?: unknown };
    if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
    return { ...j, output: { ...withoutKeys(j.output, ["junctionFactor"]), junctionFactor: new Float64Array(0) } };
  });
  return { ...jobs, flight };
}

/** Version 58 jobs with each assignment in flight's output given no delay spilled back (M5.7-12): empty, which lands none. */
export function jobsWithSpill(value: unknown): unknown {
  const jobs = value as { flight?: unknown } | null;
  if (!jobs || !Array.isArray(jobs.flight)) return value;
  const flight = jobs.flight.map((job: unknown) => {
    const j = job as { kind?: unknown; output?: unknown };
    if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
    return { ...j, output: { ...withoutKeys(j.output, ["spill"]), spill: new Uint16Array(0) } };
  });
  return { ...jobs, flight };
}

/** The first snapshot version with M5.6's road widths (#812). A save from before it loses the buildings whose lots no longer fit. */
export const WIDTHS_VERSION = 51;

/**
 * Version 48 traffic with version 49's `periodFrom` (#569). Before it a job
 * routed one period, the one its start's game day fell on in the order of
 * PERIODS, one job a game day at the same tick of the day: so `from`'s job
 * routed that one, and each other period was routed last by the job of the
 * latest day before that fell on it. A day before the first is -1.
 */
export function trafficWithPeriodFrom(value: unknown): unknown {
  const traffic = value as Record<string, unknown> & { from: number };
  const periodFrom = new Float64Array(TRAFFIC_PERIODS).fill(-1);
  const from = traffic.from;
  if (from >= 0) {
    const day = TIME_BALANCE.ticksPerDay;
    const fromDay = Math.floor(from / day);
    for (let p = 0; p < TRAFFIC_PERIODS; p++) {
      const back = (((fromDay - p) % TRAFFIC_PERIODS) + TRAFFIC_PERIODS) % TRAFFIC_PERIODS;
      if (fromDay - back >= 0) periodFrom[p] = from - back * day;
    }
  }
  return { ...traffic, periodFrom };
}

/** Version 48 jobs in flight, with each assignment's output naming the one period it routed as version 49's list of them (#569). */
export function jobsWithPeriods(value: unknown): unknown {
  const jobs = value as { flight?: unknown } | null;
  if (!jobs || !Array.isArray(jobs.flight)) return value;
  const flight = jobs.flight.map((job: unknown) => {
    const j = job as { kind?: unknown; output?: unknown };
    if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null || !("period" in j.output)) return job;
    const { start, period, ...rest } = j.output as Record<string, unknown>;
    // In the order version 49's outputs hold their fields.
    return { ...j, output: { start, periods: period, ...rest } };
  });
  return { ...jobs, flight };
}

type Figures = { volume: Float64Array; freight: Float64Array; time: Float64Array; routed: Float64Array };

/**
 * Writes one segment's version 46 figures, both directions together, into
 * `out` at `at` (A to B) and `at + 1` (B to A) as version 47 holds them:
 * halved on a two-way road, all A to B on a one-way with the way back empty
 * at its free-flow time once a pass has landed.
 */
function splitFigures(roads: RoadNetwork, seg: number, v: number, f: number, t: number, r: number, out: Figures, at: number): void {
  const oneWay = isSegment(roads, seg) && roads.segNetwork[seg] === NETWORK_ROAD && (ROAD_TYPES[roads.segType[seg] ?? 0]?.oneWay ?? false);
  if (oneWay) {
    const t0 = freeFlowTime(roads, seg, true);
    out.volume[at] = v;
    out.freight[at] = f;
    out.time[at] = t;
    out.routed[at] = r;
    // The way back carries nobody, at the free-flow time once a pass has landed, as an assignment leaves it.
    out.time[at + 1] = t > 0 ? t0 : 0;
    out.routed[at + 1] = r > 0 ? t0 : 0;
  } else {
    // A halving is exact, so the two halves add back to the old volume.
    out.volume[at] = out.volume[at + 1] = v / 2;
    out.freight[at] = out.freight[at + 1] = f / 2;
    out.time[at] = out.time[at + 1] = t;
    out.routed[at] = out.routed[at + 1] = r;
  }
}

/** Version 46 traffic, by segment and period, with each figure split into the two directions version 47 holds (#568). */
export function trafficByDirection(value: unknown, roads: RoadNetwork): Record<string, unknown> {
  const traffic = value as Record<string, unknown> & Figures;
  const periods = TRAFFIC_PERIODS;
  const segs = Math.floor(traffic.volume.length / periods);
  const out = { volume: new Float64Array(segs * TRAFFIC_FIGURES), freight: new Float64Array(segs * TRAFFIC_FIGURES), time: new Float64Array(segs * TRAFFIC_FIGURES), routed: new Float64Array(segs * TRAFFIC_FIGURES) };
  for (let seg = 0; seg < segs; seg++) {
    for (let p = 0; p < periods; p++) {
      const from = seg * periods + p;
      splitFigures(roads, seg, traffic.volume[from] ?? 0, traffic.freight[from] ?? 0, traffic.time[from] ?? 0, traffic.routed[from] ?? 0, out, trafficIndex(seg, p, FORWARD));
    }
  }
  return { ...traffic, ...out };
}

/**
 * Version 46 background jobs with each assignment in flight's output split
 * into the two directions a segment version 47's output holds (#591). Its
 * volumes, freight and times were one figure a segment, for the one period
 * it routed; they become one an edge, `2 * seg` from A to B and
 * `2 * seg + 1` back, split as the city's traffic is.
 */
export function jobsByDirection(value: unknown, roads: RoadNetwork): unknown {
  if (typeof value !== "object" || value === null) return value;
  const jobs = value as Record<string, unknown>;
  if (!Array.isArray(jobs["flight"])) return value;
  const flight = (jobs["flight"] as unknown[]).map((job) => {
    const j = job as Record<string, unknown> | null;
    if (j === null || typeof j !== "object" || j["kind"] !== "assignment") return job;
    const output = j["output"] as (Record<string, unknown> & Figures) | null;
    if (output === null || typeof output !== "object" || !(output.volume instanceof Float64Array)) return job;
    const segs = output.volume.length;
    const out = { volume: new Float64Array(2 * segs), freight: new Float64Array(2 * segs), time: new Float64Array(2 * segs), routed: new Float64Array(2 * segs) };
    for (let seg = 0; seg < segs; seg++) splitFigures(roads, seg, output.volume[seg] ?? 0, output.freight[seg] ?? 0, output.time[seg] ?? 0, output.routed[seg] ?? 0, out, 2 * seg);
    return { ...j, output: { ...output, ...out } };
  });
  return { ...jobs, flight };
}

/** A version 46 copy of congested times, by segment, with each segment's time for both directions, by edge, as version 47 holds it (#568). */
export function basisByDirection(value: unknown): Float32Array | null {
  if (!(value instanceof Float32Array)) return null;
  const basis = new Float32Array(2 * value.length);
  for (let seg = 0; seg < value.length; seg++) basis[2 * seg] = basis[2 * seg + 1] = value[seg] ?? 0;
  return basis;
}

/** Version 44 demand bars with the commercial and industrial bars' freight delay part, at 0, just before their tax part, as version 45 has it. */
function demandWithFreightDelay(value: unknown): Record<string, unknown> {
  const demand = value as Record<string, { value: number; parts: Record<string, number> }>;
  const out: Record<string, unknown> = {};
  for (const [bar, state] of Object.entries(demand)) {
    const parts: Record<string, number> = {};
    for (const [name, part] of Object.entries(state.parts)) {
      if (name === "tax" && (bar === "commercial" || bar === "industrial")) parts["freightDelay"] = 0;
      parts[name] = part;
    }
    out[bar] = { value: state.value, parts };
  }
  return out;
}

/** A version 45 set of pops with the commutes version 46 adds, none, in the order a new state has them. */
function popsWithCommutes(value: unknown): Record<string, unknown> {
  const pops = value as Record<string, unknown> & { flags: Uint8Array };
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(createPops())) {
    if (key === "commute") out[key] = pops[key] ?? new Uint16Array(pops.flags.length);
    else if (key in pops) out[key] = pops[key];
  }
  return out;
}

/** Version 45 statistics with the commute totals, at 0, and a history of zeros for each. Totals and history keep `STAT_TOTALS` order. */
function statsWithCommutes(value: unknown): Record<string, unknown> {
  const stats = value as Record<string, unknown> & { totals: Record<string, number>; history: Record<string, Int32Array> };
  const length = stats.history["population"]?.length ?? 0;
  const totals: Record<string, number> = {};
  const history: Record<string, Int32Array> = {};
  for (const name of STAT_TOTALS) {
    totals[name] = stats.totals[name] ?? 0;
    history[name] = stats.history[name] ?? new Int32Array(length);
  }
  return { ...stats, totals, history };
}

/** Version 45 demand bars with the residential bar's commute part, at 0, in `DEMAND_PARTS` order. */
function demandWithCommute(value: unknown): Record<string, unknown> {
  const demand = value as Record<string, { value: number; parts: Record<string, number> }>;
  const residential = demand["residential"] as { value: number; parts: Record<string, number> };
  const parts: Record<string, number> = {};
  for (const name of DEMAND_PARTS.residential) parts[name] = residential.parts[name] ?? 0;
  return { ...demand, residential: { ...residential, parts } };
}

/** The four tax rates' defaults before M4-19, in `ECONOMY_SLIDERS` order, and what version 40 moves each to. Fixed here, so a later change of defaults moves no old save. */
const RATES_BEFORE_M4_19 = [0.01, 0.02, 0.01, 0.01];
const RATES_FROM_M4_19 = [0.0165, 0.036, 0.018, 0.018];

/** `budget` with each tax rate still at its default before M4-19 moved to the one M4-19 set (version 40). */
function budgetAtTunedRates(budget: unknown): unknown {
  const b = budget as { taxRates: Float64Array };
  const taxRates = Float64Array.from(b.taxRates, (rate, i) => (rate === RATES_BEFORE_M4_19[i] ? (RATES_FROM_M4_19[i] as number) : rate));
  return { ...b, taxRates };
}

/**
 * Each bar's parts in version 35, the tax part's place fixed here so a later
 * change of parts cannot move it in old saves: the version 34 parts with
 * `tax` before the first name in `TAX_PART_BEFORE`.
 */
const TAX_PART_BEFORE: Readonly<Record<string, string>> = {
  residential: "outsidePull",
  commercial: "jobsOpen",
  office: "jobsOpen",
  industrial: "outsideRoute",
};

/** Version 34 demand bars with each bar's tax part, at 0, in its place before `TAX_PART_BEFORE`. */
function demandWithTax(value: unknown): Record<string, unknown> {
  const demand = value as Record<string, { value: number; parts: Record<string, number> }>;
  const out: Record<string, unknown> = {};
  for (const [bar, state] of Object.entries(demand)) {
    const parts: Record<string, number> = {};
    for (const [name, part] of Object.entries(state.parts)) {
      if (name === TAX_PART_BEFORE[bar]) parts["tax"] = 0;
      parts[name] = part;
    }
    out[bar] = { value: state.value, parts };
  }
  return out;
}

/** Version 31 demand bars with each bar's waiting part, at 0, in `DEMAND_PARTS` order, without the tax and freight delay parts. */
function demandWithWaiting(value: unknown): Record<string, unknown> {
  const demand = value as Record<string, { value: number; parts: Record<string, number> }>;
  const out: Record<string, unknown> = {};
  for (const bar of DEMAND_BARS) {
    const state = demand[bar] as { value: number; parts: Record<string, number> };
    const parts: Record<string, number> = {};
    // Version 32's parts: today's but the tax part version 35 adds and the freight delay part version 45 adds.
    for (const name of DEMAND_PARTS[bar]) if (name !== "tax" && name !== "freightDelay") parts[name] = state.parts[name] ?? 0;
    out[bar] = { value: state.value, parts };
  }
  return out;
}


/** The ledger lines of versions 30 to 32: 18, with no mixed charge line. */
const VERSION_31_LINES = 18;
/** Where version 33 puts the mixed charge line: after the four tax and four charge lines. Fixed, so a later change of lines cannot move it. */
const VERSION_33_MIXED_LINE = 8;

/** What version 30 gave a city saved before the treasury: `treasury` as its opening balance, an empty ledger of version 30's lines and the tax rates at their defaults. */
function version30Budget(treasury: number): Record<string, unknown> {
  return {
    treasury,
    opening: treasury,
    month: new Float64Array(VERSION_31_LINES),
    lastMonth: new Float64Array(VERSION_31_LINES),
    taxRates: Float64Array.from(ECONOMY_SLIDERS, (slider) => ECONOMY.taxRates[slider].default),
  };
}

/** `ledger` of version 32's lines with the mixed charge line version 33 adds, at 0, in its place after the industrial charge. */
function withMixedChargeLine(ledger: Float64Array): Float64Array {
  const at = VERSION_33_MIXED_LINE;
  const out = new Float64Array(ledger.length + 1);
  out.set(ledger.subarray(0, at), 0);
  out.set(ledger.subarray(at), at + 1);
  return out;
}

/** A version 32 budget with the version 33 fields, in the order a new state has them. */
function budgetWithCharges(value: unknown): Record<string, unknown> {
  const budget = value as Record<string, unknown> & { month: Float64Array; lastMonth: Float64Array };
  return { ...budget, month: withMixedChargeLine(budget.month), lastMonth: withMixedChargeLine(budget.lastMonth), ...chargesAtDefaults() };
}

/** Version 29 statistics with money series of zeros as long as the history, after `next`. */
function statsWithMoney(value: unknown): Record<string, unknown> {
  const stats = value as Record<string, unknown> & { history: Record<string, Int32Array> };
  // A save from before version 18 got its statistics from today's `statsFor`, which has the money already.
  if (stats["money"] !== undefined) return stats;
  return { ...stats, money: emptyMoney(stats.history["population"]?.length ?? 0) };
}

/** A version 28 set of pops with the days of grace version 29 adds, none, in the order a new state has them. */
function popsWithGrace(value: unknown): Record<string, unknown> {
  const pops = value as Record<string, unknown> & { flags: Uint8Array };
  const out: Record<string, unknown> = {};
  // Only the keys the save has and the one this version adds, so a later version's fields are its own migration's to add.
  for (const key of Object.keys(createPops())) {
    if (key === "graceDays") out[key] = new Uint8Array(pops.flags.length);
    else if (key in pops) out[key] = pops[key];
  }
  return out;
}

/** A version 35 set of pops with the marks version 36 adds, none, in the order a new state has them. */
function popsWithDisplacedMarks(value: unknown): Record<string, unknown> {
  const pops = value as Record<string, unknown> & { flags: Uint8Array };
  const n = pops.flags.length;
  const marks: Record<string, unknown> = { displacedBy: new Uint8Array(n), displacedTick: new Int32Array(n), displacedWith: new Uint16Array(n) };
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(createPops())) {
    if (key in marks) out[key] = marks[key];
    else if (key in pops) out[key] = pops[key];
  }
  return out;
}

/** Version 28 statistics with the unemployed workers in their grace, none, and a history of zeros. Totals and history keep `STAT_TOTALS` order. */
function statsWithNewcomers(value: unknown): Record<string, unknown> {
  const stats = value as Record<string, unknown> & { totals: Record<string, number>; history: Record<string, Int32Array> };
  const length = stats.history["population"]?.length ?? 0;
  const totals: Record<string, number> = {};
  const history: Record<string, Int32Array> = {};
  for (const name of STAT_TOTALS) {
    totals[name] = stats.totals[name] ?? 0;
    history[name] = stats.history[name] ?? new Int32Array(length);
  }
  return { ...stats, totals, history };
}

/** The state with `segTierL` and `segTierR` on the network at `NO_TIER`, and both on every row in the undo history. */
function stripTiers(old: Record<string, unknown>): Record<string, unknown> {
  const net = old["roads"] as RoadNetwork;
  const limit = net.segFlags.length;
  // A dead id's row is all zeros, as `removeSegment` leaves it.
  const segTierL = new Int32Array(limit);
  const segTierR = new Int32Array(limit);
  for (let id = 0; id < limit; id++) {
    if (!isSegment(net, id)) continue;
    segTierL[id] = NO_TIER;
    segTierR[id] = NO_TIER;
  }
  const fields: Record<string, unknown> = { ...net, segTierL, segTierR };
  // In the order a new network has its fields, so it saves the same way.
  const roads = Object.fromEntries(Object.keys(createRoadNetwork()).map((key) => [key, fields[key]]));
  const history = (old["undo"] ?? []) as { ops: OldSegOp[] }[];
  const undo = history.map((record) => ({
    ...record,
    ops: record.ops.map((op) => (op.row ? { ...op, row: { ...op.row, tierL: NO_TIER, tierR: NO_TIER } } : op)),
  }));
  return { ...old, roads, undo };
}

/** A version 33 set of buildings with `paid`, none paid for, after `statusSince` as a new state has it. Left as it is when it has one. */
function buildingsWithPaid(value: unknown): Record<string, unknown> {
  const b = value as Record<string, unknown> & { flags: Uint8Array };
  if (b["paid"] !== undefined) return b;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(b)) {
    out[key] = field;
    if (key === "statusSince") out["paid"] = new Uint8Array(b.flags.length);
  }
  return out;
}

/** A version 23 set of buildings with `statusSince`, each building's `builtAt`, after `builtAt` as a new state has it. */
function withStatusSince(value: unknown): Record<string, unknown> {
  const b = value as Record<string, unknown> & { builtAt: Float64Array };
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(b)) {
    out[key] = field;
    if (key === "builtAt") out["statusSince"] = b.builtAt.slice();
  }
  return out;
}

/** A version 22 set of pops with the version 23 fields, in the order a new state has them: no days low, and no plan of departures. */
function popsWithDaysLow(value: unknown): Record<string, unknown> {
  const pops = value as Record<string, unknown> & { flags: Uint8Array };
  const added: Record<string, unknown> = { daysLow: new Uint8Array(pops.flags.length), leaveScore: NO_LEAVING, leaveAtScore: 0 };
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(createPops())) {
    if (key in added) out[key] = added[key];
    else if (key in pops) out[key] = pops[key];
  }
  return out;
}

/** Version 22 statistics with the residents' summed satisfaction, counted from the pops, and its history all zeros. Totals and history keep `STAT_TOTALS` order. */
function statsWithSatisfaction(old: Record<string, unknown>): Record<string, unknown> {
  const stats = old["stats"] as Record<string, unknown> & { totals: Record<string, number>; history: Record<string, Int32Array> };
  const counted = recountTotals({ pops: old["pops"], buildings: old["buildings"] } as unknown as SimState)["residentSatisfaction"] ?? 0;
  const length = stats.history["population"]?.length ?? 0;
  const totals: Record<string, number> = {};
  const history: Record<string, Int32Array> = {};
  for (const name of STAT_TOTALS) {
    // Totals a later version adds are that version's migration's to add.
    if (!(name in stats.totals) && name !== "residentSatisfaction") continue;
    totals[name] = name in stats.totals ? (stats.totals[name] ?? 0) : counted;
    history[name] = stats.history[name] ?? new Int32Array(length);
  }
  return { ...stats, totals, history };
}

/** Version 22 demand bars with the residential bar's satisfaction part, at 0, in `DEMAND_PARTS` order. */
function demandWithSatisfaction(value: unknown): Record<string, unknown> {
  const demand = value as Record<string, { value: number; parts: Record<string, number> }>;
  const residential = demand["residential"] as { value: number; parts: Record<string, number> };
  const parts: Record<string, number> = {};
  for (const name of DEMAND_PARTS.residential) parts[name] = residential.parts[name] ?? 0;
  return { ...demand, residential: { ...residential, parts } };
}

/** A version 11 set of buildings with the back-lot arrays version 12 adds, all 0, one per id. */
function withBackLots(old: unknown): unknown {
  if (typeof old !== "object" || old === null) return old;
  const b = old as Record<string, unknown>;
  const flags = b["flags"];
  const n = flags instanceof Uint8Array ? flags.length : 0;
  const back: Record<string, unknown> = {
    backSeg: new Int32Array(n),
    backSide: new Uint8Array(n),
    backPlace: new Int32Array(n),
    backDir: new Uint8Array(n),
    backDepth: new Uint8Array(n),
  };
  // In the order a new city's buildings have their fields: the back lot
  // after `depth`.
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(b)) {
    out[key] = value;
    if (key === "depth") Object.assign(out, back);
  }
  if (!("depth" in b)) Object.assign(out, back);
  return out;
}

/**
 * The state with a cell anchor on every segment, live or in the undo
 * history: the segment itself, from parameter 0 at node A to 1 at node B.
 * A version 9 save does not say which road a piece was cut from, so each
 * segment starts as its own road. A row whose segment is gone and whose
 * ends the history does not say gets an anchor of zeros; its undo is
 * refused anyway, as it was before.
 */
function cellAnchors(old: Record<string, unknown>): Record<string, unknown> {
  const net = old["roads"] as RoadNetwork;
  const limit = net.segFlags.length;
  const arrays = {
    segAnchorAX: new Float64Array(limit),
    segAnchorAZ: new Float64Array(limit),
    segAnchorCX: new Float64Array(limit),
    segAnchorCZ: new Float64Array(limit),
    segAnchorBX: new Float64Array(limit),
    segAnchorBZ: new Float64Array(limit),
    segAnchorTA: new Float64Array(limit),
    segAnchorTB: new Float64Array(limit),
  };
  const own = (id: number) => {
    const a = net.segA[id] ?? 0;
    const b = net.segB[id] ?? 0;
    return {
      ax: net.nodeX[a] ?? 0,
      az: net.nodeZ[a] ?? 0,
      cx: net.segCX[id] ?? 0,
      cz: net.segCZ[id] ?? 0,
      bx: net.nodeX[b] ?? 0,
      bz: net.nodeZ[b] ?? 0,
      tA: 0,
      tB: 1,
    };
  };
  for (let id = 0; id < limit; id++) {
    if (!isSegment(net, id)) continue;
    const a = own(id);
    arrays.segAnchorAX[id] = a.ax;
    arrays.segAnchorAZ[id] = a.az;
    arrays.segAnchorCX[id] = a.cx;
    arrays.segAnchorCZ[id] = a.cz;
    arrays.segAnchorBX[id] = a.bx;
    arrays.segAnchorBZ[id] = a.bz;
    arrays.segAnchorTB[id] = 1;
  }
  const none = { ax: 0, az: 0, cx: 0, cz: 0, bx: 0, bz: 0, tA: 0, tB: 1 };
  const history = (old["undo"] ?? []) as { ops: OldSegOp[] }[];
  const undo = history.map((record) => ({
    ...record,
    ops: record.ops.map((op) => {
      const row = op.row as (OldRow & { cx: number; cz: number }) | undefined;
      if (op.op === "removeSeg" && row) {
        const anchor = { ax: op["ax"], az: op["az"], cx: row.cx, cz: row.cz, bx: op["bx"], bz: op["bz"], tA: 0, tB: 1 };
        return { ...op, row: { ...row, anchor } };
      }
      if (op.op === "addSeg" && row) return { ...op, row: { ...row, anchor: isSegment(net, op.id) ? own(op.id) : none } };
      return op;
    }),
  }));
  // In the order a new network has its fields, so it saves the same way.
  const fields: Record<string, unknown> = { ...net, ...arrays };
  const roads = Object.fromEntries(Object.keys(createRoadNetwork()).map((key) => [key, fields[key]]));
  return { ...old, roads, undo };
}

type OldRow = Record<string, unknown>;
type OldSegOp = Record<string, unknown> & { op: string; id: number; row?: OldRow };

/**
 * The state with a build order number on every segment, live or in the
 * undo history, and the counter past them all.
 *
 * A version 8 save does not say which road came first, so the numbers are
 * made up in the one order every machine agrees on: live segments in id
 * order from 0. A row in the undo history whose id is live takes that
 * segment's number, which is right for the piece a split left under its
 * parent's id and for a road a command added. A segment the history holds,
 * bulldozed and waiting for its undo, gets the next number, in the order the
 * history removed it, and the record that built it says the same number,
 * so the two undos still apply one after the other. An add whose segment is
 * gone and held by no record cannot be undone anyway, and says 0. Adds are
 * marked as not fresh, so taking one back never moves the counter. No cell
 * exists before version 9, so these numbers change nothing a player built.
 */
function buildOrder(old: Record<string, unknown>): Record<string, unknown> {
  const net = old["roads"] as Omit<RoadNetwork, "segOrder" | "segOrderNext">;
  const live = (id: number) => isSegment(net as RoadNetwork, id);
  const limit = net.segFlags.length;
  const segOrder = new Float64Array(limit);
  let next = 0;
  for (let id = 0; id < limit; id++) if (live(id)) segOrder[id] = next++;
  const history = (old["undo"] ?? []) as { ops: OldSegOp[] }[];
  const held = new Map<number, number>();
  for (const record of history) {
    for (const op of record.ops) if (op.op === "removeSeg" && !live(op.id) && !held.has(op.id)) held.set(op.id, next++);
  }
  const orderOf = (id: number): number => (live(id) ? (segOrder[id] ?? 0) : (held.get(id) ?? 0));
  const undo = history.map((record) => ({
    ...record,
    ops: record.ops.map((op) => {
      if (op.op === "addSeg") return { op: op.op, id: op.id, grown: op["grown"], fresh: false, row: { ...op.row, order: orderOf(op.id) } };
      if (op.op === "removeSeg") return { ...op, row: { ...op.row, order: orderOf(op.id) } };
      return op;
    }),
  }));
  // In the order a new network has its fields, so it saves the same way.
  const fields: Record<string, unknown> = { ...net, segOrder, segOrderNext: next };
  const roads = Object.fromEntries(Object.keys(createRoadNetwork()).map((key) => [key, fields[key]]));
  return { ...old, roads, undo };
}

type OldOp = Record<string, unknown> & { op: string; id: number; row?: { a: number; b: number } };

/**
 * The undo history with the fields version 7 adds, filled in from what the
 * save holds.
 *
 * A removed segment's end nodes are where the network has them now or, for
 * a node that is gone, where the newest record that removed it says it
 * stood. A restyle's ends are found by walking the history backwards from
 * the segment as it is now. Where the save cannot say, as when the id has
 * since gone to another road, the ends are left as ones no road has, and
 * the undo is refused as it should have been.
 */
function opsWithEnds(old: Record<string, unknown>): unknown[] {
  const net = old["roads"] as RoadNetwork;
  const history = (old["undo"] ?? []) as { ops: OldOp[] }[];
  // Where each node that is gone last stood.
  const gone = new Map<number, { x: number; z: number }>();
  for (const record of history) {
    for (const op of record.ops) {
      if (op.op === "removeNode") gone.set(op.id, { x: op["x"] as number, z: op["z"] as number });
    }
  }
  const nodeAt = (id: number): { x: number; z: number } => {
    if (isNode(net, id)) return { x: net.nodeX[id] ?? 0, z: net.nodeZ[id] ?? 0 };
    return gone.get(id) ?? { x: 0, z: 0 };
  };
  // The ends each segment id has at the point the walk has reached, newest
  // change first. Null once the walk passes the change that made the id's
  // current road, since what the id named before that is not in the save.
  const ends = new Map<number, { a: number; b: number } | null>();
  const endsOf = (id: number): { a: number; b: number } | null => {
    if (!ends.has(id)) ends.set(id, isSegment(net, id) ? { a: net.segA[id] ?? 0, b: net.segB[id] ?? 0 } : null);
    return ends.get(id) ?? null;
  };
  const out: unknown[] = new Array<unknown>(history.length);
  for (let r = history.length - 1; r >= 0; r--) {
    const record = history[r] as { ops: OldOp[] };
    const ops: unknown[] = new Array<unknown>(record.ops.length);
    for (let i = record.ops.length - 1; i >= 0; i--) {
      const op = record.ops[i] as OldOp;
      ops[i] = op;
      if (op.op === "removeSeg" && op.row) {
        const a = nodeAt(op.row.a);
        const b = nodeAt(op.row.b);
        ops[i] = { ...op, ax: a.x, az: a.z, bx: b.x, bz: b.z };
        ends.set(op.id, { a: op.row.a, b: op.row.b });
      } else if (op.op === "addSeg") {
        ends.set(op.id, null);
      } else if (op.op === "restyle") {
        const after = endsOf(op.id);
        const before = after === null ? { a: 0, b: 0 } : op["reverse"] ? { a: after.b, b: after.a } : after;
        ops[i] = { ...op, a: before.a, b: before.b };
        if (after !== null) ends.set(op.id, before);
      }
    }
    out[r] = { ...record, ops };
  }
  return out;
}

/**
 * The state with each segment's one level made the level at both its ends:
 * `segLevel` becomes `segLevelA` and `segLevelB`, in the network and in every
 * segment row the undo history holds. A state already in that shape, as one
 * an earlier migration built with today's code, is returned as it is.
 */
function levelsAtBothEnds(old: Record<string, unknown>): Record<string, unknown> {
  const net = old["roads"] as Record<string, unknown> & { segLevel?: Uint8Array };
  if (!net.segLevel) return old;
  const { segLevel, ...rest } = net;
  const fields: Record<string, unknown> = { ...rest, segLevelA: segLevel, segLevelB: Uint8Array.from(segLevel) };
  // In the order a new network has its fields, so it saves the same way.
  const roads = Object.fromEntries(Object.keys(createRoadNetwork()).map((key) => [key, fields[key]]));
  const undo = ((old["undo"] ?? []) as { ops: { row?: Record<string, unknown> }[] }[]).map((record) => ({
    ...record,
    ops: record.ops.map((op) => {
      if (!op.row || !("level" in op.row)) return op;
      const { level, ...row } = op.row;
      return { ...op, row: { ...row, levelA: level, levelB: level } };
    }),
  }));
  return { ...old, roads, undo };
}

/**
 * Brings state from any older snapshot version up to `SNAPSHOT_VERSION`.
 * Refuses versions it does not know, including newer ones.
 */
export function migrateState(old: { version: unknown } & Record<string, unknown>): SimState {
  let state: Record<string, unknown> = old;
  const from = state.version;
  if (typeof from !== "number" || !Number.isInteger(from) || from < 1) {
    throw new RangeError(`unknown snapshot version ${String(from)}`);
  }
  if (from > SNAPSHOT_VERSION) {
    throw new RangeError(
      `snapshot version ${from} is newer than this build, which reads up to ${SNAPSHOT_VERSION}`,
    );
  }
  while ((state.version as number) < SNAPSHOT_VERSION) {
    const migrate = MIGRATIONS[state.version as number];
    if (!migrate) throw new RangeError(`no migration from snapshot version ${String(state.version)}`);
    state = migrate(state);
  }
  return state as unknown as SimState;
}
