// The renderer: three.js WebGPURenderer with the WebGL 2 backend as the
// fallback, a fixed-daylight scene, the chunked terrain, the water plane,
// the roads, the decorative trees and grass, the zoning overlay and the
// buildings.
//
// The render loop runs on the browser's frame clock and never waits on the
// sim. It reads the mirror; it does not drive the sim.

import {
  Frustum,
  type LOD,
  Matrix4,
  Group,
  Mesh,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  Vector2,
  WebGPURenderer,
  type Camera,
} from "three/webgpu";
import { heightAt, type StopState, type Terrain } from "@city-council/sim";
import { BUILDINGS, BUILDING_PARTS, BUS_STOPS, CARS, CELLS, FRAME_TIME_WINDOW, COVERED_BUILD_MS, PRESET_BENCHMARK, ROADS, STREET_PROPS, TERRAIN_LODS, featureOn, type Backend } from "./config";
import type { Ray } from "../camera/pick";
import type { ZoomBand } from "../camera/zoom-band";
import { createBusLayer, type BusDraw } from "./bus-meshes";
import { createCarLayer, type CarDraw } from "./car-meshes";
import { createCyclistLayer, type CyclistDraw } from "./cyclist-meshes";
import { createWalkerLayer, type WalkerDraw } from "./walker-meshes";
import { createBuildingLayer, setBlockShade, type BuildingLayer, type BuildingSource, type BuildingStats } from "./building-meshes";
import { createCellLayer, type CellLayer, type CellSource, type CellStats } from "./cell-meshes";
import type { CellColouring } from "./cell-geometry";
import { createDecorLayer, type DecorLayer, type DecorLook } from "./decor-meshes";
import { joinInstances } from "./decor";
import { createStreetPropLayer, type StreetPropLayer, type StreetPropLook } from "./street-prop-meshes";
import { createBuildingPartLayer, type BuildingPartLayer, type PartLook } from "./building-part-meshes";
import { setRoofs } from "./roofs";
import { setGroundCover } from "./ground-cover";
import { setRoadSurfaces } from "./road-materials";
import { setFacades, setRooms } from "./facades";
import { setBuildingMaterials } from "./building-materials";
import { watchFrameFigures, type FrameFigures } from "./frame-figures";
import { findCasters, frameSignature } from "./frame-signature";
import { createLighting, skyColour, standInScene, type LightingReport, type ShadowCasters } from "./lighting";
import { createMotionClock, type MotionClock } from "./motion-clock";
import { createGpuTimer, type GpuTimeReport } from "./gpu-timer";
import { createPipeline, startNodeFrame, type FramePipeline, type PipelineReport } from "./pipeline";
import { createSky, type SkyReport } from "./sky";
import { createSkyEnvironment } from "./sky-light";
import type { LitMaterial } from "./materials";
import { createWater, waterTime, type Water, type WaterLook } from "./water";
import { cloudsShown, motionTime } from "./clouds";
import { createSmoke, type Smoke, type SmokeStats } from "./smoke";
import { createBusStopLayer, type BusStopLayer } from "./bus-stop-meshes";
import type { StopPlace } from "./bus-stops";
import { createYardGoodsLayer, type YardGoodsLayer } from "./yard-goods-meshes";
import { swayCentre, swayShown } from "./trees";
import { framePixelRatio, type Preset } from "./presets";
import { neighbourhood, type RoadNet } from "./road-geometry";
import { NORTH_AMERICAN } from "../theme/north-american";
import { createRoadLayer, type JunctionMarks, type RoadLayer, type RoadStats } from "./road-meshes";
import { surfaceHeightAt } from "./terrain-chunks";
import { createTerrainLods } from "./terrain-lod";
import { createTerrainMaterial } from "./terrain-material";

export type { Backend } from "./config";

/** What the render loop reports, for the debug readout. */
export interface FrameStats {
  /** Mean time between frames over the last window, in ms. */
  frameMs: number;
  /** Frames per second implied by `frameMs`. */
  fps: number;
  drawCalls: number;
  triangles: number;
  /**
   * Whether this frame was drawn. Always true for a player, but behind the
   * loading screen (`View.setCovered`). Under the test
   * switch's cheap frames a frame where nothing changed is skipped, and the
   * canvas keeps the last one drawn.
   */
  drawn: boolean;
}

