// The assignment job (M5-13, #478) on the scale city of 500,000 residents,
// with its highway and interchanges. Run with `pnpm bench`, kept out of
// `pnpm test`. Vitest does the timing; nothing here reads the clock
// (CLAUDE.md rule 3).
//
// Two parts are timed, each held to a budget in budgets.json. The copy of
// the job's input runs in the step on its start tick, so it counts against
// the tick. The job's work runs in workers between its start and land
// ticks, and must finish there on the Low reference class, or the step
// waits for it (CLAUDE.md rule 5). A job routes its game day's periods
// (#569): the two peaks every day, midday and night on alternate days. The
// worker that took it builds the trip table once and routes its share of
// the periods while helpers route the rest. The Low class's four cores and
// eight threads get three helpers (`jobHelperCount` in the client), so each
// of a day's three periods has a worker. What must fit the window is the
// longest of the paths through the job: the worker that took it builds the
// table, copies each helper's share and routes its own period; each helper
// starts once its share is copied, rebuilds what it reads from the share
// and routes its period, and the worker then puts its answer in and
// finishes. Each path is timed on its own, a day of each kind in turn, on a
// city whose volumes and times two rounds of jobs have already congested,
// and the longest mean is held. A machine with four threads, as the
// development container and CI's runners, gets one helper and routes two
// periods on the worker that took the job: the soak holds that case to the
// window. Another case times the whole day's job on one thread, as Node, a
// replay and the first server run it inline, for the report only.
//
// A third part is what land value pays when a morning peak's job lands
// (M5-17): bringing road noise and congestion up to date with the new
// volumes, on the first read of a land value after it, in the step. It is
// timed between the volumes of two morning landings in turn.
//
// A fourth is what it pays after a road command (#583): the command stamps
// the segments it touched, which empties them until the next landing, and
// the first read of a land value after it brings those up to date. It is
// timed between stamps with and without a handful of touched segments, as a
// road across three streets leaves them, in turn.
//
// A fifth is one part of a morning peak's landing (#592): the step's apply of
// one of its `landTicks` parts and the road noise's catch-up on that part's
// segments, which is what each of the landing's ticks pays. It is timed as
// a whole landing, its parts in turn, the two mornings' outputs in turn so
// every part moves figures, and the mean of a part held.

import { expect, test } from "vitest";
import { prepareDerived } from "../src/index";
import { PERIODS } from "../src/traffic/balance";
import { landGrids } from "../src/buildings/where";
import { catchUpStopValue, createStopValue, servedStops } from "../src/landvalue/bus-stops";
import { isRoadSegment, type TrafficState } from "../src/traffic/traffic";
import { ASSIGNMENT_JOB, applyAssignment, applyAssignmentPart, assignmentInput, assignmentPeriods, blendPeriod, passOf, prepareAssignment, runAssignment, type AssignmentInput, type AssignmentOutput } from "../src/traffic/assign";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { dealParts, type JobParts } from "../src/jobs/jobs";
import TIME from "../balance/time.json" with { type: "json" };
import { collect, hold } from "./budget";
import { generate } from "./scale-cities";

const RESIDENTS = 500_000;
const round = (v: number): number => Math.round(v * 1000) / 1000;
/** Segments one road command touches in the timing after it: a BuildRoad across three streets splits each and adds the pieces between. */
const TOUCHED = 12;
/** The workers the job's periods are dealt to on the Low class: the job worker and the three helpers `jobHelperCount` in the client gives its eight threads. */
const WORKERS = 4;
const WORK_PARTS = ASSIGNMENT_JOB.parts as JobParts;

