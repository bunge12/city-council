import {
  AssignedRoutes,
  trafficZoneAt,
  LINE_IN_USE,
  isLine,
  linePathOf,
  readLine,
  type LineState,
  ROAD_LEVELS,
  bridgeDeckLevel,
  evenGradeHeight,
  connectionEnd,
  createState,
  deserialize,
  fnv1a64,
  generateTerrain,
  hashState,
  hashTerrain,
  heightAt,
  mapSize,
  NO_PLACE,
  TERRAIN_BALANCE,
  OUTSIDE_DESTINATION,
  isPlan,
  planName,
  readItem,
  sameItemRow,
  type PlanItemInput,
  type PlanView,
  reservedPieces,
  BUILD_LEVELS,
  CHUNKS_PER_SIDE,
  CHUNK_SIZE,
  ITEM_GEOM,
  ITEM_REF,
  ITEM_REMOVE_BUILDING,
  MORNING_PEAK,
  ITEM_ROAD,
  fundCity,
  isRoadSegment,
  creditMilestones,
  replayFrom,
  roadTypeLock,
  snapToGrid,
  terrainOf,
  TIME_BALANCE,
  ZONING_BALANCE,
  trafficLoad,
  type Block,
  BUS_STATIONS,
  isStation,
  isStationStop,
  isStop,
  stationStopOf,
  type BuildingState,
  type StopState,
  type BuildingGround,
  type BuildingInfo,
  type HomeCommute,
  type AreaBudget,
  type LandValue,
  type CommandResult,
  type LogEntry,
  type Section,
  type Terrain,
} from "@city-council/sim";
import { Vector3 } from "three/webgpu";
import { SimMirror, type MirrorUpdate } from "./protocol/mirror";
import { bikeLanesOf } from "./protocol/bike-trips";
import { headingDirection } from "./protocol/traffic-load";
import { LOCAL_PLAYER_ID } from "./protocol/player";
import { ClockClient } from "./protocol/clock";
import { createWorkerTransport } from "./protocol/transport";
import { holdDemandBars } from "./protocol/held-demand";
import { readTestSwitch } from "./test-switch";
import { Ambience, layersCost, type AmbienceReport, type CityHeard, type LayersCost } from "./sound/ambience";
import { makeTrafficLoops } from "./sound/traffic-synth";
import { humRadius } from "./sound/city-layers";
import { ZOOM_BANDS } from "./camera/config";
import { HUM } from "./sound/config";
import { CommandCues, moneyCue } from "./sound/command-cues";
import { MilestoneWatch } from "./ui/milestone-watch";
import { SoundEngine, type CueRecord } from "./sound/engine";
import { loadSound, saveSound, type SoundSettings } from "./sound/settings";
import { SaveClient, fetchCityFile, requestPersistence, takeLoadAddress, type PersistenceResult } from "./save/page";
import { SAVES_CHANNEL, type LoadFileMessage, type SaveStatus } from "./save/channel";
import { createCameraControls, type CameraControls } from "./camera/controls";
import type { GroundHit, Ray } from "./camera/pick";
import { createCameraRig, type CameraRig } from "./camera/rig";
import { startPose } from "./camera/start-pose";
import { createView, viewOptions, wantsWebGL, type View } from "./render/view";
import { gpuTimeText, type GpuTimeReport } from "./render/gpu-timer";
import type { MotionClock } from "./render/motion-clock";
import { choosePreset, loadPreset, presetForBenchmark, savePreset, type Preset } from "./render/presets";
import { createRoadPreviewLayer } from "./render/road-preview";
import { createPlanLayer } from "./render/plan-layer";
import { draftOutlines, planItemAt, planOutlines, type PlanOutline } from "./render/plan-geometry";
import type { PreviewShape } from "./render/road-preview-geometry";
import { createConnectionMarkLayer } from "./render/connection-marks";
import { connectionMarks } from "./render/connection-marks-geometry";
import { isEvenGrade, isRaised, levelLift, liveRoadSegment, roadHeightAlong, roadTypeOf, segPath, type RoadNet } from "./render/road-geometry";
import { createRouteLineLayer } from "./render/route-lines";
import { crossingDirection, routeCentreLine, type RouteLine } from "./render/route-line-geometry";
import { createSnapMarkLayer } from "./render/snap-marks";
import { cellColour } from "./render/cell-geometry";
import { junctionUnder } from "./protocol/junction-hover";
import { BOTTLENECK_LOOK, BUILDINGS, BUSES, CARS, LANDMARK_PREVIEW, LINE_LOOK, MAP_PINS, PLAN_OUTLINES, ROAD_CELLS, ROUTE_LINE, TRAFFIC_SCALE, WALKERS, ZONE_PREVIEW } from "./render/config";
import { createZonePreviewLayer, type ZoneMark } from "./render/zone-preview";
import { createBuildingMarkLayer } from "./render/building-marks";
import { createGameClock } from "./render/construction";
import { snapMarks, type SnapMark } from "./render/snap-marks-geometry";
import { zonedCellLookup } from "./tools/cell-snap";
import { BlockOverlayController, blockLabelPoint, blockShapes } from "./tools/block-overlay";
import { BulldozeToolController, type BulldozeKind, type BulldozePreview, type BulldozeTarget } from "./tools/bulldoze-tool";
import { EditToolController, editShapes, type EditPreview } from "./tools/edit-tool";
import { GridToolController, gridMarks, gridShapes, gridSideMarks } from "./tools/grid-tool";
import { dragSamples, pickSegment } from "./tools/pick-segment";
import { alongSegment, sectionAt, sectionKey } from "./tools/edit-section";
import { RoadToolController, previewShapes, undergroundAfterStep, type RoadPreview } from "./tools/road-tool";
import { RouteToolController, routeShapes } from "./tools/route-tool";
import type { Snap } from "./tools/snap";
import { ZoneToolController, type ZoneHover, type ZonePreview } from "./tools/zone-tool";
import { InterchangeToolController } from "./tools/interchange-tool";
import { RoundaboutToolController } from "./tools/roundabout-tool";
import { INTERCHANGE_TOOL } from "./tools/config";
import { JunctionToolController, junctionCardPlace, mainRoadShapes } from "./tools/junction-tool";
import { StopToolController, linesAt, type StopHover, type StopPreview } from "./tools/stop-tool";
import { LineToolController, draftColour, nearestStop, type LineHover, type LinePreview, type PlacingStop } from "./tools/line-tool";
import { LineRoutes, hopCentreLine, openStops, stopPoint, type LandedLine, type LineLength, type LinePoint } from "./tools/line-routes";
import { lineHex, sumOf } from "./ui/line-rows";
import { TransitUse } from "./tools/transit-use";
import { createTransitLayer, type TransitDrawing } from "./render/transit-layer";
import { openLine } from "./ui/Transit";
import { createStopAreaLayer, type StopPoint } from "./render/stop-areas";
import { createStationGhostLayer, type StationGhost } from "./render/station-ghost";
import { createStopGhostLayer, type StopGhost } from "./render/bus-stop-meshes";
import type { StopPlace } from "./render/bus-stops";
import { allForward } from "./render/road-strips";
import { StationToolController, type StationPreview } from "./tools/station-tool";
import { LandmarkToolController, type LandmarkHover, type LandmarkPreview } from "./tools/landmark-tool";
import { PlanDrafter } from "./tools/plan-mode";
import { mountUi } from "./ui/App";
import { offsetCells } from "./ui/RoadReadout";
import type { AppServices, DownloadedCity } from "./ui/services";
import type { Occupants, Stage } from "./ui/BuildingReadout";
import {
  setBlockLabels,
  setBudgetHover,
  setCyclingHover,
  setBuildingHover,
  useBuildingHover,
  setBulldozeHover,
  setEditHover,
  setLandValueHover,
  setInterchangeHover,
  setRoundaboutHover,
  setJunctionCard,
  setJunctionHover,
  setLandmarkHover,
  setStationHover,
  setStopHover,
  type StationOf,
  setStopToolHover,
  setTransitHover,
  setTransitStop,
  setLineMarks,
  setLineToolHover,
  raiseTool,
  selectLine,
  setPanel,
  setPlanItemHover,
  setRoadHover,
  setTrafficHover,
  setTrafficRoutes,
  setTrafficSegment,
  useBottlenecks,
  setTrafficTrips,
  setViewReadout,
  setZoneHover,
  showBus,
  showCar,
  useCameraYaw,
  useBusPanel,
  useCarPanel,
  useGraphics,
  useSound,
  useTrafficRoutes,
  useTrafficTrips,
  useUi,
  type BlockLabel,
  type LineMark,
  type BusCard,
  type CarCard,
  type CarProgress,
  type RiderCard,
  type CyclingHover,
  type StopRoad,
} from "./ui/store";
import { colouringOf, coloursRoads, overlayAfterTool, showsCells } from "./ui/overlays";
import { busiestPairs, squareAt, summariseTrips, zoneCorners, type TripPlace } from "./ui/traffic-trips";
import { createLoadingScreen } from "./ui/loading-screen";
import { HiddenPlans } from "./ui/hidden-plans";
import { planItemReadout, sameReadout, type PlanItemReadout } from "./ui/plan-lines";
import { zoneModesText } from "./ui/mode-share";
import type { LoadStageTime } from "./ui/loading";
import { withNeighbours } from "./render/cell-meshes";
import { NORTH_AMERICAN } from "./theme/north-american";
import { createBusRides } from "./cars/bus-rides";
import { createBuses, pickBus, ridersAboard, type Bus, type BusesReport } from "./cars/buses";
import { createTrafficCars, type Car, type CarsReport, type Stretch, type TruckTrip } from "./cars/traffic-cars";
import { WALKER_IDS, WALK_ALL, WALK_FROM_STOP, WALK_TO_STOP, createWalkers, type Walker, type WalkersReport } from "./cars/walkers";
import { WALKING_SPEED } from "./cars/walk-path";
import { stationSite } from "./cars/station-bays";
import { createStopSpots } from "./cars/stop-spots";
import { distanceAt, type CarPath } from "./render/car-path";
import { createMapPinLayer, pinMetres, type MapPin } from "./render/map-pins";
import { createGpsRouteLayer } from "./render/gps-route";
import { buildingLines } from "./ui/BuildingReadout";
import { chainRole, supplyOf } from "./ui/trade-lines";
import { goingLabel, riderGoingLabel, walkGoingLabel, loadLabel, mapEdgeName, truckGoingLabel, tripEnds, type TripEnd } from "./ui/CarPanel";

/** The city this tab runs, kept for the tab's life so a reload comes back to it. */
const TAB_CITY_KEY = "city-council:city";

function tabCity(): string | null {
  try {
    return sessionStorage.getItem(TAB_CITY_KEY);
  } catch {
    return null;
  }
}

function setTabCity(id: string): void {
  try {
    sessionStorage.setItem(TAB_CITY_KEY, id);
  } catch {
    // Without it a reload opens the most recently opened city, as a new tab does.
  }
}

/** True from the moment this tab has chosen another city until the reload that opens it. */
let switching = false;

// `?load=<address>` opens the city file at that address on this site in
// place of the city this tab would open, in this page load, as an import
// does after its reload. Playwright opens its fixtures this way. The address
// comes out of the page's own, so a reload stays on the city it opened.
const load = takeLoadAddress(location.search);
if (load.address !== null) history.replaceState(history.state, "", `${location.pathname}${load.rest}${location.hash}`);

// Every city opens behind the loading screen (issue #327). It is in
// index.html, so it is up from the first paint, and it comes down once the
// start view is drawn at the player's graphics preset with nothing left to
// build. A file the page fetches is a saved city from the start.
const loadingRoot = document.querySelector<HTMLElement>(".loading");
const uiRoot = document.getElementById("ui");
if (!loadingRoot || !uiRoot) throw new Error("the loading screen or #ui is missing from index.html");
const loading = createLoadingScreen(loadingRoot, uiRoot, () => {
  tellHidden();
  shownView?.setCovered(false);
});
if (load.address !== null) loading.advance("reading");

/** Resolves once the browser has painted what the page changed before the call. */
function painted(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

// Playwright's chromium project turns this on (test-switch.ts, issue #226). A player's page never reads a key it has.
const testSwitch = readTestSwitch(localStore());
// Under the test switch only, the worker may hold every demand bar at one
// value, so any zoning grows without a working economy (M3-07).
/**
 * The steps of reading a saved city, the page's and the worker's, by
 * `performance.now()`, for the report a stalled e2e load prints (#450).
 * The loading screen says only that it is reading until the save is read.
 */
const readSteps: { step: string; at: number }[] = [];
const readStep = (step: string): void => void readSteps.push({ step, at: Math.round(performance.now()) });
const worker = createWorkerTransport(tabCity(), load.address !== null, testSwitch.autosave, testSwitch.heldDemand, testSwitch.milestones);
if (load.address !== null) {
  // The worker waits for this message before it opens any city, so one is sent whatever happens.
  const address = load.address;
  readStep("fetching the file");
  void fetchCityFile(address, location.href)
    .catch((error: unknown): LoadFileMessage => ({
      channel: SAVES_CHANNEL,
      type: "load",
      fileName: address,
      bytes: null,
      error: `It could not be fetched: ${error instanceof Error ? error.message : String(error)}.`,
    }))
    .then((file) => {
      readStep(file.bytes ? `file fetched, ${file.bytes.byteLength} bytes` : `file not fetched: ${file.error}`);
      worker.saves.send(file, file.bytes ? [file.bytes] : []);
      readStep("file sent to the worker");
    });
}
const mirror = new SimMirror(worker.sim, LOCAL_PLAYER_ID);
// A worker that throws sends no city, so nothing would take the screen down.
worker.onError(() => loading.done());

// Sound (issue M3-02). The settings are kept in this browser, like the
// graphics preset. The audio context is made on the first click or key,
// because browsers block audio before one.
useSound.setState(loadSound(localStore()));
const sound = new SoundEngine({ createContext: () => new AudioContext(), settings: useSound.getState() });
const commandCues = new CommandCues();
// Wind and construction (issue M3-19), set from the camera each frame in startCamera.
const ambience = new Ambience(sound);
const unlockSound = (): void => sound.unlock();
// Some browsers count only a finished tap or click as a gesture that may start audio, so each of these tries.
for (const event of ["pointerdown", "pointerup", "click", "touchend", "keydown"]) window.addEventListener(event, unlockSound, { capture: true });

/** The player changed a sound setting. */
function setSound(patch: Partial<SoundSettings>): void {
  const next = { ...useSound.getState(), ...patch };
  useSound.setState(next);
  saveSound(localStore(), next);
  sound.setSettings(next);
}
const saves = new SaveClient(worker.saves);
const simClock = new ClockClient(worker.clock);
// For tests: with `?heldclock` the sim steps only when the page says, from
// the first step (issue #224). Sent before anything else, so it is in place
// before the worker's clock can step.
if (new URLSearchParams(location.search).has("heldclock")) simClock.hold().catch(() => undefined);

saves.subscribe((status) => {
  document.body.dataset["saveLoaded"] = "true";
  // The worker hosts nothing, so no snapshot comes to take the screen down.
  if (status.openElsewhere) loading.done();
  document.body.dataset["openElsewhere"] = String(status.openElsewhere);
  // Once a switch has picked the next city, a status still on its way from
  // the worker must not put the old one back.
  if (!switching) setTabCity(status.city.id);
  // Nothing runs in this tab, so show the menu that offers another city.
  if (status.openElsewhere) setPanel("city", true);
});

/** Milliseconds this page took to generate each seed's terrain, for the render status. */
const terrainMs = new Map<number, number>();

/** The terrain for `seed` from the sim's cache, timed the first time this page generates it. */
function pageTerrain(seed: number): Terrain {
  const start = performance.now();
  const terrain = terrainOf(seed);
  if (!terrainMs.has(seed)) terrainMs.set(seed, performance.now() - start);
  return terrain;
}

// The worker says which seed it is opening before it generates that city's
// terrain. Generating the page's copy now runs it alongside the worker's,
// where waiting for the snapshot would run the two one after the other
// (#203). The map drawn later and the mirror's cell index read the cached copy.
saves.onOpening((seed, saved) => {
  if (mirror.state) return;
  if (!saved) {
    pageTerrain(seed);
    return;
  }
  // The terrain holds the main thread for a moment, so the screen is painted first.
  loading.advance("reading");
  void painted().then(() => {
    if (!mirror.state) pageTerrain(seed);
  });
});
saves.onLoading((stage) => loading.advance(stage));
saves.onReading((step) => readStep(`worker: ${step}`));
saves.onOpening((seed, saved) => readStep(`worker: opening seed ${seed}${saved ? ", saved" : ", new"}`));

/** Saves now and resolves with the worker's status after the write. */
function saveNow(): Promise<SaveStatus> {
  return saves.save("manual");
}

// The city stops while its tab is hidden, and goes on at the same speed when
// it shows again, so a tab left in the background does not run it on for
// years. Not a pause: the speed is the city's own state and stays as the
// player left it. Sent before the save, so the city saved is the one the
// player comes back to. A page opened in a background tab starts stopped (#680).
// So does every page: behind the loading screen the player cannot see the
// city, and it starts when the screen comes down.
const tellHidden = (): void => void simClock.setHidden(document.visibilityState === "hidden" || loading.visible).catch(() => undefined);
tellHidden();

// Save when the tab is hidden: the player may be closing it, and a hidden
// tab may be frozen or discarded without further warning.
document.addEventListener("visibilitychange", () => {
  tellHidden();
  if (document.visibilityState === "hidden") void saves.save("hidden");
  // No frame comes in a hidden tab to stop the wind, so its audio is paused there (issue M3-19).
  sound.setHidden(document.visibilityState === "hidden");
});

/**
 * Sends a command and resolves once the sim has applied it, or with why it
 * did not, and records that for the activity log.
 */
async function sendCommand(type: string, payload: unknown = {}): Promise<CommandResult> {
  const settled = await mirror.sendCommandSpending(type, payload);
  const result: CommandResult = settled.ok ? { ok: true } : settled;
  useUi.setState({ lastCommand: result.ok ? `${type}: ok` : `${type}: refused, ${result.reason}` });
  // The cue follows the sim's answer, so a refusal never sounds like a success.
  const cue = commandCues.cueFor(type, payload, result);
  if (cue) sound.play(cue);
  // And one for the money it took, once per command however many segments it built (M4-14).
  const money = moneyCue(settled);
  if (money) sound.play(money);
  return result;
}

// A milestone reached in play (M4-14): its sound, and the notice. One the
// city had already, on opening it or after a reload, makes neither.
const milestoneWatch = new MilestoneWatch();
mirror.subscribe((update) => {
  const state = mirror.state;
  const reached = milestoneWatch.update(state?.milestones ?? null, state?.tick ?? 0, update.kind);
  if (reached.length === 0 || !state) return;
  sound.play("milestone");
  useUi.setState({ milestoneNotice: { milestones: reached, tick: state.tick } });
});

// A refusal's reason is about the history as it stood. Once the history
// changes, as when the player builds again, it no longer applies.
let undoHistory: unknown = null;
mirror.subscribe(() => {
  const history = mirror.state?.undo ?? null;
  if (history === undoHistory) return;
  undoHistory = history;
  if (useUi.getState().undoNote !== null) useUi.setState({ undoNote: null });
});

/** Takes back this player's newest road or zoning change, and keeps the reason if the sim refuses. */
async function undo(): Promise<CommandResult> {
  useUi.setState({ undoNote: null });
  const result = await sendCommand("Undo");
  if (!result.ok) useUi.setState({ undoNote: result.reason });
  return result;
}

// City files. The worker writes the file bytes and checks imported ones; the
// page only hands bytes to and from the browser's file handling.

/** Downloads the running city as a `.city` file named after it. */
async function downloadCity(): Promise<DownloadedCity> {
  const result = await saves.exportCity();
  if (!result.ok) {
    useUi.setState({ fileProblem: result.error });
    throw new Error(result.error);
  }
  const { fileName, tick, bytes } = result;
  const hash = hashState(deserialize(new Uint8Array(bytes)).state);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // The browser has the file by the time this runs.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  useUi.setState({ fileProblem: null, fileNote: `Downloaded ${fileName} at tick ${tick}.` });
  return { fileName, tick, hash };
}

/** A note to show after the reload that opens another city. */
const RELOAD_NOTE_KEY = "city-council:imported";

/**
 * Opens city `cityId`, which the worker has just stored or marked, by
 * reloading the page, with `note` shown once it has. The worker opens the
 * city this tab asks for.
 */
function reloadInto(cityId: string, note: string): void {
  switching = true;
  setTabCity(cityId);
  try {
    sessionStorage.setItem(RELOAD_NOTE_KEY, note);
  } catch {
    // The note is a nicety.
  }
  location.reload();
}

/**
 * Imports a city file as a new city and opens it. A file that is not a good
 * city is reported and nothing changes.
 */
async function importCityFile(file: File): Promise<void> {
  useUi.setState({ fileProblem: null, busy: true });
  const result = await saves.importCity(file.name, await file.arrayBuffer());
  if (!result.ok) {
    useUi.setState({ fileProblem: result.error, busy: false });
    return;
  }
  reloadInto(result.city.id, `Imported "${result.city.name}" from ${file.name}.`);
}

/** Saves the running city, starts a new one from `seed` and opens it. */
async function newCity(name: string, seed: number): Promise<void> {
  useUi.setState({ fileProblem: null, busy: true });
  const result = await saves.newCity(name, seed);
  if (!result.ok) {
    useUi.setState({ fileProblem: result.error, busy: false });
    return;
  }
  reloadInto(result.city.id, `Started "${result.city.name}" from seed ${result.city.seed}.`);
}

/** Saves the running city and opens saved city `id`. */
async function openCity(id: string): Promise<void> {
  useUi.setState({ fileProblem: null, busy: true });
  const result = await saves.openCity(id);
  if (!result.ok) {
    useUi.setState({ fileProblem: result.error, busy: false });
    return;
  }
  reloadInto(result.city.id, `Opened "${result.city.name}" at tick ${result.city.tick}.`);
}

/** Gives the running city a new name, or says why not. No reload: the top bar and the list follow the status. */
async function renameCity(name: string): Promise<string | null> {
  const result = await saves.renameCity(name);
  return result.ok ? null : result.error;
}

try {
  const note = sessionStorage.getItem(RELOAD_NOTE_KEY);
  sessionStorage.removeItem(RELOAD_NOTE_KEY);
  useUi.setState({ fileNote: note });
} catch {
  // As above.
}

// `?debug` opens the debug panel at load, for walkthroughs and bug reports.
if (new URLSearchParams(location.search).has("debug")) setPanel("debug", true);

let persistence: PersistenceResult | null = null;
void requestPersistence().then((result) => {
  persistence = result;
  document.body.dataset["persistence"] = result;
  if (result !== "persisted") {
    useUi.setState({
      storageNote:
        result === "declined"
          ? "This browser did not agree to keep saved cities for good, so it may clear them if disk space runs low."
          : "This browser cannot promise to keep saved cities, so it may clear them if disk space runs low.",
    });
  }
});

/** The map on screen, once there is one. The road tool checks previews against it. */
let shownTerrain: Terrain | null = null;

// The cars on screen (M5-19): drawn from the routes the last assignment gave, asked of the sim and the mirror. They send nothing.
const trafficCars = createTrafficCars({
  state: () => mirror.state,
  terrain: () => shownTerrain,
  building: (id) => mirror.building(id),
  segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
  tripPopsMany: (pairs, period, count) => mirror.tripPopsMany(pairs, period, count),
  crossings: () => walkers.crossings(),
});
/** The people the last frame drew, once the view is up. */
let drawnWalkers: () => number = () => 0;
/** Where a stop is drawn, once the view is up. */
let stopDrawnAt: View["stopPlace"] = () => null;
/** The bus station stop `id` belongs to, or null (M6-24). */
const stationAt = (id: number) => stationSite({ state: () => mirror.state, terrain: () => shownTerrain, building: (b) => mirror.building(b) }, id, (typeId) => NORTH_AMERICAN.stationYard(typeId));
// The people on the sidewalks (M6-15): from the walks the sim gives for the zones in view, in the same period. They send nothing either.
const walkers = createWalkers({
  state: () => mirror.state,
  terrain: () => shownTerrain,
  building: (id) => mirror.building(id),
  zoneWalks: (zones, period, count) => mirror.zoneWalks(zones, period, count),
  ...createStopSpots(() => mirror.state, (id) => stopDrawnAt(id), (id) => stationAt(id)),
  cars: () => trafficCars.cars(),
  buses: () => buses.ways(),
  light: (node, seg, ahead) => trafficCars.light(node, seg, ahead),
  transit: {
    rides: createBusRides(() => mirror.state),
    buses: () => buses.buses(),
    bus: (id) => buses.bus(id),
    runs: (id) => buses.runs(id),
    next: (line, hop) => buses.next(line, hop),
  },
});
// The cars drive in the period the traffic overlay's picker shows (#482), the morning peak until the player picks another.
trafficCars.setPeriod(useUi.getState().trafficPeriod);
/** The buses and bars the last frame drew, once the view is up. */
let drawnBuses: () => { buses: number; bars: number } = () => ({ buses: 0, bars: 0 });
// The buses on screen (M6-14): each line's, on the path its last landing gave it, in the same period. They send nothing either.
const buses = createBuses({ state: () => mirror.state, terrain: () => shownTerrain, stopAt: (id) => stopDrawnAt(id), stationAt: (id) => stationAt(id) }, NORTH_AMERICAN.bus.length);
buses.setPeriod(useUi.getState().trafficPeriod);
walkers.setPeriod(useUi.getState().trafficPeriod);
useUi.subscribe((now, before) => {
  if (now.trafficPeriod === before.trafficPeriod) return;
  trafficCars.setPeriod(now.trafficPeriod);
  walkers.setPeriod(now.trafficPeriod);
  buses.setPeriod(now.trafficPeriod);
});
/** The cars and the walkers as the car panel sees them (M6-15): one of them is shown, followed and kept at a time, told apart by its id. */
const movers = {
  get: (id: number): Car | Walker | null => (id >= WALKER_IDS ? walkers.walker(id) : trafficCars.car(id)),
  follow(id: number | null): void {
    walkers.follow(id !== null && id >= WALKER_IDS ? id : null);
    trafficCars.follow(id !== null && id < WALKER_IDS ? id : null);
  },
  followed: (): number | null => trafficCars.followed() ?? walkers.followed(),
  keep(id: number | null): void {
    walkers.keep(id !== null && id >= WALKER_IDS ? id : null);
    trafficCars.keep(id !== null && id < WALKER_IDS ? id : null);
  },
};
/**
 * For tests: `driveCars` steps the motion clock (render/motion-clock.ts) by
 * hand in fixed steps, and the cars with it, while the game runs, even with
 * the clock frozen by the test hook or the test switch. A frame moves the
 * clock by its own length, and the cars at most `CARS.mostSecondsPerFrame`
 * of it, so a slow page drives fewer car seconds in the same wall time and
 * in bigger steps; a test that waits for something on the cars' clock
 * freezes it and drives it.
 */
let carsFrameHook: (seconds: number, moved: number) => void = () => undefined;
/** The view's motion clock, once the view is up. */
let motionClock: MotionClock | null = null;
/** The step `driveCars` moves the cars in, seconds: a frame at 30 frames a second. */
const CARS_DRIVE_STEP = 1 / 30;
function driveCars(seconds: number): void {
  for (let left = seconds; left > 1e-9; left -= CARS_DRIVE_STEP) {
    const step = Math.min(CARS_DRIVE_STEP, left);
    carsFrameHook(step, motionClock?.step(step) ?? 0);
  }
}

/**
 * What the car panel shows of `car`: the pop and its trip, with its buildings named as the building readout names
 * them; or a truck's load and its ends (M5.7-15), an outside connection named as its map edge and shown at the
 * path's end there, and an end in a zone with no building of its kind at the path's end too.
 */
function carCard(car: Car): CarCard {
  const name = (id: number): string => {
    const b = mirror.building(id);
    return b ? buildingLines(b).title : "Gone";
  };
  const truck = car.truck;
  if (truck) {
    const last = car.path.x.length - 1;
    const end = (building: number, zone: number, k: number) => {
      const at = { x: car.path.x[k] ?? 0, z: car.path.z[k] ?? 0 };
      if (building !== NO_PLACE) return { building, name: name(building), at: null };
      if (zone >= OUTSIDE_DESTINATION) return { building, name: mapEdgeName(at.x, at.z, shownTerrain ? mapSize(shownTerrain) : mapSize(TERRAIN_BALANCE)), at };
      return { building, name: "A street in the district", at };
    };
    const from = end(truck.from, car.origin, 0);
    const to = end(truck.to, car.destination, last);
    return {
      id: car.id,
      pop: -1,
      size: 0,
      trip: car.trip,
      home: NO_PLACE,
      place: NO_PLACE,
      homeDensity: null,
      homeName: "",
      placeName: "",
      going: truckGoingLabel(truck.load, car.origin >= OUTSIDE_DESTINATION, car.destination >= OUTSIDE_DESTINATION),
      freight: { load: loadLabel(truck.load), from, to },
    };
  }
  return { id: car.id, pop: car.pop, size: car.size, trip: car.trip, home: car.home, place: car.place, homeDensity: mirror.building(car.home)?.density ?? null, homeName: name(car.home), placeName: name(car.place), going: goingLabel(car.trip), freight: null };
}

/** Whether two bus cards say the same, so one that would not change is not drawn again each frame. */
function sameCard(a: BusCard, b: BusCard): boolean {
  return a.id === b.id && a.name === b.name && a.colour === b.colour && a.buses === b.buses && a.stop === b.stop && a.stops === b.stops && a.standing === b.standing && a.riders === b.riders && a.at?.x === b.at?.x && a.at?.z === b.at?.z;
}

/** What the bus card shows of `bus` now (M6-14), or null once its line is gone. */
function busCard(bus: Bus): BusCard | null {
  const state = mirror.state;
  if (!state || !isLine(state.lines as LineState, bus.line)) return null;
  const line = readLine(state.lines as LineState, bus.line);
  const row = linePathOf(state as unknown as Parameters<typeof linePathOf>[0], bus.line);
  if (!row) return null;
  // The list the bus drives, which a line changed since the landing no longer has. A loop's closing stop is its first.
  const { stops } = openStops(row.stops);
  const place = bus.to % Math.max(1, stops.length);
  const at = stopPoint(state.stops, stops[place] ?? -1);
  return { id: bus.id, line: bus.line, made: line.made, name: line.name, colour: line.colour, number: bus.index + 1, buses: line.buses, stop: place + 1, stops: stops.length, standing: bus.standing, riders: ridersAboard(state as unknown as Parameters<typeof ridersAboard>[0], bus.line, bus.hop, useUi.getState().trafficPeriod), at: at ? { x: at.x, z: at.z } : null };
}

/** What the card says of a bus rider's trip now (M6-18), or null for someone on foot all the way, or to a stop no bus takes them on from. */
function riderCard(w: Walker): RiderCard | null {
  const lines = mirror.state?.lines as LineState | undefined;
  const ride = w.rides[0];
  if (w.legs < 3 || !lines || (!ride && w.part !== WALK_FROM_STOP)) return null;
  const line = ride && isLine(lines, ride.line) ? readLine(lines, ride.line) : null;
  return { stage: w.stage, leg: w.leg, legs: w.legs, line: line && { name: line.name, colour: line.colour } };
}

/** How far `m` is, as the panel's progress bar shows it: along its path, or for someone on a bus in stops. */
function progressOf(m: Car | Walker): CarProgress {
  const rider = "stage" in m && m.rides.length > 0 ? m : null;
  const ride = rider?.rides[0];
  if (rider?.stage === "wait") return { done: 0, length: 1, rider: "wait" };
  if (rider?.stage === "ride" && ride) {
    const hops = linePathOf(mirror.state as unknown as Parameters<typeof linePathOf>[0], ride.line)?.hops.length ?? 1;
    const left = (from: number): number => ((ride.last - from + hops) % hops) + 1;
    const hop = buses.bus(rider.bus)?.hop ?? ride.last;
    const length = left(ride.first);
    const way = buses.way(rider.bus);
    const into = way && way.path.duration > 0 ? Math.floor((10 * way.seconds) / way.path.duration) / 10 : 0;
    // Still at the stop they got on at, the bus is on the hop before.
    return { done: hop === ride.before ? 0 : Math.max(0, length - left(hop)) + into, length, rider: "ride" };
  }
  return { done: Math.round(distanceAt(m.path, m.seconds) / 5) * 5, length: Math.round(m.path.length), ...(rider ? { rider: "toStop" as const } : {}) };
}

/** What the car panel shows of someone on foot (M6-15): the pop and its trip as for its car, and how long the walk takes at the sim's walking pace. */
function walkerCard(w: Walker): CarCard {
  const name = (id: number): string => {
    const b = mirror.building(id);
    return b ? buildingLines(b).title : "Gone";
  };
  const rider = riderCard(w);
  const walk = w.part === WALK_ALL ? "all" : w.part === WALK_TO_STOP ? "toStop" : "fromStop";
  return { id: w.id, pop: w.pop, size: w.size, trip: w.trip, home: w.home, place: w.place, homeDensity: mirror.building(w.home)?.density ?? null, homeName: name(w.home), placeName: name(w.place), going: rider ? riderGoingLabel(w.trip, rider) : walkGoingLabel(w.trip, walk), freight: null, walk: { part: walk, minutes: w.path.length / WALKING_SPEED / 60 }, ...(rider ? { rider } : {}) };
}

// The Plan switch (M5-04): with it on, the road, grid, upgrade and bulldoze tools send what a click would have done to a plan.
const planMode = new PlanDrafter({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  plans: () => mirror.state?.plans ?? null,
  player: () => mirror.playerId,
  send: (type, payload) => sendCommand(type, payload),
});

/**
 * The ends of the roads in the plan being drawn into, at the level roads are drawn at, for the road
 * tool's snap while the Plan switch is on: the ends the sim joins a new planned road's ends to, since
 * it joins only ends in the same plan at the same level. Kept until the plans, the plan or the level change.
 */
let planEndsFor: { plans: unknown; plan: number; level: number; ends: { x: number; z: number }[] } | null = null;
function targetPlanEnds(): readonly { x: number; z: number }[] {
  const plans = mirror.state?.plans;
  const plan = planMode.target();
  const level = BUILD_LEVELS[useUi.getState().roadLevel] ?? 0;
  if (!plans || plan === null || useUi.getState().planHidden.includes(plan)) return [];
  if (planEndsFor?.plans === plans && planEndsFor.plan === plan && planEndsFor.level === level) return planEndsFor.ends;
  const ends: { x: number; z: number }[] = [];
  for (let id = 0; id < plans.itemPlan.length; id++) {
    if (plans.itemPlan[id] !== plan || plans.itemKind[id] !== ITEM_ROAD) continue;
    const g = id * ITEM_GEOM;
    if (plans.itemLevelA[id] === level) ends.push({ x: plans.itemGeom[g] ?? 0, z: plans.itemGeom[g + 1] ?? 0 });
    if (plans.itemLevelB[id] === level) ends.push({ x: plans.itemGeom[g + 4] ?? 0, z: plans.itemGeom[g + 5] ?? 0 });
  }
  planEndsFor = { plans, plan, level, ends };
  return ends;
}

// A plan's id is free again once it is gone, and the next plan made takes it. So when the plans change,
// the ids of plans gone leave what is hidden and chosen, and a new plan with a reused id is neither.
let plansSeen: unknown = null;
/** The plans the items picked were last checked against. */
let selectedFrom: PlanView | null = null;
mirror.subscribe((update) => {
  const plans = mirror.state?.plans;
  // A snapshot settles nothing still waiting, so a plan being made when one arrived is let go.
  if (update.kind === "snapshot") planMode.reset();
  if (!plans || plans === plansSeen) return;
  plansSeen = plans;
  const ui = useUi.getState();
  const hidden = ui.planHidden.filter((id) => isPlan(plans, id));
  const chosen = ui.planChosen !== null && isPlan(plans, ui.planChosen) ? ui.planChosen : null;
  const compare = ui.planCompare !== null && isPlan(plans, ui.planCompare) && ui.planCompare !== chosen ? ui.planCompare : null;
  // Items built leave their plan, and a plan gone takes its items: what was picked holds only items still in the chosen
  // plan, each as it was when picked. An item id is reused once free, so one whose row changed is another item.
  const before = selectedFrom;
  const selected = chosen === null ? [] : ui.planSelected.filter((id) => plans.itemPlan[id] === chosen && (before === null || sameItemRow(readItem(before, id), readItem(plans, id))));
  selectedFrom = plans;
  if (hidden.length !== ui.planHidden.length || chosen !== ui.planChosen || compare !== ui.planCompare || selected.length !== ui.planSelected.length) {
    useUi.setState({ planHidden: hidden, planChosen: chosen, planCompare: compare, planSelected: selected });
  }
});
// Picking items on the map is for the map with no tool on: picking a tool, or turning the switch off, ends it.
useUi.subscribe((now, before) => {
  if (now.tool !== before.tool && now.tool !== null && now.planSelecting) useUi.setState({ planSelecting: false });
});
// Which plans this viewer hides is kept in this browser, by city (M5-05), never in sim state.
const hiddenPlans = new HiddenPlans(localStore());
saves.subscribe((status) => {
  if (!status || status.openElsewhere) return;
  hiddenPlans.open(status.city.id, (ids) => {
    const plans = mirror.state?.plans;
    // Before the first snapshot every id is taken as it was kept; the plans' first change drops those gone.
    useUi.setState({ planHidden: plans ? ids.filter((id) => isPlan(plans, id)) : ids });
  });
});
useUi.subscribe((now, before) => {
  if (now.planHidden !== before.planHidden) hiddenPlans.keep(now.planHidden);
});
// Flipping the switch part way through a continuous road starts a new chain from where it got to, so a
// segment never waits on one that went the other way.
useUi.subscribe((now, before) => {
  if (now.planOn !== before.planOn) roadTool.planSwitched();
});
// Lowering a road into a tunnel opens the underground view, where the tunnel is drawn, and raising it out closes the view again.
useUi.subscribe((now, before) => {
  if (now.roadLevel === before.roadLevel) return;
  const underground = undergroundAfterStep(before.roadLevel, now.roadLevel, now.underground);
  if (underground !== now.underground) useUi.setState({ underground });
});

const roadTool = new RoadToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  world: () =>
    mirror.state && shownTerrain
      ? {
          net: mirror.state.roads,
          terrain: shownTerrain,
          cells: zonedCellLookup(mirror.state),
          clears: (plan) => mirror.roadClears(plan),
          newCells: (plan) => mirror.roadCells(plan),
          price: (cost, clears, type) => mirror.price(cost, clears, type),
          pair: (payload) => mirror.pairCheck(payload),
        }
      : null,
  send: (payload) => sendCommand("BuildRoad", payload),
  sendPair: (payload) => sendCommand("BuildRoadPair", payload),
  lock: (type) => (mirror.state ? roadTypeLock(mirror.state, type) : null),
  plan: planMode,
  planEnds: targetPlanEnds,
  // Declared below; only called on a click, long after both exist.
  makeInterchange: (payload) => interchangeTool.makeFor(payload),
  interchangeFits: (payload) => interchangeTool.fitsFor(payload),
});

