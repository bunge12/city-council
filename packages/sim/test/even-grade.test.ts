import { describe, expect, it } from "vitest";
import {
  AUTO_LEVEL,
  LEVEL_BORE,
  LEVEL_GROUND,
  LEVEL_VIADUCT,
  ROAD_LEVELS,
  ROAD_LEVEL_COSTS,
  ROAD_TYPES,
  heightAlong,
  heightAt,
  planRoad,
  type RoadPlan,
  type RoadType,
  type Terrain,
} from "../src/index";
import { buildRoad } from "../src/roads/build";
import { levelCostMultiplier, segmentShape } from "../src/roads/levels";
import { checkRoadNetwork, createRoadNetwork, isSegment, type RoadNetwork } from "../src/roads/network";
import { sectionable } from "../src/roads/edit";
import { deserialize, hashState, serialize, step, submit } from "../src/index";
import fixtureJson from "./fixtures/replay/even-grade.json";
import { expectReplay, fixtureStart, type ReplayFixture } from "./replay-helper";

const fixture = fixtureJson as ReplayFixture;

// #967: a road built on Auto runs on an even grade between its ends, and
// becomes a tunnel where that line is deep under the ground and a bridge
// where it is high above it.

function typeOf(id: string): RoadType {
  const type = ROAD_TYPES.find((t) => t.id === id);
  if (!type) throw new RangeError(id);
  return type;
}

const street = typeOf("street");

/** A 1024 m map whose height is `h(x, z)` at each 16 m sample, with the water at 10 m. */
function synthetic(h: (x: number, z: number) => number): Terrain {
  const samples = 64;
  const spacing = 16;
  const heights = new Float32Array(samples * samples);
  for (let j = 0; j < samples; j++) for (let i = 0; i < samples; i++) heights[j * samples + i] = h(i * spacing, j * spacing);
  const empty = new Uint8Array(samples * samples);
  return { seed: 0, samples, spacing, heights, waterLevel: 10, fertile: empty, forest: empty, ore: empty, buildableShare: 1, attempts: 1 };
}

/** A hill 50 m high, 200 m across, on ground at 20 m, centred on x = 512. Far too steep to drive over. */
const HILL = synthetic((x) => {
  const u = (x - 512) / 100;
  return 20 + (u * u < 1 ? 50 * (1 - u * u) : 0);
});

/** A valley 25 m deep, 240 m across, in ground at 40 m, centred on x = 512. Its floor is dry. */
const VALLEY = synthetic((x) => {
  const u = (x - 512) / 120;
  return 40 - (u * u < 1 ? 25 * (1 - u * u) : 0);
});

/** Ground at 20 m with a lake from x = 448 to 576 at 0 m. */
const LAKE = synthetic((x) => (x >= 448 && x <= 576 ? 0 : 20));

function payload(from: [number, number], to: [number, number], level: string | undefined = AUTO_LEVEL, type = "street") {
  const p: Record<string, unknown> = { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type };
  if (level !== undefined) p["level"] = level;
  return p;
}

function plan(net: RoadNetwork, terrain: Terrain, p: unknown): RoadPlan {
  const result = planRoad(net, terrain, p);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.plan;
}

function reason(net: RoadNetwork, terrain: Terrain, p: unknown): string {
  const result = planRoad(net, terrain, p);
  expect(result.ok, "the road should be refused").toBe(false);
  return result.ok ? "" : result.reason;
}

function liveSegments(net: RoadNetwork): number[] {
  const out: number[] = [];
  for (let seg = 0; seg < net.segA.length; seg++) if (isSegment(net, seg)) out.push(seg);
  return out;
}

