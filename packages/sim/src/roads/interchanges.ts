// The interchange generator (M5.6-12, #823). It reads the roads at a point
// and returns an interchange as plan items: the ramps to build and, for a
// template that needs them, the stretches to cut back. It fits the roads the
// player drew, taking its directions and its angle from them, and it never
// returns a plan the sim would refuse: the items are rehearsed as plan mode
// rehearses them before they are returned (PRD, "A template becomes a plan").
//
// It is pure. It changes nothing in state, and uses only add, subtract,
// multiply, divide and `Math.sqrt` (CLAUDE.md rule 6): angles are compared
// through dot products, never worked out.
//
// The diamond is laid out as `diamondInterchange` lays out its fixed one,
// turned to the roads: with h the highway's direction as drawn and r the
// right of it, traffic going along h leaves the highway `leave` before the
// crossing and lands on the road on its right, and joins again `leave`
// after it from the same side. Traffic going against h does the same on the
// other side. Each ramp is drawn the way its traffic goes.
//
//              road
//               |
//        entry2 + exit2
//           /   |   \
//   ---- + ===========+ ----   highway, drawn left to right (h)
//           \   |   /
//        exit1  +  entry1
//               |

import interchangeBalance from "../../balance/interchanges.json" with { type: "json" };
import type { PlanItemInput } from "../plans/commands";
import { rehearseItemInputs } from "../plans/preview";
import type { SimState } from "../state";
import { ROAD_BUILD, ROAD_TYPES } from "./balance";
import { cosDegrees, snapToGrid, type BuildRoadPayload } from "./build";
import { BUILD_LEVELS, levelOffset } from "./levels";
import { planSection } from "./edit";
import { NETWORK_ROAD, curveLength, isNode, isSegment, segmentsAt, type RoadNetwork } from "./network";
import { isStraight, minRadius, nearestOnQuad, quadPoint, segmentQuad, subControl, type Quad } from "./curve";
import { NETWORKS_ROAD, roadIndexOf, segmentsInBox } from "./spatial";
import { roadTypeById, roadTypeOf } from "./types";

/** The interchange balance file, as the generator reads it. */
export interface InterchangeBalance {
  find: { radius: number };
  fit: { maxCosine: number; straightness: number; sampleStep: number; margin: number; throughRadius: number; jointCosine: number; jointDegrees: number; jointRadius: number; jointOffset: number; foldShare: number };
  diamond: { leave: number; land: number; departure: number; min: number; max: number };
  trumpet: {
    land: number;
    loopRadius: number;
    gap: number;
    clear: number;
    climbMargin: number;
    fan: number;
    slipFan: number;
    slipRun: { steep: number; shallow: number };
    pairReach: number;
    min: number;
    max: number;
  };
  cloverleaf: { loopRadius: number; fan: number; leg: number; gap: number; climbMargin: number; min: number; max: number };
  directionalT: { sweepRadius: number; gap: number; climbMargin: number; cornerShare: number };
  roundabout: { minRadius: number; maxRadius: number; radiusStep: number };
}

/** The lengths the generator lays templates out with (balance/interchanges.json). */
export const INTERCHANGE_BALANCE: InterchangeBalance = interchangeBalance;

/** The templates the generator knows. */
export type InterchangeTemplate = "diamond" | "trumpet" | "directionalT" | "cloverleaf";

/** The templates for a highway ending on another: the trumpet is the default. */
type TTemplate = "trumpet" | "directionalT";

/**
 * A diamond's four ramps. `1` is traffic going the way the highway was
 * drawn through the crossing, `2` traffic going against it. An exit leaves
 * the highway before the crossing; an entry joins it after.
 */
export const DIAMOND_RAMPS = ["exit1", "entry2", "entry1", "exit2"] as const;
export type DiamondRamp = (typeof DIAMOND_RAMPS)[number];

/**
 * A trumpet's four ramps, by the turn each carries. The near side of the
 * through highway is the side the ending highway is on. `nearExit` takes
 * traffic on the near side off onto the ending highway and `nearEntry` the
 * other way: the two slip ramps. `farExit` and `farEntry` do the same for
 * the far side, and cross the through highway: one is the loop, the other
 * the outer ramp round it.
 */
export const TRUMPET_RAMPS = ["nearExit", "nearEntry", "farExit", "farEntry"] as const;
export type TrumpetRamp = (typeof TRUMPET_RAMPS)[number];

/**
 * A cloverleaf's eight ramps, by quadrant: 1 is the quadrant clockwise
 * from the first highway as drawn, then on clockwise seen from above. A
 * quadrant's loop takes traffic leaving one highway round 270 degrees
 * onto the other, a left turn; its outer ramp, round the loop, takes the
 * other highway's traffic right onto the first.
 */
export const CLOVERLEAF_RAMPS = ["loop1", "outer1", "loop2", "outer2", "loop3", "outer3", "loop4", "outer4"] as const;
export type CloverleafRamp = (typeof CLOVERLEAF_RAMPS)[number];

/** What a player can change in a draft. Each is optional; the balance file gives the rest. */
export interface InterchangeOptions {
  /** The template, among those that fit. The first that fits if left out. */
  template?: InterchangeTemplate;
  /** How far from the crossing the ramps leave and join the highway, metres. */
  leave?: number;
  /** How far from the crossing the ramps land on the road, metres. */
  land?: number;
  /** The ramps to build, for a half interchange or one beside water. Every one if left out. */
  keep?: readonly (DiamondRamp | TrumpetRamp | CloverleafRamp)[];
  /**
   * A trumpet's loop: on the left or the right of the ending highway, seen
   * from it facing the junction. On the left, the loop takes the far side's
   * traffic off; on the right, it brings traffic on to the far side.
   */
  loop?: "left" | "right";
  /**
   * Whether a trumpet's two ramps across the through highway pass over or
   * under it. Left out, over for a highway on the ground and under for a
   * raised one, or the other where that one does not clear.
   */
  cross?: TrumpetCross;
  /**
   * A highway not yet built that ends on another at one level, as the road
   * tool would send it (M5.6-14's "Make interchange"). The generator drafts a
   * trumpet or a directional T where it ends, as if it stood, and puts it in
   * the draft as its first item, ending where the ramps meet it, in place of a
   * cut back: the junction is never built. The point drafted at is ignored.
   */
  road?: BuildRoadPayload;
}

/** Which way a trumpet's or a directional T's ramps cross the through highway. */
export type TrumpetCross = "over" | "under";

/** Where a highway ends on another at one level, as the generator read it. */
export interface InterchangeJunction {
  /** The junction node and its place. */
  node: number;
  x: number;
  z: number;
  /** The through highway's two segments at the junction, and its direction, a unit vector. */
  through: [number, number];
  hx: number;
  hz: number;
  /** The ending highway's segment at the junction, and its direction away from it. */
  ending: number;
  bx: number;
  bz: number;
  /** The level both are at. */
  level: number;
  /** For a highway not yet built (`InterchangeOptions.road`), its type; then `node` and `ending` are -1. */
  planned?: string;
}

/** Where a highway crosses a road, as the generator read it. */
export interface InterchangeCrossing {
  /** The crossing point. */
  x: number;
  z: number;
  /** The highway's segment at the crossing, and its direction as drawn there, a unit vector. */
  highway: number;
  hx: number;
  hz: number;
  /** The road's segment at the crossing, and its direction as drawn there. */
  road: number;
  sx: number;
  sz: number;
  /** Their levels. */
  highwayLevel: number;
  roadLevel: number;
}

/** A drafted interchange: the plan items to add, in the order to build them, and what they were drafted from. */
export interface InterchangeDraft {
  ok: true;
  template: InterchangeTemplate;
  /** The templates that fit at this point, the one drafted among them. */
  fits: InterchangeTemplate[];
  /** The crossing a diamond or a cloverleaf was drafted on (for a cloverleaf, `road` is the second highway), or the junction a trumpet was. */
  crossing?: InterchangeCrossing;
  junction?: InterchangeJunction;
  /** For a T: which way its ramps cross the through highway in this draft. */
  cross?: TrumpetCross;
  /** For a T: for each way across, null where it clears, or why it does not. */
  crosses?: Record<TrumpetCross, string | null>;
  /**
   * For a T: the loop side and the cut back it was laid out with. Where the
   * options leave them out and the generator's own do not fit, it tries the
   * loop on the other side and the shortest cut back (#968).
   */
  loop?: "left" | "right";
  land?: number;
  /** For a diamond: how far its ramps leave the highway and land on the road, the generator's own or, where those did not fit, shorter (#968). */
  leave?: number;
  items: PlanItemInput[];
  /** What each item is, for a label or a test's message. */
  names: string[];
}

export type InterchangeResult = InterchangeDraft | { ok: false; reason: string };

const LEVEL_NAMES: readonly string[] = (() => {
  const names: string[] = [];
  for (const [name, level] of Object.entries(BUILD_LEVELS)) names[level] = name;
  return names;
})();

/** The highway ramp type, whose curve limit a ramp's curve keeps to. */
const RAMP = ROAD_TYPES.find((t) => t.id === "highwayRamp") as (typeof ROAD_TYPES)[number];

/** How far a highway ramp must run to climb between levels named `a` and `b` at its steepest, metres: 47 m from the ground to elevated level 1 (M5-26). */
const climb = (a: string, b: string): number => Math.abs(levelOffset(BUILD_LEVELS[a] ?? 0) - levelOffset(BUILD_LEVELS[b] ?? 0)) / RAMP.maxSlope;

/**
 * Slack on the angle fit: roads drawn on the build grid at 60 degrees come
 * out a little under, and the PRD's limit is "about" 60 to 120.
 */
const COSINE_SLACK = 1e-3;

/** What readCrossing says where there is nothing to build an interchange on. */
const NO_HIGHWAY = "There is no highway here";
const NO_CROSSING = "No road crosses the highway here";

const refuse = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** Segment `seg`'s ends, as a straight chord from A to B. */
function chord(net: RoadNetwork, seg: number): { ax: number; az: number; bx: number; bz: number } {
  const a = net.segA[seg] ?? 0;
  const b = net.segB[seg] ?? 0;
  return { ax: net.nodeX[a] ?? 0, az: net.nodeZ[a] ?? 0, bx: net.nodeX[b] ?? 0, bz: net.nodeZ[b] ?? 0 };
}

/**
 * Where segments `a` and `b` cross, the crossing nearest (x, z) where a
 * curve crosses the other more than once, or null where they do not. Two
 * straight segments are their chords; a curve is walked as 32 chords, since
 * a curve's own chord can lie metres off the road (#930).
 */
function segmentsCross(net: RoadNetwork, a: number, b: number, x: number, z: number): { x: number; z: number } | null {
  const qa = segmentQuad(net, a);
  const qb = segmentQuad(net, b);
  if (isStraight(qa) && isStraight(qb)) return crossingOf(chord(net, a), chord(net, b));
  const pieces = (q: Quad) => {
    const n = isStraight(q) ? 1 : 32;
    const out: ReturnType<typeof chord>[] = [];
    let prev = quadPoint(q, 0);
    for (let k = 1; k <= n; k++) {
      const next = quadPoint(q, k / n);
      out.push({ ax: prev.x, az: prev.z, bx: next.x, bz: next.z });
      prev = next;
    }
    return out;
  };
  let best: { x: number; z: number } | null = null;
  let bestD2 = Infinity;
  const pb = pieces(qb);
  for (const p of pieces(qa)) {
    for (const q of pb) {
      const at = crossingOf(p, q);
      if (!at) continue;
      const d2 = (at.x - x) * (at.x - x) + (at.z - z) * (at.z - z);
      if (d2 < bestD2) {
        best = { x: at.x, z: at.z };
        bestD2 = d2;
      }
    }
  }
  return best;
}

/** Where chords p and q cross, as the place along p, or null where they do not. */
function crossingOf(p: ReturnType<typeof chord>, q: ReturnType<typeof chord>): { t: number; x: number; z: number } | null {
  const rx = p.bx - p.ax;
  const rz = p.bz - p.az;
  const sx = q.bx - q.ax;
  const sz = q.bz - q.az;
  const den = rx * sz - rz * sx;
  if (den === 0) return null;
  const qx = q.ax - p.ax;
  const qz = q.az - p.az;
  const t = (qx * sz - qz * sx) / den;
  const u = (qx * rz - qz * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, x: p.ax + t * rx, z: p.az + t * rz };
}

const kindOf = (net: RoadNetwork, seg: number) => roadTypeOf(net, net.segType[seg] ?? 0)?.kind;
const flatLevel = (net: RoadNetwork, seg: number) => (net.segLevelA[seg] === net.segLevelB[seg] ? (net.segLevelA[seg] ?? -1) : -1);

/**
 * The crossing of a highway and a road nearest (x, z), within the find
 * radius: a highway segment and a road segment whose lines cross on
 * different levels, each at one level there. Where a segment curves, the
 * crossing is where the curves cross, with their directions there.
 */
export function readCrossing(net: RoadNetwork, x: number, z: number): InterchangeCrossing | string {
  const r = INTERCHANGE_BALANCE.find.radius;
  const index = roadIndexOf(net);
  const near = segmentsInBox(index, x - r, z - r, x + r, z + r, NETWORKS_ROAD);
  const highways = near.filter((seg) => kindOf(net, seg) === "highway");
  if (highways.length === 0) return NO_HIGHWAY;
  const roads = near.filter((seg) => kindOf(net, seg) === "road");
  let best: InterchangeCrossing | null = null;
  let bestD2 = r * r;
  let sameLevel = false;
  for (const h of highways) {
    const hc = chord(net, h);
    for (const s of roads) {
      const sc = chord(net, s);
      const at = segmentsCross(net, h, s, x, z);
      if (!at) continue;
      const d2 = (at.x - x) * (at.x - x) + (at.z - z) * (at.z - z);
      if (d2 > bestD2) continue;
      const highwayLevel = flatLevel(net, h);
      const roadLevel = flatLevel(net, s);
      if (highwayLevel === roadLevel) {
        sameLevel = true;
        continue;
      }
      const hl = Math.sqrt((hc.bx - hc.ax) * (hc.bx - hc.ax) + (hc.bz - hc.az) * (hc.bz - hc.az));
      const sl = Math.sqrt((sc.bx - sc.ax) * (sc.bx - sc.ax) + (sc.bz - sc.az) * (sc.bz - sc.az));
      best = {
        x: at.x,
        z: at.z,
        highway: h,
        hx: (hc.bx - hc.ax) / hl,
        hz: (hc.bz - hc.az) / hl,
        road: s,
        sx: (sc.bx - sc.ax) / sl,
        sz: (sc.bz - sc.az) / sl,
        highwayLevel,
        roadLevel,
      };
      bestD2 = d2;
    }
  }
  if (best) return onCurves(net, best);
  if (sameLevel) return "The highway and the road meet on one level here: a diamond needs one to pass over the other";
  return NO_CROSSING;
}

/**
 * Why the roads of `kind` at `level` do not run straight along the line
 * through the crossing in direction (dx, dz), from `from` to `to` metres
 * along it, or null when they do: every `sampleStep`, a segment of that kind
 * lies within `straightness` of the line, and at that one level up to
 * `flat` metres from the crossing, where the ramps join it. Past that it
 * may climb, as the fixed diamond's highway does from its ramps' junctions.
 */
function straightProblem(net: RoadNetwork, c: { x: number; z: number }, dx: number, dz: number, from: number, to: number, flat: number, kind: string, level: number, what: string): string | null {
  const { straightness, sampleStep } = INTERCHANGE_BALANCE.fit;
  const index = roadIndexOf(net);
  const steps = Math.ceil((to - from) / sampleStep);
  for (let k = 0; k <= steps; k++) {
    const t = from + ((to - from) * k) / steps;
    const x = c.x + t * dx;
    const z = c.z + t * dz;
    if (x < 0 || z < 0) return `The ${what} runs off the map within the interchange`;
    let found = false;
    let otherLevel = false;
    for (const seg of segmentsInBox(index, Math.max(0, x - straightness), Math.max(0, z - straightness), x + straightness, z + straightness, NETWORKS_ROAD)) {
      if (!isSegment(net, seg) || net.segNetwork[seg] !== NETWORK_ROAD || kindOf(net, seg) !== kind) continue;
      const near = nearestOnQuad(segmentQuad(net, seg), x, z);
      if ((near.x - x) * (near.x - x) + (near.z - z) * (near.z - z) > straightness * straightness) continue;
      if (Math.abs(t) <= flat && flatLevel(net, seg) !== level) {
        otherLevel = true;
        continue;
      }
      found = true;
      break;
    }
    if (!found) return otherLevel ? `The ${what} changes level within the interchange` : `The ${what} is not straight for ${Math.round(Math.abs(t))} m from the crossing, which the interchange needs`;
  }
  return null;
}