const gridTool = new GridToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  world: () =>
    mirror.state && shownTerrain
      ? { net: mirror.state.roads, terrain: shownTerrain, cells: zonedCellLookup(mirror.state), clears: (plan) => mirror.gridClears(plan), newCells: (plan) => mirror.gridCells(plan), price: (cost, clears, type) => mirror.price(cost, clears, type) }
      : null,
  send: (payload) => sendCommand("BuildRoadGrid", payload),
  plan: planMode,
});
mirror.subscribe((update) => gridTool.mirrorUpdated(update, (id) => mirror.building(id)?.corners ?? null));

const editTool = new EditToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  world: () =>
    mirror.state && shownTerrain
      ? { net: mirror.state.roads, terrain: shownTerrain, money: { clears: (plan) => mirror.upgradeClears(plan), price: (cost, clears, type) => mirror.price(cost, clears, type) } }
      : null,
  send: (type, payload) => sendCommand(type, payload),
  plan: planMode,
});

const bulldozeTool = new BulldozeToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  world: () => (mirror.state && shownTerrain ? { state: mirror.state, terrain: shownTerrain, people: (id: number) => mirror.buildingPeople(id), filled: (id: number) => mirror.jobsFilled(id) } : null),
  send: (type, payload) => sendCommand(type, payload),
  plan: planMode,
});

/** Counts every snapshot and delta, so the zone tool knows when what it worked out from the copy is stale. */
let cityVersion = 0;
mirror.subscribe(() => cityVersion++);
/** Counts only the updates that changed roads, cells or buildings, which a landmark's lot follows from (M4-17). The treasury is keyed apart. */
let lotVersion = 0;
mirror.subscribe((u) => {
  if (u.kind === "snapshot" || u.roadNodes.length > 0 || u.roadSegs.length > 0 || u.cellChunks.length > 0 || u.buildingIds.length > 0) lotVersion++;
});
// What the tools and the zoning overlay need is built after each snapshot, in a task of its own, so opening a tool never waits for it (issue #163).
mirror.subscribe((update) => {
  if (update.kind === "snapshot") setTimeout(() => mirror.prepareTools(), 0);
});
/** Whether Shift is held on the map, once the camera controls exist. */
let controlsShift: () => boolean = () => false;
/** Puts the camera's target at (x, z), once the camera is up (startCamera). */
let panCameraTo: (x: number, z: number) => void = () => {};
let fitCameraTo: (extent: number) => void = () => {};
let turnCameraNorth: () => void = () => {};
const zoneTool = new ZoneToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  city: () => mirror.state,
  version: () => cityVersion,
  whole: () => controlsShift(),
  send: (payload) => sendCommand("ZoneCells", payload),
  strokeId: () => mirror.upcomingSeq,
});
const landmarkTool = new LandmarkToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  city: () => mirror.state,
  version: () => lotVersion,
  plan: (payload) => mirror.planLandmark(payload),
  send: (payload) => sendCommand("PlaceLandmark", payload),
});
const stationTool = new StationToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  city: () => mirror.state,
  // Its lot follows from the lots and its stop from the roads and the other stops.
  version: () => cityVersion,
  plan: (payload) => mirror.planBusStation(payload),
  send: (payload) => sendCommand("PlaceBusStation", payload),
});
const stopTool = new StopToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  city: () => mirror.state,
  // A stop follows from the roads, the other stops and what the undo history keeps, and working one out is cheap.
  version: () => cityVersion,
  plan: (payload) => mirror.planStop(payload),
  send: (payload) => sendCommand("PlaceStop", payload),
});
// The way each bus line runs on the copy's roads (M6-06), found again only when the roads change.
let lineRoads = 0;
mirror.subscribe((u) => {
  if (u.kind === "snapshot" || u.roadNodes.length > 0 || u.roadSegs.length > 0) lineRoads++;
});
const lineRoutes = new LineRoutes(
  () => (mirror.state?.roads as RoadNet | undefined) ?? null,
  () => lineRoads,
);
const transitUse = new TransitUse(lineRoutes);
const lineTool = new LineToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  city: () => mirror.state,
  version: () => cityVersion,
  plan: (payload) => mirror.planStop(payload),
  send: (type, payload) => sendCommand(type, payload),
  started: raiseTool,
  // The line just made opens in the panel, which draws it. Under the tool, so Escape still reaches the next draft first.
  done: (id) => {
    selectLine(id);
    setPanel("lines", true);
    raiseTool();
  },
});
// A stop or a line that goes takes its place in the draft and in the panel with it.
let lineCityLines: unknown = null;
let lineCityStops: unknown = null;
mirror.subscribe(() => {
  const state = mirror.state;
  if (!state || (state.lines === lineCityLines && state.stops === lineCityStops)) return;
  lineCityLines = state.lines;
  lineCityStops = state.stops;
  lineTool.refresh();
  const selected = useUi.getState().lineSelected;
  if (selected !== null && ((state.lines.flags[selected] ?? 0) & LINE_IN_USE) === 0) selectLine(null);
});
// The interchange tool (M5.6-13): its draft is priced through the mirror and stored as one CreatePlan.
const interchangeTool = new InterchangeToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  city: () => mirror.state,
  version: () => lotVersion,
  player: () => mirror.playerId,
  send: (type, payload) => sendCommand(type, payload),
});
// The roundabout tool (M5.6-16): drafted, priced and stored as the interchange tool's are.
const roundaboutTool = new RoundaboutToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  city: () => mirror.state,
  version: () => lotVersion,
  player: () => mirror.playerId,
  send: (type, payload) => sendCommand(type, payload),
});
// The road signs tool (M5.7-20, M6-25). Its figures move with the traffic as well as the roads.
const junctionTool = new JunctionToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  city: () => mirror.state,
  version: () => cityVersion,
  send: (payload) => sendCommand("SetJunction", payload),
});
// However the interchange or roundabout tool is left, a draft open is kept as a plan.
useUi.subscribe((now, before) => {
  if (now.tool !== before.tool) interchangeTool.toolChanged(now.tool, before.tool);
  if (now.planOn !== before.planOn) interchangeTool.planToggled(now.planOn);
  if (now.tool !== before.tool) roundaboutTool.toolChanged(now.tool, before.tool);
  if (now.planOn !== before.planOn) roundaboutTool.planToggled(now.planOn);
});
// However the zone tool is left, by its button or by picking another tool, it drops its stroke.
useUi.subscribe((now, before) => {
  if (now.tool !== before.tool) zoneTool.toolChanged(now.tool, before.tool);
});
// The zone tool brings the zoning overlay with it and takes it away again; any other overlay stays as it was (issue M3-18).
useUi.subscribe((now, before) => {
  if (now.tool === before.tool) return;
  const overlay = overlayAfterTool(now.overlay, now.tool, before.tool);
  if (overlay !== now.overlay) useUi.setState({ overlay });
});

const routeTool = new RouteToolController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  net: () => mirror.state?.roads ?? null,
});
const blockOverlay = new BlockOverlayController({
  get: () => useUi.getState(),
  set: (patch) => useUi.setState(patch),
  net: () => mirror.state?.roads ?? null,
});
// Only a change to the roads can change a route or a block.
mirror.subscribe((update) => {
  if (update.kind === "snapshot" || update.roadSegs.length > 0 || update.roadNodes.length > 0) {
    routeTool.refresh();
    blockOverlay.refresh();
  }
});

// The graphics preset (issue M2-02). Kept in this browser's local storage,
// never in sim state or a city file. `?preset=` forces one for tests.
function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
const presetChoice = choosePreset(location.search, loadPreset(localStore()));
useGraphics.setState({
  wanted: presetChoice.preset,
  source: presetChoice.source,
  benchmark: {
    state: presetChoice.stored?.benchmarkMs != null ? "done" : "none",
    ms: presetChoice.stored?.benchmarkMs ?? null,
    backend: presetChoice.stored?.benchmarkBackend ?? null,
    thisVisit: false,
  },
});
document.body.dataset["presetSource"] = presetChoice.source;
document.body.dataset["benchmarkRan"] = "false";

/** The player picked a preset in the settings. */
function choosePresetInSettings(preset: Preset): void {
  const kept = loadPreset(localStore());
  savePreset(localStore(), {
    preset,
    source: "player",
    benchmarkMs: kept?.benchmarkMs ?? null,
    benchmarkBackend: kept?.benchmarkBackend ?? null,
  });
  useGraphics.setState({ wanted: preset, source: "player" });
  document.body.dataset["presetSource"] = "player";
}

const services: AppServices = {
  mirror,
  saves,
  sendCommand,
  undo,
  saveNow,
  downloadCity,
  importCityFile,
  newCity,
  openCity,
  renameCity,
  roadTool,
  gridTool,
  editTool,
  bulldozeTool,
  zoneTool,
  landmarkTool,
  stopTool,
  stationTool,
  lineTool,
  lineRoutes,
  transitUse,
  junctionTool,
  interchangeTool,
  roundaboutTool,
  planMode,
  routeTool,
  blockOverlay,
  setPreset: choosePresetInSettings,
  setSound,
  showBuilding(id) {
    const corners = mirror.building(id)?.corners;
    if (!corners || corners.length < 2) return;
    let x = 0;
    let z = 0;
    for (let i = 0; i < corners.length; i += 2) {
      x += corners[i] ?? 0;
      z += corners[i + 1] ?? 0;
    }
    // Going to a place lets a followed car go, as moving the camera by hand does.
    useCarPanel.setState({ following: false });
    useBusPanel.setState({ following: false });
    panCameraTo(x / (corners.length / 2), z / (corners.length / 2));
  },
  showPlace(x, z, extent) {
    useCarPanel.setState({ following: false });
    useBusPanel.setState({ following: false });
    panCameraTo(x, z);
    fitCameraTo(extent);
  },
  faceNorth: () => turnCameraNorth(),
};
mountUi(uiRoot, services);

// The renderer. Terrain is derived from the seed, so the client rebuilds it
// from the mirror's copy of state and draws it. Nothing here writes state.
const canvas = document.getElementById("view");
if (!(canvas instanceof HTMLCanvasElement)) throw new Error("#view canvas is missing from index.html");

function metres(hit: { x: number; y: number; z: number } | null): string {
  return hit ? `${hit.x.toFixed(1)}, ${hit.y.toFixed(1)}, ${hit.z.toFixed(1)} m` : "off the map";
}

/** What the page reports once the map is on screen. */
interface RenderStatus {
  backend: View["backend"];
  seed: number;
  /** Milliseconds this page spent generating the terrain, whenever it did: on the worker's word of the seed, or when the snapshot came. */
  terrainMs: number;
  buildMs: number;
  /** Milliseconds from navigation start to the loading screen coming down on the finished start view. */
  readyMs: number;
}

let status: RenderStatus | null = null;

/** Resolves after `n` animation frames. */
function frames(n: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(n);
  });
}

/**
 * Brings the lighting to the preset the page wants from Low, which the view
 * starts at, once the start view's nearest things are in the scene. On a
 * first visit the benchmark runs first and picks it. Resolves once that
 * preset is on. The loading screen covers it all.
 */
async function startGraphics(view: View): Promise<void> {
  const settled = () => {
    const g = useGraphics.getState();
    document.body.dataset["preset"] = g.shown ?? "";
    document.body.dataset["presetSettled"] = String(g.shown === g.wanted && g.benchmark.state !== "running");
  };
  const apply = async (preset: Preset): Promise<void> => {
    await view.setPreset(preset);
    useGraphics.setState({ shown: view.lighting().preset });
    settled();
  };
  useGraphics.setState({ shown: view.lighting().preset });
  settled();
  /** The last switch asked for by a change of the preset wanted. */
  let applying: Promise<void> = Promise.resolve();
  useGraphics.subscribe((now, before) => {
    if (now.wanted !== before.wanted) applying = apply(now.wanted);
    settled();
  });
  if (!presetChoice.runBenchmark) {
    await apply(useGraphics.getState().wanted);
    return;
  }
  useGraphics.setState({ benchmark: { state: "running", ms: null, backend: null, thisVisit: true } });
  document.body.dataset["benchmarkRan"] = "true";
  await apply("balanced");
  // Everything built first, so the draw is a real one and no building work lands in the time it takes.
  while (!view.settled()) await frames(1);
  let ms = Infinity;
  try {
    ms = await view.benchmark();
  } catch {
    // A benchmark that cannot run picks Low, the safe choice.
  }
  const picked = presetForBenchmark(ms);
  const backend = view.backend === "webgpu" ? "WebGPU" : "WebGL 2";
  const msOrNull = Number.isFinite(ms) ? Math.round(ms * 100) / 100 : null;
  const benchmark = { state: "done" as const, ms: msOrNull, backend, thisVisit: true };
  // The player may have chosen a preset while it ran. Their choice stands.
  if (useGraphics.getState().source === "player") {
    const kept = loadPreset(localStore());
    if (kept) savePreset(localStore(), { ...kept, benchmarkMs: msOrNull, benchmarkBackend: backend });
    useGraphics.setState({ benchmark });
    return;
  }
  savePreset(localStore(), { preset: picked, source: "benchmark", benchmarkMs: msOrNull, benchmarkBackend: backend });
  useGraphics.setState({ wanted: picked, benchmark });
  if (picked === "balanced") settled();
  await applying;
}

/** Frames of the finished start view drawn before the loading screen comes down. */
const FIRST_FRAMES = 3;

/** Resolves once the GPU device is lost (`View.deviceLost`), and never while it is there. `stop` ends the watch. */
function gpuLost(view: View): { lost: Promise<void>; stop: () => void } {
  let timer: ReturnType<typeof setInterval> | undefined;
  const lost = new Promise<void>((resolve) => {
    timer = setInterval(() => {
      if (view.deviceLost()) resolve();
    }, 500);
  });
  return { lost, stop: () => clearInterval(timer) };
}

