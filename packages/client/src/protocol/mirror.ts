import {
  LOG_LIVE_LIMIT,
  LOG_PAGE_SIZE,
  PROTOCOL_VERSION,
  applyBuildingDelta,
  areaBudget,
  blockBudgetsWith,
  budgetAreasOfSlots,
  type AreaBudget,
  type BlockBudgets,
  applyPopDelta,
  applyStatsDelta,
  countOccupancy,
  popDeltaProblem,
  statsDeltaProblem,
  STAT_TOTALS,
  applyCellDelta,
  applyRoadDelta,
  applyUndoDelta,
  blockIndexOf,
  buildingGround,
  buildingChunk,
  buildingInfo,
  buildingOnSlot,
  buildingsInChunk,
  buildingsOnSlots,
  cellAt,
  freeFlowTime,
  isRoadSegment,
  trafficCapacity,
  trafficTime,
  cellShapesInChunk,
  cellsInChunk,
  applyExpropriationDelta,
  gridEffects,
  NO_COMPENSATION,
  landValueAt,
  landValuesOfShapes,
  lotMarkAt,
  lotMarksInChunk,
  ROAD_PLANS,
  isPlan,
  planItems,
  readItem,
  hasReserved,
  checkRoadTypeTable,
  reservedSlots,
  prepareWaterMap,
  terrainOf,
  previewBuildRoadPair,
  roadEffects,
  roadIndexOf,
  roadPrice,
  pricePlan,
  buildingsMatter,
  type PlanPreview,
  type PlanRehearsal,
  type SegmentTrips,
  type TripPops,
  type TripPopsMany,
  type TripQueryRefusal,
  type HomeCommute,
  type ZoneWalking,
  type ZoneWalks,
  type PairRides,
  upgradeClears,
  buildingTaxPerYear,
  buildingFreightDelay,
  buildingImportCut,
  buildingTrafficZone,
  NO_ZONE,
  TRADE_FIGURES,
  type BuildingGround,
  type UpgradePlan,
  type Refusal,
  type BuildingInfo,
  type BuildingsInTheWay,
  type RoadEffects,
  type GridPlan,
  type RoadPlan,
  type CellInfo,
  type ChunkCellShapes,
  type LandValue,
  type CommandResult,
  type FromSimMessage,
  type Occupancy,
  type SimState,
  type SystemTiming,
  type JobReport,
  type JobWorkerStatus,
  checkBudget,
  checkMilestones,
  checkPlans,
  checkStops,
  checkLineRow,
  checkLinePaths,
  checkBusTrips,
  checkLineCrowds,
  checkBikeTrips,
  withLines,
  checkTrafficDelta,
  applyTrafficDelta,
  creditLeft,
  creditLimit,
  loanRefusal,
  spendingRefusal,
  checkDemand,
  copyBudget,
  copyDemand,
  ZONING_BALANCE,
  CHUNKS_PER_SIDE,
  cityPopulation,
  countZoneJobsWith,
  holdsHomes,
  reachableRoomWith,
  whyNoNewcomers,
  workplacesHeldBy,
  type DemandBar,
  type ReachableRoom,
  landmarkIds,
  planPlaceBusStation,
  planPlaceLandmark,
  planPlaceStop,
  type LandmarkPlanResult,
  type BusStationPlanResult,
  type PlaceBusStationPayload,
  type PlaceLandmarkPayload,
  type PlanItemInput,
  type RehearsePlanMessage,
  type BuildRoadPairPayload,
} from "@city-council/sim";
import { landmarkLook, type LandmarkLook } from "./landmark-stage";
import { countRoom, roomAfter, roomBefore } from "./room";
import { budgetByte } from "../render/cell-geometry";
import { bikeLaneColours, cyclingBytesOfShapes, zoneBikeTrips, type ZoneBikeTrips } from "./bike-trips";
import { segmentWays, trafficColours, type TrafficWay } from "./traffic-load";
import { bottlenecks, type Bottleneck } from "./bottlenecks";
import { TrafficAverage } from "./traffic-average";
import { buildingLoads } from "./freight";
import { blockContaining, blockOutlines, cellChunkOf, type BlockOutline } from "./block-at";
import type { ClientTransport } from "./transport";
import { noteShownRoadTypes } from "./road-types-shown";

/** Deeply read-only view of sim state. The client never writes it. */
export type ReadonlyDeep<T> = T extends (infer E)[]
  ? readonly ReadonlyDeep<E>[]
  : T extends ArrayBufferView
    ? T
    : T extends object
      ? { readonly [K in keyof T]: ReadonlyDeep<T[K]> }
      : T;

/** What the host reported about its own timing, for the debug panel. */
export interface HostStats {
  /** Per-system time of the host's most recent step. */
  timings: readonly SystemTiming[];
  /** The background jobs in flight and the last few to land, as the host saw them (M5-11). */
  jobs: readonly JobReport[];
  /** Whether the host's job worker runs, is starting, or could not start; null before the host said. */
  jobWorker: JobWorkerStatus | null;
}

/**
 * What a snapshot or delta changed. A snapshot replaces the whole copy, so
 * everything may have changed. A delta names the 500 m chunks, as
 * `cj * CHUNKS_PER_SIDE + ci` ascending, whose roads changed, and the node
 * and segment ids whose rows it carried, ascending; all empty when no road
 * changed. `cellChunks` names the chunks, numbered the same way, holding a
 * zoning cell that came, went, was painted or changed whether it is blocked.
 * It stays empty until something has asked the mirror about cells
 * (`cellsInChunk`, `cellAt`): before that nothing drawn can be out of date.
 * `buildingChunks` names the chunks a building that came or went was or is
 * in, and likewise stays empty until something has asked about buildings
 * (`buildingsInChunk`). It lists only buildings whose rows the delta
 * carried: a building whose road moved under it, as an upgrade moves a
 * road's edge, keeps its row and is not listed. A view that draws
 * buildings must redraw them in every chunk of `roadChunks` and
 * `cellChunks` too, and look up where each of `buildingIds` is and was:
 * a building that came in such a delta changed no cell, so its chunk may
 * be in neither list. `buildingIds` names every building the delta
 * carried a row for, ascending, whether or not anything asked, and every
 * landmark a milestone in the delta grew, whose row stays as it was (M4-17).
 * `peopleIds` names every building whose people or jobs filled the delta
 * changed, ascending (M3-05), and `statTotals` the city totals it changed,
 * in the sim's `STAT_TOTALS` order. `statSamples` is how many monthly
 * history samples it added.
 * `steps` is how many sim steps the delta covers: after one or more, every
 * command the host had queued before it has been applied or dropped, or is
 * waiting for the cells to settle (the sim's `waitsForCells`).
 * Listeners run before `sendCommandSettled` resolves for the commands the
 * update settled.
 */
export type MirrorUpdate =
  | { kind: "snapshot" }
  | {
      kind: "delta";
      roadChunks: readonly number[];
      roadNodes: readonly number[];
      roadSegs: readonly number[];
      cellChunks: readonly number[];
      buildingChunks: readonly number[];
      buildingIds: readonly number[];
      peopleIds: readonly number[];
      statTotals: readonly string[];
      statSamples: number;
      steps: number;
    };

type Listener = (update: MirrorUpdate) => void;

/**
 * What became of a command once the sim settled it: applied, with the whole
 * dollars it took from the treasury (below zero for one that paid in, as
 * `SimState.logSpent` holds them, M4-03), or refused with the reason.
 */
export type SettledResult = { ok: true; spent: number } | { ok: false; reason: string };

/**
 * The client's read-only copy of sim state. It requests a snapshot when
 * created, applies deltas as they arrive and asks for a fresh snapshot if a
 * delta does not line up. Commands go out through `sendCommand`; state only
 * ever changes from what the sim sends back.
 */
