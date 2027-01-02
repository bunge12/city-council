// #1136: the buses on screen keep clear of each other and of the cars, and
// spread out. A town of five lines that share stops, cross and turn round.

import { beforeAll, describe, expect, it } from "vitest";
import { bridgeDeckLevel, generateTerrain, type SimState } from "@city-council/sim";
import { BusSpacing, busesTouch, type RoadAhead } from "../src/cars/bus-spacing";
import { roadAhead } from "../src/cars/bus-road";
import { createBuses, fitRounds, type Bus, type BusesHost, type HopRun } from "../src/cars/buses";
import { freshJunctionFields, holdAtJunctions, junctionControl, keepGaps, type Car } from "../src/cars/traffic-cars";
import { BUSES } from "../src/render/config";
import { carPath, distanceAt, placeAt, secondsAt, type CarPath } from "../src/render/car-path";
import { junctionAt, roadHeightAlong, type RoadNet } from "../src/render/road-geometry";
import { NORTH_AMERICAN } from "../src/theme/north-american";
import { BUS_TOWN, busyTown } from "./bus-town";

const terrain = generateTerrain(2026);
const SIZE = { length: NORTH_AMERICAN.bus.length, width: NORTH_AMERICAN.bus.width };
const VIEW = { height: 200, x: BUS_TOWN.x[1], z: BUS_TOWN.z[1], preset: "high" as const, running: true, clock: 0 };

/** Drives `state`'s buses for `seconds` in steps of `frame`, `each` called with them after every one. */
function drive(state: SimState, seconds: number, frame: number, each: (list: readonly Bus[], t: number) => void, road?: BusesHost["road"]): void {
  const buses = createBuses({ state: () => state, terrain: () => terrain, stopAt: () => null, ...(road ? { road } : {}) }, SIZE.length, SIZE.width);
  for (let k = 0; k < 200 && (k < 2 || buses.report().waiting > 0); k++) buses.update(VIEW);
  for (let t = 0; t < seconds; t += frame) {
    buses.update({ ...VIEW, clock: frame });
    each(buses.buses(), t);
  }
}

/** The pairs of `list` that overlap by more than a hand's breadth. */
const overlapping = (list: readonly Bus[]): string[] =>
  list.flatMap((a, i) => list.slice(0, i).filter((b) => busesTouch(a, b, SIZE, -0.1)).map((b) => `${a.id} and ${b.id} at ${a.x.toFixed(0)}, ${a.z.toFixed(0)}`));

let town: SimState;
let packed: SimState;
beforeAll(() => {
  town = busyTown([4, 3], 2);
  packed = busyTown([20, 12], 10);
});

describe("buses of lines that share stops and cross", () => {
  it("never overlap, and none stands for good", () => {
    const still = new Map<number, number>();
    let most = 0;
    drive(town, 300, 0.1, (list, t) => {
      expect(list).toHaveLength(13);
      expect(overlapping(list), `at ${t.toFixed(1)} s`).toEqual([]);
      for (const b of list) {
        still.set(b.id, b.speed > 0.1 ? 0 : (still.get(b.id) ?? 0) + 0.1);
        most = Math.max(most, still.get(b.id) ?? 0);
      }
    });
    expect(most).toBeLessThan(40);
  });

  it("do not overlap in the longest frames either", () => {
    drive(town, 200, 0.25, (list, t) => expect(overlapping(list), `at ${t.toFixed(1)} s`).toEqual([]));
  });

  it("leave a stop well apart, not one behind the other", () => {
    const left = new Map<string, number[]>();
    let before = new Map<number, Bus>();
    drive(town, 400, 0.1, (list, t) => {
      for (const b of list) {
        const was = before.get(b.id);
        if (!was?.standing || b.standing) continue;
        const key = `${Math.round(was.x)},${Math.round(was.z)}`;
        left.set(key, [...(left.get(key) ?? []), t]);
      }
      before = new Map(list.map((b) => [b.id, { ...b }]));
    });
    const gaps = [...left.values()].filter((at) => at.length > 5).map((at) => at.slice(1).map((t, i) => t - (at[i] ?? 0)));
    expect(gaps.length).toBeGreaterThan(8);
    for (const g of gaps) {
      const mean = g.reduce((a, b) => a + b) / g.length;
      // On the timetable alone a quarter of them left within a third of the mean gap of the one before.
      expect(g.filter((v) => v < mean * 0.3)).toEqual([]);
    }
  });

  it("do not overlap where there are more than the streets hold: those with no room are not drawn", () => {
    const moved = new Set<number>();
    drive(packed, 150, 0.1, (list, t) => {
      expect(overlapping(list), `at ${t.toFixed(1)} s`).toEqual([]);
      expect(list.length).toBeGreaterThan(30);
      for (const b of list) if (b.speed > 0.5) moved.add(b.id);
    });
    expect(moved.size).toBeGreaterThan(30);
  });
});

