import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CUSTOM_TYPE_BASE, createState, creditMilestones, fundCity, serialize, unlockMilestone, type SimState } from "../packages/sim/src/index";
import { groundAt, SEED } from "./road-fixtures";
import { canvasShot, frames, openCity } from "./helpers";

// Issue M5.6-07 (#818): the road builder panel. Shift R opens it. The player
// fills a class's slots, sees the sim's figures for the row, names the type
// and saves it with CreateRoadType. A row that breaks a rule cannot be
// saved, and the panel says which rule. A duplicate name is refused with
// the sim's reason. The city's own types are listed with what uses them,
// and Delete is disabled while anything does. The built-in types open
// read-only, and Copy fills the slots from one.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean; reason?: string }>;
    mirror: { state: { roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number>; segA: ArrayLike<number>; segB: ArrayLike<number>; nodeX: ArrayLike<number>; nodeZ: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(120_000);

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["ROAD_BUILDER_EVIDENCE_DIR"];

function city(highways = true): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + (highways ? 1 : 0));
  fundCity(state, 1_000_000_000);
  return state;
}

let shotNo = 0;
async function attach(page: Page, testInfo: TestInfo, name: string, canvasOnly = false): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  if (EVIDENCE && canvasOnly) await page.waitForTimeout(8_000);
  const png = canvasOnly ? await canvasShot(page) : await page.screenshot();
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

async function look(page: Page, x: number, z: number, height: number, back = 0.75): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

/** Fills the builder's slots left to right, in class `classId`. */
async function fillRow(page: Page, classId: string, kinds: string[]): Promise<void> {
  await page.locator(`#rb-class-${classId}`).click();
  for (const [i, kind] of kinds.entries()) {
    await page.locator(`#rb-slot-${i}`).click();
    await page.locator(`#rb-kind-${kind}`).click();
  }
}

const panel = (page: Page) => page.locator("#road-builder");
const problems = (page: Page) => page.locator("#rb-problems");
const save = (page: Page) => page.locator("#rb-save");

/** Ids of the live segments of type number `index`. */
const segmentsOf = (page: Page, index: number) =>
  page.evaluate((t) => {
    const r = window.cityCouncil.mirror.state?.roads;
    const out: number[] = [];
    if (!r) return out;
    for (let s = 0; s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === t) out.push(s);
    return out;
  }, index);

const EXIT = ["sidewalk", "parking", "lane", "lane", "parking", "sidewalk"];

test("the exit test's type is filled, saved, and a road of it is drawn with its parking lanes", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { name: "Builder" });
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
  await page.keyboard.press("Shift+KeyR");
  await expect(panel(page)).toBeVisible();
  await expect(page.locator("#rb-save-note")).toContainText("cannot be changed once it is saved");

  await fillRow(page, "medium", EXIT);
  const figures = page.locator("#rb-figures");
  await expect(figures).toHaveAttribute("data-lanes", "2");
  await expect(figures).toHaveAttribute("data-zoning", "LR");
  await expect(figures).toContainText("1 forward, 1 back");
  await expect(figures).toContainText("Signals where it meets another road");
  await expect(page.locator(".road-builder .rb-section").first()).toHaveAttribute("data-slots", "sidewalk,parking,lane-backward,lane-forward,parking,sidewalk");
  await page.locator("#rb-name").fill("Parking avenue");
  await attach(page, testInfo, "the exit test's row filled, with the sim's figures");
  await save(page).click();
  const row = page.locator('#rb-custom li[data-type="custom:1"]');
  await expect(row).toContainText("Parking avenue");
  await expect(row).toHaveAttribute("data-roads", "0");
  await attach(page, testInfo, "saved, and listed under your types");

  // The road tool offers custom types in part 2 (#818); the command builds one now.
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("BuildRoad", { from: { x: 4200, z: 4700 }, to: { x: 4500, z: 4700 }, type: "custom:1" }))).toMatchObject({ ok: true });
  await expect.poll(async () => (await segmentsOf(page, CUSTOM_TYPE_BASE)).length).toBeGreaterThan(0);
  await expect(row).toHaveAttribute("data-roads", "1");
  await page.keyboard.press("Shift+KeyR");
  await expect(panel(page)).toBeHidden();
  await page.mouse.move(10, 10);
  await look(page, 4350, 4700, 40, 1.2);
  await attach(page, testInfo, "a road of the new type at street zoom, parking either side", true);
  await look(page, 4350, 4700, 18, 0.01);
  await attach(page, testInfo, "the same road from above", true);
});

