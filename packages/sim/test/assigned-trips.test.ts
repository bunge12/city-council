import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloneState } from "../src/state";
import { hashState, step, type SimState } from "../src/index";
import { BUILDING_TYPES } from "../src/buildings/balance";
import { NO_HOME, NO_WORK, POP_ALIVE, workersFor } from "../src/pops/pops";
import { PERIODS, TRAFFIC_BALANCE, type Period } from "../src/traffic/balance";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { INLINE_JOBS, type JobRunner } from "../src/jobs/jobs";
import { applyAssignment, assignmentInput, passCosts, passOf, passTurns, prepareAssignment, routePairs, runAssignment, type AssignmentInput } from "../src/traffic/assign";
import { AssignedRoutes, LOAD_GOODS, LOAD_MATERIALS, NO_PLACE, TRIP_HOME, TRIP_SHOPPING, TRIP_TO_WORK, TRIP_POPS_LIMIT, TRIP_POPS_PAIRS_LIMIT, assignedRoute, segmentTrips, tripPops, tripPopsMany } from "../src/traffic/routes";
import { CARS_PER_TRUCK, carsWorth, isRoadSegment } from "../src/traffic/traffic";
import { CAR_UNITS, OUTSIDE_DESTINATION, TRIP_CLASSES, modeSplitterFor, noWalking, tripZonesOf, tripsInput, tripsOf, type ClassTrips, type TripTable } from "../src/traffic/trips";
import { MODES, MODE_DRIVING, SHARE_UNITS, splitPair } from "../src/traffic/modes";
import { TRAFFIC_ZONES, buildTrafficZones } from "../src/traffic/zones";
import { assignmentOn } from "./assignment-switch";
import { DAY, MORNING, P, grownTown, untilLanded } from "./assignment-quarter";

// M5-25 (#489): asking the sim about the trips the last assignment routed.
// The assignment town (assignment-quarter.ts), grown with the daily job on
// so its roads carry congested times, then one more job run by hand on the
// state as it stands and landed with nothing stepped in between: so the
// job's input is the city the queries see, and its routed times are the
// congested ones the jobs before it left.

const EVENING = 2;

let restore: () => void = () => undefined;
let town: SimState;
/** By period, the input of a job that routed it alone, the last to route it. */
const inputs: AssignmentInput[] = [];

beforeAll(() => {
  restore = assignmentOn();
  town = grownTown();
  untilLanded(town);
  for (const period of [MORNING, EVENING]) {
    const input = assignmentInput(town, [period]);
    inputs[period] = input;
    applyAssignment(town, runAssignment(input));
  }
}, 300_000);
afterAll(() => restore());

/** An empty class table. */
function noTrips(): ClassTrips {
  return { first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) };
}

