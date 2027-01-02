import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { PRESETS, WALKER_COUNTS } from "../packages/client/src/render/config";
import { LOOK_LAB_STATE } from "./browser-state";
import { canvasShot, holdDrawing, openCity, openSettings, settle } from "./helpers";
import { labCityFile } from "./look-lab-city";
import { LAB_CITY_SCENE_NAMES, labCityScenes, type LabScene, type Vec3 } from "./look-lab-scenes";

// Issue M5.5-01 (#654): the look lab. Today's look, the "before" of every
// look issue, drawn the same way each time so a change can be judged on the
// same pictures. The lab city (look-lab-city.ts) and the 50,000 resident
// scale city open paused, and each fixed camera (look-lab-scenes.ts) is
// drawn at Low, Balanced and High, on WebGPU and on WebGL 2, into
// `<scene>-<camera>-<preset>-<backend>.png` under LOOK_LAB_DIR
// (test-results/look-lab unless set). Each camera is drawn twice, and the
// spec fails if the two pictures differ: anything on screen that moves on
// its own reads the motion clock, which LOOK_LAB_STATE stands still, and
// the cars fill each view from the seed (`resetCars`) and then hold. The
// people on the sidewalks (M6-15) are asked for once the camera has stood
// still a moment of real time, and placed over frames even while the clock
// stands, so each view waits for them too (`walkersStand`, #1130).
//
// The lab is spread over spec files, all from this module, with one test for
// each scene of the lab city at each preset and backend (#711). On WebGPU in
// software a camera takes up to six minutes, and the High lab city as one
// test took 20 minutes on a slow runner. One file of them all took 50, past
// its runner's limit, so #711 made a file for each preset and one for the
// scale city. By December 2026 High's file took 89 minutes on a fast runner,
// 75 of them on WebGPU, and ran into its job's 90 (#782). Now Balanced and
// High each have a file for WebGL 2, look-lab-balanced-webgl2 and
// -high-webgl2, and two for WebGPU, look-lab-balanced-webgpu-1 and -2 and
// look-lab-high-webgpu-1 and -2, every other scene each. Low is
// look-lab-low.spec.ts and the scale city look-lab-scale.spec.ts, both
// backends in each. perf.yml deals the files out to six runners.
//
// What CI can count for each picture, read from the renderer after a frame
// (`view.frameFigures()`, the next frame of the loop), goes to figures.json beside them, with the
// debug panel's feature list. `pnpm look` (scripts/look.mjs) runs these specs
// and makes the contact sheet of the pictures. In the evidence project,
// which takes pictures and does not gate a merge. Headed, under `xvfb-run`
// on Linux: a headless page's screenshots leave out a WebGPU canvas.

interface Figures {
  passes: number;
  fullScreenPasses: number;
  renderTargetBytes: number;
  drawCalls: number;
  triangles: number;
}
interface CarsReport {
  filled: boolean;
  cars: { id: number; x: number; z: number }[];
}
declare const window: {
  cityCouncil: {
    view: Promise<{ frameFigures(): Promise<Figures> }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void; heightAboveGround(): number } }>;
    cars(): CarsReport;
    walkers(): { filled: boolean };
    mirror: { state: { traffic: { periodFrom: ArrayLike<number> } } | null };
    resetCars(): void;
    motionClock(): { seconds: number; frozen: boolean } | null;
  };
};
declare function requestAnimationFrame(callback: () => void): number;
declare function atob(data: string): string;
declare function createImageBitmap(blob: Blob): Promise<{ width: number; height: number }>;
declare class OffscreenCanvas {
  constructor(width: number, height: number);
  getContext(kind: "2d"): { drawImage(image: unknown, x: number, y: number): void; getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } | null;
}
declare const document: {
  body: { dataset: Record<string, string | undefined> };
  querySelectorAll(selector: string): ArrayLike<{ getAttribute(name: string): string | null }>;
};

/**
 * WebGPU as the walkthrough gets it (playwright.config.ts): headed, and on
 * Linux through SwiftShader's Vulkan. The WebGL 2 runs ask for it with `?webgl`.
 */
