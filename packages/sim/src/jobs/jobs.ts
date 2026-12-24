// Background jobs on a fixed tick (M5-11, CLAUDE.md rule 5, PRD "Slow
// systems run off the tick").
//
// A job kind is three pure functions. `input` runs in the step on the start
// tick and copies what the job reads out of state into a plain object of
// typed arrays, and does nothing else. `run` does the work on that copy and
// gives an output of typed arrays; it is what a worker runs. `apply` runs in
// the step on the land tick and writes the output into state. The land tick
// is chosen on the start tick from `landAfterTicks` in jobs.json, never from
// the machine, so the city is the same however fast the worker was.
//
// A kind may land its output over several ticks (`landTicks`, #592): `apply`
// then runs once a tick, part by part, on the `landTicks` ticks that end
// `landAfterTicks` after the start, and the job stays in flight, its output
// in state, until the last. Each part is fixed when the job starts, so a
// slow step never takes a part sooner or later (CLAUDE.md rule 5).
//
// State records each job in flight: its kind, its start tick and its land
// tick. Where its work happens is the host's business, through a
// `JobRunner`. The step hands the runner the input on the start tick and
// asks it for the output on the land tick, and a host that has not got the
// output yet does not take that step: it waits (protocol/host.ts in the
// client). Nothing reads a job's output before its land tick.
//
// A job's `output` field in state is null while the output is the runner's.
// A save finishes every job in flight first and stores its output there,
// not its input, which is far smaller for the assignment (M5.md, "Where the
// assignment runs"). A city loaded from that save lands the stored output.
// `INLINE_JOBS`, the runner Node tests and replays use, runs the work on the
// start tick and keeps the output there too. The output is a pure function
// of the input, which is a pure function of state on the start tick, so it
// is left out of the state hash: a city that holds it and one whose worker
// does are the same city.

import type { SimState } from "../state";
import { JOBS_BALANCE } from "./balance";
import { SUM_JOB } from "./sum";
import { ASSIGNMENT_JOB } from "../traffic/assign";

/** The typed arrays a job's input and output may hold. Any of them moves to a worker without a copy. */
export type JobArray = Uint8Array | Int8Array | Uint16Array | Int16Array | Uint32Array | Int32Array | Float32Array | Float64Array;

/** A job's input or output: a plain object of typed arrays, nothing else, so it moves to a worker by transfer. */
export type JobData = Record<string, JobArray>;

/** One job in flight. */
export interface JobInFlight {
  /** Counts jobs from 0 in the order they started, so a host can tell outputs apart. */
  id: number;
  /** The kind's name, a key of `BACKGROUND_JOB_KINDS`. */
  kind: string;
  /** The tick whose step started it and took its input. */
  start: number;
  /**
   * The tick whose step applies its output, or its first part for a kind
   * that lands over several ticks: `start` plus the kind's
   * `landAfterTicks`, less its `landTicks`, plus 1. Its last part lands on
   * `start` plus `landAfterTicks` (`lastLandTick`). A job saved before
   * #592 lands on its last tick, in one part.
   */
  land: number;
  /**
   * The output, once whoever holds it put it here: a save, which finishes
   * the job first, `INLINE_JOBS`, or the step of its first part, for the
   * parts after it. Null while a worker has it. Left out of the state hash
   * (`hashableJobs`).
   */
  output: JobData | null;
}

/** The jobs part of state. Replaced, never changed in place, so a host can tell at a glance whether it changed. */
export interface JobsState {
  /** The id the next job takes. */
  next: number;
  /** Every job in flight, oldest first. */
  flight: JobInFlight[];
  /** Elements the last `RunTestJob` asked the test job to sum, until the job starts; 0 when none is asked for. */
  sumAsked: number;
  /** What the last test job to land gave, 0 before any. */
  sumResult: number;
  /** The tick the last test job landed on, -1 before any. */
  sumLanded: number;
}

