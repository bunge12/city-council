import { expect, test, type Page } from "@playwright/test";
import { frames, openPage } from "./helpers";

// The hook packages/client/src/main.ts puts on the page. The tooling
// tsconfig has no DOM types, so the parts used here are declared.
type Vec3 = [number, number, number];
declare const window: {
  cityCouncil: {
    renderStatus(): { backend: string; seed: number; terrainMs: number; buildMs: number; readyMs: number } | null;
    view: Promise<{
      setCamera(position: Vec3, target: Vec3): void;
      lodCounts(): number[];
    }>;
  };
};

/** The whole map from the south, as the camera started before cities had connections. */
const WHOLE_MAP: { position: Vec3; target: Vec3 } = { position: [6000, 8400, 15_840], target: [6000, 0, 5640] };

async function setCamera(page: Page, position: Vec3, target: Vec3): Promise<void> {
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.view).setCamera(p, t), [position, target] as const);
}

async function lodCounts(page: Page): Promise<number[]> {
  // Wait two frames so the LODs have updated for the new camera.
  await frames(page);
  return page.evaluate(async () => (await window.cityCouncil.view).lodCounts());
}

for (const { name, url, backend } of [
  { name: "default backend", url: "/", backend: /^(webgpu|webgl2)$/ },
  { name: "?webgl", url: "/?webgl", backend: /^webgl2$/ },
]) {
  test(`the whole map renders in chunks (${name})`, async ({ page }, testInfo) => {
    const status = await openPage(page, url, 15_000);
    expect(status.backend).toMatch(backend);
    // readyMs is printed below, not held to the M0 exit test's 5 seconds. This
    // is a headless copy of walkthrough.spec.ts step 1 without the throttled
    // line, and on a slow CI runner it left 1.7 times headroom (issue #154).
    // A new city opens on an outside connection (issue M1-16). Look at the whole map.
    await setCamera(page, WHOLE_MAP.position, WHOLE_MAP.target);
    await expect(page.locator("#render-backend")).toHaveText(status.backend === "webgpu" ? "WebGPU" : "WebGL 2");
    await expect(page.locator("#render-frame")).toHaveText(/ms \(\d+ fps\)/);
    // The GPU timer (M5.5-04): a reading where the browser has a timer, else why not. Headless Chromium has none.
    await expect(page.locator("#render-gpu-time")).toHaveText(/^(not measured: this (browser|adapter) has no .+|waiting for the first timed frame|\d+\.\d\d ms a frame.+)$/);
    // 576 chunks plus the water, all in view.
    await expect(page.locator("#render-draws")).toHaveText(/^5[0-9]{2}, \d+k triangles$/);
    expect(await lodCounts(page)).toEqual([0, 0, 576]);
    console.log(`${name}: ${status.backend}, terrain ${status.terrainMs.toFixed(0)} ms, meshes ${status.buildMs.toFixed(0)} ms, ready at ${status.readyMs.toFixed(0)} ms`);
    await testInfo.attach(`whole map, ${status.backend}`, { body: await page.screenshot(), contentType: "image/png" });
  });
}

test("chunks near the camera switch to full detail", async ({ page }, testInfo) => {
  await openPage(page, "/?webgl", 15_000);
  await setCamera(page, [3000, 250, 9000], [4500, 60, 7500]);
  const [near = 0, mid = 0, far = 0] = await lodCounts(page);
  expect(near).toBeGreaterThan(0);
  expect(mid).toBeGreaterThan(0);
  expect(far).toBeGreaterThan(0);
  expect(near + mid + far).toBe(576);
  await testInfo.attach("low view across chunk seams", { body: await page.screenshot(), contentType: "image/png" });
});

test("the canvas follows the window size", async ({ page }) => {
  await openPage(page, "/?webgl", 15_000);
  await page.setViewportSize({ width: 900, height: 600 });
  await expect.poll(() => page.locator("#view").evaluate((c: { width: number }) => c.width)).toBe(900);
  const height = await page.locator("#view").evaluate((c: { height: number }) => c.height);
  expect(height).toBe(600);
});
