// What the readouts and the trade panel say of the daily balance (M5.7-17),
// from hand-built figures.
import { describe, expect, it } from "vitest";
import { BUILDING_TYPES, LOAD_UNITS, TRADE_FIGURES, TRADE_FLOWS, TRADE_GOODS, createStats, type TradeFlow, type TradeGood } from "@city-council/sim";
import { seriesById } from "../src/ui/stat-series";
import { chainRole, fromOutside, loadsFull, loadsShort, trendPath, trendSamples, loadsText, loadsWithUnit, partlyNote, shareText, supplyLine, supplyOf, tradeTable } from "../src/ui/trade-lines";

/** One zone's figures, or the city's, in loads (whole thousandths in the array), the rest 0. */
function figures(loads: Partial<Record<TradeGood, Partial<Record<TradeFlow, number>>>>): Float64Array {
  const out = new Float64Array(TRADE_FIGURES);
  for (const good of TRADE_GOODS) {
    for (const flow of TRADE_FLOWS) {
      const n = loads[good]?.[flow];
      if (n !== undefined) out[TRADE_GOODS.indexOf(good) * TRADE_FLOWS.length + TRADE_FLOWS.indexOf(flow)] = Math.round(n * LOAD_UNITS);
    }
  }
  return out;
}

/** The index of the first building type that matches. */
function typeWhere(test: (t: (typeof BUILDING_TYPES)[number]) => boolean): number {
  const i = BUILDING_TYPES.findIndex(test);
  if (i < 0) throw new Error("no such type");
  return i;
}

const FACTORY = typeWhere((t) => t.makes === "goods");
const PLANT = typeWhere((t) => t.makes === "materials");
const SHOP = typeWhere((t) => t.zone === "commercial" && t.takes === "goods");
const HOME = typeWhere((t) => t.zone === "residential");
const OFFICE = typeWhere((t) => t.zone === "office");

describe("the chain's place of a building type", () => {
  it("says factories take raw materials, shops take goods and plants make raw materials", () => {
    expect(chainRole(FACTORY)).toEqual({ takes: "materials" });
    expect(chainRole(SHOP)).toEqual({ takes: "goods" });
    expect(chainRole(PLANT)).toEqual({ makes: "materials" });
    expect(chainRole(HOME)).toBeNull();
    expect(chainRole(OFFICE)).toBeNull();
  });
});

describe("loads and shares", () => {
  it("writes loads with one decimal under 10 and whole above", () => {
    expect(loadsText(0)).toBe("0");
    expect(loadsText(400)).toBe("0.4");
    expect(loadsText(3000)).toBe("3");
    expect(loadsText(3250)).toBe("3.3");
    expect(loadsText(1_204_400)).toBe("1,204");
    expect(loadsWithUnit(1000)).toBe("1 load");
    expect(loadsWithUnit(2500)).toBe("2.5 loads");
  });

  it("writes the panel's figures short at any size of city", () => {
    expect(loadsShort(400)).toBe("0.4");
    expect(loadsShort(9_999_000)).toBe("9,999");
    expect(loadsShort(33_385_000)).toBe("33.4K");
    expect(loadsShort(22_796_000)).toBe("22.8K");
    expect(loadsShort(250_000_000)).toBe("250K");
    expect(loadsShort(1_240_000_000)).toBe("1.2M");
    // A figure that rounds up to the next unit takes it.
    expect(loadsShort(9_999_600)).toBe("10K");
    expect(loadsShort(999_960_000)).toBe("1M");
    expect(loadsFull(33_385_400)).toBe("33,385.4 truck loads a day");
  });

  it("writes shares as whole percentages, and a sliver as under 1%", () => {
    expect(shareText(0, 10)).toBe("0%");
    expect(shareText(4, 10)).toBe("40%");
    expect(shareText(1, 1000)).toBe("under 1%");
    expect(shareText(10, 10)).toBe("100%");
    expect(shareText(3, 0)).toBe("0%");
  });
});

describe("the readout's supply line", () => {
  it("says where a factory's area gets its raw materials, with the share imported", () => {
    const zone = figures({ materials: { need: 10, local: 6, imported: 4 } });
    expect(supplyLine(FACTORY, zone)).toBe("Raw materials in this area: 60% from the city, 40% imported");
    expect(supplyLine(FACTORY, figures({ materials: { need: 5, imported: 5 } }))).toBe("Raw materials in this area: all imported");
    expect(supplyLine(FACTORY, figures({ materials: { need: 5, local: 5 } }))).toBe("Raw materials in this area: all from the city");
  });

  it("says a shop's area's goods the same way", () => {
    expect(supplyLine(SHOP, figures({ goods: { need: 8, imported: 8 } }))).toBe("Goods in this area: all imported");
    expect(supplyLine(SHOP, figures({ goods: { need: 8, local: 2, imported: 6 } }))).toBe("Goods in this area: 25% from the city, 75% imported");
  });

  it("says what share is unmet where the area's road reaches no outside connection", () => {
    expect(supplyLine(FACTORY, figures({ materials: { need: 10, local: 7, unmet: 3 } }))).toBe("Raw materials in this area: 70% from the city, 30% unmet, no road out");
    expect(supplyLine(SHOP, figures({ goods: { need: 4, unmet: 4 } }))).toBe("Goods in this area: all unmet, no road out");
  });

  it("never says 100% beside a sliver", () => {
    expect(supplyLine(SHOP, figures({ goods: { need: 1000, local: 996, imported: 4 } }))).toBe("Goods in this area: 99% from the city, under 1% imported");
  });

  it("says where a plant's area's raw materials go", () => {
    expect(supplyLine(PLANT, figures({ materials: { made: 10, supplied: 7, exported: 3 } }))).toBe("Raw materials from this area: 70% to the city's factories, 30% exported");
    expect(supplyLine(PLANT, figures({ materials: { made: 10, exported: 10 } }))).toBe("Raw materials from this area: all exported");
    expect(supplyLine(PLANT, figures({ materials: { made: 10, supplied: 4, unsold: 6 } }))).toBe("Raw materials from this area: 40% to the city's factories, 60% unsold, no road out");
  });

  it("says the figures come after the first game day in a city with no balance yet", () => {
    expect(supplyLine(FACTORY, null)).toBe("Raw materials in this area: no figures until the first game day ends");
    expect(supplyLine(PLANT, null)).toBe("Raw materials from this area: no figures until the first game day ends");
  });

  it("says nothing for a building outside the chain, an area that needs or makes none, or a building in no area", () => {
    expect(supplyLine(HOME, figures({ goods: { need: 4, imported: 4 } }))).toBeNull();
    expect(supplyLine(OFFICE, null)).toBeNull();
    expect(supplyLine(FACTORY, figures({ goods: { made: 3 } }))).toBeNull();
    expect(supplyLine(PLANT, figures({}))).toBeNull();
    expect(supplyOf(SHOP, undefined)).toBeNull();
    expect(supplyOf(SHOP, figures({ goods: { need: 1, imported: 1 } }))).toBe("Goods in this area: all imported");
  });
});

