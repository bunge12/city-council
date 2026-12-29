// The ground's cover (M5.5-08): at Balanced and High the terrain material
// draws open ground as sand at the shore, meadow on flat ground, scrub on
// gentle slopes and rock on steep ones, picked from the terrain's own data
// (the height above the water, the slope, and the distance to the water)
// and blended at the edges, which noise breaks up. Low keeps the height and
// slope colours it had (terrain-material.ts).
//
// The rule is written once, over `CoverOps`, so the same code gives the
// shader its nodes and the tests their numbers. The distance to the water is
// worked out once per map, on the height samples, into a texture.
//
// Whether the cover is drawn is a uniform, so a preset switch changes no
// shader: at Low the shader skips the cover's branch.

import { Fn, If, cameraPosition, clamp, float, mix, normalWorld, positionWorld, smoothstep, texture, uniform, vec2, vec3 } from "three/tsl";
import { Color, DataTexture, LinearFilter, RedFormat, UnsignedByteType, type Node } from "three/webgpu";
import type { Terrain } from "@city-council/sim";
import { GROUND_COVER } from "./config";
import { tableNoise } from "./noise";

/** The arithmetic the cover's rule needs, on numbers or on shader nodes. */
export interface CoverOps<T> {
  k(n: number): T;
  add(a: T, b: T): T;
  mul(a: T, b: T): T;
  /** 1 - a. */
  not(a: T): T;
  /** 0 at or below `from`, 1 at or above `to`, smooth between. */
  smoothstep(from: number, to: number, x: T): T;
}

/** How much of each cover lies over the meadow, each from 0 to 1, applied in this order: scrub, then sand, then rock. */
export interface CoverWeights<T> {
  scrub: T;
  sand: T;
  rock: T;
}

/** The figures the rule reads: `GROUND_COVER`, or a test's own. */
export type CoverRule = Pick<typeof GROUND_COVER, "scrub" | "rock" | "sand" | "jitter">;

/**
 * The cover at a point: `above` is metres over the water, `up` the up part
 * of the ground's normal (1 flat), `shore` metres to the nearest water, and
 * `jitter` from -1 to 1 moves every edge a little, from noise; 0 leaves
 * them where the rule puts them.
 */
export function coverWeights<T>(o: CoverOps<T>, above: T, up: T, shore: T, jitter: T, rule: CoverRule = GROUND_COVER): CoverWeights<T> {
  const slope = o.add(up, o.mul(jitter, o.k(rule.jitter.slope)));
  const reach = o.add(shore, o.mul(jitter, o.k(rule.jitter.shore)));
  const scrub = o.not(o.smoothstep(rule.scrub.from, rule.scrub.to, slope));
  const rock = o.not(o.smoothstep(rule.rock.from, rule.rock.to, slope));
  const sand = o.mul(o.not(o.smoothstep(rule.sand.from, rule.sand.to, reach)), o.not(o.smoothstep(rule.sand.topFrom, rule.sand.topTo, above)));
  return { scrub, sand, rock };
}

/** Tint within each cover, leaving the noisy boundaries and the cover shares alone.
 * Use the edge vertex's surface height on skirts, just as for the cover itself. */
export function coverTones<T>(o: CoverOps<T>, above: T) {
  const t = GROUND_COVER.tones;
  return {
    wet: o.not(o.smoothstep(0, t.wetSandTop, above)),
    lowland: o.not(o.smoothstep(0, t.lowlandTop, above)),
    dry: o.smoothstep(t.dryFrom, t.dryTo, above),
  };
}

/** `CoverOps` on numbers. */
export const NUMBER_OPS: CoverOps<number> = {
  k: (n) => n,
  add: (a, b) => a + b,
  mul: (a, b) => a * b,
  not: (a) => 1 - a,
  smoothstep(from, to, x) {
    const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
    return t * t * (3 - 2 * t);
  },
};

/** `CoverOps` on shader nodes. */
const NODE_OPS: CoverOps<Node<"float">> = {
  k: (n) => float(n),
  add: (a, b) => a.add(b),
  mul: (a, b) => a.mul(b),
  not: (a) => float(1).sub(a),
  smoothstep: (from, to, x) => smoothstep(from, to, x),
};

export type Cover = "sand" | "meadow" | "scrub" | "rock";

/** Each cover's share of the colour drawn, from the weights as the material lays them over the meadow. They sum to 1. */
export function coverShares(w: CoverWeights<number>): Record<Cover, number> {
  const rock = w.rock;
  const sand = w.sand * (1 - rock);
  const scrub = w.scrub * (1 - w.sand) * (1 - rock);
  return { rock, sand, scrub, meadow: 1 - rock - sand - scrub };
}

/** The cover that makes up most of the colour drawn at a point, with no noise. */
export function coverAt(above: number, up: number, shore: number, rule: CoverRule = GROUND_COVER): Cover {
  const shares = coverShares(coverWeights(NUMBER_OPS, above, up, shore, 0, rule));
  let best: Cover = "meadow";
  for (const c of ["sand", "scrub", "rock"] as const) if (shares[c] > shares[best]) best = c;
  return best;
}

/**
 * Metres from each height sample to the nearest sample under the water, 0
 * on the water, to at most `reach`: a two-pass chamfer distance, with steps
 * of 1 along the grid and 1.4 across, in samples, times the spacing.
 */
