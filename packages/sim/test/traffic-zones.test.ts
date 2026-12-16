import { describe, expect, it } from "vitest";
import trafficJson from "../balance/traffic.json";
import roadsJson from "../balance/roads.json";
import {
  BUILDING_TYPES,
  cellAt,
  createState,
  deserialize,
  findLot,
  serialize,
  step,
  submit,
  type Command,
  type SimState,
} from "../src/index";
import { addBuilding } from "../src/buildings/buildings";
import { lotCentres } from "../src/buildings/where";
import { ROAD_TYPES, checkRoadBalance, roadTypeIndex } from "../src/roads/balance";
import { NODE_FIXED, addNode, addSegment, createRoadNetwork, isNode, nodeIdLimit, segmentsAt } from "../src/roads/network";
import { PERIODS, TRAFFIC_BALANCE, TRIP_KINDS, checkTrafficBalance } from "../src/traffic/balance";
import {
  NO_ZONE,
  TRAFFIC_ZONES,
  TRAFFIC_ZONES_PER_SIDE,
  TRAFFIC_ZONE_SIZE,
  buildTrafficZones,
  buildingTrafficZone,
  canJoinTrafficZone,
  fileJoinNodes,
  nearestJoinNode,
  trafficZoneAt,
  zoneJoins,
  type TrafficZones,
} from "../src/traffic/zones";
import { credited } from "./credited";

// M5-10: the traffic balance file and the traffic zones.

type Bag = Record<string, unknown>;
const copy = (): Bag => JSON.parse(JSON.stringify(trafficJson)) as Bag;

/** The object at dotted `path` in `data`. */
function at(data: Bag, path: string): Bag {
  let v: unknown = data;
  for (const key of path.split(".")) v = (v as Bag)[key];
  return v as Bag;
}

/** `data` with the field at dotted `path` set to `value`, or taken out when `value` is undefined. */
function edit(data: Bag, path: string, value?: unknown): Bag {
  const keys = path.split(".");
  const last = keys.pop() ?? "";
  const parent = keys.length === 0 ? data : at(data, keys.join("."));
  if (value === undefined) Reflect.deleteProperty(parent, last);
  else parent[last] = value;
  return data;
}

