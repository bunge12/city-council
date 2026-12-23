// M5.7-08 (#950): a truck counts as two cars on the road, and once on screen.
// The sim's volume is in cars' worth since then; the client draws vehicles,
// so a road of trucks draws as many as it did before, when the volume
// counted each truck once.
import { describe, expect, it } from "vitest";
import { CARS_PER_TRUCK, MORNING_PEAK, TRAFFIC_FIGURES, createState, step, submit, trafficIndex, trafficVehicles, type SimState } from "@city-council/sim";
import { drawnOnWay, vehiclesAtOnce } from "../src/cars/traffic-cars";
import { carsAndTrucks, wayLines } from "../src/ui/Traffic";

/** A street with every figure set by hand: `volume` and `freight` each way in the morning peak, 30 s to cross. */
function street(volume: number, freight: number): SimState {
  const state = createState(2026);
  const r = submit(state, { seq: 1, playerId: "fixture", type: "BuildRoad", payload: { from: { x: 5592, z: 200 }, to: { x: 5592, z: 600 }, type: "street" } });
  if (!r.ok) throw new Error(r.reason);
  step(state);
  const segs = state.roads.segFlags.length;
  const t = state.traffic;
  t.volume = new Float64Array(segs * TRAFFIC_FIGURES);
  t.freight = new Float64Array(segs * TRAFFIC_FIGURES);
  t.time = new Float64Array(segs * TRAFFIC_FIGURES).fill(30);
  t.routed = new Float64Array(segs * TRAFFIC_FIGURES).fill(30);
  t.stamp = new Float64Array(segs);
  t.from = state.tick + 1;
  for (let seg = 0; seg < segs; seg++) {
    for (let dir = 0; dir < 2; dir++) {
      t.volume[trafficIndex(seg, MORNING_PEAK, dir)] = volume;
      t.freight[trafficIndex(seg, MORNING_PEAK, dir)] = freight;
    }
  }
  return state;
}

describe("a truck counts as two cars (M5.7-08)", () => {
  it("draws as many vehicles on a road of trucks as before, when the volume counted each truck once", () => {
    expect(CARS_PER_TRUCK).toBe(2);
    // Before: 300 trucks a way read as a volume of 300. Now the same trucks are 600 cars' worth.
    const before = street(300, 300);
    const now = street(300 * CARS_PER_TRUCK, 300);
    const seg = 0;
    expect(trafficVehicles(now, seg, MORNING_PEAK, 0)).toBe(300);
    expect(vehiclesAtOnce(now, seg, MORNING_PEAK)).toBeGreaterThan(0);
    expect(vehiclesAtOnce(now, seg, MORNING_PEAK)).toBe(vehiclesAtOnce(before, seg, MORNING_PEAK));
    // A road of cars alone is as it was.
    expect(vehiclesAtOnce(street(300, 0), seg, MORNING_PEAK)).toBe(vehiclesAtOnce(before, seg, MORNING_PEAK));
    // Cars and trucks together: each vehicle once.
    expect(trafficVehicles(street(500, 100), seg, MORNING_PEAK, 0)).toBe(400);
  });

  it("queues a road by its cars' worth and draws its vehicles (#946)", () => {
    const way = { seconds: 60, capacity: 400, metres: 1000, lanes: 1, periodSeconds: 3 * 3600, share: 1 };
    // 300 trucks: 600 cars' worth, over a capacity of 400, so the road queues, and the spread is the 300 vehicles'.
    const trucks = drawnOnWay({ ...way, volume: 300, worth: 600 });
    expect(trucks.load).toBe(1.5);
    expect(trucks.spread).toBe(drawnOnWay({ ...way, volume: 300 }).spread);
    expect(drawnOnWay({ ...way, volume: 300 }).load).toBe(0.75);
  });

  it("says cars and trucks apart in the readout, with the cars' worth beside them", () => {
    expect(carsAndTrucks(2100, 0, "today")).toBe("2,100 cars today");
    expect(carsAndTrucks(2100, 100, "today")).toBe("1,900 cars and 100 trucks today (2,100 cars' worth)");
    expect(carsAndTrucks(2, 1)).toBe("0 cars and 1 truck (2 cars' worth)");
    const [line] = wayLines({ dir: 0, bound: "northbound", volume: 2100, trucks: 100, capacity: 1800, average: 1950, days: 5, step: null }, true);
    expect(line).toContain("1,900 cars and 100 trucks today (2,100 cars' worth), 1,950 cars' worth on average over the last 5 days");
    const [plain] = wayLines({ dir: 0, bound: "northbound", volume: 2100, trucks: 0, capacity: 1800, average: 1950, days: 5, step: null }, true);
    expect(plain).toContain("2,100 cars today, 1,950 on average over the last 5 days");
  });
});
