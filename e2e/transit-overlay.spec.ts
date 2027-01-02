import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { PERIODS, TRAFFIC_BALANCE, TRAFFIC_PERIODS, hopRiders, lineWait, type SimState } from "../packages/sim/src/index";
import { groundAt } from "./road-fixtures";
import { frames, openCity, overlayButton, settle } from "./helpers";
import { BUSES, GATE, STOP_Z, transitTownFile } from "./transit-town";

// Issue M6-17 (#1071): the transit overlay and its readouts, on the commute
// town with two bus lines sharing the avenue between the homes and the
// workplaces. The figures on the map, in the line panel and in a stop's
// panel are read against the state the page was given. Then buses come off
// a line until the panel marks it full.
//
// The page holds the worker's clock (`?heldclock`) and the city is paused,
// so no landing moves a figure while the spec reads it.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void }; project(x: number, y: number, z: number): { x: number; y: number } }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
// Stops a hang: a page load with the whole map, on a machine that may have no GPU.
test.setTimeout(240_000);

/** Screenshots also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["TRANSIT_EVIDENCE_DIR"];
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

/** Looks straight down the avenue at `z`, from `height` metres up. */
async function look(page: Page, z: number, height: number): Promise<void> {
  const g = groundAt(GATE.x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[GATE.x, g + height, z + height * 0.35], [GATE.x, g, z]] as const);
  await settle(page);
}

/** Puts the pointer `west` pixels left of the avenue's centre line at `z`, and gives where that is. */
async function pointAt(page: Page, z: number, west = 0): Promise<{ x: number; y: number }> {
  const p = await page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [GATE.x, groundAt(GATE.x, z), z] as const);
  const at = { x: p.x - west, y: p.y };
  await page.mouse.move(at.x, at.y, { steps: 3 });
  await frames(page, 3);
  return at;
}

/** People an hour on hop `hop` of line `line` in `period`, as state holds them. */
const perHour = (state: SimState, line: number, hop: number, period: number): number => hopRiders(state, line, hop, period) / TRAFFIC_BALANCE.periods.hours[PERIODS[period] ?? "morningPeak"];
const people = (n: number): string => Math.round(n).toLocaleString("en-US");

