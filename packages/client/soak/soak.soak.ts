// Soak run: hosts the scale city of 200,000 residents (M3-20), the M1
// scale city's 30,000 road segments with homes, workplaces and pops in
// them, headless at 4x for one hour of game time while roads are built,
// upgraded, bulldozed and undone, and reports step time and memory. Run it
// with `pnpm soak`.
//
// It drives the real SimHost, the same class the Web Worker runs, with no
// worker and no page. The host reads its clock once at the start of each
// pump to pace itself, and that first read returns a virtual time that moves
// exactly one pump interval per pump. So the host steps on the same ticks it
// would live, every run steps identically, and the run takes about a second
// instead of fifteen minutes. Later reads in the pump add the real time
// since the pump began. The systems are timed on another clock, the time
// this thread has run (`workerMs`, #612), so a step's time is the worker
// time the sim took, as the tick budget counts it.
//
// Along the way it sends a NoOp every few ticks, which pushes the activity
// log past its live limit so paging runs, and takes a snapshot on the
// autosave interval, in parts as the saver does. Every few seconds of game time it sends a road command
// in a fixed cycle: a street through a grid's blocks, a street grid at the
// cap over existing streets, an upgrade, a bulldoze and an undo. It picks
// the segments to upgrade and bulldoze from a SimMirror fed by the host's
// messages, as the page does, and times the step that applies each command
// on its own (issue M1-17).
//
// Since M2-17 it also zones, rezones and clears buildings on a cycle of its
// own: a ZoneCells at the cap over a grid and the ground round it, a
// rezone of half of that ground to another zone, and a BulldozeBuilding of
// buildings the mirror shows standing. The grower builds on the zoning as
// the hour goes on, so the idle steps carry its work, and its own time per
// step is reported. The SimMirror runs in a worker thread of its own
// (mirror-worker.ts), as the page does in the browser: with it in the
// soak's thread, one heap held both copies of the grown town, and a full
// collection of it landed in whichever step allocated past the limit.
//
// The tick budget is checked per source of work: each road command type,
// the steps that walk a slice of zoning cells, the idle steps (log paging
// among them) and each autosave's slowest part. Each source may pass the
// budget only a couple of times in a run. A garbage collection or a
// compile on the sim's thread now and then pauses a step, and such a pause
// lands on a step of any source at random. A source that is slow
// every time it runs passes the budget every time, and so fails the run,
// however rarely it runs. The worst cases, a grid at the cap and each part
// of an autosave, are also held to the budget by \`pnpm bench\`, which
// averages many runs.
//
// A garbage collection pauses whichever step is running, and the grower's
// is the step that runs most, so the report counts the collections on the
// sim's thread and names the ones that ran during each step over the budget
// and each grower step over 5 ms (issue 166).
//
// Since M3-20 pops arrive, find work, leave and turn over all hour, on a
// city that starts with 200,000 of them, and the report counts each.
//
// Since M4-20 the city has money in it, as the close-out's scale cities do
// (`furnishEconomy`): a treasury of its own size, tax rates off their
// defaults, City Hall and a loan. Every road and zoning command is charged,
// the tax sweep, upkeep and the loan's repayments move the treasury all
// hour, and the bulldozing pays compensation. The report gives the money
// the closes filed, and the hour must never reach the overdraft, where the
// sim would refuse the soak's commands.
//
// Since M5-11 it asks for the test background job every couple of game
// days, and runs its work in a job worker in a worker thread of its own
// (test/job-thread.ts), as the page runs it in a Web Worker. So the step
// times hold only the copy of the job's input and the apply of its output,
// not the work. A step on a land tick whose output has not arrived waits
// for it, as the page's does, and the report counts every wait and how
// long it was. A save finishes the job in flight first and the report
// counts that too.
//
// Since #478 the daily assignment job runs too, in the same job worker, on
// every game day of the hour. The soak steps faster than a live game, so its
// waits say nothing about one; the report gives each assignment's worker
// time against the time between its start and land ticks at 4x, and a job
// over it would make a live game wait. The replay at the end runs its jobs
// in a job worker of its own while it steps (`startSyncJobThread`): inline,
// the hour's 360 assignments took about 210 s of it, and the soak no longer
// fit its time limit. That a worker and an inline run give the same output,
// byte for byte, is held by test/background-jobs.test.ts.
//
// Since #569 a job routes its game day's periods, the job worker dealing
// them to the helpers the machine's cores give it, as the page's does
// (`jobHelperCount`): one on CI's four. The replay's job worker gets more,
// two on CI's four (`REPLAY_HELPERS`): with one, three periods a job made the
// replay about 360 s on CI, and a retried soak ran past the job's limit.
// The report gives the steps on the assignment's start and land ticks
// apart, since what a landing writes is the one cost on them that grows
// with the periods a job routes.
//
// At the end a replay of the hour's log onto the city as it began must give
// the same state hash as the live city. Its buildings and pops were placed
// by the generator, not by commands, so a replay from the seed gives only
// its roads and zoning; scale-city-50k.test.ts checks that part.
//
// The bot plays for two and a half game minutes before the hour, the
// warm-up (#545, `WARM_UP_TICKS`). An engine runs a function slowly the
// first few times, until it has compiled it, and the steps that do so come
// on the same ticks every run. They are reported and not counted, so each
// source's allowance stays for the runner's pauses. The hour after it is
// held whole.
//
// The hour runs once, and two tests judge it (issue #231). "the replay and
// the page agree with the live city" holds the hashes: a failure there means
// the sim or the page went wrong, and running it again will not help. "every
// source inside the tick budget" holds the step times: a failure there can
// be the runner. Its message carries `[budget]`, so `pnpm soak`, through
// scripts/budget-retry.mjs, runs the soak once more and fails only when the
// second hour misses as well.

import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { memoryUsage, threadCpuUsage } from "node:process";
import { PerformanceObserver, constants, performance } from "node:perf_hooks";
import {
  CELLS_SYSTEM,
  GROWER_SYSTEM,
  YEAR_COUNTS,
  LOG_LIVE_LIMIT,
  PROTOCOL_VERSION,
  SCALE_SEGMENTS,
  SEG_ALIVE,
  TICK_MS,
  ZONING_BALANCE,
  TIME_BALANCE,
  TRAFFIC_BALANCE,
  CHARGE_LINES,
  ECONOMY,
  LINE as LEDGER,
  TAX_LINES,
  BUDGET_RUNNER_SPEED,
  budgetFigure,
  furnishEconomy,
  gameDate,
  buildScaleCity,
  buildingCount,
  deserialize,
  generateScaleCity,
  hashState,
  judgeBudget,
  replayFrom,
  serialize,
  type FromSimMessage,
} from "@city-council/sim";
import { beforeAll, describe, expect, test } from "vitest";
import { holdDemandBars } from "../src/protocol/held-demand";
import { PUMP_INTERVAL_MS, SimHost, type PendingSave } from "../src/protocol/host";
import { build } from "vite";
import { countRoom } from "../src/protocol/room";
import type { HostTransport } from "../src/protocol/transport";
import type { FromMirror, MirrorQuestion, ToMirror } from "./mirror-worker";
import { AUTOSAVE_INTERVAL_MS } from "../src/save/config";
import { recordBudgetRow } from "../test/budget";
import { bundleJobThread, startJobThread, startSyncJobThread } from "../test/job-threads";
import { HostJobs, jobHelperCount } from "../src/protocol/jobs";
import { availableParallelism } from "node:os";
import { runnerScale, runnerWorkMs } from "../test/runner-speed";

const SPEED = 4;
/** The job worker's helpers, as the page starts them on this machine's cores (#569). */
const JOB_HELPERS = jobHelperCount(availableParallelism());
/**
 * The replay's job worker's helpers: every core but the one this thread
 * steps on and the job worker's own, up to the three a job can use. The
 * replay steps far faster than a job routes, so it mostly waits on each
 * job's output, and the page and the live job worker are idle by then. Its
 * output is the same bytes however many helpers route it (#569).
 */
