import { expect, type Page, type TestInfo } from "@playwright/test";
import { bandPoses, checkBands, fullSize, measureBands, poseAndSettle, writeReport, bandFigures, type BandName, type BandReport } from "./building-lod-helpers";
import { frameTime } from "./measure";
import { openCity, settle, overlayButton } from "./helpers";
import { moneyScaleCityFile, scaleBaseGrids } from "./scale-city-files";
import { SCALE_SEED, generateTerrain, type ScaleCityResidents } from "../packages/sim/src/index";

// M3-22: the scale checkpoints in the browser, on each scale city of M3-20
// (50,000, 200,000 and 500,000 residents). Per city: the time to open its
// file, the worker's time per tick at 4x as the page reads it from each
// delta, three saves from the page, and frame time, draw calls and the
// tab's memory in each zoom band at Low and at Balanced. Since M4-20 each
// city has money in it (`moneyScaleCityFile`: a treasury, tax rates off
// their defaults, City Hall and a loan), and the spec also times the
// budget overlay's figures and the budget panel's opening. The figures go
// to test-results/scale-checkpoints-<residents>.json for the pull request
// and the PRD's "M3 exit numbers" and "M4 exit numbers". The sim's side of
// the checkpoints (each system, a BulldozeBuilding at its cap, the travel
// rebuild after a road, a day's deltas and an autosave's parts) is in the
// client's scale-cities.bench.ts.
//
// Since M5-23 it also times the traffic once the worker's 4x run has landed
// some: the overlay's colours as the page writes them on a landing, its
// first and later showing, the segment breakdown the traffic panel asks the
// worker for on the busiest road, and the cars and frame time at street
// level, at Balanced, with the city running at 1x. Since M5.7-03 it also
// times the bottleneck list drawn up for each period.
//
// Each city has a spec file of its own, scale-checkpoints-<residents>.spec.ts,
// which declares its test and calls scaleCheckpoints. The three take about
// the same time, 8 minutes each on an AMD EPYC 7763, so one file for all
// three grew past the perf limit's share, and a file each lets CI deal them
// to different runners (issue #494). The test is declared in the spec file
// so that its seconds land under that file's name in e2e/projects.json.
//
// M5.5's look made Balanced frames three to six times dearer in software, and
// one city's file grew to 25 minutes on an AMD EPYC 7763, past the perf
// limit's share again (issue #739). So the frame time in each band at
// Balanced got a file of its own, which opens the city again. On the
// development container the Balanced bands were about half of a city's time,
// and everything else, the street shot at Balanced in the traffic figures
// included, the other half.
//
// The M5.5 close-out (M5.5-18, #671) measures High the same way, and both
// write each band's passes, full-screen passes and render target memory
// beside its draw calls and triangles, and the time from the first frame at
// Low to the preset's switch.
//
// A Balanced or High file of all three bands grew to 21 minutes on CI, past
// the perf limit's share again (issue #804): 30 frames of a band at
// Balanced take 70 s on the development container and three minutes on a
// slow runner. So each band at each preset has a file of its own,
// scale-checkpoints-<residents>-<preset>-<band>.spec.ts, which opens the
// city, switches the preset, measures its band alone (the city band after
// settling the other two, as the 500 MB budget is held after the whole
// tour), and writes
// test-results/scale-checkpoints-<residents>-<preset>-<band>.json.
//
// In the perf project: CI runners have no GPU and draw in software, so the
// figures are the runner's and only a gross regression fails. checkBands
// holds the tab to the PRD's 500 MB.

interface SystemTiming {
  system: string;
  ms: number;
}
declare const window: {
  cityCouncil: {
    mirror: {
      state: { tick: number; traffic: { from: number; volume: Float64Array } } | null;
      stats: { timings: readonly SystemTiming[] };
      segmentTrips(segment: number, period: number): Promise<{ result: { ok: boolean } }>;
      bottlenecks(period: number): readonly unknown[];
    };
    view: Promise<{ renderer: unknown; trafficShown(): boolean; setPreset(preset: string): Promise<void> }>;
    cars(): { target: number; cars: readonly unknown[] };
    sendCommand(type: string, payload: unknown): { ok: boolean };
    saveNow(): Promise<{ lastSave: { tick: number } | null; saveError: string | null }>;
  };
};
interface PageElement {
  click(): void;
  getBoundingClientRect(): unknown;
}
declare const document: { body: { dataset: Record<string, string | undefined> }; querySelector(selector: string): PageElement | null };
declare const performance: { now(): number };
declare function requestAnimationFrame(callback: () => void): number;

