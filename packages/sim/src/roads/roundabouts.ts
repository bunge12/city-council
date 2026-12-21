// The roundabout generator (M5.6-16, #827). It reads the ground junction
// nearest a point and returns a roundabout as plan items: the end of each
// road cut back to the ring, then the ring itself, one-way pieces running
// counter-clockwise seen from above, the way traffic keeping right goes
// round. Each road keeps its own direction and meets the ring where it was
// cut. It never returns a plan the sim would refuse: the items are
// rehearsed as plan mode rehearses them (PRD, "Roundabout tool").
//
// It is pure. It changes nothing in state, and uses only add, subtract,
// multiply, divide and `Math.sqrt` (CLAUDE.md rule 6). The ring is built
// from the curves `BuildRoad` takes: each piece runs between two points on
// the circle with its control point where the circle's tangents there meet,
// `2R(u + v) / |u + v|²` from the centre for unit vectors u and v. The point
// halfway round between two others is their unit vectors added and scaled
// back to the radius, so no angle is ever worked out.

import type { PlanItemInput } from "../plans/commands";
import { rehearseItemInputs } from "../plans/preview";
import type { SimState } from "../state";
import { ROAD_BUILD, ROAD_TYPES } from "./balance";
import { snapToGrid } from "./build";
import { minRadius, quadPoint, segmentQuad, type Quad } from "./curve";
import { planSection } from "./edit";
import { INTERCHANGE_BALANCE } from "./interchanges";
import { LEVEL_GROUND, NETWORK_ROAD, curveLength, isNode, segmentsAt, type RoadNetwork } from "./network";
import { NETWORKS_ROAD, roadIndexOf, segmentsInBox } from "./spatial";
import { roadTypeOf } from "./types";

/** What a player can change in a roundabout's draft. The generator picks the rest. */
export interface RoundaboutOptions {
  /** The ring's centre line radius, metres, from the balance file's smallest to its largest. The smallest that fits if left out. */
  radius?: number;
  /** The ring's lanes, 1 to 3. From the widest road that joins if left out: 1 for streets, 2 with an avenue, 3 with a large avenue. */
  lanes?: number;
}

/** A drafted roundabout: the plan items to add, in the order to build them, and what they were drafted from. */
export interface RoundaboutDraft {
  ok: true;
  /** The junction it replaces, and where it was. */
  node: number;
  x: number;
  z: number;
  /** How many roads join the ring. */
  arms: number;
  radius: number;
  /** The smallest radius that fits this junction, and the largest any ring may have: the range of the tool's handle. */
  smallest: number;
  largest: number;
  lanes: number;
  /** The ring's road type. */
  type: string;
  items: PlanItemInput[];
  /** What each item is: "cut" for a road cut back to the ring, "ring" for a piece of the ring. */
  names: ("cut" | "ring")[];
}

export type RoundaboutResult = RoundaboutDraft | { ok: false; reason: string };

/** The ring types by lane count, 1 to 3 (M5.6-11). */
export const RING_TYPES = ["roundabout1", "roundabout2", "roundabout3"] as const;

/** What draftRoundabout says where there is no junction near the point at all, which the tool shows nothing for. */
export const NO_JUNCTION = "There is no junction here";

const refuse = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

type Pt = { x: number; z: number };

/** The ring's curve radius: the tightest a ring piece may turn. */
const RING_CURVE = Math.min(...RING_TYPES.map((id) => ROAD_TYPES.find((t) => t.id === id)?.minCurveRadius ?? 12));

/** Lanes a ring takes for a road: as many as it has each way, one for a street, two for an avenue, three for a large avenue or a 3-lane one-way. */
const ringLanesFor = (t: { lanesForward: number; lanesBackward: number } | undefined): number => Math.min(RING_TYPES.length, Math.max(1, t?.lanesForward ?? 1, t?.lanesBackward ?? 0));

/** `x` to the nearest thousandth of a metre, with floor alone, so radii stepped by a tenth stay exact tenths. */
const thousandth = (x: number): number => Math.floor(x * 1000 + 0.5) / 1000;

