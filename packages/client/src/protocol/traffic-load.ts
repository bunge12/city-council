// What the roads carry, read from the mirror's copy of the traffic for the
// traffic overlay (issue #482): each road segment's volume and capacity in
// one period, and every segment's colour on the overlay's scale, four floats
// a segment id for the road shaders (road-meshes.ts). The sim's assignment
// wrote the figures; nothing here changes them.

import { isRoadSegment, trafficCapacity, trafficHolds, trafficVolume, type SimState } from "@city-council/sim";
import type { TrafficStep } from "../render/config";
import { trafficRatio, trafficRgb, trafficStep } from "../render/traffic-colours";

/** What a road segment carries in one period, as the readouts give it. Null where the sim has no figures for it yet. */
export interface SegmentLoad {
  volume: number;
  capacity: number;
  ratio: number;
  step: TrafficStep;
}

/** Segment `seg`'s load in `period`, or null when it is not a road or has no figures yet (no assignment landed, or changed since). */
export function segmentLoad(state: Readonly<SimState>, seg: number, period: number): SegmentLoad | null {
  if (!isRoadSegment(state.roads, seg) || !trafficHolds(state.traffic, seg)) return null;
  const volume = trafficVolume(state, seg, period);
  const capacity = trafficCapacity(state.roads, seg, period);
  const ratio = trafficRatio(volume, capacity);
  return { volume, capacity, ratio, step: trafficStep(ratio) };
}

/**
 * Every segment id's colour in `period`, four floats apiece: linear RGB and
 * 1, or all 0 where the road's own colour shows, for a segment with no
 * figures, no cars in the period, or no road at all. Written into `out` when it is large enough,
 * and a new array otherwise. Returns the array and the segments written.
 */
export function trafficColours(state: Readonly<SimState>, period: number, out?: Float32Array): { colours: Float32Array; segments: number } {
  const segments = state.roads.segFlags.length;
  const colours = out && out.length >= segments * 4 ? out : new Float32Array(segments * 4);
  colours.fill(0, 0, segments * 4);
  for (let seg = 0; seg < segments; seg++) {
    const load = segmentLoad(state, seg, period);
    // A road no car uses keeps its own colour too, so a town with no trips yet is not painted green when its first routing lands.
    if (!load || load.volume <= 0) continue;
    const rgb = trafficRgb(load.ratio);
    colours.set([rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0, 1], seg * 4);
  }
  return { colours, segments };
}
