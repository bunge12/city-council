// Make interchange (M5.6-14, #825): a highway drawn to end on another at one
// level is refused, and the interchange tool drafts a trumpet or a
// directional T for it instead, the new highway its first item, drawn only
// as far as where the ramps meet it. These tests draft for a highway not yet
// built and build the draft as a plan.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BALANCE_STAMP,
  creditMilestones,
  createState,
  fundCity,
  hashState,
  SAME_LEVEL_HIGHWAYS,
  TRUMPET_RAMPS,
  INTERCHANGE_BALANCE,
  createBareState,
  draftInterchange,
  planItems,
  previewPlan,
  step,
  type BuildRoadPayload,
  type Command,
  type CommandResult,
  type InterchangeDraft,
  type InterchangeOptions,
  type SimState,
} from "../src/index";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import { NONE, isNode, nodeIdLimit, type RoadNetwork } from "../src/roads/network";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";
import fixtureJson from "./fixtures/replay/make-interchange.json";
import levelsFixtureJson from "./fixtures/replay/make-interchange-levels.json";
import { expectReplay, type ReplayFixture } from "./replay-helper";

const [X, Z] = [5500, 1500];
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

/** A highway west to east through (X, Z), 1,500 m each side. */
function through(): SimState {
  const state = credited(funded(createBareState(2026)));
  ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highway" }));
  return state;
}

/** A new highway from `length` out at `angle` degrees to the through highway at (X + dx, Z). */
function drawn(angle: number, length = 1200, dx = 0): BuildRoadPayload {
  const rad = (angle * Math.PI) / 180;
  return { from: { x: Math.round(X + dx + length * Math.cos(rad)), z: Math.round(Z + length * Math.sin(rad)) }, to: { x: X + dx, z: Z }, type: "highway" };
}

function draft(state: SimState, road: BuildRoadPayload, options: InterchangeOptions = {}): InterchangeDraft {
  const result = draftInterchange(state, road.to.x, road.to.z, { road, ...options });
  if (!result.ok) expect.fail(result.reason);
  return result;
}

