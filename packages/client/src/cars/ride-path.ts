// The way someone on a bike rides (M6-16): the quickest by the sim's own
// ride costs (`buildBikeGraph`: bike lanes, speeds and hills), from a door to
// a door, in the bike lane where the road has one that way and otherwise at
// the road's edge. The sim keeps no rides by street, only each pair of
// zones' trips, so the way is the client's own, found with the costs the
// sim's ride times are made of.

import { ROAD_WIDTH_CLASSES, TRAFFIC_BALANCE, bridgeDeckLevel, buildBikeGraph, findRouteAlong, type RoadNetwork, type RoadType, type RoutingGraph, type Terrain } from "@city-council/sim";
import { carPath, type CarPath, type PathPiece } from "../render/car-path";
import { CARS, CYCLISTS } from "../render/config";
import { roadHeightAlong, segPath, type Junction, type RoadNet } from "../render/road-geometry";
import { sideLanes, stripsOf } from "../render/road-strips";
import type { Doorstep } from "./crowd";

/** The sim's cycling speed, metres a second. */
export const CYCLING_SPEED = TRAFFIC_BALANCE.modes.cycling.speed.value;

/** The most seconds, penalties in, a way is looked for: past the sim's longest ride, whose times come from the middles of its travel zones. */
const MOST_SECONDS = (1.5 * TRAFFIC_BALANCE.modes.cycling.longestRideMetres.value) / CYCLING_SPEED;

const offsets = new WeakMap<RoadType, { forward: number; back: number }>();

/**
 * Metres right of the centre line, facing the way ridden, a bike rides on a
 * road of `type`: the middle of its bike lane that way, the one furthest
 * right where there are two, or `CYCLISTS.fromEdge` inside the right edge of
 * the lanes that way, a bus lane included.
 */
export function bikeOffset(type: RoadType, forward: boolean): number {
  let both = offsets.get(type);
  if (!both) {
    const side = (way: "forward" | "backward"): number => {
      const sign = way === "forward" ? 1 : -1;
      const lanes = sideLanes(type).filter((l) => l.mark === "bike" && l.direction === way).map((l) => l.offset * sign);
      if (lanes.length > 0) return Math.max(...lanes);
      const edges = stripsOf(type).filter((s) => s.direction === way || s.bus === way).map((s) => (sign > 0 ? s.to : -s.from));
      return edges.length > 0 ? Math.max(...edges) - CYCLISTS.fromEdge : ROAD_WIDTH_CLASSES.slotWidth / 2;
    };
    offsets.set(type, (both = { forward: side("forward"), back: side("backward") }));
  }
  return forward ? both.forward : both.back;
}

/** Finds ways over one network, until `clear`. */
export class RideFinder {
  private graph: RoutingGraph | null = null;

  /** The stretches ridden from door `from` to door `to`, or null where no way joins them. */
  find(net: RoadNet, from: Doorstep, to: Doorstep): PathPiece[] | null {
    this.graph ??= buildBikeGraph(net as unknown as RoadNetwork);
    const found = findRouteAlong(this.graph, from.seg, from.along, to.seg, to.along, { maxTime: MOST_SECONDS });
    if (!found.ok) return null;
    const { segments, forward } = found.route;
    const speed = CYCLING_SPEED * CYCLISTS.timeScale;
    const last = segments.length - 1;
    return segments.map((seg, i) => {
      const { length } = segPath(net, seg);
      const ahead = forward[i] ?? true;
      return { seg, from: i === 0 ? from.along : ahead ? 0 : length, to: i === last ? to.along : ahead ? length : 0, speed };
    });
  }

  clear(): void {
    this.graph = null;
  }
}

/** About where `share` of the way along `pieces` is, on the roads' centre lines. */
export function roughlyOn(net: RoadNet, pieces: readonly PathPiece[], share: number): { x: number; z: number } {
  let left = share * pieces.reduce((sum, p) => sum + Math.abs(p.to - p.from), 0);
  for (const p of pieces) {
    const metres = Math.abs(p.to - p.from);
    if (left <= metres || p === pieces[pieces.length - 1]) return segPath(net, p.seg).point(p.from + Math.sign(p.to - p.from) * Math.min(left, metres));
    left -= metres;
  }
  return { x: 0, z: 0 };
}

/** The ride along `pieces` as it is drawn. */
export function ridePath(net: RoadNet, terrain: Terrain, pieces: readonly PathPiece[], junction: (node: number) => Junction | null): CarPath {
  const deck = bridgeDeckLevel(terrain.waterLevel);
  const path = carPath(net, pieces, (f) => roadHeightAlong(net, terrain, f, deck, undefined, junction), 0, { junction, accel: CYCLISTS.accel, brake: CYCLISTS.brake, offsetOf: bikeOffset });
  // A car's path runs a little above the road, as its body does; wheels stand on it.
  for (let i = 0; i < path.y.length; i++) path.y[i] = (path.y[i] ?? 0) - CARS.lift;
  return path;
}
