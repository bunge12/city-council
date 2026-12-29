import { test } from "@playwright/test";
import { MEASURE_VIEWPORT, bandFigures, checkBands, measureBands, openTown, writeReport } from "./building-lod-helpers";

// Issue M2-13: building-lod-scale.spec.ts at the Balanced preset, with
// shadows, in the street band. A file of its own so CI deals it to another
// runner (issue #217), and one per band since the three bands in one file
// grew past the perf limit's share (issue #804). Written to
// test-results/building-lod-report-balanced-street.json.

declare const window: { cityCouncil: { renderStatus(): { backend: string } | null } };

test.use({ viewport: MEASURE_VIEWPORT });

test("frame time, draw calls and memory in the street band, at Balanced", async ({ page }, testInfo) => {
  await openTown(page);
  const backend = (await page.evaluate(() => window.cityCouncil.renderStatus()))?.backend ?? "none";
  const balanced = await measureBands(page, testInfo, "balanced", undefined, undefined, "street");
  await writeReport(testInfo, "M2-13 scale city with buildings, at Balanced, street band", "building-lod-report-balanced-street.json", { backend, balanced });
  bandFigures("building-lod-balanced-street", `scale town, Balanced, street band, ${backend}`, balanced);
  checkBands(balanced);
});
