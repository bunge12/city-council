// The roundabout generator (M5.6-16, #827): it reads the ground junction
// nearest a point and drafts a ring with each road cut back to it, as plan
// items that plan mode accepts. These tests draw the roads, draft, and build
// the draft as a plan.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BALANCE_STAMP,
  INTERCHANGE_BALANCE,
  NO_JUNCTION,
  createState,
  fundCity,
  createBareState,
  deserialize,
  draftRoundabout,
  hashState,
  planItems,
  previewPlan,
  serialize,
  step,
  type Command,
  type CommandResult,
  type RoundaboutDraft,
  type RoundaboutOptions,
  type SimState,
} from "../src/index";
import { junctionTypeOf } from "../src/roads/junctions";
import { NONE, isNode, isSegment, nodeIdLimit, segmentIdLimit, segmentsAt, type RoadNetwork } from "../src/roads/network";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import { roadTypeOf } from "../src/roads/types";
import { nextInt } from "../src/rng";
import { buildingCount } from "../src/buildings/buildings";
import { GATE, commuteTown } from "./commute-town";
import fixtureJson from "./fixtures/replay/roundabout.json";
import { expectReplay, type ReplayFixture } from "./replay-helper";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";

/** Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000). */
const [X, Z] = [4400, 4700];
const { minRadius: SMALLEST, maxRadius: LARGEST } = INTERCHANGE_BALANCE.roundabout;

let seq = 0;
const command = (type: string, payload: unknown, playerId = "p1"): Command => ({ seq: ++seq, playerId, type, payload });

function run(state: SimState, c: Command): CommandResult {
  const result = submit(state, c);
  if (!result.ok) return result;
  step(state);
  while (state.pending.length > 0) step(state);
  return result;
}

function ok(state: SimState, c: Command, what = c.type): void {
  expect(run(state, c), what).toEqual({ ok: true });
}

const city = () => credited(funded(createBareState(2026)));

type Pt = { x: number; z: number };

/** Roads out from (X, Z), one per entry: its direction in degrees counter-clockwise from east seen from above, its type, and whether it is drawn toward the junction. */
interface ArmSpec {
  deg: number;
  type?: string;
  inward?: boolean;
  length?: number;
}

const toward = (deg: number, length: number): Pt => {
  const rad = (deg * Math.PI) / 180;
  return { x: Math.round(X + length * Math.cos(rad)), z: Math.round(Z - length * Math.sin(rad)) };
};

/** A junction at (X, Z) of the arms given, built with BuildRoad. */
function junction(arms: readonly ArmSpec[], state: SimState = city()): SimState {
  for (const { deg, type = "street", inward = false, length = 200 } of arms) {
    const end = toward(deg, length);
    const [from, to] = inward ? [end, { x: X, z: Z }] : [{ x: X, z: Z }, end];
    ok(state, command("BuildRoad", { from, to, type }), `the ${type} at ${deg} degrees`);
  }
  return state;
}

function nodeNear(net: RoadNetwork, x: number, z: number, within = 1): number {
  let best = NONE;
  let bestD = within;
  for (let n = 0; n < nodeIdLimit(net); n++) {
    if (!isNode(net, n)) continue;
    const d = Math.hypot((net.nodeX[n] ?? 0) - x, (net.nodeZ[n] ?? 0) - z);
    if (d < bestD) [best, bestD] = [n, d];
  }
  return best;
}

function draft(state: SimState, options: RoundaboutOptions = {}, x = X, z = Z): RoundaboutDraft {
  const result = draftRoundabout(state, x, z, options);
  if (!result.ok) expect.fail(result.reason);
  return result;
}

