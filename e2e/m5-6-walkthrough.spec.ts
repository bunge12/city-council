import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import {
  BUILD_LEVELS,
  CUSTOM_TYPE_BASE,
  INCOME_LINES,
  LEVEL_GROUND,
  PROTOCOL_VERSION,
  ROAD_TYPES,
  SNAPSHOT_VERSION,
  TIME_BALANCE,
  TRUMPET_RAMPS,
  createState,
  deserialize,
  findRouteBetween,
  generateTerrain,
  hashState,
  heightAt,
  levelOffset,
  replayFrom,
  roadTypeIndex,
  routingGraphOf,
  serialize,
  step,
  submit,
  type LogEntry,
  type SimState,
} from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";
import { M5_6_STATE } from "./browser-state";
import { canvasShot, cityReady, frames, hideNotes, openCity, settingsButton, settle } from "./helpers";
import { AVENUE, CROSS_NORTH, CROSS_X, DIAMOND_STREET, DIAMOND_X, ELEVATED_Z, FOUR_WAY, HOUSES, MAKE_Z, SEED, SPLIT, T_JUNCTION, replayBase, walkthroughCityFile } from "./m5-6-walkthrough-city";

// The M5.6 exit test from docs/milestones/M5_6.md (issue M5.6-18, #829), as
// one walkthrough a player could do by hand, run once on WebGPU (when the
// browser has an adapter) and once on the `?webgl` fallback, in the
// `walkthrough` project: against the production build or, with BASE_URL,
// the public address.
//
// It opens the walkthrough city (m5-6-walkthrough-city.ts): a save from
// before M5.6-14 with two highways meeting at one level, and on it, built
// and grown in Node from commands, an elevated highway with a street and a
// ground highway under it, a four-way junction of streets, a street of
// houses and an avenue with shops on both sides.
//
// The page holds every demand bar full (`M5_6_STATE`), as Node grew the
// city, so step 3's lots build within days and step 16 replays the whole
// log under the same hold. Right after opening, the walkthrough holds the
// worker's clock and runs the sim at 1x on it: the sim steps only when a
// step advances it, so nothing is charged between a price on screen and the
// click that pays it, and the outcome does not depend on the runner's speed.
// Step 15 releases the clock, paused, before it saves and reloads.
//
// Step 17's sim tests run in CI beside it. Screenshots of each step land in
// walkthrough-screenshots/m5-6-<backend>/ and are attached to the report.

type Vec3 = readonly [number, number, number];
interface Roads {
  nodeX: ArrayLike<number>;
  nodeZ: ArrayLike<number>;
  nodeHeight: ArrayLike<number>;
  segA: ArrayLike<number>;
  segB: ArrayLike<number>;
  segType: ArrayLike<number>;
  segFlags: ArrayLike<number>;
  segLevelA: ArrayLike<number>;
  segLevelB: ArrayLike<number>;
  segCX: ArrayLike<number>;
  segCZ: ArrayLike<number>;
  segLength: ArrayLike<number>;
}
declare const window: {
  cityCouncil: {
    mirror: {
      state: {
        tick: number;
        roads: Roads;
        budget: { treasury: number; month: ArrayLike<number> };
        buildings: { flags: ArrayLike<number>; builtAt: ArrayLike<number>; firstSeg: ArrayLike<number>; firstSide: ArrayLike<number>; firstPlace: ArrayLike<number> };
      } | null;
    };
    sendCommand(type: string, payload: unknown): { ok: boolean; reason?: string } | Promise<{ ok: boolean; reason?: string }>;
    holdClock(): Promise<number>;
    advance(steps: number): Promise<number>;
    releaseClock(): Promise<number>;
    downloadCity(): Promise<{ hash: string; tick: number }>;
    saves: { status: { city: { id: string }; loadedFrom: string; loadedTick: number } | null };
    renderStatus(): { backend: string } | null;
    view: Promise<{ junctionMarks(): { gores: number; paintedGores: number; islands: number; yieldEnds: number } }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };
declare const navigator: { gpu?: { requestAdapter(): Promise<unknown> } };

const VIEWPORT = { width: 1280, height: 800 };
test.use({ viewport: VIEWPORT, storageState: M5_6_STATE });
// One city, four interchanges and a roundabout drafted and built, a reload and two more cities opened, on a
// machine that may have no GPU. 26 minutes is a third of the walkthrough-m5-6 job's 80, so a test that times out
// twice still leaves its job time to report (issue #228, scripts/check-e2e-timeouts.mjs).
test.setTimeout(1_560_000);

const SCREENSHOTS = "walkthrough-screenshots";
const DAY = TIME_BALANCE.ticksPerDay;
const terrain = generateTerrain(SEED);
const groundAt = (x: number, z: number): number => Math.max(heightAt(terrain, x, z), terrain.waterLevel);
const typeOf = (id: string): number => roadTypeIndex(id);
const RAMP = typeOf("highwayRamp");
const RINGS = ["roundabout1", "roundabout2", "roundabout3"].map(typeOf);
/** The exit test's row: a sidewalk, a parking lane, two lanes running opposite ways, a parking lane and a sidewalk. */
const PARKING_AVENUE = ["sidewalk", "parking", "lane", "lane", "parking", "sidewalk"];
/** Where step 3 draws the new type, in two pieces west to east, so one piece still uses it after the other's upgrade (step 4). */
const NEW_ROAD = { x0: 3950, xm: 4070, x1: 4190, z: 4450 };
/** Step 6's roads: the large avenue and the 3-lane one-way, west to east. The one-way highways split `SPLIT`'s highway. */
const LARGE_Z = 2300;
const ONE_WAY3_Z = 2450;
/** Step 7's curved pair: from, the curve's control point, and to. */
const PAIR = { from: [4850, 3950], control: [5050, 3950], to: [5250, 4050] } as const;

interface Variant {
  name: "webgpu" | "webgl";
  query: string;
}
const WEBGPU = { name: "webgpu", query: "" } as const satisfies Variant;
const WEBGL = { name: "webgl", query: "webgl" } as const satisfies Variant;

// ---- The page ----

async function shot(page: Page, info: TestInfo, dir: string, name: string, whole = true): Promise<void> {
  mkdirSync(join(SCREENSHOTS, dir), { recursive: true });
  const path = join(SCREENSHOTS, dir, `${name}.png`);
  await frames(page, 2);
  const body = whole ? await page.screenshot({ path }) : await canvasShot(page);
  if (!whole) writeFileSync(path, body);
  await info.attach(name, { body, contentType: "image/png" });
}

/** Points the camera down at (x, z) from `height` up and `back` times that to the south, and waits until it is drawn. */
async function look(page: Page, x: number, z: number, height: number, back = 0.6): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await settle(page, { timeout: 300_000 });
  await frames(page, 2);
}

async function screenAt(page: Page, x: number, z: number, y = groundAt(x, z)): Promise<{ x: number; y: number }> {
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, y, z] as const);
}

