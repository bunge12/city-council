import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { ZONING_BALANCE, buildingCount, createState, serialize, type SimState } from "../packages/sim/src/index";
import { CONSTRUCTION } from "../packages/client/src/render/config";
import { buildEverySide, zoneSides } from "./building-fixtures";
import { SEED, buildRoads, groundAt } from "./road-fixtures";
import { frames, holdDrawing, openCity, openSettings, settle } from "./helpers";
import { BUS_TOWN, busTown } from "../packages/client/test/bus-town";
import { SHOP_STREET, walkersTown } from "../packages/client/test/walkers-town";
import { lookAt, setSpeed } from "./cars-steps";
import { AVENUE, FACTORIES, carsTown } from "./cars-town";

// Issue M3-19: ambient sound. The wind plays everywhere and grows louder as
// the camera pulls out from the street band to the city band, and stops
// with the ambience volume at zero. Houses going up in view at street zoom
// make construction sounds, which stop once they are finished.
//
// Headless Chromium has an audio context but nothing listens, so the test
// reads the hook (window.cityCouncil.sound.ambience) rather than the speakers.
//
// Issue M5-20: traffic, industry and the city hum. In the cars town, with
// factories added, traffic is heard over the busy avenue at street zoom,
// industry over the factories, and the hum in the district band; muted,
// all three are at zero. The page holds the sim's clock (`?heldclock`), so
// the town does not change while the spec reads it.
//
// Issue M6-20: a bus's engine and its hiss at a stop, in the bus town, and
// street life on a street of shops, each with its source in view and not
// without.

type Vec3 = readonly [number, number, number];
interface CityLayer {
  level: number;
  wanted: number;
  playing: boolean;
  pan: number;
}
interface AmbienceReport {
  wind: { level: number; playing: boolean };
  construction: { level: number; sites: number; playing: boolean; played: number; last: string | null; pan: number | null };
  traffic: CityLayer & { cars: number; load: number };
  industry: CityLayer & { factories: number; filled: number };
  hum: CityLayer & { density: number };
  buses: CityLayer & { buses: number; standing: number; revs: number; hisses: number; last: string | null };
  street: CityLayer & { people: number };
  voices: number;
  blocked: string | null;
}
interface LayersCost {
  seconds: number;
  wind: { ms: number; share: number };
  all: { ms: number; share: number };
}
declare const window: {
  cityCouncil: {
    sendCommand(type: string, payload?: unknown): Promise<{ ok: boolean; reason?: string }>;
    mirror: { state: { tick: number } | null };
    sound: { unlocked(): boolean; ambience(): AmbienceReport; layersCost(seconds?: number): Promise<LayersCost>; makeLoops(): boolean };
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void } }>;
    driveCars(seconds: number): void;
    freezeClock(at?: number): void;
    walkers(): { filled: boolean; drawn: number };
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(180_000);

/** Screenshots and the hook's readings also land here, for the pull request's evidence page. */
const EVIDENCE = process.env["AMBIENCE_EVIDENCE_DIR"];
const STREET: Vec3 = [4300, 0, 4600];
const RESIDENTIAL_LOW = ZONING_BALANCE.zones.findIndex((z) => z.id === "residential") * ZONING_BALANCE.densities.length;

/**
 * A short street with houses along both sides, all built on the tick the
 * city is saved at, so they are going up when it opens. It is saved paused,
 * with no zoning left, so the grower adds nothing.
 */
function housesGoingUp(): { state: SimState; houses: number } {
  const state = createState(SEED);
  buildRoads(state, [[[STREET[0] - 24, STREET[2]], [STREET[0] + 24, STREET[2]], "street"]]);
  zoneSides(state, 0, [RESIDENTIAL_LOW]);
  buildEverySide(state);
  state.tick = 1000;
  // The days in between never ran, so neither do the jobs started before them: the daily assignment (#478) would land in the past.
  state.jobs = { ...state.jobs, flight: [] };
  state.buildings.builtAt.fill(state.tick);
  // In use since it was built (M3-24): a save checks it is no earlier.
  state.buildings.statusSince.fill(state.tick);
  state.cells.zone.fill(0);
  state.cells.density.fill(0);
  state.speed = 0;
  return { state, houses: buildingCount(state.buildings) };
}

async function look(page: Page, x: number, z: number, height: number): Promise<void> {
  const g = groundAt(x, z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [[x, g + height, z + height * 0.75], [x, g, z]] as const);
  await frames(page, 4);
}

const ambience = (page: Page) => page.evaluate(() => window.cityCouncil.sound.ambience());
const dataset = (page: Page, key: string) => page.evaluate((key) => document.body.dataset[key], key);

