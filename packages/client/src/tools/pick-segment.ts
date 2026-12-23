// Picking a road segment under the pointer, for the bulldoze and upgrade
// tools (issue M1-13). Client work only: it reads the mirror's read-only
// copy of the roads through the sim's spatial index and returns a segment
// id, which the tools put in a command the sim checks like any other.
//
// The spatial index finds the segments near the point on the ground under
// the pointer, and near the point where the pointer's ray crosses the level
// of a bridge deck, since a deck stands above the water the ground pick
// lands on. Each of those is then measured on screen: points along it, at
// the height it is drawn at, are projected, and the pointer's distance to
// that line less half the road's drawn width is its distance. So the pick
// distance is in screen pixels at every zoom and tilt, a curve is measured
// along the curve, a bridge where its deck is drawn, and of two roads close
// together the one the pointer is over wins. Ties go to the nearer centre
// line, then the lower id. A drag passes `prefer`, the segment it took last,
// which wins while the pointer is still on it: at a junction every road
// meeting there is under the pointer, and a drag along one road should not
// take the roads that cross it.
//
// A road off the ground (M5-09) is picked where it is drawn, not where the
// ground under it is: the page also passes where the pointer's ray crosses
// each raised level's height and, in the underground view, the tunnel's, so
// the index finds roads drawn there. A raised road is picked only where its
// deck is under the pointer, with none of the few pixels' grace a road on
// the ground gets, since something else may be drawn beside or under it. A
// stretch drawn below the ground, a tunnel or the buried part of a ramp, is
// picked only in the underground view, where it is drawn; elsewhere the
// terrain hides it. With `decks`, only raised roads' decks are picked: the
// bulldozer asks that first, ahead of the buildings a deck is drawn over.
//
// Trigonometry and rounding are fine here: only the id reaches the sim.

import {
  LEVEL_BRIDGE,
  LEVEL_BORE,
  LEVEL_VIADUCT,
  evenGradeHeight,
  LEVEL_GROUND,
  NETWORKS_ROAD,
  NONE,
  ROAD_TYPES,
  bridgeDeckHeight,
  bridgeDeckLevel,
  heightAt,
  levelOffset,
  roadIndexOf,
  segmentsInBox,
  type RoadNetwork,
  type Terrain,
} from "@city-council/sim";
import { isRaised, levelLift, liveRoadSegment, segPath, type RoadNet, type SegPath } from "../render/road-geometry";
import { PICK } from "./config";

/** What picking needs from the view at the pointer. */
export interface PickView {
  /** The pointer over the canvas, CSS pixels. */
  pointer: { x: number; y: number };
  /** The ground under the pointer, or null when the pointer is on sky. */
  ground: { x: number; z: number } | null;
  /** Where the pointer's ray crosses the bridge deck level, or null. */
  deck: { x: number; z: number } | null;
  /** Where the pointer's ray crosses the other levels' heights over the ground under it, for roads drawn off the ground. */
  levels?: readonly { x: number; z: number }[];
  /** The underground view is on: what is drawn below the ground can be picked. */
  underground?: boolean;
  /** Metres one CSS pixel covers on the ground near the pointer. */
  metresPerPixel: number;
  /** Screen point, CSS pixels, where world point (x, y, z) is drawn. */
  project(x: number, y: number, z: number): { x: number; y: number };
}

/** Half the widest road's width, metres: how far past a centre line a road's surface reaches. */
const MAX_HALF_WIDTH = Math.max(...ROAD_TYPES.map((t) => t.width)) / 2;

/** The height segment `seg` is drawn at, `s` metres along it from node A. */
export function drawnHeight(net: RoadNet, terrain: Terrain, path: SegPath, s: number): number {
  const seg = path.seg;
  if (net.segLevelA[seg] === LEVEL_BRIDGE) {
    const hA = net.nodeHeight[net.segA[seg] ?? 0] ?? 0;
    const hB = net.nodeHeight[net.segB[seg] ?? 0] ?? 0;
    return bridgeDeckHeight(hA, hB, path.length, s, bridgeDeckLevel(terrain.waterLevel), path.type.maxSlope);
  }
  // A bridge or tunnel on an even grade, at its line between its nodes (#967).
  if (net.segLevelA[seg] === LEVEL_VIADUCT || net.segLevelA[seg] === LEVEL_BORE) {
    return evenGradeHeight(net.nodeHeight[net.segA[seg] ?? 0] ?? 0, net.nodeHeight[net.segB[seg] ?? 0] ?? 0, path.length, s);
  }
  const p = path.point(s);
  return heightAt(terrain, p.x, p.z) + (isRaised(net, seg) ? levelLift(net, seg, s, path.length) : 0);
}

/** Distance in pixels from `p` to the line from `a` to `b`. */
function toLine(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const len2 = ex * ex + ey * ey;
  let t = len2 > 0 ? ((p.x - a.x) * ex + (p.y - a.y) * ey) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(a.x + ex * t - p.x, a.y + ey * t - p.y);
}

/** Metres a road may be drawn below or above the ground under it and still count as on it. */
const ON_GROUND = 0.5;

