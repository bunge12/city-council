// A roundabout's ring (M5.6-11, #822): three built-in road types of a kind
// of their own, one way and never zoned, and the junction type a ring node
// gets where any other road meets it. These tests draw rings by hand, piece
// by piece, as a player can before the roundabout tool (#827) exists.

import { describe, expect, it } from "vitest";
import {
  BUILDING_TYPES,
  HIGHWAY_SIDE,
  RING_GROUND,
  RING_NOT_CUSTOM,
  ROAD_TYPES,
  cellAt,
  cellsSettled,
  createBareState,
  createState,
  findLot,
  isBuilding,
  junctionTypeOf,
  planRoad,
  readBuilding,
  roadTypeIndex,
  step,
  terrainOf,
  unlockMilestone,
  type Command,
  type DroppedCommand,
  type RoadType,
  type SimState,
} from "../src/index";
import { junctionDelaySeconds, congestedGraphOf } from "../src/roads/junctions";
import { addNode, addSegment, isNode, isSegment, nodeIdLimit, segmentIdLimit, type RoadNetwork } from "../src/roads/network";
import { findRoute, freeFlowTime, routingGraphOf } from "../src/roads/routing";
import { addBuilding } from "../src/buildings/buildings";
import { CELL_OPEN } from "../src/zoning/cell-index";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, assignPeriod, assignmentInput, countShopping, passCosts, prepareAssignment, type AssignmentWork } from "../src/traffic/assign";
import { factorAt } from "../src/traffic/junction-load";
import { FORWARD, TRAFFIC_PERIODS, trafficCapacity, trafficVolume } from "../src/traffic/traffic";
import { CAR_UNITS, type ClassTrips, type TripTable, noWalking } from "../src/traffic/trips";
import { TRAFFIC_ZONES, trafficZoneAt } from "../src/traffic/zones";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";

const SEED = 2026;
const HIGHWAYS_OPEN = unlockMilestone("highways") + 1;
const RINGS = ["roundabout1", "roundabout2", "roundabout3"] as const;
const typeOf = (id: string) => ROAD_TYPES[roadTypeIndex(id)] as RoadType;
/** Seed 2026's ground here is gentle enough for a highway (more-road-types.test.ts draws at the same place). */
const CX = 4150;
const CZ = 2500;
/** The smallest ring the build rules allow at a street's 12 m curve radius: eight 45 degree pieces, each a little over `minLength`. */
const SMALLEST = 13.1;

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

function ok(state: SimState, type: string, payload: unknown, playerId = "p1"): void {
  const c = command(type, payload, playerId);
  const result = submit(state, c);
  expect(result, `${type}: ${result.ok ? "" : result.reason}`).toEqual({ ok: true });
  const dropped: DroppedCommand[] = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

function refused(state: SimState, type: string, payload: unknown): string {
  const result = submit(state, command(type, payload));
  if (result.ok) throw new Error(`${type} was accepted`);
  return result.reason;
}

type Point = { x: number; z: number };
/** The point at angle `t` on a circle of radius `r` round (cx, cz), counter-clockwise seen from above (x east, z south). */
const on = (cx: number, cz: number, r: number, t: number): Point => ({ x: cx + r * Math.cos(t), z: cz - r * Math.sin(t) });

/**
 * The pieces of a ring of `n` quadratic curves, counter-clockwise, with
 * centre line radius `r`: each runs between two points on the circle, its
 * control point where the circle's tangents at them meet.
 */
function ringPieces(cx: number, cz: number, r: number, n: number): { from: Point; to: Point; control: Point }[] {
  const half = Math.PI / n;
  return Array.from({ length: n }, (_, i) => {
    const t0 = 2 * half * i;
    return { from: on(cx, cz, r, t0), to: on(cx, cz, r, t0 + 2 * half), control: on(cx, cz, r / Math.cos(half), t0 + half) };
  });
}

/** Draws a ring of `type` by hand, one BuildRoad a piece. */
function drawRing(state: SimState, type: string, r = SMALLEST, n = 8, cx = CX, cz = CZ, playerId = "p1"): void {
  for (const piece of ringPieces(cx, cz, r, n)) ok(state, "BuildRoad", { ...piece, type }, playerId);
}

/** Draws a street (or `type`) out from the ring's point at angle `t` to `length` metres from its centre. */
function arm(state: SimState, t: number, r = SMALLEST, type = "street", length = 150): void {
  ok(state, "BuildRoad", { from: on(CX, CZ, r, t), to: on(CX, CZ, length, t), type });
}

function segmentsOf(net: RoadNetwork, ids: readonly string[]): number[] {
  const types = new Set(ids.map(roadTypeIndex));
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(net); seg++) if (isSegment(net, seg) && types.has(net.segType[seg] ?? -1)) out.push(seg);
  return out;
}

