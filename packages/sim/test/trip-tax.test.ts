import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { BUILDING_TYPES, DEMAND_BALANCE, ECONOMY, LINE, ROAD_TYPES, buildingFreightDelay, buildingTaxByLine, collectTax, hashState, jobsFilled, residentsSpending, shopSalesPerJob, step, type SimState } from "../src/index";
import { buildingIdLimit } from "../src/buildings/buildings";
import { dailyShare } from "../src/economy/budget";
import { yearDays } from "../src/calendar";
import { kindsOf } from "../src/stats/stats";
import { BACKWARD, FORWARD, cityFreightDelay, trafficIndex, zoneFreightDelay } from "../src/traffic/traffic";
import { buildingTrafficZone } from "../src/traffic/zones";
import { outsideShare } from "../src/economy/tax";
import { assignmentOn } from "./assignment-switch";
import { DAY, GATE, SPACING, STUB, grownTown, segmentNear, send, untilLanded } from "./assignment-quarter";
import { holdDemand } from "./demand-helper";
import { withValue } from "./with-value";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { replayFrom } from "../src/replay";

/** Segment `seg`'s time at midday in its slower direction (#568). */
function slowerMidday(state: SimState, seg: number): number {
  return Math.max(state.traffic.time[trafficIndex(seg, 1, FORWARD)] ?? 0, state.traffic.time[trafficIndex(seg, 1, BACKWARD)] ?? 0);
}

// M5-16 (#480): business tax follows the shopping trips a shop receives and
// the freight a factory ships, and freight stuck in traffic lowers the
// industrial and commercial bars. In the assignment town (assignment-quarter.ts):
// a quarter of 4 by 4 street blocks of homes, shops, offices and factories
// south of the north outside connection, grown for a month.

const [, C, , I] = [0, 1, 2, 3] as const;

let restore: () => void = () => undefined;
beforeAll(() => {
  restore = assignmentOn();
});
afterAll(() => restore());

/** The live buildings of `state` people work in whose type is of `zone`. */
function workplaces(state: SimState, zone: string): number[] {
  const out: number[] = [];
  for (let id = 0; id < buildingIdLimit(state.buildings); id++) {
    if (!state.buildings.flags[id] || jobsFilled(state, id) <= 0) continue;
    if (BUILDING_TYPES[state.buildings.type[id] ?? 0]?.zone === zone) out.push(id);
  }
  return out;
}

/** Steps `state` until `landings` more assignment jobs have landed, and returns what the tax lines gained on the way, by line from the residential. */
function runCollecting(state: SimState, landings: number): number[] {
  const lines = [LINE.taxResidential, LINE.taxCommercial, LINE.taxOffice, LINE.taxIndustrial];
  const gained = [0, 0, 0, 0];
  let last = lines.map((line) => state.budget.month[line] as number);
  const watch = (): void => {
    const now = lines.map((line) => state.budget.month[line] as number);
    // A month closing empties the month's ledger: what it held is gained already.
    now.forEach((v, i) => (gained[i] = (gained[i] as number) + (v >= (last[i] as number) ? v - (last[i] as number) : v)));
    last = now;
  };
  for (let k = 0; k < landings; k++) {
    const from = state.traffic.from;
    for (let t = 0; t < 2 * DAY && state.traffic.from === from; t++) {
      step(state);
      watch();
    }
    expect(state.traffic.from).not.toBe(from);
  }
  return gained;
}

