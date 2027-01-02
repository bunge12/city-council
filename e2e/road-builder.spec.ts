import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CUSTOM_TYPE_BASE, createState, creditMilestones, deriveRoadType, fundCity, parseSlot, serialize, unlockMilestone, type SimState, type Slot } from "../packages/sim/src/index";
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
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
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

/** Where world point (x, z) on the ground is on the screen. */
const screenAt = (page: Page, x: number, z: number) =>
  page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, groundAt(x, z), z] as const);

async function hoverGround(page: Page, x: number, z: number): Promise<void> {
  const p = await screenAt(page, x, z);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await frames(page);
}

async function clickGround(page: Page, x: number, z: number): Promise<void> {
  await hoverGround(page, x, z);
  const p = await screenAt(page, x, z);
  await page.mouse.click(p.x, p.y);
  await frames(page);
}

/** A row as the builder fills it, a lane's direction as it comes: backward first, then forward. */
function rowOf(kinds: readonly string[]): Slot[] {
  let lanes = 0;
  return kinds.map((k) => parseSlot(k === "lane" ? (lanes++ === 0 ? "lane-backward" : "lane-forward") : k) as Slot);
}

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

  // Picked from the road tray's Medium tab, its width class (M5.6-08), the new type draws as any other.
  await page.keyboard.press("Shift+KeyR");
  await page.keyboard.press("KeyR");
  await page.locator("#road-size-medium").click();
  await page.locator("#road-type-custom-1").click();
  await look(page, 4350, 4700, 260, 0.6);
  await clickGround(page, 4250, 4700);
  await clickGround(page, 4450, 4700);
  await expect.poll(async () => (await segmentsOf(page, CUSTOM_TYPE_BASE)).length).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+KeyR");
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

test("Cancel, and closing the panel any other way, drops the row and the name", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { name: "Builder cancel" });
  const section = page.locator(".road-builder .rb-section").first();
  const ways: [string, () => Promise<void>][] = [
    ["Cancel", () => page.locator("#rb-cancel").click()],
    ["the close button", () => page.getByLabel("Close the road builder").click()],
    ["Shift R", () => page.keyboard.press("Shift+KeyR")],
    ["Escape", () => page.keyboard.press("Escape")],
  ];
  await page.keyboard.press("Shift+KeyR");
  for (const [way, close] of ways) {
    await test.step(way, async () => {
      await fillRow(page, "medium", EXIT);
      await page.locator("#rb-name").fill("Parking avenue");
      await page.locator("#rb-name").blur();
      if (way === "Cancel") await attach(page, testInfo, "a row half made, with Cancel beside Save");
      await close();
      await expect(panel(page)).toBeHidden();
      await page.keyboard.press("Shift+KeyR");
      await expect(page.locator("#rb-class-small")).toHaveAttribute("aria-pressed", "true");
      await expect(section).toHaveAttribute("data-slots", "empty,empty,empty,empty");
      await expect(page.locator("#rb-name")).toHaveValue("");
    });
  }
  await expect(page.locator("#rb-no-custom")).toBeVisible();
});

