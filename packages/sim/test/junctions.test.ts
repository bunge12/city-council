import { describe, expect, it } from "vitest";
import * as entry from "../src/index";
import { ROAD_TYPES, roadTypeIndex } from "../src/roads/balance";
import { applyRoadDelta, drainRoadChanges, encodeRoadDelta, recordRoadChanges } from "../src/roads/delta";
import {
  buildCongestedGraph,
  congestedGraphOf,
  existingCongestedGraph,
  junctionDelaySeconds,
  junctionTypeOf,
} from "../src/roads/junctions";
import {
  LEVEL_BRIDGE,
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  NETWORK_RAIL,
  NETWORK_ROAD,
  NODE_ALIVE,
  NONE,
  SEG_ALIVE,
  addNode,
  addSegment,
  createRoadNetwork,
  endJournal,
  isNode,
  isSegment,
  nextSegmentAt,
  nodeIdLimit,
  removeSegment,
  restyleSegment,
  reverseOps,
  segmentIdLimit,
  startJournal,
  type RoadNetwork,
  setNodeChoice,
} from "../src/roads/network";
import { mainRoadsAt, packMainRoad, type MainRoad } from "../src/roads/main-road";
import { NO_EDGE, buildRoutingGraph, findRoute, freeFlowTime, routingGraphOf, sameRoutingGraph } from "../src/roads/routing";
import { levelOffset } from "../src/roads/levels";
import { nextFloat, nextInt, seedRng } from "../src/rng";
import { hashState } from "../src/hash";
import { serialize } from "../src/snapshot";
import { cloneState, createBareState } from "../src/state";
import { checkTrafficBalance, TRAFFIC_BALANCE, type JunctionType } from "../src/traffic/balance";
import balance from "../balance/traffic.json" with { type: "json" };
import { churnNetwork, growNetwork } from "./road-network-helper";
import { loadScaleCity } from "./scale-fixture";

// Issue #488: junction types and their delay.

const STREET = roadTypeIndex("street");
const AVENUE = roadTypeIndex("avenue");
const ONE_WAY = roadTypeIndex("oneWay");
const HIGHWAY = roadTypeIndex("highway");

interface Arm {
  type: number;
  level?: number;
  network?: number;
}

/** A node at the origin with one segment out to each arm, spread round it. Returns the network and the centre node. */
function star(arms: Arm[]): { net: RoadNetwork; centre: number } {
  const net = createRoadNetwork();
  const centre = addNode(net, 1000, 1000, 0);
  arms.forEach((arm, i) => {
    const angle = (i * 2 * Math.PI) / arms.length;
    const far = addNode(net, 1000 + Math.round(100 * Math.cos(angle)), 1000 + Math.round(100 * Math.sin(angle)), 0);
    addSegment(net, centre, far, { type: arm.type, level: arm.level ?? LEVEL_GROUND, network: arm.network ?? NETWORK_ROAD });
  });
  return { net, centre };
}

const typeAt = (arms: Arm[]): JunctionType => {
  const { net, centre } = star(arms);
  return junctionTypeOf(net, centre);
};

