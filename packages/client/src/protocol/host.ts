import {
  LOG_PAGE_SIZE,
  PROTOCOL_VERSION,
  TICK_MS,
  drainBuildingDelta,
  drainCellDelta,
  drainPopDelta,
  drainRoadChanges,
  encodeRoadDelta,
  encodeStatsDelta,
  logLength,
  mergeRoadChanges,
  parseToSimMessage,
  prepareDerived,
  readLog,
  readLogSpent,
  recordBuildingChanges,
  recordCellChanges,
  recordPopChanges,
  recordRoadChanges,
  captureState,
  createCaptureBuffers,
  diffUndo,
  serialize,
  serializeDetached,
  serializeDetachedSteps,
  serializeSteps,
  step,
  submit,
  rehearseDraft,
  rehearsePlan,
  segmentTrips,
  homeCommute,
  zoneWalking,
  zoneWalks,
  pairRides,
  tripPops,
  tripPopsMany,
  type DroppedCommand,
  type FromSimMessage,
  type LogEntry,
  type SnapshotBuffer,
  type SnapshotSteps,
  type RoadChanges,
  type SegmentTrips,
  type TripQueryRefusal,
  type SimState,
  type StatTotals,
  type BudgetState,
  sameBudget,
  expropriationDelta,
  type Expropriation,
  sameMilestones,
  type SystemTimer,
  type SystemTiming,
  type ToSimMessage,
  type UndoDelta,
  type UndoRecord,
  copyBudget,
  copyDemand,
  hashableJobs,
  trafficDelta,
  trafficPartsLanded,
  jobsLandingNext,
  withJobOutputs,
  type JobData,
  type JobsState,
  type JobWorkerStatus,
  type RoadTypeTable,
  lineDelta,
} from "@city-council/sim";
import { HostJobs } from "./jobs";
import type { HostTransport } from "./transport";

/** How the history went from `sent` to `now`, with the new records copied out of state. */
function undoDelta(sent: readonly UndoRecord[], now: readonly UndoRecord[]): UndoDelta {
  const { kept, added } = diffUndo(sent, now);
  return { kept, added: structuredClone(added) };
}

/**
 * Most steps one `pump` runs. After a stall, such as a background tab or a
 * debugger pause, the host catches up by at most this many steps and drops
 * the rest of the missed time, so the city does not lurch forward on return.
 */
export const MAX_CATCH_UP_STEPS = 8;

/**
 * Most deltas out at once, sent and not yet taken by the client. Two, not
 * one, so a client that never got a delta still gets the next, sees the gap
 * in the numbers and asks for a snapshot.
 */
export const MAX_DELTAS_OUT = 2;

/** How often the worker calls `pump`, in real milliseconds. */
export const PUMP_INTERVAL_MS = 10;

/** `segmentTrips` answers a host keeps: the busiest segments in a street-level view and a panel or two (#652). About 0.5 MB each on the 500,000 city, with its cars' worth (M5.7-08). */
const TRIPS_KEPT = 16;

/**
 * Real milliseconds between steps. At 1x one step per TICK_MS; faster speeds
 * divide that. While paused the host keeps stepping at the 1x rate so queued
 * commands, including the one that unpauses, still apply (see `step`).
 */
export function stepIntervalMs(speed: number): number {
  return TICK_MS / Math.max(speed, 1);
}

/** A clock in real milliseconds. Host code only; the sim never sees it. */
export type Clock = () => number;

/**
 * Hosts one city: answers messages, steps the sim from real time and sends
 * deltas. It runs inside the Web Worker today and is written against a
 * transport and a clock, so a server can host it the same way.
 */
