import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CONSTRUCTION, PRESETS, VISUAL_FEATURES, featureState, type Preset, type VisualFeature } from "../packages/client/src/render/config";
import budgets from "../packages/client/src/render/frame-budgets.json" with { type: "json" };
import { PROTOCOL_VERSION, SNAPSHOT_VERSION, TIME_BALANCE, deserialize, generateTerrain, hashState, heightAt, replayFrom, type LogEntry } from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";
import { M5_5_STATE } from "./browser-state";
import { canvasShot, cityReady, frames, hideNotes, openCity, openSettings, settingsButton, settle } from "./helpers";
import { NOISE_PIXELS, differingPixels, walkersStand } from "./look-lab";
import { DOWNTOWN, GATE, SEED, SITE_STREET, labCityBase, labCityFile } from "./look-lab-city";
import { labCityScenes, type LabCamera, type Vec3 } from "./look-lab-scenes";

// The M5.5 exit test from docs/milestones/M5_5.md (issue M5.5-18, #671), as
// one walkthrough a player could do by hand, run once on WebGPU (when the
// browser has an adapter) and once on the `?webgl` fallback, in the
// `walkthrough` project: against the production build or, with BASE_URL,
// the public address.
//
// It opens the look lab's city (look-lab-city.ts), built and grown in Node
// from commands on seed 2026: a downtown of towers, offices and shops with
// City Hall, a mixed street, a street of houses, a factory yard, a highway
// up onto an elevated stretch and into a tunnel, and a bridge over the
// inlet. The places are the look lab's fixed cameras (look-lab-scenes.ts),
// so the walkthrough looks where the lab's pictures do.
//
// The browser (`M5_5_STATE`) draws every frame as a player's page does,
// holds every demand bar full as the city was grown, so the lot zoned in
// step 11 builds within days and step 14 replays the whole log under the
// same hold, and stands the motion clock still from the start, so a picture
// does not depend on how long the runner took to draw it. Step 9 moves the
// clock through the test hook, never by waiting. The city opens paused, and
// runs only in step 2, at 1x, to show the sim keeps going through a preset's
// compile, and in step 11, on the held clock, stepped by the test.
//
// Steps 12's type scale lint (scripts/check-type-scale.mjs) and contrast
// tests (packages/client/test/ui-style.test.ts and mark-contrast.test.ts)
// run in CI beside it; here step 12 reads every font size the page shows.
// Screenshots of each step land in walkthrough-screenshots/m5-5-<backend>/
// and are attached to the report.

interface Figures {
  passes: number;
  fullScreenPasses: number;
  renderTargetBytes: number;
  drawCalls: number;
  triangles: number;
}
interface LogLine {
  tick: number;
  type: string;
  playerId: string;
}
declare const window: {
  cityCouncil: {
    mirror: { state: { tick: number; speed: number; log: LogLine[]; buildings: { flags: ArrayLike<number>; builtAt: ArrayLike<number> } } | null };
    sendCommand(type: string, payload: unknown): { ok: boolean; reason?: string } | Promise<{ ok: boolean; reason?: string }>;
    holdClock(): Promise<number>;
    advance(steps: number): Promise<number>;
    releaseClock(): Promise<number>;
    downloadCity(): Promise<{ hash: string; tick: number }>;
    saves: { status: { city: { id: string }; loadedFrom: string; loadedTick: number } | null };
    renderStatus(): { backend: string } | null;
    view: Promise<{
      onFrame(listener: () => void): void;
      frameFigures(): Promise<Figures>;
      lighting(): { preset: string; shadows: boolean; skyLight: boolean; physical: boolean; cascades: unknown[] };
      sky(): { preset: string; sky: string; haze: boolean };
      pipeline(): { preset: string; on: boolean; occlusion: boolean; toneMapping: boolean; grade: boolean; bloom: boolean; reflections: boolean };
      water(): string | null;
      smoke(): { sources: number; puffs: number } | null;
      decorCounts(): { trees: number; grass: number };
      streetPropCounts(): { hydrants: number; parkedCars: number };
      carCount(): number;
      forEachRising(fn: (x: number, y: number, z: number) => void): void;
    }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void } }>;
    cars(): { filled: boolean; cars: unknown[] };
    walkers(): { walkers: unknown[] };
    resetCars(): void;
    freezeClock(at?: number): void;
    motionClock(): { seconds: number; frozen: boolean } | null;
  };
  /** Frames the page drew since the walkthrough started counting, for step 2. */
  m55Frames?: number;
  /** Each preset the page showed, in order, from before its first frame: step 13. */
  m55Presets?: string[];
};
declare const document: {
  body: { dataset: Record<string, string | undefined> };
  querySelectorAll(selector: string): ArrayLike<{ getAttribute(name: string): string | null }>;
};
declare const navigator: { gpu?: { requestAdapter(): Promise<unknown> } };
declare class MutationObserver {
  constructor(callback: () => void);
  observe(target: unknown, options: { attributes: boolean; subtree: boolean; attributeFilter: string[] }): void;
}

const VIEWPORT = { width: 1280, height: 800 };
/**
 * The page while it builds and waits: the same aspect as `VIEWPORT`, so the camera sees the same frustum and draws
 * the same calls and triangles, at a 64th of the pixels. Software WebGPU draws a frame of the look in seconds at full
 * size, and every wait on the page waits for one, so only the pictures are taken at full size.
 */
