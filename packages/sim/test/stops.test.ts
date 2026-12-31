// M6-03 (#1057): bus stops in state. A stop is placed on a ground road of
// kind road by `PlaceStop`, removed by `RemoveStop`, follows its road when
// the road is split, upgraded or widened, and goes with it when a command
// removes it or makes it something a stop cannot stand on. The road's undo
// puts the stop back with its id.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BALANCE_STAMP,
  ECONOMY,
  STOPS_BALANCE,
  createBareState,
  createState,
  deserialize,
  draftInterchange,
  draftRoundabout,
  hashState,
  isStop,
  planItems,
  planPlaceStop,
  previewBulldozeRoad,
  previewPlan,
  previewUpgradeRoad,
  serialize,
  step,
  stopCount,
  stopRoadProblem,
  type Command,
  type CommandResult,
  type SimState,
} from "../src/index";
import { LEVEL_BRIDGE, LEVEL_GROUND, LEVEL_TUNNEL, NETWORK_ROAD, addNode, addSegment, isSegment, segmentIdLimit } from "../src/roads/network";
import { roadTypeIndex } from "../src/roads/balance";
import { roadTypeOf } from "../src/roads/types";
import { checkStops, heldStopIds } from "../src/transit/stops";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit, withEnds } from "./seen-ends";
import fixtureJson from "./fixtures/replay/stops.json";
import { expectReplay, type ReplayFixture } from "./replay-helper";

const STREET = roadTypeIndex("street");
const [X, Z] = [4400, 4700];

let seq = 0;
const command = (type: string, payload: unknown, playerId = "p1"): Command => ({ seq: ++seq, playerId, type, payload });

/** Sends a command and steps until it applies: ok, or the reason it was refused or dropped. */
function run(state: SimState, c: Command): CommandResult {
  const result = submit(state, c);
  if (!result.ok) return result;
  let dropped = step(state);
  while (state.pending.length > 0) dropped = step(state);
  const lost = dropped[0];
  return lost ? { ok: false, reason: lost.reason } : result;
}

function ok(state: SimState, c: Command, what = c.type): void {
  expect(run(state, c), what).toEqual({ ok: true });
}

function refused(state: SimState, c: Command): string {
  const result = run(state, c);
  if (result.ok) expect.fail(`${c.type} applied`);
  return result.reason;
}

const city = () => credited(funded(createBareState(2026)));

/** A street from (x0, z0) to (x1, z1). */
function street(state: SimState, x0: number, z0: number, x1: number, z1: number, type = "street"): void {
  ok(state, command("BuildRoad", { from: { x: x0, z: z0 }, to: { x: x1, z: z1 }, type }), `the ${type} from ${x0},${z0}`);
}

/** Places a stop at (x, z) and returns its id. */
function place(state: SimState, x: number, z: number): number {
  const plan = planPlaceStop(state, { x, z });
  if (!plan.ok) expect.fail(plan.reason);
  ok(state, command("PlaceStop", { x, z }));
  expect(isStop(state.stops, plan.plan.id)).toBe(true);
  return plan.plan.id;
}

/** The live segments of `state` of road type kind `kind`. */
function segmentsOfKind(state: SimState, kind: string): number[] {
  const net = state.roads;
  const out: number[] = [];
  for (let s = 0; s < segmentIdLimit(net); s++) if (isSegment(net, s) && roadTypeOf(net, net.segType[s] ?? 0)?.kind === kind) out.push(s);
  return out;
}

