import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState, creditMilestones, fundCity, generateTerrain, heightAt, roadTypeIndex, serialize, unlockMilestone, type SimState } from "../packages/sim/src/index";
import { SEED, groundAt } from "./road-fixtures";
import { canvasShot, frames, openCity } from "./helpers";

// Issue M5.6-10 (#821): the road tool's Pair switch. One line draws two
// parallel roads, sent as one BuildRoadPair. A straight pair of one-ways 12
// cells apart and a curved pair with a 6 m median, a street across both, the
// one-ways running opposite ways, each pair taken back with one undo. Then a
// pair drawn into a plan, one of its two items built, a pair refused on a
// hillside, and a street across a 2 m median pair at street zoom.
//
// The city is built in Node and saved; the page holds the worker's clock
// (`?heldclock`), so the sim steps only when the spec says.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean; reason?: string }>;
    mirror: {
      state: {
        roads: { segType: ArrayLike<number>; segFlags: ArrayLike<number>; segA: ArrayLike<number>; segB: ArrayLike<number>; nodeX: ArrayLike<number>; nodeZ: ArrayLike<number> };
        plans: { itemPlan: ArrayLike<number> };
      } | null;
    };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(150_000);

const terrain = generateTerrain(SEED);
/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["ROAD_PAIR_EVIDENCE_DIR"];

function city(): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  return state;
}

async function look(page: Page, x: number, z: number, height: number, back = 0.75): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * back], [x, g, z]] as const);
  await frames(page, 4);
}

async function screenAt(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  const h = Math.max(heightAt(terrain, x, z), terrain.waterLevel);
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, h, z] as const);
}

async function clickAt(page: Page, x: number, z: number): Promise<void> {
  const p = await screenAt(page, x, z);
  await page.mouse.move(p.x, p.y, { steps: 6 });
  await frames(page, 2);
  await page.mouse.click(p.x, p.y);
  await frames(page, 2);
}

async function hoverAt(page: Page, x: number, z: number): Promise<void> {
  const p = await screenAt(page, x, z);
  await page.mouse.move(p.x, p.y, { steps: 8 });
  await frames(page, 3);
}

let shotNo = 0;
/** A screenshot for the pull request: the page, or the canvas alone. */
async function attach(page: Page, testInfo: TestInfo, name: string, canvasOnly = false): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  // Sidewalks and street lights are a second pass a few seconds after the roads: the evidence waits for them.
  if (EVIDENCE && canvasOnly) await page.waitForTimeout(8_000);
  const png = canvasOnly ? await canvasShot(page) : await page.screenshot();
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** The live segments of type `id`, each as its ends. */
const segmentsOf = (page: Page, id: string) =>
  page.evaluate((type) => {
    const r = window.cityCouncil.mirror.state?.roads;
    const out: { ax: number; az: number; bx: number; bz: number }[] = [];
    if (!r) return out;
    for (let s = 0; s < r.segFlags.length; s++) {
      if (((r.segFlags[s] ?? 0) & 1) === 0 || r.segType[s] !== type) continue;
      const a = r.segA[s] ?? 0;
      const b = r.segB[s] ?? 0;
      out.push({ ax: r.nodeX[a] ?? 0, az: r.nodeZ[a] ?? 0, bx: r.nodeX[b] ?? 0, bz: r.nodeZ[b] ?? 0 });
    }
    return out;
  }, roadTypeIndex(id));

const liveSegments = (page: Page) => page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.roads.segFlags ?? []).filter((f) => (f & 1) !== 0).length);
const planItems = (page: Page) => page.evaluate(() => Array.from(window.cityCouncil.mirror.state?.plans.itemPlan ?? []).filter((p) => p >= 0).length);

/**
 * Steps the sim until `done`, a few ticks at a time, as the held clock needs.
 * An undo that puts roads back waits for the cells to settle, which takes
 * several ticks.
 */
async function stepUntil(page: Page, done: () => Promise<boolean>): Promise<void> {
  await expect
    .poll(async () => {
      if (await done()) return true;
      await page.evaluate(() => window.cityCouncil.advance(5));
      return done();
    }, { timeout: 30_000 })
    .toBe(true);
}

