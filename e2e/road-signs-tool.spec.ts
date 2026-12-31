import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { TIME_BALANCE, generateTerrain, heightAt, junctionSwitchAt, type JunctionSwitch } from "../packages/sim/src/index";
import { frames, openCity } from "./helpers";
import { SEED, TOWERS_Z, trafficTownFile } from "./traffic-town";

// Issues M5.7-20 (#1031) and M6-25 (#1098): the road signs tool, in the
// traffic town (traffic-town.ts). A click on a junction opens its card. At
// the busiest lights the card says lights cost less than yield signs would,
// and at a quiet junction the other way round. Where one road carries most
// of the cars a main road beats both: picking it leaves signs only on the
// roads that yield, and the card moves it to another two roads. Undo puts
// the lights back.
//
// The worker's clock is held, so the sim steps only when the spec says.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    view: Promise<{ roadStats(): { signals: number; yields: number } | null }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: process.env["ROAD_SIGNS_EVIDENCE_DIR"] ? 2 : 1 });
test.setTimeout(300_000);

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["ROAD_SIGNS_EVIDENCE_DIR"];
const terrain = generateTerrain(SEED);
const ground = (x: number, z: number) => Math.max(heightAt(terrain, x, z), terrain.waterLevel);

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = ground(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.7], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0", null, { timeout: 120_000 });
  await frames(page, 4);
}

async function point(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const at = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, ground(x, z), z] as const);
  await page.mouse.move(at.x + 3, at.y + 3, { steps: 4 });
  await frames(page, 3);
  return at;
}

/** The junctions' lights and signs drawn across the city, one for each road that brings traffic in. */
const drawn = (page: Page) => page.evaluate(async () => (await window.cityCouncil.view).roadStats());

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

