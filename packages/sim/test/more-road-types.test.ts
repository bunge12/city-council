// The three road types M5.6-04 (#815) appends to roads.json: the large
// avenue, the 3-lane one-way and the one-way highway. Each is a name, a
// class and a row of slots, and takes the rest from its kind and class
// (M5.6-02). The one-way highway counts as a highway for every highway rule,
// and joins one carriageway at a merge, as a ramp does.

import { describe, expect, it } from "vitest";
import {
  HIGHWAY_SIDE,
  LEVEL_ELEVATED_1,
  ONE_WAY_HIGHWAY_ACROSS,
  MILESTONES,
  ROAD_LEVEL_COSTS,
  ROAD_TYPES,
  createBareState,
  junctionTypeOf,
  planRoad,
  roadTypeIndex,
  roadTypeLock,
  step,
  terrainOf,
  unlockMilestone,
  type Command,
  type DroppedCommand,
  type RoadType,
  type SimState,
} from "../src/index";
import { addNode, addSegment, isSegment, segmentIdLimit } from "../src/roads/network";
import { carriagewaysAt } from "../src/roads/carriageways";
import { findRoute, routingGraphOf } from "../src/roads/routing";
import { roadTypeFlags } from "../src/roads/types";
import { applyAssignment, assignPeriod, assignmentInput, countShopping, prepareAssignment } from "../src/traffic/assign";
import { FORWARD, TRAFFIC_PERIODS, trafficTime, trafficVolume } from "../src/traffic/traffic";
import { CAR_UNITS, type ClassTrips, type TripTable, noWalking } from "../src/traffic/trips";
import { TRAFFIC_ZONES, trafficZoneAt } from "../src/traffic/zones";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";

const SEED = 2026;
const HIGHWAYS_OPEN = unlockMilestone("highways") + 1;
const typeOf = (id: string) => ROAD_TYPES[roadTypeIndex(id)] as RoadType;

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

function ok(state: SimState, type: string, payload: unknown, playerId = "p1"): void {
  const c = command(type, payload, playerId);
  const result = submit(state, c);
  expect(result, `${type}: ${result.ok ? "" : result.reason}`).toEqual({ ok: true });
  const dropped: DroppedCommand[] = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

function refused(state: SimState, type: string, payload: unknown): string {
  const result = submit(state, command(type, payload));
  if (result.ok) throw new Error(`${type} was accepted`);
  return result.reason;
}

type P = [number, number];
/** Seed 2026's ground is gentle enough for a highway south of z 3200, so these draw 1,700 m north of where they read, as highways.test.ts does. */
const NORTH = 1700;
const road = (from: P, to: P, type = "street", level?: string, toLevel?: string) => ({
  from: { x: from[0], z: from[1] - NORTH },
  to: { x: to[0], z: to[1] - NORTH },
  type,
  ...(level ? { level } : {}),
  ...(toLevel ? { toLevel } : {}),
});

function segmentsOfType(state: SimState, id: string): number[] {
  const type = roadTypeIndex(id);
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(state.roads); seg++) if (isSegment(state.roads, seg) && state.roads.segType[seg] === type) out.push(seg);
  return out;
}

function nodeAt(state: SimState, x: number, z: number): number {
  const net = state.roads;
  for (let n = 0; n < net.nodeX.length; n++) if (net.nodeX[n] === x && net.nodeZ[n] === z - NORTH && (net.nodeFirstSeg[n] ?? -1) >= 0) return n;
  return -1;
}

function city(): SimState {
  return credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
}