/**
 * What is left once the start view's terrain, roads and nearest buildings
 * stand in the scene, behind the loading screen: the player's graphics preset, the shaders its layers need
 * later, and everything the start view has yet to build, in that preset's
 * look. Nothing is drawn till then (`View.setCovered`). Then a few frames of
 * it all, since a preset's first frame builds its shadow maps and
 * full-screen passes. The city stands still meanwhile
 * (`tellHidden`), so the build queues only ever empty.
 */
async function finishStartView(view: View): Promise<void> {
  loading.advance("graphics");
  // A lost device may never finish a compile, and the player should not wait on it: they get the page as it is.
  const { lost, stop } = gpuLost(view);
  try {
    await Promise.race([startGraphics(view).then(() => view.warmed()), lost]);
  } catch (error) {
    console.error("the graphics preset could not be set", error);
  } finally {
    stop();
  }
  loading.advance("detail");
  while (!view.settled()) await frames(1);
  view.setCovered(false);
  await frames(FIRST_FRAMES);
}

/** The camera and what it needs, once the first map is on screen. */
interface CameraHooks {
  rig: CameraRig;
  controls: CameraControls;
  /** The map the camera is over. Read only. */
  terrain: Terrain;
  /** Last ground point clicked, or null for a click off the map. */
  lastPick: GroundHit | null | undefined;
  /** Screen point, in CSS pixels, where world point (x, y, z) is drawn. */
  project(x: number, y: number, z: number): { x: number; y: number };
  /** Where the road tool's cursor lands now, with the guides that are on, or null. */
  snap(): Snap | null;
  /** The road segment the bulldozer or the upgrade tool would pick at screen point (sx, sy), or NONE (-1). */
  pickSegmentAt(sx: number, sy: number): number;
  /** The building whose drawn box is under screen point (sx, sy), or -1 (issue 116). */
  pickBuildingAt(sx: number, sy: number): number;
  /** The bus stop whose sign or shelter is under screen point (sx, sy), or -1 (M6-05). */
  pickStopAt(sx: number, sy: number): number;
  /** The bus stops whose ground is tinted now, and whether one's own is, for tests. */
  stopAreas?(): { all: number; one: boolean };
  /** What the bulldozer would pick at screen point (sx, sy), with its filters, or null. */
  bulldozeTargetAt(sx: number, sy: number): BulldozeTarget | null;
}

let resolveCamera: (hooks: CameraHooks) => void = () => undefined;
const cameraReady = new Promise<CameraHooks>((resolve) => {
  resolveCamera = resolve;
});

/** The view once it is up, for the test hook's synchronous reads. */
let shownView: View | null = null;
const viewReady = createView(canvas, wantsWebGL(location.search), { ...viewOptions(location.search), cheapFrames: testSwitch.cheapFrames, frozenClock: testSwitch.frozenClock }).then((view) => {
  shownView = view;
  view.setCovered(loading.visible);
  setViewReadout({ backend: view.backend === "webgpu" ? "WebGPU" : "WebGL 2" });
  useGraphics.setState({ backend: view.backend });
  let shownSeed: number | null = null;
  let graphicsStarted = false;
  let lastReadout = 0;
  view.onFrame((stats) => {
    if (stats.frameMs === 0 || performance.now() - lastReadout < 250) return;
    lastReadout = performance.now();
    setViewReadout({
      frame: `${stats.frameMs.toFixed(1)} ms (${stats.fps.toFixed(0)} fps)`,
      draws: `${stats.drawCalls}, ${(stats.triangles / 1000).toFixed(0)}k triangles`,
      gpuTime: gpuTimeText(view.gpuTime()),
    });
  });
  let hooks: CameraHooks | null = null;
  /** Shows the terrain of a city whose map is not on screen yet. Null when there was nothing to show. */
  const showMap = (): { seed: number; buildMs: number } | null => {
    const state = mirror.state;
    if (!state || state.seed === shownSeed) return null;
    shownSeed = state.seed;
    // The sim's cache, so the mirror's cell index and the tools read this
    // map and do not generate their own (#203).
    const terrain = pageTerrain(state.seed);
    shownTerrain = terrain;
    const t1 = performance.now();
    view.showTerrain(terrain);
    const t2 = performance.now();
    if (hooks) {
      hooks.terrain = terrain;
      hooks.rig.setTerrain(terrain);
    } else {
      hooks = startCamera(view, canvas, terrain);
      resolveCamera(hooks);
    }
    // Start looking at the first outside connection, where the player builds from.
    const start = startPose(terrain, state.roads, state.connections);
    hooks.rig.setPose(start.position, start.target);
    return { seed: state.seed, buildMs: t2 - t1 };
  };
  /**
   * Once the map `showMap` put up and what the snapshot drew on it are in
   * the scene, the page is ready. The first time, behind the loading screen, it
   * waits first for the buildings the start view draws, out to where they
   * are simplified (#327), so the preset's shaders are compiled with them in
   * the scene, and then for the preset and the rest (`finishStartView`).
   */
  const markReady = ({ seed, buildMs }: { seed: number; buildMs: number }) => {
    const startViewDrawn = () => !loading.visible || view.buildingsPendingNear(BUILDINGS.simpleRadius) === 0;
    const whenDrawn = () => {
      if (!startViewDrawn()) requestAnimationFrame(whenDrawn);
      else if (graphicsStarted) ready();
      else {
        graphicsStarted = true;
        document.body.dataset["mapDrawn"] = "true";
        void finishStartView(view).then(ready);
      }
    };
    const ready = () => {
      status = {
        backend: view.backend,
        seed,
        terrainMs: terrainMs.get(seed) ?? 0,
        buildMs,
        readyMs: performance.now(),
      };
      document.body.dataset["renderReady"] = "true";
      useUi.setState({ pageReady: true });
      // The frames before this one drew the city, so the screen comes down on it.
      loading.done();
    };
    requestAnimationFrame(whenDrawn);
  };
  // Roads come from the mirror alone: a snapshot draws them all, a delta
  // redraws the chunks its changed rows touch.
  const showRoads = (update: MirrorUpdate) => {
    const state = mirror.state;
    if (!state) return;
    if (update.kind === "snapshot") {
      view.showRoads(state.roads);
      // A snapshot may be another city: nothing asked about the last one is used.
      trafficCars.reset();
      buses.reset();
      showBus(null);
      walkers.reset();
    }
    else if (update.roadNodes.length > 0 || update.roadSegs.length > 0) view.updateRoads(update.roadNodes, update.roadSegs);
    else return;
    trafficCars.roadsChanged();
    buses.roadsChanged();
    walkers.roadsChanged();
    const roads = view.roadStats();
    if (roads) {
      setViewReadout({
        roads: `${roads.segmentPieces} segment pieces in ${roads.chunks} chunks`,
        roadRebuilds: `${roads.lastRebuilt} last, ${roads.totalRebuilt} total, ${roads.lastBuildMs.toFixed(1)} ms`,
      });
    }
  };
  /** Draws the bus stops as they are now, once the roads under them are drawn (M6-05). */
  const showStops = () => {
    const state = mirror.state;
    if (state) view.showStops(state.roads, state.stops);
  };
  // The cells a reserved corridor covers (M5-05), as slots, worked out again only when the plans, roads or cells change.
  let reservedFor: unknown = null;
  let reservedWorld = 0;
  let reservedSeen = -1;
  let reservedSet: ReadonlySet<number> = new Set();
  /** Each reserved road item's surface, as text, by the plans it came from: to see which chunks to draw again when it changes. */
  let reservedPiecesShown: Float64Array<ArrayBufferLike> = new Float64Array(0);
  const reservedSlotsNow = (): ReadonlySet<number> => {
    const state = mirror.state;
    if (!state) return reservedSet;
    if (reservedFor === state.plans && reservedSeen === reservedWorld) return reservedSet;
    reservedFor = state.plans;
    reservedSeen = reservedWorld;
    reservedSet = new Set(mirror.reservedSlots());
    return reservedSet;
  };
  /** The 500 m chunks the surface pieces `pieces`, eight numbers each, touch. */
  const piecesChunks = (pieces: Float64Array<ArrayBufferLike>): number[] => {
    const out = new Set<number>();
    const at = (v: number) => Math.min(CHUNKS_PER_SIDE - 1, Math.max(0, Math.floor(v / CHUNK_SIZE)));
    for (let p = 0; p < pieces.length; p += 8) {
      let minX = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxZ = -Infinity;
      for (let k = 0; k < 8; k += 2) {
        minX = Math.min(minX, pieces[p + k] ?? 0);
        maxX = Math.max(maxX, pieces[p + k] ?? 0);
        minZ = Math.min(minZ, pieces[p + k + 1] ?? 0);
        maxZ = Math.max(maxZ, pieces[p + k + 1] ?? 0);
      }
      for (let j = at(minZ); j <= at(maxZ); j++) for (let i = at(minX); i <= at(maxX); i++) out.add(j * CHUNKS_PER_SIDE + i);
    }
    return [...out];
  };
  mirror.subscribe((update) => {
    if (update.kind === "snapshot" || update.roadSegs.length > 0 || update.cellChunks.length > 0) reservedWorld++;
    const plans = mirror.state?.plans;
    const roads = mirror.state?.roads;
    if (!plans || !roads || update.kind === "snapshot") {
      reservedPiecesShown = plans && roads ? reservedPieces(roads, plans) : new Float64Array(0);
      return;
    }
    // A reservation switched on or off, or a reserved plan's roads changed: the chunks under the old and new ground are drawn again.
    const pieces = reservedPieces(roads, plans);
    if (pieces === reservedPiecesShown) return;
    const same = pieces.length === reservedPiecesShown.length && pieces.every((v, i) => v === reservedPiecesShown[i]);
    const before = reservedPiecesShown;
    reservedPiecesShown = pieces;
    if (!same) view.updateCells([...new Set([...piecesChunks(before), ...piecesChunks(pieces)])]);
  });
  // The zoning overlay reads cells from the mirror alone: a snapshot redraws
  // every chunk, a delta the chunks the mirror says it changed. A chunk that
  // changes while the overlay is off is redrawn when it comes back on.
  view.setCellSource({
    shapes: (chunk) => mirror.cellShapesInChunk(chunk),
    cells: () => mirror.state?.cells ?? null,
    built: (shapes) => mirror.buildingsOnSlots(shapes.slots),
    // Free zoned ground where no building type fits, hatched (issue M2-15), and ground a plan's corridor reserves, hatched in the plan colour (M5-05).
    marks: (chunk, shapes) => {
      const marks = mirror.lotMarksInChunk(chunk, shapes);
      const reserved = reservedSlotsNow();
      if (!marks || reserved.size === 0) return marks;
      for (let k = 0; k < shapes.slots.length; k++) if (reserved.has(shapes.slots[k] ?? -1)) marks[k] = 2;
      return marks;
    },
    // Each cell's land value, worked out from the copy by the sim's own code (issue M3-18).
    values: (shapes) => mirror.landValuesOfShapes(shapes),
    // Each cell's block's or open ground's net income a year, from the figures last worked out (issue M4-18).
    budget: (chunk, shapes) => mirror.budgetBytesOfShapes(chunk, shapes),
    // Each cell's traffic zone's bike trips a day, as the last landing left them (M6-16).
    cycling: (shapes) => mirror.cyclingBytesOfShapes(shapes),
  });
  // Buildings come from the mirror alone too: a snapshot draws them all,
  // nearest the camera first, and a delta the chunks it changed.
  view.setBuildingSource({
    buildingsInChunk: (chunk) => mirror.buildingsInChunk(chunk),
    buildingChunk: (id) => mirror.buildingChunk(id),
    landmarkLook: (type, builtAt) => mirror.landmarkLook(type, builtAt),
    // An industrial building's stacks, trailers and containers follow its jobs filled and its zone's trade (M5.7-16).
    jobsFilled: (id) => mirror.jobsFilled(id),
    loadsOf: (id, x, z) => mirror.buildingLoads(id, x, z),
  });
  // Its trailers and containers are placed again when a landing moves its jobs filled, and every building's when the
  // day's balance moves. A landing brings a new array of trade figures however few changed, so they are compared.
  let tradeSeen: Float64Array | null = null;
  let tradeKept = new Float64Array(0);
  mirror.subscribe((u) => {
    const trade = mirror.state?.traffic.trade ?? null;
    let moved = u.kind === "snapshot";
    if (trade !== tradeSeen) {
      tradeSeen = trade;
      const next = trade ?? new Float64Array(0);
      if (next.length !== tradeKept.length || next.some((v, i) => v !== tradeKept[i])) moved = true;
      tradeKept = next.slice();
    }
    if (moved) view.refreshFreight();
    else if (u.kind !== "snapshot" && u.peopleIds.length > 0) view.refreshFreight([...new Set(u.peopleIds.map((id: number) => mirror.buildingChunk(id)).filter((c: number) => c >= 0))]);
  });
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const buildingReadout = () => {
    const b = view.buildingStats();
    document.body.dataset["buildingsPending"] = String(b?.pending ?? 0);
    document.body.dataset["buildingsDrawn"] = String(b?.buildings ?? 0);
    document.body.dataset["buildingsUnderConstruction"] = String(b?.building ?? 0);
    document.body.dataset["scaffolds"] = String(b?.scaffolds ?? 0);
    // Every chunk shows the form it wants, with no fade under way (issue M2-13).
    document.body.dataset["buildingsSettled"] = String(b !== null && b.pending === 0 && b.fading === 0 && b.waiting === 0);
    if (!b || (b.buildings === 0 && b.totalWrites === 0)) return;
    const form = (f: { buildings: number; meshes: number }) => `${f.buildings} in ${f.meshes} ${f.meshes === 1 ? "mesh" : "meshes"}`;
    setViewReadout({
      buildings: `${b.buildings} in ${b.models} models`,
      buildingUpdates: `${count(b.lastWrites, "instance")} and ${count(b.lastRebuilt, "chunk")} rebuilt last, ${count(b.totalWrites, "instance")} in all, ${b.lastBuildMs.toFixed(1)} ms; ${b.lastMerged} merged last, ${b.totalMerged} in all`,
      buildingForms: `full ${form(b.forms.full)}, simple ${form(b.forms.simple)}, boxes ${form(b.forms.box)}, blocks ${form(b.forms.flat)}${b.fading > 0 ? `, ${b.fading} fading` : ""}${b.building > 0 ? `; ${b.building} under construction, ${b.scaffolds} in scaffolding` : ""}`,
    });
  };
  const showBuildings = (update: MirrorUpdate) => {
    if (update.kind === "snapshot") view.showBuildings();
    else if (update.roadChunks.length > 0 || update.cellChunks.length > 0 || update.buildingChunks.length > 0 || update.buildingIds.length > 0) {
      view.updateBuildings(update.roadChunks, [...new Set([...update.cellChunks, ...update.buildingChunks])], update.buildingIds);
    }
  };
  view.onFrame(buildingReadout);
  const cellReadout = () => {
    const cells = view.cellStats();
    document.body.dataset["zoningOverlay"] = String((cells?.visible ?? false) && cells?.colouring === "zoning");
    const overlayNow = useUi.getState().overlay;
    document.body.dataset["overlay"] = cells?.visible || overlayNow === "traffic" || overlayNow === "transit" ? (overlayNow ?? "") : "";
    document.body.dataset["trafficShown"] = String(view.trafficShown());
    document.body.dataset["cellsPending"] = String(cells?.pending ?? 0);
    document.body.dataset["cellsReserved"] = String(cells?.reserved ?? 0);
    if (!cells || cells.totalRebuilt === 0) return;
    setViewReadout({
      cells: `${cells.zoned} zoned and ${cells.unzoned} unzoned in ${cells.chunks} chunks`,
      cellRebuilds: `${cells.lastRebuilt} last, ${cells.totalRebuilt} total, ${cells.lastBuildMs.toFixed(1)} ms; at most ${cells.slowestFrameMs.toFixed(1)} ms a frame and ${cells.slowestMarksMs.toFixed(1)} ms of lot marks a chunk, after a first ${cells.firstFrameMs.toFixed(1)} and ${cells.firstMarksMs.toFixed(1)}`,
    });
  };
  /** The city centre land value was last drawn from, to see when it moves. */
  let centreKey = "";
  /** The assignment land value's congestion and noise were last drawn from, its start tick, to see when one lands (M5-17). */
  let trafficFrom = -1;
  /** The bike trips the cycling overlay's cells were last drawn from, to see when a landing replaces them (M6-16). */
  let bikesDrawn: unknown = null;
  /**
   * The game day the budget overlay's figures were last worked out on, or
   * -1 for not since it was turned on (issue M4-18). They move as people
   * come and go, so while the overlay shows they are worked out again once a
   * game day, and when roads change, and every cell coloured
   * again.
   */
  let budgetDay = -1;
  const refreshBudgets = (force: boolean) => {
    if (useUi.getState().overlay !== "budget" || !mirror.state) return;
    const day = Math.floor(mirror.state.tick / TIME_BALANCE.ticksPerDay);
    if (!force && day === budgetDay) return;
    budgetDay = day;
    mirror.refreshBudgets();
    document.body.dataset["budgetMs"] = mirror.budgetFigures.ms.toFixed(1);
    view.revalueCells();
  };
  const showCells = (update: MirrorUpdate) => {
    // A new block, or one gone, is worked out at once; buildings and people wait for the day's refresh, so a growing city does not work it all out on every delta.
    refreshBudgets(update.kind === "snapshot" || update.roadChunks.length > 0);
    const c = mirror.state?.centre;
    const centre = c ? `${c.x},${c.z},${c.weight}` : "";
    // A morning peak's landing moves congestion and noise anywhere on the map, as a move of the centre moves every value.
    // A landing that left the morning peak alone moves neither: land value reads the morning peak alone.
    const from = mirror.state?.traffic.from ?? -1;
    const morning = from !== trafficFrom && from >= 0 && mirror.state?.traffic.periodFrom[MORNING_PEAK] === from;
    const bikes = mirror.state?.bikeTrips ?? null;
    const rode = bikes !== bikesDrawn && useUi.getState().overlay === "cycling";
    bikesDrawn = bikes;
    const moved = centre !== centreKey || morning || rode;
    centreKey = centre;
    trafficFrom = from;
    if (update.kind === "snapshot") {
      view.showCells();
      return;
    }
    // Cells a building came onto or left are drawn again, without it or with it.
    if (update.cellChunks.length > 0 || update.buildingChunks.length > 0) view.updateCells([...new Set([...update.cellChunks, ...update.buildingChunks])]);
    // Land value follows the centre, which moves once a game month, the
    // traffic, which moves when an assignment lands, and the roads and
    // buildings nearby. An industrial building's reach (400 m at most) and
    // a road's noise (360 m at most) are inside the chunks next to its own.
    if (moved) view.revalueCells();
    else if (update.roadChunks.length > 0 || update.buildingChunks.length > 0) {
      view.revalueCells([...new Set([...update.roadChunks, ...update.buildingChunks].flatMap(withNeighbours))]);
    }
  };
  // Chunks are built over frames, so the readout follows the frames.
  view.onFrame(cellReadout);
  const setCellsVisible = (on: boolean) => {
    view.setCellsVisible(on);
    cellReadout();
  };
  // The underground view (M5-09): the page's alone, never sent to the sim or saved.
  const showUnderground = (on: boolean) => {
    view.setUnderground(on);
    document.body.dataset["underground"] = String(on);
  };
  showUnderground(useUi.getState().underground);
  useUi.subscribe((now, before) => {
    if (now.underground !== before.underground) showUnderground(now.underground);
  });
  // One overlay at a time on the same cell meshes, coloured by what it shows (issue M3-18).
  useUi.subscribe((now, before) => {
    if (now.overlay === before.overlay) return;
    // The figures are worked out before the cells are coloured by them.
    budgetDay = -1;
    refreshBudgets(true);
    view.setCellColouring(colouringOf(now.overlay));
    // The two overlays that colour roads share the roads' texels, so the one coming on writes its own.
    if (now.overlay === "cycling" || before.overlay === "cycling") {
      trafficSeen = null;
      showRoadColours();
    }
    view.setTrafficOverlay(coloursRoads(now.overlay));
    setCellsVisible(showsCells(now.overlay));
  });
  // The traffic colour on the roads (issue #482): each segment's step of the
  // scale in the period picked, written again when the copy's traffic is a
  // new object, as a landing or a road change makes it, or the period changes.
  let trafficSeen: unknown = null;
  let periodSeen = -1;
  let trafficScratch: Float32Array = new Float32Array(0);
  const showTraffic = () => {
    const state = mirror.state;
    const period = useUi.getState().trafficPeriod;
    if (!state || (state.traffic === trafficSeen && period === periodSeen)) return;
    trafficSeen = state.traffic;
    periodSeen = period;
    const start = performance.now();
    const written = mirror.trafficColours(period, trafficScratch);
    if (!written) return;
    trafficScratch = written.colours;
    view.setTraffic(written.colours, written.segments);
    document.body.dataset["trafficPeriod"] = String(period);
    document.body.dataset["trafficFrom"] = String(state.traffic.from);
    document.body.dataset["trafficColourMs"] = (performance.now() - start).toFixed(1);
    // And what the overlay's average took to take in the landing (M5.7-02), before the colours were written.
    document.body.dataset["trafficAverageMs"] = mirror.trafficAverageMs.toFixed(1);
  };
  // The cycling overlay's colours on the roads that have bike lanes (M6-16), in the same texels.
  const showBikeLanes = () => {
    const written = mirror.bikeLaneColours(trafficScratch);
    if (!written) return;
    trafficScratch = written.colours;
    view.setTraffic(written.colours, written.segments);
  };
  /** Writes the roads' colours for the overlay on: the bike lanes for cycling, and the traffic for any other, so it is there when its overlay comes on. */
  const showRoadColours = () => {
    if (useUi.getState().overlay === "cycling") showBikeLanes();
    else showTraffic();
  };
  useUi.subscribe((now, before) => {
    if (now.trafficPeriod !== before.trafficPeriod) showRoadColours();
  });
  // Buildings under construction draw at the tick on screen (issue 136): the
  // mirror's, run on between deltas at the city's speed. `?noconstruction`
  // draws every building finished, to show the sim does not depend on it.
  const construction = !new URLSearchParams(location.search).has("noconstruction");
  const clock = createGameClock();
  const watchClock = (update: MirrorUpdate) => {
    const state = mirror.state;
    if (!state) return;
    if (update.kind === "snapshot") clock.reset(state.tick, state.speed, performance.now());
    else clock.observe(state.tick, state.speed, performance.now());
  };
  // With the worker's clock held (tests, issue #224) the next tick comes only
  // when the test asks, so the screen shows the mirror's tick and does not run on.
  if (construction) view.onBeforeFrame(() => view.setGameTick(mirror.state ? (simClock.held ? mirror.state.tick : clock.at(performance.now())) : null));
  const draw = (update: MirrorUpdate) => {
    const shown = showMap();
    showRoads(update);
    showStops();
    // The bike lanes change only with the roads.
    if (useUi.getState().overlay !== "cycling" || update.kind === "snapshot" || update.roadSegs.length > 0) showRoadColours();
    showCells(update);
    showBuildings(update);
    if (shown) markReady(shown);
  };
  /**
   * True while the first snapshot is drawn behind the loading screen. Each
   * part reads the copy as it is when it runs, so the deltas that come
   * meanwhile need nothing of their own.
   */
  let staging = false;
  /**
   * Draws the first snapshot behind the loading screen a part at a time,
   * each after the screen has painted the stage it is in, since each holds
   * the main thread (issue #327).
   */
  const drawStaged = async () => {
    staging = true;
    let shown: ReturnType<typeof showMap> = null;
    let whole = false;
    try {
      loading.advance("map");
      await painted();
      shown = showMap();
      loading.advance("view");
      await painted();
      const snapshot: MirrorUpdate = { kind: "snapshot" };
      showRoads(snapshot);
      showStops();
      showRoadColours();
      showCells(snapshot);
      showBuildings(snapshot);
      whole = true;
    } finally {
      staging = false;
      // A part that threw leaves the page as it is, with the screen down.
      if (!whole || !shown) loading.done();
      if (shown) markReady(shown);
    }
  };
  const drawFirst = () => {
    if (loading.visible) void drawStaged();
    else draw({ kind: "snapshot" });
  };
  mirror.subscribe((update) => {
    watchClock(update);
    if (staging) return;
    if (update.kind === "snapshot" && shownSeed === null) drawFirst();
    else draw(update);
  });
  if (mirror.state) {
    watchClock({ kind: "snapshot" });
    drawFirst();
  }
  setCellsVisible(showsCells(useUi.getState().overlay));
  view.setTrafficOverlay(coloursRoads(useUi.getState().overlay));
  return view;
});
viewReady.catch((error: unknown) => {
  loading.done();
  setViewReadout({ backend: `failed: ${String(error)}` });
});

