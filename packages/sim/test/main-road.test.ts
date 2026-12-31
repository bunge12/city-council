// M6-25 (#1098): the player gives one road the way at a junction. Its cars
// drive through at no cost and the other roads yield, with a wait that grows
// with the main road's traffic. The choice is the main road's two directions
// in the node's flags, so it outlives a road's split and upgrade.

import { describe, expect, it } from "vitest";
import { NODE_CHOICE, NODE_MAIN_ROAD, NODE_MAIN_WAYS, NODE_SIGNALS, NONE, addNode, addSegment, checkRoadNetwork, segmentsAt, setNodeChoice, type RoadNetwork } from "../src/roads/network";
import { roadTypeIndex } from "../src/roads/balance";
import { buildCongestedGraph, congestedGraphOf, junctionDelayFrom, junctionTypeOf, mainRoadAt } from "../src/roads/junctions";
import { mainRoadsAt, wayNumber } from "../src/roads/main-road";
import { cloneState, createBareState, type SimState } from "../src/state";
import { deserialize, fundCity, hashState, migrateState, replayFrom, serialize, step } from "../src/index";
import { submit } from "./seen-ends";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, applyAssignmentPart, assignPeriod, assignmentInput, countShopping, landingBasis, junctionDelays, passCosts, passTurns, prepareAssignment, routeSteps, type AssignmentWork } from "../src/traffic/assign";
import { FACTOR_STEPS, factorAt, junctionDelayAt, junctionFactorOf, junctionSwitchAt, loadFactor, mainRoadLoad, packFactor } from "../src/traffic/junction-load";
import { FORWARD, MORNING_PEAK, TRAFFIC_PERIODS, trafficHolds, trafficVolume } from "../src/traffic/traffic";
import { CAR_UNITS, type ClassTrips, type TripTable, noWalking } from "../src/traffic/trips";
import { TRAFFIC_ZONES, trafficZoneAt } from "../src/traffic/zones";
import { congestedBasis, prepareTravelTimes, readableTravelTimes, travelTimesReady } from "../src/travel-times";

const STREET = roadTypeIndex("street");
const AVENUE = roadTypeIndex("avenue");
const ONE_WAY = roadTypeIndex("oneWay");
const P = TRAFFIC_PERIODS;
const MORNING = MORNING_PEAK;
const SIDE = TRAFFIC_BALANCE.junctions.delaySeconds.mainRoad.value;
const { leftOff } = TRAFFIC_BALANCE.junctions.mainRoad;

type Arm = readonly [dx: number, dz: number, type: number];
const FOUR = (ew: number, ns: number): Arm[] => [[-300, 0, ew], [300, 0, ew], [0, -300, ns], [0, 300, ns]];

/** Roads meeting at a node, each `arms` entry one segment out from it, in order. */
function meet(net: RoadNetwork, arms: readonly Arm[], x = 1500, z = 1500): { node: number; segs: number[] } {
  const node = addNode(net, x, z, 0);
  return { node, segs: arms.map(([dx, dz, type]) => addSegment(net, node, addNode(net, x + dx, z + dz, 0), { type })) };
}

let seq = 0;
/** Sends a command and steps until it applies: null when it applied, or the reason it was refused. */
function send(state: SimState, type: string, payload: unknown, playerId = "p1"): string | null {
  const p = payload as { node?: unknown; x?: number } | null;
  // Where the node stands, as the client says it.
  const at = type === "SetJunction" && p && Number.isSafeInteger(p.node) && p.x === undefined ? { x: state.roads.nodeX[p.node as number] ?? 0, z: state.roads.nodeZ[p.node as number] ?? 0 } : null;
  const result = submit(state, { seq: ++seq, playerId, type, payload: at ? { ...p, ...at } : payload });
  if (!result.ok) return result.reason;
  // An undo that puts roads back waits for the cells to settle.
  let dropped = step(state);
  while (state.pending.length > 0) dropped = step(state);
  return dropped[0]?.reason ?? null;
}

/** Gives the junction the main road `main`, two of its segments, or the one the sim offers. */
const giveWay = (state: SimState, node: number, main?: readonly number[]) => send(state, "SetJunction", { node, type: "mainRoad", ...(main ? { main } : {}) });