/** A point snapped to the build grid. */
const point = (x: number, z: number) => ({ x: snapToGrid(x), z: snapToGrid(z) });

/** The diamond at crossing `c`, or why it does not fit. */
function diamond(state: SimState, c: InterchangeCrossing, options: InterchangeOptions): { items: PlanItemInput[]; names: string[] } | string {
  const net = state.roads;
  const d = INTERCHANGE_BALANCE.diamond;
  const { maxCosine, margin } = INTERCHANGE_BALANCE.fit;
  const leave = options.leave ?? d.leave;
  const land = options.land ?? d.land;
  for (const [name, v] of [
    ["leave", leave],
    ["land", land],
  ] as const) {
    if (!Number.isFinite(v) || v < d.min || v > d.max) return `A diamond's ramps ${name === "leave" ? "leave the highway" : "land on the road"} between ${d.min} and ${d.max} m from the crossing`;
  }
  if (roadTypeOf(net, net.segType[c.highway] ?? 0)?.oneWay) return "A diamond needs a two-way highway: half its ramps serve the other direction";
  // Ramps already at the crossing, as an interchange built there has: shorter ones would nest inside them (#968).
  // As far out as the generator's own diamond reaches, at most 60 degrees off square: another interchange along either road lies further.
  const rampNear = (seg: number, reach: number) =>
    [net.segA[seg] ?? -1, net.segB[seg] ?? -1].some(
      (node) =>
        isNode(net, node) &&
        Math.sqrt(((net.nodeX[node] ?? 0) - c.x) * ((net.nodeX[node] ?? 0) - c.x) + ((net.nodeZ[node] ?? 0) - c.z) * ((net.nodeZ[node] ?? 0) - c.z)) <= reach &&
        segmentsAt(net, node).some((g) => kindOf(net, g) === "highwayRamp"),
    );
  if (rampNear(c.highway, d.leave + d.land / 2 + margin) || rampNear(c.road, d.land + margin)) return "Ramps already join the highway or the road at this crossing";
  if (roadTypeOf(net, net.segType[c.road] ?? 0)?.oneWay) return "A diamond needs a two-way road under or over the highway";
  const up = LEVEL_NAMES[c.highwayLevel];
  const down = LEVEL_NAMES[c.roadLevel];
  if (up === undefined || down === undefined) return "A diamond's ramps cannot join a road at this level";
  const cos = c.hx * c.sx + c.hz * c.sz;
  if (cos > maxCosine + COSINE_SLACK || cos < -maxCosine - COSINE_SLACK) return "The highway and the road meet at less than 60 degrees: a diamond needs them to cross at 60 to 120";
  const shift = land * (cos < 0 ? -cos : cos);
  // A ramp that left the highway closer to the foot of its landing than the
  // shortest ramp would cross the road's line or the ramp on its other side.
  if (leave < shift + d.min) return `At this angle a diamond's ramps must leave the highway at least ${Math.ceil(shift + d.min)} m before their landing`;
  const reach = leave + shift + margin;
  // Either road may curve gently: the template is laid out straight and then carried along both (#930).
  const warp = crossingWarp(net, c, { x: c.hx, z: c.hz }, { x: c.sx, z: c.sz }, kindOf(net, c.road) ?? "road", ["highway", "road"]);
  const highwayProblem = warp
    ? centreProblem(warp.a, -reach, reach, leave + shift, c.highwayLevel, "highway")
    : straightProblem(net, c, c.hx, c.hz, -reach, reach, leave + shift, "highway", c.highwayLevel, "highway");
  if (highwayProblem) return highwayProblem;
  const roadProblem = warp
    ? centreProblem(warp.b, -(land + margin), land + margin, land, c.roadLevel, "road")
    : straightProblem(net, c, c.sx, c.sz, -(land + margin), land + margin, land, "road", c.roadLevel, "road");
  if (roadProblem) return roadProblem;

  // The road's landing on the right of the highway's direction, and on its
  // left. Each ramp leaves or joins the highway `leave` before or after the
  // foot of its landing on the highway's line, not the crossing, so at any
  // angle it has the shape it has at right angles, squeezed across by the
  // angle's sine: it never meets the road or the highway at a sharper angle
  // than the template allows.
  const side = c.sx * -c.hz + c.sz * c.hx > 0 ? 1 : -1;
  const at = (t: number) => point(c.x + t * c.hx, c.z + t * c.hz);
  const on = (u: number) => point(c.x + u * c.sx, c.z + u * c.sz);
  const right = on(side * land);
  const left = on(-side * land);
  // Near right angles the two feet are a few metres apart, too close for a
  // piece of highway between the ramps' junctions: both ramps of an end
  // then share one junction, as at right angles.
  const apart = 2 * land * (cos < 0 ? -cos : cos) >= ROAD_BUILD.minLength + ROAD_BUILD.mergeDistance;
  const rightFoot = apart ? side * land * cos : 0;
  const leftFoot = apart ? -side * land * cos : 0;
  // A ramp between highway point `h` and landing `s`: a curve that leaves
  // the highway `departure` across for each metre along and meets the road
  // square. Its control point is where those two lines cross. Where they
  // cross outside the ramp, it is straight.
  const curve = (h: { x: number; z: number }, s: { x: number; z: number }) => {
    const across = s.x - h.x;
    const acrossZ = s.z - h.z;
    // The highway's normal toward the landing, and the road's normal toward the highway point.
    const sideSign = acrossZ * c.hx - across * c.hz > 0 ? 1 : -1;
    const ux = c.hx * (along(h, s) > 0 ? 1 : -1);
    const uz = c.hz * (along(h, s) > 0 ? 1 : -1);
    const dx = ux + d.departure * sideSign * -c.hz;
    const dz = uz + d.departure * sideSign * c.hx;
    let nx = -c.sz;
    let nz = c.sx;
    if (nx * (h.x - s.x) + nz * (h.z - s.z) < 0) {
      nx = -nx;
      nz = -nz;
    }
    // h + a (dx, dz) = s + b (nx, nz), with a > 0 and b > 0 (b along the normal toward h).
    const den = dx * -nz + dz * nx;
    if (den === 0) return undefined;
    const a = (across * -nz + acrossZ * nx) / den;
    const b = (dx * acrossZ - dz * across) / den;
    if (!(a > 0 && b > 0)) return undefined;
    const q = point(h.x + a * dx, h.z + a * dz);
    // Too tight a curve for a ramp, where the landing is close to the highway: straight instead.
    if (minRadius({ ax: h.x, az: h.z, cx: q.x, cz: q.z, bx: s.x, bz: s.z }) < RAMP.minCurveRadius) return undefined;
    return q;
  };
  const along = (h: { x: number; z: number }, s: { x: number; z: number }) => (s.x - h.x) * c.hx + (s.z - h.z) * c.hz;
  const ramp = (from: { x: number; z: number }, to: { x: number; z: number }, levels: [string, string], exit: boolean): PlanItemInput => {
    const control = exit ? curve(from, to) : curve(to, from);
    return control ? { kind: "road", from, to, control, type: "highwayRamp", levels } : { kind: "road", from, to, type: "highwayRamp", levels };
  };
  const all: Record<DiamondRamp, PlanItemInput> = {
    exit1: ramp(at(rightFoot - leave), right, [up, down], true),
    entry2: ramp(left, at(leftFoot - leave), [down, up], false),
    entry1: ramp(right, at(rightFoot + leave), [down, up], false),
    exit2: ramp(at(leftFoot + leave), left, [up, down], true),
  };
  const keep = options.keep ?? DIAMOND_RAMPS;
  for (const name of keep) if (!(DIAMOND_RAMPS as readonly string[]).includes(name)) return `A diamond has no ramp "${String(name)}"`;
  const names = DIAMOND_RAMPS.filter((name) => keep.includes(name));
  if (names.length === 0) return "A diamond needs at least one ramp";
  const items = names.map((name) => all[name]);
  return warp ? warpItems(items, names, warp) : { items, names: [...names] };
}

/** A trumpet ramp's name in words, for a refusal. */
const TRUMPET_WORDS: Readonly<Record<string, string>> = {
  nearExit: "slip ramp off the through highway",
  nearEntry: "slip ramp onto the through highway",
  farExit: "ramp off the through highway's far side",
  farEntry: "ramp onto the through highway's far side",
  cut: "cut back of the ending highway",
  highway: "new highway",
};

/** The direction of segment `seg` away from node `node`, along its chord, a unit vector. */
export function awayFrom(net: RoadNetwork, seg: number, node: number): { x: number; z: number } {
  const c = chord(net, seg);
  const fromA = net.segA[seg] === node;
  const dx = fromA ? c.bx - c.ax : c.ax - c.bx;
  const dz = fromA ? c.bz - c.az : c.az - c.bz;
  const l = Math.sqrt(dx * dx + dz * dz);
  return { x: dx / l, z: dz / l };
}

/**
 * Where highway `road`, not yet built, would end on another at one level,
 * read as `readJunction` reads one that stands: the through highway is the
 * one its end lands on, within the build's merge distance, and the ending
 * highway's direction is the road's own leaving its end. Or why it is not
 * such a junction.
 */
export function readPlannedJunction(net: RoadNetwork, road: BuildRoadPayload): InterchangeJunction | string {
  const type = roadTypeById(net, road.type);
  if (!type || type.kind !== "highway") return "Only a highway ends on another in an interchange";
  const { from, to, control } = road;
  if (![from.x, from.z, to.x, to.z, control?.x ?? 0, control?.z ?? 0].every(Number.isFinite)) return "The new highway needs points with a finite x and z";
  const level = BUILD_LEVELS[road.toLevel ?? road.level ?? "ground"];
  if (level === undefined) return "The new highway ends at no level the game has";
  const r = ROAD_BUILD.mergeDistance;
  let best: { seg: number; t: number; x: number; z: number; d2: number } | null = null;
  for (const seg of segmentsInBox(roadIndexOf(net), to.x - r, to.z - r, to.x + r, to.z + r, NETWORKS_ROAD)) {
    if (kindOf(net, seg) !== "highway") continue;
    const near = nearestOnQuad(segmentQuad(net, seg), to.x, to.z);
    if (near.d2 > r * r || (best !== null && near.d2 >= best.d2)) continue;
    best = { seg, t: near.t, x: near.x, z: near.z, d2: near.d2 };
  }
  if (best === null) return "The new highway does not end on another highway";
  const { seg } = best;
  const q = segmentQuad(net, seg);
  // At a node the through highway is the two highways that meet there; along a segment, that segment both ways.
  const atEnd = (best.t <= 0 ? net.segA[seg] : best.t >= 1 ? net.segB[seg] : undefined) ?? -1;
  let through: [number, number] = [seg, seg];
  let x = best.x;
  let z = best.z;
  if (atEnd >= 0) {
    const at = segmentsAt(net, atEnd).filter((s) => net.segNetwork[s] === NETWORK_ROAD);
    if (at.length !== 2 || at.some((s) => kindOf(net, s) !== "highway")) return "The new highway does not end on a highway running through";
    through = [at[0] ?? seg, at[1] ?? seg];
    x = net.nodeX[atEnd] ?? x;
    z = net.nodeZ[atEnd] ?? z;
  }
  const levelThere = best.t <= 0.5 ? net.segLevelA[seg] : net.segLevelB[seg];
  if (net.segLevelA[seg] !== net.segLevelB[seg] || levelThere !== level) return "The new highway does not meet the other at its level";
  // The through highway's direction there, and the new one's leaving the junction.
  const tx = 2 * (1 - best.t) * (q.cx - q.ax) + 2 * best.t * (q.bx - q.cx);
  const tz = 2 * (1 - best.t) * (q.cz - q.az) + 2 * best.t * (q.bz - q.cz);
  const h = norm(tx, tz);
  const back = control ?? from;
  const b = norm(back.x - to.x, back.z - to.z);
  if (!Number.isFinite(h.x) || !Number.isFinite(b.x)) return "The new highway does not end on another highway";
  return { node: -1, x, z, through, hx: h.x, hz: h.z, ending: -1, bx: b.x, bz: b.z, level, planned: road.type };
}

/**
 * The junction near (x, z) where a highway ends on another at one level, or
 * why there is none: a node with three highway segments and nothing else,
 * two of them running on through it, the third ending there.
 */
export function readJunction(net: RoadNetwork, x: number, z: number): InterchangeJunction | string {
  const r = INTERCHANGE_BALANCE.find.radius;
  const near = segmentsInBox(roadIndexOf(net), x - r, z - r, x + r, z + r, NETWORKS_ROAD);
  let best: InterchangeJunction | null = null;
  let bestD2 = r * r;
  let found = false;
  for (const seg of near) {
    for (const node of [net.segA[seg] ?? -1, net.segB[seg] ?? -1]) {
      if (!isNode(net, node)) continue;
      const nx = net.nodeX[node] ?? 0;
      const nz = net.nodeZ[node] ?? 0;
      const d2 = (nx - x) * (nx - x) + (nz - z) * (nz - z);
      if (d2 > bestD2 || (best !== null && best.node === node)) continue;
      const at: number[] = segmentsAt(net, node).filter((s) => net.segNetwork[s] === NETWORK_ROAD);
      if (at.length !== 3 || at.some((s) => kindOf(net, s) !== "highway")) continue;
      found = true;
      const level = (s: number) => (net.segA[s] === node ? net.segLevelA[s] : net.segLevelB[s]) ?? -1;
      if (at.some((s) => level(s) !== level(at[0] ?? 0))) continue;
      // The two that run on through: the pair most nearly opposite.
      const dirs = at.map((s) => awayFrom(net, s, node));
      let pair: [number, number] = [0, 1];
      let most = 2;
      for (let i = 0; i < 3; i++) {
        for (let j = i + 1; j < 3; j++) {
          const cos = (dirs[i]?.x ?? 0) * (dirs[j]?.x ?? 0) + (dirs[i]?.z ?? 0) * (dirs[j]?.z ?? 0);
          if (cos < most) {
            most = cos;
            pair = [i, j];
          }
        }
      }
      const end = 3 - pair[0] - pair[1];
      const h = dirs[pair[1]] ?? { x: 1, z: 0 };
      const b = dirs[end] ?? { x: 0, z: 1 };
      best = {
        node,
        x: nx,
        z: nz,
        through: [at[pair[0]] ?? 0, at[pair[1]] ?? 0],
        hx: h.x,
        hz: h.z,
        ending: at[end] ?? 0,
        bx: b.x,
        bz: b.z,
        level: level(at[0] ?? 0),
      };
      bestD2 = d2;
    }
  }
  if (best) return best;
  if (found) return "The highways meet on different levels here: a trumpet needs the ending highway to meet the other on its level";
  return "No highway ends on another here";
}

type Pt = { x: number; z: number };

/**
 * A through highway's centre line either way from a T's junction, sampled
 * about every two metres: the distance along it from the junction, negative
 * against the frame's `e`, and each sample's place, the level of the
 * segment it lies on and that segment's tightest curve radius. A T's ramps
 * are laid out along it, so a gently curved through highway takes them as a
 * straight one does (#930).
 */
interface CentreLine {
  s: number[];
  x: number[];
  z: number[];
  level: number[];
  radius: number[];
  /** Which side of the line the curve there turns toward: 1 the frame's n, -1 away from it, 0 straight. */
  turn: number[];
  /** The road's own centre line, where `x` and `z` round a joint's corner off (see `roundJoints`). */
  rx: number[];
  rz: number[];
  /** Whether the line stops, behind and ahead, at a corner too sharp to round off rather than at the road's end or the reach. */
  cornerEnds: [boolean, boolean];
}

/** How far each way from the junction a centre line is read: past the longest slip ramp's reach and its margin. */
const CENTRE_REACH = 1500;

/** A joint straighter than this, about a quarter of a degree, is no corner: the frame runs straight across it. */
const STRAIGHT_JOINT = 0.99999;

