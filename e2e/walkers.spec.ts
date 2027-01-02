import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { serialize } from "../packages/sim/src/index";
import { HOUSE_STREET, SHOP_STREET, WALK_TOWN, walkersTown } from "../packages/client/test/walkers-town";
import { WALKER_COUNTS } from "../packages/client/src/render/config";
import { lookAt, setSpeed } from "./cars-steps";
import { frames, holdDrawing, openCity, settle } from "./helpers";

// Issue M6-15 (#1069): people on foot on the sidewalks. A town with a street
// of shops and a quiet street of houses two blocks south of it
// (packages/client/test/walkers-town.ts), its morning peak landed in Node.
// The page holds the sim's clock, and the spec stands the motion clock and
// drives it by hand, so how far people have walked does not depend on
// the runner.

interface WalkerRow {
  id: number;
  pop: number;
  trip: number;
  home: number;
  place: number;
  x: number;
  y: number;
  z: number;
  done: number;
  length: number;
}
declare const window: {
  cityCouncil: {
    walkers(): { asking: boolean; asks: number; filled: boolean; target: number; drawn: number; walkers: WalkerRow[] };
    freezeClock(at?: number): void;
    driveCars(seconds: number): void;
    camera: Promise<{ rig: { pose: { target: { x: number; z: number } } }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

const SHOTS = "test-results/walkers";
const walkers = (page: Page) => page.evaluate(() => window.cityCouncil.walkers());

async function shot(page: Page, testInfo: TestInfo, name: string, title: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(640, 20);
  await holdDrawing(page, false);
  await frames(page, 2);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await holdDrawing(page, true);
  await testInfo.attach(title, { path: `${SHOTS}/${name}.png`, contentType: "image/png" });
}

/** Looks at (x, z) from `height` metres and waits until the view has its people. */
async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  await lookAt(page, x, z, height);
  await settle(page);
  await expect.poll(async () => (await walkers(page)).filled, { timeout: 60_000 }).toBe(true);
  await frames(page, 2);
}

test("draws people on the sidewalks, more on a street of shops than on a quiet one, and a click on one opens its card", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const town = walkersTown();
  // Small until there is something to look at: who walks where does not depend on it.
  await page.setViewportSize({ width: 320, height: 180 });
  await openCity(page, serialize(town), { query: "webgl&heldclock&preset=high", name: "Walkers" });
  await page.evaluate(() => window.cityCouncil.freezeClock());
  // People are placed over many frames, and a frame at High takes a second or more in software. Who walks where and what a click picks need none drawn, so the map draws for the pictures only.
  await holdDrawing(page, true);
  // Between the two streets, both well inside the circle people are drawn in.
  const middle = (SHOP_STREET.z + HOUSE_STREET.z) / 2;

  await test.step("more on the shops' street than on the houses'", async () => {
    await look(page, SHOP_STREET.x, middle, 300);
    const now = await walkers(page);
    expect(now.drawn).toBe(now.walkers.length);
    expect(now.drawn).toBeLessThanOrEqual(WALKER_COUNTS.high.most);
    // Counted six times, 20 s of the motion clock apart: at any one moment a street has only a few.
    await setSpeed(page, 1);
    const count = { shops: 0, houses: 0 };
    for (let k = 0; k < 6; k++) {
      const on = (await walkers(page)).walkers.filter((w) => w.x > WALK_TOWN.x[0] && w.x < WALK_TOWN.x[2]);
      count.shops += on.filter((w) => Math.abs(w.z - SHOP_STREET.z) < 12).length;
      count.houses += on.filter((w) => Math.abs(w.z - HOUSE_STREET.z) < 12).length;
      await page.evaluate(() => window.cityCouncil.driveCars(20));
    }
    await setSpeed(page, 0);
    console.log(`walkers: ${now.drawn} drawn, ${count.shops} seen on the shops' street, ${count.houses} on the quiet street`);
    expect(count.shops).toBeGreaterThan(1.5 * count.houses);
    // At most three of any one pop.
    const byPop = new Map<number, number>();
    for (const w of now.walkers) byPop.set(w.pop, (byPop.get(w.pop) ?? 0) + 1);
    expect(Math.max(...byPop.values())).toBeLessThanOrEqual(3);
   await page.setViewportSize({ width: 1280, height: 720 });
    await look(page, SHOP_STREET.x, SHOP_STREET.z, 70);
    await shot(page, testInfo, "shop-street", "people on the street of shops");
  });

  await test.step("a click on one opens its card, which follows them", async () => {
    const walker = (await walkers(page)).walkers.filter((w) => w.length - w.done > 60).sort((a, b) => Math.hypot(a.x - SHOP_STREET.x, a.z - SHOP_STREET.z) - Math.hypot(b.x - SHOP_STREET.x, b.z - SHOP_STREET.z))[0];
    if (!walker) throw new Error("no one on foot has 60 m to go");
    await lookAt(page, walker.x, walker.z, 60, 0.2);
    await frames(page, 3);
    const at = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [walker.x, walker.y + 1, walker.z] as const);
    await page.mouse.click(at.x, at.y);
    const panel = page.locator("#car-panel");
    await expect(panel).toHaveAttribute("data-car", String(walker.id));
    await expect(panel.locator("h2")).toHaveText("Pedestrian");
    await expect(page.locator("#car-pop")).toHaveAttribute("data-pop", String(walker.pop));
    await expect(page.locator('#car-panel [data-role="home"]')).toHaveAttribute("data-building", String(walker.home));
    await expect(page.locator('#car-panel [data-role="place"]')).toHaveAttribute("data-building", String(walker.place));
    await expect(page.locator("#car-going")).toHaveText(/^Walking /);
    await expect(page.locator("#car-walk")).toHaveText(/^(About \d+ minutes?|Under a minute)$/);
    // The pop walks on foot in the period shown, by the sim's own answer for its zones: the town has no other pops there.
    expect(town.pops.home[walker.pop]).toBe(walker.home);
    await shot(page, testInfo, "card", "someone on foot and their card");

    await page.locator("#car-follow").click();
    await setSpeed(page, 1);
    await page.evaluate(() => window.cityCouncil.driveCars(10));
    const now = (await walkers(page)).walkers.find((w) => w.id === walker.id);
    if (!now) throw new Error("the walker is gone");
    expect(now.done - walker.done).toBeGreaterThan(8);
    const target = await page.evaluate(async () => (await window.cityCouncil.camera).rig.pose.target);
    expect(Math.hypot(target.x - now.x, target.z - now.z)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  });

  await test.step("none above the street band, nor in the underground view", async () => {
    await lookAt(page, SHOP_STREET.x, SHOP_STREET.z, 900);
    await expect.poll(async () => (await walkers(page)).drawn).toBe(0);
    await look(page, SHOP_STREET.x, SHOP_STREET.z, 120);
    expect((await walkers(page)).drawn).toBeGreaterThan(0);
    await page.keyboard.press("6");
    await expect.poll(async () => (await walkers(page)).drawn).toBe(0);
  });
});
