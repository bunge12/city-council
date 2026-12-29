import { test } from "@playwright/test";
import { MEASURE_VIEWPORT, attachCanvas, writeReport } from "./building-lod-helpers";
import { perfFigures } from "./measure";
import { checkWorkloads, openDistrict, overlay, workload } from "./district-band";

// Issue #165: the district band's workload on the scale town near the top of
// the band, at 2,700 m, at Low with the zoning overlay off and on: see
// district-band.ts. Written to test-results/district-band-top-report.json.

test.use({ viewport: MEASURE_VIEWPORT });

test("the district band's workload by layer at 2,700 m, held to the Low reference class's budget", async ({ page }, testInfo) => {
  const report = await openDistrict(page, true);
  const high = await workload(page, true);
  report["high"] = high;
  await attachCanvas(page, testInfo, "scale town, top of the district band, low");
  await overlay(page, true);
  const highOverlay = await workload(page, false);
  report["highOverlay"] = highOverlay;

  await writeReport(testInfo, "#165 district band workload on the scale town, top of the band", "district-band-top-report.json", report);
  perfFigures("district-band-top", `scale town, top of the district band, ${String(report["backend"])}`, {
    "2,700 m, Low (ms)": high.frameMs,
    "2,700 m, Low, draw calls": high.drawCalls,
    "2,700 m, Low, triangles (k)": high.triangles / 1000,
    "2,700 m, Low with overlay, draw calls": highOverlay.drawCalls,
    "2,700 m, Low with overlay, triangles (k)": highOverlay.triangles / 1000,
  });
  checkWorkloads([high], [high, highOverlay]);
});