describe("the three new types", () => {
  it("append to the built-in list, so the first five keep their ids", () => {
    expect(ROAD_TYPES.map((t) => t.id).slice(0, 5)).toEqual(["street", "avenue", "oneWay", "highway", "highwayRamp"]);
    expect(["largeAvenue", "oneWay3", "highwayOneWay"].map(roadTypeIndex)).toEqual([5, 6, 7]);
  });

  it("read back their lanes, direction, width, kind and numbers from their rows", () => {
    expect(typeOf("largeAvenue")).toMatchObject({ name: "Large avenue", class: "large", kind: "road", width: 24, lanes: 6, oneWay: false, lanesForward: 3, lanesBackward: 3, zonable: true });
    expect(typeOf("oneWay3")).toMatchObject({ name: "3-lane one-way", class: "small", kind: "road", width: 12, lanes: 3, oneWay: true, lanesForward: 3, lanesBackward: 0, zonable: true });
    expect(typeOf("highwayOneWay")).toMatchObject({ name: "One-way highway", class: "small", kind: "highway", width: 12, lanes: 2, oneWay: true, lanesForward: 2, lanesBackward: 0, zonable: false });
    // The large avenue takes the avenue's speed, capacity, grade and radius; the 3-lane one-way the one-way's; the one-way highway the highway's.
    const same = (a: RoadType, b: RoadType) => [a.speedKmh, a.capacityPerLane, a.maxSlope, a.minCurveRadius, b.speedKmh, b.capacityPerLane, b.maxSlope, b.minCurveRadius];
    for (const [t, like] of [
      ["largeAvenue", "avenue"],
      ["oneWay3", "oneWay"],
      ["highwayOneWay", "highway"],
    ] as const) {
      const v = same(typeOf(t), typeOf(like));
      expect(v.slice(0, 4), t).toEqual(v.slice(4));
    }
  });

  it("price each a metre by its slots, on the ground and raised", () => {
    const state = city();
    for (const id of ["largeAvenue", "oneWay3", "highwayOneWay"]) {
      const t = typeOf(id);
      const ground = planRoad(state.roads, terrainOf(SEED), road([4000, 4200], [4300, 4200], id));
      if (!ground.ok) throw new Error(ground.reason);
      expect(ground.plan.cost, id).toBe(Math.round(ground.plan.length * t.buildCostPerMetre));
      const raised = planRoad(state.roads, terrainOf(SEED), road([4000, 4200], [4300, 4200], id, "elevated1"));
      if (!raised.ok) throw new Error(raised.reason);
      expect(raised.plan.levels.every((l) => l === LEVEL_ELEVATED_1), id).toBe(true);
      expect(raised.plan.cost, id).toBe(Math.round(raised.plan.length * t.buildCostPerMetre * ROAD_LEVEL_COSTS.elevated.multiplier));
    }
    // A large avenue is dearer a metre than an avenue, and a 3-lane one-way than a one-way.
    expect(typeOf("largeAvenue").buildCostPerMetre).toBeGreaterThan(typeOf("avenue").buildCostPerMetre);
    expect(typeOf("oneWay3").buildCostPerMetre).toBeGreaterThan(typeOf("oneWay").buildCostPerMetre);
  });

  it("build each, and the one-ways run one way from where they were drawn from", () => {
    const state = city();
    ok(state, "BuildRoad", road([4000, 4200], [4300, 4200], "largeAvenue"));
    ok(state, "BuildRoad", road([4000, 4000], [4300, 4000], "oneWay3"));
    ok(state, "BuildRoad", road([4000, 3800], [4300, 3800], "highwayOneWay"));
    const graph = routingGraphOf(state.roads);
    for (const z of [4000, 3800]) {
      expect(findRoute(graph, nodeAt(state, 4000, z), nodeAt(state, 4300, z)).ok).toBe(true);
      expect(findRoute(graph, nodeAt(state, 4300, z), nodeAt(state, 4000, z)).ok).toBe(false);
    }
    expect(findRoute(graph, nodeAt(state, 4300, 4200), nodeAt(state, 4000, 4200)).ok).toBe(true);
  });

  it("refuse a one-way highway before the highways milestone, with the highway's lock, and build one after it", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN - 1);
    const lock = `The highway is locked until the ${MILESTONES[HIGHWAYS_OPEN - 1]?.name} milestone, at 10,000 residents`;
    expect(roadTypeLock(state, "highwayOneWay")).toBe(lock);
    expect(refused(state, "BuildRoad", road([4000, 4500], [4300, 4500], "highwayOneWay"))).toBe(lock);
    // The two road types are open from the start.
    expect(roadTypeLock(state, "largeAvenue")).toBeNull();
    expect(roadTypeLock(state, "oneWay3")).toBeNull();
    credited(state, HIGHWAYS_OPEN);
    ok(state, "BuildRoad", road([4000, 4500], [4300, 4500], "highwayOneWay"));
    expect(segmentsOfType(state, "highwayOneWay")).toHaveLength(1);
  });
});

