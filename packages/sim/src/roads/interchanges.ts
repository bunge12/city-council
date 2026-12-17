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
import { snapToGrid } from "./build";
import { BUILD_LEVELS, levelOffset } from "./levels";
import { planSection } from "./edit";
import { NETWORK_ROAD, curveLength, isNode, isSegment, segmentsAt, type RoadNetwork } from "./network";
import { minRadius, nearestOnQuad, segmentQuad } from "./curve";
import { NETWORKS_ROAD, roadIndexOf, segmentsInBox } from "./spatial";
import { roadTypeOf } from "./types";

/** The interchange balance file, as the generator reads it. */
export interface InterchangeBalance {
  find: { radius: number };
  fit: { maxCosine: number; straightness: number; sampleStep: number; margin: number };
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
    min: number;
    max: number;
  };
  roundabout: { minRadius: number; maxRadius: number; radiusStep: number };
}

/** The lengths the generator lays templates out with (balance/interchanges.json). */
export const INTERCHANGE_BALANCE: InterchangeBalance = interchangeBalance;

/** The templates the generator knows. */
export type InterchangeTemplate = "diamond" | "trumpet";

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

/** What a player can change in a draft. Each is optional; the balance file gives the rest. */
export interface InterchangeOptions {
  /** The template, among those that fit. The first that fits if left out. */
  template?: InterchangeTemplate;
  /** How far from the crossing the ramps leave and join the highway, metres. */
  leave?: number;
  /** How far from the crossing the ramps land on the road, metres. */
  land?: number;
  /** The ramps to build, for a half interchange or one beside water. Every one if left out. */
  keep?: readonly (DiamondRamp | TrumpetRamp)[];
  /**
   * A trumpet's loop: on the left or the right of the ending highway, seen
   * from it facing the junction. On the left, the loop takes the far side's
   * traffic off; on the right, it brings traffic on to the far side.
   */
  loop?: "left" | "right";
  /** Whether a trumpet's two ramps across the through highway pass over or under it. Over for a highway on the ground, under for a raised one, if left out. */
  cross?: "over" | "under";
}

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
  /** The crossing a diamond was drafted on, or the junction a trumpet was. */
  crossing?: InterchangeCrossing;
  junction?: InterchangeJunction;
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
 * different levels, each at one level there. A curved segment is read by
 * its chord here; the straightness check refuses it after.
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
      const at = crossingOf(hc, sc);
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
  if (best) return best;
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
  const highwayProblem = straightProblem(net, c, c.hx, c.hz, -reach, reach, leave + shift, "highway", c.highwayLevel, "highway");
  if (highwayProblem) return highwayProblem;
  const roadProblem = straightProblem(net, c, c.sx, c.sz, -(land + margin), land + margin, land, "road", c.roadLevel, "road");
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
  return { items: names.map((name) => all[name]), names: [...names] };
}

