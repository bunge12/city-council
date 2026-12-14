import { test } from "@playwright/test";
import { drawLabScene, LAB_PAGE, labBackend, labCitySceneShare, leftOut } from "./look-lab";

// The look lab's lab city at Balanced on WebGPU, every other scene, from the second: one test
// for each scene (#711).
// e2e/look-lab.ts has the lab and the list of its spec files. Balanced and
// High have a file for WebGL 2 and two for WebGPU, so perf.yml can deal them
// out to more than one runner (#782).

test.use(LAB_PAGE);

const backend = labBackend("webgpu");
test.describe(`on ${backend.name}`, () => {
  for (const name of labCitySceneShare(2, 2)) {
    test(`the lab city's ${name} at balanced on ${backend.name}`, async ({ page }, testInfo) => {
      test.skip(leftOut(name), "LOOK_LAB_SCENES leaves this scene out");
      // Stops a hang. A camera takes up to six minutes on WebGPU at Balanced
      // and High since the look of 14 December 2026, and a scene has up to
      // three, so 15 minutes stopped the mixed scene at High while it drew (#782).
      test.setTimeout(25 * 60_000);
      await drawLabScene(page, testInfo, backend, "balanced", name);
    });
  }
});
