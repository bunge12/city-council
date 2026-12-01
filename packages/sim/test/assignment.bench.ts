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

import { expect, test } from "vitest";
import { prepareDerived } from "../src/index";
import { PERIODS } from "../src/traffic/balance";
import { assignmentInput, blendPeriod, passOf, prepareAssignment, runAssignment, type AssignmentInput } from "../src/traffic/assign";
import { collect, hold } from "./budget";
import { generate } from "./scale-cities";

const RESIDENTS = 500_000;
const round = (v: number): number => Math.round(v * 1000) / 1000;
const P = PERIODS.length;

test("the assignment job on the scale city of 500,000 residents", async ({ bench, annotate }) => {
  const { state } = generate(RESIDENTS);
  // What a host keeps current, so the copy pays only for itself.
  prepareDerived(state);
  let input: AssignmentInput = assignmentInput(state);
  // Two rounds of jobs, each period's output fed to the next, so the routes run on congested times.
  for (let round = 0; round < 2; round++) {
    for (let p = 0; p < P; p++) {
      input.period = Float64Array.of(p);
      const output = runAssignment(input);
      input = { ...input, volume: output.volume, freight: output.freight, time: output.time, routed: output.routed };
    }
  }
  const congested = input;
  let next = 0;
  const cases: [string, string, () => void][] = [
    ["assignment.input", "copying the assignment job's input out of state, in the step", () => void assignmentInput(state)],
    [
      "assignment.job",
      "the assignment job's work, one period, the four in turn",
      () => {
        congested.period = Float64Array.of(next);
        next = (next + 1) % P;
        runAssignment(congested);
      },
    ],
  ];
  const meanMs: Record<string, number> = {};
  const maxMs: Record<string, number> = {};
  for (const [, name, fn] of cases) {
    collect();
    const result = await bench(name, { writeResult: `bench-results/assignment-${name.replace(/[^a-z0-9]+/gi, "-")}.json`, async: false }, fn).run({
      iterations: 12,
      time: 0,
      warmupIterations: 4,
      warmupTime: 0,
    });
    meanMs[name] = round(result.latency.mean);
    maxMs[name] = round(result.latency.max);
  }

  // The parts, once each, for the report.
  const work = prepareAssignment(congested);
  const parts = PERIODS.map((period, p) => {
    const routed = passOf(work, p);
    blendPeriod(work, p, routed.cars, routed.freight);
    let loaded = 0;
    for (const v of routed.cars) if (v > 0) loaded++;
    return { period, segmentsLoaded: loaded };
  });
  let inputBytes = 0;
  for (const a of Object.values(congested)) inputBytes += a.byteLength;
  const report = { residents: RESIDENTS, inputBytes, segments: congested.segFlags.length, nodes: congested.nodeFlags.length, parts, meanMs, maxMs };
  await annotate(JSON.stringify(report, null, 2), "M5-14 assignment");
  console.log(JSON.stringify(report, null, 2));
  expect(parts.every((part) => part.segmentsLoaded > 0)).toBe(true);
  for (const [key, name] of cases) hold(key, name, { mean: meanMs[name] ?? Infinity });
}, 900_000);
