// Running the sim's background jobs off the step (M5-11, CLAUDE.md rule 5).
//
// The sim says when a job starts and when it lands; this decides where its
// work runs. `HostJobs` is the `JobRunner` a host hands to `step`. On the
// start tick it posts the job's input to a job worker, moved and not copied:
// the input is a copy the step made for the job, so moving it costs the sim
// nothing. The worker runs the kind's `run` and posts the output back, moved
// too. On the land tick the step takes the output. A host asks `blocked`
// before each step, and while a job landing on that step has no output yet
// it does not take the step: it waits, so the city never depends on how
// fast the worker was.
//
// No shared memory (M5.md, "Shared memory"): `SharedArrayBuffer` needs COOP
// and COEP headers that GitHub Pages cannot send, and a few typed arrays
// moved once a game day need none.
//
// Nothing here knows about browsers. The worker is reached through a
// `JobPort`, which the Web Worker host (worker.ts), a Node worker thread (the
// soak and the tests) or a server in M10 each make for themselves, and
// `serveJobs` is the worker's end for all of them. Until the worker says it
// is ready, and for good if it never does, jobs run inline: their input is
// kept and `run` runs in the host's thread on the land tick.
//
// A job whose work splits into parts (the assignment, one part a period,
// #569) can use helpers: more workers that the job worker hands parts to
// once it has built what they share (`serveShares`). The job worker
// deals the parts out, runs its own and puts the helpers' back in their
// place, so the host still sees one worker and one output, the same bytes
// however many helpers there were. The host never touches what the parts
// share: it goes from the job worker to each helper directly.

import { BACKGROUND_JOB_KINDS, dealParts, isJobData, jobParts, runJob, type JobData, type JobInFlight, type JobReport, type JobRunner, type JobWorkerStatus } from "@city-council/sim";
import type { Clock } from "./host";

/** Host to job worker: run one job. */
export interface RunJobMessage {
  type: "run";
  id: number;
  kind: string;
  input: JobData;
}

/** Job worker to host. `ready` once it listens; `done` with a job's output and how long its work took; `failed` if it threw. */
export type FromJobWorker =
  | { type: "ready" }
  | { type: "done"; id: number; output: JobData; ms: number }
  | { type: "failed"; id: number; error: string };

/** The host's end of a channel to a job worker. */
export interface JobPort {
  post(message: RunJobMessage, transfer: ArrayBuffer[]): void;
  onMessage(handler: (message: FromJobWorker) => void): void;
  /** Calls `handler` if the worker dies, fails to load or a message cannot be read. Optional for a port that cannot fail. */
  onError?(handler: (reason: string) => void): void;
}

/** The job worker's end of the channel. */
export interface JobWorkerPort {
  post(message: FromJobWorker, transfer: ArrayBuffer[]): void;
  onMessage(handler: (message: unknown) => void): void;
}

/** Job worker to helper: run parts `parts` of job `id` on what they share. */
export interface RunShareMessage {
  type: "share";
  id: number;
  kind: string;
  parts: number[];
  shared: JobData;
}

/** Helper to job worker: the parts' output, or what went wrong. */
export type FromJobHelper = { type: "shareDone"; id: number; output: JobData } | { type: "shareFailed"; id: number; error: string };

/** The job worker's end of a channel to a helper. */
export interface JobHelperPort {
  post(message: RunShareMessage, transfer: ArrayBuffer[]): void;
  onMessage(handler: (message: FromJobHelper) => void): void;
  /** Calls `handler` if the helper dies or fails to load: the job worker then runs the parts it owed itself, rather than wait for good. It may call it more than once. */
  onError?(handler: (reason: string) => void): void;
}

/** A helper's end of its channel to the job worker. */
export interface JobShareWorkerPort {
  post(message: FromJobHelper, transfer: ArrayBuffer[]): void;
  onMessage(handler: (message: unknown) => void): void;
}

/** The most helpers a job worker starts: the assignment has four parts, so three helpers and the job worker run one each (#569). */
export const MAX_JOB_HELPERS = 3;

/**
 * Helpers for a job worker on a machine with `cores` logical cores: one
 * for each core past the page's own thread, the sim worker's and the job
 * worker's, up to `MAX_JOB_HELPERS`. A machine with fewer free cores than
 * workers shares them out; the parts still land on their tick (rule 5).
 */
export function jobHelperCount(cores: number): number {
  return Math.max(0, Math.min(MAX_JOB_HELPERS, Math.floor(cores) - 3));
}

