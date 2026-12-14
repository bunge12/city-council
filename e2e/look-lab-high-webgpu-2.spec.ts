import { test } from "@playwright/test";
import { drawLabScene, LAB_PAGE, labBackend, labCitySceneShare, leftOut } from "./look-lab";

// The look lab's lab city at High on WebGPU, every other scene, from the second: one test
// for each scene (#711).
// e2e/look-lab.ts has the lab and the list of its spec files. Each backend of
// Balanced and High has a file of its own, and High's WebGPU scenes two, so
// perf.yml can deal them out to more than one runner (#782).

test.use(LAB_PAGE);

const backend = labBackend("webgpu");
test.describe(`on ${backend.name}`, () => {
  for (const name of labCitySceneShare(2, 2)) {
    test(`the lab city's ${name} at high on ${backend.name}`, async ({ page }, testInfo) => {
      test.skip(leftOut(name), "LOOK_LAB_SCENES leaves this scene out");
      // Stops a hang: a scene takes up to five minutes on WebGPU on a slow runner.
      test.setTimeout(15 * 60_000);
      await drawLabScene(page, testInfo, backend, "high", name);
    });
  }
});
