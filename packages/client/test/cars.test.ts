// M5-19 (#483): the cars on screen. Picking pairs by their cars, a car's
// place along its path at a given speed and time scale, and the cars over
// the traffic town through the real host and mirror: each stands for a pop
// `tripPopsMany` gave, drives from its home's lot to its workplace's, and asking
// changes nothing in the sim. #547: turns through a junction on a curve,
// speeding up and braking, a lane of each road, and a gap behind the car
// ahead.
import { describe, expect, it } from "vitest";
import { OUTSIDE_DESTINATION, ROAD_TYPES, TRAFFIC_BALANCE, TRIP_HOME, createState, creditMilestones, draftRoundabout, fundCity, planItems, hashState, segmentEnds, segmentTypeId, step, submit, terrainOf, unlockMilestone, type TripPopsMany, type TripQueryRefusal } from "@city-council/sim";
import { drawnVehicles, drivenCars, generator, pairTrucks, pickPairs, pickWeighted, type PairCars } from "../src/cars/pick";
import { createTrafficCars, freshJunctionFields, stretchesInView, frontageOf, holdAtJunctions, junctionControl, keepGaps, lightAt, viewRadiusFor, type Car, type CarsView, type JunctionControl } from "../src/cars/traffic-cars";
import { carPath, distanceAt, laneOffset, pieceSpeed, placeAt, secondsAt, speedAt, type CarPath, type CarPlace, type PathPiece } from "../src/render/car-path";
import { CARS, CAR_COUNTS } from "../src/render/config";
import { junctionAt, liveRoadSegment, roadTypeOf, segPath, type RoadNet } from "../src/render/road-geometry";
import { SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";
import { giveMainRoad } from "./main-road-net";
import { trafficTown } from "./traffic-town";

/** A built-in road type by id. */
const roadType = (id: string) => ROAD_TYPES.find((t) => t.id === id) ?? (ROAD_TYPES[0] as (typeof ROAD_TYPES)[number]);

describe("picking pairs by their cars", () => {
  it("falls on each index in proportion to its weight", () => {
    expect(pickWeighted([1, 0, 3], 0)).toBe(0);
    expect(pickWeighted([1, 0, 3], 0.24)).toBe(0);
    expect(pickWeighted([1, 0, 3], 0.26)).toBe(2);
    expect(pickWeighted([1, 0, 3], 0.999)).toBe(2);
    expect(pickWeighted([0, 0], 0.5)).toBe(-1);
    expect(pickWeighted([], 0.5)).toBe(-1);
  });

  const pairs: PairCars = {
    origin: [1, 1, 2, 3, 4],
    destination: [2, 1, 5, 6, 7],
    cars: [30, 50, 10, 4, 60],
    freight: [0, 0, 0, 4, 0],
  };

  it("counts only the cars pops drive, and none for a trip inside one zone or to an outside connection", () => {
    expect(drivenCars({ origin: [1], destination: [OUTSIDE_DESTINATION + 2], cars: [9], freight: [0] }, 0)).toBe(0);
    expect(drivenCars(pairs, 0)).toBe(30);
    expect(drivenCars(pairs, 1)).toBe(0);
    expect(drivenCars(pairs, 3)).toBe(0);
  });

  it("counts a pair's trucks, all of an import's or an export's, and none for a trip inside one zone (M5.7-15)", () => {
    expect(pairTrucks({ origin: [1], destination: [OUTSIDE_DESTINATION + 2], cars: [9], freight: [9] }, 0)).toBe(9);
    expect(pairTrucks({ origin: [OUTSIDE_DESTINATION], destination: [3], cars: [5], freight: [5] }, 0)).toBe(5);
    expect(pairTrucks({ origin: [3], destination: [3], cars: [5], freight: [2] }, 0)).toBe(0);
    expect(pairTrucks(pairs, 3)).toBe(4);
    expect(drawnVehicles(pairs, 3)).toBe(4);
    expect(drawnVehicles({ origin: [1], destination: [2], cars: [12], freight: [3] }, 0)).toBe(12);
  });

  it("draws pairs in proportion to the vehicles drawn for them, pops' cars and trucks", () => {
    const random = generator(7);
    const hits = [0, 0, 0, 0, 0];
    const draws = 40_000;
    for (let k = 0; k < draws; k++) {
      const [i] = pickPairs(pairs, 1, random);
      hits[i ?? 0] = (hits[i ?? 0] ?? 0) + 1;
    }
    // 30, 10, 4 trucks and 60 of 104 vehicles; the same-zone pair never.
    expect(hits[1]).toBe(0);
    expect((hits[0] ?? 0) / draws).toBeCloseTo(30 / 104, 1);
    expect((hits[2] ?? 0) / draws).toBeCloseTo(10 / 104, 1);
    expect((hits[3] ?? 0) / draws).toBeCloseTo(4 / 104, 1);
    expect((hits[4] ?? 0) / draws).toBeCloseTo(60 / 104, 1);
  });

  it("draws each pair once, and no more pairs than have vehicles", () => {
    const picked = pickPairs(pairs, 10, generator(1));
    expect([...picked].sort()).toEqual([0, 2, 3, 4]);
  });

  it("repeats a run from the same seed", () => {
    expect(pickPairs(pairs, 3, generator(42))).toEqual(pickPairs(pairs, 3, generator(42)));
  });
});

/** A city with one straight street, 760 m north to south, and the segment it is. */
function straightStreet(): { net: RoadNet; seg: number } {
  const state = createState(2026);
  const result = submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5592, z: 200 }, to: { x: 5592, z: 960 }, type: "street" } });
  expect(result.ok).toBe(true);
  step(state);
  const net = state.roads as RoadNet;
  let seg = -1;
  for (let s = 0; s < net.segFlags.length; s++) if (liveRoadSegment(net, s) && Math.abs((net.segLength[s] ?? 0) - 760) < 1) seg = s;
  expect(seg).toBeGreaterThanOrEqual(0);
  return { net, seg };
}

describe("a car's place along its path", () => {
  it("drives a road at its congested speed times the time scale", () => {
    // 760 m the traffic crosses in 76 s is 10 m/s; at a time scale of 2 the car does 20.
    expect(pieceSpeed(760, 76, 2)).toBe(20);
    expect(pieceSpeed(760, 76, 1)).toBe(10);
    expect(pieceSpeed(760, 0, 2)).toBe(0);
  });

  it("keeps to the right of the way it drives, in the middle of a lane of the road's row of slots", () => {
    // 3 m lanes (M5.6-03): a street's one lane each way, an avenue's two, a one-way's two across it.
    expect(laneOffset(roadType("street"), true, 0)).toBe(1.5);
    expect(laneOffset(roadType("street"), false, 0)).toBe(1.5);
    expect(laneOffset(roadType("avenue"), true, 1)).toBe(4.5);
    expect(laneOffset(roadType("avenue"), false, 5)).toBe(4.5);
    expect(laneOffset(roadType("oneWay"), true, 0)).toBe(-1.5);
    expect(laneOffset(roadType("oneWay"), true, 1)).toBe(1.5);
    // A highway's lanes start past its median.
    expect(laneOffset(roadType("highway"), true, 0)).toBe(3);
    expect(laneOffset(roadType("highway"), false, 2)).toBe(9);
    // A ramp's one lane, between its shoulders, on the centre line.
    expect(laneOffset(roadType("highwayRamp"), true, 0)).toBe(0);
  });

  it("is where its speed and the seconds since it set out put it", () => {
    const { net, seg } = straightStreet();
    const f = segPath(net, seg);
    const flat = () => () => 0;
    const speed = pieceSpeed(f.length, 76, 2);
    // Without speeding up or braking, the whole way at the piece's speed.
    const path = carPath(net, [{ seg, from: 0, to: f.length, speed }], flat, 0, { accel: Infinity });
    expect(path.length).toBeCloseTo(f.length, 6);
    expect(path.duration).toBeCloseTo(f.length / speed, 6);
    expect(distanceAt(path, 10)).toBeCloseTo(10 * speed, 6);
    expect(secondsAt(path, 300)).toBeCloseTo(300 / speed, 6);
    const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    placeAt(path, 10, at);
    const on = f.frame(10 * speed);
    // A lane's width right of the centre line, facing the way it drives.
    const offset = laneOffset(roadType("street"), true, 0);
    expect(Math.hypot(at.x - (on.x + on.nx * offset), at.z - (on.z + on.nz * offset))).toBeLessThan(1e-6);
    // Right of the way it drives: forward cross up, with y up, is (-dz, dx).
    expect((at.x - on.x) * -f.dz + (at.z - on.z) * f.dx).toBeGreaterThan(0);
    expect(at.y).toBeCloseTo(CARS.lift, 9);
    expect(at.seg).toBe(seg);
    expect(at.heading).toBeCloseTo(Math.atan2(f.dz, f.dx), 9);
    // Past its end it waits at the last point.
    placeAt(path, path.duration + 100, at);
    expect(at.x).toBeCloseTo(path.x[path.x.length - 1] ?? 0, 9);
  });

  it("takes each piece at its own speed, either way along a road", () => {
    const { net, seg } = straightStreet();
    const f = segPath(net, seg);
    const flat = () => () => 0;
    // 400 m from B towards A at 20 m/s, then 200 m back at 5 m/s.
    const path = carPath(
      net,
      [
        { seg, from: f.length, to: f.length - 400, speed: 20 },
        { seg, from: f.length - 400, to: f.length - 200, speed: 5 },
      ],
      flat,
      0,
      { accel: Infinity },
    );
    // The turn moves the car across the road between lanes on a curve, a few metres more.
    const across = 2 * laneOffset(roadType("street"), true, 0);
    expect(path.length).toBeGreaterThan(600 + across);
    expect(path.length).toBeLessThan(600 + 3 * across);
    expect(distanceAt(path, 19)).toBeCloseTo(380, 6);
    // The way back takes at least its 200 m at 5 m/s, and the turn more.
    expect(path.duration).toBeGreaterThan(20 + 200 / 5);
    const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    placeAt(path, 10, at);
    // Halfway along the first piece, driving from B towards A.
    expect(at.heading).toBeCloseTo(Math.atan2(-f.dz, -f.dx), 9);
  });

  it("is faster in proportion to the time scale", () => {
    const { net, seg } = straightStreet();
    const f = segPath(net, seg);
    const flat = () => () => 0;
    const slow = carPath(net, [{ seg, from: 0, to: f.length, speed: pieceSpeed(f.length, 76, 1) }], flat, 0, { accel: Infinity });
    const fast = carPath(net, [{ seg, from: 0, to: f.length, speed: pieceSpeed(f.length, 76, 3) }], flat, 0, { accel: Infinity });
    expect(slow.duration / fast.duration).toBeCloseTo(3, 9);
    expect(distanceAt(fast, 5)).toBeCloseTo(3 * distanceAt(slow, 5), 6);
  });
});