/**
 * A job whose work splits into parts that can run on separate workers
 * (#569). The worker that takes the job runs `prepare` once, the work every
 * part shares, and may hand any parts to other workers: `share` gives the
 * plain arrays a part needs, and `runShare` runs it there. Each part is a
 * pure function of what it is handed, and `takeShare` puts it back in its
 * place, so the output is the same bytes however the parts were dealt out:
 * `run` is `prepare`, `runHere` of every part and `finish`.
 */
export interface JobParts<W = unknown> {
  /** The work every part shares, from the input. */
  prepare(input: JobData): W;
  /** How many parts the job has: they are numbered from 0. */
  count(work: W): number;
  /** What another worker needs to run parts `parts` of the work: fresh arrays, moved to it. */
  share(work: W, parts: readonly number[]): JobData;
  /** The work of the parts `share` was asked for, from what it gave: what another worker runs. */
  runShare(shared: JobData): JobData;
  /** Runs parts `parts` here, into the work. */
  runHere(work: W, parts: readonly number[]): void;
  /** Puts what `runShare` gave for parts `parts` into the work. */
  takeShare(work: W, parts: readonly number[], done: JobData): void;
  /** The job's output, once every part is in. */
  finish(work: W): JobData;
}

/** A kind of background job. Every function is pure and uses only what rule 6 allows. */
export interface BackgroundJobKind {
  /** Whether a job of this kind starts on this tick. Reads state only. */
  due(state: SimState): boolean;
  /** Copies what the job reads out of state into fresh typed arrays. Writes nothing. */
  input(state: SimState): JobData;
  /** Called on the start tick after `input`, for the kind to note that its job started. */
  started(state: SimState): void;
  /** The work. Reads only `input`, which it may not change, and gives the output. */
  run(input: JobData): JobData;
  /**
   * Writes `output` into state on the land tick: part `part` of `parts`,
   * one a tick from 0 on the job's land tick, for a kind that lands over
   * several ticks. `parts` is 1 for a kind that lands at once.
   */
  apply(state: SimState, output: JobData, part: number, parts: number): void;
  /** Null when `output` is an output this kind gives a job started on tick `start`, or what is wrong with it. For a save, which can come from anyone. */
  checkOutput(output: unknown, start: number): string | null;
  /** Ticks from start to land, to the last part for a kind that lands over several ticks. */
  landAfterTicks: number;
  /** For a job whose work splits into parts other workers can run (#569). `run` gives the same output on its own. */
  parts?: JobParts;
  /** The ticks its output lands over, one part a tick: 1 for a kind that lands at once (#592). */
  landTicks: number;
}

/** Every job kind, in the order the step starts them on one tick: the test job, then the assignment (M5-13). */
export const BACKGROUND_JOB_KINDS: Readonly<Record<string, BackgroundJobKind>> = Object.freeze({
  sum: { ...SUM_JOB, landAfterTicks: JOBS_BALANCE.sum.landAfterTicks, landTicks: 1 },
  assignment: ASSIGNMENT_JOB,
});

/** Where a job's work happens. A host supplies one to `step`. */
export interface JobRunner {
  /** Called on the start tick with the job's input, which is a copy the runner now owns and may move. */
  start(job: Readonly<JobInFlight>, input: JobData): void;
  /** Called on the land tick of a job whose `output` is null, for its output. A host never steps a land tick before it has one. */
  take(job: Readonly<JobInFlight>): JobData;
}

/**
 * The runner for Node tests, replays and anything else with no worker: the
 * work runs in the step on the start tick and the output waits in state
 * for the land tick. It lands on the same tick, and gives the same city, as
 * a worker does.
 */
export const INLINE_JOBS: JobRunner = {
  start: (job, input) => {
    // The job is the step's own record in state, so the output waits with it.
    (job as JobInFlight).output = runJob(job.kind, input);
  },
  take: (job) => {
    throw new Error(`job ${job.id} (${job.kind}) landed on tick ${job.land} with no output`);
  },
};

/** No jobs in flight and no test job asked for: a new city's jobs. */
export function createJobs(): JobsState {
  return { next: 0, flight: [], sumAsked: 0, sumResult: 0, sumLanded: -1 };
}

