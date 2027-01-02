// M6-10 (#1064): a full line. A line has a capacity, the buses that pass a
// stop in a period times the riders each carries. A line asked to carry more
// than that waits longer on the next pass, at every boarding, so some of its
// riders go back to their cars; the riders are blended as a road's cars are,
// so a line near its capacity settles, and one given more buses has room for
// them at once.
//
// The towns are the commute town with stops down its avenue (bus-town.ts):
// at density 3 the avenue is jammed and a line of a few buses is many times
// over its capacity; at density 1 the avenue is quiet and a line takes a few
// hundred riders, so a test makes the buses small to fill it.

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { type SimState } from "../src/index";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, assignmentInput, runAssignment } from "../src/traffic/assign";
import { tripZonesOf } from "../src/traffic/trips";
import { busNetworkOf } from "../src/transit/bus-trips";
import { checkLineCrowds, crowdFactor, lineCrowding, lineExtraWait, lineLoad } from "../src/transit/crowding";
import { lineWait } from "../src/transit/line-paths";
import { cloneState } from "../src/state";
import { avenueMorning, busTown, days, line, send, type Town } from "./bus-town";

const BUS = TRAFFIC_BALANCE.modes.bus;
const SEATS = BUS.capacity.value;

let jammed: Town;
let sparse: Town;

beforeAll(() => {
  jammed = busTown(3);
  sparse = busTown(1);
}, 600_000);

afterEach(() => {
  BUS.capacity.value = SEATS;
});

/** Each line's riders a day, in whole thousandths. */
const riders = (state: SimState): number[] => Array.from(state.linePaths.riders);

