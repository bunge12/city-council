// The trip table (M5-12) on the scale city of 500,000 residents. Run with
// `pnpm bench`, kept out of `pnpm test`. Vitest does the timing; nothing
// here reads the clock (CLAUDE.md rule 3).
//
// Two parts are timed. `tripsInput` copies what the trips read out of state
// in the step on the assignment job's start tick (#475, #477), so it counts
// against the tick. `tripsOf` builds the table from that copy in the job's
// work, off the step, so it counts against the job. The report gives the
// zone pairs with trips by class and the table's size, as the issue asks.

import { expect, test } from "vitest";
import { prepareDerived } from "../src/index";
import { PERIODS } from "../src/traffic/balance";
import { OUTSIDE_DESTINATION, TRIP_CLASSES, tripTableBytes, tripsInput, tripsOf, type TripTable } from "../src/traffic/trips";
import { collect, hold } from "./budget";
import { generate } from "./scale-cities";

const RESIDENTS = 500_000;
const round = (v: number): number => Math.round(v * 1000) / 1000;

test("the trip table on the scale city of 500,000 residents", async ({ bench, annotate }) => {
  const { state } = generate(RESIDENTS);
  // What a host keeps current, so the copy pays only for itself.
  prepareDerived(state);
  const input = tripsInput(state);
  let table: TripTable = tripsOf(input);

  const cases: [string, string, () => void][] = [
    ["traffic.tripsInput", "copying what the trips read out of state, in the step", () => void tripsInput(state)],
    ["traffic.trips", "building the trip table from the copy, in the job's work", () => void (table = tripsOf(input))],
  ];
  const meanMs: Record<string, number> = {};
  const maxMs: Record<string, number> = {};
  for (const [, name, fn] of cases) {
    collect();
    const result = await bench(name, { writeResult: `bench-results/trips-${name.replace(/[^a-z0-9]+/gi, "-")}.json`, async: false }, fn).run({
      iterations: 10,
      time: 0,
      warmupIterations: 2,
      warmupTime: 0,
    });
    meanMs[name] = round(result.latency.mean);
    maxMs[name] = round(result.latency.max);
  }

  const pairs: Record<string, number> = {};
  const cars: Record<string, number[]> = {};
  for (const c of TRIP_CLASSES) {
    pairs[c] = table[c].to.length;
    const sums = PERIODS.map(() => 0);
    for (let k = 0; k < table[c].to.length; k++) for (let p = 0; p < PERIODS.length; p++) sums[p] = (sums[p] ?? 0) + (table[c].cars[k * PERIODS.length + p] ?? 0) / 1000;
    cars[c] = sums.map((v) => Math.round(v));
  }
  // Exports to the outside connections, and imports from them, whose rows follow the zones' (M5.7-07).
  let freightOutsidePairs = 0;
  for (const d of table.freight.to) if (d >= OUTSIDE_DESTINATION) freightOutsidePairs++;
  const freightImportPairs = table.freight.to.length - (table.freight.first[OUTSIDE_DESTINATION] ?? 0);
  let inputBytes = 0;
  for (const a of Object.values(input)) inputBytes += a.byteLength;
  const report = {
    residents: RESIDENTS,
    pairs,
    freightOutsidePairs,
    freightImportPairs,
    carsByPeriod: { periods: PERIODS, ...cars },
    droppedCarsPerDay: [...table.droppedCars].map((v) => Math.round(v / 1000)),
    unservedCarsPerDay: [...table.unservedCars].map((v) => Math.round(v / 1000)),
    tableBytes: tripTableBytes(table),
    inputBytes,
    meanMs,
    maxMs,
  };
  await annotate(JSON.stringify(report, null, 2), "M5-12 trips");
  console.log(JSON.stringify(report, null, 2));
  for (const c of TRIP_CLASSES) expect(pairs[c], c).toBeGreaterThan(0);
  for (const [key, name] of cases) hold(key, name, { mean: meanMs[name] ?? Infinity });
}, 600_000);
