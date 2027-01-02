// The people on bikes (M6-16, #1070): which trips by bike they stand for,
// how many are drawn, and where on the road they ride.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROAD_TYPES, TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, TRIP_HOME, buildBikeGraph, buildingInfo, buildingTrafficZone, generateTerrain, pairRides, roadTypeIndex, segmentTrips, tripPopsMany, type RoadNetwork, type RoadType, type SimState, type Terrain } from "@city-council/sim";
import { CYCLIST_IDS, createCyclists, pairsNear, rideMinutes, type Cyclists, type CyclistsHost } from "../src/cars/cyclists";
import type { CrowdView } from "../src/cars/crowd";
import { CYCLING_SPEED, RideFinder, bikeOffset } from "../src/cars/ride-path";
import { createTrafficCars, halfLength } from "../src/cars/traffic-cars";
import { halfWidth } from "../src/cars/vehicle";
import { distanceAt } from "../src/render/car-path";
import { WALKER_IDS } from "../src/cars/walkers";
import { CAR_COUNTS, CYCLISTS, CYCLIST_COUNTS } from "../src/render/config";
import { cyclistGeometry } from "../src/render/cyclist-meshes";
import { segPath, type RoadNet } from "../src/render/road-geometry";
import { sideLanes, stripsOf } from "../src/render/road-strips";
import { rideGoingLabel } from "../src/ui/CarPanel";
import { walkersTown } from "./walkers-town";

let town: SimState;
let terrain: Terrain;
beforeAll(() => {
  town = walkersTown(12, "streetBike");
  terrain = generateTerrain(town.seed);
});

/** Every answer as given, the questions kept. */
function host(state: SimState = town): CyclistsHost & { asked: (readonly (readonly [number, number])[])[] } {
  const h: CyclistsHost & { asked: (readonly (readonly [number, number])[])[] } = {
    asked: [],
    state: () => state as never,
    terrain: () => terrain,
    building: (id) => buildingInfo(state, id),
    pairRides: (pairs, period, count) => {
      h.asked.push(pairs);
      return Promise.resolve({ tick: state.tick, result: pairRides(state, pairs, period, count) });
    },
  };
  return h;
}

/** The middle of the town, which every ride passes. */
const TOWN: CrowdView = { height: 150, x: 5540, z: 1540, pose: "a", preset: "high", running: true, clock: 0, frozen: false };

async function fill(c: Cyclists, view: CrowdView): Promise<void> {
  for (let k = 0; k < 2000 && !c.report().filled; k++) {
    c.update(0.1, view);
    if (c.report().asking) await new Promise((done) => setTimeout(done, 0));
  }
  expect(c.report().filled).toBe(true);
}

// Finding their ways is held to a few milliseconds of a frame, which would make the runner's speed show here. The town's rides are few, so each is drawn as often as it may be.
beforeEach(() => {
  const config = CYCLISTS as { spawnBudgetMs: number };
  const counts = CYCLIST_COUNTS.high as { share: number };
  const cars = CAR_COUNTS.high as { share: number };
  const was = [config.spawnBudgetMs, counts.share, cars.share] as const;
  config.spawnBudgetMs = Infinity;
  counts.share = 1000;
  return () => void ([config.spawnBudgetMs, counts.share, cars.share] = was);
});

