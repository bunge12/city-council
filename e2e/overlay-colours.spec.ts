import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { generateTerrain, heightAt } from "../packages/sim/src/index";
import { canvasShot, frames, openCity, openSettings, overlayButton } from "./helpers";
import { decodePng, type Image } from "./png";
import { SEED, TOWERS_Z, trafficTownFile } from "./traffic-town";
import { cyclingTownFile } from "./cycling-town";
import { GATE, transitTownFile } from "./transit-town";

// Issue M5.5-04 (#657): at Balanced the frame goes through ambient
// occlusion, a colour grade and tone mapping, and the overlays are drawn
// over all three, so a legend's swatch is still its colour on the map. On
// the traffic town, with the zoning, land value and traffic overlays each in
// turn, from the district band and the city band, the canvas is read for
// pixels within a few levels of a colour the legend shows: the zoning and traffic legends' swatches, and any colour
// along the land value legend's bar, which mixes its stops in sRGB as the
// cells do. Each count is set against the same view with the overlay off,
// so ground that happens to be near a swatch does not pass for the overlay.
// The same views are counted at Low first, then at Balanced after a switch
// in the settings with no reload, and Balanced must find as many: an
// overlay drawn inside the grade and the tone mapping falls off its
// legend's colours. With the overlays left inside them on purpose, zoning
// fell from 82,581 pixels to none and land value from 203,657 to 36,867.
// Traffic's green alone stays within the tolerance graded, by chance.
//
// The transit overlay (M6-17) is counted on a town of its own, with two bus
// lines, on WebGL 2 and on WebGPU: its lines are drawn in the colours the
// line panel gives them, at Balanced, where the grade is. So is the cycling
// overlay (M6-16), on a town whose avenue has bike lanes.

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

// 960 by 600, not 1280 by 800 (#769): at Balanced in software a frame of the
// district band takes about a second at 1280 by 800, ambient occlusion and the
// grade costing by the pixel, and every wait, toggle and picture pays for it.
// The test took 4.7 of its 5 minutes on an EPYC 7763 and timed out on two pull
// requests. With 56% of the pixels it took 60 s against 84 s on the
// development container. Each count falls with the area, Low's and Balanced's
// alike, so the comparison holds and each stays over its least.
//
// Headed, with WebGPU as the walkthrough gets it (playwright.config.ts,
// city-hall.spec.ts), for the transit overlay's second backend. A headless
// page's pictures leave a WebGPU canvas out.
const WEBGPU_ARGS =
  process.platform === "linux"
    ? ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-webgpu-adapter=swiftshader", "--disable-gpu-watchdog"]
    : ["--enable-unsafe-webgpu"];
test.use({ viewport: { width: 960, height: 600 }, headless: false, channel: "chromium", launchOptions: { args: WEBGPU_ARGS } });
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

/** The colours the open legend shows: each swatch's, and the land value or cycling bar's stops. */
async function legendColours(page: Page): Promise<{ swatches: Rgb[]; bar: Rgb[] }> {
  const raw = await page.evaluate(() => {
    const swatches: string[] = [];
    const found = document.querySelectorAll(".zone-legend .swatch");
    for (let i = 0; i < found.length; i++) swatches.push(getComputedStyle(found[i]).backgroundColor);
    const scale = document.querySelector("#land-value-legend .scale, #cycling-legend .scale");
    return { swatches, bar: scale ? getComputedStyle(scale).backgroundImage : "" };
  });
  const bar = [...raw.bar.matchAll(/rgb\(\d+,\s*\d+,\s*\d+\)/g)].map((m) => rgbOf(m[0]));
  return { swatches: raw.swatches.map(rgbOf), bar };
}

/** Looks at (x, z) from `height` metres up, steeply in the city band, where the roads are lines a pixel or two wide. */
async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = ground(x, z);
  const back = height > 3000 ? 0.15 : 0.6;
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && (!["zoning", "landValue", "cycling"].includes(document.body.dataset["overlay"] ?? "") || document.body.dataset["cellsPending"] === "0"), null, { timeout: 120_000 });
  await frames(page, 4);
}

async function attach(testInfo: TestInfo, name: string, png: Buffer): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, png);
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/**
 * The overlays, each with how it is turned on and off, what says it is drawn,
 * the heights it is counted from, and the fewest pixels it must put in its
 * legend's colours. The cells fill the district band's view. Traffic is in
 * the legend's colours only on the city band's lines, a pixel or two wide:
 * the street and district bands light it on the road surface, at Low as at
 * Balanced. On the development container Balanced put 82,581, 203,657 and
 * 975 there at 1280 by 800, and Low the same to a pixel (#657); at 960 by 600
 * Low put 46,625, 114,937 and 467, and Balanced 46,854, 115,945 and 467 (#769). Since freight comes from the
 * daily balance (#949), the town of offices and homes trades nothing and its offices' freight goes only to shops,
 * which it has none of, so the avenue in from the stub carries no traffic and only the link avenue between the
 * districts is coloured: 133 pixels at Low and at Balanced, so traffic must put at least 100. Zoning from the city band
 * and traffic from the district band put none there at either preset, so
 * they are not counted: Balanced matching Low's none checks nothing, and
 * each view costs seconds of rendering on a slow runner (#737).
 */
