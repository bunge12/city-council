// The messages between a sim host and a client. Today the host is a Web
// Worker; with multiplayer it becomes a server and these same shapes go over
// a WebSocket. Keep them plain JSON data plus typed arrays, and bump
// PROTOCOL_VERSION on any change to a shape.

import type { BuildingDelta } from "./buildings/delta";
import type { Command, CommandResult, DroppedCommand } from "./commands";
import type { CentreState } from "./landvalue/centre";
import type { DemandState } from "./demand/demand";
import type { BudgetState } from "./economy/budget";
import type { ExpropriationDelta } from "./economy/compensation";
import type { JobsState } from "./jobs/jobs";
import type { LogEntry } from "./log";
import type { PlanState } from "./plans/plans";
import type { PlanItemInput } from "./plans/commands";
import type { PlanRehearsal } from "./plans/preview";
import type { PopDelta } from "./pops/delta";
import type { HomeCommute } from "./pops/where";
import type { StatsDelta } from "./stats/stats";
import type { RoadDelta } from "./roads/delta";
import type { RoadTypeTable } from "./roads/types";
import type { SimState, Speed } from "./state";
import type { UndoDelta } from "./undo";
import type { TrafficDelta } from "./traffic/traffic";
import type { SegmentTrips, TripPops, TripPopsMany, TripQueryRefusal, ZoneWalking } from "./traffic/routes";
import { TRIP_POPS_PAIRS_LIMIT } from "./traffic/routes";
import { RIDE_PAIRS_LIMIT, type PairRides } from "./traffic/rides";
import { WALK_ZONES_LIMIT, type ZoneWalks } from "./traffic/walks";
import type { CellDelta } from "./zoning/delta";
import type { StopState } from "./transit/stops";
import type { LineRow } from "./transit/lines";
import type { LinePathState } from "./transit/line-paths";
import type { BusTripState } from "./transit/bus-trips";
import type { LineCrowdState } from "./transit/crowding";
import type { BikeTripState } from "./traffic/cycling";

/** Version of the message shapes below. Every message carries it as `v`. */
export const PROTOCOL_VERSION = 67;

// ---- Client to sim ----

/** Asks the sim to validate and queue a command. */
export interface CommandMessage {
  v: typeof PROTOCOL_VERSION;
  type: "command";
  command: Command;
}

/** Asks for a full copy of the current state. */
export interface RequestSnapshotMessage {
  v: typeof PROTOCOL_VERSION;
  type: "requestSnapshot";
}

/**
 * Says the client has taken the delta numbered `seq`, applied or not. A host
 * sends the next delta only once the last is taken, so a client slower than
 * the sim gets fewer, larger deltas instead of a queue that grows without
 * end (issue #345).
 */
export interface DeltaAckMessage {
  v: typeof PROTOCOL_VERSION;
  type: "deltaAck";
  seq: number;
}

/**
 * Asks the sim to rehearse plan `plan`, or the items `items` of it, on its
 * own state (M5-02, `rehearsePlan`). A big plan takes longer to rehearse
 * than a frame, so the client asks the sim rather than rehearse its copy on
 * the main thread, and prices the answer itself with `pricePlan`. `id` is
 * the client's own, echoed in the answer. With `draft` instead of `plan`,
 * it rehearses items that are not stored, as `AddPlanItems` carries them: a
 * tool's draft (M5.6-13, `rehearseDraft`, protocol version 46). The answer's
 * plan is then -1.
 */
export type RehearsePlanMessage =
  | { v: typeof PROTOCOL_VERSION; type: "rehearsePlan"; id: number; plan: number; items?: number[] }
  | { v: typeof PROTOCOL_VERSION; type: "rehearsePlan"; id: number; draft: PlanItemInput[] };

/**
 * Asks which pairs of zones the last assignment routed over road segment
 * `segment` in period `period`, with their cars (M5-25, protocol version
 * 38, `segmentTrips`). The client has no pop rows to build the trips from,
 * so it asks the sim. `id` is the client's own, echoed in the answer.
 */