export function shoreDistances(terrain: Terrain, reach: number = GROUND_COVER.shoreReach): Float32Array {
  const n = terrain.samples;
  const far = reach / terrain.spacing + 2;
  const d = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) d[k] = (terrain.heights[k] ?? 0) <= terrain.waterLevel ? 0 : far;
  const diag = Math.SQRT2;
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= n || j >= n ? far : (d[j * n + i] ?? far));
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const v = d[k] ?? far;
      if (v === 0) continue;
      d[k] = Math.min(v, at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + diag, at(i + 1, j - 1) + diag);
    }
  }
  for (let j = n - 1; j >= 0; j--) {
    for (let i = n - 1; i >= 0; i--) {
      const k = j * n + i;
      const v = d[k] ?? far;
      if (v === 0) continue;
      d[k] = Math.min(v, at(i + 1, j) + 1, at(i, j + 1) + 1, at(i + 1, j + 1) + diag, at(i - 1, j + 1) + diag);
    }
  }
  for (let k = 0; k < n * n; k++) d[k] = Math.min(reach, (d[k] ?? far) * terrain.spacing);
  return d;
}

/** The distance to the water as a one-channel texture, one texel per height sample, filtered: 0 is the water, 255 `reach` or more. */
export function shoreTexture(terrain: Terrain, reach: number = GROUND_COVER.shoreReach): DataTexture {
  const d = shoreDistances(terrain, reach);
  const data = new Uint8Array(d.length);
  for (let k = 0; k < d.length; k++) data[k] = Math.round(((d[k] ?? reach) / reach) * 255);
  const t = new DataTexture(data, terrain.samples, terrain.samples, RedFormat, UnsignedByteType);
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
}

/** 1 while the cover is drawn, 0 while the terrain keeps Low's colours. A uniform: a switch changes no shader. */
const coverOn = uniform(0);

/** Draws the ground's cover, or Low's colours. */
export function setGroundCover(on: boolean): void {
  coverOn.value = on ? 1 : 0;
}

/** Whether the ground's cover is drawn now. */
export function groundCover(): boolean {
  return coverOn.value === 1;
}

/** A colour as a vec3 node, in the linear working space. */
function rgb(hex: number): Node<"vec3"> {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
}

/**
 * The terrain's land colour: `low` as it is at Low, or, while the cover is
 * drawn, the cover at this fragment. `above` is the surface's height over the
 * water; `upland` and `snow` are how much of each Low lays over its land,
 * which the cover keeps, over the meadow and over everything.
 */
export function coverColour(terrain: Terrain, low: Node<"vec3">, above: Node<"float">, wetSand: Node<"vec3">, upland: { colour: Node<"vec3">; amount: Node<"float"> }, snow: { colour: Node<"vec3">; amount: Node<"float"> }): { colour: Node<"vec3">; dispose: () => void } {
  const map = shoreTexture(terrain);
  const n = terrain.samples;
  const c = GROUND_COVER.colours;
  const colour = Fn(() => {
    const land = vec3(low).toVar();
    If(coverOn.greaterThan(0.5), () => {
      const xz = vec2(positionWorld.x, positionWorld.z);
      // Sample (i, j) sits at world (i * spacing, j * spacing), the centre of texel (i, j).
      // Level 0: the map has no mips, and the branch then needs no derivatives.
      const shore = texture(map, xz.div(terrain.spacing).add(0.5).div(n)).level(float(0)).r.mul(GROUND_COVER.shoreReach);
      const up = clamp(normalWorld.y, 0, 1);
      const broad = tableNoise(xz.div(GROUND_COVER.patchMetres));
      const fine = tableNoise(xz.div(GROUND_COVER.detailMetres).add(vec2(37, 11)));
      const detail = float(1).sub(smoothstep(GROUND_COVER.detailFade.from, GROUND_COVER.detailFade.to, cameraPosition.distance(positionWorld)));
      // The edges move by the broad noise, and by the fine one near the camera.
      const jitter = broad.x.sub(0.5).mul(1.4).add(fine.y.sub(0.5).mul(detail).mul(0.8));
      const w = coverWeights(NODE_OPS, above, up, shore, jitter);
      const tone = coverTones(NODE_OPS, above);
      let meadow = mix(rgb(c.meadow), rgb(c.meadowDry), smoothstep(0.35, 0.75, broad.z));
      meadow = mix(meadow, rgb(c.meadowDry), fine.x.sub(0.5).mul(detail).mul(0.5).max(0));
      meadow = mix(meadow, rgb(c.meadowDamp), tone.lowland.mul(0.38));
      meadow = mix(meadow, upland.colour, upland.amount);
      const bushes = mix(rgb(c.scrub), rgb(c.scrubDark), fine.z.mul(detail).add(broad.w.mul(0.5)).min(1));
      // The normal already selects scrub on sloping land and rock on cliffs.
      const scrub = mix(bushes, rgb(c.scrubDry), tone.dry.mul(0.42));
      const sand = mix(rgb(c.sand), wetSand, tone.wet);
      const rock = mix(rgb(c.rockDark), rgb(c.rock), fine.w.mul(detail).add(broad.y.mul(0.6)).min(1));
      const ground = mix(mix(mix(meadow, scrub, w.scrub), sand, w.sand), rock.mul(float(1).sub(tone.lowland.mul(0.18))), w.rock);
      land.assign(mix(ground, snow.colour, snow.amount));
    });
    return land;
  })();
  return { colour, dispose: () => map.dispose() };
}
