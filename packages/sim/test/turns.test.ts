// Delay by turn (M5.7-13, #955): the kind of turn at a node, and the search
// pricing a node's ways out by the way it was reached over.

import { describe, expect, it } from "vitest";
import { createBareState, step, type Command, type DroppedCommand, type SimState } from "../src/index";
import { NONE, isSegment, segmentIdLimit } from "../src/roads/network";
import { copyRoadTypeRows } from "../src/roads/types";
import { junctionDelays, routeRowsOf, routerOf, type RouteGraph, type RouteRows } from "../src/traffic/assign";
import { buildTrafficZones } from "../src/traffic/zones";
import { TURN_BACK, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, turnAt, turnKind, type TurnRoads } from "../src/traffic/turns";
import { funded } from "./funds";
import { submit } from "./seen-ends";

// Directions with north toward -z: east is +x, south +z.
const EAST: [number, number] = [1, 0];
const WEST: [number, number] = [-1, 0];
const NORTH: [number, number] = [0, -1];
const SOUTH: [number, number] = [0, 1];
const kind = (into: readonly [number, number], out: readonly [number, number]): number => turnKind(into[0], into[1], out[0], out[1]);

describe("the kind of turn", () => {
  it("at a right-angle junction: straight on, right, left, and back", () => {
    // Driving north: east is a right, west a left (traffic keeps right, so a left crosses the oncoming side).
    expect(kind(NORTH, NORTH)).toBe(TURN_STRAIGHT);
    expect(kind(NORTH, EAST)).toBe(TURN_RIGHT);
    expect(kind(NORTH, WEST)).toBe(TURN_LEFT);
    // Every heading round the compass, the same way.
    for (const [into, right, left] of [
      [EAST, SOUTH, NORTH],
      [SOUTH, WEST, EAST],
      [WEST, NORTH, SOUTH],
    ] as const) {
      expect(kind(into, into)).toBe(TURN_STRAIGHT);
      expect(kind(into, right)).toBe(TURN_RIGHT);
      expect(kind(into, left)).toBe(TURN_LEFT);
    }
    // Back is the same segment: the node's geometry is not read.
    const roads: TurnRoads = {
      nodeX: Float64Array.of(0, 100, 0),
      nodeZ: Float64Array.of(0, 0, -100),
      segA: Int32Array.of(1, 0),
      segB: Int32Array.of(0, 2),
      segCX: Float64Array.of(50, 0),
      segCZ: Float64Array.of(0, -50),
    };
    // Segment 0 arrives at node 0 driving west; segment 1 leaves it north, a right.
    expect(turnAt(roads, 0, 0, 1)).toBe(TURN_RIGHT);
    expect(turnAt(roads, 0, 1, 0)).toBe(TURN_LEFT);
    expect(turnAt(roads, 0, 0, 0)).toBe(TURN_BACK);
    expect(turnAt(roads, 0, 1, 1)).toBe(TURN_BACK);
  });

  it("at a skewed junction, by whether the way out leans forward more than to a side", () => {
    // 40 degrees off the way in is straight on, 50 degrees is a turn.
    expect(kind(EAST, [1, -0.8])).toBe(TURN_STRAIGHT);
    expect(kind(EAST, [1, 0.8])).toBe(TURN_STRAIGHT);
    expect(kind(EAST, [1, -1.2])).toBe(TURN_LEFT);
    expect(kind(EAST, [1, 1.2])).toBe(TURN_RIGHT);
    // A sharp turn back onto another road is a left or a right by its side, and dead back across the oncoming side a left.
    expect(kind(EAST, [-1, 0.3])).toBe(TURN_RIGHT);
    expect(kind(EAST, [-1, -0.3])).toBe(TURN_LEFT);
    expect(kind(EAST, WEST)).toBe(TURN_LEFT);
    // The lengths do not matter.
    expect(kind([30, 0], [5, -6])).toBe(TURN_LEFT);
    expect(kind([0.25, 0], [500, -400])).toBe(TURN_STRAIGHT);
  });

  it("at a T, from the stem and along the bar", () => {
    // A road running east and west, a stem leaving it south. From the stem, driving north: east is a right, west a left.
    expect(kind(NORTH, EAST)).toBe(TURN_RIGHT);
    expect(kind(NORTH, WEST)).toBe(TURN_LEFT);
    // Along the bar driving east, the stem is a right; driving west, a left.
    expect(kind(EAST, SOUTH)).toBe(TURN_RIGHT);
    expect(kind(WEST, SOUTH)).toBe(TURN_LEFT);
    expect(kind(EAST, EAST)).toBe(TURN_STRAIGHT);
  });

  it("on a one-way pair, by the way the one-ways run", () => {
    // Northbound and southbound one-ways crossed by an eastbound one-way: from the northbound a right onto it,
    // from the southbound a left, which crosses no oncoming traffic since nothing comes the other way.
    expect(kind(NORTH, EAST)).toBe(TURN_RIGHT);
    expect(kind(SOUTH, EAST)).toBe(TURN_LEFT);
    // A westbound one-way the other way round.
    expect(kind(NORTH, WEST)).toBe(TURN_LEFT);
    expect(kind(SOUTH, WEST)).toBe(TURN_RIGHT);
  });
});

