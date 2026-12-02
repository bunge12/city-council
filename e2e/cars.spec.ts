import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { generateTerrain, heightAt, serialize, type SimState } from "../packages/sim/src/index";
import { QUIET, carsTown, segmentNear, volumes } from "./cars-town";
import { openCity } from "./helpers";

// Issue M5-19 (#483): cars on screen. The cars town is grown in Node until
// a morning peak's assignment has landed: an avenue that carries every
// morning commute and a quiet street with a few houses on it. The page
// holds the worker's clock (`?heldclock`), so the sim moves only a tick at
// a time when the spec unpauses, and `tripPops` gives the same pops to the
// spec as it gave the page; the cars run on a clock of their own. At street
// level over the avenue the spec finds more cars on it than on the quiet
// street, clicks a car and finds the home and workplace `tripPops` gave in
// its panel, and follows a car on a short trip to its workplace. It clicks
// cars with the game paused, so they stand still however slow the runner
// is (#551), and checks that paused, they stay still.

type Vec3 = readonly [number, number, number];
interface CarRow {
  id: number;
  pop: number;
  trip: number;
  home: number;
  place: number;
  origin: number;
  destination: number;
  period: number;
  x: number;
  y: number;
  z: number;
  seg: number;
  seconds: number;
  duration: number;
  endX: number;
  endZ: number;
}
declare const document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null };
declare const window: {
  cityCouncil: {
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean }>;
    advance(steps: number): Promise<void>;
    cars(): { asks: number; asking: boolean; target: number; sources: { seg: number }[]; followed: number | null; cars: CarRow[] };
    mirror: {
      building(id: number): { corners: number[] | null } | null;
      tripPops(origin: number, destination: number, period: number, count: number): Promise<{ tick: number; result: { ok: boolean; pop: ArrayLike<number>; home: ArrayLike<number>; place: ArrayLike<number> } }>;
    };
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void; pose: { target: { x: number; z: number } } };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};

const TERRAIN = generateTerrain(2026);
const SHOTS = "test-results/cars";

/** Puts the camera `height` metres over the ground at (x, z), looking at it from the south, `back` metres south for each metre up. */
async function lookAt(page: Page, x: number, z: number, height: number, back = 0.9): Promise<void> {
  const y = heightAt(TERRAIN, x, z);
  await page.evaluate(
    async ({ x, y, z, height, back }) => {
      const camera = await window.cityCouncil.camera;
      camera.rig.setPose([x, y + height, z + height * back], [x, y, z]);
    },
    { x, y, z, height, back },
  );
}

/** Clicks the car `id` where it is drawn now, and returns whether its panel opened. */
async function clickCar(page: Page, id: number): Promise<boolean> {
  const at = await page.evaluate(async (id) => {
    const car = window.cityCouncil.cars().cars.find((c) => c.id === id);
    if (!car) return null;
    const camera = await window.cityCouncil.camera;
    return camera.project(car.x, car.y + 0.8, car.z);
  }, id);
  if (!at) return false;
  await page.mouse.click(at.x, at.y);
  return page
    .waitForFunction((id) => document.querySelector("#car-panel")?.getAttribute("data-car") === String(id), id, { timeout: 1_000 })
    .then(() => true)
    .catch(() => false);
}

/**
 * Sets the game speed by command and waits for the page to show it. The
 * page holds the clock, so the step that applies it is the spec's own: a
 * paused step moves no tick, and unpausing moves one.
 */
async function setSpeed(page: Page, speed: number): Promise<void> {
  expect(await page.evaluate(async (speed) => {
    const settled = window.cityCouncil.sendCommand("SetSpeed", { speed });
    await window.cityCouncil.advance(1);
    return settled;
  }, speed)).toMatchObject({ ok: true });
  await expect(page.locator("#sim-speed")).toHaveText(speed === 0 ? "paused" : `${speed}x`);
}

/**
 * Clicks a car with between `least` and `most` seconds left to drive, with
 * the game paused so the cars stand still: a car keeps the time it was
 * picked with however long the click takes on a slow runner, and is where
 * it was drawn when the click lands. Between tries the cars drive on for a
 * moment. Returns the car with its panel open and the game still paused, or
 * null.
 */
