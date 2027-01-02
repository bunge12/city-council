// M6-15 (#1069): the question a client asks for the people to draw on foot,
// `zoneWalks`, on the 50,000 scale city, which has a bus network.

import { beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { lotCentres } from "../src/buildings/where";
import { NONE } from "../src/roads/network";
import { PROTOCOL_VERSION, hashState, parseToSimMessage, prepareDerived, type SimState } from "../src/index";
import { applyAssignment, assignmentInput, prepareAssignment, runAssignment } from "../src/traffic/assign";
import { PERIODS } from "../src/traffic/balance";
import { NO_PLACE, TRIP_HOME, TRIP_SHOPPING } from "../src/traffic/routes";
import { CAR_UNITS, tripZonesOf, tripsInput, type ClassTrips, type TripTable } from "../src/traffic/trips";
import { WALKS_LIMIT, WALK_ZONES_LIMIT, zoneWalks, type ZoneWalks } from "../src/traffic/walks";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { generate } from "./scale-cities";

const P = PERIODS.length;
let state: SimState;
/** The trip table as the job would build it now, which the answers must add up to. */
let table: TripTable;
let zoneOf: Int32Array;
let lots: ReturnType<typeof lotCentres>;

beforeAll(() => {
  ({ state } = generate(50_000));
  prepareDerived(state);
  state.jobs = { ...state.jobs, flight: [] };
  const out = runAssignment(assignmentInput(state, PERIODS.map((_, p) => p)));
  state.tick += 1;
  applyAssignment(state, out);
  table = prepareAssignment(assignmentInput(state, [0]), undefined, state.linePaths).table;
  lots = lotCentres(state);
  zoneOf = tripZonesOf(tripsInput(state)).buildingZone;
}, 600_000);

/** The table's people in `period` on trips with an end in `zones`, on foot and by bus unless `ways` says which. */
function tablePeople(zones: readonly number[], period: number, ways: readonly (TripTable["walking"] | TripTable["bus"])[] = [table.walking, table.bus]): number {
  let sum = 0;
  const count = (t: ClassTrips | undefined): void => {
    if (!t) return;
    for (let o = 0; o < TRAFFIC_ZONES; o++) for (let k = t.first[o] ?? 0; k < (t.first[o + 1] ?? 0); k++) if (zones.includes(o) || zones.includes(t.to[k] ?? -1)) sum += t.cars[k * P + period] ?? 0;
  };
  for (const w of ways) {
    count(w?.commute);
    count(w?.shopping);
  }
  return sum / CAR_UNITS;
}

/** The zones with the most people on foot or by bus out of them, busiest first. */
function busiest(period: number): number[] {
  const out = Array.from({ length: TRAFFIC_ZONES }, (_, z) => ({ z, n: tablePeople([z], period) }));
  return out.filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.z - b.z).map((x) => x.z);
}

function ask(zones: readonly number[], period: number, count: number): ZoneWalks {
  const answer = zoneWalks(state, zones, period, count);
  if (!answer.ok) return expect.fail(answer.reason);
  return answer;
}