async function hoverAt(page: Page, x: number, z: number, y?: number): Promise<{ x: number; y: number }> {
  const p = await screenAt(page, x, z, y);
  await page.mouse.move(p.x - 20, p.y - 20);
  await page.mouse.move(p.x, p.y, { steps: 6 });
  await frames(page, 3);
  return p;
}

async function clickAt(page: Page, x: number, z: number, y?: number): Promise<void> {
  const p = await hoverAt(page, x, z, y);
  await page.mouse.click(p.x, p.y);
  await frames(page, 2);
}

/** Every tool off and the pointer out of the way. */
async function away(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 400);
  await frames(page, 3);
}

const tickOf = async (page: Page): Promise<number> => (await page.evaluate(() => window.cityCouncil.mirror.state?.tick)) ?? 0;
/**
 * The treasury and this month's income and expenses so far. A city with people in it earns a little each tick
 * (taxes on trips), so a charge is read from the expenses, and the treasury's fall is that less the income between.
 */
const money = (page: Page) =>
  page.evaluate((incomeLines) => {
    const b = window.cityCouncil.mirror.state?.budget;
    let income = 0;
    let expenses = 0;
    for (let i = 0; i < (b?.month.length ?? 0); i++) {
      if (i < incomeLines) income += b?.month[i] ?? 0;
      else expenses += b?.month[i] ?? 0;
    }
    return { treasury: b?.treasury ?? NaN, income, expenses };
  }, INCOME_LINES);

/** Checks the charge between `before` and now was exactly `price`, and the treasury fell by it, less what the city earned meanwhile. */
async function chargedExactly(page: Page, before: Awaited<ReturnType<typeof money>>, price: number, what: string): Promise<void> {
  const after = await money(page);
  expect(after.expenses - before.expenses, `${what}: the charge`).toBe(price);
  expect(before.treasury - after.treasury, `${what}: the treasury's fall`).toBe(price - (after.income - before.income));
}
const advance = (page: Page, n: number) => page.evaluate((n) => window.cityCouncil.advance(n), n);

/** Sends a command with the clock held, runs the one step that applies it, and returns its outcome. */
async function heldCommand(page: Page, type: string, payload: unknown): Promise<{ ok: boolean; reason?: string }> {
  return page.evaluate(async ([type, payload]) => {
    const result = window.cityCouncil.sendCommand(type, payload);
    await window.cityCouncil.advance(1);
    return result;
  }, [type, payload] as const);
}

/**
 * Steps the held clock to a few ticks into a game day, so the next ticks charge no upkeep and close no month: a
 * price on screen and the charge for it can then be compared exactly. Upkeep is charged a day at a time.
 */
async function clearOfTheDay(page: Page): Promise<void> {
  const into = (await tickOf(page)) % DAY;
  if (into >= 2 && into < DAY - 30) return;
  await advance(page, (DAY - into + 2) % DAY || DAY);
}

/**
 * Runs `body` with the sim paused under the held clock, as the exit test asks of a build whose price it checks: a
 * paused step applies commands and leaves the tick where it is, so nothing is charged or earned but the build.
 */
async function whilePaused(page: Page, body: () => Promise<void>): Promise<void> {
  expect(await heldCommand(page, "SetSpeed", { speed: 0 })).toMatchObject({ ok: true });
  await expect(page.locator("#sim-speed")).toHaveText("paused");
  try {
    await body();
  } finally {
    expect(await heldCommand(page, "SetSpeed", { speed: 1 })).toMatchObject({ ok: true });
  }
}

/** Steps the held clock a few ticks at a time until `done`. */
async function stepUntil(page: Page, done: () => Promise<boolean>, timeout = 60_000): Promise<void> {
  await expect
    .poll(async () => {
      if (await done()) return true;
      await advance(page, 5);
      return done();
    }, { timeout })
    .toBe(true);
}

/** Live segments of each type in `types`, each as its id and its ends. */
const segmentsOf = (page: Page, types: readonly number[]) =>
  page.evaluate((types) => {
    const r = window.cityCouncil.mirror.state?.roads;
    const out: { s: number; ax: number; az: number; ay: number; la: number; bx: number; bz: number; by: number; lb: number; cx: number; cz: number; length: number }[] = [];
    if (!r) return out;
    for (let s = 0; s < r.segFlags.length; s++) {
      if (((r.segFlags[s] ?? 0) & 1) === 0 || !types.includes(r.segType[s] ?? -1)) continue;
      const a = r.segA[s] ?? 0;
      const b = r.segB[s] ?? 0;
      out.push({ s, ax: r.nodeX[a] ?? 0, az: r.nodeZ[a] ?? 0, ay: r.nodeHeight[a] ?? 0, la: r.segLevelA[s] ?? 0, bx: r.nodeX[b] ?? 0, bz: r.nodeZ[b] ?? 0, by: r.nodeHeight[b] ?? 0, lb: r.segLevelB[s] ?? 0, cx: r.segCX[s] ?? 0, cz: r.segCZ[s] ?? 0, length: r.segLength[s] ?? 0 });
    }
    return out;
  }, types);
const countOf = async (page: Page, types: readonly number[]) => (await segmentsOf(page, types)).length;

/** Each live building as `id@builtAt:segment/side/place`, so a building rebuilt under the same id does not pass for the old one. */
const standing = (page: Page) =>
  page.evaluate(() => {
    const b = window.cityCouncil.mirror.state?.buildings;
    const out: string[] = [];
    if (!b) return out;
    for (let id = 0; id < b.flags.length; id++) if (((b.flags[id] ?? 0) & 1) !== 0) out.push(`${id}@${b.builtAt[id]}:${b.firstSeg[id]}/${b.firstSide[id]}/${b.firstPlace[id]}`);
    return out;
  });
const onSegments = (all: readonly string[], segs: readonly number[]) => all.filter((b) => segs.includes(Number(b.split(":")[1]?.split("/")[0])));

/** The gores, painted gores, ring islands and yield ends the page's road layer draws. */
const junctionMarks = (page: Page) => page.evaluate(async () => (await window.cityCouncil.view).junctionMarks());

/** The page's city as a file, read back in Node: the state and the whole command log. */
async function download(page: Page, info: TestInfo, name: string): Promise<{ state: SimState; tick: number; log: LogEntry[] }> {
  const [file] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => window.cityCouncil.downloadCity())]);
  const path = info.outputPath(name, file.suggestedFilename());
  await file.saveAs(path);
  const { header, state, pagedLog } = deserialize(new Uint8Array(readFileSync(path)));
  return { state, tick: header.tick, log: [...pagedLog, ...state.log] };
}

