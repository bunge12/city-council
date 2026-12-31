import type { Expropriation } from "./economy/compensation";
import { BALANCE_STAMP } from "./balance-stamp";
import { createBuildings, type BuildingState } from "./buildings/buildings";
import type { Command } from "./commands";
import { createCentre, type CentreState } from "./landvalue/centre";
import { createDemand, type DemandState } from "./demand/demand";
import { createBudget, type BudgetState } from "./economy/budget";
import type { LogEntry } from "./log";
import { createPlans, type PlanState } from "./plans/plans";
import { createPops, type PopState } from "./pops/pops";
import { createJobs, type JobsState } from "./jobs/jobs";
import { createTraffic, type TrafficState } from "./traffic/traffic";
import { createMilestones } from "./progression/milestones";
import { createStats, type StatsState } from "./stats/stats";
import { seedRng } from "./rng";
import { placeConnections } from "./roads/connections";
import { createRoadNetwork, type RoadNetwork } from "./roads/network";
import { terrainOf } from "./terrain/cache";
import type { TravelGraph, TravelLast } from "./travel-times";
import type { UndoRecord } from "./undo";
import { unzonedCells, type CellState } from "./zoning/cells";
import { createStops, type StopState } from "./transit/stops";
import { createLines, type LineState } from "./transit/lines";
import { createLinePaths, type LinePathState } from "./transit/line-paths";
import { createBusTrips, type BusTripState } from "./transit/bus-trips";
import { createLineCrowds, type LineCrowdState } from "./transit/crowding";
import { createBikeTrips, type BikeTripState } from "./traffic/cycling";

/**
 * Shape version of SimState. Any change to the shape bumps this and ships a
 * migration with a test (CLAUDE.md rule 11).
 */
export const SNAPSHOT_VERSION = 68;

/** The two kinds of industrial building (M5.7-05): a materials plant and a factory. */
export type IndustryKind = "plant" | "factory";

/** Game speeds. The number is how many ticks run per 100 ms of real time. */
export const SPEEDS = [0, 1, 2, 4] as const;
export type Speed = (typeof SPEEDS)[number];

/**
 * The whole city. Plain fields and typed arrays only, so it serialises at
 * every tick (CLAUDE.md rule 7).
 */
