import { test } from "@playwright/test";
import { carsTown } from "./cars-town";
import { carsWalk } from "./cars-steps";

// Issue M5-19 (#483): cars on screen. The steps are in cars-steps.ts, which
// the M5 close-out's walkthrough (#487) runs as its step 12. Here they run in
// three tests, each with its own city: as one, the walk ran past its time limit
// on the slowest runners (#737), and so did the clicked car's four steps as one
// test, at 3.7 to 3.9 of its 4 minutes on an EPYC 7763 and over them on a slow
// 9V74 (#785). Nearly every action in them waits on frames drawn in software,
// which cost far more on the slower runners than on the development container.

test("cars drive the assigned routes at street level, more on the busier road, and wait at the lights", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await carsWalk(page, testInfo, carsTown(), undefined, undefined, "roads");
});

test("a clicked car shows its pop and its trip's ends, and its destination takes the camera there", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await carsWalk(page, testInfo, carsTown(), undefined, undefined, "clicks");
});

test("a clicked car shows its route, can be followed to its workplace, and paused the cars stand still", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await carsWalk(page, testInfo, carsTown(), undefined, undefined, "follow");
});