/** The radius of a quadratic's curve at `t`. */
function radiusAt(q: Quad, t: number): number {
  const ex = q.cx - q.ax;
  const ez = q.cz - q.az;
  const dx = q.ax - 2 * q.cx + q.bx;
  const dz = q.az - 2 * q.cz + q.bz;
  const cross = ex * dz - ez * dx;
  if (cross === 0) return ex * (q.bx - q.cx) + ez * (q.bz - q.cz) > 0 ? Infinity : 0;
  const vx = 2 * (ex + t * dx);
  const vz = 2 * (ez + t * dz);
  const speed = Math.sqrt(vx * vx + vz * vz);
  return (speed * speed * speed) / (4 * (cross < 0 ? -cross : cross));
}

/** Where a centre line is read from: a node with the two segments that run on through it, or a point on one segment (node -1, both the same). */
type CentreStart = Pick<InterchangeJunction, "node" | "x" | "z" | "through">;

/** A road's centre line through `j`, read `reach` each way, `e` the frame's way along it, following segments of kind `kind`. */
function centreLine(net: RoadNetwork, j: CentreStart, e: Pt, reach: number, kind = "highway"): CentreLine {
  const key = `${kind}|${j.node}|${j.x}|${j.z}|${j.through[0]}|${j.through[1]}|${e.x}|${e.z}|${reach}`;
  const kept = centreMemo?.get(key);
  if (kept) return kept;
  const line = readCentreLine(net, j, e, reach, kind);
  centreMemo?.set(key, line);
  return line;
}

/**
 * Centre lines read during one draftInterchange call, by where and how they
 * were read: its fallbacks lay several layouts out on one junction (#968).
 * Null between calls, since the network may change.
 */
let centreMemo: Map<string, CentreLine> | null = null;

function readCentreLine(net: RoadNetwork, j: CentreStart, e: Pt, reach: number, kind: string): CentreLine {
  const side = (sign: number): CentreLine & { joints: number[]; cornerEnd: boolean } => {
    const out: CentreLine & { joints: number[]; cornerEnd: boolean } = { s: [], x: [], z: [], level: [], radius: [], turn: [], rx: [], rz: [], cornerEnds: [false, false], joints: [], cornerEnd: false };
    const tangentAt = (q: Quad, t: number): Pt => ({ x: 2 * (1 - t) * (q.cx - q.ax) + 2 * t * (q.bx - q.cx), z: 2 * (1 - t) * (q.cz - q.az) + 2 * t * (q.bz - q.cz) });
    // Where the walk starts: the junction's place on a segment, and which end of it lies ahead.
    let seg: number;
    let t: number;
    let forward: boolean;
    const [s0, s1] = j.through;
    if (j.node < 0 && s0 === s1) {
      seg = s0;
      const q = segmentQuad(net, seg);
      t = nearestOnQuad(q, j.x, j.z).t;
      const d = tangentAt(q, t);
      forward = (d.x * e.x + d.z * e.z) * sign > 0;
    } else {
      // At a node, the one of the two whose way out of it runs `sign` along e.
      const leaving = (g: number): Pt => {
        const q = segmentQuad(net, g);
        const fromA = Math.abs(q.ax - j.x) + Math.abs(q.az - j.z) <= Math.abs(q.bx - j.x) + Math.abs(q.bz - j.z);
        const d = tangentAt(q, fromA ? 0 : 1);
        return fromA ? d : { x: -d.x, z: -d.z };
      };
      const l0 = leaving(s0);
      seg = (l0.x * e.x + l0.z * e.z) * sign > 0 ? s0 : s1;
      const q = segmentQuad(net, seg);
      forward = Math.abs(q.ax - j.x) + Math.abs(q.az - j.z) <= Math.abs(q.bx - j.x) + Math.abs(q.bz - j.z);
      t = forward ? 0 : 1;
    }
    let walked = 0;
    let px = j.x;
    let pz = j.z;
    for (let guard = 0; guard < 256 && walked < reach; guard++) {
      const q = segmentQuad(net, seg);
      const level = flatLevel(net, seg);
      // The way it turns walked toward +s: a left turn walked one way is a right turn the other. The frame's n is e turned left.
      const bend = (q.cx - q.ax) * (q.bz - q.cz) - (q.cz - q.az) * (q.bx - q.cx);
      const turn = Math.sign(bend) * (forward ? 1 : -1) * sign;
      const left = forward ? 1 - t : t;
      const steps = Math.max(1, Math.ceil((curveLength(q.ax, q.az, q.cx, q.cz, q.bx, q.bz) * left) / 2));
      for (let k = 1; k <= steps && walked < reach; k++) {
        const tk = forward ? t + (left * k) / steps : t - (left * k) / steps;
        const at = quadPoint(q, tk);
        const radius = radiusAt(q, tk);
        walked += Math.sqrt((at.x - px) * (at.x - px) + (at.z - pz) * (at.z - pz));
        px = at.x;
        pz = at.z;
        out.s.push(sign * walked);
        out.x.push(at.x);
        out.z.push(at.z);
        out.level.push(level);
        out.radius.push(radius);
        out.turn.push(turn);
      }
      // On through the node at its end: the highway segment that carries on straightest.
      const node = (forward ? net.segB[seg] : net.segA[seg]) ?? -1;
      if (!isNode(net, node)) break;
      const d = tangentAt(q, forward ? 1 : 0);
      const din = forward ? d : { x: -d.x, z: -d.z };
      let best = -1;
      let bestCos = 0;
      for (const g of segmentsAt(net, node)) {
        if (g === seg || net.segNetwork[g] !== NETWORK_ROAD || kindOf(net, g) !== kind) continue;
        const gq = segmentQuad(net, g);
        const fromA = net.segA[g] === node;
        const gd = tangentAt(gq, fromA ? 0 : 1);
        const out2 = fromA ? gd : { x: -gd.x, z: -gd.z };
        const l = Math.sqrt(out2.x * out2.x + out2.z * out2.z) * Math.sqrt(din.x * din.x + din.z * din.z);
        const cos = l > 0 ? (out2.x * din.x + out2.z * din.z) / l : 0;
        if (cos > bestCos) {
          bestCos = cos;
          best = g;
        }
      }
      // A joint sharper than a few degrees is a corner no ramp can follow: the line stops there.
      if (best >= 0 && bestCos < INTERCHANGE_BALANCE.fit.jointCosine) out.cornerEnd = true;
      if (best < 0 || bestCos < INTERCHANGE_BALANCE.fit.jointCosine) break;
      if (bestCos < STRAIGHT_JOINT) out.joints.push(sign * walked);
      forward = net.segA[best] === node;
      t = forward ? 0 : 1;
      seg = best;
    }
    return out;
  };
  const ahead = side(1);
  const behind = side(-1);
  const here = flatLevel(net, j.through[0]);
  const r0 = j.node < 0 ? radiusAt(segmentQuad(net, j.through[0]), nearestOnQuad(segmentQuad(net, j.through[0]), j.x, j.z).t) : Math.min(...j.through.map((g) => {
    const q = segmentQuad(net, g);
    return radiusAt(q, Math.abs(q.ax - j.x) + Math.abs(q.az - j.z) <= Math.abs(q.bx - j.x) + Math.abs(q.bz - j.z) ? 0 : 1);
  }));
  // At a node the two halves must carry on into each other, as at any joint: a corner there is a curve too tight for the ramps.
  const a1 = ahead.x.length > 0 ? norm((ahead.x[0] ?? 0) - j.x, (ahead.z[0] ?? 0) - j.z) : null;
  const b1 = behind.x.length > 0 ? norm(j.x - (behind.x[0] ?? 0), j.z - (behind.z[0] ?? 0)) : null;
  const bend = a1 !== null && b1 !== null ? a1.x * b1.x + a1.z * b1.z : 1;
  const corner = bend < INTERCHANGE_BALANCE.fit.jointCosine;
  const x = [...behind.x.reverse(), j.x, ...ahead.x];
  const z = [...behind.z.reverse(), j.z, ...ahead.z];
  const line: CentreLine = {
    s: [...behind.s.reverse(), 0, ...ahead.s],
    x,
    z,
    level: [...behind.level.reverse(), here, ...ahead.level],
    radius: [...behind.radius.reverse(), corner ? 0 : r0, ...ahead.radius],
    turn: [...behind.turn.reverse(), 0, ...ahead.turn],
    rx: [...x],
    rz: [...z],
    cornerEnds: [behind.cornerEnd, ahead.cornerEnd],
  };
  const joints = [...behind.joints, ...ahead.joints];
  if (!corner && bend < STRAIGHT_JOINT) joints.push(0);
  return joints.length > 0 ? roundJoints(line, joints) : line;
}

/**
 * Centre line `c` with each joint at `joints` (places along it) rounded
 * off: a road drawn as two pieces meeting at a small angle has a corner
 * there that no frame can carry ramps round, so the frame takes a curve
 * across it instead, a quadratic from `d` before the corner to `d` after
 * with the corner as its control. `d` gives a curve of fit.jointRadius where
 * that passes within fit.jointOffset of the corner, and is cut to that
 * offset where not, to half the way to the next joint and to what is left of
 * the line; the curve's own radius is what the checks read. A joint with no
 * room for a curve keeps its corner, read as a radius of 0. The road itself,
 * where a ramp meets it, stays in `rx` and `rz`.
 */
function roundJoints(c: CentreLine, joints: readonly number[]): CentreLine {
  const { jointRadius, jointOffset } = INTERCHANGE_BALANCE.fit;
  const x = [...c.x];
  const z = [...c.z];
  const radius = [...c.radius];
  const turn = [...c.turn];
  const sorted = [...joints].sort((a, b) => a - b);
  const first = c.s[0] ?? 0;
  const last = c.s[c.s.length - 1] ?? 0;
  const nearest = (sj: number): number => {
    let best = 0;
    for (let k = 1; k < c.s.length; k++) if (Math.abs((c.s[k] ?? 0) - sj) < Math.abs((c.s[best] ?? 0) - sj)) best = k;
    return best;
  };
  for (let i = 0; i < sorted.length; i++) {
    const sj = sorted[i] ?? 0;
    const before = alongCentre(c, sj - 4);
    const after = alongCentre(c, sj + 4);
    const at = alongCentre(c, sj);
    const cos = before && after ? before.tx * after.tx + before.tz * after.tz : 1;
    const cross = before && after ? before.tx * after.tz - before.tz * after.tx : 0;
    const sinHalf = Math.sqrt((1 - cos) / 2);
    // Legs of r tan(θ/2), a tenth longer since a quadratic is tightest at its middle; the middle passes d sin(θ/2) / 2 inside the corner.
    let d = (1.1 * jointRadius * (cross < 0 ? -cross : cross)) / (1 + cos);
    if (sinHalf > 0) d = Math.min(d, (2 * jointOffset) / sinHalf);
    d = Math.min(d, sj - first, last - sj);
    if (i > 0) d = Math.min(d, (sj - (sorted[i - 1] ?? 0)) / 2);
    if (i + 1 < sorted.length) d = Math.min(d, ((sorted[i + 1] ?? 0) - sj) / 2);
    const p0 = alongCentre(c, sj - d);
    const p2 = alongCentre(c, sj + d);
    if (!before || !after || !at || !p0 || !p2 || d < 2) {
      radius[nearest(sj)] = 0;
      continue;
    }
    const q: Quad = { ax: p0.x, az: p0.z, cx: at.x, cz: at.z, bx: p2.x, bz: p2.z };
    for (let k = 0; k < c.s.length; k++) {
      const s = c.s[k] ?? 0;
      if (s < sj - d || s > sj + d) continue;
      const u = (s - (sj - d)) / (2 * d);
      const p = quadPoint(q, u);
      x[k] = p.x;
      z[k] = p.z;
      radius[k] = Math.min(radius[k] ?? Infinity, radiusAt(q, u));
      turn[k] = Math.sign(cross);
    }
  }
  return { ...c, x, z, radius, turn };
}

/** Whether every sample of centre line `c` lies within a centimetre of the straight line through `j` along `e`, with no corner. */
function onLine(c: CentreLine, j: Pt, e: Pt): boolean {
  for (let k = 0; k < c.s.length; k++) if (Math.abs(((c.x[k] ?? 0) - j.x) * -e.z + ((c.z[k] ?? 0) - j.z) * e.x) > 0.01) return false;
  return c.radius.every((r) => r > 0);
}

/** The place `s` along centre line `c`, and the unit way along it there; null past either end. */
function alongCentre(c: CentreLine, s: number): { x: number; z: number; tx: number; tz: number } | null {
  const last = c.s.length - 1;
  if (last < 1 || s < (c.s[0] ?? 0) || s > (c.s[last] ?? 0)) return null;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if ((c.s[mid] ?? 0) <= s) lo = mid;
    else hi = mid;
  }
  const s0 = c.s[lo] ?? 0;
  const s1 = c.s[hi] ?? 0;
  const u = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
  const ax = c.x[lo] ?? 0;
  const az = c.z[lo] ?? 0;
  const dx = (c.x[hi] ?? 0) - ax;
  const dz = (c.z[hi] ?? 0) - az;
  const l = Math.sqrt(dx * dx + dz * dz);
  return { x: ax + u * dx, z: az + u * dz, tx: l > 0 ? dx / l : 0, tz: l > 0 ? dz / l : 0 };
}

/** A world point in a frame laid along centre line `c`: x along it, z across toward the frame's n. Null past its ends. */
function fromCentre(c: CentreLine, p: Pt, onRoad = true): Pt | null {
  if (onRoad && p.z === 0) {
    // On the line: on the road itself, not on a joint's rounding.
    const on = alongCentre({ ...c, x: c.rx, z: c.rz }, p.x);
    return on === null ? null : { x: on.x, z: on.z };
  }
  const at = alongCentre(c, p.x);
  if (at === null) return null;
  // The frame's n is e turned a quarter, the same way: e = (n.z, -n.x).
  return { x: at.x - p.z * at.tz, z: at.z + p.z * at.tx };
}

/** World point `w` in the frame laid along centre line `c`: its distance along the line from the junction and across it. */
function toCentre(c: CentreLine, w: Pt): Pt {
  let best = { s: 0, d2: Infinity, x: 0, z: 0, tx: 0, tz: 0 };
  for (let k = 0; k + 1 < c.s.length; k++) {
    const ax = c.x[k] ?? 0;
    const az = c.z[k] ?? 0;
    const dx = (c.x[k + 1] ?? 0) - ax;
    const dz = (c.z[k + 1] ?? 0) - az;
    const l2 = dx * dx + dz * dz;
    if (l2 === 0) continue;
    const u = Math.max(0, Math.min(1, ((w.x - ax) * dx + (w.z - az) * dz) / l2));
    const x = ax + u * dx;
    const z = az + u * dz;
    const d2 = (w.x - x) * (w.x - x) + (w.z - z) * (w.z - z);
    if (d2 < best.d2) {
      const l = Math.sqrt(l2);
      best = { s: (c.s[k] ?? 0) + u * ((c.s[k + 1] ?? 0) - (c.s[k] ?? 0)), d2, x, z, tx: dx / l, tz: dz / l };
    }
  }
  return { x: best.s, z: (w.x - best.x) * -best.tz + (w.z - best.z) * best.tx };
}

/**
 * Why ramp pieces laid out along centre line `c` would fold, or null: a
 * point on the inside of a curve must lie within half the curve's radius of
 * the line, or the frame squeezes the ramps there into kinks.
 */
function centreFolds(c: CentreLine, pieces: readonly Piece[]): string | null {
  for (const piece of pieces) {
    for (const p of piece.control ? [piece.from, piece.control, piece.to] : [piece.from, piece.to]) {
      if (p.z === 0) continue;
      // The sample nearest p along the line.
      let lo = 0;
      let hi = c.s.length - 1;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if ((c.s[mid] ?? 0) <= p.x) lo = mid;
        else hi = mid;
      }
      for (const k of [lo, hi]) {
        const turn = c.turn[k] ?? 0;
        if (turn === 0 || Math.sign(p.z) !== turn) continue;
        if (Math.abs(p.z) > INTERCHANGE_BALANCE.fit.foldShare * (c.radius[k] ?? Infinity)) return "The through highway curves too tightly toward the ramps on its inside for the interchange to fit";
      }
    }
  }
  return null;
}