describe("a factory district whose freight crosses a congested road (M5 exit test)", () => {
  // The town's one road out is an avenue 760 m long, which the factories'
  // freight to the outside connection crosses. The town is small, so in the
  // congested city the avenue's capacity is cut to what a city's traffic
  // would leave its freight: the clear city keeps the capacity the balance
  // has. Each runs nine landings, every period routed twice, on the same
  // town. Its plants and factories would come near to supplying its shops
  // and each other, and trade little through the connection (M5.7-07): here
  // they make ten times what the chain gives a job, so most of what they
  // make is exported over the avenue.
  let clear: SimState;
  let congested: SimState;
  let clearTax: number[];
  let congestedTax: number[];
  let link = -1;
  beforeAll(() => {
    const town = grownTown("direct", "avenue");
    link = segmentNear(town, STUB, GATE);
    clear = cloneState(town);
    congested = cloneState(town);
    const avenue = ROAD_TYPES.find((t) => t.id === "avenue");
    if (!avenue) throw new Error("no avenue");
    const rates = TRAFFIC_BALANCE.chain.perJob.values;
    const exporting = <T>(body: () => T): T => withValue(rates, "plantMakes", 10 * rates.plantMakes, () => withValue(rates, "factoryMakes", 10 * rates.factoryMakes, body));
    clearTax = exporting(() => runCollecting(clear, 9));
    congestedTax = exporting(() => withValue(avenue, "capacityPerLane", 0.1, () => runCollecting(congested, 9)));
  }, 300_000);

  it("congests the road out, and reads the factories' freight as slower there than on the clear route", () => {
    expect(slowerMidday(congested, link)).toBeGreaterThan(2 * slowerMidday(clear, link));

    const zones = new Set(workplaces(congested, "industrial").map((id) => buildingTrafficZone(congested, id)));
    expect(zones.size).toBeGreaterThan(0);
    for (const zone of zones) {
      expect(zoneFreightDelay(clear.traffic, zone), `zone ${zone}`).toBeLessThan(ECONOMY.business.freightDelayThreshold);
      expect(zoneFreightDelay(congested.traffic, zone), `zone ${zone}`).toBeGreaterThan(ECONOMY.business.freightDelayThreshold);
    }
    expect(cityFreightDelay(congested.traffic)).toBeGreaterThan(cityFreightDelay(clear.traffic));
  });

  it("reads each factory's freight delay as its traffic zone's, for the hover readout (#485)", () => {
    for (const id of workplaces(congested, "industrial")) expect(buildingFreightDelay(congested, id)).toBe(zoneFreightDelay(congested.traffic, buildingTrafficZone(congested, id)));
    // 1 for an id that is not a live building.
    for (const id of [-1, 0.5, buildingIdLimit(congested.buildings)]) expect(buildingFreightDelay(congested, id)).toBe(1);
  });

  it("pays less industrial tax than the same district with a clear route", () => {
    expect(clearTax[I]).toBeGreaterThan(0);
    expect(congestedTax[I]).toBeLessThan(clearTax[I] as number);
    // Each factory pays its output cut by its freight's delay, as the sweep charges it.
    for (const id of workplaces(congested, "industrial")) {
      const filled = kindsOf(congested.buildings.type[id] ?? 0, jobsFilled(congested, id))?.industrial ?? 0;
      const delay = zoneFreightDelay(congested.traffic, buildingTrafficZone(congested, id));
      // Cut on the share of its zone's raw materials imported, a plant not at all (M5.7-14); its road reaches outside, so it sells all it makes.
      const plant = BUILDING_TYPES[congested.buildings.type[id] ?? 0]?.makes === "materials";
      const imports = plant ? 1 : 1 - ECONOMY.business.importCut.factory * outsideShare(congested.traffic, buildingTrafficZone(congested, id), "materials");
      const output = filled * ECONOMY.business.outputPerJob.industrial * (ECONOMY.business.freightDelayThreshold / delay) * imports;
      expect(buildingTaxByLine(congested, id)[I], `factory ${id}`).toBe(Math.floor(output * (congested.budget.taxRates[I] as number)));
    }
  });

  it("reads a lower industrial bar, and a lower commercial one, from the freight delay", () => {
    expect(congested.demand.industrial.parts["freightDelay"]).toBeLessThan(0);
    // The clear route's junctions, busier as the town's traffic grows, cost its freight a little (#953), well short of the congested road's.
    expect(clear.demand.industrial.parts["freightDelay"]).toBeGreaterThan(congested.demand.industrial.parts["freightDelay"] as number / 10);
    expect(congested.demand.industrial.value).toBeLessThan(clear.demand.industrial.value);
    expect(congested.demand.commercial.parts["freightDelay"]).toBeLessThan(0);
    expect(congested.demand.commercial.value).toBeLessThan(clear.demand.commercial.value);
  });
});

