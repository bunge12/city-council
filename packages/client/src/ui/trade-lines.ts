// What the readouts and the trade panel say of the daily balance (M5.7-17,
// PRD "What the player sees" under M5.7). The sim keeps the balance's
// figures by traffic zone and for the city, in whole thousandths of a truck
// load a day (trade-figures.ts). A building's readout reads its zone's, so
// it says "this area"; the panel reads the city's. A truck load is the unit
// throughout: money is in the budget panel and the tax readout. Pure, so the
// lines are checked without a page.

import { BUILDING_TYPES, LOAD_UNITS, TRADE_FIGURES, TRADE_FLOWS, TRADE_GOODS, type TradeFlow, type TradeGood } from "@city-council/sim";

/** What each thing is called, at the start of a line and in the middle of one. */
const NAMES: Record<TradeGood, { title: string; lower: string }> = {
  materials: { title: "Raw materials", lower: "raw materials" },
  goods: { title: "Goods", lower: "goods" },
};

/** Where flow `flow` of thing `good` is in one zone's figures, or in the city's. */
function at(good: TradeGood, flow: TradeFlow): number {
  return TRADE_GOODS.indexOf(good) * TRADE_FLOWS.length + TRADE_FLOWS.indexOf(flow);
}

/** Flow `flow` of thing `good` in `figures`, one zone's or the city's. */
function figure(figures: ArrayLike<number>, good: TradeGood, flow: TradeFlow): number {
  return figures[at(good, flow)] ?? 0;
}

/** Thousandths of a load as loads: one decimal under 10, the ".0" dropped, and whole above. "0.4", "3", "1,204". */
export function loadsText(thousandths: number): string {
  const loads = thousandths / LOAD_UNITS;
  if (loads < 10) {
    const text = (Math.round(loads * 10) / 10).toFixed(1);
    return text.endsWith(".0") ? text.slice(0, -2) : text;
  }
  return Math.round(loads).toLocaleString("en-US");
}

/**
 * Thousandths of a load as the trade panel's figures give them, short
 * enough that four sit side by side in the panel at any size of city: as
 * `loadsText` under 10,000, then "33.4K" and "1.2M".
 */
export function loadsShort(thousandths: number): string {
  const loads = thousandths / LOAD_UNITS;
  if (Math.round(loads) < 10_000) return loadsText(thousandths);
  // Rounded first, so a figure that rounds up to the next unit takes it: "1M", not "1000K".
  const short = (value: number) => (value < 100 ? Math.round(value * 10) / 10 : Math.round(value));
  const k = short(loads / 1000);
  const [value, unit] = k < 1000 ? [k, "K"] : [short(loads / 1_000_000), "M"];
  return `${value}${unit}`;
}

/** Thousandths of a load in full, for a screen reader and the tooltip: "33,385 truck loads a day". */
export function loadsFull(thousandths: number): string {
  return `${(thousandths / LOAD_UNITS).toLocaleString("en-US", { maximumFractionDigits: 1 })} truck loads a day`;
}

/** The trend's size in SVG units; it stretches to the card's width. */
export const TREND_W = 300;
export const TREND_H = 40;
const TREND_PAD = 4;

/**
 * The months the trade panel's trend draws, shares in thousandths, oldest
 * first: the samples given less the leading months at 0, which are the
 * months before the city needed any (a sample of a thing nobody needs is 0,
 * and a new city's first is taken before anything stands). All at 0, a
 * city that never imported, they stay.
 */
export function trendSamples(samples: readonly number[]): number[] {
  const first = samples.findIndex((v) => v > 0);
  return first <= 0 ? [...samples] : samples.slice(first);
}

/** A path through `samples`, shares in thousandths, oldest first, 0 at the bottom and 100% at the top. Empty under two samples. */
export function trendPath(samples: readonly number[]): string {
  const n = samples.length;
  if (n < 2) return "";
  const y = (v: number) => TREND_H - TREND_PAD - (Math.min(1000, Math.max(0, v)) / 1000) * (TREND_H - 2 * TREND_PAD);
  return samples.map((v, k) => `${k === 0 ? "M" : "L"}${((k / (n - 1)) * TREND_W).toFixed(1)},${y(v).toFixed(1)}`).join("");
}

/** Where the bounds of the trend sit: 100% and 0. */
export const TREND_BOUNDS = [TREND_PAD, TREND_H - TREND_PAD] as const;

/** Thousandths of a load with the word: "1 load", "0.4 loads". */
export function loadsWithUnit(thousandths: number): string {
  const text = loadsText(thousandths);
  return `${text} ${text === "1" ? "load" : "loads"}`;
}

/** `part` of `whole` as a whole percentage, "under 1%" for a share that rounds to nothing. */
export function shareText(part: number, whole: number): string {
  if (!(whole > 0) || !(part > 0)) return "0%";
  const percent = Math.round((part * 100) / whole);
  return percent < 1 ? "under 1%" : `${Math.min(100, percent)}%`;
}

/** What a building of type `type` does in the chain: takes raw materials (a factory), takes goods (a shop or a mixed building), or makes raw materials (a plant). Null outside it. */
export type ChainRole = { takes: TradeGood } | { makes: "materials" };

export function chainRole(type: number): ChainRole | null {
  const t = BUILDING_TYPES[type];
  if (!t) return null;
  if (t.makes === "materials") return { makes: "materials" };
  if (t.takes === "materials" || t.takes === "goods") return { takes: t.takes };
  return null;
}

/**
 * Shares of `whole` named in order, those of nothing left out, "all ..."
 * when one holds it all. With more than one, none reads 100%: a share that
 * rounds to it next to a sliver reads 99%.
 */
