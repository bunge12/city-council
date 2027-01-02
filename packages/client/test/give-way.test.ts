// People and cars at a crossing (#1119): cars stop short of the zebra, nobody
// walks through a car, and neither side waits for good.
import { beforeAll, describe, expect, it } from "vitest";
import { createBareState, creditMilestones, fundCity, generateTerrain, heightAt, step, submit, type SimState, type Terrain } from "@city-council/sim";
import { stopForPeople, walkOn, type BusOnWay, type FootCrossing, type OnWalk } from "../src/cars/give-way";
import { generator } from "../src/cars/pick";
import { freshJunctionFields, halfLength, holdAtJunctions, junctionControl, keepGaps, lightAt, type Car, type JunctionControl } from "../src/cars/traffic-cars";
import { WalkFinder, WALKING_SPEED, walkPath, type Side, type WalkEnd } from "../src/cars/walk-path";
import { carPath, distanceAt, placeAt, secondsAt, type CarPath, type CarPlace, type PathPiece } from "../src/render/car-path";
import { TRUCK_MODEL, WALKERS } from "../src/render/config";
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
  return { net, node, segs, control, junction, drive, over };
}

/** On the ground, as the people are: a car on a road over theirs would not wait. */
const ground = (f: SegPath) => (s: number) => heightAt(terrain, f.point(s).x, f.point(s).z);
const place = (): CarPlace => ({ x: 0, y: 0, z: 0, heading: 0, seg: -1 });
function carOn(id: number, path: CarPath, metres: number, model = 0): Car {
  const seconds = secondsAt(path, metres);
  return { id, pop: id, trip: 0, size: 1, home: 0, place: 0, origin: 0, destination: 0, period: 0, pass: 0, path, stretches: [], cut: 0, seconds, model, paint: 0, at: placeAt(path, seconds, place()), rate: 1, leader: -1, waited: 0, ...freshJunctionFields() };
}
const keyOf = (c: { from: number; node: number }): number => c.from * 2 + 1;

/** One frame: the cars, then the people, as the page runs them. */
function frame(cars: Car[], people: readonly OnWalk[], crossings: readonly FootCrossing[], control: JunctionControl | null, clock: number, dt: number): FootCrossing[] {
  const stops = holdAtJunctions(cars, dt, clock, () => control);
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