/** Opens the sound settings: the click is the first, so it starts audio. */
async function startSound(page: Page): Promise<void> {
  expect(await page.evaluate(() => window.cityCouncil.sound.unlocked())).toBe(false);
  await openSettings(page);
  await expect.poll(() => page.evaluate(() => window.cityCouncil.sound.unlocked())).toBe(true);
}

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = `${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
  const path = testInfo.outputPath(file);
  const shot = await page.screenshot();
  writeFileSync(path, shot);
  await testInfo.attach(name, { path, contentType: "image/png" });
  if (EVIDENCE) {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/${file}`, shot);
  }
}

function keepEvidence(name: string, value: unknown): void {
  if (!EVIDENCE) return;
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(`${EVIDENCE}/${name}`, JSON.stringify(value, null, 2));
}

test("the wind grows from street to city zoom, and nothing plays with the ambience volume at zero", async ({ page }, testInfo) => {
  const { state } = housesGoingUp();
  state.buildings.builtAt.fill(0);
  // In use since it was built (M3-24): a save checks it is no earlier.
  state.buildings.statusSince.fill(0);
  await openCity(page, serialize(state), { name: "Wind" });
  await look(page, STREET[0], STREET[2], 150);
  expect(await ambience(page)).toMatchObject({ blocked: "locked", wind: { playing: false } });
  await startSound(page);

  const readings: { band: string; height: number; report: AmbienceReport }[] = [];
  for (const [band, height] of [
    ["street", 150],
    ["district", 1200],
    ["city", 5000],
  ] as const) {
    await look(page, STREET[0], STREET[2], height);
    await expect.poll(() => dataset(page, "zoomBand")).toBe(band);
    await expect.poll(async () => (await ambience(page)).wind.playing).toBe(true);
    const report = await ambience(page);
    readings.push({ band, height, report });
    await attach(page, testInfo, `wind ${readings.length} ${band} band, level ${report.wind.level.toFixed(2)}`);
  }
  const levels = readings.map((r) => r.report.wind.level);
  expect(levels[0]).toBeLessThan(levels[1] ?? 0);
  expect(levels[1]).toBeLessThan(levels[2] ?? 0);
  // Out of the street band no construction is heard, whatever is going up.
  expect(readings[2]?.report.construction.level).toBe(0);

  // Ambience volume to zero: the wind stops and nothing is scheduled.
  await page.locator("#sound-ambience").fill("0");
  await expect.poll(() => ambience(page)).toMatchObject({ blocked: "silent", wind: { playing: false } });
  await attach(page, testInfo, "wind 4 ambience volume at zero, nothing playing");
  // Back up, and it plays again.
  await page.locator("#sound-ambience").fill("50");
  await expect.poll(async () => (await ambience(page)).wind.playing).toBe(true);
  keepEvidence("wind-readings.json", { readings, atZero: "blocked: silent, wind not playing" });
});

test("houses going up at street zoom make construction sounds, which stop when they are finished", async ({ page }, testInfo) => {
  const { state, houses } = housesGoingUp();
  expect(houses).toBeGreaterThan(0);
  await openCity(page, serialize(state), { name: "Construction" });
  await look(page, STREET[0], STREET[2] + 5, 70);
  await page.waitForFunction((n) => document.body.dataset["buildingsDrawn"] === String(n), houses, { timeout: 60_000 });
  expect(await dataset(page, "zoomBand")).toBe("street");
  await startSound(page);
  await page.locator("#settings-toggle").click();

  // Paused on the tick they were built: nothing has gone up yet, and nothing is heard.
  await expect.poll(async () => (await ambience(page)).construction.sites).toBe(houses);
  expect((await ambience(page)).construction).toMatchObject({ playing: false, played: 0 });
  await attach(page, testInfo, "construction 1 paused, just begun, silent");

  // Running at 1x: the construction layer starts.
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 1 }))).toEqual({ ok: true });
  await expect.poll(async () => (await ambience(page)).construction.playing).toBe(true);
  // A few sounds in, a third of the way up, the scaffolding stands.
  await expect.poll(async () => (await ambience(page)).construction.played, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);
  const during = await ambience(page);
  expect(during.construction.level).toBeGreaterThan(0);
  expect(Math.abs(during.construction.pan ?? 9)).toBeLessThanOrEqual(1);
  await attach(page, testInfo, `construction 2 going up, ${during.construction.played} sounds so far`);

  // Once every house is finished, it stops.
  await expect.poll(() => dataset(page, "buildingsUnderConstruction"), { timeout: (CONSTRUCTION.ticks / 10) * 1000 + 30_000 }).toBe("0");
  await expect.poll(async () => (await ambience(page)).construction.playing).toBe(false);
  const after = await ambience(page);
  expect(after.construction.sites).toBe(0);
  const played = after.construction.played;
  await frames(page, 30);
  expect((await ambience(page)).construction.played).toBe(played);
  await attach(page, testInfo, `construction 3 finished, silent after ${played} sounds`);
  keepEvidence("construction-readings.json", { houses, during, after });
});

