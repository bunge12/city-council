// Geometry for the road tool's previews: a flat strip as wide as the road
// type, laid on the ground with a cross-section at most every
// `ROADS.sampleStep` metres like the real roads, and a disc where the road
// would meet another. A curved preview follows the true curve, with
// cross-sections close enough that each piece turns at most
// `ROADS.curves.surfaceTurn` radians, as the built road does. The parts that
// would be bridges get a narrower strip of their own colour on top. A shape
// that marks a bridge already built, as the bulldoze and upgrade tools draw
// (issue M1-13), is drawn at the deck's height, as the road is. No three.js
// here, so it can be tested in Node.
//
// A road the tool draws off the ground (M5-08) stands at its height: a deck
// with pillars down to the ground where it is above it, and, where it is
// below the ground, a dashed outline at its depth, with a mouth where it
// comes up to meet the ground. A ramp follows the surface heights the sim's
// `planRoad` gives in its profile, with a mark across the road where it
// starts and where it lands.

import {
  bridgeDeckHeight,
  bridgeDeckLevel,
  curveLength,
  heightAt,
  minRadius,
  quadPoint,
  type Quad,
  type Terrain,
} from "@city-council/sim";
import { ROADS, ROAD_PREVIEW } from "./config";
import { linearRgb, raisedPierStations, stations } from "./road-geometry";

/** How a preview is drawn: buildable, refused, sent and waiting for the sim, marked for the bulldozer, on a route, or outlining a block. */
export type PreviewLook = "ok" | "refused" | "pending" | "bulldoze" | "route" | "block";

/** A built bridge's deck, so its mark is drawn where the deck is: bank node heights and the type's slope limit. */
export interface PreviewDeck {
  hA: number;
  hB: number;
  grade: number;
}

/** A stretch of road in plan: from a to b, through a control point when curved. */
export interface PreviewSpanShape {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** The control point of a curved road, or null for a straight one. */
  control: { x: number; z: number } | null;
}

export interface PreviewShape extends PreviewSpanShape {
  /** Kerb to kerb, metres. */
  width: number;
  look: PreviewLook;
  /** Where the road would meet another road. */
  junctions: readonly { x: number; z: number }[];
  /** The parts that would be bridges. */
  bridges: readonly PreviewSpanShape[];
  /** Set when the shape marks a built bridge: the whole strip is drawn at its deck. */
  deck?: PreviewDeck;
  /**
   * Set when the shape marks a road on another level (issue 22): metres
   * above the ground at its start and end, drawn evenly between.
   */
  raise?: { a: number; b: number };
  /**
   * A ramp's road surface from the sim's `planRoad` (M5-08): its height in
   * metres, not above the ground, `s` metres along from the shape's start.
   * Takes the place of the ground and `raise`.
   */
  profile?: readonly { s: number; height: number }[];
  /** Pillars down to the ground under the parts above it (M5-08). */
  pillars?: boolean;
  /** The parts below the ground drawn as a dashed outline, with a mouth where the road meets the ground (M5-08). */
  buried?: boolean;
  /** A mark across the road at each end of the shape: where a ramp starts and lands (M5-08). */
  rampMarks?: boolean;
  /** Arrows along the strip, pointing from its start to its end: the way a one-way of a pair runs (M5.6-10). */
  arrows?: boolean;
  /** Lines between the type's lanes, each `offset` metres left of the centre line looking from start to end (M5.6-07). */
  lanes?: readonly number[];
}

export interface PreviewArrays {
  positions: Float32Array;
  colours: Float32Array;
  indices: Uint32Array;
}

/** A stable text key for a list of shapes, so the mesh rebuilds only when one changes. */
export function previewKey(shapes: readonly PreviewShape[]): string {
  return shapes
    .map(
      (s) =>
        `${spanKey(s)},${s.width},${s.look},${s.deck ? `${s.deck.hA},${s.deck.hB},${s.deck.grade}` : "-"},${s.raise ? `${s.raise.a},${s.raise.b}` : "-"},` +
        `${s.profile ? s.profile.map((p) => `${p.s}:${p.height}`).join(" ") : "-"},${s.pillars ? 1 : 0}${s.buried ? 1 : 0}${s.rampMarks ? 1 : 0}${s.arrows ? 1 : 0},${s.lanes?.join(" ") ?? "-"};` +
        `${s.junctions.map((j) => `${j.x},${j.z}`).join(";")};${s.bridges.map(spanKey).join(";")}`,
    )
    .join("|");
}

