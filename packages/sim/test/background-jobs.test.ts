// Background jobs on a fixed tick (M5-11): the test job's start and land
// ticks, a save between them, the hash, the checks on a save, and a replay.
import { afterAll, describe, expect, it } from "vitest";
import {
  BACKGROUND_JOB_KINDS,
  BACKGROUND_SYSTEM,
  INLINE_JOBS,
  JOBS_BALANCE,
  createJobs,
  createState,
  deserialize,
  hashState,
  jobsLandingNext,
  replayFrom,
  runJob,
  serialize,
  step,
  submit,
  withJobOutputs,
  type Command,
  type JobData,
  type JobInFlight,
  type JobRunner,
  type SimState,
} from "../src/index";
import { assignmentOff } from "./assignment-switch";

const LAND = JOBS_BALANCE.sum.landAfterTicks;

let seq = 0;
function ask(state: SimState, elements: number, playerId = "p1"): void {
  const command: Command = { seq: ++seq, playerId, type: "RunTestJob", payload: { elements } };
  expect(submit(state, command)).toEqual({ ok: true });
}

/** A runner that keeps each input and runs it only when the step takes the output, as a worker that is never early. */
function lateRunner(): JobRunner & { inputs: Map<number, JobData> } {
  const inputs = new Map<number, JobData>();
  return {
    inputs,
    start: (job, input) => void inputs.set(job.id, input),
    take: (job) => {
      const input = inputs.get(job.id);
      if (!input) throw new Error("no input");
      inputs.delete(job.id);
      return runJob(job.kind, input);
    },
  };
}

// These tests hold the plumbing to the test job alone. The daily
// assignment (#477), on since #478, is a job of its own with tests of its
// own (assignment-town.test.ts), so it is off here.
afterAll(assignmentOff());

describe("the test job", () => {
  it("starts on the next tick that advances and lands its sum landAfterTicks later, not before", () => {
    const state = createState(11);
    step(state);
    ask(state, 1000);
    const asked = state.tick;
    step(state);
    // Started in that step, on its tick.
    expect(state.jobs.flight).toHaveLength(1);
    const job = state.jobs.flight[0] as JobInFlight;
    expect(job).toMatchObject({ id: 0, kind: "sum", start: asked, land: asked + LAND });
    expect(state.jobs.sumAsked).toBe(0);
    while (state.tick < job.land) {
      expect(state.jobs.sumLanded).toBe(-1);
      step(state);
    }
    // The step of the land tick has not run yet.
    expect(state.jobs.flight).toHaveLength(1);
    expect(jobsLandingNext(state)).toEqual([]);
    step(state);
    expect(state.jobs.flight).toEqual([]);
    expect(state.jobs.sumLanded).toBe(job.land);
    // A new city has no pops, so the sum is of the element indices.
    expect(state.jobs.sumResult).toBe((999 * 1000) / 2);
    expect(state.jobs.next).toBe(1);
  });

  it("is refused while one is asked for or running, and for a count out of range", () => {
    const state = createState(11);
    for (const elements of [0, -1, 1.5, JOBS_BALANCE.sum.maxElements + 1, "10"]) {
      expect(submit(state, { seq: ++seq, playerId: "p1", type: "RunTestJob", payload: { elements } }).ok).toBe(false);
    }
    ask(state, 10);
    // The command applies in the step, so a second one sent beside it is dropped there.
    expect(step(state).map((d) => d.reason)).toEqual([]);
    expect(state.jobs.flight).toHaveLength(1);
    expect(state.jobs.sumAsked).toBe(0);
    expect(submit(state, { seq: ++seq, playerId: "p1", type: "RunTestJob", payload: { elements: 10 } })).toEqual({ ok: false, reason: "A test job is already running" });
    while (state.jobs.flight.length > 0) step(state);
    ask(state, 10);
  });

  it("starts nothing while paused, and lands on its tick whatever runs its work", () => {
    const inline = createState(12);
    const late = createState(12);
    const runner = lateRunner();
    for (const state of [inline, late]) {
      expect(submit(state, { seq: 1, playerId: "p1", type: "SetSpeed", payload: { speed: 0 } })).toEqual({ ok: true });
      expect(submit(state, { seq: 2, playerId: "p1", type: "RunTestJob", payload: { elements: 5000 } })).toEqual({ ok: true });
    }
    step(inline);
    step(late, undefined, runner);
    expect(inline.jobs.flight).toEqual([]);
    expect(inline.jobs.sumAsked).toBe(5000);
    for (const state of [inline, late]) expect(submit(state, { seq: 3, playerId: "p1", type: "SetSpeed", payload: { speed: 4 } })).toEqual({ ok: true });
    for (let i = 0; i < LAND + 5; i++) {
      step(inline);
      step(late, undefined, runner);
      expect(hashState(late)).toBe(hashState(inline));
    }
    expect(inline.jobs.sumLanded).toBeGreaterThan(0);
    // The inline runner kept its output in state; the late one never did.
    expect(runner.inputs.size).toBe(0);
  });

  it("is reported to the timer as background jobs", () => {
    const state = createState(11);
    const names: string[] = [];
    step(state, { start: (name) => names.push(name), end: () => undefined });
    expect(names).toContain(BACKGROUND_SYSTEM);
  });

  it("sums the same whatever runs it, over a large array, with integer arithmetic", () => {
    const values = new Int32Array(1 << 20).map((_, i) => (i * 2654435761) | 0);
    const input = { values, elements: Float64Array.of(3_500_000) };
    const a = BACKGROUND_JOB_KINDS["sum"]?.run(input);
    const b = runJob("sum", { values: values.slice(), elements: Float64Array.of(3_500_000) });
    expect(a).toEqual(b);
    let sum = 0;
    for (let i = 0; i < 3_500_000; i++) sum = (sum + (values[i % values.length] ?? 0)) >>> 0;
    expect(b?.["sum"]?.[0]).toBe(sum);
  });
});