function nodeNear(net: RoadNetwork, p: Point): number {
  let best = -1;
  let bestD = 1;
  for (let node = 0; node < nodeIdLimit(net); node++) {
    if (!isNode(net, node)) continue;
    const d = Math.hypot((net.nodeX[node] ?? 0) - p.x, (net.nodeZ[node] ?? 0) - p.z);
    if (d < bestD) [best, bestD] = [node, d];
  }
  if (best < 0) throw new Error(`no node near ${p.x}, ${p.z}`);
  return best;
}

function city(): SimState {
  return credited(funded(createState(SEED)), HIGHWAYS_OPEN);
}

describe("the three ring types", () => {
  it("append to the built-in list after the M5.6-04 types, in the small class, one way and never zoned, the sidewalk outside", () => {
    expect(RINGS.map(roadTypeIndex)).toEqual([8, 9, 10]);
    RINGS.forEach((id, i) => {
      expect(typeOf(id)).toMatchObject({ class: "small", kind: "roundabout", width: 12, lanes: i + 1, oneWay: true, lanesForward: i + 1, lanesBackward: 0, zonable: false, zoneLeft: false, zoneRight: false, joinsZones: false, roundabout: true, signals: false, priority: false, merge: false });
      // The right of travel is the outside of a counter-clockwise ring: the sidewalk is the row's last slot.
      expect(typeOf(id).slots.at(-1)?.kind).toBe("sidewalk");
      expect(typeOf(id).slots.filter((s) => s.kind === "ringLane").every((s) => "direction" in s && s.direction === "forward")).toBe(true);
    });
    expect(typeOf("roundabout1").slots.map((s) => s.kind)).toEqual(["verge", "shoulder", "ringLane", "sidewalk"]);
    // More lanes carry more and cost more.
    expect(typeOf("roundabout1").buildCostPerMetre).toBeLessThan(typeOf("roundabout2").buildCostPerMetre);
    expect(typeOf("roundabout2").buildCostPerMetre).toBeLessThan(typeOf("roundabout3").buildCostPerMetre);
  });

  it("draw by hand into a ring of one-way pieces, each priced by its slots, that runs counter-clockwise", () => {
    for (const id of RINGS) {
      const state = city();
      const t = typeOf(id);
      // Each piece as it is drawn: the last ends on the first's node.
      for (const piece of ringPieces(CX, CZ, SMALLEST, 8)) {
        const plan = planRoad(state.roads, terrainOf(SEED), { ...piece, type: id });
        if (!plan.ok) throw new Error(plan.reason);
        expect(plan.plan.cost, id).toBe(Math.round(plan.plan.length * t.buildCostPerMetre));
        const before = state.budget.treasury;
        ok(state, "BuildRoad", { ...piece, type: id });
        // Charged at the day's prices, which escalation has moved a hair since tick 0.
        const paid = before - state.budget.treasury;
        expect(paid, id).toBeGreaterThanOrEqual(plan.plan.cost);
        expect(paid, id).toBeLessThan(plan.plan.cost * 1.01);
      }
      const ring = segmentsOf(state.roads, [id]);
      expect(ring.length, id).toBe(8);
      // A quarter of the way round one way, three quarters the other.
      const graph = routingGraphOf(state.roads);
      const east = nodeNear(state.roads, on(CX, CZ, SMALLEST, 0));
      const north = nodeNear(state.roads, on(CX, CZ, SMALLEST, Math.PI / 2));
      const ahead = findRoute(graph, east, north);
      const back = findRoute(graph, north, east);
      if (!ahead.ok || !back.ok) throw new Error("no route round the ring");
      expect(ahead.route.segments.length, id).toBe(2);
      expect(back.route.segments.length, id).toBe(6);
      // A ring piece meets only ring pieces: no junction yet.
      expect(junctionTypeOf(state.roads, east)).toBe("none");
    }
  });

  it("are not a road of the player's own: CreateRoadType refuses a ring lane", () => {
    const state = city();
    expect(refused(state, "CreateRoadType", { name: "My ring", class: "small", slots: ["shoulder", "ringLane-forward", "ringLane-forward", "sidewalk"] })).toBe(RING_NOT_CUSTOM);
  });
});

