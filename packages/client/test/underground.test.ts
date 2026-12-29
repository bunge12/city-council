// The underground view and the bulldozer's new targets (M5-09): what the
// pick finds below and above the ground, and what the road layer draws with
// the view on and off. The page's own pick order, a deck before a building,
// is tested with the bulldozer in bulldoze-tool.test.ts.
import { describe, expect, it } from "vitest";
import { Group, LineSegments, Mesh, Scene } from "three/webgpu";
import {
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  NONE,
  ROAD_LEVELS,
  createState,
  creditMilestones,
  fundCity,
  generateTerrain,
  heightAt,
  step,
  submit,
  unlockMilestone,
  type SimState,
} from "@city-council/sim";
import { ROADS } from "../src/render/config";
import { PROP_STRIDE, buildOutlineChunk, buildRoadChunk, buildStreetChunk, chunkAt, isBelow, nodeBelow, portalAt, wingReach } from "../src/render/road-geometry";
import { createRoadLayer } from "../src/render/road-meshes";
import { pickSegment, type PickView } from "../src/tools/pick-segment";
import { shortcutFor } from "../src/ui/shortcuts";
import { watchMeshes } from "./unfreed";

const SEED = 2026;
const terrain = generateTerrain(SEED);

type Road = { from: [number, number]; to: [number, number]; level?: string; toLevel?: string };

/** A city with highways unlocked, so roads can be raised and lowered, and these streets built. */
function cityWith(roads: Road[]): SimState {
  const state = createState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  let seq = 0;
  for (const r of roads) {
    const payload = {
      from: { x: r.from[0], z: r.from[1] },
      to: { x: r.to[0], z: r.to[1] },
      type: "street",
      ...(r.level ? { level: r.level } : {}),
      ...(r.toLevel ? { toLevel: r.toLevel } : {}),
    };
    const result = submit(state, { seq: ++seq, playerId: "fixture", type: "BuildRoad", payload });
    if (!result.ok) throw new Error(`fixture road ${JSON.stringify(r)} refused: ${result.reason}`);
    step(state);
  }
  return state;
}

/** The live street segments whose levels at A and B are `a` and `b`. */
function segmentsAt(state: SimState, a: number, b: number): number[] {
  const net = state.roads;
  const out: number[] = [];
  for (let s = 0; s < net.segFlags.length; s++) if (((net.segFlags[s] ?? 0) & 1) !== 0 && net.segLevelA[s] === a && net.segLevelB[s] === b) out.push(s);
  return out;
}

/** The live segment along z = `z` that covers x = `x`. */
function segmentOver(state: SimState, x: number, z: number): number {
  const net = state.roads;
  for (let s = 0; s < net.segFlags.length; s++) {
    if (((net.segFlags[s] ?? 0) & 1) === 0) continue;
    const a = net.segA[s] ?? 0;
    const b = net.segB[s] ?? 0;
    if (net.nodeZ[a] !== z || net.nodeZ[b] !== z) continue;
    const [x0, x1] = [net.nodeX[a] ?? 0, net.nodeX[b] ?? 0].sort((p, q) => p - q);
    if ((x0 ?? 0) <= x && x <= (x1 ?? 0)) return s;
  }
  return NONE;
}

/** A camera looking straight down, 0.5 m to a pixel, the pointer over (x, z). */
function topDown(x: number, z: number, underground = false): PickView {
  const mpp = 0.5;
  const project = (px: number, _y: number, pz: number) => ({ x: (px - x) / mpp + 500, y: (pz - z) / mpp + 400 });
  return { pointer: project(x, 0, z), ground: { x, z }, deck: null, metresPerPixel: mpp, project, underground };
}

/**
 * A camera looking north and down at 45 degrees, close in: a point's
 * screen height falls with its height, so a deck is drawn north of the
 * ground under it. The pointer is where (x, y, z) is drawn.
 */
