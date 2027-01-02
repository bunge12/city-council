// A road's cross-section as the renderer draws it, from its row of slots
// (M5.6-03). The sim keeps each road type's row of 3 m slots, left to right
// looking along the road from its first node to its last (M5.6-01). Here the
// row becomes strips across the road, offsets from its centre line along the
// frame normal, which points right of A to B; the surfaces under them; and
// the lines painted between them. Any valid row draws with no code of its
// own, a row no built-in type has included.

import { ROAD_WIDTH_CLASSES, isLane, type LaneDirection, type RoadType, type SlotKind } from "@city-council/sim";
import { ROADS } from "./config";

/** One run of the row: a slot, or two halves of one kind side by side. `from` and `to` are offsets from the centre line, `from` the smaller. */
export interface Strip {
  kind: SlotKind;
  from: number;
  to: number;
  /** A lane's direction: forward runs A to B. Undefined for a bus lane, which no car drives in: its own is `bus`. */
  direction?: LaneDirection;
  /** A bus lane's direction (M6-02). */
  bus?: LaneDirection;
}

/** What a stretch of the road surface is drawn as: asphalt under lanes, shoulders, parking and sidewalks (the sidewalk stands on it), concrete for a median a whole slot wide, grass for a verge, and coloured asphalt for a bus lane and a bike lane (M6-02). */
export type StripSurface = "asphalt" | "median" | "verge" | "busLane" | "bikeLane";

/** Whether `surface` is something to drive or ride on, coloured or not: anything but a median or a verge. */
export function isPaved(surface: StripSurface): boolean {
  return surface !== "median" && surface !== "verge";
}

/** A stretch of surface across the road, neighbouring strips of one surface merged. */
export interface SurfaceBand {
  surface: StripSurface;
  from: number;
  to: number;
}

/** What a painted line marks: where the two directions meet, between lanes of one direction, the edge of the lanes, or the side of a bus or bike lane (M6-02). */
export type PaintRole = "centre" | "lane" | "edge" | "sideLane";

/** A painted line along a road: offset from the centre along the frame normal, which is to the right of A to B, paint, dashed or solid. */
export interface SlotPaint {
  offset: number;
  colour: "white" | "yellow";
  dashed: boolean;
  role: PaintRole;
}

const cache = new WeakMap<RoadType, Strip[]>();

/** The strips of a road of `type`, left to right looking from A to B. Neighbouring half slots of one kind make one strip, as they make one slot. */
export function stripsOf(type: RoadType): readonly Strip[] {
  const hit = cache.get(type);
  if (hit) return hit;
  const slot = ROAD_WIDTH_CLASSES.slotWidth;
  const total = type.slots.reduce((sum, s) => sum + (s.half ? slot / 2 : slot), 0);
  const out: Strip[] = [];
  let at = -total / 2;
  for (const s of type.slots) {
    const w = s.half ? slot / 2 : slot;
    const last = out[out.length - 1];
    if (isLane(s)) out.push({ kind: s.kind, from: at, to: at + w, direction: s.direction });
    else if (s.kind === "busLane") out.push({ kind: s.kind, from: at, to: at + w, bus: s.direction });
    else if (last && last.kind === s.kind && last.direction === undefined) last.to = at + w;
    else out.push({ kind: s.kind, from: at, to: at + w });
    at += w;
  }
  cache.set(type, out);
  return out;
}

function isLaneStrip(s: Strip | undefined): s is Strip & { direction: LaneDirection } {
  return s?.direction !== undefined;
}

/** Whether a strip is a bus lane or a bike lane (M6-02). */
function isSideLane(s: Strip): boolean {
  return s.kind === "busLane" || s.kind === "bikeLane";
}

/** Whether a line is painted where a bus or bike lane meets strip `s`: on anything paved, but not at a sidewalk's kerb. */
function paintedBeside(s: Strip): boolean {
  return s.kind !== "sidewalk" && isPaved(stripSurface(s));
}

/** Which side of every lane strip `at` of `strips` is on: -1 left of them, 1 right. A bus or bike lane is never among them (the sim's `checkSlotRow`). */
function outerSide(strips: readonly Strip[], at: number): -1 | 1 {
  return at < strips.findIndex(isLaneStrip) ? -1 : 1;
}