/** Why ramps cannot follow road `what` round a corner sharper than a joint the frame rounds off. */
const cornerWords = (what: string): string => `The ${what} turns a corner of more than ${INTERCHANGE_BALANCE.fit.jointDegrees} degrees within the interchange, which its ramps cannot follow`;

/**
 * Why a T's ramps cannot join the through highway along centre line `c`
 * between `from` and `to` along it, or null when they can: it runs on that
 * far, on the junction's level up to `flat` from it, never tighter than
 * fit.throughRadius, and within the map.
 */
function centreProblem(c: CentreLine, from: number, to: number, flat: number, level: number, what = "through highway"): string | null {
  const first = c.s[0] ?? 0;
  const last = c.s[c.s.length - 1] ?? 0;
  if ((from < first && c.cornerEnds[0]) || (to > last && c.cornerEnds[1])) return cornerWords(what);
  if (from < first || to > last) return `The ${what} does not run on for ${Math.ceil(from < first ? -from : to)} m from the ${what === "through highway" ? "junction" : "crossing"}, which the interchange needs`;
  const tightest = INTERCHANGE_BALANCE.fit.throughRadius;
  for (let k = 0; k < c.s.length; k++) {
    const s = c.s[k] ?? 0;
    if (s < from || s > to) continue;
    if ((c.x[k] ?? 0) < 0 || (c.z[k] ?? 0) < 0) return `The ${what} runs off the map within the interchange`;
    if (Math.abs(s) <= flat && c.level[k] !== level) return `The ${what} changes level within the interchange`;
    if ((c.radius[k] ?? Infinity) === 0) return cornerWords(what);
    if ((c.radius[k] ?? Infinity) < tightest) return `The ${what} curves too tightly within the interchange: its ramps need a curve of at least ${tightest} m radius`;
  }
  return null;
}
/**
 * The two roads of a crossing laid along their centre lines (#930): a warp
 * that takes a point of a template laid out on two straight lines through
 * the crossing to where it goes when they curve. Near each road a point
 * moves with that road's frame (along it and square across it, as a T's
 * frame does), so ramps meet it as they would a straight one; between the
 * two the frames blend by distance. Null where both roads run straight for
 * the whole reach, so the template stays as it always was.
 */
/** How far off a road, in metres, a ramp piece's middle must lie, before the warp, to be held to its side of that road. */
const WARP_SIDE = 5;

interface CrossingWarp {
  a: CentreLine;
  b: CentreLine;
  /** The warped place of a point, unsnapped. */
  at: (p: Pt) => Pt | null;
  /** The same, with a point on a road's line kept on the rounded line rather than put on the road: for directions read across a joint. */
  frame: (p: Pt) => Pt | null;
  /** A point's offsets from the two straight lines, before the warp. */
  across: (p: Pt) => [number, number];
  /** What the two roads are called in a refusal. */
  what: [string, string];
}

/**
 * Crossing `c` moved to where its two roads' curves cross, with each road's
 * direction there, the way it was drawn. A crossing is read from the
 * segments' chords, which for a curve can lie metres off the road; a
 * template laid along the roads needs the point on both. Two straight
 * segments' chords are the roads, so the crossing comes back as it was.
 */
function onCurves(net: RoadNetwork, c: InterchangeCrossing): InterchangeCrossing {
  const qa = segmentQuad(net, c.highway);
  const qb = segmentQuad(net, c.road);
  if (isStraight(qa) && isStraight(qb)) return c;
  // Each projection onto one curve and then the other comes closer to where they cross.
  let x = c.x;
  let z = c.z;
  let ta = 0;
  let tb = 0;
  for (let k = 0; k < 40; k++) {
    const a = nearestOnQuad(qa, x, z);
    const b = nearestOnQuad(qb, a.x, a.z);
    ta = a.t;
    tb = b.t;
    x = b.x;
    z = b.z;
  }
  const way = (q: Quad, t: number, along: Pt): Pt => {
    const d = norm(2 * (1 - t) * (q.cx - q.ax) + 2 * t * (q.bx - q.cx), 2 * (1 - t) * (q.cz - q.az) + 2 * t * (q.bz - q.cz));
    return d.x * along.x + d.z * along.z < 0 ? { x: -d.x, z: -d.z } : d;
  };
  const h = way(qa, ta, { x: c.hx, z: c.hz });
  const r = way(qb, tb, { x: c.sx, z: c.sz });
  if (![x, z, h.x, h.z, r.x, r.z].every(Number.isFinite)) return c;
  return { ...c, x, z, hx: h.x, hz: h.z, sx: r.x, sz: r.z };
}

function crossingWarp(net: RoadNetwork, c: InterchangeCrossing, u: Pt, w: Pt, kindB: string, what: [string, string]): CrossingWarp | null {
  const startOf = (seg: number): CentreStart => ({ node: -1, x: c.x, z: c.z, through: [seg, seg] });
  const a = centreLine(net, startOf(c.highway), u, CENTRE_REACH, "highway");
  const b = centreLine(net, startOf(c.road), w, CENTRE_REACH, kindB);
  if (onLine(a, c, u) && onLine(b, c, w)) return null;
  const nA = { x: -u.z, z: u.x };
  const nB = { x: -w.z, z: w.x };
  const warped = (p: Pt, onRoad: boolean): Pt | null => {
    const rx = p.x - c.x;
    const rz = p.z - c.z;
    const dA = rx * nA.x + rz * nA.z;
    const dB = rx * nB.x + rz * nB.z;
    const d2 = dA * dA + dB * dB;
    if (d2 === 0) return { x: c.x, z: c.z };
    // Past a line's end (a road ending outside its own stretch of the template, which centreProblem checks) its frame is the straight one.
    const onA = fromCentre(a, { x: rx * u.x + rz * u.z, z: dA }, onRoad) ?? p;
    const onB = fromCentre(b, { x: rx * w.x + rz * w.z, z: dB }, onRoad) ?? p;
    // Wholly A's frame on A's line, B's on B's, and the blend's slope is nothing on each, so a ramp meets each road as laid out.
    const k = (dB * dB) / d2;
    return { x: k * onA.x + (1 - k) * onB.x, z: k * onA.z + (1 - k) * onB.z };
  };
  const across = (p: Pt): [number, number] => {
    const rx = p.x - c.x;
    const rz = p.z - c.z;
    return [rx * nA.x + rz * nA.z, rx * nB.x + rz * nB.z];
  };
  return { a, b, at: (p) => warped(p, true), frame: (p) => warped(p, false), across, what };
}

/** A quadratic or straight piece's point at `t`. */
function pieceAt(piece: Piece, t: number): Pt {
  const c = piece.control ?? { x: (piece.from.x + piece.to.x) / 2, z: (piece.from.z + piece.to.z) / 2 };
  const s = 1 - t;
  return { x: s * s * piece.from.x + 2 * s * t * c.x + t * t * piece.to.x, z: s * s * piece.from.z + 2 * s * t * c.z + t * t * piece.to.z };
}

/** A crossing template's items laid along warp `warp`: each road piece bent to follow it (see `bend`), each other item as it is. */
function warpItems(items: readonly PlanItemInput[], names: readonly string[], warp: CrossingWarp): { items: PlanItemInput[]; names: string[] } | string {
  const out: PlanItemInput[] = [];
  const outNames: string[] = [];
  const toWorld = (p: Pt): Pt | null => {
    const q = warp.at(p);
    return q === null ? null : point(q.x, q.z);
  };
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as PlanItemInput;
    const name = names[i] ?? "";
    if (item.kind !== "road") {
      out.push(item);
      outNames.push(name);
      continue;
    }
    const levels: [string, string] = [item.levels?.[0] ?? "ground", item.levels?.[1] ?? item.levels?.[0] ?? "ground"];
    const piece: Piece = { from: item.from, to: item.to, levels };
    if (item.control) piece.control = item.control;
    const pieces = bend(piece, toWorld, warp.frame, 0, true);
    if (pieces === null) return "The roads do not run on far enough for the interchange";
    // A ramp keeps to its side of each road. Where the two roads' frames disagree too much, as on a tight curve, the blend carries it across one.
    const side = warp.across(pieceAt(piece, 0.5));
    for (const laid of pieces) {
      for (const t of [0.25, 0.5, 0.75]) {
        const q = pieceAt(laid, t);
        const lines = [warp.a, warp.b];
        for (let l = 0; l < 2; l++) {
          const before = side[l] ?? 0;
          if (Math.abs(before) < WARP_SIDE) continue;
          const after = toCentre(lines[l] as CentreLine, q).z;
          if (Math.sign(after) !== Math.sign(before))
            return `The ${warp.what[l] ?? "road"} curves too tightly here: the interchange's ramps would cross it`;
        }
      }
    }
    for (const laid of pieces) {
      const road: PlanItemInput = { ...item, from: laid.from, to: laid.to, levels: laid.levels };
      if (laid.control) road.control = laid.control;
      else delete road.control;
      out.push(road);
      outNames.push(name);
    }
  }
  return { items: out, names: outNames };
}

/**
 * Why the far carriageway of a pair does not run `across` from centre line
 * `c` (negative: away from the frame's n) between `from` and `to` along it,
 * on `level` up to `flat` from the junction, or null when it does: every
 * `sampleStep`, a highway lies within `straightness` of that place.
 */
function besideProblem(net: RoadNetwork, c: CentreLine, across: number, from: number, to: number, flat: number, level: number): string | null {
  const { sampleStep, jointOffset } = INTERCHANGE_BALANCE.fit;
  // The near line may be rounded off at a joint up to jointOffset inside the road, and the far carriageway is measured from it.
  const straightness = INTERCHANGE_BALANCE.fit.straightness + jointOffset;
  const index = roadIndexOf(net);
  const steps = Math.ceil((to - from) / sampleStep);
  for (let k = 0; k <= steps; k++) {
    const t = from + ((to - from) * k) / steps;
    const at = fromCentre(c, { x: t, z: across });
    if (at === null) return "The near carriageway does not run on far enough for the interchange";
    // A highway within `straightness` of the place, on the junction's level where the ramps join it.
    let found = false;
    let otherLevel = false;
    for (const seg of segmentsInBox(index, Math.max(0, at.x - straightness), Math.max(0, at.z - straightness), at.x + straightness, at.z + straightness, NETWORKS_ROAD)) {
      if (!isSegment(net, seg) || net.segNetwork[seg] !== NETWORK_ROAD || kindOf(net, seg) !== "highway") continue;
      const near = nearestOnQuad(segmentQuad(net, seg), at.x, at.z);
      if ((near.x - at.x) * (near.x - at.x) + (near.z - at.z) * (near.z - at.z) > straightness * straightness) continue;
      if (Math.abs(t) <= flat && flatLevel(net, seg) !== level) {
        otherLevel = true;
        continue;
      }
      found = true;
      break;
    }
    if (!found) return otherLevel ? "The far carriageway changes level within the interchange" : `The far carriageway does not run beside the near one for ${Math.round(Math.abs(t))} m from the junction, which the interchange needs`;
  }
  return null;
}

/** One piece of a ramp, in the trumpet's own frame. */
interface Piece {
  from: Pt;
  to: Pt;
  control?: Pt;
  levels: [string, string];
}

const norm = (x: number, z: number): Pt => {
  const l = Math.sqrt(x * x + z * z);
  return { x: x / l, z: z / l };
};

/**
 * The levels a T's crossing ramps may take at `level`, over or under, the
 * nearest first, or why there are none. Every one clears the through
 * highway by at least `levels.clearance`: 7.5 m between surfaces from one
 * level to the next.
 */
function crossLevels(level: number, cross: TrumpetCross, noun: string): string[] | string {
  const name = LEVEL_NAMES[level];
  if (name === "tunnel") return `The highways meet in a tunnel: ${noun}'s ramps cannot cross a highway there`;
  const over: Record<string, string[]> = { ground: ["elevated1"], elevated1: ["elevated2"], elevated2: [] };
  const under: Record<string, string[]> = { ground: ["tunnel"], elevated1: ["ground"], elevated2: ["elevated1", "ground"] };
  const levels = name === undefined ? undefined : (cross === "over" ? over : under)[name];
  if (levels === undefined) return `${capitalFirst(noun)}'s ramps cannot cross a highway at this level`;
  if (levels.length === 0) return `Nothing is built above elevated level 2: ${noun}'s ramps can only pass under the highway`;
  return levels;
}

/** The way across a T's ramps take where the player has not chosen: over a highway on the ground, under a raised one. */
function defaultCross(level: number): TrumpetCross {
  return LEVEL_NAMES[level] === "ground" ? "over" : "under";
}

const capitalFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A highway not yet built, `road`, drawn only from its start to `land` back
 * from its end along it, where a trumpet's ramps meet it: the item, that
 * point, and the way the highway heads there, toward the junction. Its last
 * `land` metres are never built, so they may curve: the ramps are laid out
 * square to the through highway from that point, whichever way the drawn
 * highway reached the junction. A reason names "{noun}" for the template's
 * own name.
 */
function plannedStem(road: BuildRoadPayload, land: number): { item: PlanItemInput; end: Pt; heading: Pt } | string {
  const { from, to } = road;
  const control = road.control ?? { x: (from.x + to.x) / 2, z: (from.z + to.z) / 2 };
  const q: Quad = { ax: from.x, az: from.z, cx: control.x, cz: control.z, bx: to.x, bz: to.z };
  // Walked back from its end in steps of about a metre: the parameter `land` along it from there.
  const total = curveLength(q.ax, q.az, q.cx, q.cz, q.bx, q.bz);
  if (total < land + ROAD_BUILD.minLength) return `The new highway is too short for {noun}: it needs ${Math.ceil(land + ROAD_BUILD.minLength)} m`;
  const steps = Math.max(16, Math.ceil(total));
  let walked = 0;
  let t = 1;
  let prev = quadPoint(q, 1);
  for (let k = steps - 1; k >= 0; k--) {
    const next = quadPoint(q, k / steps);
    const d = Math.sqrt((next.x - prev.x) * (next.x - prev.x) + (next.z - prev.z) * (next.z - prev.z));
    if (walked + d >= land) {
      t = (k + (1 - (land - walked) / d)) / steps;
      break;
    }
    walked += d;
    t = k / steps;
    prev = next;
  }
  const at = quadPoint(q, t);
  const end = { x: snapToGrid(at.x), z: snapToGrid(at.z) };
  // The way it heads there: along the curve, toward its end.
  const heading = norm(2 * (1 - t) * (q.cx - q.ax) + 2 * t * (q.bx - q.cx), 2 * (1 - t) * (q.cz - q.az) + 2 * t * (q.bz - q.cz));
  if (!Number.isFinite(heading.x)) return "The new highway does not end on another highway";
  const item: PlanItemInput = { kind: "road", from: point(from.x, from.z), to: point(end.x, end.z), type: road.type, levels: [road.level ?? "ground", road.toLevel ?? road.level ?? "ground"] };
  if (road.control) {
    const c = subControl(q, 0, t);
    item.control = point(c.x, c.z);
  }
  return { item, end, heading };
}

/**
 * The trumpet at junction `j`, or why it does not fit.
 *
 * Laid out in a frame of its own: x along the through highway the way its
 * near-side traffic goes (the side the ending highway is on), z across it
 * toward the near side, the junction at the origin. With the loop on the
 * left, the far side's traffic leaves the through highway onto a loop that
 * turns right through 270 degrees beyond it, then crosses it to the ending
 * highway; traffic from the ending highway crosses beside the loop and
 * sweeps round its outside to join the far side. The near side has two
 * slip ramps. All four meet the ending highway where it is cut back to, a
 * lone highway end, so each joins the carriageway its traffic uses there
 * and no ramp leads into another. The loop on the right is the same
 * mirrored, with every ramp run the other way.
 *
 *          outer ramp
 *        .----------.
 *       /   .----.   \
 *      /   ( loop )   |
 *   ==+=====\====|===|=====+==  through highway, near-side traffic to the right
 *      \     \   |  /    /
 *       slip   \  | /  slip
 *               \ |/
 *                 +  where the ending highway is cut back to
 *                 |
 */