describe("fitRounds", () => {
  const hop = (drive: number, dwell: number): HopRun => ({ start: 0, drive, total: drive + dwell, drawn: drive + dwell, to: 0, pieces: [], leave: null, enter: null, speeds: "" });
  const line = (buses: number) => ({ buses, hops: [hop(40, 10), hop(40, 10)], stops: ["a", "b"] });
  const at = (buses: number) => fitRounds([line(buses)]).rounds[0] ?? expect.fail("no round");

  it("leaves a round alone where its stops have time for each bus", () => {
    expect(at(4)).toEqual({ round: 100, hops: [{ ...hop(40, 10), start: 0 }, { ...hop(40, 10), start: 50 }] });
  });
  it("has the buses stand for less, in a round as long, where they come faster", () => {
    const { round, hops } = at(8);
    expect(round).toBe(100);
    expect((hops[0]?.total ?? 0) - (hops[0]?.drive ?? 0)).toBeCloseTo(100 / 8 - BUSES.clearSeconds, 9);
  });
  it("makes the round longer where even that is too little, counting every line that calls there", () => {
    const least = BUSES.leastDwell + BUSES.clearSeconds;
    expect(at(20).round).toBeCloseTo(20 * least, 9);
    const { rounds, every } = fitRounds([line(10), line(10)]);
    expect(rounds.map((r) => r.round)).toEqual([20 * least, 20 * least]);
    expect(every.get("a")).toBeCloseTo(least, 9);
  });
});