/** Builds the camera rig and its input over `terrain`, and the readouts that follow it. */
function startCamera(view: View, canvas: HTMLCanvasElement, terrain: Terrain): CameraHooks {
  const rig = createCameraRig(view.camera, terrain, () => ({ width: canvas.clientWidth, height: canvas.clientHeight }));
  const controls = createCameraControls(canvas, rig, view.scene);
  controlsShift = () => controls.shiftHeld();
  panCameraTo = (x, z) => rig.pan(x - rig.pose.target.x, z - rig.pose.target.z);
  // Far enough out to see a stretch of `extent` metres whole, and no nearer than a few blocks; the rig's limits apply.
  fitCameraTo = (extent) => rig.zoom(Math.max(BOTTLENECK_LOOK.leastDistance, extent * BOTTLENECK_LOOK.distancePerMetre) / rig.pose.distance);
  turnCameraNorth = () => rig.orbit(-rig.pose.yaw, 0);
  const v = new Vector3();
  let lastSnap: Snap | null = null;
  const hooks: CameraHooks = {
    rig,
    controls,
    terrain,
    lastPick: undefined,
    project(x, y, z) {
      v.set(x, y, z).project(view.camera);
      return { x: ((v.x + 1) / 2) * canvas.clientWidth, y: ((1 - v.y) / 2) * canvas.clientHeight };
    },
    snap: () => lastSnap,
    pickSegmentAt: (sx, sy) => segmentAt({ x: sx, y: sy }),
    pickBuildingAt: (sx, sy) => buildingAtPointer({ x: sx, y: sy }),
    pickStopAt: (sx, sy) => stopAtPointer({ x: sx, y: sy }),
    bulldozeTargetAt: (sx, sy) => bulldozeTool.pick(pickerAt({ x: sx, y: sy }), sectionsAt({ x: sx, y: sy })),
  };
  /**
   * Metres one CSS pixel covers on the ground at `hit`: the mean of the
   * screen lengths of a metre east and a metre south, so a snap distance in
   * pixels feels the same at every zoom and tilt.
   */
  const metresPerPixel = (hit: GroundHit): number => {
    const o = hooks.project(hit.x, hit.y, hit.z);
    const e = hooks.project(hit.x + 1, hit.y, hit.z);
    const s = hooks.project(hit.x, hit.y, hit.z + 1);
    const pixels = (Math.hypot(e.x - o.x, e.y - o.y) + Math.hypot(s.x - o.x, s.y - o.y)) / 2;
    return pixels > 1e-6 ? 1 / pixels : 1;
  };
  const snapAt = (hit: GroundHit | null): Snap | null => {
    if (!hit) return null;
    const view = { metresPerPixel: metresPerPixel(hit), free: controls.altHeld() };
    return gridTool.active() ? gridTool.snap(hit, view) : roadTool.snap(hit, view);
  };
  /** The heights over the ground roads are drawn at off it, metres: the two elevated levels and the tunnel (M5-09). */
  const ROAD_LEVEL_HEIGHTS = [ROAD_LEVELS.elevated1, ROAD_LEVELS.elevated2, ROAD_LEVELS.tunnel];
  /**
   * The road segment under screen point `p` for the bulldoze and upgrade
   * tools, or NONE. `prefer` wins while `p` is on it. With `decks`, only a
   * raised road whose deck is under `p` (M5-09).
   */
  function segmentAt(p: { x: number; y: number }, prefer = -1, decks = false): number {
    const net = mirror.state?.roads;
    if (!net) return -1;
    const ground = rig.pickGround(p.x, p.y);
    const deckY = bridgeDeckLevel(hooks.terrain.waterLevel);
    const deck = rig.pickLevel(p.x, p.y, deckY);
    const at = ground ?? (deck ? { ...deck, y: deckY, distance: 0 } : null);
    if (!at) return -1;
    const underground = useUi.getState().underground;
    // Decks go first only to win over buildings, which the underground view hides; there a deck is an outline and a tunnel under it must still be picked.
    if (decks && underground) return -1;
    // Where the ray crosses each raised level's height over the ground under the pointer, and the tunnel's where it is drawn, so roads drawn there are found.
    const levels = ground
      ? ROAD_LEVEL_HEIGHTS.filter((h) => h > 0 || underground)
          .map((h) => rig.pickLevel(p.x, p.y, ground.y + h))
          .filter((q): q is { x: number; z: number } => q !== null)
      : [];
    return pickSegment(net, hooks.terrain, {
      pointer: p,
      ground,
      deck,
      levels,
      underground,
      metresPerPixel: metresPerPixel(at),
      project: hooks.project,
    }, undefined, prefer, decks);
  }
  /**
   * The stretch of segment `seg` the bulldozer and upgrade mark with the
   * pointer at screen point `p`: a short one around the point on the road
   * nearest the ground under it, or the whole while Shift is held (issue 86).
   * A road off the ground is measured where the pointer's ray crosses its
   * height there, not at the ground under the pointer (M5-09).
   */
  function sectionUnder(p: { x: number; y: number }, seg: number): Section | undefined {
    const net = mirror.state?.roads;
    if (!net || seg < 0) return undefined;
    const ground = rig.pickGround(p.x, p.y);
    let at: { x: number; z: number } | null = ground ?? rig.pickLevel(p.x, p.y, bridgeDeckLevel(hooks.terrain.waterLevel));
    if (!at) return undefined;
    let t = alongSegment(net, seg, at.x, at.z);
    if (ground && isRaised(net, seg)) {
      // Twice: the height along the road is taken where the last guess fell, which a ramp changes as it goes.
      const length = segPath(net, seg).length;
      // A bridge or tunnel on an even grade stands at its line, not a height over the ground (#967).
      const line = isEvenGrade(net, seg) ? [net.nodeHeight[net.segA[seg] ?? 0] ?? 0, net.nodeHeight[net.segB[seg] ?? 0] ?? 0] : null;
      for (let k = 0; k < 2; k++) {
        const y = line ? evenGradeHeight(line[0] ?? 0, line[1] ?? 0, length, t * length) : ground.y + levelLift(net, seg, t * length, length);
        at = rig.pickLevel(p.x, p.y, y) ?? at;
        t = alongSegment(net, seg, at.x, at.z);
      }
    }
    return sectionAt(net, seg, t, controls.shiftHeld());
  }
  const sectionsAt = (p: { x: number; y: number }) => (seg: number) => sectionUnder(p, seg);
  /** The building whose drawn box the ray through screen point `p` enters first, or -1. */
  function buildingAtPointer(p: { x: number; y: number }): number {
    // No further than the ground under the pointer, give or take a metre, so a building behind a hill is not picked.
    const ground = rig.pickGround(p.x, p.y);
    return view.pickBuilding(rig.ray(p.x, p.y), ground ? ground.distance + 1 : Infinity);
  }
  /** The bus stop whose sign or shelter is drawn under screen point `p`, or -1 (M6-05). */
  function stopAtPointer(p: { x: number; y: number }): number {
    const ground = rig.pickGround(p.x, p.y);
    return view.pickStop(rig.ray(p.x, p.y), ground ? ground.distance + 1 : Infinity);
  }
  /** Building `id` if it is a bus station, or -1 (M6-24). */
  const stationOf = (id: number): number => (id >= 0 && mirror.state && isStation(mirror.state.buildings as BuildingState, id) ? id : -1);
  /** The bus station drawn under screen point `p` or whose lot `ground` is on, as its stop, or -1 (M6-24). */
  function stationStopAt(p: { x: number; y: number }, ground: { x: number; z: number } | null): number {
    if (useUi.getState().underground || !mirror.state) return -1;
    const drawn = buildingAtPointer(p);
    const id = stationOf(drawn >= 0 ? drawn : ground ? (mirror.buildingAt(ground.x, ground.z)?.id ?? -1) : -1);
    return id < 0 ? -1 : stationStopOf(mirror.state.stops as StopState, id);
  }
  /** Whether a building stands along `ray` nearer than `limit`. A bus station does not: its lanes and its people are in the open under its canopies. */
  const behindBuilding = (ray: Ray, limit: number): boolean => view.pickBuilding(ray, limit, (id) => stationOf(id) >= 0) >= 0;
  /** What the stop tool is over with the pointer at screen point `p` and `ground` under it. */
  const stopHoverAt = (ground: { x: number; z: number } | null, p: { x: number; y: number } | null): StopHover => ({ ground, segment: p ? segmentAt(p) : -1, deck: p ? segmentAt(p, -1, true) : -1 });
  /**
   * What the line tool is over: the stop whose sign or shelter is under the pointer, the stop of the bus station there (M6-24), or else the one nearest it on the
   * ground within a few pixels, since from high up a sign is too small to point at. Not with the pointer on a raised deck,
   * where the ground behind it is another place.
   */
  const lineHoverAt = (ground: { x: number; y: number; z: number; distance: number } | null, p: { x: number; y: number } | null): LineHover => {
    const over = stopHoverAt(ground, p);
    const kerb = p ? stopAtPointer(p) : -1;
    const drawn = kerb < 0 && p && (over.deck ?? -1) < 0 ? stationStopAt(p, ground) : kerb;
    const stops = mirror.state?.stops;
    if (drawn >= 0 || !ground || !stops || (over.deck ?? -1) >= 0) return { ...over, stop: drawn };
    return { ...over, stop: nearestStop(stops, ground.x, ground.z, Math.max(LINE_LOOK.catchMetres, LINE_LOOK.catchPx * metresPerPixel(ground))) };
  };
  const notStation = (id: number): number => (stationOf(id) >= 0 ? -1 : id);
  /** How the bulldozer finds each kind at screen point `p`: a building and a bus stop by their boxes under the ray, a road in screen pixels. */
  const pickerAt =
    (p: { x: number; y: number }) =>
    (kind: BulldozeKind, prefer: number, decks: boolean): number =>
      // A station is a kind of its own, and no building of the bulldozer's.
      kind === "station" ? stationOf(buildingAtPointer(p)) : kind === "building" ? notStation(buildingAtPointer(p)) : kind === "stop" ? stopAtPointer(p) : segmentAt(p, prefer, decks);
  controls.onPick((hit) => {
    hooks.lastPick = hit;
    setViewReadout({ pick: metres(hit) });
    if (routeTool.active()) {
      routeTool.click(hit);
      return;
    }
    if (bulldozeTool.active()) {
      const pointer = controls.pointer();
      bulldozeTool.click(pointer ? bulldozeTool.pick(pickerAt(pointer), sectionsAt(pointer)) : null);
      return;
    }
    if (editTool.active()) {
      const pointer = controls.pointer();
      const seg = pointer ? segmentAt(pointer) : -1;
      editTool.click(seg, pointer ? sectionUnder(pointer, seg) : undefined);
      return;
    }
    if (zoneTool.active()) {
      const pointer = controls.pointer();
      zoneTool.click({ ground: hit, segment: pointer ? segmentAt(pointer) : -1 });
      return;
    }
    if (interchangeTool.active()) {
      if (hit) interchangeTool.click(hit.x, hit.z);
      return;
    }
    if (roundaboutTool.active()) {
      if (hit) roundaboutTool.click(hit.x, hit.z);
      return;
    }
    if (junctionTool.active()) {
      if (hit) junctionTool.click(hit.x, hit.z);
      return;
    }
    if (landmarkTool.active()) {
      const pointer = controls.pointer();
      landmarkTool.click({ ground: hit, segment: pointer ? segmentAt(pointer) : -1 }, mirror.state?.budget.treasury ?? 0);
      return;
    }
    if (stationTool.active()) {
      const pointer = controls.pointer();
      stationTool.click({ ground: hit, segment: pointer ? segmentAt(pointer) : -1 }, mirror.state?.budget.treasury ?? 0);
      return;
    }
    if (stopTool.active()) {
      const pointer = controls.pointer();
      stopTool.click(stopHoverAt(hit, pointer), mirror.state?.budget.treasury ?? 0);
      return;
    }
    if (lineTool.active()) {
      lineTool.click(lineHoverAt(hit, controls.pointer()), mirror.state?.budget.treasury ?? 0);
      return;
    }
    // Picking the plan's items for a build of part of it (M5-05): a click picks the item under it, or lets it go.
    if (planPicking()) {
      const item = planItemUnder(hit);
      if (item >= 0) planMode.toggleSelected(item);
      return;
    }
    // With the transit overlay on and no tool, a click on a stop's disc opens its panel, one on a line opens the line in the line panel, and one on neither shuts the stop's (M6-17). They are drawn over the cars, so they are picked first.
    if (useUi.getState().tool === null && useUi.getState().overlay === "transit") {
      const over = transitUnder(controls.pointer());
      // A stop's sign and shelter stand beside its disc, and answer the pointer too.
      const stop = over ? ("stop" in over ? over.stop : -1) : stopUnder(controls.pointer());
      setTransitStop(stop >= 0 ? stop : null);
      if (over && "ribbon" in over) openLine(over.ribbon.line);
      if (over || stop >= 0) return;
    }
    // With no tool on, a click on someone on foot opens the same panel as a car's (M6-15), and before a car's: a figure is far the smaller to hit.
    if (useUi.getState().tool === null) {
      const pointer = controls.pointer();
      const walker = pointer ? walkerAtPointer(pointer) : null;
      if (walker) {
        showCar(walkerCard(walker));
        return;
      }
      // Then a bus, which opens its card (M6-14), before a car: it is drawn over the cars it meets.
      const bus = pointer ? busAtPointer(pointer) : null;
      const card = bus ? busCard(bus) : null;
      if (card) {
        showBus(card);
        return;
      }
    }
    // With no tool on, a click on a car opens its panel (M5-19). Cars are drawn below CARS.highest only (#547).
    if (useUi.getState().tool === null && !useUi.getState().underground && rig.heightAboveGround() < CARS.highest) {
      const pointer = controls.pointer();
      const car = pointer ? carAtPointer(pointer) : null;
      if (car) {
        showCar(carCard(car));
        return;
      }
    }
    // With the traffic overlay on and no tool, a click on a road opens its traffic panel, and anywhere else closes it (issue #482). A car on it is picked first.
    if (useUi.getState().tool === null && useUi.getState().overlay === "traffic") {
      const pointer = controls.pointer();
      const picked = pointer ? segmentAt(pointer) : -1;
      const seg = picked >= 0 && mirror.state && isRoadSegment(mirror.state.roads, picked) ? picked : -1;
      setTrafficSegment(seg >= 0 ? seg : null);
      if (seg >= 0) return;
    }
    // With no tool on, a click on a landmark opens the budget panel (M4-17): City Hall is where the budget lives. Not while the underground view hides it.
    // A click on a building in the chain opens the trade panel (M5.7-17).
    if (useUi.getState().tool === null && !useUi.getState().underground) {
      const pointer = controls.pointer();
      const id = pointer ? buildingAtPointer(pointer) : -1;
      const picked = id >= 0 ? mirror.building(id) : hit ? mirror.buildingAt(hit.x, hit.z) : null;
      if (picked?.landmark && !picked.station) {
        setPanel("budget", true);
        return;
      }
      // A click on a factory, a shop or a materials plant opens the trade panel (M5.7-17), as its readout says: the building the readout shows, where it shows one.
      const read = useBuildingHover.getState().hover?.building ?? picked;
      if (read && !read.landmark && !read.abandoned && chainRole(read.type)) {
        setPanel("trade", true);
        return;
      }
    }
    // The grid tool draws its first side with a drag; a click fixes how far the grid reaches, where it was clicked.
    if (gridTool.active()) {
      gridTool.hover(snapAt(hit), controls.altHeld());
      gridTool.click();
      return;
    }
    const snap = snapAt(hit);
    roadTool.click(snap ? { x: snap.x, z: snap.z } : hit);
  });
  controls.onRightClick(() => {
    const pointer = controls.pointer();
    if (editTool.active() && pointer && editTool.rightClick(segmentAt(pointer))) return;
    if (zoneTool.cancel()) return;
    if (lineTool.active()) {
      lineTool.back();
      return;
    }
    if (gridTool.active()) {
      gridTool.cancel();
      return;
    }
    roadTool.cancel();
  });
  /** The grid tool's point at screen point `p`: the ground there, caught by the snaps for the move it would be unless Alt is held. */
  const gridPointAt = (p: { x: number; y: number }): { x: number; z: number } | null => {
    const hit = rig.pickGround(p.x, p.y);
    if (!hit) return null;
    const snap = gridTool.snap(hit, { metresPerPixel: metresPerPixel(hit), free: controls.altHeld() });
    return snap ? { x: snap.x, z: snap.z } : hit;
  };
  /** Whether clicks and drags on the map pick the chosen plan's items (M5-05): the Plan switch on, picking on, and no tool. */
  const planPicking = (): boolean => {
    const ui = useUi.getState();
    const plan = planMode.target();
    // A hidden plan's items cannot be picked, so with it hidden the map moves the camera as usual.
    return ui.planOn && ui.planSelecting && ui.tool === null && plan !== null && !ui.planHidden.includes(plan);
  };
  /** The item of the chosen plan drawn under ground point `hit`, or -1, within a few pixels. */
  const planItemUnder = (hit: { x: number; z: number } | null): number => {
    const plan = planMode.target();
    if (!hit || plan === null) return -1;
    return planItemAt(outlinesNow(), plan, hit.x, hit.z, metresPerPixel({ x: hit.x, y: heightAt(hooks.terrain, hit.x, hit.z), z: hit.z, distance: 0 }) * PLAN_OUTLINES.pickPixels);
  };
  /** The interchange draft's handle under screen point `p`, or null (M5.6-13). */
  const interchangeHandleAt = (p: { x: number; y: number }) => {
    if (!interchangeTool.active()) return null;
    const hit = rig.pickGround(p.x, p.y);
    return hit ? interchangeTool.handleAt(hit.x, hit.z, metresPerPixel(hit) * INTERCHANGE_TOOL.handlePx) : null;
  };
  /** The handle a press with the interchange tool landed on, which the drag after it moves. */
  let interchangePress: "leave" | "land" | null = null;
  /** Whether a left press now goes to the interchange tool: on one of its handles. */
  const interchangeGrab = (): boolean => {
    const pointer = controls.pointer();
    interchangePress = pointer ? (interchangeHandleAt(pointer)?.which ?? null) : null;
    return interchangePress !== null;
  };
  /** Whether a press with the roundabout tool landed on its radius handle (M5.6-16), which the drag after it moves. */
  let roundaboutPress = false;
  const roundaboutGrab = (): boolean => {
    const pointer = controls.pointer();
    const hit = pointer && roundaboutTool.active() ? rig.pickGround(pointer.x, pointer.y) : null;
    roundaboutPress = hit !== null && roundaboutTool.handleAt(hit.x, hit.z, metresPerPixel(hit) * INTERCHANGE_TOOL.handlePx);
    return roundaboutPress;
  };
  /** A grid drag has started and its first move, which carries the press point, has not come yet. */
  let gridDragStarting = false;
  controls.setToolDrag({
    // The interchange tool's grab first, so every press sets or clears the handle it landed on.
    active: () => interchangeGrab() || roundaboutGrab() || editTool.active() !== null || bulldozeTool.active() || gridTool.active() || zoneTool.brushing() || planPicking(),
    // Shift takes whole roads with these two (issue 86), and ground under buildings with the zone tool (#417), so a Shift drag is theirs; the right drag orbits.
    takesShift: () => editTool.active() !== null || bulldozeTool.active() || zoneTool.active(),
    start: () => {
      if (interchangePress !== null) {
        interchangeTool.dragStart(interchangePress);
        return;
      }
      if (roundaboutPress) {
        roundaboutTool.dragStart();
        return;
      }
      if (planPicking()) return;
      if (gridTool.active()) gridDragStarting = true;
      else if (zoneTool.brushing()) zoneTool.dragStart();
      else if (bulldozeTool.active()) bulldozeTool.dragStart();
      else editTool.dragStart();
    },
    move: (from, to) => {
      if (interchangeTool.draggingHandle()) {
        const hit = rig.pickGround(to.x, to.y);
        if (hit) interchangeTool.dragMove(hit.x, hit.z);
        return;
      }
      if (roundaboutTool.draggingHandle()) {
        const hit = rig.pickGround(to.x, to.y);
        if (hit) roundaboutTool.dragMove(hit.x, hit.z);
        return;
      }
      if (planPicking()) {
        // A drag picks every item it passes over, sampled along the path so a fast one skips none.
        for (const p of dragSamples(from, to)) {
          const item = planItemUnder(rig.pickGround(p.x, p.y));
          if (item >= 0) planMode.addSelected(item);
        }
        return;
      }
      if (gridTool.active()) {
        if (gridDragStarting) {
          gridDragStarting = false;
          gridTool.dragStart(gridPointAt(from));
        }
        gridTool.dragMove(gridPointAt(to));
        return;
      }
      if (zoneTool.brushing()) {
        // Sampled along the path, so a fast drag skips no cell.
        for (const p of dragSamples(from, to)) {
          const hit = rig.pickGround(p.x, p.y);
          if (hit) zoneTool.brushOver(hit.x, hit.z);
        }
        return;
      }
      if (bulldozeTool.active()) {
        // Sampled along the path, so a fast drag skips nothing. The tool picks only the drag's kind once it has one.
        for (const p of dragSamples(from, to)) bulldozeTool.dragOver(bulldozeTool.pick(pickerAt(p), sectionsAt(p)));
        return;
      }
      for (const p of dragSamples(from, to)) {
        // The segment the drag took last wins while the pointer is on it, so a drag along a road skips the roads crossing it.
        const drag = useUi.getState().editDrag;
        const seg = segmentAt(p, drag?.[drag.length - 1] ?? -1);
        editTool.dragOver(seg, sectionUnder(p, seg));
      }
    },
    end: () => {
      gridDragStarting = false;
      if (interchangeTool.draggingHandle()) {
        interchangeTool.dragEnd();
        interchangePress = null;
        return;
      }
      if (roundaboutTool.draggingHandle()) {
        roundaboutTool.dragEnd();
        roundaboutPress = false;
        return;
      }
      if (planPicking()) return;
      if (gridTool.active()) gridTool.dragEnd();
      else if (zoneTool.active()) zoneTool.dragEnd();
      else if (bulldozeTool.active()) bulldozeTool.dragEnd();
      else editTool.dragEnd();
    },
    cancel: () => {
      gridDragStarting = false;
      if (interchangeTool.draggingHandle()) {
        interchangeTool.dragEnd();
        interchangePress = null;
        return;
      }
      if (roundaboutTool.draggingHandle()) {
        roundaboutTool.dragEnd();
        roundaboutPress = false;
        return;
      }
      if (planPicking()) return;
      if (gridTool.active()) gridTool.dragCancel();
      else if (zoneTool.active()) zoneTool.dragCancel();
      else if (bulldozeTool.active()) bulldozeTool.dragCancel();
      else editTool.dragCancel();
    },
  });
  controls.onDoubleClick(() => (lineTool.active() ? lineTool.finish() : roadTool.finish()));
  const previews = createRoadPreviewLayer(view.scene, () => hooks.terrain);
  const marks = createSnapMarkLayer(view.scene, () => hooks.terrain);
  const connectionLayer = createConnectionMarkLayer(view.scene, () => hooks.terrain);
  const zoneLayer = createZonePreviewLayer(view.scene, () => hooks.terrain);
  // The landmark tool's lot, green or red, and a lot sent and not yet built (M4-17).
  const landmarkLayer = createZonePreviewLayer(view.scene, () => hooks.terrain, { name: "landmark", opacity: LANDMARK_PREVIEW.opacity, pendingOpacity: LANDMARK_PREVIEW.pendingOpacity });
  const landmarkMarks = (p: LandmarkPreview | StationPreview, look: "live" | "pending"): ZoneMark[] => {
    const colour = look === "pending" || (p.ok && p.refusal === null) ? LANDMARK_PREVIEW.ok : LANDMARK_PREVIEW.refused;
    return p.cells.map((c) => ({ corners: c.corners, colour }));
  };
  // The bus station tool's building on its lot, and those sent and not yet built (M6-24).
  const stationGhosts = createStationGhostLayer(view.scene, NORTH_AMERICAN, (x, z) => heightAt(hooks.terrain, x, z));
  const stationGhost = (p: StationPreview, look: "live" | "pending"): StationGhost[] =>
    p.corners === null ? [] : [{ station: p.station, corners: p.corners, look: look === "pending" ? "pending" : p.ok && p.refusal === null ? "ok" : "refused" }];
  // The bus stop tool's ghost, green or red, and the stops sent and not yet placed (M6-05).
  const stopGhosts = createStopGhostLayer(view.scene, (x, z) => heightAt(hooks.terrain, x, z));
  // The ground the stops serve, under them.
  const stopAreaLayer = createStopAreaLayer(view.scene, (x, z) => Math.max(heightAt(hooks.terrain, x, z), hooks.terrain.waterLevel));
  hooks.stopAreas = () => stopAreaLayer.counts();
  const areaPoint = (s: StopState, id: number): StopPoint => ({ x: s.x[id] ?? 0, z: s.z[id] ?? 0, station: isStationStop(s, id) });
  const allStops = (): StopPoint[] => {
    const s = mirror.state?.stops as StopState | undefined;
    return s ? Array.from(s.flags.keys()).filter((id) => isStop(s, id)).map((id) => areaPoint(s, id)) : [];
  };
  /** The ghost of a stop at `along` on segment `seg`, worked out again only when the place or the city does. */
  let ghostKey = "";
  let ghostPlace: StopPlace | null = null;
  const ghostAt = (seg: number, along: number): StopPlace | null => {
    const roads = mirror.state?.roads;
    const key = `${seg},${along},${worldVersion}`;
    if (key !== ghostKey) {
      ghostKey = key;
      ghostPlace = roads && seg >= 0 ? view.stopPlaceAt(roads, seg, along) : null;
    }
    return ghostPlace;
  };
  /** The ghosts of the stops sent, as they were when they were sent: the segment can go before the sim answers. */
  const sentStops = new WeakMap<object, StopPlace | null>();
  const sentStop = (p: StopPreview): StopPlace | null => {
    let place = sentStops.get(p);
    if (place === undefined) {
      const roads = mirror.state?.roads;
      place = roads ? view.stopPlaceAt(roads, p.seg, p.along) : null;
      sentStops.set(p, place);
    }
    return place;
  };
  /** The bus station stop `id` belongs to, for its readout, or null (M6-24). */
  const stationReadout = (id: number): StationOf | null => {
    const state = mirror.state;
    if (!state || !isStationStop(state.stops as StopState, id)) return null;
    const building = state.stops.building[id] ?? -1;
    const kind = BUS_STATIONS[state.buildings.type[building] ?? -1];
    return kind ? { kind: kind.id, name: kind.name, width: state.buildings.width[building] ?? 0, depth: state.buildings.depth[building] ?? 0, most: kind.lines } : null;
  };
  /** The road a stop stands on, for its readouts, or null. */
  const stopRoad = (seg: number): StopRoad | null => {
    const roads = mirror.state?.roads;
    if (!roads || seg < 0 || !isRoadSegment(roads, seg)) return null;
    return { type: roads.segType[seg] ?? 0, oneWay: allForward(roadTypeOf(roads, seg)) };
  };
  // The bus lines drawn (M6-06): the one being drawn, those sent, and the one selected in the open panel, each a ribbon on its
  // side of the road along the client's own routes, and its stops' numbers. Built again when the line, the roads or the scale change.
  const lineLayer = createRouteLineLayer(view.scene, { name: "bus lines", opacity: LINE_LOOK.opacity, gapPx: LINE_LOOK.gapPx, lift: LINE_LOOK.lift });
  // Every stop, ringed while the line tool is on: from the city band the signs are not drawn, and lower down they are small.
  const lineStopMarks = createSnapMarkLayer(view.scene, () => hooks.terrain);
  /** One line to draw: where its stops stand, with each one's id, or below 0 for one being placed. */
  interface DrawnLine {
    points: LinePoint[];
    ids: number[];
    loop: boolean;
    colour: number;
    widthPx: number;
    /** The path its buses drive (M6-08), or null to find one here. */
    landed: LandedLine | null;
    /** Whether the transit overlay draws its ribbon, as wide as its riders, so it is only numbered here (M6-17). */
    onOverlay: boolean;
  }
  /** Where stop `id` of a draft stands: a stop of the city, or one being placed, on the road its preview gave. */
  const draftPoint = (id: number, placing: readonly PlacingStop[]): LinePoint | null => {
    const state = mirror.state;
    if (!state) return null;
    if (id >= 0) return stopPoint(state.stops, id);
    const p = placing.find((q) => q.id === -id)?.preview;
    const net = state.roads as RoadNet;
    if (!p || !liveRoadSegment(net, p.seg)) return null;
    const at = segPath(net, p.seg).point(p.along / 8);
    return { seg: p.seg, x: at.x, z: at.z };
  };
  const drawnLine = (stops: readonly number[], loop: boolean, colour: number, widthPx: number, placing: readonly PlacingStop[]): DrawnLine => {
    const at = stops.flatMap((id) => {
      const point = draftPoint(id, placing);
      return point ? [{ id, point }] : [];
    });
    return { points: at.map((p) => p.point), ids: at.map((p) => p.id), loop: loop && at.length > 1, colour, widthPx, landed: null, onOverlay: false };
  };
  let lineKey = "";
  let lineRibbons: RouteLine[] = [];
  let ringedStops: unknown = null;
  let ringedStep = 0;
  /** Draws the lines and numbers the stops of the one in hand, and gives that one: the draft, with the stop under the pointer a click would add, or null. */
  const showLines = (over: LinePreview | null): DrawnLine | null => {
    const ui = useUi.getState();
    const state = mirror.state;
    const lines: DrawnLine[] = [];
    let draft: DrawnLine | null = null;
    if (state) {
      const editing = ui.lineDraft?.line?.id ?? -1;
      if (ui.linesOpen && ui.lineSelected !== null && ui.lineSelected !== editing && isLine(state.lines as LineState, ui.lineSelected)) {
        const row = readLine(state.lines as LineState, ui.lineSelected);
        const { stops, loop } = openStops(row.stops);
        const landed = lineRoutes.landed(state, row.id);
        lines.push({ ...drawnLine(stops, loop, row.colour, LINE_LOOK.widthPx, []), landed, onOverlay: ui.overlay === "transit" && landed !== null });
      }
      for (const sent of ui.lineSent) lines.push(drawnLine(sent.draft.stops, sent.draft.loop, sent.colour, LINE_LOOK.draftPx, []));
      if (ui.lineDraft) {
        const next = over?.does === "add" ? [...ui.lineDraft.stops, over.stop] : ui.lineDraft.stops;
        draft = drawnLine(next, ui.lineDraft.loop || over?.does === "close", draftColour(state.lines, ui.lineDraft), LINE_LOOK.draftPx, ui.linePlacing);
        lines.push(draft);
      }
    }
    const key = lines.length === 0 ? "" : `${lineRoutes.version()}|${lines.map((l) => `${l.colour},${l.widthPx},${l.loop},${l.landed?.from ?? ""},${l.onOverlay}:${l.points.map((p) => `${p.seg},${p.x},${p.z}`).join(";")}`).join("|")}`;
    if (key !== lineKey) {
      lineKey = key;
      lineRibbons = [];
      const net = state?.roads as RoadNet | undefined;
      if (net) {
        const deck = bridgeDeckLevel(hooks.terrain.waterLevel);
        for (const l of lines) {
          if (l.onOverlay) continue;
          for (const hop of l.landed?.hops ?? lineRoutes.drive(l.points, l.loop)) {
            if (hop) lineRibbons.push({ points: hopCentreLine(net, hop, (f) => roadHeightAlong(net, hooks.terrain, f, deck), LINE_LOOK.step), colour: lineHex(l.colour), widthPx: l.widthPx });
          }
        }
      }
    }
    const target = rig.pose.target;
    lineLayer.show(lineRibbons, lineRibbons.length > 0 ? scaleAt(target.x, target.z) : 1, key);
    document.body.dataset["lineRibbons"] = String(lineRibbons.length);
    // The numbers of the line in hand: the draft's, or else the selected line's. The first of `lines` is the selected one.
    const numbered = draft ?? (ui.tool === "line" ? null : (lines[0] ?? null));
    const marks: LineMark[] = [];
    numbered?.points.forEach((p, i) => {
      v.set(p.x, heightAt(hooks.terrain, p.x, p.z), p.z).project(view.camera);
      if (v.z > 1 || v.x < -1 || v.x > 1 || v.y < -1 || v.y > 1) return;
      marks.push({ number: i + 1, stop: numbered.ids[i] ?? -1, colour: numbered.colour, x: ((v.x + 1) / 2) * canvas.clientWidth, y: ((1 - v.y) / 2) * canvas.clientHeight });
    });
    setLineMarks(marks);
    // The rings' scale moves in steps of about 10%, so a zoom builds them again only now and then.
    const stops = ui.tool === "line" ? (state?.stops ?? null) : null;
    const ringStep = stops ? Math.round(Math.log(scaleAt(target.x, target.z)) * 10) : 0;
    if (stops !== ringedStops || ringStep !== ringedStep) {
      ringedStops = stops;
      ringedStep = ringStep;
      const rings: SnapMark[] = [];
      for (let id = 0; stops && id < stops.flags.length; id++) if (stopPoint(stops, id)) rings.push({ shape: "ring", x: stops.x[id] ?? 0, z: stops.z[id] ?? 0, look: "node" });
      lineStopMarks.show(rings, Math.exp(ringStep / 10));
    }
    return draft;
  };
  /** The length of the draft as it stands, and the first two stops with no road between them once the stop under the pointer is added. */
  const draftLength = (drawn: DrawnLine | null): LineLength => {
    const ui = useUi.getState();
    if (!drawn || !ui.lineDraft) return { metres: 0, broken: null };
    const now = drawnLine(ui.lineDraft.stops, ui.lineDraft.loop, drawn.colour, 0, ui.linePlacing);
    return { metres: lineRoutes.measure(now.points, now.loop).metres, broken: lineRoutes.measure(drawn.points, drawn.loop).broken };
  };
  // The transit overlay (M6-17): the lines by their riders and the stops by the people using them.
  const transitLayer = createTransitLayer(view.scene);
  let transitShown: TransitDrawing | null = null;
  const showTransit = (): void => {
    const state = mirror.state;
    const net = state?.roads as RoadNet | undefined;
    const ui = useUi.getState();
    transitShown = null;
    if (state && net && ui.overlay === "transit") {
      const deck = bridgeDeckLevel(hooks.terrain.waterLevel);
      transitShown = transitUse.drawing(state, net, ui.trafficPeriod, lineHex, (f) => roadHeightAlong(net, hooks.terrain, f, deck));
    }
    const target = rig.pose.target;
    transitLayer.show(transitShown, transitShown ? scaleAt(target.x, target.z) : 1);
    const { ribbons, discs } = transitLayer.counts();
    document.body.dataset["transitRibbons"] = String(ribbons);
    document.body.dataset["transitStops"] = String(discs);
    // The stop went, and its panel with it.
    if (ui.transitStop !== null && state && !isStop(state.stops as StopState, ui.transitStop)) setTransitStop(null);
  };
  /** The stop or the line drawn under screen point `p` on the overlay, looked for again only when the pointer, the camera or what is drawn changes. */
  let transitKey = "";
  let transitDrawn: TransitDrawing | null = null;
  let transitOver: ReturnType<typeof transitLayer.pick> = null;
  function transitUnder(p: { x: number; y: number } | null): typeof transitOver {
    if (!p || !transitShown || useUi.getState().tool !== null) return null;
    const c = view.camera.position;
    const key = `${p.x},${p.y},${c.x},${c.y},${c.z},${rig.pose.yaw},${rig.pose.pitch}`;
    if (key !== transitKey || transitDrawn !== transitShown) {
      transitKey = key;
      transitDrawn = transitShown;
      // Read once: the pick asks for many points.
      const [width, height] = [canvas.clientWidth, canvas.clientHeight];
      transitOver = transitLayer.pick(p, (x, y, z) => {
        v.set(x, y, z).project(view.camera);
        return v.z > 1 || v.z < -1 ? null : { x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height };
      });
    }
    return transitOver;
  }
  // The bus stop under the pointer with no tool on, looked for again only when the pointer, the camera or the city changes.
  let stopHoverKey = "";
  let stopHovered = -1;
  const stopUnder = (pointer: { x: number; y: number } | null): number => {
    const ui = useUi.getState();
    const c = view.camera.position;
    const key = ui.tool === null && pointer ? `${pointer.x},${pointer.y},${c.x},${c.y},${c.z},${rig.pose.yaw},${rig.pose.pitch},${worldVersion},${view.buildingFormVersion()},${view.stopShelters()},${ui.underground}` : "";
    if (key !== stopHoverKey) {
      stopHoverKey = key;
      const kerb = key === "" || !pointer ? -1 : stopAtPointer(pointer);
      // A bus station's building is its stop (M6-24).
      stopHovered = key === "" || !pointer || kerb >= 0 ? kerb : stationStopAt(pointer, rig.pickGround(pointer.x, pointer.y));
    }
    return stopHovered;
  };
  /** The ground the bus stops `ids` take, for the marks. */
  const stopPads = (ids: readonly number[]): number[][] => ids.flatMap((id) => (view.stopPlace(id)?.pads ?? []).map((pad) => [...pad]));
  // The cells a road or grid would open, over the zoning overlay the road tools bring.
  const roadCellLayer = createZonePreviewLayer(view.scene, () => hooks.terrain, { name: "road cells", opacity: ROAD_CELLS.opacity, pendingOpacity: ROAD_CELLS.pendingOpacity });
  const roadCellMarks = (previews: readonly { newCells: Float64Array | null }[]): ZoneMark[] => {
    const out: ZoneMark[] = [];
    for (const p of previews) {
      const c = p.newCells;
      if (!c) continue;
      for (let i = 0; i < c.length; i += 8) out.push({ corners: Array.from(c.subarray(i, i + 8)), colour: ROAD_CELLS.colour });
    }
    return out;
  };
  const buildingMarks = createBuildingMarkLayer(view.scene, () => hooks.terrain);
  // The plans shown (M5-04), each chunk of them its own meshes.
  const planLayer = createPlanLayer(view.scene, () => hooks.terrain);
  // The interchange tool's outline under the pointer and its draft (M5.6-13), drawn as plan items are.
  const interchangeLayer = createPlanLayer(view.scene, () => hooks.terrain, "interchange draft");
  let interchangeShown: { items: unknown; outlines: PlanOutline[] } = { items: null, outlines: [] };
  // The roundabout tool's ring under the pointer and its draft (M5.6-16), drawn the same way.
  const roundaboutLayer = createPlanLayer(view.scene, () => hooks.terrain, "roundabout draft");
  let roundaboutShown: { items: unknown; outlines: PlanOutline[] } = { items: null, outlines: [] };
  /** Metres one CSS pixel covers on the ground at (x, z). */
  const scaleAt = (x: number, z: number): number => metresPerPixel({ x, y: heightAt(hooks.terrain, x, z), z, distance: 0 });
  // The live preview, worked out again only when what it depends on changes.
  let mirrorVersion = 0;
  mirror.subscribe(() => mirrorVersion++);
  // Counts only the updates that changed roads, cells or buildings, so what follows from those alone
  // (the buildings a road clears, the marks, the hover readouts) is not worked out again every tick.
  // The bus stops and lines too: they are replaced whole when one changes, so a new object says so (M6-05).
  let worldVersion = 0;
  let stopsSeen: unknown = null;
  let stopsVersion = 0;
  let linesSeen: unknown = null;
  mirror.subscribe((u) => {
    if (mirror.state?.stops !== stopsSeen) stopsVersion++;
    const stopsMoved = mirror.state?.stops !== stopsSeen || mirror.state?.lines !== linesSeen;
    linesSeen = mirror.state?.lines;
    stopsSeen = mirror.state?.stops;
    if (stopsMoved || u.kind === "snapshot" || u.roadNodes.length > 0 || u.roadSegs.length > 0 || u.cellChunks.length > 0 || u.buildingIds.length > 0) worldVersion++;
  });
  // Counts the updates that moved people or jobs filled, which a price that takes buildings depends on (M4-16).
  let occupancyVersion = 0;
  mirror.subscribe((u) => {
    if (u.kind === "snapshot" || u.peopleIds.length > 0) occupancyVersion++;
  });
  let previewKey = "";
  let preview: RoadPreview | null = null;
  let pricedPreview: RoadPreview | null = null;
  let pricedPreviewFrom: RoadPreview | null = null;
  const livePreview = (cursor: { x: number; z: number } | null): RoadPreview | null => {
    const ui = useUi.getState();
    const start = ui.roadStart;
    const control = ui.roadControl;
    const end = cursor ? { x: snapToGrid(cursor.x), z: snapToGrid(cursor.z) } : null;
    const key =
      ui.tool === "road" && start && end
        ? `${start.x},${start.z},${control ? `${control.x},${control.z}` : "-"},${end.x},${end.z},${ui.roadType},${ui.roadMode},${ui.roadStartLevel},${ui.roadLevel},${ui.roadPair ? `pair:${ui.roadPairGap}:${ui.roadPairSwap}` : "-"},${worldVersion},${occupancyVersion}`
        : "";
    if (key !== previewKey) {
      previewKey = key;
      preview = key === "" ? null : roadTool.preview(end);
    }
    // The treasury moves nearly every tick, so the price is checked against it outside the cache,
    // and a new object made only when the refusal changes, so the marks are not built again (M4-16).
    if (!preview?.ok) return preview;
    const money = mirror.price(preview.cost, preview.clears, preview.type.index);
    if (money.price === preview.price && money.refusal === preview.refusal) return preview;
    if (pricedPreviewFrom !== preview || pricedPreview?.price !== money.price || pricedPreview.refusal !== money.refusal) {
      pricedPreview = { ...preview, ...money };
      pricedPreviewFrom = preview;
    }
    return pricedPreview;
  };
  // The edit under the pointer, worked out again only when what it depends on changes.
  let editKey = "";
  let edit: EditPreview | null = null;
  const liveEdit = (seg: number, section: Section | undefined): EditPreview | null => {
    const ui = useUi.getState();
    const key = editTool.active()
      ? `${ui.tool},${seg},${sectionKey(section)},${ui.editDrag?.join(";") ?? "-"},${editTool.dragKey()},${ui.roadType},${mirrorVersion}`
      : "";
    if (key !== editKey) {
      editKey = key;
      edit = key === "" ? null : editTool.preview(seg, section);
    }
    return edit;
  };
  // What the bulldozer would remove, worked out again only when the target, the drag, the filters or the city change.
  let bulldozeKey = "";
  let bulldozeNow: BulldozePreview | null = null;
  let pricedBulldoze: BulldozePreview | null = null;
  let pricedFrom: BulldozePreview | null = null;
  const liveBulldoze = (target: BulldozeTarget | null): BulldozePreview | null => {
    const ui = useUi.getState();
    const key = bulldozeTool.active()
      ? `${target ? `${target.kind}:${target.id}:${sectionKey(target.section)}` : "-"},${ui.bulldozeDrag ? `${ui.bulldozeDrag.kind ?? "?"}:${ui.bulldozeDrag.ids.join(";")}:${bulldozeTool.dragKey()}` : "-"},${ui.bulldozePending.map((p) => p.id).join(";")},${ui.planOn},${worldVersion},${occupancyVersion}`
      : "";
    if (key !== bulldozeKey) {
      bulldozeKey = key;
      bulldozeNow = key === "" ? null : bulldozeTool.preview(target);
    }
    // The plan's total checked against the treasury as it is now, outside the cache (M4-16).
    if (!bulldozeNow?.ok) return bulldozeNow;
    const refusal = mirror.price(bulldozeNow.cost, null).refusal;
    if (refusal === bulldozeNow.refusal) return bulldozeNow;
    if (pricedFrom !== bulldozeNow || pricedBulldoze?.refusal !== refusal) {
      pricedBulldoze = { ...bulldozeNow, refusal };
      pricedFrom = bulldozeNow;
    }
    return pricedBulldoze;
  };
  // The bulldozer's pick, worked out again only when the pointer, the camera, the filters or the city change.
  let targetKey = "";
  let targetNow: BulldozeTarget | null = null;
  const bulldozeTargetUnder = (pointer: { x: number; y: number } | null): BulldozeTarget | null => {
    const ui = useUi.getState();
    const c = view.camera.position;
    const key =
      bulldozeTool.active() && pointer
        ? `${pointer.x},${pointer.y},${c.x},${c.y},${c.z},${rig.pose.yaw},${rig.pose.pitch},${ui.bulldozeDrag?.kind ?? "-"},${ui.bulldozeDrag?.ids.at(-1) ?? "-"},${worldVersion},${view.buildingStats()?.totalWrites ?? 0},${view.buildingFormVersion()},${view.stopShelters()},${ui.bulldozePending.length},${controls.shiftHeld()},${ui.underground}`
        : "";
    if (key !== targetKey) {
      targetKey = key;
      targetNow = key === "" || !pointer ? null : bulldozeTool.pick(pickerAt(pointer), sectionsAt(pointer));
    }
    return targetNow;
  };
  /** Where the bulldozer's tag stands: over the top of a building picked alone, otherwise over the pointer. */
  const tagPoint = (p: BulldozePreview, pointer: { x: number; y: number }): { x: number; y: number } => {
    const top = p.kind === "building" && p.ids.length === 1 && !useUi.getState().bulldozeDrag ? view.buildingTop(p.ids[0] ?? -1) : null;
    if (!top) return pointer;
    v.set(top.x, top.y, top.z).project(view.camera);
    // Behind the camera, or off the canvas: the tag stays by the pointer.
    if (!(v.z < 1) || !(v.x > -1 && v.x < 1 && v.y > -1 && v.y < 1)) return pointer;
    return { x: ((v.x + 1) / 2) * canvas.clientWidth, y: ((1 - v.y) / 2) * canvas.clientHeight };
  };
  // What the zone tool would paint, checked with the sim's planner only when the cells it aims at, the paint, the strokes in flight or the city change.
  // The tool keeps its targets while what they follow from holds, so the same array means the same cells.
  let zoneTargets: readonly unknown[] | null = null;
  let zoneKey = "";
  let zonePreview: ZonePreview | null = null;
  let zonePreviewId = 0;
  const liveZone = (hover: ZoneHover): ZonePreview | null => {
    const ui = useUi.getState();
    if (!zoneTool.active()) {
      zoneTargets = null;
      zoneKey = "";
      zonePreview = null;
      return null;
    }
    const targets = zoneTool.targets(hover);
    const key = `${ui.zoneErase ? "erase" : `${ui.zonePick},${ui.zoneDensity}`},${controls.shiftHeld() ? "whole" : "empty"},${mirrorVersion},${ui.zonePending.map((p) => p.id).join(";")}`;
    if (targets !== zoneTargets || key !== zoneKey) {
      zoneTargets = targets;
      zoneKey = key;
      zonePreview = zoneTool.previewOf(targets);
      zonePreviewId++;
    }
    return zonePreview;
  };
  const zoneMarks = (p: ZonePreview): ZoneMark[] => {
    const at = ZONING_BALANCE.zones.findIndex((z) => z.id === p.zone);
    const colour = at < 0 ? ZONE_PREVIEW.erase : cellColour(at + 1, p.density);
    return p.cells.map((c) => ({ corners: c.corners, colour }));
  };
  // The block overlay's outlines and label points change only with the blocks.
  let outlinesFor: readonly Block[] | null = null;
  let outlines: PreviewShape[] = [];
  let labelPoints: { id: number; x: number; y: number; z: number; area: number }[] = [];
  const blockOutlines = (net: RoadNet, blocks: readonly Block[]): PreviewShape[] => {
    if (blocks !== outlinesFor) {
      outlinesFor = blocks;
      outlines = blockShapes(net, blocks);
      labelPoints = blocks.map((b) => {
        const p = blockLabelPoint(net, b);
        return { id: b.id, x: p.x, y: Math.max(heightAt(hooks.terrain, p.x, p.z), hooks.terrain.waterLevel), z: p.z, area: b.area };
      });
    }
    return outlines;
  };
  /** Each block's label on screen, leaving out those behind the camera or off the canvas. */
  const blockLabels = (net: RoadNet, blocks: readonly Block[]): BlockLabel[] => {
    blockOutlines(net, blocks);
    const out: BlockLabel[] = [];
    for (const p of labelPoints) {
      v.set(p.x, p.y, p.z).project(view.camera);
      if (v.z > 1 || v.x < -1 || v.x > 1 || v.y < -1 || v.y > 1) continue;
      out.push({ id: p.id, x: ((v.x + 1) / 2) * canvas.clientWidth, y: ((1 - v.y) / 2) * canvas.clientHeight, area: p.area });
    }
    return out;
  };
  // The building under the pointer while no tool is on, and why nothing grows under the zone tool's pointer (issue M2-15),
  // looked up again only when the ground under the pointer or the city changes.
  let hoverKey = "";
  let hoverBuilding: BuildingInfo | null = null;
  let hoverGround: BuildingGround | null = null;
  let hoverStage: Stage | null = null;
  const buildingUnder = (cursor: { x: number; z: number } | null): BuildingInfo | null => {
    // Not in the underground view, which hides the buildings (M5-09).
    const key = useUi.getState().tool === null && !useUi.getState().underground && cursor ? `${cursor.x.toFixed(1)},${cursor.z.toFixed(1)},${worldVersion}` : "";
    if (key !== hoverKey) {
      hoverKey = key;
      hoverBuilding = key === "" || !cursor ? null : mirror.buildingAt(cursor.x, cursor.z);
      // Whether it stands as a permitted existing use, and what its ground would rebuild as (M3-14).
      hoverGround = hoverBuilding ? mirror.buildingGround(hoverBuilding.id) : null;
      // A landmark's stage, from the milestones reached (M4-17). A milestone that grows it counts as a change to it.
      hoverStage = hoverBuilding?.landmark && !hoverBuilding.station ? mirror.landmarkLook(hoverBuilding.type, hoverBuilding.builtAt) : null;
    }
    return hoverBuilding;
  };
  let landKey = "";
  let land: { value: LandValue; roadType: number } | null = null;
  const landValueUnder = (cursor: { x: number; z: number } | null): { value: LandValue; roadType: number } | null => {
    const ui = useUi.getState();
    const c = mirror.state?.centre;
    // The centre moves on a tick that changes no road or building, so it is part of the key.
    const key = ui.overlay === "landValue" && ui.tool === null && cursor ? `${cursor.x.toFixed(1)},${cursor.z.toFixed(1)},${worldVersion},${c?.x},${c?.z},${c?.weight}` : "";
    if (key !== landKey) {
      landKey = key;
      land = key === "" || !cursor ? null : mirror.landValueAt(cursor.x, cursor.z);
    }
    return land;
  };
  // The block or open ground under the pointer while the budget overlay is on (issue M4-18), looked up again when the pointer moves or the figures are worked out again.
  let budgetKey = "";
  let budgetHere: { area: number; budget: AreaBudget } | null = null;
  const budgetUnder = (cursor: { x: number; z: number } | null): { area: number; budget: AreaBudget } | null => {
    const ui = useUi.getState();
    const figures = mirror.budgetFigures.budgets;
    const key = ui.overlay === "budget" && ui.tool === null && cursor && figures ? `${cursor.x.toFixed(1)},${cursor.z.toFixed(1)},${worldVersion}` : "";
    if (key !== budgetKey || (key !== "" && budgetFiguresSeen !== figures)) {
      budgetKey = key;
      budgetFiguresSeen = figures;
      budgetHere = key === "" || !cursor ? null : mirror.budgetAt(cursor.x, cursor.z);
    }
    return budgetHere;
  };
  let budgetFiguresSeen: unknown = null;
  // The road under the pointer while an overlay that colours roads is on and no tool is (issue #482, M6-16), picked again when the pointer or the camera moves or the roads change.
  let trafficKey = "";
  let trafficSegUnder = -1;
  const overlayRoadUnder = (): number => {
    const ui = useUi.getState();
    const pointer = controls.pointer();
    const p = view.camera.position;
    const key = coloursRoads(ui.overlay) && ui.tool === null && pointer ? `${pointer.x},${pointer.y},${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)},${worldVersion},${ui.underground}` : "";
    if (key !== trafficKey) {
      trafficKey = key;
      const seg = key === "" || !pointer ? -1 : segmentAt(pointer);
      // Roads only: a rail or path segment carries no traffic.
      trafficSegUnder = seg >= 0 && mirror.state && isRoadSegment(mirror.state.roads, seg) ? seg : -1;
    }
    return trafficSegUnder;
  };
  const trafficUnder = (): number => (useUi.getState().overlay === "traffic" ? overlayRoadUnder() : -1);
  // The traffic zone and the road under the pointer while the cycling overlay is on (M6-16), or null over a zone nobody
  // rides from or to with no road there, where the building under the pointer speaks as usual.
  let cyclingRoad: CyclingHover["road"] = null;
  let cyclingRoadKey = "";
  const cyclingUnder = (cursor: { x: number; z: number } | null): Omit<CyclingHover, "x" | "y"> | null => {
    const ui = useUi.getState();
    const state = mirror.state;
    const trips = ui.overlay === "cycling" && ui.tool === null && cursor && state ? mirror.zoneBikeTrips() : null;
    if (!trips || !cursor || !state) return null;
    const seg = overlayRoadUnder();
    const key = `${seg},${worldVersion}`;
    if (key !== cyclingRoadKey) {
      cyclingRoadKey = key;
      cyclingRoad = seg >= 0 ? { segment: seg, type: state.roads.segType[seg] ?? 0, lanes: bikeLanesOf(state, seg) } : null;
    }
    const zone = trafficZoneAt(cursor.x, cursor.z);
    const from = trips.from[zone] ?? 0;
    const to = trips.to[zone] ?? 0;
    return from > 0 || to > 0 || cyclingRoad ? { from, to, road: cyclingRoad } : null;
  };
  // The traffic panel's question (issue #482): which pairs of zones cross its
  // segment in the period shown, asked of the sim worker, which has the pops.
  // It costs about a pass of searches there and holds up the steps, so it is
  // asked only when the answer can change: another segment or period, a
  // landing that routed the period shown, or a new snapshot, which drops any
  // question still out. One question is out at a time; the latest wanted is
  // asked when it answers. An answer to an older question is dropped.
  let tripsAsked = "";
  let tripsOut = false;
  let snapshots = 0;
  const askTrips = () => {
    const ui = useUi.getState();
    const state = mirror.state;
    const seg = ui.trafficSegment;
    if (seg !== null && state && !isRoadSegment(state.roads, seg)) {
      // The road went: the panel goes with it.
      setTrafficSegment(null);
      return;
    }
    if (seg === null || !state) {
      tripsAsked = "";
      if (useTrafficTrips.getState().trips) setTrafficTrips(null);
      return;
    }
    const from = state.traffic.from;
    const period = ui.trafficPeriod;
    // A landing that left the period shown alone does not ask again (#569).
    const key = `${seg}:${period}:${state.traffic.periodFrom[period] ?? -1}:${snapshots}`;
    if (key === tripsAsked || tripsOut) return;
    tripsAsked = key;
    tripsOut = true;
    setTrafficTrips({ segment: seg, period, from, status: "waiting" });
    const start = performance.now();
    void mirror.segmentTrips(seg, period).then(({ tick, result }) => {
      tripsOut = false;
      if (tripsAsked === key) setTrafficTrips({ segment: seg, period, from, status: "done", tick, ms: performance.now() - start, result });
      // What was wanted while this one was out.
      askTrips();
    });
  };
  useUi.subscribe((now, before) => {
    if (now.trafficSegment !== before.trafficSegment || now.trafficPeriod !== before.trafficPeriod) askTrips();
  });
  mirror.subscribe((update) => {
    if (update.kind === "snapshot") {
      snapshots++;
    }
    if (useUi.getState().trafficSegment !== null) askTrips();
  });
  // Where the panel's segment's traffic comes from and goes to, marked on the map: the zones it lists, and an outside connection as a square at its edge node.
  const tripZoneLayer = createZonePreviewLayer(view.scene, () => hooks.terrain, { name: "traffic zones", opacity: TRAFFIC_SCALE.marks.opacity, pendingOpacity: TRAFFIC_SCALE.marks.opacity });
  const placeCorners = (p: TripPlace): number[] | null => {
    if (p.kind === "zone") return zoneCorners(p.zone);
    const state = mirror.state;
    const node = state?.connections[p.connection];
    if (!state || node === undefined) return null;
    return squareAt(state.roads.nodeX[node] ?? 0, state.roads.nodeZ[node] ?? 0, TRAFFIC_SCALE.outsideMark);
  };
  let tripMarksFor: unknown = null;
  let tripMarks: ZoneMark[] = [];
  const tripMarksOf = (trips: ReturnType<typeof useTrafficTrips.getState>["trips"]): ZoneMark[] => {
    if (trips === tripMarksFor) return tripMarks;
    tripMarksFor = trips;
    tripMarks = [];
    if (trips?.status !== "done" || !trips.result.ok) return tripMarks;
    // The places each direction lists (#568), marked once whichever lists they are on.
    const summary = summariseTrips(trips.result);
    const key = (p: TripPlace) => (p.kind === "zone" ? `z${p.zone}` : `c${p.connection}`);
    const fromList = summary.ways.flatMap((w) => w.origins.slice(0, TRAFFIC_SCALE.listed));
    const toList = summary.ways.flatMap((w) => w.destinations.slice(0, TRAFFIC_SCALE.listed));
    const origins = new Set(fromList.map((e) => key(e.place)));
    const destinations = new Set(toList.map((e) => key(e.place)));
    const seen = new Set<string>();
    for (const e of [...fromList, ...toList]) {
      const k = key(e.place);
      if (seen.has(k)) continue;
      seen.add(k);
      const corners = placeCorners(e.place);
      if (!corners) continue;
      const colour = origins.has(k) && destinations.has(k) ? TRAFFIC_SCALE.marks.both : origins.has(k) ? TRAFFIC_SCALE.marks.origin : TRAFFIC_SCALE.marks.destination;
      tripMarks.push({ corners, colour });
    }
    return tripMarks;
  };
  // The routes through the panel's road (#621): the busiest pairs the sim's answer lists, each routed on the copy with the
  // pass's own search (`AssignedRoutes`), as the cars are, and drawn along its roads in its direction's colour. Worked out
  // once an answer, and again when the copy's roads change. A pair whose route on the copy misses the road, or drives it
  // the other way, is still drawn, and counted, since that is a disagreement worth seeing: the city changed since the
  // routing, or the routing does not agree with itself. A pair the copy finds no route for is counted apart.
  const routeLayer = createRouteLineLayer(view.scene, { name: "traffic routes", opacity: TRAFFIC_SCALE.routes.opacity, gapPx: TRAFFIC_SCALE.routes.gapPx, lift: TRAFFIC_SCALE.routes.lift });
  let routesFor: unknown = null;
  let routesRoads = -1;
  let routeLines: RouteLine[] = [];
  // Counts the updates that changed the roads, which the routes are drawn along.
  let roadsVersion = 0;
  mirror.subscribe((u) => {
    if (u.kind === "snapshot" || u.roadNodes.length > 0 || u.roadSegs.length > 0) roadsVersion++;
  });
  const routeLinesOf = (trips: ReturnType<typeof useTrafficTrips.getState>["trips"]): RouteLine[] => {
    if (trips === routesFor && roadsVersion === routesRoads) return routeLines;
    routeLines = [];
    const state = mirror.state;
    const terrain = hooks.terrain;
    if (trips?.status !== "done" || !trips.result.ok || !state) {
      // Kept only once there is a copy to route on.
      routesFor = state ? trips : null;
      routesRoads = roadsVersion;
      if (useTrafficRoutes.getState().routes) setTrafficRoutes(null);
      return routeLines;
    }
    routesFor = trips;
    routesRoads = roadsVersion;
    const look = TRAFFIC_SCALE.routes;
    const { pairs, routable } = busiestPairs(trips.result, look.most);
    const routes = new AssignedRoutes(state as unknown as ConstructorParameters<typeof AssignedRoutes>[0]);
    const net = state.roads as RoadNet;
    const deck = bridgeDeckLevel(terrain.waterLevel);
    const busiest = pairs[0]?.cars ?? 0;
    let astray = 0;
    let unrouted = 0;
    // The busiest last, so it is drawn over the rest.
    for (const pair of [...pairs].reverse()) {
      let route: ReturnType<AssignedRoutes["route"]> = null;
      try {
        route = routes.route(pair.origin, pair.destination, trips.period, pair.pass);
      } catch {
        // A pair from an answer about a city since replaced: no route.
      }
      if (!route || route.segments.length === 0) {
        unrouted++;
        continue;
      }
      if (crossingDirection(net, route, trips.segment) !== pair.dir) astray++;
      const share = busiest > 0 ? Math.sqrt(pair.cars / busiest) : 1;
      routeLines.push({
        points: routeCentreLine(net, route, (f) => roadHeightAlong(net, terrain, f, deck), look.step),
        colour: look.colours[pair.dir] ?? look.colours[0],
        widthPx: look.minPx + (look.maxPx - look.minPx) * share,
      });
    }
    setTrafficRoutes({ segment: trips.segment, period: trips.period, tick: trips.tick, listed: pairs.length, drawn: routeLines.length, routable, astray, unrouted });
    return routeLines;
  };
  // The bottleneck list's entry picked (M5.7-03): its stretch drawn along its roads, on the side it is driven, until
  // another is picked or the list closes. Worked out again when the pick or the copy's roads change.
  const bottleneckLayer = createRouteLineLayer(view.scene, { name: "bottleneck mark", opacity: BOTTLENECK_LOOK.opacity, gapPx: BOTTLENECK_LOOK.gapPx, lift: BOTTLENECK_LOOK.lift });
  let markFor: unknown = null;
  let markRoads = -1;
  let markLines: RouteLine[] = [];
  const bottleneckMark = (): { lines: RouteLine[]; key: string; at: { x: number; z: number } | null } => {
    const list = useBottlenecks.getState().list;
    const entry = list && list.picked !== null ? (list.entries[list.picked] ?? null) : null;
    const state = mirror.state;
    if (entry !== markFor || roadsVersion !== markRoads) {
      markFor = entry;
      markRoads = roadsVersion;
      markLines = [];
      // A road of the stretch removed, split or rebuilt since the list was drawn up, its id perhaps now another road's: nothing to mark.
      const net0 = state?.roads as RoadNet | undefined;
      const same = (seg: number, i: number): boolean => {
        if (!net0 || !liveRoadSegment(net0, seg) || !entry) return false;
        const a = entry.nodes[i];
        const b = entry.nodes[i + 1];
        return (net0.segA[seg] === a && net0.segB[seg] === b) || (net0.segA[seg] === b && net0.segB[seg] === a);
      };
      if (entry && state && entry.segments.every(same)) {
        const net = state.roads as RoadNet;
        const deck = bridgeDeckLevel(hooks.terrain.waterLevel);
        markLines.push({ points: routeCentreLine(net, entry, (f) => roadHeightAlong(net, hooks.terrain, f, deck), BOTTLENECK_LOOK.step), colour: BOTTLENECK_LOOK.colour, widthPx: BOTTLENECK_LOOK.widthPx });
      }
    }
    return { lines: markLines, key: entry && markLines.length > 0 ? `${entry.segments.join(",")}:${markRoads}` : "", at: entry?.centre ?? null };
  };
  // Who is in the building under the pointer (issue M3-17), looked up again when the copy changes, as people come and go every tick.
  // With its yearly tax (M4-16), which moves with who works there and with the rates.
  // With its freight delay, from the copy, and a home's average commute, asked of the sim, which holds the pops (#485):
  // asked when the pointer comes to a home, and again a game day after the last answer while it stays.
  let occupantsKey = "";
  let occupants: Occupants = { people: 0, filled: 0, why: null, tax: 0 };
  let commuteHere: { building: number; tick: number; commute: HomeCommute | undefined } | null = null;
  let commuteAsking = -1;
  const askCommute = (b: BuildingInfo): void => {
    const id = b.id;
    const tick = mirror.state?.tick ?? 0;
    if (b.landmark || b.residents <= 0 || commuteAsking === id) return;
    if (commuteHere?.building === id && tick - commuteHere.tick < TIME_BALANCE.ticksPerDay) return;
    if (commuteHere?.building !== id) commuteHere = null;
    commuteAsking = id;
    void mirror.homeCommute(id).then(({ tick: at, result }) => {
      if (commuteAsking === id) commuteAsking = -1;
      // A refusal, such as a question a new snapshot overtook, is asked again on the next frame, not a game day later.
      if (!result.ok) {
        if (commuteHere?.building === id) commuteHere = null;
        return;
      }
      commuteHere = { building: id, tick: at, commute: result };
    });
  };
  const occupantsOf = (b: BuildingInfo): Occupants => {
    const id = b.id;
    askCommute(b);
    const commute = commuteHere?.building === id ? commuteHere.commute : undefined;
    const key = `${id},${mirrorVersion},${commuteHere?.building === id ? commuteHere.tick : -1}`;
    if (key !== occupantsKey) {
      occupantsKey = key;
      const next: Occupants = {
        people: mirror.buildingPeople(id),
        filled: mirror.jobsFilled(id),
        why: mirror.whyNoNewcomers(id),
        tax: mirror.buildingTax(id),
        freightDelay: mirror.buildingFreightDelay(id),
        importCut: mirror.buildingImportCut(id),
        supply: b.landmark || b.abandoned ? null : supplyOf(b.type, mirror.buildingTrade(id)),
        ...(commute ? { commute } : {}),
      };
      // The same object while nothing changed, so the readout is not drawn again every tick.
      const same =
        next.people === occupants.people &&
        next.filled === occupants.filled &&
        next.why === occupants.why &&
        next.tax === occupants.tax &&
        next.freightDelay === occupants.freightDelay &&
        next.importCut === occupants.importCut &&
        next.supply === occupants.supply &&
        next.commute?.seconds === occupants.commute?.seconds &&
        next.commute?.workers === occupants.commute?.workers;
      if (!same) occupants = next;
    }
    return occupants;
  };
  let lotNoteKey = "";
  let lotNote: string | null = null;
  const lotNoteUnder = (cursor: { x: number; z: number } | null): string | null => {
    const key = zoneTool.active() && cursor ? `${cursor.x.toFixed(1)},${cursor.z.toFixed(1)},${worldVersion}` : "";
    if (key !== lotNoteKey) {
      lotNoteKey = key;
      lotNote = key === "" || !cursor ? null : mirror.lotMarkAt(cursor.x, cursor.z);
    }
    return lotNote;
  };
  /** The lots of the buildings `ids` names, leaving out any no longer standing. */
  const lotsOf = (ids: readonly number[]): number[][] =>
    ids.flatMap((id) => {
      const corners = mirror.building(id)?.corners;
      return corners ? [corners] : [];
    });
  // A sent road or grid keeps the lots it would clear as they were when it was sent: building ids are
  // reused, so looking them up later could mark a building that came since.
  const sentLots = new WeakMap<object, number[][]>();
  const lotsWhenSent = (preview: { clears: { ids: number[] } | null }): number[][] => {
    let lots = sentLots.get(preview);
    if (!lots) {
      lots = lotsOf(preview.clears?.ids ?? []);
      sentLots.set(preview, lots);
    }
    return lots;
  };
  /** A bulldoze sent, as the lots it clears: the same object each frame, so its lots are kept as they were when it was sent. */
  const sentBulldozes = new WeakMap<BulldozePreview, { clears: { ids: number[] } }>();
  const bulldozeClearsOf = (p: BulldozePreview): { clears: { ids: number[] } } => {
    let c = sentBulldozes.get(p);
    if (!c) {
      c = { clears: { ids: [...p.buildings] } };
      sentBulldozes.set(p, c);
    }
    return c;
  };
  /** Each preview gets a number, so the marks' key names previews and not every id they clear. */
  const previewIds = new WeakMap<object, number>();
  let nextPreviewId = 1;
  const previewId = (p: object | null): number => {
    if (!p) return 0;
    let id = previewIds.get(p);
    if (id === undefined) {
      id = nextPreviewId++;
      previewIds.set(p, id);
    }
    return id;
  };
  /** The plans' outlines, worked out again only when the plans, the hidden ones, or the roads and buildings under them change. */
  let planOutlinesKey: { plans: unknown; hidden: readonly number[]; world: number } | null = null;
  // The outlines follow the plans, the roads under them, and the buildings removals name: not every building that grows.
  let planWorld = 0;
  let namedFor: unknown = null;
  let named = new Set<number>();
  mirror.subscribe((u) => {
    if (u.kind === "snapshot" || u.roadNodes.length > 0 || u.roadSegs.length > 0) {
      planWorld++;
      return;
    }
    if (u.buildingIds.length === 0) return;
    const plans = mirror.state?.plans;
    if (!plans) return;
    if (namedFor !== plans) {
      namedFor = plans;
      named = new Set();
      for (let id = 0; id < plans.itemPlan.length; id++) {
        if ((plans.itemPlan[id] ?? -1) >= 0 && plans.itemKind[id] === ITEM_REMOVE_BUILDING) named.add(plans.itemRef[id * ITEM_REF] ?? -1);
      }
    }
    if (u.buildingIds.some((id) => named.has(id))) planWorld++;
  });
  let shownOutlines: PlanOutline[] = [];
  const outlinesNow = (): PlanOutline[] => {
    const state = mirror.state;
    const hidden = useUi.getState().planHidden;
    if (!state) return [];
    if (planOutlinesKey?.plans === state.plans && planOutlinesKey.hidden === hidden && planOutlinesKey.world === planWorld) return shownOutlines;
    planOutlinesKey = { plans: state.plans, hidden, world: planWorld };
    shownOutlines = planOutlines(state.plans, state.roads, hidden, (id, builtAt) => {
      const b = mirror.building(id);
      return b && b.builtAt === builtAt ? b.corners : null;
    });
    // What is drawn, by kind, for tests.
    const kinds: Record<string, number> = { road: 0, upgrade: 0, removeRoad: 0, removeBuilding: 0 };
    for (const o of shownOutlines) kinds[o.kind] = (kinds[o.kind] ?? 0) + 1;
    document.body.dataset["planDrawn"] = Object.entries(kinds).map(([k, n]) => `${k}:${n}`).join(",");
    return shownOutlines;
  };
  // The buildings the plans the panel prices would take (M5-05), highlighted on the map while the panel is open,
  // each with its own compensation for the readout over it. Priced again only when the copy or an answer changes.
  let planAnswers = 0;
  mirror.subscribePlans(() => planAnswers++);
  let planTakesKey = "";
  /** The roundabout tool's items shown this frame, hovered or drafted, whose buildings taken are highlighted with the plans'. */
  let roundaboutItemsNow: readonly PlanItemInput[] | null = null;
  /** The items the roundabout's takes were last worked out for, and a number that changes with them. */
  let ringTakesFor: readonly PlanItemInput[] | null = null;
  let ringTakesNo = 0;
  let planTakes: { ids: number[]; by: Map<number, { plan: number; compensation: number }> } = { ids: [], by: new Map() };
  const planTakesNow = () => {
    const ui = useUi.getState();
    const target = ui.planOn ? planMode.target() : null;
    const shown = [target, ui.planOn ? ui.planCompare : null].filter((id): id is number => id !== null && !ui.planHidden.includes(id));
    // The corner lots the roundabout tool's ring would take (M5.6-16), priced as a draft's items are: asked again only when the items, the copy or an answer change.
    if (roundaboutItemsNow !== ringTakesFor) {
      ringTakesFor = roundaboutItemsNow;
      ringTakesNo++;
    }
    const key = shown.length === 0 && roundaboutItemsNow === null ? "" : `${shown.join(",")}|${mirrorVersion}|${planAnswers}|${roundaboutItemsNow ? ringTakesNo : "-"}`;
    if (key === planTakesKey) return planTakes;
    planTakesKey = key;
    const ring = roundaboutItemsNow ? mirror.draftPreview(roundaboutItemsNow)?.preview : null;
    const ringTakes = ring?.ok ? ring.eminentDomain.buildings : [];
    const by = new Map<number, { plan: number; compensation: number }>();
    for (const plan of shown) {
      const p = mirror.planPreview(plan)?.preview;
      if (!p?.ok) continue;
      for (const b of p.eminentDomain.buildings) if (!by.has(b.id)) by.set(b.id, { plan, compensation: b.compensation });
    }
    for (const b of ringTakes) if (!by.has(b.id)) by.set(b.id, { plan: -1, compensation: b.compensation });
    planTakes = { ids: [...by.keys()], by };
    document.body.dataset["planTakes"] = planTakes.ids.join(",");
    return planTakes;
  };
  // The items picked in the plan panel take the selected colour: a cheap pass over the outlines, so a pick does not work them out again (M5-05).
  let pickedFor: { outlines: PlanOutline[]; selected: readonly number[] } | null = null;
  let pickedOutlines: PlanOutline[] = [];
  const drawnOutlines = (): PlanOutline[] => {
    const outlines = outlinesNow();
    const selected = useUi.getState().planSelected;
    if (pickedFor?.outlines === outlines && pickedFor.selected === selected) return pickedOutlines;
    pickedFor = { outlines, selected };
    const picked = new Set(selected);
    pickedOutlines = picked.size === 0 ? outlines : outlines.map((o) => (picked.has(o.item) ? { ...o, look: "selected" as const } : o));
    return pickedOutlines;
  };
  // The planned item under the pointer and what its readout says (#513). The item is looked for again when the
  // ground under the pointer or the outlines change, and its state read again from the mirror's `planPreview`,
  // which asks the sim worker and keeps the answer, when the copy changes or an answer comes.
  let planUnderKey = "";
  let planUnderOutlines: PlanOutline[] | null = null;
  let planUnder = -1;
  let planReadoutKey = "";
  let planReadout: PlanItemReadout | null = null;
  const planItemReadoutUnder = (cursor: ReturnType<typeof controls.cursor>): PlanItemReadout | null => {
    const outlines = outlinesNow();
    const key = cursor ? `${cursor.x.toFixed(1)},${cursor.z.toFixed(1)},${metresPerPixel(cursor).toFixed(3)}` : "";
    if (key !== planUnderKey || outlines !== planUnderOutlines) {
      planUnderKey = key;
      planUnderOutlines = outlines;
      planUnder = cursor ? planItemAt(outlines, null, cursor.x, cursor.z, metresPerPixel(cursor) * PLAN_OUTLINES.pickPixels) : -1;
    }
    const plans = mirror.state?.plans;
    if (planUnder < 0 || !plans) return null;
    const readoutKey = `${planUnder}|${mirrorVersion}|${planAnswers}`;
    if (readoutKey !== planReadoutKey) {
      planReadoutKey = readoutKey;
      const next = planItemReadout(plans, planUnder, mirror.planPreview(plans.itemPlan[planUnder] ?? -1));
      // The same object while it says the same, so the readout is not drawn again every tick.
      if (!next || !planReadout || !sameReadout(next, planReadout)) planReadout = next;
    }
    return planReadout;
  };
  /** `?nocars` leaves the cars off, so a frame time can be taken with and without them (M5-19). */
  const carsOn = !new URLSearchParams(location.search).has("nocars");
  /** The camera's pose as a key: any move the player makes changes it. */
  const poseKey = (): string => {
    const q = rig.pose;
    return `${q.target.x},${q.target.z},${q.distance},${q.yaw},${q.pitch}`;
  };
  /**
   * Where following a car left the camera last frame: the player's pan count and the target,
   * or null when no car is followed. Turning, tilting and zooming keep the car (#619); a pan,
   * or anything else that moves the target, lets it go.
   */
  let followMark: { pans: number; x: number; z: number } | null = null;
  const cameraMark = (): { pans: number; x: number; z: number } => ({ pans: controls.panned(), x: rig.pose.target.x, z: rig.pose.target.z });
  const markKept = (mark: { pans: number; x: number; z: number } | null): boolean => mark !== null && mark.pans === controls.panned() && mark.x === rig.pose.target.x && mark.z === rig.pose.target.z;
  const followKept = (): boolean => markKept(followMark);
  const markFollow = (): void => {
    followMark = cameraMark();
  };
  /** The same for a followed bus (M6-14). */
  let busMark: { pans: number; x: number; z: number } | null = null;
  // While a car, someone on foot or a bus is followed the wheel and + and - zoom on it, not on the ground under the pointer.
  controls.holdTarget(() => movers.followed() !== null || useBusPanel.getState().following);
  /** The route still to drive and the pins of the car panel's car (#619). */
  const carRouteLayer = createGpsRouteLayer(view.scene, "car route");
  const pinLayer = createMapPinLayer(view.scene);
  const pins: MapPin[] = [];
  /** The panel's trip ends' pins, kept while the panel shows the same car and the mirror has not changed: a new city or a lot gone moves them. */
  let endPins: { key: string; pins: MapPin[] } | null = null;
  /** What the body's test attributes say now, written only when it changes. */
  let tripShown = "";
  /** The middle of building `id`'s lot on the ground, `MAP_PINS.lotLift` up, or null when it is gone. */
  const lotPin = (id: number, colour: number): MapPin | null => {
    const c = mirror.building(id)?.corners;
    if (!c || c.length < 2) return null;
    let x = 0;
    let z = 0;
    for (let i = 0; i < c.length; i += 2) {
      x += c[i] ?? 0;
      z += c[i + 1] ?? 0;
    }
    x /= c.length / 2;
    z /= c.length / 2;
    return { x, y: heightAt(hooks.terrain, x, z) + MAP_PINS.lotLift, z, colour };
  };
  /** Draws the panel's car's route ahead of it, a pin over it and a pin over each end of its trip, or none with no panel. */
  const showTrip = (): void => {
    const panel = useCarPanel.getState();
    pins.length = 0;
    let routePoints = 0;
    if (!panel.car) {
      endPins = null;
    } else {
      const key = `${panel.car.id}|${mirrorVersion}`;
      if (endPins?.key !== key) {
        const { origin, destination } = tripEnds(panel.car);
        // A truck's end at a map edge, or with no building, is pinned at its point (M5.7-15).
        const endPin = (end: TripEnd, colour: number): MapPin | null => (end.building < 0 && end.at ? { x: end.at.x, y: heightAt(hooks.terrain, end.at.x, end.at.z) + MAP_PINS.lotLift, z: end.at.z, colour } : lotPin(end.building, colour));
        endPins = { key, pins: [endPin(origin, MAP_PINS.origin), endPin(destination, MAP_PINS.destination)].filter((p): p is MapPin => p !== null) };
      }
      pins.push(...endPins.pins);
    }
    const car = panel.car && !panel.arrived ? movers.get(panel.car.id) : null;
    if (car) {
      const rider = "stage" in car ? car : null;
      const aboard = rider?.stage === "ride";
      // Aboard a bus the line is the bus's way to its next stop.
      const way = aboard ? buses.way(rider.bus) : car;
      pins.push({ x: car.at.x, y: car.at.y + (aboard ? NORTH_AMERICAN.bus.height + 0.5 : MAP_PINS.carLift), z: car.at.z, colour: MAP_PINS.car });
      // Metres a pixel covers at the car, with the line's width and the chevrons' spacing in steps, so it is built again only now and then.
      const c = view.camera.position;
      const perPixel = pinMetres(Math.hypot(car.at.x - c.x, car.at.y - c.y, car.at.z - c.z), view.camera.fov, canvas.clientHeight, 1);
      // Someone on foot is far smaller than a car, and the line lies on a sidewalk: half as wide.
      const wanted = Math.min(ROUTE_LINE.mostWidth, Math.max(ROUTE_LINE.leastWidth, ROUTE_LINE.widthPx * perPixel)) * (rider && !aboard ? 0.4 : 1);
      const step = Math.round(Math.log(wanted) / Math.log(1 + ROUTE_LINE.rebuildScale));
      const width = (1 + ROUTE_LINE.rebuildScale) ** step;
      // The whole path is built once per car and width step, and for a rider per leg and hop; the part driven is hidden by a uniform, not rebuilt.
      const part = rider ? `${rider.moves}|${aboard ? (buses.bus(rider.bus)?.hop ?? -1) : ""}` : "";
      routePoints = way ? carRouteLayer.show(() => ({ lines: [way.path], styles: [{ width, arrowEvery: (width * ROUTE_LINE.arrowEveryPx) / ROUTE_LINE.widthPx }] }), `${car.id}|${part}|${step}`) : carRouteLayer.show(() => ({ lines: [], styles: [] }), "");
      if (way) carRouteLayer.hideBefore(distanceAt(way.path, way.seconds));
    } else {
      carRouteLayer.show(() => ({ lines: [], styles: [] }), "");
    }
    pinLayer.show(pins, view.camera, canvas.clientHeight);
    const names = pins.map((p) => (p.colour === MAP_PINS.car ? "car" : p.colour === MAP_PINS.origin ? "origin" : "destination")).join(" ");
    if (`${routePoints}|${names}` !== tripShown) {
      tripShown = `${routePoints}|${names}`;
      document.body.dataset["carRoute"] = String(routePoints);
      document.body.dataset["carPins"] = names;
    }
  };
  /** The trip's drawing, kept apart from the cars': a fault in one does not take the other with it. */
  const drawTrip = (): void => {
    try {
      showTrip();
    } catch (error) {
      console.error("car route:", error);
      carRouteLayer.show(() => ({ lines: [], styles: [] }), "");
      pinLayer.show([], view.camera, canvas.clientHeight);
    }
  };
  /**
   * The cars' frame (M5-19): Follow from the car panel, the cars moved on
   * their own clock unless the game is paused, the followed car kept under the camera until it
   * arrives or the player pans the camera, and the cars handed to the view.
   */
  /** World point (x, y, z) on screen, or null when it is behind the camera. */
  const projectAhead = (x: number, y: number, z: number): { x: number; y: number } | null => {
    v.set(x, y, z).project(view.camera);
    if (v.z > 1) return null;
    return { x: ((v.x + 1) / 2) * canvas.clientWidth, y: ((1 - v.y) / 2) * canvas.clientHeight };
  };
  /** The car drawn under screen point `p`, or null, unless a building stands between it and the camera. */
  function carAtPointer(p: { x: number; y: number }): Car | null {
    const car = trafficCars.pickAt(p.x, p.y, projectAhead);
    if (!car) return null;
    const c = view.camera.position;
    const distance = Math.hypot(car.at.x - c.x, car.at.y - c.y, car.at.z - c.z);
    return behindBuilding(rig.ray(p.x, p.y), distance) ? null : car;
  }
  /** The bus drawn under screen point `p`, or null: not one behind a building or the ground, but for a bar, which is drawn over both. */
  function busAtPointer(p: { x: number; y: number }): Bus | null {
    const { buses: models, bars } = view.busCounts();
    if (models > 0) {
      const ray = rig.ray(p.x, p.y);
      const ground = rig.pickGround(p.x, p.y);
      const hit = pickBus(ray, buses.buses(), NORTH_AMERICAN.bus, ground ? ground.distance + 1 : Infinity);
      return hit && !behindBuilding(ray, hit.distance) ? hit.bus : null;
    }
    if (bars === 0) return null;
    let best: Bus | null = null;
    let bestD: number = BUSES.pickPixels;
    for (const bus of buses.buses()) {
      const s = projectAhead(bus.x, bus.y, bus.z);
      const d = s ? Math.hypot(s.x - p.x, s.y - p.y) : Infinity;
      if (d <= bestD) {
        best = bus;
        bestD = d;
      }
    }
    return best;
  }
  /**
   * The buses' frame (M6-14): moved on by the clock, the card's bus kept up to date, and the camera kept over it while it
   * is followed, until the player pans.
   */
  const busesFrame = (moved: number): void => {
    const target = rig.pose.target;
    const open = useBusPanel.getState();
    // The card's bus, or the one the card's rider takes (M6-18): only one of the two cards is open at a time.
    buses.keep(open.bus?.id ?? walkers.busWanted());
    buses.update({ height: rig.heightAboveGround(), x: target.x, z: target.z, preset: view.lighting().preset, running: (mirror.state?.speed ?? 0) > 0, clock: moved });
    if (open.bus) {
      const lines = mirror.state?.lines;
      const { line, made, number } = open.bus;
      const bus = buses.bus(open.bus.id);
      const next = bus ? busCard(bus) : null;
      // Nor a line a landing left with nowhere to run.
      // On a part of its round not drawn, past a road that changed, the card keeps what it last said.
      const driven = mirror.state ? linePathOf(mirror.state as unknown as Parameters<typeof linePathOf>[0], line) : null;
      if (!lines || !driven || driven.hops.length === 0 || !isLine(lines as LineState, line) || lines.made[line] !== made || number > (lines.buses[line] ?? 0)) showBus(null);
      else if (next && !sameCard(next, open.bus)) useBusPanel.setState({ bus: next });
      if (!open.following) busMark = null;
      else if (busMark !== null && !markKept(busMark)) {
        busMark = null;
        useBusPanel.setState({ following: false });
      } else {
        if (bus) rig.pan(bus.x - rig.pose.target.x, bus.z - rig.pose.target.z);
        busMark = cameraMark();
      }
    } else busMark = null;
    view.setBuses(buses.buses().map((b) => ({ x: b.x, y: b.y, z: b.z, heading: b.heading, pitch: b.pitch, colour: lineHex(b.colour) })));
  };
  /** The person drawn under screen point `p`, or null, unless a building stands between them and the camera. */
  function walkerAtPointer(p: { x: number; y: number }): Walker | null {
    if (view.walkerCount() === 0) return null;
    const w = walkers.pickAt(p.x, p.y, projectAhead);
    if (!w) return null;
    const c = view.camera.position;
    return behindBuilding(rig.ray(p.x, p.y), Math.hypot(w.at.x - c.x, w.at.y - c.y, w.at.z - c.z)) ? null : w;
  }
  /** The walkers' frame (M6-15): moved on, asked for and drawn. */
  const walkersFrame = (seconds: number, moved: number): void => {
    try {
      const target = rig.pose.target;
      walkers.update(seconds, { height: rig.heightAboveGround(), x: target.x, z: target.z, pose: poseKey(), preset: view.lighting().preset, running: (mirror.state?.speed ?? 0) > 0, clock: moved, frozen: view.clock.frozen() });
      view.setWalkers(walkers.draws());
    } catch (error) {
      // As for the cars below: everyone goes, and the view is asked about again.
      console.error("walkers:", error);
      walkers.reset();
      view.setWalkers([]);
    }
  };
  const moveCars = (seconds: number, moved: number): void => {
    if (!carsOn) return;
    try {
      busesFrame(moved);
    } catch (error) {
      // As for the cars below: every bus goes, and the lines are read again.
      console.error("buses:", error);
      buses.reset();
      view.setBuses([]);
    }
    try {
      carsFrame(seconds, moved);
    } catch (error) {
      // The cars are decoration: a fault in them must not stop the frame. Every car goes, and the view is asked about again.
      console.error("cars:", error);
      trafficCars.reset();
      view.setCars([]);
      // After the reset, so the route and pins of a car now gone go with it.
      drawTrip();
    }
  };
  /** The camera's way from a followed rider to the bus they boarded, or back (M6-18): where it set out from them, and the share of the way left. */
  const glide = { id: -1, moves: 0, x: 0, z: 0, left: 0 };
  const carsFrame = (seconds: number, moved: number): void => {
    const panel = useCarPanel.getState();
    const want = panel.following && panel.car ? panel.car.id : null;
    if (want !== movers.followed()) {
      movers.follow(want);
      followMark = null;
      if (want !== null && !movers.get(want)) useCarPanel.setState({ following: false });
    }
    // The panel's car stays alive wherever the camera goes, so its progress, arrival and Follow still work after Origin or Destination is clicked.
    movers.keep(panel.car && !panel.arrived ? panel.car.id : null);
    const wasFollowed = movers.followed();
    const target = rig.pose.target;
    trafficCars.update(seconds, { height: rig.heightAboveGround(), x: target.x, z: target.z, pose: poseKey(), preset: useGraphics.getState().shown ?? useGraphics.getState().wanted, running: (mirror.state?.speed ?? 0) > 0, clock: moved, frozen: view.clock.frozen(), obstacles: buses.obstacles() });
    walkersFrame(seconds, moved);
    const arrived = trafficCars.takeArrived() ?? walkers.takeArrived();
    // The camera ends where the followed car stopped, unless the player panned it since the last frame.
    if (arrived && arrived.id === wasFollowed && (followMark === null || followKept())) rig.pan(arrived.at.x - rig.pose.target.x, arrived.at.z - rig.pose.target.z);
    if (arrived && useCarPanel.getState().car?.id === arrived.id) useCarPanel.setState({ following: false, arrived: true });
    // The panel's progress bar: how far the shown car is along its route, while it is on screen. Set only when the shown figure would change.
    const shown = useCarPanel.getState();
    if (shown.car && !shown.arrived) {
      const c = movers.get(shown.car.id);
      const next = c ? progressOf(c) : null;
      const was = shown.progress;
      // A bus rider's card says which leg they are on, and the line.
      if (c && "stage" in c) {
        const card = walkerCard(c);
        const old = shown.car;
        if (card.going !== old.going || card.rider?.leg !== old.rider?.leg || card.rider?.legs !== old.rider?.legs || card.rider?.stage !== old.rider?.stage || card.rider?.line?.colour !== old.rider?.line?.colour) useCarPanel.setState({ car: card });
      }
      if (next?.done !== was?.done || next?.length !== was?.length || next?.rider !== was?.rider) useCarPanel.setState({ progress: next });
    }
    const id = movers.followed();
    if (id === null) followMark = null;
    else if (followMark !== null && !followKept()) {
      // The player panned the camera: the car is let go.
      movers.follow(null);
      followMark = null;
      useCarPanel.setState({ following: false });
    } else {
      const car = movers.get(id);
      if (car) {
        // Getting on or off a bus, a rider is at once some metres from where they were: the camera goes over there, and does not jump.
        const moves = "stage" in car ? car.moves : 0;
        const same = glide.id === id;
        if (same && glide.moves !== moves) Object.assign(glide, { x: rig.pose.target.x - car.at.x, z: rig.pose.target.z - car.at.z, left: 1 });
        else if (!same) glide.left = 0;
        Object.assign(glide, { id, moves });
        glide.left = Math.max(0, glide.left - moved / WALKERS.boardSeconds);
        const u = glide.left * glide.left * (3 - 2 * glide.left);
        rig.pan(car.at.x + glide.x * u - rig.pose.target.x, car.at.z + glide.z * u - rig.pose.target.z);
      }
      markFollow();
    }
    view.setCars(trafficCars.draws());
    drawTrip();
  };
  carsFrameHook = moveCars;
  motionClock = view.clock;
  stopDrawnAt = (id) => view.stopPlace(id);
  drawnBuses = () => view.busCounts();
  drawnWalkers = () => view.walkerCount();
  /** Where each building going up in view sits across the screen, in pixels, refilled each frame for the ambience. */
  const sites: number[] = [];
  /** What traffic, industry and the hum hear (M5-20): the cars every frame, the buildings every `HUM.countEvery` seconds. */
  const heard = { cars: [] as number[], load: 0, factories: [] as number[], filled: [] as number[], density: 0 } satisfies CityHeard;
  let untilCount = 0;
  const industrialZone = ZONING_BALANCE.zones.findIndex((z) => z.id === "industrial") + 1;
  /** Metres from the point looked at, per metre of camera height, that factories are looked for in; those on screen are heard. */
  const FACTORY_REACH_PER_HEIGHT = 5;
  /** How far across a screen `width` wide the point (x, y, z) is drawn, or null if it is not on screen. */
  const screenX = (x: number, y: number, z: number, width: number): number | null => {
    v.set(x, y, z).project(view.camera);
    return v.z < 1 && v.x >= -1 && v.x <= 1 && v.y >= -1 && v.y <= 1 ? ((v.x + 1) / 2) * width : null;
  };
  const hearCity = (seconds: number, width: number): void => {
    const state = mirror.state;
    heard.cars.length = 0;
    heard.load = 0;
    if (!state) {
      heard.factories.length = 0;
      heard.filled.length = 0;
      heard.density = 0;
      return;
    }
    // Only the cars drawn: none in the underground view, where the cars are hidden.
    if (!useUi.getState().underground) {
      let load = 0;
      for (const c of trafficCars.cars()) {
        const sx = screenX(c.at.x, c.at.y, c.at.z, width);
        if (sx === null) continue;
        heard.cars.push(sx);
        // The sim's read-only question, on the mirror's copy, as the cars ask it (traffic-cars.ts): the load the way the car drives (#568).
        const s = state as unknown as Parameters<typeof trafficLoad>[0];
        load += trafficLoad(s, c.at.seg, c.period, headingDirection(s, c.at.seg, c.at.heading, c.at.x, c.at.z));
      }
      heard.load = heard.cars.length > 0 ? load / heard.cars.length : 0;
    }
    untilCount -= seconds;
    if (untilCount > 0) return;
    untilCount = HUM.countEvery;
    heard.factories.length = 0;
    heard.filled.length = 0;
    const height = rig.heightAboveGround();
    const target = rig.pose.target;
    const r = humRadius(height);
    // Factories are heard in the street band only, but a tilted camera there sees ground well past the hum's circle.
    const factoryReach = height < ZOOM_BANDS.streetBelow ? Math.min(HUM.mostRadius, Math.max(r, height * FACTORY_REACH_PER_HEIGHT)) : 0;
    let people = 0;
    view.forEachBuildingNear(target.x, target.z, Math.max(r, factoryReach), (id, x, y, z) => {
      const filled = mirror.jobsFilled(id);
      if ((x - target.x) ** 2 + (z - target.z) ** 2 <= r * r) people += mirror.buildingPeople(id) + filled;
      if (factoryReach > 0 && filled > 0 && state.buildings.zone[id] === industrialZone) {
        const sx = screenX(x, y, z, width);
        if (sx !== null) {
          heard.factories.push(sx);
          heard.filled.push(filled);
        }
      }
    });
    // People and jobs filled per hectare of the circle counted.
    heard.density = people / ((Math.PI * r * r) / 10_000);
  };
  view.onBeforeFrame((seconds, moved) => {
    controls.update(seconds);
    if (useCameraYaw.getState().yaw !== rig.pose.yaw) useCameraYaw.setState({ yaw: rig.pose.yaw });
    const p = view.camera.position;
    const band = rig.zoomBand();
    document.body.dataset["zoomBand"] = band;
    view.setZoomBand(band, rig.heightAboveGround());
    view.setRunning((mirror.state?.speed ?? 0) > 0);
    moveCars(seconds, moved);
    // The construction layer is heard in the street band only, so only there are the buildings going up looked for.
    sites.length = 0;
    const width = canvas.clientWidth;
    if (band === "street") {
      view.forEachRising((x, y, z) => {
        v.set(x, y, z).project(view.camera);
        if (v.z < 1 && v.x >= -1 && v.x <= 1 && v.y >= -1 && v.y <= 1) sites.push(((v.x + 1) / 2) * width);
      });
    }
    hearCity(seconds, width);
    ambience.update({ height: rig.heightAboveGround(), band, seconds, sites, width, running: (mirror.state?.speed ?? 0) > 0, city: heard });
    const cursor = controls.cursor();
    const snap = snapAt(cursor);
    lastSnap = snap;
    // While the grid tool waits for its reach, the pointer sets it.
    if (gridTool.active()) gridTool.hover(snap, controls.altHeld());
    document.body.dataset["snap"] = snap?.kind ?? "";
    document.body.dataset["snapSquare"] = String(snap?.square ?? false);
    const live = livePreview(snap);
    const shapes = useUi.getState().roadPending.flatMap((p) => previewShapes(p.preview, "pending"));
    if (live) shapes.push(...previewShapes(live, live.ok ? "ok" : "refused"));
    // The grid tool: grids in flight, then the one drawn.
    for (const p of useUi.getState().gridPending) shapes.push(...gridShapes(p.preview, "pending"));
    const gridPayload = gridTool.payload();
    const gridNow = gridTool.preview();
    if (gridNow) shapes.push(...gridShapes(gridNow, gridNow.ok ? "ok" : "refused"));
    document.body.dataset["gridPreview"] = gridNow ? (gridNow.ok ? "ok" : "refused") : "";
    // The bulldoze and upgrade tools: edits in flight, then the one under the pointer.
    const pointerNow = controls.pointer();
    const picked = editTool.active() && pointerNow ? segmentAt(pointerNow) : -1;
    document.body.dataset["pickedSegment"] = String(picked);
    const editNow = liveEdit(picked, picked >= 0 && pointerNow ? sectionUnder(pointerNow, picked) : undefined);
    const net = mirror.state?.roads;
    if (net) {
      for (const p of useUi.getState().editPending) shapes.push(...editShapes(net, p.preview, "pending"));
      if (editNow) {
        const look = !editNow.ok ? "refused" : editNow.kind === "bulldoze" ? "bulldoze" : "ok";
        shapes.push(...editShapes(net, editNow, look));
      }
    }
    setEditHover(editNow && pointerNow ? { x: pointerNow.x, y: pointerNow.y, preview: editNow } : null);
    // The bulldozer: what it has sent, then what it would remove now. Roads as orange strips, buildings as orange lots.
    const target = bulldozeTargetUnder(pointerNow);
    document.body.dataset["bulldozeTarget"] = target ? `${target.kind}:${target.id}` : "";
    // The road segment the bulldozer would pick, as the upgrade tool reports its own.
    if (bulldozeTool.active()) document.body.dataset["pickedSegment"] = String(target?.kind === "road" ? target.id : -1);
    const razeNow = liveBulldoze(target);
    const razePending = useUi.getState().bulldozePending;
    if (net) {
      for (const p of razePending) if (p.preview.road) shapes.push(...editShapes(net, p.preview.road, "pending"));
      if (razeNow?.road) shapes.push(...editShapes(net, razeNow.road, razeNow.ok ? "bulldoze" : "refused"));
    }
    setBulldozeHover(razeNow && pointerNow ? { ...tagPoint(razeNow, pointerNow), preview: razeNow } : null);
    // The zone tool: strokes in flight, then what a click would paint.
    const zoneHover: ZoneHover = { ground: cursor, segment: zoneTool.active() && pointerNow ? segmentAt(pointerNow) : -1 };
    const zoneNow = liveZone(zoneHover);
    const zonePendingNow = useUi.getState().zonePending;
    const zoneShown = zoneNow?.ok ? zoneNow : null;
    zoneLayer.show(
      () => (zoneShown ? zoneMarks(zoneShown) : []),
      () => zonePendingNow.flatMap((p) => zoneMarks(p.preview)),
      `${zoneShown ? zonePreviewId : "-"}|${zonePendingNow.map((p) => p.id).join(",")}`,
    );
    document.body.dataset["zonePreview"] = zoneNow ? (zoneNow.ok ? String(zoneNow.cells.length) : "0") : "";
    // The landmark tool: a lot sent, then the one under the pointer. The bus station tool's the same way (M6-24), with its building on it.
    const landmarkHover: LandmarkHover = { ground: cursor, segment: (landmarkTool.active() || stationTool.active()) && pointerNow ? segmentAt(pointerNow) : -1 };
    const stationNow = stationTool.active() ? stationTool.preview(landmarkHover, mirror.state?.budget.treasury ?? 0) : null;
    const stationSent = useUi.getState().stationPending;
    const landmarkNow = landmarkTool.active() ? landmarkTool.preview(landmarkHover, mirror.state?.budget.treasury ?? 0) : null;
    const landmarkSent = useUi.getState().landmarkPending;
    landmarkLayer.show(
      () => [landmarkNow, stationNow].flatMap((p) => (p ? landmarkMarks(p, "live") : [])),
      () => [...landmarkSent, ...stationSent].flatMap((p) => landmarkMarks(p.preview, "pending")),
      `${previewId(landmarkNow)},${previewId(stationNow)}|${landmarkSent.map((p) => p.id).join(",")}|${stationSent.map((p) => p.id).join(",")}`,
    );
    stationGhosts.show([...stationSent.flatMap((p) => stationGhost(p.preview, "pending")), ...(stationNow ? stationGhost(stationNow, "live") : [])], `${previewId(stationNow)}|${stationSent.map((p) => p.id).join(",")}`);
    document.body.dataset["stationPreview"] = stationNow ? (stationNow.ok && stationNow.refusal === null ? "ok" : "refused") : "";
    setStationHover(stationNow && pointerNow ? { x: pointerNow.x, y: pointerNow.y, preview: stationNow } : null);
    document.body.dataset["landmarkPreview"] = landmarkNow ? (landmarkNow.ok && landmarkNow.refusal === null ? "ok" : "refused") : "";
    setLandmarkHover(landmarkNow && pointerNow ? { x: pointerNow.x, y: pointerNow.y, preview: landmarkNow } : null);
    // The bus stop tool: the stops sent, then the one a click would place.
    // The line tool's too, where a click with it would place one on the way (M6-06).
    const lineNow = lineTool.active() ? lineTool.preview(lineHoverAt(cursor, pointerNow), mirror.state?.budget.treasury ?? 0) : null;
    const stopNow = stopTool.active() ? stopTool.preview(stopHoverAt(cursor, pointerNow), mirror.state?.budget.treasury ?? 0) : (lineNow?.place ?? null);
    const placingNow = useUi.getState().linePlacing;
    const stopsSent = placingNow.length > 0 ? [...useUi.getState().stopPending, ...placingNow] : useUi.getState().stopPending;
    const stopPlaceNow = stopNow ? ghostAt(stopNow.seg, stopNow.along) : null;
    const stopLook = stopNow && stopNow.reason === null && stopNow.refusal === null ? "ok" : "refused";
    const ghosts: StopGhost[] = stopsSent.flatMap((p) => {
      const place = sentStop(p.preview);
      return place ? [{ place, look: "pending" as const }] : [];
    });
    if (stopPlaceNow) ghosts.push({ place: stopPlaceNow, look: stopLook });
    stopGhosts.show(ghosts, view.stopShelters(), `${stopPlaceNow ? `${previewId(stopPlaceNow)}:${stopLook}` : "-"}|${stopsSent.map((p) => p.id).join(",")}|${view.stopShelters()}`);
    document.body.dataset["stopPreview"] = stopNow ? stopLook : "";
    setStopToolHover(stopTool.active() && stopNow && pointerNow ? { x: pointerNow.x, y: pointerNow.y, preview: stopNow, road: stopRoad(stopNow.seg) } : null);
    // The bus lines: the one being drawn, those sent and the one selected in the panel.
    const lineDrawn = showLines(lineNow);
    setLineToolHover(lineTool.active() && pointerNow && (lineNow || lineDrawn) ? { x: pointerNow.x, y: pointerNow.y, preview: lineNow, ...draftLength(lineDrawn) } : null);
    document.body.dataset["linePreview"] = lineNow?.does ?? "";
    showTransit();
    // The interchange tool: the draft open, or the default template's outline under the pointer, and why none fits there.
    const interchangeHover = interchangeTool.active() && cursor ? interchangeTool.hover(cursor.x, cursor.z) : null;
    const interchangeDraft = interchangeTool.current();
    const interchangeItems = interchangeDraft?.ok ? interchangeDraft.items : interchangeHover?.kind === "draft" ? interchangeHover.draft.items : null;
    if (interchangeItems !== interchangeShown.items) interchangeShown = { items: interchangeItems, outlines: interchangeItems && net ? draftOutlines(interchangeItems, net) : [] };
    interchangeLayer.show(interchangeShown.outlines);
    setInterchangeHover(interchangeHover && interchangeHover.kind !== "none" && pointerNow ? { x: pointerNow.x, y: pointerNow.y, hover: interchangeHover } : null);
    document.body.dataset["interchangeHover"] = interchangeHover?.kind ?? "";
    const interchangeHandles = interchangeTool.handles();
    document.body.dataset["interchangeHandles"] = JSON.stringify(interchangeHandles.map((h) => ({ which: h.which, x: h.x, z: h.z })));
    // The roundabout tool: the draft open, or the ring that fits the junction under the pointer, and why none fits there.
    const roundaboutHover = roundaboutTool.active() && cursor ? roundaboutTool.hover(cursor.x, cursor.z) : null;
    const roundaboutRing = roundaboutTool.shown();
    const roundaboutItems = roundaboutRing ? roundaboutRing.items : roundaboutHover?.kind === "draft" ? roundaboutHover.draft.items : null;
    if (roundaboutItems !== roundaboutShown.items) roundaboutShown = { items: roundaboutItems, outlines: roundaboutItems && net ? draftOutlines(roundaboutItems, net) : [] };
    roundaboutLayer.show(roundaboutShown.outlines);
    roundaboutItemsNow = roundaboutItems;
    setRoundaboutHover(roundaboutHover && roundaboutHover.kind !== "none" && pointerNow ? { x: pointerNow.x, y: pointerNow.y, hover: roundaboutHover } : null);
    document.body.dataset["roundaboutHover"] = roundaboutHover?.kind ?? "";
    const roundaboutHandle = roundaboutTool.handle();
    document.body.dataset["roundaboutHandle"] = roundaboutHandle ? JSON.stringify({ x: roundaboutHandle.x, z: roundaboutHandle.z, value: roundaboutHandle.value, dx: roundaboutHandle.dx, dz: roundaboutHandle.dz }) : "";
    // The road signs tool: the junction under the pointer and what it costs there, and the card of the one clicked, held beside it as the camera moves.
    const junctionHover = junctionTool.active() && cursor ? junctionTool.hover(cursor.x, cursor.z) : null;
    setJunctionHover(junctionHover && pointerNow ? { x: pointerNow.x, y: pointerNow.y, hover: junctionHover } : null);
    const junctionOffer = junctionTool.card();
    const junctionAt = junctionOffer ? hooks.project(junctionOffer.x, net?.nodeHeight[junctionOffer.node] ?? 0, junctionOffer.z) : null;
    setJunctionCard(junctionOffer && junctionAt ? { ...junctionCardPlace(junctionAt, window.innerWidth, window.innerHeight), offer: junctionOffer } : null);
    const mainShown = junctionOffer ?? (junctionHover?.kind === "switch" ? junctionHover : null);
    if (net && mainShown?.now.main) shapes.push(...mainRoadShapes(net, mainShown.node, mainShown.now.main));
    // The road and grid tools: the cells the roads in flight would open, then those of the road drawn.
    const opening = [...(live?.ok ? [live] : []), ...(gridNow?.ok ? [gridNow] : [])];
    // What a click with the Plan switch on sent builds nothing, so it opens no cells and clears no lots.
    const openingSent = [...useUi.getState().roadPending.filter((p) => !p.plan).map((p) => p.preview), ...useUi.getState().gridPending.filter((p) => !p.plan).map((p) => p.preview)];
    roadCellLayer.show(
      () => roadCellMarks(opening),
      () => roadCellMarks(openingSent),
      `${opening.map(previewId).join(",")}|${openingSent.map(previewId).join(",")}`,
    );
    document.body.dataset["roadCells"] = String(opening.reduce((n, p) => n + (p.newCells?.length ?? 0) / 8, 0));
    setZoneHover(zoneNow && pointerNow ? { x: pointerNow.x, y: pointerNow.y, preview: zoneNow, lotNote: lotNoteUnder(cursor) } : null);
    // The buildings the road or the grid would clear, those of roads and grids in flight, and the building under the pointer.
    const liveClears = live?.ok ? live : null;
    const gridClearsNow = gridNow?.ok ? gridNow : null;
    // An upgrade to another width takes the buildings beside it (M5.6-05): marked as a road's are, and kept as sent.
    const upgradeClearsNow = editNow?.ok && editNow.kind === "upgrade" ? editNow : null;
    const sent = [
      ...useUi.getState().roadPending.filter((p) => !p.plan).map((p) => p.preview),
      ...useUi.getState().gridPending.filter((p) => !p.plan).map((p) => p.preview),
      ...useUi.getState().editPending.filter((p) => p.preview.kind === "upgrade").map((p) => p.preview),
      ...razePending.filter((p) => !p.plan).map((p) => bulldozeClearsOf(p.preview)),
    ];
    const razeShown = razeNow?.ok ? razeNow : null;
    // While the land value overlay is on, the land under the pointer speaks instead of the building on it (issue M3-18).
    const land = landValueUnder(cursor);
    setLandValueHover(land && pointerNow ? { x: pointerNow.x, y: pointerNow.y, value: land.value, roadType: land.roadType } : null);
    document.body.dataset["landValueHover"] = land ? String(land.value.value) : "";
    // And while the budget overlay is on, the block under the pointer (issue M4-18).
    const budgetNow = land ? null : budgetUnder(cursor);
    setBudgetHover(budgetNow && pointerNow ? { x: pointerNow.x, y: pointerNow.y, area: budgetNow.area, budget: budgetNow.budget } : null);
    document.body.dataset["budgetHover"] = budgetNow ? String(budgetNow.budget.net) : "";
    // And while the traffic overlay is on, the road under the pointer: its load in the period picked (issue #482).
    const trafficSeg = land || budgetNow ? -1 : trafficUnder();
    const trafficState = mirror.state;
    if (trafficSeg >= 0 && trafficState && pointerNow) {
      const period = useUi.getState().trafficPeriod;
      setTrafficHover({
        x: pointerNow.x,
        y: pointerNow.y,
        segment: trafficSeg,
        roadType: trafficState.roads.segType[trafficSeg] ?? 0,
        period,
        ways: mirror.segmentWays(trafficSeg, period),
        junction: cursor ? junctionUnder(trafficState, trafficSeg, cursor.x, cursor.z, period) : null,
      });
    } else setTrafficHover(null);
    document.body.dataset["trafficHover"] = trafficSeg >= 0 ? String(trafficSeg) : "";
    // The panel's zones on the map.
    const tripsNow = useTrafficTrips.getState().trips;
    const marksNow = tripMarksOf(tripsNow);
    tripZoneLayer.show(() => marksNow, () => [], tripsNow?.status === "done" ? `${tripsNow.segment}:${tripsNow.period}:${tripsNow.tick}:${marksNow.length}` : "");
    document.body.dataset["trafficMarks"] = String(marksNow.length);
    // And the routes through its road (#621), sized for the scale at the road.
    const linesNow = routeLinesOf(tripsNow);
    const routeRoads = mirror.state?.roads;
    const routeA = tripsNow && routeRoads ? (routeRoads.segA[tripsNow.segment] ?? 0) : 0;
    const routeB = tripsNow && routeRoads ? (routeRoads.segB[tripsNow.segment] ?? 0) : 0;
    const routesScale = routeRoads && linesNow.length > 0 ? scaleAt(((routeRoads.nodeX[routeA] ?? 0) + (routeRoads.nodeX[routeB] ?? 0)) / 2, ((routeRoads.nodeZ[routeA] ?? 0) + (routeRoads.nodeZ[routeB] ?? 0)) / 2) : 1;
    routeLayer.show(linesNow, routesScale, tripsNow?.status === "done" ? `${tripsNow.segment}:${tripsNow.period}:${tripsNow.tick}:${routesRoads}:${linesNow.length}` : "");
    document.body.dataset["trafficRoutes"] = String(linesNow.length);
    const mark = bottleneckMark();
    bottleneckLayer.show(mark.lines, mark.at ? scaleAt(mark.at.x, mark.at.z) : 1, mark.key);
    // The segments marked, for tests.
    document.body.dataset["bottleneckMarked"] = mark.key.split(":")[0] ?? "";
    // And while the transit overlay is on, the line or the stop under the pointer (M6-17).
    const transitNow = transitUnder(pointerNow);
    const ribbonNow = transitNow && "ribbon" in transitNow ? transitNow.ribbon : null;
    const discNow = transitNow && "stop" in transitNow ? transitNow.stop : -1;
    const lineNames = mirror.state?.lines;
    setTransitHover(
      ribbonNow && lineNames && pointerNow
        ? { x: pointerNow.x, y: pointerNow.y, line: ribbonNow.line, name: lineNames.names[ribbonNow.line] ?? "", colour: lineNames.colour[ribbonNow.line] ?? 0, hop: ribbonNow.hop, perHour: ribbonNow.perHour, period: useUi.getState().trafficPeriod }
        : null,
    );
    // And while the cycling overlay is on, the zone and the road under it (M6-16).
    const cyclingNow = cyclingUnder(cursor);
    setCyclingHover(cyclingNow && pointerNow ? { x: pointerNow.x, y: pointerNow.y, ...cyclingNow } : null);
    const under = land || budgetNow || trafficSeg >= 0 || transitNow || cyclingNow ? null : buildingUnder(cursor);
    const takes = planTakesNow();
    const taken = under ? takes.by.get(under.id) : undefined;
    const plansNow = mirror.state?.plans;
    const planTake = taken && plansNow ? { name: taken.plan < 0 ? "Roundabout" : planName(plansNow, taken.plan), compensation: taken.compensation } : null;
    // The planned item under the pointer (#513), with no tool on or a road tool that shows nothing of its own there,
    // and no overlay's readout. A building's readout wins over a planned road across its lot, but not over its own removal.
    const toolNow = useUi.getState().tool;
    const toolSpeaks =
      toolNow === "road"
        ? live !== null || offsetCells(snap && !routeTool.active() ? snap : null) !== null || useUi.getState().roadLevel !== "ground"
        : toolNow === "grid"
          ? gridNow !== null
          : toolNow === "upgrade"
            ? editNow !== null
            : toolNow === "bulldoze"
              ? razeNow !== null
              : toolNow !== null;
    const planItem = toolSpeaks || land || budgetNow || trafficSeg >= 0 || transitNow || cyclingNow || !pointerNow ? null : planItemReadoutUnder(cursor);
    const removesUnder = planItem?.kind === "removeBuilding" && under !== null && plansNow?.itemRef[planItem.item * ITEM_REF] === under.id;
    const planShown = planItem && (under === null || removesUnder) ? planItem : null;
    setPlanItemHover(planShown && pointerNow ? { x: pointerNow.x, y: pointerNow.y, readout: planShown } : null);
    document.body.dataset["planItemHover"] = planShown ? String(planShown.item) : "";
    // A bus stop's readout wins over all of them where its sign or shelter is under the pointer (M6-05).
    const stopOver = discNow >= 0 ? discNow : land || budgetNow || trafficSeg >= 0 || planShown || ribbonNow || cyclingNow ? -1 : stopUnder(pointerNow);
    const stopSeg = stopOver >= 0 ? (mirror.state?.stops.seg[stopOver] ?? -1) : -1;
    const stopOverRoad = stopRoad(stopSeg);
    const stopUse = stopOverRoad && mirror.state ? transitUse.stop(mirror.state, stopOver) : null;
    setStopHover(
      stopOverRoad && pointerNow
        ? {
            x: pointerNow.x,
            y: pointerNow.y,
            stop: stopOver,
            segment: stopSeg,
            road: stopOverRoad,
            station: stationReadout(stopOver),
            lines: mirror.state ? linesAt(mirror.state.lines, [stopOver]) : [],
            day: stopUse ? { on: sumOf(stopUse.on), off: sumOf(stopUse.off), change: sumOf(stopUse.change) } : null,
          }
        : null,
    );
    document.body.dataset["stopHover"] = stopOverRoad ? String(stopOver) : "";
    const stops = mirror.state?.stops;
    const stationSpot = stationNow?.stop && stationNow.refusal === null ? { ...stationNow.stop, station: true } : null;
    const servedFrom = stopOverRoad && stops ? areaPoint(stops as StopState, stopOver) : stopNow && stopLook === "ok" ? stopNow.spot : stationSpot;
    stopAreaLayer.show(allStops, stopTool.active() || stationTool.active() ? `${stopsVersion}` : "", servedFrom);
    const underShown = planShown || stopOverRoad ? null : under;
    setBuildingHover(underShown && pointerNow ? { x: pointerNow.x, y: pointerNow.y, building: underShown, occupants: occupantsOf(underShown), ground: hoverGround, stage: hoverStage, plan: planTake } : null);
    document.body.dataset["buildingHover"] = underShown ? String(underShown.id) : "";
    document.body.dataset["buildingsToClear"] = String((liveClears?.clears?.ids.length ?? 0) + (gridClearsNow?.clears?.ids.length ?? 0) + (upgradeClearsNow?.clears?.ids.length ?? 0));
    buildingMarks.show(
      () => ({
        clear: lotsOf([...(liveClears?.clears?.ids ?? []), ...(gridClearsNow?.clears?.ids ?? []), ...(upgradeClearsNow?.clears?.ids ?? []), ...takes.ids]),
        pending: [...sent.flatMap(lotsWhenSent), ...stopPads(razePending.filter((p) => !p.plan).flatMap((p) => p.preview.stops))],
        // A bus station under the pointer is marked as the building it is.
        hover: stopOverRoad && !(under?.station ?? false) ? null : (under?.corners ?? null),
        bulldoze: [...lotsOf(razeShown?.buildings ?? []), ...stopPads(razeShown?.stops ?? [])],
      }),
      `${previewId(liveClears)},${previewId(gridClearsNow)},${previewId(upgradeClearsNow)}|${sent.map(previewId).join(",")}|${stopOverRoad && !(under?.station ?? false) ? "-" : (under?.id ?? "-")}|${previewId(razeShown)}|${worldVersion}|${takes.ids.join(",")}`,
    );
    // The debug route tool's route, under nothing else the tools draw.
    const route = useUi.getState().routeResult;
    if (net && route?.ok) shapes.unshift(...routeShapes(net, route.route));
    // The debug block overlay's outlines, under the route.
    const shownBlocks = useUi.getState().blocks;
    if (net && shownBlocks) shapes.unshift(...blockOutlines(net, shownBlocks));
    setBlockLabels(net && shownBlocks ? blockLabels(net, shownBlocks) : []);
    previews.show(shapes);
    planLayer.show(drawnOutlines());
    document.body.dataset["planDashes"] = String(planLayer.dashes());
    // With the pointer over a junction's card there is no point on the ground, but its ring still shows.
    const scale = cursor ? metresPerPixel(cursor) : junctionOffer ? scaleAt(junctionOffer.x, junctionOffer.z) : 1;
    const ui = useUi.getState();
    const shown = snap && !routeTool.active() ? snapMarks(snap, gridTool.active() ? gridTool.anchor() : roadTool.anchor(), scale) : [];
    if (gridPayload) shown.push(...gridMarks(gridPayload, gridNow?.cuts ?? []));
    const gridSide = gridTool.side();
    if (gridSide) shown.push(...gridSideMarks(gridSide.origin, gridSide.end));
    // The route tool's points, as rings.
    for (const point of [ui.routeFrom, ui.routeTo]) if (point) shown.push({ shape: "ring", x: point.x, z: point.z, look: "node" });
    // Before a curve's control point is set, a line from the start shows the direction it will leave in.
    if (snap && ui.roadMode === "curved" && ui.roadStart && !ui.roadControl && snap.kind !== "tangent") {
      shown.push({ shape: "line", ax: ui.roadStart.x, az: ui.roadStart.z, bx: snap.x, bz: snap.z, look: "angle" });
    }
    // Once it is set, lines from the start to the control point and on to the cursor show the curve's frame.
    if (snap && ui.roadStart && ui.roadControl) {
      const c = ui.roadControl;
      shown.push({ shape: "line", ax: ui.roadStart.x, az: ui.roadStart.z, bx: c.x, bz: c.z, look: "angle" });
      shown.push({ shape: "line", ax: c.x, az: c.z, bx: snap.x, bz: snap.z, look: "angle" });
    }
    // The interchange draft's handles, which a drag moves along their roads.
    for (const h of interchangeHandles) shown.push({ shape: "ring", x: h.x, z: h.z, look: "node" });
    if (junctionOffer) shown.push({ shape: "ring", x: junctionOffer.x, z: junctionOffer.z, look: "node" });
    if (junctionHover && junctionHover.node !== junctionOffer?.node) shown.push({ shape: "ring", x: junctionHover.x, z: junctionHover.z, look: "node" });
    if (roundaboutHandle) shown.push({ shape: "ring", x: roundaboutHandle.x, z: roundaboutHandle.z, look: "node" });
    marks.show(shown, scale);
    // The outside connections, marked at every zoom.
    const state = mirror.state;
    const connections = state ? connectionMarks(state.roads, state.connections, scaleAt) : [];
    connectionLayer.show(connections, connections.map((m) => scaleAt(m.edgeX, m.edgeZ)));
    document.body.dataset["connectionMarks"] = String(connections.length);
    const pointer = controls.pointer();
    // Before the first click there is no road to read out, but a parallel offset still shows its gap.
    const shownSnap = snap && !routeTool.active() ? snap : null;
    // Off the ground, the height shows before the first click too (M5-08).
    const drawLevel = ui.tool === "road" ? ui.roadLevel : "ground";
    setRoadHover(
      pointer && (live || offsetCells(shownSnap) !== null || drawLevel !== "ground") ? { x: pointer.x, y: pointer.y, preview: live, snap: shownSnap, level: drawLevel } : null,
    );
    setViewReadout({
      camPosition: `${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)} m`,
      camHeight: `${rig.heightAboveGround().toFixed(0)} m`,
      zoomBand: band,
      cursor: cursor ? metres(cursor) : "-",
      zoneModes: ui.debugOpen && cursor && mirror.state ? zoneModesText(mirror.state.traffic.modeTrips, cursor.x, cursor.z) : "-",
    });
  });
  return hooks;
}

