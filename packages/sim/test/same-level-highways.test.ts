// M5.6-14 (#825): two highways may not meet at one level. BuildRoad,
// BuildRoadPair and a plan's build refuse a highway that would end on
// another or cross it there, and name the interchange tool. A highway
// splitting into its two one-way carriageways, a ramp and a one-way highway
// merging onto a carriageway, and one highway carrying on from another stay
// allowed. A same-level T that stands, as in a city saved before the rule,
// loads, routes, and takes the bulldozer, its undo and the upgrade tool.

import { describe, expect, it, vi } from "vitest";
import {
  SAME_LEVEL_HIGHWAYS,
  createBareState,
  deserialize,
  roadTypeIndex,
  serialize,
  step,
  unlockMilestone,
  type Command,
  type DroppedCommand,
  type SimState,
} from "../src/index";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import { sameLevelHighwaysBroken, type JunctionArm } from "../src/roads/same-level";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";
import { beforeTheRule } from "./same-level-rule";

vi.mock("../src/roads/same-level", async (importOriginal) => (await import("./same-level-rule")).sameLevelRuleMock(await importOriginal()));

const SEED = 2026;
const HIGHWAYS_OPEN = unlockMilestone("highways") + 1;
const HIGHWAY = roadTypeIndex("highway");

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

function ok(state: SimState, type: string, payload: unknown): void {
  const c = command(type, payload);
  const result = submit(state, c);
  expect(result, `${type}: ${result.ok ? "" : result.reason}`).toEqual({ ok: true });
  const dropped: DroppedCommand[] = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

function refused(state: SimState, type: string, payload: unknown): string {
  const result = submit(state, command(type, payload));
  if (result.ok) throw new Error(`${type} was accepted`);
  return result.reason;
}

type P = [number, number];
/** Seed 2026's ground is gentle enough for a highway south of z 3200, so these draw 1,700 m north of where they read, as highways.test.ts does. */
const NORTH = 1700;
const at = (p: P) => ({ x: p[0], z: p[1] - NORTH });
const road = (from: P, to: P, type = "highway", level?: string) => ({ from: at(from), to: at(to), type, ...(level ? { level, toLevel: level } : {}) });

const WEST: P = [4000, 4500];
const EAST: P = [4600, 4500];
const MIDDLE: P = [4300, 4500];
const SOUTH: P = [4300, 4800];

function city(): SimState {
  const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
  ok(state, "BuildRoad", road(WEST, EAST));
  return state;
}

function nodeAt(state: SimState, p: P): number {
  const net = state.roads;
  for (let n = 0; n < net.nodeX.length; n++) if (net.nodeX[n] === p[0] && net.nodeZ[n] === p[1] - NORTH && (net.nodeFirstSeg[n] ?? -1) >= 0) return n;
  throw new Error(`no node at ${p[0]}, ${p[1]}`);
}

function liveOfType(state: SimState, type: number): number[] {
  const net = state.roads;
  const out: number[] = [];
  for (let s = 0; s < net.segA.length; s++) if ((net.segA[s] ?? -1) >= 0 && net.segType[s] === type) out.push(s);
  return out;
}

function routes(state: SimState, a: P, b: P): boolean {
  return findRoute(routingGraphOf(state.roads), nodeAt(state, a), nodeAt(state, b)).ok;
}

describe("the same-level rule", () => {
  it("is broken by a T or a crossing of two-way highways, a two-way highway on a one-way passing through, or two one-ways crossing, and not by a split or a merge", () => {
    const arm = (kind: JunctionArm["kind"], x: number, z: number): JunctionArm => ({ kind, x, z });
    const [E, W, N, S] = [arm("twoWay", 1, 0), arm("twoWay", -1, 0), arm("twoWay", 0, -1), arm("twoWay", 0, 1)];
    const one = (x: number, z: number) => arm("oneWay", x, z);
    expect(sameLevelHighwaysBroken([E, W, S])).toBe(true);
    expect(sameLevelHighwaysBroken([E, W, N, S])).toBe(true);
    expect(sameLevelHighwaysBroken([one(1, 0), one(-1, 0), S])).toBe(true);
    expect(sameLevelHighwaysBroken([one(1, 0), one(-1, 0), one(0, 1), one(0, -1)])).toBe(true);
    // A highway carrying on, a split into two carriageways leaving on the same side, and a merge.
    expect(sameLevelHighwaysBroken([E, W])).toBe(false);
    expect(sameLevelHighwaysBroken([W, one(0.8, 0.6), one(0.8, -0.6)])).toBe(false);
    expect(sameLevelHighwaysBroken([E, W, one(-0.8, 0.6)])).toBe(false);
    expect(sameLevelHighwaysBroken([E, W, arm("other", 0, 1)])).toBe(false);
  });

  it("refuses a highway ending on another's side or at its end node, or crossing it, and names the interchange tool", () => {
    const state = city();
    expect(SAME_LEVEL_HIGHWAYS).toMatch(/Make interchange/);
    expect(refused(state, "BuildRoad", road(SOUTH, MIDDLE))).toBe(SAME_LEVEL_HIGHWAYS);
    expect(refused(state, "BuildRoad", road([4300, 4200], SOUTH))).toBe(SAME_LEVEL_HIGHWAYS);
    // At a node where the highway already carries on from another piece.
    ok(state, "BuildRoad", road(EAST, [4900, 4500]));
    expect(refused(state, "BuildRoad", road([4600, 4800], EAST))).toBe(SAME_LEVEL_HIGHWAYS);
  });

  it("lets a highway carry on from another's end, split into its two one-way carriageways, and take a ramp or a one-way highway at a merge", () => {
    const state = city();
    ok(state, "BuildRoad", road(EAST, [4900, 4600]));
    // A highway splitting into two one-way highways at its west end, as #815 allows.
    ok(state, "BuildRoad", road([3700, 4380], WEST, "highwayOneWay"));
    ok(state, "BuildRoad", road(WEST, [3700, 4620], "highwayOneWay"));
    // A ramp and a one-way highway joining one carriageway at a merge.
    ok(state, "BuildRoad", road([4150, 4650], [4250, 4500], "highwayRamp"));
    ok(state, "BuildRoad", road([4400, 4650], [4500, 4500], "highwayOneWay"));
  });

  it("refuses a two-way highway ending on a one-way highway that passes through", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(state, "BuildRoad", road(WEST, MIDDLE, "highwayOneWay"));
    ok(state, "BuildRoad", road(MIDDLE, EAST, "highwayOneWay"));
    expect(refused(state, "BuildRoad", road(SOUTH, MIDDLE))).toBe(SAME_LEVEL_HIGHWAYS);
  });

  it("refuses a one-way highway crossing another at one level, and a T on one carriageway built a piece at a time", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(state, "BuildRoad", road(WEST, EAST, "highwayOneWay"));
    expect(refused(state, "BuildRoad", road([4300, 4200], SOUTH, "highwayOneWay"))).toBe(SAME_LEVEL_HIGHWAYS);
    // A two-way highway ends at the middle, a one-way runs into it, and then a one-way runs on out of it in line.
    const other = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(other, "BuildRoad", road(SOUTH, MIDDLE));
    ok(other, "BuildRoad", road(WEST, MIDDLE, "highwayOneWay"));
    expect(refused(other, "BuildRoad", road(MIDDLE, EAST, "highwayOneWay"))).toBe(SAME_LEVEL_HIGHWAYS);
  });

  it("refuses an upgrade that would make two highways meet at one level", () => {
    const state = city();
    ok(state, "BuildRoad", road(SOUTH, MIDDLE, "highwayRamp"));
    const ramp = liveOfType(state, roadTypeIndex("highwayRamp"))[0];
    expect(refused(state, "UpgradeRoad", { segments: [ramp], type: "highway" })).toBe(SAME_LEVEL_HIGHWAYS);
  });

  it("refuses a pair of highways ending on a highway, naming the side", () => {
    const state = city();
    expect(refused(state, "BuildRoadPair", { ...road([4300, 4900], MIDDLE), gap: 2, swap: false })).toMatch(/^The (right|left)-hand road: Two highways may not meet at one level/);
  });

  it("refuses a plan's highway that would end on another when the plan builds", () => {
    const state = city();
    ok(state, "CreatePlan", { name: "T" });
    const plan = state.plans.planFlags.length - 1;
    // A plan holds the item: the rule is the build's, as it is for any road a plan holds.
    ok(state, "AddPlanItems", { plan, items: [{ kind: "road", ...road(SOUTH, MIDDLE) }] });
    const result = submit(state, command("BuildPlan", { plan }));
    expect(result.ok ? "" : result.reason).toMatch(/cannot be built: Two highways may not meet at one level/);
  });
});

