// Junction types and the congested routing graph (#488, PRD "Assignment":
// "Intersections add a fixed delay by type").
//
// A node's junction type follows from the road segments that meet there:
// how many, of which types, and on which level. Where that gives signals or
// yield signs the player can pick the other (M5.7-20, `SetJunction`), or a
// main road the other roads yield to (M6-25, main-road.ts), and
// the node's flags keep the choice. The lists of types and the
// delay of each junction type are in `balance/traffic.json` under
// `junctions`. The client draws its traffic lights and yield signs from
// `junctionTypeOf` as well, so what is on screen and what the sim charges
// never disagree.
//
// The congested graph is a routing graph like M1's (routing.ts), searched
// the same way, whose edges also pay the delay of the junction they enter.
// It is apart from M1's free-flow graph, which M3's travel table,
// `nearestOutside` and the route tool go on reading. Its segment times are
// free-flow: the assignment job (traffic/assign.ts, #477) prices its own
// edges per period from the congested times in state, with the same delays.
//
// An edge's time here depends on the other segments at the node it enters,
// so adding, removing or restyling a segment refreshes every edge at its
// two nodes, and a graph kept current equals one built afresh. It is
// derived data, never saved (PRD, "Derived data").
//
// Only add and compare (CLAUDE.md rule 6).

import type { RoadNumbers } from "./balance";
import { roadTypeFlags } from "./types";
import { LEVEL_BORE, LEVEL_GROUND, LEVEL_VIADUCT, NETWORK_ROAD, NODE_CHOICE, NODE_MAIN_ROAD, NODE_SIGNALS, NODE_YIELDS, NONE, isNode, nextSegmentAt, observeNetwork, setNodeChoice, type RoadNetwork } from "./network";
import { NO_EDGE, buildRoutingGraph, freeFlowTime, refreshRoutingSegment, type EdgeCost, type RoutingGraph } from "./routing";
import { canBeMainRoad, mainRoadOf, mainRoadsAt, packMainRoad, type MainRoad } from "./main-road";
import { TRAFFIC_BALANCE, type JunctionType } from "../traffic/balance";
import { DerivedCache } from "../derived-cache";

/** Fewest road segments at a node that make it a junction. Two make a bend or a joint. */
export const JUNCTION_MIN_ROADS = 3;

/** The controls a player can switch a junction between: lights, yield signs on every road (M5.7-20), or a main road the others yield to (M6-25). */
export const JUNCTION_CHOICES = ["signals", "priority", "mainRoad"] as const;
export type JunctionChoice = (typeof JUNCTION_CHOICES)[number];

const isChoice = (type: unknown): type is JunctionChoice => (JUNCTION_CHOICES as readonly unknown[]).includes(type);

/** Whether the player can switch a junction of type `type`. */
export const canSwitch = (type: JunctionType): type is JunctionChoice => isChoice(type);

/**
 * What kind of junction node `node` is: what its roads make it
 * (`junctionTypeByRoads`), or the player's choice where that is signals or
 * priority: lights, yield signs or a main road. The choice stays on the node when its roads change, and counts
 * for nothing while they make it a merge, a roundabout or no junction.
 */
export function junctionTypeOf(net: RoadNetwork, node: number): JunctionType {
  const type = junctionTypeByRoads(net, node);
  if (!isChoice(type)) return type;
  const choice = (net.nodeFlags[node] ?? 0) & NODE_CHOICE;
  if ((choice & NODE_MAIN_ROAD) !== 0) return mainRoadOf(net, node) !== null ? "mainRoad" : type;
  return choice === NODE_SIGNALS ? "signals" : choice === NODE_YIELDS ? "priority" : type;
}

/** The two roads the main road runs along at `node`, or null where the junction has none now (M6-25). */
export function mainRoadAt(net: RoadNetwork, node: number): MainRoad | null {
  return junctionTypeOf(net, node) === "mainRoad" ? mainRoadOf(net, node) : null;
}

/**
 * Seconds at no load a car loses entering the junction at `node` from
 * segment `seg`: its type's, and nothing on its main road (M6-25).
 */
export function junctionDelayFrom(net: RoadNetwork, node: number, seg: number): number {
  const type = junctionTypeOf(net, node);
  if (type === "mainRoad" && mainRoadOf(net, node)?.includes(seg)) return 0;
  return junctionDelaySeconds(type);
}

