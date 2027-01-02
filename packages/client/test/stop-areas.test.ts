import { describe, expect, it } from "vitest";
import { STOP_AREAS } from "../src/render/config";
import { buildStopAreas, stopAreas, type StopArea } from "../src/render/stop-areas";

// The ground a bus stop serves (render/stop-areas.ts).

const R = 400;
const size = ({ corners }: StopArea) =>
  Math.abs(corners.reduce((sum, a, k) => {
    const b = corners[(k + 1) % corners.length] ?? a;
    return sum + a.x * b.z - b.x * a.z;
  }, 0)) / 2;
/** A circle's area as drawn, with `STOP_AREAS.sides` corners. */
const CIRCLE = (STOP_AREAS.sides / 2) * R * R * Math.sin((2 * Math.PI) / STOP_AREAS.sides);

describe("the ground bus stops serve", () => {
  it("is a circle round a stop on its own, with its whole edge on the rim", () => {
    const [a] = stopAreas([{ x: 1000, z: 2000 }], R);
    if (!a) throw new Error("no area");
    expect(size(a)).toBeCloseTo(CIRCLE, 3);
    expect(a.corners.every((c) => c.rim && Math.abs(Math.hypot(c.x - 1000, c.z - 2000) - R) < 1e-6)).toBe(true);
  });

  it("is split half way between two stops, so none of it is tinted twice", () => {
    const d = 300;
    const areas = stopAreas([{ x: 0, z: 0 }, { x: d, z: 0 }], R);
    expect(areas).toHaveLength(2);
    expect(areas[0]?.corners.every((c) => c.x <= d / 2 + 1e-9)).toBe(true);
    expect(areas[1]?.corners.every((c) => c.x >= d / 2 - 1e-9)).toBe(true);
    // Two circles less what they share, give or take the corners.
    const shared = 2 * R * R * Math.acos(d / (2 * R)) - (d / 2) * Math.sqrt(4 * R * R - d * d);
    const whole = areas.reduce((sum, a) => sum + size(a), 0);
    expect(Math.abs(whole - (2 * Math.PI * R * R - shared)) / whole).toBeLessThan(0.005);
    // One side of each lies along the cut, and is no part of the edge.
    expect(areas.map((a) => a.corners.filter((c) => !c.rim).length)).toEqual([1, 1]);
    // The two meet at the same points.
    const seam = (a: StopArea | undefined) => (a?.corners.filter((c) => Math.abs(c.x - d / 2) < 1e-6).map((c) => c.z) ?? []).sort((p, q) => p - q);
    expect(seam(areas[0])).toHaveLength(2);
    for (const [k, z] of seam(areas[0]).entries()) expect(seam(areas[1])[k]).toBeCloseTo(z, 6);
  });

  it("leaves stops out of reach of each other whole, and gives two at one point one circle", () => {
    expect(stopAreas([{ x: 0, z: 0 }, { x: 2 * R + 1, z: 0 }], R).map(size).map(Math.round)).toEqual([Math.round(CIRCLE), Math.round(CIRCLE)]);
    expect(stopAreas([{ x: 5, z: 5 }, { x: 5, z: 5 }], R)).toHaveLength(1);
  });

  it("has no rim round a stop with others all about it", () => {
    const grid = Array.from({ length: 25 }, (_, k) => ({ x: (k % 5) * 200, z: Math.floor(k / 5) * 200 }));
    const middle = stopAreas(grid, R)[12];
    expect(middle?.corners).toHaveLength(4);
    expect(middle?.corners.some((c) => c.rim)).toBe(false);
  });

  it("follows the ground, with a line along the rim alone", () => {
    const height = (x: number, z: number) => x / 10 + z / 20;
    const areas = stopAreas([{ x: 0, z: 0 }, { x: 300, z: 0 }], R);
    const a = buildStopAreas(areas, height);
    for (let o = 0; o < a.positions.length; o += 3) expect(a.positions[o + 1]).toBeCloseTo(height(a.positions[o] ?? 0, a.positions[o + 2] ?? 0) + STOP_AREAS.lift, 2);
    expect(Math.max(...a.fill, ...a.edge)).toBeLessThan(a.positions.length / 3);
    expect(a.edge.length).toBe(6 * areas.reduce((n, q) => n + q.corners.filter((c) => c.rim).length, 0));
    expect(buildStopAreas([], height).fill).toHaveLength(0);
  });

  it("stays cheap at the most stops a city holds", () => {
    // Stops 100 m apart along streets 100 m apart, as packed as the sim allows. A count and not a time: the runner's speed says nothing.
    const packed = Array.from({ length: 1024 }, (_, k) => ({ x: (k % 32) * 100, z: Math.floor(k / 32) * 100 }));
    const cuts = { n: 0 };
    expect(buildStopAreas(stopAreas(packed, R, cuts), () => 0).fill.length / 3).toBeLessThan(60_000);
    // Each stop is cut by those round it and not by the 200 in reach.
    expect(cuts.n / packed.length).toBeLessThan(20);
    const spread = Array.from({ length: 1024 }, (_, k) => ({ x: (k % 32) * 256, z: Math.floor(k / 32) * 256 }));
    expect(buildStopAreas(stopAreas(spread, R), () => 0).fill.length / 3).toBeLessThan(120_000);
  });

  it("reaches further round a bus station (M6-24), and parts from a stop's where the two circles cross", () => {
    const far = 600;
    const [alone] = stopAreas([{ x: 0, z: 0, station: true }], R, undefined, far);
    expect(alone?.corners.every((c) => Math.abs(Math.hypot(c.x, c.z) - far) < 1e-6)).toBe(true);
    const d = 700;
    const pair = stopAreas([{ x: 0, z: 0, station: true }, { x: d, z: 0 }], R, undefined, far);
    const line = (d * d + far * far - R * R) / (2 * d);
    expect(pair[0]?.corners.every((c) => c.x <= line + 1e-6)).toBe(true);
    expect(pair[1]?.corners.every((c) => c.x >= line - 1e-6)).toBe(true);
    // A stop well inside a station's reach keeps only the ground past the line, and is drawn on its own side of it.
    const near = stopAreas([{ x: 0, z: 0, station: true }, { x: 150, z: 0 }], R, undefined, far);
    expect(near).toHaveLength(1);
    const beside = stopAreas([{ x: 0, z: 0, station: true }, { x: 260, z: 0 }], R, undefined, far);
    const cut = (260 * 260 + far * far - R * R) / 520;
    expect(beside).toHaveLength(2);
    const drawn = buildStopAreas(beside.slice(1), () => 0);
    for (const k of drawn.fill) expect(drawn.positions[k * 3]).toBeGreaterThanOrEqual(cut - 1e-3);
    // At one point the station has it, whichever came first.
    expect(stopAreas([{ x: 5, z: 5 }, { x: 5, z: 5, station: true }], R, undefined, far).map(size)[0]).toBeGreaterThan(CIRCLE * 2);
  });
});