describe("a one-way highway and the highway rule", () => {
  /** A highway from the west to (4300, 4500), split there into two one-way highways: one out to the south-east, the other back from the north-east. */
  function split(): SimState {
    const state = city();
    ok(state, "BuildRoad", road([4000, 4500], [4300, 4500], "highway"));
    ok(state, "BuildRoad", road([4300, 4500], [4600, 4380], "highwayOneWay"));
    ok(state, "BuildRoad", road([4600, 4620], [4300, 4500], "highwayOneWay"));
    return state;
  }

  it("lets a highway split into two one-way highways at a merge, each joining one carriageway", () => {
    const state = split();
    const node = nodeAt(state, 4300, 4500);
    expect(junctionTypeOf(state.roads, node)).toBe("merge");
    const graph = routingGraphOf(state.roads);
    const west = nodeAt(state, 4000, 4500);
    const out = nodeAt(state, 4600, 4380);
    const back = nodeAt(state, 4600, 4620);
    // East along the highway and out along the first; in along the second and west.
    expect(findRoute(graph, west, out).ok).toBe(true);
    expect(findRoute(graph, back, west).ok).toBe(true);
    // Each joins one carriageway, as a ramp does: the one going out leaves on the carriageway the highway arrives on,
    // the one coming back arrives on the one the highway leaves by, so no car turns round at the split.
    const at = carriagewaysAt(state.roads, roadTypeFlags(state.roads).split, node);
    if (!at) throw new Error("the split is not a split node");
    const k = (seg: number) => at.segments.indexOf(seg);
    const [highway] = segmentsOfType(state, "highway");
    const [first, second] = segmentsOfType(state, "highwayOneWay");
    const going = state.roads.segA[first ?? -1] === node ? first : second;
    const coming = going === first ? second : first;
    expect(at.leave[k(going ?? -1)]).toBe(at.arrive[k(highway ?? -1)]);
    expect(at.arrive[k(coming ?? -1)]).toBe(at.leave[k(highway ?? -1)]);
    expect(at.leave[k(going ?? -1)]).not.toBe(at.arrive[k(coming ?? -1)]);
  });

  it("refuses a street, avenue, one-way, large avenue or 3-lane one-way where it joins the highway", () => {
    const state = split();
    for (const type of ["street", "avenue", "oneWay", "largeAvenue", "oneWay3"]) {
      expect(refused(state, "BuildRoad", road([4300, 4200], [4300, 4500], type)), type).toBe(HIGHWAY_SIDE);
    }
    // Along a one-way highway's length too.
    for (const type of ["street", "largeAvenue"]) expect(refused(state, "BuildRoad", road([4450, 4200], [4450, 4500], type)), type).toBe(HIGHWAY_SIDE);
  });

  it("refuses a one-way highway across a highway at grade, and a highway across a one-way highway's length, but lets one cross raised", () => {
    const state = city();
    ok(state, "BuildRoad", road([4000, 4500], [4600, 4500], "highway"));
    // Through a highway node it would read as a merge on both sides, and nothing could drive straight across.
    expect(refused(state, "BuildRoad", road([4300, 4200], [4300, 4800], "highwayOneWay"))).toBe(ONE_WAY_HIGHWAY_ACROSS);
    ok(state, "BuildRoad", road([3800, 4200], [3800, 4800], "highwayOneWay"));
    expect(refused(state, "BuildRoad", road([3600, 4500], [3900, 4500], "highway"))).toBe(ONE_WAY_HIGHWAY_ACROSS);
    ok(state, "BuildRoad", road([4300, 4200], [4300, 4800], "highwayOneWay", "elevated1"));
    expect(segmentsOfType(state, "highway")).toHaveLength(1);
  });

  it("refuses an upgrade of a one-way highway at the merge to a street, and allows one to a highway", () => {
    const state = split();
    const [first] = segmentsOfType(state, "highwayOneWay");
    for (const type of ["street", "avenue", "oneWay", "largeAvenue", "oneWay3"]) {
      expect(refused(state, "UpgradeRoad", { segments: [first], type }), type).toBe(HIGHWAY_SIDE);
    }
    ok(state, "UpgradeRoad", { segments: [first], type: "highway" });
    expect(segmentsOfType(state, "highwayOneWay")).toHaveLength(1);
  });

  it("lets an undo put a one-way highway back at a merge another player has joined a ramp to since", () => {
    const state = city();
    ok(state, "BuildRoad", road([4000, 4500], [4300, 4500], "highway"));
    ok(state, "BuildRoad", road([4300, 4500], [4600, 4500], "highwayOneWay"));
    const [one] = segmentsOfType(state, "highwayOneWay");
    ok(state, "BulldozeRoad", { segments: [one] });
    ok(state, "BuildRoad", road([4300, 4500], [4300, 4200], "highwayRamp"), "p2");
    ok(state, "Undo", {});
    expect(segmentsOfType(state, "highwayOneWay")).toHaveLength(1);
    expect(junctionTypeOf(state.roads, nodeAt(state, 4300, 4500))).toBe("merge");
  });

  it("refuses an undo that would put a street back where a one-way highway now joins a highway", () => {
    const state = city();
    ok(state, "BuildRoad", road([4000, 4500], [4300, 4500], "highway"));
    ok(state, "BuildRoad", road([4300, 4500], [4300, 4200], "street"));
    const [street] = segmentsOfType(state, "street");
    ok(state, "BulldozeRoad", { segments: [street] });
    ok(state, "BuildRoad", road([4300, 4500], [4600, 4500], "highwayOneWay"), "p2");
    expect(refused(state, "Undo", {})).toMatch(/joins the highway/);
  });
});

