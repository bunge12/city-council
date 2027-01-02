// UI state, in Zustand. Only what the page itself owns lives here: which
// panels are open, notes to the player and readouts from the renderer. Sim
// state is never copied in. Components read it from the SimMirror through
// `useSim` (hooks.ts) and change it only by sending commands.

import { emptyDraft, type BuilderDraft } from "./road-builder";
import { create } from "zustand";
import type { AreaBudget, BikeLane, BuildingGround, BuildingInfo, JunctionDelay, LandValue, SegmentTrips, TripQueryRefusal } from "@city-council/sim";
import type { StatRange } from "./stat-series";
import { DEFAULT_PRESET, type Backend } from "../render/config";
import type { Occupants, Stage } from "./BuildingReadout";
import type { Preset, PresetSource } from "../render/presets";
import { DEFAULT_SOUND } from "../sound/config";
import type { SoundSettings } from "../sound/settings";
import { INITIAL_BLOCK_OVERLAY, type BlockOverlayState } from "../tools/block-overlay";
import { INITIAL_BULLDOZE_TOOL, type BulldozePreview, type BulldozeToolState } from "../tools/bulldoze-tool";
import { INITIAL_EDIT_TOOL, type EditPreview, type EditToolState } from "../tools/edit-tool";
import { INITIAL_GRID_TOOL, type GridToolState } from "../tools/grid-tool";
import { INITIAL_INTERCHANGE_TOOL, type InterchangeHover, type InterchangeToolState } from "../tools/interchange-tool";
import { INITIAL_ROUNDABOUT_TOOL, type RoundaboutHover, type RoundaboutToolState } from "../tools/roundabout-tool";
import { INITIAL_JUNCTION_TOOL, type JunctionHover, type JunctionOffer, type JunctionToolState } from "../tools/junction-tool";
import { INITIAL_LANDMARK_TOOL, type LandmarkPreview, type LandmarkToolState } from "../tools/landmark-tool";
import { INITIAL_STATION_TOOL, type StationPreview, type StationToolState } from "../tools/station-tool";
import { INITIAL_STOP_TOOL, type StopPreview, type StopToolState } from "../tools/stop-tool";
import { INITIAL_LINE_TOOL, type LinePreview, type LineToolState } from "../tools/line-tool";
import { INITIAL_PLAN_MODE, type PlanModeState } from "../tools/plan-mode";
import { INITIAL_ROAD_TOOL, type RoadPreview, type RoadToolState } from "../tools/road-tool";
import { INITIAL_ROUTE_TOOL, type RouteToolState } from "../tools/route-tool";
import type { Snap } from "../tools/snap";
import { INITIAL_ZONE_TOOL, type ZonePreview, type ZoneToolState } from "../tools/zone-tool";
import { toggledOverlay, type OverlayEntry, type OverlayId } from "./overlays";
import { DEFAULT_PERIOD, isPeriod } from "../render/traffic-colours";
import type { PlanItemReadout } from "./plan-lines";
import type { TrafficWay } from "../protocol/traffic-load";
import type { Bottleneck } from "../protocol/bottlenecks";
import { columnOrder, stacked, stackedForOverlay, stackedForTool, type PanelId, type WindowId } from "./windows";

export interface UiState extends RoadToolState, GridToolState, EditToolState, BulldozeToolState, RouteToolState, BlockOverlayState, ZoneToolState, LandmarkToolState, StationToolState, StopToolState, LineToolState, InterchangeToolState, RoundaboutToolState, JunctionToolState, PlanModeState {
  debugOpen: boolean;
  logOpen: boolean;
  menuOpen: boolean;
  /** The settings menu under the top bar's Settings button (issue #332). */
  settingsOpen: boolean;
  /** The windows open, oldest first, so Escape closes the newest (windows.ts). */
  windows: readonly WindowId[];
  /** The statistics panel (issue M3-16), the series on its graph and the game years the graph covers. */
  statsOpen: boolean;
  statsSeries: string;
  statsRange: StatRange;
  /** The trade panel (M5.7-17). */
  tradeOpen: boolean;
  /** The bus line panel (M6-06), and the line opened in it, which the map draws while the panel is open. */
  linesOpen: boolean;
  lineSelected: number | null;
  /** The budget panel (issue M4-15). */
  budgetOpen: boolean;
  /** The road builder (M5.6-07), and the row and name the player is filling in. Closing the panel drops both. */
  builderOpen: boolean;
  builderDraft: BuilderDraft;
  builderName: string;
  /** The sim's answer to the last command the page sent, such as "NoOp: ok". */
  lastCommand: string | null;
  /** Notes about city files and switching cities. Null when there is none. */
  fileNote: string | null;
  fileProblem: string | null;
  /** Shown when the browser will not promise to keep saved cities. */
  storageNote: string | null;
  /** The page has drawn the city and the loading screen is down. */
  pageReady: boolean;
  /** A city switch or import is under way; the page reloads when it lands. */
  busy: boolean;
  /** Why the sim refused the last undo, until the next one is sent. */
  undoNote: string | null;
  /**
   * The milestones the notice is telling the player about, by index in
   * `MILESTONES`, lowest first, and the copy's tick when it opened: those
   * reached in play on the latest update that brought any (M4-14). Null
   * once closed.
   */
  milestoneNotice: { milestones: readonly number[]; tick: number } | null;
  /** The overlay on the map, one at a time (issue M3-18): zoning while the zone tool is on, one from `OVERLAYS`, or none. */
  overlay: OverlayId | null;
  /**
   * The underground view (M5-09): what is under the ground drawn and the
   * buildings hidden. The page's alone: it changes nothing in the sim and
   * is not in a city file. Overlays and tools work with it on or off.
   */
  underground: boolean;
  /** The list of overlays under the Info views button (#669), open or shut. The page's alone. */
  infoOpen: boolean;
  /**
   * The period the traffic overlay and the traffic colour on the roads show
   * (issue #482), by its index in `PERIODS`: the morning peak until the
   * player picks another. The viewer's own, never sent to the sim.
   */
  trafficPeriod: number;
  /** The road segment whose traffic panel is open (issue #482), or null. */
  trafficSegment: number | null;
  /** The bus stop whose panel is open, from a click on it on the transit overlay (M6-17), or null. */
  transitStop: number | null;
}