describe("junction types (#488)", () => {
  it("give a junction of streets and one-ways priority, and one with an avenue signals", () => {
    expect(typeAt([{ type: STREET }, { type: STREET }, { type: STREET }])).toBe("priority");
    expect(typeAt([{ type: STREET }, { type: ONE_WAY }, { type: STREET }, { type: ONE_WAY }])).toBe("priority");
    expect(typeAt([{ type: STREET }, { type: STREET }, { type: AVENUE }])).toBe("signals");
    expect(typeAt([{ type: AVENUE }, { type: AVENUE }, { type: AVENUE }, { type: AVENUE }, { type: ONE_WAY }])).toBe("signals");
  });

  it("give a node joining two roads, a dead end and a lone node none", () => {
    expect(typeAt([{ type: STREET }, { type: STREET }])).toBe("none");
    expect(typeAt([{ type: AVENUE }, { type: STREET }])).toBe("none");
    expect(typeAt([{ type: HIGHWAY }, { type: HIGHWAY }])).toBe("none");
    expect(typeAt([{ type: AVENUE }])).toBe("none");
    expect(typeAt([])).toBe("none");
    const { net } = star([]);
    expect(junctionTypeOf(net, 99)).toBe("none");
  });

  it("give three or more highways a merge, on the ground or off it", () => {
    expect(typeAt([{ type: HIGHWAY }, { type: HIGHWAY }, { type: HIGHWAY }])).toBe("merge");
    expect(typeAt([{ type: HIGHWAY }, { type: HIGHWAY }, { type: HIGHWAY }, { type: HIGHWAY }])).toBe("merge");
    const up = { type: HIGHWAY, level: LEVEL_ELEVATED_1 };
    expect(typeAt([up, up, up])).toBe("merge");
    const down = { type: HIGHWAY, level: LEVEL_TUNNEL };
    expect(typeAt([down, down, down])).toBe("merge");
  });

  it("give a highway meeting streets none, as the client drew it", () => {
    // An outside connection's stub ends on a street node.
    expect(typeAt([{ type: HIGHWAY }, { type: STREET }, { type: STREET }])).toBe("none");
    expect(typeAt([{ type: HIGHWAY }, { type: HIGHWAY }, { type: STREET }])).toBe("none");
    // An avenue among them still makes signals.
    expect(typeAt([{ type: HIGHWAY }, { type: AVENUE }, { type: STREET }])).toBe("signals");
  });

  it("give a junction off the ground none, and a crossing between levels no node at all", () => {
    for (const level of [LEVEL_ELEVATED_1, LEVEL_TUNNEL, LEVEL_BRIDGE]) {
      expect(typeAt([{ type: AVENUE, level }, { type: AVENUE, level }, { type: AVENUE, level }])).toBe("none");
      expect(typeAt([{ type: STREET, level }, { type: STREET, level }, { type: STREET, level }])).toBe("none");
      // One road off the ground at the node is enough.
      expect(typeAt([{ type: AVENUE }, { type: AVENUE }, { type: AVENUE, level }])).toBe("none");
    }
  });

  it("type a junction where a ramp lands by the level of each road at that node", () => {
    // A ramp from the ground here up to an elevated road at its far end. At
    // this node it is on the ground, so the junction is typed as one on the
    // ground: the client drew nothing at a ramp's foot before #488, and now
    // draws what the sim charges for.
    const net = createRoadNetwork();
    const centre = addNode(net, 1000, 1000, 0);
    const ends = [addNode(net, 1100, 1000, 0), addNode(net, 900, 1000, 0), addNode(net, 1000, 1100, 0)];
    addSegment(net, ends[0] ?? NONE, centre, { type: STREET });
    addSegment(net, centre, ends[1] ?? NONE, { type: STREET });
    const ramp = addSegment(net, centre, ends[2] ?? NONE, { type: STREET, level: LEVEL_GROUND, levelB: LEVEL_ELEVATED_1 });
    expect(junctionTypeOf(net, centre)).toBe("priority");
    restyleSegment(net, ramp, AVENUE, false);
    expect(junctionTypeOf(net, centre)).toBe("signals");
    // Its top lands on an elevated junction, which is none.
    const top = ends[2] ?? NONE;
    for (const x of [900, 1100]) addSegment(net, top, addNode(net, x, 1100, 0), { type: AVENUE, level: LEVEL_ELEVATED_1 });
    expect(junctionTypeOf(net, top)).toBe("none");
  });

  it("count only roads: rail and path at a node are not part of its junction", () => {
    expect(typeAt([{ type: STREET }, { type: STREET }, { type: 0, network: NETWORK_RAIL }])).toBe("none");
    expect(typeAt([{ type: STREET }, { type: STREET }, { type: STREET }, { type: 0, network: NETWORK_RAIL }])).toBe("priority");
  });

  it("cost the delays in traffic.json, and none nothing", () => {
    expect(junctionDelaySeconds("none")).toBe(0);
    for (const type of entry.DELAYED_JUNCTIONS) expect(junctionDelaySeconds(type)).toBe(TRAFFIC_BALANCE.junctions.delaySeconds[type].value);
    // PRD: "Signals cost more than a priority junction".
    expect(junctionDelaySeconds("signals")).toBeGreaterThan(junctionDelaySeconds("priority"));
  });

  it("are on the sim entry file", () => {
    expect(entry.junctionTypeOf).toBe(junctionTypeOf);
    expect(entry.congestedGraphOf).toBe(congestedGraphOf);
    expect(entry.JUNCTION_TYPES).toEqual(["none", "signals", "priority", "merge", "roundabout", "mainRoad"]);
  });
});