const REPLAY_HELPERS = Math.max(0, Math.min(3, availableParallelism() - 2));
/** `host.tick % DAY` after the step on the assignment's start tick, and after the one on its land tick (#569). */
const DAY = TIME_BALANCE.ticksPerDay;
const AFTER_START = (TRAFFIC_BALANCE.assignment.startTick.value + 1) % DAY;
const AFTER_LAND = (TRAFFIC_BALANCE.assignment.startTick.value + TRAFFIC_BALANCE.assignment.landAfterTicks.value + 1) % DAY;
/** One hour of game time. */
const GAME_MS = 60 * 60 * 1000;
const TICKS = GAME_MS / TICK_MS;
/**
 * Ticks the bot plays before the hour, with the same commands, jobs and
 * page. Their step times are reported (`warmUp`) and held to nothing: the
 * hour's 36,000 steps after them are each held as before (#545).
 *
 * An engine interprets a function until it has run enough to be worth
 * compiling, so each kind of work is several times slower the first few
 * times it runs. On the city of 200,000 the first assignment to land took
 * 20 ms of its step on the development container and the fifth 2 ms, and
 * the engine's trace (`--trace-opt`) shows `applyAssignment` compiled in
 * between. A ZoneCells, a BuildRoad and the start of a travel rebuild begin
 * the same way. Those steps fell on the same ticks every run, in the
 * hour's first 400: mostly under 20 ms on the faster CI runners, and 20 to
 * 40 ms on an EPYC 7763, where eight to twelve of them used up the two
 * steps each source may pass the budget by, which are there for a
 * runner's pauses. Three soaks in a row on that CPU failed, both attempts,
 * on ZoneCells and idle steps.
 *
 * The first autosave is part of it. It falls about 1,170 ticks in, and is
 * the first to finish a job early and leave its output in state, so the
 * assignment that lands after it, up to 100 ticks on, is the first whose
 * output comes from there. The engine dropped the compiled code of
 * `applyAssignment` and five more functions at that save in each run
 * traced (`--trace-deopt`), and that landing took 17 ms where the replay
 * at the end, in the same process, took 4 ms over the same step.
 *
 * So 1,500 ticks: past that landing, with six rounds of the road cycle,
 * twelve of the zoning cycle, fifteen assignments and seven test jobs
 * before it. Not a time: it is counted in ticks, so every run warms up on
 * the same steps. The autosave in it is left out of the autosaves' check
 * with its steps.
 */
const WARM_UP_TICKS = 1500;
/** A NoOp every this many ticks: 9,000 over the run, past the live log limit. */
const NOOP_EVERY = 4;
/** A road command every this many ticks, 900 over the run, offset from the NoOps. */
const ROAD_EVERY = 40;
const ROAD_CYCLE = ["BuildRoad", "BuildRoadGrid", "UpgradeRoad", "BulldozeRoad", "Undo", "BulldozeRoad"] as const;
/** A zoning command every this many ticks, on ticks of their own between the road commands and the NoOps. */
const ZONE_EVERY = 40;
const ZONE_OFFSET = 30;
const ZONE_CYCLE = ["ZoneCells", "ZoneCells", "BulldozeBuilding"] as const;
const ZONES = ZONING_BALANCE.zones.map((z) => z.id);
/** A test background job every this many ticks, two game days, on ticks of their own (M5-11). */
const JOB_EVERY = 200;
const JOB_OFFSET = 13;
/** Elements each test job sums: a few milliseconds of the job worker's time, none of the step's. */
const JOB_ELEMENTS = 5_000_000;
/** How long a wait for a job's output sleeps before it looks again, should the output have come in before the wait listened, milliseconds. */
const WAIT_LOOK_MS = 50;
/**
 * Buildings one BulldozeBuilding of the soak names: 1,500 over the hour, about
 * 5% of the city of 200,000. It was 50, which cleared about 15,000, half the
 * city, so the hour ended on a city of about 90,000 residents and measured
 * less than it was meant to (#326). The step that applies one at its cap is
 * held to the tick by the bench (#162).
 */
const CLEAR_COUNT = 5;
/** The player the zoning cycle sends as, apart from the road cycle's, so the road cycle's Undo takes back a road change. */
const ZONING_PLAYER = "soak-zoning";
/** Grid lines of the scale city and of a grid at the cap: 7 lines each way, 96 m apart. */
const LINE = 96;
const SPAN = 6 * LINE;
/** Memory is sampled once a game minute. */
const SAMPLE_EVERY = (60 * 1000) / TICK_MS;
/**
 * Tick budget from M0.md: 20 ms of worker time. It and how many steps of
 * each source may pass it are in the sim's balance/budgets.json, as the
 * `soak.*` figures (issue #232), which share this one step time
 * (budgets.test.ts holds them to that).
 *
 * A source may pass it a couple of times in a run: random pauses on the
 * sim's thread, a collection or a compile. Runs on CI and on a slower
 * machine met up to two in a source, and most met none. Steps are timed in
 * the time the thread ran (`workerMs`), so a runner that keeps the thread
 * from a core adds nothing (#612). Each autosave allocates a snapshot of about 13 MB, so a
 * collection of the old generation tends to land in one of its parts rather
 * than in a step: runs met up to two such parts in 28 saves, and autosaves
 * are allowed three. The bench holds the mean of each part to the budget.
 */
const BUDGET_MS = budgetFigure("soak.command-steps").overMs ?? 0;
/**
 * The limit this run holds its steps to: `BUDGET_MS` widened by how much
 * slower than CI's fastest runners this machine did a fixed piece of work
 * before the hour (`test/runner-speed.ts`, #1014). Set once the threads start.
 */
let stepLimitMs = BUDGET_MS;
/** The runner's speed as measured before the hour, for the report. */
let runnerSpeed: { workMs: number; runsMs: number[]; referenceMs: number; mostScale: number; scale: number; limitMs: number } | null = null;
/** A step whose cells system took longer than this walked a slice; an idle one takes microseconds. */
const SETTLE_MIN_MS = 0.25;
/** A grower step slower than this is listed in the report with the collections that paused it (issue 166). Not checked. */
const GROWER_SLOW_MS = 5;
const REPORT = process.env["SOAK_REPORT"] ?? "soak-report.json";
/**
 * Where the soak says how far it got, a line at a time, written at once so
 * the last line is on disk whatever happens next. Twice the soak on `main`
 * ran into its job's time limit with nothing after RUN, its 600 s hook limit
 * never firing (issues #497, #509): the thread was held, not waiting. CI
 * prints this file when the job fails or is cancelled.
 */
const PROGRESS = process.env["SOAK_PROGRESS"] ?? "soak-progress.log";
/** A progress line every this many ticks. */
const PROGRESS_EVERY = 1000;
/** Loop turns on one tick past this mean the loop goes round without stepping or waiting: said once in the progress file. */
const STUCK_TURNS = 10_000;
const progressStart = performance.now();
function progress(line: string): void {
  appendFileSync(PROGRESS, `${((performance.now() - progressStart) / 1000).toFixed(1)} s  ${line}\n`);
}

/**
 * The mirror-worker bundled for Node, so a worker thread can run it:
 * mirror-worker.ts imports the sim and the client from their TypeScript
 * sources, which Node cannot load on its own.
 */
async function bundleMirrorWorker(): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), "soak-mirror-"));
  await build({
    configFile: false,
    logLevel: "silent",
    build: {
      ssr: fileURLToPath(new URL("./mirror-worker.ts", import.meta.url)),
      outDir,
      emptyOutDir: true,
      minify: false,
      rollupOptions: { output: { format: "es", entryFileNames: "mirror-worker.mjs" } },
    },
    ssr: { noExternal: true },
  });
  return join(outDir, "mirror-worker.mjs");
}

/**
 * The host's transport to a page in a worker thread of its own, as in the
 * browser, where the sim and the page do not share a heap (mirror-worker.ts).
 * Messages to the page are kept for the timings and posted to it, copied
 * as a worker port copies them. `ask` puts a question to the page and
 * resolves once the page has taken in every message sent before it.
 */