/** A city with these roads built, and the piece of each driven from `from` to `to`. */
function roadsFrom(roads: { from: { x: number; z: number }; to: { x: number; z: number }; type: string }[]): { net: RoadNet; piece: (from: { x: number; z: number }, to: { x: number; z: number }, speed: number) => PathPiece } {
  const state = createState(2026);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  roads.forEach((r, k) => {
    const result = submit(state, { seq: k + 1, playerId: "p1", type: "BuildRoad", payload: r });
    expect(result.ok ? "" : JSON.stringify(result)).toBe("");
  });
  step(state);
  const net = state.roads as RoadNet;
  const near = (node: number, p: { x: number; z: number }) => Math.hypot((net.nodeX[node] ?? 0) - p.x, (net.nodeZ[node] ?? 0) - p.z) < 1;
  return {
    net,
    piece(from, to, speed) {
      for (let seg = 0; seg < net.segFlags.length; seg++) {
        if (!liveRoadSegment(net, seg)) continue;
        const a = net.segA[seg] ?? -1;
        const b = net.segB[seg] ?? -1;
        const length = segPath(net, seg).length;
        if (near(a, from) && near(b, to)) return { seg, from: 0, to: length, speed };
        if (near(b, from) && near(a, to)) return { seg, from: length, to: 0, speed };
      }
      throw new Error("no segment between those points");
    },
  };
}

/** The lanes of a road of type `id` driven from A to B, metres right of its centre line, left to right. */
function drivingLanes(id: string): number[] {
  const offsets: number[] = [];
  for (let k = 0; ; k++) {
    const offset = laneOffset(roadType(id), true, k);
    if (offset === offsets.at(-1)) return offsets;
    offsets.push(offset);
  }
}

/** The most the way a car faces turns between two points of its path, radians. */
function sharpestTurn(path: CarPath): number {
  let most = 0;
  for (let i = 2; i < path.x.length; i++) {
    const a = Math.atan2((path.z[i - 1] ?? 0) - (path.z[i - 2] ?? 0), (path.x[i - 1] ?? 0) - (path.x[i - 2] ?? 0));
    const b = Math.atan2((path.z[i] ?? 0) - (path.z[i - 1] ?? 0), (path.x[i] ?? 0) - (path.x[i - 1] ?? 0));
    let d = Math.abs(b - a);
    if (d > Math.PI) d = 2 * Math.PI - d;
    most = Math.max(most, d);
  }
  return most;
}

/** How far right of the line from (ax, az) towards (bx, bz) the point (x, z) is, metres, with y up. */
function rightOf(ax: number, az: number, bx: number, bz: number, x: number, z: number): number {
  const l = Math.hypot(bx - ax, bz - az);
  return ((x - ax) * -(bz - az) + (z - az) * (bx - ax)) / l;
}

