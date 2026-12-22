// The replay fixtures M5.6's close-out found missing (M5.6-18, #829). The
// milestone asks for one for each interchange template, a custom road type,
// a widening that takes buildings and a road pair. The cloverleaf, the
// trumpet over and under (make-interchange and make-interchange-levels),
// the roundabout, custom-road-types and road-pair came from their own
// issues. These two add the rest: a diamond and a directional T drafted by
// the generator and built from their plans, one of them undone, and a
// street of houses widened to an avenue, which takes the houses beside it.
//
// Record either again with `WRITE_CLOSE_OUT_FIXTURES=1 pnpm exec vitest run test/close-out-fixtures.test.ts`.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BALANCE_STAMP,
  TIME_BALANCE,
  buildingIdLimit,
  isBuilding,
  createState,
  creditMilestones,
  draftInterchange,
  fundCity,
  hashState,
  planItems,
  step,
  type Command,
  type InterchangeOptions,
  type SimState,
} from "../src/index";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { roadTypeOf } from "../src/roads/types";
import { credited } from "./credited";
import { submit } from "./seen-ends";
import { expectReplay, type ReplayFixture } from "./replay-helper";
import interchangesJson from "./fixtures/replay/interchange-templates.json";
import wideningJson from "./fixtures/replay/widening.json";

const DAY = TIME_BALANCE.ticksPerDay;
const TREASURY = 1_000_000_000;
let seq = 0;

/** A session's sender: each command checked as the step will check it, then queued. */
function sender(state: SimState) {
  seq = 0;
  return (type: string, payload: unknown, playerId = "p1") => {
    const command: Command = { seq: ++seq, playerId, type, payload };
    const result = submit(state, command);
    if (!result.ok) expect.fail(`${type} from ${playerId}: ${result.reason}`);
  };
}

const until = (state: SimState, tick: number) => {
  while (state.tick < tick) step(state);
};

/** The ramps standing with an end within `r` metres of `at`, by count. */
function rampsNear(state: SimState, at: { x: number; z: number }, r = 800): number {
  const net = state.roads;
  const near = (node: number) => Math.abs((net.nodeX[node] ?? 0) - at.x) <= r && Math.abs((net.nodeZ[node] ?? 0) - at.z) <= r;
  let n = 0;
  for (let s = 0; s < segmentIdLimit(net); s++) {
    if (isSegment(net, s) && roadTypeOf(net, net.segType[s] ?? 0)?.kind === "highwayRamp" && (near(net.segA[s] ?? 0) || near(net.segB[s] ?? 0))) n++;
  }
  return n;
}

// The diamond: a highway west to east on elevated level 1 over a street north to south.
const DIAMOND = { x: 5500, z: 1500 };
// The directional T: a raised highway west to east, and a new one planned to end on it from the south.
const TEE = { x: 5500, z: 3000 };

/**
 * p2 builds a raised highway over a street and a diamond the generator drafts
 * at their crossing, from its plan. p1 builds a second raised highway, drafts a
 * directional T for a highway not yet built that ends on it, as the road tool's
 * "Make interchange" does, and builds that plan. Then p2 undoes its diamond, which
 * puts the highway back over the street (#938).
 */
function playInterchanges(): SimState {
  const state = createState(2026);
  fundCity(state, TREASURY);
  creditMilestones(state);
  const send = sender(state);
  const raised = (z: number, playerId: string) => {
    send("BuildRoad", { from: { x: DIAMOND.x - 1000, z }, to: { x: DIAMOND.x - 600, z }, type: "highway", level: "ground", toLevel: "elevated1" }, playerId);
    send("BuildRoad", { from: { x: DIAMOND.x - 600, z }, to: { x: DIAMOND.x + 600, z }, type: "highway", level: "elevated1" }, playerId);
    send("BuildRoad", { from: { x: DIAMOND.x + 600, z }, to: { x: DIAMOND.x + 1000, z }, type: "highway", level: "elevated1", toLevel: "ground" }, playerId);
  };
  const buildDraft = (at: { x: number; z: number }, options: InterchangeOptions, name: string, playerId: string) => {
    const d = draftInterchange(state, at.x, at.z, options);
    if (!d.ok) expect.fail(`${name}: ${d.reason}`);
    send("CreatePlan", { name }, playerId);
    until(state, state.tick + 1);
    const plan = state.plans.planFlags.length - 1;
    send("AddPlanItems", { plan, items: d.items }, playerId);
    until(state, state.tick + 1);
    send("BuildPlan", { plan, items: planItems(state.plans, plan) }, playerId);
    until(state, state.tick + 1);
  };
  raised(DIAMOND.z, "p2");
  send("BuildRoad", { from: { x: DIAMOND.x, z: DIAMOND.z - 700 }, to: { x: DIAMOND.x, z: DIAMOND.z + 700 }, type: "street" }, "p2");
  until(state, 10);
  buildDraft(DIAMOND, { template: "diamond" }, "Diamond interchange 1", "p2");
  raised(TEE.z, "p1");
  until(state, 20);
  const stem = { from: { x: TEE.x, z: TEE.z + 900 }, to: { x: TEE.x, z: TEE.z }, type: "highway", level: "ground", toLevel: "elevated1" };
  buildDraft(TEE, { template: "directionalT", road: stem }, "Directional T 1", "p1");
  until(state, 30);
  send("Undo", {}, "p2");
  until(state, 40);
  return state;
}