export class SimMirror {
  private readonly transport: ClientTransport;
  /** Who this copy sends commands as. */
  readonly playerId: string;
  private current: SimState | null = null;
  private logFrom = 0;
  /** `seq` of the next delta that lines up with the copy. */
  private deltaSeq = 0;
  private nextSeq = 1;
  /** Commands sent and not yet answered, by seq: the host's answer, queued or refused. */
  private readonly answers = new Map<number, (result: CommandResult) => void>();
  /** The trip questions out (M5-25), by id, with what to call with the answer. */
  private readonly tripQuestions = new Map<number, (answer: unknown) => void>();
  private nextTripQuestion = 1;
  /** Commands sent and not yet applied or refused, by seq. */
  private readonly outcomes = new Map<number, (result: SettledResult) => void>();
  /** Seqs of commands the host has queued and not yet applied or dropped. */
  private readonly queued = new Set<number>();
  private readonly listeners = new Set<Listener>();
  private hostStats: HostStats = { timings: [], jobs: [], jobWorker: null };
  private awaitingSnapshot = false;
  private roomTally: number | null = null;
  /** Every building's people and jobs filled, counted from the last snapshot's pops and moved by each delta. */
  private occupancy: Occupancy = { people: new Int32Array(0), filled: new Int32Array(0) };
  /** The budget overlay's figures as last worked out (`refreshBudgets`), and the time that took. Derived, never state. */
  private budgets: BlockBudgets | null = null;
  private budgetsMs = 0;
  /** The zones' bike trips last added up, and the trips in state they came from. Derived, never state. */
  private zoneBikes: { of: unknown; trips: ZoneBikeTrips } | null = null;
  /** The blocks' outlines for `budgetAt`, read again on the first look after the roads change. */
  private outlines: { roads: number; list: BlockOutline[] } | null = null;
  private roadsSeen = 0;
  /** The traffic overlay's average of the last few game days (M5.7-02): the page's alone, started again with each snapshot. */
  readonly trafficAverage = new TrafficAverage();
  /** Milliseconds the average last took to take in a landing. */
  trafficAverageMs = 0;

  constructor(transport: ClientTransport, playerId: string) {
    this.transport = transport;
    this.playerId = playerId;
    transport.onMessage((message) => this.receive(message));
    this.requestSnapshot();
  }

  /**
   * The latest state, or null until the first snapshot arrives.
   *
   * Its `pops` are as of the last snapshot: deltas carry each building's
   * people and jobs filled, not pop rows (M3-05). Do not read them, or ask
   * the sim's pop queries about this copy; use `buildingPeople`,
   * `jobsFilled` and `state.stats` instead.
   */
  get state(): ReadonlyDeep<SimState> | null {
    return this.current;
  }

  get stats(): HostStats {
    return this.hostStats;
  }

  /**
   * The people the copy's buildings hold room for (issue M3-15), or null
   * until the first snapshot. Counted in full from each snapshot, then moved
   * by each building delta.
   */
  get room(): number | null {
    return this.roomTally;
  }

  /** The people living in building `id`, as the sim's `buildingPeople` has them. 0 for an id that is not a building. */
  buildingPeople(id: number): number {
    return this.occupancy.people[id] ?? 0;
  }

  /** Building `id`'s jobs filled, as the sim's `jobsFilled` has them. 0 for an id that is not a building. */
  jobsFilled(id: number): number {
    return this.occupancy.filled[id] ?? 0;
  }

  /** `buildingPeople` and `jobsFilled` as the sim's planners take them, so a preview prices clearing a building as the command will (M4-09). */
  readonly peopleIn = (id: number): number => this.buildingPeople(id);
  readonly filledIn = (id: number): number => this.jobsFilled(id);

  /** Truck loads a day building `id`, its lot's middle at (x, z), ships and takes in (M5.7-16, freight.ts). 0 before the first snapshot. */
  buildingLoads(id: number, x: number, z: number): number {
    return this.current ? buildingLoads(this.current, this.jobsFilled(id), id, x, z) : 0;
  }

  /**
   * Why no newcomer would move into home `id` today, as the sim's
   * `whyNoNewcomers` says (M3-08): `abandoned` while it is abandoned (M3-24),
   * `noRoute` when its road reaches no outside
   * connection, `noDemand` when the residential bar is at or below zero, or
   * null. Null before the first snapshot. Read with `buildingPeople` to say
   * why a home stands empty.
   */
  whyNoNewcomers(id: number): "abandoned" | "noRoute" | "noDemand" | null {
    return this.current ? whyNoNewcomers(this.current, id) : null;
  }

  /**
   * The homes newcomers can reach, as the sim's `reachableRoom` counts them,
   * when they hold new homes back (#330): `unfilledHomesAllowed` or more of
   * them still filling, so the grower adds no home and redevelopment waits.
   * Null while they do not, and before the first snapshot. Worked out from
   * the copy's buildings and roads and each building's people, with one
   * pass over the buildings, so ask it while the tooltip is open and not on
   * every update.
   */
  homesWaiting(): ReachableRoom | null {
    if (!this.current) return null;
    const room = reachableRoomWith(this.current, this.occupancy.people);
    return holdsHomes(room, cityPopulation(this.current)) ? room : null;
  }

  /**
   * What bar `bar`'s zone waits for while the grower holds it back, for its
   * tooltip (#330, #420): the empty places in the homes still filling for
   * residential (`homesWaiting`), or the open jobs in the zone's workplaces
   * while there are too many of them (`workplacesHeldBy`). Null while the
   * zone is not held, and before the first snapshot. Counted from the copy's
   * buildings and roads and each building's people or jobs filled, with one
   * pass over the buildings, so ask it while the tooltip is open.
   */
  waitingFor(bar: DemandBar): number | null {
    if (bar === "residential") return this.homesWaiting()?.empty ?? null;
    if (!this.current) return null;
    const zone = ZONING_BALANCE.zones.findIndex((z) => z.id === bar) + 1;
    const jobs = countZoneJobsWith(this.current, this.occupancy.filled);
    return workplacesHeldBy(jobs, zone) ? (jobs.open[zone] ?? 0) : null;
  }

  /**
   * The credit limit of the copy and what is left of it to borrow, whole
   * dollars, as the sim works them out (M4-11), for the budget panel
   * (M4-15). Null before the first snapshot.
   */
  credit(): { limit: number; left: number } | null {
    if (!this.current) return null;
    return { limit: creditLimit(this.current), left: creditLeft(this.current) };
  }

  /** Why the sim would refuse a `TakeLoan` of `principal` over `termMonths` on the copy, or null when it would take it (M4-15). */
  loanRefusal(principal: number, termMonths: number): string | null {
    return this.current ? loanRefusal(this.current, principal, termMonths) : "No city is open";
  }

  /** Why the copy's treasury cannot pay `price` whole dollars, or null when it can: a `RepayLoan`'s check (M4-15). */
  spendingRefusal(price: number): string | null {
    return this.current ? spendingRefusal(this.current, price) : "No city is open";
  }

  /**
   * Calls `listener` after every snapshot or delta, with what it changed.
   * Returns an unsubscribe.
   */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** The seq the next command this copy sends will carry. No earlier command of this player has it, even from before a reload. */
  get upcomingSeq(): number {
    return this.nextSeq;
  }

  /**
   * Sends a command and resolves with the host's answer: queued, or refused
   * with a reason. Queued is not applied: a command ahead of it in the same
   * tick, perhaps another player's, can still make it invalid, and the step
   * then drops it. `sendCommandSettled` waits for that.
   */
  sendCommand(type: string, payload: unknown = {}): Promise<CommandResult> {
    return this.send(type, payload).answer;
  }

