import { expect, test, type Page } from "@playwright/test";
import { createState } from "../packages/sim/src/index";
import { cityReady, openCity, openPage } from "./helpers";

// Issues #327 and #1012: every city opens behind a loading screen with a progress bar.
// The screen is in the page before any script runs, and comes down once the
// start view is drawn at the player's preset with nothing left to build. The
// scale cities' screen is timed in scale-cities-load.spec.ts.

interface LoadingReport {
  stages: { stage: string; at: number }[];
  doneAt: number | null;
}
/** What was on the page at one animation frame. */
interface Sample {
  up: boolean;
  preset: string | undefined;
  settled: string | undefined;
  tick: string | null | undefined;
}
interface Element {
  textContent: string | null;
  dataset: Record<string, string | undefined>;
  inert: boolean;
}
declare const window: { samples: Sample[]; cityCouncil: { loading(): LoadingReport; renderStatus(): { readyMs: number } | null } };
declare const document: { body: Element | null; querySelector(selector: string): Element | null };
declare function requestAnimationFrame(callback: () => void): number;

const NEW_CITY_STAGES = ["start", "terrain", "roads", "cells", "buildings", "travel", "openings", "map", "view", "graphics", "detail"];
const EVERY_STAGE = ["start", "reading", ...NEW_CITY_STAGES.slice(1)].join(",");

/** Notes what is on the page at every animation frame, from before its first script runs. */
async function sampleFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.samples = [];
    const look = () => {
      // Once the page's own markup is in: the screen is the last thing in it before the script.
      if (document.body && document.querySelector("#ui")) {
        window.samples.push({
          up: document.querySelector(".loading") !== null,
          preset: document.body.dataset["preset"],
          settled: document.querySelector("#view")?.dataset["renderSettled"],
          tick: document.querySelector("#sim-tick")?.textContent,
        });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

/** Checks the screen was up in every frame until one came with `preset` on and nothing left to build, and never came back. */
async function expectOneReveal(page: Page, preset: string): Promise<void> {
  const samples = await page.evaluate(() => window.samples);
  const revealed = samples.findIndex((s) => !s.up);
  expect(revealed).toBeGreaterThan(0);
  expect(samples.slice(revealed).some((s) => s.up)).toBe(false);
  expect(samples[revealed]).toMatchObject({ preset, settled: "true" });
  // The city stood still behind the screen.
  const ticks = new Set(samples.slice(0, revealed).flatMap((s) => (/^\d+$/.test(s.tick ?? "") ? [s.tick] : [])));
  expect(ticks.size).toBeLessThanOrEqual(1);
}

/** The stages the screen showed, in order, and whether it is still up. */
async function screen(page: Page) {
  return page.evaluate(() => ({
    stages: document.body?.dataset["loadingStages"] ?? null,
    stage: document.body?.dataset["loadingStage"] ?? null,
    up: document.querySelector(".loading") !== null,
    inert: document.querySelector("#ui")?.inert,
    report: window.cityCouncil.loading(),
    readyMs: window.cityCouncil.renderStatus()?.readyMs ?? null,
  }));
}

test("the screen is on the page before the script has loaded", async ({ page }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/src\/main\.ts/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("./?webgl", { waitUntil: "commit" });
  await expect(page.getByRole("dialog", { name: "Opening the city" })).toBeVisible();
  await expect(page.locator(".loading-step")).toHaveText("Starting the game…");
  // Styled, over the whole page.
  const size = page.viewportSize();
  expect(await page.locator(".loading").boundingBox()).toEqual({ x: 0, y: 0, width: size?.width, height: size?.height });
  release();
  await cityReady(page);
  expect((await screen(page)).up).toBe(false);
});

test("a city file opens behind the loading screen, through every stage, and the screen comes down once the start view is finished", async ({ page }) => {
  await sampleFrames(page);
  await openCity(page, createState(2026), { name: "Loading" });
  const shown = await screen(page);
  expect(shown.stages).toBe(EVERY_STAGE);
  expect(shown.stage).toBe("");
  expect(shown.up).toBe(false);
  expect(shown.inert).toBe(false);
  expect(shown.report.stages.map((s) => s.stage).join(",")).toBe(EVERY_STAGE);
  // It came down in the frame the page counts as ready, not before.
  expect(shown.readyMs).not.toBeNull();
  expect(shown.report.doneAt).toBeGreaterThanOrEqual(shown.readyMs ?? Infinity);
  await expectOneReveal(page, "low");
  // And the city runs from then on.
  const tick = page.locator("#sim-tick");
  await expect(tick).toHaveText(/^\d+$/);
  const first = (await tick.textContent()) ?? "";
  await expect(tick).not.toHaveText(first);
});

test("a new city opens behind it too, and so does the saved city after a reload", async ({ page }) => {
  await sampleFrames(page);
  await openPage(page);
  await cityReady(page);
  // A new city has no save to read.
  expect((await screen(page)).stages).toBe(NEW_CITY_STAGES.join(","));
  await expectOneReveal(page, "low");
  // It is saved as soon as it starts, so the reload opens a save.
  await page.reload();
  await cityReady(page);
  expect((await screen(page)).stages).toBe(EVERY_STAGE);
  await expectOneReveal(page, "low");
});

test("at High the screen covers the switch from Low's flat light", async ({ page }) => {
  // The preset's shaders, built in software.
  test.setTimeout(360_000);
  await sampleFrames(page);
  await openPage(page, "./?webgl&preset=high");
  await expectOneReveal(page, "high");
});
