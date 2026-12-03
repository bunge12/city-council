import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { BUILDINGS_BALANCE, BUILDING_TYPES, buildingFreightDelay, buildingIdLimit, buildingPeople, generateTerrain, heightAt, homeCommute, isBuilding, type SimState } from "../packages/sim/src/index";
import { AVENUE_NORTH, AVENUE_SOUTH, SEED, commuteTown } from "./commute-fixtures";
import { frames, openCity, settle } from "./helpers";

// M5-21 (#485): the average commute in the statistics panel, the commute
// part of the residential bar's tooltip, a home's commute and a factory's
// freight delay in the hover readout, and when the traffic was last worked
// out. The commute town (commute-fixtures.ts): homes and workplaces at the
// two ends of one avenue. It grows a month on clear roads and takes a
// monthly sample; then its avenue is congested for 40 game days, so the
// next sample of the average commute is higher. It opens paused, so every
// figure read here is the one it was saved with.

const SCREENSHOTS = join("test-results", "commute-statistics");

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
    view: Promise<{ buildingTop(id: number): { x: number; y: number; z: number } | null }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

const terrain = generateTerrain(SEED);
const groundAt = (x: number, z: number) => Math.max(heightAt(terrain, x, z), terrain.waterLevel);

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  await settle(page, { timeout: 60_000 });
  mkdirSync(SCREENSHOTS, { recursive: true });
  const body = await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
  await info.attach(name, { body, contentType: "image/png" });
}

/** Looks at (x, z) from the south and waits for the buildings to settle. */
async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.75], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0" && document.body.dataset["buildingsSettled"] === "true", null, { timeout: 60_000 });
  await frames(page, 4);
}

/** Hovers building `id` with no tool on and waits for its readout. */
async function hover(page: Page, id: number): Promise<void> {
  const top = await page.evaluate(async (b) => (await window.cityCouncil.view).buildingTop(b), id);
  if (!top) throw new Error(`building ${id} is not drawn`);
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [top.x, top.y - 1, top.z] as const);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await expect(page.locator("#building-readout")).toHaveAttribute("data-building", String(id));
}

/** The y of each point of the graph's line, oldest first: smaller is higher. */
async function lineHeights(page: Page): Promise<number[]> {
  const d = (await page.locator("#stats-line").getAttribute("d")) ?? "";
  return [...d.matchAll(/[ML][\d.]+,([\d.]+)/g)].map((m) => Number(m[1]));
}

/** Whether a building of type `type` offers factory jobs, as the readout's `shipsFreight` reads it. */
function shipsFreight(type: number): boolean {
  const t = BUILDING_TYPES[type];
  return !!t && t.jobsPerCell > 0 && (BUILDINGS_BALANCE.jobMix[t.zone]?.[t.density - 1]?.industrial ?? 0) > 0;
}

/** The home with the most people whose workers commute, and the factory with the most freight delay. */
function picks(city: SimState): { home: number; factory: number } {
  let home = -1;
  let factory = -1;
  for (let id = 0; id < buildingIdLimit(city.buildings); id++) {
    if (!isBuilding(city.buildings, id)) continue;
    const type = city.buildings.type[id] ?? -1;
    if ((BUILDING_TYPES[type]?.residents[1] ?? 0) > 0) {
      const c = homeCommute(city, id);
      if (c.ok && c.workers > 0 && (home < 0 || buildingPeople(city, id) > buildingPeople(city, home))) home = id;
    } else if (shipsFreight(type) && (factory < 0 || buildingFreightDelay(city, id) > buildingFreightDelay(city, factory))) factory = id;
  }
  if (home < 0 || factory < 0) throw new Error("no commuting home or no factory");
  return { home, factory };
}

test.use({ viewport: { width: 1280, height: 800 } });