describe("the pairs of zones asked about", () => {
  /** Trips by bike on the pairs given, people a day each. */
  const trips = (rows: readonly (readonly [number, number, number])[]): SimState["bikeTrips"] => {
    const sorted = [...rows].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const first = new Int32Array(TRAFFIC_ZONES + 1);
    for (let o = 0; o <= TRAFFIC_ZONES; o++) first[o] = sorted.filter((r) => r[0] < o).length;
    return { from: 0, first, to: Int32Array.from(sorted, (r) => r[1]), people: Float64Array.from(sorted, (r) => r[2] * 1000) };
  };
  const zone = (i: number, j: number): number => j * TRAFFIC_ZONES_PER_SIDE + i;

  it("are those whose line passes the view, the most ridden there first", () => {
    const through = [zone(2, 10), zone(18, 10)] as const;
    const beside = [zone(2, 20), zone(18, 20)] as const;
    const within = [zone(10, 10), zone(10, 10)] as const;
    const rows = trips([[...through, 50], [...beside, 900], [...within, 1]]);
    const at = { x: 10.5 * 250, z: 10.5 * 250 };
    expect(pairsNear(rows, at.x, at.z, 350, 10)).toEqual({ pairs: [[...through], [...within]], left: 1 });
    const one = pairsNear(rows, at.x, at.z, 350, 1);
    expect(one.pairs).toEqual([[...through]]);
    expect(one.left).toBeGreaterThan(1);
    expect(one.left).toBeLessThan(1.5);
  });

  it("are none where nobody rides, and then nothing is asked", async () => {
    const h = host({ ...town, bikeTrips: { from: -1, first: new Int32Array(0), to: new Int32Array(0), people: new Float64Array(0) } });
    const c = createCyclists(h, 400);
    await fill(c, TOWN);
    expect([h.asked.length, c.riders().length]).toEqual([0, 0]);
  });
});

