// M5-01: plans in the sim. Named lists of road changes that are not built,
// changed only by the plan commands, saved with the city and taken back by
// undo.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BALANCE_STAMP,
  ITEM_CURVED,
  ITEM_GRID,
  ITEM_REMOVE_BUILDING,
  ITEM_REMOVE_ROAD,
  ITEM_ROAD,
  ITEM_UPGRADE,
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  PLAN_ALIVE,
  ROAD_BUILD,
  ROAD_PLANS,
  checkPlans,
  createPlans,
  createState,
  deserialize,
  hashState,
  isPlan,
  planIds,
  planItems,
  planName,
  planPlayer,
  readItem,
  replay,
  roadTypeIndex,
  segmentEnds,
  snapToGrid,
  serialize,
  step,
  submit,
  type Command,
  type CommandResult,
  type PlanItemInput,
  type SimState,
} from "../src/index";
import { mapSize } from "../src/terrain/terrain";
import { terrainOf } from "../src/terrain/cache";
import { checkUndoHistory } from "../src/undo";
import { expectReplay, type ReplayFixture } from "./replay-helper";
import plansFixture from "./fixtures/replay/plans.json" with { type: "json" };

const SEED = 2026;
const fixture = plansFixture as ReplayFixture;

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

/** Submits and steps once, so the command applies. Returns what `submit` said. */
function send(state: SimState, type: string, payload: unknown, playerId = "p1"): CommandResult {
  const result = submit(state, command(type, payload, playerId));
  step(state);
  return result;
}

function ok(state: SimState, type: string, payload: unknown, playerId = "p1"): void {
  expect(send(state, type, payload, playerId)).toEqual({ ok: true });
}

/** A paused city on the fixture's seed with one street from (4200, 4450) to (4500, 4450), so nothing runs between commands. */
function paused(): SimState {
  const state = createState(SEED);
  ok(state, "BuildRoad", { from: { x: 4200, z: 4450 }, to: { x: 4500, z: 4450 }, type: "street" });
  ok(state, "SetSpeed", { speed: 0 });
  return state;
}

/** The street `paused` builds. */
function streetOf(state: SimState): number {
  const net = state.roads;
  for (let seg = 0; seg < net.segFlags.length; seg++) {
    const [ax, az, bx, bz] = segmentEnds(net, seg);
    if (ax === 4200 && az === 4450 && bx === 4500 && bz === 4450) return seg;
  }
  throw new Error("no street");
}

function road(fromX: number, fromZ: number, toX: number, toZ: number, extra: Partial<PlanItemInput> = {}): PlanItemInput {
  return { kind: "road", from: { x: fromX, z: fromZ }, to: { x: toX, z: toZ }, type: "avenue", ...extra } as PlanItemInput;
}

/** One item of each kind, on `seg`, the street. */
function eachKind(state: SimState, seg: number): PlanItemInput[] {
  const ends = segmentEnds(state.roads, seg);
  return [
    road(4300, 4300, 4300, 4200),
    { kind: "upgrade", segment: seg, ends, seen: "street", type: "avenue", section: [0.25, 0.75] },
    { kind: "removeRoad", segment: seg, ends, seen: "street" },
    { kind: "removeBuilding", id: 3, segment: seg, side: 1, place: 2, builtAt: 40, ends },
  ];
}

