// Carriageways at a highway merge: a car off an on-ramp keeps to the side
// of the highway the ramp joins, and none turns across the highway onto an
// off-ramp pointing back the way it came (roads/carriageways.ts).

import { describe, expect, it, vi } from "vitest";
import { createBareState, roadTypeIndex, step, unlockMilestone, type Command, type DroppedCommand, type SimState } from "../src/index";
import { carriagewaysAt, carriagewaysOf } from "../src/roads/carriageways";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { findRoute, findRouteBetween, routingGraphOf } from "../src/roads/routing";
import { buildCongestedGraph, congestedGraphOf } from "../src/roads/junctions";
import { NONE } from "../src/roads/network";
import { rebuildTravelTimesNow, travelZoneSources, zoneTravelTime } from "../src/travel-times";
import { copyRoadTypeRows, roadTypeFlags } from "../src/roads/types";
import { ASSIGNMENT_PARTS, assignmentInput, routeRowsOf, routerOf, runAssignment, type RouteGraph } from "../src/traffic/assign";
import { dealParts, type JobData } from "../src/jobs/jobs";
import { buildTrafficZones } from "../src/traffic/zones";
import { junctionDelays } from "../src/traffic/assign";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit } from "./seen-ends";
import { beforeTheRule } from "./same-level-rule";

vi.mock("../src/roads/same-level", async (importOriginal) => (await import("./same-level-rule")).sameLevelRuleMock(await importOriginal()));

const SEED = 2026;
const HIGHWAY = roadTypeIndex("highway");
const RAMP = roadTypeIndex("highwayRamp");
const HIGHWAYS_OPEN = unlockMilestone("highways") + 1;
/** Seed 2026's ground is gentle enough for a highway here, as highway-ramps.test.ts has it. */
const NORTH = 1700;

let seq = 0;
function ok(state: SimState, payload: unknown): void {
  const c: Command = { seq: ++seq, playerId: "p1", type: "BuildRoad", payload };
  expect(submit(state, c)).toEqual({ ok: true });
  const dropped: DroppedCommand[] = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
  expect(state.log.at(-1)?.seq).toBe(c.seq);
}

type P = [number, number];
const road = (from: P, to: P, type: string) => ({ from: { x: from[0], z: from[1] - NORTH }, to: { x: to[0], z: to[1] - NORTH }, type });

function nodeAt(state: SimState, x: number, z: number): number {
  const net = state.roads;
  for (let n = 0; n < net.nodeX.length; n++) if (net.nodeX[n] === x && net.nodeZ[n] === z - NORTH && (net.nodeFirstSeg[n] ?? -1) >= 0) return n;
  throw new Error(`no node at ${x}, ${z}`);
}

/** The live segment of type `type` between the nodes at `a` and `b`. */
function segmentBetween(state: SimState, a: P, b: P, type: number): number {
  const na = nodeAt(state, a[0], a[1]);
  const nb = nodeAt(state, b[0], b[1]);
  const net = state.roads;
  for (let seg = 0; seg < segmentIdLimit(net); seg++) {
    if (!isSegment(net, seg) || net.segType[seg] !== type) continue;
    if ((net.segA[seg] === na && net.segB[seg] === nb) || (net.segA[seg] === nb && net.segB[seg] === na)) return seg;
  }
  throw new Error(`no segment between ${a} and ${b}`);
}

const WEST: P = [4000, 4500];
const MERGE: P = [4300, 4500];
const EAST: P = [4600, 4500];
/** Between the merge and the east end, where a highway built in two pieces has a joint. */
const JOINT: P = [4450, 4500];
/** From the south-west, pointing north-east: it joins the eastbound carriageway. */
const ON_FROM: P = [4100, 4650];
/** To the north-west, pointing north-west: it leaves the westbound carriageway. */
const OFF_TO: P = [4100, 4350];

