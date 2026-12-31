// M6-12 (#1066): fares and the buses' running cost. The fare is state, set
// by SetFare; the fares are charged once a day from the last landing's trips
// by bus, and the running cost from each running line's buses and every
// stop's upkeep, each day's share exact so a month adds up to the dollar.

import { describe, expect, it } from "vitest";
import { createState, type SimState } from "../src/state";
import { TIME_BALANCE, yearDays } from "../src/calendar";
import { ECONOMY } from "../src/economy/balance";
import { LINE, dailyShare } from "../src/economy/budget";
import { busesCostPerDay, chargeTransit, farePayload, faresPerYear, lineCostPerDay, stopsUpkeepPerYear } from "../src/economy/fares";
import { deleteLine, linesFrom } from "../src/transit/lines";
import { STOP_IN_USE, createStops } from "../src/transit/stops";
import { createBusTrips } from "../src/transit/bus-trips";
import { createLinePaths } from "../src/transit/line-paths";
import { closeMonth } from "../src/economy/budget";
import { COMMANDS } from "../src/commands";
import { MODES, MODE_BUS, NOT_OFFERED, SHARE_UNITS, WEALTH_BANDS, modeSplitterOf, splitPairBandsWithBus } from "../src/traffic/modes";
import { TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, type TrafficZones } from "../src/traffic/zones";

const DAY = TIME_BALANCE.ticksPerDay;
const T = ECONOMY.transit;

/** A new city with `stops` stops, the lines `rows` give, each with the riders a day it says, landed, and `people` thousandths of a person a day by bus, in pairs of the given sizes. */
function town(stops: number, lines: { stops: number[]; buses: number; riders?: number }[], people: number[]): SimState {
  const state = createState(7);
  const s = createStops();
  state.stops = { ...s, seg: new Int32Array(stops), along: new Int32Array(stops), x: new Float64Array(stops), z: new Float64Array(stops), flags: new Uint8Array(stops).fill(STOP_IN_USE), placed: new Float64Array(stops) };
  state.lines = linesFrom(lines.map((l, id) => ({ id, name: `Line ${id + 1}`, colour: id, buses: l.buses, made: id, stops: l.stops })));
  const n = lines.length;
  state.linePaths = { ...createLinePaths(), from: new Float64Array(n), made: Float64Array.from(lines, (_, id) => id), riders: Float64Array.from(lines, (l) => l.riders ?? 0) };
  state.busTrips = { ...createBusTrips(), people: Float64Array.from(people), to: new Int32Array(people.length), board: new Int32Array(people.length), leave: new Int32Array(people.length) };
  return state;
}

/** Runs `chargeTransit` on the first tick of each day from day `from` for `days` days, and returns what it moved on each line. */
function chargeDays(state: SimState, from: number, days: number): { fares: number; operating: number } {
  const fares0 = state.budget.month[LINE.transitFares] ?? 0;
  const operating0 = state.budget.month[LINE.transitOperating] ?? 0;
  for (let day = from; day < from + days; day++) {
    state.tick = day * DAY;
    chargeTransit(state);
    // Not on any other tick of the day.
    state.tick = day * DAY + 1;
    chargeTransit(state);
  }
  return { fares: (state.budget.month[LINE.transitFares] ?? 0) - fares0, operating: (state.budget.month[LINE.transitOperating] ?? 0) - operating0 };
}

/** The share of `yearly` the days `from` up to `from + days` take, worked out once: floor(Y × end / D) less floor(Y × start / D). */
function monthFigure(yearly: number, from: number, days: number): number {
  const D = yearDays();
  return Math.floor((yearly * (from + days)) / D) - Math.floor((yearly * from) / D);
}