/** A table of one pair, `cars` thousandths of a car in every period: a commute, or an import from an outside connection, which only freight has. */
function onePair(origin: number, destination: number, cars: number): TripTable {
  const rows = TRAFFIC_ZONES + town.connections.length;
  const first = new Int32Array(rows + 1);
  for (let z = origin + 1; z <= rows; z++) first[z] = 1;
  const pair: ClassTrips = { first, to: Int32Array.of(destination), cars: new Uint32Array(P).fill(cars) };
  if (origin >= OUTSIDE_DESTINATION) return { commute: noTrips(), shopping: noTrips(), freight: pair, freightMaterials: new Uint32Array(1), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
  return { commute: pair, shopping: noTrips(), freight: noTrips(), freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
}

/** Every pair of different zones with cars in `period` in the job's table, ascending. */
function pairsWithCars(period: number): [number, number][] {
  const table = tripsOf(inputs[MORNING] as AssignmentInput);
  const pairs = new Map<string, [number, number]>();
  for (const c of TRIP_CLASSES) {
    const t = table[c];
    // Freight's rows go on past the zones', for its imports.
    for (let o = 0; o < t.first.length - 1; o++) {
      for (let i = t.first[o] ?? 0; i < (t.first[o + 1] ?? 0); i++) {
        const d = t.to[i] ?? 0;
        if (d !== o && (t.cars[i * P + period] ?? 0) > 0) pairs.set(`${o}:${d}`, [o, d]);
      }
    }
  }
  return [...pairs.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** A pass by edge, `2 * seg` and `2 * seg + 1` (#568), as each segment's figure both ways together. */
function bySegment(byEdge: Float64Array): Float64Array {
  const out = new Float64Array(byEdge.length >> 1);
  for (let seg = 0; seg < out.length; seg++) out[seg] = (byEdge[2 * seg] ?? 0) + (byEdge[2 * seg + 1] ?? 0);
  return out;
}

/** The segments the pass loads for one pair alone, from the job's own input: the route it gave the pair. */
function loadedRoute(origin: number, destination: number, period: number): number[] {
  const work = prepareAssignment(inputs[period] as AssignmentInput);
  work.table = onePair(origin, destination, CAR_UNITS);
  const cars = bySegment(passOf(work).cars);
  // An import is a truck, which loads as `CARS_PER_TRUCK` cars (M5.7-08).
  const loads = origin >= OUTSIDE_DESTINATION ? carsWorth(CAR_UNITS, CAR_UNITS) : CAR_UNITS;
  const route: number[] = [];
  cars.forEach((v, seg) => {
    if (v === 0) return;
    // A route never crosses a segment twice.
    expect(v, `segment ${seg}`).toBe(loads);
    route.push(seg);
  });
  return route;
}

/** By pair, "origin:destination", the segments of the route the full pass of `from` gave it in its `k`th period, in order: every pair walked as the job walks it, near trips from their own zone and long ones through their group's search (#478). */
function passRoutes(from: AssignmentInput, k = 0): Map<string, number[]> {
  const work = prepareAssignment(from);
  const routes = new Map<string, number[]>();
  routePairs(work, from.periods[k] ?? 0, passCosts(work, k), {
    inside: () => undefined,
    route: (o, d, _cars, _freight, local, node, group, arrive) => {
      routes.set(`${o}:${d}`, [...local.routeTo(node).segments, ...(group ? group.routeTo(arrive).segments : [])]);
    },
  }, passTurns(work, k));
  return routes;
}

describe("assignedRoute (#489)", () => {
  it("gives each pair the route the last pass loaded, segment by segment", () => {
    for (const period of [MORNING, EVENING]) {
      const pairs = pairsWithCars(period);
      expect(pairs.some(([, d]) => d >= OUTSIDE_DESTINATION), "a pair to an outside connection").toBe(true);
      expect(pairs.length).toBeGreaterThan(5);
      const routes = new AssignedRoutes(town);
      const full = passRoutes(inputs[period] as AssignmentInput);
      expect(full.size).toBe(pairs.length);
      for (const [o, d] of pairs) {
        const route = routes.route(o, d, period);
        expect(route, `${o} to ${d}`).not.toBeNull();
        if (!route) continue;
        // The full pass's route, in order, and the segments it loads for the pair alone.
        expect([...route.segments], `${o} to ${d} in period ${period}`).toEqual(full.get(`${o}:${d}`));
        expect([...route.segments].sort((a, b) => a - b), `${o} to ${d} in period ${period}`).toEqual(loadedRoute(o, d, period));
        // The segments run end to end, from the first node to the last.
        expect(route.nodes.length).toBe(route.segments.length + 1);
        route.segments.forEach((seg, i) => {
          const ends = [town.roads.segA[seg], town.roads.segB[seg]];
          expect(ends).toContain(route.nodes[i]);
          expect(ends).toContain(route.nodes[i + 1]);
        });
        expect(route.seconds).toBeGreaterThan(0);
        expect(assignedRoute(town, o, d, period)).toEqual(route);
      }
    }
  });

  it("gives the routes of a job that landed on its own tick while the town ran on", () => {
    // The job's own input, from its start tick: the town steps, grows and moves in between.
    const state = cloneState(town);
    const last: { input: AssignmentInput | null } = { input: null };
    const runner: JobRunner = {
      start: (job, data) => {
        if (job.kind === "assignment") last.input = data as AssignmentInput;
        INLINE_JOBS.start(job, data);
      },
      take: INLINE_JOBS.take,
    };
    let compared = 0;
    for (let day = 0; day < 3; day++) {
      last.input = null;
      untilLanded(state, runner);
      const started = last.input as AssignmentInput | null;
      if (started === null) continue;
      const routes = new AssignedRoutes(state);
      // Each period the job routed (#569).
      for (let k = 0; k < started.periods.length; k++) {
        const period = started.periods[k] ?? 0;
        for (const [pair, segments] of passRoutes(started, k)) {
          const [o, d] = pair.split(":").map(Number) as [number, number];
          expect([...(routes.route(o, d, period)?.segments ?? [])], `${pair} in period ${period}`).toEqual(segments);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(100);
  });

  it("routes on the times the last pass routed on, not the times it worked out", () => {
    const pairs = pairsWithCars(MORNING);
    const routes = new AssignedRoutes(town);
    const used = new Set<number>();
    for (const [o, d] of pairs) for (const seg of routes.route(o, d, MORNING)?.segments ?? []) used.add(seg);
    // Every segment some route uses fifty times slower, in one array or the other.
    const slow = (times: Float64Array): Float64Array => times.map((t, i) => (used.has(Math.floor(i / P)) ? t * 50 : t));
    const slowNow = cloneState(town);
    slowNow.traffic = { ...town.traffic, time: slow(town.traffic.time) };
    const slowRouted = cloneState(town);
    slowRouted.traffic = { ...town.traffic, routed: slow(town.traffic.routed) };
    const now = new AssignedRoutes(slowNow);
    const routed = new AssignedRoutes(slowRouted);
    let moved = 0;
    for (const [o, d] of pairs) {
      const route = routes.route(o, d, MORNING);
      expect(now.route(o, d, MORNING), `${o} to ${d}`).toEqual(route);
      if (JSON.stringify(routed.route(o, d, MORNING)?.segments) !== JSON.stringify(route?.segments)) moved++;
    }
    // The control: the routed times do move routes.
    expect(moved).toBeGreaterThan(0);
  });

  it("gives no route inside one zone or before any assignment landed, and refuses a pair that is not one", () => {
    const [o] = pairsWithCars(MORNING)[0] as [number, number];
    expect(assignedRoute(town, o, o, MORNING)).toBeNull();
    const fresh = cloneState(town);
    fresh.traffic = { ...fresh.traffic, from: -1, volume: new Float64Array(0), freight: new Float64Array(0), time: new Float64Array(0), routed: new Float64Array(0) };
    const [a, b] = pairsWithCars(MORNING)[0] as [number, number];
    expect(assignedRoute(fresh, a, b, MORNING)).toBeNull();
    expect(() => assignedRoute(town, -1, 0, MORNING)).toThrow(/origin/);
    expect(() => assignedRoute(town, 0, OUTSIDE_DESTINATION + town.connections.length, MORNING)).toThrow(/destination/);
    expect(() => assignedRoute(town, OUTSIDE_DESTINATION + town.connections.length, 0, MORNING)).toThrow(/origin/);
    // No trip runs from one outside connection to another (M5.7-07).
    expect(() => assignedRoute(town, OUTSIDE_DESTINATION, OUTSIDE_DESTINATION, MORNING)).toThrow(/both be outside/);
    expect(() => assignedRoute(town, 0, 1, P)).toThrow(/period/);
  });
});

describe("segmentTrips (#489)", () => {
  it("finds pairs whose cars' worth adds up to each direction's volume in the last pass, and whose cars and trucks are each vehicle once (M5.7-08)", () => {
    // By edge, `2 * seg + dir` (#568).
    const pass = passOf(prepareAssignment(inputs[MORNING] as AssignmentInput));
    let checked = 0;
    let inside = 0;
    let backward = 0;
    let trucked = 0;
    for (let seg = 0; seg < segmentIdLimit(town.roads); seg++) {
      if (!isRoadSegment(town.roads, seg)) continue;
      const answer = segmentTrips(town, seg, MORNING);
      if (!answer.ok) throw new Error(answer.reason);
      for (let dir = 0; dir < 2; dir++) {
        const cars = answer.cars.reduce((s, c, i) => (answer.dir[i] === dir ? s + c : s), 0);
        const freight = answer.freight.reduce((s, c, i) => (answer.dir[i] === dir ? s + c : s), 0);
        const load = answer.load.reduce((s, c, i) => (answer.dir[i] === dir ? s + c : s), 0);
        const worth = (pass.cars[2 * seg + dir] ?? 0) / CAR_UNITS;
        const trucks = (pass.freight[2 * seg + dir] ?? 0) / CAR_UNITS;
        expect(load, `segment ${seg} direction ${dir}`).toBeCloseTo(worth, 9);
        expect(freight, `segment ${seg} direction ${dir}`).toBeCloseTo(trucks, 9);
        // The vehicles: each truck once, not as the cars' worth it loads.
        expect(cars, `segment ${seg} direction ${dir}`).toBeCloseTo(worth - (CARS_PER_TRUCK - 1) * trucks, 9);
      }
      // By origin, then destination, then direction, each pair once a direction.
      const key = (i: number) => ((answer.origin[i] ?? 0) * 4096 + (answer.destination[i] ?? 0)) * 2 + (answer.dir[i] ?? 0);
      for (let i = 1; i < answer.origin.length; i++) expect(key(i)).toBeGreaterThan(key(i - 1));
      const cars = answer.cars.reduce((s, c) => s + c, 0);
      if (answer.dir.some((d, i) => d === 1 && (answer.cars[i] ?? 0) > 0)) backward++;
      if (cars > 0) checked++;
      if (answer.freight.some((f) => f > 0)) trucked++;
      if (answer.origin.some((o, i) => o === answer.destination[i])) inside++;
    }
    expect(checked).toBeGreaterThan(20);
    expect(inside, "a segment that carries trips inside one zone").toBeGreaterThan(0);
    expect(backward, "a segment driven from B to A").toBeGreaterThan(0);
    expect(trucked, "a segment that carries trucks").toBeGreaterThan(0);
  });

  it("lists exactly the pairs whose assigned route crosses the segment", () => {
    const routes = new AssignedRoutes(town);
    const pass = { cars: bySegment(passOf(prepareAssignment(inputs[MORNING] as AssignmentInput)).cars) };
    const busiest = [...pass.cars.keys()]
.sort((a, b) => (pass.cars[b] ?? 0) - (pass.cars[a] ?? 0))[0] ?? 0;
    const answer = segmentTrips(town, busiest, MORNING);
    if (!answer.ok) throw new Error(answer.reason);
    const listed = new Set<string>();
    answer.origin.forEach((o, i) => void (o !== answer.destination[i] && listed.add(`${o}:${answer.destination[i]}`)));
    const crossing = pairsWithCars(MORNING)
      .filter(([o, d]) => routes.route(o, d, MORNING)?.segments.includes(busiest))
      .map(([o, d]) => `${o}:${d}`);
    expect([...listed].sort()).toEqual(crossing.sort());
  });

  it("lists the imports in from an outside connection on its stub one way, and the exports out to it the other (M5.7-07)", () => {
    const r = town.roads;
    const pairs = pairsWithCars(MORNING);
    const imports = pairs.filter(([o]) => o >= OUTSIDE_DESTINATION);
    expect(imports.length).toBeGreaterThan(0);
    const [o] = imports[0] as [number, number];
    const node = town.connections[o - OUTSIDE_DESTINATION] ?? -1;
    // The stub: the road segment at the connection's node.
    const stub = [...Array(segmentIdLimit(r)).keys()].find((s) => isRoadSegment(r, s) && (r.segA[s] === node || r.segB[s] === node)) ?? -1;
    expect(stub).toBeGreaterThanOrEqual(0);
    const answer = segmentTrips(town, stub, MORNING);
    if (!answer.ok) throw new Error(answer.reason);
    // Away from the connection's node is in, toward it out.
    const inward = r.segA[stub] === node ? 0 : 1;
    let inCars = 0;
    let outCars = 0;
    answer.origin.forEach((from, i) => {
      if (from >= OUTSIDE_DESTINATION) {
        expect(answer.dir[i], `${from} to ${answer.destination[i]}`).toBe(inward);
        // An import is freight, every vehicle of it.
        expect(answer.freight[i]).toBe(answer.cars[i]);
        inCars += answer.cars[i] ?? 0;
      }
      if ((answer.destination[i] ?? 0) >= OUTSIDE_DESTINATION) {
        expect(answer.dir[i]).toBe(1 - inward);
        outCars += answer.cars[i] ?? 0;
      }
    });
    expect(inCars).toBeGreaterThan(0);
    expect(outCars).toBeGreaterThan(0);
    // An import's route starts at the connection's node, on the stub.
    const route = assignedRoute(town, o, imports[0]?.[1] ?? 0, MORNING);
    expect(route?.nodes[0]).toBe(node);
    expect(route?.segments[0]).toBe(stub);
    // No pop drives an import: the pair's cars are all freight.
    const pops = tripPops(town, o, imports[0]?.[1] ?? 0, MORNING, 5);
    if (!pops.ok) throw new Error(pops.reason);
    expect(pops.pop.length).toBe(0);
    expect(pops.cars).toBeGreaterThan(0);
    expect(pops.freight).toBe(pops.cars);
  });

  it("refuses what is not a road or a period, and asks nothing before an assignment landed", () => {
    const seg = [...Array(segmentIdLimit(town.roads)).keys()].find((s) => isRoadSegment(town.roads, s)) ?? 0;
    expect(segmentTrips(town, segmentIdLimit(town.roads) + 5, MORNING)).toEqual({ ok: false, reason: "the segment is not a road" });
    expect(segmentTrips(town, seg, 7)).toMatchObject({ ok: false });
    const fresh = cloneState(town);
    fresh.traffic = { ...fresh.traffic, from: -1, volume: new Float64Array(0), freight: new Float64Array(0), time: new Float64Array(0), routed: new Float64Array(0) };
    expect(segmentTrips(fresh, seg, MORNING)).toEqual({ ok: false, reason: "no assignment has landed yet" });
  });
});

describe("tripPops (#489)", () => {
  const zoneOf = (): Int32Array => buildTrafficZones(town).buildingZone;

  it("gives pops whose home and workplace or shop are in the pair's zones, by the trip they make", () => {
    const zones = zoneOf();
    const table = tripsOf(inputs[MORNING] as AssignmentInput);
    let commuters = 0;
    let shoppers = 0;
    for (const period of [MORNING, EVENING]) {
      for (const [o, d] of pairsWithCars(period)) {
        const answer = tripPops(town, o, d, period, 12);
        if (!answer.ok) throw new Error(answer.reason);
        expect(answer.pop.length).toBeLessThanOrEqual(12);
        expect(new Set(answer.pop).size, "each pop once").toBe(answer.pop.length);
        const hasPeople = TRIP_CLASSES.slice(0, 2).some((c) => {
          const t = table[c];
          for (let i = t.first[o] ?? 0; i < (t.first[o + 1] ?? 0); i++) if (t.to[i] === d && (t.cars[i * P + period] ?? 0) > 0) return true;
          return false;
        });
        if (d >= OUTSIDE_DESTINATION || !hasPeople) {
          expect(answer.pop.length, `${o} to ${d}`).toBe(0);
          continue;
        }
        expect(answer.pop.length, `${o} to ${d}`).toBeGreaterThan(0);
        answer.pop.forEach((p, i) => {
          expect((town.pops.flags[p] ?? 0) & POP_ALIVE).not.toBe(0);
          const home = answer.home[i] ?? NO_HOME;
          const place = answer.place[i] ?? NO_WORK;
          expect(home).toBe(town.pops.home[p]);
          expect(answer.size[i]).toBe(town.pops.size[p]);
          const trip = answer.trip[i];
          if (trip === TRIP_TO_WORK || trip === TRIP_HOME) {
            commuters++;
            expect(place).toBe(town.pops.work[p]);
            expect([zones[home], zones[place]]).toEqual(trip === TRIP_TO_WORK ? [o, d] : [d, o]);
          } else {
            shoppers++;
            expect(trip).toBe(TRIP_SHOPPING);
            expect(zones[home]).toBe(o);
            expect(zones[place]).toBe(d);
            expect(["commercial", "mixed"]).toContain(BUILDING_TYPES[town.buildings.type[place] ?? 0]?.zone);
          }
        });
      }
    }
    expect(commuters).toBeGreaterThan(0);
    expect(shoppers).toBeGreaterThan(0);
  });

  it("gives the same pops when asked again on the same tick, and others on another", () => {
    const busiest = pairsWithCars(MORNING)
      .filter(([, d]) => d < OUTSIDE_DESTINATION)
      .map(([o, d]) => ({ o, d, answer: tripPops(town, o, d, MORNING, 5) }))
      .sort((a, b) => (b.answer.ok ? b.answer.cars : 0) - (a.answer.ok ? a.answer.cars : 0))[0];
    if (!busiest) throw new Error("no pair");
    expect(tripPops(town, busiest.o, busiest.d, MORNING, 5)).toEqual(busiest.answer);
    const later = cloneState(town);
    const answers = new Set<string>();
    for (let k = 0; k < 20; k++) {
      later.tick++;
      const a = tripPops(later, busiest.o, busiest.d, MORNING, 1);
      if (a.ok) answers.add(a.pop.join(","));
    }
    expect(answers.size, "the pick follows the tick").toBeGreaterThan(1);
  });

  it("gives a pair's factory and office workers in each period in the proportion the trip table gives their cars (M5.7-09)", () => {
    // Every commuter on a pair with fewer than the limit, so the pops' cars by their workplace's shares add up to the pair's commute cars.
    const copy = tripsInput(town);
    const now = tripsOf(copy);
    // Only a pop's driving share is in a car, by its band's split of its trip to work, both ways (M6-07).
    const splitter = modeSplitterFor(copy, tripZonesOf(copy));
    const shares = new Uint16Array(MODES.length);
    const t = TRAFFIC_BALANCE.trips;
    const share = TRAFFIC_BALANCE.periods.share;
    const perWorker = (t.commutesPerWorker.value * CAR_UNITS) / t.peoplePerCar.values.commute;
    let mixed = 0;
    for (let o = 0; o < TRAFFIC_ZONES; o++) {
      for (let i = now.commute.first[o] ?? 0; i < (now.commute.first[o + 1] ?? 0); i++) {
        const d = now.commute.to[i] ?? 0;
        if (d === o) continue;
        const kinds = new Set<boolean>();
        let checked = true;
        for (let period = 0; period < P; period++) {
          const answer = tripPops(town, o, d, period, TRIP_POPS_LIMIT);
          if (!answer.ok) throw new Error(answer.reason);
          // A pop that also shops on the pair is listed once, maybe as a shopper: such a pair is left out.
          if (answer.pop.length === TRIP_POPS_LIMIT || answer.trip.some((trip) => trip === TRIP_SHOPPING)) {
            checked = false;
            break;
          }
          let cars = 0;
          answer.pop.forEach((p, k) => {
            const shift = BUILDING_TYPES[town.buildings.type[town.pops.work[p] ?? 0] ?? 0]?.zone === "industrial";
            kinds.add(shift);
            const q = PERIODS[period] as Period;
            const s = answer.trip[k] === TRIP_TO_WORK ? (shift ? share.industryCommuteOut[q] : share.commuteOut[q]) : shift ? share.industryCommuteHome[q] : share.commuteHome[q];
            const [home, workplace] = answer.trip[k] === TRIP_TO_WORK ? [o, d] : [d, o];
            splitPair(splitter, home, workplace, town.pops.wealth[p] ?? 0, shares);
            const c = (workersFor(town.pops.size[p] ?? 0, town.pops.children[p] ?? 0) * perWorker * s * (shares[MODE_DRIVING] ?? 0)) / SHARE_UNITS;
            cars += c;
          });
          // The table rounds a pair's cars each way once.
          expect(Math.abs(cars - (now.commute.cars[i * P + period] ?? 0)), `${o} to ${d} in ${PERIODS[period]}`).toBeLessThanOrEqual(1);
        }
        if (checked && kinds.size === 2) mixed++;
      }
    }
    expect(mixed, "pairs with factory and office workers on them").toBeGreaterThan(0);
  });

  it("refuses a count out of range", () => {
    const [o, d] = pairsWithCars(MORNING)[0] as [number, number];
    expect(tripPops(town, o, d, MORNING, 0)).toMatchObject({ ok: false });
    expect(tripPops(town, o, d, MORNING, 101)).toMatchObject({ ok: false });
    expect(tripPops(town, o, d, MORNING, 1.5)).toMatchObject({ ok: false });
  });
});

describe("tripPopsMany (#541)", () => {
  /** Every pair with cars in `period`, a pair inside one zone, one with no trips, refusals, and a few listed twice. */
  function listOf(period: number): [number, number][] {
    const withCars = pairsWithCars(period);
    const known = new Set(withCars.map(([o, d]) => `${o}:${d}`));
    const [o0, d0] = withCars[0] as [number, number];
    let none: [number, number] = [0, 1];
    for (let o = 0; o < TRAFFIC_ZONES && known.has(`${none[0]}:${none[1]}`); o++) none = [o, (o + 7) % TRAFFIC_ZONES];
    const listed: [number, number][] = [...withCars, [o0, o0], none, [-1, 0], [0, OUTSIDE_DESTINATION + town.connections.length], [1.5, 0]];
    // Listed twice: the first, one from the middle, and a refusal.
    listed.push([o0, d0], withCars[Math.floor(withCars.length / 2)] as [number, number], [-1, 0]);
    return listed;
  }

  it("gives for each pair exactly what tripPops gives, refusals, pairs with no pops and pairs listed twice included", () => {
    let checked = 0;
    let withPops = 0;
    let empty = 0;
    let refused = 0;
    for (const period of [MORNING, EVENING]) {
      for (let start = 0, all = listOf(period); start < all.length; start += TRIP_POPS_PAIRS_LIMIT) {
        const listed = all.slice(start, start + TRIP_POPS_PAIRS_LIMIT);
        const many = tripPopsMany(town, listed, period, 12);
        if (!many.ok) throw new Error(many.reason);
        expect(many.pairs).toHaveLength(listed.length);
        listed.forEach(([o, d], i) => {
          const one = tripPops(town, o, d, period, 12);
          expect(many.pairs[i], `${o} to ${d}`).toEqual(one);
          checked++;
          if (!one.ok) refused++;
          else if (one.pop.length === 0) empty++;
          else withPops++;
        });
      }
    }
    expect(withPops).toBeGreaterThan(10);
    expect(empty).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
    expect(checked).toBe(withPops + empty + refused);
  });

  it("refuses every pair as tripPops does for a count or a period out of range", () => {
    const listed = pairsWithCars(MORNING).slice(0, 3);
    for (const [period, count] of [[MORNING, 0], [MORNING, 101], [MORNING, 1.5], [7, 5]] as const) {
      const many = tripPopsMany(town, listed, period, count);
      if (!many.ok) throw new Error(many.reason);
      listed.forEach(([o, d], i) => expect(many.pairs[i]).toEqual(tripPops(town, o, d, period, count)));
      expect(many.pairs.every((r) => !r.ok)).toBe(true);
    }
  });

  it("answers an empty list, and refuses a list that is too long or not of pairs", () => {
    expect(tripPopsMany(town, [], MORNING, 5)).toEqual({ ok: true, pairs: [] });
    const many = Array.from({ length: TRIP_POPS_PAIRS_LIMIT + 1 }, (): [number, number] => [0, 1]);
    expect(tripPopsMany(town, many, MORNING, 5)).toMatchObject({ ok: false });
    expect(tripPopsMany(town, [[0, 1, 2]] as unknown as [number, number][], MORNING, 5)).toMatchObject({ ok: false });
    expect(tripPopsMany(town, "0,1" as unknown as [number, number][], MORNING, 5)).toMatchObject({ ok: false });
    const sparse: [number, number][] = [[0, 1]];
    sparse[2] = [0, 1];
    expect(tripPopsMany(town, sparse, MORNING, 5)).toMatchObject({ ok: false });
  });

  it("gives a pair listed twice an answer of its own", () => {
    const [o, d] = pairsWithCars(MORNING).find(([, dest]) => dest < OUTSIDE_DESTINATION) as [number, number];
    const many = tripPopsMany(town, [[o, d], [o, d]], MORNING, 5);
    if (!many.ok) throw new Error(many.reason);
    const [first, second] = many.pairs;
    expect(second).toEqual(first);
    if (!first?.ok || !second?.ok) throw new Error("refused");
    expect(second.pop).not.toBe(first.pop);
  });
});

describe("the trucks on a freight pair (M5.7-15)", () => {
  it("leave a building that ships their load in the origin zone for one that takes it in the destination, an outside connection at neither, by a hash of the pair and the tick", () => {
    const zones = buildTrafficZones(town).buildingZone;
    const table = tripsOf(inputs[MORNING] as AssignmentInput);
    const f = table.freight;
    const pairs = pairsWithCars(MORNING);
    const many = tripPopsMany(town, pairs, MORNING, 12);
    if (!many.ok) throw new Error(many.reason);
    const seen = { trucks: 0, materials: 0, goods: 0, imports: 0, exports: 0, local: 0 };
    pairs.forEach(([o, d], k) => {
      const answer = many.pairs[k];
      if (!answer?.ok) throw new Error(`${o} to ${d} refused`);
      const at = [...Array((f.first[o + 1] ?? 0) - (f.first[o] ?? 0)).keys()].map((j) => (f.first[o] ?? 0) + j).find((i) => f.to[i] === d) ?? -1;
      const period = at >= 0 ? (f.cars[at * P + MORNING] ?? 0) : 0;
      if (!(period > 0)) {
        expect(answer.truckFrom.length, `${o} to ${d} carries no freight in the morning`).toBe(0);
        return;
      }
      expect(answer.truckFrom.length).toBe(12);
      let day = 0;
      for (let p = 0; p < P; p++) day += f.cars[at * P + p] ?? 0;
      const share = (table.freightMaterials[at] ?? 0) / day;
      answer.truckLoad.forEach((load, j) => {
        seen.trucks++;
        if (share === 0) expect(load).toBe(LOAD_GOODS);
        if (share === 1) expect(load).toBe(LOAD_MATERIALS);
        if (load === LOAD_MATERIALS) seen.materials++;
        else seen.goods++;
        const from = answer.truckFrom[j] ?? NO_PLACE;
        const to = answer.truckTo[j] ?? NO_PLACE;
        if (o >= OUTSIDE_DESTINATION) {
          seen.imports++;
          expect(from).toBe(NO_PLACE);
        } else if (from !== NO_PLACE) {
          expect(zones[from]).toBe(o);
          const type = BUILDING_TYPES[town.buildings.type[from] ?? 0];
          if (load === LOAD_MATERIALS) expect(type?.makes, `truck ${j} of ${o} to ${d}`).toBe("materials");
          else expect(type?.makes === "goods" || type?.zone === "office", `truck ${j} of ${o} to ${d}`).toBe(true);
        }
        if (d >= OUTSIDE_DESTINATION) {
          seen.exports++;
          expect(to).toBe(NO_PLACE);
        } else if (to !== NO_PLACE) {
          expect(zones[to]).toBe(d);
          expect(BUILDING_TYPES[town.buildings.type[to] ?? 0]?.takes, `truck ${j} of ${o} to ${d}`).toBe(load === LOAD_MATERIALS ? "materials" : "goods");
        }
        if (o < OUTSIDE_DESTINATION && d < OUTSIDE_DESTINATION && from !== NO_PLACE && to !== NO_PLACE) seen.local++;
      });
    });
    console.log(`trucks: ${JSON.stringify(seen)}`);
    expect(seen.imports).toBeGreaterThan(0);
    expect(seen.exports).toBeGreaterThan(0);
    expect(seen.local).toBeGreaterThan(0);
    // The same pair and tick give the same trucks; a later tick may pick other buildings.
    expect(tripPopsMany(town, pairs, MORNING, 12)).toEqual(many);
  });
});

describe("asking changes nothing (#489)", () => {
  it("leaves the state hash as it was, and the city steps on as a copy never asked does", () => {
    const asked = cloneState(town);
    const never = cloneState(town);
    const before = hashState(asked);
    const [o, d] = pairsWithCars(MORNING).find(([, dest]) => dest < OUTSIDE_DESTINATION) as [number, number];
    const seg = [...Array(segmentIdLimit(asked.roads)).keys()].find((s) => isSegment(asked.roads, s) && isRoadSegment(asked.roads, s)) ?? 0;
    assignedRoute(asked, o, d, MORNING);
    segmentTrips(asked, seg, MORNING);
    tripPops(asked, o, d, MORNING, 10);
    tripPopsMany(asked, pairsWithCars(MORNING).slice(0, 40), MORNING, 10);
    expect(hashState(asked)).toBe(before);
    for (let k = 0; k < DAY; k++) {
      step(asked);
      step(never);
    }
    expect(hashState(asked)).toBe(hashState(never));
  });
});
