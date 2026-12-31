// The way a bus line runs, as the page draws it (M6-06): from each stop to
// the next, then back again for an out and back line. A line the assignment
// job has routed runs the path the job landed in state (`landed`, M6-08),
// which is the one its buses drive. The line tool's draft, and a line made
// or changed since the last landing, get the client's own guess: the
// quickest road route by the sim's own pathfinder on the mirror's copy.
// Nothing here writes sim state.

import { findRouteBetween, hopStops, isStop, lineBroken, linePathOf, lineWait, routingGraphOf, type LinePathState, type PointRoute, type RoadNetwork, type SimState, type StopState } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { segPath, type RoadNet, type SegPath } from "../render/road-geometry";

/** Where a stop stands: its segment and its point on it. */
export interface LinePoint {
  seg: number;
  x: number;
  z: number;
}

/** One hop of a line, from a stop to the next, or null where no road leads there. */
export type Hop = PointRoute | null;

/** Where on its segment a hop starts or ends: at curve parameter `t`, as a route has it, or `along` metres from node A, as a stop has it. */
type HopEnd = { t: number } | { along: number };

/** The roads a hop drives, in order, and where on the first and the last it starts and ends. */
export interface DrivenHop {
  segments: readonly number[];
  forward: readonly boolean[];
  /** Metres. */
  distance: number;
  start: HopEnd;
  end: HopEnd;
}

/** A line's path as the last landing left it (M6-08). */
export interface LandedLine {
  /** The start tick of the job that found it: another landing has another. */
  from: number;
  /** Whether a hop had no route, so its buses turn back before its last stop, or it does not close its loop. */
  broken: boolean;
  /** How many of its stops it serves, from the first: fewer than 2 when it drives nowhere. */
  served: number;
  /** Every hop its buses drive, as `LineRoutes.drive` orders them. */
  hops: DrivenHop[];
}

/** What `landed` reads of the copy. */
export type LandedState = ReadonlyDeep<Pick<SimState, "lines" | "linePaths" | "stops">>;

/** How long a line is: metres from its first stop to its last, or once round a loop, and the first two stops, counted from 1, with no road from the one to the other, or null. */
export interface LineLength {
  metres: number;
  broken: readonly [number, number] | null;
}

/** Where stop `id` stands, or null for an id that holds none. */
export function stopPoint(stops: ReadonlyDeep<StopState>, id: number): LinePoint | null {
  if (!isStop(stops as StopState, id)) return null;
  return { seg: stops.seg[id] ?? -1, x: stops.x[id] ?? 0, z: stops.z[id] ?? 0 };
}

/** A line's list of stops without a loop's closing one, and whether it is a loop. */
export function openStops(stops: readonly number[]): { stops: number[]; loop: boolean } {
  const loop = stops.length > 1 && stops[0] === stops[stops.length - 1];
  return { stops: loop ? stops.slice(0, -1) : [...stops], loop };
}

/** The list the sim takes: a loop's first stop again as its last. */
export function closedStops(stops: readonly number[], loop: boolean): number[] {
  return loop && stops.length > 0 ? [...stops, stops[0] as number] : [...stops];
}

/** Hops kept from one road change to the next: more than 64 lines of 32 stops have, out and back. */
const HOPS_KEPT = 8192;

const hopKey = (a: LinePoint, b: LinePoint): string => `${a.seg},${a.x},${a.z}>${b.seg},${b.x},${b.z}`;

/** Each of `points` with the next, and the last with the first for a loop. */
function hopEnds(points: readonly LinePoint[], loop: boolean): [LinePoint, LinePoint][] {
  const ends = loop && points.length > 1 ? [...points.slice(1), points[0] as LinePoint] : points.slice(1);
  return ends.map((to, i) => [points[i] as LinePoint, to]);
}

/** Finds hops on the copy's roads and keeps them until the roads change. */
export class LineRoutes {
  private readonly net: () => RoadNet | null;
  private readonly roads: () => number;
  private kept = new Map<string, Hop>();
  private keptFor = -1;
  /** By line: the last answer of `landed`, and what it was read from. */
  private readonly read = new Map<number, { paths: unknown; key: string; line: LandedLine | null }>();

