// The host's side of background jobs (M5-11): the job worker in a worker
// thread against the inline run, a session stepped three ways, the step
// waiting for a late output, and a save between a job's start and land.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  JOBS_BALANCE,
  TIME_BALANCE,
  assignmentInput,
  PROTOCOL_VERSION,
  createState,
  deserialize,
  hashState,
  runJob,
  serialize,
  step,
  submit,
  type FromSimMessage,
  type JobData,
  type JobRunner,
  type SimState,
} from "@city-council/sim";
import { PUMP_INTERVAL_MS, SimHost } from "../src/protocol/host";
import { HostJobs, jobBuffers, ownBuffers, serveJobs, serveShares, type FromJobHelper, type FromJobWorker, type JobHelperPort, type JobPort, type RunJobMessage } from "../src/protocol/jobs";
import { memoryTransportPair } from "../src/protocol/transport";
import { bundleJobThread, startJobThread, startSyncJobThread } from "./job-threads";
import { trafficTown, withAssignment } from "./traffic-town";

const LAND = JOBS_BALANCE.sum.landAfterTicks;

let threadFile = "";
const stops: (() => Promise<number>)[] = [];
beforeAll(async () => {
  threadFile = await bundleJobThread();
});
afterAll(async () => {
  await Promise.all(stops.map((stop) => stop()));
});

function jobThread(helpers = 0): JobPort {
  const thread = startJobThread(threadFile, helpers);
  stops.push(thread.stop);
  return thread.port;
}

/** A job port answered in this thread on a later turn of the event loop, as a worker would, or never, for a test that holds it. */
function memoryJobPort(): JobPort {
  let toHost: ((message: FromJobWorker) => void) | null = null;
  let toWorker: ((message: unknown) => void) | null = null;
  serveJobs(
    {
      post: (message) => setTimeout(() => toHost?.(structuredClone(message)), 0),
      onMessage: (handler) => void (toWorker = handler),
    },
    () => 0,
  );
  return {
    post: (message: RunJobMessage) => {
      const copy = structuredClone(message);
      setTimeout(() => toWorker?.(copy), 0);
    },
    onMessage: (handler) => {
      toHost = handler;
    },
  };
}

