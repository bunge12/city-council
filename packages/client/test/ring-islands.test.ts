// The island in a roundabout and the yields where roads join it (M5.6-17,
// #828): found from the road types alone, drawn from the roads the sim holds.

import { beforeAll, describe, expect, it } from "vitest";
import {
  CHUNKS_PER_SIDE,
  createBareState,
  draftRoundabout,
  fundCity,
  generateTerrain,
  junctionTypeOf,
  planItems,
  segmentEnds,
  segmentTypeId,
  step,
  submit,
  type Command,
  type RoadNetwork,
  type RoundaboutOptions,
  type SimState,
  type Terrain,
} from "@city-council/sim";
import { ROADS } from "../src/render/config";
import { PROP_STRIDE, RoadChunks, buildRoadChunk, liveRoadSegment, roadTypeOf, segPath, type RoadNet } from "../src/render/road-geometry";
import { isRingSeg, islandTrees, ringIslandsAmong, ringOf, ringSegsFrom } from "../src/render/ring-islands";

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000); the sim's roundabout tests use it too.
const SEED = 2026;
const [X, Z] = [4400, 4700];
let terrain: Terrain;
beforeAll(() => {
  terrain = generateTerrain(SEED);
});

let seq = 0;
const command = (type: string, payload: unknown): Command => ({ seq: ++seq, playerId: "p1", type, payload });