describe("junctions in the traffic balance (#488)", () => {
  const withJunctions = (junctions: unknown): unknown => ({ ...balance, junctions });

  it("pass as written", () => {
    expect(checkTrafficBalance(balance)).toEqual([]);
  });

  it("refuse a list of road types, now a rule of the types (M5.6-02), and a missing or negative delay", () => {
    const j = balance.junctions;
    expect(checkTrafficBalance(withJunctions({ ...j, signalTypes: ["avenue"] }))).toEqual(['junctions has an unknown field "signalTypes"']);
    const noMerge: Partial<typeof j.delaySeconds> = { ...j.delaySeconds };
    delete noMerge.merge;
    expect(checkTrafficBalance(withJunctions({ ...j, delaySeconds: noMerge }))).toEqual(["junctions.delaySeconds.merge is missing"]);
    const negative = { ...j.delaySeconds, signals: { ...j.delaySeconds.signals, value: -1 } };
    expect(checkTrafficBalance(withJunctions({ ...j, delaySeconds: negative })).join()).toContain("junctions.delaySeconds.signals");
    const unsourced: Partial<typeof j.delaySeconds.priority> = { ...j.delaySeconds.priority };
    delete unsourced.source;
    expect(checkTrafficBalance(withJunctions({ ...j, delaySeconds: { ...j.delaySeconds, priority: unsourced } }))).toEqual([
      "junctions.delaySeconds.priority.source is missing",
    ]);
    expect(checkTrafficBalance(withJunctions({ ...j, roundabout: [] }))).toEqual(['junctions has an unknown field "roundabout"']);
    const none: Partial<typeof balance> = { ...balance };
    delete none.junctions;
    expect(checkTrafficBalance(none)).toEqual(["junctions is missing"]);
  });
});

// ---- The client's rule before the move ----

/** The client's lists before #488 moved them into traffic.json. */
const OLD_SIGNAL_TYPES = ["avenue"];
const OLD_YIELD_TYPES = ["street", "oneWay"];

/**
 * Where the client drew lights and signs before #488, as road-geometry.ts
 * had it: at a live node with three or more live road segments, not drawn
 * at a level's height, none of them raised or a bridge; lights when an
 * avenue was among them, yield signs when all were streets or one-ways.
 */
function oldClientProps(net: RoadNetwork, node: number): "signals" | "priority" | "none" {
  if (((net.nodeFlags[node] ?? 0) & NODE_ALIVE) === 0) return "none";
  const segs: number[] = [];
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
    if (((net.segFlags[seg] ?? 0) & SEG_ALIVE) !== 0 && net.segNetwork[seg] === NETWORK_ROAD) segs.push(seg);
  }
  if (segs.length < 3) return "none";
  // nodeLift: the height of the one level all its roads share there, or 0.
  let level = -1;
  let lift = 0;
  for (const seg of segs) {
    const here = (net.segA[seg] === node ? net.segLevelA[seg] : net.segLevelB[seg]) ?? LEVEL_GROUND;
    if (level === -1) level = here;
    else if (level !== here) level = -2;
  }
  if (level >= 0 && level !== LEVEL_BRIDGE) lift = levelOffset(level);
  if (lift !== 0) return "none";
  const raised = (seg: number): boolean => {
    const a = net.segLevelA[seg] ?? LEVEL_GROUND;
    const b = net.segLevelB[seg] ?? LEVEL_GROUND;
    return a !== LEVEL_BRIDGE && (a !== LEVEL_GROUND || b !== LEVEL_GROUND);
  };
  if (segs.some((s) => raised(s) || net.segLevelA[s] === LEVEL_BRIDGE)) return "none";
  const types = segs.map((s) => ROAD_TYPES[net.segType[s] ?? 0]?.id ?? "");
  if (types.some((t) => OLD_SIGNAL_TYPES.includes(t))) return "signals";
  if (types.every((t) => OLD_YIELD_TYPES.includes(t))) return "priority";
  return "none";
}