/** Adds `d`'s items to a new plan, checks the preview's price, builds it, and checks it was built at that price. */
function buildDraft(state: SimState, d: RoundaboutDraft, exact = true): { cost: number; clears: number } {
  ok(state, command("CreatePlan", { name: "Roundabout" }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("AddPlanItems", { plan, items: d.items }));
  const items = planItems(state.plans, plan);
  const preview = previewPlan(state, plan, items);
  if (!preview.ok) expect.fail(preview.reason);
  expect(preview.items.map((i) => i.reason)).toEqual(d.items.map(() => null));
  const before = state.budget.treasury;
  ok(state, command("BuildPlan", { plan, items }));
  // A city that runs on charges by the day too, so only a bare one is down by the price alone.
  if (exact) expect(before - state.budget.treasury).toBe(preview.netCost);
  return { cost: preview.netCost, clears: preview.eminentDomain.buildings.length };
}

/** The live ring segments of `net`. */
function ringSegments(net: RoadNetwork): number[] {
  const out: number[] = [];
  for (let s = 0; s < segmentIdLimit(net); s++) if (isSegment(net, s) && roadTypeOf(net, net.segType[s] ?? 0)?.kind === "roundabout") out.push(s);
  return out;
}

/** The far end of each arm: the node at `length` along it. */
const armEnds = (net: RoadNetwork, arms: readonly ArmSpec[]) => arms.map((a) => nodeNear(net, toward(a.deg, a.length ?? 200).x, toward(a.deg, a.length ?? 200).z));

/** Checks the built ring: a closed loop round (X, Z) at the draft's radius, each arm on a roundabout junction, the old junction gone. */
function expectRing(state: SimState, d: RoundaboutDraft, arms: number): void {
  const net = state.roads;
  const ring = ringSegments(net);
  expect(ring.length).toBe(d.names.filter((n) => n === "ring").length);
  // Every piece runs counter-clockwise seen from above (x east, z south): from A to B it turns the positive way about the centre in x east, y north.
  for (const s of ring) {
    const [a, b] = [net.segA[s] ?? 0, net.segB[s] ?? 0];
    const ax = (net.nodeX[a] ?? 0) - X;
    const ay = Z - (net.nodeZ[a] ?? 0);
    const bx = (net.nodeX[b] ?? 0) - X;
    const by = Z - (net.nodeZ[b] ?? 0);
    expect(ax * by - ay * bx, `ring piece ${s}`).toBeGreaterThan(0);
  }
  for (const s of ring) {
    for (const n of [net.segA[s] ?? 0, net.segB[s] ?? 0]) {
      expect(Math.hypot((net.nodeX[n] ?? 0) - X, (net.nodeZ[n] ?? 0) - Z)).toBeCloseTo(d.radius, 0);
    }
  }
  const junctions = new Set<number>();
  for (const s of ring) for (const n of [net.segA[s] ?? 0, net.segB[s] ?? 0]) if (segmentsAt(net, n).length === 3) junctions.add(n);
  expect(junctions.size).toBe(arms);
  for (const n of junctions) expect(junctionTypeOf(net, n)).toBe("roundabout");
  expect(nodeNear(net, X, Z)).toBe(NONE);
}

/** Whether every turn from one arm's end to another's routes, the ring taken counter-clockwise. */
function everyTurn(state: SimState, ends: readonly number[], oneWayIn: readonly number[] = [], oneWayOut: readonly number[] = []): void {
  const graph = routingGraphOf(state.roads);
  for (const from of ends) {
    for (const to of ends) {
      if (from === to || oneWayOut.includes(from) || oneWayIn.includes(to)) continue;
      expect(findRoute(graph, from, to).ok, `from ${from} to ${to}`).toBe(true);
    }
  }
}

const T: ArmSpec[] = [{ deg: 0 }, { deg: 90 }, { deg: 180 }];
const FOUR: ArmSpec[] = [{ deg: 0 }, { deg: 90 }, { deg: 180 }, { deg: 270 }];
const FIVE: ArmSpec[] = [{ deg: 0 }, { deg: 72 }, { deg: 144 }, { deg: 216 }, { deg: 288 }];

describe("a roundabout drafted at a ground junction", () => {
  it.each([
    ["a T", T, 3],
    ["a four-way", FOUR, 4],
    ["a five-way", FIVE, 5],
  ] as const)("builds at %s of streets at the price previewPlan gave, and every turn routes", (_, arms, n) => {
    const state = junction(arms);
    const d = draft(state);
    expect(d).toMatchObject({ arms: n, lanes: 1, type: "roundabout1", largest: LARGEST });
    expect(d.radius).toBe(d.smallest);
    expect(d.radius).toBeGreaterThanOrEqual(SMALLEST);
    expect(d.names.filter((k) => k === "cut")).toHaveLength(n);
    buildDraft(state, d);
    expectRing(state, d, n);
    everyTurn(state, armEnds(state.roads, arms));
  });

  it("takes the smallest ring at a T and a four-way of streets at right angles, and a larger one where five meet", () => {
    expect(draft(junction(T)).radius).toBe(SMALLEST);
    expect(draft(junction(FOUR)).radius).toBe(SMALLEST);
    expect(draft(junction(FIVE)).radius).toBeGreaterThan(SMALLEST);
  });

  it("gives the ring two lanes with an avenue among the roads, and three with a large avenue", () => {
    const avenue = junction([{ deg: 0, type: "avenue" }, { deg: 90 }, { deg: 180, type: "avenue" }, { deg: 270 }]);
    const d = draft(avenue);
    expect(d).toMatchObject({ lanes: 2, type: "roundabout2" });
    buildDraft(avenue, d);
    expectRing(avenue, d, 4);
    const large = junction([{ deg: 0, type: "largeAvenue" }, { deg: 90 }, { deg: 180, type: "largeAvenue" }]);
    expect(draft(large)).toMatchObject({ lanes: 3, type: "roundabout3" });
    // A 3-lane one-way is small, but its three lanes one way take a three-lane ring.
    expect(draft(junction([{ deg: 0, type: "oneWay3", inward: true }, { deg: 90 }, { deg: 180 }]))).toMatchObject({ lanes: 3 });
    // The lanes are an option.
    expect(draft(large, { lanes: 1 })).toMatchObject({ lanes: 1, type: "roundabout1" });
  });

  it("joins a one-way road to the ring in its own direction", () => {
    const arms: ArmSpec[] = [{ deg: 0, type: "oneWay", inward: true }, { deg: 90 }, { deg: 180, type: "oneWay" }, { deg: 270 }];
    const state = junction(arms);
    const d = draft(state);
    buildDraft(state, d);
    expectRing(state, d, 4);
    const ends = armEnds(state.roads, arms);
    // The east one-way only comes in, and the west one only goes out.
    everyTurn(state, ends, [ends[0] as number], [ends[2] as number]);
    const graph = routingGraphOf(state.roads);
    expect(findRoute(graph, ends[1] as number, ends[0] as number).ok).toBe(false);
  });
});

describe("roads that reach the junction in several pieces", () => {
  /** A street from (X, Z) east through each distance in `joints`, drawn one stroke a piece, out to 200 m. */
  const eastInPieces = (state: SimState, joints: readonly number[]): void => {
    const at = [0, ...joints, 200];
    for (let i = 0; i + 1 < at.length; i++) ok(state, command("BuildRoad", { from: { x: X + (at[i] as number), z: Z }, to: { x: X + (at[i + 1] as number), z: Z }, type: "street" }));
  };

  it("takes the pieces inside the ring whole and cuts back the one the ring crosses", () => {
    const state = junction([{ deg: 90 }, { deg: 180 }, { deg: 270 }]);
    eastInPieces(state, [12, 24]);
    const d = draft(state);
    // The ring cuts the piece past 24 m and leaves at least minLength of it cut off: the smallest ring is 34 m.
    expect(d.radius).toBe(34);
    const removals = d.items.filter((i) => i.kind === "removeRoad");
    expect(removals).toHaveLength(6);
    expect(removals.filter((i) => i.kind === "removeRoad" && i.section === undefined)).toHaveLength(2);
    buildDraft(state, d);
    expectRing(state, d, 4);
    for (const x of [12, 24]) expect(nodeNear(state.roads, X + x, Z)).toBe(NONE);
    everyTurn(state, armEnds(state.roads, FOUR));
  });

  it("cuts the first piece where it runs on past the ring", () => {
    const state = junction([{ deg: 90 }, { deg: 180 }, { deg: 270 }]);
    eastInPieces(state, [40]);
    const d = draft(state);
    expect(d.radius).toBe(SMALLEST);
    buildDraft(state, d);
    expectRing(state, d, 4);
    expect(nodeNear(state.roads, X + 40, Z)).not.toBe(NONE);
  });

  it("refuses where another junction is inside the ring, and where a road in pieces ends inside it", () => {
    const near = junction([{ deg: 90 }, { deg: 180 }, { deg: 270 }]);
    eastInPieces(near, [15]);
    ok(near, command("BuildRoad", { from: { x: X + 15, z: Z - 100 }, to: { x: X + 15, z: Z + 100 }, type: "street" }));
    expect(draftRoundabout(near, X, Z)).toEqual({ ok: false, reason: "No ring fits this junction. Another junction is too close to this one for a ring of 13.1 m: the ring would cover it or leave less than 10 m of road before it" });
    const short = junction([{ deg: 90 }, { deg: 180 }, { deg: 270 }]);
    ok(short, command("BuildRoad", { from: { x: X, z: Z }, to: { x: X + 12, z: Z }, type: "street" }));
    ok(short, command("BuildRoad", { from: { x: X + 12, z: Z }, to: { x: X + 30, z: Z }, type: "street" }));
    const result = draftRoundabout(short, X, Z);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/^No ring fits this junction. A street at the junction ends/);
  });
});