function pageInWorker(file: string): {
  transport: HostTransport;
  inject(message: unknown): void;
  ask<T>(question: MirrorQuestion): Promise<T>;
  received: FromSimMessage[];
  stop(): Promise<number>;
} {
  const worker = new Worker(file);
  let handler: ((message: unknown) => void) | null = null;
  const received: FromSimMessage[] = [];
  const waiting = new Map<number, (answer: unknown) => void>();
  let asked = 0;
  worker.on("message", (data: FromMirror) => {
    if (data.kind === "send") handler?.(data.message);
    else {
      waiting.get(data.id)?.(data.answer);
      waiting.delete(data.id);
    }
  });
  const post = (data: ToMirror) => worker.postMessage(data);
  return {
    transport: {
      send: (message) => {
        received.push(message);
        post({ kind: "message", message });
        // Taken at once, for the host: it sends no delta while two are out
        // (issue #345), and the soak runs an hour in minutes without
        // waiting for its page, so the page's own acks come long after.
        // The step times below are read one delta a step. The page's acks
        // then name deltas already counted, which the host ignores.
        if (message.type === "delta") handler?.({ v: message.v, type: "deltaAck", seq: message.seq });
      },
      onMessage: (h) => {
        handler = h;
        return () => (handler = null);
      },
    },
    inject: (message) => handler?.(message),
    ask: <T>(question: MirrorQuestion) =>
      new Promise<T>((resolve) => {
        const id = ++asked;
        waiting.set(id, resolve as (answer: unknown) => void);
        post({ kind: "ask", id, question });
      }),
    received,
    stop: () => worker.terminate(),
  };
}

function finishSave(save: PendingSave): Uint8Array {
  for (;;) {
    const part = save.steps.next();
    if (part.done) return part.value;
  }
}

function quantile(sorted: Float64Array, q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
}

/**
 * Puts the budget checks in the GitHub job summary, when there is one, so a
 * failed run says which source went over without opening the log.
 */
function writeSummary(checks: readonly BudgetCheck[], over: number, steps: number, warmUp: { steps: number; overBudget: number; maxMs: number }): void {
  const file = process.env["GITHUB_STEP_SUMMARY"];
  if (!file) return;
  const rows = checks.map(
    (c) => `| ${c.pass ? "pass" : "**over**"} | ${c.name} | ${c.overBudget} of ${c.steps} | ${c.allowed} | ${ms(c.medianMs)} | ${ms(c.maxMs)} |`,
  );
  const lines = [
    `### Soak: the ${BUDGET_MS} ms tick budget${runnerSpeed && runnerSpeed.scale > 1 ? `, ${ms(stepLimitMs)} ms on this runner` : ""}${process.env["BUDGET_ATTEMPT"] ? `, attempt ${process.env["BUDGET_ATTEMPT"]}` : ""}`,
    "",
    "| | Source | Over the budget | Allowed | Median ms | Max ms |",
    "|---|---|---:|---:|---:|---:|",
    ...rows,
    "",
    ...(runnerSpeed ? [`This runner did the speed check's work in ${runnerSpeed.workMs} ms; a fast one takes ${runnerSpeed.referenceMs} ms. Steps are held to ${runnerSpeed.limitMs} ms, ${runnerSpeed.scale} times the budget (at most ${runnerSpeed.mostScale}).`, ""] : []),
    `${over} of ${steps} steps passed the budget in all. A source that passes it once or twice met a pause on the runner; one that passes it more often is slow every time it runs.`,
    "",
    `Before the hour, ${warmUp.overBudget} of the warm-up's ${warmUp.steps} steps passed the budget, ${warmUp.maxMs} ms at most, while the engine compiled the code. They are not held.`,
    "",
  ];
  appendFileSync(file, `${lines.join("\n")}\n`);
}

/** One source of work held to the tick budget. */
interface BudgetCheck {
  /** The figure in budgets.json. */
  figure: string;
  name: string;
  steps: number;
  overBudget: number;
  allowed: number;
  medianMs: number;
  maxMs: number;
  pass: boolean;
  /** Whether a miss fails the soak, or only shows in the table. */
  mode: "blocks" | "reports";
}

const mb = (bytes: number): number => Math.round((bytes / 1024 / 1024) * 10) / 10;
const ms = (value: number): number => Math.round(value * 1000) / 1000;

/** What the hour leaves for the two tests to judge. */
interface SoakRun {
  /** The live city, the replay of its log, and the page's copy, each hashed. */
  hashes: {
    replay: string;
    live: string;
    tick: number;
    endTick: number;
    logEntries: number;
    page: { roads: string; cells: string; buildings: string; room: number | null } | null;
    roads: string;
    cells: string;
    buildings: string;
    /** A save written in parts gave the same bytes as one written at once. */
    savePartsMatch: boolean;
    roomMismatches: number;
    room: number;
  };
  budgets: {
    checks: BudgetCheck[];
    autosaves: number;
    settleSteps: number;
    applied: Record<string, number>;
    /** The most buildings standing at a sample, past those the hour began with. */
    grown: number;
  };
  /** The treasury as the hour began, at its lowest sample and at the end, and what the months that closed in the hour filed (M4-20). */
  money: Money;
  /** The background jobs the hour started and landed (M5-11). */
  jobs: { started: number; landed: number };
  /** Each assignment job that landed in the hour (#478): its job worker's time, and the time between its start and land ticks at the soak's speed, in milliseconds. */
  assignments: { workMs: number; windowMs: number; where: string }[];
  /** Pops at the start and end of the hour, and who arrived, left, was born and died in it. */
  people: {
    start: { population: number; pops: number; buildings: number };
    end: { population: number; pops: number; buildings: number };
    workersEmployed: number;
    workersUnemployed: number;
    births: number;
    deaths: number;
    arrivals: number;
    departures: number;
  };
}

/** The money of the soak's hour (M4-20): whole dollars. */
interface Money {
  loan: number;
  start: number;
  lowest: number;
  end: number;
  /** Months that closed in the hour, and the lines they filed together. */
  closes: number;
  tax: number;
  charges: number;
  construction: number;
  compensation: number;
  upkeep: number;
  otherSpending: number;
  repayments: number;
  /** Closes that charged the loan a repayment. */
  repaidCloses: number;
}

/** A game month's place in time, rising month on month. */
const monthKey = (tick: number): number => {
  const d = gameDate(tick);
  return d.year * 12 + d.month;
};

/** Runs a full GC first when node was started with --expose-gc. */
function heapUsed(): number {
  (globalThis as { gc?: () => void }).gc?.();
  return memoryUsage().heapUsed;
}

