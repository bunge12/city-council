// The assignment job (M5-13, #478) on the scale city of 500,000 residents,
// with its highway and interchanges. Run with `pnpm bench`, kept out of
// `pnpm test`. Vitest does the timing; nothing here reads the clock
// (CLAUDE.md rule 3).
//
// Two parts are timed, each held to a budget in budgets.json. The copy of
// the job's input runs in the step on its start tick, so it counts against
// the tick. The job's work runs in a worker between its start and land
// ticks, and must finish there on the Low reference class, or the step
// waits for it (CLAUDE.md rule 5). Each job routes one period, so the work
// is timed a period at a time in turn, on a city whose volumes and times
// two rounds of jobs have already congested, and the mean held. The parts
// of the job by period, as issue #478 asks for them, are in its pull request.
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
import { isRoadSegment, type TrafficState } from "../src/traffic/traffic";
import { applyAssignment, applyAssignmentPart, assignmentInput, blendPeriod, passOf, prepareAssignment, runAssignment, type AssignmentInput, type AssignmentOutput } from "../src/traffic/assign";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { collect, hold } from "./budget";
import { generate } from "./scale-cities";

const RESIDENTS = 500_000;
const round = (v: number): number => Math.round(v * 1000) / 1000;
const P = PERIODS.length;
/** Segments one road command touches in the timing after it: a BuildRoad across three streets splits each and adds the pieces between. */
const TOUCHED = 12;

test("the assignment job on the scale city of 500,000 residents", async ({ bench, annotate }) => {
  const { state } = generate(RESIDENTS);
  // What a host keeps current, so the copy pays only for itself.
  prepareDerived(state);
  // Two rounds of jobs landed in the city, one a period, so the routes run on congested times.
  state.jobs = { ...state.jobs, flight: [] };
  // The traffic after each round's morning peak landed: a landing writes into the arrays it finds, so each is copied.
  const mornings: TrafficState[] = [];
  const morningOutputs: AssignmentOutput[] = [];
  for (let round = 0; round < 2; round++) {
    for (let p = 0; p < P; p++) {
      const output = runAssignment(assignmentInput(state, p));
      state.tick += 1;
      applyAssignment(state, output);
      if (p === 0) {
        mornings.push({ ...state.traffic, volume: state.traffic.volume.slice() });
        morningOutputs.push(output);
      }
    }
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
  // The input of each period's job, timed in turn.
  const inputs: AssignmentInput[] = PERIODS.map((_, p) => assignmentInput(state, p));
  let next = 0;
  const cases: [string, string, () => void][] = [
    ["assignment.input", "copying the assignment job's input out of state, in the step", () => void assignmentInput(state)],
    [
      "assignment.job",
      "the assignment job's work, one period, the four in turn",
      () => {
        runAssignment(inputs[next] as AssignmentInput);
        next = (next + 1) % P;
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
    const work = prepareAssignment(inputs[p] as AssignmentInput);
    const routed = passOf(work);
    blendPeriod(work, routed.cars, routed.freight);
    let loaded = 0;
    for (const v of routed.cars) if (v > 0) loaded++;
    return { period, segmentsLoaded: loaded };
  });
  let inputBytes = 0;
  for (const a of Object.values(inputs[0] as AssignmentInput)) inputBytes += a.byteLength;
  const report = { residents: RESIDENTS, inputBytes, segments: state.roads.segFlags.length, nodes: state.roads.nodeFlags.length, parts, meanMs, maxMs };
  await annotate(JSON.stringify(report, null, 2), "M5-14 assignment");
  console.log(JSON.stringify(report, null, 2));
  expect(parts.every((part) => part.segmentsLoaded > 0)).toBe(true);
  for (const [key, name] of cases) hold(key, name, { mean: meanMs[name] ?? Infinity });
}, 900_000);
