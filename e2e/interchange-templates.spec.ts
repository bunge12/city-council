import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState, creditMilestones, fundCity, generateTerrain, heightAt, roadTypeIndex, serialize, step, submit, unlockMilestone, type SimState } from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { frames, openCity } from "./helpers";

// Issue M5.6-15 (#826): the cloverleaf and the directional T in the
// interchange tool. Where two highways cross on different levels the tool
// drafts a cloverleaf; the player drops one loop and builds the rest at the
// cost shown. Where a highway ends on another, the tool drafts a trumpet,
// and the player switches the draft to a directional T and builds that.
//
// The cities are built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says and nothing moves between the draft's price and the charge. A
// highway ending on another at one level stands only in a city saved before
// M5.6-14 (#825), so the T is the client tests' save of one.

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
const EVIDENCE = process.env["INTERCHANGE_TEMPLATES_EVIDENCE_DIR"];
const RAMP = roadTypeIndex("highwayRamp");
/** Where the highways cross, and where the T's ending highway meets the through one. */
const [X, Z] = [5500, 1500];

let seq = 0;
/** Builds `payload` in Node, stepping until it applies, and throws on a refusal. */
function build(state: SimState, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload });
  if (!result.ok) throw new Error(`fixture road ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

/** A new city past the highway's milestone, funded, with an elevated highway east to west over one on the ground north to south. */
function highwaysCrossing(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  build(state, { from: { x: X - 1000, z: Z }, to: { x: X - 600, z: Z }, type: "highway", level: "ground", toLevel: "elevated1" });
  build(state, { from: { x: X - 600, z: Z }, to: { x: X + 600, z: Z }, type: "highway", level: "elevated1" });
  build(state, { from: { x: X + 600, z: Z }, to: { x: X + 1000, z: Z }, type: "highway", level: "elevated1", toLevel: "ground" });
  build(state, { from: { x: X, z: Z - 900 }, to: { x: X, z: Z + 900 }, type: "highway" });
  return state;
}

/** The same two highways turned 48 degrees, off the build grid's axes, each 600 m either way from the crossing. */
function highwaysCrossingAtAnAngle(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  build(state, { from: { x: X + 446, z: Z - 401 }, to: { x: X - 446, z: Z + 401 }, type: "highway", level: "elevated1" });
  build(state, { from: { x: X + 401, z: Z + 446 }, to: { x: X - 401, z: Z - 446 }, type: "highway" });
  return state;
}

/** Seed 2026's city past the highways milestone, funded and paused, a highway from (4600, 1500) to (6400, 1500) and one ending on it from (5500, 2400). */
const sameLevelT = (): Uint8Array => new Uint8Array(gunzipSync(readFileSync(new URL("../packages/client/test/fixtures/same-level-t.bin.gz", import.meta.url))));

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

const rampsBuilt = (page: Page) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, RAMP);

/** Turns the tool on, points at (X, Z), checks `template` shows, and clicks to open it as a draft whose price is current. */
async function draftAt(page: Page, template: string): Promise<void> {
  await page.keyboard.press("Shift+KeyI");
  await expect(page.locator("#interchange-tool")).toHaveAttribute("aria-pressed", "true");
  const p = await screenAt(page, X, Z);
  await page.mouse.move(p.x - 30, p.y - 30);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page, 3);
  await expect(page.locator("#interchange-readout")).toHaveAttribute("data-kind", "draft");
  await expect(page.locator("#interchange-readout")).toHaveAttribute("data-template", template);
  await page.mouse.click(p.x, p.y);
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
}

/** Builds the draft open with its Build button, and checks the treasury fell by exactly the net cost the panel showed. Returns the ramps built. */
async function buildAtCost(page: Page, before: number): Promise<number> {
  const draft = page.locator("#interchange-draft");
  const net = Number(await draft.getAttribute("data-net"));
  expect(net).toBeGreaterThan(0);
  const money = await treasury(page);
  await expect(page.locator("#interchange-build")).toBeEnabled();
  await page.locator("#interchange-build").click();
  // CreatePlan, then BuildPlan: each lands on the next tick the spec lets the worker take.
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityCouncil.advance(1));
      return rampsBuilt(page);
    })
    .toBeGreaterThan(before);
  await expect(page.locator("#interchange-draft")).toHaveCount(0);
  expect(money - (await treasury(page))).toBe(net);
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 10);
  return rampsBuilt(page);
}

test("a cloverleaf drafted where two highways cross, one loop dropped, built at the cost shown", async ({ page }, testInfo) => {
  await openCity(page, serialize(highwaysCrossing()), { query: "webgl&heldclock", name: "Cloverleaf" });
  await look(page, X, Z, 1100);
  await draftAt(page, "cloverleaf");
  const draft = page.locator("#interchange-draft");
  await expect(page.locator(".interchange-template")).toHaveCount(1);
  const all = Number(await draft.getAttribute("data-items"));
  await frames(page, 3);
  await attach(page, testInfo, "the cloverleaf as a draft at district zoom, with its cost in the plan panel");
  await look(page, X, Z, 500);
  await attach(page, testInfo, "the cloverleaf draft at street zoom");

  await page.locator('#interchange-ramps label[data-ramp="loop1"] input').uncheck();
  // A loop is five or six pieces: its leg off, three or four round (the first two as one where the first alone is too short to climb) and its leg on.
  await expect.poll(async () => all - Number(await draft.getAttribute("data-items"))).toBeGreaterThanOrEqual(5);
  expect(all - Number(await draft.getAttribute("data-items"))).toBeLessThanOrEqual(6);
  await expect(draft).toHaveAttribute("data-current", "true");
  await frames(page, 3);
  await attach(page, testInfo, "the first quadrant's loop dropped");

  const built = await buildAtCost(page, 0);
  // Seven ramps: three loops of five pieces at least and four outer ramps of four.
  expect(built).toBeGreaterThanOrEqual(3 * 5 + 4 * 4);
  await look(page, X, Z, 1100);
  await frames(page, 6);
  await attach(page, testInfo, "the cloverleaf built without its first loop, at district zoom");
  await look(page, X, Z, 500);
  await frames(page, 6);
  await attach(page, testInfo, "the cloverleaf built, at street zoom");
});

test("a cloverleaf built where the highways cross off the grid's axes joins each ramp from the side", async ({ page }, testInfo) => {
  await openCity(page, serialize(highwaysCrossingAtAnAngle()), { query: "webgl&heldclock", name: "Turned cloverleaf" });
  await look(page, X, Z, 1100);
  await draftAt(page, "cloverleaf");
  // Eight ramps: four loops of five pieces at least and four outer ramps of four.
  expect(await buildAtCost(page, 0)).toBeGreaterThanOrEqual(4 * 5 + 4 * 4);
  await look(page, X, Z, 450);
  await frames(page, 6);
  await attach(page, testInfo, "the turned cloverleaf built, at street zoom");
  // Where two loops meet the raised highway, 49 m out, two meet the one on the ground, and two outer ramps meet the raised one, 215 m out.
  for (const [dx, dz, name] of [
    [-36, 33, "the loops joining the raised highway"],
    [-33, -36, "the loops joining the highway on the ground"],
    [-160, 144, "the outer ramps joining the raised highway"],
  ] as const) {
    await look(page, X + dx, Z + dz, 90);
    await frames(page, 6);
    await attach(page, testInfo, name);
  }
});

test("a T's draft switched from the trumpet to the directional T, and built", async ({ page }, testInfo) => {
  await openCity(page, sameLevelT(), { query: "webgl&heldclock", name: "Directional T" });
  await look(page, X, Z + 100, 1000);
  await draftAt(page, "trumpet");
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-template", "trumpet");
  await expect(page.locator(".interchange-template")).toHaveText(["Trumpet", "Directional T"]);
  await frames(page, 3);
  await attach(page, testInfo, "a trumpet, the default for a T, with the directional T offered beside it");
  const trumpetNet = Number(await draft.getAttribute("data-net"));

  await page.locator('.interchange-template[data-template="directionalT"]').click();
  await expect(draft).toHaveAttribute("data-template", "directionalT");
  await expect(draft).toHaveAttribute("data-current", "true");
  await expect(page.locator('.interchange-template[data-template="directionalT"]')).toHaveAttribute("aria-pressed", "true");
  // Another layout, so another price.
  expect(Number(await draft.getAttribute("data-net"))).not.toBe(trumpetNet);
  await frames(page, 3);
  await attach(page, testInfo, "the draft switched to a directional T, at district zoom");
  await look(page, X, Z, 450);
  await attach(page, testInfo, "the directional T draft at street zoom");

  // And back: the trumpet again, then the directional T to build.
  await page.locator('.interchange-template[data-template="trumpet"]').click();
  await expect(draft).toHaveAttribute("data-template", "trumpet");
  await expect(draft).toHaveAttribute("data-current", "true");
  await page.locator('.interchange-template[data-template="directionalT"]').click();
  await expect(draft).toHaveAttribute("data-template", "directionalT");
  await expect(draft).toHaveAttribute("data-current", "true");

  const built = await buildAtCost(page, 0);
  expect(built).toBeGreaterThanOrEqual(4);
  await look(page, X, Z + 100, 1000);
  await frames(page, 6);
  await attach(page, testInfo, "the directional T built, at district zoom");
  await look(page, X, Z, 450);
  await frames(page, 6);
  await attach(page, testInfo, "the directional T built, at street zoom: a hook over the highway each side");
});
