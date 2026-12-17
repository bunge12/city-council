// M5-07 (issue #471): ramps. A road whose two ends are at different levels
// is a ramp, shaped to its type's slope limit: the sim works out how long it
// must be, places a node where it lands on a longer road, and refuses one too
// short. Its height follows its length, it passes over or under roads only
// with the clearance, its ends join roads at their own levels, and it is
// priced by the share of it raised or buried.

import { describe, expect, it, vi } from "vitest";
import {
  HIGHWAY_SIDE,
  SAME_LEVEL_HIGHWAYS,
  ROAD_BUILD,
  ROAD_LEVEL_COSTS,
  ROAD_TYPES,
  createBareState,
  deserialize,
  hashState,
  heightAlong,
  junctionTypeOf,
  levelOffset,
  planRoad,
  planUpgrade,
  rampLength,
  rampTooShort,
  roadTypeIndex,
  segmentCostMultiplier,
  segmentEnds,
  segmentShape,
  serialize,
  step,
  type BuildRoadPayload,
  type Command,
  type DroppedCommand,
  type RoadPlan,
  type RoadType,
  type SimState,
} from "../src/index";
import { boundsBlocks } from "../src/roads/blocks";
import { buildRoad } from "../src/roads/build";
import { subQuad } from "../src/roads/curve";
import {
  LEVEL_ELEVATED_1,
  LEVEL_ELEVATED_2,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  NONE,
  createRoadNetwork,
  curveLength,
  isNode,
  isSegment,
  nextSegmentAt,
  nodeIdLimit,
  segmentCount,
  segmentIdLimit,
  type RoadNetwork,
} from "../src/roads/network";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import type { Terrain } from "../src/terrain/terrain";
import { placesAlong } from "../src/zoning/cells";
import fixtureJson from "./fixtures/replay/ramps.json";
import { credited } from "./credited";
import { funded } from "./funds";
import { DIAMOND, diamondInterchange } from "./interchange";
import { expectReplay, type ReplayFixture } from "./replay-helper";
import { submit } from "./seen-ends";
import { beforeTheRule } from "./same-level-rule";

vi.mock("../src/roads/same-level", async (importOriginal) => (await import("./same-level-rule")).sameLevelRuleMock(await importOriginal()));

const fixture = fixtureJson as ReplayFixture;

/** Flat dry ground `GROUND` m up over a 12,800 m map, so heights read as the level's alone. */
const GROUND = 10;
function flat(): Terrain {
  const samples = 800;
  const empty = new Uint8Array(samples * samples);
  return {
    seed: 0,
    samples,
    spacing: 16,
    heights: new Float32Array(samples * samples).fill(GROUND),
    waterLevel: 0,
    fertile: empty,
    forest: empty,
    ore: empty,
    buildableShare: 1,
    attempts: 1,
  };
}
const terrain = flat();

const LEVEL_KEYS: Record<number, string> = {
  [LEVEL_GROUND]: "ground",
  [LEVEL_TUNNEL]: "tunnel",
  [LEVEL_ELEVATED_1]: "elevated1",
  [LEVEL_ELEVATED_2]: "elevated2",
};
const BUILDABLE = ROAD_TYPES.filter((t) => t.buildable);
const STREET = ROAD_TYPES.find((t) => t.id === "street") as RoadType;
const AVENUE = ROAD_TYPES.find((t) => t.id === "avenue") as RoadType;
const HIGHWAY = ROAD_TYPES.find((t) => t.id === "highway") as RoadType;

type P = [number, number];
function payload(from: P, to: P, type: string, level?: number, toLevel?: number, control?: P): BuildRoadPayload {
  const p: BuildRoadPayload = { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type };
  if (level !== undefined) p.level = LEVEL_KEYS[level] as string;
  if (toLevel !== undefined) p.toLevel = LEVEL_KEYS[toLevel] as string;
  if (control) p.control = { x: control[0], z: control[1] };
  return p;
}