test("traffic over a busy avenue, industry over factories and the hum in the district band, all at zero muted (M5-20)", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const town = carsTown({ industry: true });
  await openCity(page, serialize(town), { query: "webgl&heldclock", name: "City sounds" });
  await startSound(page);
  // Play makes the traffic's loops a little each frame (#620); made now, the traffic does not wait on the runner's frame rate.
  expect(await page.evaluate(() => window.cityCouncil.sound.makeLoops())).toBe(true);
  const readings: Record<string, AmbienceReport> = {};

  await test.step("traffic over the avenue at street zoom, from the cars drawn there", async () => {
    // Over the avenue's west half, between the homes and the gate, where the morning's commutes all drive (cars-town.ts,
    // `volumes`). Its middle, east of the gate, carries fewer: since the materials plants (#947) the town grows otherwise
    // and the cars drawn there fell to one.
    await look(page, 5420, AVENUE.from.z + 40, 220);
    await expect.poll(() => dataset(page, "zoomBand")).toBe("street");
    // The cars fill the view once the sim has answered about it. The cars spec waits for as many. Under the chromium
    // project's cheap frames the motion clock stands, and a still view fills only from its answer's spawn tries, so
    // the spec drives the clock half a second a poll: cars come in as they would with time passing (M5.5-01).
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.cityCouncil.driveCars(0.5));
          return (await ambience(page)).traffic.cars;
        },
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(2);
    await expect.poll(async () => (await ambience(page)).traffic.playing).toBe(true);
    const r = await ambience(page);
    expect(r.traffic.level).toBeGreaterThan(0);
    // Close in, the hum is not heard: the layers are distinct.
    expect(r.hum.level).toBe(0);
    readings["street, over the avenue"] = r;
    await attach(page, testInfo, `city sounds 1 avenue, traffic ${r.traffic.level.toFixed(2)} from ${r.traffic.cars} cars`);
  });

  await test.step("industry over the factories, by their jobs filled", async () => {
    await look(page, FACTORIES.x - 30, (FACTORIES.from + FACTORIES.to) / 2, 160);
    await expect.poll(async () => (await ambience(page)).industry.playing, { timeout: 30_000 }).toBe(true);
    const r = await ambience(page);
    expect(r.industry.factories).toBeGreaterThan(0);
    expect(r.industry.filled).toBeGreaterThan(0);
    expect(r.industry.level).toBeGreaterThan(0);
    readings["street, over the factories"] = r;
    await attach(page, testInfo, `city sounds 2 factories, industry ${r.industry.level.toFixed(2)} from ${r.industry.factories} factories`);
  });

  await test.step("the hum in the district band, where traffic and industry have blended into it", async () => {
    await look(page, (AVENUE.from.x + AVENUE.to.x) / 2, AVENUE.from.z, 1500);
    await expect.poll(() => dataset(page, "zoomBand")).toBe("district");
    await expect.poll(async () => (await ambience(page)).hum.playing, { timeout: 30_000 }).toBe(true);
    const r = await ambience(page);
    expect(r.hum.level).toBeGreaterThan(0);
    expect(r.hum.density).toBeGreaterThan(0);
    expect(r.traffic.level).toBe(0);
    expect(r.industry.level).toBe(0);
    readings["district"] = r;
    await attach(page, testInfo, `city sounds 3 district band, hum ${r.hum.level.toFixed(2)}`);
  });

  await test.step("muted, every layer is at zero, at street zoom and in the district band", async () => {
    await (await openSettings(page)).locator("#sound-mute").check();
    for (const [name, x, z, height] of [
      ["street", (AVENUE.from.x + AVENUE.to.x) / 2, AVENUE.from.z + 40, 220],
      ["factories", FACTORIES.x - 30, (FACTORIES.from + FACTORIES.to) / 2, 160],
      ["district", (AVENUE.from.x + AVENUE.to.x) / 2, AVENUE.from.z, 1500],
    ] as const) {
      await look(page, x, z, height);
      await expect.poll(() => ambience(page)).toMatchObject({
        blocked: "muted",
        traffic: { level: 0, playing: false },
        industry: { level: 0, playing: false },
        hum: { level: 0, playing: false },
        voices: 0,
      });
      readings[`muted, ${name}`] = await ambience(page);
    }
    await attach(page, testInfo, "city sounds 4 muted, every layer at zero");
  });

  await test.step("the audio thread's cost with every layer playing", async () => {
    const cost = await page.evaluate(() => window.cityCouncil.sound.layersCost(20));
    expect(cost.all.ms).toBeGreaterThan(0);
    await testInfo.attach("audio cost", { body: JSON.stringify(cost, null, 2), contentType: "application/json" });
    console.log(`audio thread: wind alone ${(cost.wind.share * 100).toFixed(2)}%, every layer ${(cost.all.share * 100).toFixed(2)}% of real time`);
    keepEvidence("city-sounds-cost.json", cost);
  });
  keepEvidence("city-sounds-readings.json", readings);
});