async function clickStillCar(page: Page, least: number, most: number, toWork: boolean, tries: number): Promise<CarRow | null> {
  for (let attempt = 0; attempt < tries; attempt++) {
    await setSpeed(page, 0);
    const candidate = await carWithTime(page, least, most, toWork);
    if (candidate && (await clickCar(page, candidate.id))) return candidate;
    await setSpeed(page, 1);
    await page.waitForTimeout(500);
  }
  return null;
}

/** A car near the middle of the view that has at least `least` seconds left to drive, and at most `most`. */
async function carWithTime(page: Page, least: number, most: number, toWork: boolean): Promise<CarRow | null> {
  return page.evaluate(
    ({ least, most, toWork }) => {
      const left = (c: { duration: number; seconds: number }) => c.duration - c.seconds;
      const cars = window.cityCouncil.cars().cars.filter((c) => left(c) >= least && left(c) <= most && (!toWork || c.trip === 0));
      return cars.sort((a, b) => left(a) - left(b))[0] ?? null;
    },
    { least, most, toWork },
  );
}

let town: SimState;
test.beforeAll(() => {
  town = carsTown();
});

test("cars drive the assigned routes at street level, and a clicked car shows its pop and can be followed", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const { avenue, quiet } = volumes(town);
  // The fixture's premise: the avenue carries the morning, the quiet street almost nothing.
  expect(avenue).toBeGreaterThan(20 * quiet);
  const avenueSegs = [segmentNear(town, 5400, 960), segmentNear(town, 5900, 960), segmentNear(town, 5200, 960)];
  const quietSeg = segmentNear(town, QUIET.from.x, (QUIET.from.z + QUIET.to.z) / 2);

  await openCity(page, serialize(town), { query: "webgl&heldclock", name: "Cars" });

  await test.step("at street level over the avenue there are more cars on it than on the quiet street", async () => {
    await lookAt(page, 5592, 1000, 220);
    await page.waitForFunction(() => {
      const c = window.cityCouncil.cars();
      return c.asks > 0 && !c.asking && c.cars.length >= 2;
    }, null, { timeout: 60_000 });
    const report = await page.evaluate(() => window.cityCouncil.cars());
    // The busiest segments asked about are the avenue's.
    expect(avenueSegs).toContain(report.sources[0]?.seg);
    let onAvenue = 0;
    let onQuiet = 0;
    for (let k = 0; k < 10; k++) {
      const cars = await page.evaluate(() => window.cityCouncil.cars().cars);
      onAvenue += cars.filter((c) => avenueSegs.includes(c.seg)).length;
      onQuiet += cars.filter((c) => c.seg === quietSeg).length;
      await page.waitForTimeout(200);
    }
    expect(onAvenue).toBeGreaterThan(onQuiet);
    expect(onAvenue).toBeGreaterThan(0);
    await page.screenshot({ path: `${SHOTS}/cars-street-level.png` });
    await testInfo.attach("cars at street level", { path: `${SHOTS}/cars-street-level.png`, contentType: "image/png" });
    // Closer in, where a car is big enough to click.
    await lookAt(page, 5700, 960, 60);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length >= 1, null, { timeout: 60_000 });
    await page.screenshot({ path: `${SHOTS}/cars-close.png` });
    await testInfo.attach("cars on the avenue, close", { path: `${SHOTS}/cars-close.png`, contentType: "image/png" });
  });

  await test.step("above the street band the cars vanish", async () => {
    await lookAt(page, 5592, 1000, 900);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length === 0, null, { timeout: 10_000 });
    await lookAt(page, 5592, 1000, 220);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length >= 1, null, { timeout: 60_000 });
  });

  await test.step("a clicked car shows the home and workplace tripPops gave its pop", async () => {
    // Nearly straight down: the towers beside the avenue hide cars from a low angle, and a click does not pick a car behind a building.
    await lookAt(page, 5592, 960, 120, 0.15);
    await page.waitForFunction(() => window.cityCouncil.cars().cars.length >= 1, null, { timeout: 60_000 });
    const car = await clickStillCar(page, 4, 1e9, false, 40);
    if (!car) throw new Error("no car could be clicked");
    const panel = page.locator("#car-panel");
    await expect(panel).toBeVisible();
    const given = await page.evaluate(async (c) => {
      const answer = await window.cityCouncil.mirror.tripPops(c.origin, c.destination, c.period, 20);
      const r = answer.result;
      const k = Array.from(r.pop).indexOf(c.pop);
      return k < 0 ? null : { home: r.home[k], place: r.place[k] };
    }, car);
    expect(given, `pop ${car.pop} is one tripPops gives on its pair`).not.toBeNull();
    await expect(page.locator("#car-pop")).toHaveAttribute("data-pop", String(car.pop));
    await expect(page.locator("#car-home")).toHaveAttribute("data-building", String(given?.home));
    await expect(page.locator("#car-place")).toHaveAttribute("data-building", String(given?.place));
    await expect(page.locator("#car-going")).not.toBeEmpty();
    await panel.screenshot({ path: `${SHOTS}/car-panel.png` });
    await page.screenshot({ path: `${SHOTS}/car-panel-page.png` });
    await testInfo.attach("the car panel", { path: `${SHOTS}/car-panel.png`, contentType: "image/png" });
    await page.locator("#car-panel .stats-close").click();
    await expect(panel).toBeHidden();
    await setSpeed(page, 1);
  });

  await test.step("a followed car on a short trip ends at its workplace", async () => {
    await lookAt(page, 5592, 960, 120, 0.15);
    const car = await clickStillCar(page, 3, 40, true, 80);
    if (!car) throw new Error("no car on a short trip to work could be clicked");
    await page.locator("#car-follow").click();
    await expect(page.locator("#car-panel")).toHaveAttribute("data-following", "true");
    // Followed while still, then on its way.
    await setSpeed(page, 1);
    const left = car.duration - car.seconds;
    await expect(page.locator("#car-panel")).toHaveAttribute("data-arrived", "true", { timeout: (left + 10) * 1000 });
    await expect(page.locator("#car-panel")).toHaveAttribute("data-following", "false");
    // Its path ends at the front of its workplace's lot, and the camera followed it there.
    const end = await page.evaluate(async (place) => {
      const c = window.cityCouncil.mirror.building(place)?.corners;
      const camera = await window.cityCouncil.camera;
      const t = camera.rig.pose.target;
      return c ? { front: { x: ((c[0] ?? 0) + (c[6] ?? 0)) / 2, z: ((c[1] ?? 0) + (c[7] ?? 0)) / 2 }, camera: { x: t.x, z: t.z } } : null;
    }, car.place);
    expect(end).not.toBeNull();
    // The road's middle, give or take a lane, is within half the avenue of the lot's front.
    expect(Math.hypot(car.endX - (end?.front.x ?? 0), car.endZ - (end?.front.z ?? 0))).toBeLessThan(20);
    // One frame behind the car at most, with room for a slow runner's frame.
    expect(Math.hypot((end?.camera.x ?? 0) - car.endX, (end?.camera.z ?? 0) - car.endZ)).toBeLessThan(25);
    await page.screenshot({ path: `${SHOTS}/car-arrived.png` });
    await testInfo.attach("a followed car at its workplace", { path: `${SHOTS}/car-arrived.png`, contentType: "image/png" });
  });

  await test.step("paused, the cars stand still", async () => {
    await setSpeed(page, 0);
    const before = await page.evaluate(() => window.cityCouncil.cars().cars);
    expect(before.length).toBeGreaterThan(0);
    await page.waitForTimeout(1_000);
    const after = await page.evaluate(() => window.cityCouncil.cars().cars);
    for (const car of before) {
      const now = after.find((c) => c.id === car.id);
      expect(now, `car ${car.id} is still there`).toBeDefined();
      expect([now?.x, now?.z, now?.seconds]).toEqual([car.x, car.z, car.seconds]);
    }
    await page.screenshot({ path: `${SHOTS}/cars-paused.png` });
    await testInfo.attach("paused, the cars stand still", { path: `${SHOTS}/cars-paused.png`, contentType: "image/png" });
  });
});