const SMALL = { width: 160, height: 100 };
test.use({ viewport: VIEWPORT, storageState: M5_5_STATE });
// One city, three presets compiled on a machine that may have no GPU, about
// twenty pictures at Balanced and High, and a reload. 26 minutes is a third
// of the walkthrough-m5-5 job's 80, so a test that times out twice still
// leaves its job time to report (issue #228, scripts/check-e2e-timeouts.mjs).
test.setTimeout(1_560_000);

const SCREENSHOTS = "walkthrough-screenshots";
const DAY = TIME_BALANCE.ticksPerDay;
const terrain = generateTerrain(SEED);
const groundAt = (x: number, z: number): number => Math.max(heightAt(terrain, x, z), terrain.waterLevel);
/** Seconds of the motion clock between step 9's two moments: clouds drift slowly, so a second would move them a pixel or two. */
const MOVED = 20;
/** The font sizes of the type scale, px (M5.5-16, `--text-*` in ui.css). */
const TYPE_SCALE = [11, 12, 13, 15, 17];
/** How long a preset's shaders may take to compile and switch on: a hang, not a speed. Software WebGPU takes minutes at High. */
const PRESET_WAIT = 600_000;

interface PresetBudget {
  passes: number;
  fullScreenPasses: number;
  renderTargetMb: number;
}
interface BandBudget {
  drawCalls: number;
  triangles: number;
}
const BANDS = ["street", "district", "city"] as const;
type Band = (typeof BANDS)[number];
const bandBudgets = budgets.bands as unknown as Record<Band, Record<Preset, BandBudget>>;
const presetBudgets = budgets.presets as unknown as Record<Preset, PresetBudget>;

interface Variant {
  name: "webgpu" | "webgl";
  query: string;
}

// ---- The page ----

/**
 * Back to `VIEWPORT` from waiting small, settled at full size. Two animation frames alone were not enough: on a
 * fast CI runner a WebGPU picture taken then could still be a frame from before the resize, and step 9's frozen
 * second differed in every pixel. The render settle runs after the frames, since its signal still describes the
 * small frame until one is drawn at the new size.
 */
async function fullSize(page: Page): Promise<void> {
  if (page.viewportSize()?.width === VIEWPORT.width) return;
  await page.setViewportSize(VIEWPORT);
  await frames(page, 2);
  await settle(page, { timeout: 300_000 });
  await frames(page, 2);
  await page.waitForFunction(() => document.body.dataset["buildingsSettled"] === "true", null, { timeout: 300_000 });
}

/** Saves a picture of the canvas, or of the whole page with `whole` set, at full size, to the step's folder and the report. */
async function shot(page: Page, info: TestInfo, dir: string, name: string, whole = false): Promise<Buffer> {
  await fullSize(page);
  mkdirSync(join(SCREENSHOTS, dir), { recursive: true });
  const path = join(SCREENSHOTS, dir, `${name}.png`);
  const body = whole ? await page.screenshot({ path }) : await canvasShot(page);
  if (!whole) writeFileSync(path, body);
  await info.attach(name, { body, contentType: "image/png" });
  return body;
}

/** Points the camera from `position` at `target` and waits, small, until everything it needs is built and drawn. */
async function pose(page: Page, position: Vec3, target: Vec3): Promise<void> {
  await page.setViewportSize(SMALL);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [position, target] as const);
  await settle(page, { timeout: 300_000 });
  await frames(page, 2);
}

/** Flies to one of the look lab's cameras, small, waits until the cars of the view have filled from the seed, and returns how many there are. */
async function fly(page: Page, cam: LabCamera): Promise<number> {
  await page.setViewportSize(SMALL);
  await page.evaluate(async ([p, t]) => {
    (await window.cityCouncil.camera).rig.setPose(p, t);
    window.cityCouncil.resetCars();
  }, [cam.position, cam.target] as const);
  await settle(page, { timeout: 300_000 });
  await page.waitForFunction(() => window.cityCouncil.cars().filled, null, { timeout: 120_000 });
  // The people on the sidewalks come in over frames after the camera stands still, whatever the clock: a frozen
  // picture taken before they are all in is not the one a second later (#1130).
  await walkersStand(page);
  await settle(page, { timeout: 300_000 });
  await frames(page, 2);
  // Counted small: the same frustum draws the same things. The picture, if any, is taken at full size.
  const { cars, people } = await page.evaluate(() => ({ cars: window.cityCouncil.cars().cars.length, people: window.cityCouncil.walkers().walkers.length }));
  console.log(`M5.5 walkthrough: ${cam.name}, ${cars} cars, ${people} people`);
  return cars;
}

/** Chooses `preset` in the settings menu, without a reload, closes the menu, and waits until it is on screen. */
async function choosePreset(page: Page, preset: Preset): Promise<number> {
  const t0 = Date.now();
  const select = page.locator("#graphics-preset");
  // The settings menu needs the page at full size: small, the corner cards cover its button. No frame need be drawn.
  await page.setViewportSize(VIEWPORT);
  await openSettings(page);
  await select.selectOption(preset);
  await page.locator("#settings-toggle").click();
  await expect(page.getByRole("region", { name: "Settings", exact: true })).toBeHidden();
  await page.setViewportSize(SMALL);
  await presetOn(page, preset);
  return Date.now() - t0;
}

