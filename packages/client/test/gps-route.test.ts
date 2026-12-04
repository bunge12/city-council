// A route drawn on the roads and the map pins (#619): the line from a car to
// the end of its path, with chevrons pointing the way it drives, and pins
// that stay one size on screen.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pinMetres } from "../src/render/map-pins";
import { MAP_PINS, ROUTE_LINE } from "../src/render/config";
import { buildGpsRoutes, routeFrom, type RoutePolyline } from "../src/render/gps-route-geometry";
import { releaseFocus } from "../src/ui/CarPanel";

/** An L: 100 m east along z = 0, then 50 m north (towards -z), at height 10. */
const L: RoutePolyline = {
  x: [0, 50, 100, 100, 100],
  y: [10, 10, 10, 10, 10],
  z: [0, 0, 0, -25, -50],
  dist: [0, 50, 100, 125, 150],
};

describe("what is left of a route", () => {
  it("starts where the car is, between points, and runs on to the end", () => {
    const r = routeFrom(L, 30);
    expect(r.x).toEqual([30, 50, 100, 100, 100]);
    expect(r.z).toEqual([0, 0, 0, -25, -50]);
    expect(r.dist).toEqual([30, 50, 100, 125, 150]);
  });

  it("drops the point the car stands on, so no piece is empty", () => {
    expect(routeFrom(L, 100).dist).toEqual([100, 125, 150]);
  });

  it("is the whole route from before the start, and one point past the end", () => {
    expect(routeFrom(L, -5).dist).toEqual([0, 50, 100, 125, 150]);
    expect(routeFrom(L, 400).dist).toEqual([150]);
  });
});

