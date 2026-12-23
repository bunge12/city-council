// Where the trailers and shipping containers stand in industrial yards
// (M5.7-16, PRD "Life in industrial districts"). Plain typed arrays and no
// three.js, so placement can be tested in Node.
//
// They are decoration, as the parked cars are (street-props.ts): not sim
// state, never saved, and nothing in the game reads them. A building's
// models name the spots (theme/model.ts, `trailerSpots` and
// `containerSpots`); how many of them are taken follows the truck loads a
// day it ships and takes in (protocol/freight.ts), from figures the sim
// already sends. Each building's dice, from a hash of the seed and its id,
// round its count and paint each trailer and container: the same building
// with the same figures stands the same trailers on every frame, from any
// camera and after a reload, and they change only when a landing changes the
// figures. As its loads rise it gains trailers and never swaps one.

import { YARD_LOOK } from "./config";
import { cellHash, dice } from "./decor";
import { YARD_GOODS } from "../theme/model";

/** Floats per trailer spot (building-meshes.ts, `yardGoods`): the building's id, x, the ground under its lot, z, the way the trailer's front points, and the building's truck loads a day. */
export const YARD_TRAILER_STRIDE = 6;
/** Floats per container stack spot: the building's id, x, the ground, z, the way the doors face, the most containers in the stack, and the building's loads. */
export const YARD_STACK_STRIDE = 7;
/** Floats per trailer or container placed: x, the height of its foot, z, the way it points, and its paint's index. */
export const YARD_GOOD_STRIDE = 5;

/** The trailer and stack spots of a chunk's buildings, every building's together, in the order the models fill them. */
export interface YardSpots {
  trailers: Float32Array;
  stacks: Float32Array;
}

/** The trailers and containers placed, `YARD_GOOD_STRIDE` floats each. */
export interface YardGoods {
  trailers: Float32Array;
  containers: Float32Array;
}

const SALT_COUNT = 0x5e11;
const SALT_PAINT = 0x3a97;

/** A container's height, metres: one tier of a stack. */
const CONTAINER_HIGH = YARD_GOODS.container.high;

/** Metres a trailer or a container stands over the ground under its lot: on the yard's concrete. */
const ON_YARD = 0.12;

/**
 * How many of `room` spots a building with `loads` truck loads a day takes at `rate` a load: the whole number below
 * `loads × rate`, and one more by the building's own dice `roll`. None with no loads, and never more than `room`.
 */
export function yardCount(loads: number, rate: number, roll: number, room: number): number {
  if (!(loads > 0)) return 0;
  return Math.min(room, Math.floor(loads * rate + roll));
}

/** The runs of one building's spots in `spots`, `stride` floats each: its id and the first and last spot's index. */
function byBuilding(spots: Float32Array, stride: number, each: (id: number, from: number, to: number) => void): void {
  const n = Math.floor(spots.length / stride);
  let from = 0;
  for (let k = 1; k <= n; k++) {
    if (k < n && spots[k * stride] === spots[from * stride]) continue;
    if (n > 0) each(spots[from * stride] ?? 0, from, k);
    from = k;
  }
}

/**
 * The trailers and containers on the lots whose spots `spots` holds. A building takes its trailer spots in its
 * model's order, as many as its loads ask (`YARD_LOOK.trailersPerLoad`, `yardCount`), and stacks containers in its
 * stack spots, the bottom of every stack first and then one tier up, as many as `containersPerLoad` asks. Each
 * trailer's and container's paint is from the dice of the seed, the building and its place among the building's.
 */
export function placeYardGoods(seed: number, spots: YardSpots | null): YardGoods {
  const trailers: number[] = [];
  const containers: number[] = [];
  if (!spots) return { trailers: new Float32Array(0), containers: new Float32Array(0) };
  const t = spots.trailers;
  byBuilding(t, YARD_TRAILER_STRIDE, (id, from, to) => {
    const loads = t[from * YARD_TRAILER_STRIDE + 5] ?? 0;
    const roll = dice(cellHash(seed, id, 0, SALT_COUNT));
    const n = yardCount(loads, YARD_LOOK.trailersPerLoad, roll(), to - from);
    for (let k = 0; k < n; k++) {
      const o = (from + k) * YARD_TRAILER_STRIDE;
      const paint = Math.floor(dice(cellHash(seed, id, k, SALT_PAINT))() * YARD_LOOK.trailer.paints.length);
      trailers.push(t[o + 1] ?? 0, (t[o + 2] ?? 0) + ON_YARD, t[o + 3] ?? 0, t[o + 4] ?? 0, paint);
    }
  });
  const s = spots.stacks;
  byBuilding(s, YARD_STACK_STRIDE, (id, from, to) => {
    const loads = s[from * YARD_STACK_STRIDE + 6] ?? 0;
    let room = 0;
    let high = 0;
    for (let k = from; k < to; k++) {
      const tiers = s[k * YARD_STACK_STRIDE + 5] ?? 0;
      room += tiers;
      high = Math.max(high, tiers);
    }
    const roll = dice(cellHash(seed, id, 1, SALT_COUNT));
    let left = yardCount(loads, YARD_LOOK.containersPerLoad, roll(), room);
    for (let tier = 0; tier < high && left > 0; tier++) {
      for (let k = from; k < to && left > 0; k++) {
        const o = k * YARD_STACK_STRIDE;
        if (tier >= (s[o + 5] ?? 0)) continue;
        const paint = Math.floor(dice(cellHash(seed, id, (k - from) * 8 + tier, SALT_PAINT ^ 1))() * YARD_LOOK.containerPaints.length);
        containers.push(s[o + 1] ?? 0, (s[o + 2] ?? 0) + ON_YARD + tier * CONTAINER_HIGH, s[o + 3] ?? 0, s[o + 4] ?? 0, paint);
        left--;
      }
    }
  });
  return { trailers: Float32Array.from(trailers), containers: Float32Array.from(containers) };
}