describe("a bus among the cars", () => {
  let net: RoadNet;
  let middle: number;
  /** West to east over the town's middle, and north to south. */
  let along: CarPath;
  let over: CarPath;
  const junction = (node: number) => junctionAt(net, node);
  beforeAll(() => {
    net = town.roads as unknown as RoadNet;
    const near = (x: number, z: number): number => Array.from(net.nodeX.keys()).find((n) => Math.hypot((net.nodeX[n] ?? 0) - x, (net.nodeZ[n] ?? 0) - z) < 1) ?? expect.fail("no node");
    middle = near(BUS_TOWN.x[1], BUS_TOWN.z[1]);
    const way = (from: number, to: number): CarPath => {
      const piece = (a: number, b: number) => {
        const seg = Array.from(net.segA.keys()).find((s) => (net.segA[s] === a && net.segB[s] === b) || (net.segA[s] === b && net.segB[s] === a)) ?? expect.fail("no road");
        const length = net.segLength[seg] ?? 0;
        return net.segA[seg] === a ? { seg, from: 0, to: length, speed: 15 } : { seg, from: length, to: 0, speed: 15 };
      };
      return carPath(net, [piece(from, middle), piece(middle, to)], (f) => roadHeightAlong(net, terrain, f, bridgeDeckLevel(terrain.waterLevel), undefined, junction), 0, { junction });
    };
    along = way(near(BUS_TOWN.x[0], BUS_TOWN.z[1]), near(BUS_TOWN.x[2], BUS_TOWN.z[1]));
    over = way(near(BUS_TOWN.x[1], BUS_TOWN.z[0]), near(BUS_TOWN.x[1], BUS_TOWN.z[2]));
  });

  const car = (path: CarPath, metres: number): Car => {
    const seconds = secondsAt(path, metres);
    return { id: 1, pop: 1, model: 0, seconds, rate: 1, leader: -1, waited: 0, ...freshJunctionFields(), at: placeAt(path, seconds, { x: 0, y: 0, z: 0, heading: 0, seg: -1 }), path } as unknown as Car;
  };
  /** Drives a bus along `path` from `metres` for `seconds`, and gives how far it got. */
  const bus = (path: CarPath, metres: number, seconds: number, road: () => RoadAhead, { spacing = new BusSpacing(SIZE), free = 15, onto = () => undefined }: { spacing?: BusSpacing; free?: number; onto?: (metres: number) => void } = {}): number => {
    expect(spacing.add(7, path, metres)).toBe(true);
    let at = metres;
    for (let t = 0; t < seconds; t += 0.1) {
      spacing.look(road());
      spacing.step([{ id: 7, path, metres: at, free, standing: false }], 0.1);
      at = Math.min(spacing.end(7), at + free * 0.1 * spacing.rate(7));
      onto(at);
    }
    return at;
  };
  const host = (cars: readonly Car[], light: "green" | "red" | null = null) => ({ cars: () => cars, light: () => light, control: () => null, crossings: () => [] });

  it("stops behind one that stands, and goes on once it is gone", () => {
    const standing = { ...car(along, 80), rate: 0 };
    const at = bus(along, 20, 20, () => roadAhead(host([standing]), SIZE));
    expect(at + SIZE.length / 2).toBeLessThan(80 - 2.3 - 1);
    expect(at).toBeGreaterThan(60);
    expect(bus(along, 20, 25, () => roadAhead(host([]), SIZE))).toBeGreaterThan(300);
  });

  it("is not slowed by a car that follows it", () => {
    const behind = { ...car(along, 5) };
    const follow = (metres: number): void => {
      behind.seconds = secondsAt(along, Math.max(0, metres - 32));
      placeAt(along, behind.seconds, behind.at);
    };
    follow(40);
    const at = bus(along, 40, 8, () => roadAhead(host([{ ...behind, path: { ...along, time: along.dist.map((d) => d / 28), duration: along.length / 28 } }]), SIZE), { free: 28, onto: follow });
    expect(at).toBeGreaterThan(250);
  });

  it("claims its turn at a junction the cars never leave free", () => {
    const x = over.crossings[0] ?? expect.fail("no junction");
    const spacing = new BusSpacing(SIZE);
    const crossing = { ...car(over, x.line), cleared: true };
    const before = bus(along, 180, 5, () => roadAhead(host([crossing]), SIZE), { spacing });
    expect(before + SIZE.length / 2).toBeLessThanOrEqual(along.crossings[0]?.line ?? 0);
    expect(spacing.junctions()).toEqual([]);
    for (let t = 0; t < 8; t += 0.1) spacing.step([{ id: 7, path: along, metres: before, free: 15, standing: false }], 0.1);
    expect(spacing.junctions().map((j) => j.crossing.node)).toEqual([middle]);
  });

  it("waits at the line for a red light, and for someone on the crossing", () => {
    const [x] = along.crossings;
    if (!x) throw new Error("no junction");
    const red = bus(along, 120, 20, () => roadAhead(host([], "red"), SIZE));
    expect(red + SIZE.length / 2).toBeLessThanOrEqual(x.line);
    expect(red + SIZE.length / 2).toBeGreaterThan(x.line - 3);
    const spot = placeAt(along, secondsAt(along, x.entry - 1), { x: 0, y: 0, z: 0, heading: 0, seg: -1 });
    const line = { ax: spot.x, az: spot.z - 8, bx: spot.x, bz: spot.z + 8, y: spot.y, length: 16, on: [{ q: 2, dir: 1 as const }], asking: false };
    const people = bus(along, 120, 20, () => roadAhead({ ...host([]), crossings: () => [line] }, SIZE));
    expect(people + SIZE.length / 2).toBeLessThanOrEqual(x.line);
  });

  it("holds the junction it drives over, and a car that would cross it waits at its line", () => {
    const control = junctionControl(net, middle, junctionAt(net, middle)?.segs ?? []);
    const spacing = new BusSpacing(SIZE);
    const at = bus(along, 120, 7, () => roadAhead(host([]), SIZE), { spacing });
    const x = along.crossings[0] ?? expect.fail("no junction");
    expect(at).toBeLessThan(x.exit);
    expect(spacing.junctions().map((j) => j.crossing.node)).toEqual([middle]);
    const c = car(over, (over.crossings[0]?.line ?? 0) - 25);
    const go = (held: ReturnType<BusSpacing["junctions"]>): number => {
      const one = { ...c, ...freshJunctionFields(), at: { ...c.at } };
      for (let t = 0; t < 4; t += 0.1) {
        keepGaps([one], 0.1, holdAtJunctions([one], 0.1, 1, () => control && { ...control, kind: "priority" }, held));
        one.seconds += 0.1 * one.rate;
      }
      return distanceAt(over, one.seconds);
    };
    expect(go(spacing.junctions())).toBeLessThan(over.crossings[0]?.line ?? 0);
    expect(go([])).toBeGreaterThan(over.crossings[0]?.line ?? 0);
  });
});