describe("a ring the sim would refuse", () => {
  it("steps out to the next radius it would build", () => {
    // Four roads off square: the first ring that fits on paper comes out under minLength once the sim snaps it, and a slightly larger one builds.
    const state = city();
    for (const [to, type] of [[{ x: 4519, z: 4681 }, "avenue"], [{ x: 4431, z: 4816 }, "avenue"], [{ x: 4281, z: 4716 }, "street"], [{ x: 4372, z: 4583 }, "street"]] as const) {
      ok(state, command("BuildRoad", { from: { x: X, z: Z }, to, type }));
    }
    const d = draft(state);
    expect(d.radius).toBe(14);
    expect(d.smallest).toBe(14);
    expect(draftRoundabout(state, X, Z, { radius: 13.7 })).toEqual({ ok: false, reason: "This junction needs a ring of at least 14 m" });
    buildDraft(state, d);
    expectRing(state, d, 4);
  });

  it("refuses where another road reaches in past the ring, rather than cross it", () => {
    // A street off toward the north-east, not joined to the junction, ends inside the smallest ring.
    const state = junction(FOUR);
    ok(state, command("BuildRoad", { from: { x: X + 9, z: Z - 9 }, to: { x: X + 60, z: Z - 60 }, type: "street" }));
    expect(draftRoundabout(state, X, Z)).toEqual({ ok: false, reason: "No ring fits this junction. A street that does not meet this junction comes within 13.1 m of it: a ring here would cross it" });
  });
});

