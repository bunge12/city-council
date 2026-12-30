// Bus lanes and bike lanes on the road (M6-02): their colours, lines, kerbs
// and marks, from a road's row of slots to the meshes of its chunk.
import { beforeAll, describe, expect, it } from "vitest";
import { CHUNKS_PER_SIDE, ROAD_TYPES, creditMilestones, createBareState, generateTerrain, heightAt, parseSlot, step, submit, type RoadNetwork, type RoadType, type SimState, type Slot, type Terrain } from "@city-council/sim";
import { ROADS, featureOn } from "../src/render/config";
import { RoadChunks, buildRoadChunk, buildStreetChunk, crossingsOf, junctionAt, linearRgb, liveRoadSegment, segPath, type MeshArrays } from "../src/render/road-geometry";
import { bikeKerbs, drivingOffsets, laneCentres, sideLanes, slotPaint, stripsOf, surfaceBands } from "../src/render/road-strips";

const SEED = 2026;
let terrain: Terrain;
beforeAll(() => {
  terrain = generateTerrain(SEED);
});

function builtIn(id: string): RoadType {
  const t = ROAD_TYPES.find((r) => r.id === id);
  if (!t) throw new Error(`no road type ${id}`);
  return t;
}

/** A type with the row `spellings` and an avenue's numbers. */
function withRow(...spellings: string[]): RoadType {
  const slots = spellings.map((s) => parseSlot(s) as Slot);
  return { ...builtIn("avenue"), id: "custom", slots, width: slots.reduce((sum, s) => sum + (s.half ? 1.5 : 3), 0) };
}

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
}

/** A straight road of `type` from (4150, 4650) to (4350, 4650): right of A to B is +z. With `cross`, a street crosses its middle. */
function road(type: string, cross = false): RoadNetwork {
  const state = createBareState(SEED);
  creditMilestones(state);
  send(state, "BuildRoad", { from: { x: 4150, z: 4650 }, to: { x: 4350, z: 4650 }, type });
  if (cross) send(state, "BuildRoad", { from: { x: 4250, z: 4550 }, to: { x: 4250, z: 4750 }, type: "street" });
  return state.roads;
}

type Point = [x: number, y: number, z: number];
interface Triangle {
  at: [Point, Point, Point];
  rgb: number[];
  seg: number;
}

function trianglesOf(m: MeshArrays): Triangle[] {
  const out: Triangle[] = [];
  const p = m.positions;
  for (let k = 0; k < m.indices.length; k += 3) {
    const v = [m.indices[k] ?? 0, m.indices[k + 1] ?? 0, m.indices[k + 2] ?? 0];
    out.push({
      at: v.map((i): Point => [p[i * 3] ?? 0, p[i * 3 + 1] ?? 0, p[i * 3 + 2] ?? 0]) as Triangle["at"],
      rgb: [0, 1, 2].map((c) => m.colors[(v[0] ?? 0) * 3 + c] ?? 0),
      seg: m.segs[v[0] ?? 0] ?? -1,
    });
  }
  return out;
}

/** The triangles of layer `pick` in every chunk. */
function drawn(net: RoadNetwork, pick: "surface" | "markings" | "laneMarks" | "sidewalks"): Triangle[] {
  const index = new RoadChunks();
  index.reset(net);
  const out: Triangle[] = [];
  for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
    const segs = index.chunkSegs[c] ?? new Set<number>();
    const nodes = index.chunkNodes[c] ?? new Set<number>();
    if (segs.size === 0 && nodes.size === 0) continue;
    out.push(...trianglesOf(pick === "sidewalks" ? buildStreetChunk(net, terrain, c, segs, nodes).sidewalks : buildRoadChunk(net, terrain, c, segs, nodes)[pick]));
  }
  return out;
}

const near = (a: readonly number[], hex: number) => linearRgb(hex).every((v, k) => Math.abs(v - (a[k] ?? 0)) < 1e-6);
/** The surface triangles of colour `hex`, as the range of offsets right of the centre line each spans. */
const spans = (tris: Triangle[], hex: number) =>
  [...new Set(tris.filter((t) => near(t.rgb, hex)).map((t) => {
    const o = t.at.map((p) => p[2] - 4650);
    return `${Math.min(...o).toFixed(1)}:${Math.max(...o).toFixed(1)}`;
  }))].sort();