/** The raised kerb strips along a road of `type` (M6-02), as the offsets of their two edges: on the cars' side of each protected bike lane, inside it, where what is beside it is paved. */
export function bikeKerbs(type: RoadType): readonly { from: number; to: number }[] {
  const hit = kerbsCache.get(type);
  if (hit) return hit;
  const strips = stripsOf(type);
  const w = ROADS.sideLanes.kerbWidth;
  const out: { from: number; to: number }[] = [];
  strips.forEach((s, k) => {
    if (s.kind !== "bikeLane" || s.to - s.from < ROAD_WIDTH_CLASSES.slotWidth - 1e-9) return;
    const side = outerSide(strips, k);
    const beside = strips[k - side];
    if (!beside || !paintedBeside(beside)) return;
    out.push(side > 0 ? { from: s.from, to: s.from + w } : { from: s.to - w, to: s.to });
  });
  kerbsCache.set(type, out);
  return out;
}

const kerbsCache = new WeakMap<RoadType, readonly { from: number; to: number }[]>();

/** A bus lane or a bike lane as its marks are painted in it (M6-02): the middle and the width of what its kerb leaves, and the way its traffic runs. */
export interface SideLane {
  mark: "bus" | "bike";
  offset: number;
  width: number;
  direction: LaneDirection;
}

/** The bus and bike lanes across a road of `type`, left to right. A bike lane runs the way of the car lane nearest it, as the sim's `rowSideLanes` has it. */
export function sideLanes(type: RoadType): readonly SideLane[] {
  const hit = sideLanesCache.get(type);
  if (hit) return hit;
  const strips = stripsOf(type);
  const lanes = strips.filter(isLaneStrip);
  const kerbs = bikeKerbs(type);
  const out: SideLane[] = [];
  strips.forEach((s, k) => {
    if (!isSideLane(s)) return;
    const nearest = outerSide(strips, k) < 0 ? lanes[0] : lanes[lanes.length - 1];
    const direction = s.bus ?? nearest?.direction ?? "forward";
    const kerb = kerbs.find((e) => e.from >= s.from - 1e-9 && e.to <= s.to + 1e-9);
    const from = kerb && kerb.from === s.from ? kerb.to : s.from;
    const to = kerb && kerb.to === s.to ? kerb.from : s.to;
    out.push({ mark: s.kind === "busLane" ? "bus" : "bike", offset: (from + to) / 2, width: to - from, direction });
  });
  sideLanesCache.set(type, out);
  return out;
}

const sideLanesCache = new WeakMap<RoadType, readonly SideLane[]>();

/** What a strip's surface is drawn as. A median as wide as a whole slot is a kerbed strip of concrete; a half median is painted asphalt. */
export function stripSurface(s: Strip): StripSurface {
  if (s.kind === "verge" || s.kind === "busLane" || s.kind === "bikeLane") return s.kind;
  if (s.kind === "median" && s.to - s.from >= ROAD_WIDTH_CLASSES.slotWidth - 1e-9) return "median";
  return "asphalt";
}

/** The road's surface across it, as bands of one surface each, left to right. */
export function surfaceBands(type: RoadType): SurfaceBand[] {
  const out: SurfaceBand[] = [];
  for (const s of stripsOf(type)) {
    const surface = stripSurface(s);
    const last = out[out.length - 1];
    if (last && last.surface === surface) last.to = s.to;
    else out.push({ surface, from: s.from, to: s.to });
  }
  return out;
}

/** The colour, as hex, a band of `surface` takes on a road whose asphalt is `asphalt`. */
export function bandHex(surface: StripSurface, asphalt: number): number {
  if (surface === "asphalt") return asphalt;
  return ROADS.strips[surface];
}

/** Metres of sidewalk at the left (-1) or right (+1) edge of a road of `type`: its outermost strip when that is a sidewalk, 0 otherwise. */
export function edgeSidewalk(type: RoadType, side: -1 | 1): number {
  const strips = stripsOf(type);
  const s = side < 0 ? strips[0] : strips[strips.length - 1];
  return s && s.kind === "sidewalk" ? s.to - s.from : 0;
}

/**
 * The lanes a car driving the way `forward` says may take, as offsets right of the centre line facing that way,
 * nearest the centre line first. On a one-way that is left to right. A road with no lane that way, a one-way
 * driven against its lanes, gives its lanes as they lie facing that way.
 */
