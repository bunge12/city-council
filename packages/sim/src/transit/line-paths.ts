// A line's path and its wait (M6-08). Each running line's path on the
// roads, a ride time a period for each hop between two stops, and from them
// the wait between its buses, all found in the assignment job
// (traffic/assign.ts) and landed with the traffic figures.
//
// The job copies the stops, the lines and their figures on its start tick,
// and for each line in use routes from each stop to the next at free-flow
// time on its copy of the roads (`findRouteAlong`), so a path stays where
// the player drew it whatever the jams, and a stop on a one-way is reached
// by driving round to it. A line whose list is what its figures were routed
// for, and near which no road changed since the job they came from,
// within `modes.bus.rerouteMetres` of a box round its stops or on its path,
// keeps its path and only has its times worked out again: routing 64 lines
// of 32 stops every day costs several hundred milliseconds on the 500,000
// city. A broken line is routed again after any road changed. A line out and back is routed out, then back the other way;
// a loop, whose last stop is its first, round once. A hop with no route
// within `modes.bus.longestHopSeconds` breaks the line there: it runs out
// and back on the stops before it, and a way back that fails cuts it again.
//
// A hop's ride time in each period is the sum over its path of each
// segment's time in that period the way it is driven, as the job read it
// (its share of a segment where it starts or ends part way along), the
// delay of each junction it enters at the junction's factor that period,
// and the dwell at the stop it reaches, `modes.bus.dwellSeconds`. A segment
// whose direction has a bus lane costs its free-flow time. The wait is the
// round trip in the morning peak over the line's buses, in whole seconds,
// read with the buses the line has now (`lineWait`).
//
// The landing writes every line's figures, in its last part. A line whose
// `made` and list of stops are what the job copied takes the job's; one made
// or changed since the job started keeps what it had, or nothing, until the
// next landing. Each line's figures carry the start tick of the job they
// came from. A line that lost a stop is routed between the stops it has left
// by the next job: that is its re-route.
//
// Flat arrays by line id (CLAUDE.md rule 7): a line's stops, hops and each
// hop's path are packed runs in line id order. `state.linePaths` is replaced,
// never changed in place, so a host tells a landing by reference. Exact
// arithmetic only (rule 6).

import { NETWORK_ROAD, NONE, SEG_ALIVE, type RoadNetwork } from "../roads/network";
import { buildRoutingGraph, findRouteAlong, freeFlowTime, type RoutingGraph } from "../roads/routing";
import { roadTypeOf } from "../roads/types";
import type { SimState } from "../state";
import { TRAFFIC_BALANCE } from "../traffic/balance";
import { factorAt } from "../traffic/junction-load";
import { BACKWARD, FORWARD, MORNING_PEAK, SPILL_STEPS, TRAFFIC_FIGURES, TRAFFIC_PERIODS, trafficIndex } from "../traffic/traffic";
import { LINES_BALANCE, LINE_IN_USE, isLine, lineIsLoop, type LineState } from "./lines";
import { STOP_IN_USE, isStop, type StopState } from "./stops";
import { lineExtraWaits, type LineCrowdState } from "./crowding";

const P = TRAFFIC_PERIODS;

/** A hop with no riders in any period. */
const NO_RIDERS: readonly number[] = new Array<number>(P).fill(0);

/** A bus's numbers from traffic.json (M6-08). Read at each use, so a test may change one. */
const bus = (): (typeof TRAFFIC_BALANCE)["modes"]["bus"] => TRAFFIC_BALANCE.modes.bus;

/** Every line's path, hop times and the job they came from, in flat arrays by line id. Replaced, never changed in place. */
export interface LinePathState {
  /** The start tick of the job whose figures the line holds, or -1 for none. */
  from: Float64Array;
  /** The `made` of the line it was routed for (lines.ts): a line deleted and made again under its id holds none of these. */
  made: Float64Array;
  /** The line's list of stops as the job copied it: `stopCount` from `stopFirst` in `stops`. */
  stopFirst: Int32Array;
  stopCount: Uint8Array;
  stops: Int32Array;
  /** Beside `stops`: the segment each stood on and how far along it, as `StopState` keeps them, when the job copied them. A stop removed and another placed under its id stands somewhere else, and its line is routed again. */
  placeSeg: Int32Array;
  placeAlong: Int32Array;
  /**
   * How many stops of its list from the first it serves. All of them when
   * no hop broke; fewer where one did, and it runs out and back on those. 0
   * or 1: it runs nowhere.
   */
  served: Uint8Array;
  /** 1 where it runs round its loop, 0 where it runs out and back. */
  loop: Uint8Array;
  /** Its hops: `hopCount` from `hopFirst`, in the order a bus drives them (`hopStops`). */
  hopFirst: Int32Array;
  hopCount: Uint8Array;
  /** By hop and period, `hop * TRAFFIC_PERIODS + period`: its ride time in seconds, the dwell at the stop it reaches included. */
  hopTime: Float64Array;
  /** By hop: its path, `pathCount` edges from `pathFirst` in `path`. */
  pathFirst: Int32Array;
  pathCount: Int32Array;
  /** Edges in the order driven, `2 * seg` from node A to B and `2 * seg + 1` back. The first and last are driven part way, from and to the stops. */
  path: Int32Array;
  /**
   * By hop and period, as `hopTime`: the people riding it a day in that
   * period, in whole thousandths of a person (M6-09, transit/bus-trips.ts).
   * Every one, past the line's capacity too: issue 10 fills a line.
   */
  hopRiders: Float64Array;
  /** By line: the people who board it a day, in whole thousandths, a rider changing onto it among them (M6-09). */
  riders: Float64Array;
}