describe("junctions of the new types", () => {
  it("are signals on a large avenue and a 3-lane one-way, and a merge where a one-way highway meets a highway", () => {
    const state = city();
    ok(state, "BuildRoad", road([4000, 4200], [4600, 4200], "largeAvenue"));
    ok(state, "BuildRoad", road([4300, 4000], [4300, 4400], "street"));
    ok(state, "BuildRoad", road([4000, 3800], [4600, 3800], "oneWay3"));
    ok(state, "BuildRoad", road([4450, 3600], [4450, 4000], "street"));
    expect(junctionTypeOf(state.roads, nodeAt(state, 4300, 4200))).toBe("signals");
    expect(junctionTypeOf(state.roads, nodeAt(state, 4450, 3800))).toBe("signals");
    // A highway that narrows to one way: a merge, as a ramp's junction is.
    ok(state, "BuildRoad", road([4000, 4800], [4300, 4800], "highway"));
    ok(state, "BuildRoad", road([4300, 4800], [4600, 4700], "highwayOneWay"));
    ok(state, "BuildRoad", road([4600, 4920], [4300, 4800], "highwayOneWay"));
    expect(junctionTypeOf(state.roads, nodeAt(state, 4300, 4800))).toBe("merge");
  });
});

describe("zoning along the new types", () => {
  /** How many cells line segments of type `id`. */
  function cellsAlong(state: SimState, id: string): number {
    const offset = state.cells.offset;
    return segmentsOfType(state, id).reduce((sum, seg) => sum + ((offset[seg + 1] ?? 0) - (offset[seg] ?? 0)), 0);
  }

  it("zones cells along a large avenue and a 3-lane one-way, and finds none along a one-way highway", () => {
    const state = city();
    ok(state, "BuildRoad", road([4000, 4200], [4300, 4200], "largeAvenue"));
    ok(state, "BuildRoad", road([4000, 3900], [4300, 3900], "oneWay3"));
    ok(state, "BuildRoad", road([4000, 3600], [4300, 3600], "highwayOneWay"));
    for (let k = 0; k < 40; k++) step(state);
    expect(cellsAlong(state, "largeAvenue")).toBeGreaterThan(0);
    expect(cellsAlong(state, "oneWay3")).toBeGreaterThan(0);
    expect(cellsAlong(state, "highwayOneWay")).toBe(0);
    for (const z of [4200, 3900]) {
      ok(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4030, z: z - NORTH - 30 }, to: { x: 4270, z: z - NORTH - 30 }, width: 40 }] });
    }
    for (let k = 0; k < 20; k++) step(state);
    const zoned = (id: string) => {
      let n = 0;
      for (const seg of segmentsOfType(state, id)) for (let c = state.cells.offset[seg] ?? 0; c < (state.cells.offset[seg + 1] ?? 0); c++) if ((state.cells.zone[c] ?? 0) > 0) n++;
      return n;
    };
    expect(zoned("largeAvenue")).toBeGreaterThan(0);
    expect(zoned("oneWay3")).toBeGreaterThan(0);
  });
});