describe("the trade panel's table", () => {
  it("has no rows before the first balance lands", () => {
    expect(tradeTable(new Float64Array(0))).toEqual({ state: "none", rows: [], partly: false });
  });

  it("says a city that makes and needs nothing in the chain is empty", () => {
    expect(tradeTable(figures({})).state).toBe("empty");
  });

  it("gives a town with no industry all its goods imported", () => {
    const table = tradeTable(figures({ goods: { need: 12, imported: 12 } }));
    expect(table.state).toBe("open");
    expect(table.partly).toBe(false);
    const goods = table.rows.find((r) => r.good === "goods");
    expect(goods).toMatchObject({ label: "Goods", need: 12_000, made: 0, used: 12_000, imported: 12_000, exported: 0 });
    expect(shareText(goods?.imported ?? 0, goods?.need ?? 0)).toBe("100%");
  });

  it("gives made, used, imported and exported for each thing, used being local and imported", () => {
    const table = tradeTable(
      figures({
        materials: { need: 10, made: 14, local: 8, supplied: 8, imported: 2, exported: 6 },
        goods: { need: 5, made: 9, local: 5, supplied: 5, exported: 4 },
      }),
    );
    expect(table.rows.map((r) => [r.label, r.made, r.used, r.imported, r.exported])).toEqual([
      ["Raw materials", 14_000, 10_000, 2_000, 6_000],
      ["Goods", 9_000, 5_000, 0, 4_000],
    ]);
  });

  it("says a city that trades nothing but leaves need unmet is cut off", () => {
    const table = tradeTable(figures({ goods: { need: 6, local: 2, unmet: 4 }, materials: { made: 3, supplied: 1, unsold: 2 } }));
    expect(table.state).toBe("cutOff");
    expect(table.rows.find((r) => r.good === "goods")).toMatchObject({ unmet: 4_000, used: 2_000 });
  });

  it("notes the areas cut off in a city that trades all the same", () => {
    const table = tradeTable(figures({ goods: { need: 6, imported: 3, unmet: 3 }, materials: { made: 2, exported: 1, unsold: 1 } }));
    expect(table.state).toBe("open");
    expect(table.partly).toBe(true);
    // The share from outside counts the unmet with the imported, as the statistics graph does.
    expect(table.rows.map(fromOutside)).toEqual([0, 6_000]);
    expect(partlyNote(table.rows)).toBe("Areas whose road reaches no outside connection: 1 load of raw materials unsold, 3 loads of goods unmet.");
  });
});

describe("the statistics panel's trade series", () => {
  it("reads the monthly shares the sim samples and the last balance's share now", () => {
    const stats = createStats();
    stats.trade.goodsImported = Int32Array.from([1000, 750, 4]);
    stats.next = 3;
    const series = seriesById("goodsImported");
    expect(series.group).toBe("Trade");
    expect(series.history({ stats, budget: { treasury: 0, lastMonth: {} as never } })?.values).toEqual(Int32Array.from([1000, 750, 4]));
    expect(series.now({ stats, budget: { treasury: 0, lastMonth: {} as never }, tradeTotals: figures({ goods: { need: 4, local: 1, imported: 3 } }) })).toBe(750);
    expect(series.now({ stats, budget: { treasury: 0, lastMonth: {} as never } })).toBe(0);
    expect(series.format(750)).toBe("75% from outside the city");
    expect(series.short?.(4)).toBe("0.4%");
  });
});

describe("the trade panel's trend line", () => {
  it("runs from the oldest month on the left to the newest on the right, 0 at the bottom and 100% at the top", () => {
    expect(trendPath([])).toBe("");
    expect(trendPath([500])).toBe("");
    expect(trendPath([0, 1000])).toBe("M0.0,36.0L300.0,4.0");
    expect(trendPath([500, 250, 2000])).toBe("M0.0,20.0L150.0,28.0L300.0,4.0");
  });

  it("leaves out the months before the city needed any, and keeps a city that never imported", () => {
    expect(trendSamples([0, 0, 400, 0, 300])).toEqual([400, 0, 300]);
    expect(trendSamples([0, 0, 0])).toEqual([0, 0, 0]);
    expect(trendSamples([200, 0])).toEqual([200, 0]);
    expect(trendSamples([])).toEqual([]);
  });
});
