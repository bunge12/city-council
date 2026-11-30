import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState } from "../packages/sim/src/index";
import { SEED } from "./road-fixtures";
import { openCity } from "./helpers";

// Issue M5-11: background jobs on a fixed tick. The sim worker starts a job
// worker beside it; the debug panel says it runs. The test job is started
// from the panel with the worker's outputs held back, as if the worker were
// slow. The step on the job's land tick waits: the tick stays on it however
// long the worker takes, and the panel says the step is waiting. Handed the
// output, the step lands it on that same tick, not a later one, and the
// panel gives the worker's time and the wait.
//
// The test reads the tick twice and expects it unchanged while the sim
// runs: here that is what is tested, since the sim cannot step past a land
// tick without the output, however fast or slow the runner is.

interface JobsState {
  next: number;
  flight: { id: number; kind: string; start: number; land: number }[];
  sumAsked: number;
  sumResult: number;
  sumLanded: number;
}
declare const window: {
  cityCouncil: {
    mirror: { state: { tick: number; jobs: JobsState } | null };
    holdJobs(): Promise<number>;
    releaseJobs(): Promise<number>;
  };
};

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(120_000);

async function attach(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  await page.getByRole("region", { name: "Debug panel" }).screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

const jobs = (page: Page): Promise<JobsState | null> => page.evaluate(() => window.cityCouncil.mirror.state?.jobs ?? null);
const tick = (page: Page): Promise<number> => page.evaluate(() => window.cityCouncil.mirror.state?.tick ?? -1);

test("the job worker runs in the page, and the step on a land tick waits for a late output instead of skipping it", async ({ page }, testInfo) => {
  await openCity(page, createState(SEED), { query: "webgl&debug", name: "Background jobs" });
  const panel = page.getByRole("region", { name: "Debug panel" });
  await expect(panel).toBeVisible();
  // The sim worker started its job worker, and the worker said it is ready.
  await expect(page.locator("#job-worker")).toHaveAttribute("data-status", "running", { timeout: 30_000 });
  await expect(page.locator("#test-job-result")).toHaveText("not run yet");

  await page.evaluate(() => window.cityCouncil.holdJobs());
  await page.locator("#test-job").click();
  await expect.poll(async () => (await jobs(page))?.flight.length ?? 0, { timeout: 30_000 }).toBe(1);
  const job = (await jobs(page))?.flight[0];
  expect(job?.kind).toBe("sum");
  const land = job?.land ?? -1;
  expect(land).toBeGreaterThan(job?.start ?? Infinity);

  // The sim runs up to the land tick and stops there.
  await expect.poll(() => tick(page), { timeout: 30_000 }).toBe(land);
  const waiting = page.locator("#job-list li[data-waiting='true']");
  await expect(waiting).toHaveCount(1, { timeout: 30_000 });
  await expect(waiting).toContainText("the step is waiting for it");
  await expect(page.locator("#test-job")).toBeDisabled();
  await attach(page, testInfo, "1 the step on the land tick waits for the held output");
  // Real time passes, a few seconds of game time at 1x, and the tick does not move.
  await page.waitForTimeout(2_000);
  expect(await tick(page)).toBe(land);
  expect((await jobs(page))?.sumLanded).toBe(-1);

  await page.evaluate(() => window.cityCouncil.releaseJobs());
  // Landed on its own tick: the wait skipped none.
  await expect.poll(async () => (await jobs(page))?.sumLanded, { timeout: 30_000 }).toBe(land);
  await expect.poll(() => tick(page), { timeout: 30_000 }).toBeGreaterThan(land);
  expect((await jobs(page))?.flight).toEqual([]);
  const landed = page.locator("#job-list li[data-landed='true']");
  await expect(landed).toHaveCount(1);
  await expect(landed).toContainText(/worker \d+\.\d ms, the step waited \d+\.\d ms, landed/);
  await expect(page.locator("#test-job-result")).toHaveText(new RegExp(`^sum \\d+ on tick ${land}$`));
  await expect(page.locator("#test-job")).toBeEnabled();
  await attach(page, testInfo, "2 the output landed on its tick, with the worker's time and the wait");
});
