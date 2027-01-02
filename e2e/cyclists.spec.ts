import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { bikeTrips, buildingTrafficZone, serialize, TRIP_HOME } from "../packages/sim/src/index";
import { CYCLIST_COUNTS } from "../packages/client/src/render/config";
import { lookAt, setSpeed } from "./cars-steps";
import { AVENUE_NORTH, cyclingTownFile } from "./cycling-town";
import { frames, holdDrawing, openCity, settle } from "./helpers";

// Issue M6-16 (#1070): people on bikes on the streets. The commute town
// (e2e/cycling-town.ts) with protected bike lanes down the avenue between
// its homes and its workplaces, which every commuter by bike rides. The
// page holds the sim's clock, and the spec stands the motion clock and
// drives it by hand, as the walkers' spec does.

interface CyclistRow {
  id: number;
  pop: number;
  trip: number;
  home: number;
  place: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  done: number;
  length: number;
}
declare const window: {
  cityCouncil: {
    cyclists(): { asking: boolean; filled: boolean; target: number; drawn: number; cyclists: CyclistRow[] };
    freezeClock(at?: number): void;
    driveCars(seconds: number): void;
    camera: Promise<{ rig: { pose: { target: { x: number; z: number } } }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

const SHOTS = "test-results/cyclists";
const cyclists = (page: Page) => page.evaluate(() => window.cityCouncil.cyclists());

async function shot(page: Page, testInfo: TestInfo, name: string, title: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(640, 20);
  await holdDrawing(page, false);
  await frames(page, 2);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await holdDrawing(page, true);
  await testInfo.attach(title, { path: `${SHOTS}/${name}.png`, contentType: "image/png" });
}

/** Looks at (x, z) from `height` metres and waits until the view has its people on bikes. */
async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  await lookAt(page, x, z, height);
  await settle(page);
  await expect.poll(async () => (await cyclists(page)).filled, { timeout: 60_000 }).toBe(true);
  await frames(page, 2);
}

test("draws people on bikes in the bike lanes, who stand for the town's trips by bike, and a click on one opens its card", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const { state: town } = cyclingTownFile({ lanes: true });
  // Small until there is something to look at: who rides where does not depend on it.
  await page.setViewportSize({ width: 320, height: 180 });
  await openCity(page, serialize(town), { query: "webgl&heldclock&preset=high", name: "Cyclists" });
  await page.evaluate(() => window.cityCouncil.freezeClock());
  await holdDrawing(page, true);
  const middle = { x: AVENUE_NORTH.x, z: AVENUE_NORTH.z + 700 };

  await test.step("on trips the sim counts by bike, along the avenue", async () => {
    await look(page, middle.x, middle.z, 300);
    const now = await cyclists(page);
    console.log(`cyclists: ${now.drawn} drawn`);
    expect(now.drawn).toBe(now.cyclists.length);
    expect(now.drawn).toBeGreaterThan(5);
    expect(now.drawn).toBeLessThanOrEqual(CYCLIST_COUNTS.high.most);
    for (const c of now.cyclists) {
      const [home, place] = [buildingTrafficZone(town, c.home), buildingTrafficZone(town, c.place)];
      expect(c.trip === TRIP_HOME ? bikeTrips(town, place, home) : bikeTrips(town, home, place)).toBeGreaterThan(0);
      expect(town.pops.home[c.pop]).toBe(c.home);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await look(page, middle.x, middle.z, 60);
    await shot(page, testInfo, "avenue", "people on bikes on the avenue");
  });

  await test.step("a click on one opens its card, which follows them", async () => {
    const one = (await cyclists(page)).cyclists.filter((c) => c.length - c.done > 200).sort((a, b) => Math.hypot(a.x - middle.x, a.z - middle.z) - Math.hypot(b.x - middle.x, b.z - middle.z))[0];
    if (!one) throw new Error("no one on a bike has 200 m to go");
    await lookAt(page, one.x, one.z, 50, 0.3);
    await frames(page, 3);
    const at = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [one.x, one.y + 1, one.z] as const);
    await page.mouse.click(at.x, at.y);
    const panel = page.locator("#car-panel");
    await expect(panel).toHaveAttribute("data-car", String(one.id));
    await expect(panel.locator("h2")).toHaveText("Cyclist");
    await expect(page.locator("#car-pop")).toHaveAttribute("data-pop", String(one.pop));
    await expect(page.locator('#car-panel [data-role="home"]')).toHaveAttribute("data-building", String(one.home));
    await expect(page.locator('#car-panel [data-role="place"]')).toHaveAttribute("data-building", String(one.place));
    await expect(page.locator("#car-going")).toHaveText(/^Cycling /);
    await expect(page.locator("#car-ride")).toHaveText(/^About \d+ minutes?$/);
    await shot(page, testInfo, "card", "someone on a bike and their card");

    await page.locator("#car-follow").click();
    // Paused, they stand, whatever the motion clock is given.
    await page.evaluate(() => window.cityCouncil.driveCars(3));
    expect((await cyclists(page)).cyclists.find((c) => c.id === one.id)?.done).toBe(one.done);
    await setSpeed(page, 1);
    await page.evaluate(() => window.cityCouncil.driveCars(10));
    const now = (await cyclists(page)).cyclists.find((c) => c.id === one.id);
    if (!now) throw new Error("the cyclist is gone");
    expect(now.done - one.done).toBeGreaterThan(20);
    const target = await page.evaluate(async () => (await window.cityCouncil.camera).rig.pose.target);
    expect(Math.hypot(target.x - now.x, target.z - now.z)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  });

  await test.step("none above the street band, nor in the underground view", async () => {
    await lookAt(page, middle.x, middle.z, 900);
    await expect.poll(async () => (await cyclists(page)).drawn).toBe(0);
    await look(page, middle.x, middle.z, 120);
    expect((await cyclists(page)).drawn).toBeGreaterThan(0);
    await page.keyboard.press("6");
    await expect.poll(async () => (await cyclists(page)).drawn).toBe(0);
  });
});