  /**
   * Sends a command and resolves once the sim has settled it: `ok` once it
   * was applied and the delta carrying it is in the copy, or the reason it
   * was not. It can be refused when it arrives, or queued and then dropped
   * at the step (issue 94). Either way the reason comes here.
   */
  sendCommandSettled(type: string, payload: unknown = {}): Promise<CommandResult> {
    return this.send(type, payload).outcome.then((result) => (result.ok ? { ok: true } : result));
  }

  /**
   * `sendCommandSettled`, with the whole dollars the command took from the
   * treasury once applied, as its log entry's `logSpent` holds them (M4-14).
   * For the money cue.
   */
  sendCommandSpending(type: string, payload: unknown = {}): Promise<SettledResult> {
    return this.send(type, payload).outcome;
  }

  private send(type: string, payload: unknown): { answer: Promise<CommandResult>; outcome: Promise<SettledResult> } {
    const seq = this.nextSeq++;
    const answer = new Promise<CommandResult>((resolve) => this.answers.set(seq, resolve));
    const outcome = new Promise<SettledResult>((resolve) => this.outcomes.set(seq, resolve));
    this.transport.send({
      v: PROTOCOL_VERSION,
      type: "command",
      command: { seq, playerId: this.playerId, type, payload },
    });
    return { answer, outcome };
  }

  /**
   * Every zoning cell whose centre is in 500 m chunk `chunk`, open or
   * blocked, with where its zone and density sit in `state.cells`. Whether
   * a cell is blocked is worked out here, by the sim's own code, from the
   * copy's roads. Empty until the first snapshot.
   */
  cellsInChunk(chunk: number): CellInfo[] {
    return this.current ? cellsInChunk(this.current, chunk) : [];
  }

  /**
   * Every building whose lot's centre is in 500 m chunk `chunk`, by id, with
   * the corners of its lot. Where each lot is follows from the copy's roads,
   * by the sim's own code. Empty until the first snapshot.
   */
  buildingsInChunk(chunk: number): BuildingInfo[] {
    const state = this.current;
    if (!state) return [];
    return buildingsInChunk(state, chunk).flatMap((id) => buildingInfo(state, id) ?? []);
  }

  /** Building `id` with its lot's corners, or null if there is none. */
  building(id: number): BuildingInfo | null {
    return this.current ? buildingInfo(this.current, id) : null;
  }

  /**
   * How building `id`'s ground is zoned against what it was built under
   * (M3-14): as built, zoned up so it may redevelop, or for something else
   * so it stands as a permitted existing use. Null if there is no such
   * building.
   */
  buildingGround(id: number): BuildingGround | null {
    return this.current ? buildingGround(this.current, id) : null;
  }

  /**
   * The stage of a landmark of kind `type` placed on tick `builtAt`, as the
   * copy's milestones give it, and the tick it last grew on (M4-17,
   * landmark-stage.ts). Stage 1 before the first snapshot.
   */
  landmarkLook(type: number, builtAt: number): LandmarkLook {
    return landmarkLook(this.current?.milestones ?? [], type, builtAt);
  }

  /**
   * What placing a landmark with `payload` would do, by the sim's own
   * `planPlaceLandmark` on the copy: its footprint, price and the reason the
   * treasury cannot pay, or why it is refused (M4-17). Changes nothing.
   */
  planLandmark(payload: PlaceLandmarkPayload): LandmarkPlanResult {
    const state = this.current;
    if (!state) return { ok: false, reason: "the city has not loaded yet" };
    return planPlaceLandmark(state, payload);
  }

  /**
   * What placing a bus station with `payload` would do, by the sim's own
   * `planPlaceBusStation` on the copy: its footprint, its stop, its price and
   * the reason the treasury cannot pay, or why it is refused (M6-24). Changes nothing.
   */
  planBusStation(payload: PlaceBusStationPayload): BusStationPlanResult {
    const state = this.current;
    if (!state) return { ok: false, reason: "the city has not loaded yet" };
    return planPlaceBusStation(state, payload);
  }

  /**
   * What placing a bus stop at (x, z) would do, by the sim's own
   * `planPlaceStop` on the copy: the road it snaps to, its price and the
   * reason the treasury cannot pay, or why it is refused (M6-05). Changes
   * nothing.
   */
  planStop(payload: { x: number; z: number }): ReturnType<typeof planPlaceStop> {
    const state = this.current;
    if (!state) return { ok: false, reason: "the city has not loaded yet" };
    return planPlaceStop(state, payload);
  }

  /** The chunk building `id`'s lot's centre is in, or -1 if there is none. */
  buildingChunk(id: number): number {
    // Not through buildingInfo, which also works out the building's value (M4-01).
    return this.current ? buildingChunk(this.current, id) : -1;
  }

  /**
   * The building standing on each cell of `slots`, slots in
   * `state.cells.zone` as `cellShapesInChunk` gives them, in the same
   * order, or -1 (`NO_BUILDING`). Worked out by the sim's own code from the
   * copy, for those cells alone. Null until the first snapshot.
   */
  buildingsOnSlots(slots: ArrayLike<number>): Int32Array | null {
    return this.current ? buildingsOnSlots(this.current, slots) : null;
  }

  /**
   * Builds now what the copy's tools and the zoning overlay would otherwise
   * build on their first question, so it lands at load and not on the key
   * press that opens a tool (issue #163). The cell index and the building
   * index are built at load already, by the first frame of buildings. This
   * adds the road spatial index, which picks the road under the pointer, and
   * the block index, which the lot finder behind the overlay's hatching
   * needs: about 20 and 50 ms on the scale town. Both follow the copy's
   * roads from then on.
   */
  prepareTools(): void {
    const state = this.current;
    if (!state) return;
    roadIndexOf(state.roads);
    blockIndexOf(state.roads);
    // And the distance to water the land value overlay reads (issue M3-18).
    prepareWaterMap(terrainOf(state.seed));
  }

  /**
   * The cells of chunk `chunk` as `cellsInChunk` gives them, laid out flat
   * with their corners for drawing. Null until the first snapshot.
   */
  cellShapesInChunk(chunk: number): ChunkCellShapes | null {
    return this.current ? cellShapesInChunk(this.current, chunk) : null;
  }

  /** The zoning cell whose ground holds the point, in metres, or null. */
  cellAt(x: number, z: number): CellInfo | null {
    return this.current ? cellAt(this.current, x, z) : null;
  }

  /**
   * By the order of `cellShapesInChunk(chunk)`, 1 for each free zoned cell
   * where no building type fits, as the zoning overlay marks it (issue
   * M2-15). Worked out by the sim's own lot finder on the copy. `shapes` is
   * what `cellShapesInChunk(chunk)` just gave, so the chunk's cells are not
   * read twice (issue #164). Null until the first snapshot.
   */
  lotMarksInChunk(chunk: number, shapes?: ChunkCellShapes): Uint8Array | null {
    return this.current ? lotMarksInChunk(this.current, chunk, shapes) : null;
  }

  /**
   * The open cells under ground the plans' reserved corridors keep (M5-05),
   * as slots in the copy's cells, ascending: the sim's `reservedSlots` on
   * the copy. Empty until the first snapshot and while nothing is reserved.
   */
  reservedSlots(): number[] {
    return this.current && hasReserved(this.current.roads, this.current.plans) ? reservedSlots(this.current) : [];
  }

  /**
   * By the order of `shapes`, as `cellShapesInChunk` just gave them, each
   * cell's land value, worked out by the sim's own code from the copy
   * (issue M3-18). Land value is derived, not state, so nothing of it
   * travels in a delta. Null until the first snapshot.
   */
  landValuesOfShapes(shapes: ChunkCellShapes): Uint8Array | null {
    return this.current ? landValuesOfShapes(this.current, shapes) : null;
  }

  /** Each traffic zone's trips by bike a day on this copy (M6-16), added up once a landing. Null before the first snapshot. */
  zoneBikeTrips(): ZoneBikeTrips | null {
    const trips = this.current?.bikeTrips;
    if (!trips) return null;
    if (this.zoneBikes?.of !== trips) this.zoneBikes = { of: trips, trips: zoneBikeTrips(trips) };
    return this.zoneBikes.trips;
  }

