// M5.7-01 (#943): a drawn car's path does not double back. A car's path is
// the streets from its lot to the first node of its pair's route, the route,
// and the streets from the route's last node to the other lot. A lot that
// lies along the route used to send the car to the route's first node and
// straight back past its lot; the stretch driven both ways is now cut out.
import { describe, expect, it } from "vitest";
import { createState, step, submit } from "@city-council/sim";
import { drivenStretches, joinedStretches, type Stretch } from "../src/cars/traffic-cars";
import { liveRoadSegment, type RoadNet } from "../src/render/road-geometry";

type Point = { x: number; z: number };

/** A city with these roads built, and ways to name its nodes and segments by their places. */
function city(roads: { from: Point; to: Point; type?: string }[]) {
  const state = createState(2026);
  roads.forEach((r, k) => {
    const result = submit(state, { seq: k + 1, playerId: "p1", type: "BuildRoad", payload: { from: r.from, to: r.to, type: r.type ?? "street" } });
    expect(result.ok).toBe(true);
  });
  step(state);
  const net = state.roads as RoadNet;
  const node = (p: Point): number => {
    for (let n = 0; n < net.nodeX.length; n++) if (Math.hypot((net.nodeX[n] ?? 0) - p.x, (net.nodeZ[n] ?? 0) - p.z) < 1) return n;
    throw new Error(`no node at ${p.x}, ${p.z}`);
  };
  const seg = (a: Point, b: Point): number => {
    const na = node(a);
    const nb = node(b);
    for (let s = 0; s < net.segFlags.length; s++) {
      if (!liveRoadSegment(net, s)) continue;
      if ((net.segA[s] === na && net.segB[s] === nb) || (net.segA[s] === nb && net.segB[s] === na)) return s;
    }
    throw new Error("no segment between those points");
  };
  /** A pair's route through these places, as the pass gives it. */
  const route = (...at: Point[]) => {
    const segments: number[] = [];
    for (let i = 1; i < at.length; i++) segments.push(seg(at[i - 1] as Point, at[i] as Point));
    return { nodes: Int32Array.from(at.map(node)), segments: Int32Array.from(segments) };
  };
  return { net, node, seg, route };
}

/** Whether any stretch of road is driven in both directions. */
function retraced(path: readonly Stretch[]): boolean {
  for (let i = 0; i < path.length; i++) {
    for (let j = i + 1; j < path.length; j++) {
      const p = path[i] as Stretch;
      const q = path[j] as Stretch;
      if (p.seg !== q.seg || p.to >= p.from === q.to >= q.from) continue;
      const overlap = Math.min(Math.max(p.from, p.to), Math.max(q.from, q.to)) - Math.max(Math.min(p.from, p.to), Math.min(q.from, q.to));
      if (overlap > 0.5) return true;
    }
  }
  return false;
}

/** Metres driven. */
const length = (path: readonly Stretch[]) => path.reduce((d, p) => d + Math.abs(p.to - p.from), 0);

// A street running south from z = 200 to a dead end at z = 800, a node every 200 m.
const X = 5592;
const n0 = { x: X, z: 200 };
const n1 = { x: X, z: 400 };
const n2 = { x: X, z: 600 };
const n3 = { x: X, z: 800 };
/** A lot beside the street at `z`, its frontage 12 m east of the centre line. */
const lot = (z: number): Point => ({ x: X + 12, z });

function street() {
  return city([
    { from: n0, to: n1 },
    { from: n1, to: n2 },
    { from: n2, to: n3 },
  ]);
}