/** A helper: runs each share of a job it is sent and posts the output back, moved. */
export function serveShares(port: JobShareWorkerPort): void {
  port.onMessage((raw) => {
    const message = raw as Partial<RunShareMessage> | null;
    if (message?.type !== "share" || typeof message.id !== "number" || typeof message.kind !== "string" || !isJobData(message.shared)) return;
    const { id, kind, shared } = message;
    let output: JobData;
    try {
      const parts = jobParts(kind);
      if (!parts) throw new Error(`a job of kind "${kind}" has no parts`);
      output = parts.runShare(shared);
    } catch (error) {
      port.post({ type: "shareFailed", id, error: error instanceof Error ? error.message : String(error) }, []);
      return;
    }
    port.post({ type: "shareDone", id, output }, jobBuffers(output));
  });
}

/**
 * `data` with every array its own whole buffer, so moving the buffers moves
 * nothing else. A kind's `input` copies out of state, but an array that is a
 * view into a larger buffer, such as a state array's spare capacity or a
 * `subarray`, would take that buffer, and state with it, to the worker.
 */
export function ownBuffers(data: JobData): JobData {
  let out: JobData | null = null;
  for (const [key, array] of Object.entries(data)) {
    if (array.byteOffset === 0 && array.byteLength === array.buffer.byteLength && array.buffer instanceof ArrayBuffer) continue;
    out ??= { ...data };
    out[key] = array.slice();
  }
  return out ?? data;
}

/** The distinct buffers behind a job's arrays, to move them. */
export function jobBuffers(data: JobData): ArrayBuffer[] {
  const found = new Set<ArrayBuffer>();
  for (const array of Object.values(data)) if (array.buffer instanceof ArrayBuffer) found.add(array.buffer);
  return [...found];
}

/**
 * The job worker: runs each job it is sent and posts the output back,
 * moved. `now` times the work for the debug panel; the work never sees it.
 * A job whose work splits into parts is dealt out between this worker and
 * the helpers still running (#569): part `k` of the job to worker `k`
 * modulo how many there are, this one first.
 *
 * A helper that stops, whether it never loaded (its script missing after a
 * deploy) or died part way (out of memory on a large city), is dropped for
 * good, and this worker runs the parts it still owed. A part that failed in
 * a helper runs here too. The output is the same bytes whoever runs a part,
 * so a helper going away costs time and never changes the city, and the
 * land tick never waits on an answer that will not come.
 */
export function serveJobs(port: JobWorkerPort, now: Clock, helpers: readonly JobHelperPort[] = []): void {
  type Parts = NonNullable<ReturnType<typeof jobParts>>;
  /** Jobs waiting on helpers, by id: the shared work and the parts each helper has not answered for yet. */
  const waiting = new Map<number, { work: unknown; parts: Parts; owed: Map<number, number[]>; started: number }>();
  /** The helpers still running, by their index in `helpers`. */
  const live = helpers.map((_, h) => h);
  const fail = (id: number, error: unknown): void => {
    waiting.delete(id);
    port.post({ type: "failed", id, error: error instanceof Error ? error.message : String(error) }, []);
  };
  const finish = (id: number): void => {
    const job = waiting.get(id);
    if (!job || job.owed.size > 0) return;
    waiting.delete(id);
    let output: JobData;
    try {
      output = job.parts.finish(job.work);
    } catch (error) {
      fail(id, error);
      return;
    }
    port.post({ type: "done", id, output, ms: now() - job.started }, jobBuffers(output));
  };
  /** Runs here the parts of job `id` that helper `h` owed. */
  const takeBack = (id: number, h: number): void => {
    const job = waiting.get(id);
    const ks = job?.owed.get(h);
    if (!job || !ks) return;
    job.owed.delete(h);
    try {
      job.parts.runHere(job.work, ks);
    } catch (error) {
      fail(id, error);
      return;
    }
    finish(id);
  };
  helpers.forEach((helper, h) => {
    helper.onError?.(() => {
      const at = live.indexOf(h);
      if (at < 0) return;
      live.splice(at, 1);
      for (const id of [...waiting.keys()]) takeBack(id, h);
    });
    helper.onMessage((message) => {
      const job = waiting.get(message.id);
      const ks = job?.owed.get(h);
      if (!job || !ks) return;
      if (message.type === "shareFailed") {
        takeBack(message.id, h);
        return;
      }
      job.owed.delete(h);
      try {
        job.parts.takeShare(job.work, ks, message.output);
      } catch (error) {
        fail(message.id, error);
        return;
      }
      finish(message.id);
    });
  });
  port.onMessage((raw) => {
    const message = raw as Partial<RunJobMessage> | null;
    if (message?.type !== "run" || typeof message.id !== "number" || typeof message.kind !== "string" || !isJobData(message.input)) return;
    const { id, kind, input } = message;
    const started = now();
    const parts = live.length > 0 ? jobParts(kind) : null;
    if (parts) {
      try {
        const work = parts.prepare(input);
        const workers = [...live];
        const deal = dealParts(parts.count(work), 1 + workers.length);
        const job = { work, parts, owed: new Map<number, number[]>(), started };
        waiting.set(id, job);
        // The helpers' shares go first, so they work while this one runs its own.
        workers.forEach((h, w) => {
          const ks = deal[w + 1] ?? [];
          if (ks.length === 0) return;
          const shared = parts.share(work, ks);
          job.owed.set(h, ks);
          (helpers[h] as JobHelperPort).post({ type: "share", id, kind, parts: ks, shared }, jobBuffers(shared));
        });
        parts.runHere(work, deal[0] ?? []);
      } catch (error) {
        fail(id, error);
        return;
      }
      finish(id);
      return;
    }
    let output: JobData;
    try {
      output = runJob(kind, input);
    } catch (error) {
      port.post({ type: "failed", id, error: error instanceof Error ? error.message : String(error) }, []);
      return;
    }
    port.post({ type: "done", id, output, ms: now() - started }, jobBuffers(output));
  });
  port.post({ type: "ready" }, []);
}

