import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { devices, expect, test, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CARS, TRAFFIC_SCALE } from "../packages/client/src/render/config";
import {
  CELL_ROAD,
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  ROAD_LEVELS,
  TIME_BALANCE,
  TRAFFIC_BALANCE,
  TRAFFIC_ZONES_PER_SIDE,
  TRAFFIC_ZONE_SIZE,
  deserialize,
  freeFlowTime,
  generateTerrain,
  hashState,
  heightAt,
  replayFrom,
  roadTypeIndex,
  type LogEntry,
} from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";
import { M5_PLAN_STATE, PLAYER_STATE } from "./browser-state";
import { carsWalk } from "./cars-steps";
import { AVENUE, FACTORIES, carsTown } from "./cars-town";
import { MENU_SHIFT } from "./dock";
import { cityReady, frames, hideNotes, openCity, openSettings, settingsButton, overlayButton } from "./helpers";
import {
  BYPASS_X,
  ELEVATED_X,
  FAR_X,
  HIGHWAY_Z,
  HELD_DAYS,
  HOUSE_STREET,
  LINK,
  OFFICES_SOUTH,
  OVER_X,
  SEED,
  STUB,
  TOWERS_Z,
  TUNNEL_X,
  replayBase,
  walkthroughCityFile,
} from "./m5-walkthrough-city";
import { planTown } from "./plan-panel-city";
import { buildSelection, drawFirstPlan, keepShotsIn, plansAfterReload, pricedInFull, secondPlanReserved, townGrowsAndChanges } from "./plan-panel-steps";
import { middleOf, northboundOf, ratioOf, segmentNear } from "./traffic-town";

// The M5 exit test from docs/milestones/M5.md (issue M5-23, #487), as one
// walkthrough a player could do by hand, run once on WebGPU (when the
// browser has an adapter) and once on the `?webgl` fallback, in the
// `walkthrough` project: against the production build or, with BASE_URL,
// the public address.
//
// It opens four cities, each built in Node with the sim, as the M3 and M4
// walkthroughs do for steps that wait on the sim (the issue's notes), and
// works each through the page's own tools. Each page is closed before the
// next opens, so no more than one draws at a time.
//
// - Steps 1 to 5 run on the plan panel's town (plan-panel-city.ts), in a
//   browser whose every demand bar is held, so a house grows in the plan's
//   path within a game day (browser-state.ts, `M5_PLAN_STATE`). They are the
//   plan panel's steps (plan-panel-steps.ts), with the curve and the road
//   marked for removal step 1 asks for drawn into the plan besides. Step 15's
//   plans part runs on that town before it closes.
// - Steps 6 to 11, 14, the rest of 15 and 16 run on the walkthrough city
//   (m5-walkthrough-city.ts): two districts of towers and offices at density
//   3, grown in Node for 420 game days, the first 360 with every bar held,
//   joined by one avenue. Step 10's district is that one: it was zoned and filled in Node,
//   since filling 40 blocks of towers at 4x would take the page an hour.
//   The steps run in the order 8, 9, 10, 14 (the avenue), 11, 6, 7, 14
//   (the elevated road and the tunnel), 15, 16: the elevated road and the
//   tunnel of step 7 cross the gap between the districts too, so they come
//   after the bypass has shown what one road beside the avenue does, and
//   the land beside the avenue is read while it is still over capacity.
//   The city is made from commands alone, after crediting its milestones and
//   funding it once (`replayBase`), so step 16 replays its whole log.
// - Steps 12 and 13 run on the cars town (cars-town.ts): step 12 is the cars
//   spec's walk (cars-steps.ts), and step 13 opens the town again with
//   factories, for the industry sound.
//
// Every wait on the sim holds the worker's clock and steps it at 4x a chunk
// at a time (`runTicks`), so how far the city has gone before a read does
// not depend on how fast the runner draws, and every figure is read with
// the clock held still (CLAUDE.md). Step 13 reads sounds from the sound
// engine's test hook (M3-02): a headless browser plays nothing.
// Screenshots of each step land in walkthrough-screenshots/m5-<backend>/
// and are attached to the report.

type Vec3 = readonly [number, number, number];
interface Roads {
  segFlags: ArrayLike<number>;
  segType: ArrayLike<number>;
  segA: ArrayLike<number>;
  segB: ArrayLike<number>;
  segLevelA: ArrayLike<number>;
  segLevelB: ArrayLike<number>;
  nodeX: ArrayLike<number>;
  nodeZ: ArrayLike<number>;
}
interface MirrorState {
  tick: number;
  speed: number;
  log: { tick: number; type: string; playerId: string; payload: unknown }[];
  logSpent: ArrayLike<number>;
  roads: Roads;
  traffic: { from: number; periodFrom: ArrayLike<number>; volume: ArrayLike<number> };
  stats: { totals: Record<string, number>; history: Record<string, ArrayLike<number>> };
  demand: Record<string, { value: number; parts: Record<string, number> }>;
  budget: { treasury: number };
}
interface AmbienceLayer {
  level: number;
  playing: boolean;
}
interface AmbienceReport {
  traffic: AmbienceLayer & { cars: number };
  industry: AmbienceLayer & { factories: number; filled: number };
  hum: AmbienceLayer & { density: number };
}
declare const window: {
  cityCouncil: {
    sendCommand(type: string, payload?: unknown): Promise<{ ok: boolean; reason?: string }>;
    saves: { status: { city: { id: string }; loadedFrom: string; loadedTick: number } | null };
    downloadCity(): Promise<{ hash: string; tick: number }>;
    holdClock(): Promise<number>;
    advance(steps: number): Promise<number>;
    releaseClock(): Promise<number>;
    sound: { unlocked(): boolean; ambience(): AmbienceReport; makeTrafficLoops(): boolean };
    mirror: {
      playerId: string;
      state: MirrorState | null;
      cellAt(x: number, z: number): { segment: number; status: number } | null;
      segmentWays(seg: number, period: number): { dir: number; volume: number | null; capacity: number }[];
    };
    renderStatus(): { backend: string } | null;
    cars(): { asks: number; asking: boolean; cars: { cruise: { seg: number; forward: boolean; speed: number }[] }[] };
    view: Promise<{ trafficTexel(seg: number, dir?: number): [number, number, number, number] | null; trafficShown(): boolean }>;
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };
declare const navigator: { gpu?: { requestAdapter(): Promise<unknown> } };

const VIEWPORT = { width: 1280, height: 800 };
test.use({ viewport: VIEWPORT });
// Four cities opened, one reloaded twice, and game days at 4x on a machine
// that may have no GPU. 26 minutes is a third of the walkthrough-m5 job's
// 80, so a test that times out twice still leaves its job time to report
// (issue #228, scripts/check-e2e-timeouts.mjs).
test.setTimeout(1_560_000);

const SCREENSHOTS = "walkthrough-screenshots";
const terrain = generateTerrain(SEED);
const DAY = TIME_BALANCE.ticksPerDay;
const HIGHWAY = roadTypeIndex("highway");
const MORNING = 0;
const EVENING = 2;
/** Over capacity or far over it. */
const OVER = /^(far )?over capacity$/;
/** The steps of the overlay's scale, lightest first. */
const STEPS = TRAFFIC_SCALE.steps.map((s) => s.label);

// ---- The page ----

async function shot(page: Page, info: TestInfo, dir: string, name: string, what?: Locator): Promise<void> {
  mkdirSync(join(SCREENSHOTS, dir), { recursive: true });
  const path = join(SCREENSHOTS, dir, `${name}.png`);
  const body = what ? await what.screenshot({ path }) : await page.screenshot({ path });
  await info.attach(name, { body, contentType: "image/png" });
}

const groundAt = (x: number, z: number): number => Math.max(heightAt(terrain, x, z), terrain.waterLevel);

/** Looks at (x, z) from `height` metres up, `back` times as far to the south and `side` times as far to the east, set back so the work area sits above the tool menus. */
async function look(page: Page, x: number, z: number, height: number, back = 0.75, side = 0): Promise<void> {
  const g = groundAt(x, z);
  const shift = height * MENU_SHIFT;
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x + height * side, g + height, z + height * back + shift], [x, g, z + shift]] as const);
  // The traffic overlay hides the cells, so their count waits only under an overlay that colours them.
  await page.waitForFunction(
    () => {
      const d = document.body.dataset;
      return d["buildingsPending"] === "0" && (!d["overlay"] || d["overlay"] === "traffic" || d["cellsPending"] === "0");
    },
    null,
    { timeout: 120_000 },
  );
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number, lift = 0): Promise<{ x: number; y: number }> {
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, groundAt(x, z) + lift, z] as const);
}