/** Waits until `preset` is on screen and the page wants no other. */
async function presetOn(page: Page, preset: Preset): Promise<void> {
  await page.waitForFunction((p) => document.body.dataset["preset"] === p && document.body.dataset["presetSettled"] === "true", preset, { timeout: PRESET_WAIT });
}

/** The debug panel's feature list as the page shows it: each feature's state and its line of text. */
function featureList(page: Page): Promise<Record<string, { state: string; text: string }>> {
  return page.evaluate(() => {
    const out: Record<string, { state: string; text: string }> = {};
    const items = document.querySelectorAll("#render-features [data-feature]") as unknown as ArrayLike<{ getAttribute(name: string): string | null; textContent: string | null }>;
    for (let k = 0; k < items.length; k++) {
      const item = items[k];
      const name = item?.getAttribute("data-feature");
      if (name) out[name] = { state: item?.getAttribute("data-state") ?? "", text: item?.textContent ?? "" };
    }
    return out;
  });
}

/** Every feature's state at `preset` on `backend`, as VISUAL_FEATURES says. */
function expectedFeatures(preset: Preset, backend: "webgpu" | "webgl2"): Record<string, string> {
  return Object.fromEntries((Object.keys(VISUAL_FEATURES) as VisualFeature[]).map((f) => [f, featureState(VISUAL_FEATURES[f], preset, backend)]));
}

const view = <T,>(page: Page, read: string): Promise<T> => page.evaluate(async (r) => {
  const v = (await window.cityCouncil.view) as unknown as Record<string, () => unknown>;
  return v[r]?.() as T;
}, read);

const tickOf = async (page: Page): Promise<number> => (await page.evaluate(() => window.cityCouncil.mirror.state?.tick)) ?? 0;

/** Sends a command with the clock held, runs the one step that applies it, and returns its outcome. */
async function heldCommand(page: Page, type: string, payload: unknown): Promise<{ ok: boolean; reason?: string }> {
  return page.evaluate(async ([type, payload]) => {
    const result = window.cityCouncil.sendCommand(type, payload);
    await window.cityCouncil.advance(1);
    return result;
  }, [type, payload] as const);
}

/** Opens the lab city on the variant's backend at Low, and checks it drew on the backend asked for. */
async function openLabCity(page: Page, info: TestInfo, variant: Variant): Promise<"webgpu" | "webgl2"> {
  const { bytes } = labCityFile();
  await openCity(page, bytes, { query: [variant.query, "preset=low", "debug"].filter((q) => q !== "").join("&"), name: "M5.5 walkthrough", timeout: 300_000 });
  const hasWebGpu = await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  // CI starts Chromium with a software WebGPU adapter (playwright.config.ts).
  if (variant.name === "webgpu" && process.env["CI"]) expect(hasWebGpu, "CI must have a WebGPU adapter").toBe(true);
  const want = variant.name === "webgpu" && hasWebGpu ? "webgpu" : "webgl2";
  if (variant.name === "webgpu" && !hasWebGpu) info.annotations.push({ type: "backend", description: "no WebGPU adapter in this browser; ran on the WebGL 2 fallback" });
  expect((await page.evaluate(() => window.cityCouncil.renderStatus()))?.backend).toBe(want);
  await page.locator("#view").focus();
  return want;
}

/** One run of the walkthrough: its page, where its pictures go, and what its steps found that later ones read. */
interface Walk {
  page: Page;
  info: TestInfo;
  variant: Variant;
  dir: string;
  backend: "webgpu" | "webgl2";
  camera: (scene: string, name: string) => LabCamera;
  timings: Record<string, number>;
  downtownCars: number;
  fixtureTick: number;
}

function walk(page: Page, info: TestInfo, variant: Variant): Walk {
  const { state: fixture } = labCityFile();
  const scenes = labCityScenes(fixture);
  return {
    page,
    info,
    variant,
    dir: `m5-5-${variant.name}`,
    backend: "webgl2",
    camera: (scene, name) => {
      const cam = scenes.find((s) => s.name === scene)?.cameras.find((c) => c.name === name);
      if (!cam) throw new Error(`the look lab has no camera ${scene}/${name}`);
      return cam;
    },
    timings: {},
    downtownCars: 0,
    fixtureTick: fixture.tick,
  };
}