  /** By the order of `shapes`, each cell's cycling byte: the bike trips a day of the traffic zone it is in (M6-16). Null before the first snapshot. */
  cyclingBytesOfShapes(shapes: ChunkCellShapes): Uint8Array | null {
    const trips = this.zoneBikeTrips();
    return trips && cyclingBytesOfShapes(trips, shapes);
  }

  /** Every segment's bike lane colour on this copy (M6-16, bike-trips.ts), into `out` when it is large enough. Null before the first snapshot. */
  bikeLaneColours(out?: Float32Array): { colours: Float32Array; segments: number } | null {
    return this.current ? bikeLaneColours(this.current, out) : null;
  }

  /**
   * Works the budget overlay's figures out again from the copy, with the
   * sim's own function and each building's people and jobs filled (issue
   * M4-18), and keeps them for `budgetBytesOfShapes` and `budgetAt`. They
   * move every tick as people come and go, so the page asks for them again
   * now and then while the overlay shows, not on every delta. Returns them,
   * or null before the first snapshot.
   */
  refreshBudgets(): BlockBudgets | null {
    if (!this.current) return null;
    const start = performance.now();
    this.budgets = blockBudgetsWith(this.current, this.occupancy.people, this.occupancy.filled);
    this.budgetsMs = performance.now() - start;
    return this.budgets;
  }

  /** The budget figures `refreshBudgets` last worked out, or null, and how long that took in milliseconds. */
  get budgetFigures(): { budgets: BlockBudgets | null; ms: number } {
    return { budgets: this.budgets, ms: this.budgetsMs };
  }

  /**
   * By the order of `shapes`, chunk `chunk`'s as `cellShapesInChunk` just
   * gave them, each cell's budget byte: the net income of the block its side
   * of the road faces, or of open ground in the chunk. Null before the
   * figures are first worked out.
   */
  budgetBytesOfShapes(chunk: number, shapes: ChunkCellShapes): Uint8Array | null {
    const state = this.current;
    const budgets = this.budgets;
    if (!state || !budgets) return null;
    const areas = budgetAreasOfSlots(state, shapes.slots, chunk);
    const out = new Uint8Array(areas.length);
    for (let k = 0; k < areas.length; k++) out[k] = budgetByte(areaBudget(budgets, areas[k] ?? 0)?.net ?? 0);
    return out;
  }

  /**
   * The block or open ground at (x, z) and its figures: the block whose
   * cell is under the point, or failing a cell the block whose boundary is
   * round it, or the open ground of the chunk it is in. Null before the
   * figures are worked out, or where there is none.
   */
  budgetAt(x: number, z: number): { area: number; budget: AreaBudget } | null {
    const state = this.current;
    const budgets = this.budgets;
    if (!state || !budgets) return null;
    const cell = cellAt(state, x, z);
    let area: number;
    if (cell) {
      const chunk = this.chunkListing(cell.index, x, z);
      area = budgetAreasOfSlots(state, [cell.index], chunk)[0] ?? -1 - chunk;
    } else {
      if (!this.outlines || this.outlines.roads !== this.roadsSeen) this.outlines = { roads: this.roadsSeen, list: blockOutlines(state.roads) };
      const block = blockContaining(this.outlines.list, x, z);
      area = block >= 0 ? block : -1 - cellChunkOf(x, z);
    }
    const budget = areaBudget(budgets, area);
    return budget ? { area, budget } : null;
  }

  /**
   * The chunk whose cells list slot `slot`, so the readout names the open
   * ground the overlay coloured the cell by: the chunk under (x, z) or one
   * next to it, for a cell near a chunk's edge.
   */
  private chunkListing(slot: number, x: number, z: number): number {
    const home = cellChunkOf(x, z);
    const ci = home % CHUNKS_PER_SIDE;
    const cj = (home - ci) / CHUNKS_PER_SIDE;
    for (const [di, dj] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const i = ci + di;
      const j = cj + dj;
      if (i < 0 || j < 0 || i >= CHUNKS_PER_SIDE || j >= CHUNKS_PER_SIDE) continue;
      const slots = this.cellShapesInChunk(j * CHUNKS_PER_SIDE + i)?.slots;
      if (slots?.includes(slot)) return j * CHUNKS_PER_SIDE + i;
    }
    return home;
  }

  /** The land value of the zoning cell at (x, z), its parts, and the type of road it fronts, or null where there is no cell. */
  /** Every segment's traffic colour in period `period` on this copy (issue #482, traffic-colours.ts), into `out` when it is large enough. Null before the first snapshot. */
  trafficColours(period: number, out?: Float32Array): { colours: Float32Array; segments: number } | null {
    return this.current ? trafficColours(this.current, period, out, this.trafficAverage) : null;
  }

  /** Adds a landing's day to the overlay's average, or starts it again on a new copy of the city. */
  private observeTraffic(): void {
    if (!this.current) return;
    const start = performance.now();
    if (this.trafficAverage.observe(this.current)) this.trafficAverageMs = performance.now() - start;
  }

  /** Each way segment `seg` is driven in period `period` on this copy, with its name, cars and capacity, A to B first (#568). */
  segmentWays(seg: number, period: number): TrafficWay[] {
    return this.current ? segmentWays(this.current, seg, period, this.trafficAverage) : [];
  }

  /** The stretches over capacity in period `period` on this copy by the overlay's average, worst first (M5.7-03). Empty with no copy. */
  bottlenecks(period: number): Bottleneck[] {
    return this.current ? bottlenecks(this.current, period, this.trafficAverage) : [];
  }

  /** Seconds to drive segment `seg` in period `period` in direction `dir`, congested as the last assignment left it, and with no traffic (issue #482, #568). */
  segmentTimes(seg: number, period: number, dir: number): { time: number; free: number } | null {
    const state = this.current;
    if (!state || !isRoadSegment(state.roads, seg)) return null;
    return { time: trafficTime(state, seg, period, dir), free: freeFlowTime(state.roads, seg, true) };
  }

  /** Vehicles segment `seg` can carry in period `period` in direction `dir` (issue #482, #568). */
  trafficCapacity(seg: number, period: number, dir: number): number {
    return this.current ? trafficCapacity(this.current.roads, seg, period, dir) : 0;
  }

  landValueAt(x: number, z: number): { value: LandValue; roadType: number } | null {
    const state = this.current;
    const cell = state ? cellAt(state, x, z) : null;
    const value = state && cell ? landValueAt(state, cell) : null;
    return state && cell && value ? { value, roadType: state.roads.segType[cell.segment] ?? 0 } : null;
  }

  /** Why no building type fits on the free ground at (x, z), as the overlay marks it, or null where it is not marked. */
  lotMarkAt(x: number, z: number): string | null {
    const state = this.current;
    const cell = state ? cellAt(state, x, z) : null;
    return state && cell ? lotMarkAt(state, cell) : null;
  }

  /** The building standing on the ground at (x, z), with its lot's corners, or null. */
  buildingAt(x: number, z: number): BuildingInfo | null {
    const state = this.current;
    const cell = state ? cellAt(state, x, z) : null;
    if (!state || !cell) return null;
    const id = buildingOnSlot(state, cell.index);
    return id < 0 ? null : buildingInfo(state, id);
  }

  /**
   * The buildings a road the sim has planned would clear, and the people
   * living in them as the copy counts them, for the road tool's preview
   * (issue M2-15, M3-12). The sim rehearses
   * the road on the copy's network and takes it back, so the copy is as it
   * was. Empty until the first snapshot.
   */
  roadClears(plan: RoadPlan): BuildingsInTheWay {
    return this.effectsOf(plan, (state) => roadEffects(state, plan, this.peopleIn, this.filledIn)).clears;
  }

