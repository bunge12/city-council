// Road geometry checks that stand in for "no gaps, no overlaps": every point
// of road is covered by exactly one surface triangle, chunk by chunk, and a
// chunk rebuilt after a delta comes out the same as one built from scratch.
import { beforeAll, describe, expect, it } from "vitest";
import {
  CHUNKS_PER_SIDE,
  LEVEL_BORE,
  LEVEL_BRIDGE,
  LEVEL_VIADUCT,
  LEVEL_ELEVATED_1,
  levelOffset,
  ROAD_LEVELS,
  ROAD_TYPES,
  ROAD_WIDTH_CLASSES,
  bridgeDeckLevel,
  creditMilestones,
  fundCity,
  roadTypeIndex,
  unlockMilestone,
  heightAt,
  applyRoadDelta,
  createBareState,
  drainRoadChanges,
  draftInterchange,
  encodeRoadDelta,
  generateTerrain,
  junctionTypeOf,
  nextFloat,
  nextInt,
  recordRoadChanges,
  seedRng,
  step,
  submit,
  type RoadNetwork,
  type SimState,
  type Terrain,
} from "@city-council/sim";
import { ROADS, STREET_PROPS } from "../src/render/config";
import { withoutDropped } from "../src/render/decor";
import { bandHex } from "../src/render/road-strips";
import {
  MASK_GRASS,
  MASK_TREES,
  PROP_STRIDE,
  RoadChunks,
  buildRoadChunk,
  buildStreetChunk,
  chunkAt,
  crossingsOf,
  goreChevrons,
  goreOutline,
  isBelow,
  isRaised,
  linearRgb,
  liveNode,
  liveRoadSegment,
  portalsAt,
  roadHeightAlong,
  junctionAt,
  cutLift,
  levelLift,
  nodeLift,
  raisedPierStations,
  masked,
  paintFor,
  pierStations,
  pierRadius,
  WAKE_STRIDE,
  propsWithin,
  ringDistance,
  roadMask,
  roadTypeOf,
  roadSegmentsAt,
  taperPoint,
  trimAt,
  segPath,
  tileMesh,
  stations,
  carriageHalf,
  lampStations,
  sidewalkWidth,
  surfaceHex,
  roadTypeNamed,
  type MeshArrays,
  type RoadNet,
} from "../src/render/road-geometry";
import { giveMainRoad } from "./main-road-net";
import { sameLevelCrossing } from "./same-level-saves";

/** The road type with id `id`. */
function roadType(id: string): (typeof ROAD_TYPES)[number] {
  const t = ROAD_TYPES.find((r) => r.id === id);
  if (!t) throw new Error(`no road type ${id}`);
  return t;
}

/** How far from the centre line a highway's white edge lines are, by its shoulders (M5.6-03). */
function highwayEdge(): number {
  return Math.max(...paintFor(roadType("highway")).filter((p) => p.role === "edge").map((p) => p.offset));
}

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000),
// across the chunk lines x = 4500 and z = 4500. The sim's tests use it too.
const SEED = 2026;
let terrain: Terrain;
beforeAll(() => {
  terrain = generateTerrain(SEED);
});

let seq = 0;
function build(state: SimState, from: [number, number], to: [number, number], type = "street", control?: [number, number], level?: string, toLevel?: string): void {
  const result = submit(state, {
    seq: ++seq,
    playerId: "p1",
    type: "BuildRoad",
    payload: {
      from: { x: from[0], z: from[1] },
      to: { x: to[0], z: to[1] },
      type,
      ...(control ? { control: { x: control[0], z: control[1] } } : {}),
      ...(level ? { level, toLevel: toLevel ?? level } : {}),
    },
  });
  if (!result.ok) throw new Error(`road refused: ${result.reason}`);
  step(state);
}

function city(roads: [from: [number, number], to: [number, number], type?: string, control?: [number, number]][]): RoadNetwork {
  const state = createBareState(SEED);
  // Past the milestone that opens highways, so any type may be built.
  creditMilestones(state, unlockMilestone("highways") + 1);
  for (const [from, to, type, control] of roads) build(state, from, to, type, control);
  return state.roads;
}

/** Every chunk's geometry, built from scratch. */
function allChunks(net: RoadNet): Map<number, ReturnType<typeof buildRoadChunk>> {
  const index = new RoadChunks();
  index.reset(net);
  const out = new Map<number, ReturnType<typeof buildRoadChunk>>();
  for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
    const segs = index.chunkSegs[c] ?? new Set();
    const nodes = index.chunkNodes[c] ?? new Set();
    if (segs.size === 0 && nodes.size === 0) continue;
    out.set(c, buildRoadChunk(net, terrain, c, segs, nodes));
  }
  return out;
}

/** Every chunk's sidewalks and street lights, built from scratch. */
function allStreet(net: RoadNet): Map<number, ReturnType<typeof buildStreetChunk>> {
  const index = new RoadChunks();
  index.reset(net);
  const out = new Map<number, ReturnType<typeof buildStreetChunk>>();
  for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
    const segs = index.chunkSegs[c] ?? new Set();
    const nodes = index.chunkNodes[c] ?? new Set();
    if (segs.size === 0 && nodes.size === 0) continue;
    out.set(c, buildStreetChunk(net, terrain, c, segs, nodes));
  }
  return out;
}

/** Surface triangles of every chunk, as x, z corner triples. */
function triangles(net: RoadNet): number[][] {
  const out: number[][] = [];
  for (const g of allChunks(net).values()) {
    const { positions: p, indices } = g.surface;
    for (let k = 0; k < indices.length; k += 3) {
      const tri: number[] = [];
      for (let v = 0; v < 3; v++) {
        const i = indices[k + v] ?? 0;
        tri.push(p[i * 3] ?? 0, p[i * 3 + 2] ?? 0);
      }
      out.push(tri);
    }
  }
  return out;
}

function inside(t: number[], x: number, z: number): boolean {
  const [ax = 0, az = 0, bx = 0, bz = 0, cx = 0, cz = 0] = t;
  const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz);
  const d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz);
  const d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/**
 * A curve is drawn as straight pieces, so its kerbs cut a little inside the
 * true curve on the outside of a bend. Points this close to a curved road's
 * kerb may be covered or not.
 */
const KERB_SLACK = 0.05;

const walks = new Map<string, number[]>();
const paths = new WeakMap<RoadNet, Map<number, ReturnType<typeof segPath>>>();

function cachedPath(net: RoadNet, seg: number): ReturnType<typeof segPath> {
  let byNet = paths.get(net);
  if (!byNet) {
    byNet = new Map();
    paths.set(net, byNet);
  }
  let path = byNet.get(seg);
  if (!path) {
    path = segPath(net, seg);
    byNet.set(seg, path);
  }
  return path;
}

/** Points every 0.25 m along a curved path, as x, z and distance triples. */
function curveWalk(f: ReturnType<typeof segPath>): number[] {
  const key = `${f.seg}:${f.ax}:${f.az}:${f.length}`;
  let walk = walks.get(key);
  if (!walk) {
    walk = [];
    for (let s = 0; s <= f.length; s += 0.25) {
      const p = f.point(s);
      walk.push(p.x, p.z, s);
    }
    walks.set(key, walk);
  }
  return walk;
}

/**
 * Where (x, z) lies against the roads' full, untrimmed strips: on one, off
 * every one, or within KERB_SLACK of a curved road's kerb.
 */
function onRoad(net: RoadNet, x: number, z: number): "on" | "off" | "edge" {
  let edge = false;
  for (let seg = 0; seg < net.segFlags.length; seg++) {
    if (!net.segFlags[seg]) continue;
    const f = cachedPath(net, seg);
    if (!f.curved) {
      const px = x - f.ax;
      const pz = z - f.az;
      const t = px * f.dx + pz * f.dz;
      const o = -px * f.dz + pz * f.dx;
      if (t >= 0 && t <= f.length && Math.abs(o) <= f.half) return "on";
      continue;
    }
    // Distance to the curve, from a fine walk along it and a local refinement.
    const walk = curveWalk(f);
    let best = Infinity;
    let bestS = 0;
    for (let k = 0; k < walk.length; k += 3) {
      const d = Math.hypot((walk[k] ?? 0) - x, (walk[k + 1] ?? 0) - z);
      if (d < best) {
        best = d;
        bestS = walk[k + 2] ?? 0;
      }
    }
    if (best > f.half + 1) continue;
    for (let s = Math.max(0, bestS - 0.25); s <= Math.min(f.length, bestS + 0.25); s += 0.002) {
      const p = f.point(s);
      best = Math.min(best, Math.hypot(p.x - x, p.z - z));
    }
    // Past an end the strip ends square, which the distance to the end point does not show.
    const atEnd = bestS <= 0.25 || bestS >= f.length - 0.25;
    if (atEnd) {
      const end = bestS <= 0.25 ? f.frame(0) : f.frame(f.length);
      const along = (x - end.x) * end.dx + (z - end.z) * end.dz;
      if (bestS <= 0.25 ? along < 0 : along > 0) continue;
    }
    if (best <= f.half - KERB_SLACK) return "on";
    if (best <= f.half + KERB_SLACK) edge = true;
  }
  return edge ? "edge" : "off";
}

/**
 * Samples a jittered grid over the box and counts the surface triangles
 * over each point. On a road: exactly one. Off every road: at most one,
 * since a mitred corner may fill a little past the kerbs.
 */
function expectTiled(net: RoadNet, x0: number, z0: number, x1: number, z1: number, step = 0.73): void {
  const tris = triangles(net);
  let onCount = 0;
  for (let z = z0 + 0.011; z < z1; z += step) {
    for (let x = x0 + 0.017; x < x1; x += step) {
      let n = 0;
      for (const t of tris) if (inside(t, x, z)) n++;
      const where = onRoad(net, x, z);
      if (where === "on") {
        onCount++;
        expect(n, `road point ${x.toFixed(2)}, ${z.toFixed(2)} covered ${n} times`).toBe(1);
      } else {
        expect(n, `${where} point ${x.toFixed(2)}, ${z.toFixed(2)} covered ${n} times`).toBeLessThanOrEqual(1);
      }
    }
  }
  expect(onCount).toBeGreaterThan(100);
}

describe("stations", () => {
  it("splits a line at every chunk line and sample step, in order", () => {
    const st = stations(4480, 4490, 1, 0, 0, 40, 8);
    expect(st).toEqual([0, 8, 16, 20, 24, 32, 40]);
  });
});

describe("segment ids for the traffic colour (#482)", () => {
  it("names the segment each surface and city line vertex draws, and -1 for a junction's", () => {
    const net = city([
      [[4150, 4650], [4350, 4650], "avenue"],
      [[4250, 4580], [4250, 4720]],
    ]);
    const live = [...Array(net.segFlags.length).keys()].filter((s) => ((net.segFlags[s] ?? 0) & 1) !== 0);
    const avenues = live.filter((s) => net.segType[s] === roadTypeIndex("avenue"));
    expect(live.length).toBe(4);
    expect(avenues.length).toBe(2);
    const chunks = allChunks(net);
    const surfaceIds = new Set<number>();
    const lineIds = new Set<number>();
    for (const g of chunks.values()) {
      expect(g.surface.segs.length).toBe(g.surface.positions.length / 3);
      expect(g.lines.segs.length).toBe(g.lines.positions.length / 3);
      // Markings keep none: they never take the traffic colour.
      expect(g.markings.segs.length).toBe(0);
      for (const id of g.surface.segs) surfaceIds.add(id);
      for (const id of g.lines.segs) lineIds.add(id);
      // A surface vertex of segment s lies on it, within its half-width of the line between its ends.
      const p = g.surface.positions;
      g.surface.segs.forEach((id, v) => {
        if (id < 0) return;
        const a = net.segA[id] ?? 0;
        const b = net.segB[id] ?? 0;
        const ax = net.nodeX[a] ?? 0;
        const az = net.nodeZ[a] ?? 0;
        const dx = (net.nodeX[b] ?? 0) - ax;
        const dz = (net.nodeZ[b] ?? 0) - az;
        const across = Math.abs(((p[v * 3] ?? 0) - ax) * dz - ((p[v * 3 + 2] ?? 0) - az) * dx) / Math.hypot(dx, dz);
        expect(across).toBeLessThan((ROAD_TYPES[net.segType[id] ?? 0]?.width ?? 0) / 2 + 0.5);
      });
    }
    // Every segment's surface, and the junction's, which belongs to none.
    expect([...surfaceIds].sort((a, b) => a - b)).toEqual([-1, ...live]);
    // Only avenues and highways are city lines; the caps where they meet belong to none.
    expect([...lineIds].filter((id) => id >= 0).sort((a, b) => a - b)).toEqual(avenues);
  });
});

