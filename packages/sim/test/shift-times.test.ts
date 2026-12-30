import { beforeAll, describe, expect, it } from "vitest";
import { withoutWalking } from "./modes-helper";
import { BUILDING_TYPES, createState, step, type SimState } from "../src/index";
import { NO_HOME, NO_WORK, POP_ALIVE, workersFor } from "../src/pops/pops";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { assignmentInput, passOf, prepareAssignment } from "../src/traffic/assign";
import { PERIODS, TRAFFIC_BALANCE, type Period } from "../src/traffic/balance";
import { isRoadSegment } from "../src/traffic/traffic";
import { CAR_UNITS, tripsInput, tripsOf, type ClassTrips, type TripsInput } from "../src/traffic/trips";
import { DAY, STUB, send } from "./assignment-quarter";
import { credited } from "./credited";
import { FULL_DEMAND, holdDemand } from "./demand-helper";

// M5.7-09 (#951): factory and plant workers commute on shifts. A town on
// seed 2026 south of its north outside connection: a spine street with
// homes along its southern end, and two dead-end streets off it, one zoned
// only for industry and one only for offices, so each carries the
// commuters of its own workplaces and nobody else's.

const JOIN = { x: STUB.x, z: 700 };
const SOUTH = { x: STUB.x, z: 1460 };
/** A node on the spine among the homes, so their 500 m travel zone has a road node to measure from. */
const MIDWAY = { x: STUB.x, z: 1200 };
const FACTORIES = { x: STUB.x + 300, z: 700 };
const OFFICES = { x: STUB.x - 300, z: 700 };
const MIDDAY = PERIODS.indexOf("midday");
const NIGHT = PERIODS.indexOf("night");

function grownTown(): SimState {
  const state = credited(createState(2026));
  send(state, "BuildRoad", { from: STUB, to: JOIN, type: "street" });
  send(state, "BuildRoad", { from: JOIN, to: MIDWAY, type: "street" });
  send(state, "BuildRoad", { from: MIDWAY, to: SOUTH, type: "street" });
  send(state, "BuildRoad", { from: JOIN, to: FACTORIES, type: "street" });
  send(state, "BuildRoad", { from: JOIN, to: OFFICES, type: "street" });
  send(state, "ZoneCells", { zone: "industrial", density: 1, rects: [{ from: { x: JOIN.x + 40, z: JOIN.z }, to: { x: FACTORIES.x - 4, z: JOIN.z }, width: 120 }] });
  send(state, "ZoneCells", { zone: "office", density: 1, rects: [{ from: { x: JOIN.x - 40, z: JOIN.z }, to: { x: OFFICES.x + 4, z: JOIN.z }, width: 120 }] });
  send(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: JOIN.x, z: 1000 }, to: { x: SOUTH.x, z: 1250 }, width: 120 }, { from: { x: JOIN.x, z: 1250 }, to: { x: SOUTH.x, z: SOUTH.z - 4 }, width: 120 }] });
  send(state, "ZoneCells", { zone: "commercial", density: 1, rects: [{ from: { x: JOIN.x, z: 800 }, to: { x: SOUTH.x, z: 990 }, width: 120 }] });
  holdDemand(FULL_DEMAND, () => {
    for (let k = 0; k < 30 * DAY; k++) step(state);
  });
  return state;
}

/** The live road segment with an end at `at` heading toward `toward`. */
function segmentFrom(state: SimState, at: { x: number; z: number }, toward: { x: number; z: number }): number {
  const net = state.roads;
  let best = -1;
  let bestDistance = Infinity;
  for (let seg = 0; seg < segmentIdLimit(net); seg++) {
    if (!isSegment(net, seg) || !isRoadSegment(net, seg)) continue;
    const a = net.segA[seg] ?? 0;
    const b = net.segB[seg] ?? 0;
    for (const [n, m] of [[a, b], [b, a]] as const) {
      const dx = (net.nodeX[n] ?? 0) - at.x;
      const dz = (net.nodeZ[n] ?? 0) - at.z;
      if (dx * dx + dz * dz > 1) continue;
      // The far end lies toward `toward`.
      const fx = (net.nodeX[m] ?? 0) - toward.x;
      const fz = (net.nodeZ[m] ?? 0) - toward.z;
      const d = fx * fx + fz * fz;
      if (d < bestDistance) {
        bestDistance = d;
        best = seg;
      }
    }
  }
  if (best < 0) throw new Error("no segment there");
  return best;
}

/** Each pop alive with a home and a job, and whether it works in industry. */
function workersByKind(state: SimState): { factory: number; office: number } {
  const p = state.pops;
  let factory = 0;
  let office = 0;
  for (let id = 0; id < p.flags.length; id++) {
    if (((p.flags[id] ?? 0) & POP_ALIVE) === 0 || p.home[id] === NO_HOME || p.work[id] === NO_WORK) continue;
    const w = workersFor(p.size[id] ?? 0, p.children[id] ?? 0);
    const zone = BUILDING_TYPES[state.buildings.type[p.work[id] ?? 0] ?? 0]?.zone;
    if (zone === "industrial") factory += w;
    if (zone === "office") office += w;
  }
  return { factory, office };
}