describe("a car through a junction, along its lanes and behind other cars (#547)", () => {
  const flat = () => () => 0;
  const corner = { x: 5592, z: 960 };
  const north = { x: 5592, z: 400 };
  const west = { x: 4984, z: 960 };
  const south = { x: 5592, z: 1500 };

  it("turns on a curve inside the junction, not about its node, and slows for it", () => {
    const { net, piece } = roadsFrom([
      { from: north, to: corner, type: "street" },
      { from: corner, to: west, type: "street" },
      { from: corner, to: south, type: "street" },
    ]);
    const node = (() => {
      for (let n = 0; n < net.nodeX.length; n++) if (Math.hypot((net.nodeX[n] ?? 0) - corner.x, (net.nodeZ[n] ?? 0) - corner.z) < 1) return n;
      return -1;
    })();
    const junction = junctionAt(net, node);
    expect(junction).not.toBeNull();
    // South down the first road, then right, west.
    const pieces = [piece(north, corner, 14), piece(corner, west, 14)];
    const path = carPath(net, pieces, flat, 0, { junction: (n) => junctionAt(net, n) });
    // A right turn keeps to the corner, well off the node: the old path drove to the node, a lane off it.
    let nearest = Infinity;
    for (let i = 0; i < path.x.length; i++) nearest = Math.min(nearest, Math.hypot((path.x[i] ?? 0) - corner.x, (path.z[i] ?? 0) - corner.z));
    expect(nearest).toBeGreaterThan(3);
    // A quarter turn, made in steps of a few degrees and not in one.
    expect(sharpestTurn(path)).toBeLessThan(0.35);
    // Through the turn it goes slower than along the roads either side.
    const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    let slowest = Infinity;
    for (let t = 0; t < path.duration; t += 0.05) {
      placeAt(path, t, at);
      if (Math.hypot(at.x - corner.x, at.z - corner.z) < 12) slowest = Math.min(slowest, speedAt(path, t));
    }
    expect(slowest).toBeLessThan(14);
    expect(speedAt(path, secondsAt(path, 200))).toBeCloseTo(14, 6);
    // It keeps right of each road the way it drives.
    const first = 10;
    expect(rightOf(north.x, north.z, corner.x, corner.z, path.x[first] ?? 0, path.z[first] ?? 0)).toBeGreaterThan(0);
    const last = path.x.length - 10;
    expect(rightOf(corner.x, corner.z, west.x, west.z, path.x[last] ?? 0, path.z[last] ?? 0)).toBeGreaterThan(0);
  });

  it("drives straight through where one leg of its trip meets the next at a node, on a side road's name", () => {
    const east = { x: 6200, z: 960 };
    const west = { x: 4984, z: 960 };
    const { net, piece } = roadsFrom([
      { from: north, to: corner, type: "street" },
      { from: east, to: corner, type: "avenue" },
      { from: corner, to: west, type: "avenue" },
    ]);
    const side = piece(north, corner, 14);
    // The pathfinder ends the drive from a lot at the node on the side road: none of it is driven.
    const atNode = { ...side, from: side.to };
    const through = [piece(east, corner, 14), atNode, piece(corner, west, 14)];
    const path = carPath(net, through, flat, 0.25, { junction: (n) => junctionAt(net, n) });
    const straight = carPath(net, [piece(east, corner, 14), piece(corner, west, 14)], flat, 0.25, { junction: (n) => junctionAt(net, n) });
    expect(sharpestTurn(path)).toBeLessThan(0.01);
    expect(path.length).toBeCloseTo(straight.length, 6);
    // It stays in its lane, on the avenue's side the way it drives, across the junction.
    for (let i = 0; i < path.x.length; i++) expect(Math.abs((path.z[i] ?? 0) - (straight.z[i] ?? 0))).toBeLessThan(1e-6);
  });

  it("sets out from rest, keeps to the road's speed and comes to rest at the end", () => {
    const { net, seg } = straightStreet();
    const f = segPath(net, seg);
    const path = carPath(net, [{ seg, from: 0, to: f.length, speed: 20 }], flat, 0);
    expect(speedAt(path, 0)).toBeLessThan(6);
    expect(speedAt(path, path.duration / 2)).toBeCloseTo(20, 6);
    expect(speedAt(path, path.duration - 1e-6)).toBeLessThan(6);
    // From 0 to 20 m/s at CARS.accel takes 20 / accel seconds and 200 / accel metres, give or take a point's step.
    expect(path.duration).toBeGreaterThan(f.length / 20);
    expect(path.duration).toBeLessThan(f.length / 20 + 20 / CARS.accel + 20 / CARS.brake + 1);
  });

  it("keeps a lane of each road, the outer of an avenue's and the only one of a street's, changing gently between them", () => {
    const middle = { x: 5592, z: 700 };
    const { net, piece } = roadsFrom([
      { from: north, to: middle, type: "avenue" },
      { from: middle, to: corner, type: "street" },
    ]);
    const pieces = [piece(north, middle, 14), piece(middle, corner, 14)];
    const path = carPath(net, pieces, flat, 0.75, { junction: (n) => junctionAt(net, n) });
    const side = (i: number) => rightOf(north.x, north.z, corner.x, corner.z, path.x[i] ?? 0, path.z[i] ?? 0);
    // The avenue's outer lane going its way, then the street's lane.
    expect(side(5)).toBeCloseTo(laneOffset(roadType("avenue"), true, 1), 6);
    expect(side(path.x.length - 3)).toBeCloseTo(laneOffset(roadType("street"), true, 0), 6);
    // No step sideways of more than a metre between points.
    for (let i = 1; i < path.x.length; i++) expect(Math.abs(side(i) - side(i - 1))).toBeLessThan(1);
    // The inner lane of the avenue for a share under a half.
    const inner = carPath(net, pieces, flat, 0.25, { junction: (n) => junctionAt(net, n) });
    expect(rightOf(north.x, north.z, corner.x, corner.z, inner.x[5] ?? 0, inner.z[5] ?? 0)).toBeCloseTo(laneOffset(roadType("avenue"), true, 0), 6);
  });

  describe("leaving a highway by an exit (#1122)", () => {
    const from = { x: 3900, z: 2200 };
    const on = { x: 4400, z: 2200 };
    const exit = { x: 4800, z: 2200 };
    const end = { x: 5300, z: 2200 };
    const right = { x: 4950, z: 2290 };
    const left = { x: 4950, z: 2110 };
    const entry = { x: 4250, z: 2290 };
    const city = (type: string, off: { x: number; z: number }) =>
      roadsFrom([
        { from, to: on, type },
        { from: on, to: exit, type },
        { from: exit, to: end, type },
        { from: entry, to: on, type: "highwayRamp" },
        { from: exit, to: off, type: "highwayRamp" },
      ]);
    /** How far right of the highway's centre line a path is at each of its points on the highway, with the metres left to the exit. */
    const sides = (path: CarPath, to = exit.x) =>
      Array.from(path.x, (x, i) => ({ left: to - x, side: (path.z[i] ?? 0) - from.z, x })).filter((p) => p.x <= to && Math.abs(p.side) < 12);

    it.each(["highway", "highwayOneWay"])("moves over to the rightmost lane of a %s before the exit, from any lane", (type) => {
      const { net, piece } = city(type, right);
      const junction = (n: number) => junctionAt(net, n);
      const lanes = drivingLanes(type);
      const over = new Set<number>();
      for (const lane of [0.01, 0.2, 0.45, 0.6, 0.99]) {
        const path = carPath(net, [piece(from, on, 20), piece(on, exit, 20), piece(exit, right, 10)], flat, lane, { junction });
        const at = sides(path);
        // Its own lane far back, the rightmost from CARS.exitLane.settled before the exit, and never to the left again on the way.
        expect(at[0]?.side).toBeCloseTo(lanes[Math.floor(lane * lanes.length)] ?? 0, 3);
        const settled = at.filter((p) => p.left > 5 && p.left <= CARS.exitLane.settled);
        expect(settled.length).toBeGreaterThan(5);
        for (const p of settled) expect(p.side).toBeCloseTo(lanes.at(-1) ?? 0, 3);
        for (let i = 1; i < at.length; i++) expect((at[i]?.side ?? 0) - (at[i - 1]?.side ?? 0)).toBeGreaterThan(-1e-6);
        expect(sharpestTurn(path)).toBeLessThan(0.15);
        if (lane < 0.5) over.add(Math.round(at.find((p) => p.side > (at[0]?.side ?? 0) + 0.1)?.left ?? 0));
      }
      // The cars do not all move over at one place.
      expect(over.size).toBeGreaterThan(1);
    });

    it("keeps its lane where it drives on past the exit", () => {
      const { net, piece } = city("highway", right);
      for (const [k, lane] of [0.1, 0.5, 0.9].entries()) {
        const path = carPath(net, [piece(from, on, 20), piece(on, exit, 20), piece(exit, end, 20)], flat, lane, { junction: (n) => junctionAt(net, n) });
        for (const p of sides(path, end.x)) expect(p.side).toBeCloseTo(laneOffset(roadType("highway"), true, k), 3);
      }
    });

    it("stays in the rightmost lane from the ramp it comes on by where the exit is too near to move over and back", () => {
      const near = { x: on.x + 150, z: on.z };
      const off = { x: near.x + 150, z: near.z + 90 };
      const { net, piece } = roadsFrom([
        { from, to: on, type: "highway" },
        { from: on, to: near, type: "highway" },
        { from: near, to: end, type: "highway" },
        { from: entry, to: on, type: "highwayRamp" },
        { from: near, to: off, type: "highwayRamp" },
      ]);
      const path = carPath(net, [piece(entry, on, 10), piece(on, near, 20), piece(near, off, 10)], flat, 0.01, { junction: (n) => junctionAt(net, n) });
      const at = sides(path, near.x).filter((p) => p.x > on.x + 60);
      expect(at.length).toBeGreaterThan(10);
      for (const p of at) expect(p.side).toBeCloseTo(laneOffset(roadType("highway"), true, 2), 3);
    });

    it.each(["highway", "highwayOneWay"])("takes the ramp for the exit of a %s that bends away while the ramp runs on straighter", (type) => {
      const on = { x: 5200, z: 2067 };
      const ramp = { x: 5100, z: 2260 };
      const { net, piece } = roadsFrom([
        { from, to: exit, type },
        { from: exit, to: on, type },
        { from: exit, to: ramp, type: "highwayRamp" },
      ]);
      const lanes = drivingLanes(type);
      for (const lane of [0.1, 0.5, 0.9]) {
        const own = lanes[Math.floor(lane * lanes.length)] ?? 0;
        for (const [to, want] of [[ramp, lanes.at(-1) ?? 0], [on, own]] as const) {
          const path = carPath(net, [piece(from, exit, 20), piece(exit, to, 20)], flat, lane, { junction: (n) => junctionAt(net, n) });
          const near = sides(path).filter((p) => p.left > 20 && p.left <= CARS.exitLane.settled);
          expect(near.length).toBeGreaterThan(3);
          for (const p of near) expect(p.side).toBeCloseTo(want, 3);
        }
      }
    });

    it("keeps a car's lane round a roundabout, which has no exit lane", () => {
      const state = createState(2026);
      fundCity(state, 1_000_000_000);
      const [x, z] = [4400, 4700];
      let seq = 0;
      const send = (type: string, payload: unknown) => {
        const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
        expect(result.ok ? "" : result.reason).toBe("");
        step(state);
      };
      for (const [dx, dz] of [[250, 0], [0, 250], [-250, 0], [0, -250]] as const) send("BuildRoad", { from: { x, z }, to: { x: x + dx, z: z + dz }, type: "avenue" });
      const draft = draftRoundabout(state, x, z);
      if (!draft.ok) throw new Error(draft.reason);
      send("CreatePlan", { name: "Ring" });
      const plan = state.plans.planFlags.length - 1;
      send("AddPlanItems", { plan, items: draft.items });
      send("BuildPlan", { plan, items: planItems(state.plans, plan) });
      while (state.pending.length > 0) step(state);
      const net = state.roads as RoadNet;
      const live = Array.from(net.segFlags.keys()).filter((seg) => liveRoadSegment(net, seg));
      const ring = live.filter((seg) => roadTypeOf(net, seg).kind === "roundabout");
      expect(ring.length).toBeGreaterThan(3);
      // Half round the ring from one of its pieces, then off it.
      const pieces: PathPiece[] = [];
      let node = net.segA[ring[0] ?? 0] ?? 0;
      for (let k = 0; k < ring.length / 2; k++) {
        const seg = ring.find((q) => net.segA[q] === node) ?? -1;
        pieces.push({ seg, from: 0, to: segPath(net, seg).length, speed: 10 });
        node = net.segB[seg] ?? -1;
      }
      const arm = live.find((q) => !ring.includes(q) && (net.segA[q] === node || net.segB[q] === node));
      if (arm !== undefined) {
        const length = segPath(net, arm).length;
        pieces.push(net.segA[arm] === node ? { seg: arm, from: 0, to: length, speed: 10 } : { seg: arm, from: length, to: 0, speed: 10 });
      }
      const radius = (lane: number) => {
        const path = carPath(net, pieces, flat, lane, { junction: (n) => junctionAt(net, n) });
        return Math.hypot((path.x[3] ?? 0) - x, (path.z[3] ?? 0) - z);
      };
      expect(Math.abs(radius(0.1) - radius(0.9))).toBeGreaterThan(2);
    });

    it("lets cars in from the other lanes one at a time, so none drives through another", () => {
      const { net, piece } = city("highway", right);
      const pieces = [piece(from, on, 50), piece(on, exit, 50), piece(exit, right, 30)];
      // Three rows of three cars side by side, all leaving by the exit.
      let list = [0, 1, 2].flatMap((row) =>
        [0.1, 0.45, 0.8].map((lane, k): Car => {
          const path = carPath(net, pieces, flat, lane, { junction: (n) => junctionAt(net, n) });
          const id = row * 3 + k + 1;
          const seconds = secondsAt(path, 400 - row * 45);
          const at = placeAt(path, seconds, { x: 0, y: 0, z: 0, heading: 0, seg: -1 });
          return { id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, pass: 0, path, stretches: [], cut: 0, seconds, model: 0, paint: 0, at, rate: 1, leader: -1, waited: 0, crossing: 0, queued: -1, cleared: false, held: 0, stoppedAt: -1, gaveWay: 0, gaveAt: -1 };
        }),
      );
      let nearest = Infinity;
      let slowest = Infinity;
      for (let t = 0; t < 45; t += 1 / 30) {
        keepGaps(list, 1 / 30);
        for (const c of list) {
          c.seconds += c.rate / 30;
          placeAt(c.path, c.seconds, c.at);
          if (c.seconds < c.path.duration - 2) slowest = Math.min(slowest, c.rate);
        }
        list = list.filter((c) => c.seconds < c.path.duration);
        for (const a of list) for (const b of list) if (a.id < b.id) nearest = Math.min(nearest, Math.hypot(a.at.x - b.at.x, a.at.z - b.at.z));
      }
      expect(list).toHaveLength(0);
      // Never nearer, middle to middle, than a car is wide.
      expect(nearest).toBeGreaterThan(2);
      // Nobody stops on the highway for it.
      expect(slowest).toBeGreaterThan(0.1);
    });

    it("never has two cars all but level stop for each other while one moves over", () => {
      const { net, piece } = city("highway", right);
      const pieces = [piece(from, on, 30), piece(on, exit, 30), piece(exit, right, 30)];
      const car = (id: number, lane: number, metres: number): Car => {
        const path = carPath(net, pieces, flat, lane, { junction: (n) => junctionAt(net, n) });
        const seconds = secondsAt(path, metres);
        const at = placeAt(path, seconds, { x: 0, y: 0, z: 0, heading: 0, seg: -1 });
        return { id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, pass: 0, path, stretches: [], cut: 0, seconds, model: 0, paint: 0, at, rate: 1, leader: -1, waited: 0, crossing: 0, queued: -1, cleared: false, held: 0, stoppedAt: -1, gaveWay: 0, gaveAt: -1 };
      };
      for (const into of [5, 15, 30, 45]) {
        for (const back of [-0.1, -0.05, 0, 0.05, 0.1]) {
          const mover = car(1, 0.4, 0);
          const start = (mover.path.moves[0]?.from ?? 0) + into;
          const pair = [car(1, 0.4, start), car(2, 0.99, start - back)];
          let slowest = Infinity;
          for (let t = 0; t < 3; t += 1 / 30) {
            keepGaps(pair, 1 / 30);
            for (const c of pair) {
              c.seconds += c.rate / 30;
              placeAt(c.path, c.seconds, c.at);
              slowest = Math.min(slowest, c.rate);
            }
          }
          expect(slowest).toBeGreaterThan(0.3);
        }
      }
    });

    it("leaves from the leftmost lane only where the ramp itself is on the left of a one-way highway", () => {
      const { net, piece } = city("highwayOneWay", left);
      const lanes = drivingLanes("highwayOneWay");
      const path = carPath(net, [piece(from, on, 20), piece(on, exit, 20), piece(exit, left, 10)], flat, 0.9, { junction: (n) => junctionAt(net, n) });
      const settled = sides(path).filter((p) => p.left > 5 && p.left <= CARS.exitLane.settled);
      expect(settled.length).toBeGreaterThan(5);
      for (const p of settled) expect(p.side).toBeCloseTo(lanes[0] ?? 0, 3);
    });
  });

  it("crosses a junction whose cut runs on past a ramp's short first piece in one curve, whichever pieces are upgraded (#1050, #1100)", () => {
    const [x, z] = [4400, 4600];
    const node = { x, z };
    const far = { x: x - 150, z };
    const kink = { x: x + 12, z };
    const out = { x: x + 100, z };
    const [up, down] = [{ x: x + 100, z: z - 60 }, { x: x + 100, z: z + 60 }];
    // A highway ending in three ramps, the middle one, which starts on 12 m of road, bringing cars in or taking them out.
    // Any piece of it may be the two-lane kind, as after an upgrade of part of it.
    for (const [joins, first, rest] of [true, false].flatMap((d) => ["highwayRamp", "highwayOneWay"].flatMap((p) => ["highwayRamp", "highwayOneWay"].map((q) => [d, p, q] as const)))) {
      const { net, piece } = roadsFrom([
        { from: far, to: node, type: "highway" },
        { from: up, to: node, type: "highwayRamp" },
        { from: node, to: down, type: "highwayRamp" },
        joins ? { from: kink, to: node, type: first } : { from: node, to: kink, type: first },
        joins ? { from: out, to: kink, type: rest } : { from: kink, to: out, type: rest },
      ]);
      const pieces = joins ? [piece(out, kink, 14), piece(kink, node, 14), piece(node, far, 14)] : [piece(far, node, 14), piece(node, kink, 14), piece(kink, out, 14)];
      const short = pieces[1]?.seg ?? -1;
      const highway = pieces[joins ? 2 : 0]?.seg ?? -1;
      for (const lane of [0, 0.5, 0.9]) {
        const path = carPath(net, pieces, flat, lane, { junction: (n) => junctionAt(net, n) });
        const offset = laneOffset(roadType("highway"), !joins, Math.floor(lane * 3));
        const [inner, outer] = [0, 2].map((l) => laneOffset(roadType("highway"), !joins, l)) as [number, number];
        const [a, b] = joins ? [node, far] : [far, node];
        let on = 0;
        for (let i = 0; i < path.x.length; i++) {
          if ((path.x[i] ?? 0) > x) continue;
          on++;
          // On the highway it is in its lane from end to end, not easing over from the median. From a road of two
          // lanes it may come in on the highway's lane straight ahead and change there.
          const side = rightOf(a.x, a.z, b.x, b.z, path.x[i] ?? 0, path.z[i] ?? 0);
          if (rest === "highwayRamp") expect(side).toBeCloseTo(offset, 3);
          else expect(Math.abs(side - (inner + outer) / 2)).toBeLessThan(Math.abs(outer - inner) / 2 + 1e-3);
        }
        expect(on).toBeGreaterThan(5);
        expect(sharpestTurn(path)).toBeLessThan(0.15);
        // It crosses one junction, by the roads that meet there.
        expect(path.crossings).toHaveLength(1);
        expect(path.crossings[0]).toMatchObject(joins ? { from: short, to: highway } : { from: highway, to: short });
      }
    }
  });

  it("keeps to its lane over a taper bent at the node, either way (#1007)", () => {
    for (const degrees of [15, 30, 45, -30, -45]) {
      const turn = (degrees * Math.PI) / 180;
      const end = { x: Math.round(corner.x + 300 * Math.sin(turn)), z: Math.round(corner.z + 300 * Math.cos(turn)) };
      const { net, piece } = roadsFrom([
        { from: north, to: corner, type: "highway" },
        { from: corner, to: end, type: "largeAvenue" },
      ]);
      const j = junctionAt(net, [...net.nodeX.keys()].find((n) => Math.hypot((net.nodeX[n] ?? 0) - corner.x, (net.nodeZ[n] ?? 0) - corner.z) < 1) ?? -1);
      const length = Math.max(...(j?.trims ?? []));
      expect(length).toBeGreaterThan(20);
      for (const lane of [0, 1, 2]) {
        const least = laneOffset(roadType("largeAvenue"), true, lane);
        const most = laneOffset(roadType("highway"), true, lane);
        for (const out of [true, false]) {
          const pieces = out ? [piece(north, corner, 20), piece(corner, end, 20)] : [piece(end, corner, 20), piece(corner, north, 20)];
          const path = carPath(net, pieces, flat, (lane + 0.5) / 3, { junction: (n) => junctionAt(net, n) });
          for (let i = 0; i < path.x.length; i++) {
            const x = path.x[i] ?? 0;
            const z = path.z[i] ?? 0;
            // On the highway's stretch of taper, clear of the curve round the node.
            if (z < corner.z - length || z > corner.z - 13) continue;
            const side = out ? rightOf(north.x, north.z, corner.x, corner.z, x, z) : rightOf(corner.x, corner.z, north.x, north.z, x, z);
            expect(side).toBeGreaterThan(least - 0.8);
            expect(side).toBeLessThan(most + 0.3);
          }
          // It rounds the node rather than turning on the spot.
          expect(sharpestTurn(path)).toBeLessThan(0.35);
        }
      }
    }
  });

  it("follows its lane across where a highway runs on into a large avenue, either way (#1007)", () => {
    const { net, piece } = roadsFrom([
      { from: north, to: corner, type: "highway" },
      { from: corner, to: south, type: "largeAvenue" },
    ]);
    const node = [...net.nodeX.keys()].find((n) => Math.hypot((net.nodeX[n] ?? 0) - corner.x, (net.nodeZ[n] ?? 0) - corner.z) < 1) ?? -1;
    const j = junctionAt(net, node);
    const length = Math.max(...(j?.trims ?? []));
    expect(length).toBeGreaterThan(20);
    for (const lane of [0, 1, 2]) {
      const highway = laneOffset(roadType("highway"), true, lane);
      const avenue = laneOffset(roadType("largeAvenue"), true, lane);
      for (const [from, to] of [[north, south], [south, north]] as const) {
        const path = carPath(net, [piece(from, corner, 20), piece(corner, to, 20)], flat, (lane + 0.5) / 3, { junction: (n) => junctionAt(net, n) });
        /** How far right of the centre line it is at `z`. */
        const side = (z: number) => {
          const i = path.z.findIndex((q, k) => k > 0 && (q - z) * ((path.z[k - 1] ?? 0) - z) <= 0);
          const u = (z - (path.z[i - 1] ?? 0)) / ((path.z[i] ?? 0) - (path.z[i - 1] ?? 0));
          const x = (path.x[i - 1] ?? 0) + ((path.x[i] ?? 0) - (path.x[i - 1] ?? 0)) * u;
          return rightOf(from.x, from.z, to.x, to.z, x, z);
        };
        // In the middle of its lane up to the taper on the highway, half way across half way, and in the avenue's lane from the node on.
        expect(side(corner.z - length - 1)).toBeCloseTo(highway, 1);
        expect(side(corner.z - length / 2)).toBeCloseTo((highway + avenue) / 2, 1);
        expect(side(corner.z + 1)).toBeCloseTo(avenue, 1);
        expect(sharpestTurn(path)).toBeLessThan(0.1);
      }
    }
  });

  it("slows behind the car ahead in its lane, stops short of a stopped one, and goes at its own pace with the road clear", () => {
    const { net, seg } = straightStreet();
    const f = segPath(net, seg);
    const path = carPath(net, [{ seg, from: 0, to: f.length, speed: 20 }], flat, 0);
    const car = (id: number, metres: number): Car => {
      const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
      const seconds = secondsAt(path, metres);
      placeAt(path, seconds, at);
      return { id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, pass: 0, path, stretches: [], cut: 0, seconds, model: 0, paint: 0, at, rate: 1, leader: -1, waited: 0, crossing: 0, queued: -1, cleared: false, held: 0, stoppedAt: -1, gaveWay: 0, gaveAt: -1 };
    };
    const length = CARS.models[0].length;
    // Within the least gap of a stopped car: it stops at once.
    const ahead = car(1, 300);
    ahead.rate = 0;
    const close = car(2, 300 - length - CARS.minGap + 0.5);
    keepGaps([ahead, close], 0.1);
    expect(close.rate).toBe(0);
    expect(close.leader).toBe(1);
    // Further back it brakes, no harder than CARS.brake, to the pace that closes the gap over CARS.relax.
    const near = car(3, 300 - length - CARS.minGap - 5);
    const free = speedAt(path, near.seconds);
    keepGaps([ahead, near], 0.1);
    expect(near.rate).toBeCloseTo(1 - (CARS.brake * 0.1) / free, 9);
    for (let k = 0; k < 50; k++) {
      ahead.rate = 0;
      keepGaps([ahead, near], 0.1);
    }
    expect(near.rate * free).toBeCloseTo(5 / CARS.relax, 6);
    // Behind a car at its own pace, a gap of the headway: it keeps that pace.
    const leading = car(4, 500);
    const keeping = car(5, 500 - length - CARS.minGap - 20 * CARS.headway);
    keepGaps([leading, keeping], 0.1);
    expect(keeping.rate).toBeCloseTo(1, 6);
    expect(keeping.leader).toBe(4);
    // Nothing within its look ahead, or only cars behind it: its own pace.
    const alone = car(6, 100);
    keepGaps([ahead, alone], 0.1);
    expect(alone.rate).toBe(1);
    expect(alone.leader).toBe(-1);
    // A car the other way is no car to wait on.
    const other = car(7, 280);
    other.at.heading += Math.PI;
    const follower = car(8, 270);
    keepGaps([other, follower], 0.1);
    expect(follower.rate).toBe(1);
    // With the road clear again it speeds back up no harder than CARS.accel.
    const was = near.rate;
    keepGaps([near], 0.1);
    expect(near.rate).toBeCloseTo(Math.min(1, was + (CARS.accel * 0.1) / free), 9);
  });

  it("lets two cars on top of each other pass through, and a car held too long drive on", () => {
    const { net, seg } = straightStreet();
    const f = segPath(net, seg);
    const path = carPath(net, [{ seg, from: 0, to: f.length, speed: 20 }], flat, 0);
    const car = (id: number, x: number, z: number, heading: number): Car => ({
      id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, pass: 0, path, stretches: [], cut: 0, seconds: secondsAt(path, 300), model: 0, paint: 0,
      at: { x, y: 0, z, heading, seg }, rate: 1, leader: -1, waited: 0, crossing: 0, queued: -1, cleared: false, held: 0, stoppedAt: -1, gaveWay: 0, gaveAt: -1,
    });
    // Each a little ahead of the other along its own heading, as a car turning into a taken lane can be.
    const a = car(1, 0, 0, 0);
    const b = car(2, 0.1, 0.8, (-15 * Math.PI) / 180);
    for (let k = 0; k < 10; k++) keepGaps([a, b], 0.1);
    expect(a.rate).toBe(1);
    expect(b.rate).toBe(1);
    // Stopped behind a car that never moves, it waits CARS.mostWait and then drives on.
    const stuck = car(3, 100, 0, 0);
    stuck.rate = 0;
    const behind = car(4, 100 - CARS.models[0].length - 1, 0, 0);
    keepGaps([stuck, behind], 0.1);
    expect(behind.rate).toBe(0);
    for (let t = 0; t < CARS.mostWait + 1; t += 0.5) {
      stuck.rate = 0;
      keepGaps([stuck, behind], 0.5);
    }
    expect(behind.rate).toBeGreaterThan(0);
  });

  it("are drawn higher up than the street band, from further around the view", () => {
    expect(CARS.highest).toBeGreaterThan(500);
    expect(viewRadiusFor(100)).toBe(CARS.viewRadius);
    expect(viewRadiusFor(800)).toBeGreaterThan(CARS.viewRadius);
    expect(viewRadiusFor(100_000)).toBe(CARS.mostViewRadius);
  });
});

