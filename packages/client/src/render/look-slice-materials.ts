// The vertical slice's surfaces (M5.5-02, #655; look-slice.ts says what the
// slice is and how it goes away): the glass, roofs, cladding and paint of
// buildings, and the slice's muted greens. Only used with `?look=slice`. Its
// asphalt, sidewalk flags and worn paint moved to road-materials.ts, which
// draws every road at Balanced and High (M5.5-07), and its lawns to the
// buildings' material, which draws every lot's ground (M5.5-09).
//
// Its curtain walls, ported from Slop New York, moved to facades.ts, which
// draws every building's walls at Balanced and High (M5.5-11). Its house
// cladding and shingles moved to building-materials.ts, which draws every
// house's walls and pitched roof at Balanced and High (M5.5-12). Its car
// paint moved to car-meshes.ts, which paints every car, parked or driving,
// at Balanced and High (M5.5-10).

import { float, mix, normalWorld, positionWorld, select, vec3 } from "three/tsl";
import { type Node } from "three/webgpu";
import { tableNoise } from "./noise";

type F = Node<"float">;
type V3 = Node<"vec3">;

/** What a slice surface comes to: its colour, and how rough and how metal it is. */
export interface SliceSurface {
  colour: V3;
  roughness: F;
  metalness: F;
}

/**
 * Grass, scrub and leaves under the slice's light: the M2 palette's greens are made for flat light, and under the
 * sun and the sky they read as lime. Moved a quarter of the way to their own grey, a little darker, with meadow
 * patches tens of metres across and a fine mottle.
 */
export function natural(c: V3, mottle = true): V3 {
  const grey = c.r.mul(0.2126).add(c.g.mul(0.7152)).add(c.b.mul(0.0722));
  const muted = mix(vec3(grey, grey, grey), c, 0.72).mul(0.86);
  if (!mottle) return muted;
  const patches = tableNoise(positionWorld.xz.mul(0.025).add(9)).x.mul(0.6).add(tableNoise(positionWorld.xz.mul(0.11)).y.mul(0.4));
  const fine = tableNoise(positionWorld.xz.mul(1.7)).z;
  return muted.mul(float(0.84).add(patches.mul(0.28)).add(fine.sub(0.5).mul(0.08))).mul(mix(vec3(1, 1, 1), vec3(1.06, 1, 0.88), patches));
}

/**
 * A building's surface with the slice on. `surface` is the vertex's `SURFACE` and `colour` what the pattern made of
 * it (linear). Flat roofs get gravel; pitched roofs keep their colour. Walls are the
 * facade shaders' (facades.ts, M5.5-11), the lot's ground the buildings' material's (M5.5-09), and a house's
 * cladding and pitched roof and a factory's metal the materials' (building-materials.ts, M5.5-12): the caller keeps
 * them.
 */
export function buildingSurface(surface: F, colour: V3): SliceSurface {
  const wp = positionWorld;
  const n = normalWorld;
  // Roofs: gravel on a flat roof.
  const flat = n.y.greaterThan(0.9);
  const gravel = colour.mul(float(0.85).add(tableNoise(wp.xz.mul(6)).y.mul(0.25)).add(tableNoise(wp.xz.mul(0.6)).z.mul(0.1)));
  const roof = select(flat, gravel, colour);

  const is = (k: number) => surface.greaterThan(k - 0.5).and(surface.lessThan(k + 0.5));
  const out: V3 = select(is(1), roof, colour) as unknown as V3;

  let roughness: F = float(0.85);
  roughness = select(is(1), select(flat, float(0.8), float(0.88)), roughness) as unknown as F;
  roughness = select(is(2), float(0.6), roughness) as unknown as F;
  roughness = select(is(3), float(0.1), roughness) as unknown as F;
  let metalness: F = float(0);
  metalness = select(is(3), float(0.8), metalness) as unknown as F;
  return { colour: out, roughness, metalness };
}
