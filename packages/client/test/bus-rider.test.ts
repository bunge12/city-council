// M6-18 (#1072): someone on a trip by bus walks to the stop, waits for a
// drawn bus of their line, rides it to the stop they leave at and walks on,
// once with one line and once changing between two.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TRIP_HOME, TRIP_TO_WORK, buildingInfo, generateTerrain, type SimState, type Terrain, type ZoneWalks } from "@city-council/sim";
import { createBusRides, legsOf } from "../src/cars/bus-rides";
import { busId, createBuses, type Buses, type BusesView } from "../src/cars/buses";
import { createStopSpots } from "../src/cars/stop-spots";
import { WALK_FROM_STOP, WALK_TO_STOP, createWalkers, type Walker, type Walkers, type WalkersView } from "../src/cars/walkers";
import { placeStopPieces } from "../src/render/bus-stops";
import { BUS_COUNTS, WALKERS } from "../src/render/config";
import { segPath, type RoadNet } from "../src/render/road-geometry";
import { NORTH_AMERICAN } from "../src/theme/north-american";
import { progressLabel, riderGoingLabel } from "../src/ui/CarPanel";
import { RIDER_TOWN, riderTown } from "./rider-town";

const FRAME = 0.1;
let town: SimState;
let terrain: Terrain;
let stops: { home: number; change: number; cross: number; work: number };
let home: number;
let office: number;
beforeAll(() => {
  const made = riderTown();
  town = made.state;
  ({ stops, home, office } = made);
  terrain = generateTerrain(town.seed);
});

beforeEach(() => {
  const config = WALKERS as { spawnBudgetMs: number };
  const was = config.spawnBudgetMs;
  config.spawnBudgetMs = Infinity;
  return () => void (config.spawnBudgetMs = was);
});

/** People on one trip by bus, as the sim answers. */
function trip(kind: number, board: number, leave: number): ZoneWalks {
  const one = (v: number) => Int32Array.of(v);
  return { ok: true, people: 400, each: 400, pop: one(0), trip: Uint8Array.of(kind), size: Uint8Array.of(80), home: one(home), place: one(office), board: one(board), leave: one(leave) };
}

/** The town with line 0's buses sold. */
function withoutBuses(): SimState {
  const buses = town.lines.buses.slice();
  buses[0] = 0;
  return { ...town, lines: { ...town.lines, buses } };
}

interface Scene {
  walkers: Walkers;
  buses: Buses;
  state: { now: SimState };
  /** Runs both for `seconds`, calling `each` after every frame, until it says so. */
  run(seconds: number, each?: () => unknown): void;
  one(): Walker;
}

/** The town's buses and one trip's people, the first who walks to the stop followed. */
async function scene(answer: ZoneWalks, preset: BusesView["preset"] = "high", at = RIDER_TOWN.home): Promise<Scene> {
  const state = { now: town };
  const spots = createStopSpots(() => state.now as never, (id) => placeStopPieces(state.now.roads as RoadNet, terrain, state.now.stops.seg[id] ?? -1, state.now.stops.along[id] ?? 0));
  const buses = createBuses({ state: () => state.now, terrain: () => terrain, stopAt: (id) => { const s = spots.stop(id); return s && { seg: s.seg, t: s.along }; } }, NORTH_AMERICAN.bus.length);
  const walkers = createWalkers({
    state: () => state.now as never,
    terrain: () => terrain,
    building: (id) => buildingInfo(state.now, id),
    zoneWalks: () => Promise.resolve({ tick: state.now.tick, result: answer }),
    ...spots,
    buses: () => buses.ways(),
    transit: { rides: createBusRides(() => state.now), buses: () => buses.buses(), bus: (id) => buses.bus(id), runs: (id) => buses.runs(id), next: (line, hop) => buses.next(line, hop) },
  });
  const view: WalkersView = { height: 150, ...at, pose: "a", preset: "high", running: true, clock: 0, frozen: false };
  const frame = (clock: number): void => {
    buses.keep(walkers.busWanted());
    buses.update({ height: 150, ...at, preset, running: true, clock });
    walkers.update(FRAME, { ...view, clock });
  };
  for (let k = 0; k < 400 && !walkers.report().filled; k++) {
    frame(0);
    if (walkers.report().asking) await new Promise((done) => setTimeout(done, 0));
  }
  const first = walkers.walkers().find((w) => w.part === WALK_TO_STOP);
  if (!first) throw new Error("no one walks to the stop");
  walkers.follow(first.id);
  return {
    walkers,
    buses,
    state,
    run(seconds, each) {
      for (let t = 0; t < seconds; t += FRAME) {
        frame(FRAME);
        if (each?.() === true) return;
      }
    },
    one: () => walkers.walker(first.id) ?? expect.fail("the rider is gone"),
  };
}

