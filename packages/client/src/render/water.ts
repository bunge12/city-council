// The water (M5.5-06, #659): the plane at the map's water level, drawn at
// each preset as `VISUAL_FEATURES` says. Low keeps the flat, see-through
// water it always had. Balanced and High draw the water material: tinted by
// how deep the water is over the terrain, clearer and lighter where it meets
// the shore, its slopes from a wind-wave texture that become roughness where
// they are too small for a pixel, and its metalness carrying the water's
// Fresnel, so it reflects the sky's environment, the sun's glint and, at
// High on WebGPU, the reflections (pipeline.ts) more at a glance than
// straight down. Balanced has a small ripple on a still surface, High
// (`waves`, WebGPU only) four layers of wind waves. Both move with the
// motion clock (motion-clock.ts) through `waterTime`, which the view sets
// each frame. The wake round each bridge pier that stands in water is drawn
// by the road layer, with `createWakeMaterial`.
//
// Each preset's water is a mesh of its own on one plane, and the one the
// preset draws is shown. The others stay in the scene hidden, so the
// stand-in the lighting and the pipeline compile a switch's shaders on
// (lighting.ts) builds theirs too, and the switch to High finds its waves
// compiled. The underground view (M5-09) shows Low's water at every preset:
// the water material writes depth, which would hide a tunnel under a river.
//
// The depth comes from a texture of the terrain's heights, one texel per
// height sample, filtered as the terrain's own mesh interpolates them. Where
// the bed is within `WATER.clearTo` metres of the surface, the water lets it
// show through.
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/tsl-materials.js, its wave texture and createWaterMaterial, MIT License,
// Copyright (c) 2026 Mr.doob (the notice is in slop-newyork-license.txt). Changed: the
// colour by depth from our terrain, the see-through shallows and the shore
// band in place of its sediment noise and park ponds; the wind patches read
// from the wave texture rather than a noise function; no night reflections;
// the motion clock in place of three.js's timer; every figure in `WATER`.

import { Fn, cameraPosition, cameraViewMatrix, clamp, dot, float, max, mix, normalize, positionWorld, pow, smoothstep, texture, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import { Color, DataTexture, DataUtils, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, PlaneGeometry, RGBAFormat, RedFormat, RepeatWrapping, type Node, type Texture } from "three/webgpu";
import { mapSize, type Terrain } from "@city-council/sim";
import { MATERIALS, WATER, featureOn, type Backend, type Preset } from "./config";
import { litMaterial, setFinish, setSurface, type LitMaterial } from "./materials";

/** The motion clock's seconds, as the water and its wakes read them. The view sets it each frame. */
export const waterTime = uniform(0);

/** Which water a preset draws: Low's flat water, Balanced's ripple, or High's waves. */
export type WaterLook = "flat" | "ripple" | "waves";

/** The water `preset` draws on `backend`. */
export function waterLookFor(preset: Preset, backend: Backend): WaterLook {
  if (!featureOn("waterMaterial", preset, backend)) return "flat";
  return featureOn("waves", preset, backend) ? "waves" : "ripple";
}

/** A deterministic generator of numbers in [0, 1), so the waves are the same on every page (mulberry32, as Slop New York's random.js). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** An in-place 2D inverse FFT, unnormalised, of a square of side `n`, a power of two, on separate real and imaginary arrays. */
function inverseFft2d(re: Float64Array, im: Float64Array, n: number): void {
  const ar = new Float64Array(n);
  const ai = new Float64Array(n);
  const fft = (): void => {
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const tr = ar[i] ?? 0;
        ar[i] = ar[j] ?? 0;
        ar[j] = tr;
        const ti = ai[i] ?? 0;
        ai[i] = ai[j] ?? 0;
        ai[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const wr = Math.cos((2 * Math.PI) / len);
      const wi = Math.sin((2 * Math.PI) / len);
      for (let i = 0; i < n; i += len) {
        let cr = 1;
        let ci = 0;
        for (let k = 0; k < half; k++) {
          const a = i + k;
          const b = a + half;
          const br = ar[b] ?? 0;
          const bi = ai[b] ?? 0;
          const tr = br * cr - bi * ci;
          const ti = br * ci + bi * cr;
          ar[b] = (ar[a] ?? 0) - tr;
          ai[b] = (ai[a] ?? 0) - ti;
          ar[a] = (ar[a] ?? 0) + tr;
          ai[a] = (ai[a] ?? 0) + ti;
          const next = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = next;
        }
      }
    }
  };
  // Rows, then columns.
  for (let pass = 0; pass < 2; pass++) {
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const k = pass === 0 ? r * n + c : c * n + r;
        ar[c] = re[k] ?? 0;
        ai[c] = im[k] ?? 0;
      }
      fft();
      for (let c = 0; c < n; c++) {
        const k = pass === 0 ? r * n + c : c * n + r;
        re[k] = ar[c] ?? 0;
        im[k] = ai[c] ?? 0;
      }
    }
  }
}

