// The shapes of the transit overlay (M6-17, PRD "M6 Public transport:
// buses"): how wide a line's ribbon is on each hop, where the lines that
// share a road lie beside each other, and the discs on the stops. Drawn by
// transit-layer.ts, from what tools/transit-use.ts reads of the copy.
//
// Widths and offsets are in screen pixels, as every route line's are
// (route-line-geometry.ts), so the map reads the same at every zoom.
//
// No three.js here, so it can be tested in Node.

import { TRANSIT_LOOK } from "./config";
import { linearRgb } from "./road-geometry";
import type { RouteLine, RouteLineArrays } from "./route-line-geometry";

/** Pixels wide a ribbon is with `perHour` people riding past a point an hour: by the square root, so a quiet line still shows beside a full one. */
export function ribbonWidth(perHour: number): number {
  const { minPx, maxPx, fullAt } = TRANSIT_LOOK.ribbon;
  return minPx + (maxPx - minPx) * Math.sqrt(Math.min(1, Math.max(0, perHour) / fullAt));
}

/** Pixels from the middle of a stop's disc to its edge with `perDay` people using the stop a day: its area grows with them. */
export function discRadius(perDay: number): number {
  const { minPx, maxPx, fullAt } = TRANSIT_LOOK.disc;
  return minPx + (maxPx - minPx) * Math.sqrt(Math.min(1, Math.max(0, perDay) / fullAt));
}

/** One hop to draw: the roads it drives in order, each as `2 * seg` from node A to B or `2 * seg + 1` back, with its centre line the way it is driven, as x, y, z triples. */
export interface TransitHop {
  edges: readonly number[];
  lines: readonly Float64Array[];
  /** People riding it an hour in the period shown. */
  perHour: number;
}

export interface TransitLine {
  id: number;
  /** sRGB hex. */
  colour: number;
  hops: readonly TransitHop[];
}

/** A hop's ribbon, with the line and the hop it is. */
export interface TransitRibbon extends RouteLine {
  line: number;
  hop: number;
  perHour: number;
}

/**
 * The ribbons of `lines`, each hop as wide as `widthOf` gives it: on the
 * overlay by its riders. On each road,
 * each way it is driven, the lines lie side by side to the right of the
 * centre line in id order, `gapPx` apart, each in a lane as wide as its
 * widest hop there. Where a line's lane moves from one road to the next, as
 * where another line joins, the ribbon crosses over between the points
 * either side of the node.
 */
export function layTransit(lines: readonly TransitLine[], widthOf: (hop: TransitHop, line: TransitLine) => number = (h) => ribbonWidth(h.perHour)): TransitRibbon[] {
  /** By directed edge: the widest hop of each line on it, by line id. */
  const lanes = new Map<number, Map<number, number>>();
  for (const l of lines) {
    for (const h of l.hops) {
      const width = widthOf(h, l);
      for (const e of h.edges) {
        let on = lanes.get(e);
        if (!on) lanes.set(e, (on = new Map()));
        on.set(l.id, Math.max(on.get(l.id) ?? 0, width));
      }
    }
  }
  const inner = new Map<number, Map<number, number>>();
  for (const [e, on] of lanes) {
    let at: number = TRANSIT_LOOK.ribbon.gapPx;
    const starts = new Map<number, number>();
    for (const id of [...on.keys()].sort((a, b) => a - b)) {
      starts.set(id, at);
      at += (on.get(id) ?? 0) + TRANSIT_LOOK.ribbon.gapPx;
    }
    inner.set(e, starts);
  }
  const out: TransitRibbon[] = [];
  for (const l of lines) {
    for (const [k, h] of l.hops.entries()) {
      const points: number[] = [];
      const across: number[] = [];
      for (const [i, e] of h.edges.entries()) {
        const p = h.lines[i] ?? new Float64Array(0);
        const lane = inner.get(e)?.get(l.id) ?? 0;
        for (let j = 0; j + 2 < p.length; j += 3) {
          const n = points.length;
          const [x = 0, y = 0, z = 0] = [p[j], p[j + 1], p[j + 2]];
          if (n >= 3 && Math.abs((points[n - 3] ?? 0) - x) < 1e-6 && Math.abs((points[n - 1] ?? 0) - z) < 1e-6) {
            // The node between two roads: half way from the one's lane to the other's.
            if (j === 0) across[across.length - 1] = ((across[across.length - 1] ?? lane) + lane) / 2;
            continue;
          }
          points.push(x, y, z);
          across.push(lane);
        }
      }
      if (points.length < 6) continue;
      out.push({ points: Float64Array.from(points), colour: l.colour, widthPx: widthOf(h, l), across: Float64Array.from(across), line: l.id, hop: k, perHour: h.perHour });
    }
  }
  return out;
}

