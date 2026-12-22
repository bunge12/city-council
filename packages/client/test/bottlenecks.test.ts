// M5.7-03: the bottleneck list. Neighbouring segments over capacity in the
// same direction are one stretch: through a node that joins only those two,
// or straight on through a junction along the same road. A junction where
// the road turns, or meets another type, ends a stretch. The two directions
// of one road are two entries. The list is worst first by how far over
// capacity a stretch is, times its length.
import { describe, expect, it } from "vitest";
import { BACKWARD, FORWARD, ROAD_TYPES, createState, step, submit, trafficCapacity, type SimState } from "@city-council/sim";
import { BOTTLENECKS, bottlenecks, type AverageVolumes } from "../src/protocol/bottlenecks";

const MORNING = 0;

/** A city with `roads` built in order, each from one point to another as a road of its type. */
function city(roads: readonly { from: [number, number]; to: [number, number]; type: string }[]): SimState {
  const state = createState(2026);
  // The outside connections' roads are there from the start; the tests read only the roads they build.
  before.set(state, new Set(allLive(state)));
  let seq = 0;
  for (const r of roads) {
    const result = submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: r.from[0], z: r.from[1] }, to: { x: r.to[0], z: r.to[1] }, type: r.type } });
    expect(result.ok, result.ok ? "" : result.reason).toBe(true);
    step(state);
  }
  return state;
}

const before = new WeakMap<SimState, Set<number>>();

function allLive(state: SimState): number[] {
  return [...Array(state.roads.segFlags.length).keys()].filter((s) => ((state.roads.segFlags[s] ?? 0) & 1) !== 0);
}

/** Live road segments the test built, lowest id first. */
function live(state: SimState): number[] {
  const old = before.get(state);
  return allLive(state).filter((s) => !old?.has(s));
}

