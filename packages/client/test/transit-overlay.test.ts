// M6-17 (#1071): the transit overlay's shapes, what it reads of a landing,
// and what the line panel and the stop's readout say of riders. On a sim
// state the way the page runs them on the mirror's copy.
import { describe, expect, it } from "vitest";
import {
  MORNING_PEAK,
  TRAFFIC_BALANCE,
  TRAFFIC_PERIODS,
  applyAssignment,
  assignmentInput,
  createBareState,
  creditMilestones,
  fundCity,
  runAssignment,
  step,
  submit,
  type SimState,
} from "@city-council/sim";
import { TRANSIT_LOOK } from "../src/render/config";
import type { RoadNet } from "../src/render/road-geometry";
import { buildRouteLines } from "../src/render/route-line-geometry";
import { buildStopDiscs, discAt, discRadius, layTransit, ribbonAt, ribbonBoxes, ribbonWidth, type TransitLine } from "../src/render/transit-geometry";
import { LineRoutes } from "../src/tools/line-routes";
import { TransitUse, lineUse, linesCalling, stopDay } from "../src/tools/transit-use";
import { fullWaitText, isFull, lineEntries, lineUseText } from "../src/ui/line-rows";
import { OVERLAYS, showsCells, toggledOverlay } from "../src/ui/overlays";
import { SHORTCUTS } from "../src/ui/shortcuts";
import { setTransitStop, toggleOverlay, useUi } from "../src/ui/store";
import { stopDayText } from "../src/ui/StopReadout";

const { ribbon, disc } = TRANSIT_LOOK;
/** A straight line east from (x0, 0) to (x1, 0). */
const east = (x0: number, x1: number): Float64Array => Float64Array.of(x0, 0, 0, (x0 + x1) / 2, 0, 0, x1, 0, 0);
/** A line of one hop along `edges`, each 100 m of road going east. */
const lineOn = (id: number, perHour: number, edges: number[]): TransitLine => ({ id, colour: 0x112233 * (id + 1), hops: [{ edges, lines: edges.map((e) => east((e >> 1) * 100, (e >> 1) * 100 + 100)), perHour }] });

describe("how wide a line and how large a stop is drawn", () => {
  it("widens a ribbon with its riders, from the least with none to the most at the scale's end and past it", () => {
    expect(ribbonWidth(0)).toBe(ribbon.minPx);
    expect(ribbonWidth(ribbon.fullAt)).toBe(ribbon.maxPx);
    expect(ribbonWidth(ribbon.fullAt * 10)).toBe(ribbon.maxPx);
    const widths = [0, 10, 100, 1000, 4000].map(ribbonWidth);
    for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeGreaterThan(widths[i - 1] ?? Infinity);
    // By the square root: four times the riders, twice the width over the least.
    expect(ribbonWidth(1200) - ribbon.minPx).toBeCloseTo(2 * (ribbonWidth(300) - ribbon.minPx), 9);
  });

  it("grows a disc's area with the people using the stop", () => {
    expect(discRadius(0)).toBe(disc.minPx);
    expect(discRadius(disc.fullAt * 2)).toBe(disc.maxPx);
    expect(discRadius(4000) - disc.minPx).toBeCloseTo(2 * (discRadius(1000) - disc.minPx), 9);
  });
});