describe("junctions", () => {
  it("fill a T, a cross and a five-way with no gaps or overlaps", () => {
    const net = city([
      [[4150, 4450], [4350, 4450]],
      [[4250, 4450], [4250, 4550]],
      [[4150, 4650], [4350, 4650], "avenue"],
      [[4250, 4580], [4250, 4720], "oneWay"],
      [[4600, 4630], [4660, 4630], "avenue"],
      [[4600, 4630], [4619, 4687]],
      [[4600, 4630], [4551, 4665], "oneWay"],
      [[4600, 4630], [4551, 4595]],
      [[4600, 4630], [4619, 4573]],
    ]);
    expectTiled(net, 4230, 4430, 4270, 4470);
    expectTiled(net, 4225, 4625, 4275, 4675);
    expectTiled(net, 4570, 4600, 4630, 4660);
  });

  it("fill bends and sharp angles, mitred or bevelled", () => {
    const net = city([
      // A right-angle bend.
      [[4150, 4450], [4200, 4450]],
      [[4200, 4450], [4200, 4500]],
      // A slight bend, street into avenue.
      [[4300, 4450], [4350, 4450]],
      [[4350, 4450], [4400, 4458], "avenue"],
      // A sharp 30 degree fork.
      [[4150, 4600], [4250, 4600], "avenue"],
      [[4150, 4600], [4237, 4650]],
    ]);
    expectTiled(net, 4180, 4430, 4220, 4470);
    expectTiled(net, 4330, 4430, 4370, 4470);
    expectTiled(net, 4140, 4585, 4230, 4650);
  });

  it("fill random junctions of two to six roads of mixed types", () => {
    const rng = seedRng(32);
    const types = ["street", "avenue", "oneWay"];
    let tried = 0;
    for (let n = 0; n < 24; n++) {
      const state = createBareState(SEED);
      const cx = 4200 + (n % 4) * 130;
      const cz = 4470 + Math.floor(n / 4) * 85;
      const arms = 2 + nextInt(rng, 5);
      // Angles at least 30 degrees apart, so BuildRoad accepts them.
      const angles: number[] = [];
      for (let tries = 0; angles.length < arms && tries < 200; tries++) {
        const a = nextFloat(rng) * 2 * Math.PI;
        if (angles.every((b) => Math.abs(((a - b + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) > (30 * Math.PI) / 180)) angles.push(a);
      }
      for (const a of angles) {
        // Long enough for the junction of two avenues at 30 degrees, which cuts each back 34 m.
        const length = 36 + nextFloat(rng) * 30;
        const to: [number, number] = [Math.round((cx + Math.cos(a) * length) * 8) / 8, Math.round((cz + Math.sin(a) * length) * 8) / 8];
        try {
          build(state, [cx, cz], to, types[nextInt(rng, types.length)]);
        } catch {
          // A refused arm, too steep or too close to another: the rest still make a junction.
        }
      }
      if (state.roads.segFlags.length < 2) continue;
      tried++;
      expectTiled(state.roads, cx - 40, cz - 40, cx + 40, cz + 40, 0.9);
    }
    expect(tried).toBeGreaterThan(15);
  });

  it("cut a road back from both kerbs' corners, and not at a dead end", () => {
    const net = city([
      [[4150, 4450], [4350, 4450]],
      [[4250, 4450], [4250, 4550]],
    ]);
    // Node 2 is the T, node 3 the dead end at (4250, 4550).
    const tee = [0, 1, 2, 3].find((n) => roadSegmentsAt(net, n).length === 3) ?? -1;
    const j = junctionAt(net, tee);
    expect(j?.segs.length).toBe(3);
    // A street is 12 m wide, so the kerbs meet 6 m out, and each road gives
    // up a street's corner radius more for the rounded kerb. At 90 degrees
    // the arc's tangent length is its radius.
    for (const t of j?.trims ?? []) expect(t).toBeCloseTo(6 + (ROADS.corners.radius["small"] ?? 0), 9);
    const end = [0, 1, 2, 3].find((n) => net.nodeX[n] === 4250 && net.nodeZ[n] === 4550) ?? -1;
    expect(junctionAt(net, end)).toBeNull();
  });

  it("end square at a dead end, flush with the node", () => {
    const net = city([[[4150, 4450], [4250, 4450]]]);
    const g = allChunks(net).get(chunkAt(4200, 4450));
    const p = g?.surface.positions ?? new Float32Array();
    const xs = new Set<number>();
    for (let v = 0; v < p.length / 3; v++) xs.add(Math.round(p[v * 3] ?? 0));
    expect(Math.min(...xs)).toBe(4150);
    expect(Math.max(...xs)).toBe(4250);
    const atEnd: number[] = [];
    for (let v = 0; v < p.length / 3; v++) if (Math.round(p[v * 3] ?? 0) === 4150) atEnd.push(p[v * 3 + 2] ?? 0);
    expect(atEnd.sort()).toEqual([4444, 4456]);
  });
});

describe("curves", () => {
  it("draw a curved road with no gaps or overlaps, and on the curve", () => {
    const net = city([[[4200, 4450], [4400, 4450], "avenue", [4300, 4350]]]);
    expectTiled(net, 4190, 4380, 4410, 4460, 0.9);
    // Every surface vertex is a kerb point: half a width from the true curve.
    const f = segPath(net, 0);
    expect(f.curved).toBe(true);
    const g = allChunks(net).get(chunkAt(4300, 4450));
    const p = g?.surface.positions ?? new Float32Array();
    expect(p.length).toBeGreaterThan(0);
    for (let v = 0; v < p.length / 3; v += 7) {
      const x = p[v * 3] ?? 0;
      const z = p[v * 3 + 2] ?? 0;
      let best = Infinity;
      for (let s = 0; s <= f.length; s += 0.05) best = Math.min(best, Math.hypot(f.point(s).x - x, f.point(s).z - z));
      expect(Math.abs(best - f.half)).toBeLessThan(0.06);
    }
  });

  it("fill junctions with curved arms with no gaps or overlaps", () => {
    const net = city([
      // A curve with a straight street ending on its body, and one crossing it.
      [[4150, 4500], [4350, 4500], "street", [4250, 4600]],
      [[4250, 4640], [4250, 4551]],
      [[4190, 4420], [4190, 4620]],
      // Two curves crossing twice.
      [[4400, 4700], [4600, 4700], "street", [4500, 4800]],
      [[4400, 4765], [4600, 4765], "street", [4500, 4665]],
      // A curved avenue and a curved street off one node.
      [[4200, 4800], [4350, 4900], "avenue", [4300, 4800]],
      [[4200, 4800], [4250, 4950], "street", [4180, 4900]],
    ]);
    expectTiled(net, 4225, 4525, 4275, 4575, 0.6);
    expectTiled(net, 4165, 4480, 4215, 4540, 0.6);
    expectTiled(net, 4400, 4700, 4600, 4770, 0.9);
    expectTiled(net, 4180, 4780, 4240, 4840, 0.6);
  }, 60_000);

  it("are cut finer on the surface than in the city band's lines", () => {
    const f = segPath(city([[[4200, 4450], [4400, 4450], "avenue", [4300, 4350]]]), 0);
    const surface = f.stations(0, f.length, ROADS.sampleStep);
    const lines = f.stations(0, f.length, ROADS.cityLines.sampleStep, ROADS.curves.lineTurn);
    expect(surface.length).toBeGreaterThan(lines.length * 3);
    // No surface piece turns through more than the limit.
    for (let k = 0; k + 1 < surface.length; k++) {
      const a = f.frame(surface[k] ?? 0);
      const b = f.frame(surface[k + 1] ?? 0);
      expect(Math.acos(Math.min(1, a.dx * b.dx + a.dz * b.dz))).toBeLessThanOrEqual(ROADS.curves.surfaceTurn + 1e-3);
    }
    // Straight roads keep their old pieces.
    const straight = segPath(city([[[4480, 4490], [4520, 4490]]]), 0);
    expect(straight.stations(0, 40, 8)).toEqual(stations(4480, 4490, 1, 0, 0, 40, 8));
  });

  it("split a curve at a chunk line, with each piece in one chunk", () => {
    // Bulges south over z = 4500 and back.
    const net = city([[[4200, 4450], [4400, 4450], "avenue", [4300, 4600]]]);
    const chunks = allChunks(net);
    expect([...chunks.keys()].sort((a, b) => a - b)).toEqual([chunkAt(4300, 4450), chunkAt(4300, 4520)]);
    for (const [c, g] of chunks) {
      const p = g.surface.positions;
      for (let v = 0; v < p.length / 3; v++) {
        const z = p[v * 3 + 2] ?? 0;
        // Kerb vertices lie half a width either side of the centre, which is on the right side of the line.
        expect(c === chunkAt(4300, 4450) ? z <= 4500 + 9.01 : z >= 4500 - 9.01).toBe(true);
      }
    }
    expectTiled(net, 4220, 4490, 4380, 4530, 0.5);
  });

  it("mask decoration along the curve, not its chord", () => {
    const net = city([[[4200, 4450], [4400, 4450], "street", [4300, 4350]]]);
    const chunk = chunkAt(4300, 4420);
    const mask = roadMask(net, chunk, [0]);
    // The apex is at (4300, 4400); the chord's middle, 50 m away, is clear.
    expect(masked(mask, chunk, 4300, 4400, MASK_TREES)).toBe(true);
    expect(masked(mask, chunk, 4300, 4450, MASK_TREES)).toBe(false);
  });
});

describe("chunks", () => {
  it("split a road at a chunk line, with each piece in one chunk and the line covered once", () => {
    const net = city([[[4450, 4300], [4550, 4300], "avenue"]]);
    const chunks = allChunks(net);
    expect([...chunks.keys()].sort((a, b) => a - b)).toEqual([chunkAt(4450, 4300), chunkAt(4550, 4300)]);
    for (const [c, g] of chunks) {
      const p = g.surface.positions;
      for (let v = 0; v < p.length / 3; v++) {
        const x = p[v * 3] ?? 0;
        expect(c === chunkAt(4450, 4300) ? x <= 4500 : x >= 4500).toBe(true);
      }
    }
    expectTiled(net, 4490, 4285, 4510, 4315, 0.37);
  });

  /** Builds `plan` one road at a time on a host, feeding each delta to a copy, and checks every chunk the copy rebuilds against a build from scratch. */
  function expectDeltasRebuild(plan: [from: [number, number], to: [number, number], type: string, control?: [number, number] | undefined, level?: string, toLevel?: string][], milestone = 0): void {
    // A host and a client copy fed the same deltas, as the worker and the mirror are.
    const state = createBareState(SEED);
    creditMilestones(state, milestone);
    fundCity(state, 1_000_000_000);
    recordRoadChanges(state.roads);
    const copy = structuredClone(state.roads);
    const index = new RoadChunks();
    index.reset(copy);
    const drawn = new Map<number, string>();
    const key = (g: ReturnType<typeof buildRoadChunk>, w: ReturnType<typeof buildStreetChunk>) =>
      JSON.stringify([
        ...["surface", "markings", "lines"].map((k) => Array.from((g as unknown as Record<string, MeshArrays>)[k]?.positions ?? [])),
        Array.from(g.signals),
        Array.from(g.yields),
        Array.from(w.sidewalks.positions),
        Array.from(w.lamps),
      ]);
    for (const [from, to, type, control, level, toLevel] of plan) {
      build(state, from, to, type, control, level, toLevel);
      const changes = drainRoadChanges(state.roads);
      if (!changes) continue;
      const delta = encodeRoadDelta(state.roads, changes);
      expect(applyRoadDelta(copy, delta)).not.toBeTypeOf("string");
      const dirty = index.apply(copy, delta.nodeIds, delta.segIds);
      for (const c of dirty) {
        const g = buildRoadChunk(copy, terrain, c, index.chunkSegs[c] ?? [], index.chunkNodes[c] ?? []);
        const w = buildStreetChunk(copy, terrain, c, index.chunkSegs[c] ?? [], index.chunkNodes[c] ?? []);
        drawn.set(c, key(g, w));
      }
      // Every chunk that has roads now matches a build from scratch.
      const fresh = allChunks(copy);
      const freshStreet = allStreet(copy);
      for (const [c, g] of fresh) {
        const w = freshStreet.get(c);
        if (!w) throw new Error(`no street geometry for chunk ${c}`);
        expect(drawn.get(c), `chunk ${c}`).toBe(key(g, w));
      }
      for (const [c, k] of drawn) if (!fresh.has(c)) expect(JSON.parse(k).flat()).toEqual([]);
    }
  }

  it("rebuild after a delta to exactly what a fresh build draws", () => {
    expectDeltasRebuild([
      [[4150, 4450], [4650, 4450], "street"],
      [[4300, 4420], [4300, 4700], "avenue"],
      [[4520, 4400], [4520, 4600], "oneWay"],
      [[4150, 4550], [4600, 4550], "street"],
      [[4400, 4480], [4440, 4520], "street"],
      [[4300, 4700], [4450, 4800], "avenue"],
      [[4480, 4560], [4560, 4480], "street"],
      [[4160, 4760], [4280, 4760], "street", [4220, 4860]],
      [[4250, 4570], [4250, 4690], "street", [4390, 4630]],
    ]);
  });

  it("rebuild a ramp's gore after a delta where it runs on past a plain node or meets another junction's", () => {
    // The first ramp's node 10 m short of a chunk line, the highway split 25 m on and again 48 m on, so
    // a change at the last split reaches the first ramp's junction only past the plain node between.
    const [x, z] = [4490, 4500];
    expect(chunkAt(x, z)).not.toBe(chunkAt(x + 15, z));
    expectDeltasRebuild(
      [
        [[x - 300, z], [x, z], "highway", undefined, "elevated1"],
        [[x, z], [x + 25, z], "highway", undefined, "elevated1"],
        [[x + 25, z], [x + 48, z], "highway", undefined, "elevated1"],
        [[x + 48, z], [x + 300, z], "highway", undefined, "elevated1"],
        // A ramp off to the south, whose gore runs on over the plain node 25 m on.
        [[x, z], [x + 150, z + 100], "highwayRamp", undefined, "elevated1", "ground"],
        // One joining from the south-west 48 m on, whose gore would overlap it: both get the usual junction.
        [[x - 102, z + 100], [x + 48, z], "highwayRamp", undefined, "ground", "elevated1"],
      ],
      unlockMilestone("highways") + 1,
    );
  });

  it("rebuild a ramp held level near its top by a road that comes to leave its side there", () => {
    // The slope's top is inside the gore and its foot in the next chunk; the road leaving its side is built last.
    const [x, z] = [4418, 4500];
    expect(chunkAt(x + 80, z)).not.toBe(chunkAt(x + 83, z));
    expectDeltasRebuild(
      [
        [[x - 150, z], [x, z], "highwayOneWay", undefined, "elevated1"],
        [[x, z], [x + 83, z], "highwayOneWay", undefined, "elevated1", "ground"],
        [[x, z], [x + 150, z + 71], "highwayRamp", undefined, "elevated1"],
      ],
      unlockMilestone("highways") + 1,
    );
  });

  it("name the chunk of a junction whose gore runs on past a plain node toward a junction that changes", () => {
    // A ramp's node 10 m short of a chunk line, and the highway split 15 m and 28 m on: the ramp's gore runs on over both.
    const [x, z] = [4490, 4500];
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    for (const [from, to] of [
      [x - 300, x],
      [x, x + 15],
      [x + 15, x + 28],
      [x + 28, x + 300],
    ] as const)
      build(state, [from, z], [to, z], "highway", undefined, "elevated1");
    build(state, [x, z], [x + 150, z + 100], "highwayRamp", undefined, "elevated1", "ground");
    const node = [...Array(state.roads.nodeX.length).keys()].find((n) => state.roads.nodeX[n] === x && state.roads.nodeZ[n] === z) ?? -1;
    expect(junctionAt(state.roads, node)?.gores?.[0]?.open[1]).toBeGreaterThan(28);
    const index = new RoadChunks();
    index.reset(state.roads);
    // An on-ramp from the south-west at the second split, whose gore would cover the same stretch of kerb as the first.
    const before = state.roads.segFlags.length;
    build(state, [x - 122, z + 100], [x + 28, z], "highwayRamp", undefined, "ground", "elevated1");
    const net = state.roads;
    expect(junctionAt(net, node)?.gores).toBeUndefined();
    const ramp = [...Array(net.segFlags.length).keys()].slice(before).find((seg) => net.segType[seg] === roadTypeIndex("highwayRamp")) ?? -1;
    // Only the new ramp and its ends, though it changes the junction 28 m back, past the plain node.
    const dirty = index.apply(net, [net.segA[ramp] ?? -1, net.segB[ramp] ?? -1], [ramp]);
    expect(dirty.has(chunkAt(x, z))).toBe(true);
  });

  it("name only a street's own chunk off the side of a grid that runs on past a chunk line", () => {
    // Three streets by four, 100 m apart, across z = 4500, and a street off its west side 200 m from there.
    const state = createBareState(SEED);
    for (const x of [4150, 4250, 4350]) build(state, [x, 4450], [x, 4750]);
    for (const z of [4450, 4550, 4650, 4750]) build(state, [4150, z], [4350, z]);
    recordRoadChanges(state.roads);
    const index = new RoadChunks();
    index.reset(state.roads);
    build(state, [4150, 4700], [4110, 4700]);
    const changes = drainRoadChanges(state.roads);
    if (!changes) throw new Error("no changes");
    expect([...index.apply(state.roads, changes.nodes, changes.segs)]).toEqual([chunkAt(4150, 4700)]);
  });

  it("name only the chunks a short road and its junctions reach", () => {
    const state = createBareState(SEED);
    build(state, [4150, 4450], [4350, 4450]);
    recordRoadChanges(state.roads);
    const index = new RoadChunks();
    index.reset(state.roads);
    build(state, [4250, 4450], [4250, 4350]);
    const changes = drainRoadChanges(state.roads);
    if (!changes) throw new Error("no changes");
    const dirty = index.apply(state.roads, changes.nodes, changes.segs);
    expect([...dirty]).toEqual([chunkAt(4250, 4400)]);
  });
});

describe("corners and tapers (issue 87)", () => {
  /** How many surface triangles cover (x, z). */
  const covers = (net: RoadNet, x: number, z: number) => triangles(net).filter((t) => inside(t, x, z)).length;

  it("round a right-angle corner with an arc between the kerbs", () => {
    const x = 4250;
    const z = 4450;
    const net = city([
      [[x - 100, z], [x + 100, z]],
      [[x, z - 100], [x, z + 100]],
    ]);
    const r = ROADS.corners.radius["small"] ?? 0;
    // The sharp corner, 6 m out each way, is road now, and so is a point inside the arc.
    // (Points off the diagonal: the fan's triangles share an edge along it.)
    expect(covers(net, x + 6.3, z + 6.2)).toBe(1);
    expect(covers(net, x + 6 + r * 0.2, z + 6 + r * 0.15)).toBe(1);
    // The arc bends no further out than a circle of the corner radius would.
    const round = 6 + r - r / Math.SQRT2;
    expect(covers(net, x + round + 0.25, z + round + 0.2)).toBe(0);
    // Along each kerb the arc starts the radius past the sharp corner.
    expect(covers(net, x + 6 + r + 0.5, z + 6.2)).toBe(0);
    expectTiled(net, x - 30, z - 30, x + 30, z + 30, 0.5);
  });

  it("taper a narrow road into a wide one it runs on into", () => {
    const x = 4250;
    const z = 4450;
    const net = city([
      [[x - 100, z], [x, z], "street"],
      [[x, z], [x + 150, z], "avenue"],
    ]);
    const node = [0, 1, 2].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const j = junctionAt(net, node);
    const street = j?.segs.find((s) => net.segType[s] === 0) ?? -1;
    // A street is 6 m from centre to kerb and an avenue 9, so the taper is 3 m times the ratio long.
    const length = 3 * ROADS.taper.ratio;
    expect(trimAt(j, street)).toBeCloseTo(length, 9);
    // Half way along it the road is 7.5 m from centre to kerb. (Just off the
    // half-way station: the taper's quads share an edge along it.)
    const mid = x - length / 2 + 0.3;
    expect(covers(net, mid, z + 7.3)).toBe(1);
    expect(covers(net, mid, z + 7.7)).toBe(0);
    expect(covers(net, mid, z - 7.3)).toBe(1);
    expectTiled(net, x - 40, z - 15, x + 20, z + 15, 0.4);
  });

  it("taper a bent road too, and leave a sharp bend of two widths to the corner rules", () => {
    const net = city([
      [[4150, 4450], [4250, 4450], "street"],
      [[4250, 4450], [4391, 4501], "avenue"],
      [[4150, 4650], [4250, 4650], "street"],
      [[4250, 4650], [4280, 4720], "avenue"],
    ]);
    const nodeAt = (x: number, z: number) => [0, 1, 2, 3, 4, 5].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const bent = junctionAt(net, nodeAt(4250, 4450));
    const street = bent?.segs.find((s) => net.segType[s] === 0) ?? -1;
    expect(trimAt(bent, street)).toBeGreaterThanOrEqual(3 * ROADS.taper.ratio - 1e-9);
    const sharp = junctionAt(net, nodeAt(4250, 4650));
    const sharpStreet = sharp?.segs.find((s) => net.segType[s] === 0) ?? -1;
    expect(trimAt(sharp, sharpStreet)).toBeLessThan(3 * ROADS.taper.ratio);
    expectTiled(net, 4220, 4420, 4290, 4480, 0.4);
    expectTiled(net, 4220, 4620, 4290, 4690, 0.4);
  });

  it("taper a curved road along its curve, right up to the wide road's kerbs", () => {
    const x = 4250;
    const z = 4450;
    const net = city([
      [[x - 100, z], [x, z], "avenue"],
      [[x, z], [x + 150, z + 40], "street", [x + 75, z]],
    ]);
    const node = [0, 1, 2].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const j = junctionAt(net, node);
    const street = j?.segs.find((s) => net.segType[s] === 0) ?? -1;
    const length = 3 * ROADS.taper.ratio;
    expect(trimAt(j, street)).toBeCloseTo(length, 9);
    // Half way along the curve the kerbs are half way out: 7.5 m from the curved centre line.
    const path = segPath(net, street);
    const fromA = net.segA[street] === node;
    for (const side of [1, -1]) {
      const inside = taperPoint(path, fromA, length / 2, side * 7.2);
      const outside = taperPoint(path, fromA, length / 2, side * 7.8);
      expect(covers(net, inside.x, inside.z)).toBe(1);
      expect(covers(net, outside.x, outside.z)).toBe(0);
    }
    // At the node the taper is as wide as the avenue, with no step in from its kerbs.
    expect(covers(net, x - 0.3, z + 8.7)).toBe(1);
    expect(covers(net, x + 0.3, z + 8.6)).toBe(1);
    expect(covers(net, x + 0.3, z - 8.6)).toBe(1);
    expectTiled(net, x - 30, z - 15, x + 30, z + 20, 0.4);
  });

  it("meet a bent wide road's cut edge exactly, with no hole on the inside of the bend", () => {
    const net = city([
      [[4150, 4450], [4250, 4450], "street"],
      [[4250, 4450], [4323, 4518], "oneWay"],
      [[4150, 4650], [4250, 4650], "avenue"],
      [[4250, 4650], [4338, 4698], "street"],
    ]);
    expectTiled(net, 4220, 4420, 4290, 4490, 0.4);
    expectTiled(net, 4220, 4620, 4290, 4690, 0.4);
    // The avenue's kerb runs on into the taper's past the node, not in a notch behind it.
    const node = [0, 1, 2, 3, 4, 5].find((n) => net.nodeX[n] === 4250 && net.nodeZ[n] === 4650) ?? -1;
    const j = junctionAt(net, node);
    const ring = j?.ring ?? [];
    expect(ring.length).toBeGreaterThan(8);
    expect(ringDistance(ring, 4250.3, 4650 + 8.7)).toBe(0);
  });

  it("carry the lines through a taper and mark the lane that ends", () => {
    const x = 4250;
    const z = 4450;
    const net = city([
      [[x - 100, z], [x, z], "avenue"],
      [[x, z], [x + 150, z], "street"],
    ]);
    const marks: number[][] = [];
    for (const g of allChunks(net).values()) {
      const { positions: p, indices } = g.markings;
      for (let k = 0; k < indices.length; k += 3) {
        const tri: number[] = [];
        for (let v = 0; v < 3; v++) tri.push(p[(indices[k + v] ?? 0) * 3] ?? 0, p[(indices[k + v] ?? 0) * 3 + 2] ?? 0);
        marks.push(tri);
      }
    }
    const painted = (px: number, pz: number) => marks.some((t) => inside(t, px, pz));
    const length = (carriageHalf(roadType("avenue")) - carriageHalf(roadType("street"))) * ROADS.taper.ratio;
    const m = ROADS.markings;
    // Neither road has an edge line beside its sidewalks (M5.6-03). The avenue's outer lane line, which the street
    // has no lane for, runs from the avenue's into the taper toward where the street's edge would be, and stops a
    // third of the way along, as the merge starts.
    const from = carriageHalf(roadType("street")) - m.edgeInset;
    const to = carriageHalf(roadType("avenue")) - ROAD_WIDTH_CLASSES.slotWidth;
    const band = (px: number, side: number) => {
      for (let o = Math.min(from, to) - 0.2; o <= Math.max(from, to) + 0.2; o += 0.05) if (painted(px, z + side * o)) return true;
      return false;
    };
    // Dashes: somewhere in the first third, and nowhere past it.
    const lineIn = (x0: number, x1: number, side: number) => {
      for (let px = x0; px < x1; px += 0.25) if (band(px, side)) return true;
      return false;
    };
    expect(lineIn(x, x + length / 3, 1)).toBe(true);
    expect(lineIn(x, x + length / 3, -1)).toBe(true);
    expect(lineIn(x + length / 3 + 0.5, x + length, 1)).toBe(false);
    // The avenue's double yellow line runs on over the half of the taper by the avenue.
    const yellow = m.doubleGap / 2 + m.width / 2;
    expect(painted(x + length / 4, z + yellow)).toBe(true);
    expect(painted(x + length / 4, z - yellow)).toBe(true);
    expect(painted(x + length / 4, z)).toBe(false);
    // A merge arrow in the avenue lane that ends, on the right of traffic driving toward the street, and none in the other.
    const a = m.mergeArrow;
    const tail = a.before + a.straight + (a.bend + m.arrowHead.length) * Math.cos(a.turn);
    const lane = ROAD_WIDTH_CLASSES.slotWidth;
    expect(painted(x - tail + a.straight / 2, z + 1.5 * lane)).toBe(true);
    expect(painted(x - tail + a.straight / 2, z - 1.5 * lane)).toBe(false);
    expect(painted(x - tail + a.straight / 2, z + 0.5 * lane)).toBe(false);
  });

  /** Corners of the triangles of `mesh` of every chunk, as x, z triples, with the first corner's colour. */
  const coloured = (net: RoadNet, mesh: "surface" | "markings") => {
    const out: { tri: number[]; rgb: number[] }[] = [];
    for (const g of allChunks(net).values()) {
      const { positions: p, colors: c, indices } = g[mesh];
      for (let k = 0; k < indices.length; k += 3) {
        const tri: number[] = [];
        for (let v = 0; v < 3; v++) tri.push(p[(indices[k + v] ?? 0) * 3] ?? 0, p[(indices[k + v] ?? 0) * 3 + 2] ?? 0);
        const i = (indices[k] ?? 0) * 3;
        out.push({ tri, rgb: [c[i] ?? 0, c[i + 1] ?? 0, c[i + 2] ?? 0] });
      }
    }
    return out;
  };
  const isMedian = (rgb: number[]) => linearRgb(ROADS.strips.median).every((c, k) => Math.abs(c - (rgb[k] ?? 0)) < 1e-5);
  /** How far each side of `z` the median reaches at `x`: the furthest offsets on it, or null where there is none. */
  const medianAt = (surface: ReturnType<typeof coloured>, x: number, z: number): [number, number] | null => {
    const medians = surface.filter((s) => isMedian(s.rgb));
    const on: number[] = [];
    for (let o = -4; o <= 4; o += 0.02) if (medians.some((s) => inside(s.tri, x, z + o))) on.push(o);
    return on.length > 0 ? [on[0] ?? 0, on[on.length - 1] ?? 0] : null;
  };

  it("run a highway on into a large avenue of its width: the median closes to a point and every line carries on (#1007)", () => {
    const x = 4350;
    const z = 4450;
    // Drawn toward the node and away from it, on either side of it.
    for (const [from, to, side] of [[[x - 150, z], [x, z], -1], [[x, z], [x + 150, z], 1]] as [[number, number], [number, number], number][]) {
      const net = city([
        [from, to, "highway"],
        [[x, z], [x - side * 150, z], "largeAvenue"],
      ]);
      const node = [0, 1, 2].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
      const j = junctionAt(net, node);
      const highway = j?.segs.find((s) => roadTypeOf(net, s).id === "highway") ?? -1;
      const avenue = j?.segs.find((s) => s !== highway) ?? -1;
      // The kerbs move in 3 m, on the highway, where no building stands.
      const length = 3 * ROADS.taper.sameWidthRatio;
      expect(trimAt(j, highway)).toBeCloseTo(length, 9);
      expect(trimAt(j, avenue)).toBe(0);
      const surface = coloured(net, "surface");
      // As wide as the highway's at the cut, half as wide half way, and gone on the avenue.
      const widths = [1, 0.5, 0.25].map((u) => medianAt(surface, x + side * (length * u + (u === 1 ? -0.1 : 0)), z));
      expect(widths[0]?.[1]).toBeCloseTo(1.5, 1);
      expect(widths[1]?.[0]).toBeCloseTo(-0.75, 1);
      expect(widths[1]?.[1]).toBeCloseTo(0.75, 1);
      expect(widths[2]?.[1]).toBeLessThan(0.3);
      expect(medianAt(surface, x - side * 1, z)).toBeNull();
      // The yellow lines meet the highway's at the cut and the avenue's double line at the node, on both sides.
      const marks = coloured(net, "markings");
      const painted = (px: number, o: number) => marks.some((t) => inside(t.tri, px, z + o));
      const m = ROADS.markings;
      const double = m.doubleGap / 2 + m.width / 2;
      for (const s of [1, -1]) {
        expect(painted(x + side * (length - 0.2), s * (1.5 - m.width / 2))).toBe(true);
        expect(painted(x + side * 0.2, s * double)).toBe(true);
        // The highway's white edge line runs in to the avenue's kerb.
        expect(painted(x + side * (length - 0.2), s * highwayEdge())).toBe(true);
        expect(painted(x + side * 0.2, s * (carriageHalf(roadType("largeAvenue")) - m.edgeInset))).toBe(true);
      }
      expectTiled(net, x - 50, z - 15, x + 50, z + 15, 0.4);
    }
  });

  it("close a highway's median over the taper into a narrower avenue or street, bent or straight (#1007)", () => {
    const x = 4350;
    for (const [type, dz] of [["avenue", 0], ["street", 0], ["largeAvenue", 60], ["avenue", 60]] as const) {
      const z = 4450;
      const net = city([
        [[x - 150, z], [x, z], "highway"],
        [[x, z], [x + 150, z + dz], type],
      ]);
      const surface = coloured(net, "surface");
      expect(medianAt(surface, x - 60, z)?.[1]).toBeCloseTo(1.5, 1);
      // Straight on into a narrower road, the median runs past the node onto the taper and ends there.
      if (dz === 0) {
        expect(medianAt(surface, x + 1, z)?.[1]).toBeGreaterThan(1.3);
        expect(medianAt(surface, x + 31, z)).toBeNull();
      }
      // At a bend the kerbs turn in a little over the taper, so only the road inside them is all covered.
      if (dz === 0) expectTiled(net, x - 50, z - 18, x + 50, z + 18, 0.4);
      else expectTiled(net, x - 50, z - 10, x + 10, z + 10, 0.4);
    }
  });

  it("leave a highway's bridge at its deck's height where it meets a large avenue, and taper the avenue (#1007)", () => {
    // Seed 2026's inlet near (3550, 6600): the highway is built as ground, bridge, ground.
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [3300, 6600], [3800, 6600], "highway");
    const net = state.roads;
    const live = [...net.segFlags.keys()].filter((s) => liveRoadSegment(net, s));
    const bridge = live.find((s) => net.segLevelA[s] === LEVEL_BRIDGE) ?? -1;
    const approaches = live.filter((s) => s !== bridge);
    expect(bridge).toBeGreaterThanOrEqual(0);
    expect(approaches.length).toBe(2);
    for (const s of approaches) net.segType[s] = roadTypeIndex("largeAvenue");
    for (const node of [net.segA[bridge] ?? -1, net.segB[bridge] ?? -1]) {
      const j = junctionAt(net, node);
      const avenue = j?.segs.find((s) => s !== bridge) ?? -1;
      expect(trimAt(j, bridge)).toBe(0);
      expect(trimAt(j, avenue)).toBeGreaterThan(10);
    }
  });

  it("leave a highway too short to taper round a bend into a large avenue to the corner rules (#1007)", () => {
    const x = 4350;
    const z = 4450;
    const taperOn = (reach: number) => {
      const net = city([
        [[x - reach - 150, z], [x - reach, z], "street"],
        [[x - reach, z], [x, z], "highway"],
        [[x, z], [x + 100, z + 70], "largeAvenue"],
      ]);
      const node = [0, 1, 2, 3].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
      return junctionAt(net, node)?.taper;
    };
    expect(taperOn(100)).toBeDefined();
    expect(taperOn(12)).toBeUndefined();
  });

  it("leave two pieces of one road, and one-way roads of one width, without a taper", () => {
    const x = 4350;
    const z = 4450;
    for (const [a, b] of [["highway", "highway"], ["highwayOneWay", "oneWay"], ["oneWay", "street"]] as const) {
      const net = city([
        [[x - 150, z], [x, z], a],
        [[x, z], [x + 150, z], b],
      ]);
      const node = [0, 1, 2].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
      expect(junctionAt(net, node)?.taper).toBeUndefined();
    }
  });

  it("keep trees and grass off the rounded corner, not just the strips", () => {
    const x = 4250;
    const z = 4450;
    const net = city([
      [[x - 100, z], [x + 100, z]],
      [[x, z - 100], [x, z + 100]],
    ]);
    const chunk = chunkAt(x, z);
    const segs = [0, 1, 2, 3].filter((s) => s < net.segFlags.length);
    const node = [0, 1, 2, 3, 4].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const ring = junctionAt(net, node)?.ring ?? [];
    // On the arc, inside the junction but more than half a metre plus a mask cell from both strips.
    const r = ROADS.corners.radius["small"] ?? 0;
    const px = x + 5 + r * 0.25;
    const pz = z + 5 + r * 0.25;
    expect(ringDistance(ring, px, pz)).toBe(0);
    expect(masked(roadMask(net, chunk, segs, [ring]), chunk, px, pz, MASK_GRASS)).toBe(true);
    expect(ringDistance(ring, x + 40, z + 40)).toBeGreaterThan(40);
  });
});

describe("crossings and props (issue 87)", () => {
  /** Every prop of `kind` in every chunk, as x, z and turn. */
  function propsOf(net: RoadNet, kind: "signals" | "yields"): { x: number; z: number; turn: number }[] {
    const out: { x: number; z: number; turn: number }[] = [];
    for (const g of allChunks(net).values()) {
      const d = g[kind];
      for (let k = 0; k < d.length; k += PROP_STRIDE) out.push({ x: d[k] ?? 0, z: d[k + 2] ?? 0, turn: d[k + 3] ?? 0 });
    }
    return out;
  }

  it("paint a zebra crossing on each road at a junction of three, and stop the lane lines short of it", () => {
    const x = 4250;
    const z = 4450;
    const net = city([
      [[x - 100, z], [x + 100, z]],
      [[x, z], [x, z + 100]],
    ]);
    const c = ROADS.crossings;
    const node = [0, 1, 2, 3].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const j = junctionAt(net, node);
    const east = j?.segs.find((s) => (net.nodeX[net.segA[s] ?? 0] ?? 0) > x || (net.nodeX[net.segB[s] ?? 0] ?? 0) > x) ?? -1;
    const trim = trimAt(j, east);
    const g = allChunks(net).get(chunkAt(x, z));
    const p = g?.markings.positions ?? new Float32Array();
    const from = x + trim + c.gap;
    const to = from + c.length;
    let bars = 0;
    let gapPaint = 0;
    for (let v = 0; v < p.length / 3; v++) {
      const px = p[v * 3] ?? 0;
      const pz = p[v * 3 + 2] ?? 0;
      if (Math.abs(pz - z) > 5) continue;
      if (Math.abs(px - from) < 1e-3) bars++;
      // Nothing is painted in the gap before the crossing or after it, where the lane lines stop.
      if ((px > x + trim + 1e-3 && px < from - 1e-3) || (px > to + 1e-3 && px < to + c.gap + ROADS.markings.width - 1e-3)) gapPaint++;
    }
    // Each bar's two corners at the crossing's near edge. The bars span the carriageway, kerb to kerb.
    const count = Math.floor((2 * carriageHalf(roadType("street")) - 2 * c.margin + c.space) / (c.bar + c.space));
    expect(bars).toBe(count * 2);
    expect(gapPaint).toBe(0);
  });

  it("paint no crossing at a dead end, a bend, or where a road is too short for one", () => {
    const net = city([
      [[4150, 4450], [4250, 4450]],
      [[4250, 4450], [4250, 4550]],
    ]);
    for (let seg = 0; seg < net.segFlags.length; seg++) {
      const f = segPath(net, seg);
      expect(crossingsOf(net, seg, f, 0, f.length, (n) => junctionAt(net, n))).toEqual({ a: null, b: null });
    }
    // A T whose stem is too short to have room between its cut and its middle.
    const tee = city([
      [[4150, 4450], [4350, 4450]],
      [[4250, 4450], [4250, 4476]],
    ]);
    const stem = [0, 1, 2].find((s) => tee.segFlags[s] !== undefined && segPath(tee, s).length < 30) ?? -1;
    expect(stem).toBeGreaterThanOrEqual(0);
    const f = segPath(tee, stem);
    const js = (n: number) => junctionAt(tee, n);
    const t0 = trimAt(js(tee.segA[stem] ?? 0), stem);
    const t1 = f.length - trimAt(js(tee.segB[stem] ?? 0), stem);
    expect(crossingsOf(tee, stem, f, t0, t1, js)).toEqual({ a: null, b: null });
  });

  it("stand a yield sign on each road at a junction of streets, and a light on each at an avenue's", () => {
    const tee = city([
      [[4150, 4450], [4350, 4450]],
      [[4250, 4450], [4250, 4550]],
    ]);
    expect(propsOf(tee, "yields")).toHaveLength(3);
    expect(propsOf(tee, "signals")).toHaveLength(0);
    const cross = city([
      [[4300, 4420], [4300, 4700], "avenue"],
      [[4150, 4550], [4450, 4550], "street"],
    ]);
    expect(propsOf(cross, "signals")).toHaveLength(4);
    expect(propsOf(cross, "yields")).toHaveLength(0);
    // With a main road (M6-25), only the roads that give way to it have a sign.
    const node = cross.nodeX.findIndex((x, n) => x === 4300 && cross.nodeZ[n] === 4550);
    const [a, b] = (junctionAt(cross, node)?.segs ?? []).filter((s) => cross.nodeX[cross.segA[s] ?? -1] === cross.nodeX[cross.segB[s] ?? -1]);
    giveMainRoad(cross, node, a ?? -1, b ?? -1);
    expect(propsOf(cross, "signals")).toHaveLength(0);
    const signs = propsOf(cross, "yields");
    expect(signs).toHaveLength(2);
    const [w, e] = signs.map((s) => s.x).sort((a, b) => a - b);
    expect(w, "on the street, either side of the avenue").toBeLessThan(4300);
    expect(e).toBeGreaterThan(4300);
    // A dead end and a bend get none.
    const bend = city([
      [[4150, 4450], [4250, 4450]],
      [[4250, 4450], [4250, 4550]],
    ]);
    expect(propsOf(bend, "yields")).toHaveLength(0);
  });

  it("stand each one off the road, on the right of the traffic coming in, facing it", () => {
    const x = 4300;
    const z = 4550;
    const net = city([
      [[x, 4420], [x, 4700], "avenue"],
      [[4150, z], [4450, z], "street"],
    ]);
    const props = propsOf(net, "signals");
    expect(props).toHaveLength(4);
    for (const p of props) {
      // The way out from the junction past this prop, along which incoming traffic comes the other way.
      const ox = p.x - x;
      const oz = p.z - z;
      const out = Math.abs(ox) > Math.abs(oz) ? { dx: Math.sign(ox), dz: 0 } : { dx: 0, dz: Math.sign(oz) };
      // Off the kerb, on the sidewalk: the carriageway's edge, inside the road's width.
      const half = carriageHalf(out.dx !== 0 ? roadType("street") : roadType("avenue"));
      // Incoming traffic runs along -out; its right is (out.dz, -out.dx).
      const right = ox * out.dz - oz * out.dx;
      expect(right, `prop at ${p.x}, ${p.z}`).toBeCloseTo(half + ROADS.props.kerbGap, 3);
      // Turned so its face, +z in its own frame, points out along the road at the traffic.
      expect(Math.sin(p.turn)).toBeCloseTo(out.dx, 6);
      expect(Math.cos(p.turn)).toBeCloseTo(out.dz, 6);
      // Not on either carriageway.
      expect(Math.abs(p.x - x) > carriageHalf(roadType("avenue")) && Math.abs(p.z - z) > carriageHalf(roadType("street"))).toBe(true);
    }
  });

  it("stand none for a one-way's traffic leaving the junction", () => {
    // A one-way runs from its node A to its node B: one leaving the T brings no traffic in.
    const out = city([
      [[4150, 4450], [4350, 4450]],
      [[4250, 4450], [4250, 4550], "oneWay"],
    ]);
    expect(propsOf(out, "yields")).toHaveLength(2);
    const into = city([
      [[4150, 4450], [4350, 4450]],
      [[4250, 4550], [4250, 4450], "oneWay"],
    ]);
    expect(propsOf(into, "yields")).toHaveLength(3);
  });
});

describe("lights and signs from the sim's junction types (#488)", () => {
  it("stand round each junction the sim gives signals or priority, and nowhere else", () => {
    const net = city([
      [[4150, 4450], [4650, 4450], "street"],
      [[4300, 4420], [4300, 4700], "avenue"],
      [[4520, 4400], [4520, 4600], "oneWay"],
      [[4150, 4550], [4600, 4550], "street"],
      [[4400, 4450], [4400, 4300], "street"],
      [[4150, 4650], [4250, 4650], "street"],
    ]);
    const nodes: number[] = [];
    for (let n = 0; n < net.nodeFlags.length; n++) if (net.nodeFlags[n]) nodes.push(n);
    /** The live node nearest (x, z). */
    const nearest = (x: number, z: number): number => {
      let best = -1;
      let bestD = Infinity;
      for (const n of nodes) {
        const d = Math.hypot((net.nodeX[n] ?? 0) - x, (net.nodeZ[n] ?? 0) - z);
        if (d < bestD) [best, bestD] = [n, d];
      }
      return best;
    };
    const at = new Map<number, Set<string>>();
    for (const g of allChunks(net).values()) {
      for (const kind of ["signals", "yields"] as const) {
        const d = g[kind];
        for (let k = 0; k < d.length; k += PROP_STRIDE) {
          const node = nearest(d[k] ?? 0, d[k + 2] ?? 0);
          at.set(node, (at.get(node) ?? new Set()).add(kind === "signals" ? "signals" : "priority"));
        }
      }
    }
    const types = new Set<string>();
    for (const n of nodes) {
      const type = junctionTypeOf(net, n);
      types.add(type);
      const drawn = [...(at.get(n) ?? [])];
      expect(drawn, `node ${n}, ${type}`).toEqual(type === "signals" || type === "priority" ? [type] : []);
    }
    expect([...types].sort()).toEqual(["none", "priority", "signals"]);
  });
});

describe("sidewalks and street lights (issue 151)", () => {
  /** Every sidewalk vertex of every chunk, as x, y, z. */
  function walkVertices(net: RoadNet): [number, number, number][] {
    const out: [number, number, number][] = [];
    for (const g of allStreet(net).values()) {
      const p = g.sidewalks.positions;
      for (let v = 0; v < p.length / 3; v++) out.push([p[v * 3] ?? 0, p[v * 3 + 1] ?? 0, p[v * 3 + 2] ?? 0]);
    }
    return out;
  }

  function lampsOf(net: RoadNet): { x: number; z: number; turn: number }[] {
    const out: { x: number; z: number; turn: number }[] = [];
    for (const g of allStreet(net).values()) {
      for (let k = 0; k < g.lamps.length; k += PROP_STRIDE) out.push({ x: g.lamps[k] ?? 0, z: g.lamps[k + 2] ?? 0, turn: g.lamps[k + 3] ?? 0 });
    }
    return out;
  }

  it("take each sidewalk out of the road's width, and give highways none", () => {
    for (const id of ["street", "avenue", "oneWay"]) {
      const t = roadType(id);
      expect(sidewalkWidth(t)).toBeGreaterThan(0);
      expect(carriageHalf(t)).toBeCloseTo(t.width / 2 - sidewalkWidth(t), 9);
      // Room for every lane at 2.4 m or more.
      expect((2 * carriageHalf(t)) / t.lanes).toBeGreaterThanOrEqual(2.4);
    }
    const highway = roadType("highway");
    expect(sidewalkWidth(highway)).toBe(0);
    expect(carriageHalf(highway)).toBe(highway.width / 2);
  });

  it("lay a sidewalk along each side of a street, from the kerb to the road's edge, over the surface", () => {
    const z = 4450;
    const net = city([[[4150, z], [4350, z]]]);
    const t = roadType("street");
    const verts = walkVertices(net);
    expect(verts.length).toBeGreaterThan(0);
    let left = 0;
    let right = 0;
    for (const [x, y, vz] of verts) {
      const o = Math.abs(vz - z);
      expect(o).toBeGreaterThanOrEqual(carriageHalf(t) - 1e-3);
      expect(o).toBeLessThanOrEqual(t.width / 2 + 1e-3);
      // Never below the ground the surface is draped on.
      expect(y).toBeGreaterThanOrEqual(heightAt(terrain, x, vz) - 0.05);
      if (vz > z) left++;
      else right++;
    }
    expect(left).toBe(right);
    // Lane paint stays on the carriageway.
    for (const g of allChunks(net).values()) {
      const p = g.markings.positions;
      for (let v = 0; v < p.length / 3; v++) expect(Math.abs((p[v * 3 + 2] ?? 0) - z)).toBeLessThan(carriageHalf(t));
    }
  });

  it("turn the sidewalk round every corner of a junction, off both carriageways", () => {
    const x = 4250;
    const z = 4450;
    const net = city([
      [[x - 100, z], [x + 100, z]],
      [[x, z], [x, z + 100]],
    ]);
    const c = carriageHalf(roadType("street"));
    const near = walkVertices(net).filter(([vx, , vz]) => Math.abs(vx - x) < 14 && Math.abs(vz - z) < 14);
    // The two corners beside the stem, and the far side of the through road.
    expect(near.some(([vx, , vz]) => vx > x + c && vz > z + c)).toBe(true);
    expect(near.some(([vx, , vz]) => vx < x - c && vz > z + c)).toBe(true);
    expect(near.some(([, , vz]) => vz < z - c)).toBe(true);
    for (const [vx, , vz] of near) {
      const onThrough = Math.abs(vz - z) < c - 1e-3;
      const onStem = Math.abs(vx - x) < c - 1e-3 && vz > z;
      expect(onThrough || onStem, `sidewalk at ${vx}, ${vz}`).toBe(false);
    }
  });

  it("stand street lights on the sidewalk, on alternate sides of a street and both sides of an avenue, arms over the road", () => {
    const z = 4450;
    const street = city([[[4150, z], [4400, z], "street"]]);
    const s = lampsOf(street);
    const st = roadType("street");
    const spacing = ROADS.lamps.spacing["small"] ?? 0;
    expect(s.length).toBe(Math.floor((250 - spacing / 2) / spacing) + 1);
    for (const l of s) {
      expect(Math.abs(Math.abs(l.z - z) - (carriageHalf(st) + ROADS.lamps.inset))).toBeLessThan(1e-3);
      // The arm, +x in its own frame, points back across the road.
      const armZ = -Math.sin(l.turn);
      expect(Math.sign(armZ)).toBe(Math.sign(z - l.z));
    }
    const sides = s.map((l) => Math.sign(l.z - z));
    for (let k = 1; k < sides.length; k++) expect(sides[k]).toBe(-(sides[k - 1] ?? 0));
    const avenue = lampsOf(city([[[4150, z], [4400, z], "avenue"]]));
    expect(avenue.filter((l) => l.z > z).length).toBe(avenue.filter((l) => l.z < z).length);
    expect(avenue.length).toBeGreaterThan(0);
  });

  it("keep street lights clear of a junction and its crossings, and leave the far half of a road alone", () => {
    const x = 4250;
    const z = 4450;
    const along = city([[[x - 200, z], [x + 200, z]]]);
    const tee = city([
      [[x - 200, z], [x + 200, z]],
      [[x, z], [x, z + 100]],
    ]);
    const node = [0, 1, 2, 3, 4].find((n) => tee.nodeX[n] === x && tee.nodeZ[n] === z) ?? -1;
    const j = junctionAt(tee, node);
    const reach = Math.max(...(j?.trims ?? [0])) + ROADS.crossings.gap + ROADS.crossings.length + ROADS.lamps.clear;
    const lamps = lampsOf(tee);
    for (const l of lamps) {
      if (Math.abs(l.x - x) < 5) expect(l.z - z, `lamp on the stem at ${l.z}`).toBeGreaterThanOrEqual(reach - 1e-3);
      else expect(Math.abs(l.x - x), `lamp at ${l.x}`).toBeGreaterThanOrEqual(reach - 1e-3);
    }
    // The stem splits the through road at the junction. The west piece keeps
    // its node A, so its lights more than a reach from the junction stand
    // where they did before the stem was built.
    const key = (l: { x: number; z: number }) => `${l.x.toFixed(3)},${l.z.toFixed(3)}`;
    const before = new Set(lampsOf(along).filter((l) => l.x < x - 110).map(key));
    const after = new Set(lamps.filter((l) => l.x < x - 110).map(key));
    expect(before.size).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });

  it("place lights from node A only, so each half of a road checks only its own end", () => {
    const f = segPath(city([[[4150, 4450], [4400, 4450]]]), 0);
    const all = lampStations(f, 0, f.length);
    const trimmed = lampStations(f, 40, f.length);
    // Only the first half lost lights; the second half is untouched by `from`.
    expect(trimmed.filter((l) => l.t > f.length / 2)).toEqual(all.filter((l) => l.t > f.length / 2));
    expect(trimmed.every((l) => l.t >= 40)).toBe(true);
    // `from` past the middle takes nothing from the second half.
    expect(lampStations(f, f.length, f.length).filter((l) => l.t > f.length / 2)).toEqual(all.filter((l) => l.t > f.length / 2));
  });
});

describe("paint and lines", () => {
  const type = (id: string) => ROAD_TYPES.find((t) => t.id === id) ?? (ROAD_TYPES[0] as (typeof ROAD_TYPES)[number]);

  it("gives each road type its own markings", () => {
    const street = paintFor(type("street"));
    const avenue = paintFor(type("avenue"));
    const oneWay = paintFor(type("oneWay"));
    const highway = paintFor(type("highway"));
    const ramp = paintFor(type("highwayRamp"));
    expect(street).toHaveLength(1);
    expect(street[0]?.dashed).toBe(true);
    expect(street[0]?.offset).toBe(0);
    // Double centre line and a lane line each side, 3 m out (M5.6-03). No edge line beside a sidewalk.
    expect(avenue).toHaveLength(4);
    expect(avenue.filter((p) => !p.dashed)).toHaveLength(2);
    expect(avenue.filter((p) => p.role === "lane").map((p) => p.offset)).toEqual([-3, 3]);
    // A one-way's two lanes run the same way: one dashed line between them, and arrows (below).
    expect(oneWay).toHaveLength(1);
    // A highway: two lane lines each way, a yellow edge line each side of the median and a white one by each shoulder.
    expect(highway.filter((p) => p.role === "lane").map((p) => p.offset)).toEqual([-7.5, -4.5, 4.5, 7.5]);
    const yellow = linearRgb(ROADS.markings.yellow);
    const edges = highway.filter((p) => p.role === "edge");
    const w = ROADS.markings.width / 2;
    expect(edges.map((p) => p.offset).sort((a, b) => a - b)).toEqual([-10.5 - w, -1.5 + w, 1.5 - w, 10.5 + w]);
    for (const p of edges) expect(p.rgb === yellow || p.rgb.every((c, k) => c === yellow[k])).toBe(Math.abs(p.offset) < 5);
    // A ramp's one lane, 3 m wide between its shoulders: a yellow line on its left, a white one on its right.
    expect(ramp.map((p) => p.offset).sort((a, b) => a - b)).toEqual([-1.5 - w, 1.5 + w]);
  });

  it("draws arrows on a one-way, and city lines only for avenues", () => {
    const net = city([
      [[4150, 4410], [4250, 4410], "street"],
      [[4150, 4440], [4250, 4440], "oneWay"],
      [[4150, 4475], [4250, 4475], "avenue"],
    ]);
    const g = allChunks(net).get(chunkAt(4200, 4450));
    if (!g) throw new Error("no chunk");
    // Lines: only the avenue's centre line, from x 4150 to 4250, plus caps at its two ends.
    const lp = g.lines.positions;
    const zs = new Set<number>();
    for (let v = 0; v < lp.length / 3; v++) zs.add(lp[v * 3 + 2] ?? 0);
    expect([...zs]).toEqual([4475]);
    // Arrows: white triangles beyond the dashed paint, on the one-way only.
    const mp = g.markings.positions;
    const oneWayVerts = [];
    for (let v = 0; v < mp.length / 3; v++) if (Math.abs((mp[v * 3 + 2] ?? 0) - 4440) < 5) oneWayVerts.push(v);
    // Each arrow is a shaft quad and a head triangle per lane; the dashes are quads.
    const dashes = Math.ceil(100 / (ROADS.markings.dash + ROADS.markings.gap));
    expect(oneWayVerts.length).toBeGreaterThan(dashes * 4);
  });
});

describe("decoration near roads", () => {
  it("masks the road and its margin, more widely for trees than for grass", () => {
    const net = city([[[4150, 4450], [4350, 4450]]]);
    const chunk = chunkAt(4200, 4450);
    const segs = [0, 1, 2].filter((s) => s < net.segFlags.length);
    const mask = roadMask(net, chunk, segs);
    expect(mask).not.toBeNull();
    expect(masked(mask, chunk, 4200, 4450, MASK_TREES)).toBe(true);
    expect(masked(mask, chunk, 4200, 4450, MASK_GRASS)).toBe(true);
    // 6 m half-width, then 3 m for trees and 0.5 m for grass.
    expect(masked(mask, chunk, 4200, 4450 + 8, MASK_TREES)).toBe(true);
    expect(masked(mask, chunk, 4200, 4450 + 8, MASK_GRASS)).toBe(false);
    expect(masked(mask, chunk, 4200, 4450 + 12, MASK_TREES)).toBe(false);
    expect(roadMask(net, chunkAt(1000, 1000), segs)).toBeNull();
  });

  it("drops only the instances a test says to", () => {
    const data = Float32Array.from([1, 0, 1, 5, 0, 0, 2, 0, 2, 5, 0, 0, 3, 0, 3, 5, 0, 0]);
    const kept = withoutDropped({ count: 3, data }, (x) => x === 2);
    expect(kept.count).toBe(2);
    expect(Array.from(kept.data)).toEqual([1, 0, 1, 5, 0, 0, 3, 0, 3, 5, 0, 0]);
  });
});

describe("a bridge", () => {
  // Seed 2026's inlet: water from x = 3488 to 3600 along z = 6600.
  function bridged(): { net: RoadNetwork; seg: number } {
    const net = city([[[3400, 6600], [3700, 6600]]]);
    const seg = Array.from(net.segLevelA).indexOf(LEVEL_BRIDGE);
    expect(seg).toBeGreaterThanOrEqual(0);
    return { net, seg };
  }

  it("draws its deck level at the clearance over the water, and joins the ground at its banks", () => {
    const { net, seg } = bridged();
    const deck = bridgeDeckLevel(terrain.waterLevel);
    const g = buildRoadChunk(net, terrain, chunkAt(3550, 6600), [0, 1, 2], [], () => null);
    const p = g.surface.positions;
    let overWater = 0;
    let atDeck = 0;
    let below = 0;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] ?? 0;
      const y = p[i + 1] ?? 0;
      const z = p[i + 2] ?? 0;
      if (y < deck - ROADS.bridges.deckDepth - 0.5) below++;
      if (heightAt(terrain, x, z) > terrain.waterLevel || Math.abs(z - 6600) > 6.01) continue;
      overWater++;
      if (Math.abs(y - deck) < 1e-6) atDeck++;
    }
    // Every deck vertex over the water is at the deck; railings and the deck's underside are not.
    expect(overWater).toBeGreaterThan(20);
    expect(atDeck).toBeGreaterThan(20);
    // Piers reach below the deck, down to the lake bed.
    expect(below).toBeGreaterThan(0);
    // The ramp ends at the bank node's own height.
    const a = net.segA[seg] ?? 0;
    expect(net.nodeHeight[a]).toBe(heightAt(terrain, net.nodeX[a] ?? 0, net.nodeZ[a] ?? 0));
  });

  it("stands piers along its level deck, no further apart than the spacing", () => {
    const { net, seg } = bridged();
    const f = segPath(net, seg);
    const deck = bridgeDeckLevel(terrain.waterLevel);
    const level = (t: number) => (t > 40 && t < f.length - 40 ? deck : deck - 1);
    const piers = pierStations(f.length, level, deck);
    expect(piers.length).toBeGreaterThanOrEqual(3);
    expect(piers[0]).toBeGreaterThan(40);
    for (let i = 1; i < piers.length; i++) expect((piers[i] ?? 0) - (piers[i - 1] ?? 0)).toBeLessThanOrEqual(ROADS.bridges.pierSpacing + 1e-9);
  });

  it("lists each pier standing in the water for its wake, with the circle round its footprint (M5.5-06)", () => {
    const { net, seg } = bridged();
    const f = segPath(net, seg);
    let wakes = 0;
    for (const g of allChunks(net).values()) {
      for (let k = 0; k < g.wakes.length; k += WAKE_STRIDE) {
        const x = g.wakes[k] ?? 0;
        const z = g.wakes[k + 1] ?? 0;
        // On the bridge's line, over the water.
        expect(Math.abs(z - 6600)).toBeLessThan(1e-6);
        expect(heightAt(terrain, x, z)).toBeLessThan(terrain.waterLevel);
        expect(g.wakes[k + 2]).toBeCloseTo(pierRadius(f), 5);
        wakes++;
      }
    }
    expect(wakes).toBeGreaterThan(0);
    // A street across the dry square stands no piers, so leaves no wakes.
    for (const g of allChunks(city([[[4150, 4700], [4650, 4700]]])).values()) expect(g.wakes.length).toBe(0);
  });
});

