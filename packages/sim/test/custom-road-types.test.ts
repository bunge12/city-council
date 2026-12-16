// Custom road types in state (M5.6-06, #817): a player makes a type from a
// width class and a row of slots with CreateRoadType, builds and upgrades
// with it by its id `custom:N`, and deletes it with DeleteRoadType once no
// road, plan item or undo record uses it. Both commands are free and go in
// the log; neither is undone.

import { describe, expect, it } from "vitest";
import {
  BACKWARD,
  CUSTOM_TYPE_BASE,
  CUSTOM_TYPE_MAX,
  FORWARD,
  ROAD_TYPES,
  SNAPSHOT_VERSION,
  checkRoadTypeTable,
  classWidth,
  createBareState,
  deriveRoadType,
  deserialize,
  hashState,
  junctionTypeOf,
  parseSlot,
  replayFrom,
  roadTypeById,
  roadTypeFlags,
  roadTypeOf,
  serialize,
  step,
  trafficCapacity,
  type Command,
  type CommandResult,
  type Slot,
  type SimState,
} from "../src/index";
import { carriagewaysOf } from "../src/roads/carriageways";
import { NONE, isNode, isSegment, nodeIdLimit, segmentIdLimit, type RoadNetwork } from "../src/roads/network";
import { credited } from "./credited";
import { funded } from "./funds";
import { diamondInterchange } from "./interchange";
import { expectReplay, fixtureStart, type ReplayFixture } from "./replay-helper";
import { submit } from "./seen-ends";
import fixtureJson from "./fixtures/replay/custom-road-types.json";

const fixture = fixtureJson as ReplayFixture;

/** A medium road with parking both sides: one lane each way. */
const BOULEVARD = ["sidewalk", "parking", "lane-backward", "lane-forward", "parking", "sidewalk"];
/** A small one-way of two lanes, kerb to kerb. */
const NARROW_ONE_WAY = ["sidewalk-half", "lane-forward", "lane-forward", "parking", "sidewalk-half"];
/** A large highway with a verge in place of the half shoulders. */
const PARKWAY = ["verge-half", "highwayLane-backward", "highwayLane-backward", "highwayLane-backward", "median", "highwayLane-forward", "highwayLane-forward", "highwayLane-forward", "verge-half"];
/** A small ramp with a verge each side. */
const SLIP = ["verge", "rampLane-forward", "shoulder", "verge-half", "verge-half"];

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

/** Submits `c`, steps until it has applied, and returns what submit said. */
function run(state: SimState, c: Command): CommandResult {
  const result = submit(state, c);
  if (!result.ok) return result;
  step(state);
  while (state.pending.length > 0) step(state);
  return result;
}

function ok(state: SimState, c: Command): void {
  expect(run(state, c), c.type).toEqual({ ok: true });
}

function refused(state: SimState, c: Command): string {
  const result = run(state, c);
  expect(result.ok, c.type).toBe(false);
  return result.ok ? "" : result.reason;
}

const create = (name: string, cls: string, slots: readonly string[], playerId = "p1") => command("CreateRoadType", { name, class: cls, slots }, playerId);
const remove = (type: string, playerId = "p1") => command("DeleteRoadType", { type }, playerId);
const road = (from: [number, number], to: [number, number], type: string, extra: Record<string, unknown> = {}) =>
  command("BuildRoad", { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type, ...extra });

const slotsOf = (spellings: readonly string[]) => spellings.map((s) => parseSlot(s) as Slot);

function liveSegments(net: RoadNetwork): number[] {
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(net); seg++) if (isSegment(net, seg)) out.push(seg);
  return out;
}

/** A city on seed 2026 with money and every milestone, so highways are open. */
const city = () => credited(funded(createBareState(2026)));