/** Opens the walkthrough city on the variant's backend at Low, checks it drew on the backend asked for, and holds its clock at 1x. */
async function openWalkthroughCity(page: Page, info: TestInfo, variant: Variant): Promise<"webgpu" | "webgl2"> {
  const { bytes } = walkthroughCityFile();
  await openCity(page, bytes, { query: [variant.query, "preset=low"].filter((q) => q !== "").join("&"), name: "M5.6 walkthrough", timeout: 300_000 });
  const hasWebGpu = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  // CI starts Chromium with a software WebGPU adapter (playwright.config.ts).
  if (variant.name === "webgpu" && process.env["CI"]) expect(hasWebGpu, "CI must have a WebGPU adapter").toBe(true);
  const want = variant.name === "webgpu" && hasWebGpu ? "webgpu" : "webgl2";
  if (variant.name === "webgpu" && !hasWebGpu) info.annotations.push({ type: "backend", description: "no WebGPU adapter in this browser; ran on the WebGL 2 fallback" });
  expect((await page.evaluate(() => window.cityCouncil.renderStatus()))?.backend).toBe(want);
  await expect(page.locator("#sim-speed")).toHaveText("paused");
  await page.evaluate(() => window.cityCouncil.holdClock());
  expect(await heldCommand(page, "SetSpeed", { speed: 1 })).toMatchObject({ ok: true });
  await page.locator("#view").focus();
  return want;
}

/** Turns the interchange tool on, points at (x, z), checks `template` shows, and clicks to open it as a draft whose price is current. */
async function draftInterchangeAt(page: Page, x: number, z: number, template: string, y?: number): Promise<void> {
  await page.keyboard.press("Shift+KeyI");
  await expect(page.locator("#interchange-tool")).toHaveAttribute("aria-pressed", "true");
  const p = await hoverAt(page, x, z, y);
  await expect(page.locator("#interchange-readout")).toHaveAttribute("data-kind", "draft");
  await expect(page.locator("#interchange-readout")).toHaveAttribute("data-template", template);
  await page.mouse.click(p.x, p.y);
  const draft = page.locator("#interchange-draft");
  await expect(draft).toHaveAttribute("data-ok", "true");
  await expect(draft).toHaveAttribute("data-current", "true");
  await expect(draft).toHaveAttribute("data-template", template);
}

/**
 * Builds the open draft of the interchange or roundabout tool with its Build button, with the sim paused, and checks
 * the treasury fell by exactly the net cost the panel showed.
 */
async function buildDraft(page: Page, tool: "interchange" | "roundabout", types: readonly number[]): Promise<number> {
  await page.mouse.move(10, 400);
  const draft = page.locator(`#${tool}-draft`);
  let net = 0;
  await whilePaused(page, async () => {
    await expect(draft).toHaveAttribute("data-current", "true");
    net = Number(await draft.getAttribute("data-net"));
    expect(net).toBeGreaterThan(0);
    const before = await countOf(page, types);
    const was = await money(page);
    const tick = await tickOf(page);
    await expect(page.locator(`#${tool}-build`)).toBeEnabled();
    await page.locator(`#${tool}-build`).click();
    // CreatePlan, then BuildPlan: each lands on the next step the walkthrough lets the worker take.
    await expect
      .poll(async () => {
        await advance(page, 1);
        return countOf(page, types);
      }, { timeout: 60_000 })
      .toBeGreaterThan(before);
    await expect(draft).toHaveCount(0);
    expect(await tickOf(page), "paused: no tick passed").toBe(tick);
    await chargedExactly(page, was, net, "the draft's net cost");
  });
  await away(page);
  await planModeOff(page);
  return net;
}

/** The road tool's level row, lowest first, as its Lower (4) and Raise (5) keys step through it. */
const LEVELS = ["tunnel", "ground", "elevated1", "elevated2"] as const;

/** Steps the road tool's level row to the level numbered `level` (BUILD_LEVELS). */
async function setLevel(page: Page, level: number): Promise<void> {
  const want = Object.entries(BUILD_LEVELS).find(([, n]) => n === level)?.[0] ?? "ground";
  for (let i = 0; i < 4; i++) {
    const now = (await page.locator("#road-level").getAttribute("data-level")) ?? "ground";
    if (now === want) return;
    await page.keyboard.press(LEVELS.indexOf(want as (typeof LEVELS)[number]) > LEVELS.indexOf(now as (typeof LEVELS)[number]) ? "Digit5" : "Digit4");
  }
  await expect(page.locator("#road-level")).toHaveAttribute("data-level", want);
}

/** Plan mode off, which a draft of the interchange or roundabout tool turns on: the road tool builds again. */
async function planModeOff(page: Page): Promise<void> {
  if ((await page.locator("#plan-switch").getAttribute("aria-pressed")) === "true") await page.keyboard.press("KeyF");
  await expect(page.locator("#plan-switch")).toHaveAttribute("aria-pressed", "false");
}

/** Fills the builder's slots left to right, in class `classId`. */
async function fillRow(page: Page, classId: string, kinds: readonly string[]): Promise<void> {
  await page.locator(`#rb-class-${classId}`).click();
  for (const [i, kind] of kinds.entries()) {
    await page.locator(`#rb-slot-${i}`).click();
    await page.locator(`#rb-kind-${kind}`).click();
  }
}