describe("a road on another level", () => {
  /** An elevated avenue over a ground street, both across the flat square, and their segment ids. */
  function overpass(): { net: RoadNetwork; ground: number; raised: number } {
    const state = createBareState(SEED);
    build(state, [4200, 4600], [4400, 4600]);
    const result = submit(state, {
      seq: ++seq,
      playerId: "p1",
      type: "BuildRoad",
      payload: { from: { x: 4300, z: 4520 }, to: { x: 4300, z: 4680 }, type: "avenue", level: "elevated1" },
    });
    expect(result).toEqual({ ok: true });
    step(state);
    const net = state.roads;
    const raised = Array.from(net.segLevelA).indexOf(LEVEL_ELEVATED_1);
    return { net, ground: raised === 0 ? 1 : 0, raised };
  }

  it("is drawn at its level's height over the ground, on piers, and the road under it stays on the ground", () => {
    const { net, raised } = overpass();
    expect(isRaised(net, raised)).toBe(true);
    const g = buildRoadChunk(net, terrain, chunkAt(4300, 4600), [raised], [], () => null);
    const p = g.surface.positions;
    let atDeck = 0;
    let lower = 0;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] ?? 0;
      const y = p[i + 1] ?? 0;
      const z = p[i + 2] ?? 0;
      // On the centre line's ground plus the level's height, across the whole width.
      if (Math.abs(y - (heightAt(terrain, 4300, z) + ROAD_LEVELS.elevated1)) < 1e-3 && Math.abs(x - 4300) <= 9.01) atDeck++;
      if (y < heightAt(terrain, x, z)) lower++;
    }
    expect(atDeck).toBeGreaterThan(10);
    // The piers reach into the ground.
    expect(lower).toBeGreaterThan(0);
    // The street beneath is drawn draped, as before.
    const under = buildRoadChunk(net, terrain, chunkAt(4300, 4600), [overpass().ground], [], () => null).surface.positions;
    for (let i = 0; i < under.length; i += 3) {
      expect(under[i + 1]).toBeCloseTo(heightAt(terrain, under[i] ?? 0, under[i + 2] ?? 0), 4);
    }
  });

  it("stands piers no further apart than the spacing, away from its ends", () => {
    for (const length of [10, 36, 37, 160, 1000]) {
      const st = raisedPierStations(length);
      expect(st.length).toBeGreaterThan(0);
      for (const t of st) expect(t > 0 && t < length).toBe(true);
      const all = [0, ...st, length];
      for (let i = 1; i < all.length; i++) expect((all[i] ?? 0) - (all[i - 1] ?? 0)).toBeLessThanOrEqual(ROADS.bridges.pierSpacing + 1e-9);
    }
  });

  it("lifts a junction whose roads are all on one level, and no other", () => {
    const { net, ground, raised } = overpass();
    expect(nodeLift(net, net.segA[raised] ?? 0)).toBe(ROAD_LEVELS.elevated1);
    expect(nodeLift(net, net.segA[ground] ?? 0)).toBe(0);
  });
});

