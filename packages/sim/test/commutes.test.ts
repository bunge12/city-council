// M5-15 (#479): congested travel times, commutes and residential demand.
//
// The travel table is built on the congested graph from the morning peak's
// congested times, copied into state when a rebuild starts. A rebuild starts
// on a change of roads and when the morning peak's assignment lands while
// none is running. Each pop's commute is read from the table, the city's
// average is a running total, and the residential bar and satisfaction read
// it. Most of these run on the commute town (commute-town.ts): homes and
// workplaces 2 km apart, joined by one avenue.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { deserialize, hashState, serialize, step, type SimState } from "../src/index";
import { applyAssignment, assignmentRoutes, junctionDelays, landingBasis, type AssignmentOutput } from "../src/traffic/assign";
import { factorAt } from "../src/traffic/junction-load";
import { lastLandTick } from "../src/jobs/jobs";
import { FORWARD, MORNING_PEAK, TRAFFIC_DIRECTIONS, TRAFFIC_PERIODS, trafficHolds, trafficIndex, trafficWorstLoad } from "../src/traffic/traffic";
import { ROUTING_BALANCE } from "../src/roads/routing";
import { NO_ROUTE_SECONDS, TRAVEL_ZONES, congestedBasis, readableTravelTimes, travelRebuildSize, travelTimeTable, zoneTravelTime } from "../src/travel-times";
import { averageCommute, recountTotals } from "../src/stats/stats";
import { POP_ALIVE, NO_HOME, NO_WORK } from "../src/pops/pops";
import { homeStreetLoad, satisfactionTarget } from "../src/pops/satisfaction";
import { POPS_BALANCE } from "../src/pops/balance";
import { chunkAt } from "../src/zoning/cell-index";
import { isMonthStart } from "../src/calendar";
import { AVENUE_NORTH, AVENUE_SOUTH, BYPASS_NORTH, BYPASS_SOUTH, GATE, commuteTown, send } from "./commute-town";
import { roadTypeIndex } from "../src/roads/balance";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { assignmentOn } from "./assignment-switch";

const DAY = 100;
/** A zone among the homes and one among the workplaces. */
const HOMES = chunkAt(GATE.x, GATE.z + 200);
const WORK = chunkAt(AVENUE_SOUTH.x, AVENUE_SOUTH.z + 200);

let restore: () => void = () => undefined;
let town: SimState;
beforeAll(() => {
  restore = assignmentOn();
  town = commuteTown();
}, 300_000);
afterAll(() => restore());

/** Runs `body` with the travel rebuild settling `settles` nodes a tick, so a rebuild of the commute town takes many ticks. */
function withSettlesPerTick<T>(settles: number, body: () => T): T {
  const was = ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick;
  ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = settles;
  try {
    return body();
  } finally {
    ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = was;
  }
}

/** Settles a tick that make a rebuild of `state`'s roads take about `ticks` ticks of rows. */
function settlesFor(state: SimState, ticks: number): number {
  const { nodes, zones } = travelRebuildSize(state);
  return Math.max(1, Math.floor((nodes * zones) / ticks));
}

/** Steps to the tick the next job routing the morning peak lands its last part on: the next step lands the whole of it (#592). */
function toMorningLanding(state: SimState): void {
  for (let k = 0; k < 6 * DAY; k++) {
    const job = state.jobs.flight.find((j) => j.kind === "assignment" && assignmentRoutes(j.start, MORNING_PEAK));
    if (job && lastLandTick(job) === state.tick) return;
    step(state);
  }
  throw new Error("no morning assignment landed in six game days");
}

/**
 * Steps to the land tick of the next job routing the morning peak whose
 * congested times differ from the copy the table was built from, so that
 * landing it starts a rebuild: one whose times are the copy starts none.
 */
function toChangingMorningLanding(state: SimState): void {
  for (let k = 0; k < 6; k++) {
    toMorningLanding(state);
    const probe = cloneState(state);
    step(probe);
    if (probe.travelReadyAt > probe.tick) return;
    step(state);
  }
  throw new Error("no morning assignment changed the congested times in six landings");
}

