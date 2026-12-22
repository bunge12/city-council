// The city the M5.6 walkthrough (#829) runs on, built and grown in Node with
// the sim, on seed 2026. Every road and zone after its first save is a
// command, so step 16 replays the page's log from that save.
//
// It starts from a save written before M5.6-14 (#825): a highway from
// (4600, 1500) to (6400, 1500) and one ending on it at the same level from
// (5500, 2400), which no command may build any more (the PRD's "Two highways
// meeting on one level"). packages/client/test/same-level-saves.ts says how
// it was made. On top of it, from commands:
//
// - `ELEVATED`, a highway east to west along z = 3300 that climbs to the
//   first elevated level west of `DIAMOND_X` and comes down east of
//   `CROSS_X`. A street crosses under it at `DIAMOND_X` (step 8's diamond),
//   and a highway on the ground crosses under it at `CROSS_X` (step 11's
//   cloverleaf), running on south past `MAKE_Z`, where step 10's new highway
//   ends on it.
// - The four-way junction of streets at `FOUR_WAY` (step 13's roundabout).
// - `HOUSES`, a street with houses on both sides (step 5's widening), and
//   `AVENUE`, an avenue with buildings on both sides.
// - A highway ending at `SPLIT`, where step 6 splits it into two one-way
//   highways.
//
// The houses and the avenue's buildings grow with every demand bar held
// full, as the walkthrough's page holds them, and the city is saved paused.

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { TIME_BALANCE, creditMilestones, deserialize, fundCity, serialize, step, submit, type SimState } from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";

export const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
/** Game days the houses and the avenue's buildings grow before the city is saved. */
export const GROWN_DAYS = 40;
const FUNDS = 1_000_000_000;