export const useUi = create<UiState>(() => ({
  debugOpen: false,
  logOpen: false,
  menuOpen: false,
  settingsOpen: false,
  windows: [],
  statsOpen: false,
  statsSeries: "population",
  statsRange: 10,
  tradeOpen: false,
  linesOpen: false,
  lineSelected: null,
  budgetOpen: false,
  builderOpen: false,
  builderDraft: emptyDraft(),
  builderName: "",
  lastCommand: null,
  fileNote: null,
  fileProblem: null,
  storageNote: null,
  pageReady: false,
  busy: false,
  undoNote: null,
  milestoneNotice: null,
  overlay: null,
  underground: false,
  infoOpen: false,
  trafficPeriod: DEFAULT_PERIOD,
  trafficSegment: null,
  transitStop: null,
  ...INITIAL_ROAD_TOOL,
  ...INITIAL_GRID_TOOL,
  ...INITIAL_EDIT_TOOL,
  ...INITIAL_BULLDOZE_TOOL,
  ...INITIAL_ROUTE_TOOL,
  ...INITIAL_BLOCK_OVERLAY,
  ...INITIAL_ZONE_TOOL,
  ...INITIAL_LANDMARK_TOOL,
  ...INITIAL_STATION_TOOL,
  ...INITIAL_STOP_TOOL,
  ...INITIAL_LINE_TOOL,
  ...INITIAL_INTERCHANGE_TOOL,
  ...INITIAL_ROUNDABOUT_TOOL,
  ...INITIAL_JUNCTION_TOOL,
  ...INITIAL_PLAN_MODE,
}));

/** Which flag in the store says each panel is open. */
const OPEN_FLAG = {
  settings: "settingsOpen",
  city: "menuOpen",
  stats: "statsOpen",
  trade: "tradeOpen",
  lines: "linesOpen",
  budget: "budgetOpen",
  builder: "builderOpen",
  log: "logOpen",
  debug: "debugOpen",
} as const satisfies Record<PanelId, keyof UiState>;

/** Opens or closes panel `id`, keeping the order Escape closes them in. Closing the road builder, whichever way, drops the unsaved type in it. */
export function setPanel(id: PanelId, open: boolean): void {
  const dropped = id === "builder" && !open ? { builderDraft: emptyDraft(), builderName: "" } : {};
  useUi.setState((s) => (s[OPEN_FLAG[id]] === open ? {} : { [OPEN_FLAG[id]]: open, windows: stacked(s.windows, id, open), ...dropped }));
}

export function togglePanel(id: PanelId): void {
  setPanel(id, !useUi.getState()[OPEN_FLAG[id]]);
}

/** Panel `id`'s place in the column under the top bar's buttons, as a CSS `order` (windows.ts). */
export function usePanelOrder(id: PanelId): number {
  return useUi((s) => columnOrder(s.windows, id));
}

export const toggleDebug = (): void => togglePanel("debug");
export const toggleLog = (): void => togglePanel("log");
export const toggleMenu = (): void => togglePanel("city");
export const toggleStats = (): void => togglePanel("stats");
export const toggleBudget = (): void => togglePanel("budget");
export const toggleTrade = (): void => togglePanel("trade");
export const toggleLines = (): void => togglePanel("lines");
/** Opens line `id` in the bus line panel, or none. */
export const selectLine = (id: number | null): void => useUi.setState({ lineSelected: id });
export const toggleBuilder = (): void => togglePanel("builder");
/** Replaces the road builder's draft. */
export const setBuilderDraft = (draft: BuilderDraft): void => useUi.setState({ builderDraft: draft });
/** Replaces the name typed for the road builder's new type. */
export const setBuilderName = (name: string): void => useUi.setState({ builderName: name });
export const toggleSettings = (): void => togglePanel("settings");

/** Puts away the overlay the player turned on, as its key would (overlays.ts, `toggledOverlay`). */
export function closeOverlay(): void {
  useUi.setState((s) => (s.overlay === null || s.overlay === "zoning" ? {} : { overlay: toggledOverlay(s.overlay, s.overlay, s.tool) }));
}