describe("what a roundabout refuses", () => {
  it("finds the junction near the point though a road's end or a joint is nearer", () => {
    // A street ending 30 m east of the junction, from the north, and the junction 35 m west of the point.
    const state = junction(FOUR);
    ok(state, command("BuildRoad", { from: { x: X + 65, z: Z - 100 }, to: { x: X + 65, z: Z - 30 }, type: "street" }));
    expect(draft(state, {}, X + 35, Z - 10).node).toBe(nodeNear(state.roads, X, Z));
  });

  it("says there is no junction where no road is near", () => {
    expect(draftRoundabout(junction(FOUR), X + 1000, Z)).toEqual({ ok: false, reason: NO_JUNCTION });
  });

  it("takes a highway ramp or a highway that ends at the junction as an arm, in its own direction", () => {
    // A ramp coming off a highway to end at a T of streets, as at a motorway exit in Europe, and a highway ending there.
    for (const type of ["highwayRamp", "highwayOneWay", "highway"]) {
      const arms: ArmSpec[] = [...T, { deg: 270, type, inward: true }];
      const state = junction(arms);
      const d = draft(state);
      // The ring's lanes follow the widest road: three for a highway, one for a ramp.
      expect(d.lanes, type).toBe(type === "highway" ? 3 : type === "highwayOneWay" ? 2 : 1);
      buildDraft(state, d);
      expectRing(state, d, 4);
      const ends = armEnds(state.roads, arms);
      const oneWay = type === "highway" ? [] : [ends[3] as number];
      everyTurn(state, ends, oneWay);
    }
  });

  it("refuses an arm that runs on through a joint into another kind of road before it clears the ring", () => {
    // A street ending 30 m out on a ramp's end: the ring would cut the street, and the ramp would be its arm.
    const state = junction([{ deg: 0 }, { deg: 90 }, { deg: 180 }, { deg: 270, length: 30 }]);
    ok(state, command("BuildRoad", { from: toward(270, 230), to: toward(270, 30), type: "highwayRamp" }));
    expect(draftRoundabout(state, X, Z, { radius: 30 })).toEqual({ ok: false, reason: "A street at the junction turns into another kind of road too close to it for a ring of 30 m" });
  });

  it("refuses a junction of two roads and one of six, each with its reason", () => {
    const two = junction([{ deg: 0 }, { deg: 90 }]);
    expect(draftRoundabout(two, X, Z)).toEqual({ ok: false, reason: "A roundabout replaces a junction of three to five roads: 2 roads meet here" });
    const six = junction([0, 60, 120, 180, 240, 300].map((deg) => ({ deg })));
    expect(draftRoundabout(six, X, Z)).toEqual({ ok: false, reason: "A roundabout replaces a junction of three to five roads: 6 roads meet here" });
  });

  it("refuses a junction on a raised road", () => {
    // Four streets meeting at elevated level 1, each climbing from the ground 120 m out.
    const raised = city();
    for (const deg of [0, 90, 180, 270]) {
      ok(raised, command("BuildRoad", { from: toward(deg, 220), to: toward(deg, 100), type: "street", level: "ground", toLevel: "elevated1" }));
      ok(raised, command("BuildRoad", { from: toward(deg, 100), to: { x: X, z: Z }, type: "street", level: "elevated1" }));
    }
    expect(draftRoundabout(raised, X, Z)).toEqual({ ok: false, reason: "A roundabout stays on the ground: this junction is raised or lowered" });
  });

  it("refuses a roundabout on a ring, and options out of range", () => {
    const state = junction(FOUR);
    expect(draftRoundabout(state, X, Z, { lanes: 4 })).toEqual({ ok: false, reason: "A ring has 1 to 3 lanes" });
    expect(draftRoundabout(state, X, Z, { radius: LARGEST + 1 })).toEqual({ ok: false, reason: `A ring's radius is ${SMALLEST} to ${LARGEST} m` });
    const five = junction(FIVE);
    const smallest = draft(five).smallest;
    expect(draftRoundabout(five, X, Z, { radius: SMALLEST })).toEqual({ ok: false, reason: `This junction needs a ring of at least ${smallest} m` });
    const d = draft(state);
    buildDraft(state, d);
    const net = state.roads;
    const arm = [...new Set(ringSegments(net).flatMap((s) => [net.segA[s] ?? 0, net.segB[s] ?? 0]))].find((n) => segmentsAt(net, n).length === 3) ?? NONE;
    expect(draftRoundabout(state, net.nodeX[arm] ?? 0, net.nodeZ[arm] ?? 0)).toEqual({ ok: false, reason: "This junction is on a roundabout already" });
  });

  it("refuses where a road ends before it reaches past the ring", () => {
    const state = junction([{ deg: 0 }, { deg: 90, length: 20 }, { deg: 180 }]);
    const result = draftRoundabout(state, X, Z);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("No ring fits this junction. A street at the junction ends too soon for a ring: a ring of 13.1 m leaves less than 10 m of it");
  });
});