/** How many landed jobs the debug panel keeps showing after they land. */
const LANDED_SHOWN = 4;

/** One job the host knows of. */
interface Tracked {
  report: JobReport;
  /** The input, kept while the job runs inline. */
  input: JobData | null;
  /** The output once the worker or the inline run gave it, until the step takes it. */
  output: JobData | null;
}

/**
 * The runner a host steps the sim with. See the top of this file.
 * `port` is null where no worker could start: every job then runs inline.
 */
export class HostJobs implements JobRunner {
  private readonly port: JobPort | null;
  private readonly now: Clock;
  private status: JobWorkerStatus;
  private readonly tracked = new Map<number, Tracked>();
  /** Outputs that arrived while `hold` held them back, by job id. */
  private readonly held = new Map<number, { output: JobData; ms: number }>();
  private holding = false;
  /** Landed jobs, newest last, for the debug panel. */
  private landed: JobReport[] = [];
  private readonly listeners = new Set<() => void>();
  /** Listeners told before `listeners`, so before any of them can step a land tick and take an output. */
  private readonly firstListeners = new Set<() => void>();
  /** The job the host is waiting on, and since when. */
  private waitingOn: { id: number; since: number } | null = null;
  /** Bumped on every change the debug panel shows, so a host sends reports only when they changed. */
  private version = 0;
  private failure: string | null = null;

  constructor(port: JobPort | null, now: Clock) {
    this.port = port;
    this.now = now;
    this.status = port ? "starting" : "none";
    port?.onMessage((message) => this.receive(message));
    port?.onError?.((reason) => this.fail(reason));
  }

  /** Why the job worker failed, or null while it has not. */
  get failed(): string | null {
    return this.failure;
  }

  /** True while a step on a land tick waits for a job's output. */
  get waiting(): boolean {
    return this.waitingOn !== null;
  }

  /** Whether the worker is running, still starting, or there is none. */
  get workerStatus(): JobWorkerStatus {
    return this.status;
  }

  /** Bumped whenever `reports()` would give something new. */
  get reportVersion(): number {
    return this.version;
  }

  start(job: Readonly<JobInFlight>, input: JobData): void {
    const inline = this.status !== "running" || this.port === null;
    const report: JobReport = { id: job.id, kind: job.kind, start: job.start, land: job.land, where: inline ? "inline" : "worker", workMs: null, waitMs: 0, waiting: false, landed: false };
    this.tracked.set(job.id, { report, input: inline ? input : null, output: null });
    this.version++;
    if (inline) return;
    const own = ownBuffers(input);
    this.port?.post({ type: "run", id: job.id, kind: job.kind, input: own }, jobBuffers(own));
  }

  take(job: Readonly<JobInFlight>): JobData {
    const tracked = this.tracked.get(job.id);
    if (!tracked) throw new Error(`job ${job.id} (${job.kind}) landed on tick ${job.land} but this host never started it`);
    const output = tracked.output ?? this.runInline(job, tracked);
    if (output === null) throw new Error(`job ${job.id} (${job.kind}) landed on tick ${job.land} before its output arrived${this.failure === null ? "" : `: the job worker failed (${this.failure})`}`);
    this.tracked.delete(job.id);
    const report = { ...tracked.report, landed: true, waiting: false };
    if (this.waitingOn?.id === job.id) {
      report.waitMs = this.now() - this.waitingOn.since;
      this.waitingOn = null;
    }
    this.landed = [...this.landed, report].slice(-LANDED_SHOWN);
    this.version++;
    return output;
  }

