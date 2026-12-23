// The daily balance's figures (M5.7-06, PRD "Local first, then trade"): how
// they are laid out in state, and the shares the statistics history keeps.
// trade.ts works them out in the assignment job. Kept apart from it, with
// no imports, so the statistics and the checks of a save can read the
// layout without the trip table's code.
//
// Two things move: raw materials, which materials plants make and factories
// take, and goods, which factories make and shops take. For each, a traffic
// zone has eight figures, every one in whole thousandths of a truck load a
// day:
//
// - `need`: what the zone's takers need, factories for raw materials and
//   shops for goods
// - `made`: what the zone's makers made
// - `local`: of the need, what came from makers in the city, the zone's own
//   included
// - `supplied`: of what was made, what takers in the city took
// - `imported`: of the need, what came in through an outside connection
// - `exported`: of what was made, what left through one
// - `unmet`: of the need, what nothing met, in a zone whose road reaches no
//   outside connection
// - `unsold`: of what was made, what nothing took, in such a zone
//
// So in each zone `need = local + imported + unmet` and `made = supplied +
// exported + unsold`, and over the city `local` adds up to `supplied`.

/** The two things the chain moves, in the order the figures hold them. */
export const TRADE_GOODS = ["materials", "goods"] as const;
export type TradeGood = (typeof TRADE_GOODS)[number];

/** A zone's figures for each thing, in the order they are held. */
export const TRADE_FLOWS = ["need", "made", "local", "supplied", "imported", "exported", "unmet", "unsold"] as const;
export type TradeFlow = (typeof TRADE_FLOWS)[number];

/** The figures a zone holds: each flow of each thing. */
export const TRADE_FIGURES = TRADE_GOODS.length * TRADE_FLOWS.length;

/** The figures are whole thousandths of a truck load. */
export const LOAD_UNITS = 1000;

/** Where flow `flow` of thing `good` of zone `zone` is in the zone figures; zone 0 for the city's totals. */
export function tradeIndex(zone: number, good: TradeGood, flow: TradeFlow): number {
  return zone * TRADE_FIGURES + TRADE_GOODS.indexOf(good) * TRADE_FLOWS.length + TRADE_FLOWS.indexOf(flow);
}

/**
 * The series the statistics history keeps of the balance, as whole
 * thousandths: of the raw materials the city's factories need, and of the
 * goods its shops need, the share that no maker in the city met. That is
 * what was imported, and in a city whose road reaches no outside
 * connection what was unmet, which costs what an import costs (M5_7.md,
 * "One pass, not a solver").
 */
export const TRADE_SERIES = ["materialsImported", "goodsImported"] as const;
export type TradeSeries = (typeof TRADE_SERIES)[number];
export type TradeSample = Record<TradeSeries, number>;

/** The shares of `totals`, the city's figures (`tradeTotals`), as the history keeps them: 0 for a thing nobody needs, and before any balance. */
export function tradeSample(totals: Float64Array): TradeSample {
  const share = (good: TradeGood): number => {
    const need = totals[tradeIndex(0, good, "need")] ?? 0;
    if (!(need > 0)) return 0;
    const outside = (totals[tradeIndex(0, good, "imported")] ?? 0) + (totals[tradeIndex(0, good, "unmet")] ?? 0);
    return Math.floor((outside * LOAD_UNITS) / need + 0.5);
  };
  return { materialsImported: share("materials"), goodsImported: share("goods") };
}

/** Whether every figure in `array` is a whole number of at least 0. */
export function wholeFigures(array: Float64Array): boolean {
  for (let i = 0; i < array.length; i++) {
    const v = array[i] as number;
    if (!(Number.isSafeInteger(v) && v >= 0)) return false;
  }
  return true;
}
