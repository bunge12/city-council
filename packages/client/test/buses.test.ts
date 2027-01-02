// M6-14 (#1068): buses drawn on their lines. A small town's two lines, one
// out and back and one round a loop, on the paths an assignment landed.

import { beforeAll, describe, expect, it } from "vitest";
import { TRAFFIC_BALANCE, generateTerrain, linePathOf, lineRoundTrip, type SimState } from "@city-council/sim";
import { busAt, busForm, busId, createBuses, pickBus, ridersAboard, standsAt, type Buses, type BusesView } from "../src/cars/buses";
import { keepGaps, type Car } from "../src/cars/traffic-cars";
import { BUSES, BUS_COUNTS, BUS_STOPS, CARS } from "../src/render/config";
import { segPath, type RoadNet } from "../src/render/road-geometry";
import { busOffset, drivingOffsets, stripsOf } from "../src/render/road-strips";
import { NORTH_AMERICAN } from "../src/theme/north-american";
import { roadTypeOf } from "../src/render/road-geometry";
import { BUS_TOWN, busTown } from "./bus-town";

const terrain = generateTerrain(2026);
const LENGTH = NORTH_AMERICAN.bus.length;
const DWELL = TRAFFIC_BALANCE.modes.bus.dwellSeconds.value / CARS.carTimeScale;
const FRAME = 1 / 30;
const VIEW: BusesView = { height: 200, x: BUS_TOWN.x[1], z: BUS_TOWN.z[1], preset: "high", running: true, clock: 0 };

let town: SimState;
beforeAll(() => {
  town = busTown();
});

function start(state: SimState = town, view: Partial<BusesView> = {}): { buses: Buses; go: (seconds: number) => void } {
  const buses = createBuses({ state: () => state, terrain: () => terrain, stopAt: () => null }, LENGTH);
  const go = (seconds: number): void => buses.update({ ...VIEW, ...view, clock: seconds });
  // Paths are laid out within a few milliseconds of each frame.
  for (let k = 0; k < 200; k++) go(0);
  expect(buses.report().waiting).toBe(0);
  return { buses, go };
}
const at = (buses: Buses, line: number, index: number) => buses.bus(busId(line, index)) ?? expect.fail(`no bus ${index} on line ${line}`);

/** Follows one bus of `line` frame by frame for `seconds`. */
function follow(line: number, seconds: number, state: SimState = town) {
  const { buses, go } = start(state);
  const out = [];
  for (let t = 0; t < seconds; t += FRAME) {
    go(FRAME);
    out.push({ ...at(buses, line, 0) });
  }
  return out;
}

describe("busAt", () => {
  const hops = [
    { start: 0, total: 30 },
    { start: 30, total: 50 },
    { start: 80, total: 20 },
  ];
  it("spaces a line's buses evenly round its round, wrapping past the end", () => {
    const seconds = (p: { hop: number; seconds: number }) => (hops[p.hop]?.start ?? 0) + p.seconds;
    expect([0, 1, 2, 3].map((k) => seconds(busAt(hops, 100, 10, k, 4)))).toEqual([10, 85, 60, 35]);
    expect(busAt(hops, 100, 130, 0, 1)).toEqual({ hop: 1, seconds: 0 });
    expect(busAt(hops, 100, -5, 0, 1)).toEqual({ hop: 2, seconds: 15 });
  });
});

