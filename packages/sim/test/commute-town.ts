// The commute town (M5-15, #479): homes and workplaces a long way apart on
// seed 2026's plain south of its north outside connection, joined by one
// avenue and nothing else, so every commute drives along it. A street comes
// in from the connection's stub to the homes' grid at the gate; the avenue
// runs south from the grid's south edge to a grid of offices and shops.
//
// The roads and the zoning are commands. The buildings and the people are
// not grown a game day at a time, which would take game years: the grower
// adds buildings one at a time with its own lot finder, arrivals bring the
// people the room holds, and job matching runs over whole days of slices,
// as the scale cities are filled (scale.ts). Then the city runs as any does.

import { TIME_BALANCE, createState, step, submit, type SimState } from "../src/index";
import { growOne } from "../src/buildings/grower";
import { buildingCount } from "../src/buildings/buildings";
import { findCentre, nextMonth } from "../src/landvalue/land-value";
import { arrive } from "../src/pops/arrivals";
import { matchJobs } from "../src/pops/matching";
import { popIdLimit } from "../src/pops/pops";
import { prepareTravelTimes } from "../src/travel-times";
import { cellsSettled } from "../src/zoning/cell-index";
import { ZONING_BALANCE } from "../src/zoning/balance";
import { credited } from "./credited";
import { funded } from "./funds";

export const STUB = { x: 5592, z: 200 };
export const GATE = { x: 5592, z: 960 };
const SPACING = 96;
/** The homes' grid: `HOME_BLOCKS` blocks a side, its north edge on the gate. */
const HOME_BLOCKS = 6;
/** The avenue's length, from the homes' grid to the workplaces'. */
export const AVENUE_LENGTH = 2000;
/** Where the avenue leaves the homes and where it reaches the workplaces. */
export const AVENUE_NORTH = { x: GATE.x, z: GATE.z + HOME_BLOCKS * SPACING };
export const AVENUE_SOUTH = { x: GATE.x, z: AVENUE_NORTH.z + AVENUE_LENGTH };
/** Where a bypass beside the avenue leaves each grid: their east edges. */
export const BYPASS_NORTH = { x: GATE.x + (HOME_BLOCKS / 2) * SPACING, z: AVENUE_NORTH.z };
export const BYPASS_SOUTH = { x: GATE.x + (HOME_BLOCKS / 2) * SPACING, z: AVENUE_SOUTH.z };

let seq = 0;

/** Sends a command, steps until it applies, and fails if it was refused. */
export function send(state: SimState, type: string, payload: unknown): void {
  const command = { seq: ++seq, playerId: "p1", type, payload };
  const result = submit(state, command);
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
  if (state.log.at(-1)?.seq !== command.seq) throw new Error(`${type} did not apply`);
}

function grid(state: SimState, x: number, z: number, along: number, across: number): void {
  send(state, "BuildRoadGrid", {
    origin: { x, z },
    along: { x: x + along * SPACING, z },
    across: { x, z: z + across * SPACING },
    depth: SPACING - 12,
    width: SPACING - 12,
    type: "street",
  });
}

/** Zones every block of a grid of `along` by `across` blocks at (x, z) as `zone`, at `density`. */
function zone(state: SimState, x: number, z: number, along: number, across: number, kind: string, density: number): void {
  const rects: { from: { x: number; z: number }; to: { x: number; z: number }; width: number }[] = [];
  for (let row = 0; row < across; row++) {
    const mid = z + row * SPACING + SPACING / 2;
    // Two blocks a rectangle: a side is at most `maxRectSide`.
    for (let col = 0; col < along; col += 2) rects.push({ from: { x: x + col * SPACING + 3, z: mid }, to: { x: x + Math.min(along, col + 2) * SPACING - 3, z: mid }, width: SPACING - 6 });
  }
  for (let k = 0; k < rects.length; k += ZONING_BALANCE.maxRectsPerCommand) send(state, "ZoneCells", { zone: kind, density, rects: rects.slice(k, k + ZONING_BALANCE.maxRectsPerCommand) });
}

/**
 * The commute town, filled: homes on the north grid, offices and shops on
 * the south one, every worker who can find a job in one, and the game
 * running at 1x. The avenue carries every commute. Zoned at density 3,
 * unless `density` says otherwise (M5-22, #486).
 */
export function commuteTown(density = 3): SimState {
  const state = credited(funded(createState(2026)));
  send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
  const homesX = GATE.x - (HOME_BLOCKS / 2) * SPACING;
  grid(state, homesX, GATE.z, HOME_BLOCKS, HOME_BLOCKS);
  send(state, "BuildRoad", { from: AVENUE_NORTH, to: AVENUE_SOUTH, type: "avenue" });
  grid(state, homesX, AVENUE_SOUTH.z, HOME_BLOCKS, HOME_BLOCKS);
  while (!cellsSettled(state)) step(state);
  zone(state, homesX, GATE.z, HOME_BLOCKS, HOME_BLOCKS, "residential", density);
  zone(state, homesX, AVENUE_SOUTH.z, HOME_BLOCKS, HOME_BLOCKS - 1, "office", density);
  zone(state, homesX, AVENUE_SOUTH.z + (HOME_BLOCKS - 1) * SPACING, HOME_BLOCKS, 1, "commercial", density);
  while (!cellsSettled(state)) step(state);
  // Zone numbers: 1 residential, 2 commercial, 3 office.
  for (const z of [1, 3, 2]) while (growOne(state, z) >= 0);
  if (buildingCount(state.buildings) <= 50) throw new Error("the commute town did not fill");
  state.centre = { ...findCentre(state), due: nextMonth(state.tick) };
  state.pops.owed = 1_000_000;
  arrive(state);
  state.pops.owed = 0;
  state.stats.year = { births: 0, deaths: 0, arrivals: 0, departures: 0 };
  prepareTravelTimes(state);
  const tick = state.tick;
  const perDay = TIME_BALANCE.ticksPerDay;
  const dayStart = Math.floor((tick + perDay - 1) / perDay) * perDay;
  for (let day = 0; day < 3; day++) {
    state.pops.sweep = popIdLimit(state.pops);
    for (let k = 0; k < perDay; k++) {
      state.tick = dayStart + k;
      matchJobs(state);
    }
  }
  state.tick = tick;
  return state;
}
