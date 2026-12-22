// M5.7-02: the traffic overlay colours each road by the average of its last
// few game days, and moves a road to another step only once its average is
// clearly past the edge. The average is the page's: each landing adds a day
// to the periods its job routed, a road a command touched starts again, and
// a new copy of the city starts everything again from what it holds.
import { describe, expect, it } from "vitest";
import { BACKWARD, FORWARD, ROAD_TYPES, TRAFFIC_FIGURES, createState, step, submit, trafficCapacity, trafficIndex, type SimState } from "@city-council/sim";
import { TRAFFIC_SCALE } from "../src/render/config";
import { trafficRgb } from "../src/render/traffic-colours";
import { TrafficAverage, stepWithMargin } from "../src/protocol/traffic-average";
import { segmentWays, trafficColours } from "../src/protocol/traffic-load";
import { wayLines } from "../src/ui/Traffic";

const MORNING = 0;
const MIDDAY = 1;
const NIGHT = 3;
const label = (i: number) => TRAFFIC_SCALE.steps[i]?.label;
const index = (name: string) => TRAFFIC_SCALE.steps.findIndex((s) => s.label === name);
const { days: DAYS, margin: MARGIN } = TRAFFIC_SCALE.average;

/** A city with an avenue and a street, and no traffic yet. */
function city(): { state: SimState; avenue: number; street: number } {
  const state = createState(2026);
  let seq = 0;
  for (const [type, z] of [
    ["avenue", 1200],
    ["street", 1440],
  ] as const) {
    expect(submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5400, z }, to: { x: 5700, z }, type } }).ok).toBe(true);
    step(state);
  }
  const live = [...Array(state.roads.segFlags.length).keys()].filter((s) => ((state.roads.segFlags[s] ?? 0) & 1) !== 0);
  const of = (id: string) => live.find((s) => ROAD_TYPES[state.roads.segType[s] ?? 0]?.id === id) ?? -1;
  return { state, avenue: of("avenue"), street: of("street") };
}

/**
 * A landing, as `applyAssignmentPart` leaves the city: a new traffic object
 * whose job started a game day after the last, routing `periods`, each
 * segment's volume in them `share` of its capacity that way, the other
 * periods as they were.
 */
function land(state: SimState, periods: readonly number[], shares: Record<number, readonly [number, number]>): void {
  const old = state.traffic;
  const segs = state.roads.segFlags.length;
  const volume = new Float64Array(segs * TRAFFIC_FIGURES);
  volume.set(old.volume.subarray(0, Math.min(old.volume.length, volume.length)));
  for (const [seg, [forward, backward]] of Object.entries(shares)) {
    for (const p of periods) {
      volume[trafficIndex(Number(seg), p, FORWARD)] = trafficCapacity(state.roads, Number(seg), p, FORWARD) * forward;
      volume[trafficIndex(Number(seg), p, BACKWARD)] = trafficCapacity(state.roads, Number(seg), p, BACKWARD) * backward;
    }
  }
  state.tick += 1000;
  const from = state.tick - 50;
  const periodFrom = old.periodFrom.slice();
  for (const p of periods) periodFrom[p] = from;
  state.traffic = { ...old, from, periodFrom, volume, freight: new Float64Array(segs * TRAFFIC_FIGURES), time: new Float64Array(segs * TRAFFIC_FIGURES), routed: new Float64Array(segs * TRAFFIC_FIGURES) };
}

/** The share of its capacity segment `seg` carries on average in `period` and `dir`. */
function share(average: TrafficAverage, state: SimState, seg: number, period: number, dir = FORWARD): number {
  return (average.volume(seg, period, dir) ?? NaN) / trafficCapacity(state.roads, seg, period, dir);
}