/** A stop's disc: where it stands and its radius in pixels. */
export interface StopDisc {
  stop: number;
  x: number;
  y: number;
  z: number;
  radiusPx: number;
}

/** Triangles for `discs` at `metresPerPixel`, flat on the ground: each a dark disc with a white one inside it. In the order given, so a later one is drawn over an earlier. */
export function buildStopDiscs(discs: readonly StopDisc[], metresPerPixel: number): RouteLineArrays {
  const { sides, rimPx, fill, rim, lift } = TRANSIT_LOOK.disc;
  const positions = new Float32Array(discs.length * 2 * (sides + 1) * 3);
  const colours = new Float32Array(positions.length);
  const indices = new Uint32Array(discs.length * 2 * sides * 3);
  const cos = Array.from({ length: sides }, (_, i) => Math.cos((2 * Math.PI * i) / sides));
  const sin = Array.from({ length: sides }, (_, i) => Math.sin((2 * Math.PI * i) / sides));
  const parts = [{ less: 0, rgb: linearRgb(rim) }, { less: rimPx, rgb: linearRgb(fill) }];
  let v = 0;
  let k = 0;
  for (const d of discs) {
    for (const { less, rgb } of parts) {
      const reach = (d.radiusPx - less) * metresPerPixel;
      const middle = v;
      // The middle, then round the edge.
      for (let i = -1; i < sides; i++, v++) {
        positions[v * 3] = d.x + (i < 0 ? 0 : (cos[i] ?? 0) * reach);
        positions[v * 3 + 1] = d.y + lift;
        positions[v * 3 + 2] = d.z + (i < 0 ? 0 : (sin[i] ?? 0) * reach);
        colours[v * 3] = rgb[0];
        colours[v * 3 + 1] = rgb[1];
        colours[v * 3 + 2] = rgb[2];
      }
      // Counter-clockwise from above.
      for (let i = 0; i < sides; i++) {
        indices[k++] = middle;
        indices[k++] = middle + 1 + ((i + 1) % sides);
        indices[k++] = middle + 1 + i;
      }
    }
  }
  return { positions, colours, indices };
}

/** A point in the scene put on the screen, in CSS pixels, or null behind the camera. */
export type ToScreen = (x: number, y: number, z: number) => { x: number; y: number } | null;

/** The box round each ribbon of `ribbons` in the scene, as x0, y0, z0, x1, y1, z1: `ribbonAt` looks only along those the pointer may be on. */
export function ribbonBoxes(ribbons: readonly TransitRibbon[], positions: Float32Array): Float64Array {
  const out = new Float64Array(ribbons.length * 6);
  let v = 0;
  for (const [i, ribbon] of ribbons.entries()) {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const end = v + (ribbon.points.length / 3) * 2;
    for (; v < end; v++) {
      for (let c = 0; c < 3; c++) {
        const at = positions[v * 3 + c] ?? 0;
        if (at < (box[c] ?? 0)) box[c] = at;
        if (at > (box[c + 3] ?? 0)) box[c + 3] = at;
      }
    }
    out.set(box, i * 6);
  }
  return out;
}