function buildDraft(state: SimState, d: InterchangeDraft): void {
  ok(state, command("CreatePlan", { name: "Interchange" }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("AddPlanItems", { plan, items: d.items }));
  const items = planItems(state.plans, plan);
  const preview = previewPlan(state, plan, items);
  if (!preview.ok) expect.fail(preview.reason);
  expect(preview.items.map((i) => i.reason)).toEqual(d.items.map(() => null));
  ok(state, command("BuildPlan", { plan, items }));
}

function nodeNear(net: RoadNetwork, x: number, z: number): number {
  for (let n = 0; n < nodeIdLimit(net); n++) {
    const dx = (net.nodeX[n] ?? 0) - x;
    const dz = (net.nodeZ[n] ?? 0) - z;
    if (isNode(net, n) && dx * dx + dz * dz <= 25) return n;
  }
  return NONE;
}

/** That both ends of the through highway and the new highway's far end reach each other. */
function routes(state: SimState, far: { x: number; z: number }): void {
  const net = state.roads;
  const ends = [nodeNear(net, X - 1500, Z), nodeNear(net, X + 1500, Z), nodeNear(net, far.x, far.z)];
  for (const n of ends) expect(n).not.toBe(NONE);
  const graph = routingGraphOf(net);
  for (const a of ends) for (const b of ends) if (a !== b) expect(findRoute(graph, a, b).ok, `${a} to ${b}`).toBe(true);
}

describe("Make interchange for a highway not yet built", () => {
  it("is what BuildRoad's refusal points to", () => {
    const state = through();
    expect(run(state, command("BuildRoad", drawn(90)))).toEqual({ ok: false, reason: SAME_LEVEL_HIGHWAYS });
  });

  it.each([60, 90, 120])("drafts a trumpet at %d degrees, the new highway first, and builds it", (angle) => {
    const state = through();
    const road = drawn(angle);
    const d = draft(state, road);
    expect(d.template).toBe("trumpet");
    expect(d.fits).toEqual(["trumpet", "directionalT"]);
    expect(d.names[0]).toBe("highway");
    expect(d.names.filter((n) => n === "highway")).toHaveLength(1);
    expect(d.names).not.toContain("cut");
    expect(new Set(d.names.slice(1))).toEqual(new Set(TRUMPET_RAMPS));
    const first = d.items[0];
    expect(first?.kind === "road" && first.from).toEqual(road.from);
    expect(first?.kind === "road" && first.type).toBe("highway");
    buildDraft(state, d);
    routes(state, road.from);
  });

  it("drafts a directional T where asked, and builds it", () => {
    const state = through();
    const road = drawn(90);
    const d = draft(state, road, { template: "directionalT" });
    expect(d.template).toBe("directionalT");
    expect(d.names[0]).toBe("highway");
    buildDraft(state, d);
    routes(state, road.from);
  });

  it("reads a highway drawn from the other outward the other way round", () => {
    const state = through();
    const road = drawn(90);
    const d = draft(state, { ...road, from: road.to, to: road.from });
    const first = d.items[0];
    expect(first?.kind === "road" && first.from).toEqual(road.from);
    buildDraft(state, d);
    routes(state, road.from);
  });

  it("drafts where the new highway ends part way along the other", () => {
    const state = through();
    const road = drawn(90, 1200, 237);
    buildDraft(state, draft(state, road));
    routes(state, road.from);
  });

  it("drafts the same items for the same highway, and changes nothing", () => {
    const state = through();
    const before = JSON.stringify(state.roads.nodeX.slice(0, 8));
    const a = draft(state, drawn(75));
    const b = draft(state, drawn(75));
    expect(b.items).toEqual(a.items);
    expect(JSON.stringify(state.roads.nodeX.slice(0, 8))).toBe(before);
  });

  it("refuses a new highway too short, with its reason", () => {
    const result = draftInterchange(through(), X, Z, { road: drawn(90, 120) });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/new highway is too short/);
  });

  it("drafts a new highway that curves into its end, and builds it", () => {
    // Its last stretch is never built, so it may curve: the ramps meet it where it is drawn to, square to the other.
    const state = through();
    const curved: BuildRoadPayload = { from: { x: X + 600, z: Z + 1200 }, control: { x: X, z: Z + 300 }, to: { x: X, z: Z }, type: "highway" };
    const d = draft(state, curved);
    const first = d.items[0];
    expect(first?.kind === "road" && first.control).toBeTruthy();
    buildDraft(state, d);
    routes(state, curved.from);
  });

  it("drafts a curved new highway at elevated level 1 ending on a raised highway just before it bends, and builds it", () => {
    // The spot that was refused (#930): both raised, the new highway curving in, the other bending north 60 m past the junction.
    const state = credited(funded(createBareState(2026)));
    const level = "elevated1";
    const k = Math.round(300 * (Math.SQRT2 - 1));
    const at45 = { x: Math.round(X + 60 + 300 * Math.SQRT1_2), z: Math.round(Z - 300 * (1 - Math.SQRT1_2)) };
    ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 60, z: Z }, type: "highway", level }));
    ok(state, command("BuildRoad", { from: { x: X + 60, z: Z }, control: { x: X + 60 + k, z: Z }, to: at45, type: "highway", level }));
    ok(state, command("BuildRoad", { from: at45, to: { x: at45.x + 900, z: at45.z - 900 }, type: "highway", level }));
    ok(state, command("BuildRoad", { from: { x: X - 10, z: Z + 1200 }, to: { x: X - 10, z: Z + 280 }, type: "highway", level }));
    const road: BuildRoadPayload = { from: { x: X - 10, z: Z + 280 }, control: { x: X + 12, z: Z + 140 }, to: { x: X, z: Z }, type: "highway", level };
    for (const template of ["trumpet", "directionalT"] as const) expect(draft(state, road, { template }).template).toBe(template);
    buildDraft(state, draft(state, road));
  });

  /** A highway west to east that turns `degrees` at the junction, toward the new highway (south) or away (north), and runs on straight. */
  function cornered(degrees: number, toward: boolean, level = "ground"): SimState {
    const state = credited(funded(createBareState(2026)));
    // Its last piece on: the corner's angle in whole metres on the build grid.
    const dx = Math.round(1000 * Math.cos((degrees * Math.PI) / 180));
    const dz = Math.round(1000 * Math.sin((degrees * Math.PI) / 180)) * (toward ? 1 : -1);
    ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X, z: Z }, type: "highway", level, toLevel: level }));
    ok(state, command("BuildRoad", { from: { x: X, z: Z }, to: { x: X + dx, z: Z + dz }, type: "highway", level, toLevel: level }));
    return state;
  }

  it.each([
    [10, false],
    [20, true],
    [25, false],
  ])("drafts a trumpet where the through highway turns a %d degree corner at the junction (toward the new highway: %s), and builds it (#968)", (degrees, toward) => {
    const state = cornered(degrees, toward);
    const d = draft(state, { from: { x: X - 30, z: Z + 1000 }, to: { x: X, z: Z }, type: "highway" });
    expect(["trumpet", "directionalT"]).toContain(d.template);
    buildDraft(state, d);
  });

  it("drafts a trumpet for the reported layout: raised highways, the through one turning 15 degrees at the junction and then curving on (#968)", () => {
    const state = credited(funded(createBareState(2026)));
    const level = "elevated1";
    ok(state, command("BuildRoad", { from: { x: X - 900, z: Z }, to: { x: X - 500, z: Z }, type: "highway", level: "ground", toLevel: level }));
    ok(state, command("BuildRoad", { from: { x: X - 500, z: Z }, to: { x: X, z: Z }, type: "highway", level, toLevel: level }));
    ok(state, command("BuildRoad", { from: { x: X, z: Z }, control: { x: X + 193, z: Z - 52 }, to: { x: X + 330, z: Z - 190 }, type: "highway", level, toLevel: level }));
    ok(state, command("BuildRoad", { from: { x: X + 330, z: Z - 190 }, to: { x: X + 800, z: Z - 660 }, type: "highway", level, toLevel: level }));
    const d = draft(state, { from: { x: X + 30, z: Z + 700 }, to: { x: X, z: Z }, type: "highway", level, toLevel: level });
    buildDraft(state, d);
  });

  /** A highway west to east through (X, Z) that turns `degrees` north (or south, `sign` -1) `at` metres east of the junction. */
  function turning(at: number, degrees: number, sign = 1): SimState {
    const state = credited(funded(createBareState(2026)));
    const a = (degrees * Math.PI) / 180;
    ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + at, z: Z }, type: "highway" }));
    ok(state, command("BuildRoad", { from: { x: X + at, z: Z }, to: { x: X + at + Math.round(1000 * Math.cos(a)), z: Z - sign * Math.round(1000 * Math.sin(a)) }, type: "highway" }));
    return state;
  }

  it.each([1, -1])("drafts and builds a trumpet where the through highway turns 15 degrees inside the footprint, 200 m from the junction (side %d) (#968)", (sign) => {
    const state = turning(200, 15, sign);
    const d = draft(state, { from: { x: X - 30, z: Z + 1000 }, to: { x: X, z: Z }, type: "highway" });
    buildDraft(state, d);
  });

  it("names a corner too sharp to round off inside the footprint, not a highway that stops (#968)", () => {
    const result = draftInterchange(turning(250, 40), X, Z, { road: { from: { x: X - 30, z: Z + 1000 }, to: { x: X, z: Z }, type: "highway" }, loop: "left", land: 250 });
    expect(result.ok ? "" : result.reason).toBe("The through highway turns a corner of more than 30 degrees within the interchange, which its ramps cannot follow");
  });

  it("states one corner limit: jointDegrees is the angle whose cosine is jointCosine", () => {
    const { jointCosine, jointDegrees } = INTERCHANGE_BALANCE.fit;
    expect(Math.cos((jointDegrees * Math.PI) / 180)).toBeCloseTo(jointCosine, 3);
  });

  it("refuses a through highway that turns a corner sharper than 30 degrees at the junction, saying so", () => {
    const result = draftInterchange(cornered(35, false), X, Z, { road: { from: { x: X - 30, z: Z + 1000 }, to: { x: X, z: Z }, type: "highway" } });
    expect(result.ok ? "" : result.reason).toBe("The through highway turns a corner of more than 30 degrees within the interchange, which its ramps cannot follow");
  });

  it.each([250, -250])("drafts a trumpet for a new highway ending on a pair of one-way highways along a curve (%d m control offset), and builds it (#930)", (off) => {
    const state = credited(funded(createBareState(2026)));
    ok(state, command("BuildRoadPair", { from: { x: X - 800, z: Z - off / 2 }, control: { x: X, z: Z + off / 2 }, to: { x: X + 800, z: Z - off / 2 }, type: "highwayOneWay", gap: 6 }));
    // The near carriageway's centre line: the pair's gap halved and half a one-way highway's 12 m, south of the curve's middle.
    const road: BuildRoadPayload = { from: { x: X, z: Z + 1200 }, to: { x: X, z: Z + 9 }, type: "highway" };
    const d = draft(state, road);
    expect(d.template).toBe("trumpet");
    buildDraft(state, d);
  });

  it("refuses a new highway that runs along the other where the ramps would meet it, with its reason", () => {
    // Square to the other where it meets it, but running along it 150 m back, the shortest cut back the generator tries.
    const along: BuildRoadPayload = { from: { x: X + 1200, z: Z + 300 }, control: { x: X, z: Z + 300 }, to: { x: X, z: Z }, type: "highway" };
    const result = draftInterchange(through(), X, Z, { road: along });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/must still head at the other at 60 to 120 degrees 150 m before it/);
  });

  it("refuses a road that is not a highway, a highway ending nowhere, a one-way highway and a cloverleaf", () => {
    const state = through();
    const reason = (options: InterchangeOptions) => {
      const r = draftInterchange(state, X, Z, options);
      return r.ok ? "drafted" : r.reason;
    };
    expect(reason({ road: { ...drawn(90), type: "street" } })).toMatch(/Only a highway/);
    expect(reason({ road: { from: { x: X, z: Z + 1200 }, to: { x: X, z: Z + 300 }, type: "highway" } })).toMatch(/does not end on another/);
    expect(reason({ road: drawn(90), template: "cloverleaf" })).toMatch(/trumpet or a directional T/);
    expect(reason({ road: { ...drawn(90), type: "highwayOneWay" } })).not.toBe("drafted");
  });
});