describe("the route's triangles", () => {
  /** Triangles whose every vertex has colour `c` (linear RGB, red channel), as [x, z] centres. */
  const centres = (a: ReturnType<typeof buildGpsRoutes>, red: (r: number) => boolean) => {
    const out: [number, number][] = [];
    for (let t = 0; t < a.indices.length; t += 3) {
      const v = [a.indices[t], a.indices[t + 1], a.indices[t + 2]] as number[];
      if (!v.every((i) => red(a.colours[i * 3] ?? 0))) continue;
      out.push([v.reduce((s, i) => s + (a.positions[i * 3] ?? 0), 0) / 3, v.reduce((s, i) => s + (a.positions[i * 3 + 2] ?? 0), 0) / 3]);
    }
    return out;
  };

  it("lie flat just over the route, as wide as asked, casing and all", () => {
    const a = buildGpsRoutes([L], [{ width: 4, arrowEvery: 0 }]);
    expect(a.indices.length).toBeGreaterThan(0);
    for (let i = 1; i < a.positions.length; i += 3) {
      expect(a.positions[i]).toBeGreaterThan(10);
      expect(a.positions[i]).toBeLessThan(10 + 1);
    }
    // Along the first leg the casing reaches its half width either side, and nothing further.
    let most = 0;
    for (let i = 0; i < a.positions.length; i += 3) if ((a.positions[i] ?? 0) < 90) most = Math.max(most, Math.abs(a.positions[i + 2] ?? 0));
    expect(most).toBeCloseTo((4 * ROUTE_LINE.casing) / 2, 6);
  });

  it("put a chevron every so often, each pointing the way the route goes", () => {
    const a = buildGpsRoutes([L], [{ width: 4, arrowEvery: 20 }]);
    // The core is blue, with little red, and runs the length of the route.
    const core = centres(a, (r) => r < 0.2);
    expect(Math.max(...core.map(([x]) => x))).toBeGreaterThan(95);
    expect(Math.min(...core.map(([, z]) => z))).toBeLessThan(-40);
    // The chevrons are white and a little above the casing, which is white too. Each one's tip is ahead of its arms' ends along the route: on the first leg, east.
    const vertices: { x: number; z: number }[] = [];
    for (let i = 0; i < a.positions.length; i += 3) if ((a.colours[i] ?? 0) > 0.9 && Math.abs((a.positions[i + 1] ?? 0) - (10 + ROUTE_LINE.lift + 0.02)) < 1e-4) vertices.push({ x: a.positions[i] ?? 0, z: a.positions[i + 2] ?? 0 });
    // Four vertices an arm, two arms a chevron; none at the very ends.
    expect(vertices.length % 8).toBe(0);
    const chevrons = vertices.length / 8;
    expect(chevrons).toBe(7);
    const first = vertices.slice(0, 8);
    const tip = first[0];
    const end = first[2];
    expect(tip && end && tip.x > end.x).toBe(true);
    // On the second leg, north: the last chevron's tip is further north than its arms' ends.
    const last = vertices.slice(-8);
    expect((last[0]?.z ?? 0) < (last[2]?.z ?? 0)).toBe(true);
  });

  it("keep the chevrons on the road as the start is cut back", () => {
    const tips = (from: number) => {
      const a = buildGpsRoutes([routeFrom(L, from)], [{ width: 4, arrowEvery: 20 }]);
      const out: string[] = [];
      for (let i = 0; i < a.positions.length; i += 3) if ((a.colours[i] ?? 0) > 0.9 && Math.abs((a.positions[i + 1] ?? 0) - (10 + ROUTE_LINE.lift + 0.02)) < 1e-4) out.push(`${(a.positions[i] ?? 0).toFixed(3)},${(a.positions[i + 2] ?? 0).toFixed(3)}`);
      return out;
    };
    const whole = tips(0);
    const later = tips(33);
    expect(later.length).toBeLessThan(whole.length);
    for (const t of later) expect(whole).toContain(t);
  });

  it("carry each vertex's metres along the route, so the part driven is hidden without a rebuild", () => {
    const a = buildGpsRoutes([L], [{ width: 4, arrowEvery: 20 }]);
    expect(a.along.length).toBe(a.positions.length / 3);
    const chevronY = 10 + ROUTE_LINE.lift + 0.02;
    const marks = new Set<number>();
    for (let v = 0; v < a.along.length; v++) {
      const at = a.along[v] ?? -1;
      if (Math.abs((a.positions[v * 3 + 1] ?? 0) - chevronY) < 1e-4) marks.add(at);
      // A ribbon vertex sits at its point, whose metres it carries.
      else expect(L.dist).toContain(at);
    }
    // A chevron's four corners on each arm all carry its middle.
    expect([...marks].sort((x, y) => x - y)).toEqual([20, 40, 60, 80, 100, 120, 140]);
  });

  it("draw nothing for a route of one point", () => {
    expect(buildGpsRoutes([routeFrom(L, 400)], [{ width: 4, arrowEvery: 20 }]).indices.length).toBe(0);
  });
});

describe("map pins", () => {
  it("are as many metres tall as their pixels cover where they stand", () => {
    // A 90 degree view 1000 pixels tall shows 2 × distance metres top to bottom.
    expect(pinMetres(100, 90, 1000, 30)).toBeCloseTo(6, 6);
    expect(pinMetres(200, 90, 1000, 30)).toBeCloseTo(12, 6);
    expect(pinMetres(100, 90, 0, 30)).toBe(0);
  });

  it("are the colours of the dots by the origin and destination in the car panel", () => {
    const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
    const dot = (id: string) => new RegExp(`#ui \\.${id}-dot \\{\\s*background: #([0-9a-f]{6});`).exec(css)?.[1];
    const hex = (n: number) => n.toString(16).padStart(6, "0");
    expect(dot("car-origin")).toBe(hex(MAP_PINS.origin));
    expect(dot("car-destination")).toBe(hex(MAP_PINS.destination));
  });
});

describe("the car panel's buttons", () => {
  it("let go of focus after a mouse click, so Space pauses the game rather than pressing them again", () => {
    let blurred = 0;
    const event = (detail: number) => ({ detail, currentTarget: { blur: () => blurred++ } }) as unknown as Parameters<typeof releaseFocus>[0];
    releaseFocus(event(1));
    expect(blurred).toBe(1);
    // From the keyboard, Enter or Space, focus stays where the player put it.
    releaseFocus(event(0));
    expect(blurred).toBe(1);
  });
});