/** The nodes where a route between nodes goes straight back over the segment it came along. */
function turnsBack(route: { segments: readonly number[]; nodes: readonly number[] }): number[] {
  return route.segments.flatMap((seg, i) => (i > 0 && route.segments[i - 1] === seg ? [route.nodes[i] ?? NONE] : []));
}

/**
 * A highway running east from x 4000 to 4600 along z 4500, with an on-ramp
 * and an off-ramp at one node at x 4300, as in the issue's screenshot: each
 * drawn the way its traffic goes.
 */
function merge(): SimState {
  const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
  ok(state, road(WEST, EAST, "highway"));
  ok(state, road(ON_FROM, MERGE, "highwayRamp"));
  ok(state, road(MERGE, OFF_TO, "highwayRamp"));
  return state;
}

describe("carriageways at a merge", () => {
  it("put an on-ramp and an off-ramp on the carriageways their arrows point along", () => {
    const state = merge();
    const node = nodeAt(state, MERGE[0], MERGE[1]);
    const sides = carriagewaysAt(state.roads, roadTypeFlags(state.roads).split, node);
    expect(sides).not.toBeNull();
    const at = (seg: number) => (sides?.segments ?? []).indexOf(seg);
    const west = segmentBetween(state, WEST, MERGE, HIGHWAY);
    const east = segmentBetween(state, MERGE, EAST, HIGHWAY);
    const on = segmentBetween(state, ON_FROM, MERGE, RAMP);
    const off = segmentBetween(state, MERGE, OFF_TO, RAMP);
    // Eastbound arrives over the west highway and leaves over the east one.
    const eastbound = sides?.leave[at(east)];
    expect(sides?.arrive[at(west)]).toBe(eastbound);
    expect(sides?.arrive[at(on)]).toBe(eastbound);
    // Westbound is the other.
    expect(sides?.arrive[at(east)]).toBe(1 - (eastbound ?? 0));
    expect(sides?.leave[at(off)]).toBe(1 - (eastbound ?? 0));
    // The whole network's table agrees with the node's.
    const all = carriagewaysOf(state.roads, roadTypeFlags(state.roads).split);
    expect(Array.from(all.nodes)).toEqual([node]);
    for (const seg of [west, east, on, off]) {
      const end = state.roads.segA[seg] === node ? 2 * seg : 2 * seg + 1;
      expect(all.arrive.get(end), `arrive ${seg}`).toBe(sides?.arrive[at(seg)]);
      expect(all.leave.get(end), `leave ${seg}`).toBe(sides?.leave[at(seg)]);
    }
  });

  it("send a car off the on-ramp only the way it points, on the free-flow and congested graphs", () => {
    const state = merge();
    const east = segmentBetween(state, MERGE, EAST, HIGHWAY);
    const on = segmentBetween(state, ON_FROM, MERGE, RAMP);
    const off = segmentBetween(state, MERGE, OFF_TO, RAMP);
    const start = nodeAt(state, ON_FROM[0], ON_FROM[1]);
    for (const graph of [routingGraphOf(state.roads), buildCongestedGraph(state.roads)]) {
      // To the west end it has to drive east first and turn at the highway's end: never straight across.
      const west = findRoute(graph, start, nodeAt(state, WEST[0], WEST[1]));
      expect(west.ok).toBe(true);
      if (!west.ok) return;
      expect(west.route.segments.slice(0, 2)).toEqual([on, east]);
      expect(west.route.nodes).toContain(nodeAt(state, EAST[0], EAST[1]));
      // Nor onto the off-ramp, which points back west from the other carriageway.
      const back = findRoute(graph, start, nodeAt(state, OFF_TO[0], OFF_TO[1]));
      expect(back.ok).toBe(true);
      if (!back.ok) return;
      expect(back.route.segments[1]).toBe(east);
      expect(back.route.segments.at(-1)).toBe(off);
    }
  });

  it("let the westbound carriageway take the off-ramp and the eastbound pass it by", () => {
    const state = merge();
    const graph = routingGraphOf(state.roads);
    const westEnd = segmentBetween(state, WEST, MERGE, HIGHWAY);
    const off = segmentBetween(state, MERGE, OFF_TO, RAMP);
    const fromEast = findRoute(graph, nodeAt(state, EAST[0], EAST[1]), nodeAt(state, OFF_TO[0], OFF_TO[1]));
    expect(fromEast.ok && fromEast.route.segments).toEqual([segmentBetween(state, MERGE, EAST, HIGHWAY), off]);
    // From the west it turns at the east end and comes back.
    const fromWest = findRoute(graph, nodeAt(state, WEST[0], WEST[1]), nodeAt(state, OFF_TO[0], OFF_TO[1]));
    expect(fromWest.ok && fromWest.route.segments[0]).toBe(westEnd);
    expect(fromWest.ok && fromWest.route.nodes).toContain(nodeAt(state, EAST[0], EAST[1]));
  });

  it("route between points by the same rule, onto the end's segment only from the carriageway it leaves", () => {
    const state = merge();
    const graph = routingGraphOf(state.roads);
    const east = segmentBetween(state, MERGE, EAST, HIGHWAY);
    // From halfway up the on-ramp to halfway along the west highway.
    const route = findRouteBetween(graph, 4200, 4575 - NORTH, 4150, 4500 - NORTH);
    expect(route.ok).toBe(true);
    if (!route.ok) return;
    expect(route.route.segments[1]).toBe(east);
  });

  it("put a ramp square to the highway on the carriageway on its side, traffic keeping right", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(state, road(WEST, EAST, "highway"));
    // Off to the south, square to the highway: the south side is eastbound's right.
    ok(state, road(MERGE, [4300, 4800], "highwayRamp"));
    const graph = routingGraphOf(state.roads);
    const fromWest = findRoute(graph, nodeAt(state, WEST[0], WEST[1]), nodeAt(state, 4300, 4800));
    expect(fromWest.ok && fromWest.route.segments).toHaveLength(2);
    const fromEast = findRoute(graph, nodeAt(state, EAST[0], EAST[1]), nodeAt(state, 4300, 4800));
    // Westbound passes it, turns at the west end and comes back.
    expect(fromEast.ok && fromEast.route.nodes).toContain(nodeAt(state, WEST[0], WEST[1]));
  });

  it("stop a car at a highway's end turning off an on-ramp straight onto an off-ramp", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(state, road(MERGE, EAST, "highway"));
    ok(state, road(ON_FROM, MERGE, "highwayRamp"));
    ok(state, road(MERGE, OFF_TO, "highwayRamp"));
    const graph = routingGraphOf(state.roads);
    const across = findRoute(graph, nodeAt(state, ON_FROM[0], ON_FROM[1]), nodeAt(state, OFF_TO[0], OFF_TO[1]));
    // Out to the highway's far end and back.
    expect(across.ok && across.route.nodes).toContain(nodeAt(state, EAST[0], EAST[1]));
  });

  it("never turn a car back where two highway segments meet, to reach the other carriageway's ramp", () => {
    // The highway built in two pieces, so it has a joint east of the merge, and an off-ramp for westbound traffic.
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(state, road(WEST, JOINT, "highway"));
    ok(state, road(JOINT, EAST, "highway"));
    ok(state, road(MERGE, OFF_TO, "highwayRamp"));
    const joint = nodeAt(state, JOINT[0], JOINT[1]);
    const sides = carriagewaysAt(state.roads, roadTypeFlags(state.roads).split, joint);
    expect(sides).not.toBeNull();
    for (const graph of [routingGraphOf(state.roads), buildCongestedGraph(state.roads)]) {
      // Eastbound passes the off-ramp, which leaves the westbound side: it drives on to the end and comes back.
      const route = findRoute(graph, nodeAt(state, WEST[0], WEST[1]), nodeAt(state, OFF_TO[0], OFF_TO[1]));
      expect(route.ok).toBe(true);
      if (!route.ok) return;
      // It turns round only at the highway's dead end, never at the joint.
      expect(turnsBack(route.route)).toEqual([nodeAt(state, EAST[0], EAST[1])]);
      expect(route.route.nodes).toContain(joint);
    }
  });

  it("leave a node with a street at it, or three highways, as one", () => {
    const state = merge();
    // The ramp's foot holds no highway.
    expect(carriagewaysAt(state.roads, roadTypeFlags(state.roads).split, nodeAt(state, ON_FROM[0], ON_FROM[1]))).toBeNull();
    const plain = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(plain, road(WEST, EAST, "highway"));
    // Three highways at one node stand only in a city saved before M5.6-14.
    beforeTheRule(() => ok(plain, road(MERGE, [4300, 4200], "highway")));
    expect(carriagewaysAt(plain.roads, roadTypeFlags(plain.roads).split, nodeAt(plain, MERGE[0], MERGE[1]))).toBeNull();
    expect(carriagewaysOf(plain.roads, roadTypeFlags(plain.roads).split).nodes).toHaveLength(0);
  });
});