/** The wave field's levels: the full-size one first, then each half the size of the last, down to one texel. Four numbers a texel. */
export interface WaveLevels {
  size: number;
  levels: Float32Array[];
}

/**
 * The wind-sea texture's levels, made on the CPU (Slop New York's
 * getWaterWaveTexture): a random-phase wind-wave spectrum, falling as k^-4
 * above its peak and spread mostly along the wind, inverse-transformed to
 * heights and slopes that tile. Each texel holds the slope across and along
 * (unit RMS), the squared slope, and the height (unit RMS). Each level is
 * the mean of the four texels under it, so a sample over a pixel's footprint
 * gives the mean slope and the mean squared slope, whose difference is the
 * variance of the waves too small to see.
 */
export function waveLevels(t: { size: number; peak: number; cut: number; wind: number; seed: number } = WATER.texture): WaveLevels {
  const n = t.size;
  const size = n * n;
  const rand = mulberry32(t.seed);
  const gRe = new Float64Array(size);
  const gIm = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    // Complex Gaussian white noise (Box-Muller).
    const r = Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-9)));
    const a = 2 * Math.PI * rand();
    gRe[i] = r * Math.cos(a);
    gIm[i] = r * Math.sin(a);
  }
  // The slopes packed as dh/du + i dh/dv, and the heights.
  const sRe = new Float64Array(size);
  const sIm = new Float64Array(size);
  const hRe = new Float64Array(size);
  const hIm = new Float64Array(size);
  const windU = Math.cos(t.wind);
  const windV = Math.sin(t.wind);
  for (let y = 0; y < n; y++) {
    const ky = y < n / 2 ? y : y - n;
    for (let x = 0; x < n; x++) {
      const kx = x < n / 2 ? x : x - n;
      const k = Math.hypot(kx, ky);
      if (k < 1 || k > n / 2 - 2) continue;
      const c = (kx * windU + ky * windV) / k;
      // Mostly along the wind, with some cross-sea.
      const spread = 0.22 + c * c;
      const amp = Math.sqrt(spread * Math.exp(-1.25 * (t.peak / k) ** 2 - (k / t.cut) ** 2)) / (k * k);
      const i = y * n + x;
      // The index of -k: H(-k) = conj(H(k)) keeps both fields real.
      const m = ((n - y) % n) * n + ((n - x) % n);
      const aRe = ((gRe[i] ?? 0) + (gRe[m] ?? 0)) * amp;
      const aIm = ((gIm[i] ?? 0) - (gIm[m] ?? 0)) * amp;
      hRe[i] = aRe;
      hIm[i] = aIm;
      sRe[i] = -kx * aIm - ky * aRe;
      sIm[i] = kx * aRe - ky * aIm;
    }
  }
  inverseFft2d(sRe, sIm, n);
  inverseFft2d(hRe, hIm, n);
  let s2 = 0;
  let h2 = 0;
  for (let i = 0; i < size; i++) {
    s2 += (sRe[i] ?? 0) ** 2 + (sIm[i] ?? 0) ** 2;
    h2 += (hRe[i] ?? 0) ** 2;
  }
  const sNorm = 1 / Math.sqrt(s2 / size);
  const hNorm = 1 / Math.sqrt(h2 / size);
  let level = new Float32Array(size * 4);
  for (let i = 0; i < size; i++) {
    const sx = (sRe[i] ?? 0) * sNorm;
    const sy = (sIm[i] ?? 0) * sNorm;
    level[i * 4] = sx;
    level[i * 4 + 1] = sy;
    level[i * 4 + 2] = sx * sx + sy * sy;
    level[i * 4 + 3] = (hRe[i] ?? 0) * hNorm;
  }
  const levels = [level];
  for (let w = n; w > 1; w >>= 1) {
    const h = w >> 1;
    const next = new Float32Array(h * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < h; x++) {
        for (let c = 0; c < 4; c++) {
          const a = (2 * y * w + 2 * x) * 4 + c;
          next[(y * h + x) * 4 + c] = 0.25 * ((level[a] ?? 0) + (level[a + 4] ?? 0) + (level[a + w * 4] ?? 0) + (level[a + w * 4 + 4] ?? 0));
        }
      }
    }
    levels.push(next);
    level = next;
  }
  return { size: n, levels };
}