/**
 * Moves the pointer over (x, z), first looking at it from 400 m up if it is off the work area. The lines across the gap
 * run 1.6 km since walking (M6-07), longer than one view shows: the camera follows a drawing tool from point to point.
 */
async function hover(page: Page, [x, z]: readonly [number, number], lift = 0): Promise<{ x: number; y: number }> {
  let p = await screenAt(page, x, z, lift);
  if (p.x < 20 || p.x > VIEWPORT.width - 20 || p.y < 60 || p.y > 590) {
    await look(page, x, z, 400);
    p = await screenAt(page, x, z, lift);
  }
  await page.mouse.move(p.x, p.y, { steps: 6 });
  await frames(page, 3);
  return p;
}

async function click(page: Page, at: readonly [number, number]): Promise<void> {
  const p = await hover(page, at);
  await page.mouse.click(p.x, p.y);
  await frames(page, 2);
}

/** Moves the pointer off the map so no preview shows in a screenshot. */
async function away(page: Page): Promise<void> {
  await page.mouse.move(640, 20);
  await frames(page, 3);
}

const speedButton = (page: Page, name: string) => page.getByRole("group", { name: "Game speed" }).getByRole("button", { name, exact: true });

/** Opens a city in `page` and checks it drew on the backend the variant asks for. */
async function openOn(page: Page, info: TestInfo, city: Uint8Array, variant: Variant, name: string): Promise<void> {
  await openCity(page, city, { query: variant.query, name, timeout: 240_000 });
  const hasWebGpu = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  // CI starts Chromium with a software WebGPU adapter (playwright.config.ts).
  if (variant.name === "webgpu" && process.env["CI"]) expect(hasWebGpu, "CI must have a WebGPU adapter").toBe(true);
  const want = variant.name === "webgpu" && hasWebGpu ? "webgpu" : "webgl2";
  if (variant.name === "webgpu" && !hasWebGpu) info.annotations.push({ type: "backend", description: "no WebGPU adapter in this browser; ran on the WebGL 2 fallback" });
  expect((await page.evaluate(() => window.cityCouncil.renderStatus()))?.backend).toBe(want);
  await page.locator("#view").focus();
}

/** A page in a browser context of its own, with `storageState`, so one city's saves never meet another's. */
async function ownPage(browser: Browser, info: TestInfo, storageState: typeof PLAYER_STATE): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ ...devices["Desktop Chrome"], viewport: VIEWPORT, storageState, ...(info.project.use.baseURL ? { baseURL: info.project.use.baseURL } : {}) });
  return { context, page: await context.newPage() };
}

// ---- The city ----

const mirror = async (page: Page): Promise<MirrorState> => {
  const s = await page.evaluate(() => {
    const m = window.cityCouncil.mirror.state;
    if (!m) return null;
    return {
      tick: m.tick,
      speed: m.speed,
      log: m.log.map((e) => ({ tick: e.tick, type: e.type, playerId: e.playerId, payload: e.payload })),
      logSpent: Array.from(m.logSpent),
      roads: {
        segFlags: Array.from(m.roads.segFlags),
        segType: Array.from(m.roads.segType),
        segA: Array.from(m.roads.segA),
        segB: Array.from(m.roads.segB),
        segLevelA: Array.from(m.roads.segLevelA),
        segLevelB: Array.from(m.roads.segLevelB),
        nodeX: Array.from(m.roads.nodeX),
        nodeZ: Array.from(m.roads.nodeZ),
      },
      traffic: { from: m.traffic.from, periodFrom: Array.from(m.traffic.periodFrom), volume: Array.from(m.traffic.volume) },
      stats: { totals: { ...m.stats.totals }, history: Object.fromEntries(Object.entries(m.stats.history).map(([k, v]) => [k, Array.from(v)])) },
      demand: m.demand,
      budget: { treasury: m.budget.treasury },
    };
  });
  if (!s) throw new Error("the page has no copy of the city");
  return s;
};
const treasuryOf = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.budget.treasury ?? NaN);
const tickOf = async (page: Page): Promise<number> => (await page.evaluate(() => window.cityCouncil.mirror.state?.tick)) ?? 0;
const logLength = (page: Page) => page.evaluate(() => window.cityCouncil.mirror.state?.log.length ?? 0);
const lastSpent = (page: Page) => page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.logSpent ?? []).at(-1) ?? NaN);
const trafficFrom = (page: Page) => page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1));
/** The city's average commute now, seconds, as the statistics panel reads it (`averageCommute`). */
const commuteNow = (page: Page) =>
  page.evaluate(() => {
    const t = window.cityCouncil.mirror.state?.stats.totals ?? {};
    const workers = t["commuteWorkers"] ?? 0;
    return workers > 0 ? (t["commuteSeconds"] ?? 0) / workers : 0;
  });

/** Presses a speed button with the clock held and runs the one step that applies it. */
async function heldSpeed(page: Page, name: "Pause" | "4x"): Promise<void> {
  await speedButton(page, name).click();
  await page.evaluate(() => window.cityCouncil.advance(1));
  await expect(speedButton(page, name)).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => window.cityCouncil.mirror.state?.speed)).toBe(name === "Pause" ? 0 : 4);
}

/** Runs exactly `ticks` ticks at 4x, with the worker's clock held and stepped `chunk` at a time, and pauses. */
async function runTicks(page: Page, ticks: number, chunk = 25): Promise<void> {
  await page.evaluate(() => window.cityCouncil.holdClock());
  await heldSpeed(page, "4x");
  const until = (await tickOf(page)) + ticks;
  for (let t = await tickOf(page); t < until; t = await tickOf(page)) await page.evaluate((n) => window.cityCouncil.advance(n), Math.min(chunk, until - t));
  await heldSpeed(page, "Pause");
  await page.evaluate(() => window.cityCouncil.releaseClock());
}