/** The road segments at `node`. */
const roadsAt = (net: RoadNetwork, node: number): number[] => segmentsAt(net, node).filter((s) => net.segNetwork[s] === NETWORK_ROAD);

/**
 * The live node nearest (x, z) within the find radius with a road at it,
 * or -1: a junction of three roads or more before any other node, so a
 * joint or a road's end nearer the point does not hide one.
 */
function nearestNode(net: RoadNetwork, x: number, z: number): number {
  const r = INTERCHANGE_BALANCE.find.radius;
  let best = -1;
  let bestRank = Infinity;
  for (const seg of segmentsInBox(roadIndexOf(net), x - r, z - r, x + r, z + r, NETWORKS_ROAD)) {
    for (const node of [net.segA[seg] ?? -1, net.segB[seg] ?? -1]) {
      if (!isNode(net, node) || node === best) continue;
      const dx = (net.nodeX[node] ?? 0) - x;
      const dz = (net.nodeZ[node] ?? 0) - z;
      const d2 = dx * dx + dz * dz;
      if (d2 > r * r) continue;
      // Any junction ranks ahead of any other node; nearer first within each.
      const rank = (roadsAt(net, node).length >= 3 ? 0 : 4 * r * r) + d2;
      if (rank < bestRank) {
        best = node;
        bestRank = rank;
      }
    }
  }
  return best;
}

/**
 * The junction `draftRoundabout` would read for point (x, z), or -1 where
 * the node it reads is no junction of three roads or more, or there is none:
 * every point that finds the same node gets the same answer, so a tool can
 * keep the answer by it, and show nothing at a road's end or a joint.
 */
export function roundaboutSite(state: SimState, x: number, z: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return -1;
  const node = nearestNode(state.roads, x, z);
  return node >= 0 && roadsAt(state.roads, node).length >= 3 ? node : -1;
}

/**
 * A place round the circle as a number that grows counter-clockwise seen
 * from above (x east, z south), from 0 up to 4: a stand-in for the angle
 * that needs no trigonometry, for sorting the arms round the ring.
 */
function around(u: Pt): number {
  const X = u.x;
  const Y = -u.z;
  const p = Y / (Math.abs(X) + Math.abs(Y));
  if (X < 0) return 2 - p;
  return Y < 0 ? 4 + p : p;
}

/** The unit vector halfway round the circle from u counter-clockwise to v. */
function halfway(u: Pt, v: Pt): Pt {
  // In x east and y north, counter-clockwise is the positive turn.
  const cross = u.x * -v.z - -u.z * v.x;
  const sx = u.x + v.x;
  const sz = u.z + v.z;
  const l = Math.sqrt(sx * sx + sz * sz);
  if (l < 1e-9) return { x: u.z, z: -u.x }; // Half a turn apart: a quarter turn on from u.
  return cross >= 0 ? { x: sx / l, z: sz / l } : { x: -sx / l, z: -sz / l };
}

/** The ring piece from u to v on the circle of radius r round c, counter-clockwise and less than half a turn: its curve. */
function piece(c: Pt, r: number, u: Pt, v: Pt): Quad | null {
  const cross = u.x * -v.z - -u.z * v.x;
  if (cross <= 0) return null;
  const sx = u.x + v.x;
  const sz = u.z + v.z;
  const k = (2 * r) / (sx * sx + sz * sz);
  return { ax: c.x + r * u.x, az: c.z + r * u.z, cx: c.x + k * sx, cz: c.z + k * sz, bx: c.x + r * v.x, bz: c.z + r * v.z };
}

const lengthOf = (q: Quad): number => curveLength(q.ax, q.az, q.cx, q.cz, q.bx, q.bz);

/**
 * The ring between two arms, from u counter-clockwise to v at radius r
 * round c: the fewest pieces, halving each until it keeps to the ring's
 * curve radius, as unit vectors from the first to the last. Null when a
 * piece that does is shorter than `minLength`.
 */
