// Keyboard shortcuts for the UI shell. One table drives both the key handler
// and the list in the debug panel, so the list cannot drift from the keys.

import type { Speed } from "@city-council/sim";
import type { DrawMode, ToolRoadType } from "../tools/road-tool";
import { OVERLAYS, type OverlayEntry } from "./overlays";

export type ShortcutAction =
  | { kind: "speed"; speed: Speed }
  | { kind: "togglePause" }
  | { kind: "toggleDebug" }
  | { kind: "toggleLog" }
  | { kind: "toggleStats" }
  | { kind: "toggleBudget" }
  | { kind: "toggleBuilder" }
  | { kind: "roadTool" }
  | { kind: "gridTool" }
  | { kind: "confirm" }
  | { kind: "bulldozeTool" }
  | { kind: "upgradeTool" }
  | { kind: "zoneTool" }
  | { kind: "landmarkTool" }
  | { kind: "stopTool" }
  | { kind: "lineTool" }
  | { kind: "interchangeTool" }
  | { kind: "roundaboutTool" }
  | { kind: "junctionTool" }
  | { kind: "planMode" }
  | { kind: "zoneDepth"; by: number }
  | { kind: "overlay"; id: OverlayEntry["id"] }
  | { kind: "roadType"; type: ToolRoadType }
  | { kind: "drawMode"; mode: DrawMode }
  | { kind: "roadPair" }
  | { kind: "roadPairGap" }
  | { kind: "roadPairSwap" }
  | { kind: "roadLevel"; by: number }
  | { kind: "underground" }
  | { kind: "escape" }
  | { kind: "undo" };

export interface Shortcut {
  /** `KeyboardEvent.code` values that trigger it. */
  codes: readonly string[];
  /** Only with Shift held. A key without it answers with or without Shift, unless a Shift entry takes the key (M5.6-04). */
  shift?: boolean;
  /** How the key is written in the list. */
  label: string;
  description: string;
  action: ShortcutAction;
}