/** Plans `p` on `net`, which must pass. */
function plan(net: RoadNetwork, p: BuildRoadPayload): RoadPlan {
  const result = planRoad(net, terrain, p);
  if (!result.ok) throw new Error(result.reason);
  return result.plan;
}

/** Plans and builds `p` on `net`; returns the new road's segments from start to end. */
function build(net: RoadNetwork, p: BuildRoadPayload): number[] {
  return buildRoad(net, terrain, plan(net, p));
}

/** Why `p` is refused on `net`. */
function refusal(net: RoadNetwork, p: BuildRoadPayload): string {
  const result = planRoad(net, terrain, p);
  if (result.ok) throw new Error("the road was accepted");
  return result.reason;
}

/** Live segments with a level at each end that differs: ramps. */
function ramps(net: RoadNetwork): number[] {
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(net); seg++) {
    if (isSegment(net, seg) && net.segLevelA[seg] !== net.segLevelB[seg]) out.push(seg);
  }
  return out;
}

/** The live node at (x, z), or NONE. */
function nodeAt(net: RoadNetwork, x: number, z: number): number {
  for (let node = 0; node < nodeIdLimit(net); node++) {
    if (isNode(net, node) && net.nodeX[node] === x && net.nodeZ[node] === z) return node;
  }
  return NONE;
}

/** The segments at `node`. */
function segmentsAt(net: RoadNetwork, node: number): number[] {
  const out: number[] = [];
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) out.push(seg);
  return out;
}

/** The level of segment `seg` at its end on `node`. */
function levelAt(net: RoadNetwork, seg: number, node: number): number {
  return (net.segA[seg] === node ? net.segLevelA[seg] : net.segLevelB[seg]) ?? 0;
}