describe("cars take turns at a junction", () => {
  const flat = () => () => 0;
  const corner = { x: 5592, z: 960 };
  const north = { x: 5592, z: 600 };
  const south = { x: 5592, z: 1320 };
  const west = { x: 5232, z: 960 };
  const east = { x: 5952, z: 960 };

  /** A crossing of four roads of `type` at `corner`, the node there and its control. */
  function crossroads(type: string) {
    const { net, piece } = roadsFrom([
      { from: north, to: corner, type },
      { from: corner, to: south, type },
      { from: west, to: corner, type },
      { from: corner, to: east, type },
    ]);
    let node = -1;
    for (let n = 0; n < net.nodeX.length; n++) if (Math.hypot((net.nodeX[n] ?? 0) - corner.x, (net.nodeZ[n] ?? 0) - corner.z) < 1) node = n;
    const junction = junctionAt(net, node);
    expect(junction).not.toBeNull();
    const control = junctionControl(net, node, junction?.segs ?? []);
    const path = (a: { x: number; z: number }, b: { x: number; z: number }, speed = 14) => carPath(net, [piece(a, corner, speed), piece(corner, b, speed)], flat, 0, { junction: (n) => junctionAt(net, n) });
    return { net, node, control, path };
  }

  /** A car `back` metres short of its path's first stop line. */
  function carAt(id: number, path: CarPath, back: number): Car {
    const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    const seconds = secondsAt(path, (path.crossings[0]?.line ?? 0) - back);
    placeAt(path, seconds, at);
    return { id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, pass: 0, path, stretches: [], cut: 0, seconds, model: 0, paint: 0, at, rate: 1, leader: -1, waited: 0, ...freshJunctionFields() };
  }

  /** Whether `car` is in the box of its first crossing: over the stop line, on the zebra or past it. */
  function inBox(car: Car): boolean {
    const d = distanceAt(car.path, car.seconds);
    const x = car.path.crossings[0];
    return !!x && d + CARS.models[0].length / 2 > x.line && d < x.exit;
  }

  /** Runs the cars `seconds` from junction clock `clock`, calling `each` after every frame. */
  function run(cars: Car[], control: JunctionControl | null, clock: number, seconds: number, each: (clock: number) => void): void {
    const dt = 1 / 30;
    for (let t = 0; t < seconds; t += dt) {
      clock += dt;
      keepGaps(cars, dt, holdAtJunctions(cars, dt, clock, () => control));
      for (const c of cars) {
        c.seconds = Math.min(c.path.duration, c.seconds + dt * c.rate);
        placeAt(c.path, c.seconds, c.at);
      }
      each(clock);
    }
  }

  it("marks where a path enters and leaves a junction of three or more roads, and not a bend", () => {
    const { node, path } = crossroads("street");
    const through = path(north, south);
    expect(through.crossings).toHaveLength(1);
    const x = through.crossings[0];
    expect(x?.node).toBe(node);
    expect(x?.from).not.toBe(x?.to);
    // The stop line is short of the node, the exit past it, and both inside the path.
    expect(x?.entry ?? 0).toBeGreaterThan(300);
    expect(x?.entry ?? 0).toBeLessThan(360);
    expect(x?.exit ?? 0).toBeGreaterThan(360);
    expect(x?.exit ?? 0).toBeLessThan(420);
    const { net, piece } = roadsFrom([
      { from: north, to: corner, type: "street" },
      { from: corner, to: west, type: "street" },
    ]);
    const bend = carPath(net, [piece(north, corner, 14), piece(corner, west, 14)], flat, 0, { junction: (n) => junctionAt(net, n) });
    expect(bend.crossings).toHaveLength(0);
  });

  it("gives streets yield signs and avenues lights, a road and the one across from it sharing a green", () => {
    expect(crossroads("street").control?.kind).toBe("priority");
    const { net, control } = crossroads("avenue");
    expect(control?.kind).toBe("signals");
    expect(control?.phases).toBe(2);
    const phaseOf = (p: { x: number; z: number }) => {
      for (const [seg, phase] of control?.phase ?? []) {
        const a = net.segA[seg] ?? 0;
        const b = net.segB[seg] ?? 0;
        const far = Math.hypot((net.nodeX[a] ?? 0) - corner.x, (net.nodeZ[a] ?? 0) - corner.z) > 1 ? a : b;
        if (Math.hypot((net.nodeX[far] ?? 0) - p.x, (net.nodeZ[far] ?? 0) - p.z) < 1) return phase;
      }
      return -1;
    };
    expect(phaseOf(north)).toBe(phaseOf(south));
    expect(phaseOf(west)).toBe(phaseOf(east));
    expect(phaseOf(north)).not.toBe(phaseOf(west));
    // Over a cycle each road is green for CARS.signalGreen seconds, and never both at once.
    const seg = (p: number) => [...(control?.phase ?? [])].find(([, ph]) => ph === p)?.[0] ?? -1;
    let greens = 0;
    for (let t = 0; t < 2 * (CARS.signalGreen + CARS.signalAmber + CARS.signalAllRed); t += 0.1) {
      const a = lightAt(control as JunctionControl, seg(0), t);
      const b = lightAt(control as JunctionControl, seg(1), t);
      expect(a === "green" && b === "green").toBe(false);
      if (a === "green") greens += 0.1;
    }
    expect(greens).toBeCloseTo(CARS.signalGreen, 0);
  });

  it("at yield signs lets one road through at a time, taking turns between roads", () => {
    const { control, path } = crossroads("street");
    const down = path(north, south);
    const across = path(west, east);
    // Three cars on each road, all in sight of the junction at once.
    const cars = [carAt(1, down, 4), carAt(2, across, 4), carAt(3, down, 16), carAt(4, across, 16), carAt(5, down, 28), carAt(6, across, 28)];
    const entered: number[] = [];
    run(cars, control, 0, 60, () => {
      const inside = cars.filter(inBox);
      // Never a car from each road in the box together.
      expect(new Set(inside.map((c) => c.path)).size).toBeLessThanOrEqual(1);
      for (const c of inside) if (!entered.includes(c.id)) entered.push(c.id);
    });
    expect(entered).toEqual([1, 2, 3, 4, 5, 6]);
    expect(cars.every((c) => distanceAt(c.path, c.seconds) > (c.path.crossings[0]?.exit ?? 0))).toBe(true);
  });

  it("lets the main road straight through, and holds the roads that give way until nothing is coming along it", () => {
    const { net, node, path } = crossroads("street");
    const down = path(north, south);
    const across = path(west, east);
    const x = down.crossings[0];
    giveMainRoad(net, node, x?.from ?? -1, x?.to ?? -1);
    const control = junctionControl(net, node, junctionAt(net, node)?.segs ?? []);
    expect(control?.kind).toBe("mainRoad");
    expect(control?.phase.get(x?.from ?? -1)).toBe(0);
    expect(control?.phase.get(x?.to ?? -1)).toBe(0);
    expect(control?.phase.get(across.crossings[0]?.from ?? -1)).toBe(1);
    // The car on the other road comes up first, and three on the main road after it.
    const side = carAt(1, across, 8);
    const mains = [carAt(2, down, 14), carAt(3, down, 36), carAt(4, down, 58)];
    const entered: number[] = [];
    let slowest = 1;
    run([side, ...mains], control, 0, 60, () => {
      const inside = [side, ...mains].filter(inBox);
      expect(new Set(inside.map((c) => c.path)).size).toBeLessThanOrEqual(1);
      for (const c of inside) if (!entered.includes(c.id)) entered.push(c.id);
      for (const c of mains) if (distanceAt(c.path, c.seconds) < (x?.exit ?? 0)) slowest = Math.min(slowest, c.rate);
    });
    expect(entered).toEqual([2, 3, 4, 1]);
    expect(slowest, "no car on the main road slows down").toBeGreaterThan(0.95);
  });

  it("never has a main road car and one that yields in the box together, whichever comes up first, and lets the other in on a busy main road", () => {
    for (const type of ["street", "avenue"]) {
      const { net, node, path } = crossroads(type);
      const down = path(north, south);
      const across = path(west, east);
      const x = down.crossings[0];
      giveMainRoad(net, node, x?.from ?? -1, x?.to ?? -1);
      const control = junctionControl(net, node, junctionAt(net, node)?.segs ?? []);
      const apart = (cars: Car[]) => expect(new Set(cars.filter(inBox).map((c) => c.path)).size, type).toBeLessThanOrEqual(1);
      for (const [side, main] of [[29, 31], [29, 36], [29, 45], [2, 60], [2, 85], [12, 100]] as const) {
        const cars = [carAt(1, across, side), carAt(2, down, main)];
        run(cars, control, 0, 40, () => apart(cars));
        for (const c of cars) expect(distanceAt(c.path, c.seconds), `${type} ${side} ${main}`).toBeGreaterThan(c.path.crossings[0]?.exit ?? Infinity);
      }
      // A main road with a car every 18 m for longer than the most a car waits: each one past the junction starts again behind the last.
      const waiting = carAt(1, across, 6);
      const stream = Array.from({ length: 16 }, (_, k) => carAt(2 + k, down, 14 + 18 * k));
      let wentAt = -1;
      run([waiting, ...stream], control, 0, 3 * CARS.junctionMostWait, (clock) => {
        apart([waiting, ...stream]);
        if (wentAt < 0 && inBox(waiting)) wentAt = clock;
        for (const c of stream) {
          if (distanceAt(c.path, c.seconds) < (x?.exit ?? 0) + 20) continue;
          const last = Math.min(...stream.map((o) => distanceAt(o.path, o.seconds)));
          const seconds = secondsAt(down, Math.max(0, last - 18));
          Object.assign(c, freshJunctionFields(), { seconds, waited: 0, rate: 1 });
          placeAt(down, seconds, c.at);
        }
      });
      expect(wentAt, type).toBeGreaterThan(CARS.junctionMostWait - 1);
      expect(wentAt, type).toBeLessThan(2 * CARS.junctionMostWait);
    }
  });

  it("at lights stops on red short of the line, goes on green, and keeps the queue behind from driving through", () => {
    const { control, path } = crossroads("avenue");
    const down = path(north, south);
    const road = down.crossings[0]?.from ?? -1;
    // A clock where the road just turned red.
    let clock = 0;
    while (lightAt(control as JunctionControl, road, clock) !== "red" || lightAt(control as JunctionControl, road, clock - 0.1) === "red") clock += 0.1;
    const first = carAt(1, down, 25);
    const second = carAt(2, down, 25 + CARS.models[0].length + 8);
    const cars = [first, second];
    let wentOn = "";
    let closest = Infinity;
    run(cars, control, clock, 40, (now) => {
      const d = distanceAt(first.path, first.seconds) + CARS.models[0].length / 2;
      if (!wentOn && !inBox(first)) closest = Math.min(closest, (first.path.crossings[0]?.line ?? 0) - d);
      if (!wentOn && inBox(first)) wentOn = lightAt(control as JunctionControl, road, now);
      // The car behind never reaches the first while it waits.
      if (!inBox(first)) expect(distanceAt(first.path, first.seconds) - distanceAt(second.path, second.seconds)).toBeGreaterThan(CARS.models[0].length);
    });
    expect(wentOn).toBe("green");
    expect(closest).toBeGreaterThan(0);
    expect(inBox(first) || distanceAt(first.path, first.seconds) > (first.path.crossings[0]?.exit ?? 0)).toBe(true);
    expect(second.waited).toBeLessThan(CARS.mostWait);
  });

  it("stops a car at an avenue's full speed for a red, though it needs more room than CARS.junctionApproach to stop", () => {
    const { control, path } = crossroads("avenue");
    // 60 km/h at carTimeScale: a car at that speed needs over 30 m to stop.
    const speed = ((60 * 1000) / 3600) * CARS.carTimeScale;
    expect((speed * speed) / (2 * CARS.brake)).toBeGreaterThan(CARS.junctionApproach);
    const down = path(north, south, speed);
    const road = down.crossings[0]?.from ?? -1;
    let clock = 0;
    while (lightAt(control as JunctionControl, road, clock) !== "red" || lightAt(control as JunctionControl, road, clock - 0.1) === "red") clock += 0.1;
    // Far enough back to be at full speed, and to reach the line well before the red ends.
    const car = carAt(1, down, 90);
    expect(speedAt(down, car.seconds)).toBeCloseTo(speed, 0);
    let wentOn = "";
    let closest = Infinity;
    run([car], control, clock, 30, (now) => {
      const d = distanceAt(car.path, car.seconds) + CARS.models[0].length / 2;
      if (!wentOn && !inBox(car)) closest = Math.min(closest, (car.path.crossings[0]?.line ?? 0) - d);
      if (!wentOn && inBox(car)) wentOn = lightAt(control as JunctionControl, road, now);
    });
    expect(wentOn).toBe("green");
    expect(closest).toBeGreaterThan(0);
  });

  it("lets the first car of a road go after CARS.junctionMostWait when a car from another road never leaves the box", () => {
    const { control, path } = crossroads("street");
    const across = path(west, east);
    const stuck = carAt(1, across, -8);
    stuck.cleared = true;
    const front = carAt(2, path(north, south), 6);
    const behind = carAt(3, front.path, 20);
    const cars = [stuck, front, behind];
    let clock = 0;
    let wentAt = -1;
    for (let t = 0; t < CARS.junctionMostWait + 10 && wentAt < 0; t += 0.1) {
      clock += 0.1;
      // The stuck car never moves, and the front car has a leader, as one across the junction can be.
      front.leader = 99;
      const stops = holdAtJunctions(cars, 0.1, clock, () => control);
      front.rate = stops[1] === Infinity ? 1 : 0;
      if (front.cleared) wentAt = t;
    }
    expect(wentAt).toBeGreaterThan(CARS.junctionMostWait - 1);
    // The car behind it waits on it, not on the junction.
    expect(behind.held).toBe(0);
  });

  it("at yield signs lets the road across go with it, and keeps a road that crosses them out", () => {
    const { control, path } = crossroads("street");
    const down = path(north, south);
    const up = path(south, north);
    const across = path(west, east);
    const cars = [carAt(1, down, 4), carAt(2, up, 4), carAt(3, across, 6), carAt(4, down, 16), carAt(5, up, 16)];
    let together = false;
    run(cars, control, 0, 40, () => {
      const inside = cars.filter(inBox);
      if (inside.some((c) => c.path === down) && inside.some((c) => c.path === up)) together = true;
      // A car from the crossing road is never in the box with one from either road across it.
      if (inside.some((c) => c.path === across)) expect(inside.every((c) => c.path === across)).toBe(true);
    });
    expect(together).toBe(true);
    expect(cars.every((c) => distanceAt(c.path, c.seconds) > (c.path.crossings[0]?.exit ?? 0))).toBe(true);
  });

  it("does not stop for good when a car let through is queued behind a held one on each road", () => {
    for (const type of ["street", "avenue"]) {
      const { control, path } = crossroads(type);
      const down = path(north, south);
      const across = path(west, east);
      const behind = (id: number, p: CarPath) => Object.assign(carAt(id, p, 4 + CARS.models[0].length + 4), { cleared: true });
      // Each road's front car waits at the line, and the car behind it was let through: neither can go in.
      const cars = [carAt(1, down, 4), behind(2, down), carAt(3, across, 4), behind(4, across)];
      for (const c of cars) c.rate = 0;
      let firstIn = -1;
      run(cars, control, 0, 60, (clock) => {
        if (firstIn < 0 && cars.some(inBox)) firstIn = clock;
      });
      // A car goes on its first turn, not after the longest wait.
      const cycle = (control?.phases ?? 1) * (CARS.signalGreen + CARS.signalAmber + CARS.signalAllRed);
      expect(firstIn, type).toBeGreaterThanOrEqual(0);
      expect(firstIn, type).toBeLessThan(type === "street" ? 5 : cycle);
      expect(cars.every((c) => distanceAt(c.path, c.seconds) > (c.path.crossings[0]?.exit ?? 0)), type).toBe(true);
    }
  });

  it("waits at the line while the car ahead stands past the junction, and lets the road across go meanwhile", () => {
    const { control, path } = crossroads("street");
    const across = path(west, east);
    const down = path(north, south);
    // A car standing on the road out, just past the junction, and one coming up behind it.
    const parked = carAt(1, across, -((across.crossings[0]?.exit ?? 0) - (across.crossings[0]?.line ?? 0)) - 8);
    const follower = carAt(2, across, 12);
    const crossing = carAt(3, down, 20);
    const cars = [parked, follower, crossing];
    const dt = 1 / 30;
    let clock = 0;
    let crossed = false;
    for (let t = 0; t < 30; t += dt) {
      clock += dt;
      keepGaps(cars, dt, holdAtJunctions(cars, dt, clock, () => control));
      // The parked car stands for the first 20 seconds.
      if (t < 20) parked.rate = 0;
      for (const c of cars) {
        c.seconds = Math.min(c.path.duration, c.seconds + dt * c.rate);
        placeAt(c.path, c.seconds, c.at);
      }
      if (t < 20) {
        expect(inBox(follower), `at ${t.toFixed(1)} s`).toBe(false);
        // From the second frame: keepGaps finds its leader after the first.
        if (t > dt) expect(follower.cleared, `at ${t.toFixed(1)} s`).toBe(false);
      }
      if (distanceAt(crossing.path, crossing.seconds) > (crossing.path.crossings[0]?.exit ?? 0)) crossed ||= t < 20;
    }
    // The road across went while it waited, and once the car ahead moved on it followed.
    expect(crossed).toBe(true);
    expect(distanceAt(follower.path, follower.seconds)).toBeGreaterThan(follower.path.crossings[0]?.exit ?? 0);
  });

  it("lets a car too near to stop through on red, and does nothing at a junction without signs", () => {
    const { control, path } = crossroads("avenue");
    const down = path(north, south);
    const road = down.crossings[0]?.from ?? -1;
    let clock = 0;
    while (lightAt(control as JunctionControl, road, clock) !== "red") clock += 0.1;
    const car = carAt(1, down, CARS.models[0].length / 2 + 0.5);
    car.rate = 1;
    const stops = holdAtJunctions([car], 0.1, clock, () => control);
    expect(stops[0]).toBe(Infinity);
    expect(car.cleared).toBe(true);
    const free = carAt(2, down, 10);
    expect(holdAtJunctions([free], 0.1, clock, () => null)[0]).toBe(Infinity);
  });
});

