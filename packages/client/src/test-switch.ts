// The test-only switch (issue #226). Playwright's chromium project turns it
// on through the browser storage each test starts with (see
// e2e/browser-state.ts). A player never has the key, so a player's page
// draws and saves as it always has.
//
// - `cheapFrames`: no antialiasing, a pixel ratio of 1, and a frame drawn
//   only when something on screen changed or is animating. Every frame in
//   CI is drawn in software, where a frame costs 0.4 to 0.8 s.
// - `autosave`: the worker's autosave on its 30 s interval. Off, the city is
//   saved only when the page asks, so a save does not land in the middle of
//   a frame or memory measurement.
// - `heldDemand`: a value from -100 to 100 the worker holds every demand bar
//   at, or null for none (M3-07). The M2 walkthrough zones shops, offices
//   and factories on an empty city, which wants houses only. A held city
//   replays to its own hash only with the bars held the same way.
// - `milestones`: every new city starts with every population milestone
//   credited, without grants (M4-12), so a walkthrough can zone densities 2
//   and 3 on an empty city. A credited city replays to its own hash only
//   from a city credited the same way.
// - `frozenClock`: the seconds the motion clock (render/motion-clock.ts,
//   M5.5-01) stands at from the page's start, or null for a clock that runs.
//   Apart from `cheapFrames`, under which the clock always stands: the look
//   lab and the walkthroughs draw every frame and still compare pictures.

/** The localStorage key that holds the switch, as JSON. */
export const TEST_SWITCH_KEY = "city-council:test";

export interface TestSwitch {
  cheapFrames: boolean;
  autosave: boolean;
  heldDemand: number | null;
  milestones: boolean;
  frozenClock: number | null;
}

/** What a player gets: every frame drawn at the real settings, autosave on, the bars as the city has them, and a clock that runs. */
export const PLAYER_SETTINGS: TestSwitch = { cheapFrames: false, autosave: true, heldDemand: null, milestones: false, frozenClock: null };

/** The switch stored in `storage`, with each missing or unreadable field as a player has it. */
export function readTestSwitch(storage: Pick<Storage, "getItem"> | null): TestSwitch {
  let raw: string | null;
  try {
    raw = storage?.getItem(TEST_SWITCH_KEY) ?? null;
  } catch {
    return PLAYER_SETTINGS;
  }
  if (raw === null) return PLAYER_SETTINGS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return PLAYER_SETTINGS;
  }
  if (typeof parsed !== "object" || parsed === null) return PLAYER_SETTINGS;
  const value = parsed as Partial<Record<keyof TestSwitch, unknown>>;
  return {
    cheapFrames: typeof value.cheapFrames === "boolean" ? value.cheapFrames : PLAYER_SETTINGS.cheapFrames,
    autosave: typeof value.autosave === "boolean" ? value.autosave : PLAYER_SETTINGS.autosave,
    heldDemand: typeof value.heldDemand === "number" && value.heldDemand >= -100 && value.heldDemand <= 100 ? value.heldDemand : PLAYER_SETTINGS.heldDemand,
    milestones: typeof value.milestones === "boolean" ? value.milestones : PLAYER_SETTINGS.milestones,
    frozenClock: typeof value.frozenClock === "number" && Number.isFinite(value.frozenClock) && value.frozenClock >= 0 ? value.frozenClock : PLAYER_SETTINGS.frozenClock,
  };
}
