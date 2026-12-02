import { describe, expect, it } from "vitest";
import { roadTypeIndex, ROAD_TYPES } from "../src/roads/balance";
import { LEVEL_ELEVATED_1, LEVEL_GROUND, addNode, addSegment, type RoadNetwork } from "../src/roads/network";
import { freeFlowTime } from "../src/roads/routing";
import { junctionDelaySeconds } from "../src/roads/junctions";
import { createBareState, type SimState } from "../src/state";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, assignPeriod, checkAssignmentOutput, assignmentInput, prepareAssignment, routeSeconds, wayCosts, type AssignmentWork } from "../src/traffic/assign";
import { TRAFFIC_PERIODS, applyTrafficDelta, checkTraffic, checkTrafficDelta, createTraffic, trafficCapacity, trafficDelta, trafficTime, trafficVolume } from "../src/traffic/traffic";
import { hashState } from "../src/hash";
import { CAR_UNITS, type ClassTrips, type TripTable } from "../src/traffic/trips";
import { TRAFFIC_ZONES, trafficZoneAt } from "../src/traffic/zones";

// M5-13 (#477): assignment on hand-built networks. Each test builds roads
// straight onto a bare city, hands the pass a trip table of its own, and
// reads the pass's output or what it leaves in state.

const STREET = roadTypeIndex("street");
const AVENUE = roadTypeIndex("avenue");
const P = TRAFFIC_PERIODS;
const MORNING = 0;
const SHARE = TRAFFIC_BALANCE.assignment.blendShare.value;
const ALPHA = TRAFFIC_BALANCE.congestion.alpha;
const MORNING_HOURS = TRAFFIC_BALANCE.periods.hours.morningPeak;

/** One class's table holding only `cars` cars from zone `from` to zone `to` in the morning peak. */
function onePair(from: number, to: number, cars: number): ClassTrips {
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (let z = from + 1; z <= TRAFFIC_ZONES; z++) first[z] = 1;
  const pairCars = new Uint32Array(P);
  pairCars[MORNING] = cars * CAR_UNITS;
  return { first, to: Int32Array.of(to), cars: pairCars };
}

function emptyClass(): ClassTrips {
  return { first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) };
}

/** A trip table of commutes alone. */
function commutes(c: ClassTrips): TripTable {
  return { commute: c, shopping: emptyClass(), freight: emptyClass(), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3) };
}

/** The work of a job started now on `state` to route the morning peak, its trips replaced by `table`. */
function workOn(state: SimState, table: TripTable): AssignmentWork {
  const work = prepareAssignment(assignmentInput(state, MORNING));
  work.table = table;
  return work;
}

/** A game day's job for the morning peak, landed at once: what it does to the volumes when only `table` drives. */
function day(state: SimState, table: TripTable): AssignmentWork {
  state.tick += 100;
  const work = workOn(state, table);
  assignPeriod(work);
  applyAssignment(state, work.output);
  return work;
}

/** The capacity of one segment of road type `type` over the morning peak. */
function capacity(type: number): number {
  const t = ROAD_TYPES[type] as { lanes: number; capacityPerLane: number };
  return t.lanes * t.capacityPerLane * MORNING_HOURS;
}

function bpr(t0: number, v: number, c: number): number {
  const r = v / c;
  return t0 * (1 + ALPHA * r * r * r * r);
}

/** A bare city at tick 10 with a node at each point, joined by `type` in order. Returns the nodes and segments. */
function line(net: RoadNetwork, points: [number, number][], type = STREET): { nodes: number[]; segs: number[] } {
  const nodes = points.map(([x, z]) => addNode(net, x, z, 0));
  const segs = nodes.slice(1).map((n, i) => addSegment(net, nodes[i] as number, n, { type }));
  return { nodes, segs };
}

