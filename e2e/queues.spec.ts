import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { clickCar, lookAt } from "./cars-steps";
import { openCity } from "./helpers";
import { nearHeadOf, northboundOf, ratioOf, trafficTownFile } from "./traffic-town";

// Issue M5.7-04 (#946): a road over capacity is drawn as a queue. The
// traffic town (traffic-town.ts) is grown in Node until the avenue every
// commute crosses is over capacity northbound in the morning peak; in the
// evening peak the same lanes are under it. The page holds the sim's clock
// and the spec stands the cars' clock still, so the cars that come in are
// the same on any runner. With the camera over the avenue the spec counts
// the cars driving north on its middle 100 m in the morning, then in the
// evening, and finds more in the morning. Every car in the queue stands for
// a real pop, or a truck the sim gave (M5.7-15), and the card of one shows
// its home and workplace.

interface Stretch {
  seg: number;
  from: number;
  to: number;
}
interface QueueCar {
  id: number;
  pop: number;
  x: number;
  z: number;
  seg: number;
  stretches: Stretch[];
  truck: unknown;
}
declare const window: {
  cityCouncil: {
    cars(): { asks: number; asking: boolean; filled: boolean; target: number; queues: { seg: number; dir: number; load: number; want: number; have: number }[]; cars: QueueCar[] };
    freezeClock(at?: number): void;
    resetCars(): void;
  };
};

const SHOTS = "test-results/queues";
const EVENING = 2;

/** The cars on 100 m of the avenue around its middle, driving it the way `dir`, once the view has filled. */
async function carsOnAvenue(page: Page, avenue: number, dir: number, mid: { x: number; z: number }): Promise<{ count: number; onIds: number[]; noPop: number[]; report: { target: number; queues: { seg: number; dir: number; load: number; want: number; have: number }[] } }> {
  await page.evaluate(() => window.cityCouncil.resetCars());
  await page.waitForFunction(() => {
    const c = window.cityCouncil.cars();
    return c.asks > 0 && !c.asking && c.filled;
  }, null, { timeout: 90_000 });
  return page.evaluate(
    ([seg, way, x, z]) => {
      const report = window.cityCouncil.cars();
      const on = report.cars.filter((c) => {
        if (c.seg !== seg || Math.hypot(c.x - x, c.z - z) > 50) return false;
        const s = c.stretches.find((t) => t.seg === seg && Math.abs(t.to - t.from) > 1);
        return !!s && (s.to > s.from ? 0 : 1) === way;
      });
      return { count: on.length, onIds: on.map((c) => c.id), noPop: report.cars.filter((c) => c.pop < 0 && !c.truck).map((c) => c.id), report: { target: report.target, queues: report.queues } };
    },
    [avenue, dir, mid.x, mid.z] as const,
  );
}

test("an avenue far over capacity is drawn as a queue of cars that each stand for a pop (#946)", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  mkdirSync(SHOTS, { recursive: true });
  const { bytes, state, avenue } = trafficTownFile();
  const north = northboundOf(state, avenue);
  // As Node grew it: north over capacity in the morning, under it in the evening.
  expect(ratioOf(state, avenue, 0, north)).toBeGreaterThan(1.05);
  expect(ratioOf(state, avenue, EVENING, north)).toBeLessThan(1);
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Queues", timeout: 120_000 });
  // Near the head of the northbound queue, which builds back from the avenue's north end.
  const mid = nearHeadOf(state, avenue, north);
  await lookAt(page, mid.x, mid.z, 220);
  await page.evaluate(() => window.cityCouncil.freezeClock());

  const morning = await carsOnAvenue(page, avenue, north, mid);
  const queue = morning.report.queues.find((q) => q.seg === avenue && q.dir === north);
  expect(queue, "the avenue's northbound lanes are drawn as a queue in the morning").toBeTruthy();
  await page.mouse.move(640, 20);
  await page.screenshot({ path: `${SHOTS}/morning-queue.png` });
  await testInfo.attach("the avenue in the morning peak, over capacity northbound", { path: `${SHOTS}/morning-queue.png`, contentType: "image/png" });

  await page.keyboard.press("Digit7");
  await page.locator(`#traffic-period-${EVENING}`).click();
  await expect(page.locator(`#traffic-period-${EVENING}`)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Digit7");
  const evening = await carsOnAvenue(page, avenue, north, mid);
  expect(evening.report.queues.find((q) => q.seg === avenue && q.dir === north), "no queue northbound in the evening").toBeUndefined();
  await page.mouse.move(640, 20);
  await page.screenshot({ path: `${SHOTS}/evening-no-queue.png` });
  await testInfo.attach("the same avenue in the evening peak, under capacity northbound", { path: `${SHOTS}/evening-no-queue.png`, contentType: "image/png" });
  console.log(`queues: ${morning.count} cars north on the avenue's middle 100 m in the morning at ${(100 * (queue?.load ?? 0)).toFixed(0)}% (queue ${queue?.have} of ${queue?.want}), ${evening.count} in the evening at ${(100 * (ratioOf(state, avenue, EVENING, north) ?? 0)).toFixed(0)}%`);
  expect(morning.count).toBeGreaterThan(evening.count);

  await test.step("every car in the queue stands for a pop, and its card shows its home and workplace", async () => {
    await page.keyboard.press("Digit7");
    await page.locator("#traffic-period-0").click();
    await page.keyboard.press("Digit7");
    const again = await carsOnAvenue(page, avenue, north, mid);
    expect(again.count).toBeGreaterThan(0);
    expect(again.noPop, "no car stands for no pop, and no vehicle for no pop or truck (M5.7-15)").toEqual([]);
    let opened = false;
    for (const id of again.onIds.slice(0, 8)) {
      const car = await clickCar(page, id);
      if (car && car.seg === avenue) {
        opened = true;
        break;
      }
    }
    expect(opened, "a car in the queue was clicked").toBe(true);
    await expect(page.locator("#car-panel")).toBeVisible();
    await expect(page.locator("#car-origin")).toHaveCount(1);
    await expect(page.locator("#car-destination")).toHaveCount(1);
    await page.screenshot({ path: `${SHOTS}/queued-car-card.png` });
    await testInfo.attach("the card of a car in the queue", { path: `${SHOTS}/queued-car-card.png`, contentType: "image/png" });
  });
});