/** How long the page may take to open one city: it stops a hang and holds no speed. */
const OPEN_TIMEOUT_MS = 900_000;
/** How long the worker's ticks are sampled at 4x. */
const SAMPLE_MS = 20_000;

let poses: ReturnType<typeof bandPoses> | null = null;
/**
 * The band poses, over the middle grid of the M1 scale city every scale city is built on, from the build the
 * city files were made from: building it a second time for its grids took 23 s on the development container.
 */
function scalePoses(): ReturnType<typeof bandPoses> {
  return (poses ??= bandPoses(generateTerrain(SCALE_SEED), scaleBaseGrids()));
}

/** Opens the scale city of `residents` at Low and waits for it to settle, in ms from the start of the opening until the page has it. */
async function openScaleCity(page: Page, residents: ScaleCityResidents, bytes: Uint8Array): Promise<number> {
  const t0 = Date.now();
  await openCity(page, bytes, { query: "webgl&preset=low", name: `Scale ${residents}`, timeout: OPEN_TIMEOUT_MS, presetSettled: true });
  const openMs = Date.now() - t0;
  await settle(page, { timeout: 300_000 });
  return openMs;
}

/** The scale checkpoints on the scale city of `residents` but its Balanced bands, with the page at `WAIT_VIEWPORT`. */
export async function scaleCheckpoints(page: Page, testInfo: TestInfo, residents: ScaleCityResidents): Promise<void> {
  const label = residents.toLocaleString("en");
  const { bytes, totals, economy } = moneyScaleCityFile(residents);
  const bands = scalePoses();
  const openMs = await openScaleCity(page, residents, bytes);

  // The worker's step time at 4x: each delta carries the per-system times
  // of the last step before it, and the page reads it once a frame, so
  // this samples about one step in two or three, and leaves out the work
  // of building the delta. The sim's bench times every tick in full.
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 4 }))).toEqual({ ok: true });
  await expect(page.locator("#sim-speed")).toHaveText("4x");
  const worker = await page.evaluate(async (ms) => {
    const samples: number[] = [];
    const bySystem: Record<string, number> = {};
    let lastTick = window.cityCouncil.mirror.state?.tick ?? 0;
    const firstTick = lastTick;
    const end = performance.now() + ms;
    await new Promise<void>((resolve) => {
      const look = () => {
        const tick = window.cityCouncil.mirror.state?.tick ?? 0;
        if (tick !== lastTick) {
          lastTick = tick;
          const timings = window.cityCouncil.mirror.stats.timings;
          samples.push(timings.reduce((n, t) => n + t.ms, 0));
          for (const t of timings) bySystem[t.system] = Math.max(bySystem[t.system] ?? 0, t.ms);
        }
        if (performance.now() < end) requestAnimationFrame(look);
        else resolve();
      };
      requestAnimationFrame(look);
    });
    const mean = samples.reduce((a, b) => a + b, 0) / Math.max(1, samples.length);
    return { ticks: lastTick - firstTick, samples: samples.length, meanMs: Math.round(mean * 100) / 100, worstMs: Math.round(Math.max(0, ...samples) * 100) / 100, worstBySystem: bySystem };
  }, SAMPLE_MS);
  expect(worker.ticks).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
  await expect(page.locator("#sim-speed")).toHaveText("paused");

  // A save from the page, the snapshot in the worker and the write to IndexedDB together. The first compiles the code.
  await fullSize(page);
  const saveMs: number[] = [];
  for (let i = 0; i < 3; i++) {
    saveMs.push(
      await page.evaluate(async () => {
        const s0 = performance.now();
        const status = await window.cityCouncil.saveNow();
        if (status.saveError || !status.lastSave) throw new Error(status.saveError ?? "not saved");
        return Math.round(performance.now() - s0);
      }),
    );
  }

  // The budget overlay: its figures for every block, worked out on the page's main thread from the mirror (M4-18).
  await page.locator("#view").focus();
  const overlayMs: number[] = [];
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => {
      delete document.body.dataset["budgetMs"];
    });
    await page.keyboard.press("KeyN");
    await expect(page.locator("#overlay-budget")).toHaveAttribute("aria-pressed", "true");
    await page.waitForFunction(() => document.body.dataset["budgetMs"] !== undefined, null, { timeout: 120_000 });
    overlayMs.push(Number(await page.evaluate(() => document.body.dataset["budgetMs"])));
    await page.keyboard.press("KeyN");
    await expect(page.locator("#overlay-budget")).toHaveAttribute("aria-pressed", "false");
  }

  // The budget panel's opening, as budget-panel-scale.spec.ts times it on the 500,000 city: from the click on the
  // treasury until the panel is laid out, and until the next frame paints it, with drawing the city stopped meanwhile,
  // since in software WebGL one frame of the city is a task of its own, the map's cost and not the panel's.
  await page.evaluate(async () => {
    const view = await window.cityCouncil.view;
    const r = view.renderer as unknown as { render: (...args: unknown[]) => void; kept?: (...args: unknown[]) => void };
    r.kept = r.render;
    r.render = () => undefined;
  });
  const panelMs: { laidOut: number; painted: number }[] = [];
  for (let run = 0; run < 4; run++) {
    const t = await page.evaluate(async () => {
      const button = document.querySelector("#treasury");
      if (!button) throw new Error("no treasury");
      const t0 = performance.now();
      button.click();
      for (let i = 0; i < 10 && !document.querySelector("#budget-ledger"); i++) await Promise.resolve();
      if (!document.querySelector("#budget-ledger")) throw new Error("the panel did not draw");
      document.querySelector("#budget-panel")?.getBoundingClientRect();
      const laidOut = Math.round((performance.now() - t0) * 10) / 10;
      await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      const painted = Math.round((performance.now() - t0) * 10) / 10;
      button.click();
      return { laidOut, painted };
    });
    await expect(page.locator("#budget-panel")).toBeHidden();
    // The first is the page's first look at the panel's code.
    if (run > 0) panelMs.push(t);
  }
  await page.evaluate(async () => {
    const view = await window.cityCouncil.view;
    const r = view.renderer as unknown as { render: (...args: unknown[]) => void; kept?: (...args: unknown[]) => void };
    if (r.kept) r.render = r.kept;
  });

  const traffic = await trafficFigures(page, bands);

  const name = `scale city of ${label}`;
  const low: Record<string, BandReport> = await measureBands(page, testInfo, "low", bands, name);
  const report = { residents: totals.population, pops: totals.pops, buildings: totals.buildings, economy, fileBytes: bytes.byteLength, openMs, worker, saveMs, overlayMs, panelMs, traffic, low };
  await writeReport(testInfo, `M4-20 scale checkpoints, ${label} residents`, `scale-checkpoints-${residents}.json`, report);
  bandFigures(`scale-checkpoints-${residents}-low`, `scale city of ${label}, Low`, low);
  checkBands(low);
}

