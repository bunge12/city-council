import { describe, expect, it } from "vitest";
import { bikeOutputOf, createBikeTrips } from "../src/traffic/cycling";
import { roadTypeIndex, ROAD_TYPES } from "../src/roads/balance";
import { LEVEL_ELEVATED_1, LEVEL_GROUND, addNode, addSegment, removeSegment, type RoadNetwork } from "../src/roads/network";
import { freeFlowTime } from "../src/roads/routing";
import { junctionDelaySeconds } from "../src/roads/junctions";
import { createBareState, type SimState } from "../src/state";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { applyAssignment, applyAssignmentPart, assignPeriod, junctionDelays, landingBasis, checkAssignmentOutput, assignmentInput, countShopping, figureIndex, prepareAssignment, routedFigures, routeSeconds, wayCosts, type AssignmentWork } from "../src/traffic/assign";
import { BACKWARD, FORWARD, TRAFFIC_FIGURES, trafficFreight, TRAFFIC_ROOM, trafficSlots, TRAFFIC_PERIODS, applyTrafficDelta, blendShareOf, checkTraffic, checkTrafficDelta, cityFreightDelay, createTraffic, trafficCapacity, trafficDelta, trafficRoadVolume, trafficTime, trafficVolume, zoneFreightDelay } from "../src/traffic/traffic";
import { TRADE_FIGURES } from "../src/traffic/trade-figures";
import { noLineOutput } from "../src/transit/line-paths";
import { busOutputOf, createBusTrips } from "../src/transit/bus-trips";
import { hashState } from "../src/hash";
import { congestedBasis } from "../src/travel-times";
import { segmentIdLimit } from "../src/roads/network";
import { CAR_UNITS, type ClassTrips, type TripTable, noWalking } from "../src/traffic/trips";
import { TRAFFIC_ZONES, trafficZoneAt } from "../src/traffic/zones";

// M5-13 (#477): assignment on hand-built networks. Each test builds roads
// straight onto a bare city, hands the pass a trip table of its own, and
// reads the pass's output or what it leaves in state.

const STREET = roadTypeIndex("street");
const AVENUE = roadTypeIndex("avenue");
const P = TRAFFIC_PERIODS;
const F = TRAFFIC_FIGURES;
const ONE_WAY = roadTypeIndex("oneWay");
const MORNING = 0;
const SHARE = TRAFFIC_BALANCE.assignment.blendShare.value;
/** The share of a steady pass's load in a period's volumes after `passes` passes blended from empty, the first at age 0 (#952). */
const loaded = (passes: number): number => {
  let kept = 1;
  for (let age = 0; age < passes; age++) kept *= 1 - blendShareOf(age);
  return 1 - kept;
};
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
  return { commute: c, shopping: emptyClass(), freight: emptyClass(), freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
}

