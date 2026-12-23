// Flat roofs at Balanced and High (M5.5-13, `flatRoofs` in VISUAL_FEATURES,
// `BUILDING_PARTS.roofs` in the render config): tan gravel with its grain, a
// white membrane laid in sheets with a darker line at each seam, or dark tar
// with smoother patches, in place of the roof tint. Which one, and its
// colour, is each building's by a hash of its id and its family's weights in
// the theme's `roofs` (palettes.json), worked out once on the CPU and carried
// in the building's tint as a whole number (`roofCode`).
//
// A uniform switches them, as the facades' does (facades.ts): the building
// shader holds the roofs' branch and skips it while they are off, so a
// preset switch compiles no building shader, and Low's Lambert shader leaves
// it out (materials.ts, `physicalOnly`). Every screen derivative is taken
// before the branch. The far forms (building-lod.ts) draw each finish's own
// colour and finish without its pattern (`farRoofLook`), so a roof keeps its
// colour as the camera pulls back past the full form.
//
// The gravel is the vertical slice's (M5.5-02),
// which drew it on every flat roof with `?look=slice`.

import { Fn, If, abs, clamp, float, fract, fwidth, max, mix, normalWorld, select, smoothstep, uniform, vec2, vec3 } from "three/tsl";
import { Color, type Node } from "three/webgpu";
import { BUILDING_PARTS } from "./config";
import { hashId } from "./building-tint";
import { physicalOnly } from "./materials";
import { gridLineD, tableNoise } from "./noise";
import type { RoofFinish, Theme } from "../theme/theme";

type F = Node<"float">;
type V2 = Node<"vec2">;
type V3 = Node<"vec3">;

/** 1 while the flat roofs take their finishes, 0 while they keep the roof tint. A uniform: a switch changes no shader. */
const roofsOn = uniform(0);

/** Draws the flat roofs' finishes, or the roof tint. */
export function setRoofs(on: boolean): void {
  roofsOn.value = on ? 1 : 0;
}

/** Whether the flat roofs' finishes draw now. */
export function roofsNow(): boolean {
  return roofsOn.value === 1;
}

/** Salt for the roof's pick, so it does not go with the building's colours or its look (building-tint.ts). */
const SALT = 0x2f8b_1d35;

/**
 * Building `id`'s roof code: 0 to keep its roof tint, as a type whose family the theme's `roofs` leaves out does, or 1
 * plus its entry in `theme.roofs.finishes`, picked by its family's weights and a hash of its id.
 */
export function roofCode(theme: Theme, typeId: string, id: number): number {
  const weights = theme.roofs.weights(typeId);
  if (!weights) return 0;
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (!(total > 0)) return 0;
  let left = (hashId(id ^ SALT) / 4294967296) * total;
  for (let k = 0; k < weights.length; k++) {
    left -= weights[k] ?? 0;
    if (left < 0) return k + 1;
  }
  return weights.length;
}

function lin(hex: number): V3 {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
}

/** What a surface comes to: its colour, linear, and how rough and how metal it is. */
export interface RoofSurface {
  colour: V3;
  roughness: F;
  metalness: F;
}

/**
 * `base`, or where `flat` is true and the roofs are on, the finish of roof code `code` (`roofCode`, a whole number
 * read per vertex) at `lot`, the fragment's place on its lot in metres, dulled by `dull` for a building out of use.
 * In the physically based shader only.
 */
