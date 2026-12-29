import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { TIME_BALANCE, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, generateTerrain, heightAt, isRoadSegment, junctionDelayAt, type SimState } from "../packages/sim/src/index";
import { TRAFFIC_SCALE } from "../packages/client/src/render/config";
import { frameTime } from "./measure";
import { frames, openCity } from "./helpers";
import { OFFICES_Z, SEED, TOWERS_Z, middleOf, northboundOf, ratioOf, trafficTownFile } from "./traffic-town";

// Issue #482: the traffic overlay. The traffic town (traffic-town.ts) is
// grown in Node for 210 game days with the daily assignment on, so every
// period has been routed, and opened with the worker's clock held: the sim
// steps only when the test says, so no landing can come between two reads
// (the issue's note). The test runs it a game day in the page, then turns
// the overlay on from its key: the avenue every commute crosses is over
// capacity in the morning peak and a back street among the towers is free.
// The evening peak colours the avenue differently. A click on the avenue
// opens its panel, which waits for the sim worker and then lists where its
// cars come from, the towers to the south, and go to, the offices and the
// outside connection to the north, each marked on the map, with the routes
// through the avenue drawn along the roads (#621). Screenshots of
// the overlay in each band and of the panel, and the frame time with the
// overlay on in each band at Low, go to the pull request.
//
// Each side of a road is coloured by its own direction (#568): in the
// morning the avenue's northbound side, toward the offices, is over
// capacity while its southbound side is not, and the evening turns them.

type Vec3 = readonly [number, number, number];
declare const window: {
  cityCouncil: {
    advance(steps: number): Promise<number>;
    mirror: { state: { roads: { segFlags: ArrayLike<number> } } | null; segmentWays(seg: number, period: number): { dir: number; volume: number | null; capacity: number }[] };
    view: Promise<{ trafficTexel(seg: number, dir?: number): [number, number, number, number] | null; trafficShown(): boolean }>;
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void; pose: { target: { x: number; z: number }; distance: number } };
      project(x: number, y: number, z: number): { x: number; y: number };
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(300_000);

const terrain = generateTerrain(SEED);
const ground = (x: number, z: number) => Math.max(heightAt(terrain, x, z), terrain.waterLevel);
const EVENING = 2;
/** Over capacity or far over it: the steps a full direction may reach, since each side now carries its own cars (#568). */
const OVER = /^(far )?over capacity$/;

/** sRGB hex to the linear RGB the road shaders read, as road-geometry.ts converts it. */
function linear(hex: number): number[] {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [f((hex >> 16) & 255), f((hex >> 8) & 255), f(hex & 255)];
}

/** The step of the scale whose colour the side of segment `seg` driven in direction `dir` is drawn in, by its texel, or "none" for the road's own colour. */
async function stepOf(page: Page, seg: number, dir = 0): Promise<string> {
  const texel = await page.evaluate(async ([s, d]) => (await window.cityCouncil.view).trafficTexel(s, d), [seg, dir] as const);
  if (!texel || texel[3] === 0) return "none";
  for (const s of TRAFFIC_SCALE.steps) {
    const want = linear(s.colour);
    if (want.every((v, k) => Math.abs(v - (texel[k] ?? 0)) < 1e-5)) return s.label;
  }
  return `unknown ${texel.join(",")}`;
}

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = ground(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.6], [x, g, z]] as const);
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0", null, { timeout: 120_000 });
  await frames(page, 4);
}

