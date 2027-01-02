// The people on the sidewalks (M6-15, #1069): how many the client draws of
// those the sim says walk, where they come in, and who they are.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TRAFFIC_BALANCE, TRIP_HOME, TRIP_TO_WORK, buildingInfo, generateTerrain, trafficZoneAt, zoneWalks, type SimState, type Terrain } from "@city-council/sim";
import { WALKER_IDS, WALK_ALL, WALK_FROM_STOP, WALK_TO_STOP, createWalkers, walkEnds, walksOf, zonesNear, type Walkers, type WalkersHost, type WalkersView } from "../src/cars/walkers";
import { WALKING_SPEED } from "../src/cars/walk-path";
import { createStopSpots } from "../src/cars/stop-spots";
import { placeStopPieces } from "../src/render/bus-stops";
import { WALKERS, WALKER_COUNTS } from "../src/render/config";
import type { RoadNet } from "../src/render/road-geometry";
import { pickOf, walkerGeometry } from "../src/render/walker-meshes";
import { walkGoingLabel, walkTimeLabel } from "../src/ui/CarPanel";
import { HOUSE_STREET, SHOP_STREET, walkersTown } from "./walkers-town";

let town: SimState;
let terrain: Terrain;
beforeAll(() => {
  town = walkersTown();
  terrain = generateTerrain(town.seed);
});

/** Every answer as given, the asks counted. */
function host(state: SimState = town, change: (walks: ReturnType<typeof zoneWalks>) => ReturnType<typeof zoneWalks> = (w) => w): WalkersHost & { asked: number } {
  const h = {
    asked: 0,
    state: () => state as never,
    terrain: () => terrain,
    building: (id: number) => buildingInfo(state, id),
    zoneWalks: (zones: readonly number[], period: number, count: number) => {
      h.asked++;
      return Promise.resolve({ tick: state.tick, result: change(zoneWalks(state, zones, period, count)) });
    },
    ...createStopSpots(() => state as never, (id) => placeStopPieces(state.roads as RoadNet, terrain, state.stops.seg[id] ?? -1, state.stops.along[id] ?? 0)),
  };
  return h;
}

const MIDDLE: WalkersView = { height: 150, x: SHOP_STREET.x, z: (SHOP_STREET.z + HOUSE_STREET.z) / 2, pose: "a", preset: "high", running: true, clock: 0, frozen: false };

/** Runs `w` on `view` until it has its people. */
async function fill(w: Walkers, view: WalkersView): Promise<void> {
  for (let k = 0; k < 2000 && !w.report().filled; k++) {
    w.update(0.1, view);
    if (w.report().asking) await new Promise((done) => setTimeout(done, 0));
  }
  expect(w.report().filled).toBe(true);
}

// Finding their ways is held to a few milliseconds of a frame, which would make the runner's speed show here.
beforeEach(() => {
  const config = WALKERS as { spawnBudgetMs: number };
  const was = config.spawnBudgetMs;
  config.spawnBudgetMs = Infinity;
  return () => void (config.spawnBudgetMs = was);
});