function trumpet(state: SimState, j: InterchangeJunction, options: InterchangeOptions, template: TTemplate, across: string): { items: PlanItemInput[]; names: string[] } | string {
  const net = state.roads;
  const what = template === "trumpet" ? "A trumpet" : "A directional T";
  const noun = template === "trumpet" ? "a trumpet" : "a directional T";
  const t = INTERCHANGE_BALANCE.trumpet;
  const { maxCosine, margin } = INTERCHANGE_BALANCE.fit;
  const leave = options.leave;
  const land = options.land ?? t.land;
  if (!Number.isFinite(land) || land < t.min || land > t.max) return `${what}'s ramps meet the ending highway between ${t.min} and ${t.max} m from the junction`;
  if (leave !== undefined && !(leave > 0 && Number.isFinite(leave))) return `${what}'s slip ramps leave the through highway a distance from the ending highway, in metres`;
  const oneWay = (s: number): boolean => roadTypeOf(net, net.segType[s] ?? 0)?.oneWay ?? false;
  if (j.ending >= 0 && oneWay(j.ending)) return `${what} needs a two-way ending highway: its ramps serve both directions`;
  const pair = j.through.map(oneWay);
  if (pair[0] !== pair[1]) return `The through highway changes between one-way and two-way at the junction: ${noun} needs it the same on both sides`;
  const cos = j.hx * j.bx + j.hz * j.bz;
  if (cos > maxCosine + COSINE_SLACK || cos < -maxCosine - COSINE_SLACK) return `The highways meet at less than 60 degrees: ${noun} needs them to meet at 60 to 120`;
  const flat = LEVEL_NAMES[j.level];
  if (flat === undefined) return `${what}'s ramps cannot cross a highway at this level`;

  // The frame: n across the through highway toward the ending one, e along it the way the near side's traffic goes.
  let n = { x: -j.hz, z: j.hx };
  if (n.x * j.bx + n.z * j.bz < 0) n = { x: -n.x, z: -n.z };
  const e = { x: n.z, z: -n.x };

  // A through highway built as a pair of one-way highways: the ending highway meets the near one, and the
  // ramps that serve the far side cross it to the far one, `far` metres beyond (M5.6-14).
  let far = 0;
  let farSeg = -1;
  if (pair[0]) {
    const found = farCarriageway(net, j, n, e, noun);
    if (typeof found === "string") return found;
    far = found.far;
    farSeg = found.seg;
  }
  // The frame is laid along the through highway's centre line, so the ramps follow a gentle curve.
  // On a pair the near carriageway's line carries the frame, and the far one runs beside it at `far`.
  const read = centreLine(net, j, e, CENTRE_REACH);
  // A through highway straight for the whole reach keeps the exact straight frame, so its drafts are what they always were.
  // One that stops at a corner too sharp to round off takes the curved frame's checks, which name the corner.
  const centre = read === null || (onLine(read, j, e) && !read.cornerEnds[0] && !read.cornerEnds[1]) ? null : read;
  // A corner too sharp to round off at the junction itself: said first, since every other check measures from a line that is not there.
  if (centre !== null && centre.radius[centre.s.indexOf(0)] === 0) return cornerWords("through highway");
  let toWorld = (p: Pt): Pt | null => {
    if (centre === null) return point(j.x + p.x * e.x + p.z * n.x, j.z + p.x * e.z + p.z * n.z);
    const w = fromCentre(centre, p);
    return w === null ? null : point(w.x, w.z);
  };
  // Whether a highway heading `head` at `at` meets the through highway as a T's highways meet, 60 to 120 degrees, measured against the through highway abreast of it.
  const meetsThrough = (at: Pt, head: Pt): boolean => {
    const t = centre === null ? null : alongCentre(centre, toCentre(centre, at).x);
    const there = (t?.tx ?? j.hx) * head.x + (t?.tz ?? j.hz) * head.z;
    return there <= maxCosine + COSINE_SLACK && there >= -maxCosine - COSINE_SLACK;
  };

  // Where the ending highway is cut back to: `land` along it, through any joints, cut where the plan's own cut would fall.
  // A highway not yet built is drawn only as far as that instead.
  const cut: PlanItemInput[] = [];
  let end: Pt | null = null;
  if (j.planned !== undefined) {
    const road = options.road;
    if (!road) return `${what} for a highway not yet built needs the highway`;
    if (roadTypeById(net, j.planned)?.oneWay) return `${what} needs two-way highways: its ramps serve both directions`;
    const drawn = plannedStem(road, land);
    if (typeof drawn === "string") return drawn.replace("{noun}", noun);
    // Where the ramps meet it, it must still head at the through highway as a T's highways meet: 60 to 120 degrees.
    if (!meetsThrough(drawn.end, drawn.heading)) return `The new highway must still head at the other at 60 to 120 degrees ${land} m before it, where ${noun}'s ramps meet it`;
    cut.push(drawn.item);
    end = drawn.end;
  }
  let node = j.node;
  let seg = j.ending;
  let travelled = 0;
  // The way the ending highway heads toward the junction where it is cut back to: the ramps meet it there.
  let heading: Pt | null = null;
  const toward = (g: number, t: number, toA: boolean): Pt => {
    const q = segmentQuad(net, g);
    const d = { x: 2 * (1 - t) * (q.cx - q.ax) + 2 * t * (q.bx - q.cx), z: 2 * (1 - t) * (q.cz - q.az) + 2 * t * (q.bz - q.cz) };
    return toA ? norm(-d.x, -d.z) : norm(d.x, d.z);
  };
  for (let guard = 0; guard < 64 && end === null; guard++) {
    const c = chord(net, seg);
    const length = Math.sqrt((c.bx - c.ax) * (c.bx - c.ax) + (c.bz - c.az) * (c.bz - c.az));
    const fromA = net.segA[seg] === node;
    const ends: [number, number, number, number] = [c.ax, c.az, c.bx, c.bz];
    const other = (fromA ? net.segB[seg] : net.segA[seg]) ?? -1;
    // Each stretch named with its own type: the walk may pass a joint into another highway type.
    const seen = roadTypeOf(net, net.segType[seg] ?? 0)?.id ?? "highway";
    // The ramps meet the kept highway at this node, so only that end of it need be on the junction's level.
    if (land - travelled < ROAD_BUILD.minLength && travelled > 0) {
      if ((fromA ? net.segLevelA[seg] : net.segLevelB[seg]) !== j.level) return "The ending highway changes level within the interchange";
      end = { x: net.nodeX[node] ?? 0, z: net.nodeZ[node] ?? 0 };
      heading = toward(seg, fromA ? 0 : 1, fromA);
      break;
    }
    if (flatLevel(net, seg) !== j.level) return "The ending highway changes level within the interchange";
    if (travelled + length >= land + ROAD_BUILD.minLength) {
      const u = (land - travelled) / length;
      const section: [number, number] = fromA ? [0, u] : [1 - u, 1];
      const plan = planSection(net, seg, section);
      if (typeof plan === "string") return `The ending highway cannot be cut back ${land} m from the junction: ${plan}`;
      const at = plan.cuts[0];
      if (at === undefined) return `The ending highway cannot be cut back ${land} m from the junction`;
      cut.push({ kind: "removeRoad", segment: seg, ends, seen, section });
      end = { x: at.x, z: at.z };
      heading = toward(seg, fromA ? u : 1 - u, fromA);
      break;
    }
    cut.push({ kind: "removeRoad", segment: seg, ends, seen });
    travelled += length;
    node = other;
    const next = isNode(net, node) ? segmentsAt(net, node).filter((s) => s !== seg) : [];
    if (next.length === 0) return `The ending highway is too short for ${noun}: it needs ${Math.ceil(land + ROAD_BUILD.minLength)} m`;
    if (next.length > 1 || kindOf(net, next[0] ?? 0) !== "highway") return `The ending highway has a junction ${Math.round(travelled)} m from the end, inside the ${template === "trumpet" ? "trumpet" : "directional T"}`;
    seg = next[0] ?? 0;
  }
  if (end === null) return `The ending highway is too short for ${noun}`;
  const P = centre === null ? { x: (end.x - j.x) * e.x + (end.z - j.z) * e.z, z: (end.x - j.x) * n.x + (end.z - j.z) * n.z } : toCentre(centre, end);
  {
    // Every ramp meets the ending highway exactly where it was cut back to, whatever the frame.
    const laidOut = toWorld;
    const meet = point(end.x, end.z);
    toWorld = (p: Pt): Pt | null => (Math.abs(p.x - P.x) < 1e-9 && Math.abs(p.z - P.z) < 1e-9 ? meet : laidOut(p));
  }

  const right = options.loop === "right";
  // The widest road the ramps across pass over: on a pair, either carriageway.
  const width = Math.max(...[...j.through, ...(farSeg >= 0 ? [farSeg] : [])].map((s) => roadTypeOf(net, net.segType[s] ?? 0)?.width ?? 0));
  const framed = right ? { x: -P.x, z: P.z } : P;
  const laid = template === "trumpet" ? trumpetFrame(framed, leave, flat, across, width, far > 0) : directionalFrame(framed, leave, flat, across, width, far > 0);
  if (typeof laid === "string") return laid;
  const ramps: Record<TrumpetRamp, Piece[]> = right
    ? {
        // Mirrored, each ramp run the other way: what took traffic off brings it on.
        nearExit: mirror(laid.nearEntry),
        nearEntry: mirror(laid.nearExit),
        farExit: mirror(laid.farEntry),
        farEntry: mirror(laid.farExit),
      }
    : laid;
  // On a pair, the far side's ramps move out to the far carriageway: every point on or past the near one's line, so
  // their turns keep their shape and only their straight runs across the near carriageway grow.
  if (far > 0) {
    const out = (p: Pt): Pt => (p.z <= 0 ? { x: p.x, z: p.z - far } : p);
    for (const name of ["farExit", "farEntry"] as const) {
      ramps[name] = ramps[name].map((p): Piece => {
        const moved: Piece = { from: out(p.from), to: out(p.to), levels: p.levels };
        if (p.control) moved.control = out(p.control);
        return moved;
      });
    }
  }

  // The highways must run straight and level through the footprint: on a pair, each carriageway where its ramps join it.
  const footprint = (line: number): { lo: number; hi: number } => {
    let lo = 0;
    let hi = 0;
    for (const pieces of Object.values(ramps)) {
      for (const piece of pieces) {
        for (const p of [piece.from, piece.to]) {
          if (Math.abs(p.z - line) > 1) continue;
          lo = Math.min(lo, p.x);
          hi = Math.max(hi, p.x);
        }
      }
    }
    return { lo, hi };
  };
  const near = footprint(0);
  const through =
    centre === null
      ? straightProblem(net, j, e.x, e.z, near.lo - margin, near.hi + margin, Math.max(-near.lo, near.hi), "highway", j.level, far > 0 ? "near carriageway" : "through highway")
      : centreProblem(centre, near.lo - margin, near.hi + margin, Math.max(-near.lo, near.hi), j.level, far > 0 ? "near carriageway" : "through highway") ?? centreFolds(centre, Object.values(ramps).flat());
  if (through) return through;
  if (far > 0) {
    const f = footprint(-far);
    const at = { x: j.x - far * n.x, z: j.z - far * n.z };
    const other = centre === null ? straightProblem(net, at, e.x, e.z, f.lo - margin, f.hi + margin, Math.max(-f.lo, f.hi), "highway", j.level, "far carriageway") : besideProblem(net, centre, -far, f.lo - margin, f.hi + margin, Math.max(-f.lo, f.hi), j.level);
    if (other) return other;
  }
  // A standing ending highway may curve inside the interchange, as a new one may: what is cut away is never kept (#930).
  // Where it is cut back to it must still head at the through highway as a T's highways meet.
  if (heading !== null && end !== null) {
    if (!meetsThrough(end, heading)) return `The ending highway must still head at the through highway at 60 to 120 degrees ${land} m from it, where ${noun}'s ramps meet it`;
  }

  const keep = options.keep ?? TRUMPET_RAMPS;
  for (const name of keep) if (!(TRUMPET_RAMPS as readonly string[]).includes(name)) return `${what} has no ramp "${String(name)}"`;
  const kept = TRUMPET_RAMPS.filter((name) => keep.includes(name));
  if (kept.length === 0) return `${what} needs at least one ramp`;
  const items: PlanItemInput[] = [...cut];
  const names: string[] = cut.map(() => (j.planned === undefined ? "cut" : "highway"));
  for (const name of kept) {
    for (const whole of ramps[name]) {
      const pieces = centre === null ? straightPiece(whole, toWorld) : bend(whole, toWorld, (p) => fromCentre(centre, p, false));
      if (pieces === null) return "The through highway does not run on far enough for the interchange";
      for (const piece of pieces) {
        const item: PlanItemInput = { kind: "road", from: piece.from, to: piece.to, type: "highwayRamp", levels: piece.levels };
        if (piece.control) item.control = piece.control;
        items.push(item);
        names.push(name);
      }
    }
  }
  return { items, names };
}

/**
 * A ramp's piece laid out in the world by `toWorld`, in world points: whole
 * where the frame bends little across it, and otherwise
 * halved in the frame until each half's middle lands within a metre of where
 * the frame puts it, at most three times. A piece that climbs stays whole,
 * as its halves would need a level between two. Null past the frame's ends.
 */
function bend(piece: Piece, toWorld: (p: Pt) => Pt | null, frame: (p: Pt) => Pt | null, depth = 0, keepEnds = false): Piece[] | null {
  const from = toWorld(piece.from);
  const to = toWorld(piece.to);
  const mapped = piece.control ? toWorld(piece.control) : undefined;
  if (from === null || to === null || mapped === null) return null;
  // The control where the piece's end directions, carried into the world, meet, so pieces that met smoothly in the frame still do.
  // Where the ends nearly line up the directions meet far off, a worse curve than the mapped control's: that one stands.
  const meet = mapped ? tangentsMeet(piece, from, to, frame) : null;
  const chord2 = (to.x - from.x) * (to.x - from.x) + (to.z - from.z) * (to.z - from.z);
  // A piece that climbs cannot be halved, so with `keepEnds` its end directions win wherever they meet: at a crossing the mapped control sits between two frames and would turn the ends.
  const near =
    meet !== null && mapped ? (keepEnds && piece.levels[0] !== piece.levels[1]) || (meet.x - mapped.x) * (meet.x - mapped.x) + (meet.z - mapped.z) * (meet.z - mapped.z) <= chord2 / 16 : false;
  const control = near ? meet : mapped;
  const laid: Piece = { from, to, levels: piece.levels };
  if (control) laid.control = control;
  if (depth >= 3 || piece.levels[0] !== piece.levels[1]) return [laid];
  const c = piece.control ?? { x: (piece.from.x + piece.to.x) / 2, z: (piece.from.z + piece.to.z) / 2 };
  const m = { x: (piece.from.x + 2 * c.x + piece.to.x) / 4, z: (piece.from.z + 2 * c.z + piece.to.z) / 4 };
  const wanted = toWorld(m);
  if (wanted === null) return null;
  const wc = control ?? { x: (from.x + to.x) / 2, z: (from.z + to.z) / 2 };
  const got = { x: (from.x + 2 * wc.x + to.x) / 4, z: (from.z + 2 * wc.z + to.z) / 4 };
  if ((got.x - wanted.x) * (got.x - wanted.x) + (got.z - wanted.z) * (got.z - wanted.z) <= 1) return [laid];
  const left = bend({ from: piece.from, control: { x: (piece.from.x + c.x) / 2, z: (piece.from.z + c.z) / 2 }, to: m, levels: piece.levels }, toWorld, frame, depth + 1, keepEnds);
  const right = bend({ from: m, control: { x: (c.x + piece.to.x) / 2, z: (c.z + piece.to.z) / 2 }, to: piece.to, levels: piece.levels }, toWorld, frame, depth + 1, keepEnds);
  return left === null || right === null ? null : [...left, ...right];
}

/** A ramp's piece laid out in a straight frame by `toWorld`, whole. Null past the frame's ends. */
function straightPiece(piece: Piece, toWorld: (p: Pt) => Pt | null): Piece[] | null {
  const from = toWorld(piece.from);
  const to = toWorld(piece.to);
  const control = piece.control ? toWorld(piece.control) : undefined;
  if (from === null || to === null || control === null) return null;
  const laid: Piece = { from, to, levels: piece.levels };
  if (control) laid.control = control;
  return [laid];
}

/**
 * Where piece `p`'s end directions meet once laid out by `frame`, unsnapped,
 * its ends at `from` and `to` in the world, or null where they do not meet
 * ahead of both ends. Each direction is carried by the frame at its end,
 * read over a 10 m step.
 */