/** Answers every question out, then lets the promises run. */
async function settle(): Promise<void> {
  for (let k = 0; k < 50; k++) await Promise.resolve();
}

describe("the cars over the traffic town (#483)", () => {
  it("stand for the pops tripPops gives and drive from home to workplace, asking nothing that changes the sim", async () => {
    const was = TRAFFIC_BALANCE.assignment.enabled;
    TRAFFIC_BALANCE.assignment.enabled = true;
    try {
      await townCars();
    } finally {
      TRAFFIC_BALANCE.assignment.enabled = was;
    }
  });
});

describe("where a car comes into a view being watched (#643)", () => {
  it("sets out from its lot or comes in at the edge after the view fills, through the landings, and a smaller target takes no car off", async () => {
    const was = TRAFFIC_BALANCE.assignment.enabled;
    TRAFFIC_BALANCE.assignment.enabled = true;
    try {
      await carsThroughLandings();
    } finally {
      TRAFFIC_BALANCE.assignment.enabled = was;
    }
  });
});

describe("cars when the roads change under them", () => {
  it("take a car off whose way on runs over a road that is gone or reshaped, and keep the rest", async () => {
    const was = TRAFFIC_BALANCE.assignment.enabled;
    TRAFFIC_BALANCE.assignment.enabled = true;
    try {
      await carsOverChangedRoads();
    } finally {
      TRAFFIC_BALANCE.assignment.enabled = was;
    }
  });
});

