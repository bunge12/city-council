// #621: the routes through a road, drawn on the map when its traffic panel
// opens. Which pairs the map draws, the line along a route's roads, the
// ribbons laid to the right of the way each is driven, and, on the traffic
// town, that every route the copy draws for the sim's answer crosses the
// road the way the answer says.
import { describe, expect, it } from "vitest";
import { AssignedRoutes, BACKWARD, FORWARD, OUTSIDE_DESTINATION, createState, segmentTrips, step, submit, type SegmentTrips, type SimState } from "@city-council/sim";
import { TRAFFIC_SCALE } from "../src/render/config";
import { linearRgb, type RoadNet } from "../src/render/road-geometry";
import { buildRouteLines, crossingDirection, routeCentreLine } from "../src/render/route-line-geometry";
import { busiestPairs } from "../src/ui/traffic-trips";
import { trafficTown, withAssignment } from "./traffic-town";

describe("the pairs the map draws through a road", () => {
  const trips: SegmentTrips = {
    ok: true,
    origin: Int32Array.of(10, 10, 12, 30, 30, 40),
    destination: Int32Array.of(40, OUTSIDE_DESTINATION + 1, 40, 10, 30, 10),
    cars: Float64Array.of(5, 20, 7, 3, 50, 7),
    freight: Float64Array.of(0, 2, 0, 0, 0, 0),
    // Cars' worth: the two trucks count as two cars each (M5.7-08).
    load: Float64Array.of(5, 22, 7, 3, 50, 7),
    dir: Uint8Array.of(0, 1, 0, 1, 0, 1),
    pass: new Uint8Array(6),
  };

  it("lists the pairs with a route, the most cars' worth first, ties by origin, and leaves out a trip inside one zone", () => {
    const { pairs, routable } = busiestPairs(trips, 10);
    expect(routable).toBe(5);
    expect(pairs.map((p) => [p.origin, p.destination, p.dir, p.cars])).toEqual([
      [10, OUTSIDE_DESTINATION + 1, BACKWARD, 22],
      [12, 40, FORWARD, 7],
      [40, 10, BACKWARD, 7],
      [10, 40, FORWARD, 5],
      [30, 10, BACKWARD, 3],
    ]);
  });

  it("stops at the most it is asked for each way, and counts the rest", () => {
    const { pairs, routable } = busiestPairs(trips, 1);
    // The busiest pair each way, though the second busiest overall is the other way's too.
    expect(pairs.map((p) => [p.origin, p.destination, p.dir])).toEqual([
      [10, OUTSIDE_DESTINATION + 1, BACKWARD],
      [12, 40, FORWARD],
    ]);
    expect(routable).toBe(5);
    expect(busiestPairs(trips, 0).pairs).toEqual([]);
  });
});

/** Two streets meeting at a corner, (5400, 960) east to (5700, 960) and on south to (5700, 1260). */
function corner(): { state: SimState; east: number; south: number; a: number; b: number; c: number } {
  const state = createState(2026);
  let seq = 0;
  for (const [from, to] of [
    [{ x: 5400, z: 960 }, { x: 5700, z: 960 }],
    [{ x: 5700, z: 960 }, { x: 5700, z: 1260 }],
  ] as const) {
    expect(submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from, to, type: "street" } }).ok).toBe(true);
    step(state);
  }
  const net = state.roads;
  const live = [...Array(net.segFlags.length).keys()].filter((s) => ((net.segFlags[s] ?? 0) & 1) !== 0);
  const nodeAt = (x: number, z: number) => [...Array(net.nodeX.length).keys()].find((n) => Math.abs((net.nodeX[n] ?? 0) - x) < 1e-6 && Math.abs((net.nodeZ[n] ?? 0) - z) < 1e-6) ?? -1;
  const a = nodeAt(5400, 960);
  const b = nodeAt(5700, 960);
  const c = nodeAt(5700, 1260);
  const joins = (s: number, p: number, q: number) => (net.segA[s] === p && net.segB[s] === q) || (net.segA[s] === q && net.segB[s] === p);
  const east = live.find((s) => joins(s, a, b)) ?? -1;
  const south = live.find((s) => joins(s, b, c)) ?? -1;
  expect(east).toBeGreaterThanOrEqual(0);
  expect(south).toBeGreaterThanOrEqual(0);
  return { state, east, south, a, b, c };
}

const points = (p: Float64Array) => Array.from({ length: p.length / 3 }, (_, i) => [p[i * 3] ?? 0, p[i * 3 + 1] ?? 0, p[i * 3 + 2] ?? 0] as const);

