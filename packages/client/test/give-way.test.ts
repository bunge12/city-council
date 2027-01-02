// People and cars at a crossing (#1119): cars stop short of the zebra, nobody
// walks through a car, and neither side waits for good.
import { beforeAll, describe, expect, it } from "vitest";
import { createBareState, creditMilestones, fundCity, generateTerrain, heightAt, step, submit, type SimState, type Terrain } from "@city-council/sim";
import { stopForPeople, walkOn, type BusOnWay, type FootCrossing, type OnWalk } from "../src/cars/give-way";
import { generator } from "../src/cars/pick";
import { freshJunctionFields, halfLength, holdAtJunctions, junctionControl, keepGaps, lightAt, type Car, type JunctionControl } from "../src/cars/traffic-cars";
import { WalkFinder, WALKING_SPEED, walkPath, type Side, type WalkEnd } from "../src/cars/walk-path";
import { carPath, distanceAt, placeAt, secondsAt, type CarPath, type CarPlace, type PathPiece } from "../src/render/car-path";
import { BIKE_MODEL, CARS, CYCLISTS, TRUCK_MODEL, WALKERS } from "../src/render/config";
import { bikeOffset } from "../src/cars/ride-path";
import { riderRules, waysCross } from "../src/cars/riders-give-way";
import { halfWidth } from "../src/cars/vehicle";
import { crossingsOf, junctionAt, liveRoadSegment, segPath, trimAt, type Junction, type RoadNet, type SegPath } from "../src/render/road-geometry";
import { giveMainRoad } from "./main-road-net";

const MIDDLE = { x: 4400, z: 4700 };
const ARM = 180;
const ARMS = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
let terrain: Terrain;
beforeAll(() => {
  terrain = generateTerrain(2026);
});

/** A junction of `arms` roads of `type` on flat ground, with the ways cars and people take through it. */
function junctionOf(type: string, arms = 4, mainRoad = false) {
  const state: SimState = createBareState(2026);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  ARMS.slice(0, arms).forEach(([dx, dz], k) => {
    const result = submit(state, { seq: k + 1, playerId: "p1", type: "BuildRoad", payload: { from: MIDDLE, to: { x: MIDDLE.x + dx * ARM, z: MIDDLE.z + dz * ARM }, type } });
    if (!result.ok) throw new Error(result.reason);
    do step(state);
    while (state.pending.length > 0);
  });
  const net = state.roads as RoadNet;
  const built = new Map<number, Junction | null>();
  const junction = (n: number): Junction | null => {
    if (!built.has(n)) built.set(n, junctionAt(net, n));
    return built.get(n) ?? null;
  };
  let node = -1;
  for (let n = 0; n < net.nodeX.length; n++) if (Math.hypot((net.nodeX[n] ?? 0) - MIDDLE.x, (net.nodeZ[n] ?? 0) - MIDDLE.z) < 1) node = n;
  const segs = ARMS.slice(0, arms).map(([dx, dz]) => {
    for (let s = 0; s < net.segFlags.length; s++) {
      if (!liveRoadSegment(net, s)) continue;
      const p = segPath(net, s).point(segPath(net, s).length / 2);
      if (Math.hypot(p.x - MIDDLE.x - (dx * ARM) / 2, p.z - MIDDLE.z - (dz * ARM) / 2) < 5) return s;
    }
    throw new Error("no road");
  });
  if (mainRoad) giveMainRoad(net, node, segs[0] ?? -1, segs[2] ?? -1);
  const control = junctionControl(net, node, segs);
  const piece = (arm: number, inward: boolean, speed: number): PathPiece => {
    const seg = segs[arm] ?? -1;
    const length = segPath(net, seg).length;
    const nodeAtA = net.segA[seg] === node;
    return inward === nodeAtA ? { seg, from: length, to: 0, speed } : { seg, from: 0, to: length, speed };
  };
  const drive = (from: number, to: number, speed: number, lane: number): CarPath => carPath(net, [piece(from, true, speed), piece(to, false, speed)], ground, lane, { junction });
  const ride = (from: number, to: number): CarPath => carPath(net, [piece(from, true, 6.75), piece(to, false, 6.75)], ground, 0, { junction, accel: CYCLISTS.accel, brake: CYCLISTS.brake, offsetOf: bikeOffset });
  /** Over arm `arm` at the junction, from `side` of it to the other. */
  const over = (arm: number, side: Side, across: number): CarPath => {
    const seg = segs[arm] ?? -1;
    const along = net.segA[seg] === node ? 45 : segPath(net, seg).length - 45;
    const end = (s: Side): WalkEnd => ({ seg, side: s, along });
    const route = new WalkFinder().find(net, end(side), end(side > 0 ? -1 : 1));
    if (!route) throw new Error("no way over");
    const path = walkPath(net, terrain, route, end(side), end(side > 0 ? -1 : 1), { junction, across, speed: WALKING_SPEED * WALKERS.timeScale });
    expect(path.crossings).toHaveLength(1);
    return path;
  };
  return { net, node, segs, control, junction, drive, ride, over };
}