export const SHORTCUTS: readonly Shortcut[] = [
  { codes: ["Space"], label: "Space", description: "pause or resume", action: { kind: "togglePause" } },
  { codes: ["Digit1", "Numpad1"], label: "1", description: "speed 1x", action: { kind: "speed", speed: 1 } },
  { codes: ["Digit2", "Numpad2"], label: "2", description: "speed 2x", action: { kind: "speed", speed: 2 } },
  { codes: ["Digit3", "Numpad3"], label: "3", description: "speed 4x", action: { kind: "speed", speed: 4 } },
  { codes: ["Backquote"], label: "`", description: "show or hide this panel", action: { kind: "toggleDebug" } },
  { codes: ["KeyL"], label: "L", description: "show or hide the activity log", action: { kind: "toggleLog" } },
  { codes: ["KeyP"], label: "P", description: "show or hide the statistics panel: population and the city's numbers over time", action: { kind: "toggleStats" } },
  { codes: ["KeyM"], label: "M", description: "show or hide the budget panel: income, expenses, tax rates, development charges and loans", action: { kind: "toggleBudget" } },
  { codes: ["KeyR"], shift: true, label: "Shift R", description: "open or close the road builder: make a road type of your own from a row of slots", action: { kind: "toggleBuilder" } },
  { codes: ["KeyR"], label: "R", description: "road tool on or off", action: { kind: "roadTool" } },
  { codes: ["KeyB"], label: "B", description: "bulldozer on or off: remove roads, buildings and bus stops", action: { kind: "bulldozeTool" } },
  // Not Shift B: Shift is held to bulldoze whole roads, and B pressed with it must still be the bulldozer.
  { codes: ["Period"], label: ".", description: "bus stop tool on or off: place stops along the roads", action: { kind: "stopTool" } },
  // Beside the period: a line is drawn through stops.
  { codes: ["Comma"], label: ",", description: "bus line tool on or off: click stops in order, then Enter or a double click makes the line", action: { kind: "lineTool" } },
  { codes: ["KeyG"], label: "G", description: "grid tool on or off", action: { kind: "gridTool" } },
  { codes: ["Enter", "NumpadEnter"], label: "Enter", description: "build the grid drawn with the grid tool, or make the bus line drawn", action: { kind: "confirm" } },
  { codes: ["KeyV"], label: "V", description: "upgrade tool on or off", action: { kind: "upgradeTool" } },
  { codes: ["KeyK"], label: "K", description: "zone tool, with the zoning overlay, on or off", action: { kind: "zoneTool" } },
  { codes: ["KeyF"], label: "F", description: "Plan switch on or off: the road, grid, upgrade and bulldoze tools draft into a plan instead of building", action: { kind: "planMode" } },
  { codes: ["KeyH"], label: "H", description: "City Hall tool on or off, once City Hall is unlocked", action: { kind: "landmarkTool" } },
  ...OVERLAYS.map((o): Shortcut => ({ codes: [o.code], label: o.key, description: `${o.label.toLowerCase()} overlay on or off`, action: { kind: "overlay", id: o.id } })),
  { codes: ["BracketLeft"], label: "[", description: "zone tool: fill one cell shallower", action: { kind: "zoneDepth", by: -1 } },
  { codes: ["BracketRight"], label: "]", description: "zone tool: fill one cell deeper", action: { kind: "zoneDepth", by: 1 } },
  { codes: ["KeyZ"], label: "Z", description: "draw streets, or upgrade to one", action: { kind: "roadType", type: "street" } },
  { codes: ["KeyX"], label: "X", description: "draw avenues, or upgrade to one", action: { kind: "roadType", type: "avenue" } },
  { codes: ["KeyC"], label: "C", description: "draw one-way roads, or upgrade to one", action: { kind: "roadType", type: "oneWay" } },
  { codes: ["KeyJ"], label: "J", description: "draw highways, or upgrade to one, once highways are unlocked", action: { kind: "roadType", type: "highway" } },
  { codes: ["KeyX"], shift: true, label: "Shift X", description: "draw large avenues, six lanes, or upgrade to one", action: { kind: "roadType", type: "largeAvenue" } },
  { codes: ["KeyC"], shift: true, label: "Shift C", description: "draw 3-lane one-way roads, or upgrade to one", action: { kind: "roadType", type: "oneWay3" } },
  { codes: ["KeyJ"], shift: true, label: "Shift J", description: "draw one-way highways, two lanes one way, or upgrade to one, once highways are unlocked", action: { kind: "roadType", type: "highwayOneWay" } },
  { codes: ["KeyI"], label: "I", description: "draw highway ramps, the one-lane, one-way roads on and off a highway, or upgrade to one, once highways are unlocked", action: { kind: "roadType", type: "highwayRamp" } },
  { codes: ["KeyI"], shift: true, label: "Shift I", description: "interchange tool on or off, once highways are unlocked: point at a highway crossing a road or ending on another highway", action: { kind: "interchangeTool" } },
  { codes: ["KeyU"], shift: true, label: "Shift U", description: "roundabout tool on or off: point at a ground junction of three to five roads", action: { kind: "roundaboutTool" } },
  { codes: ["KeyT"], shift: true, label: "Shift T", description: "traffic light tool on or off: point at a junction to see what lights and yield signs cost there, and click to switch it", action: { kind: "junctionTool" } },
  { codes: ["KeyT"], label: "T", description: "draw straight roads", action: { kind: "drawMode", mode: "straight" } },
  { codes: ["KeyY"], label: "Y", description: "draw curved roads", action: { kind: "drawMode", mode: "curved" } },
  { codes: ["KeyU"], label: "U", description: "draw continuous roads", action: { kind: "drawMode", mode: "continuous" } },
  { codes: ["Digit8"], label: "8", description: "Parallel on or off: one line draws two parallel roads, in straight or curved mode", action: { kind: "roadPair" } },
  { codes: ["Digit9"], label: "9", description: "step the gap between a pair's roads: 2 m median, 6 m median, 6 cells, 12 cells", action: { kind: "roadPairGap" } },
  { codes: ["Digit0"], label: "0", description: "swap which of two parallel roads runs forward", action: { kind: "roadPairSwap" } },
  // Beside the speed keys, in reach of the left hand while the right drags; Page Up and Page Down tilt the camera (M5-08).
  { codes: ["Digit4"], label: "4", description: "road tool: lower the road being drawn a level, down to a tunnel, which opens the underground view. Part way through a road it makes a ramp", action: { kind: "roadLevel", by: -1 } },
  { codes: ["Digit5"], label: "5", description: "road tool: raise the road being drawn a level, up to elevated level 2. Out of a tunnel it closes the underground view. Part way through a road it makes a ramp", action: { kind: "roadLevel", by: 1 } },
  // Beside the level keys: a tunnel is drawn by lowering a road, and seen in this view (M5-09).
  { codes: ["Digit6"], label: "6", description: "underground view on or off: tunnels drawn, buildings hidden, other roads as outlines", action: { kind: "underground" } },
  {
    codes: ["Escape"],
    label: "Esc",
    description: "close the window opened last, or drop the road being drawn, the grid's rectangle, the drag or the brush stroke, or leave the tool",
    action: { kind: "escape" },
  },
];