  /**
   * Whether the next step must wait: one of `landing`, the jobs it would
   * land, has no output here yet. The first time it does for a job, that is
   * when its wait starts.
   */
  blocked(landing: readonly Readonly<JobInFlight>[]): boolean {
    // A worker that failed never sends the output: the host waits for good,
    // with the failure on the debug panel, rather than take a step that
    // would throw part way through.
    for (const job of landing) {
      if (this.ready(job)) continue;
      if (this.waitingOn?.id !== job.id) {
        this.waitingOn = { id: job.id, since: this.now() };
        const tracked = this.tracked.get(job.id);
        if (tracked) tracked.report = { ...tracked.report, waiting: true };
        this.version++;
      }
      return true;
    }
    return false;
  }

  /** The output of `job` for a save, finishing it inline if that is where it runs; null while the worker has it. */
  outputOf(job: Readonly<JobInFlight>): JobData | null {
    const tracked = this.tracked.get(job.id);
    if (!tracked) return null;
    return tracked.output ?? this.runInline(job, tracked);
  }

  /** Runs inline every job of `jobs` that runs inline and has not run yet, so a save has its output. */
  finishInline(jobs: readonly Readonly<JobInFlight>[]): void {
    for (const job of jobs) {
      const tracked = this.tracked.get(job.id);
      if (tracked && tracked.output === null) this.runInline(job, tracked);
    }
  }

  /** Whether every job of `jobs` has an output here, or runs inline and so can have one at once. */
  allReady(jobs: readonly Readonly<JobInFlight>[]): boolean {
    return jobs.every((job) => job.output !== null || this.ready(job));
  }

  /**
   * Calls `listener` whenever an output arrives from the worker, or the
   * worker fails. Returns a function that stops it. A `first` listener is
   * called before every other, so before a listener that steps the city
   * on can land the job and drop its output from here (issue #628).
   */
  onOutput(listener: () => void, first = false): () => void {
    const set = first ? this.firstListeners : this.listeners;
    set.add(listener);
    return () => void set.delete(listener);
  }

  private tell(): void {
    for (const listener of [...this.firstListeners, ...this.listeners]) listener();
  }

  /**
   * For tests: outputs from the worker are kept back from here on, as if
   * the worker were slow, until `release`. The worker still runs; the step
   * on a land tick waits for the output as it would for a late worker.
   */
  hold(): void {
    this.holding = true;
  }

  /** How many outputs `hold` is keeping back. */
  get kept(): number {
    return this.held.size;
  }

  /** Hands over every output `hold` kept back, and stops keeping them. */
  release(): void {
    this.holding = false;
    const kept = [...this.held];
    this.held.clear();
    for (const [id, { output, ms }] of kept) this.arrived(id, output, ms);
  }

  /** The jobs in flight and the last few to land, oldest first, for the debug panel. */
  reports(): JobReport[] {
    const flying = [...this.tracked.values()].map((t) => t.report).sort((a, b) => a.id - b.id);
    return [...this.landed, ...flying].map((r) => ({ ...r }));
  }

  private ready(job: Readonly<JobInFlight>): boolean {
    const tracked = this.tracked.get(job.id);
    return tracked !== undefined && (tracked.output !== null || tracked.input !== null);
  }

  private runInline(job: Readonly<JobInFlight>, tracked: Tracked): JobData | null {
    if (tracked.input === null) return null;
    const started = this.now();
    const output = runJob(job.kind, tracked.input);
    tracked.report = { ...tracked.report, workMs: this.now() - started };
    tracked.input = null;
    tracked.output = output;
    this.version++;
    return output;
  }

  private receive(message: FromJobWorker): void {
    switch (message.type) {
      case "ready":
        this.status = "running";
        this.version++;
        return;
      case "failed":
        this.fail(`job ${message.id} threw: ${message.error}`);
        return;
      case "done":
        if (this.holding) this.held.set(message.id, { output: message.output, ms: message.ms });
        else this.arrived(message.id, message.output, message.ms);
    }
  }

  /** The worker failed: no output it still owes will come. Jobs from here on run inline. */
  private fail(reason: string): void {
    if (this.failure !== null) return;
    this.failure = reason;
    this.status = "failed";
    this.version++;
    this.tell();
  }

  private arrived(id: number, output: JobData, ms: number): void {
    const tracked = this.tracked.get(id);
    if (!tracked) return;
    const kind = BACKGROUND_JOB_KINDS[tracked.report.kind];
    const problem = kind ? kind.checkOutput(output, tracked.report.start) : "its kind is unknown";
    if (problem !== null) {
      this.fail(`job ${id} came back with a malformed output: ${problem}`);
      return;
    }
    tracked.output = output;
    tracked.report = { ...tracked.report, workMs: ms };
    this.version++;
    this.tell();
  }
}