/** Seconds of junction delay on the quickest route from `from` to `to`: its time less the free-flow time of its segments. */
function delayOf(net: RoadNetwork, from: number, to: number): number {
  const found = findRoute(congestedGraphOf(net), from, to);
  if (!found.ok) throw new Error("no route");
  const { route } = found;
  const free = route.segments.reduce((sum, seg, k) => sum + freeFlowTime(net, seg, route.forward[k] ?? true), 0);
  return route.time - free;
}

describe("a ring node with an arm", () => {
  const RING = junctionDelaySeconds("roundabout");
  const SIGNALS = junctionDelaySeconds("signals");

  it("is a roundabout junction, and a car pays its delay at every ring node with an arm it passes, each turn less than a signal's", () => {
    expect(RING).toBe(TRAFFIC_BALANCE.junctions.delaySeconds.roundabout.value);
    expect(RING).toBeGreaterThan(0);
    // Four arms on the smallest ring, at every other node; five on a ring of ten pieces wide enough for them.
    for (const [arms, r] of [
      [4, SMALLEST],
      [5, 17],
    ] as const) {
      const state = city();
      drawRing(state, "roundabout1", r, 2 * arms);
      const angles = Array.from({ length: arms }, (_, k) => (2 * Math.PI * k) / arms);
      for (const t of angles) arm(state, t, r, "avenue");
      const net = state.roads;
      for (const t of angles) expect(junctionTypeOf(net, nodeNear(net, on(CX, CZ, r, t)))).toBe("roundabout");
      // Between two arms, a joint of two ring pieces is no junction.
      expect(junctionTypeOf(net, nodeNear(net, on(CX, CZ, r, Math.PI / arms)))).toBe("none");
      const ends = angles.map((t) => nodeNear(net, on(CX, CZ, 150, t)));
      for (let a = 0; a < arms; a++) {
        for (let exit = 1; exit < arms; exit++) {
          // The exit-th arm counter-clockwise: the node it enters and every arm's node after it, up to the one it leaves by.
          const delay = delayOf(net, ends[a] as number, ends[(a + exit) % arms] as number);
          expect(delay, `${arms} arms, from ${a}, exit ${exit}`).toBeCloseTo((exit + 1) * RING, 9);
          expect(delay).toBeLessThan(SIGNALS);
        }
      }
    }
  });

  it("takes the ring's junction type even where the arm is a road with signals", () => {
    const state = city();
    drawRing(state, "roundabout2");
    arm(state, 0, SMALLEST, "avenue");
    arm(state, Math.PI, SMALLEST, "street");
    const net = state.roads;
    expect(junctionTypeOf(net, nodeNear(net, on(CX, CZ, SMALLEST, 0)))).toBe("roundabout");
  });

  it("is joined by a highway, a one-way highway or a ramp that ends on it, built, upgraded to or put back by undo (#927)", () => {
    for (const type of ["highway", "highwayOneWay", "highwayRamp"]) {
      const state = city();
      drawRing(state, "roundabout2");
      arm(state, Math.PI, SMALLEST, "street");
      // One leaving the ring's free node, one ending on it, as an off-ramp and an on-ramp would.
      ok(state, "BuildRoad", { from: on(CX, CZ, SMALLEST, Math.PI / 2), to: on(CX, CZ, 400, Math.PI / 2), type });
      ok(state, "BuildRoad", { from: on(CX, CZ, 400, -Math.PI / 2), to: on(CX, CZ, SMALLEST, -Math.PI / 2), type });
      const net = state.roads;
      for (const t of [Math.PI / 2, -Math.PI / 2]) expect(junctionTypeOf(net, nodeNear(net, on(CX, CZ, SMALLEST, t))), type).toBe("roundabout");
      // In by one, round the ring and out by the other, and out by the street.
      const graph = routingGraphOf(net);
      const into = nodeNear(net, on(CX, CZ, 400, -Math.PI / 2));
      expect(findRoute(graph, into, nodeNear(net, on(CX, CZ, 400, Math.PI / 2))).ok, type).toBe(true);
      expect(findRoute(graph, into, nodeNear(net, on(CX, CZ, 150, Math.PI))).ok, type).toBe(true);
      // A street arm upgraded to one is no different.
      ok(state, "UpgradeRoad", { segments: segmentsOf(net, ["street"]), type });
    }
  });

  it("is not passed through by a highway: one ending on a ring node may not carry on from it", () => {
    const state = city();
    drawRing(state, "roundabout2");
    const at = on(CX, CZ, SMALLEST, Math.PI / 2);
    ok(state, "BuildRoad", { from: on(CX, CZ, 400, Math.PI / 2), to: at, type: "highway" });
    // On across the ring's middle, as a highway at grade through a roundabout would run.
    expect(refused(state, "BuildRoad", { from: at, to: on(CX, CZ, 400, -Math.PI / 2), type: "highway" })).toBe(HIGHWAY_SIDE);
  });
});

