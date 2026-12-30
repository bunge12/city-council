// The city the M5 walkthrough (#487) runs its steps 6 to 11 and 14 to 16
// on, built and grown in Node with the sim from commands alone, so a
// replay of its log from the seed gives it again (step 16). The traffic
// overlay's town (traffic-town.ts) with more beside it, on seed 2026:
//
// - A highway on from the north outside connection's stub, then an avenue
//   south into a district of offices, 10 by 4 street blocks at density 3,
//   and one avenue on south of it, `LINK`, the only road into a district of towers, the
//   same size at density 3, 1.6 km south. Every commute crosses it, and it is
//   over capacity in the morning peak.
// - In the gap between the two districts, a street west from `LINK`, with
//   houses along both its sides: the block the elevated road passes over
//   and the tunnel under (step 7), and whose cells step 14 reads.
// - North of the offices, two streets running north to south either side
//   of where a highway drawn east from the fixture's passes: the one it
//   crosses on an overpass and the one its ramp comes down onto (step 6).
//
// The city is credited with every milestone and funded once, before its
// first command, as `replayBase` does again. It grows with every bar held
// full until `HELD_DAYS`, then on its own bars until `GROWN_DAYS`, with the
// daily assignment on, so every period has been routed many times over,
// and is saved paused. A replay holds the bars over the same ticks.

import {
  TIME_BALANCE,
  createState,
  creditMilestones,
  fundCity,
  serialize,
  step,
  submit,
  type SimState,
} from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";

export const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
/**
 * Game days the city grows before it is saved. The towers fill until `LINK`
 * is far past its capacity in the morning peak and the average commute is
 * past `commute.neutralSeconds` in demand.json (600 s since #486), about
 * 14 minutes, so the commute part of the residential bar pulls it down
 * (step 10). At 210 days it was about 4 minutes and the part pushed it up.
 */
export const GROWN_DAYS = 420;
/**
 * The bars are held full until this day, then left to the city. A bar's
 * parts move 5% of the way to their figures a game day (`dailyShare`), and
 * held bars leave the commute part at 0: the last 60 days take it most of
 * the way to its figure, so the page shows it from its first day.
 */
export const HELD_DAYS = 360;
/** The city's funds: a fixture's, not a player's. Two districts of towers and offices are dear, and the walkthrough is about traffic. */
const FUNDS = 1_000_000_000_000;
export const STUB = { x: 5592, z: 200 };
export const GATE = { x: 5592, z: 960 };
export const SPACING = 96;
const COLS = 10;
const ROWS = 4;
export const X0 = GATE.x - (COLS / 2) * SPACING;
/**
 * The gap between the offices' district and the towers'. Past the longest
 * walk from one to the other (M6-07): the nearest zones are more than
 * `longestWalkMetres` / `detourFactor` apart (2000 / 1.3, about 1540 m), so the towers' commutes drive `LINK`:
 * at 300 m most of them walked, and it was nearly empty.
 */
export const GAP = 1600;
/** The offices' district's north edge, and the towers' district's, `GAP` south of the offices' south edge. */
export const OFFICES_Z = GATE.z;
export const OFFICES_SOUTH = OFFICES_Z + ROWS * SPACING;
export const TOWERS_Z = OFFICES_SOUTH + GAP;
export const TOWERS_SOUTH = TOWERS_Z + ROWS * SPACING;
/** The avenue between the two districts. */
export const LINK = { from: { x: GATE.x, z: OFFICES_SOUTH }, to: { x: GATE.x, z: TOWERS_Z } };
/** The houses' street, across the gap from the west edge of the districts to `LINK`. */
export const HOUSE_STREET = { z: (OFFICES_SOUTH + TOWERS_Z) / 2, x0: X0, x1: GATE.x };
/** How deep the houses' ground is on each side of their street, in cells. */
const HOUSE_DEPTH = 4;
/** The lines across the gap the player draws on, each from a grid junction on the offices' south edge to one on the towers' north edge: the elevated road and the tunnel over and under the houses (step 7), and the bypass on open ground east of `LINK` (step 11). */
export const ELEVATED_X = X0 + 3 * SPACING;
export const TUNNEL_X = X0 + SPACING;
export const BYPASS_X = X0 + 8 * SPACING;
/**
 * The highway the fixture builds on from the stub's end, south to where the
 * avenue starts. The stub itself cannot be joined or crossed, and a highway
 * from its end would continue it with the avenue joining along its length,
 * which the PRD's "Where a highway meets another road" refuses; a highway
 * may meet another anywhere, so the player's branches off this one.
 */