describe("the traffic balance", () => {
  it("loads, and every figure has a source", () => {
    expect(checkTrafficBalance(trafficJson)).toEqual([]);
    expect(TRAFFIC_BALANCE.zones.sizeMetres.value).toBe(250);
    expect(TRAFFIC_BALANCE.congestion.alpha).toBe(0.15);
    expect(TRAFFIC_BALANCE.congestion.beta).toBe(4);
  });

  it("fails on a period share that does not add to one", () => {
    expect(checkTrafficBalance(edit(copy(), "periods.share.shopping.midday", 0.5)).join()).toContain("periods.share.shopping must add to 1");
    for (const kind of TRIP_KINDS) {
      expect(checkTrafficBalance(edit(copy(), `periods.share.${kind}.night`)).join(), kind).toContain(`periods.share.${kind}.night is missing`);
    }
  });

  it("fails on hours that do not add to a day", () => {
    expect(checkTrafficBalance(edit(copy(), "periods.hours.night", 10)).join()).toContain("periods.hours must add to 24");
    // Even beside another problem with the periods.
    expect(checkTrafficBalance(edit(edit(copy(), "periods.hours.night", 10), "periods.source")).join()).toContain("periods.hours must add to 24");
  });

  it("fails on a negative rate", () => {
    for (const where of ["trips.commutesPerWorker.value", "trips.shoppingPerHousehold.values.low", "trips.freightPerJob.values.office", "congestion.alpha"]) {
      expect(checkTrafficBalance(edit(copy(), where, -0.5)).join(), where).toContain(`${where} must be a number at least 0`);
    }
    expect(checkTrafficBalance(edit(copy(), "trips.peoplePerCar.values.commute", 0.5)).join()).toContain("trips.peoplePerCar.values.commute must be a number at least 1");
  });

  it("fails on a missing source or source year", () => {
    const figures = [
      "periods",
      "congestion",
      "trips.commutesPerWorker",
      "trips.shoppingPerHousehold",
      "trips.freightPerJob",
      "trips.peoplePerCar",
      "assignment.blendShare",
      "assignment.startTick",
      "assignment.landAfterTicks",
      "sparse.longestDriveSeconds",
      "sparse.destinationsPerOrigin",
      "zones.sizeMetres",
    ];
    for (const where of figures) {
      for (const field of ["source", "sourceYear"]) {
        expect(checkTrafficBalance(edit(copy(), `${where}.${field}`)).join(), `${where}.${field}`).toContain(`${where}.${field} is missing`);
      }
      expect(checkTrafficBalance(edit(copy(), `${where}.sourceYear`, 2031)).join(), where).toContain(`${where}.sourceYear must be a year from 1900 to 2026`);
    }
  });

  it("fails on a power other than 4, a zone size that does not divide the map, and a road type nothing fronts", () => {
    expect(checkTrafficBalance(edit(copy(), "congestion.beta", 3)).join()).toContain("congestion.beta must be 4");
    expect(checkTrafficBalance(edit(copy(), "zones.sizeMetres.value", 700)).join()).toContain("zones.sizeMetres must divide the map");
    expect(checkTrafficBalance(edit(copy(), "zones.joinRoadTypes", ["street"])).join()).toContain('zones has an unknown field "joinRoadTypes"');
    const bikes = { value: 1, source: "x", sourceYear: 2026 };
    expect(checkTrafficBalance(edit(copy(), "trips.bikesPerHousehold", bikes)).join()).toContain('trips has an unknown field "bikesPerHousehold"');
  });

  it("has the four periods in order", () => {
    expect(PERIODS).toEqual(["morningPeak", "midday", "eveningPeak", "night"]);
    expect(Object.keys(trafficJson.periods.hours)).toEqual([...PERIODS]);
  });

  it("gives every road type's capacity a source and year in roads.json", () => {
    for (const type of ROAD_TYPES) {
      expect(type.capacitySource.source.length, type.id).toBeGreaterThan(0);
      expect(type.capacitySource.sourceYear, type.id).toBeGreaterThanOrEqual(1900);
    }
    for (const field of ["source", "sourceYear"]) {
      const bad = JSON.parse(JSON.stringify(roadsJson)) as { kinds: { road: { medium: { capacitySource: Record<string, unknown> } } } };
      Reflect.deleteProperty(bad.kinds.road.medium.capacitySource, field);
      expect(checkRoadBalance(bad).join()).toContain(`kinds.road.medium.capacitySource.${field} is missing`);
    }
  });
});

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000)
// (build-road.test.ts). Zone edges fall every 250 m: x 4250, 4500, 4750 and
// z 4500, 4750.
const SEED = 2026;
const CELL = 8;
const zoneOf = (column: number, row: number): number => row * TRAFFIC_ZONES_PER_SIDE + column;

let seq = 0;
function ok(state: SimState, type: string, payload: unknown): void {
  const c: Command = { seq: ++seq, playerId: "p1", type, payload };
  expect(submit(state, c), type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

// The street of the town: east along z 4510 from x 4300 to 4480, both its
// nodes in zone (17, 18). Its north strip runs from z 4505 back to 4457, in
// the zone above, (17, 17), which has no node: its houses join at the
// street's nearest node. Its south strip is in (17, 18) with the nodes.
const STREET_Z = 4510;
const WEST = 4300;
const EAST = 4480;
const NORTH_ZONE = zoneOf(17, 17);
const STREET_ZONE = zoneOf(17, 18);

/** The centre of the cell `place` along from the street's west end and `k` deep, in the north strip or the south. */
const cellCentre = (place: number, k: number, north: boolean): [number, number] => [
  WEST + CELL * place + CELL / 2,
  north ? STREET_Z - 5 - CELL * k - CELL / 2 : STREET_Z + 5 + CELL * k + CELL / 2,
];

/** Houses at places 0, 5 and 10 of both strips: three that front the street from the north zone, three from its own. */
function town(): { state: SimState; north: number[]; south: number[] } {
  const state = credited(createState(SEED));
  ok(state, "BuildRoad", { from: { x: WEST, z: STREET_Z }, to: { x: EAST, z: STREET_Z }, type: "street" });
  for (const north of [true, false]) {
    const [x0, z0] = cellCentre(0, 0, north);
    const [x1] = cellCentre(19, 0, north);
    const z = north ? z0 - (CELL * 5) / 2 : z0 + (CELL * 5) / 2;
    ok(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: x0 - 2, z }, to: { x: x1 + 2, z }, width: CELL * 5 + 4 }] });
  }
  const placed = { north: [] as number[], south: [] as number[] };
  for (const north of [true, false]) {
    for (const place of [0, 5, 10]) {
      const [x, z] = cellCentre(place, 0, north);
      const cell = cellAt(state, x, z);
      if (!cell) throw new Error(`no cell at ${x}, ${z}`);
      const found = findLot(state, { segment: cell.segment, side: cell.side, place: cell.place, depth: cell.depth });
      if (!found.ok) throw new Error(found.reason);
      const type = BUILDING_TYPES[found.lot.type];
      if (!type) throw new Error("no such type");
      (north ? placed.north : placed.south).push(addBuilding(state, { ...found.lot, residents: type.residents[0], variant: 0 }));
    }
  }
  return { state, ...placed };
}

