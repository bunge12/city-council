import { afterAll, describe, expect, it } from "vitest";
import { withoutBikeTrips, withoutBusTrips, withoutFares, withoutLineCrowds, withoutLinePaths, withoutModeTrips, withoutStations, withoutTrade } from "./before-trade";
import { withoutExpropriations } from "./before-expropriations";
import { withoutTax } from "./before-tax";
import { withoutDisplacedMarks } from "./before-displaced-marks";
import { ASSIGNMENT_JOB, assignmentInput, checkAssignmentOutput, runAssignment, BUILDING_TYPES, LINE, SNAPSHOT_VERSION, buildingJobs, cellAt, findLot, jobsFilled, popsAtHome, TIME_BALANCE, connectionEnd, createBareState, createState, createStops, createLines, createLinePaths, createBusTrips, createLineCrowds, createBikeTrips, hashState, migrateState, popCount, step, submit, travelTimesReady, type SimState } from "../src/index";
import { checkConnections, chooseConnectionSites } from "../src/roads/connections";
import { NO_ROUTE_SECONDS, TRAVEL_ZONES, checkTravelRebuild } from "../src/travel-times";
import { LEVEL_BRIDGE, NONE, NO_TIER, isSegment, addNode, addSegment, createRoadNetwork, isNode, readSegment, removeNode, removeSegment, segmentCount } from "../src/roads/network";
import { terrainOf } from "../src/terrain/cache";
import { createPlans } from "../src/plans/plans";
import { checkUndoHistory } from "../src/undo";
import { DEMAND_BARS, DEMAND_PARTS, createDemand } from "../src/demand/demand";
import { WAITING_PART, demandPull } from "../src/demand/pull";
import { withoutWaiting } from "./before-waiting";
import { withoutCharges } from "./before-charges";
import { withoutMilestones } from "./before-milestones";
import { withoutLoans } from "./before-loans";
import { credited } from "./credited";
import { creditedFor } from "../src/progression/milestones";
import { createJobs } from "../src/jobs/jobs";
import { BACKWARD, FORWARD, TRAFFIC_FIGURES, TRAFFIC_PERIODS, createTraffic, landedPeriods, noBlendAge, noJunctionFactors, noSpill, trafficIndex, trafficVolume } from "../src/traffic/traffic";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { ROAD_TYPES } from "../src/roads/balance";
import { freeFlowTime } from "../src/roads/routing";
import { assignmentOff } from "./assignment-switch";
import { checkBackgroundJobs } from "../src/jobs/jobs";
import { MONEY_SERIES, STAT_TOTALS, createStats, emptyMoney, recountTotals, sampleCount, statsFor } from "../src/stats/stats";
import { CHARGE_ZONES, ECONOMY } from "../src/economy/balance";
import { dailyShare, emptyBudget } from "../src/economy/budget";
import { roadUpkeepPerYear } from "../src/economy/upkeep";
import { addBuilding } from "../src/buildings/buildings";
import { addPop, setPopWork } from "../src/pops/pops";
import { withEnds } from "./seen-ends";
import { withoutSatisfaction } from "./before-satisfaction";
import { withoutVacancy } from "./before-vacancy";
import { withoutCommutes } from "./before-commutes";
import { withEvenDirections, withoutDirections, withoutPeriodFrom } from "./before-directions";
import { withoutFreightDelay } from "./before-freight-delay";

/**
 * `state` as an older version: its fields minus the ones that version did
 * not have. Every version before 10 also lacks the zoning cells and the tick
 * they settle by, every version before 11 the buildings, every version
 * before 13 the grower's plan, every version before 14 the zoning in its
 * undo history, every version before 15 the count of cell commands,
 * every version before 16 the pops, every version before 17 the city
 * centre, every version before 18 the statistics, every version before 19
 * the tick the travel times are ready by and every version before 20 the
 * demand bars. Versions 13 to 20 held the grower's plan, which version 21
 * dropped: they get a new city's, with nothing planned.
 *
 * Every version before 30 had no money (M4-02), and its migration gives a
 * city the starting grant as its opening balance, an empty ledger and money
 * series of zeros. `older` gives `state` the same, in place, before it
 * drops them, so the city a test compares the migrated one with, or steps
 * beside it, is the one the migration means.
 */
/**
 * Takes `state`'s commutes, their totals, the residential bar's commute
 * part and the travel table's copy of congested times to what the version
 * 46 migration gives a city saved before it: none of each, in place. A test
 * that compares a migrated city with `state` calls it on `state` first.
 */
function withNoCommutes(state: SimState): SimState {
  state.pops.commute.fill(0);
  for (const name of ["commuteSeconds", "commuteWorkers"]) {
    state.stats.totals[name] = 0;
    state.stats.history[name]?.fill(0);
  }
  state.demand.residential.parts["commute"] = 0;
  state.travelBasis = null;
  return state;
}

function older(state: SimState, version: number, ...drop: (keyof SimState)[]): { version: number } & Record<string, unknown> {
  const gone: string[] = [...drop];
  // Before version 56 no city kept each period's age or its last road change
  // (M5.7-10, #952), and its migration gives every age at zero and no
  // change. `state` gets the same in place.
  if (version < 56) withNoBlendAge(state);
  // Before version 57 no city kept a factor on its junctions' delays
  // (M5.7-11, #953), and its migration gives none, which reads 1. `state`
  // gets the same in place.
  if (version < 57) withNoJunctionFactors(state);
  // Before version 59 no city kept the delay spilled back (M5.7-12, #954),
  // and its migration gives none, which reads 0. `state` gets the same in
  // place.
  if (version < 58) withNoSpill(state);
  // Before version 50 nothing kept when the travel rebuild started or whether
  // it was dirty (#605), and its migration gives -1, not dirty and no graph.
  // `state` gets the same in place.
  if (version < 50) {
    state.travelStart = -1;
    state.travelDirty = false;
    state.travelGraph = null;
    gone.push("travelStart", "travelDirty", "travelGraph");
  }
  // Before version 46 no pop had a commute, no total counted them, the
  // residential bar had no commute part and the travel table no copy of
  // congested times (M5-15), and its migration gives none of each. `state`
  // gets the same in place.
  // Before version 47 the traffic held each figure both ways together (#568), and its migration splits it evenly. `state` gets the same in place.
  if (version < 47) withEvenDirections(state);
  if (version < 46) {
    withNoCommutes(state);
    gone.push("travelBasis");
  }
  // Before version 37 no city had milestones (M4-12), and its migration
  // credits every one its highest population passed, without grants.
  // `state` gets the same in place.
  if (version < 37) state.milestones = creditedFor(state.stats.highestPopulation);
  // Before version 35 no bar had its tax part (M4-07), and its migration
  // gives each as 0. `state` gets the same in place.
  // Before version 36 no pop was marked displaced (M4-10), and its
  // migration marks none. `state` gets the same in place.
  if (version < 36) {
    state.pops.displacedBy.fill(0);
    state.pops.displacedTick.fill(0);
    state.pops.displacedWith.fill(0);
  }
  if (version < 35) withNoTax(state);
  // Before version 34 nothing kept the expropriations (M4-09), and its
  // migration gives an empty list, no building paid for and undo records that
  // took none. `state` gets the same in place.
  if (version < 34) {
    gone.push("expropriations");
    state.expropriations = [];
    state.buildings.paid.fill(0);
    for (const record of state.undo) record.took = 0;
  }
  // Before version 33 no city had development charges (M4-08), and its
  // migration gives the defaults and an empty mixed charge line. `state`
  // gets the same in place.
  if (version < 33) withNoCharges(state);
  // Before version 32 no bar had its waiting part (#420), and its migration
  // gives each as 0. `state` gets the same in place.
  if (version < 32) withNoWaiting(state);
  // Before version 31 nothing kept the money a command moved (M4-03), and
  // its migration gives every amount as 0. `state` gets the same in place.
  if (version < 31) {
    gone.push("logSpent");
    withNoSpending(state);
  }
  if (version < 30) {
    withOldMoney(state);
    gone.push("budget");
  }
  if (version < 10) gone.push("cells", "cellsReadyAt");
  if (version < 11) gone.push("buildings");
  if (version < 13) gone.push("growth");
  if (version < 15) gone.push("cellReads");
  if (version < 16) gone.push("pops");
  if (version < 17) gone.push("centre");
  if (version < 18) gone.push("stats");
  if (version < 19) gone.push("travelReadyAt");
  if (version < 20) gone.push("demand");
  if (version < 26) gone.push("redevelopedToday");
  if (version < 27) gone.push("travelLast");
  if (version < 44) gone.push("traffic");
  if (version < 42) gone.push("jobs");
  if (version < 41) gone.push("plans");
  // Before version 54 nothing kept the kind of industry built last (#948), and its migration gives a factory. `state` gets the same in place.
  if (version < 54) {
    state.lastIndustry = "factory";
    gone.push("lastIndustry");
  }
  // Before version 61 no city had bus stops (#1057), and its migration gives none.
  if (version < 61) gone.push("stops");
  // Before version 62 no city had bus lines (#1058), and its migration gives none.
  if (version < 62) gone.push("lines");
  let kept: Record<string, unknown> = Object.fromEntries(Object.entries(state).filter(([key]) => !gone.includes(key)));
  // Before version 63 nothing kept the trips by mode (M6-07): no traffic figures, history or output in flight.
  if (version < 63) kept = withoutModeTrips(kept);
  // Before version 65 no line had a path (M6-08): none in state or in an output in flight.
  if (version < 65) kept = withoutLinePaths(kept);
  // Before version 66 no bus carried anyone (M6-09): no bus trips, no riders on a line, none in an output in flight.
  else if (version < 66) kept = withoutBusTrips(kept);
  // Before version 67 no line was full (M6-10): no crowding.
  else if (version < 67) kept = withoutLineCrowds(kept);
  // Before version 68 no stop belonged to a bus station (M6-23).
  else if (version < 68) kept = withoutStations(kept);
  // Before version 69 there were no fares and no transit lines in the ledger (M6-12).
  else if (version < 69) kept = withoutFares(kept);
  // Before version 70 no one rode a bike (M6-11): no trips by bike, none in an output in flight, no bike rows in the travel table.
  else if (version < 70) kept = withoutBikeTrips(kept);
  // Before version 45 the traffic had no figures by zone, and no bar its freight delay part (#480).
  if (version < 45) kept = withoutFreightDelay(kept);
  // Before version 46 no pop had a commute, nor the bar its part, nor the travel table a copy of congested times (M5-15).
  if (version < 46) kept = withoutCommutes(kept);
  // Before version 47 the traffic figures and the travel table's copy of congested times were by segment, not by direction (#568).
  if (version < 47) kept = withoutDirections(kept);
  // Before version 49 the traffic did not keep which job last routed each period (#569).
  else if (version < 49) kept = withoutPeriodFrom(kept);
  // withoutWaiting takes out version 33's and 34's fields as well, and withoutCharges version 34's.
  if (version < 32) kept = withoutWaiting(kept);
  else if (version < 33) kept = withoutCharges(kept);
  // Before version 34 no building was marked paid for, and no undo record counted what it took (M4-09).
  else if (version < 34) kept = withoutExpropriations(kept);
  else if (version < 35) kept = withoutTax(kept);
  // Before version 36 no pop carried a displacement mark (M4-10).
  else if (version < 36) kept = withoutDisplacedMarks(kept);
  // Before version 37 no city had milestones (M4-12).
  else if (version < 37) kept = withoutMilestones(kept);
  // Before version 38 no city had loans (M4-11).
  else if (version < 38) kept = withoutLoans(kept);
  if (version < 31) {
    kept["undo"] = state.undo.map((record) => {
      const { spent, ...rest } = record;
      void spent;
      return rest;
    });
  }
  if (version < 30 && typeof kept["stats"] === "object" && kept["stats"] !== null) {
    const { money, ...stats } = kept["stats"] as SimState["stats"];
    void money;
    kept["stats"] = stats;
  }
  // Before version 28 no segment kept the tiers of its strips (#341).
  if (version < 28 && kept["roads"]) {
    const { segTierL, segTierR, ...roads } = kept["roads"] as SimState["roads"];
    void segTierL;
    void segTierR;
    kept["roads"] = roads;
    if (Array.isArray(kept["undo"])) {
      kept["undo"] = (kept["undo"] as SimState["undo"]).map((record) => ({
        ...record,
        ops: record.ops.map((op) => {
          if (!("row" in op)) return op;
          const { tierL, tierR, ...row } = op.row;
          void tierL;
          void tierR;
          return { ...op, row };
        }),
      }));
    }
  }
  // Before version 14 a ZoneCells left no undo record and no record held zoning.
  if (version < 14 && Array.isArray(kept["undo"])) {
    kept["undo"] = withoutZones(kept["undo"] as SimState["undo"]).map((record) => {
      const { zones, ...rest } = record;
      void zones;
      return rest;
    });
  }
  if (version >= 13 && version < 21) kept["growth"] = { quota: 0, day: -1, deadline: 0, free: 0, used: 0 };
  // Before version 29 no pop had days of grace, and no total counted the unemployed in them (#361).
  if (version < 29) {
    if (typeof kept["pops"] === "object" && kept["pops"] !== null) {
      const { graceDays, ...pops } = kept["pops"] as Record<string, unknown>;
      void graceDays;
      kept["pops"] = pops;
    }
    if (typeof kept["stats"] === "object" && kept["stats"] !== null) {
      const stats = kept["stats"] as SimState["stats"];
      const { workersUnemployedNew, ...totals } = stats.totals;
      const { workersUnemployedNew: series, ...history } = stats.history;
      void workersUnemployedNew;
      void series;
      kept["stats"] = { ...stats, totals, history };
    }
  }
  // Before version 22 the pops had no plan of arrivals.
  if (version < 22 && typeof kept["pops"] === "object" && kept["pops"] !== null) {
    const { owed, ...pops } = kept["pops"] as Record<string, unknown>;
    void owed;
    kept["pops"] = pops;
  }
  // Before version 25 the pops had no queue of displaced pops.
  if (version < 25 && typeof kept["pops"] === "object" && kept["pops"] !== null) {
    const { displaced, ...pops } = kept["pops"] as Record<string, unknown>;
    void displaced;
    kept["pops"] = pops;
  }
  // Before version 23 nothing kept satisfaction but the pops' scores.
  if (version < 23) return { ...withoutSatisfaction(kept), version };
  // Before version 24 no building said when it became what it is.
  if (version < 24) return { ...withoutVacancy(kept), version };
  return { ...kept, version };
}

