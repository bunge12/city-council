// Shared by the M2-13 building level of detail specs: building-lod.spec.ts
// (the fixture city in all three bands), building-lod-scale.spec.ts and
// building-lod-scale-balanced-<band>.spec.ts (frame time and memory on the scale
// city with buildings, at Low and at Balanced), building-lod-overlay.spec.ts
// (the zoning overlay over it in the city band) and
// building-lod-memory.spec.ts (flying a loop twice). Split up so CI can deal
// them to different runners.

import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { finishConstruction } from "./building-fixtures";
import { buildingsDrawn, canvasShot, frames, holdDrawing, openCity, settle } from "./helpers";
import { frameTime, mb, memory, perfFigures } from "./measure";
import { BUILDINGS, CONSTRUCTION } from "../packages/client/src/render/config";
import { CHUNKS_PER_SIDE, CHUNK_SIZE, LINES_BALANCE, STOPS_BALANCE, TRAFFIC_ZONES, buildScaleCity, buildingCount, buildingInfo, deserialize, fundCity, generateTerrain, growScaleCity, heightAt, isStation, lineCount, linePathRows, linePathsFrom, lineRows, planPlaceBusStation, planPlaceStop, serialize, step, stopRoadProblem, trafficZoneAt, type SimState, type Terrain } from "../packages/sim/src/index";
import { withAssignment } from "../packages/client/test/traffic-town";
import { createLine, editLine, planCreateLine } from "../packages/sim/src/transit/lines";
import { removeBuildings } from "../packages/sim/src/buildings/buildings";
import { placeBusStation } from "../packages/sim/src/transit/stations";
import { stationPayload } from "../packages/client/test/bus-town";
import { placeStop } from "../packages/sim/src/transit/stops";

export type Vec3 = readonly [number, number, number];
export type Form = "full" | "simple" | "box" | "flat";
export interface FormStats {
  chunks: number;
  buildings: number;
  meshes: number;
}
export interface BuildingStats {
  buildings: number;
  models: number;
  pending: number;
  totalWrites: number;
  totalMerged: number;
  mergedBytes: { simple: number; box: number; flat: number };
  forms: Record<Form, FormStats>;
  fading: number;
  waiting: number;
}
declare const window: {
  cityCouncil: {
    renderStatus(): { backend: string } | null;
    mirror: { zoneWalks(zones: readonly number[], period: number, count: number): Promise<unknown>; pairRides(pairs: readonly (readonly [number, number])[], period: number, count: number): Promise<unknown> };
    view: Promise<{
      buildingStats(): BuildingStats | null;
      buildingForm(chunk: number): Form | null;
      decorCounts(): unknown;
      setPreset(preset: string): Promise<void>;
      frameFigures(): Promise<{ passes: number; fullScreenPasses: number; renderTargetBytes: number; drawCalls: number; triangles: number }>;
      lighting(): { preset: string; shadows: boolean };
      renderer: { info: { render: { drawCalls: number; triangles: number }; memory: { geometries: number; textures: number } } };
      scene: SceneNode;
    }>;
    camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void } }>;
  };
};
/** Just enough of a three.js object to walk the scene. */
interface SceneNode {
  name: string;
  visible: boolean;
  isMesh?: boolean;
  children: SceneNode[];
}
declare const document: { body: { dataset: Record<string, string | undefined> } };

export async function setPose(page: Page, position: Vec3, target: Vec3): Promise<void> {
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [position, target] as const);
}

export async function stats(page: Page): Promise<BuildingStats> {
  const s = await page.evaluate(async () => (await window.cityCouncil.view).buildingStats());
  if (!s) throw new Error("no building layer");
  return s;
}