export interface AskSegmentTripsMessage {
  v: typeof PROTOCOL_VERSION;
  type: "askSegmentTrips";
  id: number;
  segment: number;
  period: number;
}

/**
 * Asks for up to `count` pops whose trip in period `period` is on zone
 * `origin` to `destination` (M5-25, protocol version 38, `tripPops`). `id`
 * is the client's own, echoed in the answer.
 */
export interface AskTripPopsMessage {
  v: typeof PROTOCOL_VERSION;
  type: "askTripPops";
  id: number;
  origin: number;
  destination: number;
  period: number;
  count: number;
}

/**
 * Asks `tripPops` for each of `pairs`, each an origin and a destination, in
 * one question (#541, protocol version 40, `tripPopsMany`): the sim builds
 * the trip table once for all of them. `id` is the client's own, echoed in
 * the answer.
 */
export interface AskTripPopsManyMessage {
  v: typeof PROTOCOL_VERSION;
  type: "askTripPopsMany";
  id: number;
  pairs: [number, number][];
  period: number;
  count: number;
}

/**
 * Asks the average commute of the pops living in building `building`, the
 * sim's `homeCommute` (#485, protocol version 42): a client holds no pops.
 * `id` is the client's own, echoed in the answer.
 */
export interface AskHomeCommuteMessage {
  v: typeof PROTOCOL_VERSION;
  type: "askHomeCommute";
  id: number;
  building: number;
}

/**
 * Asks the trips made on foot out of traffic zone `zone`, the sim's
 * `zoneWalking` (M6-07, protocol version 58): they load no road, so no
 * other question lists them. `id` is the client's own, echoed in the answer.
 */
export interface AskZoneWalkingMessage {
  v: typeof PROTOCOL_VERSION;
  type: "askZoneWalking";
  id: number;
  zone: number;
}

/**
 * Asks for up to `count` picks of the people on foot in period `period` in
 * and out of the traffic zones `zones`, the sim's `zoneWalks` (M6-15,
 * protocol version 64). `id` is the client's own, echoed in the answer.
 */
export interface AskZoneWalksMessage {
  v: typeof PROTOCOL_VERSION;
  type: "askZoneWalks";
  id: number;
  zones: number[];
  period: number;
  count: number;
}

/**
 * Asks for up to `count` picks of the people riding a bike in period
 * `period` on `pairs`, each an origin and a destination traffic zone, the
 * sim's `pairRides` (M6-16, protocol version 67). `id` is the client's own,
 * echoed in the answer.
 */
export interface AskPairRidesMessage {
  v: typeof PROTOCOL_VERSION;
  type: "askPairRides";
  id: number;
  pairs: [number, number][];
  period: number;
  count: number;
}

export type ToSimMessage = CommandMessage | RequestSnapshotMessage | DeltaAckMessage | RehearsePlanMessage | AskSegmentTripsMessage | AskTripPopsMessage | AskTripPopsManyMessage | AskHomeCommuteMessage | AskZoneWalkingMessage | AskZoneWalksMessage | AskPairRidesMessage;

// ---- Sim to client ----

/**
 * The whole state at one tick, the whole road network, every zoning
 * cell's zone and density, every building and every pop included. A
 * client replaces its copy with this. It is the only message that carries
 * pop rows: a copy's pop table is as of its last snapshot (M3-05). `logFrom` is the absolute log index the next
 * delta's entries start at, and `deltaSeq` is the next delta's `seq`.
 */
export interface SnapshotMessage {
  v: typeof PROTOCOL_VERSION;
  type: "snapshot";
  state: SimState;
  logFrom: number;
  deltaSeq: number;
}

/**
 * Wall time one system took on the host, in milliseconds. Host measurement
 * for the debug panel, not game state: two hosts will report different
 * numbers for the same city.
 */