describe("a route's line along its roads", () => {
  it("runs from the first node to the last through each road in turn, on the height given, with no point twice", () => {
    const { state, east, south, a, b, c } = corner();
    const net = state.roads as RoadNet;
    const line = points(routeCentreLine(net, { nodes: [a, b, c], segments: [east, south] }, () => () => 7, 50));
    expect(line[0]).toEqual([5400, 7, 960]);
    expect(line[line.length - 1]).toEqual([5700, 7, 1260]);
    // Along the first road at no more than 50 m a step, then the second.
    const corner_ = line.findIndex(([x, , z]) => x === 5700 && z === 960);
    expect(corner_).toBeGreaterThan(0);
    for (let i = 1; i < line.length; i++) {
      const [x0, , z0] = line[i - 1] ?? [0, 0, 0];
      const [x1, , z1] = line[i] ?? [0, 0, 0];
      const d = Math.hypot(x1 - x0, z1 - z0);
      expect(d).toBeGreaterThan(1e-6);
      expect(d).toBeLessThanOrEqual(50 + 1e-6);
      if (i <= corner_) expect(z1).toBe(960);
      else expect(x1).toBe(5700);
    }
  });

  it("runs the other way for the route back, and says which way a route drives each road", () => {
    const { state, east, south, a, b, c } = corner();
    const net = state.roads as RoadNet;
    const there = points(routeCentreLine(net, { nodes: [a, b, c], segments: [east, south] }, () => () => 0, 50));
    const back = points(routeCentreLine(net, { nodes: [c, b, a], segments: [south, east] }, () => () => 0, 50));
    expect(back).toEqual([...there].reverse());
    expect(crossingDirection(net, { nodes: [a, b, c], segments: [east, south] }, south)).toBe(net.segA[south] === b ? FORWARD : BACKWARD);
    expect(crossingDirection(net, { nodes: [b, a], segments: [east] }, east)).toBe(net.segA[east] === b ? FORWARD : BACKWARD);
    expect(crossingDirection(net, { nodes: [a, b], segments: [east] }, south)).toBe(-1);
    expect(routeCentreLine(net, { nodes: [a], segments: [] }, () => () => 0, 50).length).toBe(0);
  });
});

describe("the ribbons", () => {
  const layout = { gapPx: 2, lift: 0.5 };

  it("lays a ribbon of the line's width to the right of the way it is driven, at the scale given", () => {
    // Eastbound: its right is south, toward +z.
    const line = { points: Float64Array.of(0, 10, 0, 100, 10, 0), colour: 0x0fb5c9, widthPx: 4 };
    const a = buildRouteLines([line], 3, layout);
    expect(a.positions.length).toBe(4 * 3);
    expect(a.indices.length).toBe(6);
    const v = (i: number) => [a.positions[i * 3], a.positions[i * 3 + 1], a.positions[i * 3 + 2]];
    expect(v(0)).toEqual([0, 10.5, 6]);
    expect(v(1)).toEqual([0, 10.5, 18]);
    expect(v(2)).toEqual([100, 10.5, 6]);
    expect(v(3)).toEqual([100, 10.5, 18]);
    const [r, g, b] = linearRgb(0x0fb5c9);
    expect(a.colours[0]).toBeCloseTo(r, 6);
    expect(a.colours[1]).toBeCloseTo(g, 6);
    expect(a.colours[2]).toBeCloseTo(b, 6);
    // Westbound, its right is north: the two ways of one road sit side by side.
    const back = buildRouteLines([{ ...line, points: Float64Array.of(100, 10, 0, 0, 10, 0) }], 3, layout);
    expect(back.positions[2]).toBe(-6);
    expect(back.positions[5]).toBe(-18);
  });

  it("keeps its width round a bend, and draws nothing for a line of one point", () => {
    // East, then south: at the corner the ribbon's edges meet the two straights' edges.
    const line = { points: Float64Array.of(0, 0, 0, 100, 0, 0, 100, 0, 100), colour: 0xffffff, widthPx: 10 };
    const a = buildRouteLines([line], 1, { gapPx: 0, lift: 0 });
    // The corner's outer vertex sits 10 m right of both straights: (90, 10), inside the turn.
    expect(a.positions[3 * 3]).toBeCloseTo(90, 6);
    expect(a.positions[3 * 3 + 2]).toBeCloseTo(10, 6);
    expect(a.indices.length).toBe(12);
    const none = buildRouteLines([{ ...line, points: Float64Array.of(0, 0, 0) }], 1, layout);
    expect(none.positions.length).toBe(0);
    expect(none.indices.length).toBe(0);
  });

  it("has a colour for each way a road is driven", () => {
    expect(TRAFFIC_SCALE.routes.colours.length).toBe(2);
    expect(TRAFFIC_SCALE.routes.colours[FORWARD]).not.toBe(TRAFFIC_SCALE.routes.colours[BACKWARD]);
    expect(TRAFFIC_SCALE.routes.minPx).toBeLessThan(TRAFFIC_SCALE.routes.maxPx);
  });
});

describe("the routes through a road in the traffic town", () => {
  it("routes each pair the sim says crosses a road, on a copy, through that road the way the sim says", () => {
    const state = withAssignment(() => {
      const town = trafficTown();
      for (let t = 0; t < 100 && town.traffic.from < 0; t++) step(town);
      return town;
    });
    expect(state.traffic.from).toBeGreaterThanOrEqual(0);
    const copy = structuredClone(state);
    const routes = new AssignedRoutes(copy);
    let checked = 0;
    for (let seg = 0; seg < state.roads.segFlags.length; seg++) {
      const answer = segmentTrips(state, seg, 0);
      if (!answer.ok) continue;
      for (const pair of busiestPairs(answer, TRAFFIC_SCALE.routes.most).pairs) {
        const route = routes.route(pair.origin, pair.destination, 0);
        expect(route, `${pair.origin} to ${pair.destination}`).not.toBeNull();
        if (!route) continue;
        expect(crossingDirection(copy.roads as RoadNet, route, seg)).toBe(pair.dir);
        expect(routeCentreLine(copy.roads as RoadNet, route, () => () => 0, TRAFFIC_SCALE.routes.step).length).toBeGreaterThanOrEqual(6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