function pairs(list: { from: number; to: number; cars: number }[]): TripTable {
  const none = (): ClassTrips => ({ first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) });
  const sorted = [...list].sort((a, b) => a.from - b.from || a.to - b.to);
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (const pair of sorted) for (let z = pair.from + 1; z <= TRAFFIC_ZONES; z++) first[z] = (first[z] ?? 0) + 1;
  const cars = new Uint32Array(P * sorted.length);
  sorted.forEach((pair, k) => (cars[k * P + MORNING] = pair.cars * CAR_UNITS));
  return { commute: { first, to: Int32Array.from(sorted, (p) => p.to), cars }, shopping: none(), freight: none(), freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
}

/** A morning's job started now, worked out and not landed. */
function job(state: SimState, table: TripTable): AssignmentWork {
  state.tick += 100;
  const work = prepareAssignment(assignmentInput(state, [MORNING]));
  work.table = table;
  countShopping(work);
  assignPeriod(work);
  return work;
}

function day(state: SimState, table: TripTable): void {
  applyAssignment(state, job(state, table).output);
}

describe("which roads the main road runs along (M6-25)", () => {
  const first = (arms: readonly Arm[], cars?: (i: number) => number) => {
    const { roads: net } = createBareState(1);
    const { node, segs } = meet(net, arms);
    return mainRoadsAt(net, node, cars && ((seg) => cars(segs.indexOf(seg)))).map((r) => r.map((seg) => segs.indexOf(seg)));
  };

  it("offers the bigger road first, then the one that runs straight on, then the busier", () => {
    expect(first(FOUR(STREET, AVENUE))[0]).toEqual([2, 3]);
    expect(first(FOUR(AVENUE, STREET))[0]).toEqual([0, 1]);
    // An avenue that turns a corner keeps the way over the street straight across.
    expect(first([[-300, 0, AVENUE], [0, 300, AVENUE], [300, 0, STREET]])[0]).toEqual([0, 1]);
    // A T: the road across the top, whether or not the one that ends there is an avenue.
    for (const stem of [STREET, AVENUE]) expect(first([[0, 300, stem], [-300, 0, STREET], [300, 0, STREET]])[0]).toEqual([1, 2]);
    // Two alike: the busier.
    expect(first(FOUR(STREET, STREET), (i) => (i >= 2 ? 100 : 1))[0]).toEqual([2, 3]);
    expect(first(FOUR(STREET, STREET), (i) => (i < 2 ? 100 : 1))[0]).toEqual([0, 1]);
    // Every pair at a crossing, the two straight ones first.
    const all = first(FOUR(STREET, STREET));
    expect(all).toHaveLength(6);
    expect(all.slice(0, 2)).toEqual([[0, 1], [2, 3]]);
  });

  it("leaves out a pair traffic cannot drive through", () => {
    // Every one-way here runs out from the node, so none of them meets another end to end.
    const pairs = first([[-300, 0, ONE_WAY], [300, 0, ONE_WAY], [0, 300, STREET]]);
    expect(pairs).toEqual([[0, 2], [1, 2]]);
  });

  it("numbers directions once round the turn", () => {
    const at = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([x, z]) => wayNumber(x as number, z as number));
    expect(at).toEqual([0, 128, 256, 384, 512, 640, 768, 896]);
    expect(wayNumber(300, 0.0001)).toBe(0);
    expect(wayNumber(300, -0.0001)).toBe(1023);
  });
});

