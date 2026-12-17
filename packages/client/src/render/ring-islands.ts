// The island in a roundabout (M5.6-17, #828): grass behind a kerb inside a
// closed ring of roundabout road, with trees on a large one. Found from the
// road types alone, since the sim keeps no record of the template that made
// a ring: a ring drawn by hand looks the same as one from the generator, and
// a ring the player has cut open is an ordinary curved one-way with no
// island. Nothing here is sim state.

import { heightAt, type Terrain } from "@city-council/sim";
import { ROADS } from "./config";
import { DECOR_STRIDE, cellHash, dice, type DecorInstances } from "./decor";
import { liveNode, liveRoadSegment, roadSegmentsAt, roadTypeOf, segPath, type RoadNet } from "./road-geometry";
import { stripsOf } from "./road-strips";

/** A closed ring of roundabout segments and the island inside it. */
export interface RingIsland {
  /** The ring's segments, in order round it, starting from the lowest id. */
  segs: number[];
  /** The island's centre: the mean of points spaced evenly along the ring's centre line. */
  x: number;
  z: number;
  /** The island's outline, x and z pairs: the inner edge of the ring's paved strips, each point pulled in toward the centre. */
  edge: number[];
  /** For each point of `edge`, the place in `segs` of the piece it was taken from. */
  edgeSeg: number[];
  /** The least distance from the centre to the outline, metres. */
  radius: number;
}

/** The most segments a ring is followed round before it is taken for no ring. */
const MOST_PIECES = 256;

/** Whether segment `seg` is a live piece of a ring. */
export function isRingSeg(net: RoadNet, seg: number): boolean {
  return liveRoadSegment(net, seg) && roadTypeOf(net, seg).kind === "roundabout";
}

/** The ring segments at node `node`. */
function ringSegsAt(net: RoadNet, node: number): number[] {
  return liveNode(net, node) ? roadSegmentsAt(net, node).filter((s) => isRingSeg(net, s)) : [];
}

/** A closed ring's pieces in order round it, and whether each is driven from its node A. */
interface RingWalk {
  segs: number[];
  forward: boolean[];
}

/**
 * The closed ring that segment `seg` is a piece of, walked from its lowest
 * segment out of that segment's node B, so every piece names the ring the
 * same way round; or null where it is no piece of a closed ring: a node on
 * the way has no ring segment going on, or more than one.
 */
function walkRing(net: RoadNet, seg: number): RingWalk | null {
  const pieces = walkFrom(net, seg);
  if (!pieces) return null;
  return walkFrom(net, Math.min(...pieces.segs));
}

function walkFrom(net: RoadNet, seg: number): RingWalk | null {
  if (!isRingSeg(net, seg)) return null;
  const segs = [seg];
  const forward = [true];
  let at = seg;
  let node = net.segB[seg] ?? -1;
  for (let step = 0; step < MOST_PIECES; step++) {
    const on = ringSegsAt(net, node).filter((s) => s !== at);
    if (on.length !== 1) return null;
    const next = on[0] as number;
    if (next === seg) return node === (net.segA[seg] ?? -1) ? { segs, forward } : null;
    // Driven from the node it shares with the piece before.
    const fromA = net.segA[next] === node;
    segs.push(next);
    forward.push(fromA);
    node = fromA ? (net.segB[next] ?? -1) : (net.segA[next] ?? -1);
    at = next;
  }
  return null;
}

/**
 * The segments of the closed ring that segment `seg` is a piece of, in order
 * round it from the lowest id, or null where it is no piece of a closed ring.
 */
export function ringOf(net: RoadNet, seg: number): number[] | null {
  return walkRing(net, seg)?.segs ?? null;
}

/** Whether a road that is no piece of the ring leaves node `node` toward (x, z), the ring's middle. */
function armInside(net: RoadNet, node: number, x: number, z: number): boolean {
  for (const s of roadSegmentsAt(net, node)) {
    if (isRingSeg(net, s)) continue;
    const f = segPath(net, s);
    const fromA = net.segA[s] === node;
    const p = f.point(fromA ? 0 : f.length);
    const q = f.point(fromA ? Math.min(f.length, 1) : Math.max(0, f.length - 1));
    if ((q.x - p.x) * (x - p.x) + (q.z - p.z) * (z - p.z) > 0) return true;
  }
  return false;
}

/**
 * The island inside the closed ring that segment `seg` is a piece of, or
 * null where there is none: no closed ring, a ring wider than the
 * generator's largest, or a road leaving one of its nodes inward, which
 * would run across the island.
 */