/** The wave texture, made the first time a water material needs it and kept for the page: it is the same for every map. */
let waves: DataTexture | null = null;

/** The wind-sea texture, half floats with its own mipmaps (`waveLevels`), repeating. */
export function waveTexture(): Texture {
  if (waves) return waves;
  const { size, levels } = waveLevels();
  const mipmaps = levels.map((level, k) => {
    const data = new Uint16Array(level.length);
    for (let i = 0; i < level.length; i++) data[i] = DataUtils.toHalfFloat(level[i] ?? 0);
    const w = Math.max(1, size >> k);
    return { data, width: w, height: w };
  });
  const first = mipmaps[0];
  if (!first) throw new Error("the wave texture has no levels");
  const t = new DataTexture(first.data, size, size, RGBAFormat, HalfFloatType);
  t.mipmaps = mipmaps as unknown as typeof t.mipmaps;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = false;
  t.anisotropy = 8;
  t.needsUpdate = true;
  waves = t;
  return t;
}

/** The water's depth at each height sample, metres, negative above the water, clamped to `WATER.depthRange`. */
export function waterDepths(terrain: Pick<Terrain, "samples" | "heights" | "waterLevel">): Float32Array {
  const n = terrain.samples;
  const { above, below } = WATER.depthRange;
  const out = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) out[k] = Math.min(below, Math.max(above, terrain.waterLevel - (terrain.heights[k] ?? 0)));
  return out;
}

