import { describe, expect, it } from "vitest";
import { MORNING_PEAK, TRAFFIC_BALANCE, TRAFFIC_PERIODS, createState, step, submit, type SimState } from "@city-council/sim";
import { junctionUnder } from "../src/protocol/junction-hover";
import { junctionLines } from "../src/ui/Traffic";
import { TRAFFIC_SCALE } from "../src/render/config";

const SIGNALS = TRAFFIC_BALANCE.junctions.delaySeconds.signals.value;

/** The live node at (x, z) and the live road segment from it toward (tx, tz). */
function nodeAt(state: SimState, x: number, z: number): number {
  const r = state.roads;
  for (let n = 0; n < r.nodeFlags.length; n++) if (((r.nodeFlags[n] ?? 0) & 1) !== 0 && Math.abs((r.nodeX[n] ?? 0) - x) < 0.01 && Math.abs((r.nodeZ[n] ?? 0) - z) < 0.01) return n;
  throw new Error(`no node at ${x}, ${z}`);
}

function segBetween(state: SimState, a: number, b: number): number {
  const r = state.roads;
  for (let s = 0; s < r.segFlags.length; s++) {
    if (((r.segFlags[s] ?? 0) & 1) === 0) continue;
    if ((r.segA[s] === a && r.segB[s] === b) || (r.segA[s] === b && r.segB[s] === a)) return s;
  }
  throw new Error("no segment");
}

/** An avenue crossing a street at (5600, 1200), and a bend of two streets at (5600, 1500), which is no junction. */
function crossing(eastEnd = 5800) {
  const state = createState(2026);
  let seq = 0;
  const build = (from: [number, number], to: [number, number], type: string) => {
    const result = submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type } });
    expect(result.ok, result.ok ? "" : result.reason).toBe(true);
    step(state);
  };
  build([5400, 1200], [5600, 1200], "avenue");
  build([5600, 1200], [eastEnd, 1200], "avenue");
  build([5600, 1000], [5600, 1200], "street");
  build([5600, 1200], [5600, 1500], "street");
  build([5600, 1500], [5800, 1500], "street");
  const centre = nodeAt(state, 5600, 1200);
  const bend = nodeAt(state, 5600, 1500);
  return { state, centre, east: segBetween(state, centre, nodeAt(state, eastEnd, 1200)), south: segBetween(state, centre, bend) };
}

describe("the junction under the pointer with the traffic overlay on (M5.7-11)", () => {
  it("is the junction at the road's nearer end within reach, with its delay in the period", () => {
    const { state, centre, east, south } = crossing();
    // No landing yet: the flat delay.
    expect(junctionUnder(state, east, 5610, 1200, MORNING_PEAK)).toEqual({ node: centre, delay: { type: "signals", flat: SIGNALS, factor: 1, seconds: SIGNALS } });
    // Out of reach, the road's.
    expect(junctionUnder(state, east, 5600 + TRAFFIC_SCALE.junctionReach + 1, 1200, MORNING_PEAK)).toBeNull();
    // On a short road, within a quarter of its length only, so its middle gives the road.
    const short = crossing(5640);
    expect(junctionUnder(short.state, short.east, 5609, 1200, MORNING_PEAK)?.node).toBe(short.centre);
    expect(junctionUnder(short.state, short.east, 5620, 1200, MORNING_PEAK)).toBeNull();
    // A bend of two roads is no junction.
    expect(junctionUnder(state, south, 5600, 1495, MORNING_PEAK)).toBeNull();
    // A landed factor of 2.5 in the morning, read in the morning only.
    const factors = new Uint16Array((centre + 1) * TRAFFIC_PERIODS);
    factors[centre * TRAFFIC_PERIODS + MORNING_PEAK] = 1.5 * 4096;
    state.traffic = { ...state.traffic, junctionFactor: factors };
    expect(junctionUnder(state, east, 5605, 1200, MORNING_PEAK)?.delay).toEqual({ type: "signals", flat: SIGNALS, factor: 2.5, seconds: SIGNALS * 2.5 });
    expect(junctionUnder(state, east, 5605, 1200, 2)?.delay.factor).toBe(1);
  });

  it("gives the delay in whole seconds a car, against the flat delay", () => {
    expect(junctionLines({ type: "signals", flat: 15, factor: 3.94, seconds: 59.1 })).toEqual(["59 s a car", "3.9 times the 15 s when quiet"]);
    expect(junctionLines({ type: "priority", flat: 6, factor: 1.01, seconds: 6.06 })).toEqual(["6 s a car", "The same as when quiet"]);
    // Not "the same" under a number of seconds that is not.
    expect(junctionLines({ type: "signals", flat: 15, factor: 1.04, seconds: 15.6 })).toEqual(["16 s a car", "1.0 times the 15 s when quiet"]);
  });
});