/** Whether screen point `at` may be within `slackPx` of what is in box `i` of `boxes`: yes for one reaching behind the camera. */
function mayHold(boxes: Float64Array, i: number, at: { x: number; y: number }, toScreen: ToScreen, slackPx: number): boolean {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const p = toScreen(boxes[i * 6 + (c & 1 ? 3 : 0)] ?? 0, boxes[i * 6 + (c & 2 ? 4 : 1)] ?? 0, boxes[i * 6 + (c & 4 ? 5 : 2)] ?? 0);
    if (!p) return true;
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  return at.x >= x0 - slackPx && at.x <= x1 + slackPx && at.y >= y0 - slackPx && at.y <= y1 + slackPx;
}

/**
 * The ribbon of `ribbons` under screen point `at`, or the nearest within
 * `slackPx` of it, as an index, or -1. `positions` is what
 * `buildRouteLines` made of them, and `boxes` what `ribbonBoxes` did, so it is found where it is drawn, on a
 * hill or a bridge and however the camera is tilted.
 */
export function ribbonAt(ribbons: readonly TransitRibbon[], positions: Float32Array, boxes: Float64Array, at: { x: number; y: number }, toScreen: ToScreen, slackPx: number): number {
  let best = -1;
  let least = slackPx;
  let v = 0;
  for (const [i, ribbon] of ribbons.entries()) {
    let last: { x: number; y: number; half: number } | null = null;
    const n = ribbon.points.length / 3;
    if (!mayHold(boxes, i, at, toScreen, slackPx)) {
      v += n * 2;
      continue;
    }
    for (let k = 0; k < n; k++, v += 2) {
      const p = toScreen(positions[v * 3] ?? 0, positions[v * 3 + 1] ?? 0, positions[v * 3 + 2] ?? 0);
      const q = toScreen(positions[v * 3 + 3] ?? 0, positions[v * 3 + 4] ?? 0, positions[v * 3 + 5] ?? 0);
      const here = p && q ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, half: Math.hypot(p.x - q.x, p.y - q.y) / 2 } : null;
      if (here && last) {
        const dx = here.x - last.x;
        const dy = here.y - last.y;
        const len = dx * dx + dy * dy;
        const t = len < 1e-9 ? 0 : Math.min(1, Math.max(0, ((at.x - last.x) * dx + (at.y - last.y) * dy) / len));
        // How far outside the ribbon's edge the pointer is: below 0 on it.
        const off = Math.hypot(at.x - last.x - dx * t, at.y - last.y - dy * t) - (last.half + (here.half - last.half) * t);
        if (off < least) {
          least = off;
          best = i;
        }
      }
      last = here;
    }
  }
  return best;
}

/** The disc of `discs` under screen point `at`, or within `slackPx` of its edge, as an index, or -1. The last drawn wins where two overlap. `metresPerPixel` is what they were built at. */
export function discAt(discs: readonly StopDisc[], metresPerPixel: number, at: { x: number; y: number }, toScreen: ToScreen, slackPx: number): number {
  for (let i = discs.length - 1; i >= 0; i--) {
    const d = discs[i] as StopDisc;
    const y = d.y + TRANSIT_LOOK.disc.lift;
    const c = toScreen(d.x, y, d.z);
    if (!c || Math.abs(c.x - at.x) + Math.abs(c.y - at.y) > 400) continue;
    // A disc lies flat, so on a tilted screen it is an ellipse: its two half axes as the camera shows a metre each way.
    const e = toScreen(d.x + 1, y, d.z);
    const s = toScreen(d.x, y, d.z + 1);
    if (!e || !s) continue;
    const [ax, ay, bx, by] = [e.x - c.x, e.y - c.y, s.x - c.x, s.y - c.y];
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 1e-12) continue;
    const [px, py] = [at.x - c.x, at.y - c.y];
    const metres = Math.hypot((px * by - py * bx) / det, (ax * py - ay * px) / det);
    if (metres <= (d.radiusPx + slackPx) * metresPerPixel) return i;
  }
  return -1;
}