/** Turns the underground view on or off (M5-09). */
export function toggleUnderground(): void {
  useUi.setState((s) => ({ underground: !s.underground }));
}

/** Opens or shuts the list of overlays under the Info views button (#669). */
export function toggleInfoViews(): void {
  useUi.setState((s) => ({ infoOpen: !s.infoOpen, windows: stacked(s.windows, "info", !s.infoOpen) }));
}

/** Shuts the list of overlays (#669). */
export function closeInfoViews(): void {
  useUi.setState((s) => (s.infoOpen ? { infoOpen: false, windows: stacked(s.windows, "info", false) } : {}));
}

/** Turns overlay `id` on, putting away the one showing, or off again (overlays.ts, `toggledOverlay`). */
export function toggleOverlay(id: OverlayEntry["id"]): void {
  useUi.setState((s) => ({ overlay: toggledOverlay(s.overlay, id, s.tool) }));
}

/** Shows period `period` on the traffic overlay (issue #482). Anything but a period's index changes nothing. */
export function setTrafficPeriod(period: number): void {
  if (!isPeriod(period)) return;
  useUi.setState((s) => (s.trafficPeriod === period ? {} : { trafficPeriod: period }));
}

/** Opens the traffic panel on road segment `segment`, or closes it with null (issue #482). */
export function setTrafficSegment(segment: number | null): void {
  useUi.setState((s) => (s.trafficSegment === segment ? {} : { trafficSegment: segment }));
}

/** Opens the panel of bus stop `stop`, or closes it with null (M6-17). */
export function setTransitStop(stop: number | null): void {
  useUi.setState((s) => (s.transitStop === stop ? {} : { transitStop: stop }));
}

// The traffic panel goes with the overlay it was opened from.
useUi.subscribe((s, prev) => {
  if (s.overlay !== prev.overlay && s.overlay !== "traffic" && s.trafficSegment !== null) useUi.setState({ trafficSegment: null });
});

// So does the stop's panel.
useUi.subscribe((s, prev) => {
  if (s.overlay !== prev.overlay && s.overlay !== "transit" && s.transitStop !== null) useUi.setState({ transitStop: null });
});

// A tool and its menu is a window too: picking one puts it on top.
useUi.subscribe((s, prev) => {
  if (s.tool === prev.tool) return;
  const windows = stackedForTool(s.windows, s.tool, prev.tool);
  if (windows !== s.windows) useUi.setState({ windows });
});

// A line being drawn goes with its tool, however the tool was left.
useUi.subscribe((s, prev) => {
  if (prev.tool !== "line" || s.tool === "line") return;
  if (s.lineDraft !== null || s.linePlacing.length > 0 || s.lineNote !== null) useUi.setState({ lineDraft: null, linePlacing: [], lineNote: null });
});

/** Puts the tool on top of the windows, so Escape reaches it before a panel opened after it: a line just started is what Escape drops (M6-06). */
export function raiseTool(): void {
  useUi.setState((s) => (s.tool === null || s.windows.at(-1) === "tool" ? {} : { windows: stacked(s.windows, "tool", true) }));
}

// So is an overlay the player turned on, however it came on or went away.
useUi.subscribe((s, prev) => {
  if (s.overlay === prev.overlay) return;
  const windows = stackedForOverlay(s.windows, s.overlay, prev.overlay);
  if (windows !== s.windows) useUi.setState({ windows });
});

/** Puts series `id` on the statistics panel's graph. */
export function setStatsSeries(id: string): void {
  useUi.setState({ statsSeries: id });
}

export function setStatsRange(range: StatRange): void {
  useUi.setState({ statsRange: range });
}

/** What the renderer and camera report, as text, for the debug panel. */
export interface ViewReadout {
  backend: string;
  frame: string;
  draws: string;
  /** The GPU timer's line (gpu-timer.ts). */
  gpuTime: string;
  camPosition: string;
  camHeight: string;
  zoomBand: string;
  cursor: string;
  /** The trips out of the traffic zone under the cursor by mode, for tuning (M6-19). Worked out only while the panel is open. */
  zoneModes: string;
  pick: string;
  /** Road meshes drawn, and how many chunks the last road change rebuilt. */
  roads: string;
  roadRebuilds: string;
  /** Zoning cells drawn, and how many chunks the last cell change rebuilt. */
  cells: string;
  cellRebuilds: string;
  /** Buildings drawn, and what the last change of buildings wrote. */
  buildings: string;
  buildingUpdates: string;
  /** What each level of detail drew in the last frame: buildings and meshes, each mesh one draw call (issue M2-13). */
  buildingForms: string;
}

export const useViewReadout = create<ViewReadout>(() => ({
  backend: "starting",
  frame: "-",
  draws: "-",
  gpuTime: "-",
  camPosition: "-",
  camHeight: "-",
  zoomBand: "-",
  cursor: "-",
  zoneModes: "-",
  pick: "none",
  roads: "-",
  roadRebuilds: "-",
  cells: "-",
  cellRebuilds: "-",
  buildings: "-",
  buildingUpdates: "-",
  buildingForms: "-",
}));

/**
 * Updates readouts that changed. Called every frame, so it skips the store
 * when nothing did.
 */