export interface SystemTiming {
  system: string;
  ms: number;
}

/**
 * What the host knows of a background job, for the debug panel (M5-11).
 * Host measurement, not game state: the start and land ticks are the
 * city's, the times are this host's.
 */
export interface JobReport {
  id: number;
  kind: string;
  start: number;
  land: number;
  /** Where its work ran: in the job worker, or inline in the host's thread because no worker could start. */
  where: "worker" | "inline";
  /** Milliseconds of work, as whoever ran it measured them; null while it runs. */
  workMs: number | null;
  /** Milliseconds the step on the land tick waited for the output; 0 when it was there in time. */
  waitMs: number;
  /** True while the step on its land tick is waiting for it. */
  waiting: boolean;
  /** True once its output has landed. */
  landed: boolean;
}

/**
 * Whether a host's job worker is running (M5-11): still starting, running,
 * none, so jobs run inline, or failed, which stops the city on the next
 * land tick rather than land a job without its output.
 */
export type JobWorkerStatus = "starting" | "running" | "none" | "failed";

/**
 * What changed since the previous delta or snapshot: the tick, the speed,
 * new log entries, changed road rows, changed zoning cells and the
 * buildings that came or went. `seq` counts deltas from 0 and
 * `logFrom` is the absolute log index of `log[0]`, so a client that misses
 * one can tell and ask for a snapshot.
 */