export class SimHost {
  private readonly state: SimState;
  private readonly transport: HostTransport;
  private readonly now: Clock;
  /**
   * The clock each system's time in a step is read from, for the timings a
   * delta carries: the host's clock unless the constructor is given one.
   * The soak gives the time this thread has run, so a step's figure is the
   * worker time the sim took and not the time the thread spent waiting for
   * a core (soak/soak.soak.ts, #612).
   */
  private readonly timingClock: Clock;
  private readonly playerId: string | null;
  /** Absolute log index up to which entries have been read out of state. */
  private logCursor: number;
  /**
   * The whole activity log, oldest first: entries a loaded save carried plus
   * every entry read out of live state since. Live state pages out old
   * entries, so this is the host's full record for saves.
   */
  readonly fullLog: LogEntry[];
  /** Entries read since the last delta. */
  private unsent: LogEntry[] = [];
  /** The money each of `unsent` moved, one per entry (M4-03). */
  private unsentSpent: number[] = [];
  /** Commands the steps since the last delta dropped. */
  private unsentDropped: DroppedCommand[] = [];
  /** Road ids changed since the last delta. */
  private unsentRoads: RoadChanges | null = null;
  /** `seq` of the next delta. */
  private deltaSeq = 0;
  /**
   * `seq` of the first delta the client has not said it took. While
   * `MAX_DELTAS_OUT` are out, the next waits and the steps in between go in
   * it together.
   */
  private ackedSeq = 0;
  private sentTick: number;
  private sentSpeed: number;
  /** The undo history the last delta or snapshot reflected. The sim replaces it on every change. */
  private sentUndo: SimState["undo"];
  /** Which commands the queue held when the last delta went out, as `queueKey` writes them. */
  private sentQueue: string;
  private sentLogFrom: number;
  /** The statistics' write position as the last delta or snapshot left it, so the next delta sends the samples taken since. */
  private sentStatsNext: number;
  /** The running totals as the last delta or snapshot left them, so the next delta sends only those that changed. */
  private sentStatTotals: StatTotals;
  /** The treasury, ledger and tax rates as the last delta or snapshot left them, so the next delta sends them only when they changed. */
  private sentBudget: BudgetState;
  /** The expropriation list as the last delta or snapshot left it, the state's own, never copied. */
  private sentExpropriations: readonly Expropriation[];
  /** The milestones reached as the last delta or snapshot left them, a copy (M4-12). */
  private sentMilestones: Int32Array;
  /** The plans the last delta or snapshot reflected, the state's own: the sim replaces them on every change (M5-01). */
  private sentPlans: SimState["plans"];
  /** The bus stops the last delta or snapshot reflected, the state's own: the sim replaces them on every change (M6-03). */
  private sentStops: SimState["stops"];
  /** The bus lines the last delta or snapshot reflected, the state's own: the sim replaces them on every change (M6-04). */
  private sentLines: SimState["lines"];
  /** The lines' paths the last delta or snapshot reflected, the state's own: each landing replaces them (M6-08). */
  private sentLinePaths: SimState["linePaths"];
  /** The trips by bus the last delta or snapshot reflected, the state's own: each landing replaces them (M6-09). */
  private sentBusTrips: SimState["busTrips"];
  /** The lines' crowding the last delta or snapshot reflected, the state's own: each landing replaces it (M6-10). */
  private sentLineCrowds: SimState["lineCrowds"];
  private sentBikeTrips: SimState["bikeTrips"];
  /** The custom road types the last delta or snapshot reflected, the network's own: the sim replaces the table on every change (M5.6-06). */
  private sentRoadTypes: RoadTypeTable;
  private stepsSinceDelta = 0;
  /**
   * What an autosave copies the city into and writes it out to, kept from
   * one save to the next (issue #158). A save taken while another still
   * holds them, before its `release`, uses fresh buffers as before.
   */
  private readonly captureBuffers = createCaptureBuffers();
  private readonly saveBuffer: SnapshotBuffer = { buffer: null };
  private saveBuffersHeld = false;
  private lastTimings: SystemTiming[] = [];
  /** Real time not yet turned into steps. */
  private owedMs = 0;
  /**
   * Real time the clock has paced the sim for: time passed while neither
   * held nor hidden, less what a stall or a job's wait dropped (see `pump`).
   * Steps run over it at the speed's rate, so a test can measure that rate
   * without counting time the machine kept the worker from running (#775).
   */
  private pacedMs = 0;
  private lastPump: number;
  /** While true, `pump` steps nothing and only `advance` moves the sim (see `hold`). */
  private held = false;
  /** While true the player cannot see the city and `pump` steps nothing (see `setHidden`). */
  private hidden = false;
  /** Where the background jobs' work runs (jobs.ts, M5-11). */
  private readonly jobs: HostJobs;
  /** The jobs as the last delta or snapshot left them, the state's own: they are replaced, never changed in place. */
  private sentJobs: JobsState;
  /** The traffic as the last delta or snapshot left it, the state's own object: each landing replaces it with one of a new `from`, so the figures need no copy here (M5-13). */
  private sentTraffic: SimState["traffic"];
  private sentJobReports: number;
  private sentJobWorker: JobWorkerStatus;
  /** True after a snapshot: the next delta carries the job reports and the worker's status, whether or not they changed, for the copy the snapshot started. */
  private jobReportsOwed = true;
  /**
   * `segmentTrips` answers by segment, period and the tick that period was
   * last routed, newest last (M5 review, #652). Each takes about one pass of
   * searches on this thread, 0.7 to 1 s on the 500,000 city, and the cars
   * and the traffic panel ask for the same busy segments again and again.
   * Emptied when a road changes. A kept answer has the pops as they were at
   * its first asking since the period was routed, not as they are now.
   */
  private readonly tripsKept = new Map<string, SegmentTrips | TripQueryRefusal>();
  private tripsWorkedCount = 0;
  /** The steps an `advance` has still to run, held up by a job whose output had not arrived, and who to tell once they have run. */
  private advancing: { steps: number; done: (() => void)[] } | null = null;
  /** Saves waiting in `finishJobs`. While any does, the host takes no step, so no new job starts before the save is copied. */
  private finishing = 0;