function spanKey(s: PreviewSpanShape): string {
  return `${s.ax},${s.az},${s.bx},${s.bz},${s.control ? `${s.control.x},${s.control.z}` : "-"}`;
}

/** A cross-section of a strip: its centre, the offset to its left edge, and how far along it is. */
interface Station {
  x: number;
  z: number;
  lx: number;
  lz: number;
  s: number;
}

export function buildPreviewGeometry(terrain: Terrain, shapes: readonly PreviewShape[]): PreviewArrays {
  const positions: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  const lift = ROAD_PREVIEW.lift;
  const deckLevel = bridgeDeckLevel(terrain.waterLevel);
  /** The deck of the shape being built, with its length, or null to lay it on the ground. */
  let deck: { d: PreviewDeck; length: number } | null = null;
  /** The raise of the shape being built, with its length, or null. */
  let raise: { a: number; b: number; length: number } | null = null;
  /** The ramp profile of the shape being built, or null. */
  let profile: readonly { s: number; height: number }[] | null = null;
  /**
   * The road surface `s` metres along the shape being built, at (x, z): on
   * the ground, its deck, raised, or its ramp's profile. The profile is the
   * centre line's, so off it the surface follows the ground across the
   * road from the centre at (cx, cz), as a raised deck does.
   */
  const surface = (x: number, z: number, s: number, cx = x, cz = z): number => {
    if (profile) return profileHeight(profile, s) + (cx === x && cz === z ? 0 : heightAt(terrain, x, z) - heightAt(terrain, cx, cz));
    let ground = deck ? bridgeDeckHeight(deck.d.hA, deck.d.hB, deck.length, s, deckLevel, deck.d.grade) : heightAt(terrain, x, z);
    if (raise) ground += raise.length > 0 ? raise.a + ((raise.b - raise.a) * s) / raise.length : raise.a;
    return ground;
  };
  /** A vertex at height `y`, the preview's lift added. */
  const point = (x: number, y: number, z: number, rgb: readonly [number, number, number]): number => {
    positions.push(x, y + lift, z);
    colours.push(rgb[0], rgb[1], rgb[2]);
    return positions.length / 3 - 1;
  };
  /** A vertex `s` metres along the shape being built, on its surface, across the road from (cx, cz) on its centre line. */
  const vertex = (x: number, z: number, rgb: readonly [number, number, number], extra = 0, s = 0, cx = x, cz = z): number =>
    point(x, surface(x, z, s, cx, cz) + extra, z, rgb);

  for (const shape of shapes) {
    const rgb = linearRgb(ROAD_PREVIEW.colours[shape.look]);
    const length = spanLength(shape);
    deck = shape.deck ? { d: shape.deck, length } : null;
    raise = shape.raise ? { ...shape.raise, length } : null;
    profile = shape.profile && shape.profile.length > 0 ? shape.profile : null;
    const cut = stationsOf(shape, shape.width);
    // Pillars first: the preview draws without a depth test, so what comes later lies over them.
    if (shape.pillars) pillarsOf(shape, cut, rgb);
    if (shape.buried) buriedStrip(cut, rgb);
    else fill(cut, rgb, 0);
    if (shape.rampMarks) rampMarksOf(cut, shape.width);
    if (shape.arrows) arrowsOf(cut, shape.width, length);
    if (shape.lanes) for (const offset of shape.lanes) laneLineOf(cut, offset);
    // The parts that would be bridges, over the strip in their own colour. Only a road on the ground has them, so they lie on it.
    const bridge = linearRgb(ROAD_PREVIEW.colours.bridge);
    for (const b of shape.bridges) fill(stationsOf(b, shape.width * ROAD_PREVIEW.bridgeScale), bridge, ROAD_PREVIEW.bridgeLift);
    junctionsOf(shape, length);
    deck = null;
    raise = null;
    profile = null;
  }

  /** The cross-sections of a strip from a to b, along the curve through the control point when there is one. */
  function stationsOf(span: PreviewSpanShape, width: number): Station[] {
    const half = width / 2;
    if (span.control) return curvedStations(span, span.control, half);
    const dx = span.bx - span.ax;
    const dz = span.bz - span.az;
    const length = Math.hypot(dx, dz);
    if (!(length > 0)) return [];
    const ux = dx / length;
    const uz = dz / length;
    // Left of the direction of travel, in plan.
    const lx = uz * half;
    const lz = -ux * half;
    return stations(span.ax, span.az, ux, uz, 0, length, ROADS.sampleStep).map((t) => ({ x: span.ax + ux * t, z: span.az + uz * t, lx, lz, s: t }));
  }

  /** Cross-sections along the quadratic curve from a through the control point to b. */
  function curvedStations(shape: PreviewSpanShape, c: { x: number; z: number }, half: number): Station[] {
    const q: Quad = { ax: shape.ax, az: shape.az, cx: c.x, cz: c.z, bx: shape.bx, bz: shape.bz };
    const length = curveLength(q.ax, q.az, q.cx, q.cz, q.bx, q.bz);
    if (!(length > 0)) return [];
    const radius = minRadius(q);
    const bend = Math.max(ROADS.curves.minPiece, radius * ROADS.curves.surfaceTurn);
    const pieces = Math.min(ROAD_PREVIEW.maxCurvePieces, Math.max(1, Math.ceil(length / Math.min(ROADS.sampleStep, bend))));
    // Distance along, from the polyline through the pieces, scaled to the curve's length for the deck height.
    let along = 0;
    let last = quadPoint(q, 0);
    const chords: number[] = [0];
    for (let i = 1; i <= pieces; i++) {
      const p = quadPoint(q, i / pieces);
      along += Math.hypot(p.x - last.x, p.z - last.z);
      chords.push(along);
      last = p;
    }
    const scale = along > 0 ? length / along : 0;
    const out: Station[] = [];
    for (let i = 0; i <= pieces; i++) {
      const t = i / pieces;
      const p = quadPoint(q, t);
      // The tangent, or the chord where the control point sits on an end.
      let tx = q.cx - q.ax + t * (q.ax - 2 * q.cx + q.bx);
      let tz = q.cz - q.az + t * (q.az - 2 * q.cz + q.bz);
      let tl = Math.hypot(tx, tz);
      if (tl < 1e-9) {
        tx = q.bx - q.ax;
        tz = q.bz - q.az;
        tl = Math.hypot(tx, tz) || 1;
      }
      out.push({ x: p.x, z: p.z, lx: (tz / tl) * half, lz: (-tx / tl) * half, s: (chords[i] ?? 0) * scale });
    }
    return out;
  }

  /** A filled strip through the cross-sections, on the surface. */
  function fill(cut: readonly Station[], rgb: readonly [number, number, number], extra: number): void {
    let previous: [number, number] | null = null;
    for (const c of cut) {
      const left = vertex(c.x + c.lx, c.z + c.lz, rgb, extra, c.s, c.x, c.z);
      const right = vertex(c.x - c.lx, c.z - c.lz, rgb, extra, c.s, c.x, c.z);
      if (previous) indices.push(previous[0], previous[1], left, previous[1], right, left);
      previous = [left, right];
    }
  }

  /** How far the surface is above the ground at a cross-section, metres: below it when negative. */
  function above(c: Station): number {
    return surface(c.x, c.z, c.s) - heightAt(terrain, c.x, c.z);
  }

  /**
   * A road that goes below the ground: filled where it is open to the sky,
   * a dashed outline of its edges at its depth where it is under the
   * ground, and a mouth where it goes from one to the other.
   */
  function buriedStrip(cut: readonly Station[], rgb: readonly [number, number, number]): void {
    const open: Station[] = [];
    for (let i = 0; i < cut.length; i++) {
      const c = cut[i] as Station;
      const hc = above(c);
      if (hc >= 0) open.push(c);
      const next = cut[i + 1];
      if (!next) break;
      const hn = above(next);
      if (hc >= 0 && hn >= 0) continue;
      // Where the road crosses the ground between the two, its mouth.
      if (hc >= 0 !== hn >= 0) {
        const k = hc / (hc - hn);
        const m = lerpStation(c, next, k);
        mouth(m);
        if (hc >= 0) open.push(m);
        fill(open, rgb, 0);
        open.length = 0;
        if (hn >= 0) open.push(m);
        dashes(hc < 0 ? c : m, hc < 0 ? m : next, rgb);
      } else dashes(c, next, rgb);
    }
    fill(open, rgb, 0);
  }

  /** The edges from cross-section a to b as dashes, `ROAD_PREVIEW.tunnel.dash` on and `gap` off, counted from the shape's start. */
  function dashes(a: Station, b: Station, rgb: readonly [number, number, number]): void {
    const { dash, gap, edge } = ROAD_PREVIEW.tunnel;
    const period = dash + gap;
    const from = a.s;
    const to = b.s;
    if (!(to > from)) return;
    for (let on = Math.floor(from / period) * period; on < to; on += period) {
      const s0 = Math.max(on, from);
      const s1 = Math.min(on + dash, to);
      if (s1 <= s0) continue;
      const p0 = lerpStation(a, b, (s0 - from) / (to - from));
      const p1 = lerpStation(a, b, (s1 - from) / (to - from));
      for (const side of [1, -1]) edgeDash(p0, p1, side, edge, rgb);
    }
  }

  /** One dash along the left (1) or right (-1) edge, `edge` metres wide, on the surface. */
  function edgeDash(p0: Station, p1: Station, side: number, edge: number, rgb: readonly [number, number, number]): void {
    const inner = (c: Station): [number, number] => {
      const half = Math.hypot(c.lx, c.lz) || 1;
      const k = (half - edge) / half;
      return [c.x + c.lx * side * k, c.z + c.lz * side * k];
    };
    const outer = (c: Station): [number, number] => [c.x + c.lx * side, c.z + c.lz * side];
    const a0 = outer(p0);
    const b0 = inner(p0);
    const a1 = outer(p1);
    const b1 = inner(p1);
    const v0 = vertex(a0[0], a0[1], rgb, 0, p0.s, p0.x, p0.z);
    const v1 = vertex(b0[0], b0[1], rgb, 0, p0.s, p0.x, p0.z);
    const v2 = vertex(a1[0], a1[1], rgb, 0, p1.s, p1.x, p1.z);
    const v3 = vertex(b1[0], b1[1], rgb, 0, p1.s, p1.x, p1.z);
    indices.push(v0, v1, v2, v1, v3, v2);
  }

  /** A tunnel's mouth: an upright frame across the road where it meets the ground. */
  function mouth(c: Station): void {
    const rgb = linearRgb(ROAD_PREVIEW.colours.mouth);
    const { height, post, scale } = ROAD_PREVIEW.tunnel.mouth;
    const g = heightAt(terrain, c.x, c.z);
    const kx = c.lx * scale;
    const kz = c.lz * scale;
    const half = Math.hypot(kx, kz) || 1;
    // Two posts at the sides and a lintel across the top, each a flat upright band.
    const band = (ax: number, az: number, bx: number, bz: number, y0: number, y1: number): void => {
      const v0 = point(ax, g + y0, az, rgb);
      const v1 = point(bx, g + y0, bz, rgb);
      const v2 = point(ax, g + y1, az, rgb);
      const v3 = point(bx, g + y1, bz, rgb);
      indices.push(v0, v1, v2, v1, v3, v2);
    };
    const inX = (kx / half) * post;
    const inZ = (kz / half) * post;
    band(c.x + kx, c.z + kz, c.x + kx - inX, c.z + kz - inZ, -lift, height);
    band(c.x - kx, c.z - kz, c.x - kx + inX, c.z - kz + inZ, -lift, height);
    band(c.x + kx, c.z + kz, c.x - kx, c.z - kz, height - post, height);
  }

  /** Pillars from the ground up to the road, where it stands at least `ROAD_PREVIEW.pillar.minHeight` above it, at most a pier spacing apart. */
  function pillarsOf(shape: PreviewShape, cut: readonly Station[], rgb: readonly [number, number, number]): void {
    const length = spanLength(shape);
    const { minHeight, widthShare, thickness, shade } = ROAD_PREVIEW.pillar;
    // Darker than the deck, so they read as standing under it.
    const post: [number, number, number] = [rgb[0] * shade, rgb[1] * shade, rgb[2] * shade];
    for (const s of raisedPierStations(length)) {
      const c = stationAt(cut, s);
      if (!c) continue;
      const g = heightAt(terrain, c.x, c.z);
      const top = surface(c.x, c.z, c.s);
      if (top - g < minHeight) continue;
      const half = Math.hypot(c.lx, c.lz) || 1;
      // Across the road, and along it.
      const ax = (c.lx / half) * (half * widthShare);
      const az = (c.lz / half) * (half * widthShare);
      const bx = (-c.lz / half) * (thickness / 2);
      const bz = (c.lx / half) * (thickness / 2);
      for (const [dx, dz] of [
        [ax, az],
        [bx, bz],
      ] as const) {
        const v0 = point(c.x + dx, g - lift, c.z + dz, post);
        const v1 = point(c.x - dx, g - lift, c.z - dz, post);
        const v2 = point(c.x + dx, top, c.z + dz, post);
        const v3 = point(c.x - dx, top, c.z - dz, post);
        indices.push(v0, v1, v2, v1, v3, v2);
      }
    }
  }

  /** A bar across the road at each end of a ramp, a little wider than the road and a little above it. */
  function rampMarksOf(cut: readonly Station[], width: number): void {
    const rgb = linearRgb(ROAD_PREVIEW.colours.ramp);
    const { depth, widthScale, lift: up } = ROAD_PREVIEW.rampMark;
    const first = cut[0];
    const last = cut[cut.length - 1];
    for (const c of [first, last]) {
      if (!c) continue;
      const half = Math.hypot(c.lx, c.lz) || 1;
      const kx = (c.lx / half) * (width / 2) * widthScale;
      const kz = (c.lz / half) * (width / 2) * widthScale;
      const ax = (-c.lz / half) * (depth / 2);
      const az = (c.lx / half) * (depth / 2);
      const y = surface(c.x, c.z, c.s) + up;
      const v0 = point(c.x + kx - ax, y, c.z + kz - az, rgb);
      const v1 = point(c.x - kx - ax, y, c.z - kz - az, rgb);
      const v2 = point(c.x + kx + ax, y, c.z + kz + az, rgb);
      const v3 = point(c.x - kx + ax, y, c.z - kz + az, rgb);
      indices.push(v0, v1, v2, v1, v3, v2);
    }
  }

  /** A line along the strip `offset` metres left of its centre line, between two lanes. */
  function laneLineOf(cut: readonly Station[], offset: number): void {
    const rgb = linearRgb(ROAD_PREVIEW.colours.arrow);
    const { width, lift: up } = ROAD_PREVIEW.laneLine;
    let previous: [number, number] | null = null;
    for (const c of cut) {
      const half = Math.hypot(c.lx, c.lz) || 1;
      const ux = c.lx / half;
      const uz = c.lz / half;
      const left = vertex(c.x + ux * (offset + width / 2), c.z + uz * (offset + width / 2), rgb, up, c.s, c.x, c.z);
      const right = vertex(c.x + ux * (offset - width / 2), c.z + uz * (offset - width / 2), rgb, up, c.s, c.x, c.z);
      // Both windings, as the arrows.
      if (previous) indices.push(previous[0], previous[1], left, previous[1], right, left, previous[0], left, previous[1], previous[1], left, right);
      previous = [left, right];
    }
  }

  /** Arrows along the strip, evenly spaced, each a triangle pointing the way the strip runs. */
  function arrowsOf(cut: readonly Station[], width: number, length: number): void {
    const rgb = linearRgb(ROAD_PREVIEW.colours.arrow);
    const { spacing, length: long, widthShare, lift: up } = ROAD_PREVIEW.arrow;
    const count = Math.max(1, Math.floor(length / spacing));
    for (let k = 0; k < count; k++) {
      const c = stationAt(cut, (length * (k + 0.5)) / count);
      if (!c) continue;
      const half = Math.hypot(c.lx, c.lz) || 1;
      // Forward is (-lz, lx) from the left offset; left is (lx, lz).
      const fx = (-c.lz / half) * (long / 2);
      const fz = (c.lx / half) * (long / 2);
      const kx = (c.lx / half) * (width * widthShare) / 2;
      const kz = (c.lz / half) * (width * widthShare) / 2;
      const y = surface(c.x, c.z, c.s) + up;
      const tip = point(c.x + fx, y, c.z + fz, rgb);
      const left = point(c.x - fx + kx, y, c.z - fz + kz, rgb);
      const right = point(c.x - fx - kx, y, c.z - fz - kz, rgb);
      // Both windings, so the arrow shows whichever way the material culls.
      indices.push(tip, left, right, tip, right, left);
    }
  }

  /** The junction markers, each on the road's surface where it is along the shape. */
  function junctionsOf(shape: PreviewShape, length: number): void {
    const marker = linearRgb(ROAD_PREVIEW.colours.junction);
    const radius = shape.width * ROAD_PREVIEW.junctionScale;
    for (const j of shape.junctions) {
      // Along the chord is near enough for a marker; on the ground it does not matter.
      const s = Math.min(length, Math.hypot(j.x - shape.ax, j.z - shape.az));
      disc(j.x, j.z, s, radius, marker);
    }
  }

  function disc(x: number, z: number, s: number, radius: number, rgb: readonly [number, number, number]): void {
    const sides = ROAD_PREVIEW.junctionSides;
    // A little higher than the strip, so the marker reads over it.
    const centre = vertex(x, z, rgb, ROAD_PREVIEW.junctionLift, s);
    const first = positions.length / 3;
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      vertex(x + Math.cos(a) * radius, z + Math.sin(a) * radius, rgb, ROAD_PREVIEW.junctionLift, s);
    }
    for (let k = 0; k < sides; k++) indices.push(centre, first + ((k + 1) % sides), first + k);
  }

  return {
    positions: new Float32Array(positions),
    colours: new Float32Array(colours),
    indices: new Uint32Array(indices),
  };
}