/** The kind named `name`, or throws: a job of an unknown kind is never started and a save that has one is refused. */
function kindOf(name: string): BackgroundJobKind {
  const kind = Object.hasOwn(BACKGROUND_JOB_KINDS, name) ? BACKGROUND_JOB_KINDS[name] : undefined;
  if (!kind) throw new Error(`unknown job kind "${name}"`);
  return kind;
}

/** A job's work: what a worker runs on the input it was sent. */
export function runJob(kind: string, input: JobData): JobData {
  return kindOf(kind).run(input);
}

/** The parts the work of a job of kind `kind` splits into, or null for a kind whose work runs whole (#569). */
export function jobParts(kind: string): JobParts | null {
  return kindOf(kind).parts ?? null;
}

/**
 * Deals parts `0` to `count - 1` out to `workers` workers, the first of them
 * the one that took the job: part `k` to worker `k % workers`. Each list is
 * ascending; a worker with none gets an empty one.
 */
export function dealParts(count: number, workers: number): number[][] {
  const out: number[][] = Array.from({ length: Math.max(1, workers) }, () => []);
  for (let k = 0; k < count; k++) out[k % out.length]?.push(k);
  return out;
}

/** The tick a job lands its last part on, and leaves the jobs in flight: `start` plus its kind's `landAfterTicks`. */
export function lastLandTick(job: Readonly<JobInFlight>): number {
  return job.start + kindOf(job.kind).landAfterTicks;
}

/** The tick a job of kind `name` started on `start` lands its output, or its first part, on. */
function firstLandTick(name: string, start: number): number {
  const kind = kindOf(name);
  return start + kind.landAfterTicks - kind.landTicks + 1;
}

/** Whether `job` lands a part on `tick`: from its land tick to its last. */
function landsOn(job: Readonly<JobInFlight>, tick: number): boolean {
  return job.land <= tick && tick <= lastLandTick(job);
}

/**
 * Whether the step on this tick, if it advances, lands the last part of a
 * job: the step that applies the most of a job's output and pays what its
 * kind does once the whole of it holds (#1014).
 */
export function jobEndsLandingNext(state: Readonly<SimState>): boolean {
  return state.jobs.flight.some((job) => lastLandTick(job) === state.tick && job.land <= state.tick);
}

/**
 * The step's part for jobs, on a tick that advances: first every job that
 * lands on this tick has its output, or the tick's part of it, applied,
 * oldest first, then every kind that is due starts one. Landing first lets
 * a kind start its next job on the tick its last one landed, from the
 * state that job left. A job whose last part this is leaves the jobs in
 * flight; one with parts to come keeps its output in state for them.
 */
export function stepJobs(state: SimState, runner: JobRunner): void {
  const tick = state.tick;
  if (state.jobs.flight.some((job) => landsOn(job, tick))) {
    const landing = state.jobs.flight.filter((job) => landsOn(job, tick));
    const outputs = landing.map((job) => job.output ?? runner.take(job));
    const flight: JobInFlight[] = [];
    for (const job of state.jobs.flight) {
      const i = landing.indexOf(job);
      if (i < 0) flight.push(job);
      else if (tick < lastLandTick(job)) flight.push(job.output === null ? { ...job, output: outputs[i] as JobData } : job);
    }
    state.jobs = { ...state.jobs, flight };
    landing.forEach((job, i) => kindOf(job.kind).apply(state, outputs[i] as JobData, tick - job.land, lastLandTick(job) - job.land + 1));
  }
  for (const [name, kind] of Object.entries(BACKGROUND_JOB_KINDS)) {
    if (!kind.due(state)) continue;
    const input = kind.input(state);
    const { jobs } = state;
    const job: JobInFlight = { id: jobs.next, kind: name, start: tick, land: firstLandTick(name, tick), output: null };
    state.jobs = { ...jobs, next: jobs.next + 1, flight: [...jobs.flight, job] };
    kind.started(state);
    runner.start(job, input);
  }
}

/**
 * The jobs in flight whose output lands on the next step that advances the
 * tick and is not in state. A host steps on only once it holds the output
 * of each: before then that step waits. Paused steps land nothing, but a
 * step can unpause the game before its systems run, so a host waits on a
 * land tick whatever the speed.
 */