describe("the cyclists drawn", () => {
  it("ride the zones' trips by bike, each a pop's own, between its home and its workplace or shop", async () => {
    const h = host();
    const c = createCyclists(h, 400);
    await fill(c, TOWN);
    expect(c.riders().length).toBeGreaterThan(3);
    const asked = new Set((h.asked[0] ?? []).map(([o, d]) => `${o}:${d}`));
    for (const r of c.riders()) {
      const ends = [r.home, r.place].map((id) => buildingTrafficZone(town, id));
      if (r.trip === TRIP_HOME) ends.reverse();
      expect(asked.has(ends.join(":"))).toBe(true);
      expect(town.pops.home[r.pop]).toBe(r.home);
      expect(Math.hypot(r.at.x - TOWN.x, r.at.z - TOWN.z)).toBeLessThanOrEqual(CYCLISTS.viewRadius);
      expect(r.id).toBeGreaterThanOrEqual(CYCLIST_IDS);
      expect(rideMinutes(r.path.length)).toBeCloseTo(r.path.length / CYCLING_SPEED / 60);
    }
    expect(CYCLIST_IDS).toBeGreaterThan(2 * WALKER_IDS - 1);
  });

  it("are in step with the trips by bike: twice the trips draw twice as many, and none draw none", async () => {
    const counts: number[] = [];
    for (const times of [1, 2]) {
      const h = host();
      const ask = h.pairRides.bind(h);
      h.pairRides = async (pairs, period, count) => {
        const { tick, result } = await ask(pairs, period, count);
        return { tick, result: result.ok ? { ...result, people: result.people * 5 * times, each: result.each * 5 * times, pop: result.pop.map((_, k) => k) } : result };
      };
      (CYCLIST_COUNTS.high as { share: number }).share = 5;
      const c = createCyclists(h, 400);
      await fill(c, TOWN);
      counts.push(c.riders().length);
    }
    expect(counts[0]).toBeGreaterThan(3);
    expect((counts[1] ?? 0) / (counts[0] ?? 1)).toBeGreaterThan(1.3);
    expect((counts[1] ?? 0) / (counts[0] ?? 1)).toBeLessThan(3);
  });

  it("fill a street up to the count though some find no room, as no more come in while the game is paused", async () => {
    const h = host();
    const ask = h.pairRides.bind(h);
    h.pairRides = async (pairs, period, count) => {
      const { tick, result } = await ask(pairs, period, count);
      return { tick, result: result.ok ? { ...result, people: result.people * 20, each: result.each * 20, pop: result.pop.map((_, k) => k) } : result };
    };
    const c = createCyclists(h, 400);
    await fill(c, { ...TOWN, running: false });
    expect(c.report().target).toBeGreaterThan(40);
    expect(c.riders().length).toBe(c.report().target);
    for (const [i, r] of c.riders().entries()) for (const o of c.riders().slice(i + 1)) expect(Math.hypot(r.at.x - o.at.x, r.at.z - o.at.z)).toBeGreaterThan(0.5);
  });

  it("leave a road that changed under their way, and only they", async () => {
    const c = createCyclists(host(), 400);
    await fill(c, TOWN);
    const before = c.riders().slice();
    c.roadsChanged();
    expect(c.riders()).toEqual(before);
    const net = town.roads;
    const seg = before[0]?.at.seg ?? -1;
    const on = new Set(before.filter((r) => r.path.seg.some((s, i) => s === seg && (r.path.dist[i] ?? 0) >= distanceAt(r.path, r.seconds))).map((r) => r.id));
    expect(on.size).toBeGreaterThan(0);
    const type = net.segType[seg] ?? 0;
    try {
      net.segType[seg] = roadTypeIndex("avenue");
      c.roadsChanged();
      expect(c.riders().map((r) => r.id)).toEqual(before.filter((r) => !on.has(r.id)).map((r) => r.id));
    } finally {
      net.segType[seg] = type;
    }
  });

  it("share the streets with the cars: nobody rides through one, and the cars keep coming", async () => {
    // The town's traffic is light, so each car is drawn many times over.
    (CAR_COUNTS.high as { share: number }).share = 30;
    const c = createCyclists(host(), 400);
    const cars = createTrafficCars({
      state: () => town as never,
      terrain: () => terrain,
      building: (id) => buildingInfo(town, id),
      segmentTrips: (segment, period) => Promise.resolve({ tick: town.tick, result: segmentTrips(town, segment, period) }),
      tripPopsMany: (pairs, period, count) => Promise.resolve({ tick: town.tick, result: tripPopsMany(town, pairs, period, count) }),
    });
    const dt = 1 / 15;
    let [frames, touching, slowed] = [0, 0, 0];
    const seen = new Set<number>();
    for (let n = 0; n < 15 * 90; n++) {
      cars.update(dt, { ...TOWN, clock: dt, riders: c.riders() });
      c.update(dt, { ...TOWN, clock: dt });
      if (n % 5 === 0) await new Promise((done) => setTimeout(done, 0));
      for (const car of cars.cars()) seen.add(car.id);
      for (const r of c.riders()) {
        frames++;
        if (r.rate < 0.9) slowed++;
        // A bike's middle inside a car's body.
        for (const car of cars.cars()) {
          const [dx, dz] = [r.at.x - car.at.x, r.at.z - car.at.z];
          const [hx, hz] = [Math.cos(car.at.heading), Math.sin(car.at.heading)];
          if (Math.abs(dx * hx + dz * hz) < halfLength(car.model) && Math.abs(dz * hx - dx * hz) < halfWidth(car.model)) touching++;
        }
      }
    }
    expect(frames).toBeGreaterThan(1000);
    expect(seen.size).toBeGreaterThan(5);
    expect(slowed).toBeGreaterThan(0);
    expect(touching / frames).toBeLessThan(0.002);
  }, 60_000);

  it("are none at Low or above the street band, and stand while the game is paused", async () => {
    for (const view of [{ ...TOWN, preset: "low" as const }, { ...TOWN, height: 900 }]) {
      const h = host();
      const c = createCyclists(h, 400);
      for (let k = 0; k < 30; k++) c.update(0.1, view);
      expect([h.asked.length, c.riders().length]).toEqual([0, 0]);
    }
    const c = createCyclists(host(), 400);
    await fill(c, TOWN);
    const where = () => c.riders().map((r) => [r.id, r.at.x, r.at.z]);
    const before = where();
    for (let k = 0; k < 20; k++) c.update(0.1, { ...TOWN, clock: 0.1, running: false });
    expect(where()).toEqual(before);
    c.update(0.1, { ...TOWN, clock: 0.1 });
    expect(where()).not.toEqual(before);
  });

  it("keep to the bike lane where there is one", async () => {
    const c = createCyclists(host(), 400);
    await fill(c, TOWN);
    const net = town.roads as RoadNet;
    const lane = bikeOffset(ROAD_TYPES[roadTypeIndex("streetBike")] as RoadType, true);
    let on = 0;
    for (const r of c.riders()) {
      const f = segPath(net, r.at.seg);
      const mid = f.frame(f.length / 2);
      // Well clear of the junctions at its ends.
      if (net.segType[r.at.seg] !== roadTypeIndex("streetBike") || Math.hypot(mid.x - r.at.x, mid.z - r.at.z) > f.length / 4) continue;
      on++;
      // Right of the centre line, the way it rides.
      const [hx, hz] = [Math.cos(r.at.heading), Math.sin(r.at.heading)];
      expect((r.at.z - mid.z) * hx - (r.at.x - mid.x) * hz).toBeCloseTo(lane, 1);
    }
    expect(on).toBeGreaterThan(1);
  });
});

