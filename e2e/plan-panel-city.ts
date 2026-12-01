// The town the plan panel's walkthrough opens (M5-05), built in Node with
// the sim and handed to the page as a city file. The M5 close-out's
// walkthrough (#487) opens it too for its steps 1 to 5.
//
// On seed 2026's dry, flat square (road-fixtures.ts, `FLAT`):
//
// - Main street runs east along z = 4600 from x = 4200 to 4584. Its north
//   side has a house on every two cells from x = 4200 to 4392, four cells
//   deep, with a household in each.
// - Its north side from x = 4440 to 4584 is zoned for houses and empty:
//   the ground the first plan's east avenue crosses, where a house grows
//   while the plan waits.
// - The back street runs east along z = 4480 from x = 4440 to 4680, empty
//   and unzoned: the street the first plan upgrades.
// - Main street's south side and the back street's south side are left
//   unzoned: the walkthrough zones them itself, under the second plan's
//   reserved corridor and beside it.
//
// The city is credited with every milestone and funded, and saved paused,
// so nothing grows until the walkthrough runs it.

import { BUILDING_TYPES, POPS_BALANCE, cellAt, createState, creditMilestones, fundCity, serialize, syncCells, type SimState } from "../packages/sim/src/index";
import { addBuilding } from "../packages/sim/src/buildings/buildings";
import { lotProblem } from "../packages/sim/src/buildings/where";
import { addPop } from "../packages/sim/src/pops/pops";
import { finishConstruction } from "./building-fixtures";
import { SEED, buildRoads } from "./road-fixtures";

export { SEED };

const CELL = 8;
/** Main street's line, and where it starts and ends. */
export const MAIN = { z: 4600, x0: 4200, x1: 4584 };
/** The back street the first plan upgrades. */
export const BACK = { z: 4480, x0: 4440, x1: 4680 };
/** Where the houses stand on main street's north side, and where the empty zoned ground is. */
export const HOUSES = { x0: 4200, x1: 4392 };
export const EMPTY = { x0: 4440, x1: 4584 };

/**
 * The first plan: an avenue north to south through the houses, one through
 * the empty zoned ground, the back street upgraded to an avenue, and an
 * avenue on open ground south of the town that nothing stands in the way of.
 */
export const PLAN_ONE = {
  throughHouses: { from: [4296, 4520], to: [4296, 4680] },
  throughEmpty: { from: [4512, 4520], to: [4512, 4680] },
  /** A point on the back street, to pick it with the upgrade tool. */
  upgrade: [4560, 4480],
  openGround: { from: [4200, 4740], to: [4360, 4740] },
} as const;

/** The second plan: the same avenue on another route, east to west along main street's south side, through the lots there. */
export const PLAN_TWO = { from: [4440, 4632], to: [4584, 4632] } as const;

/** The ground the walkthrough zones once the second plan is reserved: main street's south side under it, and the back street's south side beside it. */
export const ZONE_UNDER_PLAN_TWO = { from: { x: EMPTY.x0 + 2, z: MAIN.z + 29 }, to: { x: EMPTY.x1 - 2, z: MAIN.z + 29 }, width: 44 };
export const ZONE_BESIDE = { from: { x: BACK.x0 + 2, z: BACK.z + 29 }, to: { x: BACK.x1 - 2, z: BACK.z + 29 }, width: 44 };

/** The centre of cell `k` back from main street's north side, `p` cells east of its start. */
const northCell = (p: number, k: number): [number, number] => [MAIN.x0 + CELL * p + CELL / 2, MAIN.z - 5 - CELL * k - CELL / 2];

/** The town, as a state to read and as the bytes of its city file. */
export function planTown(): { state: SimState; bytes: Uint8Array } {
  const state = createState(SEED);
  creditMilestones(state);
  buildRoads(state, [
    [[MAIN.x0, MAIN.z], [MAIN.x1, MAIN.z], "street"],
    [[BACK.x0, BACK.z], [BACK.x1, BACK.z], "street"],
  ]);
  syncCells(state);
  const zone = (p0: number, p1: number) => {
    for (let p = p0; p < p1; p++) {
      for (let k = 0; k < 6; k++) {
        const [x, z] = northCell(p, k);
        const cell = cellAt(state, x, z);
        if (!cell) continue;
        state.cells.zone[cell.index] = 1;
        state.cells.density[cell.index] = 1;
      }
    }
  };
  zone(0, (HOUSES.x1 - MAIN.x0) / CELL);
  zone((EMPTY.x0 - MAIN.x0) / CELL, (EMPTY.x1 - MAIN.x0) / CELL);
  const type = BUILDING_TYPES.findIndex((t) => t.id === "single-family-home");
  for (let p = 0; p + 1 < (HOUSES.x1 - MAIN.x0) / CELL; p += 2) {
    const [x, z] = northCell(p, 0);
    const cell = cellAt(state, x, z);
    if (!cell) continue;
    const shape = { first: { seg: cell.segment, side: cell.side, place: cell.place, dir: 0 }, width: 2, depth: 4, back: null };
    if (lotProblem(state, shape, 1, 1) !== null) continue;
    const lot = { firstSeg: cell.segment, firstSide: cell.side, firstPlace: cell.place, dir: 0, width: 2, depth: 4, backSeg: 0, backSide: 0, backPlace: 0, backDir: 0, backDepth: 0 };
    const home = addBuilding(state, { ...lot, type, residents: 3, variant: p * 7 });
    addPop(state, { home, size: 2, education: 1, wealth: 1, children: 0, satisfaction: 100, graceDays: POPS_BALANCE.newcomer.graceDays });
  }
  finishConstruction(state);
  // Enough for the plans the walkthrough builds, and not so much that a figure reads as a rounding of it.
  fundCity(state, 25_000_000);
  state.speed = 0;
  return { state, bytes: serialize(state) };
}