/** The avenue's segment leaving the homes' grid: the town's only way to work until a bypass. */
function avenueSegment(state: SimState): number {
  const r = state.roads;
  const avenue = roadTypeIndex("avenue");
  const at = (node: number) => Math.abs((r.nodeX[node] ?? 0) - AVENUE_NORTH.x) < 1 && Math.abs((r.nodeZ[node] ?? 0) - AVENUE_NORTH.z) < 1;
  for (let seg = 0; seg < segmentIdLimit(r); seg++) if (isSegment(r, seg) && r.segType[seg] === avenue && (at(r.segA[seg] ?? 0) || at(r.segB[seg] ?? 0))) return seg;
  throw new Error("no avenue at the homes' grid");
}

/** The readable time from the homes to the workplaces, as job matching reads it. */
function readableTime(state: SimState): number {
  const readable = readableTravelTimes(state);
  if (!readable) throw new Error("no readable table");
  return readable.table[HOMES * TRAVEL_ZONES + WORK] ?? NO_ROUTE_SECONDS;
}

describe("the travel table on congested times (#479)", () => {
  it("starts a rebuild when the morning peak's assignment lands, and job matching reads congested times once it is ready", () => {
    const state = cloneState(town);
    withSettlesPerTick(settlesFor(state, 40), () => {
      // A first landing congests the avenue; the second is the one under test.
      toMorningLanding(state);
      step(state);
      while (state.tick < state.travelReadyAt) step(state);
      toMorningLanding(state);
      expect(state.tick).toBeGreaterThanOrEqual(state.travelReadyAt);
      const basis = state.travelBasis;
      const before = readableTime(state);
      step(state);
      // Landed, and a rebuild started on its times: the copy is new, and matching reads the last whole table meanwhile.
      expect(state.travelReadyAt).toBeGreaterThan(state.tick);
      expect(state.travelBasis).not.toBe(basis);
      expect(state.travelLast).not.toBeNull();
      expect(readableTime(state)).toBe(before);
      // The copy holds the morning's congested times each way (#568), with what the load adds to the junction each way enters (#953): the table adds the delay at no load itself.
      const avenue = avenueSegment(state);
      expect(trafficHolds(state.traffic, avenue)).toBe(true);
      const delay = junctionDelays(state.roads);
      for (let dir = 0; dir < TRAFFIC_DIRECTIONS; dir++) {
        const entered = (dir === 0 ? state.roads.segB[avenue] : state.roads.segA[avenue]) ?? 0;
        const loadAdds = (delay[entered] ?? 0) * (factorAt(state.traffic.junctionFactor, entered, TRAFFIC_PERIODS, MORNING_PEAK) - 1);
        expect(state.travelBasis?.[2 * avenue + dir]).toBe(Math.fround(Math.fround(state.traffic.time[trafficIndex(avenue, MORNING_PEAK, dir)] ?? 0) + loadAdds));
      }
      expect(trafficWorstLoad(state, avenue, MORNING_PEAK)).toBeGreaterThan(0.5);
      // Once it is ready, job matching reads the congested table: a slower drive than before the landing.
      while (state.tick < state.travelReadyAt) step(state);
      expect(readableTime(state)).toBeGreaterThan(before);
      expect(readableTime(state)).toBe(zoneTravelTime(state, HOMES, WORK));
      // The last whole table goes at the end of the ready tick's step.
      step(state);
      expect(state.travelLast).toBeNull();
    });
  }, 300_000);

  it("leaves a rebuild a change of roads started running when the morning peak's assignment lands", () => {
    const state = cloneState(town);
    withSettlesPerTick(settlesFor(state, 40), () => {
      toMorningLanding(state);
      const land = state.tick;
      const job = state.jobs.flight.find((j) => j.kind === "assignment" && lastLandTick(j) === land);
      expect(job).toBeDefined();
      // The same town again, with a street off the homes' grid applied in the step before the landing's.
      const early = cloneState(town);
      while (early.tick < land - 1) step(early);
      send(early, "BuildRoad", { from: { x: GATE.x - 288, z: GATE.z + 48 }, to: { x: GATE.x - 400, z: GATE.z + 48 }, type: "street" });
      expect(early.tick).toBe(land);
      expect(early.travelReadyAt).toBeGreaterThan(land);
      const readyAt = early.travelReadyAt;
      const basis = early.travelBasis;
      step(early);
      expect(early.traffic.from).toBe(job?.start);
      expect(early.travelReadyAt).toBe(readyAt);
      expect(early.travelBasis).toBe(basis);
    });
  }, 300_000);

  it("reads the times the whole landing leaves in a rebuild a change of roads starts part way through a morning landing (#592)", () => {
    const state = cloneState(town);
    withSettlesPerTick(settlesFor(state, 40), () => {
      // A landing that moves the congested times, its last part on `last`.
      toChangingMorningLanding(state);
      const last = state.tick;
      const job = state.jobs.flight.find((j) => j.kind === "assignment" && lastLandTick(j) === last);
      expect(job).toBeDefined();
      const land = job?.land as number;
      expect(land).toBeLessThan(last);
      // The same town again, its first part landed, with a street off the homes' grid applied on the next tick.
      const mid = cloneState(town);
      while (mid.tick < land + 1) step(mid);
      expect(mid.traffic.from).not.toBe(job?.start);
      const mixed = congestedBasis(mid);
      send(mid, "BuildRoad", { from: { x: GATE.x - 288, z: GATE.z + 48 }, to: { x: GATE.x - 400, z: GATE.z + 48 }, type: "street" });
      expect(mid.tick).toBe(land + 2);
      // A rebuild runs through the last part, which starts none of its own (`travelAfterAssignment`).
      expect(mid.travelReadyAt).toBeGreaterThan(last + 1);
      const basis = mid.travelBasis;
      // Read from the output, it is the basis of the whole landing on copies, a job of several periods among them (#569).
      expect((job?.output as AssignmentOutput).periods.length).toBeGreaterThan(1);
      const t = mid.traffic;
      const landed = { ...mid, traffic: { ...t, volume: t.volume.slice(), freight: t.freight.slice(), time: t.time.slice(), routed: t.routed.slice() } };
      applyAssignment(landed, job?.output as AssignmentOutput);
      expect(landingBasis(mid, junctionDelays(mid.roads))).toEqual(congestedBasis(landed));
      while (mid.tick <= last) step(mid);
      expect(mid.traffic.from).toBe(job?.start);
      expect(mid.travelBasis).toBe(basis);
      // The rebuild read the times the whole landing left, not the mix of new and old parts on the tick it started.
      expect(basis).toEqual(congestedBasis(mid));
      expect(basis).not.toEqual(mixed);
    });
  }, 300_000);

  it("starts no rebuild when the morning peak's assignment lands with the times the table was built from", () => {
    const state = cloneState(town);
    withSettlesPerTick(settlesFor(state, 40), () => {
      // The town's first landing routes the same trips as the assignment it was filled with.
      toMorningLanding(state);
      expect(state.tick).toBeGreaterThanOrEqual(state.travelReadyAt);
      const readyAt = state.travelReadyAt;
      const basis = state.travelBasis;
      expect(basis).not.toBeNull();
      step(state);
      expect(congestedBasis(state)).toEqual(basis);
      expect(state.travelReadyAt).toBe(readyAt);
      expect(state.travelBasis).toBe(basis);
      expect(state.travelLast).toBeNull();
    });
  }, 300_000);

  it("gives the same city through the rebuild after a save on the tick before the landing, loaded with nothing built", () => {
    const state = cloneState(town);
    withSettlesPerTick(settlesFor(state, 40), () => {
      // The land tick: the next step lands the job. A load builds no table until something asks (no prepareDerived).
      toChangingMorningLanding(state);
      const loaded = deserialize(serialize(state)).state;
      step(state);
      step(loaded);
      expect(state.travelReadyAt).toBeGreaterThan(state.tick);
      // Both hold the table from before the landing for job matching, and stay the same city through the rebuild.
      expect(loaded.travelLast).not.toBeNull();
      expect(readableTime(loaded)).toBe(readableTime(state));
      while (state.tick <= state.travelReadyAt) {
        expect(hashState(loaded), `tick ${state.tick}`).toBe(hashState(state));
        step(state);
        step(loaded);
      }
      expect(hashState(loaded)).toBe(hashState(state));
    });
  }, 300_000);

  it("gives the same table on the ready tick after a save mid-rebuild, as the run that never saved", () => {
    const state = cloneState(town);
    withSettlesPerTick(settlesFor(state, 40), () => {
      toChangingMorningLanding(state);
      step(state);
      expect(state.travelReadyAt).toBeGreaterThan(state.tick + 10);
      for (let k = 0; k < 10; k++) step(state);
      const loaded = deserialize(serialize(state)).state;
      expect(hashState(loaded)).toBe(hashState(state));
      expect(loaded.travelBasis).toEqual(state.travelBasis);
      while (state.tick < state.travelReadyAt) {
        step(state);
        step(loaded);
      }
      expect(Buffer.from(travelTimeTable(loaded).table.buffer).equals(Buffer.from(travelTimeTable(state).table.buffer))).toBe(true);
      expect(hashState(loaded)).toBe(hashState(state));
    });
  }, 300_000);
});

