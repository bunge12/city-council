import { writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { TEST_STATE } from "./browser-state";
import { canvasShot, openPage, openSettings, settle } from "./helpers";

// Issue M5.5-05 (#658): the sun's shadow cascades are snapped to their texel
// grids, so the shadows of things standing still do not crawl when the camera
// pans. The camera stands 25 m over the ground at a forest edge,
// where the trees throw shadows on the ground in front of it, and moves a few
// metres sideways along its own right. A sideways move shifts the ground on
// each row of the screen by about one amount, which the page's own projection
// gives, so a shadow edge that stayed in place on the ground lands on the
// shifted pixel. Each pixel on a shadow's edge in the first frame must have
// the same light in the second within a pixel of its shifted place. A shadow
// that crawls moves by up to a texel of its cascade as the cascade moves,
// which on the ground near the camera is a pixel or more.
//
// Not every pixel is ground: a tree trunk shifts by its own depth. The same
// two poses at the same preset with the sun's shadows turned off say which
// pixels move with the ground, and only those are counted. An edge is a
// shadow edge where that frame has no edge. Low's frames will not do for the
// mask: since M5.5-08 (#661) Balanced and High draw other trees and another
// ground cover, whose leaf edges stand at their own depth.

type Vec3 = [number, number, number];
interface LightingReport {
  preset: string;
  shadows: boolean;
  cascades: { range: number; mapSize: number; centre: Vec3 | null }[];
}
declare const window: {
  cityCouncil: {
    view: Promise<{ lighting(): LightingReport; showShadows(on: boolean): void }>;
    camera: Promise<{
      rig: { setPose(position: Vec3, target: Vec3): void; pickGround(sx: number, sy: number): { x: number; y: number; z: number } | null };
      project(x: number, y: number, z: number): { x: number; y: number };
      terrain: { samples: number; spacing: number; heights: Float32Array; forest: Uint8Array; waterLevel: number };
    }>;
  };
};
declare const document: { body: { dataset: Record<string, string | undefined> } };
declare function atob(data: string): string;
declare function createImageBitmap(blob: Blob): Promise<{ width: number; height: number }>;
declare class OffscreenCanvas {
  constructor(width: number, height: number);
  getContext(kind: "2d"): { drawImage(image: unknown, x: number, y: number): void; getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } | null;
}

// In the evidence project since #749, out of the chromium runners a merge
// waits on: it draws Balanced and High in software, about 3 minutes each on a
// CI runner. It runs on every pull request that touches the renderer. It keeps
// the chromium project's cheap frames, as it had there.
test.use({ viewport: { width: 1280, height: 800 }, storageState: TEST_STATE });

/** How far the camera moves sideways between the two frames, metres. */
const PAN = 3.3;
/** A luminance step between neighbours, out of 255, that counts as an edge. */
const EDGE = 24;
/** How far, in pixels, a shadow edge of the first frame may be from its place in the second. */
const WITHIN = 1;
/** A difference in light, out of 255, that still counts as the same: a shadow's edge out of place by a pixel or more differs by far more. */
const SAME = 10;

interface Pose {
  position: Vec3;
  target: Vec3;
}

/** A pose `up` metres over the ground `back` metres south of the lowland forest edge nearest the middle of the map, looking north into the trees. */
async function forestPose(page: Page, back: number, up: number): Promise<Pose> {
  return page.evaluate(async ([back, up]) => {
    const { terrain } = await window.cityCouncil.camera;
    const n = terrain.samples;
    const mid = n / 2;
    let best: [number, number] | null = null;
    let bestD = Infinity;
    for (let j = 2; j < n - 2; j++) {
      for (let i = 2; i < n - 2; i++) {
        // Open ground with forest two samples north: the trees stand in front of a camera looking north.
        if (terrain.forest[j * n + i] || !terrain.forest[(j - 2) * n + i]) continue;
        if ((terrain.heights[j * n + i] ?? 0) < terrain.waterLevel + 2) continue;
        const d = (i - mid) ** 2 + (j - mid) ** 2;
        if (d < bestD) {
          bestD = d;
          best = [i, j];
        }
      }
    }
    if (!best) throw new Error("no lowland forest edge on this map");
    const x = best[0] * terrain.spacing;
    const z = best[1] * terrain.spacing + back;
    const y = terrain.heights[best[1] * n + best[0]] ?? 0;
    return { position: [x, y + up, z] as Vec3, target: [x, y, z - 60] as Vec3 };
  }, [back, up] as const);
}

/** `pose` moved `by` metres along the camera's right, level. */
function panned(pose: Pose, by: number): Pose {
  const fx = pose.target[0] - pose.position[0];
  const fz = pose.target[2] - pose.position[2];
  const len = Math.hypot(fx, fz);
  const rx = (-fz / len) * by;
  const rz = (fx / len) * by;
  return {
    position: [pose.position[0] + rx, pose.position[1], pose.position[2] + rz],
    target: [pose.target[0] + rx, pose.target[1], pose.target[2] + rz],
  };
}

async function setPose(page: Page, pose: Pose): Promise<void> {
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [pose.position, pose.target] as const);
  await settle(page);
}