test("the road signs tool gives a junction lights, yield signs or a main road, and says what each costs there", async ({ page }, testInfo) => {
  const { bytes, state } = trafficTownFile();
  const all: { node: number; x: number; z: number; now: JunctionSwitch }[] = [];
  for (let node = 0; node < state.roads.nodeFlags.length; node++) {
    const now = junctionSwitchAt(state, node, 0);
    if (now) all.push({ node, x: state.roads.nodeX[node] ?? 0, z: state.roads.nodeZ[node] ?? 0, now });
  }
  // The lights yield signs would be worst at, and the quietest junction inside the towers' district.
  const busy = all.filter((j) => j.now.type === "signals").sort((a, b) => b.now.seconds.priority - a.now.seconds.priority || a.node - b.node)[0];
  const quiet = all.filter((j) => j.now.type === "priority" && j.z > TOWERS_Z + 50).sort((a, b) => a.now.seconds.priority - b.now.seconds.priority || a.node - b.node)[0];
  // The junction a main road helps most, against the better of the other two.
  const gain = ({ now: { seconds } }: { now: JunctionSwitch }) => Math.min(seconds.signals, seconds.priority) - seconds.mainRoad;
  const lopsided = all.filter((j) => j.now.type === "signals" && j.now.mains.length > 1).sort((a, b) => gain(b) - gain(a) || a.node - b.node)[0];
  if (!busy || !quiet || !lopsided) throw new Error("no lights or no yield signs in the traffic town");
  expect(gain(lopsided)).toBeGreaterThan(1);

  await openCity(page, bytes, { query: "webgl&heldclock", name: "Road signs", timeout: 120_000 });
  const readout = page.locator("#junction-tool-readout");
  const card = page.locator("#junction-card");
  const choice = (type: string) => page.locator(`#junction-${type}`);
  const seconds = async (type: string) => Number(await choice(type).getAttribute("data-seconds"));
  /** Clicks the junction at (x, z), which opens its card. */
  const open = async (j: { node: number; x: number; z: number }) => {
    const at = await point(page, j.x, j.z);
    await expect(readout).toHaveAttribute("data-node", String(j.node));
    await page.mouse.click(at.x + 3, at.y + 3);
    await expect(card).toHaveAttribute("data-node", String(j.node));
  };
  const pick = async (type: string) => {
    await choice(type).click();
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect(card).toHaveAttribute("data-type", type);
    await expect(choice(type)).toHaveAttribute("aria-pressed", "true");
  };

  await look(page, busy.x, busy.z, 75);
  await attach(page, testInfo, "the busy junction with the lights its roads give it");
  await page.keyboard.press("KeyR");
  await expect(page.locator("#junction-tool")).toContainText("Road signs");
  await page.locator("#junction-tool").click();
  await expect(page.locator("#junction-tool")).toHaveAttribute("aria-pressed", "true");

  await test.step("at the busy junction the lights beat yield signs, and undo puts them back", async () => {
    await point(page, busy.x, busy.z);
    await expect(readout).toHaveAttribute("data-type", "signals");
    await expect(readout).toContainText("Traffic lights");
    await attach(page, testInfo, "the tool over the busy junction");
    await open(busy);
    await expect(readout, "the card says it all").toHaveCount(0);
    expect(await seconds("signals")).toBeLessThan(await seconds("priority"));
    await attach(page, testInfo, "the card of the busy junction");
    const before = await drawn(page);
    await pick("priority");
    await expect.poll(async () => (await drawn(page))?.signals).toBeLessThan(before?.signals ?? 0);
    expect((await drawn(page))?.yields).toBeGreaterThan(before?.yields ?? Infinity);
    await page.keyboard.press("Control+KeyZ");
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect.poll(async () => (await drawn(page))?.signals).toBe(before?.signals);
    await expect(card).toHaveAttribute("data-type", "signals");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(page.locator("#junction-tool"), "Escape closes the card first").toHaveAttribute("aria-pressed", "true");
  });

  await test.step("where one road carries most of the cars a main road is the quickest, and only the other roads get signs", async () => {
    await look(page, lopsided.x, lopsided.z, 75);
    await open(lopsided);
    expect(await seconds("mainRoad")).toBeLessThan(Math.min(await seconds("signals"), await seconds("priority")));
    await attach(page, testInfo, "the junction before it has a main road");
    const before = await drawn(page);
    await pick("mainRoad");
    await expect(card).toContainText("No wait on the main road");
    await expect.poll(async () => (await drawn(page))?.signals).toBeLessThan(before?.signals ?? 0);
    // Each main road takes two of the junction's signs away.
    const gone = (before?.signals ?? 0) - ((await drawn(page))?.signals ?? 0);
    expect(((await drawn(page))?.yields ?? 0) - (before?.yields ?? 0)).toBeLessThan(gone);
    await frames(page, 6);
    await attach(page, testInfo, "the junction with a main road");
    const side = await card.getAttribute("data-side");
    await page.locator("#junction-main-next").click();
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect(card).not.toHaveAttribute("data-side", side ?? "");
    await expect(card).toHaveAttribute("data-type", "mainRoad");
    await frames(page, 6);
    await attach(page, testInfo, "the main road moved to another two roads");
    await page.keyboard.press("Control+KeyZ");
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect(card).toHaveAttribute("data-side", side ?? "");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.locator("#junction-tool"), "the tray closes with the tool").toHaveCount(0);
    await look(page, lopsided.x, lopsided.z, 45);
    await attach(page, testInfo, "the signs at a junction with a main road");
    await page.keyboard.press("Shift+KeyT");
  });

  await test.step("at the quiet junction yield signs beat lights", async () => {
    await look(page, quiet.x, quiet.z, 75);
    await open(quiet);
    await expect(card).toHaveAttribute("data-type", "priority");
    expect(await seconds("priority")).toBeLessThan(await seconds("signals"));
    await attach(page, testInfo, "the card of a quiet junction");
    await pick("signals");
  });

  await test.step("the choices hold after the next day's traffic is worked out", async () => {
    await page.evaluate((steps) => window.cityCouncil.advance(steps), TIME_BALANCE.ticksPerDay);
    await expect(card).toHaveAttribute("data-type", "signals");
    await look(page, lopsided.x, lopsided.z, 75);
    await open(lopsided);
    await expect(card).toHaveAttribute("data-type", "mainRoad");
    await expect(page.locator("#build-bar")).toBeVisible();
  });
});
