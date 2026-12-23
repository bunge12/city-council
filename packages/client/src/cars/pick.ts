// Picking which trips the cars on screen stand for (M5-19). Presentation
// only: the client's own generator, never the sim's, and nothing here
// reaches state.

import { OUTSIDE_DESTINATION } from "@city-council/sim";

/** A generator of numbers in [0, 1) from a 32-bit seed (mulberry32). The client's own, so a test can repeat a run. */
export function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The index `r` in [0, 1) falls on when each index takes its weight's share of the line, or -1 when no weight is above 0. */
export function pickWeighted(weights: ArrayLike<number>, r: number): number {
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += Math.max(0, weights[i] ?? 0);
  if (!(total > 0)) return -1;
  let at = r * total;
  let last = -1;
  for (let i = 0; i < weights.length; i++) {
    const w = Math.max(0, weights[i] ?? 0);
    if (w <= 0) continue;
    last = i;
    if (at < w) return i;
    at -= w;
  }
  return last;
}

/** The pairs of zones crossing a segment, as the sim's `segmentTrips` gives them. */
export interface PairCars {
  origin: ArrayLike<number>;
  destination: ArrayLike<number>;
  cars: ArrayLike<number>;
  freight: ArrayLike<number>;
}

/**
 * The cars a pair puts on the road that pops drive: its cars less its
 * freight, which no pop drives. A trip inside one zone has no route of
 * its own (the sim's `assignedRoute`), and `tripPops` finds no pop on a
 * trip to an outside connection, so neither gives any.
 */
export function drivenCars(pairs: PairCars, i: number): number {
  if (pairs.origin[i] === pairs.destination[i] || (pairs.destination[i] ?? 0) >= OUTSIDE_DESTINATION) return 0;
  return Math.max(0, (pairs.cars[i] ?? 0) - (pairs.freight[i] ?? 0));
}

/**
 * The trucks a pair puts on the road (M5.7-15): its freight, unless it is a
 * trip inside one zone, which has no route of its own. A trip to or from an
 * outside connection is all freight.
 */
export function pairTrucks(pairs: PairCars, i: number): number {
  if (pairs.origin[i] === pairs.destination[i]) return 0;
  return Math.max(0, pairs.freight[i] ?? 0);
}

/** The vehicles a pair puts on the road that are drawn: its pops' cars and its trucks. */
export function drawnVehicles(pairs: PairCars, i: number): number {
  return drivenCars(pairs, i) + pairTrucks(pairs, i);
}

/**
 * Up to `count` different pairs, each drawn in proportion to the vehicles
 * drawn for it (`drawnVehicles`), pops' cars and trucks, among those not
 * drawn yet. Indices into `pairs`, in the order drawn.
 */
export function pickPairs(pairs: PairCars, count: number, random: () => number): number[] {
  const weights = Float64Array.from({ length: pairs.origin.length }, (_, i) => drawnVehicles(pairs, i));
  const out: number[] = [];
  while (out.length < count) {
    const i = pickWeighted(weights, random());
    if (i < 0) break;
    out.push(i);
    weights[i] = 0;
  }
  return out;
}