export interface DeltaMessage {
  v: typeof PROTOCOL_VERSION;
  type: "delta";
  seq: number;
  tick: number;
  speed: Speed;
  logFrom: number;
  log: LogEntry[];
  /** The whole dollars each entry of `log` took from the treasury, one per entry, as `SimState.logSpent` holds them (M4-03). */
  logSpent: number[];
  /**
   * The whole road type table (built-in types are not in it, only the
   * player's custom ones). Sent when a CreateRoadType or DeleteRoadType
   * replaced it. Applied before `roads`, so new segments find their type.
   */
  roadTypes?: RoadTypeTable;
  /** Road rows added, changed or removed. Left out when no road changed. */
  roads?: RoadDelta;
  /**
   * Zoning cells painted, and the cells of segments a road change laid out
   * again. Left out when no cell changed. Applied after `roads`.
   */
  cells?: CellDelta;
  /**
   * Buildings added, removed, or become vacant, abandoned or back in use
   * (M3-24, protocol version 20), as whole rows. Left out when none was.
   * Applied after `cells`.
   */
  buildings?: BuildingDelta;
  /**
   * The people and jobs filled of every building whose numbers changed,
   * read when the delta is built (M3-05, protocol version 16). Left out
   * when none did. Pop rows never travel in a delta; see `SnapshotMessage`.
   */
  people?: PopDelta;
  /**
   * How the undo history changed since the last delta or snapshot, when it
   * did: the records it kept and the ones added (undo.ts). Left out
   * otherwise.
   */
  undo?: UndoDelta;
  /**
   * Commands accepted into the queue that a step then dropped, with why,
   * for every player. Left out when none was. Together with `log` it
   * settles every command the steps covered: each was applied, and is in
   * `log`, or dropped, and is here.
   */
  dropped?: DroppedCommand[];
  /**
   * The generator's four words after the last step, a copy. Always sent:
   * the grower (M2-10) draws from it on growing ticks, and a copy whose
   * generator fell behind would hash differently from the sim.
   */
  rng: Uint32Array;
  /**
   * `cellReads` after the last step, always sent, like `rng`: a copy
   * without it would hash differently from the sim (M2 review, #147,
   * protocol version 12).
   */
  cellReads: number;
  /**
   * The city centre after the last step, a copy (M3-13, protocol version
   * 13). Always sent, like `rng`: land value measures from it, and a copy
   * whose centre fell behind would hash differently from the sim.
   */
  centre: CentreState;
  /**
   * The city statistics after the last step (M3-04, protocol version 14):
   * the totals that changed since the last delta (M3-05, version 16), the
   * yearly counts, copies, and any monthly samples taken since the last
   * delta. Always sent, like `centre`: a copy whose totals or history fell
   * behind would hash differently from the sim.
   */
  stats: StatsDelta;
  /**
   * `travelReadyAt` after the last step, always sent, like `cellReads`: a
   * copy without it would hash differently from the sim (issue #177,
   * protocol version 15).
   */
  travelReadyAt: number;
  /**
   * The four demand bars and their parts after the last step, a copy (M3-06,
   * protocol version 17; the residential bar's satisfaction part, M3-10,
   * version 19; each bar's tax part, M4-07, version 29). Always sent, like `centre`: the bars move once a
   * day, the client shows what pushes them, and a copy whose bars fell
   * behind would hash differently from the sim.
   */
  demand: DemandState;
  /**
   * `redevelopedToday` after the last step, always sent, like `cellReads`:
   * a copy without it would hash differently from the sim (M3-14, protocol
   * version 21).
   */
  redevelopedToday: number;
  /**
   * The treasury, the ledger and the tax rates, a copy, when any changed
   * since the last delta (M4-02, protocol version 24); with the development
   * charges since protocol version 27 (M4-08), and with the open loans since
   * protocol version 31 (M4-11). Left out otherwise.
   */
  budget?: BudgetState;
  /**
   * How the expropriation list changed since the last delta, when it did:
   * the records dropped from its head and the ones added (M4-09, protocol
   * version 28). Left out otherwise.
   */
  expropriations?: ExpropriationDelta;
  /**
   * The milestones reached, a copy, when one was reached or credited since
   * the last delta (M4-12, protocol version 30). Left out otherwise. A
   * client finds what a new one opens from `MILESTONES`.
   */
  milestones?: Int32Array;
  /**
   * Every plan and its items, a copy, when a plan command or an undo
   * changed them since the last delta (M5-01, protocol version 33). Left
   * out otherwise. The sim replaces its plans on every change, so the host
   * tells by reference.
   */
  plans?: PlanState;
  /**
   * Every bus stop, a copy, when a stop command, or a road command or an
   * undo that moved or removed a stop, changed them since the last delta
   * (M6-03, protocol version 56). At most `stops.max` rows, so the whole
   * table goes rather than the rows that changed. Left out otherwise. The
   * sim replaces them on every change, so the host tells by reference.
   */
  stops?: StopState;
  /**
   * The bus lines that changed since the last delta, each whole, ascending
   * by id, and the ids of the lines deleted (M6-04, protocol version 57).
   * Left out when no line changed. The sim replaces the lines on every
   * change, so the host tells by reference and then compares line by line.
   */
  lines?: { rows: LineRow[]; freed: number[] };
  /**
   * Every line's path and hop times (M6-08, protocol version 59), whole,
   * when an assignment landed them since the last delta. Left out
   * otherwise. The landing replaces them, so the host tells by reference.
   */
  linePaths?: LinePathState;
  /**
   * The trips by bus and each stop's riders (M6-09, protocol version 61),
   * whole, when an assignment landed them since the last delta. Left out
   * otherwise. The landing replaces them, so the host tells by reference.
   */
  busTrips?: BusTripState;
  /**
   * Each line's crowding and extra wait (M6-10, protocol version 62), whole,
   * when an assignment landed them since the last delta. Left out
   * otherwise. The landing replaces them, so the host tells by reference.
   */
  lineCrowds?: LineCrowdState;
  /**
   * The trips by bike between zones (M6-11, protocol version 66), whole,
   * when an assignment landed them since the last delta. Left out
   * otherwise. The landing replaces them, so the host tells by reference.
   */
  bikeTrips?: BikeTripState;
  /**
   * The commands still queued, the ones waiting for the cells to settle,
   * when the queue changed since the last delta. Left out otherwise: a
   * stroke can wait through many deltas.
   */
  pending?: Command[];
  /**
   * The background jobs in flight and the test job's figures, a copy
   * without any job's output, which the client never needs (M5-11, protocol
   * version 34). Sent when they changed since the last delta. Left out
   * otherwise.
   */
  jobs?: JobsState;
  /**
   * How the traffic changed since the last delta, when it did: the stamps
   * of the segments commands touched, and every volume and time when an
   * assignment landed, exactly as state holds them (M5-13, protocol
   * version 37). Left out otherwise.
   */
  traffic?: TrafficDelta;
  /** Steps the host ran since the previous delta, paused steps included. */
  steps: number;
  /** Per-system time of the most recent step, in `step` order. */
  timings: SystemTiming[];
  /**
   * The host's account of the jobs in flight and the last few to land,
   * oldest first, when it changed since the last delta (M5-11). Left out
   * otherwise.
   */
  jobReports?: JobReport[];
  /**
   * Whether the host's job worker is running, still starting, or could not
   * start, so jobs run inline (M5-11). Sent with the first delta and when it
   * changes. Left out otherwise.
   */
  jobWorker?: JobWorkerStatus;
}