describe("the buses of a line", () => {
  it("draws as many as each line runs, each a share of the round behind the one before", () => {
    const { buses, go } = start();
    expect(buses.buses().filter((b) => b.line === 0)).toHaveLength(4);
    expect(buses.buses().filter((b) => b.line === 1)).toHaveLength(3);
    // Bus 1 gets to where bus 0 is now after a third of a round, and bus 2 after two: the gaps are even.
    const was = { ...at(buses, 1, 0) };
    const seen: number[] = [];
    const near = (index: number) => Math.hypot(at(buses, 1, index).x - was.x, at(buses, 1, index).z - was.z) < 0.4;
    let round = 0;
    for (let t = FRAME; t < 600 && round === 0; t += FRAME) {
      go(FRAME);
      for (const k of [1, 2]) if (seen[k] === undefined && near(k)) seen[k] = t;
      if (t > 20 && seen[2] !== undefined && near(0)) round = t;
    }
    expect(round).toBeGreaterThan(0);
    expect(Math.abs((seen[1] ?? 0) - round / 3)).toBeLessThan(1);
    expect(Math.abs((seen[2] ?? 0) - (2 * round) / 3)).toBeLessThan(1);
  });

  it("stands at each stop for the dwell, at the stop's sign", () => {
    const row = linePathOf(town, 1) ?? expect.fail("no path");
    const frames = follow(1, 400);
    const stands: { to: number; frames: number; x: number; z: number }[] = [];
    for (const [i, b] of frames.entries()) {
      if (!b.standing) continue;
      if (frames[i - 1]?.standing) (stands[stands.length - 1] as { frames: number }).frames++;
      else stands.push({ to: b.to, frames: 1, x: b.x, z: b.z });
    }
    // Whole stands only: the first and last may be cut by the run's ends.
    const whole = stands.slice(1, -1);
    expect(whole.length).toBeGreaterThan(4);
    for (const s of whole) {
      expect(Math.abs(s.frames * FRAME - DWELL)).toBeLessThan(0.1);
      const place = segPath(town.roads as unknown as RoadNet, row.placeSeg[s.to] ?? 0).point((row.placeAlong[s.to] ?? 0) / 8);
      expect(Math.hypot(place.x - s.x, place.z - s.z)).toBeLessThan(12);
    }
    // One after another in the list's order, round and round.
    for (let i = 1; i < whole.length; i++) expect((whole[i]?.to ?? 0) % 4).toBe(((whole[i - 1]?.to ?? 0) + 1) % 4);
  });

  it("goes one way round a loop and never turns back", () => {
    const frames = follow(1, 300);
    const [cx, cz] = [(BUS_TOWN.x[0] + BUS_TOWN.x[1]) / 2, (BUS_TOWN.z[0] + BUS_TOWN.z[1]) / 2];
    const ways = new Set<number>();
    for (const b of frames) if (!b.standing) ways.add(Math.sign((b.x - cx) * Math.sin(b.heading) - (b.z - cz) * Math.cos(b.heading)));
    expect([...ways]).toHaveLength(1);
  });

  it("moves without a jump, from hop to hop and where an out and back line turns round", () => {
    const frames = follow(0, 400);
    const hops = new Set(frames.map((b) => b.hop));
    expect(hops.size).toBe(6);
    let most = 0;
    for (let i = 1; i < frames.length; i++) {
      const [p, q] = [frames[i - 1], frames[i]] as [(typeof frames)[number], (typeof frames)[number]];
      most = Math.max(most, Math.hypot(q.x - p.x, q.z - p.z));
    }
    // A street's or an avenue's free flow at the cars' scale is under 32 m/s, a little over a metre a frame.
    expect(most).toBeLessThan(1.2);
  });

  it("stays where it is when a landing changes the times or a bus is added, and evens out again as it drives", () => {
    let state = town;
    const buses = createBuses({ state: () => state, terrain: () => terrain, stopAt: () => null }, LENGTH);
    const go = (clock: number) => buses.update({ ...VIEW, clock });
    for (let k = 0; k < 200; k++) go(0);
    for (let k = 0; k < 100; k++) go(FRAME);
    const places = () => [0, 1, 2, 3].map((k) => ({ ...at(buses, 0, k) }));
    const was = places();
    const time = town.traffic.time.map((t, i) => t * (i % 3 === 0 ? 1.4 : 1));
    state = { ...town, traffic: { ...town.traffic, time, periodFrom: town.traffic.periodFrom.map((v) => v + 1) }, lines: { ...town.lines, buses: town.lines.buses.map((n, line) => (line === 0 ? n + 1 : n)) } } as SimState;
    for (let k = 0; k < 50; k++) go(0);
    for (const [k, now] of places().entries()) {
      expect(now.hop).toBe(was[k]?.hop);
      expect(Math.hypot(now.x - (was[k]?.x ?? 0), now.z - (was[k]?.z ?? 0))).toBeLessThan(8);
    }
    // Later they are where the same line's would be with the bus from the start: evenly spaced.
    for (let k = 0; k < 6000; k++) go(0.1);
    const seen: number[] = [];
    const mark = { ...at(buses, 0, 0) };
    for (let t = 0; t < 900 && seen[0] === undefined; t += FRAME) {
      go(FRAME);
      for (const k of [1, 2, 3, 4, 0]) if (seen[k] === undefined && t > (k === 0 ? 30 : 0) && at(buses, 0, k).hop === mark.hop && Math.hypot(at(buses, 0, k).x - mark.x, at(buses, 0, k).z - mark.z) < 0.5) seen[k] = t;
    }
    const round = seen[0] ?? expect.fail("bus 0 never came round");
    for (const k of [1, 2, 3, 4]) expect(Math.abs((seen[k] ?? 0) - (k * round) / 5)).toBeLessThan(1);
  });

  it("draws them only before a road changed since the landing, in the order driven", () => {
    const row = linePathOf(town, 0) ?? expect.fail("no path");
    const cut = (row.hops[1]?.path[0] ?? 0) >> 1;
    const stamp = town.traffic.stamp.slice();
    stamp[cut] = town.tick;
    const state = { ...town, traffic: { ...town.traffic, stamp } } as SimState;
    // Hop 0 ends on that road, at the stop on it, so its last stretch goes too.
    const changedOnHop0 = row.hops[0]?.path.some((e) => e >> 1 === cut);
    expect(changedOnHop0).toBe(true);
    const { buses, go } = start(state);
    const hops = new Set<number>();
    for (let t = 0; t < 400; t += 0.2) {
      go(0.2);
      for (const b of buses.buses()) if (b.line === 0) {
        hops.add(b.hop);
        expect(b.seg).not.toBe(cut);
      }
    }
    expect([...hops]).toEqual([0]);
  });

  it("keeps every bus where it is, on its road, when a road is changed under the line or elsewhere", () => {
    let state = town;
    const buses = createBuses({ state: () => state, terrain: () => terrain, stopAt: () => null }, LENGTH);
    const go = (clock: number) => buses.update({ ...VIEW, clock });
    for (let k = 0; k < 200; k++) go(0);
    const row = linePathOf(town, 0) ?? expect.fail("no path");
    const cut = (row.hops[1]?.path[0] ?? 0) >> 1;
    const stamp = town.traffic.stamp.slice();
    stamp[cut] = town.tick;
    for (let t = 0; t < 200; t += 5) {
      for (let k = 0; k < 20; k++) go(0.25);
      const was = new Map(buses.buses().map((b) => [b.id, { ...b }]));
      // A road built somewhere else: nothing is left out while the paths are laid out again.
      buses.roadsChanged();
      go(0);
      expect(buses.buses().map((b) => b.id).sort()).toEqual([...was.keys()].sort());
      state = { ...town, traffic: { ...town.traffic, stamp } } as SimState;
      for (let k = 0; k < 50; k++) go(0);
      for (const b of buses.buses()) expect(Math.hypot(b.x - (was.get(b.id)?.x ?? Infinity), b.z - (was.get(b.id)?.z ?? 0))).toBeLessThan(3);
      state = town;
      for (let k = 0; k < 50; k++) go(0);
      for (const [id, w] of was) expect(Math.hypot((buses.bus(id)?.x ?? Infinity) - w.x, (buses.bus(id)?.z ?? 0) - w.z)).toBeLessThan(3);
    }
  });

  it("stands while the game is paused", () => {
    const { buses } = start();
    const was = buses.buses().map((b) => ({ ...b }));
    buses.update({ ...VIEW, clock: 1, running: false });
    expect(buses.buses()).toEqual(was);
  });

  it("draws them as high up as the cars, and up to the city band while the player looks at the lines", () => {
    expect([200, 600, CARS.highest - 1, CARS.highest, 2900, 3200].map((h) => busForm(h, false))).toEqual(["bus", "bus", "bus", "none", "none", "none"]);
    expect([200, 600, CARS.highest, 2900, 3200].map((h) => busForm(h, true))).toEqual(["bus", "bar", "bar", "bar", "none"]);
    const { buses } = start();
    const drawnAt = (height: number, linesShown: boolean) => {
      buses.update({ ...VIEW, height, linesShown });
      return buses.buses().length;
    };
    const all = buses.buses().length;
    expect(all).toBeGreaterThan(0);
    expect([drawnAt(CARS.highest - 1, false), drawnAt(CARS.highest, false), drawnAt(CARS.highest, true), drawnAt(3200, true)]).toEqual([all, 0, all, 0]);
  });

  it("draws the preset's cap at most, nearest first, and the bus kept past it", () => {
    const many = { ...town, lines: { ...town.lines, buses: town.lines.buses.map((n) => (n > 0 ? 40 : 0)) } } as SimState;
    const { buses, go } = start(many, { preset: "low" });
    expect(buses.buses()).toHaveLength(BUS_COUNTS.low.bus);
    const far = (b: { x: number; z: number }) => Math.hypot(b.x - VIEW.x, b.z - VIEW.z);
    const edge = Math.max(...buses.buses().map(far));
    const left = Array.from({ length: 40 }, (_, k) => busId(0, k)).find((id) => buses.bus(id) === null) ?? expect.fail("every bus is drawn");
    buses.keep(left);
    go(0);
    expect(buses.buses()).toHaveLength(BUS_COUNTS.low.bus);
    expect(far(buses.bus(left) ?? expect.fail("not kept"))).toBeGreaterThanOrEqual(edge);
  });
});