/** The cross-section `k` of the way from a to b. */
function lerpStation(a: Station, b: Station, k: number): Station {
  return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, lx: a.lx + (b.lx - a.lx) * k, lz: a.lz + (b.lz - a.lz) * k, s: a.s + (b.s - a.s) * k };
}

/** The cross-section `s` metres along, between the two either side of it, or null past the ends. */
function stationAt(cut: readonly Station[], s: number): Station | null {
  for (let i = 1; i < cut.length; i++) {
    const a = cut[i - 1] as Station;
    const b = cut[i] as Station;
    if (s >= a.s && s <= b.s) return lerpStation(a, b, b.s > a.s ? (s - a.s) / (b.s - a.s) : 0);
  }
  return null;
}

/** The height a ramp's profile gives `s` metres along it, straight between its samples and held at its ends. */
export function profileHeight(profile: readonly { s: number; height: number }[], s: number): number {
  const first = profile[0];
  if (!first) return 0;
  if (s <= first.s) return first.height;
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1] as { s: number; height: number };
    const b = profile[i] as { s: number; height: number };
    if (s <= b.s) return b.s > a.s ? a.height + ((b.height - a.height) * (s - a.s)) / (b.s - a.s) : b.height;
  }
  return (profile[profile.length - 1] as { s: number; height: number }).height;
}

/** Plan length of a span, along the curve when it has a control point. */
function spanLength(s: PreviewSpanShape): number {
  return s.control ? curveLength(s.ax, s.az, s.control.x, s.control.z, s.bx, s.bz) : Math.hypot(s.bx - s.ax, s.bz - s.az);
}
