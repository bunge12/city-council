// What an industrial building ships and takes in a day (M5.7-16), for the
// trailers and containers in its yard and the steam from its stacks. Read
// from figures the sim already sends: the building's jobs filled, the chain's
// loads a job (`chain.perJob` in traffic.json) and the last daily balance of
// its traffic zone (M5.7-06). The sim does no work for it.
//
// A building that makes something ships what its people make, less the share
// of its zone's output that nothing took (`unsold`, only in a city cut off
// from the outside). A factory also takes in raw materials, less the share
// of its zone's need that nothing met (`unmet`). Before the first balance
// every load is taken to move.

import { BUILDING_TYPES, TRAFFIC_BALANCE, tradeIndex, trafficZoneAt, type SimState, type TradeGood } from "@city-council/sim";

const PER_JOB = TRAFFIC_BALANCE.chain.perJob.values;

/** Truck loads a day a job of a type that makes `good` ships, and takes in of what it takes. */
function rates(makes: TradeGood, takes: TradeGood | undefined): { out: number; in: number } {
  if (makes === "materials") return { out: PER_JOB.plantMakes, in: 0 };
  return { out: PER_JOB.factoryMakes, in: takes === "materials" ? PER_JOB.factoryTakes : 0 };
}

/** Of flow `whole` of `good` in zone `zone`'s balance, the share not lost to `lost`: 1 with no balance or none of it. */
function share(trade: Float64Array, zone: number, good: TradeGood, whole: "made" | "need", lost: "unsold" | "unmet"): number {
  const all = trade[tradeIndex(zone, good, whole)] ?? 0;
  if (!(all > 0)) return 1;
  const gone = trade[tradeIndex(zone, good, lost)] ?? 0;
  return Math.max(0, all - gone) / all;
}

/**
 * Truck loads a day building `id` of `state` ships and takes in, with
 * `filled` of its jobs filled and its lot's middle at (x, z). 0 for a
 * building that makes nothing, or one with nobody working.
 */
export function buildingLoads(state: Pick<SimState, "buildings" | "traffic">, filled: number, id: number, x: number, z: number): number {
  if (!(filled > 0)) return 0;
  const type = BUILDING_TYPES[state.buildings.type[id] ?? -1];
  if (!type?.makes) return 0;
  const r = rates(type.makes, type.takes);
  const trade = state.traffic.trade;
  const zone = trafficZoneAt(x, z);
  const out = r.out * share(trade, zone, type.makes, "made", "unsold");
  const taken = type.takes && r.in > 0 ? r.in * share(trade, zone, type.takes, "need", "unmet") : 0;
  return filled * (out + taken);
}