/** Resolves once `test` holds, checking on every turn of the event loop. */
async function until(test: () => boolean, what: string): Promise<void> {
  for (let k = 0; k < 20_000; k++) {
    if (test()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A city at 4x whose log asks for a test job every few game seconds, as a list of commands by tick. */
const SESSION_TICKS = 260;
function sessionCommands(tick: number, state: SimState): { type: string; payload: unknown }[] {
  if (tick === 0) return [{ type: "SetSpeed", payload: { speed: 4 } }];
  if (tick % 7 === 3 && state.jobs.sumAsked === 0 && state.jobs.flight.length === 0) return [{ type: "RunTestJob", payload: { elements: 400_000 + tick * 1009 } }];
  // A pause and an unpause across a job in flight.
  if (tick === 100) return [{ type: "SetSpeed", payload: { speed: 0 } }];
  return [];
}

/** The session stepped with `step` and the inline runner: the hash after each tick. */
function inlineSession(): string[] {
  const state = createState(21);
  const hashes: string[] = [];
  let seq = 0;
  let unpaused = false;
  let sentFor = -1;
  while (state.tick < SESSION_TICKS) {
    if (sentFor !== state.tick) {
      sentFor = state.tick;
      for (const c of sessionCommands(state.tick, state)) expect(submit(state, { seq: ++seq, playerId: "p1", ...c })).toEqual({ ok: true });
    }
    const before = state.tick;
    step(state);
    if (state.speed === 0 && !unpaused) {
      unpaused = true;
      expect(submit(state, { seq: ++seq, playerId: "p1", type: "SetSpeed", payload: { speed: 4 } })).toEqual({ ok: true });
    }
    if (state.tick !== before) hashes[state.tick] = hashState(state);
  }
  return hashes;
}

/**
 * The session hosted as the page hosts it, with `jobs` running the work and
 * a fake clock. `late` holds every output back until the step on its land
 * tick is waiting for it. The hash after each tick.
 */
async function hostedSession(
  jobs: HostJobs,
  late: boolean,
  state: SimState = createState(21),
  end = SESSION_TICKS,
  commands: (tick: number, state: SimState) => { type: string; payload: unknown }[] = sessionCommands,
): Promise<{ hashes: string[]; waits: number; landed: number }> {
  const { client, host: hostEnd } = memoryTransportPair();
  client.onMessage(() => undefined);
  let now = 0;
  const host = new SimHost(state, hostEnd, () => now, [], null, jobs);
  const hashes: string[] = [];
  let seq = 0;
  let waits = 0;
  let unpaused = false;
  // Until the worker says it is ready, jobs run inline.
  if (jobs.workerStatus === "starting") await until(() => jobs.workerStatus === "running", "the worker to say it is ready");
  if (late) host.holdJobs();
  const send = (type: string, payload: unknown): void => client.send({ v: PROTOCOL_VERSION, type: "command", command: { seq: ++seq, playerId: "p1", type, payload } });
  let sentFor = -1;
  while (state.tick < end) {
    if (sentFor !== state.tick) {
      sentFor = state.tick;
      for (const c of commands(state.tick, state)) send(c.type, c.payload);
    }
    const before = state.tick;
    now += PUMP_INTERVAL_MS;
    host.pump();
    if (state.tick !== before) hashes[state.tick] = hashState(state);
    if (state.speed === 0 && !unpaused) {
      unpaused = true;
      send("SetSpeed", { speed: 4 });
    }
    if (host.waitingForJob) {
      waits++;
      if (late) {
        // The step is waiting: once the worker has sent the output, hand it
        // over, let the step take it, and hold the next.
        await until(() => jobs.kept > 0, "the worker's output");
        host.releaseJobs();
        now += PUMP_INTERVAL_MS * 3;
        host.pump();
        if (state.tick !== before) hashes[state.tick] = hashState(state);
        host.holdJobs();
      } else {
        await until(() => !host.jobsRunning, "the job's output");
      }
    }
  }
  const landed = state.jobs.next - state.jobs.flight.length;
  return { hashes, waits, landed };
}

describe("the test job in a worker thread", () => {
  it("gives the same output as the inline run, byte for byte", async () => {
    const port = jobThread();
    const outputs: JobData[] = [];
    port.onMessage((message) => {
      if (message.type === "done") outputs.push(message.output);
    });
    const values = new Int32Array(3_000_000).map((_, i) => Math.imul(i, 0x9e3779b1));
    const input = (): JobData => ({ values: values.slice(), elements: Float64Array.of(7_000_001) });
    const sent = input();
    port.post({ type: "run", id: 0, kind: "sum", input: sent }, [sent["values"]?.buffer as ArrayBuffer, sent["elements"]?.buffer as ArrayBuffer]);
    // Moved, not copied: the host no longer holds the input.
    expect(sent["values"]?.length).toBe(0);
    await until(() => outputs.length === 1, "the worker's output");
    const inline = runJob("sum", input());
    const bytes = (data: JobData) => Object.entries(data).map(([key, array]) => [key, array.constructor.name, Array.from(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))]);
    expect(bytes(outputs[0] as JobData)).toEqual(bytes(inline));
  });
});

describe("the assignment job in a worker thread (#477)", () => {
  // With no helper, one, and three: the periods dealt one to each of four workers (#569).
  it.each([0, 1, 3])("gives the same output as the inline run, byte for byte, with %i helpers, for a game day's periods and for all four", async (helpers) => {
    const state = withAssignment(() => {
      const town = trafficTown();
      // Two days of assignments first, so the job starts from congested times and volumes.
      for (let k = 0; k < 200; k++) step(town);
      return town;
    });
    expect(state.traffic.from).toBeGreaterThan(0);
    const port = jobThread(helpers);
    const outputs: JobData[] = [];
    port.onMessage((message) => {
      if (message.type === "done") outputs.push(message.output);
    });
    const bytes = (data: JobData) => Object.entries(data).map(([key, array]) => [key, array.constructor.name, Array.from(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))]);
    for (const periods of [undefined, [0, 1, 2, 3]]) {
      const sent = assignmentInput(state, periods);
      port.post({ type: "run", id: outputs.length, kind: "assignment", input: sent }, jobBuffers(sent));
      await until(() => outputs.length === (periods ? 2 : 1), "the worker's output");
      const inline = runJob("assignment", assignmentInput(state, periods));
      expect(bytes(outputs.at(-1) as JobData)).toEqual(bytes(inline));
      expect((inline["volume"] as Float64Array).some((v) => v > 0)).toBe(true);
      // The day's balance rides in the same output (#948).
      expect((inline["tradeTotals"] as Float64Array).some((v) => v > 0)).toBe(true);
    }
  });
});

/**
 * A helper in this thread, answered on a later turn of the event loop. One
 * that is `dead` reports an error before any job reaches it, as a helper
 * whose script did not load does; one that `dies` takes its share and then
 * reports an error instead of answering, as one out of memory does.
 */
function memoryHelper(how: "works" | "dead" | "dies"): JobHelperPort {
  let toWorker: ((message: FromJobHelper) => void) | null = null;
  let toHelper: ((message: unknown) => void) | null = null;
  let stopped: ((reason: string) => void) | null = null;
  serveShares({ post: (message) => setTimeout(() => toWorker?.(structuredClone(message)), 0), onMessage: (handler) => void (toHelper = handler) });
  if (how === "dead") setTimeout(() => stopped?.("its script did not load"), 0);
  return {
    post: (message) => {
      if (how === "works") {
        const copy = structuredClone(message);
        setTimeout(() => toHelper?.(copy), 0);
      } else if (how === "dies") setTimeout(() => stopped?.("out of memory"), 0);
    },
    onMessage: (handler) => void (toWorker = handler),
    onError: (handler) => void (stopped = handler),
  };
}

describe("a job worker whose helpers stop (#569)", () => {
  it.each([
    ["one that never loaded", ["dead"]],
    ["one that dies mid-job", ["dies"]],
    ["one working, one that never loaded and one that dies mid-job", ["works", "dead", "dies"]],
    ["three that die mid-job", ["dies", "dies", "dies"]],
  ] as const)("still gives the inline bytes for every job with %s", async (_, hows) => {
    const state = withAssignment(() => {
      const town = trafficTown();
      for (let k = 0; k < 200; k++) step(town);
      return town;
    });
    const outputs: FromJobWorker[] = [];
    let toWorker: ((message: unknown) => void) | null = null;
    serveJobs(
      { post: (message) => void outputs.push(message), onMessage: (handler) => void (toWorker = handler) },
      () => 0,
      hows.map((how) => memoryHelper(how)),
    );
    // A turn of the event loop first, so a helper that never loaded has said so before the first job.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const bytes = (data: JobData) => Object.entries(data).map(([key, array]) => [key, array.constructor.name, Array.from(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))]);
    // Two jobs: the first finds the helpers running, the second only those still left.
    for (const [id, periods] of [[0, [0, 1, 2, 3]], [1, [0, 1, 2, 3]]] as const) {
      (toWorker as unknown as (message: unknown) => void)({ type: "run", id, kind: "assignment", input: assignmentInput(state, [...periods]) });
      await until(() => outputs.some((m) => m.type !== "ready" && m.id === id), `job ${id}`);
      const answer = outputs.find((m) => m.type !== "ready" && m.id === id);
      expect(answer?.type).toBe("done");
      const inline = runJob("assignment", assignmentInput(state, [...periods]));
      expect(bytes((answer as { output: JobData }).output)).toEqual(bytes(inline));
    }
  });
});

describe("a town routed for four game days (#569)", () => {
  it("gives the same state hash every game day with one job worker, four, and inline", () => {
    const run = (runner: JobRunner | null): string[] =>
      withAssignment(() => {
        const town = trafficTown();
        const hashes: string[] = [];
        for (let k = 1; k <= 4 * TIME_BALANCE.ticksPerDay; k++) {
          if (runner) step(town, undefined, runner);
          else step(town);
          if (k % TIME_BALANCE.ticksPerDay === 0) hashes.push(hashState(town));
        }
        expect(town.traffic.from).toBeGreaterThan(2 * TIME_BALANCE.ticksPerDay);
        return hashes;
      });
    const one = startSyncJobThread(threadFile, 0);
    const four = startSyncJobThread(threadFile, 3);
    stops.push(one.stop, four.stop);
    const inline = run(null);
    expect(run(one.runner)).toEqual(inline);
    expect(run(four.runner)).toEqual(inline);
  });
});

describe("a session with test jobs", () => {
  it("gives the same state hash at every tick with a fast worker, a worker whose every output is late, and inline", async () => {
    const inline = inlineSession();
    const fast = await hostedSession(new HostJobs(jobThread(), () => performance.now()), false);
    const late = await hostedSession(new HostJobs(jobThread(), () => performance.now()), true);
    const noWorker = await hostedSession(new HostJobs(null, () => 0), false);
    expect(inline.length).toBe(SESSION_TICKS + 1);
    expect(late.landed).toBeGreaterThan(0);
    // Every job of the late run made its land tick wait.
    expect(late.waits).toBeGreaterThanOrEqual(late.landed);
    expect(noWorker.waits).toBe(0);
    for (let tick = 1; tick <= SESSION_TICKS; tick++) {
      expect(fast.hashes[tick], `tick ${tick}, fast worker`).toBe(inline[tick]);
      expect(late.hashes[tick], `tick ${tick}, late worker`).toBe(inline[tick]);
      expect(noWorker.hashes[tick], `tick ${tick}, no worker`).toBe(inline[tick]);
    }
  });
});

describe("the traffic town hosted with its daily assignment (M5 review, #652)", () => {
  // M5.md's third scenario: the same session gives the same hash with the
  // assignment worker fast, slowed until every result is late, and run inline.
  it("gives the same state hash at every tick with a fast worker, a worker whose every output is late, and inline", async () => {
    const town = trafficTown();
    const from = town.tick;
    // Three game days and the land ticks of the third day's assignment.
    const end = from + 3 * TIME_BALANCE.ticksPerDay + 10;
    const before = town.jobs.next - town.jobs.flight.length;
    const start = serialize(town);
    const commands = (tick: number) => (tick === from ? [{ type: "SetSpeed", payload: { speed: 4 } }] : []);
    const inline: string[] = [];
    const straight = deserialize(start).state;
    expect(submit(straight, { seq: 1, playerId: "p1", type: "SetSpeed", payload: { speed: 4 } })).toEqual({ ok: true });
    while (straight.tick < end) {
      step(straight);
      inline[straight.tick] = hashState(straight);
    }
    const fast = await hostedSession(new HostJobs(jobThread(), () => performance.now()), false, deserialize(start).state, end, commands);
    const late = await hostedSession(new HostJobs(jobThread(), () => performance.now()), true, deserialize(start).state, end, commands);
    const noWorker = await hostedSession(new HostJobs(null, () => 0), false, deserialize(start).state, end, commands);
    expect(straight.traffic.from, "an assignment landed").toBeGreaterThan(from);
    // Four land: the one in flight at the save, whose output the save holds, and three started in the session.
    expect(late.landed - before, "assignments landed in the session").toBe(4);
    // Every assignment the late run started made its land tick wait.
    expect(late.waits).toBeGreaterThanOrEqual(3);
    for (let tick = from + 1; tick <= end; tick++) {
      expect(fast.hashes[tick], `tick ${tick}, fast worker`).toBe(inline[tick]);
      expect(late.hashes[tick], `tick ${tick}, late worker`).toBe(inline[tick]);
      expect(noWorker.hashes[tick], `tick ${tick}, no worker`).toBe(inline[tick]);
    }
  }, 120_000);
});

/** A host of a new city at 1x with a test job asked for, on a memory job port, and its received messages. */
function hostWithJob(port: JobPort | null) {
  const state = createState(22);
  const { client, host: hostEnd } = memoryTransportPair();
  const received: FromSimMessage[] = [];
  client.onMessage((m) => {
    received.push(m);
    // Taken at once, as a page keeping up takes them.
    if (m.type === "delta") client.send({ v: PROTOCOL_VERSION, type: "deltaAck", seq: m.seq });
  });
  let now = 0;
  const jobs = new HostJobs(port, () => now);
  const host = new SimHost(state, hostEnd, () => now, [], null, jobs);
  expect(submit(state, { seq: 1, playerId: "p1", type: "RunTestJob", payload: { elements: 1234 } })).toEqual({ ok: true });
  return { state, host, jobs, received, tickBy: (ms: number) => (now += ms) };
}

describe("the step on a land tick", () => {
  it("waits for a late output, without skipping the tick or catching up after", async () => {
    const { state, host, jobs, received, tickBy } = hostWithJob(memoryJobPort());
    await until(() => jobs.workerStatus === "running", "the worker to say it is ready");
    host.holdJobs();
    tickBy(100);
    host.pump();
    const land = (state.jobs.flight[0]?.land ?? 0);
    expect(land).toBeGreaterThan(state.tick);
    while (state.tick < land) {
      tickBy(PUMP_INTERVAL_MS * 10);
      host.pump();
    }
    // The daily assignment job runs beside the test job since #478: every job in flight is in.
    await until(() => jobs.kept === state.jobs.flight.length, "the worker to finish");
    // Held: the output is in but kept back, so the step waits, however much time passes.
    for (let i = 0; i < 20; i++) {
      tickBy(PUMP_INTERVAL_MS * 10);
      host.pump();
      expect(state.tick).toBe(land);
    }
    expect(host.waitingForJob).toBe(true);
    const waiting = received.filter((m) => m.type === "delta" && m.jobReports?.some((r) => r.waiting));
    expect(waiting.length).toBeGreaterThan(0);
    host.releaseJobs();
    tickBy(PUMP_INTERVAL_MS * 10);
    host.pump();
    // One step, not the twenty the wait would have caught up.
    expect(state.tick).toBe(land + 1);
    expect(state.jobs.sumLanded).toBe(land);
    const report = received.flatMap((m) => (m.type === "delta" ? (m.jobReports ?? []) : [])).filter((r) => r.kind === "sum").at(-1);
    expect(report).toMatchObject({ landed: true, waiting: false, where: "worker" });
    expect(report?.waitMs).toBeGreaterThan(0);
  });

  it("holds an advance until the output is in, then runs the rest of its steps", async () => {
    const { state, host, jobs } = hostWithJob(memoryJobPort());
    await until(() => jobs.workerStatus === "running", "the worker to say it is ready");
    host.hold();
    host.holdJobs();
    let done = false;
    const from = state.tick;
    host.advance(LAND + 10, () => (done = true));
    expect(done).toBe(false);
    expect(host.advanceWaiting).toBe(true);
    // Stopped on the land tick, the job's step not taken.
    expect(state.tick).toBe(state.jobs.flight[0]?.land);
    host.releaseJobs();
    await until(() => done, "the advance to finish");
    expect(state.tick).toBe(from + LAND + 10);
  });

  it("runs the work inline on the land tick where no worker could start", () => {
    const { state, host, tickBy } = hostWithJob(null);
    host.pump();
    for (let i = 0; i < LAND * 2; i++) {
      tickBy(100);
      host.pump();
    }
    expect(state.jobs.sumLanded).toBeGreaterThan(0);
    expect(state.jobs.sumResult).toBe((1233 * 1234) / 2);
  });
});

describe("a save between a job's start and land ticks", () => {
  it("waits for the worker, stores the output, and lands the same city on the land tick as the run that never saved", async () => {
    const { state, host, jobs, tickBy } = hostWithJob(memoryJobPort());
    await until(() => jobs.workerStatus === "running", "the worker to say it is ready");
    host.holdJobs();
    tickBy(100);
    host.pump();
    const job = state.jobs.flight[0];
    expect(job).toBeDefined();
    expect(host.jobsRunning).toBe(true);
    expect(() => host.saveBytes(0)).toThrow(/still running/);
    const finished = host.finishJobs();
    await new Promise((resolve) => setTimeout(resolve, 5));
    host.releaseJobs();
    const waited = await finished;
    expect(waited).toBeGreaterThanOrEqual(0);
    const saved = host.saveBytes(0);
    // The host takes no step until the task after the jobs finished, so nothing starts before the save is copied.
    expect(host.finishingJobs).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect(host.finishingJobs).toBe(false);
    const loaded = deserialize(saved.bytes).state;
    expect(loaded.jobs.flight[0]?.output).toEqual({ sum: Uint32Array.of((1233 * 1234) / 2) });
    // The live city never holds the output: its host does.
    expect(state.jobs.flight[0]?.output).toBeNull();
    const land = job?.land ?? 0;
    while (state.tick <= land + 2) {
      tickBy(100);
      host.pump();
      step(loaded);
      expect(hashState(loaded)).toBe(hashState(state));
    }
    expect(loaded.jobs.sumLanded).toBe(land);
  });
});

describe("an autosave between a job's start and land ticks (#628)", () => {
  /** A host with a test job in flight in a memory worker whose outputs are held. */
  async function heldJob() {
    const made = hostWithJob(memoryJobPort());
    await until(() => made.jobs.workerStatus === "running", "the worker to say it is ready");
    made.host.holdJobs();
    made.tickBy(100);
    made.host.pump();
    expect(made.host.jobsRunning).toBe(true);
    return made;
  }

  /** Runs every part of `steps` at once. */
  function finish(steps: ReturnType<SimHost["startSave"]>["steps"]): Uint8Array {
    for (;;) {
      const part = steps.next();
      if (part.done) return part.value;
    }
  }

  it("copies the city on its tick without holding the steps, and fills in the output when it arrives", async () => {
    const { state, host, tickBy } = await heldJob();
    const savedTick = state.tick;
    const land = state.jobs.flight[0]?.land ?? 0;
    const pending = host.startSave(0);
    let ready = false;
    void pending.outputs.then(() => (ready = true));
    // The city steps on while the save waits, up to the land tick, where the step itself waits for the output.
    while (state.tick < land) {
      tickBy(PUMP_INTERVAL_MS * 10);
      host.pump();
    }
    expect(host.finishingJobs).toBe(false);
    expect(state.tick).toBeGreaterThan(savedTick);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(ready).toBe(false);
    host.releaseJobs();
    const waited = await pending.outputs;
    expect(waited).toBeGreaterThanOrEqual(0);
    // The job lands on the live city before the save is written: the copy is still of its own tick.
    tickBy(100);
    host.pump();
    expect(state.jobs.sumLanded).toBe(land);
    const loaded = deserialize(finish(pending.steps)).state;
    pending.release();
    expect(loaded.tick).toBe(savedTick);
    expect(loaded.jobs.flight[0]?.output).toEqual({ sum: Uint32Array.of((1233 * 1234) / 2) });
    // Stepped on from its tick, the save lands the same city as the live run.
    while (loaded.tick < state.tick) step(loaded);
    expect(hashState(loaded)).toBe(hashState(state));
  });

  it("takes the output before an advance waiting on the land tick lands the job with it", async () => {
    const { state, host, jobs } = hostWithJob(memoryJobPort());
    await until(() => jobs.workerStatus === "running", "the worker to say it is ready");
    host.hold();
    host.holdJobs();
    host.advance(1);
    const savedTick = state.tick;
    const land = state.jobs.flight.find((j) => j.kind === "sum")?.land ?? 0;
    const pending = host.startSave(0);
    let done = false;
    host.advance(LAND + 10, () => (done = true));
    expect(host.advanceWaiting).toBe(true);
    // The output arrives, and the advance steps on through the land tick in the same turn.
    host.releaseJobs();
    await until(() => done, "the advance to finish");
    expect(state.jobs.sumLanded).toBe(land);
    await pending.outputs;
    const loaded = deserialize(finish(pending.steps)).state;
    pending.release();
    expect(loaded.tick).toBe(savedTick);
    expect(loaded.jobs.flight.find((j) => j.kind === "sum")?.output).toEqual({ sum: Uint32Array.of((1233 * 1234) / 2) });
  });

  it("writes the same bytes as a save that held the steps for the output first", async () => {
    const { host } = await heldJob();
    const pending = host.startSave(0);
    const finished = host.finishJobs();
    host.releaseJobs();
    await Promise.all([pending.outputs, finished]);
    const waitedFirst = host.saveBytes(0).bytes;
    expect(finish(pending.steps)).toEqual(waitedFirst);
    pending.release();
  });

  it("fails the save, not the city, when the worker fails before the output arrives", async () => {
    let fail: ((reason: string) => void) | null = null;
    const port: JobPort = { post: () => undefined, onMessage: (handler) => handler({ type: "ready" }), onError: (handler) => void (fail = handler) };
    const { host, tickBy } = hostWithJob(port);
    tickBy(100);
    host.pump();
    const pending = host.startSave(0);
    (fail as ((reason: string) => void) | null)?.("out of memory");
    await expect(pending.outputs).rejects.toThrow(/out of memory/);
    expect(() => pending.steps.next()).toThrow(/still running/);
    pending.release();
  });
});

describe("a job worker that fails", () => {
  it("stops the city on the land tick, says why, and refuses to save rather than store no output", async () => {
    let fail: ((reason: string) => void) | null = null;
    const port: JobPort = { post: () => undefined, onMessage: (handler) => handler({ type: "ready" }), onError: (handler) => void (fail = handler) };
    const { state, host, jobs, tickBy } = hostWithJob(port);
    tickBy(100);
    host.pump();
    const land = state.jobs.flight[0]?.land ?? 0;
    (fail as ((reason: string) => void) | null)?.("out of memory");
    expect(jobs.workerStatus).toBe("failed");
    for (let i = 0; i < LAND * 3; i++) {
      tickBy(100);
      // No step throws part way through: the host waits on the land tick.
      expect(() => host.pump()).not.toThrow();
    }
    expect(state.tick).toBe(land);
    await expect(host.finishJobs()).rejects.toThrow(/out of memory/);
  });

  it("is never sent a view into a larger buffer, which would take the buffer from its owner", () => {
    const owner = new Int32Array(16).map((_, i) => i);
    const view = owner.subarray(4, 8);
    const own = ownBuffers({ values: view, whole: Float64Array.of(1) });
    expect(own["values"]).toEqual(Int32Array.of(4, 5, 6, 7));
    expect(own["values"]?.buffer).not.toBe(owner.buffer);
    expect(jobBuffers(own)).not.toContain(owner.buffer);
  });
});