/** What a terrain check reports. */
interface TerrainCheck {
  heightsHash: string;
  terrainHash: string;
  buildableShare: number;
  attempts: number;
  ms: number;
}

/**
 * Generates terrain for `seed` in this browser and hashes it, so Playwright
 * can compare the result with the hashes Node produces.
 */
function terrainCheck(seed: number): TerrainCheck {
  const start = performance.now();
  const terrain = generateTerrain(seed);
  const ms = performance.now() - start;
  const bytes = new Uint8Array(terrain.heights.buffer, terrain.heights.byteOffset, terrain.heights.byteLength);
  return {
    heightsHash: fnv1a64(bytes),
    terrainHash: hashTerrain(terrain),
    buildableShare: terrain.buildableShare,
    attempts: terrain.attempts,
    ms,
  };
}

/**
 * Replays a command log from `seed` to `untilTick` in this browser's main
 * thread and hashes the result, so Playwright can check a replay fixture
 * gives the same hash here as in Node.
 */
function replayCheck(
  seed: number,
  log: LogEntry[],
  untilTick: number,
  heldDemand: number | null = null,
  treasury: number | null = null,
  credited = false,
): { hash: string; logLength: number } {
  // A fixture recorded with every bar held (M3-07) replays with them held the same way.
  const release = heldDemand === null ? null : holdDemandBars(heldDemand);
  try {
    // And one recorded on a funded city (M4-03) replays onto one funded the same way.
    const start = createState(seed);
    if (treasury !== null) fundCity(start, treasury);
    // And one recorded with every milestone credited (M4-12) onto one credited the same way.
    if (credited) creditMilestones(start);
    const state = replayFrom(start, log, untilTick);
    return { hash: hashState(state), logLength: state.log.length };
  } finally {
    release?.();
  }
}

