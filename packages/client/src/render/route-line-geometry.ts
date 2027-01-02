// Geometry for route lines on the map (#621): a route the sim assigned,
// drawn as a flat ribbon laid along its roads, to the right of the way it is
// driven, so the two directions of one road sit side by side. The traffic
// panel draws the routes through its road with it, and following a car
// (#619) can draw that car's route the same way. Widths and offsets are in
// screen pixels, so a line reads the same at every zoom.
//
// No three.js here, so it can be tested in Node.

import { linearRgb, segPath, type RoadNet, type SegPath } from "./road-geometry";

/** A route along the roads: its nodes in the order driven, and the segment between each two, as `AssignedRoute` gives them. */
export interface RouteOnRoads {
  nodes: ArrayLike<number>;
  segments: ArrayLike<number>;
}

/** One line to draw: its centre line as x, y, z triples in the order driven, its colour as sRGB hex, and its width in pixels. */
export interface RouteLine {
  points: Float64Array;
  colour: number;
  widthPx: number;
  /** Pixels from the centre line to its inner edge at each point, where it is not the layout's `gapPx` all along (M6-17). */
  across?: Float64Array;
}

/**
 * The centre line of `route` along its roads, on the surface `heightOf`
 * gives each segment at a distance from its node A, with no point further
 * than `step` metres from the last along a straight and more on a curve.
 * A point that repeats the one before, where one segment meets the next, is
 * left out. Empty for a route with no segment.
 */
export function routeCentreLine(net: RoadNet, route: RouteOnRoads, heightOf: (path: SegPath) => (s: number) => number, step: number): Float64Array {
  const out: number[] = [];
  for (let i = 0; i < route.segments.length; i++) {
    const seg = route.segments[i] ?? 0;
    const f = segPath(net, seg);
    const forward = net.segA[seg] === route.nodes[i];
    const height = heightOf(f);
    const at = f.stations(0, f.length, step);
    if (!forward) at.reverse();
    for (const s of at) {
      const p = f.point(s);
      const n = out.length;
      if (n >= 3 && Math.abs((out[n - 3] ?? 0) - p.x) < 1e-6 && Math.abs((out[n - 1] ?? 0) - p.z) < 1e-6) continue;
      out.push(p.x, height(s), p.z);
    }
  }
  return Float64Array.from(out);
}

/** The way `route` first drives segment `seg`: 0 from its node A to node B (`FORWARD`), 1 back (`BACKWARD`), or -1 where it does not drive it. */
export function crossingDirection(net: RoadNet, route: RouteOnRoads, seg: number): number {
  for (let i = 0; i < route.segments.length; i++) if (route.segments[i] === seg) return net.segA[seg] === route.nodes[i] ? 0 : 1;
  return -1;
}

export interface RouteLineArrays {
  positions: Float32Array;
  colours: Float32Array;
  indices: Uint32Array;
}

/** How the ribbons are laid: pixels between a line and the road's centre line, and metres above the road. */
export interface RouteLineLayout {
  gapPx: number;
  lift: number;
}

/**
 * Triangles for `lines`, at `metresPerPixel`: each a ribbon `widthPx` wide,
 * its inner edge `gapPx` right of its centre line facing the way it is
 * driven (right is (-dz, dx) with y up, as the roads take it), `lift` metres
 * above it. At a bend each point's sideways direction is the mean of the two
 * pieces' either side of it, stretched so the ribbon keeps its width, up to
 * twice it at the sharpest turn. A line of fewer than two points draws
 * nothing.
 */
export function buildRouteLines(lines: readonly RouteLine[], metresPerPixel: number, layout: RouteLineLayout): RouteLineArrays {
  let points = 0;
  let pieces = 0;
  for (const l of lines) {
    const n = Math.floor(l.points.length / 3);
    if (n < 2) continue;
    points += n;
    pieces += n - 1;
  }
  const positions = new Float32Array(points * 2 * 3);
  const colours = new Float32Array(points * 2 * 3);
  const indices = new Uint32Array(pieces * 6);
  let v = 0;
  let k = 0;
  for (const l of lines) {
    const p = l.points;
    const n = Math.floor(p.length / 3);
    if (n < 2) continue;
    const [r, g, b] = linearRgb(l.colour);
    /** The unit direction of the piece from point i to point i + 1, or null where they meet. */
    const dir = (i: number): { x: number; z: number } | null => {
      const dx = (p[(i + 1) * 3] ?? 0) - (p[i * 3] ?? 0);
      const dz = (p[(i + 1) * 3 + 2] ?? 0) - (p[i * 3 + 2] ?? 0);
      const len = Math.sqrt(dx * dx + dz * dz);
      return len > 1e-9 ? { x: dx / len, z: dz / len } : null;
    };
    const first = v;
    let last = { x: 1, z: 0 };
    for (let i = 0; i < n; i++) {
      const before = i > 0 ? dir(i - 1) : null;
      const after = i < n - 1 ? dir(i) : null;
      const a = before ?? after ?? last;
      const c = after ?? before ?? last;
      last = c;
      // The mean of the two directions, its right normal stretched by 1 / cos of half the turn.
      let mx = a.x + c.x;
      let mz = a.z + c.z;
      const len = Math.sqrt(mx * mx + mz * mz);
      if (len < 1e-9) {
        mx = c.x;
        mz = c.z;
      } else {
        mx /= len;
        mz /= len;
      }
      const cosHalf = mx * c.x + mz * c.z;
      const stretch = 1 / Math.max(0.5, cosHalf);
      const nx = -mz * stretch;
      const nz = mx * stretch;
      const x = p[i * 3] ?? 0;
      const y = (p[i * 3 + 1] ?? 0) + layout.lift;
      const z = p[i * 3 + 2] ?? 0;
      const inner = (l.across?.[i] ?? layout.gapPx) * metresPerPixel;
      for (const side of [inner, inner + l.widthPx * metresPerPixel]) {
        positions[v * 3] = x + nx * side;
        positions[v * 3 + 1] = y;
        positions[v * 3 + 2] = z + nz * side;
        colours[v * 3] = r;
        colours[v * 3 + 1] = g;
        colours[v * 3 + 2] = b;
        v++;
      }
    }
    for (let i = 0; i < n - 1; i++) {
      const a = first + i * 2;
      indices[k++] = a;
      indices[k++] = a + 2;
      indices[k++] = a + 1;
      indices[k++] = a + 1;
      indices[k++] = a + 2;
      indices[k++] = a + 3;
    }
  }
  return { positions, colours, indices };
}
