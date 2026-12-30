// M6-05 (#1059): the bus stop tool and the stops drawn. Where a stop's sign
// and shelter stand on each road, clear of junctions, street lights, drives
// and the street props; the layer that draws and picks them; and the tool
// run on a sim state the way the page runs it on the mirror's copy.
import { beforeAll, describe, expect, it } from "vitest";
import { InstancedMesh, Scene } from "three/webgpu";
import {
  STOPS_BALANCE,
  createBareState,
  creditMilestones,
  fundCity,
  generateTerrain,
  heightAt,
  planPlaceStop,
  readStop,
  roadTypeIndex,
  step,
  submit,
  type CommandResult,
  type SimState,
  type Terrain,
} from "@city-council/sim";
import { BUS_STOPS, ROADS, featureOn } from "../src/render/config";
import { createBusStopLayer, type BusStopLayer } from "../src/render/bus-stop-meshes";
import { placeStopPieces, type StopPlace } from "../src/render/bus-stops";
import { chunkAt, kerbRuns, roadsideSpan, segPath } from "../src/render/road-geometry";
import { roadside } from "../src/render/road-strips";
import { inFrontOfDrive, placeStreetProps } from "../src/render/street-props";
import { DECOR_STRIDE } from "../src/render/decor";
import { INITIAL_ROAD_TOOL, type RoadToolState } from "../src/tools/road-tool";
import { INITIAL_STOP_TOOL, StopToolController, previewStop, type StopToolState } from "../src/tools/stop-tool";
import { stopToolLines } from "../src/ui/StopReadout";
import { CommandCues } from "../src/sound/command-cues";

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000) (road-geometry.test.ts).
const SEED = 2026;
const NONE = -1;
let terrain: Terrain;
beforeAll(() => {
  terrain = generateTerrain(SEED);
});