describe("a ring piece anywhere but a ring node with one arm", () => {
  it("does not swap a crossroads' signals for the ring's delay: a stub keeps the signals, and a street across a ring is priority", () => {
    const state = city();
    // An avenue crossroads, with a ring piece hung off its centre.
    ok(state, "BuildRoad", { from: { x: CX - 150, z: CZ }, to: { x: CX + 150, z: CZ }, type: "avenue" });
    ok(state, "BuildRoad", { from: { x: CX, z: CZ - 150 }, to: { x: CX, z: CZ + 150 }, type: "avenue" });
    const centre = nodeNear(state.roads, { x: CX, z: CZ });
    expect(junctionTypeOf(state.roads, centre)).toBe("signals");
    ok(state, "BuildRoad", { from: { x: CX, z: CZ }, to: { x: CX + 30, z: CZ - 30 }, type: "roundabout1" });
    expect(junctionTypeOf(state.roads, centre)).toBe("signals");

    // A street drawn straight across a ring cuts a ring piece: four roads at the node, two of them ring.
    const other = city();
    drawRing(other, "roundabout1", 30, 8, CX, CZ);
    ok(other, "BuildRoad", { from: { x: CX + 30 * Math.cos(Math.PI / 8) - 40, z: CZ - 40 }, to: { x: CX + 30 * Math.cos(Math.PI / 8) + 40, z: CZ + 40 }, type: "street" });
    const crossed: number[] = [];
    for (let node = 0; node < nodeIdLimit(other.roads); node++) {
      if (isNode(other.roads, node) && junctionTypeOf(other.roads, node) !== "none") crossed.push(node);
    }
    expect(crossed.length).toBeGreaterThan(0);
    for (const node of crossed) expect(junctionTypeOf(other.roads, node)).toBe("priority");
  });

  it("stays on the ground: a ring piece is not raised, and a raised road is not made a ring", () => {
    const state = city();
    expect(refused(state, "BuildRoad", { from: { x: CX, z: CZ }, to: { x: CX + 100, z: CZ }, type: "roundabout1", level: "elevated1" })).toBe(RING_GROUND);
    ok(state, "BuildRoad", { from: { x: CX, z: CZ }, to: { x: CX + 100, z: CZ }, type: "street", level: "elevated1" });
    expect(refused(state, "UpgradeRoad", { segments: segmentsOf(state.roads, ["street"]), type: "roundabout1" })).toBe(RING_GROUND);
  });

  it("is too tight below the smallest ring: eight pieces at 12.5 m are refused", () => {
    const state = city();
    const [first] = ringPieces(CX, CZ, 12.5, 8);
    const result = submit(state, command("BuildRoad", { ...first, type: "roundabout1" }));
    expect(result.ok).toBe(false);
  });

  it("is joined by a ramp an undo puts back", () => {
    const state = city();
    // One player's ramp ends on a street's end where a ring will be, then goes. Another player draws the ring
    // through that node. The first undoes the removal, which puts the ramp back on the ring.
    const p = on(CX, CZ, SMALLEST, Math.PI / 2);
    ok(state, "BuildRoad", { from: { x: CX, z: CZ }, to: p, type: "street" });
    const before = new Set(segmentsOf(state.roads, ["highwayRamp"]));
    ok(state, "BuildRoad", { from: p, to: on(CX, CZ, 200, Math.PI / 2), type: "highwayRamp" });
    ok(state, "BulldozeRoad", { segments: segmentsOf(state.roads, ["highwayRamp"]).filter((seg) => !before.has(seg)) });
    drawRing(state, "roundabout1", SMALLEST, 8, CX, CZ, "p2");
    ok(state, "Undo", {});
    expect(segmentsOf(state.roads, ["highwayRamp"]).length).toBeGreaterThan(before.size);
  });
});

/** Every cell in the 240 m square round the ring, by where it is. */
function cellsAround(state: SimState): Map<string, string> {
  while (!cellsSettled(state)) step(state);
  const out = new Map<string, string>();
  for (let x = -120; x <= 120; x += 2) {
    for (let z = -120; z <= 120; z += 2) {
      const c = cellAt(state, CX + x, CZ + z);
      if (c) out.set(`${x},${z}`, JSON.stringify(c));
    }
  }
  return out;
}