describe("the main road command (M6-25)", () => {
  it("gives a junction a main road and moves it to another, and lights replace it", () => {
    const state = createBareState(1);
    const { node, segs } = meet(state.roads, FOUR(STREET, AVENUE));
    expect(mainRoadAt(state.roads, node)).toBeNull();
    expect(giveWay(state, node)).toBeNull();
    expect(junctionTypeOf(state.roads, node)).toBe("mainRoad");
    expect(mainRoadAt(state.roads, node)).toEqual([segs[2], segs[3]]);
    expect(checkRoadNetwork(state.roads)).toBeNull();
    expect(state.logSpent).toEqual([0]);
    // Either order names the same road. Round the corner is another.
    expect(giveWay(state, node, [segs[3] as number, segs[2] as number])).toMatch(/already has that main road/);
    expect(giveWay(state, node, [segs[3] as number, segs[0] as number])).toBeNull();
    expect(mainRoadAt(state.roads, node)).toEqual([segs[0], segs[3]]);
    expect(send(state, "SetJunction", { node, type: "signals" })).toBeNull();
    expect((state.roads.nodeFlags[node] as number) & NODE_CHOICE).toBe(NODE_SIGNALS);
  });

  it("refuses roads that are not two at the junction that traffic drives through", () => {
    const state = createBareState(1);
    const { node, segs } = meet(state.roads, [[-300, 0, ONE_WAY], [300, 0, ONE_WAY], [0, 300, STREET]]);
    const other = meet(state.roads, FOUR(STREET, STREET), 3000, 3000).segs[0] as number;
    const [a, b] = segs as [number, number, number];
    for (const main of [[a], [a, a], [a, b, other], "x", [a, 0.5], null]) expect(send(state, "SetJunction", { node, type: "mainRoad", main }), JSON.stringify(main)).toMatch(/payload\.main/);
    for (const main of [[a, b], [a, other], [a, 9999]]) expect(giveWay(state, node, main), JSON.stringify(main)).toMatch(/can't drive through/);
    expect((state.roads.nodeFlags[node] as number) & NODE_CHOICE).toBe(0);
  });

  it("keeps the main road through an upgrade and a split, and picks again when one of its roads goes", () => {
    const state = createBareState(1);
    fundCity(state, 1_000_000_000);
    const net = state.roads;
    const { node, segs } = meet(net, FOUR(STREET, STREET), 4500, 4500);
    const [west, east, north, south] = segs as [number, number, number, number];
    expect(giveWay(state, node, [north, east])).toBeNull();
    expect(send(state, "UpgradeRoad", { segments: [west], type: "avenue" })).toBeNull();
    expect(mainRoadAt(net, node)).toEqual([east, north]);
    // A street across the east road splits it: the piece at the junction is the main road, whatever its id.
    expect(send(state, "BuildRoad", { from: { x: 4600, z: 4400 }, to: { x: 4600, z: 4600 }, type: "street" })).toBeNull();
    const main = mainRoadAt(net, node) as readonly number[];
    expect(main).toContain(north);
    const piece = main.find((seg) => seg !== north) as number;
    expect(Math.max(net.nodeX[net.segA[piece] as number] as number, net.nodeX[net.segB[piece] as number] as number)).toBe(4600);
    // Without the north road it is the one that runs straight on; undo brings the choice back.
    expect(send(state, "BulldozeRoad", { segments: [north] })).toBeNull();
    expect(junctionTypeOf(net, node)).toBe("mainRoad");
    expect(mainRoadAt(net, node)?.slice().sort()).toEqual([west, piece].sort());
    expect(send(state, "Undo", null)).toBeNull();
    expect(mainRoadAt(net, node)?.slice().sort()).toEqual([north, piece].sort());
    expect(south).not.toBe(NONE);
  });

  it("is undone a step at a time, survives a save, and replays to the same hash", () => {
    const start = createBareState(1);
    const { node, segs } = meet(start.roads, FOUR(STREET, STREET));
    const state = cloneState(start);
    giveWay(state, node, [segs[0] as number, segs[1] as number]);
    giveWay(state, node, [segs[2] as number, segs[3] as number]);
    const loaded = deserialize(serialize(state)).state;
    expect(hashState(loaded)).toBe(hashState(state));
    expect(mainRoadAt(loaded.roads, node)).toEqual([segs[2], segs[3]]);
    expect(send(loaded, "Undo", null)).toBeNull();
    expect(mainRoadAt(loaded.roads, node)).toEqual([segs[0], segs[1]]);
    expect(send(loaded, "Undo", null)).toBeNull();
    expect(junctionTypeOf(loaded.roads, node)).toBe("priority");
    for (let k = 0; k < 20; k++) step(state);
    expect(hashState(replayFrom(cloneState(start), state.log, state.tick))).toBe(hashState(state));
  });

  it("refuses a save whose main road is not two directions, and opens a version 63 one with every junction as it was", () => {
    const state = createBareState(1);
    const { node } = meet(state.roads, FOUR(STREET, STREET));
    giveWay(state, node);
    for (const flags of [NODE_SIGNALS, 0]) {
      const odd = cloneState(state);
      odd.roads.nodeFlags[node] = flags === 0 ? (odd.roads.nodeFlags[node] as number) & ~NODE_MAIN_WAYS : (odd.roads.nodeFlags[node] as number) | flags;
      expect(checkRoadNetwork(odd.roads)).toMatch(/bad flags/);
    }
    expect(() => setNodeChoice(state.roads, node, NODE_MAIN_ROAD)).toThrow(/bad junction choice/);
    const before = createBareState(1);
    const lights = meet(before.roads, FOUR(STREET, STREET)).node;
    send(before, "SetJunction", { node: lights, type: "signals" });
    const old = { ...before, version: 63, roads: { ...before.roads, nodeFlags: Uint8Array.from(before.roads.nodeFlags) } };
    const opened = migrateState(old as never);
    expect(opened.roads.nodeFlags).toEqual(before.roads.nodeFlags);
    expect(junctionTypeOf(opened.roads, lights)).toBe("signals");
  });
});

describe("what a main road costs (M6-25)", () => {
  it("charges the roads that yield and not the main road, in every graph", () => {
    const state = createBareState(1);
    const net = state.roads;
    const { node, segs } = meet(net, FOUR(STREET, STREET));
    congestedGraphOf(net);
    giveWay(state, node, [segs[0] as number, segs[3] as number]);
    expect(segs.map((seg) => junctionDelayFrom(net, node, seg))).toEqual([0, SIDE, SIDE, 0]);
    expect(congestedGraphOf(net).edgeTime).toEqual(buildCongestedGraph(net).edgeTime);
    const work = prepareAssignment(assignmentInput(state, [MORNING]));
    const cost = passCosts(work);
    const basis = congestedBasis(state);
    const { rows } = work;
    for (let w = 0; w < rows.to.length; w++) {
      const seg = rows.seg[w] as number;
      const into = rows.to[w] === node;
      const edge = rows.edge[w] as number;
      const wait = into && (seg === segs[1] || seg === segs[2]) ? SIDE : 0;
      expect(cost[w], `way ${w}`).toBe(routeSteps((work.input.time[edge] as number) + wait));
      // The travel table's copy has the same, to the float32 it is kept in.
      expect(basis[edge]).toBeCloseTo((work.input.time[edge] as number) + wait, 3);
    }
  });

  it("lets a car follow the main road round a corner free, and prices a left off it and one onto it", () => {
    const state = createBareState(1);
    const { node, segs } = meet(state.roads, FOUR(STREET, STREET));
    const turn = (work: AssignmentWork, from: number, to: number): number => {
      const { rows } = work;
      const cost = passTurns(work);
      const w = rows.seg.findIndex((seg, k) => seg === from && rows.to[k] === node);
      for (let v = rows.first[node] as number; v < (rows.first[node + 1] as number); v++) if (rows.seg[v] === to) return cost[(rows.turnFirst[w] as number) + v - (rows.first[node] as number)] as number;
      throw new Error("no such turn");
    };
    const [west, east, north, south] = segs as [number, number, number, number];
    const steps = (seconds: number) => (seconds === 0 ? 0 : routeSteps(seconds));
    giveWay(state, node, [west, east]);
    let work = prepareAssignment(assignmentInput(state, [MORNING]));
    // Eastbound: a left goes north, toward -z.
    expect([east, south, north].map((to) => turn(work, west, to))).toEqual([0, 0, steps(SIDE * leftOff.value)]);
    // Out of the south road: a left goes west.
    const { left } = TRAFFIC_BALANCE.junctions.turnFactor.mainRoad.values;
    expect([north, east, west].map((to) => turn(work, south, to))).toEqual([0, 0, steps(SIDE * (left - 1))]);
    // Now the main road comes from the west and turns north: that left is free, and straight on leaves it.
    giveWay(state, node, [west, north]);
    work = prepareAssignment(assignmentInput(state, [MORNING]));
    expect([north, east, south].map((to) => turn(work, west, to))).toEqual([0, 0, 0]);
  });

  /** The load of `main` and `side` of capacity on each way into a crossing whose main road is of type `type`. */
  const loadAt = (type: number, main: number, side: number): number => {
    const { roads: net } = createBareState(1);
    const { node, segs } = meet(net, FOUR(type, STREET));
    const hours = TRAFFIC_BALANCE.periods.hours.morningPeak;
    return mainRoadLoad(net, node, [segs[0] as number, segs[1] as number], MORNING, (seg) => (segs.indexOf(seg) < 2 ? main * (type === AVENUE ? 2 : 1) : side) * 800 * hours);
  };

  it("makes the side roads wait longer the busier the main road is, the wider it is, and the busier they are", () => {
    const wait = (load: number) => SIDE * loadFactor("mainRoad", load);
    expect(wait(loadAt(STREET, 0, 0))).toBe(SIDE);
    const waits = [0.1, 0.3, 0.5, 0.7, 0.9].map((main) => wait(loadAt(STREET, main, 0.1)));
    for (let i = 1; i < waits.length; i++) expect(waits[i]).toBeGreaterThan(waits[i - 1] as number);
    expect(waits.at(-1)).toBeGreaterThan(5 * (waits[0] as number));
    expect(wait(loadAt(AVENUE, 0.4, 0.1))).toBeGreaterThan(wait(loadAt(STREET, 0.4, 0.1)));
    expect(wait(loadAt(STREET, 0.4, 0.4))).toBeGreaterThan(wait(loadAt(STREET, 0.4, 0.1)));
    // The top of the curve fits the 16 bits state keeps.
    const top = loadFactor("mainRoad", 100);
    expect(1 + packFactor(top) / FACTOR_STEPS).toBe(top);
  });

  it("leaves each of the three choices the cheapest at some junction", () => {
    // Seconds the average car loses at a crossing of two streets at these shares of capacity.
    const best = (main: number, side: number) => {
      const mean = (main + side) / 2;
      const flat = (type: "signals" | "priority") => TRAFFIC_BALANCE.junctions.delaySeconds[type].value * loadFactor(type, mean);
      const all = { signals: flat("signals"), priority: flat("priority"), mainRoad: (SIDE * loadFactor("mainRoad", loadAt(STREET, main, side)) * side) / (main + side) };
      return (Object.keys(all) as (keyof typeof all)[]).sort((a, b) => all[a] - all[b])[0];
    };
    // Quiet and alike.
    for (const load of [0.05, 0.1, 0.2, 0.3]) expect(best(load, load), `${load} each`).toBe("priority");
    // One road with most of the cars.
    for (const main of [0.2, 0.4, 0.6, 0.9]) expect(best(main, 0.05), `${main} against 0.05`).toBe("mainRoad");
    // Both busy.
    for (const [main, side] of [[0.4, 0.4], [0.6, 0.5], [0.9, 0.4], [1, 1]] as const) expect(best(main, side), `${main} against ${side}`).toBe("signals");
  });
});

/** Two routes of equal length from A to B, north and south of them, each across a street that C to D and E to F drive along. */
function twoRoutes(net: RoadNetwork) {
  const at = (x: number, z: number) => addNode(net, x, z, 0);
  const [a, b] = [at(125, 1125), at(2125, 1125)];
  const [n0, north, n1] = [at(125, 900), at(1125, 900), at(2125, 900)];
  const [s0, south, s1] = [at(125, 1350), at(1125, 1350), at(2125, 1350)];
  const run = (nodes: number[]) => nodes.slice(1).map((n, i) => addSegment(net, nodes[i] as number, n, { type: STREET }));
  const northSegs = run([a, n0, north, n1, b]);
  const southSegs = run([a, s0, south, s1, b]);
  const cross = run([at(1125, 600), north, at(1125, 1100)]);
  run([south, at(1125, 1600)]);
  addSegment(net, at(1375, 1600), south, { type: STREET });
  return { north, south, northSegs, southSegs, cross, a: trafficZoneAt(125, 1125), b: trafficZoneAt(2125, 1125), c: trafficZoneAt(1125, 600), d: trafficZoneAt(1125, 1100) };
}

describe("a main road in the traffic (M6-25)", () => {
  function northShare(main: "along" | "across" | null, crossing: number): number {
    const state = createBareState(1);
    const town = twoRoutes(state.roads);
    const table = pairs([{ from: town.a, to: town.b, cars: 300 }, { from: town.c, to: town.d, cars: crossing }]);
    for (let k = 0; k < 6; k++) day(state, table);
    if (main) expect(giveWay(state, town.north, main === "along" ? town.northSegs.slice(1, 3) : town.cross)).toBeNull();
    for (let k = 0; k < 6; k++) day(state, table);
    const n = trafficVolume(state, town.northSegs[1] as number, MORNING, FORWARD);
    return n / (n + trafficVolume(state, town.southSegs[1] as number, MORNING, FORWARD));
  }

  it("draws traffic to the route that has the way, and off one that must yield to a busy road", () => {
    expect(northShare("along", 3000)).toBeGreaterThan(0.9);
    expect(northShare("across", 3000)).toBeLessThan(0.1);
  });

  it("has its new wait at once, as the tool said it would be", () => {
    const state = createBareState(1);
    const town = twoRoutes(state.roads);
    const table = pairs([{ from: town.a, to: town.b, cars: 300 }, { from: town.c, to: town.d, cars: 3000 }]);
    day(state, table);
    const offer = junctionSwitchAt(state, town.north, MORNING);
    expect(offer).toMatchObject({ type: "priority", main: null });
    // The busier of two streets alike comes first.
    const [across] = offer?.mains ?? [];
    expect(across?.road).toEqual(town.cross);
    expect(across?.side).toBeGreaterThan(SIDE);
    expect(offer?.seconds.mainRoad).toBe(across?.average);
    expect(giveWay(state, town.north, across?.road)).toBeNull();
    const now = junctionDelayAt(state, town.north, MORNING);
    expect(now?.type).toBe("mainRoad");
    expect(now?.seconds).toBeCloseTo(across?.side ?? -1, 1);
    expect(junctionSwitchAt(state, town.north, MORNING)?.main).toEqual(town.cross);
  });

  it("lands the factor of the main road it has now, and a travel table read part way through agrees", () => {
    const state = createBareState(1);
    const town = twoRoutes(state.roads);
    const table = pairs([{ from: town.a, to: town.b, cars: 300 }, { from: town.c, to: town.d, cars: 3000 }]);
    giveWay(state, town.north, town.northSegs.slice(1, 3));
    const work = job(state, table);
    expect(giveWay(state, town.north, town.cross)).toBeNull();
    state.jobs = { ...state.jobs, flight: [{ id: 1, kind: "assignment", start: work.output.start[0] as number, land: state.tick - 1, output: work.output }] } as unknown as SimState["jobs"];
    const whole = cloneState(state);
    applyAssignment(whole, work.output);
    const volumes = (seg: number, dir: number) => (trafficHolds(whole.traffic, seg) ? trafficVolume(whole, seg, MORNING, dir) : null);
    const factor = junctionFactorOf(whole.roads, town.north, MORNING, volumes);
    expect(factor).toBeGreaterThan(1.2);
    expect(factorAt(whole.traffic.junctionFactor, town.north, P, MORNING)).toBe(1 + packFactor(factor) / FACTOR_STEPS);
    // A job that starts now works out the same.
    day(whole, table);
    expect(factorAt(whole.traffic.junctionFactor, town.north, P, MORNING)).toBeGreaterThan(1.2);
    applyAssignment((applyAssignmentPart(state, work.output, 0, 4), cloneState(state)), work.output);
    const again = cloneState(state);
    applyAssignment(again, work.output);
    expect(landingBasis(state, tableDelays(state))).toEqual(congestedBasis(again));
  });

  /** Each node's delay as the travel table keeps it: 0 with a main road. */
  const tableDelays = (state: SimState) => junctionDelays(state.roads).map((s, node) => (mainRoadAt(state.roads, node) ? 0 : s));

  it("moves the travel table, which ends as a fresh city's", () => {
    const state = createBareState(1);
    const { node, segs } = meet(state.roads, FOUR(STREET, STREET));
    prepareTravelTimes(state);
    const before = readableTravelTimes(state)?.table.slice();
    expect(giveWay(state, node, [segs[0] as number, segs[1] as number])).toBeNull();
    for (let k = 0; k < 200 && !travelTimesReady(state); k++) step(state);
    const after = readableTravelTimes(state)?.table.slice();
    expect(after).not.toEqual(before);
    const fresh = cloneState(state);
    prepareTravelTimes(fresh);
    expect(after).toEqual(readableTravelTimes(fresh)?.table.slice());
    // A copy with no congested times yet reads the same waits.
    const bare = cloneState(state);
    bare.travelBasis = null;
    prepareTravelTimes(bare);
    expect(after).toEqual(readableTravelTimes(bare)?.table.slice());
    expect(segmentsAt(state.roads, node)).toHaveLength(4);
  });
});