describe("the step a road is shown in, with a margin at each edge", () => {
  it("goes up to over capacity only once the average is clearly over, and stays there on the edge", () => {
    const heavy = index("heavy");
    const over = index("over capacity");
    // With nothing shown yet, the plain step.
    expect(label(stepWithMargin(1.01, -1, 0.05))).toBe("over capacity");
    expect(label(stepWithMargin(0.99, -1, 0.05))).toBe("heavy");
    // Heavy, and just over: still heavy. Clearly over: red.
    expect(stepWithMargin(1.01, heavy, 0.05)).toBe(heavy);
    expect(stepWithMargin(1.049, heavy, 0.05)).toBe(heavy);
    expect(stepWithMargin(1.051, heavy, 0.05)).toBe(over);
    // Red, and just under: still red. Clearly under: back to heavy.
    expect(stepWithMargin(0.99, over, 0.05)).toBe(over);
    expect(stepWithMargin(0.951, over, 0.05)).toBe(over);
    expect(stepWithMargin(0.949, over, 0.05)).toBe(heavy);
  });

  it("jumps more than one step when the average is clearly past them, and stops at the last edge it is clearly past", () => {
    const free = index("free");
    // From free to far over capacity in one go.
    expect(label(stepWithMargin(2, free, 0.05))).toBe("far over capacity");
    // From free to just past the far-over edge: over capacity, not far over.
    expect(label(stepWithMargin(1.52, free, 0.05))).toBe("over capacity");
    // From far over down to just under busy's start: heavy is clearly left, busy is not.
    expect(label(stepWithMargin(0.48, index("far over capacity"), 0.05))).toBe("busy");
    expect(label(stepWithMargin(0.1, index("far over capacity"), 0.05))).toBe("free");
  });
});