export function drivingOffsets(type: RoadType, forward: boolean): number[] {
  const lanes = stripsOf(type).filter(isLaneStrip);
  const want: LaneDirection = forward ? "forward" : "backward";
  const own = lanes.filter((s) => s.direction === want);
  const pick = own.length > 0 ? own : lanes;
  const sign = forward ? 1 : -1;
  return pick.map((s) => (sign * (s.from + s.to)) / 2).sort((a, b) => a - b);
}

/**
 * How far right of the centre line, facing the way it drives, a bus keeps (M6-14): the middle of the bus lane that
 * way, the one nearest the kerb of several, or else of the lane nearest the kerb.
 */
export function busOffset(type: RoadType, forward: boolean): number {
  const want: LaneDirection = forward ? "forward" : "backward";
  const own = stripsOf(type).filter((s) => s.bus === want);
  const sign = forward ? 1 : -1;
  if (own.length > 0) return Math.max(...own.map((s) => (sign * (s.from + s.to)) / 2));
  const lanes = drivingOffsets(type, forward);
  return lanes[lanes.length - 1] ?? 0;
}

/** The centre of each lane on a road of `type`, as offsets, left to right, with its direction. */
export function laneCentres(type: RoadType): { offset: number; direction: LaneDirection }[] {
  return stripsOf(type)
    .filter(isLaneStrip)
    .map((s) => ({ offset: (s.from + s.to) / 2, direction: s.direction }));
}

/** Whether every lane of a road of `type` runs one way, A to B. */
export function allForward(type: RoadType): boolean {
  return stripsOf(type).every((s) => s.direction !== "backward");
}

/**
 * The lines painted on a road of `type`, read from its row:
 * - between two lanes of one direction, a dashed white lane line;
 * - where the two directions meet lane to lane, the centre line: a double yellow on a road of four lanes or more,
 *   a dashed white one on a narrower road;
 * - beside a shoulder or a median, an edge line on that side of the lanes, yellow where it is on the traffic's left
 *   and white on its right (MUTCD 3B.06), on the shoulder or median just outside the lane;
 * - beside a parking lane, a solid white line on the parking lane's edge;
 * - between a bus lane or a bike lane and anything else paved, a solid white line on the bus or bike lane's edge
 *   (M6-02), dashed between two bus lanes. A protected bike lane has a kerb on its cars' side instead (`bikeKerbs`).
 * A lane against a sidewalk's kerb or a verge gets no line there.
 */
export function slotPaint(type: RoadType): SlotPaint[] {
  const m = ROADS.markings;
  const strips = stripsOf(type);
  const lanes = strips.filter(isLaneStrip).length;
  const out: SlotPaint[] = [];
  const w = m.width / 2;
  const kerbs = bikeKerbs(type);
  for (let k = 0; k + 1 < strips.length; k++) {
    const a = strips[k] as Strip;
    const b = strips[k + 1] as Strip;
    const x = a.to;
    if (isLaneStrip(a) && isLaneStrip(b)) {
      if (a.direction === b.direction) out.push({ offset: x, colour: "white", dashed: true, role: "lane" });
      else if (lanes >= 4) {
        const o = m.doubleGap / 2 + w;
        out.push({ offset: x - o, colour: "yellow", dashed: false, role: "centre" }, { offset: x + o, colour: "yellow", dashed: false, role: "centre" });
      } else out.push({ offset: x, colour: "white", dashed: true, role: "centre" });
      continue;
    }
    if (isSideLane(a) || isSideLane(b)) {
      if (a.kind === "busLane" && b.kind === "busLane") out.push({ offset: x, colour: "white", dashed: true, role: "sideLane" });
      else if (paintedBeside(a) && paintedBeside(b) && !kerbs.some((e) => e.from === x || e.to === x)) {
        out.push({ offset: x + (isSideLane(b) ? w : -w), colour: "white", dashed: false, role: "sideLane" });
      }
      continue;
    }
    const lane = isLaneStrip(a) ? a : isLaneStrip(b) ? b : null;
    if (!lane) continue;
    const other = lane === a ? b : a;
    // Which way across the other strip lies from the lane, and whether that is the traffic's left.
    const outward = lane === a ? 1 : -1;
    const onLeft = outward < 0 === (lane.direction === "forward");
    if (other.kind === "shoulder" || other.kind === "median") {
      out.push({ offset: x + outward * w, colour: onLeft ? "yellow" : "white", dashed: false, role: "edge" });
    } else if (other.kind === "parking") {
      out.push({ offset: x + outward * w, colour: "white", dashed: false, role: "edge" });
    }
  }
  return out;
}