function ok(state: SimState, c: Command): void {
  const result = submit(state, c);
  if (!result.ok) throw new Error(`${c.type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
}

/** A ground junction at (X, Z) of streets out at each angle, in degrees counter-clockwise from east, made a roundabout. */
function roundabout(degrees: readonly number[], options: RoundaboutOptions = {}): SimState {
  const state = createBareState(SEED);
  fundCity(state, 50_000_000);
  for (const deg of degrees) {
    const rad = (deg * Math.PI) / 180;
    ok(state, command("BuildRoad", { from: { x: X, z: Z }, to: { x: Math.round(X + 200 * Math.cos(rad)), z: Math.round(Z - 200 * Math.sin(rad)) }, type: "street" }));
  }
  const draft = draftRoundabout(state, X, Z, options);
  if (!draft.ok) throw new Error(draft.reason);
  ok(state, command("CreatePlan", { name: "Roundabout" }));
  const plan = state.plans.planFlags.length - 1;
  ok(state, command("AddPlanItems", { plan, items: draft.items }));
  ok(state, command("BuildPlan", { plan, items: planItems(state.plans, plan) }));
  return state;
}

function liveSegs(net: RoadNet): number[] {
  const out: number[] = [];
  for (let s = 0; s < net.segA.length; s++) if (liveRoadSegment(net, s)) out.push(s);
  return out;
}

const ringSegs = (net: RoadNet) => liveSegs(net).filter((s) => isRingSeg(net, s));

/** Every chunk's geometry, built from scratch. */
function allChunks(net: RoadNet) {
  const index = new RoadChunks();
  index.reset(net);
  const out = new Map<number, ReturnType<typeof buildRoadChunk>>();
  for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
    const segs = index.chunkSegs[c] ?? new Set<number>();
    const nodes = index.chunkNodes[c] ?? new Set<number>();
    if (segs.size === 0 && nodes.size === 0) continue;
    out.set(c, buildRoadChunk(net, terrain, c, segs, nodes));
  }
  return out;
}

describe("finding a ring's island", () => {
  for (const degrees of [
    [0, 120, 240],
    [0, 90, 180, 270],
    [0, 72, 144, 216, 288],
  ]) {
    it(`finds one island in a ring with ${degrees.length} arms, round the junction it replaced`, () => {
      const state = roundabout(degrees);
      const net = state.roads;
      const islands = ringIslandsAmong(net, liveSegs(net));
      expect(islands).toHaveLength(1);
      const island = islands[0];
      if (!island) throw new Error("no island");
      expect(island.segs.sort((p, q) => p - q)).toEqual(ringSegs(net));
      expect(Math.hypot(island.x - X, island.z - Z)).toBeLessThan(1);
      // The island reaches to the ring's paving, over the verge on its inner side: its centre line radius less half
      // its width, and no more than a verge's width further out.
      const half = roadTypeOf(net, island.segs[0] ?? 0).width / 2;
      const centreLine = Math.hypot(segPath(net, island.segs[0] ?? 0).point(0).x - island.x, segPath(net, island.segs[0] ?? 0).point(0).z - island.z);
      expect(island.radius).toBeGreaterThan(centreLine - half - 0.5);
      expect(island.radius).toBeLessThanOrEqual(centreLine - half + 3 + 1e-6);
      expect(island.edgeSeg).toHaveLength(island.edge.length / 2);
      // Every piece names the same ring, in the same order.
      for (const s of island.segs) expect(ringOf(net, s)).toEqual(island.segs);
    });
  }

  it("finds no island once one piece of the ring is bulldozed", () => {
    const state = roundabout([0, 90, 180, 270]);
    const [gone, ...rest] = ringSegs(state.roads);
    if (gone === undefined) throw new Error("no ring");
    ok(state, command("BulldozeRoad", { segments: [gone], ends: [segmentEnds(state.roads, gone)], types: [segmentTypeId(state.roads, gone)] }));
    const net = state.roads;
    expect(ringIslandsAmong(net, liveSegs(net))).toEqual([]);
    for (const s of rest) expect(ringOf(net, s)).toBeNull();
    // The pieces left are all reached from either end of the gap, so their chunks are drawn again.
    const a = state.roads.segA[rest[0] ?? 0] ?? 0;
    expect(ringSegsFrom(net, a).sort((p, q) => p - q)).toEqual([...rest].sort((p, q) => p - q));
  });
});

describe("the island's trees", () => {
  it("plants none on the smallest ring, and the same trees twice from the same seed on a large one", () => {
    const small = roundabout([0, 90, 180, 270]);
    const smallIsland = ringIslandsAmong(small.roads, liveSegs(small.roads))[0];
    if (!smallIsland) throw new Error("no island");
    expect(smallIsland.radius).toBeLessThan(ROADS.islands.trees.leastRadius);
    expect(islandTrees(SEED, terrain, smallIsland).count).toBe(0);

    const large = roundabout([0, 90, 180, 270], { radius: 30 });
    const island = ringIslandsAmong(large.roads, liveSegs(large.roads))[0];
    if (!island) throw new Error("no island");
    const first = islandTrees(SEED, terrain, island);
    expect(first.count).toBeGreaterThan(1);
    expect(islandTrees(SEED, terrain, island)).toEqual(first);
    // Again from a fresh city built the same way.
    const again = roundabout([0, 90, 180, 270], { radius: 30 });
    expect(islandTrees(SEED, terrain, ringIslandsAmong(again.roads, liveSegs(again.roads))[0] ?? island)).toEqual(first);
    // Every tree stands on the island, clear of its kerb.
    for (let k = 0; k < first.count; k++) {
      const x = first.data[k * 6] ?? 0;
      const z = first.data[k * 6 + 2] ?? 0;
      expect(Math.hypot(x - island.x, z - island.z)).toBeLessThanOrEqual(island.radius - ROADS.islands.trees.inset + 1e-3);
    }
  });
});

describe("drawing a roundabout", () => {
  it("draws the island in grass, a yield sign on each road that joins, and yield teeth across its lanes in", () => {
    const state = roundabout([0, 90, 180, 270]);
    const net = state.roads;
    const chunks = allChunks(net);
    const joins = liveSegs(net).filter((s) => !isRingSeg(net, s) && [net.segA[s] ?? -1, net.segB[s] ?? -1].some((n) => junctionTypeOf(net as RoadNetwork, n) === "roundabout"));
    expect(joins).toHaveLength(4);
    let yields = 0;
    for (const g of chunks.values()) yields += g.yields.length / PROP_STRIDE;
    expect(yields).toBe(4);
    // The island's grass: surface vertices in the verge's colour inside the ring.
    const island = ringIslandsAmong(net, liveSegs(net))[0];
    if (!island) throw new Error("no island");
    let grass = 0;
    for (const g of chunks.values()) {
      const p = g.surface.positions;
      for (let v = 0; v * 3 < p.length; v++) if (Math.hypot((p[v * 3] ?? 0) - island.x, (p[v * 3 + 2] ?? 0) - island.z) < island.radius - 0.5) grass++;
    }
    expect(grass).toBeGreaterThan(0);
  });

  it("draws the same island and markings each time", () => {
    const state = roundabout([0, 90, 180, 270]);
    const a = allChunks(state.roads);
    expect(a.size).toBeGreaterThan(0);
    const b = allChunks(state.roads);
    for (const [c, g] of a) expect(b.get(c)?.surface.positions).toEqual(g.surface.positions);
  });
});