function tangentsMeet(p: Piece, from: Pt, to: Pt, toWorld: (q: Pt) => Pt | null): Pt | null {
  const c = p.control;
  if (!c) return null;
  const way = (at: Pt, d: Pt, sign: number): Pt | null => {
    const l = Math.sqrt(d.x * d.x + d.z * d.z);
    if (l === 0) return null;
    const a = toWorld(at);
    const b = toWorld({ x: at.x + (sign * 10 * d.x) / l, z: at.z + (sign * 10 * d.z) / l });
    return a === null || b === null ? null : { x: sign * (b.x - a.x), z: sign * (b.z - a.z) };
  };
  const d0 = way(p.from, { x: c.x - p.from.x, z: c.z - p.from.z }, 1);
  const d1 = way(p.to, { x: p.to.x - c.x, z: p.to.z - c.z }, -1);
  if (d0 === null || d1 === null) return null;
  const den = d0.x * d1.z - d0.z * d1.x;
  if (Math.abs(den) < 1e-9) return null;
  const u = ((to.x - from.x) * d1.z - (to.z - from.z) * d1.x) / den;
  const v = -((to.x - from.x) * d0.z - (to.z - from.z) * d0.x) / den;
  if (!(u > 0) || !(v > 0)) return null;
  return point(from.x + u * d0.x, from.z + u * d0.z);
}

/** A ramp mirrored across the frame's z axis and run the other way. */
function mirror(pieces: readonly Piece[]): Piece[] {
  const m = (p: Pt): Pt => ({ x: -p.x, z: p.z });
  return pieces
    .map((p): Piece => {
      const out: Piece = { from: m(p.to), to: m(p.from), levels: [p.levels[1], p.levels[0]] };
      if (p.control) out.control = m(p.control);
      return out;
    })
    .reverse();
}

/**
 * A slip ramp between P and the through highway (z = 0), leaving P along
 * `f`, on the `side` of P (-1 for the exit to its left, 1 for the entry to
 * its right). Its curve turns at a corner on that line partway down from P,
 * and meets the through highway at 30 to 75 degrees. Returns where it meets
 * the through highway and its corner, `leave` from P's foot or, left out,
 * at 45 degrees from a corner halfway down; or the range `leave` may take.
 */
function slip(P: Pt, f: Pt, side: -1 | 1, leave: number | undefined): { s: number; k: Pt } | [number, number] {
  if (f.z >= 0) return [0, 0];
  const corner = (share: number): Pt => {
    const q = ((1 - share) * P.z) / -f.z;
    return { x: P.x + q * f.x, z: share * P.z };
  };
  if (leave === undefined) {
    const k = corner(0.5);
    return { s: k.x + side * k.z, k };
  }
  // How far along the through highway from the corner, as the run below it at 75 and at 30 degrees.
  const { steep, shallow } = INTERCHANGE_BALANCE.trumpet.slipRun;
  let lo = Infinity;
  let hi = -Infinity;
  for (const share of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    const k = corner(share);
    const run = leave - side * (k.x - P.x);
    if (run >= steep * k.z && run <= shallow * k.z) return { s: P.x + side * leave, k };
    lo = Math.min(lo, side * (k.x - P.x) + steep * k.z);
    hi = Math.max(hi, side * (k.x - P.x) + shallow * k.z);
  }
  return [lo, hi];
}

/**
 * A trumpet with its loop on the left, in its frame: the ending highway cut
 * back to P, running away from the junction along b; near-side traffic going
 * +x at level `flat`; the ramps across the through highway at `across`.
 * Ramp ends on the through highway that would fall too close to another
 * node there share it instead, as a diamond's do at right angles. Returns
 * why it cannot be laid out, if so.
 */
/**
 * How far beyond the near carriageway, along -n, the far one of a pair of
 * one-way highways runs, where the ending highway of junction `j` meets the
 * near one: the nearest one-way highway at the junction's level within
 * `pairReach`, carrying traffic against e as the near one carries it along:
 * that distance and the far one's segment there. Or why there is none.
 */
function farCarriageway(net: RoadNetwork, j: InterchangeJunction, n: Pt, e: Pt, noun: string): { far: number; seg: number } | string {
  for (const s of j.through) {
    const c = chord(net, s);
    if ((c.bx - c.ax) * e.x + (c.bz - c.az) * e.z <= 0) return `The one-way highway the ending highway meets carries traffic the wrong way for its side of the pair: ${noun} needs the carriageways the right way round`;
  }
  const reach = INTERCHANGE_BALANCE.trumpet.pairReach;
  const line = { ax: j.x, az: j.z, bx: j.x - reach * n.x, bz: j.z - reach * n.z };
  // The nearest that could be the far carriageway: a one-way highway at the junction's level, running against e.
  // A highway on another level, a two-way one or one running the same way, nearer, is passed over, not taken for it.
  let best: { t: number; seg: number } | null = null;
  let sameWay = false;
  for (const seg of segmentsInBox(roadIndexOf(net), Math.min(line.ax, line.bx), Math.min(line.az, line.bz), Math.max(line.ax, line.bx), Math.max(line.az, line.bz), NETWORKS_ROAD)) {
    if (j.through.includes(seg) || seg === j.ending || !isSegment(net, seg) || net.segNetwork[seg] !== NETWORK_ROAD || kindOf(net, seg) !== "highway") continue;
    if (!(roadTypeOf(net, net.segType[seg] ?? 0)?.oneWay ?? false) || flatLevel(net, seg) !== j.level) continue;
    // A curve is walked as 32 chords, its own chord can lie metres off it (#930); each hit read with the piece it is on.
    const q = segmentQuad(net, seg);
    const steps = isStraight(q) ? 1 : 32;
    let hit: { t: number } | null = null;
    let c = chord(net, seg);
    for (let k = 0, prev = quadPoint(q, 0); k < steps; k++) {
      const next = quadPoint(q, (k + 1) / steps);
      const piece = { ax: prev.x, az: prev.z, bx: next.x, bz: next.z };
      const at = crossingOf(line, piece);
      if (at && at.t > 0 && (hit === null || at.t < hit.t)) {
        hit = at;
        c = piece;
      }
      prev = next;
    }
    if (!hit) continue;
    if ((c.bx - c.ax) * e.x + (c.bz - c.az) * e.z >= 0) {
      sameWay = true;
      continue;
    }
    if (best === null || hit.t < best.t) best = { t: hit.t, seg };
  }
  if (best === null && sameWay) return `The one-way highways beside each other carry traffic the same way: ${noun} needs a pair running opposite ways`;
  if (best === null) return `The through highway is one-way: ${noun} needs a two-way highway, or a pair of one-way highways at one level within ${reach} m of each other`;
  return { far: best.t * reach, seg: best.seg };
}

function trumpetFrame(P: Pt, leave: number | undefined, flat: string, across: string, width: number, pair: boolean): Record<TrumpetRamp, Piece[]> | string {
  const t = INTERCHANGE_BALANCE.trumpet;
  const r2 = Math.sqrt(0.5);
  const tan225 = Math.sqrt(2) - 1;
  const R = t.loopRadius;
  const w = width / 2 + t.clear;
  const need = climb(flat, across) * t.climbMargin;
  if (P.z - w < 2 * need) return `A trumpet's ending highway must be cut back at least ${Math.ceil(2 * need + w)} m from the through highway, for its ramps to climb across it`;
  // Directions away from P: straight back toward the through highway, fanned to the left (-x) or right. Square to the
  // through highway, not along the ending one, so a skewed ending highway does not turn a slip ramp along the through one.
  const fan = (k: number) => norm(-k, -1);
  // The ramps that cross bend from straight across the through highway to their fan at P, round a corner halfway between.
  const mid = (w + P.z) / 2;
  const corner = (d: Pt): Pt | null => (d.z < 0 ? { x: P.x + ((mid - P.z) / d.z) * d.x, z: mid } : null);
  const loopIn = fan(t.fan);
  const outerOut = fan(-t.fan);
  const k1 = corner(loopIn);
  const k2 = corner(outerOut);
  if (!k1 || !k2 || k2.x - k1.x < t.gap) return "The highways meet at too sharp an angle for a trumpet's ramps to cross apart";
  const C = { x: k1.x - R, z: -R * r2 };
  const Ro = k2.x - C.x;

  // The loop: off the far side at 45 degrees, right through 225 degrees in 45 degree pieces, the last climbing to `across`.
  const turnRight = (h: Pt): Pt => ({ x: (h.x - h.z) * r2, z: (h.z + h.x) * r2 });
  const rightOf = (h: Pt): Pt => ({ x: -h.z, z: h.x });
  const loop: Piece[] = [];
  const headings: Pt[] = [];
  let h = { x: -r2, z: -r2 };
  let at = { x: C.x - R * rightOf(h).x, z: C.z - R * rightOf(h).z };
  for (let k = 0; k < 5; k++) {
    const next = turnRight(h);
    const to = { x: C.x - R * rightOf(next).x, z: C.z - R * rightOf(next).z };
    loop.push({ from: at, to, control: { x: at.x + R * tan225 * h.x, z: at.z + R * tan225 * h.z }, levels: [flat, k === 4 ? across : flat] });
    headings.push(h);
    at = to;
    h = next;
  }
  // Where the last 45 degrees are too short for the climb, it takes the last 90 as one piece.
  const top = loop[4] as Piece;
  const quad = (p: Piece) => curveLength(p.from.x, p.from.z, p.control?.x ?? (p.from.x + p.to.x) / 2, p.control?.z ?? (p.from.z + p.to.z) / 2, p.to.x, p.to.z);
  if (quad(top) < need) {
    const start = (loop[3] as Piece).from;
    const into = headings[3] as Pt;
    // The tangents at the two ends of 90 degrees of the circle meet R along each.
    const merged: Piece = { from: start, to: top.to, control: { x: start.x + R * into.x, z: start.z + R * into.z }, levels: [flat, across] };
    if (quad(merged) < need) return "A trumpet's loop is too small for its ramp to climb across the through highway";
    loop.splice(3, 2, merged);
  }
  // Across the through highway at `across`, then down to P.
  const n1 = { x: at.x, z: w };
  loop.push({ from: at, to: n1, levels: [across, across] }, { from: n1, to: P, control: k1, levels: [across, flat] });

  // The outer ramp: up from P, across the through highway beside the loop's tail, left round the loop through 135 degrees, and down onto the far side at 45 degrees.
  const outer: Piece[] = [];
  const t1 = { x: k2.x, z: C.z };
  const n2 = { x: k2.x, z: w };
  outer.push({ from: P, to: n2, control: k2, levels: [flat, across] }, { from: n2, to: t1, levels: [across, across] });
  const turnLeft = (g: Pt): Pt => ({ x: (g.x + g.z) * r2, z: (g.z - g.x) * r2 });
  const leftOf = (g: Pt): Pt => ({ x: g.z, z: -g.x });
  let g = { x: 0, z: -1 };
  let from = t1;
  for (let k = 0; k < 3; k++) {
    const next = turnLeft(g);
    const to = { x: C.x - Ro * leftOf(next).x, z: C.z - Ro * leftOf(next).z };
    // Past the through highway nothing crosses it: it comes down over the first 45 degrees round the loop, where that is long enough.
    const down = k === 0 && Ro * tan225 * 2 >= need ? flat : k === 0 ? across : (outer[outer.length - 1] as Piece).levels[1];
    outer.push({ from, to, control: { x: from.x + Ro * tan225 * g.x, z: from.z + Ro * tan225 * g.z }, levels: [k === 0 ? across : down, down] });
    from = to;
    g = next;
  }
  outer.push({ from, to: { x: from.x + (-from.z / g.z) * g.x, z: 0 }, levels: [(outer[outer.length - 1] as Piece).levels[1], flat] });

  // Ends on the through highway too close to one already there share it. On a pair the far side's ramps end on
  // the far carriageway, which has no node at the junction and shares none with the slip ramps.
  const apart = ROAD_BUILD.minLength + ROAD_BUILD.mergeDistance;
  const sharer = (nodes: number[]) => (x: number): number => {
    for (const n of nodes) if (Math.abs(n - x) < apart) return n;
    nodes.push(x);
    return x;
  };
  const share = sharer([0]);
  const shareFar = pair ? sharer([]) : share;
  const first = loop[0] as Piece;
  first.from = { x: shareFar(first.from.x), z: 0 };
  const last = outer[outer.length - 1] as Piece;
  last.to = { x: shareFar(last.to.x), z: 0 };

  // The slip ramps, on the near side, at 45 degrees off and on the through highway `leave` from P's foot.
  const exit = slip(P, fan(t.slipFan), -1, leave);
  const entry = slip(P, fan(-t.slipFan), 1, leave);
  if (Array.isArray(exit) || Array.isArray(entry)) {
    const lo = Math.max(Array.isArray(exit) ? exit[0] : 0, Array.isArray(entry) ? entry[0] : 0);
    const hi = Math.min(Array.isArray(exit) ? exit[1] : Infinity, Array.isArray(entry) ? entry[1] : Infinity);
    return lo < hi
      ? `Here a trumpet's slip ramps can leave and join the through highway ${Math.ceil(lo)} to ${Math.floor(hi)} m either side of where its ramps meet the ending highway`
      : "Here a trumpet's slip ramps cannot reach the through highway: move where its ramps meet the ending highway";
  }
  const nearExit: Piece = { from: { x: share(exit.s), z: 0 }, to: P, control: exit.k, levels: [flat, flat] };
  const nearEntry: Piece = { from: P, to: { x: share(entry.s), z: 0 }, control: entry.k, levels: [flat, flat] };
  return { nearExit: [nearExit], nearEntry: [nearEntry], farExit: loop, farEntry: outer };
}

/**
 * A directional T in the trumpet's frame (see `trumpetFrame`): the same two
 * slip ramps, and two sweeping ramps in place of the loop and the outer
 * ramp, one each side of the ending highway, both at `across`. The far exit
 * leaves the through highway's far side at 45 degrees ahead of P's foot,
 * climbing over its straight leg, turns left through 135 degrees at
 * sweepRadius, crosses the through highway square `g` from P's foot, and
 * comes down to P. The far entry is the same mirrored, run the other way.
 * Both meet the ending highway at P, so they need not cross each other: the
 * template stands on two levels. `g` keeps them apart where they cross the
 * through highway and at P. Returns why it cannot be laid out, if so.
 *
 *          farEntry       farExit
 *         /  .-.     .-.  \
 *        /  /   |   |   \  \
 *   ====+==|====|===|====|==+====  through highway
 *       slip    |   |    slip
 *           \    \ /    /
 *                 +  P
 */
