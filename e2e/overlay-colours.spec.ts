import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { generateTerrain, heightAt } from "../packages/sim/src/index";
import { canvasShot, frames, openCity } from "./helpers";
import { decodePng, type Image } from "./png";
import { OFFICES_Z, SEED, TOWERS_Z, trafficTownFile } from "./traffic-town";

// Issue M5.5-04 (#657): at Balanced the frame goes through ambient
// occlusion, a colour grade and tone mapping, and the overlays are drawn
// over all three, so a legend's swatch is still its colour on the map. On
// the traffic town, with the zoning, land value and traffic overlays each in
// turn, the canvas is read for pixels within a few levels of a colour the
// legend shows: the zoning and traffic legends' swatches, and any colour
// along the land value legend's bar, which mixes its stops in sRGB as the
// cells do. Each count is set against the same view with the overlay off,
// so ground that happens to be near a swatch does not pass for the overlay.
// Under tone mapping and the grade, an overlay drawn inside them would be
// off every swatch by more than the tolerance.

type Rgb = readonly [number, number, number];
type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    view: Promise<{ trafficShown(): boolean; pipeline(): { on: boolean; occlusion: boolean; toneMapping: boolean; grade: boolean } }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void } }>;
  };
};
declare const document: {
  body: { dataset: Record<string, string | undefined> };
  querySelectorAll(selector: string): ArrayLike<unknown>;
  querySelector(selector: string): unknown;
};
declare function getComputedStyle(element: unknown): { backgroundColor: string; backgroundImage: string };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(300_000);

/** Levels on each channel a pixel may be off its legend colour. */
const TOLERANCE = 6;

const terrain = generateTerrain(SEED);
const ground = (x: number, z: number) => Math.max(heightAt(terrain, x, z), terrain.waterLevel);

/** `rgb(r, g, b)` or `#rrggbb` to bytes. */
function rgbOf(css: string): Rgb {
  const hex = /#([0-9a-f]{6})/i.exec(css);
  if (hex) {
    const n = parseInt(hex[1] ?? "0", 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css);
  if (!m) throw new Error(`not a colour: ${css}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Whether `p` is within the tolerance of a point on the straight line from `a` to `b`, in sRGB. */
function nearSegment(p: Rgb, a: Rgb, b: Rgb): boolean {
  const d: Rgb = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / length));
  return ([0, 1, 2] as const).every((k) => Math.abs(p[k] - (a[k] + d[k] * t)) <= TOLERANCE);
}

/** Pixels of `image` within the tolerance of a legend colour: one of `swatches`, or a point on the bar through `bar`'s stops. */
function legendPixels(image: Image, legend: { swatches: Rgb[]; bar: Rgb[] }): number {
  let n = 0;
  for (let k = 0; k < image.width * image.height * 4; k += 4) {
    const p: Rgb = [image.rgba[k] ?? 0, image.rgba[k + 1] ?? 0, image.rgba[k + 2] ?? 0];
    const swatch = legend.swatches.some((s) => ([0, 1, 2] as const).every((c) => Math.abs(p[c] - s[c]) <= TOLERANCE));
    const bar = legend.bar.some((a, i) => i > 0 && nearSegment(p, legend.bar[i - 1] ?? a, a));
    if (swatch || bar) n++;
  }
  return n;
}

/** The colours the open legend shows: each swatch's, and the land value bar's stops. */
async function legendColours(page: Page): Promise<{ swatches: Rgb[]; bar: Rgb[] }> {
  const raw = await page.evaluate(() => {
    const swatches: string[] = [];
    const found = document.querySelectorAll(".zone-legend .swatch");
    for (let i = 0; i < found.length; i++) swatches.push(getComputedStyle(found[i]).backgroundColor);
    const scale = document.querySelector("#land-value-legend .scale");
    return { swatches, bar: scale ? getComputedStyle(scale).backgroundImage : "" };
  });
  const bar = [...raw.bar.matchAll(/rgb\(\d+,\s*\d+,\s*\d+\)/g)].map((m) => rgbOf(m[0]));
  return { swatches: raw.swatches.map(rgbOf), bar };
}

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = ground(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.6], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && (!document.body.dataset["overlay"] || document.body.dataset["cellsPending"] === "0"), null, { timeout: 120_000 });
  await frames(page, 4);
}

async function attach(testInfo: TestInfo, name: string, png: Buffer): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, png);
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** The overlays, each with how it is turned on and off and what says it is drawn. */
const OVERLAYS = [
  { name: "zoning", toggle: (page: Page) => page.keyboard.press("k"), on: "zoning" },
  { name: "land value", toggle: (page: Page) => page.locator("#overlay-landValue").click(), on: "landValue" },
  { name: "traffic", toggle: (page: Page) => page.keyboard.press("Digit7"), on: "traffic" },
] as const;

test("at Balanced, the zoning, land value and traffic overlays each show their legend's colours on the map", async ({ page }, testInfo) => {
  const { bytes } = trafficTownFile();
  // The sim held: nothing grows or moves between the two pictures of a pair.
  await openCity(page, bytes, { query: "webgl&heldclock&preset=balanced", name: "Traffic town", presetSettled: true, timeout: 120_000 });
  const pipeline = await page.evaluate(async () => (await window.cityCouncil.view).pipeline());
  expect(pipeline).toMatchObject({ on: true, occlusion: true, toneMapping: true, grade: true });
  await page.mouse.move(5, 400);

  const x = 5592;
  const z = (OFFICES_Z + TOWERS_Z) / 2;
  const results: string[] = [];
  const counts: Record<string, number> = {};
  for (const overlay of OVERLAYS) {
    for (const height of [900, 3200]) {
      await look(page, x, z, height);
      const band = await page.evaluate(() => document.body.dataset["zoomBand"]);
      const off = decodePng(await canvasShot(page));
      await page.locator("#view").focus();
      await overlay.toggle(page);
      await expect.poll(() => page.evaluate(() => document.body.dataset["overlay"])).toBe(overlay.on);
      if (overlay.on === "traffic") await expect.poll(() => page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
      await look(page, x, z, height);
      const legend = await legendColours(page);
      expect(legend.swatches.length + legend.bar.length, `${overlay.name}: the legend's colours`).toBeGreaterThan(1);
      const shot = await canvasShot(page);
      await attach(testInfo, `${overlay.name}, ${height} m up, ${band}, Balanced`, shot);
      const on = legendPixels(decodePng(shot), legend);
      const without = legendPixels(off, legend);
      counts[overlay.name] = Math.max(counts[overlay.name] ?? 0, on - without);
      results.push(`${overlay.name}, ${height} m, ${band}: ${on} pixels in the legend's colours with the overlay on, ${without} with it off`);
      await page.locator("#view").focus();
      await overlay.toggle(page);
      await expect.poll(() => page.evaluate(() => document.body.dataset["overlay"])).toBe("");
    }
  }
  console.log(results.join("\n"));
  // Each overlay puts thousands of pixels in its legend's colours that were not before: from one view or the other, a
  // patch of cells or a few roads at least. An overlay graded and tone mapped puts next to none there.
  for (const overlay of OVERLAYS) expect(counts[overlay.name] ?? 0, `${overlay.name}\n${results.join("\n")}`).toBeGreaterThan(2000);
});
