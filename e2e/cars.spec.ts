import { test } from "@playwright/test";
import { carsTown } from "./cars-town";
import { carsWalk } from "./cars-steps";

// Issue M5-19 (#483): cars on screen. The steps are in cars-steps.ts, which
// the M5 close-out's walkthrough (#487) runs as its step 12.

test("cars drive the assigned routes at street level, and a clicked car shows its pop and can be followed", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await carsWalk(page, testInfo, carsTown());
});