test("shows each line's riders on the map and in the panel as state holds them, a stop's people in its panel, and a line that fills as its buses come off", async ({ page }, testInfo) => {
  const { state, bytes } = transitTownFile();
  const [evening, z] = [2, 2250];
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Buses" });
  await look(page, z, 900);
  const readout = page.locator("#transit-readout");
  const row = (id: number) => page.locator(`#lines-list > [data-line="${id}"]`);
  const shown = () => page.evaluate(() => [document.body.dataset["overlay"], document.body.dataset["transitRibbons"], document.body.dataset["transitStops"]]);

  await test.step("the key turns it on: a ribbon for every hop of both lines and a disc on every stop", async () => {
    await expect.poll(shown).toEqual(["", "0", "0"]);
    await page.keyboard.press("Slash");
    const hops = (state.linePaths.hopCount[0] ?? 0) + (state.linePaths.hopCount[1] ?? 0);
    await expect.poll(shown).toEqual(["transit", String(hops), String(state.stops.flags.length)]);
    await expect(page.locator("#transit-legend")).toBeVisible();
  });

  await test.step("the pointer on a line reads its riders there in the period picked, equal to state's", async () => {
    // Southbound past z: line 0 between its third and fourth stops, next to the centre line, and line 1 outside it.
    expect(STOP_Z[2]).toBeLessThan(z);
    expect(STOP_Z[3]).toBeGreaterThan(z);
    await pointAt(page, z, 8);
    await expect(readout).toHaveAttribute("data-line", "0");
    await expect(readout).toHaveAttribute("data-hop", "2");
    await expect(readout).toHaveAttribute("data-per-hour", String(perHour(state, 0, 2, 0)));
    await expect(readout.locator(".detail")).toHaveText(`${people(perHour(state, 0, 2, 0))} riders an hour here, morning peak`);
    await attach(page, testInfo, "a line under the pointer");
    await pointAt(page, z, 25);
    await expect(readout).toHaveAttribute("data-line", "1");
    await expect(readout).toHaveAttribute("data-per-hour", String(perHour(state, 1, 2, 0)));
    // The way back is empty in the morning and full in the evening.
    await page.locator(`#traffic-period-${evening}`).click();
    await pointAt(page, z, -3);
    await expect(readout).toHaveAttribute("data-line", "0");
    await expect(readout).toHaveAttribute("data-hop", "7");
    await expect(readout).toHaveAttribute("data-per-hour", String(perHour(state, 0, 7, evening)));
    expect(perHour(state, 0, 7, evening)).toBeGreaterThan(10 * perHour(state, 0, 7, 0));
    await page.mouse.move(640, 790);
    await attach(page, testInfo, "the evening peak");
    await page.locator("#traffic-period-0").click();
  });

  await test.step("a click on a line opens it in the line panel, with state's riders", async () => {
    const at = await pointAt(page, z, 8);
    await page.mouse.click(at.x, at.y);
    await expect(row(0).locator(".line-row")).toHaveAttribute("aria-expanded", "true");
    for (const id of [0, 1]) {
      const riders = (state.linePaths.riders[id] ?? 0) / 1000;
      await expect(row(id)).toHaveAttribute("data-riders", String(riders));
      await expect(row(id)).toHaveAttribute("data-load", String((state.lineCrowds.load[id] ?? 0) / 1000));
      await expect(row(id)).toHaveAttribute("data-full", "false");
      await expect(row(id).locator(".line-use")).toContainText(`${people(riders)} riders a day · fullest `);
    }
  });

  const stop = 1;
  await test.step("a click on a stop opens its panel: its people by period, its lines and the wait for each", async () => {
    await look(page, STOP_Z[stop], 700);
    const at = await pointAt(page, STOP_Z[stop]);
    const day = (a: Float64Array) => Array.from(a.subarray(stop * TRAFFIC_PERIODS, (stop + 1) * TRAFFIC_PERIODS)).reduce((x, y) => x + y, 0) / 1000;
    const riders = page.locator("#stop-riders");
    await expect(page.locator("#stop-readout")).toHaveAttribute("data-stop", String(stop));
    expect(Number(await riders.getAttribute("data-on"))).toBeCloseTo(day(state.busTrips.stopBoard), 3);
    expect(Number(await riders.getAttribute("data-off"))).toBeCloseTo(day(state.busTrips.stopLeave), 3);
    await page.mouse.click(at.x, at.y);
    const panel = page.locator("#stop-panel");
    await expect(panel).toHaveAttribute("data-stop", String(stop));
    for (const [use, figures] of [["on", state.busTrips.stopBoard], ["off", state.busTrips.stopLeave]] as const) {
      const cells = await panel.locator(`tr[data-period]:not([data-period="day"]) [data-use="${use}"]`).evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-people"))));
      expect(cells).toEqual(Array.from({ length: TRAFFIC_PERIODS }, (_, p) => (figures[stop * TRAFFIC_PERIODS + p] ?? 0) / 1000));
    }
    for (const id of [0, 1]) await expect(panel.locator(`#stop-panel-lines [data-line="${id}"]`)).toHaveAttribute("data-wait", String(lineWait(state, id)));
    await attach(page, testInfo, "a stop's panel");
  });

  await test.step("buses come off the line until the panel marks it full, and the stop says its longer wait", async () => {
    let buses: number = BUSES[0];
    while ((await row(0).getAttribute("data-full")) !== "true") {
      expect(buses, "full before its last bus").toBeGreaterThan(1);
      await page.locator("#line-bus-less").click();
      await page.evaluate(() => window.cityCouncil.advance(1));
      buses--;
      await expect(row(0)).toHaveAttribute("data-buses", String(buses));
    }
    const [load, capacity] = [Number(await row(0).getAttribute("data-load")), Number(await row(0).getAttribute("data-capacity"))];
    expect(load).toBeGreaterThan(capacity);
    await expect(row(0).locator(".line-crowd")).toHaveText(/^Full riders wait \d.* more\. The busiest period sets it for the whole day\.$/);
    await expect(row(1).locator(".line-crowd")).toHaveCount(0);
    await expect(page.locator('#stop-panel-lines [data-line="0"] .line-full')).toHaveText(/^full, \d.* more$/);
    await expect(page.locator('#stop-panel-lines [data-line="1"] .line-full')).toHaveCount(0);
    await attach(page, testInfo, "a full line");
  });

  await test.step("another overlay puts it away, with the stop's panel", async () => {
    await page.locator("#view").focus();
    await page.keyboard.press("Digit7");
    await expect.poll(shown).toEqual(["traffic", "0", "0"]);
    await expect(page.locator("#stop-panel")).toHaveCount(0);
    await (await overlayButton(page, "transit")).click();
    await expect.poll(async () => (await shown())[0]).toBe("transit");
    await page.locator("#view").focus();
    await page.keyboard.press("Slash");
    await expect.poll(shown).toEqual(["", "0", "0"]);
  });
});