/**
 * What kind of junction the road segments at node `node` make it, before
 * any choice of the player's:
 *
 * - fewer than three: none. A bend, a curve joint, a grid's split or a
 *   road's end has no junction;
 * - every one of a merge type (a highway or a ramp): merge, on any level;
 * - any not on the ground at this node: none;
 * - two ring segments and one other road: roundabout (M5.6-11), so each ring node with an arm that a car
 *   passes costs it the ring's small delay, and an arm's signals type does not put lights on the ring.
 *   Any other node a ring piece reaches (a stub off a crossroads, a street drawn across the ring, two
 *   arms at one node) is no roundabout: it falls to the rules below, a ring piece counting as a
 *   priority road, so hanging a ring piece on signals does not swap their delay for the ring's;
 * - any of a signals type (a road of three lanes or more, or wider than small): signals;
 * - every one of a priority type (a small road of one or two lanes, or a ramp): priority;
 * - otherwise none.
 *
 * Rail and path segments are not roads and do not count. A node that does
 * not exist is none.
 */
export function junctionTypeByRoads(net: RoadNetwork, node: number): JunctionType {
  if (!isNode(net, node)) return "none";
  let roads = 0;
  let allMerge = true;
  let ground = true;
  let anySignal = false;
  let allPriority = true;
  let rings = 0;
  // Which junction rule each type falls under (M5.6-02, `deriveRoadType`), custom types included.
  const { signals, priority, merge, roundabout } = roadTypeFlags(net);
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
    if (net.segNetwork[seg] !== NETWORK_ROAD) continue;
    roads++;
    const type = net.segType[seg] ?? 0;
    allMerge &&= merge[type] === 1;
    anySignal ||= signals[type] === 1;
    allPriority &&= priority[type] === 1 || roundabout[type] === 1;
    if (roundabout[type] === 1) rings++;
    const level = net.segA[seg] === node ? net.segLevelA[seg] : net.segLevelB[seg];
    // A bridge or tunnel on an even grade ends on the ground, so its junction is one there (#967).
    ground &&= level === LEVEL_GROUND || level === LEVEL_VIADUCT || level === LEVEL_BORE;
  }
  return junctionOf(roads, allMerge, ground, anySignal, allPriority, rings);
}

/** The junction rule itself, from what the roads at a node add up to. */
function junctionOf(roads: number, allMerge: boolean, ground: boolean, anySignal: boolean, allPriority: boolean, rings: number): JunctionType {
  if (roads < JUNCTION_MIN_ROADS) return "none";
  if (allMerge) return "merge";
  if (!ground) return "none";
  if (rings === 2 && roads === 3) return "roundabout";
  if (anySignal) return "signals";
  if (allPriority) return "priority";
  return "none";
}

/**
 * The junction roads of types `types` would make at a node, all on the
 * ground there when `ground`: `junctionTypeOf` without a network, for a
 * type that no network holds yet, such as one the road builder is
 * making (M5.6-02).
 */
export function junctionOfTypes(types: readonly Pick<RoadNumbers, "signals" | "priority" | "merge" | "roundabout">[], ground = true): JunctionType {
  return junctionOf(
    types.length,
    types.every((t) => t.merge),
    ground,
    types.some((t) => t.signals),
    types.every((t) => t.priority || t.roundabout),
    types.filter((t) => t.roundabout).length,
  );
}

/** What a junction of each choice has, for the reasons `planSetJunction` gives. */
const CHOICE_NAMES: Readonly<Record<JunctionChoice, string>> = { signals: "traffic lights", priority: "yield signs on every road", mainRoad: "that main road" };

/**
 * Checks a `SetJunction` payload: `node`, where it stood when the sender
 * picked it, `x` and `z`, since a node id is taken again once its node is
 * gone, and `type`, "signals", "priority" or "mainRoad". A main road takes
 * `main`, the two segments at the node it runs along; without it, it is the
 * first `mainRoadsAt` gives. Refused off a junction the player can switch,
 * and where it already has that control. Gives the node's flags for the choice.
 */
export function planSetJunction(net: RoadNetwork, payload: unknown): { ok: true; node: number; choice: number } | { ok: false; reason: string } {
  const { node, x, z, type, main } = (typeof payload === "object" && payload !== null ? payload : {}) as { node?: unknown; x?: unknown; z?: unknown; type?: unknown; main?: unknown };
  if (!Number.isSafeInteger(node) || (node as number) < 0) return { ok: false, reason: "SetJunction payload.node must be a node id" };
  if (!Number.isFinite(x) || !Number.isFinite(z)) return { ok: false, reason: "SetJunction payload.x and payload.z must say where the node is" };
  if (!isChoice(type)) return { ok: false, reason: `SetJunction payload.type must be one of ${JUNCTION_CHOICES.join(", ")}` };
  if (!isNode(net, node as number) || net.nodeX[node as number] !== x || net.nodeZ[node as number] !== z) return { ok: false, reason: "This junction changed after you picked it, so nothing was done" };
  const now = junctionTypeOf(net, node as number);
  if (now === "none") return { ok: false, reason: "Only a junction of three or more roads on the ground can have traffic lights or yield signs" };
  if (now === "merge") return { ok: false, reason: "A highway merge has no traffic lights or yield signs" };
  if (now === "roundabout") return { ok: false, reason: "Roads into a roundabout always yield" };
  if (type !== "mainRoad") {
    if (now === type) return { ok: false, reason: `That junction already has ${CHOICE_NAMES[type]}` };
    return { ok: true, node: node as number, choice: type === "signals" ? NODE_SIGNALS : NODE_YIELDS };
  }
  const road = main === undefined ? mainRoadsAt(net, node as number)[0] : asPair(main);
  if (main !== undefined && road === undefined) return { ok: false, reason: "SetJunction payload.main must be two segment ids" };
  if (road === undefined || !canBeMainRoad(net, node as number, road[0], road[1])) return { ok: false, reason: "Traffic can't drive through this junction along those two roads" };
  const held = now === "mainRoad" ? mainRoadOf(net, node as number) : null;
  if (held && road.includes(held[0]) && road.includes(held[1])) return { ok: false, reason: `That junction already has ${CHOICE_NAMES[type]}` };
  return { ok: true, node: node as number, choice: packMainRoad(net, node as number, road) };
}

