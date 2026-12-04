// Geometry for a route drawn on the roads (#619): a GPS line, a blue core
// on a white casing, with white chevrons every so often pointing the way it
// is driven. Flat ribbons a little above the points they follow, so a route
// on a bridge deck stays on the deck. Any polyline with the distance to each
// point will do: the car panel draws what is left of a car's path, and other
// views can draw other routes the sim already gave. No three.js here, so it
// can be tested in Node. #621 draws the routes through a road with ribbons of
// its own; the two are to become one module once both have landed.

import { ROUTE_LINE } from "./config";
import { linearRgb } from "./road-geometry";

/** A route as points in the order driven, with the metres from its start to each. */
export interface RoutePolyline {
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  z: ArrayLike<number>;
  dist: ArrayLike<number>;
}

/** How one route is drawn, in metres. */
export interface GpsRouteStyle {
  /** Width of the blue core; the casing is `ROUTE_LINE.casing` times this. */
  width: number;
  /** Metres along the route between chevrons, counted from its start, so they stay put on the road as the start is cut back. */
  arrowEvery: number;
}

export interface GpsRouteArrays {
  positions: Float32Array;
  colours: Float32Array;
  /** Metres along its route to each vertex, a chevron's at its middle: the layer hides what lies before a distance it is given, so the line is built once and not again as a car drives it. */
  along: Float32Array;
  indices: Uint32Array;
}

/**
 * A point on `line` `metres` from its start, clamped to its ends, the index
 * of the first point past it, and `at`, the piece it is on. The search starts
 * at piece `hint`, so points asked for in order walk the line once.
 */
function pointAt(line: RoutePolyline, metres: number, hint = 1): { x: number; y: number; z: number; next: number; at: number } {
  const n = line.dist.length;
  let i = Math.max(1, Math.min(hint, n - 1));
  if ((line.dist[i - 1] ?? 0) > metres) i = 1;
  while (i < n - 1 && (line.dist[i] ?? 0) < metres) i++;
  const d0 = line.dist[i - 1] ?? 0;
  const d1 = line.dist[i] ?? d0;
  const t = d1 > d0 ? Math.min(1, Math.max(0, (metres - d0) / (d1 - d0))) : 1;
  const lerp = (a: ArrayLike<number>) => (a[i - 1] ?? 0) + ((a[i] ?? 0) - (a[i - 1] ?? 0)) * t;
  return { x: lerp(line.x), y: lerp(line.y), z: lerp(line.z), next: (line.dist[i] ?? 0) > metres ? i : i + 1, at: i };
}

/**
 * The points of `line` from `from` metres along it to its end, the first one
 * at `from` itself, with points closer than a centimetre to the one before
 * dropped so every piece has a direction.
 */
export function routeFrom(line: RoutePolyline, from: number): { x: number[]; y: number[]; z: number[]; dist: number[] } {
  const out = { x: [] as number[], y: [] as number[], z: [] as number[], dist: [] as number[] };
  const n = line.dist.length;
  if (n < 2) return out;
  const length = line.dist[n - 1] ?? 0;
  const start = Math.min(Math.max(0, from), length);
  const p = pointAt(line, start);
  const push = (x: number, y: number, z: number, d: number) => {
    const k = out.x.length - 1;
    if (k >= 0 && Math.hypot(x - (out.x[k] ?? 0), z - (out.z[k] ?? 0)) < 0.01) return;
    out.x.push(x);
    out.y.push(y);
    out.z.push(z);
    out.dist.push(d);
  };
  push(p.x, p.y, p.z, start);
  for (let i = p.next; i < n; i++) push(line.x[i] ?? 0, line.y[i] ?? 0, line.z[i] ?? 0, line.dist[i] ?? 0);
  return out;
}

