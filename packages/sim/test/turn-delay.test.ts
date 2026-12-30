// Delay by turn (M5.7-13, #955): a left across traffic costs more than going
// straight or right, by a factor on the junction's delay for each kind of
// turn (`junctions.turnFactor` in traffic.json). The search keeps one way
// into each node and prices the node's ways out by it, so the turn costs
// what the node search costs (Artur's call on the issue, December 2026).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createBareState,
  draftInterchange,
  planItems,
  previewPlan,
  step,
  type Command,
  type CommandResult,
  type InterchangeDraft,
  type SimState,
} from "../src/index";
import { roadTypeIndex } from "../src/roads/balance";
import { NONE, addNode, addSegment, isNode, nodeIdLimit, segmentIdLimit, type RoadNetwork } from "../src/roads/network";
import { junctionTypeOf } from "../src/roads/junctions";
import { freeFlowTime } from "../src/roads/routing";
import { copyRoadTypeRows } from "../src/roads/types";
import { checkTrafficBalance, TRAFFIC_BALANCE } from "../src/traffic/balance";
import {
  applyAssignment,
  assignPeriod,
  assignmentInput,
  countShopping,
  junctionDelays,
  junctionTypeCodes,
  pairRoute,
  passCosts,
  passTurns,
  prepareAssignment,
  routerOf,
  turnCosts,
  wayCosts,
} from "../src/traffic/assign";
import { FORWARD, MORNING_PEAK, TRAFFIC_PERIODS, trafficVolume } from "../src/traffic/traffic";
import { CAR_UNITS, type ClassTrips, type TripTable, noWalking } from "../src/traffic/trips";
import { TRAFFIC_ZONES, buildTrafficZones, trafficZoneAt } from "../src/traffic/zones";
import { loadFactor, packFactor } from "../src/traffic/junction-load";
import TRAFFIC_JSON from "../balance/traffic.json" with { type: "json" };
import { cloneState } from "../src/state";
import { hashState } from "../src/hash";
import { ASSIGNMENT_PARTS, assignmentPeriods, runAssignment, type AssignmentOutput } from "../src/traffic/assign";
import { dealParts, runJob, type JobData, type JobParts, type JobRunner } from "../src/jobs/jobs";
import TIME from "../balance/time.json" with { type: "json" };
import { commuteTown } from "./commute-town";
import { assignmentOn } from "./assignment-switch";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";

const STREET = roadTypeIndex("street");
const AVENUE = roadTypeIndex("avenue");
const ONE_WAY = roadTypeIndex("oneWay");
const P = TRAFFIC_PERIODS;
const MORNING = MORNING_PEAK;
const FACTORS = TRAFFIC_BALANCE.junctions.turnFactor;
const DELAYS = TRAFFIC_BALANCE.junctions.delaySeconds;
const STEP = TRAFFIC_BALANCE.assignment.routeStepSeconds.value;

describe("the turn factors in traffic.json", () => {
  it("cost a left more than straight on at signals and at a priority junction, a right no more, and nothing more at a merge or a ring", () => {
    for (const type of ["signals", "priority"] as const) {
      const { straight, right, left } = FACTORS[type].values;
      expect(left).toBeGreaterThan(straight);
      expect(right).toBeLessThanOrEqual(straight);
    }
    for (const type of ["merge", "roundabout"] as const) expect(FACTORS[type].values).toEqual({ straight: 1, right: 1, left: 1 });
  });

  it("are refused under 1, missing, or with a kind or a junction type the check does not know", () => {
    const withTurns = (turnFactor: unknown) => checkTrafficBalance({ ...TRAFFIC_JSON, junctions: { ...TRAFFIC_JSON.junctions, turnFactor } });
    expect(withTurns(TRAFFIC_JSON.junctions.turnFactor)).toEqual([]);
    const signals = TRAFFIC_JSON.junctions.turnFactor.signals;
    expect(withTurns({ ...TRAFFIC_JSON.junctions.turnFactor, signals: { ...signals, values: { ...signals.values, right: 0.8 } } }).join()).toMatch(/turnFactor\.signals\.values\.right/);
    expect(withTurns({ ...TRAFFIC_JSON.junctions.turnFactor, signals: { ...signals, values: { straight: 1, right: 1 } } }).join()).toMatch(/turnFactor\.signals\.values\.left/);
    expect(withTurns({ ...TRAFFIC_JSON.junctions.turnFactor, signals: { ...signals, values: { ...signals.values, back: 1 } } }).join()).toMatch(/unknown field "back"/);
    expect(withTurns({ ...TRAFFIC_JSON.junctions.turnFactor, tunnel: signals }).join()).toMatch(/unknown field "tunnel"/);
    expect(withTurns(undefined).join()).toMatch(/turnFactor is missing/);
  });
});