  /**
   * `pagedLog` is the entries that have left live state, as a loaded save
   * gives them; a new city has none.
   *
   * `playerId` is who is on the other end of `transport`. The host knows
   * that from the connection, so it stamps the id on every command and
   * ignores the one the message claims: otherwise a client could send
   * commands in another player's name. Null trusts the message, which is
   * only for tests that play several players over one transport. A host
   * with more than one connection must stamp each connection's own id.
   *
   * `jobs` runs the background jobs' work, in a job worker where it has
   * one. Left out, every job runs inline in this thread, as where no worker
   * can start.
   */
  constructor(
    state: SimState,
    transport: HostTransport,
    now: Clock,
    pagedLog: readonly LogEntry[] = [],
    playerId: string | null = null,
    jobs: HostJobs | null = null,
    timingClock: Clock = now,
  ) {
    if (pagedLog.length !== state.logOffset) {
      throw new RangeError(`pagedLog has ${pagedLog.length} entries but ${state.logOffset} have left live state`);
    }
    this.state = state;
    prepareDerived(state);
    // From here on every road and cell change is recorded. Earlier ones
    // reach a client in the snapshot it asks for first.
    recordRoadChanges(state.roads);
    recordCellChanges(state);
    recordBuildingChanges(state);
    recordPopChanges(state);
    this.fullLog = [...pagedLog, ...state.log];
    this.transport = transport;
    this.now = now;
    this.timingClock = timingClock;
    this.playerId = playerId;
    this.logCursor = logLength(state);
    this.sentTick = state.tick;
    this.sentSpeed = state.speed;
    this.sentUndo = state.undo;
    this.sentQueue = queueKey(state.pending);
    this.sentStatsNext = state.stats.next;
    this.sentStatTotals = { ...state.stats.totals };
    this.sentBudget = copyBudget(state.budget);
    this.sentExpropriations = state.expropriations;
    this.sentMilestones = state.milestones.slice();
    this.sentPlans = state.plans;
    this.sentStops = state.stops;
    this.sentLines = state.lines;
    this.sentLinePaths = state.linePaths;
    this.sentBusTrips = state.busTrips;
    this.sentLineCrowds = state.lineCrowds;
    this.sentBikeTrips = state.bikeTrips;
    this.sentRoadTypes = state.roads.types;
    this.sentLogFrom = this.logCursor;
    this.lastPump = now();
    this.jobs = jobs ?? new HostJobs(null, now);
    this.sentJobs = state.jobs;
    this.sentTraffic = state.traffic;
    this.sentJobReports = this.jobs.reportVersion;
    this.sentJobWorker = this.jobs.workerStatus;
    // An `advance` a late job held up goes on once the output is in.
    this.jobs.onOutput(() => this.resumeAdvance());
    transport.onMessage((raw) => this.receive(raw));
  }

  /** Current tick, for tests and the worker's own checks. */
  get tick(): number {
    return this.state.tick;
  }

  /** Seed of the hosted city. */
  get seed(): number {
    return this.state.seed;
  }

  /**
   * The city as snapshot bytes with its whole log inside, for a city file.
   * Taken between steps, so it is always a whole tick. The cost grows with
   * the length of the log, so this is for a download, not for every save.
   */
  snapshotBytes(): Uint8Array {
    return serialize(this.withOutputs(), this.fullLog.slice(0, this.state.logOffset));
  }

  /**
   * The state with the output of every job in flight, as a save stores it
   * (M5-11). Throws while a job's output is still in the worker: a save
   * waits for `finishJobs` first.
   */
  private withOutputs(): SimState {
    return withJobOutputs(this.state, (job) => this.jobs.outputOf(job));
  }

  /** Whether a background job is in flight whose output is not in state: a save finishes it first (`finishJobs`). */
  get jobsInFlight(): boolean {
    return this.state.jobs.flight.some((job) => job.output === null);
  }

  /**
   * Whether a save now would have to wait for a background job: one in
   * flight whose output the worker has not sent back yet (M5-11).
   */
  get jobsRunning(): boolean {
    return !this.jobs.allReady(this.state.jobs.flight);
  }

  /**
   * Resolves once every job in flight has its output here, from the worker
   * or run inline, so a save can store the outputs (M5-11, M5.md "Where the
   * assignment runs"), with the milliseconds that took. The sim steps on
   * meanwhile. A save taken straight after, before the next step, finds
   * every output.
   */
  finishJobs(): Promise<number> {
    const started = this.now();
    // No step until the save is copied: a step could start a job the save
    // would wait for in turn, without end once jobs overlap.
    this.finishing++;
    return new Promise<number>((resolve, reject) => {
      const check = (): void => {
        this.jobs.finishInline(this.state.jobs.flight);
        if (this.jobs.allReady(this.state.jobs.flight)) {
          stop();
          resolve(this.now() - started);
        } else if (this.jobs.failed !== null) {
          stop();
          reject(new Error(`the job worker failed: ${this.jobs.failed}`));
        }
      };
      const stop = this.jobs.onOutput(check);
      check();
    }).finally(() => {
      // Steps again on the next task: the caller's continuation, which
      // copies the city, runs first, as a microtask of this one.
      setTimeout(() => {
        this.finishing--;
        this.resumeAdvance();
      }, 0);
    });
  }

  /** Whether the next step must wait: a save is finishing the jobs, or the step would land a job whose output is not here. */
  private mustWait(): boolean {
    return this.finishing > 0 || this.jobs.blocked(jobsLandingNext(this.state));
  }

  /** For tests: the job worker's outputs are kept back until `releaseJobs`, as if it were slow (jobs.ts). */
  holdJobs(): void {
    this.jobs.hold();
  }

  /** Hands over the outputs `holdJobs` kept back. */
  releaseJobs(): void {
    this.jobs.release();
  }

  /**
   * The city for a local save: snapshot bytes without the entries that have
   * left live state, and those entries as pages of `LOG_PAGE_SIZE`, from
   * page `pagesStored` on. The caller stores each page once, so a save
   * writes only the live part of the log however long the log is.
   * `pageCount` is how many pages the snapshot counts on in all.
   */
  saveBytes(pagesStored: number): LocalSave {
    // Live state pages entries out a whole page at a time, so this only
    // fails for a city that came from a file someone edited. Keep its log
    // inside the snapshot, as before.
    if (this.state.logOffset % LOG_PAGE_SIZE !== 0) return { bytes: this.snapshotBytes(), pages: [], pageCount: 0 };
    return { bytes: serializeDetached(this.withOutputs()), ...this.logPages(pagesStored) };
  }