  /** `roads` is a number that changes whenever the copy's roads do. */
  constructor(net: () => RoadNet | null, roads: () => number) {
    this.net = net;
    this.roads = roads;
  }

  /** A number that changes whenever the routes may have. */
  version(): number {
    return this.roads();
  }

  /** Whether every hop `measure(points, loop)` asks for is found already, so it costs nothing. */
  ready(points: readonly LinePoint[], loop: boolean): boolean {
    if (this.roads() !== this.keptFor) return false;
    const known = ([a, b]: [LinePoint, LinePoint]) => this.kept.has(hopKey(a, b));
    return hopEnds(points, loop).every(known) && (loop || hopEnds([...points].reverse(), false).every(known));
  }

  /** The length of the line through `points`, and its first hop with no road, out before back. */
  measure(points: readonly LinePoint[], loop: boolean): LineLength {
    const hops = this.drive(points, loop);
    const n = points.length;
    const out = loop ? hops : hops.slice(0, n - 1);
    const i = hops.indexOf(null);
    const broken: LineLength["broken"] = i < 0 ? null : i < out.length ? [i + 1, i + 1 === n ? 1 : i + 2] : [2 * n - 1 - i, 2 * n - 2 - i];
    return { metres: out.reduce((m, h) => m + (h?.distance ?? 0), 0), broken };
  }

  /** The quickest way by road from `a` to `b`, or null where there is none. */
  hop(a: LinePoint, b: LinePoint): Hop {
    const net = this.net();
    if (!net) return null;
    const roads = this.roads();
    if (roads !== this.keptFor || this.kept.size > HOPS_KEPT) {
      this.kept.clear();
      this.keptFor = roads;
    }
    const key = hopKey(a, b);
    let hop = this.kept.get(key);
    if (hop === undefined) {
      const found = findRouteBetween(routingGraphOf(net as unknown as RoadNetwork), a.x, a.z, b.x, b.z, { fromSegment: a.seg, toSegment: b.seg });
      hop = found.ok ? found.route : null;
      this.kept.set(key, hop);
    }
    return hop;
  }

  /** The hops from each of `points` to the next, and back to the first for a loop. */
  out(points: readonly LinePoint[], loop: boolean): Hop[] {
    return hopEnds(points, loop).map(([a, b]) => this.hop(a, b));
  }

  /**
   * The path line `id` holds from the last landing, or null where it has
   * none that fits the copy as it is now: none has landed, the line's stops
   * have changed since, or a road on it has gone or been turned round. Such
   * a line is routed again by the next job.
   */
  landed(state: LandedState, id: number): LandedLine | null {
    const net = this.net();
    if (!net) return null;
    const lines = state.lines;
    const first = lines.first[id] ?? 0;
    const list = Array.from(lines.stops.slice(first, first + (lines.count[id] ?? 0)));
    const key = `${this.roads()}|${lines.made[id]}|${list.map((s) => `${s},${state.stops.seg[s]},${state.stops.along[s]}`).join(";")}`;
    const last = this.read.get(id);
    if (last && last.paths === state.linePaths && last.key === key) return last.line;
    const line = landedLine(net, state as Pick<SimState, "lines" | "linePaths" | "stops">, id, list);
    this.read.set(id, { paths: state.linePaths as LinePathState, key, line });
    return line;
  }

  /** Every hop the buses drive: out, and for a line that is not a loop back again, which one-way streets can take another way. */
  drive(points: readonly LinePoint[], loop: boolean): Hop[] {
    const out = this.out(points, loop);
    return loop ? out : [...out, ...this.out([...points].reverse(), false)];
  }
}

/** Line `id`'s wait between buses in whole seconds, as the sim has it (M6-08), or null while none has landed or where the line is broken. */
export function landedWait(state: LandedState, id: number): number | null {
  const figures = state as unknown as Pick<SimState, "lines" | "linePaths">;
  return lineBroken(figures, id) ? null : lineWait(figures, id);
}