describe("fares and running cost (M6-12)", () => {
  it("adds a month of days up to the month's figure to the dollar, on both lines", () => {
    // 1,234.567 trips a day at an odd fare, so no day's share is whole.
    const state = town(7, [{ stops: [0, 1, 2], buses: 3 }, { stops: [3, 4, 5, 3], buses: 5 }], [1_000_000, 234_567]);
    state.budget.fare = 237;
    const yearlyFares = faresPerYear(state);
    expect(yearlyFares).toBe(Math.floor((1_234_567 * 237 * yearDays()) / 100_000));
    // Each month of the year, and the year whole.
    let from = 0;
    for (const days of TIME_BALANCE.monthDays) {
      const moved = chargeDays(state, from, days);
      expect(moved.fares).toBe(monthFigure(yearlyFares, from, days));
      expect(moved.operating).toBe(days * 8 * T.busPerDay + monthFigure(7 * ECONOMY.stops.upkeepPerYear, from, days));
      from += days;
    }
    expect(state.budget.month[LINE.transitFares]).toBe(yearlyFares);
    expect(state.budget.month[LINE.transitOperating]).toBe(yearDays() * 8 * T.busPerDay + 7 * ECONOMY.stops.upkeepPerYear);
    // The treasury moved by exactly the two lines.
    expect(state.budget.treasury - state.budget.opening).toBe(yearlyFares - (state.budget.month[LINE.transitOperating] ?? 0));
  });

  it("keeps each line's fares and cost for the month, which add up to the ledger's lines less the stops' upkeep, and files them at the month's close", () => {
    // Line 1's riders count those changing onto it from line 0, so the lines' riders are more than the trips.
    const state = town(6, [{ stops: [0, 1, 2], buses: 3, riders: 700_000 }, { stops: [2, 3], buses: 2, riders: 300_000 }, { stops: [4, 4], buses: 9, riders: 0 }], [450_000, 400_001]);
    state.budget.fare = 311;
    chargeDays(state, 0, 31);
    const m = state.budget.lineMonth;
    // The line that does not run never had a figure, so the array stops before it.
    expect(m.length).toBe(4);
    const fares = (m[0] ?? 0) + (m[2] ?? 0) + (m[4] ?? 0);
    const cost = (m[1] ?? 0) + (m[3] ?? 0) + (m[5] ?? 0);
    expect(fares).toBe(state.budget.month[LINE.transitFares]);
    expect(cost).toBe((state.budget.month[LINE.transitOperating] ?? 0) - monthFigure(6 * ECONOMY.stops.upkeepPerYear, 0, 31));
    // Shared by riders, 7 to 3, to within a dollar a day; the line that does not run takes nothing.
    expect(Math.abs((m[0] ?? 0) - 0.7 * fares)).toBeLessThanOrEqual(31);
    expect(m[1]).toBe(31 * 3 * T.busPerDay);
    expect(m[3]).toBe(31 * 2 * T.busPerDay);
    expect([m[4] ?? 0, m[5] ?? 0]).toEqual([0, 0]);
    // The close files them as last month's and starts the month at 0.
    const kept = Array.from(m);
    closeMonth(state.budget);
    expect(Array.from(state.budget.lineLastMonth)).toEqual(kept);
    expect(Array.from(state.budget.lineMonth)).toEqual([0, 0, 0, 0]);
    // A line deleted takes its figures with it, so a line made later under its id starts at 0.
    chargeDays(state, 31, 1);
    expect(state.budget.lineMonth[0]).toBeGreaterThan(0);
    deleteLine(state, 0);
    expect([state.budget.lineMonth[0], state.budget.lineMonth[1], state.budget.lineLastMonth[0], state.budget.lineLastMonth[1]]).toEqual([0, 0, 0, 0]);
    expect(state.budget.lineMonth[3]).toBe(2 * T.busPerDay);
  });

  it("charges a line that does not run nothing for its buses, and a stop its upkeep whether a line calls there or not", () => {
    // Line 0 runs; line 1 has one stop twice, so it does not; stops 3 and 4 have no line.
    const state = town(5, [{ stops: [0, 1], buses: 2 }, { stops: [2, 2], buses: 40 }], []);
    expect(lineCostPerDay(state, 0)).toBe(2 * T.busPerDay);
    expect(lineCostPerDay(state, 1)).toBe(0);
    expect(busesCostPerDay(state)).toBe(2 * T.busPerDay);
    expect(stopsUpkeepPerYear(state)).toBe(5 * ECONOMY.stops.upkeepPerYear);
    const moved = chargeDays(state, 40, 1);
    expect(moved.operating).toBe(2 * T.busPerDay + dailyShare(5 * ECONOMY.stops.upkeepPerYear, 40));
    expect(moved.fares).toBe(0);
  });

  it("earns nothing at a fare of zero, however many ride", () => {
    const state = town(2, [{ stops: [0, 1], buses: 1 }], [9_000_000]);
    expect(faresPerYear(state)).toBeGreaterThan(0);
    state.budget.fare = 0;
    expect(faresPerYear(state)).toBe(0);
    expect(chargeDays(state, 0, 31).fares).toBe(0);
  });

  it("covers about a third of a line's running cost from fares at a healthy load, at the defaults", () => {
    // 27 riders an hour of a 12 hour day for each bus (economy.json's transit note).
    const buses = 6;
    const state = town(2, [{ stops: [0, 1], buses }], [buses * 27 * 12 * 1000]);
    const fares = faresPerYear(state) / yearDays();
    const share = fares / busesCostPerDay(state);
    expect(share).toBeGreaterThan(0.25);
    expect(share).toBeLessThan(0.4);
  });

  it("takes SetFare from 0 to three times the default, in whole cents, and refuses anything else", () => {
    expect(T.maxFareCents).toBe(3 * T.fareCents);
    expect(farePayload({ cents: 0 })).toEqual({ cents: 0 });
    expect(farePayload({ cents: -0 })).toEqual({ cents: 0 });
    expect(Object.is((farePayload({ cents: -0 }) as { cents: number }).cents, 0)).toBe(true);
    expect(farePayload({ cents: T.maxFareCents })).toEqual({ cents: T.maxFareCents });
    expect(farePayload({ cents: T.maxFareCents + 1 })).toContain("The fare runs from $0.00 to $7.50");
    expect(farePayload({ cents: -1 })).toContain("The fare runs from");
    expect(farePayload({ cents: 2.5 })).toContain("whole number of cents");
    expect(farePayload({ dollars: 2 })).toContain("whole number of cents");
    expect(farePayload(null)).toContain("needs the fare");
    const state = createState(1);
    expect(state.budget.fare).toBe(T.fareCents);
    const command = { seq: 1, playerId: "p1", type: "SetFare", payload: { cents: 125 } };
    const def = COMMANDS["SetFare"];
    if (!def) return expect.fail("SetFare is not a command");
    expect(def.validate(state, command)).toBeNull();
    def.apply(state, command);
    expect(state.budget.fare).toBe(125);
  });
});