  /**
   * Starts the local save `saveBytes` makes, of the city as it is on this
   * tick, to be written a part at a time. Writing a large city at once
   * holds the next ticks up (issue #83), so a save taken while the city
   * runs is started here, for the cost of copying the typed arrays, and
   * each call of `steps.next()` after that does one part. The caller
   * leaves time for a pump between parts. The sim steps on meanwhile and
   * the save does not see it.
   *
   * A background job whose output is still in the worker does not hold
   * the steps (issue #628): the copy is taken now without that output,
   * and the output goes into the copy when it arrives. `outputs` resolves
   * then, with the milliseconds it waited; `steps` may run only after.
   * The output is the one the job would give on any machine, so the save
   * is the same as one that waited for it first.
   */
  startSave(pagesStored: number): PendingSave {
    // A large city's capture and bytes are tens of megabytes, and fresh ones
    // every autosave make the collections that hold a tick up. So the save
    // writes into buffers kept from the last one, unless that one has not
    // been released yet.
    const keep = !this.saveBuffersHeld;
    let released = false;
    const release = keep
      ? () => {
          if (released) return;
          released = true;
          this.saveBuffersHeld = false;
        }
      : () => undefined;
    if (keep) this.saveBuffersHeld = true;
    const state = captureState(this.withOutputsHere(), keep ? this.captureBuffers : undefined);
    const { logOffset } = state;
    if (logOffset % LOG_PAGE_SIZE !== 0) {
      const pagedLog = this.fullLog.slice(0, logOffset);
      return { steps: afterOutputs(() => serializeSteps(state, pagedLog)), outputs: this.fillOutputs(state), pages: [], pageCount: 0, release };
    }
    const into = keep ? this.saveBuffer : undefined;
    const pages = this.logPages(pagesStored);
    return { steps: afterOutputs(() => serializeDetachedSteps(state, into)), outputs: this.fillOutputs(state), ...pages, release };
  }

  /** The state with the output of every job in flight that has one here, or can run inline for one. A job still in the worker keeps a null output. */
  private withOutputsHere(): SimState {
    const { flight } = this.state.jobs;
    if (flight.every((job) => job.output !== null)) return this.state;
    const filled = flight.map((job) => {
      if (job.output !== null) return job;
      const output = this.jobs.outputOf(job);
      return output === null ? job : { ...job, output };
    });
    // The spread keeps the keys in the order `state` has them, which is the order a snapshot writes them in.
    return { ...this.state, jobs: { ...this.state.jobs, flight: filled } };
  }

  /**
   * Puts into `copy`, a capture of this host's state, the output of each
   * job its capture left without one, as each arrives from the worker.
   * Resolves with the milliseconds that took, or rejects if the worker
   * fails first. The listener runs as an output arrives, ahead of the
   * host's own, which may step on to the land tick and take the output.
   */
  private fillOutputs(copy: SimState): Promise<number> {
    if (copy.jobs.flight.every((job) => job.output !== null)) return Promise.resolve(0);
    const started = this.now();
    return new Promise<number>((resolve, reject) => {
      const check = (): void => {
        const flight = copy.jobs.flight;
        let missing = false;
        const filled = flight.map((job) => {
          if (job.output !== null) return job;
          const output = this.jobs.outputOf(job);
          if (output === null) {
            missing = true;
            return job;
          }
          // A copy: the live state may come to share these arrays once the
          // job lands, and the save must not see a later tick's changes.
          return { ...job, output: copyJobData(output) };
        });
        copy.jobs = { ...copy.jobs, flight: filled };
        if (!missing) {
          stop();
          resolve(this.now() - started);
        } else if (this.jobs.failed !== null) {
          stop();
          reject(new Error(`the job worker failed: ${this.jobs.failed}`));
        }
      };
      const stop = this.jobs.onOutput(check, true);
      check();
    });
  }

  /** The pages of entries that have left live state, from page `pagesStored` on, and how many there are in all. */
  private logPages(pagesStored: number): { pages: LogPageEntries[]; pageCount: number } {
    const pageCount = this.state.logOffset / LOG_PAGE_SIZE;
    const pages: LogPageEntries[] = [];
    for (let index = pagesStored; index < pageCount; index++) {
      pages.push({ index, entries: this.fullLog.slice(index * LOG_PAGE_SIZE, (index + 1) * LOG_PAGE_SIZE) });
    }
    return { pages, pageCount };
  }

  private receive(raw: unknown): void {
    const message = parseToSimMessage(raw);
    if (typeof message === "string") {
      // Nothing to answer with a seq; drop it. A socket host would log it.
      return;
    }
    this.handle(message);
  }