/** The live segment of type `type`, or any road, whose middle is nearest (x, z), from the page's copy. */
function segmentIn(roads: Roads, x: number, z: number, type = -1): number {
  let best = -1;
  let bestD = Infinity;
  for (let seg = 0; seg < roads.segFlags.length; seg++) {
    if (((roads.segFlags[seg] ?? 0) & 1) === 0 || (type >= 0 && roads.segType[seg] !== type)) continue;
    const a = roads.segA[seg] ?? 0;
    const b = roads.segB[seg] ?? 0;
    const d = Math.hypot(((roads.nodeX[a] ?? 0) + (roads.nodeX[b] ?? 0)) / 2 - x, ((roads.nodeZ[a] ?? 0) + (roads.nodeZ[b] ?? 0)) / 2 - z);
    if (d < bestD) {
      best = seg;
      bestD = d;
    }
  }
  return best;
}

/** Each live segment along x = `x` between z0 and z1, with its levels at A and B, north first. */
function segmentsAlong(roads: Roads, x: number, z0: number, z1: number): { seg: number; levels: [number, number]; z: number }[] {
  const out: { seg: number; levels: [number, number]; z: number }[] = [];
  for (let seg = 0; seg < roads.segFlags.length; seg++) {
    if (((roads.segFlags[seg] ?? 0) & 1) === 0) continue;
    const a = roads.segA[seg] ?? 0;
    const b = roads.segB[seg] ?? 0;
    const [ax, az, bx, bz] = [roads.nodeX[a] ?? 0, roads.nodeZ[a] ?? 0, roads.nodeX[b] ?? 0, roads.nodeZ[b] ?? 0];
    if (Math.abs(ax - x) > 0.5 || Math.abs(bx - x) > 0.5 || Math.min(az, bz) < z0 - 0.5 || Math.max(az, bz) > z1 + 0.5) continue;
    out.push({ seg, levels: az <= bz ? [roads.segLevelA[seg] ?? 0, roads.segLevelB[seg] ?? 0] : [roads.segLevelB[seg] ?? 0, roads.segLevelA[seg] ?? 0], z: Math.min(az, bz) });
  }
  return out.sort((p, q) => p.z - q.z);
}

/** Each live highway segment's levels at A and B. */
const highwayLevels = (roads: Roads): [number, number][] => {
  const out: [number, number][] = [];
  for (let s = 0; s < roads.segFlags.length; s++) if (((roads.segFlags[s] ?? 0) & 1) !== 0 && roads.segType[s] === HIGHWAY) out.push([roads.segLevelA[s] ?? 0, roads.segLevelB[s] ?? 0]);
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
};

// ---- The tools ----

/** sRGB hex to the linear RGB the road shaders read, as road-geometry.ts converts it. */
function linear(hex: number): number[] {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [f((hex >> 16) & 255), f((hex >> 8) & 255), f(hex & 255)];
}

/**
 * The step of the overlay's scale the side of segment `seg` driven in
 * direction `dir` is on by today's figure in the morning peak, the last
 * landing's, or "none" with no figures. The overlay draws the average of
 * the last few game days (M5.7-02), which moves slower than a step that
 * waits a few days for the routing to change.
 */
async function todayStepOf(page: Page, seg: number, dir = 0): Promise<string> {
  const way = await page.evaluate(([s, d]) => window.cityCouncil.mirror.segmentWays(s, 0).find((w) => w.dir === d) ?? null, [seg, dir] as const);
  if (!way || way.volume === null) return "none";
  const ratio = way.capacity > 0 ? way.volume / way.capacity : 0;
  let at = "none";
  for (const s of TRAFFIC_SCALE.steps) if (ratio >= s.from) at = s.label;
  return at;
}

/** The step of the overlay's scale the side of segment `seg` driven in direction `dir` is drawn in, by its texel, or "none" for the road's own colour. */
async function stepOf(page: Page, seg: number, dir = 0): Promise<string> {
  const texel = await page.evaluate(async ([s, d]) => (await window.cityCouncil.view).trafficTexel(s, d), [seg, dir] as const);
  if (!texel || texel[3] === 0) return "none";
  for (const s of TRAFFIC_SCALE.steps) {
    const want = linear(s.colour);
    if (want.every((v, k) => Math.abs(v - (texel[k] ?? 0)) < 1e-5)) return s.label;
  }
  return `unknown ${texel.join(",")}`;
}

/**
 * Places the end the pointer is at and has the sim build it, then checks
 * the charge is the price the readout showed. Returns the price.
 */
async function buildAt(page: Page, at: readonly [number, number]): Promise<number> {
  const readout = page.locator("#road-readout");
  await hover(page, at);
  await expect(readout).toHaveAttribute("data-ok", "true");
  const price = Number(await readout.getAttribute("data-price"));
  expect(price).toBeGreaterThan(0);
  const logged = await logLength(page);
  await click(page, at);
  await expect
    .poll(async () => {
      await page.evaluate(() => window.cityCouncil.advance(1));
      return logLength(page);
    })
    .toBe(logged + 1);
  expect(await lastSpent(page)).toBe(price);
  return price;
}

/** The land value readout over the cell at (x, z): its value, the points congestion and noise take off, and its words. */
async function landValueAt(page: Page, x: number, z: number): Promise<{ value: number; congestion: number; noise: number; text: string }> {
  await hover(page, [x, z]);
  const r = page.locator("#land-value-readout");
  await expect(r).toBeVisible();
  const num = async (name: string) => Number(await r.getAttribute(`data-${name}`));
  return { value: await num("value"), congestion: await num("congestion"), noise: await num("noise"), text: (await r.innerText()).replace(/\s+/g, " ") };
}

/** Saves with the city menu's button and reloads the page, which opens the latest save. */
async function saveAndReload(page: Page): Promise<void> {
  const menu = page.getByRole("region", { name: "City menu" });
  if (!(await menu.isVisible())) await settingsButton(page, "City");
  await expect(menu).toBeVisible();
  const tick = Number(await page.locator("#sim-tick").textContent());
  await menu.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("#save-status")).toContainText(`tick ${tick} at`);
  await settingsButton(page, "City");
  if (await page.locator("#settings-menu").isVisible()) await page.locator("#settings-toggle").click();
  const id = (await page.evaluate(() => window.cityCouncil.saves.status))?.city.id;
  await page.reload();
  await cityReady(page, 240_000);
  await hideNotes(page);
  const status = await page.evaluate(() => window.cityCouncil.saves.status);
  expect(status?.loadedFrom).toBe("latest save");
  expect(status?.city.id).toBe(id);
  expect(status?.loadedTick).toBe(tick);
}

// ---- The walkthrough city's places ----

const GAP_MIDDLE = (OFFICES_SOUTH + TOWERS_Z) / 2;
/** The highway's line, east from the stub's end: where it is raised, where it is lowered again, and where it lands on the far street. */
/** Where the short ramp off the fixture's highway ends, and the player's highway carries on from it (step 6). */
const START: [number, number] = [STUB.x + 30, HIGHWAY_Z];
const RAISED: [number, number] = [STUB.x + 200, HIGHWAY_Z];
const LOWERED: [number, number] = [OVER_X + 80, HIGHWAY_Z];
const LANDS: [number, number] = [FAR_X, HIGHWAY_Z];
/** The elevated road's and the tunnel's lines across the gap: from the offices' south edge, up or down on a ramp, over or under the houses, and back to the ground at the towers' north edge. */
const across = (x: number) => ({ start: [x, OFFICES_SOUTH] as [number, number], ramped: [x, OFFICES_SOUTH + 100] as [number, number], over: [x, TOWERS_Z - 100] as [number, number], end: [x, TOWERS_Z] as [number, number] });
const ELEVATED = across(ELEVATED_X);
const TUNNEL = across(TUNNEL_X);