describe("a full line (M6-10)", () => {
  it("fills a line with too few buses: its riders fall on the next passes, and the road beside it gets its cars back", () => {
    // The same line with room for everyone: buses no one can fill.
    const roomy = cloneState(jammed.state);
    BUS.capacity.value = 1_000_000;
    line(roomy, jammed.stops, 4);
    days(roomy, 6);
    expect(lineExtraWait(roomy, 0)).toBe(0);
    BUS.capacity.value = SEATS;

    const full = cloneState(jammed.state);
    line(full, jammed.stops, 4);
    // The first job to see the line starts the next game day.
    days(full, 2);
    // The first landing finds the line many times over what four buses carry, and gives it an extra wait.
    const first = full.linePaths.riders[0] ?? 0;
    expect(first).toBeGreaterThan(0);
    expect(lineCrowding(full, 0)).toBeGreaterThan(2);
    expect(lineExtraWait(full, 0)).toBeGreaterThan(lineWait(full, 0) ?? Infinity);
    days(full, 5);
    // The passes after it take far fewer riders, and the avenue carries more cars than beside the roomy line.
    expect(full.linePaths.riders[0] ?? 0).toBeLessThan(0.7 * first);
    expect(full.linePaths.riders[0] ?? 0).toBeLessThan(0.7 * (roomy.linePaths.riders[0] ?? 0));
    expect(lineExtraWait(full, 0)).toBeGreaterThan(0);
    expect(avenueMorning(full)).toBeGreaterThan(1.2 * avenueMorning(roomy));
  });

  it("gives a line at 90% of its capacity no extra wait: it takes the riders a roomy line does", () => {
    // The seats below were set at the $1 fare that stood in before M6-12, so the town keeps it.
    const roomy = cloneState(sparse.state);
    send(roomy, "SetFare", { cents: 100 });
    line(roomy, sparse.stops, 1);
    // Buses so small the line runs at about nine tenths of what they carry.
    const near = cloneState(sparse.state);
    send(near, "SetFare", { cents: 100 });
    line(near, sparse.stops, 1);
    for (let day = 0; day < 12; day++) {
      days(roomy, 1);
      BUS.capacity.value = 6;
      days(near, 1);
      BUS.capacity.value = SEATS;
      expect(riders(near), `day ${day}`).toEqual(riders(roomy));
      expect(lineExtraWait(near, 0), `day ${day}`).toBe(0);
      expect(lineCrowding(near, 0), `day ${day}`).toBeLessThanOrEqual(0.92);
    }
    expect(lineCrowding(near, 0)).toBeGreaterThan(0.85);
  });

  it("holds a line near its capacity within a tenth of its riders from one day to the next after the first ten, in a town left alone for thirty days", () => {
    const state = cloneState(sparse.state);
    // The seats below were set at the $1 fare that stood in before M6-12, so the town keeps it.
    send(state, "SetFare", { cents: 100 });
    BUS.capacity.value = 5;
    line(state, sparse.stops, 1);
    const daily: number[] = [];
    for (let day = 0; day < 30; day++) {
      days(state, 1);
      daily.push(state.linePaths.riders[0] ?? 0);
    }
    // It is full: a little over its capacity, waiting a little more for it.
    expect(lineCrowding(state, 0)).toBeGreaterThan(1);
    expect(lineCrowding(state, 0)).toBeLessThan(1.1);
    expect(lineExtraWait(state, 0)).toBeGreaterThan(0);
    for (let day = 11; day < 30; day++) {
      const was = daily[day - 1] ?? 0;
      const now = daily[day] ?? 0;
      expect(was, `day ${day}`).toBeGreaterThan(0);
      expect(Math.abs(now - was), `day ${day}`).toBeLessThanOrEqual(0.1 * was);
    }
  });

  it("clears a full line's extra wait within a few landings of adding buses, and its riders come back", () => {
    const state = cloneState(jammed.state);
    line(state, jammed.stops, 4);
    // Past the first few landings, which swing as the riders leave and come back.
    days(state, 7);
    expect(lineExtraWait(state, 0)).toBeGreaterThan(0);
    const fullRiders = state.linePaths.riders[0] ?? 0;
    send(state, "SetLineBuses", { line: 0, buses: 40 });
    days(state, 2);
    expect(lineExtraWait(state, 0)).toBe(0);
    expect(lineCrowding(state, 0)).toBeLessThan(1);
    expect(state.linePaths.riders[0] ?? 0).toBeGreaterThan(1.5 * fullRiders);
    // As many as the same line takes where it was never full: forty buses' shorter wait alone does not bring them back.
    const roomy = cloneState(jammed.state);
    BUS.capacity.value = 1_000_000;
    line(roomy, jammed.stops, 4);
    days(roomy, 7);
    send(roomy, "SetLineBuses", { line: 0, buses: 40 });
    days(roomy, 2);
    BUS.capacity.value = SEATS;
    expect(Math.abs((state.linePaths.riders[0] ?? 0) - (roomy.linePaths.riders[0] ?? 0))).toBeLessThan(0.05 * (roomy.linePaths.riders[0] ?? 0));
  });

  it("reads a line's load against its capacity as the landing left it, and follows a change of buses at once", () => {
    const state = cloneState(jammed.state);
    expect(lineLoad(state, 0)).toBeNull();
    line(state, jammed.stops, 4);
    expect(lineLoad(state, 0)).toBeNull();
    days(state, 2);
    const landed = lineLoad(state, 0);
    if (!landed) return expect.fail("no load after a landing");
    expect(landed.crowding).toBe(lineCrowding(state, 0));
    expect(landed.extraWait).toBe(lineExtraWait(state, 0));
    expect(landed.load / landed.capacity).toBeCloseTo(landed.crowding, 3);
    // Ten times the buses: the same riders, ten times the room, before any landing. State keeps what the landing gave.
    send(state, "SetLineBuses", { line: 0, buses: 40 });
    const more = lineLoad(state, 0);
    expect(more?.load).toBe(landed.load);
    expect(more?.capacity).toBeGreaterThan(9.8 * landed.capacity);
    expect(more?.crowding).toBeLessThan(landed.crowding / 9.8);
    expect(lineExtraWait(state, 0)).toBe(landed.extraWait);
  });

  it("adds the extra wait at every boarding of the full line, the first and a change", () => {
    const state = cloneState(jammed.state);
    line(state, jammed.stops, 4);
    days(state, 2);
    const extra = lineExtraWait(state, 0);
    expect(extra).toBeGreaterThan(0);
    const input = assignmentInput(state);
    expect(Array.from(input.lineExtraWait)).toEqual([extra]);
    const zones = tripZonesOf(input);
    const crowded = busNetworkOf(input, state.linePaths, zones);
    const plain = busNetworkOf({ ...input, lineExtraWait: new Float64Array(1) }, state.linePaths, zones);
    if (!crowded || !plain) return expect.fail("no bus network");
    const weight = TRAFFIC_BALANCE.modes.perceivedWeight.values.waiting;
    expect((crowded.halfWait[0] ?? 0) - (plain.halfWait[0] ?? 0)).toBeCloseTo(weight * extra, 9);
    expect((crowded.fullWait[0] ?? 0) - (plain.fullWait[0] ?? 0)).toBeCloseTo(weight * extra, 9);
  });

  it("keeps the crowding of a line whose stops changed while the job ran, counts its passes again from its new stops, and drops a deleted line's", () => {
    const state = cloneState(jammed.state);
    line(state, jammed.stops, 4);
    days(state, 5);
    expect(state.lineCrowds.age[0]).toBeGreaterThanOrEqual(3);
    const before = { crowding: lineCrowding(state, 0), extra: lineExtraWait(state, 0) };
    expect(before.extra).toBeGreaterThan(0);
    const input = assignmentInput(state);
    send(state, "SetLineStops", { line: 0, stops: jammed.stops.slice(0, -1) });
    applyAssignment(state, runAssignment(input));
    expect({ crowding: lineCrowding(state, 0), extra: lineExtraWait(state, 0) }).toEqual(before);
    // The next landing routes the new stops: their riders are blended at the starting share, as a new line's are.
    const age = state.lineCrowds.age[0] ?? 0;
    for (let day = 0; day < 3 && state.linePaths.stopCount[0] !== jammed.stops.length - 1; day++) days(state, 1);
    expect(state.linePaths.stopCount[0]).toBe(jammed.stops.length - 1);
    expect(state.lineCrowds.age[0]).toBe(1);
    expect(age).toBeGreaterThan(1);
    send(state, "DeleteLine", { line: 0 });
    days(state, 1);
    expect(state.lineCrowds.made.length).toBe(0);
    expect(lineExtraWait(state, 0)).toBe(0);
    expect(checkLineCrowds(state.lineCrowds)).toBeNull();
  });

  it("waits no more at or under capacity, and more the fuller the line, by the curve in traffic.json", () => {
    const { loads, factors } = BUS.crowding;
    expect(crowdFactor(0)).toBe(0);
    expect(crowdFactor(0.9)).toBe(0);
    expect(crowdFactor(1)).toBe(0);
    for (let i = 0; i < loads.length; i++) expect(crowdFactor(loads[i] ?? 0)).toBeCloseTo(factors[i] ?? 0, 12);
    expect(crowdFactor(((loads[0] ?? 0) + (loads[1] ?? 0)) / 2)).toBeCloseTo(((factors[0] ?? 0) + (factors[1] ?? 0)) / 2, 12);
    expect(crowdFactor(1000)).toBe(factors.at(-1));
  });

  it("refuses crowding whose figures are not whole or whose arrays differ in length", () => {
    const state = cloneState(sparse.state);
    line(state, sparse.stops, 1);
    days(state, 2);
    const crowds = state.lineCrowds;
    expect(crowds.made.length).toBe(1);
    expect(checkLineCrowds(crowds)).toBeNull();
    expect(checkLineCrowds({ ...crowds, extraWait: Float64Array.of(0.5) })).toMatch(/whole numbers/);
    expect(checkLineCrowds({ ...crowds, load: Float64Array.of(-1) })).toMatch(/whole numbers/);
    expect(checkLineCrowds({ ...crowds, age: new Uint8Array(2) })).toMatch(/differ in length/);
    expect(checkLineCrowds({ ...crowds, made: Float64Array.of(-1) })).toMatch(/holds no figures but has some|ends with a line/);
  });
});
