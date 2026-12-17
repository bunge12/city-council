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
import { cosDegrees, snapToGrid } from "./build";
import { BUILD_LEVELS, levelName, levelOffset } from "./levels";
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
  cloverleaf: { loopRadius: number; minLeg: number; gap: number; climbMargin: number; min: number; max: number };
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
  /** The crossing a diamond or a cloverleaf was drafted on (for a cloverleaf, `road` is the second highway), or the junction a trumpet was. */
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
function trumpet(state: SimState, j: InterchangeJunction, options: InterchangeOptions, template: TTemplate = "trumpet"): { items: PlanItemInput[]; names: string[] } | string {
  const net = state.roads;
  const what = template === "trumpet" ? "A trumpet" : "A directional T";
  const noun = template === "trumpet" ? "a trumpet" : "a directional T";
  const t = INTERCHANGE_BALANCE.trumpet;
  const { maxCosine, margin } = INTERCHANGE_BALANCE.fit;
  const leave = options.leave;
  const land = options.land ?? t.land;
  if (!Number.isFinite(land) || land < t.min || land > t.max) return `${what}'s ramps meet the ending highway between ${t.min} and ${t.max} m from the junction`;
  if (leave !== undefined && !(leave > 0 && Number.isFinite(leave))) return `${what}'s slip ramps leave the through highway a distance from the ending highway, in metres`;
  for (const s of [...j.through, j.ending]) if (roadTypeOf(net, net.segType[s] ?? 0)?.oneWay) return `${what} needs two-way highways: its ramps serve both directions`;
  const cos = j.hx * j.bx + j.hz * j.bz;
  if (cos > maxCosine + COSINE_SLACK || cos < -maxCosine - COSINE_SLACK) return `The highways meet at less than 60 degrees: ${noun} needs them to meet at 60 to 120`;
  const flat = LEVEL_NAMES[j.level];
  const cross = options.cross ?? (flat === "ground" ? "over" : "under");
  const across = crossLevel(j.level, cross);
  if (flat === undefined || across === null) return `${what}'s ramps cannot pass ${cross} a highway at this level`;
  // A directional T's second sweeping ramp crosses the first a level further on.
  const beyond = crossLevel(BUILD_LEVELS[across] ?? -1, cross);
  if (template === "directionalT" && beyond === null)
    return `A directional T needs three levels: there is no second level ${cross === "over" ? "above" : "below"} ${levelName(BUILD_LEVELS[across] ?? -1)} for its sweeping ramps to cross each other. Try them ${cross === "over" ? "under" : "over"} the through highway`;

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
    if (next.length === 0) return `The ending highway is too short for ${noun}: it needs ${Math.ceil(land + ROAD_BUILD.minLength)} m`;
    if (next.length > 1 || kindOf(net, next[0] ?? 0) !== "highway") return `The ending highway has a junction ${Math.round(travelled)} m from the end, inside the ${template === "trumpet" ? "trumpet" : "directional T"}`;
    seg = next[0] ?? 0;
  }
  if (end === null) return `The ending highway is too short for ${noun}`;
  const P = { x: (end.x - j.x) * e.x + (end.z - j.z) * e.z, z: (end.x - j.x) * n.x + (end.z - j.z) * n.z };
  const bWorld = norm(end.x - j.x, end.z - j.z);

  const right = options.loop === "right";
  const width = Math.max(...j.through.map((s) => roadTypeOf(net, net.segType[s] ?? 0)?.width ?? 0));
  const framed = right ? { x: -P.x, z: P.z } : P;
  const laid = template === "trumpet" ? trumpetFrame(framed, leave, flat, across, width) : directionalFrame(framed, leave, flat, across, beyond ?? across, width);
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
  for (const name of keep) if (!(TRUMPET_RAMPS as readonly string[]).includes(name)) return `${what} has no ramp "${String(name)}"`;
  const kept = TRUMPET_RAMPS.filter((name) => keep.includes(name));
  if (kept.length === 0) return `${what} needs at least one ramp`;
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
 * A directional T in the trumpet's frame (see `trumpetFrame`): the same two
 * slip ramps, and two sweeping ramps in place of the loop and the outer
 * ramp. Each sweeping ramp leaves or joins the through highway's far side at
 * 45 degrees, `d` either side of P's foot, runs straight out beyond it, turns
 * through 135 degrees at sweepRadius and crosses the through highway square,
 * `d` + gap from P's foot, to meet P. Their straight legs cross each other
 * square on P's line, `d` beyond the through highway, where both are level:
 * the far exit at `a1`, the first level across, the far entry at `a2`, the
 * one past it, so the template stands on three levels. `d` is the far
 * entry's climb to `a2` along its leg. Returns why it cannot be laid out, if
 * so.
 *
 *        farEntry   farExit
 *          |  \     /  |
 *          |   \   /   |
 *           \    \ /   /
 *            '-.  X  .-'      the legs cross at a1 and a2
 *              /   \
 *   ==========+=|===|=+========  through highway
 *              /|   |\
 *        slip    \ /   slip
 *                 +  P
 */