/**
 * Where a new city from `seed` puts its outside connections, worked out in
 * this browser's main thread, so Playwright can compare them with the
 * places Node gives.
 */
function connectionsCheck(seed: number): { x: number; z: number; innerX: number; innerZ: number }[] {
  const { roads, connections } = createState(seed);
  return Array.from(connections, (edge) => {
    const inner = connectionEnd(roads, edge);
    return { x: roads.nodeX[edge] ?? NaN, z: roads.nodeZ[edge] ?? NaN, innerX: roads.nodeX[inner] ?? NaN, innerZ: roads.nodeZ[inner] ?? NaN };
  });
}

/**
 * Resolves with `tick` once the mirror is at it. The delta an `advance` made
 * is normally in the copy already; if the copy had fallen out of step, it
 * waits for the snapshot that puts it back.
 */
function untilMirrorAt(tick: number): Promise<number> {
  if ((mirror.state?.tick ?? -1) >= tick) return Promise.resolve(tick);
  return new Promise((resolve) => {
    const stop = mirror.subscribe(() => {
      if ((mirror.state?.tick ?? -1) < tick) return;
      stop();
      resolve(tick);
    });
  });
}

/** The cars on screen for tests: what the controller reports and each car's trip, place and progress. */
interface CarsState extends CarsReport {
  cars: { id: number; pop: number; size: number; trip: number; home: number; place: number; origin: number; destination: number; period: number; x: number; y: number; z: number; seg: number; seconds: number; duration: number; length: number; endX: number; endZ: number; leader: number; rate: number; stoppedAt: number; cruise: CarCruise[]; stretches: readonly Stretch[]; cut: number; model: number; truck: TruckTrip | null; startX: number; startZ: number; heading: number }[];
}

