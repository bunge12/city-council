// M6-16 (#1070): the question a client asks for the cyclists to draw,
// `pairRides`, on the 50,000 scale city.

import { beforeAll, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, hashState, parseToSimMessage, prepareDerived, type SimState } from "../src/index";
import { applyAssignment, assignmentInput, prepareAssignment, runAssignment } from "../src/traffic/assign";
import { PERIODS } from "../src/traffic/balance";
import { RIDE_PAIRS_LIMIT, pairRides, type PairRides } from "../src/traffic/rides";
import { NO_PLACE, TRIP_HOME, TRIP_SHOPPING } from "../src/traffic/routes";
import { CAR_UNITS, tripZonesOf, tripsInput, type ClassTrips, type TripTable } from "../src/traffic/trips";
import { WALKS_LIMIT } from "../src/traffic/walks";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { generate } from "./scale-cities";

const P = PERIODS.length;
let state: SimState;
/** The trip table as the job would build it now, which the answers must add up to. */
let table: TripTable;
let zoneOf: Int32Array;
/** The landing's pairs with anyone riding, the busiest first. */
let busiest: [number, number][];

beforeAll(() => {
  ({ state } = generate(50_000));
  prepareDerived(state);
  state.jobs = { ...state.jobs, flight: [] };
  const out = runAssignment(assignmentInput(state, PERIODS.map((_, p) => p)));
  state.tick += 1;
  applyAssignment(state, out);
  table = prepareAssignment(assignmentInput(state, [0]), undefined, state.linePaths).table;
  zoneOf = tripZonesOf(tripsInput(state)).buildingZone;
  const { first, to, people } = state.bikeTrips;
  const all: { o: number; d: number; n: number }[] = [];
  for (let o = 0; o < TRAFFIC_ZONES; o++) for (let k = first[o] ?? 0; k < (first[o + 1] ?? 0); k++) all.push({ o, d: to[k] ?? 0, n: people[k] ?? 0 });
  busiest = all.sort((a, b) => b.n - a.n || a.o - b.o || a.d - b.d).map(({ o, d }) => [o, d]);
}, 600_000);

/** The table's people riding in `period` on `pairs`. */
function tablePeople(pairs: readonly (readonly [number, number])[], period: number): number {
  let sum = 0;
  const count = (t: ClassTrips | undefined): void => {
    if (!t) return;
    for (const [o, d] of pairs) for (let k = t.first[o] ?? 0; k < (t.first[o + 1] ?? 0); k++) if (t.to[k] === d) sum += t.cars[k * P + period] ?? 0;
  };
  count(table.cycling?.commute);
  count(table.cycling?.shopping);
  return sum / CAR_UNITS;
}

function ask(pairs: readonly [number, number][], period: number, count: number): PairRides {
  const answer = pairRides(state, pairs, period, count);
  if (!answer.ok) return expect.fail(answer.reason);
  return answer;
}

describe("the people riding on the pairs asked about (M6-16)", () => {
  it("counts the people the trip table has on bikes on them, in every period", () => {
    const pairs = busiest.slice(0, RIDE_PAIRS_LIMIT);
    expect(pairs.length).toBe(RIDE_PAIRS_LIMIT);
    for (let period = 0; period < P; period++) {
      const answer = ask(pairs, period, 1000);
      expect(answer.pop.length).toBe(1000);
      expect(answer.each * 1000).toBeCloseTo(answer.people, 6);
      // The table rounds each pair, period and band to whole thousandths and leaves out its least pairs.
      expect(Math.abs(answer.people / tablePeople(pairs, period) - 1), PERIODS[period]).toBeLessThan(0.03);
    }
  });

  it("picks live pops on the pairs listed, each between its own home and its workplace or a shop", () => {
    const pairs = busiest.slice(0, 60);
    const keys = new Set(pairs.map(([o, d]) => o * TRAFFIC_ZONES + d));
    const a = ask(pairs, 2, 600);
    const seen = new Set<number>();
    for (let k = 0; k < a.pop.length; k++) {
      const p = a.pop[k] ?? -1;
      expect(state.pops.flags[p]).not.toBe(0);
      expect(a.home[k]).toBe(state.pops.home[p]);
      expect(a.size[k]).toBe(state.pops.size[p]);
      const place = a.place[k] ?? NO_PLACE;
      expect(place).not.toBe(NO_PLACE);
      if (a.trip[k] !== TRIP_SHOPPING) expect(place).toBe(state.pops.work[p]);
      const [h, w] = [zoneOf[a.home[k] ?? 0] ?? 0, zoneOf[place] ?? 0];
      expect(keys.has(a.trip[k] === TRIP_HOME ? w * TRAFFIC_ZONES + h : h * TRAFFIC_ZONES + w)).toBe(true);
      seen.add(a.trip[k] ?? 0);
    }
    expect(seen.has(TRIP_SHOPPING)).toBe(true);
    expect(seen.size).toBeGreaterThan(1);
  });

  it("gives each pair its part of the picks, and counts one listed twice once", () => {
    const [busy, quiet] = [busiest[0] as [number, number], busiest[300] as [number, number]];
    const both = ask([busy, quiet], 2, 1000);
    const one = ask([busy], 2, 1000);
    expect(one.people + ask([quiet], 2, 1000).people).toBeCloseTo(both.people, 6);
    expect(one.people).toBeGreaterThan(both.people / 2);
    expect(ask([busy, busy], 2, 1000).people).toBeCloseTo(one.people, 6);
  });

  it("changes nothing, and gives the same answer twice", () => {
    const before = hashState(state);
    expect(ask(busiest.slice(0, 20), 1, 200)).toEqual(ask(busiest.slice(0, 20), 1, 200));
    expect(hashState(state)).toBe(before);
  });

  it("answers for no pairs, and for a pair no one is on, with no one", () => {
    const empty = Array.from({ length: TRAFFIC_ZONES }, (_, z) => z).find((z) => !zoneOf.includes(z)) ?? 0;
    for (const pairs of [[], [[empty, empty]]] as [number, number][][]) {
      const a = ask(pairs, 0, 10);
      expect(a.people).toBe(0);
      expect(a.pop.length).toBe(0);
    }
  });

  it("refuses a question it cannot answer, with why", () => {
    const refused = (pairs: unknown, period: unknown, count: unknown): void => {
      const a = pairRides(state, pairs as [number, number][], period as number, count as number);
      expect(a.ok, JSON.stringify([period, count])).toBe(false);
    };
    for (const pairs of [null, [1], [[1]], [[1, 2, 3]], [[-1, 2]], [[1, TRAFFIC_ZONES]], [[0.5, 1]], [["1", 2]], new Array(3), new Array(RIDE_PAIRS_LIMIT + 1).fill([1, 2])]) refused(pairs, 0, 10);
    for (const period of [-1, P, 0.5, null]) refused([[1, 2]], period, 10);
    for (const count of [0, WALKS_LIMIT + 1, 1.5, null]) refused([[1, 2]], 0, count);
    const ask = { v: PROTOCOL_VERSION, type: "askPairRides", id: 4, pairs: [[1, 2]], period: 0, count: 10 };
    expect(parseToSimMessage(ask)).toEqual(ask);
    for (const bad of [{ id: -1 }, { pairs: 3 }, { pairs: [1] }, { pairs: [["1", 2]] }, { period: "0" }, { count: undefined }]) expect(parseToSimMessage({ ...ask, ...bad })).toBeTypeOf("string");
  });
});