describe("the people drawn", () => {
  it("are the preset's share of those out walking at once on the zones' trips", async () => {
    const w = createWalkers(host());
    await fill(w, MIDDLE);
    const high = w.walkers().length;
    // Out at once: the trips' people, each for as long as their walk takes, over the period.
    const answer = zoneWalks(town, zonesNear(MIDDLE.x, MIDDLE.z, WALKERS.viewRadius), 0, WALKERS.picks);
    if (!answer.ok) throw new Error(answer.reason);
    const seconds = w.walkers().reduce((sum, p) => sum + p.path.length / WALKING_SPEED, 0) / high;
    const out = (answer.people * seconds) / (TRAFFIC_BALANCE.periods.hours.morningPeak * 3600);
    // Every walk here is nearly all in view, so about that many times the share are drawn.
    expect(high).toBeGreaterThan(0.5 * out * WALKER_COUNTS.high.share);
    expect(high).toBeLessThan(1.6 * out * WALKER_COUNTS.high.share);
    // At Balanced half as many.
    const b = createWalkers(host());
    await fill(b, { ...MIDDLE, preset: "balanced" });
    expect(b.walkers().length / high).toBeGreaterThan(0.3);
    expect(b.walkers().length / high).toBeLessThan(0.75);
  });

  it("are never more than the people on the trips", async () => {
    // Two people in all on them, walking for days.
    const config = WALKER_COUNTS.high as { share: number };
    const was = config.share;
    config.share = 1e6;
    try {
      const w = createWalkers(host(town, (r) => (r.ok ? { ...r, people: 2, each: 2 / r.pop.length } : r)));
      await fill(w, MIDDLE);
      // One by bus walks at both ends.
      expect(w.walkers().length).toBeLessThanOrEqual(4);
    } finally {
      config.share = was;
    }
  });

  it("double when the zones' trips do", async () => {
    const counts: number[] = [];
    for (const times of [1, 2]) {
      const w = createWalkers(host(town, (r) => (r.ok ? { ...r, people: r.people * times, each: r.each * times } : r)));
      await fill(w, MIDDLE);
      counts.push(w.walkers().length);
    }
    expect((counts[1] ?? 0) / (counts[0] ?? 1)).toBeGreaterThan(1.6);
    expect((counts[1] ?? 0) / (counts[0] ?? 1)).toBeLessThan(2.4);
  });

  it("are more on the shops' street than on a quiet one, never more than a few of one pop, and in view", async () => {
    const w = createWalkers(host());
    await fill(w, MIDDLE);
    let shops = 0;
    let houses = 0;
    for (let k = 0; k < 10; k++) {
      for (const p of w.walkers()) {
        if (Math.abs(p.at.z - SHOP_STREET.z) < 12) shops++;
        if (Math.abs(p.at.z - HOUSE_STREET.z) < 12) houses++;
        expect(Math.hypot(p.at.x - MIDDLE.x, p.at.z - MIDDLE.z)).toBeLessThanOrEqual(WALKERS.viewRadius + WALKERS.leaveMargin);
      }
      const byPop = new Map<number, number>();
      for (const p of w.walkers()) byPop.set(p.pop, (byPop.get(p.pop) ?? 0) + 1);
      expect(Math.max(...byPop.values())).toBeLessThanOrEqual(WALKERS.mostPerPop);
      for (let t = 0; t < 100; t++) w.update(0.2, { ...MIDDLE, clock: 0.2 });
    }
    expect(shops).toBeGreaterThan(1.5 * houses);
  });

  it("are none at Low, above the street band, or before a landing", async () => {
    for (const view of [{ ...MIDDLE, preset: "low" as const }, { ...MIDDLE, height: 900 }]) {
      const h = host();
      const w = createWalkers(h);
      for (let k = 0; k < 30; k++) w.update(0.1, view);
      expect([h.asked, w.walkers().length]).toEqual([0, 0]);
    }
    const h = host({ ...town, traffic: { ...town.traffic, periodFrom: town.traffic.periodFrom.map(() => -1) as never } });
    const w = createWalkers(h);
    for (let k = 0; k < 30; k++) w.update(0.1, MIDDLE);
    expect(h.asked).toBe(0);
  });

  it("go when the camera climbs, and stop while the game is paused", async () => {
    const w = createWalkers(host());
    await fill(w, MIDDLE);
    const before = w.walkers().map((p) => [p.id, p.at.x, p.at.z]);
    for (let k = 0; k < 20; k++) w.update(0.1, { ...MIDDLE, clock: 0.1, running: false });
    expect(w.walkers().map((p) => [p.id, p.at.x, p.at.z])).toEqual(before);
    w.update(0.1, { ...MIDDLE, height: 900 });
    expect(w.walkers()).toEqual([]);
  });

  it("are replaced as they arrive, each coming in from a door in view", async () => {
    const w = createWalkers(host());
    await fill(w, MIDDLE);
    const { target } = w.report();
    const first = new Set(w.walkers().map((p) => p.id));
    for (let t = 0; t < 4000; t++) {
      const seen = new Set(w.walkers().map((p) => p.id));
      w.update(0.2, { ...MIDDLE, clock: 0.2 });
      for (const p of w.walkers()) {
        if (seen.has(p.id)) continue;
        // From its start, or at the view's edge.
        const inside = Math.hypot(p.at.x - MIDDLE.x, p.at.z - MIDDLE.z);
        expect(p.seconds < 1 || inside > WALKERS.viewRadius - 10).toBe(true);
      }
    }
    expect(w.walkers().some((p) => first.has(p.id))).toBe(false);
    expect(w.walkers().length).toBeGreaterThan(0.8 * target);
    expect(w.walkers().length).toBeLessThanOrEqual(target);
  });

  it("stay when the camera moves on a little, and only the new ground fills", async () => {
    const w = createWalkers(host());
    await fill(w, { ...MIDDLE, frozen: true });
    const first = new Map(w.walkers().map((p) => [p.id, { ...p.at }]));
    const moved = { ...MIDDLE, x: MIDDLE.x + 120, pose: "b", frozen: true };
    w.update(0.1, moved);
    // Not the new view's people yet.
    expect(w.report().filled).toBe(false);
    await fill(w, moved);
    const now = new Set(w.walkers().map((p) => p.id));
    const still = [...first].filter(([, at]) => Math.hypot(at.x - moved.x, at.z - moved.z) <= WALKERS.viewRadius);
    expect(still.length).toBeGreaterThan(5);
    for (const [id] of still) expect(now.has(id)).toBe(true);
    for (const p of w.walkers()) if (!first.has(p.id)) expect(Math.hypot(p.at.x - MIDDLE.x, p.at.z - MIDDLE.z)).toBeGreaterThan(WALKERS.viewRadius);
  });

  it("fill whole after a road edit cuts a fill short, even while paused", async () => {
    const whole = createWalkers(host());
    const paused = { ...MIDDLE, running: false };
    await fill(whole, paused);
    // One person a frame, so the edit lands part way.
    (WALKERS as { spawnBudgetMs: number }).spawnBudgetMs = 0;
    const w = createWalkers(host());
    for (let k = 0; k < 200 && w.walkers().length < 3; k++) {
      w.update(0.1, paused);
      if (w.report().asking) await new Promise((done) => setTimeout(done, 0));
    }
    expect(w.report().filled).toBe(false);
    w.roadsChanged();
    expect(w.report().filled).toBe(false);
    await fill(w, paused);
    expect(w.walkers().length).toBeGreaterThan(0.5 * whole.walkers().length);
  });

  it("are no more than a few big pops may show, asked again or not", async () => {
    const h = host(town, (r) => (r.ok ? { ...r, pop: r.pop.map((p) => p % 3) as never } : r));
    const w = createWalkers(h);
    await fill(w, MIDDLE);
    w.roadsChanged();
    for (let k = 0; k < 400; k++) {
      w.update(0.1, MIDDLE);
      if (w.report().asking) await new Promise((done) => setTimeout(done, 0));
    }
    expect(h.asked).toBe(2);
    expect(w.report().target).toBeLessThanOrEqual(3 * WALKERS.mostPerPop);
  });

  it("no longer set out from or for a building once it is gone", async () => {
    const h = host();
    const w = createWalkers(h);
    await fill(w, MIDDLE);
    h.building = () => null;
    const first = new Set(w.walkers().map((p) => p.id));
    for (let t = 0; t < 100; t++) w.update(0.2, { ...MIDDLE, clock: 0.2 });
    expect(w.walkers().every((p) => first.has(p.id))).toBe(true);
  });

  it("keep the one followed until it arrives, then say so", async () => {
    const w = createWalkers(host());
    await fill(w, MIDDLE);
    const one = w.walkers().find((p) => p.path.duration - p.seconds > 100);
    if (!one) throw new Error("no one has far to go");
    expect(one.id).toBeGreaterThanOrEqual(WALKER_IDS);
    w.follow(one.id);
    // The camera is elsewhere and high up.
    const away = { ...MIDDLE, x: 9000, height: 2000, clock: 0.2 };
    w.update(0.2, away);
    expect(w.walkers().map((p) => p.id)).toEqual([one.id]);
    for (let t = 0; t < 6000 && w.followed() !== null; t++) w.update(0.2, away);
    expect(w.takeArrived()?.id).toBe(one.id);
    expect(w.walkers()).toEqual([]);
  });
});

