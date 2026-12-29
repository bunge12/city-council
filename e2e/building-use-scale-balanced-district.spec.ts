import { test } from "@playwright/test";
import { MEASURE_VIEWPORT } from "./building-lod-helpers";
import { buildingUseScale } from "./building-use-scale";

// The scale town with a tenth of its buildings abandoned, in the district band at Balanced: see building-use-scale.ts.

test.use({ viewport: MEASURE_VIEWPORT });

test("frame time and draw calls in the district band with a tenth abandoned, at balanced", async ({ page }, testInfo) => {
  await buildingUseScale(page, testInfo, "balanced", "district");
});