/** Draws a road of the type picked from (x0, z0) to (x1, z1) with the road tool, looking down on it, and steps until `types` have more live segments. */
async function drawRoad(page: Page, from: readonly [number, number], to: readonly [number, number], types: readonly number[]): Promise<void> {
  const before = await countOf(page, types);
  // Looking from the south, the middle of the road a little above the screen's: the road tray covers the bottom.
  await look(page, (from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + 60, 500, 0.5);
  await clickAt(page, from[0], from[1]);
  await hoverAt(page, to[0], to[1]);
  await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
  await clickAt(page, to[0], to[1]);
  await stepUntil(page, async () => (await countOf(page, types)) > before);
  await page.keyboard.press("Escape");
}

// ---- The steps ----

async function walkthrough(page: Page, info: TestInfo, variant: Variant): Promise<void> {
  const dir = `m5-6-${variant.name}`;
  let backend: "webgpu" | "webgl2" = "webgl2";

  await test.step("1. open the city: the build bar groups the road types by width, small, medium and large, and a street is 12 m across, an avenue 18 m and a highway 24 m", async () => {
    backend = await openWalkthroughCity(page, info, variant);
    info.annotations.push({ type: "backend", description: backend });
    await look(page, (AVENUE.x0 + AVENUE.x1) / 2, (AVENUE.z + HOUSES.z) / 2, 260);
    await page.keyboard.press("KeyR");
    for (const [size, id, width] of [
      ["small", "street", 12],
      ["medium", "avenue", 18],
      ["large", "highway", 24],
    ] as const) {
      await page.locator(`#road-size-${size}`).click();
      await expect(page.locator(`#road-size-${size}`)).toHaveAttribute("aria-selected", "true");
      await expect(page.locator(`#road-type-${id} .road-picture`)).toHaveAttribute("data-width", String(width));
      expect(ROAD_TYPES[typeOf(id)]?.width).toBe(width);
    }
    await expect(page.locator("#road-menu [id^=road-size-]")).toHaveCount(3);
    await shot(page, info, dir, "01-build-bar-by-width");
    await away(page);
  });

  await test.step("2. the road builder: the exit test's row in the medium class, its figures changing with a slot, rows that cannot be saved, and the type saved into the build bar under medium", async () => {
    await page.keyboard.press("Shift+KeyR");
    await expect(page.locator("#road-builder")).toBeVisible();
    const figures = page.locator("#rb-figures");
    const problems = page.locator("#rb-problems");
    const save = page.locator("#rb-save");
    await page.locator("#rb-name").fill("Parking avenue");

    await fillRow(page, "medium", ["sidewalk", "verge", "verge", "verge", "verge", "sidewalk"]);
    await expect(problems).toHaveText("A road needs at least one lane");
    await expect(save).toBeDisabled();
    await fillRow(page, "medium", ["sidewalk", "lane", "lane", "median", "lane", "sidewalk"]);
    await page.locator("#rb-slot-2").click();
    await page.locator("#rb-flip").click();
    await page.locator("#rb-slot-4").click();
    await page.locator("#rb-flip").click();
    await expect(problems).toContainText("must sit together");
    await expect(save).toBeDisabled();
    await shot(page, info, dir, "02-a-direction-apart-cannot-be-saved");

    await fillRow(page, "medium", PARKING_AVENUE);
    await expect(figures).toHaveAttribute("data-lanes", "2");
    await expect(figures).toContainText("1 forward, 1 back");
    await expect(figures).toContainText("vehicles an hour");
    await expect(figures).toContainText("a metre");
    const price = await figures.getAttribute("data-price");
    const capacity = await figures.getAttribute("data-capacity");
    // A slot changed: a parking lane becomes a third lane, and the lanes, the capacity and the price change with it.
    await page.locator("#rb-slot-1").click();
    await page.locator("#rb-kind-lane").click();
    await expect(figures).toHaveAttribute("data-lanes", "3");
    expect(await figures.getAttribute("data-capacity")).not.toBe(capacity);
    expect(await figures.getAttribute("data-price")).not.toBe(price);
    await page.locator("#rb-slot-1").click();
    await page.locator("#rb-kind-parking").click();
    await expect(figures).toHaveAttribute("data-lanes", "2");
    await expect(figures).toHaveAttribute("data-price", price ?? "");
    await expect(save).toBeEnabled();
    await shot(page, info, dir, "02-the-row-filled-with-its-figures");
    await save.click();
    await advance(page, 1);
    await expect(page.locator('#rb-custom li[data-type="custom:1"]')).toContainText("Parking avenue");
    await page.keyboard.press("Shift+KeyR");
    await expect(page.locator("#road-builder")).toBeHidden();
    await page.keyboard.press("KeyR");
    await page.locator("#road-size-medium").click();
    const card = page.locator("#road-type-custom-1");
    await expect(card.locator(".road-card-name .label")).toHaveText("Parking avenue");
    await expect(card.locator(".road-picture")).toHaveAttribute("data-slots", "sidewalk,parking,lane-backward,lane-forward,parking,sidewalk");
    await shot(page, info, dir, "02-the-new-type-under-medium");
  });

  await test.step("3. a road of the new type, zoned both sides, buildings grown; the upgrade tool with the avenue says it takes no lots, and the click leaves every building on its ground with four lanes on the road", async () => {
    await look(page, (NEW_ROAD.x0 + NEW_ROAD.x1) / 2, NEW_ROAD.z, 300);
    await page.locator("#road-type-custom-1").click();
    await expect(page.locator("#road-type-custom-1")).toHaveAttribute("aria-pressed", "true");
    const custom = [CUSTOM_TYPE_BASE];
    await clickAt(page, NEW_ROAD.x0, NEW_ROAD.z);
    await hoverAt(page, NEW_ROAD.xm, NEW_ROAD.z);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-type", "custom:1");
    await expect(page.locator("#road-readout")).toHaveAttribute("data-width", "18");
    await clickAt(page, NEW_ROAD.xm, NEW_ROAD.z);
    await stepUntil(page, async () => (await countOf(page, custom)) >= 1);
    // The tool starts afresh after each road: the second piece from the first one's end.
    await clickAt(page, NEW_ROAD.xm, NEW_ROAD.z);
    await hoverAt(page, NEW_ROAD.x1, NEW_ROAD.z);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
    await clickAt(page, NEW_ROAD.x1, NEW_ROAD.z);
    await stepUntil(page, async () => (await countOf(page, custom)) >= 2);
    await away(page);
    const pieces = (await segmentsOf(page, custom)).map((r) => r.s);
    expect(pieces).toHaveLength(2);
    // Both sides of both pieces, for houses, with the zone tool's command, then game days on the held clock until houses stand on both pieces.
    for (const side of [-1, 1]) {
      const z = NEW_ROAD.z + side * 25;
      expect(await heldCommand(page, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: NEW_ROAD.x0 + 6, z }, to: { x: NEW_ROAD.x1 - 6, z }, width: 30 }] })).toMatchObject({ ok: true });
    }
    for (let day = 0; day < 40; day++) {
      const all = await standing(page);
      if (pieces.every((p) => onSegments(all, [p]).length >= 3)) break;
      await advance(page, DAY);
    }
    const grown = await standing(page);
    for (const p of pieces) expect(onSegments(grown, [p]).length, `houses on piece ${p}`).toBeGreaterThanOrEqual(3);
    await shot(page, info, dir, "03-the-new-road-with-houses");

    await page.keyboard.press("KeyV");
    await page.keyboard.press("KeyX");
    await expect(page.locator("#upgrade-tool")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#road-type-avenue")).toHaveAttribute("aria-pressed", "true");
    const target = pieces[0] as number;
    const ends = (await segmentsOf(page, custom)).find((r) => r.s === target);
    if (!ends) throw new Error("the first piece is gone");
    // Shift takes the whole piece (issue 86).
    await page.keyboard.down("Shift");
    const p = await hoverAt(page, (ends.ax + ends.bx) / 2, (ends.az + ends.bz) / 2);
    const readout = page.locator("#edit-readout");
    await expect(readout).toHaveAttribute("data-kind", "upgrade");
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toHaveAttribute("data-keeps-edge", "true");
    await expect(readout).toHaveAttribute("data-clears", "0");
    await expect(page.locator("#edit-no-lots")).toHaveText("Takes no lots: the road keeps its edge");
    await shot(page, info, dir, "03-takes-no-lots");
    const before = onSegments(await standing(page), [target]);
    await page.mouse.click(p.x, p.y);
    await page.keyboard.up("Shift");
    await stepUntil(page, async () => (await countOf(page, custom)) === 1);
    // The cells beside the road settle over a few ticks, and a building whose lot no longer stood would go then.
    await advance(page, 20);
    const after = await standing(page);
    for (const b of before) expect(after, "every building beside the upgraded piece still stands on its ground").toContain(b);
    const avenue = (await segmentsOf(page, [typeOf("avenue")])).map((r) => r.s);
    expect(avenue, "the piece is an avenue now, four lanes").toContain(target);
    await away(page);
    await shot(page, info, dir, "03-upgraded-to-an-avenue");
  });

  await test.step("4. the type in use cannot be deleted, and the panel says why; a second type that no road or plan uses is deleted", async () => {
    await page.keyboard.press("Shift+KeyR");
    const used = page.locator('#rb-custom li[data-type="custom:1"]');
    await expect(used).toHaveAttribute("data-roads", "1");
    await expect(used.locator(".rb-delete")).toBeDisabled();
    await expect(used.locator(".rb-delete")).toHaveAttribute("title", "Used by 1 road and 0 plan items");
    await fillRow(page, "small", ["sidewalk", "lane", "lane", "sidewalk"]);
    await page.locator("#rb-name").fill("Spare street");
    await page.locator("#rb-save").click();
    await advance(page, 1);
    const spare = page.locator('#rb-custom li[data-type="custom:2"]');
    await expect(spare).toContainText("Spare street");
    await used.scrollIntoViewIfNeeded();
    await shot(page, info, dir, "04-delete-disabled-on-the-type-in-use");
    await spare.locator(".rb-delete").click();
    await advance(page, 1);
    await expect(spare).toHaveCount(0);
    await expect(used).toHaveCount(1);
    await page.keyboard.press("Shift+KeyR");
    await expect(page.locator("#road-builder")).toBeHidden();
  });

  await test.step("5. the street of houses hovered with the avenue: every lot beside it marked, the count, the residents and the price split; the click takes them for exactly that total, and no building is left moved back", async () => {
    await look(page, (HOUSES.x0 + HOUSES.x1) / 2, HOUSES.z, 300);
    const street = (await segmentsOf(page, [typeOf("street")])).filter((r) => r.az === HOUSES.z && r.bz === HOUSES.z).map((r) => r.s);
    expect(street.length).toBeGreaterThan(0);
    const houses = onSegments(await standing(page), street);
    expect(houses.length).toBeGreaterThan(4);
    await page.keyboard.press("KeyV");
    await page.keyboard.press("KeyX");
    await expect(page.locator("#road-type-avenue")).toHaveAttribute("aria-pressed", "true");
    await clearOfTheDay(page);
    await page.keyboard.down("Shift");
    const p = await hoverAt(page, (HOUSES.x0 + HOUSES.x1) / 2, HOUSES.z);
    const readout = page.locator("#edit-readout");
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(readout).toHaveAttribute("data-keeps-edge", "false");
    const n = Number(await readout.getAttribute("data-clears"));
    expect(n, "every house beside the street").toBe(houses.length);
    // Every lot beside the stretch is marked in red: the page marks the buildings the readout counts.
    await expect.poll(() => page.evaluate(() => document.body.dataset["buildingsToClear"])).toBe(String(n));
    await expect(page.locator("#edit-clears")).toContainText(`${n} buildings`);
    await expect(page.locator("#edit-clears")).toContainText("residents");
    await expect(page.locator("#edit-split")).toContainText(/^Construction .+ · compensation .+ · total .+$/);
    const total = Number(await readout.getAttribute("data-price"));
    const compensation = Number(await readout.getAttribute("data-compensation"));
    expect(compensation).toBeGreaterThan(0);
    expect(total).toBeGreaterThan(compensation);
    await shot(page, info, dir, "05-widening-marks-the-houses");
    await whilePaused(page, async () => {
      const was = await money(page);
      const tick = await tickOf(page);
      await page.mouse.click(p.x, p.y);
      await page.keyboard.up("Shift");
      let steps = 0;
      await expect
        .poll(async () => {
          await advance(page, 1);
          steps++;
          return (await segmentsOf(page, [typeOf("avenue")])).some((r) => r.az === HOUSES.z && r.bz === HOUSES.z);
        }, { timeout: 60_000 })
        .toBe(true);
      expect(await tickOf(page), "paused: no tick passed").toBe(tick);
      info.annotations.push({ type: "step 5", description: `${n} buildings, total ${total}, compensation ${compensation}, applied after ${steps} paused steps` });
      await chargedExactly(page, was, total, "the widening's total");
    });
    const after = await standing(page);
    for (const h of houses) expect(after, "a house beside the widened street").not.toContain(h);
    const widened = (await segmentsOf(page, [typeOf("avenue")])).filter((r) => r.az === HOUSES.z && r.bz === HOUSES.z).map((r) => r.s);
    expect(onSegments(after, widened), "no building left standing moved back").toEqual([]);
    await away(page);
    await shot(page, info, dir, "05-widened-the-houses-gone");
  });

  await test.step("6. a large avenue, a 3-lane one-way and a one-way highway, each picked by its key; a highway splits into two one-way highways at a merge", async () => {
    await look(page, 4200, 2600, 650);
    await page.keyboard.press("KeyR");
    for (const [id, key, z] of [
      ["largeAvenue", "Shift+KeyX", LARGE_Z],
      ["oneWay3", "Shift+KeyC", ONE_WAY3_Z],
    ] as const) {
      await page.keyboard.press(key);
      await expect(page.locator(`#road-type-${id}`)).toHaveAttribute("aria-pressed", "true");
      await drawRoad(page, [4000, z], [4400, z], [typeOf(id)]);
    }
    await page.keyboard.press("Shift+KeyJ");
    await expect(page.locator("#road-type-highwayOneWay")).toHaveAttribute("aria-pressed", "true");
    // Traffic keeps right: eastbound leaves on the south side (+z), westbound joins from the north.
    await drawRoad(page, [SPLIT.x, SPLIT.z], [SPLIT.x + 300, SPLIT.z + 120], [typeOf("highwayOneWay")]);
    await page.keyboard.press("Shift+KeyJ");
    await drawRoad(page, [SPLIT.x + 300, SPLIT.z - 120], [SPLIT.x, SPLIT.z], [typeOf("highwayOneWay")]);
    const split = await segmentsOf(page, [typeOf("highwayOneWay")]);
    expect(split.filter((r) => (r.ax === SPLIT.x && r.az === SPLIT.z) || (r.bx === SPLIT.x && r.bz === SPLIT.z)), "both one-way highways meet the highway's end").toHaveLength(2);
    await away(page);
    await shot(page, info, dir, "06-new-types-and-the-split");
    await look(page, SPLIT.x + 40, SPLIT.z, 140, 0.9);
    await shot(page, info, dir, "06-the-split-close");
  });

  await test.step("7. the parallel road tool: one stroke draws a curved pair of one-ways with a 6 m median, their arrows opposite ways, and one undo takes both back", async () => {
    await look(page, PAIR.control[0], PAIR.control[1] + 40, 600);
    const oneWay = [typeOf("oneWay")];
    const before = await countOf(page, oneWay);
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyC");
    await page.keyboard.press("KeyY");
    if ((await page.locator("#road-parallel").getAttribute("aria-pressed")) !== "true") await page.keyboard.press("Digit8");
    await expect(page.locator("#road-parallel")).toHaveAttribute("aria-pressed", "true");
    await clickAt(page, PAIR.from[0], PAIR.from[1]);
    await clickAt(page, PAIR.control[0], PAIR.control[1]);
    await hoverAt(page, PAIR.to[0], PAIR.to[1]);
    for (let i = 0; i < 4 && (await page.locator("#road-readout").getAttribute("data-pair-gap")) !== "6"; i++) {
      await page.keyboard.press("Digit9");
      await frames(page, 2);
    }
    await expect(page.locator("#road-readout")).toHaveAttribute("data-pair-gap", "6");
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
    await shot(page, info, dir, "07-curved-pair-preview");
    await clickAt(page, PAIR.to[0], PAIR.to[1]);
    await stepUntil(page, async () => (await countOf(page, oneWay)) >= before + 2);
    const pair = (await segmentsOf(page, oneWay)).slice(0);
    const eastward = pair.filter((r) => r.bx > r.ax).length;
    expect(eastward * 2, "half the pair's pieces run each way").toBe(pair.length - before);
    if ((await page.locator("#road-parallel").getAttribute("aria-pressed")) === "true") await page.keyboard.press("Digit8");
    await page.keyboard.press("KeyT");
    await away(page);
    await shot(page, info, dir, "07-curved-pair-built");
    await page.keyboard.press("Control+KeyZ");
    await stepUntil(page, async () => (await countOf(page, oneWay)) === before);
  });

  await test.step("8. the highway over the street: the interchange tool drafts a diamond in plan mode with its cost and the buildings it takes, and builds it for the cost shown", async () => {
    await look(page, DIAMOND_X, ELEVATED_Z, 900);
    await draftInterchangeAt(page, DIAMOND_X, ELEVATED_Z, "diamond");
    const draft = page.locator("#interchange-draft");
    await expect(draft).toHaveAttribute("data-items", "4");
    // A draft is drawn in plan mode, with the buildings it takes counted in the panel.
    await expect(page.locator("#plan-switch")).toHaveAttribute("aria-pressed", "true");
    await expect(draft).toHaveAttribute("data-taken", /^\d+$/);
    await page.mouse.move(10, 400);
    await shot(page, info, dir, "08-diamond-draft");
    await buildDraft(page, "interchange", [RAMP]);
    await look(page, DIAMOND_X, ELEVATED_Z, 600);
    await shot(page, info, dir, "08-diamond-built");
  });

  await test.step("9. the same-level T: the draft is a trumpet that cuts the ending highway back and puts four ramps in its place, two on another level; switched to a directional T and back, and the trumpet built", async () => {
    await look(page, T_JUNCTION.x, T_JUNCTION.z + 100, 1000);
    await draftInterchangeAt(page, T_JUNCTION.x, T_JUNCTION.z, "trumpet");
    await expect(page.locator(".interchange-template")).toHaveText(["Trumpet", "Directional T"]);
    // Four ramps in the ending highway's place.
    await expect(page.locator("#interchange-ramps label[data-ramp]")).toHaveCount(TRUMPET_RAMPS.length);
    expect(TRUMPET_RAMPS).toHaveLength(4);
    await page.mouse.move(10, 400);
    await shot(page, info, dir, "09-trumpet-draft");
    const draft = page.locator("#interchange-draft");
    await page.locator('.interchange-template[data-template="directionalT"]').click();
    await expect(draft).toHaveAttribute("data-template", "directionalT");
    await expect(draft).toHaveAttribute("data-current", "true");
    await page.mouse.move(10, 400);
    await shot(page, info, dir, "09-directional-t-draft");
    await page.locator('.interchange-template[data-template="trumpet"]').click();
    await expect(draft).toHaveAttribute("data-template", "trumpet");
    // The ending highway: the T's stem, on x = 5500 north of where the ground highway under the cloverleaf starts.
    const stemOf = async () => (await segmentsOf(page, [typeOf("highway")])).filter((r) => r.ax === T_JUNCTION.x && r.bx === T_JUNCTION.x && Math.max(r.az, r.bz) < CROSS_NORTH);
    const stem = await stemOf();
    const stemLength = stem.reduce((n, r) => n + Math.abs(r.bz - r.az), 0);
    await buildDraft(page, "interchange", [RAMP]);
    const cut = await stemOf();
    expect(cut.reduce((n, r) => n + Math.abs(r.bz - r.az), 0), "the ending highway is cut back").toBeLessThan(stemLength);
    const near = (await segmentsOf(page, [RAMP])).filter((r) => Math.hypot(r.ax - T_JUNCTION.x, r.az - T_JUNCTION.z) < 700 && Math.hypot(r.bx - T_JUNCTION.x, r.bz - T_JUNCTION.z) < 700);
    expect(near.filter((r) => r.la !== LEVEL_GROUND || r.lb !== LEVEL_GROUND).length, "ramp pieces on another level").toBeGreaterThanOrEqual(2);
    await look(page, T_JUNCTION.x, T_JUNCTION.z + 100, 800);
    await shot(page, info, dir, "09-trumpet-built");
  });

  await test.step("10. a new highway ended on another with the road tool: the tool offers Make interchange at the junction, and taking it opens the same draft", async () => {
    const from = [CROSS_X + 500, MAKE_Z] as const;
    await look(page, CROSS_X + 150, MAKE_Z, 1100, 0.3);
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyT");
    await page.keyboard.press("KeyJ");
    await expect(page.locator("#road-type-highway")).toHaveAttribute("aria-pressed", "true");
    await clickAt(page, from[0], from[1]);
    const p = await hoverAt(page, CROSS_X, MAKE_Z);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "false");
    await expect(page.locator("#road-make-interchange")).toHaveText("Click: Make interchange, with ramps in place of the junction");
    await shot(page, info, dir, "10-make-interchange-offered");
    await page.mouse.click(p.x, p.y);
    await expect(page.locator("#interchange-tool")).toHaveAttribute("aria-pressed", "true");
    const draft = page.locator("#interchange-draft");
    await expect(draft).toHaveAttribute("data-ok", "true");
    await expect(draft).toHaveAttribute("data-template", "trumpet");
    await expect(page.locator(".interchange-template")).toHaveText(["Trumpet", "Directional T"]);
    await page.mouse.move(10, 400);
    await shot(page, info, dir, "10-the-trumpet-draft-for-the-new-highway");
    // Dropped: the draft was the step's point, and the ground it would take is step 11's view.
    await page.locator("#interchange-discard").click();
    await expect(draft).toHaveCount(0);
    await away(page);
    await planModeOff(page);
  });

  await test.step("11. where the two highways cross on different levels: a cloverleaf of four loops and four outer ramps; one loop dropped and the rest built at the cost shown", async () => {
    await look(page, CROSS_X, ELEVATED_Z, 1100);
    await draftInterchangeAt(page, CROSS_X, ELEVATED_Z, "cloverleaf");
    const ramps = page.locator("#interchange-ramps label[data-ramp]");
    await expect(ramps).toHaveCount(8);
    await expect(page.locator('#interchange-ramps label[data-ramp^="loop"]')).toHaveCount(4);
    await expect(page.locator('#interchange-ramps label[data-ramp^="outer"]')).toHaveCount(4);
    const draft = page.locator("#interchange-draft");
    const all = Number(await draft.getAttribute("data-items"));
    const allNet = Number(await draft.getAttribute("data-net"));
    await page.mouse.move(10, 400);
    await shot(page, info, dir, "11-cloverleaf-draft");
    await page.locator('#interchange-ramps label[data-ramp="loop1"] input').uncheck();
    await expect.poll(async () => Number(await draft.getAttribute("data-items"))).toBeLessThan(all);
    await expect(draft).toHaveAttribute("data-current", "true");
    expect(Number(await draft.getAttribute("data-net")), "the cost of what is kept").toBeLessThan(allNet);
    await page.mouse.move(10, 400);
    await shot(page, info, dir, "11-cloverleaf-one-loop-dropped");
    await buildDraft(page, "interchange", [RAMP]);
    await look(page, CROSS_X, ELEVATED_Z, 900);
    await shot(page, info, dir, "11-cloverleaf-built");
  });

  await test.step("12. where a ramp leaves a highway, the gore is painted: each interchange close up", async () => {
    // Counted by the page's road layer over the whole network: a gore is painted when it has room for its outline.
    const { gores, paintedGores: painted } = await junctionMarks(page);
    info.annotations.push({ type: "step 12", description: `${painted} of ${gores} gores painted` });
    expect(gores, "gores where ramps meet the highways").toBeGreaterThanOrEqual(8);
    expect(painted, "every gore painted").toBe(gores);
    for (const [name, x, z] of [
      ["diamond", DIAMOND_X, ELEVATED_Z],
      ["trumpet", T_JUNCTION.x, T_JUNCTION.z],
      ["cloverleaf", CROSS_X, ELEVATED_Z],
    ] as const) {
      await look(page, x, z, 300, 0.8);
      await shot(page, info, dir, `12-${name}-close`, false);
    }
  });

  await test.step("13. the roundabout tool at the four-way junction: the draft lays a ring with a handle for its radius; built, its middle is grass with a kerb and each street has yield markings where it joins", async () => {
    await look(page, FOUR_WAY.x, FOUR_WAY.z, 200);
    await page.keyboard.press("Shift+KeyU");
    await expect(page.locator("#roundabout-tool")).toHaveAttribute("aria-pressed", "true");
    const p = await hoverAt(page, FOUR_WAY.x, FOUR_WAY.z);
    const readout = page.locator("#roundabout-readout");
    await expect(readout).toHaveAttribute("data-kind", "draft");
    await expect(readout).toHaveAttribute("data-arms", "4");
    await page.mouse.click(p.x, p.y);
    const draft = page.locator("#roundabout-draft");
    await expect(draft).toHaveAttribute("data-ok", "true");
    await expect(draft).toHaveAttribute("data-current", "true");
    await page.mouse.move(10, 400);
    await expect.poll(() => page.evaluate(() => document.body.dataset["roundaboutHandle"] ?? ""), { message: "the radius handle", timeout: 60_000 }).not.toBe("");
    await page.mouse.move(10, 400);
    await shot(page, info, dir, "13-roundabout-draft-with-its-handle");
    await buildDraft(page, "roundabout", RINGS);
    await expect.poll(async () => (await junctionMarks(page)).islands, { message: "one island inside the ring", timeout: 60_000 }).toBe(1);
    expect((await junctionMarks(page)).yieldEnds, "each street gives way where it joins").toBe(4);
    await look(page, FOUR_WAY.x, FOUR_WAY.z, 90, 1);
    await shot(page, info, dir, "13-roundabout-built", false);
  });

  await test.step("14. one ramp of the diamond and one arm of the roundabout bulldozed with the bulldozer, and each drawn again with the road tool", async () => {
    // A ramp piece of the diamond that lands on the street, and an arm of the roundabout: a street with an end on the ring.
    // Of the diamond's ramp pieces, one on one level if there is one, else the longest: a piece that only just climbs
    // its level, drawn again by hand, can come out a metre short of the climb once the pointer snaps.
    const pieces = (await segmentsOf(page, [RAMP])).filter((r) => Math.abs(r.ax - DIAMOND_X) < 400 && Math.abs(r.az - ELEVATED_Z) < 400 && Math.abs(r.bx - DIAMOND_X) < 400 && Math.abs(r.bz - ELEVATED_Z) < 400);
    const level = pieces.filter((r) => r.la === r.lb);
    const ramp = (level.length > 0 ? level : pieces).sort((p, q) => q.length - p.length)[0];
    if (!ramp) throw new Error("no diamond ramp");
    const rings = await segmentsOf(page, RINGS);
    const onRing = (x: number, z: number) => rings.some((r) => (r.ax === x && r.az === z) || (r.bx === x && r.bz === z));
    const arm = (await segmentsOf(page, [typeOf("street")])).find((r) => onRing(r.ax, r.az) || onRing(r.bx, r.bz));
    if (!arm) throw new Error("no roundabout arm");
    for (const [what, road, types, key] of [
      ["ramp", ramp, [RAMP], "KeyI"],
      ["arm", arm, [typeOf("street")], "KeyZ"],
    ] as const) {
      const before = await countOf(page, types);
      // Each end at its level: on the deck of a raised road, so the pointer lands on it.
      const ya = road.ay + levelOffset(road.la);
      const yb = road.by + levelOffset(road.lb);
      // Half way along its curve, which bows toward its control point: a straight one's is the chord's middle.
      const mid = { x: (road.ax + 2 * road.cx + road.bx) / 4, z: (road.az + 2 * road.cz + road.bz) / 4, y: (ya + yb) / 2 };
      // From high enough that both ends clear the road tray at the bottom of the screen.
      const length = Math.hypot(road.bx - road.ax, road.bz - road.az);
      await look(page, mid.x, mid.z + Math.abs(road.bz - road.az) * 0.35, Math.max(200, length * 1.8), 0.5);
      await page.keyboard.press("KeyB");
      await expect(page.locator("#bulldoze-tool")).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.down("Shift");
      await hoverAt(page, mid.x, mid.z, mid.y);
      await expect(page.locator("#bulldoze-tag")).toBeVisible();
      await shot(page, info, dir, `14-${what}-picked-by-the-bulldozer`);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up("Shift");
      await stepUntil(page, async () => (await countOf(page, types)) < before);
      await away(page);
      await shot(page, info, dir, `14-${what}-bulldozed`);
      // Drawn again with the road tool, from its end at A to its end at B, the level row set to each end's level as it is clicked.
      // Straight, or curved through its control point where it bends.
      const curved = Math.hypot(road.cx - (road.ax + road.bx) / 2, road.cz - (road.az + road.bz) / 2) > 1;
      await page.keyboard.press("KeyR");
      // Build, not the roundabout or interchange action the road menu may still hold.
      await page.locator("#road-build").click();
      await expect(page.locator("#road-build")).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press(curved ? "KeyY" : "KeyT");
      await page.keyboard.press(key);
      await setLevel(page, road.la);
      await clickAt(page, road.ax, road.az, ya);
      if (curved) await clickAt(page, road.cx, road.cz, mid.y);
      await setLevel(page, road.lb);
      await hoverAt(page, road.bx, road.bz, yb);
      await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
      await clickAt(page, road.bx, road.bz, yb);
      await stepUntil(page, async () => (await countOf(page, types)) >= before);
      // Back as one piece between the same two places: an end at a junction is that node, and a dead end, gone with
      // the road it ended, is drawn again within a few metres, where the pointer snaps to the grid.
      const near = (x: number, z: number, x0: number, z0: number) => Math.hypot(x - x0, z - z0) < 4;
      const again = (await segmentsOf(page, types)).filter((r) => (near(r.ax, r.az, road.ax, road.az) && near(r.bx, r.bz, road.bx, road.bz)) || (near(r.ax, r.az, road.bx, road.bz) && near(r.bx, r.bz, road.ax, road.az)));
      expect(again, `the ${what} between its old ends`).toHaveLength(1);
      expect(await countOf(page, types)).toBe(before);
      await setLevel(page, LEVEL_GROUND);
      await page.keyboard.press("KeyT");
      await away(page);
      await shot(page, info, dir, `14-${what}-drawn-again`);
    }
    // The roundabout is whole again: its island, and a street giving way at each of its four joins.
    await expect.poll(async () => junctionMarks(page), { timeout: 60_000 }).toMatchObject({ islands: 1, yieldEnds: 4 });
  });

  let saved: { hash: string; tick: number } = { hash: "", tick: 0 };
  await test.step("15. reload the page: the city, its custom road type and every junction built are as they were", async () => {
    expect(await heldCommand(page, "SetSpeed", { speed: 0 })).toMatchObject({ ok: true });
    await page.evaluate(() => window.cityCouncil.releaseClock());
    await expect(page.locator("#sim-speed")).toHaveText("paused");
    const ramps = await countOf(page, [RAMP]);
    const rings = await countOf(page, RINGS);
    const menu = page.getByRole("region", { name: "City menu" });
    await settingsButton(page, "City");
    await expect(menu).toBeVisible();
    const tick = await tickOf(page);
    await menu.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("#save-status")).toContainText(`tick ${tick} at`);
    await settingsButton(page, "City");
    saved = await page.evaluate(() => window.cityCouncil.downloadCity());
    const id = (await page.evaluate(() => window.cityCouncil.saves.status))?.city.id;
    await page.reload();
    await cityReady(page, 300_000);
    await hideNotes(page);
    const status = await page.evaluate(() => window.cityCouncil.saves.status);
    expect(status?.loadedFrom).toBe("latest save");
    expect(status?.city.id).toBe(id);
    expect(await page.evaluate(() => window.cityCouncil.downloadCity())).toEqual(saved);
    expect(await countOf(page, [RAMP])).toBe(ramps);
    expect(await countOf(page, RINGS)).toBe(rings);
    await page.keyboard.press("KeyR");
    await page.locator("#road-size-medium").click();
    await expect(page.locator("#road-type-custom-1 .road-card-name .label")).toHaveText("Parking avenue");
    await away(page);
    await look(page, (DIAMOND_X + CROSS_X) / 2, ELEVATED_Z, 1400, 0.5);
    await shot(page, info, dir, "15-after-reload");
  });

  await test.step("16. the command log replays in Node to the page's state hash, a route from the street onto the highway takes a ramp, and a version 50 save opens with its streets 12 m wide", async () => {
    const { state, tick, log } = await download(page, info, "replay");
    expect(tick).toBe(saved.tick);
    const base = replayBase();
    // The save the city starts from brings its own log, which the rule since refuses: the replay starts after it.
    const after = log.slice(base.log.length);
    const replayed = holdDemand(FULL_DEMAND, () => replayFrom(base, after, tick));
    const hash = hashState(replayed);
    expect(hash).toBe(hashState(state));
    expect(hash).toBe(saved.hash);
    const fromPage = after.filter((e) => e.playerId !== "fixture").length;
    info.annotations.push({ type: "step 16", description: `seed ${SEED}, ${after.length} commands after the save, ${fromPage} of them the page's, tick ${tick}, hash ${hash}, snapshot version ${SNAPSHOT_VERSION}, protocol ${PROTOCOL_VERSION}` });
    // From the street's south end to the highway's west end: on at the diamond, not through a junction of the two.
    const route = findRouteBetween(routingGraphOf(replayed.roads), DIAMOND_X, ELEVATED_Z + DIAMOND_STREET - 20, DIAMOND_X - 690, ELEVATED_Z);
    if (!route.ok) throw new Error(`no route: ${route.reason}`);
    expect(route.route.segments.some((s) => replayed.roads.segType[s] === RAMP), "the route takes a ramp").toBe(true);

    const old = versionFiftySave();
    await openCity(page, old.bytes, { query: [variant.query, "preset=low"].filter((q) => q !== "").join("&"), name: "Version 50", timeout: 300_000 });
    const opened = await page.evaluate(() => window.cityCouncil.downloadCity());
    // The page migrates the save exactly as the sim does, and the sim's migration puts the streets at 12 m (widths-migration.test.ts).
    const migrated = deserialize(old.bytes).state;
    expect(opened.hash).toBe(hashState(migrated));
    expect(ROAD_TYPES[typeOf("street")]?.width).toBe(12);
    await look(page, old.x, old.z, 160, 0.8);
    await shot(page, info, dir, "16-a-version-50-save-at-the-new-widths");
  });
}