async function screen(page: Page, x: number, z: number): Promise<{ x: number; y: number }> {
  return page.evaluate(async ([x, y, z]) => (await window.cityCouncil.camera).project(x, y, z), [x, ground(x, z), z] as const);
}

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, await page.screenshot());
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test("the traffic overlay finds the avenue over capacity and a back street free, changes with the period, and says where the avenue's traffic goes", async ({ page }, testInfo) => {
  const { bytes, state, avenue, street, streetDir } = trafficTownFile();
  const north = northboundOf(state, avenue);
  const south = 1 - north;
  // The town as Node grew it: the avenue's northbound lanes past their capacity in the morning peak and its southbound ones under theirs, the street nearly empty.
  expect(ratioOf(state, avenue, 0, north)).toBeGreaterThan(1.05);
  expect(ratioOf(state, avenue, 0, south)).toBeLessThan(1);
  expect(ratioOf(state, street, 0)).toBeLessThan(0.3);
  // In the evening the commute home fills the southbound side more than the northbound.
  expect(ratioOf(state, avenue, EVENING, south) ?? 0).toBeGreaterThan(ratioOf(state, avenue, EVENING, north) ?? 0);
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Traffic town", timeout: 120_000 });

  // A game day in the page, with the job worker routing its period: the sim steps only now.
  const before = await page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1));
  await page.evaluate((steps) => window.cityCouncil.advance(steps), TIME_BALANCE.ticksPerDay);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1))).toBeGreaterThan(before);

  const mid = middleOf(state, avenue);
  const focus = { x: mid.x, z: mid.z + 60 };
  await look(page, focus.x, focus.z, 320);
  expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe("street");
  // In the street band the roads keep their own colours until the overlay is on.
  expect(await page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(false);
  await attach(page, testInfo, "1 the traffic town, street band, no overlay");

  // On from its key, with its button pressed, its legend and the morning peak picked.
  await expect(page.locator("#traffic-legend")).toHaveCount(0);
  await page.keyboard.press("Digit7");
  await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#traffic-legend")).toBeVisible();
  await expect(page.locator("#traffic-period-0")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
  // The cells are not drawn under it.
  expect(await page.evaluate(() => document.body.dataset["zoningOverlay"])).toBe("false");
  expect(await stepOf(page, avenue, north)).toMatch(OVER);
  const southMorning = await stepOf(page, avenue, south);
  expect(southMorning).not.toMatch(OVER);
  expect(southMorning).not.toBe("none");
  expect(await stepOf(page, street, streetDir)).toBe("free");
  await page.mouse.move(5, 400);
  await frames(page, 4);
  await attach(page, testInfo, "2 traffic overlay, morning peak, street band");

  // Pointing at the avenue gives its cars and capacity in the morning peak, as the copy holds them.
  const at = await screen(page, mid.x, mid.z);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  const readout = page.locator("#traffic-readout");
  await expect(readout).toBeVisible();
  await expect(readout).toHaveAttribute("data-segment", String(avenue));
  // Each direction on its own line; the data attributes give the fuller, northbound in the morning.
  await expect(readout).toHaveAttribute("data-step", OVER);
  await expect(readout).toHaveAttribute("data-bound", "northbound");
  await expect(readout.locator(".detail")).toHaveCount(2);
  await expect(readout).toContainText("Teal way:");
  await expect(readout).toContainText("White way:");
  const volume = Number(await readout.getAttribute("data-volume"));
  const capacity = Number(await readout.getAttribute("data-capacity"));
  expect(volume / capacity).toBeGreaterThan(1);
  await expect(readout).toContainText("Avenue, morning peak");
  await expect(page.locator("#building-readout")).toHaveCount(0);

  // The evening peak: the commute home goes south, so the northbound side, over capacity in the morning, clears.
  await page.locator("#traffic-period-2").click();
  await expect(page.locator("#traffic-period-2")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(() => document.body.dataset["trafficPeriod"])).toBe(String(EVENING));
  const evening = await stepOf(page, avenue, south);
  expect(evening).not.toBe("none");
  const northEvening = await stepOf(page, avenue, north);
  expect(northEvening).not.toMatch(OVER);
  expect(northEvening).not.toBe("none");
  expect(await stepOf(page, street, streetDir)).toBe("free");
  // The pointer went to the picker; back over the avenue, the readout gives the evening's figures, the southbound the fuller.
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await expect(readout).toHaveAttribute("data-step", evening);
  await expect(readout).toHaveAttribute("data-bound", "southbound");
  await expect(readout).toContainText("Avenue, evening peak");
  await page.mouse.move(5, 400);
  await frames(page, 4);
  await attach(page, testInfo, "3 traffic overlay, evening peak, street band");

  // Back to the morning, and a click on the avenue: the panel waits for the sim worker, then says where its cars come from and go to.
  await page.locator("#traffic-period-0").click();
  await expect.poll(() => stepOf(page, avenue, north)).toMatch(OVER);
  await page.mouse.click(at.x, at.y);
  const panel = page.locator("#traffic-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-segment", String(avenue));
  await expect(panel).toHaveAttribute("data-status", "done", { timeout: 60_000 });
  // A column a direction: the northbound one holds the cars the readout gave.
  const ways = page.locator("#traffic-ways");
  await expect(ways.locator("th[scope=col]")).toHaveText(["Teal way", "White way"]);
  await expect(ways.locator(`.traffic-volume[data-dir="${north}"]`)).toHaveAttribute("data-volume", String(volume));
  await expect(ways.locator(`.traffic-share[data-dir="${north}"]`)).toHaveAttribute("data-step", OVER);
  const southVolume = Number(await ways.locator(`.traffic-volume[data-dir="${south}"]`).getAttribute("data-volume"));
  expect(southVolume).toBeLessThan(volume);
  // Each direction lists its own trips (#568): the northbound ones are the morning's commute.
  const origins = page.locator(`#traffic-trips-${north} .traffic-origins li`);
  const destinations = page.locator(`#traffic-trips-${north} .traffic-destinations li`);
  await expect(origins.first()).toBeVisible();
  await expect(destinations.first()).toBeVisible();
  // Most of the northbound cars come from the towers, south of the avenue, and go north, to the offices or out of the city.
  const zoneMiddleZ = (place: string): number => {
    const [kind, id] = place.split(" ");
    if (kind === "outside") return 0;
    return (Math.floor(Number(id) / TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE;
  };
  const firstFrom = (await origins.first().getAttribute("data-place")) ?? "";
  const firstTo = (await destinations.first().getAttribute("data-place")) ?? "";
  expect(firstFrom).toMatch(/^zone /);
  expect(zoneMiddleZ(firstFrom)).toBeGreaterThan(mid.z);
  expect(zoneMiddleZ(firstFrom)).toBeGreaterThan(TOWERS_Z - TRAFFIC_ZONE_SIZE);
  expect(zoneMiddleZ(firstTo)).toBeLessThan(mid.z);
  expect(zoneMiddleZ(firstTo)).toBeLessThan(OFFICES_Z + 4 * 96 + TRAFFIC_ZONE_SIZE);
  // The cars over every pair of that routing, both ways, are about the avenue's volume both ways, which blends it with the days before.
  const pairsCars = Number(await page.locator("#traffic-pairs").getAttribute("data-cars"));
  expect(pairsCars).toBeGreaterThan((volume + southVolume) * 0.5);
  expect(pairsCars).toBeLessThan((volume + southVolume) * 1.5);

  // Each zone listed, either way, is marked on the map, once even when it is on more than one list.
  const everyEnd = page.locator("#traffic-panel .trip-ends li");
  const listed = new Set(await everyEnd.evaluateAll((li) => li.map((l) => l.getAttribute("data-place"))));
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficMarks"] ?? 0))).toBe(listed.size);
  // The routes through the avenue are drawn on the map (#621): the busiest pairs, each routed again on the page's copy,
  // and with the clock held the copy is the city the routing saw, so every one of them crosses the avenue.
  const routes = page.locator("#traffic-routes");
  await expect(routes).toBeVisible();
  const drawn = Number(await routes.getAttribute("data-drawn"));
  const routable = Number(await routes.getAttribute("data-routable"));
  expect(drawn).toBeGreaterThan(0);
  // The busiest each way: the morning's northbound commute and the few cars southbound both show.
  expect(drawn).toBeLessThanOrEqual(Math.min(routable, 2 * TRAFFIC_SCALE.routes.most));
  expect(drawn).toBeGreaterThan(TRAFFIC_SCALE.routes.most);
  await expect(routes).toHaveAttribute("data-astray", "0");
  await expect(routes).toHaveAttribute("data-unrouted", "0");
  await expect(routes.locator(".legend-marks > span")).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficRoutes"] ?? 0))).toBe(drawn);
  await page.mouse.move(5, 400);
  await look(page, mid.x, mid.z, 900);
  await attach(page, testInfo, "4 the avenue's panel, with where its traffic comes from and goes to marked, and its routes drawn");
  await look(page, mid.x, mid.z, 2200);
  await attach(page, testInfo, "4b the routes through the avenue, further out");
  await routes.scrollIntoViewIfNeeded();
  await attach(page, testInfo, "4c the panel's key to the routes it draws");

  // Its close button puts it, its marks and its routes away.
  await page.locator("#traffic-panel .close").click();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficMarks"] ?? 0))).toBe(0);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficRoutes"] ?? 0))).toBe(0);

  // The bands, overlay on, with the frame time at Low in each.
  const times: Record<string, number> = {};
  for (const [band, height] of [
    ["street", 320],
    ["district", 1400],
    ["city", 4200],
  ] as const) {
    await look(page, focus.x, focus.z, height);
    expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe(band);
    expect(await page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);
    times[band] = await frameTime(page, 30);
    await attach(page, testInfo, `5 traffic overlay in the ${band} band`);
  }

  // With the overlay off, the roads keep their own colours in every band.
  await page.keyboard.press("Digit7");
  await expect(page.locator("#traffic-legend")).toHaveCount(0);
  const off: Record<string, number> = {};
  for (const [band, height, shown] of [
    ["street", 320, false],
    ["district", 1400, false],
    ["city", 4200, false],
  ] as const) {
    await look(page, focus.x, focus.z, height);
    expect(await page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(shown);
    off[band] = await frameTime(page, 30);
    if (band === "district") await attach(page, testInfo, "6 no overlay, district band: roads in their own colours");
  }
  const report = { overlayOn: times, overlayOff: off };
  writeFileSync(testInfo.outputPath("frame-times.json"), JSON.stringify(report, null, 2));
  await testInfo.attach("frame times at Low, ms", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
});

