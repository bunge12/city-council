// M5.7-04 (#946): a road over capacity is drawn as a queue. The cars drawn on
// each way of a road at 80%, 100%, 150% and 300% of capacity at each preset,
// the least speed, the order the queues are filled in under the preset's
// cap, and, over the traffic town with too few trips given, a queue that
// stays short with every car a real pop and none past `mostPerPop`.
import { describe, expect, it } from "vitest";
import { BACKWARD, FORWARD, ROAD_TYPES, TRAFFIC_BALANCE, terrainOf, type TripPopsMany } from "@city-council/sim";
import { createTrafficCars, drawnOnWay, standsFor, shareInView, drawnSpeed, drivesWay, fillQueues, queueShare, type CarsView, type QueueWant } from "../src/cars/traffic-cars";
import { pieceSpeed } from "../src/render/car-path";
import { CARS, CAR_COUNTS, type Preset } from "../src/render/config";
import { SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";
import { trafficTown, withAssignment } from "./traffic-town";

const PRESETS: readonly Preset[] = ["low", "balanced", "high"];
const found = ROAD_TYPES.find((t) => t.id === "street");
if (!found) throw new Error("no street type");
const street = found;
const PEAK = TRAFFIC_BALANCE.periods.hours.morningPeak * 3600;
const BPR = TRAFFIC_BALANCE.congestion;

/** The figures for 100 m of a two-lane street, one lane each way, at `load` of capacity in the morning peak, timed by the sim's BPR curve. */
function streetAt(load: number, preset: Preset) {
  const capacity = street.capacityPerLane * TRAFFIC_BALANCE.periods.hours.morningPeak;
  const free = 100 / (street.speedKmh / 3.6);
  const r2 = load * load;
  return drawnOnWay({ volume: load * capacity, seconds: free * (1 + BPR.alpha * r2 * r2), capacity, metres: 100, lanes: 1, periodSeconds: PEAK, share: CAR_COUNTS[preset].share });
}

describe("the cars drawn on a road over capacity (#946)", () => {
  it("rise from the even spread at 100% of capacity toward a full queue at 300%, at each preset", () => {
    const full = CARS.queue.perHundredMetres;
    for (const preset of PRESETS) {
      const share = CAR_COUNTS[preset].share;
      const at = (load: number) => streetAt(load, preset);
      // Under capacity and at it: the trips spread evenly, times the preset's share, as before.
      for (const load of [0.8, 1]) {
        const w = at(load);
        expect(w.drawn).toBe(w.spread);
        expect(w.full).toBe(full);
      }
      // The PRD's arithmetic: about four cars per 100 m each way at 150%, before the preset's share.
      expect(at(1.5).spread / share).toBeGreaterThan(3);
      expect(at(1.5).spread / share).toBeLessThan(6);
      // At 150% part of the way to a full queue, by the curve.
      const mid = at(1.5);
      expect(mid.drawn).toBeCloseTo(mid.spread + (full - mid.spread) * queueShare(1.5), 9);
      expect(mid.drawn).toBeGreaterThan(mid.spread);
      // At three times capacity, a full queue: 14 cars on 100 m of one lane at every preset.
      expect(at(3).drawn).toBeCloseTo(full, 9);
      // More cars the further over capacity.
      expect(at(0.8).drawn).toBeLessThan(at(1.5).drawn);
      expect(at(1.5).drawn).toBeLessThan(at(3).drawn);
      console.log(`queues: ${preset}, cars on 100 m of a street lane at 80/100/150/300%: ${[0.8, 1, 1.5, 3].map((l) => at(l).drawn.toFixed(1)).join(" / ")}`);
    }
    // A preset with more cars draws more on a road under capacity, and the same full queue.
    expect(streetAt(0.8, "high").drawn).toBeGreaterThan(streetAt(0.8, "low").drawn);
    expect(streetAt(3, "high").drawn).toBeCloseTo(streetAt(3, "low").drawn, 9);
  });

  it("follows the curve in the car config, none of the way at 100% and all of it at 300%", () => {
    expect(queueShare(0.5)).toBe(0);
    expect(queueShare(1)).toBe(0);
    expect(queueShare(1.5)).toBeCloseTo(0.45, 9);
    expect(queueShare(1.25)).toBeCloseTo(0.225, 9);
    expect(queueShare(3)).toBe(1);
    expect(queueShare(10)).toBe(1);
  });

  it("never draws more than a full queue, nor fewer than the spread, on a road with more lanes", () => {
    const w = drawnOnWay({ volume: 1e6, seconds: 1e4, capacity: 1000, metres: 250, lanes: 2, periodSeconds: PEAK, share: 3 });
    expect(w.full).toBe(70);
    expect(w.spread).toBe(70);
    expect(w.drawn).toBe(70);
    const none = drawnOnWay({ volume: 0, seconds: 10, capacity: 1000, metres: 250, lanes: 2, periodSeconds: PEAK, share: 3 });
    expect(none.drawn).toBe(0);
  });

  it("gives every drawn car a least speed, so a road at three times capacity does not crawl", () => {
    // 100 m the traffic takes 15 minutes to cross is 0.2 m/s at the time scale: raised to the least speed.
    expect(pieceSpeed(100, 900)).toBeLessThan(CARS.queue.leastSpeed);
    expect(drawnSpeed(100, 900)).toBe(CARS.queue.leastSpeed);
    // A road the traffic crosses quickly keeps its own speed, and a road with no time no limit of its own.
    expect(drawnSpeed(100, 5)).toBe(pieceSpeed(100, 5));
    expect(drawnSpeed(100, 0)).toBe(0);
    // At three times capacity on a street the traffic's own speed is a walking pace.
    const free = 100 / (street.speedKmh / 3.6);
    expect(pieceSpeed(100, free * (1 + BPR.alpha * 81))).toBeLessThan(CARS.queue.leastSpeed);
  });

  it("fills the roads over capacity first from the preset's cap, worst load first, and never past the cap", () => {
    const ways: QueueWant[] = [
      { seg: 4, dir: FORWARD, load: 1.5, cars: 30 },
      { seg: 2, dir: BACKWARD, load: 3, cars: 50 },
      { seg: 9, dir: FORWARD, load: 2, cars: 40 },
    ];
    expect(fillQueues(ways, 200)).toEqual([30, 50, 40]);
    expect(fillQueues(ways, 70)).toEqual([0, 50, 20]);
    expect(fillQueues(ways, 0)).toEqual([0, 0, 0]);
    // Equal loads go by segment, then way, so the fill does not hang on the order the roads came in.
    const tied: QueueWant[] = [
      { seg: 7, dir: FORWARD, load: 2, cars: 10 },
      { seg: 3, dir: BACKWARD, load: 2, cars: 10 },
      { seg: 3, dir: FORWARD, load: 2, cars: 10 },
    ];
    expect(fillQueues(tied, 15)).toEqual([0, 5, 10]);
    // At each preset the queues take at most their share of its cap.
    for (const preset of PRESETS) {
      const budget = CARS.queue.share * CAR_COUNTS[preset].most;
      const got = fillQueues([{ seg: 1, dir: FORWARD, load: 3, cars: 10_000 }], budget);
      expect(got[0]).toBe(Math.floor(budget));
      expect(got[0]).toBeLessThan(CAR_COUNTS[preset].most);
    }
  });

  it("counts only the length of a road in view toward its queue", () => {
    expect(shareInView(-100, 0, 100, 0, 0, 0, 450)).toBe(1);
    expect(shareInView(0, 0, 1000, 0, 0, 0, 450)).toBeCloseTo(0.45, 9);
    expect(shareInView(-1000, 0, 1000, 0, 0, 0, 450)).toBeCloseTo(0.45, 9);
    expect(shareInView(0, 500, 100, 500, 0, 0, 450)).toBe(0);
    expect(shareInView(5, 5, 5, 5, 0, 0, 450)).toBe(1);
  });

  it("tells which way a car's pieces drive a road", () => {
    expect(drivesWay([{ seg: 3, from: 0, to: 80 }], 3, FORWARD)).toBe(true);
    expect(drivesWay([{ seg: 3, from: 0, to: 80 }], 3, BACKWARD)).toBe(false);
    expect(drivesWay([{ seg: 3, from: 80, to: 10 }], 3, BACKWARD)).toBe(true);
    expect(drivesWay([{ seg: 3, from: 80, to: 80 }], 3, BACKWARD)).toBe(false);
    expect(drivesWay([{ seg: 4, from: 0, to: 80 }], 3, FORWARD)).toBe(false);
  });
});

/** Answers every question out, then lets the promises run. */
async function settle(): Promise<void> {
  for (let k = 0; k < 50; k++) await Promise.resolve();
}

describe("a queue the trips given cannot fill (#946)", () => {
  it("stays short, every car standing for a pop, and no pop shows as more cars than mostPerPop allows", async () => {
    // The town's streets carry little, so their capacity is cut for the test: the figures stay the sim's, and the
    // client reads them as far over capacity, as it would on a jammed street.
    const was = street.capacityPerLane;
    const type = street as { capacityPerLane: number };
    // Every frame spawns its full count, however fast the machine: under the time budget a slow runner spawned fewer
    // cars a frame, so the 60 frames left the view at another point in its filling and no queue read short.
    const spawning = CARS as { spawnBudgetMs: number };
    const budget = spawning.spawnBudgetMs;
    spawning.spawnBudgetMs = Infinity;
    try {
      await withAssignment(async () => {
        const state = trafficTown();
        const pair = memoryTransportPair();
        const host = new SimHost(state, pair.host, () => 0);
        host.hold();
        const mirror = new SimMirror(pair.client, "p1");
        for (let t = 0; t < 600 && (state.traffic.from < 0 || Math.floor(state.traffic.from / 100) % 4 !== 0); t++) host.advance(1);
        expect(state.traffic.from).toBeGreaterThanOrEqual(0);
        type.capacityPerLane = 0.5;
        // One pop a pair given: too few to fill a queue.
        const one = (result: TripPopsMany): TripPopsMany => ({
          ...result,
          pairs: result.pairs.map((r) => (r.ok ? { ...r, pop: r.pop.slice(0, 1), trip: r.trip.slice(0, 1), size: r.size.slice(0, 1), home: r.home.slice(0, 1), place: r.place.slice(0, 1) } : r)),
        });
        const cars = createTrafficCars({
          state: () => mirror.state,
          terrain: () => terrainOf(2026),
          building: (id) => mirror.building(id),
          segmentTrips: (segment, period) => mirror.segmentTrips(segment, period),
          tripPopsMany: async (pairs, period, count) => {
            const answer = await mirror.tripPopsMany(pairs, period, count);
            return answer.result.ok ? { ...answer, result: one(answer.result) } : answer;
          },
        });
        const view: CarsView = { height: 200, x: 5700, z: 960, pose: "still", preset: "balanced", running: true };
        for (let k = 0; k < 10; k++) cars.update(0.1, view);
        await settle();
        for (let k = 0; k < 60; k++) cars.update(0.05, view);
        const report = cars.report();
        expect(report.queues.length).toBeGreaterThan(0);
        for (const q of report.queues) expect(q.load).toBeGreaterThan(1);
        const queued = report.queues.reduce((sum, q) => sum + q.want, 0);
        expect(queued).toBeLessThanOrEqual(Math.floor(CARS.queue.share * CAR_COUNTS.balanced.most));
        expect(report.target).toBeLessThanOrEqual(CAR_COUNTS.balanced.most);
        const real = cars.cars();
        expect(real.length).toBeGreaterThan(0);
        // Every car is a pop the sim gave, or a truck it gave (M5.7-15); a queue the trips cannot fill stays short.
        for (const c of real) expect(c.pop >= 0 || c.truck !== undefined).toBe(true);
        expect(report.queues.some((q) => q.have > 1)).toBe(true);
        expect(report.queues.some((q) => q.have < q.want)).toBe(true);
        const per = new Map<number, { n: number; size: number }>();
        for (const c of real) per.set(standsFor(c), { n: (per.get(standsFor(c))?.n ?? 0) + 1, size: c.size });
        for (const [pop, { n, size }] of per) expect(n, `pop ${pop}`).toBeLessThanOrEqual(Math.min(CARS.mostPerPop, Math.max(1, size)));
        console.log(`queues: ${report.queues.map((q) => `seg ${q.seg} way ${q.dir} at ${(100 * q.load).toFixed(0)}%: ${q.have} of ${q.want}`).join("; ")}; ${real.length} cars`);
      });
    } finally {
      type.capacityPerLane = was;
      spawning.spawnBudgetMs = budget;
    }
  });
});