describe("the assignment's roads", () => {
  function routeGraph(state: SimState): RouteGraph {
    const net = state.roads;
    return { ...net, ...copyRoadTypeRows(net), connections: state.connections };
  }

  it("give a split node a second node, and leave the on-ramp only toward the way it points", () => {
    const state = merge();
    const rows = routeRowsOf(routeGraph(state));
    const nodes = state.roads.nodeFlags.length;
    const node = nodeAt(state, MERGE[0], MERGE[1]);
    expect(rows.real.length).toBe(nodes + 1);
    expect(rows.real[nodes]).toBe(node);
    const on = segmentBetween(state, ON_FROM, MERGE, RAMP);
    const east = segmentBetween(state, MERGE, EAST, HIGHWAY);
    const off = segmentBetween(state, MERGE, OFF_TO, RAMP);
    const west = segmentBetween(state, WEST, MERGE, HIGHWAY);
    const wayOver = (seg: number): number => rows.seg.indexOf(seg);
    const outOf = (n: number): number[] => Array.from(rows.seg.subarray(rows.first[n] ?? 0, rows.first[n + 1] ?? 0));
    const fromRamp = rows.to[wayOver(on)] ?? -1;
    expect(outOf(fromRamp)).toEqual([east]);
    // The other carriageway leaves over the west highway and the off-ramp.
    const other = fromRamp === node ? nodes : node;
    expect(outOf(other).sort((a, b) => a - b)).toEqual([west, off].sort((a, b) => a - b));
  });

  it("report a route through a split node with the network's node ids", () => {
    const state = merge();
    const router = routerOf(routeGraph(state), buildTrafficZones(state), junctionDelays(state.roads));
    expect(router.delay.length).toBe(router.rows.real.length);
    const { local, rows } = router;
    const nodes = state.roads.nodeFlags.length;
    local.begin();
    local.start(nodeAt(state, EAST[0], EAST[1]), 0);
    // Through the westbound carriageway, the second node, to the off-ramp's end.
    local.aim(nodeAt(state, OFF_TO[0], OFF_TO[1]));
    local.go(rows, new Float64Array(rows.to.length).fill(1));
    const route = local.routeTo(nodeAt(state, OFF_TO[0], OFF_TO[1]));
    expect(route.nodes).toEqual([nodeAt(state, EAST[0], EAST[1]), nodeAt(state, MERGE[0], MERGE[1]), nodeAt(state, OFF_TO[0], OFF_TO[1])]);
    expect(route.nodes.every((n) => n < nodes)).toBe(true);
  });
  it("never turn a car back at a joint between two highway segments", () => {
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(state, road(WEST, JOINT, "highway"));
    ok(state, road(JOINT, EAST, "highway"));
    ok(state, road(MERGE, OFF_TO, "highwayRamp"));
    const router = routerOf(routeGraph(state), buildTrafficZones(state), junctionDelays(state.roads));
    const { local, rows } = router;
    // The merge and the joint each have a second node.
    expect(rows.real.length).toBe(state.roads.nodeFlags.length + 2);
    const offRamp = nodeAt(state, OFF_TO[0], OFF_TO[1]);
    const reach = (from: P) => {
      local.begin();
      local.start(nodeAt(state, from[0], from[1]), 0);
      local.aim(offRamp);
      local.go(rows, new Float64Array(rows.to.length).fill(1));
      return local.routeTo(offRamp);
    };
    // Westbound takes the off-ramp.
    expect(reach(EAST).nodes).toEqual([EAST, JOINT, MERGE, OFF_TO].map((p) => nodeAt(state, p[0], p[1])));
    // Eastbound could only reach it by turning back, and the assignment turns no car round, not even at the dead end.
    expect(reach(WEST).segments).toEqual([]);
  });
});


