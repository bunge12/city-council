// Ids pick individual colours and materials. At placement, nearby buildings
// also share a palette bias from the map seed and their lot centres (#859).
// Camera position and build order never enter that choice.

import { ROOF_MATERIALS, WALL_MATERIALS, type Palette, type RoofMaterial, type WallMaterial } from "../theme/theme";

/** A well-mixed 32-bit hash of a whole number, the same on every machine. */
export function hashId(id: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** A building's colours: wall, roof and trim as sRGB hex, and its materials packed as `packMaterials` packs them. */
export interface Tint {
  wall: number;
  roof: number;
  trim: number;
  material: number;
}

// A smooth field across several blocks. Rotate the 300 m grid away from
// the street axes and sample in world metres so chunk edges never enter it.
function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

function anchor(x: number, z: number, seed: number): number {
  return hashId(seed ^ Math.imul(x, 0x85ebca6b) ^ Math.imul(z, 0xc2b2ae35));
}

/** Keep 60% of each building's own sRGB colour. The four nearby anchors
 * pick from the same material family, so brick stays brick and single-colour
 * landmarks stay unchanged. Round only once, after interpolation. */
function localColour(base: number, colours: readonly number[], shift: number, a: number, b: number, c: number, d: number, u: number, v: number): number {
  if (colours.length < 2) return base;
  const pick = (h: number) => colours[(h >>> shift) % colours.length] ?? base;
  const nw = pick(a), ne = pick(b), sw = pick(c), se = pick(d);
  let result = 0;
  for (let bit = 0; bit <= 16; bit += 8) {
    const top = ((nw >>> bit) & 255) * (1 - u) + ((ne >>> bit) & 255) * u;
    const bottom = ((sw >>> bit) & 255) * (1 - u) + ((se >>> bit) & 255) * u;
    const local = top * (1 - v) + bottom * v;
    result |= Math.round(((base >>> bit) & 255) * 0.6 + local * 0.4) << bit;
  }
  return result;
}

/** Without a lot, return the individual palette picks before neighbourhood blending. */
export function tintFor(id: number, palette: Palette, lot?: { x: number; z: number }, seed = 0): Tint {
  const h = hashId(id);
  const m = materialsFor(id, palette);
  const bricks = palette.materials?.brick ?? [];
  const brick = m.wall === "brick" && bricks.length > 0;
  const walls = brick ? bricks : palette.wall;
  const wall = walls[(brick ? h >>> 5 : h) % walls.length] ?? 0;
  const roof = palette.roof[(h >>> 11) % palette.roof.length] ?? 0;
  const trim = palette.trim[(h >>> 21) % palette.trim.length] ?? 0;
  const material = packMaterials(m);
  if (!lot) return { wall, roof, trim, material };

  const x = (0.8 * lot.x + 0.6 * lot.z) / 300;
  const z = (0.8 * lot.z - 0.6 * lot.x) / 300;
  const i = Math.floor(x), j = Math.floor(z);
  const u = fade(x - i), v = fade(z - j);
  const a = anchor(i, j, seed), b = anchor(i + 1, j, seed);
  const c = anchor(i, j + 1, seed), d = anchor(i + 1, j + 1, seed);
  return {
    wall: localColour(wall, walls, 0, a, b, c, d, u, v),
    roof: localColour(roof, palette.roof, 11, a, b, c, d, u, v),
    trim: localColour(trim, palette.trim, 21, a, b, c, d, u, v),
    material,
  };
}

/** A building's materials (M5.5-12): what its walls and its pitched roofs are built of. */
export interface Materials {
  wall: WallMaterial;
  roof: RoofMaterial;
}

/** The index of the entry `k` in [0, 1) falls on, in weights that need not add to 1. */
function weighted(weights: readonly number[], k: number): number {
  const total = weights.reduce((a, b) => a + b, 0);
  let at = k * total;
  for (let i = 0; i < weights.length; i++) {
    at -= weights[i] ?? 0;
    if (at < 0) return i;
  }
  return weights.length - 1;
}

/**
 * The materials of building `id` (M5.5-12), by its palette's weights: siding, brick or stucco walls and shingled or
 * metal pitched roofs. The material hash uses the id alone, independently of colour, so two players,
 * and the same player after a reload, see the same house, and a house keeps its brick whatever model its variant
 * picks. A palette without materials gives siding and shingles, which only a house's surfaces draw (theme/model.ts,
 * `MATERIAL_CODES`).
 */
export function materialsFor(id: number, palette: Palette): Materials {
  const m = palette.materials;
  if (!m) return { wall: "siding", roof: "shingles" };
  const h = hashId(id ^ 0x27d4eb2f);
  const wall = WALL_MATERIALS[weighted(WALL_MATERIALS.map((k) => m.walls[k]), (h & 0xffff) / 0x10000)] ?? "siding";
  const roof = ROOF_MATERIALS[weighted(ROOF_MATERIALS.map((k) => m.roofs[k]), (h >>> 16) / 0x10000)] ?? "shingles";
  return { wall, roof };
}

/** Materials as one whole number for the shader: the wall's index plus `WALL_MATERIALS.length` times the roof's. */
export function packMaterials(m: Materials): number {
  return WALL_MATERIALS.indexOf(m.wall) + WALL_MATERIALS.length * ROOF_MATERIALS.indexOf(m.roof);
}

/** How many packed materials there are: `packMaterials` is below it. */
export const MATERIAL_PACKS = WALL_MATERIALS.length * ROOF_MATERIALS.length;

/** How many window styles a facade comes in, and how many glass seeds each: a building's look is one of `STYLES * SEEDS`. */
export const STYLES = 4;
export const SEEDS = 7;
/** Looks a building can have. A look fits in a byte beside the facade's kind (building-lod.ts, `mergeModels`). */
export const LOOKS = STYLES * SEEDS;

/**
 * Building `id`'s look (issue #137): the shape of its windows, `look %
 * STYLES`, and the seed its panes vary by and its glass tint is picked
 * with, `floor(look / STYLES)`. From the id alone, hashed separately from the colours,
 * so a look does not go with a wall colour. The seed
 * is the index of its glass tint in the theme's `glassTints`, one for each
 * seed, so a palette's `glass` lists the seeds its buildings may take
 * (M5.5-12): offices and shops dark green and blue glass, homes lighter.
 */
export function lookFor(id: number, palette?: Palette): number {
  const h = hashId(id ^ 0x5bd1e995);
  const glass = palette?.glass;
  if (!glass || glass.length === 0) return h % LOOKS;
  const seed = glass[Math.floor(h / STYLES) % glass.length] ?? 0;
  return (h % STYLES) + STYLES * (seed % SEEDS);
}