function tilted(x: number, y: number, z: number): PickView {
  const mpp = 0.05;
  const project = (px: number, py: number, pz: number) => ({ x: (px - x) / mpp + 500, y: (pz - z - (py - y)) / mpp + 400 });
  const g = heightAt(terrain, x, z);
  // The ray through the pointer meets the ground as far south of (x, z) as the point is above it.
  return { pointer: project(x, y, z), ground: { x, z: z + (y - g) }, deck: null, levels: [{ x, z }], metresPerPixel: mpp, project };
}

// Seed 2026's ground near (4300, 4600) is gentle, as the bulldozer's walkthrough uses it.
const Z = 4600;

describe("the bulldozer's pick below and above the ground", () => {
  const state = cityWith([
    // A ramp down from the ground at its west end, then a tunnel on east.
    { from: [4100, Z], to: [4250, Z], toLevel: "tunnel" },
    { from: [4250, Z], to: [4450, Z], level: "tunnel" },
  ]);
  // The ramp is as long as a street needs to go down to the tunnel; the rest of the first road runs on in the tunnel.
  const ramp = segmentsAt(state, LEVEL_GROUND, LEVEL_TUNNEL)[0] ?? NONE;
  const foot = state.roads.nodeX[state.roads.segB[ramp] ?? 0] ?? 0;
  const tunnel = segmentOver(state, 4350, Z);

  it("does not pick a tunnel above ground, and picks it in the underground view", () => {
    expect(tunnel).not.toBe(NONE);
    expect(pickSegment(state.roads, terrain, topDown(4350, Z))).toBe(NONE);
    expect(pickSegment(state.roads, terrain, topDown(4350, Z, true))).toBe(tunnel);
  });

  it("picks a ramp into a tunnel where it is above the ground, and its buried part only in the underground view", () => {
    expect(ramp).not.toBe(NONE);
    // At its mouth the ramp is still on the ground.
    expect(pickSegment(state.roads, terrain, topDown(4102, Z))).toBe(ramp);
    // Near its foot it is metres under the ground.
    expect(foot).toBeGreaterThan(4130);
    expect(pickSegment(state.roads, terrain, topDown(foot - 8, Z))).toBe(NONE);
    expect(pickSegment(state.roads, terrain, topDown(foot - 8, Z, true))).toBe(ramp);
  });

  it("picks a raised road only where its deck is drawn, and alone when asked for decks", () => {
    const raised = cityWith([
      { from: [4100, Z], to: [4250, Z], toLevel: "elevated1" },
      { from: [4250, Z], to: [4450, Z], level: "elevated1" },
      { from: [4200, Z + 200], to: [4450, Z + 200] },
    ]);
    const deck = segmentOver(raised, 4350, Z);
    expect(raised.roads.segLevelA[deck]).toBe(LEVEL_ELEVATED_1);
    const ground = segmentsAt(raised, LEVEL_GROUND, LEVEL_GROUND).find((s) => raised.roads.nodeZ[raised.roads.segA[s] ?? 0] === Z + 200) ?? NONE;
    const top = heightAt(terrain, 4350, Z) + ROAD_LEVELS.elevated1;
    expect(pickSegment(raised.roads, terrain, tilted(4350, top, Z))).toBe(deck);
    expect(pickSegment(raised.roads, terrain, tilted(4350, top, Z), undefined, NONE, true)).toBe(deck);
    // On the ground under the deck the pointer is past its drawn edge.
    const under = heightAt(terrain, 4350, Z);
    expect(pickSegment(raised.roads, terrain, tilted(4350, under, Z))).toBe(NONE);
    // Just past the deck's edge, within the few pixels a road on the ground is allowed, a deck is not picked.
    // A street is 12 m wide: 0.2 m past its edge is 4 px here, inside a ground road's grace.
    expect(pickSegment(raised.roads, terrain, tilted(4350, top, Z - 6.2))).toBe(NONE);
    // A road on the ground is never a deck.
    const g = heightAt(terrain, 4350, Z + 200);
    expect(pickSegment(raised.roads, terrain, tilted(4350, g, Z + 200))).toBe(ground);
    expect(pickSegment(raised.roads, terrain, tilted(4350, g, Z + 200), undefined, NONE, true)).toBe(NONE);
  });
});