describe("a job's output and the state hash", () => {
  it("leaves the output out, so a city whose worker holds it hashes as one that holds it itself", () => {
    const state = createState(13);
    ask(state, 100);
    step(state);
    const job = state.jobs.flight[0] as JobInFlight;
    expect(job.output).not.toBeNull();
    const without = { ...state, jobs: { ...state.jobs, flight: [{ ...job, output: null }] } };
    expect(hashState(without)).toBe(hashState(state));
    // The rest of the job is in the hash.
    expect(hashState({ ...state, jobs: { ...state.jobs, flight: [{ ...job, land: job.land + 1 }] } })).not.toBe(hashState(state));
  });
});

describe("a save between a job's start and land ticks", () => {
  /** A city with a test job in flight, `before` ticks short of its land tick. */
  function midJob(before: number, runner: JobRunner = INLINE_JOBS): SimState {
    const state = createState(14);
    ask(state, 200_000);
    step(state, undefined, runner);
    const land = (state.jobs.flight[0] as JobInFlight).land;
    while (state.tick < land - before) step(state, undefined, runner);
    return state;
  }

  it("stores the output, and a city loaded from it lands the same hash on the land tick and after as the run that never saved", () => {
    for (const before of [LAND - 1, 5, 1, 0]) {
      const runner = lateRunner();
      const live = midJob(before, runner);
      const job = live.jobs.flight[0] as JobInFlight;
      // The worker has the job: state does not.
      expect(job.output).toBeNull();
      expect(() => serialize(live)).toThrow(/still running/);
      // What a host does: finish the job and store its output.
      const input = runner.inputs.get(job.id) as JobData;
      const bytes = serialize(withJobOutputs(live, () => runJob(job.kind, input)));
      const loaded = deserialize(bytes).state;
      expect(loaded.jobs.flight[0]?.output).toEqual(runJob(job.kind, input));
      expect(hashState(loaded)).toBe(hashState(live));
      while (live.tick <= job.land + 3) {
        step(live, undefined, runner);
        // The loaded city has no worker and no input: only its stored output.
        step(loaded, undefined, { start: INLINE_JOBS.start, take: () => { throw new Error("the loaded city asked for the output"); } });
        expect(hashState(loaded)).toBe(hashState(live));
      }
      expect(loaded.jobs.sumLanded).toBe(job.land);
    }
  });

  it("round-trips a state the inline runner stepped, output and all", () => {
    const state = midJob(3);
    const back = deserialize(serialize(state)).state;
    expect(back.jobs).toEqual(state.jobs);
    expect(serialize(back)).toEqual(serialize(state));
  });

  it("refuses a save with a job that is malformed", () => {
    const base = midJob(3);
    const job = base.jobs.flight[0] as JobInFlight;
    const breaks: Partial<JobInFlight>[] = [
      { kind: "nope" },
      { land: job.land + 1 },
      { start: base.tick - LAND - 1, land: base.tick - 1 },
      { output: { sum: new Uint32Array(2) } },
      { output: { sum: new Float64Array(1) } },
      { id: base.jobs.next },
    ];
    for (const change of breaks) {
      const state = { ...base, jobs: { ...base.jobs, flight: [{ ...job, ...change }] } } as SimState;
      expect(() => deserialize(serialize(state))).toThrow(/background jobs are malformed/);
    }
    expect(() => serialize({ ...base, jobs: { ...base.jobs, flight: [{ ...job, output: null }] } })).toThrow(/still running/);
    const twice = { ...base, jobs: { ...base.jobs, sumAsked: -1 } };
    expect(() => deserialize(serialize(twice))).toThrow(/background jobs are malformed/);
  });
});

describe("a city before version 42", () => {
  it("has no jobs in flight and has never asked for the test job", () => {
    expect(createJobs()).toEqual({ next: 0, flight: [], sumAsked: 0, sumResult: 0, sumLanded: -1 });
  });
});

describe("a replay of a session with test jobs", () => {
  it("gives the same state hash as the session, at the end and from a save part way", () => {
    const live = createState(15);
    const start = createState(15);
    const send = (type: string, payload: unknown) => expect(submit(live, { seq: ++seq, playerId: "p2", type, payload })).toEqual({ ok: true });
    send("SetSpeed", { speed: 4 });
    const runner = lateRunner();
    for (let t = 0; t < 120; t++) {
      if (live.jobs.flight.length === 0 && live.jobs.sumAsked === 0 && t % 9 === 0) send("RunTestJob", { elements: 1000 + t * 37 });
      step(live, undefined, runner);
    }
    expect(live.jobs.next).toBeGreaterThan(2);
    const replayed = replayFrom(start, live.log, live.tick);
    expect(hashState(replayed)).toBe(hashState(live));
    expect(replayed.jobs.sumResult).toBe(live.jobs.sumResult);
  });
});
