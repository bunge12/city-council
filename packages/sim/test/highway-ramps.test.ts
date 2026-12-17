// The highway ramp road type (M5-26, issue #527): one lane, one way, priced
// by the lane, and the only road besides a highway that may join one along
// its length. The diamond interchange built from it is in ramps.test.ts.

import { describe, expect, it } from "vitest";
import {
  HIGHWAY_SIDE,
  SAME_LEVEL_HIGHWAYS,
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  MILESTONES,
  RAMP_ACROSS,
  ROAD_LEVEL_COSTS,
  ROAD_TYPES,
  createBareState,
  junctionTypeOf,
  planRoad,
  rampLength,
  roadTypeIndex,
  roadTypeLock,
  step,
  terrainOf,
  unlockMilestone,
  type Command,
  type DroppedCommand,
  type RoadType,
  type SimState,
} from "../src/index";
import { ROAD_BALANCE } from "../src/roads/balance";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";

const SEED = 2026;
const HIGHWAY = roadTypeIndex("highway");
const RAMP = roadTypeIndex("highwayRamp");
const RAMP_TYPE = ROAD_TYPES[RAMP] as RoadType;
const HIGHWAY_TYPE = ROAD_TYPES[HIGHWAY] as RoadType;
/** Milestones up to and including the one that opens the highway. */
const HIGHWAYS_OPEN = unlockMilestone("highways") + 1;

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

/** Submits a command, which must be accepted, and steps until it has applied. */
function ok(state: SimState, type: string, payload: unknown, playerId = "p1"): void {
  const c = command(type, payload, playerId);
  expect(submit(state, c), type).toEqual({ ok: true });
  const dropped: DroppedCommand[] = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

/** Why the sim refuses a command. */
function refused(state: SimState, type: string, payload: unknown): string {
  const result = submit(state, command(type, payload));
  if (result.ok) throw new Error(`${type} was accepted`);
  return result.reason;
}

type P = [number, number];
/** Seed 2026's ground is gentle enough for a highway south of z 3200, so these draw 1,700 m north of where they read, as highways.test.ts does. */
const NORTH = 1700;
const road = (from: P, to: P, type = "street", level?: string, toLevel?: string) => ({
  from: { x: from[0], z: from[1] - NORTH },
  to: { x: to[0], z: to[1] - NORTH },
  type,
  ...(level ? { level } : {}),
  ...(toLevel ? { toLevel } : {}),
});

/** Live road segments of type `type`. */
function segmentsOfType(state: SimState, type: number): number[] {
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(state.roads); seg++) if (isSegment(state.roads, seg) && state.roads.segType[seg] === type) out.push(seg);
  return out;
}

/** The node at (x, z), as the tests write z, or -1. */
function nodeAt(state: SimState, x: number, z: number): number {
  const net = state.roads;
  for (let n = 0; n < net.nodeX.length; n++) if (net.nodeX[n] === x && net.nodeZ[n] === z - NORTH && (net.nodeFirstSeg[n] ?? -1) >= 0) return n;
  return -1;
}

/** A funded bare city with the highway open: a highway along z 4500 from x 4000 to 4600. */
function withHighway(level?: string): SimState {
  const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
  ok(state, "BuildRoad", road([4000, 4500], [4600, 4500], "highway", level));
  return state;
}

describe("the highway ramp type", () => {
  it("is one lane, one way and 12 m wide, priced per lane as the highway is, with the street's grade", () => {
    expect(RAMP_TYPE).toMatchObject({ id: "highwayRamp", name: "Highway ramp", lanes: 1, oneWay: true, width: 12, zonable: false, speedKmh: 60, maxSlope: 0.16 });
    // Its one lane is priced as a highway lane, and its verges and shoulders
    // add a little (M5.6-02), so it stays within a tenth of a highway lane-metre.
    expect(ROAD_BALANCE.slotPrices.rampLane.whole.amount).toBe(ROAD_BALANCE.slotPrices.highwayLane.whole.amount);
    expect(RAMP_TYPE.buildCostPerMetre / 3000).toBeGreaterThanOrEqual(1);
    expect(RAMP_TYPE.buildCostPerMetre / 3000).toBeLessThan(1.1);
    // A ramp to elevated level 1 is 47 m, against the highway's 58.
    expect(Math.round(rampLength(LEVEL_GROUND, LEVEL_ELEVATED_1, RAMP_TYPE))).toBe(47);
    expect(Math.round(rampLength(LEVEL_GROUND, LEVEL_ELEVATED_1, HIGHWAY_TYPE))).toBe(58);
  });

  it("is refused before the highway's milestone, with the highway's lock, and builds once it is reached", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN - 1);
    const lock = `The highway is locked until the ${MILESTONES[HIGHWAYS_OPEN - 1]?.name} milestone, at 10,000 residents`;
    expect(roadTypeLock(state, "highwayRamp")).toBe(lock);
    expect(refused(state, "BuildRoad", road([4000, 4500], [4300, 4500], "highwayRamp"))).toBe(lock);
    credited(state, HIGHWAYS_OPEN);
    ok(state, "BuildRoad", road([4000, 4500], [4300, 4500], "highwayRamp"));
    expect(segmentsOfType(state, RAMP)).toHaveLength(1);
  });

  it("runs one way from where it was drawn from", () => {
    const state = withHighway();
    ok(state, "BuildRoad", road([4300, 4500], [4300, 4200], "highwayRamp"));
    const [seg] = segmentsOfType(state, RAMP);
    expect(state.roads.segA[seg ?? -1]).toBe(nodeAt(state, 4300, 4500));
    const graph = routingGraphOf(state.roads);
    const onHighway = nodeAt(state, 4000, 4500);
    const off = nodeAt(state, 4300, 4200);
    expect(findRoute(graph, onHighway, off).ok).toBe(true);
    expect(findRoute(graph, off, onHighway).ok).toBe(false);
  });
});