test("Save is disabled for each rule a row breaks, a duplicate name is refused, and Delete waits for the type to be unused", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { name: "Builder rules" });
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
  await page.keyboard.press("KeyR");
  await expect(page.locator("#road-builder-open")).toHaveAttribute("title", /Road builder.*Shift R/);
  await page.locator("#road-builder-open").click();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator("#road-builder-open")).toHaveAttribute("aria-expanded", "true");
  await attach(page, testInfo, "the road tray's + button opens the builder");
  // The road tool off, so its tray leaves the panel's lower half in view.
  await page.locator("#road-tool").click();
  await expect(page.locator("#road-builder-open")).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await page.locator("#rb-name").fill("Test road");

  await test.step("an empty class", async () => {
    await expect(problems(page)).toContainText("Fill the class: 4 slots still empty");
    await expect(save(page)).toBeDisabled();
  });

  await test.step("no lane", async () => {
    await fillRow(page, "small", ["sidewalk", "verge", "verge", "sidewalk"]);
    await expect(problems(page)).toHaveText("A road needs at least one lane");
    await expect(save(page)).toBeDisabled();
  });

  await test.step("lanes of two kinds: once a lane is in, the other lane kinds are disabled with the reason", async () => {
    await page.locator("#rb-slot-1").click();
    await page.locator("#rb-kind-lane").click();
    await page.locator("#rb-slot-2").click();
    await expect(page.locator("#rb-kind-highwayLane")).toBeDisabled();
    await expect(page.locator("#rb-kind-highwayLane")).toHaveAttribute("title", /every lane of a road is of one kind/);
  });

  await test.step("a direction's lanes apart, and traffic keeping right", async () => {
    await fillRow(page, "medium", ["sidewalk", "lane", "lane", "median", "lane", "sidewalk"]);
    await page.locator("#rb-slot-2").click();
    await page.locator("#rb-flip").click();
    await page.locator("#rb-slot-4").click();
    await page.locator("#rb-flip").click();
    await expect(problems(page)).toContainText("The backward lanes must sit together");
    await expect(save(page)).toBeDisabled();
    await attach(page, testInfo, "a row whose backward lanes sit apart cannot be saved");
  });

  await test.step("a half not filled", async () => {
    await fillRow(page, "small", ["sidewalk", "lane", "lane", "sidewalk"]);
    await page.locator("#rb-slot-3").click();
    await page.locator("#rb-split").click();
    await page.locator("#rb-slot-4").click();
    await page.locator("#rb-clear").click();
    await expect(problems(page)).toHaveText("Fill the class: a half slot still empty");
    await expect(save(page)).toBeDisabled();
    await page.locator("#rb-kind-verge").click();
    await expect(save(page)).toBeEnabled();
    await expect(page.locator(".road-builder .rb-section").first()).toHaveAttribute("data-slots", "sidewalk,lane-backward,lane-forward,sidewalk-half,verge-half");
  });

  await test.step("a duplicate name is refused with the sim's reason", async () => {
    await page.locator("#rb-name").fill("Street");
    await save(page).click();
    await expect(page.locator("#rb-reason")).toHaveText("There is already a road type called Street");
    await attach(page, testInfo, "a name a built-in type has is refused");
    await page.locator("#rb-name").fill("Verge street");
    await save(page).click();
    await expect(page.locator('#rb-custom li[data-type="custom:1"]')).toContainText("Verge street");
    await page.locator("#rb-name").fill("Spare street");
    await save(page).click();
    await expect(page.locator('#rb-custom li[data-type="custom:2"]')).toContainText("Spare street");
  });

  await test.step("Delete is disabled while a road uses the type, and an unused type deletes", async () => {
    expect(await page.evaluate(() => window.cityCouncil.sendCommand("BuildRoad", { from: { x: 4200, z: 4700 }, to: { x: 4400, z: 4700 }, type: "custom:1" }))).toMatchObject({ ok: true });
    const used = page.locator('#rb-custom li[data-type="custom:1"]');
    await expect(used).toHaveAttribute("data-roads", "1");
    await expect(used.locator(".rb-delete")).toBeDisabled();
    await expect(used.locator(".rb-delete")).toHaveAttribute("title", "Used by 1 road and 0 plan items");
    await used.scrollIntoViewIfNeeded();
    await attach(page, testInfo, "Delete disabled on the type a road uses");
    await page.locator('#rb-custom li[data-type="custom:2"] .rb-delete').click();
    await expect(page.locator('#rb-custom li[data-type="custom:2"]')).toHaveCount(0);
  });

  await test.step("bulldozed, the road no longer counts, and Delete still waits while an undo could build it again", async () => {
    const segments = await segmentsOf(page, CUSTOM_TYPE_BASE);
    const ends = await page.evaluate((ids) => {
      const r = window.cityCouncil.mirror.state?.roads;
      return ids.map((s) => {
        const a = r?.segA[s] ?? 0;
        const b = r?.segB[s] ?? 0;
        return [r?.nodeX[a] ?? 0, r?.nodeZ[a] ?? 0, r?.nodeX[b] ?? 0, r?.nodeZ[b] ?? 0];
      });
    }, segments);
    const payload = { segments, ends, types: segments.map(() => "custom:1") };
    expect(await page.evaluate((p) => window.cityCouncil.sendCommand("BulldozeRoad", p), payload)).toEqual({ ok: true });
    const used = page.locator('#rb-custom li[data-type="custom:1"]');
    await expect(used).toHaveAttribute("data-roads", "0");
    await expect(used.locator(".rb-delete")).toBeDisabled();
    await expect(used.locator(".rb-delete")).toHaveAttribute("title", /changes you can still undo/);
  });
});