/** A street with houses on both sides, built and grown at the road widths from before M5.6 and saved as version 50, as widths-migration.test.ts makes one. */
function versionFiftySave(): { bytes: Uint8Array; x: number; z: number } {
  const OLD: Readonly<Record<string, number>> = { street: 10, avenue: 18, oneWay: 8, highway: 30, highwayRamp: 8 };
  const was = ROAD_TYPES.map((t) => t.width);
  for (const type of ROAD_TYPES) if (OLD[type.id] !== undefined) (type as { width: number }).width = OLD[type.id] as number;
  try {
    return holdDemand(FULL_DEMAND, () => {
      const state = createState(SEED);
      let seq = 0;
      const send = (type: string, payload: unknown) => {
        const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
        if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
        do step(state);
        while (state.pending.length > 0);
      };
      const [x0, x1, z] = [4150, 4390, 4600];
      send("BuildRoad", { from: { x: x0, z }, to: { x: x1, z }, type: "street" });
      for (const side of [-1, 1]) send("ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: x0 + 6, z: z + side * 21 }, to: { x: x1 - 6, z: z + side * 21 }, width: 30 }] });
      while (state.tick < 30 * DAY) step(state);
      send("SetSpeed", { speed: 0 });
      return { bytes: serialize({ ...state, version: 50 }), x: (x0 + x1) / 2, z };
    });
  } finally {
    ROAD_TYPES.forEach((type, i) => ((type as { width: number }).width = was[i] as number));
  }
}

// On WebGL 2 and on WebGPU where the browser has an adapter, each a test of its own on a runner of its own
// (scripts/ci-plan.mjs).
test("M5.6 walkthrough on WebGL", async ({ page }, info) => {
  await walkthrough(page, info, WEBGL);
});

test("M5.6 walkthrough on WebGPU", async ({ page }, info) => {
  await walkthrough(page, info, WEBGPU);
});