function arc(c: Pt, r: number, u: Pt, v: Pt, depth = 0): Pt[] | null {
  const q = piece(c, r, u, v);
  // Less than a quarter turn, and no tighter than the ring may turn.
  const dot = u.x * v.x + u.z * v.z;
  if (q && dot > 0 && minRadius(q) >= RING_CURVE) return lengthOf(q) >= ROAD_BUILD.minLength ? [u, v] : null;
  if (depth > 6) return null;
  const m = halfway(u, v);
  const first = arc(c, r, u, m, depth + 1);
  const second = first && arc(c, r, m, v, depth + 1);
  return first && second ? [...first, ...second.slice(1)] : null;
}

/** Points sampled along another road to find whether it reaches in to the ring. */
const CROSS_SAMPLES = 32;

/**
 * Most rings the search lets the sim refuse before it gives up. The sim
 * measures a piece after it is snapped to the build grid, so a ring that
 * fits on paper can come out a little short or tight, and the next step
 * usually clears it. A refusal that does not clear, as one for water or a
 * slope, would otherwise rehearse every radius up to the largest, and the
 * tool drafts on hover.
 */
const REHEARSALS = 20;

/** One segment of a road leaving the junction, read for the ring. */
interface Link {
  seg: number;
  /** Whether the segment's end toward the junction is its A end. */
  fromA: boolean;
  shape: Quad;
}

/**
 * One road at the junction: its first segment, and the segments it runs on
 * through after that, as far as the ring has needed to look. A road drawn
 * in several strokes, or cut by an edit, reaches the ring as a chain of
 * segments joined end to end, and the ring takes the ones inside it whole.
 */
interface Arm {
  links: Link[];
}