const OVERLAYS = [
  { name: "zoning", toggle: (page: Page) => page.keyboard.press("k"), on: "zoning", heights: [900], least: 20_000 },
  { name: "land value", toggle: async (page: Page) => (await overlayButton(page, "landValue")).click(), on: "landValue", heights: [900, 3200], least: 20_000 },
  { name: "traffic", toggle: (page: Page) => page.keyboard.press("Digit7"), on: "traffic", heights: [3200], least: 100 },
] as const;

/**
 * Each overlay at each of its heights: the pixels in its legend's colours with it on, less those with it off. The
 * view with no overlay is taken once a height, for all the overlays counted there: the sim is held, so it is the same.
 */
async function countAll(page: Page, testInfo: TestInfo, preset: string, results: string[]): Promise<Map<string, number>> {
  const x = 5592;
  // Over the towers' district's north edge, the avenue from the offices coming in: the gap between the districts is
  // 1.6 km of open ground since M6-07, and its middle shows no zoning.
  const z = TOWERS_Z;
  const counts = new Map<string, number>();
  for (const height of HEIGHTS) {
    await look(page, x, z, height);
    const band = await page.evaluate(() => document.body.dataset["zoomBand"]);
    const off = decodePng(await canvasShot(page));
    for (const overlay of OVERLAYS) {
      if (!(overlay.heights as readonly number[]).includes(height)) continue;
      await page.locator("#view").focus();
      await overlay.toggle(page);
      await expect.poll(() => page.evaluate(() => document.body.dataset["overlay"])).toBe(overlay.on);
      if (overlay.on === "traffic") await expect.poll(() => page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
      await look(page, x, z, height);
      const legend = await legendColours(page);
      expect(legend.swatches.length + legend.bar.length, `${overlay.name}: the legend's colours`).toBeGreaterThan(1);
      const shot = await canvasShot(page);
      await attach(testInfo, `${overlay.name}, ${height} m up, ${band}, ${preset}`, shot);
      const on = legendPixels(decodePng(shot), legend);
      const without = legendPixels(off, legend);
      counts.set(`${overlay.name} ${height}`, Math.max(0, on - without));
      results.push(`${preset}, ${overlay.name}, ${height} m, ${band}: ${on} pixels in the legend's colours with the overlay on, ${without} with it off`);
      await page.locator("#view").focus();
      await overlay.toggle(page);
      await expect.poll(() => page.evaluate(() => document.body.dataset["overlay"])).toBe("");
    }
  }
  return counts;
}

/** Heights the overlays are counted from: the district band, and the city band, where traffic shows unlit. Each overlay names its own. */
const HEIGHTS = [900, 3200] as const;

test("at Balanced, the zoning, land value and traffic overlays each show their legend's colours on the map as at Low", async ({ page }, testInfo) => {
  const { bytes } = trafficTownFile();
  // The sim held: nothing grows or moves between the pictures.
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Traffic town", presetSettled: true, timeout: 120_000 });
  await page.mouse.move(5, 400);
  const results: string[] = [];
  const low = await countAll(page, testInfo, "Low", results);

  // To Balanced in the settings, with no reload, so every view is the same.
  await openSettings(page);
  await page.locator("#graphics-preset").selectOption("balanced");
  await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true" && document.body.dataset["preset"] === "balanced", null, { timeout: 120_000 });
  await page.keyboard.press("Escape");
  await page.mouse.move(5, 400);
  const pipeline = await page.evaluate(async () => (await window.cityCouncil.view).pipeline());
  expect(pipeline).toMatchObject({ on: true, occlusion: true, toneMapping: true, grade: true });
  const balanced = await countAll(page, testInfo, "Balanced", results);
  console.log(results.join("\n"));

  const report = results.join("\n");
  for (const overlay of OVERLAYS) {
    // Many pixels in the legend's colours at Balanced, from one view or the other.
    const best = Math.max(...overlay.heights.map((h) => balanced.get(`${overlay.name} ${h}`) ?? 0));
    expect(best, `${overlay.name}\n${report}`).toBeGreaterThan(overlay.least);
    // And as many as Low puts there from each view, to a few pixels of antialiasing: an overlay graded and tone
    // mapped falls off its legend's colours, and the count with it.
    for (const h of overlay.heights) {
      const want = low.get(`${overlay.name} ${h}`) ?? 0;
      expect(balanced.get(`${overlay.name} ${h}`) ?? 0, `${overlay.name}, ${h} m\n${report}`).toBeGreaterThanOrEqual(Math.floor(want * 0.95));
    }
  }
});

for (const backend of ["webgl2", "webgpu"] as const) {
  test(`at Balanced, the transit overlay draws each bus line in its colour in the line panel (${backend})`, async ({ page }, testInfo) => {
    const drawn = await openCity(page, transitTownFile().bytes, { query: `${backend === "webgl2" ? "webgl&" : ""}heldclock&preset=balanced`, name: "Transit town", presetSettled: true, timeout: 120_000 });
    test.skip(backend === "webgpu" && drawn !== "webgpu" && !process.env["CI"], "no WebGPU adapter on this machine");
    expect(drawn).toBe(backend);
    await page.mouse.move(5, 400);
    // The panel's swatch of each line, read once with the panel open.
    await page.locator("#lines-toggle").click();
    const colours = (await page.locator("#lines-list .line-swatch").evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor))).map(rgbOf);
    expect(colours.length).toBe(2);
    await page.locator("#lines-toggle").click();
    // Down the avenue between the homes and the workplaces, which both lines drive: open ground with nothing else in their colours.
    await look(page, GATE.x, 2250, 900);
    const off = decodePng(await canvasShot(page));
    await page.locator("#view").focus();
    await page.keyboard.press("Slash");
    await expect.poll(() => page.evaluate(() => document.body.dataset["overlay"])).toBe("transit");
    await frames(page, 4);
    const shot = await canvasShot(page);
    await attach(testInfo, `transit, 900 m up, balanced, ${backend}`, shot);
    const on = decodePng(shot);
    for (const [line, colour] of colours.entries()) {
      const legend = { swatches: [colour], bar: [] };
      const [with_, without] = [legendPixels(on, legend), legendPixels(off, legend)];
      console.log(`${backend}, line ${line}: ${with_} pixels in its colour with the overlay on, ${without} with it off`);
      // The avenue crosses the picture's 600 rows, and each line is over 5 pixels wide the way it is full: 3,000 pixels.
      expect(with_ - without, `line ${line} on ${backend}`).toBeGreaterThan(3000);
    }
  });
}