export interface SimState {
  /** Snapshot shape version. */
  version: number;
  /** Ticks advanced since the city was created. */
  tick: number;
  /** The 32-bit seed the city was created from. */
  seed: number;
  /** xoshiro128** state, advanced in place by the functions in rng.ts. */
  rng: Uint32Array;
  /** Current game speed: 0 is paused, otherwise 1x, 2x or 4x. */
  speed: Speed;
  /** Commands accepted by `submit`, applied in order at the next `step`. */
  pending: Command[];
  /**
   * Activity log: every applied command, oldest first. Capped at
   * LOG_LIVE_LIMIT entries; older ones leave live state a page at a time.
   */
  log: LogEntry[];
  /** How many entries have left live state. `log[0]` is entry `logOffset`. */
  logOffset: number;
  /** The road graph: road, rail and path nodes and segments. */
  roads: RoadNetwork;
  /**
   * Every player's undo records, oldest first, the players interleaved in
   * the order their commands applied. Replaced, never changed in place.
   */
  undo: UndoRecord[];
  /**
   * The outside connections' edge nodes, in the order they were placed
   * (roads/connections.ts). Each has one fixed highway stub; the stub's
   * other end is where the player builds from. Never changes after the
   * city is created.
   */
  connections: Int32Array;
  /**
   * The stamp of the balance files the city was created under
   * (balance-stamp.ts). Never changes. Empty for a city saved before
   * version 8, whose balance is not known.
   */
  balance: string;
  /**
   * The zone and density of every zoning cell, laid out by segment
   * (zoning/cells.ts). Where each cell is and whether it is blocked are
   * derived (zoning/cell-index.ts). The step lays these out again after
   * every command that changes the roads.
   */
  cells: CellState;
  /**
   * The tick from which the sim may read which cells are blocked. A change
   * of roads too big to walk in one tick settles over the ticks up to this
   * one (zoning/cell-index.ts). At or below `tick` when nothing is settling.
   */
  cellsReadyAt: number;
  /**
   * How many commands that read the cells (`readsCells` in commands.ts)
   * applied on this tick while the game ran. At `cellCommandsPerTick` the
   * rest wait for the next tick (M2 review, #147). In state, and reset when
   * the tick advances, so a replay, which applies a tick's log in one step,
   * agrees with a host that applied it over several paused steps.
   */
  cellReads: number;
  /**
   * Every building, in flat arrays by id (buildings/buildings.ts). Which
   * building stands on each cell is derived (buildings/where.ts).
   */
  buildings: BuildingState;
  /**
   * Every pop, in flat arrays by id, and the daily sweep's cursor
   * (pops/pops.ts, M3-03). Who lives and works where is derived
   * (pops/where.ts).
   */
  pops: PopState;
  /**
   * The city centre land value measures from, and when it is worked out
   * again (landvalue/land-value.ts, M3-13). Land value itself is derived.
   */
  centre: CentreState;
  /**
   * The running totals, the highest population, the yearly counts and the
   * monthly history (stats/stats.ts, M3-04). Adjusted where pops and
   * buildings change, never recounted in a tick.
   */
  stats: StatsState;
  /**
   * The tick from which the sim may read the travel times between zones. A
   * change of roads gives the table the ticks up to this one to be rebuilt
   * in (travel-times.ts). At or below `tick` when nothing is being rebuilt.
   */
  travelReadyAt: number;
  /**
   * The four demand bars and their parts (demand/demand.ts, M3-06),
   * recomputed from the running totals on each game day's first tick.
   */
  demand: DemandState;
  /**
   * Buildings redevelopment has replaced or cleared since the game day's
   * first tick (buildings/redevelop.ts, M3-14), held to `perDayMax` in
   * demand.json. Set to 0 on each day's first tick.
   */
  redevelopedToday: number;
  /**
   * The last whole travel-time table, held from a change of roads until the
   * rebuild it starts is ready, so job matching can read it meanwhile
   * (travel-times.ts, #313). Null at other times.
   */
  travelLast: TravelLast | null;
  /**
   * The treasury, the month's ledger and the month before's, the four tax
   * rates (economy/budget.ts, M4-02), and the five development charges
   * (M4-08), and the open loans (M4-11). Only `moveMoney` writes the
   * treasury or the ledger. A new city starts with the starting grant on
   * the grants line.
   */
  budget: BudgetState;
  /**
   * Whole dollars each live log entry's command took from the treasury,
   * below zero for one that paid in: `logSpent[i]` belongs to `log[i]`, and
   * pages out with it (log.ts, M4-03). Beside the log and not in its
   * entries, since the log is the replay input and this is a result.
   */
  logSpent: number[];
  /**
   * Every occupied building the city cleared in the last game year, oldest
   * first: the tick, its lot's centre, the people and jobs displaced and
   * the player (economy/compensation.ts, M4-09). Held to
   * `expropriationsMax`. Replaced, never changed in place.
   */
  expropriations: Expropriation[];
  /**
   * One entry per population milestone reached, in the order of
   * progression.json, the tick each was reached on, or -1 for one credited
   * without its grant (progression/milestones.ts, M4-12). Milestones rise
   * in population, so these are always the first few. What they unlock is
   * derived. Replaced, never changed in place.
   */
  milestones: Int32Array;
  /**
   * Every plan of road changes not yet built, and its items, in flat rows
   * by id (plans/plans.ts, M5-01). Changed only by the plan commands, and
   * replaced, never changed in place.
   */
  plans: PlanState;
  /**
   * The background jobs in flight, each with its start and land tick, and
   * the test job's request and last result (jobs/jobs.ts, M5-11). Replaced,
   * never changed in place.
   */
  jobs: JobsState;
  /**
   * The traffic on the roads: each segment's volume, freight, congested
   * time and the time the last pass routed on in each period and direction
   * (#568), as the last assignment landed them, and the tick each segment
   * last changed (traffic/traffic.ts, M5-13). Replaced, never changed in
   * place.
   */
  traffic: TrafficState;
  /**
   * By edge, `2 * seg + dir` (#568): the congested seconds of each road
   * segment at the morning peak each way, copied when the travel table's last rebuild started, which
   * its rows read (travel-times.ts, M5-15). Null for a city that has started
   * no rebuild since version 46, which reads free-flow times. Replaced,
   * never changed in place.
   */
  travelBasis: Float32Array | null;
  /**
   * The tick the travel table's last rebuild started on, -1 for none since
   * version 50 (travel-times.ts, #605). A change of roads in its start
   * steps, from that tick to `START_STEPS` after it, starts it again; one
   * after them, while it runs, marks it dirty.
   */
  travelStart: number;
  /**
   * A change of roads came while the rebuild ran (#605). The rebuild goes on
   * building the table for the roads it started from, and on its ready tick
   * a new one starts from the roads as they are.
   */
  travelDirty: boolean;
  /**
   * While the rebuild is dirty, a copy of the road graph it builds on,
   * compacted from the roads it began from (travel-times.ts, #605): a city
   * saved, loaded or copied from here has only the roads as they are now,
   * and builds the table from this. Null otherwise. Replaced, never changed
   * in place.
   */
  travelGraph: TravelGraph | null;
  /**
   * The kind of industrial building the grower built last (M5.7-06,
   * buildings/grower.ts `industryKind`): it builds that kind again while the
   * city's imports of raw materials and of goods are within a margin of
   * each other. A factory in a new city.
   */
  lastIndustry: IndustryKind;
  /**
   * Every bus stop, in flat arrays by stop id (transit/stops.ts, M6-03).
   * Changed by `PlaceStop` and `RemoveStop`, and after any command that
   * removed or changed a road under a stop. Replaced, never changed in
   * place.
   */
  stops: StopState;
  /**
   * Every bus line, in flat arrays by line id (transit/lines.ts, M6-04).
   * Changed by the line commands, and when a stop a line runs through goes
   * or an undo puts it back. Replaced, never changed in place.
   */
  lines: LineState;
  /**
   * Each line's path, the ride time of each hop by period and the start of
   * the job they came from (transit/line-paths.ts, M6-08). Written only by
   * the assignment's landing. Replaced, never changed in place.
   */
  linePaths: LinePathState;
  /**
   * The trips by bus between traffic zones a day and the people boarding,
   * leaving and changing at each stop (transit/bus-trips.ts, M6-09). Written
   * only by the assignment's landing. Replaced, never changed in place.
   */
  busTrips: BusTripState;
  /**
   * Each line's crowding and the extra wait a full line gains
   * (transit/crowding.ts, M6-10). Written only by the assignment's landing.
   * Replaced, never changed in place.
   */
  lineCrowds: LineCrowdState;
  /**
   * The trips by bike between traffic zones a day (traffic/cycling.ts,
   * M6-11). Written only by the assignment's landing. Replaced, never
   * changed in place.
   */
  bikeTrips: BikeTripState;
}

