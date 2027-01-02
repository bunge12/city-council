// The checks every scale city of M3-20 is held to, in a file of its own per
// size (scale-city-*.test.ts) so that Vitest generates them side by side.
// Timings are in the client's scale-cities.bench.ts, which may read a
// clock.

import { expect } from "vitest";
import {
  POPS_BALANCE,
  deserialize,
  generateScaleCity,
  hashState,
  recountTotals,
  createScaleState,
  replayFrom,
  serialize,
  type GeneratedScaleCity,
  type ScaleCityResidents,
} from "../src/index";
import { loadScaleCity } from "./scale-fixture";
import { isFactory, isPlant } from "../src/buildings/balance";
import { buildingJobs } from "../src/buildings/jobs";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { isLine } from "../src/transit/lines";

/** M3-20: "a population within 5 percent of its target". */
const WITHIN = 0.05;

/** Generates the scale city of `residents` on a fresh copy of the scale city. */
export const generate = (residents: ScaleCityResidents): GeneratedScaleCity => generateScaleCity(residents, loadScaleCity());

/** Holds a generated city to its target, its mix and a recount, as the issue asks. */
export function checkCity(city: GeneratedScaleCity, residents: ScaleCityResidents): void {
  const { state, totals } = city;
  const population = state.stats.totals["population"] ?? 0;
  expect(Math.abs(population - residents) / residents, `population ${population} against ${residents}`).toBeLessThan(WITHIN);
  expect(totals.population).toBe(population);
  // The running totals equal a count from the rows, on the city as
  // generated and on it loaded from its bytes, as a city file opens.
  expect(state.stats.totals).toEqual(recountTotals(state));
  const loaded = deserialize(serialize(state)).state;
  expect(loaded.stats.totals).toEqual(recountTotals(loaded));
  expect(hashState(loaded)).toBe(hashState(state));
  // About half a job a resident, and most of the people who work in one.
  const jobs = totals.jobs.commercial + totals.jobs.office + totals.jobs.industrial;
  expect(jobs / population).toBeGreaterThan(0.45);
  expect(jobs / population).toBeLessThan(0.55);
  const workers = totals.workersEmployed + totals.workersUnemployed;
  expect(totals.workersEmployed / workers).toBeGreaterThan(0.7);
  // Homes at every density, and no pop over its home's size cap.
  for (const room of totals.roomByDensity) expect(room).toBeGreaterThan(0);
  const p = state.pops;
  for (let id = 0; id < p.flags.length; id++) {
    if (!p.flags[id]) continue;
    const cap = POPS_BALANCE.popSizeCap[(state.buildings.density[p.home[id] ?? 0] ?? 1) - 1] ?? 0;
    if ((p.size[id] ?? 0) > cap) throw new Error(`pop ${id} holds ${p.size[id]}, over its home's cap of ${cap}`);
  }
  // Materials plants and factories both, the plants' jobs making within 5% of the raw materials the factories' jobs take (#948).
  const rates = TRAFFIC_BALANCE.chain.perJob.values;
  let made = 0;
  let taken = 0;
  for (let id = 0; id < state.buildings.flags.length; id++) {
    if (!state.buildings.flags[id]) continue;
    const type = state.buildings.type[id] ?? 0;
    if (isPlant(type)) made += buildingJobs(state.buildings, id) * rates.plantMakes;
    else if (isFactory(type)) taken += buildingJobs(state.buildings, id) * rates.factoryTakes;
  }
  expect(taken).toBeGreaterThan(0);
  expect(Math.abs(made - taken) / taken, `plants make ${made} a day, factories take ${taken}`).toBeLessThan(0.05);
  // A bus network along the avenues (M6-09): every line made, each with its buses.
  expect(city.totals.stops).toBeGreaterThan(300);
  expect(city.totals.lines).toBeGreaterThan(40);
  let lines = 0;
  for (let id = 0; id < state.lines.flags.length; id++) {
    if (!isLine(state.lines, id)) continue;
    lines++;
    expect(state.lines.buses[id]).toBe(6);
    expect(state.lines.count[id]).toBeGreaterThanOrEqual(2);
  }
  expect(lines).toBe(city.totals.lines);
  // Generated paused and unpaused again, so it runs once opened.
  expect(state.speed).toBe(1);
}

/**
 * The same seed gives the same city. With `withReplay`, the log also
 * replays to its roads and zoning: the buildings and pops are only in the
 * state.
 */
export function checkRepeatable(city: GeneratedScaleCity, residents: ScaleCityResidents, withReplay: boolean): void {
  const again = generate(residents);
  expect(hashState(again.state)).toBe(hashState(city.state));
  expect(again.totals).toEqual(city.totals);
  if (!withReplay) return;
  const replayed = replayFrom(createScaleState(), city.state.log, city.state.tick);
  expect(hashState(replayed.roads)).toBe(hashState(city.state.roads));
  expect(hashState(replayed.cells)).toBe(hashState(city.state.cells));
}