/** A plan built from a tool's draft items, as the roundabout and interchange tools build. */
function buildItems(state: SimState, items: unknown[]): number[] {
  ok(state, command("CreatePlan", { name: "Tool" }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("AddPlanItems", { plan, items }));
  const ids = planItems(state.plans, plan);
  const preview = previewPlan(state, plan, ids);
  if (!preview.ok) expect.fail(preview.reason);
  ok(state, command("BuildPlan", { plan, items: ids }));
  return preview.stops;
}

describe("PlaceStop (#1057)", () => {
  it("snaps to the nearest street within reach, charges its price and stands on the centre line", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    const before = state.budget.treasury;
    const id = place(state, X + 10, Z + 6);
    expect(id).toBe(0);
    expect(state.stops.x[id]).toBeCloseTo(X + 10, 6);
    expect(state.stops.z[id]).toBeCloseTo(Z, 6);
    // 310 m from node A, in eighths.
    expect(state.stops.along[id]).toBe(310 * 8);
    expect(state.stops.placed[id]).toBe(state.tick - 1);
    expect(before - state.budget.treasury).toBe(ECONOMY.stops.price);
    expect(state.logSpent.at(-1)).toBe(ECONOMY.stops.price);
    expect(stopCount(state.stops)).toBe(1);
  });

  it("refuses with no road in reach, near another stop, and when the treasury cannot pay", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    expect(refused(state, command("PlaceStop", { x: X, z: Z + STOPS_BALANCE.snapMetres + 1 }))).toMatch(/none in reach/);
    place(state, X, Z);
    expect(refused(state, command("PlaceStop", { x: X + STOPS_BALANCE.spacingMetres - 1, z: Z }))).toMatch(/Another stop stands within/);
    place(state, X + STOPS_BALANCE.spacingMetres + 1, Z);
    expect(refused(state, command("PlaceStop", { x: "east", z: Z }))).toMatch(/must be numbers/);
    // Down to the overdraft: nothing left to spend.
    funded(state, -ECONOMY.overdraft);
    expect(refused(state, command("PlaceStop", { x: X - 250, z: Z }))).toMatch(/available/);
  });

  it("refuses a highway, a ramp, a tunnel and an outside connection's road, and stands on a street beside one", () => {
    const state = city();
    // Flat ground for a highway, as the interchange tests use.
    const [hx, hz] = [5500, 1500];
    street(state, hx - 900, hz, hx + 900, hz, "highway");
    expect(refused(state, command("PlaceStop", { x: hx, z: hz + 5 }))).toMatch(/highway/);
    // A street 30 m off the highway's centre line: from 20 m off, both are in reach, and the stop stands on the nearer street.
    street(state, hx - 300, hz + 30, hx + 300, hz + 30);
    const beside = place(state, hx, hz + 20);
    expect(state.stops.z[beside]).toBe(hz + 30);
    // A street climbing to an elevated road, and one going into a tunnel.
    ok(state, command("BuildRoad", { from: { x: X - 400, z: Z + 1000 }, to: { x: X, z: Z + 1000 }, type: "street", level: "ground", toLevel: "elevated1" }));
    const net0 = state.roads;
    const ramp = [...Array(segmentIdLimit(net0)).keys()].find((s) => isSegment(net0, s) && net0.segLevelA[s] !== net0.segLevelB[s]) ?? -1;
    const mid = (s: number) => ({ x: ((net0.nodeX[net0.segA[s] ?? 0] ?? 0) + (net0.nodeX[net0.segB[s] ?? 0] ?? 0)) / 2, z: ((net0.nodeZ[net0.segA[s] ?? 0] ?? 0) + (net0.nodeZ[net0.segB[s] ?? 0] ?? 0)) / 2 });
    expect(refused(state, command("PlaceStop", mid(ramp)))).toMatch(/ramp/);
    const raised = [...Array(segmentIdLimit(net0)).keys()].find((s) => isSegment(net0, s) && net0.segLevelA[s] === net0.segLevelB[s] && net0.segLevelA[s] !== LEVEL_GROUND) ?? -1;
    if (raised >= 0) expect(refused(state, command("PlaceStop", mid(raised)))).toMatch(/elevated/);
    ok(state, command("BuildRoad", { from: { x: X - 400, z: Z + 1500 }, to: { x: X, z: Z + 1500 }, type: "street", level: "ground", toLevel: "tunnel" }));
    ok(state, command("BuildRoad", { from: { x: X, z: Z + 1500 }, to: { x: X + 400, z: Z + 1500 }, type: "street", level: "tunnel", toLevel: "tunnel" }));
    expect(refused(state, command("PlaceStop", { x: X + 200, z: Z + 1500 }))).toMatch(/tunnel/);
    const connected = createState(2026);
    const node = connected.connections[0] ?? 0;
    const net = connected.roads;
    expect(refused(connected, command("PlaceStop", { x: net.nodeX[node] ?? 0, z: net.nodeZ[node] ?? 0 }))).toMatch(/outside connection/);
  });

  it("refuses a roundabout's ring and a bridge", () => {
    const state = city();
    for (const [dx, dz] of [[200, 0], [0, -200], [-200, 0], [0, 200]] as const) street(state, X, Z, X + dx, Z + dz);
    const d = draftRoundabout(state, X, Z);
    if (!d.ok) expect.fail(d.reason);
    buildItems(state, d.items);
    const ring = segmentsOfKind(state, "roundabout")[0] ?? -1;
    expect(stopRoadProblem(state.roads, ring)).toMatch(/roundabout/);
    // No water near, so the bridge is a segment set by hand.
    const net = createBareState(1).roads;
    const a = addNode(net, 0, 0, 0);
    const b = addNode(net, 100, 0, 0);
    const bridge = addSegment(net, a, b, { type: STREET, level: LEVEL_BRIDGE });
    expect(stopRoadProblem(net, bridge)).toMatch(/bridge/);
    const ground = addSegment(net, a, addNode(net, 0, 100, 0), { type: STREET, level: LEVEL_GROUND });
    expect(stopRoadProblem(net, ground)).toBeNull();
    const tunnel = addSegment(net, b, addNode(net, 200, 0, 0), { type: STREET, level: LEVEL_TUNNEL });
    expect(stopRoadProblem(net, tunnel)).toMatch(/tunnel/);
    expect(net.segNetwork[ground]).toBe(NETWORK_ROAD);
  });
});

