import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { TIME_BALANCE } from "../packages/sim/src/index";
import { GATE, cyclingTownFile, lanesForAvenue } from "./cycling-town";
import { groundAt } from "./road-fixtures";
import { frames, openCity, settle } from "./helpers";

// Issue M6-16 (#1070): the cycling overlay on the commute town. Next to
// nobody rides its 2 km avenue, which has no bike lane. The avenue is given
// protected lanes, the city runs to the landing that takes them in, and the
// homes' zone has bike trips and a colour of its own.
//
// The page holds the worker's clock (`?heldclock`), so the city moves only
// when the spec steps it and every figure holds still while it is read.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    sendCommand(type: string, payload: unknown): Promise<{ ok: boolean }>;
    mirror: { state: { tick: number; bikeTrips: { from: number } } | null };
    view: Promise<{ trafficShown(): boolean; cellStats(): { pending: number; visible: boolean; colouring: string } | null }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
// Stops a hang: a page load with the whole map, on a machine that may have no GPU.
test.setTimeout(240_000);

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["CYCLING_EVIDENCE_DIR"];
let shotNo = 0;
async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  const png = await page.screenshot();
  writeFileSync(path, png);
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, png);
  }
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** Looks at (x, z) from `height` metres up and a little south. */
async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.35], [x, g, z]] as const);
  await settle(page);
}

/** Waits until every cell has its colour. Cells are coloured only while an overlay shows them. */
async function coloured(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(async () => (await window.cityCouncil.view).cellStats()?.pending), { timeout: 60_000 }).toBe(0);
  await frames(page, 4);
}

async function pointAt(page: Page, x: number, z: number): Promise<void> {
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, groundAt(x, z), z] as const);
  await page.mouse.move(p.x, p.y, { steps: 3 });
  await frames(page, 3);
}

test("colours the zones by their bike trips, and a protected lane down the avenue brings more at the next landing", async ({ page }, testInfo) => {
  const { state, bytes } = cyclingTownFile({ lanes: false });
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Bikes" });
  // Inside a block of homes, off every road, and the avenue halfway down.
  const homes = { x: GATE.x + 48, z: GATE.z + 240 };
  const avenue = { x: GATE.x, z: 1760 };
  const readout = page.locator("#cycling-readout");
  const overlay = () => page.evaluate(() => document.body.dataset["overlay"]);
  const trips = async () => Number(await readout.getAttribute("data-from")) + Number(await readout.getAttribute("data-to"));
  /** The zone's trips with the pointer on the homes, 0 where nobody rides and the building under it speaks instead. */
  const homesTrips = async () => {
    await pointAt(page, homes.x, homes.z);
    return (await readout.count()) === 0 ? 0 : trips();
  };

  await look(page, GATE.x, 1700, 1500);
  await test.step("the key turns it on, with its legend, over the cells and the roads", async () => {
    await page.keyboard.press("Semicolon");
    await expect.poll(overlay).toBe("cycling");
    await expect(page.locator("#cycling-legend")).toBeVisible();
    await coloured(page);
    expect(await page.evaluate(async () => (await window.cityCouncil.view).cellStats())).toMatchObject({ visible: true, colouring: "cycling" });
    expect(await page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
  });

  let before = 0;
  await test.step("the avenue has no bike lane, and next to nobody rides from the homes", async () => {
    before = await homesTrips();
    await pointAt(page, avenue.x + 6, avenue.z);
    await expect(readout).toHaveAttribute("data-lanes", "none none");
    await expect(readout).toContainText("No bike lane");
    await attach(page, testInfo, "before the lanes");
  });

  await test.step("the avenue gets protected lanes, and the next landings bring riders", async () => {
    const lanes = lanesForAvenue(state);
    const sent = page.evaluate((payload) => window.cityCouncil.sendCommand("UpgradeRoad", payload), lanes);
    await page.evaluate(() => window.cityCouncil.advance(1));
    expect(await sent).toEqual({ ok: true });
    await pointAt(page, avenue.x + 7, avenue.z);
    // Drawn at once, before anything has landed.
    await expect(readout).toHaveAttribute("data-lanes", "protected protected");
    const built = await page.evaluate(() => window.cityCouncil.mirror.state?.tick ?? 0);
    const run = page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 1 }));
    await page.evaluate(() => window.cityCouncil.advance(1));
    expect(await run).toEqual({ ok: true });
    // The travel times are built again after the change, and a landing started after that reads them.
    for (let k = 0; k < 16 && (await homesTrips()) <= before + 100; k++) await page.evaluate((n) => window.cityCouncil.advance(n), TIME_BALANCE.ticksPerDay / 4);
    expect(await page.evaluate(() => window.cityCouncil.mirror.state?.bikeTrips.from ?? -1)).toBeGreaterThan(built);
    expect(await homesTrips()).toBeGreaterThan(before + 100);
    await coloured(page);
    await attach(page, testInfo, "after the lanes");
  });

  await test.step("the traffic overlay takes the roads back, and the key puts cycling away", async () => {
    await page.locator("#view").focus();
    await page.keyboard.press("Digit7");
    await expect.poll(overlay).toBe("traffic");
    await expect(page.locator("#cycling-legend")).toHaveCount(0);
    await expect(readout).toHaveCount(0);
    await page.keyboard.press("Semicolon");
    await expect.poll(overlay).toBe("cycling");
    await page.keyboard.press("Semicolon");
    await expect.poll(overlay).toBe("");
    expect(await page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(false);
  });
});