describe("where a bike rides", () => {
  const offset = (type: string, forward: boolean): number => bikeOffset(ROAD_TYPES[roadTypeIndex(type)] as RoadType, forward);

  it("is the middle of its lane, or just inside the edge of the lanes that way", () => {
    for (const t of ROAD_TYPES as readonly RoadType[]) {
      if (t.kind !== "road") continue;
      for (const forward of t.oneWay ? [true] : [true, false]) {
        const at = bikeOffset(t, forward);
        const way = forward ? "forward" : "backward";
        const lane = sideLanes(t).find((l) => l.mark === "bike" && l.direction === way);
        if (lane) expect(at, t.id).toBeCloseTo(forward ? lane.offset : -lane.offset);
        else {
          const row = forward ? at : -at;
          const strip = stripsOf(t).find((s) => row > s.from && row < s.to);
          expect(strip?.direction ?? strip?.bus, t.id).toBe(way);
        }
      }
    }
    expect(offset("street", true)).toBeCloseTo(3 - CYCLISTS.fromEdge);
  });

  it("goes by the sim's ride costs: never on a highway, and only with the traffic on a one-way", () => {
    const net = town.roads as unknown as RoadNetwork;
    const graph = buildBikeGraph(net);
    const streets = Array.from(net.segType.keys()).filter((s) => net.segType[s] === roadTypeIndex("streetBike") && (net.segLength[s] ?? 0) > 0);
    for (const s of streets) expect(graph.edgeTime[2 * s]).toBeGreaterThan(0);
    const type = net.segType[streets[0] ?? 0] ?? 0;
    try {
      net.segType[streets[0] ?? 0] = roadTypeIndex("highway");
      expect(Array.from(buildBikeGraph(net).edgeTime.slice(2 * (streets[0] ?? 0), 2 * (streets[0] ?? 0) + 2))).toEqual([-1, -1]);
    } finally {
      net.segType[streets[0] ?? 0] = type;
    }
    const end = (seg: number) => ({ seg, along: 5, side: 1 as const, door: { x: 0, z: 0 } });
    const way = new RideFinder().find(net as unknown as RoadNet, end(streets[0] ?? 0), end(streets[2] ?? 0));
    expect(way?.length).toBeGreaterThan(1);
    expect(way?.[0]?.speed).toBeCloseTo(CYCLING_SPEED * CYCLISTS.timeScale);
  });
});

it("a cyclist's figure stands on the road, faces along it and costs few triangles", () => {
  for (const pose of [0, 1]) {
    const g = cyclistGeometry(pose);
    g.computeBoundingBox();
    const box = g.boundingBox;
    expect(box?.min.y).toBeCloseTo(0, 1);
    expect(box?.max.y).toBeCloseTo(CYCLISTS.height, 1);
    expect((box?.max.x ?? 0) - (box?.min.x ?? 0)).toBeCloseTo(CYCLISTS.length, 0);
    expect((box?.max.z ?? 0) - (box?.min.z ?? 0)).toBeCloseTo(CYCLISTS.width, 1);
    expect((g.getAttribute("position").count ?? 0) / 3).toBeLessThan(400);
  }
  expect([0, 1, 2].map(rideGoingLabel)).toEqual(["Cycling to work", "Cycling home from work", "Cycling to the shops"]);
});