/** Gives `state`, in place, the money the version 30 migration gives a city saved before it, and returns it. */
function withOldMoney(state: SimState): SimState {
  state.budget = emptyBudget(ECONOMY.startingGrant);
  state.stats.money = emptyMoney(sampleCount(state.stats));
  return withNoSpending(state);
}

/**
 * Gives `state`, in place, the tax parts the version 35 migration gives a
 * city saved before it: each at 0, the bar reading what it did. Takes the
 * part's value off the bar so the bar is still the sum of its parts.
 */
function withNoTax(state: SimState): SimState {
  for (const bar of DEMAND_BARS) {
    const b = state.demand[bar];
    b.value -= b.parts["tax"] ?? 0;
    b.parts["tax"] = 0;
  }
  return state;
}

/** Gives `state`, in place, the development charges the version 33 migration gives a city saved before it, and returns it. */
function withNoCharges(state: SimState): SimState {
  if (state.budget.month[LINE.chargeMixed] !== 0 || state.budget.lastMonth[LINE.chargeMixed] !== 0) throw new Error("a city from before version 33 paid no mixed charge");
  state.budget.chargeRates = Float64Array.from(CHARGE_ZONES, (zone) => ECONOMY.developmentCharges[zone].default);
  return state;
}

/**
 * Gives `state`, in place, the demand the version 32 migration gives a city
 * saved before it: each bar's waiting part at 0, the bar reading what it
 * pulled (#420). Returns it.
 */
function withNoWaiting(state: SimState): SimState {
  for (const bar of DEMAND_BARS) {
    const b = state.demand[bar];
    const name = WAITING_PART[bar];
    b.value -= b.parts[name] ?? 0;
    b.parts[name] = 0;
  }
  return state;
}

/** Gives `state`, in place, the amounts the version 31 migration gives a city saved before it, all 0, and returns it. */
function withNoSpending(state: SimState): SimState {
  state.logSpent = state.log.map(() => 0);
  // Last on each record, where the migration puts it: the hash reads keys in order.
  state.undo = state.undo.map((record) => {
    const { spent, ...rest } = record;
    void spent;
    return { ...rest, spent: 0 };
  });
  return state;
}

/** An undo history as the version 14 migration leaves it, from one of today's: no ZoneCells records, and no zoning on any other. */
function withoutZones(undo: SimState["undo"]): SimState["undo"] {
  return undo
    .filter((r) => r.type !== "ZoneCells")
    .map((record) => {
      const { painted, ...rest } = record;
      void painted;
      return { ...rest, zones: new Int32Array(0) };
    });
}

/** Gives `state`, in place, the blend the version 56 migration gives a city saved before it (#952): every age at zero, no road change. Returns it. */
function withNoBlendAge(state: SimState): SimState {
  state.traffic = { ...state.traffic, ...noBlendAge() };
  return state;
}

/** Gives `state`, in place, the junction factors the version 57 migration gives a city saved before it (#953): none. Returns it. */
function withNoJunctionFactors(state: SimState): SimState {
  state.traffic = { ...state.traffic, ...noJunctionFactors() };
  return state;
}

/** Gives `state`, in place, the delay spilled back the version 59 migration gives a city saved before it (#954): none. Returns it. */
function withNoSpill(state: SimState): SimState {
  state.traffic = { ...state.traffic, ...noSpill() };
  return state;
}

/** `state` as a version 12 save of it migrates to. */
function asMigrated(state: SimState): SimState {
  return {
    ...state,
    budget: emptyBudget(ECONOMY.startingGrant),
    undo: withoutZones(state.undo),
    centre: { x: 0, z: 0, weight: 0, due: state.tick },
    stats: statsFor(state),
    demand: createDemand(),
    redevelopedToday: 0,
    travelLast: null,
  };
}

/** Along the north side of a street at z 4600 from x 4200, adds at each free place the building `findLot` picks there, with the most residents its type holds, and returns their ids. */
function growAll(state: SimState): number[] {
  const built: number[] = [];
  for (let p = 0; p < 50; p++) {
    const cell = cellAt(state, 4200 + 8 * p + 4, 4591);
    if (!cell) continue;
    const found = findLot(state, { segment: cell.segment, side: cell.side, place: cell.place, depth: cell.depth });
    const type = found.ok ? BUILDING_TYPES[found.lot.type] : undefined;
    if (!found.ok || !type) continue;
    built.push(addBuilding(state, { ...found.lot, residents: type.residents[1], variant: 0 }));
  }
  return built;
}

/** Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000) (build-road.test.ts). */
const SEED_WITH_FLAT_GROUND = 2026;

// These tests build a city on today's code and take out what a version
// added to make a save of that version. A city of a version before 44 never
// ran the daily assignment job (#477), so it is off here, as it was for
// every one of them until #478 turned it on.
afterAll(assignmentOff());

describe("the version 55 migration (#956)", () => {
  const v54 = (parts: Record<string, number>) => {
    const zero = { value: 0, parts: {} };
    const value = Object.values(parts).reduce((a, b) => a + b, 0);
    return { version: 54, demand: { residential: zero, commercial: zero, office: zero, industrial: { value, parts } } };
  };
  const base = { unemployedWorkers: 30, goodsNeeded: 20, openOfficeJobs: 0, freightDelay: 0, tax: 0 };

  it("puts imports at 0 where goodsNeeded was, and the route part takes away no more than is left, so the bar stays at 0 with no road out", () => {
    const state = migrateState(v54({ ...base, outsideRoute: -50, jobsOpen: 0 }) as never);
    const industrial = state.demand.industrial;
    expect(Object.keys(industrial.parts)).toEqual(["unemployedWorkers", "imports", "openOfficeJobs", "freightDelay", "tax", "outsideRoute", "jobsOpen"]);
    expect(industrial.parts["imports"]).toBe(0);
    expect(industrial.parts["outsideRoute"]).toBe(-30);
    expect(industrial.value).toBe(0);
  });

  it("holds the waiting part to what the other parts add, so the bar never reads below 0 for it", () => {
    const state = migrateState(v54({ ...base, outsideRoute: 0, jobsOpen: -45 }) as never);
    expect(state.demand.industrial.parts["jobsOpen"]).toBe(-30);
    expect(state.demand.industrial.value).toBe(0);
    const partly = migrateState(v54({ ...base, outsideRoute: 0, jobsOpen: -10 }) as never);
    expect(partly.demand.industrial.parts["jobsOpen"]).toBe(-10);
    expect(partly.demand.industrial.value).toBe(20);
  });
});