/** One line's figures as plain data. */
export interface LinePathRow {
  id: number;
  from: number;
  made: number;
  stops: number[];
  /** Where each stop stood when it was routed: its segment and its eighths of a metre along it. */
  placeSeg: number[];
  placeAlong: number[];
  served: number;
  loop: boolean;
  /** Each hop: its ride time by period, its edges, and its riders by period (M6-09). */
  hops: { time: number[]; path: number[]; riders: number[] }[];
  /** The people who board it a day, in whole thousandths (M6-09). */
  riders: number;
}

/** A city with no line figures. */
export function createLinePaths(): LinePathState {
  return linePathsFrom([]);
}

/** The hops a line with `served` stops of its list drives, as pairs of indices in the list: round the loop, or out and back. */
export function hopIndices(count: number, served: number, loop: boolean): [number, number][] {
  const hops: [number, number][] = [];
  if (loop) {
    for (let i = 0; i + 1 < count; i++) hops.push([i, i + 1]);
    return hops;
  }
  for (let i = 0; i + 1 < served; i++) hops.push([i, i + 1]);
  for (let i = served - 1; i > 0; i--) hops.push([i, i - 1]);
  return hops;
}

/** The number of hops a line drives. */
function hopsOf(count: number, served: number, loop: boolean): number {
  return loop ? count - 1 : served >= 2 ? 2 * (served - 1) : 0;
}

/** Line `id`'s figures as a row. */
export function readLinePath(paths: LinePathState, id: number): LinePathRow {
  const stopFirst = paths.stopFirst[id] ?? 0;
  const first = paths.hopFirst[id] ?? 0;
  const hops: LinePathRow["hops"] = [];
  for (let h = first; h < first + (paths.hopCount[id] ?? 0); h++) {
    const at = paths.pathFirst[h] ?? 0;
    hops.push({
      time: Array.from(paths.hopTime.subarray(h * P, h * P + P)),
      path: Array.from(paths.path.subarray(at, at + (paths.pathCount[h] ?? 0))),
      riders: Array.from(paths.hopRiders.subarray(h * P, h * P + P)),
    });
  }
  return {
    id,
    from: paths.from[id] ?? -1,
    made: paths.made[id] ?? 0,
    stops: Array.from(paths.stops.subarray(stopFirst, stopFirst + (paths.stopCount[id] ?? 0))),
    placeSeg: Array.from(paths.placeSeg.subarray(stopFirst, stopFirst + (paths.stopCount[id] ?? 0))),
    placeAlong: Array.from(paths.placeAlong.subarray(stopFirst, stopFirst + (paths.stopCount[id] ?? 0))),
    served: paths.served[id] ?? 0,
    loop: (paths.loop[id] ?? 0) === 1,
    hops,
    riders: paths.riders[id] ?? 0,
  };
}

/** Every line that holds figures, as rows, ascending by id. */
export function linePathRows(paths: LinePathState): LinePathRow[] {
  const rows: LinePathRow[] = [];
  for (let id = 0; id < paths.from.length; id++) if ((paths.from[id] ?? -1) >= 0) rows.push(readLinePath(paths, id));
  return rows;
}

/** The figures `rows` describe, a new table packed in id order, the ids past the last dropped. */
export function linePathsFrom(rows: readonly LinePathRow[]): LinePathState {
  const sorted = [...rows].sort((p, q) => p.id - q.id);
  const length = sorted.length === 0 ? 0 : (sorted[sorted.length - 1]?.id ?? -1) + 1;
  let stopTotal = 0;
  let hopTotal = 0;
  let pathTotal = 0;
  for (const row of sorted) {
    stopTotal += row.stops.length;
    hopTotal += row.hops.length;
    for (const hop of row.hops) pathTotal += hop.path.length;
  }
  const out: LinePathState = {
    from: new Float64Array(length).fill(-1),
    made: new Float64Array(length),
    stopFirst: new Int32Array(length),
    stopCount: new Uint8Array(length),
    stops: new Int32Array(stopTotal),
    placeSeg: new Int32Array(stopTotal),
    placeAlong: new Int32Array(stopTotal),
    served: new Uint8Array(length),
    loop: new Uint8Array(length),
    hopFirst: new Int32Array(length),
    hopCount: new Uint8Array(length),
    hopTime: new Float64Array(hopTotal * P),
    pathFirst: new Int32Array(hopTotal),
    pathCount: new Int32Array(hopTotal),
    path: new Int32Array(pathTotal),
    hopRiders: new Float64Array(hopTotal * P),
    riders: new Float64Array(length),
  };
  let stopAt = 0;
  let hopAt = 0;
  let pathAt = 0;
  let next = 0;
  for (let id = 0; id < length; id++) {
    out.stopFirst[id] = stopAt;
    out.hopFirst[id] = hopAt;
    const row = sorted[next];
    if (row === undefined || row.id !== id) continue;
    next++;
    out.from[id] = row.from;
    out.made[id] = row.made;
    out.stopCount[id] = row.stops.length;
    out.stops.set(row.stops, stopAt);
    out.placeSeg.set(row.placeSeg, stopAt);
    out.placeAlong.set(row.placeAlong, stopAt);
    stopAt += row.stops.length;
    out.served[id] = row.served;
    out.loop[id] = row.loop ? 1 : 0;
    out.riders[id] = row.riders;
    out.hopCount[id] = row.hops.length;
    for (const hop of row.hops) {
      out.hopTime.set(hop.time, hopAt * P);
      out.hopRiders.set(hop.riders, hopAt * P);
      out.pathFirst[hopAt] = pathAt;
      out.pathCount[hopAt] = hop.path.length;
      out.path.set(hop.path, pathAt);
      pathAt += hop.path.length;
      hopAt++;
    }
  }
  return out;
}