/** Where the T's ending highway meets the through one, as the save has them. */
export const T_JUNCTION = { x: 5500, z: 1500 };
/** The elevated highway's line, and where the street and the ground highway pass under it. */
export const ELEVATED_Z = 3300;
export const DIAMOND_X = 4600;
export const CROSS_X = 5500;
/** How far the street under the highway runs each way from it. */
export const DIAMOND_STREET = 400;
/** The ground highway runs from `CROSS_NORTH` to `CROSS_SOUTH` along `CROSS_X`; step 10 ends a new highway on it at `MAKE_Z`. */
export const CROSS_NORTH = 2700;
export const CROSS_SOUTH = 4700;
export const MAKE_Z = 4150;
/** The four streets' junction. */
export const FOUR_WAY = { x: 4400, z: 4700 };
/** The street of houses and the avenue, west to east. */
export const HOUSES = { x0: 3950, x1: 4190, z: 4250 };
export const AVENUE = { x0: 3950, x1: 4190, z: 4000 };
/** The street from the north outside connection's stub: south, west north of the T, and south to `LANE_SOUTH`, in straight runs. */
export const LANE_X = 3850;
export const LANE_SOUTH = 4450;
const NORTH_STUB = { x: 5592, z: 200 };
const LANE: readonly (readonly [{ x: number; z: number }, { x: number; z: number }])[] = [
  [NORTH_STUB, { x: NORTH_STUB.x, z: 1200 }],
  [{ x: NORTH_STUB.x, z: 1200 }, { x: LANE_X, z: 1200 }],
  [{ x: LANE_X, z: 1200 }, { x: LANE_X, z: AVENUE.z }],
  [{ x: LANE_X, z: AVENUE.z }, { x: LANE_X, z: HOUSES.z }],
  [{ x: LANE_X, z: HOUSES.z }, { x: LANE_X, z: LANE_SOUTH }],
];
/** The end of the highway step 6 splits. */
export const SPLIT = { x: 4200, z: 2800 };

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`fixture ${type} ${JSON.stringify(payload)} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}

const at = (x: number, z: number) => ({ x, z });

/** The save from before the same-level rule, credited with every milestone and funded: step 16 replays the page's log from here. */
export function replayBase(): SimState {
  const bytes = new Uint8Array(gunzipSync(readFileSync(new URL("../packages/client/test/fixtures/same-level-t.bin.gz", import.meta.url))));
  const { state } = deserialize(bytes);
  creditMilestones(state);
  fundCity(state, FUNDS);
  return state;
}

/** The walkthrough city, grown and paused. */
export function walkthroughCity(): SimState {
  seq = 0;
  const state = replayBase();
  holdDemand(FULL_DEMAND, () => {
    send(state, "SetSpeed", { speed: 1 });
    send(state, "BuildRoad", { from: at(DIAMOND_X - 700, ELEVATED_Z), to: at(DIAMOND_X - 300, ELEVATED_Z), type: "highway", level: "ground", toLevel: "elevated1" });
    send(state, "BuildRoad", { from: at(DIAMOND_X - 300, ELEVATED_Z), to: at(CROSS_X + 500, ELEVATED_Z), type: "highway", level: "elevated1" });
    send(state, "BuildRoad", { from: at(CROSS_X + 500, ELEVATED_Z), to: at(CROSS_X + 900, ELEVATED_Z), type: "highway", level: "elevated1", toLevel: "ground" });
    send(state, "BuildRoad", { from: at(DIAMOND_X, ELEVATED_Z - DIAMOND_STREET), to: at(DIAMOND_X, ELEVATED_Z + DIAMOND_STREET), type: "street" });
    send(state, "BuildRoad", { from: at(CROSS_X, CROSS_NORTH), to: at(CROSS_X, CROSS_SOUTH), type: "highway" });
    for (const [dx, dz] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ] as const) {
      send(state, "BuildRoad", { from: FOUR_WAY, to: at(FOUR_WAY.x + 200 * dx, FOUR_WAY.z + 200 * dz), type: "street" });
    }
    // A street in from the north outside connection's stub, west north of the T and south past the west ends of the avenue, the houses and step 3's road, so people move in.
    for (const [from, to] of LANE) for (let k = 0; k < 8; k++) {
      const f = (n: number) => at(Math.round(from.x + ((to.x - from.x) * n) / 8), Math.round(from.z + ((to.z - from.z) * n) / 8));
      send(state, "BuildRoad", { from: f(k), to: f(k + 1), type: "street" });
    }
    for (const z of [AVENUE.z, HOUSES.z, LANE_SOUTH]) send(state, "BuildRoad", { from: at(LANE_X, z), to: at(AVENUE.x0, z), type: "street" });
    send(state, "BuildRoad", { from: at(HOUSES.x0, HOUSES.z), to: at(HOUSES.x1, HOUSES.z), type: "street" });
    send(state, "BuildRoad", { from: at(AVENUE.x0, AVENUE.z), to: at(AVENUE.x1, AVENUE.z), type: "avenue" });
    send(state, "BuildRoad", { from: at(SPLIT.x - 300, SPLIT.z), to: SPLIT, type: "highway" });
    // Each side of the houses' street and of the avenue, 4 cells deep, a few metres in from each end.
    for (const side of [-1, 1]) {
      send(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: at(HOUSES.x0 + 6, HOUSES.z + side * 22), to: at(HOUSES.x1 - 6, HOUSES.z + side * 22), width: 30 }] });
      send(state, "ZoneCells", { zone: "commercial", density: 2, rects: [{ from: at(AVENUE.x0 + 6, AVENUE.z + side * 25), to: at(AVENUE.x1 - 6, AVENUE.z + side * 25), width: 30 }] });
    }
    while (state.tick < GROWN_DAYS * DAY) step(state);
  });
  send(state, "SetSpeed", { speed: 0 });
  return state;
}

let made: { bytes: Uint8Array; state: SimState } | null = null;

/** The city as a city file, with the state it was made from: made once a process, and the same bytes each time. */
export function walkthroughCityFile(): { bytes: Uint8Array; state: SimState } {
  if (!made) {
    const state = walkthroughCity();
    made = { bytes: serialize(state), state };
  }
  return made;
}
