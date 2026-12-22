// Undo across levels (#938). A road put back by an undo passes a road on
// another level with no junction, as `planRoad` lets a new road do, when
// their surfaces are `levels.clearance` apart where they cross. Before the
// fix the undo compared plan shapes only, so a raised road bulldozed over a
// street, and every interchange built from its plan, could not be undone.

import { describe, expect, it, vi } from "vitest";
import { ROAD_LEVELS } from "../src/roads/balance";
import { createBareState, draftInterchange, planItems, step, type Command, type InterchangeOptions, type SimState } from "../src/index";
import { LEVEL_ELEVATED_1, LEVEL_GROUND, isSegment, segmentIdLimit, type RoadNetwork } from "../src/roads/network";
import { levelOffset, rampLength } from "../src/roads/levels";
import { roadTypeById } from "../src/roads/types";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";
import { beforeTheRule } from "./same-level-rule";

// The trumpet's stem ends on the through highway at one level, as a city saved before M5.6-14 could (#825).
vi.mock("../src/roads/same-level", async (importOriginal) => (await import("./same-level-rule")).sameLevelRuleMock(await importOriginal()));

const [X, Z] = [5500, 1500];
let seq = 0;
const command = (type: string, payload: unknown, playerId = "p1"): Command => ({ seq: ++seq, playerId, type, payload });

function ok(state: SimState, type: string, payload: unknown, playerId = "p1"): void {
  expect(submit(state, command(type, payload, playerId)), type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
}

/** Sends an undo and steps until it has applied or been refused; the refusal, or null. */
function undo(state: SimState): string | null {
  const before = state.undo.length;
  const sent = submit(state, command("Undo", {}));
  if (!sent.ok) return sent.reason;
  for (let k = 0; k < 20 && state.undo.length === before; k++) step(state);
  return state.undo.length < before ? null : "not applied";
}

/** Every live road, as its ends, levels, control point and type, in one sorted list. */
function roads(net: RoadNetwork): string[] {
  const out: string[] = [];
  for (let s = 0; s < segmentIdLimit(net); s++) {
    if (!isSegment(net, s)) continue;
    const a = net.segA[s] ?? 0;
    const b = net.segB[s] ?? 0;
    out.push([net.nodeX[a], net.nodeZ[a], net.segLevelA[s], net.nodeX[b], net.nodeZ[b], net.segLevelB[s], net.segCX[s], net.segCZ[s], net.segType[s]].join(" "));
  }
  return out.sort();
}

const city = () => credited(funded(createBareState(2026)));

/** A highway west to east through (X, Z) on elevated level 1, coming down to the ground 100 m past each end of its raised stretch. */
function raisedHighway(state: SimState, half = 600): void {
  ok(state, "BuildRoad", { from: { x: X - half - 100, z: Z }, to: { x: X - half, z: Z }, type: "highway", level: "ground", toLevel: "elevated1" });
  ok(state, "BuildRoad", { from: { x: X - half, z: Z }, to: { x: X + half, z: Z }, type: "highway", level: "elevated1", toLevel: "elevated1" });
  ok(state, "BuildRoad", { from: { x: X + half + 100, z: Z }, to: { x: X + half, z: Z }, type: "highway", level: "ground", toLevel: "elevated1" });
}

/** The live segment whose plan shape spans x = X on z = Z at `level` all along. */
function raisedOver(net: RoadNetwork, level: number): number {
  for (let s = 0; s < segmentIdLimit(net); s++) {
    if (!isSegment(net, s) || net.segLevelA[s] !== level || net.segLevelB[s] !== level) continue;
    const ax = net.nodeX[net.segA[s] ?? 0] ?? 0;
    const bx = net.nodeX[net.segB[s] ?? 0] ?? 0;
    if (Math.min(ax, bx) < X && Math.max(ax, bx) > X && net.nodeZ[net.segA[s] ?? 0] === Z) return s;
  }
  throw new Error("no raised piece over the crossing");
}

describe("an undo that puts back a road over another level", () => {
  it("puts back a raised highway bulldozed over a street it crossed with no junction", () => {
    const state = city();
    raisedHighway(state);
    ok(state, "BuildRoad", { from: { x: X, z: Z - 500 }, to: { x: X, z: Z + 500 }, type: "street" });
    const before = roads(state.roads);
    ok(state, "BulldozeRoad", { segments: [raisedOver(state.roads, LEVEL_ELEVATED_1)] });
    expect(roads(state.roads)).not.toEqual(before);
    expect(undo(state)).toBeNull();
    expect(roads(state.roads)).toEqual(before);
  });

  it("still refuses where a road built since passes closer than the clearance", () => {
    const state = city();
    raisedHighway(state);
    ok(state, "BulldozeRoad", { segments: [raisedOver(state.roads, LEVEL_ELEVATED_1)] });
    // Another player's street ramp from the ground up to elevated level 1, crossing the highway's line halfway up: 3.75 m under
    // where the deck was.
    const street = roadTypeById(state.roads, "street");
    if (!street) throw new Error("no street type");
    const ramp = rampLength(LEVEL_GROUND, LEVEL_ELEVATED_1, street);
    expect(levelOffset(LEVEL_ELEVATED_1) / 2).toBeLessThan(ROAD_LEVELS.clearance);
    ok(state, "BuildRoad", { from: { x: X + 200, z: Z - ramp / 2 }, to: { x: X + 200, z: Z + ramp / 2 + 50 }, type: "street", level: "ground", toLevel: "elevated1" }, "p2");
    expect(undo(state)).toBe("Cannot undo: a road built since is in the way");
  });

  const builds: [string, (state: SimState) => void, InterchangeOptions][] = [
    ["a diamond over a street", (state) => ok(state, "BuildRoad", { from: { x: X, z: Z - 700 }, to: { x: X, z: Z + 700 }, type: "street" }), { template: "diamond" }],
    ["a cloverleaf over a highway on the ground", (state) => ok(state, "BuildRoad", { from: { x: X, z: Z - 700 }, to: { x: X, z: Z + 700 }, type: "highway" }), { template: "cloverleaf" }],
    [
      "a trumpet where a raised highway ends on the through one",
      (state) => {
        beforeTheRule(() => ok(state, "BuildRoad", { from: { x: X, z: Z }, to: { x: X, z: Z + 600 }, type: "highway", level: "elevated1", toLevel: "elevated1" }));
        ok(state, "BuildRoad", { from: { x: X, z: Z + 700 }, to: { x: X, z: Z + 600 }, type: "highway", level: "ground", toLevel: "elevated1" });
      },
      { template: "trumpet", cross: "over" },
    ],
  ];
  for (const [what, crossing, options] of builds) {
    it(`takes back ${what}, built from its plan, in one undo`, () => {
      const state = city();
      raisedHighway(state);
      crossing(state);
      const draft = draftInterchange(state, X, Z, options);
      if (!draft.ok) expect.fail(draft.reason);
      ok(state, "CreatePlan", { name: what });
      const plan = state.plans.planFlags.length - 1;
      ok(state, "AddPlanItems", { plan, items: draft.items });
      const before = roads(state.roads);
      const items = planItems(state.plans, plan).length;
      ok(state, "BuildPlan", { plan, items: planItems(state.plans, plan) });
      expect(planItems(state.plans, plan)).toHaveLength(0);
      expect(undo(state)).toBeNull();
      expect(roads(state.roads)).toEqual(before);
      // The plan keeps its items, to build again.
      expect(planItems(state.plans, plan)).toHaveLength(items);
    });
  }
});