test("the assignment job on the scale city of 500,000 residents", async ({ bench, annotate }) => {
  const { state } = generate(RESIDENTS);
  // What a host keeps current, so the copy pays only for itself.
  prepareDerived(state);
  // Two rounds of jobs landed in the city, every period routed, so the routes run on congested times.
  state.jobs = { ...state.jobs, flight: [] };
  // The traffic after each round's morning peak landed: a landing writes into the arrays it finds, so each is copied.
  const mornings: TrafficState[] = [];
  const morningOutputs: AssignmentOutput[] = [];
  for (let round = 0; round < 2; round++) {
    // Every period, so each holds figures: a landing below writes all four, a morning peak among them.
    const output = runAssignment(assignmentInput(state, PERIODS.map((_, p) => p)));
    state.tick += 1;
    applyAssignment(state, output);
    mornings.push({ ...state.traffic, volume: state.traffic.volume.slice() });
    morningOutputs.push(output);
  }
  const landed = state.traffic;
  // Built once, as a host's load builds it, so the timing is a landing's catch-up alone.
  landGrids(state);
  let morning = 0;
  // A command's stamps: about as many segments as a BuildRoad across three of the city's streets touches.
  const stamped = state.traffic.stamp.slice();
  const roads: number[] = [];
  for (let seg = 0; seg < state.roads.segFlags.length; seg++) if (isRoadSegment(state.roads, seg)) roads.push(seg);
  for (let k = 0; k < TOUCHED; k++) stamped[roads[Math.floor((k * roads.length) / TOUCHED)] as number] = state.tick;
  const stamps = [landed.stamp, stamped];
  let command = 0;
  // The input of a job on each kind of game day, timed in turn.
  const day = Math.floor(state.tick / TIME.ticksPerDay) * TIME.ticksPerDay;
  const days: AssignmentInput[] = [assignmentInput(state, assignmentPeriods(day)), assignmentInput(state, assignmentPeriods(day + TIME.ticksPerDay))];
  let next = 0;
  /**
   * One path through the job as the Low class runs it, worker `w` of the
   * deal: 0 the worker that took it, which builds the table, copies every
   * helper's share and routes its own period; a helper's, the table, the
   * shares copied up to its own, the helper rebuilding what it reads from
   * the share and routing its period, and the worker putting its answer in.
   * The job finishes on each. Each path alternates the kinds of day.
   */
  const path = (w: number): (() => void) => {
    let day = 0;
    return () => {
      const work = WORK_PARTS.prepare(days[day] as AssignmentInput);
      const deal = dealParts(WORK_PARTS.count(work), WORKERS);
      if (w === 0) {
        for (let h = 1; h < deal.length; h++) if ((deal[h] ?? []).length > 0) WORK_PARTS.share(work, deal[h] ?? []);
        WORK_PARTS.runHere(work, deal[0] ?? []);
      } else {
        let shared = {};
        for (let h = 1; h <= w; h++) if ((deal[h] ?? []).length > 0) shared = WORK_PARTS.share(work, deal[h] ?? []);
        if ((deal[w] ?? []).length > 0) WORK_PARTS.takeShare(work, deal[w] ?? [], WORK_PARTS.runShare(shared));
      }
      WORK_PARTS.finish(work);
      day = 1 - day;
    };
  };
  // A day's three periods go to the worker and two helpers: the third has none.
  const paths = [0, 1, 2].map((w) => `assignment job path ${w}`);
  const cases: [string | null, string, () => void][] = [
    ["assignment.input", "copying the assignment job's input out of state, in the step", () => void assignmentInput(state)],
    [null, paths[0] as string, path(0)],
    [null, paths[1] as string, path(1)],
    [null, paths[2] as string, path(2)],
    [
      "assignment.jobInline",
      "the assignment job's work on one thread, as a server runs it inline, a game day's periods, each kind of day in turn",
      () => {
        runAssignment(days[next] as AssignmentInput);
        next = 1 - next;
      },
    ],
    [
      "landvalue.roadNoise",
      "bringing road noise and congestion up to date when a morning peak's assignment lands, in the step",
      () => {
        morning = 1 - morning;
        state.traffic = mornings[morning] as TrafficState;
        landGrids(state);
      },
    ],
    [
      "landvalue.roadNoiseCommand",
      "bringing road noise and congestion up to date after a road command, in the step",
      () => {
        if (state.traffic.volume !== landed.volume) {
          // From the landing case's mornings back to the landing: once, untimed in effect, before the warm-up ends.
          state.traffic = landed;
          landGrids(state);
        }
        command = 1 - command;
        state.traffic = { ...landed, stamp: stamps[command] as Float64Array };
        landGrids(state);
      },
    ],
  ];
  // A landing in parts, as the step lands it: a job in flight from its land tick to its last, a part a tick, and land value read after each.
  const PARTS = TRAFFIC_BALANCE.assignment.landTicks.value;
  const AFTER = TRAFFIC_BALANCE.assignment.landAfterTicks.value;
  let landings = 0;
  const landInParts = (): void => {
    if (state.traffic.volume !== landed.volume) {
      // Back to the landing's arrays from the cases before: once, before the warm-up ends.
      state.traffic = landed;
      landGrids(state);
    }
    const source = morningOutputs[landings % 2] as AssignmentOutput;
    const start = state.tick + 1;
    const output = { ...source, start: Float64Array.of(start) };
    const land = start + AFTER - PARTS + 1;
    state.jobs = { ...state.jobs, flight: [{ id: 1_000_000 + landings, kind: "assignment", start, land, output }] };
    landings++;
    for (let part = 0; part < PARTS; part++) {
      state.tick = land + part;
      applyAssignmentPart(state, output, part, PARTS);
      if (part === PARTS - 1) state.jobs = { ...state.jobs, flight: [] };
      state.tick = land + part + 1;
      landGrids(state);
    }
  };
  // Every served stop's points from nothing (M6-13): what a load pays, and the most a landing pays, when it changes many stops' service at once.
  let servedCount = 0;
  for (const s of servedStops(state.stops, state.linePaths)) servedCount += s;
  cases.push(["landvalue.stopValue", "the served bus stops' points built afresh, as a load or a landing that changes many stops' service does", () => void catchUpStopValue(createStopValue(), state)]);
  cases.push(["assignment.landPart", "one part of a morning peak's landing in the step, its apply and the road noise's catch-up, timed as the parts of a whole landing", landInParts]);
  const meanMs: Record<string, number> = {};
  const maxMs: Record<string, number> = {};
  for (const [key, name, run] of cases) {
    // A landing's case runs its parts at once: a part is its share.
    const share = key === "assignment.landPart" ? PARTS : 1;
    collect();
    const result = await bench(name, { writeResult: `bench-results/assignment-${name.replace(/[^a-z0-9]+/gi, "-")}.json`, async: false }, run).run({
      iterations: 12,
      time: 0,
      warmupIterations: 4,
      warmupTime: 0,
    });
    meanMs[name] = round(result.latency.mean / share);
    maxMs[name] = round(result.latency.max / share);
  }

  state.traffic = landed;
  // The parts, once each, for the report.
  const parts = PERIODS.map((period, p) => {
    const work = prepareAssignment(assignmentInput(state, [p]));
    const routed = passOf(work);
    blendPeriod(work, 0, routed.cars, routed.freight);
    let loaded = 0;
    for (const v of routed.cars) if (v > 0) loaded++;
    return { period, segmentsLoaded: loaded };
  });
  let inputBytes = 0;
  for (const a of Object.values(days[0] as AssignmentInput)) inputBytes += a.byteLength;
  const report = { residents: RESIDENTS, servedStops: servedCount, inputBytes, segments: state.roads.segFlags.length, nodes: state.roads.nodeFlags.length, parts, meanMs, maxMs };
  await annotate(JSON.stringify(report, null, 2), "M5-14 assignment");
  console.log(JSON.stringify(report, null, 2));
  expect(parts.every((part) => part.segmentsLoaded > 0)).toBe(true);
  expect(servedCount).toBeGreaterThan(100);
  for (const [key, name] of cases) if (key !== null) hold(key, name, { mean: meanMs[name] ?? Infinity });
  // The job lands when its longest path is done.
  hold("assignment.job", "the assignment job's work, its longest path as on the Low class, each kind of day in turn", { mean: Math.max(...paths.map((name) => meanMs[name] ?? Infinity)) });
}, 900_000);