const WEBGPU_ARGS =
  process.platform === "linux"
    ? ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-webgpu-adapter=swiftshader", "--disable-gpu-watchdog"]
    : ["--enable-unsafe-webgpu"];

/** The page every look lab spec gives `test.use`. */
export const LAB_PAGE = { viewport: { width: 1280, height: 800 }, headless: false, channel: "chromium", launchOptions: { args: WEBGPU_ARGS }, storageState: LOOK_LAB_STATE };

export const BACKENDS = [
  { name: "webgpu", query: "" },
  { name: "webgl2", query: "webgl" },
] as const;
/** The backend named `name`, for a spec file that runs one. */
export function labBackend(name: (typeof BACKENDS)[number]["name"]): (typeof BACKENDS)[number] {
  const backend = BACKENDS.find((b) => b.name === name);
  if (!backend) throw new Error(`no backend ${name}`);
  return backend;
}
/**
 * The lab city's scenes that spec file `part` of `parts` draws: every `parts`th
 * scene, from the `part`th. A scene added to the list goes to one of them (#782).
 */
export function labCitySceneShare(part: number, parts: number): (typeof LAB_CITY_SCENE_NAMES)[number][] {
  return LAB_CITY_SCENE_NAMES.filter((_, i) => i % parts === part - 1);
}
/** Where the pictures and figures.json go. scripts/look.mjs sets it for a `--before` run. */
export const OUT = process.env["LOOK_LAB_DIR"] ?? "test-results/look-lab";
/** Only these scenes, by name and comma separated, when set: for a quick look at one change. */
const ONLY = (process.env["LOOK_LAB_SCENES"] ?? "").split(",").filter((s) => s !== "");
/** Whether LOOK_LAB_SCENES leaves scene `name` out. */
export const leftOut = (name: string): boolean => ONLY.length > 0 && !ONLY.includes(name);
/** The address's query for `backend` at `preset`. */
export const query = (backend: (typeof BACKENDS)[number], preset: string): string => [backend.query, `preset=${preset}`].filter((p) => p !== "").join("&");
/** How long the cars of a view get to fill before the spec gives up: a hang, not a speed. */
const CARS_FILL_MS = 120_000;

/**
 * Pixels that may differ between two drawings of a still view. WebGL 2 draws the same frame to the pixel every
 * time. SwiftShader's WebGPU does not: the same scene and camera, rendered by hand with the loop stopped, came out
 * with 5 to 100 edge pixels changed each time, from no part of the scene in particular (#654). A frame held on
 * screen screenshots the same, so it is the drawing. WebGL 2 holds the exact check for anything that moves on
 * its own; on WebGPU it catches what moves more than a few pixels.
 */
export const NOISE_PIXELS: Record<string, number> = { webgl2: 0, webgpu: 250 };

/** How many pixels two screenshots of the canvas differ in, decoded in the page. */
export function differingPixels(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async ([x, y]) => {
      const decode = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("no 2D context to compare pictures in");
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const [p, q] = await Promise.all([decode(x), decode(y)]);
      if (p.length !== q.length) return Infinity;
      let n = 0;
      for (let k = 0; k < p.length; k += 4) if (p[k] !== q[k] || p[k + 1] !== q[k + 1] || p[k + 2] !== q[k + 2] || p[k + 3] !== q[k + 3]) n++;
      return n;
    },
    [a.toString("base64"), b.toString("base64")] as const,
  );
}

/** One picture's entry in figures.json. */
interface FigureEntry extends Figures {
  scene: string;
  camera: string;
  preset: string;
  backend: string;
  file: string;
  cars: number;
  /** Pixels that differed when the camera was drawn a second time. */
  againPixels: number;
  features: Record<string, string>;
}

/** Adds `entries` to figures.json, keeping what other tests wrote, keyed by file. */
export function writeFigures(entries: FigureEntry[], scenes: LabScene[]): void {
  const path = `${OUT}/figures.json`;
  let kept: { scenes: Record<string, { about: string; cameras: Record<string, string> }>; pictures: FigureEntry[] } = { scenes: {}, pictures: [] };
  try {
    kept = JSON.parse(readFileSync(path, "utf8")) as typeof kept;
  } catch {
    // The first test to write.
  }
  for (const s of scenes) kept.scenes[s.name] = { about: s.about, cameras: Object.fromEntries(s.cameras.map((c) => [c.name, c.about])) };
  const byFile = new Map(kept.pictures.map((p) => [p.file, p]));
  for (const e of entries) byFile.set(e.file, e);
  kept.pictures = [...byFile.values()].sort((a, b) => a.file.localeCompare(b.file));
  writeFileSync(path, `${JSON.stringify(kept, null, 2)}\n`);
}