/** `LineRoutes.landed`, read afresh for the line whose list is `list`. */
function landedLine(net: RoadNet, state: Pick<SimState, "lines" | "linePaths" | "stops">, id: number, list: readonly number[]): LandedLine | null {
  const { stops } = state;
  const row = linePathOf(state, id);
  if (row === null || row.stops.length !== list.length) return null;
  if (!list.every((s, i) => s === row.stops[i] && isStop(stops, s) && stops.seg[s] === row.placeSeg[i] && stops.along[s] === row.placeAlong[i])) return null;
  const { edgeTime } = routingGraphOf(net as unknown as RoadNetwork);
  const pairs = hopStops(row);
  const hops: DrivenHop[] = [];
  for (const [h, { path }] of row.hops.entries()) {
    const [a, b] = pairs[h] ?? [-1, -1];
    const last = path.length - 1;
    if (last < 0 || (path[0] as number) >> 1 !== stops.seg[a] || (path[last] as number) >> 1 !== stops.seg[b]) return null;
    // A segment's id is used again once it goes, so the path must still join up, each way open.
    const nodeAt = (edge: number, far: boolean) => (((edge & 1) === 0) === far ? net.segB : net.segA)[edge >> 1];
    if (!path.every((edge, i) => Number.isFinite(edgeTime[edge]) && (i === 0 || nodeAt(path[i - 1] as number, true) === nodeAt(edge, false)))) return null;
    const start = (stops.along[a] ?? 0) / 8;
    const end = (stops.along[b] ?? 0) / 8;
    const segments = path.map((edge) => edge >> 1);
    const forward = path.map((edge) => (edge & 1) === 0);
    const distance = segments.reduce((metres, seg, i) => {
      const length = net.segLength[seg] ?? 0;
      const enter = i === 0 ? start : forward[i] ? 0 : length;
      const leave = i === last ? end : forward[i] ? length : 0;
      return metres + Math.abs(leave - enter);
    }, 0);
    hops.push({ segments, forward, distance, start: { along: start }, end: { along: end } });
  }
  return { from: row.from, broken: lineBroken(state, id), served: row.served, hops };
}

/** The points of line `stops`, a list as the sim holds it, with a loop's closing stop left off. Stops that are gone are skipped. */
export function linePoints(state: ReadonlyDeep<Pick<SimState, "stops">>, stops: readonly number[]): { points: LinePoint[]; loop: boolean } {
  const { stops: open, loop } = openStops(stops);
  const points = open.flatMap((id) => stopPoint(state.stops, id) ?? []);
  return { points, loop: loop && points.length > 1 };
}

/**
 * The centre line of `route` as x, y, z triples in the order driven, from
 * the point it leaves to the point it reaches, on the height `heightOf`
 * gives each segment. As `routeCentreLine` for a route between nodes.
 */
export function hopCentreLine(net: RoadNet, route: DrivenHop, heightOf: (path: SegPath) => (s: number) => number, step: number): Float64Array {
  const out: number[] = [];
  const last = route.segments.length - 1;
  const metres = (f: SegPath, end: HopEnd): number => ("t" in end ? f.distanceAt(end.t) : Math.min(end.along, f.length));
  route.segments.forEach((seg, i) => {
    const f = segPath(net, seg);
    const forward = route.forward[i] ?? true;
    const enter = i === 0 ? metres(f, route.start) : forward ? 0 : f.length;
    const leave = i === last ? metres(f, route.end) : forward ? f.length : 0;
    const height = heightOf(f);
    const at = f.stations(Math.min(enter, leave), Math.max(enter, leave), step);
    if (!forward) at.reverse();
    for (const s of at) {
      const p = f.point(s);
      const n = out.length;
      if (n >= 3 && Math.abs((out[n - 3] ?? 0) - p.x) < 1e-6 && Math.abs((out[n - 1] ?? 0) - p.z) < 1e-6) continue;
      out.push(p.x, height(s), p.z);
    }
  });
  return Float64Array.from(out);
}
