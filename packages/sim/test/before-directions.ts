// A state as it was before version 47 (M5-29, #568): traffic figures by
// segment and period, both directions together, and the travel table's copy
// of congested times by segment. For the migration and snapshot tests,
// which check that a version 46 save loads to the same city with each
// figure split between the directions.

import type { RoadNetwork } from "../src/roads/network";
import { trafficByDirection, trafficWithPeriodFrom, basisByDirection } from "../src/migrate";
import { BACKWARD, FORWARD, TRAFFIC_FIGURES, TRAFFIC_PERIODS, trafficIndex } from "../src/traffic/traffic";

type Loose = Record<string, unknown>;
type Figures = { volume: Float64Array; freight: Float64Array; time: Float64Array; routed: Float64Array };

/** Version 47 traffic as version 46 held it: each period's cars and freight both ways added, and the time and routed time from A to B. */
function trafficBySegment(traffic: Loose & Figures): Loose & Figures {
  const segs = Math.floor(traffic.volume.length / TRAFFIC_FIGURES);
  const P = TRAFFIC_PERIODS;
  const out = { volume: new Float64Array(segs * P), freight: new Float64Array(segs * P), time: new Float64Array(segs * P), routed: new Float64Array(segs * P) };
  for (let seg = 0; seg < segs; seg++) {
    for (let p = 0; p < P; p++) {
      const a = trafficIndex(seg, p, FORWARD);
      const b = trafficIndex(seg, p, BACKWARD);
      out.volume[seg * P + p] = (traffic.volume[a] ?? 0) + (traffic.volume[b] ?? 0);
      out.freight[seg * P + p] = (traffic.freight[a] ?? 0) + (traffic.freight[b] ?? 0);
      out.time[seg * P + p] = traffic.time[a] ?? 0;
      out.routed[seg * P + p] = traffic.routed[a] ?? 0;
    }
  }
  return { ...traffic, ...out };
}

/** A version 47 copy of congested times, by edge, as version 46 held it: by segment, from A to B. */
function basisBySegment(basis: unknown): Float32Array | null {
  if (!(basis instanceof Float32Array)) return null;
  const out = new Float32Array(basis.length >> 1);
  for (let seg = 0; seg < out.length; seg++) out[seg] = basis[2 * seg] ?? 0;
  return out;
}

/** `state` with its traffic and travel basis as version 46 held them. Leaves fields a state has not got as they are. */
export function withoutDirections<T extends object>(state: T): T {
  const out: Loose = { ...(withoutPeriodFrom(state) as Loose) };
  if (out["traffic"] && typeof out["traffic"] === "object") out["traffic"] = trafficBySegment(out["traffic"] as Loose & Figures);
  if ("travelBasis" in out) out["travelBasis"] = basisBySegment(out["travelBasis"]);
  return out as T;
}

/** `state` as version 47 saved it, before the traffic kept, by period, the tick of the last job that routed it (#569). */
export function withoutPeriodFrom<T extends object>(state: T): T {
  const out: Loose = { ...(state as Loose) };
  if (out["traffic"] && typeof out["traffic"] === "object") {
    const { periodFrom, ...traffic } = out["traffic"] as Loose;
    void periodFrom;
    out["traffic"] = traffic;
  }
  return out as T;
}

/**
 * Takes `state`'s traffic and travel basis, in place, to what the version 47
 * and 48 migrations make of them once saved as version 46: each figure split
 * evenly between the directions of a two-way road. A test that compares a
 * migrated city with `state` calls it on `state` first.
 */
export function withEvenDirections<T extends { traffic: unknown; travelBasis: Float32Array | null; roads: RoadNetwork }>(state: T): T {
  const before = withoutDirections({ traffic: state.traffic, travelBasis: state.travelBasis });
  // And what the version 48 migration then adds: which job last routed each period (#569).
  state.traffic = trafficWithPeriodFrom(trafficByDirection(before.traffic, state.roads)) as T["traffic"];
  state.travelBasis = basisByDirection(before.travelBasis);
  return state;
}