// ---- Reading them ----

/** Line `id`'s figures, where it is a line and they were routed for it (its `made`), else null. Its list may have changed since. */
export function linePathOf(state: Pick<SimState, "lines" | "linePaths">, id: number): LinePathRow | null {
  const { lines, linePaths } = state;
  if (!isLine(lines, id) || (linePaths.from[id] ?? -1) < 0 || linePaths.made[id] !== lines.made[id]) return null;
  return readLinePath(linePaths, id);
}

/** The stops each of a row's hops runs from and to, in the order a bus drives them. */
export function hopStops(row: Pick<LinePathRow, "stops" | "served" | "loop">): [number, number][] {
  return hopIndices(row.stops.length, row.served, row.loop).map(([a, b]) => [row.stops[a] ?? NONE, row.stops[b] ?? NONE]);
}

/** Line `id`'s round trip in period `period`, in seconds: the sum of its hops' ride times. Null where it holds no figures or drives no hop. */
export function lineRoundTrip(state: Pick<SimState, "lines" | "linePaths">, id: number, period: number = MORNING_PEAK): number | null {
  const row = linePathOf(state, id);
  if (row === null || row.hops.length === 0) return null;
  let total = 0;
  for (const hop of row.hops) total += hop.time[period] ?? 0;
  return total;
}

/** Line `id`'s wait between buses (M6-08): its round trip in the morning peak over the buses it runs now, in whole seconds. Null where it has no round trip. */
export function lineWait(state: Pick<SimState, "lines" | "linePaths">, id: number): number | null {
  const trip = lineRoundTrip(state, id, MORNING_PEAK);
  const buses = state.lines.buses[id] ?? 0;
  if (trip === null || buses < 1) return null;
  return Math.floor(trip / buses + 0.5);
}

/** Whether line `id` is broken: it holds figures for two or more different stops, and serves fewer of them than its list has, or cannot close its loop. */
export function lineBroken(state: Pick<SimState, "lines" | "linePaths">, id: number): boolean {
  const row = linePathOf(state, id);
  if (row === null || !row.stops.some((s) => s !== row.stops[0])) return false;
  // A loop that cannot close runs out and back: broken, whatever it serves.
  if (lineIsLoop(row.stops)) return !row.loop;
  return row.served < row.stops.length;
}

// ---- The job's part ----

/** What the job copies of the stops and lines (`assignmentInput`). */
export interface LinesInput {
  stopSeg: Int32Array;
  stopAlong: Int32Array;
  /** Where each stop stands, for the walks to and between them (M6-09). */
  stopX: Float64Array;
  stopZ: Float64Array;
  stopFlags: Uint8Array;
  lineFlags: Uint8Array;
  /** Each line's buses, for its wait (M6-09). */
  lineBuses: Uint16Array;
  /** Each line's extra wait at each boarding, in seconds, where it is full (M6-10, transit/crowding.ts). */
  lineExtraWait: Float64Array;
  lineMade: Float64Array;
  lineFirst: Int32Array;
  lineCount: Uint8Array;
  lineStops: Int32Array;
}

/** A copy of `stops`, `lines` and the lines' figures, `paths`, for the job's input, with each line's extra wait from `crowds`. */
export function linesInput(stops: StopState, lines: LineState, paths: LinePathState, crowds: LineCrowdState): LinesInput & HeldLines {
  return {
    ...heldLinesOf(paths),
    stopSeg: stops.seg.slice(),
    stopAlong: stops.along.slice(),
    stopX: stops.x.slice(),
    stopZ: stops.z.slice(),
    stopFlags: stops.flags.slice(),
    lineFlags: lines.flags.slice(),
    lineBuses: lines.buses.slice(),
    lineExtraWait: lineExtraWaits(lines, crowds),
    lineMade: lines.made.slice(),
    lineFirst: lines.first.slice(),
    lineCount: lines.count.slice(),
    lineStops: lines.stops.slice(),
  };
}

/** What the routing reads of the job's input beside the stops and lines: the roads, and the figures as state held them on the start tick. */
export interface LineRoads extends LinesInput, HeldLines {
  nodeX: Float64Array;
  nodeZ: Float64Array;
  segFlags: Uint8Array;
  segNetwork: Uint8Array;
  segType: Uint8Array;
  /** State's figures, every period, in state's order (`trafficIndex`), and the spill and stamps as `routedFigures` in assign.ts reads them. */
  heldTime: Float64Array;
  heldSpill: Uint16Array;
  stamp: Float64Array;
  heldFrom: Float64Array;
  /** By node and period: the junctions' factors on their delays (`TrafficState.junctionFactor`). */
  junctionFactor: Uint16Array;
  start: Float64Array;
}