/**
 * Which stretches of a road can be picked: every stretch, only those drawn
 * at or above the ground (the normal view, where the terrain hides the
 * rest), or only those drawn above it (a raised road's deck).
 */
export type PickStretches = "all" | "visible" | "deck";

/**
 * How far the pointer is from segment `seg` as drawn: to its centre line, and
 * to its edge. Only the stretches `stretches` names count; with none of
 * them, both are Infinity.
 */
export function screenDistance(net: RoadNet, terrain: Terrain, seg: number, view: PickView, stretches: PickStretches = "all"): { centre: number; edge: number } {
  const path = segPath(net, seg);
  const step = Math.max(PICK.sampleStep, view.metresPerPixel * 2);
  const n = Math.min(PICK.maxSamples, Math.max(PICK.minSamples, Math.ceil(path.length / step)));
  let centre = Infinity;
  let prev: { x: number; y: number } | null = null;
  let prevIn = false;
  for (let i = 0; i <= n; i++) {
    const s = (path.length * i) / n;
    const p = path.point(s);
    const y = drawnHeight(net, terrain, path, s);
    const q = view.project(p.x, y, p.z);
    // A piece counts when either end is in a stretch that does.
    const over = y - heightAt(terrain, p.x, p.z);
    const isIn = stretches === "all" || (stretches === "visible" ? over >= -ON_GROUND : over > ON_GROUND);
    if (prev && (isIn || prevIn)) centre = Math.min(centre, toLine(view.pointer, prev, q));
    prev = q;
    prevIn = isIn;
  }
  const halfPx = path.half / (view.metresPerPixel > 0 ? view.metresPerPixel : 1);
  return { centre, edge: Math.max(0, centre - halfPx) };
}

/** Whether segment `seg` is a raised road with a deck drawn above the ground: elevated, or a ramp up to it. Not a bridge or a tunnel. */
function hasDeck(net: RoadNet, seg: number): boolean {
  // A bridge on an even grade (#967) stands on piers too.
  if (net.segLevelA[seg] === LEVEL_VIADUCT) return true;
  return isRaised(net, seg) && (levelOffset(net.segLevelA[seg] ?? LEVEL_GROUND) > 0 || levelOffset(net.segLevelB[seg] ?? LEVEL_GROUND) > 0);
}

/**
 * How far the pointer is from segment `seg`'s edge as the pick counts it, or
 * Infinity when it cannot be picked there: a raised road only on its deck,
 * and below the ground only in the underground view.
 */
function pickDistance(net: RoadNet, terrain: Terrain, seg: number, view: PickView, decks: boolean): { centre: number; edge: number } {
  const none = { centre: Infinity, edge: Infinity };
  const deck = hasDeck(net, seg);
  if (decks && !deck) return none;
  const d = screenDistance(net, terrain, seg, view, decks ? "deck" : view.underground ? "all" : "visible");
  // On the deck itself, with no grace: whatever it is drawn over or beside may be under the pointer instead.
  if (deck && d.edge > 0) return none;
  return d;
}

/**
 * The road segment under the pointer, within `px` CSS pixels of its drawn
 * edge, or NONE. Segment `prefer` wins while the pointer is on it. With
 * `decks`, only a raised road whose deck is under the pointer. Reads the
 * network only.
 */
export function pickSegment(
  net: RoadNet,
  terrain: Terrain,
  view: PickView,
  px: number = PICK.segmentPx,
  prefer: number = NONE,
  decks = false,
): number {
  if (prefer !== NONE && liveRoadSegment(net, prefer) && pickDistance(net, terrain, prefer, view, decks).edge === 0) return prefer;
  const index = roadIndexOf(net as unknown as RoadNetwork);
  // Generous on the ground: the screen test below has the final say.
  const reach = px * view.metresPerPixel * 2 + MAX_HALF_WIDTH;
  const candidates = new Set<number>();
  for (const c of [view.ground, view.deck, ...(view.levels ?? [])]) {
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
    for (const seg of segmentsInBox(index, c.x - reach, c.z - reach, c.x + reach, c.z + reach, NETWORKS_ROAD)) {
      candidates.add(seg);
    }
  }
  let best = NONE;
  let bestEdge = Infinity;
  let bestCentre = Infinity;
  for (const seg of [...candidates].sort((a, b) => a - b)) {
    if (!liveRoadSegment(net, seg)) continue;
    const d = pickDistance(net, terrain, seg, view, decks);
    if (d.edge > px) continue;
    if (d.edge < bestEdge || (d.edge === bestEdge && d.centre < bestCentre)) {
      best = seg;
      bestEdge = d.edge;
      bestCentre = d.centre;
    }
  }
  return best;
}

/**
 * Screen points from `from` to `to`, no more than `step` pixels apart, both
 * ends included. A drag is picked at each, so a fast one skips no road.
 */
export function dragSamples(
  from: { x: number; y: number },
  to: { x: number; y: number },
  step: number = PICK.dragStepPx,
): { x: number; y: number }[] {
  const n = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / step));
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i <= n; i++) out.push({ x: from.x + ((to.x - from.x) * i) / n, y: from.y + ((to.y - from.y) * i) / n });
  return out;
}