describe("a ring and the lots round it", () => {
  it("has no zoning cells on either side, and the arms' cells stop at its edge", () => {
    const state = city();
    drawRing(state, "roundabout1");
    for (const t of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) arm(state, t);
    const ring = new Set(segmentsOf(state.roads, RINGS));
    const cells = cellsAround(state);
    let open = 0;
    for (const json of cells.values()) {
      const c = JSON.parse(json) as { segment: number; status: number };
      expect(ring.has(c.segment)).toBe(false);
      if (c.status === CELL_OPEN) open++;
    }
    expect(open).toBeGreaterThan(100);
    // Inside the ring and on it: no cell at all.
    for (let a = 0; a < 16; a++) {
      for (const r of [0, 4, 8, SMALLEST]) {
        const p = on(CX, CZ, r, (a * Math.PI) / 8);
        expect(cellAt(state, p.x, p.z), `${r} m at ${a}`).toBeNull();
      }
    }
  });

  it("changes its lane count as an upgrade inside the small class, so no cell moves and no building goes", () => {
    const state = city();
    drawRing(state, "roundabout1");
    for (const t of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) arm(state, t);
    while (!cellsSettled(state)) step(state);
    // Houses on the arms' first cells by the ring, both sides of each.
    ok(state, "ZoneCells", {
      zone: "residential",
      density: 1,
      rects: [
        { from: { x: CX - 100, z: CZ - 30 }, to: { x: CX + 100, z: CZ - 30 }, width: 50 },
        { from: { x: CX - 100, z: CZ + 30 }, to: { x: CX + 100, z: CZ + 30 }, width: 50 },
      ],
    });
    const ids: number[] = [];
    for (const [x, z] of [
      [-30, -10],
      [-30, 10],
      [30, -10],
      [30, 10],
      [-10, -30],
      [10, -30],
      [-10, 30],
      [10, 30],
    ] as const) {
      const cell = cellAt(state, CX + x, CZ + z);
      if (!cell) continue;
      const lot = findLot(state, { segment: cell.segment, side: cell.side, place: cell.place, depth: 0 });
      if (!lot.ok) continue;
      const type = BUILDING_TYPES[lot.lot.type];
      if (!type) throw new Error("no such type");
      ids.push(addBuilding(state, { ...lot.lot, residents: type.residents[1], variant: 0 }));
    }
    expect(ids.length).toBeGreaterThanOrEqual(4);
    const rows = () => ids.map((id) => (isBuilding(state.buildings, id) ? readBuilding(state.buildings, id) : null));
    const buildings = rows();
    const cells = cellsAround(state);
    const ring = segmentsOf(state.roads, ["roundabout1"]);
    const before = state.budget.treasury;
    ok(state, "UpgradeRoad", { segments: ring, type: "roundabout3" });
    expect(segmentsOf(state.roads, ["roundabout1"])).toEqual([]);
    expect(segmentsOf(state.roads, ["roundabout3"])).toEqual(ring);
    expect(state.budget.treasury).toBeLessThan(before);
    expect(rows()).toEqual(buildings);
    expect(cellsAround(state)).toEqual(cells);
  });
});

// The assignment on a ring against the signals it replaces, on a bare city's
// network built straight into state, as assignment.test.ts does.

const MORNING = 0;
const P = TRAFFIC_PERIODS;

function onePair(from: number, to: number, cars: number): ClassTrips {
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (let z = from + 1; z <= TRAFFIC_ZONES; z++) first[z] = 1;
  const pairCars = new Uint32Array(P);
  pairCars[MORNING] = Math.round(cars * CAR_UNITS);
  return { first, to: Int32Array.of(to), cars: pairCars };
}

function commutes(c: ClassTrips): TripTable {
  const none = (): ClassTrips => ({ first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) });
  return { commute: c, shopping: none(), freight: none(), freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
}

function workOn(state: SimState, table: TripTable): AssignmentWork {
  const work = prepareAssignment(assignmentInput(state, [MORNING]));
  work.table = table;
  return work;
}

function day(state: SimState, table: TripTable): void {
  state.tick += 100;
  const work = workOn(state, table);
  countShopping(work);
  assignPeriod(work);
  applyAssignment(state, work.output);
}