export interface View {
  backend: Backend;
  renderer: WebGPURenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  /**
   * Places the camera at `position`, looking at `target`, both in world
   * metres. Raw: bypasses the camera rig and its limits. For tests.
   */
  setCamera(position: readonly [number, number, number], target: readonly [number, number, number]): void;
  /** Builds the terrain chunks and water for a map, replacing any already shown. */
  showTerrain(terrain: Terrain): void;
  /**
   * The one clock for everything on screen that moves on its own (M5.5-01):
   * real seconds, moved on by each frame unless the game is paused or a
   * test stands it still.
   */
  clock: MotionClock;
  /**
   * Called before each frame is drawn, with the seconds since the last one
   * and the seconds the motion clock moved in them: what a thing that moves
   * on its own moves by.
   */
  onBeforeFrame(listener: (seconds: number, moved: number) => void): void;
  /** Called after each frame with the latest stats. */
  onFrame(listener: (stats: FrameStats) => void): void;
  /** Chunks drawn at each level of detail in the last frame, nearest level first. */
  lodCounts(): number[];
  /** Trees and grass tufts drawn in the last frame. */
  decorCounts(): { trees: number; grass: number };
  /** Hydrants and parked cars drawn now (M5.5-10): the street band only, at Balanced and High. */
  streetPropCounts(): { hydrants: number; parkedCars: number };
  /** The gores, painted gores, ring islands and yield ends of the roads shown, counted over the whole network (M5.6-18). */
  junctionMarks(): JunctionMarks;
  /** Draws a road network from scratch, as after a snapshot. Call after `showTerrain`. */
  showRoads(net: RoadNet): void;
  /** Redraws what a delta's changed road rows touch. Returns the chunks rebuilt. */
  updateRoads(nodeIds: readonly number[], segIds: readonly number[]): number[];
  /** Draws the bus stops of `list` on the roads of `net` (M6-05), only those that changed or whose roads did. Call after `showRoads` or `updateRoads`. */
  showStops(net: RoadNet, list: StopState): void;
  /** Bus stop `id` as drawn, or null. */
  stopPlace(id: number): StopPlace | null;
  /** Where a stop `along` eighths of a metre from node A of segment `seg` would be drawn, or null off the ground. */
  stopPlaceAt(net: RoadNet, seg: number, along: number): StopPlace | null;
  /** The bus stop whose sign or shelter `ray` meets first, no further than `limit`, or -1. */
  pickStop(ray: Ray, limit?: number): number;
  /** Bus stop signs and shelters drawn now. */
  stopCounts(): { signs: number; shelters: number };
  /** Whether the preset on screen draws bus shelters. */
  stopShelters(): boolean;
  /** Shows the road layers for a zoom band, with the camera `height` metres over the ground. */
  setZoomBand(band: ZoomBand, height: number): void;
  /**
   * The underground view on or off (M5-09): buildings and their smoke, trees and
   * street furniture hidden, the terrain faded, tunnels drawn in full and the
   * other roads as their kerbs. The page's alone: the sim never sees it.
   */
  setUnderground(on: boolean): void;
  roadStats(): RoadStats | null;
  /**
   * Each road segment's traffic colour (issue #482), as traffic-colours.ts
   * writes them: four floats a segment id for the first `segments`. Kept,
   * and given to the roads again when a new map is shown. Builds no geometry.
   */
  setTraffic(colours: Float32Array, segments: number): void;
  /** Whether the traffic overlay is on, which shows the traffic colour in the street band too. */
  setTrafficOverlay(on: boolean): void;
  /** Whether the traffic colour shows on the roads now, and segment `seg`'s colour as the shaders read it. For the page and tests. */
  trafficShown(): boolean;
  /** Segment `seg`'s traffic colour in direction `dir`, A to B unless given (#568), as the road shaders read it. For tests. */
  trafficTexel(seg: number, dir?: number): [number, number, number, number] | null;
  /**
   * The zoning overlay (issue M2-06). `cellSource` is where it reads cells,
   * the mirror. Set it before `showTerrain`.
   */
  setCellSource(source: CellSource): void;
  /** Shows or hides the zoning overlay. */
  setCellsVisible(on: boolean): void;
  /** What the overlay colours cells by: their zoning, or their land value (issue M3-18). */
  setCellColouring(colouring: CellColouring): void;
  /** The land values of these chunks, or of every chunk with no list, may have changed though their cells did not. */
  revalueCells(chunks?: readonly number[]): void;
  /** Redraws the cells of every chunk, as after a snapshot, over the next frames. */
  showCells(): void;
  /** Redraws the cells of the chunks a delta changed, over the next frames. */
  updateCells(chunks: readonly number[]): void;
  cellStats(): CellStats | null;
  /**
   * The buildings (issue M2-12). `source` is where they are read from, the
   * mirror. Set it before `showTerrain`.
   */
  setBuildingSource(source: BuildingSource): void;
  /** The chunk's buildings' form shown whole, or null. For tests. */
  buildingForm(chunk: number): "full" | "simple" | "box" | "flat" | null;
  /** Draws every chunk's buildings in `form`, or with null as the camera says. For tests (M5.5-14). */
  forceBuildingForm(form: "full" | "simple" | "box" | "flat" | null): void;
  /** Draws every building again, as after a snapshot, over the next frames. */
  showBuildings(): void;
  /**
   * Brings the buildings in line with a delta: every building in the chunks
   * whose roads changed is placed again, and in `changed` only the
   * buildings that came or went are written. `ids` are the buildings the
   * delta carried: the chunks they were drawn in and are in now are
   * brought up to date too, for a delta whose road change left the
   * mirror unable to say where they are.
   */
  updateBuildings(roadChunks: readonly number[], changed: readonly number[], ids: readonly number[]): void;
  buildingStats(): BuildingStats | null;
  /** How many building chunks within `radius` metres of the camera, across the ground, wait to be read (#327). */
  buildingsPendingNear(radius: number): number;
  /** The building whose drawn box the ray enters first, or -1 (issue 116). */
  pickBuilding(ray: Ray, limit?: number, skip?: (id: number) => boolean): number;
  /** Changes whenever a chunk's buildings change form, so a pick made before is stale. */
  buildingFormVersion(): number;
  /** The middle of the top of building `id` as drawn, or null. */
  buildingTop(id: number): { x: number; y: number; z: number } | null;
  /** Calls `fn` with where each building drawn under construction stands (issue M3-19). */
  forEachRising(fn: (x: number, y: number, z: number) => void): void;
  /** Calls `fn` with the id and place of each building in the chunks within about `radius` metres of (x, z) (M5-20). */
  forEachBuildingNear(x: number, z: number, radius: number, fn: (id: number, x: number, y: number, z: number) => void): void;
  /**
   * The game tick to draw buildings at, for those under construction (issue
   * 136). Null draws every building finished.
   */
  setGameTick(tick: number | null): void;
  /** Whether the game runs: while it is paused the motion clock stands, and with it the water, clouds, smoke and trees. */
  setRunning(on: boolean): void;
  /** The colours building `id` is drawn in, as sRGB hex, or null. For tests. */
  buildingTint(id: number): { wall: number; roof: number; trim: number } | null;
  /** Building `id`'s use as drawn (building-lod.ts, `IN_USE`, `VACANT`, `ABANDONED`), or null if it is not drawn (issue M3-17). */
  buildingUse(id: number): number | null;
  /**
   * The cars on screen (M5-19), drawn below `CARS.highest` and fading out
   * above `CARS.fadeFrom` (#547), and not in the underground view. Where they are comes from outside the renderer.
   */
  setCars(cars: readonly CarDraw[]): void;
  /** Cars drawn in the last frame. */
  carCount(): number;
  /** The buses on screen (M6-14, cars/buses.ts): buses in the street band, bars in the district band, and none above it or in the underground view. */
  setBuses(buses: readonly BusDraw[]): void;
  /** Buses and bars drawn in the last frame. */
  busCounts(): { buses: number; bars: number };
  /** The people on the sidewalks (M6-15), in the street band and not in the underground view. Who they are and where comes from outside the renderer. */
  setWalkers(walkers: readonly WalkerDraw[]): void;
  /** People drawn in the last frame. */
  walkerCount(): number;
  /** The people on bikes (M6-16), as the people on foot. */
  setCyclists(cyclists: readonly CyclistDraw[]): void;
  cyclistCount(): number;
  /**
   * Counts what the next frame of the animation loop draws (M5.5-01):
   * passes, full-screen passes, render target bytes, draw calls and
   * triangles. That frame is drawn even under cheap frames, and draws every
   * shadow map, which other frames draw only when they changed, so the
   * figures are a frame's at its dearest. For the look lab and the budgets.
   */
  frameFigures(): Promise<FrameFigures>;
  /** Switches the lighting to a graphics preset once its shaders are compiled. */
  setPreset(preset: Preset): Promise<void>;
  /** The lighting on screen: its preset and its shadows. */
  lighting(): LightingReport;
  /** For tests: the preset on screen with or without the sun's shadows, nothing else changed (Lighting.showShadows). */
  showShadows(on: boolean): void;
  /** The sky on screen and whether the haze is on (M5.5-03). */
  sky(): SkyReport;
  /** What the render pipeline does at the preset on screen (M5.5-04). */
  pipeline(): PipelineReport;
  /** Which water is drawn (M5.5-06): Low's flat water, Balanced's ripple or High's waves, or null before a map is shown. */
  water(): WaterLook | null;
  /** The smoke and steam drawn now (M5.5-15), or null before a map. */
  smoke(): SmokeStats | null;
  /** The trailers and containers drawn now in industrial yards (M5.7-16). */
  yardGoodsCounts(): { trailers: number; containers: number };
  /** Buildings' jobs filled in `chunks`, or every chunk's trade figures with none given, changed: the trailers, containers and smoke follow them (M5.7-16). */
  refreshFreight(chunks?: readonly number[]): void;
  /** The GPU's time for a frame and for its full-screen passes, averaged over a few seconds (gpu-timer.ts), or why it is not measured. */
  gpuTime(): GpuTimeReport;
  /**
   * What the GPU reported going wrong since the view was made: a lost device
   * and uncaptured errors (an out-of-memory among them), oldest first, at
   * most GPU_TROUBLE_KEPT. Empty when all is well. A lost device draws
   * nothing more, and the canvas keeps its last picture (#792).
   */
  gpuTrouble(): string[];
  /** Whether the GPU device is lost, after which a shader compile may never end. */
  deviceLost(): boolean;
  /**
   * The first-run benchmark: draws the current view into an offscreen
   * target as the preset on screen draws it, through the render pipeline
   * above Low, waits for the GPU, and returns the mean milliseconds per draw.
   * See PRESET_BENCHMARK.
   */
  benchmark(): Promise<number>;
  /**
   * Whether every build queue is empty: no chunk of buildings, cells or
   * decoration waits to be built and no building fade is under way. It
   * describes the view as of the last frame or flush: after a camera move
   * it is stale until the next. The canvas carries it as
   * `data-render-settled` after each frame.
   */
  settled(): boolean;
  /**
   * Says whether the loading screen covers the view. While it does, the loop
   * draws nothing, since nobody sees it: each frame spends `COVERED_BUILD_MS`
   * on each build queue in place of its own few milliseconds, and ends fades
   * at once. Off from the start.
   */
  setCovered(on: boolean): void;
  /** Resolves once the shaders last asked for off the frame loop, for what a preset draws nearer the ground, are built. */
  warmed(): Promise<void>;
  /**
   * Only with `?flush`, for tests (issue #223): builds every pending
   * building, cell and decoration chunk now, with no budget, shows each
   * chunk's buildings in the form it wants without the fade, builds the
   * forms kept ahead for a later zoom, as frames with time left would, and
   * draws once. Players get the per-frame budget.
   */
  flush?: () => void;
}