for (const backend of ["webgl2", "webgpu"] as const) {
  test(`at Balanced, the cycling overlay shows its legend's colours on the zones and on the road with bike lanes (${backend})`, async ({ page }, testInfo) => {
    const drawn = await openCity(page, cyclingTownFile({ lanes: true }).bytes, { query: `${backend === "webgl2" ? "webgl&" : ""}heldclock&preset=balanced`, name: "Cycling town", presetSettled: true, timeout: 120_000 });
    test.skip(backend === "webgpu" && drawn !== "webgpu" && !process.env["CI"], "no WebGPU adapter on this machine");
    expect(drawn).toBe(backend);
    await page.mouse.move(5, 400);
    // The homes' south edge and the avenue: zones with riders and, further down, zones with none. Then the whole avenue
    // from the city band, where a road is a line in the overlay's own colour; nearer, the road surface is lit.
    const views = [
      { height: 900, z: 1750 },
      { height: 3200, z: 2500 },
    ] as const;
    const off: Image[] = [];
    for (const v of views) {
      await look(page, GATE.x, v.z, v.height);
      off.push(decodePng(await canvasShot(page)));
    }
    await page.locator("#view").focus();
    await page.keyboard.press("Semicolon");
    await expect.poll(() => page.evaluate(() => document.body.dataset["overlay"])).toBe("cycling");
    const on: Image[] = [];
    for (const v of views) {
      await look(page, GATE.x, v.z, v.height);
      const shot = await canvasShot(page);
      await attach(testInfo, `cycling, ${v.height} m up, balanced, ${backend}`, shot);
      on.push(decodePng(shot));
    }
    const { swatches, bar } = await legendColours(page);
    const [none, , lane] = swatches;
    if (!none || !lane || swatches.length !== 3) throw new Error(`the legend has ${swatches.length} swatches, not no trips, painted and protected`);
    const counted = (view: number, legend: { swatches: Rgb[]; bar: Rgb[] }) => legendPixels(on[view] as Image, legend) - legendPixels(off[view] as Image, legend);
    const counts = {
      "zones with trips": counted(0, { swatches: [], bar }),
      "zones with none": counted(0, { swatches: [none], bar: [] }),
      "the protected lane": counted(1, { swatches: [lane], bar: [] }),
    };
    console.log(`${backend}: ${JSON.stringify(counts)}`);
    expect(counts["zones with trips"], "zones with trips").toBeGreaterThan(CYCLING_LEAST.zones);
    expect(counts["zones with none"], "zones with none").toBeGreaterThan(CYCLING_LEAST.zones);
    expect(counts["the protected lane"], "the protected lane").toBeGreaterThan(CYCLING_LEAST.lane);
  });
}

/** The fewest pixels in the cycling legend's colours: of the zones, in the district band, and of the avenue's line in the city band. The development container put 16,900, 13,400 and 570 there on WebGL 2. */
const CYCLING_LEAST = { zones: 5_000, lane: 200 } as const;
