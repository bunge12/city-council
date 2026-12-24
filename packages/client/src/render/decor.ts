// Decoration placement: where trees and grass tufts stand. Plain typed
// arrays and no three.js, so placement can be tested in Node.
//
// Decoration is presentation only. It is not sim state, it is never saved
// and nothing in the game reads it. It must still look the same on every
// load and for every player, so placement is a pure function of the seed
// and the terrain: a jittered grid in world space, where each cell's dice
// come from an integer hash of the seed and the cell's position. The
// renderer's frame clock and Math.random play no part.

import { heightAt, slopeAt, type Terrain } from "@city-council/sim";
import { CANOPY_TREES, CHUNK_SIZE, DECOR } from "./config";

/** Floats per placed instance: x, y, z, height, yaw, shade. */
export const DECOR_STRIDE = 6;

/** Placed instances of one kind in one chunk. */
export interface DecorInstances {
  count: number;
  /**
   * `DECOR_STRIDE` floats per instance: world position of the base in
   * metres, height in metres, yaw in radians, and a shade from 0 to 1 that
   * picks the instance's tint.
   */
  data: Float32Array;
}

/** Decoration in one chunk. */
export interface ChunkDecor {
  broadleaf: DecorInstances;
  conifer: DecorInstances;
  grass: DecorInstances;
}

// Salts that give each die its own stream from one cell hash.
const SALT_TREE = 0x9e37;
const SALT_GROVE = 0x71ad;
const SALT_GRASS = 0x85eb;
const SALT_YARD = 0x3c6e;