export function setViewReadout(next: Partial<ViewReadout>): void {
  const current = useViewReadout.getState();
  for (const key of Object.keys(next) as (keyof ViewReadout)[]) {
    if (next[key] !== current[key]) {
      useViewReadout.setState(next);
      return;
    }
  }
}

/**
 * What the road tool shows next to the cursor: the pointer in CSS pixels
 * over the canvas and the preview there, or null when the tool shows
 * nothing. Updated every frame the pointer or the preview changes, so it is
 * its own store and only the readout re-renders.
 */
export interface RoadHover {
  x: number;
  y: number;
  preview: RoadPreview | null;
  /** Where the cursor snapped, for the angle in the readout. */
  snap?: Snap | null;
  /** The level the road tool draws the end at, a key of the sim's BUILD_LEVELS (M5-08). Left out, the ground. */
  level?: string;
}

/** The camera's bearing, `yaw` in camera/rig.ts, for the compass. */
export const useCameraYaw = create<{ yaw: number }>(() => ({ yaw: 0 }));

export const useRoadHover = create<{ hover: RoadHover | null }>(() => ({ hover: null }));

export function setRoadHover(hover: RoadHover | null): void {
  const current = useRoadHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.preview === hover.preview && current.level === hover.level && sameSnap(current.snap, hover.snap)) return;
  useRoadHover.setState({ hover });
}

function sameSnap(a: Snap | null | undefined, b: Snap | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.kind === b.kind && a.x === b.x && a.z === b.z && a.angle === b.angle && a.square === b.square;
}

/**
 * What the bulldoze or upgrade tool shows next to the cursor: the pointer in
 * CSS pixels over the canvas and the edit under it, or null when it shows
 * nothing. Its own store, like the road readout's.
 */
export interface EditHover {
  x: number;
  y: number;
  preview: EditPreview;
}

export const useEditHover = create<{ hover: EditHover | null }>(() => ({ hover: null }));

export function setEditHover(hover: EditHover | null): void {
  const current = useEditHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.preview === hover.preview) return;
  useEditHover.setState({ hover });
}

/**
 * The bulldozer's price tag (issue 116): where it stands on screen, CSS
 * pixels over the canvas, above the target, and what it says. Null when the
 * tool shows nothing. Its own store, like the readouts beside the cursor.
 */
export interface BulldozeHover {
  x: number;
  y: number;
  preview: BulldozePreview;
}

export const useBulldozeHover = create<{ hover: BulldozeHover | null }>(() => ({ hover: null }));

export function setBulldozeHover(hover: BulldozeHover | null): void {
  const current = useBulldozeHover.getState().hover;
  if (current === hover) return;
  if (current && hover && Math.round(current.x) === Math.round(hover.x) && Math.round(current.y) === Math.round(hover.y) && current.preview === hover.preview) return;
  useBulldozeHover.setState({ hover });
}

/**
 * What the zone tool shows next to the cursor: the pointer in CSS pixels
 * over the canvas and what a click would paint there, or null when it shows
 * nothing. Its own store, like the road readout's.
 */
export interface ZoneHoverReadout {
  x: number;
  y: number;
  preview: ZonePreview;
  /** Why no building type fits on the free ground under the pointer, when the overlay marks it there (issue M2-15). */
  lotNote?: string | null;
}

export const useZoneHover = create<{ hover: ZoneHoverReadout | null }>(() => ({ hover: null }));

export function setZoneHover(hover: ZoneHoverReadout | null): void {
  const current = useZoneHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.preview === hover.preview && current.lotNote === hover.lotNote) return;
  useZoneHover.setState({ hover });
}

/**
 * What the landmark tool would do with the pointer where it is (M4-17): the
 * pointer in CSS pixels over the canvas and the plan. Its own store, like
 * the zone tool's readout.
 */
export interface LandmarkHoverReadout {
  x: number;
  y: number;
  preview: LandmarkPreview;
}

/**
 * What the interchange tool shows by the pointer with no draft open
 * (M5.6-13): the pointer in CSS pixels and the generator's answer there, a
 * draft or why none fits. Its own store, like the landmark readout's.
 */
export interface InterchangeHoverReadout {
  x: number;
  y: number;
  hover: InterchangeHover;
}

export const useInterchangeHover = create<{ hover: InterchangeHoverReadout | null }>(() => ({ hover: null }));

export function setInterchangeHover(hover: InterchangeHoverReadout | null): void {
  const current = useInterchangeHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.hover === hover.hover) return;
  useInterchangeHover.setState({ hover });
}

/** What the roundabout tool shows by the pointer with no draft open (M5.6-16): the ring that fits there, or why none does. */
export interface RoundaboutHoverReadout {
  x: number;
  y: number;
  hover: RoundaboutHover;
}

export const useRoundaboutHover = create<{ hover: RoundaboutHoverReadout | null }>(() => ({ hover: null }));

export function setRoundaboutHover(hover: RoundaboutHoverReadout | null): void {
  const current = useRoundaboutHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.hover === hover.hover) return;
  useRoundaboutHover.setState({ hover });
}

/** What the road signs tool shows by the pointer (M5.7-20): the junction there and what it costs. */
export interface JunctionHoverReadout {
  x: number;
  y: number;
  hover: JunctionHover;
}

export const useJunctionHover = create<{ hover: JunctionHoverReadout | null }>(() => ({ hover: null }));