test("the average commute rises in the statistics panel when the avenue jams, and the tooltip and the readouts say why", async ({ page }, info) => {
  test.setTimeout(240_000);
  const city = commuteTown();
  // In Node: the sample on a jammed avenue is above the one on clear roads, and the residential bar reads it.
  const seconds = city.stats.history["commuteSeconds"] ?? new Int32Array(0);
  const workers = city.stats.history["commuteWorkers"] ?? new Int32Array(0);
  const averages = Array.from(seconds, (s, i) => ((workers[i] ?? 0) > 0 ? s / (workers[i] ?? 1) : 0));
  expect(averages.length).toBe(3);
  expect(averages[1] ?? 0).toBeGreaterThan(0);
  expect(averages[2] ?? 0).toBeGreaterThan(1.5 * (averages[1] ?? 0));
  const commutePart = Math.round(city.demand.residential.parts["commute"] ?? 0);
  expect(commutePart).toBeLessThan(0);
  const { home, factory } = picks(city);
  const homeAnswer = homeCommute(city, home);
  if (!homeAnswer.ok) throw new Error("no commute for the home");
  const delay = buildingFreightDelay(city, factory);
  expect(delay).toBeGreaterThan(1.1);

  await openCity(page, city, { query: "webgl", name: "commute town" });
  // The whole town: homes at the top, the avenue, workplaces at the bottom.
  await look(page, AVENUE_NORTH.x, (AVENUE_NORTH.z + AVENUE_SOUTH.z) / 2, 1500);

  // The residential bar's tooltip names the commute part with its sign.
  await page.locator("#demand-residential").hover();
  const tip = page.locator("#demand-residential [role=tooltip]");
  await expect(tip).toContainText(new RegExp(`Commute time ${commutePart}(?!\\d)`));
  await shot(page, info, "1-residential-bar");
  await page.mouse.move(640, 300);

  // The statistics panel graphs the average commute in minutes, rising, and says when the traffic was last worked out.
  await page.locator("#stats-toggle").click();
  await page.locator("#stat-averageCommute").click();
  await expect(page.locator("#stats-series-title")).toHaveText("Average commute");
  const graph = page.locator("#stats-graph");
  await expect(graph).toHaveAttribute("data-series", "averageCommute");
  await expect(graph).toHaveAttribute("data-samples", "3");
  const heights = await lineHeights(page);
  expect(heights).toHaveLength(3);
  expect(heights[2] ?? 0).toBeLessThan(heights[1] ?? 0);
  await expect(page.locator("#stats-traffic-age")).toHaveText(/^Traffic last updated .+ ago, for the morning peak, (midday and the evening peak|the evening peak and night)\.$/);
  await shot(page, info, "2-average-commute");
  await page.locator("#stats-traffic-age").scrollIntoViewIfNeeded();
  await shot(page, info, "3-traffic-updated");
  await page.locator("#stats-toggle").click();

  // Over a home, its pops' average commute, asked of the sim; over a factory, its freight delay.
  await look(page, AVENUE_NORTH.x, AVENUE_NORTH.z - 200, 520);
  await hover(page, home);
  const readout = page.locator("#building-readout");
  await expect(readout).toHaveAttribute("data-commute", String(homeAnswer.seconds));
  await expect(page.locator("#building-traffic")).toHaveText(`Commute ${Math.round(homeAnswer.seconds / 60)} min on average`);
  await shot(page, info, "4-home-commute");
  await look(page, AVENUE_SOUTH.x, AVENUE_SOUTH.z + 200, 520);
  await hover(page, factory);
  await expect(readout).toHaveAttribute("data-freight-delay", String(delay));
  await expect(page.locator("#building-traffic")).toHaveText(`Freight takes ${(Math.round(delay * 10) / 10).toFixed(1)}× as long as on empty roads`);
  await shot(page, info, "5-factory-freight");
  await info.attach("commute", { body: JSON.stringify({ averages, commutePart, home, homeAnswer, factory, delay }), contentType: "application/json" });
});