/** What the client draws now: lights at signals, yield signs at priority. */
function drawnNow(net: RoadNetwork, node: number): "signals" | "priority" | "none" {
  const type = junctionTypeOf(net, node);
  return type === "signals" || type === "priority" ? type : "none";
}

describe("the client's lights and signs after the move (#488)", () => {
  it("stand at the same nodes on the scale city as before", () => {
    const net = loadScaleCity().state.roads;
    const counts = { signals: 0, priority: 0, none: 0 };
    const moved: number[] = [];
    for (let node = 0; node < nodeIdLimit(net); node++) {
      const before = oldClientProps(net, node);
      if (drawnNow(net, node) !== before) moved.push(node);
      counts[before]++;
    }
    expect(moved).toEqual([]);
    // The city has plenty of each, so the comparison means something.
    expect(counts.signals).toBeGreaterThan(1000);
    expect(counts.priority).toBeGreaterThan(1000);
  });
});

// ---- The congested graph ----

/** Random upgrades, reversals and segments off the ground, on top of `churnNetwork`, so every junction type comes and goes. */
function stir(net: RoadNetwork, seed: number, count: number): void {
  const rng = seedRng(seed);
  for (let i = 0; i < count; i++) {
    const seg = nextInt(rng, segmentIdLimit(net));
    if (!isSegment(net, seg) || net.segNetwork[seg] !== NETWORK_ROAD) continue;
    const roll = nextFloat(rng);
    // Highways half the time, so merges come about.
    const type = nextFloat(rng) < 0.5 ? HIGHWAY : nextInt(rng, ROAD_TYPES.length);
    if (roll < 0.7) restyleSegment(net, seg, type, nextFloat(rng) < 0.3);
    else {
      // A segment off the ground beside it, between the same nodes.
      const a = net.segA[seg] ?? NONE;
      const b = net.segB[seg] ?? NONE;
      const level = roll < 0.85 ? LEVEL_ELEVATED_1 : LEVEL_TUNNEL;
      addSegment(net, a, b, { type, level });
    }
  }
}

/** How many nodes of each junction type `net` has. */
function tally(net: RoadNetwork): Record<JunctionType, number> {
  const out: Record<JunctionType, number> = { none: 0, signals: 0, priority: 0, merge: 0, roundabout: 0, mainRoad: 0 };
  for (let node = 0; node < nodeIdLimit(net); node++) if (isNode(net, node)) out[junctionTypeOf(net, node)]++;
  return out;
}