/** Two decoration masks as one: a cell either masks is masked. */
function joinMasks(a: Uint8Array | null, b: Uint8Array | null): Uint8Array | null {
  if (!a) return b;
  if (!b) return a;
  const out = new Uint8Array(a.length);
  for (let k = 0; k < a.length; k++) out[k] = (a[k] ?? 0) | (b[k] ?? 0);
  return out;
}

/** True when the page asks for the WebGL 2 backend with `?webgl`. */
export function wantsWebGL(search: string): boolean {
  return new URLSearchParams(search).has("webgl");
}

/** How many GPU troubles `View.gpuTrouble` keeps: the first few say what went wrong, the rest repeat it. */
const GPU_TROUBLE_KEPT = 10;

/** Rounds of building `View.flush` runs at most before it draws, settled or not. */
const FLUSH_ROUNDS = 8;

/** Test hooks a page asks for in its query: `?flush` adds `View.flush`. */
export function viewOptions(search: string): { flush: boolean } {
  return { flush: new URLSearchParams(search).has("flush") };
}

/**
 * `cheapFrames` is the test switch's (test-switch.ts, issue #226): no
 * antialiasing, a pixel ratio of 1, and a frame drawn only when something
 * changed or is animating, with the motion clock standing still.
 * `frozenClock` is the switch's too (M5.5-01): the seconds the clock stands
 * at from the start, or null. A player's page has both off.
 */