describe("a large avenue in the assignment", () => {
  const MORNING = 0;
  /**
   * Game days routed: enough for the blend to settle near the load each road carries. With nothing changing it
   * shrinks to the floor (#952), so the direct road nears its full load only slowly, and an avenue fills far enough
   * to send a pass round the detour only after about a month.
   */
  const DAYS = 60;

  function onePair(from: number, to: number, cars: number): ClassTrips {
    const first = new Int32Array(TRAFFIC_ZONES + 1);
    for (let z = from + 1; z <= TRAFFIC_ZONES; z++) first[z] = 1;
    const pairCars = new Uint32Array(TRAFFIC_PERIODS);
    pairCars[MORNING] = cars * CAR_UNITS;
    return { first, to: Int32Array.of(to), cars: pairCars };
  }
  const empty = (): ClassTrips => ({ first: new Int32Array(TRAFFIC_ZONES + 1), to: new Int32Array(0), cars: new Uint32Array(0) });

  /**
   * A bare city with A and B joined two ways: straight along a road of type `direct`, and round by a street detour half
   * as long again. Morning commuters from A's zone to B's, routed for `DAYS` game days. Returns the cars on the direct road
   * and the average time of a commute, seconds.
   */
  function commute(direct: string): { direct: number; seconds: number } {
    const state = createBareState(1);
    const net = state.roads;
    const street = roadTypeIndex("street");
    const a = addNode(net, 125, 375, 0);
    const b = addNode(net, 625, 375, 0);
    const straight = addSegment(net, a, b, { type: roadTypeIndex(direct) });
    const round = [addNode(net, 125, 560, 0), addNode(net, 625, 560, 0)];
    const detour = [addSegment(net, a, round[0] as number, { type: street }), addSegment(net, round[0] as number, round[1] as number, { type: street }), addSegment(net, round[1] as number, b, { type: street })];
    const table: TripTable = { commute: onePair(trafficZoneAt(125, 375), trafficZoneAt(625, 375), 9000), shopping: empty(), freight: empty(), freightMaterials: new Uint32Array(0), droppedCars: new Float64Array(3), unservedCars: new Float64Array(3), walking: noWalking() };
    for (let k = 0; k < DAYS; k++) {
      state.tick += 100;
      const work = prepareAssignment(assignmentInput(state, [MORNING]));
      work.table = table;
      countShopping(work);
      assignPeriod(work);
      applyAssignment(state, work.output);
    }
    const v = trafficVolume(state, straight, MORNING, FORWARD);
    const w = trafficVolume(state, detour[1] as number, MORNING, FORWARD);
    const tDirect = trafficTime(state, straight, MORNING, FORWARD);
    const tDetour = detour.reduce((sum, seg) => sum + trafficTime(state, seg, MORNING, FORWARD), 0);
    return { direct: v, seconds: (v * tDirect + w * tDetour) / (v + w) };
  }

  it("carries more than an avenue over capacity, and the commute is shorter", () => {
    const avenue = commute("avenue");
    const large = commute("largeAvenue");
    expect(large.direct).toBeGreaterThan(avenue.direct);
    expect(large.seconds).toBeLessThan(avenue.seconds);
  });
});
