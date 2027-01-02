import { beforeAll, describe, expect, it } from "vitest";
import { PERIODS, TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, assignmentInput, prepareAssignment, runAssignment, type AssignmentInput } from "../src/traffic/assign";
import { MODES, MODE_BUS, MODE_CYCLING, MODE_DRIVING, MODE_WALKING, MODE_SERIES, modeSample } from "../src/traffic/modes";
import { zoneWalking } from "../src/traffic/routes";
import { CAR_UNITS } from "../src/traffic/trips";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { applyStatsDelta, createStats, encodeStatsDelta, historyOf, takeSample } from "../src/stats/stats";
import { parseToSimMessage, prepareDerived, PROTOCOL_VERSION, type SimState } from "../src/index";
import { generate } from "./scale-cities";

// M6-07: what a landing keeps of the split. Each traffic zone's trips a day
// by mode, the history's share of each mode, and the question that lists a
// zone's trips on foot, which load no road.

let state: SimState;
/** The input of the job that landed. */
let input: AssignmentInput;

beforeAll(() => {
  ({ state } = generate(50_000));
  prepareDerived(state);
  state.jobs = { ...state.jobs, flight: [] };
  input = assignmentInput(state, PERIODS.map((_, p) => p));
  const out = runAssignment(input);
  state.tick += 1;
  applyAssignment(state, out);
}, 600_000);

describe("a landing's trips by mode (M6-07)", () => {
  it("keeps each zone's trips a day out of it by mode, driving, walking, the bus and the bike, as the trip table has them", () => {
    const M = MODES.length;
    const figures = state.traffic.modeTrips;
    expect(figures.length).toBe(TRAFFIC_ZONES * M);
    const byMode = new Float64Array(M);
    for (let i = 0; i < figures.length; i++) byMode[i % M] = (byMode[i % M] ?? 0) + (figures[i] ?? 0);
    // The same people the job's trip table sends: cars times people per car, walkers, riders and cyclists (M6-11).
    const { table } = prepareAssignment(input);
    const bus = table.bus;
    if (!bus) return expect.fail("the city's network takes no one");
    const sum = (a: Uint32Array) => a.reduce((x, y) => x + y, 0);
    const per = TRAFFIC_BALANCE.trips.peoplePerCar.values;
    expect(byMode[MODE_DRIVING]).toBeCloseTo(sum(table.commute.cars) * per.commute + sum(table.shopping.cars) * per.shopping, 0);
    expect(byMode[MODE_WALKING]).toBe(sum(table.walking.commute.cars) + sum(table.walking.shopping.cars));
    expect(byMode[MODE_WALKING]).toBeGreaterThan(0);
    expect(byMode[MODE_BUS]).toBe(sum(bus.commute.cars) + sum(bus.shopping.cars));
    expect(byMode[MODE_BUS]).toBeGreaterThan(0);
    const bike = table.cycling;
    if (!bike) return expect.fail("no one rides a bike");
    expect(byMode[MODE_CYCLING]).toBe(sum(bike.commute.cars) + sum(bike.shopping.cars));
    expect(byMode[MODE_CYCLING]).toBeGreaterThan(0);
  });

  it("gives the history each mode's share of the city's trips, in whole thousandths", () => {
    const sample = modeSample(state.traffic.modeTrips);
    expect(Object.keys(sample)).toEqual([...MODE_SERIES]);
    for (const share of Object.values(sample)) expect(Number.isInteger(share)).toBe(true);
    const total = sample.drivingShare + sample.walkingShare + sample.busShare + sample.cyclingShare;
    expect(total).toBeGreaterThanOrEqual(999);
    expect(total).toBeLessThanOrEqual(1001);
    expect(sample.cyclingShare).toBeGreaterThan(0);
    expect(sample.busShare).toBeGreaterThan(0);
    expect(sample.walkingShare).toBeGreaterThan(100);
    expect(modeSample(new Float64Array(0))).toEqual({ drivingShare: 0, busShare: 0, cyclingShare: 0, walkingShare: 0 });
  });

  it("writes the shares into the history with each month's sample, and a client's copy gets them in the delta", () => {
    const stats = createStats();
    takeSample(stats);
    takeSample(stats, undefined, undefined, modeSample(state.traffic.modeTrips));
    expect(historyOf(stats, "walkingShare")).toEqual([0, modeSample(state.traffic.modeTrips).walkingShare]);
    const copy = createStats();
    expect(applyStatsDelta(copy, encodeStatsDelta(stats, 0))).not.toBeTypeOf("string");
    expect(copy.modes).toEqual(stats.modes);
    const bad = { ...encodeStatsDelta(stats, 0), modeSamples: Int32Array.of(2000, 0, 0, 0, 0, 0, 0, 0) };
    expect(applyStatsDelta(createStats(), bad)).toMatch(/mode samples/);
  });
});

describe("a zone's trips on foot (M6-07)", () => {
  it("lists them by the zone each goes to, adding up to the zone's walking figure", () => {
    const M = MODES.length;
    let zone = -1;
    for (let z = 0; z < TRAFFIC_ZONES && zone < 0; z++) if ((state.traffic.modeTrips[z * M + MODE_WALKING] ?? 0) > 0) zone = z;
    expect(zone).toBeGreaterThanOrEqual(0);
    const answer = zoneWalking(state, zone);
    if (!answer.ok) throw new Error(answer.reason);
    expect(answer.zone).toBe(zone);
    for (let i = 1; i < answer.destination.length; i++) expect(answer.destination[i]).toBeGreaterThan(answer.destination[i - 1] ?? -1);
    const people = [...answer.commute, ...answer.shopping].reduce((a, b) => a + b, 0);
    expect(people * CAR_UNITS).toBeCloseTo(state.traffic.modeTrips[zone * M + MODE_WALKING] ?? 0, 3);
  });

  it("refuses what is not a traffic zone, and the protocol carries the question", () => {
    for (const zone of [-1, TRAFFIC_ZONES, 0.5, Number.NaN]) expect(zoneWalking(state, zone)).toEqual({ ok: false, reason: "the zone is not a traffic zone" });
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askZoneWalking", id: 3, zone: 12 })).toEqual({ v: PROTOCOL_VERSION, type: "askZoneWalking", id: 3, zone: 12 });
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askZoneWalking", id: 3 })).toMatch(/traffic zone/);
  });
});