/** Switches the preset in the settings menu, without a reload, closes the menu, and waits until the preset is on screen. */
async function usePreset(page: Page, preset: string): Promise<void> {
  const start = Date.now();
  const select = page.locator("#graphics-preset");
  if ((await select.inputValue()) !== preset) {
    await openSettings(page);
    await select.selectOption(preset);
    await page.locator("#settings-toggle").click();
    await expect(page.getByRole("region", { name: "Settings", exact: true })).toBeHidden();
  }
  await page.waitForFunction(() => document.body.dataset["presetSettled"] === "true", null, { timeout: 300_000 });
  console.log(`look lab: ${preset} on screen in ${((Date.now() - start) / 1000).toFixed(1)} s`);
}

/**
 * Waits until the cars of the view are filled (`CarsReport.filled`: asked about since the reset, answered, and
 * their tries spent, or above the height cars are drawn to), then checks they hold over a few frames of the loop.
 * Counted in frames, not seconds: a WebGPU frame in software can take longer than a second.
 */
export async function carsStand(page: Page): Promise<number> {
  await page.waitForFunction(() => window.cityCouncil.cars().filled, null, { timeout: CARS_FILL_MS });
  return page.evaluate(async () => {
    const read = () => JSON.stringify(window.cityCouncil.cars().cars.map((c) => [c.id, c.x, c.z]));
    const before = read();
    for (let f = 0; f < 3; f++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (read() !== before) throw new Error("the cars moved after the view was filled");
    return window.cityCouncil.cars().cars.length;
  });
}

/**
 * Waits until the people on the sidewalks (M6-15) have filled the view, where any are drawn: in the street band,
 * at a preset that draws some, once the city's trips have landed. They are asked for once the camera has stood
 * still for `WALKERS.settleSeconds` of real time and then placed over several frames, whether the motion clock
 * stands or not, so a picture taken before they are all in differs from the next (#1130). Call it after the cars
 * are filled: that has drawn frames at the new pose, so the page's zoom band is the camera's.
 *
 * They come in a few a frame, so the wait is with drawing held: on WebGPU in software a frame at Balanced or High
 * costs seconds, and a street view's hundreds of people took longer than the limit to come in, frame by frame (#851).
 * The page's frames go on without the draw call, and the caller settles and draws again before its picture.
 */
export async function walkersStand(page: Page): Promise<void> {
  const drawn = Object.fromEntries(Object.entries(WALKER_COUNTS).map(([preset, c]) => [preset, c.most > 0]));
  const held = await holdDrawing(page, true);
  try {
    await waitForWalkers(page, drawn);
  } finally {
    if (!held) await holdDrawing(page, false);
  }
}

function waitForWalkers(page: Page, drawn: Record<string, boolean>): Promise<unknown> {
  return page.waitForFunction(
    (drawn) => {
      const shown = document.body.dataset["zoomBand"] === "street" && drawn[document.body.dataset["preset"] ?? ""] === true;
      const periodFrom = window.cityCouncil.mirror.state?.traffic.periodFrom;
      // Nothing walks before the first landing, and nothing is asked for.
      const landed = periodFrom !== undefined && Array.from(periodFrom).some((from) => from >= 0);
      return !shown || !landed || window.cityCouncil.walkers().filled;
    },
    drawn,
    { timeout: CARS_FILL_MS },
  );
}

/** The debug panel's feature list as the page shows it now. */
function features(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const out: Record<string, string> = {};
    const items = document.querySelectorAll("#render-features [data-feature]");
    for (let k = 0; k < items.length; k++) {
      const item = items[k];
      const name = item?.getAttribute("data-feature");
      if (name) out[name] = item?.getAttribute("data-state") ?? "";
    }
    return out;
  });
}