/** Steps 1 to 4: the city opened at Low, each preset switched on, and the house street at Balanced. */
async function presetsAndHouses(w: Walk): Promise<void> {
  const { page, info, dir, camera, timings } = w;
  await test.step("1. open the city at ?preset=low: only Low's features are on, one pass with no post-processing, and a gradient sky with haze", async () => {
    w.backend = await openLabCity(page, info, w.variant);
    await presetOn(page, "low");
    await expect(page.locator("#sim-speed")).toHaveText("paused");
    expect(await page.evaluate(() => window.cityCouncil.motionClock())).toEqual({ seconds: 0, frozen: true });
    const list = await featureList(page);
    const want = expectedFeatures("low", w.backend);
    expect(Object.fromEntries(Object.entries(list).map(([f, l]) => [f, l.state]))).toEqual(want);
    for (const [f, s] of Object.entries(want)) {
      const entry = VISUAL_FEATURES[f as VisualFeature];
      if (s === "on") expect(typeof entry === "string" ? entry : entry.preset, f).toBe("low");
    }
    const pipeline = await view<{ on: boolean }>(page, "pipeline");
    expect(pipeline.on, "Low draws straight to the canvas, with no post-processing").toBe(false);
    const sky = await view<{ sky: string; haze: boolean }>(page, "sky");
    expect(sky).toMatchObject({ sky: "gradient", haze: true });
    await fly(page, camera("downtown", "corner"));
    const figures = await view<Figures>(page, "frameFigures");
    expect(figures.passes, "one scene pass, and the output").toBeLessThanOrEqual(presetBudgets.low.passes);
    expect(figures.fullScreenPasses).toBeLessThanOrEqual(presetBudgets.low.fullScreenPasses);
    await shot(page, info, dir, "01-low", true);
  });

  await test.step("2. switch to Balanced in the top bar: the sim keeps running and the frame keeps drawing while the shaders compile, and the switch lands", async () => {
    await page.evaluate(async () => {
      const v = await window.cityCouncil.view;
      window.m55Frames = 0;
      v.onFrame(() => {
        window.m55Frames = (window.m55Frames ?? 0) + 1;
      });
    });
    // Running at 1x through the compile, the city's own clock: the step reads that it moved, not how far.
    await page.getByRole("group", { name: "Game speed" }).getByRole("button", { name: "1x", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.cityCouncil.mirror.state?.speed)).toBe(1);
    const before = { tick: await tickOf(page), frames: await page.evaluate(() => window.m55Frames ?? 0) };
    const select = page.locator("#graphics-preset");
    await openSettings(page);
    const t0 = Date.now();
    await select.selectOption("balanced");
    // While it compiles, Low is still on screen.
    expect(await page.evaluate(() => document.body.dataset["preset"])).toBe("low");
    await page.locator("#settings-toggle").click();
    await page.setViewportSize(SMALL);
    await presetOn(page, "balanced");
    timings["switch to Balanced (s)"] = (Date.now() - t0) / 1000;
    const after = { tick: await tickOf(page), frames: await page.evaluate(() => window.m55Frames ?? 0) };
    // In software the compile takes seconds, and the ticks and frames counted across it show both kept going. A
    // compile that took under a tick could count none, so each waits for one more rather than holding a speed.
    await expect.poll(() => tickOf(page), { message: "the sim runs on at 1x through the switch" }).toBeGreaterThan(before.tick);
    await expect.poll(() => page.evaluate(() => window.m55Frames ?? 0), { message: "the page draws through the switch" }).toBeGreaterThan(before.frames);
    await fullSize(page);
    await page.getByRole("group", { name: "Game speed" }).getByRole("button", { name: "Pause", exact: true }).click();
    await expect(page.locator("#sim-speed")).toHaveText("paused");
    const list = await featureList(page);
    expect(Object.fromEntries(Object.entries(list).map(([f, l]) => [f, l.state]))).toEqual(expectedFeatures("balanced", w.backend));
    for (const f of ["skyLight", "toneMapping", "ambientOcclusion", "sunShadows", "physicalMaterials"]) expect(list[f]?.state, f).toBe("on");
    for (const f of ["reflections", "bloom", "rooms"]) expect(list[f]?.state, f).toBe("offAtPreset");
    const lighting = await view<{ skyLight: boolean; physical: boolean; shadows: boolean; cascades: unknown[] }>(page, "lighting");
    expect(lighting).toMatchObject({ skyLight: true, physical: true, shadows: true });
    expect(lighting.cascades.length).toBe(2);
    expect(await view<{ on: boolean; toneMapping: boolean; occlusion: boolean; bloom: boolean; reflections: boolean }>(page, "pipeline")).toMatchObject({ on: true, toneMapping: true, occlusion: true, bloom: false, reflections: false });
    await settle(page, { timeout: 300_000 });
    await shot(page, info, dir, "02-balanced", true);
    info.annotations.push({ type: "step 2", description: `Balanced on screen ${timings["switch to Balanced (s)"]} s after it was chosen; ${after.tick - before.tick} ticks and ${after.frames - before.frames} frames meanwhile` });
  });

  await test.step("3. switch to High: on WebGPU reflections, rooms behind the glass, bloom, waves and facade parts turn on; on WebGL 2 the features that need WebGPU stay off and say why", async () => {
    timings["switch to High (s)"] = (await choosePreset(page, "high")) / 1000;
    const list = await featureList(page);
    const want = expectedFeatures("high", w.backend);
    expect(Object.fromEntries(Object.entries(list).map(([f, l]) => [f, l.state]))).toEqual(want);
    for (const f of ["rooms", "bloom", "facadeParts", "denseProps", "longShadows"]) expect(list[f]?.state, f).toBe("on");
    const needsWebGpu = Object.entries(VISUAL_FEATURES).filter(([, e]) => typeof e !== "string" && e.webgpu).map(([f]) => f);
    expect(needsWebGpu).toEqual(expect.arrayContaining(["reflections", "waves"]));
    for (const f of needsWebGpu) {
      if (w.backend === "webgpu") expect(list[f]?.state, f).toBe("on");
      else {
        expect(list[f]?.state, f).toBe("offOnWebGL2");
        expect(list[f]?.text, f).toContain("needs WebGPU");
      }
    }
    expect((await view<{ reflections: boolean; bloom: boolean }>(page, "pipeline")).reflections).toBe(w.backend === "webgpu");
    // From downtown's corner, where step 1 left the camera.
    await shot(page, info, dir, "03-high-downtown");
  });

  await test.step("4. fly to the house street at Balanced: lawns, drives, paths, fences and hedges, street trees, lamp posts and hydrants, and cars parked in the drives", async () => {
    timings["back to Balanced (s)"] = (await choosePreset(page, "balanced")) / 1000;
    await fly(page, camera("houses", "street"));
    const props = await view<{ hydrants: number; parkedCars: number }>(page, "streetPropCounts");
    const decor = await view<{ trees: number; grass: number }>(page, "decorCounts");
    expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe("street");
    expect(props.hydrants, "hydrants on the sidewalks").toBeGreaterThan(0);
    expect(props.parkedCars, "cars parked in the drives").toBeGreaterThan(0);
    expect(decor.trees, "street and yard trees").toBeGreaterThan(0);
    const list = await featureList(page);
    for (const f of ["lotGround", "yardDetail", "yardTrees", "streetTrees", "roadProps", "hydrants", "parkedCars"]) expect(list[f]?.state, f).toBe("on");
    await shot(page, info, dir, "04-houses");
    info.annotations.push({ type: "step 4", description: `in view: ${props.hydrants} hydrants, ${props.parkedCars} parked cars, ${decor.trees} trees, ${decor.grass} grass tufts` });
  });
}