/** The parameter along `link`'s curve, from its end toward the junction, where it is `r` from the centre, or null where its far end is no further out. */
function reach(link: Link, c: Pt, r: number): number | null {
  const at = (t: number) => quadPoint(link.shape, link.fromA ? t : 1 - t);
  const far = at(1);
  if ((far.x - c.x) * (far.x - c.x) + (far.z - c.z) * (far.z - c.z) <= r * r) return null;
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    const p = at(mid);
    if ((p.x - c.x) * (p.x - c.x) + (p.z - c.z) * (p.z - c.z) < r * r) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** A refusal of `ringAt` that no larger ring changes, which ends the search for one. */
interface Final {
  final: string;
  /** Whether the road simply ends there. */
  end?: boolean;
}

const nameOf = (net: RoadNetwork, seg: number): string => roadTypeOf(net, net.segType[seg] ?? 0)?.name.toLowerCase() ?? "road";

/** The road at `seg` named with its article: "a street", "an avenue". */
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const aRoad = (net: RoadNetwork, seg: number): string => {
  const name = nameOf(net, seg);
  return `${/^[aeiou]/.test(name) ? "an" : "a"} ${name}`;
};

/**
 * The segment the road on `link` carries on along past its far end, or why
 * a ring reaching past that end cannot take it: the road ends there, or
 * another road meets it, or it leaves the ground or turns into a road a
 * ring cannot join. Every reason holds for any larger ring too. `taken`
 * holds the segments the ring has read already, so a road that comes back
 * is caught.
 */
function onFrom(net: RoadNetwork, junction: number, link: Link, r: number, taken: ReadonlySet<number>): Link | Final {
  const name = capital(aRoad(net, link.seg));
  const far = link.fromA ? (net.segB[link.seg] ?? -1) : (net.segA[link.seg] ?? -1);
  const at = segmentsAt(net, far);
  if (far === junction) return { final: "A road loops back to this junction: a ring cannot meet it twice" };
  if (at.length === 1) return { final: `${name} at the junction ends ${r} m or less from it, before a ring could meet it: each road must run on ${ROAD_BUILD.minLength} m past the ring`, end: true };
  if (at.length > 2) return { final: `Another junction is too close to this one for a ring of ${r} m: the ring would cover it or leave less than ${ROAD_BUILD.minLength} m of road before it` };
  const seg = at[0] === link.seg ? (at[1] as number) : (at[0] as number);
  if (taken.has(seg)) return { final: "A road loops back to this junction: a ring cannot meet it twice" };
  const kind = roadTypeOf(net, net.segType[seg] ?? 0)?.kind;
  if (net.segNetwork[seg] !== NETWORK_ROAD || kind === "highway" || kind === "highwayRamp" || kind === "roundabout") {
    return { final: `${name} at the junction turns into another kind of road too close to it for a ring of ${r} m` };
  }
  const fromA = net.segA[seg] === far;
  if ((fromA ? net.segLevelA[seg] : net.segLevelB[seg]) !== LEVEL_GROUND) return { final: `${name} at the junction leaves the ground too close to it for a ring of ${r} m` };
  return { seg, fromA, shape: segmentQuad(net, seg) };
}

/** Where the ring at radius r meets each arm: the segment it cuts, how far along, the point, and the segments inside the ring before it. */
interface Cut {
  arm: Arm;
  /** How many of the arm's links lie wholly inside the ring: the one it cuts is the next. */
  inside: number;
  t: number;
  at: Pt;
}

/** The ring at radius r for `arms`, as the points round it from each arm in turn, or why it does not fit. */
function ringAt(net: RoadNetwork, junction: number, c: Pt, r: number, arms: readonly Arm[]): { cuts: Cut[]; pieces: Quad[] } | string | Final {
  const cuts: Cut[] = [];
  // The segments read at this radius, for catching a road that comes back: each road's first, then each one walked out along. A longer chain an earlier radius read is not counted, so every radius gets the answer it would get alone.
  const taken = new Set<number>(arms.map((a) => (a.links[0] as Link).seg));
  for (const arm of arms) {
    // Out along the road to the segment the ring crosses, reading more of it where a smaller ring did not need to.
    let inside = 0;
    let t: number | null;
    for (;;) {
      const link = arm.links[inside] as Link;
      t = reach(link, c, r);
      if (t !== null) break;
      const next = onFrom(net, junction, link, r, taken);
      if ("final" in next) return next;
      if (inside + 1 >= arm.links.length) arm.links.push(next);
      taken.add(next.seg);
      inside++;
    }
    const link = arm.links[inside] as Link;
    const section: [number, number] = link.fromA ? [0, t] : [1 - t, 1];
    const plan = planSection(net, link.seg, section);
    // The stretch inside the ring is too short to cut off on its own, or the segment cannot be cut: a larger ring takes more of it, or the next segment.
    if (typeof plan === "string") return `A ring of ${r} m cannot cut back ${aRoad(net, link.seg)} here: ${plan}`;
    const cut = plan.cuts[0];
    if (cut === undefined) {
      // What is left of the segment past the ring is too short to keep. Where the road carries on, a larger ring cuts the next segment instead.
      const next = onFrom(net, junction, link, r, taken);
      if ("final" in next) return next.end ? { final: `${capital(aRoad(net, link.seg))} at the junction ends too soon for a ring: a ring of ${r} m leaves less than ${ROAD_BUILD.minLength} m of it` } : next;
      if (inside + 1 >= arm.links.length) arm.links.push(next);
      return `A ring of ${r} m would leave less than ${ROAD_BUILD.minLength} m of ${aRoad(net, link.seg)} between it and the next piece of that road`;
    }
    cuts.push({ arm, inside, t, at: { x: cut.x, z: cut.z } });
  }
  // No other road may reach in to the ring's centre line: the ring would cross it, or leave it inside the island. A larger ring only takes in more of it.
  const used = new Set<number>();
  for (const k of cuts) for (let i = 0; i <= k.inside; i++) used.add((k.arm.links[i] as Link).seg);
  for (const seg of segmentsInBox(roadIndexOf(net), c.x - r, c.z - r, c.x + r, c.z + r, NETWORKS_ROAD)) {
    if (used.has(seg) || net.segNetwork[seg] !== NETWORK_ROAD) continue;
    const q = segmentQuad(net, seg);
    for (let i = 0; i <= CROSS_SAMPLES; i++) {
      const p = quadPoint(q, i / CROSS_SAMPLES);
      if ((p.x - c.x) * (p.x - c.x) + (p.z - c.z) * (p.z - c.z) < r * r) {
        return { final: `${capital(aRoad(net, seg))} that does not meet this junction comes within ${r} m of it: a ring here would cross it` };
      }
    }
  }
  // Round the ring counter-clockwise, each arm's point on it in turn.
  const units = cuts.map((k) => {
    const dx = k.at.x - c.x;
    const dz = k.at.z - c.z;
    const l = Math.sqrt(dx * dx + dz * dz);
    return { k, u: { x: dx / l, z: dz / l } };
  });
  units.sort((a, b) => around(a.u) - around(b.u));
  const round: Pt[] = [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i]?.u as Pt;
    const v = units[(i + 1) % units.length]?.u as Pt;
    if (Math.abs(around(u) - around(v)) < 1e-9) return { final: "Two roads leave the junction the same way: the ring cannot meet both" };
    const between = arc(c, r, u, v);
    if (between === null) return `Two roads leave the junction too close together for a ring of ${r} m: the ring between them would be shorter than ${ROAD_BUILD.minLength} m or tighter than its ${RING_CURVE} m curve`;
    round.push(...between.slice(0, -1));
  }
  // The pieces as they will be built: from each arm's cut exactly, where the road will end, and joints between on the circle, all on the build grid.
  const armAt = new Map<Pt, Pt>(units.map((x) => [x.u, x.k.at]));
  const onRing = (u: Pt): Pt => armAt.get(u) ?? { x: c.x + r * u.x, z: c.z + r * u.z };
  const pieces: Quad[] = [];
  for (let i = 0; i < round.length; i++) {
    const u = round[i] as Pt;
    const v = round[(i + 1) % round.length] as Pt;
    const q = piece(c, r, u, v);
    if (!q) return "The ring could not be laid out";
    const from = onRing(u);
    const to = onRing(v);
    const built: Quad = { ax: snapToGrid(from.x), az: snapToGrid(from.z), cx: snapToGrid(q.cx), cz: snapToGrid(q.cz), bx: snapToGrid(to.x), bz: snapToGrid(to.z) };
    if (minRadius(built) < RING_CURVE || lengthOf(built) < ROAD_BUILD.minLength) return `A ring of ${r} m is too tight between the roads here`;
    pieces.push(built);
  }
  return { cuts: units.map((x) => x.k), pieces };
}