/**
 * Draws every camera of `scenes` at each of `presets` on the page as it stands,
 * twice each, writing the first picture and failing softly if the second
 * differs. Returns the figures of each.
 */
export async function drawScenes(page: Page, testInfo: TestInfo, backend: string, scenes: LabScene[], presets: readonly string[] = PRESETS): Promise<FigureEntry[]> {
  // In a headed browser the screen's own pointer lies over the middle of the map, where it lights up a bus station (M6-24). The map takes no pointer here, and the move off it ends what one lit before.
  await page.addStyleTag({ content: "canvas { pointer-events: none !important; }" });
  await page.mouse.move(1, 1);
  const entries: FigureEntry[] = [];
  for (const preset of presets) {
    await usePreset(page, preset);
    for (const scene of scenes) {
      for (const cam of scene.cameras) {
        const file = `${scene.name}-${cam.name}-${preset}-${backend}.png`;
        await test.step(file, async () => {
          const start = Date.now();
          await page.evaluate(
            async ([p, t]) => {
              (await window.cityCouncil.camera).rig.setPose(p, t);
              // The cars of this view come from the seed, whatever views came before it.
              window.cityCouncil.resetCars();
            },
            [cam.position, cam.target] as const,
          );
          await settle(page);
          const cars = await carsStand(page);
          await walkersStand(page);
          await settle(page);
          // Before either picture: a counted frame draws every shadow map again where the camera stands (#761). A map
          // kept from the camera before, within its margin, holds the same shadows a texel or so off, so a picture
          // taken before it differed from one taken after by a pixel or two, and depended on the scene before.
          const figures = await page.evaluate(async () => (await window.cityCouncil.view).frameFigures());
          const first = await canvasShot(page);
          const second = await canvasShot(page);
          writeFileSync(`${OUT}/${file}`, first);
          await testInfo.attach(file, { path: `${OUT}/${file}`, contentType: "image/png" });
          const againPixels = first.equals(second) ? 0 : await differingPixels(page, first, second);
          if (againPixels > 0) {
            writeFileSync(`${OUT}/${file.replace(/\.png$/, "-again.png")}`, second);
            await testInfo.attach(`${file}, drawn again`, { path: `${OUT}/${file.replace(/\.png$/, "-again.png")}`, contentType: "image/png" });
          }
          expect.soft(againPixels, `${file} drawn twice is the same picture`).toBeLessThanOrEqual(NOISE_PIXELS[backend] ?? 0);
          entries.push({ scene: scene.name, camera: cam.name, preset, backend, file, cars, againPixels, features: await features(page), ...figures });
          console.log(`look lab: ${file} in ${((Date.now() - start) / 1000).toFixed(1)} s, ${cars} cars, ${figures.passes} passes, ${figures.drawCalls} draw calls`);
        });
      }
    }
  }
  return entries;
}

/**
 * Opens the lab city on `backend` at `preset` and draws scene `name`'s cameras: one look lab test. The lab city's
 * spec files have one test for each scene in LAB_CITY_SCENE_NAMES, at their preset, on each backend, in `describe`
 * blocks named `on <backend>` for `pnpm look --backend`.
 */
export async function drawLabScene(page: Page, testInfo: TestInfo, backend: (typeof BACKENDS)[number], preset: string, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const { bytes, state } = labCityFile();
  const all = labCityScenes(state);
  expect(
    all.map((s) => s.name),
    "LAB_CITY_SCENE_NAMES names the lab city's scenes, in order",
  ).toEqual([...LAB_CITY_SCENE_NAMES]);
  const scene = all.find((s) => s.name === name);
  if (!scene) throw new Error(`the lab city has no scene ${name}`);
  const opened = await openCity(page, bytes, { query: query(backend, preset), name: "Look lab", timeout: 180_000 });
  expect(opened, "the page draws on the backend the pictures are named for").toBe(backend.name);
  expect(await page.evaluate(() => window.cityCouncil.motionClock())).toEqual({ seconds: 0, frozen: true });
  await expect(page.locator("#sim-speed")).toHaveText("paused");
  const entries = await drawScenes(page, testInfo, backend.name, [scene], [preset]);
  writeFigures(entries, [scene]);
}