describe("a ramp's length and height", () => {
  // A roundabout's ring stays on the ground (M5.6-11), so it has no ramp; roundabouts.test.ts refuses one.
  for (const type of BUILDABLE.filter((t) => t.kind !== "roundabout")) {
    for (const to of [LEVEL_ELEVATED_1, LEVEL_ELEVATED_2, LEVEL_TUNNEL]) {
      it(`a ${type.id} from the ground to ${LEVEL_KEYS[to]} ramps over the length its ${type.maxSlope * 100}% limit needs, then runs at that level`, () => {
        const net = createRoadNetwork();
        const rise = levelOffset(to);
        const need = (rise < 0 ? -rise : rise) / type.maxSlope;
        expect(rampLength(LEVEL_GROUND, to, type)).toBe(need);
        const length = Math.ceil(need) + 200;
        const p = plan(net, payload([1000, 1000], [1000 + length, 1000], type.id, LEVEL_GROUND, to));
        expect(p.level).toBe(LEVEL_GROUND);
        expect(p.levelTo).toBe(to);
        expect(p.levels).toEqual([LEVEL_GROUND, to]);
        expect(p.stops).toHaveLength(3);
        const ramp = p.ramp;
        if (!ramp) throw new Error("no ramp");
        expect(ramp.piece).toBe(0);
        expect(ramp.start).toEqual({ x: 1000, z: 1000 });
        expect(ramp.landing.x).toBeCloseTo(1000 + need, 9);
        expect(ramp.landing.z).toBe(1000);
        expect(ramp.length).toBeCloseTo(need, 9);
        expect(ramp.grade).toBeCloseTo(type.maxSlope, 12);
        // The profile climbs or falls evenly along the ramp, from the ground to the level.
        expect(ramp.profile[0]).toMatchObject({ s: 0, height: GROUND });
        expect(ramp.profile.at(-1)?.height).toBeCloseTo(GROUND + rise, 9);
        for (const point of ramp.profile) {
          expect(point.height).toBeCloseTo(GROUND + (rise * point.s) / ramp.length, 9);
          expect(point.z).toBe(1000);
        }
        for (let k = 1; k < ramp.profile.length; k++) {
          const run = (ramp.profile[k]?.s ?? 0) - (ramp.profile[k - 1]?.s ?? 0);
          expect(run).toBeLessThanOrEqual(ROAD_BUILD.groundSampleStep + 1e-9);
        }

        const [rampSeg = NONE, rest = NONE] = buildRoad(net, terrain, p);
        expect([net.segLevelA[rampSeg], net.segLevelB[rampSeg]]).toEqual([LEVEL_GROUND, to]);
        expect([net.segLevelA[rest], net.segLevelB[rest]]).toEqual([to, to]);
        expect(net.segLength[rampSeg]).toBeCloseTo(need, 9);
        const shape = segmentShape(net, rampSeg);
        for (const u of [0, 0.25, 0.5, 0.75, 1]) expect(heightAlong(terrain, shape, u)).toBeCloseTo(GROUND + rise * u, 9);
        expect(heightAlong(terrain, segmentShape(net, rest), 0.5)).toBe(GROUND + rise);
      });
    }
  }

  it("follows the length along a curved ramp, not the curve's parameter, and lands where the curve has run its length", () => {
    const net = createRoadNetwork();
    const need = rampLength(LEVEL_GROUND, LEVEL_ELEVATED_2, STREET);
    // A curve that bends hard near its start, so its parameter runs far from its length.
    const p = plan(net, payload([1000, 1000], [1400, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_2, [1020, 1200]));
    const ramp = p.ramp;
    if (!ramp) throw new Error("no ramp");
    expect(ramp.length).toBeGreaterThanOrEqual(need);
    expect(ramp.length).toBeCloseTo(need, 6);
    const [rampSeg = NONE] = buildRoad(net, terrain, p);
    const shape = segmentShape(net, rampSeg);
    const part = subQuad(shape.q, 0, 0.5);
    const share = curveLength(part.ax, part.az, part.cx, part.cz, part.bx, part.bz) / shape.length;
    expect(Math.abs(share - 0.5)).toBeGreaterThan(0.01);
    expect(heightAlong(terrain, shape, 0.5)).toBeCloseTo(GROUND + levelOffset(LEVEL_ELEVATED_2) * share, 9);
    expect(heightAlong(terrain, shape, 1)).toBe(GROUND + levelOffset(LEVEL_ELEVATED_2));
  });

  it("takes the whole road when what would be left past it is shorter than the shortest piece, at a gentler grade", () => {
    const net = createRoadNetwork();
    const need = rampLength(LEVEL_GROUND, LEVEL_ELEVATED_1, STREET);
    const length = Math.ceil(need) + ROAD_BUILD.minLength - 2;
    const p = plan(net, payload([1000, 1000], [1000 + length, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1));
    expect(p.stops).toHaveLength(2);
    expect(p.ramp?.length).toBe(length);
    expect(p.ramp?.landing).toEqual({ x: 1000 + length, z: 1000 });
    expect(p.ramp?.grade).toBeCloseTo(levelOffset(LEVEL_ELEVATED_1) / length, 12);
    expect(p.ramp?.grade).toBeLessThan(STREET.maxSlope);
    const [seg = NONE] = buildRoad(net, terrain, p);
    expect([net.segLevelA[seg], net.segLevelB[seg]]).toEqual([LEVEL_GROUND, LEVEL_ELEVATED_1]);
  });

  it("comes down as well as up: a road from elevated level 2 to the ground ramps down from its start", () => {
    const net = createRoadNetwork();
    const p = plan(net, payload([1000, 1000], [1300, 1000], "avenue", LEVEL_ELEVATED_2, LEVEL_GROUND));
    expect(p.levels).toEqual([LEVEL_ELEVATED_2, LEVEL_GROUND]);
    expect(p.ramp?.length).toBeCloseTo(levelOffset(LEVEL_ELEVATED_2) / AVENUE.maxSlope, 9);
    expect(p.ramp?.profile[0]?.height).toBe(GROUND + levelOffset(LEVEL_ELEVATED_2));
    expect(p.ramp?.profile.at(-1)?.height).toBeCloseTo(GROUND, 9);
  });

  it("is refused on a road too short for it, with the shortest length that would do", () => {
    const net = createRoadNetwork();
    expect(refusal(net, payload([1000, 1000], [1040, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1))).toBe(
      "Too short for its ramp: a street needs at least 47 m to go from the ground to elevated level 1 at its 16% limit, and this one is 40 m",
    );
    expect(refusal(net, payload([1000, 1000], [1150, 1000], "highway", LEVEL_TUNNEL, LEVEL_ELEVATED_2))).toBe(
      `Too short for its ramp: a highway needs at least ${Math.ceil(25 / HIGHWAY.maxSlope)} m to go from a tunnel to elevated level 2 at its ${Math.round(HIGHWAY.maxSlope * 100)}% limit, and this one is 150 m`,
    );
    // 47 m does.
    expect(plan(net, payload([1000, 1000], [1047, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1)).ramp?.length).toBe(47);
    expect(segmentCount(net)).toBe(0);
  });
});

describe("where a ramp meets other roads", () => {
  /** A ground street north to south across x 1100. */
  function withStreet(): RoadNetwork {
    const net = createRoadNetwork();
    build(net, payload([1100, 900], [1100, 1100], "street"));
    return net;
  }

  it("is refused where it meets a road without the clearance, with the gap", () => {
    const net = withStreet();
    // A street ramp to elevated level 1 is 46.9 m long; 20 m along it, it is only 3.2 m up.
    expect(refusal(net, payload([1080, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1))).toBe(
      "The road would pass only 3.2 m over a road, and roads need 6.5 m between them to cross without a junction",
    );
    // A tunnel ramp 20 m along is only 3.2 m down.
    expect(refusal(net, payload([1080, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_TUNNEL))).toBe(
      "The road would pass only 3.2 m under a road, and roads need 6.5 m between them to cross without a junction",
    );
    // Coming down from elevated level 1, it is 1.1 m up when it reaches the street 45 m on.
    expect(refusal(net, payload([1055, 1000], [1300, 1000], "street", LEVEL_ELEVATED_1, LEVEL_GROUND))).toMatch(
      /^The road would pass only 0\.3 m over a road/,
    );
    expect(segmentCount(net)).toBe(1);
  });

  it("is refused where it runs along a road without the clearance, and a road along it the same", () => {
    // A ground street east to west, which the ramps below run along.
    const net = createRoadNetwork();
    build(net, payload([1000, 1000], [1100, 1000], "street"));
    // Climbing from 20 m short of the street, the ramp is only 3.2 m over it where their shared line starts.
    expect(refusal(net, payload([980, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1))).toMatch(/^The road would pass only 3\.2 m over a road/);
    expect(refusal(net, payload([980, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_TUNNEL))).toMatch(/^The road would pass only 3\.2 m under a road/);
    // Climbing through the end of an elevated road on its line.
    const deck = createRoadNetwork();
    build(deck, payload([960, 1000], [980, 1000], "street", LEVEL_ELEVATED_1));
    expect(refusal(deck, payload([940, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1))).toMatch(/^The road would pass only .* under an elevated road/);
    // A road at one level laid along an existing ramp.
    const ramped = createRoadNetwork();
    build(ramped, payload([1000, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1));
    expect(refusal(ramped, payload([1010, 1000], [1035, 1000], "street"))).toMatch(/^The road would pass only .* under a ramp/);
    expect(refusal(ramped, payload([1010, 1000], [1035, 1000], "street", LEVEL_ELEVATED_1))).toMatch(/^The road would pass only .* over a ramp/);
    // Along a road with the clearance all the way, from elevated level 1 to 2 over the ground street, it passes.
    expect(build(net, payload([980, 1000], [1300, 1000], "street", LEVEL_ELEVATED_1, LEVEL_ELEVATED_2))).toHaveLength(2);
  });

  it("is refused where it would land in water", () => {
    const wet = flat();
    // Water from x 1040 to 1056, where a ramp down from elevated level 1 lands, 46.9 m east of x 1000.
    for (let i = 0; i < wet.samples; i++) for (const x of [1040, 1056]) wet.heights[i * wet.samples + x / wet.spacing] = -1;
    const result = planRoad(createRoadNetwork(), wet, payload([1000, 1000], [1300, 1000], "street", LEVEL_ELEVATED_1, LEVEL_GROUND));
    expect(result).toEqual({ ok: false, reason: "The ramp would land in water" });
  });

  it("passes over or under a road with no junction once it has the clearance", () => {
    for (const [to, start] of [
      [LEVEL_ELEVATED_2, 1040],
      [LEVEL_TUNNEL, 1050],
    ] as const) {
      const net = withStreet();
      // 60 m along a ramp to elevated level 2 it is 9.6 m up; 50 m along one down to a tunnel, 8 m down.
      const road = build(net, payload([start, 1000], [1300, 1000], "street", LEVEL_GROUND, to));
      expect(road).toHaveLength(2);
      expect(segmentCount(net)).toBe(3);
      // The street is still one segment, with no junction under the ramp.
      expect(nodeAt(net, 1100, 1000)).toBe(NONE);
      expect(ramps(net)).toEqual([road[0]]);
    }
  });

  it("is refused where it meets a raised road near its own height, which it cannot join", () => {
    const net = createRoadNetwork();
    build(net, payload([1150, 900], [1150, 1100], "street", LEVEL_ELEVATED_1));
    // 40 m along, a street ramp to elevated level 1 is 6.4 m up, 1.1 m under the elevated street.
    expect(refusal(net, payload([1110, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1))).toBe(
      "The road would pass only 1.1 m under an elevated road, and roads need 6.5 m between them to cross without a junction",
    );
  });

  it("splits and joins roads at its end's level past where it lands, and none at the other", () => {
    const net = createRoadNetwork();
    // A ground street the ramp's level stretch crosses, which it must not join...
    build(net, payload([1200, 900], [1200, 1100], "street"));
    // ...and an elevated one it must.
    build(net, payload([1250, 900], [1250, 1100], "street", LEVEL_ELEVATED_1));
    const road = build(net, payload([1000, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1));
    expect(road).toHaveLength(3);
    const joint = nodeAt(net, 1250, 1000);
    expect(joint).not.toBe(NONE);
    expect(segmentsAt(net, joint)).toHaveLength(4);
    expect(nodeAt(net, 1200, 1000)).toBe(NONE);
  });

  it("joins roads at each end's level: the lower end a ground street's side, the upper an elevated road's end", () => {
    const net = createRoadNetwork();
    const ground = build(net, payload([1000, 900], [1000, 1100], "street"));
    const raised = build(net, payload([1300, 1000], [1500, 1000], "street", LEVEL_ELEVATED_1));
    const nodes = segmentCount(net);
    const road = build(net, payload([1000, 1000], [1300, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1));
    // The ground street splits at the ramp's foot.
    const foot = nodeAt(net, 1000, 1000);
    expect(foot).not.toBe(NONE);
    expect(segmentsAt(net, foot).map((seg) => levelAt(net, seg, foot))).toEqual([LEVEL_GROUND, LEVEL_GROUND, LEVEL_GROUND]);
    expect(isSegment(net, ground[0] ?? NONE)).toBe(true);
    // The top joins the elevated road's end node at its level.
    const top = net.segA[raised[0] ?? NONE] ?? NONE;
    expect(net.segB[road.at(-1) ?? NONE]).toBe(top);
    expect(segmentsAt(net, top).map((seg) => levelAt(net, seg, top))).toEqual([LEVEL_ELEVATED_1, LEVEL_ELEVATED_1]);
    expect(segmentCount(net)).toBe(nodes + 3);
  });

  it("lands in the air, where a ground road does not join it", () => {
    const net = createRoadNetwork();
    const road = build(net, payload([1000, 1000], [1200, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1));
    const landing = net.segB[road[0] ?? NONE] ?? NONE;
    const x = net.nodeX[landing] ?? 0;
    const p = plan(net, payload([x, 1100], [x, 1000], "street"));
    expect(p.stops.at(-1)?.node).toBe(NONE);
  });

  it("from a highway's side must be a highway, as M5-06 holds", () => {
    const net = createRoadNetwork();
    build(net, payload([1000, 1000], [1600, 1000], "highway", LEVEL_ELEVATED_1));
    expect(refusal(net, payload([1300, 1000], [1300, 1300], "street", LEVEL_ELEVATED_1, LEVEL_GROUND))).toBe(HIGHWAY_SIDE);
    // A highway from the side is now refused for meeting the other at one level (M5.6-14); one built before that rule ramps down as before.
    expect(refusal(net, payload([1300, 1000], [1450, 1300], "highway", LEVEL_ELEVATED_1, LEVEL_GROUND))).toBe(SAME_LEVEL_HIGHWAYS);
    const road = beforeTheRule(() => build(net, payload([1300, 1000], [1450, 1300], "highway", LEVEL_ELEVATED_1, LEVEL_GROUND)));
    expect([net.segLevelA[road[0] ?? NONE], net.segLevelB[road[0] ?? NONE]]).toEqual([LEVEL_ELEVATED_1, LEVEL_GROUND]);
  });
});

describe("a ramp's price", () => {
  it("is the raised or buried price for the share of its length above or below the ground", () => {
    const { elevated, tunnel } = ROAD_LEVEL_COSTS;
    expect(segmentCostMultiplier(LEVEL_GROUND, LEVEL_ELEVATED_1, STREET)).toBe(elevated.multiplier);
    expect(segmentCostMultiplier(LEVEL_ELEVATED_2, LEVEL_ELEVATED_1, STREET)).toBe(elevated.multiplier);
    expect(segmentCostMultiplier(LEVEL_GROUND, LEVEL_TUNNEL, STREET)).toBe(tunnel.multiplier);
    // From 10 m down to 7.5 m up: 10 of its 17.5 m of height below the ground, 7.5 above.
    const below = -levelOffset(LEVEL_TUNNEL);
    const above = levelOffset(LEVEL_ELEVATED_1);
    const blend = (below * tunnel.multiplier + above * elevated.multiplier) / (below + above);
    expect(segmentCostMultiplier(LEVEL_TUNNEL, LEVEL_ELEVATED_1, STREET)).toBeCloseTo(blend, 12);
    expect(segmentCostMultiplier(LEVEL_ELEVATED_1, LEVEL_TUNNEL, STREET)).toBeCloseTo(blend, 12);
  });

  it("adds the ramp at that price to the rest of the road at its level", () => {
    const net = createRoadNetwork();
    const price = STREET.buildCostPerMetre;
    const p = plan(net, payload([1000, 1000], [1300, 1000], "street", LEVEL_TUNNEL, LEVEL_ELEVATED_1));
    const ramp = p.ramp?.length ?? 0;
    expect(ramp).toBeCloseTo(rampLength(LEVEL_TUNNEL, LEVEL_ELEVATED_1, STREET), 9);
    const rest = 300 - ramp;
    const expected = rest * price * ROAD_LEVEL_COSTS.elevated.multiplier + ramp * price * segmentCostMultiplier(LEVEL_TUNNEL, LEVEL_ELEVATED_1, STREET);
    expect(Math.abs(p.cost - expected)).toBeLessThanOrEqual(1);
  });
});

describe("an upgrade of a ramp", () => {
  it("must leave it long enough for the new type's slope limit", () => {
    const net = createRoadNetwork();
    // A street's ramp is cut at its own 16% limit, about 47 m, so an avenue's 13% never fits it; a one-way's 16% does.
    const road = build(net, payload([1000, 1000], [1100, 1000], "street", LEVEL_GROUND, LEVEL_ELEVATED_1));
    const ramp = road[0] ?? NONE;
    const upgrade = (type: string) => planUpgrade(net, terrain, { segments: [ramp], ends: [segmentEnds(net, ramp)], types: ["street"], type });
    const refused = upgrade("avenue");
    expect(refused).toEqual({ ok: false, reason: rampTooShort(AVENUE, LEVEL_GROUND, LEVEL_ELEVATED_1, net.segLength[ramp] ?? 0) });
    expect(refused.ok ? "" : refused.reason).toMatch(/an avenue needs at least 58 m .* and this one is 46 m$/);
    expect(upgrade("oneWay").ok).toBe(true);
  });
});

describe("a diamond interchange", () => {
  let seq = 0;
  /** Submits `payload` as a BuildRoad, which must be accepted, and steps until it has applied. */
  function ok(state: SimState, p: unknown, name: string): void {
    const c: Command = { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: p };
    expect(submit(state, c), name).toEqual({ ok: true });
    const dropped: DroppedCommand[] = step(state);
    while (state.pending.length > 0) dropped.push(...step(state));
    expect(dropped, name).toEqual([]);
  }
  const [X, Z] = [5500, 1500];

  it("builds from ramps and an overpass, with the street joined to the ramps' lower ends and not to the overpass", () => {
    const state = credited(funded(createBareState(2026)));
    for (const road of diamondInterchange(X, Z)) ok(state, road.payload, road.name);
    const net = state.roads;
    // The climb, the descent and the four ramps.
    expect(ramps(net)).toHaveLength(6);

    // The overpass runs between the two junctions the ramps leave from, at elevated level 1, with no junction over the street.
    const west = nodeAt(net, X - DIAMOND.ramps, Z);
    const east = nodeAt(net, X + DIAMOND.ramps, Z);
    expect(nodeAt(net, X, Z)).toBe(NONE);
    const overpass = segmentsAt(net, west).find((seg) => net.segB[seg] === east || net.segA[seg] === east) ?? NONE;
    expect(overpass).not.toBe(NONE);
    expect([net.segLevelA[overpass], net.segLevelB[overpass]]).toEqual([LEVEL_ELEVATED_1, LEVEL_ELEVATED_1]);
    const highway = HIGHWAY.index;
    const ramp = roadTypeIndex("highwayRamp");
    for (const node of [west, east]) {
      const here = segmentsAt(net, node);
      expect(here).toHaveLength(4);
      expect(here.map((seg) => net.segType[seg]).sort()).toEqual([highway, highway, ramp, ramp].sort());
      for (const seg of here) expect(levelAt(net, seg, node)).toBe(LEVEL_ELEVATED_1);
      expect(junctionTypeOf(net, node)).toBe("merge");
    }

    // Two ramps land on the ground at one junction of the street each side of the highway (M5-26).
    for (const dz of [-DIAMOND.landing, DIAMOND.landing]) {
      const foot = nodeAt(net, X, Z + dz);
      expect(foot, `the street at ${dz}`).not.toBe(NONE);
      const here = segmentsAt(net, foot);
      expect(here).toHaveLength(4);
      expect(here.filter((seg) => net.segType[seg] === ramp)).toHaveLength(2);
      for (const seg of here) expect(levelAt(net, seg, foot)).toBe(LEVEL_GROUND);
      expect(junctionTypeOf(net, foot)).toBe("priority");
    }

    // A ramp has no cells and bounds no block.
    for (const seg of ramps(net)) {
      expect(placesAlong(net, seg)).toBe(0);
      expect(boundsBlocks(net, seg)).toBe(false);
    }

    // The street reaches both ends of the highway by the ramps.
    const graph = routingGraphOf(net);
    for (const side of [DIAMOND.street, -DIAMOND.street]) {
      const street = nodeAt(net, X, Z + side);
      for (const end of [nodeAt(net, X - DIAMOND.highway, Z), nodeAt(net, X + DIAMOND.highway, Z)]) {
        expect(findRoute(graph, street, end).ok, `from the street at ${side}`).toBe(true);
        expect(findRoute(graph, end, street).ok, `to the street at ${side}`).toBe(true);
      }
    }
  });

  it("replays to the same state hash, and survives a save", () => {
    const state = expectReplay(fixture);
    expect(ramps(state.roads)).toHaveLength(6);
    expect(hashState(deserialize(serialize(state)).state)).toBe(fixture.hash);
  });

  it("is the fixture's log: the same roads on the same seed", () => {
    expect(fixture.seed).toBe(2026);
    expect(fixture.log.map((entry) => entry.payload)).toEqual(diamondInterchange(X, Z).map((road) => road.payload));
  });
});