function sharesText(parts: readonly [number, string][], whole: number): string {
  const some = parts.filter(([n]) => n > 0);
  if (some.length === 1 && some[0] && some[0][0] >= whole) return `all ${some[0][1]}`;
  return some.map(([n, words]) => `${some.length > 1 ? shareText(n, whole).replace(/^100%$/, "99%") : shareText(n, whole)} ${words}`).join(", ");
}

/**
 * The supply line of the readout of a building of type `type` (M5.7-17),
 * from its traffic zone's figures (`TRADE_FIGURES` of them), or null where
 * it says none. A factory says where its zone's raw materials come from and
 * a shop its goods: from makers in the city, imported, or unmet where the
 * zone's road reaches no outside connection. A plant says where its zone's
 * raw materials go: to the city's factories, exported, or unsold. The
 * figures are the zone's, so the line says "this area". `zone` null is a
 * city the balance has not landed in yet. A building outside the chain, or
 * whose zone needs or makes none of its thing, has no line.
 */
export function supplyLine(type: number, zone: ArrayLike<number> | null): string | null {
  const role = chainRole(type);
  if (!role) return null;
  if ("makes" in role) {
    const name = NAMES[role.makes];
    if (zone === null) return `${name.title} from this area: no figures until the first game day ends`;
    const made = figure(zone, role.makes, "made");
    if (!(made > 0)) return null;
    const where = sharesText(
      [
        [figure(zone, role.makes, "supplied"), "to the city's factories"],
        [figure(zone, role.makes, "exported"), "exported"],
        [figure(zone, role.makes, "unsold"), "unsold, no road out"],
      ],
      made,
    );
    return `${name.title} from this area: ${where}`;
  }
  const name = NAMES[role.takes];
  if (zone === null) return `${name.title} in this area: no figures until the first game day ends`;
  const need = figure(zone, role.takes, "need");
  if (!(need > 0)) return null;
  const from = sharesText(
    [
      [figure(zone, role.takes, "local"), "from the city"],
      [figure(zone, role.takes, "imported"), "imported"],
      [figure(zone, role.takes, "unmet"), "unmet, no road out"],
    ],
    need,
  );
  return `${name.title} in this area: ${from}`;
}

/** `supplyLine` for a zone's figures as the mirror gives them (`buildingTrade`): none for a building in no zone (undefined). */
export function supplyOf(type: number, zone: ArrayLike<number> | null | undefined): string | null {
  return zone === undefined ? null : supplyLine(type, zone);
}

/** The hint under a chain building's readout: a click on it opens the trade panel. */
export const TRADE_HINT = "Click for the trade panel";

/** Of a row's need, what no maker in the city met: imported, and unmet where no road reaches an outside connection. The share the statistics graph keeps (`tradeSample`). */
export function fromOutside(row: TradeRow): number {
  return row.imported + row.unmet;
}

/** One row of the trade panel: a day's figures for one thing, in thousandths of a load. */
export interface TradeRow {
  good: TradeGood;
  label: string;
  need: number;
  made: number;
  /** What the city's takers used: from its makers, and imported. */
  used: number;
  imported: number;
  exported: number;
  unmet: number;
  unsold: number;
}

/**
 * What the trade panel shows: `none` before the first balance lands;
 * `empty` for a city that makes and needs nothing in the chain; `cutOff`
 * for one where nothing came in or went out but some need went unmet or
 * something made went unsold, which the balance writes only where a zone's
 * road reaches no outside connection, whose columns are unmet and unsold
 * in place of zeros; and
 * `open` otherwise, with `partly` when some areas are cut off all the same.
 */
export interface TradeTable {
  state: "none" | "empty" | "cutOff" | "open";
  rows: TradeRow[];
  /** In an open city, the unmet and unsold of areas whose road reaches no connection. */
  partly: boolean;
}

/** The panel's table from the city's figures, `tradeTotals` (empty before any balance). */
export function tradeTable(totals: ArrayLike<number>): TradeTable {
  if (totals.length < TRADE_FIGURES) return { state: "none", rows: [], partly: false };
  const rows = TRADE_GOODS.map((good): TradeRow => {
    const f = (flow: TradeFlow) => figure(totals, good, flow);
    return {
      good,
      label: NAMES[good].title,
      need: f("need"),
      made: f("made"),
      used: f("local") + f("imported"),
      imported: f("imported"),
      exported: f("exported"),
      unmet: f("unmet"),
      unsold: f("unsold"),
    };
  });
  const sum = (key: keyof Omit<TradeRow, "good" | "label">) => rows.reduce((n, r) => n + r[key], 0);
  if (sum("need") + sum("made") <= 0) return { state: "empty", rows, partly: false };
  const across = sum("imported") + sum("exported");
  const stuck = sum("unmet") + sum("unsold");
  if (across <= 0 && stuck > 0) return { state: "cutOff", rows, partly: false };
  return { state: "open", rows, partly: stuck > 0 };
}

/** The note under an open city's table when some areas reach no outside connection, or null. */
export function partlyNote(rows: readonly TradeRow[]): string | null {
  const parts: string[] = [];
  for (const r of rows) {
    const name = NAMES[r.good].lower;
    if (r.unmet > 0) parts.push(`${loadsWithUnit(r.unmet)} of ${name} unmet`);
    if (r.unsold > 0) parts.push(`${loadsWithUnit(r.unsold)} of ${name} unsold`);
  }
  return parts.length > 0 ? `Areas whose road reaches no outside connection: ${parts.join(", ")}.` : null;
}