/** The arrays of a `LinePathState` as the job's output names them; its input names them with `held` in front, `heldLineFrom` and so on. */
export const LINE_OUTPUT_KEYS = {
  lineFrom: "from",
  lineMade: "made",
  lineStopFirst: "stopFirst",
  lineStopCount: "stopCount",
  lineStops: "stops",
  linePlaceSeg: "placeSeg",
  linePlaceAlong: "placeAlong",
  lineServed: "served",
  lineLoop: "loop",
  lineHopFirst: "hopFirst",
  lineHopCount: "hopCount",
  lineHopTime: "hopTime",
  linePathFirst: "pathFirst",
  linePathCount: "pathCount",
  linePath: "path",
  lineHopRiders: "hopRiders",
  lineRiders: "riders",
} as const satisfies Record<string, keyof LinePathState>;

export type LineOutput = { [K in keyof typeof LINE_OUTPUT_KEYS]: LinePathState[(typeof LINE_OUTPUT_KEYS)[K]] };

/** `paths` under the job output's names. */
export function lineOutputOf(paths: LinePathState): LineOutput {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(LINE_OUTPUT_KEYS)) out[key] = paths[field];
  return out as LineOutput;
}

/** The figures a job's output carries. */
export function linePathsOfOutput(output: LineOutput): LinePathState {
  const paths: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(LINE_OUTPUT_KEYS)) paths[field] = output[key as keyof LineOutput];
  return paths as unknown as LinePathState;
}

/** The figures the lines held on the job's start tick, as its input names them. */
export type HeldLines = { [K in keyof typeof LINE_OUTPUT_KEYS as `held${Capitalize<K>}`]: LineOutput[K] };