describe("a roundabout's size", () => {
  it("builds at the smallest and the largest radius, the larger costing more", () => {
    const small = junction(FOUR);
    const a = buildDraft(small, draft(small, { radius: SMALLEST }));
    expectRing(small, draft(junction(FOUR), { radius: SMALLEST }), 4);
    const large = junction(FOUR);
    const d = draft(large, { radius: LARGEST });
    expect(d.radius).toBe(LARGEST);
    const b = buildDraft(large, d);
    expectRing(large, d, 4);
    expect(b.cost).toBeGreaterThan(a.cost);
  });

  it("counts and prices the buildings the ring covers", { timeout: 120_000 }, () => {
    const town = commuteTown(1);
    const net = town.roads;
    // A junction inside the homes' grid, with houses on every corner.
    const node = nodeNear(net, GATE.x, GATE.z + 3 * 96);
    expect(segmentsAt(net, node).length).toBe(4);
    const [x, z] = [net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0];
    const small = previewOf(town, draft(town, { radius: SMALLEST }, x, z));
    const large = previewOf(town, draft(town, { radius: 30 }, x, z));
    expect(large.clears).toBeGreaterThan(small.clears);
    expect(large.cost).toBeGreaterThan(small.cost);
    const before = buildingCount(town.buildings);
    const built = buildDraft(town, draft(town, { radius: 30 }, x, z), false);
    expect(built.clears).toBe(large.clears);
    expect(buildingCount(town.buildings)).toBeLessThanOrEqual(before - large.clears);
  });
});