describe("lines side by side", () => {
  it("lays two lines on one road beside each other in id order, with a gap and no overlap", () => {
    // Given out of order: the order is by id, not by how they come.
    const [b, a] = layTransit([lineOn(5, 1000, [0]), lineOn(2, 200, [0])]);
    if (!a || !b) return expect.fail("two ribbons");
    expect([a.line, b.line]).toEqual([2, 5]);
    expect(Array.from(a.across ?? [])).toEqual([ribbon.gapPx, ribbon.gapPx, ribbon.gapPx]);
    expect(a.widthPx).toBe(ribbonWidth(200));
    expect(b.widthPx).toBe(ribbonWidth(1000));
    for (const at of b.across ?? []) expect(at).toBeCloseTo(ribbon.gapPx + a.widthPx + ribbon.gapPx, 9);
    // And as drawn: heading east, right is south, +z. The second's inner edge is past the first's outer.
    const { positions } = buildRouteLines([a, b], 2, { gapPx: 0, lift: 0 });
    const z = (v: number) => positions[v * 3 + 2] ?? 0;
    expect(z(0)).toBeCloseTo(2 * ribbon.gapPx, 5);
    expect(z(1)).toBeCloseTo(2 * (ribbon.gapPx + a.widthPx), 5);
    expect(z(6)).toBeCloseTo(z(1) + 2 * ribbon.gapPx, 5);
    expect(z(7) - z(6)).toBeCloseTo(2 * b.widthPx, 4);
  });

  it("keeps the two ways of one road apart, and a line alone next to the centre line", () => {
    const [out, back] = layTransit([lineOn(0, 500, [0]), lineOn(1, 500, [1])]);
    expect(out?.across?.[0]).toBe(ribbon.gapPx);
    expect(back?.across?.[0]).toBe(ribbon.gapPx);
  });

  it("moves a line over where another joins its road, half way at the node", () => {
    const ribbons = layTransit([lineOn(0, 300, [2]), lineOn(1, 300, [0, 2])]);
    const across = ribbons[1]?.across ?? new Float64Array(0);
    const beside = 2 * ribbon.gapPx + ribbonWidth(300);
    // Two points on the first road, the node, and two on the second.
    expect(Array.from(across)).toEqual([ribbon.gapPx, ribbon.gapPx, (ribbon.gapPx + beside) / 2, beside, beside]);
  });

  it("gives a line one lane on a road two of its hops drive, as wide as the wider", () => {
    const one = lineOn(0, 100, [0]);
    const two = { ...one, hops: [...one.hops, { ...(one.hops[0] as TransitLine["hops"][number]), perHour: 900 }] };
    const ribbons = layTransit([two, lineOn(1, 100, [0])]);
    expect(ribbons.map((r) => r.across?.[0])).toEqual([ribbon.gapPx, ribbon.gapPx, 2 * ribbon.gapPx + ribbonWidth(900)]);
  });
});

describe("what is under the pointer", () => {
  /** Straight down, 2 pixels a metre. */
  const down = (x: number, _y: number, z: number) => ({ x: 2 * x, y: 2 * z });
  const SCALE = 0.5;

  it("finds the ribbon the pointer is on, or the nearest within reach", () => {
    const ribbons = layTransit([lineOn(0, 1000, [0]), lineOn(1, 1000, [0])]);
    const { positions } = buildRouteLines(ribbons, SCALE, { gapPx: 0, lift: 0 });
    const at = (px: number) => ribbonAt(ribbons, positions, ribbonBoxes(ribbons, positions), { x: 100, y: px }, down, 4);
    const w = ribbonWidth(1000);
    expect(at(ribbon.gapPx + w / 2)).toBe(0);
    expect(at(2 * ribbon.gapPx + 1.5 * w)).toBe(1);
    expect(at(-2)).toBe(0);
    expect(at(-4)).toBe(-1);
    expect(at(2 * ribbon.gapPx + 2 * w + 3)).toBe(1);
    expect(at(2 * ribbon.gapPx + 2 * w + 5)).toBe(-1);
    // Past its end.
    expect(ribbonAt(ribbons, positions, ribbonBoxes(ribbons, positions), { x: 220, y: 5 }, down, 4)).toBe(-1);
  });

  it("finds the disc on top, and none where the pointer is off them", () => {
    const discs = [{ stop: 3, x: 10, y: 0, z: 10, radiusPx: 10 }, { stop: 8, x: 16, y: 0, z: 10, radiusPx: 6 }];
    const at = (x: number, y: number) => discs[discAt(discs, SCALE, { x, y }, down, 0)]?.stop;
    expect(at(20, 20)).toBe(3);
    expect(at(28, 20)).toBe(8);
    expect(at(20, 31)).toBeUndefined();
  });

  it("builds each disc as a rim with a fill inside, the size asked for", () => {
    const { positions, indices } = buildStopDiscs([{ stop: 0, x: 100, y: 5, z: 50, radiusPx: 8 }], 3);
    const reach = (from: number) => Math.max(...Array.from({ length: disc.sides }, (_, i) => Math.hypot((positions[(from + 1 + i) * 3] ?? 0) - 100, (positions[(from + 1 + i) * 3 + 2] ?? 0) - 50)));
    expect(reach(0)).toBeCloseTo(24, 3);
    expect(reach(disc.sides + 1)).toBeCloseTo((8 - disc.rimPx) * 3, 3);
    expect(indices.length).toBe(2 * disc.sides * 3);
  });
});

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000) (road-geometry.test.ts).
let seq = 0;
function must(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}
const land = (state: SimState) => applyAssignment(state, runAssignment(assignmentInput(state)));