/** Each stretch of the followed rider's trip, in order, and the stop it ends or is spent at. */
function journey(s: Scene, seconds = 2500) {
  const out: { stage: string; leg: number; line: number; stop: number }[] = [];
  let arrived: Walker | null = null;
  s.run(seconds, () => {
    arrived = s.walkers.takeArrived();
    if (arrived) return true;
    const w = s.one();
    const last = out[out.length - 1];
    if (!last || last.stage !== w.stage || last.leg !== w.leg) out.push({ stage: w.stage, leg: w.leg, line: w.rides[0]?.line ?? -1, stop: w.stage === "ride" ? (w.rides[0]?.leave ?? -1) : w.stop });
    return false;
  });
  return { stages: out, arrived: arrived as Walker | null };
}

const nearStop = (at: { x: number; z: number }, stop: number): number => Math.hypot(at.x - (town.stops.x[stop] ?? 0), at.z - (town.stops.z[stop] ?? 0));

describe("a trip by bus", () => {
  it("has three legs on one line, and the rider gets off at the stop the sim says", async () => {
    const s = await scene(trip(TRIP_TO_WORK, stops.home, stops.change));
    expect(s.one().legs).toBe(3);
    let left = false;
    let was = "walk";
    s.run(900, () => {
      const w = s.one();
      // Hidden while aboard, and where the bus is.
      if (w.stage === "ride") {
        const bus = s.buses.bus(w.bus);
        expect([w.at.x, w.at.z]).toEqual([bus?.x, bus?.z]);
        // The first frame after they board is the next one drawn without them.
        const drawn = s.walkers.draws().some((d) => d.x === w.at.x && d.z === w.at.z);
        expect(drawn).toBe(false);
      }
      left = was === "ride" && w.stage === "walk";
      was = w.stage;
      return left;
    });
    expect(left).toBe(true);
    expect(s.one().part).toBe(WALK_FROM_STOP);
    expect(nearStop(s.one().at, stops.change)).toBeLessThan(25);
    expect(journey(s).arrived?.id).toBeDefined();
  });

  it("walks between two lines' stops to change, rides each, and arrives at the door", async () => {
    const s = await scene(trip(TRIP_TO_WORK, stops.home, stops.work));
    const { stages, arrived } = journey(s);
    expect(stages).toEqual([
      { stage: "walk", leg: 1, line: 0, stop: stops.home },
      { stage: "wait", leg: 2, line: 0, stop: stops.home },
      { stage: "ride", leg: 2, line: 0, stop: stops.change },
      { stage: "walk", leg: 3, line: 1, stop: stops.cross },
      { stage: "wait", leg: 4, line: 1, stop: stops.cross },
      { stage: "ride", leg: 4, line: 1, stop: stops.work },
      { stage: "walk", leg: 5, line: -1, stop: stops.work },
    ]);
    const corners = buildingInfo(town, office)?.corners ?? [];
    const near = Math.min(...Array.from({ length: corners.length / 2 }, (_, k) => Math.hypot((corners[2 * k] ?? 0) - (arrived?.at.x ?? 0), (corners[2 * k + 1] ?? 0) - (arrived?.at.z ?? 0))));
    expect(near).toBeLessThan(25);
    expect(arrived?.legs).toBe(5);
  });

  it("stands still at the stop facing the road, on the side its bus calls at, and boards a bus standing there", async () => {
    const s = await scene(trip(TRIP_TO_WORK, stops.home, stops.change));
    s.run(600, () => s.one().stage === "wait");
    const w = s.one();
    const spot = { ...w.at };
    const net = town.roads as RoadNet;
    const f = segPath(net, w.at.seg);
    const middle = f.frame((town.stops.along[stops.home] ?? 0) / 8);
    // Ahead of them is the road.
    const ahead = { x: spot.x + Math.cos(spot.heading), z: spot.z + Math.sin(spot.heading) };
    const off = (p: { x: number; z: number }) => (p.x - middle.x) * middle.nx + (p.z - middle.z) * middle.nz;
    expect(Math.abs(off(spot)) - Math.abs(off(ahead))).toBeCloseTo(1, 1);
    s.run(900, () => {
      const now = s.one();
      if (now.stage !== "wait") return true;
      expect([now.at.x, now.at.z, now.stands]).toEqual([spot.x, spot.z, true]);
      return false;
    });
    const bus = s.buses.bus(s.one().bus) ?? expect.fail("they board no bus");
    expect([bus.line, bus.standing]).toEqual([0, true]);
    // The bus stands at their side of the road, a few metres off.
    expect(Math.sign(off(bus))).toBe(Math.sign(off(spot)));
    expect(Math.hypot(bus.x - spot.x, bus.z - spot.z)).toBeLessThan(14);
  });

  it("is ridden on a bus that is drawn past the preset's cap", async () => {
    const config = BUS_COUNTS.low as { street: number };
    const was = config.street;
    config.street = 0;
    try {
      const s = await scene(trip(TRIP_TO_WORK, stops.home, stops.change), "low");
      s.run(1500, () => s.one().stage === "ride");
      expect(s.buses.buses().map((b) => b.id)).toEqual([s.one().bus]);
    } finally {
      config.street = was;
    }
  });

  it("is not drawn past the stop for those no one follows: they go with their bus", async () => {
    const s = await scene(trip(TRIP_TO_WORK, stops.home, stops.change));
    s.walkers.follow(null);
    let waited = 0;
    s.run(900, () => {
      for (const w of s.walkers.walkers()) {
        expect(w.stage).not.toBe("ride");
        if (w.stage === "wait") waited++;
      }
      return false;
    });
    expect(waited).toBeGreaterThan(0);
    expect(s.walkers.takeArrived()).toBeNull();
  });

  it("keeps its buses when something changes elsewhere while the rider is aboard", async () => {
    const s = await scene(trip(TRIP_TO_WORK, stops.home, stops.work));
    s.run(1500, () => s.one().stage === "ride");
    s.run(2);
    // As a landing does.
    s.state.now = { ...town, lineCrowds: { ...town.lineCrowds } };
    s.run(1);
    expect(s.one().rides.map((r) => [r.line, r.board, r.leave])).toEqual([
      [0, stops.home, stops.change],
      [1, stops.cross, stops.work],
    ]);
    expect(s.one().legs).toBe(5);
    expect(journey(s).stages.map((p) => `${p.stage} ${p.leg}`)).toEqual(["ride 2", "walk 3", "wait 4", "ride 4", "walk 5"]);
  });

  it("sends no one else to the stop once the line has no buses", async () => {
    const s = await scene(trip(TRIP_TO_WORK, stops.home, stops.change));
    const first = new Set(s.walkers.walkers().map((w) => w.id));
    s.state.now = withoutBuses();
    s.run(900, () => {
      for (const w of s.walkers.walkers()) expect([first.has(w.id), w.stage]).toEqual([true, "walk"]);
    });
    expect(s.walkers.walkers()).toEqual([]);
  });

  it("ends, and is not said to have arrived, when its line goes or its bus is sold", async () => {
    for (const stage of ["walk", "wait", "ride"]) {
      const s = await scene(trip(TRIP_TO_WORK, stops.home, stops.change));
      s.run(1500, () => s.one().stage === stage);
      const { id } = s.one();
      s.state.now = withoutBuses();
      // One still walking goes as far as the stop.
      s.run(stage === "walk" ? 600 : 1, () => s.walkers.walker(id) === null);
      expect([s.walkers.walker(id), s.walkers.takeArrived(), s.walkers.followed()]).toEqual([null, null, null]);
    }
  });
});