/** Steps 5 to 8: downtown, the factories, the highway and the shore at Balanced, where step 4 leaves the page. */
async function places(w: Walk): Promise<void> {
  const { page, info, dir, camera } = w;
  await test.step("5. fly to the downtown block: shopfronts, curtain walls, roof kits, worn asphalt and lighter sidewalks", async () => {
    const list = await featureList(page);
    for (const f of ["shopfronts", "facades", "flatRoofs", "roofKits", "roadSurfaces"]) expect(list[f]?.state, f).toBe("on");
    w.downtownCars = await fly(page, camera("downtown", "street"));
    await shot(page, info, dir, "05-downtown-street");
    await fly(page, camera("downtown", "roofs"));
    await shot(page, info, dir, "05-downtown-roofs");
  });

  await test.step("6. fly to the factory yard: metal sheds, a concrete yard, and smoke from a stack", async () => {
    expect((await featureList(page))["industrialMaterials"]?.state).toBe("on");
    await fly(page, camera("factories", "yard"));
    const smoke = await view<{ sources: number; puffs: number } | null>(page, "smoke");
    expect(smoke?.sources ?? 0, "smoke from the factories' stacks").toBeGreaterThan(0);
    expect(smoke?.puffs ?? 0).toBeGreaterThan(0);
    await shot(page, info, dir, "06-factories");
    info.annotations.push({ type: "step 6", description: `${smoke?.sources} stacks smoking, ${smoke?.puffs} puffs` });
  });

  await test.step("7. fly to the highway: the elevated stretch, its pillars and the tunnel mouth in the new materials; traffic in paint and glass", async () => {
    expect((await featureList(page))["carPaint"]?.state).toBe("on");
    await fly(page, camera("highway", "elevated"));
    await shot(page, info, dir, "07-highway-elevated");
    await fly(page, camera("highway", "tunnel"));
    await shot(page, info, dir, "07-highway-tunnel");
    // The lab city's trips stay inside it: none comes in from the outside connection, so its highways carry no
    // traffic, and the cars in paint and glass are downtown's, counted and pictured in step 5.
    expect(w.downtownCars, "traffic downtown, in paint and glass").toBeGreaterThan(0);
    info.annotations.push({ type: "step 7", description: `no traffic on the lab city's highways, whose trips stay in the city; ${w.downtownCars} cars at downtown's street camera` });
  });

  await test.step("8. fly to the shore: the water is tinted by depth and the sun glints on it", async () => {
    expect(await view<string>(page, "water")).toBe("ripple");
    await fly(page, camera("shore", "bridge"));
    await shot(page, info, dir, "08-shore-balanced");
  });

}

/**
 * Runs `step`, and when it fails adds what the GPU reported to the error. A lost device draws nothing more and the
 * canvas keeps its last picture, so a check that the picture moved sees 0 pixels change, and a capture can fail
 * outright (#792): the GPU's own words say which.
 */
async function withGpuTrouble(page: Page, info: TestInfo, step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (e) {
    const trouble = await view<string[]>(page, "gpuTrouble").catch((read: unknown) => [`could not ask the view: ${String(read)}`]);
    if (trouble.length > 0 && e instanceof Error) {
      e.message += `\n\nThe GPU reported: ${trouble.join("; ")}`;
      info.annotations.push({ type: "GPU trouble", description: trouble.join("; ") });
    }
    throw e;
  }
}