/** One street of 480 m with stops at 60, 240 and 420 m, line 0 through all three and line 1 between the first two. */
function street(): SimState {
  const state = createBareState(2026);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  must(state, "BuildRoad", { from: { x: 4150, z: 4600 }, to: { x: 4630, z: 4600 }, type: "street" });
  for (const x of [4210, 4390, 4570]) must(state, "PlaceStop", { x, z: 4600 });
  must(state, "CreateLine", { stops: [0, 1, 2] });
  must(state, "CreateLine", { stops: [0, 1] });
  return state;
}
const useOf = (state: SimState) => {
  const routes = new LineRoutes(() => state.roads as unknown as RoadNet, () => 0);
  return { routes, use: new TransitUse(routes) };
};
const draw = (state: SimState, use: TransitUse, period = MORNING_PEAK) => use.drawing(state, state.roads as unknown as RoadNet, period, (c) => c, () => () => 0);

describe("what the overlay reads of a landing", () => {
  it("draws nothing for a line until one lands, then every hop out and back, and a disc on each stop", () => {
    const state = street();
    const { use } = useOf(state);
    expect(draw(state, use)).toMatchObject({ ribbons: [] });
    expect(draw(state, use).discs.length).toBe(3);
    expect(use.stop(state, 0)).toBeNull();
    land(state);
    const { ribbons } = draw(state, use);
    expect(ribbons.map((r) => [r.line, r.hop])).toEqual([[0, 0], [0, 1], [0, 2], [0, 3], [1, 0], [1, 1]]);
  });

  it("widens each hop by its riders an hour in the period, and gives the same drawing until something changes", () => {
    const state = street();
    land(state);
    const first = state.linePaths.hopFirst[0] ?? 0;
    const hours = TRAFFIC_BALANCE.periods.hours;
    // Nobody lives here: riders as a landing would write them, in thousandths of a person a day.
    state.linePaths.hopRiders[(first + 1) * TRAFFIC_PERIODS + MORNING_PEAK] = 900_000 * hours.morningPeak;
    state.linePaths.hopRiders[(first + 1) * TRAFFIC_PERIODS + 1] = 100_000 * hours.midday;
    const { use } = useOf(state);
    const morning = draw(state, use);
    expect(morning.ribbons.map((r) => r.perHour)).toEqual([0, 900, 0, 0, 0, 0]);
    expect(morning.ribbons[1]?.widthPx).toBe(ribbonWidth(900));
    expect(draw(state, use)).toBe(morning);
    const midday = draw(state, use, 1);
    expect(midday).not.toBe(morning);
    expect(midday.ribbons[1]?.widthPx).toBe(ribbonWidth(100));
    must(state, "SetLineColour", { line: 0, colour: 7 });
    expect(draw(state, use, 1).ribbons[0]?.colour).toBe(7);
  });

  it("gives a stop its people while a line with figures calls there, and none to another placed under its id", () => {
    const state = street();
    land(state);
    const n = 3 * TRAFFIC_PERIODS;
    state.busTrips = { ...state.busTrips, stopBoard: new Float64Array(n), stopLeave: new Float64Array(n), stopChange: new Float64Array(n) };
    state.busTrips.stopBoard.set([5000, 6000, 7000, 8000], 2 * TRAFFIC_PERIODS);
    state.busTrips.stopLeave[2 * TRAFFIC_PERIODS] = 1500;
    state.busTrips.stopChange[2 * TRAFFIC_PERIODS + 3] = 2500;
    const { use } = useOf(state);
    const there = use.stop(state, 2);
    expect(there).toEqual({ on: [5, 6, 7, 8], off: [1.5, 0, 0, 0], change: [0, 0, 0, 2.5] });
    expect(there && stopDay(there)).toBe(30);
    // The busiest is drawn last, over the others.
    expect(draw(state, use).discs.at(-1)).toMatchObject({ stop: 2, radiusPx: discRadius(30) });
    // Its line loses it, and another stop takes its id further along: it has nobody yet.
    must(state, "RemoveStop", { stop: 2 });
    must(state, "PlaceStop", { x: 4500, z: 4600 });
    expect(state.stops.flags.length).toBe(3);
    expect(use.stop(state, 2)).toBeNull();
  });

  it("names the lines that call at a stop", () => {
    const state = street();
    expect(linesCalling(state.lines, 0)).toEqual([0, 1]);
    expect(linesCalling(state.lines, 2)).toEqual([0]);
  });
});