describe("the travel table", () => {
  it("gives the time of the pathfinder's route between zones, which keeps to the carriageways", () => {
    // A longer highway, and an on-ramp from the zone south of the merge's: its foot is that zone's source.
    const state = credited(funded(createBareState(SEED)), HIGHWAYS_OPEN);
    ok(state, road([3500, 4500], EAST, "highway"));
    ok(state, road([4200, 5100], MERGE, "highwayRamp"));
    ok(state, road(MERGE, OFF_TO, "highwayRamp"));
    rebuildTravelTimesNow(state);
    const graph = congestedGraphOf(state.roads);
    const sources = travelZoneSources(state);
    const zones = [...sources.keys()].filter((z) => sources[z] !== NONE);
    // The merge node is the source of its zone, so its row starts from both its carriageways.
    expect([...sources]).toContain(nodeAt(state, MERGE[0], MERGE[1]));
    const foot = sources.indexOf(nodeAt(state, 4200, 5100));
    const west = sources.indexOf(nodeAt(state, 3500, 4500));
    expect(foot).toBeGreaterThanOrEqual(0);
    expect(west).toBeGreaterThanOrEqual(0);
    let pairs = 0;
    for (const a of zones) {
      for (const b of zones) {
        if (a === b) continue;
        const route = findRoute(graph, sources[a] ?? NONE, sources[b] ?? NONE);
        const time = zoneTravelTime(state, a, b);
        if (!route.ok) {
          expect(time, `zone ${a} to ${b}`).toBeNull();
          continue;
        }
        expect(Math.abs((time ?? 0) - route.route.time), `zone ${a} to ${b}`).toBeLessThanOrEqual(0.5);
        pairs++;
      }
    }
    expect(pairs).toBeGreaterThan(0);
    // From the ramp's foot to the west end, the car drives east first and turns at the highway's end.
    const route = findRoute(graph, sources[foot] ?? NONE, sources[west] ?? NONE);
    expect(route.ok && route.route.nodes).toContain(nodeAt(state, EAST[0], EAST[1]));
  });

  it("route on a helper, from its share alone, as on the worker that built the trip table: a share carries the control points (#569)", () => {
    const state = merge();
    const input = assignmentInput(state, [0, 1, 2]);
    const whole = runAssignment(assignmentInput(state, [0, 1, 2]));
    const work = ASSIGNMENT_PARTS.prepare(input);
    const deal = dealParts(ASSIGNMENT_PARTS.count(work), 3);
    ASSIGNMENT_PARTS.runHere(work, deal[0] ?? []);
    for (const ks of deal.slice(1)) ASSIGNMENT_PARTS.takeShare(work, ks, ASSIGNMENT_PARTS.runShare(ASSIGNMENT_PARTS.share(work, ks)));
    const parted = ASSIGNMENT_PARTS.finish(work) as JobData;
    for (const key of Object.keys(whole)) expect(parted[key], key).toEqual(whole[key as keyof typeof whole]);
  });
});
