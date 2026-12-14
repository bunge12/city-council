import { test } from "@playwright/test";
import { drawLabScene, LAB_PAGE, labBackend, leftOut } from "./look-lab";
import { LAB_CITY_SCENE_NAMES } from "./look-lab-scenes";

// The look lab's lab city at Balanced on WebGL 2: one test for each scene (#711).
// e2e/look-lab.ts has the lab and the list of its spec files. Each backend of
// Balanced and High has a file of its own, and High's WebGPU scenes two, so
// perf.yml can deal them out to more than one runner (#782).

test.use(LAB_PAGE);

const backend = labBackend("webgl2");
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