describe("commutes and the residential bar (#479)", () => {
  it("rise as the town's only avenue congests, the bar's commute part going below zero, and both recover with a bypass", () => {
    const state = cloneState(town);
    const days = (n: number) => {
      for (let k = 0; k < n * DAY; k++) step(state);
    };
    days(1);
    // Before the first assignment lands, on day 1, with the morning peak routed every day (#569): free-flow commutes, the part a little above zero.
    const free = averageCommute(state.stats.totals);
    expect(free).toBeGreaterThan(0);
    expect(state.demand.residential.parts["commute"]).toBeGreaterThanOrEqual(0);
    days(21);
    const congested = averageCommute(state.stats.totals);
    const avenue = avenueSegment(state);
    expect(trafficWorstLoad(state, avenue, MORNING_PEAK)).toBeGreaterThan(1.5);
    expect(congested).toBeGreaterThan(free + 120);
    const low = state.demand.residential.parts["commute"] ?? 0;
    expect(low).toBeLessThan(0);
    // The running totals match a recount.
    expect(recountTotals(state)["commuteSeconds"]).toBe(state.stats.totals["commuteSeconds"]);
    expect(recountTotals(state)["commuteWorkers"]).toBe(state.stats.totals["commuteWorkers"]);

    // A bypass beside the avenue: the table is rebuilt on the times it had, and the new road at free flow.
    send(state, "BuildRoad", { from: BYPASS_NORTH, to: BYPASS_SOUTH, type: "avenue" });
    days(4);
    const bypassed = averageCommute(state.stats.totals);
    expect(bypassed).toBeLessThan(congested - 120);
    const part = state.demand.residential.parts["commute"] ?? 0;
    expect(part).toBeGreaterThan(low);
    // And the month's sample carries the commutes into the history.
    while (!isMonthStart(state.tick)) step(state);
    step(state);
    expect(state.stats.history["commuteWorkers"]?.at(-1)).toBeGreaterThan(0);
    expect(state.stats.history["commuteSeconds"]?.at(-1)).toBeGreaterThan(0);
  }, 300_000);
});