describe("RemoveStop (#1057)", () => {
  it("removes a stop for nothing back, and the next stop takes its id", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    const a = place(state, X - 200, Z);
    const b = place(state, X + 200, Z);
    expect([a, b]).toEqual([0, 1]);
    const before = state.budget.treasury;
    ok(state, command("RemoveStop", { stop: a }));
    expect(state.budget.treasury).toBe(before);
    expect(isStop(state.stops, a)).toBe(false);
    expect(refused(state, command("RemoveStop", { stop: a }))).toMatch(/gone/);
    expect(place(state, X, Z)).toBe(0);
  });
});

describe("a stop follows its road (#1057)", () => {
  it("moves onto the piece of a street another street splits, at the same place", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    const id = place(state, X + 100, Z);
    const [x, z] = [state.stops.x[id], state.stops.z[id]];
    const old = state.stops.seg[id];
    street(state, X, Z - 200, X, Z + 200);
    expect(isSegment(state.roads, old ?? -1)).toBe(true);
    expect(isStop(state.stops, id)).toBe(true);
    const seg = state.stops.seg[id] ?? -1;
    expect([state.stops.x[id], state.stops.z[id]]).toEqual([x, z]);
    // On the eastern piece now, 100 m from the crossing, whichever end is its node A.
    const net = state.roads;
    const fromA = Math.abs((net.nodeX[net.segA[seg] ?? 0] ?? 0) - (X + 100));
    expect(state.stops.along[id]).toBe(fromA * 8);
    expect(checkStops(state.stops, state.roads, heldStopIds(state))).toBeNull();
  });

  it("stays on a street upgraded inside its class and widened to an avenue", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    const id = place(state, X + 50, Z);
    const seg = state.stops.seg[id] ?? -1;
    ok(state, command("UpgradeRoad", { segments: [seg], type: "oneWay" }));
    expect(isStop(state.stops, id)).toBe(true);
    expect(state.stops.seg[id]).toBe(seg);
    ok(state, command("UpgradeRoad", { segments: [seg], type: "avenue" }));
    expect(isStop(state.stops, id)).toBe(true);
    expect(state.stops.seg[id]).toBe(seg);
    expect(state.stops.along[id]).toBe(350 * 8);
  });

  it("goes with a bulldozed street, counted on the tag, and comes back with the undo under its id", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    street(state, X - 300, Z + 300, X + 300, Z + 300);
    const id = place(state, X, Z);
    const other = place(state, X, Z + 300);
    const seg = state.stops.seg[id] ?? -1;
    const tag = previewBulldozeRoad(state, withEnds(state.roads, { segments: [seg] }));
    if (!tag.ok) expect.fail(tag.reason);
    expect(tag.stops).toEqual([id]);
    const before = hashState(state);
    ok(state, command("BulldozeRoad", { segments: [seg] }));
    expect(isStop(state.stops, id)).toBe(false);
    expect(isStop(state.stops, other)).toBe(true);
    expect(state.undo.at(-1)?.stops?.map((r) => r.id)).toEqual([id]);
    // The id is held while the undo record keeps it: a new stop takes the next one.
    expect(heldStopIds(state)).toEqual(new Set([id]));
    const fresh = place(state, X + 200, Z + 300);
    expect(fresh).not.toBe(id);
    ok(state, command("RemoveStop", { stop: fresh }));
    // The save holds the record and the held id.
    const loaded = deserialize(serialize(state)).state;
    expect(hashState(loaded)).toBe(hashState(state));
    ok(state, command("Undo", {}));
    expect(isStop(state.stops, id)).toBe(true);
    expect(state.stops.seg[id]).toBe(seg);
    expect(heldStopIds(state).size).toBe(0);
    // Roads and stops are as before; the log, the money and the tick moved on.
    expect(hashState(state)).not.toBe(before);
    expect(checkStops(state.stops, state.roads, heldStopIds(state))).toBeNull();
  });

  it("goes when its street is upgraded to a highway, counted on the tag", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    const id = place(state, X, Z);
    const seg = state.stops.seg[id] ?? -1;
    const tag = previewUpgradeRoad(state, withEnds(state.roads, { segments: [seg], type: "highway" }));
    if (!tag.ok) expect.fail(tag.reason);
    expect(tag.stops).toEqual([id]);
    ok(state, command("UpgradeRoad", { segments: [seg], type: "highway" }));
    expect(isStop(state.stops, id)).toBe(false);
    ok(state, command("Undo", {}));
    expect(isStop(state.stops, id)).toBe(true);
  });

  it("goes when a roundabout replaces the junction it stands by, and the plan's preview counts it", () => {
    const state = city();
    for (const [dx, dz] of [[200, 0], [0, -200], [-200, 0], [0, 200]] as const) street(state, X, Z, X + dx, Z + dz);
    const near = place(state, X + 10, Z);
    const far = place(state, X + 180, Z);
    const d = draftRoundabout(state, X, Z);
    if (!d.ok) expect.fail(d.reason);
    expect(buildItems(state, d.items)).toEqual([near]);
    expect(isStop(state.stops, near)).toBe(false);
    expect(isStop(state.stops, far)).toBe(true);
  });

  // An interchange leaves the road it crosses where it is: its ramps join the road, which splits there, so a stop beside a ramp's end follows the piece it is on.
  it("follows its street when an interchange's ramps join it, and goes nowhere", () => {
    const state = city();
    const [x, z] = [5500, 1500];
    const roads = [
      { from: { x: x - 900, z }, to: { x: x - 500, z }, type: "highway", level: "ground", toLevel: "elevated1" },
      { from: { x: x - 500, z }, to: { x: x + 500, z }, type: "highway", level: "elevated1", toLevel: "elevated1" },
      { from: { x: x + 500, z }, to: { x: x + 900, z }, type: "highway", level: "elevated1", toLevel: "ground" },
      { from: { x, z: z - 900 }, to: { x, z: z + 900 }, type: "street" },
    ];
    for (const payload of roads) ok(state, command("BuildRoad", payload));
    const under = place(state, x, z + 5);
    const beside = place(state, x, z + 190);
    const seg = state.stops.seg[beside];
    const d = draftInterchange(state, x, z);
    if (!d.ok) expect.fail(d.reason);
    expect(buildItems(state, d.items)).toEqual([]);
    expect(isStop(state.stops, under)).toBe(true);
    expect(isStop(state.stops, beside)).toBe(true);
    // The ramps meet the street 200 m from the crossing: the stop 10 m short of that is on a new piece.
    expect(state.stops.seg[beside]).not.toBe(seg);
    expect(checkStops(state.stops, state.roads, heldStopIds(state))).toBeNull();
  });
});