describe("the walks of the sim's answer", () => {
  it("run between buildings, and to and from the stops of a trip by bus", async () => {
    const answer = zoneWalks(town, [trafficZoneAt(SHOP_STREET.x, SHOP_STREET.z)], 0, 400);
    if (!answer.ok) throw new Error(answer.reason);
    const walks = walksOf(answer);
    const byBus = Array.from(answer.board).filter((s) => s >= 0).length;
    expect(byBus).toBeGreaterThan(0);
    expect(walks).toHaveLength(answer.pop.length + byBus);
    expect(walkEnds({ trip: TRIP_TO_WORK, home: 1, place: 2, part: WALK_ALL })).toEqual({ from: 1, to: 2 });
    expect(walkEnds({ trip: TRIP_HOME, home: 1, place: 2, part: WALK_TO_STOP })).toEqual({ from: 2, to: -1 });
    expect(walkEnds({ trip: TRIP_TO_WORK, home: 1, place: 2, part: WALK_FROM_STOP })).toEqual({ from: -1, to: 2 });
  });

  it("put riders on foot between their building and the stop's shelter or sign", async () => {
    // Only the trips by bus.
    const w = createWalkers(
      host(town, (r) => {
        if (!r.ok) return r;
        const keep = Array.from(r.pop.keys()).filter((k) => (r.board[k] ?? -1) >= 0);
        const of = <T extends { [k: number]: number }>(a: T, make: (list: number[]) => T): T => make(keep.map((k) => a[k] ?? 0));
        const ints = (a: Int32Array) => of(a, (l) => Int32Array.from(l));
        const bytes = (a: Uint8Array) => of(a, (l) => Uint8Array.from(l));
        return { ...r, each: r.each * 8, pop: ints(r.pop), home: ints(r.home), place: ints(r.place), board: ints(r.board), leave: ints(r.leave), trip: bytes(r.trip), size: bytes(r.size) };
      }) as WalkersHost,
    );
    await fill(w, MIDDLE);
    expect(w.walkers().length).toBeGreaterThan(3);
    for (const p of w.walkers()) {
      expect(p.part).not.toBe(WALK_ALL);
      const place = placeStopPieces(town.roads as RoadNet, terrain, town.stops.seg[p.stop] ?? -1, town.stops.along[p.stop] ?? 0);
      const end = p.part === WALK_TO_STOP ? p.path.x.length - 1 : 0;
      const near = Math.min(...(place?.pieces ?? []).map((q) => Math.hypot(q.x - (p.path.x[end] ?? 0), q.z - (p.path.z[end] ?? 0))));
      expect(near).toBeLessThan(5);
    }
  });

  it("ask about the zones round the point looked at, nearest first", () => {
    const zones = zonesNear(5420, 1540, 350);
    expect(zones[0]).toBe(trafficZoneAt(5420, 1540));
    expect(new Set(zones).size).toBe(zones.length);
    expect(zones).toContain(trafficZoneAt(5420, 1200));
    expect(zones).not.toContain(trafficZoneAt(5420, 2100));
    expect(zonesNear(0, 0, 350).length).toBeGreaterThan(0);
  });
});

describe("a figure", () => {
  it("stands on the ground in both poses, as tall as the config says, and takes few triangles", () => {
    for (const pose of [0, 1]) {
      const g = walkerGeometry(pose);
      g.computeBoundingBox();
      expect(g.boundingBox?.min.y).toBeCloseTo(0, 6);
      expect(g.boundingBox?.max.y).toBeCloseTo(WALKERS.height, 6);
      expect(g.getAttribute("position").count / 3).toBeLessThanOrEqual(140);
    }
  });

  it("is dressed by its number, every colour of a list in use", () => {
    const list = [1, 2, 3, 4, 5];
    const picks = Array.from({ length: 500 }, (_, k) => pickOf(list, k * 7919, 0));
    for (const c of list) expect(picks.filter((p) => p === c).length).toBeGreaterThan(50);
  });

  it("says on its card where it is going and how long the walk takes", () => {
    expect(walkGoingLabel(TRIP_TO_WORK, "all")).toBe("Walking to work");
    expect(walkGoingLabel(TRIP_HOME, "toStop")).toBe("Walking to the bus stop, on the way home from work");
    expect([0.2, 1.2, 7.4].map(walkTimeLabel)).toEqual(["Under a minute", "About 1 minute", "About 7 minutes"]);
  });
});
