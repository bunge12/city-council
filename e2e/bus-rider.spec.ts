import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { readLine, serialize } from "../packages/sim/src/index";
import { RIDER_TOWN, riderTown } from "../packages/client/test/rider-town";
import { lookAt, setSpeed } from "./cars-steps";
import { frames, holdDrawing, openCity, settle } from "./helpers";

// Issue M6-18 (#1072): a bus rider followed door to door. A town with a bus
// line from its houses to its shops, past walking distance
// (packages/client/test/rider-town.ts). The page holds the sim's clock, and the spec stands the motion
// clock and drives it by hand, so the walk, the wait and the ride take the
// same steps on any runner.

interface RiderRow {
  id: number;
  part: number;
  stage: "walk" | "wait" | "ride";
  leg: number;
  legs: number;
  bus: number;
  rides: number;
  board: number;
  leave: number;
  x: number;
  y: number;
  z: number;
  done: number;
  length: number;
}
declare const window: {
  cityCouncil: {
    walkers(): { filled: boolean; drawn: number; walkers: RiderRow[] };
    buses(): { buses: { id: number; line: number; x: number; z: number }[] };
    freezeClock(at?: number): void;
    driveCars(seconds: number): void;
    camera: Promise<{ rig: { pose: { target: { x: number; z: number } } }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

const SHOTS = "test-results/bus-rider";

async function shot(page: Page, testInfo: TestInfo, name: string, title: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(640, 20);
  await holdDrawing(page, false);
  await frames(page, 2);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await holdDrawing(page, true);
  await testInfo.attach(title, { path: `${SHOTS}/${name}.png`, contentType: "image/png" });
}

const people = async (page: Page): Promise<RiderRow[]> => (await page.evaluate(() => window.cityCouncil.walkers())).walkers;

/** Drives the clock a second at a time, and a frame at a time near the end of a walk, where a bus may stand ready, until rider `id` is at `stage` on leg `leg`, or gone, for `most` seconds. */
async function driveTo(page: Page, id: number, stage: string, leg: number, most: number): Promise<RiderRow | null> {
  await page.evaluate(
    ([id, stage, leg, most]) => {
      for (let t = 0; t < most; ) {
        const w = window.cityCouncil.walkers().walkers.find((p) => p.id === id);
        if (!w || (w.stage === stage && w.leg === leg)) return;
        const step = w.stage === "walk" && w.length - w.done < 4 ? 1 / 30 : 1;
        window.cityCouncil.driveCars(step);
        t += step;
      }
    },
    [id, stage, leg, most] as const,
  );
  return (await people(page)).find((w) => w.id === id) ?? null;
}

test("follows a bus rider door to door: the walk to the stop, the wait and the ride, and the walk from the last stop", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const { state: town } = riderTown({ direct: true });
  const line = readLine(town.lines, 0).name;
  await openCity(page, serialize(town), { query: "webgl&heldclock&preset=high", name: "Rider" });
  await page.evaluate(() => window.cityCouncil.freezeClock());
  // Where the rider is needs nothing drawn, and a frame is slow in software: the map draws for the pictures only.
  await holdDrawing(page, true);
  const panel = page.locator("#car-panel");
  const target = () => page.evaluate(async () => (await window.cityCouncil.camera).rig.pose.target);
  /** The camera is over the rider, where the walkers' hook says they are. */
  const cameraOn = async (w: RiderRow): Promise<void> => {
    const t = await target();
    expect(Math.hypot(t.x - w.x, t.z - w.z)).toBeLessThan(2);
  };

  const id = await test.step("a click on someone on their way to the stop opens their card", async () => {
    await lookAt(page, RIDER_TOWN.home.x, RIDER_TOWN.home.z, 200);
    await settle(page);
    await expect.poll(async () => (await page.evaluate(() => window.cityCouncil.walkers())).filled, { timeout: 60_000 }).toBe(true);
    const riders = (await people(page)).filter((w) => w.rides === 1 && w.stage === "walk" && w.length - w.done > 25);
    console.log(`riders on the way to the stop: ${riders.length} of ${(await people(page)).length} people`);
    expect(riders.length).toBeGreaterThan(0);
    // A house may stand before one of them.
    for (const w of riders) {
      await lookAt(page, w.x, w.z, 60, 0.2);
      await frames(page, 3);
      const at = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [w.x, w.y + 1, w.z] as const);
      await page.mouse.click(at.x, at.y);
      await frames(page, 2);
      if ((await panel.count()) > 0 && (await panel.getAttribute("data-car")) === String(w.id)) {
        await expect(page.locator("#car-leg")).toHaveText("1 of 3");
        await expect(page.locator("#car-line")).toHaveText(line);
        await expect(page.locator("#car-going")).toHaveText(new RegExp(`^Walking to the stop for ${line}, on the way `));
        await expect(page.locator(".car-progress-text")).toHaveText(/ of the way to the stop, /);
        return w.id;
      }
      await page.keyboard.press("Escape");
    }
    throw new Error("no rider could be clicked");
  });
  await shot(page, testInfo, "1-walk", "a rider on the way to the stop and their card");
  await page.locator("#car-follow").click();
  await setSpeed(page, 1);

  await test.step("they wait at the stop until a bus of the line comes", async () => {
    const w = await driveTo(page, id, "wait", 2, 400);
    expect(w?.stage).toBe("wait");
    await expect(page.locator("#car-leg")).toHaveText("2 of 3");
    await expect(page.locator("#car-going")).toHaveText(new RegExp(`^Waiting for ${line}, `));
    await expect(page.locator(".car-progress-text")).toHaveText("Waiting at the stop");
    await cameraOn(w as RiderRow);
    await shot(page, testInfo, "2-wait", "the rider waiting at the stop");
  });

  await test.step("they ride, with the camera on the bus", async () => {
    const w = await driveTo(page, id, "ride", 2, 600);
    expect(w?.stage).toBe("ride");
    await page.evaluate(() => window.cityCouncil.driveCars(15));
    const on = (await people(page)).find((p) => p.id === id) as RiderRow;
    const bus = (await page.evaluate(() => window.cityCouncil.buses())).buses.find((b) => b.id === on.bus);
    expect(bus?.line).toBe(0);
    expect(Math.hypot((bus?.x ?? 0) - on.x, (bus?.z ?? 0) - on.z)).toBeLessThan(0.01);
    expect(Math.hypot(on.x - (w as RiderRow).x, on.z - (w as RiderRow).z)).toBeGreaterThan(30);
    await cameraOn(on);
    await expect(page.locator("#car-leg")).toHaveText("2 of 3");
    await expect(page.locator("#car-going")).toHaveText(new RegExp(`^Riding ${line}, `));
    await expect(page.locator(".car-progress-text")).toHaveText(/^Gets off /);
    await shot(page, testInfo, "3-ride", "the bus the rider is on, followed");
  });

  await test.step("they get off and walk to the door", async () => {
    const w = await driveTo(page, id, "walk", 3, 900);
    if (!w) throw new Error("the rider is gone");
    expect([w.stage, w.part]).toEqual(["walk", 2]);
    const stop = { x: town.stops.x[w.leave] ?? 0, z: town.stops.z[w.leave] ?? 0 };
    expect(Math.hypot(w.x - stop.x, w.z - stop.z)).toBeLessThan(25);
    await page.evaluate(() => window.cityCouncil.driveCars(3));
    await cameraOn((await people(page)).find((p) => p.id === id) as RiderRow);
    await expect(page.locator("#car-leg")).toHaveText("3 of 3");
    await expect(page.locator("#car-going")).toHaveText(/^Walking from the bus stop, /);
    await shot(page, testInfo, "4-walk", "the rider on the walk from the last stop");
    expect(await driveTo(page, id, "none", 0, 600)).toBeNull();
    await expect(panel).toHaveAttribute("data-arrived", "true");
    await shot(page, testInfo, "5-there", "the rider at the door");
  });
});