describe("the strips of a row with bus and bike lanes", () => {
  it("no car drives in them", () => {
    for (const id of ["avenueBus", "avenueBike", "streetBike"]) {
      expect(laneCentres(builtIn(id)), id).toEqual([
        { offset: -1.5, direction: "backward" },
        { offset: 1.5, direction: "forward" },
      ]);
      expect(drivingOffsets(builtIn(id), true), id).toEqual([1.5]);
      expect(drivingOffsets(builtIn(id), false), id).toEqual([1.5]);
    }
  });

  it("are bands of their own colour, inside the sidewalks", () => {
    expect(surfaceBands(builtIn("avenueBus")).map((b) => [b.surface, b.from, b.to])).toEqual([
      ["asphalt", -9, -6],
      ["busLane", -6, -3],
      ["asphalt", -3, 3],
      ["busLane", 3, 6],
      ["asphalt", 6, 9],
    ]);
    expect(surfaceBands(builtIn("streetBike")).map((b) => [b.surface, b.from, b.to])).toEqual([
      ["asphalt", -6, -4.5],
      ["bikeLane", -4.5, -3],
      ["asphalt", -3, 3],
      ["bikeLane", 3, 4.5],
      ["asphalt", 4.5, 6],
    ]);
  });

  it("a solid line lies beside each, on its own edge, and a protected bike lane has a kerb there instead", () => {
    const w = ROADS.markings.width / 2;
    for (const id of ["avenueBus", "streetBike"]) {
      expect(slotPaint(builtIn(id)).filter((p) => p.role === "sideLane"), id).toEqual([
        { offset: -3 - w, colour: "white", dashed: false, role: "sideLane" },
        { offset: 3 + w, colour: "white", dashed: false, role: "sideLane" },
      ]);
      expect(bikeKerbs(builtIn(id)), id).toEqual([]);
    }
    const bike = builtIn("avenueBike");
    expect(slotPaint(bike).filter((p) => p.role === "sideLane")).toEqual([]);
    const k = ROADS.sideLanes.kerbWidth;
    expect(bikeKerbs(bike)).toEqual([
      { from: -3 - k, to: -3 },
      { from: 3, to: 3 + k },
    ]);
  });

  it("two halves of bike lane side by side are one protected lane, and a verge beside one needs no kerb", () => {
    const halves = withRow("sidewalk", "lane-backward", "lane-forward", "lane-forward", "bikeLane-half", "bikeLane-half", "sidewalk");
    expect(stripsOf(halves).filter((s) => s.kind === "bikeLane").map((s) => [s.from, s.to])).toEqual([[3, 6]]);
    expect(bikeKerbs(halves)).toHaveLength(1);
    const verged = withRow("sidewalk", "lane-backward", "lane-forward", "verge", "bikeLane", "sidewalk");
    expect(bikeKerbs(verged)).toEqual([]);
    expect(slotPaint(verged).filter((p) => p.role === "sideLane")).toEqual([]);
  });

  it("a line parts a bus lane from the bike lane outside it, a dashed one two bus lanes", () => {
    const both = withRow("sidewalk", "lane-backward", "lane-forward", "busLane-forward", "busLane-forward", "bikeLane-half", "sidewalk-half");
    expect(slotPaint(both).filter((p) => p.role === "sideLane").map((p) => [Math.round(p.offset), p.dashed])).toEqual([
      [0, false],
      [3, true],
      [6, false],
    ]);
  });

  it("each runs the way of the cars beside it, and a one-way's bike lanes run its way on either side", () => {
    expect(sideLanes(builtIn("avenueBus")).map((l) => [l.mark, l.offset, l.width, l.direction])).toEqual([
      ["bus", -4.5, 3, "backward"],
      ["bus", 4.5, 3, "forward"],
    ]);
    const k = ROADS.sideLanes.kerbWidth;
    expect(sideLanes(builtIn("avenueBike")).map((l) => [l.mark, l.offset, l.direction])).toEqual([
      ["bike", -4.5 - k / 2, "backward"],
      ["bike", 4.5 + k / 2, "forward"],
    ]);
    const oneWay = withRow("sidewalk", "bikeLane-half", "lane-forward", "lane-forward", "bikeLane-half", "sidewalk");
    expect(sideLanes(oneWay).map((l) => l.direction)).toEqual(["forward", "forward"]);
  });
});