function directionalFrame(P: Pt, leave: number | undefined, flat: string, across: string, width: number, pair: boolean): Record<TrumpetRamp, Piece[]> | string {
  const t = INTERCHANGE_BALANCE.trumpet;
  const dt = INTERCHANGE_BALANCE.directionalT;
  const r2 = Math.sqrt(0.5);
  const tan225 = Math.sqrt(2) - 1;
  const R = dt.sweepRadius;
  const w = width / 2 + t.clear;
  const need = climb(flat, across) * dt.climbMargin;
  const apartCos = cosDegrees(ROAD_BUILD.minAngleDegrees);
  const top = w + dt.cornerShare * (P.z - w);
  const h = P.z - top;
  if (h <= 0) return "A directional T's ending highway must be cut back further from the through highway, for its ramps to climb across it";
  // At P the two sweeping ramps come in from (-g, h) and (g, h): g at least h times the tangent of half the junction's smallest angle.
  const g = Math.max(dt.gap, Math.ceil(h * Math.sqrt((1 - apartCos) / (1 + apartCos))) + 1);
  // The leg: long enough for the climb, and for the turn to end clear past the through highway's far edge.
  const leg = Math.max(need, R + w / r2);
  const a = g + R + (leg + R) * r2;

  // The far exit, P's foot at x = 0: off the far side at 45 degrees, out and up to `across`, left through 135 degrees, across, and down to P.
  const sweep = (): Piece[] | string => {
    const h0 = { x: -r2, z: -r2 };
    const S = { x: a, z: 0 };
    const Q = { x: a - leg * r2, z: -leg * r2 };
    const pieces: Piece[] = [{ from: S, to: Q, levels: [flat, across] }];
    const leftOf = (v: Pt): Pt => ({ x: v.z, z: -v.x });
    const turnLeft = (v: Pt): Pt => ({ x: (v.x + v.z) * r2, z: (v.z - v.x) * r2 });
    const C = { x: Q.x + R * leftOf(h0).x, z: Q.z + R * leftOf(h0).z };
    let hd = h0;
    let at = Q;
    for (let k = 0; k < 3; k++) {
      const next = turnLeft(hd);
      const to = { x: C.x - R * leftOf(next).x, z: C.z - R * leftOf(next).z };
      pieces.push({ from: at, to, control: { x: at.x + R * tan225 * hd.x, z: at.z + R * tan225 * hd.z }, levels: [across, across] });
      at = to;
      hd = next;
    }
    const n1 = { x: g, z: w };
    const down: Piece = { from: n1, to: { x: 0, z: P.z }, control: { x: g, z: top }, levels: [across, flat] };
    if (curveLength(n1.x, n1.z, g, top, 0, P.z) < need) return "A directional T's ending highway must be cut back further from the through highway, for its ramps to climb across it";
    pieces.push({ from: at, to: n1, levels: [across, across] }, down);
    return pieces;
  };
  const swept = sweep();
  if (typeof swept === "string") return swept;
  const shift = (pieces: Piece[]): Piece[] =>
    pieces.map((p): Piece => {
      const out: Piece = { from: { x: p.from.x + P.x, z: p.from.z }, to: { x: p.to.x + P.x, z: p.to.z }, levels: p.levels };
      if (p.control) out.control = { x: p.control.x + P.x, z: p.control.z };
      return out;
    });
  const farExit = shift(swept);
  const farEntry = shift(mirror(swept));
  // The last piece of each ends exactly at P, whatever the shift's rounding.
  (farExit[farExit.length - 1] as Piece).to = P;
  (farEntry[0] as Piece).from = P;

  // The slip ramps, as a trumpet's.
  const fan = (k: number) => norm(-k, -1);
  const exit = slip(P, fan(t.slipFan), -1, leave);
  const entry = slip(P, fan(-t.slipFan), 1, leave);
  // At P each slip ramp comes in beside a sweeping ramp; the junction needs each pair the smallest angle apart.
  const sweepIn = norm(g, h);
  if (sweepIn.x * norm(t.slipFan, 1).x + sweepIn.z * norm(t.slipFan, 1).z > apartCos)
    return "A directional T's ending highway must be cut back further from the through highway, for its ramps to meet it apart";
  if (Array.isArray(exit) || Array.isArray(entry)) {
    const lo = Math.max(Array.isArray(exit) ? exit[0] : 0, Array.isArray(entry) ? entry[0] : 0);
    const hi = Math.min(Array.isArray(exit) ? exit[1] : Infinity, Array.isArray(entry) ? entry[1] : Infinity);
    return lo < hi
      ? `Here a directional T's slip ramps can leave and join the through highway ${Math.ceil(lo)} to ${Math.floor(hi)} m either side of where its ramps meet the ending highway`
      : "Here a directional T's slip ramps cannot reach the through highway: move where its ramps meet the ending highway";
  }
  // Ends on the through highway too close to one already there share it.
  const apart = ROAD_BUILD.minLength + ROAD_BUILD.mergeDistance;
  const nodes = [0];
  const share = (x: number): number => {
    for (const n of nodes) if (Math.abs(n - x) < apart) return n;
    nodes.push(x);
    return x;
  };
  // A sweeping ramp whose end on the through highway would fall too close to the junction's node moves out along it,
  // whole, so its leg, turn and run across keep their shape; only its way down to P bends to follow.
  const move = (pieces: Piece[], down: Piece, by: number): void => {
    for (const p of pieces) {
      if (p !== down) {
        p.from = { x: p.from.x + by, z: p.from.z };
        p.to = { x: p.to.x + by, z: p.to.z };
      }
      if (p.control) p.control = { x: p.control.x + by, z: p.control.z };
    }
    if (down.to === P) down.from = { x: down.from.x + by, z: down.from.z };
    else down.to = { x: down.to.x + by, z: down.to.z };
  };
  const exitDown = farExit[farExit.length - 1] as Piece;
  const exitAt = (farExit[0] as Piece).from.x;
  const entryDown = farEntry[0] as Piece;
  const entryAt = (farEntry[farEntry.length - 1] as Piece).to.x;
  // On a pair the sweeping ramps end on the far carriageway, which has no node at the junction and shares none with the slip ramps.
  if (!pair) {
    if (Math.abs(exitAt) < apart) move(farExit, exitDown, apart - exitAt);
    if (Math.abs(entryAt) < apart) move(farEntry, entryDown, -apart - entryAt);
    share((farExit[0] as Piece).from.x);
    share((farEntry[farEntry.length - 1] as Piece).to.x);
  }
  // Every two ramps at P the junction's smallest angle apart, after any move.
  const ways = [exitDown.control, entryDown.control, exit.k, entry.k].map((k) => norm((k?.x ?? 0) - P.x, (k?.z ?? 0) - P.z));
  for (let i = 0; i < ways.length; i++) {
    for (let k = i + 1; k < ways.length; k++) {
      const a = ways[i] as Pt;
      const b = ways[k] as Pt;
      if (a.x * b.x + a.z * b.z > apartCos) return "A directional T's ending highway must be cut back further from the through highway, for its ramps to meet it apart";
    }
  }
  const nearExit: Piece = { from: { x: share(exit.s), z: 0 }, to: P, control: exit.k, levels: [flat, flat] };
  const nearEntry: Piece = { from: P, to: { x: share(entry.s), z: 0 }, control: entry.k, levels: [flat, flat] };
  return { nearExit: [nearExit], nearEntry: [nearEntry], farExit, farEntry };
}

/** What readHighways says where no two highways cross near the point. */
const NO_HIGHWAYS_CROSS = "No two highways cross here";

/**
 * The crossing of two highways on different levels nearest (x, z), within
 * the find radius, each at one level there, or why there is none. Pieces
 * that share a node continue one another and do not count; a node where
 * four highway pieces meet is two highways crossing on one level.
 */
export function readHighways(net: RoadNetwork, x: number, z: number): InterchangeCrossing | string {
  const r = INTERCHANGE_BALANCE.find.radius;
  const near = segmentsInBox(roadIndexOf(net), x - r, z - r, x + r, z + r, NETWORKS_ROAD).filter((seg) => kindOf(net, seg) === "highway");
  let best: InterchangeCrossing | null = null;
  let bestD2 = r * r;
  for (let i = 0; i < near.length; i++) {
    const a = near[i] ?? 0;
    const ac = chord(net, a);
    for (let k = i + 1; k < near.length; k++) {
      const b = near[k] ?? 0;
      if (net.segA[a] === net.segA[b] || net.segA[a] === net.segB[b] || net.segB[a] === net.segA[b] || net.segB[a] === net.segB[b]) continue;
      const bc = chord(net, b);
      const at = segmentsCross(net, a, b, x, z);
      if (!at) continue;
      const d2 = (at.x - x) * (at.x - x) + (at.z - z) * (at.z - z);
      if (d2 > bestD2) continue;
      const la = flatLevel(net, a);
      const lb = flatLevel(net, b);
      // A piece climbing between levels is no place for a cloverleaf; the straightness check says so where one is near.
      if (la === lb || la < 0 || lb < 0) continue;
      // The first highway is the one with the lower segment id: the order it was most likely drawn in.
      const al = Math.sqrt((ac.bx - ac.ax) * (ac.bx - ac.ax) + (ac.bz - ac.az) * (ac.bz - ac.az));
      const bl = Math.sqrt((bc.bx - bc.ax) * (bc.bx - bc.ax) + (bc.bz - bc.az) * (bc.bz - bc.az));
      best = { x: at.x, z: at.z, highway: a, hx: (ac.bx - ac.ax) / al, hz: (ac.bz - ac.az) / al, road: b, sx: (bc.bx - bc.ax) / bl, sz: (bc.bz - bc.az) / bl, highwayLevel: la, roadLevel: lb };
      bestD2 = d2;
    }
  }
  if (best) return onCurves(net, best);
  for (const seg of near) {
    for (const node of [net.segA[seg] ?? -1, net.segB[seg] ?? -1]) {
      const ndx = (net.nodeX[node] ?? 0) - x;
      const ndz = (net.nodeZ[node] ?? 0) - z;
      if (!isNode(net, node) || ndx * ndx + ndz * ndz > r * r) continue;
      const highways = segmentsAt(net, node).filter((s) => net.segNetwork[s] === NETWORK_ROAD && kindOf(net, s) === "highway");
      if (highways.length >= 4) return "The highways cross on one level here: a cloverleaf needs one to pass over the other. Raise or lower one first";
    }
  }
  return NO_HIGHWAYS_CROSS;
}

/** A cloverleaf ramp's name in words: "loop1" is "first quadrant's loop". */
function cloverleafWords(name: string): string | null {
  const m = /^(loop|outer)([1-4])$/.exec(name);
  if (!m) return null;
  const which = ["first", "second", "third", "fourth"][Number(m[2]) - 1] ?? "";
  return m[1] === "loop" ? `${which} quadrant's loop` : `${which} quadrant's outer ramp`;
}

/**
 * The cloverleaf at crossing `c` of two highways, or why it does not fit.
 *
 * The four half highways out from the crossing, taken clockwise seen from
 * above, bound four quadrants. In a quadrant from half p to half q, with q
 * on the right of p, traffic going out along p keeps to q's side, and
 * traffic coming in along q keeps to p's side. The loop is the leaf: it
 * leaves p `e` from the crossing, `fan` into the quadrant, turns right round
 * a circle centred on the quadrant's bisector, and joins q `e` from the
 * crossing the same way, climbing to q's level on its first piece. Traffic
 * has then turned left. The outer ramp leaves q `leave` from the crossing,
 * `fan` into the quadrant, and bows in toward the crossing to join p
 * `leave` from it, outside the loop: a right turn. No ramp crosses a
 * highway.
 *
 *            q
 *            |
 *            +.
 *            |  .   outer
 *            +-.  .
 *            |  )  .
 *            +-'    .
 *            |        .
 *   ---------x---+------+-- p
 */
function cloverleaf(state: SimState, c: InterchangeCrossing, options: InterchangeOptions): { items: PlanItemInput[]; names: string[] } | string {
  const net = state.roads;
  const k = INTERCHANGE_BALANCE.cloverleaf;
  const { maxCosine, margin } = INTERCHANGE_BALANCE.fit;
  if (roadTypeOf(net, net.segType[c.highway] ?? 0)?.oneWay || roadTypeOf(net, net.segType[c.road] ?? 0)?.oneWay) return "A cloverleaf needs two-way highways: its ramps serve both directions";
  const cos = c.hx * c.sx + c.hz * c.sz;
  if (cos > maxCosine + COSINE_SLACK || cos < -maxCosine - COSINE_SLACK) return "The highways cross at less than 60 degrees: a cloverleaf needs them to cross at 60 to 120";
  const levelA = LEVEL_NAMES[c.highwayLevel];
  const levelB = LEVEL_NAMES[c.roadLevel];
  if (levelA === undefined || levelB === undefined) return "A cloverleaf's ramps cannot join a highway at this level";
  const need = climb(levelA, levelB) * k.climbMargin;

  // The half highways clockwise from the first as drawn. Right of (x, z) is (-z, x), x east and z south.
  const u = { x: c.hx, z: c.hz };
  const w0 = { x: c.sx, z: c.sz };
  const w = -u.z * w0.x + u.x * w0.z > 0 ? w0 : { x: -w0.x, z: -w0.z };
  const halves = [
    { d: u, level: levelA, which: 0 },
    { d: w, level: levelB, which: 1 },
    { d: { x: -u.x, z: -u.z }, level: levelA, which: 0 },
    { d: { x: -w.x, z: -w.z }, level: levelB, which: 1 },
  ];
  const widthOf = (seg: number) => roadTypeOf(net, net.segType[seg] ?? 0)?.width ?? 0;
  // How far a loop's end must stand from the other highway's centre line: clear of its edge.
  const clearOf = (which: number) => widthOf(which === 0 ? c.road : c.highway) / 2 + RAMP.width / 2 + ROAD_BUILD.mergeDistance;
  const right = (d: Pt): Pt => ({ x: -d.z, z: d.x });
  const dot = (a: Pt, b: Pt) => a.x * b.x + a.z * b.z;
  const crossOf = (a: Pt, b: Pt) => a.x * b.z - a.z * b.x;
  const along = (a: Pt, s: number, d: Pt): Pt => ({ x: a.x + s * d.x, z: a.z + s * d.z });

  // Each quadrant, from the crossing. The loop leaves p `e` along it heading h1, fan into the quadrant, straight for
  // `leg`, then round a circle centred on the bisector b, radius e * r1 + rLeg, centre e * c1 + cLeg; it comes back
  // the same way, mirrored, to q. The outer ramp leaves q `leave` along it heading hG, fan into the quadrant, straight
  // for `leg`, and bows in toward the crossing round a corner on the bisector, `leave` * k1 + kLeg, to come back the
  // same way to p; its middle is `leave` * mid1 + midLeg along b. Straight legs let each ramp meet a highway drawn at
  // any angle as a straight road does. Every loop leaves and joins its highways one distance e from the crossing,
  // so the loops either side of a half highway meet it at one node, and every outer ramp `leave` from it: the e and
  // leave the tightest quadrant needs.
  const leg = k.leg;
  const quadrants: {
    p: (typeof halves)[number];
    q: (typeof halves)[number];
    b: Pt;
    h1: Pt;
    hG: Pt;
    sinAngle: number;
    r1: number;
    rLeg: number;
    k1: Pt;
    mid1: number;
    midLeg: number;
  }[] = [];
  for (let i = 0; i < 4; i++) {
    const p = halves[i] as (typeof halves)[number];
    const q = halves[(i + 1) % 4] as (typeof halves)[number];
    const b = norm(p.d.x + q.d.x, p.d.z + q.d.z);
    const h1 = norm(p.d.x + k.fan * right(p.d).x, p.d.z + k.fan * right(p.d).z);
    // The centre e p + leg h1 + R right(h1) is on the bisector.
    const across = crossOf(b, right(h1));
    const r1 = -crossOf(b, p.d) / across;
    const rLeg = (-leg * crossOf(b, h1)) / across;
    const hG = norm(-q.d.x - k.fan * right(q.d).x, -q.d.z - k.fan * right(q.d).z);
    const s = -crossOf(b, q.d) / crossOf(b, hG);
    if (!(r1 > 0) || !(s > 0)) return "The highways cross at too sharp an angle for a cloverleaf's ramps";
    const k1 = along(q.d, s, hG);
    const mid1 = dot({ x: (p.d.x + q.d.x + 2 * k1.x) / 4, z: (p.d.z + q.d.z + 2 * k1.z) / 4 }, b);
    quadrants.push({ p, q, b, h1, hG, sinAngle: crossOf(p.d, q.d), r1, rLeg, k1, mid1, midLeg: (leg * dot(hG, b)) / 2 });
  }
  const e = Math.max(...quadrants.map((qd) => Math.max((k.loopRadius - qd.rLeg) / qd.r1, Math.max(clearOf(qd.p.which), clearOf(qd.q.which)) / qd.sinAngle)));
  const loops = quadrants.map((qd) => {
    const R = e * qd.r1 + qd.rLeg;
    const start = along(along({ x: 0, z: 0 }, e, qd.p.d), leg, qd.h1);
    const centre = along(start, R, right(qd.h1));
    return { R, centre, far: dot(centre, qd.b) + R };
  });
  // The outer ramp's middle stands gap beyond the loop's far end.
  const shortest = Math.ceil(Math.max(...quadrants.map((qd, i) => ((loops[i] as (typeof loops)[number]).far + k.gap - qd.midLeg) / qd.mid1)));
  const leave = options.leave ?? Math.max(shortest, k.min);
  if (!Number.isFinite(leave) || leave < k.min || leave > k.max) return `A cloverleaf's outer ramps leave and join the highways between ${k.min} and ${k.max} m from the crossing`;
  if (leave < shortest) return `At this angle a cloverleaf's outer ramps must leave and join the highways at least ${shortest} m from the crossing, outside its loops`;
  const reach = leave + margin;
  // Either highway may curve gently: the cloverleaf is laid out straight and then carried along both (#930).
  const warp = crossingWarp(net, c, u, w, "highway", ["first highway", "second highway"]);
  const aProblem = warp ? centreProblem(warp.a, -reach, reach, leave, c.highwayLevel, "first highway") : straightProblem(net, c, u.x, u.z, -reach, reach, leave, "highway", c.highwayLevel, "first highway");
  if (aProblem) return aProblem;
  const bProblem = warp ? centreProblem(warp.b, -reach, reach, leave, c.roadLevel, "second highway") : straightProblem(net, c, w.x, w.z, -reach, reach, leave, "highway", c.roadLevel, "second highway");
  if (bProblem) return bProblem;

  // Where each ramp meets a half highway, as a distance from the crossing: ends closer than a piece of highway allows share one node.
  const apart = ROAD_BUILD.minLength + ROAD_BUILD.mergeDistance;
  const taken: number[][] = [[], [], [], []];
  const share = (half: number, t: number): number => {
    for (const n of taken[half] ?? []) if (Math.abs(n - t) < apart) return n;
    taken[half]?.push(t);
    return t;
  };
  const at = (half: number, t: number) => along(c, t, (halves[half] as (typeof halves)[number]).d);
  const road = (from: Pt, control: Pt | null, to: Pt, levels: [string, string]): PlanItemInput =>
    control
      ? { kind: "road", from: point(from.x, from.z), to: point(to.x, to.z), control: point(control.x, control.z), type: "highwayRamp", levels }
      : { kind: "road", from: point(from.x, from.z), to: point(to.x, to.z), type: "highwayRamp", levels };
  const length = (from: Pt, control: Pt, to: Pt) => curveLength(from.x, from.z, control.x, control.z, to.x, to.z);
  const all: Record<string, PlanItemInput[]> = {};
  for (let i = 0; i < 4; i++) {
    const qd = quadrants[i] as (typeof quadrants)[number];
    const n = i + 1;
    const E = at(i, share(i, e));
    const F = at((i + 1) % 4, share((i + 1) % 4, e));
    // Straight off p, then the circle round from E1 to F1, its middle on the bisector, in four pieces, each with its
    // control where the circle's tangents at its ends meet, then straight onto q.
    const { R, centre } = loops[i] as (typeof loops)[number];
    const C = along(c, 1, centre);
    const E1 = along(E, leg, qd.h1);
    const mirror = (v: Pt): Pt => {
      const t = 2 * dot(v, qd.b);
      return { x: t * qd.b.x - v.x, z: t * qd.b.z - v.z };
    };
    const F1 = along(F, -leg, { x: -mirror(qd.h1).x, z: -mirror(qd.h1).z });
    const radial = (p: Pt) => norm(p.x - C.x, p.z - C.z);
    const s = radial(E1);
    const f = radial(F1);
    const radials = [s, norm(s.x + qd.b.x, s.z + qd.b.z), qd.b, norm(qd.b.x + f.x, qd.b.z + f.z), f];
    const corner = (a: Pt, b: Pt) => {
      const sum = { x: a.x + b.x, z: a.z + b.z };
      return along(C, (2 * R) / dot(sum, sum), sum);
    };
    const points = radials.map((r, j) => (j === 0 ? E1 : j === 4 ? F1 : along(C, R, r)));
    const controls = radials.slice(1).map((r, j) => corner(radials[j] as Pt, r));
    // The first piece round climbs to q's level; where it is too short for the climb, the first two are one piece.
    const merge = length(E1, controls[0] as Pt, points[1] as Pt) < need;
    const loop: PlanItemInput[] = [road(E, null, E1, [qd.p.level, qd.p.level])];
    if (merge) {
      const top = corner(s, qd.b);
      if (length(E1, top, points[2] as Pt) < need) return "A cloverleaf's loops are too small for their ramps to climb between the highways";
      loop.push(road(E1, top, points[2] as Pt, [qd.p.level, qd.q.level]));
    }
    for (let j = merge ? 2 : 0; j < 4; j++) loop.push(road(points[j] as Pt, controls[j] as Pt, points[j + 1] as Pt, j === 0 ? [qd.p.level, qd.q.level] : [qd.q.level, qd.q.level]));
    loop.push(road(F1, null, F, [qd.q.level, qd.q.level]));
    all[`loop${n}`] = loop;
    // The outer ramp: straight off q, one curve round its corner on the bisector cut in two at its middle, climbing
    // on the first half, and straight onto p.
    const G = at((i + 1) % 4, share((i + 1) % 4, leave));
    const H = at(i, share(i, leave));
    const G1 = along(G, leg, qd.hG);
    const H1 = along(H, -leg, { x: -mirror(qd.hG).x, z: -mirror(qd.hG).z });
    const K = along(c, leave, qd.k1);
    const M = { x: (G1.x + 2 * K.x + H1.x) / 4, z: (G1.z + 2 * K.z + H1.z) / 4 };
    all[`outer${n}`] = [
      road(G, null, G1, [qd.q.level, qd.q.level]),
      road(G1, { x: (G1.x + K.x) / 2, z: (G1.z + K.z) / 2 }, M, [qd.q.level, qd.p.level]),
      road(M, { x: (K.x + H1.x) / 2, z: (K.z + H1.z) / 2 }, H1, [qd.p.level, qd.p.level]),
      road(H1, null, H, [qd.p.level, qd.p.level]),
    ];
  }

  const keep = options.keep ?? CLOVERLEAF_RAMPS;
  for (const name of keep) if (!(CLOVERLEAF_RAMPS as readonly string[]).includes(name)) return `A cloverleaf has no ramp "${String(name)}"`;
  const kept = CLOVERLEAF_RAMPS.filter((name) => keep.includes(name));
  if (kept.length === 0) return "A cloverleaf needs at least one ramp";
  const items: PlanItemInput[] = [];
  const names: string[] = [];
  for (const name of kept) {
    for (const item of all[name] ?? []) {
      items.push(item);
      names.push(name);
    }
  }
  return warp ? warpItems(items, names, warp) : { items, names };
}