/** `value` as two different segment ids, or undefined. */
function asPair(value: unknown): MainRoad | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [a, b] = value as unknown[];
  return Number.isSafeInteger(a) && Number.isSafeInteger(b) && a !== b ? [a as number, b as number] : undefined;
}

/** Switches the junction `planSetJunction` passed. */
export function setJunction(net: RoadNetwork, node: number, choice: number): void {
  setNodeChoice(net, node, choice);
}

/** Seconds a car loses entering a junction of type `type`: with a main road, a car from a road that yields. None costs nothing. */
export function junctionDelaySeconds(type: JunctionType): number {
  return type === "none" ? 0 : TRAFFIC_BALANCE.junctions.delaySeconds[type].value;
}

/**
 * The congested edge cost at free-flow: the segment's free-flow time plus
 * the delay of the junction the edge enters. Only a road pays a junction.
 * The assignment job adds the same delay to the congested times in state
 * (traffic/assign.ts, #477).
 */
export const congestedTime: EdgeCost = (net, seg, forward) => {
  const base = freeFlowTime(net, seg, forward);
  if (net.segNetwork[seg] !== NETWORK_ROAD) return base;
  const entered = (forward ? net.segB[seg] : net.segA[seg]) ?? NONE;
  return base + junctionDelayFrom(net, entered, seg);
};

/**
 * A new congested routing graph over `net` as it is now. It does not follow
 * later changes; for that, use `congestedGraphOf`.
 */
export function buildCongestedGraph(net: RoadNetwork): RoutingGraph {
  return buildRoutingGraph(net, congestedTime);
}

/** Works out again both edges of every segment at `node`, whose junction may have changed. */
export function refreshCongestedNode(graph: RoutingGraph, node: number): void {
  const { net } = graph;
  if (!isNode(net, node)) return;
  for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) refreshRoutingSegment(graph, seg);
}

// Live graphs by network object, as with the free-flow graph.
const live = new DerivedCache<RoadNetwork, RoutingGraph>();

/**
 * The congested routing graph of `net`, kept current through every change
 * made with the functions in network.ts. Built on first use.
 *
 * For routes between nodes (`findRoute`). A delay is charged on the edge
 * into a junction, so a route pays for the junction it ends at and not the
 * one it starts at. `findRouteBetween` prices part of a segment as that
 * share of its edge, delay included, so on this graph it would spread a
 * junction's delay along the segment before it: nothing routes between
 * points on it yet.
 */
export function congestedGraphOf(net: RoadNetwork): RoutingGraph {
  let graph = live.get(net);
  if (!graph) {
    const built = buildCongestedGraph(net);
    // A segment changes the junction at both its nodes, and with it every
    // edge into them. A removed segment is out of its nodes' lists by the
    // time the observers hear, except in a restyle, which reports it added
    // again straight after.
    const touch = (id: number): void => {
      refreshCongestedNode(built, net.segA[id] ?? NONE);
      refreshCongestedNode(built, net.segB[id] ?? NONE);
    };
    observeNetwork(net, {
      nodeAdded: () => undefined,
      nodeRemoving: () => undefined,
      segmentAdded: touch,
      segmentRemoving: (id) => {
        touch(id);
        if (2 * id + 1 < built.edgeTime.length) {
          built.edgeTime[2 * id] = NO_EDGE;
          built.edgeTime[2 * id + 1] = NO_EDGE;
        }
      },
      nodeSwitched: (node) => refreshCongestedNode(built, node),
    });
    live.set(net, built);
    graph = built;
  }
  return graph;
}

/** The congested graph of `net` if one has been built, or null. For `applyRoadDelta`. */
export function existingCongestedGraph(net: RoadNetwork): RoutingGraph | null {
  return live.get(net) ?? null;
}
