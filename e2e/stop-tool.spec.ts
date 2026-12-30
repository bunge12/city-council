import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState, creditMilestones, draftRoundabout, fundCity, generateTerrain, heightAt, planItems, serialize, step, submit, type SimState } from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity, settle } from "./helpers";

// Issue M6-05 (#1059): the bus stop tool. The period key turns it on, a ghost of
// the stop follows the pointer along the roads with the road's name and the
// price beside it, and a click places the stop. It places one on a street,
// an avenue and a one-way, and is refused, with the sim's reason, on a
// highway, a roundabout's ring and a bridge. Then a stop reads its road
// under the pointer with no tool on. The bulldozer's side of it is in
// bulldozer.spec.ts.
//
// The page holds the worker's clock (`?heldclock`), so the sim steps only
// when the spec says.

type Vec3 = readonly [number, number, number];
interface Piece {
  kind: string;
  x: number;
  y: number;
  z: number;
}
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { stops: { flags: ArrayLike<number>; x: ArrayLike<number>; z: ArrayLike<number> }; log: { type: string }[]; logSpent: number[] } | null };
    view: Promise<{ stopCounts(): { signs: number; shelters: number }; stopPlace(id: number): { pieces: Piece[] } | null }>;
    camera: Promise<{ stopAreas(): { all: number; one: boolean }; rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
// Stops a hang: a page load with the whole map, on a machine that may have no GPU.
test.setTimeout(240_000);

const terrain = generateTerrain(SEED);
/** Seed 2026's inlet, with a street over it on a bridge (look-lab-city.ts). */
const BRIDGE = { x0: 3400, x1: 3700, z: 6600 };
const RING = { x: 4560, z: 4700, arm: 120, radius: 24 };
const TAKEN = [
  { name: "Street", type: "street", z: 4450, signs: 2 },
  { name: "Avenue", type: "avenue", z: 4550, signs: 2 },
  { name: "One-way", type: "oneWay", z: 4650, signs: 1 },
] as const;
const X = 4250;

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`${type} ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

/** A funded city, paused: the three roads a stop may stand on, and a highway, a roundabout and a bridge it may not. */
function city(): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  const road = (x0: number, z0: number, x1: number, z1: number, type: string) => send(state, "BuildRoad", { from: { x: x0, z: z0 }, to: { x: x1, z: z1 }, type });
  for (const { type, z } of TAKEN) road(4120, z, 4380, z, type);
  road(4120, 4900, 4680, 4900, "highway");
  for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) road(RING.x, RING.z, RING.x + RING.arm * dx, RING.z + RING.arm * dz, "street");
  const draft = draftRoundabout(state, RING.x, RING.z, { radius: RING.radius });
  if (!draft.ok) throw new Error(draft.reason);
  send(state, "CreatePlan", { name: "Ring" });
  const plan = state.plans.planFlags.length - 1;
  send(state, "AddPlanItems", { plan, items: draft.items });
  send(state, "BuildPlan", { plan, items: planItems(state.plans, plan) });
  road(BRIDGE.x0, BRIDGE.z, BRIDGE.x1, BRIDGE.z, "street");
  send(state, "SetSpeed", { speed: 0 });
  return state;
}

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["STOP_TOOL_EVIDENCE_DIR"];
let shotNo = 0;
async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  const png = await page.screenshot();
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.8], [x, g, z]] as const);
  await settle(page);
}

/** Moves the pointer to (x, z) at height `y`, or on the ground or the water there. */
async function moveTo(page: Page, x: number, z: number, y = Math.max(heightAt(terrain, x, z), terrain.waterLevel)): Promise<void> {
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, y, z] as const);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
}

/** The stops whose ground is tinted, and whether the ghost's or the pointed at one's is over it. */
const areas = (page: Page) => page.evaluate(async () => (await window.cityCouncil.camera).stopAreas());

const stops = (page: Page) =>
  page.evaluate(() => {
    const s = window.cityCouncil.mirror.state?.stops;
    return s ? Array.from(s.flags).flatMap((f, id) => (f ? [{ id, x: s.x[id] ?? 0, z: s.z[id] ?? 0 }] : [])) : [];
  });

test("places stops on a street, an avenue and a one-way, and is refused on a highway, a ring and a bridge", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock&preset=low", name: "Stops" });
  const readout = page.locator("#stop-tool-readout");
  const preview = () => page.evaluate(() => document.body.dataset["stopPreview"]);
  const counts = () => page.evaluate(async () => (await window.cityCouncil.view).stopCounts());

  await test.step("the period key turns the tool on, and open ground shows nothing", async () => {
    await look(page, X, 4500, 90);
    await page.keyboard.press("Period");
    await expect(page.locator("#stop-tool")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#bulldoze-tool")).toHaveAttribute("aria-pressed", "false");
    await moveTo(page, X, 4500);
    await expect(readout).toHaveCount(0);
  });

  let signs = 0;
  for (const [n, { name, z, signs: more }] of TAKEN.entries()) {
    await test.step(`a stop on the ${name.toLowerCase()}: a ghost, the road's name and the price, then a click`, async () => {
      await look(page, X, z, 90);
      await moveTo(page, X, z + 1.5);
      await expect(readout).toHaveAttribute("data-ok", "true");
      await expect(readout.locator(".detail")).toHaveText(`${name} · ${more === 2 ? "both directions" : "one direction"}`);
      expect(await preview()).toBe("ok");
      // The ground the stops standing serve, and the ghost's.
      expect(await areas(page)).toEqual({ all: n, one: true });
      await attach(page, testInfo, `a ghost on the ${name.toLowerCase()}`);
      const price = Number(await readout.getAttribute("data-price"));
      const log = await page.evaluate(() => window.cityCouncil.mirror.state?.log.length ?? 0);
      await page.mouse.down();
      await page.mouse.up();
      await expect(page.locator("#stop-pending")).toHaveText("Building 1 bus stop…");
      await page.evaluate(() => window.cityCouncil.advance(1));
      await expect.poll(async () => (await stops(page)).length).toBe(n + 1);
      expect(await page.evaluate((at) => [window.cityCouncil.mirror.state?.log[at]?.type, window.cityCouncil.mirror.state?.logSpent[at]], log)).toEqual(["PlaceStop", price]);
      const placed = (await stops(page))[n];
      expect(placed?.z).toBeCloseTo(z);
      expect(Math.abs((placed?.x ?? 0) - X)).toBeLessThan(1);
      signs += more;
      // Low draws the signs alone.
      await expect.poll(counts).toEqual({ signs, shelters: 0 });
      // The tool stays on, and says why a second stop there is refused.
      await expect(page.locator("#stop-tool")).toHaveAttribute("aria-pressed", "true");
      await expect(readout).toHaveAttribute("data-reason", "Another stop stands within 100 m");
    });
  }

  const deck = heightAt(terrain, BRIDGE.x0, BRIDGE.z);
  for (const { name, x, z, y, reason } of [
    { name: "a highway", x: 4400, z: 4900, y: undefined, reason: "A stop can't stand on a highway" },
    // The ring's south-east, between two of its arms.
    { name: "a roundabout's ring", x: RING.x + RING.radius * Math.SQRT1_2, z: RING.z + RING.radius * Math.SQRT1_2, y: undefined, reason: "A stop can't stand on a roundabout's ring" },
    { name: "a bridge", x: (BRIDGE.x0 + BRIDGE.x1) / 2, z: BRIDGE.z, y: deck, reason: "A stop can't stand on a bridge" },
  ]) {
    await test.step(`${name} refuses it, with the reason, and a click sends nothing`, async () => {
      await look(page, x, z, 90);
      await moveTo(page, x, z, y);
      await expect(readout).toHaveAttribute("data-ok", "false");
      await expect(page.locator("#stop-reason")).toHaveText(reason);
      expect(await preview()).toBe("refused");
      expect(await areas(page)).toEqual({ all: TAKEN.length, one: false });
      await attach(page, testInfo, `refused on ${name}`);
      await page.mouse.down();
      await page.mouse.up();
      await expect(page.locator("#road-note")).toHaveText(reason);
      await expect(page.locator("#stop-pending")).toHaveCount(0);
      await page.evaluate(() => window.cityCouncil.advance(1));
      expect(await stops(page)).toHaveLength(TAKEN.length);
    });
  }

  await test.step("Escape leaves the tool, and a stop under the pointer says its road and its lines", async () => {
    await page.keyboard.press("Escape");
    await expect(page.locator("#stop-tool")).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => areas(page)).toEqual({ all: 0, one: false });
    await look(page, X, 4550, 70);
    const sign = await page.evaluate(async () => (await window.cityCouncil.view).stopPlace(1)?.pieces.find((p) => p.kind === "sign") ?? null);
    if (!sign) throw new Error("the avenue's stop is not drawn");
    await moveTo(page, sign.x, sign.z, sign.y + 2.8);
    await expect(page.locator("#stop-readout")).toHaveAttribute("data-stop", "1");
    await expect(page.locator("#stop-readout .detail")).toHaveText("Avenue · both directions");
    await expect(page.locator("#stop-lines")).toHaveText("No bus line stops here yet");
    expect(await areas(page)).toEqual({ all: 0, one: true });
    await attach(page, testInfo, "a stop's readout");
    // Off it, the ground is as it was.
    await moveTo(page, X, 4600);
    await expect.poll(() => areas(page)).toEqual({ all: 0, one: false });
  });
});
