// M5.7-20 (#1031): the player switches a junction between traffic lights and
// yield signs. The choice is two bits of the node's flags, everything that
// asks a junction's type follows it, and yield signs have a curve of their
// own, so each control is the better one somewhere.

import { describe, expect, it } from "vitest";
import { NODE_CHOICE, NODE_SIGNALS, NODE_SWITCHED, NODE_YIELDS, addNode, addSegment, checkRoadNetwork, setNodeChoice, type RoadNetwork } from "../src/roads/network";
import { roadTypeIndex } from "../src/roads/balance";
import { applyRoadDelta, drainRoadChanges, encodeRoadDelta, recordRoadChanges } from "../src/roads/delta";
import { buildCongestedGraph, congestedGraphOf, junctionTypeByRoads, junctionTypeOf } from "../src/roads/junctions";
import { cloneState, createBareState, type SimState } from "../src/state";
import { deserialize, hashState, migrateState, replayFrom, serialize, step } from "../src/index";
import { submit } from "./seen-ends";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, applyAssignmentPart, landingBasis, assignPeriod, assignmentInput, countShopping, junctionDelays, prepareAssignment, type AssignmentWork } from "../src/traffic/assign";
import { FACTOR_STEPS, factorAt, junctionDelayAt, junctionLoadAt, junctionSwitchAt, loadFactor, packFactor } from "../src/traffic/junction-load";
import { FORWARD, MORNING_PEAK, TRAFFIC_PERIODS, trafficVolume } from "../src/traffic/traffic";
import { CAR_UNITS, type ClassTrips, type TripTable, noWalking } from "../src/traffic/trips";
import { TRAFFIC_ZONES, trafficZoneAt } from "../src/traffic/zones";
import { congestedBasis, prepareTravelTimes, readableTravelTimes, travelTimesReady } from "../src/travel-times";

const STREET = roadTypeIndex("street");
const AVENUE = roadTypeIndex("avenue");
const HIGHWAY = roadTypeIndex("highway");
const P = TRAFFIC_PERIODS;
const MORNING = MORNING_PEAK;
const SECONDS = TRAFFIC_BALANCE.junctions.delaySeconds;

