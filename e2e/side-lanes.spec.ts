import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { PRESETS } from "../packages/client/src/render/config";
import { createState, creditMilestones, fundCity, generateTerrain, heightAt, roadTypeIndex, serialize, type SimState } from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { canvasShot, frames, openCity, settle } from "./helpers";
import { decodePng, type Image } from "./png";

// Issue M6-02 (#1056): bus lanes and bike lanes drawn. The player picks the
// three new types on their cards, under their width class, and draws them.
// Then, at each preset on each backend, the page builds one of each type and
// takes a picture: a bus lane is red, a bike lane green, and "BUS" and the
// bicycle are painted in them at Balanced and High and not at Low.
//
// It runs in the `roads` project, headed with WebGPU on (playwright.config.ts).
// The page holds the worker's clock (`?heldclock`), so the sim steps only
// when the spec says.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean; reason?: string }>;
    mirror: { state: { roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number> } } | null };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
// Stops a hang: a page load with the whole map, on a machine that may have no GPU.
test.setTimeout(240_000);

const terrain = generateTerrain(SEED);
const X0 = 4100;
const X1 = 4300;
/** The three types, each on its own line of seed 2026's gentle ground, and where a lane of each lies right of its centre line. */
const TYPES = [
  { id: "streetBike", z: 2620, size: "small", lane: 3.75, colour: "green" },
  { id: "avenueBus", z: 2660, size: "medium", lane: 4.5, colour: "red" },
  { id: "avenueBike", z: 2700, size: "medium", lane: 4.7, colour: "green" },
] as const;

function city(): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  return state;
}

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["SIDE_LANES_EVIDENCE_DIR"];

async function attach(testInfo: TestInfo, name: string, png: Buffer): Promise<void> {
  const file = `${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

async function look(page: Page, position: Vec3, target: Vec3): Promise<void> {
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [position, target] as const);
}

const screenAt = (page: Page, x: number, z: number) =>
  page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, heightAt(terrain, x, z), z] as const);

/** How many live segments of type `id` the page's copy holds. */
const builtOf = (page: Page, id: string) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    let n = 0;
    for (let s = 0; r && s < r.segFlags.length; s++) if (((r.segFlags[s] ?? 0) & 1) !== 0 && r.segType[s] === type) n++;
    return n;
  }, roadTypeIndex(id));

test("the three types with bus and bike lanes are picked on their cards and drawn", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock&preset=low", name: "Side lanes" });
  const g = groundAt(4200, 2660);
  await look(page, [4200, g + 230, 2840], [4200, g, 2670]);
  await frames(page, 4);
  await page.keyboard.press("KeyR");
  for (const { id, z, size } of TYPES) {
    await page.locator(`#road-size-${size}`).click();
    await page.locator(`#road-type-${id}`).click();
    await expect(page.locator(`#road-type-${id}`)).toHaveAttribute("aria-pressed", "true");
    if (id === "avenueBus") await attach(testInfo, "tray", await page.screenshot());
    const a = await screenAt(page, X0, z);
    const b = await screenAt(page, X1, z);
    await page.mouse.click(a.x, a.y);
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await frames(page, 3);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
    await page.mouse.click(b.x, b.y);
    await frames(page, 2);
    await page.evaluate(() => window.cityCouncil.advance(1));
    await expect.poll(() => builtOf(page, id)).toBe(1);
  }
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await attach(testInfo, "drawn", await canvasShot(page));
});

/** The pixels of both lanes `offset` metres from the centre line of the road at `z`, a sample every 5 cm along the middle 80 m, on five lines over the middle 80 cm of each. */
async function inLanes(page: Page, image: Image, z: number, offset: number): Promise<[number, number, number][]> {
  const points: Vec3[] = [];
  for (const side of [-1, 1]) {
    for (const across of [-0.4, -0.2, 0, 0.2, 0.4]) {
      const at = z + side * (offset + across);
      for (let k = 0; k < 1600; k++) points.push([4160 + k * 0.05, heightAt(terrain, 4160 + k * 0.05, at), at]);
    }
  }
  const places = await page.evaluate(async (list) => {
    const camera = await window.cityCouncil.camera;
    return list.map(([x, y, z]) => camera.project(x, y, z));
  }, points);
  const out: [number, number, number][] = [];
  for (const p of places) {
    const i = (Math.round(p.y) * image.width + Math.round(p.x)) * 4;
    if (p.x < 0 || p.y < 0 || p.x >= image.width || p.y >= image.height) continue;
    out.push([image.rgba[i] ?? 0, image.rgba[i + 1] ?? 0, image.rgba[i + 2] ?? 0]);
  }
  return out;
}

for (const { name, query } of [
  { name: "default backend", query: "" },
  { name: "?webgl", query: "webgl&" },
] as const) {
  for (const preset of PRESETS) {
    test(`each type is built and drawn at ${preset} (${name})`, async ({ page }, testInfo) => {
      await openCity(page, serialize(city()), { query: `${query}heldclock&preset=${preset}`, name: "Side lanes", timeout: 180_000 });
      for (const { id, z } of TYPES) {
        const sent = page.evaluate(([type, x0, x1, z]) => window.cityCouncil.sendCommand("BuildRoad", { from: { x: x0, z }, to: { x: x1, z }, type }), [id, X0, X1, z] as const);
        await page.evaluate(() => window.cityCouncil.advance(1));
        expect(await sent).toMatchObject({ ok: true });
        await expect.poll(() => builtOf(page, id)).toBe(1);
      }
      for (const { id, z, lane, colour } of TYPES) {
        const g = groundAt(4200, z);
        // As near as the camera goes, and nearly straight down, so the lane is open to view along its length.
        await look(page, [4200, g + 62, z + 14], [4200, g, z]);
        await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true", null, { timeout: 180_000 });
        await settle(page);
        const png = await canvasShot(page);
        await attach(testInfo, `${id} ${preset} ${query === "" ? "webgpu" : "webgl2"}`, png);
        const pixels = await inLanes(page, decodePng(png), z, lane);
        expect(pixels.length, id).toBeGreaterThan(10_000);
        const coloured = pixels.filter(([r, green, b]) => (colour === "red" ? r > 1.25 * green && r > 1.25 * b : green > 1.08 * r && green > 1.08 * b)).length;
        // Street trees stand over part of the lane above Low.
        expect(coloured / pixels.length, `${id}'s lane is ${colour}`).toBeGreaterThan(0.3);
        // Paint is pale in every channel, where a lane, a tree and a street light's arm are not.
        const painted = pixels.filter((p) => Math.min(...p) > 140).length;
        if (preset === "low") expect(painted, `${id} has no marks at Low`).toBe(0);
        else expect(painted, `${id} has its marks at ${preset}`).toBeGreaterThan(10);
      }
    });
  }
}