describe("plans", () => {
  it("are none in a new city", () => {
    expect(createState(SEED).plans).toEqual(createPlans());
    expect(checkPlans(createPlans())).toBeNull();
  });

  it("are created, renamed and deleted, each by a free command that names its player", () => {
    const state = paused();
    const treasury = state.budget.treasury;
    ok(state, "CreatePlan", { name: "  Ring road  " });
    expect(planIds(state.plans)).toEqual([0]);
    expect(planName(state.plans, 0)).toBe("Ring road");
    expect(planPlayer(state.plans, 0)).toBe("p1");
    expect(state.plans.planFlags[0]).toBe(PLAN_ALIVE);
    expect(planItems(state.plans, 0)).toEqual([]);
    ok(state, "CreatePlan", { name: "Bypass" }, "p2");
    expect(planPlayer(state.plans, 1)).toBe("p2");
    expect(state.plans.strings).toEqual(["Ring road", "p1", "Bypass", "p2"]);
    ok(state, "RenamePlan", { plan: 0, name: "Bypass" }, "p2");
    expect(planName(state.plans, 0)).toBe("Bypass");
    // A rename keeps who made it.
    expect(planPlayer(state.plans, 0)).toBe("p1");
    expect(state.plans.strings).toEqual(["Bypass", "p1", "p2"]);
    ok(state, "DeletePlan", { plan: 0 });
    expect(planIds(state.plans)).toEqual([1]);
    expect(isPlan(state.plans, 0)).toBe(false);
    // The lowest free id comes back.
    ok(state, "CreatePlan", { name: "Third" });
    expect(planIds(state.plans)).toEqual([0, 1]);
    expect(state.budget.treasury).toBe(treasury);
    expect(state.logSpent.slice(-6)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(checkPlans(state.plans)).toBeNull();
  });

  it("hold an item of each kind, stored by geometry, and take items out", () => {
    const state = paused();
    const seg = streetOf(state);
    const ends = segmentEnds(state.roads, seg);
    ok(state, "CreatePlan", { name: "Upgrade" });
    ok(state, "AddPlanItems", { plan: 0, items: eachKind(state, seg) });
    expect(planItems(state.plans, 0)).toEqual([0, 1, 2, 3]);
    const avenue = roadTypeIndex("avenue");
    const street = roadTypeIndex("street");
    // A straight road keeps its midpoint as its control point.
    expect(readItem(state.plans, 0)).toEqual([0, ITEM_ROAD, 0, 0, avenue, 0, LEVEL_GROUND, LEVEL_GROUND, 4300, 4300, 4300, 4250, 4300, 4200, 0, 0, 0, 0, 0]);
    expect(readItem(state.plans, 1)).toEqual([0, ITEM_UPGRADE, 0, 0, avenue, street, 0, 0, ...ends, 0.25, 0.75, seg, 0, 0, 0, 0]);
    expect(readItem(state.plans, 2)).toEqual([0, ITEM_REMOVE_ROAD, 0, 0, 0, street, 0, 0, ...ends, 0, 1, seg, 0, 0, 0, 0]);
    expect(readItem(state.plans, 3)).toEqual([0, ITEM_REMOVE_BUILDING, 0, 0, 0, 0, 0, 0, ...ends, 0, 0, 3, seg, 1, 2, 40]);
    // A curve through its control point, at a level at each end, and a grid street.
    ok(state, "AddPlanItems", {
      plan: 0,
      items: [
        road(4600, 4300, 4700, 4300, { control: { x: 4650, z: 4350 }, levels: ["ground", "elevated1"] }),
        road(4600, 4100, 4700, 4100, { type: "street", grid: true }),
      ],
    });
    expect(readItem(state.plans, 4).slice(1, 3)).toEqual([ITEM_ROAD, ITEM_CURVED]);
    expect(readItem(state.plans, 4).slice(6, 14)).toEqual([LEVEL_GROUND, LEVEL_ELEVATED_1, 4600, 4300, 4650, 4350, 4700, 4300]);
    expect(readItem(state.plans, 5).slice(1, 3)).toEqual([ITEM_ROAD, ITEM_GRID]);
    ok(state, "RemovePlanItems", { plan: 0, items: [1, 3] });
    expect(planItems(state.plans, 0)).toEqual([0, 2, 4, 5]);
    // The freed ids are reused, lowest first.
    ok(state, "AddPlanItems", { plan: 0, items: [road(4800, 4300, 4800, 4200)] });
    expect(planItems(state.plans, 0)).toEqual([0, 1, 2, 4, 5]);
    // Free rows at the end go.
    ok(state, "RemovePlanItems", { plan: 0, items: [4, 5] });
    expect(state.plans.itemPlan.length).toBe(3);
    ok(state, "DeletePlan", { plan: 0 });
    expect(state.plans).toEqual(createPlans());
  });

  it("snap a curve's control point to the build grid and take one off the map, as BuildRoad does (#652)", () => {
    const state = paused();
    ok(state, "CreatePlan", { name: "Curves" });
    const size = mapSize(terrainOf(state.seed));
    ok(state, "AddPlanItems", {
      plan: 0,
      items: [road(4600, 4300, 4700, 4300, { control: { x: 4650.3, z: 4349.8 } }), road(10, 100, 10, 300, { control: { x: -0.2, z: 200 } }), road(10, 500, 200, 500, { control: { x: -size + 1, z: 2 * size } })],
    });
    expect(readItem(state.plans, 0).slice(10, 12)).toEqual([snapToGrid(4650.3), snapToGrid(4349.8)]);
    // No -0 in state, which a replay read back from JSON would not have.
    expect(Object.is(readItem(state.plans, 1)[10], -0)).toBe(false);
    expect(readItem(state.plans, 2).slice(10, 12)).toEqual([snapToGrid(-size + 1), 2 * size]);
    const refused = submit(state, { seq: 99, playerId: "p1", type: "AddPlanItems", payload: { plan: 0, items: [road(10, 500, 200, 500, { control: { x: 2 * size + 50, z: 500 } })] } });
    expect(refused).toMatchObject({ ok: false, reason: "A planned curve's control point is too far off the map" });
  });

  it("join their road ends to each other and to road nodes by position, as BuildRoad does", () => {
    const state = paused();
    ok(state, "CreatePlan", { name: "Joins" });
    const r = ROAD_BUILD.mergeDistance;
    ok(state, "AddPlanItems", {
      plan: 0,
      items: [
        // Ends near the street's east end, which it meets.
        road(4498, 4300, 4500 + r / 2, 4450 + r / 2),
        // Starts near the first road's start, earlier in the same command.
        road(4498 + r / 2, 4300, 4400, 4300),
      ],
    });
    expect(readItem(state.plans, 0).slice(8, 14)).toEqual([4498, 4300, 4499, 4375, 4500, 4450]);
    expect(readItem(state.plans, 1).slice(8, 10)).toEqual([4498, 4300]);
    // Out of reach, an end stays where it was drawn, on the build grid.
    ok(state, "AddPlanItems", { plan: 0, items: [road(4400 + r + 0.51, 4300.03, 4400 + r + 0.51, 4200)] });
    expect(readItem(state.plans, 2).slice(8, 10)).toEqual([4400 + r + 0.5, 4300]);
    // A later command joins the plan's ends too, but only at the same level.
    ok(state, "AddPlanItems", { plan: 0, items: [road(4401, 4301, 4401, 4400), road(4401, 4299, 4401, 4200, { levels: ["elevated1", "elevated1"] })] });
    expect(readItem(state.plans, 3).slice(8, 10)).toEqual([4400, 4300]);
    expect(readItem(state.plans, 4).slice(8, 10)).toEqual([4401, 4299]);
    // Another plan's ends are not joined: two plans are two drafts.
    ok(state, "CreatePlan", { name: "Other" });
    ok(state, "AddPlanItems", { plan: 1, items: [road(4401, 4301, 4401, 4400)] });
    expect(readItem(state.plans, 5).slice(8, 10)).toEqual([4401, 4301]);
  });

  it("refuse every bad command with a reason and leave the city as it was", () => {
    const state = paused();
    ok(state, "CreatePlan", { name: "Kept" });
    ok(state, "AddPlanItems", { plan: 0, items: [road(4300, 4300, 4300, 4200)] });
    const long = "x".repeat(ROAD_PLANS.maxNameLength + 1);
    const full = Array.from({ length: ROAD_PLANS.maxItems }, (_, i) => road(1000 + i * 20, 1000, 1000 + i * 20, 1100));
    const cases: [string, unknown, RegExp][] = [
      ["CreatePlan", { name: "" }, /needs a name/],
      ["CreatePlan", { name: "   " }, /needs a name/],
      ["CreatePlan", { name: "\t\n" }, /needs a name/],
      ["CreatePlan", {}, /needs a name/],
      ["CreatePlan", { name: long }, /at most 60 characters/],
      ["RenamePlan", { plan: 7, name: "New" }, /no plan 7/],
      ["RenamePlan", { plan: 0, name: "" }, /needs a name/],
      ["RenamePlan", { plan: 0, name: long }, /at most 60 characters/],
      ["DeletePlan", { plan: 7 }, /no plan 7/],
      ["DeletePlan", { plan: -1 }, /needs the id of a plan/],
      ["AddPlanItems", { plan: 7, items: [road(0, 0, 100, 0)] }, /no plan 7/],
      ["AddPlanItems", { plan: 0, items: full }, /at most 2000 items, and this one would hold 2001/],
      ["AddPlanItems", { plan: 0, items: [] }, /one or more items/],
      ["AddPlanItems", { plan: 0, items: [{ kind: "bridge" }] }, /needs a kind/],
      ["AddPlanItems", { plan: 0, items: [road(0, 0, 100, 0, { type: "canal" })] }, /no road type "canal"/],
      ["AddPlanItems", { plan: 0, items: [road(0, 0, 0.01, 0)] }, /two different ends/],
      ["AddPlanItems", { plan: 0, items: [road(0, 0, 100, 0, { network: "rail" })] }, /roads only/],
      ["AddPlanItems", { plan: 0, items: [road(0, 0, 100, 0, { levels: ["bridge", "ground"] as [string, string] })] }, /levels must be/],
      ["AddPlanItems", { plan: 0, items: [{ kind: "upgrade", segment: 0, ends: [0, 0, 1, 1], seen: "street", type: "avenue", section: [0.5, 0.5] }] }, /stretch/],
      ["AddPlanItems", { plan: 0, items: [{ kind: "removeRoad", segment: 0, ends: [0, 0], seen: "street" }] }, /ends of its segment/],
      ["AddPlanItems", { plan: 0, items: [{ kind: "removeBuilding", id: 1, segment: 0, side: 2, place: 0, builtAt: 0, ends: [0, 0, 1, 1] }] }, /building's id/],
      ["AddPlanItems", { plan: 0, items: [road(-10, 0, 100, 0)] }, /off the map/],
      ["AddPlanItems", { plan: 0, items: [road(1e308, 0, 100, 0)] }, /off the map/],
      ["AddPlanItems", { plan: 0, items: [{ kind: "removeRoad", segment: 2 ** 31, ends: [0, 0, 1, 1], seen: "street" }] }, /id of the segment/],
      ["RemovePlanItems", { plan: 7, items: [0] }, /no plan 7/],
      ["RemovePlanItems", { plan: 0, items: [1] }, /Item 1 is not in plan 0/],
      ["RemovePlanItems", { plan: 0, items: [0, 0] }, /named twice/],
      ["RemovePlanItems", { plan: 0, items: [] }, /one or more item ids/],
    ];
    for (const [type, payload, reason] of cases) {
      const before = hashState(state);
      const result = submit(state, command(type, payload));
      expect(result.ok, `${type} ${JSON.stringify(payload).slice(0, 80)}`).toBe(false);
      expect(result.ok ? "" : result.reason).toMatch(reason);
      step(state);
      expect(hashState(state)).toBe(before);
    }
    // One past the city's limit on plans.
    const many = paused();
    for (let i = 0; i < ROAD_PLANS.maxPlans; i++) submit(many, command("CreatePlan", { name: `Plan ${i}` }));
    step(many);
    expect(planIds(many.plans)).toHaveLength(ROAD_PLANS.maxPlans);
    expect(send(many, "CreatePlan", { name: "One more" })).toEqual({ ok: false, reason: `A city can hold at most ${ROAD_PLANS.maxPlans} plans` });
  });

  it("are taken back by undo, a command at a time, and the treasury never moves", () => {
    const state = paused();
    const seg = streetOf(state);
    const treasury = state.budget.treasury;
    const snapshots: SimState["plans"][] = [state.plans];
    const run = (type: string, payload: unknown) => {
      ok(state, type, payload);
      snapshots.push(state.plans);
    };
    run("CreatePlan", { name: "Undone" });
    run("AddPlanItems", { plan: 0, items: eachKind(state, seg) });
    run("RenamePlan", { plan: 0, name: "Renamed" });
    run("RemovePlanItems", { plan: 0, items: [0, 2] });
    run("DeletePlan", { plan: 0 });
    expect(state.budget.treasury).toBe(treasury);
    snapshots.pop();
    while (snapshots.length > 0) {
      ok(state, "Undo", {});
      expect(state.plans).toEqual(snapshots.pop());
      expect(state.budget.treasury).toBe(treasury);
    }
    expect(state.plans).toEqual(createPlans());
    // The street is next, and then nothing.
    ok(state, "Undo", {});
    expect(send(state, "Undo", {})).toEqual({ ok: false, reason: "Nothing to undo" });
    const planEntries = state.log.map((entry, i) => [entry.type, state.logSpent[i]]).filter(([type]) => type !== "BuildRoad" && type !== "SetSpeed" && type !== "Undo");
    expect(planEntries).toHaveLength(5);
    expect(planEntries.every(([, spent]) => spent === 0)).toBe(true);
  });

  it("refuse an undo once another player changed or deleted the plan", () => {
    const state = paused();
    ok(state, "CreatePlan", { name: "Shared" });
    ok(state, "AddPlanItems", { plan: 0, items: [road(4300, 4300, 4300, 4200), road(4350, 4300, 4350, 4200)] }, "p2");
    // p1's plan has p2's items in it, so p1 cannot take the plan away under them.
    expect(send(state, "Undo", {})).toEqual({ ok: false, reason: "Cannot undo: someone has added to that plan since" });
    ok(state, "RenamePlan", { plan: 0, name: "Shared, renamed" }, "p2");
    ok(state, "RemovePlanItems", { plan: 0, items: [0] });
    ok(state, "RenamePlan", { plan: 0, name: "Again" });
    ok(state, "Undo", {});
    // p2's rename stands, and p1's next undo, of the removal, still applies.
    expect(planName(state.plans, 0)).toBe("Shared, renamed");
    ok(state, "Undo", {});
    expect(planItems(state.plans, 0)).toEqual([0, 1]);
    ok(state, "RemovePlanItems", { plan: 0, items: [0] });
    ok(state, "DeletePlan", { plan: 0 }, "p2");
    // The removed item would come back into a plan that is gone.
    expect(send(state, "Undo", {})).toEqual({ ok: false, reason: "Cannot undo: someone has deleted that plan since" });
    // p2 renamed it, so p2's own undo of the delete is the way back, items and all.
    ok(state, "Undo", {}, "p2");
    expect(planItems(state.plans, 0)).toEqual([1]);
    ok(state, "Undo", {});
    expect(planItems(state.plans, 0)).toEqual([0, 1]);
    // An undo of the first rename, under p2's second, is refused as changed.
    ok(state, "RenamePlan", { plan: 0, name: "Mine" });
    ok(state, "RenamePlan", { plan: 0, name: "Theirs" }, "p2");
    expect(send(state, "Undo", {})).toEqual({ ok: false, reason: "Cannot undo: someone has changed that plan since" });
  });

  it("go in a save and come back from it, with their undo records", () => {
    const state = paused();
    ok(state, "CreatePlan", { name: "Saved" });
    ok(state, "AddPlanItems", { plan: 0, items: eachKind(state, streetOf(state)) });
    const loaded = deserialize(serialize(state)).state;
    expect(hashState(loaded)).toBe(hashState(state));
    expect(loaded.plans).toEqual(state.plans);
    ok(loaded, "Undo", {});
    expect(planItems(loaded.plans, 0)).toEqual([]);
  });

  it("refuse a save whose plans or plan undo records are malformed", () => {
    const state = paused();
    ok(state, "CreatePlan", { name: "Saved" });
    ok(state, "AddPlanItems", { plan: 0, items: eachKind(state, streetOf(state)) });
    const breaks: ((s: SimState) => void)[] = [
      (s) => ((s.plans as unknown as Record<string, unknown>)["planFlags"] = [1]),
      (s) => (s.plans.strings = ["Saved"]),
      (s) => (s.plans.itemPlan[2] = 5),
      (s) => (s.plans.itemKind[1] = 9),
      (s) => (s.plans.itemGeom[3] = Number.NaN),
      (s) => (s.plans.planFlags[0] = PLAN_ALIVE | 4),
    ];
    for (const breakIt of breaks) {
      const copy = deserialize(serialize(state)).state;
      breakIt(copy);
      expect(() => deserialize(serialize(copy))).toThrow(/its plans are malformed/);
    }
    const undo = deserialize(serialize(state)).state.undo;
    const record = undo.at(-1);
    expect(record?.plan).toBeDefined();
    expect(checkUndoHistory(undo)).toBeNull();
    expect(checkUndoHistory([{ ...record, plan: undefined }])).toMatch(/malformed/);
    expect(checkUndoHistory([{ ...record, plan: { ...record?.plan, items: [0] } }])).toMatch(/malformed/);
    expect(checkUndoHistory([{ ...record, spent: 5 }])).toMatch(/malformed/);
  });
});

/** The fixture's session, played live: two players draw, change and undo plans while the city runs. */
function playSession(): SimState {
  seq = 0;
  const state = createState(SEED);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  ok(state, "BuildRoad", { from: { x: 4200, z: 4450 }, to: { x: 4500, z: 4450 }, type: "street" });
  const seg = streetOf(state);
  ok(state, "CreatePlan", { name: "Avenue" });
  ok(state, "AddPlanItems", { plan: 0, items: [...eachKind(state, seg), road(4498, 4300, 4501, 4451), road(4499, 4301, 4400, 4100, { control: { x: 4500, z: 4200 } })] });
  at(10);
  ok(state, "CreatePlan", { name: "Grid" }, "p2");
  ok(state, "AddPlanItems", { plan: 1, items: [road(3000, 3000, 3300, 3000, { type: "street", grid: true }), road(3000, 3100, 3300, 3100, { type: "street", grid: true })] }, "p2");
  ok(state, "RenamePlan", { plan: 0, name: "Avenue, east route" });
  at(20);
  ok(state, "RemovePlanItems", { plan: 0, items: [1, 3] });
  ok(state, "DeletePlan", { plan: 1 }, "p2");
  at(30);
  ok(state, "Undo", {}, "p2");
  ok(state, "Undo", {});
  at(40);
  return state;
}

/** Records the plans fixture again: `WRITE_PLANS_FIXTURE=1 pnpm exec vitest run test/plans.test.ts`. */
function writeFixture(): void {
  const state = playSession();
  const out: ReplayFixture = {
    description:
      "Plans on seed 2026 (M5-01). p1 builds a street and draws a plan on it: a new road, an upgrade of part of the street, its removal and a building's, then a road that ends on the street's east end and a curve that starts at that road's start. p2 draws a plan of two grid streets. p1 renames its plan and takes two items out, p2 deletes its plan, and each undoes its last command. The city runs through it all and the treasury moves only for the street.",
    seed: SEED,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
  };
  writeFileSync(new URL("./fixtures/replay/plans.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

describe("replay fixture plans", () => {
  it("replays to its recorded hash", () => {
    if (process.env["WRITE_PLANS_FIXTURE"]) writeFixture();
    const state = expectReplay(fixture);
    expect(planIds(state.plans)).toEqual([0, 1]);
    expect(planName(state.plans, 0)).toBe("Avenue, east route");
    expect(planItems(state.plans, 0)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(planItems(state.plans, 1)).toHaveLength(2);
  });

  it("matches the same commands stepped live", () => {
    const state = playSession();
    expect(state.log).toEqual(fixture.log);
    expect(hashState(state)).toBe(fixture.hash);
  });

  for (const at of [1, 5, 15, 25, 35]) {
    it(`hashes the same saved and loaded at tick ${at}`, () => {
      let state = createState(fixture.seed);
      let next = 0;
      while (state.tick < fixture.untilTick) {
        if (state.tick === at) state = deserialize(serialize(state)).state;
        for (let entry = fixture.log[next]; entry !== undefined && entry.tick === state.tick; entry = fixture.log[++next]) {
          expect(submit(state, entry)).toEqual({ ok: true });
        }
        step(state);
      }
      expect(hashState(state)).toBe(fixture.hash);
      expect(hashState(replay(fixture.seed, fixture.log, fixture.untilTick))).toBe(fixture.hash);
    });
  }
});