/** Four roads of `type` meeting at a node, which is returned. */
function crossing(net: RoadNetwork, type: number, x = 1500, z = 1500): number {
  const centre = addNode(net, x, z, 0);
  for (const [dx, dz] of [[-300, 0], [300, 0], [0, -300], [0, 300]] as const) addSegment(net, centre, addNode(net, x + dx, z + dz, 0), { type });
  return centre;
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

const choiceAt = (state: SimState, node: number) => (state.roads.nodeFlags[node] ?? 0) & NODE_CHOICE;

describe("the SetJunction command (#1031)", () => {
  it("takes the lights off an avenue crossing and puts lights on a street crossing, and back", () => {
    const state = createBareState(1);
    const avenue = crossing(state.roads, AVENUE);
    const street = crossing(state.roads, STREET, 3000, 3000);
    expect(junctionTypeOf(state.roads, avenue)).toBe("signals");
    expect(junctionTypeOf(state.roads, street)).toBe("priority");
    expect(send(state, "SetJunction", { node: avenue, type: "priority" })).toBeNull();
    expect(send(state, "SetJunction", { node: street, type: "signals" })).toBeNull();
    expect(junctionTypeOf(state.roads, avenue)).toBe("priority");
    expect(junctionTypeOf(state.roads, street)).toBe("signals");
    // What the roads make of them has not moved, and neither cost anything.
    expect(junctionTypeByRoads(state.roads, avenue)).toBe("signals");
    expect(state.logSpent).toEqual([0, 0]);
    expect(checkRoadNetwork(state.roads)).toBeNull();
    // The delay every router reads follows.
    expect(junctionDelays(state.roads)[avenue]).toBe(SECONDS.priority.value);
    expect(junctionDelays(state.roads)[street]).toBe(SECONDS.signals.value);
    expect(send(state, "SetJunction", { node: avenue, type: "signals" })).toBeNull();
    expect(junctionTypeOf(state.roads, avenue)).toBe("signals");
  });

  it("refuses what is no junction to switch, and one that has the control already", () => {
    const state = createBareState(1);
    const net = state.roads;
    const avenue = crossing(net, AVENUE);
    const merge = crossing(net, HIGHWAY, 3000, 3000);
    const end = net.segB[net.nodeFirstSeg[avenue] as number] as number;
    expect(send(state, "SetJunction", { node: avenue, type: "signals" })).toMatch(/already has traffic lights/);
    expect(send(state, "SetJunction", { node: merge, type: "signals" })).toMatch(/highway merge/);
    expect(send(state, "SetJunction", { node: end, type: "signals" })).toMatch(/three or more roads/);
    expect(send(state, "SetJunction", { node: 999, type: "signals" })).toMatch(/changed after you picked it/);
    expect(send(state, "SetJunction", { node: avenue, x: 1501, z: 1500, type: "priority" })).toMatch(/changed after you picked it/);
    expect(send(state, "SetJunction", { node: avenue, x: null, type: "priority" })).toMatch(/payload\.x/);
    for (const payload of [null, {}, { node: -1, type: "signals" }, { node: 1.5, type: "signals" }]) expect(send(state, "SetJunction", payload)).toMatch(/payload\.node/);
    for (const type of ["merge", "none", 1, undefined]) expect(send(state, "SetJunction", { node: avenue, type })).toMatch(/payload\.type/);
    expect(choiceAt(state, avenue)).toBe(0);
  });

  it("keeps the choice while the junction stands, and lets go of it with the node", () => {
    const state = createBareState(1);
    const net = state.roads;
    const street = crossing(net, STREET);
    expect(send(state, "SetJunction", { node: street, type: "signals" })).toBeNull();
    const arms = [...Array(net.segFlags.length).keys()];
    // Down to two roads there is no junction to control; with the road back, the lights are too.
    expect(send(state, "BulldozeRoad", { segments: arms.slice(0, 2) })).toBeNull();
    expect(junctionTypeOf(net, street)).toBe("none");
    expect(send(state, "Undo", null)).toBeNull();
    expect(junctionTypeOf(net, street)).toBe("signals");
    expect(send(state, "BulldozeRoad", { segments: arms })).toBeNull();
    expect(choiceAt(state, street)).toBe(0);
    // Undo brings the node back with the choice it had.
    expect(send(state, "Undo", null)).toBeNull();
    expect(junctionTypeOf(net, street)).toBe("signals");
  });

  it("is undone on its own, before the road built ahead of it, and not once another player has switched it again", () => {
    const state = createBareState(1);
    const node = crossing(state.roads, AVENUE);
    const before = state.roads.nodeFlags.slice();
    expect(send(state, "SetJunction", { node, type: "priority" })).toBeNull();
    expect(state.undo.at(-1)?.type).toBe("SetJunction");
    // The record survives a save.
    const loaded = deserialize(serialize(state)).state;
    expect(hashState(loaded)).toBe(hashState(state));
    expect(send(loaded, "Undo", null)).toBeNull();
    // As it was but for the mark a landing looks for.
    expect(loaded.roads.nodeFlags.map((f) => f & ~NODE_SWITCHED)).toEqual(before);
    expect(loaded.undo).toEqual([]);
    expect(send(state, "SetJunction", { node, type: "signals" }, "p2")).toBeNull();
    expect(send(state, "Undo", null)).toMatch(/changed or removed that junction/);
  });

  it("gives the same hash from its log, and every derived reader agrees with one built afresh", () => {
    const start = createBareState(1);
    const node = crossing(start.roads, AVENUE);
    const state = cloneState(start);
    congestedGraphOf(state.roads);
    send(state, "SetJunction", { node, type: "priority" });
    expect(congestedGraphOf(state.roads).edgeTime).toEqual(buildCongestedGraph(state.roads).edgeTime);
    send(state, "Undo", null);
    expect(congestedGraphOf(state.roads).edgeTime).toEqual(buildCongestedGraph(state.roads).edgeTime);
    send(state, "SetJunction", { node, type: "priority" });
    for (let k = 0; k < 20; k++) step(state);
    expect(hashState(replayFrom(cloneState(start), state.log, state.tick))).toBe(hashState(state));
  });

  it("moves the travel table, which ends as a fresh city's", () => {
    const state = createBareState(1);
    const net = state.roads;
    // One avenue crossing between two zones: every trip through it pays its delay.
    const node = crossing(net, AVENUE);
    prepareTravelTimes(state);
    const before = readableTravelTimes(state)?.table.slice();
    expect(send(state, "SetJunction", { node, type: "priority" })).toBeNull();
    for (let k = 0; k < 200 && !travelTimesReady(state); k++) step(state);
    const after = readableTravelTimes(state)?.table.slice();
    expect(after).not.toEqual(before);
    const fresh = cloneState(state);
    prepareTravelTimes(fresh);
    expect(after).toEqual(readableTravelTimes(fresh)?.table.slice());
  });

  it("reaches a client's copy as a road delta, with its roads' chunks to draw again and its congested graph", () => {
    const state = createBareState(1);
    const node = crossing(state.roads, AVENUE);
    recordRoadChanges(state.roads);
    drainRoadChanges(state.roads);
    const copy = cloneState(state).roads;
    congestedGraphOf(copy);
    send(state, "SetJunction", { node, type: "priority" });
    const changes = drainRoadChanges(state.roads);
    expect(changes?.nodes).toEqual([node]);
    const chunks = applyRoadDelta(copy, encodeRoadDelta(state.roads, changes as NonNullable<typeof changes>));
    expect(Array.isArray(chunks) && chunks.length).toBeGreaterThan(0);
    expect(junctionTypeOf(copy, node)).toBe("priority");
    expect(congestedGraphOf(copy).edgeTime).toEqual(buildCongestedGraph(state.roads).edgeTime);
  });

  it("refuses a save whose junction has both choices, or an undo record with a choice there is none of", () => {
    const state = createBareState(1);
    const node = crossing(state.roads, AVENUE);
    send(state, "SetJunction", { node, type: "priority" });
    const both = cloneState(state);
    both.roads.nodeFlags[node] = (both.roads.nodeFlags[node] as number) | NODE_SIGNALS | NODE_YIELDS;
    expect(checkRoadNetwork(both.roads)).toMatch(/bad flags/);
    const odd = cloneState(state);
    ((odd.undo[0] as unknown as { ops: { to: number }[] }).ops[0] as { to: number }).to = NODE_CHOICE;
    expect(() => deserialize(serialize(odd))).toThrow();
    expect(() => setNodeChoice(state.roads, node, NODE_CHOICE)).toThrow(/bad junction choice/);
  });
});

describe("yield signs' own curve (#1031)", () => {
  const cost = (type: "signals" | "priority", load: number) => SECONDS[type].value * loadFactor(type, load);

  it("makes yield signs the quicker at a quiet junction and much the slower at a busy one, whatever the load past it", () => {
    for (const load of [0, 0.1, 0.2, 0.3, 0.35]) expect(cost("priority", load), `load ${load}`).toBeLessThan(cost("signals", load));
    for (const load of [0.45, 0.6, 0.8, 1, 1.2, 3]) expect(cost("priority", load), `load ${load}`).toBeGreaterThan(cost("signals", load) * 1.4);
  });

  it("fits what state keeps of a factor", () => {
    for (const type of ["signals", "priority", "merge", "roundabout"] as const) {
      const top = loadFactor(type, 100);
      expect(1 + packFactor(top) / FACTOR_STEPS).toBe(top);
    }
    expect(loadFactor("none", 5)).toBe(1);
  });

  it("opens a version 59 save with its factors in the new steps and no junction switched", () => {
    const state = createBareState(1);
    const node = crossing(state.roads, AVENUE);
    const junctionFactor = Uint16Array.of(0, 4096, 4097, 4098, 32768, 0xffff, 1, 2);
    const old = { ...state, version: 59, traffic: { ...state.traffic, junctionFactor, routedFactor: junctionFactor.slice() } };
    const migrated = migrateState(old as never);
    expect(Array.from(migrated.traffic.junctionFactor)).toEqual([0, 1024, 1024, 1025, 8192, 16384, 0, 1]);
    expect(migrated.traffic.routedFactor).toEqual(migrated.traffic.junctionFactor);
    expect(junctionTypeOf(migrated.roads, node)).toBe("signals");
    // The old steps are not written over.
    expect(junctionFactor[1]).toBe(4096);
  });
});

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

/** Two routes of equal length from A to B, each through a signal where an avenue crosses or ends; C to D drives across the north one. */
function twoRoutes(net: RoadNetwork) {
  const at = (x: number, z: number) => addNode(net, x, z, 0);
  const [a, b] = [at(125, 1125), at(2125, 1125)];
  const [n0, north, n1] = [at(125, 900), at(1125, 900), at(2125, 900)];
  const [s0, south, s1] = [at(125, 1350), at(1125, 1350), at(2125, 1350)];
  const run = (nodes: number[]) => nodes.slice(1).map((n, i) => addSegment(net, nodes[i] as number, n, { type: STREET }));
  const northSegs = run([a, n0, north, n1, b]);
  const southSegs = run([a, s0, south, s1, b]);
  addSegment(net, at(1125, 600), north, { type: AVENUE });
  addSegment(net, north, at(1125, 1100), { type: AVENUE });
  addSegment(net, south, at(1125, 1600), { type: AVENUE });
  return { north, south, northSegs, southSegs, a: trafficZoneAt(125, 1125), b: trafficZoneAt(2125, 1125), c: trafficZoneAt(1125, 600), d: trafficZoneAt(1125, 1100) };
}

describe("a switched junction in the traffic (#1031)", () => {
  /** The share of A to B that takes the north route after the north junction is given `type` and `days` more jobs land, with `cross` cars crossing it. */
  function northShare(type: "signals" | "priority", cross: number): number {
    const state = createBareState(1);
    const town = twoRoutes(state.roads);
    const table = pairs([{ from: town.a, to: town.b, cars: 300 }, { from: town.c, to: town.d, cars: cross }]);
    for (let k = 0; k < 6; k++) day(state, table);
    if (type === "priority") expect(send(state, "SetJunction", { node: town.north, type })).toBeNull();
    for (let k = 0; k < 6; k++) day(state, table);
    const n = trafficVolume(state, town.northSegs[1] as number, MORNING, FORWARD);
    return n / (n + trafficVolume(state, town.southSegs[1] as number, MORNING, FORWARD));
  }

  it("draws traffic to a quiet junction that loses its lights, and drives it from a busy one", () => {
    expect(northShare("priority", 1)).toBeGreaterThan(0.9);
    expect(northShare("signals", 1)).toBeLessThan(0.9);
    // Busy enough that yield signs lose, on roads that carry the crossing traffic with room to spare.
    expect(northShare("priority", 9000)).toBeLessThan(0.1);
  });

  it("has its new delay at once from the traffic it carries, matching what both choices were said to cost", () => {
    const state = createBareState(1);
    const town = twoRoutes(state.roads);
    const table = pairs([{ from: town.c, to: town.d, cars: 8000 }]);
    day(state, table);
    const load = junctionLoadAt(state, town.north, MORNING);
    expect(load).toBeGreaterThan(0.2);
    const offer = junctionSwitchAt(state, town.north, MORNING);
    expect(offer?.type).toBe("signals");
    expect(offer?.seconds.signals).toBeCloseTo(junctionDelayAt(state, town.north, MORNING)?.seconds ?? -1, 1);
    expect(send(state, "SetJunction", { node: town.north, type: "priority" })).toBeNull();
    expect(junctionDelayAt(state, town.north, MORNING)).toMatchObject({ type: "priority" });
    expect(junctionDelayAt(state, town.north, MORNING)?.seconds).toBeCloseTo(offer?.seconds.priority ?? -1, 1);
    // The figures of its roads stand, the blend starts again, and the other junction is as it was.
    expect(junctionLoadAt(state, town.north, MORNING)).toBe(load);
    expect(Array.from(state.traffic.blendAge)).toEqual([0, 0, 0, 0]);
    expect(state.traffic.blendFrom).toBe(state.tick - 1);
    expect(junctionSwitchAt(state, town.a, MORNING)).toBeNull();
  });

  it("lands the factor of the type it has now when it was switched while the job ran", () => {
    const state = createBareState(1);
    const town = twoRoutes(state.roads);
    const table = pairs([{ from: town.c, to: town.d, cars: 8000 }]);
    const work = job(state, table);
    expect(send(state, "SetJunction", { node: town.north, type: "priority" })).toBeNull();
    applyAssignment(state, work.output);
    const load = junctionLoadAt(state, town.north, MORNING);
    expect(load).toBeGreaterThan(0.2);
    expect(factorAt(state.traffic.junctionFactor, town.north, P, MORNING)).toBe(1 + packFactor(loadFactor("priority", load)) / FACTOR_STEPS);
    // The pass routed at no load, and the pass before the change does not age the blend.
    expect(factorAt(state.traffic.routedFactor, town.north, P, MORNING)).toBe(1);
    expect(Array.from(state.traffic.blendAge)).toEqual([0, 0, 0, 0]);
  });

  it("lands the factor of the type it has now when a switch was undone while the job ran", () => {
    const state = createBareState(1);
    const town = twoRoutes(state.roads);
    const table = pairs([{ from: town.c, to: town.d, cars: 8000 }]);
    expect(send(state, "SetJunction", { node: town.north, type: "priority" })).toBeNull();
    const work = job(state, table);
    expect(send(state, "Undo", null)).toBeNull();
    expect(junctionTypeOf(state.roads, town.north)).toBe("signals");
    applyAssignment(state, work.output);
    const load = junctionLoadAt(state, town.north, MORNING);
    expect(loadFactor("priority", load)).toBeGreaterThan(1.2 * loadFactor("signals", load));
    expect(factorAt(state.traffic.junctionFactor, town.north, P, MORNING)).toBe(1 + packFactor(loadFactor("signals", load)) / FACTOR_STEPS);
  });

  it("gives a travel table rebuilt part way through a landing the times the whole landing leaves", () => {
    for (const undone of [false, true]) {
      const state = createBareState(1);
      const town = twoRoutes(state.roads);
      const table = pairs([{ from: town.c, to: town.d, cars: 8000 }]);
      if (undone) send(state, "SetJunction", { node: town.north, type: "priority" });
      const work = job(state, table);
      expect(undone ? send(state, "Undo", null) : send(state, "SetJunction", { node: town.north, type: "priority" })).toBeNull();
      state.jobs = { ...state.jobs, flight: [{ id: 1, kind: "assignment", start: work.output.start[0] as number, land: state.tick - 1, output: work.output }] } as unknown as SimState["jobs"];
      const whole = cloneState(state);
      applyAssignment(whole, work.output);
      applyAssignmentPart(state, work.output, 0, 4);
      const midway = landingBasis(state, junctionDelays(state.roads));
      expect(midway).toEqual(congestedBasis(whole));
    }
  });
});