describe("a ramp off a junction", () => {
  it("meets the junction at the junction's level where the junction cuts it back, and climbs from there", () => {
    const x = 4300;
    const z = 4500;
    const state = createBareState(SEED);
    build(state, [x - 100, z], [x + 100, z]);
    const result = submit(state, {
      seq: ++seq,
      playerId: "p1",
      type: "BuildRoad",
      payload: { from: { x, z }, to: { x, z: z + 150 }, type: "street", toLevel: "elevated1" },
    });
    expect(result).toEqual({ ok: true });
    step(state);
    const net = state.roads;
    const ramp = [...Array(net.segA.length).keys()].find((s) => net.segLevelA[s] !== net.segLevelB[s]) ?? -1;
    const node = net.segA[ramp] ?? -1;
    expect([net.nodeX[node], net.nodeZ[node]]).toEqual([x, z]);
    const length = segPath(net, ramp).length;
    const t0 = trimAt(junctionAt(net, node), ramp);
    // The junction cuts the ramp back, where the sim's ramp has already climbed.
    expect(t0).toBeGreaterThan(1);
    expect(levelLift(net, ramp, t0, length)).toBeGreaterThan(0.1);
    // Drawn, it runs from the ground at the cut to the level at its far end.
    expect(cutLift(net, ramp, t0, t0, length, length)).toBe(0);
    expect(cutLift(net, ramp, length, t0, length, length)).toBe(ROAD_LEVELS.elevated1);
    expect(cutLift(net, ramp, (t0 + length) / 2, t0, length, length)).toBeCloseTo(ROAD_LEVELS.elevated1 / 2, 9);
    // So the ramp's deck at the cut lies on the ground under its centre line, level with the junction.
    const surface = buildRoadChunk(net, terrain, chunkAt(x, z + t0), [ramp], [node]).surface.positions;
    const ground = heightAt(terrain, x, z + t0);
    let atCut = 0;
    for (let i = 0; i < surface.length; i += 3) {
      const px = surface[i] ?? 0;
      const pz = surface[i + 2] ?? 0;
      if (Math.abs(pz - (z + t0)) > 1e-3 || Math.abs(px - x) > roadType("street").width / 2 + 1e-3) continue;
      const y = surface[i + 1] ?? 0;
      if (Math.abs(y - ground) < 1e-3) atCut++;
      // Nothing at the height the sim's ramp has there: no step up from the junction.
      expect(Math.abs(y - (ground + levelLift(net, ramp, t0, length)))).toBeGreaterThan(0.05);
    }
    // The deck's two edges, and the railings' feet.
    expect(atCut).toBeGreaterThanOrEqual(2);
  });
});