/** The plan items for a ring laid out by `ringAt`, in the order to build them, and what each is. */
function itemsOf(net: RoadNetwork, ring: { cuts: Cut[]; pieces: Quad[] }, type: string): { items: PlanItemInput[]; names: ("cut" | "ring")[] } {
  const items: PlanItemInput[] = [];
  const names: ("cut" | "ring")[] = [];
  const remove = (link: Link, section?: [number, number]) => {
    const { seg, shape } = link;
    const ends: [number, number, number, number] = [shape.ax, shape.az, shape.bx, shape.bz];
    const seen = roadTypeOf(net, net.segType[seg] ?? 0)?.id ?? "street";
    items.push(section ? { kind: "removeRoad", segment: seg, ends, seen, section } : { kind: "removeRoad", segment: seg, ends, seen });
    names.push("cut");
  };
  for (const { arm, inside, t } of ring.cuts) {
    // The segments wholly inside the ring go, and the one it crosses is cut back to it.
    for (let i = 0; i < inside; i++) remove(arm.links[i] as Link);
    const link = arm.links[inside] as Link;
    remove(link, link.fromA ? [0, t] : [1 - t, 1]);
  }
  for (const q of ring.pieces) {
    items.push({ kind: "road", from: { x: q.ax, z: q.az }, to: { x: q.bx, z: q.bz }, control: { x: q.cx, z: q.cz }, type });
    names.push("ring");
  }
  return { items, names };
}

/** Why the sim would refuse a ring's items, from the rehearsal, or null where it would build them. */
function rehearse(state: SimState, items: readonly PlanItemInput[], names: readonly ("cut" | "ring")[]): string | null {
  const rehearsed = rehearseItemInputs(state, items);
  if (rehearsed === null) return null;
  const what = names[rehearsed.item] === "cut" ? "A road cannot be cut back to the ring" : "The ring cannot be built";
  return `${what}: ${rehearsed.reason}`;
}