function directionalFrame(P: Pt, leave: number | undefined, flat: string, a1: string, a2: string, width: number): Record<TrumpetRamp, Piece[]> | string {
  const t = INTERCHANGE_BALANCE.trumpet;
  const dt = INTERCHANGE_BALANCE.directionalT;
  const r2 = Math.sqrt(0.5);
  const tan225 = Math.sqrt(2) - 1;
  const R = dt.sweepRadius;
  const w = width / 2 + t.clear;
  const need1 = climb(flat, a1) * dt.climbMargin;
  const need2 = climb(flat, a2) * dt.climbMargin;
  // Where the legs cross each other, d beyond the through highway: far enough along each 45 degree leg for the far entry's climb.
  // Past the climb by half the ramp's width, so the lower ramp's whole width passes under the higher one's top level.
  const d = Math.ceil((need2 + RAMP.width / 2) * r2);
  const g = d + dt.gap;
  // How far each leg runs along the through highway (and out from it) before it turns, so that it crosses the highway at g.
  const run = 2 * d + dt.gap - R * (1 + r2);
  if (run <= d) return "A directional T's sweeping ramps turn too wide to cross each other on their straight legs";
  if (run - R * r2 < w) return "A directional T's sweeping ramps turn too close to the through highway to cross it square";
  const top = w + dt.cornerShare * (P.z - w);
  const near = { x: g, z: P.z - top };
  if (P.z - w <= 0 || Math.sqrt(near.x * near.x + near.z * near.z) < need2)
    return "A directional T's ending highway must be cut back further from the through highway, for its ramps to climb across it";

  // The far exit, P's foot at x = 0: off the far side at 45 degrees, out and up to `level`, left through 135 degrees, across, and down to P.
  const sweep = (level: string, need: number): Piece[] => {
    const h0 = { x: -r2, z: -r2 };
    const S = { x: d, z: 0 };
    const X = { x: d - need * r2, z: -need * r2 };
    const E = { x: d - run, z: -run };
    const pieces: Piece[] = [
      { from: S, to: X, levels: [flat, level] },
      { from: X, to: E, levels: [level, level] },
    ];
    const leftOf = (g: Pt): Pt => ({ x: g.z, z: -g.x });
    const turnLeft = (g: Pt): Pt => ({ x: (g.x + g.z) * r2, z: (g.z - g.x) * r2 });
    const C = { x: E.x + R * leftOf(h0).x, z: E.z + R * leftOf(h0).z };
    let h = h0;
    let at = E;
    for (let k = 0; k < 3; k++) {
      const next = turnLeft(h);
      const to = { x: C.x - R * leftOf(next).x, z: C.z - R * leftOf(next).z };
      pieces.push({ from: at, to, control: { x: at.x + R * tan225 * h.x, z: at.z + R * tan225 * h.z }, levels: [level, level] });
      at = to;
      h = next;
    }
    const n1 = { x: -g, z: w };
    pieces.push({ from: at, to: n1, levels: [level, level] }, { from: n1, to: { x: 0, z: P.z }, control: { x: -g, z: top }, levels: [level, flat] });
    return pieces;
  };
  const shift = (pieces: Piece[]): Piece[] =>
    pieces.map((p): Piece => {
      const out: Piece = { from: { x: p.from.x + P.x, z: p.from.z }, to: { x: p.to.x + P.x, z: p.to.z }, levels: p.levels };
      if (p.control) out.control = { x: p.control.x + P.x, z: p.control.z };
      return out;
    });
  const farExit = shift(sweep(a1, need1));
  const farEntry = shift(mirror(sweep(a2, need2)));
  // The last piece of each ends exactly at P, whatever the shift's rounding.
  (farExit[farExit.length - 1] as Piece).to = P;
  (farEntry[0] as Piece).from = P;

  // The slip ramps, as a trumpet's.
  const fan = (k: number) => norm(-k, -1);
  const exit = slip(P, fan(t.slipFan), -1, leave);
  const entry = slip(P, fan(-t.slipFan), 1, leave);
  // At P each slip ramp comes in beside a sweeping ramp, and the two sweeping ramps beside each other; the junction needs each pair the smallest angle apart.
  const sweepIn = norm(g, P.z - top);
  const apartCos = cosDegrees(ROAD_BUILD.minAngleDegrees);
  if (sweepIn.x * norm(t.slipFan, 1).x + sweepIn.z * norm(t.slipFan, 1).z > apartCos)
    return "A directional T's ending highway must be cut back further from the through highway, for its ramps to meet it apart";
  // The two sweeping ramps, at (-g, h) and (g, h) from P: the cosine between them is (h² - g²) / (h² + g²).
  const h = P.z - top;
  if ((h * h - g * g) / (h * h + g * g) > apartCos) return "A directional T's ramps must meet the ending highway nearer the through highway, for its sweeping ramps to meet it apart";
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
  // A sweeping ramp's end moved onto a node keeps its climb: its top moves with it, along the leg's 45 degrees.
  const first = farExit[0] as Piece;
  const exitAt = share(first.from.x);
  first.from = { x: exitAt, z: 0 };
  first.to = { x: exitAt - need1 * r2, z: -need1 * r2 };
  (farExit[1] as Piece).from = first.to;
  const last = farEntry[farEntry.length - 1] as Piece;
  const entryAt = share(last.to.x);
  last.to = { x: entryAt, z: 0 };
  last.from = { x: entryAt + need2 * r2, z: -need2 * r2 };
  (farEntry[farEntry.length - 2] as Piece).to = last.from;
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
      const at = crossingOf(ac, bc);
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
  if (best) return best;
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
 * traffic coming in along q keeps to p's side. The loop leaves p `e` from
 * the crossing, along the quadrant's bisector, climbing to q's level; turns
 * right through 180 degrees at `loopRadius`; and comes back along the
 * bisector to join q `e` from the crossing, where e puts its two legs
 * 2 loopRadius apart. Traffic has then turned left. The outer ramp leaves q
 * `leave` from the crossing and runs straight to p `leave` from it, outside
 * the loop: a right turn. No ramp crosses a highway.
 *
 *            q
 *            |  outer
 *            + .
 *            |   .
 *            +--.  .
 *            | ( ) .
 *            +-'   .
 *            |      .
 *   ---------x---+---+---- p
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
  const R = k.loopRadius;
  const need = climb(levelA, levelB) * k.climbMargin;
  const leg = Math.max(need, k.minLeg);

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
  // Each quadrant's half angle. Every loop leaves and joins its highways one distance e from the crossing, so the loops
  // either side of a half highway meet it at one node: the e the tightest quadrant needs for loopRadius, or a wide one
  // to keep its loop's ends clear of the other highway. A loop's radius is then whatever puts its two legs e apart.
  const angles = halves.map((p, i) => {
    const q = halves[(i + 1) % 4] as (typeof halves)[number];
    const dot = p.d.x * q.d.x + p.d.z * q.d.z;
    // cos and sin of half the quadrant's angle.
    return { p, q, d: norm(p.d.x + q.d.x, p.d.z + q.d.z), half: Math.sqrt((1 + dot) / 2), sinHalf: Math.sqrt((1 - dot) / 2) };
  });
  const e = Math.max(...angles.map((a) => Math.max(R / a.sinHalf, clearOf(a.p.which) / (2 * a.sinHalf * a.half))));
  const quadrants = angles.map((a) => {
    const radius = e * a.sinHalf;
    const reach = e * a.half + leg + radius;
    return { ...a, e, radius, leave: (reach + k.gap) / a.half };
  });
  const shortest = Math.ceil(Math.max(...quadrants.map((q) => q.leave)));
  const leave = options.leave ?? Math.max(shortest, k.min);
  if (!Number.isFinite(leave) || leave < k.min || leave > k.max) return `A cloverleaf's outer ramps leave and join the highways between ${k.min} and ${k.max} m from the crossing`;
  if (leave < shortest) return `At this angle a cloverleaf's outer ramps must leave and join the highways at least ${shortest} m from the crossing, outside its loops`;
  const reach = leave + margin;
  const aProblem = straightProblem(net, c, u.x, u.z, -reach, reach, leave, "highway", c.highwayLevel, "first highway");
  if (aProblem) return aProblem;
  const bProblem = straightProblem(net, c, w.x, w.z, -reach, reach, leave, "highway", c.roadLevel, "second highway");
  if (bProblem) return bProblem;

  // Where each ramp meets a half highway, as a distance from the crossing: ends closer than a piece of highway allows share one node.
  const apart = ROAD_BUILD.minLength + ROAD_BUILD.mergeDistance;
  const taken: number[][] = [[], [], [], []];
  const share = (half: number, t: number): number => {
    for (const n of taken[half] ?? []) if (Math.abs(n - t) < apart) return n;
    taken[half]?.push(t);
    return t;
  };
  const at = (half: number, t: number) => {
    const h = halves[half] as (typeof halves)[number];
    return { x: c.x + t * h.d.x, z: c.z + t * h.d.z };
  };
  const r2 = Math.sqrt(0.5);
  const tan225 = Math.sqrt(2) - 1;
  const all: Record<string, PlanItemInput[]> = {};
  quadrants.forEach((qd, i) => {
    const n = i + 1;
    const pi = i;
    const qi = (i + 1) % 4;
    const E = at(pi, share(pi, qd.e));
    const F = at(qi, share(qi, qd.e));
    const S = { x: E.x + leg * qd.d.x, z: E.z + leg * qd.d.z };
    const S2 = { x: F.x + leg * qd.d.x, z: F.z + leg * qd.d.z };
    const C = { x: (S.x + S2.x) / 2, z: (S.z + S2.z) / 2 };
    const across = norm(S2.x - S.x, S2.z - S.z);
    const loop: PlanItemInput[] = [{ kind: "road", from: point(E.x, E.z), to: point(S.x, S.z), type: "highwayRamp", levels: [qd.p.level, qd.q.level] }];
    // Half a circle round C from S to S2 in 45 degree pieces, each with its control where the circle's tangents at its ends meet.
    const cosOf = [1, r2, 0, -r2, -1];
    const sinOf = [0, r2, 1, r2, 0];
    const R = qd.radius;
    const on = (j: number) => ({ x: C.x + R * (-(cosOf[j] ?? 0) * across.x + (sinOf[j] ?? 0) * qd.d.x), z: C.z + R * (-(cosOf[j] ?? 0) * across.z + (sinOf[j] ?? 0) * qd.d.z) });
    const heading = (j: number) => ({ x: (sinOf[j] ?? 0) * across.x + (cosOf[j] ?? 0) * qd.d.x, z: (sinOf[j] ?? 0) * across.z + (cosOf[j] ?? 0) * qd.d.z });
    for (let j = 0; j < 4; j++) {
      const a = on(j);
      const b = on(j + 1);
      const h = heading(j);
      loop.push({ kind: "road", from: point(a.x, a.z), to: point(b.x, b.z), control: point(a.x + R * tan225 * h.x, a.z + R * tan225 * h.z), type: "highwayRamp", levels: [qd.q.level, qd.q.level] });
    }
    loop.push({ kind: "road", from: point(S2.x, S2.z), to: point(F.x, F.z), type: "highwayRamp", levels: [qd.q.level, qd.q.level] });
    all[`loop${n}`] = loop;
    const from = at(qi, share(qi, leave));
    const to = at(pi, share(pi, leave));
    all[`outer${n}`] = [{ kind: "road", from: point(from.x, from.z), to: point(to.x, to.z), type: "highwayRamp", levels: [qd.q.level, qd.p.level] }];
  });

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
  return { items, names };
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
  if (template !== undefined && template !== "diamond" && template !== "trumpet" && template !== "directionalT" && template !== "cloverleaf")
    return refuse(`There is no interchange template "${String(template)}"`);
  const forT = template === "trumpet" || template === "directionalT";
  const junction = readJunction(state.roads, x, z);
  let trumpetRefusal: string | null = null;
  if (typeof junction !== "string" && template !== "diamond" && template !== "cloverleaf") {
    // The trumpet is the default for a T; the directional T where asked for, or where the trumpet does not fit.
    const first: TTemplate = template === "directionalT" ? "directionalT" : "trumpet";
    const other: TTemplate = first === "trumpet" ? "directionalT" : "trumpet";
    const drafted = draftTrumpet(state, junction, options, first);
    if (drafted.ok) {
      // Whether the other fits as the generator would lay it out, not with this draft's lengths: a length dragged far does not take its button away.
      const plain: InterchangeOptions = {};
      if (options.cross !== undefined) plain.cross = options.cross;
      if (options.loop !== undefined) plain.loop = options.loop;
      if (draftTrumpet(state, junction, plain, other).ok) drafted.fits = ["trumpet", "directionalT"];
      return drafted;
    }
    if (forT) return drafted;
    const instead = draftTrumpet(state, junction, options, other);
    if (instead.ok) return instead;
    trumpetRefusal = drafted.reason;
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
  const laid = diamond(state, crossing, options);
  if (typeof laid === "string") return refuse(trumpetRefusal ?? laid);
  const rehearsed = rehearseItemInputs(state, laid.items);
  if (rehearsed !== null) return refuse(trumpetRefusal ?? `The ${rampWords(laid.names[rehearsed.item] ?? "")} cannot be built: ${rehearsed.reason}`);
  return { ok: true, template: "diamond", fits: ["diamond"], crossing, items: laid.items, names: laid.names };
}

/** A cloverleaf drafted at the crossing of two highways, rehearsed. */
function draftCloverleaf(state: SimState, crossing: InterchangeCrossing, options: InterchangeOptions): InterchangeResult {
  const laid = cloverleaf(state, crossing, options);
  if (typeof laid === "string") return refuse(laid);
  const rehearsed = rehearseItemInputs(state, laid.items);
  if (rehearsed !== null) return refuse(`The ${cloverleafWords(laid.names[rehearsed.item] ?? "") ?? "ramp"} cannot be built: ${rehearsed.reason}`);
  return { ok: true, template: "cloverleaf", fits: ["cloverleaf"], crossing, items: laid.items, names: laid.names };
}

/** A trumpet or a directional T drafted at junction `j`, rehearsed. */
function draftTrumpet(state: SimState, junction: InterchangeJunction, options: InterchangeOptions, template: TTemplate = "trumpet"): InterchangeResult {
  const laid = trumpet(state, junction, options, template);
  if (typeof laid === "string") return refuse(laid);
  const rehearsed = rehearseItemInputs(state, laid.items);
  if (rehearsed !== null) return refuse(`The ${TRUMPET_WORDS[laid.names[rehearsed.item] ?? ""] ?? "ramp"} cannot be built: ${rehearsed.reason}`);
  return { ok: true, template, fits: [template], junction, items: laid.items, names: laid.names };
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