describe("a line's riders in the panel", () => {
  it("gives none before a landing, then its riders, its fullest hop and its capacity, and Full once its load is over that", () => {
    const state = street();
    const { routes } = useOf(state);
    expect(lineEntries(state, routes).entries[0]?.use).toBeNull();
    land(state);
    state.linePaths.riders[0] = 1_234_400;
    const quiet = lineUse(state, 0, routes.landed(state, 0));
    expect(quiet?.riders).toBe(1234.4);
    expect(isFull(quiet)).toBe(false);
    state.lineCrowds.load[0] = 1e9;
    const [entry] = lineEntries(state, routes).entries;
    expect(isFull(entry?.use ?? null)).toBe(true);
    expect(entry?.use?.load?.extraWait).toBeGreaterThan(0);
    // Its stops change: until the next landing the figures are not for the line as it is.
    must(state, "SetLineStops", { line: 0, stops: [0, 2] });
    expect(lineEntries(state, routes).entries[0]?.use).toBeNull();
  });

  it("says how much longer a full line's riders wait, under a second too", () => {
    expect(fullWaitText(130)).toBe("2 min 10 s");
    expect(fullWaitText(0)).toBe("under 1 s");
  });

  it("says them in words", () => {
    expect(lineUseText(null)).toBeNull();
    expect(lineUseText({ riders: 8300.4, load: { load: 1120, capacity: 2050, crowding: 0.55, extraWait: 0 } })).toBe("8,300 riders a day · fullest 1,120 of 2,050 an hour");
    expect(lineUseText({ riders: 1, load: null })).toBe("1 rider a day");
    expect(stopDayText({ on: 1240, off: 1190, change: 0 })).toBe("1,240 get on and 1,190 get off a day");
    expect(stopDayText({ on: 5, off: 5, change: 12 })).toBe("5 get on and 5 get off a day, 12 change lines");
  });
});

describe("the transit overlay among the others", () => {
  it("is in the list with a key of its own, hides the cells and puts the traffic overlay away", () => {
    const entry = OVERLAYS.find((o) => o.id === "transit");
    expect(entry).toBeDefined();
    expect(SHORTCUTS.filter((s) => s.codes.includes(entry?.code ?? "")).length).toBe(1);
    expect(showsCells("transit")).toBe(false);
    expect(toggledOverlay("traffic", "transit", null)).toBe("transit");
  });

  it("closes the stop's panel with it", () => {
    toggleOverlay("transit");
    setTransitStop(4);
    expect(useUi.getState().transitStop).toBe(4);
    toggleOverlay("traffic");
    expect(useUi.getState().transitStop).toBeNull();
    toggleOverlay("traffic");
    expect(useUi.getState().overlay).toBeNull();
  });
});