describe("a highway ending in three ramps, the middle one starting on a short piece (#1050)", () => {
  const x = 4400;
  const z = 4600;
  const at = (net: RoadNet, px: number, pz: number) => [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === px && net.nodeZ[n] === pz) ?? -1;
  /** A highway from the west ending at (x, z), a ramp off either side of its end, the south one with a 40 m first piece if `split`, and one straight on through `stops`. */
  function fan(level: string, stops: [number, number][], split = false): RoadNetwork {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 150, z], [x, z], "highway", undefined, level);
    build(state, [x + 100, z - 60], [x, z], "highwayRamp", undefined, level);
    if (split) build(state, [x, z], [x + 35, z + 21], "highwayRamp", undefined, level);
    build(state, split ? [x + 35, z + 21] : [x, z], [x + 100, z + 60], "highwayRamp", undefined, level);
    let from: [number, number] = [x, z];
    for (const to of stops) {
      build(state, to, from, "highwayRamp", undefined, level);
      from = to;
    }
    return state.roads;
  }

  it("carries the middle ramp's cut on past the short piece, clear of the ramps beside it", () => {
    const net = fan("elevated1", [[x + 12, z], [x + 90, z]]);
    const j = junctionAt(net, at(net, x, z));
    const plain = at(net, x + 12, z);
    const [short, on] = [0, 1].map((k) => roadSegmentsAt(net, plain).sort((p, q) => segPath(net, p).length - segPath(net, q).length)[k] ?? -1) as [number, number];
    // The short piece goes altogether, and the next is cut to where the ramps have parted.
    expect(trimAt(j, short)).toBeCloseTo(12, 6);
    const beyond = trimAt(junctionAt(net, plain), on);
    // As one unbroken ramp there is cut.
    const whole = fan("elevated1", [[x + 90, z]]);
    const straight = junctionAt(whole, at(whole, x, z));
    const middle = roadSegmentsAt(whole, at(whole, x + 90, z))[0] ?? -1;
    expect(12 + beyond).toBeCloseTo(trimAt(straight, middle), 3);
    expect(beyond).toBeGreaterThan(5);
    // No railing stands inside the junction, across any road's lanes.
    const railTop = ROAD_LEVELS.elevated1 + ROADS.bridges.railingHeight;
    for (const chunk of allChunks(net).values()) {
      const p = chunk.surface.positions;
      for (let i = 0; i < p.length; i += 3) {
        const [px, y, pz] = [p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0];
        if (px < x || px > x + 18 || Math.abs(pz - z) > 9) continue;
        expect(y - heightAt(terrain, px, pz), `railing at ${px}, ${pz}`).toBeLessThan(railTop - 0.5);
      }
    }
  });

  it("covers the ground once, whatever the short pieces' lengths and slight kinks", () => {
    for (const stops of [
      [[x + 12, z], [x + 90, z]],
      [[x + 20, z], [x + 90, z + 3]],
      [[x + 12, z], [x + 24, z + 1], [x + 90, z + 5]],
      [[x + 12, z], [x + 40, z]],
    ] as [number, number][][]) {
      expectTiled(fan("ground", stops), x - 15, z - 45, x + 75, z + 45, 0.6);
    }
  });

  it("leaves a bend between two roads as it was, and settles where a ramp loops back to its own highway", () => {
    const start = () => {
      const state = createBareState(SEED);
      creditMilestones(state, unlockMilestone("highways") + 1);
      fundCity(state, 1_000_000_000);
      return state;
    };
    const bend = start();
    build(bend, [x - 120, z], [x - 12, z], "highway");
    build(bend, [x - 12, z], [x, z], "highway");
    build(bend, [x, z], [x, z + 100], "highway");
    expectTiled(bend.roads, x - 40, z - 15, x + 15, z + 40, 0.6);
    // Each junction round the loop asks about the next, which once never ended.
    const loop = start();
    build(loop, [x - 150, z], [x, z], "highway");
    build(loop, [x, z], [x + 200, z], "highway");
    build(loop, [x, z], [x + 60, z + 60], "highwayRamp");
    build(loop, [x + 60, z + 60], [x + 46, z + 60], "highwayRamp");
    build(loop, [x + 46, z + 60], [x, z], "highwayRamp", [x + 20, z + 60]);
    expect(junctionAt(loop.roads, at(loop.roads, x, z))?.segs).toHaveLength(4);
  });

  it("stands no street light where the cut has taken the ramp", () => {
    const net = fan("elevated1", [[x + 12, z], [x + 90, z]], true);
    const ring = junctionAt(net, at(net, x, z))?.ring ?? [];
    expect(ring.length).toBeGreaterThan(6);
    for (const chunk of allStreet(net).values()) {
      for (let i = 0; i < chunk.lamps.length; i += PROP_STRIDE) {
        expect(ringDistance(ring, chunk.lamps[i] ?? 0, chunk.lamps[i + 2] ?? 0)).toBeGreaterThan(0);
      }
    }
  });
});