/** The live segment whose middle is nearest (x, z). */
function near(state: SimState, x: number, z: number): number {
  const r = state.roads;
  let best = -1;
  let bestD = Infinity;
  for (const s of live(state)) {
    const a = r.segA[s] ?? 0;
    const b = r.segB[s] ?? 0;
    const d = Math.hypot(((r.nodeX[a] ?? 0) + (r.nodeX[b] ?? 0)) / 2 - x, ((r.nodeZ[a] ?? 0) + (r.nodeZ[b] ?? 0)) / 2 - z);
    if (d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best;
}

/** The direction segment `seg` is driven in heading east (larger x), or south for a road running north and south. */
function eastward(state: SimState, seg: number): number {
  const r = state.roads;
  const dx = (r.nodeX[r.segB[seg] ?? 0] ?? 0) - (r.nodeX[r.segA[seg] ?? 0] ?? 0);
  const dz = (r.nodeZ[r.segB[seg] ?? 0] ?? 0) - (r.nodeZ[r.segA[seg] ?? 0] ?? 0);
  return Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? FORWARD : BACKWARD) : dz > 0 ? FORWARD : BACKWARD;
}

/** An average where each listed way carries `share` of its capacity, and every other way half of it. */
function averages(state: SimState, shares: readonly [seg: number, dir: number, share: number][]): AverageVolumes {
  const by = new Map(shares.map(([s, d, k]) => [`${s}:${d}`, k]));
  return { volume: (seg, period, dir) => (by.get(`${seg}:${dir}`) ?? 0.5) * trafficCapacity(state.roads, seg, period, dir) };
}

describe("the stretches of the bottleneck list", () => {
  it("merges a run of segments joined end to end into one entry, its length and its ratio by length", () => {
    const state = city([
      { from: [5400, 1200], to: [5700, 1200], type: "avenue" },
      { from: [5700, 1200], to: [6100, 1200], type: "avenue" },
    ]);
    const west = near(state, 5550, 1200);
    const east = near(state, 5900, 1200);
    expect(live(state)).toHaveLength(2);
    const list = bottlenecks(state, MORNING, averages(state, [
      [west, eastward(state, west), 1.5],
      [east, eastward(state, east), 1.25],
    ]));
    expect(list).toHaveLength(1);
    const [entry] = list;
    expect(entry?.segments).toEqual([west, east]);
    expect(entry?.bound).toBe("eastbound");
    expect(entry?.length).toBeCloseTo(700, 0);
    // By length: 300 m at 150% and 400 m at 125%.
    expect(entry?.ratio).toBeCloseTo((300 * 1.5 + 400 * 1.25) / 700, 3);
    expect(entry?.score).toBeCloseTo(300 * 0.5 + 400 * 0.25, 1);
    expect(ROAD_TYPES[entry?.roadType ?? 0]?.id).toBe("avenue");
    // Its nodes in the order driven, west to east, and its middle halfway along.
    expect(entry?.nodes).toHaveLength(3);
    expect(state.roads.nodeX[entry?.nodes[0] ?? 0]).toBe(5400);
    expect(state.roads.nodeX[entry?.nodes[2] ?? 0]).toBe(6100);
    expect(entry?.centre.x).toBeCloseTo(5750, 0);
  });

  it("carries a stretch straight on through a junction along the same road, but not round a corner or onto another type", () => {
    // An avenue west to east, a street crossing it at x 5700, and an avenue turning north at its east end.
    const state = city([
      { from: [5400, 1200], to: [6000, 1200], type: "avenue" },
      { from: [5700, 1000], to: [5700, 1400], type: "street" },
      { from: [6000, 1200], to: [6000, 900], type: "avenue" },
      { from: [6000, 1200], to: [6000, 1500], type: "street" },
    ]);
    const west = near(state, 5550, 1200);
    const east = near(state, 5850, 1200);
    const north = near(state, 6000, 1050);
    const cross = near(state, 5700, 1100);
    expect(new Set([west, east, north, cross]).size).toBe(4);
    const list = bottlenecks(state, MORNING, averages(state, [
      [west, eastward(state, west), 1.4],
      [east, eastward(state, east), 1.4],
      // Northbound up the avenue past the corner.
      [north, 1 - eastward(state, north), 1.4],
      // The street crossing, southbound into the junction and on.
      [cross, eastward(state, cross), 1.4],
    ]));
    const avenue = list.find((e) => e.segments.includes(west));
    expect(avenue?.segments).toEqual([west, east]);
    // The corner ends it: the avenue north is an entry of its own, and so is the street.
    expect(list.find((e) => e.segments.includes(north))?.segments).toEqual([north]);
    expect(list.find((e) => e.segments.includes(cross))?.segments).toEqual([cross]);
    expect(list).toHaveLength(3);
  });

  it("lists the two directions of one road as two entries", () => {
    const state = city([{ from: [5400, 1200], to: [5800, 1200], type: "avenue" }]);
    const [seg] = live(state);
    const list = bottlenecks(state, MORNING, averages(state, [
      [seg ?? 0, FORWARD, 1.3],
      [seg ?? 0, BACKWARD, 1.2],
    ]));
    expect(list).toHaveLength(2);
    expect(list.map((e) => e.dirs[0])).toEqual([FORWARD, BACKWARD]);
    expect(new Set(list.map((e) => e.bound))).toEqual(new Set(["eastbound", "westbound"]));
  });

  it("orders the entries by how far over capacity they are times their length, worst first, and keeps the worst 20", () => {
    // A long road a little over, a short one far over, and one under capacity.
    const state = city([
      { from: [5000, 1000], to: [6000, 1000], type: "street" },
      { from: [5000, 1400], to: [5100, 1400], type: "street" },
      { from: [5000, 1800], to: [5500, 1800], type: "street" },
    ]);
    const long = near(state, 5500, 1000);
    const short = near(state, 5050, 1400);
    const under = near(state, 5250, 1800);
    const list = bottlenecks(state, MORNING, averages(state, [
      // 1000 m at 120%: 200. 100 m at 250%: 150.
      [long, FORWARD, 1.2],
      [short, FORWARD, 2.5],
      [under, FORWARD, 0.99],
    ]));
    expect(list.map((e) => e.segments[0])).toEqual([long, short]);
    expect(list[0]?.score).toBeCloseTo(200, 0);
    expect(list[1]?.score).toBeCloseTo(150, 0);
    expect(bottlenecks(state, MORNING, averages(state, [[long, FORWARD, 1.2], [short, FORWARD, 2.5]]), 1).map((e) => e.segments[0])).toEqual([long]);
    expect(BOTTLENECKS.most).toBe(20);
  });

  it("is empty with no road over capacity, or no average yet", () => {
    const state = city([{ from: [5400, 1200], to: [5800, 1200], type: "avenue" }]);
    expect(bottlenecks(state, MORNING, averages(state, []))).toEqual([]);
    expect(bottlenecks(state, MORNING, { volume: () => null })).toEqual([]);
  });

  it("drives a one-way only forward", () => {
    const state = city([{ from: [5400, 1200], to: [5800, 1200], type: "oneWay" }]);
    const [seg] = live(state);
    // Twice its capacity asked either way: only the way it is driven counts.
    const list = bottlenecks(state, MORNING, { volume: (s, p) => (s === seg ? 2 * trafficCapacity(state.roads, s, p, FORWARD) : 0) });
    expect(list).toHaveLength(1);
    expect(list[0]?.segments).toEqual([seg]);
    expect(list[0]?.dirs).toEqual([FORWARD]);
  });
});