/** A trip table of freight alone. */
function freightOnly(c: ClassTrips): TripTable {
  return { commute: emptyClass(), shopping: emptyClass(), freight: c, freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
}

/** A trip table of shopping alone, with `unserved` cars a day in thousandths that found no shop. */
function shoppingOnly(c: ClassTrips, unserved = 0): TripTable {
  return { commute: emptyClass(), shopping: c, freight: emptyClass(), freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: Float64Array.of(0, unserved, 0), walking: noWalking() };
}

/** The work of a job started now on `state` to route the morning peak, its trips replaced by `table`. */
function workOn(state: SimState, table: TripTable): AssignmentWork {
  const work = prepareAssignment(assignmentInput(state, [MORNING]));
  work.table = table;
  return work;
}

/** A game day's job for the morning peak, landed at once: what it does to the volumes when only `table` drives. */
function day(state: SimState, table: TripTable): AssignmentWork {
  state.tick += 100;
  const work = workOn(state, table);
  countShopping(work);
  assignPeriod(work);
  applyAssignment(state, work.output);
  return work;
}

/** The capacity of one direction of a two-way segment of road type `type` over the morning peak: half its lanes (#568). */
function capacity(type: number): number {
  const t = ROAD_TYPES[type] as { lanes: number; capacityPerLane: number };
  return (t.lanes / 2) * t.capacityPerLane * MORNING_HOURS;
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
    // East, from each segment's A to its B: none the other way (#568).
    for (const seg of segs) expect(trafficVolume(state, seg, MORNING, FORWARD)).toBe(SHARE * 600);
    for (const seg of segs) expect(trafficVolume(state, seg, MORNING, BACKWARD)).toBe(0);
    // The next day blends the same pass into what the first left.
    day(state, table);
    for (const seg of segs) expect(trafficVolume(state, seg, MORNING, FORWARD)).toBe(SHARE * 600 + SHARE * (600 - SHARE * 600));
    // No car in another period.
    for (const seg of segs) expect(trafficRoadVolume(state, seg, 1)).toBe(0);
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
      const v = trafficVolume(state, seg, MORNING, FORWARD);
      expect(trafficTime(state, seg, MORNING, FORWARD)).toBe(bpr(t0, v, capacity(STREET)));
    }
    // Over its direction's capacity, the time that way is well past free-flow.
    expect(trafficVolume(state, seg, MORNING, FORWARD)).toBeGreaterThan(capacity(STREET));
    expect(trafficTime(state, seg, MORNING, FORWARD)).toBeGreaterThan(1.15 * t0);
    // The other way is empty, and keeps free-flow (#568), as does an empty period.
    expect(trafficTime(state, seg, MORNING, BACKWARD)).toBe(t0);
    expect(trafficTime(state, seg, 3, FORWARD)).toBe(t0);
  });

  it("times a zone's freight on its routes at the times routed on and at free flow, and reads their ratio as its delay (M5-16)", () => {
    const state = createBareState(1);
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
    ]);
    const seg = segs[0] as number;
    const from = trafficZoneAt(125, 125);
    const table = freightOnly(onePair(from, trafficZoneAt(375, 125), 18000));
    const t0 = freeFlowTime(state.roads, seg, true);
    // The first job routes on free-flow times: no delay.
    let work = day(state, table);
    expect(work.output.freightFree[from]).toBeCloseTo(18000 * routeSeconds(t0), 6);
    expect(work.output.freightCongested[from]).toBe(work.output.freightFree[from]);
    expect(zoneFreightDelay(state.traffic, from)).toBe(1);
    expect(cityFreightDelay(state.traffic)).toBe(1);
    // The second routes on the congested time the first left, on the same route.
    const t1 = trafficTime(state, seg, MORNING, FORWARD);
    expect(t1).toBeGreaterThan(1.15 * t0);
    work = day(state, table);
    expect(work.output.freightCongested[from]).toBeCloseTo(18000 * routeSeconds(t1), 6);
    expect(work.output.freightFree[from]).toBeCloseTo(18000 * routeSeconds(t0), 6);
    expect(zoneFreightDelay(state.traffic, from)).toBeCloseTo(routeSeconds(t1) / routeSeconds(t0), 12);
    expect(cityFreightDelay(state.traffic)).toBe(zoneFreightDelay(state.traffic, from));
    // In state by zone and period: only the morning peak's; another zone ships nothing.
    expect(state.traffic.freightFree[from * P + MORNING]).toBe(work.output.freightFree[from]);
    expect(state.traffic.freightFree[from * P + 1]).toBe(0);
    // The zone that receives it reads the same delay (M5.7-07), and a zone that ships and receives nothing none.
    expect(work.output.freightCongested[from + 1]).toBe(work.output.freightCongested[from]);
    expect(zoneFreightDelay(state.traffic, from + 1)).toBe(zoneFreightDelay(state.traffic, from));
    expect(zoneFreightDelay(state.traffic, from + 2)).toBe(1);
    // Commutes alone carry no freight to time.
    expect(day(state, commutes(onePair(from, trafficZoneAt(375, 125), 9000))).output.freightFree[from]).toBe(0);
  });

  it("counts the shopping bound for each zone's shops, and the city's shopping in all with what found no shop (M5-16)", () => {
    const state = createBareState(1);
    line(state.roads, [
      [125, 125],
      [375, 125],
    ]);
    const to = trafficZoneAt(375, 125);
    const work = day(state, shoppingOnly(onePair(trafficZoneAt(125, 125), to, 30), 500));
    expect(work.output.shopTrips[to]).toBe(30 * CAR_UNITS);
    expect(work.output.shopTripsMade[0]).toBe(30 * CAR_UNITS + 500);
    expect(state.traffic.shopTrips[to]).toBe(30 * CAR_UNITS);
    expect(state.traffic.shopTripsMade).toBe(30 * CAR_UNITS + 500);
    // Nobody works there in this bare city.
    expect(state.traffic.shopWorkers.every((w) => w === 0)).toBe(true);
  });

  it("gives each direction's capacity in a period as the BPR curve reads it, for the traffic overlay (#482, #568)", () => {
    const state = createBareState(1);
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
    ]);
    const seg = segs[0] as number;
    // Half a two-way street's lanes each way.
    expect(trafficCapacity(state.roads, seg, MORNING, FORWARD)).toBe(capacity(STREET));
    expect(trafficCapacity(state.roads, seg, MORNING, BACKWARD)).toBe(capacity(STREET));
    const hours = TRAFFIC_BALANCE.periods.hours;
    const street = ROAD_TYPES[STREET] as { lanes: number; capacityPerLane: number };
    expect(trafficCapacity(state.roads, seg, 3, FORWARD)).toBe((street.lanes / 2) * street.capacityPerLane * hours.night);
    // An avenue's lanes carry more.
    const { segs: wide } = line(state.roads, [
      [125, 625],
      [375, 625],
    ], AVENUE);
    expect(trafficCapacity(state.roads, wide[0] as number, MORNING, BACKWARD)).toBe(capacity(AVENUE));
    expect(capacity(AVENUE)).toBeGreaterThan(capacity(STREET));
    // A one-way has all its lanes from A to B and none back.
    const { segs: one } = line(state.roads, [
      [125, 875],
      [375, 875],
    ], ONE_WAY);
    const oneWay = ROAD_TYPES[ONE_WAY] as { lanes: number; capacityPerLane: number };
    expect(trafficCapacity(state.roads, one[0] as number, MORNING, FORWARD)).toBe(oneWay.lanes * oneWay.capacityPerLane * MORNING_HOURS);
    expect(trafficCapacity(state.roads, one[0] as number, MORNING, BACKWARD)).toBe(0);
  });

  it("loads each direction apart and prices each by its own volume and lanes (#568)", () => {
    const state = createBareState(1);
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
    ]);
    const seg = segs[0] as number;
    const west = trafficZoneAt(125, 125);
    const east = trafficZoneAt(375, 125);
    // 9,000 cars east and 300 west, in one table.
    const first = new Int32Array(TRAFFIC_ZONES + 1);
    for (let z = Math.min(west, east) + 1; z <= TRAFFIC_ZONES; z++) first[z] = 1;
    for (let z = Math.max(west, east) + 1; z <= TRAFFIC_ZONES; z++) first[z] = 2;
    const cars = new Uint32Array(2 * P);
    cars[MORNING] = 9000 * CAR_UNITS;
    cars[P + MORNING] = 300 * CAR_UNITS;
    const table = commutes({ first, to: Int32Array.of(east, west), cars });
    const t0 = freeFlowTime(state.roads, seg, true);
    for (let k = 0; k < 4; k++) day(state, table);
    const east0 = trafficVolume(state, seg, MORNING, FORWARD);
    const west0 = trafficVolume(state, seg, MORNING, BACKWARD);
    expect(east0).toBeCloseTo(9000 * loaded(4), 6);
    expect(west0).toBeCloseTo(300 * loaded(4), 6);
    // East is over its half of the lanes and slow; west is nearly empty and nearly free-flow.
    expect(east0).toBeGreaterThan(capacity(STREET));
    expect(trafficTime(state, seg, MORNING, FORWARD)).toBe(bpr(t0, east0, capacity(STREET)));
    expect(trafficTime(state, seg, MORNING, BACKWARD)).toBe(bpr(t0, west0, capacity(STREET)));
    expect(trafficTime(state, seg, MORNING, BACKWARD)).toBeLessThan(1.001 * t0);
    // The congested graph prices each way by its own time: east costs more than west.
    const work = workOn(state, table);
    const cost = wayCosts(work, work.input.time);
    const ways = { east: -1, west: -1 };
    for (let w = 0; w < work.rows.seg.length; w++) if (work.rows.seg[w] === seg) ways[(work.rows.edge[w] ?? 0) % 2 === 0 ? "east" : "west"] = cost[w] ?? 0;
    expect(ways.east).toBeGreaterThan(ways.west);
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
    expect(trafficVolume(state, northMiddle, MORNING, FORWARD)).toBe(SHARE * cars);
    expect(trafficRoadVolume(state, southMiddle, MORNING)).toBe(0);
    for (let k = 0; k < 12; k++) day(state, table);
    const n = trafficVolume(state, northMiddle, MORNING, FORWARD);
    const s = trafficVolume(state, southMiddle, MORNING, FORWARD);
    // Every car is on one route or the other, and each carries a good share.
    expect(n + s).toBeCloseTo(cars * loaded(13), 6);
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

  it("loads a trip inside one zone onto the zone's own streets, shared out by length and half each way", () => {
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
    expect(trafficRoadVolume(state, short, MORNING)).toBeCloseTo((total * ls) / all, 9);
    expect(trafficRoadVolume(state, long, MORNING)).toBeCloseTo((total * ll) / all, 9);
    expect(trafficRoadVolume(state, out, MORNING)).toBeCloseTo((total * lo) / all, 9);
    for (const seg of [short, long, out]) expect(trafficVolume(state, seg, MORNING, FORWARD)).toBe(trafficVolume(state, seg, MORNING, BACKWARD));
  });
});

