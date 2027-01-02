// Judges how junctions are drawn from the triangles alone, knowing nothing of
// the rules that made them: every road's lanes must have a surface under them,
// only one, and nothing standing on them.
import { CHUNKS_PER_SIDE, bridgeDeckLevel, type Terrain } from "@city-council/sim";
import { ROADS } from "../src/render/config";
import {
  RoadChunks,
  buildRoadChunk,
  buildStreetChunk,
  chunkAt,
  junctionAt,
  liveNode,
  liveRoadSegment,
  roadHeightAlong,
  segPath,
  sidewalkWidth,
  type Junction,
  type RoadNet,
  type SegPath,
} from "../src/render/road-geometry";

/** What is wrong at a node: square metres of road with no surface, with two, and metres of wall across lanes. */
export interface Flaws {
  node: number;
  gap: number;
  double: number;
  wall: number;
  /** A place with the flaw, to look at. */
  at: string;
}

const CELL = 8;
const STEP = 1;
/** Metres in from a kerb before a point counts as on the road. */
const INSET = 0.8;
/** No sidewalk is wider than this. */
const WALK = 5;

interface Tri {
  a: [number, number, number];
  b: [number, number, number];
  c: [number, number, number];
  /** The road it draws, -1 for a junction's surface, -2 for a sidewalk. */
  seg: number;
}

/** Whether a point `t` along road `f` and `o` across lies on the corner of its square end, which may stick out between two other roads at a sharp fork and is then left undrawn. */
const endCorner = (f: SegPath, t: number, o: number) => Math.min(t, f.length - t) < Math.abs(o) * 1.1;

const key = (x: number, z: number) => Math.floor(x / CELL) * 100000 + Math.floor(z / CELL);

/** The height of `t` at (x, z), or undefined off it. */
function heightOn(t: Tri, x: number, z: number): number | undefined {
  const [ax, ay, az] = t.a;
  const [bx, by, bz] = t.b;
  const [cx, cy, cz] = t.c;
  const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
  if (Math.abs(det) < 1e-9) return undefined;
  const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det;
  const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det;
  const w = 1 - u - v;
  return u > 0 && v > 0 && w > 0 ? u * ay + v * by + w * cy : undefined;
}

/** How far (x, z) lies inside polygon `ring`, or 0 outside it. */
export function depthIn(ring: readonly number[], x: number, z: number): number {
  let inside = false;
  let near = Infinity;
  for (let i = 0, n = ring.length - 2; i < ring.length; n = i, i += 2) {
    const [ax, az, bx, bz] = [ring[n] ?? 0, ring[n + 1] ?? 0, ring[i] ?? 0, ring[i + 1] ?? 0];
    if (az > z !== bz > z && x < ax + ((bx - ax) * (z - az)) / (bz - az)) inside = !inside;
    const [ex, ez] = [bx - ax, bz - az];
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / Math.max(1e-9, ex * ex + ez * ez)));
    near = Math.min(near, Math.hypot(ax + ex * t - x, az + ez * t - z));
  }
  return inside ? near : 0;
}