/**
 * Drafts a roundabout at the ground junction nearest (x, z) on `state`'s
 * roads, as plan items that plan mode would accept, or says why it cannot.
 * Changes nothing.
 */
export function draftRoundabout(state: SimState, x: number, z: number, options: RoundaboutOptions = {}): RoundaboutResult {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return refuse("A roundabout needs a point with a finite x and z");
  const { minRadius: smallestRing, maxRadius, radiusStep } = INTERCHANGE_BALANCE.roundabout;
  const net = state.roads;
  const node = nearestNode(net, x, z);
  if (node < 0) return refuse(NO_JUNCTION);
  const segs = roadsAt(net, node);
  if (segs.length < 3 || segs.length > 5) return refuse(`A roundabout replaces a junction of three to five roads: ${segs.length === 1 ? "this is the end of a road" : `${segs.length} roads meet here`}`);
  const types = segs.map((s) => roadTypeOf(net, net.segType[s] ?? 0));
  if (types.some((t) => t?.kind === "highway" || t?.kind === "highwayRamp")) return refuse("A roundabout cannot join a highway or a highway ramp");
  if (types.some((t) => t?.kind === "roundabout")) return refuse("This junction is on a roundabout already");
  if (segs.some((s) => (net.segA[s] === node ? net.segLevelA[s] : net.segLevelB[s]) !== LEVEL_GROUND)) return refuse("A roundabout stays on the ground: this junction is raised or lowered");
  if (segs.some((s) => net.segA[s] === net.segB[s])) return refuse("A road loops back to this junction: a ring cannot meet it twice");

  const lanes = options.lanes ?? Math.max(...types.map(ringLanesFor));
  if (!Number.isInteger(lanes) || lanes < 1 || lanes > RING_TYPES.length) return refuse(`A ring has 1 to ${RING_TYPES.length} lanes`);
  const type = RING_TYPES[lanes - 1] as string;

  const c = { x: net.nodeX[node] ?? 0, z: net.nodeZ[node] ?? 0 };
  const arms: Arm[] = segs.map((seg) => ({ links: [{ seg, fromA: net.segA[seg] === node, shape: segmentQuad(net, seg) }] }));

  // The smallest radius whose ring fits and that the sim would build, stepping out from the smallest ring. A ring the rehearsal refuses, say for a road it would cross, may clear it a step further out.
  let smallest: number | null = null;
  let found: { items: PlanItemInput[]; names: ("cut" | "ring")[] } | null = null;
  let lastRefusal: string | null = null;
  let refusals = 0;
  for (let r = smallestRing; r <= maxRadius; r = thousandth(r + radiusStep)) {
    const ring = ringAt(net, node, c, r, arms);
    if (typeof ring === "object" && "final" in ring) return refuse(`No ring fits this junction. ${ring.final}`);
    if (typeof ring === "string") {
      lastRefusal = ring;
      continue;
    }
    const drafted = itemsOf(net, ring, type);
    const refused = rehearse(state, drafted.items, drafted.names);
    if (refused !== null) {
      lastRefusal = refused;
      if (++refusals > REHEARSALS) break;
      continue;
    }
    smallest = r;
    found = drafted;
    break;
  }
  if (smallest === null || found === null) return refuse(`No ring up to ${maxRadius} m fits this junction. ${lastRefusal ?? ""}`.trim());
  const radius = options.radius ?? smallest;
  if (!Number.isFinite(radius) || radius < smallestRing || radius > maxRadius) return refuse(`A ring's radius is ${smallestRing} to ${maxRadius} m`);
  if (radius < smallest) return refuse(`This junction needs a ring of at least ${smallest} m`);
  if (radius !== smallest) {
    const ring = ringAt(net, node, c, radius, arms);
    if (typeof ring === "string") return refuse(ring);
    if ("final" in ring) return refuse(ring.final);
    found = itemsOf(net, ring, type);
    const refused = rehearse(state, found.items, found.names);
    if (refused !== null) return refuse(refused);
  }
  return { ok: true, node, x: c.x, z: c.z, arms: segs.length, radius, smallest, largest: maxRadius, lanes, type, items: found.items, names: found.names };
}