describe("the buses a rider takes", () => {
  it("run the way they are going, from the side each calls at", () => {
    const rides = createBusRides(() => town);
    const out = rides.between(stops.home, stops.work);
    expect(out.map((r) => [r.line, r.board, r.leave])).toEqual([
      [0, stops.home, stops.change],
      [1, stops.cross, stops.work],
    ]);
    expect(legsOf(out)).toBe(5);
    const back = rides.between(stops.work, stops.home);
    expect(back.map((r) => r.line)).toEqual([1, 0]);
    expect(rides.hopTo(0, 0, stops.change)).toBeGreaterThanOrEqual(0);
    expect(rides.hopTo(0, 0, stops.work)).toBe(-1);
  });

  it("are known to the buses by who gets to the stop first", () => {
    const buses = createBuses({ state: () => town, terrain: () => terrain, stopAt: () => null }, NORTH_AMERICAN.bus.length);
    const go = (clock: number) => buses.update({ height: 150, x: RIDER_TOWN.x[1], z: RIDER_TOWN.z, preset: "high", running: true, clock });
    for (let k = 0; k < 100; k++) go(0);
    const next = buses.next(0, 0);
    expect(next).not.toBeNull();
    let first = -1;
    for (let t = 0; t < 900 && first < 0; t += FRAME) {
      go(FRAME);
      first = buses.buses().find((b) => b.line === 0 && b.hop === 0 && b.standing)?.id ?? -1;
    }
    expect(first).toBe(next);
    expect([buses.runs(busId(0, 0)), buses.runs(busId(0, 99)), buses.runs(busId(9, 0))]).toEqual([true, false, false]);
    expect(buses.next(0, 99)).toBeNull();
  });
});

