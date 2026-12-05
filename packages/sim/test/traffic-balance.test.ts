// M5-22 (#486): the three traffic scenarios of the M5 exit test (M5.md),
// which take game weeks and so run here rather than in the walkthrough.
// Each runs on the commute town (commute-town.ts): homes on a grid of
// streets, workplaces on another 2 km south, and one avenue between them
// that every commute drives.
//
// - A town of density 1 has almost no road over capacity at the morning peak.
// - A density 3 district on avenues alone overloads them at the morning peak,
//   as the PRD intends ("Roads alone cannot carry a dense city").
// - A bypass beside the avenue takes a visible share of its load.
//
// The share of road length over capacity is the figure `pnpm balance`
// prints (balance/traffic-figures.ts). All three pass on the numbers from
// before the tuning pass. Measured on them, after four morning peak
// assignments: the density 1 town has 0% of its road over capacity and its
// avenue's fullest direction at 0.15 of capacity; the density 3 district's
// avenue is over capacity along all of its length, at 3.2 times, and 8.9%
// of the town's road length is; the bypass takes 31% of the morning cars
// between the grids, and the avenue's fall from about 17,700 to 14,400,
// though the cars between the grids rose from about 17,700 to 21,000 over
// the same days: the first read is after four blends from an empty road,
// short of settled, and the town keeps running. Since M5-30 (#569) routes
// the morning peak every game day, four landings are four days, not
// sixteen. The density 1 town's 0% and the density 3 district's figures
// are the same; the bypass takes 66% of the
// morning cars between the grids, and the avenue's fall from about 17,700
// to 6,700, with about 19,800 between the grids.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { step, type SimState } from "../src/index";
import { roadTypeIndex } from "../src/roads/balance";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { assignmentRoutes } from "../src/traffic/assign";
import { MORNING_PEAK, trafficRoadVolume, trafficWorstLoad } from "../src/traffic/traffic";
import { AVENUE_NORTH, AVENUE_SOUTH, BYPASS_NORTH, BYPASS_SOUTH, commuteTown, send } from "./commute-town";
import { assignmentOn } from "./assignment-switch";
import { overCapacityShare } from "./balance/traffic-figures";

/** At most this share of a density 1 town's road length is over capacity at the morning peak: "almost none". */
const ALMOST_NONE = 0.02;
/** At least this share of the avenue's length is over capacity at the morning peak in a density 3 district. */
const OVERLOADED = 0.9;
/** At least this share of the morning traffic between the two grids takes the bypass once it has settled: "visible". */
const VISIBLE = 0.25;
/** Morning peak assignments to let land before reading a town: enough for the blended volumes to come close to settling. */
const SETTLE = 4;

let restore: () => void = () => undefined;
beforeAll(() => {
  restore = assignmentOn();
});
afterAll(() => restore());

/** Steps until `landings` more jobs that routed the morning peak have landed, as `assignmentRoutes` names a job's periods: since M5-30 (#569), every game day's (#478). */
function morningLandings(state: SimState, landings: number): void {
  for (let n = 0; n < landings; n++) {
    const from = state.traffic.from;
    let k = 0;
    while (state.traffic.from === from || !assignmentRoutes(state.traffic.from, MORNING_PEAK)) {
      step(state);
      if (++k > 10 * 100) throw new Error("no morning peak assignment landed in ten game days");
    }
  }
}

/** The live avenue segments of the straight road at `x` between the two grids, with their lengths. */
function straight(state: SimState, x: number): { seg: number; length: number }[] {
  const r = state.roads;
  const avenue = roadTypeIndex("avenue");
  const on = (node: number) => Math.abs((r.nodeX[node] ?? 0) - x) < 1 && (r.nodeZ[node] ?? 0) >= AVENUE_NORTH.z - 1 && (r.nodeZ[node] ?? 0) <= AVENUE_SOUTH.z + 1;
  const found: { seg: number; length: number }[] = [];
  for (let seg = 0; seg < segmentIdLimit(r); seg++) {
    if (isSegment(r, seg) && r.segType[seg] === avenue && on(r.segA[seg] ?? 0) && on(r.segB[seg] ?? 0)) found.push({ seg, length: r.segLength[seg] ?? 0 });
  }
  if (found.length === 0) throw new Error(`no avenue between the grids at x ${x}`);
  return found;
}

/** Of the road's length, the share whose fuller direction is over capacity at the morning peak. */
function overShare(state: SimState, road: readonly { seg: number; length: number }[]): number {
  let total = 0;
  let over = 0;
  for (const { seg, length } of road) {
    total += length;
    if (trafficWorstLoad(state, seg, MORNING_PEAK) > 1) over += length;
  }
  return over / total;
}

/** The morning peak's cars on the road, both directions, averaged over its length. */
function carsAlong(state: SimState, road: readonly { seg: number; length: number }[]): number {
  let total = 0;
  let cars = 0;
  for (const { seg, length } of road) {
    total += length;
    cars += trafficRoadVolume(state, seg, MORNING_PEAK) * length;
  }
  return cars / total;
}

describe("traffic scenarios of the M5 exit test (#486)", () => {
  it("leaves almost no road over capacity at the morning peak in a town of density 1", () => {
    const state = commuteTown(1);
    morningLandings(state, SETTLE);
    const share = overCapacityShare(state, MORNING_PEAK);
    const avenue = straight(state, AVENUE_NORTH.x);
    expect(carsAlong(state, avenue), "the avenue carries the commutes").toBeGreaterThan(0);
    expect(share).toBeLessThanOrEqual(ALMOST_NONE);
  }, 300_000);

  describe("a density 3 district on one avenue", () => {
    let town: SimState;
    beforeAll(() => {
      town = commuteTown(3);
      morningLandings(town, SETTLE);
    }, 300_000);

    it("overloads the avenue at the morning peak", () => {
      const avenue = straight(town, AVENUE_NORTH.x);
      const share = overShare(town, avenue);
      expect(share).toBeGreaterThanOrEqual(OVERLOADED);
    });

    it("moves a visible share of the avenue's load onto a bypass beside it", () => {
      const state = cloneState(town);
      const avenue = straight(state, AVENUE_NORTH.x);
      const before = carsAlong(state, avenue);
      send(state, "BuildRoad", { from: BYPASS_NORTH, to: BYPASS_SOUTH, type: "avenue" });
      morningLandings(state, SETTLE);
      const bypass = straight(state, BYPASS_NORTH.x);
      const onAvenue = carsAlong(state, straight(state, AVENUE_NORTH.x));
      const onBypass = carsAlong(state, bypass);
      const share = onBypass / (onAvenue + onBypass);
      expect(onAvenue).toBeLessThan(before);
      expect(share).toBeGreaterThanOrEqual(VISIBLE);
    }, 300_000);
  });
});
