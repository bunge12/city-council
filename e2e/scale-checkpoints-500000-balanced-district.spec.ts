import { test } from "@playwright/test";
import { WAIT_VIEWPORT } from "./building-lod-helpers";
import { scaleCheckpointsAt } from "./scale-checkpoints";

// The scale checkpoints' district band at Balanced on the city of 500,000 residents: see scale-checkpoints.ts.

test.use({ viewport: WAIT_VIEWPORT });

test("the scale checkpoints' district band at Balanced on the city of 500,000 residents", async ({ page }, testInfo) => {
  await scaleCheckpointsAt(page, testInfo, 500000, "balanced", "district");
});