  private handle(message: ToSimMessage): void {
    switch (message.type) {
      case "command": {
        const command =
          this.playerId === null ? message.command : { ...message.command, playerId: this.playerId };
        this.send({
          v: PROTOCOL_VERSION,
          type: "commandResult",
          seq: command.seq,
          playerId: command.playerId,
          result: submit(this.state, command),
        });
        return;
      }
      case "requestSnapshot":
        this.sendSnapshot();
        return;
      case "rehearsePlan": {
        // Between two pumps, on the sim's own state, so the answer is as of a tick the client has or will have.
        // The rehearsal builds on the roads and takes everything back, leaving them byte for byte as they were,
        // but the road recorder hears each change: what it heard before is kept for the next delta, and what
        // the rehearsal made it hear is dropped, so no delta carries rows that did not change.
        const before = drainRoadChanges(this.state.roads);
        if (before !== null) this.tripsKept.clear();
        this.unsentRoads = mergeRoadChanges(this.unsentRoads, before);
        const result = "draft" in message ? rehearseDraft(this.state, message.draft) : rehearsePlan(this.state, message.plan, message.items);
        drainRoadChanges(this.state.roads);
        this.send({ v: PROTOCOL_VERSION, type: "planRehearsal", id: message.id, tick: this.state.tick, result });
        return;
      }
      case "askSegmentTrips":
        // Between two pumps, on the sim's own state, which they only read (M5-25).
        this.send({ v: PROTOCOL_VERSION, type: "segmentTrips", id: message.id, tick: this.state.tick, result: this.segmentTripsKept(message.segment, message.period) });
        return;
      case "askTripPops":
        this.send({
          v: PROTOCOL_VERSION,
          type: "tripPops",
          id: message.id,
          tick: this.state.tick,
          result: tripPops(this.state, message.origin, message.destination, message.period, message.count),
        });
        return;
      case "askTripPopsMany":
        // One trip table for every pair listed (#541).
        this.send({ v: PROTOCOL_VERSION, type: "tripPopsMany", id: message.id, tick: this.state.tick, result: tripPopsMany(this.state, message.pairs, message.period, message.count) });
        return;
      case "askHomeCommute":
        // Between two pumps, on the sim's own state, which it only reads (#485).
        this.send({ v: PROTOCOL_VERSION, type: "homeCommute", id: message.id, tick: this.state.tick, result: homeCommute(this.state, message.building) });
        return;
      case "askZoneWalking":
        // One trip table, on the sim's own state, which it only reads (M6-07).
        this.send({ v: PROTOCOL_VERSION, type: "zoneWalking", id: message.id, tick: this.state.tick, result: zoneWalking(this.state, message.zone) });
        return;
      case "askZoneWalks":
        // Only the trips in and out of the zones in view, on the sim's own state, which it only reads (M6-15).
        this.send({ v: PROTOCOL_VERSION, type: "zoneWalks", id: message.id, tick: this.state.tick, result: zoneWalks(this.state, message.zones, message.period, message.count) });
        return;
      case "askPairRides":
        // Only the riders on the pairs listed, on the sim's own state, which it only reads (M6-16).
        this.send({ v: PROTOCOL_VERSION, type: "pairRides", id: message.id, tick: this.state.tick, result: pairRides(this.state, message.pairs, message.period, message.count) });
        return;
      case "deltaAck":
        // Only a delta that is out: one already counted, or never sent,
        // changes nothing. Taking one takes those before it, so a delta that
        // never arrived is not waited for.
        if (message.seq < this.ackedSeq || message.seq >= this.deltaSeq) return;
        this.ackedSeq = message.seq + 1;
        // What was stepped while it was out goes now, not at the next pump.
        this.flushDelta();
        return;
    }
  }

  /**
   * Steps the sim for the real time passed since the last pump, then sends
   * one delta if anything changed. Called on a timer by the worker, and
   * directly by tests with a fake clock.
   */
  pump(): void {
    const now = this.now();
    const passed = now - this.lastPump;
    this.owedMs += passed;
    this.lastPump = now;
    if (this.held || this.hidden) {
      this.owedMs = 0;
      this.flushDelta();
      return;
    }
    this.pacedMs += passed;
    let steps = 0;
    while (this.owedMs >= stepIntervalMs(this.state.speed)) {
      if (steps === MAX_CATCH_UP_STEPS) {
        this.dropOwed();
        break;
      }
      // A step that lands a job waits for its output (M5-11). The time it
      // waits is dropped, as after a stall, so the city does not lurch on.
      if (this.mustWait()) {
        this.dropOwed();
        break;
      }
      // Speed can change inside a step, so read the interval before it.
      this.owedMs -= stepIntervalMs(this.state.speed);
      this.stepOnce();
      steps++;
    }
    this.flushDelta();
  }

  /** Drops the real time not yet stepped, which then never counts as paced. */
  private dropOwed(): void {
    this.pacedMs -= this.owedMs;
    this.owedMs = 0;
  }

  /**
   * Real milliseconds the clock has paced the sim for since the host began:
   * time passed while it could step, less time dropped after a stall or a
   * job's wait. Over any span the tick moves by about this times the speed
   * over `TICK_MS`, however slow the machine (#775).
   */
  get paced(): number {
    return this.pacedMs;
  }

  /**
   * Stops the clock stepping the sim: from here on only `advance` does,
   * paused or not, and queued commands wait for it. For tests, which then
   * say how many steps to run instead of waiting on real time, so what they
   * see does not depend on how fast the machine draws (issue #224). The sim
   * is the same either way; only who decides when to step changes.
   */
  hold(): void {
    this.held = true;
  }

  /** Gives stepping back to the clock, starting from now: held time is not caught up. */
  release(): void {
    this.held = false;
    this.owedMs = 0;
    this.lastPump = this.now();
  }

  /** True while `hold` has stopped the clock. */
  get isHeld(): boolean {
    return this.held;
  }

  /**
   * Stops the clock stepping the sim while the page's tab is hidden or its
   * loading screen is up, and gives it back when the city shows again, from then: the time away is not
   * caught up. A tab left in the background would otherwise run the city on
   * for years of game time, upkeep and interest included (#680). Apart from `hold`,
   * so a test's hold outlasts the tab hiding and showing. One host and one
   * page only: a shared city does not stop for one player's tab.
   */
  setHidden(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    if (!hidden) {
      this.owedMs = 0;
      this.lastPump = this.now();
    }
  }