/** Presses the gap key until the readout shows `metres`. */
async function gap(page: Page, metres: number): Promise<void> {
  for (let i = 0; i < 4; i++) {
    if ((await page.locator("#road-readout").getAttribute("data-pair-gap")) === String(metres)) return;
    await page.keyboard.press("Digit9");
    await frames(page, 2);
  }
  await expect(page.locator("#road-readout")).toHaveAttribute("data-pair-gap", String(metres));
}

/** Turns the Parallel switch on or off, whichever it is now. */
async function pair(page: Page, on: boolean): Promise<void> {
  const button = page.locator("#road-parallel");
  if ((await button.getAttribute("aria-pressed")) !== String(on)) await page.keyboard.press("Digit8");
  await expect(button).toHaveAttribute("aria-pressed", String(on));
}

const away = async (page: Page) => {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.move(10, 10);
  await frames(page, 4);
};

// On seed 2026's flat square from (4100, 4400) to (4700, 5000).
const STRAIGHT = { from: [4160, 4500], to: [4640, 4500] } as const;
const CURVED = { from: [4160, 4700], control: [4400, 4700], to: [4640, 4840] } as const;
const CROSS = { from: [4400, 4410], to: [4400, 4880] } as const;
const TWELVE_CELLS = 96;

test("a straight one-way pair 12 cells apart, a curved pair with a 6 m median and a street across both, each pair undone in one step", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock", name: "Pairs" });
  const base = await liveSegments(page);
  await look(page, 4400, 4800, 820);
  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyC");
  await page.keyboard.press("KeyT");
  await expect(page.locator("#road-parallel")).toHaveAttribute("aria-pressed", "false");

  await test.step("the Parallel switch is disabled in continuous mode, with the reason", async () => {
    await page.keyboard.press("KeyU");
    await expect(page.locator("#road-parallel")).toBeDisabled();
    await expect(page.locator("#road-parallel")).toHaveAttribute("title", /straight or curved/);
    await page.keyboard.press("KeyT");
    await expect(page.locator("#road-parallel")).toBeEnabled();
  });

  await test.step("a straight pair of one-ways 12 cells apart, previewed with arrows, built by one click", async () => {
    await pair(page, true);
    await clickAt(page, STRAIGHT.from[0], STRAIGHT.from[1]);
    await hoverAt(page, STRAIGHT.to[0], STRAIGHT.to[1]);
    await gap(page, TWELVE_CELLS);
    const readout = page.locator("#road-readout");
    await expect(readout).toHaveAttribute("data-ok", "true");
    await expect(page.locator("#road-parallel-readout")).toContainText("12 cells");
    await expect(page.locator("#road-menu .road-tools")).toBeVisible();
    // One combined length: two roads of the drawn length.
    expect(Number(await readout.getAttribute("data-length"))).toBeGreaterThan(900);
    await attach(page, testInfo, "the preview of a straight one-way pair 12 cells apart, arrows opposite ways");
    await page.keyboard.press("Digit0");
    await expect(readout).toHaveAttribute("data-pair-swap", "true");
    await attach(page, testInfo, "the same pair swapped, the arrows turned round");
    await page.keyboard.press("Digit0");
    await expect(readout).toHaveAttribute("data-pair-swap", "false");
    await clickAt(page, STRAIGHT.to[0], STRAIGHT.to[1]);
    await stepUntil(page, async () => (await segmentsOf(page, "oneWay")).length === 2);
    const roads = await segmentsOf(page, "oneWay");
    // East: the right-hand road is south (+z) and runs east, the left-hand one north and runs west, 12 m wide and 96 m apart.
    const south = roads.find((r) => r.az > STRAIGHT.from[1]);
    const north = roads.find((r) => r.az < STRAIGHT.from[1]);
    expect(south && south.bx > south.ax).toBe(true);
    expect(north && north.bx < north.ax).toBe(true);
    expect(Math.abs((south?.az ?? 0) - (north?.az ?? 0))).toBeCloseTo(12 + TWELVE_CELLS, 0);
  });

  await test.step("a curved pair with a 6 m median", async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("KeyY");
    await clickAt(page, CURVED.from[0], CURVED.from[1]);
    await clickAt(page, CURVED.control[0], CURVED.control[1]);
    await hoverAt(page, CURVED.to[0], CURVED.to[1]);
    await gap(page, 6);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
    await attach(page, testInfo, "the preview of a curved one-way pair with a 6 m median");
    await clickAt(page, CURVED.to[0], CURVED.to[1]);
    await stepUntil(page, async () => (await segmentsOf(page, "oneWay")).length >= 4);
    // The two curved roads run opposite ways: one leaves the west end, the other arrives there.
    const curved = (await segmentsOf(page, "oneWay")).filter((r) => r.az > 4600 || r.bz > 4600);
    expect(curved.filter((r) => r.bx > r.ax)).toHaveLength(curved.length / 2);
  });

  await test.step("a street across both pairs", async () => {
    await pair(page, false);
    await page.keyboard.press("KeyZ");
    await page.keyboard.press("KeyT");
    await clickAt(page, CROSS.from[0], CROSS.from[1]);
    await hoverAt(page, CROSS.to[0], CROSS.to[1]);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
    await clickAt(page, CROSS.to[0], CROSS.to[1]);
    await stepUntil(page, async () => (await segmentsOf(page, "street")).length > 1);
    await away(page);
    await attach(page, testInfo, "both pairs built and a street across them, at district zoom", true);
    await look(page, 4400, 4500, 90, 1.2);
    await attach(page, testInfo, "the street across the straight pair, at street zoom", true);
    await look(page, 4400, 4740, 90, 1.2);
    await attach(page, testInfo, "the street across the curved pair, at street zoom", true);
    await look(page, 4400, 4800, 820);
  });

  await test.step("each undo takes back one road or one whole pair", async () => {
    const withCurve = (await segmentsOf(page, "oneWay")).length;
    await page.keyboard.press("Control+KeyZ");
    await frames(page, 4);
    await stepUntil(page, async () => (await segmentsOf(page, "street")).length === 0);
    // The street split the pairs where it crossed; its undo joins them again.
    expect(await segmentsOf(page, "oneWay")).toHaveLength(4);
    expect(withCurve).toBeGreaterThan(4);
    await page.keyboard.press("Control+KeyZ");
    await stepUntil(page, async () => (await segmentsOf(page, "oneWay")).length === 2);
    await page.keyboard.press("Control+KeyZ");
    await stepUntil(page, async () => (await liveSegments(page)) === base);
  });
});

