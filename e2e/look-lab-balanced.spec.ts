import { test } from "@playwright/test";
import { BACKENDS, drawLabScene, LAB_PAGE, leftOut } from "./look-lab";
import { LAB_CITY_SCENE_NAMES } from "./look-lab-scenes";

// The look lab's lab city at Balanced, on WebGPU and on WebGL 2: one test for each
// scene (#711). e2e/look-lab.ts has the lab; look-lab-low, -balanced, -high and
// -scale are its spec files, so perf.yml can deal them out to its runners.

test.use(LAB_PAGE);

for (const backend of BACKENDS) {
  test.describe(`on ${backend.name}`, () => {
    for (const name of LAB_CITY_SCENE_NAMES) {
      test(`the lab city's ${name} at balanced on ${backend.name}`, async ({ page }, testInfo) => {
        test.skip(leftOut(name), "LOOK_LAB_SCENES leaves this scene out");
        // Stops a hang: a scene takes up to five minutes on WebGPU on a slow runner.
        test.setTimeout(15 * 60_000);
        await drawLabScene(page, testInfo, backend, "balanced", name);
      });
    }
  });
}