describe("where a bus drives and stands", () => {
  it("keeps to the bus lane where there is one, and to the lane by the kerb otherwise", () => {
    const net = town.roads as unknown as RoadNet;
    const types = new Map(Array.from(net.segFlags.keys()).filter((s) => (net.segFlags[s] ?? 0) !== 0).map((s) => [roadTypeOf(net, s).id, roadTypeOf(net, s)]));
    const [bus, street] = [types.get("avenueBus") ?? expect.fail("no bus avenue"), types.get("street") ?? expect.fail("no street")];
    for (const forward of [true, false]) {
      const lane = stripsOf(bus).find((s) => s.bus === (forward ? "forward" : "backward")) ?? expect.fail("no bus lane");
      expect(busOffset(bus, forward)).toBeCloseTo(Math.abs(lane.from + lane.to) / 2, 9);
      expect(busOffset(bus, forward)).toBeGreaterThan(Math.max(...drivingOffsets(bus, forward)));
      expect(busOffset(street, forward)).toBe(Math.max(...drivingOffsets(street, forward)));
    }
  });

  it("stands with its nose just past the sign, either way, and inside its road", () => {
    const nose = BUS_STOPS.shelter.long / 2 + BUS_STOPS.sign.ahead + BUSES.pastSign;
    expect(standsAt(100, true, 200, LENGTH) + LENGTH / 2).toBeCloseTo(100 + nose, 9);
    expect(standsAt(100, false, 200, LENGTH) - LENGTH / 2).toBeCloseTo(100 - nose, 9);
    expect(standsAt(0, true, 200, LENGTH)).toBe(BUSES.fromEnd);
    expect(standsAt(200, false, 200, LENGTH)).toBe(200 - BUSES.fromEnd);
  });

  it("is picked by a ray through it and not beside it", () => {
    const { buses } = start();
    const b = buses.buses()[0] ?? expect.fail("no bus");
    const down = (x: number, z: number) => ({ ox: x, oy: b.y + 100, oz: z, dx: 0, dy: -1, dz: 0 });
    expect(pickBus(down(b.x, b.z), [b], NORTH_AMERICAN.bus)?.bus).toBe(b);
    const nose = [b.x + Math.cos(b.heading) * 5.8, b.z + Math.sin(b.heading) * 5.8] as const;
    expect(pickBus(down(...nose), [b], NORTH_AMERICAN.bus)?.bus).toBe(b);
    expect(pickBus(down(b.x - Math.sin(b.heading) * 4, b.z + Math.cos(b.heading) * 4), [b], NORTH_AMERICAN.bus)).toBeNull();
  });
});