test("a pair drawn into a plan is two items, and one of them builds alone", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock", name: "Pair plan" });
  await look(page, 4400, 4800, 820);
  const roadsBefore = await liveSegments(page);
  await page.keyboard.press("KeyF");
  await expect(page.locator("#plan-switch")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("KeyR");
  await page.keyboard.press("KeyC");
  await page.keyboard.press("KeyT");
  await pair(page, true);
  await clickAt(page, STRAIGHT.from[0], STRAIGHT.from[1]);
  await hoverAt(page, STRAIGHT.to[0], STRAIGHT.to[1]);
  await gap(page, TWELVE_CELLS);
  await clickAt(page, STRAIGHT.to[0], STRAIGHT.to[1]);
  await stepUntil(page, async () => (await planItems(page)) === 2);
  expect(await liveSegments(page)).toBe(roadsBefore);
  await away(page);
  await attach(page, testInfo, "a one-way pair drawn into a plan, two items");

  await page.locator("#plan-list li").first().locator(".plan-name").click();
  await page.locator("#plan-select").click();
  await expect(page.locator("#plan-select")).toHaveAttribute("aria-pressed", "true");
  // The south road, the right-hand one.
  await clickAt(page, 4400, STRAIGHT.from[1] + (12 + TWELVE_CELLS) / 2);
  await expect(page.locator("#plan-panel")).not.toHaveAttribute("data-selected", "");
  expect(((await page.locator("#plan-panel").getAttribute("data-selected")) ?? "").split(",")).toHaveLength(1);
  await page.locator("#plan-build-selected").click();
  await stepUntil(page, async () => (await planItems(page)) === 1);
  const built = await segmentsOf(page, "oneWay");
  expect(built.length).toBeGreaterThan(0);
  expect(built.every((r) => r.az > STRAIGHT.from[1] && r.bx > r.ax)).toBe(true);
  await page.mouse.move(10, 10);
  await frames(page, 4);
  await attach(page, testInfo, "one road of the planned pair built, the other still a plan");
});