  /** True while `setHidden` has stopped the clock. */
  get isHidden(): boolean {
    return this.hidden;
  }

  /**
   * Runs `steps` steps now, whatever the speed, then sends one delta. At any
   * speed but paused each step is one tick; paused steps apply commands and
   * leave the tick where it is, as `step` does.
   */
  advance(steps: number, done: () => void = () => undefined): void {
    // One that arrives while another waits runs after it.
    if (this.advancing) {
      this.advancing = { steps: this.advancing.steps + steps, done: [...this.advancing.done, done] };
      return;
    }
    this.runAdvance(steps, [done]);
  }

  private runAdvance(steps: number, done: (() => void)[]): void {
    this.advancing = null;
    for (let i = 0; i < steps; i++) {
      // A step that lands a job waits for its output (M5-11), and none runs
      // while a save finishes the jobs: the rest run once it may go on, and
      // only then is the caller told.
      if (this.mustWait()) {
        this.advancing = { steps: steps - i, done };
        this.flushDelta(true);
        return;
      }
      this.stepOnce();
    }
    // Whatever is out: the caller is told the steps are done right after
    // this, and their delta must already be on its way (see `serveClock`).
    this.flushDelta(true);
    for (const tell of done) tell();
  }

  /** Runs the rest of an `advance` a late job or a save held up, if it may go on. */
  private resumeAdvance(): void {
    const advancing = this.advancing;
    if (advancing && !this.mustWait()) this.runAdvance(advancing.steps, advancing.done);
  }

  /** True while the step on a land tick waits for a background job's output (M5-11). */
  get waitingForJob(): boolean {
    return this.jobs.waiting;
  }

  /** True while a save's `finishJobs` holds the steps, until the task after it resolves. */
  get finishingJobs(): boolean {
    return this.finishing > 0;
  }

  /** True while an `advance` waits for a job's output. */
  get advanceWaiting(): boolean {
    return this.advancing !== null;
  }

  private stepOnce(): void {
    const timings: SystemTiming[] = [];
    const starts = new Map<string, number>();
    const timer: SystemTimer = {
      start: (system) => void starts.set(system, this.timingClock()),
      end: (system) => timings.push({ system, ms: this.timingClock() - (starts.get(system) ?? 0) }),
    };
    for (const dropped of step(this.state, timer, this.jobs)) this.unsentDropped.push(dropped);
    this.lastTimings = timings;
    this.stepsSinceDelta++;
    // Read after every step so no entry pages out of live state unread.
    const entries = readLog(this.state, this.logCursor);
    for (const spent of readLogSpent(this.state, this.logCursor)) this.unsentSpent.push(spent);
    this.logCursor += entries.length;
    for (const entry of entries) {
      this.fullLog.push(entry);
      this.unsent.push(entry);
    }
    const roads = drainRoadChanges(this.state.roads);
    if (roads !== null) this.tripsKept.clear();
    this.unsentRoads = mergeRoadChanges(this.unsentRoads, roads);
  }

  /** How many `segmentTrips` questions this host has worked out rather than answered from those kept, for tests. */
  get segmentTripsWorked(): number {
    return this.tripsWorkedCount;
  }

  /** `segmentTrips` for `segment` in `period`, from those kept while the period's routes and the roads are as they were. */
  private segmentTripsKept(segment: number, period: number): SegmentTrips | TripQueryRefusal {
    const key = `${segment}:${period}:${this.state.traffic.periodFrom[period] ?? -1}`;
    const kept = this.tripsKept.get(key);
    if (kept) return kept;
    const result = segmentTrips(this.state, segment, period);
    this.tripsWorkedCount++;
    // A refusal is cheap and may stop holding (no landing yet), so only answers are kept.
    if (!result.ok) return result;
    this.tripsKept.set(key, result);
    if (this.tripsKept.size > TRIPS_KEPT) this.tripsKept.delete(this.tripsKept.keys().next().value as string);
    return result;
  }

