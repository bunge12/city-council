// The towns the M5.7 walkthrough (#961) runs on, built and grown in Node
// with the sim from commands on seed 2026, every milestone credited and
// every demand bar held full, as the walkthrough's page holds them.
//
// - The trade town: a street in from the north outside connection's stub to
//   a quarter of 4 by 4 street blocks, homes and shops in its middle rows,
//   offices on its south row and its north row left empty. It has no
//   industry, so its shops import every load of goods. Steps 1 to 3.
// - The industry town: the same commands, then the empty north row zoned
//   industrial at density 2 and grown on, so its plants and factories make
//   more goods than its shops take and it exports the rest. Steps 4 to 6 and
//   11 to 13; step 13 replays the page's log from a new city.
// - The jammed district is the traffic overlay's town (traffic-town.ts):
//   offices and towers at density 3 joined by one avenue, far over capacity
//   in the morning peak. Steps 7 to 10.
// - A version 52 save: the trade town with two blocks of its north row zoned
//   industrial and grown with the daily assignment off, so the grower never
//   sees a landing and builds factories only, as the builds before materials
//   plants did, then written at version 52 as those builds wrote it. Step 13.

import { TIME_BALANCE, TRAFFIC_BALANCE, createState, creditMilestones, serialize, step, submit, type SimState } from "../packages/sim/src/index";
import { withoutTrade } from "../packages/sim/test/before-trade";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";

export const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
/** The north outside connection's stub end, and where the street in from it meets the quarter's north edge. */
export const STUB = { x: 5592, z: 200 };
export const GATE = { x: 5592, z: 960 };
export const SPACING = 96;
/** The quarter's north-west corner. */
export const X0 = GATE.x - 2 * SPACING;
export const Z0 = GATE.z;
/** The quarter's blocks, rows north to south: r homes, c shops, o offices, _ left empty. */
const MAP = ["____", "rcrr", "rrcr", "oooo"];
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };
/** The row left for industry, and the industry town's density there. */
export const INDUSTRY_ROW = 0;
const INDUSTRY_DENSITY = 2;
/** The street along the quarter's north edge, which only the industry row fronts, and the one along its south edge, which only the offices do. */
export const NORTH_EDGE_Z = Z0;
export const SOUTH_EDGE_Z = Z0 + 4 * SPACING;
/** The day the trade town is saved on: the first month closes on day 31, so step 3's month with industry is the next. */
export const TRADE_DAYS = 30;
/** The day the industry town is saved on. */
export const INDUSTRY_DAYS = 45;

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`fixture ${type} ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

/** Zones block (col, row) of the quarter with `zone` at `density`: its whole block, a few metres in from its streets. */
export function blockZone(col: number, row: number, zone: string, density = 1): { zone: string; density: number; rects: { from: { x: number; z: number }; to: { x: number; z: number }; width: number }[] } {
  const bx = X0 + col * SPACING;
  const mid = Z0 + row * SPACING + SPACING / 2;
  return { zone, density, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] };
}

/** A new city as every walkthrough town starts: seed 2026 with its milestones credited. Step 13 replays the page's log onto it. */
export function townBase(): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  return state;
}

/** The trade town's commands and growth, up to day `TRADE_DAYS`, running. */
function tradeTown(): SimState {
  seq = 0;
  const state = townBase();
  send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
  send(state, "BuildRoadGrid", { origin: { x: X0, z: Z0 }, along: { x: X0 + 4 * SPACING, z: Z0 }, across: { x: X0, z: Z0 + 4 * SPACING }, depth: SPACING - 12, width: SPACING - 12, type: "street" });
  MAP.forEach((line, row) => [...line].forEach((letter, col) => LETTER[letter] && send(state, "ZoneCells", blockZone(col, row, LETTER[letter] ?? ""))));
  while (state.tick < TRADE_DAYS * DAY) step(state);
  return state;
}

function paused(state: SimState): SimState {
  send(state, "SetSpeed", { speed: 0 });
  return state;
}

const made = new Map<string, Uint8Array>();
function file(name: string, build: () => SimState): Uint8Array {
  let bytes = made.get(name);
  if (!bytes) {
    bytes = holdDemand(FULL_DEMAND, () => serialize(build()));
    made.set(name, bytes);
  }
  return bytes;
}

/** The trade town as a city file, paused: made once a process, and the same bytes each time. */
export const tradeTownFile = (): Uint8Array => file("trade", () => paused(tradeTown()));

/** The industry town as a city file, paused. */
export const industryTownFile = (): Uint8Array =>
  file("industry", () => {
    const state = tradeTown();
    for (let col = 0; col < 4; col++) send(state, "ZoneCells", blockZone(col, INDUSTRY_ROW, "industrial", INDUSTRY_DENSITY));
    while (state.tick < INDUSTRY_DAYS * DAY) step(state);
    return paused(state);
  });

/** The version 52 save, running, and the blocks of the industry row it leaves unzoned for the page to zone. */
export const VERSION_52_FREE_COLS = [2, 3];
export const versionFiftyTwoFile = (): Uint8Array =>
  file("v52", () => {
    const job = TRAFFIC_BALANCE.assignment;
    const was = job.enabled;
    job.enabled = false;
    try {
      const state = tradeTown();
      for (let col = 0; col < 4; col++) if (!VERSION_52_FREE_COLS.includes(col)) send(state, "ZoneCells", blockZone(col, INDUSTRY_ROW, "industrial"));
      while (state.tick < (TRADE_DAYS + 10) * DAY) step(state);
      return withoutTrade(state, 52);
    } finally {
      job.enabled = was;
    }
  });
