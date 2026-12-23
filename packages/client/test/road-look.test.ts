// The road surfaces at Balanced and High (M5.5-07): what the shaders in
// road-materials.ts read from the road geometry, and the colours they tell
// apart. The pictures themselves are checked in the look lab.
import { beforeAll, describe, expect, it } from "vitest";
import { CHUNKS_PER_SIDE, createBareState, generateTerrain, step, submit, type RoadNetwork, type Terrain } from "@city-council/sim";
import { ROADS, ROAD_LOOK, VISUAL_FEATURES, featureOn } from "../src/render/config";
import { RoadChunks, buildRoadChunk, linearRgb, paintWear, segPath } from "../src/render/road-geometry";
import { roadSurfaces, setRoadSurfaces } from "../src/render/road-materials";

const SEED = 2026;
let terrain: Terrain;
beforeAll(() => {
  terrain = generateTerrain(SEED);
});

let seq = 0;
function city(roads: [from: [number, number], to: [number, number], type?: string][]): RoadNetwork {
  const state = createBareState(SEED);
  for (const [from, to, type] of roads) {
    const result = submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type: type ?? "street" } });
    if (!result.ok) throw new Error(`road refused: ${result.reason}`);
    step(state);
  }
  return state.roads;
}

function allChunks(net: RoadNetwork): ReturnType<typeof buildRoadChunk>[] {
  const index = new RoadChunks();
  index.reset(net);
  const out: ReturnType<typeof buildRoadChunk>[] = [];
  for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
    const segs = index.chunkSegs[c] ?? new Set();
    const nodes = index.chunkNodes[c] ?? new Set();
    if (segs.size === 0 && nodes.size === 0) continue;
    out.push(buildRoadChunk(net, terrain, c, segs, nodes));
  }
  return out;
}

const luminance = ([r, g, b]: readonly number[]) => 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
const distanceSq = (a: readonly number[], b: readonly number[]) => a.reduce((sum, v, k) => sum + (v - (b[k] ?? 0)) ** 2, 0);

describe("the road surfaces' preset", () => {
  it("are on at Balanced and High, and off at Low", () => {
    expect(VISUAL_FEATURES.roadSurfaces).toBe("balanced");
    expect(featureOn("roadSurfaces", "low", "webgpu")).toBe(false);
    expect(featureOn("roadSurfaces", "balanced", "webgl2")).toBe(true);
    expect(featureOn("roadSurfaces", "high", "webgl2")).toBe(true);
  });

  it("switch with one uniform", () => {
    setRoadSurfaces(true);
    expect(roadSurfaces()).toBe(true);
    setRoadSurfaces(false);
    expect(roadSurfaces()).toBe(false);
  });
});

describe("paint wear by a hash of the segment", () => {
  it("is the same every time, and inside the type's range", () => {
    for (const type of ["street", "avenue", "oneWay", "highway", "highwayRamp", "unknown"]) {
      const range = ROAD_LOOK.paintWear[type] ?? ROAD_LOOK.paintWearDefault;
      for (let id = 0; id < 500; id++) {
        const w = paintWear(id, type);
        expect(w).toBe(paintWear(id, type));
        expect(w).toBeGreaterThanOrEqual(range.least);
        expect(w).toBeLessThan(range.most);
      }
    }
  });

  it("spreads over the range, so streets vary, and highways wear less", () => {
    const mean = (type: string) => {
      let sum = 0;
      for (let id = 0; id < 2000; id++) sum += paintWear(id, type);
      return sum / 2000;
    };
    const street = ROAD_LOOK.paintWear.street ?? ROAD_LOOK.paintWearDefault;
    expect(mean("street")).toBeCloseTo((street.least + street.most) / 2, 1);
    expect(mean("highway")).toBeLessThan(mean("street"));
    // Neighbouring ids are not neighbouring wears.
    const steps = Array.from({ length: 200 }, (_, id) => Math.abs(paintWear(id + 1, "street") - paintWear(id, "street")));
    expect(steps.reduce((a, b) => a + b, 0) / steps.length).toBeGreaterThan(0.1);
  });

  it("goes with every marking vertex: its segment's wear along a road, its junction's at a node", () => {
    const net = city([
      [[4150, 4650], [4350, 4650], "avenue"],
      [[4250, 4580], [4250, 4720]],
    ]);
    const allowed = new Set<number>();
    for (let s = 0; s < net.segFlags.length; s++) allowed.add(Math.fround(paintWear(s * 2, segPath(net, s).type.id)));
    for (let n = 0; n < net.nodeX.length; n++) for (const t of ["street", "avenue"]) allowed.add(Math.fround(paintWear(n * 2 + 1, t)));
    const seen = new Set<number>();
    for (const g of allChunks(net)) {
      expect(g.markings.wears.length).toBe(g.markings.positions.length / 3);
      for (const w of g.markings.wears) {
        expect(allowed.has(w)).toBe(true);
        seen.add(w);
      }
      // Only the markings carry it.
      expect(g.surface.wears.length).toBe(0);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("how far across the road", () => {
  it("is each surface vertex's traffic side, in metres from the centre line, with the traffic's sign", () => {
    const net = city([[[4150, 4650], [4450, 4650], "avenue"]]);
    let edges = 0;
    for (const g of allChunks(net)) {
      const p = g.surface.positions;
      g.surface.segs.forEach((id, v) => {
        if (id < 0) return;
        const side = g.surface.trafficSides[v] ?? 0;
        const f = segPath(net, id);
        // A straight avenue along x: the centre line is z = 4650.
        expect(Math.abs(side)).toBeCloseTo(f.half, 5);
        expect(Math.abs((p[v * 3 + 2] ?? 0) - 4650)).toBeCloseTo(f.half, 3);
        edges++;
      });
    }
    expect(edges).toBeGreaterThan(0);
  });
});

describe("colours the shaders tell apart", () => {
  const roads = [...Object.values(ROADS.surface), ROADS.surfaceDefault].map(linearRgb);
  const structure = [ROADS.bridges.railing, ROADS.bridges.underside, ROADS.bridges.pier].map(linearRgb);

  it("no road surface is taken for a bridge's concrete", () => {
    // road-materials.ts `isColour`: within 1e-5 squared.
    for (const r of roads) for (const s of structure) expect(distanceSq(r, s)).toBeGreaterThan(1e-3);
  });

  it("the sidewalk's top and kerb differ, so a fragment can say how far across it is", () => {
    expect(distanceSq(linearRgb(ROADS.sidewalks.top), linearRgb(ROADS.sidewalks.kerb))).toBeGreaterThan(1e-3);
  });

  it("keeps lane paint distinct even at the bright end of the asphalt range", () => {
    const brightest = Math.max(...roads.map(luminance)) * (1 + ROAD_LOOK.asphaltToneRange / 2);
    for (const paint of [ROADS.markings.white, ROADS.markings.yellow]) {
      expect(luminance(linearRgb(paint))).toBeGreaterThan(2 * brightest);
    }
  });

  it("sidewalks are lighter than every road", () => {
    const top = luminance(linearRgb(ROADS.sidewalks.top));
    for (const r of roads) expect(top).toBeGreaterThan(luminance(r) * 1.5);
  });
});
