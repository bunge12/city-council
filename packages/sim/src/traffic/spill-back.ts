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
// and the walk stops there or `mostSegments` back. The walk is breadth
// first and reaches each node once a bottleneck, never through the
// bottleneck's own two nodes, so its work is bounded by the roads within
// reach, and a block round a bottleneck hands nothing to the roads leaving
// its head or to the other ways into it. Each add is rounded to whole hundredths of a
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
import { BACKWARD, FORWARD, SPILL_MOST_STEPS, SPILL_STEPS, directionLanes } from "./traffic";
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
 * whole hundredths of a second, that the directions over capacity in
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
  const most = Math.min(Math.floor(b.mostSeconds.value * SPILL_STEPS), SPILL_MOST_STEPS);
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
  // The walk is breadth first from the node behind the bottleneck, and
  // reaches each node once a bottleneck: by `seen`, the bottleneck's number
  // plus one at a node reached for it. Following every path instead let one
  // bottleneck on a grid of short blocks walk tens of thousands of paths,
  // and paths round a block handed delay to the roads leaving the
  // bottleneck's head and to the other ways into it. Its own two nodes are
  // never walked through.
  const nodes = nodeFirstSeg.length;
  const seen = new Int32Array(nodes);
  const queue = new Int32Array(nodes);
  const amountAt = new Float64Array(nodes);
  const distanceAt = new Float64Array(nodes);
  const depthAt = new Int32Array(nodes);
  // The segment the walk came by to each node, which it does not turn back down.
  const viaAt = new Int32Array(nodes);

  /** The edge of live segment `seg` that drives into `node`: A to B into B, B to A into A. */
  const into = (seg: number, node: number): number => (segB[seg] === node ? 2 * seg : 2 * seg + 1);
  const next = (seg: number, node: number): number => (segA[seg] === node ? (segNextA[seg] as number) : (segNextB[seg] as number));

  /**
   * From behind the direction `2 * seg + dir`, handing back `amount`
   * seconds: each node reached shares what reached it among the directions
   * driving into it, by the cars each sends, and the tail of each takes its
   * share on, once.
   */
  const walkBack = (mark: number, seg: number, dir: number, amount: number): void => {
    const head = (dir === FORWARD ? segB[seg] : segA[seg]) as number;
    const tail = (dir === FORWARD ? segA[seg] : segB[seg]) as number;
    seen[head] = mark;
    seen[tail] = mark;
    let first = 0;
    let last = 0;
    queue[last++] = tail;
    amountAt[tail] = amount;
    distanceAt[tail] = 0;
    depthAt[tail] = 1;
    viaAt[tail] = seg;
    while (first < last) {
      const node = queue[first++] as number;
      const here = amountAt[node] as number;
      const distance = distanceAt[node] as number;
      const depth = depthAt[node] as number;
      const via = viaAt[node] as number;
      // Ways in from the bottleneck's head are leaving it, and hand nothing on.
      const feeds = (s: number): boolean => live[s] === 1 && s !== seg && s !== via && (segA[s] === node ? segB[s] : segA[s]) !== head;
      let total = 0;
      for (let s = nodeFirstSeg[node] ?? NONE; s !== NONE; s = next(s, node)) {
        if (feeds(s)) total += volume[into(s, node)] as number;
      }
      if (!(total > 0)) continue;
      for (let s = nodeFirstSeg[node] ?? NONE; s !== NONE; s = next(s, node)) {
        if (!feeds(s)) continue;
        const e = into(s, node);
        const cars = volume[e] as number;
        if (!(cars > 0)) continue;
        const carried = here * (cars / total);
        const length = segLength[s] as number;
        const middle = distance + length * 0.5;
        if (middle < reach) {
          const steps = Math.floor(carried * (1 - middle / reach) * SPILL_STEPS + 0.5);
          if (steps > 0) added[e] = (added[e] as number) + steps;
        }
        const far = distance + length;
        const from = (e & 1 ? segB[s] : segA[s]) as number;
        // On while the next one back could still gain a step, from a node not reached yet.
        if (seen[from] === mark || far >= reach || depth >= mostSegments || carried * (1 - far / reach) * SPILL_STEPS < 0.5) continue;
        seen[from] = mark;
        queue[last++] = from;
        amountAt[from] = carried;
        distanceAt[from] = far;
        depthAt[from] = depth + 1;
        viaAt[from] = s;
      }
    }
  };

  let mark = 0;
  for (let seg = 0; seg < segs; seg++) {
    if (live[seg] === 0) continue;
    const type = segType[seg] as number;
    for (let dir = 0; dir < 2; dir++) {
      const capacity = (perHour[2 * type + dir] ?? 0) * hours;
      if (!(capacity > 0)) continue;
      const load = (volume[2 * seg + dir] as number) / capacity;
      if (!(load > 1)) continue;
      walkBack(++mark, seg, dir, perLoad * (load - 1));
    }
  }
  for (let e = 0; e < added.length; e++) if ((added[e] as number) > most) added[e] = most;
  return added;
}