test("two custom types that differ by one slot are told apart in the road picker, and one previews at its width with its lanes", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { name: "Picker" });
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
  // The tabs are the three width classes, with no Custom tab (M5.6-08).
  await page.keyboard.press("KeyR");
  await expect(page.locator("#road-size-small")).toBeVisible();
  // The avenue, and the two with bus lanes and bike lanes (M6-02).
  await expect(page.locator("#road-size-medium .count")).toHaveText("3");
  await expect(page.locator("#road-size-custom")).toHaveCount(0);

  const VERGED = ["sidewalk", "verge", "lane", "lane", "parking", "sidewalk"];
  await page.keyboard.press("Shift+KeyR");
  await fillRow(page, "medium", EXIT);
  await page.locator("#rb-name").fill("Parking avenue");
  await save(page).click();
  await expect(page.locator('#rb-custom li[data-type="custom:1"]')).toBeVisible();
  await fillRow(page, "medium", VERGED);
  await page.locator("#rb-name").fill("Verge avenue");
  await save(page).click();
  await expect(page.locator('#rb-custom li[data-type="custom:2"]')).toBeVisible();
  await page.keyboard.press("Shift+KeyR");
  await expect(panel(page)).toBeHidden();

  // Both under the Medium tab, their width class, after the avenue, with their own names, pictures and prices.
  const tab = page.locator("#road-size-medium");
  await expect(tab).toContainText("Medium");
  await expect(tab.locator(".count")).toHaveText("5");
  await expect(page.locator("#road-size-custom")).toHaveCount(0);
  await tab.click();
  const parked = page.locator("#road-type-custom-1");
  const verged = page.locator("#road-type-custom-2");
  await expect(parked.locator(".road-card-name .label")).toHaveText("Parking avenue");
  await expect(verged.locator(".road-card-name .label")).toHaveText("Verge avenue");
  await expect(parked.locator(".road-picture")).toHaveAttribute("data-slots", "sidewalk,parking,lane-backward,lane-forward,parking,sidewalk");
  await expect(verged.locator(".road-picture")).toHaveAttribute("data-slots", "sidewalk,verge,lane-backward,lane-forward,parking,sidewalk");
  const price = (kinds: readonly string[]) => `$${Math.round(deriveRoadType("medium", rowOf(kinds)).buildCostPerMetre).toLocaleString("en-US")}/m`;
  expect(price(EXIT)).not.toBe(price(VERGED));
  await expect(parked.locator(".road-card-price")).toHaveText(price(EXIT));
  await expect(verged.locator(".road-card-price")).toHaveText(price(VERGED));
  await expect(parked.locator(".road-card-spec")).toHaveText(/^2 lanes · \d+ km\/h$/);
  await attach(page, testInfo, "the Medium tab with both types after the avenue, told apart by picture, name and price");

  // Picked, the type previews on the ground at its 18 m width, with the line between its two lanes.
  await verged.click();
  await expect(verged).toHaveAttribute("aria-pressed", "true");
  await look(page, 4350, 4700, 260, 0.6);
  await clickGround(page, 4280, 4700);
  await hoverGround(page, 4420, 4700);
  const readout = page.locator("#road-readout");
  await expect(readout).toHaveAttribute("data-ok", "true");
  await expect(readout).toHaveAttribute("data-type", "custom:2");
  await expect(readout).toHaveAttribute("data-width", "18");
  await expect(readout).toHaveAttribute("data-lane-lines", "0");
  await expect(readout).toContainText("Verge avenue");
  await attach(page, testInfo, "the verge avenue's preview at its width, its lane line down the middle");
  await clickGround(page, 4420, 4700);
  await expect.poll(async () => (await segmentsOf(page, CUSTOM_TYPE_BASE + 1)).length).toBeGreaterThan(0);
  expect(await segmentsOf(page, CUSTOM_TYPE_BASE)).toEqual([]);

  // The upgrade tool takes the same pick: the parking avenue over the road just built.
  await page.locator("#upgrade-tool").click();
  await page.locator("#road-size-medium").click();
  await parked.click();
  await clickGround(page, 4350, 4700);
  await expect.poll(async () => (await segmentsOf(page, CUSTOM_TYPE_BASE)).length).toBeGreaterThan(0);
  await page.mouse.move(10, 10);
  await look(page, 4350, 4700, 40, 1.2);
  await attach(page, testInfo, "upgraded to the parking avenue from the same picker", true);

  // A built-in type's preview draws its lanes too: a street's centre line.
  await page.locator("#road-build").click();
  await page.keyboard.press("KeyZ");
  await look(page, 4350, 4600, 260, 0.6);
  await clickGround(page, 4280, 4600);
  await hoverGround(page, 4420, 4600);
  await expect(readout).toHaveAttribute("data-type", "street");
  await expect(readout).toHaveAttribute("data-lane-lines", "0");
  await attach(page, testInfo, "a street's preview with its centre line");
});