/** Seed 2026's ground is gentle here, as carriageways.test.ts has it. */
const SEED = 2026;
const OFFSET = 1700;
let seq = 0;
function build(state: SimState, from: [number, number], to: [number, number], type = "street"): void {
  const c: Command = { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: from[0], z: from[1] - OFFSET }, to: { x: to[0], z: to[1] - OFFSET }, type } };
  expect(submit(state, c)).toEqual({ ok: true });
  const dropped: DroppedCommand[] = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
}
function nodeAt(state: SimState, p: [number, number]): number {
  const net = state.roads;
  for (let n = 0; n < net.nodeX.length; n++) if (net.nodeX[n] === p[0] && net.nodeZ[n] === p[1] - OFFSET && (net.nodeFirstSeg[n] ?? NONE) >= 0) return n;
  throw new Error(`no node at ${p}`);
}
const routeGraph = (state: SimState): RouteGraph => ({ ...state.roads, ...copyRoadTypeRows(state.roads), connections: state.connections });

// A crossroads at C with a road on to E and N, and both on to T: from the south, T is a right then a left via E, or straight on then a right via N.
const S: [number, number] = [4000, 4600];
const C: [number, number] = [4000, 4500];
const E: [number, number] = [4100, 4500];
const N: [number, number] = [4000, 4400];
const T: [number, number] = [4100, 4400];
const W: [number, number] = [3900, 4500];

function town(): SimState {
  const state = funded(createBareState(SEED));
  // The way through E first, so it has the lower segment ids and wins a tie.
  build(state, C, E);
  build(state, E, T);
  build(state, S, C);
  build(state, C, N);
  build(state, N, T);
  build(state, W, C);
  return state;
}

/** Every turn's cost: `left` route steps for a left, nothing for any other. */
function leftsCost(rows: RouteRows, left: number): Float64Array {
  return Float64Array.from(rows.turnKind, (k) => (k === TURN_LEFT ? left : 0));
}

describe("the search's turns", () => {
  it("has a turn from each way onto every way out of the node it arrives at, of the kind its geometry gives", () => {
    const state = town();
    const rows = routeRowsOf(routeGraph(state));
    const c = nodeAt(state, C);
    const counts = [0, 0, 0, 0];
    for (let w = 0; w < rows.to.length; w++) {
      const n = rows.to[w] ?? 0;
      expect((rows.turnFirst[w + 1] ?? 0) - (rows.turnFirst[w] ?? 0)).toBe((rows.first[n + 1] ?? 0) - (rows.first[n] ?? 0));
      if (n !== c) continue;
      for (let t = rows.turnFirst[w] ?? 0; t < (rows.turnFirst[w + 1] ?? 0); t++) counts[rows.turnKind[t] ?? 0] = (counts[rows.turnKind[t] ?? 0] ?? 0) + 1;
    }
    // Four ways into the crossroads, each with a straight on, a right, a left and the way back.
    expect(counts).toEqual([4, 4, 4, 4]);
    let segs = 0;
    for (let seg = 0; seg < segmentIdLimit(state.roads); seg++) if (isSegment(state.roads, seg)) segs++;
    expect(rows.to.length).toBe(2 * segs);
  });

  it("gives the same times and routes with every turn free as with no turns", () => {
    const state = town();
    const router = routerOf(routeGraph(state), buildTrafficZones(state), junctionDelays(state.roads));
    const { local, rows } = router;
    const cost = new Float64Array(rows.to.length).fill(8);
    const run = (turn?: Float64Array) => {
      local.begin();
      local.start(nodeAt(state, S), 0);
      local.aim(nodeAt(state, T));
      local.go(rows, cost, turn);
      return { route: local.routeTo(nodeAt(state, T)), steps: local.stepsTo(nodeAt(state, T)) };
    };
    expect(run(new Float64Array(rows.turnKind.length))).toEqual(run());
  });

  it("prices a node's ways out by the way it was reached over, so a left costs its route", () => {
    const state = town();
    const router = routerOf(routeGraph(state), buildTrafficZones(state), junctionDelays(state.roads));
    const { local, rows } = router;
    const cost = new Float64Array(rows.to.length).fill(8);
    const route = (left: number) => {
      local.begin();
      local.start(nodeAt(state, S), 0);
      local.aim(nodeAt(state, T));
      local.go(rows, cost, leftsCost(rows, left));
      return { nodes: local.routeTo(nodeAt(state, T)).nodes, steps: local.stepsTo(nodeAt(state, T)) };
    };
    // Free turns: two equal routes, and the one over the lower segments, through E with its left, wins.
    expect(route(0)).toEqual({ nodes: [S, C, E, T].map((p) => nodeAt(state, p)), steps: 24 });
    // A left that costs: straight on and a right, through N.
    expect(route(4)).toEqual({ nodes: [S, C, N, T].map((p) => nodeAt(state, p)), steps: 24 });
    // From W, east: both ways to T have a left, at C or at E, and each pays one.
    local.begin();
    local.start(nodeAt(state, W), 0);
    local.aim(nodeAt(state, T));
    local.go(rows, cost, leftsCost(rows, 4));
    expect(local.stepsTo(nodeAt(state, T))).toBe(28);
  });

  it("charges no turn from a start", () => {
    const state = town();
    const router = routerOf(routeGraph(state), buildTrafficZones(state), junctionDelays(state.roads));
    const { local, rows } = router;
    const cost = new Float64Array(rows.to.length).fill(8);
    local.begin();
    local.start(nodeAt(state, C), 0);
    local.aim(nodeAt(state, W));
    local.go(rows, cost, leftsCost(rows, 4));
    expect(local.stepsTo(nodeAt(state, W))).toBe(8);
  });
});