describe("the highway rule with ramps", () => {
  it("lets a ramp leave a highway along its length on the ground, and still refuses a street, avenue or one-way there", () => {
    const state = withHighway();
    ok(state, "BuildRoad", road([4300, 4500], [4300, 4200], "highwayRamp"));
    // The highway is split at the ramp, and the junction holds two highway segments and the ramp.
    const node = nodeAt(state, 4300, 4500);
    expect(segmentsOfType(state, HIGHWAY)).toHaveLength(2);
    expect(junctionTypeOf(state.roads, node)).toBe("merge");
    // A ramp on the other side, joining the highway at the same junction.
    ok(state, "BuildRoad", road([4300, 4800], [4300, 4500], "highwayRamp"));
    for (const type of ["street", "avenue", "oneWay"]) {
      expect(refused(state, "BuildRoad", road([4450, 4200], [4450, 4500], type)), type).toBe(HIGHWAY_SIDE);
      // Nor at the junction the ramps already share with it.
      expect(refused(state, "BuildRoad", road([4100, 4200], [4300, 4500], type)), type).toBe(HIGHWAY_SIDE);
    }
  });

  it("lets a ramp come down from a raised highway along its length", () => {
    const state = withHighway("elevated1");
    ok(state, "BuildRoad", road([4300, 4500], [4300, 4200], "highwayRamp", "elevated1", "ground"));
    const node = nodeAt(state, 4300, 4500);
    expect(junctionTypeOf(state.roads, node)).toBe("merge");
    // The ramp's own length at its 16% limit, then the rest on the ground.
    expect(segmentsOfType(state, RAMP)).toHaveLength(2);
    expect(refused(state, "BuildRoad", road([4400, 4200], [4400, 4500], "street", "ground", "elevated1"))).toBe(HIGHWAY_SIDE);
  });

  it("refuses a ramp across a highway at grade, and a highway across a ramp's length, but lets a ramp end on one", () => {
    const state = withHighway();
    // One stroke across the highway would let a car cross it at grade through a merge.
    expect(refused(state, "BuildRoad", road([4300, 4200], [4300, 4800], "highwayRamp"))).toBe(RAMP_ACROSS);
    // A highway across a ramp that is already there, the same.
    ok(state, "BuildRoad", road([3800, 4200], [3800, 4800], "highwayRamp"));
    expect(refused(state, "BuildRoad", road([3600, 4500], [4000, 4500], "highway"))).toBe(RAMP_ACROSS);
    // Raised over it, the ramp crosses with no junction.
    ok(state, "BuildRoad", road([4300, 4200], [4300, 4800], "highwayRamp", "elevated1"));
    expect(segmentsOfType(state, HIGHWAY)).toHaveLength(1);
  });

  it("refuses an upgrade of a ramp on a highway's length to a street or a highway, and allows one to a one-way highway", () => {
    const state = withHighway();
    ok(state, "BuildRoad", road([4300, 4500], [4300, 4200], "highwayRamp"));
    const [ramp] = segmentsOfType(state, RAMP);
    expect(refused(state, "UpgradeRoad", { segments: [ramp], type: "street" })).toBe(HIGHWAY_SIDE);
    expect(refused(state, "UpgradeRoad", { segments: [ramp], type: "oneWay" })).toBe(HIGHWAY_SIDE);
    // A highway there would meet the other at one level (M5.6-14); a one-way highway merges as the ramp did.
    expect(refused(state, "UpgradeRoad", { segments: [ramp], type: "highway" })).toBe(SAME_LEVEL_HIGHWAYS);
    ok(state, "UpgradeRoad", { segments: [ramp], type: "highwayOneWay" });
    expect(segmentsOfType(state, RAMP)).toHaveLength(0);
  });

  it("lets an undo put a highway back through a junction another player has joined a ramp to since", () => {
    const state = withHighway();
    ok(state, "BuildRoad", road([4600, 4500], [4900, 4500], "highway"));
    const east = segmentsOfType(state, HIGHWAY).find((s) => state.roads.nodeX[state.roads.segB[s] ?? -1] === 4900);
    if (east === undefined) throw new Error("no east highway");
    ok(state, "BulldozeRoad", { segments: [east] });
    ok(state, "BuildRoad", road([4600, 4500], [4600, 4200], "highwayRamp"), "p2");
    ok(state, "Undo", {});
    expect(segmentsOfType(state, HIGHWAY)).toHaveLength(2);
    expect(junctionTypeOf(state.roads, nodeAt(state, 4600, 4500))).toBe("merge");
  });
});