/** The live road segments car `c` has still to drive, from where it is. */
function waysOn(net: RoadNet, c: Car): Set<number> {
  const d = distanceAt(c.path, c.seconds);
  const out = new Set<number>();
  for (let i = 0; i < c.path.seg.length; i++) {
    if ((c.path.dist[i] ?? 0) < d && (c.path.dist[i + 1] ?? 0) < d && i + 1 < c.path.seg.length) continue;
    const s = c.path.seg[i] ?? -1;
    if (liveRoadSegment(net, s)) out.add(s);
  }
  return out;
}

// What the player saw (a roundabout built where cars were driving): a car spawned on the roads as they were kept
// its path, so it drove across the island where the junction had been. A car whose way on runs over a road that
// changed now leaves; one that never reaches it drives on.
async function carsOverChangedRoads(): Promise<void> {
  const state = trafficTown();
  fundCity(state, 1_000_000_000);
  const pair = memoryTransportPair();
  const host = new SimHost(state, pair.host, () => 0);
  host.hold();
  const mirror = new SimMirror(pair.client, "p1");
  for (let t = 0; t < 600 && (state.traffic.from < 0 || Math.floor(state.traffic.from / 100) % 4 !== 0); t++) host.advance(1);
  const cars = createTrafficCars({
    state: () => mirror.state,
    terrain: () => terrainOf(2026),
    building: (id) => mirror.building(id),
    segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
    tripPopsMany: (pairs, period, count) => mirror.tripPopsMany(pairs, period, count),
  });
  const view: CarsView = { height: 200, x: 5700, z: 960, pose: "still", preset: "balanced", running: true };
  for (let k = 0; k < 10; k++) cars.update(0.1, view);
  await settle();
  for (let k = 0; k < 40; k++) cars.update(0.05, view);
  const before = cars.cars().slice();
  expect(before.length).toBeGreaterThan(0);

  // Roads that changed nowhere near: every car stays.
  cars.roadsChanged();
  expect(cars.cars()).toEqual(before);

  // The road the most cars have still to drive, upgraded to an avenue: a new type, so its shape is new.
  const net = mirror.state?.roads as RoadNet;
  const counts = new Map<number, number>();
  for (const c of before) for (const s of waysOn(net, c)) counts.set(s, (counts.get(s) ?? 0) + 1);
  const [seg] = [...counts.entries()].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0] ?? [-1];
  expect(seg).toBeGreaterThanOrEqual(0);
  const over = new Set(before.filter((c) => waysOn(net, c).has(seg)).map((c) => c.id));
  expect(over.size).toBeGreaterThan(0);
  const type = net.segType[seg];
  const sent = mirror.sendCommand("UpgradeRoad", { segments: [seg], ends: [segmentEnds(state.roads, seg)], types: [segmentTypeId(state.roads, seg)], type: "avenue" });
  for (let k = 0; k < 5; k++) host.advance(1);
  await settle();
  expect(await sent).toEqual({ ok: true });
  expect(mirror.state?.roads.segType[seg]).not.toBe(type);
  cars.roadsChanged();
  const after = new Set(cars.cars().map((c) => c.id));
  for (const c of before) expect(after.has(c.id), `car ${c.id} ${over.has(c.id) ? "drove on over the upgraded road" : "was taken off, though it never reaches it"}`).toBe(!over.has(c.id));

  // New cars take the roads as they are now, and stay through a change that does not touch them.
  for (let k = 0; k < 40; k++) cars.update(0.05, view);
  const fresh = cars.cars().filter((c) => !before.some((o) => o.id === c.id));
  expect(fresh.length).toBeGreaterThan(0);
  cars.roadsChanged();
  for (const c of fresh) expect(cars.car(c.id)).not.toBeNull();
}