/**
 * How far the ground on each screen row moves, in pixels across and down, from `from` to `to`: the ground under
 * the middle of the row at `from`, projected at `to`. Down as well as across, since the rig keeps the camera a
 * clearance over the ground and the target on it, so a pan over uneven ground tilts the view a little. NaN where
 * the row is not ground.
 */
async function rowShifts(page: Page, from: Pose, to: Pose, rows: number, width: number): Promise<[number, number][]> {
  const hits = await page.evaluate(
    async ([p, t, rows, width]) => {
      const cam = await window.cityCouncil.camera;
      cam.rig.setPose(p, t);
      const out: ({ x: number; y: number; z: number } | null)[] = [];
      for (let y = 0; y < rows; y++) out.push(cam.rig.pickGround(width / 2, y + 0.5));
      return out;
    },
    [from.position, from.target, rows, width] as const,
  );
  return page.evaluate(
    async ([p, t, hits, width]) => {
      const cam = await window.cityCouncil.camera;
      cam.rig.setPose(p, t);
      return hits.map((h, y): [number, number] => {
        if (!h) return [Number.NaN, Number.NaN];
        const p = cam.project(h.x, h.y, h.z);
        return [p.x - width / 2, p.y - (y + 0.5)];
      });
    },
    [to.position, to.target, hits, width] as const,
  );
}

interface PanResult {
  /** Pixels on a shadow edge in the first frame, on ground that moves with the pan. */
  edges: number;
  /** Of those, the ones whose light differs by more than SAME from the second frame's within WITHIN pixels of their place. */
  moved: number;
  /** The median, 90th and 99th percentile of that difference, out of 255. */
  quantiles: number[];
}

/**
 * Finds the shadow edges of frame `a` on the ground, and how many of them are not in their place in frame `b`,
 * each row shifted by `shifts`. `lowA` and `lowB` are the same poses without shadows: a pixel counts only where
 * those two frames agree once shifted (it moves with the ground), and an edge only where they have none (it is a shadow's).
 */
async function shadowEdgesMoved(page: Page, a: Buffer, b: Buffer, lowA: Buffer, lowB: Buffer, shifts: [number, number][]): Promise<PanResult> {
  return page.evaluate(
    async ([a, b, lowA, lowB, shifts, edge, within, same]) => {
      const decode = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("no 2D context to read pictures in");
        context.drawImage(bitmap, 0, 0);
        const rgba = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
        const lum = new Float32Array(bitmap.width * bitmap.height);
        for (let k = 0; k < lum.length; k++) lum[k] = 0.2126 * (rgba[4 * k] ?? 0) + 0.7152 * (rgba[4 * k + 1] ?? 0) + 0.0722 * (rgba[4 * k + 2] ?? 0);
        return { w: bitmap.width, h: bitmap.height, lum };
      };
      const [fa, fb, la, lb] = await Promise.all([decode(a), decode(b), decode(lowA), decode(lowB)]);
      const w = fa.w;
      const at = (f: { lum: Float32Array }, x: number, y: number) => f.lum[y * w + x] ?? 0;
      /** Bilinear between pixels, for the shifted place. */
      const sample = (f: { lum: Float32Array }, x: number, y: number) => {
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const t = x - x0;
        const u = y - y0;
        const row = (yy: number) => at(f, x0, yy) * (1 - t) + at(f, x0 + 1, yy) * t;
        return row(y0) * (1 - u) + row(y0 + 1) * u;
      };
      const step = (f: { lum: Float32Array }, x: number, y: number) => Math.abs(sample(f, x + 1, y) - sample(f, x - 1, y));
      let edges = 0;
      let moved = 0;
      const diffs: number[] = [];
      for (let y = 0; y < fa.h; y++) {
        const [sx, sy] = shifts[y] ?? [Number.NaN, Number.NaN];
        if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
        const y2 = y + sy;
        if (y2 < 0 || y2 > fa.h - 2) continue;
        for (let x = 3; x < w - 3; x++) {
          const x2 = x + sx;
          if (x2 < 3 + within || x2 > w - 4 - within) continue;
          // Ground: the shadowless frames agree here once shifted, a pixel either side as well.
          if (Math.abs(at(la, x, y) - sample(lb, x2, y2)) > 6) continue;
          if (Math.abs(at(la, x - 2, y) - sample(lb, x2 - 2, y2)) > 6 || Math.abs(at(la, x + 2, y) - sample(lb, x2 + 2, y2)) > 6) continue;
          // A shadow's edge: a step here with shadows, none without.
          if (step(fa, x, y) < edge || step(la, x, y) > edge / 3) continue;
          edges++;
          // In place: the second frame has the same light within a pixel of where the ground took this one.
          let best = Infinity;
          for (let d = -within; d <= within; d += 0.25) best = Math.min(best, Math.abs(at(fa, x, y) - sample(fb, x2 + d, y2)));
          diffs.push(best);
          if (best > same) moved++;
        }
      }
      diffs.sort((p, q) => p - q);
      const q = (f: number) => Math.round(diffs[Math.floor(f * (diffs.length - 1))] ?? 0);
      return { edges, moved, quantiles: [q(0.5), q(0.9), q(0.99)] };
    },
    [a.toString("base64"), b.toString("base64"), lowA.toString("base64"), lowB.toString("base64"), shifts, EDGE, WITHIN, SAME] as const,
  );
}

