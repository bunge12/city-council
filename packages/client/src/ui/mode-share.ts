// How the city travels, for the statistics panel and the debug panel
// (M6-19, PRD "City statistics"). The sim keeps each month's share of the
// trips by mode in the history (`stats.modes`) and, from the last landing,
// each traffic zone's trips by mode (`traffic.modeTrips`) and each line's
// riders. This reads them into the graph's four lines and the figures under
// it. Display only: nothing here writes state.

import { HISTORY_LENGTH, MODES, MODE_SERIES, trafficZoneAt, type Mode, type ModeSeries, type StatsState } from "@city-council/sim";
import { MODE_COLOURS } from "../render/config";
import { lastSamples } from "./stat-series";

/** What puts the mode share graph up, where a series' id puts up its own (`statsSeries` in the store). */
export const MODE_SHARE = "modeShare";

export interface ModeEntry {
  mode: Mode;
  /** Its history in the sim's statistics. */
  series: ModeSeries;
  /** In the legend, the tooltip and the list. */
  label: string;
  /** At the end of its line, where there is room for one word. */
  short: string;
  /** A CSS colour: the mode's everywhere (`MODE_COLOURS`). */
  color: string;
}

const LABELS: Record<Mode, { label: string; short: string }> = {
  driving: { label: "Car", short: "Car" },
  bus: { label: "Bus", short: "Bus" },
  cycling: { label: "Bike", short: "Bike" },
  walking: { label: "On foot", short: "Foot" },
};

/** The ways to travel, in the sim's order. */
export const MODE_ENTRIES: readonly ModeEntry[] = MODE_SERIES.map((series, m) => {
  const mode = MODES[m] as Mode;
  return { mode, series, ...LABELS[mode], color: `#${MODE_COLOURS[mode].toString(16).padStart(6, "0")}` };
});

/** Trips a day by mode, in `MODES` order, in whole people's trips, and all of them. */
export interface ModeTrips {
  byMode: number[];
  all: number;
}

let counted: { from: Float64Array; trips: ModeTrips } | null = null;

/**
 * The city's trips a day by mode at the last landing, or null before one
 * has counted any. The copy gets a new array with each landing, so the sum
 * is kept until then.
 */
export function cityModeTrips(modeTrips: Float64Array): ModeTrips | null {
  if (counted?.from !== modeTrips) {
    const byMode = MODES.map(() => 0);
    for (let i = 0; i < modeTrips.length; i++) byMode[i % MODES.length] = (byMode[i % MODES.length] ?? 0) + (modeTrips[i] ?? 0) / 1000;
    counted = { from: modeTrips, trips: { byMode, all: byMode.reduce((a, b) => a + b, 0) } };
  }
  return counted.trips.all > 0 ? counted.trips : null;
}

/**
 * People who board a bus a day; one who changes lines boards twice. As the
 * last landing counted them, a line deleted since included, so the figure
 * goes with the trips by bus beside it, which are that landing's too.
 */
export function busRidersADay(linePaths: { riders: ArrayLike<number> }): number {
  let sum = 0;
  for (let id = 0; id < linePaths.riders.length; id++) sum += linePaths.riders[id] ?? 0;
  return sum / 1000;
}

/** A share of `all` as a percentage: "37%", "0.4%" under 1%. */
export function shareText(part: number, all: number): string {
  const percent = all > 0 ? (part / all) * 100 : 0;
  if (percent <= 0) return "0%";
  if (percent < 0.05) return "<0.1%";
  return percent < 0.95 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`;
}

/**
 * The last `months` months' shares, oldest first: for each month the four
 * modes' thousandths, or null for a month with no trips counted, as every
 * month before the city's first landing is.
 */
export function modeMonths(stats: Pick<StatsState, "modes" | "next">, months: number): (number[] | null)[] {
  const series = MODE_SERIES.map((name) => lastSamples({ values: stats.modes[name], next: stats.next, capacity: HISTORY_LENGTH }, months));
  return (series[0] ?? []).map((_, k) => {
    const shares = series.map((s) => s[k] ?? 0);
    return shares.some((v) => v > 0) ? shares : null;
  });
}

/**
 * One mode's line over the months, broken where a month has no trips. A
 * month alone between two such is a line of no length, which its round cap
 * draws as a dot.
 */
export function modePath(months: readonly (readonly number[] | null)[], mode: number, xOf: (k: number) => number, yOf: (v: number) => number): string {
  let path = "";
  let run = 0;
  months.forEach((shares, k) => {
    if (!shares) {
      if (run === 1) path += "h0";
      run = 0;
      return;
    }
    path += `${run === 0 ? "M" : "L"}${xOf(k).toFixed(1)},${yOf(shares[mode] ?? 0).toFixed(1)}`;
    run++;
  });
  return run === 1 ? `${path}h0` : path;
}

/** `ys` moved apart, each at least `gap` from the next and all between `top` and `bottom`, in the order they stand in, equal ones in the order given. */
export function spread(ys: readonly number[], gap: number, top: number, bottom: number): number[] {
  const order = ys.map((_, i) => i).sort((a, b) => (ys[a] ?? 0) - (ys[b] ?? 0) || a - b);
  const out = [...ys];
  let least = top;
  for (const i of order) {
    out[i] = Math.max(out[i] ?? 0, least);
    least = (out[i] ?? 0) + gap;
  }
  let most = bottom;
  for (const i of [...order].reverse()) {
    out[i] = Math.min(out[i] ?? 0, most);
    most = (out[i] ?? 0) - gap;
  }
  return out;
}

/** The debug panel's line for the traffic zone at (x, z): its trips out a day and their shares by mode. */
export function zoneModesText(modeTrips: ArrayLike<number>, x: number, z: number): string {
  const zone = trafficZoneAt(x, z);
  const trips = MODES.map((_, m) => (modeTrips[zone * MODES.length + m] ?? 0) / 1000);
  const all = trips.reduce((a, b) => a + b, 0);
  if (all <= 0) return `Zone ${zone}: no trips`;
  return `Zone ${zone}: ${Math.round(all).toLocaleString("en-US")} trips a day, ${MODE_ENTRIES.map((e, m) => `${e.label.toLowerCase()} ${shareText(trips[m] ?? 0, all)}`).join(", ")}`;
}