/** What previewPlan says of `d`'s items in a new plan on a copy of `state`: its cost and the buildings it clears. */
function previewOf(state: SimState, d: RoundaboutDraft): { cost: number; clears: number } {
  const copy = deserialize(serialize(state)).state;
  ok(copy, command("CreatePlan", { name: "Look" }));
  const plan = copy.plans.planFlags.length - 1;
  ok(copy, command("AddPlanItems", { plan, items: d.items }));
  const preview = previewPlan(copy, plan, planItems(copy.plans, plan));
  if (!preview.ok) expect.fail(preview.reason);
  return { cost: preview.netCost, clears: preview.eminentDomain.buildings.length };
}

describe("a built roundabout", () => {
  it("takes a new street drawn to the ring as another arm", () => {
    const state = junction(T);
    const d = draft(state);
    buildDraft(state, d);
    // A street from the south to the ring's southmost joint, a point on the ring with no road off it.
    const net = state.roads;
    const joints = [...new Set(ringSegments(net).flatMap((s) => [net.segA[s] ?? 0, net.segB[s] ?? 0]))].filter((n) => segmentsAt(net, n).length === 2);
    const south = joints.map((n) => ({ x: net.nodeX[n] ?? 0, z: net.nodeZ[n] ?? 0 })).reduce((p, q) => (q.z > p.z ? q : p));
    expect(south.x).toBeCloseTo(X, 6);
    ok(state, command("BuildRoad", { from: toward(270, 200), to: south, type: "street" }));
    expectRing(state, d, 4);
    everyTurn(state, armEnds(state.roads, [...T, { deg: 270 }]));
  });

  it("is the same draft on two runs and across a save and load, and drafting changes nothing", () => {
    const state = junction(FIVE);
    const before = hashState(state);
    const a = draft(state);
    expect(draft(state)).toEqual(a);
    expect(hashState(state)).toBe(before);
    expect(draft(deserialize(serialize(state)).state)).toEqual(a);
  });
});

