// A fixture city with every building type on a lot on one strip (issue
// M2-12), built in Node with the sim and handed to the page as a city file.
//
// It is the zoned road fixture (cell-fixtures.ts), with buildings added
// straight into state the way the grower adds them: each zoned side of a
// street takes the types of its zone and density in turn, each on its
// largest lot that fits, until the side is full. Variants count up, so
// neighbouring buildings of one type use different models.

import { BUILDING_TYPES, CELL_OPEN, ZONING_BALANCE, buildingCount, cellStatuses, serialize, syncCells, typesFor, type SimState } from "../packages/sim/src/index";
import { BUILDING_ABANDONED, BUILDING_ALIVE, BUILDING_VACANT, addBuilding } from "../packages/sim/src/buildings/buildings";
import { countBuilding } from "../packages/sim/src/stats/stats";
import { lotProblem } from "../packages/sim/src/buildings/where";
import { CONSTRUCTION } from "../packages/client/src/render/config";
import { fixtureCity } from "./road-fixtures";

const DEPTH = ZONING_BALANCE.zoneDepthCells;
const DENSITIES = ZONING_BALANCE.densities.length;
const PAIRS = ZONING_BALANCE.zones.length * DENSITIES;

/**
 * Zones every open cell of `state`, each side of each segment to its full
 * depth with the next of the fifteen zone and density pairs, starting at
 * pair `from`, or with the next of `pairs` when given: a pair is
 * `zone index * densities + density - 1`.
 */
export function zoneSides(state: SimState, from = 0, pairs?: readonly number[]): void {
  syncCells(state);
  const status = cellStatuses(state);
  const { offset, zone, density } = state.cells;
  let pair = from;
  for (let seg = 0; seg + 1 < offset.length; seg++) {
    const start = offset[seg] ?? 0;
    const end = offset[seg + 1] ?? 0;
    if (end === start) continue;
    for (const s of [0, 1]) {
      const p = pairs ? (pairs[pair++ % pairs.length] ?? 0) : pair++ % PAIRS;
      for (let i = start; i < end; i++) {
        if ((Math.floor((i - start) / DEPTH) & 1) !== s || status[i] !== CELL_OPEN) continue;
        zone[i] = 1 + Math.floor(p / DENSITIES);
        density[i] = 1 + (p % DENSITIES);
      }
    }
  }
}

/** Adds buildings along every zoned side of `state`. Returns how many of each type, by type index. */
export function buildEverySide(state: SimState): number[] {
  syncCells(state);
  const { offset, zone, density } = state.cells;
  const counts = new Array<number>(BUILDING_TYPES.length).fill(0);
  let variant = 0;
  for (let seg = 0; seg + 1 < offset.length; seg++) {
    const start = offset[seg] ?? 0;
    const places = ((offset[seg + 1] ?? 0) - start) / (2 * DEPTH);
    for (const side of [0, 1]) {
      for (let place = 0; place < places; place++) {
        const slot = start + (place * 2 + side) * DEPTH;
        const z = zone[slot] ?? 0;
        const d = density[slot] ?? 0;
        if (z === 0 || d === 0) continue;
        const types = typesFor(z, d);
        // Each type in turn, the least placed first and then the largest, on its largest lot that fits here.
        const area = (t: (typeof types)[number]) => t.width[1] * t.depth[1];
        const order = [...types].sort((a, b) => (counts[a.index] ?? 0) - (counts[b.index] ?? 0) || area(b) - area(a));
        done: for (const type of order) {
          // A through-lot needs a second strip behind this one; through-lots.spec.ts draws those.
          if (type.throughLot) continue;
          for (let w = type.width[1]; w >= type.width[0]; w--) {
            for (let dep = type.depth[1]; dep >= type.depth[0]; dep--) {
              const shape = { first: { seg, side, place, dir: 0 }, width: w, depth: dep, back: null };
              if (lotProblem(state, shape, type.zoneNumber, type.density) !== null) continue;
              const residents = type.residents[0];
              const lot = { firstSeg: seg, firstSide: side, firstPlace: place, dir: 0, width: w, depth: dep, backSeg: 0, backSide: 0, backPlace: 0, backDir: 0, backDepth: 0 };
              addBuilding(state, { ...lot, type: type.index, residents, variant: variant++ % 256 });
              counts[type.index] = (counts[type.index] ?? 0) + 1;
              break done;
            }
          }
        }
      }
    }
  }
  return counts;
}