describe("a road on Auto through a hill", () => {
  it("is refused on the ground, where it would drape over the hill", () => {
    const net = createRoadNetwork();
    expect(reason(net, HILL, payload([304, 512], [720, 512], "ground"))).toMatch(/^Too steep/);
  });

  it("becomes ground, a tunnel and ground, with each portal on the ground", () => {
    const net = createRoadNetwork();
    const p = plan(net, HILL, payload([304, 512], [720, 512]));
    expect(p.auto).toBe(true);
    expect(p.levels).toEqual([LEVEL_GROUND, LEVEL_BORE, LEVEL_GROUND]);
    // The portals stand near the foot of the hill, where the line meets the ground.
    const portalA = p.stops[1];
    const portalB = p.stops[2];
    expect(portalA?.x).toBeGreaterThan(390);
    expect(portalA?.x).toBeLessThan(430);
    expect(portalB?.x).toBeGreaterThan(594);
    expect(portalB?.x).toBeLessThan(634);
    expect(p.tunnelLength).toBeCloseTo((portalB?.x ?? 0) - (portalA?.x ?? 0), 6);
    expect(p.bridgeLength).toBe(0);
    // The tunnel is priced as a tunnel, the rest as ground road.
    const ground = p.length - p.tunnelLength;
    expect(p.cost).toBe(Math.round(ground * street.buildCostPerMetre + p.tunnelLength * street.buildCostPerMetre * levelCostMultiplier(LEVEL_BORE, street)));
  });

  it("builds a tunnel whose surface runs level under the hill", () => {
    const net = createRoadNetwork();
    const segs = buildRoad(net, HILL, plan(net, HILL, payload([304, 512], [720, 512])));
    expect(checkRoadNetwork(net)).toBeNull();
    const tunnel = segs[1] ?? -1;
    expect(net.segLevelA[tunnel]).toBe(LEVEL_BORE);
    expect(net.segLevelB[tunnel]).toBe(LEVEL_BORE);
    const shape = segmentShape(net, tunnel);
    // Halfway along, under the top of the hill, the road is at the height of its ends, 50 m down.
    expect(heightAlong(HILL, shape, 0.5)).toBeCloseTo(20, 3);
    expect(heightAt(HILL, 512, 512) - heightAlong(HILL, shape, 0.5)).toBeGreaterThan(45);
    // Taken whole by the bulldozer and the upgrade tool, like a bridge.
    expect(sectionable(net, tunnel)).toBe(false);
  });

  it("passes under a road over the hill without a junction", () => {
    const net = createRoadNetwork();
    const over = buildRoad(net, HILL, plan(net, HILL, payload([512, 400], [512, 640], "ground")));
    const before = liveSegments(net);
    const p = plan(net, HILL, payload([304, 512], [720, 512]));
    expect(p.levels).toEqual([LEVEL_GROUND, LEVEL_BORE, LEVEL_GROUND]);
    expect(p.stops.every((s) => s.splits.length === 0)).toBe(true);
    buildRoad(net, HILL, p);
    // The road over the hill is still one segment.
    expect(before.every((seg) => isSegment(net, seg))).toBe(true);
    expect(isSegment(net, over[0] ?? -1)).toBe(true);
  });

  it("joins a road it crosses on the ground", () => {
    const net = createRoadNetwork();
    buildRoad(net, HILL, plan(net, HILL, payload([344, 400], [344, 640], "ground")));
    const p = plan(net, HILL, payload([304, 512], [720, 512]));
    expect(p.levels).toEqual([LEVEL_GROUND, LEVEL_GROUND, LEVEL_BORE, LEVEL_GROUND]);
    expect(p.stops[1]?.splits.length).toBe(1);
  });

  it("puts the portal at a junction within the minimum length of it", () => {
    const net = createRoadNetwork();
    const portal = plan(net, HILL, payload([304, 512], [720, 512])).stops[1]?.x ?? 0;
    const near = Math.round(portal - 4);
    buildRoad(net, HILL, plan(net, HILL, payload([near, 400], [near, 640], "ground")));
    const p = plan(net, HILL, payload([304, 512], [720, 512]));
    expect(p.levels).toEqual([LEVEL_GROUND, LEVEL_BORE, LEVEL_GROUND]);
    expect(p.stops[1]?.splits.length).toBe(1);
    expect(p.stops[1]?.x).toBe(near);
  });
});

describe("a road on Auto over a valley", () => {
  it("becomes ground, a bridge and ground, priced as a land bridge, under a water bridge", () => {
    const net = createRoadNetwork();
    const p = plan(net, VALLEY, payload([304, 512], [720, 512]));
    expect(p.levels).toEqual([LEVEL_GROUND, LEVEL_VIADUCT, LEVEL_GROUND]);
    expect(p.bridgeLength).toBeGreaterThan(150);
    expect(p.tunnelLength).toBe(0);
    const ground = p.length - p.bridgeLength;
    expect(p.cost).toBe(Math.round(ground * street.buildCostPerMetre + p.bridgeLength * street.buildCostPerMetre * ROAD_LEVEL_COSTS.landBridge.multiplier));
    expect(ROAD_LEVEL_COSTS.landBridge.multiplier).toBeLessThan(street.bridge.costMultiplier);
    expect(ROAD_LEVEL_COSTS.landBridge.multiplier).toBeLessThan(ROAD_LEVEL_COSTS.tunnel.multiplier);
    const segs = buildRoad(net, VALLEY, p);
    const bridge = segs[1] ?? -1;
    expect(net.segLevelA[bridge]).toBe(LEVEL_VIADUCT);
    const shape = segmentShape(net, bridge);
    expect(heightAlong(VALLEY, shape, 0.5)).toBeCloseTo(40, 3);
  });

  it("holds its grade between ends at different heights", () => {
    const terrain = synthetic((x) => {
      const u = (x - 512) / 120;
      return 30 + x / 64 - (u * u < 1 ? 25 * (1 - u * u) : 0);
    });
    const net = createRoadNetwork();
    const p = plan(net, terrain, payload([304, 512], [720, 512]));
    expect(p.levels).toContain(LEVEL_VIADUCT);
    const segs = buildRoad(net, terrain, p);
    const bridge = segs[p.levels.indexOf(LEVEL_VIADUCT)] ?? -1;
    const shape = segmentShape(net, bridge);
    const grade = (shape.hB - shape.hA) / shape.length;
    expect(grade).toBeCloseTo(1 / 64, 2);
  });

  it("passes over a road in the valley without a junction", () => {
    const net = createRoadNetwork();
    const under = buildRoad(net, VALLEY, plan(net, VALLEY, payload([512, 448], [512, 576], "ground")));
    const p = plan(net, VALLEY, payload([304, 512], [720, 512]));
    expect(p.levels).toEqual([LEVEL_GROUND, LEVEL_VIADUCT, LEVEL_GROUND]);
    buildRoad(net, VALLEY, p);
    expect(isSegment(net, under[0] ?? -1)).toBe(true);
  });

  it("is refused when a road below is too close under it", () => {
    const shallow = synthetic((x) => {
      const u = (x - 512) / 120;
      return 40 - (u * u < 1 ? 6 * (1 - u * u) : 0);
    });
    const net = createRoadNetwork();
    buildRoad(net, shallow, plan(net, shallow, payload([512, 448], [512, 576], "ground")));
    expect(reason(net, shallow, payload([304, 512], [720, 512]))).toMatch(/^The road would pass only .* over a road/);
  });
});