describe("the people on foot in the zones asked about (M6-15)", () => {
  it("counts the people the trip table has on foot in and out of them, and on average over the ticks those by bus too", () => {
    const zones = busiest(0).slice(0, 12);
    const tick = state.tick;
    for (let period = 0; period < P; period++) {
      const people = tablePeople(zones, period);
      const walking = tablePeople(zones, period, [table.walking]);
      const ticks = 12;
      let sum = 0;
      for (let k = 0; k < ticks; k++) {
        state.tick = tick + k * 37;
        const answer = ask(zones, period, 1000);
        expect(answer.pop.length).toBe(1000);
        expect(answer.each * 1000).toBeCloseTo(answer.people, 6);
        // Those on foot come from near, where every home zone is read; a pick more or less at each end.
        const onFoot = answer.board.filter((b) => b === NONE).length * answer.each;
        expect(Math.abs(onFoot / walking - 1), `${PERIODS[period]} on foot`).toBeLessThan(0.03);
        // The home zones further off are a sample, counted up to all of them.
        expect(Math.abs(answer.people / people - 1), PERIODS[period]).toBeLessThan(0.15);
        sum += answer.people / people / ticks;
      }
      expect(Math.abs(sum - 1), `${PERIODS[period]} on average`).toBeLessThan(0.02);
    }
    state.tick = tick;
  });

  it("picks trips with an end in them, each a live pop's own, more in a busy zone than in a quiet one", () => {
    const order = busiest(1);
    const [busy, quiet] = [order[0] ?? 0, order[Math.floor(order.length * 0.8)] ?? 0];
    const a = ask([busy, quiet], 1, 1000);
    const touching = { [busy]: 0, [quiet]: 0 };
    let byBus = 0;
    let shopping = 0;
    for (let k = 0; k < a.pop.length; k++) {
      const p = a.pop[k] ?? -1;
      expect(state.pops.flags[p]).not.toBe(0);
      expect(a.home[k]).toBe(state.pops.home[p]);
      expect(a.size[k]).toBe(state.pops.size[p]);
      const place = a.place[k] ?? NO_PLACE;
      if (a.trip[k] === TRIP_SHOPPING) shopping++;
      else expect(place).toBe(state.pops.work[p]);
      expect(place).not.toBe(NO_PLACE);
      const ends = [zoneOf[a.home[k] ?? 0], zoneOf[place]];
      expect(ends.includes(busy) || ends.includes(quiet)).toBe(true);
      for (const z of [busy, quiet]) if (ends.includes(z)) touching[z] = (touching[z] ?? 0) + 1;
      const [board, leave] = [a.board[k] ?? NONE, a.leave[k] ?? NONE];
      expect(board === NONE).toBe(leave === NONE);
      if (board !== NONE) byBus++;
    }
    expect(byBus).toBeGreaterThan(0);
    expect(shopping).toBeGreaterThan(0);
    // Each zone's part of the picks is its part of the people.
    for (const z of [busy, quiet]) expect(Math.abs((touching[z] ?? 0) / 1000 - tablePeople([z], 1) / a.people)).toBeLessThan(0.02);
    expect(touching[busy]).toBeGreaterThan(touching[quiet] ?? 0);
  });

  it("sends bus riders to a stop near where they start and from one near where they end", () => {
    const a = ask(busiest(0).slice(0, 12), 0, 1000);
    const { x, z } = state.stops;
    const at = (id: number) => ({ x: lots.x[id] ?? 0, z: lots.z[id] ?? 0 });
    let riders = 0;
    for (let k = 0; k < a.pop.length; k++) {
      const [board, leave] = [a.board[k] ?? NONE, a.leave[k] ?? NONE];
      if (board === NONE) continue;
      riders++;
      const goesHome = a.trip[k] === TRIP_HOME;
      const from = at((goesHome ? a.place[k] : a.home[k]) ?? 0);
      const to = at((goesHome ? a.home[k] : a.place[k]) ?? 0);
      // Within reach of the zone's centre, and a building up to half a zone's diagonal and its lot from that.
      expect(Math.hypot((x[board] ?? 0) - from.x, (z[board] ?? 0) - from.z)).toBeLessThan(700);
      expect(Math.hypot((x[leave] ?? 0) - to.x, (z[leave] ?? 0) - to.z)).toBeLessThan(700);
    }
    expect(riders).toBeGreaterThan(20);
  });

  it("sends no one to a stop taken away since the last landing", () => {
    const zones = busiest(0).slice(0, 12);
    const now = cloneState(state);
    const before = ask(zones, 0, 1000).board.filter((s) => s !== NONE);
    const gone = before[0] ?? expect.fail("no one goes by bus");
    // As RemoveStop leaves its row: free, at the corner of the map.
    now.stops.flags[gone] = 0;
    now.stops.x[gone] = 0;
    now.stops.z[gone] = 0;
    const answer = zoneWalks(now, zones, 0, 1000);
    if (!answer.ok) return expect.fail(answer.reason);
    const used = [...answer.board, ...answer.leave].filter((s) => s !== NONE);
    expect(used.length).toBeGreaterThan(0);
    expect(used).not.toContain(gone);
  });

  it("changes nothing, and gives the same answer twice", () => {
    const zones = busiest(2).slice(0, 4);
    const before = hashState(state);
    expect(ask(zones, 2, 200)).toEqual(ask(zones, 2, 200));
    expect(hashState(state)).toBe(before);
  });

  it("answers for no zones, and for a zone with no one, with no one", () => {
    const empty = Array.from({ length: TRAFFIC_ZONES }, (_, z) => z).find((z) => tablePeople([z], 0) === 0) ?? 0;
    for (const zones of [[], [empty]]) {
      const a = ask(zones, 0, 10);
      expect(a.people).toBe(0);
      expect(a.pop.length).toBe(0);
    }
  });

  it("refuses a question it cannot answer, with why", () => {
    const refused = (zones: unknown, period: unknown, count: unknown): void => {
      const a = zoneWalks(state, zones as number[], period as number, count as number);
      expect(a.ok, JSON.stringify([zones, period, count])).toBe(false);
    };
    for (const zones of [null, [-1], [TRAFFIC_ZONES], [0.5], ["1"], new Array(3), new Array(WALK_ZONES_LIMIT + 1).fill(1)]) refused(zones, 0, 10);
    for (const period of [-1, P, 0.5, null]) refused([1], period, 10);
    for (const count of [0, WALKS_LIMIT + 1, 1.5, null]) refused([1], 0, count);
    const ask = { v: PROTOCOL_VERSION, type: "askZoneWalks", id: 4, zones: [1, 2], period: 0, count: 10 };
    expect(parseToSimMessage(ask)).toEqual(ask);
    for (const bad of [{ id: -1 }, { zones: 3 }, { zones: ["1"] }, { period: "0" }, { count: undefined }]) expect(parseToSimMessage({ ...ask, ...bad })).toBeTypeOf("string");
  });
});
