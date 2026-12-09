import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { openCity } from "./helpers";
import { BACKENDS, drawScenes, LAB_PAGE, leftOut, OUT, query, writeFigures } from "./look-lab";
import { pausedFile } from "./look-lab-city";
import { scaleCityScene } from "./look-lab-scenes";
import { scaleCityFile } from "./scale-city-files";

// The look lab's 50,000 resident scale city, at every preset on WebGPU and on
// WebGL 2. e2e/look-lab.ts has the lab and its other spec files (#711).

test.use(LAB_PAGE);

for (const backend of BACKENDS) {
  test.describe(`on ${backend.name}`, () => {
    test(`the 50,000 resident city from the city band at every preset on ${backend.name}`, async ({ page }, testInfo) => {
      test.skip(leftOut("scale"), "LOOK_LAB_SCENES leaves the scale city out");
      test.setTimeout(15 * 60_000);
      mkdirSync(OUT, { recursive: true });
      // The file is saved running: saved again paused, so nothing grows while the page opens or between the pictures.
      const { bytes, state } = pausedFile(scaleCityFile(50_000).bytes);
      const scenes = [scaleCityScene(state)];
      const opened = await openCity(page, bytes, { query: query(backend, "low"), name: "Scale 50000", timeout: 300_000 });
      expect(opened).toBe(backend.name);
      await expect(page.locator("#sim-speed")).toHaveText("paused");
      const entries = await drawScenes(page, testInfo, backend.name, scenes);
      writeFigures(entries, scenes);
    });
  });
}