describe("the fare in the split (M6-12)", () => {
  const centreX = Float64Array.from({ length: TRAFFIC_ZONES }, (_, z) => ((z % TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE);
  const centreZ = Float64Array.from({ length: TRAFFIC_ZONES }, (_, z) => (Math.floor(z / TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE);
  const zones = { centreX, centreZ } as unknown as TrafficZones;
  const splitter = (dollars: number) =>
    modeSplitterOf(zones, new Int32Array(TRAFFIC_ZONES), { travelTable: new Uint16Array(0), travelSources: new Int32Array(0), nodeX: new Float64Array(0), nodeZ: new Float64Array(0) }, new Float64Array(TRAFFIC_ZONES), dollars);
  const o = 20 * TRAFFIC_ZONES_PER_SIDE + 4;
  const d = o + 6;

  /** By band, the bus's share in thousandths of a trip from `o` to `d` at `cents`, the bus as quick as the drive. */
  function busShares(cents: number): number[] {
    const out = new Uint16Array(3 * WEALTH_BANDS);
    // The bus's perceived seconds: about the drive's, so every band takes it at a low fare.
    splitPairBandsWithBus(splitter(cents / 100), o, d, 700, out);
    const shares: number[] = [];
    for (let band = 0; band < WEALTH_BANDS; band++) {
      expect((out[3 * band] ?? 0) + (out[3 * band + 1] ?? 0) + (out[3 * band + 2] ?? 0)).toBe(SHARE_UNITS);
      shares.push(out[3 * band + 2] ?? 0);
    }
    return shares;
  }

  it("loses riders as the fare rises, the poorest first", () => {
    expect(MODES[MODE_BUS]).toBe("bus");
    expect(700).toBeLessThan(NOT_OFFERED);
    const free = busShares(0);
    const usual = busShares(T.fareCents);
    const top = busShares(T.maxFareCents);
    for (let band = 0; band < WEALTH_BANDS; band++) {
      expect(free[band], `band ${band} rides at no fare`).toBeGreaterThan(0);
      expect(usual[band] ?? 0, `band ${band}`).toBeLessThan(free[band] ?? 0);
      expect(top[band] ?? 0, `band ${band}`).toBeLessThan(usual[band] ?? 0);
    }
    // At every step up, the low band keeps the smallest part of its riders and the high band the largest.
    const kept = (from: number[], to: number[]) => to.map((t, band) => t / (from[band] ?? 1));
    for (const k of [kept(free, usual), kept(usual, top)]) {
      expect(k[0] ?? 0).toBeLessThan(k[1] ?? 0);
      expect(k[1] ?? 0).toBeLessThan(k[2] ?? 0);
    }
  });
});
