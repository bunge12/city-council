import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { TIME_BALANCE, generateTerrain, heightAt, junctionSwitchAt, type JunctionSwitch } from "../packages/sim/src/index";
import { frames, openCity } from "./helpers";
import { SEED, TOWERS_Z, trafficTownFile } from "./traffic-town";

// Issue M5.7-20 (#1031): the traffic light tool, in the traffic town
// (traffic-town.ts). At its busiest lights the tool says lights cost less
// than yield signs would, and at a quiet junction the other way round. A
// click switches the junction, the lights on the map turn into signs, the
// road's own readout gives the new delay, and undo puts the lights back.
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

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: process.env["TRAFFIC_LIGHT_EVIDENCE_DIR"] ? 2 : 1 });
test.setTimeout(300_000);

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["TRAFFIC_LIGHT_EVIDENCE_DIR"];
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

test("the traffic light tool says what each choice costs at a busy and a quiet junction, and a click switches it", async ({ page }, testInfo) => {
  const { bytes, state } = trafficTownFile();
  const all: { node: number; x: number; z: number; now: JunctionSwitch }[] = [];
  for (let node = 0; node < state.roads.nodeFlags.length; node++) {
    const now = junctionSwitchAt(state, node, 0);
    if (now) all.push({ node, x: state.roads.nodeX[node] ?? 0, z: state.roads.nodeZ[node] ?? 0, now });
  }
  // The lights yield signs would be worst at, and the quietest junction inside the towers' district.
  const busy = all.filter((j) => j.now.type === "signals").sort((a, b) => b.now.seconds.priority - a.now.seconds.priority || a.node - b.node)[0];
  const quiet = all.filter((j) => j.now.type === "priority" && j.z > TOWERS_Z + 50).sort((a, b) => a.now.seconds.priority - b.now.seconds.priority || a.node - b.node)[0];
  if (!busy || !quiet) throw new Error("no lights or no yield signs in the traffic town");

  await openCity(page, bytes, { query: "webgl&heldclock", name: "Traffic lights", timeout: 120_000 });
  const readout = page.locator("#junction-tool-readout");
  const figure = async (name: string) => Number(await readout.getAttribute(name));

  await look(page, busy.x, busy.z, 75);
  await attach(page, testInfo, "the busy junction with the lights its roads give it");
  await page.keyboard.press("KeyR");
  await page.locator("#junction-tool").click();
  await expect(page.locator("#junction-tool")).toHaveAttribute("aria-pressed", "true");

  await test.step("at the busy junction the lights are the quicker choice", async () => {
    await point(page, busy.x, busy.z);
    await expect(readout).toHaveAttribute("data-node", String(busy.node));
    await expect(readout).toHaveAttribute("data-type", "signals");
    expect(await figure("data-signals")).toBeLessThan(await figure("data-priority"));
    await expect(readout).toContainText("Yield signs would add");
    await attach(page, testInfo, "the tool over the busy junction, before");
  });

  await test.step("a click takes the lights off, and undo puts them back", async () => {
    const at = await point(page, busy.x, busy.z);
    const before = await drawn(page);
    await page.mouse.click(at.x + 3, at.y + 3);
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect(readout).toHaveAttribute("data-type", "priority");
    await expect(readout).toContainText("Traffic lights would add");
    await expect.poll(async () => (await drawn(page))?.signals).toBeLessThan(before?.signals ?? 0);
    expect((await drawn(page))?.yields).toBeGreaterThan(before?.yields ?? Infinity);
    await frames(page, 6);
    await attach(page, testInfo, "the tool over the busy junction, after the click");
    await page.keyboard.press("Escape");
    await expect(readout).toHaveCount(0);
    await frames(page, 3);
    await attach(page, testInfo, "the busy junction with yield signs");
    await page.keyboard.press("Control+KeyZ");
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect.poll(async () => (await drawn(page))?.signals).toBe(before?.signals);
    await page.keyboard.press("Shift+KeyT");
    await point(page, busy.x, busy.z);
    await expect(readout).toHaveAttribute("data-type", "signals");
  });

  await test.step("at the quiet junction yield signs are the quicker choice, and a click puts lights on it", async () => {
    await look(page, quiet.x, quiet.z, 75);
    const at = await point(page, quiet.x, quiet.z);
    await expect(readout).toHaveAttribute("data-node", String(quiet.node));
    await expect(readout).toHaveAttribute("data-type", "priority");
    expect(await figure("data-priority")).toBeLessThan(await figure("data-signals"));
    await attach(page, testInfo, "the tool over a quiet junction, before");
    await page.mouse.click(at.x + 3, at.y + 3);
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect(readout).toHaveAttribute("data-type", "signals");
    await frames(page, 6);
    await attach(page, testInfo, "the tool over a quiet junction, after the click");
  });

  await test.step("the choice holds after the next day's traffic is worked out", async () => {
    await page.evaluate((steps) => window.cityCouncil.advance(steps), TIME_BALANCE.ticksPerDay);
    await expect(readout).toHaveAttribute("data-type", "signals");
    await expect(page.locator("#build-bar")).toBeVisible();
  });
});