/** A browser variant: its name, the page's query and the test's title. */
interface Variant {
  name: "webgpu" | "webgl";
  query: string;
  title: string;
}

for (const variant of [
  { name: "webgpu", query: "", title: "M5 walkthrough on WebGPU" },
  { name: "webgl", query: "?webgl", title: "M5 walkthrough on WebGL" },
] as const satisfies readonly Variant[]) {
  test(variant.title, async ({ page, browser }, info) => {
    const dir = `m5-${variant.name}`;
    // The plan panel's steps keep their screenshots beside this walkthrough's.
    keepShotsIn(join(SCREENSHOTS, dir, "plans"));

    // ---- Steps 1 to 5, and 15 for the plans: the plan town ----
    const plans = await ownPage(browser, info, M5_PLAN_STATE);
    const pp = plans.page;
    await openOn(pp, info, planTown().bytes, variant, "Plan town");
    const walk = await test.step("1 and 2. with the Plan switch on, an avenue through the town, a curve, an upgrade of a street to an avenue and a road marked for removal are drawn dashed, the treasury does not move and the log names the player; the cost panel prices them", async () => {
      // The plan panel's steps 1 and 2: an avenue through the houses and one through the empty ground, the back street upgraded, an avenue on open ground, priced.
      const walk = await drawFirstPlan(pp, info);
      const before = await treasuryOf(pp);
      // A curve on open ground east of the town, and the back street's east end marked for removal, into the same plan.
      await pp.keyboard.press("KeyR");
      await pp.keyboard.press("KeyX");
      await pp.keyboard.press("KeyY");
      await click(pp, [4620, 4760]);
      await click(pp, [4700, 4760]);
      // Raised to Elevated 1 at its end, so the panel prices a second level.
      await pp.keyboard.press("Digit5");
      await click(pp, [4740, 4840]);
      await expect.poll(() => pp.evaluate(() => document.body.dataset["planDrawn"])).toBe("road:4,upgrade:1,removeRoad:0,removeBuilding:0");
      await pp.keyboard.press("KeyT");
      await pp.keyboard.press("Escape");
      await pp.keyboard.press("KeyB");
      await click(pp, [4660, 4480]);
      await expect.poll(() => pp.evaluate(() => document.body.dataset["planDrawn"])).toBe("road:4,upgrade:1,removeRoad:1,removeBuilding:0");
      await pp.keyboard.press("Escape");
      await away(pp);
      // Step 2 over every kind drawn: the curve, at two levels, and the removal priced too.
      await pricedInFull(pp, walk);
      // Nothing was spent, and every plan command in the log is the player's, in the page's copy and in the activity log.
      expect(await treasuryOf(pp)).toBe(before);
      const player = await pp.evaluate(() => window.cityCouncil.mirror.playerId);
      const planned = (await mirror(pp)).log.filter((e) => e.type === "CreatePlan" || e.type === "AddPlanItems");
      expect(planned.map((e) => e.type)).toEqual(["CreatePlan", "AddPlanItems", "AddPlanItems", "AddPlanItems", "AddPlanItems", "AddPlanItems", "AddPlanItems"]);
      for (const e of planned) expect(e.playerId).toBe(player);
      await settingsButton(pp, "Log");
      const rows = pp.locator("#activity-log tbody tr", { hasText: "AddPlanItems" });
      await expect(rows).toHaveCount(6);
      for (let i = 0; i < 6; i++) await expect(rows.nth(i).locator("td").nth(1)).toHaveText(player);
      await shot(pp, info, dir, "1-log-names-the-player", pp.locator("#activity-log"));
      await settingsButton(pp, "Log");
      if (await pp.locator("#settings-menu").isVisible()) await pp.locator("#settings-toggle").click();
      await shot(pp, info, dir, "1-plan-dashed-and-priced");
      return walk;
    });
    await test.step("3. a house grows in the plan's path and raises eminent domain; the street the plan upgrades is bulldozed, and the upgrade is flagged and drops out of the totals", () => townGrowsAndChanges(pp, info, walk));
    await test.step("4. a second plan for the same avenue on another route, both named, one hidden and shown, the second's corridor reserved: nothing grows on it while the ground beside it fills", () => secondPlanReserved(pp, info, walk));
    await test.step("5. a part with nothing in its way built for exactly its net cost in one log entry, the rest still a plan, then undone; a part that takes buildings says before the click it cannot be undone", () => buildSelection(pp, info, walk));
    await test.step("15, the plans. reload the page: the plans and their names and the reserved corridor come back", async () => {
      await plansAfterReload(pp, walk);
      await shot(pp, info, dir, "15-plans-after-reload");
    });
    await plans.context.close();

    // ---- Steps 6 to 11, 14 to 16: the walkthrough city ----
    const city = walkthroughCityFile();
    const fixtureTick = city.state.tick;
    const link = segmentNear(city.state, LINK.from.x, GAP_MIDDLE);
    const north = northboundOf(city.state, link);
    // The city as Node grew it: the avenue between the districts past its capacity northbound in the morning, toward the offices.
    expect(ratioOf(city.state, link, MORNING, north)).toBeGreaterThan(1.05);
    await openOn(page, info, city.bytes, variant, "M5 walkthrough");
    await page.evaluate(() => window.cityCouncil.holdClock());
    const linkMid = middleOf(city.state, link);

    await test.step("8. two game days at 4x route each period: the peaks every day, midday on even days and night on odd ones; the overlay colours the avenue over capacity in the morning peak, and the evening peak's colours differ", async () => {
      const startTick = await tickOf(page);
      const landedBefore = await trafficFrom(page);
      // Two game days' jobs, and the ticks the second one takes to land: it starts early on its day and lands on the next.
      await runTicks(page, 2 * DAY + TRAFFIC_BALANCE.assignment.startTick.value + TRAFFIC_BALANCE.assignment.landAfterTicks.value + 1);
      expect(await trafficFrom(page)).toBeGreaterThan(landedBefore);
      // Each period was routed by a job that started in these two days.
      const routed = (await mirror(page)).traffic.periodFrom;
      for (let period = 0; period < 4; period++) expect(routed[period] ?? -1, `period ${period}`).toBeGreaterThanOrEqual(startTick);
      await look(page, linkMid.x, linkMid.z + 60, 320);
      await page.keyboard.press("Digit7");
      await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#traffic-period-0")).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
      expect(await stepOf(page, link, north)).toMatch(OVER);
      await away(page);
      await shot(page, info, dir, "8-overlay-morning-peak");
      const morning = [await stepOf(page, link, north), await stepOf(page, link, 1 - north)];
      await page.locator("#traffic-period-2").click();
      await expect.poll(() => page.evaluate(() => document.body.dataset["trafficPeriod"])).toBe(String(EVENING));
      const evening = [await stepOf(page, link, north), await stepOf(page, link, 1 - north)];
      expect(evening).not.toEqual(morning);
      for (const s of evening) expect(s).not.toBe("none");
      await away(page);
      await shot(page, info, dir, "8-overlay-evening-peak");
      await page.locator("#traffic-period-0").click();
      await expect.poll(() => stepOf(page, link, north)).toMatch(OVER);
      info.annotations.push({ type: "step 8", description: `avenue morning ${morning.join(" / ")}, evening ${evening.join(" / ")}` });
    });

    await test.step("9. a click on the busy avenue shows where its traffic comes from and goes, by zone, marked on the map", async () => {
      // From the district band, where no cars are drawn, so the click lands on the road and not on a car (step 12 clicks a car).
      await look(page, linkMid.x, linkMid.z, 640);
      const at = await screenAt(page, linkMid.x, linkMid.z);
      await page.mouse.click(at.x, at.y);
      const panel = page.locator("#traffic-panel");
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute("data-segment", String(link));
      await expect(panel).toHaveAttribute("data-status", "done", { timeout: 120_000 });
      const origins = page.locator(`#traffic-trips-${north} .traffic-origins li`);
      const destinations = page.locator(`#traffic-trips-${north} .traffic-destinations li`);
      await expect(origins.first()).toBeVisible();
      await expect(destinations.first()).toBeVisible();
      // The northbound cars come from the towers, south of the avenue, and go north to the offices or out of the city.
      const zoneMiddleZ = (place: string): number => {
        const [kind, id] = place.split(" ");
        if (kind === "outside") return 0;
        return (Math.floor(Number(id) / TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE;
      };
      const from = (await origins.first().getAttribute("data-place")) ?? "";
      const to = (await destinations.first().getAttribute("data-place")) ?? "";
      expect(from).toMatch(/^zone /);
      expect(zoneMiddleZ(from)).toBeGreaterThan(linkMid.z);
      expect(zoneMiddleZ(to)).toBeLessThan(linkMid.z);
      const listed = new Set(await page.locator("#traffic-panel .trip-ends li").evaluateAll((li) => li.map((l) => l.getAttribute("data-place"))));
      await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficMarks"] ?? 0))).toBe(listed.size);
      await away(page);
      await look(page, linkMid.x, linkMid.z, 1500);
      await shot(page, info, dir, "9-where-the-avenues-traffic-goes");
      await page.locator("#traffic-panel .close").click();
      await expect(panel).toHaveCount(0);
    });

    await test.step("10. the density 3 district served by one avenue has filled: at the morning peak the avenue is over capacity, the residential bar's tooltip has a commute part pulling it down, and the statistics panel's average commute has risen", async () => {
      await look(page, linkMid.x, linkMid.z + 60, 320);
      expect(await stepOf(page, link, north)).toMatch(OVER);
      const at = await screenAt(page, linkMid.x, linkMid.z);
      await page.mouse.move(at.x, at.y, { steps: 4 });
      const readout = page.locator("#traffic-readout");
      await expect(readout).toHaveAttribute("data-segment", String(link));
      await expect(readout).toHaveAttribute("data-step", OVER);
      await expect(readout).toContainText("Avenue, morning peak");
      await shot(page, info, dir, "10-avenue-over-capacity");
      await away(page);
      const s = await mirror(page);
      const part = Math.round(s.demand["residential"]?.parts["commute"] ?? 0);
      expect(part).toBeLessThan(0);
      await page.locator("#demand-residential").hover();
      await expect(page.locator("#demand-residential [role=tooltip]")).toContainText(new RegExp(`Commute time ${part}(?!\\d)`));
      await shot(page, info, dir, "10-residential-bar-commute");
      await away(page);
      // The monthly samples of the average commute: the latest above the first the district had.
      const seconds = s.stats.history["commuteSeconds"] ?? [];
      const workers = s.stats.history["commuteWorkers"] ?? [];
      const averages = Array.from(seconds, (v, i) => ((workers[i] ?? 0) > 0 ? v / (workers[i] ?? 1) : 0)).filter((v) => v > 0);
      expect(averages.length).toBeGreaterThan(2);
      expect(averages.at(-1) ?? 0).toBeGreaterThan(averages[0] ?? 0);
      await page.locator("#stats-toggle").click();
      await page.locator("#stat-averageCommute").click();
      await expect(page.locator("#stats-graph")).toHaveAttribute("data-series", "averageCommute");
      await shot(page, info, dir, "10-average-commute-risen");
      await page.locator("#stats-toggle").click();
      info.annotations.push({ type: "step 10", description: `commute part ${part}; monthly average commutes ${averages.map((a) => Math.round(a)).join(", ")} s; now ${Math.round(await commuteNow(page))} s` });
    });

    await test.step("12, on the overloaded avenue. at street level, the cars driving it north in the morning peak go no faster than its congested speed or the least speed drawn cars keep, well under its free-flow speed", async () => {
      // M5 review (#652): the cars town's avenue is not congested, so this part of step 12 is shown here.
      const length = city.state.roads.segLength[link] ?? 0;
      const free = freeFlowTime(city.state.roads, link, true);
      const congested = await page.evaluate(([seg, d]) => (window.cityCouncil.mirror.state as unknown as { traffic: { time: ArrayLike<number> } }).traffic.time[(seg * 4) * 2 + d] ?? 0, [link, north] as const);
      expect(congested).toBeGreaterThan(1.1 * free);
      const slow = (length / congested) * CARS.carTimeScale;
      const fast = (length / free) * CARS.carTimeScale;
      await look(page, linkMid.x, linkMid.z, 220);
      const forward = north === 0;
      const tops = async () => page.evaluate(([seg, f]) => window.cityCouncil.cars().cars.flatMap((c) => c.cruise.filter((k) => k.seg === seg && k.forward === f).map((k) => k.speed)), [link, forward] as const);
      await expect.poll(async () => (await tops()).length, { timeout: 60_000 }).toBeGreaterThan(0);
      const seen = await tops();
      // None faster than the congested speed, or the least speed a drawn car keeps (#946) where that is the higher;
      // at least one up to it, so the limit is the congestion and not a turn. Still well under the free-flow speed.
      const limit = Math.max(slow, CARS.queue.leastSpeed);
      for (const top of seen) expect(top).toBeLessThanOrEqual(limit * 1.001);
      expect(Math.max(...seen)).toBeGreaterThan(0.9 * limit);
      expect(slow).toBeLessThan(fast / 1.1);
      expect(limit).toBeLessThan(fast / 1.1);
      await shot(page, info, dir, "12-cars-slow-on-the-overloaded-avenue");
      info.annotations.push({ type: "step 12, the avenue", description: `${seen.length} cars north on it, top ${Math.max(...seen).toFixed(1)} m/s against ${slow.toFixed(1)} congested, ${CARS.queue.leastSpeed} least and ${fast.toFixed(1)} free` });
    });

    await test.step("14, the avenue. with the land value overlay on, ground beside the overloaded avenue is worth less for its traffic and noise", async () => {
      await page.keyboard.press("Digit7");
      await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "false");
      await (await overlayButton(page, "landValue")).click();
      await expect(page.locator("#overlay-landValue")).toHaveAttribute("aria-pressed", "true");
      await look(page, LINK.from.x, OFFICES_SOUTH + 76, 260);
      const beside = await landValueAt(page, LINK.from.x + 14, OFFICES_SOUTH + 76);
      expect(beside.congestion).toBeGreaterThan(0);
      expect(beside.noise).toBeGreaterThan(0);
      expect(beside.text).toContain("Traffic −");
      expect(beside.text).toContain("Noise −");
      await shot(page, info, dir, "14-beside-the-overloaded-avenue");
      await away(page);
      await (await overlayButton(page, "landValue")).click();
      info.annotations.push({ type: "step 14, the avenue", description: `value ${beside.value}, ${beside.congestion} off for traffic and ${beside.noise} for noise` });
    });

    await test.step("11. a bypass beside the avenue: as assignments land, the avenue grows lighter, the bypass carries traffic and the average commute falls", async () => {
      await look(page, (LINK.from.x + BYPASS_X) / 2, GAP_MIDDLE, 700);
      // Today's figure, not the colour: the overlay draws the average of the last few game days (M5.7-02), which takes longer than the days this step waits to move off a step.
      const before = { step: await todayStepOf(page, link, north), commute: await commuteNow(page) };
      await page.keyboard.press("KeyR");
      await page.keyboard.press("KeyX");
      await page.keyboard.press("KeyT");
      await click(page, [BYPASS_X, OFFICES_SOUTH]);
      await buildAt(page, [BYPASS_X, TOWERS_Z]);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      const bypass = segmentIn((await mirror(page)).roads, BYPASS_X, GAP_MIDDLE);
      await page.keyboard.press("Digit7");
      await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "true");
      // A game day at a time, until all three hold on one day's reading.
      const read = async () => ({ step: await todayStepOf(page, link, north), bypass: await stepOf(page, bypass, north), commute: await commuteNow(page) });
      let now = await read();
      for (let day = 0; day < 6; day++) {
        await runTicks(page, DAY);
        now = await read();
        if (STEPS.indexOf(now.step) < STEPS.indexOf(before.step) && now.bypass !== "none" && now.commute < before.commute) break;
      }
      // A step outside the scale ("none") would read as lighter than any.
      expect(STEPS.indexOf(now.step), `the avenue went from ${before.step} to ${now.step}`).toBeGreaterThanOrEqual(0);
      expect(STEPS.indexOf(now.step), `the avenue went from ${before.step} to ${now.step}`).toBeLessThan(STEPS.indexOf(before.step));
      expect(now.bypass).not.toBe("none");
      expect(now.commute).toBeLessThan(before.commute);
      await away(page);
      await shot(page, info, dir, "11-bypass-carries-traffic");
      info.annotations.push({ type: "step 11", description: `avenue ${before.step} to ${now.step}, bypass ${now.bypass}, average commute ${Math.round(before.commute)} s to ${Math.round(now.commute)} s` });
      await page.keyboard.press("Digit7");
    });

    await test.step("6. with the highway milestone credited, a highway in from the outside connection, raised while drawing: the cursor shows its height and the preview its ramp; it passes over a street and comes down on a ramp onto the street beyond, at the price shown; its cells cannot be zoned", async () => {
      // Since M5.6-14 a highway may not end on another at one level, so a short ramp off the fixture's highway comes first.
      const ramp = await page.evaluate(([x0, x1, z]) => window.cityCouncil.sendCommand("BuildRoad", { from: { x: x0, z }, to: { x: x1, z }, type: "highwayRamp" }), [STUB.x, START[0], HIGHWAY_Z] as const);
      expect(ramp.ok, ramp.reason).toBe(true);
      const stubs = highwayLevels((await mirror(page)).roads);
      const readout = page.locator("#road-readout");
      await look(page, RAISED[0], HIGHWAY_Z, 170, 1.5, 0.9);
      await page.keyboard.press("KeyR");
      await page.keyboard.press("KeyJ");
      await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("KeyU");
      await click(page, START);
      await page.keyboard.press("Digit5");
      await hover(page, RAISED);
      await expect(readout).toHaveAttribute("data-ok", "true");
      await expect(readout).toHaveAttribute("data-level-from", String(LEVEL_GROUND));
      await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_ELEVATED_1));
      await expect(page.locator("#road-height")).toHaveText(`Elevated 1, ${ROAD_LEVELS.elevated1} m above the ground`);
      await expect(page.locator("#road-ramp")).toHaveText(/^Ramp \d+ m at \d+%$/);
      await shot(page, info, dir, "6-highway-raised-with-its-ramp-and-pillars");
      const prices = [await buildAt(page, RAISED)];
      await look(page, OVER_X, HIGHWAY_Z, 170, 1.5, 0.9);
      await hover(page, LOWERED);
      await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_ELEVATED_1));
      // It crosses the street below with no junction: the only one is where it carries on from its ramp.
      await expect(page.locator(".road-readout .junctions")).toHaveText("1 junction");
      await shot(page, info, dir, "6-overpass-over-the-street");
      prices.push(await buildAt(page, LOWERED));
      await look(page, (LOWERED[0] + LANDS[0]) / 2, HIGHWAY_Z, 170, 1.5, 0.9);
      await page.keyboard.press("Digit4");
      await hover(page, LANDS);
      await expect(readout).toHaveAttribute("data-level-from", String(LEVEL_ELEVATED_1));
      await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_GROUND));
      await expect(page.locator("#road-ramp")).toHaveText(/^Ramp \d+ m at \d+%$/);
      prices.push(await buildAt(page, LANDS));
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      const built = highwayLevels((await mirror(page)).roads);
      expect(built.length).toBeGreaterThan(stubs.length + 2);
      expect(built.filter(([a, b]) => a === LEVEL_GROUND && b === LEVEL_ELEVATED_1).length + built.filter(([a, b]) => a === LEVEL_ELEVATED_1 && b === LEVEL_GROUND).length).toBeGreaterThanOrEqual(2);
      // No cell beside the highway can be zoned, where the street beside it has cells: none on open ground, and the street's under the deck covered by it.
      let covered = 0;
      for (const x of [STUB.x + 60, STUB.x + 120, OVER_X + 40]) {
        for (const dz of [-10, 10]) {
          const cell = await page.evaluate(([x, z]) => window.cityCouncil.mirror.cellAt(x, z), [x, HIGHWAY_Z + dz] as const);
          expect(cell?.status ?? CELL_ROAD, `a cell beside the highway at ${x}`).toBe(CELL_ROAD);
          if (cell) covered++;
        }
      }
      // The street's cells under the deck are there and covered, so the check above read at least one cell.
      expect(covered, "no cell beside the highway was read").toBeGreaterThan(0);
      expect(await page.evaluate(([x, z]) => window.cityCouncil.mirror.cellAt(x, z), [OVER_X + 12, HIGHWAY_Z + 120] as const)).not.toBeNull();
      await away(page);
      await look(page, OVER_X, HIGHWAY_Z, 120, 1.4, 1.1);
      await shot(page, info, dir, "6-highway-over-the-street-and-down-onto-the-far-one");
      info.annotations.push({ type: "step 6", description: `highway pieces at ${prices.join(", ")} dollars` });
    });

    await test.step("7. an elevated road over the houses, whose tag gives the compensation for the houses under it; a tunnel under them, with none; the underground view shows the tunnel and hides the houses, and the bulldozer picks the tunnel only there", async () => {
      const readout = page.locator("#road-readout");
      // Steeply down on the offices' end of the lines: the camera follows the tool to the points past the view (see `hover`).
      await look(page, (ELEVATED_X + TUNNEL_X) / 2, OFFICES_SOUTH + 100, 640, 0.3);
      await page.keyboard.press("KeyR");
      await page.keyboard.press("KeyX");
      await page.keyboard.press("KeyU");
      // The elevated road.
      await click(page, ELEVATED.start);
      await page.keyboard.press("Digit5");
      await buildAt(page, ELEVATED.ramped);
      await hover(page, ELEVATED.over);
      await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_ELEVATED_1));
      expect(Number(await readout.getAttribute("data-clears"))).toBeGreaterThan(0);
      await expect(page.locator("#road-clears")).toBeVisible();
      expect(Number(await readout.getAttribute("data-price"))).toBeGreaterThan(Number(await readout.getAttribute("data-cost")));
      await shot(page, info, dir, "7-elevated-road-tag-with-compensation");
      await buildAt(page, ELEVATED.over);
      await page.keyboard.press("Digit4");
      await buildAt(page, ELEVATED.end);
      await page.keyboard.press("Escape");
      // The tunnel. Down a level after the click on its start, as for the elevated road, so it ramps down from the ground
      // junction there: pressed before the click, the road starts at tunnel level and never meets the offices' street.
      await click(page, TUNNEL.start);
      await page.keyboard.press("Digit4");
      await buildAt(page, TUNNEL.ramped);
      await hover(page, TUNNEL.over);
      await expect(readout).toHaveAttribute("data-level-to", String(LEVEL_TUNNEL));
      await expect(readout).toHaveAttribute("data-clears", "0");
      await expect(page.locator("#road-clears")).toHaveCount(0);
      expect(Number(await readout.getAttribute("data-price"))).toBe(Number(await readout.getAttribute("data-cost")));
      await shot(page, info, dir, "7-tunnel-tag-with-no-compensation");
      await buildAt(page, TUNNEL.over);
      await page.keyboard.press("Digit5");
      await buildAt(page, TUNNEL.end);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      const roads = (await mirror(page)).roads;
      const elevated = segmentsAlong(roads, ELEVATED_X, OFFICES_SOUTH, TOWERS_Z);
      const tunnel = segmentsAlong(roads, TUNNEL_X, OFFICES_SOUTH, TOWERS_Z);
      expect(elevated.some((s) => s.levels[0] === LEVEL_ELEVATED_1 && s.levels[1] === LEVEL_ELEVATED_1)).toBe(true);
      const deck = tunnel.find((s) => s.levels[0] === LEVEL_TUNNEL && s.levels[1] === LEVEL_TUNNEL && s.z <= HOUSE_STREET.z);
      if (!deck) throw new Error(`no tunnel under the houses: ${JSON.stringify(tunnel)}`);
      // Both ends of each line on the ground, joined to the districts' streets.
      for (const line of [elevated, tunnel]) expect([line[0]?.levels[0], line[line.length - 1]?.levels[1]]).toEqual([LEVEL_GROUND, LEVEL_GROUND]);
      await look(page, (ELEVATED_X + TUNNEL_X) / 2, GAP_MIDDLE, 1800, 0.3);
      await away(page);
      await shot(page, info, dir, "7-elevated-road-and-tunnel-built");
      // Over a house above the tunnel: in the normal view the bulldozer picks the house. The houses stand where they grew,
      // so the first point across the tunnel's width, on either side of the street, where the bulldozer picks one.
      await look(page, TUNNEL_X, HOUSE_STREET.z, 150);
      await page.keyboard.press("KeyB");
      const tag = page.locator("#bulldoze-tag");
      let house: [number, number] | null = null;
      for (const dz of [-20, 20, -14, 14]) {
        for (const dx of [0, 4, -4, 8, -8]) {
          await hover(page, [TUNNEL_X + dx, HOUSE_STREET.z + dz]);
          if ((await tag.count()) > 0 && (await tag.getAttribute("data-kind")) === "building") {
            house = [TUNNEL_X + dx, HOUSE_STREET.z + dz];
            break;
          }
        }
        if (house) break;
      }
      if (!house) throw new Error("no house over the tunnel for the bulldozer to pick");
      await expect(tag).toHaveAttribute("data-kind", "building");
      // The underground view: the tunnel drawn, the houses not, and the bulldozer picks the tunnel.
      await page.keyboard.press("Digit6");
      await expect(page.locator("#underground-view")).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => page.evaluate(() => document.body.dataset["underground"])).toBe("true");
      await hover(page, house, ROAD_LEVELS.tunnel);
      await expect(page.locator("#bulldoze-tag")).toHaveAttribute("data-kind", "road");
      // One of the tunnel's own segments below ground: which one depends on where the house stands along it.
      const below = tunnel.filter((s) => s.levels[0] === LEVEL_TUNNEL || s.levels[1] === LEVEL_TUNNEL).map((s) => String(s.seg));
      expect(below).toContain(await page.locator("#bulldoze-tag").getAttribute("data-ids"));
      await shot(page, info, dir, "7-underground-view-the-bulldozer-picks-the-tunnel");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Digit6");
      await expect(page.locator("#underground-view")).toHaveAttribute("aria-pressed", "false");
    });

    await test.step("14, the elevated road and the tunnel. after three game days of traffic on them, ground beside the elevated road is worth less for its noise; over the tunnel it is not, apart from at each mouth", async () => {
      await runTicks(page, 3 * DAY);
      await (await overlayButton(page, "landValue")).click();
      await expect(page.locator("#overlay-landValue")).toHaveAttribute("aria-pressed", "true");
      await look(page, (ELEVATED_X + TUNNEL_X) / 2, GAP_MIDDLE, 420);
      const elevated = await landValueAt(page, ELEVATED_X - 20, HOUSE_STREET.z - 20);
      expect(elevated.noise).toBeGreaterThan(0);
      expect(elevated.text).toContain("Noise −");
      await shot(page, info, dir, "14-beside-the-elevated-road");
      // Over the tunnel the only noise is the house street's own: as much as 72 m west, in the same row of noise squares
      // along the street, clear of the tunnel's mouths and every other road. Since lefts cost time (#955) some commutes take
      // the house street, so it can carry enough cars for a point of noise beside it.
      const over = await landValueAt(page, TUNNEL_X, HOUSE_STREET.z - 20);
      const street = await landValueAt(page, TUNNEL_X - 72, HOUSE_STREET.z - 20);
      expect(over.noise).toBeLessThanOrEqual(street.noise);
      expect(over.noise).toBeLessThan(elevated.noise);
      await shot(page, info, dir, "14-over-the-tunnel");
      // The noise at the mouths is the tunnel's own: it carries the morning's traffic.
      const tunnelRoads = segmentsAlong((await mirror(page)).roads, TUNNEL_X, OFFICES_SOUTH, TOWERS_Z);
      const carried = await page.evaluate((segs) => segs.map((s) => window.cityCouncil.mirror.segmentWays(s, 0).reduce((sum, w) => sum + (w.volume ?? 0), 0)), tunnelRoads.map((s) => s.seg));
      for (const v of carried) expect(v).toBeGreaterThan(0);
      const mouths = [await landValueAt(page, TUNNEL_X + 14, OFFICES_SOUTH + 16), await landValueAt(page, TUNNEL_X + 14, TOWERS_Z - 16)];
      for (const m of mouths) expect(m.noise).toBeGreaterThan(0);
      await away(page);
      await (await overlayButton(page, "landValue")).click();
      info.annotations.push({ type: "step 14", description: `beside the elevated road ${elevated.value} (${elevated.noise} off for noise), over the tunnel ${over.value} (none), at its mouths ${mouths.map((m) => `${m.value} (${m.noise} off)`).join(", ")}` });
    });

    let before: { hash: string; tick: number };
    await test.step("15. reload the page: the highways, the elevated road and the tunnel, the volumes and the average commute come back", async () => {
      const snapshot = async () => {
        const s = await mirror(page);
        return { roads: s.roads, volume: s.traffic.volume, commute: await commuteNow(page), city: await page.evaluate(() => window.cityCouncil.downloadCity()) };
      };
      const was = await snapshot();
      before = was.city;
      await saveAndReload(page);
      const now = await snapshot();
      expect(now.city.hash).toBe(was.city.hash);
      expect(highwayLevels(now.roads)).toEqual(highwayLevels(was.roads));
      expect(segmentsAlong(now.roads, TUNNEL_X, OFFICES_SOUTH, TOWERS_Z)).toEqual(segmentsAlong(was.roads, TUNNEL_X, OFFICES_SOUTH, TOWERS_Z));
      expect(segmentsAlong(now.roads, ELEVATED_X, OFFICES_SOUTH, TOWERS_Z)).toEqual(segmentsAlong(was.roads, ELEVATED_X, OFFICES_SOUTH, TOWERS_Z));
      expect(now.volume).toEqual(was.volume);
      expect(now.commute).toBe(was.commute);
      await page.evaluate(() => window.cityCouncil.holdClock());
      await look(page, linkMid.x, GAP_MIDDLE, 900);
      await page.keyboard.press("Digit7");
      await expect.poll(() => stepOf(page, link, north)).not.toBe("none");
      await shot(page, info, dir, "15-after-reload");
      await page.keyboard.press("Digit7");
    });

    await test.step("16. a replay of the recorded command log from the same seed gives the same state hash in Node, where each assignment runs in the step, as the page, where it ran in a worker", async () => {
      const menu = page.getByRole("region", { name: "City menu" });
      await settingsButton(page, "City");
      await expect(menu).toBeVisible();
      const [file] = await Promise.all([page.waitForEvent("download"), menu.locator("#download-city").click()]);
      const path = info.outputPath("replay", file.suggestedFilename());
      await file.saveAs(path);
      await settingsButton(page, "City");
      const { header, state, pagedLog } = deserialize(new Uint8Array(readFileSync(path)));
      expect(header.seed).toBe(SEED);
      expect(header.tick).toBe(before.tick);
      const log: LogEntry[] = [...pagedLog, ...state.log];
      // As Node grew the fixture: the bars held until `HELD_DAYS`, then the city's own until the tick it was saved on; after it, the page's commands.
      const heldUntil = HELD_DAYS * DAY;
      const held = holdDemand(FULL_DEMAND, () => replayFrom(replayBase(), log.filter((e) => e.tick < heldUntil), heldUntil));
      const grown = replayFrom(held, log.filter((e) => e.tick >= heldUntil && e.tick < fixtureTick), fixtureTick);
      const replayed = replayFrom(grown, log.filter((e) => e.tick >= fixtureTick), header.tick);
      const hash = hashState(replayed);
      expect(hash).toBe(hashState(state));
      expect(hash).toBe(before.hash);
      const players = new Set(log.map((e) => e.playerId));
      info.annotations.push({ type: "step 16", description: `seed ${header.seed}, ${log.length} commands from ${[...players].join(" and ")}, tick ${header.tick}, hash ${hash}` });
    });
    // Off the walkthrough city, so the cars town's page draws alone.
    await page.goto("about:blank");

    // ---- Steps 12 and 13: the cars town ----
    const heldQuery = `${variant.query.replace(/^\?/, "")}${variant.query ? "&" : ""}heldclock`;
    await test.step("12. at street level cars drive the roads, more on the busier, slower where congested; a clicked car shows the people it stands for, their home and workplace, and a followed car arrives where its panel said", async () => {
      const cars = await ownPage(browser, info, PLAYER_STATE);
      await carsWalk(cars.page, info, carsTown(), heldQuery, join(SCREENSHOTS, dir, "cars"));
      await cars.context.close();
    });

    await test.step("13. the traffic layer plays at street level where cars are drawn, industry over the factories and the city hum in the district band", async () => {
      const sounds = await ownPage(browser, info, PLAYER_STATE);
      const sp = sounds.page;
      await openCity(sp, carsTown({ industry: true }), { query: heldQuery, name: "City sounds", timeout: 240_000 });
      expect(await sp.evaluate(() => window.cityCouncil.sound.unlocked())).toBe(false);
      await openSettings(sp);
      await expect.poll(() => sp.evaluate(() => window.cityCouncil.sound.unlocked())).toBe(true);
      await sp.locator("#settings-toggle").click();
      const ambience = () => sp.evaluate(() => window.cityCouncil.sound.ambience());
      const band = () => sp.evaluate(() => document.body.dataset["zoomBand"]);
      const avenueX = (AVENUE.from.x + AVENUE.to.x) / 2;
      await look(sp, avenueX, AVENUE.from.z + 40, 220);
      await expect.poll(band).toBe("street");
      await expect.poll(async () => (await ambience()).traffic.cars, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
      // Play makes the traffic's loops a little each frame (#620), about 2 ms of
      // work a frame, so on software WebGPU's slow frames they would take far
      // longer than a poll. Made now, as the ambience spec does, the step does
      // not wait on the runner's frame rate.
      expect(await sp.evaluate(() => window.cityCouncil.sound.makeTrafficLoops())).toBe(true);
      await expect.poll(async () => (await ambience()).traffic.playing).toBe(true);
      const street = await ambience();
      expect(street.traffic.level).toBeGreaterThan(0);
      expect(street.hum.level).toBe(0);
      await shot(sp, info, dir, "13-traffic-at-street-level");
      await look(sp, FACTORIES.x - 30, (FACTORIES.from + FACTORIES.to) / 2, 160);
      await expect.poll(async () => (await ambience()).industry.playing, { timeout: 30_000 }).toBe(true);
      const factories = await ambience();
      expect(factories.industry.factories).toBeGreaterThan(0);
      expect(factories.industry.level).toBeGreaterThan(0);
      await shot(sp, info, dir, "13-industry-over-the-factories");
      await look(sp, avenueX, AVENUE.from.z, 1500);
      await expect.poll(band).toBe("district");
      await expect.poll(async () => (await ambience()).hum.playing, { timeout: 30_000 }).toBe(true);
      const district = await ambience();
      expect(district.hum.level).toBeGreaterThan(0);
      expect(district.traffic.level).toBe(0);
      expect(district.industry.level).toBe(0);
      await shot(sp, info, dir, "13-hum-in-the-district-band");
      info.annotations.push({ type: "step 13", description: `traffic ${street.traffic.level.toFixed(2)} from ${street.traffic.cars} cars, industry ${factories.industry.level.toFixed(2)} from ${factories.industry.factories} factories, hum ${district.hum.level.toFixed(2)}` });
      await sounds.context.close();
    });
  });
}