/** On the ground, as the people are: a car on a road over theirs would not wait. */
const ground = (f: SegPath) => (s: number) => heightAt(terrain, f.point(s).x, f.point(s).z);
const place = (): CarPlace => ({ x: 0, y: 0, z: 0, heading: 0, seg: -1 });
function carOn(id: number, path: CarPath, metres: number, model = 0): Car {
  const seconds = secondsAt(path, metres);
  return { id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, pass: 0, path, stretches: [], cut: 0, seconds, model, paint: 0, at: placeAt(path, seconds, place()), rate: 1, leader: -1, waited: 0, ...freshJunctionFields() };
}
const keyOf = (c: { from: number; node: number }): number => c.from * 2 + 1;

/** One frame: the cars and the bikes, then the people, as the page runs them. */
function frame(driven: Car[], people: readonly OnWalk[], crossings: readonly FootCrossing[], control: JunctionControl | null, clock: number, dt: number, riders: Car[] = [], buses: BusOnWay[] = []): FootCrossing[] {
  const cars = [...driven, ...riders];
  const stops = holdAtJunctions(cars, dt, clock, () => control);
  riderRules(driven, riders, stops, buses, dt);
  stopForPeople(cars, stops, crossings, dt);
  keepGaps(cars, dt, stops);
  for (const c of cars) {
    c.seconds += dt * c.rate;
    placeAt(c.path, c.seconds, c.at);
  }
  const light = control?.kind === "signals" ? (_: number, seg: number, ahead: number) => lightAt(control, seg, clock + ahead) : undefined;
  return [...walkOn(people, dt, { cars, light, keyOf }).values()];
}

describe("a junction's zebras", () => {
  it("are kept clear by the stop line of every car that comes in", () => {
    for (const type of ["street", "avenue", "largeAvenue"]) {
      const j = junctionOf(type);
      for (let arm = 0; arm < 4; arm++) {
        const path = j.drive(arm, (arm + 2) % 4, 14, 0.5);
        const seg = j.segs[arm] ?? -1;
        const f = segPath(j.net, seg);
        const cut = (n: number | undefined) => trimAt(j.junction(n ?? -1), seg);
        const zebra = crossingsOf(j.net, seg, f, cut(j.net.segA[seg]), f.length - cut(j.net.segB[seg]), j.junction);
        const [from, to] = zebra.a ?? zebra.b ?? [0, 0];
        expect(to - from).toBeCloseTo(3, 6);
        const at = placeAt(path, secondsAt(path, path.crossings[0]?.line ?? 0), place());
        const edge = f.point(j.net.segA[seg] === j.node ? to : from);
        const out = Math.hypot(at.x - MIDDLE.x, at.z - MIDDLE.z) - Math.hypot(edge.x - MIDDLE.x, edge.z - MIDDLE.z);
        expect(Math.abs(out), type).toBeLessThan(1);
      }
    }
  });
});

