// Geometry for the plans on the map (M5-04, PRD "Plan mode"): every item of
// every plan shown, as a dashed outline at the width it would have, at the
// level it would be built at, over a faint fill. A planned road and an
// upgrade take the plan colour; a road or building marked for removal the
// bulldoze orange. Built from the mirror's plans, by 500 m chunk, so a
// change to one item rebuilds only its chunk. No three.js here, so it can
// be tested in Node.

import {
  BUILD_LEVELS,
  CHUNKS_PER_SIDE,
  CHUNK_SIZE,
  ITEM_GEOM,
  ITEM_REF,
  ITEM_REMOVE_BUILDING,
  ITEM_REMOVE_ROAD,
  ITEM_ROAD,
  ITEM_UPGRADE,
  ROAD_TYPES,
  roadTypeOf,
  heightAt,
  isItem,
  levelOffset,
  quadPoint,
  segmentEnds,
  segmentQuad,
  subQuad,
  type PlanItemInput,
  type PlanView,
  type Quad,
  type RoadNetwork,
  type Terrain,
} from "@city-council/sim";
import { PLAN_OUTLINES } from "./config";
import { isRaised, linearRgb, liveRoadSegment, type RoadNet } from "./road-geometry";
import type { PreviewArrays } from "./road-preview-geometry";

/** What a plan item is. */
export type PlanOutlineKind = "road" | "upgrade" | "removeRoad" | "removeBuilding";

/** One plan item as it is drawn. */
export interface PlanOutline {
  /** The item's id and its plan's. */
  item: number;
  plan: number;
  kind: PlanOutlineKind;
  look: keyof typeof PLAN_OUTLINES.colours;
  /** The 500 m chunk the item's middle is in, which mesh it is drawn in. */
  chunk: number;
  /** A road's centre line, for every kind but a building removal. */
  quad: Quad | null;
  /** Kerb to kerb, metres. */
  width: number;
  /** Metres above the ground at its start and at its end: a road's level (issue 22). */
  raise: { a: number; b: number };
  /** A building removal's lot, x0, z0, ..., x3, z3, in order round it. */
  corners: readonly number[] | null;
}

const KINDS: Record<number, PlanOutlineKind> = {
  [ITEM_ROAD]: "road",
  [ITEM_UPGRADE]: "upgrade",
  [ITEM_REMOVE_ROAD]: "removeRoad",
  [ITEM_REMOVE_BUILDING]: "removeBuilding",
};

/** The lot of building `id` while it is the one built on tick `builtAt`, or null. */
export type LotOf = (id: number, builtAt: number) => readonly number[] | null;

function chunkAt(x: number, z: number): number {
  const clamp = (v: number) => Math.min(CHUNKS_PER_SIDE - 1, Math.max(0, Math.floor(v / CHUNK_SIZE)));
  return clamp(z) * CHUNKS_PER_SIDE + clamp(x);
}

function widthOf(net: RoadNet, type: number): number {
  return roadTypeOf(net as unknown as RoadNetwork, type)?.width ?? ROAD_TYPES[0]?.width ?? 10;
}

/**
 * Every item of the plans not in `hidden`, as it is drawn. An upgrade or a
 * removal follows the segment it names while that segment's ends are where
 * the player saw them, curve and all; once the road has changed under it,
 * the straight line between the ends it saw. A building removal is drawn
 * while the building stands, round its lot. The items in `selected`, picked
 * in the plan panel (M5-05), take the selected colour.
 */