// M5.7-02: the overlay colours each road by the average of its last few
// game days, so a road near a step keeps its colour while the day's figure
// crosses the step and back. With the clock held, the test lands a game day
// at a time and reads, after each landing, every road's step by today's
// figure and the step it is drawn in. The road whose day's figure crosses a
// step most often is drawn in one colour throughout, and the readout over it
// gives today's figure and the average.
test("a road near a step keeps one colour over several game days, and the readout gives today's figure and the average", async ({ page }, testInfo) => {
  const { bytes, state } = trafficTownFile();
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Traffic town", timeout: 120_000 });
  await page.keyboard.press("Digit7");
  await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#traffic-period-0")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(async () => (await window.cityCouncil.view).trafficShown())).toBe(true);

  // Each road's way in the morning peak, by its segment and direction: its step by today's figure and the step it is drawn in, after each landing.
  const today: Record<string, string[]> = {};
  const drawn: Record<string, string[]> = {};
  const DAYS = TRAFFIC_SCALE.average.days + 2;
  for (let day = 0; day < DAYS; day++) {
    const before = await page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1));
    await page.evaluate((steps) => window.cityCouncil.advance(steps), TIME_BALANCE.ticksPerDay);
    await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1))).toBeGreaterThan(before);
    const read = await page.evaluate(async (steps) => {
      const linear = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
      const view = await window.cityCouncil.view;
      const mirror = window.cityCouncil.mirror;
      const segs = mirror.state?.roads.segFlags.length ?? 0;
      const out: [string, string, string][] = [];
      for (let seg = 0; seg < segs; seg++) {
        for (const way of mirror.segmentWays(seg, 0)) {
          if (way.volume === null || way.volume <= 0) continue;
          const ratio = way.capacity > 0 ? way.volume / way.capacity : 0;
          let plain = steps[0]?.label ?? "";
          for (const s of steps) if (ratio >= s.from) plain = s.label;
          const texel = view.trafficTexel(seg, way.dir);
          const shown = texel && texel[3] !== 0 ? (steps.find((s) => linear(s.colour).every((v, k) => Math.abs(v - (texel[k] ?? 0)) < 1e-5))?.label ?? "unknown") : "none";
          out.push([`${seg}:${way.dir}`, plain, shown]);
        }
      }
      return out;
    }, TRAFFIC_SCALE.steps);
    for (const [key, plain, shown] of read) {
      (today[key] ??= []).push(plain);
      (drawn[key] ??= []).push(shown);
    }
  }
  const changes = (list: readonly string[]) => list.reduce((n, s, i) => (i > 0 && s !== list[i - 1] ? n + 1 : n), 0);
  const keys = Object.keys(today).filter((k) => today[k]?.length === DAYS);
  // The road whose day's figure crossed a step most often, the lowest id on a tie.
  const swinging = keys.reduce<string | null>((best, k) => (best === null || changes(today[k] ?? []) > changes(today[best] ?? []) ? k : best), null);
  expect(swinging, "no road was routed every day").not.toBe(null);
  const [seg, dir] = (swinging ?? "0:0").split(":").map(Number) as [number, number];
  const flipsToday = keys.reduce((n, k) => n + changes(today[k] ?? []), 0);
  const flipsDrawn = keys.reduce((n, k) => n + changes(drawn[k] ?? []), 0);
  const report = { days: DAYS, ways: keys.length, flipsByTodaysFigure: flipsToday, flipsDrawn, road: swinging, today: today[swinging ?? ""], drawn: drawn[swinging ?? ""] };
  writeFileSync(testInfo.outputPath("colour-flips.json"), JSON.stringify(report, null, 2));
  await testInfo.attach("colour changes over the game days", { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  expect(changes(today[swinging ?? ""] ?? []), "no road's figure crossed a step").toBeGreaterThan(1);
  expect(new Set(drawn[swinging ?? ""]).size, `segment ${seg} way ${dir} changed colour: ${drawn[swinging ?? ""]?.join(", ")}`).toBe(1);
  // Across the town the colours change far less often than the day's figures do.
  expect(flipsDrawn).toBeLessThan(flipsToday / 2);

  // The readout over that road gives today's figure and the average of the days the page has seen.
  const mid = middleOf(state, seg);
  await look(page, mid.x, mid.z + 60, 320);
  const at = await screen(page, mid.x, mid.z);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  const readout = page.locator("#traffic-readout");
  await expect(readout).toHaveAttribute("data-segment", String(seg));
  const line = readout.locator(`.detail[data-dir="${dir}"]`);
  // "cars today", or "trucks today" on a road with trucks (M5.7-08): the traffic town has no freight now, but say both.
  await expect(line).toContainText(/(cars|trucks?) today/);
  await expect(line).toContainText(`on average over the last ${TRAFFIC_SCALE.average.days} days`);
  const average = Number(await readout.getAttribute("data-average"));
  const volume = Number(await readout.getAttribute("data-volume"));
  expect(average).toBeGreaterThan(0);
  expect(volume).toBeGreaterThan(0);
  expect(await readout.getAttribute("data-days")).toBe(String(TRAFFIC_SCALE.average.days));
  await attach(page, testInfo, "7 the readout over a road near a step: today's figure and the average");
});