function heldKey(key: string): string {
  return `held${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

/** The input's names of the lines' figures (`HeldLines`). */
export const HELD_LINE_KEYS: readonly string[] = Object.keys(LINE_OUTPUT_KEYS).map(heldKey);

function heldLinesOf(paths: LinePathState): HeldLines {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(LINE_OUTPUT_KEYS)) out[heldKey(key)] = paths[field].slice();
  return out as HeldLines;
}

function linePathsOfHeld(held: HeldLines): LinePathState {
  const paths: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(LINE_OUTPUT_KEYS)) paths[field] = (held as unknown as Record<string, unknown>)[heldKey(key)];
  return paths as unknown as LinePathState;
}

/** No line figures, as an output saved before version 64 holds: it lands none. */
export function noLineOutput(): LineOutput {
  return lineOutputOf(createLinePaths());
}

/**
 * Every line's figures from the job's input (M6-08), each line in use
 * routed, with the start tick as `from`. `delay` is each node's junction
 * delay at no load, and `onMain` by way (2 × segment + direction) 1 where
 * the way drives into its junction on the main road, which costs a bus no
 * delay there (M6-25). `roads` is the job's copy, read as a network.
 */
export function routeLines(roads: LineRoads, delay: Float64Array, onMain: Uint8Array = new Uint8Array(0)): LinePathState {
  const start = roads.start[0] ?? 0;
  const rows: LinePathRow[] = [];
  const held = linePathsOfHeld(roads);
  // The road segments changed since the oldest figures a line holds, by the tick each last changed.
  let oldest = Infinity;
  for (let id = 0; id < held.from.length; id++) if ((held.from[id] ?? -1) >= 0) oldest = Math.min(oldest, held.from[id] as number);
  const changed: number[] = [];
  for (let seg = 0; seg < roads.stamp.length; seg++) if ((roads.stamp[seg] ?? 0) >= oldest) changed.push(seg);
  let graph: RoutingGraph | null = null;
  let parts: Int32Array | null = null;
  for (let id = 0; id < roads.lineFlags.length; id++) {
    if (((roads.lineFlags[id] ?? 0) & LINE_IN_USE) === 0) continue;
    const first = roads.lineFirst[id] ?? 0;
    const stops = Array.from(roads.lineStops.subarray(first, first + (roads.lineCount[id] ?? 0)));
    const placeSeg = stops.map((stop) => (copiedStop(roads, stop) ? (roads.stopSeg[stop] ?? NONE) : NONE));
    const placeAlong = stops.map((stop) => (copiedStop(roads, stop) ? (roads.stopAlong[stop] ?? 0) : 0));
    // No riders yet: the split puts them on (transit/bus-trips.ts).
    const row: LinePathRow = { id, from: start, made: roads.lineMade[id] ?? 0, stops, placeSeg, placeAlong, served: 0, loop: false, hops: [], riders: 0 };
    rows.push(row);
    if (!stops.some((s) => s !== stops[0])) continue;
    const kept = keptPath(roads, held, id, row, changed);
    if (kept !== null) {
      row.served = kept.served;
      row.loop = kept.loop;
      row.hops = hopIndices(stops.length, kept.served, kept.loop).map(([a, b], h) => {
        const path = kept.hops[h]?.path ?? [];
        return { path, time: hopTimes(roads, delay, onMain, path, stops[a] ?? NONE, stops[b] ?? NONE), riders: NO_RIDERS.slice() };
      });
      continue;
    }
    // Built once a job, and only for a city with a line that runs.
    graph ??= buildRoutingGraph(roads as unknown as RoadNetwork);
    parts ??= roadPieces(roads);
    routeLine(roads, graph, parts, delay, onMain, row);
  }
  return linePathsFrom(rows);
}

/** Routes one line's hops into `row`: round its loop where every hop routes, else out and back on the stops before the first that fails. */
function routeLine(roads: LineRoads, graph: RoutingGraph, parts: Int32Array, delay: Float64Array, onMain: Uint8Array, row: LinePathRow): void {
  const { stops } = row;
  const hop = (a: number, b: number): LinePathRow["hops"][number] | null => hopBetween(roads, graph, parts, delay, onMain, stops[a] ?? NONE, stops[b] ?? NONE);
  const out: LinePathRow["hops"] = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const found = hop(i, i + 1);
    if (found === null) break;
    out.push(found);
  }
  if (lineIsLoop(stops) && out.length === stops.length - 1) {
    row.served = stops.length;
    row.loop = true;
    row.hops = out;
    return;
  }
  // Out and back on the stops it reached: a loop that broke has its first stop once among them.
  let served = Math.min(out.length + 1, lineIsLoop(stops) ? stops.length - 1 : stops.length);
  let back: LinePathRow["hops"] = [];
  for (let j = served - 1; j >= 1; j--) {
    const found = hop(j, j - 1);
    if (found !== null) {
      back.push(found);
      continue;
    }
    // No way back from stop j: the line ends at the stop before it.
    served = j;
    back = [];
  }
  row.served = served < 2 ? 0 : served;
  row.hops = served < 2 ? [] : [...out.slice(0, served - 1), ...back];
}

/** The hop from stop `a` to stop `b`: its edges and its ride time by period. Null where no route joins them in time. */
function hopBetween(roads: LineRoads, graph: RoutingGraph, parts: Int32Array, delay: Float64Array, onMain: Uint8Array, a: number, b: number): LinePathRow["hops"][number] | null {
  if (!copiedStop(roads, a) || !copiedStop(roads, b)) return null;
  // Stops on roads no road joins have no route, and the search would cross all of the first one's piece to find that out.
  const net = roads as unknown as RoadNetwork;
  const pieceOf = (stop: number): number => parts[net.segA[roads.stopSeg[stop] ?? 0] ?? 0] ?? NONE;
  if (pieceOf(a) === NONE || pieceOf(a) !== pieceOf(b)) return null;
  const result = findRouteAlong(graph, roads.stopSeg[a] ?? NONE, (roads.stopAlong[a] ?? 0) / 8, roads.stopSeg[b] ?? NONE, (roads.stopAlong[b] ?? 0) / 8, { maxTime: bus().longestHopSeconds.value });
  if (!result.ok) return null;
  const route = result.route;
  const path = route.segments.map((seg, i) => 2 * seg + (route.forward[i] ? 0 : 1));
  return { time: hopTimes(roads, delay, onMain, path, a, b), path, riders: NO_RIDERS.slice() };
}

/**
 * A hop's ride time by period, from stop `a` to stop `b` along `path`: each
 * edge's time in the period, the first and last for the part driven, each
 * junction entered between two edges at its factor that period, none
 * where the edge drives into it on its main road, and the dwell at the
 * stop it reaches.
 */
function hopTimes(roads: LineRoads, delay: Float64Array, onMain: Uint8Array, path: readonly number[], a: number, b: number): number[] {
  const net = roads as unknown as RoadNetwork;
  const time = new Array<number>(P).fill(bus().dwellSeconds.value);
  const last = path.length - 1;
  path.forEach((edge, i) => {
    const seg = edge >> 1;
    const forward = (edge & 1) === 0;
    const length = net.segLength[seg] ?? 0;
    if (length <= 0) return;
    const share = drivenMetres(length, forward, i, last, stopAlong(roads, a, length), stopAlong(roads, b, length)) / length;
    const dir = forward ? FORWARD : BACKWARD;
    for (let p = 0; p < P; p++) time[p] = (time[p] as number) + segmentSeconds(roads, seg, p, dir) * share;
    if (i === last) return;
    // The junction at the edge's far end, which the next edge leaves.
    const node = (forward ? net.segB[seg] : net.segA[seg]) ?? NONE;
    const atNoLoad = onMain[edge] === 1 ? 0 : (delay[node] ?? 0);
    if (atNoLoad <= 0) return;
    for (let p = 0; p < P; p++) time[p] = (time[p] as number) + atNoLoad * factorAt(roads.junctionFactor, node, P, p);
  });
  return time;
}

/** Metres along its segment, of length `length`, from node A that stop `stop` stands, within the segment, as `findRouteAlong` joins it. */
function stopAlong(roads: LinesInput, stop: number, length: number): number {
  const along = (roads.stopAlong[stop] ?? 0) / 8;
  return along < 0 ? 0 : along > length ? length : along;
}

/**
 * The figures line `id` held, where it keeps its path: they were routed
 * for its `made` and list, its hops start and end on its stops' segments,
 * and no road segment changed since the job they came from on its path or
 * with an end within `modes.bus.rerouteMetres` of the box round its stops'
 * segments. A
 * broken line keeps them only while no road anywhere changed. Else null.
 */
function keptPath(roads: LineRoads, held: LinePathState, id: number, row: LinePathRow, changed: readonly number[]): LinePathRow | null {
  const from = held.from[id] ?? -1;
  if (from < 0 || held.made[id] !== row.made) return null;
  const old = readLinePath(held, id);
  if (!samePlaces(old, row)) return null;
  const since = changed.filter((seg) => (roads.stamp[seg] ?? 0) >= from);
  if (since.length === 0) return old;
  if (!old.loop && old.served < row.stops.length) return null;
  const net = roads as unknown as RoadNetwork;
  const onPath = new Set<number>();
  const pairs = hopStops(old);
  for (const [h, hop] of old.hops.entries()) {
    const [a, b] = pairs[h] ?? [NONE, NONE];
    if (hop.path.length === 0 || (hop.path[0] ?? 0) >> 1 !== roads.stopSeg[a] || (hop.path[hop.path.length - 1] ?? 0) >> 1 !== roads.stopSeg[b]) return null;
    for (const edge of hop.path) onPath.add(edge >> 1);
  }
  const reach = bus().rerouteMetres.value;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const stop of row.stops) {
    const seg = roads.stopSeg[stop] ?? 0;
    for (const node of [net.segA[seg] ?? 0, net.segB[seg] ?? 0]) {
      const x = roads.nodeX[node] ?? 0;
      const z = roads.nodeZ[node] ?? 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  const near = (node: number): boolean => {
    const x = roads.nodeX[node] ?? 0;
    const z = roads.nodeZ[node] ?? 0;
    return x >= minX - reach && x <= maxX + reach && z >= minZ - reach && z <= maxZ + reach;
  };
  for (const seg of since) if (onPath.has(seg) || near(net.segA[seg] ?? 0) || near(net.segB[seg] ?? 0)) return null;
  return old;
}

/**
 * By node: the lowest node of the piece of road network it is on, joined
 * by live road segments either way, or NONE for a node no live road
 * segment touches. Two stops on different pieces have no route between
 * them.
 */
function roadPieces(roads: LineRoads): Int32Array {
  const net = roads as unknown as RoadNetwork;
  const nodes = net.nodeFirstSeg.length;
  const parent = Int32Array.from({ length: nodes }, (_, n) => n);
  const touched = new Uint8Array(nodes);
  const find = (n: number): number => {
    let root = n;
    while ((parent[root] as number) !== root) root = parent[root] as number;
    while ((parent[n] as number) !== root) {
      const next = parent[n] as number;
      parent[n] = root;
      n = next;
    }
    return root;
  };
  for (let seg = 0; seg < roads.segFlags.length; seg++) {
    if (((roads.segFlags[seg] ?? 0) & SEG_ALIVE) === 0 || roads.segNetwork[seg] !== NETWORK_ROAD) continue;
    const a = net.segA[seg] ?? 0;
    const b = net.segB[seg] ?? 0;
    touched[a] = 1;
    touched[b] = 1;
    const ra = find(a);
    const rb = find(b);
    // The lower root wins, so a piece's label never depends on the order segments come in.
    if (ra < rb) parent[rb] = ra;
    else if (rb < ra) parent[ra] = rb;
  }
  return Int32Array.from({ length: nodes }, (_, n) => (touched[n] === 1 ? find(n) : NONE));
}

/** Whether stop `id` is in use in the job's copy. */
function copiedStop(roads: LinesInput, id: number): boolean {
  return id >= 0 && id < roads.stopFlags.length && ((roads.stopFlags[id] ?? 0) & STOP_IN_USE) !== 0;
}

/** Metres of the `i`th edge of a path of `last + 1` it drives, of a segment `length` long: from the start, `from` metres from node A, on the first; to the end, `to` metres from node A, on the last; all of any between. */
function drivenMetres(length: number, forward: boolean, i: number, last: number, from: number, to: number): number {
  if (last === 0) return forward ? to - from : from - to;
  if (i === 0) return forward ? length - from : from;
  if (i === last) return forward ? to : length - to;
  return length;
}

/**
 * Seconds to drive segment `seg` in direction `dir` in period `period`, as
 * the job read it: its time in state with the delay spilled back onto it,
 * where it holds its figures, else its free-flow time (`routedFigures` in
 * assign.ts). Free-flow time where that direction has a bus lane.
 */
export function segmentSeconds(roads: LineRoads, seg: number, period: number, dir: number): number {
  const net = roads as unknown as RoadNetwork;
  const type = roadTypeOf(net, roads.segType[seg] ?? 0);
  if (type !== undefined && (dir === FORWARD ? type.busLaneForward : type.busLaneBackward)) return freeFlowTime(net, seg, true);
  const from = roads.heldFrom[0] ?? -1;
  const road = ((roads.segFlags[seg] ?? 0) & SEG_ALIVE) !== 0 && roads.segNetwork[seg] === NETWORK_ROAD;
  const holds = road && from >= 0 && (seg + 1) * TRAFFIC_FIGURES <= roads.heldTime.length && (seg < roads.stamp.length ? (roads.stamp[seg] ?? 0) : 0) < from;
  if (!holds) return freeFlowTime(net, seg, true);
  const i = trafficIndex(seg, period, dir);
  const spill = i < roads.heldSpill.length ? (roads.heldSpill[i] as number) : 0;
  return (roads.heldTime[i] ?? 0) + spill / SPILL_STEPS;
}

// ---- The landing ----

/**
 * The figures state holds once `routed`, a job's, lands (M6-08): for each
 * line in use now, the job's where its `made` and list of stops are what
 * the job copied, else what it held before where that was routed for it,
 * else none. A deleted line's go. A line that keeps what it held keeps no
 * riders (M6-09): the riders are the job's, on the lines as it copied them,
 * and that line has changed since. So the riders on the hops add up to the
 * job's bus trips (`SimState.busTrips`) only while no line changed in
 * between; those of a line changed or deleted since are left out.
 */
export function landedLinePaths(lines: LineState, stops: StopState, old: LinePathState, routed: LinePathState): LinePathState {
  // Which table each line in use takes its figures from, then one copy of
  // their runs into a packed table, as `linePathsFrom` would pack their rows.
  // Straight from the arrays: rows of every line's paths, built and packed
  // again on the step that lands the job's last part, were a quarter of it
  // on the city of 200,000 (#1014).
  const source = new Uint8Array(lines.flags.length);
  let length = 0;
  let stopTotal = 0;
  let hopTotal = 0;
  let pathTotal = 0;
  for (let id = 0; id < lines.flags.length; id++) {
    if (!isLine(lines, id)) continue;
    const made = lines.made[id] ?? 0;
    let from: LinePathState | null = null;
    if ((routed.from[id] ?? -1) >= 0 && routed.made[id] === made && routedWhereStopsStand(lines, stops, routed, id)) {
      source[id] = FROM_ROUTED;
      from = routed;
    } else if ((old.from[id] ?? -1) >= 0 && old.made[id] === made) {
      source[id] = FROM_OLD;
      from = old;
    }
    if (from === null) continue;
    length = id + 1;
    stopTotal += from.stopCount[id] ?? 0;
    const hopFirst = from.hopFirst[id] ?? 0;
    const hops = from.hopCount[id] ?? 0;
    hopTotal += hops;
    for (let h = hopFirst; h < hopFirst + hops; h++) pathTotal += from.pathCount[h] ?? 0;
  }
  const out: LinePathState = {
    from: new Float64Array(length).fill(-1),
    made: new Float64Array(length),
    stopFirst: new Int32Array(length),
    stopCount: new Uint8Array(length),
    stops: new Int32Array(stopTotal),
    placeSeg: new Int32Array(stopTotal),
    placeAlong: new Int32Array(stopTotal),
    served: new Uint8Array(length),
    loop: new Uint8Array(length),
    hopFirst: new Int32Array(length),
    hopCount: new Uint8Array(length),
    hopTime: new Float64Array(hopTotal * P),
    pathFirst: new Int32Array(hopTotal),
    pathCount: new Int32Array(hopTotal),
    path: new Int32Array(pathTotal),
    hopRiders: new Float64Array(hopTotal * P),
    riders: new Float64Array(length),
  };
  let stopAt = 0;
  let hopAt = 0;
  let pathAt = 0;
  for (let id = 0; id < length; id++) {
    out.stopFirst[id] = stopAt;
    out.hopFirst[id] = hopAt;
    const kind = source[id] ?? 0;
    if (kind === 0) continue;
    const from = kind === FROM_ROUTED ? routed : old;
    out.from[id] = from.from[id] ?? -1;
    out.made[id] = from.made[id] ?? 0;
    const stopFirst = from.stopFirst[id] ?? 0;
    const count = from.stopCount[id] ?? 0;
    out.stopCount[id] = count;
    out.stops.set(from.stops.subarray(stopFirst, stopFirst + count), stopAt);
    out.placeSeg.set(from.placeSeg.subarray(stopFirst, stopFirst + count), stopAt);
    out.placeAlong.set(from.placeAlong.subarray(stopFirst, stopFirst + count), stopAt);
    stopAt += count;
    out.served[id] = from.served[id] ?? 0;
    out.loop[id] = (from.loop[id] ?? 0) === 1 ? 1 : 0;
    // A line that keeps what it held keeps no riders: they were counted on the lines as the job copied them.
    if (kind === FROM_ROUTED) out.riders[id] = from.riders[id] ?? 0;
    const hopFirst = from.hopFirst[id] ?? 0;
    const hops = from.hopCount[id] ?? 0;
    out.hopCount[id] = hops;
    for (let h = hopFirst; h < hopFirst + hops; h++) {
      out.hopTime.set(from.hopTime.subarray(h * P, h * P + P), hopAt * P);
      if (kind === FROM_ROUTED) out.hopRiders.set(from.hopRiders.subarray(h * P, h * P + P), hopAt * P);
      const at = from.pathFirst[h] ?? 0;
      const edges = from.pathCount[h] ?? 0;
      out.pathFirst[hopAt] = pathAt;
      out.pathCount[hopAt] = edges;
      out.path.set(from.path.subarray(at, at + edges), pathAt);
      pathAt += edges;
      hopAt++;
    }
  }
  return out;
}

/** Whether two rows name the same stops, each standing where it stood. */
function samePlaces(p: Pick<LinePathRow, "stops" | "placeSeg" | "placeAlong">, q: Pick<LinePathRow, "stops" | "placeSeg" | "placeAlong">): boolean {
  return p.stops.length === q.stops.length && p.stops.every((s, i) => s === q.stops[i] && p.placeSeg[i] === q.placeSeg[i] && p.placeAlong[i] === q.placeAlong[i]);
}

/** Where `landedLinePaths` takes a line's figures from. */
const FROM_ROUTED = 1;
const FROM_OLD = 2;

/** Whether line `id` of `paths` was routed for the stops the line lists now, each standing where it stands now. */
function routedWhereStopsStand(lines: LineState, stops: StopState, paths: LinePathState, id: number): boolean {
  const first = lines.first[id] ?? 0;
  const count = lines.count[id] ?? 0;
  if ((paths.stopCount[id] ?? 0) !== count) return false;
  const at = paths.stopFirst[id] ?? 0;
  for (let i = 0; i < count; i++) {
    const s = lines.stops[first + i] ?? 0;
    const stands = isStop(stops, s);
    if (paths.stops[at + i] !== s) return false;
    if (paths.placeSeg[at + i] !== (stands ? (stops.seg[s] ?? NONE) : NONE)) return false;
    if (paths.placeAlong[at + i] !== (stands ? (stops.along[s] ?? 0) : 0)) return false;
  }
  return true;
}

// ---- Checking ----

/**
 * Why `value` is not a city's line figures, or null: typed arrays of the
 * right kinds, the per-line ones of one length up to `lines.max`, runs
 * packed in id order, each line's hops as many as its list, served stops
 * and loop give, and every figure in range.
 */
export function checkLinePaths(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return "they are not an object";
  const v = value as Record<string, unknown>;
  const kinds: [keyof LinePathState, new (n: number) => unknown][] = [
    ["from", Float64Array],
    ["made", Float64Array],
    ["stopFirst", Int32Array],
    ["stopCount", Uint8Array],
    ["stops", Int32Array],
    ["placeSeg", Int32Array],
    ["placeAlong", Int32Array],
    ["served", Uint8Array],
    ["loop", Uint8Array],
    ["hopFirst", Int32Array],
    ["hopCount", Uint8Array],
    ["hopTime", Float64Array],
    ["pathFirst", Int32Array],
    ["pathCount", Int32Array],
    ["path", Int32Array],
    ["hopRiders", Float64Array],
    ["riders", Float64Array],
  ];
  if (Object.keys(v).length !== kinds.length) return "they do not have the arrays of a line's figures";
  for (const [key, kind] of kinds) if (!(v[key] instanceof kind)) return `their ${key} is not the right kind of typed array`;
  const p = value as LinePathState;
  const n = p.from.length;
  if (n > LINES_BALANCE.max) return `they hold ${n} ids, more than ${LINES_BALANCE.max}`;
  for (const key of ["made", "stopFirst", "stopCount", "served", "loop", "hopFirst", "hopCount", "riders"] as const) if (p[key].length !== n) return "their arrays by line differ in length";
  const hops = p.pathFirst.length;
  if (p.pathCount.length !== hops || p.hopTime.length !== hops * P || p.hopRiders.length !== hops * P) return "their arrays by hop differ in length";
  for (const array of [p.hopRiders, p.riders]) {
    for (let i = 0; i < array.length; i++) {
      const r = array[i] as number;
      if (!(Number.isSafeInteger(r) && r >= 0)) return "their riders are not whole thousandths of a person, at least 0";
    }
  }
  if (p.placeSeg.length !== p.stops.length || p.placeAlong.length !== p.stops.length) return "their stops' places are not one a stop";
  let stopAt = 0;
  let hopAt = 0;
  let pathAt = 0;
  for (let id = 0; id < n; id++) {
    if (p.stopFirst[id] !== stopAt || p.hopFirst[id] !== hopAt) return `line ${id}'s runs are not packed`;
    const from = p.from[id] as number;
    const count = p.stopCount[id] as number;
    const served = p.served[id] as number;
    const loop = p.loop[id] as number;
    const hopCount = p.hopCount[id] as number;
    if (from === -1) {
      if (count !== 0 || served !== 0 || loop !== 0 || hopCount !== 0 || p.made[id] !== 0 || p.riders[id] !== 0) return `line ${id} holds no figures but has some`;
      if (id === n - 1) return "they end with a line that holds none";
      continue;
    }
    if (!Number.isSafeInteger(from) || from < 0) return `line ${id}'s figures have no start tick`;
    if (!Number.isSafeInteger(p.made[id]) || (p.made[id] as number) < 0) return `line ${id}'s figures have no entry its line was made by`;
    if (count > LINES_BALANCE.maxStops || served > count || loop > 1 || (loop === 1 && served !== count)) return `line ${id} serves ${served} of ${count} stops`;
    if (hopCount !== hopsOf(count, served, loop === 1)) return `line ${id} has ${hopCount} hops`;
    for (let i = stopAt; i < stopAt + count; i++) if ((p.stops[i] as number) < 0 || (p.placeSeg[i] as number) < NONE || (p.placeAlong[i] as number) < 0) return `line ${id} has a malformed stop`;
    stopAt += count;
    for (let h = hopAt; h < hopAt + hopCount; h++) {
      if (p.pathFirst[h] !== pathAt) return `line ${id}'s paths are not packed`;
      const edges = p.pathCount[h] as number;
      if (edges < 1) return `a hop of line ${id} has no path`;
      pathAt += edges;
      for (let k = h * P; k < h * P + P; k++) {
        const t = p.hopTime[k] as number;
        if (!(t >= 0 && t < Infinity)) return `a hop of line ${id} has a ride time that is not a finite number of at least 0`;
      }
    }
    hopAt += hopCount;
  }
  if (stopAt !== p.stops.length || hopAt !== hops || pathAt !== p.path.length) return "their runs go past the last line";
  for (let i = 0; i < p.path.length; i++) if (!((p.path[i] as number) >= 0)) return "a path has a malformed edge";
  return null;
}

/** Why a job output's line figures are malformed, or null. Empty, as an output saved before version 64 holds, lands none. */
export function checkLineOutput(output: Record<string, unknown>): string | null {
  const paths: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(LINE_OUTPUT_KEYS)) paths[field] = output[key];
  return checkLinePaths(paths);
}
