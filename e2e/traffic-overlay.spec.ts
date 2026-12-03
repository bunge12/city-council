import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { TIME_BALANCE, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, generateTerrain, heightAt } from "../packages/sim/src/index";
import { TRAFFIC_SCALE } from "../packages/client/src/render/config";
import { frameTime } from "./measure";
import { frames, openCity } from "./helpers";
import { OFFICES_Z, SEED, TOWERS_Z, middleOf, ratioOf, trafficTownFile } from "./traffic-town";

// Issue #482: the traffic overlay. The traffic town (traffic-town.ts) is
// grown in Node for 210 game days with the daily assignment on, so every
// period has been routed, and opened with the worker's clock held: the sim
// steps only when the test says, so no landing can come between two reads
// (the issue's note). The test runs it a game day in the page, then turns
// the overlay on from its key: the avenue every commute crosses is over
// capacity in the morning peak and a back street among the towers is free.
// The evening peak colours the avenue differently. A click on the avenue
// opens its panel, which waits for the sim worker and then lists where its
// cars come from, the towers to the south, and go to, the offices and the
// outside connection to the north, each marked on the map. Screenshots of
// the overlay in each band and of the panel, and the frame time with the
// overlay on in each band at Low, go to the pull request.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    view: Promise<{ trafficTexel(seg: number): [number, number, number, number] | null; trafficShown(): boolean }>;
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(300_000);

const terrain = generateTerrain(SEED);
const ground = (x: number, z: number) => Math.max(heightAt(terrain, x, z), terrain.waterLevel);
const EVENING = 2;

/** sRGB hex to the linear RGB the road shaders read, as road-geometry.ts converts it. */
function linear(hex: number): number[] {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [f((hex >> 16) & 255), f((hex >> 8) & 255), f(hex & 255)];
}

/** The step of the scale whose colour segment `seg` is drawn in, by its texel, or "none" for the road's own colour. */
async function stepOf(page: Page, seg: number): Promise<string> {
  const texel = await page.evaluate(async (s) => (await window.cityCouncil.view).trafficTexel(s), seg);
  if (!texel || texel[3] === 0) return "none";
  for (const s of TRAFFIC_SCALE.steps) {
    const want = linear(s.colour);
    if (want.every((v, k) => Math.abs(v - (texel[k] ?? 0)) < 1e-5)) return s.label;
  }
  return `unknown ${texel.join(",")}`;
}

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = ground(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.6], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0", null, { timeout: 120_000 });
  await frames(page, 4);
}