describe("congested routing graph (#488)", () => {
  it("adds and removes a segment at a junction and equals one built afresh", () => {
    // A T of streets: priority. An avenue makes it a crossroads with signals.
    const { net, centre } = star([{ type: STREET }, { type: STREET }, { type: STREET }]);
    const graph = congestedGraphOf(net);
    const far = addNode(net, 1000, 900, 0);
    const avenue = addSegment(net, far, centre, { type: AVENUE });
    expect(junctionTypeOf(net, centre)).toBe("signals");
    expect(sameRoutingGraph(graph, buildCongestedGraph(net))).toBe(true);
    // Every street's edge into the centre now pays for signals.
    for (let seg = 0; seg < 3; seg++) {
      expect(graph.edgeTime[2 * seg + 1]).toBe(freeFlowTime(net, seg, false) + junctionDelaySeconds("signals"));
      expect(graph.edgeTime[2 * seg]).toBe(freeFlowTime(net, seg, true));
    }
    removeSegment(net, avenue);
    expect(junctionTypeOf(net, centre)).toBe("priority");
    expect(graph.edgeTime[2 * avenue]).toBe(NO_EDGE);
    expect(sameRoutingGraph(graph, buildCongestedGraph(net))).toBe(true);
    // Down to two roads: a bend with no junction and no delay.
    removeSegment(net, 2);
    expect(junctionTypeOf(net, centre)).toBe("none");
    expect(sameRoutingGraph(graph, buildCongestedGraph(net))).toBe(true);
    expect(graph.edgeTime[1]).toBe(freeFlowTime(net, 0, false));
    // An upgrade in place changes the junction too.
    addSegment(net, far, centre, { type: STREET });
    restyleSegment(net, 0, AVENUE, false);
    expect(junctionTypeOf(net, centre)).toBe("signals");
    expect(sameRoutingGraph(graph, buildCongestedGraph(net))).toBe(true);
  });

  it("equals one built afresh after a long run of builds, bulldozes, upgrades, levels and undos", () => {
    const net = createRoadNetwork();
    growNetwork(net, 60, 1500);
    const graph = congestedGraphOf(net);
    for (let round = 0; round < 8; round++) {
      churnNetwork(net, 61 + round, 200);
      stir(net, 71 + round, 150);
      // And an undo of a run of changes, which puts segments back mid-list.
      startJournal(net);
      churnNetwork(net, 81 + round, 50);
      stir(net, 91 + round, 10);
      reverseOps(net, endJournal(net));
    }
    // Main roads (M6-25) at every other junction with lights, and then roads changed under them.
    for (let node = 0; node < nodeIdLimit(net); node += 2) {
      const main = isNode(net, node) && junctionTypeOf(net, node) === "signals" ? mainRoadsAt(net, node).at(-1) : undefined;
      if (main) setNodeChoice(net, node, packMainRoad(net, node, main));
    }
    expect(sameRoutingGraph(graph, buildCongestedGraph(net))).toBe(true);
    churnNetwork(net, 99, 20);
    // A ring node with one arm, two ring pieces and a street, which random churn seldom makes (M5.6-11).
    const ring = roadTypeIndex("roundabout1");
    const hub = addNode(net, 9000, 9000, 0);
    addSegment(net, addNode(net, 8980, 9000, 0), hub, { type: ring });
    addSegment(net, hub, addNode(net, 9000, 8980, 0), { type: ring });
    addSegment(net, hub, addNode(net, 9020, 9020, 0), { type: STREET });
    expect(junctionTypeOf(net, hub)).toBe("roundabout");
    // And a crossing with a main road, which the churn may have built over.
    const crossing = addNode(net, 9200, 9200, 0);
    for (const [dx, dz] of [[-20, 0], [20, 0], [0, 20]] as const) addSegment(net, crossing, addNode(net, 9200 + dx, 9200 + dz, 0), { type: STREET });
    setNodeChoice(net, crossing, packMainRoad(net, crossing, mainRoadsAt(net, crossing)[0] as MainRoad));
    const types = tally(net);
    for (const type of entry.JUNCTION_TYPES) expect(types[type], type).toBeGreaterThan(0);
    expect(congestedGraphOf(net)).toBe(graph);
    expect(sameRoutingGraph(graph, buildCongestedGraph(net))).toBe(true);
  });

  it("follows road deltas on a client's copy", () => {
    const net = createRoadNetwork();
    growNetwork(net, 100, 400);
    const copy = cloneState({ ...createBareState(0), roads: net }).roads;
    const graph = congestedGraphOf(copy);
    recordRoadChanges(net);
    for (let round = 0; round < 5; round++) {
      churnNetwork(net, 101 + round, 100);
      stir(net, 111 + round, 20);
      const changes = drainRoadChanges(net);
      if (!changes) continue;
      const applied = applyRoadDelta(copy, encodeRoadDelta(net, changes));
      if (typeof applied === "string") throw new Error(applied);
      expect(sameRoutingGraph(graph, buildCongestedGraph(copy))).toBe(true);
    }
  });

  it("leaves M1's free-flow graph alone, and is not part of state", () => {
    const state = createBareState(7);
    growNetwork(state.roads, 120, 300);
    const before = hashState(state);
    const bytes = serialize(state);
    const free = routingGraphOf(state.roads);
    const congested = congestedGraphOf(state.roads);
    expect(congested).not.toBe(free);
    expect(hashState(state)).toBe(before);
    expect(serialize(state)).toEqual(bytes);
    expect(existingCongestedGraph(cloneState(state).roads)).toBeNull();
    stir(state.roads, 121, 50);
    expect(sameRoutingGraph(free, buildRoutingGraph(state.roads))).toBe(true);
    expect(sameRoutingGraph(congested, buildCongestedGraph(state.roads))).toBe(true);
  });

  it("times a route at its free-flow time plus the delay of each junction it enters", () => {
    const net = createRoadNetwork();
    growNetwork(net, 130, 1500);
    stir(net, 131, 200);
    const graph = congestedGraphOf(net);
    const free = buildRoutingGraph(net);
    const rng = seedRng(132);
    const nodes: number[] = [];
    for (let node = 0; node < nodeIdLimit(net); node++) if (isNode(net, node)) nodes.push(node);
    let routes = 0;
    let passed = 0;
    let slower = 0;
    for (let i = 0; i < 600; i++) {
      const from = nodes[nextInt(rng, nodes.length)] ?? 0;
      const to = nodes[nextInt(rng, nodes.length)] ?? 0;
      const found = findRoute(graph, from, to);
      if (!found.ok) continue;
      const { route } = found;
      routes++;
      // Edge by edge, as the search adds them: the segment's time, then the junction it enters.
      let time = 0;
      route.segments.forEach((seg, k) => {
        const entered = route.nodes[k + 1] ?? NONE;
        const delay = junctionDelaySeconds(junctionTypeOf(net, entered));
        if (delay > 0) passed++;
        time += freeFlowTime(net, seg, route.forward[k] ?? true) + delay;
      });
      expect(route.time).toBe(time);
      // Never quicker than the quickest free-flow route.
      const plain = findRoute(free, from, to);
      expect(plain.ok).toBe(true);
      if (plain.ok) {
        expect(route.time).toBeGreaterThanOrEqual(plain.route.time);
        if (route.time > plain.route.time) slower++;
      }
    }
    expect(routes).toBeGreaterThan(50);
    expect(passed).toBeGreaterThan(50);
    expect(slower).toBeGreaterThan(20);
  });

  it("goes round a junction with signals when that is quicker", () => {
    // From W to E: straight through a crossroads with an avenue, or round
    // it by a street a few metres longer.
    const net = createRoadNetwork();
    const w = addNode(net, 1000, 1000, 0);
    const c = addNode(net, 1100, 1000, 0);
    const e = addNode(net, 1200, 1000, 0);
    const n = addNode(net, 1100, 900, 0);
    const s = addNode(net, 1100, 1100, 0);
    const bypass = addNode(net, 1100, 1030, 0);
    addSegment(net, w, c, { type: STREET });
    addSegment(net, c, e, { type: STREET });
    addSegment(net, n, c, { type: AVENUE });
    addSegment(net, c, s, { type: AVENUE });
    addSegment(net, w, bypass, { type: STREET });
    addSegment(net, bypass, e, { type: STREET });
    expect(junctionTypeOf(net, c)).toBe("signals");
    const plain = findRoute(buildRoutingGraph(net), w, e);
    const congested = findRoute(congestedGraphOf(net), w, e);
    if (!plain.ok || !congested.ok) throw new Error("no route");
    expect(plain.route.nodes).toEqual([w, c, e]);
    expect(congested.route.nodes).toEqual([w, bypass, e]);
  });
});
