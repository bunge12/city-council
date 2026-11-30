// The background job numbers from `balance/jobs.json`, checked when the
// module loads (M5-11).

import balance from "../../balance/jobs.json" with { type: "json" };
import { isRecord, unknownKeys } from "../balance-fields";

/** One job kind's numbers. */
export interface JobKindBalance {
  /** Ticks from a job's start tick to the tick its output lands on: a whole number of at least 1. */
  landAfterTicks: number;
}

/** The test job's numbers: its land tick, and the most elements one `RunTestJob` may ask it to sum. */
export interface SumJobBalance extends JobKindBalance {
  maxElements: number;
}

export interface JobsBalance {
  sum: SumJobBalance;
}

const KIND_KEYS: Readonly<Record<keyof JobsBalance, readonly string[]>> = { sum: ["landAfterTicks", "maxElements"] };

/** Every problem with `value` as the contents of jobs.json, each naming its field. */
export function jobsBalanceProblems(value: unknown): string[] {
  if (!isRecord(value)) return ["jobs.json must be an object"];
  const errors = unknownKeys(value, Object.keys(KIND_KEYS), "jobs.json");
  for (const [kind, keys] of Object.entries(KIND_KEYS)) {
    const where = `jobs.json ${kind}`;
    const entry = value[kind];
    if (!isRecord(entry)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    errors.push(...unknownKeys(entry, keys, where));
    for (const key of keys) {
      const n = entry[key];
      if (!Number.isSafeInteger(n) || (n as number) < 1) errors.push(`${where}.${key} must be a whole number of at least 1`);
    }
  }
  return errors;
}

function load(value: unknown): JobsBalance {
  const errors = jobsBalanceProblems(value);
  if (errors.length > 0) throw new Error(`balance/jobs.json is invalid:\n${errors.join("\n")}`);
  return value as JobsBalance;
}

export const JOBS_BALANCE: JobsBalance = load(balance);