export function setJunctionHover(hover: JunctionHoverReadout | null): void {
  const current = useJunctionHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.hover === hover.hover) return;
  useJunctionHover.setState({ hover });
}

/** The road signs tool's open card (M6-25): its junction, and where on the page its top left corner goes. */
export interface JunctionCardAt {
  x: number;
  y: number;
  offer: JunctionOffer;
}

export const useJunctionCard = create<{ card: JunctionCardAt | null }>(() => ({ card: null }));

export function setJunctionCard(card: JunctionCardAt | null): void {
  const current = useJunctionCard.getState().card;
  if (current === card) return;
  if (current && card && current.x === card.x && current.y === card.y && current.offer === card.offer) return;
  useJunctionCard.setState({ card });
}

export const useLandmarkHover = create<{ hover: LandmarkHoverReadout | null }>(() => ({ hover: null }));

export function setLandmarkHover(hover: LandmarkHoverReadout | null): void {
  const current = useLandmarkHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.preview === hover.preview) return;
  useLandmarkHover.setState({ hover });
}

/** The road a stop stands on, for its readouts: its type and whether it runs one way. */
export interface StopRoad {
  type: number;
  oneWay: boolean;
}

/** What the bus stop tool would do with the pointer where it is (M6-05): the pointer in CSS pixels, the plan, and the road, or null where none is known. */
export interface StopToolHoverReadout {
  x: number;
  y: number;
  preview: StopPreview;
  road: StopRoad | null;
}

export const useStopToolHover = create<{ hover: StopToolHoverReadout | null }>(() => ({ hover: null }));

export function setStopToolHover(hover: StopToolHoverReadout | null): void {
  const current = useStopToolHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.preview === hover.preview) return;
  useStopToolHover.setState({ hover });
}

/** What the bus line tool shows by the pointer (M6-06): what a click would do there, and the line drawn so far, by the client's own routes. */
export interface LineToolHoverReadout {
  x: number;
  y: number;
  preview: LinePreview | null;
  metres: number;
  /** The first two stops with no road from the one to the other, the stop a click would add among them, or null. */
  broken: readonly [number, number] | null;
}

export const useLineToolHover = create<{ hover: LineToolHoverReadout | null }>(() => ({ hover: null }));

export function setLineToolHover(hover: LineToolHoverReadout | null): void {
  const current = useLineToolHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.metres === hover.metres && current.broken?.join() === hover.broken?.join() && sameLinePreview(current.preview, hover.preview)) return;
  useLineToolHover.setState({ hover });
}

function sameLinePreview(a: LinePreview | null, b: LinePreview | null): boolean {
  if (!a || !b) return a === b;
  return a.does === b.does && a.stop === b.stop && a.place === b.place && a.reason === b.reason;
}

/** A stop of the line drawn, on screen: its place in the line's order, counted from 1. CSS pixels over the canvas. */
export interface LineMark {
  number: number;
  /** Its stop, or below 0 for one being placed. */
  stop: number;
  colour: number;
  x: number;
  y: number;
}

export const useLineMarks = create<{ marks: readonly LineMark[] }>(() => ({ marks: [] }));

export function setLineMarks(marks: readonly LineMark[]): void {
  const current = useLineMarks.getState().marks;
  if (current.length === marks.length && current.every((m, i) => sameLineMark(m, marks[i]))) return;
  useLineMarks.setState({ marks });
}

function sameLineMark(a: LineMark, b: LineMark | undefined): boolean {
  return !!b && a.number === b.number && a.stop === b.stop && a.colour === b.colour && Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y);
}

/** What the bus station tool would do with the pointer where it is (M6-24), or null. */
export interface StationHoverReadout {
  /** CSS pixels from the window's top left. */
  x: number;
  y: number;
  preview: StationPreview;
}

export const useStationHover = create<{ hover: StationHoverReadout | null }>(() => ({ hover: null }));

export function setStationHover(hover: StationHoverReadout | null): void {
  const current = useStationHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.preview === hover.preview) return;
  useStationHover.setState({ hover });
}

/** The bus stop under the pointer while no tool is on (M6-05): its id, the segment it stands on and that road. */
export interface StopHoverReadout {
  x: number;
  y: number;
  stop: number;
  segment: number;
  road: StopRoad;
  /** The bus station it belongs to (M6-24): its kind's id and name, its lot in cells and the most lines it takes, or null at a kerb. */
  station: StationOf | null;
  /** The names of the lines that call at it. */
  lines: readonly string[];
  /** The people using it a day (M6-17), or null where nobody has been counted there. */
  day: { on: number; off: number; change: number } | null;
}

/** A bus station as its readout names it. */
export interface StationOf {
  kind: string;
  name: string;
  width: number;
  depth: number;
  most: number;
}

export const useStopHover = create<{ hover: StopHoverReadout | null }>(() => ({ hover: null }));

export function setStopHover(hover: StopHoverReadout | null): void {
  const current = useStopHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.stop === hover.stop && current.segment === hover.segment && current.road.type === hover.road.type && current.station?.kind === hover.station?.kind && current.lines.join() === hover.lines.join() && current.day?.on === hover.day?.on && current.day?.off === hover.day?.off && current.day?.change === hover.day?.change) return;
  useStopHover.setState({ hover });
}