/** For tests (M5 review, #652): the fastest a car's path goes along one segment, one way, in real metres a second. */
interface CarCruise {
  seg: number;
  /** True from the segment's node A toward node B. */
  forward: boolean;
  speed: number;
}

/** The top speed of `path` on each segment and way it drives, from its points. */
function cruiseOf(path: CarPath): CarCruise[] {
  const net = mirror.state?.roads;
  const out = new Map<string, CarCruise>();
  if (!net) return [];
  for (let i = 1; i < path.x.length; i++) {
    const seg = path.seg[i] ?? -1;
    const dt = (path.time[i] ?? 0) - (path.time[i - 1] ?? 0);
    if (seg < 0 || dt <= 0) continue;
    const a = net.segA[seg] ?? 0;
    const b = net.segB[seg] ?? 0;
    const along = ((path.x[i] ?? 0) - (path.x[i - 1] ?? 0)) * ((net.nodeX[b] ?? 0) - (net.nodeX[a] ?? 0)) + ((path.z[i] ?? 0) - (path.z[i - 1] ?? 0)) * ((net.nodeZ[b] ?? 0) - (net.nodeZ[a] ?? 0));
    const forward = along >= 0;
    const speed = ((path.dist[i] ?? 0) - (path.dist[i - 1] ?? 0)) / dt;
    const key = `${seg}:${forward}`;
    const was = out.get(key);
    if (!was || speed > was.speed) out.set(key, { seg, forward, speed });
  }
  return [...out.values()];
}