describe("Auto's limits", () => {
  it("stays on the ground where the line stays near it", () => {
    const bumpy = synthetic((x) => {
      const u = (x - 512) / 100;
      return 20 + (u * u < 1 ? 3 * (1 - u * u) : 0);
    });
    const net = createRoadNetwork();
    expect(plan(net, bumpy, payload([304, 512], [720, 512])).levels).toEqual([LEVEL_GROUND]);
  });

  it("is refused when the grade between its ends is too steep", () => {
    const slope = synthetic((x) => 20 + x / 2);
    const net = createRoadNetwork();
    expect(reason(net, slope, payload([304, 512], [720, 512]))).toBe(
      "Too steep for Auto: an even grade between the ends would be 50%, and the street limit is 16%",
    );
  });

  it("bridges water with room under the deck", () => {
    const net = createRoadNetwork();
    const p = plan(net, LAKE, payload([304, 512], [720, 512]));
    expect(p.levels).toEqual([LEVEL_GROUND, LEVEL_VIADUCT, LEVEL_GROUND]);
  });

  it("is refused where the line runs too low over water", () => {
    const low = synthetic((x) => (x >= 448 && x <= 576 ? 0 : 12));
    const net = createRoadNetwork();
    expect(reason(net, low, payload([304, 512], [720, 512]))).toBe("On Auto the road would pass only 2 m over the water, and a bridge needs 5 m");
  });

  it("is refused with any other level at its end", () => {
    const net = createRoadNetwork();
    expect(reason(net, HILL, { ...payload([304, 512], [720, 512]), toLevel: "elevated1" })).toBe("A road built on Auto ends on Auto too");
  });

  it("reads its thresholds from roads.json", () => {
    expect(ROAD_LEVELS.autoTunnelDepth).toBeGreaterThan(0);
    expect(ROAD_LEVELS.autoBridgeHeight).toBeGreaterThan(0);
  });
});

describe("roads on Auto in a save and a replay", () => {
  it("replays to its recorded hash, with a tunnel and a bridge and the third road taken back", () => {
    const state = expectReplay(fixture);
    const levels = liveSegments(state.roads).map((seg) => state.roads.segLevelA[seg]);
    expect(levels.filter((l) => l === LEVEL_BORE)).toHaveLength(1);
    expect(levels.filter((l) => l === LEVEL_VIADUCT)).toHaveLength(1);
    expect(state.undo.some((r) => r.playerId === "p2")).toBe(false);
  });

  it("survives save and load with the same hash", () => {
    const state = expectReplay(fixture);
    expect(hashState(deserialize(serialize(state)).state)).toBe(fixture.hash);
  });

  it("matches the same commands submitted live, each one accepted", () => {
    const state = fixtureStart(fixture);
    let next = 0;
    while (state.tick < fixture.untilTick) {
      for (; next < fixture.log.length && fixture.log[next]?.tick === state.tick; next++) {
        const entry = fixture.log[next];
        if (!entry) break;
        expect(submit(state, { seq: entry.seq, playerId: entry.playerId, type: entry.type, payload: entry.payload })).toEqual({ ok: true });
      }
      step(state);
    }
    expect(hashState(state)).toBe(fixture.hash);
  });
});