describe("people and cars", () => {
  it("lets no one out onto a wide avenue at the end of a red, to be crossing all through the green", () => {
    const j = junctionOf("largeAvenue");
    const control = j.control as JunctionControl;
    const seg = j.segs[0] ?? -1;
    const path = j.over(0, 1, 0.5);
    const entry = path.crossings[0]?.entry ?? 0;
    const steps = (clock: number): boolean => {
      const one = { id: 1, path, seconds: secondsAt(path, entry - 0.35), pace: 1, waiting: -1, stands: false };
      walkOn([one], 0.5, { cars: [], light: (_, s, ahead) => lightAt(control, s, clock + ahead), keyOf });
      return distanceAt(path, one.seconds) > entry;
    };
    let out = 0;
    for (let clock = 0; clock < 48; clock += 0.25) {
      if (!steps(clock)) continue;
      out++;
      expect(lightAt(control, seg, clock)).toBe("red");
      expect(lightAt(control, seg, clock + 8)).toBe("red");
    }
    expect(out).toBeGreaterThan(5);
  });

  it("stops a car for someone at the kerb without a jolt, and lets it go after its wait though others come", () => {
    const j = junctionOf("street", 3);
    for (const speed of [5, 10, 20, 28]) {
      for (const back of [3, 6, 10, 15, 25]) {
        const path = j.drive(0, 2, speed, 0.5);
        const car = carOn(1, path, (path.crossings[0]?.line ?? 0) - back);
        const over = j.over(0, 1, 0.5);
        const entry = over.crossings[0]?.entry ?? 0;
        let people: OnWalk[] = [];
        let crossings: FootCrossing[] = [];
        let went = -1;
        const dt = 1 / 30;
        for (let n = 0; n < 30 * 30 && went < 0; n++) {
          // Someone new comes up to the kerb every second and a half.
          if (n % 45 === 0) people.push({ id: n, path: over, seconds: secondsAt(over, entry - 1), pace: 1, waiting: -1, stands: false });
          const was = distanceAt(path, car.seconds);
          const rate = car.rate;
          crossings = frame([car], people, crossings, null, n * dt, dt);
          const moved = distanceAt(path, car.seconds) - was;
          if (car.rate === 0 && rate > 0) expect(rate * speed, `${speed} m/s from ${back} m`).toBeLessThan(1.6);
          if (moved > 0 && was > (path.crossings[0]?.entry ?? 0)) went = n * dt;
          people = people.filter((p) => p.seconds < p.path.duration);
        }
        expect(went, `${speed} m/s from ${back} m`).toBeGreaterThan(0);
        expect(went, `${speed} m/s from ${back} m`).toBeLessThan(20);
      }
    }
  });

  it("leave a bus's lane to it, straight on and turning, since it waits for nobody", () => {
    for (const type of ["street", "avenue", "largeAvenue"]) {
      const j = junctionOf(type);
      const random = generator(9);
      const half = 6;
      let buses: BusOnWay[] = [];
      let people: OnWalk[] = [];
      const at = place();
      const bus = place();
      let [crossed, closest] = [0, Infinity];
      const dt = 1 / 15;
      for (let n = 0; n < 15 * 240; n++) {
        if (n % 120 === 0) {
          const from = Math.floor(random() * 4);
          buses.push({ path: j.drive(from, (from + 1 + Math.floor(random() * 3)) % 4, 12 + random() * 8, 0), seconds: 0, pace: 1, half });
        }
        if (random() < dt) {
          const path = j.over(Math.floor(random() * 4), random() < 0.5 ? 1 : -1, random());
          people.push({ id: n, path, seconds: secondsAt(path, (path.crossings[0]?.entry ?? 0) - 15), pace: 0.85 + random() * 0.3, waiting: -1, stands: false });
        }
        for (const b of buses) b.seconds += dt;
        buses = buses.filter((b) => b.seconds < b.path.duration);
        walkOn(people, dt, { cars: [], buses, keyOf });
        for (const p of people) {
          const c = p.path.crossings[0];
          const d = distanceAt(p.path, p.seconds);
          if (!c || d < c.entry || d > c.exit) continue;
          placeAt(p.path, p.seconds, at);
          for (const b of buses) {
            placeAt(b.path, b.seconds, bus);
            const [dx, dz] = [at.x - bus.x, at.z - bus.z];
            closest = Math.min(closest, Math.max(Math.abs(dx * Math.cos(bus.heading) + dz * Math.sin(bus.heading)) - half, Math.abs(dz * Math.cos(bus.heading) - dx * Math.sin(bus.heading)) - 1.3));
          }
        }
        crossed += people.filter((p) => distanceAt(p.path, p.seconds) > (p.path.crossings[0]?.exit ?? 0) + 2).length;
        people = people.filter((p) => distanceAt(p.path, p.seconds) <= (p.path.crossings[0]?.exit ?? 0) + 2);
      }
      expect(closest, type).toBeGreaterThan(0);
      expect(crossed, type).toBeGreaterThan(120);
    }
  });

  it.each([
    ["street", 4, false, 1],
    ["street", 4, true, 2],
    ["street", 3, false, 3],
    ["avenue", 4, false, 4],
    ["avenue", 3, false, 5],
    ["largeAvenue", 4, false, 6],
  ] as const)("never share a place at a busy junction of %s with %i arms (main road %s), and all get over", (type, arms, mainRoad, seed) => {
    const j = junctionOf(type, arms, mainRoad);
    const random = generator(seed);
    let cars: Car[] = [];
    let people: (OnWalk & { over: number; waited: number })[] = [];
    let crossings: FootCrossing[] = [];
    let id = 1;
    let [crossed, arrived, closest, longest] = [0, 0, Infinity, 0];
    const at = place();
    const dt = 1 / 15;
    let clock = 0;
    for (let n = 0; n < 15 * 300; n++) {
      clock += dt;
      if (random() < dt * 0.9) {
        const from = Math.floor(random() * arms);
        const to = (from + 1 + Math.floor(random() * (arms - 1))) % arms;
        const car = carOn(id, j.drive(from, to, 10 + random() * 16, random()), 0, random() < 0.15 ? TRUCK_MODEL : 0);
        if (cars.every((c) => Math.hypot(c.at.x - car.at.x, c.at.z - car.at.z) > halfLength(c.model) + halfLength(car.model) + 4)) cars.push(car);
        id++;
      }
      if (random() < dt * 0.6) {
        const path = j.over(Math.floor(random() * arms), random() < 0.5 ? 1 : -1, random());
        const entry = path.crossings[0]?.entry ?? 0;
        people.push({ id: id++, path, seconds: secondsAt(path, entry - 20), pace: 0.85 + random() * 0.3, waiting: -1, stands: false, over: path.crossings[0]?.exit ?? 0, waited: 0 });
      }
      crossings = frame(cars, people, crossings, j.control, clock, dt);
      for (const p of people) {
        const d = distanceAt(p.path, p.seconds);
        p.waited += p.stands ? dt : 0;
        longest = Math.max(longest, p.waited);
        if (d < (p.path.crossings[0]?.entry ?? 0) || d > p.over) continue;
        placeAt(p.path, p.seconds, at);
        for (const c of cars) {
          const [dx, dz] = [at.x - c.at.x, at.z - c.at.z];
          const along = Math.abs(dx * Math.cos(c.at.heading) + dz * Math.sin(c.at.heading)) - halfLength(c.model);
          const aside = Math.abs(dz * Math.cos(c.at.heading) - dx * Math.sin(c.at.heading)) - (c.model === 0 ? 0.9 : 1.25);
          closest = Math.min(closest, Math.max(along, aside));
        }
      }
      crossed += people.filter((p) => distanceAt(p.path, p.seconds) > p.over + 3).length;
      people = people.filter((p) => distanceAt(p.path, p.seconds) <= p.over + 3);
      arrived += cars.filter((c) => c.seconds >= c.path.duration).length;
      cars = cars.filter((c) => c.seconds < c.path.duration);
    }
    expect(closest).toBeGreaterThan(0);
    expect(crossed).toBeGreaterThan(100);
    expect(arrived).toBeGreaterThan(45);
    // A few turns of the lights at the busiest and widest.
    expect(longest).toBeLessThan(100);
  });
});