export function planOutlines(plans: PlanView, net: RoadNet, hidden: readonly number[], lotOf: LotOf, selected: readonly number[] = []): PlanOutline[] {
  const out: PlanOutline[] = [];
  const skip = new Set(hidden);
  const picked = new Set(selected);
  for (let id = 0; id < plans.itemPlan.length; id++) {
    if (!isItem(plans, id)) continue;
    const plan = plans.itemPlan[id] ?? -1;
    if (skip.has(plan)) continue;
    const kind = KINDS[plans.itemKind[id] ?? 0];
    if (!kind) continue;
    const g = (k: number) => plans.itemGeom[id * ITEM_GEOM + k] ?? 0;
    const ref = (k: number) => plans.itemRef[id * ITEM_REF + k] ?? 0;
    const look = picked.has(id) ? "selected" : kind === "road" || kind === "upgrade" ? "road" : "remove";
    if (kind === "road") {
      const quad: Quad = { ax: g(0), az: g(1), cx: g(2), cz: g(3), bx: g(4), bz: g(5) };
      const mid = quadPoint(quad, 0.5);
      out.push({
        item: id,
        plan,
        kind,
        look,
        chunk: chunkAt(mid.x, mid.z),
        quad,
        width: widthOf(net, plans.itemType[id] ?? 0),
        raise: { a: levelOffset(plans.itemLevelA[id] ?? 0), b: levelOffset(plans.itemLevelB[id] ?? 0) },
        corners: null,
      });
      continue;
    }
    if (kind === "removeBuilding") {
      const corners = lotOf(ref(0), ref(4));
      if (!corners || corners.length < 8) continue;
      let x = 0;
      let z = 0;
      for (let k = 0; k < 8; k += 2) {
        x += (corners[k] ?? 0) / 4;
        z += (corners[k + 1] ?? 0) / 4;
      }
      out.push({ item: id, plan, kind, look, chunk: chunkAt(x, z), quad: null, width: 0, raise: { a: 0, b: 0 }, corners });
      continue;
    }
    // An upgrade or a road removal: the stretch [from, to] of the segment the player picked.
    const from = g(4);
    const to = g(5);
    const seg = ref(0);
    const ends = [g(0), g(1), g(2), g(3)];
    const live = liveRoadSegment(net, seg) && segmentEnds(net, seg).every((v, k) => v === ends[k]);
    const whole: Quad = live
      ? segmentQuad(net as unknown as RoadNetwork, seg)
      : { ax: g(0), az: g(1), cx: (g(0) + g(2)) / 2, cz: (g(1) + g(3)) / 2, bx: g(2), bz: g(3) };
    const quad = from === 0 && to === 1 ? whole : subQuad(whole, from, to);
    const mid = quadPoint(quad, 0.5);
    const raised = live && isRaised(net, seg);
    out.push({
      item: id,
      plan,
      kind,
      look,
      chunk: chunkAt(mid.x, mid.z),
      quad,
      width: widthOf(net, kind === "upgrade" ? (plans.itemType[id] ?? 0) : (plans.itemSeen[id] ?? 0)),
      raise: raised ? { a: levelOffset(net.segLevelA[seg] ?? 0), b: levelOffset(net.segLevelB[seg] ?? 0) } : { a: 0, b: 0 },
      corners: null,
    });
  }
  return out;
}

/**
 * Items that are not stored, an interchange draft's (M5.6-13), as they are
 * drawn: as `planOutlines` draws the same items once a plan holds them.
 * Each outline's item is its place in `items`, and its plan -1. A road's
 * centre line is its two ends and its control point, the middle of the
 * chord when it has none; a stretch to remove or upgrade follows its
 * segment's curve while the segment is where the item saw it.
 */
export function draftOutlines(items: readonly PlanItemInput[], net: RoadNet, look: PlanOutline["look"] = "road"): PlanOutline[] {
  const out: PlanOutline[] = [];
  const width = (id: string) => ROAD_TYPES.find((t) => t.id === id)?.width ?? ROAD_TYPES[0]?.width ?? 10;
  const level = (name: string | undefined) => levelOffset(BUILD_LEVELS[name ?? "ground"] ?? 0);
  items.forEach((item, i) => {
    if (item.kind === "road") {
      const c = item.control ?? { x: (item.from.x + item.to.x) / 2, z: (item.from.z + item.to.z) / 2 };
      const quad: Quad = { ax: item.from.x, az: item.from.z, cx: c.x, cz: c.z, bx: item.to.x, bz: item.to.z };
      const mid = quadPoint(quad, 0.5);
      out.push({ item: i, plan: -1, kind: "road", look, chunk: chunkAt(mid.x, mid.z), quad, width: width(item.type), raise: { a: level(item.levels?.[0]), b: level(item.levels?.[1]) }, corners: null });
      return;
    }
    if (item.kind === "removeBuilding") return;
    const seg = item.segment;
    const [ax, az, bx, bz] = item.ends;
    const live = liveRoadSegment(net, seg) && segmentEnds(net, seg).every((v, k) => v === item.ends[k]);
    const whole: Quad = live ? segmentQuad(net as unknown as RoadNetwork, seg) : { ax, az, cx: (ax + bx) / 2, cz: (az + bz) / 2, bx, bz };
    const [from, to] = item.section ?? [0, 1];
    const quad = from === 0 && to === 1 ? whole : subQuad(whole, from, to);
    const mid = quadPoint(quad, 0.5);
    const raised = live && isRaised(net, seg);
    out.push({
      item: i,
      plan: -1,
      kind: item.kind,
      look: item.kind === "removeRoad" ? "remove" : look,
      chunk: chunkAt(mid.x, mid.z),
      quad,
      width: width(item.kind === "upgrade" ? item.type : item.seen),
      raise: raised ? { a: levelOffset(net.segLevelA[seg] ?? 0), b: levelOffset(net.segLevelB[seg] ?? 0) } : { a: 0, b: 0 },
      corners: null,
    });
  });
  return out;
}