/** Ends the settings menu opened to start audio, makes the loops play makes a little each frame, and stands the motion clock. */
async function soundReady(page: Page): Promise<void> {
  await startSound(page);
  await page.locator("#settings-toggle").click();
  expect(await page.evaluate(() => window.cityCouncil.sound.makeLoops())).toBe(true);
  await page.evaluate(() => window.cityCouncil.freezeClock());
}

test("a bus is heard while one is in view, hisses as it pulls up at a stop, and is silent without one (M6-20)", async ({ page }, testInfo) => {
  await openCity(page, serialize(busTown()), { query: "webgl&heldclock&preset=low", name: "Bus sounds" });
  await soundReady(page);
  const [x, z] = [BUS_TOWN.x[1], BUS_TOWN.z[1]];
  await lookAt(page, x, z, 330);
  await settle(page);
  // Paused, the buses stand still and make no sound.
  await expect.poll(async () => (await ambience(page)).buses.buses).toBeGreaterThan(0);
  expect((await ambience(page)).buses).toMatchObject({ playing: false, level: 0, hisses: 0 });

  await setSpeed(page, 1);
  await expect.poll(async () => (await ambience(page)).buses.playing).toBe(true);
  const r = await ambience(page);
  expect(r.buses.level).toBeGreaterThan(0);
  expect(Math.abs(r.buses.pan)).toBeLessThanOrEqual(1);
  await attach(page, testInfo, `street life 1 buses, level ${r.buses.level.toFixed(2)} from ${r.buses.buses}`);
  // Driven half a second a poll, one of them soon pulls up at a stop in view.
  await expect
    .poll(
      async () => {
        await page.evaluate(() => window.cityCouncil.driveCars(0.5));
        await frames(page, 2);
        return (await ambience(page)).buses.hisses;
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThan(0);
  expect((await ambience(page)).buses.last).toBe("played");
  keepEvidence("bus-readings.json", await ambience(page));

  // In the district band the buses are bars, and not heard; nor are they off over empty ground.
  await lookAt(page, x, z, 900);
  await expect.poll(async () => (await ambience(page)).buses).toMatchObject({ playing: false, level: 0, buses: 0 });
  await lookAt(page, x, z + 1500, 150);
  await expect.poll(async () => (await ambience(page)).buses).toMatchObject({ playing: false, level: 0, buses: 0 });
});

test("street life is heard where people walk, and not over empty ground or higher up (M6-20)", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  // People are placed over many frames, and none has to be drawn to be heard (walkers.spec.ts).
  await page.setViewportSize({ width: 320, height: 180 });
  await openCity(page, serialize(walkersTown()), { query: "webgl&heldclock&preset=high", name: "Street life" });
  await soundReady(page);
  await holdDrawing(page, true);
  await lookAt(page, SHOP_STREET.x, SHOP_STREET.z, 200);
  await settle(page);
  await expect.poll(() => page.evaluate(() => window.cityCouncil.walkers().filled), { timeout: 60_000 }).toBe(true);
  await setSpeed(page, 1);
  await expect.poll(async () => (await ambience(page)).street.playing).toBe(true);
  const r = await ambience(page);
  expect(r.street.people).toBeGreaterThan(0);
  expect(r.street.level).toBeGreaterThan(0);
  await testInfo.attach("street life", { body: JSON.stringify(r, null, 2), contentType: "application/json" });
  keepEvidence("street-life-readings.json", r);

  await lookAt(page, SHOP_STREET.x, SHOP_STREET.z, 900);
  await expect.poll(async () => (await ambience(page)).street).toMatchObject({ playing: false, level: 0, people: 0 });
  await lookAt(page, SHOP_STREET.x, SHOP_STREET.z + 2000, 150);
  await expect.poll(async () => (await ambience(page)).street).toMatchObject({ playing: false, level: 0, people: 0 });
});