const FIXTURE_TREASURY = 1_000_000_000;

/** The fixture's session: a highway, and a second drawn to end on it, built through Make interchange as the client sends it: one CreatePlan with the items, then its build. */
function playSession(): SimState {
  seq = 0;
  const state = createState(2026);
  fundCity(state, FIXTURE_TREASURY);
  creditMilestones(state);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  ok(state, command("BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highway" }));
  at(10);
  const d = draft(state, drawn(75));
  ok(state, command("CreatePlan", { name: "Trumpet interchange 1", items: d.items }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("BuildPlan", { plan }));
  at(20);
  return state;
}

/** Records the fixture again: `WRITE_MAKE_INTERCHANGE_FIXTURE=1 pnpm exec vitest run test/make-interchange.test.ts -t "replay fixture"`. */
function writeFixture(): void {
  const state = playSession();
  const out: ReplayFixture = {
    description:
      "Make interchange on seed 2026 (M5.6-14, #825). p1 builds a highway west to east, draws a second to end on it at 75 degrees, which the road tool turns into a trumpet draft with the new highway in it, and builds that draft as one plan.",
    seed: 2026,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
    treasury: FIXTURE_TREASURY,
    credited: true,
  };
  writeFileSync(new URL("./fixtures/replay/make-interchange.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

describe("replay fixture make-interchange", () => {
  it("replays to its recorded hash", () => {
    if (process.env["WRITE_MAKE_INTERCHANGE_FIXTURE"]) writeFixture();
    const state = expectReplay(fixtureJson as ReplayFixture);
    expect(state.log.map((e) => e.type)).toEqual(["BuildRoad", "CreatePlan", "BuildPlan"]);
    routes(state, drawn(75).from);
  });

  it("matches the same commands played live", () => {
    expect(hashState(playSession())).toBe((fixtureJson as ReplayFixture).hash);
  });
});

// Under, over and a pair (M5.6-14's third part): a raised highway with a new one drawn to end on it at its level, its
// trumpet passing over; and a pair of one-way highways on the ground with a new highway ending on the near one, its
// trumpet passing under, each ramp on the carriageway its traffic uses.
const RAISED_Z = Z;
const PAIR_Z = Z + 2600;
const PAIR_GAP = 6;
const PAIR_NEAR = PAIR_GAP / 2 + 6;

/** The raised through highway, on elevated level 1 for 3,000 m, climbing from the ground at each end. */
function raisedThrough(state: SimState): void {
  ok(state, command("BuildRoad", { from: { x: X - 1900, z: RAISED_Z }, to: { x: X - 1500, z: RAISED_Z }, type: "highway", level: "ground", toLevel: "elevated1" }));
  ok(state, command("BuildRoad", { from: { x: X - 1500, z: RAISED_Z }, to: { x: X + 1500, z: RAISED_Z }, type: "highway", level: "elevated1", toLevel: "elevated1" }));
  ok(state, command("BuildRoad", { from: { x: X + 1500, z: RAISED_Z }, to: { x: X + 1900, z: RAISED_Z }, type: "highway", level: "elevated1", toLevel: "ground" }));
}

/** A new raised highway from the ground 1,100 m north, climbing, then on elevated level 1 to the raised through highway. */
const raisedRoad = (): BuildRoadPayload => ({ from: { x: X, z: RAISED_Z + 1100 }, to: { x: X, z: RAISED_Z }, type: "highway", level: "ground", toLevel: "elevated1" });

/** The pair: two one-way highways west to east, PAIR_GAP apart, the near one to the north. */
function pairThrough(state: SimState): void {
  ok(state, command("BuildRoadPair", { from: { x: X - 1500, z: PAIR_Z }, to: { x: X + 1500, z: PAIR_Z }, type: "highwayOneWay", gap: PAIR_GAP }));
}

const pairRoad = (): BuildRoadPayload => ({ from: { x: X, z: PAIR_Z + PAIR_NEAR + 1100 }, to: { x: X, z: PAIR_Z + PAIR_NEAR }, type: "highway" });

describe("Make interchange on a raised highway and on a pair of one-way highways", () => {
  it.each(["over", "under"] as const)("drafts a trumpet %s a raised highway for a new raised one, and builds it", (cross) => {
    const state = credited(funded(createBareState(2026)));
    raisedThrough(state);
    expect(run(state, command("BuildRoad", raisedRoad()))).toEqual({ ok: false, reason: SAME_LEVEL_HIGHWAYS });
    const d = draft(state, raisedRoad(), { cross });
    expect(d.cross).toBe(cross);
    expect(d.crosses).toEqual({ over: null, under: null });
    expect(d.items.some((i) => i.kind === "road" && i.levels?.[0] === (cross === "over" ? "elevated2" : "ground") && i.levels[1] === i.levels[0] && i.type === "highwayRamp")).toBe(true);
    buildDraft(state, d);
  });

  it.each(["over", "under"] as const)("drafts a trumpet %s a pair for a new highway ending on the near one, and builds it", (cross) => {
    const state = credited(funded(createBareState(2026)));
    pairThrough(state);
    expect(run(state, command("BuildRoad", pairRoad()))).toEqual({ ok: false, reason: SAME_LEVEL_HIGHWAYS });
    const d = draft(state, pairRoad(), { cross });
    expect(d.cross).toBe(cross);
    buildDraft(state, d);
  });
});

/** The levels fixture's session: the raised trumpet passing over, then the pair's passing under, each as the client sends it. */
function playLevelsSession(): SimState {
  seq = 0;
  const state = createState(2026);
  fundCity(state, FIXTURE_TREASURY);
  creditMilestones(state);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  raisedThrough(state);
  pairThrough(state);
  at(10);
  const raised = draft(state, raisedRoad(), { cross: "over" });
  ok(state, command("CreatePlan", { name: "Trumpet interchange 1", items: raised.items }));
  ok(state, command("BuildPlan", { plan: state.plans.planFlags.length - 1 }));
  at(20);
  const paired = draft(state, pairRoad(), { cross: "under" });
  ok(state, command("CreatePlan", { name: "Trumpet interchange 2", items: paired.items }));
  ok(state, command("BuildPlan", { plan: state.plans.planFlags.length - 1 }));
  at(30);
  return state;
}

/** Records the fixture again: `WRITE_MAKE_INTERCHANGE_FIXTURE=1 pnpm exec vitest run test/make-interchange.test.ts -t "replay fixture"`. */
function writeLevelsFixture(): void {
  const state = playLevelsSession();
  const out: ReplayFixture = {
    description:
      "Make interchange over and under on seed 2026 (M5.6-14, #825). p1 builds a highway on elevated level 1 and a pair of one-way highways on the ground. A new raised highway drawn to end on the raised one becomes a trumpet whose ramps pass over it on elevated level 2; a new highway drawn to end on the pair's near carriageway becomes a trumpet whose ramps pass under both carriageways in tunnels, its far ramps on the far one. Each is built from one plan.",
    seed: 2026,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
    treasury: FIXTURE_TREASURY,
    credited: true,
  };
  writeFileSync(new URL("./fixtures/replay/make-interchange-levels.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

describe("replay fixture make-interchange-levels", () => {
  it("replays to its recorded hash", () => {
    if (process.env["WRITE_MAKE_INTERCHANGE_FIXTURE"]) writeLevelsFixture();
    const state = expectReplay(levelsFixtureJson as ReplayFixture);
    expect(state.log.map((e) => e.type)).toEqual(["BuildRoad", "BuildRoad", "BuildRoad", "BuildRoadPair", "CreatePlan", "BuildPlan", "CreatePlan", "BuildPlan"]);
  });

  it("matches the same commands played live", () => {
    expect(hashState(playLevelsSession())).toBe((levelsFixtureJson as ReplayFixture).hash);
  });
});