async function screen(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, ground(x, z), z] as const);
}

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, await page.screenshot());
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test("the traffic overlay finds the avenue over capacity and a back street free, changes with the period, and says where the avenue's traffic goes", async ({ page }, testInfo) => {
  const { bytes, state, avenue, street } = trafficTownFile();
  // The town as Node grew it: the avenue past its capacity in the morning peak, the street nearly empty.
  expect(ratioOf(state, avenue, 0)).toBeGreaterThan(1.05);
  expect(ratioOf(state, street, 0)).toBeLessThan(0.3);
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Traffic town", timeout: 120_000 });

  // A game day in the page, with the job worker routing its period: the sim steps only now.
  const before = await page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1));
  await page.evaluate((steps) => window.cityCouncil.advance(steps), TIME_BALANCE.ticksPerDay);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1))).toBeGreaterThan(before);

  const mid = middleOf(state, avenue);
  const focus = { x: mid.x, z: mid.z + 60 };
  await look(page, focus.x, focus.z, 320);
  expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe("street");
  // In the street band the roads keep their own colours until the overlay is on.
  expect(await page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(false);
  await attach(page, testInfo, "1 the traffic town, street band, no overlay");

  // On from its key, with its button pressed, its legend and the morning peak picked.
  await expect(page.locator("#traffic-legend")).toHaveCount(0);
  await page.keyboard.press("Digit7");
  await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#traffic-legend")).toBeVisible();
  await expect(page.locator("#traffic-period-0")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
  // The cells are not drawn under it.
  expect(await page.evaluate(() => document.body.dataset["zoningOverlay"])).toBe("false");
  expect(await stepOf(page, avenue)).toBe("over capacity");
  expect(await stepOf(page, street)).toBe("free");
  await page.mouse.move(5, 400);
  await frames(page, 4);
  await attach(page, testInfo, "2 traffic overlay, morning peak, street band");

  // Pointing at the avenue gives its cars and capacity in the morning peak, as the copy holds them.
  const at = await screen(page, mid.x, mid.z);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  const readout = page.locator("#traffic-readout");
  await expect(readout).toBeVisible();
  await expect(readout).toHaveAttribute("data-segment", String(avenue));
  await expect(readout).toHaveAttribute("data-step", "over capacity");
  const volume = Number(await readout.getAttribute("data-volume"));
  const capacity = Number(await readout.getAttribute("data-capacity"));
  expect(volume / capacity).toBeGreaterThan(1);
  await expect(readout).toContainText("Avenue, morning peak");
  await expect(page.locator("#building-readout")).toHaveCount(0);

  // The evening peak: the commute home is spread over four hours, not three, so the avenue's colour changes.
  await page.locator("#traffic-period-2").click();
  await expect(page.locator("#traffic-period-2")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(() => document.body.dataset["trafficPeriod"])).toBe(String(EVENING));
  const evening = await stepOf(page, avenue);
  expect(evening).not.toBe("over capacity");
  expect(evening).not.toBe("none");
  expect(await stepOf(page, street)).toBe("free");
  // The pointer went to the picker; back over the avenue, the readout gives the evening's figures.
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await expect(readout).toHaveAttribute("data-step", evening);
  await expect(readout).toContainText("Avenue, evening peak");
  await page.mouse.move(5, 400);
  await frames(page, 4);
  await attach(page, testInfo, "3 traffic overlay, evening peak, street band");

  // Back to the morning, and a click on the avenue: the panel waits for the sim worker, then says where its cars come from and go to.
  await page.locator("#traffic-period-0").click();
  await expect.poll(() => stepOf(page, avenue)).toBe("over capacity");
  await page.mouse.click(at.x, at.y);
  const panel = page.locator("#traffic-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-segment", String(avenue));
  await expect(panel).toContainText("last day's routing");
  await expect(panel).toHaveAttribute("data-status", "done", { timeout: 60_000 });
  await expect(page.locator("#traffic-volume")).toHaveAttribute("data-volume", String(volume));
  const origins = page.locator("#traffic-origins li");
  const destinations = page.locator("#traffic-destinations li");
  await expect(origins.first()).toBeVisible();
  await expect(destinations.first()).toBeVisible();
  // Most of the morning's cars come from the towers, south of the avenue, and go north, to the offices or out of the city.
  const zoneMiddleZ = (place: string): number => {
    const [kind, id] = place.split(" ");
    if (kind === "outside") return 0;
    return (Math.floor(Number(id) / TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE;
  };
  const firstFrom = (await origins.first().getAttribute("data-place")) ?? "";
  const firstTo = (await destinations.first().getAttribute("data-place")) ?? "";
  expect(firstFrom).toMatch(/^zone /);
  expect(zoneMiddleZ(firstFrom)).toBeGreaterThan(mid.z);
  expect(zoneMiddleZ(firstFrom)).toBeGreaterThan(TOWERS_Z - TRAFFIC_ZONE_SIZE);
  expect(zoneMiddleZ(firstTo)).toBeLessThan(mid.z);
  expect(zoneMiddleZ(firstTo)).toBeLessThan(OFFICES_Z + 4 * 96 + TRAFFIC_ZONE_SIZE);
  // The cars over every pair of that routing are about the avenue's volume, which blends it with the days before.
  const pairsCars = Number(await page.locator("#traffic-pairs").getAttribute("data-cars"));
  expect(pairsCars).toBeGreaterThan(volume * 0.5);
  expect(pairsCars).toBeLessThan(volume * 1.5);
  // Each zone listed is marked on the map, once even when it is on both lists.
  const listed = new Set([...(await origins.evaluateAll((li) => li.map((l) => l.getAttribute("data-place")))), ...(await destinations.evaluateAll((li) => li.map((l) => l.getAttribute("data-place"))))]);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficMarks"] ?? 0))).toBe(listed.size);
  await page.mouse.move(5, 400);
  await look(page, mid.x, mid.z, 900);
  await attach(page, testInfo, "4 the avenue's panel, with where its traffic comes from and goes to marked");

  // Its close button puts it and its marks away.
  await page.locator("#traffic-panel .close").click();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficMarks"] ?? 0))).toBe(0);

  // The bands, overlay on, with the frame time at Low in each.
  const times: Record<string, number> = {};
  for (const [band, height] of [
    ["street", 320],
    ["district", 1400],
    ["city", 4200],
  ] as const) {
    await look(page, focus.x, focus.z, height);
    expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe(band);
    expect(await page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
    times[band] = await frameTime(page, 30);
    await attach(page, testInfo, `5 traffic overlay in the ${band} band`);
  }

  // With the overlay off, traffic still shows as colour in the district band, and on the city band's avenue lines, but not in the street band.
  await page.keyboard.press("Digit7");
  await expect(page.locator("#traffic-legend")).toHaveCount(0);
  const off: Record<string, number> = {};
  for (const [band, height, shown] of [
    ["street", 320, false],
    ["district", 1400, true],
    ["city", 4200, true],
  ] as const) {
    await look(page, focus.x, focus.z, height);
    expect(await page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(shown);
    off[band] = await frameTime(page, 30);
    if (band === "district") await attach(page, testInfo, "6 no overlay, district band: traffic as colour on the road");
  }
  const report = { overlayOn: times, overlayOff: off };
  writeFileSync(testInfo.outputPath("frame-times.json"), JSON.stringify(report, null, 2));
  await testInfo.attach("frame times at Low, ms", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
});