// M5.7-03: the bottleneck list. Opened from the legend on the traffic town
// after a game day, it lists the avenue between the two districts first,
// northbound, in the morning peak. A click on it moves the camera over the
// stretch and marks it on the map. The list stays as it was while another
// day lands, until its refresh button is pressed, and closing it takes the
// mark away. The evening peak lists the avenue southbound instead.
test("the bottleneck list finds the overloaded avenue first, moves the camera to it and marks it", async ({ page }, testInfo) => {
  const { bytes, state, avenue } = trafficTownFile();
  const north = northboundOf(state, avenue);
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Traffic town", timeout: 120_000 });
  const before = await page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1));
  await page.evaluate((steps) => window.cityCouncil.advance(steps), TIME_BALANCE.ticksPerDay);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1))).toBeGreaterThan(before);
  // Somewhere away from the avenue, so the click has to move the camera.
  const mid = middleOf(state, avenue);
  await look(page, mid.x - 1500, mid.z + 1200, 900);
  await page.keyboard.press("Digit7");
  await expect(page.locator("#traffic-legend")).toBeVisible();

  // The legend's button opens the list, by its button and from the keyboard.
  const open = page.locator("#bottlenecks-open");
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(open).toHaveAttribute("aria-expanded", "true");
  const list = page.locator("#bottleneck-list");
  await expect(list).toBeVisible();
  await expect(list).toHaveAttribute("data-period", "0");
  await expect(list.locator("#bottlenecks-note")).toContainText("Morning peak, over capacity on average");
  const entries = list.locator("li");
  expect(await entries.count()).toBeGreaterThan(0);
  expect(await entries.count()).toBeLessThanOrEqual(20);
  // The avenue, northbound, is the worst.
  const first = entries.first();
  expect(((await first.getAttribute("data-segments")) ?? "").split(",").map(Number)).toContain(avenue);
  await expect(first).toHaveAttribute("data-bound", "northbound");
  const segs = ((await first.getAttribute("data-segments")) ?? "").split(",").map(Number);
  // Its direction on the avenue's own segment is the avenue's northbound one.
  if (segs[0] === avenue) expect(Number(await first.getAttribute("data-dir"))).toBe(north);
  expect(Number(await first.getAttribute("data-ratio"))).toBeGreaterThan(1);
  await expect(first).toHaveText(/^Avenue, [\d.]+ k?m northbound\d+%$/);
  // Worst first: no entry after it scores more, by its ratio past capacity times its length.
  const scores = await entries.evaluateAll((li) => li.map((l) => (Number(l.getAttribute("data-ratio")) - 1) * Number(l.getAttribute("data-length"))));
  for (let i = 1; i < scores.length; i++) expect(scores[i] ?? 0).toBeLessThanOrEqual((scores[i - 1] ?? 0) + 1);
  const ms = Number(await list.getAttribute("data-ms"));
  await page.mouse.move(5, 400);
  await frames(page, 4);
  await attach(page, testInfo, "8 the bottleneck list, morning peak");

  // A click on it: the camera goes over the stretch, and the stretch is marked on the map, on its northbound side.
  await expect.poll(() => page.evaluate(() => document.body.dataset["bottleneckMarked"] ?? "")).toBe("");
  await first.locator("button").click();
  await expect(first.locator("button")).toHaveAttribute("aria-pressed", "true");
  const cx = Number(await first.getAttribute("data-x"));
  const cz = Number(await first.getAttribute("data-z"));
  const target = await page.evaluate(async () => (await window.cityCouncil.camera).rig.pose.target);
  expect(Math.hypot(target.x - cx, target.z - cz)).toBeLessThan(2);
  expect(Math.hypot(target.x - mid.x, target.z - mid.z)).toBeLessThan(800);
  await expect.poll(() => page.evaluate(() => document.body.dataset["bottleneckMarked"] ?? "")).toBe(segs.join(","));
  await page.waitForFunction(() => document.body.dataset["buildingsPending"] === "0", null, { timeout: 120_000 });
  await page.mouse.move(5, 400);
  await frames(page, 4);
  await attach(page, testInfo, "9 the avenue picked: the camera over it and the stretch marked");

  // Another day lands: the list stays as it was until refresh is pressed.
  const tick = await list.getAttribute("data-tick");
  const landed = await page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1));
  await page.evaluate((steps) => window.cityCouncil.advance(steps), TIME_BALANCE.ticksPerDay);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1))).toBeGreaterThan(landed);
  await frames(page, 4);
  await expect(list).toHaveAttribute("data-tick", tick ?? "");
  await expect(first.locator("button")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#bottlenecks-refresh").click();
  await expect(list).not.toHaveAttribute("data-tick", tick ?? "");
  // A fresh list has nothing picked, and the mark goes with the pick.
  await expect(list.locator("button[aria-pressed=true]")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.body.dataset["bottleneckMarked"] ?? "")).toBe("");
  expect(((await entries.first().getAttribute("data-segments")) ?? "").split(",").map(Number)).toContain(avenue);

  // The evening peak: the list is drawn up again for it, and the avenue, if listed, is listed southbound.
  await page.locator("#traffic-period-2").click();
  await expect(list).toHaveAttribute("data-period", "2");
  await expect(list.locator("#bottlenecks-note, #bottlenecks-empty")).toContainText(/evening peak/i);
  const evening = await entries.evaluateAll((li) => li.map((l) => ({ segs: (l.getAttribute("data-segments") ?? "").split(",").map(Number), bound: l.getAttribute("data-bound") })));
  for (const e of evening) if (e.segs.includes(avenue)) expect(e.bound).toBe("southbound");

  // At night few drive: a list with no entry says so.
  await page.locator("#traffic-period-3").click();
  await expect(list).toHaveAttribute("data-period", "3");
  if ((await list.getAttribute("data-entries")) === "0") await expect(list.locator("#bottlenecks-empty")).toHaveText("No road is over capacity in the night.");
  else await expect(list.locator("#bottlenecks-note")).toContainText("Night, over capacity");

  // Picked again and closed: the list and its mark go away, and the button says so.
  await page.locator("#traffic-period-0").click();
  await expect(list).toHaveAttribute("data-period", "0");
  await entries.first().locator("button").click();
  await expect.poll(() => page.evaluate(() => document.body.dataset["bottleneckMarked"] ?? "")).not.toBe("");
  await list.locator(".close").click();
  await expect(list).toHaveCount(0);
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => page.evaluate(() => document.body.dataset["bottleneckMarked"] ?? "")).toBe("");
  // Escape closes the list before the overlay, and hands focus back to its button.
  await open.click();
  await expect(list).toBeVisible();
  await entries.first().locator("button").focus();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(page.locator("#traffic-legend")).toBeVisible();
  await expect(open).toBeFocused();
  // Turning the overlay off closes it too.
  await open.click();
  await expect(list).toBeVisible();
  await page.keyboard.press("Digit7");
  await expect(list).toHaveCount(0);
  await testInfo.attach("bottleneck list drawn up, ms", { body: JSON.stringify({ ms }), contentType: "application/json" });
});

