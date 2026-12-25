// What the roads carry, read from the mirror's copy of the traffic for the
// traffic overlay (issue #482): each road segment's volume and capacity in
// one period and one direction (#568), and every segment's colour on the
// overlay's scale, two texels a segment id, one a direction, four floats
// each, for the road shaders (road-meshes.ts). The sim's assignment wrote
// the figures; nothing here changes them.

import { BACKWARD, FORWARD, SPILL_STEPS, TRAFFIC_DIRECTIONS, TRAFFIC_FIGURES, isRoadSegment, loadOf, trafficIndex, roadTypeOf, nearestOnQuad, segmentQuad, trafficCapacity, trafficFreight, trafficHolds, trafficSpill, trafficVolume, type SimState } from "@city-council/sim";
import { TRAFFIC_SCALE, type TrafficStep } from "../render/config";
import { trafficRatio, trafficRgb, trafficStep } from "../render/traffic-colours";
import type { TrafficAverage } from "./traffic-average";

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
  /** Cars' worth today, a truck as `CARS_PER_TRUCK` cars (M5.7-08): the figures the city holds for the period. */
  volume: number | null;
  /** Trucks today among `volume`, each once, null with no figures. */
  trucks: number | null;
  capacity: number;
  /** The average cars' worth over the last `days` game days the page has seen (M5.7-02), null with no figures. */
  average: number | null;
  days: number;
  /** The step the overlay shows this way in, by the average and its margin, null with no figures. */
  step: TrafficStep | null;
  /** Game seconds the jams ahead add to driving it today (M5.7-12), null with no figures. */
  spill: number | null;
}

/** The compass way, as a road sign gives it, of a road running (dx, dz): north is toward z 0, the map's top edge. */
export function boundOf(dx: number, dz: number): string {
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? "eastbound" : "westbound";
  return dz < 0 ? "northbound" : "southbound";
}

/**
 * Each way segment `seg` is driven in `period`, A to B first: two for a
 * two-way road, one for a one-way. Empty for no road. With `average`, each
 * way's average and the step it is shown in come from it; without, they are
 * today's figures.
 */
export function segmentWays(state: Readonly<SimState>, seg: number, period: number, average?: TrafficAverage): TrafficWay[] {
  if (!isRoadSegment(state.roads, seg)) return [];
  const net = state.roads;
  const a = net.segA[seg] ?? 0;
  const b = net.segB[seg] ?? 0;
  const dx = (net.nodeX[b] ?? 0) - (net.nodeX[a] ?? 0);
  const dz = (net.nodeZ[b] ?? 0) - (net.nodeZ[a] ?? 0);
  const out: TrafficWay[] = [];
  for (let dir = 0; dir < (isOneWay(state, seg) ? 1 : TRAFFIC_DIRECTIONS); dir++) {
    const load = segmentLoad(state, seg, period, dir);
    const bound = dir === FORWARD ? boundOf(dx, dz) : boundOf(-dx, -dz);
    const capacity = trafficCapacity(net, seg, period, dir);
    if (!load) {
      out.push({ dir, bound, volume: null, trucks: null, capacity, average: null, days: 0, step: null, spill: null });
      continue;
    }
    const mean = average ? average.volume(seg, period, dir) : load.volume;
    const days = average ? average.daysKept(seg, period) : 1;
    // Before the page has kept a day of it, the step of today's figure.
    const step = (average ? average.step(seg, period, dir) : null) ?? load.step;
    out.push({ dir, bound, volume: load.volume, trucks: trafficFreight(state, seg, period, dir), capacity, average: mean ?? load.volume, days: mean === null ? 1 : days, step, spill: trafficSpill(state, seg, period, dir) });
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
 * direction from A to B first, four floats each: linear RGB and 1, or 2
 * where the jams ahead slow it by `TRAFFIC_SCALE.spill.least` seconds or
 * more today (M5.7-12), which the road shaders draw striped, or all 0
 * where the road's own colour shows, for a direction with no figures, no
 * cars in the period, or no road at all. A one-way's one direction colours
 * both its texels, so the whole road shows it. With `average`, each
 * direction is coloured by the step the average shows it in (M5.7-02), and
 * by today's figures where it has kept no day; without, by today's figures.
 * Written into `out` when it is large enough, and a new array otherwise.
 * Returns the array and the segments written.
 */
export function trafficColours(state: Readonly<SimState>, period: number, out?: Float32Array, average?: TrafficAverage): { colours: Float32Array; segments: number } {
  const net = state.roads;
  const segments = net.segFlags.length;
  const size = segments * TRAFFIC_DIRECTIONS * 4;
  const colours = out && out.length >= size ? out : new Float32Array(size);
  colours.fill(0, 0, size);
  const traffic = state.traffic;
  const { volume, spill, stamp: stamps, from } = traffic;
  if (from < 0) return { colours, segments };
  const spilled = spill.length;
  const least = TRAFFIC_SCALE.spill.least * SPILL_STEPS;
  // `trafficHolds`, read once a segment.
  const covered = Math.floor(volume.length / TRAFFIC_FIGURES);
  const stepRgb = TRAFFIC_SCALE.steps.map((s) => trafficRgb(s.from));
  for (let seg = 0; seg < segments && seg < covered; seg++) {
    if ((seg < stamps.length ? (stamps[seg] ?? 0) : 0) >= from || !isRoadSegment(net, seg)) continue;
    const oneWay = isOneWay(state, seg);
    for (let dir = 0; dir < TRAFFIC_DIRECTIONS; dir++) {
      const way = oneWay ? FORWARD : dir;
      const mean = average ? average.volume(seg, period, way) : null;
      const cars = mean ?? (volume[trafficIndex(seg, period, way)] ?? 0);
      // A road no car uses keeps its own colour too, so a town with no trips yet is not painted green when its first routing lands.
      if (cars <= 0) continue;
      const shown = mean === null ? -1 : (average?.stepIndex(seg, period, way) ?? -1);
      const rgb = (shown >= 0 ? stepRgb[shown] : undefined) ?? trafficRgb(loadOf(net, seg, period, way, cars));
      const at = (seg * TRAFFIC_DIRECTIONS + dir) * 4;
      colours[at] = rgb[0] ?? 0;
      colours[at + 1] = rgb[1] ?? 0;
      colours[at + 2] = rgb[2] ?? 0;
      const i = trafficIndex(seg, period, way);
      colours[at + 3] = i < spilled && (spill[i] ?? 0) >= least ? 2 : 1;
    }
  }
  return { colours, segments };
}
