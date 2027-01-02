import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { TRAFFIC_BALANCE, hopRiders, lineRoundTrip, serialize } from "../packages/sim/src/index";
import { BUS_TOWN, busTown } from "../packages/client/test/bus-town";
import { lookAt, setSpeed } from "./cars-steps";
import { frames, openCity, settle } from "./helpers";

// Issue M6-14 (#1068): buses drawn on their lines. A small town with an out
// and back line of four buses and a loop of three (packages/client/test/bus-town.ts),
// its lines' paths landed in Node. The page holds the sim's clock, and the
// spec stands the motion clock and drives it by hand, so the buses are at
// the same places on any runner.

interface BusRow {
  id: number;
  line: number;
  index: number;
  x: number;
  y: number;
  z: number;
  hop: number;
  to: number;
  standing: boolean;
}
declare const window: {
  cityCouncil: {
    buses(): { waiting: number; lines: number; drawn: { buses: number; bars: number }; buses: BusRow[] };
    freezeClock(at?: number): void;
    driveCars(seconds: number): void;
    camera: Promise<{ rig: { pose: { target: { x: number; z: number } } }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};

const SHOTS = "test-results/buses";
const [X, Z] = [BUS_TOWN.x[1], BUS_TOWN.z[1]];

const buses = (page: Page) => page.evaluate(() => window.cityCouncil.buses());

async function shot(page: Page, testInfo: TestInfo, name: string, title: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(640, 20);
  await frames(page, 2);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await testInfo.attach(title, { path: `${SHOTS}/${name}.png`, contentType: "image/png" });
}

/** Looks at the town from `height` metres and waits until every bus near is laid out and drawn. */
async function look(page: Page, height: number, x: number = X, z: number = Z): Promise<void> {
  await lookAt(page, x, z, height);
  await settle(page);
  await expect.poll(async () => (await buses(page)).waiting).toBe(0);
  await frames(page, 2);
}

test("draws each line's buses, as buses as high up as the cars and as bars while the lines are looked at, and a click on one opens its card and follows it", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const town = busTown();
  // Nobody lives here, so riders are put on the hops as a landing would, in thousandths of a person.
  town.linePaths.hopRiders.fill(400_000);
  await openCity(page, serialize(town), { query: "webgl&heldclock&preset=low", name: "Buses" });
  await page.evaluate(() => window.cityCouncil.freezeClock());
  const running = (rows: readonly BusRow[], line: number) => rows.filter((b) => b.line === line).length;

  await test.step("the buses of both lines in the street band", async () => {
    await look(page, 330);
    const now = await buses(page);
    expect([running(now.buses, 0), running(now.buses, 1)]).toEqual([4, 3]);
    expect(now.drawn).toEqual({ buses: 7, bars: 0 });
    await shot(page, testInfo, "street-band", "the buses of two lines from 330 m");
  });

  await test.step("buses among the traffic in the low district band, and none above the cars", async () => {
    await look(page, 650);
    expect((await buses(page)).drawn).toEqual({ buses: 7, bars: 0 });
    await shot(page, testInfo, "low-district-band", "the buses from 650 m");
    await look(page, 1000);
    expect((await buses(page)).drawn).toEqual({ buses: 0, bars: 0 });
  });

  await test.step("bars in the district band with the Lines panel open or the transit overlay on, and none in the city band", async () => {
    const drawn = async () => (await buses(page)).drawn;
    const bars = { buses: 0, bars: 7 };
    await page.locator("#lines-toggle").click();
    await expect.poll(drawn).toEqual(bars);
    await shot(page, testInfo, "district-band", "the buses as bars from 1,000 m with the Lines panel open");
    await look(page, 3300);
    expect(await drawn()).toEqual({ buses: 0, bars: 0 });
    await look(page, 650);
    expect(await drawn()).toEqual(bars);
    await page.locator("#lines-toggle").click();
    await expect.poll(drawn).toEqual({ buses: 7, bars: 0 });
    await page.keyboard.press("Slash");
    await expect.poll(drawn).toEqual(bars);
    await page.keyboard.press("Slash");
    await expect.poll(drawn).toEqual({ buses: 7, bars: 0 });
  });

  await test.step("a click on a bus opens its card, which follows it", async () => {
    // The game is paused, so the bus stands where it is found.
    await look(page, 330);
    const bus = (await buses(page)).buses.find((b) => b.line === 1 && !b.standing);
    if (!bus) throw new Error("no bus on line 2 is driving");
    await look(page, 70, bus.x, bus.z);
    const at = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [bus.x, bus.y + 1.5, bus.z] as const);
    await page.mouse.click(at.x, at.y);
    const panel = page.locator("#bus-panel");
    await expect(panel).toHaveAttribute("data-bus", String(bus.id));
    await expect(page.locator("#bus-line")).toHaveText(`Line ${bus.line + 1}`);
    await expect(page.locator("#bus-number")).toHaveText(`${bus.index + 1} of ${bus.line === 0 ? 4 : 3}`);
    await expect(page.locator("#bus-stop")).toHaveText(`Stop ${(bus.to % 4) + 1} of 4`);
    // The hop's riders in the morning peak, shared between the buses that pass in it.
    const passes = ((town.lines.buses[bus.line] ?? 0) * TRAFFIC_BALANCE.periods.hours.morningPeak * 3600) / (lineRoundTrip(town, bus.line, 0) ?? 0);
    const aboard = Math.round(hopRiders(town, bus.line, bus.hop, 0) / passes);
    expect(aboard).toBeGreaterThan(1);
    await expect(page.locator("#bus-riders")).toHaveText(String(aboard));
    await shot(page, testInfo, "card", "a bus and its card");

    await page.locator("#bus-follow").click();
    await setSpeed(page, 1);
    await page.evaluate(() => window.cityCouncil.driveCars(25));
    const now = (await buses(page)).buses.find((b) => b.id === bus.id) ;
    if (!now) throw new Error("the bus is gone");
    expect(Math.hypot(now.x - bus.x, now.z - bus.z)).toBeGreaterThan(50);
    const target = await page.evaluate(async () => (await window.cityCouncil.camera).rig.pose.target);
    expect(Math.hypot(target.x - now.x, target.z - now.z)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  });

  await test.step("none in the underground view", async () => {
    await page.keyboard.press("6");
    await expect.poll(async () => (await buses(page)).drawn).toEqual({ buses: 0, bars: 0 });
  });
});