// ---- Free-flow routes on a network, with the turns and without ----

/**
 * Route steps from node `from` to node `to` at free flow, every junction at
 * no load or at `load`'s factor on its delay, with each turn at its factor,
 * or with every turn free as before M5.7-13.
 */
function freeSteps(state: SimState, from: number, to: number, turns: boolean, load = 0): number {
  const net = state.roads;
  const graph = { ...net, ...copyRoadTypeRows(net), connections: state.connections };
  const router = routerOf(graph, buildTrafficZones(state), junctionDelays(net), turns ? junctionTypeCodes(net) : undefined);
  const segs = net.segFlags.length;
  const time = new Float64Array(2 * segs);
  for (let seg = 0; seg < segs; seg++) {
    time[2 * seg] = freeFlowTime(net, seg, true);
    time[2 * seg + 1] = freeFlowTime(net, seg, false);
  }
  const { local, rows } = router;
  local.begin();
  local.start(from, 0);
  local.aim(to);
  const factors = new Uint16Array(net.nodeFlags.length * P).fill(packFactor(loadFactor("signals", load)));
  local.go(rows, wayCosts(router, time, 0, 1, factors, MORNING), turnCosts(router, factors, MORNING));
  return local.stepsTo(to);
}

/** Two roads of `type` crossing at a junction at (x, z), each 1 km long: the nodes at their west and north ends, and the junction's. */
function crossroads(net: RoadNetwork, x: number, z: number, type: number) {
  const centre = addNode(net, x, z, 0);
  const west = addNode(net, x - 500, z, 0);
  const north = addNode(net, x, z - 500, 0);
  const east = addNode(net, x + 500, z, 0);
  const south = addNode(net, x, z + 500, 0);
  addSegment(net, west, centre, { type });
  addSegment(net, centre, east, { type });
  addSegment(net, north, centre, { type });
  addSegment(net, centre, south, { type });
  return { west, north, east, south, centre };
}

describe("a turn priced at a junction", () => {
  it("costs a left at signals its delay times the factor less one, and a right or straight on nothing more", () => {
    const state = createBareState(1);
    const { west, north, east, south, centre } = crossroads(state.roads, 1500, 1500, AVENUE);
    expect(junctionTypeOf(state.roads, centre)).toBe("signals");
    const extra = (DELAYS.signals.value * (FACTORS.signals.values.left - 1)) / STEP;
    // From the west: north is a left, south a right, east straight on.
    expect(freeSteps(state, west, north, true) - freeSteps(state, west, north, false)).toBe(extra);
    expect(freeSteps(state, west, south, true)).toBe(freeSteps(state, west, south, false));
    expect(freeSteps(state, west, east, true)).toBe(freeSteps(state, west, east, false));
  });
});

// ---- Rights take the traffic from lefts ----

/** One class's table holding `cars` cars from each `from` zone to its `to` zone in the morning peak. */
function pairs(list: { from: number; to: number; cars: number }[]): ClassTrips {
  const sorted = [...list].sort((a, b) => a.from - b.from || a.to - b.to);
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (const pair of sorted) for (let z = pair.from + 1; z <= TRAFFIC_ZONES; z++) first[z] = (first[z] ?? 0) + 1;
  const cars = new Uint32Array(P * sorted.length);
  sorted.forEach((pair, k) => (cars[k * P + MORNING] = pair.cars * CAR_UNITS));
  return { first, to: Int32Array.from(sorted, (pair) => pair.to), cars };
}

const emptyClass = (): ClassTrips => ({ first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) });
const commutes = (c: ClassTrips): TripTable => ({ commute: c, shopping: emptyClass(), freight: emptyClass(), freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() });