async function usePreset(page: Page, preset: string): Promise<void> {
  const select = page.locator("#graphics-preset");
  if ((await select.inputValue()) !== preset) {
    await openSettings(page);
    await select.selectOption(preset);
    await page.locator("#settings-toggle").click();
  }
  await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true", null, { timeout: 180_000 });
  await expect.poll(async () => (await page.evaluate(async () => (await window.cityCouncil.view).lighting())).preset, { timeout: 180_000 }).toBe(preset);
}

async function attach(testInfo: TestInfo, name: string, body: Buffer): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, body);
  await testInfo.attach(name, { path, contentType: "image/png" });
}

// On `?webgl`, which draws a frame the same to the pixel each time. One test per preset, each on a page opened at
// it: the two in one test, on a page opened at Low, took about 6 minutes on a CI runner against a 6 minute limit,
// so a slow runner timed out in the middle of High (issue #802). Opened at its preset, a test compiles one
// preset's shaders, not three, and takes about half that.
for (const preset of ["balanced", "high"] as const) {
  test(`panning a few metres at street level leaves the shadow edges in place, within a pixel, at ${preset}`, async ({ page }, testInfo) => {
    // A page load and one preset's shaders, at a few frames a second on a runner without a GPU: about 3 minutes.
    test.setTimeout(360_000);
    await openPage(page, `/?webgl&preset=${preset}`);
    await usePreset(page, preset);
    // 25 m up, over the rig's clearance of 20 m, so the rig keeps the pitch asked for.
    const from = await forestPose(page, 8, 25);
    const to = panned(from, PAN);
    const size = page.viewportSize() ?? { width: 1280, height: 800 };
    const shifts = await rowShifts(page, from, to, size.height, size.width);
    const ground = shifts.filter(([sx]) => Number.isFinite(sx));
    expect(ground.length, "rows of ground on screen").toBeGreaterThan(size.height / 4);
    // The ground nearest the camera moves furthest: tens of pixels for a few metres.
    expect(Math.max(...ground.map(([sx]) => Math.abs(sx))), "the pan moves the ground across the screen").toBeGreaterThan(20);

    await setPose(page, from);
    const a = await canvasShot(page);
    const report = await page.evaluate(async () => (await window.cityCouncil.view).lighting());
    expect(report.shadows).toBe(true);
    await setPose(page, to);
    const b = await canvasShot(page);
    // The same two poses with the sun's shadows off, for the mask.
    await page.evaluate(async () => (await window.cityCouncil.view).showShadows(false));
    await settle(page);
    const plainB = await canvasShot(page);
    await setPose(page, from);
    const plainA = await canvasShot(page);
    await page.evaluate(async () => (await window.cityCouncil.view).showShadows(true));
    await attach(testInfo, `${preset}, before the pan`, a);
    await attach(testInfo, `${preset}, after the pan`, b);
    await attach(testInfo, `${preset} without shadows, before the pan`, plainA);
    await attach(testInfo, `${preset} without shadows, after the pan`, plainB);
    const result = await shadowEdgesMoved(page, a, b, plainA, plainB, shifts);
    testInfo.annotations.push({ type: `${preset} shadow edges`, description: `${result.moved} of ${result.edges} edge pixels not within ${WITHIN} px of their place` });
    console.log(`${preset}: ${result.moved} of ${result.edges} shadow edge pixels moved after a ${PAN} m pan; differences ${result.quantiles.join(", ")}`);
    // Enough shadow on screen for the check to mean something.
    expect(result.edges, `${preset} shadow edge pixels on the ground`).toBeGreaterThan(300);
    // Measured in the development container on WebGL 2 (December 2026), Balanced and High: 5.0 and 5.1% with the
    // snap, and 17.3 and 17.5% with the snap turned off. The canopy trees' leaf cards (M5.5-08, #661) throw ragged
    // shadows, whose edges a sub-pixel miss of the row's shift takes past SAME more often than the low-poly trees'
    // smooth ones did: with those the figures were 2.2 and 5.6%. The limit sits between, about twice from each.
    expect(result.moved / result.edges, `${preset} shadow edges that moved`).toBeLessThan(0.09);
  });
}