async function carsThroughLandings(): Promise<void> {
  const state = trafficTown();
  const pair = memoryTransportPair();
  const host = new SimHost(state, pair.host, () => 0);
  host.hold();
  const mirror = new SimMirror(pair.client, "p1");
  for (let t = 0; t < 600 && (state.traffic.from < 0 || Math.floor(state.traffic.from / 100) % 4 !== 0); t++) host.advance(1);
  const terrain = terrainOf(2026);
  let refuse = false;
  const cars = createTrafficCars({
    state: () => mirror.state,
    terrain: () => terrain,
    building: (id) => mirror.building(id),
    segmentTrips: (segment, period) => (refuse ? Promise.resolve({ tick: 0, result: { ok: false as const, reason: "test" } }) : mirror.segmentTrips(segment, period)),
    tripPopsMany: (pairs, period, count) => mirror.tripPopsMany(pairs, period, count),
  });
  const view: CarsView = { height: 200, x: 5700, z: 960, pose: "still", preset: "balanced", running: true };
  const radius = viewRadiusFor(view.height);
  // A frame of 1/30 s, the game at 1x: a tick every three frames, a landing every game day.
  let frame = 0;
  const run = async (): Promise<void> => {
    if (frame++ % 3 === 0) host.advance(1);
    cars.update(1 / 30, view);
    await settle();
  };
  // The new view fills, anywhere along the routes in it, for CARS.fillSeconds.
  while (cars.cars().length === 0 && frame < 30 * 60) await run();
  for (let k = 0; k < 30 * CARS.fillSeconds; k++) await run();
  const asksBefore = cars.report().asks;
  const fillFrom = state.traffic.from;
  const known = new Set(cars.cars().map((c) => c.id));
  let checked = 0;
  // Every car after that comes in at its lot, at rest, or at the edge of the view: none on a road being watched.
  for (let k = 0; k < 30 * 120; k++) {
    await run();
    for (const c of cars.cars()) {
      if (known.has(c.id)) continue;
      known.add(c.id);
      checked++;
      const edge = Math.hypot(c.at.x - view.x, c.at.z - view.z) > radius - CARS.entryPoints * CARS.pathStep;
      expect(c.seconds === 0 || edge, `car ${c.id} came in ${c.seconds.toFixed(2)} s along its path, ${Math.hypot(c.at.x - view.x, c.at.z - view.z).toFixed(0)} m from the view's middle`).toBe(true);
    }
  }
  // Cars came in after the fill. The landings were not asked about: the view kept its trips (#652).
  expect(state.traffic.from).toBeGreaterThan(fillFrom + 100);
  expect(cars.report().asks).toBe(asksBefore);
  expect(checked).toBeGreaterThan(2);

  // Once the roads change, the next landing of the period shown is asked about, so a road built in view gets
  // cars; nothing is asked before it lands.
  cars.roadsChanged();
  const changedAt = [...(mirror.state?.traffic.periodFrom ?? [])];
  const asksAtChange = cars.report().asks;
  for (let k = 0; k < 30 * 120 && cars.report().asks === asksAtChange; k++) await run();
  expect(cars.report().asks).toBe(asksAtChange + 1);
  expect([...(mirror.state?.traffic.periodFrom ?? [])]).not.toEqual(changedAt);
  while (cars.report().asking) await run();

  // A view whose trips have all dropped out asks again at the next landing. One that leaves it nothing to
  // show takes no car off: each drives on until it arrives or leaves.
  while (cars.cars().length === 0) await run();
  const shown = new Map(cars.cars().map((c) => [c.id, c]));
  refuse = true;
  cars.dropTrips();
  const asks = cars.report().asks;
  while (cars.report().asks === asks || cars.report().asking) await run();
  expect(cars.report().target).toBe(0);
  await run();
  for (const [id, c] of shown) {
    if (cars.car(id)) continue;
    expect(c.seconds, `car ${id} was taken off before it arrived`).toBeGreaterThanOrEqual(c.path.duration);
  }
  expect(cars.cars().every((c) => shown.has(c.id))).toBe(true);
}