/**
 * Moves `state` on past the construction animation (issue 136), so the
 * buildings a fixture put in straight are drawn finished when it opens.
 * The tick alone moves: nothing steps, and no job in flight is left to land in the past.
 */
export function finishConstruction(state: SimState): void {
  state.tick += CONSTRUCTION.ticks;
  // The days in between never ran, so neither do the jobs started before them: the daily assignment (#478) would land in the past.
  state.jobs = { ...state.jobs, flight: [] };
}

/** Where the pairs start, picked so every type finds a lot on the fixture's streets. */
const PAIRS_FROM = 0;

/** The zoned road fixture with buildings of every type along its streets. */
export function builtFixtureCity(): { bytes: Buffer; state: SimState; counts: number[]; buildings: number } {
  const { state } = fixtureCity();
  zoneSides(state, PAIRS_FROM);
  const counts = buildEverySide(state);
  finishConstruction(state);
  // Saved paused: a building the grower adds during a test would change the counts and the screenshots.
  state.speed = 0;
  return { bytes: Buffer.from(serialize(state)), state, counts, buildings: buildingCount(state.buildings) };
}

/** The zone and density pairs of a downtown: residential, commercial, office and mixed, all at the top density. */
const DOWNTOWN = ["residential", "commercial", "office", "mixed"].map((id) => ZONING_BALANCE.zones.findIndex((z) => z.id === id) * DENSITIES + DENSITIES - 1);

/**
 * The road fixture zoned as a downtown (issue #137): every side at the top
 * density of a zone that builds towers, with buildings along every side,
 * so towers, slabs and podiums of every model stand side by side.
 */
export function downtownFixtureCity(): { bytes: Buffer; state: SimState; counts: number[]; buildings: number } {
  const { state } = fixtureCity();
  zoneSides(state, 0, DOWNTOWN);
  const counts = buildEverySide(state);
  finishConstruction(state);
  state.speed = 0;
  return { bytes: Buffer.from(serialize(state)), state, counts, buildings: buildingCount(state.buildings) };
}

/** The zone and density pair of R1: residential at the lowest density. */
const R1 = ZONING_BALANCE.zones.findIndex((z) => z.id === "residential") * DENSITIES;

/**
 * The road fixture zoned R1 on every side (issue #503), with buildings along
 * every side: a neighbourhood of houses and plexes, as a player's R1 grows.
 */
export function r1FixtureCity(): { bytes: Buffer; state: SimState; counts: number[]; buildings: number } {
  const { state } = fixtureCity();
  zoneSides(state, 0, [R1]);
  const counts = buildEverySide(state);
  finishConstruction(state);
  state.speed = 0;
  return { bytes: Buffer.from(serialize(state)), state, counts, buildings: buildingCount(state.buildings) };
}

/**
 * Sets live building `id` vacant or abandoned, or back in use, as of the
 * state's tick, the way the vacancy check does (M3-24): out of the running
 * totals as it was and back in as it is, so an abandoned building's room
 * and jobs leave them and a loaded save's recount agrees. Nobody may live
 * or work in it.
 */
export function setBuildingUse(state: SimState, id: number, use: "inUse" | "vacant" | "abandoned"): void {
  countBuilding(state, id, -1);
  state.buildings.flags[id] = BUILDING_ALIVE | (use === "vacant" ? BUILDING_VACANT : use === "abandoned" ? BUILDING_ABANDONED : 0);
  state.buildings.statusSince[id] = state.tick;
  countBuilding(state, id, 1);
}