  /**
   * Sends what changed since the last delta, unless the client has yet to
   * take `MAX_DELTAS_OUT` of those before it. A worker steps whether or not the page keeps up, and a
   * page that draws a frame in a second took each delta later than the one
   * before: the queue grew without end and every click waited behind it
   * (issues #335, #345). Held back, the changes stay where they are read
   * from and go in one delta once the client says it took one.
   * `force` is for a snapshot, which must follow everything stepped so far,
   * and for `advance`, whose caller waits for the delta of its steps.
   */
  private flushDelta(force = false): void {
    if (!force && this.deltaSeq - this.ackedSeq >= MAX_DELTAS_OUT) return;
    // Cells are read now, like road rows below, so a cell painted and then
    // moved by a road in between goes out once, as what it is now.
    const cells = drainCellDelta(this.state);
    // Building rows too: one added and removed in between goes out once.
    const buildings = drainBuildingDelta(this.state);
    // And each building's people and jobs filled, read now. Pop rows never
    // go in a delta (M3-05): a client's copy has them as of its snapshot.
    const people = drainPopDelta(this.state);
    const stats = encodeStatsDelta(this.state.stats, this.sentStatsNext, this.sentStatTotals);
    const budget = sameBudget(this.state.budget, this.sentBudget) ? undefined : copyBudget(this.state.budget);
    const milestones = sameMilestones(this.state.milestones, this.sentMilestones) ? undefined : this.state.milestones.slice();
    // The list is replaced whenever it changes, never changed in place.
    const expropriations = this.state.expropriations !== this.sentExpropriations ? expropriationDelta(this.sentExpropriations, this.state.expropriations) : undefined;
    // A copy, so the worker can move its buffers.
    const plans = this.state.plans !== this.sentPlans ? structuredClone(this.state.plans) : undefined;
    // And the stops, which the sim replaces whenever they change (M6-03).
    const stops = this.state.stops !== this.sentStops ? structuredClone(this.state.stops) : undefined;
    // And the lines that changed, each whole (M6-04): the rows are fresh plain data.
    const lineChange = this.state.lines !== this.sentLines ? lineDelta(this.sentLines, this.state.lines) : undefined;
    const lines = lineChange && (lineChange.rows.length > 0 || lineChange.freed.length > 0) ? lineChange : undefined;
    // And the lines' paths, whole, when a landing replaced them (M6-08).
    const linePaths = this.state.linePaths !== this.sentLinePaths ? structuredClone(this.state.linePaths) : undefined;
    // And the trips by bus, whole, when a landing replaced them (M6-09).
    const busTrips = this.state.busTrips !== this.sentBusTrips ? structuredClone(this.state.busTrips) : undefined;
    // And the lines' crowding, whole, when a landing replaced it (M6-10).
    const lineCrowds = this.state.lineCrowds !== this.sentLineCrowds ? structuredClone(this.state.lineCrowds) : undefined;
    const bikeTrips = this.state.bikeTrips !== this.sentBikeTrips ? structuredClone(this.state.bikeTrips) : undefined;
    // The same for the custom road types, which the network replaces whenever they change.
    const roadTypes = this.state.roads.types !== this.sentRoadTypes ? structuredClone(this.state.roads.types) : undefined;
    // The jobs are replaced whenever they change. No output goes: the client never reads one.
    const jobs = this.state.jobs !== this.sentJobs ? hashableJobs(this.state.jobs) : undefined;
    // The stamps commands changed, and the figures an assignment, or the parts of one, landed (#592).
    const traffic = trafficDelta(this.sentTraffic, this.state.traffic, trafficPartsLanded(this.sentJobs, this.state, this.sentTick));
    const reportsChanged = this.jobs.reportVersion !== this.sentJobReports;
    const workerChanged = this.jobs.workerStatus !== this.sentJobWorker;
    // Owed after a snapshot, they go with the next delta but do not call for one.
    const jobReports = reportsChanged || this.jobReportsOwed ? this.jobs.reports() : undefined;
    const jobWorker = workerChanged || this.jobReportsOwed ? this.jobs.workerStatus : undefined;
    const changed =
      plans !== undefined ||
      stops !== undefined ||
      lines !== undefined ||
      linePaths !== undefined ||
      busTrips !== undefined ||
      lineCrowds !== undefined ||
      bikeTrips !== undefined ||
      roadTypes !== undefined ||
      jobs !== undefined ||
      traffic !== undefined ||
      reportsChanged ||
      workerChanged ||
      budget !== undefined ||
      expropriations !== undefined ||
      milestones !== undefined ||
      this.unsent.length > 0 ||
      this.unsentDropped.length > 0 ||
      this.unsentRoads !== null ||
      cells !== null ||
      buildings !== null ||
      people !== null ||
      Object.keys(stats.totals).length > 0 ||
      stats.samples.length > 0 ||
      this.state.tick !== this.sentTick ||
      this.state.speed !== this.sentSpeed ||
      this.state.undo !== this.sentUndo;
    if (!changed) return;
    // The queue only when it changed: a stroke waiting for the cells can sit
    // there for many deltas, and copying it into each made garbage the
    // collector then paid for inside a step.
    const queue = queueKey(this.state.pending);
    // Only how the history changed: the whole of it, after fifty strokes
    // at the cap, was megabytes a delta (issue #155). The new records are
    // copied so the message holds none of the state's own objects.
    const undo = this.state.undo !== this.sentUndo ? undoDelta(this.sentUndo, this.state.undo) : undefined;
    const log = this.unsent;
    const dropped = this.unsentDropped;
    // Rows are read now, after every step since the last delta, so an id
    // removed and reused in between goes out once, as what it is now.
    const roads = this.unsentRoads ? encodeRoadDelta(this.state.roads, this.unsentRoads) : undefined;
    const delta: FromSimMessage = {
      v: PROTOCOL_VERSION,
      type: "delta",
      seq: this.deltaSeq,
      tick: this.state.tick,
      speed: this.state.speed,
      logFrom: this.sentLogFrom,
      log,
      logSpent: this.unsentSpent,
      ...(roadTypes ? { roadTypes } : {}),
      ...(roads ? { roads } : {}),
      ...(cells ? { cells } : {}),
      ...(buildings ? { buildings } : {}),
      ...(people ? { people } : {}),
      ...(undo ? { undo } : {}),
      ...(dropped.length > 0 ? { dropped } : {}),
      rng: this.state.rng.slice(),
      cellReads: this.state.cellReads,
      centre: { ...this.state.centre },
      stats,
      travelReadyAt: this.state.travelReadyAt,
      demand: copyDemand(this.state.demand),
      redevelopedToday: this.state.redevelopedToday,
      ...(budget ? { budget } : {}),
      ...(expropriations ? { expropriations } : {}),
      ...(milestones ? { milestones } : {}),
      ...(plans ? { plans } : {}),
      ...(stops ? { stops } : {}),
      ...(lines ? { lines } : {}),
      ...(linePaths ? { linePaths } : {}),
      ...(busTrips ? { busTrips } : {}),
      ...(lineCrowds ? { lineCrowds } : {}),
      ...(bikeTrips ? { bikeTrips } : {}),
      ...(queue !== this.sentQueue ? { pending: this.state.pending.map((c) => ({ ...c })) } : {}),
      ...(jobs ? { jobs } : {}),
      ...(traffic ? { traffic } : {}),
      steps: this.stepsSinceDelta,
      timings: this.lastTimings,
      ...(jobReports ? { jobReports } : {}),
      ...(jobWorker ? { jobWorker } : {}),
    };
    this.deltaSeq++;
    this.unsent = [];
    this.unsentSpent = [];
    this.unsentDropped = [];
    this.unsentRoads = null;
    this.sentTick = this.state.tick;
    this.sentSpeed = this.state.speed;
    this.sentUndo = this.state.undo;
    this.sentQueue = queue;
    this.sentStatsNext = this.state.stats.next;
    this.sentStatTotals = { ...this.state.stats.totals };
    if (budget) this.sentBudget = copyBudget(budget);
    this.sentExpropriations = this.state.expropriations;
    if (milestones) this.sentMilestones = milestones.slice();
    this.sentPlans = this.state.plans;
    this.sentStops = this.state.stops;
    this.sentLines = this.state.lines;
    this.sentLinePaths = this.state.linePaths;
    this.sentBusTrips = this.state.busTrips;
    this.sentLineCrowds = this.state.lineCrowds;
    this.sentBikeTrips = this.state.bikeTrips;
    this.sentRoadTypes = this.state.roads.types;
    this.sentJobs = this.state.jobs;
    this.sentTraffic = this.state.traffic;
    this.sentJobReports = this.jobs.reportVersion;
    this.sentJobWorker = this.jobs.workerStatus;
    this.jobReportsOwed = false;
    this.sentLogFrom += log.length;
    this.stepsSinceDelta = 0;
    // Sent last, once the host has noted what it sent: over a transport
    // that delivers at once, the client can ask for a snapshot from inside
    // this call, and the snapshot must follow this delta, not repeat it.
    // The rows and the undo delta are fresh arrays, so a worker can move them.
    this.transport.send(delta, typedArrayBuffers({ roads, cells, buildings, people, undo, stats, budget, milestones, plans, stops }));
  }