describe("CreateRoadType", () => {
  it("makes a type from a row, and a road of it has the row's width, lanes, price and capacity", () => {
    const state = city();
    ok(state, create("Boulevard", "medium", BOULEVARD));
    const type = roadTypeById(state.roads, "custom:1");
    expect(type).toEqual({ id: "custom:1", name: "Boulevard", index: CUSTOM_TYPE_BASE, ...deriveRoadType("medium", slotsOf(BOULEVARD)) });
    expect(state.log.at(-1)?.type).toBe("CreateRoadType");

    const before = state.budget.treasury;
    ok(state, road([4200, 4500], [4500, 4500], "custom:1"));
    const [seg = NONE] = liveSegments(state.roads);
    const net = state.roads;
    expect(net.segType[seg]).toBe(CUSTOM_TYPE_BASE);
    const built = roadTypeOf(net, net.segType[seg] ?? 0);
    expect(built?.width).toBe(classWidth("medium"));
    expect([built?.lanesForward, built?.lanesBackward]).toEqual([1, 1]);
    expect(before - state.budget.treasury).toBe(Math.round((net.segLength[seg] ?? 0) * (type?.buildCostPerMetre ?? 0)));

    // One lane each way of a medium road: half an avenue's two, whatever else the row holds.
    ok(state, road([4200, 4700], [4500, 4700], "avenue"));
    const avenue = liveSegments(net).find((s) => net.segType[s] === ROAD_TYPES.findIndex((t) => t.id === "avenue")) ?? NONE;
    for (const dir of [FORWARD, BACKWARD]) expect(trafficCapacity(net, seg, 0, dir)).toBe(trafficCapacity(net, avenue, 0, dir) / 2);
  });

  it("is free and is not undone", () => {
    const state = city();
    const before = state.budget.treasury;
    ok(state, create("Boulevard", "medium", BOULEVARD));
    expect(state.budget.treasury).toBe(before);
    expect(state.undo).toEqual([]);
    expect(refused(state, command("Undo", {}))).toMatch(/nothing to undo/i);
    expect(roadTypeById(state.roads, "custom:1")).toBeDefined();
  });

  it("refuses a row that is not a road, a kind outside its classes, a name taken or empty, the 33rd type, and a highway before its milestone", () => {
    const state = city();
    expect(refused(state, create("Short", "small", ["sidewalk", "lane-forward", "lane-backward"]))).toMatch(/not a road/);
    expect(refused(state, create("Wide ramp", "medium", ["verge", "rampLane-forward", "rampLane-forward", "shoulder", "shoulder", "verge"]))).toMatch(/highway ramp comes in the small class only/);
    expect(refused(state, create("Backwards", "small", ["sidewalk", "lane-backward", "lane-backward", "sidewalk"]))).toMatch(/one-way's lanes run forward/);
    expect(refused(state, create("Odd", "small", ["sidewalk", "tram", "lane-forward", "sidewalk"]))).toMatch(/no slot "tram"/);
    expect(refused(state, create("Odd", "huge", BOULEVARD))).toMatch(/no width class "huge"/);
    expect(refused(state, create("   ", "medium", BOULEVARD))).toMatch(/needs a name/);
    expect(refused(state, create("x".repeat(41), "medium", BOULEVARD))).toMatch(/at most 40 characters/);
    expect(refused(state, create("avenue", "medium", BOULEVARD))).toBe("There is already a road type called avenue");
    ok(state, create("  Boulevard ", "medium", BOULEVARD));
    expect(roadTypeById(state.roads, "custom:1")?.name).toBe("Boulevard");
    expect(refused(state, create("BOULEVARD", "medium", BOULEVARD, "p2"))).toBe("There is already a road type called BOULEVARD");

    for (let n = 2; n <= CUSTOM_TYPE_MAX; n++) ok(state, create(`Boulevard ${n}`, "medium", BOULEVARD));
    expect(refused(state, create("One too many", "medium", BOULEVARD))).toBe(`A city can hold at most ${CUSTOM_TYPE_MAX} road types of its own`);

    const early = funded(createBareState(2026));
    expect(refused(early, create("Parkway", "large", PARKWAY))).toMatch(/locked until/);
    expect(refused(early, create("Slip", "small", SLIP))).toMatch(/locked until/);
    ok(early, create("Boulevard", "medium", BOULEVARD));
  });
});

describe("DeleteRoadType", () => {
  it("refuses while a road, a plan item or an undo record uses the type, and deletes it once none does", () => {
    const state = city();
    ok(state, create("Boulevard", "medium", BOULEVARD));
    ok(state, road([4200, 4500], [4500, 4500], "custom:1"));
    expect(refused(state, remove("custom:1"))).toBe("Boulevard is still used by 1 road segment");

    // Undone, the road is gone but nothing else holds the type.
    ok(state, command("Undo", {}));
    expect(liveSegments(state.roads)).toEqual([]);

    ok(state, command("CreatePlan", { name: "Later" }));
    ok(state, command("AddPlanItems", { plan: 0, items: [{ kind: "road", from: { x: 4200, z: 4600 }, to: { x: 4500, z: 4600 }, type: "custom:1" }] }));
    expect(refused(state, remove("custom:1"))).toBe("Boulevard is still used by 1 plan item");
    ok(state, command("DeletePlan", { plan: 0 }));

    // Built and then bulldozed, the bulldoze's undo would build it again.
    ok(state, road([4200, 4500], [4500, 4500], "custom:1"));
    const [seg = NONE] = liveSegments(state.roads);
    ok(state, command("BulldozeRoad", { segments: [seg] }));
    // The bulldoze, the build, and the plan's item added and deleted with its plan.
    expect(refused(state, remove("custom:1"))).toBe("Boulevard cannot be deleted while an undo could build a road of it: 4 changes in the undo history name it");
    for (let n = 0; n < 4; n++) ok(state, command("Undo", {}));
    expect(liveSegments(state.roads)).toEqual([]);
    expect(Array.from(state.plans.itemPlan).filter((p) => p >= 0)).toEqual([]);

    ok(state, remove("custom:1"));
    expect(roadTypeById(state.roads, "custom:1")).toBeUndefined();
    expect(refused(state, road([4200, 4500], [4500, 4500], "custom:1"))).toMatch(/custom:1/);
  });

  it("refuses a built-in type and one that does not exist", () => {
    const state = city();
    expect(refused(state, remove("street"))).toBe("A built-in road type cannot be deleted");
    expect(refused(state, remove("custom:1"))).toBe('There is no road type "custom:1"');
    expect(refused(state, remove("custom:01"))).toBe('There is no road type "custom:01"');
  });

  it("never hands a deleted type's id out again", () => {
    const state = city();
    ok(state, create("A", "medium", BOULEVARD));
    ok(state, create("B", "small", NARROW_ONE_WAY));
    ok(state, remove("custom:1"));
    ok(state, create("C", "medium", BOULEVARD));
    expect(roadTypeById(state.roads, "custom:1")).toBeUndefined();
    expect(roadTypeById(state.roads, "custom:2")?.name).toBe("B");
    expect(roadTypeById(state.roads, "custom:3")?.name).toBe("C");
    // The freed row is taken again: its number is what a segment stores.
    expect(roadTypeById(state.roads, "custom:3")?.index).toBe(CUSTOM_TYPE_BASE);
    ok(state, remove("custom:3"));
    ok(state, create("A", "medium", BOULEVARD));
    expect(roadTypeById(state.roads, "custom:4")?.name).toBe("A");
  });
});

describe("a custom highway and ramp", () => {
  /** The diamond interchange, with its highway and ramps of types `highway` and `ramp`. */
  function diamond(highway: string, ramp: string, before: (state: SimState) => void = () => {}): SimState {
    const state = city();
    before(state);
    for (const r of diamondInterchange(5500, 1500)) {
      const type = r.payload.type === "highway" ? highway : r.payload.type === "highwayRamp" ? ramp : r.payload.type;
      ok(state, command("BuildRoad", { ...r.payload, type }));
    }
    return state;
  }

  it("take the highway and ramp flags of their kind", () => {
    const state = city();
    ok(state, create("Parkway", "large", PARKWAY));
    ok(state, create("Slip", "small", SLIP));
    const flags = roadTypeFlags(state.roads);
    const highway = ROAD_TYPES.findIndex((t) => t.id === "highway");
    const ramp = ROAD_TYPES.findIndex((t) => t.id === "highwayRamp");
    for (const [custom, builtIn] of [[CUSTOM_TYPE_BASE, highway], [CUSTOM_TYPE_BASE + 1, ramp]] as const) {
      for (const key of ["split", "oneWay", "ownStreet", "signals", "priority", "merge"] as const) expect(flags[key][custom], key).toBe(flags[key][builtIn]);
    }
  });

  it("make the same junctions and carriageways as the built-in highway and ramp", () => {
    const builtIn = diamond("highway", "highwayRamp");
    const custom = diamond("custom:1", "custom:2", (state) => {
      ok(state, create("Parkway", "large", PARKWAY));
      ok(state, create("Slip", "small", SLIP));
    });
    const a = builtIn.roads;
    const b = custom.roads;
    expect(Array.from(b.segA)).toEqual(Array.from(a.segA));
    expect(Array.from(b.segB)).toEqual(Array.from(a.segB));
    for (let node = 0; node < nodeIdLimit(a); node++) if (isNode(a, node)) expect(junctionTypeOf(b, node), `node ${node}`).toBe(junctionTypeOf(a, node));
    expect(carriagewaysOf(b, roadTypeFlags(b).split)).toEqual(carriagewaysOf(a, roadTypeFlags(a).split));
  });

  it("refuses a street joined to the custom highway's side, as the built-in one does", () => {
    for (const highway of ["highway", "custom:1"]) {
      const state = city();
      ok(state, create("Parkway", "large", PARKWAY));
      ok(state, road([4200, 4500], [4600, 4500], highway));
      expect(refused(state, road([4400, 4500], [4400, 4700], "street"))).toMatch(/highway/i);
    }
  });
});

describe("the type table in a save", () => {
  it("survives save and load with the same hash, full or after a delete", () => {
    const state = city();
    for (let n = 1; n <= CUSTOM_TYPE_MAX; n++) ok(state, create(`Type ${n}`, n % 2 === 0 ? "small" : "medium", n % 2 === 0 ? NARROW_ONE_WAY : BOULEVARD));
    ok(state, road([4200, 4500], [4500, 4500], "custom:7"));
    expect(checkRoadTypeTable(state.roads.types)).toBeNull();
    const back = deserialize(serialize(state)).state;
    expect(back.version).toBe(SNAPSHOT_VERSION);
    expect(back.roads.types).toEqual(state.roads.types);
    expect(hashState(back)).toBe(hashState(state));
    ok(back, remove("custom:4"));
    const again = deserialize(serialize(back)).state;
    expect(hashState(again)).toBe(hashState(back));
    expect(roadTypeById(again.roads, "custom:7")?.name).toBe("Type 7");
  });

  it("refuses a save whose table is malformed or whose road names a type it lacks", () => {
    const state = city();
    ok(state, create("Boulevard", "medium", BOULEVARD));
    ok(state, road([4200, 4500], [4500, 4500], "custom:1"));
    const broken = (edit: (s: SimState) => void) => {
      const copy = deserialize(serialize(state)).state;
      edit(copy);
      return () => deserialize(serialize(copy));
    };
    expect(broken((s) => (s.roads.types = { ...s.roads.types, typeNumberNext: 1 }))).toThrow();
    expect(broken((s) => (s.roads.types = { ...s.roads.types, typeName: [] }))).toThrow();
    expect(broken((s) => s.roads.types.typeSlots.fill(99))).toThrow();
    expect(broken((s) => (s.roads.segType[liveSegments(s.roads)[0] ?? 0] = CUSTOM_TYPE_BASE + 5))).toThrow(/road type/);
  });
});

describe("replay fixture custom-road-types", () => {
  it("replays to its recorded hash", () => {
    const state = expectReplay(fixture);
    expect(roadTypeById(state.roads, "custom:1")).toBeUndefined();
    expect(roadTypeById(state.roads, "custom:2")?.name).toBe("Boulevard");
    const net = state.roads;
    // The street's two halves, upgraded, and the boulevard off their middle.
    expect(liveSegments(net).filter((seg) => net.segType[seg] === CUSTOM_TYPE_BASE + 1)).toHaveLength(3);
  });

  it("matches a city saved and loaded halfway", () => {
    const half = Math.floor(fixture.untilTick / 2);
    const mid = replayFrom(fixtureStart(fixture), fixture.log.filter((e) => e.tick < half), half);
    const loaded = deserialize(serialize(mid)).state;
    const rest = replayFrom(loaded, fixture.log.filter((e) => e.tick >= half), fixture.untilTick);
    expect(hashState(rest)).toBe(fixture.hash);
  });
});