/**
 * A new city from a 32-bit unsigned integer seed: no roads but its outside
 * connections, placed from the seed. Generates the terrain for the seed, if
 * it is not cached, to place them.
 */
export function createState(seed: number): SimState {
  const state = createBareState(seed);
  state.connections = placeConnections(state.roads, terrainOf(seed), seed);
  state.cells = unzonedCells(state.roads);
  // Its stubs, stamped 0 like every segment no command has touched.
  state.traffic = createTraffic(state.roads.segFlags.length);
  return state;
}

/**
 * A city with no roads at all, not even its outside connections. No game
 * starts from one. For tests that need an empty network, and the base
 * `createState` builds on.
 */
export function createBareState(seed: number): SimState {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError(`seed must be an integer from 0 to 2^32 - 1, got ${seed}`);
  }
  const roads = createRoadNetwork();
  return {
    version: SNAPSHOT_VERSION,
    tick: 0,
    seed,
    rng: seedRng(seed),
    speed: 1,
    pending: [],
    log: [],
    logOffset: 0,
    roads,
    undo: [],
    connections: new Int32Array(0),
    balance: BALANCE_STAMP,
    cells: unzonedCells(roads),
    cellsReadyAt: 0,
    buildings: createBuildings(),
    // Last, where the version 15 migration puts it: the key order is the order a snapshot writes and the hash reads.
    cellReads: 0,
    // After it, where the version 16 migration puts it.
    pops: createPops(),
    // After the pops, where the version 17 migration puts it.
    centre: createCentre(),
    // After the centre, where the version 18 migration puts it.
    stats: createStats(),
    // After the statistics, where the version 19 migration puts it.
    travelReadyAt: 0,
    // After it, where the version 20 migration puts it.
    demand: createDemand(),
    redevelopedToday: 0,
    // After it, where the version 27 migration puts it.
    travelLast: null,
    // After it, where the version 30 migration puts it.
    budget: createBudget(),
    // After it, where the version 31 migration puts it.
    logSpent: [],
    // After it, where the version 34 migration puts it.
    expropriations: [],
    milestones: createMilestones(),
    // After them, where the version 41 migration puts them.
    plans: createPlans(),
    // After the plans, where the version 42 migration puts it.
    jobs: createJobs(),
    // After the jobs, where the version 44 migration puts it.
    traffic: createTraffic(0),
    // After the traffic, where the version 46 migration puts it.
    travelBasis: null,
    // Last, where the version 50 migration puts them.
    travelStart: -1,
    travelDirty: false,
    travelGraph: null,
    // Last, where the version 54 migration puts it.
    lastIndustry: "factory",
    // Last, where the version 61 migration puts them.
    stops: createStops(),
    // Last, where the version 62 migration puts them.
    lines: createLines(),
    // Last, where the version 64 migration puts them.
    linePaths: createLinePaths(),
    // Last, where the version 65 migration puts them.
    busTrips: createBusTrips(),
    // Last, where the version 66 migration puts them.
    lineCrowds: createLineCrowds(),
    // Last, where the version 67 migration puts them.
    bikeTrips: createBikeTrips(),
  };
}