export async function createView(canvas: HTMLCanvasElement, forceWebGL: boolean, options: { flush: boolean; cheapFrames?: boolean; frozenClock?: number | null } = { flush: false }): Promise<View> {
  const cheapFrames = options.cheapFrames ?? false;
  // Before any layer makes its materials or the theme builds a model.
  const clock = createMotionClock({ frozenAt: options.frozenClock ?? null, cheapFrames });
  const useWebGL = forceWebGL || !("gpu" in navigator);
  // trackTimestamp times each pass on the GPU where the browser offers it (gpu-timer.ts).
  const renderer = new WebGPURenderer({ canvas, antialias: !cheapFrames, forceWebGL: useWebGL, trackTimestamp: true });
  /** The preset on screen, once its switch has landed, for what a new map draws (the water, M5.5-06). */
  let shownPreset: Preset = "low";
  let density = window.devicePixelRatio;
  const pixelRatio = () => (cheapFrames ? 1 : framePixelRatio(shownPreset, window.innerWidth, window.innerHeight, density));
  // Set both together so a resize never allocates the new size at the old ratio.
  renderer.setDrawingBufferSize(window.innerWidth, window.innerHeight, pixelRatio());
  await renderer.init();
  const backendObj = renderer.backend as { isWebGPUBackend?: boolean };
  const backend: Backend = backendObj.isWebGPUBackend === true ? "webgpu" : "webgl2";

  // three.js logs these and carries on; kept here so a test can say why the picture stopped changing (#792).
  const gpuTrouble: string[] = [];
  let lost = false;
  const noteTrouble = (line: string) => {
    if (gpuTrouble.length < GPU_TROUBLE_KEPT) gpuTrouble.push(line);
  };
  const deviceLost = renderer.onDeviceLost.bind(renderer);
  renderer.onDeviceLost = (info) => {
    lost = true;
    noteTrouble(`${info.api} device lost: ${info.message}${info.reason ? ` (${info.reason})` : ""}`);
    deviceLost(info);
  };
  const gpuError = renderer.onError.bind(renderer);
  // The types say a string; three.js passes { api, type, message }.
  renderer.onError = (e: unknown) => {
    const info = e as { api?: string; type?: string; message?: string } | string;
    noteTrouble(typeof info === "string" ? info : `${info.api ?? "GPU"} ${info.type ?? ""} error: ${info.message ?? ""}`);
    gpuError(e as string);
  };

  const figures = watchFrameFigures(renderer);
  const gpuTimer = createGpuTimer(renderer);
  /** Set by frameFigures: given what the next frame of the loop drew. */
  let countFrame: ((counted: FrameFigures) => void) | null = null;
  const scene = new Scene();
  scene.background = skyColour();
  // World matrices are brought up to date once a frame, in `draw`. Left on, three.js walks every object of the scene
  // again for the scene pass, after the shadows' casters were found on a walk of their own.
  scene.matrixWorldAutoUpdate = false;

  const camera = new PerspectiveCamera(45, window.innerWidth / window.innerHeight, 10, 60_000);

  // Fixed daylight: one sun and one ambient light, lit as the graphics
  // preset says. No day and night cycle in v1. Until a preset is set the
  // scene is lit as Low, so the first frame needs no shadow shaders.
  // A switch compiles its shaders for where the preset draws them: the render pipeline's scene pass, or the canvas.
  // The pipeline needs the sky, so it is made after the two that compile through it.
  let pipeline: FramePipeline | null = null;
  const compile = (proxy: Scene, cam: Camera, preset: Preset) => (pipeline ? pipeline.compile(proxy, cam, preset) : renderer.compileAsync(proxy, cam));
  const lighting = createLighting(renderer, scene, backend, compile);
  // The sky behind everything and the haze over it (M5.5-03): the gradient at Low until a preset is set.
  const sky = createSky(renderer, scene, camera, backend, compile);
  // The frame (M5.5-04): straight to the canvas at Low, through ambient occlusion, a grade and tone mapping above it.
  const frame = createPipeline(renderer, scene, camera, backend, sky);
  pipeline = frame;
  // The sky's light on the city at Balanced and High (M5.5-05), baked from the sky at the first switch to them.
  lighting.useSkyEnvironment(createSkyEnvironment(renderer, sky, frame.clear));
  /** How `preset` draws the decoration (M5.5-08). */
  const decorLook = (preset: Preset): DecorLook => ({
    canopy: featureOn("canopyTrees", preset, backend),
    cover: featureOn("groundCover", preset, backend),
    yard: featureOn("yardTrees", preset, backend),
    street: featureOn("streetTrees", preset, backend),
    dense: featureOn("denseProps", preset, backend),
  });
  /** What `preset` puts along the streets (M5.5-10). */
  const propLook = (preset: Preset): StreetPropLook => ({
    trees: featureOn("streetTrees", preset, backend),
    hydrants: featureOn("hydrants", preset, backend),
    parked: featureOn("parkedCars", preset, backend),
    density: featureOn("denseProps", preset, backend) ? "high" : "balanced",
  });
  setGroundCover(false);
  setRoadSurfaces(false);
  setFacades(false);
  setRooms(false);
  setBuildingMaterials(false, false);
  setBlockShade(1);
  setRoofs(false);
  /** What `preset` stands on the roofs and walls near the camera (M5.5-13). */
  const partLook = (preset: Preset): PartLook => ({ kits: featureOn("roofKits", preset, backend), facade: featureOn("facadeParts", preset, backend) });
  /** Counts preset switches, so a switch that ends after a later one does not land. */
  let presetRequest = 0;
  /** The motion clock's seconds the water was last drawn at, so under cheap frames a step of the clock draws a frame. */
  let waterDrawnAt = clock.now();

  let terrainRoot: {
    terrain: Terrain;
    lods: LOD[];
    /** The terrain's material, and its faded copy for the underground view, made the first time the view opens. */
    material: LitMaterial;
    faded: LitMaterial | null;
    decor: DecorLayer;
    props: StreetPropLayer;
    parts: BuildingPartLayer;
    smoke: Smoke;
    yard: YardGoodsLayer;
    stops: BusStopLayer;
    water: Water;
    roads: RoadLayer;
    cells: CellLayer | null;
    buildings: BuildingLayer | null;
    dispose: () => void;
  } | null = null;
  let band: ZoomBand = "city";
  let height = Infinity;
  let cellSource: CellSource | null = null;
  let buildingSource: BuildingSource | null = null;
  let cellsVisible = false;
  let cellColouring: CellColouring = "zoning";
  let underground = false;
  /** The traffic colours last given, for a road layer made after them. */
  let traffic: { colours: Float32Array; segments: number } | null = null;
  let trafficOverlay = false;
  const cars = createCarLayer(scene, NORTH_AMERICAN.carPaints);
  let carsShown = 0;
  const buses = createBusLayer(scene, NORTH_AMERICAN.bus);
  const walkers = createWalkerLayer(scene, NORTH_AMERICAN.people);
  let walkersShown = 0;
  const cyclists = createCyclistLayer(scene, NORTH_AMERICAN.people);
  let cyclistsShown = 0;
  // Drawn below CARS.highest, fading out above CARS.fadeFrom (#547).
  const carsVisible = (): boolean => height < CARS.highest && !underground;
  const carsOpacity = (): number => Math.min(1, Math.max(0, (CARS.highest - height) / (CARS.highest - CARS.fadeFrom)));

  /** Shows what is on screen for the underground view as it is now. */
  function showUnderground(): void {
    const root = terrainRoot;
    if (!root) return;
    dirty = true;
    if (underground && !root.faded) root.faded = createTerrainMaterial(root.terrain, { to: ROADS.underground.terrainFadeTo, amount: ROADS.underground.terrainFade });
    const material = underground && root.faded ? root.faded : root.material;
    for (const lod of root.lods) for (const level of lod.levels) if (level.object instanceof Mesh) level.object.material = material;
    root.roads.setUnderground(underground);
    root.buildings?.setVisible(!underground);
    root.decor.setVisible(!underground);
    root.props.setVisible(!underground);
    root.parts.setVisible(!underground);
    root.smoke.setVisible(!underground);
    root.yard.setVisible(!underground);
    root.stops.setVisible(!underground);
    root.water.setUnderground(underground);
  }

  // Under cheap frames: set when something the frame signature does not see
  // has changed, so the next frame is drawn.
  let dirty = true;

  /** The last such build, once it is over (`warmed`). */
  let warming: Promise<void> = Promise.resolve();
  /**
   * Builds, off the frame loop, the shaders of everything standing in the scene, shown or hidden, as the preset on
   * screen draws them and lit by the scene's own lights. Each layer keeps a hidden mesh of what the street band adds
   * (the parts on roofs and walls, hydrants, parked cars, canopy trees), and the lighting's compile before a switch
   * builds their programs on a stand-in scene with lights of its own, whose node builds the real scene cannot reuse;
   * a map shown at a preset already chosen missed that compile altogether. So the first zoom into the street band
   * built them on the frame that first drew them. Above Low only: Low's shaders are few and small.
   */
  function warm(): void {
    if (shownPreset === "low") return;
    const stands = new Group();
    for (const stand of [...standInScene(scene).children]) stands.add(stand);
    if (stands.children.length === 0) return;
    warming = frame
      .compile(stands, camera, shownPreset, scene)
      .catch(() => undefined)
      .finally(() => {
        dirty = true;
      });
  }

  function showTerrain(terrain: Terrain): void {
    dirty = true;
    terrainRoot?.dispose();
    const material = createTerrainMaterial(terrain);
    const chunks = createTerrainLods(terrain, material);
    const { lods } = chunks;
    for (const lod of lods) scene.add(lod);

    // The water plane, with a mesh for each preset's water (M5.5-06): the one the preset on screen draws is shown.
    const water = createWater(terrain, backend);
    for (const mesh of water.meshes) scene.add(mesh);
    // The waters this preset does not draw have their shaders built by `warm` below, so a switch to High does not build the waves on its first frame.
    water.show(shownPreset);

    const roads = createRoadLayer(terrain, scene);
    roads.setTrafficOverlay(trafficOverlay);
    if (traffic) roads.setTraffic(traffic.colours, traffic.segments);
    roads.setBand(band, height);
    roads.setWakes(featureOn("waterMaterial", shownPreset, backend));
    roads.setLaneMarks(featureOn("laneMarks", shownPreset, backend));
    // Trees and grass keep off roads and off the lots of buildings drawn.
    let buildingsLayer: BuildingLayer | null = null;
    // The bus stops (M6-05), clear of the lots' drives.
    const stops = createBusStopLayer(terrain, scene, (chunk) => buildingsLayer?.parking(chunk)?.mouths ?? null);
    stops.setBand(band);
    stops.setShelters(featureOn("busShelters", shownPreset, backend));
    // Hydrants and parked cars along the sidewalks and on the lots; the street trees it places go to the decoration.
    const props = createStreetPropLayer(
      terrain,
      scene,
      { sides: (chunk) => roads.kerbSides(chunk), parking: (chunk) => buildingsLayer?.parking(chunk) ?? null, stops: (chunk) => stops.clear(chunk) },
      NORTH_AMERICAN.carPaints,
      propLook(shownPreset),
    );
    props.setBand(band);
    const decor = createDecorLayer(
      terrain,
      scene,
      (chunk) => joinMasks(roads.decorMask(chunk), buildingsLayer?.lotMask(chunk) ?? null),
      decorLook(lighting.preset()),
      (chunk) => buildingsLayer?.yardSpots(chunk) ?? null,
      (chunk) => {
        const street = props.trees(chunk);
        const island = featureOn("ringIslands", lighting.preset(), backend) ? roads.islandTrees(chunk) : null;
        return street && island ? joinInstances(street, island) : (street ?? island);
      },
    );
    decor.setBand(band);
    const cells = cellSource ? createCellLayer(scene, cellSource, (x, z) => heightAt(terrain, x, z)) : null;
    cells?.setBand(band);
    cells?.setVisible(cellsVisible);
    cells?.setColouring(cellColouring);
    // The overlay is hidden until the zone tool opens; its shader is compiled now, so that frame does not build it (issue #163).
    // Under cheap frames a chunk drawn before the compile settles is left out, and nothing else would draw it again.
    void cells
      ?.precompile((o) => frame.compile(o, camera, frame.report().preset, scene))
      .catch(() => undefined)
      .finally(() => {
        dirty = true;
      });
    // Buildings stand on the ground as the nearest terrain draws it, so it never comes up through a wall.
    const buildings = buildingSource ? createBuildingLayer(scene, buildingSource, NORTH_AMERICAN, (x, z) => surfaceHeightAt(terrain, x, z, TERRAIN_LODS[0]?.segments ?? 32), terrain.seed) : null;
    buildings?.setYardDetail(featureOn("yardDetail", shownPreset, backend));
    buildingsLayer = buildings;
    // Under the zoning overlay the blocks show their zones (M5.5-14).
    buildings?.setZoned(cellsVisible);
    // The roof kits, cornices, balconies and entrances near the camera (M5.5-13).
    const parts = createBuildingPartLayer(scene, (chunk) => buildings?.partsOf(chunk) ?? null, NORTH_AMERICAN, partLook(shownPreset));
    parts.setBand(band);
    // Smoke and steam from the stacks and vents near the camera (M5.5-15).
    const smoke = createSmoke(scene, (chunk) => buildings?.smokeSpots(chunk) ?? null);
    smoke.setShown(featureOn("smoke", shownPreset, backend));
    // Trailers and containers in the industrial yards near the camera, at every preset (M5.7-16).
    const yard = createYardGoodsLayer(terrain.seed, scene, (chunk) => buildings?.yardGoods(chunk) ?? null);
    yard.setBand(band);

    terrainRoot = {
      terrain,
      lods,
      material,
      faded: null,
      decor,
      props,
      parts,
      smoke,
      yard,
      stops,
      water,
      roads,
      cells,
      buildings,
      dispose() {
        buildings?.dispose();
        parts.dispose();
        smoke.dispose();
        yard.dispose();
        stops.dispose();
        cells?.dispose();
        decor.dispose();
        props.dispose();
        roads.dispose();
        for (const lod of lods) scene.remove(lod);
        chunks.dispose();
        water.dispose();
        material.dispose();
        terrainRoot?.faded?.dispose();
      },
    };
    if (underground) showUnderground();
    // The layers' hidden meshes, for a map shown at a preset already on screen.
    warm();
  }

  function setCamera(position: readonly [number, number, number], target: readonly [number, number, number]): void {
    camera.position.set(...position);
    camera.lookAt(...target);
    camera.updateMatrixWorld();
  }

  function resize(): void {
    density = window.devicePixelRatio;
    // A resize clears the canvas.
    dirty = true;
    renderer.setDrawingBufferSize(window.innerWidth, window.innerHeight, pixelRatio());
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);

  let gameTick: number | null = null;
  let running = true;
  const before: ((seconds: number, moved: number) => void)[] = [];
  const listeners: ((stats: FrameStats) => void)[] = [];
  const frustum = new Frustum();
  const viewProjection = new Matrix4();
  const gaps = new Float64Array(FRAME_TIME_WINDOW);
  let gapCount = 0;
  let gapSum = 0;
  let last = -1;
  /** Whether the loading screen covers the view (`setCovered`). */
  let covered = false;
  /**
   * One frame's building work: buildings, then the decoration and cells
   * their lots touched, each within its budget. `flush` builds everything
   * pending with no budget and ends any fade at once.
   */
  function build(seconds: number, flush: boolean): void {
    /** A queue's budget this frame, `usual` in play. */
    const budget = (usual: number) => (flush ? Infinity : covered ? COVERED_BUILD_MS : usual);
    camera.updateMatrixWorld();
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem);
    const view = { band, seconds: flush || covered ? Infinity : seconds, frustum, ...(gameTick !== null ? { tick: gameTick } : {}) };
    terrainRoot?.buildings?.update(camera.position, budget(BUILDINGS.buildBudgetMs), view);
    // Cells under a lot that reaches over a chunk line are in a chunk the delta did not name.
    const lots = terrainRoot?.buildings?.takeLotChunks() ?? [];
    if (lots.length > 0) {
      terrainRoot?.cells?.apply(lots);
      // A lot's drives and car spots move the props of the chunks round it, and the street trees of some of them.
      // They move the bus stops first, which the props then make room for.
      const near = lots.flatMap(neighbourhood);
      terrainRoot?.stops.stale(near);
      const shifted = terrainRoot?.stops.flush().flatMap(neighbourhood) ?? [];
      const moved = terrainRoot?.props.refresh(new Set([...near, ...shifted])) ?? [];
      // A building that came, went or finished rising changes the parts of the chunk it is drawn in.
      terrainRoot?.parts.refresh(lots);
      terrainRoot?.yard.refresh(lots);
      terrainRoot?.decor.refresh(new Set([...lots, ...moved]));
    }
    // After the refresh, so a chunk whose lots or roads changed this frame is built again before it is drawn (issue 141).
    terrainRoot?.decor.update(camera.position, flush ? Infinity : covered ? COVERED_BUILD_MS : undefined);
    terrainRoot?.cells?.update(camera.position, budget(CELLS.buildBudgetMs));
    // Metres a pixel spans a metre from the camera, on the canvas as drawn: where a traffic light's head is under one, it is not drawn.
    const pixel = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, canvas.height);
    terrainRoot?.roads.update(camera.position.x, camera.position.z, budget(ROADS.sidewalks.buildBudgetMs), pixel);
    terrainRoot?.props.update(camera.position.x, camera.position.z, budget(STREET_PROPS.buildBudgetMs));
    terrainRoot?.parts.update(camera.position.x, camera.position.z, budget(BUILDING_PARTS.buildBudgetMs));
    if (terrainRoot?.yard.update(camera.position.x, camera.position.z, budget(STREET_PROPS.buildBudgetMs))) dirty = true;
    // A building that came or went may light a stack or put one out: the layer looks again every few seconds.
    if (terrainRoot?.smoke.update(camera.position.x, camera.position.z, flush ? Infinity : seconds)) dirty = true;
  }

  /** Whether every build queue is empty: buildings, their forms and fades, the decoration in range, and the overlay's cells while it is shown. */
  function settled(): boolean {
    const root = terrainRoot;
    if (!root) return false;
    if (root.buildings && !root.buildings.idle()) return false;
    if (root.decor.pending() > 0) return false;
    if (root.roads.pending() > 0) return false;
    if (root.props.pending() > 0) return false;
    if (root.parts.pending() > 0) return false;
    if (root.yard.pending() > 0) return false;
    const cells = root.cells?.stats();
    return !cells?.visible || cells.pending === 0;
  }

  let drawnSignature = 0;
  let drawnTick: number | null = null;
  // three.js zeroes renderer.info at the start of every animation frame, so a
  // skipped frame reports what the last frame drawn drew.
  let drawCalls = 0;
  let triangles = 0;

  /** Under cheap frames, whether anything on screen changed since the last frame drawn. */
  function changed(): boolean {
    const signature = frameSignature(scene, camera, true);
    // The construction tick moves only what is under construction.
    const ticking = gameTick !== drawnTick && (terrainRoot?.buildings?.stats().building ?? 0) > 0;
    const yes = dirty || ticking || signature !== drawnSignature;
    if (yes) {
      dirty = false;
      drawnSignature = signature;
      drawnTick = gameTick;
    }
    return yes;
  }

  /**
   * What casts a shadow now, for the lighting, which draws a shadow map again
   * only when its cascade moved or what casts in it changed. The buildings
   * going up and the construction tick, which raises them in the shader, let
   * it draw again each frame only the cascades a building rises in.
   */
  const casters: ShadowCasters = {
    // `draw` has brought the world matrices up to date.
    find: () => findCasters(scene, true),
    rising: (visit) => terrainRoot?.buildings?.forEachRising(visit),
    tick: null,
  };

  /**
   * Draws the frame, or under cheap frames only when something changed. A
   * flush always draws. With `shadows` every shadow map is drawn again,
   * whether or not anything moved, as a counted frame does.
   */
  function draw(always: boolean, shadows = false): FrameStats {
    const shown = terrainRoot?.terrain;
    // Once a frame, for the casters, the frame's signature and every pass (`scene.matrixWorldAutoUpdate`).
    scene.updateMatrixWorld();
    if (shadows) lighting.redrawShadows();
    casters.tick = gameTick;
    lighting.update(camera, shown ? (x, z) => heightAt(shown, x, z) : null, casters);
    const fresh = !covered && (!cheapFrames || changed());
    const drawn = fresh || always;
    if (drawn) {
      // A flush draws outside the animation loop. When the scene changed since the last frame drawn, it starts a
      // node frame of its own, or the pipeline would show the scene as that frame drew it. When nothing changed, that
      // picture is the right one, and drawing the scene again would cost a whole frame on every flush.
      if (always && fresh) startNodeFrame(renderer);
      frame.render();
      gpuTimer.afterFrame();
      drawCalls = renderer.info.render.drawCalls;
      triangles = renderer.info.render.triangles;
    }
    canvas.dataset["renderSettled"] = String(settled());
    const frames = Math.min(gapCount, FRAME_TIME_WINDOW);
    const frameMs = frames > 0 ? gapSum / frames : 0;
    return {
      frameMs,
      fps: frameMs > 0 ? 1000 / frameMs : 0,
      drawCalls,
      triangles,
      drawn,
    };
  }

  renderer.setAnimationLoop((time: number) => {
    // A display change can leave the CSS viewport untouched and send no resize event.
    if (!cheapFrames && density !== window.devicePixelRatio) {
      density = window.devicePixelRatio;
      if (renderer.getPixelRatio() !== pixelRatio()) resize();
    }
    const seconds = last >= 0 ? (time - last) / 1000 : 0;
    const moved = clock.frame(seconds, running);
    // The water's waves and wakes move with the clock (M5.5-06); a step by a test moves them too.
    waterTime.value = clock.now();
    // The clouds, the smoke and the trees' sway too (M5.5-15).
    motionTime.value = clock.now();
    swayCentre.value.copy(camera.position);
    if (waterTime.value !== waterDrawnAt) {
      waterDrawnAt = waterTime.value;
      if (terrainRoot && terrainRoot.water.look() !== "flat") dirty = true;
      if (cloudsShown.value > 0 || swayShown.value > 0 || terrainRoot?.smoke.drawing()) dirty = true;
    }
    for (const b of before) b(seconds, moved);
    build(seconds, false);
    if (last >= 0) {
      const slot = gapCount % FRAME_TIME_WINDOW;
      gapSum += time - last - (gaps[slot] ?? 0);
      gaps[slot] = time - last;
      gapCount++;
    }
    last = time;
    // A frame being counted (frameFigures) is drawn whatever cheap frames say.
    const counting = countFrame;
    countFrame = null;
    if (counting) figures.begin();
    let stats: FrameStats;
    try {
      // A counted frame draws its shadow maps, so its figures are those of a frame that does (frame-budgets.json).
      stats = draw(counting !== null, counting !== null);
    } finally {
      if (counting) counting(figures.end());
    }
    for (const l of listeners) l(stats);
  });

  /**
   * Builds every pending chunk now, ends every fade, and draws once (issue
   * #223). A fade that ends can start another, and a lot built can mark
   * decoration and cells, so it builds again until nothing is left, a few
   * rounds at most. The frame clock does not see it.
   */
  function flush(): void {
    for (const b of before) b(0, 0);
    for (let round = 0; round < FLUSH_ROUNDS; round++) {
      build(0, true);
      if (settled()) break;
    }
    const stats = draw(true);
    for (const l of listeners) l(stats);
  }

  return {
    backend,
    renderer,
    scene,
    camera,
    clock,
    setCamera,
    showTerrain,
    onBeforeFrame: (b) => before.push(b),
    onFrame: (l) => listeners.push(l),
    lodCounts() {
      const counts = TERRAIN_LODS.map(() => 0);
      for (const lod of terrainRoot?.lods ?? []) {
        const level = lod.getCurrentLevel();
        counts[level] = (counts[level] ?? 0) + 1;
      }
      return counts;
    },
    decorCounts: () => terrainRoot?.decor.counts() ?? { trees: 0, grass: 0 },
    streetPropCounts: () => terrainRoot?.props.counts() ?? { hydrants: 0, parkedCars: 0 },
    junctionMarks: () => terrainRoot?.roads.junctionMarks() ?? { gores: 0, paintedGores: 0, islands: 0, yieldEnds: 0 },
    showRoads(net) {
      if (!terrainRoot) return;
      terrainRoot.roads.show(net);
      // Every chunk: one that had roads before this snapshot may have none now.
      const all = terrainRoot.lods.map((_, chunk) => chunk);
      terrainRoot.props.refresh(all);
      terrainRoot.decor.refresh(all);
    },
    updateRoads(nodeIds, segIds) {
      if (!terrainRoot) return [];
      const rebuilt = terrainRoot.roads.apply(nodeIds, segIds);
      // Before the decoration, which asks the props for the street trees.
      const near = new Set(rebuilt.flatMap(neighbourhood));
      // The stops on them are placed again with the city's stops as this update leaves them (`showStops`).
      terrainRoot.stops.stale(near);
      terrainRoot.props.refresh(near);
      terrainRoot.decor.refresh(near);
      return rebuilt;
    },
    showStops(net, list) {
      const root = terrainRoot;
      if (!root) return;
      root.stops.show(net, list);
      const near = new Set(root.stops.flush().flatMap(neighbourhood));
      if (near.size === 0) return;
      root.props.refresh(near);
      root.decor.refresh(near);
      dirty = true;
    },
    stopPlace: (id) => terrainRoot?.stops.place(id) ?? null,
    stopPlaceAt: (net, seg, along) => terrainRoot?.stops.placeAt(net, seg, along) ?? null,
    pickStop(ray, limit) {
      const hit = terrainRoot?.stops.pick(ray, limit) ?? null;
      // One behind a building is out of sight, and the pointer is on the building. A building is a box here and most
      // roofs slope, so a ray that only clips the box's top is taken to pass over the roof, where the stop can be seen.
      return !hit || (terrainRoot?.buildings?.pick({ ...ray, oy: ray.oy + BUS_STOPS.roofSlope }, hit.distance) ?? -1) >= 0 ? -1 : hit.stop;
    },
    stopCounts: () => terrainRoot?.stops.counts() ?? { signs: 0, shelters: 0 },
    stopShelters: () => terrainRoot?.stops.shelters() ?? false,
    setCars(list) {
      const on = carsVisible();
      cars.setVisible(on);
      cars.setOpacity(carsOpacity());
      cars.draw(on ? list : []);
      // Cars in view mark the frame changed, as before the motion clock: under cheap frames the clock stands, but a
      // car still comes in or moves when the clock is stepped, and telling those frames apart is not worth the check.
      if (cars.count() > 0 || carsShown > 0) dirty = true;
      carsShown = cars.count();
    },
    carCount: () => cars.count(),
    setBuses(list) {
      // What it writes changes the frame's signature, so a bus that moves draws a frame under cheap frames and one that stands does not.
      buses.draw(list, underground || band === "city" ? "none" : band === "street" ? "bus" : "bar", camera, canvas.clientHeight);
    },
    busCounts: () => buses.counts(),
    setWalkers(list) {
      walkers.draw(band === "street" && !underground ? list : []);
      // As the cars.
      if (walkers.count() > 0 || walkersShown > 0) dirty = true;
      walkersShown = walkers.count();
    },
    walkerCount: () => walkers.count(),
    setCyclists(list) {
      cyclists.draw(band === "street" && !underground ? list : []);
      if (cyclists.count() > 0 || cyclistsShown > 0) dirty = true;
      cyclistsShown = cyclists.count();
    },
    cyclistCount: () => cyclists.count(),
    frameFigures() {
      // The next frame of the loop, not one drawn beside it: a shadow map redraws once per frame of the loop, so a frame drawn out of it would leave its pass out.
      return new Promise<FrameFigures>((resolve) => {
        const earlier = countFrame;
        countFrame = (counted) => {
          earlier?.(counted);
          resolve(counted);
        };
      });
    },
    setZoomBand(next, nextHeight) {
      band = next;
      height = nextHeight;
      terrainRoot?.roads.setBand(next, nextHeight);
      terrainRoot?.cells?.setBand(next);
      terrainRoot?.props.setBand(next);
      terrainRoot?.parts.setBand(next);
      terrainRoot?.yard.setBand(next);
      terrainRoot?.stops.setBand(next);
      terrainRoot?.decor.setBand(next);
    },
    setUnderground(on) {
      if (on === underground) return;
      underground = on;
      showUnderground();
    },
    roadStats: () => terrainRoot?.roads.stats() ?? null,
    setTraffic(colours, segments) {
      traffic = { colours, segments };
      terrainRoot?.roads.setTraffic(colours, segments);
      dirty = true;
    },
    setTrafficOverlay(on) {
      trafficOverlay = on;
      terrainRoot?.roads.setTrafficOverlay(on);
      dirty = true;
    },
    trafficShown: () => terrainRoot?.roads.trafficShown() ?? false,
    trafficTexel: (seg, dir) => terrainRoot?.roads.trafficTexel(seg, dir) ?? null,
    setCellSource(source) {
      cellSource = source;
    },
    setCellsVisible(on) {
      cellsVisible = on;
      terrainRoot?.cells?.setVisible(on);
      terrainRoot?.buildings?.setZoned(on);
    },
    setCellColouring(colouring) {
      cellColouring = colouring;
      terrainRoot?.cells?.setColouring(colouring);
    },
    revalueCells: (chunks) => terrainRoot?.cells?.revalue(chunks),
    showCells: () => terrainRoot?.cells?.reset(),
    updateCells: (chunks) => terrainRoot?.cells?.apply(chunks),
    cellStats: () => terrainRoot?.cells?.stats() ?? null,
    setBuildingSource(source) {
      buildingSource = source;
    },
    showBuildings: () => terrainRoot?.buildings?.reset(),
    updateBuildings(roadChunks, changed, ids) {
      const layer = terrainRoot?.buildings;
      if (!layer) return;
      layer.rebuild(roadChunks);
      // A lot whose centre is over a chunk line from a changed road can lose its building to it, or move.
      layer.apply([...new Set([...changed, ...roadChunks.flatMap(neighbourhood)])]);
      // With roads in the same delta the mirror cannot name the chunks of the buildings it carried.
      if (roadChunks.length > 0 || changed.length === 0) layer.applyIds(ids);
    },
    buildingStats: () => terrainRoot?.buildings?.stats() ?? null,
    buildingsPendingNear: (radius) => terrainRoot?.buildings?.pendingWithin(camera.position.x, camera.position.z, radius) ?? 0,
    setRunning(on) {
      running = on;
    },
    setGameTick(tick) {
      gameTick = tick;
    },
    buildingForm: (chunk) => terrainRoot?.buildings?.formOf(chunk) ?? null,
    forceBuildingForm: (form) => terrainRoot?.buildings?.forceForm(form),
    buildingTint: (id) => terrainRoot?.buildings?.tintOf(id) ?? null,
    buildingUse: (id) => terrainRoot?.buildings?.useOf(id) ?? null,
    pickBuilding: (ray, limit, skip) => terrainRoot?.buildings?.pick(ray, limit, skip) ?? -1,
    buildingFormVersion: () => terrainRoot?.buildings?.formVersion() ?? 0,
    buildingTop: (id) => terrainRoot?.buildings?.topOf(id) ?? null,
    forEachRising: (fn) => terrainRoot?.buildings?.forEachRising(fn),
    forEachBuildingNear: (x, z, radius, fn) => terrainRoot?.buildings?.forEachNear(x, z, radius, fn),
    setPreset: async (preset) => {
      // Only the last preset asked for lands: an earlier switch still waiting on its shaders must not land after it.
      const mine = ++presetRequest;
      // One after the other: two shader compiles at once on one renderer left it drawing nothing to the canvas.
      // The light lands last, with no frame between it and the pipeline's tone mapping, which is tuned to it:
      // the sky-lit sun drawn without its exposure would flash the frame white, and Low's under it dark.
      // The canopy trees' material joins the scene first, so the lighting's precompile builds its shaders (M5.5-08).
      terrainRoot?.decor.prepare(decorLook(preset));
      const ready = await lighting.prepare(preset);
      if (ready && mine === presetRequest) await sky.setPreset(preset);
      if (ready && mine === presetRequest) await frame.setPreset(preset);
      if (ready && mine === presetRequest) {
        lighting.land(preset);
        shownPreset = preset;
        if (renderer.getPixelRatio() !== pixelRatio()) resize();
        terrainRoot?.water.show(preset);
        terrainRoot?.roads.setWakes(featureOn("waterMaterial", preset, backend));
        terrainRoot?.roads.setLaneMarks(featureOn("laneMarks", preset, backend));
        // The ground's cover is a uniform; the decoration builds each chunk again in the new look.
        setGroundCover(featureOn("groundCover", preset, backend));
        // So are the road surfaces (M5.5-07).
        setRoadSurfaces(featureOn("roadSurfaces", preset, backend));
        // And the facade shaders and the rooms behind the glass (M5.5-11).
        setFacades(featureOn("facades", preset, backend));
        setRooms(featureOn("rooms", preset, backend));
        // And the house and industrial materials (M5.5-12).
        setBuildingMaterials(featureOn("houseMaterials", preset, backend), featureOn("industrialMaterials", preset, backend));
        // And how much darker the city band's blocks draw (M5.5-14).
        setBlockShade(BUILDINGS.blockShade[preset]);
        // And the flat roofs' finishes, and the parts near the camera (M5.5-13).
        setRoofs(featureOn("flatRoofs", preset, backend));
        terrainRoot?.parts.setLook(partLook(preset));
        // The clouds and their shadows, the trees' sway and the smoke (M5.5-15): uniforms and one mesh, no new shaders.
        cloudsShown.value = featureOn("clouds", preset, backend) ? 1 : 0;
        swayShown.value = featureOn("swayingTrees", preset, backend) ? 1 : 0;
        terrainRoot?.smoke.setShown(featureOn("smoke", preset, backend));
        terrainRoot?.stops.setShelters(featureOn("busShelters", preset, backend));
        // The props first: the decoration asks them for the street trees.
        terrainRoot?.props.setLook(propLook(preset));
        terrainRoot?.decor.setLook(decorLook(preset));
        // Every car, parked or in traffic, in paint and glass above Low.
        cars.setPaint(featureOn("carPaint", preset, backend));
        buses.setPlain(!featureOn("carPaint", preset, backend));
        // The fences and hedges round yards are the end of each model's triangles: Low leaves them out (M5.5-09).
        terrainRoot?.buildings?.setYardDetail(featureOn("yardDetail", preset, backend));
        // Once the layers have their new look: what the switch made, and what the scene's own lights need built.
        warm();
      }
      dirty = true;
    },
    lighting: () => lighting.report(),
    showShadows(on) {
      lighting.showShadows(on);
      dirty = true;
    },
    sky: () => sky.report(),
    pipeline: () => frame.report(),
    water: () => terrainRoot?.water.look() ?? null,
    smoke: () => terrainRoot?.smoke.stats() ?? null,
    yardGoodsCounts: () => terrainRoot?.yard.counts() ?? { trailers: 0, containers: 0 },
    refreshFreight(chunks) {
      terrainRoot?.yard.refresh(chunks);
      // The stacks of a building whose jobs filled went to or from none light or go out now, not at the next look round.
      if (terrainRoot?.smoke.update(camera.position.x, camera.position.z, 0, true)) dirty = true;
    },
    gpuTime: () => gpuTimer.report(),
    gpuTrouble: () => [...gpuTrouble],
    deviceLost: () => lost,
    settled,
    setCovered(on) {
      covered = on;
      dirty = true;
    },
    warmed: () => warming,
    ...(options.flush ? { flush } : {}),
    async benchmark() {
      const size = renderer.getDrawingBufferSize(new Vector2());
      const target = new RenderTarget(Math.max(1, size.x), Math.max(1, size.y));
      // The frame as the preset draws it, through the render pipeline above Low (M5.5-04), into its own target.
      scene.updateMatrixWorld();
      const draw = () => frame.render(target);
      // Waits for the GPU: reading a pixel back finishes once every draw before it has.
      const finish = () => renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
      try {
        for (let k = 0; k < PRESET_BENCHMARK.warmup; k++) draw();
        await finish();
        const start = performance.now();
        for (let k = 0; k < PRESET_BENCHMARK.renders; k++) draw();
        await finish();
        return (performance.now() - start) / PRESET_BENCHMARK.renders;
      } finally {
        target.dispose();
        dirty = true;
      }
    },
  };
}