describe("assignment on a hand-built network (#477)", () => {
  it("puts a pair's cars on every segment of its one route and blends them into the volumes", () => {
    const state = createBareState(1);
    // Zone 0 to zone 2 along one street, through zone 1.
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
      [625, 125],
    ]);
    const from = trafficZoneAt(125, 125);
    const to = trafficZoneAt(625, 125);
    const table = commutes(onePair(from, to, 600));
    day(state, table);
    for (const seg of segs) expect(trafficVolume(state, seg, MORNING)).toBe(SHARE * 600);
    // The next day blends the same pass into what the first left.
    day(state, table);
    for (const seg of segs) expect(trafficVolume(state, seg, MORNING)).toBe(SHARE * 600 + SHARE * (600 - SHARE * 600));
    // No car in another period.
    for (const seg of segs) expect(trafficVolume(state, seg, 1)).toBe(0);
  });

  it("works out a bottleneck's time from its blended volume with the BPR curve", () => {
    const state = createBareState(1);
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
    ]);
    const seg = segs[0] as number;
    const table = commutes(onePair(trafficZoneAt(125, 125), trafficZoneAt(375, 125), 9000));
    const t0 = freeFlowTime(state.roads, seg, true);
    for (let k = 0; k < 4; k++) {
      day(state, table);
      const v = trafficVolume(state, seg, MORNING);
      expect(trafficTime(state, seg, MORNING)).toBe(bpr(t0, v, capacity(STREET)));
    }
    // Over capacity, the time is well past free-flow.
    expect(trafficVolume(state, seg, MORNING)).toBeGreaterThan(capacity(STREET));
    expect(trafficTime(state, seg, MORNING)).toBeGreaterThan(1.15 * t0);
    // An empty period keeps free-flow.
    expect(trafficTime(state, seg, 3)).toBe(t0);
  });

  it("gives a segment's capacity in a period as the BPR curve reads it, for the traffic overlay (#482)", () => {
    const state = createBareState(1);
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
    ]);
    const seg = segs[0] as number;
    expect(trafficCapacity(state.roads, seg, MORNING)).toBe(capacity(STREET));
    const hours = TRAFFIC_BALANCE.periods.hours;
    const street = ROAD_TYPES[STREET] as { lanes: number; capacityPerLane: number };
    expect(trafficCapacity(state.roads, seg, 3)).toBe(street.lanes * street.capacityPerLane * hours.night);
    // An avenue's lanes carry more.
    const { segs: wide } = line(state.roads, [
      [125, 625],
      [375, 625],
    ], AVENUE);
    expect(trafficCapacity(state.roads, wide[0] as number, MORNING)).toBe(capacity(AVENUE));
    expect(capacity(AVENUE)).toBeGreaterThan(capacity(STREET));
  });

  it("shares the load between two parallel routes as the blend settles", () => {
    const state = createBareState(1);
    const net = state.roads;
    // A in zone 0 to B in zone 2 by a north and a south street of the same length.
    const a = addNode(net, 125, 375, 0);
    const b = addNode(net, 625, 375, 0);
    const north = [addNode(net, 125, 300, 0), addNode(net, 625, 300, 0)];
    const south = [addNode(net, 125, 450, 0), addNode(net, 625, 450, 0)];
    const northSegs = [addSegment(net, a, north[0] as number, { type: STREET }), addSegment(net, north[0] as number, north[1] as number, { type: STREET }), addSegment(net, north[1] as number, b, { type: STREET })];
    const southSegs = [addSegment(net, a, south[0] as number, { type: STREET }), addSegment(net, south[0] as number, south[1] as number, { type: STREET }), addSegment(net, south[1] as number, b, { type: STREET })];
    const from = trafficZoneAt(125, 375);
    const to = trafficZoneAt(625, 375);
    expect(from).not.toBe(to);
    const cars = 8000;
    const table = commutes(onePair(from, to, cars));
    const northMiddle = northSegs[1] as number;
    const southMiddle = southSegs[1] as number;
    // The first pass finds the two the same and takes the lower segment's: the north.
    day(state, table);
    expect(trafficVolume(state, northMiddle, MORNING)).toBe(SHARE * cars);
    expect(trafficVolume(state, southMiddle, MORNING)).toBe(0);
    for (let k = 0; k < 12; k++) day(state, table);
    const n = trafficVolume(state, northMiddle, MORNING);
    const s = trafficVolume(state, southMiddle, MORNING);
    // Every car is on one route or the other, and each carries a good share.
    expect(n + s).toBeCloseTo(cars * (1 - (1 - SHARE) ** 13), 6);
    expect(n / (n + s)).toBeGreaterThan(0.3);
    expect(s / (n + s)).toBeGreaterThan(0.3);
  });

  it("finds a junction's delay in a route's time, and none where the route passes under an overpass", () => {
    const state = createBareState(1);
    const net = state.roads;
    const { nodes, segs } = line(net, [
      [125, 125],
      [375, 125],
      [625, 125],
    ]);
    const middle = nodes[1] as number;
    // An elevated avenue crosses the route over its first segment, with no node: an overpass.
    const westUp = addNode(net, 250, 0, 0);
    const eastUp = addNode(net, 250, 240, 0);
    addSegment(net, westUp, eastUp, { type: AVENUE, level: LEVEL_ELEVATED_1 });
    const from = trafficZoneAt(125, 125);
    const to = trafficZoneAt(625, 125);
    const plain = workOn(state, commutes(onePair(from, to, 1)));
    // The search prices each edge to the route step.
    const freeFlow = segs.reduce((t, seg) => t + routeSeconds(freeFlowTime(net, seg, true)), 0);
    const timeOf = (work: AssignmentWork): number => {
      work.search.run(work.input, work.rows, wayCosts(work, work.input.time), work.zones, from, [to]);
      // Arrive at the destination's join at (625, 125): its start time is 0, it being the zone's only node.
      return work.search.timeTo(nodes[2] as number);
    };
    expect(timeOf(plain)).toBe(freeFlow);

    // A street off the middle node makes it a junction of three streets: priority.
    const side = addNode(net, 375, 200, 0);
    addSegment(net, middle, side, { type: STREET, level: LEVEL_GROUND });
    const delayed = workOn(state, commutes(onePair(from, to, 1)));
    expect(timeOf(delayed)).toBe(routeSeconds(freeFlowTime(net, segs[0] as number, true) + junctionDelaySeconds("priority")) + routeSeconds(freeFlowTime(net, segs[1] as number, true)));
    expect(timeOf(delayed) - timeOf(plain)).toBeCloseTo(junctionDelaySeconds("priority"), 0);
    expect(junctionDelaySeconds("priority")).toBeGreaterThan(0);
  });

  it("loads a trip inside one zone onto the zone's own streets, shared out by length", () => {
    const state = createBareState(1);
    const net = state.roads;
    // Two streets in zone 0 from one node, one twice the other's length, and one out to zone 1.
    const hub = addNode(net, 100, 100, 0);
    const short = addSegment(net, hub, addNode(net, 150, 100, 0), { type: STREET });
    const long = addSegment(net, hub, addNode(net, 100, 200, 0), { type: STREET });
    const out = addSegment(net, hub, addNode(net, 400, 100, 0), { type: STREET });
    const zone = trafficZoneAt(100, 100);
    day(state, commutes(onePair(zone, zone, 300)));
    const total = 300 * SHARE;
    const ls = net.segLength[short] as number;
    const ll = net.segLength[long] as number;
    const lo = net.segLength[out] as number;
    const all = ls + ll + lo;
    expect(trafficVolume(state, short, MORNING)).toBeCloseTo((total * ls) / all, 9);
    expect(trafficVolume(state, long, MORNING)).toBeCloseTo((total * ll) / all, 9);
    expect(trafficVolume(state, out, MORNING)).toBeCloseTo((total * lo) / all, 9);
  });
});