test("a built-in type opens read-only, and Copy fills the slots from it", async ({ page }, testInfo) => {
  await openCity(page, serialize(city(false)), { name: "Builder copy" });
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
  await page.keyboard.press("Shift+KeyR");
  await page.locator('#rb-builtin li[data-type="oneWay3"] .rb-type-name').click();
  const view = page.locator("#rb-view");
  await expect(view).toHaveAttribute("data-type", "oneWay3");
  await expect(view.locator(".rb-section")).toHaveAttribute("data-slots", "sidewalk-half,lane-forward,lane-forward,lane-forward,sidewalk-half");
  await expect(page.locator("#rb-view-figures")).toContainText("3 lanes one way");
  await attach(page, testInfo, "the 3-lane one-way, read-only");
  await page.locator("#rb-copy").click();
  await expect(view).toHaveCount(0);
  await expect(page.locator(".road-builder .rb-section").first()).toHaveAttribute("data-slots", "sidewalk-half,lane-forward,lane-forward,lane-forward,sidewalk-half");
  await expect(page.locator("#rb-figures")).toHaveAttribute("data-lanes", "3");
  // Before highways open, the highway lane kinds say why.
  await page.locator("#rb-slot-1").click();
  await expect(page.locator("#rb-kind-highwayLane")).toBeDisabled();
  await expect(page.locator("#rb-kind-highwayLane")).toHaveAttribute("title", /locked/i);
  await attach(page, testInfo, "copied into the builder, highway lanes locked");
});