  private sendSnapshot(): void {
    // Anything stepped but unsent goes out first, so deltas and the snapshot
    // agree on where the log stands, whether or not the last delta was taken.
    this.flushDelta(true);
    // The worker keeps stepping its own state, so the snapshot is a copy.
    // The copy's buffers are then moved to the client rather than copied a
    // second time by postMessage.
    // No job's output: the client never reads one, and the assignment's is large.
    const state = structuredClone({ ...this.state, jobs: hashableJobs(this.state.jobs) });
    this.transport.send(
      { v: PROTOCOL_VERSION, type: "snapshot", state, logFrom: this.logCursor, deltaSeq: this.deltaSeq },
      typedArrayBuffers(state),
    );
    // The client's copy is whole from here, so the next delta need not wait
    // for the ones before the snapshot.
    this.ackedSeq = this.deltaSeq;
    this.jobReportsOwed = true;
  }

  private send(message: FromSimMessage): void {
    this.transport.send(message);
  }
}

/** One page of entries that left live state together. */
export interface LogPageEntries {
  index: number;
  entries: LogEntry[];
}

/** What `SimHost.startSave` returns: a `LocalSave` whose bytes are still to be written. */
export interface PendingSave {
  /** Each `next()` writes one part. The last returns the bytes. Not to be started before `outputs` resolves. */
  steps: SnapshotSteps;
  /**
   * Resolves once the save holds the output of every job that was in
   * flight on its tick, with the milliseconds it waited for the worker to
   * send them; rejects if the worker failed first. The sim steps on
   * meanwhile (issue #628).
   */
  outputs: Promise<number>;
  pages: LogPageEntries[];
  pageCount: number;
  /**
   * Hands the save's buffers back to the host once its bytes are stored
   * and nothing reads them any more. Until then the next save allocates
   * buffers of its own. The bytes must not be read after this.
   */
  release(): void;
}

/** What `SimHost.saveBytes` returns. */
export interface LocalSave {
  bytes: Uint8Array;
  /** Pages the caller has not stored yet. */
  pages: LogPageEntries[];
  /** Pages the snapshot counts on being stored, 0 when its log is inside it. */
  pageCount: number;
}

/** Steps that `make` gives, made on the first `next()`, so after the job outputs are in. */
function* afterOutputs(make: () => SnapshotSteps): SnapshotSteps {
  return yield* make();
}

/** A copy of a job's output, every array its own. */
function copyJobData(output: JobData): JobData {
  const copy: JobData = {};
  for (const [key, array] of Object.entries(output)) copy[key] = array.slice();
  return copy;
}

/** The distinct buffers behind every typed array in `value`. */
export function typedArrayBuffers(value: unknown, found = new Set<ArrayBuffer>()): ArrayBuffer[] {
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer) found.add(value.buffer);
  } else if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) typedArrayBuffers(child, found);
  }
  return [...found];
}

/** The commands in a queue, by sender and seq, to tell whether it changed since a delta. */
function queueKey(pending: readonly { playerId: string; seq: number }[]): string {
  let key = "";
  for (const c of pending) key += `${c.playerId.length}:${c.playerId}${c.seq},`;
  return key;
}