/** A 32-bit integer hash of the seed, a cell and a salt. Same answer on every engine. */
export function cellHash(seed: number, gx: number, gz: number, salt: number): number {
  let h = Math.imul(seed | 0, 0x27d4eb2d) ^ Math.imul(gx | 0, 0x165667b1) ^ Math.imul(gz | 0, 0x9e3779b1) ^ salt;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

/** A small stream of dice from one starting hash. Each call returns a number in [0, 1). */
export function dice(start: number): () => number {
  let h = start;
  return () => {
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) + 0x6b43a9b5;
    h = Math.imul(h ^ (h >>> 13), 0x45d9f3b);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

/** True where the nearest height sample to (x, z) is forest. */
function forestAt(t: Terrain, x: number, z: number): boolean {
  const last = t.samples - 1;
  const i = Math.min(last, Math.max(0, Math.floor(x / t.spacing + 0.5)));
  const j = Math.min(last, Math.max(0, Math.floor(z / t.spacing + 0.5)));
  return t.forest[j * t.samples + i] === 1;
}

/**
 * Share of an existing stand to keep. Interpolate the same four world-space
 * samples on either side of a chunk boundary. Low pockets open into clearings,
 * with a gentler transition where the forest mask meets open land.
 */
function forestDensity(t: Terrain, x: number, z: number): number {
  const { groveSpacing, edgeReach: r } = DECOR.trees;
  const u = x / groveSpacing;
  const v = z / groveSpacing;
  const i = Math.floor(u);
  const j = Math.floor(v);
  const row = (k: number) => {
    const a = cellHash(t.seed, i, k, SALT_GROVE);
    const b = cellHash(t.seed, i + 1, k, SALT_GROVE);
    return (a + (b - a) * (u - i)) / 4294967296;
  };
  const north = row(j);
  const cover = north + (row(j + 1) - north) * (v - j);
  const open = Number(!forestAt(t, x - r, z)) + Number(!forestAt(t, x + r, z)) + Number(!forestAt(t, x, z - r)) + Number(!forestAt(t, x, z + r));
  return Math.min(1, Math.max(0, (cover - 0.12) * 4)) * (1 - open * 0.16);
}

class Builder {
  private data: Float32Array;
  count = 0;
  constructor(capacity: number) {
    this.data = new Float32Array(Math.max(1, capacity) * DECOR_STRIDE);
  }
  push(x: number, y: number, z: number, height: number, yaw: number, shade: number): void {
    const o = this.count * DECOR_STRIDE;
    this.data[o] = x;
    this.data[o + 1] = y;
    this.data[o + 2] = z;
    this.data[o + 3] = height;
    this.data[o + 4] = yaw;
    this.data[o + 5] = shade;
    this.count++;
  }
  done(): DecorInstances {
    return { count: this.count, data: this.data.slice(0, this.count * DECOR_STRIDE) };
  }
}

/**
 * Global cell indices of the cells that reach into [from, from + CHUNK_SIZE).
 * A cell across the chunk's edge is rolled by the chunks either side, and
 * each keeps what lands in it (`inChunk`), so every tree belongs to the
 * chunk it stands in, whose road mask covers it. Before #828 the chunk a
 * cell started in kept the tree wherever it landed, and one up to a cell
 * past the chunk's east or south edge stood on any road there: the mask
 * has nothing past the edge.
 */
function cellRange(from: number, cell: number): [number, number] {
  return [Math.floor(from / cell), Math.ceil((from + CHUNK_SIZE) / cell)];
}

/** Whether `v` lies in [from, from + CHUNK_SIZE). */
function inChunk(v: number, from: number): boolean {
  return v >= from && v < from + CHUNK_SIZE;
}

/** Where the trees and grass in chunk (ci, cj) stand. */
export function placeDecor(terrain: Terrain, ci: number, cj: number): ChunkDecor {
  const x0 = ci * CHUNK_SIZE;
  const z0 = cj * CHUNK_SIZE;
  const water = terrain.waterLevel;
  const tau = 2 * Math.PI;

  const tc = DECOR.trees;
  const [tx0, tx1] = cellRange(x0, tc.cell);
  const [tz0, tz1] = cellRange(z0, tc.cell);
  const treeCells = (tx1 - tx0) * (tz1 - tz0);
  const broadleaf = new Builder(treeCells);
  const conifer = new Builder(treeCells);
  for (let gz = tz0; gz < tz1; gz++) {
    for (let gx = tx0; gx < tx1; gx++) {
      const roll = dice(cellHash(terrain.seed, gx, gz, SALT_TREE));
      const x = (gx + roll()) * tc.cell;
      const z = (gz + roll()) * tc.cell;
      if (!inChunk(x, x0) || !inChunk(z, z0)) continue;
      const forest = forestAt(terrain, x, z);
      const draw = roll();
      if (draw >= (forest ? tc.forestChance : tc.scatterChance)) continue;
      const y = heightAt(terrain, x, z);
      const above = y - water;
      if (above < tc.minAbove || above > tc.maxAbove) continue;
      if (slopeAt(terrain, x, z) > tc.maxSlope) continue;
      // Reuse the placement draw. Thinning can only remove trees or shorten
      // them, and leaves the dice for individual trees and open land alone.
      const density = forest ? forestDensity(terrain, x, z) : 1;
      if (forest && draw >= tc.forestChance * density) continue;
      const height = tc.minHeight + (tc.maxHeight - tc.minHeight) * roll() * density;
      const yaw = roll() * tau;
      const shade = roll();
      // Conifers take over with height; below the line they mix in with broadleaf.
      const isConifer = above > tc.coniferAbove || roll() < 0.3 + (0.7 * above) / tc.coniferAbove;
      // Sink the base a little so a tree on a slope has no gap under it.
      (isConifer ? conifer : broadleaf).push(x, y - 0.6, z, height, yaw, shade);
    }
  }

  const gc = DECOR.grass;
  const [gx0, gx1] = cellRange(x0, gc.cell);
  const [gz0, gz1] = cellRange(z0, gc.cell);
  const grass = new Builder((gx1 - gx0) * (gz1 - gz0));
  for (let gz = gz0; gz < gz1; gz++) {
    for (let gx = gx0; gx < gx1; gx++) {
      const roll = dice(cellHash(terrain.seed, gx, gz, SALT_GRASS));
      if (roll() >= gc.chance) continue;
      const x = (gx + roll()) * gc.cell;
      const z = (gz + roll()) * gc.cell;
      if (!inChunk(x, x0) || !inChunk(z, z0)) continue;
      // Grass stays out of the woods, where the trees already cover the ground.
      if (forestAt(terrain, x, z)) continue;
      const y = heightAt(terrain, x, z);
      const above = y - water;
      if (above < gc.minAbove || above > gc.maxAbove) continue;
      if (slopeAt(terrain, x, z) > gc.maxSlope) continue;
      grass.push(x, y - 0.05, z, gc.minHeight + (gc.maxHeight - gc.minHeight) * roll(), roll() * tau, roll());
    }
  }

  return { broadleaf: broadleaf.done(), conifer: conifer.done(), grass: grass.done() };
}

/** `placed` without the instances whose base `drop` says no to. Keeps the order of the rest. */
export function withoutDropped(placed: DecorInstances, drop: (x: number, z: number) => boolean): DecorInstances {
  const d = placed.data;
  const out = new Float32Array(d.length);
  let count = 0;
  for (let k = 0; k < placed.count; k++) {
    const o = k * DECOR_STRIDE;
    if (drop(d[o] ?? 0, d[o + 2] ?? 0)) continue;
    out.set(d.subarray(o, o + DECOR_STRIDE), count * DECOR_STRIDE);
    count++;
  }
  return count === placed.count ? placed : { count, data: out.slice(0, count * DECOR_STRIDE) };
}

/** Floats per yard tree spot (render/building-meshes.ts, `yardSpots`): the building's id, x, the ground under its lot, z, and the most metres a crown may reach. */
export const YARD_STRIDE = 5;

/**
 * The trees in the yards of the buildings whose spots `spots` holds, in
 * `YARD_STRIDE` floats each, every building's spots together (M5.5-09). Each
 * building takes one to `CANOPY_TREES.yard.most` of its spots, picked with
 * each tree's kind, height, turn and shade by dice from a hash of the seed
 * and its id: every player sees the same yard, the same each time it is
 * drawn, whatever else is on the map.
 */
export function yardTrees(seed: number, spots: Float32Array | null): { broadleaf: DecorInstances; conifer: DecorInstances } {
  const n = spots ? Math.floor(spots.length / YARD_STRIDE) : 0;
  const broadleaf = new Builder(n);
  const conifer = new Builder(n);
  const y = CANOPY_TREES.yard;
  for (let first = 0; spots && first < n; ) {
    const id = spots[first * YARD_STRIDE] ?? 0;
    let end = first + 1;
    while (end < n && spots[end * YARD_STRIDE] === id) end++;
    const roll = dice(cellHash(seed, id, 0, SALT_YARD));
    const count = Math.min(end - first, 1 + Math.floor(roll() * y.most));
    // The first `count` of the building's spots in an order shuffled by its dice.
    const order = Array.from({ length: end - first }, (_, k) => first + k);
    for (let k = order.length - 1; k > 0; k--) {
      const j = Math.floor(roll() * (k + 1));
      [order[k], order[j]] = [order[j] ?? 0, order[k] ?? 0];
    }
    for (const s of order.slice(0, count)) {
      const o = s * YARD_STRIDE;
      const isConifer = roll() < y.conifer;
      const height = (spots[o + 4] ?? 0) * (isConifer ? y.heightPerRadius.conifer : y.heightPerRadius.broadleaf) * (1 + y.spread * (2 * roll() - 1));
      (isConifer ? conifer : broadleaf).push(spots[o + 1] ?? 0, (spots[o + 2] ?? 0) - 0.3, spots[o + 3] ?? 0, height, roll() * 2 * Math.PI, roll());
    }
    first = end;
  }
  return { broadleaf: broadleaf.done(), conifer: conifer.done() };
}

/** `a` and `b` together, `a`'s instances first. */
export function joinInstances(a: DecorInstances, b: DecorInstances): DecorInstances {
  if (b.count === 0) return a;
  if (a.count === 0) return b;
  const data = new Float32Array((a.count + b.count) * DECOR_STRIDE);
  data.set(a.data.subarray(0, a.count * DECOR_STRIDE));
  data.set(b.data.subarray(0, b.count * DECOR_STRIDE), a.count * DECOR_STRIDE);
  return { count: a.count + b.count, data };
}
