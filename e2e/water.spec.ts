import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { canvasShot, openCity, settle } from "./helpers";
import { BACKENDS, LAB_PAGE, NOISE_PIXELS, OUT, carsStand, differingPixels, query } from "./look-lab";
import { labCityFile } from "./look-lab-city";
import { labCityScenes, type Vec3 } from "./look-lab-scenes";

// M5.5-06 (#659): the water. The lab city's shore, its bridge over seed
// 2026's inlet, at the presets that draw the water material: Balanced and
// High, on WebGPU and on WebGL 2. Each preset draws the water the feature
// list says (Balanced's ripple, High's waves on WebGPU only) with the wakes
// round the bridge's piers, and the reflections only at High on WebGPU.
// With the clock frozen by the test switch (LOOK_LAB_STATE), two frames a
// second apart are the same picture; with the clock a second on, the water
// has moved. The clock is moved through the test hook, not by waiting, so
// what moves does not hang on the runner's speed. As in the look lab, the
// pictures wait for the view's cars to fill and hold, so a car that fills in
// late is not taken for the water moving (#843). In the evidence project,
// headed, as the look lab: a headless page's screenshots leave out a WebGPU
// canvas.

declare const window: {
  cityCouncil: {
    view: Promise<{
      water(): string | null;
      pipeline(): { reflections: boolean };
      scene: { getObjectByName(name: string): { visible: boolean; children: unknown[] } | undefined };
    }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void } }>;
    resetCars(): void;
    freezeClock(at?: number): void;
    motionClock(): { seconds: number; frozen: boolean } | null;
  };
};

declare const document: { body: { dataset: Record<string, string | undefined> } };

test.use(LAB_PAGE);

/** What the page draws of the water now. */
function drawn(page: Page): Promise<{ look: string | null; reflections: boolean; wakes: number; wakesShown: boolean }> {
  return page.evaluate(async () => {
    const view = await window.cityCouncil.view;
    const wakes = view.scene.getObjectByName("pier wakes");
    return { look: view.water(), reflections: view.pipeline().reflections, wakes: wakes?.children.length ?? 0, wakesShown: wakes?.visible ?? false };
  });
}

/** Two shots of the canvas `wait` real milliseconds apart, and the pixels they differ in. */
async function twoShots(page: Page, wait: number): Promise<{ first: Buffer; second: Buffer; differ: number }> {
  const first = await canvasShot(page);
  await page.waitForTimeout(wait);
  const second = await canvasShot(page);
  return { first, second, differ: first.equals(second) ? 0 : await differingPixels(page, first, second) };
}

function keep(testInfo: TestInfo, file: string, picture: Buffer): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${file}`, picture);
  return testInfo.attach(file, { path: `${OUT}/${file}`, contentType: "image/png" });
}

const CASES = [
  { preset: "balanced", look: { webgpu: "ripple", webgl2: "ripple" }, reflections: { webgpu: false, webgl2: false } },
  { preset: "high", look: { webgpu: "waves", webgl2: "ripple" }, reflections: { webgpu: true, webgl2: false } },
] as const;

for (const backend of BACKENDS) {
  test.describe(`on ${backend.name}`, () => {
    for (const c of CASES) {
      test(`the shore's water at ${c.preset} on ${backend.name} stands with the clock and moves with it`, async ({ page }, testInfo) => {
        // Stops a hang: on WebGPU in software the lab city opens and draws in a few minutes on a slow runner.
        test.setTimeout(15 * 60_000);
        const { bytes, state } = labCityFile();
        const shore = labCityScenes(state).find((s) => s.name === "shore")?.cameras[0];
        if (!shore) throw new Error("the lab city has no shore camera");
        const opened = await openCity(page, bytes, { query: query(backend, c.preset), name: "Water", timeout: 180_000 });
        expect(opened).toBe(backend.name);
        await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true", null, { timeout: 300_000 });
        await page.evaluate(
          async ([p, t]) => {
            (await window.cityCouncil.camera).rig.setPose(p, t);
            window.cityCouncil.resetCars();
          },
          [shore.position, shore.target] as const,
        );
        await settle(page);
        await carsStand(page);
        await settle(page);

        const now = await drawn(page);
        expect(now.look, "the water the feature list gives this preset").toBe(c.look[backend.name]);
        expect(now.reflections, "reflections only at High on WebGPU").toBe(c.reflections[backend.name]);
        expect(now.wakes, "a wake round the bridge's piers in the water").toBeGreaterThan(0);
        expect(now.wakesShown).toBe(true);

        // Frozen: two frames a second apart are the same picture.
        expect(await page.evaluate(() => window.cityCouncil.motionClock())).toEqual({ seconds: 0, frozen: true });
        const still = await twoShots(page, 1000);
        await keep(testInfo, `water-still-${c.preset}-${backend.name}.png`, still.first);
        expect(still.differ, "the frozen water a second later").toBeLessThanOrEqual(NOISE_PIXELS[backend.name] ?? 0);

        // A second on, still frozen: the water has moved, and stands again.
        await page.evaluate(() => window.cityCouncil.freezeClock(1));
        await settle(page);
        const moved = await twoShots(page, 1000);
        await keep(testInfo, `water-moved-${c.preset}-${backend.name}.png`, moved.first);
        expect(moved.differ, "the water a second on stands too").toBeLessThanOrEqual(NOISE_PIXELS[backend.name] ?? 0);
        const across = await differingPixels(page, still.first, moved.first);
        console.log(`water: ${c.preset} on ${backend.name}, ${across} pixels moved in a second of the clock`);
        expect(across, "the water a second on is not the water before").toBeGreaterThan(5 * (NOISE_PIXELS[backend.name] ?? 0) + 500);
      });
    }
  });
}