/** Steps 9 and 10 on the city as steps 1 to 8 left it, or as opened: life at High, and the bands at each preset. */
async function lifeAndBands(w: Walk): Promise<void> {
  const { page, info, dir, camera, timings } = w;
  await test.step("9. at High: clouds drift with their shadows, trees sway and on WebGPU the waves move; with the clock frozen, two frames a second apart are the same picture", async () => {
    await withGpuTrouble(page, info, async () => {
      timings["back to High (s)"] = (await choosePreset(page, "high")) / 1000;
      const noise = NOISE_PIXELS[w.backend] ?? 0;
      const list = await featureList(page);
      for (const f of ["clouds", "smoke", "swayingTrees"]) expect(list[f]?.state, f).toBe("on");
      expect(await view<string>(page, "water")).toBe(w.backend === "webgpu" ? "waves" : "ripple");
      for (const [name, cam] of [["houses", camera("houses", "street")], ["shore", camera("shore", "bridge")]] as const) {
        await page.evaluate(() => window.cityCouncil.freezeClock(0));
        await fly(page, cam);
        expect(await page.evaluate(() => window.cityCouncil.motionClock())).toEqual({ seconds: 0, frozen: true });
        const first = await shot(page, info, dir, `09-${name}-high-still`);
        // A frozen second is checked on the houses, under the clouds and among the trees; the shore shows the waves move.
        let still = 0;
        if (name === "houses") {
          await page.waitForTimeout(1000);
          const again = await canvasShot(page);
          still = first.equals(again) ? 0 : await differingPixels(page, first, again);
          expect(still, `the frozen ${name} a second later is the same picture`).toBeLessThanOrEqual(noise);
        }
        await page.evaluate((s) => window.cityCouncil.freezeClock(s), MOVED);
        await settle(page, { timeout: 300_000 });
        await frames(page, 2);
        // A software WebGPU canvas can hand the screenshot the frame before the clock moved for a while after the new one is
        // drawn (#792), so the picture is read again until it shows the move, for up to a minute.
        let across: number;
        const end = Date.now() + 60_000;
        do {
          across = await differingPixels(page, first, await canvasShot(page));
          if (across > 5 * noise + 500) break;
          await frames(page, 2);
        } while (Date.now() < end);
        await shot(page, info, dir, `09-${name}-high-${MOVED}-seconds-on`);
        expect(across, `the ${name} ${MOVED} seconds on are not the ${name} before`).toBeGreaterThan(5 * noise + 500);
        info.annotations.push({ type: "step 9", description: `${name}: ${across} pixels moved in ${MOVED} s of the clock, ${still} differed in a frozen second` });
      }
    });
    await page.evaluate(() => window.cityCouncil.freezeClock(0));
  });

  await test.step("10. zoom out through the district band to the city band at each preset: draw calls and triangles stay inside frame-budgets.json in each band", async () => {
    const midZ = (DOWNTOWN.z0 + DOWNTOWN.z1) / 2;
    const g = groundAt(GATE.x, midZ);
    const poses: Record<Band, [Vec3, Vec3]> = {
      street: [[GATE.x, g + 190, midZ + 170], [GATE.x, g, midZ]],
      district: [[GATE.x, g + 1300, midZ + 900], [GATE.x, g, midZ]],
      city: [[6000, 8400, 15_800], [6000, 0, 5600]],
    };
    const measured: Record<string, Figures> = {};
    for (const preset of PRESETS) {
      await choosePreset(page, preset);
      for (const band of BANDS) {
        const [p, t] = poses[band];
        await pose(page, p, t);
        expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe(band);
        const f = await view<Figures>(page, "frameFigures");
        measured[`${preset}, ${band}`] = f;
        expect.soft(f.drawCalls, `${preset} in the ${band} band: draw calls`).toBeLessThanOrEqual(bandBudgets[band][preset].drawCalls);
        expect.soft(f.triangles, `${preset} in the ${band} band: triangles`).toBeLessThanOrEqual(bandBudgets[band][preset].triangles);
        expect.soft(f.passes, `${preset}: passes`).toBeLessThanOrEqual(presetBudgets[preset].passes + (w.backend === "webgpu" && preset === "high" ? 6 : 0));
        if (preset === "balanced" && band !== "street") await shot(page, info, dir, `10-${band}-band-balanced`);
      }
    }
    const report = Object.entries(measured).map(([k, f]) => `${k}: ${f.drawCalls} draw calls, ${Math.round(f.triangles / 1000)}k triangles, ${f.passes} passes`);
    info.annotations.push({ type: "step 10", description: report.join("; ") });
    console.log(`M5.5 walkthrough on ${w.backend}, step 10:\n  ${report.join("\n  ")}`);
  });

}

/**
 * Steps 11 to 14 on the city as steps 9 and 10 left it, or as opened: a building site, the interface, a reload and
 * the replay, at Balanced, the default preset, which the page keeps for step 13's reload.
 */