describe("cars behind a bus", () => {
  const n = 41;
  const dist = Float64Array.from({ length: n }, (_, i) => i * 5);
  const car = (id: number, metres: number): Car =>
    ({ id, pop: id, model: 0, seconds: metres / 10, rate: 1, leader: -1, waited: 0, crossing: 0, queued: -1, cleared: false, held: 0, stoppedAt: -1, at: { x: metres, y: 0, z: 0, heading: 0, seg: 0 }, path: { x: dist, y: new Float64Array(n), z: new Float64Array(n), dist, time: dist.map((d) => d / 10), seg: new Int32Array(n), length: 200, duration: 20, crossings: [] } }) as unknown as Car;

  it("stop behind one that stands, for as long as it does, and do not drive through each other", () => {
    const list = [car(1, 60), car(2, 45)];
    const bus = { x: 100, y: 0, z: 0, heading: 0, half: LENGTH / 2, speed: 0 };
    const run = (seconds: number, on: typeof bus | null) => {
      for (let t = 0; t < seconds; t += FRAME) {
        keepGaps(list, FRAME, undefined, on ? [on] : []);
        for (const c of list) {
          c.seconds += FRAME * c.rate;
          c.at.x = c.seconds * 10;
        }
      }
    };
    run(12, bus);
    const [first, second] = list as [Car, Car];
    expect(first.at.x + 2.3).toBeLessThan(100 - LENGTH / 2);
    expect(first.at.x).toBeGreaterThan(80);
    expect(second.at.x + 4.6).toBeLessThan(first.at.x);
    run(3, { ...bus, x: 180, speed: 10 });
    expect(first.at.x).toBeGreaterThan(95);
  });

  it("pay no heed to one coming the other way", () => {
    const list = [car(1, 60)];
    keepGaps(list, FRAME, undefined, [{ x: 75, y: 0, z: 0, heading: Math.PI, half: LENGTH / 2, speed: 0 }]);
    expect(list[0]?.rate).toBe(1);
  });
});

