import { expect, type Page, type TestInfo } from "@playwright/test";
import { WAIT_VIEWPORT, attachCanvas, crowd, openTown, poseAndSettle, scaleCity, townWithStops, writeReport } from "./building-lod-helpers";
import { frames, holdDrawing, settle } from "./helpers";
import { perfFigures } from "./measure";
import { BUS_COUNTS, CYCLIST_COUNTS, WALKER_COUNTS } from "../packages/client/src/render/config";
import budgets from "../packages/client/src/render/frame-budgets.json" with { type: "json" };

// M5.5-04 (#657): what a frame asks of the GPU at each graphics preset, held
// to packages/client/src/render/frame-budgets.json. A frame time drawn in
// software says nothing about a GPU, so CI holds what every machine counts
// the same: render passes, full-screen passes and render target memory at
// each preset at 1080p, and draw calls and triangles in each zoom band at
// each preset, on the scale town. The GPU timer's reading is reported
// beside them and not held. Written to
// test-results/frame-budgets-report-<preset>.json.
//
// Each preset has a spec file of its own, frame-budgets-<preset>.spec.ts,
// which opens the town and calls frameBudgetsAt: the three presets in one
// file grew to 20 minutes on CI, past the perf limit's share (issue #804),
// most of it settling and drawing at 1080p at Balanced and High.

export type Preset = "low" | "balanced" | "high";
const BANDS = ["street", "district", "city"] as const;
type Band = (typeof BANDS)[number];

/** 1080p, at a pixel ratio of one: render target memory and full-screen cost grow with pixels, not with the city. */
const VIEWPORT_1080P = { width: 1920, height: 1080 } as const;

interface Figures {
  passes: number;
  fullScreenPasses: number;
  renderTargetBytes: number;
  drawCalls: number;
  triangles: number;
}
type GpuTime = { state: "off"; reason: string } | { state: "timing"; frameMs: number | null; pipelineMs: number | null; frames: number };

