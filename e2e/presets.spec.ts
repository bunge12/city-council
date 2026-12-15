import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { WAIT_VIEWPORT } from "./building-lod-helpers";
import { frames, openSettings, ready } from "./helpers";

// Issue M2-02: graphics presets. The first-run benchmark, which runs once
// per browser, and the settings that change the preset and keep the choice.
// The look lab draws each preset's light and shadows (presets-forest.spec.ts
// did until #750); which lighting each preset gets is
// packages/client/test/presets.test.ts. No preset changes the sim: lint
// keeps the render code that applies one from importing what writes state
// and from calling sendCommand (rule 8, issue #225), in place of a test of
// the state hash.
//
// playwright.config.ts starts every test with Low kept in the browser. The
// tests here that need a first visit clear it.

declare const window: {
  cityCouncil: { view: Promise<{ lighting(): { preset: string } }> };
  localStorage: { getItem(key: string): string | null };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };

const VIEWPORT = { width: 1280, height: 800 } as const;
test.use({ viewport: VIEWPORT });
// Page loads of the whole map, drawn in software on a CI runner.
test.setTimeout(240_000);

/**
 * Waits until the preset on screen is the one wanted and no benchmark runs,
 * with the page small (`WAIT_VIEWPORT`, issue #217), then puts it back at
 * full size. A switch to Balanced or High builds their shaders and then
 * draws frames, and the first visit's benchmark draws twenty more at
 * Balanced; in software a frame at full size takes a second or more, and by
 * #798 the first visit took 43 s on the development container and over two
 * minutes on an AMD EPYC 7763. Nothing here reads a pixel while it waits.
 *
 * The wait has no limit of its own: the test's stops one that hangs. It had
 * 120 s, half the test's, which the first visit ran past on the slow runner
 * with the test's own limit nowhere near.
 */
async function presetSettled(page: Page): Promise<void> {
  await page.setViewportSize(WAIT_VIEWPORT);
  try {
    await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true", null, { timeout: 0 });
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  await frames(page, 2);
}

/** Opens `url`, small from the start so the load and what follows it draw small, and waits for the preset to settle. */
async function openSettled(page: Page, url: string): Promise<void> {
  await page.setViewportSize(WAIT_VIEWPORT);
  await page.goto(url);
  await ready(page);
  await presetSettled(page);
}

async function lighting(page: Page): Promise<{ preset: string }> {
  return page.evaluate(async () => (await window.cityCouncil.view).lighting());
}

async function attach(testInfo: TestInfo, name: string, body: Buffer): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, body);
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test.describe("a browser with no preset kept", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the first visit runs the benchmark and shows its choice; the second does not run it", async ({ page }, testInfo) => {
    await openSettled(page, "/?webgl&debug");
    expect(await page.evaluate(() => document.body.dataset["benchmarkRan"])).toBe("true");
    const readout = page.locator("#render-preset");
    await expect(readout).toHaveText(/^(Low|Balanced|High) \(picked by the benchmark on this visit: [\d.]+ ms per draw on WebGL 2\)$/);
    const first = await readout.textContent();
    const picked = (await lighting(page)).preset;
    await expect(page.locator("#graphics-preset")).toHaveValue(picked);
    const kept = JSON.parse((await page.evaluate(() => window.localStorage.getItem("city-council:graphics"))) ?? "null") as {
      preset: string;
      source: string;
      benchmarkMs: number;
    };
    expect(kept).toMatchObject({ preset: picked, source: "benchmark" });
    console.log(`benchmark on this machine: ${first}`);
    await attach(testInfo, "debug panel after the benchmark", await page.screenshot());

    await page.setViewportSize(WAIT_VIEWPORT);
    await page.reload();
    await ready(page);
    await presetSettled(page);
    expect(await page.evaluate(() => document.body.dataset["benchmarkRan"])).toBe("false");
    expect((await lighting(page)).preset).toBe(picked);
    await expect(readout).toHaveText(new RegExp(`picked by the benchmark on an earlier visit: ${kept.benchmarkMs.toFixed(1).replace(".", "\\.")} ms per draw`));
  });

  test("the settings change the preset, and the choice is kept", async ({ page }) => {
    await openSettled(page, "/?webgl&preset=low&debug");
    expect(await page.evaluate(() => document.body.dataset["benchmarkRan"])).toBe("false");
    // The preset is in the settings menu under the top bar's Settings button (issue #332).
    await openSettings(page);
    await page.locator("#graphics-preset").selectOption("high");
    await presetSettled(page);
    expect((await lighting(page)).preset).toBe("high");
    await expect(page.locator("#render-preset")).toHaveText(/^High \(chosen in settings/);

    // Without ?preset= the kept choice applies, and the benchmark does not run.
    await openSettled(page, "/?webgl&debug");
    expect(await page.evaluate(() => document.body.dataset["benchmarkRan"])).toBe("false");
    expect((await lighting(page)).preset).toBe("high");
    await expect(page.locator("#graphics-preset")).toHaveValue("high");
  });
});