/** The buses for tests (M6-14): those near the point looked at, and how many were drawn as buses and as bars. */
interface BusesState extends BusesReport {
  drawn: { buses: number; bars: number };
  buses: readonly Bus[];
}

/** The people on foot for tests (M6-15): who is on screen, what they stand for and where they are, and how many the last frame drew. */
interface WalkersState extends WalkersReport {
  drawn: number;
  walkers: { id: number; pop: number; size: number; trip: number; home: number; place: number; part: number; stop: number; board: number; leave: number; stage: string; leg: number; legs: number; bus: number; rides: number; x: number; y: number; z: number; seg: number; heading: number; length: number; done: number; crossings: number }[];
}
function walkersState(): WalkersState {
  return {
    ...walkers.report(),
    drawn: drawnWalkers(),
    walkers: walkers.walkers().map(({ id, pop, size, trip, home, place, part, stop, board, leave, stage, leg, legs, bus, rides, at, path, seconds }) => ({ id, pop, size, trip, home, place, part, stop, board, leave, stage, leg, legs, bus, rides: rides.length, x: at.x, y: at.y, z: at.z, seg: at.seg, heading: at.heading, length: path.length, done: distanceAt(path, seconds), crossings: path.crossings.length })),
  };
}

function carsState(): CarsState {
  return {
    ...trafficCars.report(),
    cars: trafficCars.cars().map((c) => ({
      id: c.id,
      pop: c.pop,
      size: c.size,
      trip: c.trip,
      home: c.home,
      place: c.place,
      origin: c.origin,
      destination: c.destination,
      period: c.period,
      x: c.at.x,
      y: c.at.y,
      z: c.at.z,
      seg: c.at.seg,
      seconds: c.seconds,
      duration: c.path.duration,
      length: c.path.length,
      endX: c.path.x[c.path.x.length - 1] ?? 0,
      endZ: c.path.z[c.path.z.length - 1] ?? 0,
      leader: c.leader,
      rate: c.rate,
      stoppedAt: c.stoppedAt,
      cruise: cruiseOf(c.path),
      stretches: c.stretches,
      cut: c.cut,
      model: c.model,
      truck: c.truck ?? null,
      startX: c.path.x[0] ?? 0,
      startZ: c.path.z[0] ?? 0,
      heading: c.at.heading,
    })),
  };
}

// For Playwright and the console. It only reads the mirror and sends
// commands, the same as the UI does.
declare global {
  interface Window {
    cityCouncil: {
      mirror: SimMirror;
      sendCommand: typeof sendCommand;
      saves: SaveClient;
      saveNow: typeof saveNow;
      downloadCity: typeof downloadCity;
      persistence: () => PersistenceResult | null;
      terrainCheck: typeof terrainCheck;
      replayCheck: typeof replayCheck;
      connectionsCheck: typeof connectionsCheck;
      view: Promise<View>;
      camera: Promise<CameraHooks>;
      renderStatus: () => RenderStatus | null;
      /** The GPU timer's averages, or why it is off (gpu-timer.ts); null before the view is up. */
      gpuTime: () => GpuTimeReport | null;
      /** When each stage of the loading screen began and when it came down, by `performance.now()` (issue #327). */
      loading: () => { stages: LoadStageTime[]; doneAt: number | null };
      /** The steps of reading a saved city before the loading screen's stages, by `performance.now()` (#450). */
      readSteps: () => { step: string; at: number }[];
      /** Stops the worker's clock stepping the sim. Commands then wait for `advance`. */
      holdClock: () => Promise<number>;
      /** Runs that many steps and resolves with the tick once their delta is in `mirror`. */
      advance: (steps: number) => Promise<number>;
      /** Hands stepping back to the worker's clock. */
      releaseClock: () => Promise<number>;
      /** Keeps the job worker's outputs back, as if it were slow, so a step on a land tick waits (M5-11). */
      holdJobs: () => Promise<number>;
      /** Hands the job worker's outputs over again. */
      releaseJobs: () => Promise<number>;
      /** The worker's tick and the real ms its clock has paced the sim for, read together in the worker (#775). */
      simPace: () => Promise<{ tick: number; pacedMs: number }>;
      /** The cars on screen and what they stand for (M5-19). Read only. */
      cars: () => CarsState;
      /** The buses near the point looked at and those drawn (M6-14). Read only. */
      buses: () => BusesState;
      /** The people on the sidewalks and what they stand for (M6-15). Read only. */
      walkers: () => WalkersState;
      /**
       * Stands the motion clock still, at `at` seconds if given (M5.5-01): the cars stand, and once a view has
       * filled from its answer no car comes or goes. The view is still asked about and filled.
       */
      freezeClock: (at?: number) => void;
      /** Lets frames move the motion clock again. Under the test switch's cheap frames it stays frozen. */
      freeClock: () => void;
      /** The motion clock's seconds and whether it stands. */
      motionClock: () => { seconds: number; frozen: boolean } | null;
      /** Moves the motion clock and the cars on by `seconds` in fixed steps, as frames would, even while it stands; the cars drive only while the game runs. */
      driveCars: (seconds: number) => void;
      /** Takes every car off and starts their picks again from the seed, so the next view fills as it would on a city just opened. */
      resetCars: () => void;
      /** The cues the sound engine was asked to play, oldest first, and what became of each (issue M3-02). */
      sound: {
        cues: () => CueRecord[];
        clear: () => void;
        unlocked: () => boolean;
        /** What the wind and construction layers are doing (issue M3-19). */
        ambience: () => AmbienceReport;
        /** The audio thread's cost of every held layer playing, rendered offline (M5-20). */
        layersCost: (seconds?: number) => Promise<LayersCost>;
        /** Makes the traffic's loops now, which play otherwise makes a couple of milliseconds a frame (#620), so a test does not wait on the frame rate. True once made. */
        makeTrafficLoops: () => boolean;
      };
    };
  }
}
window.cityCouncil = {
  mirror,
  sendCommand,
  saves,
  saveNow,
  downloadCity,
  persistence: () => persistence,
  terrainCheck,
  replayCheck,
  connectionsCheck,
  view: viewReady,
  camera: cameraReady,
  renderStatus: () => status,
  gpuTime: () => shownView?.gpuTime() ?? null,
  loading: () => loading.report(),
  readSteps: () => readSteps.slice(),
  holdClock: () => simClock.hold(),
  advance: (steps) => simClock.advance(steps).then((tick) => untilMirrorAt(tick)),
  releaseClock: () => simClock.release(),
  holdJobs: () => simClock.holdJobs(),
  releaseJobs: () => simClock.releaseJobs(),
  simPace: () => simClock.pace(),
  sound: { cues: () => sound.requests(), clear: () => sound.clearRequests(), unlocked: () => sound.unlocked, ambience: () => ambience.report(), layersCost: (seconds) => layersCost(seconds), makeTrafficLoops: () => makeTrafficLoops(Infinity) !== null },
  cars: carsState,
  buses: () => ({ ...buses.report(), drawn: drawnBuses(), buses: buses.buses() }),
  walkers: walkersState,
  freezeClock: (at) => motionClock?.freeze(at),
  freeClock: () => motionClock?.free(),
  motionClock: () => (motionClock ? { seconds: motionClock.now(), frozen: motionClock.frozen() } : null),
  driveCars,
  resetCars: () => {
    trafficCars.reset();
    walkers.reset();
  },
};