/** A trumpet ramp's name in words, for a refusal. */
const TRUMPET_WORDS: Readonly<Record<string, string>> = {
  nearExit: "slip ramp off the through highway",
  nearEntry: "slip ramp onto the through highway",
  farExit: "ramp off the through highway's far side",
  farEntry: "ramp onto the through highway's far side",
  cut: "cut back of the ending highway",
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

/** The level a trumpet's crossing ramps take at `level`, over or under, or null where there is none. */
function crossLevel(level: number, cross: "over" | "under"): string | null {
  const name = LEVEL_NAMES[level];
  const over: Record<string, string> = { tunnel: "ground", ground: "elevated1", elevated1: "elevated2" };
  const under: Record<string, string> = { ground: "tunnel", elevated1: "ground", elevated2: "elevated1" };
  return name === undefined ? null : ((cross === "over" ? over : under)[name] ?? null);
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
function trumpet(state: SimState, j: InterchangeJunction, options: InterchangeOptions): { items: PlanItemInput[]; names: string[] } | string {
  const net = state.roads;
  const t = INTERCHANGE_BALANCE.trumpet;
  const { maxCosine, margin } = INTERCHANGE_BALANCE.fit;
  const leave = options.leave;
  const land = options.land ?? t.land;
  if (!Number.isFinite(land) || land < t.min || land > t.max) return `A trumpet's ramps meet the ending highway between ${t.min} and ${t.max} m from the junction`;
  if (leave !== undefined && !(leave > 0 && Number.isFinite(leave))) return "A trumpet's slip ramps leave the through highway a distance from the ending highway, in metres";
  for (const s of [...j.through, j.ending]) if (roadTypeOf(net, net.segType[s] ?? 0)?.oneWay) return "A trumpet needs two-way highways: its ramps serve both directions";
  const cos = j.hx * j.bx + j.hz * j.bz;
  if (cos > maxCosine + COSINE_SLACK || cos < -maxCosine - COSINE_SLACK) return "The highways meet at less than 60 degrees: a trumpet needs them to meet at 60 to 120";
  const flat = LEVEL_NAMES[j.level];
  const cross = options.cross ?? (flat === "ground" ? "over" : "under");
  const across = crossLevel(j.level, cross);
  if (flat === undefined || across === null) return `A trumpet's ramps cannot pass ${cross} a highway at this level`;

  // The frame: n across the through highway toward the ending one, e along it the way the near side's traffic goes.
  let n = { x: -j.hz, z: j.hx };
  if (n.x * j.bx + n.z * j.bz < 0) n = { x: -n.x, z: -n.z };
  const e = { x: n.z, z: -n.x };
  const toWorld = (p: Pt): Pt => point(j.x + p.x * e.x + p.z * n.x, j.z + p.x * e.z + p.z * n.z);

  // Where the ending highway is cut back to: `land` along it, through any joints, cut where the plan's own cut would fall.
  const cut: PlanItemInput[] = [];
  let node = j.node;
  let seg = j.ending;
  let travelled = 0;
  let end: Pt | null = null;
  for (let guard = 0; guard < 64 && end === null; guard++) {
    const c = chord(net, seg);
    const length = Math.sqrt((c.bx - c.ax) * (c.bx - c.ax) + (c.bz - c.az) * (c.bz - c.az));
    const fromA = net.segA[seg] === node;
    const ends: [number, number, number, number] = [c.ax, c.az, c.bx, c.bz];
    const other = (fromA ? net.segB[seg] : net.segA[seg]) ?? -1;
    // Each stretch named with its own type: the walk may pass a joint into another highway type.
    const seen = roadTypeOf(net, net.segType[seg] ?? 0)?.id ?? "highway";
    if (land - travelled < ROAD_BUILD.minLength && travelled > 0) {
      end = { x: net.nodeX[node] ?? 0, z: net.nodeZ[node] ?? 0 };
      break;
    }
    if (travelled + length >= land + ROAD_BUILD.minLength) {
      const u = (land - travelled) / length;
      const section: [number, number] = fromA ? [0, u] : [1 - u, 1];
      const plan = planSection(net, seg, section);
      if (typeof plan === "string") return `The ending highway cannot be cut back ${land} m from the junction: ${plan}`;
      const at = plan.cuts[0];
      if (at === undefined) return `The ending highway cannot be cut back ${land} m from the junction`;
      cut.push({ kind: "removeRoad", segment: seg, ends, seen, section });
      end = { x: at.x, z: at.z };
      break;
    }
    cut.push({ kind: "removeRoad", segment: seg, ends, seen });
    travelled += length;
    node = other;
    const next = isNode(net, node) ? segmentsAt(net, node).filter((s) => s !== seg) : [];
    if (next.length === 0) return `The ending highway is too short for a trumpet: it needs ${Math.ceil(land + ROAD_BUILD.minLength)} m`;
    if (next.length > 1 || kindOf(net, next[0] ?? 0) !== "highway") return `The ending highway has a junction ${Math.round(travelled)} m from the end, inside the trumpet`;
    seg = next[0] ?? 0;
  }
  if (end === null) return "The ending highway is too short for a trumpet";
  const P = { x: (end.x - j.x) * e.x + (end.z - j.z) * e.z, z: (end.x - j.x) * n.x + (end.z - j.z) * n.z };
  const bWorld = norm(end.x - j.x, end.z - j.z);

  const right = options.loop === "right";
  const width = Math.max(...j.through.map((s) => roadTypeOf(net, net.segType[s] ?? 0)?.width ?? 0));
  const laid = trumpetFrame(right ? { x: -P.x, z: P.z } : P, leave, flat, across, width);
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

  // The highways must run straight and level through the footprint.
  let lo = 0;
  let hi = 0;
  for (const pieces of Object.values(ramps)) {
    for (const piece of pieces) {
      for (const p of [piece.from, piece.to]) {
        if (Math.abs(p.z) > 1) continue;
        lo = Math.min(lo, p.x);
        hi = Math.max(hi, p.x);
      }
    }
  }
  const reach = Math.max(-lo, hi);
  const through = straightProblem(net, j, e.x, e.z, lo - margin, hi + margin, reach, "highway", j.level, "through highway");
  if (through) return through;
  const stem = straightProblem(net, j, bWorld.x, bWorld.z, 0, land + margin, land, "highway", j.level, "ending highway");
  if (stem) return stem;

  const keep = options.keep ?? TRUMPET_RAMPS;
  for (const name of keep) if (!(TRUMPET_RAMPS as readonly string[]).includes(name)) return `A trumpet has no ramp "${String(name)}"`;
  const kept = TRUMPET_RAMPS.filter((name) => keep.includes(name));
  if (kept.length === 0) return "A trumpet needs at least one ramp";
  const items: PlanItemInput[] = [...cut];
  const names: string[] = cut.map(() => "cut");
  for (const name of kept) {
    for (const piece of ramps[name]) {
      const item: PlanItemInput = { kind: "road", from: toWorld(piece.from), to: toWorld(piece.to), type: "highwayRamp", levels: piece.levels };
      if (piece.control) item.control = toWorld(piece.control);
      items.push(item);
      names.push(name);
    }
  }
  return { items, names };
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
function trumpetFrame(P: Pt, leave: number | undefined, flat: string, across: string, width: number): Record<TrumpetRamp, Piece[]> | string {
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

  // Ends on the through highway too close to one already there share it.
  const apart = ROAD_BUILD.minLength + ROAD_BUILD.mergeDistance;
  const nodes = [0];
  const share = (x: number): number => {
    for (const n of nodes) if (Math.abs(n - x) < apart) return n;
    nodes.push(x);
    return x;
  };
  const first = loop[0] as Piece;
  first.from = { x: share(first.from.x), z: 0 };
  const last = outer[outer.length - 1] as Piece;
  last.to = { x: share(last.to.x), z: 0 };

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
 * Drafts an interchange at (x, z) on `state`'s roads, as plan items that
 * plan mode would accept, or says why it cannot. Changes nothing. A
 * highway ending on another near the point gets a trumpet; a highway
 * crossing a road on another level a diamond.
 */
export function draftInterchange(state: SimState, x: number, z: number, options: InterchangeOptions = {}): InterchangeResult {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return refuse("An interchange needs a point with a finite x and z");
  const template = options.template;
  if (template !== undefined && template !== "diamond" && template !== "trumpet") return refuse(`There is no interchange template "${String(template)}"`);
  const junction = readJunction(state.roads, x, z);
  let trumpetRefusal: string | null = null;
  if (typeof junction !== "string" && template !== "diamond") {
    const drafted = draftTrumpet(state, junction, options);
    if (drafted.ok || template === "trumpet") return drafted;
    trumpetRefusal = drafted.reason;
  }
  if (template === "trumpet") return refuse(typeof junction === "string" ? junction : "A trumpet needs a highway ending on another");
  const crossing = readCrossing(state.roads, x, z);
  // A T junction whose trumpet did not fit, with no crossing beside it for a diamond: the trumpet's reason is the one to give.
  if (typeof crossing === "string") return refuse(trumpetRefusal ?? crossing);
  const laid = diamond(state, crossing, options);
  if (typeof laid === "string") return refuse(trumpetRefusal ?? laid);
  const rehearsed = rehearseItemInputs(state, laid.items);
  if (rehearsed !== null) return refuse(trumpetRefusal ?? `The ${rampWords(laid.names[rehearsed.item] ?? "")} cannot be built: ${rehearsed.reason}`);
  return { ok: true, template: "diamond", fits: ["diamond"], crossing, items: laid.items, names: laid.names };
}

/** A trumpet drafted at junction `j`, rehearsed. */
function draftTrumpet(state: SimState, junction: InterchangeJunction, options: InterchangeOptions): InterchangeResult {
  const laid = trumpet(state, junction, options);
  if (typeof laid === "string") return refuse(laid);
  const rehearsed = rehearseItemInputs(state, laid.items);
  if (rehearsed !== null) return refuse(`The ${TRUMPET_WORDS[laid.names[rehearsed.item] ?? ""] ?? "ramp"} cannot be built: ${rehearsed.reason}`);
  return { ok: true, template: "trumpet", fits: ["trumpet"], junction, items: laid.items, names: laid.names };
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
  return TRUMPET_WORDS[name] ?? (name.startsWith("exit") || name.startsWith("entry") ? rampWords(name) : name);
}

/**
 * Whether `reason`, a refusal of `draftInterchange`, means there is no
 * place for an interchange near the point at all, rather than one that does
 * not fit: no highway, or a highway that neither crosses a road nor ends on
 * another highway there. The interchange tool shows nothing for these.
 */
export function nowhereForInterchange(reason: string): boolean {
  return reason === NO_HIGHWAY || reason === NO_CROSSING;
}

