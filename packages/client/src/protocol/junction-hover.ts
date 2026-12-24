// The junction under the pointer while the traffic overlay is on (M5.7-11):
// the node at the end of the road under the pointer nearest it, while the
// pointer is within `TRAFFIC_SCALE.junctionReach` of it, and within a
// quarter of the road's length, so the middle of a short road still gives
// the road's own readout, with its delay in
// the period shown as the sim prices it for the next day's routing. The sim
// worked the factor out; nothing here changes it.

import { junctionDelayAt, type JunctionDelay, type SimState } from "@city-council/sim";
import { TRAFFIC_SCALE } from "../render/config";

/** The junction at an end of `seg` within reach of the point `x`, `z`, nearer end first, or null. */
export function junctionUnder(state: Pick<SimState, "roads" | "traffic">, seg: number, x: number, z: number, period: number): { node: number; delay: JunctionDelay } | null {
  const net = state.roads;
  const reach = Math.min(TRAFFIC_SCALE.junctionReach, (net.segLength[seg] ?? 0) / 4);
  const ends = [net.segA[seg] ?? -1, net.segB[seg] ?? -1]
    .map((node) => ({ node, d: Math.hypot((net.nodeX[node] ?? 0) - x, (net.nodeZ[node] ?? 0) - z) }))
    .filter((e) => e.node >= 0 && e.d <= reach)
    .sort((a, b) => a.d - b.d);
  for (const { node } of ends) {
    const delay = junctionDelayAt(state, node, period);
    if (delay) return { node, delay };
  }
  return null;
}
