// M5.7-14 (#956): what the daily balance does to money and demand. Imports
// cut what a factory and a shop earn, exports earn what output earns, what
// nothing took earns nothing, and the industrial bar rises with what the
// city brings in. The exit test's four scenarios, in the assignment town
// (assignment-quarter.ts): a quarter of 4 by 4 street blocks south of the
// north outside connection, grown for a month with the bars held full.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { BUILDING_TYPES, ECONOMY, buildingImportCut, buildingTaxByLine, jobsFilled, step, type SimState } from "../src/index";
import { BUILDING_ABANDONED, BUILDING_ALIVE, buildingIdLimit } from "../src/buildings/buildings";
import { importedShare } from "../src/demand/demand";
import { outsideShare, soldShare } from "../src/economy/tax";
import { tradeIndex, type TradeFlow, type TradeGood } from "../src/traffic/trade-figures";
import { TRAFFIC_ZONES, buildingTrafficZone } from "../src/traffic/zones";
import { segmentsReachingOutside } from "../src/roads/outside";
import { assignmentOn } from "./assignment-switch";
import { DAY, GATE, STUB, grownTown, segmentNear, send, untilLanded, zoneBlock } from "./assignment-quarter";
import { FULL_DEMAND, holdDemand } from "./demand-helper";

const [, C, , I] = [0, 1, 2, 3] as const;

let restore: () => void = () => undefined;
beforeAll(() => {
  restore = assignmentOn();
});
afterAll(() => restore());

/** The city's figure `flow` of `good` from the last balance. */
const city = (state: SimState, good: TradeGood, flow: TradeFlow): number => state.traffic.tradeTotals[tradeIndex(0, good, flow)] ?? 0;

/** The live buildings people work in whose type `match`es. */
function workplaces(state: SimState, match: (type: (typeof BUILDING_TYPES)[number]) => boolean): number[] {
  const out: number[] = [];
  for (let id = 0; id < buildingIdLimit(state.buildings); id++) {
    if (!state.buildings.flags[id] || jobsFilled(state, id) <= 0) continue;
    const type = BUILDING_TYPES[state.buildings.type[id] ?? 0];
    if (type && match(type)) out.push(id);
  }
  return out;
}
const isShop = (t: (typeof BUILDING_TYPES)[number]): boolean => t.takes === "goods";
const isFactory = (t: (typeof BUILDING_TYPES)[number]): boolean => t.makes === "goods";

/** The live buildings, and how many of them are abandoned. */
function standing(state: SimState): { alive: number; abandoned: number } {
  let alive = 0;
  let abandoned = 0;
  for (let id = 0; id < buildingIdLimit(state.buildings); id++) {
    const flags = state.buildings.flags[id] ?? 0;
    if ((flags & BUILDING_ALIVE) === 0) continue;
    alive++;
    if ((flags & BUILDING_ABANDONED) !== 0) abandoned++;
  }
  return { alive, abandoned };
}

/** Steps `days` game days. */
function days(state: SimState, n: number): void {
  for (let k = 0; k < n * DAY; k++) step(state);
}

/** What `ids` pay a year on tax line `line`, together. */
const taxOn = (state: SimState, ids: readonly number[], line: number): number => ids.reduce((sum, id) => sum + (buildingTaxByLine(state, id)[line] ?? 0), 0);

describe("a town of shops and no industry (M5.7-14 exit test)", () => {
  // Homes, shops and offices, and one block left for industry later.
  let shops: SimState;
  let industry: SimState;
  beforeAll(() => {
    shops = grownTown("direct", "street", ["rcr_", "rorr", "rrcr", "orrr"]);
    untilLanded(shops);
    // The bars free, so the imports part moves toward its target a day at a time.
    days(shops, 20);
    untilLanded(shops);
    industry = cloneState(shops);
    zoneBlock(industry, 3, 0, "industrial");
    holdDemand(FULL_DEMAND, () => days(industry, 20));
    untilLanded(industry);
  }, 600_000);

  it("imports all its goods, needs no raw materials, and its industrial bar is up for it", () => {
    expect(city(shops, "goods", "need")).toBeGreaterThan(0);
    expect(city(shops, "goods", "imported")).toBe(city(shops, "goods", "need"));
    expect(city(shops, "materials", "need")).toBe(0);
    expect(importedShare(shops.traffic.tradeTotals)).toBe(1);
    expect(shops.demand.industrial.parts["imports"]).toBeGreaterThan(0);
    expect(shops.demand.industrial.parts["outsideRoute"]).toBe(0);
    expect(shops.demand.industrial.value).toBeGreaterThan(0);
  });

  it("cuts each shop's sales by the shop rate, and the readout says how much the imports took", () => {
    const ids = workplaces(shops, isShop);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(outsideShare(shops.traffic, buildingTrafficZone(shops, id), "goods")).toBe(1);
      const paid = buildingTaxByLine(shops, id)[C] ?? 0;
      if (paid === 0) continue;
      const cut = buildingImportCut(shops, id);
      // The whole sales pay the rate; imports take the shop rate's share of it, to rounding.
      expect(cut, `shop ${id}`).toBeGreaterThan(0);
      expect(Math.abs(cut - ((paid + cut) * ECONOMY.business.importCut.shop))).toBeLessThan(2);
    }
    // An office takes nothing from the chain, so imports take nothing from it.
    for (const id of workplaces(shops, (t) => t.zone === "office")) expect(buildingImportCut(shops, id)).toBe(0);
  });

  it("imports less once industry is zoned, and its factories pay industrial tax", () => {
    const factories = workplaces(industry, isFactory);
    expect(factories.length).toBeGreaterThan(0);
    expect(city(industry, "goods", "local")).toBeGreaterThan(0);
    expect(city(industry, "goods", "imported") / city(industry, "goods", "need")).toBeLessThan(1);
    expect(taxOn(shops, workplaces(shops, isFactory), I)).toBe(0);
    expect(taxOn(industry, factories, I)).toBeGreaterThan(0);
    // The shops that now get goods from the town's factories lose less to imports.
    const localShops = workplaces(industry, isShop).filter((id) => outsideShare(industry.traffic, buildingTrafficZone(industry, id), "goods") < 1);
    expect(localShops.length).toBeGreaterThan(0);
  });
});