/**
 * Two equal routes from A to B, as junction-load.test.ts lays them out: a
 * south street that leaves A south and turns left at a signal to go east,
 * then left at another to come up to B, and a north one that turns right
 * twice. An avenue stub at each corner makes it a signal; the stubs leave
 * the corner away from the route. The south is built first, so on a tie its
 * lower ids win.
 */
function leftsAndRights(net: RoadNetwork) {
  const a = addNode(net, 125, 1125, 0);
  const b = addNode(net, 2125, 1125, 0);
  const s0 = addNode(net, 125, 1350, 0);
  const s1 = addNode(net, 2125, 1350, 0);
  const n0 = addNode(net, 125, 900, 0);
  const n1 = addNode(net, 2125, 900, 0);
  const south = [addSegment(net, a, s0, { type: STREET }), addSegment(net, s0, s1, { type: STREET }), addSegment(net, s1, b, { type: STREET })];
  const north = [addSegment(net, a, n0, { type: STREET }), addSegment(net, n0, n1, { type: STREET }), addSegment(net, n1, b, { type: STREET })];
  for (const [corner, x, z] of [
    [s0, 125, 1550],
    [s1, 2125, 1550],
    [n0, 125, 700],
    [n1, 2125, 700],
  ] as const)
    addSegment(net, corner, addNode(net, x, z, 0), { type: AVENUE });
  return { corners: [s0, s1, n0, n1], south, north, a: trafficZoneAt(125, 1125), b: trafficZoneAt(2125, 1125) };
}

describe("a left across traffic on a hand-built network", () => {
  it("sends the traffic of two equal routes to the one that turns right", () => {
    const state = createBareState(1);
    const town = leftsAndRights(state.roads);
    for (const corner of town.corners) expect(junctionTypeOf(state.roads, corner)).toBe("signals");
    const table = commutes(pairs([{ from: town.a, to: town.b, cars: 300 }]));
    const work = prepareAssignment(assignmentInput(state, [MORNING]));
    work.table = table;
    const via = (route: { segments: number[] } | null) => (route?.segments.includes(town.south[1] as number) ? "south" : route?.segments.includes(town.north[1] as number) ? "north" : "none");
    // With every turn free the two tie, and the south's lower ids take it.
    expect(via(pairRoute(work, passCosts(work), town.a, town.b))).toBe("south");
    // Priced, its two lefts lose to the north's two rights.
    expect(via(pairRoute(work, passCosts(work), town.a, town.b, passTurns(work)))).toBe("north");
    for (let k = 0; k < 4; k++) {
      state.tick += 100;
      const day = prepareAssignment(assignmentInput(state, [MORNING]));
      day.table = table;
      countShopping(day);
      assignPeriod(day);
      applyAssignment(state, day.output);
    }
    const n = trafficVolume(state, town.north[1] as number, MORNING, FORWARD);
    const s = trafficVolume(state, town.south[1] as number, MORNING, FORWARD);
    expect(n + s).toBeGreaterThan(250);
    expect(n / (n + s)).toBeGreaterThan(0.8);
  });
});

// ---- A one-way pair against the avenue it replaced ----

/**
 * A one-way pair crossing a one-way pair at (x, z), each one-way 1 km long
 * and the two of a pair 100 m apart, the traffic keeping right: eastbound
 * south of westbound, northbound east of southbound. The same lanes as two
 * avenues crossing, two each way. The west end of the eastbound one-way and
 * the north end of the northbound one.
 */
function oneWayPairs(net: RoadNetwork, x: number, z: number) {
  const node = new Map<string, number>();
  const at = (px: number, pz: number): number => {
    const key = `${px},${pz}`;
    let n = node.get(key);
    if (n === undefined) {
      n = addNode(net, px, pz, 0);
      node.set(key, n);
    }
    return n;
  };
  // Each one-way in three pieces, split where it crosses the other pair.
  const line = (points: [number, number][]) => {
    for (let i = 1; i < points.length; i++) addSegment(net, at(...(points[i - 1] as [number, number])), at(...(points[i] as [number, number])), { type: ONE_WAY });
  };
  line([[x - 500, z + 50], [x - 50, z + 50], [x + 50, z + 50], [x + 500, z + 50]]);
  line([[x + 500, z - 50], [x + 50, z - 50], [x - 50, z - 50], [x - 500, z - 50]]);
  line([[x + 50, z + 500], [x + 50, z + 50], [x + 50, z - 50], [x + 50, z - 500]]);
  line([[x - 50, z - 500], [x - 50, z - 50], [x - 50, z + 50], [x - 50, z + 500]]);
  return { west: at(x - 500, z + 50), north: at(x + 50, z - 500), turn: at(x + 50, z + 50) };
}

