import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  createState,
  creditMilestones,
  fundCity,
  generateTerrain,
  heightAt,
  roadTypeIndex,
  serialize,
  step,
  submit,
  unlockMilestone,
  type SimState,
} from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { canvasShot, frames, openCity } from "./helpers";

// Issue M5.6-04 (#815): the large avenue, the 3-lane one-way and the one-way
// highway. Before highways open, the one-way highway's card is locked. In a
// city past them the player picks each new type by its key (Shift X, Shift C,
// Shift J) and draws it, then upgrades a street to a large avenue. Last, a
// highway that splits into two one-way highways at a merge, built in Node,
// seen from the street band and the district band.
//
// The cities are built in Node with the sim and saved paused, and the page
// holds the worker's clock (`?heldclock`), so the sim steps only when the
// spec says.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(180_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["MORE_ROAD_TYPES_EVIDENCE_DIR"];

/** A new city, funded, past the highway's milestone or just short of it. */
function city(highways: boolean): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + (highways ? 1 : 0));
  fundCity(state, 1_000_000_000);
  return state;
}

let seq = 0;
/** Builds `payload` in Node, stepping until it applies, and throws on a refusal. */
function build(state: SimState, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload });
  if (!result.ok) throw new Error(`fixture road ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

const at = (x: number, z: number) => ({ x, z });

async function look(page: Page, x: number, z: number, height: number, back = 0.75): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

let shotNo = 0;
/** A screenshot for the pull request: the page, or the canvas alone. */
async function attach(page: Page, testInfo: TestInfo, name: string, canvasOnly = false): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  // Sidewalks and street lights are a second pass a few seconds after the roads: the evidence waits for them.
  if (EVIDENCE && canvasOnly) await page.waitForTimeout(8_000);
  const png = canvasOnly ? await canvasShot(page) : await page.screenshot();
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** How many live segments of type `id` the page's copy holds. */
const builtOf = (page: Page, id: string) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    if (!r) return 0;
    let n = 0;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, roadTypeIndex(id));

/** Where each new type is drawn: on seed 2026's gentle ground near z 2800, where highways.spec.ts draws its highway. */
const DRAWN = [
  { id: "largeAvenue", key: "Shift+KeyX", title: "Large avenue (Shift X)", z: 2500 },
  { id: "oneWay3", key: "Shift+KeyC", title: "3-lane one-way (Shift C)", z: 2650 },
  { id: "highwayOneWay", key: "Shift+KeyJ", title: "One-way highway (Shift J)", z: 2800 },
] as const;
const STREET_Z = 2950;

test("the large avenue, 3-lane one-way and one-way highway are picked by key, drawn, and a street upgrades to a large avenue", async ({ page }, testInfo) => {
  await test.step("before highways open, the one-way highway's card is locked and the other two are not", async () => {
    await openCity(page, serialize(city(false)), { query: "webgl&heldclock", name: "Before highways" });
    await page.keyboard.press("KeyR");
    // A locked type's key picks nothing, so the tab is opened by hand: the one-way highway is 12 m, so Small (M5.6-08).
    await page.locator("#road-size-small").click();
    await expect(page.locator("#road-type-highwayOneWay")).toHaveAttribute("data-locked", "true");
    await page.keyboard.press("Shift+KeyC");
    await expect(page.locator("#road-type-oneWay3")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#road-type-oneWay3")).not.toHaveAttribute("data-locked", "true");
    await page.keyboard.press("Shift+KeyX");
    await expect(page.locator("#road-type-largeAvenue")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#road-type-largeAvenue")).not.toHaveAttribute("data-locked", "true");
    // The large avenue is 24 m, so it opens the Large tab (M5.6-08).
    await expect(page.locator("#road-size-large")).toHaveAttribute("aria-selected", "true");
    await attach(page, testInfo, "the large tab, the large avenue picked by Shift X");
    await page.locator("#road-size-small").click();
    await attach(page, testInfo, "the small tab before highways, the one-way highway locked");
  });

  await test.step("each type is picked by its key and drawn", async () => {
    const state = city(true);
    build(state, { from: at(4000, STREET_Z), to: at(4400, STREET_Z), type: "street" });
    await openCity(page, serialize(state), { query: "webgl&heldclock", name: "More road types" });
    await look(page, 4200, 2725, 520);
    await page.keyboard.press("KeyR");
    for (const { id, key, title, z } of DRAWN) {
      await page.keyboard.press(key);
      const card = page.locator(`#road-type-${id}`);
      await expect(card).toHaveAttribute("aria-pressed", "true");
      await expect(card).not.toHaveAttribute("data-locked", "true");
      await expect(card).toHaveAttribute("title", title);
      const a = await screenAt(page, 4000, z);
      const b = await screenAt(page, 4400, z);
      await page.mouse.click(a.x, a.y);
      await page.mouse.move(b.x, b.y, { steps: 8 });
      await frames(page, 3);
      await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
      await page.mouse.click(b.x, b.y);
      await frames(page, 2);
      await page.evaluate(() => window.cityCouncil.advance(1));
      await expect.poll(() => builtOf(page, id)).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
    }
    // Plain X still picks the avenue.
    await page.keyboard.press("KeyX");
    await expect(page.locator("#road-type-avenue")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.mouse.move(10, 10);
    await frames(page, 4);
    await attach(page, testInfo, "a large avenue, a 3-lane one-way and a one-way highway drawn, and a street", true);
  });

  await test.step("the upgrade tool turns the street into a large avenue", async () => {
    await look(page, 4200, STREET_Z, 320);
    await page.keyboard.press("KeyV");
    await page.keyboard.press("Shift+KeyX");
    await expect(page.locator("#upgrade-tool")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#road-type-largeAvenue")).toHaveAttribute("aria-pressed", "true");
    const before = await builtOf(page, "largeAvenue");
    // Shift takes the whole segment (issue 86).
    await page.keyboard.down("Shift");
    const p = await screenAt(page, 4200, STREET_Z);
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await frames(page, 3);
    const readout = page.locator("#edit-readout");
    await expect(readout).toHaveAttribute("data-kind", "upgrade");
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toContainText(/^Upgrade to large avenue/);
    await attach(page, testInfo, "the upgrade preview of the street to a large avenue");
    await page.mouse.click(p.x, p.y);
    await page.keyboard.up("Shift");
    await frames(page, 2);
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect.poll(() => builtOf(page, "street")).toBe(0);
    expect(await builtOf(page, "largeAvenue")).toBeGreaterThan(before);
    await page.keyboard.press("Escape");
    await page.mouse.move(10, 10);
    await frames(page, 4);
    const close = [...DRAWN.map((d) => ({ id: d.id, z: d.z })), { id: "largeAvenue-upgraded", z: STREET_Z }];
    for (const { id, z } of close) {
      await look(page, 4200, z, 60, 1.2);
      await attach(page, testInfo, `${id} at street zoom`, true);
    }
    await look(page, 4200, 2725, 1100);
    await attach(page, testInfo, "the four roads at district zoom, the street now a large avenue", true);
  });

  await test.step("a highway splits into two one-way highways at a merge, at street and district zoom", async () => {
    const state = city(true);
    build(state, { from: at(3700, 2800), to: at(4100, 2800), type: "highway" });
    // Traffic keeps right: eastbound leaves on the south side (+z), westbound joins from the north.
    build(state, { from: at(4100, 2800), to: at(4500, 2960), type: "highwayOneWay" });
    build(state, { from: at(4500, 2640), to: at(4100, 2800), type: "highwayOneWay" });
    await openCity(page, serialize(state), { query: "webgl&heldclock", name: "Highway split" });
    await expect.poll(() => builtOf(page, "highwayOneWay")).toBe(2);
    await look(page, 4150, 2800, 140, 0.9);
    await attach(page, testInfo, "a highway splitting into two one-way highways, street zoom", true);
    await look(page, 4100, 2800, 1100);
    await attach(page, testInfo, "the same split, district zoom", true);
  });
});
