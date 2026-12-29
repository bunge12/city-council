import { test } from "@playwright/test";
import { MEASURE_VIEWPORT, attachCanvas, writeReport } from "./building-lod-helpers";
import { perfFigures } from "./measure";
import { checkWorkloads, openDistrict, overlay, workload } from "./district-band";

// Issue #165: the district band's workload on the scale town at 1,300 m, at
// Low with the zoning overlay off and on: see district-band.ts. Written to
// test-results/district-band-report.json.

test.use({ viewport: MEASURE_VIEWPORT });

test("the district band's workload by layer at 1,300 m at Low, held to the Low reference class's budget", async ({ page }, testInfo) => {
  const report = await openDistrict(page, false);

  const low = await workload(page, true);
  report["low"] = low;
  await attachCanvas(page, testInfo, "scale town, district band, low");
  await overlay(page, true);
  const lowOverlay = await workload(page, true);
  report["lowOverlay"] = lowOverlay;
  await attachCanvas(page, testInfo, "scale town, district band, low, zoning overlay");

  await writeReport(testInfo, "#165 district band workload on the scale town", "district-band-report.json", report);
  perfFigures("district-band", `scale town, district band, ${String(report["backend"])}`, {
    "1,300 m, Low (ms)": low.frameMs,
    "1,300 m, Low, draw calls": low.drawCalls,
    "1,300 m, Low, triangles (k)": low.triangles / 1000,
    "1,300 m, Low with overlay, draw calls": lowOverlay.drawCalls,
    "1,300 m, Low with overlay, triangles (k)": lowOverlay.triangles / 1000,
  });
  checkWorkloads([low, lowOverlay], [low, lowOverlay]);
});