/** Writes the triangles for `lines` into arrays, each line with its own style. A line of fewer than two points draws nothing. */
export function buildGpsRoutes(lines: readonly RoutePolyline[], styles: readonly GpsRouteStyle[]): GpsRouteArrays {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const along: number[] = [];
  const casing = linearRgb(ROUTE_LINE.casingColour);
  const core = linearRgb(ROUTE_LINE.coreColour);
  const arrow = linearRgb(ROUTE_LINE.arrowColour);
  const vertex = (x: number, y: number, z: number, c: readonly [number, number, number], metres: number): number => {
    pos.push(x, y, z);
    col.push(c[0], c[1], c[2]);
    along.push(metres);
    return pos.length / 3 - 1;
  };

  /** A flat ribbon `width` wide along the points, `lift` metres above them, mitred at each bend. */
  const ribbon = (l: RoutePolyline, width: number, lift: number, c: readonly [number, number, number]) => {
    const n = l.dist.length;
    const half = width / 2;
    let prev = -1;
    for (let i = 0; i < n; i++) {
      // The direction of the pieces either side, averaged at a bend.
      const a = Math.max(0, i - 1);
      const b = Math.min(n - 1, i + 1);
      let dx = (l.x[b] ?? 0) - (l.x[a] ?? 0);
      let dz = (l.z[b] ?? 0) - (l.z[a] ?? 0);
      const len = Math.hypot(dx, dz);
      if (len < 1e-9) continue;
      dx /= len;
      dz /= len;
      // The mitre: as wide as the road the line follows at the bend, at most twice, so a hairpin does not spike.
      let scale = 1;
      if (i > 0 && i < n - 1) {
        const ix = (l.x[i] ?? 0) - (l.x[a] ?? 0);
        const iz = (l.z[i] ?? 0) - (l.z[a] ?? 0);
        const il = Math.hypot(ix, iz);
        if (il > 1e-9) scale = Math.min(2, 1 / Math.max(0.5, Math.abs((ix / il) * dx + (iz / il) * dz)));
      }
      const nx = -dz * half * scale;
      const nz = dx * half * scale;
      const x = l.x[i] ?? 0;
      const y = (l.y[i] ?? 0) + lift;
      const z = l.z[i] ?? 0;
      const d = l.dist[i] ?? 0;
      const left = vertex(x + nx, y, z + nz, c, d);
      vertex(x - nx, y, z - nz, c, d);
      if (prev >= 0) idx.push(prev, prev + 1, left, prev + 1, left + 1, left);
      prev = left;
    }
  };

  /** A chevron at `metres` along the line pointing the way it is driven, its arms `size` long. Returns the piece it is on, to start the next one's search from. */
  const chevron = (l: RoutePolyline, metres: number, size: number, lift: number, hint: number): number => {
    const behind = pointAt(l, metres - 0.5, hint);
    const at = pointAt(l, metres, behind.at);
    const ahead = pointAt(l, metres + 0.5, at.at);
    let dx = ahead.x - behind.x;
    let dz = ahead.z - behind.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-9) return at.at;
    dx /= len;
    dz /= len;
    // The tip ahead of the point, the arms back and out to either side, each arm a bar `thick` across.
    const thick = size * ROUTE_LINE.arrowThickness;
    const tipX = at.x + dx * size * 0.5;
    const tipZ = at.z + dz * size * 0.5;
    const y = at.y + lift;
    for (const side of [1, -1]) {
      const sx = -dz * side;
      const sz = dx * side;
      const endX = tipX - dx * size * 0.7 + sx * size * 0.6;
      const endZ = tipZ - dz * size * 0.7 + sz * size * 0.6;
      // The arm's inner edge runs from a little behind the tip to a little inside its end.
      // The whole chevron goes at once, as the car passes its middle.
      const t0 = vertex(tipX, y, tipZ, arrow, metres);
      const t1 = vertex(tipX - dx * thick * 1.4, y, tipZ - dz * thick * 1.4, arrow, metres);
      const e0 = vertex(endX, y, endZ, arrow, metres);
      const e1 = vertex(endX - dx * thick, y, endZ - dz * thick, arrow, metres);
      idx.push(t0, e0, t1, t1, e0, e1);
    }
    return at.at;
  };

  lines.forEach((l, k) => {
    const style = styles[k];
    if (!style || l.dist.length < 2) return;
    const start = l.dist[0] ?? 0;
    const end = l.dist[l.dist.length - 1] ?? 0;
    // Casing first, then the core, then the chevrons: later triangles draw over earlier ones.
    ribbon(l, style.width * ROUTE_LINE.casing, ROUTE_LINE.lift, casing);
    ribbon(l, style.width, ROUTE_LINE.lift + 0.01, core);
    if (style.arrowEvery <= 0) return;
    const size = style.width * ROUTE_LINE.arrowSize;
    // Not right at either end, where the car or the pin is.
    let hint = 1;
    for (let m = Math.ceil((start + size) / style.arrowEvery) * style.arrowEvery; m < end - size; m += style.arrowEvery) hint = chevron(l, m, size, ROUTE_LINE.lift + 0.02, hint);
  });
  return { positions: new Float32Array(pos), colours: new Float32Array(col), along: new Float32Array(along), indices: new Uint32Array(idx) };
}