/** How far apart two vehicles' outlines are on the ground along the axis that parts them most, metres: below 0 where they overlap. */
function apart(a: Pick<Car, "at">, [al, aw]: readonly [number, number], b: { at: CarPlace }, [bl, bw]: readonly [number, number]): number {
  let most = -Infinity;
  for (const axis of [a.at.heading, a.at.heading + Math.PI / 2, b.at.heading, b.at.heading + Math.PI / 2]) {
    const reach = (h: number, l: number, w: number): number => l * Math.abs(Math.cos(h - axis)) + w * Math.abs(Math.sin(h - axis));
    const between = Math.abs((a.at.x - b.at.x) * Math.cos(axis) + (a.at.z - b.at.z) * Math.sin(axis));
    most = Math.max(most, between - reach(a.at.heading, al, aw) - reach(b.at.heading, bl, bw));
  }
  return most;
}
const sizeOf = (c: Car): readonly [number, number] => [halfLength(c.model), halfWidth(c.model)];

describe("bikes among the cars", () => {
  it.each([
    ["street", 4, false, 11],
    ["street", 4, true, 12],
    ["street", 3, false, 13],
    ["streetBike", 4, false, 14],
    ["avenue", 4, false, 15],
    ["avenueBike", 4, false, 16],
    ["largeAvenue", 4, false, 17],
  ] as const)("do not ride through them at a busy junction of %s with %i arms (main road %s), and all get over", (type, arms, mainRoad, seed) => {
    const j = junctionOf(type, arms, mainRoad);
    const random = generator(seed);
    let cars: Car[] = [];
    let riders: Car[] = [];
    let buses: (BusOnWay & { at: CarPlace })[] = [];
    let id = 1;
    let [over, drove, frames, touching, deepest, longest] = [0, 0, 0, 0, 0, 0];
    const waits = new Map<number, number>();
    const dt = 1 / 15;
    let clock = 0;
    const way = (): readonly [number, number] => {
      const from = Math.floor(random() * arms);
      return [from, (from + 1 + Math.floor(random() * (arms - 1))) % arms];
    };
    for (let n = 0; n < 15 * 300; n++) {
      clock += dt;
      const clear = (car: Car): boolean => [...cars, ...riders].every((c) => Math.hypot(c.at.x - car.at.x, c.at.z - car.at.z) > halfLength(c.model) + halfLength(car.model) + 4);
      if (random() < dt * 0.3) {
        const car = carOn(id++, j.drive(...way(), 10 + random() * 16, random()), 0, random() < 0.15 ? TRUCK_MODEL : Math.floor(random() * CARS.models.length));
        if (clear(car)) cars.push(car);
      }
      if (random() < dt * 0.2) {
        const bike = carOn(id++, j.ride(...way()), 0, BIKE_MODEL);
        if (clear(bike)) riders.push(bike);
      }
      if (n % 400 === 399) buses.push({ path: j.drive(...way(), 14, 0), seconds: 0, pace: 1, half: 6, at: place() });
      frame(cars, [], [], j.control, clock, dt, riders, buses);
      for (const b of buses) placeAt(b.path, (b.seconds += dt), b.at);
      for (const r of riders) {
        frames++;
        if (r.rate < 0.05) waits.set(r.id, (waits.get(r.id) ?? 0) + dt);
        longest = Math.max(longest, waits.get(r.id) ?? 0);
        let gap = Infinity;
        for (const c of cars) gap = Math.min(gap, apart(r, sizeOf(r), c, sizeOf(c)));
        deepest = Math.min(deepest, gap);
        // A bus waits for nobody and may run up beside a bike it drives with: a handlebar's end may brush its side, 0.3 m.
        for (const b of buses) gap = Math.min(gap, apart(r, sizeOf(r), b, [b.half, 1.28]) + 0.3);
        if (gap < -0.05) touching++;
      }
      over += riders.filter((c) => c.seconds >= c.path.duration).length;
      drove += cars.filter((c) => c.seconds >= c.path.duration).length;
      riders = riders.filter((c) => c.seconds < c.path.duration);
      cars = cars.filter((c) => c.seconds < c.path.duration);
      buses = buses.filter((b) => b.seconds < b.path.duration);
    }
    // A corner may clip another's on a turn, and no more.
    expect(touching / frames).toBeLessThan(0.002);
    expect(deepest).toBeGreaterThan(-0.5);
    expect(over).toBeGreaterThan(30);
    expect(drove).toBeGreaterThan(40);
    expect(longest).toBeLessThan(60);
  });

  it("wait for a car's turn across them only where the car cannot wait, and a car waits for a bike going straight", () => {
    const j = junctionOf("avenueBike");
    // Both on green from the same road, level with each other: the car turns right across the bike lane.
    const right = [0, 1, 2, 3].find((to) => to !== 0 && waysCross(j.ride(0, 2), 0, 1e9, j.drive(0, to, 10, 0.99), 0, 1e9));
    if (right === undefined) throw new Error("no turn crosses the bike's way");
    const bikePath = j.ride(0, 2);
    const carPathTo = j.drive(0, right, 10, 0.99);
    const line = bikePath.crossings[0]?.line ?? 0;
    const dt = 1 / 30;
    let waited = 0;
    for (let back = 4; back < 40; back += 2) {
      const bike = carOn(1, bikePath, line - 12, BIKE_MODEL);
      const car = carOn(2, carPathTo, (carPathTo.crossings[0]?.line ?? 0) - back);
      let held = false;
      for (let n = 0; n < 30 * 12; n++) {
        frame([car], [], [], null, n * dt, dt, [bike]);
        expect(apart(bike, sizeOf(bike), car, sizeOf(car)), `from ${back} m`).toBeGreaterThan(-0.05);
        held ||= (car.yielded ?? 0) > 0 || car.rate < 0.5;
      }
      if (held) waited++;
      expect(distanceAt(bikePath, bike.seconds)).toBeGreaterThan(bikePath.crossings[0]?.exit ?? 0);
      expect(distanceAt(carPathTo, car.seconds)).toBeGreaterThan(carPathTo.crossings[0]?.exit ?? 0);
    }
    expect(waited).toBeGreaterThan(1);
  });

  it("are waited for while they stand in the junction, past the longest a car gives way", () => {
    const j = junctionOf("avenueBike");
    const bikePath = j.ride(0, 2);
    for (const to of [1, 3]) {
      const carPathTo = j.drive(0, to, 10, 0.99);
      const point = waysCross(bikePath, 0, 1e9, carPathTo, 0, 1e9);
      if (!point) continue;
      const bike = carOn(1, bikePath, point.p, BIKE_MODEL);
      const car = carOn(2, carPathTo, (carPathTo.crossings[0]?.line ?? 0) - 15);
      const dt = 1 / 30;
      for (let n = 0; n < 30 * 15; n++) {
        frame([car], [], [], null, n * dt, dt, [bike]);
        // Held where it is, as by people on the far zebra.
        bike.seconds = secondsAt(bikePath, point.p);
        placeAt(bikePath, bike.seconds, bike.at);
        expect(apart(bike, sizeOf(bike), car, sizeOf(car)), `after ${n * dt} s`).toBeGreaterThan(-0.05);
      }
      return;
    }
    throw new Error("no turn crosses the bike's way");
  });

  it("are passed by a car on a street with no bike lane, and followed by a truck", () => {
    const j = junctionOf("street", 3);
    const bike = carOn(1, j.ride(0, 2), 30, BIKE_MODEL);
    for (const [model, leader] of [[0, -1], [2, -1], [TRUCK_MODEL, 1]] as const) {
      const behind = carOn(2, j.drive(0, 2, 12, 0), 15, model);
      keepGaps([behind, bike], 1 / 30);
      expect(behind.leader, String(model)).toBe(leader);
    }
  });
});