/** The road segment at `node` it is drawn longest along, and the point `along` metres from the node toward its other end. */
function pointNear(state: SimState, node: number, along: number): { x: number; z: number } {
  const r = state.roads;
  let best = -1;
  let longest = 0;
  for (let seg = 0; seg < r.segFlags.length; seg++) {
    if (!isRoadSegment(r, seg) || (r.segA[seg] !== node && r.segB[seg] !== node)) continue;
    const other = r.segA[seg] === node ? (r.segB[seg] as number) : (r.segA[seg] as number);
    const length = Math.hypot((r.nodeX[other] ?? 0) - (r.nodeX[node] ?? 0), (r.nodeZ[other] ?? 0) - (r.nodeZ[node] ?? 0));
    if (length > longest) {
      longest = length;
      best = other;
    }
  }
  // Past `along` and the junction's reach at the far end.
  expect(longest).toBeGreaterThan(along + TRAFFIC_SCALE.junctionReach);
  const x = r.nodeX[node] ?? 0;
  const z = r.nodeZ[node] ?? 0;
  const t = along / longest;
  return { x: x + ((r.nodeX[best] ?? 0) - x) * t, z: z + ((r.nodeZ[best] ?? 0) - z) * t };
}

// M5.7-11: a junction's delay grows with the load entering it, and the
// readout near a junction gives its delay in the period shown. The most
// loaded lights in the traffic town are where the link avenue meets
// the offices' grid; a junction in the towers nobody queues at is as quiet
// as its flat delay.
test("the readout near a junction gives its delay in the period shown, longer at a busy signal than at a quiet junction", async ({ page }, testInfo) => {
  const { bytes, state } = trafficTownFile();
  const junctions: { node: number; type: string; factor: number }[] = [];
  for (let node = 0; node < state.roads.nodeFlags.length; node++) {
    const delay = junctionDelayAt(state, node, 0);
    if (delay) junctions.push({ node, type: delay.type, factor: delay.factor });
  }
  junctions.sort((a, b) => b.factor - a.factor || a.node - b.node);
  // The most loaded lights: yield signs climb faster with the load, by a curve of their own (M5.7-20).
  const busy = junctions.find((j) => j.type === "signals") as (typeof junctions)[number];
  // The town as Node grew it: those lights are well past their quiet delay; some junction has none of the load.
  expect(busy.factor).toBeGreaterThan(2);
  const quiet = junctions.find((j) => j.factor === 1 && Math.abs((state.roads.nodeZ[j.node] ?? 0) - (state.roads.nodeZ[busy.node] ?? 0)) < 1200);
  expect(quiet).toBeDefined();
  await openCity(page, bytes, { query: "webgl&heldclock&preset=low", name: "Traffic town", timeout: 120_000 });
  const before = await page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1));
  await page.evaluate((steps) => window.cityCouncil.advance(steps), TIME_BALANCE.ticksPerDay);
  await expect.poll(() => page.evaluate(() => Number(document.body.dataset["trafficFrom"] ?? -1))).toBeGreaterThan(before);
  await page.keyboard.press("Digit7");
  await expect(page.locator("#traffic-legend")).toBeVisible();
  const readout = page.locator("#traffic-readout");

  // Near the busy signal: its delay in the morning peak, more than its quiet seconds by the factor the copy holds.
  const near = pointNear(state, busy.node, 8);
  await look(page, near.x, near.z, 260);
  let at = await screen(page, near.x, near.z);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await expect(readout).toHaveAttribute("data-junction", String(busy.node));
  await expect(readout).toHaveAttribute("data-junction-type", "signals");
  await expect(readout).toContainText("Traffic lights, morning peak");
  const seconds = Number(await readout.getAttribute("data-seconds"));
  const flat = Number(await readout.getAttribute("data-flat"));
  const factor = Number(await readout.getAttribute("data-factor"));
  expect(factor).toBeGreaterThan(1.5);
  expect(seconds).toBeCloseTo(flat * factor, 9);
  await expect(readout).toContainText(`Adds ${Math.round(seconds)} seconds to each trip through it`);
  await attach(page, testInfo, "8 the readout near the busy signal, morning peak");

  // The evening peak gives the evening's factor for the same junction.
  await page.locator("#traffic-period-2").click();
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await expect(readout).toContainText("Traffic lights, evening peak");
  await expect(readout).toHaveAttribute("data-junction", String(busy.node));

  // Further along the same road, out of the junction's reach, the readout is the road's again.
  const along = pointNear(state, busy.node, 60);
  at = await screen(page, along.x, along.z);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await expect(readout).not.toHaveAttribute("data-junction", /./);
  await expect(readout).toHaveAttribute("data-segment", /\d+/);

  // Near a quiet junction, in the morning: its flat delay.
  await page.locator("#traffic-period-0").click();
  const calm = pointNear(state, (quiet as (typeof junctions)[number]).node, 8);
  await look(page, calm.x, calm.z, 260);
  at = await screen(page, calm.x, calm.z);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await expect(readout).toHaveAttribute("data-junction", String(quiet?.node));
  expect(Number(await readout.getAttribute("data-factor"))).toBeLessThan(1.05);
  await expect(readout).toContainText(`Adds ${Math.round(Number(await readout.getAttribute("data-flat")))} seconds to each trip through it`);
  await attach(page, testInfo, "9 the readout near a quiet junction, morning peak");
});