/** The node at (x, z), or -1. */
function nodeAt(state: SimState, x: number, z: number): number {
  const net = state.roads;
  for (let n = 0; n < nodeIdLimit(net); n++) if (isNode(net, n) && net.nodeX[n] === x && net.nodeZ[n] === z) return n;
  return -1;
}

const streetSeconds = (metres: number): number => (metres * 3.6) / (ROAD_TYPES[roadTypeIndex("street")]?.speedKmh ?? 0);

/** Every join in every zone, checked against the rules a join must keep. */
function checkJoins(state: SimState, zones: TrafficZones): void {
  for (let zone = 0; zone < TRAFFIC_ZONES; zone++) {
    const joins = zoneJoins(zones, zone);
    for (const join of joins) {
      expect(canJoinTrafficZone(state.roads, join.node)).toBe(true);
      expect((state.roads.nodeFlags[join.node] ?? 0) & NODE_FIXED).toBe(0);
      if (zones.outside[zone] === 0) expect(trafficZoneAt(state.roads.nodeX[join.node] ?? 0, state.roads.nodeZ[join.node] ?? 0)).toBe(zone);
    }
    expect(joins.map((j) => j.node)).toEqual([...joins.map((j) => j.node)].sort((a, b) => a - b));
    // A zone's weights add up to its buildings, wherever they load.
    if (joins.length > 0) expect(joins.reduce((sum, j) => sum + j.weight, 0), `zone ${zone}`).toBe(zones.buildings[zone]);
  }
}