/**
 * Drafts an interchange at (x, z) on `state`'s roads, as plan items that
 * plan mode would accept, or says why it cannot. Changes nothing. A
 * highway ending on another near the point gets a trumpet; a highway
 * crossing a road on another level a diamond.
 */
export function draftInterchange(state: SimState, x: number, z: number, options: InterchangeOptions = {}): InterchangeResult {
  centreMemo = new Map();
  try {
    return draftAt(state, x, z, options);
  } finally {
    centreMemo = null;
  }
}

function draftAt(state: SimState, x: number, z: number, options: InterchangeOptions): InterchangeResult {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return refuse("An interchange needs a point with a finite x and z");
  const template = options.template;
  if (template !== undefined && template !== "diamond" && template !== "trumpet" && template !== "directionalT" && template !== "cloverleaf")
    return refuse(`There is no interchange template "${String(template)}"`);
  const forT = template === "trumpet" || template === "directionalT" || options.road !== undefined;
  if (options.road !== undefined && (template === "diamond" || template === "cloverleaf")) return refuse("A highway not yet built ends on another in a trumpet or a directional T");
  if (options.road !== undefined) {
    // Drawn from the other highway outward, it is read the other way round: the end on the other is the junction.
    const road = options.road;
    if (typeof readPlannedJunction(state.roads, road) === "string") {
      const back: BuildRoadPayload = { ...road, from: road.to, to: road.from, level: road.toLevel ?? road.level ?? "ground", toLevel: road.level ?? "ground" };
      if (typeof readPlannedJunction(state.roads, back) !== "string") options = { ...options, road: back };
    }
  }
  const junction = options.road !== undefined ? readPlannedJunction(state.roads, options.road) : readJunction(state.roads, x, z);
  let trumpetRefusal: string | null = null;
  if (typeof junction !== "string" && template !== "diamond" && template !== "cloverleaf") {
    // The trumpet is the default for a T; the directional T where asked for, or where the trumpet does not fit.
    // Where the options leave the loop side or the cut back out and the generator's own do not fit, the other side and then the shortest cut back are tried (#968).
    const templates: TTemplate[] = template === "directionalT" ? ["directionalT"] : template === "trumpet" ? ["trumpet"] : ["trumpet", "directionalT"];
    const loops: ("left" | "right")[] = options.loop !== undefined ? [options.loop] : ["left", "right"];
    const t = INTERCHANGE_BALANCE.trumpet;
    const lands = options.land !== undefined ? [options.land] : [t.land, t.min];
    // Where none fits, the reason given is the first layout's at the shortest cut back tried: its numbers are the ones a player can still reach.
    let first: InterchangeResult | null = null;
    for (const land of lands) {
      first = null;
      for (const tried of templates) {
        for (const loop of loops) {
          const laid: InterchangeOptions = { ...options, loop, land };
          const drafted = draftTrumpet(state, junction, laid, tried);
          if (!drafted.ok) {
            first ??= drafted;
            continue;
          }
          drafted.crosses = crossesOf(state, drafted, laid);
          drafted.loop = loop;
          drafted.land = land;
          // Whether the other fits as the generator would lay it out here, not with a length the player dragged: a length dragged far does not take its button away.
          const plain: InterchangeOptions = {};
          if (options.loop !== undefined) plain.loop = options.loop;
          if (options.cross !== undefined) plain.cross = options.cross;
          if (options.road !== undefined) plain.road = options.road;
          if (options.land === undefined) plain.land = land;
          const other: TTemplate = tried === "trumpet" ? "directionalT" : "trumpet";
          if (draftTrumpet(state, junction, plain, other).ok) drafted.fits = ["trumpet", "directionalT"];
          return drafted;
        }
      }
    }
    if (forT) return first ?? refuse("No interchange fits here");
    trumpetRefusal = first && !first.ok ? first.reason : null;
  }
  if (forT) return refuse(typeof junction === "string" ? junction : `A ${template === "trumpet" ? "trumpet" : "directional T"} needs a highway ending on another`);
  const highways = template === "diamond" ? NO_HIGHWAYS_CROSS : readHighways(state.roads, x, z);
  // Two highways crossing get a cloverleaf. Where it does not fit, a diamond on a road beside them may, and the cloverleaf's reason stands where none does.
  let cloverleafRefusal: string | null = null;
  if (typeof highways !== "string") {
    const drafted = draftCloverleaf(state, highways, options);
    if (drafted.ok || template === "cloverleaf") return drafted;
    cloverleafRefusal = drafted.reason;
  } else if (highways !== NO_HIGHWAYS_CROSS) cloverleafRefusal = highways;
  if (template === "cloverleaf") return refuse(typeof highways === "string" ? highways : "A cloverleaf needs two highways crossing on different levels");
  const crossing = readCrossing(state.roads, x, z);
  // A T junction whose trumpet did not fit, or highways whose cloverleaf did not, with no crossing beside them for a diamond: their reason is the one to give.
  if (typeof crossing === "string") return refuse(trumpetRefusal ?? cloverleafRefusal ?? crossing);
  // Where the options leave the lengths out and the generator's own do not fit, the shortest are tried (#968).
  const d = INTERCHANGE_BALANCE.diamond;
  const tries: { leave: number; land: number }[] = [{ leave: options.leave ?? d.leave, land: options.land ?? d.land }];
  if (options.land === undefined) tries.push({ leave: options.leave ?? d.leave, land: d.min });
  if (options.leave === undefined && options.land === undefined) tries.push({ leave: d.min, land: d.min });
  let refusal: string | null = null;
  for (const lengths of tries) {
    const laid = diamond(state, crossing, { ...options, ...lengths });
    if (typeof laid === "string") {
      refusal ??= laid;
      continue;
    }
    const rehearsed = rehearseItemInputs(state, laid.items);
    if (rehearsed !== null) {
      refusal ??= `The ${rampWords(laid.names[rehearsed.item] ?? "")} cannot be built: ${rehearsed.reason}`;
      continue;
    }
    return { ok: true, template: "diamond", fits: ["diamond"], crossing, items: laid.items, names: laid.names, leave: lengths.leave, land: lengths.land };
  }
  return refuse(trumpetRefusal ?? refusal ?? "No diamond fits here");
}

/** A cloverleaf drafted at the crossing of two highways, rehearsed. */
function draftCloverleaf(state: SimState, crossing: InterchangeCrossing, options: InterchangeOptions): InterchangeResult {
  const laid = cloverleaf(state, crossing, options);
  if (typeof laid === "string") return refuse(laid);
  const rehearsed = rehearseItemInputs(state, laid.items);
  if (rehearsed !== null) return refuse(`The ${cloverleafWords(laid.names[rehearsed.item] ?? "") ?? "ramp"} cannot be built: ${rehearsed.reason}`);
  return { ok: true, template: "cloverleaf", fits: ["cloverleaf"], crossing, items: laid.items, names: laid.names };
}

/** A trumpet or a directional T drafted at junction `j` with its ramps crossing the through highway `cross`, at the nearest level that builds, rehearsed. */
function draftTrumpetCrossing(state: SimState, junction: InterchangeJunction, options: InterchangeOptions, template: TTemplate, cross: TrumpetCross): InterchangeResult {
  const levels = crossLevels(junction.level, cross, template === "trumpet" ? "a trumpet" : "a directional T");
  if (typeof levels === "string") return refuse(levels);
  let first: InterchangeResult | null = null;
  for (const across of levels) {
    const laid = trumpet(state, junction, options, template, across);
    const rehearsed = typeof laid === "string" ? null : rehearseItemInputs(state, laid.items);
    const result: InterchangeResult =
      typeof laid === "string"
        ? refuse(laid)
        : rehearsed !== null
          ? refuse(`The ${TRUMPET_WORDS[laid.names[rehearsed.item] ?? ""] ?? "ramp"} cannot be built: ${rehearsed.reason}`)
          : { ok: true, template, fits: [template], junction, cross, items: laid.items, names: laid.names };
    if (result.ok) return result;
    first ??= result;
  }
  return first ?? refuse("There is no level for the ramps across");
}

/**
 * A trumpet or a directional T drafted at junction `j`, rehearsed. Its ramps
 * cross the through highway the way `options.cross` asks; left out, the
 * level's default way, or the other where that does not build.
 */
function draftTrumpet(state: SimState, junction: InterchangeJunction, options: InterchangeOptions, template: TTemplate = "trumpet"): InterchangeResult {
  const asked = options.cross ?? defaultCross(junction.level);
  const drafted = draftTrumpetCrossing(state, junction, options, template, asked);
  if (drafted.ok || options.cross !== undefined) return drafted;
  const other = draftTrumpetCrossing(state, junction, options, template, asked === "over" ? "under" : "over");
  return other.ok ? other : drafted;
}

/** For each way across, null where draft `d`'s ramps cross the through highway that way and build, or why not. */
function crossesOf(state: SimState, d: InterchangeDraft, options: InterchangeOptions): Record<TrumpetCross, string | null> {
  const crosses: Record<TrumpetCross, string | null> = { over: null, under: null };
  const shown = d.cross ?? "over";
  const other: TrumpetCross = shown === "over" ? "under" : "over";
  const tried = d.junction && d.template !== "diamond" && d.template !== "cloverleaf" ? draftTrumpetCrossing(state, d.junction, options, d.template, other) : null;
  crosses[other] = tried === null ? "Only a T's ramps cross the through highway" : tried.ok ? null : tried.reason;
  return crosses;
}

/** A ramp's name in words: "exit1" is "first exit ramp". */
function rampWords(name: string): string {
  const which = name.endsWith("1") ? "first" : "second";
  return `${which} ${name.startsWith("exit") ? "exit" : "entry"} ramp`;
}

/**
 * What a drafted item named `name` (`InterchangeDraft.names`) is, in words
 * for a label or a refusal: "first exit ramp", "cut back of the ending
 * highway".
 */
export function interchangePartWords(name: string): string {
  return TRUMPET_WORDS[name] ?? cloverleafWords(name) ?? (name.startsWith("exit") || name.startsWith("entry") ? rampWords(name) : name);
}

/**
 * Whether `reason`, a refusal of `draftInterchange`, means there is no
 * place for an interchange near the point at all, rather than one that does
 * not fit: no highway, or a highway that neither crosses a road nor ends on
 * another highway there. The interchange tool shows nothing for these.
 */
export function nowhereForInterchange(reason: string): boolean {
  return reason === NO_HIGHWAY || reason === NO_CROSSING || reason === NO_HIGHWAYS_CROSS;
}

