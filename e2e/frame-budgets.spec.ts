import { expect, test, type Page } from "@playwright/test";
import { attachCanvas, openTown, poseAndSettle, scaleCity, writeReport } from "./building-lod-helpers";
import { frames, settle } from "./helpers";
import { perfFigures } from "./measure";
import budgets from "../packages/client/src/render/frame-budgets.json" with { type: "json" };

// M5.5-04 (#657): what a frame asks of the GPU at each graphics preset, held
// to packages/client/src/render/frame-budgets.json. A frame time drawn in
// software says nothing about a GPU, so CI holds what every machine counts
// the same: render passes, full-screen passes and render target memory at
// each preset at 1080p, and draw calls and triangles in each zoom band at
// each preset, on the scale town. The GPU timer's reading is reported
// beside them and not held. Written to test-results/frame-budgets-report.json.

type Preset = "low" | "balanced" | "high";
const PRESETS: readonly Preset[] = ["low", "balanced", "high"];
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
    view: Promise<{ setPreset(preset: string): Promise<void>; frameFigures(): Promise<Figures>; pipeline(): { on: boolean } }>;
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

test("each preset's passes and render target memory at 1080p, and each band's draw calls and triangles, held to the frame budgets", async ({ page }, testInfo) => {
  const { bands } = scaleCity();
  await openTown(page);
  const report: Record<string, unknown> = { viewport: VIEWPORT_1080P };
  const measured: Record<Preset, Record<Band, Figures>> = { low: {} as Record<Band, Figures>, balanced: {} as Record<Band, Figures>, high: {} as Record<Band, Figures> };
  const gpu: Partial<Record<Preset, GpuTime | null>> = {};
  for (const preset of PRESETS) {
    await page.evaluate(async (p) => (await window.cityCouncil.view).setPreset(p), preset);
    await settle(page, { timeout: 300_000 });
    expect(await page.evaluate(async () => (await window.cityCouncil.view).pipeline().on)).toBe(preset !== "low");
    for (const band of BANDS) {
      const pose = bands.find((b) => b.band === band);
      if (!pose) throw new Error(`no ${band} band pose`);
      await poseAndSettle(page, pose.position, pose.target);
      expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe(band);
      measured[preset][band] = await figuresAt1080p(page);
      if (band === "district") {
        // The mean of the last 3 s of frames: on a slow software adapter some were drawn before the 1080p resize.
        gpu[preset] = await page.evaluate(() => window.cityCouncil.gpuTime());
        await attachCanvas(page, testInfo, `scale town, district band, ${preset}, 1080p`);
      }
    }
  }
  report["figures"] = measured;
  report["gpuTime"] = gpu;
  await writeReport(testInfo, "#657 frame budgets on the scale town at 1080p", "frame-budgets-report.json", report);

  const figures: Record<string, number | null> = {};
  for (const preset of PRESETS) {
    const district = measured[preset].district;
    figures[`${preset}: passes`] = district.passes;
    figures[`${preset}: full-screen passes`] = district.fullScreenPasses;
    figures[`${preset}: render targets (MB)`] = mb(district.renderTargetBytes);
    for (const band of BANDS) {
      figures[`${preset}, ${band}: draw calls`] = measured[preset][band].drawCalls;
      figures[`${preset}, ${band}: triangles (k)`] = measured[preset][band].triangles / 1000;
    }
    const time = gpu[preset];
    if (time?.state === "timing") {
      figures[`${preset}: GPU time over the last 3 s of frames, not held (ms)`] = time.frameMs;
      figures[`${preset}: GPU time in full-screen passes over the last 3 s, not held (ms)`] = time.pipelineMs;
    }
  }
  perfFigures("frame-budgets", "scale town at 1080p, WebGL 2", figures);

  // The budgets, after the report is written. Passes and memory are the same in every band; each is held in all three.
  for (const preset of PRESETS) {
    const budget = presetBudgets[preset];
    for (const band of BANDS) {
      const f = measured[preset][band];
      const where = `${preset} in the ${band} band`;
      expect.soft(f.passes, `${where}: passes`).toBeLessThanOrEqual(budget.passes);
      expect.soft(f.fullScreenPasses, `${where}: full-screen passes`).toBeLessThanOrEqual(budget.fullScreenPasses);
      expect.soft(mb(f.renderTargetBytes), `${where}: render target MB`).toBeLessThanOrEqual(budget.renderTargetMb);
      expect.soft(f.drawCalls, `${where}: draw calls`).toBeLessThanOrEqual(bandBudgets[band][preset].drawCalls);
      expect.soft(f.triangles, `${where}: triangles`).toBeLessThanOrEqual(bandBudgets[band][preset].triangles);
    }
  }
});