export function flatRoofLook(theme: Theme, code: F, flat: Node<"bool">, lot: V2, seed: F, trim: V3, base: RoofSurface, dull: (colour: V3) => V3 = (c) => c): RoofSurface {
  const finishes = theme.roofs.finishes;
  if (finishes.length === 0) return base;
  const R = BUILDING_PARTS.roofs;
  const whole = code.add(0.5).floor();
  const on = roofsOn.greaterThan(0.5).and(flat).and(whole.greaterThan(0.5));
  /** One figure of the entry `whole` names, by `pick`. */
  const entry = <T extends F | V3>(pick: (f: RoofFinish) => T): T => {
    let out = pick(finishes[0] as RoofFinish);
    for (let k = 1; k < finishes.length; k++) out = select(whole.greaterThan(k + 0.5), pick(finishes[k] as RoofFinish), out) as unknown as T;
    return out;
  };
  const KIND = { gravel: 0, membrane: 1, tar: 2 } as const;
  // Before the branch: metres a pixel covers, and the seams' screen derivative.
  const px = fwidth(lot.x).add(fwidth(lot.y));
  const dx = fwidth(lot.x);
  const colour = Fn(() => {
    const out = vec3(base.colour).toVar();
    If(on, () => {
      const tint = entry((f) => lin(f.colour));
      const kind = entry((f) => float(KIND[f.kind]));
      // Gravel: a grain that settles to its mean under two pixels a stone, over a coarser mottle.
      const G = R.gravel;
      const grainOn = clamp(float(1).sub(px.mul(2 / G.grainMetres)), 0, 1);
      const grain = tableNoise(lot.mul(1 / G.grainMetres)).y.sub(0.5).mul(G.grain).mul(grainOn);
      const mottle = tableNoise(lot.mul(1 / G.mottleMetres)).z.sub(0.5).mul(G.mottle);
      const gravel = tint.mul(float(1).add(grain).add(mottle));
      // Membrane: sheets across the lot, a darker line at each seam, and broad stains.
      const M = R.membrane;
      const seam = gridLineD(lot.x, dx, M.sheetMetres, M.seam);
      const stain = smoothstep(0.45, 0.8, tableNoise(lot.mul(1 / M.stainMetres)).x).mul(M.stain);
      const membrane = tint.mul(float(1).sub(seam.mul(M.seamDark)).sub(stain));
      // Tar: patches laid over it, a little darker.
      const T = R.tar;
      const patch = smoothstep(0.55, 0.62, tableNoise(lot.mul(1 / T.patchMetres)).w);
      const tar = tint.mul(float(1).sub(patch.mul(T.patch)));
      const surface = select(kind.lessThan(0.5), gravel, select(kind.lessThan(1.5), membrane, tar));
      // A rectangular repair on some roofs. Place it in lot metres with the
      // building's existing seed. Filter both edges of the trim together.
      const P = R.repair;
      const pick = fract(vec2(0.137, 0.319).mul(seed));
      const offset = abs(lot.sub(pick.sub(0.5).mul(12)));
      const edge = max(offset.x.sub(P.halfWidth), offset.y.sub(P.halfDepth));
      const aa = max(px.mul(0.5), 0.001);
      const sheet = smoothstep(aa.negate(), aa, edge.negate());
      const inside = smoothstep(aa.negate(), aa, edge.negate().sub(P.flashing));
      const visible = float(1).sub(smoothstep(P.fadeStart, P.fadeEnd, px)).mul(select(pick.x.lessThan(0.6), 1, 0));
      const repaired = surface.mul(float(1).sub(inside.mul(visible).mul(0.22)));
      out.assign(dull(mix(repaired, trim, sheet.sub(inside).mul(visible).mul(0.7))));
    });
    return out;
  })() as unknown as V3;
  return {
    colour: physicalOnly(base.colour, colour),
    roughness: physicalOnly(base.roughness, select(on, entry((f) => float(f.roughness)), base.roughness)),
    metalness: physicalOnly(base.metalness, select(on, entry((f) => float(f.metalness)), base.metalness)),
  };
}

/**
 * The far forms' flat roofs: `base`, or where `flat` is true and the roofs are on, the colour, roughness and metalness
 * of roof code `code`'s finish, without its grain, seams or patches, which shrink under a pixel there and average to
 * about the finish's colour. Dulled by `dull`. In the physically based shader only.
 */
export function farRoofLook(theme: Theme, code: F, flat: Node<"bool">, base: RoofSurface, dull: (colour: V3) => V3 = (c) => c): RoofSurface {
  const finishes = theme.roofs.finishes;
  if (finishes.length === 0) return base;
  const whole = code.add(0.5).floor();
  const on = roofsOn.greaterThan(0.5).and(flat).and(whole.greaterThan(0.5));
  const entry = <T extends F | V3>(pick: (f: RoofFinish) => T): T => {
    let out = pick(finishes[0] as RoofFinish);
    for (let k = 1; k < finishes.length; k++) out = select(whole.greaterThan(k + 0.5), pick(finishes[k] as RoofFinish), out) as unknown as T;
    return out;
  };
  return {
    colour: physicalOnly(base.colour, select(on, dull(entry((f) => lin(f.colour))), base.colour)),
    roughness: physicalOnly(base.roughness, select(on, entry((f) => float(f.roughness)), base.roughness)),
    metalness: physicalOnly(base.metalness, select(on, entry((f) => float(f.metalness)), base.metalness)),
  };
}

/** True where a fragment faces up: a flat roof and not a pitched one. */
export function facesUp(): Node<"bool"> {
  return normalWorld.y.greaterThan(0.9);
}