export function jobsLandingNext(state: Readonly<SimState>): readonly Readonly<JobInFlight>[] {
  return state.jobs.flight.filter((job) => job.land === state.tick && job.output === null);
}

/** `jobs` with every output left out: what the state hash and the client's copy see. */
export function hashableJobs(jobs: Readonly<JobsState>): JobsState {
  return { ...jobs, flight: jobs.flight.map((job) => ({ ...job, output: null })) };
}

/**
 * `state` with the output of every job in flight from `outputOf`, where state
 * has none: what a save writes, so a city loaded from it lands each job on
 * its tick without the worker that had it. Shallow, so it costs a few
 * objects; the outputs are shared, not copied. Throws for a job whose output
 * `outputOf` does not have: finish the job first.
 */
export function withJobOutputs<S extends SimState>(state: S, outputOf: (job: Readonly<JobInFlight>) => JobData | null): S {
  if (state.jobs.flight.every((job) => job.output !== null)) return state;
  const flight = state.jobs.flight.map((job) => {
    if (job.output !== null) return job;
    const output = outputOf(job);
    if (output === null) throw new Error(`job ${job.id} (${job.kind}) is still running: finish it before saving`);
    return { ...job, output };
  });
  // The spread keeps the keys in the order `state` has them, which is the order a snapshot writes them in.
  return { ...state, jobs: { ...state.jobs, flight } };
}

const ARRAY_TYPES = [Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array];

/** Whether `value` is `JobData`: a plain object whose every value is one of the typed arrays a job may hold. */
export function isJobData(value: unknown): value is JobData {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.values(value).every((array) => ARRAY_TYPES.some((type) => array instanceof type));
}

/** Null when `value` is a `JobsState` a city at `tick` can hold, or what is wrong with it. */
export function checkBackgroundJobs(value: unknown, tick: number): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "it is not an object";
  const { next, flight, sumAsked, sumResult, sumLanded } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(next) || (next as number) < 0) return "the next job id is not a whole number";
  if (!Number.isSafeInteger(sumAsked) || (sumAsked as number) < 0 || (sumAsked as number) > JOBS_BALANCE.sum.maxElements) return "the test job's elements asked for are not a whole number in range";
  if (!Number.isSafeInteger(sumResult) || (sumResult as number) < 0 || (sumResult as number) > 0xffffffff) return "the test job's result is not a 32-bit whole number";
  // A job lands in the step of its land tick, which then advances the tick past it.
  if (sumLanded !== -1 && (!Number.isSafeInteger(sumLanded) || (sumLanded as number) < 0 || (sumLanded as number) >= tick)) return "the tick the test job last landed on is not one before this";
  if (!Array.isArray(flight)) return "the jobs in flight are not a list";
  let lastId = -1;
  for (const [i, job] of flight.entries()) {
    const where = `job in flight ${i}`;
    if (typeof job !== "object" || job === null) return `${where} is not an object`;
    const { id, kind, start, land, output } = job as Record<string, unknown>;
    if (!Number.isSafeInteger(id) || (id as number) <= lastId || (id as number) >= (next as number)) return `${where} has an id out of order`;
    lastId = id as number;
    if (typeof kind !== "string" || !Object.hasOwn(BACKGROUND_JOB_KINDS, kind)) return `${where} is of an unknown kind`;
    const k = BACKGROUND_JOB_KINDS[kind] as BackgroundJobKind;
    if (!Number.isSafeInteger(start) || (start as number) < 0 || (start as number) >= tick) return `${where} did not start before this tick`;
    const last = (start as number) + k.landAfterTicks;
    // Its first part, or a job saved before #592, which lands whole on its last tick.
    if (land !== firstLandTick(kind, start as number) && land !== last) return `${where} does not land ${k.landAfterTicks} ticks after it started`;
    // A job lands its last part in the step of its last tick, so one still in flight lands on this tick or later.
    if (last < tick) return `${where} should have landed already`;
    if (output === null) return `${where} has no output: a save finishes every job first`;
    const problem = k.checkOutput(output, start as number);
    if (problem !== null) return `${where} has a malformed output: ${problem}`;
  }
  return null;
}