  /** As `roadClears`, for a grid the sim has planned. */
  gridClears(plan: GridPlan): BuildingsInTheWay {
    return this.effectsOf(plan, (state) => gridEffects(state, plan, this.peopleIn, this.filledIn)).clears;
  }

  /**
   * The buildings a road or grid the sim has planned would clear and the
   * cells it would open on its own segments, for the road tools' previews
   * (issue #323): the sim's `roadEffects` and `gridEffects`, rehearsed on
   * the copy and taken back. Kept for each plan, so the preview's two
   * questions about one plan cost one rehearsal.
   */
  private effectsOf(plan: RoadPlan | GridPlan, find: (state: SimState) => RoadEffects): RoadEffects {
    let effects = this.effects.get(plan);
    if (!effects) {
      effects = this.current ? find(this.current) : { clears: { ids: [], residents: 0, compensation: { ...NO_COMPENSATION } }, cells: new Float64Array(0) };
      this.effects.set(plan, effects);
    }
    return effects;
  }

  private readonly effects = new WeakMap<object, RoadEffects>();

  /**
   * The buildings an upgrade the sim has planned would clear, as `roadClears`
   * finds them for a new road, for the upgrade tool's price (M4-16). Kept
   * for each plan, like `roadClears`. Empty until the first snapshot.
   */
  upgradeClears(plan: UpgradePlan): BuildingsInTheWay {
    let clears = this.upgrades.get(plan);
    if (!clears) {
      clears = this.current ? upgradeClears(this.current, plan, this.peopleIn, this.filledIn) : { ids: [], residents: 0, compensation: { ...NO_COMPENSATION } };
      this.upgrades.set(plan, clears);
    }
    return clears;
  }

  private readonly upgrades = new WeakMap<object, BuildingsInTheWay>();

  /**
   * What a road command whose plan costs `cost` and clears `clears` would
   * charge, and why the treasury cannot pay it, or null: the sim's
   * `roadPrice` on the copy, the function the command is checked with
   * (M4-16). `type`, the road type built or upgraded to, lets an open
   * cost-sharing program take its share off (M5-06). With no snapshot yet,
   * the plan's cost and no refusal.
   */
  /**
   * What a `BuildRoadPair` with `payload` would do on the copy (M5.6-10):
   * the sim's `previewBuildRoadPair`, with the people and jobs filled the
   * copy counts. For the road tool's Pair switch.
   */
  pairCheck(payload: BuildRoadPairPayload): { ok: true; cost: number; price: number; refusal: Refusal; clears: BuildingsInTheWay } | { ok: false; reason: string } {
    if (!this.current) return { ok: false, reason: "No city yet" };
    const result = previewBuildRoadPair(this.current, payload, this.peopleIn, this.filledIn);
    if (!result.ok) return result;
    return { ok: true, cost: result.plan.cost, price: result.price, refusal: result.refusal, clears: result.clears };
  }

  price(cost: number, clears: BuildingsInTheWay | null, type = -1): { price: number; refusal: Refusal } {
    return this.current ? roadPrice(this.current, cost, clears, type) : { price: cost, refusal: null };
  }

  /**
   * What building `id` pays a year in tax, the sim's `buildingTaxPerYear`
   * with the people and jobs filled the copy counts (M4-16), so a home
   * nobody lives in pays none, as the sweep charges it. 0 before the first snapshot.
   */
  buildingTax(id: number): number {
    return this.current ? buildingTaxPerYear(this.current, id, this.filledIn, this.peopleIn) : 0;
  }

  /**
   * What the imports take from building `id`'s tax a year, the sim's
   * `buildingImportCut` with the jobs filled the copy counts (M5.7-14), from
   * the daily balance the deltas carry. 0 before the first snapshot.
   */
  buildingImportCut(id: number): number {
    return this.current ? buildingImportCut(this.current, id, this.filledIn) : 0;
  }

  /**
   * The daily balance's figures of building `id`'s traffic zone (M5.7-17),
   * `TRADE_FIGURES` of them, as a view into the copy's: null before the
   * first balance lands, and undefined before the first snapshot or for a
   * building in no zone. For the readout's supply line.
   */
  buildingTrade(id: number): Float64Array | null | undefined {
    const s = this.current;
    if (!s) return undefined;
    if (s.traffic.trade.length === 0) return null;
    const zone = buildingTrafficZone(s, id);
    if (zone === NO_ZONE) return undefined;
    return s.traffic.trade.subarray(zone * TRADE_FIGURES, (zone + 1) * TRADE_FIGURES);
  }

  /**
   * Building `id`'s freight delay, the sim's `buildingFreightDelay` on the
   * copy, whose per-zone freight figures the deltas carry (#485). 1 before
   * the first snapshot.
   */
  buildingFreightDelay(id: number): number {
    return this.current ? buildingFreightDelay(this.current, id) : 1;
  }

  /**
   * What plan `plan`, or the items `items` of it, would cost against the
   * copy, and which of its items can still be built (M5-02), with whether
   * it is current; null until the sim has first answered, and before the
   * first snapshot.
   *
   * Rehearsing a big plan takes far longer than a frame, so the copy does
   * not: it asks the sim, which runs the sim's `rehearsePlan` on its own
   * state, and keeps the answer for each plan and set of items. The answer
   * is asked for again once a delta that comes after it changes the plans,
   * the roads of a chunk it read (`PlanRehearsal.chunks`), or a building
   * near an item (`buildingsMatter`): cells being painted, and buildings
   * growing elsewhere in those chunks, change nothing it read.
   *
   * "After" is the order messages arrive in, not the tick (M5-05): while
   * the city is paused, commands apply and the tick stands still, so a plan
   * drawn after an answer would carry the answer's tick. The sim answers on
   * its own state, after sending every delta it sent before, so an answer
   * holds every change in the deltas that came before it, and only those
   * that come after it can make it stale.
   *
   * Until the new one comes, the kept one is given with `current` false.
   * The money, the treasury, the credit, the grants and each building's
   * compensation, is priced on the copy on every call with the sim's
   * `pricePlan`, which is cheap, so it is never behind. Listeners of
   * `subscribePlans` hear when an answer comes.
   */
  planPreview(plan: number, items?: readonly number[]): { preview: PlanPreview | { ok: false; reason: string }; current: boolean } | null {
    return this.keptPreview(`${plan}:${items === undefined ? "all" : items.join(",")}`, plan, (id) => ({
      v: PROTOCOL_VERSION,
      type: "rehearsePlan",
      id,
      plan,
      ...(items === undefined ? {} : { items: [...items] }),
    }));
  }

  /**
   * What a tool's draft, items that are not stored (M5.6-13), would cost
   * against the copy, and which of them can be built, as `planPreview`
   * gives a stored plan's: asked of the sim's `rehearseDraft` and kept by
   * the items, so a draft regenerated to items it had before is answered at
   * once. The answer's plan is -1 and each item's id its place in `draft`.
   */
  draftPreview(draft: readonly PlanItemInput[]): { preview: PlanPreview | { ok: false; reason: string }; current: boolean } | null {
    const items = draft.map((item) => ({ ...item }));
    return this.keptPreview(`draft:${JSON.stringify(items)}`, -1, (id) => ({ v: PROTOCOL_VERSION, type: "rehearsePlan", id, draft: items }));
  }