describe("the traffic in state (#477)", () => {
  it("refuses a save whose traffic is malformed", () => {
    const good = createTraffic(4);
    expect(checkTraffic(good, 10)).toBeNull();
    const landed = { ...good, from: 5, periodFrom: Float64Array.of(5, -1, 2, 5), volume: new Float64Array(16), freight: new Float64Array(16), time: new Float64Array(16).fill(3), routed: new Float64Array(16).fill(3), routedEarlier: new Float64Array(16).fill(3), routedEarliest: new Float64Array(16).fill(3) };
    expect(checkTraffic(landed, 10)).toBeNull();
    // By period, the tick of the last job that routed it (#569): one of them the traffic's own, none later, none before any landed.
    expect(checkTraffic({ ...landed, periodFrom: Float64Array.of(4, -1, 2, 4) }, 10)).toMatch(/no period is from/);
    expect(checkTraffic({ ...landed, periodFrom: Float64Array.of(5, 6, 2, 5) }, 10)).toMatch(/a period is from/);
    expect(checkTraffic({ ...landed, periodFrom: Float64Array.of(5, 2.5, 2, 5) }, 10)).toMatch(/a period is from/);
    expect(checkTraffic({ ...landed, periodFrom: Float64Array.of(5, 5, 5) }, 10)).toMatch(/one a period/);
    expect(checkTraffic({ ...good, periodFrom: Float64Array.of(-1, 3, -1, -1) }, 10)).toMatch(/a period is from/);
    expect(checkTraffic({ ...landed, from: 10 }, 10)).toMatch(/before this/);
    expect(checkTraffic({ ...good, stamp: Float64Array.of(11) }, 10)).toMatch(/stamp/);
    expect(checkTraffic({ ...good, stamp: Float64Array.of(0.5) }, 10)).toMatch(/stamp/);
    expect(checkTraffic({ ...landed, time: new Float64Array(15) }, 10)).toMatch(/length/);
    // Each segment has a figure for each period and direction (#568).
    expect(checkTraffic({ ...landed, volume: new Float64Array(12), freight: new Float64Array(12), time: new Float64Array(12), routed: new Float64Array(12), routedEarlier: new Float64Array(12), routedEarliest: new Float64Array(12) }, 10)).toMatch(/whole segments/);
    // The earlier passes' times are the same length as the last's (#1001), and each pass's weight a share.
    expect(checkTraffic({ ...landed, routedEarlier: new Float64Array(12) }, 10)).toMatch(/length/);
    expect(checkTraffic({ ...landed, passWeight: new Float64Array(P) }, 10)).toMatch(/weights/);
    expect(checkTraffic({ ...landed, passWeight: new Float64Array(3 * P).fill(0.5) }, 10)).toMatch(/add up/);
    expect(checkTraffic({ ...landed, passWeight: new Float64Array(3 * P).fill(-0.1) }, 10)).toMatch(/share/);
    expect(checkTraffic({ ...landed, volume: new Float64Array(16).fill(-1) }, 10)).toMatch(/volume/);
    expect(checkTraffic({ ...landed, routed: new Float64Array(16).fill(Number.NaN) }, 10)).toMatch(/routed/);
    // Figures from no job, unless the first job is part way through landing, its first parts in the arrays before `from` moves (#592).
    const early = { ...good, volume: new Float64Array(F), freight: new Float64Array(F), time: new Float64Array(F), routed: new Float64Array(F), routedEarlier: new Float64Array(F), routedEarliest: new Float64Array(F) };
    expect(checkTraffic(early, 10)).toMatch(/no job/);
    expect(checkTraffic(early, 10, true)).toBeNull();
    expect(checkTraffic({ ...good, extra: 1 }, 10)).toMatch(/unknown/);
    // The figures by zone (#480): none before a job, one set a zone after.
    const zones = { shopTrips: new Float64Array(TRAFFIC_ZONES), shopWorkers: new Float64Array(TRAFFIC_ZONES), shopTripsMade: 7, freightCongested: new Float64Array(TRAFFIC_ZONES * P), freightFree: new Float64Array(TRAFFIC_ZONES * P) };
    expect(checkTraffic({ ...landed, ...zones }, 10)).toBeNull();
    expect(checkTraffic({ ...good, shopTrips: zones.shopTrips }, 10)).toMatch(/no job/);
    expect(checkTraffic({ ...landed, ...zones, freightFree: new Float64Array(TRAFFIC_ZONES) }, 10)).toMatch(/traffic zone/);
    expect(checkTraffic({ ...landed, ...zones, shopWorkers: new Float64Array(TRAFFIC_ZONES).fill(-1) }, 10)).toMatch(/shopWorkers/);
    expect(checkTraffic({ ...landed, ...zones, shopTripsMade: Number.NaN }, 10)).toMatch(/shopping trips made/);
    const { shopTripsMade, ...noMade } = { ...landed, ...zones };
    void shopTripsMade;
    expect(checkTraffic(noMade, 10)).toMatch(/no field "shopTripsMade"/);
    // The daily balance (#948): none before a job, and whole figures whose totals are the zones' added up after.
    const trade = new Float64Array(TRAFFIC_ZONES * TRADE_FIGURES);
    trade[3] = 250;
    const tradeTotals = new Float64Array(TRADE_FIGURES);
    tradeTotals[3] = 250;
    expect(checkTraffic({ ...landed, ...zones, trade, tradeTotals }, 10)).toBeNull();
    expect(checkTraffic({ ...good, trade, tradeTotals }, 10)).toMatch(/no job/);
    expect(checkTraffic({ ...landed, ...zones, trade, tradeTotals: new Float64Array(TRADE_FIGURES) }, 10)).toMatch(/added up/);
    expect(checkTraffic({ ...landed, ...zones, trade: new Float64Array(TRAFFIC_ZONES * TRADE_FIGURES).fill(-1000), tradeTotals }, 10)).toMatch(/whole numbers/);
    // A saved output from a job started on another tick is refused.
    const output = {
      start: Float64Array.of(5),
      periods: Float64Array.of(2),
      volume: new Float64Array(4),
      freight: new Float64Array(4),
      time: new Float64Array(4),
      routed: new Float64Array(4),
      spill: new Uint16Array(4),
      shopTrips: new Float64Array(TRAFFIC_ZONES),
      shopTripsMade: Float64Array.of(0),
      freightCongested: new Float64Array(TRAFFIC_ZONES),
      freightFree: new Float64Array(TRAFFIC_ZONES),
      trade: new Float64Array(TRAFFIC_ZONES * TRADE_FIGURES),
      tradeTotals: new Float64Array(TRADE_FIGURES),
      junctionFactor: new Float64Array(0),
      modeTrips: new Float64Array(TRAFFIC_ZONES * 4),
      // No line's figures (M6-08), as a city with no line gives, and no bus trips (M6-09).
      ...noLineOutput(),
      ...busOutputOf(createBusTrips()),
      // And no bike trips (M6-11).
      ...bikeOutputOf(createBikeTrips()),
    };
    expect(checkAssignmentOutput(output, 5)).toBeNull();
    // The lines' figures (M6-08): each its own kind of array, packed, or none.
    expect(checkAssignmentOutput({ ...output, lineFrom: Float64Array.of(5) }, 5)).toMatch(/lines' figures/);
    expect(checkAssignmentOutput({ ...output, lineHopTime: new Int32Array(0) }, 5)).toMatch(/lines' figures/);
    const { linePath, ...noPath } = output;
    void linePath;
    expect(checkAssignmentOutput(noPath, 5)).toMatch(/the lines'/);
    // The trips by mode (M6-07): one a zone and mode, or none, as a job saved before version 63 gives.
    expect(checkAssignmentOutput({ ...output, modeTrips: new Float64Array(0) }, 5)).toBeNull();
    expect(checkAssignmentOutput({ ...output, modeTrips: new Float64Array(TRAFFIC_ZONES) }, 5)).toMatch(/modeTrips/);
    expect(checkAssignmentOutput({ ...output, modeTrips: new Float64Array(TRAFFIC_ZONES * 4).fill(-1) }, 5)).toMatch(/modeTrips/);
    // The delay spilled back (#954): whole hundredths in 16 bits, one a figure, or none, as a job saved before version 58 gives.
    expect(checkAssignmentOutput({ ...output, spill: new Uint16Array(0) }, 5)).toBeNull();
    expect(checkAssignmentOutput({ ...output, spill: Uint16Array.of(0, 1500, 0, 0) }, 5)).toBeNull();
    expect(checkAssignmentOutput({ ...output, spill: Float64Array.of(0, 1500, 0, 0) }, 5)).toMatch(/Uint16Array/);
    expect(checkAssignmentOutput({ ...output, spill: new Uint16Array(2) }, 5)).toMatch(/differ/);
    // The junctions' factors (#953): one a node and period, at least 1, or none, as a job saved before version 57 gives.
    expect(checkAssignmentOutput({ ...output, junctionFactor: Float64Array.of(1, 1.5) }, 5)).toBeNull();
    expect(checkAssignmentOutput({ ...output, junctionFactor: Float64Array.of(0.5) }, 5)).toMatch(/factors/);
    expect(checkAssignmentOutput({ ...output, junctionFactor: Float64Array.of(Infinity) }, 5)).toMatch(/factors/);
    expect(checkAssignmentOutput({ ...output, periods: Float64Array.of(1, 2), volume: new Float64Array(8), freight: new Float64Array(8), time: new Float64Array(8), routed: new Float64Array(8), spill: new Uint16Array(8), freightCongested: new Float64Array(2 * TRAFFIC_ZONES), freightFree: new Float64Array(2 * TRAFFIC_ZONES), junctionFactor: Float64Array.of(1, 1, 1) }, 5)).toMatch(/factors/);
    // The daily balance (#948): one set a zone and the city's, whole thousandths adding up, or none, as a job saved before version 53 gives.
    expect(checkAssignmentOutput({ ...output, trade: new Float64Array(0), tradeTotals: new Float64Array(0) }, 5)).toBeNull();
    expect(checkAssignmentOutput({ ...output, trade: new Float64Array(TRAFFIC_ZONES) }, 5)).toMatch(/trade/);
    expect(checkAssignmentOutput({ ...output, trade: new Float64Array(TRAFFIC_ZONES * TRADE_FIGURES).fill(0.5) }, 5)).toMatch(/whole/);
    expect(checkAssignmentOutput({ ...output, tradeTotals: new Float64Array(TRADE_FIGURES).fill(1) }, 5)).toMatch(/added up/);
    expect(checkAssignmentOutput(output, 6)).toMatch(/job's/);
    // One to four periods, ascending (#569): a period that is not one, or one twice, is refused.
    expect(checkAssignmentOutput({ ...output, periods: Float64Array.of(P) }, 5)).toMatch(/period/);
    expect(checkAssignmentOutput({ ...output, periods: new Float64Array(0) }, 5)).toMatch(/period/);
    expect(checkAssignmentOutput({ ...output, periods: Float64Array.of(2, 2) }, 5)).toMatch(/ascending/);
    expect(checkAssignmentOutput({ ...output, freightFree: new Float64Array(3) }, 5)).toMatch(/freightFree/);
    // By edge, two directions a segment (#568).
    expect(checkAssignmentOutput({ ...output, volume: new Float64Array(3), freight: new Float64Array(3), time: new Float64Array(3), routed: new Float64Array(3) }, 5)).toMatch(/two directions/);
    // Every period: four figures a segment each way, and the zones' freight times four a zone.
    const four = {
      ...output,
      periods: Float64Array.of(0, 1, 2, 3),
      volume: new Float64Array(16),
      freight: new Float64Array(16),
      time: new Float64Array(16),
      routed: new Float64Array(16),
      spill: new Uint16Array(16),
      freightCongested: new Float64Array(4 * TRAFFIC_ZONES),
      freightFree: new Float64Array(4 * TRAFFIC_ZONES),
    };
    expect(checkAssignmentOutput(four, 5)).toBeNull();
    expect(checkAssignmentOutput({ ...four, freightFree: new Float64Array(TRAFFIC_ZONES) }, 5)).toMatch(/freightFree/);
    expect(checkAssignmentOutput({ ...four, volume: new Float64Array(12), freight: new Float64Array(12), time: new Float64Array(12), routed: new Float64Array(12), spill: new Uint16Array(12) }, 5)).toMatch(/two directions/);
    expect(checkAssignmentOutput({ ...output, shopTripsMade: Float64Array.of(-1) }, 5)).toMatch(/shopping trips made/);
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
    const landed = {
      ...stamped,
      from: 8,
      periodFrom: Float64Array.of(8, 8, 8, -1),
      volume: new Float64Array(5 * F).fill(2),
      freight: new Float64Array(5 * F),
      time: new Float64Array(5 * F).fill(4),
      routed: new Float64Array(5 * F).fill(4),
      routedEarlier: new Float64Array(5 * F).fill(5),
      routedEarliest: new Float64Array(5 * F).fill(6),
      passWeight: Float64Array.of(0.5, 0.5, 0.5, 0, 0.25, 0.25, 0.25, 0, 0.125, 0.125, 0.125, 0),
      shopTrips: new Float64Array(TRAFFIC_ZONES).fill(3),
      shopWorkers: new Float64Array(TRAFFIC_ZONES).fill(1),
      shopTripsMade: 9000,
      freightCongested: new Float64Array(TRAFFIC_ZONES * P).fill(6),
      freightFree: new Float64Array(TRAFFIC_ZONES * P).fill(5),
    };
    const second = trafficDelta(stamped, landed);
    expect(second?.stampIds.length).toBe(0);
    expect(checkTrafficDelta(second, 10)).toBeNull();
    expect(hashState(applyTrafficDelta(stamped, second as NonNullable<typeof second>))).toBe(hashState(landed));
    expect([...(second?.landed?.periodFrom ?? [])]).toEqual([8, 8, 8, -1]);
    // Nothing changed, nothing to send.
    expect(trafficDelta(landed, landed)).toBeUndefined();
    expect(trafficDelta(landed, { ...landed })).toBeUndefined();
  });

  it("goes in a delta as a part's segments' figures alone while a landing lands in parts, and with its last part the zones' figures (#592)", () => {
    const fill = (v: number) => new Float64Array(5 * F).fill(v);
    const sent = { ...createTraffic(5), from: 3, periodFrom: Float64Array.of(3, 3, -1, 3), volume: fill(1), freight: fill(0), time: fill(2), routed: fill(2), routedEarlier: fill(3), routedEarliest: fill(4) };
    // The sim writes part 1 of 2, ids 1 and 3, in place, and puts a new object in state.
    const sim = { ...sent, volume: sent.volume.slice(), freight: sent.freight.slice(), time: sent.time.slice(), routed: sent.routed.slice(), routedEarlier: sent.routedEarlier.slice(), routedEarliest: sent.routedEarliest.slice() };
    const before = { ...sim };
    for (const seg of [1, 3]) for (let i = seg * F; i < (seg + 1) * F; i++) sim.volume[i] = sim.routedEarlier[i] = 7;
    const part = { ...sim };
    const delta = trafficDelta(before, part, { parts: 2, landed: [1] });
    expect(delta?.landed).toBeUndefined();
    expect(delta?.parts?.volume.length).toBe(2 * F);
    expect(delta?.parts?.zones).toBeUndefined();
    const copy = { ...sent, volume: sent.volume.slice(), freight: sent.freight.slice(), time: sent.time.slice(), routed: sent.routed.slice(), routedEarlier: sent.routedEarlier.slice(), routedEarliest: sent.routedEarliest.slice() };
    expect(checkTrafficDelta(delta, 10, copy)).toBeNull();
    const applied = applyTrafficDelta(copy, delta as NonNullable<typeof delta>);
    expect(applied.volume).toBe(copy.volume);
    expect(hashState(applied)).toBe(hashState(part));
    // The last part: `from` moves and the zones' figures go with it.
    const last = { ...part, from: 8, periodFrom: Float64Array.of(8, 3, 8, 8), passWeight: Float64Array.of(0.5, 0, 0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0), shopTrips: new Float64Array(TRAFFIC_ZONES).fill(3), shopWorkers: new Float64Array(TRAFFIC_ZONES).fill(1), shopTripsMade: 9, freightCongested: new Float64Array(TRAFFIC_ZONES * P), freightFree: new Float64Array(TRAFFIC_ZONES * P) };
    const final = trafficDelta(part, last, { parts: 2, landed: [0] });
    expect(final?.parts?.zones?.from).toBe(8);
    // And which job routed each period, which moves with `from` (#569).
    expect([...(final?.parts?.zones?.periodFrom ?? [])]).toEqual([8, 3, 8, 8]);
    expect(checkTrafficDelta(final, 10, applied)).toBeNull();
    expect(hashState(applyTrafficDelta(applied, final as NonNullable<typeof final>))).toBe(hashState(last));
    // Without the parts, a move of `from` sends every figure; two landings at once too.
    expect(trafficDelta(part, last)?.landed).toBeDefined();
    expect(trafficDelta(part, last, "whole")?.landed).toBeDefined();
    // Refused: parts that do not fit the copy, out of range or out of order, or figures short of their segments.
    const p = delta?.parts as NonNullable<NonNullable<typeof delta>["parts"]>;
    expect(checkTrafficDelta(delta, 10, { ...copy, volume: new Float64Array(4 * F) })).toMatch(/do not fit/);
    expect(checkTrafficDelta({ ...delta, parts: { ...p, landed: Int32Array.of(2) } }, 10)).toMatch(/ascending parts/);
    expect(checkTrafficDelta({ ...delta, parts: { ...p, landed: Int32Array.of(1, 0) } }, 10)).toMatch(/ascending parts/);
    expect(checkTrafficDelta({ ...delta, parts: { ...p, time: new Float64Array(F) } }, 10)).toMatch(/time/);
    expect(checkTrafficDelta({ ...delta, parts: { ...p, volume: new Float64Array(2 * F).fill(-1) } }, 10)).toMatch(/volume/);
    expect(checkTrafficDelta({ ...final, landed: last }, 10)).toMatch(/both/);
  });

  it("keeps room in the per-period arrays for whole blocks of segment ids, and makes them again only when the id limit passes one (#592)", () => {
    const state = createBareState(1);
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
      [625, 125],
    ]);
    const table = commutes(onePair(trafficZoneAt(125, 125), trafficZoneAt(625, 125), 600));
    day(state, table);
    expect(trafficSlots(segmentIdLimit(state.roads))).toBe(TRAFFIC_ROOM);
    const arrays = state.traffic;
    for (const key of ["volume", "freight", "time", "routed"] as const) expect(arrays[key].length).toBe(TRAFFIC_ROOM * F);
    // More segments inside the room: the next landing writes into the same arrays, and each new segment holds its figures.
    const more = line(state.roads, [
      [625, 125],
      [625, 375],
    ]).segs;
    day(state, table);
    for (const key of ["volume", "freight", "time", "routed"] as const) expect(state.traffic[key]).toBe(arrays[key]);
    for (const seg of [...segs, ...more]) expect(trafficTime(state, seg, MORNING, FORWARD)).toBeGreaterThan(0);
    // Every id past the limit holds nothing.
    const limit = segmentIdLimit(state.roads);
    for (const key of ["volume", "freight", "time", "routed"] as const) expect(state.traffic[key].subarray(limit * F).every((v) => v === 0)).toBe(true);
    // Past the room: new arrays, a whole block more.
    const points: [number, number][] = Array.from({ length: TRAFFIC_ROOM + 2 }, (_, k) => [900 + 4 * k, 900]);
    line(state.roads, points);
    day(state, table);
    expect(state.traffic.volume).not.toBe(arrays.volume);
    expect(state.traffic.volume.length).toBe(2 * TRAFFIC_ROOM * F);
    expect(checkTraffic(state.traffic, state.tick + 1)).toBeNull();
  });

  it("gives the job the figures of the periods it routes as state holds them, picked out in the work, not the step (#612)", () => {
    const state = createBareState(1);
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
      [625, 125],
      [875, 125],
      [1125, 125],
    ]);
    day(state, commutes(onePair(trafficZoneAt(125, 125), trafficZoneAt(1125, 125), 400)));
    // A figure of its own at every place, so a figure read from the wrong period or direction shows.
    // The arrays end at the segments there are now, so one built later is past their end.
    const t = state.traffic;
    const held = segmentIdLimit(state.roads) * F;
    const volume = Float64Array.from({ length: held }, (_, i) => 1000 + i);
    const freight = Float64Array.from({ length: held }, (_, i) => 2000 + i);
    const time = Float64Array.from({ length: held }, (_, i) => 3000 + i);
    // A segment stamped since the last job started does not hold its figures; nor one built since, nor one removed.
    const stamp = new Float64Array(held / F);
    stamp.set(t.stamp);
    stamp[segs[1] as number] = t.from + 5;
    state.traffic = { ...t, volume, freight, time, stamp };
    expect(trafficVolume(state, segs[1] as number, MORNING, FORWARD)).toBe(0);
    const built = line(state.roads, [
      [1125, 125],
      [1125, 375],
    ]).segs[0] as number;
    removeSegment(state.roads, segs[3] as number);
    const limit = segmentIdLimit(state.roads);
    expect(built * F).toBe(held);
    for (const periods of [[MORNING], [0, 2, 3], [1, 3], [0, 1, 2, 3]]) {
      const input = routedFigures(assignmentInput(state, periods));
      const n = periods.length;
      expect(input.volume.length).toBe(2 * n * limit);
      for (let seg = 0; seg < limit; seg++) {
        periods.forEach((p, k) => {
          for (const dir of [FORWARD, BACKWARD]) {
            const i = figureIndex(seg, k, dir, n);
            const road = seg !== segs[3];
            expect(input.volume[i]).toBe(road ? trafficVolume(state, seg, p, dir) : 0);
            expect(input.freight[i]).toBe(road ? trafficFreight(state, seg, p, dir) : 0);
            expect(input.time[i]).toBe(road ? trafficTime(state, seg, p, dir) : 0);
          }
        });
      }
    }
    // The held segments read state's figures, the stamped and the new one their free-flow time with no cars.
    const all = routedFigures(assignmentInput(state, [0, 1, 2, 3]));
    expect(all.volume[figureIndex(segs[0] as number, 2, BACKWARD, 4)]).toBe(1000 + (segs[0] as number) * F + 2 * 2 + 1);
    expect(all.volume[figureIndex(segs[1] as number, 2, BACKWARD, 4)]).toBe(0);
    expect(all.time[figureIndex(built, 0, FORWARD, 4)]).toBe(freeFlowTime(state.roads, built, true));
  });

  it("gives a rebuild part way through a morning landing the congested times the whole landing leaves (#592)", () => {
    const state = createBareState(1);
    const { segs } = line(state.roads, [
      [125, 125],
      [375, 125],
      [625, 125],
      [875, 125],
    ]);
    const table = commutes(onePair(trafficZoneAt(125, 125), trafficZoneAt(875, 125), 4000));
    day(state, table);
    // The next job: its output, then a segment stamped after it started, and one built after it.
    state.tick += 100;
    const work = workOn(state, table);
    assignPeriod(work);
    const output = work.output;
    const start = output.start[0] as number;
    const stamp = new Float64Array(segmentIdLimit(state.roads));
    stamp.set(state.traffic.stamp);
    stamp[segs[1] as number] = start + 5;
    state.traffic = { ...state.traffic, stamp };
    line(state.roads, [
      [875, 125],
      [875, 375],
    ]);
    // Its first part landed on the tick before, the rest to come.
    state.tick = start + 97;
    applyAssignmentPart(state, output, 0, 4);
    state.jobs = { ...state.jobs, flight: [{ id: 9, kind: "assignment", start, land: start + 96, output }] };
    // The times the whole output leaves: landed at once on a copy.
    const t = state.traffic;
    const whole: SimState = { ...state, traffic: { ...t, volume: t.volume.slice(), freight: t.freight.slice(), time: t.time.slice(), routed: t.routed.slice() } };
    applyAssignment(whole, output);
    const basis = landingBasis(state, junctionDelays(state.roads));
    expect(basis).toEqual(congestedBasis(whole));
    expect(basis).not.toEqual(congestedBasis(state));
    // Another period's landing leaves the morning's times as they read.
    state.jobs = { ...state.jobs, flight: [{ id: 9, kind: "assignment", start, land: start + 96, output: { ...output, periods: Float64Array.of(1) } }] };
    expect(landingBasis(state, junctionDelays(state.roads))).toBeNull();
  });
});