describe("a one-way pair", () => {
  it("turns left across nothing, and beats the two-way avenues it replaced at the same lanes, where it did not before", () => {
    const pairs = createBareState(1);
    const pair = oneWayPairs(pairs.roads, 1500, 1500);
    const avenues = createBareState(1);
    const avenue = crossroads(avenues.roads, 1500, 1500, AVENUE);
    // The pair's left, from the eastbound onto the northbound, is a junction with a delay.
    expect(junctionTypeOf(pairs.roads, pair.turn)).not.toBe("none");
    // It costs no more than a right: nothing comes the other way.
    expect(freeSteps(pairs, pair.west, pair.north, true)).toBe(freeSteps(pairs, pair.west, pair.north, false));
    // The avenues' left crosses the oncoming lanes.
    expect(freeSteps(avenues, avenue.west, avenue.north, true)).toBeGreaterThan(freeSteps(avenues, avenue.west, avenue.north, false));
    // The pair's trip is 100 m longer and crosses the other one-way of each pair. At no load the avenues' left still wins it.
    const gain = (turns: boolean, load: number) => freeSteps(avenues, avenue.west, avenue.north, turns, load) - freeSteps(pairs, pair.west, pair.north, turns, load);
    expect(gain(true, 0)).toBeGreaterThan(gain(false, 0));
    expect(gain(true, 0) - gain(false, 0)).toBe((DELAYS.signals.value * (FACTORS.signals.values.left - 1)) / STEP);
    // With every junction at capacity, the left across the avenues' oncoming lanes costs the pair's win; it lost before.
    expect(gain(false, 1)).toBeLessThan(0);
    expect(gain(true, 1)).toBeGreaterThan(0);
  });
});

// ---- A cloverleaf against a signal junction ----

