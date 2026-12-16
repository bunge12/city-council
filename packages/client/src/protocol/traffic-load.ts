// What the roads carry, read from the mirror's copy of the traffic for the
// traffic overlay (issue #482): each road segment's volume and capacity in
// one period and one direction (#568), and every segment's colour on the
// overlay's scale, two texels a segment id, one a direction, four floats
// each, for the road shaders (road-meshes.ts). The sim's assignment wrote
// the figures; nothing here changes them.

import { BACKWARD, FORWARD, TRAFFIC_DIRECTIONS, isRoadSegment, roadTypeOf, nearestOnQuad, segmentQuad, trafficCapacity, trafficHolds, trafficVolume, type SimState } from "@city-council/sim";
import type { TrafficStep } from "../render/config";
import { trafficRatio, trafficRgb, trafficStep } from "../render/traffic-colours";

/** What a road segment carries in one period and direction, as the readouts give it. Null where the sim has no figures for it yet. */
export interface SegmentLoad {
  /** The direction: `FORWARD`, from the segment's node A to its node B, or `BACKWARD`. */
  dir: number;
  volume: number;
  capacity: number;
  ratio: number;
  step: TrafficStep;
}

/** Whether segment `seg` of `state` is a one-way road, which is driven only from A to B. */
export function isOneWay(state: Readonly<SimState>, seg: number): boolean {
  return roadTypeOf(state.roads, state.roads.segType[seg] ?? 0)?.oneWay ?? false;
}

/** Segment `seg`'s load in `period` in direction `dir`, or null when it is not a road, has no figures yet (no assignment landed, or changed since), or is not driven that way. */
export function segmentLoad(state: Readonly<SimState>, seg: number, period: number, dir: number): SegmentLoad | null {
  if (!isRoadSegment(state.roads, seg) || !trafficHolds(state.traffic, seg)) return null;
  if (dir === BACKWARD && isOneWay(state, seg)) return null;
  const volume = trafficVolume(state, seg, period, dir);
  const capacity = trafficCapacity(state.roads, seg, period, dir);
  const ratio = trafficRatio(volume, capacity);
  return { dir, volume, capacity, ratio, step: trafficStep(ratio) };
}

/** One way a road is driven, as the readouts list it (#568): its direction, a name for it, and its cars, null with no figures, and capacity in the period. */
export interface TrafficWay {
  dir: number;
  /** "northbound", "eastbound", "southbound" or "westbound", by the way from one end to the other; "one way" is not said, the road type says it. */
  bound: string;
  volume: number | null;
  capacity: number;
}

/** The compass way, as a road sign gives it, of a road running (dx, dz): north is toward z 0, the map's top edge. */
export function boundOf(dx: number, dz: number): string {
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? "eastbound" : "westbound";
  return dz < 0 ? "northbound" : "southbound";
}

/** Each way segment `seg` is driven in `period`, A to B first: two for a two-way road, one for a one-way. Empty for no road. */
export function segmentWays(state: Readonly<SimState>, seg: number, period: number): TrafficWay[] {
  if (!isRoadSegment(state.roads, seg)) return [];
  const net = state.roads;
  const a = net.segA[seg] ?? 0;
  const b = net.segB[seg] ?? 0;
  const dx = (net.nodeX[b] ?? 0) - (net.nodeX[a] ?? 0);
  const dz = (net.nodeZ[b] ?? 0) - (net.nodeZ[a] ?? 0);
  const out: TrafficWay[] = [];
  for (let dir = 0; dir < (isOneWay(state, seg) ? 1 : TRAFFIC_DIRECTIONS); dir++) {
    const load = segmentLoad(state, seg, period, dir);
    out.push({ dir, bound: dir === FORWARD ? boundOf(dx, dz) : boundOf(-dx, -dz), volume: load ? load.volume : null, capacity: trafficCapacity(net, seg, period, dir) });
  }
  return out;
}

/**
 * The direction a car at (x, z) heading `heading` radians (atan2 of z over
 * x, as the cars keep it) drives segment `seg`: `FORWARD` when its heading
 * runs with the segment's A-to-B tangent at the point nearest the car. The
 * tangent there, not the chord from A to B, so a car on a hairpin reads the
 * way it drives.
 */
export function headingDirection(state: Readonly<SimState>, seg: number, heading: number, x: number, z: number): number {
  const q = segmentQuad(state.roads, seg);
  const { t } = nearestOnQuad(q, x, z);
  // The quadratic's derivative at t, halved: (1 - t)(C - A) + t(B - C).
  const tx = (1 - t) * (q.cx - q.ax) + t * (q.bx - q.cx);
  const tz = (1 - t) * (q.cz - q.az) + t * (q.bz - q.cz);
  return Math.cos(heading) * tx + Math.sin(heading) * tz >= 0 ? FORWARD : BACKWARD;
}

/**
 * Every segment id's colours in `period`, two texels apiece, the
 * direction from A to B first, four floats each: linear RGB and 1, or all 0
 * where the road's own colour shows, for a direction with no figures, no
 * cars in the period, or no road at all. A one-way's one direction colours
 * both its texels, so the whole road shows it. Written into `out` when it is
 * large enough, and a new array otherwise. Returns the array and the
 * segments written.
 */
export function trafficColours(state: Readonly<SimState>, period: number, out?: Float32Array): { colours: Float32Array; segments: number } {
  const segments = state.roads.segFlags.length;
  const size = segments * TRAFFIC_DIRECTIONS * 4;
  const colours = out && out.length >= size ? out : new Float32Array(size);
  colours.fill(0, 0, size);
  for (let seg = 0; seg < segments; seg++) {
    const oneWay = isRoadSegment(state.roads, seg) && isOneWay(state, seg);
    for (let dir = 0; dir < TRAFFIC_DIRECTIONS; dir++) {
      const load = segmentLoad(state, seg, period, oneWay ? FORWARD : dir);
      // A road no car uses keeps its own colour too, so a town with no trips yet is not painted green when its first routing lands.
      if (!load || load.volume <= 0) continue;
      const rgb = trafficRgb(load.ratio);
      colours.set([rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0, 1], (seg * TRAFFIC_DIRECTIONS + dir) * 4);
    }
  }
  return { colours, segments };
}