declare const window: {
  cityCouncil: {
    view: Promise<{ setPreset(preset: string): Promise<void>; frameFigures(): Promise<Figures>; pipeline(): { on: boolean }; stopCounts(): { signs: number; shelters: number } }>;
    buses(): { waiting: number; drawn: { buses: number; bars: number } };
    walkers(): { filled: boolean; drawn: number };
    cyclists(): { filled: boolean; drawn: number };
    gpuTime(): GpuTime | null;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

interface PresetBudget {
  passes: number;
  fullScreenPasses: number;
  renderTargetMb: number;
}
interface BandBudget {
  drawCalls: number;
  triangles: number;
}
const presetBudgets = budgets.presets as unknown as Record<Preset, PresetBudget>;
const bandBudgets = budgets.bands as unknown as Record<Band, Record<Preset, BandBudget>>;

const mb = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;

/** The next frame's figures at 1080p, once the buildings around the pose are drawn at that size. */
async function figuresAt1080p(page: Page): Promise<Figures> {
  await page.setViewportSize(VIEWPORT_1080P);
  await frames(page, 3);
  await page.waitForFunction(() => document.body.dataset["buildingsSettled"] === "true", null, { timeout: 300_000 });
  return page.evaluate(async () => (await window.cityCouncil.view).frameFigures());
}

/** Opens the scale town and holds `preset`'s passes, full-screen passes and render target memory, and each band's draw calls and triangles, to the frame budgets. */
export async function frameBudgetsAt(page: Page, testInfo: TestInfo, preset: Preset): Promise<void> {
  const { bands } = scaleCity();
  // With the most bus stops a city holds, nearest the poses first (M6-05), and buses on every line through them (M6-14), and two bus stations (M6-24).
  const { bytes, stops, buses, buildings, count } = townWithStops();
  await openTown(page, bytes, count);
  // And as many people on the sidewalks (M6-15) and on bikes (M6-16) as the preset draws.
  await crowd(page, buildings);
  const measured = {} as Record<Band, Figures>;
  const drawnBuses = {} as Record<Band, { buses: number; bars: number }>;
  const drawnStops = {} as Record<Band, { signs: number; shelters: number }>;
  const drawnWalkers = {} as Record<Band, number>;
  const drawnCyclists = {} as Record<Band, number>;
  await page.evaluate(async (p) => (await window.cityCouncil.view).setPreset(p), preset);
  await settle(page, { timeout: 300_000 });
  expect(await page.evaluate(async () => (await window.cityCouncil.view).pipeline().on)).toBe(preset !== "low");
  let gpu: GpuTime | null = null;
  for (const band of BANDS) {
    const pose = bands.find((b) => b.band === band);
    if (!pose) throw new Error(`no ${band} band pose`);
    await poseAndSettle(page, pose.position, pose.target);
    expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe(band);
    await page.waitForFunction(() => window.cityCouncil.buses().waiting === 0, null, { timeout: 120_000 });
    if (band === "street" && preset !== "low") {
      // Small, as the rest of the wait is, and with no frame drawn: they come in a few a frame.
      await page.setViewportSize(WAIT_VIEWPORT);
      await holdDrawing(page, true);
      await page.waitForFunction(() => window.cityCouncil.walkers().filled && window.cityCouncil.cyclists().filled, null, { timeout: 120_000 });
      await holdDrawing(page, false);
    }
    measured[band] = await figuresAt1080p(page);
    drawnWalkers[band] = await page.evaluate(() => window.cityCouncil.walkers().drawn);
    drawnCyclists[band] = await page.evaluate(() => window.cityCouncil.cyclists().drawn);
    drawnBuses[band] = await page.evaluate(() => window.cityCouncil.buses().drawn);
    drawnStops[band] = await page.evaluate(async () => (await window.cityCouncil.view).stopCounts());
    if (band === "district") {
      // The mean of the last 3 s of frames: on a slow software adapter some were drawn before the 1080p resize.
      gpu = await page.evaluate(() => window.cityCouncil.gpuTime());
      await attachCanvas(page, testInfo, `scale town, district band, ${preset}, 1080p`);
    }
  }
  await writeReport(testInfo, `#657 frame budgets on the scale town at 1080p, ${preset}`, `frame-budgets-report-${preset}.json`, { viewport: VIEWPORT_1080P, preset, stops, drawnStops, buses, drawnBuses, drawnWalkers, drawnCyclists, figures: measured, gpuTime: gpu });

  const district = measured.district;
  const figures: Record<string, number | null> = {
    [`${preset}: passes`]: district.passes,
    [`${preset}: full-screen passes`]: district.fullScreenPasses,
    [`${preset}: render targets (MB)`]: mb(district.renderTargetBytes),
  };
  for (const band of BANDS) {
    figures[`${preset}, ${band}: draw calls`] = measured[band].drawCalls;
    figures[`${preset}, ${band}: triangles (k)`] = measured[band].triangles / 1000;
  }
  if (gpu?.state === "timing") {
    figures[`${preset}: GPU time over the last 3 s of frames, not held (ms)`] = gpu.frameMs;
    figures[`${preset}: GPU time in full-screen passes over the last 3 s, not held (ms)`] = gpu.pipelineMs;
  }
  perfFigures(`frame-budgets-${preset}`, `scale town at 1080p, ${preset}, WebGL 2`, figures);

  // Every stop is drawn in the two near bands, its shelter above Low.
  for (const band of ["street", "district"] as const) {
    expect(drawnStops[band].signs).toBeGreaterThanOrEqual(stops);
    expect(drawnStops[band].shelters).toBe(preset === "low" ? 0 : stops);
  }
  expect(drawnStops.city).toEqual({ signs: 0, shelters: 0 });

  // As many buses as the preset draws: every line through these poses has more near than that.
  expect(drawnBuses.street.buses).toBe(BUS_COUNTS[preset].street);
  expect(drawnBuses.district.bars).toBe(BUS_COUNTS[preset].district);
  expect(drawnBuses.city).toEqual({ buses: 0, bars: 0 });
  // Paused, so everyone stays: the preset's cap in the street band, and no one above it.
  expect(drawnWalkers).toEqual({ street: WALKER_COUNTS[preset].most, district: 0, city: 0 });
  expect(drawnCyclists).toEqual({ street: CYCLIST_COUNTS[preset].most, district: 0, city: 0 });

  // The budgets, after the report is written. Passes and memory are the same in every band; each is held in all three.
  const budget = presetBudgets[preset];
  for (const band of BANDS) {
    const f = measured[band];
    const where = `${preset} in the ${band} band`;
    expect.soft(f.passes, `${where}: passes`).toBeLessThanOrEqual(budget.passes);
    expect.soft(f.fullScreenPasses, `${where}: full-screen passes`).toBeLessThanOrEqual(budget.fullScreenPasses);
    expect.soft(mb(f.renderTargetBytes), `${where}: render target MB`).toBeLessThanOrEqual(budget.renderTargetMb);
    expect.soft(f.drawCalls, `${where}: draw calls`).toBeLessThanOrEqual(bandBudgets[band][preset].drawCalls);
    expect.soft(f.triangles, `${where}: triangles`).toBeLessThanOrEqual(bandBudgets[band][preset].triangles);
  }
}