/** The canvas without the UI over it, attached to the test as `name`. */
export async function attachCanvas(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name.replace(/[^a-z0-9]+/gi, "-")}.png`);
  writeFileSync(path, await canvasShot(page));
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** The fixture or scale town, opened and drawn with the graphics preset settled, and the notes hidden. */
export async function openFixture(page: Page, query: string, name: string, bytes: Uint8Array): Promise<void> {
  await openCity(page, bytes, { query, name, presetSettled: true, timeout: 120_000 });
}

export const chunkAt = (x: number, z: number): number => Math.floor(z / CHUNK_SIZE) * CHUNKS_PER_SIDE + Math.floor(x / CHUNK_SIZE);

/** Built once, by the first test that needs it, so the fixture's tests do not wait for it. */
let built: ReturnType<typeof scaleTown> | null = null;
function scaleTown() {
  const city = buildScaleCity();
  const town = growScaleCity(city);
  // Past the construction animation (issue 136): every building was grown on one tick.
  finishConstruction(city.state);
  // Saved paused (issue #226): nothing grows while a test waits on the town or measures it, however fast the machine.
  city.state.speed = 0;
  const terrain = generateTerrain(city.state.seed);
  return { city, town, terrain, bands: bandPoses(terrain, city.grids), bytes: Buffer.from(serialize(city.state)) };
}

/** The zoom bands, nearest first. */
export const BAND_NAMES = ["street", "district", "city"] as const;
export type BandName = (typeof BAND_NAMES)[number];

/** A camera pose in each zoom band. */
export type BandPose = { band: BandName; position: Vec3; target: Vec3 };

/** A camera pose per zoom band, as in scale.spec.ts, over the middle grid of the M1 scale city, which every scale city is built on. */
export function bandPoses(terrain: Terrain, grids: readonly { x: number; z: number }[]): BandPose[] {
  const centre = grids.reduce((best, g) => (Math.hypot(g.x - 6000, g.z - 6000) < Math.hypot(best.x - 6000, best.z - 6000) ? g : best));
  const focus = { x: centre.x + 288, z: centre.z + 288 };
  const ground = heightAt(terrain, focus.x, focus.z);
  return [
    { band: "street", position: [focus.x, ground + 190, focus.z + 170], target: [focus.x, ground, focus.z] },
    { band: "district", position: [focus.x, ground + 1300, focus.z + 900], target: [focus.x, ground, focus.z] },
    { band: "city", position: [6000, 8400, 15_800], target: [6000, 0, 5600] },
  ];
}
export const scaleCity = () => (built ??= scaleTown());

/**
 * The scale town's bytes with as many bus stops as a city may hold (M6-05),
 * or as its roads have room for, nearest the middle grid first, so the
 * street and district poses look over as many as they can. The most a stop
 * can ask of a frame. The stops nearest the poses are on lines, each from
 * one stop to the nearest not on a line yet, with the most buses a line
 * runs (M6-14), and an assignment has routed them. That runs on a copy, so
 * the town itself is as it was saved.
 */
export function townWithStops(): { bytes: Uint8Array; stops: number; buses: number; buildings: number[]; count: number } {
  const { bytes, bands } = scaleCity();
  const { state } = deserialize(new Uint8Array(bytes));
  fundCity(state, 1e12);
  const [x, , z] = bands[0]?.target ?? [0, 0, 0];
  const net = state.roads;
  const middles = Array.from(net.segA.keys())
    .filter((s) => stopRoadProblem(net, s) === null)
    .map((s) => ({ x: ((net.nodeX[net.segA[s] ?? 0] ?? 0) + (net.nodeX[net.segB[s] ?? 0] ?? 0)) / 2, z: ((net.nodeZ[net.segA[s] ?? 0] ?? 0) + (net.nodeZ[net.segB[s] ?? 0] ?? 0)) / 2 }))
    .sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
  // Two bus stations nearest the street pose (M6-24), on lines with the rest: before the stops, which keep their distance. The town's blocks have no room for the large one.
  for (let n = 0; n < 2; n++) placeStationNear(state, "busStation6", middles);
  let stops = 0;
  for (const at of middles) {
    if (stops === STOPS_BALANCE.max) break;
    const plan = planPlaceStop(state, at);
    if (!plan.ok) continue;
    placeStop(state, plan.plan);
    stops++;
  }
  let left = Array.from(state.stops.flags.keys());
  while (left.length >= STOPS_A_LINE && lineCount(state.lines) < LINES_BALANCE.max) {
    const list = [left.shift() ?? 0];
    while (list.length < STOPS_A_LINE) {
      const from = list[list.length - 1] ?? 0;
      const far = (s: number) => Math.hypot((state.stops.x[s] ?? 0) - (state.stops.x[from] ?? 0), (state.stops.z[s] ?? 0) - (state.stops.z[from] ?? 0));
      const next = left.reduce((best, s) => (far(s) < far(best) ? s : best));
      left = left.filter((s) => s !== next);
      list.push(next);
    }
    const plan = planCreateLine(state, { stops: list });
    if (!plan.ok) throw new Error(plan.reason);
    createLine(state, plan.plan);
  }
  for (const row of lineRows(state.lines)) editLine(state, { row: { ...row, buses: LINES_BALANCE.mostBuses }, price: 0 });
  const routed = deserialize(new Uint8Array(serialize(state))).state;
  routed.speed = 1;
  withAssignment(() => {
    for (let t = 0; t < 400 && linePathRows(routed.linePaths).length === 0; t++) step(routed);
  });
  const paths = linePathRows(routed.linePaths);
  if (paths.length === 0) throw new Error("no assignment routed the bus lines");
  state.linePaths = linePathsFrom(paths.map((row) => ({ ...row, from: state.tick })));
  const buses = paths.filter((row) => row.hops.length > 0).length * LINES_BALANCE.mostBuses;
  state.bikeTrips = bikeTripsAt(x, z, state.tick);
  // The buildings within a short walk of the street pose, for `crowd`.
  const buildings = Array.from(state.buildings.flags.keys()).filter((id) => {
    const c = buildingInfo(state, id)?.corners;
    return c && Math.hypot((c[0] ?? 0) - x, (c[1] ?? 0) - z) < 250;
  });
  return { bytes: Buffer.from(serialize(state)), stops, buses, buildings, count: buildingCount(state.buildings) };
}

/** Places a bus station of `kind`, standing, by the first of the points `at` beside which it fits, in place of the buildings about its lot. */
function placeStationNear(state: SimState, kind: string, at: readonly { x: number; z: number }[]): void {
  for (const p of at) {
    for (const [dx, dz] of [[14, 0], [-14, 0], [0, 14], [0, -14]] as const) {
      const payload = stationPayload(state, kind, p.x + dx, p.z + dz);
      const first = payload && planPlaceBusStation(state, payload);
      if (!first || (!first.ok && !first.reason.includes("has a building"))) continue;
      removeBuildings(
        state,
        Array.from(state.buildings.flags.keys()).filter((id) => {
          const c = buildingInfo(state, id)?.corners;
          // On the lot or beside it, and not the station placed before.
          return c && !isStation(state.buildings, id) && Math.hypot(((c[0] ?? 0) + (c[4] ?? 0)) / 2 - p.x - dx, ((c[1] ?? 0) + (c[5] ?? 0)) / 2 - p.z - dz) < 40;
        }),
      );
      const plan = planPlaceBusStation(state, payload);
      if (!plan.ok) continue;
      const id = placeBusStation(state, plan.plan);
      // Past its construction, as the town is.
      state.buildings.builtAt[id] = state.buildings.statusSince[id] = state.tick - CONSTRUCTION.ticks;
      return;
    }
  }
  throw new Error(`no lot for a ${kind} near the street pose`);
}

/** A trip by bike from the traffic zone at (x, z) to itself, so a page looking there asks who rides (M6-16). */
function bikeTripsAt(x: number, z: number, from: number): SimState["bikeTrips"] {
  const first = new Int32Array(TRAFFIC_ZONES + 1).fill(1);
  const zone = trafficZoneAt(x, z);
  first.fill(0, 0, zone + 1);
  return { from, first, to: Int32Array.of(zone), people: Float64Array.of(1000) };
}

/**
 * Has the page's walkers (M6-15) take walks, and its cyclists (M6-16) rides, between `buildings` in place of
 * the sim's answer, more people than any preset draws: no one lives in the
 * scale town, so the sim would name none.
 */
export async function crowd(page: Page, buildings: readonly number[]): Promise<void> {
  await page.evaluate((ids) => {
    const pick = (k: number) => ids[k % ids.length] ?? 0;
    window.cityCouncil.mirror.pairRides = (_pairs, _period, count) => {
      const all = (of: (k: number) => number) => Int32Array.from({ length: count }, (_, k) => of(k));
      return Promise.resolve({ tick: 0, result: { ok: true, people: 1e6, each: 1e6 / count, pop: all((k) => k), trip: all(() => 0), size: all(() => 1), home: all((k) => pick(k * 11)), place: all((k) => pick(k * 17 + 3)) } });
    };
    window.cityCouncil.mirror.zoneWalks = (_zones, _period, count) => {
      const all = (of: (k: number) => number) => Int32Array.from({ length: count }, (_, k) => of(k));
      return Promise.resolve({
        tick: 0,
        result: { ok: true, people: 1e6, each: 1e6 / count, pop: all((k) => k), trip: all(() => 0), size: all(() => 1), home: all((k) => pick(k * 7)), place: all((k) => pick(k * 13 + 5)), board: all(() => -1), leave: all(() => -1) },
      });
    };
  }, [...buildings]);
}

/** Stops on each line of `townWithStops`: a town with every stop has the most lines a city runs. */
const STOPS_A_LINE = 16;

/**
 * The scale town's specs take their figures and screenshots at
 * `MEASURE_VIEWPORT`, and wait for the town to fill in and settle at
 * `WAIT_VIEWPORT` (issue #217). Chunks of buildings, decoration and zoning
 * cells are built a few each frame, so the waits last a number of frames,
 * and in software WebGL a frame of the scale town at full size takes 0.4 to
 * 0.8 s. At 160 x 100 the town loads in about half the time. Nothing built
 * depends on the size: chunks are chosen by distance from the camera, and
 * the two sizes have the same aspect, so the camera sees the same frustum.
 */
export const MEASURE_VIEWPORT = { width: 1280, height: 800 } as const;
export const WAIT_VIEWPORT = { width: 160, height: 100 } as const;

/** Moves the camera and waits, small, until the buildings and decoration settle; then goes back to full size. */
export async function poseAndSettle(page: Page, position: Vec3, target: Vec3): Promise<void> {
  await page.setViewportSize(WAIT_VIEWPORT);
  await setPose(page, position, target);
  await settle(page, { timeout: 300_000 });
  // A resize builds nothing: two frames drawn at full size, and the buildings still settled.
  await fullSize(page);
  await page.waitForFunction(() => document.body.dataset["buildingsSettled"] === "true", null, { timeout: 300_000 });
}

/** What the page draws now: draw calls, triangles and the meshes shown in each layer. */
export async function drawnNow(page: Page): Promise<{ drawCalls: number; triangles: number; meshesByLayer: Record<string, number> }> {
  return page.evaluate(async () => {
    const view = await window.cityCouncil.view;
    // Meshes shown, by the layer they belong to: the scene's child they are under, its name without chunk numbers. Not culled to the view, so an upper bound on draw calls.
    const meshes: Record<string, number> = {};
    const walk = (node: SceneNode, layer: string) => {
      if (!node.visible) return;
      if (node.isMesh) meshes[layer] = (meshes[layer] ?? 0) + 1;
      for (const child of node.children) walk(child, layer);
    };
    for (const child of view.scene.children) walk(child, child.name.replace(/[\d,\s]+$/, "") || "unnamed");
    return { drawCalls: view.renderer.info.render.drawCalls, triangles: view.renderer.info.render.triangles, meshesByLayer: meshes };
  });
}

/** One band's figures in the report. */
export interface BandReport {
  frameMs: number;
  drawCalls: number;
  triangles: number;
  meshesByLayer: Record<string, number>;
  forms: Record<Form, FormStats> | undefined;
  /** What the next frame drew, from `view.frameFigures()` (M5.5-04): its passes, full-screen passes and render target memory, with every shadow map drawn again. */
  frame: { passes: number; fullScreenPasses: number; renderTargetMb: number; drawCalls: number; triangles: number };
  memoryMb: { pageMb: number; workerMb: number | null; merged: { simpleMb: number; boxMb: number; flatMb: number } };
}

/**
 * Frame time, draw calls, what each level of detail drew and the tab's
 * memory in each zoom band at one graphics preset, with a screenshot of
 * each. `checkBands` checks them, after the report is written.
 *
 * With `only`, a Balanced or High file of one band (issue #804), that band
 * alone. For the city band the street and district bands are settled first
 * and not measured, so its memory, which the 500 MB budget holds, is the
 * tab's after the whole tour, as before the split.
 */
export async function measureBands(
  page: Page,
  testInfo: TestInfo,
  preset: "low" | "balanced" | "high",
  poses?: readonly BandPose[],
  label = "scale city with buildings",
  only?: BandName,
): Promise<Record<string, BandReport>> {
  const all = poses ?? scaleCity().bands;
  const last = only === undefined ? all.length - 1 : all.findIndex((p) => p.band === only);
  if (last < 0) throw new Error(`no ${only} band pose`);
  // Of one band alone, only the city band needs the tour before it: its memory is what the 500 MB budget holds.
  const first = only === undefined || only === "city" ? 0 : last;
  await page.evaluate(async (p) => (await window.cityCouncil.view).setPreset(p), preset);
  expect(await page.evaluate(async () => (await window.cityCouncil.view).lighting().shadows)).toBe(preset !== "low");
  const bands: Record<string, BandReport> = {};
  for (const [i, { band, position, target }] of all.entries()) {
    if (i < first || i > last) continue;
    await poseAndSettle(page, position, target);
    expect(await page.evaluate(() => document.body.dataset["zoomBand"])).toBe(band);
    if (i < last) continue;
    const frameMs = Math.round((await frameTime(page, 30)) * 10) / 10;
    const drawn = await drawnNow(page);
    const f = await page.evaluate(async () => (await window.cityCouncil.view).frameFigures());
    const frame = { passes: f.passes, fullScreenPasses: f.fullScreenPasses, renderTargetMb: mb(f.renderTargetBytes), drawCalls: f.drawCalls, triangles: f.triangles };
    // The rest needs no new frame, and with the page drawing each round trip waits behind one: 2 s or more at
    // Balanced in software, 25 s a band on the development container (issue #804). The picture is the last frame.
    await holdDrawing(page, true);
    try {
      const s = await stats(page);
      // The heap leaves out typed-array storage, so the merged meshes' geometry is reported on its own.
      const merged = { simpleMb: mb(s.mergedBytes.simple), boxMb: mb(s.mergedBytes.box), flatMb: mb(s.mergedBytes.flat) };
      bands[band] = { frameMs, ...drawn, forms: s.forms, frame, memoryMb: { ...(await memory(page)), merged } };
      await attachCanvas(page, testInfo, `${label}, ${band} band, ${preset}`);
    } finally {
      await holdDrawing(page, false);
    }
  }
  return bands;
}

/**
 * The far bands draw no building in full, the city band merges its blocks, and the tab stays inside the PRD's
 * 500 MB. Checks only the bands in `bands`: a Balanced or High file measures one band.
 */
export function checkBands(bands: Record<string, BandReport>): void {
  const { district, city } = bands;
  // The far bands draw no building in full, and the city band one cheap mesh per chunk at most.
  if (district) expect(district.forms?.full.buildings).toBe(0);
  if (city) {
    expect(city.forms?.full.buildings).toBe(0);
    expect(city.forms?.simple.meshes).toBe(0);
    expect(city.forms?.box.meshes).toBe(0);
    // Flat blocks are merged by groups of chunks (issue #133): 36 meshes at most on the 12 km map.
    expect(city.forms?.flat.meshes).toBeLessThanOrEqual(Math.ceil(CHUNKS_PER_SIDE / BUILDINGS.flatGroup) ** 2);
  }
  // The PRD budgets 500 MB for the tab at full size, held after the tour of all three bands.
  const m = city?.memoryMb;
  if (m) expect(m.pageMb + (m.workerMb ?? 0) + m.merged.simpleMb + m.merged.boxMb + m.merged.flatMb, "the tab's memory in the city band (MB)").toBeLessThan(500);
}

/** Each band's frame time and draw calls, for the perf run's table (issue #225). */
export function bandFigures(name: string, title: string, bands: Record<string, BandReport>): void {
  perfFigures(
    name,
    title,
    Object.fromEntries(
      Object.entries(bands).flatMap(([band, b]) => [
        [`${band} band (ms)`, b.frameMs],
        [`${band} band, draw calls`, b.drawCalls],
      ]),
    ),
  );
}

/** Back to `MEASURE_VIEWPORT` from waiting small: two frames drawn at full size. */
export async function fullSize(page: Page): Promise<void> {
  await page.setViewportSize(MEASURE_VIEWPORT);
  await frames(page);
}

/** Prints a scale town report, writes it to test-results/`file` for the pull request and attaches it. */
export async function writeReport(testInfo: TestInfo, title: string, file: string, report: unknown): Promise<void> {
  const json = JSON.stringify(report, null, 2);
  console.log(`${title}: ${json}`);
  mkdirSync("test-results", { recursive: true });
  writeFileSync(`test-results/${file}`, `${json}\n`);
  await testInfo.attach(title, { body: json, contentType: "application/json" });
}

/** Opens the scale town at Low, small (see `WAIT_VIEWPORT`), and waits until every building is drawn. `bytes` is the town changed, with `count` buildings. */
export async function openTown(page: Page, bytes: Uint8Array = scaleCity().bytes, count = scaleCity().town.buildings): Promise<void> {
  await page.setViewportSize(WAIT_VIEWPORT);
  await openFixture(page, "webgl&preset=low", "Town", bytes);
  // Every chunk read from the mirror. Players see a snapshot fill in over
  // frames, at least one chunk a frame, which on the town is 576 frames; the
  // flush reads them all at once (issue #223).
  await settle(page, { timeout: 300_000 });
  await buildingsDrawn(page, count, 60_000);
}