async function soakHour(): Promise<SoakRun> {
  // A second attempt adds to the first attempt's lines.
  if (process.env["BUDGET_ATTEMPT"] !== "2") writeFileSync(PROGRESS, "");
  progress(`attempt ${process.env["BUDGET_ATTEMPT"] ?? "-"}: bundling the page and job workers`);
  // Both bundles before either thread starts: the page sends its hello as
  // it starts, and the host only listens once it is made below. An await
  // between the two, such as a bundle's build, drops the hello and the page
  // never has its snapshot (issue #497).
  const mirrorFile = await bundleMirrorWorker();
  const jobFile = await bundleJobThread();
  progress("bundled; starting the page and job threads");
  const page = pageInWorker(mirrorFile);
  const jobThread = startJobThread(jobFile, JOB_HELPERS);
  const jobs = new HostJobs(jobThread.port, () => performance.now());
  /**
   * The time this thread, which hosts the sim, has run, in milliseconds: the
   * clock the systems and the autosave parts are timed on (#612). The tick
   * budget is worker time. Timed by the wall clock, a step also held the
   * time the thread waited for a core while the page, the job worker, its
   * helper and the engine's collector threads used the runner's four, and
   * any time another tenant took: on the development container one of three
   * steps over the budget was 21.8 ms by the wall and 8.4 ms of running.
   * A collection or a compile on this thread still counts, as it would
   * delay the tick in the browser.
   */
  const workerMs = (): number => {
    const used = threadCpuUsage();
    return (used.user + used.system) / 1000;
  };
  let offset = 0;
  let pumpStart = 0;
  let paced = false;
  const clock = (): number => {
    if (!paced) {
      paced = true;
      return offset;
    }
    return offset + (performance.now() - pumpStart);
  };
  const { transport, inject, ask, received } = page;
  // Every demand bar held at 100 (M3-07), so every zone grows and people
  // arrive at the full rate, the busiest demand can ask for, however the
  // hour goes. Held since the scale city had no residents; the city of
  // 200,000 keeps it so the grower and arrivals stay busy all hour. The
  // replay at the end runs in this thread, so it is held the same way.
  // The generator lets the scale city's walk of about 4,200 ticks of
  // zoning cells settle before it zones (M2 review, #147), so the hour
  // starts on a settled city, as a player's would be. Generated before the
  // bars are held, so it is the city the bench and the e2e tests open.
  const scale = generateScaleCity(200_000, buildScaleCity());
  progress("scale city generated");
  const economy = furnishEconomy(scale.state, 200_000);
  holdDemandBars(100);
  const startTick = scale.state.tick;
  /** The city as the hour begins, which the replay at the end starts from. */
  const startBytes = serialize(scale.state);
  const startPeople = { population: scale.totals.population, pops: scale.totals.pops, buildings: scale.totals.buildings };
  const host = new SimHost(scale.state, transport, clock, [], null, jobs, workerMs);
  const startLogLength = host.fullLog.length;
  const money: Money = { loan: economy.loan, start: scale.state.budget.treasury, lowest: scale.state.budget.treasury, end: 0, closes: 0, tax: 0, charges: 0, construction: 0, compensation: 0, upkeep: 0, otherSpending: 0, repayments: 0, repaidCloses: 0 };
  let moneyMonth = monthKey(scale.state.tick);
  // The page asks for a snapshot as it starts; wait until it has one.
  let ready = false;
  for (let k = 0; k < 1000 && !ready; k++) {
    ready = await ask<boolean>({ q: "ready" });
    if (!ready) await new Promise((r) => setTimeout(r, 10));
  }
  if (!ready) throw new Error("the page never had its snapshot");
  for (let k = 0; k < 1000 && jobs.workerStatus !== "running"; k++) await new Promise((r) => setTimeout(r, 10));
  if (jobs.workerStatus !== "running") throw new Error("the job worker never started");
  // How fast this runner is, timed on the sim's thread before any step
  // (#1014). Every soak figure shares one overMs (budgets.test.ts), so one
  // scale widens them all.
  {
    const { referenceMs, mostScale } = BUDGET_RUNNER_SPEED;
    const timed = runnerWorkMs(workerMs);
    const scale = runnerScale(timed.ms, referenceMs, mostScale);
    stepLimitMs = BUDGET_MS * scale;
    runnerSpeed = { workMs: ms(timed.ms), runsMs: timed.runs.map(ms), referenceMs, mostScale, scale: Math.round(scale * 1000) / 1000, limitMs: ms(stepLimitMs) };
    progress(`runner speed: the work took ${ms(timed.ms)} ms against ${referenceMs} ms on a fast runner, so steps are held to ${ms(stepLimitMs)} ms`);
  }
  progress(`page ready, job worker running; the warm-up starts on tick ${startTick} and the hour on tick ${startTick + WARM_UP_TICKS}`);
  /** Every wait of a step on a land tick for a job's output, and every wait of a save for the jobs in flight, in real milliseconds. */
  const jobWaits: number[] = [];
  const saveJobWaits: number[] = [];
  let lastJobTick = -1;
  /** Each assignment job as it lands, from the job reports: the soak runs ahead of real time, so its waits say nothing of a live game at 4x, but a job's worker time against its window does (#478). */
  const assignments: { workMs: number; windowMs: number; where: string }[] = [];
  const assignmentsSeen = new Set<number>();
  let reportsSeen = -1;
  const takeAssignments = (): void => {
    if (jobs.reportVersion === reportsSeen) return;
    reportsSeen = jobs.reportVersion;
    for (const r of jobs.reports()) {
      if (r.kind !== "assignment" || !r.landed || r.workMs === null || assignmentsSeen.has(r.id)) continue;
      assignmentsSeen.add(r.id);
      assignments.push({ workMs: r.workMs, windowMs: ((r.land - r.start) * TICK_MS) / SPEED, where: r.where });
    }
  };
  /** Real time the loop waited for job outputs, which the hour's wall time leaves out. */
  let waitedMs = 0;
  /** Waits until the job worker's output for the step on this land tick is in. */
  const waitForJob = async (): Promise<void> => {
    const t0 = performance.now();
    while (host.waitingForJob && host.jobsRunning) {
      // A failed worker never sends the output it owes: fail the soak, not spin until the job's time limit.
      if (jobs.failed !== null) throw new Error(`the job worker failed: ${jobs.failed}`);
      // Woken by the output, as the page's host is, not by spinning on
      // setImmediate: with the daily assignment the hour waits about a
      // minute in all, and a promise every turn of the loop filled the sim
      // thread's heap and its collections paused the steps after (#478).
      // The timer catches an output that came in before the listener.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          stop();
          resolve();
        }, WAIT_LOOK_MS);
        const stop = jobs.onOutput(() => {
          clearTimeout(timer);
          stop();
          resolve();
        });
      });
    }
    const waited = performance.now() - t0;
    jobWaits.push(waited);
    waitedMs += waited;
  };
  /** Finishes the jobs in flight before a save, as the saver does, and counts the wait. */
  const finishJobs = async (): Promise<void> => {
    if (!host.jobsInFlight) return;
    const waited = await host.finishJobs();
    saveJobWaits.push(waited);
    waitedMs += waited;
  };

  /** The autosave copied and waiting for its job outputs, if any. */
  type Autosave = { save: PendingSave; capture: number; tick: number; ready: boolean; error: string | null };
  let autosave: Autosave | null = null;
  /**
   * Writes the autosave once its outputs are in. The saver leaves a pump
   * between parts, so each part holds the sim up on its own; here they run
   * back to back and are timed one by one. Pages are counted as stored, as
   * they are after the first save that has them.
   */
  const writeAutosave = (pending: Autosave): void => {
    const { save } = pending;
    if (pending.error !== null) throw new Error(`the autosave of tick ${pending.tick} got no job output: ${pending.error}`);
    const parts = [pending.capture];
    for (;;) {
      const t0 = workerMs();
      const part = save.steps.next();
      parts.push(workerMs() - t0);
      if (!part.done) continue;
      snapshotBytes = part.value.byteLength;
      break;
    }
    // The warm-up's save is reported with it and not held (`WARM_UP_TICKS`).
    if (pending.tick > hourStart) snapshotParts.push(parts);
    else warmUpSaveParts.push(Math.max(0, ...parts));
    pagesStored = save.pageCount;
    // Stored, as the saver does once IndexedDB has the bytes: the next save may write into the same buffers (issue #158).
    save.release();
    autosave = null;
  };

  let seq = 0;
  const command = (type: string, payload: unknown = {}, playerId = "soak"): void =>
    inject({ v: PROTOCOL_VERSION, type: "command", command: { seq: ++seq, playerId, type, payload } });

  command("SetSpeed", { speed: SPEED });

  /** The road command for the `n`th road slot, from the cycle, at a grid of the scale city. */
  const roadCommand = async (n: number): Promise<[type: string, payload: unknown] | null> => {
    const type = ROAD_CYCLE[n % ROAD_CYCLE.length] ?? "Undo";
    /** How many times round the cycle. */
    const round = Math.floor(n / ROAD_CYCLE.length);
    const g = scale.grids[(round * 7) % scale.grids.length] ?? { x: 0, z: 0 };
    switch (type) {
      case "BuildRoad": {
        // A quarter of the way into a row of blocks, clear of the scale
        // city's avenues along the middles, across three of its streets.
        const z = g.z + LINE * (round % 6) + 24;
        return [type, { from: { x: g.x - 24, z }, to: { x: g.x + 3 * LINE + 24, z }, type: "street" }];
      }
      case "BuildRoadGrid": {
        // Near the cap over the city's streets (issue 88): 5 by 6 lines, each
        // of the 49 sections splitting one street, 343 of the 360 allowed.
        const o = { x: g.x + 72, z: g.z + 72 };
        return [type, { origin: o, along: { x: o.x + 4 * LINE, z: o.z }, across: { x: o.x, z: o.z + 5 * LINE }, depth: 84, width: 84, type: "street" }];
      }
      case "UpgradeRoad":
      case "BulldozeRoad": {
        // As the page shows the segment now: the sim refuses an edit of one that changed since (issue 94).
        const picked = await ask<{ seg: number; ends: number[][]; types: string[] } | null>({ q: "segment", from: (n * 7919) % SCALE_SEGMENTS });
        if (!picked) return null;
        const seen = { ends: picked.ends, types: picked.types };
        return type === "UpgradeRoad" ? [type, { segments: [picked.seg], ...seen, type: "avenue" }] : [type, { segments: [picked.seg], ...seen }];
      }
      default:
        return [type, {}];
    }
  };
  /** The zoning command for the `n`th zoning slot: paint a grid and the ground round it, rezone half of it, or clear buildings. */
  const zoneCommand = async (n: number): Promise<[type: string, payload: unknown] | null> => {
    const type = ZONE_CYCLE[n % ZONE_CYCLE.length] ?? "ZoneCells";
    const round = Math.floor(n / ZONE_CYCLE.length);
    const g = scale.grids[(round * 13) % scale.grids.length] ?? { x: 0, z: 0 };
    const side = ZONING_BALANCE.maxRectSide;
    const perRow = Math.ceil(Math.sqrt(ZONING_BALANCE.maxRectsPerCommand));
    /** Rectangles of the largest size, side by side in a square centred on the grid: as many as one command takes, or half. */
    const square = (count: number) =>
      Array.from({ length: count }, (_, k) => {
        const x = g.x + SPAN / 2 - (perRow / 2) * side + (k % perRow) * side;
        const z = g.z + SPAN / 2 - (perRow / 2) * side + Math.floor(k / perRow) * side + side / 2;
        return { from: { x, z }, to: { x: x + side, z }, width: side };
      });
    if (type === "BulldozeBuilding") {
      const buildings = await ask<{ id: number; segment: number; side: number; place: number }[]>({ q: "buildings", seed: n * 104_729, count: CLEAR_COUNT });
      return buildings.length > 0 ? [type, { buildings }] : null;
    }
    if (n % ZONE_CYCLE.length === 0) {
      return [type, { zone: ZONES[round % ZONES.length], density: 1 + (round % 3), rects: square(ZONING_BALANCE.maxRectsPerCommand) }];
    }
    // The rezone: half the same ground, to the next zone at another density.
    return [type, { zone: ZONES[(round + 1) % ZONES.length], density: 1 + ((round + 1) % 3), rects: square(ZONING_BALANCE.maxRectsPerCommand / 2) }];
  };
  /** Step times of the steps that applied each road and zoning command type, and how many each sent and applied. */
  const byCommand: Record<string, { sent: number; applied: number; ms: number[] }> = {};
  for (const type of [...ROAD_CYCLE, ...ZONE_CYCLE]) byCommand[type] ??= { sent: 0, applied: 0, ms: [] };
  let roadSlot = 0;
  let lastRoadTick = -1;
  let zoneSlot = 0;
  let lastZoneTick = -1;
  /** The command waiting for its step: its type and the log length before it. */
  let waitingRoad: { type: string; logBefore: number } | null = null;
  /** Every step of the hour over the budget: its tick, what it applied, and each system's time, to say where the time went. */
  const slowSteps: { tick: number; command: string | null; ms: Record<string, number>; gc?: string[] }[] = [];
  /** The warm-up's step times, and its steps over the budget as `slowSteps` lists the hour's. Reported, not held (`WARM_UP_TICKS`). */
  const warmUpMs: number[] = [];
  const warmUpSlowSteps: typeof slowSteps = [];
  /** The slowest part of each autosave taken in the warm-up. */
  const warmUpSaveParts: number[] = [];
  /**
   * Every garbage collection on this thread, which hosts the sim, and the
   * pump each slow step ran in, so the report says which slow steps a
   * collection paused (issue 166). The page's collections run in its own
   * worker and pause no step.
   */
  const collections: { start: number; ms: number; kind: string }[] = [];
  const GC_KINDS: Record<number, string> = {
    [constants.NODE_PERFORMANCE_GC_MAJOR]: "major",
    [constants.NODE_PERFORMANCE_GC_MINOR]: "minor",
    [constants.NODE_PERFORMANCE_GC_INCREMENTAL]: "incremental",
    [constants.NODE_PERFORMANCE_GC_WEAKCB]: "weak callbacks",
  };
  const takeCollections = (list: { getEntries(): readonly { startTime: number; duration: number; detail?: unknown }[] }) => {
    for (const e of list.getEntries()) {
      const kind = (e.detail as { kind?: number } | undefined)?.kind ?? 0;
      collections.push({ start: e.startTime, ms: e.duration, kind: GC_KINDS[kind] ?? "other" });
    }
  };
  const gcObserver = new PerformanceObserver(takeCollections);
  gcObserver.observe({ entryTypes: ["gc"] });
  const slowPumps: { tick: number; growerMs: number; start: number; end: number; step?: (typeof slowSteps)[number] }[] = [];
  /** The grower's time in each step it ran in. */
  const growerMs: number[] = [];
  /**
   * Sampled with the heap: buildings standing, and the room behind the top
   * bar's population (M3-15, the homes counter of M2-18 before it), which
   * the mirror keeps from the deltas, beside the room counted afresh from
   * the mirror's rows.
   */
  const buildingsOverTime: { tick: number; buildings: number; room: number }[] = [];
  let roomMismatches = 0;

  const stepMs = new Float64Array(TICKS);
  let steps = 0;
  /** Steps that applied no road command, by whether they walked a slice of zoning cells. */
  const settleMs: number[] = [];
  const idleMs: number[] = [];
  /** The steps on the assignment's start and land ticks, of those counted above (#569). */
  const assignmentStartMs: number[] = [];
  const assignmentLandMs: number[] = [];
  const heap: { tick: number; mb: number }[] = [];
  /** Per autosave, the time of each part: the copy, then each step of writing it. */
  const snapshotParts: number[][] = [];
  let snapshotBytes = 0;
  let pagesStored = 0;
  let lastSnapshotAt = 0;
  let lastNoOpTick = -1;
  const heapStart = heapUsed();
  const wallStart = performance.now();

  let turnTick = -1;
  let turns = 0;
  const hourStart = startTick + WARM_UP_TICKS;
  while (host.tick < hourStart + TICKS) {
    const tick = host.tick;
    if (tick !== turnTick) {
      turnTick = tick;
      turns = 0;
      if ((tick - startTick) % PROGRESS_EVERY === 0) {
        progress(`tick ${tick - startTick} of ${WARM_UP_TICKS + TICKS}${tick < hourStart ? " (warm-up)" : ""}, jobs in flight ${host.jobsInFlight}, waiting for a job ${host.waitingForJob}`);
      }
    } else if (++turns === STUCK_TURNS) {
      progress(
        `stuck: ${STUCK_TURNS} turns on tick ${tick - startTick}; waiting for a job ${host.waitingForJob}, jobs running ${host.jobsRunning}, ` +
          `finishing ${host.finishingJobs}, job worker ${jobs.workerStatus}, failed ${jobs.failed ?? "no"}`,
      );
    }
    if (tick % NOOP_EVERY === 0 && tick !== lastNoOpTick) {
      command("NoOp", { note: `soak ${tick}` });
      lastNoOpTick = tick;
    }
    if (tick % ROAD_EVERY === ROAD_EVERY / 2 && tick !== lastRoadTick) {
      lastRoadTick = tick;
      const road = await roadCommand(roadSlot++);
      if (road) {
        const stats = byCommand[road[0]];
        if (stats && tick >= hourStart) stats.sent++;
        waitingRoad = { type: road[0], logBefore: host.fullLog.length };
        command(road[0], road[1]);
      }
    }
    if (tick % ZONE_EVERY === ZONE_OFFSET && tick !== lastZoneTick) {
      lastZoneTick = tick;
      const zoning = await zoneCommand(zoneSlot++);
      if (zoning) {
        const stats = byCommand[zoning[0]];
        if (stats && tick >= hourStart) stats.sent++;
        waitingRoad = { type: zoning[0], logBefore: host.fullLog.length };
        // As a player of its own: Undo takes back its sender's newest change, and a
        // ZoneCells leaves one, so on the road cycle's player the Undo would take back zoning.
        command(zoning[0], zoning[1], ZONING_PLAYER);
      }
    }
    if (tick % JOB_EVERY === JOB_OFFSET && tick !== lastJobTick) {
      lastJobTick = tick;
      command("RunTestJob", { elements: JOB_ELEMENTS });
    }
    // A save that finished the jobs holds the steps until the task after it,
    // so that comes first: the loop has to yield a whole task for the host's
    // timer to let go. Checked after `waitingForJob`, a step that waited for
    // a job output which then came in kept `waitingForJob` set, since only
    // the next step clears it; `waitForJob` returned at once, the loop went
    // round on microtasks alone, the timer never ran, and the soak spun on
    // one tick until the job limit (#509).
    if (host.finishingJobs) await new Promise((r) => setTimeout(r, 0));
    else if (host.waitingForJob) await waitForJob();
    offset += PUMP_INTERVAL_MS;
    const before = received.length;
    pumpStart = performance.now();
    paced = false;
    host.pump();
    const pumpEnd = performance.now();
    // Each delta reports the timings of the last step it covers. Sum them to
    // get that step's time. At 4x a pump of 10 ms runs zero or one step.
    for (let i = before; i < received.length; i++) {
      const message = received[i];
      if (message?.type !== "delta" || message.steps === 0) continue;
      // The step took the city from the tick before `host.tick`. A command
      // is sent and applied on one tick, so it is the warm-up's or the hour's
      // on both counts.
      if (host.tick <= hourStart) {
        let total = 0;
        for (const timing of message.timings) total += timing.ms;
        warmUpMs.push(total);
        if (total > stepLimitMs) {
          const bySystem: Record<string, number> = {};
          for (const timing of message.timings) bySystem[timing.system] = ms((bySystem[timing.system] ?? 0) + timing.ms);
          const slow = { tick: host.tick, command: waitingRoad?.type ?? null, ms: bySystem };
          warmUpSlowSteps.push(slow);
          slowPumps.push({ tick: host.tick, growerMs: 0, start: pumpStart, end: pumpEnd, step: slow });
        }
        waitingRoad = null;
        continue;
      }
      let total = 0;
      let grower = 0;
      for (const timing of message.timings) {
        total += timing.ms;
        if (timing.system === GROWER_SYSTEM) {
          growerMs.push(timing.ms);
          grower += timing.ms;
        }
      }
      if (steps < stepMs.length) stepMs[steps++] = total;
      // The first step after a road command was sent applies it, or drops
      // it when an earlier command that tick made it invalid.
      let applied = false;
      const waitingType = waitingRoad?.type;
      if (waitingRoad) {
        const stats = byCommand[waitingRoad.type];
        applied = host.fullLog.slice(waitingRoad.logBefore).some((e) => e.type === waitingRoad?.type);
        if (stats && applied) {
          stats.applied++;
          stats.ms.push(total);
        }
        waitingRoad = null;
      }
      if (total > stepLimitMs) {
        const bySystem: Record<string, number> = {};
        for (const timing of message.timings) bySystem[timing.system] = ms((bySystem[timing.system] ?? 0) + timing.ms);
        slowSteps.push({ tick: host.tick, command: applied ? (waitingType ?? null) : null, ms: bySystem });
      }
      if (total > stepLimitMs || grower > GROWER_SLOW_MS) {
        const slow = total > stepLimitMs ? slowSteps.at(-1) : undefined;
        slowPumps.push({ tick: host.tick, growerMs: grower, start: pumpStart, end: pumpEnd, ...(slow ? { step: slow } : {}) });
      }
      if (!applied) {
        const settling = message.timings.some((t) => t.system === CELLS_SYSTEM && t.ms > SETTLE_MIN_MS);
        (settling ? settleMs : idleMs).push(total);
        if (message.steps === 1 && host.tick % DAY === AFTER_START) assignmentStartMs.push(total);
        if (message.steps === 1 && host.tick % DAY === AFTER_LAND) assignmentLandMs.push(total);
      }
    }
    received.length = 0;
    takeAssignments();
    if (offset - lastSnapshotAt >= AUTOSAVE_INTERVAL_MS && autosave === null) {
      lastSnapshotAt = offset;
      // What an autosave does: the live part of the log only, from a copy
      // taken now. A job output still in the worker goes into the copy when
      // it arrives, and the sim steps on meanwhile (issue #628).
      const t0 = workerMs();
      const save = host.startSave(pagesStored);
      const pending: Autosave = { save, capture: workerMs() - t0, tick: host.tick, ready: false, error: null };
      void save.outputs.then(
        (waited) => {
          if (waited > 0) saveJobWaits.push(waited);
          pending.ready = true;
        },
        (error: unknown) => {
          pending.error = String(error);
          pending.ready = true;
        },
      );
      autosave = pending;
    }
    if (autosave?.ready) writeAutosave(autosave);
    if (host.tick % SAMPLE_EVERY === 0 && heap.at(-1)?.tick !== host.tick) {
      heap.push({ tick: host.tick, mb: mb(memoryUsage().heapUsed) });
      const budget = scale.state.budget;
      money.lowest = Math.min(money.lowest, budget.treasury);
      if (monthKey(host.tick) !== moneyMonth) {
        moneyMonth = monthKey(host.tick);
        const l = budget.lastMonth;
        const at = (line: keyof typeof LEDGER): number => l[LEDGER[line]] ?? 0;
        money.closes++;
        money.tax += TAX_LINES.reduce((n, line) => n + at(line), 0);
        money.charges += CHARGE_LINES.reduce((n, line) => n + at(line), 0);
        money.construction += at("construction");
        money.compensation += at("compensation");
        money.upkeep += at("roadUpkeep") + at("buildingUpkeep");
        money.otherSpending += at("otherSpending");
        money.repayments += at("loanRepayments") + at("interest");
        if (at("loanRepayments") + at("interest") > 0) money.repaidCloses++;
      }
      const sample = await ask<{ room: number; counted: number; buildings: number } | null>({ q: "room" });
      if (sample) {
        if (sample.room !== sample.counted) roomMismatches++;
        buildingsOverTime.push({ tick: host.tick, buildings: sample.buildings, room: sample.room });
      }
    }
  }
  const wallMs = performance.now() - wallStart - waitedMs;
  progress("the hour is done; finishing jobs, then the replay");
  if (autosave) {
    const last = autosave;
    // The handlers set on `outputs` when it was taken run first, and record a failure for the write to throw.
    await last.save.outputs.catch(() => undefined);
    writeAutosave(last);
  }
  await finishJobs();
  takeCollections({ getEntries: () => gcObserver.takeRecords() });
  gcObserver.disconnect();
  /** The collections that ran during a pump, as "major 7.1 ms": the step's, or the delta's sent after it in the same pump. */
  const pausedBy = (p: { start: number; end: number }): string[] =>
    collections.filter((c) => c.start < p.end && c.start + c.ms > p.start).map((c) => `${c.kind} ${ms(c.ms)} ms`);
  for (const p of slowPumps) if (p.step) p.step.gc = pausedBy(p);
  const fileStart = performance.now();
  const fileBytes = host.snapshotBytes().byteLength;
  const fileMs = performance.now() - fileStart;
  const heapEnd = heapUsed();

  // The live city and a replay of the hour's log onto the city as it began must agree.
  const live = deserialize(host.snapshotBytes());
  // The replay's jobs run in a job worker of their own as it steps, as the live hour's do: inline, the hour's assignments would take minutes of it (#478).
  const replayStart = performance.now();
  const replayJobs = startSyncJobThread(jobFile, REPLAY_HELPERS);
  const replayed = replayFrom(deserialize(startBytes).state, host.fullLog.slice(startLogLength), host.tick, replayJobs.runner);
  await replayJobs.stop();
  const pageHashes = await ask<{ roads: string; cells: string; buildings: string; room: number | null } | null>({ q: "hashes" });
  progress(`replayed in ${((performance.now() - replayStart) / 1000).toFixed(1)} s with ${REPLAY_HELPERS} helpers; stopping the threads`);
  await page.stop();
  await jobThread.stop();
  progress("threads stopped");

  const sorted = stepMs.slice(0, steps).sort();
  const over = sorted.filter((t) => t > stepLimitMs).length;
  const ascending = (times: readonly number[]) => Float64Array.from(times).sort();
  const overOf = (times: ArrayLike<number>) => Array.from(times).filter((t) => t > stepLimitMs).length;
  const commandSteps = Object.fromEntries(
    Object.entries(byCommand).map(([type, c]) => {
      const times = ascending(c.ms);
      return [
        type,
        {
          sent: c.sent,
          applied: c.applied,
          meanMs: ms(times.reduce((a, b) => a + b, 0) / Math.max(times.length, 1)),
          p50Ms: ms(quantile(times, 0.5)),
          maxMs: ms(times.at(-1) ?? 0),
          overBudget: overOf(times),
        },
      ];
    }),
  );
  const settleSorted = ascending(settleMs);
  const idleSorted = ascending(idleMs);
  const snapshotTotals = snapshotParts.map((parts) => parts.reduce((a, b) => a + b, 0)).sort((x, y) => x - y);
  /** The slowest run of each part, the copy first. */
  const partMax = (snapshotParts[0] ?? []).map((_, i) => Math.max(...snapshotParts.map((parts) => parts[i] ?? 0)));
  const slowestPart = Math.max(0, ...partMax);
  /** Each autosave's slowest part, in order of size. */
  const saveSlowest = ascending(snapshotParts.map((parts) => Math.max(0, ...parts)));
  /** Each source: how many of its steps passed its figure's time, against how many may. Its row goes to the CI table. */
  const check = (figure: string, name: string, times: Float64Array): BudgetCheck => {
    const limit = (budgetFigure(figure).overMs ?? 0) * (runnerSpeed?.scale ?? 1);
    const overBudget = Array.from(times).filter((t) => t > limit).length;
    const row = judgeBudget(figure, name, overBudget);
    recordBudgetRow(row);
    return { figure, name, steps: times.length, overBudget, allowed: row.budget, medianMs: quantile(times, 0.5), maxMs: times.at(-1) ?? 0, pass: row.pass, mode: row.mode };
  };
  const checks: BudgetCheck[] = [
    ...Object.entries(byCommand).map(([type, c]) => check("soak.command-steps", `${type} steps`, ascending(c.ms))),
    check("soak.settle-steps", "zoning cell settle steps", settleSorted),
    check("soak.idle-steps", "idle steps", idleSorted),
    check("soak.autosave-parts", "autosaves' slowest parts", saveSlowest),
  ];
  // A save written in parts from a copy is the save written at once.
  // A save written in parts into the kept buffers is the save written at once.
  const lastSave = host.startSave(0);
  const savePartsMatch = Buffer.from(finishSave(lastSave)).equals(Buffer.from(host.saveBytes(0).bytes));
  lastSave.release();
  /** The pops' year counts over the hour: the year that ended in it, if one did, and the one running. */
  const people = (() => {
    const t = live.state.stats;
    const counts = Object.fromEntries(YEAR_COUNTS.map((k) => [k, (t.year[k] ?? 0) + (t.lastYear[k] ?? 0)])) as Record<(typeof YEAR_COUNTS)[number], number>;
    return {
      start: startPeople,
      end: { population: t.totals["population"] ?? 0, pops: t.totals["pops"] ?? 0, buildings: buildingCount(live.state.buildings) },
      workersEmployed: t.totals["workersEmployed"] ?? 0,
      workersUnemployed: t.totals["workersUnemployed"] ?? 0,
      ...counts,
    };
  })();
  money.end = live.state.budget.treasury;
  money.lowest = Math.min(money.lowest, money.end);
  const report = {
    seed: live.state.seed,
    money,
    people,
    startSegments: scale.counts.segments,
    endSegments: (() => {
      let n = 0;
      for (const f of live.state.roads.segFlags) if ((f & SEG_ALIVE) !== 0) n++;
      return n;
    })(),
    roadCommands: commandSteps,
    // The test background job (M5-11): how many started and landed, the job worker's time on each, and every wait for one.
    backgroundJobs: (() => {
      const landed = live.state.jobs.next - live.state.jobs.flight.length;
      const waits = ascending(jobWaits);
      return {
        started: live.state.jobs.next,
        landed,
        landWaits: waits.length,
        landWaitMaxMs: ms(waits.at(-1) ?? 0),
        landWaitTotalMs: ms(jobWaits.reduce((a, b) => a + b, 0)),
        saveWaits: saveJobWaits.length,
        saveWaitMaxMs: ms(Math.max(0, ...saveJobWaits)),
        lastReports: jobs.reports(),
      };
    })(),
    // The daily assignment (#478): every job's worker time against the time a live game at the soak's speed gives it.
    assignment: (() => {
      const work = ascending(assignments.map((a) => a.workMs));
      return {
        landed: assignments.length,
        inWorker: assignments.filter((a) => a.where === "worker").length,
        windowMs: assignments[0]?.windowMs ?? 0,
        workMeanMs: ms(work.reduce((a, b) => a + b, 0) / Math.max(work.length, 1)),
        workP50Ms: ms(quantile(work, 0.5)),
        workMaxMs: ms(work.at(-1) ?? 0),
        lateAtSpeed: assignments.filter((a) => a.workMs > a.windowMs).length,
      };
    })(),
    speed: SPEED,
    gameMinutes: GAME_MS / 60_000,
    ticks: host.tick,
    stepsTimed: steps,
    realMinutesAtSpeed: GAME_MS / SPEED / 60_000,
    // The warm-up and the hour, less the waits for job outputs.
    wallSeconds: Math.round(wallMs / 100) / 10,
    logEntries: host.fullLog.length,
    // How fast this runner did a fixed piece of work, and the step limit that gave (#1014).
    runnerSpeed,
    stepMs: {
      mean: ms(sorted.reduce((a, b) => a + b, 0) / Math.max(steps, 1)),
      p50: ms(quantile(sorted, 0.5)),
      p99: ms(quantile(sorted, 0.99)),
      max: ms(sorted[sorted.length - 1] ?? 0),
      budget: BUDGET_MS,
      // The budget on this runner, widened by its speed (#1014).
      limit: ms(stepLimitMs),
      // Every step over the budget, whatever the cause. Not checked: see checks.
      overBudget: over,
    },
    grower: (() => {
      const times = ascending(growerMs);
      const most = buildingsOverTime.reduce((a, b) => Math.max(a, b.buildings), 0);
      return {
        steps: times.length,
        p50Ms: ms(quantile(times, 0.5)),
        p99Ms: ms(quantile(times, 0.99)),
        maxMs: ms(times.at(-1) ?? 0),
        buildingsAtEnd: buildingCount(live.state.buildings),
        mostBuildings: most,
        roomAtEnd: pageHashes?.room ?? null,
        mostRoom: buildingsOverTime.reduce((a, b) => Math.max(a, b.room), 0),
        roomMismatches,
        // Each grower step over GROWER_SLOW_MS and the collections that ran in its pump.
        slowSteps: slowPumps.filter((p) => p.growerMs > GROWER_SLOW_MS).map((p) => ({ tick: p.tick, ms: ms(p.growerMs), gc: pausedBy(p) })),
        // One sample every ten game minutes, for the shape of the growth.
        buildingsOverTime: buildingsOverTime.filter((_, i) => i % 10 === 0),
      };
    })(),
    settleSteps: { count: settleSorted.length, p50: ms(quantile(settleSorted, 0.5)), p95: ms(quantile(settleSorted, 0.95)), max: ms(settleSorted.at(-1) ?? 0), overBudget: overOf(settleSorted) },
    idleSteps: { count: idleSorted.length, p99: ms(quantile(idleSorted, 0.99)), max: ms(idleSorted.at(-1) ?? 0), overBudget: overOf(idleSorted) },
    // The steps on the assignment's start and land ticks that applied no command, among the two above (#569).
    assignmentSteps: (() => {
      const of = (times: number[]) => {
        const sorted = ascending(times);
        return { count: sorted.length, p50: ms(quantile(sorted, 0.5)), p95: ms(quantile(sorted, 0.95)), max: ms(sorted.at(-1) ?? 0), overBudget: overOf(sorted) };
      };
      return { helpers: JOB_HELPERS, start: of(assignmentStartMs), land: of(assignmentLandMs) };
    })(),
    slowSteps,
    // The steps before the hour (`WARM_UP_TICKS`, #545): reported, and held to nothing. `command` is the one sent for the step, applied or not.
    warmUp: (() => {
      const times = ascending(warmUpMs);
      return { ticks: WARM_UP_TICKS, steps: times.length, p50Ms: ms(quantile(times, 0.5)), maxMs: ms(times.at(-1) ?? 0), overBudget: overOf(times), saveSlowestPartMs: warmUpSaveParts.map(ms), slowSteps: warmUpSlowSteps };
    })(),
    // Collections on the thread that hosts the sim. A major one pauses whichever step is running.
    gc: (() => {
      const majors = collections.filter((c) => c.kind === "major").map((c) => c.ms).sort((x, y) => x - y);
      return { minor: collections.filter((c) => c.kind === "minor").length, major: majors.length, other: collections.length - majors.length - collections.filter((c) => c.kind === "minor").length, majorMedianMs: ms(quantile(Float64Array.from(majors), 0.5)), majorMaxMs: ms(majors.at(-1) ?? 0) };
    })(),
    checks: checks.map((c) => ({ ...c, medianMs: ms(c.medianMs), maxMs: ms(c.maxMs) })),
    snapshot: {
      count: snapshotParts.length,
      bytes: snapshotBytes,
      // One autosave: the copy and every part of writing it, added up.
      medianMs: ms(snapshotTotals[Math.floor(snapshotTotals.length / 2)] ?? 0),
      maxMs: ms(snapshotTotals.at(-1) ?? 0),
      // The longest the sim waits on a save: the slowest single part.
      partMaxMs: partMax.map(ms),
      slowestPartMs: ms(slowestPart),
      medianSlowestPartMs: ms(quantile(saveSlowest, 0.5)),
      budget: BUDGET_MS,
      limit: ms(stepLimitMs),
      // A city file still carries the whole log. Written on download only.
      cityFileBytes: fileBytes,
      cityFileMs: ms(fileMs),
    },
    heapMb: {
      start: mb(heapStart),
      end: mb(heapEnd),
      peakSampled: Math.max(...heap.map((h) => h.mb)),
      gcBeforeReading: typeof (globalThis as { gc?: unknown }).gc === "function",
    },
    stateHash: hashState(live.state),
  };
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`soak report (also in ${REPORT}):\n${JSON.stringify(report, null, 2)}`);
  writeSummary(checks, over, steps, report.warmUp);
  return {
    hashes: {
      replay: hashState(replayed),
      // A command still waiting for the cells to settle (M2 review, #147) is
      // in the live queue and not yet in the log, so the queue is left out.
      live: hashState({ ...live.state, pending: [] }),
      tick: host.tick,
      endTick: hourStart + TICKS,
      logEntries: host.fullLog.length,
      page: pageHashes,
      roads: hashState(live.state.roads),
      cells: hashState(live.state.cells),
      buildings: hashState(live.state.buildings),
      savePartsMatch,
      roomMismatches,
      room: countRoom(live.state.buildings),
    },
    budgets: {
      checks,
      autosaves: snapshotParts.length,
      settleSteps: settleSorted.length,
      applied: Object.fromEntries(Object.entries(byCommand).map(([type, c]) => [type, c.applied])),
      grown: report.grower.mostBuildings - startPeople.buildings,
    },
    money,
    people,
    jobs: { started: live.state.jobs.next, landed: live.state.jobs.next - live.state.jobs.flight.length },
    assignments,
  };
}