/** Camera keys, handled by the camera controls. Listed so the panel shows every key. */
export const CAMERA_KEYS: readonly { label: string; description: string }[] = [
  { label: "W A S D, arrows", description: "pan" },
  { label: "Q E", description: "turn" },
  { label: "Page Up, Page Down", description: "tilt" },
  { label: "+ -", description: "zoom" },
  { label: "Drag, right-drag, wheel", description: "pan, orbit, zoom" },
  { label: "Click, right-click", description: "with the road tool: start or end a road, drop it" },
  { label: "Double click", description: "with the road tool: end a continuous road" },
  { label: "Hold Alt", description: "with the road tool: draw free-hand, without guides" },
  { label: "Drag, then click", description: "with the grid tool: draw the grid's first side, then click to set how far it reaches" },
  { label: "Hold Alt while dragging", description: "with the grid tool: draw the first side free-hand, without guides" },
  { label: "Click, drag", description: "with upgrade: one road, or every road the drag passes over" },
  { label: "Click or drag over things", description: "with the bulldozer: what is under the pointer, or every thing of that kind the drag passes over" },
  { label: "Right-click", description: "with upgrade: reverse a one-way" },
  { label: "Hold Shift", description: "with the bulldozer or upgrade: take whole roads, not the stretch under the pointer" },
  { label: "Click a road", description: "with the zone tool's fill: zone the strip on the side the pointer is" },
  { label: "Drag over cells", description: "with the zone tool's brush: zone the cells under the pointer" },
  { label: "Right-click while brushing", description: "with the zone tool: drop the brush stroke" },
  { label: "Click a highway crossing", description: "with the interchange tool: draft an interchange there, then drag its handles to move where the ramps leave and land" },
  { label: "Click a junction", description: "with the roundabout tool: draft a roundabout there, then drag its handle to change the ring's size" },
  { label: "Click lights or yield signs", description: "with the traffic light tool: switch it between traffic lights and yield signs" },
  { label: "Click beside a road", description: "with the City Hall tool: place City Hall on the side the pointer is" },
  { label: "Click along a road", description: "with the bus stop tool: place a stop there, for both directions" },
  { label: "Ctrl Z, Cmd Z", description: "undo your last road or zoning change" },
];

/** The parts of a key event the shortcut handler looks at. */
export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  /** Left out by callers that do not care; Shift with Ctrl Z is redo elsewhere, which this game does not have. */
  shiftKey?: boolean;
  repeat: boolean;
  /** Tag name of the focused element, upper case as the DOM gives it. */
  targetTag: string;
  targetEditable: boolean;
}

/**
 * The shortcut a key press triggers, or null. Keys typed into a field are
 * left alone, and so is Space on a button, which presses the button.
 */
export function shortcutFor(press: KeyPress): ShortcutAction | null {
  const tag = press.targetTag;
  // Escape from a field still closes the window it is in (issue #332). A field that answers Escape itself prevents the default, and the page leaves it alone.
  if (press.code === "Escape" && !press.repeat && !press.altKey && !press.ctrlKey && !press.metaKey) return { kind: "escape" };
  // A field keeps Ctrl Z for its own text.
  if (press.targetEditable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return null;
  if (press.repeat || press.altKey) return null;
  // Ctrl Z, or Cmd Z on a Mac. Held down it does not repeat, so one press is one step.
  if ((press.ctrlKey || press.metaKey) && press.code === "KeyZ" && !press.shiftKey) return { kind: "undo" };
  if (press.ctrlKey || press.metaKey) return null;
  // Enter on a button presses the button.
  if ((press.code === "Enter" || press.code === "NumpadEnter") && (tag === "BUTTON" || tag === "SUMMARY" || tag === "A")) return null;
  if (press.code === "Space" && (tag === "BUTTON" || tag === "SUMMARY" || tag === "A" || tag === "LABEL")) return null;
  const shifted = press.shiftKey === true ? SHORTCUTS.find((s) => s.shift === true && s.codes.includes(press.code)) : undefined;
  return (shifted ?? SHORTCUTS.find((s) => s.shift !== true && s.codes.includes(press.code)))?.action ?? null;
}

/**
 * The speed a pause-or-resume sends: pause when running, otherwise go back
 * to the last speed the city ran at.
 */
export function toggledSpeed(current: Speed, lastRunning: Speed): Speed {
  if (current !== 0) return 0;
  return lastRunning === 0 ? 1 : lastRunning;
}