describe("traffic zones", () => {
  it("are a 48 by 48 grid of 250 m squares, off-map points in the edge squares", () => {
    expect(TRAFFIC_ZONE_SIZE).toBe(250);
    expect(TRAFFIC_ZONES_PER_SIDE).toBe(48);
    expect(TRAFFIC_ZONES).toBe(2304);
    expect(trafficZoneAt(0, 0)).toBe(0);
    expect(trafficZoneAt(249.99, 0)).toBe(0);
    expect(trafficZoneAt(250, 0)).toBe(1);
    expect(trafficZoneAt(0, 250)).toBe(48);
    expect(trafficZoneAt(-10, -10)).toBe(0);
    expect(trafficZoneAt(1e6, 1e6)).toBe(2303);
  });

  it("find each building's zone from its lot's centre", () => {
    const { state, north, south } = town();
    const zones = buildTrafficZones(state);
    const { x, z } = lotCentres(state);
    for (const id of [...north, ...south]) {
      expect(zones.buildingZone[id]).toBe(trafficZoneAt(x[id] ?? 0, z[id] ?? 0));
      expect(buildingTrafficZone(state, id)).toBe(zones.buildingZone[id]);
    }
    for (const id of north) expect(zones.buildingZone[id]).toBe(NORTH_ZONE);
    for (const id of south) expect(zones.buildingZone[id]).toBe(STREET_ZONE);
    expect(zones.buildings[NORTH_ZONE]).toBe(3);
    expect(zones.buildings[STREET_ZONE]).toBe(3);
    expect(buildingTrafficZone(state, 999)).toBe(NO_ZONE);
  });

  it("join a zone at its road nodes, weighted by the buildings that front them, with start times from its centre", () => {
    const { state, south } = town();
    const zones = buildTrafficZones(state);
    checkJoins(state, zones);
    const west = nodeAt(state, WEST, STREET_Z);
    const east = nodeAt(state, EAST, STREET_Z);
    const joins = zoneJoins(zones, STREET_ZONE);
    expect(joins.map((j) => j.node)).toEqual([west, east].sort((a, b) => a - b));
    expect(zones.outside[STREET_ZONE]).toBe(0);
    // Each south house counts once, at the street's end nearer it: they are all on the west half.
    const weights = new Map(joins.map((j) => [j.node, j.weight]));
    expect(weights.get(west)).toBe(south.length);
    expect(weights.get(east)).toBe(0);
    // The centre is the middle of the zone's houses.
    const { x, z } = lotCentres(state);
    const cx = south.reduce((s, id) => s + (x[id] ?? 0), 0) / south.length;
    const cz = south.reduce((s, id) => s + (z[id] ?? 0), 0) / south.length;
    expect(zones.centreX[STREET_ZONE]).toBeCloseTo(cx, 9);
    expect(zones.centreZ[STREET_ZONE]).toBeCloseTo(cz, 9);
    for (const join of joins) {
      const metres = Math.hypot((state.roads.nodeX[join.node] ?? 0) - cx, (state.roads.nodeZ[join.node] ?? 0) - cz);
      expect(join.startSeconds).toBeCloseTo(streetSeconds(metres), 9);
    }
    // The houses are on the west half, so the west node is the nearer start.
    const byNode = new Map(joins.map((j) => [j.node, j.startSeconds]));
    expect(byNode.get(west)).toBeLessThan(byNode.get(east) ?? 0);
  });

  it("join a zone whose only road is outside it at the nearest road node", () => {
    const { state, north } = town();
    const zones = buildTrafficZones(state);
    expect(zones.outside[NORTH_ZONE]).toBe(1);
    const joins = zoneJoins(zones, NORTH_ZONE);
    // Its houses are near the street's west end.
    expect(joins.map((j) => j.node)).toEqual([nodeAt(state, WEST, STREET_Z)]);
    expect(joins[0]?.weight).toBe(north.length);
    const metres = Math.hypot(WEST - (zones.centreX[NORTH_ZONE] ?? 0), STREET_Z - (zones.centreZ[NORTH_ZONE] ?? 0));
    expect(joins[0]?.startSeconds).toBeCloseTo(streetSeconds(metres), 9);
    // A zone with neither a building nor a road joins nowhere.
    expect(zoneJoins(zones, zoneOf(16, 16))).toEqual([]);
  });

  it("leave out the nodes of a highway, an elevated road and an outside connection's stub", () => {
    const { state } = town();
    // Zone (18, 18): a highway and an elevated street across it, and a
    // ground street that ends on the highway's west node.
    ok(state, "BuildRoad", { from: { x: 4520, z: 4700 }, to: { x: 4690, z: 4700 }, type: "street", level: "elevated1" });
    ok(state, "BuildRoad", { from: { x: 4520, z: 4730 }, to: { x: 4690, z: 4730 }, type: "street", level: "tunnel" });
    const net = state.roads;
    const hw = roadTypeIndex("highway");
    const a = addNode(net, 4520, 4600, net.nodeHeight[nodeAt(state, 4520, 4700)] ?? 0);
    const b = addNode(net, 4740, 4600, net.nodeHeight[a] ?? 0);
    addSegment(net, a, b, { type: hw });
    const zones = buildTrafficZones(state);
    checkJoins(state, zones);
    const crossed = zoneOf(18, 18);
    expect(zoneJoins(zones, crossed)).toEqual([]);
    for (const node of [a, b, nodeAt(state, 4520, 4700), nodeAt(state, 4690, 4700), nodeAt(state, 4520, 4730), nodeAt(state, 4690, 4730)]) {
      expect(canJoinTrafficZone(net, node), `node ${node}`).toBe(false);
    }
    // A ground street onto the highway's end joins at both its nodes: the
    // node it shares with the highway is a node of a ground street too.
    const c = addNode(net, 4520, 4540, net.nodeHeight[a] ?? 0);
    addSegment(net, c, a, { type: roadTypeIndex("street") });
    expect(zoneJoins(buildTrafficZones(state), crossed).map((j) => j.node)).toEqual([a, c].sort((p, q) => p - q));
    // The filed nodes are exactly the ones that can join.
    const filed = fileJoinNodes(net);
    for (let n = 0; n < nodeIdLimit(net); n++) expect(filed.nodeZone[n] !== NO_ZONE, `node ${n}`).toBe(canJoinTrafficZone(net, n));
    // The outside connections' fixed nodes never join.
    for (let n = 0; n < nodeIdLimit(net); n++) {
      if (isNode(net, n) && ((net.nodeFlags[n] ?? 0) & NODE_FIXED) !== 0) expect(canJoinTrafficZone(net, n), `node ${n}`).toBe(false);
    }
    expect(segmentsAt(net, a).length).toBe(2);
  });

  it("join a zone with houses that a highway crosses at a street node, never the highway's", () => {
    const { state, north } = town();
    const net = state.roads;
    // Across the north zone, between the houses and the street's west node, nearer the houses than the node is.
    const h = net.nodeHeight[nodeAt(state, WEST, STREET_Z)] ?? 0;
    const a = addNode(net, 4255, 4470, h);
    const b = addNode(net, 4495, 4260, h);
    addSegment(net, a, b, { type: roadTypeIndex("highway") });
    const zones = buildTrafficZones(state);
    checkJoins(state, zones);
    expect(trafficZoneAt(4255, 4470)).toBe(NORTH_ZONE);
    expect(trafficZoneAt(4495, 4260)).toBe(NORTH_ZONE);
    expect(zones.outside[NORTH_ZONE]).toBe(1);
    expect(zoneJoins(zones, NORTH_ZONE)).toEqual([expect.objectContaining({ node: nodeAt(state, WEST, STREET_Z), weight: north.length })]);
  });

  it("find the nearest node in rings, the lower id on a tie, from any zone", () => {
    const net = createRoadNetwork();
    const street = roadTypeIndex("street");
    const pair = (x: number, z: number, x2: number, z2: number): [number, number] => {
      const p = addNode(net, x, z, 0);
      const q = addNode(net, x2, z2, 0);
      addSegment(net, p, q, { type: street });
      return [p, q];
    };
    // From (5, 125) in the corner zone: a node in ring 1 at (499, 499), 627 m
    // off, and one in ring 2 at (500, 125), 495 m off, which wins.
    const [far] = pair(499, 499, 499, 470);
    const [near] = pair(500, 125, 520, 125);
    const filed = fileJoinNodes(net);
    expect(nearestJoinNode(net, filed, 5, 125)).toBe(near);
    expect(far).toBeLessThan(near);
    // Two at the same distance, 1 km either side and four rings out: the lower id.
    const tie2 = createRoadNetwork();
    const u1 = addNode(tie2, 1000, 6000, 0);
    const u2 = addNode(tie2, 3000, 6000, 0);
    addSegment(tie2, u2, u1, { type: street });
    expect(nearestJoinNode(tie2, fileJoinNodes(tie2), 2000, 6000)).toBe(Math.min(u1, u2));
    // Many rings away, from the far corner and from off the map.
    const lone = createRoadNetwork();
    const [l1] = (() => {
      const p = addNode(lone, 100, 100, 0);
      const q = addNode(lone, 130, 100, 0);
      addSegment(lone, p, q, { type: street });
      return [p, q];
    })();
    expect(nearestJoinNode(lone, fileJoinNodes(lone), 11_990, 11_990)).toBe(l1 + 1);
    expect(nearestJoinNode(lone, fileJoinNodes(lone), -50, 100)).toBe(l1);
    // None at all.
    expect(nearestJoinNode(createRoadNetwork(), fileJoinNodes(createRoadNetwork()), 6000, 6000)).toBe(-1);
  });

  it("follow a change of roads", () => {
    const { state, north } = town();
    const before = buildTrafficZones(state);
    expect(before.outside[NORTH_ZONE]).toBe(1);
    // A street inside the north zone, behind the houses.
    ok(state, "BuildRoad", { from: { x: 4330, z: 4405 }, to: { x: 4430, z: 4405 }, type: "street" });
    const after = buildTrafficZones(state);
    checkJoins(state, after);
    const inside = [nodeAt(state, 4330, 4405), nodeAt(state, 4430, 4405)].sort((a, b) => a - b);
    expect(after.outside[NORTH_ZONE]).toBe(0);
    expect(zoneJoins(after, NORTH_ZONE).map((j) => j.node)).toEqual(inside);
    // The houses front the street in the zone below, so each loads at the
    // north zone's node nearest its lot: all are west of x 4380.
    expect(zoneJoins(after, NORTH_ZONE).map((j) => j.weight)).toEqual([north.length, 0]);
    expect(after.buildings[NORTH_ZONE]).toBe(north.length);
    // Undo takes the street away, and the zone joins at the nearest node again.
    ok(state, "Undo", {});
    const undone = buildTrafficZones(state);
    expect(undone.outside[NORTH_ZONE]).toBe(1);
    expect(zoneJoins(undone, NORTH_ZONE)).toEqual(zoneJoins(before, NORTH_ZONE));
  });

  it("are the same built from a save of the city", () => {
    const { state } = town();
    const loaded = deserialize(serialize(state)).state;
    const a = buildTrafficZones(state);
    const b = buildTrafficZones(loaded);
    for (const key of Object.keys(a) as (keyof TrafficZones)[]) expect(Array.from(b[key]), key).toEqual(Array.from(a[key]));
  });
});