/** Where the two highways cross, on seed 2026's gentle ground (cloverleaf-generator.test.ts). */
const [X, Z] = [5500, 1500];
const FLAT = 600;
const CLIMB = 400;
let seq = 0;
const command = (type: string, payload: unknown): Command => ({ seq: ++seq, playerId: "p1", type, payload });
function ok(state: SimState, c: Command): void {
  const result: CommandResult = submit(state, c);
  expect(result, c.type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
}

function nodeNear(net: RoadNetwork, x: number, z: number): number {
  for (let n = 0; n < nodeIdLimit(net); n++) if (isNode(net, n) && ((net.nodeX[n] ?? 0) - x) ** 2 + ((net.nodeZ[n] ?? 0) - z) ** 2 <= 25) return n;
  return NONE;
}

/** A raised highway west to east and one on the ground north to south, crossing at (X, Z), with a cloverleaf drafted and built there. */
function cloverleaf(): SimState {
  const state = credited(funded(createBareState(2026)));
  const out = FLAT + CLIMB;
  const raised: [number, number, string, string][] = [
    [-out, -FLAT, "ground", "elevated1"],
    [-FLAT, FLAT, "elevated1", "elevated1"],
    [FLAT, out, "elevated1", "ground"],
  ];
  for (const [a, b, la, lb] of raised) ok(state, command("BuildRoad", { from: { x: X + a, z: Z }, to: { x: X + b, z: Z }, type: "highway", level: la, toLevel: lb }));
  ok(state, command("BuildRoad", { from: { x: X, z: Z - out }, to: { x: X, z: Z + out }, type: "highway", level: "ground", toLevel: "ground" }));
  const result = draftInterchange(state, X, Z, { template: "cloverleaf" });
  if (!result.ok) expect.fail(result.reason);
  const draft = result as InterchangeDraft;
  ok(state, command("CreatePlan", { name: "Cloverleaf" }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("AddPlanItems", { plan, items: draft.items }));
  const items = planItems(state.plans, plan);
  const preview = previewPlan(state, plan, items);
  if (!preview.ok) expect.fail(preview.reason);
  ok(state, command("BuildPlan", { plan, items }));
  return state;
}

describe("a cloverleaf", () => {
  it("carries a highway-to-highway left faster than the same trip through a signal junction, by more than before", () => {
    const clover = cloverleaf();
    const out = FLAT + CLIMB;
    const west = nodeNear(clover.roads, X - out, Z);
    const north = nodeNear(clover.roads, X, Z - out);
    expect(west).not.toBe(NONE);
    expect(north).not.toBe(NONE);
    let ramps = 0;
    for (let seg = 0; seg < segmentIdLimit(clover.roads); seg++) if (clover.roads.segType[seg] === roadTypeIndex("highwayRamp")) ramps++;
    expect(ramps).toBeGreaterThanOrEqual(8);
    // The same trip, west to north, where two large avenues cross at signals.
    const signal = createBareState(1);
    const lights = crossroads(signal.roads, 1500, 1500, roadTypeIndex("largeAvenue"));
    expect(junctionTypeOf(signal.roads, lights.centre)).toBe("signals");
    const gain = (turns: boolean) => freeSteps(signal, lights.west, lights.north, turns) - freeSteps(clover, west, north, turns);
    // The cloverleaf's left is a loop that merges: nothing more to pay.
    expect(freeSteps(clover, west, north, true)).toBe(freeSteps(clover, west, north, false));
    expect(gain(true)).toBeGreaterThan(gain(false));
    expect(gain(true) - gain(false)).toBe((DELAYS.signals.value * (FACTORS.signals.values.left - 1)) / STEP);
  });
});

// ---- The job, split or whole, fast, late or inline ----

describe("the commute town's job with its turns priced", () => {
  let town: SimState;
  let restore: () => void;
  beforeAll(() => {
    restore = assignmentOn();
    town = commuteTown(3);
  }, 300_000);
  afterAll(() => restore());

  it("prices lefts it routes, and gives the same output dealt across helpers as run whole", () => {
    const state = cloneState(town);
    const input = assignmentInput(state, assignmentPeriods(state.tick));
    const work = prepareAssignment(input);
    const priced = passTurns(work);
    expect(priced.length).toBeGreaterThan(0);
    expect(Math.max(...priced)).toBeGreaterThan(0);
    const whole = runAssignment(input);
    // Every period on a worker of its own, as the Low class deals them: each helper rebuilds its work from its share.
    const parts = ASSIGNMENT_PARTS as JobParts;
    const split = parts.prepare(input);
    const deal = dealParts(parts.count(split), 4);
    for (let h = 1; h < deal.length; h++) if ((deal[h] ?? []).length > 0) parts.takeShare(split, deal[h] ?? [], parts.runShare(parts.share(split, deal[h] ?? [])));
    parts.runHere(split, deal[0] ?? []);
    const dealt = parts.finish(split) as AssignmentOutput;
    expect(hashState(dealt as unknown as JobData)).toBe(hashState(whole as unknown as JobData));
  }, 300_000);

  it("gives the same city with the job's worker fast, late and inline", () => {
    const base = cloneState(town);
    while (base.tick % TIME.ticksPerDay !== TRAFFIC_BALANCE.assignment.startTick.value) step(base);
    const inline = cloneState(base);
    const slow = cloneState(base);
    const fast = cloneState(base);
    const held = new Map<number, JobData>();
    const late: JobRunner = { start: (job, data) => void held.set(job.id, data), take: (job) => runJob(job.kind, held.get(job.id) as JobData) };
    const done = new Map<number, JobData>();
    const early: JobRunner = { start: (job, data) => void done.set(job.id, runJob(job.kind, data)), take: (job) => done.get(job.id) as JobData };
    for (let k = 0; k < 2 * TIME.ticksPerDay; k++) {
      step(inline);
      step(slow, undefined, late);
      step(fast, undefined, early);
      expect(hashState(slow), `tick ${inline.tick}`).toBe(hashState(inline));
      expect(hashState(fast), `tick ${inline.tick}`).toBe(hashState(inline));
    }
  }, 300_000);
});