describe("a town with more industry than its shops need (M5.7-14 exit test)", () => {
  let open: SimState;
  let cut: SimState;
  let before: { alive: number; abandoned: number };
  let link = -1;
  beforeAll(() => {
    open = grownTown("direct", "street", ["rcri", "riri", "rrir", "irri"]);
    untilLanded(open);
    untilLanded(open);
    cut = cloneState(open);
    before = standing(cut);
    link = segmentNear(cut, STUB, GATE);
    const r = cut.roads;
    const a = r.segA[link] ?? 0;
    const b = r.segB[link] ?? 0;
    send(cut, "BulldozeRoad", { segments: [link], ends: [[r.nodeX[a], r.nodeZ[a], r.nodeX[b], r.nodeZ[b]]], types: ["street"] });
    untilLanded(cut);
    untilLanded(cut);
  }, 600_000);

  it("exports what its shops do not take, and its factories earn on all of it", () => {
    expect(city(open, "goods", "exported")).toBeGreaterThan(0);
    expect(city(open, "goods", "unsold")).toBe(0);
    const factories = workplaces(open, isFactory);
    expect(factories.length).toBeGreaterThan(0);
    // What the town's shops did not take was exported, so a factory whose road reaches outside sells all it makes.
    expect(city(open, "goods", "supplied") + city(open, "goods", "exported")).toBe(city(open, "goods", "made"));
    for (const id of factories) expect(soldShare(open.traffic, buildingTrafficZone(open, id), "goods", true)).toBe(1);
    // Cut off, the same zone would sell only what the town's shops took.
    for (const id of factories) expect(soldShare(open.traffic, buildingTrafficZone(open, id), "goods", false)).toBeLessThan(1);
    expect(taxOn(open, factories, I)).toBeGreaterThan(0);
  });

  it("stops importing and exporting once its road to the outside is cut, and closes no building", () => {
    expect(segmentsReachingOutside(cut)).toBe(0);
    for (const good of ["materials", "goods"] as const) {
      expect(city(cut, good, "imported")).toBe(0);
      expect(city(cut, good, "exported")).toBe(0);
    }
    expect(city(cut, "goods", "unsold")).toBeGreaterThan(0);
    const after = standing(cut);
    expect(after.alive).toBe(before.alive);
    expect(after.abandoned).toBe(before.abandoned);
  });

  it("raises no shop's sales and no factory's output when the road to the outside is cut", () => {
    // By zone: what came from outside never falls, and what a cut-off maker sells is never more than one with a road out, so neither cut eases.
    for (let zone = 0; zone < TRAFFIC_ZONES; zone++) {
      for (const good of ["materials", "goods"] as const) {
        if ((open.traffic.trade[tradeIndex(zone, good, "need")] ?? 0) > 0 && (cut.traffic.trade[tradeIndex(zone, good, "need")] ?? 0) > 0) {
          expect(outsideShare(cut.traffic, zone, good), `zone ${zone} ${good}`).toBeGreaterThanOrEqual(outsideShare(open.traffic, zone, good));
        }
        expect(soldShare(cut.traffic, zone, good, false), `zone ${zone} ${good}`).toBeLessThanOrEqual(soldShare(open.traffic, zone, good, true));
      }
    }
    // Each factory still standing earns no more a job, and each shop loses no less a dollar of sales to imports.
    let factories = 0;
    for (const id of workplaces(open, (t) => t.zone === "industrial")) {
      if (!cut.buildings.flags[id] || cut.buildings.type[id] !== open.buildings.type[id] || jobsFilled(cut, id) <= 0) continue;
      factories++;
      const perJob = (state: SimState): number => (buildingTaxByLine(state, id)[I] ?? 0) / jobsFilled(state, id);
      expect(perJob(cut), `building ${id}`).toBeLessThanOrEqual(perJob(open) + 1e-9);
    }
    expect(factories).toBeGreaterThan(0);
    // The town's shops, which got goods from its factories, now go short and are cut as if they imported.
    for (const id of workplaces(cut, isShop)) {
      const zone = buildingTrafficZone(cut, id);
      if ((open.traffic.trade[tradeIndex(zone, "goods", "need")] ?? 0) > 0) expect(outsideShare(cut.traffic, zone, "goods")).toBeGreaterThanOrEqual(outsideShare(open.traffic, zone, "goods"));
    }
  });
});