  private keptPreview(key: string, plan: number, ask: (id: number) => RehearsePlanMessage): { preview: PlanPreview | { ok: false; reason: string }; current: boolean } | null {
    const state = this.current;
    if (!state) return null;
    let kept = this.rehearsals.get(key);
    if (kept) {
      // Newest used last, so the least used goes first.
      this.rehearsals.delete(key);
      this.rehearsals.set(key, kept);
    } else {
      kept = { plan, rehearsal: null, current: false, asked: null, rows: null };
      this.rehearsals.set(key, kept);
      // Room for every plan of a full city and the picks of a few: past that, the least used goes.
      for (const old of this.rehearsals.keys()) {
        if (this.rehearsals.size <= ROAD_PLANS.maxPlans + 64) break;
        this.rehearsals.delete(old);
      }
    }
    if (!kept.current && kept.asked === null) {
      const id = this.nextRehearsal++;
      kept.asked = id;
      this.asked.set(id, key);
      this.transport.send(ask(id));
    }
    const rehearsal = kept.rehearsal;
    if (rehearsal === null) return null;
    return { preview: rehearsal.ok ? pricePlan(state, rehearsal, this.peopleIn, this.filledIn) : rehearsal, current: kept.current };
  }

  /**
   * The pairs of zones whose route in the last assignment crosses road
   * segment `segment` in period `period`, with their cars: the sim's
   * `segmentTrips`, asked of the sim, which has the pops the trips are
   * built from (M5-25). Resolves with the answer and the tick it is as of.
   */
  segmentTrips(segment: number, period: number): Promise<{ tick: number; result: SegmentTrips | TripQueryRefusal }> {
    return this.askTrips((id) => this.transport.send({ v: PROTOCOL_VERSION, type: "askSegmentTrips", id, segment, period }));
  }

  /**
   * Up to `count` pops whose trip in period `period` is on zone `origin` to
   * `destination`: the sim's `tripPops`, asked of the sim (M5-25). Resolves
   * with the answer and the tick it is as of.
   */
  tripPops(origin: number, destination: number, period: number, count: number): Promise<{ tick: number; result: TripPops | TripQueryRefusal }> {
    return this.askTrips((id) => this.transport.send({ v: PROTOCOL_VERSION, type: "askTripPops", id, origin, destination, period, count }));
  }

  /**
   * `tripPops` for each of `pairs`, each an origin and a destination, in one
   * question: the sim's `tripPopsMany`, asked of the sim (#541). Resolves
   * with the answer and the tick it is as of.
   */
  tripPopsMany(pairs: readonly (readonly [number, number])[], period: number, count: number): Promise<{ tick: number; result: TripPopsMany | TripQueryRefusal }> {
    return this.askTrips((id) => this.transport.send({ v: PROTOCOL_VERSION, type: "askTripPopsMany", id, pairs: pairs.map(([o, d]) => [o, d]), period, count }));
  }

  /**
   * The average commute of the pops living in building `building`: the
   * sim's `homeCommute`, asked of the sim, which holds the pops (#485).
   * Resolves with the answer and the tick it is as of.
   */
  homeCommute(building: number): Promise<{ tick: number; result: HomeCommute | { ok: false; reason: string } }> {
    return this.askTrips((id) => this.transport.send({ v: PROTOCOL_VERSION, type: "askHomeCommute", id, building }));
  }

  /**
   * The trips made on foot out of traffic zone `zone`: the sim's
   * `zoneWalking`, asked of the sim, which holds the pops (M6-07). Resolves
   * with the answer and the tick it is as of.
   */
  zoneWalking(zone: number): Promise<{ tick: number; result: ZoneWalking | TripQueryRefusal }> {
    return this.askTrips((id) => this.transport.send({ v: PROTOCOL_VERSION, type: "askZoneWalking", id, zone }));
  }

  /**
   * Up to `count` picks of the people on foot in period `period` in and out
   * of the traffic zones `zones`: the sim's `zoneWalks`, asked of the sim,
   * which holds the pops (M6-15). Resolves with the answer and the tick it
   * is as of.
   */
  zoneWalks(zones: readonly number[], period: number, count: number): Promise<{ tick: number; result: ZoneWalks | TripQueryRefusal }> {
    return this.askTrips((id) => this.transport.send({ v: PROTOCOL_VERSION, type: "askZoneWalks", id, zones: [...zones], period, count }));
  }

  /**
   * Up to `count` picks of the people riding a bike in period `period` on
   * `pairs`, each an origin and a destination traffic zone: the sim's
   * `pairRides`, asked of the sim, which holds the pops (M6-16). Resolves
   * with the answer and the tick it is as of.
   */
  pairRides(pairs: readonly (readonly [number, number])[], period: number, count: number): Promise<{ tick: number; result: PairRides | TripQueryRefusal }> {
    return this.askTrips((id) => this.transport.send({ v: PROTOCOL_VERSION, type: "askPairRides", id, pairs: pairs.map(([o, d]) => [o, d]), period, count }));
  }

  private askTrips<T>(send: (id: number) => void): Promise<T> {
    const id = this.nextTripQuestion++;
    return new Promise<T>((resolve) => {
      this.tripQuestions.set(id, resolve as (answer: unknown) => void);
      send(id);
    });
  }

  /** Calls `listener` whenever the sim answers a plan's rehearsal, so a panel showing `planPreview` can ask again. Returns an unsubscribe. */
  subscribePlans(listener: () => void): () => void {
    this.planListeners.add(listener);
    return () => void this.planListeners.delete(listener);
  }

  /**
   * Each plan's rehearsal `planPreview` keeps, by plan and items, least
   * used first: the sim's answer, whether it is current, the id of the
   * question out for it or null, and the plan's items as they were when it
   * came (`planRows`).
   */
  private readonly rehearsals = new Map<string, { plan: number; rehearsal: PlanRehearsal | { ok: false; reason: string } | null; current: boolean; asked: number | null; rows: string | null }>();
  /** The questions out, by id, with the key of the rehearsal each is for. */
  private readonly asked = new Map<number, string>();
  private nextRehearsal = 1;
  private readonly planListeners = new Set<() => void>();

  private receiveRehearsal(message: Extract<FromSimMessage, { type: "planRehearsal" }>): void {
    const key = this.asked.get(message.id);
    if (key === undefined) return;
    this.asked.delete(message.id);
    const kept = this.rehearsals.get(key);
    if (!kept || kept.asked !== message.id) return;
    kept.rehearsal = message.result;
    kept.asked = null;
    kept.rows = this.planRows(kept.plan);
    // Every delta that came before it is in it (see `planPreview`).
    kept.current = true;
    for (const listener of this.planListeners) listener();
  }

  /** Marks every kept rehearsal that a delta's changes touch as not current, so it is asked for again when next wanted. */
  private notePlanChanges(plans: boolean, roadChunks: readonly number[], buildingIds: readonly number[]): void {
    if (this.rehearsals.size === 0) return;
    if (!plans && roadChunks.length === 0 && buildingIds.length === 0) return;
    const chunks = new Set(roadChunks);
    // A plan command changes one plan: the others' rehearsals hold. Each plan's items are read once a delta.
    const rows = new Map<number, string>();
    const rowsOf = (plan: number) => {
      let r = rows.get(plan);
      if (r === undefined) rows.set(plan, (r = this.planRows(plan)));
      return r;
    };
    for (const kept of this.rehearsals.values()) {
      const r = kept.rehearsal;
      if (!kept.current || !r) continue;
      // A draft's refusal read no chunks it could name, and where its ends join depends on the roads: any road change may lift it.
      if (kept.plan < 0 && !r.ok && roadChunks.length > 0) {
        kept.current = false;
        continue;
      }
      if ((plans && rowsOf(kept.plan) !== kept.rows) || (r.ok && (r.chunks.some((c) => chunks.has(c)) || (this.current !== null && buildingsMatter(this.current, r, buildingIds))))) kept.current = false;
    }
  }

  /** Plan `plan`'s items in the copy, as text: what a rehearsal of it reads of the plans. "-" for a plan that is gone. */
  private planRows(plan: number): string {
    const plans = this.current?.plans;
    if (!plans || !isPlan(plans, plan)) return "-";
    return planItems(plans, plan)
      .map((id) => `${id}:${readItem(plans, id).join(",")}`)
      .join("|");
  }