/** The flaws within `reach` metres of each of `nodes`; those with none are left out. */
export function auditJunctions(net: RoadNet, terrain: Terrain, nodes: Iterable<number>, reach = 45): Flaws[] {
  const cache = new Map<number, Junction | null>();
  const junctions = (n: number) => {
    let j = cache.get(n);
    if (j === undefined) cache.set(n, (j = junctionAt(net, n)));
    return j;
  };
  const wanted = [...nodes].filter((n) => liveNode(net, n));
  const near = new Set<number>();
  for (const n of wanted) {
    for (let x = -reach - CELL; x <= reach + CELL; x += CELL)
      for (let z = -reach - CELL; z <= reach + CELL; z += CELL) near.add(key((net.nodeX[n] ?? 0) + x, (net.nodeZ[n] ?? 0) + z));
  }
  const touched = new Set<number>();
  for (const n of wanted) {
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) touched.add(chunkAt((net.nodeX[n] ?? 0) + (reach + 60) * x, (net.nodeZ[n] ?? 0) + (reach + 60) * z));
  }
  // The upward triangles, by the cells they touch.
  const tris = new Map<number, Tri[]>();
  const index = new RoadChunks();
  index.reset(net);
  for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
    const segs = index.chunkSegs[c] ?? new Set();
    const on = index.chunkNodes[c] ?? new Set();
    if (segs.size === 0 && on.size === 0) continue;
    if (!touched.has(c)) continue;
    const surface = buildRoadChunk(net, terrain, c, segs, on, junctions).surface;
    const walks = buildStreetChunk(net, terrain, c, segs, on, junctions).sidewalks;
    for (const { positions: p, indices, segs: ids } of [surface, walks])
      for (let k = 0; k < indices.length; k += 3) {
        const [a, b, d] = [0, 1, 2].map((v) => {
          const i = (indices[k + v] ?? 0) * 3;
          return [p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0] as [number, number, number];
        }) as [Tri["a"], Tri["b"], Tri["c"]];
        // Up is a positive y of the normal.
        const up = (b[2] - a[2]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[2] - a[2]);
        if (up < 1e-6) continue;
        const t = { a, b, c: d, seg: p === walks.positions ? -2 : (ids[indices[k] ?? 0] ?? -1) };
        for (let x = Math.floor(Math.min(a[0], b[0], d[0]) / CELL); x <= Math.floor(Math.max(a[0], b[0], d[0]) / CELL); x++) {
          for (let z = Math.floor(Math.min(a[2], b[2], d[2]) / CELL); z <= Math.floor(Math.max(a[2], b[2], d[2]) / CELL); z++) {
            const at = x * 100000 + z;
            if (!near.has(at)) continue;
            const list = tris.get(at);
            if (list) list.push(t);
            else tris.set(at, [t]);
          }
        }
      }
  }
  const deck = bridgeDeckLevel(terrain.waterLevel);
  const roads = new Map<number, { f: SegPath; h: (t: number) => number }>();
  const road = (seg: number) => {
    let r = roads.get(seg);
    if (!r) {
      const f = segPath(net, seg);
      roads.set(seg, (r = { f, h: roadHeightAlong(net, terrain, f, deck, undefined, junctions) }));
    }
    return r;
  };
  const bySeg = [...Array(net.segFlags.length).keys()].filter((s) => liveRoadSegment(net, s));
  const boxes = new Map(
    bySeg.map((s) => {
      const f = segPath(net, s);
      const xs = f.stations(0, f.length, 8).map((t) => f.point(t));
      return [s, [Math.min(...xs.map((p) => p.x)), Math.max(...xs.map((p) => p.x)), Math.min(...xs.map((p) => p.z)), Math.max(...xs.map((p) => p.z))] as const];
    }),
  );
  const out: Flaws[] = [];
  for (const node of wanted) {
    const nx = net.nodeX[node] ?? 0;
    const nz = net.nodeZ[node] ?? 0;
    const rings: (readonly number[])[] = [];
    for (let n = 0; n < net.nodeX.length; n++) {
      if (!liveNode(net, n) || Math.hypot((net.nodeX[n] ?? 0) - nx, (net.nodeZ[n] ?? 0) - nz) > reach + ROADS.maxTrim) continue;
      const ring = junctions(n)?.ring;
      if (ring && ring.length > 0) rings.push(ring);
    }
    // Two junctions' surfaces over each other, well inside both.
    const twice = (x: number, z: number) => rings.filter((r) => depthIn(r, x, z) > 0.5).length > 1;
    const flaws: Flaws = { node, gap: 0, double: 0, wall: 0, at: "" };
    for (const seg of bySeg) {
      const box = boxes.get(seg);
      if (!box || box[0] > nx + reach || box[1] < nx - reach || box[2] > nz + reach || box[3] < nz - reach) continue;
      const { f, h } = road(seg);
      const ground = net.segLevelA[seg] === net.segLevelB[seg] && net.segLevelA[seg] === 0;
      const inset = Math.max(INSET, sidewalkWidth(f.type));
      for (let t = STEP / 2; t < f.length; t += STEP) {
        const c = f.frame(t);
        if (Math.hypot(c.x - nx, c.z - nz) > reach + f.half) continue;
        const y = h(t);
        for (let o = -f.half + inset; o <= f.half - inset + 1e-9; o += (2 * (f.half - inset)) / Math.round((2 * (f.half - inset)) / STEP)) {
          const x = c.x + c.nx * o + 0.0071;
          const z = c.z + c.nz * o + 0.0053;
          if (Math.hypot(x - nx, z - nz) > reach) continue;
          const ys: number[] = [];
          let painted = false;
          let walk = false;
          for (const tri of tris.get(key(x, z)) ?? []) {
            const q = heightOn(tri, x, z);
            if (q !== undefined && Math.abs(q - y) < (ground ? 3 : 2)) {
              if (tri.seg === -2) {
                walk = true;
                continue;
              }
              painted ||= tri.seg >= 0;
              ys.push(q);
            }
          }
          ys.sort((p, q) => p - q);
          // The seam strip under two decks' edge is no surface of its own.
          const flat = ys.filter((q, i) => i === ys.length - 1 || (ys[i + 1] ?? 0) - q > 0.03);
          const say = (what: string) => (flaws.at ||= `${what} ${x.toFixed(1)},${z.toFixed(1)} seg ${seg}`);
          // A sidewalk over a road's own stretch, or out in the middle of a junction rather than along its edge.
          if (walk && Math.abs(o) < f.half - sidewalkWidth(f.type) - 1.5 && (painted || rings.some((r) => depthIn(r, x, z) > WALK))) {
            flaws.wall++;
            say("walk");
          }
          if (ys.length === 0) {
            if (!endCorner(f, t, o)) {
              flaws.gap++;
              say("gap");
            }
          } else if (flat.length > 1) {
            const step = (flat[flat.length - 1] ?? 0) - (flat[0] ?? 0);
            if (step > 0.6 && step < 1.6) {
              flaws.wall++;
              say("wall");
            } else if (painted || step > 0.1 || twice(x, z)) {
              flaws.double++;
              say("double");
            }
          } else if (ys.length > flat.length && !net.segLevelA[seg] && (painted || twice(x, z))) {
            flaws.double++;
            say("double");
          }
        }
      }
    }
    if (flaws.gap + flaws.double + flaws.wall > 0) out.push(flaws);
  }
  return out;
}
