// How people travel: the graph's four lines and the figures under it (M6-19).
import { describe, expect, it } from "vitest";
import { HISTORY_LENGTH, MODES, MODE_SERIES, TRAFFIC_ZONES, createStats, trafficZoneAt, type StatsState } from "@city-council/sim";
import { MODE_ENTRIES, busRidersADay, cityModeTrips, modeMonths, modePath, shareText, spread, zoneModesText } from "../src/ui/mode-share";

/** Trips by zone and mode, in thousandths: `zones` gives some zones' trips by mode in whole trips. */
function tripsOf(zones: Record<number, number[]>): Float64Array {
  const out = new Float64Array(TRAFFIC_ZONES * MODES.length);
  for (const [zone, trips] of Object.entries(zones)) trips.forEach((t, m) => (out[Number(zone) * MODES.length + m] = t * 1000));
  return out;
}

/** A history of `months`, each the four modes' thousandths, or null for none counted, as the sim writes it. */
function historyOfModes(months: (number[] | null)[]): StatsState["modes"] {
  return Object.fromEntries(MODE_SERIES.map((name, m) => [name, Int32Array.from(months, (shares) => shares?.[m] ?? 0)])) as StatsState["modes"];
}

describe("how people travel", () => {
  it("names every mode the sim has, each with its own series and colour", () => {
    expect(MODE_ENTRIES.map((e) => e.mode)).toEqual([...MODES]);
    expect(MODE_ENTRIES.map((e) => e.series)).toEqual([...MODE_SERIES]);
    expect(new Set(MODE_ENTRIES.map((e) => e.color)).size).toBe(MODES.length);
  });

  it("adds every zone's trips up by mode, and has none before a landing or in a city nobody travels in", () => {
    expect(cityModeTrips(tripsOf({ 3: [60, 10, 5, 25], 900: [40, 0, 5, 55] }))).toEqual({ byMode: [100, 10, 10, 80], all: 200 });
    expect(cityModeTrips(new Float64Array(0))).toBeNull();
    expect(cityModeTrips(tripsOf({}))).toBeNull();
  });

  it("counts a bus rider on every line boarded", () => {
    expect(busRidersADay({ riders: Float64Array.of(1500, 0, 2500) })).toBe(4);
  });

  it("has nothing for the months before a city's first landing, and each month's shares after", () => {
    const stats = createStats();
    stats.modes = historyOfModes([null, null, [700, 0, 50, 250], [600, 100, 50, 250]]);
    stats.next = 4;
    expect(modeMonths(stats, 12)).toEqual([null, null, [700, 0, 50, 250], [600, 100, 50, 250]]);
    expect(modeMonths(stats, 1)).toEqual([[600, 100, 50, 250]]);
  });

  it("reads a history that has wrapped oldest first", () => {
    const stats = createStats();
    stats.modes = historyOfModes(Array.from({ length: HISTORY_LENGTH }, (_, i) => [i % 1000, 0, 0, 1000 - (i % 1000)]));
    stats.next = 3;
    expect(modeMonths(stats, 4).map((m) => m?.[0])).toEqual([(HISTORY_LENGTH - 1) % 1000, 0, 1, 2]);
  });

  it("breaks a line where no trips were counted, and draws a month alone as a dot", () => {
    const x = (k: number) => k * 10;
    const y = (v: number) => v;
    const months = [null, [1, 0, 0, 0], [2, 0, 0, 0], null, [3, 0, 0, 0], null, [4, 0, 0, 0]];
    expect(modePath(months, 0, x, y)).toBe("M10.0,1.0L20.0,2.0M40.0,3.0h0M60.0,4.0h0");
    expect(modePath([null, null], 0, x, y)).toBe("");
  });

  it("keeps the names at the lines' ends apart and inside the graph", () => {
    expect(spread([20, 80, 50], 12, 0, 100)).toEqual([20, 80, 50]);
    expect(spread([95, 96, 97, 10], 12, 0, 100)).toEqual([76, 88, 100, 10]);
    expect(spread([0, 0, 0], 12, 0, 100)).toEqual([0, 12, 24]);
  });

  it("writes shares whole, with a decimal under 1%", () => {
    expect([0, 0.3, 4, 96, 128, 1000].map((v) => shareText(v, 1000))).toEqual(["0%", "<0.1%", "0.4%", "10%", "13%", "100%"]);
    expect(shareText(0, 0)).toBe("0%");
  });

  it("gives the debug panel a zone's trips and their shares", () => {
    const zone = trafficZoneAt(1000, 2000);
    const trips = tripsOf({ [zone]: [1200, 400, 0, 400] });
    expect(zoneModesText(trips, 1000, 2000)).toBe(`Zone ${zone}: 2,000 trips a day, car 60%, bus 20%, bike 0%, on foot 20%`);
    expect(zoneModesText(trips, 3000, 2000)).toMatch(/^Zone \d+: no trips$/);
  });
});
