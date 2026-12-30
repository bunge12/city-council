// The way a bus line runs, as the page draws it (M6-06): the quickest road
// route from each stop to the next, by the sim's own pathfinder on the
// mirror's copy, then back again for an out and back line. It is the
// client's guess for the line tool's draft and the line selected in the
// panel: M6-08 finds the path in the job and lands it in state, and it is
// drawn from there from then on. Nothing here writes sim state.

import { findRouteBetween, isStop, routingGraphOf, type PointRoute, type RoadNetwork, type SimState, type StopState } from "@city-council/sim";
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

  /** Every hop the buses drive: out, and for a line that is not a loop back again, which one-way streets can take another way. */
  drive(points: readonly LinePoint[], loop: boolean): Hop[] {
    const out = this.out(points, loop);
    return loop ? out : [...out, ...this.out([...points].reverse(), false)];
  }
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
export function hopCentreLine(net: RoadNet, route: PointRoute, heightOf: (path: SegPath) => (s: number) => number, step: number): Float64Array {
  const out: number[] = [];
  const last = route.segments.length - 1;
  route.segments.forEach((seg, i) => {
    const f = segPath(net, seg);
    const forward = route.forward[i] ?? true;
    const enter = i === 0 ? f.distanceAt(route.start.t) : forward ? 0 : f.length;
    const leave = i === last ? f.distanceAt(route.end.t) : forward ? f.length : 0;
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
