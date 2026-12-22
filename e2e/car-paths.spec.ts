import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { serialize } from "../packages/sim/src/index";
import { carsTown } from "./cars-town";
import { LIGHTS_CYCLE, clickCar, lookAt, setSpeed } from "./cars-steps";
import { openCity } from "./helpers";

// Issue M5.7-01 (#943): a drawn car's path does not double back. A car's
// path is the streets from its lot to the first node of its pair's route,
// the route, and the streets on to the other lot. In the cars town the
// homes and offices line the avenue the routes run along, so many a lot lies
// along its own car's route; such a car used to drive to the route's first
// node and straight back past its lot. The page says, for each car, the
// stretches its path drives and the metres cut out of it. The spec picks a
// car with some cut, finds no stretch it drives both ways, opens its panel
// to show the route it drives, and follows it to its lot.

interface Stretch {
  seg: number;
  from: number;
  to: number;
}
interface PathCar {
  id: number;
  trip: number;
  x: number;
  z: number;
  seconds: number;
  duration: number;
  endX: number;
  endZ: number;
  cut: number;
  stretches: Stretch[];
}
declare const document: { querySelector(selector: string): { getAttribute(name: string): string | null } | null };
declare function requestAnimationFrame(callback: () => void): number;
declare const window: {
  cityCouncil: {
    cars(): { asks: number; asking: boolean; cars: PathCar[] };
    freezeClock(at?: number): void;
    freeClock(): void;
    resetCars(): void;
    driveCars(seconds: number): void;
  };
};

const SHOTS = "test-results/car-paths";

/** The metres of road `path` drives in both directions, the most of any one stretch. */
function retraced(path: readonly Stretch[]): number {
  let most = 0;
  for (let i = 0; i < path.length; i++) {
    for (let j = i + 1; j < path.length; j++) {
      const p = path[i] as Stretch;
      const q = path[j] as Stretch;
      if (p.seg !== q.seg || p.to >= p.from === q.to >= q.from) continue;
      const overlap = Math.min(Math.max(p.from, p.to), Math.max(q.from, q.to)) - Math.max(Math.min(p.from, p.to), Math.min(q.from, q.to));
      most = Math.max(most, overlap);
    }
  }
  return most;
}

test("a car from a lot along its route drives no stretch of it twice in opposite directions (#943)", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  await openCity(page, serialize(carsTown()), { query: "webgl&heldclock", name: "Cars", timeout: 120_000 });

  // Over the homes on the avenue's west half, the clock stood still so the same cars come on any runner.
  await lookAt(page, 5420, 960, 220);
  await page.evaluate(() => {
    window.cityCouncil.freezeClock();
    window.cityCouncil.resetCars();
  });
  await page.waitForFunction(() => {
    const c = window.cityCouncil.cars();
    return c.asks > 0 && !c.asking && c.cars.length >= 2;
  }, null, { timeout: 60_000 });

  // In the cars town the quiet street's zone joins the roads at its dead end, so a car from a house there has a cut.
  // A car on its way with a stretch cut out of its path and most of its trip still to drive, found by driving the clock in fixed steps.
  let found: PathCar | null = null;
  let checked = 0;
  for (let k = 0; k < 40 && !found; k++) {
    const cars = await page.evaluate(() => window.cityCouncil.cars().cars);
    for (const c of cars) expect(retraced(c.stretches), `car ${c.id} drives no stretch both ways`).toBeLessThan(0.5);
    checked += cars.length;
    found = cars.find((c) => c.cut > 1 && c.duration - c.seconds > 8) ?? null;
    if (!found) await page.evaluate(() => window.cityCouncil.driveCars(1));
  }
  if (!found) throw new Error(`no car had a stretch cut out of its path among ${checked} looked at`);
  const car = found;
  console.log(`car-paths: car ${car.id} had ${car.cut.toFixed(0)} m cut out of its path`);

  await test.step("its panel shows the route it drives, which does not double back", async () => {
    await setSpeed(page, 0);
    const opened = await clickCar(page, car.id);
    expect(opened?.id, "the panel opened on the car").toBe(car.id);
    await expect(page.locator("#car-panel")).toBeVisible();
    expect(Number(await page.locator("body").getAttribute("data-car-route"))).toBeGreaterThan(1);
    const across = Math.hypot(car.endX - car.x, car.endZ - car.z);
    await lookAt(page, (car.x + car.endX) / 2, (car.z + car.endZ) / 2, Math.min(800, Math.max(220, 1.1 * across)), 0.35);
    await page.mouse.move(640, 20);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));
    await page.screenshot({ path: `${SHOTS}/car-route.png` });
    await testInfo.attach("the car's route, from its lot along the avenue", { path: `${SHOTS}/car-route.png`, contentType: "image/png" });
  });

  await test.step("followed, it drives to its lot along that path", async () => {
    await page.locator("#car-follow").click();
    await expect(page.locator("#car-panel")).toHaveAttribute("data-following", "true");
    await setSpeed(page, 1);
    const left = car.duration - car.seconds;
    await page.evaluate(async (most) => {
      const arrived = () => document.querySelector("#car-panel")?.getAttribute("data-arrived") === "true";
      for (let driven = 0; driven < most && !arrived(); driven++) {
        window.cityCouncil.driveCars(1);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    }, Math.ceil(2 * left + LIGHTS_CYCLE));
    await expect(page.locator("#car-panel")).toHaveAttribute("data-arrived", "true");
    await expect(page.locator("#car-progress")).toHaveAttribute("data-percent", "100");
    await page.screenshot({ path: `${SHOTS}/car-arrived.png` });
    await testInfo.attach("the followed car at its lot", { path: `${SHOTS}/car-arrived.png`, contentType: "image/png" });
  });
});