describe("the rider's card", () => {
  it("says what they are doing, by the line's name", () => {
    const line = { name: "Line 1", colour: 0 };
    expect(riderGoingLabel(TRIP_TO_WORK, { stage: "walk", leg: 1, legs: 3, line })).toBe("Walking to the stop for Line 1, on the way to work");
    expect(riderGoingLabel(TRIP_TO_WORK, { stage: "wait", leg: 2, legs: 3, line })).toBe("Waiting for Line 1, on the way to work");
    expect(riderGoingLabel(TRIP_HOME, { stage: "ride", leg: 2, legs: 3, line })).toBe("Riding Line 1, on the way home from work");
    expect(riderGoingLabel(TRIP_HOME, { stage: "walk", leg: 3, legs: 3, line: null })).toBe("Walking from the bus stop, on the way home from work");
    expect(progressLabel({ done: 50, length: 200, rider: "toStop" }, false)).toBe("25% of the way to the stop, 150 m to go");
    expect(progressLabel({ done: 0, length: 1, rider: "wait" }, false)).toBe("Waiting at the stop");
    expect(progressLabel({ done: 1, length: 3, rider: "ride" }, false)).toBe("Gets off in 2 stops");
    expect(progressLabel({ done: 2, length: 3, rider: "ride" }, false)).toBe("Gets off at the next stop");
  });
});