/** What stands along one side of a road (M5.6-03, street-props.ts): distances from its centre line out along that side. */
export interface Roadside {
  /** Where the sidewalk meets the road; on a side with no sidewalk, the outer edge of its outermost shoulder, or of its lanes. */
  kerb: number;
  /** The sidewalk's width at this edge, 0 for none. */
  sidewalk: number;
  /** The outermost verge on this side: its middle and its width. Null for none. */
  verge: { middle: number; width: number } | null;
  /** The middle of each row of parking on this side, a whole slot each, outermost first. */
  parking: number[];
}

/** The strips wholly on the left (-1) or right (+1) of the centre line, outermost first. */
function sideStrips(type: RoadType, side: -1 | 1): Strip[] {
  const on = stripsOf(type).filter((s) => (side > 0 ? s.from >= -1e-9 : s.to <= 1e-9));
  return side > 0 ? on.reverse() : on;
}

const sides = new WeakMap<RoadType, readonly [Roadside, Roadside]>();

/** What stands along the left (-1) or right (+1) side of a road of `type`, read from its row. */
export function roadside(type: RoadType, side: -1 | 1): Roadside {
  let both = sides.get(type);
  if (!both) {
    both = [readSide(type, -1), readSide(type, 1)];
    sides.set(type, both);
  }
  return both[side < 0 ? 0 : 1];
}

function readSide(type: RoadType, side: -1 | 1): Roadside {
  const slot = ROAD_WIDTH_CLASSES.slotWidth;
  const out = sideStrips(type, side);
  const far = (s: Strip) => (side > 0 ? s.to : -s.from);
  const near = (s: Strip) => (side > 0 ? s.from : -s.to);
  // The sidewalk as it is drawn: both sides at the narrower one's width (road-geometry.ts, `sidewalkWidth`).
  const sidewalk = Math.min(edgeSidewalk(type, -1), edgeSidewalk(type, 1));
  // With no sidewalk, the road's own edge is the first strip in from the edge that is not a verge.
  const edge = out.find((s) => s.kind !== "verge" && s.kind !== "sidewalk");
  const kerb = sidewalk > 0 ? type.width / 2 - sidewalk : edge ? far(edge) : 0;
  // A verge between the lanes and the edge: not one parting two lanes on this side, which is a median's place.
  const lanesFrom = Math.max(0, ...out.filter(isLaneStrip).map(far));
  const v = out.find((s) => s.kind === "verge" && near(s) >= lanesFrom - 1e-9);
  const verge = v ? { middle: (near(v) + far(v)) / 2, width: v.to - v.from } : null;
  const parking: number[] = [];
  for (const s of out.filter((s) => s.kind === "parking")) {
    const rows = Math.max(1, Math.round((s.to - s.from) / slot));
    for (let k = 0; k < rows; k++) parking.push(far(s) - (k + 0.5) * ((s.to - s.from) / rows));
  }
  return { kerb, sidewalk, verge, parking };
}

/** The rows of parking across a road of `type`, each as the offsets of its two edges, left to right: where its bay marks are painted. */
export function parkingRows(type: RoadType): readonly { from: number; to: number }[] {
  const hit = rowsCache.get(type);
  if (hit) return hit;
  const slot = ROAD_WIDTH_CLASSES.slotWidth;
  const out: { from: number; to: number }[] = [];
  for (const s of stripsOf(type)) {
    // Only a row wholly on one side of the centre line, as `roadside` parks cars in.
    if (s.kind !== "parking" || (s.from < -1e-9 && s.to > 1e-9)) continue;
    const rows = Math.max(1, Math.round((s.to - s.from) / slot));
    const w = (s.to - s.from) / rows;
    for (let k = 0; k < rows; k++) out.push({ from: s.from + k * w, to: s.from + (k + 1) * w });
  }
  rowsCache.set(type, out);
  return out;
}

const rowsCache = new WeakMap<RoadType, readonly { from: number; to: number }[]>();

/** Which way a car parked on the left (-1) or right (+1) of a road of `type` faces: with the lane nearest it, 1 for A to B. */
export function parkedFacing(type: RoadType, side: -1 | 1): 1 | -1 {
  const lanes = sideStrips(type, side).filter(isLaneStrip);
  const lane = lanes[0] ?? stripsOf(type).find(isLaneStrip);
  if (!lane) return side;
  return lane.direction === "forward" ? 1 : -1;
}