/**
 * Frame time, draw calls, triangles, passes, render target memory and the tab's memory in `band` at `preset` on
 * the scale city of `residents`, with the page at `WAIT_VIEWPORT`, and how long the preset took to switch on from
 * Low once the city's first frame was up (M5.5-18, #671): the shaders it compiles while the page keeps drawing at
 * Low, as a player who picks it in the settings waits for them.
 */
export async function scaleCheckpointsAt(page: Page, testInfo: TestInfo, residents: ScaleCityResidents, preset: "balanced" | "high", band: BandName): Promise<void> {
  const label = residents.toLocaleString("en");
  const name = preset === "high" ? "High" : "Balanced";
  // Before the poses, which take their grids from the build this makes.
  const { bytes } = moneyScaleCityFile(residents);
  const poses = scalePoses();
  const openMs = await openScaleCity(page, residents, bytes);
  const switchMs = await page.evaluate(async (p) => {
    const t0 = performance.now();
    await (await window.cityCouncil.view).setPreset(p);
    return Math.round(performance.now() - t0);
  }, preset);
  const measured: Record<string, BandReport> = await measureBands(page, testInfo, preset, poses, `scale city of ${label}`, band);
  const file = `scale-checkpoints-${residents}-${preset}-${band}`;
  await writeReport(testInfo, `M4-20 scale checkpoints, ${label} residents, at ${name}, ${band} band`, `${file}.json`, { openMs, switchMs, [preset]: measured });
  bandFigures(file, `scale city of ${label}, ${name}, ${band} band`, measured);
  checkBands(measured);
}