describe("what the review asked for (#1057)", () => {
  it("goes with a bulldozed street it stood at the end of, and does not move onto another arm of the junction", () => {
    const state = city();
    street(state, X, Z, X + 300, Z);
    street(state, X, Z, X, Z + 300);
    // Past the east street's end: it snaps onto the junction node itself.
    const id = place(state, X - 5, Z - 5);
    expect([state.stops.x[id], state.stops.z[id]]).toEqual([X, Z]);
    const seg = state.stops.seg[id] ?? -1;
    ok(state, command("BulldozeRoad", { segments: [seg] }));
    expect(isStop(state.stops, id)).toBe(false);
  });

  it("keeps the ground of a stop an undo would put back: no new stop within the spacing", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    street(state, X - 300, Z + 60, X + 300, Z + 60);
    const id = place(state, X, Z);
    ok(state, command("BulldozeRoad", { segments: [state.stops.seg[id] ?? -1] }));
    expect(refused(state, command("PlaceStop", { x: X, z: Z + 60 }))).toMatch(/Another stop/);
    ok(state, command("Undo", {}));
    expect(isStop(state.stops, id)).toBe(true);
  });

  it("refuses a save whose stop stands on a highway, or whose undo keeps a stop on no segment", () => {
    const state = city();
    street(state, 5500 - 900, 1500, 5500 + 900, 1500, "highway");
    const highway = [...Array(segmentIdLimit(state.roads)).keys()].find((s) => isSegment(state.roads, s)) ?? -1;
    state.stops = { seg: Int32Array.from([highway]), along: Int32Array.from([0]), x: Float64Array.from([5500]), z: Float64Array.from([1500]), flags: Uint8Array.from([1]), placed: new Float64Array(1), building: Int32Array.from([-1]) };
    expect(() => deserialize(serialize(state))).toThrow(/bus stops/);
    const other = city();
    street(other, X - 300, Z, X + 300, Z);
    const record = other.undo.at(-1);
    if (!record) expect.fail("no record");
    other.undo = [{ ...record, stops: [{ id: 0, seg: -1, along: 0, x: X, z: Z, placed: 0 }] }];
    expect(() => deserialize(serialize(other))).toThrow(/undo/);
  });
});