/** West end, east end, and the centre of the crossing, one zone apart each way (zones are 250 m). */
const W = { x: 130, z: 375 };
const E = { x: 620, z: 375 };
const C = { x: 375, z: 375 };
/** Large avenues: three lanes each way carry twice a ring lane with room to spare, and meeting they have signals. */
const AVENUE = roadTypeIndex("largeAvenue");

/** Four large avenues meeting at a crossroads, which has signals. */
function signalled(): { state: SimState; west: number; east: number } {
  const state = createBareState(1);
  const net = state.roads;
  const centre = addNode(net, C.x, C.z, 0);
  const ends = [W, E, { x: C.x, z: 130 }, { x: C.x, z: 620 }].map((p) => addNode(net, p.x, p.z, 0));
  for (const end of ends) addSegment(net, end, centre, { type: AVENUE });
  expect(junctionTypeOf(net, centre)).toBe("signals");
  return { state, west: ends[0] as number, east: ends[1] as number };
}

/** The same four large avenues ending on a one-lane ring of the smallest size, drawn by hand. */
function ringed(): { state: SimState; west: number; east: number; ring: number[] } {
  const state = createBareState(1);
  const net = state.roads;
  const ringNodes = ringPieces(C.x, C.z, SMALLEST, 8).map((p) => addNode(net, p.from.x, p.from.z, 0));
  const ring = ringPieces(C.x, C.z, SMALLEST, 8).map((p, i) =>
    addSegment(net, ringNodes[i] as number, ringNodes[(i + 1) % 8] as number, { type: roadTypeIndex("roundabout1"), cx: p.control.x, cz: p.control.z }),
  );
  // East, north, west and south: the ring's nodes 0, 2, 4 and 6.
  const ends = [E, { x: C.x, z: 130 }, W, { x: C.x, z: 620 }].map((p) => addNode(net, p.x, p.z, 0));
  ends.forEach((end, k) => addSegment(net, end, ringNodes[2 * k] as number, { type: AVENUE }));
  for (let k = 0; k < 4; k++) expect(junctionTypeOf(net, ringNodes[2 * k] as number)).toBe("roundabout");
  return { state, west: ends[2] as number, east: ends[0] as number, ring };
}

/** The time the assignment's search gives a car from the west zone to the east end, in route steps, as state's congested times and the factors on its junctions' delays stand (#953). */
function tripTime(state: SimState, east: number): number {
  const from = trafficZoneAt(W.x, W.z);
  const work = workOn(state, commutes(onePair(from, trafficZoneAt(E.x, E.z), 1)));
  work.search.run(work.input, work.rows, passCosts(work), work.zones, from, [trafficZoneAt(E.x, E.z)]);
  return work.search.timeTo(east);
}

describe("a ring in the assignment, against the signals it replaces", () => {
  it("is quicker through with light traffic, and slower once its volume passes the ring's capacity", () => {
    const pair = (cars: number) => commutes(onePair(trafficZoneAt(W.x, W.z), trafficZoneAt(E.x, E.z), cars));
    const lights = signalled();
    const round = ringed();
    // Light: 50 cars over the peak.
    for (let d = 0; d < 3; d++) {
      day(lights.state, pair(50));
      day(round.state, pair(50));
    }
    expect(tripTime(round.state, round.east)).toBeLessThan(tripTime(lights.state, lights.east));

    // Heavy: twice what one ring lane carries in the peak, which the large avenues carry with room to spare.
    const ringCapacity = trafficCapacity(round.state.roads, round.ring[0] as number, MORNING, FORWARD);
    const cars = 2 * ringCapacity;
    // Two months: with no road changing, the blend shrinks to its floor (#952), so the heavy load fills in slowly.
    for (let d = 0; d < 60; d++) {
      day(lights.state, pair(cars));
      day(round.state, pair(cars));
    }
    // West to east goes counter-clockwise by the south: the ring's pieces 4 to 7.
    const used = round.ring.slice(4);
    for (const seg of used) expect(trafficVolume(round.state, seg, MORNING, FORWARD)).toBeGreaterThan(ringCapacity);
    for (const seg of round.ring.slice(0, 4)) expect(trafficVolume(round.state, seg, MORNING, FORWARD)).toBe(0);
    expect(tripTime(round.state, round.east)).toBeGreaterThan(tripTime(lights.state, lights.east));
    // The signals cost more than their flat seconds under that load (#953), and the ring is still the slower.
    const centre = lights.state.roads.segB[0] as number;
    expect(factorAt(lights.state.traffic.junctionFactor, centre, P, MORNING)).toBeGreaterThan(1.1);
  });
});