  /** The cells a road the sim has planned would open, as corners, eight numbers a cell. Empty until the first snapshot. */
  roadCells(plan: RoadPlan): Float64Array {
    return this.effectsOf(plan, (state) => roadEffects(state, plan, this.peopleIn, this.filledIn)).cells;
  }

  /** As `roadCells`, for a grid the sim has planned. */
  gridCells(plan: GridPlan): Float64Array {
    return this.effectsOf(plan, (state) => gridEffects(state, plan, this.peopleIn, this.filledIn)).cells;
  }

  requestSnapshot(): void {
    this.awaitingSnapshot = true;
    this.transport.send({ v: PROTOCOL_VERSION, type: "requestSnapshot" });
  }

  private receive(message: FromSimMessage): void {
    if (message.v !== PROTOCOL_VERSION) return;
    switch (message.type) {
      case "snapshot":
        // Everything may have changed: each kept rehearsal is asked for again when next wanted.
        // A question out may have been lost with the deltas: ask afresh, and drop any answer to the old one.
        for (const kept of this.rehearsals.values()) {
          kept.current = false;
          kept.asked = null;
        }
        this.asked.clear();
        // So may a trip question (M5-25): it is answered with a refusal, for its asker to ask again.
        for (const answer of this.tripQuestions.values()) answer({ tick: message.state.tick, result: { ok: false, reason: "the sim sent a new snapshot before it answered: ask again" } });
        this.tripQuestions.clear();
        this.settleFromSnapshot(message.state);
        this.skipSeqs(message.state);
        this.current = message.state;
        noteShownRoadTypes(message.state.roads.types);
        this.roadsSeen++;
        this.roomTally = countRoom(message.state.buildings);
        this.occupancy = countOccupancy(message.state);
        this.logFrom = message.logFrom;
        this.deltaSeq = message.deltaSeq;
        this.awaitingSnapshot = false;
        this.observeTraffic();
        this.notify({ kind: "snapshot" });
        return;
      case "delta": {
        const before = this.deltaSeq;
        try {
          this.applyDelta(message);
          // A delta the copy could not take still says which commands were dropped, and why.
          if (this.deltaSeq === before) this.settleDropped(message);
        } finally {
          // Taken, applied or not: the host sends the next only now (issue
          // #345), after everything listening has run. Also when one of
          // them threw, or the host would wait for good on a page that
          // went on after the error.
          this.transport.send({ v: PROTOCOL_VERSION, type: "deltaAck", seq: message.seq });
        }
        return;
      }
      case "planRehearsal":
        this.receiveRehearsal(message);
        return;
      case "segmentTrips":
      case "tripPops":
      case "tripPopsMany":
      case "homeCommute":
      case "zoneWalking":
      case "zoneWalks":
      case "pairRides": {
        const answer = this.tripQuestions.get(message.id);
        if (!answer) return;
        this.tripQuestions.delete(message.id);
        answer({ tick: message.tick, result: message.result });
        return;
      }
      case "commandResult": {
        if (message.playerId !== this.playerId) return;
        const answer = this.answers.get(message.seq);
        if (!answer) return;
        this.answers.delete(message.seq);
        answer(message.result);
        // Queued is not applied: the outcome comes with the step.
        if (message.result.ok) this.queued.add(message.seq);
        else this.settle(message.seq, message.result);
        return;
      }
    }
  }