describe("the version 58 migration (#1001)", () => {
  it("gives a city whose last pass landed earlier passes that copy its times, with no weight, so its cars drive the last pass's routes", () => {
    const routed = Float64Array.from({ length: 2 * TRAFFIC_FIGURES }, (_, i) => 10 + i);
    const { routedEarlier, routedEarliest, passWeight, ...traffic } = { ...createTraffic(2), from: 5, routed };
    void [routedEarlier, routedEarliest, passWeight];
    const state = migrateState({ ...createState(3), version: 57, tick: 10, traffic } as never);
    expect(state.version).toBe(70);
    expect(Array.from(state.traffic.routedEarlier)).toEqual(Array.from(routed));
    expect(Array.from(state.traffic.routedEarliest)).toEqual(Array.from(routed));
    expect(state.traffic.routedEarlier).not.toBe(state.traffic.routed);
    expect(Array.from(state.traffic.passWeight)).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("gives a city with no landing empty earlier passes and no weight", () => {
    const { routedEarlier, routedEarliest, passWeight, ...traffic } = createTraffic(2);
    void [routedEarlier, routedEarliest, passWeight];
    const state = migrateState({ ...createState(3), version: 57, traffic } as never);
    expect(state.traffic.routedEarlier.length).toBe(0);
    expect(Array.from(state.traffic.passWeight)).toEqual(new Array(3 * TRAFFIC_PERIODS).fill(0));
  });
});

describe("the version 69 migration (M6-12, #1066)", () => {
  it("puts a version 68 ledger's lines in their places, with the transit lines at 0 and the fare at its default", () => {
    const fresh = createState(3);
    // Version 68's 19 lines, each holding a figure of its own, and a treasury they add up to.
    const old = (base: number) => Float64Array.from({ length: 19 }, (_, i) => base + i);
    const { fare, lineMonth, lineLastMonth, ...rest } = fresh.budget;
    void [fare, lineMonth, lineLastMonth];
    const month = old(100);
    const lastMonth = old(500);
    let income = 0;
    let expenses = 0;
    for (let i = 0; i < 19; i++) {
      if (i < 11) income += month[i] ?? 0;
      else expenses += month[i] ?? 0;
    }
    const budget = { ...rest, month, lastMonth, opening: 1_000_000, treasury: 1_000_000 + income - expenses };
    const state = migrateState({ ...withoutFares(fresh, 68), budget } as never);
    expect(state.version).toBe(70);
    expect(state.budget.fare).toBe(ECONOMY.transit.fareCents);
    expect(Object.keys(state.budget).slice(-3)).toEqual(["fare", "lineMonth", "lineLastMonth"]);
    expect(state.budget.lineMonth).toEqual(new Float64Array(0));
    expect(state.budget.lineLastMonth).toEqual(new Float64Array(0));
    for (const [ledger, base] of [[state.budget.month, 100], [state.budget.lastMonth, 500]] as const) {
      expect(ledger.length).toBe(21);
      // Every old line keeps its figure under its name; only the two new ones are 0.
      expect(ledger[LINE.taxResidential]).toBe(base);
      expect(ledger[LINE.loansTaken]).toBe(base + 10);
      expect(ledger[LINE.transitFares]).toBe(0);
      expect(ledger[LINE.construction]).toBe(base + 11);
      expect(ledger[LINE.otherSpending]).toBe(base + 18);
      expect(ledger[LINE.transitOperating]).toBe(0);
    }
    // The treasury still adds up, so the save loads.
    expect(state.budget.treasury).toBe(budget.treasury);
    expect(hashState(withoutFares(state, 68))).toBe(hashState({ ...withoutFares(fresh, 68), budget } as never));
  });

  it("leaves a budget that already has a fare as it is, so a new state stamped with an old version keeps 21 lines", () => {
    const fresh = createState(3);
    const state = migrateState({ ...fresh, version: 68 } as never);
    expect(state.budget.month.length).toBe(21);
    expect(state.budget.fare).toBe(fresh.budget.fare);
  });
});

describe("the version 70 migration (M6-11, #1065)", () => {
  it("gives a last whole travel table bike rows that reach nothing and no bike sources, after its car rows", () => {
    const Z = TRAVEL_ZONES;
    const table = new Uint16Array(Z * Z).fill(7);
    const sources = new Int32Array(Z).fill(3);
    const state = migrateState({ ...createState(3), version: 69, tick: 10, travelLast: { table, sources, tick: 9 }, bikeTrips: undefined } as never);
    const last = state.travelLast as { table: Uint16Array; sources: Int32Array; tick: number };
    expect(last.table.length).toBe(2 * Z * Z);
    expect(Array.from(last.table.subarray(0, Z * Z)).every((t) => t === 7)).toBe(true);
    expect(Array.from(last.table.subarray(Z * Z)).every((t) => t === NO_ROUTE_SECONDS)).toBe(true);
    expect(Array.from(last.sources.subarray(0, Z)).every((n) => n === 3)).toBe(true);
    expect(Array.from(last.sources.subarray(Z)).every((n) => n === NONE)).toBe(true);
    expect(last.tick).toBe(9);
    expect(state.bikeTrips).toEqual(createBikeTrips());
  });

  it("leaves a state that already has its bikes as it is, so a new state stamped with an old version keeps its bike rows and trips", () => {
    const Z = TRAVEL_ZONES;
    const table = new Uint16Array(2 * Z * Z).fill(7);
    const sources = new Int32Array(2 * Z).fill(3);
    const bikeTrips = { ...createBikeTrips(), from: 5 };
    const state = migrateState({ ...createState(3), version: 69, tick: 10, travelLast: { table, sources, tick: 9 }, bikeTrips } as never);
    expect(state.version).toBe(70);
    expect(state.travelLast).toEqual({ table, sources, tick: 9 });
    expect(state.bikeTrips).toEqual(bikeTrips);
    expect(Object.keys(state).at(-1)).toBe("bikeTrips");
    // And from further back, as the scale cities' bench opens a new city stamped version 50.
    const fresh = createState(3);
    const older = migrateState({ ...fresh, version: 50, travelLast: { table, sources, tick: 0 } } as never);
    expect(older.travelLast).toEqual({ table, sources, tick: 0 });
  });

  it("gives a dirty rebuild's graph no edge a bike rides and no bike source", () => {
    const Z = TRAVEL_ZONES;
    const travelGraph = {
      first: Int32Array.from([0, 1, 2]),
      to: Int32Array.from([1, 0]),
      time: Float64Array.from([5, 5]),
      zoneOf: Int32Array.from([0, -1]),
      sources: new Int32Array(Z).fill(NONE),
      compactSources: new Int32Array(Z).fill(-1),
      secondSources: new Int32Array(Z).fill(-1),
    };
    const state = migrateState({ ...createState(3), version: 69, tick: 10, travelReadyAt: 20, travelStart: 1, travelDirty: true, travelGraph } as never);
    const graph = state.travelGraph as NonNullable<SimState["travelGraph"]>;
    expect(Array.from(graph.bikeTime)).toEqual([Infinity, Infinity]);
    expect(Array.from(graph.bikeZoneOf)).toEqual([-1, -1]);
    expect(graph.sources.length).toBe(2 * Z);
    expect(graph.bikeSources.length).toBe(Z);
    expect(checkTravelRebuild(state.travelStart, state.travelDirty, state.travelGraph, state.tick, state.travelReadyAt)).toBeNull();
  });
});

describe("migrateState", () => {
  it("upgrades a version 1 state by adding an empty activity log and an empty road network", () => {
    const v1 = {
      version: 1,
      tick: 42,
      seed: 5,
      rng: createBareState(5).rng,
      speed: 2,
      pending: [],
    };
    const state = migrateState(v1);
    expect(SNAPSHOT_VERSION).toBe(70);
    const fresh = createState(5);
    expect(state).toEqual({
      ...v1,
      version: SNAPSHOT_VERSION,
      log: [],
      logOffset: 0,
      roads: fresh.roads,
      undo: [],
      connections: fresh.connections,
      balance: "",
      cells: fresh.cells,
      cellsReadyAt: 0,
      buildings: fresh.buildings,
      cellReads: 0,
      pops: fresh.pops,
      centre: { x: 0, z: 0, weight: 0, due: 42 },
      stats: createStats(),
      travelReadyAt: 0,
      demand: createDemand(),
      redevelopedToday: 0,
      travelLast: null,
      budget: emptyBudget(ECONOMY.startingGrant),
      logSpent: [],
      expropriations: [],
      milestones: new Int32Array(0),
      plans: createPlans(),
      jobs: createJobs(),
      traffic: fresh.traffic,
      travelBasis: null,
      travelStart: -1,
      travelDirty: false,
      travelGraph: null,
      lastIndustry: "factory",
      stops: createStops(),
      lines: createLines(),
      linePaths: createLinePaths(),
      busTrips: createBusTrips(),
      lineCrowds: createLineCrowds(),
      bikeTrips: createBikeTrips(),
    });
    expect(() => hashState(state)).not.toThrow();
  });

  it("upgrades a version 2 state by adding a road network with only the outside connections", () => {
    const v2 = older(createBareState(9), 2, "roads", "undo", "connections", "balance");
    const state = migrateState(v2);
    const fresh = createState(9);
    expect(state).toEqual({
      ...v2,
      version: SNAPSHOT_VERSION,
      roads: fresh.roads,
      undo: [],
      connections: fresh.connections,
      balance: "",
      cells: fresh.cells,
      cellsReadyAt: 0,
      buildings: fresh.buildings,
      cellReads: 0,
      pops: fresh.pops,
      centre: { x: 0, z: 0, weight: 0, due: 0 },
      stats: createStats(),
      travelReadyAt: 0,
      demand: createDemand(),
      redevelopedToday: 0,
      travelLast: null,
      budget: emptyBudget(ECONOMY.startingGrant),
      logSpent: [],
      expropriations: [],
      milestones: new Int32Array(0),
      plans: createPlans(),
      jobs: createJobs(),
      traffic: fresh.traffic,
      travelBasis: null,
      travelStart: -1,
      travelDirty: false,
      travelGraph: null,
      lastIndustry: "factory",
      stops: createStops(),
      lines: createLines(),
      linePaths: createLinePaths(),
      busTrips: createBusTrips(),
      lineCrowds: createLineCrowds(),
      bikeTrips: createBikeTrips(),
    });
    expect(() => hashState(state)).not.toThrow();
  });

  it("upgrades a version 3 state by adding an empty undo history", () => {
    const state = migrateState(older(createBareState(9), 3, "undo", "connections", "balance"));
    expect(state.undo).toEqual([]);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    expect(() => hashState(state)).not.toThrow();
  });

  it("upgrades a version 4 state by adding the connections a new city of its seed gets", () => {
    const state = migrateState(older(createBareState(9), 4, "connections", "balance"));
    // All but the balance stamp, which an old save does not have.
    expect(hashState(state)).toBe(hashState({ ...asMigrated(createState(9)), balance: "" }));
  });

  it("keeps a version 4 city's own roads and ids, and places its connections clear of them", () => {
    const seed = 2026;
    const v4 = createBareState(seed);
    // A street right where a new city of this seed has its first connection.
    const first = chooseConnectionSites(createRoadNetwork(), terrainOf(seed), seed)[0];
    if (!first) throw new Error("seed 2026 has no connection");
    // Across the middle of the stub that site would have.
    const mx = (first.x + first.innerX) / 2;
    const mz = (first.z + first.innerZ) / 2;
    const px = (first.innerZ - first.z) / 200;
    const pz = (first.x - first.innerX) / 200;
    const a = addNode(v4.roads, mx + 50 * px, mz + 50 * pz, 10);
    const b = addNode(v4.roads, mx - 50 * px, mz - 50 * pz, 10);
    const street = addSegment(v4.roads, a, b, { type: 0 });
    const state = migrateState(older(v4, 4, "connections", "balance"));
    expect(checkConnections(state.connections, state.roads)).toBeNull();
    expect(state.connections.length).toBeGreaterThanOrEqual(2);
    expect(isNode(state.roads, a) && isNode(state.roads, b)).toBe(true);
    expect(state.roads.segA[street]).toBe(a);
    expect(segmentCount(state.roads)).toBe(1 + state.connections.length);
    // The blocked site is not used.
    for (const edge of state.connections) {
      expect([state.roads.nodeX[edge], state.roads.nodeZ[edge]]).not.toEqual([first.x, first.z]);
      expect(connectionEnd(state.roads, edge)).toBeGreaterThan(b);
    }
  });

  it("upgrades a version 5 state by giving each segment its level at both ends, in the network and the undo history", () => {
    const state = createState(9);
    const net = state.roads;
    const a = addNode(net, 1000, 1000, 10);
    const b = addNode(net, 1100, 1000, 10);
    addSegment(net, a, b, { type: 0, level: LEVEL_BRIDGE });
    // The version 5 shape: one level per segment and per undo row.
    const roads5: Record<string, unknown> = { ...net, segLevel: net.segLevelA };
    delete roads5["segLevelA"];
    delete roads5["segLevelB"];
    const row = { a, b, type: 0, network: 0, level: LEVEL_BRIDGE, flags: 1, cx: 1050, cz: 1000, length: 100 };
    const undo5 = [{ playerId: "p1", entry: 0, type: "BuildRoad", ops: [{ op: "addNode", id: a, grown: true }, { op: "addSeg", id: 9, grown: true, row }] }];
    const migrated = migrateState({ ...older(state, 5, "roads", "undo"), roads: roads5, undo: undo5 });
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(Object.keys(migrated.roads)).toEqual(Object.keys(createRoadNetwork()));
    expect(migrated.roads).toEqual(net);
    expect(migrated.undo[0]?.ops[0]).toEqual({ op: "addNode", id: a, grown: true });
    const want: Record<string, unknown> = { ...row, levelA: LEVEL_BRIDGE, levelB: LEVEL_BRIDGE };
    delete want["level"];
    // Version 9 adds a build order. No segment 9 is live or held, so the
    // add cannot be undone and says 0, and it is not fresh.
    want["order"] = 0;
    // Version 10 adds a cell anchor. Segment 9 is gone, so its ends are not known.
    want["anchor"] = { ax: 0, az: 0, cx: 0, cz: 0, bx: 0, bz: 0, tA: 0, tB: 1 };
    // Version 28 adds the strips' tiers: none fronted a block.
    want["tierL"] = NO_TIER;
    want["tierR"] = NO_TIER;
    expect(migrated.undo[0]?.ops[1]).toEqual({ op: "addSeg", id: 9, grown: true, fresh: false, row: want });
  });

  it("upgrades a version 6 state by giving each undo op the ends of the road it means", () => {
    const state = createState(9);
    const net = state.roads;
    const a = addNode(net, 1000, 1000, 10);
    const b = addNode(net, 1100, 1000, 10);
    const c = addNode(net, 1100, 1100, 10);
    // Segment `kept` was reversed twice and upgraded once. Segment `lost`
    // stood from b to c and was bulldozed, and so was node c after it.
    const kept = addSegment(net, a, b, { type: 1 });
    const lost = addSegment(net, b, c, { type: 0 });
    const lostRow = readSegment(net, lost);
    removeSegment(net, lost);
    removeNode(net, c);
    const undo6 = [
      { playerId: "p1", entry: 0, type: "UpgradeRoad", ops: [{ op: "restyle", id: kept, from: 2, to: 2, reverse: true }] },
      { playerId: "p2", entry: 1, type: "BulldozeRoad", ops: [{ op: "removeSeg", id: lost, row: lostRow, atA: 0, atB: 0 }, { op: "removeNode", id: c, x: 1100, z: 1100, height: 10, flags: 1 }] },
      { playerId: "p1", entry: 2, type: "UpgradeRoad", ops: [{ op: "restyle", id: kept, from: 2, to: 2, reverse: true }] },
      { playerId: "p1", entry: 3, type: "UpgradeRoad", ops: [{ op: "restyle", id: kept, from: 2, to: 1, reverse: false }] },
      // A restyle of an id that names no road any more.
      { playerId: "p3", entry: 4, type: "UpgradeRoad", ops: [{ op: "restyle", id: lost, from: 0, to: 1, reverse: false }] },
    ];
    const migrated = migrateState({ ...older(state, 6, "undo"), undo: undo6 });
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(migrated.roads).toEqual(net);
    const ops = migrated.undo.map((r) => r.ops[0]);
    // Walking back from the road as it is: a to b now, so b to a before the
    // newest reverse, and a to b before the oldest.
    expect(ops[3]).toMatchObject({ op: "restyle", a, b });
    expect(ops[2]).toMatchObject({ op: "restyle", a: b, b: a });
    expect(ops[0]).toMatchObject({ op: "restyle", a, b });
    // The removed segment's ends: b where it stands, c where its record says it stood.
    expect(ops[1]).toMatchObject({ op: "removeSeg", ax: 1100, az: 1000, bx: 1100, bz: 1100 });
    expect(migrated.undo[1]?.ops[1]).toEqual(undo6[1]?.ops[1]);
    // Ends no road has, so that undo is refused.
    expect(ops[4]).toMatchObject({ op: "restyle", a: 0, b: 0 });
  });

  it("upgrades a version 7 state by adding an empty balance stamp", () => {
    const state = createState(9);
    const migrated = migrateState(older(state, 7, "balance"));
    expect(migrated).toEqual({ ...asMigrated(state), balance: "" });
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
  });

  it("upgrades a version 9 state by giving every zonable road its cells, unzoned", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    expect(state.cells.zone.length).toBe(24 * 2 * 6);
    const migrated = migrateState(older(state, 9));
    expect(migrated).toEqual(asMigrated(state));
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
  });

  it("upgrades a version 10 state by adding the buildings, none of them", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const migrated = migrateState(older(state, 10));
    expect(migrated).toEqual(asMigrated(state));
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(migrated.buildings.flags).toHaveLength(0);
    expect(migrated.buildings.free).toHaveLength(0);
  });

  it("upgrades a version 11 state by giving every building an empty back lot", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    for (let i = 0; i < 3 * 100; i++) step(state);
    const b = state.buildings;
    expect(b.flags.length).toBeGreaterThan(0);
    // The version 11 shape: no back-lot arrays.
    const backKeys = ["backSeg", "backSide", "backPlace", "backDir", "backDepth"];
    const buildings11 = Object.fromEntries(Object.entries(b).filter(([key]) => !backKeys.includes(key)));
    const migrated = migrateState({ ...older(state, 11, "buildings"), buildings: buildings11 });
    expect(migrated).toEqual(asMigrated(state));
    expect(Object.keys(migrated.buildings)).toEqual(Object.keys(b));
    for (const key of backKeys) expect(Array.from(migrated.buildings[key as "backSeg"]).every((v) => v === 0), key).toBe(true);
    expect(hashState(migrated)).toBe(hashState(asMigrated(state)));
  });

  it("upgrades a version 12 state mid-day, and grows on as a city that never had a plan", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    const day = TIME_BALANCE.ticksPerDay;
    while (state.tick < 2 * day + 40) step(state);
    const migrated = migrateState(older(state, 12));
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect("growth" in migrated).toBe(false);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(hashState(migrated)).toBe(hashState(asMigrated(state)));
    // Its bars start again from 0 (version 20), and the pull from outside
    // brings them back above it within the day, so the street keeps growing.
    const count = () => Array.from(migrated.buildings.flags).filter(Boolean).length;
    const before = count();
    while (migrated.tick < 4 * day) step(migrated);
    expect(migrated.demand.residential.value).toBeGreaterThan(0);
    expect(count()).toBeGreaterThan(before);
  });

  it("upgrades a version 13 state by giving every undo record an empty list of zone journals", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    const send = (seq: number, type: string, payload: unknown) => {
      expect(submit(state, { seq, playerId: "p1", type, payload })).toEqual({ ok: true });
      step(state);
    };
    send(1, "BuildRoad", { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" });
    send(2, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }] });
    const street = state.undo[0]?.ops.find((op) => op.op === "addSeg")?.id ?? -1;
    send(3, "BulldozeRoad", withEnds(state.roads, { segments: [street] }));
    expect(state.undo.map((r) => [r.type, r.zones.length > 0])).toEqual([["BuildRoad", false], ["ZoneCells", true], ["BulldozeRoad", true]]);
    const migrated = migrateState(older(state, 13));
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(migrated.undo.map((r) => [r.type, r.zones])).toEqual([["BuildRoad", new Int32Array(0)], ["BulldozeRoad", new Int32Array(0)]]);
    expect(checkUndoHistory(migrated.undo)).toBeNull();
    // The bulldozed street still comes back, unzoned, as a version 13 city had it.
    expect(submit(migrated, { seq: 4, playerId: "p1", type: "Undo", payload: {} })).toEqual({ ok: true });
    step(migrated);
    expect(migrated.cells.zone.length).toBeGreaterThan(0);
    expect(migrated.cells.zone.every((z) => z === 0)).toBe(true);
  });

  it("upgrades a version 18 state by adding no rebuild of the travel times under way, so they read at once", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const migrated = migrateState(older(state, 18));
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(migrated.travelReadyAt).toBe(0);
    expect(travelTimesReady(migrated)).toBe(true);
    expect(hashState(migrated)).toBe(hashState({ ...state, travelReadyAt: 0, demand: createDemand(), travelLast: null }));
  });

  it("upgrades a version 19 city by adding the demand bars at 0, which take their first step on the next day's first tick", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    while (state.tick < 150) step(state);
    // The bars a city of this age has: the pull from outside, a day's share in.
    expect(state.demand.residential.value).toBeGreaterThan(0);
    const migrated = migrateState(older(state, 19));
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(migrated.demand).toEqual(createDemand());
    expect(hashState(migrated)).toBe(hashState({ ...state, demand: createDemand() }));
    while (migrated.tick <= 200) step(migrated);
    // On day 2 the migrated city takes its first step and the other its second.
    expect(migrated.demand.residential.value).toBeGreaterThan(0);
    expect(migrated.demand.residential.value).toBeLessThan(state.demand.residential.value + 1e-9);
  });

  it("upgrades a version 20 city by dropping the grower's plan, and grows on as one that never had it", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    while (state.tick < 250) step(state);
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v20 = older(structuredClone(withOldMoney(state)), 20);
    v20["growth"] = { quota: 40, day: 2, deadline: 30, free: 48, used: 3 };
    const migrated = migrateState(v20);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect("growth" in migrated).toBe(false);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(hashState(migrated)).toBe(hashState(state));
    // Whatever the plan said, the grower follows the bars from here.
    while (state.tick < 600) {
      step(state);
      step(migrated);
    }
    expect(hashState(migrated)).toBe(hashState(state));
  });

  it("upgrades a version 26 city by adding no last travel-time table, last in state, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    while (state.tick < 20) step(state);
    expect(state.travelLast).toBeNull();
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v26 = older(structuredClone(withOldMoney(state)), 26);
    expect("travelLast" in v26).toBe(false);
    const migrated = migrateState(v26);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(migrated.travelLast).toBeNull();
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(hashState(migrated)).toBe(hashState(state));
    // Saved mid-rebuild, it still has none: nobody is matched until the rebuild is ready, as before.
    const midRebuild = migrateState({ ...older(structuredClone(withOldMoney(state)), 26), travelReadyAt: state.tick + 50 });
    expect(midRebuild.travelLast).toBeNull();
    expect(midRebuild.travelReadyAt).toBe(state.tick + 50);
  });

  it("upgrades a version 24 city with pops by giving them an empty queue of displaced pops, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    while (state.tick < 250) step(state);
    const homes: number[] = [];
    for (let id = 0; id < state.buildings.flags.length; id++) if (state.buildings.flags[id] && (state.buildings.residents[id] ?? 0) > 0) homes.push(id);
    for (const home of homes) addPop(state, { home, size: 1, education: 0, wealth: 0, children: 0, satisfaction: 60 });
    expect(popCount(state.pops)).toBeGreaterThan(0);
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v24 = older(structuredClone(withOldMoney(state)), 24);
    expect("displaced" in (v24["pops"] as object)).toBe(false);
    const migrated = migrateState(v24);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(Object.keys(migrated.pops)).toEqual(Object.keys(state.pops));
    expect(migrated.pops.displaced).toEqual(new Int32Array(0));
    expect(hashState(migrated)).toBe(hashState(state));
    while (migrated.tick < 600) step(migrated);
    expect(migrated.stats.totals).toEqual(recountTotals(migrated));
  });

  it("upgrades a version 23 city with buildings by giving each the tick it was built as the tick it came into use, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    while (state.tick < 450) step(state);
    const built = Array.from(state.buildings.flags).filter((f) => f !== 0).length;
    expect(built).toBeGreaterThan(1);
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v23 = older(structuredClone(withOldMoney(state)), 23);
    expect("statusSince" in (v23["buildings"] as object)).toBe(false);
    const migrated = migrateState(v23);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(Object.keys(migrated.buildings)).toEqual(Object.keys(state.buildings));
    expect(Array.from(migrated.buildings.statusSince)).toEqual(Array.from(migrated.buildings.builtAt));
    expect(Array.from(migrated.buildings.flags)).toEqual(Array.from(state.buildings.flags));
    // Nothing went vacant in the first days, so it is the city as it was.
    expect(hashState(migrated)).toBe(hashState(state));
    // And it steps on.
    while (migrated.tick < 900) step(migrated);
    expect(migrated.stats.totals).toEqual(recountTotals(migrated));
  });

  it("upgrades a version 22 city with pops by giving them no days low, no plan of departures, the summed satisfaction counted and the bar's part at 0", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    while (state.tick < 250) step(state);
    const homes: number[] = [];
    for (let id = 0; id < state.buildings.flags.length; id++) if (state.buildings.flags[id] && (state.buildings.residents[id] ?? 0) > 0) homes.push(id);
    expect(homes.length).toBeGreaterThan(0);
    for (const [i, home] of homes.entries()) addPop(state, { home, size: 1, education: 0, wealth: 0, children: 0, satisfaction: 10 + i, daysLow: 3 });
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v22 = older(structuredClone(withOldMoney(state)), 22);
    expect("daysLow" in (v22["pops"] as object)).toBe(false);
    const migrated = migrateState(v22);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(Object.keys(migrated.pops)).toEqual(Object.keys(state.pops));
    expect(Array.from(migrated.pops.daysLow).every((d) => d === 0)).toBe(true);
    expect(migrated.pops.leaveScore).toBe(-1);
    expect(migrated.pops.leaveAtScore).toBe(0);
    expect(migrated.stats.totals).toEqual(recountTotals(migrated));
    expect(migrated.stats.totals["residentSatisfaction"]).toBe(state.stats.totals["residentSatisfaction"]);
    expect(Object.keys(migrated.stats.totals)).toEqual(STAT_TOTALS);
    expect(Object.keys(migrated.stats.history)).toEqual(STAT_TOTALS);
    expect(migrated.stats.history["residentSatisfaction"]?.length).toBe(sampleCount(migrated.stats));
    expect(Object.keys(migrated.demand.residential.parts)).toEqual(Object.keys(state.demand.residential.parts));
    expect(migrated.demand.residential.parts["satisfaction"]).toBe(0);
    // Everything else is the city as it was.
    expect(hashState(withoutSatisfaction(migrated))).toBe(hashState(withoutSatisfaction(state)));
    // And it steps on.
    while (migrated.tick < 600) step(migrated);
    expect(migrated.stats.totals).toEqual(recountTotals(migrated));
  });

  it("upgrades a version 21 city by giving its pops a plan of arrivals at 0, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    while (state.tick < 150) step(state);
    const v21 = older(state, 21);
    expect("owed" in (v21["pops"] as object)).toBe(false);
    const migrated = migrateState(v21);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(migrated.pops.owed).toBe(0);
    expect(Object.keys(migrated.pops)).toEqual(Object.keys(state.pops));
    expect(hashState(migrated)).toBe(hashState(state));
  });

  it("upgrades a version 15 state by adding the pops, none of them, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const v15 = older(state, 15);
    expect(v15).not.toHaveProperty("pops");
    const migrated = migrateState(v15);
    // The version 17 migration then adds a city centre, due on the tick it
    // was saved on, and the version 18 one statistics with no history yet.
    // The version 20 one adds the bars at 0, and the version 27 one no last
    // travel-time table, where the step after the street holds one (#313).
    const expected = { ...state, centre: { x: 0, z: 0, weight: 0, due: state.tick }, stats: createStats(), demand: createDemand(), travelLast: null };
    expect(migrated).toEqual(expected);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(migrated.pops.flags).toHaveLength(0);
    expect(migrated.pops.free).toHaveLength(0);
    expect(migrated.pops.sweep).toBe(0);
    expect(hashState(migrated)).toBe(hashState(expected));
  });

  it("upgrades a version 16 state by adding a city centre, none yet, due on its tick", () => {
    const state = createState(9);
    state.tick = 1234;
    const v16 = older(state, 16);
    const migrated = migrateState(v16);
    const { growth, ...kept } = v16;
    void growth;
    expect(migrated).toEqual({ ...kept, version: SNAPSHOT_VERSION, roads: state.roads, buildings: state.buildings, pops: state.pops, centre: { x: 0, z: 0, weight: 0, due: 1234 }, stats: createStats(), travelReadyAt: 0, demand: createDemand(), redevelopedToday: 0, travelLast: null, budget: emptyBudget(ECONOMY.startingGrant), logSpent: [], expropriations: [], milestones: new Int32Array(0), plans: createPlans(), jobs: createJobs(), traffic: createTraffic(state.roads.segFlags.length), travelBasis: null, travelStart: -1, travelDirty: false, travelGraph: null, lastIndustry: "factory", stops: createStops(), lines: createLines(), linePaths: createLinePaths(), busTrips: createBusTrips(), lineCrowds: createLineCrowds(), bikeTrips: createBikeTrips() });
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
  });

  it("upgrades a version 17 city with buildings and pops by counting them, with the history empty until the next month", () => {
    // Credited (M4-12), so it zones densities 2 and 3; `older` gives it the milestones the version 34 migration does.
    const state = credited(createState(SEED_WITH_FLAT_GROUND));
    const send = (type: string, payload: unknown) => {
      expect(submit(state, { seq: state.log.length + 1, playerId: "p1", type, payload })).toEqual({ ok: true });
      step(state);
    };
    send("BuildRoad", { from: { x: 4200, z: 4600 }, to: { x: 4600, z: 4600 }, type: "street" });
    state.speed = 0;
    // On the street's north side: houses from x 4200, shops from x 4300 and an office tower from x 4400.
    const zone = (zone: string, density: number, x0: number, x1: number) =>
      send("ZoneCells", { zone, density, rects: [{ from: { x: x0 + 2, z: 4571 }, to: { x: x1 - 2, z: 4571 }, width: 44 }] });
    zone("residential", 1, 4200, 4296);
    zone("commercial", 2, 4296, 4392);
    zone("office", 3, 4392, 4496);
    const built = growAll(state);
    expect(built.length).toBeGreaterThan(5);
    const homes = built.filter((id) => (state.buildings.residents[id] ?? 0) > 0);
    const work = built.find((id) => buildingJobs(state.buildings, id) >= 10) ?? -1;
    const size = (home: number) => Math.min(4, state.buildings.residents[home] ?? 0);
    for (const home of homes) addPop(state, { home, size: size(home), education: 2, wealth: 0, children: 1, satisfaction: 50 });
    const people = homes.reduce((n, home) => n + size(home), 0);
    const first = homes[0] ?? -1;
    setPopWork(state, popsAtHome(state, first)[0] ?? -1, work);
    state.tick = 31 * TIME_BALANCE.ticksPerDay + 7;
    const v17 = older(state, 17);
    expect(v17).not.toHaveProperty("stats");
    const migrated = migrateState(v17);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    const totals = migrated.stats.totals;
    const t = (name: string) => totals[name] ?? 0;
    const count = (zone: number, density: number) => built.filter((id) => state.buildings.zone[id] === zone && state.buildings.density[id] === density).length;
    expect([count(1, 1), count(2, 2), count(3, 3)].every((n) => n > 0)).toBe(true);
    expect(t("buildingsR1")).toBe(count(1, 1));
    expect(t("buildingsC2")).toBe(count(2, 2));
    expect(t("buildingsO3")).toBe(count(3, 3));
    expect(t("buildingsR1") + t("buildingsC2") + t("buildingsO3")).toBe(built.length);
    expect(STAT_TOTALS.filter((name) => name.startsWith("buildings")).reduce((n, name) => n + t(name), 0)).toBe(built.length);
    expect(t("jobsCommercial") + t("jobsOffice")).toBe(built.reduce((n, id) => n + buildingJobs(state.buildings, id), 0));
    expect(t("population")).toBe(people);
    expect(t("pops")).toBe(homes.length);
    expect(t("popsWithChildren")).toBe(homes.length);
    expect(t("residentsEducationHigh")).toBe(people);
    expect(t("residentsWealthLow")).toBe(people);
    expect(t("workersEmployed")).toBeGreaterThan(0);
    expect(t("filledOffice") + t("filledCommercial")).toBe(jobsFilled(state, work));
    expect(totals).toEqual(recountTotals(state));
    expect(migrated.stats.highestPopulation).toBe(people);
    expect(migrated.stats.year).toEqual({ births: 0, deaths: 0, arrivals: 0, departures: 0 });
    expect(sampleCount(migrated.stats)).toBe(0);
    // Its first sample comes on the first tick of the next month, 1 March.
    migrated.speed = 1;
    const march = (31 + 28) * TIME_BALANCE.ticksPerDay;
    while (migrated.tick < march) step(migrated);
    expect(sampleCount(migrated.stats)).toBe(0);
    step(migrated);
    expect(sampleCount(migrated.stats)).toBe(1);
  });

  it("upgrades a version 29 city by giving it the starting grant, an empty ledger and money series of zeros, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    // Into the second month, so the history holds two samples and the ledger a closed month.
    const day = TIME_BALANCE.ticksPerDay;
    while (state.tick < 33 * day) step(state);
    expect(sampleCount(state.stats)).toBe(2);
    // A version 29 city never paid for its street: no command moved money before version 31.
    withNoSpending(state);
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v29 = older(structuredClone(state), 29);
    expect("budget" in v29).toBe(false);
    expect("money" in (v29["stats"] as object)).toBe(false);
    const migrated = migrateState(v29);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(Object.keys(migrated.stats)).toEqual(Object.keys(state.stats));
    expect(migrated.budget).toEqual(emptyBudget(ECONOMY.startingGrant));
    expect(migrated.budget.treasury).toBe(ECONOMY.startingGrant);
    expect(Object.keys(migrated.stats.money)).toEqual([...MONEY_SERIES]);
    for (const name of MONEY_SERIES) expect(Array.from(migrated.stats.money[name])).toEqual([0, 0]);
    // Apart from the money, the city as it was.
    const { budget, stats, ...rest } = migrated;
    const { budget: wasBudget, stats: wasStats, ...wasRest } = state;
    void budget;
    void wasBudget;
    expect(rest).toEqual(wasRest);
    expect({ ...stats, money: null }).toEqual({ ...wasStats, money: null });
    // And it steps on, closing its months from the grant, its street's upkeep paid a day at a time (M4-04).
    const yearly = roadUpkeepPerYear(migrated.roads);
    expect(yearly).toBeGreaterThan(0);
    const upkeep = (from: number, to: number) => {
      let sum = 0;
      for (let d = from; d < to; d++) sum += dailyShare(yearly, d);
      return sum;
    };
    while (migrated.tick < 63 * day) step(migrated);
    expect(migrated.budget.treasury).toBe(ECONOMY.startingGrant - upkeep(33, 63));
    expect(Array.from(migrated.stats.money.treasury)).toEqual([0, 0, ECONOMY.startingGrant - upkeep(33, 59)]);
  });

  it("upgrades a version 30 city by giving every log entry and undo record the money it moved as 0, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    while (state.tick < 300) step(state);
    // The street cost money under this build; a version 30 city kept no record of it.
    expect(state.logSpent[0]).toBeGreaterThan(0);
    withNoSpending(state);
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v30 = older(structuredClone(state), 30);
    expect("logSpent" in v30).toBe(false);
    for (const record of v30["undo"] as Record<string, unknown>[]) expect("spent" in record).toBe(false);
    const migrated = migrateState(v30);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(migrated.logSpent).toEqual([0, 0]);
    expect(migrated.undo.map((r) => r.spent)).toEqual([0, 0]);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(migrated).toEqual(state);
    expect(hashState(migrated)).toBe(hashState(state));
    // An undo of a command from before moves no money: the treasury stays where it is.
    // Road upkeep (M4-04) is put back, since a step can be a day's first tick.
    const money = (s: SimState) => s.budget.treasury + (s.budget.month[LINE.roadUpkeep] ?? 0);
    const treasury = money(migrated);
    expect(submit(migrated, { seq: 3, playerId: "p1", type: "Undo", payload: {} })).toEqual({ ok: true });
    step(migrated);
    expect(migrated.undo).toHaveLength(1);
    expect(money(migrated)).toBe(treasury);
  });

  it("upgrades a version 31 state by giving each demand bar its waiting part at 0, the bar reading what it pulled (#420)", () => {
    const state = createState(5);
    for (const bar of DEMAND_BARS) {
      const names = DEMAND_PARTS[bar];
      // A bar the waiting part was holding down: the first part pulls 30 and the waiting part takes 20 of it.
      state.demand[bar] = { value: 10, parts: Object.fromEntries(names.map((name, i) => [name, i === 0 ? 30 : name === WAITING_PART[bar] ? -20 : 0])) };
    }
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v31 = older(structuredClone(state), 31);
    const saved = v31["demand"] as Record<string, { value: number; parts: Record<string, number> }>;
    for (const bar of DEMAND_BARS) {
      expect(WAITING_PART[bar] in (saved[bar]?.parts ?? {})).toBe(false);
      expect(saved[bar]?.value).toBe(30);
    }
    const migrated = migrateState(v31);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    for (const bar of DEMAND_BARS) {
      expect(Object.keys(migrated.demand[bar].parts)).toEqual([...DEMAND_PARTS[bar]]);
      expect(migrated.demand[bar].parts[WAITING_PART[bar]]).toBe(0);
      expect(migrated.demand[bar].value).toBe(30);
      expect(demandPull(migrated.demand, bar)).toBe(30);
    }
    expect(migrated).toEqual(withNoWaiting(state));
    expect(hashState(migrated)).toBe(hashState(state));
  });

  it("upgrades a version 32 city by giving it the development charges at their defaults and an empty mixed charge line, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    // Into the second month, so the ledger has a closed month, and houses have paid their charges.
    while (state.tick < 33 * TIME_BALANCE.ticksPerDay) step(state);
    expect(state.budget.lastMonth[LINE.chargeResidential]).toBeGreaterThan(0);
    // A version 32 city with other rates set: the migration gives the defaults.
    state.budget.chargeRates.fill(0);
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v32 = older(structuredClone(state), 32);
    // The city the migration means: this one with the rates at their defaults.
    withNoCharges(state);
    const budget = v32["budget"] as Record<string, unknown>;
    expect("chargeRates" in budget).toBe(false);
    expect((budget["month"] as Float64Array).length).toBe(18);
    expect((budget["lastMonth"] as Float64Array)[LINE.chargeIndustrial + 1]).toBe(state.budget.lastMonth[LINE.grants]);
    const migrated = migrateState(v32);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(Array.from(migrated.budget.chargeRates)).toEqual(CHARGE_ZONES.map((zone) => ECONOMY.developmentCharges[zone].default));
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(Object.keys(migrated.budget)).toEqual(Object.keys(state.budget));
    expect(migrated).toEqual(state);
    expect(hashState(migrated)).toBe(hashState(state));
  });

  it("upgrades a version 33 city by giving it an empty list of expropriations, no building paid for and undo records that took none, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    state.expropriations = [{ tick: 0, x: 4300, z: 4620, people: 4, jobs: 0, playerId: "p1" }];
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v33 = older(structuredClone(state), 33);
    expect("expropriations" in v33).toBe(false);
    const migrated = migrateState(v33);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(migrated.expropriations).toEqual([]);
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(migrated).toEqual({ ...state, expropriations: [] });
  });

  it("upgrades a version 34 city by giving each demand bar its tax part at 0, in its place, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    // A few days in, so the bars have parts other than 0.
    while (state.tick < 6 * TIME_BALANCE.ticksPerDay) step(state);
    expect(state.demand.residential.parts["outsidePull"]).toBeGreaterThan(0);
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v34 = older(structuredClone(state), 34);
    const demand = v34["demand"] as Record<string, { parts: Record<string, number> }>;
    for (const bar of DEMAND_BARS) expect("tax" in (demand[bar]?.parts ?? {})).toBe(false);
    const migrated = migrateState(v34);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    for (const bar of DEMAND_BARS) {
      expect(migrated.demand[bar].parts["tax"]).toBe(0);
      expect(Object.keys(migrated.demand[bar].parts)).toEqual([...DEMAND_PARTS[bar]]);
    }
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    expect(migrated).toEqual(state);
    expect(hashState(migrated)).toBe(hashState(state));
  });

  it("upgrades a version 35 city by giving every pop no displacement mark, and changes nothing else", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const rects = [{ from: { x: 4202, z: 4583 }, to: { x: 4390, z: 4583 }, width: 20 }];
    expect(submit(state, { seq: 2, playerId: "p1", type: "ZoneCells", payload: { zone: "residential", density: 1, rects } })).toEqual({ ok: true });
    while (state.tick < 250) step(state);
    const homes: number[] = [];
    for (let id = 0; id < state.buildings.flags.length; id++) if (state.buildings.flags[id] && (state.buildings.residents[id] ?? 0) > 0) homes.push(id);
    const pops = homes.map((home) => addPop(state, { home, size: 1, education: 0, wealth: 0, children: 0, satisfaction: 60 }));
    const pop = pops[0] as number;
    state.pops.displacedBy[pop] = 1;
    state.pops.displacedTick[pop] = 1;
    state.pops.displacedWith[pop] = 3;
    state.expropriations = [{ tick: 1, x: 4300, z: 4620, people: 3, jobs: 0, playerId: "p1" }];
    withNoCommutes(state);
    // The tick the travel rebuild started on, which the version 50 migration gives as -1 (#605).
    state.travelStart = -1;
    withNoBlendAge(state);
    const v35 = older(structuredClone(state), 35);
    expect("displacedBy" in (v35["pops"] as object)).toBe(false);
    const migrated = migrateState(v35);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    expect(pops.length).toBeGreaterThan(0);
    expect(migrated.pops.displacedBy.every((by) => by === 0)).toBe(true);
    expect(migrated.pops.displacedTick.every((tick) => tick === 0)).toBe(true);
    expect(migrated.pops.displacedWith.every((people) => people === 0)).toBe(true);
    expect(Object.keys(migrated.pops)).toEqual(Object.keys(state.pops));
    // The records stay: only the pops' own marks are new, and none is set.
    expect(migrated.expropriations).toEqual(state.expropriations);
    state.pops.displacedBy[pop] = 0;
    state.pops.displacedTick[pop] = 0;
    state.pops.displacedWith[pop] = 0;
    expect(migrated).toEqual(state);
    expect(hashState(migrated)).toBe(hashState(state));
  });

  it("upgrades a version 46 city by splitting each traffic figure evenly between a two-way road's directions, all A to B on a one-way, and the travel basis to both directions (#568)", () => {
    const state = createState(2026);
    let seq = 0;
    for (const [type, z] of [
      ["street", 960],
      ["oneWay", 1200],
    ] as const) {
      expect(submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5400, z }, to: { x: 5700, z }, type } }).ok).toBe(true);
      step(state);
    }
    const net = state.roads;
    const live = [...Array(net.segFlags.length).keys()].filter((s) => isSegment(net, s));
    const street = live.find((s) => ROAD_TYPES[net.segType[s] ?? 0]?.id === "street") ?? -1;
    const oneWay = live.find((s) => ROAD_TYPES[net.segType[s] ?? 0]?.id === "oneWay") ?? -1;
    const segs = net.segFlags.length;
    const P = TRAFFIC_PERIODS;
    // Version 46 figures: by segment and period, both ways together.
    const volume = new Float64Array(segs * P);
    const freight = new Float64Array(segs * P);
    const time = new Float64Array(segs * P);
    const routed = new Float64Array(segs * P);
    volume[street * P] = 901;
    freight[street * P] = 37;
    time[street * P] = 41.5;
    routed[street * P] = 40.25;
    volume[oneWay * P + 2] = 700;
    freight[oneWay * P + 2] = 12;
    time[oneWay * P + 2] = 33;
    routed[oneWay * P + 2] = 32;
    const basis = new Float32Array(segs);
    basis[street] = 41.5;
    basis[oneWay] = 30;
    const v46 = { ...state, version: 46, traffic: { ...state.traffic, from: 7, volume, freight, time, routed }, travelBasis: basis };
    const migrated = migrateState(v46);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    const t = migrated.traffic;
    expect(t.volume.length).toBe(segs * TRAFFIC_FIGURES);
    expect(t.from).toBe(7);
    // The street: half each way, both directions at the old time.
    expect(t.volume[trafficIndex(street, 0, FORWARD)]).toBe(450.5);
    expect(t.volume[trafficIndex(street, 0, BACKWARD)]).toBe(450.5);
    expect(t.freight[trafficIndex(street, 0, FORWARD)]).toBe(18.5);
    expect(t.freight[trafficIndex(street, 0, BACKWARD)]).toBe(18.5);
    expect(t.time[trafficIndex(street, 0, BACKWARD)]).toBe(41.5);
    expect(t.routed[trafficIndex(street, 0, BACKWARD)]).toBe(40.25);
    // The one-way: all of it A to B, and nobody the other way, at the free-flow time where a pass has landed.
    const t0 = freeFlowTime(net, oneWay, true);
    expect(t.volume[trafficIndex(oneWay, 2, FORWARD)]).toBe(700);
    expect(t.freight[trafficIndex(oneWay, 2, FORWARD)]).toBe(12);
    expect(t.time[trafficIndex(oneWay, 2, FORWARD)]).toBe(33);
    expect(t.volume[trafficIndex(oneWay, 2, BACKWARD)]).toBe(0);
    expect(t.time[trafficIndex(oneWay, 2, BACKWARD)]).toBe(t0);
    expect(t.routed[trafficIndex(oneWay, 2, BACKWARD)]).toBe(t0);
    expect(t.time[trafficIndex(oneWay, 0, BACKWARD)]).toBe(0);
    // Each period's cars both ways add back to the old figure.
    for (let seg = 0; seg < segs; seg++) {
      for (let p = 0; p < P; p++) {
        expect((t.volume[trafficIndex(seg, p, FORWARD)] ?? 0) + (t.volume[trafficIndex(seg, p, BACKWARD)] ?? 0)).toBe(volume[seg * P + p]);
      }
    }
    // The travel table's copy, by edge: the same time both ways.
    expect(Array.from(migrated.travelBasis ?? []).slice(2 * street, 2 * street + 2)).toEqual([41.5, 41.5]);
    expect(Array.from(migrated.travelBasis ?? []).slice(2 * oneWay, 2 * oneWay + 2)).toEqual([30, 30]);
    expect(migrateState({ ...v46, travelBasis: null }).travelBasis).toBe(null);
    expect(() => hashState(migrated)).not.toThrow();
  });

  it("upgrades a version 48 city saved with an assignment in flight by naming the one period its output routed as version 49's list (#569)", () => {
    const state = createState(2026);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5400, z: 960 }, to: { x: 5700, z: 960 }, type: "street" } }).ok).toBe(true);
    step(state);
    // A version 48 job routed one period, its figures by edge: what a one-period job gives now, the list named `period`.
    const output = runAssignment(assignmentInput(state, [2]));
    // A version 48 output has no balance: version 53 adds it (#948). Nor junction factors: version 57 adds none (#953). Nor the delay spilled back: version 59 adds none (#954).
    const { start, periods, trade, tradeTotals, junctionFactor, spill, ...withLines } = output;
    void [trade, tradeTotals, junctionFactor, spill];
    // Nor the lines' figures: version 65 adds none (#1062). Nor the bus trips: version 66 adds none (#1063).
    const rest = Object.fromEntries(Object.entries(withLines).filter(([key]) => !key.startsWith("line") && !key.startsWith("bus") && !key.startsWith("bike")));
    const old = { start, period: periods, ...rest };
    const job = { id: 0, kind: "assignment", start: start[0] as number, land: (start[0] as number) + ASSIGNMENT_JOB.landAfterTicks, output: old };
    const v48 = { ...state, version: 48, jobs: { ...state.jobs, next: 1, flight: [job] } };
    const migrated = migrateState(v48);
    expect(migrated.version).toBe(SNAPSHOT_VERSION);
    const landed = migrated.jobs.flight[0]?.output as unknown as Record<string, Float64Array>;
    expect(Object.keys(landed)).toEqual(Object.keys(output));
    expect(landed["periods"]).toEqual(Float64Array.of(2));
    for (const key of Object.keys(output)) {
      if (key === "trade" || key === "tradeTotals" || key === "junctionFactor" || key === "spill" || key === "modeTrips" || key.startsWith("line")) expect(landed[key]?.length, key).toBe(0);
      else if (key.startsWith("bus") || key.startsWith("bike")) expect(landed[key]?.length, key).toBe(0);
      else expect(landed[key], key).toBe((old as Record<string, Float64Array>)[key === "periods" ? "period" : key]);
    }
    expect(checkAssignmentOutput(landed, job.start)).toBeNull();
    // Other jobs, and a city with none in flight, are left as they were.
    const sum = { id: 1, kind: "sum", start: 3, land: 4, output: { sum: Uint32Array.of(9) } };
    expect(migrateState({ ...state, version: 48, jobs: { ...state.jobs, next: 2, flight: [sum] } }).jobs.flight[0]).toBe(sum);
    expect(migrateState({ ...state, version: 48 }).jobs).toEqual(state.jobs);
  });

  it("upgrades version 48 traffic with the tick each period was last routed, by the one-period-a-day rule before it (#569)", () => {
    const state = createState(2026);
    const day = TIME_BALANCE.ticksPerDay;
    const at = (from: number) => {
      const { periodFrom, ...v48 } = { ...state.traffic, from };
      void periodFrom;
      const migrated = migrateState({ ...state, version: 48, traffic: v48 });
      return { periods: landedPeriods(migrated.traffic), periodFrom: Array.from(migrated.traffic.periodFrom), keys: Object.keys(migrated.traffic).sort() };
    };
    // Day 5's job routed midday alone, then each period the day before that it fell on.
    const from = 5 * day + 3;
    expect(at(from).periods).toEqual([1]);
    expect(at(from).periodFrom).toEqual([from - day, from, from - 3 * day, from - 2 * day]);
    // Day 1's: the morning peak the day before, and no job yet on the days that would have routed the evening peak and night.
    expect(at(day + 3).periodFrom).toEqual([3, day + 3, -1, -1]);
    // None landed: none routed.
    expect(at(-1).periods).toEqual([]);
    expect(at(-1).periodFrom).toEqual([-1, -1, -1, -1]);
    expect(at(from).keys).toEqual(Object.keys(state.traffic).sort());
  });

  it("upgrades a version 46 city with an assignment in flight by splitting its output's figures between the directions, so the save loads (#591)", () => {
    const state = createState(2026);
    let seq = 0;
    for (const [type, z] of [
      ["street", 960],
      ["oneWay", 1200],
    ] as const) {
      expect(submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5400, z }, to: { x: 5700, z }, type } }).ok).toBe(true);
      step(state);
    }
    const net = state.roads;
    const live = [...Array(net.segFlags.length).keys()].filter((s) => isSegment(net, s));
    const street = live.find((s) => ROAD_TYPES[net.segType[s] ?? 0]?.id === "street") ?? -1;
    const oneWay = live.find((s) => ROAD_TYPES[net.segType[s] ?? 0]?.id === "oneWay") ?? -1;
    // An odd count of segments, as the city that would not open had: a version 46 output by segment then reads as half a segment short. The job
    // took its count when it started, here one more than the network holds.
    const segs = net.segFlags.length | 1;
    const bySegment = () => new Float64Array(segs);
    const output = { start: Float64Array.of(state.tick - 1), period: Float64Array.of(1), volume: bySegment(), freight: bySegment(), time: bySegment(), routed: bySegment(), shopTrips: new Float64Array(TRAFFIC_ZONES), shopTripsMade: Float64Array.of(0), freightCongested: new Float64Array(TRAFFIC_ZONES), freightFree: new Float64Array(TRAFFIC_ZONES) };
    output.volume[street] = 901;
    output.freight[street] = 37;
    output.time[street] = 41.5;
    output.routed[street] = 40.25;
    output.volume[oneWay] = 700;
    output.time[oneWay] = 33;
    output.routed[oneWay] = 32;
    const job = { id: 0, kind: "assignment", start: state.tick - 1, land: state.tick - 1 + ASSIGNMENT_JOB.landAfterTicks, output };
    const v46 = withoutDirections({ ...state, version: 46, jobs: { ...state.jobs, next: 1, flight: [job] } });
    // Before the fix the city would not open: its job's output was one figure a segment, and names its one period as version 49 does not (#569).
    expect(checkBackgroundJobs(v46.jobs, state.tick)).toMatch(/malformed output/);
    const migrated = migrateState(v46);
    expect(checkBackgroundJobs(migrated.jobs, migrated.tick)).toBe(null);
    const landed = migrated.jobs.flight[0]?.output as unknown as typeof output;
    expect(landed.volume.length).toBe(2 * segs);
    // And on to version 49's list of the periods it routed (#569).
    expect(Array.from((landed as unknown as { periods: Float64Array }).periods)).toEqual([1]);
    // The street: half each way at the old time. The one-way: all A to B, nobody back at the free-flow time.
    expect(Array.from(landed.volume.slice(2 * street, 2 * street + 2))).toEqual([450.5, 450.5]);
    expect(Array.from(landed.freight.slice(2 * street, 2 * street + 2))).toEqual([18.5, 18.5]);
    expect(Array.from(landed.time.slice(2 * street, 2 * street + 2))).toEqual([41.5, 41.5]);
    expect(Array.from(landed.routed.slice(2 * street, 2 * street + 2))).toEqual([40.25, 40.25]);
    const t0 = freeFlowTime(net, oneWay, true);
    expect(Array.from(landed.volume.slice(2 * oneWay, 2 * oneWay + 2))).toEqual([700, 0]);
    expect(Array.from(landed.time.slice(2 * oneWay, 2 * oneWay + 2))).toEqual([33, t0]);
    expect(Array.from(landed.routed.slice(2 * oneWay, 2 * oneWay + 2))).toEqual([32, t0]);
    // The rest of the output, and the job, as they were.
    expect(landed.shopTrips).toBe(output.shopTrips);
    expect(migrated.jobs.flight[0]).toMatchObject({ id: 0, kind: "assignment", start: job.start, land: job.land });
  });

  it("upgrades a version 47 city with only the version moved and which job routed each period, and an assignment in flight there lands whole on its land tick, in one part (#592)", () => {
    const state = createState(2026);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5400, z: 960 }, to: { x: 5700, z: 960 }, type: "street" } }).ok).toBe(true);
    step(state);
    // The job started a tick after the street, so the street holds its figures.
    step(state);
    const net = state.roads;
    const street = [...Array(net.segFlags.length).keys()].find((s) => isSegment(net, s)) ?? -1;
    const segs = net.segFlags.length;
    const bySegment = () => new Float64Array(2 * segs);
    const output = { start: Float64Array.of(state.tick - 1), period: Float64Array.of(1), volume: bySegment(), freight: bySegment(), time: bySegment(), routed: bySegment(), shopTrips: new Float64Array(TRAFFIC_ZONES), shopTripsMade: Float64Array.of(0), freightCongested: new Float64Array(TRAFFIC_ZONES), freightFree: new Float64Array(TRAFFIC_ZONES) };
    output.volume.set([900, 300], 2 * street);
    output.time.set([41.5, 40], 2 * street);
    output.routed.set([40.25, 39], 2 * street);
    // Saved by a build before #592: the land tick is the job's last, `landAfterTicks` after its start.
    const start = state.tick - 1;
    const land = start + ASSIGNMENT_JOB.landAfterTicks;
    const job = { id: 0, kind: "assignment", start, land, output };
    const { travelStart, travelDirty, travelGraph, ...beforeRebuild } = state;
    void [travelStart, travelDirty, travelGraph];
    const v47 = withoutTrade(withoutPeriodFrom({ ...beforeRebuild, version: 47, jobs: { ...state.jobs, next: 1, flight: [job] } }));
    const migrated = migrateState(v47);
    // Version 49 names the one period in a list and adds which job routed each period, none (#569).
    const { period, ...rest } = output;
    const periodFrom = new Float64Array(TRAFFIC_PERIODS).fill(-1);
    // Version 50 (#605) adds the rebuild's start, -1, and no dirty rebuild.
    // Version 53 (#948) adds the daily balance, empty, and an empty one to the job's output.
    expect(withoutTrade(migrated, 52)).toEqual({ ...v47, version: 52, travelStart: -1, travelDirty: false, travelGraph: null, traffic: { ...v47.traffic, periodFrom }, jobs: { ...v47.jobs, flight: [{ ...job, output: { periods: period, ...rest } }] } });
    expect(checkBackgroundJobs(migrated.jobs, migrated.tick)).toBe(null);
    // Nothing lands before that tick, and the whole of it lands on it.
    while (migrated.tick < land) step(migrated);
    expect(migrated.traffic.from).toBe(-1);
    expect(migrated.traffic.volume.length).toBe(0);
    step(migrated);
    expect(migrated.traffic.from).toBe(start);
    expect(landedPeriods(migrated.traffic)).toEqual([1]);
    expect(migrated.jobs.flight).toEqual([]);
    expect(trafficVolume(migrated, street, 1, FORWARD)).toBe(900);
    expect(trafficVolume(migrated, street, 1, BACKWARD)).toBe(300);
  });

  it("upgrades a version 49 city with no rebuild start and nothing dirty, and a change while its rebuild runs marks it dirty (#605)", () => {
    const state = createState(SEED_WITH_FLAT_GROUND);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const { travelStart, travelDirty, travelGraph, ...rest } = state;
    void [travelStart, travelDirty, travelGraph];
    // Saved by a build before #605 while a rebuild ran.
    const v49 = withoutTrade({ ...rest, version: 49, travelReadyAt: state.tick + 50 });
    const migrated = migrateState(v49);
    expect(withoutTrade(migrated, 52)).toEqual({ ...v49, version: 52, travelStart: -1, travelDirty: false, travelGraph: null });
    expect(Object.keys(migrated)).toEqual(Object.keys(state));
    // A road a few ticks on, past any start steps, marks it dirty: the ready tick holds.
    for (let k = 0; k < 4; k++) step(migrated);
    expect(submit(migrated, { seq: 2, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4392, z: 4600 }, to: { x: 4392, z: 4700 }, type: "street" } })).toEqual({ ok: true });
    step(migrated);
    expect(migrated.travelDirty).toBe(true);
    expect(migrated.travelReadyAt).toBe(state.tick + 50);
  });

  it("leaves a current state as it is", () => {
    const state = createBareState(5);
    expect(migrateState({ ...state })).toEqual(state);
  });

  it("refuses a newer version", () => {
    expect(() => migrateState({ version: SNAPSHOT_VERSION + 1 })).toThrow(/newer than this build/);
  });

  it("refuses a version that is not a positive integer", () => {
    for (const version of [0, 1.5, "1", undefined]) {
      expect(() => migrateState({ version })).toThrow(/unknown snapshot version/);
    }
  });
});