describe("the traffic in state (#477)", () => {
  it("refuses a save whose traffic is malformed", () => {
    const good = createTraffic(4);
    expect(checkTraffic(good, 10)).toBeNull();
    const landed = { ...good, from: 5, volume: new Float64Array(16), freight: new Float64Array(16), time: new Float64Array(16).fill(3), routed: new Float64Array(16).fill(3) };
    expect(checkTraffic(landed, 10)).toBeNull();
    expect(checkTraffic({ ...landed, from: 10 }, 10)).toMatch(/before this/);
    expect(checkTraffic({ ...good, stamp: Float64Array.of(11) }, 10)).toMatch(/stamp/);
    expect(checkTraffic({ ...good, stamp: Float64Array.of(0.5) }, 10)).toMatch(/stamp/);
    expect(checkTraffic({ ...landed, time: new Float64Array(15) }, 10)).toMatch(/length/);
    expect(checkTraffic({ ...landed, volume: new Float64Array(16).fill(-1) }, 10)).toMatch(/volume/);
    expect(checkTraffic({ ...landed, routed: new Float64Array(16).fill(Number.NaN) }, 10)).toMatch(/routed/);
    expect(checkTraffic({ ...good, volume: new Float64Array(4), freight: new Float64Array(4), time: new Float64Array(4), routed: new Float64Array(4) }, 10)).toMatch(/no job/);
    expect(checkTraffic({ ...good, extra: 1 }, 10)).toMatch(/unknown/);
    // A saved output from a job started on another tick is refused.
    const output = { start: Float64Array.of(5), period: Float64Array.of(2), volume: new Float64Array(4), freight: new Float64Array(4), time: new Float64Array(4), routed: new Float64Array(4) };
    expect(checkAssignmentOutput(output, 5)).toBeNull();
    expect(checkAssignmentOutput(output, 6)).toMatch(/job's/);
    // One period a job (#478): a period that is not one is refused.
    expect(checkAssignmentOutput({ ...output, period: Float64Array.of(P) }, 5)).toMatch(/period/);
  });

  it("goes in a delta as the stamps that changed and, after a landing, every figure", () => {
    const sent = createTraffic(4);
    const stamp = Float64Array.of(0, 7, 0, 0, 9);
    const stamped = { ...sent, stamp };
    const delta = trafficDelta(sent, stamped);
    expect([...(delta?.stampIds ?? [])]).toEqual([1, 4]);
    expect(delta?.landed).toBeUndefined();
    expect(checkTrafficDelta(delta, 10)).toBeNull();
    // A stamp later than the delta's tick is refused.
    expect(checkTrafficDelta(delta, 8)).toMatch(/stamp/);
    expect(hashState(applyTrafficDelta(sent, delta as NonNullable<typeof delta>))).toBe(hashState(stamped));
    const landed = { ...stamped, from: 8, volume: new Float64Array(20).fill(2), freight: new Float64Array(20), time: new Float64Array(20).fill(4), routed: new Float64Array(20).fill(4) };
    const second = trafficDelta(stamped, landed);
    expect(second?.stampIds.length).toBe(0);
    expect(checkTrafficDelta(second, 10)).toBeNull();
    expect(hashState(applyTrafficDelta(stamped, second as NonNullable<typeof second>))).toBe(hashState(landed));
    // Nothing changed, nothing to send.
    expect(trafficDelta(landed, landed)).toBeUndefined();
    expect(trafficDelta(landed, { ...landed })).toBeUndefined();
  });
});