describe("where a ramp lands", () => {
  it("is priority on a street or one-way, signals on an avenue, and a merge where ramps meet a highway", () => {
    const state = withHighway();
    ok(state, "BuildRoad", road([3900, 4200], [4700, 4200], "street"));
    ok(state, "BuildRoad", road([3900, 4000], [4700, 4000], "avenue"));
    ok(state, "BuildRoad", road([3900, 3800], [4700, 3800], "oneWay"));
    ok(state, "BuildRoad", road([4100, 4500], [4100, 4200], "highwayRamp"));
    ok(state, "BuildRoad", road([4200, 4000], [4200, 4500], "highwayRamp"));
    ok(state, "BuildRoad", road([4400, 3800], [4400, 4000], "highwayRamp"));
    expect(junctionTypeOf(state.roads, nodeAt(state, 4100, 4200))).toBe("priority");
    expect(junctionTypeOf(state.roads, nodeAt(state, 4200, 4000))).toBe("signals");
    expect(junctionTypeOf(state.roads, nodeAt(state, 4400, 3800))).toBe("priority");
    expect(junctionTypeOf(state.roads, nodeAt(state, 4100, 4500))).toBe("merge");
    expect(junctionTypeOf(state.roads, nodeAt(state, 4200, 4500))).toBe("merge");
  });
});

describe("a ramp off a highway at another level", () => {
  it("leaves the highway at its level and changes level at its far end", () => {
    const state = withHighway("elevated1");
    ok(state, "BuildRoad", road([4300, 4500], [4300, 4200], "highwayRamp", "elevated1", "ground"));
    const net = state.roads;
    const off = nodeAt(state, 4300, 4500);
    const ramps = segmentsOfType(state, RAMP);
    expect(ramps).toHaveLength(2);
    const first = ramps.find((s) => net.segA[s] === off) ?? -1;
    const last = ramps.find((s) => s !== first) ?? -1;
    // Level with the highway from the node, then the ramp down to the end.
    expect([net.segLevelA[first], net.segLevelB[first]]).toEqual([LEVEL_ELEVATED_1, LEVEL_ELEVATED_1]);
    expect([net.segLevelA[last], net.segLevelB[last]]).toEqual([LEVEL_ELEVATED_1, LEVEL_GROUND]);
    expect(net.segB[last]).toBe(nodeAt(state, 4300, 4200));
    expect(Math.abs(Math.round((net.nodeZ[net.segA[last] ?? -1] ?? 0) + NORTH - 4200))).toBe(47);
  });

  it("planned, prices the level stretch at the highway's level and the ramp by its share", () => {
    const state = withHighway("elevated1");
    const plan = planRoad(state.roads, terrainOf(SEED), road([4300, 4500], [4300, 4200], "highwayRamp", "elevated1", "ground"));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.plan.ramp?.piece).toBe(plan.plan.stops.length - 2);
    expect(plan.plan.levels).toEqual([LEVEL_ELEVATED_1, LEVEL_ELEVATED_1]);
  });

  it("still climbs from its start when drawn up onto the highway from below", () => {
    const state = withHighway("elevated1");
    ok(state, "BuildRoad", road([4300, 4200], [4300, 4500], "highwayRamp", "ground", "elevated1"));
    const net = state.roads;
    const ramps = segmentsOfType(state, RAMP);
    const first = ramps.find((s) => net.segA[s] === nodeAt(state, 4300, 4200)) ?? -1;
    expect([net.segLevelA[first], net.segLevelB[first]]).toEqual([LEVEL_GROUND, LEVEL_ELEVATED_1]);
  });
});

describe("what a ramp costs", () => {
  it("is its slots' price a metre on the ground, and the elevated multiple raised", () => {
    const state = withHighway();
    const ground = planRoad(state.roads, terrainOf(SEED), road([4300, 4200], [4300, 3900], "highwayRamp"));
    if (!ground.ok) throw new Error(ground.reason);
    expect(ground.plan.cost).toBe(Math.round(ground.plan.length * RAMP_TYPE.buildCostPerMetre));
    const raised = planRoad(state.roads, terrainOf(SEED), road([4300, 4200], [4300, 3900], "highwayRamp", "elevated1"));
    if (!raised.ok) throw new Error(raised.reason);
    expect(raised.plan.cost).toBe(Math.round(raised.plan.length * RAMP_TYPE.buildCostPerMetre * ROAD_LEVEL_COSTS.elevated.multiplier));
  });
});
