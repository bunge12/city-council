// The UI shell's pure parts: formatting, the tick rate readout, shortcuts
// and seeds. Components themselves are checked in the Playwright walkthrough.
import { describe, expect, it } from "vitest";
import { LOAD_GOODS, LOAD_MATERIALS, TRIP_HOME, TRIP_SHOPPING, TRIP_TO_WORK, gameDate } from "@city-council/sim";
import { formatGameDate, formatMoneyShort, formatSpeed } from "../src/ui/format";
import { TickRateMeter } from "../src/ui/rate";
import { parseSeed, randomSeed } from "../src/ui/seed";
import { DRAW_MODES, TOOL_ROAD_TYPES } from "../src/tools/road-tool";
import { SHORTCUTS, shortcutFor, toggledSpeed, type KeyPress } from "../src/ui/shortcuts";
import { closeOverlay, setPanel, setViewReadout, showCar, toggleOverlay, togglePanel, useCarPanel, useUi, useViewReadout } from "../src/ui/store";
import { loadLabel, mapEdgeName, progressLabel, progressPercent, truckGoingLabel, tripEnds, whoLabel } from "../src/ui/CarPanel";
import { columnOrder, escapeTarget, stacked, stackedForOverlay, stackedForTool } from "../src/ui/windows";

describe("formatMoneyShort", () => {
  it.each([
    [0, "$0"],
    [7, "$7"],
    [999, "$999"],
    [1_000, "$1K"],
    [1_250, "$1.3K"],
    [12_400, "$12K"],
    [480_000_000, "$480M"],
    [3_200_000_000, "$3.2B"],
    [3_000_000_000, "$3B"],
    [2_800_000, "$2.8M"],
    [4_200_000, "$4.2M"],
    [9_960_000, "$10M"],
    [99_600_000, "$100M"],
    [999_600, "$1M"],
    [999_600_000, "$1B"],
    [6_000_000_000_000, "$6T"],
    [-12_000, "-$12K"],
    [-3_200_000_000, "-$3.2B"],
    [-0.4, "$0"],
  ])("writes %d as %s", (dollars, text) => {
    expect(formatMoneyShort(dollars)).toBe(text);
  });

  it("is exact for whole dollars up to 2^53, as money is stored", () => {
    expect(formatMoneyShort(2 ** 53)).toBe("$9007T");
  });

  it("refuses amounts that are not numbers", () => {
    expect(() => formatMoneyShort(Number.NaN)).toThrow(RangeError);
    expect(() => formatMoneyShort(Infinity)).toThrow(RangeError);
  });
});

describe("game date and speed text", () => {
  it("shows the date the tick falls on", () => {
    expect(formatGameDate(gameDate(0))).toBe("1 Jan, Year 1");
    expect(formatGameDate(gameDate(33 * 100))).toBe("3 Feb, Year 1");
    expect(formatGameDate(gameDate(365 * 100 + 364 * 100))).toBe("31 Dec, Year 2");
  });

  it("shows pause as a word and the rest as multiples", () => {
    expect([0, 1, 2, 4].map(formatSpeed)).toEqual(["paused", "1x", "2x", "4x"]);
  });
});

describe("TickRateMeter", () => {
  it("measures ticks per second over the window", () => {
    const meter = new TickRateMeter(1000);
    expect(meter.rate()).toBeNull();
    // Deltas arrive every 25 ms at 4x: one tick each.
    for (let t = 0; t <= 2000; t += 25) meter.add(t, t / 25);
    expect(meter.rate()).toBeCloseTo(40, 5);
  });

  it("forgets samples older than the window", () => {
    const meter = new TickRateMeter(1000);
    for (let t = 0; t <= 1000; t += 100) meter.add(t, t / 100); // 10/s
    for (let t = 1100; t <= 3000; t += 100) meter.add(t, 10); // paused
    expect(meter.rate()).toBe(0);
  });

  it("starts over when the tick goes back, as after a load", () => {
    const meter = new TickRateMeter(1000);
    for (let t = 0; t <= 1000; t += 100) meter.add(t, 500 + t / 100);
    meter.add(1100, 3);
    expect(meter.rate()).toBeNull();
  });
});