export const HIGHWAY_END = { x: STUB.x, z: STUB.z + 200 };
/** The player's highway's line, east from half way along the fixture's, and the two streets across it: the one it passes over and the one its ramp comes down onto. */
export const HIGHWAY_Z = (STUB.z + HIGHWAY_END.z) / 2;
export const OVER_X = STUB.x + 300;
export const FAR_X = STUB.x + 500;
const CROSS_STREET = { north: HIGHWAY_Z - 60, south: HIGHWAY_Z + 160 };

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
}

function grid(state: SimState, z0: number): void {
  send(state, "BuildRoadGrid", {
    origin: { x: X0, z: z0 },
    along: { x: X0 + COLS * SPACING, z: z0 },
    across: { x: X0, z: z0 + ROWS * SPACING },
    depth: SPACING - 12,
    width: SPACING - 12,
    type: "street",
  });
}

function zoneDistrict(state: SimState, z0: number, kind: string): void {
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const bx = X0 + col * SPACING;
      const mid = z0 + row * SPACING + SPACING / 2;
      send(state, "ZoneCells", { zone: kind, density: 3, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] });
    }
  }
}

/** A new city as the fixture starts it, before its first command: credited and funded. A replay of its log starts here too. */
export function replayBase(): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  fundCity(state, FUNDS);
  return state;
}

/** The city, grown and paused. */
export function walkthroughCity(): SimState {
  const state = replayBase();
  holdDemand(FULL_DEMAND, () => {
    send(state, "BuildRoad", { from: STUB, to: HIGHWAY_END, type: "highway" });
    send(state, "BuildRoad", { from: HIGHWAY_END, to: GATE, type: "avenue" });
    grid(state, OFFICES_Z);
    grid(state, TOWERS_Z);
    // In pieces of 400 m, as traffic-town.ts builds it: each piece about as long as the whole avenue was before M6-07.
    for (let z = LINK.from.z; z < LINK.to.z; z += 400) send(state, "BuildRoad", { from: { x: LINK.from.x, z }, to: { x: LINK.from.x, z: Math.min(z + 400, LINK.to.z) }, type: "avenue" });
    send(state, "BuildRoad", { from: { x: HOUSE_STREET.x0, z: HOUSE_STREET.z }, to: { x: HOUSE_STREET.x1, z: HOUSE_STREET.z }, type: "street" });
    for (const x of [OVER_X, FAR_X]) send(state, "BuildRoad", { from: { x, z: CROSS_STREET.north }, to: { x, z: CROSS_STREET.south }, type: "street" });
    zoneDistrict(state, OFFICES_Z, "office");
    zoneDistrict(state, TOWERS_Z, "residential");
    const half = 6 + (HOUSE_DEPTH * 8) / 2;
    // In two halves along the street: a zone stroke is at most 256 m a side.
    const middle = (HOUSE_STREET.x0 + HOUSE_STREET.x1) / 2;
    for (const side of [-1, 1]) {
      for (const [a, b] of [[HOUSE_STREET.x0 + 6, middle], [middle, HOUSE_STREET.x1 - 12]] as const) {
        send(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: a, z: HOUSE_STREET.z + side * half }, to: { x: b, z: HOUSE_STREET.z + side * half }, width: HOUSE_DEPTH * 8 - 2 }] });
      }
    }
    while (state.tick < HELD_DAYS * DAY) step(state);
  });
  while (state.tick < GROWN_DAYS * DAY) step(state);
  send(state, "SetSpeed", { speed: 0 });
  return state;
}

/** The city as a city file, with the state it was made from. */
export function walkthroughCityFile(): { bytes: Uint8Array; state: SimState } {
  const state = walkthroughCity();
  return { bytes: serialize(state), state };
}