test("a pair refused on one side, and a street across a 2 m median pair at street zoom", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock", name: "Pair refusal" });

  await test.step("on a hillside, the north road would be too steep: both red, the reason names the side", async () => {
    await look(page, 1790, 1540, 260);
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyZ");
    await page.keyboard.press("KeyT");
    await pair(page, true);
    await clickAt(page, 1760, 1540);
    await hoverAt(page, 1820, 1540);
    await gap(page, 2);
    const readout = page.locator("#road-readout");
    await expect(readout).toHaveAttribute("data-ok", "false");
    await expect(readout).toContainText(/The left-hand road: Too steep/);
    await attach(page, testInfo, "a pair refused because its left-hand road would be too steep");
    await away(page);
  });

  await test.step("a street pair with a 2 m median and a street across it", async () => {
    // South of the pair, so the street across it stays above the road tray (#819).
    await look(page, 4250, 4975, 260);
    await page.keyboard.press("KeyR");
    await page.keyboard.press("KeyZ");
    await page.keyboard.press("KeyT");
    await pair(page, true);
    await clickAt(page, 4160, 4950);
    await hoverAt(page, 4340, 4950);
    await gap(page, 2);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
    await clickAt(page, 4340, 4950);
    await stepUntil(page, async () => (await segmentsOf(page, "street")).length === 2);
    await pair(page, false);
    await clickAt(page, 4250, 4900);
    await clickAt(page, 4250, 4995);
    await stepUntil(page, async () => (await segmentsOf(page, "street")).length >= 6);
    await away(page);
    await look(page, 4250, 4950, 45, 1.2);
    await attach(page, testInfo, "a street across a 2 m median street pair at street zoom", true);
    await look(page, 4250, 4950, 20, 0.01);
    await attach(page, testInfo, "the same crossing from above", true);
  });
});

test("a curved pair of one-way highways carried on from an earlier pair joins both roads end to end", async ({ page }, testInfo) => {
  await openCity(page, serialize(city()), { query: "webgl&heldclock", name: "Pair carried on" });
  await look(page, 4420, 4640, 820);
  await page.keyboard.press("KeyR");
  await page.keyboard.press("Shift+KeyJ");
  await page.keyboard.press("KeyT");
  await pair(page, true);

  await test.step("a straight pair north with a 2 m median", async () => {
    await clickAt(page, 4400, 4680);
    await hoverAt(page, 4400, 4580);
    await gap(page, 2);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
    await clickAt(page, 4400, 4580);
    await stepUntil(page, async () => (await segmentsOf(page, "highwayOneWay")).length === 2);
  });

  await test.step("a curved pair started on the right-hand road's end carries both roads on", async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("KeyY");
    // The north ends of the first pair; the east one is the right-hand road's.
    const ends = (await segmentsOf(page, "highwayOneWay")).map((r) => (r.az < r.bz ? { x: r.ax, z: r.az } : { x: r.bx, z: r.bz }));
    const east = ends.reduce((a, b) => (b.x > a.x ? b : a));
    await clickAt(page, east.x, east.z);
    await clickAt(page, 4400, 4460);
    await hoverAt(page, 4520, 4370);
    await expect(page.locator("#road-readout")).toHaveAttribute("data-ok", "true");
    await attach(page, testInfo, "the preview of a curved pair carried on from the ends of a straight pair");
    await clickAt(page, 4520, 4370);
    await stepUntil(page, async () => (await segmentsOf(page, "highwayOneWay")).length === 4);
    // Each new road starts where an old one ends: no free end is left at the joint.
    const roads = await segmentsOf(page, "highwayOneWay");
    const key = (x: number, z: number) => `${Math.round(x * 10)},${Math.round(z * 10)}`;
    const seen = new Map<string, number>();
    for (const r of roads) for (const k of [key(r.ax, r.az), key(r.bx, r.bz)]) seen.set(k, (seen.get(k) ?? 0) + 1);
    expect([...seen.values()].filter((n) => n === 2)).toHaveLength(2);
    for (const end of ends) expect(seen.get(key(end.x, end.z))).toBe(2);
    await away(page);
    await attach(page, testInfo, "the two pairs built, joined end to end", true);
    await look(page, 4400, 4580, 90, 1.2);
    await attach(page, testInfo, "the joint at street zoom", true);
  });
});