describe("ridersAboard", () => {
  it("shares a hop's riders in the period between the buses that pass in it", () => {
    const state = busTown();
    const line = 1;
    const hop = 2;
    const period = 1;
    expect(ridersAboard(state, line, hop, period)).toBe(0);
    const periods = Object.keys(TRAFFIC_BALANCE.periods.hours).length;
    state.linePaths.hopRiders[((state.linePaths.hopFirst[line] ?? 0) + hop) * periods + period] = 600_000;
    const passes = (3 * TRAFFIC_BALANCE.periods.hours.midday * 3600) / (lineRoundTrip(state, line, period) ?? 0);
    const aboard = ridersAboard(state, line, hop, period);
    expect(aboard).toBeCloseTo(600 / passes, 9);
    expect(ridersAboard(state, line, hop + 1, period)).toBe(0);
    // Twice the buses carry half as many each.
    state.lines.buses[line] = 6;
    expect(ridersAboard(state, line, hop, period)).toBeCloseTo(aboard / 2, 9);
  });
});

describe("the theme's bus", () => {
  it("is about 12 m long, faces outward and has a band to tint, and a plainer model for Low", () => {
    const look = NORTH_AMERICAN.bus;
    const full = look.model(false);
    const plain = look.model(true);
    for (const m of [full, plain]) {
      expect(m.positions).toHaveLength(m.surfaces.length * 3);
      expect(m.normals).toHaveLength(m.positions.length);
      expect(m.surfaces.filter((s) => s === "band").length).toBeGreaterThan(0);
      const xs = m.positions.filter((_, i) => i % 3 === 0);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(12);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(12.6);
      expect(Math.min(...m.positions.filter((_, i) => i % 3 === 1))).toBeGreaterThan(-0.01);
      for (let i = 0; i < m.normals.length; i += 3) expect(Math.hypot(m.normals[i] ?? 0, m.normals[i + 1] ?? 0, m.normals[i + 2] ?? 0)).toBeCloseTo(1, 5);
      // Each triangle winds the way its normal points.
      for (let i = 0; i < m.positions.length; i += 9) {
        const p = m.positions.slice(i, i + 9) as [number, number, number, number, number, number, number, number, number];
        const [ux, uy, uz, wx, wy, wz] = [p[3] - p[0], p[4] - p[1], p[5] - p[2], p[6] - p[0], p[7] - p[1], p[8] - p[2]];
        const along = (uy * wz - uz * wy) * (m.normals[i] ?? 0) + (uz * wx - ux * wz) * (m.normals[i + 1] ?? 0) + (ux * wy - uy * wx) * (m.normals[i + 2] ?? 0);
        expect(along).toBeGreaterThan(0);
      }
    }
    expect(plain.surfaces.length).toBeLessThan(full.surfaces.length / 2);
  });
});