/** Centre-line distances closer than this, metres, count as the same: an item and a stretch of it are sampled apart. */
const SAME_LINE = 0.25;

/**
 * The item of plan `plan`, or of any plan when `plan` is null, drawn under
 * ground point (x, z), or -1: one whose road, kerb to kerb and `slack`
 * metres more, or whose lot, the point is in or within `slack` of.
 *
 * An item the point is inside, kerb to kerb or in its lot, comes before one
 * it is only near. Among those it is inside: the nearest centre line, a lot
 * counting as on it; then the smaller outline, so a removal of a stretch is
 * found on that stretch over an upgrade of the whole road, whichever was
 * drawn first; then the one drawn last. Among those it is only near: the
 * one whose kerb or lot edge is nearest. Only items drawn can be picked, so
 * a hidden plan's cannot (M5-05, #513).
 */
export function planItemAt(outlines: readonly PlanOutline[], plan: number | null, x: number, z: number, slack: number): number {
  let best = -1;
  let bestInside = false;
  let bestNear = Infinity;
  let bestSize = Infinity;
  for (const o of outlines) {
    if (plan !== null && o.plan !== plan) continue;
    let inside: boolean;
    // Inside: how far from the centre line. Near: how far past the kerb or the lot's edge.
    let near: number;
    let size: number;
    if (o.quad) {
      // The curve lies inside the box of its three points: a point further than the reach from that box is not on it.
      const q = o.quad;
      const reach = o.width / 2 + slack;
      if (x < Math.min(q.ax, q.cx, q.bx) - reach || x > Math.max(q.ax, q.cx, q.bx) + reach || z < Math.min(q.az, q.cz, q.bz) - reach || z > Math.max(q.az, q.cz, q.bz) + reach) continue;
      const centre = distanceToQuad(q, x, z);
      const past = centre - o.width / 2;
      if (past > slack) continue;
      inside = past <= 0;
      near = inside ? centre : past;
      size = quadLength(q) * o.width;
    } else if (o.corners) {
      inside = insideLot(o.corners, x, z);
      near = inside ? 0 : distanceToRing(o.corners, x, z);
      if (near > slack) continue;
      size = lotArea(o.corners);
    } else continue;
    let better: boolean;
    if (best < 0 || inside !== bestInside) better = best < 0 || inside;
    else if (!inside) better = near <= bestNear;
    else if (Math.abs(near - bestNear) > SAME_LINE) better = near < bestNear;
    else better = size <= bestSize;
    if (better) {
      best = o.item;
      bestInside = inside;
      bestNear = near;
      bestSize = size;
    }
  }
  return best;
}

/** A road's length along its curve, in the same short pieces `distanceToQuad` measures by. */
function quadLength(q: Quad): number {
  const pieces = 24;
  let length = 0;
  let prev = quadPoint(q, 0);
  for (let i = 1; i <= pieces; i++) {
    const next = quadPoint(q, i / pieces);
    length += Math.hypot(next.x - prev.x, next.z - prev.z);
    prev = next;
  }
  return length;
}

/** A lot's area, square metres. */
function lotArea(c: readonly number[]): number {
  let twice = 0;
  for (let i = 0, j = 3; i < 4; j = i++) twice += (c[j * 2] ?? 0) * (c[i * 2 + 1] ?? 0) - (c[i * 2] ?? 0) * (c[j * 2 + 1] ?? 0);
  return Math.abs(twice) / 2;
}