/** The houses standing before the widening, and how many of those were gone the tick it applied, from the last live session. */
let houses = { before: 0, gone: 0 };

/** A street of houses on seed 2026, grown for twelve days, then widened to an avenue whole. */
function playWidening(): SimState {
  const state = credited(createState(2026));
  const send = sender(state);
  send("BuildRoad", { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" });
  until(state, 1);
  send("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4579 }, to: { x: 4390, z: 4579 }, width: 28 }] });
  send("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4617 }, to: { x: 4390, z: 4617 }, width: 20 }] }, "p2");
  until(state, 12 * DAY);
  const segments: number[] = [];
  const net = state.roads;
  // The street's pieces, not the outside connections' fixed stubs.
  const onStreet = (node: number) => net.nodeZ[node] === 4600 && (net.nodeX[node] ?? 0) >= 4200 && (net.nodeX[node] ?? 0) <= 4392;
  for (let s = 0; s < segmentIdLimit(net); s++) if (isSegment(net, s) && onStreet(net.segA[s] ?? -1) && onStreet(net.segB[s] ?? -1)) segments.push(s);
  expect(segments.length).toBeGreaterThan(0);
  const b = state.buildings;
  const standing = () => {
    const out = new Set<string>();
    for (let id = 0; id < buildingIdLimit(b); id++) if (isBuilding(b, id)) out.add(`${id}@${b.builtAt[id]}`);
    return out;
  };
  const before = standing();
  send("UpgradeRoad", { segments, type: "avenue" }, "p2");
  until(state, state.tick + 1);
  const after = standing();
  houses = { before: before.size, gone: [...before].filter((k) => !after.has(k)).length };
  until(state, 13 * DAY);
  return state;
}

function write(name: string, description: string, state: SimState, extra: Partial<ReplayFixture>): void {
  const out: ReplayFixture = { description, seed: 2026, untilTick: state.tick, log: state.log, balance: BALANCE_STAMP, hash: hashState(state), ...extra };
  writeFileSync(new URL(`./fixtures/replay/${name}.json`, import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

describe("replay fixture interchange-templates", () => {
  it("replays to its recorded hash", () => {
    if (process.env["WRITE_CLOSE_OUT_FIXTURES"]) {
      write(
        "interchange-templates",
        "A diamond and a directional T from the generator on seed 2026 (M5.6-18, #829). p2 builds a highway on elevated level 1 over a street and the diamond drafted at their crossing, from its plan. p1 builds a second raised highway, drafts a directional T for a highway not yet built that ends on it from the south, as the road tool's Make interchange does, and builds that plan. Then p2 undoes its diamond, which puts its highway back over the street (#938).",
        playInterchanges(),
        { treasury: TREASURY, credited: true },
      );
    }
    const fixture = interchangesJson as ReplayFixture;
    const state = expectReplay(fixture);
    expect(state.log.map((e) => `${e.playerId} ${e.type}`)).toEqual([
      ...Array<string>(4).fill("p2 BuildRoad"),
      "p2 CreatePlan",
      "p2 AddPlanItems",
      "p2 BuildPlan",
      ...Array<string>(3).fill("p1 BuildRoad"),
      "p1 CreatePlan",
      "p1 AddPlanItems",
      "p1 BuildPlan",
      "p2 Undo",
    ]);
    // The undo took the diamond's ramps back; the directional T's stand.
    expect(rampsNear(state, DIAMOND)).toBe(0);
    expect(rampsNear(state, TEE)).toBeGreaterThanOrEqual(4);
  });

  it("matches the same commands played live", () => {
    expect(hashState(playInterchanges())).toBe((interchangesJson as ReplayFixture).hash);
  });
});

describe("replay fixture widening", () => {
  it("replays to its recorded hash", () => {
    if (process.env["WRITE_CLOSE_OUT_FIXTURES"]) {
      write(
        "widening",
        "A widening that takes buildings on seed 2026 (M5.6-18, #829). p1 builds a street and zones R1 four deep along its north side; p2 zones R1 three deep along its south side. After twelve days of growth p2 upgrades the whole street to an avenue, 6 m wider, which takes and pays for the houses on the lots its new edges cover.",
        playWidening(),
        { credited: true },
      );
    }
    const fixture = wideningJson as ReplayFixture;
    const state = expectReplay(fixture);
    expect(state.log.map((e) => e.type)).toEqual(["BuildRoad", "ZoneCells", "ZoneCells", "UpgradeRoad"]);
  });

  it("matches the same commands played live, where the widening took houses", () => {
    expect(hashState(playWidening())).toBe((wideningJson as ReplayFixture).hash);
    expect(houses.before).toBeGreaterThan(0);
    expect(houses.gone).toBeGreaterThan(0);
  });
});
