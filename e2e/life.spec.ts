import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { canvasShot, openCity, settle } from "./helpers";
import { BACKENDS, LAB_PAGE, NOISE_PIXELS, OUT, carsStand, differingPixels, query, walkersStand } from "./look-lab";
import { labCityFile } from "./look-lab-city";
import { labCityScenes, type Vec3 } from "./look-lab-scenes";

// M5.5-15 (#668): life in the scene. The lab city's houses street and its
// factory yard at Balanced, which draws drifting clouds and their shadows
// and smoke from the factories' stacks, and at High, which sways the trees
// too. With the clock frozen by the test switch (LOOK_LAB_STATE), two frames
// a second apart are the same picture; with the clock moved on through the
// test hook, the street has moved. The clock is moved by the hook, not by
// waiting, so what moves does not hang on the runner's speed. As in the
// look lab, the pictures wait for the view's cars to fill from the seed and
// hold: a car that filled in after `settle` was the one thing that moved
// between the two frozen pictures (#843). Low draws
// none of it: the feature list's test holds that (packages/client/test/life.test.ts).
// In the evidence project, headed, as the look lab: a headless page's
// screenshots leave out a WebGPU canvas.

declare const window: {
  cityCouncil: {
    view: Promise<{ smoke(): { sources: number; puffs: number } | null }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void } }>;
    resetCars(): void;
    freezeClock(at?: number): void;
    motionClock(): { seconds: number; frozen: boolean } | null;
  };
};

declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use(LAB_PAGE);

/** Seconds of the clock between the two pictures: clouds drift slowly, so a second would move them a pixel or two. */
const MOVED = 20;

async function twoShots(page: Page, wait: number): Promise<{ first: Buffer; differ: number }> {
  const first = await canvasShot(page);
  await page.waitForTimeout(wait);
  const second = await canvasShot(page);
  return { first, differ: first.equals(second) ? 0 : await differingPixels(page, first, second) };
}

function keep(testInfo: TestInfo, file: string, picture: Buffer): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${file}`, picture);
  return testInfo.attach(file, { path: `${OUT}/${file}`, contentType: "image/png" });
}

const PRESETS = ["balanced", "high"] as const;

for (const backend of BACKENDS) {
  test.describe(`on ${backend.name}`, () => {
    for (const preset of PRESETS) {
      // One test a scene: each opens the lab city and draws four pictures in software, and both in one test took
      // close to its limit on a mid-speed runner and past it on the slowest (#958's follow-up).
      for (const name of ["houses", "factories"] as const) {
        test(`the ${name} at ${preset} on ${backend.name} stand with the clock and move with it`, async ({ page }, testInfo) => {
          // Stops a hang: on WebGPU in software the lab city opens and draws in a few minutes on a slow runner.
          test.setTimeout(15 * 60_000);
          const noise = NOISE_PIXELS[backend.name] ?? 0;
          const { bytes, state } = labCityFile();
          const shot = labCityScenes(state).find((s) => s.name === name)?.cameras[0];
          if (!shot) throw new Error(`the lab city has no ${name} camera`);
          const opened = await openCity(page, bytes, { query: query(backend, preset), name: "Life", timeout: 180_000 });
          expect(opened).toBe(backend.name);
          await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true", null, { timeout: 300_000 });

          await page.evaluate(() => window.cityCouncil.freezeClock(0));
          await page.evaluate(
            async ([p, t]) => {
              (await window.cityCouncil.camera).rig.setPose(p, t);
              // The cars of this view come from the seed.
              window.cityCouncil.resetCars();
            },
            [shot.position, shot.target] as const,
          );
          await settle(page);
          await carsStand(page);
          // And the people on the sidewalks, who come in over frames whatever the clock (#1130, #851).
          await walkersStand(page);
          await settle(page);
          if (name === "factories") {
            const smoke = await page.evaluate(async () => (await window.cityCouncil.view).smoke());
            expect(smoke?.sources ?? 0, "smoke from the factories' stacks").toBeGreaterThan(0);
            expect(smoke?.puffs ?? 0).toBeGreaterThan(0);
          }

          // Frozen: two frames a second apart are the same picture.
          expect(await page.evaluate(() => window.cityCouncil.motionClock())).toEqual({ seconds: 0, frozen: true });
          const still = await twoShots(page, 1000);
          await keep(testInfo, `life-${name}-still-${preset}-${backend.name}.png`, still.first);
          expect(still.differ, `the frozen ${name} a second later`).toBeLessThanOrEqual(noise);

          // The clock moved on, still frozen: the clouds, the smoke and at High the trees have moved, and stand again.
          await page.evaluate((s) => window.cityCouncil.freezeClock(s), MOVED);
          await settle(page);
          const moved = await twoShots(page, 1000);
          await keep(testInfo, `life-${name}-moved-${preset}-${backend.name}.png`, moved.first);
          expect(moved.differ, `the ${name} moved on stand too`).toBeLessThanOrEqual(noise);
          const across = await differingPixels(page, still.first, moved.first);
          console.log(`life: ${name} at ${preset} on ${backend.name}, ${across} pixels moved in ${MOVED} seconds of the clock`);
          expect(across, `the ${name} ${MOVED} seconds on are not the ${name} before`).toBeGreaterThan(5 * noise + 500);

          if (name === "factories") {
            // The underground view hides the factories, and their smoke with them (#1094).
            const smoke = () => page.evaluate(async () => (await window.cityCouncil.view).smoke());
            const above = await smoke();
            await page.keyboard.press("Digit6");
            await expect.poll(() => page.evaluate(() => document.body.dataset["underground"])).toBe("true");
            await settle(page);
            await keep(testInfo, `life-${name}-underground-${preset}-${backend.name}.png`, await canvasShot(page));
            expect(await smoke(), "no smoke in the underground view").toEqual({ sources: 0, puffs: 0 });
            await page.keyboard.press("Digit6");
            await expect.poll(() => page.evaluate(() => document.body.dataset["underground"])).not.toBe("true");
            expect(await smoke(), "the smoke back with the factories").toEqual(above);
          }
        });
      }
    }
  });
}