/**
 * Whether a command was accepted into the queue. Accepted is not applied:
 * an accepted command applies at the next step and then appears in a
 * delta's `log`, or an earlier command in that step makes it invalid and it
 * appears in the delta's `dropped`.
 */
export interface CommandResultMessage {
  v: typeof PROTOCOL_VERSION;
  type: "commandResult";
  seq: number;
  playerId: string;
  result: CommandResult;
}

/**
 * The answer to a `RehearsePlanMessage`: `rehearsePlan` on the sim's state
 * at `tick`, or why the plan or an item could not be asked about. Every
 * delta up to `tick` is in it.
 */
export interface PlanRehearsalMessage {
  v: typeof PROTOCOL_VERSION;
  type: "planRehearsal";
  id: number;
  tick: number;
  result: PlanRehearsal | { ok: false; reason: string };
}

/**
 * The answer to an `AskSegmentTripsMessage`: `segmentTrips` on the sim's
 * state at `tick`, between two steps, or why it could not be asked. Each
 * pair's cars' worth, `load`, since M5.7-08 (protocol version 49).
 */
export interface SegmentTripsMessage {
  v: typeof PROTOCOL_VERSION;
  type: "segmentTrips";
  id: number;
  tick: number;
  result: SegmentTrips | TripQueryRefusal;
}

/**
 * The answer to an `AskTripPopsMessage`: `tripPops` on the sim's state at
 * `tick`, between two steps, or why it could not be asked.
 */
export interface TripPopsMessage {
  v: typeof PROTOCOL_VERSION;
  type: "tripPops";
  id: number;
  tick: number;
  result: TripPops | TripQueryRefusal;
}

/**
 * The answer to an `AskTripPopsManyMessage`: `tripPopsMany` on the sim's
 * state at `tick`, between two steps, or why it could not be asked. Each
 * pair's trucks, their buildings and loads, since M5.7-15 (protocol version 50).
 */
export interface TripPopsManyMessage {
  v: typeof PROTOCOL_VERSION;
  type: "tripPopsMany";
  id: number;
  tick: number;
  result: TripPopsMany | TripQueryRefusal;
}

/**
 * The answer to an `AskHomeCommuteMessage`: `homeCommute` on the sim's
 * state at `tick`, between two steps, or why it could not be asked.
 */
export interface HomeCommuteMessage {
  v: typeof PROTOCOL_VERSION;
  type: "homeCommute";
  id: number;
  tick: number;
  result: HomeCommute | { ok: false; reason: string };
}

/**
 * The answer to an `AskZoneWalkingMessage`: `zoneWalking` on the sim's
 * state at `tick`, between two steps, or why it could not be asked.
 */
export interface ZoneWalkingMessage {
  v: typeof PROTOCOL_VERSION;
  type: "zoneWalking";
  id: number;
  tick: number;
  result: ZoneWalking | TripQueryRefusal;
}