describe("satisfaction and the home street (#479)", () => {
  it("is lower for a pop on an overloaded street than for the same pop on a quiet one", () => {
    const state = cloneState(town);
    toMorningLanding(state);
    step(state);
    const p = state.pops;
    let id = -1;
    for (let k = 0; k < p.flags.length && id < 0; k++) if (((p.flags[k] ?? 0) & POP_ALIVE) !== 0 && p.home[k] !== NO_HOME && p.work[k] !== NO_WORK) id = k;
    expect(id).toBeGreaterThanOrEqual(0);
    const seg = state.buildings.firstSeg[p.home[id] ?? 0] ?? 0;
    expect(trafficHolds(state.traffic, seg)).toBe(true);
    const at = trafficIndex(seg, MORNING_PEAK, FORWARD);

    const withVolume = (volume: number): number => {
      const traffic = { ...state.traffic, volume: state.traffic.volume.slice() };
      traffic.volume[at] = volume;
      const s = { ...state, traffic };
      return satisfactionTarget(s, id);
    };
    const quiet = withVolume(0);
    const overloaded = withVolume(1e6);
    expect(homeStreetLoad({ ...state, traffic: { ...state.traffic, volume: state.traffic.volume.map((v, i) => (i === at ? 1e6 : v)) } }, id)).toBeGreaterThan(POPS_BALANCE.satisfaction.streetCongestion.fromLoad);
    expect(overloaded).toBeLessThan(quiet);
    expect(quiet - overloaded).toBeCloseTo(POPS_BALANCE.satisfaction.streetCongestion.most, 0);
  }, 300_000);
});
