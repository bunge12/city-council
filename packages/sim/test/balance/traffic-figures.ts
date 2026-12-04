// The traffic figures the balance check prints and the traffic scenario
// tests hold (M5-22, #486): the share of road length over capacity in a
// period, and the city's freight delay. Read from state, never kept in it.

import { segmentIdLimit } from "../../src/roads/network";
import { BACKWARD, FORWARD, isRoadSegment, trafficCapacity, trafficLoad, cityFreightDelay } from "../../src/traffic/traffic";
import type { SimState } from "../../src/state";

/**
 * Of the city's road length, the share over capacity in period `period`:
 * each direction a road can be driven counts its length once, half a
 * two-way road's lanes each way and a one-way's all one way (#568), and
 * a direction is over capacity where its volume is more than its capacity
 * over the period's hours (`trafficLoad` above 1), as the overlay colours
 * it. A segment changed since its job started reads empty, so not over.
 * 0 on a city with no roads.
 */
export function overCapacityShare(state: Readonly<SimState>, period: number): number {
  const r = state.roads;
  let total = 0;
  let over = 0;
  for (let seg = 0; seg < segmentIdLimit(r); seg++) {
    if (!isRoadSegment(r, seg)) continue;
    const length = r.segLength[seg] ?? 0;
    for (const dir of [FORWARD, BACKWARD]) {
      if (trafficCapacity(r, seg, period, dir) <= 0) continue;
      total += length;
      if (trafficLoad(state, seg, period, dir) > 1) over += length;
    }
  }
  return total > 0 ? over / total : 0;
}

/** The fullest direction of any road in period `period`: its volume over its capacity, 0 with no traffic. */
export function topLoad(state: Readonly<SimState>, period: number): number {
  const r = state.roads;
  let top = 0;
  for (let seg = 0; seg < segmentIdLimit(r); seg++) {
    if (!isRoadSegment(r, seg)) continue;
    for (const dir of [FORWARD, BACKWARD]) top = Math.max(top, trafficLoad(state, seg, period, dir));
  }
  return top;
}

/** The city's freight delay: its freight's time on congested roads over the same routes at free flow, 1 with none (#480). */
export function freightDelay(state: Readonly<SimState>): number {
  return cityFreightDelay(state.traffic);
}