/**
 * The answer to an `AskZoneWalksMessage`: `zoneWalks` on the sim's state at
 * `tick`, between two steps, or why it could not be asked.
 */
export interface ZoneWalksMessage {
  v: typeof PROTOCOL_VERSION;
  type: "zoneWalks";
  id: number;
  tick: number;
  result: ZoneWalks | TripQueryRefusal;
}

/**
 * The answer to an `AskPairRidesMessage`: `pairRides` on the sim's state at
 * `tick`, between two steps, or why it could not be asked.
 */
export interface PairRidesMessage {
  v: typeof PROTOCOL_VERSION;
  type: "pairRides";
  id: number;
  tick: number;
  result: PairRides | TripQueryRefusal;
}

export type FromSimMessage = SnapshotMessage | DeltaMessage | CommandResultMessage | PlanRehearsalMessage | SegmentTripsMessage | TripPopsMessage | TripPopsManyMessage | HomeCommuteMessage | ZoneWalkingMessage | ZoneWalksMessage | PairRidesMessage;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks the outer shape of a message arriving at the sim, so a host can
 * hand anything from a worker port or a socket to it. Returns the message,
 * or the reason it was refused. The command inside is checked later by
 * `submit`, like any other command.
 */
export function parseToSimMessage(raw: unknown): ToSimMessage | string {
  if (!isRecord(raw)) return "message must be an object";
  if (raw.v !== PROTOCOL_VERSION) {
    return `protocol version ${String(raw.v)} is not supported, expected ${PROTOCOL_VERSION}`;
  }
  switch (raw.type) {
    case "requestSnapshot":
      return { v: PROTOCOL_VERSION, type: "requestSnapshot" };
    case "deltaAck":
      if (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq < 0) return "deltaAck must carry the delta's seq";
      return { v: PROTOCOL_VERSION, type: "deltaAck", seq: raw.seq };
    case "rehearsePlan": {
      const whole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
      if (whole(raw.id) && raw.plan === undefined && raw.draft !== undefined) {
        // What each item holds is the sim's to say, in its answer.
        if (!Array.isArray(raw.draft)) return "rehearsePlan's draft must be a list of plan items";
        return { v: PROTOCOL_VERSION, type: "rehearsePlan", id: raw.id, draft: raw.draft as PlanItemInput[] };
      }
      if (!whole(raw.id) || !whole(raw.plan)) return "rehearsePlan must carry its id and a plan id";
      if (raw.items === undefined) return { v: PROTOCOL_VERSION, type: "rehearsePlan", id: raw.id, plan: raw.plan };
      if (!Array.isArray(raw.items) || !raw.items.every(whole)) return "rehearsePlan's items must be a list of item ids";
      return { v: PROTOCOL_VERSION, type: "rehearsePlan", id: raw.id, plan: raw.plan, items: [...(raw.items as number[])] };
    }
    case "askSegmentTrips": {
      // Numbers here; whether they are whole and name a road and a period is the sim's to say, in its answer.
      if (!Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return "askSegmentTrips must carry its id";
      if (typeof raw.segment !== "number" || typeof raw.period !== "number") return "askSegmentTrips must carry a segment id and a period";
      return { v: PROTOCOL_VERSION, type: "askSegmentTrips", id: raw.id as number, segment: raw.segment, period: raw.period };
    }
    case "askTripPops": {
      if (!Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return "askTripPops must carry its id";
      if (![raw.origin, raw.destination, raw.period, raw.count].every((v) => typeof v === "number")) return "askTripPops must carry an origin, a destination, a period and a count";
      return {
        v: PROTOCOL_VERSION,
        type: "askTripPops",
        id: raw.id as number,
        origin: raw.origin as number,
        destination: raw.destination as number,
        period: raw.period as number,
        count: raw.count as number,
      };
    }
    case "askTripPopsMany": {
      if (!Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return "askTripPopsMany must carry its id";
      if (typeof raw.period !== "number" || typeof raw.count !== "number") return "askTripPopsMany must carry a period and a count";
      const pairs = raw.pairs;
      const bad = "askTripPopsMany must carry a list of [origin, destination] pairs";
      if (!Array.isArray(pairs)) return bad;
      // A list too long for the sim is passed on unread, for the sim to refuse in its answer.
      const read = pairs.length > TRIP_POPS_PAIRS_LIMIT ? [] : pairs;
      const listed: [number, number][] = [];
      // By index, so a sparse list's holes are refused too.
      for (let i = 0; i < read.length; i++) {
        const p: unknown = read[i];
        if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== "number" || typeof p[1] !== "number") return bad;
        listed.push([p[0], p[1]]);
      }
      // Whether each names a pair of zones is the sim's to say, in its answer.
      return {
        v: PROTOCOL_VERSION,
        type: "askTripPopsMany",
        id: raw.id as number,
        pairs: read === pairs ? listed : (pairs as [number, number][]),
        period: raw.period,
        count: raw.count,
      };
    }
    case "askHomeCommute": {
      // Whether it names a building is the sim's to say, in its answer.
      if (!Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return "askHomeCommute must carry its id";
      if (typeof raw.building !== "number") return "askHomeCommute must carry a building id";
      return { v: PROTOCOL_VERSION, type: "askHomeCommute", id: raw.id as number, building: raw.building };
    }
    case "askZoneWalking": {
      // Whether it names a traffic zone is the sim's to say, in its answer.
      if (!Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return "askZoneWalking must carry its id";
      if (typeof raw.zone !== "number") return "askZoneWalking must carry a traffic zone";
      return { v: PROTOCOL_VERSION, type: "askZoneWalking", id: raw.id as number, zone: raw.zone };
    }
    case "askZoneWalks": {
      if (!Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return "askZoneWalks must carry its id";
      if (typeof raw.period !== "number" || typeof raw.count !== "number") return "askZoneWalks must carry a period and a count";
      const zones = raw.zones;
      if (!Array.isArray(zones)) return "askZoneWalks must carry a list of traffic zones";
      // A list too long for the sim is passed on unread, for the sim to refuse in its answer.
      if (zones.length <= WALK_ZONES_LIMIT) for (let i = 0; i < zones.length; i++) if (typeof zones[i] !== "number") return "askZoneWalks must carry a list of traffic zones";
      return { v: PROTOCOL_VERSION, type: "askZoneWalks", id: raw.id as number, zones: zones as number[], period: raw.period, count: raw.count };
    }
    case "askPairRides": {
      if (!Number.isSafeInteger(raw.id) || (raw.id as number) < 0) return "askPairRides must carry its id";
      if (typeof raw.period !== "number" || typeof raw.count !== "number") return "askPairRides must carry a period and a count";
      const bad = "askPairRides must carry a list of [origin, destination] pairs";
      const pairs = raw.pairs;
      if (!Array.isArray(pairs)) return bad;
      // A list too long for the sim is passed on unread, for the sim to refuse in its answer.
      if (pairs.length <= RIDE_PAIRS_LIMIT) {
        for (let i = 0; i < pairs.length; i++) {
          const p: unknown = pairs[i];
          if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== "number" || typeof p[1] !== "number") return bad;
        }
      }
      return { v: PROTOCOL_VERSION, type: "askPairRides", id: raw.id as number, pairs: pairs as [number, number][], period: raw.period, count: raw.count };
    }
    case "command": {
      const command = raw.command;
      if (!isRecord(command)) return "command message must carry a command object";
      return {
        v: PROTOCOL_VERSION,
        type: "command",
        command: {
          seq: command.seq as number,
          playerId: command.playerId as string,
          type: command.type as string,
          payload: command.payload,
        },
      };
    }
    default:
      return `unknown message type "${String(raw.type)}"`;
  }
}