describe("roundabouts over a grown grid town", () => {
  it("build at every junction the state's generator picks, or are refused with a reason", { timeout: 120_000 }, () => {
    const town = commuteTown(1);
    const net = town.roads;
    const junctions: number[] = [];
    for (let n = 0; n < nodeIdLimit(net); n++) if (isNode(net, n) && segmentsAt(net, n).length >= 3) junctions.push(n);
    expect(junctions.length).toBeGreaterThan(20);
    const rng = town.rng;
    let built = 0;
    for (let k = 0; k < 8; k++) {
      const node = junctions[nextInt(rng, junctions.length)] as number;
      const state = deserialize(serialize(town)).state;
      const result = draftRoundabout(state, net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0);
      if (!result.ok) {
        expect(result.reason.length, `junction ${node}`).toBeGreaterThan(0);
        continue;
      }
      buildDraft(state, result, false);
      expect(ringSegments(state.roads).length).toBe(result.names.filter((n) => n === "ring").length);
      built++;
    }
    expect(built).toBeGreaterThan(4);
  });
});

const fixture = fixtureJson as ReplayFixture;

/** The fixture's session: four streets meet, a roundabout replaces their junction from its plan, a fifth street joins the ring, and the ring goes up to two lanes. */
function playSession(): SimState {
  // The log keeps each command's seq, so the session numbers its own.
  seq = 0;
  const state = createState(2026);
  fundCity(state, FIXTURE_TREASURY);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  for (const deg of [0, 90, 180, 270]) ok(state, command("BuildRoad", { from: { x: X, z: Z }, to: toward(deg, 200), type: "street" }));
  at(10);
  const d = draft(state);
  ok(state, command("CreatePlan", { name: "Roundabout" }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("AddPlanItems", { plan, items: d.items }));
  ok(state, command("BuildPlan", { plan, items: planItems(state.plans, plan) }));
  at(20);
  // A fifth street, from the south-west, to the ring's joint between the west and south arms.
  const net = state.roads;
  const joints = [...new Set(ringSegments(net).flatMap((s) => [net.segA[s] ?? 0, net.segB[s] ?? 0]))].filter((n) => segmentsAt(net, n).length === 2);
  const south = joints.map((n) => ({ x: net.nodeX[n] ?? 0, z: net.nodeZ[n] ?? 0 })).find((p) => p.x < X && p.z > Z) as Pt;
  ok(state, command("BuildRoad", { from: toward(225, 200), to: south, type: "street" }));
  at(30);
  ok(state, command("UpgradeRoad", { segments: ringSegments(state.roads), type: "roundabout2" }));
  at(40);
  return state;
}

const FIXTURE_TREASURY = 50_000_000;

/** Records the fixture again: `WRITE_ROUNDABOUT_FIXTURE=1 pnpm exec vitest run test/roundabout-generator.test.ts`. */
function writeFixture(): void {
  const state = playSession();
  const out: ReplayFixture = {
    description:
      "A roundabout on seed 2026 (M5.6-16, #827). p1 builds four streets meeting at one junction, replaces the junction with a roundabout drafted by the generator and built from its plan, joins a fifth street to the ring, and upgrades the ring to two lanes.",
    seed: 2026,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
    treasury: FIXTURE_TREASURY,
  };
  writeFileSync(new URL("./fixtures/replay/roundabout.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

describe("replay fixture roundabout", () => {
  it("replays to its recorded hash", () => {
    if (process.env["WRITE_ROUNDABOUT_FIXTURE"]) writeFixture();
    const state = expectReplay(fixture);
    expect(state.log.map((e) => e.type)).toEqual(["BuildRoad", "BuildRoad", "BuildRoad", "BuildRoad", "CreatePlan", "AddPlanItems", "BuildPlan", "BuildRoad", "UpgradeRoad"]);
    const ring = ringSegments(state.roads);
    expect(ring.length).toBeGreaterThan(0);
    expect(ring.every((s) => roadTypeOf(state.roads, state.roads.segType[s] ?? 0)?.id === "roundabout2")).toBe(true);
  });

  it("matches the same commands played live", () => {
    expect(hashState(playSession())).toBe(fixture.hash);
  });
});