const press = (code: string, more: Partial<KeyPress> = {}): KeyPress => ({
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  targetTag: "BODY",
  targetEditable: false,
  ...more,
});

describe("shortcuts", () => {
  it("maps the speed keys to SetSpeed speeds and Space to pause", () => {
    expect(shortcutFor(press("Digit1"))).toEqual({ kind: "speed", speed: 1 });
    expect(shortcutFor(press("Digit2"))).toEqual({ kind: "speed", speed: 2 });
    expect(shortcutFor(press("Digit3"))).toEqual({ kind: "speed", speed: 4 });
    expect(shortcutFor(press("Numpad3"))).toEqual({ kind: "speed", speed: 4 });
    expect(shortcutFor(press("Space"))).toEqual({ kind: "togglePause" });
    expect(shortcutFor(press("Backquote"))).toEqual({ kind: "toggleDebug" });
    expect(shortcutFor(press("KeyL"))).toEqual({ kind: "toggleLog" });
  });

  it("maps B to the road tool, Z X C J to the road types and Escape to cancel", () => {
    expect(shortcutFor(press("KeyR"))).toEqual({ kind: "roadTool" });
    expect(shortcutFor(press("KeyB"))).toEqual({ kind: "bulldozeTool" });
    // Shift is held to take whole roads, so B with it is still the bulldozer (M6-05).
    expect(shortcutFor({ ...press("KeyB"), shiftKey: true })).toEqual({ kind: "bulldozeTool" });
    expect(shortcutFor(press("Period"))).toEqual({ kind: "stopTool" });
    expect(shortcutFor(press("Comma"))).toEqual({ kind: "lineTool" });
    expect(shortcutFor(press("KeyN"))).toEqual({ kind: "overlay", id: "budget" });
    expect(shortcutFor(press("KeyZ"))).toEqual({ kind: "roadType", type: "street" });
    expect(shortcutFor(press("KeyX"))).toEqual({ kind: "roadType", type: "avenue" });
    expect(shortcutFor(press("KeyC"))).toEqual({ kind: "roadType", type: "oneWay" });
    expect(shortcutFor(press("KeyJ"))).toEqual({ kind: "roadType", type: "highway" });
    expect(shortcutFor(press("Escape"))).toEqual({ kind: "escape" });
    // From a field Escape still closes the window the field is in (issue #332); other keys stay the field's.
    expect(shortcutFor(press("Escape", { targetTag: "INPUT" }))).toEqual({ kind: "escape" });
    expect(shortcutFor(press("Escape", { targetTag: "SELECT" }))).toEqual({ kind: "escape" });
    expect(shortcutFor(press("KeyL", { targetTag: "INPUT" }))).toBeNull();
    // Every type the tool offers has a key, but the three roundabout rings (M5.6-11) and the types with bus and bike lanes (M6-02), which are picked on their cards.
    const types = SHORTCUTS.flatMap((s) => (s.action.kind === "roadType" ? [s.action.type] : []));
    expect([...types].sort()).toEqual(TOOL_ROAD_TYPES.filter((t) => !t.startsWith("roundabout") && !["streetBike", "avenueBus", "avenueBike"].includes(t)).sort());
  });

  it("maps Shift X, Shift C and Shift J to the large avenue, the 3-lane one-way and the one-way highway, and leaves other keys as they were with Shift (M5.6-04)", () => {
    expect(shortcutFor(press("KeyX", { shiftKey: true }))).toEqual({ kind: "roadType", type: "largeAvenue" });
    expect(shortcutFor(press("KeyC", { shiftKey: true }))).toEqual({ kind: "roadType", type: "oneWay3" });
    expect(shortcutFor(press("KeyJ", { shiftKey: true }))).toEqual({ kind: "roadType", type: "highwayOneWay" });
    expect(shortcutFor(press("KeyX", { shiftKey: false }))).toEqual({ kind: "roadType", type: "avenue" });
    expect(shortcutFor(press("KeyZ", { shiftKey: true }))).toEqual({ kind: "roadType", type: "street" });
    expect(shortcutFor(press("KeyY", { shiftKey: true }))).toEqual({ kind: "drawMode", mode: "curved" });
    // Shift T is the traffic light tool's (M5.7-20); T alone still draws straight roads.
    expect(shortcutFor(press("KeyT", { shiftKey: true }))).toEqual({ kind: "junctionTool" });
    expect(shortcutFor(press("KeyT"))).toEqual({ kind: "drawMode", mode: "straight" });
    // Shift R is the road builder's (M5.6-07); R alone is still the road tool.
    expect(shortcutFor(press("KeyR", { shiftKey: true }))).toEqual({ kind: "toggleBuilder" });
    expect(shortcutFor(press("KeyR"))).toEqual({ kind: "roadTool" });
    // The list names each key once.
    const labels = SHORTCUTS.map((s) => s.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("maps 4 and 5 to lowering and raising the road being drawn, keys no other shortcut or camera key takes (M5-08)", () => {
    expect(shortcutFor(press("Digit4"))).toEqual({ kind: "roadLevel", by: -1 });
    expect(shortcutFor(press("Digit5"))).toEqual({ kind: "roadLevel", by: 1 });
    expect(SHORTCUTS.filter((s) => s.codes.includes("Digit4") || s.codes.includes("Digit5"))).toHaveLength(2);
    expect(SHORTCUTS.filter((s) => s.codes.includes("PageUp") || s.codes.includes("PageDown"))).toEqual([]);
  });

  it("maps T Y U to the straight, curved and continuous drawing modes", () => {
    expect(shortcutFor(press("KeyT"))).toEqual({ kind: "drawMode", mode: "straight" });
    expect(shortcutFor(press("KeyY"))).toEqual({ kind: "drawMode", mode: "curved" });
    expect(shortcutFor(press("KeyU"))).toEqual({ kind: "drawMode", mode: "continuous" });
    const modes = SHORTCUTS.flatMap((s) => (s.action.kind === "drawMode" ? [s.action.mode] : []));
    expect(modes).toEqual([...DRAW_MODES]);
  });

  it("leaves typing, modified keys, repeats and the camera keys alone", () => {
    expect(shortcutFor(press("Digit1", { targetTag: "INPUT" }))).toBeNull();
    expect(shortcutFor(press("Digit1", { targetEditable: true }))).toBeNull();
    expect(shortcutFor(press("Digit1", { ctrlKey: true }))).toBeNull();
    expect(shortcutFor(press("Digit1", { repeat: true }))).toBeNull();
    expect(shortcutFor(press("Space", { targetTag: "BUTTON" }))).toBeNull();
    expect(shortcutFor(press("Digit1", { targetTag: "BUTTON" }))).toEqual({ kind: "speed", speed: 1 });
    for (const code of ["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "PageUp", "PageDown", "Equal", "Minus"]) {
      expect(shortcutFor(press(code))).toBeNull();
    }
  });

  it("maps Ctrl Z and Cmd Z to undo, but not in a field, held down or with Shift or Alt", () => {
    expect(shortcutFor(press("KeyZ", { ctrlKey: true }))).toEqual({ kind: "undo" });
    expect(shortcutFor(press("KeyZ", { metaKey: true }))).toEqual({ kind: "undo" });
    expect(shortcutFor(press("KeyZ", { ctrlKey: true, targetTag: "INPUT" }))).toBeNull();
    expect(shortcutFor(press("KeyZ", { metaKey: true, targetEditable: true }))).toBeNull();
    expect(shortcutFor(press("KeyZ", { ctrlKey: true, repeat: true }))).toBeNull();
    expect(shortcutFor(press("KeyZ", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(shortcutFor(press("KeyZ", { ctrlKey: true, altKey: true }))).toBeNull();
    // On a button too: undo is not something a button press does.
    expect(shortcutFor(press("KeyZ", { ctrlKey: true, targetTag: "BUTTON" }))).toEqual({ kind: "undo" });
  });

  it("gives every key one action", () => {
    const codes = SHORTCUTS.flatMap((s) => s.codes.map((c) => (s.shift === true ? `Shift ${c}` : c)));
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("pauses when running and resumes at the last running speed", () => {
    expect(toggledSpeed(2, 2)).toBe(0);
    expect(toggledSpeed(0, 4)).toBe(4);
    expect(toggledSpeed(0, 0)).toBe(1);
  });
});

describe("seeds", () => {
  it("accepts whole numbers from 0 to 2^32 - 1", () => {
    expect(parseSeed("0")).toBe(0);
    expect(parseSeed(" 4294967295 ")).toBe(4294967295);
    for (const bad of ["", "-1", "1.5", "4294967296", "12abc", "1e3"]) expect(parseSeed(bad)).toBeNull();
  });

  it("makes random seeds in range", () => {
    for (let i = 0; i < 20; i++) {
      const seed = randomSeed();
      expect(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff).toBe(true);
    }
  });
});

describe("view readout store", () => {
  it("only updates when a readout changed", () => {
    let updates = 0;
    const unsubscribe = useViewReadout.subscribe(() => updates++);
    setViewReadout({ cursor: "1, 2, 3 m" });
    setViewReadout({ cursor: "1, 2, 3 m" });
    setViewReadout({ cursor: "1, 2, 3 m", zoomBand: "city" });
    unsubscribe();
    expect(updates).toBe(2);
    expect(useViewReadout.getState()).toMatchObject({ cursor: "1, 2, 3 m", zoomBand: "city" });
  });
});

describe("the building readout's ground line (M3-14)", () => {
  it("says nothing of ground zoned as the building was built", async () => {
    const { groundLine } = await import("../src/ui/BuildingReadout");
    expect(groundLine(null)).toBeNull();
    expect(groundLine({ kind: "as-built", zone: 1, density: 1 })).toBeNull();
  });

  it("calls a house on C2 ground a permitted existing use, and says what the ground rebuilds as", async () => {
    const { groundLine } = await import("../src/ui/BuildingReadout");
    expect(groundLine({ kind: "existing-use", zone: 2, density: 2 })).toBe("Permitted existing use · rebuilds as Commercial C2 once abandoned");
    expect(groundLine({ kind: "existing-use", zone: 0, density: 0 })).toBe("Permitted existing use · its ground is no longer zoned");
  });

  it("says a house on ground zoned up may redevelop", async () => {
    const { groundLine } = await import("../src/ui/BuildingReadout");
    expect(groundLine({ kind: "zoned-up", zone: 1, density: 3 })).toBe("Zoned up to Residential R3 · may redevelop");
  });
});

describe("the order Escape closes windows in (issue #332)", () => {
  it("puts a window on top when it opens and takes it out when it closes", () => {
    expect(stacked([], "settings", true)).toEqual(["settings"]);
    expect(stacked(["settings"], "city", true)).toEqual(["settings", "city"]);
    // Opened again, it moves to the top.
    expect(stacked(["settings", "city", "debug"], "city", true)).toEqual(["settings", "debug", "city"]);
    expect(stacked(["settings", "city"], "settings", false)).toEqual(["city"]);
    expect(stacked([], "log", false)).toEqual([]);
  });

  it("stacks the right column's panels newest first, under the settings menu", () => {
    const windows = ["city", "settings", "tool", "stats"] as const;
    expect(columnOrder(windows, "settings")).toBeLessThan(columnOrder(windows, "stats"));
    expect(columnOrder(windows, "stats")).toBeLessThan(columnOrder(windows, "city"));
    expect(columnOrder(windows, "log")).toBe(0);
  });

  it("closes the newest window first, and nothing with none open", () => {
    expect(escapeTarget([])).toBeNull();
    expect(escapeTarget(["settings", "city"])).toBe("city");
    expect(escapeTarget(["debug", "tool"])).toBe("tool");
  });

  it("puts the tool on top when one is picked or changed, and takes it out when the last is left", () => {
    expect(stackedForTool(["debug"], "road", null)).toEqual(["debug", "tool"]);
    expect(stackedForTool(["tool", "stats"], "zone", "road")).toEqual(["stats", "tool"]);
    expect(stackedForTool(["debug", "tool"], null, "road")).toEqual(["debug"]);
    const same = ["tool"] as const;
    expect(stackedForTool(same, "road", "road")).toBe(same);
  });

  it("keeps the store's stack in step with the panels and the tool", () => {
    useUi.setState({ windows: [], settingsOpen: false, menuOpen: false, debugOpen: false, tool: null });
    togglePanel("settings");
    setPanel("city", true);
    expect(useUi.getState()).toMatchObject({ settingsOpen: true, menuOpen: true, windows: ["settings", "city"] });
    useUi.setState({ tool: "road" });
    expect(useUi.getState().windows).toEqual(["settings", "city", "tool"]);
    setPanel("debug", true);
    expect(useUi.getState().windows).toEqual(["settings", "city", "tool", "debug"]);
    // Setting a panel to how it already is leaves the order alone.
    setPanel("settings", true);
    expect(useUi.getState().windows).toEqual(["settings", "city", "tool", "debug"]);
    useUi.setState({ tool: null });
    setPanel("city", false);
    expect(useUi.getState()).toMatchObject({ menuOpen: false, windows: ["settings", "debug"] });
  });

  it("counts an overlay the player turned on as a window, and zoning as none", () => {
    expect(stackedForOverlay(["debug"], "landValue", null)).toEqual(["debug", "overlay"]);
    expect(stackedForOverlay(["overlay", "tool"], "zoning", "landValue")).toEqual(["tool"]);
    expect(stackedForOverlay(["overlay"], null, "landValue")).toEqual([]);
    expect(stackedForOverlay(["tool"], "zoning", null)).toEqual(["tool"]);
    const same = ["overlay"] as const;
    expect(stackedForOverlay(same, "landValue", "landValue")).toBe(same);
  });

  it("counts the car panel as a window, so Escape closes it and lets a followed car go", () => {
    useUi.setState({ windows: [], statsOpen: false, tool: null, overlay: null });
    setPanel("stats", true);
    const car = { id: 7, pop: 3, size: 2, trip: TRIP_TO_WORK, home: 1, place: 2, homeDensity: 1, homeName: "House", placeName: "Office", going: "Driving to work", freight: null };
    showCar(car);
    useCarPanel.setState({ following: true });
    expect(escapeTarget(useUi.getState().windows)).toBe("car");
    showCar(null);
    expect(useCarPanel.getState()).toMatchObject({ car: null, following: false });
    expect(useUi.getState().windows).toEqual(["stats"]);
    useUi.setState({ windows: [], statsOpen: false });
  });

  it("says how far a car is along its route", () => {
    expect(progressPercent({ done: 620, length: 1000 })).toBe(62);
    expect(progressPercent({ done: 0, length: 0 })).toBe(100);
    expect(progressLabel({ done: 600, length: 2000 }, false)).toBe("30% of the way, 1.4 km to go");
    expect(progressLabel({ done: 1000, length: 1234 }, false)).toBe("81% of the way, 230 m to go");
    expect(progressLabel(null, false)).toBe("Gone");
    expect(progressLabel(null, true)).toBe("Arrived");
  });

  it("calls a house's pop a household, and a denser home's pop a block the car is one of (M5-28)", () => {
    expect(whoLabel({ size: 3, trip: TRIP_TO_WORK, homeDensity: 1 })).toBe("Household of 3");
    expect(whoLabel({ size: 1, trip: TRIP_SHOPPING, homeDensity: 1 })).toBe("Household of 1");
    expect(whoLabel({ size: 76, trip: TRIP_TO_WORK, homeDensity: 3 })).toBe("Commuter, one of 76 residents of this block");
    expect(whoLabel({ size: 76, trip: TRIP_HOME, homeDensity: 3 })).toBe("Commuter, one of 76 residents of this block");
    expect(whoLabel({ size: 12, trip: TRIP_SHOPPING, homeDensity: 2 })).toBe("Shopper, one of 12 residents of this block");
    expect(whoLabel({ size: 1, trip: TRIP_TO_WORK, homeDensity: 3 })).toBe("Commuter, the only resident of this block");
    // A home that is gone reads as a block: only a house's pop is one household.
    expect(whoLabel({ size: 40, trip: TRIP_TO_WORK, homeDensity: null })).toBe("Commuter, one of 40 residents of this block");
  });

  it("names a car's origin and destination in the order it drives between them", () => {
    const car = { id: 7, pop: 3, size: 2, trip: TRIP_TO_WORK, home: 1, place: 2, homeDensity: 1, homeName: "House", placeName: "Office", going: "", freight: null };
    expect(tripEnds(car)).toMatchObject({ origin: { building: 1, role: "home", label: "Home" }, destination: { building: 2, role: "place", label: "Workplace" } });
    expect(tripEnds({ ...car, trip: TRIP_HOME })).toMatchObject({ origin: { building: 2, label: "Workplace" }, destination: { building: 1, label: "Home" } });
    expect(tripEnds({ ...car, trip: TRIP_SHOPPING })).toMatchObject({ origin: { building: 1 }, destination: { building: 2, label: "Shop" } });
  });

  it("names a truck's load, its ends and a map edge, with no home (M5.7-15)", () => {
    expect(loadLabel(LOAD_MATERIALS)).toBe("Raw materials");
    expect(loadLabel(LOAD_GOODS)).toBe("Goods");
    expect(truckGoingLabel(LOAD_GOODS, true, false)).toBe("Bringing goods into the city");
    expect(truckGoingLabel(LOAD_GOODS, false, true)).toBe("Taking goods out of the city");
    expect(truckGoingLabel(LOAD_MATERIALS, false, false)).toBe("Delivering raw materials");
    // North is toward z 0.
    expect(mapEdgeName(5592, 4, 12000)).toBe("North map edge");
    expect(mapEdgeName(11990, 6000, 12000)).toBe("East map edge");
    expect(mapEdgeName(6000, 11990, 12000)).toBe("South map edge");
    expect(mapEdgeName(3, 6000, 12000)).toBe("West map edge");
    const edge = { x: 5592, z: 4 };
    const truck = { id: 9, pop: -1, size: 0, trip: -1, home: -1, place: -1, homeDensity: null, homeName: "", placeName: "", going: "", freight: { load: "Goods", from: { building: -1, name: "North map edge", at: edge }, to: { building: 12, name: "Corner store", at: null } } };
    expect(tripEnds(truck)).toEqual({ origin: { building: -1, name: "North map edge", role: "from", label: "From", at: edge }, destination: { building: 12, name: "Corner store", role: "to", label: "To", at: null } });
  });

  it("puts the land value overlay away on Escape, back to zoning while a tool brings it", () => {
    useUi.setState({ windows: [], settingsOpen: false, menuOpen: false, debugOpen: false, statsOpen: false, logOpen: false, tool: null, overlay: null });
    setPanel("stats", true);
    toggleOverlay("landValue");
    expect(useUi.getState().windows).toEqual(["stats", "overlay"]);
    expect(escapeTarget(useUi.getState().windows)).toBe("overlay");
    closeOverlay();
    expect(useUi.getState()).toMatchObject({ overlay: null, windows: ["stats"] });
    useUi.setState({ tool: "road", overlay: "zoning" });
    toggleOverlay("landValue");
    expect(useUi.getState().windows).toEqual(["stats", "tool", "overlay"]);
    closeOverlay();
    expect(useUi.getState()).toMatchObject({ overlay: "zoning", windows: ["stats", "tool"] });
    // With zoning or nothing showing there is no overlay to put away.
    closeOverlay();
    expect(useUi.getState().overlay).toBe("zoning");
    useUi.setState({ tool: null, overlay: null, windows: [], statsOpen: false });
  });
});