/** The bus line under the pointer while the transit overlay is on and no tool is (M6-17): the hop there, and the people riding it an hour in the period shown. */
export interface TransitHover {
  x: number;
  y: number;
  line: number;
  name: string;
  /** Its colour's index. */
  colour: number;
  hop: number;
  perHour: number;
  period: number;
}

export const useTransitHover = create<{ hover: TransitHover | null }>(() => ({ hover: null }));

export function setTransitHover(hover: TransitHover | null): void {
  const current = useTransitHover.getState().hover;
  if (current === hover) return;
  if (current && hover && (Object.keys(hover) as (keyof TransitHover)[]).every((k) => current[k] === hover[k])) return;
  useTransitHover.setState({ hover });
}

/**
 * The building under the pointer while no tool is on (issue M2-15): the
 * pointer in CSS pixels over the canvas and the building, or null when
 * there is none. Its own store, like the road readout's. The bulldozer's
 * price tag (issue 116) shows the same lines.
 */
export interface BuildingHover {
  x: number;
  y: number;
  building: BuildingInfo;
  /** Who is in it, from the mirror (issue M3-17). */
  occupants: Occupants;
  /** How its ground is zoned against what it was built under (M3-14), or null when not known. */
  ground: BuildingGround | null;
  /** A landmark's stage (M4-17), or null for any other building. */
  stage: Stage | null;
  /** The plan the plan panel prices that would take it, and its compensation (M5-05), or null. */
  plan?: { name: string; compensation: number } | null;
}

export const useBuildingHover = create<{ hover: BuildingHover | null }>(() => ({ hover: null }));

export function setBuildingHover(hover: BuildingHover | null): void {
  const current = useBuildingHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.building === hover.building && current.occupants === hover.occupants && current.ground === hover.ground && current.stage === hover.stage && current.plan?.name === hover.plan?.name && current.plan?.compensation === hover.plan?.compensation) return;
  useBuildingHover.setState({ hover });
}

/**
 * The planned item under the pointer (#513): the pointer in CSS pixels over
 * the canvas and what the readout says, or null when there is none or a
 * tool's own readout wins. Its own store, like the road readout's.
 */
export interface PlanItemHover {
  x: number;
  y: number;
  readout: PlanItemReadout;
}

export const usePlanItemHover = create<{ hover: PlanItemHover | null }>(() => ({ hover: null }));

export function setPlanItemHover(hover: PlanItemHover | null): void {
  const current = usePlanItemHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.readout === hover.readout) return;
  usePlanItemHover.setState({ hover });
}

/**
 * The land under the pointer while the land value overlay is on (issue
 * M3-18): the pointer in CSS pixels over the canvas, the cell's value and
 * its parts, and the type of road the cell fronts. Its own store, like the
 * road readout's.
 */
export interface LandValueHover {
  x: number;
  y: number;
  value: LandValue;
  roadType: number;
}

/** A road under the pointer while the traffic overlay is on and no tool is (issue #482): its type and its load each way it is driven in the chosen period (#568), a volume null where it has no figures yet. */
export interface TrafficHover {
  x: number;
  y: number;
  segment: number;
  roadType: number;
  period: number;
  ways: TrafficWay[];
  /** The junction at the road's end nearest the pointer, while the pointer is close to it (M5.7-11): its node and delay in the period. */
  junction: { node: number; delay: JunctionDelay } | null;
}

function sameWays(a: readonly TrafficWay[], b: readonly TrafficWay[]): boolean {
  return a.length === b.length && a.every((w, i) => w.dir === b[i]?.dir && w.bound === b[i]?.bound && w.volume === b[i]?.volume && w.trucks === b[i]?.trucks && w.capacity === b[i]?.capacity && w.average === b[i]?.average && w.days === b[i]?.days && w.step === b[i]?.step);
}

/**
 * The sim's answer for the traffic panel's segment (issue #482): asked of
 * the sim worker, which has the pops, for the segment and period shown, and
 * the assignment (`traffic.from`) the copy had when it was asked. Waiting
 * until the worker answers; `ms` is how long it took to come back.
 */
export type TrafficTrips =
  | { segment: number; period: number; from: number; status: "waiting" }
  | { segment: number; period: number; from: number; status: "done"; tick: number; ms: number; result: SegmentTrips | TripQueryRefusal };

export const useTrafficTrips = create<{ trips: TrafficTrips | null }>(() => ({ trips: null }));

export function setTrafficTrips(trips: TrafficTrips | null): void {
  useTrafficTrips.setState({ trips });
}

/**
 * The routes through the traffic panel's road drawn on the map (#621), for
 * the answer `trips` names by its segment, period and tick: of the pairs
 * with a route the answer lists (`routable`), how many were picked to draw
 * (`listed`), how many are drawn, how many of those drawn miss the road or
 * drive it the other way when routed again on the copy (`astray`), and how
 * many the copy finds no route for at all (`unrouted`).
 */
export interface TrafficRoutes {
  segment: number;
  period: number;
  tick: number;
  listed: number;
  drawn: number;
  routable: number;
  astray: number;
  unrouted: number;
}

