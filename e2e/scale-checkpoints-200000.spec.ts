import { test } from "@playwright/test";
import { WAIT_VIEWPORT } from "./building-lod-helpers";
import { scaleCheckpoints } from "./scale-checkpoints";

// The scale checkpoints on the city of 200,000 residents: see scale-checkpoints.ts.

test.use({ viewport: WAIT_VIEWPORT });

test("the scale checkpoints on the city of 200,000 residents", async ({ page }, testInfo) => {
  await scaleCheckpoints(page, testInfo, 200000);
});
