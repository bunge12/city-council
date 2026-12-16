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
import { BUILD_LEVELS } from "./levels";
import { NETWORK_ROAD, isSegment, type RoadNetwork } from "./network";
import { minRadius, nearestOnQuad, segmentQuad } from "./curve";
import { NETWORKS_ROAD, roadIndexOf, segmentsInBox } from "./spatial";
import { roadTypeOf } from "./types";

/** The interchange balance file, as the generator reads it. */
export interface InterchangeBalance {
  find: { radius: number };
  fit: { maxCosine: number; straightness: number; sampleStep: number; margin: number };
  diamond: { leave: number; land: number; departure: number; min: number; max: number };
}

/** The lengths the generator lays templates out with (balance/interchanges.json). */
export const INTERCHANGE_BALANCE: InterchangeBalance = interchangeBalance;

/** The templates the generator knows. */
export type InterchangeTemplate = "diamond";

/**
 * A diamond's four ramps. `1` is traffic going the way the highway was
 * drawn through the crossing, `2` traffic going against it. An exit leaves
 * the highway before the crossing; an entry joins it after.
 */
export const DIAMOND_RAMPS = ["exit1", "entry2", "entry1", "exit2"] as const;
export type DiamondRamp = (typeof DIAMOND_RAMPS)[number];

/** What a player can change in a draft. Each is optional; the balance file gives the rest. */
export interface InterchangeOptions {
  /** The template, among those that fit. The first that fits if left out. */
  template?: InterchangeTemplate;
  /** How far from the crossing the ramps leave and join the highway, metres. */
  leave?: number;
  /** How far from the crossing the ramps land on the road, metres. */
  land?: number;
  /** The ramps to build, for a half interchange or one beside water. Every one if left out. */
  keep?: readonly DiamondRamp[];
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
  crossing: InterchangeCrossing;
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

/**
 * Slack on the angle fit: roads drawn on the build grid at 60 degrees come
 * out a little under, and the PRD's limit is "about" 60 to 120.
 */
const COSINE_SLACK = 1e-3;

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
  const near = segmentsInBox(index, Math.max(0, x - r), Math.max(0, z - r), x + r, z + r, NETWORKS_ROAD);
  const highways = near.filter((seg) => kindOf(net, seg) === "highway");
  if (highways.length === 0) return "There is no highway here";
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
  return "No road crosses the highway here";
}

/**
 * Why the roads of `kind` at `level` do not run straight along the line
 * through the crossing in direction (dx, dz), from `from` to `to` metres
 * along it, or null when they do: every `sampleStep`, a segment of that kind
 * lies within `straightness` of the line, and at that one level up to
 * `flat` metres from the crossing, where the ramps join it. Past that it
 * may climb, as the fixed diamond's highway does from its ramps' junctions.
 */
function straightProblem(net: RoadNetwork, c: InterchangeCrossing, dx: number, dz: number, from: number, to: number, flat: number, kind: string, level: number, what: string): string | null {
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

/**
 * Drafts an interchange at (x, z) on `state`'s roads, as plan items that
 * plan mode would accept, or says why it cannot. Changes nothing.
 */
export function draftInterchange(state: SimState, x: number, z: number, options: InterchangeOptions = {}): InterchangeResult {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return refuse("An interchange needs a point with a finite x and z");
  const template = options.template ?? "diamond";
  if (template !== "diamond") return refuse(`There is no interchange template "${String(template)}"`);
  const crossing = readCrossing(state.roads, x, z);
  if (typeof crossing === "string") return refuse(crossing);
  const laid = diamond(state, crossing, options);
  if (typeof laid === "string") return refuse(laid);
  const rehearsed = rehearseItemInputs(state, laid.items);
  if (rehearsed !== null) return refuse(`The ${rampWords(laid.names[rehearsed.item] ?? "")} cannot be built: ${rehearsed.reason}`);
  return { ok: true, template, fits: ["diamond"], crossing, items: laid.items, names: laid.names };
}

/** A ramp's name in words: "exit1" is "first exit ramp". */
function rampWords(name: string): string {
  const which = name.endsWith("1") ? "first" : "second";
  return `${which} ${name.startsWith("exit") ? "exit" : "entry"} ramp`;
}