test("a type with a bus lane and one with a bike lane are filled, saved and built, and a slot a rule forbids says why (M6-02)", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { name: "Builder side lanes" });
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
  await page.keyboard.press("Shift+KeyR");
  const section = page.locator(".road-builder .rb-section").first();

  await test.step("on a highway each is disabled with the sim's reason", async () => {
    await fillRow(page, "medium", ["shoulder", "highwayLane", "highwayLane", "highwayLane", "highwayLane", "shoulder"]);
    await page.locator("#rb-slot-0").click();
    await expect(page.locator("#rb-kind-busLane")).toBeDisabled();
    await expect(page.locator("#rb-kind-busLane")).toHaveAttribute("title", "A bus lane goes on a road only, not on a highway, a ramp or a roundabout");
    await expect(page.locator("#rb-kind-bikeLane")).toBeDisabled();
    await expect(page.locator("#rb-kind-bikeLane")).toHaveAttribute("title", "A bike lane goes on a road only, not on a highway, a ramp or a roundabout");
    await attach(page, testInfo, "both kinds disabled on a highway");
    // Emptied for the next row: while a lane is in this one, no other kind of lane goes in.
    for (let slot = 0; slot < 6; slot++) {
      await page.locator(`#rb-slot-${slot}`).click();
      await page.locator("#rb-clear").click();
    }
  });

  await test.step("a bus lane one way only, which runs the way of the lanes beside it", async () => {
    await fillRow(page, "medium", ["sidewalk", "parking", "lane", "lane", "busLane", "sidewalk"]);
    await expect(section).toHaveAttribute("data-slots", "sidewalk,parking,lane-backward,lane-forward,busLane-forward,sidewalk");
    await expect(page.locator("#rb-figures")).toHaveAttribute("data-lanes", "2");
    await page.locator("#rb-slot-4").click();
    await expect(page.locator("#rb-split")).toBeDisabled();
    await expect(page.locator("#rb-split")).toHaveAttribute("title", "A bus lane is always a whole slot");
    await attach(page, testInfo, "a row with a bus lane");
    await page.locator("#rb-name").fill("Bus avenue");
    await save(page).click();
    await expect(page.locator('#rb-custom li[data-type="custom:1"]')).toContainText("Bus avenue");
  });

  await test.step("bike lanes as halves", async () => {
    await fillRow(page, "small", ["sidewalk", "lane", "lane", "sidewalk"]);
    for (const slot of [3, 0]) {
      await page.locator(`#rb-slot-${slot}`).click();
      await page.locator("#rb-split").click();
    }
    await page.locator("#rb-slot-1").click();
    // A half has no room for a bus lane.
    await expect(page.locator("#rb-kind-busLane")).toBeDisabled();
    await page.locator("#rb-kind-bikeLane").click();
    await page.locator("#rb-slot-4").click();
    await page.locator("#rb-kind-bikeLane").click();
    await expect(section).toHaveAttribute("data-slots", "sidewalk-half,bikeLane-half,lane-backward,lane-forward,bikeLane-half,sidewalk-half");
    await attach(page, testInfo, "a row with bike lanes");
    await page.locator("#rb-name").fill("Bike street");
    await save(page).click();
    await expect(page.locator('#rb-custom li[data-type="custom:2"]')).toContainText("Bike street");
  });

  await test.step("a road of each is built", async () => {
    for (const [type, z] of [["custom:1", 4680], ["custom:2", 4720]] as const) {
      expect(await page.evaluate(([t, z]) => window.cityCouncil.sendCommand("BuildRoad", { from: { x: 4250, z }, to: { x: 4450, z }, type: t }), [type, z] as const)).toMatchObject({ ok: true });
    }
    for (const n of [0, 1]) await expect.poll(async () => (await segmentsOf(page, CUSTOM_TYPE_BASE + n)).length).toBeGreaterThan(0);
    await page.keyboard.press("Shift+KeyR");
    await expect(panel(page)).toBeHidden();
    await look(page, 4350, 4700, 60, 0.8);
    await attach(page, testInfo, "a road of each custom type", true);
  });
});