/** How far (x, z) is from the line a to b. */
function distanceToLine(ax: number, az: number, bx: number, bz: number, x: number, z: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
  return Math.hypot(ax + dx * t - x, az + dz * t - z);
}

/** How far (x, z) is from a road's centre line, along the curve in short pieces. */
function distanceToQuad(q: Quad, x: number, z: number): number {
  const pieces = 24;
  let best = Infinity;
  let prev = quadPoint(q, 0);
  for (let i = 1; i <= pieces; i++) {
    const next = quadPoint(q, i / pieces);
    best = Math.min(best, distanceToLine(prev.x, prev.z, next.x, next.z, x, z));
    prev = next;
  }
  return best;
}

function insideLot(c: readonly number[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const xi = c[i * 2] ?? 0;
    const zi = c[i * 2 + 1] ?? 0;
    const xj = c[j * 2] ?? 0;
    const zj = c[j * 2 + 1] ?? 0;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function distanceToRing(c: readonly number[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0, j = 3; i < 4; j = i++) best = Math.min(best, distanceToLine(c[j * 2] ?? 0, c[j * 2 + 1] ?? 0, c[i * 2] ?? 0, c[i * 2 + 1] ?? 0, x, z));
  return best;
}

/** The outlines by chunk, each chunk's list in item order. */
export function outlinesByChunk(outlines: readonly PlanOutline[]): Map<number, PlanOutline[]> {
  const out = new Map<number, PlanOutline[]>();
  for (const o of outlines) {
    const list = out.get(o.chunk);
    if (list) list.push(o);
    else out.set(o.chunk, [o]);
  }
  return out;
}

/** A stable text key for a chunk's outlines, so its meshes rebuild only when one changes. */
export function outlinesKey(outlines: readonly PlanOutline[]): string {
  return outlines
    .map((o) => {
      const q = o.quad;
      const shape = q ? `${q.ax},${q.az},${q.cx},${q.cz},${q.bx},${q.bz}` : (o.corners ?? []).join(",");
      return `${o.item}:${o.look}:${o.width}:${o.raise.a},${o.raise.b}:${shape}`;
    })
    .join("|");
}

/** A chunk's plan meshes: the dashes and the faint fill under them. `dashes` counts the dashes, for tests. */
export interface PlanArrays {
  lines: PreviewArrays;
  fill: PreviewArrays;
  dashes: number;
}

interface Point {
  x: number;
  z: number;
  /** Metres above the ground: the level the road would be at. */
  up: number;
}

/** Builds a chunk's dashes and fill for `outlines`. */
export function buildPlanGeometry(terrain: Terrain, outlines: readonly PlanOutline[]): PlanArrays {
  const line = arrays();
  const fill = arrays();
  let dashes = 0;
  const height = (x: number, z: number, up: number) => Math.max(heightAt(terrain, x, z), terrain.waterLevel) + up + PLAN_OUTLINES.lift;

  for (const o of outlines) {
    const rgb = linearRgb(PLAN_OUTLINES.colours[o.look]);
    if (o.quad) {
      const centre = sampleQuad(o.quad, o.raise);
      const left: Point[] = [];
      const right: Point[] = [];
      const half = o.width / 2;
      centre.forEach((p, i) => {
        const prev = centre[Math.max(0, i - 1)] as Point;
        const next = centre[Math.min(centre.length - 1, i + 1)] as Point;
        let tx = next.x - prev.x;
        let tz = next.z - prev.z;
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl;
        tz /= tl;
        left.push({ x: p.x + tz * half, z: p.z - tx * half, up: p.up });
        right.push({ x: p.x - tz * half, z: p.z + tx * half, up: p.up });
      });
      // The fill, kerb to kerb.
      for (let i = 0; i < centre.length; i++) {
        const l = left[i] as Point;
        const r = right[i] as Point;
        vertex(fill, l.x, l.z, height(l.x, l.z, l.up), rgb);
        vertex(fill, r.x, r.z, height(r.x, r.z, r.up), rgb);
        if (i > 0) {
          const v = fill.positions.length / 3 - 4;
          fill.indices.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
        }
      }
      // The outline: both kerbs and the two ends, dashed.
      const first = [left[0] as Point, right[0] as Point];
      const last = [right[right.length - 1] as Point, left[left.length - 1] as Point];
      dashes += dashed(line, left, rgb, height);
      dashes += dashed(line, right, rgb, height);
      dashes += dashed(line, first, rgb, height);
      dashes += dashed(line, last, rgb, height);
      continue;
    }
    const c = o.corners;
    if (!c) continue;
    const ring: Point[] = [];
    for (let k = 0; k < 8; k += 2) ring.push({ x: c[k] ?? 0, z: c[k + 1] ?? 0, up: 0 });
    ring.push(ring[0] as Point);
    const base = fill.positions.length / 3;
    for (let k = 0; k < 4; k++) {
      const p = ring[k] as Point;
      vertex(fill, p.x, p.z, height(p.x, p.z, 0), rgb);
    }
    fill.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    dashes += dashed(line, ring, rgb, height);
  }
  return { lines: done(line), fill: done(fill), dashes };
}

/** Points along a quad curve no further apart than the sample step, with its raise spread evenly along it. */
function sampleQuad(q: Quad, raise: { a: number; b: number }): Point[] {
  const chord = Math.hypot(q.bx - q.ax, q.bz - q.az);
  const around = Math.hypot(q.cx - q.ax, q.cz - q.az) + Math.hypot(q.bx - q.cx, q.bz - q.cz);
  const pieces = Math.max(1, Math.min(400, Math.ceil(Math.max(chord, around) / PLAN_OUTLINES.sampleStep)));
  const out: Point[] = [];
  for (let i = 0; i <= pieces; i++) {
    const t = i / pieces;
    const p = quadPoint(q, t);
    out.push({ x: p.x, z: p.z, up: raise.a + (raise.b - raise.a) * t });
  }
  return out;
}

interface Building {
  positions: number[];
  colours: number[];
  indices: number[];
}

function arrays(): Building {
  return { positions: [], colours: [], indices: [] };
}

function done(b: Building): PreviewArrays {
  return { positions: new Float32Array(b.positions), colours: new Float32Array(b.colours), indices: new Uint32Array(b.indices) };
}

function vertex(b: Building, x: number, z: number, y: number, rgb: readonly [number, number, number]): void {
  b.positions.push(x, y, z);
  b.colours.push(rgb[0], rgb[1], rgb[2]);
}

/**
 * Dashes along a polyline: `dash` metres on, `gap` off, starting with a
 * dash, each a flat quad `lineWidth` wide. Returns how many it drew.
 */
function dashed(b: Building, points: readonly Point[], rgb: readonly [number, number, number], height: (x: number, z: number, up: number) => number): number {
  const { dash, gap, lineWidth } = PLAN_OUTLINES;
  let count = 0;
  // Whether a dash is being drawn, and how much of it, or of the gap, is left.
  let on = true;
  let left: number = dash;
  let started = false;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1] as Point;
    const q = points[i] as Point;
    const len = Math.hypot(q.x - p.x, q.z - p.z);
    if (!(len > 1e-9)) continue;
    let s = 0;
    while (s < len - 1e-9) {
      const step = Math.min(len - s, left);
      if (on) {
        if (!started) count++;
        started = true;
        quad(b, lerp(p, q, s / len), lerp(p, q, (s + step) / len), lineWidth, rgb, height);
      }
      s += step;
      left -= step;
      if (left <= 1e-9) {
        on = !on;
        left = on ? dash : gap;
        started = false;
      }
    }
  }
  return count;
}

function lerp(p: Point, q: Point, t: number): Point {
  return { x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t, up: p.up + (q.up - p.up) * t };
}

/** A flat quad from `p` to `q`, `width` wide. */
function quad(b: Building, p: Point, q: Point, width: number, rgb: readonly [number, number, number], height: (x: number, z: number, up: number) => number): void {
  const dx = q.x - p.x;
  const dz = q.z - p.z;
  const len = Math.hypot(dx, dz) || 1;
  const nx = (dz / len) * (width / 2);
  const nz = (-dx / len) * (width / 2);
  const base = b.positions.length / 3;
  for (const [x, z, up] of [
    [p.x + nx, p.z + nz, p.up],
    [p.x - nx, p.z - nz, p.up],
    [q.x + nx, q.z + nz, q.up],
    [q.x - nx, q.z - nz, q.up],
  ] as const) {
    vertex(b, x, z, height(x, z, up), rgb);
  }
  b.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
}