export function ringIslandOf(net: RoadNet, seg: number): RingIsland | null {
  const walk = walkRing(net, seg);
  if (!walk) return null;
  const { segs, forward } = walk;
  const I = ROADS.islands;
  // Points along the centre line, and how far in from each the island starts: past the paved strips on the
  // ring's inner side, over any verge there, which the island takes in.
  const pts: { x: number; z: number; nx: number; nz: number; plus: number; minus: number; piece: number }[] = [];
  for (const [piece, s] of segs.entries()) {
    const f = segPath(net, s);
    const paved = stripsOf(f.type).filter((r) => r.kind !== "verge");
    // Strip offsets run along the frame's normal: how far the paving reaches on its side, and on the other.
    const plus = Math.max(...paved.map((r) => r.to));
    const minus = -Math.min(...paved.map((r) => r.from));
    const n = Math.max(1, Math.ceil(f.length / I.sampleStep));
    // Each piece from the end it is driven from, so the outline runs round the ring in order.
    for (let k = 0; k < n; k++) {
      const c = f.frame((f.length * (forward[piece] ? k : n - k)) / n);
      pts.push({ x: c.x, z: c.z, nx: c.nx, nz: c.nz, plus, minus, piece });
    }
  }
  if (pts.length < 3) return null;
  let x = 0;
  let z = 0;
  for (const p of pts) {
    x += p.x;
    z += p.z;
  }
  x /= pts.length;
  z /= pts.length;
  const edge: number[] = [];
  const edgeSeg: number[] = [];
  let radius = Infinity;
  let most = 0;
  for (const p of pts) {
    const d = Math.hypot(p.x - x, p.z - z);
    const inward = (x - p.x) * p.nx + (z - p.z) * p.nz > 0 ? p.plus : p.minus;
    const r = d - inward;
    if (r < I.leastRadius) return null;
    edge.push(x + ((p.x - x) * r) / d, z + ((p.z - z) * r) / d);
    edgeSeg.push(p.piece);
    radius = Math.min(radius, r);
    most = Math.max(most, d);
  }
  if (most > I.mostRadius) return null;
  for (const s of segs) for (const node of [net.segA[s] ?? -1, net.segB[s] ?? -1]) if (armInside(net, node, x, z)) return null;
  return { segs, x, z, edge, edgeSeg, radius };
}

/** The islands of the closed rings with a piece among `segs`, each once, in order of their lowest segment. */
export function ringIslandsAmong(net: RoadNet, segs: Iterable<number>): RingIsland[] {
  const seen = new Set<number>();
  const out: RingIsland[] = [];
  const rings: number[] = [];
  for (const s of segs) if (isRingSeg(net, s)) rings.push(s);
  for (const s of rings.sort((p, q) => p - q)) {
    if (seen.has(s)) continue;
    const island = ringIslandOf(net, s);
    for (const r of island?.segs ?? ringOf(net, s) ?? [s]) seen.add(r);
    if (island) out.push(island);
  }
  return out.sort((p, q) => (p.segs[0] ?? 0) - (q.segs[0] ?? 0));
}

/**
 * Every ring segment that can be reached from node `node` along ring
 * segments, open rings included: the pieces whose island a change at that
 * node can make or break.
 */
export function ringSegsFrom(net: RoadNet, node: number): number[] {
  const out = new Set<number>();
  const nodes = [node];
  const seenNodes = new Set(nodes);
  while (nodes.length > 0 && out.size < MOST_PIECES) {
    const at = nodes.pop() as number;
    for (const s of ringSegsAt(net, at)) {
      if (out.has(s)) continue;
      out.add(s);
      for (const end of [net.segA[s] ?? -1, net.segB[s] ?? -1]) {
        if (seenNodes.has(end)) continue;
        seenNodes.add(end);
        nodes.push(end);
      }
    }
  }
  return [...out].sort((p, q) => p - q);
}

const SALT_ISLAND = 0x51a7;

/**
 * The trees on island `island`, by a hash of the seed and the ring's lowest
 * segment and the island's centre, so the same ring gets the same trees on
 * every machine and every time it is drawn. None on an island smaller than
 * `ROADS.islands.trees.leastRadius`: a ring of rings of trees, `inset` in
 * from the kerb and `spacing` apart, and one in the middle.
 */
export function islandTrees(seed: number, terrain: Terrain, island: RingIsland): DecorInstances {
  const T = ROADS.islands.trees;
  if (island.radius < T.leastRadius) return { count: 0, data: new Float32Array(0) };
  const roll = dice(cellHash(seed, island.segs[0] ?? 0, Math.floor(island.x) * 7919 + Math.floor(island.z), SALT_ISLAND));
  const data: number[] = [];
  const plant = (x: number, z: number) => {
    const height = T.height.least + (T.height.most - T.height.least) * roll();
    data.push(x, heightAt(terrain, x, z) + ROADS.sidewalks.kerbHeight - 0.1, z, height, roll() * 2 * Math.PI, roll());
  };
  plant(island.x, island.z);
  for (let r = island.radius - T.inset; r >= T.spacing; r -= T.spacing) {
    const n = Math.floor((2 * Math.PI * r) / T.spacing);
    const turn = roll() * 2 * Math.PI;
    for (let k = 0; k < n; k++) {
      const a = turn + (k / n) * 2 * Math.PI;
      plant(island.x + Math.cos(a) * r, island.z + Math.sin(a) * r);
    }
  }
  return { count: data.length / DECOR_STRIDE, data: Float32Array.from(data) };
}
