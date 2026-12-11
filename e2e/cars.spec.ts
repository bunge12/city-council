import { test } from "@playwright/test";
import { carsTown } from "./cars-town";
import { carsWalk } from "./cars-steps";

// Issue M5-19 (#483): cars on screen. The steps are in cars-steps.ts, which
// the M5 close-out's walkthrough (#487) runs as its step 12. Here they run in
// two tests, each with its own city: as one, the walk ran past its time limit
// on the slowest runners (#737).

test("cars drive the assigned routes at street level, more on the busier road, and wait at the lights", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await carsWalk(page, testInfo, carsTown(), undefined, undefined, "roads");
});

test("a clicked car shows its pop, its route and its trip's ends, and can be followed to its workplace", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await carsWalk(page, testInfo, carsTown(), undefined, undefined, "clicks");
});
