import { test } from "@playwright/test";
import { MEASURE_VIEWPORT, attachCanvas, writeReport } from "./building-lod-helpers";
import { settle } from "./helpers";
import { perfFigures } from "./measure";
import { openDistrict, workload } from "./district-band";

// Issue #165: the district band's workload on the scale town at 1,300 m at
// Balanced, whose shadow pass draws the casters a second time, with no
// layer split: see district-band.ts. Written to
// test-results/district-band-balanced-report.json. Not held to a budget:
// the Low reference class's is for Low.

declare const window: { cityCouncil: { view: Promise<{ setPreset(preset: string): Promise<void> }> } };

test.use({ viewport: MEASURE_VIEWPORT });

test("the district band's workload at 1,300 m at Balanced", async ({ page }, testInfo) => {
  const report = await openDistrict(page, false);
  await page.evaluate(async () => (await window.cityCouncil.view).setPreset("balanced"));
  await settle(page, { timeout: 300_000 });
  const balanced = await workload(page, false);
  report["balanced"] = balanced;
  await attachCanvas(page, testInfo, "scale town, district band, balanced");

  await writeReport(testInfo, "#165 district band workload on the scale town, at Balanced", "district-band-balanced-report.json", report);
  perfFigures("district-band-balanced", `scale town, district band, Balanced, ${String(report["backend"])}`, {
    "1,300 m, Balanced (ms)": balanced.frameMs,
    "1,300 m, Balanced, draw calls": balanced.drawCalls,
    "1,300 m, Balanced, triangles (k)": balanced.triangles / 1000,
  });
});