  private applyDelta(delta: Extract<FromSimMessage, { type: "delta" }>): void {
    const state = this.current;
    if (state === null) return;
    const spentFits = Array.isArray(delta.logSpent) && delta.logSpent.length === delta.log.length;
    if (delta.seq !== this.deltaSeq || delta.logFrom !== this.logFrom || delta.tick < state.tick || !spentFits) {
      this.outOfStep();
      return;
    }
    // The undo history is checked before anything changes, and set with the rest below.
    const undo = delta.undo ? applyUndoDelta(state.undo, delta.undo) : null;
    if (typeof undo === "string") {
      this.outOfStep();
      return;
    }
    // So are the statistics, whose samples must be whole rows of totals,
    // and the people, so neither can fail once the rest has changed.
    if (statsDeltaProblem(delta.stats) || (delta.people && popDeltaProblem(delta.people))) {
      this.outOfStep();
      return;
    }
    // And the demand bars, which must have the shape this build keeps.
    if (checkDemand(delta.demand) !== null) {
      this.outOfStep();
      return;
    }
    // And the treasury and ledger, when they came, which must add up.
    if (delta.budget && checkBudget(delta.budget) !== null) {
      this.outOfStep();
      return;
    }
    // And the expropriations, which must apply to the list the copy has.
    const expropriations = delta.expropriations ? applyExpropriationDelta(state.expropriations, delta.expropriations, delta.tick) : null;
    if (typeof expropriations === "string") {
      this.outOfStep();
      return;
    }
    // And the milestones reached, when they came (M4-12).
    if (delta.milestones && checkMilestones(delta.milestones, delta.tick) !== null) {
      this.outOfStep();
      return;
    }
    // And the plans, when they came (M5-01).
    if (delta.plans && checkPlans(delta.plans) !== null) {
      this.outOfStep();
      return;
    }
    // And the bus stops, when they came (M6-03), checked for shape: the roads they stand on come with the same delta.
    if (delta.stops && checkStops(delta.stops, null, new Set()) !== null) {
      this.outOfStep();
      return;
    }
    // And the bus lines that changed (M6-04), checked for shape.
    if (delta.lines && lineDeltaProblem(delta.lines)) {
      this.outOfStep();
      return;
    }
    // And the lines' paths, when a landing replaced them (M6-08).
    if (delta.linePaths && checkLinePaths(delta.linePaths) !== null) {
      this.outOfStep();
      return;
    }
    // And the trips by bus, when a landing replaced them (M6-09).
    if (delta.busTrips && checkBusTrips(delta.busTrips) !== null) {
      this.outOfStep();
      return;
    }
    // And the lines' crowding, when a landing replaced it (M6-10).
    if (delta.lineCrowds && checkLineCrowds(delta.lineCrowds) !== null) {
      this.outOfStep();
      return;
    }
    // And the trips by bike, when a landing replaced them (M6-11).
    if (delta.bikeTrips && checkBikeTrips(delta.bikeTrips) !== null) {
      this.outOfStep();
      return;
    }
    // And the traffic, when it changed (M5-13).
    if (delta.traffic && checkTrafficDelta(delta.traffic, delta.tick, state.traffic) !== null) {
      this.outOfStep();
      return;
    }
    // And the road type table, when a custom type came or went (M5.6-06).
    if (delta.roadTypes && checkRoadTypeTable(delta.roadTypes) !== null) {
      this.outOfStep();
      return;
    }
    // The table goes in before the roads, so new segments find their type.
    const typesBefore = state.roads.types;
    if (delta.roadTypes) state.roads.types = delta.roadTypes;
    // Roads first: a delta whose rows do not fit the copy changes nothing.
    let roadChunks: readonly number[] = [];
    let roadNodes: readonly number[] = [];
    let roadSegs: readonly number[] = [];
    if (delta.roads) {
      this.roadsSeen++;
      const applied = applyRoadDelta(state.roads, delta.roads);
      if (typeof applied === "string") {
        state.roads.types = typesBefore;
        this.outOfStep();
        return;
      }
      roadChunks = applied;
      roadNodes = [...delta.roads.nodeIds];
      roadSegs = [...delta.roads.segIds];
    }
    if (delta.roadTypes) noteShownRoadTypes(delta.roadTypes);
    // Then the cells, laid out for the roads as they now are.
    let cellChunks: readonly number[] = [];
    if (delta.roads || delta.cells) {
      const applied = applyCellDelta(state, delta.cells ?? null, roadSegs);
      if (typeof applied === "string") {
        this.outOfStep();
        return;
      }
      cellChunks = applied;
    }
    // Then the buildings, on the cells as they now are.
    let buildingChunks: readonly number[] = [];
    let room = this.roomTally;
    if (delta.buildings) {
      const before = roomBefore(state.buildings, delta.buildings);
      const applied = applyBuildingDelta(state, delta.buildings);
      if (typeof applied === "string") {
        this.outOfStep();
        return;
      }
      buildingChunks = applied;
      if (room !== null) room += roomAfter(state.buildings, delta.buildings) - before;
    }
    if (delta.people) {
      const occupancy = applyPopDelta(this.occupancy, delta.people, state.buildings.flags.length);
      // Checked above, so this is a reason only if the check and the apply disagree.
      if (typeof occupancy === "string") {
        this.outOfStep();
        return;
      }
      this.occupancy = occupancy;
    }
    this.deltaSeq++;
    this.roomTally = room;
    state.tick = delta.tick;
    state.speed = delta.speed;
    // The host's queue as it stands: what a step neither applied nor
    // dropped waits for the cells to settle (the sim's waitsForCells).
    if (delta.pending) state.pending = delta.pending.map((c) => ({ ...c }));
    state.cellReads = delta.cellReads;
    state.travelReadyAt = delta.travelReadyAt;
    // The last whole travel-time table is the sim's, for job matching
    // (#313), and no delta carries it: let go of the one a snapshot brought.
    state.travelLast = null;
    // And the copy of congested times the sim's travel table reads (M5-15).
    state.travelBasis = null;
    state.demand = copyDemand(delta.demand);
    state.redevelopedToday = delta.redevelopedToday;
    if (delta.budget) state.budget = copyBudget(delta.budget);
    if (expropriations) state.expropriations = expropriations;
    const grew = delta.milestones !== undefined && delta.milestones.length !== state.milestones.length;
    if (delta.milestones) state.milestones = delta.milestones.slice();
    if (delta.plans) state.plans = delta.plans;
    if (delta.stops) state.stops = delta.stops;
    if (delta.lines) state.lines = withLines(state.lines, delta.lines.rows, delta.lines.freed);
    if (delta.linePaths) state.linePaths = delta.linePaths;
    if (delta.busTrips) state.busTrips = delta.busTrips;
    if (delta.lineCrowds) state.lineCrowds = delta.lineCrowds;
    if (delta.bikeTrips) state.bikeTrips = delta.bikeTrips;
    if (delta.jobs) state.jobs = structuredClone(delta.jobs);
    if (delta.traffic) {
      state.traffic = applyTrafficDelta(state.traffic, delta.traffic);
      this.observeTraffic();
    }
    if (undo) state.undo = undo;
    state.rng.set(delta.rng);
    state.centre = { ...delta.centre };
    const statTotals = applyStatsDelta(state.stats, delta.stats);
    for (const entry of delta.log) state.log.push(entry);
    for (const spent of delta.logSpent) state.logSpent.push(spent);
    this.logFrom += delta.log.length;
    // Same paging as live state, so the copy stays the same shape.
    while (state.log.length > LOG_LIVE_LIMIT) {
      state.log.splice(0, LOG_PAGE_SIZE);
      state.logSpent.splice(0, LOG_PAGE_SIZE);
      state.logOffset += LOG_PAGE_SIZE;
    }
    this.hostStats = { timings: delta.timings, jobs: delta.jobReports ?? this.hostStats.jobs, jobWorker: delta.jobWorker ?? this.hostStats.jobWorker };
    // The copy now holds what these commands did, so their senders can look.
    delta.log.forEach((entry, i) => {
      if (entry.playerId === this.playerId) this.settle(entry.seq, { ok: true, spent: delta.logSpent[i] ?? 0 });
    });
    this.settleDropped(delta);
    const buildingIds = delta.buildings ? [...delta.buildings.ids] : [];
    // A milestone that grows a landmark changes how it is drawn and described, though its row stays as it was (M4-17).
    if (grew) for (const id of landmarkIds(state.buildings)) if (!buildingIds.includes(id)) buildingIds.push(id);
    buildingIds.sort((a, b) => a - b);
    const peopleIds = delta.people ? [...delta.people.ids] : [];
    this.notePlanChanges(delta.plans !== undefined, roadChunks, buildingIds);
    this.notify({
      kind: "delta",
      roadChunks,
      roadNodes,
      roadSegs,
      cellChunks,
      buildingChunks,
      buildingIds,
      peopleIds,
      statTotals: typeof statTotals === "string" ? [] : statTotals,
      statSamples: delta.stats.samples.length / STAT_TOTALS.length,
      steps: delta.steps,
    });
  }

  private settleDropped(delta: Extract<FromSimMessage, { type: "delta" }>): void {
    for (const drop of delta.dropped ?? []) {
      if (drop.playerId === this.playerId) this.settle(drop.seq, { ok: false, reason: drop.reason });
    }
  }

  /**
   * Moves `nextSeq` past every seq of this player's in the snapshot's log
   * and queue. Seqs start at 1 on every page load and the player id stays
   * the same, so without this a command queued before a reload, and kept in
   * the save, could be taken for one sent since.
   */
  private skipSeqs(state: SimState): void {
    for (const command of [...state.log, ...state.pending]) {
      if (command.playerId === this.playerId && command.seq >= this.nextSeq) this.nextSeq = command.seq + 1;
    }
    // A stroke id is the seq of the stroke's first command (M2 review, #147).
    // Its log entry can have left the live log while its undo record stays,
    // and a new stroke must not take its id.
    for (const record of state.undo) {
      if (record.playerId === this.playerId && record.stroke !== undefined && record.stroke >= this.nextSeq) this.nextSeq = record.stroke + 1;
    }
  }

  private settle(seq: number, result: SettledResult): void {
    const resolve = this.outcomes.get(seq);
    if (!resolve) return;
    this.outcomes.delete(seq);
    this.queued.delete(seq);
    resolve(result);
  }

  /**
   * Settles queued commands against a snapshot, when the deltas that would
   * have said what became of them were missed. One in the snapshot's log
   * after the copy's was applied; one still in its queue waits for a later
   * delta. Any other was dropped by a step whose delta went missing, and
   * the reason went with it.
   */
  private settleFromSnapshot(state: SimState): void {
    if (this.queued.size === 0) return;
    /** Each applied seq of this player's, with what its command spent. */
    const applied = new Map<number, number>();
    state.log.forEach((entry, i) => {
      // Entries the copy already had may carry this player's seqs from before a reload.
      if (state.logOffset + i >= this.logFrom && entry.playerId === this.playerId) applied.set(entry.seq, state.logSpent[i] ?? 0);
    });
    const pending = new Set(state.pending.filter((c) => c.playerId === this.playerId).map((c) => c.seq));
    for (const seq of [...this.queued]) {
      const spent = applied.get(seq);
      if (spent !== undefined) this.settle(seq, { ok: true, spent });
      else if (!pending.has(seq)) this.settle(seq, { ok: false, reason: "This change was not made" });
    }
  }

  /** Out of step with the host. Drop deltas until a snapshot resets us. */
  private outOfStep(): void {
    if (!this.awaitingSnapshot) this.requestSnapshot();
  }

  private notify(update: MirrorUpdate): void {
    for (const listener of this.listeners) listener(update);
  }
}

/** Whether a delta's bus lines (M6-04) are malformed: a bad row, a bad freed id, or one id twice. */
function lineDeltaProblem(lines: { rows: unknown[]; freed: unknown[] }): boolean {
  if (lines.rows.some((row) => checkLineRow(row) !== null) || lines.freed.some((id) => !Number.isSafeInteger(id) || (id as number) < 0)) return true;
  const ids = [...lines.rows.map((row) => (row as { id: number }).id), ...(lines.freed as number[])];
  return new Set(ids).size !== ids.length;
}