describe("a ramp leaving a highway along its length", () => {
  const x = 4300;
  const z = 4500;
  /** A highway across the flat square at `level`, and a highway ramp off its south side from `level` to `toLevel`. */
  function diverge(level: string, toLevel: string, joins = false): { net: RoadNetwork; node: number; ramp: number } {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    const send = (from: [number, number], to: [number, number], type: string, a: string, b: string) => {
      const result = submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type, level: a, toLevel: b } });
      expect(result).toEqual({ ok: true });
      do step(state);
      while (state.pending.length > 0);
    };
    send([x - 150, z], [x + 250, z], "highway", level, level);
    // About 34 degrees off the highway, as the diamond interchange's ramps leave it.
    // Or one joining it from the south-west, at the same angle.
    if (joins) send([x - 150, z + 100], [x, z], "highwayRamp", toLevel, level);
    else send([x, z], [x + 150, z + 100], "highwayRamp", level, toLevel);
    const net = state.roads;
    let node = -1;
    for (let n = 0; n < net.nodeX.length; n++) if (net.nodeX[n] === x && net.nodeZ[n] === z) node = n;
    const ramp = roadSegmentsAt(net, node).find((s) => net.segType[s] === roadTypeIndex("highwayRamp")) ?? -1;
    return { net, node, ramp };
  }

  it("runs the highway on through the node and cuts the ramp back where it clears the highway's kerb", () => {
    const { net, node, ramp } = diverge("ground", "ground");
    const j = junctionAt(net, node);
    expect(j?.gores).toHaveLength(1);
    for (const seg of j?.segs ?? []) if (seg !== ramp) expect(trimAt(j, seg)).toBe(0);
    // The ramp's left kerb (looking away from the node) is the last to leave the highway's 15 m half-width.
    const hw = roadType("highway").width / 2;
    const rw = roadType("highwayRamp").width / 2;
    const len = Math.hypot(150, 100);
    const sine = 100 / len;
    const cosine = 150 / len;
    expect(trimAt(j, ramp)).toBeCloseTo((hw + rw * cosine) / sine, 6);
    // Highway, gore and ramp tile the ground with no gaps or overlaps.
    expectTiled(net, x - 20, z - 20, x + 60, z + 40, 0.5);
  });

  it("meets the highway's deck and the ramp's on another level, and opens the highway's railing for it", () => {
    const { net, node, ramp } = diverge("elevated1", "ground");
    const j = junctionAt(net, node);
    const g = j?.gores?.[0];
    if (!j || !g) throw new Error("no gore");
    const surface = buildRoadChunk(net, terrain, chunkAt(x, z), roadSegmentsAt(net, node), [node]).surface.positions;
    const ysAt = (px: number, pz: number) => {
      const out: number[] = [];
      for (let i = 0; i < surface.length; i += 3) if (Math.abs((surface[i] ?? 0) - px) < 2e-3 && Math.abs((surface[i + 2] ?? 0) - pz) < 2e-3) out.push(surface[i + 1] ?? 0);
      return out;
    };
    // The ramp's cut corners: the gore and the ramp's strip meet there at the ramp's deck height.
    const f = segPath(net, ramp);
    const trim = trimAt(j, ramp);
    const t = net.segA[ramp] === node ? trim : f.length - trim;
    const c = f.point(t);
    const deck = heightAt(terrain, c.x, c.z) + levelLift(net, ramp, t, f.length);
    // The ramp leaves the highway at its level and changes level at its far end, so the gore is level with both decks.
    expect(levelLift(net, ramp, t, f.length)).toBe(ROAD_LEVELS.elevated1);
    for (const k of [1, 2]) {
      const at = ysAt(g.points[k * 2] ?? 0, g.points[k * 2 + 1] ?? 0);
      expect(at.filter((y) => Math.abs(y - deck) < 1e-3).length).toBeGreaterThanOrEqual(2);
    }
    // No railing top along the highway's south kerb inside the opening.
    const railTop = heightAt(terrain, x, z) + ROAD_LEVELS.elevated1 + ROADS.bridges.railingHeight;
    const hw = roadType("highway").width / 2;
    let inOpening = 0;
    let beside = 0;
    for (let i = 0; i < surface.length; i += 3) {
      const px = surface[i] ?? 0;
      const py = surface[i + 1] ?? 0;
      const pz = surface[i + 2] ?? 0;
      if (Math.abs(pz - (z + hw)) > 0.5 || Math.abs(py - railTop) > 0.3) continue;
      if (px > x + g.open[0] + 0.5 && px < x + g.open[1] - 0.5) inOpening++;
      else if (px > x + g.open[1] + 1 && px < x + g.open[1] + 40) beside++;
    }
    expect(inOpening).toBe(0);
    expect(beside).toBeGreaterThan(0);
  });

  it("dashes the highway's edge line across the gore, where traffic crosses it, and keeps the far one solid", () => {
    const { net, node } = diverge("ground", "ground");
    const g = junctionAt(net, node)?.gores?.[0];
    if (!g) throw new Error("no gore");
    const chunk = buildRoadChunk(net, terrain, chunkAt(x, z), roadSegmentsAt(net, node), [node]);
    const { positions: p, indices } = chunk.markings;
    const tris: number[][] = [];
    for (let k = 0; k < indices.length; k += 3) tris.push([0, 1, 2].flatMap((v) => [p[(indices[k + v] ?? 0) * 3] ?? 0, p[(indices[k + v] ?? 0) * 3 + 2] ?? 0]));
    const edge = highwayEdge();
    /** How many of the points along the opening, on the line `edge` metres to `side`, are painted, out of how many. */
    const painted = (side: number, from = g.open[0] + 0.5, to = g.open[1] - 0.5): [number, number] => {
      let on = 0;
      let all = 0;
      for (let px = x + from; px < x + to; px += 0.25, all++) if (tris.some((t) => inside(t, px, z + side * edge))) on++;
      return [on, all];
    };
    // The ramp leaves to the south (+z): its side is dashed, painted in part, up to the painted gore's tip, where the
    // ramp's line meets it and it runs on solid along the gore (#828).
    const tip = (goreOutline(net, junctionAt(net, node) as NonNullable<ReturnType<typeof junctionAt>>, g)?.tip.x ?? x) - x;
    expect(tip).toBeGreaterThan(g.open[0] + 5);
    const dashed = painted(1, g.open[0] + 0.5, tip - 0.5);
    expect(dashed[1]).toBeGreaterThan(20);
    expect(dashed[0]).toBeGreaterThan(0);
    expect(dashed[0]).toBeLessThan(dashed[1] * 0.6);
    const solid = painted(1, tip + 0.25, g.open[1] - 0.5);
    expect(solid[0]).toBe(solid[1]);
    // The north edge line runs on solid.
    const north = painted(-1);
    expect(north[0]).toBe(north[1]);
  });

  /** The painted gore of the one ramp at the diverge's node, and the markings drawn there. */
  function paintedGore(joins: boolean) {
    const { net, node, ramp } = diverge("ground", "ground", joins);
    const j = junctionAt(net, node);
    const g = j?.gores?.[0];
    if (!j || !g) throw new Error("no gore");
    const outline = goreOutline(net, j, g);
    if (!outline) throw new Error("no painted gore");
    const { positions: p, indices } = buildRoadChunk(net, terrain, chunkAt(x, z), roadSegmentsAt(net, node), [node]).markings;
    const tris: number[][] = [];
    for (let k = 0; k < indices.length; k += 3) tris.push([0, 1, 2].flatMap((v) => [p[(indices[k + v] ?? 0) * 3] ?? 0, p[(indices[k + v] ?? 0) * 3 + 2] ?? 0]));
    return { net, ramp, g, outline, painted: (px: number, pz: number) => tris.some((t) => inside(t, px, pz)) };
  }

  it.each([
    ["leaves", false],
    ["joins", true],
  ])("paints the gore where a ramp %s the highway: its two edge lines meeting at a tip, and chevrons between", (_, joins) => {
    const { g, outline, painted } = paintedGore(joins);
    const { tip, cut, nose, edge } = outline;
    expect(outline.leaves).toBe(!joins);
    // The ramp's cut corner on the highway's kerb is the nose; its edge line on that side starts in from it.
    expect(nose.x).toBeCloseTo(g.points[g.points.length - 2] ?? 0, 6);
    expect(nose.z).toBeCloseTo(z + roadType("highway").width / 2, 3);
    const rampInset = roadType("highwayRamp").width / 2 - Math.max(...paintFor(roadType("highwayRamp")).filter((q) => q.role === "edge").map((q) => Math.abs(q.offset)));
    expect(Math.hypot(cut.x - nose.x, cut.z - nose.z)).toBeLessThanOrEqual(rampInset + 1e-6);
    // The tip lies on the highway's south edge line, back toward the node from the nose, and the edge abreast of the nose.
    expect(tip.z).toBeCloseTo(z + highwayEdge(), 2);
    expect(edge.z).toBeCloseTo(z + highwayEdge(), 2);
    expect(edge.x).toBeCloseTo(nose.x, 2);
    expect(Math.abs(tip.x - x)).toBeLessThan(Math.abs(nose.x - x));
    // The lines are painted: along the ramp's carried back, and the highway's along the gore.
    for (const s of [0.25, 0.5, 0.75]) {
      expect(painted(tip.x + (cut.x - tip.x) * s, tip.z + (cut.z - tip.z) * s)).toBe(true);
      expect(painted(tip.x + (edge.x - tip.x) * s, tip.z + (edge.z - tip.z) * s)).toBe(true);
    }
    // Chevrons fill it, each arm painted along its middle.
    const arms = goreChevrons(outline);
    expect(arms.length).toBeGreaterThanOrEqual(2);
    for (const [a, b] of arms) expect(painted((a.x + b.x) / 2, (a.z + b.z) / 2)).toBe(true);
  });

  it("points each chevron at the traffic coming: back to the tip where the ramp leaves, toward the cut where it joins", () => {
    for (const joins of [false, true]) {
      const { outline } = paintedGore(joins);
      const { tip } = outline;
      for (const [a, b] of goreChevrons(outline)) {
        const from = Math.hypot(a.x - tip.x, a.z - tip.z);
        const to = Math.hypot(b.x - tip.x, b.z - tip.z);
        // An arm runs from its point: away from the tip where the ramp leaves, toward it where it joins.
        if (joins) expect(to).toBeLessThan(from);
        else expect(to).toBeGreaterThan(from);
      }
    }
  });

  it("follows a curved ramp's kerbs to where they leave the highway", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 150, z], [x + 250, z], "highway");
    build(state, [x, z], [x + 140, z + 130], "highwayRamp", [x + 75, z + 45]);
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const j = junctionAt(net, node);
    expect(j?.gores).toHaveLength(1);
    // More than the three corners: the gore follows the leading kerb's curve.
    expect((j?.gores?.[0]?.points.length ?? 0) / 2).toBeGreaterThan(3);
    expectTiled(net, x - 20, z - 20, x + 70, z + 50, 0.5);
  });

  it("gives a nearly square ramp a gore that starts behind the node, and opens the railing there", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 150, z], [x + 250, z], "highway");
    // Nearly square off the highway: its leading kerb meets the highway's behind the node.
    build(state, [x, z], [x - 15, z + 120], "highwayRamp");
    const flat = state.roads;
    const flatNode = [...Array(flat.nodeX.length).keys()].find((n) => flat.nodeX[n] === x && flat.nodeZ[n] === z) ?? -1;
    const flatGore = junctionAt(flat, flatNode)?.gores?.[0];
    expect(flatGore?.open[0]).toBeLessThan(0);
    expect(flatGore?.open[1]).toBeGreaterThan(0);
    expectTiled(flat, x - 30, z - 20, x + 30, z + 40, 0.5);

    // The same off an elevated highway.
    const raised = createBareState(SEED);
    creditMilestones(raised, unlockMilestone("highways") + 1);
    fundCity(raised, 1_000_000_000);
    build(raised, [x - 150, z], [x + 250, z], "highway", undefined, "elevated1");
    build(raised, [x, z], [x - 15, z + 120], "highwayRamp", undefined, "elevated1", "ground");
    const net = raised.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const j = junctionAt(net, node);
    const g = j?.gores?.[0];
    if (!j || !g) throw new Error("no gore");
    // The highway runs on through, uncut, on both halves.
    for (const seg of [j.segs[g.through] ?? -1, j.segs[g.back] ?? -1]) expect(trimAt(j, seg)).toBe(0);
    // No railing top along the highway's kerb on the ramp's side, on either half, inside the opening.
    const surface = buildRoadChunk(net, terrain, chunkAt(x, z), roadSegmentsAt(net, node), [node]).surface.positions;
    const railTop = heightAt(terrain, x, z) + ROAD_LEVELS.elevated1 + ROADS.bridges.railingHeight;
    const hw = roadType("highway").width / 2;
    const dir = Math.sign(segPath(net, j.segs[g.through] ?? 0).leaving(net.segA[j.segs[g.through] ?? 0] === node).dx);
    let inOpening = 0;
    let beside = 0;
    for (let i = 0; i < surface.length; i += 3) {
      const along = ((surface[i] ?? 0) - x) * dir;
      if (Math.abs((surface[i + 2] ?? 0) - (z + hw)) > 0.5 || Math.abs((surface[i + 1] ?? 0) - railTop) > 0.3) continue;
      if (along > g.open[0] + 0.5 && along < g.open[1] - 0.5) inOpening++;
      else if (Math.abs(along) > Math.max(-g.open[0], g.open[1]) + 1 && Math.abs(along) < 40) beside++;
    }
    expect(inOpening).toBe(0);
    expect(beside).toBeGreaterThan(0);
  });

  /** A highway at `level` from x - 150 to x + 250 split at each of `splits`, and ramps built as given, from `level` to the ground. */
  function pieces(level: string, splits: number[], ramps: [from: [number, number], to: [number, number]][]): RoadNetwork {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    const stops = [x - 150, ...splits, x + 250];
    for (let k = 0; k + 1 < stops.length; k++) build(state, [stops[k] ?? 0, z], [stops[k + 1] ?? 0, z], "highway", undefined, level);
    for (const [from, to] of ramps) {
      const off = from[1] === z && from[0] !== to[0] ? [level, "ground"] : ["ground", level];
      build(state, from, to, "highwayRamp", undefined, off[0], off[1]);
    }
    return state.roads;
  }
  const nodeAt = (net: RoadNet, px: number, pz: number) => [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === px && net.nodeZ[n] === pz) ?? -1;

  it("runs a ramp's gore on past a node where the highway only runs on, and opens the next piece's railing", () => {
    // About 34 degrees off a 40 m piece of highway, which runs straight on past its end: the gore needs more than 20 m of it.
    const net = pieces("elevated1", [x + 40], [[[x, z], [x + 150, z + 100]]]);
    const node = nodeAt(net, x, z);
    const j = junctionAt(net, node);
    const g = j?.gores?.[0];
    if (!j || !g) throw new Error("no gore");
    expect(g.open[1]).toBeGreaterThan(20);
    for (const seg of [j.segs[g.through] ?? -1, j.segs[g.back] ?? -1]) expect(trimAt(j, seg)).toBe(0);
    // On the ground, highway, gore and ramp tile it with no gaps or overlaps (a deck's underside would count twice).
    expectTiled(pieces("ground", [x + 40], [[[x, z], [x + 150, z + 100]]]), x - 20, z - 20, x + 60, z + 40, 0.5);
    // No railing top along the highway's south kerb inside the opening, on either piece, and the railing beside it.
    const railTop = heightAt(terrain, x, z) + ROAD_LEVELS.elevated1 + ROADS.bridges.railingHeight;
    const hw = roadType("highway").width / 2;
    let inOpening = 0;
    let beside = 0;
    for (const chunk of allChunks(net).values()) {
      const surface = chunk.surface.positions;
      for (let i = 0; i < surface.length; i += 3) {
        const px = surface[i] ?? 0;
        if (Math.abs((surface[i + 2] ?? 0) - (z + hw)) > 0.5 || Math.abs((surface[i + 1] ?? 0) - railTop) > 0.3) continue;
        if (px > x + g.open[0] + 0.5 && px < x + g.open[1] - 0.5) inOpening++;
        else if (px > x + g.open[1] + 1 && px < x + g.open[1] + 40) beside++;
      }
    }
    expect(inOpening).toBe(0);
    expect(beside).toBeGreaterThan(0);
  });

  it("gives ramps leaving and joining the highway close together on opposite sides a gore each", () => {
    // An off-ramp to the south, and 40 m on an on-ramp from the north-west, whose gores overlap along the highway.
    for (const level of ["elevated1", "ground"]) {
      const net = pieces(level, [], [
        [[x, z], [x + 150, z + 100]],
        [[x - 110, z - 100], [x + 40, z]],
      ]);
      expect(junctionAt(net, nodeAt(net, x, z))?.gores).toHaveLength(1);
      expect(junctionAt(net, nodeAt(net, x + 40, z))?.gores).toHaveLength(1);
      if (level === "ground") expectTiled(net, x - 30, z - 30, x + 70, z + 40, 0.5);
    }
  });

  it("keeps a ramp's gore short of the cut of a next junction that gets the usual junction", () => {
    // Ramp nodes at x and x + 45, and a taper to an avenue at x + 75: the middle junction's ramp toward the taper has no room for its gore.
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    for (const [from, to] of [
      [x - 150, x],
      [x, x + 45],
      [x + 45, x + 75],
    ] as const)
      build(state, [from, z], [to, z], "highway");
    build(state, [x + 75, z], [x + 250, z], "avenue");
    build(state, [x, z], [x + 150, z + 100], "highwayRamp");
    build(state, [x + 45, z], [x - 105, z - 100], "highwayRamp");
    build(state, [x + 45, z], [x + 195, z + 100], "highwayRamp");
    const net = state.roads;
    const b = junctionAt(net, nodeAt(net, x + 45, z));
    expect(b?.gores).toBeUndefined();
    const between = roadSegmentsAt(net, nodeAt(net, x, z)).find((seg) => net.segA[seg] === nodeAt(net, x + 45, z) || net.segB[seg] === nodeAt(net, x + 45, z)) ?? -1;
    const cut = 45 - trimAt(b ?? null, between);
    for (const g of junctionAt(net, nodeAt(net, x, z))?.gores ?? []) expect(g.open[1]).toBeLessThanOrEqual(cut);
  });

  it("leaves ramps whose gores would overlap on one side of the highway to the usual junction", () => {
    // An off-ramp to the south, and 48 m on an on-ramp from the south-west whose gore would cover the same stretch of kerb.
    const same = pieces("ground", [], [
      [[x, z], [x + 150, z + 100]],
      [[x - 102, z + 100], [x + 48, z]],
    ]);
    expect(junctionAt(same, nodeAt(same, x, z))?.gores).toBeUndefined();
    expect(junctionAt(same, nodeAt(same, x + 48, z))?.gores).toBeUndefined();
  });

  it("runs a ramp's gore on past a junction of gores where the highway runs straight through, beside a ramp on the other side", () => {
    // 10 m on, a ramp to the north: the off-ramp's gore to the south runs on past its node.
    const past = pieces("ground", [], [
      [[x, z], [x + 150, z + 100]],
      [[x + 10, z], [x + 160, z - 100]],
    ]);
    const first = junctionAt(past, nodeAt(past, x, z))?.gores ?? [];
    const second = junctionAt(past, nodeAt(past, x + 10, z))?.gores ?? [];
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.open[1]).toBeGreaterThan(10);
    expect(first[0]?.side).not.toBe(second[0]?.side);
  });

  it("runs a ramp's gore on past a short first piece of the ramp, and leaves the piece after it room to climb down", () => {
    // A ramp built in two pieces in line: 14.4 m level with the highway, then down to the ground, where it meets a street.
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 150, z], [x + 250, z], "highway", undefined, "elevated1");
    build(state, [x, z], [x + 12, z + 8], "highwayRamp", undefined, "elevated1");
    build(state, [x + 12, z + 8], [x + 69, z + 46], "highwayRamp", undefined, "elevated1", "ground");
    build(state, [x + 69, z + 46], [x + 69, z + 146]);
    build(state, [x + 69, z + 46], [x - 31, z + 46]);
    const net = state.roads;
    const j = junctionAt(net, nodeAt(net, x, z));
    const g = j?.gores?.[0];
    if (!j || !g || g.next === undefined || g.beyond === undefined) throw new Error("no gore carried past the first piece");
    const first = j.segs[g.branch] ?? -1;
    expect(trimAt(j, first)).toBeCloseTo(Math.hypot(12, 8), 6);
    // The plain node between the pieces cuts the second back as far as the gore runs on, and draws nothing.
    const plain = junctionAt(net, nodeAt(net, x + 12, z + 8));
    expect(trimAt(plain, g.next)).toBeCloseTo(g.beyond, 6);
    expect(plain?.ring).toEqual([]);
    // The junction at the foot takes at most half of what is left, so the climb down is not squeezed to nothing.
    const length = Math.hypot(57, 38);
    const foot = trimAt(junctionAt(net, nodeAt(net, x + 69, z + 46)), g.next);
    expect(foot).toBeLessThanOrEqual((length - g.beyond) / 2 + 1e-6);
  });

  it("runs a ramp's gore on past a node where the ramp kinks by a few degrees, tiling the ground once", () => {
    // About 30 degrees off the highway, then turned 4.5 degrees either way, more than any piece of a template kinks. The
    // gore runs on about 34 m along the ramp: well past the kink, a metre past it, and short of it.
    for (const length of [15, 25, 33, 35, 40]) {
      for (const turn of [0.079, -0.079]) {
        const heading = Math.PI / 6;
        const grid = (v: number) => Math.round(v * 8) / 8;
        const mid: [number, number] = [x + grid(length * Math.cos(heading)), z + grid(length * Math.sin(heading))];
        const end: [number, number] = [mid[0] + grid(90 * Math.cos(heading + turn)), mid[1] + grid(90 * Math.sin(heading + turn))];
        const net = pieces("ground", [], [
          [[x, z], mid],
          [mid, end],
        ]);
        expect(junctionAt(net, nodeAt(net, x, z))?.gores, `kink ${turn} after ${length} m`).toHaveLength(1);
        expectTiled(net, x - 10, z - 20, x + 60, z + 45, 0.4);
      }
    }
  });

  it("joins every ramp of a generated cloverleaf to its highway from the side, at any angle", () => {
    const [cx, cz] = [5500, 1500];
    // Snapping the template's points to the build grid kinks the short straight piece each ramp starts on.
    const heading = (degrees: number, u: number): [number, number] => [Math.round(cx + u * Math.cos((degrees * Math.PI) / 180)), Math.round(cz + u * Math.sin((degrees * Math.PI) / 180))];
    for (const [first, second] of [
      [0, 90],
      [0, 80],
      [23, 103],
      [69, 137],
      [138, 228],
    ] as const) {
      const state = createBareState(SEED);
      creditMilestones(state, unlockMilestone("highways") + 1);
      fundCity(state, 1_000_000_000);
      build(state, heading(first, -600), heading(first, 600), "highway", undefined, "elevated1");
      build(state, heading(second, -600), heading(second, 600), "highway");
      const draft = draftInterchange(state, cx, cz, { template: "cloverleaf" });
      if (!draft.ok) throw new Error(draft.reason);
      for (const item of draft.items) {
        if (item.kind !== "road") throw new Error("a cloverleaf only builds roads");
        const { from, to, control, type, levels } = item;
        build(state, [from.x, from.z], [to.x, to.z], type, control ? [control.x, control.z] : undefined, levels?.[0], levels?.[1]);
      }
      const net = state.roads;
      let joins = 0;
      for (let node = 0; node < net.nodeX.length; node++) {
        if (!liveNode(net, node) || roadSegmentsAt(net, node).length < 3) continue;
        joins++;
        expect(junctionAt(net, node)?.gores, `highways at ${first} and ${second} degrees, node ${node}`).toHaveLength(2);
      }
      expect(joins).toBe(8);
    }
  });

  it("joins the cuts straight across where a curved road meets a short one too sharply for its corner, without tracing its kerb back to the node", () => {
    // An avenue north and south, with a street off its west side 18.4 m south, where it bends, and a curved ramp down from an elevated road coming in from the south-east.
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    const [sx, sz] = [x - 2.875, z + 18.125];
    build(state, [x + 11.125, z - 71.5], [x, z], "avenue");
    build(state, [x, z], [sx, sz], "avenue");
    build(state, [sx, sz], [sx - 100, sz]);
    build(state, [sx, sz], [sx - 15.5, sz + 98], "avenue");
    build(state, [x + 30.5, z + 41.5], [x, z], "highwayRamp", [x + 17.75, z + 21.875], "elevated1", "ground");
    const net = state.roads;
    const node = nodeAt(net, x, z);
    const j = junctionAt(net, node);
    const south = roadSegmentsAt(net, node).find((seg) => net.segA[seg] === nodeAt(net, sx, sz) || net.segB[seg] === nodeAt(net, sx, sz)) ?? -1;
    // The short avenue is shared with the junction at its other end, neither cut lying over the other.
    const length = Math.hypot(2.875, 18.125);
    const cut = trimAt(j, south);
    expect(cut).toBeGreaterThan(length / 2 - 1e-6);
    expect(cut + trimAt(junctionAt(net, nodeAt(net, sx, sz)), south)).toBeLessThan(length + 1e-6);
    // No point of the ring lies inside the avenue's end, between its cut and the node.
    const [dx, dz] = [-2.875 / length, 18.125 / length];
    const half = roadType("avenue").width / 2;
    const ring = j?.ring ?? [];
    for (let k = 0; k + 1 < ring.length; k += 2) {
      const [px, pz] = [(ring[k] ?? 0) - x, (ring[k + 1] ?? 0) - z];
      const along = px * dx + pz * dz;
      const across = Math.abs(px * dz - pz * dx);
      expect(along > 1e-6 && along < cut - 1e-6 && across < half - 1e-6).toBe(false);
    }
  });

  it("keeps a usual junction to half the highway's run on to a junction of gores past a node where it only runs on", () => {
    // A highway from a sharp corner 100 m west, split 10 m short of a ramp's node: the corner wants more than half of the 110 m run.
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 100, z], [x - 10, z], "highway");
    build(state, [x - 10, z], [x, z], "highway");
    build(state, [x, z], [x + 300, z], "highway");
    build(state, [x - 100, z], [x + 73, z - 100], "highway");
    build(state, [x, z], [x + 150, z + 100], "highwayRamp");
    const net = state.roads;
    const u = junctionAt(net, nodeAt(net, x - 100, z));
    const a = roadSegmentsAt(net, nodeAt(net, x - 100, z)).find((seg) => net.segA[seg] === nodeAt(net, x - 10, z) || net.segB[seg] === nodeAt(net, x - 10, z)) ?? -1;
    expect(trimAt(u, a)).toBeLessThanOrEqual(55 + 1e-6);
    expect(junctionAt(net, nodeAt(net, x, z))?.gores).toHaveLength(1);
  });

  it("cuts a ramp back past the middle of its first piece where the piece after it runs on in line", () => {
    // A highway that ends where two ramps leave it, one on in line and one off to the south in two pieces, the first 27.3 m.
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 150, z], [x, z], "highway", undefined, "elevated1");
    build(state, [x, z], [x + 150, z], "highwayRamp", undefined, "elevated1");
    build(state, [x, z], [x + 4, z + 27], "highwayRamp", undefined, "elevated1");
    build(state, [x + 4, z + 27], [x + 20, z + 135], "highwayRamp", undefined, "elevated1");
    const net = state.roads;
    const j = junctionAt(net, nodeAt(net, x, z));
    const south = roadSegmentsAt(net, nodeAt(net, x, z)).find((seg) => net.segA[seg] === nodeAt(net, x + 4, z + 27) || net.segB[seg] === nodeAt(net, x + 4, z + 27)) ?? -1;
    // Its kerb clears the highway's 15 m half width only past the middle of the piece.
    expect(trimAt(j, south)).toBeGreaterThan(Math.hypot(4, 27) / 2);
    expect(trimAt(j, south)).toBeLessThanOrEqual(Math.hypot(4, 27));
    // No kerb runs back across the highway's end: no point of the ring lies inside it, between its cut and the node.
    const highway = roadSegmentsAt(net, nodeAt(net, x, z)).find((seg) => net.segType[seg] === roadTypeIndex("highway")) ?? -1;
    const cut = trimAt(j, highway);
    const half = roadType("highway").width / 2;
    const ring = j?.ring ?? [];
    for (let k = 0; k + 1 < ring.length; k += 2) {
      const [px, pz] = [ring[k] ?? 0, ring[k + 1] ?? 0];
      expect(px > x - cut + 1e-6 && px < x - 1e-6 && Math.abs(pz - z) < half - 1e-6).toBe(false);
    }
  });

  it("meets a ramp from the side where the highway bends past a plain bend's limit, on either side of the bend", () => {
    // A highway bent about 23 degrees at the node, more than `maxBend`, as where it forks. On the ground, where no railing stands over a kerb.
    const [cx, cz] = [4750, 7235];
    for (const ramp of [
      [cx - 150, cz - 250],
      [cx + 150, cz + 250],
    ] as [number, number][]) {
      const state = createBareState(SEED);
      creditMilestones(state, unlockMilestone("highways") + 1);
      fundCity(state, 1_000_000_000);
      build(state, [cx - 250, cz + 50], [cx, cz], "highway");
      build(state, [cx, cz], [cx + 250, cz + 50], "highway");
      build(state, ramp, [cx, cz], "highwayRamp");
      const net = state.roads;
      const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === cx && net.nodeZ[n] === cz) ?? -1;
      const j = junctionAt(net, node);
      expect(j?.gores).toHaveLength(1);
      expect(j?.bend).toBeDefined();
      expectTiled(net, cx - 25, cz - 25, cx + 40, cz + 40, 0.5);
    }
  });

  it("meets a two-lane ramp of the player's own from the side, as the built-in ramp", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    const made = submit(state, { seq: ++seq, playerId: "p1", type: "CreateRoadType", payload: { name: "Highway ramp 2 lane", class: "small", slots: ["shoulder", "rampLane-forward", "rampLane-forward", "shoulder"] } });
    if (!made.ok) throw new Error(made.reason);
    step(state);
    build(state, [x - 150, z], [x + 250, z], "highway");
    build(state, [x, z], [x + 150, z + 100], "custom:1");
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const j = junctionAt(net, node);
    expect(j?.gores).toHaveLength(1);
    for (const seg of j?.segs ?? []) if (net.segType[seg] === roadTypeIndex("highway")) expect(trimAt(j, seg)).toBe(0);
    expectTiled(net, x - 20, z - 20, x + 60, z + 40, 0.5);
  });

  it("runs a ramp's gore on over several short pieces past plain nodes, cutting each back to where it clears the highway", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 150, z], [x + 250, z], "highway");
    // A ramp drawn as three pieces of 10 m, then one long one, at about 37 degrees, in line: its gore needs 28 m.
    const along = (d: number): [number, number] => [x + (4 * d) / 5, z + (3 * d) / 5];
    build(state, along(0), along(10), "highwayRamp");
    build(state, along(10), along(20), "highwayRamp");
    build(state, along(20), along(30), "highwayRamp");
    build(state, along(30), along(180), "highwayRamp");
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const g = junctionAt(net, node)?.gores?.[0];
    expect(g?.next).toBeDefined();
    expect(g?.over).toHaveLength(1);
    expect(g?.beyond ?? 0).toBeCloseTo(8, 3);
    expectTiled(net, x - 20, z - 20, x + 70, z + 50, 0.5);
  });

  it("runs a one-way highway on through the best-aligned of two roads its width at a fork, and the other leaves from its side", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    const made = submit(state, { seq: ++seq, playerId: "p1", type: "CreateRoadType", payload: { name: "Highway ramp 2 lane", class: "small", slots: ["shoulder", "rampLane-forward", "rampLane-forward", "shoulder"] } });
    if (!made.ok) throw new Error(made.reason);
    step(state);
    // All three 12 m wide: a one-way highway splitting into a ramp nearly in line and a two-lane ramp of one's own at about 34 degrees.
    build(state, [x - 150, z], [x, z], "highwayOneWay");
    build(state, [x, z], [x + 200, z + 10], "highwayRamp");
    build(state, [x, z], [x + 150, z + 100], "custom:1");
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const j = junctionAt(net, node);
    expect(j?.gores).toHaveLength(1);
    const g = j?.gores?.[0];
    // The two-lane ramp leaves; the one-way highway and the ramp in line with it run through.
    expect(roadTypeNamed(net, "custom:1").index).toBe(net.segType[j?.segs[g?.branch ?? -1] ?? -1]);
    // The ramp's verge on the gore's side is asphalt along the opening, so traffic leaving crosses no strip of grass.
    const ramp = j?.segs.find((q) => net.segType[q] === roadTypeIndex("highwayRamp")) ?? -1;
    const { positions, colors } = buildRoadChunk(net, terrain, chunkAt(x + 10, z + 2), [ramp], []).surface;
    const grass = linearRgb(bandHex("verge", ROADS.surface["highwayRamp"] ?? 0));
    const f = segPath(net, ramp);
    const along = Math.max(0, g?.open[0] ?? 0) + 2;
    const pt = f.frame(along);
    let near = 0;
    for (let i = 0; i < positions.length; i += 3) {
      const dx = (positions[i] ?? 0) - pt.x;
      const dz = (positions[i + 2] ?? 0) - pt.z;
      const across = dx * pt.nx + dz * pt.nz;
      if (Math.abs(dx * -pt.nz + dz * pt.nx) < 3 && across * (g?.side ?? 1) > 0 && Math.abs(across) > f.half - 1.6) {
        if (grass.every((c, k) => Math.abs((colors[i + k] ?? 0) - c) < 1e-6)) near++;
      }
    }
    expect(near).toBe(0);
    expectTiled(net, x - 20, z - 20, x + 60, z + 40, 0.5);
  });

  it("draws a fork of equal-width one-way roads once over, whatever it bends by, and opens the side a gore leaves", () => {
    // The angles of the road run on through and of the one leaving, off the way the highway comes in.
    for (const [through, leaves] of [
      [0.1, 0.6],
      [0.15, 0.7],
      [0.2, 1.2],
      [0.3, 0.8],
      [-0.3, 0.5],
      [0, Math.PI / 2],
    ] as const) {
      const state = createBareState(SEED);
      creditMilestones(state, unlockMilestone("highways") + 1);
      fundCity(state, 1_000_000_000);
      const out = (angle: number): [number, number] => [x + 150 * Math.cos(angle), z + 150 * Math.sin(angle)];
      build(state, [x - 150, z], [x, z], "highwayOneWay");
      build(state, [x, z], out(through), "highwayRamp");
      build(state, [x, z], out(leaves), "highwayRamp");
      const net = state.roads;
      const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
      for (const g of junctionAt(net, node)?.gores ?? []) expect(g.open[1]).toBeGreaterThan(g.open[0]);
      expectTiled(net, x - 20, z - 20, x + 60, z + 50, 0.5);
    }
  });

  it("keeps the usual junction where a one-way road ends at two that both leave it square", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 100, z], [x, z], "highwayOneWay");
    build(state, [x, z], [x, z + 100], "highwayOneWay");
    build(state, [x, z], [x, z - 100], "highwayOneWay");
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    expect(junctionAt(net, node)?.gores).toBeUndefined();
  });

  it("keeps a ramp level while a road leaves its side, with no wall between the two, then takes it down to the ground", () => {
    // The sim takes the ramp down as steeply as it may at its far end, so its slope starts 7 m and 13 m from the node, inside the gore.
    for (const length of [54, 60]) {
      const state = createBareState(SEED);
      creditMilestones(state, unlockMilestone("highways") + 1);
      fundCity(state, 1_000_000_000);
      build(state, [x - 150, z], [x, z], "highwayOneWay", undefined, "elevated1");
      build(state, [x, z], [x + length, z], "highwayRamp", undefined, "elevated1", "ground");
      build(state, [x, z], [x + 150, z + 100], "highwayRamp", undefined, "elevated1");
      const net = state.roads;
      const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
      const gores = junctionAt(net, node)?.gores ?? [];
      expect(gores).toHaveLength(1);
      const end = gores[0]?.open[1] ?? 0;
      const ramp = [...Array(net.segFlags.length).keys()].find((q) => net.segLevelA[q] !== net.segLevelB[q]) ?? -1;
      const f = segPath(net, ramp);
      const start = f.ax - x;
      expect(end).toBeGreaterThan(start + 5);
      const deckAt = roadHeightAlong(net, terrain, f, bridgeDeckLevel(terrain.waterLevel));
      const lift = (t: number) => {
        const p = f.point(t);
        return deckAt(t) - heightAt(terrain, p.x, p.z);
      };
      for (let t = 0; t <= end - start; t += 1) expect(lift(t)).toBeCloseTo(levelOffset(LEVEL_ELEVATED_1), 5);
      expect(lift(f.length)).toBeCloseTo(0, 5);
      for (let t = 1; t <= f.length; t += 1) expect(lift(t - 1) - lift(t)).toBeLessThanOrEqual(ROADS.gores.maxGrade + 1e-6);
      // No concrete between the two decks: nothing upright in the wall's colour along the kerb they share, clear of the opening's ends
      // and above the slab.
      const concrete = linearRgb(ROADS.bridges.railing);
      const { positions, normals, colors } = buildRoadChunk(net, terrain, chunkAt(x + end / 2, z + 6), [...Array(net.segFlags.length).keys()], [node]).surface;
      let walls = 0;
      for (let i = 0; i < positions.length; i += 3) {
        if (Math.abs(normals[i + 1] ?? 0) < 0.1 && Math.abs((positions[i + 2] ?? 0) - (z + f.half)) < 0.05 && (positions[i] ?? 0) > x + 1 && (positions[i] ?? 0) < x + end - 1 && (positions[i + 1] ?? 0) > heightAt(terrain, positions[i] ?? 0, z) + levelOffset(LEVEL_ELEVATED_1) - ROADS.bridges.deckDepth / 2 && concrete.every((c, k) => Math.abs((colors[i + k] ?? 0) - c) < 1e-6)) walls++;
      }
      expect(walls).toBe(0);
    }
  });

  it("colours a road type of the player's own as the built-in type of its kind", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    const rows: [string, string, string[]][] = [
      ["Ramp 2", "small", ["shoulder", "rampLane-forward", "rampLane-forward", "shoulder"]],
      ["Narrow highway", "medium", ["shoulder", "highwayLane-backward", "highwayLane-backward", "highwayLane-forward", "highwayLane-forward", "shoulder"]],
      ["Lane", "small", ["sidewalk", "lane-backward", "lane-forward", "sidewalk"]],
      ["Wide one-way", "medium", ["sidewalk", "lane-forward", "lane-forward", "lane-forward", "lane-forward", "sidewalk"]],
    ];
    for (const [name, cls, slots] of rows) {
      const made = submit(state, { seq: ++seq, playerId: "p1", type: "CreateRoadType", payload: { name, class: cls, slots } });
      if (!made.ok) throw new Error(made.reason);
      step(state);
    }
    const hex = (id: string) => surfaceHex(roadTypeNamed(state.roads, id));
    expect(hex("custom:1")).toBe(ROADS.surface["highwayRamp"]);
    expect(hex("custom:2")).toBe(ROADS.surface["highway"]);
    expect(hex("custom:3")).toBe(ROADS.surface["street"]);
    expect(hex("custom:4")).toBe(ROADS.surface["oneWay"]);
  });

  it("meets each road's deck at its cut on a raised usual junction, with railings round its kerbs", () => {
    // An elevated highway bent sharply at the node, about 56 degrees, past `maxForkBend`, which gets no gore, on ground that is not flat.
    const [cx, cz] = [4750, 7235];
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [cx - 250, cz + 50], [cx, cz], "highway", undefined, "elevated1");
    build(state, [cx, cz], [cx + 200, cz + 200], "highway", undefined, "elevated1");
    build(state, [cx - 150, cz - 250], [cx, cz], "highwayRamp", undefined, "ground", "elevated1");
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === cx && net.nodeZ[n] === cz) ?? -1;
    const j = junctionAt(net, node);
    if (!j) throw new Error("no junction");
    expect(j.gores).toBeUndefined();
    const p = buildRoadChunk(net, terrain, chunkAt(cx, cz), roadSegmentsAt(net, node), [node]).surface.positions;
    const ysAt = (px: number, pz: number) => {
      const out: number[] = [];
      for (let i = 0; i < p.length; i += 3) if (Math.abs((p[i] ?? 0) - px) < 2e-3 && Math.abs((p[i + 2] ?? 0) - pz) < 2e-3) out.push(p[i + 1] ?? 0);
      return out;
    };
    let steps = 0;
    for (const [k, seg] of j.segs.entries()) {
      const f = segPath(net, seg);
      const fromA = net.segA[seg] === node;
      const t = fromA ? (j.trims[k] ?? 0) : f.length - (j.trims[k] ?? 0);
      const fr = f.frame(t);
      const deck = heightAt(terrain, fr.x, fr.z) + ROAD_LEVELS.elevated1;
      // The ground under the cut is not the ground under the node, or this would prove nothing.
      steps = Math.max(steps, Math.abs(deck - (heightAt(terrain, cx, cz) + ROAD_LEVELS.elevated1)));
      for (const side of [1, -1]) {
        const ys = ysAt(fr.x + fr.nx * f.half * side, fr.z + fr.nz * f.half * side);
        // The strip's corner and the junction's, at the deck's height.
        expect(ys.filter((y) => Math.abs(y - deck) < 1e-3).length).toBeGreaterThanOrEqual(2);
      }
    }
    expect(steps).toBeGreaterThan(0.05);
    // A railing top over every kerb corner of the junction.
    for (const kerb of j.kerbs) {
      for (let k = 2; k + 2 < kerb.length; k += 2) {
        const kx = kerb[k] ?? 0;
        const kz = kerb[k + 1] ?? 0;
        let top = false;
        for (let i = 0; i < p.length; i += 3) if (Math.hypot((p[i] ?? 0) - kx, (p[i + 2] ?? 0) - kz) < 0.5 && (p[i + 1] ?? 0) > heightAt(terrain, cx, cz) + ROAD_LEVELS.elevated1 + ROADS.bridges.railingHeight - 1) top = true;
        expect(top).toBe(true);
      }
    }
  });

  it("meets a narrow road's deck and the wide road's at each cut corner on a raised junction", () => {
    const [cx, cz] = [4750, 7235];
    const state = createBareState(SEED);
    fundCity(state, 1_000_000_000);
    build(state, [cx - 200, cz], [cx + 200, cz], "avenue", undefined, "elevated1");
    // About 50 degrees off the avenue, so the avenue's cut corners project far onto the street.
    build(state, [cx, cz], [cx + 100, cz - 120], "street", undefined, "elevated1");
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === cx && net.nodeZ[n] === cz) ?? -1;
    const j = junctionAt(net, node);
    if (!j || j.ring.length === 0) throw new Error("no junction polygon");
    const p = buildRoadChunk(net, terrain, chunkAt(cx, cz), roadSegmentsAt(net, node), [node]).surface.positions;
    for (const [k, seg] of j.segs.entries()) {
      const f = segPath(net, seg);
      const t = net.segA[seg] === node ? (j.trims[k] ?? 0) : f.length - (j.trims[k] ?? 0);
      const fr = f.frame(t);
      const deck = heightAt(terrain, fr.x, fr.z) + ROAD_LEVELS.elevated1;
      for (const side of [1, -1]) {
        const qx = fr.x + fr.nx * f.half * side;
        const qz = fr.z + fr.nz * f.half * side;
        const near: number[] = [];
        for (let i = 0; i < p.length; i += 3) if (Math.abs((p[i] ?? 0) - qx) < 2e-3 && Math.abs((p[i + 2] ?? 0) - qz) < 2e-3 && (p[i + 1] ?? 0) > deck - 0.5 && (p[i + 1] ?? 0) < deck + 0.5) near.push(p[i + 1] ?? 0);
        expect(near.length).toBeGreaterThanOrEqual(2);
        for (const y of near) expect(Math.abs(y - deck)).toBeLessThan(1e-3);
      }
    }
  });

  /** A highway curving north through the flat square, and a ramp leaving its apex at (x, z - 30) to the south (1) or north (-1), at `level`. */
  function curvedDiverge(toward: number, level = "ground", reach = 200, bow = 60): { net: RoadNetwork; node: number; ramp: number } {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    // The radius at the apex is reach squared over bow: about 330 m by default, where the highway turns about 33 degrees over its 400 m.
    build(state, [x - reach, z], [x + reach, z], "highway", [x, z - bow], level);
    build(state, [x, z - bow / 2], [x + 150, z - bow / 2 + 100 * toward], "highwayRamp", undefined, level);
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => Math.hypot((net.nodeX[n] ?? 0) - x, (net.nodeZ[n] ?? 0) - (z - bow / 2)) < 0.01) ?? -1;
    const ramp = roadSegmentsAt(net, node).find((s) => net.segType[s] === roadTypeIndex("highwayRamp")) ?? -1;
    return { net, node, ramp };
  }

  it("runs a curved highway on through the node and follows its kerb along the gore, on either side of the curve", () => {
    for (const toward of [1, -1]) {
      const { net, node, ramp } = curvedDiverge(toward);
      const j = junctionAt(net, node);
      const g = j?.gores?.[0];
      if (!j || !g) throw new Error(`no gore ${toward > 0 ? "inside" : "outside"} the curve`);
      expect(j.gores).toHaveLength(1);
      for (const seg of j.segs) if (seg !== ramp) expect(trimAt(j, seg)).toBe(0);
      expect(segPath(net, j.segs[g.through] ?? 0).curved).toBe(true);
      // Every point along the kerb lies on the highway's kerb, as do the gore's tip and the cut's far corner.
      expect(g.kerb.length).toBeGreaterThan(2);
      const hw = roadType("highway").width / 2;
      const offKerb = (px: number, pz: number) => {
        let best = Infinity;
        for (const seg of [j.segs[g.through] ?? 0, j.segs[g.back] ?? 0]) {
          const f = segPath(net, seg);
          for (let s = 0; s <= f.length; s += 0.01) {
            const c = f.point(s);
            best = Math.min(best, Math.abs(Math.hypot(c.x - px, c.z - pz) - hw));
          }
        }
        return best;
      };
      const tip = g.points.slice(0, 2);
      const far = g.points.slice(-2);
      for (const [px, pz] of [tip, far, ...g.kerb.flatMap((_, k) => (k % 2 === 0 ? [g.kerb.slice(k, k + 2)] : []))]) expect(offKerb(px ?? 0, pz ?? 0)).toBeLessThan(0.02);
      // Highway, gore and ramp tile the ground with no gaps or overlaps.
      expectTiled(net, x - 20, z - 50, x + 60, z - 10, 0.5);
      expectTiled(net, x - 20, z - 30 + (toward > 0 ? 0 : -40), x + 60, z - 30 + (toward > 0 ? 40 : 0), 0.5);
    }
  });

  it("keeps the painted gore's chevrons behind the highway's edge line on either side of a curve (#828)", () => {
    for (const toward of [1, -1]) {
      const { net, node } = curvedDiverge(toward);
      const j = junctionAt(net, node);
      const g = j?.gores?.[0];
      if (!j || !g) throw new Error("no gore");
      const outline = goreOutline(net, j, g);
      if (!outline) throw new Error("no painted gore");
      const arms = goreChevrons(outline);
      expect(arms.length).toBeGreaterThan(0);
      // The edge line lies this far from the highway's centre line; no chevron reaches nearer it, into the lanes.
      const line = roadType("highway").width / 2 - (roadType("highway").width / 2 - highwayEdge());
      const fromCentre = (px: number, pz: number) => {
        let best = Infinity;
        for (const seg of [j.segs[g.through] ?? 0, j.segs[g.back] ?? 0]) {
          const f = segPath(net, seg);
          for (let s = 0; s <= f.length; s += 0.05) {
            const c = f.point(s);
            best = Math.min(best, Math.hypot(c.x - px, c.z - pz));
          }
        }
        return best;
      };
      for (const [a, b] of arms) for (const q of [a, b]) expect(fromCentre(q.x, q.z)).toBeGreaterThan(line - 0.05);
    }
  });

  it("lays the painted gore on the decks where a ramp leaves an elevated highway (#828)", () => {
    const { net, node } = curvedDiverge(1, "elevated1");
    const chunk = buildRoadChunk(net, terrain, chunkAt(x, z - 30), roadSegmentsAt(net, node), [node]);
    const j = junctionAt(net, node);
    const g = j?.gores?.[0];
    if (!j || !g) throw new Error("no gore");
    const outline = goreOutline(net, j, g);
    if (!outline) throw new Error("no painted gore");
    // The road's top faces: the surface triangles facing up, near the deck's height.
    const deck = heightAt(terrain, x, z) + ROAD_LEVELS.elevated1;
    const { positions: sp, indices: si } = chunk.surface;
    const tops: number[][] = [];
    for (let k = 0; k < si.length; k += 3) {
      const t = [0, 1, 2].flatMap((v) => [sp[(si[k + v] ?? 0) * 3] ?? 0, sp[(si[k + v] ?? 0) * 3 + 1] ?? 0, sp[(si[k + v] ?? 0) * 3 + 2] ?? 0]);
      if ([t[1], t[4], t[7]].every((y) => Math.abs((y ?? 0) - deck) < 3)) tops.push(t);
    }
    const surfaceAt = (px: number, pz: number): number | undefined => {
      for (const t of tops) {
        const [ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0, cx = 0, cy = 0, cz = 0] = t;
        const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
        if (Math.abs(d) < 1e-9) continue;
        const wa = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / d;
        const wb = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / d;
        if (wa < -1e-6 || wb < -1e-6 || 1 - wa - wb < -1e-6) continue;
        return wa * ay + wb * by + (1 - wa - wb) * cy;
      }
      return undefined;
    };
    // Each chevron's middle is painted just over the deck under it.
    const { positions: mp, indices: mi } = chunk.markings;
    let checked = 0;
    for (const [a, b] of goreChevrons(outline)) {
      const mx = (a.x + b.x) / 2;
      const mz = (a.z + b.z) / 2;
      const under = surfaceAt(mx, mz);
      if (under === undefined) continue;
      for (let k = 0; k < mi.length; k += 3) {
        const v = [0, 1, 2].map((q) => mi[k + q] ?? 0);
        if (!inside(v.flatMap((q) => [mp[q * 3] ?? 0, mp[q * 3 + 2] ?? 0]), mx, mz)) continue;
        const y = v.reduce((sum, q) => sum + (mp[q * 3 + 1] ?? 0), 0) / 3;
        expect(Math.abs(y - under - ROADS.markingLift)).toBeLessThan(0.1);
        checked++;
        break;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("keeps the gore off the highway's lanes on the outside of a tight curve", () => {
    // About a 62 m radius at the apex, (x, z - 80), and the ramp leaving it to the north, the outside.
    const { net, node } = curvedDiverge(-1, "ground", 100, 160);
    const g = junctionAt(net, node)?.gores?.[0];
    if (!g) throw new Error("no gore");
    expect(g.kerb.length).toBeGreaterThan(2);
    expectTiled(net, x - 25, z - 130, x + 45, z - 60, 0.2);
  });

  it("opens a curved elevated highway's railing for a ramp leaving it", () => {
    const { net, node } = curvedDiverge(1, "elevated1");
    const j = junctionAt(net, node);
    const g = j?.gores?.[0];
    if (!j || !g) throw new Error("no gore");
    const surface = buildRoadChunk(net, terrain, chunkAt(x, z - 30), roadSegmentsAt(net, node), [node]).surface.positions;
    const railTop = heightAt(terrain, x, z) + ROAD_LEVELS.elevated1 + ROADS.bridges.railingHeight;
    const hw = roadType("highway").width / 2;
    const through = segPath(net, j.segs[g.through] ?? 0);
    const fromA = net.segA[j.segs[g.through] ?? 0] === node;
    let inOpening = 0;
    let beside = 0;
    // Along the highway's kerb on the ramp's side, from the node.
    for (let u = 0.5; u < 40; u += 0.5) {
      const f = through.frame(fromA ? u : through.length - u);
      const s = (fromA ? 1 : -1) * g.side;
      const kx = f.x + f.nx * hw * s;
      const kz = f.z + f.nz * hw * s;
      let top = false;
      for (let i = 0; i < surface.length; i += 3) if (Math.hypot((surface[i] ?? 0) - kx, (surface[i + 2] ?? 0) - kz) < 0.6 && Math.abs((surface[i + 1] ?? 0) - railTop) < 0.3) top = true;
      if (u > g.open[0] + 1 && u < g.open[1] - 1) inOpening += top ? 1 : 0;
      else if (u > g.open[1] + 1 && top) beside++;
    }
    expect(inOpening).toBe(0);
    expect(beside).toBeGreaterThan(0);
  });

  it("leaves two ramps whose gores would share one kerb of the highway to the usual junction", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 150, z], [x + 250, z], "highway");
    // 75 and 105 degrees off the highway, both to the south: their gores meet over the node.
    build(state, [x, z], [x + 32, z + 120], "highwayRamp");
    build(state, [x, z], [x - 32, z + 120], "highwayRamp");
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    expect(junctionAt(net, node)?.gores).toBeUndefined();
  });

  it("draws a highway's median in concrete and a ramp's verges in grass, from their rows of slots, and colours only the asphalt for traffic", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    // Both run east, so +z is right of A to B.
    build(state, [x - 100, z], [x + 100, z], "highway");
    build(state, [x - 100, z + 60], [x + 100, z + 60], "highwayRamp");
    const { positions: p, colors, segs } = buildRoadChunk(state.roads, terrain, chunkAt(x, z), [0, 1], []).surface;
    const median = linearRgb(ROADS.strips.median);
    const verge = linearRgb(ROADS.strips.verge);
    const is = (i: number, c: readonly number[]) => c.every((v, k) => Math.abs((colors[i * 3 + k] ?? 0) - v) < 1e-6);
    const across = (i: number, z0: number) => (p[i * 3 + 2] ?? 0) - z0;
    let medians = 0;
    let verges = 0;
    for (let i = 0; i < p.length / 3; i++) {
      const onHighway = Math.abs(across(i, z)) <= 12 + 1e-3;
      if (is(i, median)) {
        medians++;
        // The median's slot, 3 m on the centre line, and no traffic colour.
        expect(onHighway && Math.abs(Math.abs(across(i, z)) - 1.5) < 1e-3).toBe(true);
        expect(segs[i]).toBe(-1);
      } else if (is(i, verge)) {
        verges++;
        // A half slot of grass at each edge of the 12 m ramp.
        const o = Math.abs(across(i, z + 60));
        expect(Math.abs(o - 4.5) < 1e-3 || Math.abs(o - 6) < 1e-3).toBe(true);
        expect(segs[i]).toBe(-1);
      } else expect(segs[i]).toBeGreaterThanOrEqual(0);
    }
    expect(medians).toBeGreaterThan(0);
    expect(verges).toBeGreaterThan(0);
  });

  it("paints bay marks across a parking lane every kerb slot from node A, and none on a road with no parking", () => {
    const state = createBareState(SEED);
    const made = submit(state, { seq: ++seq, playerId: "p1", type: "CreateRoadType", payload: { name: "Boulevard", class: "medium", slots: ["sidewalk", "parking", "lane-backward", "lane-forward", "parking", "sidewalk"] } });
    if (!made.ok) throw new Error(made.reason);
    step(state);
    build(state, [x - 100, z], [x + 100, z], "custom:1");
    build(state, [x - 100, z + 60], [x + 100, z + 60], "street");
    const { positions: p, colors, indices } = buildRoadChunk(state.roads, terrain, chunkAt(x, z), [0, 1], []).markings;
    const white = linearRgb(ROADS.markings.white);
    const slot = STREET_PROPS.parked.kerbSlot;
    /** Painted quads short along the road and as wide as a parking row, by the x of their middle and the z of each edge. */
    const marks: { x: number; z0: number; z1: number }[] = [];
    for (let k = 0; k + 5 < indices.length; k += 6) {
      const vs = [0, 1, 2, 3, 4, 5].map((v) => indices[k + v] ?? 0);
      if (!vs.every((v) => white.every((c, i) => Math.abs((colors[v * 3 + i] ?? 0) - c) < 1e-6))) continue;
      const xs = vs.map((v) => p[v * 3] ?? 0);
      const zs = vs.map((v) => p[v * 3 + 2] ?? 0);
      const along = Math.max(...xs) - Math.min(...xs);
      const across = Math.max(...zs) - Math.min(...zs);
      if (along < 0.5 && Math.abs(across - 3) < 1e-3) marks.push({ x: (Math.max(...xs) + Math.min(...xs)) / 2, z0: Math.min(...zs), z1: Math.max(...zs) });
    }
    expect(marks.length).toBeGreaterThan(10);
    for (const m of marks) {
      // Across the boulevard's parking rows, 3 to 6 m either side of its centre line; none on the street.
      expect(Math.abs(Math.abs((m.z0 + m.z1) / 2 - z) - 4.5)).toBeLessThan(1e-3);
      // Each is centred a whole number of slots from node A.
      const t = m.x - (x - 100);
      expect(Math.abs(t / slot - Math.round(t / slot))).toBeLessThan(1e-3);
    }
    expect(new Set(marks.map((m) => Math.sign((m.z0 + m.z1) / 2 - z))).size).toBe(2);
  });

  it("paints a highway ramp's yellow edge line on the left of its traffic and the white one on its right", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    // Drawn eastward, so it runs east: its left is north (-z), its right south (+z).
    build(state, [x - 100, z], [x + 100, z], "highwayRamp");
    const { positions: p, colors } = buildRoadChunk(state.roads, terrain, chunkAt(x, z), [0], []).markings;
    // The ramp's lane is 3 m wide between its shoulders (M5.6-03).
    const edge = ROAD_WIDTH_CLASSES.slotWidth / 2 + ROADS.markings.width / 2;
    const yellow = linearRgb(ROADS.markings.yellow);
    const colourNear = (pz: number) => {
      for (let i = 0; i < p.length / 3; i++) if (Math.abs((p[i * 3 + 2] ?? 0) - pz) < 0.2 && Math.abs((p[i * 3] ?? 0) - x) < 30) return [colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]];
      return null;
    };
    const isYellow = (c: (number | undefined)[] | null) => c !== null && c.every((v, k) => Math.abs((v ?? 0) - (yellow[k] ?? 0)) < 1e-3);
    expect(isYellow(colourNear(z - edge))).toBe(true);
    expect(isYellow(colourNear(z + edge))).toBe(false);
    expect(colourNear(z + edge)).not.toBeNull();
  });

  it("gives two ramps leaving on either side in nearly one line a gore each, not a crossing", () => {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 150, z], [x + 250, z], "highway");
    // About 34 degrees off the highway to the south-east and 45 to the north-west: 11 degrees off one line.
    build(state, [x, z], [x + 150, z + 100], "highwayRamp");
    build(state, [x, z], [x - 100, z - 100], "highwayRamp");
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    expect(junctionAt(net, node)?.gores).toHaveLength(2);
  });

  it("keeps the usual junction where a road crosses the highway's line or no road runs through", () => {
    // Two highways crossing at one level stand only in a city saved before M5.6-14.
    const net = sameLevelCrossing().roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    expect(junctionAt(net, node)?.gores).toBeUndefined();
  });

  /** A highway from the west to the node and on from it, bent there by `drop` metres over 250, with a ramp off it to the south when `ramp`. */
  function bent(drop: number, level: string, ramp: boolean): { net: RoadNetwork; node: number } {
    const state = createBareState(SEED);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    build(state, [x - 250, z], [x, z], "highway", undefined, level);
    build(state, [x, z], [x + 250, z - drop], "highway", undefined, level);
    if (ramp) build(state, [x, z], [x + 150, z + 100], "highwayRamp", undefined, level, level);
    const net = state.roads;
    const node = [...Array(net.nodeX.length).keys()].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    return { net, node };
  }

  it("runs a highway bent where two of its pieces meet on through the node, with a ramp leaving across a gore", () => {
    // About 3 degrees, as the road tool's pieces meet.
    const { net, node } = bent(13, "ground", true);
    const j = junctionAt(net, node);
    expect(j?.gores).toHaveLength(1);
    expect(j?.bend).toBeDefined();
    // Each half is cut back only to where its inner kerbs meet, well under a metre.
    for (const i of j?.bend?.through ?? []) expect(j?.trims[i] ?? 99).toBeLessThan(1);
    expectTiled(net, x - 20, z - 30, x + 60, z + 40, 0.5);
  });

  it("mitres a bend in a highway, carrying its solid lines across and covering the outside of the bend once", () => {
    // About 10 degrees.
    const { net, node } = bent(44, "ground", false);
    const j = junctionAt(net, node);
    expect(j?.gores).toEqual([]);
    expect(j?.bend).toBeDefined();
    expectTiled(net, x - 30, z - 30, x + 30, z + 30, 0.5);
    const tris: number[][] = [];
    // The node lies on a chunk line: the halves are drawn in the chunks on either side of it.
    for (const chunk of new Set([chunkAt(x - 5, z + 5), chunkAt(x + 5, z - 5)])) {
      const { positions: p, indices } = buildRoadChunk(net, terrain, chunk, roadSegmentsAt(net, node), [node]).markings;
      for (let k = 0; k < indices.length; k += 3) tris.push([0, 1, 2].flatMap((v) => [p[(indices[k + v] ?? 0) * 3] ?? 0, p[(indices[k + v] ?? 0) * 3 + 2] ?? 0]));
    }
    // The yellow lines either side of the median, and the white ones by the shoulders (M5.6-03).
    const yellow = ROAD_WIDTH_CLASSES.slotWidth / 2 - ROADS.markings.width / 2;
    const edge = highwayEdge();
    const len = Math.hypot(250, 44);
    // Away from the node along each half, and its normal.
    const halves = [
      { dx: -1, dz: 0 },
      { dx: 250 / len, dz: -44 / len },
    ];
    let missed = 0;
    for (const h of halves) {
      for (const [o, from] of [
        [yellow, 0.1],
        [-yellow, 0.1],
        [edge, 2],
        [-edge, 2],
      ] as const) {
        // From where the line meets the other half's to 8 metres along this one, the line is painted throughout.
        for (let u = from; u < 8; u += 0.25) {
          const px = x + h.dx * u - h.dz * o;
          const pz = z + h.dz * u + h.dx * o;
          if (!tris.some((t) => inside(t, px, pz))) missed++;
        }
      }
    }
    expect(missed).toBe(0);
  });

  it("carries the concrete median across a bend in a highway, unbroken by the wedge's asphalt", () => {
    const { net, node } = bent(44, "ground", false);
    const median = linearRgb(ROADS.strips.median);
    const tris: number[][] = [];
    for (const chunk of new Set([chunkAt(x - 5, z + 5), chunkAt(x + 5, z - 5)])) {
      const { positions: p, colors, indices } = buildRoadChunk(net, terrain, chunk, roadSegmentsAt(net, node), [node]).surface;
      const is = (i: number) => median.every((v, k) => Math.abs((colors[i * 3 + k] ?? 0) - v) < 1e-6);
      for (let k = 0; k < indices.length; k += 3) {
        const vs = [0, 1, 2].map((v) => indices[k + v] ?? 0);
        if (vs.every(is)) tris.push(vs.flatMap((v) => [p[v * 3] ?? 0, p[v * 3 + 2] ?? 0]));
      }
    }
    const len = Math.hypot(250, 44);
    const halves = [
      { dx: -1, dz: 0 },
      { dx: 250 / len, dz: -44 / len },
    ];
    let missed = 0;
    // Across the median, short of its edges, from the node to 6 metres along each half.
    for (const h of halves) {
      for (const o of [-1.2, 0, 1.2]) {
        for (let u = 0.05; u < 6; u += 0.25) {
          const px = x + h.dx * u - h.dz * o;
          const pz = z + h.dz * u + h.dx * o;
          if (!tris.some((t) => inside(t, px, pz))) missed++;
        }
      }
    }
    expect(missed).toBe(0);
  });

  it("stands a railing along the outside of a bend in an elevated highway, level with its decks", () => {
    const { net, node } = bent(44, "elevated1", false);
    const j = junctionAt(net, node);
    if (!j?.bend) throw new Error("no bend");
    const surface = buildRoadChunk(net, terrain, chunkAt(x, z), roadSegmentsAt(net, node), [node]).surface.positions;
    const deck = heightAt(terrain, x, z) + ROAD_LEVELS.elevated1;
    const near = (qx: number, qz: number, y: number) => {
      for (let i = 0; i < surface.length; i += 3) if (Math.hypot((surface[i] ?? 0) - qx, (surface[i + 2] ?? 0) - qz) < 0.6 && Math.abs((surface[i + 1] ?? 0) - y) < 0.1) return true;
      return false;
    };
    const outer = j.bend.outer;
    expect(outer.length).toBeGreaterThanOrEqual(6);
    for (let k = 0; k + 1 < outer.length; k += 2) {
      const qx = outer[k] ?? 0;
      const qz = outer[k + 1] ?? 0;
      expect(near(qx, qz, deck), `deck at ${qx}, ${qz}`).toBe(true);
      expect(near(qx, qz, deck + ROADS.bridges.railingHeight), `railing at ${qx}, ${qz}`).toBe(true);
    }
  });
});