describe("a car's path does not double back (#943)", () => {
  it("joins the route at its lot when the lot lies along the route at the origin", () => {
    const { net, seg, route } = street();
    // The pair's route starts at n1 and runs south; the home lot is 100 m along it.
    // The three pieces end to end drive the 100 m from the lot back to n1 and straight down again: the loop.
    expect(retraced(joinedStretches(net, route(n1, n2, n3), lot(500), null))).toBe(true);
    const path = drivenStretches(net, route(n1, n2, n3), lot(500), null);
    expect(retraced(path)).toBe(false);
    const s12 = seg(n1, n2);
    // It sets out from its lot southwards and drives the rest of the route.
    expect(path[0]?.seg).toBe(s12);
    expect(Math.abs((path[0]?.from ?? 0) - 100)).toBeLessThan(1);
    expect(length(path)).toBeCloseTo(300, 0);
    expect(path[path.length - 1]?.seg).toBe(seg(n2, n3));
  });

  it("leaves the route at its lot when the lot lies along the route at the destination", () => {
    const { net, seg, route } = street();
    // The route runs south from n0 to n2; the workplace is 100 m before its end.
    expect(retraced(joinedStretches(net, route(n0, n1, n2), null, lot(500)))).toBe(true);
    const path = drivenStretches(net, route(n0, n1, n2), null, lot(500));
    expect(retraced(path)).toBe(false);
    expect(path[0]?.seg).toBe(seg(n0, n1));
    const end = path[path.length - 1] as Stretch;
    expect(end.seg).toBe(seg(n1, n2));
    expect(Math.abs(end.to - 100)).toBeLessThan(1);
    expect(length(path)).toBeCloseTo(300, 0);
  });

  it("cuts both ends at once, down to the street between the two lots", () => {
    const { net, seg, route } = street();
    // Home at z = 300 and workplace at z = 700, on a route from n1 to n2 that both lots lie beside.
    const path = drivenStretches(net, route(n0, n1, n2, n3), lot(300), lot(700));
    expect(retraced(path)).toBe(false);
    expect(path.map((p) => p.seg)).toEqual([seg(n0, n1), seg(n1, n2), seg(n2, n3)]);
    expect(length(path)).toBeCloseTo(400, 0);
    // Both lots on one segment of a longer route: the car drives only between them.
    const short = drivenStretches(net, route(n0, n1, n2, n3), lot(450), lot(550));
    expect(short).toHaveLength(1);
    expect(length(short)).toBeCloseTo(100, 0);
  });

  it("drives out of a dead end from a lot on it, and still drives down one to a lot at its end", () => {
    const { net, seg, route } = street();
    const s23 = seg(n2, n3);
    // The zone joins the roads at the dead end, n3. A home 100 m up from it turns out of its lot northwards,
    // not down to the dead end and back.
    const out = drivenStretches(net, route(n3, n2, n1), lot(700), null);
    expect(retraced(out)).toBe(false);
    expect(out[0]?.seg).toBe(s23);
    expect(length(out)).toBeCloseTo(300, 0);
    // A workplace at the dead end itself: the car drives all the way down to it.
    const down = drivenStretches(net, route(n0, n1, n2), null, lot(795));
    expect(retraced(down)).toBe(false);
    const end = down[down.length - 1] as Stretch;
    expect(end.seg).toBe(s23);
    expect(length(down)).toBeCloseTo(595, 0);
  });

  it("still goes round the block where a one-way lets it leave its lot no other way", () => {
    // The middle of the street is one-way southwards, with a block to its east to come back round by.
    const e1 = { x: X + 200, z: 400 };
    const e2 = { x: X + 200, z: 600 };
    const { net, seg, route } = city([
      { from: n0, to: n1 },
      { from: n1, to: n2, type: "oneWay" },
      { from: n2, to: n3 },
      { from: n2, to: e2 },
      { from: e2, to: e1 },
      { from: e1, to: n1 },
    ]);
    // The route leaves n1 northwards; the home lot is on the one-way, so the car drives south, round and back.
    const path = drivenStretches(net, route(n1, n0), lot(500), null);
    expect(retraced(path)).toBe(false);
    expect(path.map((p) => p.seg)).toEqual([seg(n1, n2), seg(n2, e2), seg(e2, e1), seg(e1, n1), seg(n1, n0)]);
    // At the destination end too: a route that ends at n2 from the south comes round the block onto the one-way.
    const back = drivenStretches(net, route(n3, n2), null, lot(500));
    expect(retraced(back)).toBe(false);
    expect(back.map((p) => p.seg)).toEqual([seg(n2, n3), seg(n2, e2), seg(e2, e1), seg(e1, n1), seg(n1, n2)]);
  });
});