export const useTrafficRoutes = create<{ routes: TrafficRoutes | null }>(() => ({ routes: null }));

export function setTrafficRoutes(routes: TrafficRoutes | null): void {
  useTrafficRoutes.setState({ routes });
}

export const useTrafficHover = create<{ hover: TrafficHover | null }>(() => ({ hover: null }));

export function setTrafficHover(hover: TrafficHover | null): void {
  const current = useTrafficHover.getState().hover;
  if (current === hover) return;
  if (
    current &&
    hover &&
    current.x === hover.x &&
    current.y === hover.y &&
    current.segment === hover.segment &&
    current.period === hover.period &&
    sameWays(current.ways, hover.ways) &&
    current.junction?.node === hover.junction?.node &&
    current.junction?.delay.seconds === hover.junction?.delay.seconds
  )
    return;
  useTrafficHover.setState({ hover });
}

export const useLandValueHover = create<{ hover: LandValueHover | null }>(() => ({ hover: null }));

export function setLandValueHover(hover: LandValueHover | null): void {
  const current = useLandValueHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.value === hover.value) return;
  useLandValueHover.setState({ hover });
}

/**
 * The block or open ground under the pointer while the budget overlay is on
 * (issue M4-18): the pointer in CSS pixels over the canvas, the area as the
 * sim's `budgetAreasOfSlots` names it, a block id or `-1 - chunk`, and its
 * yearly figures.
 */
export interface BudgetHover {
  x: number;
  y: number;
  area: number;
  budget: AreaBudget;
}

export const useBudgetHover = create<{ hover: BudgetHover | null }>(() => ({ hover: null }));

export function setBudgetHover(hover: BudgetHover | null): void {
  const current = useBudgetHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.budget === hover.budget) return;
  useBudgetHover.setState({ hover });
}

/**
 * What is under the pointer while the cycling overlay is on and no tool is
 * (M6-16): the bike trips a day from and to its traffic zone, and the road
 * there with its bike lanes, or null for no road.
 */
export interface CyclingHover {
  x: number;
  y: number;
  from: number;
  to: number;
  road: { segment: number; type: number; lanes: readonly BikeLane[] } | null;
}

export const useCyclingHover = create<{ hover: CyclingHover | null }>(() => ({ hover: null }));

export function setCyclingHover(hover: CyclingHover | null): void {
  const current = useCyclingHover.getState().hover;
  if (current === hover) return;
  if (current && hover && current.x === hover.x && current.y === hover.y && current.from === hover.from && current.to === hover.to && current.road === hover.road) return;
  useCyclingHover.setState({ hover });
}

/** A block's area label on screen: CSS pixels over the canvas. */
export interface BlockLabel {
  id: number;
  x: number;
  y: number;
  area: number;
}

/**
 * Where the block overlay's area labels sit on screen, worked out each frame
 * the camera or the blocks change. Its own store, like the readouts beside
 * the cursor, so only the labels re-render.
 */
export const useBlockLabels = create<{ labels: readonly BlockLabel[] }>(() => ({ labels: [] }));

export function setBlockLabels(labels: readonly BlockLabel[]): void {
  const current = useBlockLabels.getState().labels;
  if (current.length === labels.length && current.every((l, i) => sameLabel(l, labels[i]))) return;
  useBlockLabels.setState({ labels });
}

function sameLabel(a: BlockLabel, b: BlockLabel | undefined): boolean {
  return !!b && a.id === b.id && a.area === b.area && Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y);
}

/**
 * The graphics preset. Kept per browser by main.ts, never in sim state. The
 * player's choice and the benchmark's set `wanted`; the renderer moves
 * `shown` to it once the shaders it needs are compiled.
 */
export interface GraphicsState {
  wanted: Preset;
  /** The preset on screen, or null before the first frame with terrain. */
  shown: Preset | null;
  source: PresetSource;
  /**
   * The first-run benchmark: `ms` per draw and the preset it picked, from
   * this visit or the one it ran on. `running` while it runs.
   */
  benchmark: { state: "none" | "running" | "done"; ms: number | null; backend: string | null; thisVisit: boolean };
  /** The renderer's backend, once the view is up: which features are on depends on it (M5.5-01). */
  backend: Backend | null;
}

export const useGraphics = create<GraphicsState>(() => ({
  wanted: DEFAULT_PRESET,
  shown: null,
  source: "benchmark",
  benchmark: { state: "none", ms: null, backend: null, thisVisit: false },
  backend: null,
}));

/** The sound settings, kept per browser by main.ts, never in sim state. */
export const useSound = create<SoundSettings>(() => ({ ...DEFAULT_SOUND }));

/**
 * The car the player clicked (M5-19): the pop it stands for, how many
 * people, its home and that home's density, its workplace or shop, and
 * where it is going. Its own
 * store. `following` is the player's Follow: the page keeps the camera on
 * the car while it is set and clears it when the car arrives or the player
 * moves the camera.
 */