describe("a road with each kind of lane, drawn", () => {
  it("lays red or green on both sides, which take the traffic colour with the road", () => {
    for (const [id, hex, spansOf] of [
      ["avenueBus", ROADS.strips.busLane, ["-6.0:-3.0", "3.0:6.0"]],
      ["avenueBike", ROADS.strips.bikeLane, ["-6.0:-3.0", "3.0:6.0"]],
      ["streetBike", ROADS.strips.bikeLane, ["-4.5:-3.0", "3.0:4.5"]],
    ] as const) {
      const surface = drawn(road(id), "surface");
      expect(spans(surface, hex), id).toEqual(spansOf);
      for (const t of surface) expect(t.seg, id).toBe(0);
    }
  });

  it("paints the marks and side lines apart from the other markings, each inside its lane", () => {
    for (const [id, inner, outer] of [["avenueBus", 3, 6], ["avenueBike", 3 + ROADS.sideLanes.kerbWidth, 6], ["streetBike", 3, 4.5]] as const) {
      const net = road(id);
      const marks = drawn(net, "laneMarks");
      expect(marks.length, id).toBeGreaterThan(0);
      for (const side of [-1, 1]) expect(marks.some((t) => t.at.every((p) => (p[2] - 4650) * side > 0)), id).toBe(true);
      for (const t of marks) for (const p of t.at) {
        const o = Math.abs(p[2] - 4650);
        expect(o, id).toBeGreaterThanOrEqual(inner - 1e-3);
        expect(o, id).toBeLessThanOrEqual(outer + 1e-3);
      }
      // Only the centre line is left to the markings.
      for (const t of drawn(net, "markings")) for (const p of t.at) expect(Math.abs(p[2] - 4650), id).toBeLessThan(0.2);
    }
    expect(drawn(road("avenue"), "laneMarks")).toEqual([]);
  });

  it("the marks read the right way up from either way: one side's are the other's turned half round", () => {
    for (const id of ["avenueBus", "avenueBike", "streetBike"]) {
      const f = segPath(road(id), 0);
      const middle = f.point(f.length / 2);
      const marks = drawn(road(id), "laneMarks").map((t) => t.at.map((p) => [p[0] - middle.x, p[2] - middle.z]));
      const key = (x: number, z: number) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
      const points = new Set(marks.flat().map(([x, z]) => key(x ?? 0, z ?? 0)));
      const turned = [...marks.flat()].filter(([x, z]) => {
        // A neighbouring centimetre, for what rounds either way.
        for (const dx of [-0.01, 0, 0.01]) for (const dz of [-0.01, 0, 0.01]) if (points.has(key(-(x ?? 0) + dx, -(z ?? 0) + dz))) return false;
        return true;
      });
      expect(turned, id).toEqual([]);
      // And not mirrored: the B, on the reader's left, is not the S.
      const mirrored = marks.flat().filter(([x, z]) => !points.has(key(x ?? 0, -(z ?? 0))));
      expect(mirrored.length, id).toBeGreaterThan(0);
    }
  });

  it("the forward lane's BUS starts with the B: its stem, the word's longest stroke on the reader's left, is nearest the centre line", () => {
    const f = segPath(road("avenueBus"), 0);
    expect(f.frame(0).dx).toBeCloseTo(1, 6);
    // Reading along +x, the reader's left is -z, nearer the centre line. Full-height strokes there are the B's stem and the U's two; the S has none.
    const full = drawn(road("avenueBus"), "laneMarks")
      .filter((t) => t.at.every((p) => p[2] > 4650 + 3.2))
      .filter((t) => {
        const x = t.at.map((p) => p[0]);
        return Math.abs(Math.max(...x) - Math.min(...x) - ROADS.sideLanes.bus.length) < 1e-2;
      })
      .map((t) => Math.min(...t.at.map((p) => p[2] - 4650)));
    const stems = [...new Set(full.map((o) => o.toFixed(1)))].sort();
    expect(stems).toHaveLength(3);
    // The middle of the lane is at 4.5: B and U lie short of the S, which is past it.
    for (const s of stems) expect(Number(s)).toBeLessThan(4.5 + ROADS.sideLanes.bus.letter / 2);
  });

  it("raises a kerb along a protected lane on the road's own surface, and none along a painted one", () => {
    const kerbed = drawn(road("avenueBike"), "sidewalks").filter((t) => t.at.every((p) => Math.abs(p[2] - 4650) < 5));
    expect(kerbed.length).toBeGreaterThan(0);
    const h = ROADS.sidewalks.kerbHeight;
    let top = -Infinity;
    for (const t of kerbed) for (const [x, y, z] of t.at) {
      const o = Math.abs(z - 4650);
      expect(o).toBeGreaterThanOrEqual(3 - 1e-3);
      expect(o).toBeLessThanOrEqual(3 + ROADS.sideLanes.kerbWidth + 1e-3);
      top = Math.max(top, y - heightAt(terrain, x, z));
    }
    expect(top).toBeGreaterThan(h - 0.05);
    for (const id of ["avenueBus", "streetBike"]) {
      const edge = id === "streetBike" ? 4.4 : 5.9;
      expect(drawn(road(id), "sidewalks").filter((t) => t.at.every((p) => Math.abs(p[2] - 4650) < edge)), id).toEqual([]);
    }
  });

  it("opens a protected lane's kerb where a narrower road leaves across it, and only on that side", () => {
    const state = createBareState(SEED);
    creditMilestones(state, 20);
    send(state, "CreateRoadType", { name: "No sidewalks", class: "medium", slots: ["shoulder", "bikeLane", "lane-backward", "lane-forward", "bikeLane", "shoulder"] });
    send(state, "BuildRoad", { from: { x: 4150, z: 4650 }, to: { x: 4350, z: 4650 }, type: "custom:1" });
    send(state, "BuildRoad", { from: { x: 4250, z: 4650 }, to: { x: 4350, z: 4717 }, type: "highwayRamp" });
    const net = state.roads;
    const node = net.nodeX.findIndex((x, n) => x === 4250 && net.nodeZ[n] === 4650);
    const open = junctionAt(net, node)?.gores?.[0]?.open;
    if (!open) throw new Error("no gore");
    const mid = 4250 + (Math.max(0, open[0]) + open[1]) / 2;
    const kerbs = drawn(net, "sidewalks");
    const over = (side: number, x: number) =>
      kerbs.some((t) => t.at.every((p) => (p[2] - 4650) * side > 0) && Math.min(...t.at.map((p) => p[0])) < x && Math.max(...t.at.map((p) => p[0])) > x);
    expect(over(1, mid)).toBe(false);
    expect(over(-1, mid)).toBe(true);
    expect(over(1, 4200)).toBe(true);
  });

  it("stop at a junction's edge: the colour at the cut, the marks and the kerb short of the crossing", () => {
    for (const [id, hex] of [["avenueBus", ROADS.strips.busLane], ["avenueBike", ROADS.strips.bikeLane]] as const) {
      const net = road(id, true);
      const node = Array.from(net.nodeX).findIndex((x, n) => x === 4250 && net.nodeZ[n] === 4650);
      const j = junctionAt(net, node);
      expect(j).not.toBeNull();
      for (let seg = 0; seg < net.segFlags.length; seg++) {
        const f = liveRoadSegment(net, seg) ? segPath(net, seg) : null;
        if (!f || f.type.id !== id) continue;
        const fromA = net.segA[seg] === node;
        const trim = j?.trims[j.segs.indexOf(seg)] ?? 0;
        const cross = crossingsOf(net, seg, f, fromA ? trim : 0, fromA ? f.length : f.length - trim, (n) => junctionAt(net, n));
        expect(fromA ? cross.a : cross.b, `${id} has a crossing`).not.toBeNull();
        const past = trim + ROADS.crossings.gap + ROADS.crossings.length;
        const east = f.point(f.length / 2).x > 4250;
        const reach = (tris: Triangle[]) => Math.min(...tris.flatMap((t) => t.at).filter((p) => p[0] > 4250 === east).map((p) => Math.abs(p[0] - 4250)));
        expect(reach(drawn(net, "surface").filter((t) => near(t.rgb, hex)))).toBeCloseTo(trim, 2);
        expect(reach(drawn(net, "laneMarks"))).toBeGreaterThan(past);
        if (id === "avenueBike") expect(reach(drawn(net, "sidewalks").filter((t) => t.at.every((p) => Math.abs(p[2] - 4650) < 5 && Math.abs(p[2] - 4650) > 2.9 && Math.abs(p[0] - 4250) > trim)))).toBeGreaterThan(past);
      }
    }
  });
});

describe("the lane marks' preset", () => {
  it("are on at Balanced and High, and off at Low", () => {
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(featureOn("laneMarks", "low", backend)).toBe(false);
      expect(featureOn("laneMarks", "balanced", backend)).toBe(true);
      expect(featureOn("laneMarks", "high", backend)).toBe(true);
    }
  });
});