async function siteInterfaceAndReload(w: Walk): Promise<void> {
  const { page, info, dir, timings, fixtureTick } = w;
  await test.step("11. zone a lot and watch a building go up: the construction site is in the new look", async () => {
    await choosePreset(page, "balanced");
    // A street south from the building site's street, zoned for houses at density 2 on both sides, on the held clock.
    const from = { x: SITE_STREET.x, z: SITE_STREET.z1 };
    const to = { x: SITE_STREET.x, z: SITE_STREET.z1 + 120 };
    await page.evaluate(() => window.cityCouncil.holdClock());
    expect(await heldCommand(page, "BuildRoad", { from, to, type: "street" })).toMatchObject({ ok: true });
    const zonedAt = await tickOf(page);
    for (const side of [-1, 1]) {
      const x = from.x + side * 25;
      expect(await heldCommand(page, "ZoneCells", { zone: "residential", density: 2, rects: [{ from: { x, z: from.z + 8 }, to: { x, z: to.z - 8 }, width: 38 }] })).toMatchObject({ ok: true });
    }
    expect(await heldCommand(page, "SetSpeed", { speed: 1 })).toMatchObject({ ok: true });
    const g = groundAt(from.x, (from.z + to.z) / 2);
    await pose(page, [from.x + 70, g + 45, (from.z + to.z) / 2 + 90], [from.x, g + 6, (from.z + to.z) / 2]);
    // Day by day until a building on the new street has started, then 40 ticks on, a third of the way up. Read from
    // what the page draws under construction there, not from the sim's rows, so the building site's own street, zoned
    // last in the lab city and still building, does not count.
    const area = { x0: from.x - 50, x1: from.x + 50, z0: from.z, z1: to.z };
    const risingOnStreet = async () => {
      await settle(page, { timeout: 300_000 });
      return page.evaluate(async (a) => {
        let n = 0;
        (await window.cityCouncil.view).forEachRising((x, _y, z) => {
          if (x >= a.x0 && x <= a.x1 && z >= a.z0 && z <= a.z1) n++;
        });
        return n;
      }, area);
    };
    // In steps of a fifth of a day, not a day (#929): the sim ran through steps 1 to 10, so the street is zoned at a
    // tick that depends on the runner's speed, and a building that started early in a whole day was more than 80 ticks
    // up when first seen, and done (CONSTRUCTION.ticks, 120) 40 ticks on. Seen within 20 ticks, it is at most 60 up.
    const STEP = DAY / 5;
    expect(STEP + 40, "a building first seen is still going up 40 ticks on").toBeLessThan(CONSTRUCTION.ticks);
    let rising = 0;
    for (let t = 0; t < 30 * DAY && rising === 0; t += STEP) {
      await page.evaluate((n) => window.cityCouncil.advance(n), STEP);
      rising = await risingOnStreet();
    }
    expect(rising, "a building went up on the new street within 30 game days").toBeGreaterThan(0);
    await page.evaluate((n) => window.cityCouncil.advance(n), 40);
    rising = await risingOnStreet();
    expect(rising, "still going up 40 ticks on").toBeGreaterThan(0);
    expect(Number(await page.evaluate(() => document.body.dataset["scaffolds"] ?? 0))).toBeGreaterThan(0);
    info.annotations.push({ type: "step 11", description: `${rising} buildings going up on the new street, zoned at tick ${zonedAt}` });
    await shot(page, info, dir, "11-building-site");
    expect(await heldCommand(page, "SetSpeed", { speed: 0 })).toMatchObject({ ok: true });
    await page.evaluate(() => window.cityCouncil.releaseClock());
    await expect(page.locator("#sim-speed")).toHaveText("paused");
  });

  await test.step("12. the top bar, the build bar, the panels, the legends and the city menu are in one style, and every font size is on the type scale", async () => {
    const sizes = async () =>
      page.evaluate(() => {
        const seen: Record<string, number> = {};
        const all = document.querySelectorAll("#ui *") as unknown as ArrayLike<{ textContent: string | null; checkVisibility?(): boolean; childNodes: ArrayLike<{ nodeType: number; textContent: string | null }> }>;
        for (let k = 0; k < all.length; k++) {
          const el = all[k];
          if (!el || (el.checkVisibility && !el.checkVisibility())) continue;
          let own = false;
          for (let c = 0; c < el.childNodes.length; c++) if (el.childNodes[c]?.nodeType === 3 && (el.childNodes[c]?.textContent ?? "").trim() !== "") own = true;
          if (!own) continue;
          const size = (globalThis as unknown as { getComputedStyle(e: unknown): { fontSize: string } }).getComputedStyle(el).fontSize;
          seen[size] = (seen[size] ?? 0) + 1;
        }
        return seen;
      });
    await fullSize(page);
    const off: string[] = [];
    const check = async (where: string) => {
      for (const size of Object.keys(await sizes())) if (!TYPE_SCALE.includes(Number.parseFloat(size))) off.push(`${size} in ${where}`);
    };
    await check("the top bar, the dock and the corner cards");
    await shot(page, info, dir, "12-interface", true);
    await settingsButton(page, "City");
    await expect(page.getByRole("region", { name: "City menu" })).toBeVisible();
    await check("the city menu");
    await shot(page, info, dir, "12-city-menu", true);
    await settingsButton(page, "City");
    const info_views = page.locator("#info-views");
    if ((await info_views.getAttribute("aria-expanded")) !== "true") await info_views.click();
    await page.locator("#overlay-landValue").click();
    await expect(page.locator("#overlay-landValue")).toHaveAttribute("aria-pressed", "true");
    await check("the land value legend");
    if ((await info_views.getAttribute("aria-expanded")) !== "true") await info_views.click();
    await page.locator("#overlay-landValue").click();
    await expect(page.locator("#overlay-landValue")).toHaveAttribute("aria-pressed", "false");
    if (await page.locator("#settings-menu").isVisible()) await page.locator("#settings-toggle").click();
    expect(off, "every font size the page shows is on the type scale").toEqual([]);
  });

  let saved: { hash: string; tick: number } = { hash: "", tick: 0 };
  await test.step("13. reload the page: the preset is kept, the city opens behind the loading screen, and Balanced is on when it comes down", async () => {
    const menu = page.getByRole("region", { name: "City menu" });
    await settingsButton(page, "City");
    await expect(menu).toBeVisible();
    const tick = await tickOf(page);
    await menu.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("#save-status")).toContainText(`tick ${tick} at`);
    await settingsButton(page, "City");
    if (await page.locator("#settings-menu").isVisible()) await page.locator("#settings-toggle").click();
    saved = await page.evaluate(() => window.cityCouncil.downloadCity());
    const id = (await page.evaluate(() => window.cityCouncil.saves.status))?.city.id;
    // Each preset the page shows, from before its first frame. The document, since it has no element yet.
    await page.addInitScript(() => {
      const seen: string[] = [];
      window.m55Presets = seen;
      new MutationObserver(() => {
        const now = document.body.dataset["preset"] ?? "";
        if (now !== "" && seen.at(-1) !== now) seen.push(now);
      }).observe(document, { attributes: true, subtree: true, attributeFilter: ["data-preset"] });
    });
    // The address without `?preset=`, which forces a preset and would hide the kept one: a player's address has none.
    const address = new URL(page.url());
    address.searchParams.delete("preset");
    await page.setViewportSize(SMALL);
    const t0 = Date.now();
    await page.goto(address.toString());
    await cityReady(page, 300_000);
    await hideNotes(page);
    const status = await page.evaluate(() => window.cityCouncil.saves.status);
    expect(status?.loadedFrom).toBe("latest save");
    expect(status?.city.id).toBe(id);
    expect(status?.loadedTick).toBe(tick);
    expect(await page.evaluate(() => document.body.dataset["loadingStages"])).toContain("view");
    await presetOn(page, "balanced");
    timings["reload to Balanced (s)"] = (Date.now() - t0) / 1000;
    expect(await page.evaluate(() => document.body.dataset["presetSource"])).toBe("player");
    expect(await page.evaluate(() => window.m55Presets)).toEqual(["low", "balanced"]);
    expect(await page.evaluate(() => window.cityCouncil.downloadCity())).toEqual(saved);
    await settle(page, { timeout: 300_000 });
    await shot(page, info, dir, "13-after-reload", true);
  });

  await test.step("14. a replay of the command log from the same seed gives the page's state hash in Node", async () => {
    const menu = page.getByRole("region", { name: "City menu" });
    await settingsButton(page, "City");
    await expect(menu).toBeVisible();
    const [file] = await Promise.all([page.waitForEvent("download"), menu.locator("#download-city").click()]);
    const path = info.outputPath("replay", file.suggestedFilename());
    await file.saveAs(path);
    await settingsButton(page, "City");
    const { header, state, pagedLog } = deserialize(new Uint8Array(readFileSync(path)));
    expect(header.seed).toBe(SEED);
    expect(header.tick).toBe(saved.tick);
    const log: LogEntry[] = [...pagedLog, ...state.log];
    // As Node grew the lab city and the page ran it: every bar held full from the first tick to the last.
    const replayed = holdDemand(FULL_DEMAND, () => replayFrom(labCityBase(), log, header.tick));
    const hash = hashState(replayed);
    expect(hash).toBe(hashState(state));
    expect(hash).toBe(saved.hash);
    const fromPage = log.filter((e) => e.tick >= fixtureTick).length;
    info.annotations.push({ type: "step 14", description: `seed ${header.seed}, ${log.length} commands, ${fromPage} of them the page's, tick ${header.tick}, hash ${hash}, snapshot version ${SNAPSHOT_VERSION}, protocol ${PROTOCOL_VERSION}` });
    info.annotations.push({ type: "timings", description: Object.entries(timings).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", ") });
  });
}

