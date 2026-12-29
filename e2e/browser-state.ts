// The browser storage each test starts with, set per project in
// playwright.config.ts and overridden by a spec with `test.use({ storageState })`.
//
// Every test starts in a browser that already keeps the Low graphics preset
// (issue M2-02), as if the player had chosen it. Otherwise each test's fresh
// browser would run the first-run benchmark, which on a runner without a GPU
// takes seconds of drawing. Tests of the presets and the benchmark clear it.
//
// The chromium project also turns on the test switch
// (packages/client/src/test-switch.ts, issue #226): cheap frames and no
// autosave on an interval. The perf and evidence projects draw every frame
// at the real settings, with no autosave. The roads and walkthrough projects
// draw as a player's page does: roads compares WebGPU with WebGL 2 pixel for
// pixel. Every switch but the player's has a new city start with its
// milestones credited (M4-12), so specs zone densities 2 and 3 on an empty
// city as they did before the locks. Only the look lab's state stands the
// motion clock still from the start (`frozenClock`, M5.5-01); under cheap
// frames it always stands, and a spec drives it with `driveCars`.

import { TEST_SWITCH_KEY, type TestSwitch } from "../packages/client/src/test-switch";

const ORIGINS = ["http://localhost:5173", "http://localhost:4173"];
const lowPreset = JSON.stringify({ preset: "low", source: "player", benchmarkMs: null, benchmarkBackend: null });

/**
 * The public address's origin when the walkthroughs run against it
 * (BASE_URL, playwright.config.ts), or null. Only the M2 walkthrough's state
 * adds it: the M0 and M1 walkthroughs load the public page as a first-time
 * player does (issue #283).
 */
const remoteBase = process.env["BASE_URL"];
const REMOTE_ORIGIN = remoteBase ? new URL(remoteBase).origin : null;

function state(testSwitch: TestSwitch | null, origins: readonly string[] = ORIGINS, keepsPreset = true) {
  return {
    cookies: [],
    origins: origins.map((origin) => ({
      origin,
      localStorage: [
        ...(keepsPreset ? [{ name: "city-council:graphics", value: lowPreset }] : []),
        ...(testSwitch ? [{ name: TEST_SWITCH_KEY, value: JSON.stringify(testSwitch) }] : []),
      ],
    })),
  };
}

/** The Low preset kept, and the page as a player has it. */
export const PLAYER_STATE = state(null);

/** The chromium project's default: cheap frames, and saves only when a test asks. */
export const TEST_STATE = state({ cheapFrames: true, autosave: false, heldDemand: null, milestones: true, frozenClock: null });

/**
 * For the perf and evidence projects, and a chromium spec that times the
 * page's work: every frame drawn, antialiased, at the real pixel ratio, so
 * figures compare with earlier runs and pictures look as a player sees them.
 * Autosave stays off, so a save does not land in a measurement.
 */
export const MEASURE_STATE = state({ cheapFrames: false, autosave: false, heldDemand: null, milestones: true, frozenClock: null });

/**
 * For the look lab (M5.5-01): `MEASURE_STATE` with the motion clock standing
 * at 0 from the page's start, so each picture is the same however long the
 * page took to draw it.
 */
export const LOOK_LAB_STATE = state({ cheapFrames: false, autosave: false, heldDemand: null, milestones: true, frozenClock: 0 });

/**
 * For the presets spec's first visits (#793): `TEST_STATE` with no preset
 * kept, so the page runs the benchmark. Cheap frames keep the frames around
 * it from costing what a player's frames cost in software, which put the
 * first visit near its wait on slow runners. The benchmark itself draws
 * every frame it times, cheap frames or not (render/view.ts).
 */
export const NO_PRESET_STATE = state({ cheapFrames: true, autosave: false, heldDemand: null, milestones: true, frozenClock: null }, ORIGINS, false);

/** For a spec about saving: cheap frames, and the worker's autosave on as a player has it. */
export const SAVING_STATE = state({ cheapFrames: true, autosave: true, heldDemand: null, milestones: true, frozenClock: null });

/** The bar the plan panel's walkthrough holds every demand bar at (M5-05): high, so houses grow in a plan's path within a game day. */
export const PLAN_PANEL_DEMAND = 50;

/** The bar the M2 walkthrough holds every demand bar at (M3-07). */
export const WALKTHROUGH_DEMAND = 25;

/**
 * For the M2 walkthrough (M3-07): the page as a player has it, but with
 * every demand bar held at `WALKTHROUGH_DEMAND`, so all five zones grow on
 * an empty city, houses slowly enough to be seen coming one by one. Against
 * a public BASE_URL its origin gets the switch too, or the bars follow the
 * empty city and step 4 waits in vain for shops and factories (issue #283).
 */
export const HELD_DEMAND_STATE = state(
  { cheapFrames: false, autosave: true, heldDemand: WALKTHROUGH_DEMAND, milestones: true, frozenClock: null },
  REMOTE_ORIGIN === null ? ORIGINS : [...ORIGINS, REMOTE_ORIGIN],
);

/**
 * For the M5.5 walkthrough (#671): every frame drawn as a player's page draws
 * it, the motion clock standing at 0 from the start as the look lab's does,
 * and every demand bar held full, as the lab city was grown, so a lot zoned in
 * step 11 builds within days and step 14 replays the whole log under the same
 * hold. No autosave: the walkthrough saves before its reload. Against a public
 * BASE_URL its origin gets the switch too.
 */
export const M5_5_STATE = state(
  { cheapFrames: false, autosave: false, heldDemand: 100, milestones: true, frozenClock: 0 },
  REMOTE_ORIGIN === null ? ORIGINS : [...ORIGINS, REMOTE_ORIGIN],
);

/**
 * For the M5.6 walkthrough (#829): the M5.5 walkthrough's switch, every frame
 * drawn as a player's page draws it and every demand bar held full, as the
 * walkthrough city was grown, so step 3's lots build within days and step 16
 * replays the whole log under the same hold.
 */
export const M5_6_STATE = M5_5_STATE;

/**
 * For the M5 walkthrough's plan town (#487, steps 1 to 5): the page as a
 * player has it, with every demand bar held at `PLAN_PANEL_DEMAND` as the
 * plan panel's walkthrough holds them, so houses grow in the plan's path
 * within a game day. Against a public BASE_URL its origin gets the switch
 * too, as `HELD_DEMAND_STATE`'s does.
 */
export const M5_PLAN_STATE = state(
  { cheapFrames: false, autosave: true, heldDemand: PLAN_PANEL_DEMAND, milestones: true, frozenClock: null },
  REMOTE_ORIGIN === null ? ORIGINS : [...ORIGINS, REMOTE_ORIGIN],
);

/**
 * For the M5.7 walkthrough (#961): the M5.5 walkthrough's switch, every frame
 * drawn as a player's page draws it, the cars' clock standing until a step
 * drives it, and every demand bar held full, as the walkthrough's towns were
 * grown, so step 3's industry grows within days and step 13 replays the
 * whole log under the same hold.
 */
export const M5_7_STATE = M5_5_STATE;