describe("soak: one hour of game time at 4x", () => {
  let run: SoakRun;
  // The limit of vitest.soak.config.ts (#478, #918).
  beforeAll(async () => {
    run = await soakHour();
  }, 1_950_000);

  test("the replay and the page agree with the live city", () => {
    const h = run.hashes;
    expect(h.replay, "the replay of the full log from the seed").toBe(h.live);
    expect(h.tick).toBe(h.endTick);
    expect(h.logEntries).toBeGreaterThan(LOG_LIVE_LIMIT);
    // The page kept up with every road, cell and building change.
    expect(h.page?.roads, "the page's roads").toBe(h.roads);
    expect(h.page?.cells, "the page's cells").toBe(h.cells);
    expect(h.page?.buildings, "the page's buildings").toBe(h.buildings);
    // A save written in parts into the kept buffers is the save written at once.
    expect(h.savePartsMatch, "a save in parts, against one at once").toBe(true);
    // The room behind the top bar's population, kept from the deltas, never strayed from a count from scratch, and ends on the live city's.
    expect(h.roomMismatches, "samples where the room counter strayed").toBe(0);
    expect(h.page?.room, "the page's room").toBe(h.room);
  });

  test("the test job runs in its worker thread and lands all hour", () => {
    // One every two game days of the hour's 360: the replay above landed each inline on the same tick.
    expect(run.jobs.started, "test jobs started").toBeGreaterThan(15);
    expect(run.jobs.landed, "test jobs landed").toBeGreaterThanOrEqual(run.jobs.started - 1);
  });

  test("the assignment lands every game day from its worker", () => {
    // One a game day of the hour's 360, the work in the job worker. The soak
    // steps far faster than a live game, so a step on a land tick often
    // waits for it here. At 4x a job has the 2.475 s between its start and
    // land ticks, and the report gives each job's worker time against that
    // (`assignment.lateAtSpeed`); `pnpm bench` holds the speed (#478).
    expect(run.assignments.length, "assignment jobs landed").toBeGreaterThan(350);
    expect(run.assignments.every((a) => a.where === "worker"), "every assignment ran in the job worker").toBe(true);
  });

  test("pops arrive, work, leave and turn over all hour", () => {
    const p = run.people;
    expect(p.start.population, "residents as the hour began").toBeGreaterThan(190_000);
    expect(p.arrivals, "people who arrived").toBeGreaterThan(0);
    expect(p.departures, "people who left").toBeGreaterThan(0);
    expect(p.births, "births").toBeGreaterThan(0);
    expect(p.deaths, "deaths").toBeGreaterThan(0);
    expect(p.workersEmployed, "workers in a job at the end").toBeGreaterThan(0);
  });

  test("money moves all hour, and the city never reaches its overdraft", () => {
    const m = run.money;
    expect(m.closes, "months that closed in the hour").toBeGreaterThan(10);
    expect(m.tax, "tax").toBeGreaterThan(0);
    expect(m.charges, "development charges").toBeGreaterThan(0);
    expect(m.construction, "roads paid for").toBeGreaterThan(0);
    expect(m.compensation, "compensation for the buildings cleared").toBeGreaterThan(0);
    expect(m.upkeep, "upkeep").toBeGreaterThan(0);
    expect(m.otherSpending, "the other city spending").toBeGreaterThan(0);
    expect(m.repayments, "the loan's repayments").toBeGreaterThan(0);
    // Every close charged the loan, but perhaps the first, which closes the month it was taken in.
    expect(m.repaidCloses, "closes that charged the loan").toBeGreaterThanOrEqual(m.closes - 1);
    // Above zero at every sample, once a game minute, and by far more than any one command of the soak costs.
    expect(m.lowest, "the lowest treasury sampled").toBeGreaterThan(0);
    expect(m.lowest).toBeGreaterThan(-ECONOMY.overdraft);
  });

  test(`every source inside the ${BUDGET_MS} ms tick budget`, () => {
    const b = run.budgets;
    // Enough of each source ran for its count over the budget to mean
    // something. These are the same every run, so they carry no `[budget]`
    // mark and a miss is not run again.
    expect(b.autosaves, "autosaves taken").toBeGreaterThan(20);
    expect(b.settleSteps, "steps that walked a slice of zoning cells").toBeGreaterThan(20);
    for (const [type, applied] of Object.entries(b.applied)) expect(applied, `${type} applied`).toBeGreaterThan(20);
    // On the empty scale city the grower built a town of about 2,800
    // buildings over the hour. On the city of 200,000 (M3-20) the homes
    // stand part empty from the start, at 1.1 times the room, and empty
    // as people come and go, so the grower holds new homes back while
    // homes are still filling (`unfilledHomesAllowed`, #331) and adds few: one
    // run grew 147 past the start while the clearing took about 1,500 (15
    // while it took about 15,000, before #326). Since the count scales
    // with the city (#426) it lets 20 homes fill at once from the start,
    // and the hour ends on about 470,000 people in about 34,000 buildings,
    // 4,900 past the start, so the grower is busy all hour. Its retries of
    // cells where no lot fits were the slow part (#426). The grower is
    // also timed at full size in scale-cities.bench.ts. #324 tracks a soak
    // that keeps the grower busy on a full city.
    expect(b.grown, "buildings standing past the start at some sample").toBeGreaterThan(0);
    // The tick budget is an exit number. A part of an autosave runs in the
    // worker between two steps, so it holds up the next one and gets the
    // same budget as a step (issue #83).
    const failed = b.checks.filter((c) => !c.pass && c.mode === "blocks");
    expect(
      failed.map((c) => `${c.name}: ${c.overBudget} of ${c.steps} over, ${c.allowed} allowed, max ${ms(c.maxMs)} ms`),
      `[budget] sources that passed the ${BUDGET_MS} ms tick budget (${ms(stepLimitMs)} ms on this runner) more often than a runner's pauses explain`,
    ).toEqual([]);
  });
});
