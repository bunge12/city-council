// What the cycling overlay shows (M6-16), read from the mirror's copy: each
// traffic zone's trips by bike a day, and which roads have bike lanes. The
// sim takes bike times by zone (#1065), so it knows where people ride from
// and to and not the streets they take, and the overlay colours zones, not
// roads. The roads with a bike lane are coloured over the zones in the
// traffic overlay's texels (road-meshes.ts), a direction at a time.

import { BACKWARD, FORWARD, TRAFFIC_DIRECTIONS, TRAFFIC_ZONES, isRoadSegment, rideableLevel, roadTypeOf, type BikeLane, type BikeTripState, type ChunkCellShapes, type SimState } from "@city-council/sim";
import { cellTrafficZone, cyclingByte } from "../render/cell-geometry";
import { CYCLING_SCALE } from "../render/config";
import { linearRgb } from "../render/road-geometry";

/** By traffic zone: the people a day who ride from it and to it. A trip inside one zone counts once in each. */
export interface ZoneBikeTrips {
  from: Float64Array;
  to: Float64Array;
  /** By zone: its trips a day, those inside it once: what the overlay colours it by. */
  all: Float64Array;
}

/** The trips by bike of each zone in `trips`, the sim's pairs in thousandths of a person. */
export function zoneBikeTrips(trips: Readonly<BikeTripState>): ZoneBikeTrips {
  const out: ZoneBikeTrips = { from: new Float64Array(TRAFFIC_ZONES), to: new Float64Array(TRAFFIC_ZONES), all: new Float64Array(TRAFFIC_ZONES) };
  // Added up in the sim's whole thousandths, so a sum does not depend on the order.
  for (let o = 0; o < TRAFFIC_ZONES; o++) {
    for (let k = trips.first[o] ?? 0; k < (trips.first[o + 1] ?? 0); k++) {
      const d = trips.to[k] ?? 0;
      const people = trips.people[k] ?? 0;
      out.from[o] = (out.from[o] ?? 0) + people;
      out.to[d] = (out.to[d] ?? 0) + people;
      out.all[o] = (out.all[o] ?? 0) + people;
      if (d !== o) out.all[d] = (out.all[d] ?? 0) + people;
    }
  }
  for (const figures of [out.from, out.to, out.all]) for (let zone = 0; zone < TRAFFIC_ZONES; zone++) figures[zone] = (figures[zone] ?? 0) / 1000;
  return out;
}

/** By the order of `shapes`: each cell's cycling byte, by the trips of the zone its middle is in. */
export function cyclingBytesOfShapes(trips: ZoneBikeTrips, shapes: ChunkCellShapes): Uint8Array {
  const out = new Uint8Array(shapes.slots.length);
  for (let k = 0; k < out.length; k++) out[k] = cyclingByte(trips.all[cellTrafficZone(shapes.corners, k)] ?? 0);
  return out;
}

/** The bike lane each way segment `seg` is driven, A to B first: two for a two-way road, one for a one-way, none for no road. "none" in a tunnel, whatever its type: the sim lets no bike through one. */
export function bikeLanesOf(state: Pick<SimState, "roads">, seg: number): BikeLane[] {
  const type = isRoadSegment(state.roads, seg) ? roadTypeOf(state.roads, state.roads.segType[seg] ?? 0) : null;
  if (!type) return [];
  const { segLevelA, segLevelB } = state.roads;
  if (!rideableLevel(segLevelA[seg] ?? 0) || !rideableLevel(segLevelB[seg] ?? 0)) return type.oneWay ? ["none"] : ["none", "none"];
  return type.oneWay ? [type.bikeLaneForward] : [type.bikeLaneForward, type.bikeLaneBackward];
}

/**
 * Every segment id's bike lane colours, two texels apiece as
 * `trafficColours` writes them: `CYCLING_SCALE.lanes` and 1 for a direction
 * with a bike lane, and all 0, the road's own colour, for one without. A
 * one-way's lane colours the whole road. Written into `out` when it is
 * large enough, and a new array otherwise.
 */
export function bikeLaneColours(state: Pick<SimState, "roads">, out?: Float32Array): { colours: Float32Array; segments: number } {
  const segments = state.roads.segFlags.length;
  const size = segments * TRAFFIC_DIRECTIONS * 4;
  const colours = out && out.length >= size ? out : new Float32Array(size);
  colours.fill(0, 0, size);
  const rgb = { painted: linearRgb(CYCLING_SCALE.lanes.painted), protected: linearRgb(CYCLING_SCALE.lanes.protected) };
  for (let seg = 0; seg < segments; seg++) {
    const lanes = bikeLanesOf(state, seg);
    for (const dir of [FORWARD, BACKWARD]) {
      const lane = lanes[lanes.length === 1 ? 0 : dir] ?? "none";
      if (lane === "none") continue;
      colours.set(rgb[lane], (seg * TRAFFIC_DIRECTIONS + dir) * 4);
      colours[(seg * TRAFFIC_DIRECTIONS + dir) * 4 + 3] = 1;
    }
  }
  return { colours, segments };
}