describe("shops and the shopping trips they receive", () => {
  let town: SimState;
  beforeAll(() => {
    town = grownTown();
    untilLanded(town);
  }, 300_000);

  it("sells each shop its zone's share of the city's shopping trips times the residents' spending, and no more than they spend in all", () => {
    const shops = workplaces(town, "commercial");
    expect(shops.length).toBeGreaterThan(0);
    const spending = residentsSpending(town.stats.totals);
    let sales = 0;
    for (const id of shops) {
      const filled = kindsOf(town.buildings.type[id] ?? 0, jobsFilled(town, id))?.commercial ?? 0;
      const perJob = shopSalesPerJob(town.traffic, buildingTrafficZone(town, id), spending);
      expect(perJob, `shop ${id}`).toBeGreaterThan(0);
      // Cut on the share of its zone's goods imported (M5.7-14).
      const imports = 1 - ECONOMY.business.importCut.shop * outsideShare(town.traffic, buildingTrafficZone(town, id), "goods");
      expect(buildingTaxByLine(town, id)[C], `shop ${id}`).toBe(Math.floor(filled * perJob * imports * (town.budget.taxRates[C] as number)));
      sales += filled * perJob;
    }
    expect(sales).toBeLessThanOrEqual(spending * (1 + 1e-9));
    // No shop job sells more than M4's sales a job.
    for (const id of shops) expect(shopSalesPerJob(town.traffic, buildingTrafficZone(town, id), spending)).toBeLessThanOrEqual(ECONOMY.business.salesPerJob);
  });

  it("shares each zone's trip share of the spending among its shops by their shop jobs filled when the job landed, all of it and no more", () => {
    // Read on the land tick, with spending a tenth as busy so no shop job is at the most it can sell.
    const state = cloneState(town);
    withValue(DEMAND_BALANCE, "shopJobsPerSpending", DEMAND_BALANCE.shopJobsPerSpending / 10, () => {
      const spending = residentsSpending(state.stats.totals);
      const byZone = new Map<number, number>();
      for (const id of workplaces(state, "commercial").concat(workplaces(state, "mixed"))) {
        const filled = kindsOf(state.buildings.type[id] ?? 0, jobsFilled(state, id))?.commercial ?? 0;
        const zone = buildingTrafficZone(state, id);
        byZone.set(zone, (byZone.get(zone) ?? 0) + filled * shopSalesPerJob(state.traffic, zone, spending));
      }
      expect(byZone.size).toBeGreaterThan(0);
      for (const [zone, sales] of byZone) {
        const share = (spending * (state.traffic.shopTrips[zone] ?? 0)) / state.traffic.shopTripsMade;
        expect(sales, `zone ${zone}`).toBeCloseTo(share, 3);
      }
    });
  });

  it("charges a shop no shopping trips reach nothing, and its neighbours elsewhere as before", () => {
    const state = cloneState(town);
    const shops = workplaces(state, "commercial");
    const zone = buildingTrafficZone(state, shops[0] as number);
    const before = shops.map((id) => buildingTaxByLine(state, id)[C]);
    const shopTrips = state.traffic.shopTrips.slice();
    shopTrips[zone] = 0;
    state.traffic = { ...state.traffic, shopTrips };
    shops.forEach((id, i) => {
      if (buildingTrafficZone(state, id) === zone) expect(buildingTaxByLine(state, id)[C], `shop ${id}`).toBe(0);
      else expect(buildingTaxByLine(state, id)[C], `shop ${id}`).toBe(before[i]);
    });
    expect(shopSalesPerJob(state.traffic, zone, residentsSpending(state.stats.totals))).toBe(0);
  });

  it("raises a shop's sales when a new street of homes joins it", () => {
    // The same days on the same town, with and without a street of homes
    // off the quarter's west side. No new shops come to share the trips.
    const bars = { residential: 100, commercial: 0, office: 0, industrial: 0 };
    const without = cloneState(town);
    const homes = cloneState(town);
    const west = GATE.x - 2 * SPACING;
    const z = GATE.z + SPACING;
    holdDemand(bars, () => {
      send(homes, "BuildRoad", { from: { x: west, z }, to: { x: west - 240, z }, type: "street" });
      send(homes, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: west - 237, z }, to: { x: west - 3, z }, width: 60 }] });
      for (const state of [without, homes]) {
        for (let k = 0; k < 10 * DAY; k++) step(state);
        untilLanded(state);
      }
    });
    expect(homes.stats.totals["population"] ?? 0).toBeGreaterThan(without.stats.totals["population"] ?? 0);
    expect(homes.traffic.shopTripsMade).toBeGreaterThan(without.traffic.shopTripsMade);
    const shops = workplaces(without, "commercial").filter((id) => jobsFilled(homes, id) > 0);
    expect(shops.length).toBeGreaterThan(0);
    // The town has few shops for its people, so each sells as much as a shop job can (`salesPerJob`) either way.
    // With their spending a tenth as busy, none is at that, and each sells more with the new street's people.
    withValue(DEMAND_BALANCE, "shopJobsPerSpending", DEMAND_BALANCE.shopJobsPerSpending / 10, () => {
      for (const id of shops) {
        const zone = buildingTrafficZone(homes, id);
        expect(shopSalesPerJob(homes.traffic, zone, residentsSpending(homes.stats.totals)), `shop ${id}`).toBeLessThan(ECONOMY.business.salesPerJob);
        expect(buildingTaxByLine(homes, id)[C], `shop ${id}`).toBeGreaterThan(buildingTaxByLine(without, id)[C]);
      }
    });
  });

  it("files a month of sweeping on the commercial line as the sum of the shops' daily shares", () => {
    const state = cloneState(town);
    const start = Math.ceil(state.tick / DAY) * DAY;
    const days = 30;
    const yearly = new Map<number, number>();
    for (let id = 0; id < buildingIdLimit(state.buildings); id++) {
      const c = buildingTaxByLine(state, id)[C];
      if (c > 0) yearly.set(id, c);
    }
    expect(yearly.size).toBeGreaterThan(0);
    let expected = 0;
    for (let d = 0; d < days; d++) {
      const day = (start / DAY + d) % yearDays();
      for (const y of yearly.values()) expected += dailyShare(y, day);
    }
    const before = state.budget.month[LINE.taxCommercial] as number;
    // The sweep alone, a month of ticks on the city as it stands.
    for (let t = start; t < start + days * DAY; t++) {
      state.tick = t;
      collectTax(state);
    }
    expect((state.budget.month[LINE.taxCommercial] as number) - before).toBe(expected);
  });

  it("replays to the same hash, with the shopping trips and freight times in it", () => {
    // A city saved as the run begins, then four game days, replayed from the save.
    const start = cloneState(town);
    const live = cloneState(town);
    const logFrom = live.log.length;
    const before = live.budget.month[LINE.taxCommercial] as number;
    for (let k = 0; k < 4 * DAY; k++) step(live);
    expect(live.traffic.from).toBeGreaterThan(start.tick);
    expect(live.traffic.freightFree.some((v) => v > 0)).toBe(true);
    expect(live.budget.month[LINE.taxCommercial]).not.toBe(before);
    const replayed = replayFrom(start, live.log.slice(logFrom), live.tick);
    expect(hashState(replayed)).toBe(hashState(live));
    expect(replayed.traffic.shopTrips).toEqual(live.traffic.shopTrips);
    expect(replayed.traffic.freightCongested).toEqual(live.traffic.freightCongested);
  });
});
