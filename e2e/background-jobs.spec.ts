import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createState } from "../packages/sim/src/index";
import { SEED } from "./road-fixtures";
import { openCity, openPage, settle } from "./helpers";
import { captureMemory } from "./memory-capture";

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
//
// Since #478 the daily assignment job runs too, starting on tick 10 of each
// game day, and holding the outputs holds its output as well. So the step
// that waits is the first land tick of the jobs in flight when the test job
// starts, whichever job that is, and the test job lands on its own tick
// once the outputs are handed over.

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
  await expect.poll(async () => (await jobs(page))?.flight.some((j) => j.kind === "sum") ?? false, { timeout: 30_000 }).toBe(true);
  const flight = (await jobs(page))?.flight ?? [];
  const job = flight.find((j) => j.kind === "sum");
  const land = job?.land ?? -1;
  expect(land).toBeGreaterThan(job?.start ?? Infinity);
  // Any job started later lands later than the test job: the test job's land is 20 ticks after its start, the assignment's first part 96 (its last 99, #592).
  // A job whose output came back before the hold does not stop the step, so on a slow runner the sim can run past
  // the first land in flight: it stops on the first land of a job whose output is held, at the test job's at the latest.
  const lands = new Set(flight.map((j) => j.land));

  // The sim runs up to a land tick whose output is held and stops there.
  const waiting = page.locator("#job-list li[data-waiting='true']");
  await expect(waiting).toHaveCount(1, { timeout: 30_000 });
  // The page's copy catches up with the step that stopped.
  await expect.poll(async () => lands.has(await tick(page)), { timeout: 30_000 }).toBe(true);
  const first = await tick(page);
  expect(first).toBeLessThanOrEqual(land);
  await expect(waiting).toContainText("the step is waiting for it");
  await expect(page.locator("#test-job")).toBeDisabled();
  await attach(page, testInfo, "1 the step on the land tick waits for the held output");
  // Real time passes, a few seconds of game time at 1x, and the tick does not move.
  await page.waitForTimeout(2_000);
  expect(await tick(page)).toBe(first);
  expect((await jobs(page))?.sumLanded).toBe(-1);

  await page.evaluate(() => window.cityCouncil.releaseJobs());
  // Landed on its own tick: the wait skipped none.
  await expect.poll(async () => (await jobs(page))?.sumLanded, { timeout: 30_000 }).toBe(land);
  await expect.poll(() => tick(page), { timeout: 30_000 }).toBeGreaterThan(land);
  expect((await jobs(page))?.flight.filter((j) => j.kind === "sum")).toEqual([]);
  const landed = page.locator("#job-list li[data-landed='true']").filter({ hasText: " sum: " });
  await expect(landed).toHaveCount(1);
  await expect(landed).toContainText(/worker \d+\.\d ms, the step waited \d+\.\d ms, landed/);
  await expect(page.locator("#test-job-result")).toHaveText(new RegExp(`^sum \\d+ on tick ${land}$`));
  await expect(page.locator("#test-job")).toBeEnabled();
  await attach(page, testInfo, "2 the output landed on its tick, with the worker's time and the wait");
});

test("memory capture separates the job worker and counts a shared backing buffer once", async ({ page }, testInfo) => {
  await openPage(page, "./?webgl&debug&preset=low");
  await expect(page.locator("#job-worker")).toHaveAttribute("data-status", "running", { timeout: 30_000 });
  await settle(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.collectGarbage");
  const before = await captureMemory(page);
  await testInfo.attach("memory", { body: JSON.stringify(before), contentType: "application/json" });
  const size = 64 * 1024 * 1024;
  const allocation = await page.evaluateHandle((size) => {
    const bytes = new Uint8Array(size);
    return [bytes, bytes.subarray(1), new Float32Array(bytes.buffer)];
  }, size);
  await cdp.send("HeapProfiler.collectGarbage");
  const after = await captureMemory(page);
  await cdp.detach();
  await allocation.dispose();
  for (const script of ["worker.ts", "job-worker.ts"]) {
    expect(before.workers.find((w) => w.script === script)?.jsHeapBytes).toBeGreaterThan(0);
  }
  expect(before.estimates.activeFrameTargetBytes).toBeGreaterThan(0);
  expect(before.estimates.vertexBytes).toBeGreaterThan(0);
  expect(before.estimates.textureBytes).toBeGreaterThan(0);
  if (after.page.backingStorageBytes === null || before.page.backingStorageBytes === null) throw new Error("missing backing storage counter");
  const delta = after.page.backingStorageBytes - before.page.backingStorageBytes;
  expect(delta).toBeGreaterThan(size * 0.75);
  expect(delta).toBeLessThan(size * 1.25);
});