describe("drawing street furniture near the camera only (issue 264)", () => {
  /** Two triangles in the tile at (0, 0) of 100 m tiles, one in (2, 1), one past the far edge. */
  function arrays() {
    const positions = Float32Array.from([
      10, 0, 10, 20, 0, 10, 10, 0, 20, // 0 1 2, tile (0, 0)
      30, 0, 30, //                        3, with 1 and 2, tile (0, 0)
      210, 1, 110, 220, 1, 110, 210, 1, 120, // 4 5 6, tile (2, 1)
      510, 2, 10, 520, 2, 10, 510, 2, 20, // 7 8 9, past x = 500: the edge tile (4, 0)
    ]);
    const n = positions.length / 3;
    const colors = new Float32Array(n * 3).map((_, i) => i);
    const normals = new Float32Array(n * 3).fill(1);
    return {
      positions,
      normals,
      colors,
      sides: new Float32Array(0),
      halves: new Float32Array(0),
      segs: new Float32Array(0),
      trafficSides: new Float32Array(0),
      wears: new Float32Array(0),
      indices: Uint16Array.from([0, 1, 2, 4, 5, 6, 1, 3, 2, 7, 8, 9]),
    };
  }

  it("tiles a mesh by each triangle's middle, keeping each triangle whole", () => {
    const a = arrays();
    const tiles = tileMesh(a, 0, 0, 100, 5);
    expect(tiles.map((t) => [t.col, t.row])).toEqual([
      [0, 0],
      [4, 0],
      [2, 1],
    ]);
    const [first, edge, other] = tiles;
    // Vertices 0 to 3, in first use, and both triangles in their order.
    expect(Array.from(first?.arrays.indices ?? [])).toEqual([0, 1, 2, 1, 3, 2]);
    expect(Array.from(first?.arrays.positions ?? [])).toEqual(Array.from(a.positions.subarray(0, 12)));
    expect(Array.from(first?.arrays.colors ?? [])).toEqual(Array.from(a.colors.subarray(0, 12)));
    expect(first?.arrays.normals.length).toBe(12);
    expect(first?.arrays.sides.length).toBe(0);
    expect(Array.from(other?.arrays.positions ?? [])).toEqual(Array.from(a.positions.subarray(12, 21)));
    expect(Array.from(edge?.arrays.indices ?? [])).toEqual([0, 1, 2]);
    // Every triangle lands in exactly one tile.
    expect(tiles.reduce((n, t) => n + t.arrays.indices.length, 0)).toBe(a.indices.length);
  });

  it("tiles a chunk's sidewalks without losing or moving a triangle", () => {
    const net = city([
      [[4300, 4500], [4700, 4500]],
      [[4500, 4300], [4500, 4700], "avenue"],
    ]);
    let tiled = 0;
    for (const [c, g] of allStreet(net)) {
      const x0 = (c % CHUNKS_PER_SIDE) * 500;
      const z0 = Math.floor(c / CHUNKS_PER_SIDE) * 500;
      const tiles = tileMesh(g.sidewalks, x0, z0, 100, 5);
      const corners = (a: { positions: Float32Array; indices: ArrayLike<number> }) => {
        const out: string[] = [];
        for (let i = 0; i < a.indices.length; i++) {
          const v = a.indices[i] ?? 0;
          out.push(Array.from(a.positions.subarray(v * 3, v * 3 + 3)).join(","));
        }
        return out.sort();
      };
      expect(tiles.flatMap((t) => corners(t.arrays)).sort()).toEqual(corners(g.sidewalks));
      if (tiles.length > 1) tiled++;
    }
    expect(tiled).toBeGreaterThan(0);
  });

  it("picks the street lights within reach, in their order", () => {
    const data = Float32Array.from([0, 1, 0, 0.5, 600, 2, 0, 1, 0, 3, 601, 1.5, 300, 4, 300, 2]);
    const out = new Float32Array(data.length);
    const n = propsWithin(data, 0, 0, 600, out);
    expect(n).toBe(3);
    expect(Array.from(out.subarray(0, n * PROP_STRIDE))).toEqual([0, 1, 0, 0.5, 600, 2, 0, 1, 300, 4, 300, 2]);
    expect(propsWithin(data, 5000, 5000, 600, out)).toBe(0);
  });
});

