// A building's colours (issue M2-12, PRD "Art direction"): one wall, one
// roof and one trim colour from its type's palette, picked by its id and
// nothing else. Two players, and the same player after a reload, see the
// same building in the same colours. Nothing here may draw a random number:
// Math.random would give every page its own street.
//
// Ids are reused, so a new building on an old id takes the old colours.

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

/**
 * The wall, roof and trim colours of building `id`, as sRGB hex, from `palette`, and its materials
 * (`materialsFor`). A brick wall takes one of the palette's brick reds in place of a wall colour, so a
 * brick house is red at every preset and from every distance; the others keep the wall colour (M5.5-12).
 */
export function tintFor(id: number, palette: Palette): Tint {
  const h = hashId(id);
  // Each surface takes its pick from other bits, so the three do not move together.
  const m = materialsFor(id, palette);
  const bricks = palette.materials?.brick ?? [];
  const wall = m.wall === "brick" && bricks.length > 0 ? (bricks[(h >>> 5) % bricks.length] ?? 0) : (palette.wall[h % palette.wall.length] ?? 0);
  const roof = palette.roof[(h >>> 11) % palette.roof.length] ?? 0;
  const trim = palette.trim[(h >>> 21) % palette.trim.length] ?? 0;
  return { wall, roof, trim, material: packMaterials(m) };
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
 * metal pitched roofs. From a hash of the id alone, as its colours are, and hashed apart from them, so two players,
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
 * with, `floor(look / STYLES)`. From the id alone, as its colours are, but
 * hashed apart from them, so a look does not go with a wall colour. The seed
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
