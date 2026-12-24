// M5.7-12 (#954): a road the jams ahead slow, as the client shows it. The
// overlay keeps its colour by volume over capacity and draws it striped;
// the readout says how much the jam ahead adds; a queue spreads onto it.

import { describe, expect, it } from "vitest";
import { BACKWARD, FORWARD, ROAD_TYPES, SPILL_STEPS, TRAFFIC_BALANCE, TRAFFIC_FIGURES, createState, step, submit, trafficCapacity, trafficIndex, type SimState } from "@city-council/sim";
import { CARS, TRAFFIC_SCALE } from "../src/render/config";
import { segmentWays, trafficColours } from "../src/protocol/traffic-load";
import { drawnOnWay, queueShare } from "../src/cars/traffic-cars";
import { jamAhead, wayLines } from "../src/ui/Traffic";

/** A street a quarter full east in the morning, the jams ahead adding `spill` seconds to it that way. */
function slowedStreet(spill: number): { state: SimState; street: number } {
  const state = createState(2026);
  expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5400, z: 960 }, to: { x: 5700, z: 960 }, type: "street" } }).ok).toBe(true);
  step(state);
  const segs = state.roads.segFlags.length;
  const street = [...Array(segs).keys()].find((s) => ((state.roads.segFlags[s] ?? 0) & 1) !== 0 && ROAD_TYPES[state.roads.segType[s] ?? 0]?.id === "street") ?? -1;
  const size = segs * TRAFFIC_FIGURES;
  const volume = new Float64Array(size);
  volume[trafficIndex(street, 0, FORWARD)] = trafficCapacity(state.roads, street, 0, FORWARD) * 0.25;
  volume[trafficIndex(street, 0, BACKWARD)] = trafficCapacity(state.roads, street, 0, BACKWARD) * 0.25;
  const spilled = new Float64Array(size);
  spilled[trafficIndex(street, 0, FORWARD)] = spill * SPILL_STEPS;
  state.traffic = { ...state.traffic, from: state.tick + 1, volume, freight: new Float64Array(size), time: new Float64Array(size), routed: new Float64Array(size), spill: spilled };
  return { state, street };
}

const texel = (c: Float32Array, seg: number, dir: number) => Array.from(c.subarray((seg * 2 + dir) * 4, (seg * 2 + dir) * 4 + 4));

describe("a road the jams ahead slow on the traffic overlay (#954)", () => {
  it("keeps its step's colour and is marked for stripes from the least delay up, by direction", () => {
    const least = TRAFFIC_SCALE.spill.least;
    const { state, street } = slowedStreet(least);
    const c = trafficColours(state, 0).colours;
    const quiet = trafficColours(slowedStreet(0).state, 0).colours;
    // The colour is still the street's step by volume over capacity; only the stripes' mark is new.
    expect(texel(c, street, FORWARD).slice(0, 3)).toEqual(texel(quiet, street, FORWARD).slice(0, 3));
    expect(texel(c, street, FORWARD)[3]).toBe(2);
    expect(texel(quiet, street, FORWARD)[3]).toBe(1);
    // The other way has no delay handed back.
    expect(texel(c, street, BACKWARD)[3]).toBe(1);
    // Under the least delay, no stripes.
    expect(texel(trafficColours(slowedStreet(least - 0.001).state, 0).colours, street, FORWARD)[3]).toBe(1);
  });

  it("says in the readout how much the jam ahead adds, from the least delay up", () => {
    const { state, street } = slowedStreet(25);
    const ways = segmentWays(state, street, 0);
    expect(ways[0]?.spill).toBe(25);
    expect(ways[1]?.spill).toBe(0);
    expect(wayLines(ways[0] as NonNullable<(typeof ways)[0]>, true)[1]).toMatch(/: free, and the jam ahead adds 25 s$/);
    expect(wayLines(ways[1] as NonNullable<(typeof ways)[1]>, true)[1]).toMatch(/: free$/);
    expect(jamAhead(TRAFFIC_SCALE.spill.least - 1)).toBe("");
    expect(jamAhead(null)).toBe("");
    expect(jamAhead(90)).toBe(", and the jam ahead adds 1 min 30 s");
  });
});

describe("a queue that spreads onto a road the jams ahead slow (#954)", () => {
  const street = ROAD_TYPES.find((t) => t.id === "street") as (typeof ROAD_TYPES)[number];
  const capacity = street.capacityPerLane * TRAFFIC_BALANCE.periods.hours.morningPeak;
  const way = { volume: 0.5 * capacity, seconds: 10, capacity, metres: 100, lanes: 1, periodSeconds: 3 * 3600, share: 1 };

  it("draws a road under capacity as a queue once the jam ahead adds the least delay, more for more delay", () => {
    const plain = drawnOnWay(way);
    expect(plain.load).toBe(0.5);
    expect(plain.drawn).toBe(plain.spread);
    // Under the least: no queue.
    expect(drawnOnWay({ ...way, spill: TRAFFIC_SCALE.spill.least - 1 }).drawn).toBe(plain.spread);
    // 30 s of delay reads as a queue at 1.5 of capacity.
    const slowed = drawnOnWay({ ...way, spill: 30 });
    expect(slowed.load).toBe(1 + 30 / CARS.queue.spillSeconds);
    expect(slowed.drawn).toBeCloseTo(plain.spread + (plain.full - plain.spread) * queueShare(1.5), 9);
    expect(drawnOnWay({ ...way, spill: 90 }).drawn).toBeGreaterThan(slowed.drawn);
    // A road already further over capacity than its delay reads keeps its own load.
    expect(drawnOnWay({ ...way, volume: 2 * capacity, spill: 30 }).load).toBe(2);
  });
});