async function townCars(): Promise<void> {
  const state = trafficTown();
  const pair = memoryTransportPair();
  const host = new SimHost(state, pair.host, () => 0);
  host.hold();
  const mirror = new SimMirror(pair.client, "p1");
  // On to a landing of the morning peak, the period the cars show.
  for (let t = 0; t < 600 && (state.traffic.from < 0 || Math.floor(state.traffic.from / 100) % 4 !== 0); t++) host.advance(1);
  expect(state.traffic.from).toBeGreaterThanOrEqual(0);
  const before = hashState(state);

  const asked = { batches: 0, pairs: 0 };
  const answers = new Map<number, { home: number; place: number; trip: number }>();
  const note = (result: TripPopsMany | TripQueryRefusal): void => {
    if (!result.ok) return;
    for (const r of result.pairs) if (r.ok) r.pop.forEach((p, k) => answers.set(p, { home: r.home[k] ?? 0, place: r.place[k] ?? 0, trip: r.trip[k] ?? 0 }));
  };
  const cars = createTrafficCars({
    state: () => mirror.state,
    terrain: () => null,
    building: (id) => mirror.building(id),
    segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
    tripPopsMany: async (pairs, period, count) => {
      const answer = await mirror.tripPopsMany(pairs, period, count);
      asked.batches++;
      asked.pairs += pairs.length;
      note(answer.result);
      return answer;
    },
  });
  const view: CarsView = { height: 200, x: 5700, z: 960, pose: "still", preset: "balanced", running: true };
  // Still for long enough, the view is asked about; no map yet, so nothing spawns.
  for (let k = 0; k < 10; k++) cars.update(0.1, view);
  await settle();
  const report = cars.report();
  expect(report.asks).toBe(1);
  expect(report.asking).toBe(false);
  expect(report.sources.length).toBeGreaterThan(0);
  expect(report.sources.length).toBeLessThanOrEqual(CAR_COUNTS.balanced.segments);
  expect(report.target).toBeGreaterThan(0);
  // One question for the pops on every pair picked in the view (#541).
  expect(asked.batches).toBe(1);
  expect(asked.pairs).toBeGreaterThan(0);
  expect(cars.cars()).toHaveLength(0);
  expect(hashState(state)).toBe(before);

  // With the map, cars come; each is a pop the sim gave on its pair, between its own buildings.
  const terrainHost = createTrafficCars({
    state: () => mirror.state,
    terrain: () => terrainOf(2026),
    building: (id) => mirror.building(id),
    segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
    tripPopsMany: async (pairs, period, count) => {
      const answer = await mirror.tripPopsMany(pairs, period, count);
      note(answer.result);
      return answer;
    },
  });
  for (let k = 0; k < 10; k++) terrainHost.update(0.1, view);
  await settle();
  for (let k = 0; k < 20; k++) terrainHost.update(0.05, view);
  const shown = terrainHost.cars();
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThanOrEqual(CAR_COUNTS.balanced.most);
  const perPop = new Map<number, number>();
  for (const car of shown) {
    // A truck stands for freight, not a pop (M5.7-15). Since walking (M6-07) the town's cars are fewer and a truck can be in view.
    if (car.truck) continue;
    const given = answers.get(car.pop);
    expect(given, `pop ${car.pop} came from tripPopsMany`).toBeDefined();
    expect(car.home).toBe(given?.home);
    expect(car.place).toBe(given?.place);
    expect(car.trip).toBe(given?.trip);
    perPop.set(car.pop, (perPop.get(car.pop) ?? 0) + 1);
    // It starts at the lot it leaves from and ends at the one it goes to, within a road's width.
    const from = frontageOf(mirror.building(car.trip === TRIP_HOME ? car.place : car.home));
    const to = frontageOf(mirror.building(car.trip === TRIP_HOME ? car.home : car.place));
    const n = car.path.x.length - 1;
    expect(Math.hypot((car.path.x[0] ?? 0) - (from?.x ?? 0), (car.path.z[0] ?? 0) - (from?.z ?? 0))).toBeLessThan(15);
    expect(Math.hypot((car.path.x[n] ?? 0) - (to?.x ?? 0), (car.path.z[n] ?? 0) - (to?.z ?? 0))).toBeLessThan(15);
  }
  for (const n of perPop.values()) expect(n).toBeLessThanOrEqual(CARS.mostPerPop);

  // A car follows its own clock: a frame's seconds move it that far along, whatever the sim does,
  // and a long frame no more than CARS.mostSecondsPerFrame.
  // A car with the road clear ahead of it: one behind another car keeps its gap instead.
  const car = shown.find((c) => c.leader < 0 && c.rate === 1);
  if (!car) throw new Error("no car with the road clear");
  const was = car.seconds;
  terrainHost.update(0.2, view);
  expect(car.seconds).toBeCloseTo(was + 0.2, 9);
  terrainHost.update(5, view);
  expect(car.seconds).toBeCloseTo(was + 0.2 + CARS.mostSecondsPerFrame, 9);

  // Paused, no car moves, while the seconds still pass for the view.
  const paused = terrainHost.cars().map((c) => ({ c, seconds: c.seconds, x: c.at.x, z: c.at.z }));
  for (let k = 0; k < 20; k++) terrainHost.update(0.1, { ...view, running: false });
  for (const p of paused) {
    expect(p.c.seconds).toBe(p.seconds);
    expect([p.c.at.x, p.c.at.z]).toEqual([p.x, p.z]);
  }
  terrainHost.update(0.1, view);
  expect(car.seconds).toBeCloseTo(was + 0.2 + CARS.mostSecondsPerFrame + 0.1, 9);
  expect(hashState(state)).toBe(before);

  // High up the cars go.
  terrainHost.update(0.1, { ...view, height: CARS.highest });
  expect(terrainHost.cars()).toHaveLength(0);
}

describe("the cars on a frozen motion clock (M5.5-01)", () => {
  it("fill a view from its answer, then stand and keep the same cars, and drive again when the clock is stepped", async () => {
    const was = TRAFFIC_BALANCE.assignment.enabled;
    TRAFFIC_BALANCE.assignment.enabled = true;
    try {
      await frozenCars();
    } finally {
      TRAFFIC_BALANCE.assignment.enabled = was;
    }
  });
});

async function frozenCars(): Promise<void> {
  const state = trafficTown();
  const pair = memoryTransportPair();
  const host = new SimHost(state, pair.host, () => 0);
  host.hold();
  const mirror = new SimMirror(pair.client, "p1");
  for (let t = 0; t < 600 && (state.traffic.from < 0 || Math.floor(state.traffic.from / 100) % 4 !== 0); t++) host.advance(1);
  const terrain = terrainOf(2026);
  const make = () =>
    createTrafficCars({
      state: () => mirror.state,
      terrain: () => terrain,
      building: (id) => mirror.building(id),
      segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
      tripPopsMany: (pairs, period, count) => mirror.tripPopsMany(pairs, period, count),
    });
  // The game runs, but the clock stands: frames pass and it does not move.
  const view: CarsView = { height: 200, x: 5700, z: 960, pose: "still", preset: "balanced", running: true, clock: 0, frozen: true };
  /** Frames until the view has its answer and its tries are spent, then the cars as they stand. */
  const filled = async (cars: ReturnType<typeof make>) => {
    for (let k = 0; k < 30; k++) {
      cars.update(1 / 30, view);
      await settle();
    }
    for (let k = 0; k < 600; k++) cars.update(1 / 30, view);
    return cars.cars().map((c) => ({ id: c.id, pop: c.pop, seconds: c.seconds, x: c.at.x, z: c.at.z }));
  };
  const cars = make();
  // Nothing is filled until the view's answer lands and its tries are spent.
  cars.update(1 / 30, view);
  expect(cars.report().filled).toBe(false);
  const first = await filled(cars);
  expect(first.length).toBeGreaterThan(0);
  expect(cars.report().target).toBeGreaterThan(0);
  expect(cars.report().filled).toBe(true);
  // However many more frames pass, no car moves, comes or goes, though the fill's seconds have long run out on the frames.
  for (let k = 0; k < 30 * CARS.fillSeconds * 4; k++) cars.update(1 / 30, view);
  expect(cars.cars().map((c) => ({ id: c.id, pop: c.pop, seconds: c.seconds, x: c.at.x, z: c.at.z }))).toEqual(first);
  // The same view on a city opened again fills with the same cars, however its frames were split.
  const again = make();
  for (let k = 0; k < 60; k++) {
    again.update(1 / 60, view);
    await settle();
  }
  for (let k = 0; k < 1200; k++) again.update(1 / 60, view);
  expect(again.cars().map((c) => ({ id: c.id, pop: c.pop, seconds: c.seconds, x: c.at.x, z: c.at.z }))).toEqual(first);
  // So does the first after a reset, which is not filled again until its own answer lands, though it was asked before.
  cars.reset();
  cars.update(1 / 30, view);
  expect(cars.report().filled).toBe(false);
  expect(cars.report().asks).toBeGreaterThan(0);
  expect(await filled(cars)).toEqual(first.map((c) => ({ ...c, id: c.id + first.length })));
  // Stepped by hand, the clock moves the cars by the step.
  const car = cars.cars().find((c) => c.leader < 0 && c.rate === 1);
  if (!car) throw new Error("no car with the road clear");
  const at = car.seconds;
  cars.update(1 / 30, { ...view, clock: 0.1 });
  expect(car.seconds).toBeCloseTo(at + 0.1, 9);
  // Above the height cars are drawn to, a view has none and nothing more comes: it is filled.
  cars.reset();
  cars.update(1 / 30, { ...view, height: CARS.highest + 1 });
  expect(cars.report()).toMatchObject({ filled: true });
  expect(cars.cars()).toHaveLength(0);
}

describe("the stretches of road a view asks about (#1001)", () => {
  // Segments 0 to 3 run end to end through nodes 1, 2 and 3 where no other road meets them, as a curved ramp drawn in
  // pieces does; node 3 is a junction with segment 4 too, and segment 5 runs on from node 4 where only it and 3 meet.
  const net = { segA: Int32Array.of(0, 1, 2, 3, 3, 4), segB: Int32Array.of(1, 2, 3, 4, 9, 5) };
  const degree = new Map([[0, 1], [1, 2], [2, 2], [3, 3], [4, 2], [5, 1], [9, 1]]);
  const segs = [
    { seg: 0, weight: 1, busy: 2 },
    { seg: 1, weight: 2, busy: 3 },
    { seg: 2, weight: 0, busy: 1 },
    { seg: 3, weight: 1, busy: 1 },
    { seg: 4, weight: 4, busy: 5 },
    { seg: 5, weight: 1, busy: 2 },
  ];

  it("puts segments that meet where no other road does into one stretch, asked at its busiest segment with all of its vehicles and weight", () => {
    const { segs: stretches, stretchOf } = stretchesInView(net, segs, degree, () => true);
    expect(stretches.sort((a, b) => a.seg - b.seg)).toEqual([
      { seg: 1, weight: 3, busy: 6 },
      { seg: 4, weight: 4, busy: 5 },
      { seg: 5, weight: 2, busy: 3 },
    ]);
    expect([...stretchOf.entries()].sort((a, b) => a[0] - b[0])).toEqual([[0, 1], [1, 1], [2, 1], [3, 5], [4, 4], [5, 5]]);
  });

  it("ranks a road drawn in many short pieces above a single busier segment", () => {
    // Twelve pieces of a ramp, each less busy than the avenue beside it, and the whole ramp busier.
    const pieces = 12;
    const ramp = { segA: Int32Array.from({ length: pieces + 1 }, (_, i) => i), segB: Int32Array.from({ length: pieces + 1 }, (_, i) => (i === pieces ? 100 : i + 1)) };
    const rampDegree = new Map<number, number>([[0, 1], [pieces, 1], [100, 1], [101, 1]]);
    for (let n = 1; n < pieces; n++) rampDegree.set(n, 2);
    ramp.segA[pieces] = 101;
    const inView = [...Array.from({ length: pieces }, (_, seg) => ({ seg, weight: 0, busy: 2 })), { seg: pieces, weight: 3, busy: 10 }];
    const ranked = stretchesInView(ramp, inView, rampDegree, () => true).segs.sort((a, b) => b.busy - a.busy);
    expect(ranked).toHaveLength(2);
    expect(ranked[0]?.busy).toBe(24);
    expect(ranked[0]?.seg).toBeLessThan(pieces);
  });

  it("keeps a street's segments apart, since a trip can start or end where they meet", () => {
    const street = (seg: number) => seg !== 1 && seg !== 2;
    const { segs: stretches } = stretchesInView(net, segs, degree, (seg) => !street(seg));
    // Only 1 and 2 are highway pieces and they meet at node 2; 0, 3 and 5 stand alone.
    expect(stretches.map((s) => s.seg).sort()).toEqual([0, 1, 3, 4, 5]);
    expect(stretches.find((s) => s.seg === 1)).toEqual({ seg: 1, weight: 2, busy: 4 });
  });
});