/**
 * A deep copy of `state`. State holds only plain objects, arrays, typed
 * arrays and primitives (CLAUDE.md rule 7), so that is all this copies.
 */
export function cloneState(state: SimState): SimState {
  return cloneValue(state) as SimState;
}

/**
 * A copy of `state` to write a save from while the sim steps on, for the
 * cost of copying the typed arrays. Log entries, undo records and the
 * expropriation list are shared with `state`, not copied: each is made once
 * and never changed (log.ts, undo.ts, economy/compensation.ts). So are the
 * plans, which are replaced whenever they change (plans/plans.ts). Everything else is copied as `cloneState` copies it.
 */
export function captureState(state: SimState, keep?: CaptureBuffers): SimState {
  // The spread keeps the keys in the order `state` has them, which is the
  // order a snapshot writes them in.
  const rest = cloneValue({ ...state, log: [], undo: [], logSpent: [], expropriations: [], plans: null }, "", keep) as SimState;
  return { ...rest, log: state.log.slice(), undo: state.undo, logSpent: state.logSpent.slice(), expropriations: state.expropriations, plans: state.plans };
}

/**
 * Buffers a host keeps between captures (issue #158), so that a capture of
 * a large city copies its typed arrays into memory it already has instead
 * of making megabytes of garbage each autosave. One buffer per place in
 * the state, by its path. Not state: the sim never reads it.
 *
 * A capture made into these buffers is overwritten by the next one, so the
 * host must be done with it, its save written, before it captures again.
 */
export interface CaptureBuffers {
  readonly arrays: Map<string, ArrayBuffer>;
}

export function createCaptureBuffers(): CaptureBuffers {
  return { arrays: new Map() };
}

type TypedArrayConstructor = new (buffer: ArrayBuffer, byteOffset: number, length: number) => ArrayBufferView & {
  set(source: ArrayLike<number>): void;
};

/** A copy of typed array `value` in the buffer `keep` holds for `path`, grown by a quarter when it is too small. */
function copyInto(value: ArrayBufferView, path: string, keep: CaptureBuffers): ArrayBufferView {
  const Type = value.constructor as TypedArrayConstructor;
  let buffer = keep.arrays.get(path);
  if (!buffer || buffer.byteLength < value.byteLength) {
    buffer = new ArrayBuffer(Math.ceil((value.byteLength * 1.25) / 8) * 8 + 64);
    keep.arrays.set(path, buffer);
  }
  const length = value.byteLength / ((value as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT);
  const copy = new Type(buffer, 0, length);
  copy.set(value as unknown as ArrayLike<number>);
  return copy;
}

function cloneValue(value: unknown, path = "", keep?: CaptureBuffers): unknown {
  if (ArrayBuffer.isView(value)) {
    if (keep && !(value instanceof DataView)) return copyInto(value, path, keep);
    // slice() copies only the view, not spare capacity behind it.
    return (value as Uint8Array).slice();
  }
  if (Array.isArray(value)) return value.map((item, i) => cloneValue(item, `${path}.${i}`, keep));
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) out[key] = cloneValue(child, path === "" ? key : `${path}.${key}`, keep);
    return out;
  }
  return value;
}
