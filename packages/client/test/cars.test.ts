// M5-19 (#483): the cars on screen. Picking pairs by their cars, a car's
// place along its path at a given speed and time scale, and the cars over
// the traffic town through the real host and mirror: each stands for a pop
// `tripPopsMany` gave, drives from its home's lot to its workplace's, and asking
// changes nothing in the sim. #547: turns through a junction on a curve,
// speeding up and braking, a lane of each road, and a gap behind the car
// ahead.
import { describe, expect, it } from "vitest";
import { OUTSIDE_DESTINATION, TRAFFIC_BALANCE, TRIP_HOME, createState, hashState, step, submit, terrainOf, type TripPopsMany, type TripQueryRefusal } from "@city-council/sim";
import { drivenCars, generator, pickPairs, pickWeighted, type PairCars } from "../src/cars/pick";
import { createTrafficCars, frontageOf, keepGaps, viewRadiusFor, type Car, type CarsView } from "../src/cars/traffic-cars";
import { carPath, distanceAt, laneOffset, pieceSpeed, placeAt, secondsAt, speedAt, type CarPath, type CarPlace, type PathPiece } from "../src/render/car-path";
import { CARS, CAR_COUNTS } from "../src/render/config";
import { junctionAt, liveRoadSegment, segPath, type RoadNet } from "../src/render/road-geometry";
import { SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";
import { trafficTown } from "./traffic-town";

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

  it("draws pairs in proportion to their cars", () => {
    const random = generator(7);
    const hits = [0, 0, 0, 0, 0];
    const draws = 40_000;
    for (let k = 0; k < draws; k++) {
      const [i] = pickPairs(pairs, 1, random);
      hits[i ?? 0] = (hits[i ?? 0] ?? 0) + 1;
    }
    // 30, 10 and 60 of 100 driven cars; the same-zone and freight-only pairs never.
    expect(hits[1]).toBe(0);
    expect(hits[3]).toBe(0);
    expect((hits[0] ?? 0) / draws).toBeCloseTo(0.3, 1);
    expect((hits[2] ?? 0) / draws).toBeCloseTo(0.1, 1);
    expect((hits[4] ?? 0) / draws).toBeCloseTo(0.6, 1);
  });

  it("draws each pair once, and no more pairs than have cars", () => {
    const picked = pickPairs(pairs, 10, generator(1));
    expect([...picked].sort()).toEqual([0, 2, 4]);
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

  it("keeps to the right of the way it drives", () => {
    expect(laneOffset(2, false, 0, 3.5)).toBe(1.75);
    expect(laneOffset(4, false, 1, 3.5)).toBe(5.25);
    expect(laneOffset(4, false, 5, 3.5)).toBe(5.25);
    expect(laneOffset(2, true, 0, 3.5)).toBe(-1.75);
    expect(laneOffset(2, true, 1, 3.5)).toBe(1.75);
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
    const offset = laneOffset(2, false, 0);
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
    const across = 2 * laneOffset(2, false, 0);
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
  roads.forEach((r, k) => {
    const result = submit(state, { seq: k + 1, playerId: "p1", type: "BuildRoad", payload: r });
    expect(result.ok).toBe(true);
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
    expect(side(5)).toBeCloseTo(laneOffset(4, false, 1), 6);
    expect(side(path.x.length - 3)).toBeCloseTo(laneOffset(2, false, 0), 6);
    // No step sideways of more than a metre between points.
    for (let i = 1; i < path.x.length; i++) expect(Math.abs(side(i) - side(i - 1))).toBeLessThan(1);
    // The inner lane of the avenue for a share under a half.
    const inner = carPath(net, pieces, flat, 0.25, { junction: (n) => junctionAt(net, n) });
    expect(rightOf(north.x, north.z, corner.x, corner.z, inner.x[5] ?? 0, inner.z[5] ?? 0)).toBeCloseTo(laneOffset(4, false, 0), 6);
  });

  it("slows behind the car ahead in its lane, stops short of a stopped one, and goes at its own pace with the road clear", () => {
    const { net, seg } = straightStreet();
    const f = segPath(net, seg);
    const path = carPath(net, [{ seg, from: 0, to: f.length, speed: 20 }], flat, 0);
    const car = (id: number, metres: number): Car => {
      const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
      const seconds = secondsAt(path, metres);
      placeAt(path, seconds, at);
      return { id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, path, seconds, model: 0, colour: 0, at, rate: 1, leader: -1, waited: 0 };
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
      id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, path, seconds: secondsAt(path, 300), model: 0, colour: 0,
      at: { x, y: 0, z, heading, seg }, rate: 1, leader: -1, waited: 0,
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