/** `waterDepths` as a one-channel half float texture, one texel per height sample, filtered linearly as the terrain's mesh is. */
export function depthTexture(terrain: Terrain): DataTexture {
  const depths = waterDepths(terrain);
  const data = new Uint16Array(depths.length);
  for (let k = 0; k < depths.length; k++) data[k] = DataUtils.toHalfFloat(depths[k] ?? 0);
  const t = new DataTexture(data, terrain.samples, terrain.samples, RedFormat, HalfFloatType);
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  t.flipY = false;
  // Two bytes a texel: a row of an odd number of samples is not a multiple of four bytes.
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

/** A colour from the config as a vec3 node, linear. */
function rgb(hex: number): Node<"vec3"> {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
}

type Layer = readonly [number, number, number];
interface WaveSettings {
  layers: readonly Layer[];
  speed: number;
  energy: readonly [number, number];
}

/**
 * The water's waves at this pixel, as Slop New York's: vec4 of the mean
 * slope across and along, the variance of the slopes too small to see, and
 * the crests' height. The layers drift with the wind at about their own
 * waves' speed, and their energy swells in patches that drift too.
 */
function waveField(tex: Texture, s: WaveSettings): Node<"vec4"> {
  const wind = WATER.texture.wind;
  const drift = vec2(Math.cos(wind), Math.sin(wind));
  return Fn(() => {
    const p = positionWorld.xz;
    const t = waterTime;
    // Wind patches: the texture's heights at a large scale, drifting, so the energy reads from the air and hides tiling.
    const g = WATER.gust;
    const gustA = texture(tex, p.div(g.size).add(drift.mul(t.mul(g.drift[0])))).w;
    const gustB = texture(tex, p.div(g.size * g.second).sub(drift.mul(t.mul(g.drift[1]))).add(0.31)).w;
    const gust = smoothstep(-1.2, 1.2, gustA.mul(0.62).add(gustB.mul(0.38)));
    const energy = mix(float(s.energy[0]), float(s.energy[1]), gust).toVar();
    const slope = vec2(0, 0).toVar();
    // Capillary ripples, always smaller than a pixel.
    const variance = energy.mul(energy).mul(WATER.capillary).toVar();
    const crest = float(0).toVar();
    for (const [length, turn, sigma] of s.layers) {
      const c = Math.cos(turn);
      const sn = Math.sin(turn);
      // About the phase speed of the tile's own waves, in tiles a second.
      const speed = (s.speed * 0.8 * Math.sqrt(length / 9)) / length;
      const at = vec2(p.x.mul(c).sub(p.y.mul(sn)), p.x.mul(sn).add(p.y.mul(c)))
        .div(length)
        .add(drift.mul(t.mul(speed)));
      const sample = texture(tex, at);
      const amp = energy.mul(sigma);
      slope.addAssign(vec2(sample.x.mul(c).add(sample.y.mul(sn)), sample.y.mul(c).sub(sample.x.mul(sn))).mul(amp));
      variance.addAssign(max(sample.z.sub(dot(sample.xy, sample.xy)), 0).mul(amp.mul(amp)));
      crest.addAssign(sample.w.mul(sigma));
    }
    return vec4(slope, variance, crest.mul(4));
  })() as unknown as Node<"vec4">;
}

/** The water material above Low: `ripple` at Balanced, `waves` at High. Reads `depths`, the terrain's `depthTexture`. */
export function createWaterMaterial(terrain: Terrain, depths: Texture, look: Exclude<WaterLook, "flat">): LitMaterial {
  const s = look === "waves" ? WATER.waves : WATER.ripple;
  const field = waveField(waveTexture(), s);
  const slope = field.xy;
  const n = normalize(vec3(slope.x.negate(), 1, slope.y.negate()));
  const viewDir = normalize(cameraPosition.sub(positionWorld));
  // Schlick's Fresnel from water's F0 of 0.02.
  const fresnel = pow(float(1).sub(clamp(dot(n, viewDir), 0, 1)), 5).mul(0.98).add(0.02);
  // Sample (i, j) sits at world (i * spacing, j * spacing), the centre of texel (i, j), as the terrain's forest mask.
  const at = vec2(positionWorld.x, positionWorld.z).div(terrain.spacing).add(0.5).div(terrain.samples);
  const depth = texture(depths, at).r;
  const body = mix(rgb(WATER.shallow), rgb(WATER.deep), smoothstep(WATER.clearTo, WATER.deepAt, depth));
  // Thin, sunlit crests let more light through.
  const crests = smoothstep(0.6, 2.4, field.w).mul(0.25).add(1);
  // The lighter band at the shore breaks up with the waves.
  const sh = WATER.shore;
  const band = float(1).sub(smoothstep(0, sh.width, depth)).mul(smoothstep(-1.5, 1.5, field.w.add(0.6))).mul(sh.strength);

  const m = litMaterial({ transparent: true });
  m.name = look === "waves" ? "water waves" : "water";
  m.colorNode = mix(body.mul(crests), rgb(sh.colour), band);
  m.opacityNode = mix(float(WATER.opacity.shore), float(WATER.opacity.deep), smoothstep(0, WATER.clearTo, depth)).add(band.mul(0.5)).min(1);
  m.normalNode = cameraViewMatrix.mul(vec4(n, 0)).xyz.normalize();
  // GGX alpha is about the RMS slope of the waves too small to see, and roughness its square root.
  const [least, most] = WATER.roughness;
  setSurface(m, clamp(pow(field.z, 0.25), least, most), clamp(fresnel.mul(WATER.fresnel.gain), 0, WATER.fresnel.most));
  // Writes depth, so the occlusion and the reflections find the surface and not the bed under it.
  m.depthWrite = true;
  return m;
}

/** Low's water: flat and see-through, as it has been since M0. */
export function createFlatWaterMaterial(): LitMaterial {
  const m = litMaterial({ color: WATER.low.colour, transparent: true, opacity: WATER.low.opacity });
  m.name = "water";
  setFinish(m, MATERIALS.water);
  m.depthWrite = false;
  return m;
}

/**
 * The wake round a bridge pier, for an instanced quad whose `uv` is metres
 * over the pier's radius, the pier at (0, 0), u downstream and v across
 * (`wakeGeometry`): a foam ring round the pier, strongest upstream, and two
 * arms and a trail downstream, broken up by the wave texture and drifting
 * with the current.
 */
export function createWakeMaterial(): LitMaterial {
  const w = WATER.wake;
  const tex = waveTexture();
  const m = litMaterial({ transparent: true });
  m.name = "pier wakes";
  const local = uv();
  const u = local.x;
  const v = local.y;
  const d = vec2(u, v).length();
  const ring = float(1).sub(smoothstep(1, 1 + w.ring, d)).mul(mix(float(1), float(0.55), smoothstep(-1, 1, u)));
  const downstream = smoothstep(0, 1, u).mul(float(1).sub(smoothstep(0, w.length, u)));
  const arm = float(1).sub(smoothstep(0, u.mul(0.04).add(0.45), v.abs().sub(u.mul(0.28).add(0.9)).abs()));
  const trail = float(1).sub(smoothstep(0, u.mul(0.12).add(0.9), v.abs())).mul(0.6);
  const foam = max(ring, max(arm, trail).mul(downstream));
  const breakUp = smoothstep(-0.6, 0.9, texture(tex, vec2(u.sub(waterTime.mul(w.speed)), v).mul(0.21)).w);
  m.colorNode = rgb(w.colour);
  m.opacityNode = foam.mul(breakUp).mul(w.opacity);
  setSurface(m, 0.9);
  m.depthWrite = false;
  // Pulled toward the camera, so the foam a few centimetres over the water's two vast triangles does not fight it for depth far off.
  m.polygonOffset = true;
  m.polygonOffsetFactor = -2;
  m.polygonOffsetUnits = -4;
  return m;
}

/** How far a wake's quad reaches, in pier radii: upstream, downstream and to each side. */
export function wakeReach(): { up: number; down: number; side: number } {
  const w = WATER.wake;
  return { up: 1 + w.ring, down: w.length, side: 1 + w.ring + w.length * 0.3 + 1 };
}

/** The flat quad each wake is drawn on, in pier radii, uv the same as its x and z (`createWakeMaterial`). */
export function wakeGeometry(): PlaneGeometry {
  const r = wakeReach();
  const g = new PlaneGeometry(r.up + r.down, 2 * r.side, 1, 1);
  g.rotateX(-Math.PI / 2);
  g.translate((r.down - r.up) / 2, 0, 0);
  // uv is x and z of the pier's own frame, so the shader reads the shape straight from it.
  const p = g.getAttribute("position");
  const st = g.getAttribute("uv");
  for (let k = 0; k < p.count; k++) st.setXY(k, p.getX(k), p.getZ(k));
  st.needsUpdate = true;
  return g;
}

/** The water on a map: a mesh for each look, the one the preset draws shown. */
export interface Water {
  /** The meshes, all in the scene, one shown. */
  meshes: Mesh[];
  /** Shows the water `preset` draws on the backend, or Low's under the underground view. */
  show(preset: Preset): void;
  setUnderground(on: boolean): void;
  /** The look shown now, for tests and the debug panel. */
  look(): WaterLook;
  dispose(): void;
}

/** The water plane over `terrain`, with a mesh for each look `backend` can draw. Shows Low's until `show` says otherwise. */
export function createWater(terrain: Terrain, backend: Backend): Water {
  const size = mapSize(terrain);
  const geometry = new PlaneGeometry(size, size);
  geometry.rotateX(-Math.PI / 2);
  const depths = depthTexture(terrain);
  const looks: WaterLook[] = ["flat", "ripple", ...(featureOn("waves", "high", backend) ? (["waves"] as const) : [])];
  const materials = new Map<WaterLook, LitMaterial>();
  const meshes = new Map<WaterLook, Mesh>();
  for (const look of looks) {
    const material = look === "flat" ? createFlatWaterMaterial() : createWaterMaterial(terrain, depths, look);
    const mesh = new Mesh(geometry, material);
    // "water" is Low's, as it was before M5.5-06.
    mesh.name = look === "flat" ? "water" : `water ${look}`;
    // The water material takes the bridges' shadows, as the wakes on it do. Low's takes none, as before.
    mesh.receiveShadow = look !== "flat";
    mesh.position.set(size / 2, terrain.waterLevel, size / 2);
    // Drawn after the terrain so the bed shows through.
    mesh.renderOrder = 1;
    mesh.visible = look === "flat";
    materials.set(look, material);
    meshes.set(look, mesh);
  }
  let preset: Preset = "low";
  let underground = false;
  let shown: WaterLook = "flat";
  function update(): void {
    shown = underground ? "flat" : waterLookFor(preset, backend);
    for (const [look, mesh] of meshes) mesh.visible = look === shown;
  }
  return {
    meshes: [...meshes.values()],
    show(next) {
      preset = next;
      update();
    },
    setUnderground(on) {
      underground = on;
      update();
    },
    look: () => shown,
    dispose() {
      for (const mesh of meshes.values()) mesh.removeFromParent();
      for (const m of materials.values()) m.dispose();
      geometry.dispose();
      depths.dispose();
    },
  };
}
