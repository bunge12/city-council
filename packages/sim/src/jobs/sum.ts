// The test job (M5-11): a sum over a large array. It proves the job
// plumbing, a worker, a late worker, a save between start and land, before
// the assignment (M5-13) depends on it. `RunTestJob` asks for one; the next
// tick that advances starts it.
//
// Its input is a copy of every pop's workplace, the largest array a grown
// city has, and the number of elements to sum. The work walks that many
// elements round the copy and adds each into a 32-bit sum, so a test can
// make the worker take as long as it likes. Integer operations only (rule
// 6), the same in every engine and on every machine.

import type { SimState } from "../state";
import type { JobData, BackgroundJobKind } from "./jobs";

export const SUM_JOB: Omit<BackgroundJobKind, "landAfterTicks" | "landTicks"> = {
  due: (state) => state.jobs.sumAsked > 0 && !state.jobs.flight.some((job) => job.kind === "sum"),
  input: (state) => ({ values: state.pops.work.slice(), elements: Float64Array.of(state.jobs.sumAsked) }),
  started: (state) => void (state.jobs = { ...state.jobs, sumAsked: 0 }),
  run: (input) => ({ sum: Uint32Array.of(sumOf(input)) }),
  apply: (state: SimState, output: JobData) => {
    state.jobs = { ...state.jobs, sumResult: output["sum"]?.[0] ?? 0, sumLanded: state.tick };
  },
  checkOutput: (output) => {
    const sum = (output as Record<string, unknown> | null)?.["sum"];
    if (!(sum instanceof Uint32Array) || sum.length !== 1 || Object.keys(output as object).length !== 1) return "it is not one 32-bit sum";
    return null;
  },
};

/** The `elements` first elements of the values, round them again where there are fewer, summed mod 2^32. Each index itself where there are no values. */
function sumOf(input: JobData): number {
  const values = input["values"] ?? new Int32Array(0);
  const elements = input["elements"]?.[0] ?? 0;
  const n = values.length;
  let sum = 0;
  if (n === 0) {
    for (let i = 0; i < elements; i++) sum = (sum + i) >>> 0;
    return sum;
  }
  let at = 0;
  for (let i = 0; i < elements; i++) {
    sum = (sum + (values[at] ?? 0)) >>> 0;
    at = at + 1 === n ? 0 : at + 1;
  }
  return sum;
}