describe("the underground view's roads", () => {
  const state = cityWith([
    { from: [4100, Z], to: [4250, Z], toLevel: "tunnel" },
    { from: [4250, Z], to: [4450, Z], level: "tunnel" },
    { from: [4300, Z - 150], to: [4300, Z + 150] },
  ]);
  const net = state.roads;

  it("tells the roads below the ground from the rest", () => {
    const below = segmentsAt(state, LEVEL_TUNNEL, LEVEL_TUNNEL).concat(segmentsAt(state, LEVEL_GROUND, LEVEL_TUNNEL));
    expect(segmentsAt(state, LEVEL_GROUND, LEVEL_TUNNEL)).toHaveLength(1);
    expect(below.length).toBeGreaterThanOrEqual(2);
    for (let s = 0; s < net.segFlags.length; s++) if (((net.segFlags[s] ?? 0) & 1) !== 0) expect(isBelow(net, s)).toBe(below.includes(s));
    // The node where the ramp meets the tunnel is below; the mouth on the ground is not.
    const foot = net.segB[segmentsAt(state, LEVEL_GROUND, LEVEL_TUNNEL)[0] ?? 0] ?? NONE;
    const mouth = net.segA[segmentsAt(state, LEVEL_GROUND, LEVEL_TUNNEL)[0] ?? 0] ?? NONE;
    expect(nodeBelow(net, foot)).toBe(true);
    expect(nodeBelow(net, mouth)).toBe(false);
  });

  it("outlines the kerbs of roads on the ground, and none below it", () => {
    const chunk = chunkAt(4300, Z);
    const all = Array.from({ length: net.segFlags.length }, (_, s) => s);
    const nodes = Array.from({ length: net.nodeFlags.length }, (_, n) => n);
    const lines = buildOutlineChunk(net, terrain, chunk, all, nodes);
    expect(lines.indices.length).toBeGreaterThan(0);
    expect(lines.indices.length % 2).toBe(0);
    // Every kerb is on the ground: none is down at the tunnel's level.
    for (let i = 1; i < lines.positions.length; i += 3) {
      const x = lines.positions[i - 1] ?? 0;
      const z = lines.positions[i + 1] ?? 0;
      expect(Math.abs((lines.positions[i] ?? 0) - heightAt(terrain, x, z))).toBeLessThan(0.01);
    }
    const tunnels = all.filter((s) => isBelow(net, s));
    expect(buildOutlineChunk(net, terrain, chunk, tunnels, []).indices.length).toBe(0);
  });

  it("draws the roads below the ground in every band with the view on, the rest as kerbs, and no street furniture", () => {
    const scene = new Scene();
    const layer = createRoadLayer(terrain, scene);
    layer.show(net);
    const group = (name: string) => scene.getObjectByName(name) as Group;
    const meshes = (name: string) => group(name).children.filter((c) => c instanceof Mesh || c instanceof LineSegments);
    expect(meshes("road surfaces below ground").length).toBeGreaterThan(0);
    expect(meshes("road surfaces").length).toBeGreaterThan(0);
    // Off: the layers as before, the tunnels hidden by the terrain and no kerbs built.
    layer.setBand("street", 100);
    expect(group("road surfaces").visible).toBe(true);
    expect(group("road props").visible).toBe(true);
    expect(group("road outlines").visible).toBe(false);
    expect(meshes("road outlines")).toHaveLength(0);
    layer.setUnderground(true);
    for (const band of ["street", "district", "city"] as const) {
      layer.setBand(band, band === "city" ? 3000 : 100);
      expect(group("road surfaces below ground").visible).toBe(true);
      expect(group("road outlines").visible).toBe(true);
      for (const hidden of ["road surfaces", "road markings", "road lines", "sidewalks", "road props"]) expect(group(hidden).visible).toBe(false);
    }
    // Built over the frames after it opens.
    expect(layer.pending()).toBeGreaterThan(0);
    layer.update(4300, Z, Infinity);
    expect(layer.pending()).toBe(0);
    expect(meshes("road outlines").length).toBeGreaterThan(0);
    // Off again: the kerbs are freed.
    const kerbs = watchMeshes(scene);
    layer.setUnderground(false);
    layer.setBand("street", 100);
    expect(group("road surfaces").visible).toBe(true);
    expect(meshes("road outlines")).toHaveLength(0);
    expect(kerbs().left).toBeGreaterThan(0);
    expect(kerbs().unfreed).toEqual([]);
    layer.dispose();
  });

  it("frees every road and sidewalk mesh a rebuild replaces (#1032)", () => {
    const scene = new Scene();
    const layer = createRoadLayer(terrain, scene);
    layer.show(net);
    layer.setBand("street", 100);
    layer.update(4300, Z, Infinity);
    const names = (name: string) => (scene.getObjectByName(name) as Group).children.length;
    expect(names("sidewalks")).toBeGreaterThan(0);
    const replaced = watchMeshes(scene);
    layer.show(net);
    layer.update(4300, Z, Infinity);
    expect(replaced().left).toBeGreaterThan(0);
    expect(replaced().unfreed).toEqual([]);
    // With every mesh gone, one stand-in per material still holds its shader, and draws nothing.
    const before = names("sidewalks");
    layer.show(createState(SEED + 1).roads);
    const [stand, ...rest] = (scene.getObjectByName("sidewalks") as Group).children as Mesh[];
    expect(before).toBeGreaterThan(1);
    expect(rest).toHaveLength(0);
    expect(stand?.name).toBe("warm-up sidewalks");
    expect(Array.from(stand?.geometry.getAttribute("position").array ?? [1]).every((v) => v === 0)).toBe(true);
    layer.dispose();
  });
});