let seq = 0;
function run(state: SimState, type: string, payload: unknown): CommandResult {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (result.ok) do step(state);
    while (state.pending.length > 0);
  return result;
}
function build(state: SimState, type: string, from: [number, number], to: [number, number]): void {
  const result = run(state, "BuildRoad", { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
}
function city(roads: [string, [number, number], [number, number]][]): SimState {
  const state = createBareState(SEED);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  for (const [type, from, to] of roads) build(state, type, from, to);
  return state;
}
/** Places a stop and returns its id. */
function place(state: SimState, x: number, z: number): number {
  const plan = planPlaceStop(state, { x, z });
  if (!plan.ok) throw new Error(plan.reason);
  expect(run(state, "PlaceStop", { x, z })).toEqual({ ok: true });
  return plan.plan.id;
}
/** Where stop `id` is drawn, with `mouths` in front of it. */
function drawn(state: SimState, id: number, mouths: Float32Array | null = null): StopPlace {
  const s = readStop(state.stops, id);
  const p = placeStopPieces(state.roads, terrain, s.seg, s.along, [mouths]);
  if (!p) throw new Error("the stop is not drawn");
  return p;
}

describe("where a stop is drawn", () => {
  it("stands a shelter and a sign on the right-hand sidewalk, and a sign across a two-way road", () => {
    for (const [type, width] of [["street", 12], ["avenue", 18], ["streetBike", 12]] as const) {
      const state = city([[type, [4150, 4600], [4450, 4600]]]);
      const p = drawn(state, place(state, 4300, 4600));
      expect(p.pieces.map((q) => q.kind), type).toEqual(["shelter", "sign", "sign"]);
      const { kerb } = roadside(segPath(state.roads, p.seg).type, 1);
      for (const [k, q] of p.pieces.entries()) {
        // Drawn west to east, so the right is south, z rising.
        const out = (q.z - 4600) * (k < 2 ? 1 : -1);
        expect(out, `${type} ${q.kind}`).toBeGreaterThan(kerb);
        expect(out, `${type} ${q.kind}`).toBeLessThan(width / 2);
        expect(q.y).toBeCloseTo(heightAt(terrain, q.x, q.z) + ROADS.sidewalks.kerbHeight);
        // The model's +z turned to the road.
        expect(Math.cos(q.angle)).toBeCloseTo(k < 2 ? -1 : 1);
      }
      // Each sign ahead of the stop, the way its side drives: east on the right, west across.
      expect(p.pieces[1]?.x).toBeGreaterThan(p.pieces[0]?.x ?? 0);
      expect(p.pieces[2]?.x).toBeLessThan(p.pieces[0]?.x ?? 0);
      expect(p.pads).toHaveLength(2);
    }
  });

  it("stands on one side alone of a one-way", () => {
    const state = city([["oneWay", [4150, 4600], [4450, 4600]]]);
    const p = drawn(state, place(state, 4300, 4600));
    expect(p.pieces.map((q) => q.kind)).toEqual(["shelter", "sign"]);
    expect(p.pads).toHaveLength(1);
  });

  it("slides off a junction, a street light and a drive, and no further than it needs", () => {
    const state = city([
      ["street", [4150, 4600], [4300, 4600]],
      ["street", [4300, 4600], [4450, 4600]],
      ["street", [4300, 4500], [4300, 4600]],
    ]);
    const id = place(state, 4302, 4600);
    const p = drawn(state, id);
    const span = roadsideSpan(state.roads, terrain, p.seg);
    if (!span) throw new Error("no roadside");
    const xs = p.pieces.map((q) => q.x);
    const from = segPath(state.roads, p.seg).point(span.from).x;
    const to = segPath(state.roads, p.seg).point(span.to).x;
    for (const x of xs) {
      expect(x).toBeGreaterThan(Math.min(from, to));
      expect(x).toBeLessThan(Math.max(from, to));
    }
    // In the open the drawn place is the stop's own, give or take a street light.
    const far = drawn(state, place(state, 4410, 4600));
    expect(Math.abs((far.pieces[0]?.x ?? 0) - 4410)).toBeLessThanOrEqual(BUS_STOPS.slide);
    // A drive opening right where it stands moves it, and the place it moves to is clear.
    const shelter = far.pieces[0];
    if (!shelter) throw new Error("no shelter");
    const mouth = Float32Array.from([shelter.x - 1.5, 4606, shelter.x + 1.5, 4606]);
    const moved = drawn(state, 1, mouth);
    const at = moved.pieces[0]?.x ?? 0;
    expect(at).not.toBeCloseTo(shelter.x);
    expect(Math.abs(at - 4410)).toBeLessThanOrEqual(BUS_STOPS.slide + 1e-6);
    expect(inFrontOfDrive(mouth, at, 4605, 2)).toBe(false);
  });

  it("stays on a road too short to clear its junctions, and is not drawn off the ground", () => {
    const state = city([
      ["avenue", [4300, 4500], [4300, 4700]],
      ["avenue", [4326, 4500], [4326, 4700]],
      ["street", [4300, 4600], [4326, 4600]],
    ]);
    const net = state.roads;
    const short = Array.from(net.segType.keys()).find((s) => net.segType[s] === roadTypeIndex("street"));
    if (short === undefined) throw new Error("no street");
    const p = placeStopPieces(net, terrain, short, 8 * 3);
    for (const q of p?.pieces ?? []) expect(q.x).toBeGreaterThan(4300);
    expect(p?.pieces.length).toBe(3);
    expect(placeStopPieces(net, terrain, 9999, 0)).toBeNull();
  });

  it("keeps street trees and hydrants out of the way", () => {
    const state = city([["avenue", [4150, 4600], [4450, 4600]]]);
    const p = drawn(state, place(state, 4300, 4600));
    const chunk = chunkAt(4300, 4600);
    const near = (clear: Float32Array | null) => {
      const props = placeStreetProps(SEED, terrain, chunk, kerbRuns(state.roads, terrain, [p.seg]), clear, "high", 1);
      let n = 0;
      for (let o = 0; o < props.trees.data.length; o += DECOR_STRIDE) if (inFrontOfDrive(Float32Array.from(p.clear), props.trees.data[o] ?? 0, props.trees.data[o + 2] ?? 0)) n++;
      return n;
    };
    expect(near(null)).toBeGreaterThan(0);
    expect(near(Float32Array.from(p.clear))).toBe(0);
  });
});

describe("the layer", () => {
  const meshes = (scene: Scene) => {
    const out: InstancedMesh[] = [];
    scene.traverse((o) => {
      if (o instanceof InstancedMesh) out.push(o);
    });
    return out;
  };
  /** Straight down at the middle of `p`'s piece `k`. */
  const downOn = (p: StopPlace | null, k: number) => {
    const q = p?.pieces[k];
    if (!q) throw new Error("no piece");
    return { ox: q.x, oy: q.y + 200, oz: q.z, dx: 0, dy: -1, dz: 0 };
  };
  const shown = (layer: BusStopLayer) => {
    layer.setBand("street");
    layer.setShelters(true);
  };

  it("draws one mesh of signs and one of shelters, in the street and district bands, with no shelter at Low", () => {
    const state = city([
      ["street", [4150, 4600], [4450, 4600]],
      ["oneWay", [4150, 4700], [4450, 4700]],
    ]);
    place(state, 4200, 4600);
    place(state, 4320, 4600);
    place(state, 4260, 4700);
    const scene = new Scene();
    const layer = createBusStopLayer(terrain, scene, () => null);
    // Hidden with one instance each before there is a stop, so a preset's precompile finds them.
    expect(meshes(scene).map((m) => [m.visible, m.count])).toEqual([[false, 1], [false, 1]]);
    layer.show(state.roads, state.stops);
    expect(layer.flush()).toEqual([chunkAt(4200, 4600)]);
    shown(layer);
    expect(meshes(scene)).toHaveLength(2);
    expect(layer.counts()).toEqual({ signs: 5, shelters: 3 });
    layer.setBand("district");
    expect(layer.counts()).toEqual({ signs: 5, shelters: 3 });
    layer.setShelters(false);
    expect(layer.counts()).toEqual({ signs: 5, shelters: 0 });
    layer.setBand("city");
    expect(layer.counts()).toEqual({ signs: 0, shelters: 0 });
    layer.setBand("street");
    layer.setVisible(false);
    expect(layer.counts()).toEqual({ signs: 0, shelters: 0 });
    expect(featureOn("busShelters", "low", "webgpu")).toBe(false);
    expect(featureOn("busShelters", "balanced", "webgl2")).toBe(true);
    layer.dispose();
    expect(meshes(scene)).toHaveLength(0);
  });

  it("follows the stops and their roads, and names only the chunks where one moved", () => {
    const state = city([["street", [4150, 4600], [4450, 4600]]]);
    const layer = createBusStopLayer(terrain, new Scene(), () => null);
    shown(layer);
    layer.show(state.roads, state.stops);
    expect(layer.flush()).toEqual([]);
    const id = place(state, 4300, 4600);
    layer.show(state.roads, state.stops);
    const chunk = chunkAt(4300, 4600);
    expect(layer.flush()).toEqual([chunk]);
    expect(layer.clear(chunk)).toHaveLength(8);
    expect(layer.clear(chunk + 1)).toBeNull();
    // Nothing changed, or a road elsewhere did.
    layer.show(state.roads, state.stops);
    expect(layer.flush()).toEqual([]);
    layer.stale([chunk]);
    expect(layer.flush()).toEqual([]);
    // Widened under it, the stop's pieces move out with the kerb.
    const before = layer.place(id)?.pieces[0]?.z ?? 0;
    expect(run(state, "UpgradeRoad", { segments: [state.stops.seg[id] ?? NONE], ends: [endsOf(state, state.stops.seg[id] ?? NONE)], types: ["street"], type: "avenue" })).toEqual({ ok: true });
    layer.stale([chunk]);
    layer.show(state.roads, state.stops);
    expect(layer.flush()).toEqual([chunk]);
    expect(layer.place(id)?.pieces[0]?.z).toBeCloseTo(before + 3);
    expect(run(state, "RemoveStop", { stop: id })).toEqual({ ok: true });
    layer.show(state.roads, state.stops);
    expect(layer.flush()).toEqual([chunk]);
    expect(layer.clear(chunk)).toBeNull();
    expect(layer.place(id)).toBeNull();
    expect(layer.counts()).toEqual({ signs: 0, shelters: 0 });
  });

  it("is picked by its shelter or either sign, and not by the road between them or while hidden", () => {
    const state = city([["avenue", [4150, 4600], [4450, 4600]]]);
    const a = place(state, 4200, 4600);
    const b = place(state, 4400, 4600);
    const layer = createBusStopLayer(terrain, new Scene(), () => null);
    shown(layer);
    layer.show(state.roads, state.stops);
    layer.flush();
    for (const id of [a, b]) for (const k of [0, 1, 2]) expect(layer.pick(downOn(layer.place(id), k))?.stop, `stop ${id}, piece ${k}`).toBe(id);
    const g = heightAt(terrain, 4200, 4600);
    expect(layer.pick({ ox: 4200, oy: g + 200, oz: 4600, dx: 0, dy: -1, dz: 0 })).toBeNull();
    // Stopped short, as by a hill in front of it.
    expect(layer.pick(downOn(layer.place(a), 0), 100)).toBeNull();
    // At Low there is no shelter to point at.
    layer.setShelters(false);
    expect(layer.pick(downOn(layer.place(a), 0))).toBeNull();
    expect(layer.pick(downOn(layer.place(a), 1))?.stop).toBe(a);
    layer.setVisible(false);
    expect(layer.pick(downOn(layer.place(a), 1))).toBeNull();
  });
});

/** Segment `seg`'s end nodes' places, as a road command names them. */
function endsOf(state: SimState, seg: number) {
  const net = state.roads;
  const [a, b] = [net.segA[seg] ?? 0, net.segB[seg] ?? 0];
  return [net.nodeX[a], net.nodeZ[a], net.nodeX[b], net.nodeZ[b]];
}

describe("the stop tool", () => {
  function setup(state: SimState) {
    let ui: RoadToolState & StopToolState = { ...INITIAL_ROAD_TOOL, ...INITIAL_STOP_TOOL };
    const sent: unknown[] = [];
    let version = 0;
    const tool = new StopToolController({
      get: () => ui,
      set: (patch) => {
        ui = { ...ui, ...patch };
      },
      city: () => state,
      version: () => version,
      plan: (payload) => planPlaceStop(state, payload),
      send: (payload) => {
        sent.push(payload);
        const result = run(state, "PlaceStop", payload);
        version++;
        return Promise.resolve(result);
      },
    });
    return { tool, sent, ui: () => ui };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const over = (x: number, z: number, segment = NONE) => ({ ground: { x, z }, segment });

  it("shows the stop at the snapped point with its price, and a click places it and leaves the tool on", async () => {
    const state = city([["street", [4150, 4600], [4450, 4600]]]);
    const { tool, sent, ui } = setup(state);
    expect(tool.preview(over(4300, 4606))).toBeNull();
    tool.toggle();
    expect(ui().tool).toBe("stop");
    const plan = planPlaceStop(state, { x: 4300, z: 4606 });
    if (!plan.ok) throw new Error(plan.reason);
    expect(tool.preview(over(4300, 4606))).toMatchObject({ ok: true, price: STOPS_BALANCE.price, reason: null, refusal: null, seg: plan.plan.seg, along: plan.plan.along });
    tool.click(over(4300, 4606));
    expect(ui().stopPending).toHaveLength(1);
    await settle();
    expect(sent).toEqual([{ x: 4300, z: 4606 }]);
    expect(ui()).toMatchObject({ tool: "stop", stopPending: [], stopNote: null });
    expect(readStop(state.stops, 0)).toMatchObject({ x: 4300, z: 4600 });
    expect(tool.escape()).toBe(true);
    expect(tool.escape()).toBe(false);
  });

  it("says why a place is refused, keeps a ghost on the road, and sends nothing", () => {
    const state = city([
      ["street", [4150, 4600], [4450, 4600]],
      ["highway", [4150, 4800], [4650, 4800]],
    ]);
    place(state, 4300, 4600);
    const { tool, sent, ui } = setup(state);
    tool.toggle();
    const close = tool.preview(over(4340, 4603));
    expect(close).toMatchObject({ ok: false, reason: "Another stop stands within 100 m", seg: state.stops.seg[0] });
    tool.click(over(4340, 4603));
    expect(ui().stopNote).toBe("Another stop stands within 100 m");
    const highway = Array.from(state.roads.segType.keys()).find((s) => state.roads.segType[s] === roadTypeIndex("highway")) ?? NONE;
    expect(tool.preview(over(4350, 4804, highway))).toMatchObject({ ok: false, reason: "A stop can't stand on a highway", seg: highway, along: 200 * 8 });
    // Open ground shows nothing, and a click there says what is missing.
    expect(tool.preview(over(4300, 4700))).toBeNull();
    tool.click(over(4300, 4700));
    expect(ui().stopNote).toMatch(/There is none in reach here/);
    expect(sent).toEqual([]);
  });

  it("is refused on a raised deck, though the ground behind it is by a street", () => {
    const state = city([
      ["street", [4150, 4600], [4450, 4600]],
      ["highway", [4150, 4640], [4650, 4640]],
    ]);
    const { tool, sent, ui } = setup(state);
    tool.toggle();
    const highway = Array.from(state.roads.segType.keys()).find((s) => state.roads.segType[s] === roadTypeIndex("highway")) ?? NONE;
    expect(tool.preview(over(4300, 4604))).toMatchObject({ ok: true });
    const onDeck = { ...over(4300, 4604, highway), deck: highway };
    expect(tool.preview(onDeck)).toMatchObject({ ok: false, reason: "A stop can't stand on a highway", seg: highway });
    tool.click(onDeck);
    expect(ui().stopNote).toBe("A stop can't stand on a highway");
    expect(sent).toEqual([]);
  });

  it("still sends a stop the treasury cannot pay for, so the refusal is the sim's", async () => {
    const state = city([["street", [4150, 4600], [4450, 4600]]]);
    fundCity(state, -1_000_000_000);
    const { tool, sent, ui } = setup(state);
    tool.toggle();
    const p = tool.preview(over(4300, 4600));
    expect(p).toMatchObject({ ok: true, reason: null });
    expect(p?.refusal).toBeTruthy();
    tool.click(over(4300, 4600));
    await settle();
    expect(sent).toHaveLength(1);
    expect(ui().stopNote).toBe(p?.refusal);
  });

  it("reads the road's name, its ways and the reason beside the pointer", () => {
    const state = city([["avenue", [4150, 4600], [4450, 4600]]]);
    const plan = (p: { x: number; z: number }) => planPlaceStop(state, p);
    const p = previewStop(state, over(4300, 4600), plan);
    if (!p) throw new Error("no preview");
    expect(stopToolLines(p, { type: roadTypeIndex("avenue"), oneWay: false })).toEqual({ title: "Place a bus stop", detail: "Avenue · both directions", reason: null });
    expect(stopToolLines(p, { type: roadTypeIndex("oneWay"), oneWay: true }).detail).toBe("One-way · one direction");
    expect(stopToolLines({ ...p, ok: false, reason: "No" }, null)).toMatchObject({ detail: "", reason: "No" });
  });

  it("sounds as building does when it lands, and as the bulldozer when it goes", () => {
    const cues = new CommandCues();
    expect(cues.cueFor("PlaceStop", {}, { ok: true })).toBe("road");
    expect(cues.cueFor("RemoveStop", {}, { ok: true })).toBe("bulldoze");
    expect(cues.cueFor("PlaceStop", {}, { ok: false, reason: "no" })).toBe("reject");
  });
});
