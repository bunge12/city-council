import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { OUTSIDE_DESTINATION, serialize, step, type SimState } from "../packages/sim/src/index";
import { trafficTown, withAssignment } from "../packages/client/test/traffic-town";
import { clickCar, lookAt, setSpeed } from "./cars-steps";
import { openCity } from "./helpers";

// Issue M5.7-15 (#957): trucks drawn on freight routes. The client's traffic
// town (packages/client/test/traffic-town.ts) on seed 2026: a street south
// from the north outside connection's stub, homes on one side of its end and
// shops on the other, grown in Node until a morning peak's assignment has
// landed. It has no industry, so its shops take all their goods in from the
// connection, and trucks drive in along the street. With `industry`
// factories stand where the shops were and line the street: they take raw
// materials in, and with no shop to take their goods, send them all out. The page holds the
// sim's clock and the spec stands the cars' clock and drives it by hand, so
// the vehicles that come in are the same on any runner; the spec reads each
// truck's trip from the page.

interface TruckRow {
  id: number;
  pop: number;
  origin: number;
  destination: number;
  x: number;
  z: number;
  seg: number;
  model: number;
  truck: { from: number; to: number; load: number } | null;
}
declare const window: {
  cityCouncil: {
    cars(): { asks: number; asking: boolean; filled: boolean; cars: TruckRow[] };
    freezeClock(at?: number): void;
    resetCars(): void;
    driveCars(seconds: number): void;
  };
};

const SHOTS = "test-results/trucks";
/** The stub's end, at the map's north edge, and the street in from it to the town at z 960. */
const STUB = { x: 5592, z: 0 };

/** The town grown with the assignment on, stepped on until a morning peak's assignment has landed. */
function town(industry: boolean): SimState {
  return withAssignment(() => {
    const state = trafficTown({ n: 0 }, { industry });
    for (let t = 0; t < 600 && (state.traffic.from < 0 || Math.floor(state.traffic.from / 100) % 4 !== 0); t++) step(state);
    return state;
  });
}

/**
 * The first trucks on screen that `wanted` picks: the view is filled with the cars' clock standing, then the clock
 * is driven a few seconds at a time, so vehicles arrive and others come in, until one is on screen. A town this
 * small draws only a vehicle or two at once. Every truck seen is handed to `each`.
 */
async function trucksIn(page: Page, wanted: (t: TruckRow) => boolean, each: (t: TruckRow) => void = () => undefined): Promise<TruckRow[]> {
  await page.evaluate(() => window.cityCouncil.resetCars());
  await page.waitForFunction(() => {
    const c = window.cityCouncil.cars();
    return c.asks > 0 && !c.asking && c.filled;
  }, null, { timeout: 90_000 });
  for (let k = 0; k < 60; k++) {
    const trucks = await page.evaluate(() => window.cityCouncil.cars().cars.filter((c) => c.truck !== null));
    trucks.forEach(each);
    const found = trucks.filter(wanted);
    if (found.length > 0) return found;
    await page.evaluate(() => window.cityCouncil.driveCars(3));
  }
  return [];
}

async function shot(page: Page, testInfo: TestInfo, name: string, title: string): Promise<void> {
  await page.mouse.move(640, 20);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await testInfo.attach(title, { path: `${SHOTS}/${name}.png`, contentType: "image/png" });
}

test("a town with no industry takes its shops' goods in by truck from the map edge, and a truck's card says so", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  mkdirSync(SHOTS, { recursive: true });
  const state = town(false);
  await openCity(page, serialize(state), { query: "webgl&heldclock&preset=low", name: "Trucks in", timeout: 120_000 });
  await lookAt(page, STUB.x, 400, 160);
  await page.evaluate(() => window.cityCouncil.freezeClock());
  // Every truck here is an import: the town makes nothing to send out.
  const inbound = await trucksIn(
    page,
    (t) => t.origin >= OUTSIDE_DESTINATION && t.truck?.from === -1,
    (t) => expect(t.origin, `truck ${t.id}`).toBeGreaterThanOrEqual(OUTSIDE_DESTINATION),
  );
  expect(inbound.length, "a truck driving in from the connection").toBeGreaterThan(0);
  await shot(page, testInfo, "truck-in-on-stub", "a truck driving in on the street from the north map edge");

  await setSpeed(page, 0);
  let card = null;
  for (const t of inbound) {
    card = await clickCar(page, t.id);
    if (card) break;
  }
  expect(card, "a truck was clicked").not.toBeNull();
  const panel = page.locator("#car-panel");
  await expect(panel).toHaveAttribute("data-truck", "true");
  await expect(panel.locator("h2")).toHaveText("Truck");
  await expect(page.locator("#car-load")).toHaveText("Goods");
  await expect(page.locator("#car-going")).toHaveText("Bringing goods into the city");
  await expect(page.locator("#car-origin .car-place-name")).toHaveText("North map edge");
  await expect(page.locator("#car-pop")).toHaveCount(0);
  await expect(page.locator("#car-destination")).toHaveCount(1);
  await expect(page.locator("#car-follow")).toBeVisible();
  await shot(page, testInfo, "truck-card", "the card of a truck bringing goods in");
});

test("a town with factories and no shops sends its goods out by truck to the map edge", async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  mkdirSync(SHOTS, { recursive: true });
  const state = town(true);
  await openCity(page, serialize(state), { query: "webgl&heldclock&preset=high", name: "Trucks out", timeout: 120_000 });
  await lookAt(page, STUB.x, 400, 160);
  await page.evaluate(() => window.cityCouncil.freezeClock());
  const outbound = await trucksIn(page, (t) => t.destination >= OUTSIDE_DESTINATION && t.truck?.to === -1);
  expect(outbound.length, "a truck driving out to the connection").toBeGreaterThan(0);
  // Close over the truck: with the cars' clock standing it is where it was found.
  const [first] = outbound as [TruckRow];
  await lookAt(page, first.x, first.z, 60);
  await shot(page, testInfo, "truck-out-on-stub", "a truck driving out to the north map edge");
});