describe("the traffic overlay's average of the last few game days", () => {
  it("averages a road over the last five days a period was routed, and drops the oldest", () => {
    const { state, avenue } = city();
    const average = new TrafficAverage();
    expect(DAYS).toBe(5);
    // Nothing before any landing.
    expect(average.observe(state)).toBe(false);
    expect(average.volume(avenue, MORNING, FORWARD)).toBe(null);
    const shares = [0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 0.2];
    for (const [day, s] of shares.entries()) {
      land(state, [MORNING], { [avenue]: [s, s / 2] });
      expect(average.observe(state)).toBe(true);
      // Nothing new without a landing.
      expect(average.observe(state)).toBe(false);
      const kept = shares.slice(Math.max(0, day + 1 - DAYS), day + 1);
      expect(average.daysKept(avenue, MORNING)).toBe(kept.length);
      const mean = kept.reduce((a, b) => a + b, 0) / kept.length;
      expect(share(average, state, avenue, MORNING)).toBeCloseTo(mean, 5);
      expect(share(average, state, avenue, MORNING, BACKWARD)).toBeCloseTo(mean / 2, 5);
    }
  });

  it("adds nothing to a period not routed on a day", () => {
    const { state, avenue } = city();
    const average = new TrafficAverage();
    // Midday on even days, night on odd ones, the morning peak every day (#569).
    for (let day = 0; day < 6; day++) {
      land(state, day % 2 === 0 ? [MORNING, MIDDAY] : [MORNING, NIGHT], { [avenue]: day % 2 === 0 ? [0.3, 0.3] : [0.9, 0.9] });
      average.observe(state);
    }
    expect(average.daysKept(avenue, MORNING)).toBe(5);
    expect(average.daysKept(avenue, MIDDAY)).toBe(3);
    expect(average.daysKept(avenue, NIGHT)).toBe(3);
    // Midday only ever saw the quiet days, night only the busy ones: neither picked up the other's by being carried through.
    expect(share(average, state, avenue, MIDDAY)).toBeCloseTo(0.3, 5);
    expect(share(average, state, avenue, NIGHT)).toBeCloseTo(0.9, 5);
    expect(average.daysKept(avenue, 2)).toBe(0);
  });

  it("starts a road a command touched again, and leaves the others", () => {
    const { state, avenue, street } = city();
    const average = new TrafficAverage();
    for (let day = 0; day < 3; day++) {
      land(state, [MORNING], { [avenue]: [1.2, 0.1], [street]: [0.3, 0.3] });
      average.observe(state);
    }
    expect(average.daysKept(avenue, MORNING)).toBe(3);
    // A command touches the avenue: the sim stamps it with the tick.
    state.tick += 10;
    const stamp = new Float64Array(state.roads.segFlags.length);
    stamp.set(state.traffic.stamp);
    stamp[avenue] = state.tick;
    state.traffic = { ...state.traffic, stamp };
    // Until a job that started after the stamp lands, the avenue has no figures and is not coloured.
    expect(segmentWays(state, avenue, MORNING, average)[0]?.average).toBe(null);
    const texel = (c: Float32Array, seg: number) => Array.from(c.subarray(seg * 8, seg * 8 + 4));
    expect(texel(trafficColours(state, MORNING, undefined, average).colours, avenue)).toEqual([0, 0, 0, 0]);
    // The next landing gives it one day, its new road's own.
    land(state, [MORNING], { [avenue]: [0.2, 0.2], [street]: [0.3, 0.3] });
    average.observe(state);
    expect(average.daysKept(avenue, MORNING)).toBe(1);
    expect(share(average, state, avenue, MORNING)).toBeCloseTo(0.2, 5);
    expect(average.step(avenue, MORNING, FORWARD)?.label).toBe("free");
    expect(average.daysKept(street, MORNING)).toBe(4);
  });

  it("starts again from the figures a new copy of the city holds, one day for each period ever routed", () => {
    const { state, avenue } = city();
    const average = new TrafficAverage();
    for (let day = 0; day < 4; day++) {
      land(state, day % 2 === 0 ? [MORNING, MIDDAY] : [MORNING, NIGHT], { [avenue]: [0.6, 0.6] });
      average.observe(state);
    }
    expect(average.daysKept(avenue, MORNING)).toBe(4);
    // A reload: a snapshot is a new copy.
    const copy = structuredClone(state);
    expect(average.observe(copy)).toBe(true);
    expect(average.daysKept(avenue, MORNING)).toBe(1);
    expect(average.daysKept(avenue, MIDDAY)).toBe(1);
    expect(average.daysKept(avenue, NIGHT)).toBe(1);
    expect(average.daysKept(avenue, 2)).toBe(0);
    expect(share(average, copy, avenue, MORNING)).toBeCloseTo(0.6, 5);
  });

  it("on a new copy, leaves out a period last routed before the road was touched, which the city holds as empty", () => {
    const { state, avenue } = city();
    land(state, [MORNING, MIDDAY], { [avenue]: [0.6, 0.6] });
    // A command touches the avenue; the next job routes only the morning, and the landing empties its midday.
    state.tick += 10;
    const stamp = new Float64Array(state.roads.segFlags.length);
    stamp[avenue] = state.tick;
    state.traffic = { ...state.traffic, stamp };
    land(state, [MORNING, NIGHT], { [avenue]: [0.6, 0.6] });
    const average = new TrafficAverage();
    average.observe(state);
    expect(average.daysKept(avenue, MORNING)).toBe(1);
    expect(average.daysKept(avenue, NIGHT)).toBe(1);
    expect(average.daysKept(avenue, MIDDAY)).toBe(0);
  });

  it("gives a day to every period routed by two landings that came in one delta", () => {
    const { state, avenue } = city();
    const average = new TrafficAverage();
    land(state, [MORNING], { [avenue]: [0.5, 0.5] });
    average.observe(state);
    land(state, [MORNING, MIDDAY], { [avenue]: [0.5, 0.5] });
    land(state, [MORNING, NIGHT], { [avenue]: [0.5, 0.5] });
    average.observe(state);
    expect(average.daysKept(avenue, MORNING)).toBe(2);
    expect(average.daysKept(avenue, MIDDAY)).toBe(1);
    expect(average.daysKept(avenue, NIGHT)).toBe(1);
  });

  it("keeps one colour on a road whose load swings across a step from day to day", () => {
    const { state, avenue } = city();
    const average = new TrafficAverage();
    const steps: string[] = [];
    const texels: number[][] = [];
    // A road that swings from 0.9 to 1.1 of its capacity and back, its average near 1 throughout.
    for (let day = 0; day < 12; day++) {
      land(state, [MORNING], { [avenue]: day % 2 === 0 ? [1.1, 0.1] : [0.9, 0.1] });
      average.observe(state);
      const ways = segmentWays(state, avenue, MORNING, average);
      steps.push(ways[0]?.step?.label ?? "none");
      const c = trafficColours(state, MORNING, undefined, average).colours;
      texels.push(Array.from(c.subarray(avenue * 8, avenue * 8 + 4)));
      // Today's figure swings across the step all the same.
      expect(ways[0]?.volume).toBeCloseTo(trafficCapacity(state.roads, avenue, MORNING, FORWARD) * (day % 2 === 0 ? 1.1 : 0.9), 3);
    }
    // The first day sets it over capacity; the average never leaves by the margin.
    expect(new Set(steps)).toEqual(new Set(["over capacity"]));
    const want = trafficRgb(1.2);
    for (const t of texels) {
      for (let k = 0; k < 3; k++) expect(t[k]).toBeCloseTo(want[k] ?? 0, 6);
      expect(t[3]).toBe(1);
    }
  });

  it("turns a road red only once its average is clearly over, and back only once it is clearly under", () => {
    const { state, avenue } = city();
    const average = new TrafficAverage(DAYS, MARGIN);
    const stepNow = () => average.step(avenue, MORNING, FORWARD)?.label;
    // Five days at 0.98: heavy.
    for (let day = 0; day < 5; day++) {
      land(state, [MORNING], { [avenue]: [0.98, 0] });
      average.observe(state);
    }
    expect(stepNow()).toBe("heavy");
    // Days at 1.04: the average climbs past 1 but not past 1 + margin: still heavy.
    for (let day = 0; day < 5; day++) {
      land(state, [MORNING], { [avenue]: [1.04, 0] });
      average.observe(state);
      expect(stepNow()).toBe("heavy");
    }
    expect(share(average, state, avenue, MORNING)).toBeGreaterThan(1);
    // A day at 1.3 takes the average past 1.05: red.
    land(state, [MORNING], { [avenue]: [1.3, 0] });
    average.observe(state);
    expect(share(average, state, avenue, MORNING)).toBeGreaterThanOrEqual(1 + MARGIN);
    expect(stepNow()).toBe("over capacity");
    // Days at 0.97 bring the average under 1 but not under 1 - margin: still red.
    for (let day = 0; day < 5; day++) {
      land(state, [MORNING], { [avenue]: [0.97, 0] });
      average.observe(state);
      expect(stepNow()).toBe("over capacity");
    }
    expect(share(average, state, avenue, MORNING)).toBeLessThan(1);
    // A day at 0.7 takes it under 0.95: heavy again.
    land(state, [MORNING], { [avenue]: [0.7, 0] });
    average.observe(state);
    expect(share(average, state, avenue, MORNING)).toBeLessThan(1 - MARGIN);
    expect(stepNow()).toBe("heavy");
  });

  it("gives the readout today's figure and the average, each direction on its own line", () => {
    const { state, avenue } = city();
    const average = new TrafficAverage();
    for (const s of [1.0, 1.2, 1.4]) {
      land(state, [MORNING], { [avenue]: [s, 0.1] });
      average.observe(state);
    }
    const ways = segmentWays(state, avenue, MORNING, average);
    const cap = trafficCapacity(state.roads, avenue, MORNING, FORWARD);
    expect(ways[0]?.volume).toBeCloseTo(cap * 1.4, 3);
    expect(ways[0]?.average).toBeCloseTo(cap * 1.2, 3);
    expect(ways[0]?.days).toBe(3);
    const first = ways[0];
    if (!first) throw new Error("the avenue has no ways");
    const line = wayLines(first, true).join(" ");
    expect(line).toContain(`${Math.round(cap * 1.4).toLocaleString("en-US")} cars today`);
    expect(line).toContain(`${Math.round(cap * 1.2).toLocaleString("en-US")} on average over the last 3 days`);
    expect(line).toContain("120%: over capacity");
    // Without the average, the readouts give today's figure as before.
    expect(segmentWays(state, avenue, MORNING)[0]?.average).toBeCloseTo(cap * 1.4, 3);
  });
});