/**
 * The traffic's figures (M5-23), on a city whose 4x run has landed at least
 * one assignment: the colours as the page last wrote them, the overlay
 * shown twice, from the button's click until the frame after the view says
 * it shows, the busiest road's segment breakdown asked of the worker twice,
 * and the cars and frame time at street level at Balanced over a few
 * seconds of the city running at 1x. Leaves the city paused, at Low, with
 * the overlay off.
 */
async function trafficFigures(page: Page, bands: ReturnType<typeof bandPoses>) {
  await fullSize(page);
  const landedFrom = await page.evaluate(() => window.cityCouncil.mirror.state?.traffic.from ?? -1);
  expect(landedFrom, "no assignment landed in the 4x run").toBeGreaterThanOrEqual(0);
  const colourMs = Number(await page.evaluate(() => document.body.dataset["trafficColourMs"] ?? "NaN"));
  // What the overlay's average of the last few game days took to take in the landing before those colours (M5.7-02).
  const averageMs = Number(await page.evaluate(() => document.body.dataset["trafficAverageMs"] ?? "NaN"));
  const overlayShowMs: number[] = [];
  for (let run = 0; run < 2; run++) {
    overlayShowMs.push(
      await page.evaluate(async () => {
        const button = document.querySelector("#overlay-traffic");
        if (!button) throw new Error("no traffic overlay button");
        const view = await window.cityCouncil.view;
        const t0 = performance.now();
        button.click();
        while (!view.trafficShown()) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        return Math.round(performance.now() - t0);
      }),
    );
    await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "true");
    await (await overlayButton(page, "traffic")).click();
    await expect(page.locator("#overlay-traffic")).toHaveAttribute("aria-pressed", "false");
  }
  // The busiest segment in any period, and the breakdown of its morning peak, as the traffic panel asks for it.
  const breakdown = await page.evaluate(async () => {
    const volume = window.cityCouncil.mirror.state?.traffic.volume ?? new Float64Array(0);
    let busiest = 0;
    for (let i = 1; i < volume.length; i++) if ((volume[i] ?? 0) > (volume[busiest] ?? 0)) busiest = i;
    // By segment, period and direction: four periods, two directions.
    const segment = Math.floor(busiest / 8);
    const ms: number[] = [];
    for (let run = 0; run < 2; run++) {
      const t0 = performance.now();
      const answer = await window.cityCouncil.mirror.segmentTrips(segment, 0);
      if (!answer.result.ok) throw new Error("the breakdown was refused");
      ms.push(Math.round(performance.now() - t0));
    }
    return { segment, cars: Math.round(volume[busiest] ?? 0), ms };
  });
  // The bottleneck list (M5.7-03), drawn up for each period as its button does, three times: the page's own clock, on the main thread.
  const bottlenecks = await page.evaluate(() => {
    const out: { period: number; entries: number; ms: number[] }[] = [];
    for (let period = 0; period < 4; period++) {
      const ms: number[] = [];
      let entries = 0;
      for (let run = 0; run < 3; run++) {
        const t0 = performance.now();
        entries = window.cityCouncil.mirror.bottlenecks(period).length;
        ms.push(Math.round((performance.now() - t0) * 10) / 10);
      }
      out.push({ period, entries, ms });
    }
    return out;
  });
  // Street level, at Balanced, with the city running at 1x so the cars drive.
  const street = bands.find((b) => b.band === "street");
  if (!street) throw new Error("no street band");
  await page.evaluate(async () => (await window.cityCouncil.view).setPreset("balanced"));
  await poseAndSettle(page, street.position, street.target);
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 1 }))).toEqual({ ok: true });
  await expect.poll(() => page.evaluate(() => window.cityCouncil.cars().cars.length), { timeout: 60_000 }).toBeGreaterThan(0);
  const streetFrameMs = Math.round((await frameTime(page, 30)) * 10) / 10;
  const cars = await page.evaluate(() => {
    const c = window.cityCouncil.cars();
    return { shown: c.cars.length, target: c.target };
  });
  expect(await page.evaluate(() => window.cityCouncil.sendCommand("SetSpeed", { speed: 0 }))).toEqual({ ok: true });
  await page.evaluate(async () => (await window.cityCouncil.view).setPreset("low"));
  return { landedFrom, colourMs, averageMs, overlayShowMs, breakdown, bottlenecks, street: { cars, frameMs: streetFrameMs } };
}
