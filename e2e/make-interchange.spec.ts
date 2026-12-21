import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState, creditMilestones, fundCity, generateTerrain, heightAt, roadTypeIndex, serialize, step, submit, unlockMilestone, type SimState } from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5.6-14 (#825): Make interchange. A highway drawn with the road tool
// to end on another at its level is refused, and the readout says a click
// makes an interchange instead. The click opens the interchange tool's draft
// with the new highway in it, a trumpet, and Build builds the highway and
// its ramps in one plan.
//
// The city is built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says and nothing moves between the draft's price and the charge.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { budget: { treasury: number }; roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(150_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["MAKE_INTERCHANGE_EVIDENCE_DIR"];
const RAMP = roadTypeIndex("highwayRamp");
const HIGHWAY = roadTypeIndex("highway");
/** Where the new highway meets the standing one, and where it starts. */
const [X, Z] = [5500, 1500];
const FROM: [number, number] = [5500, 1900];

/** A new city past the highway's milestone, funded, with a highway west to east through (X, Z). */
function city(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  const result = submit(state, { seq: 1, playerId: "fixture", type: "BuildRoad", payload: { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highway" } });
  if (!result.ok) throw new Error(`fixture highway refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
  return state;
}

async function look(page: Page, x: number, z: number, height: number, back = 0.6): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

let shotNo = 0;
/** A screenshot for the pull request. */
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

const treasury = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? NaN);

/** Live segments of road type `type`. */
const built = (page: Page, type: number) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, type);

test("a highway drawn to end on another takes Make interchange, and its trumpet is built at the cost shown", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock", name: "Make interchange" });
  await look(page, X, Z + 250, 1500);
  const highways = await built(page, HIGHWAY);

  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyJ");
  await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
  const a = await screenAt(page, ...FROM);
  const b = await screenAt(page, X, Z);
  // Above the build bar and its road menu, which a click there would press instead.
  expect(a.y).toBeLessThan(500);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await frames(page, 3);
  const readout = page.locator("#road-readout");
  await expect(readout).toHaveAttribute("data-ok", "false");
  await expect(page.locator("#road-reason")).toContainText("Two highways may not meet at one level");
  await expect(page.locator("#road-make-interchange")).toHaveText("Click: Make interchange, with ramps in place of the junction");
  await attach(page, testInfo, "a highway drawn to end on another: refused, with Make interchange offered");

  // The click takes the offer: the interchange tool, with a trumpet drafted for the new highway.
  await page.mouse.click(b.x, b.y);
  await expect(page.locator("#interchange-tool")).toHaveAttribute("aria-pressed", "true");
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
  await expect(draft).toHaveAttribute("data-template", "trumpet");
  await expect(page.locator(".interchange-template")).toHaveText(["Trumpet", "Directional T"]);
  await page.mouse.move(10, 10);
  await frames(page, 3);
  await attach(page, testInfo, "the trumpet drafted with the new highway in it, priced in the plan panel");
  await look(page, X, Z + 150, 500);
  await attach(page, testInfo, "the trumpet draft at street zoom");

  // On the ground the ramps across go over by default; under puts them in tunnels, and over brings them back.
  const cross = page.locator(".interchange-cross");
  await expect(cross).toHaveAttribute("data-cross", "over");
  await expect(page.locator("#interchange-cross-over")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#interchange-loop-left")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#interchange-cross-under").click();
  await expect(cross).toHaveAttribute("data-cross", "under");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
  await page.mouse.move(10, 10);
  await frames(page, 3);
  await attach(page, testInfo, "the trumpet draft with its ramps across under the highway");
  await page.locator("#interchange-cross-over").click();
  await expect(cross).toHaveAttribute("data-cross", "over");
  await expect(draft).toHaveAttribute("data-current", "true");

  const net = Number(await draft.getAttribute("data-net"));
  expect(net).toBeGreaterThan(0);
  const money = await treasury(page);
  await expect(page.locator("#interchange-build")).toBeEnabled();
  await page.locator("#interchange-build").click();
  // CreatePlan, then BuildPlan: each lands on the next tick the spec lets the worker take.
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityCouncil.advance(1));
      return built(page, RAMP);
    })
    .toBeGreaterThanOrEqual(4);
  await expect(page.locator("#interchange-draft")).toHaveCount(0);
  expect(money - (await treasury(page))).toBe(net);
  // The new highway was built with its ramps, as far as where they meet it.
  expect(await built(page, HIGHWAY)).toBeGreaterThan(highways);
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 10);
  await look(page, X, Z + 250, 1500);
  await frames(page, 6);
  await attach(page, testInfo, "the trumpet built, the new highway ending in its ramps");
  await look(page, X, Z + 150, 450);
  await frames(page, 6);
  await attach(page, testInfo, "the trumpet built, at street zoom");
});

/** Where the pair runs, west to east, and how far apart its carriageways are. */
const PAIR_GAP = 6;
const NEAR = PAIR_GAP / 2 + 6;

/** A new city past the highway's milestone, funded, with a pair of one-way highways west to east through (X, Z). */
function pairCity(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  const result = submit(state, { seq: 1, playerId: "fixture", type: "BuildRoadPair", payload: { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highwayOneWay", gap: PAIR_GAP } });
  if (!result.ok) throw new Error(`fixture pair refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
  return state;
}

test("a highway drawn to end on a pair of one-way highways takes Make interchange, and its trumpet is built across both", async ({ page }, testInfo) => {
  await openCity(page, serialize(pairCity()), { query: "webgl&heldclock", name: "Make interchange on a pair" });
  await look(page, X, Z + 250, 1500);

  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyJ");
  await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
  const a = await screenAt(page, ...FROM);
  const b = await screenAt(page, X, Z + NEAR);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await frames(page, 3);
  await expect(page.locator("#road-make-interchange")).toBeVisible();
  await page.mouse.click(b.x, b.y);
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
  await expect(draft).toHaveAttribute("data-template", "trumpet");
  await page.mouse.move(10, 10);
  await look(page, X, Z + 100, 550);
  await attach(page, testInfo, "the trumpet drafted on a pair of one-way highways");

  const net = Number(await draft.getAttribute("data-net"));
  const money = await treasury(page);
  await page.locator("#interchange-build").click();
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityCouncil.advance(1));
      return built(page, RAMP);
    })
    .toBeGreaterThanOrEqual(4);
  expect(money - (await treasury(page))).toBe(net);
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 10);
  await look(page, X, Z + 100, 550);
  await frames(page, 6);
  await attach(page, testInfo, "the trumpet built across both carriageways");
});