describe("a same-level T saved before the rule", () => {
  function savedT(): SimState {
    const state = city();
    beforeTheRule(() => ok(state, "BuildRoad", road(SOUTH, MIDDLE)));
    return deserialize(serialize(state)).state;
  }

  it("loads and routes every turn as before", () => {
    const state = savedT();
    expect(liveOfType(state, HIGHWAY)).toHaveLength(3);
    for (const [a, b] of [
      [WEST, SOUTH],
      [SOUTH, WEST],
      [EAST, SOUTH],
      [SOUTH, EAST],
      [WEST, EAST],
      [EAST, WEST],
    ] as [P, P][]) {
      expect(routes(state, a, b), `${a} to ${b}`).toBe(true);
    }
  });

  it("takes the bulldozer and its undo, and the upgrade tool", () => {
    const state = savedT();
    state.speed = 0;
    const arm = liveOfType(state, HIGHWAY).find((s) => state.roads.segA[s] === nodeAt(state, SOUTH) || state.roads.segB[s] === nodeAt(state, SOUTH));
    if (arm === undefined) throw new Error("no arm to the south");
    ok(state, "BulldozeRoad", { segments: [arm] });
    expect(liveOfType(state, HIGHWAY)).toHaveLength(2);
    ok(state, "Undo", {});
    expect(liveOfType(state, HIGHWAY)).toHaveLength(3);
    const back = liveOfType(state, HIGHWAY).find((s) => state.roads.segA[s] === nodeAt(state, SOUTH) || state.roads.segB[s] === nodeAt(state, SOUTH));
    ok(state, "UpgradeRoad", { segments: [back], type: "highwayOneWay" });
    expect(liveOfType(state, roadTypeIndex("highwayOneWay"))).toHaveLength(1);
  });
});
