// M5.7-15 (#957): trucks drawn on freight routes. Over the traffic town,
// whose shops take goods in from the north outside connection and which has
// no industry, and the same town with factories, which also sends goods out:
// the share of the vehicles drawn that are trucks, the preset's cap, and a
// truck's path at a connection.
import { describe, expect, it } from "vitest";
import { OUTSIDE_DESTINATION, TRAFFIC_BALANCE, createState, isRoadSegment, roadTypeOf, step, submit, terrainOf, type RoadNetwork, type SimState } from "@city-council/sim";
import { createTrafficCars, halfLength, isTruck, keepGaps, vehicleParts, type Car, type CarsView } from "../src/cars/traffic-cars";
import { DRAWN_MODELS, type CarDraw } from "../src/render/car-meshes";
import { carPath, placeAt, secondsAt, type CarPath, type CarPlace } from "../src/render/car-path";
import { liveRoadSegment, segPath, type RoadNet } from "../src/render/road-geometry";
import { CARS, CAR_COUNTS, TRACTOR_TRAILER, TRAILER_MESH, TRUCKS, TRUCK_MODEL, VEHICLE_MODELS, type Preset } from "../src/render/config";
import { SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";
import { trafficTown, withAssignment } from "./traffic-town";

/** Answers every question out, then lets the promises run. */
async function settle(): Promise<void> {
  for (let k = 0; k < 50; k++) await Promise.resolve();
}

/** The town on to a landing of the morning peak, and a mirror of it. */
function mirrorOf(state: SimState): SimMirror {
  const pair = memoryTransportPair();
  const host = new SimHost(state, pair.host, () => 0);
  host.hold();
  const mirror = new SimMirror(pair.client, "p1");
  for (let t = 0; t < 600 && (state.traffic.from < 0 || Math.floor(state.traffic.from / 100) % 4 !== 0); t++) host.advance(1);
  expect(state.traffic.from).toBeGreaterThanOrEqual(0);
  return mirror;
}

/** The cars over the mirror's city, from seed `seed`. */
function carsOver(mirror: SimMirror, seed?: number) {
  return createTrafficCars(
    {
      state: () => mirror.state,
      terrain: () => terrainOf(2026),
      building: (id) => mirror.building(id),
      segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
      tripPopsMany: (pairs, period, count) => mirror.tripPopsMany(pairs, period, count),
    },
    seed,
  );
}

/**
 * Runs `body` with every trip driving, as before walking (M6-07), until its promise settles. The town's districts are
 * a few hundred metres apart, so most of its commutes walk and trucks would be most of the vehicles left; the test is
 * about trucks among cars.
 */
async function withoutWalking<T>(body: () => Promise<T>): Promise<T> {
  const walk = TRAFFIC_BALANCE.modes.longestWalkMetres;
  const was = walk.value;
  walk.value = 0;
  try {
    return await body();
  } finally {
    walk.value = was;
  }
}

describe("trucks drawn on freight routes (M5.7-15)", () => {
  it("are drawn by the freight share of the vehicles in view, within the preset's cap", async () => {
    await withAssignment(() => withoutWalking(async () => {
      const mirror = mirrorOf(trafficTown());
      // Over the street in from the connection and the shops at its end, filled from many seeds: the town is small,
      // so each view draws only a vehicle or two.
      const view: CarsView = { height: 200, x: 5592, z: 700, pose: "still", preset: "low", running: true };
      const fill = async (seed: number, preset: Preset) => {
        const cars = carsOver(mirror, seed);
        for (let k = 0; k < 10; k++) cars.update(0.1, { ...view, preset });
        await settle();
        for (let k = 0; k < 40; k++) {
          cars.update(0.05, { ...view, preset });
          expect(cars.cars().length).toBeLessThanOrEqual(CAR_COUNTS[preset].most);
        }
        return cars;
      };
      let trucks = 0;
      let all = 0;
      let expected = 0;
      const seeds = 400;
      for (let seed = 1; seed <= seeds; seed++) {
        const cars = await fill(seed, "low");
        for (const c of cars.cars()) {
          all++;
          if (c.truck) trucks++;
          expect(isTruck(c.model)).toBe(c.truck !== undefined);
        }
        // Each segment's trucks by its share of the cars spawned along their routes.
        const sources = cars.report().sources;
        const weight = sources.reduce((sum, x) => sum + x.weight, 0);
        expected += sources.reduce((sum, x) => sum + x.weight * x.truckShare, 0) / weight / seeds;
      }
      console.log(`trucks: ${trucks} of ${all} vehicles drawn, ${((100 * trucks) / all).toFixed(1)}%, the freight share of the pairs found ${(100 * expected).toFixed(1)}%`);
      expect(expected).toBeGreaterThan(0.1);
      expect(all).toBeGreaterThan(300);
      expect(trucks / all).toBeGreaterThan(expected - 0.06);
      expect(trucks / all).toBeLessThan(expected + 0.06);

      // With a cap of one vehicle, a truck takes the place a car would: never more than one, and some of them trucks.
      const counts = CAR_COUNTS.balanced as { most: number };
      const was = counts.most;
      counts.most = 1;
      try {
        let capped = 0;
        for (let seed = 1; seed <= 40; seed++) {
          const cars = await fill(seed, "balanced");
          expect(cars.cars().length).toBeLessThanOrEqual(1);
          capped += cars.cars().filter((c) => c.truck).length;
        }
        expect(capped).toBeGreaterThan(0);
      } finally {
        counts.most = was;
      }
    }));
  }, 120_000);

  it("come on at the stub's end of an outside connection and drive in, and drive out to it and are taken off there", async () => {
    await withAssignment(async () => {
      const state = trafficTown({ n: 0 }, { industry: true });
      const mirror = mirrorOf(state);
      const r = state.roads;
      /**
       * How far (x, z) is from the node of outside connection `zone`, a zone number past the zones'
       * (OUTSIDE_DESTINATION + k): along its stub, and across it, where a lane of the wide stub keeps to its side.
       */
      const near = (x: number, z: number, zone: number) => {
        const node = state.connections[zone - OUTSIDE_DESTINATION] ?? -1;
        const stub = [...Array(r.segA.length).keys()].find((seg) => isRoadSegment(r, seg) && (r.segA[seg] === node || r.segB[seg] === node)) ?? -1;
        const other = r.segA[stub] === node ? (r.segB[stub] ?? 0) : (r.segA[stub] ?? 0);
        const nx = r.nodeX[node] ?? 0;
        const nz = r.nodeZ[node] ?? 0;
        const len = Math.hypot((r.nodeX[other] ?? 0) - nx, (r.nodeZ[other] ?? 0) - nz);
        const ux = ((r.nodeX[other] ?? 0) - nx) / len;
        const uz = ((r.nodeZ[other] ?? 0) - nz) / len;
        return { along: (x - nx) * ux + (z - nz) * uz, across: Math.abs((x - nx) * uz - (z - nz) * ux), width: roadTypeOf(r as RoadNetwork, r.segType[stub] ?? 0)?.width ?? 0 };
      };
      /** Whether (x, z) is at the end of connection `zone`'s stub: within a metre of it along the stub, and on the road across it. */
      const atStubEnd = (x: number, z: number, zone: number) => {
        const d = near(x, z, zone);
        return Math.abs(d.along) < 1 && d.across < d.width / 2;
      };
      // Over the stub's end, at the top of the street in from the connection.
      const view: CarsView = { height: 200, x: 5592, z: 500, pose: "still", preset: "high", running: true };
      let import_: Car | null = null;
      let export_: Car | null = null;
      for (let seed = 1; seed <= 200 && (!import_ || !export_); seed++) {
        const cars = carsOver(mirror, seed);
        for (let k = 0; k < 10; k++) cars.update(0.1, view);
        await settle();
        for (let k = 0; k < 20; k++) cars.update(0.05, view);
        for (const c of cars.cars()) {
          if (!c.truck) continue;
          if (!import_ && c.origin >= OUTSIDE_DESTINATION) import_ = c;
          if (!export_ && c.destination >= OUTSIDE_DESTINATION) {
            export_ = c;
            // Followed, so it stays on screen to its end, which is past the view's edge.
            cars.follow(c.id);
            let arrived: Car | null = null;
            for (let k = 0; k < 20_000 && !arrived; k++) {
              cars.update(0.1, view);
              arrived = cars.takeArrived();
            }
            expect(arrived?.id).toBe(c.id);
            // Taken off where its path ends, at the stub's end.
            expect(cars.car(c.id)).toBeNull();
            expect(atStubEnd(c.at.x, c.at.z, c.destination)).toBe(true);
          }
        }
      }
      if (!import_ || !export_) throw new Error("no truck in or out");
      // An import sets out from the stub's end, in its lane to the side of the node; it leaves no building.
      expect(import_.truck?.from).toBe(-1);
      expect(atStubEnd(import_.path.x[0] ?? 0, import_.path.z[0] ?? 0, import_.origin)).toBe(true);
      // An export's path ends there.
      const n = export_.path.x.length - 1;
      expect(export_.truck?.to).toBe(-1);
      expect(atStubEnd(export_.path.x[n] ?? 0, export_.path.z[n] ?? 0, export_.destination)).toBe(true);
      console.log(`trucks: in ${import_.truck?.load === 1 ? "raw materials" : "goods"} to ${import_.truck?.to}, out ${export_.truck?.load === 1 ? "raw materials" : "goods"} from ${export_.truck?.from}`);
    });
  }, 120_000);
});

describe("a truck on its path (M5.7-15)", () => {
  /** A straight street 760 m north to south, and a path along it at 20 m/s. */
  function street(): CarPath {
    const state = createState(2026);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5592, z: 200 }, to: { x: 5592, z: 960 }, type: "street" } }).ok).toBe(true);
    step(state);
    const net = state.roads as RoadNet;
    let seg = -1;
    for (let s = 0; s < net.segFlags.length; s++) if (liveRoadSegment(net, s) && Math.abs((net.segLength[s] ?? 0) - 760) < 1) seg = s;
    return carPath(net, [{ seg, from: 0, to: segPath(net, seg).length, speed: 20 }], () => () => 0, 0);
  }
  /** A vehicle of `model` `metres` along `path`, standing for nothing. */
  function vehicle(id: number, model: number, path: CarPath, metres: number): Car {
    const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    const seconds = secondsAt(path, metres);
    placeAt(path, seconds, at);
    return { id, pop: -1, trip: -1, size: 1, home: -1, place: -1, origin: 0, destination: 1, period: 0, pass: 0, path, stretches: [], cut: 0, seconds, model, paint: 0, at, rate: 0, leader: -1, waited: 0, crossing: 0, queued: -1, cleared: false, held: 0, stoppedAt: -1, gaveWay: 0, gaveAt: -1 };
  }

  it("draws a tractor trailer as a tractor at the front of its length and a trailer behind it, a box truck as one", () => {
    const path = street();
    const out: CarDraw[] = [];
    const scratch: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    const semi = TRACTOR_TRAILER;
    const whole = VEHICLE_MODELS[semi]?.length ?? 0;
    expect(whole).toBe(TRUCKS.models[1].length);
    expect(vehicleParts(path, 300, semi, 2, out, 0, scratch)).toBe(2);
    const [tractor, trailer] = out as [CarDraw, CarDraw];
    expect(tractor.model).toBe(semi);
    expect(trailer.model).toBe(TRAILER_MESH);
    expect(DRAWN_MODELS[TRAILER_MESH]?.name).toBe("trailer");
    // The street runs north to south, z rising; the middle of the length at 300 m is z 500.
    expect(tractor.z - 500).toBeCloseTo(whole / 2 - TRUCKS.tractor.length / 2, 6);
    expect(trailer.z - 500).toBeCloseTo(-whole / 2 + TRUCKS.trailer.length / 2, 6);
    expect(trailer.heading).toBeCloseTo(tractor.heading, 6);
    // The tractor's back overlaps the trailer's front, where the coupling is.
    expect(tractor.z - TRUCKS.tractor.length / 2).toBeLessThan(trailer.z + TRUCKS.trailer.length / 2);
    expect(vehicleParts(path, 300, TRUCK_MODEL, 2, out, 2, scratch)).toBe(1);
    expect(out[2]?.model).toBe(TRUCK_MODEL);
    expect(out[2]?.z).toBeCloseTo(500, 6);
  });

  it("pulls away and brakes more gently than a car, and is spaced by its whole length", () => {
    const path = street();
    const car = vehicle(1, 0, path, 100);
    const truck = vehicle(2, TRACTOR_TRAILER, path, 200);
    keepGaps([car, truck], 0.1);
    expect(car.rate).toBeGreaterThan(0);
    expect(truck.rate).toBeLessThan(car.rate);
    expect(truck.rate / car.rate).toBeCloseTo(TRUCKS.accel / CARS.accel, 6);
    // A car behind a stopped truck stops at the least gap from the truck's back, half the truck's length behind its middle.
    const stopped = vehicle(3, TRACTOR_TRAILER, path, 400);
    const behind = vehicle(4, 0, path, 400 - halfLength(TRACTOR_TRAILER) - halfLength(0) - CARS.minGap + 0.5);
    behind.rate = 1;
    keepGaps([stopped, behind], 0.1);
    expect(behind.rate).toBe(0);
    expect(behind.leader).toBe(3);
  });
});
