// M5-19 (#483): the cars on screen. Picking pairs by their cars, a car's
// place along its path at a given speed and time scale, and the cars over
// the traffic town through the real host and mirror: each stands for a pop
// `tripPops` gave, drives from its home's lot to its workplace's, and asking
// changes nothing in the sim.
import { describe, expect, it } from "vitest";
import { OUTSIDE_DESTINATION, TRAFFIC_BALANCE, TRIP_HOME, createState, hashState, step, submit, terrainOf } from "@city-council/sim";
import { drivenCars, generator, pickPairs, pickWeighted, type PairCars } from "../src/cars/pick";
import { createTrafficCars, frontageOf, type CarsView } from "../src/cars/traffic-cars";
import { carPath, distanceAt, laneOffset, pieceSpeed, placeAt, secondsAt, type CarPlace } from "../src/render/car-path";
import { CARS, CAR_COUNTS } from "../src/render/config";
import { liveRoadSegment, segPath, type RoadNet } from "../src/render/road-geometry";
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
    const path = carPath(net, [{ seg, from: 0, to: f.length, speed }], flat, 0);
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
    );
    // The turn moves the car across the road between lanes, a few metres more.
    const across = 2 * laneOffset(2, false, 0);
    expect(path.length).toBeCloseTo(600 + across, 6);
    expect(distanceAt(path, 20)).toBeCloseTo(400, 6);
    expect(path.duration).toBeCloseTo(20 + (200 + across) / 5, 6);
    const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    placeAt(path, 10, at);
    // Halfway along the first piece, driving from B towards A.
    expect(at.heading).toBeCloseTo(Math.atan2(-f.dz, -f.dx), 9);
  });

  it("is faster in proportion to the time scale", () => {
    const { net, seg } = straightStreet();
    const f = segPath(net, seg);
    const flat = () => () => 0;
    const slow = carPath(net, [{ seg, from: 0, to: f.length, speed: pieceSpeed(f.length, 76, 1) }], flat, 0);
    const fast = carPath(net, [{ seg, from: 0, to: f.length, speed: pieceSpeed(f.length, 76, 3) }], flat, 0);
    expect(slow.duration / fast.duration).toBeCloseTo(3, 9);
    expect(distanceAt(fast, 5)).toBeCloseTo(3 * distanceAt(slow, 5), 6);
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

  const asked: { pops: number } = { pops: 0 };
  const answers = new Map<number, { home: number; place: number; trip: number }>();
  const cars = createTrafficCars({
    state: () => mirror.state,
    terrain: () => null,
    building: (id) => mirror.building(id),
    segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
    tripPops: async (origin, destination, period, count) => {
      const answer = await mirror.tripPops(origin, destination, period, count);
      asked.pops++;
      if (answer.result.ok) answer.result.pop.forEach((p, k) => answers.set(p, { home: answer.result.ok ? (answer.result.home[k] ?? 0) : 0, place: answer.result.ok ? (answer.result.place[k] ?? 0) : 0, trip: answer.result.ok ? (answer.result.trip[k] ?? 0) : 0 }));
      return answer;
    },
  });
  const view: CarsView = { band: "street", x: 5700, z: 960, pose: "still", preset: "balanced", running: true };
  // Still for long enough, the view is asked about; no map yet, so nothing spawns.
  for (let k = 0; k < 10; k++) cars.update(0.1, view);
  await settle();
  const report = cars.report();
  expect(report.asks).toBe(1);
  expect(report.asking).toBe(false);
  expect(report.sources.length).toBeGreaterThan(0);
  expect(report.sources.length).toBeLessThanOrEqual(CAR_COUNTS.balanced.segments);
  expect(report.target).toBeGreaterThan(0);
  expect(asked.pops).toBeGreaterThan(0);
  expect(cars.cars()).toHaveLength(0);
  expect(hashState(state)).toBe(before);

  // With the map, cars come; each is a pop the sim gave on its pair, between its own buildings.
  const terrainHost = createTrafficCars({
    state: () => mirror.state,
    terrain: () => terrainOf(2026),
    building: (id) => mirror.building(id),
    segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
    tripPops: async (origin, destination, period, count) => {
      const answer = await mirror.tripPops(origin, destination, period, count);
      if (answer.result.ok) answer.result.pop.forEach((p, k) => answers.set(p, { home: answer.result.ok ? (answer.result.home[k] ?? 0) : 0, place: answer.result.ok ? (answer.result.place[k] ?? 0) : 0, trip: answer.result.ok ? (answer.result.trip[k] ?? 0) : 0 }));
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
    expect(given, `pop ${car.pop} came from tripPops`).toBeDefined();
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
  const car = shown[0];
  if (!car) throw new Error("no car");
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

  // Above the street band the cars go.
  terrainHost.update(0.1, { ...view, band: "district" });
  expect(terrainHost.cars()).toHaveLength(0);
}