export interface CarCard {
  id: number;
  pop: number;
  size: number;
  /** The trip, as the sim's TRIP_TO_WORK, TRIP_HOME or TRIP_SHOPPING. */
  trip: number;
  home: number;
  place: number;
  /** The home's density, 1 for a house, or null when the home is gone: the card calls a density 1 pop a household and a denser one a block (M5-28). */
  homeDensity: number | null;
  homeName: string;
  placeName: string;
  /** Where it is going, in words. */
  going: string;
  /** A truck's freight (M5.7-15), or null for a pop's car: a truck stands for no pop, so the card has no home. */
  freight: FreightCard | null;
  /** Someone on foot (M6-15): all of their trip, or the walk to the bus stop or from it at the end of a trip by bus, and the minutes the walk takes. */
  walk?: { part: WalkPart; minutes: number };
  /** For someone on a trip by bus (M6-18): what they are doing, and which leg of the trip it is, from 1. */
  rider?: RiderCard;
}

/** What the card says of a bus rider's trip (M6-18). `line` is the one they wait for, ride or walk to, null on the walk from the last stop. */
export interface RiderCard {
  stage: "walk" | "wait" | "ride";
  leg: number;
  legs: number;
  line: { name: string; colour: number } | null;
}

export type WalkPart = "all" | "toStop" | "fromStop";

/** One end of a truck's trip (M5.7-15): a building, or `NO_PLACE` with the point it starts or ends at, an outside connection's node at the map edge. */
export interface FreightEnd {
  building: number;
  name: string;
  at: { x: number; z: number } | null;
}

/** What the car panel shows of a truck (M5.7-15): its load in words and where it goes from and to. */
export interface FreightCard {
  load: string;
  from: FreightEnd;
  to: FreightEnd;
}

/** How far the car is along its route from origin to destination, in metres, or null when the car is gone. */
export interface CarProgress {
  done: number;
  length: number;
  /** For a bus rider (M6-18): on the way to a stop, waiting there, or aboard, when `done` and `length` count the stops to ride, the part of the way to the next included. */
  rider?: "toStop" | "wait" | "ride";
}

export const useCarPanel = create<{ car: CarCard | null; following: boolean; arrived: boolean; progress: CarProgress | null }>(() => ({ car: null, following: false, arrived: false, progress: null }));

/** Opens the car panel on `car`, or closes it with null, letting a followed car go. The panel is a window, so Escape closes it. */
export function showCar(car: CarCard | null): void {
  useCarPanel.setState({ car, following: false, arrived: false, progress: null });
  useUi.setState((s) => ({ windows: stacked(s.windows, "car", car !== null) }));
  // One vehicle's card at a time.
  if (car !== null) showBus(null);
}

/** What the bus card shows of a bus (M6-14, ui/BusPanel.tsx). */
export interface BusCard {
  /** The bus's id (cars/buses.ts, `busId`), and its line's. */
  id: number;
  line: number;
  /** The tick the line was made: a line made under a deleted one's id is another. */
  made: number;
  name: string;
  colour: number;
  /** Which of the line's buses it is, from 1, and how many the line runs. */
  number: number;
  buses: number;
  /** The stop it is heading for, or stands at, from 1, and the stops the line's list has. */
  stop: number;
  stops: number;
  standing: boolean;
  /** The people aboard, on average over the traffic period shown (cars/buses.ts, `ridersAboard`). */
  riders: number;
  /** Where that stop is, or null once it is gone. */
  at: { x: number; z: number } | null;
}

export const useBusPanel = create<{ bus: BusCard | null; following: boolean }>(() => ({ bus: null, following: false }));

/** Opens the bus card on `bus`, or closes it with null, letting a followed bus go. */
export function showBus(bus: BusCard | null): void {
  if (bus === null && useBusPanel.getState().bus === null) return;
  useBusPanel.setState({ bus, following: false });
  useUi.setState((s) => ({ windows: stacked(s.windows, "bus", bus !== null) }));
  if (bus !== null) showCar(null);
}

/**
 * The bottleneck list (M5.7-03), opened from the traffic legend: the
 * stretches over capacity in `period`, worst first, as they stood when the
 * player opened the list or pressed its refresh button. It does not move
 * as landings come in, so it never reorders under the pointer. `picked` is
 * the entry whose stretch is marked on the map, by its place in the list.
 * `ms` is how long the list took to draw up. Null while it is closed.
 */
export interface BottleneckList {
  period: number;
  /** The copy's tick and the average's last landing when it was drawn up. */
  tick: number;
  from: number;
  /** Days the average is over, at most. */
  days: number;
  entries: readonly Bottleneck[];
  picked: number | null;
  ms: number;
}

export const useBottlenecks = create<{ list: BottleneckList | null }>(() => ({ list: null }));

/** Opens the list with `list`, or closes it, and its mark, with null. */
export function setBottlenecks(list: BottleneckList | null): void {
  useBottlenecks.setState({ list });
  // A window, so Escape closes it before the overlay it came from.
  useUi.setState((s) => ({ windows: stacked(s.windows, "bottlenecks", list !== null) }));
}

/** Marks entry `index` of the open list on the map, or none with null. */
export function pickBottleneck(index: number | null): void {
  useBottlenecks.setState((s) => (s.list && s.list.picked !== index ? { list: { ...s.list, picked: index } } : {}));
}

// The list goes with the overlay it was opened from.
useUi.subscribe((s, prev) => {
  if (s.overlay !== prev.overlay && s.overlay !== "traffic" && useBottlenecks.getState().list !== null) setBottlenecks(null);
});