/** By period, all of a class's cars. */
function totals(c: ClassTrips): number[] {
  const out = PERIODS.map(() => 0);
  for (let k = 0; k < c.to.length; k++) for (let p = 0; p < PERIODS.length; p++) out[p] = (out[p] ?? 0) + (c.cars[k * PERIODS.length + p] ?? 0);
  return out;
}

/** `input` with one pop alone alive: `pop`, working at `work`. */
function alone(input: TripsInput, pop: number, work: number): TripsInput {
  const popFlags = new Uint8Array(input.popFlags.length);
  popFlags[pop] = input.popFlags[pop] ?? 0;
  const popWork = input.popWork.slice();
  popWork[pop] = work;
  return { ...input, popFlags, popWork };
}

let town: SimState;
beforeAll(() => {
  town = grownTown();
}, 180_000);

describe("shift times (M5.7-09)", () => {
  it("grow a town with factory and office workers", () => {
    const { factory, office } = workersByKind(town);
    expect(factory).toBeGreaterThan(5);
    expect(office).toBeGreaterThan(5);
  });

  // With no one on foot, so the one pop drives its whole commute to either workplace, whatever the distance (M6-07).
  it("send a factory worker's commutes by the industry shares, an office worker's by the day's, and the same cars a day either way", () => withoutWalking(() => {
    const input = tripsInput(town);
    const p = town.pops;
    const zone = (b: number): string | undefined => BUILDING_TYPES[town.buildings.type[b] ?? 0]?.zone;
    let pop = -1;
    let factory = -1;
    let office = -1;
    for (let id = 0; id < p.flags.length; id++) {
      if (((p.flags[id] ?? 0) & POP_ALIVE) === 0 || p.work[id] === NO_WORK || p.home[id] === NO_HOME) continue;
      const w = p.work[id] ?? 0;
      if (zone(w) === "industrial" && factory < 0) {
        factory = w;
        pop = id;
      }
      if (zone(w) === "office" && office < 0) office = w;
    }
    expect(pop).toBeGreaterThanOrEqual(0);
    expect(office).toBeGreaterThanOrEqual(0);
    const t = TRAFFIC_BALANCE.trips;
    const share = TRAFFIC_BALANCE.periods.share;
    const cars = (workersFor(p.size[pop] ?? 0, p.children[pop] ?? 0) * t.commutesPerWorker.value * CAR_UNITS) / t.peoplePerCar.values.commute;
    const atFactory = totals(tripsOf(alone(input, pop, factory)).commute);
    const atOffice = totals(tripsOf(alone(input, pop, office)).commute);
    PERIODS.forEach((q: Period, i) => {
      // Each figure is rounded once each way to the nearest thousandth of a car.
      expect(Math.abs((atFactory[i] ?? 0) - cars * (share.industryCommuteOut[q] + share.industryCommuteHome[q])), q).toBeLessThanOrEqual(1);
      expect(Math.abs((atOffice[i] ?? 0) - cars * (share.commuteOut[q] + share.commuteHome[q])), q).toBeLessThanOrEqual(1);
    });
    const day = (c: number[]): number => c.reduce((a, b) => a + b, 0);
    expect(Math.abs(day(atFactory) - day(atOffice))).toBeLessThanOrEqual(PERIODS.length);
    expect(Math.abs(day(atFactory) - 2 * cars)).toBeLessThanOrEqual(PERIODS.length);
    // The factory worker drives more of their day at midday and at night.
    expect((atFactory[MIDDAY] ?? 0) + (atFactory[NIGHT] ?? 0)).toBeGreaterThan((atOffice[MIDDAY] ?? 0) + (atOffice[NIGHT] ?? 0));
   }));

  it("load a street of factories with a larger share of its day's commuters at midday and at night than a street of offices", () => {
    const input = assignmentInput(town, [0, 1, 2, 3]);
    const work = prepareAssignment(input);
    const factorySeg = segmentFrom(town, JOIN, FACTORIES);
    const officeSeg = segmentFrom(town, JOIN, OFFICES);
    // By period, each street's commuters both ways: its cars less its freight. No shopper drives into a dead end with no shops.
    const commuters = (seg: number): number[] =>
      PERIODS.map((_, k) => {
        const { cars, freight } = passOf(work, k);
        return (cars[2 * seg] ?? 0) + (cars[2 * seg + 1] ?? 0) - (freight[2 * seg] ?? 0) - (freight[2 * seg + 1] ?? 0);
      });
    const quietShare = (c: number[]): number => ((c[MIDDAY] ?? 0) + (c[NIGHT] ?? 0)) / c.reduce((a, b) => a + b, 0);
    const factories = commuters(factorySeg);
    const offices = commuters(officeSeg);
    expect(factories.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(offices.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(quietShare(factories)).toBeGreaterThan(quietShare(offices) + 0.05);
  });
});