describe("bridges and tunnels on an even grade (#967)", () => {
  it("draws a portal at each end of a tunnel through the hill, and no street lights in it", () => {
    const state = createBareState(SEED);
    fundCity(state, 100_000_000);
    build(state, [3000, 4800], [3000, 5100], "street", undefined, "auto");
    const net = state.roads;
    const bores = [...Array(net.segA.length).keys()].filter((s) => net.segLevelA[s] === LEVEL_BORE);
    expect(bores).toHaveLength(1);
    const bore = bores[0] ?? 0;
    expect(isBelow(net, bore)).toBe(true);
    expect(portalsAt(net, bore, segPath(net, bore).length, 0, segPath(net, bore).length)).toHaveLength(2);
    let portals = 0;
    for (const g of allChunks(net).values()) portals += g.portals.positions.length;
    expect(portals).toBeGreaterThan(0);
  });

  it("draws a bridge over the valley at its line, straight between its ends", () => {
    const state = createBareState(SEED);
    fundCity(state, 100_000_000);
    build(state, [1700, 2500], [2000, 2500], "street", undefined, "auto");
    const net = state.roads;
    const bridge = [...Array(net.segA.length).keys()].find((s) => net.segLevelA[s] === LEVEL_VIADUCT) ?? -1;
    expect(bridge).toBeGreaterThanOrEqual(0);
    const f = segPath(net, bridge);
    const at = roadHeightAlong(net, terrain, f, bridgeDeckLevel(terrain.waterLevel));
    const hA = net.nodeHeight[net.segA[bridge] ?? 0] ?? 0;
    const hB = net.nodeHeight[net.segB[bridge] ?? 0] ?? 0;
    expect(at(f.length / 2)).toBeCloseTo((hA + hB) / 2, 6);
    const mid = f.point(f.length / 2);
    expect(at(f.length / 2) - heightAt(terrain, mid.x, mid.z)).toBeGreaterThan(10);
  });
});