describe("a tunnel's portal", () => {
  // A street from the west up to the mouth at x = 4250, then down on a ramp and on in the tunnel.
  const state = cityWith([
    { from: [4150, Z], to: [4250, Z] },
    { from: [4250, Z], to: [4450, Z], toLevel: "tunnel" },
  ]);
  const net = state.roads;
  const ramp = segmentsAt(state, LEVEL_GROUND, LEVEL_TUNNEL)[0] ?? NONE;
  const approach = segmentOver(state, 4200, Z);

  it("stands where the ramp meets the ground, its opening toward the road coming in", () => {
    expect(ramp).not.toBe(NONE);
    const length = net.segLength[ramp] ?? 0;
    const at = portalAt(net, ramp, length, 3, length);
    // Node A is on the ground, so the ramp meets it at A, kept past the junction's cut.
    expect(at).toEqual({ t: 3, facing: -1 });
    // A tunnel all the way along, and a road on the ground, have none.
    const tunnel = segmentsAt(state, LEVEL_TUNNEL, LEVEL_TUNNEL)[0] ?? NONE;
    expect(portalAt(net, tunnel, net.segLength[tunnel] ?? 0, 0, net.segLength[tunnel] ?? 0)).toBeNull();
    expect(portalAt(net, approach, net.segLength[approach] ?? 0, 0, net.segLength[approach] ?? 0)).toBeNull();
  });

  it("stands up off the ground, so the road goes into it and not into the grass", () => {
    const chunk = chunkAt(4250, Z);
    const g = buildRoadChunk(net, terrain, chunk, [ramp], []);
    let top = -Infinity;
    const p = g.portals.positions;
    for (let i = 0; i < p.length; i += 3) if (Math.abs((p[i] ?? 0) - 4250) < 20) top = Math.max(top, p[i + 1] ?? 0);
    expect(top).toBeCloseTo(heightAt(terrain, 4250, Z) + ROADS.portals.height, 0);
  });

  it("is set into earth that covers the ramp behind it until the ground hides it", () => {
    const chunk = chunkAt(4250, Z);
    const c = buildRoadChunk(net, terrain, chunk, [ramp], []).cover;
    expect(c.indices.length).toBeGreaterThan(0);
    // The ramp falls evenly from the ground at x = 4250 to the tunnel's level at x = 4450.
    const fall = -(ROAD_LEVELS.tunnel ?? -10) / 200;
    const hidden = 4250 + ROADS.portals.cover.hideDepth / fall;
    const p = c.positions;
    for (let x = 4252; x < hidden; x += 2) {
      let top = -Infinity;
      for (let i = 0; i < p.length; i += 3) if (Math.abs((p[i] ?? 0) - x) <= ROADS.portals.cover.step && Math.abs((p[i + 2] ?? 0) - Z) < 3) top = Math.max(top, p[i + 1] ?? 0);
      // Over the road, lifted as it is drawn.
      expect(top).toBeGreaterThan(heightAt(terrain, x, Z) - fall * (x - 4250) + ROADS.lift.base);
    }
  });

  it("lays earth only behind the headwall and no wider than it, none beside the road", () => {
    const chunk = chunkAt(4250, Z);
    const built = buildRoadChunk(net, terrain, chunk, [ramp], []);
    const k = ROADS.portals;
    // The opening faces west, toward the road coming in. The headwall's top reaches furthest west at its face, and furthest across at its sides.
    const q = built.portals.positions;
    const top = heightAt(terrain, 4250, Z) + k.height;
    let face = Infinity;
    let side = 0;
    for (let i = 0; i < q.length; i += 3)
      if (Math.abs((q[i + 1] ?? 0) - top) < 0.5) {
        face = Math.min(face, q[i] ?? 0);
        side = Math.max(side, Math.abs((q[i + 2] ?? 0) - Z));
      }
    expect(face).toBeGreaterThan(4240);
    const back = face + k.thickness;
    const p = built.cover.positions;
    expect(p.length).toBeGreaterThan(0);
    for (let i = 0; i < p.length; i += 3) {
      expect(p[i] ?? 0).toBeGreaterThan(back - 0.01);
      expect(Math.abs((p[i + 2] ?? 0) - Z)).toBeLessThan(side + 0.01);
    }
  });

  it("runs its wing walls out beside a road that only runs on into it", () => {
    const length = net.segLength[ramp] ?? 0;
    const at = portalAt(net, ramp, length, 0, length);
    expect(at).not.toBeNull();
    if (at) expect(wingReach(net, ramp, at, 0, length)).toBe(ROADS.portals.wingLength);
  });

  it("keeps out of the junction the road coming in starts at", () => {
    // A street north to south at x = 4250, and the ramp leaving it east at a T.
    const t = cityWith([
      { from: [4250, Z - 100], to: [4250, Z + 100] },
      { from: [4250, Z], to: [4450, Z], toLevel: "tunnel" },
    ]);
    const tRamp = segmentsAt(t, LEVEL_GROUND, LEVEL_TUNNEL)[0] ?? NONE;
    expect(tRamp).not.toBe(NONE);
    const q = buildRoadChunk(t.roads, terrain, chunkAt(4250, Z), [tRamp], []).portals.positions;
    expect(q.length).toBeGreaterThan(0);
    // Nothing of the portal stands west of the junction's cut on the ramp, out over the street it meets.
    let west = Infinity;
    for (let i = 0; i < q.length; i += 3) west = Math.min(west, q[i] ?? 0);
    expect(west).toBeGreaterThan(4250);
  });

  it("keeps the street lights of the road coming in clear of its opening", () => {
    const chunk = chunkAt(4200, Z);
    const lamps = buildStreetChunk(net, terrain, chunk, [approach], []).lamps;
    expect(lamps.length).toBeGreaterThan(0);
    for (let k = 0; k < lamps.length; k += PROP_STRIDE) expect(4250 - (lamps[k] ?? 0)).toBeGreaterThan(ROADS.portals.lampClear);
  });
});

describe("the underground view's key", () => {
  it("is 6, beside the level keys", () => {
    const press = { code: "Digit6", ctrlKey: false, metaKey: false, altKey: false, repeat: false, targetTag: "CANVAS", targetEditable: false };
    expect(shortcutFor(press)).toEqual({ kind: "underground" });
  });
});