describe("stops in a save (#1057)", () => {
  it("round-trips and hashes the stops", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    place(state, X, Z);
    const loaded = deserialize(serialize(state)).state;
    expect(loaded.stops).toEqual(state.stops);
    expect(hashState(loaded)).toBe(hashState(state));
    const moved = { ...state, stops: { ...state.stops, x: Float64Array.from([X + 1]) } };
    expect(hashState(moved)).not.toBe(hashState(state));
  });

  it("refuses a save whose stop stands on no segment", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    place(state, X, Z);
    state.stops = { ...state.stops, seg: Int32Array.from([999]) };
    expect(() => deserialize(serialize(state))).toThrow(/bus stops/);
  });
});

const FIXTURE_TREASURY = 50_000_000;

/** The fixture's session: two streets cross, three stops go up, the cross street is bulldozed under one of them and the bulldoze undone. */
function playSession(): SimState {
  seq = 0;
  const state = funded(createState(2026), FIXTURE_TREASURY);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  street(state, X - 300, Z, X + 300, Z);
  street(state, X, Z - 300, X, Z + 300);
  at(5);
  place(state, X - 150, Z);
  place(state, X + 150, Z);
  place(state, X, Z + 150);
  at(10);
  ok(state, command("BulldozeRoad", withEnds(state.roads, { segments: [state.stops.seg[2] ?? -1] })));
  at(15);
  ok(state, command("Undo", {}));
  at(20);
  return state;
}

/** Records the fixture again: `WRITE_STOPS_FIXTURE=1 pnpm exec vitest run test/stops.test.ts`. */
function writeFixture(): void {
  const state = playSession();
  const out: ReplayFixture = {
    description: "Bus stops on seed 2026 (M6-03, #1057). p1 builds two crossing streets, places three stops, bulldozes the stretch of the cross street under the third, which goes with it, and undoes the bulldoze, which puts the stop back under its id.",
    seed: 2026,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
    treasury: FIXTURE_TREASURY,
  };
  writeFileSync(new URL("./fixtures/replay/stops.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

const fixture = fixtureJson as ReplayFixture;

describe("replay fixture stops (#1057)", () => {
  if (process.env["WRITE_STOPS_FIXTURE"] === "1") it("writes the fixture", writeFixture);

  it("replays to its recorded hash, with the third stop back under its id", () => {
    const state = expectReplay(fixture);
    expect(stopCount(state.stops)).toBe(3);
    expect(isStop(state.stops, 2)).toBe(true);
    expect(state.log.map((e) => e.type)).toContain("Undo");
  });

  it("matches the session played live", () => {
    expect(hashState(playSession())).toBe(fixture.hash);
  });
});