const WEBGPU = { name: "webgpu", query: "" } as const satisfies Variant;
const WEBGL = { name: "webgl", query: "webgl" } as const satisfies Variant;

// On WebGL 2 the fourteen steps take about 7.5 minutes on a 4-core container. On software WebGPU they took 35
// there, so WebGPU is four tests, each on a runner of its own (scripts/ci-plan.mjs), the later three opening
// the city again: a slow runner takes twice as long, and each must stay inside a third of its job. Steps 1 to 8
// were one test until #909: on an EPYC 7763 they need about 28 minutes, which only fitted its 26 while the GPU
// watchdog killed the GPU process in step 4 and steps 5 to 8 drew nothing (#906 turned the watchdog off).
test("M5.5 walkthrough on WebGL", async ({ page }, info) => {
  const w = walk(page, info, WEBGL);
  await presetsAndHouses(w);
  await places(w);
  await lifeAndBands(w);
  await siteInterfaceAndReload(w);
});

/** Opens the city again at ?preset=low for a WebGPU test that starts past step 1. */
async function reopen(w: Walk): Promise<void> {
  await test.step("open the city at ?preset=low, as step 1 does", async () => {
    w.backend = await openLabCity(w.page, w.info, WEBGPU);
    await presetOn(w.page, "low");
    await expect(w.page.locator("#sim-speed")).toHaveText("paused");
  });
}

test("M5.5 walkthrough on WebGPU, the presets and the houses", async ({ page }, info) => {
  await presetsAndHouses(walk(page, info, WEBGPU));
});

test("M5.5 walkthrough on WebGPU, downtown, the factories, the highway and the shore", async ({ page }, info) => {
  const w = walk(page, info, WEBGPU);
  await reopen(w);
  await test.step("switch to Balanced, as step 4 leaves the page", async () => {
    await choosePreset(w.page, "balanced");
  });
  await places(w);
});

test("M5.5 walkthrough on WebGPU, life and the bands", async ({ page }, info) => {
  const w = walk(page, info, WEBGPU);
  await reopen(w);
  await lifeAndBands(w);
});

test("M5.5 walkthrough on WebGPU, a building site, the interface and the reload", async ({ page }, info) => {
  const w = walk(page, info, WEBGPU);
  await reopen(w);
  await siteInterfaceAndReload(w);
});
