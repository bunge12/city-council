// Queues that spill back (M5.7-12, #954, PRD "Traffic that settles and
// queues").
//
// A stand-in for a real queue, cheap on purpose: no queue is kept in state.
// After the blend and the junctions' factors, the assignment job walks back
// from each direction of a road segment over capacity in a period it
// routed, along the directions that drive into it, and adds delay to each.
// A bottleneck hands back `secondsPerLoad` for each whole capacity it is
// over. The directions entering the junction behind it share that by the
// cars each sends, and each hands its share on to the directions behind it
// the same way. What a direction gains falls in a straight line with the
// distance from the bottleneck to its middle, to nothing at `reachMetres`,
// and the walk stops there or `mostSegments` back. A direction already on
// the walk's path is not walked again, so a block round a bottleneck does
// not feed it back to itself. Each add is rounded to whole thousandths of a
// second, so where bottlenecks feed back onto one direction their delays
// add exactly in any order, up to `mostSeconds`.
//
// The added delay is kept apart from the BPR time (`TrafficState.spill`),
// so the overlay can show a road slowed by the road ahead and the readout
// can say why. The next job routes on the time with it, and the travel
// table reads the morning's.
//
// It cannot empty a road behind a jam or hold cars out of a full one. It
// moves no car: delay handed back raises commute times with no extra car on
// any road.
//
// Only add, subtract, multiply, divide, compare and `Math.floor` (CLAUDE.md
// rule 6), bottlenecks in segment id order.

import { NETWORK_ROAD, NONE, SEG_ALIVE } from "../roads/network";
import { roadTypesOf } from "../roads/types";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { BACKWARD, FORWARD, SPILL_STEPS, directionLanes } from "./traffic";
import type { JunctionRoads } from "./junction-load";

/** The roads the walk reads: a junction's roads and the lists of segments at each node. */
export type SpillRoads = JunctionRoads & {
  readonly nodeFirstSeg: ArrayLike<number>;
  readonly segNextA: ArrayLike<number>;
  readonly segNextB: ArrayLike<number>;
  readonly segLength: ArrayLike<number>;
};

/**
 * By edge, `2 * seg + dir`, for every segment id of `roads`: the delay, in
 * whole thousandths of a second, that the directions over capacity in
 * period `period` hand back onto it, with `volumeOf(seg, dir)` the cars'
 * worth each direction of a live road segment carries in the period. 0 for
 * a direction nothing over capacity feeds, and for anything not a live road
 * segment. Read from the balance on each call, so a test may change it; at
 * `secondsPerLoad` 0 every figure is 0.
 */
export function spillBack(roads: SpillRoads, period: number, volumeOf: (seg: number, dir: number) => number): Float64Array {
  const { segFlags, segNetwork, segA, segB, segType, segLength, nodeFirstSeg, segNextA, segNextB } = roads;
  const segs = segFlags.length;
  const added = new Float64Array(2 * segs);
  const b = TRAFFIC_BALANCE.spillBack;
  const perLoad = b.secondsPerLoad.value;
  if (!(perLoad > 0)) return added;
  const reach = b.reachMetres.value;
  const mostSegments = b.mostSegments.value;
  const most = Math.floor(b.mostSeconds.value * SPILL_STEPS);
  const hours = TRAFFIC_BALANCE.periods.hours[PERIODS[period] ?? "morningPeak"];
  const types = roadTypesOf(roads);
  // By type and direction: vehicles an hour.
  const perHour = Float64Array.from({ length: 2 * types.length }, (_, k) => {
    const t = types[k >> 1];
    return t ? directionLanes(t, k & 1) * t.capacityPerLane : 0;
  });
  // By edge, read once: the cars' worth a live road segment's direction carries, 0 for anything else.
  const volume = new Float64Array(2 * segs);
  const live = new Uint8Array(segs);
  for (let seg = 0; seg < segs; seg++) {
    if (((segFlags[seg] as number) & SEG_ALIVE) === 0 || segNetwork[seg] !== NETWORK_ROAD || segA[seg] === segB[seg]) continue;
    live[seg] = 1;
    volume[2 * seg] = volumeOf(seg, FORWARD);
    volume[2 * seg + 1] = volumeOf(seg, BACKWARD);
  }
  // The segments on the walk's path now, the bottleneck first.
  const onPath = new Uint8Array(segs);

  /** The edge of live segment `seg` that drives into `node`: A to B into B, B to A into A. */
  const into = (seg: number, node: number): number => (segB[seg] === node ? 2 * seg : 2 * seg + 1);
  const next = (seg: number, node: number): number => (segA[seg] === node ? (segNextA[seg] as number) : (segNextB[seg] as number));

  /**
   * Shares `amount` seconds among the directions driving into `node`, which
   * is `distance` metres back from the bottleneck, and walks on behind each:
   * `depth` segments are on the path.
   */
  const walk = (node: number, amount: number, distance: number, depth: number): void => {
    let total = 0;
    for (let seg = nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = next(seg, node)) {
      if (live[seg] === 1 && onPath[seg] === 0) total += volume[into(seg, node)] as number;
    }
    if (!(total > 0)) return;
    for (let seg = nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = next(seg, node)) {
      if (live[seg] === 0 || onPath[seg] === 1) continue;
      const e = into(seg, node);
      const cars = volume[e] as number;
      if (!(cars > 0)) continue;
      const carried = amount * (cars / total);
      const length = segLength[seg] as number;
      const middle = distance + length * 0.5;
      if (middle < reach) {
        const steps = Math.floor(carried * (1 - middle / reach) * SPILL_STEPS + 0.5);
        if (steps > 0) added[e] = (added[e] as number) + steps;
      }
      const far = distance + length;
      // On while the next one back could still gain a step.
      if (far >= reach || depth >= mostSegments || carried * (1 - far / reach) * SPILL_STEPS < 0.5) continue;
      onPath[seg] = 1;
      walk(e & 1 ? (segB[seg] as number) : (segA[seg] as number), carried, far, depth + 1);
      onPath[seg] = 0;
    }
  };

  for (let seg = 0; seg < segs; seg++) {
    if (live[seg] === 0) continue;
    const type = segType[seg] as number;
    for (let dir = 0; dir < 2; dir++) {
      const capacity = (perHour[2 * type + dir] ?? 0) * hours;
      if (!(capacity > 0)) continue;
      const load = (volume[2 * seg + dir] as number) / capacity;
      if (!(load > 1)) continue;
      onPath[seg] = 1;
      // Behind a direction is the node it leaves: A going A to B, B going back.
      walk(dir === FORWARD ? (segA[seg] as number) : (segB[seg] as number), perLoad * (load - 1), 0, 1);
      onPath[seg] = 0;
    }
  }
  for (let e = 0; e < added.length; e++) if ((added[e] as number) > most) added[e] = most;
  return added;
}
