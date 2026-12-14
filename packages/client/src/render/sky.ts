// The sky and the haze (M5.5-03, #656). One fixed daylight, so one sky: at
// Balanced and High the atmospheric sky, worked out for each pixel from the
// sun; at Low a gradient from the same sky's colours, overhead and at the
// horizon toward the sun and away from it. At every preset the haze fades
// what is far from the camera and near the ground into the sky's colour at
// the horizon, so the far city meets the sky behind it in one colour.
//
// The sky's colours are worked out here in JavaScript as well as in the
// shader, from the same model written twice line for line, so the gradient
// and the haze's colours are the sky's own and the unit tests can check them
// (test/sky.test.ts).
//
// The sky's light on the city, a baked environment map, stays in the
// vertical slice (look-slice.ts) until issue M5.5-05, since the Lambert
// materials drawn today have no specular light to take it.
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/lighting.js, MIT License, Copyright (c) 2026 Mr.doob: its midday sky's
// settings and its aerial fog. Changed: one fixed sun in place of its times
// of day; clouds of our own (clouds.ts, M5.5-15) and no moon; the fog's colour taken from
// the sky toward the sun and away from it rather than from a baked
// environment map, so Low has it too; a distance the haze starts from; the
// sky's light rolled off toward white while there is no tone mapping. The
// sky model is three.js's SkyMesh (the Preetham model), which Slop New York
// draws, MIT License, Copyright (c) 2010-2026 three.js authors, ported here
// to JavaScript and to a shader of our own without its clouds, which kept
// their loops in its shader with the clouds off and made the preset switch
// a second slower in software. What it works out from the sun alone is
// worked out once, in JavaScript, rather than for each vertex.
//
// Slop New York's license:
//
//   MIT License
//
//   Copyright (c) 2026 Mr.doob
//
//   Permission is hereby granted, free of charge, to any person obtaining a
//   copy of this software and associated documentation files (the
//   "Software"), to deal in the Software without restriction, including
//   without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to
//   the following conditions:
//
//   The above copyright notice and this permission notice shall be included
//   in all copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
//   OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
//   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
//   IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
//   CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
//   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
//   SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
//
// three.js's license, for the SkyMesh shader ported here:
//
//   MIT License
//
//   Copyright © 2010-2026 three.js authors
//
//   Permission is hereby granted, free of charge, to any person obtaining a
//   copy of this software and associated documentation files (the
//   "Software"), to deal in the Software without restriction, including
//   without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to
//   the following conditions:
//
//   The above copyright notice and this permission notice shall be included
//   in all copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
//   OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
//   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
//   IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
//   CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
//   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
//   SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import {
  Fn,
  acos,
  clamp,
  cameraPosition,
  dot,
  exp,
  float,
  length,
  max,
  min,
  mix,
  modelViewProjection,
  normalize,
  output,
  positionWorld,
  pow,
  select,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { BackSide, BoxGeometry, Color, LinearSRGBColorSpace, Mesh, MeshBasicNodeMaterial, Scene, Vector2, Vector3, type Camera, type Material, type Node, type WebGPURenderer } from "three/webgpu";
import { cloudCover, cloudsShown } from "./clouds";
import { CLOUDS, HAZE, LIGHTING, SKY, featureOn, type Backend, type Preset } from "./config";
import type { Compile } from "./lighting";
import { keepOverlayColour } from "./pipeline";

/** A direction or a point, x, y, z. */
export type Vec3 = readonly [number, number, number];
/** A colour in linear light, r, g, b. */
export type Rgb = readonly [number, number, number];

/** The sky model's settings: `SKY` or a variation for a test. */
export type SkySettings = Pick<typeof SKY, "turbidity" | "rayleigh" | "mieCoefficient" | "mieDirectionalG">;
/** How the sky's light meets the output. */
export interface SkyOutput {
  exposure: number;
  /** Rolls the brightest light off toward white, as `1 - exp(-exposure * light)`, rather than scaling it alone. */
  shoulder: boolean;
}
/** The haze's settings: `HAZE` or a variation for a test. */
export type HazeSettings = Pick<typeof HAZE, "start" | "density" | "height">;

// The model's constants, as SkyMesh writes them.
const TOTAL_RAYLEIGH: Rgb = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const MIE_CONST: Rgb = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];
const CUTOFF_ANGLE = 1.6110731556870734;
const STEEPNESS = 1.5;
const SUN_E = 1000;
const RAYLEIGH_ZENITH_LENGTH = 8.4e3;
/** The cosine of the sun disc's angular radius. */
const SUN_DISC_COS = 0.9999566769464484;
const MIE_ZENITH_LENGTH = 1.25e3;
const THREE_OVER_SIXTEENPI = 0.05968310365946075;
const ONE_OVER_FOURPI = 0.07957747154594767;
/** The sky's faint floor, which keeps the darkest of it off black. */
const FLOOR: Rgb = [0, 0.0003, 0.00075];

const unit = (v: Vec3): Vec3 => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n];
};
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** What the model works out from the sun alone (SkyMesh's vertex stage). */
function atmosphere(sun: Vec3, s: SkySettings) {
  const dir = unit(sun);
  const sunE = SUN_E * Math.max(0, 1 - Math.exp(-(CUTOFF_ANGLE - Math.acos(Math.min(1, Math.max(-1, dir[1])))) / STEEPNESS));
  // SkyMesh fades the Rayleigh term by the sun's raw height; for a unit direction above the horizon that fade is nil.
  const fade = 1 - clamp01(1 - Math.exp(sun[1] / 450000));
  const rayleigh = s.rayleigh - (1 - fade);
  const betaR = TOTAL_RAYLEIGH.map((v) => v * rayleigh) as unknown as Rgb;
  const c = 0.2 * s.turbidity * 10e-18;
  const betaM = MIE_CONST.map((v) => 0.434 * c * v * s.mieCoefficient) as unknown as Rgb;
  return { dir, sunE, betaR, betaM };
}

/**
 * The sky's light in direction `dir` with the sun toward `sun`, in linear
 * light before any exposure: SkyMesh's colour without its clouds and its sun
 * disc. Below the horizon it takes the horizon's height, though the sun's
 * angle still uses the real direction.
 */
export function skyRadiance(dir: Vec3, sun: Vec3, s: SkySettings = SKY): Rgb {
  const { dir: sd, sunE, betaR, betaM } = atmosphere(sun, s);
  const d = unit(dir);
  const zenith = Math.acos(Math.max(0, d[1]));
  const inverse = 1 / (Math.cos(zenith) + 0.15 * Math.pow(93.885 - (zenith * 180) / Math.PI, -1.253));
  const sR = RAYLEIGH_ZENITH_LENGTH * inverse;
  const sM = MIE_ZENITH_LENGTH * inverse;
  const cosTheta = d[0] * sd[0] + d[1] * sd[1] + d[2] * sd[2];
  const c = cosTheta * 0.5 + 0.5;
  const rPhase = THREE_OVER_SIXTEENPI * (1 + c * c);
  const g = s.mieDirectionalG;
  const mPhase = (ONE_OVER_FOURPI * (1 - g * g)) / Math.pow(1 - 2 * g * cosTheta + g * g, 1.5);
  const low = clamp01(Math.pow(1 - sd[1], 5));
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const r = betaR[i] ?? 0;
    const m = betaM[i] ?? 0;
    const fex = Math.exp(-(r * sR + m * sM));
    const scatter = (sunE * (r * rPhase + m * mPhase)) / (r + m);
    const lin = Math.pow(scatter * (1 - fex), 1.5) * (1 + (Math.pow(scatter * fex, 0.5) - 1) * low);
    out[i] = (lin + 0.1 * fex) * 0.04 + (FLOOR[i] ?? 0);
  }
  return out as unknown as Rgb;
}

/** `light` brought into the output's range as `o` says. */
export function toOutput(light: Rgb, o: SkyOutput = SKY): Rgb {
  return light.map((v) => (o.shoulder ? 1 - Math.exp(-o.exposure * v) : o.exposure * v)) as unknown as Rgb;
}

/** The sky's colours the gradient and the haze are made from, in linear light as drawn. */
export interface SkyColours {
  /** Straight up. */
  zenith: Rgb;
  /** At the horizon, facing the sun. */
  toward: Rgb;
  /** At the horizon, facing away from it. */
  away: Rgb;
  /** `SKY.high.elevation` degrees up, facing the sun. */
  highToward: Rgb;
  /** `SKY.high.elevation` degrees up, facing away from it. */
  highAway: Rgb;
}

/** The horizontal direction of the sun, x and z, as a unit vector. */
export function sunAcross(sun: Vec3): readonly [number, number] {
  const n = Math.hypot(sun[0], sun[2]);
  return n > 1e-9 ? [sun[0] / n, sun[2] / n] : [1, 0];
}

/** The sine of the elevation of the gradient's middle stop. */
const highSine = (sky: Pick<typeof SKY, "high"> = SKY) => Math.sin((sky.high.elevation * Math.PI) / 180);

/** The sky's colours for the sun toward `sun`, as drawn with `o`. */
export function skyColours(sun: Vec3, s: SkySettings & Pick<typeof SKY, "high"> = SKY, o: SkyOutput = SKY): SkyColours {
  const [x, z] = sunAcross(sun);
  const up = highSine(s);
  const across = Math.sqrt(1 - up * up);
  const at = (d: Vec3) => toOutput(skyRadiance(d, sun, s), o);
  return {
    zenith: at([0, 1, 0]),
    toward: at([x, 0, z]),
    away: at([-x, 0, -z]),
    highToward: at([x * across, up, z * across]),
    highAway: at([-x * across, up, -z * across]),
  };
}

/** How far a view in direction `dir` turns toward the sun, from 0 facing away to 1 facing it, as a colour takes it by `power`. */
export function towardSun(dir: Vec3, sun: Vec3, power: number = SKY.towardPower): number {
  const n = Math.hypot(dir[0], dir[2]);
  // Straight up or down is side on.
  const [x, z] = sunAcross(sun);
  // Clamped: the sun's direction across the ground is a hair over unit length in float32, and a power of a negative is NaN.
  const facing = n < 1e-9 ? 0.5 : Math.min(1, Math.max(0, ((dir[0] * x + dir[2] * z) / n) * 0.5 + 0.5));
  return Math.pow(facing, power);
}

const lerp = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** The sky's colour at the horizon in direction `dir`: the haze's colour there. */
export function horizonColour(dir: Vec3, sun: Vec3, colours: SkyColours, power: number = SKY.towardPower): Rgb {
  return lerp(colours.away, colours.toward, towardSun(dir, sun, power));
}

/**
 * Low's gradient in direction `dir`: the horizon's colour, the sky's
 * `SKY.high.elevation` degrees up in that direction, and the zenith's, in
 * straight lines by the sine of the elevation between them.
 */
export function gradientColour(dir: Vec3, sun: Vec3, colours: SkyColours, sky: Pick<typeof SKY, "towardPower" | "high"> = SKY): Rgb {
  const up = Math.max(unit(dir)[1], 0);
  const h = highSine(sky);
  const high = lerp(colours.highAway, colours.highToward, towardSun(dir, sun, sky.high.towardPower));
  if (up <= h) return lerp(horizonColour(dir, sun, colours, sky.towardPower), high, up / h);
  return lerp(high, colours.zenith, (up - h) / (1 - h));
}

/**
 * How much haze covers a point `distance` metres from a camera at height
 * `eyeY`, the point at height `pointY`, both in metres above sea level:
 * 0 for none, toward 1 for the sky's colour alone. The shader in
 * `hazeFog` works it out the same way.
 */
export function hazeAmount(distance: number, eyeY: number, pointY: number, h: HazeSettings = HAZE): number {
  const a = Math.max(pointY, 0);
  const b = Math.max(eyeY, 0);
  const ea = Math.exp(-a / h.height);
  const dy = b - a;
  // The mean of exp(-y / height) along the view, from a to b.
  const mean = Math.abs(dy) > 1 ? ((ea - Math.exp(-b / h.height)) * h.height) / dy : ea;
  const depth = h.density * Math.max(distance - h.start, 0) * mean;
  return 1 - Math.exp(-depth * depth);
}

// The uniforms every material's haze reads, set from the sky in use.
const zenithU = uniform(new Color());
const towardU = uniform(new Color());
const awayU = uniform(new Color());
const sunAcrossU = uniform(new Vector2(...sunAcross(LIGHTING.sun.direction)));
const towardPowerU = uniform(SKY.towardPower);
const highTowardU = uniform(new Color());
const highAwayU = uniform(new Color());
const highSineU = uniform(highSine());
const highPowerU = uniform(SKY.high.towardPower);
const hazeStartU = uniform(HAZE.start);
const hazeDensityU = uniform(HAZE.density);
const hazeHeightU = uniform(HAZE.height);
const overlayShareU = uniform(HAZE.overlayShare);

/** Sets the colour uniforms to `colours`. */
function setColours(colours: SkyColours): void {
  zenithU.value.setRGB(...colours.zenith, LinearSRGBColorSpace);
  towardU.value.setRGB(...colours.toward, LinearSRGBColorSpace);
  awayU.value.setRGB(...colours.away, LinearSRGBColorSpace);
  highTowardU.value.setRGB(...colours.highToward, LinearSRGBColorSpace);
  highAwayU.value.setRGB(...colours.highAway, LinearSRGBColorSpace);
}
setColours(skyColours(LIGHTING.sun.direction));

/** How far the view direction `dir` turns toward the sun across the ground, from 0 facing away to 1 facing it, before any power. */
function facingNode(dir: Node<"vec3">): Node<"float"> {
  const across = vec2(dir.x, dir.z);
  // Clamped as `towardSun` is: a power of a negative is NaN on the GPU.
  return clamp(dot(across.div(max(length(across), 1e-6)), sunAcrossU).mul(0.5).add(0.5), 0, 1) as unknown as Node<"float">;
}

/**
 * The horizon's colour in the view direction `dir`, as `horizonColour` works
 * it out, from the sky's colours in use or the `toward` and `away` given.
 */
function horizonNode(dir: Node<"vec3">, toward: Node<"color"> = towardU, away: Node<"color"> = awayU): Node<"vec3"> {
  return mix(away, toward, pow(facingNode(dir), towardPowerU)) as unknown as Node<"vec3">;
}

// The horizon's colours as the screen shows them, Low's sky output, for the overlays' haze. An overlay is drawn over
// the render pipeline's tone mapping (pipeline.ts, M5.5-04), so it hazes toward the colour the far city is shown in,
// not the light the tone mapping takes in: `PIPELINE.sky` is set so the two match.
const shownColours = skyColours(LIGHTING.sun.direction);
const shownTowardU = uniform(new Color().setRGB(...shownColours.toward, LinearSRGBColorSpace));
const shownAwayU = uniform(new Color().setRGB(...shownColours.away, LinearSRGBColorSpace));

/**
 * The share of the haze a material takes, as its `userData.hazeShare`: 1 when
 * it has none, a number, or a node for a material whose overlay colour shows
 * on part of it only.
 */
type HazeShare = number | Node<"float">;

/**
 * Marks `material` as an overlay's, which takes `HAZE.overlayShare` of the
 * haze, or as much of that as `cover` says its overlay colour covers, and
 * whose colour the render pipeline draws over its grade (pipeline.ts).
 */
export function hazeLess(material: Material, cover?: Node<"float">): void {
  // Its colour also goes over the render pipeline's grade (M5.5-04), keyed by the same name below.
  keepOverlayColour(material, cover);
  const share: HazeShare = cover ? (mix(float(1), overlayShareU, cover) as unknown as Node<"float">) : (overlayShareU as unknown as Node<"float">);
  material.userData["hazeShare"] = share;
  // three leaves `userData` out of the key it shares a built shader by, so the share goes into it here: two materials
  // alike but for the share would otherwise draw with the haze of whichever was built first. A cover is a node of the
  // material's own colour, which is in the key already.
  const base = material.customProgramCacheKey.bind(material);
  const key = cover ? "haze-cover" : "haze-overlay";
  material.customProgramCacheKey = () => `${base()},${key}`;
}

/**
 * The scene's fog node: the haze, built into each material's shader with the
 * share that material takes. Mirrors `hazeAmount` and `horizonColour`.
 */
const hazeFog = Fn((builder: { material?: Material | null }) => {
  const share = builder.material?.userData["hazeShare"] as HazeShare | undefined;
  const toFrag = positionWorld.sub(cameraPosition);
  const dist = length(toFrag);
  const a = max(positionWorld.y, 0);
  const b = max(cameraPosition.y, 0);
  const dy = b.sub(a);
  const ea = exp(a.div(hazeHeightU).negate());
  const eb = exp(b.div(hazeHeightU).negate());
  const mean = select(dy.abs().greaterThan(1), ea.sub(eb).mul(hazeHeightU).div(dy), ea);
  const depth = hazeDensityU.mul(max(dist.sub(hazeStartU), 0)).mul(mean);
  let amount: Node<"float"> = float(1).sub(exp(depth.mul(depth).negate())) as unknown as Node<"float">;
  if (share !== undefined && share !== 1) amount = amount.mul(share) as unknown as Node<"float">;
  // An overlay's own colour is shown as it is, so its haze is the horizon as shown; the rest is light, hazed by the light.
  // A road takes it only where its traffic colour covers it (`overlayCover`, pipeline.ts).
  const cover = builder.material?.userData["overlayCover"] as Node<"float"> | number | undefined;
  const lit = horizonNode(toFrag);
  const horizon = cover === undefined ? lit : cover === 1 ? horizonNode(toFrag, shownTowardU, shownAwayU) : mix(lit, horizonNode(toFrag, shownTowardU, shownAwayU), cover);
  return vec4(mix(output.rgb, horizon, amount), output.a);
});

/** The model's uniforms: what it works out from the sun alone. */
function atmosphereUniforms(sun: Vec3, s: SkySettings) {
  const a = atmosphere(sun, s);
  return {
    sunDir: uniform(new Vector3(...a.dir)),
    sunE: uniform(a.sunE),
    betaR: uniform(new Vector3(...a.betaR)),
    betaM: uniform(new Vector3(...a.betaM)),
    g: uniform(s.mieDirectionalG),
    low: uniform(clamp01(Math.pow(1 - a.dir[1], 5))),
    showSunDisc: uniform(1),
  };
}

/** The model's light in the view direction `dir`, with the sun disc: `skyRadiance` in the shader, line for line, as SkyMesh draws it. */
function radianceNode(dir: Node<"vec3">, u: ReturnType<typeof atmosphereUniforms>): Node<"vec3"> {
  const cosZenith = max(dir.y, 0);
  const zenithDegrees = acos(cosZenith).mul(180 / Math.PI);
  const inverse = float(1).div(cosZenith.add(pow(float(93.885).sub(zenithDegrees), -1.253).mul(0.15)));
  const sR = inverse.mul(RAYLEIGH_ZENITH_LENGTH);
  const sM = inverse.mul(MIE_ZENITH_LENGTH);
  const fex = exp(u.betaR.mul(sR).add(u.betaM.mul(sM)).negate());
  const cosTheta = dot(dir, u.sunDir);
  const c = cosTheta.mul(0.5).add(0.5);
  const rPhase = c.mul(c).add(1).mul(THREE_OVER_SIXTEENPI);
  const g2 = u.g.mul(u.g);
  const mPhase = float(1).sub(g2).mul(ONE_OVER_FOURPI).div(pow(float(1).sub(u.g.mul(2).mul(cosTheta)).add(g2), 1.5));
  const scatter = u.betaR.mul(rPhase).add(u.betaM.mul(mPhase)).mul(u.sunE).div(u.betaR.add(u.betaM));
  const lin = pow(scatter.mul(fex.oneMinus()), vec3(1.5)).mul(mix(vec3(1), pow(scatter.mul(fex), vec3(0.5)), u.low));
  const disc = cosTheta.sub(SUN_DISC_COS).mul(50000).clamp(0, 1).mul(u.showSunDisc);
  const discLight = min(fex.mul(u.sunE), vec3(80)).mul(760).mul(disc);
  return lin.add(fex.mul(0.1)).mul(0.04).add(discLight).add(vec3(...FLOOR)) as unknown as Node<"vec3">;
}

/** Low's sky: the gradient, drawn at the far plane behind everything. */
function gradientMesh(): Mesh {
  const m = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  m.name = "sky gradient";
  const dir = normalize(positionWorld.sub(cameraPosition));
  const up = max(dir.y, 0);
  const high = mix(highAwayU, highTowardU, pow(facingNode(dir), highPowerU));
  const below = mix(horizonNode(dir), high, min(up.div(highSineU), 1));
  m.colorNode = mix(below, zenithU, max(up.sub(highSineU), 0).div(float(1).sub(highSineU)));
  return skyBox(new Mesh(new BoxGeometry(1, 1, 1), atFarPlane(m)), "sky gradient");
}

/** Sets a sky's material to draw at the far plane, unhazed, from inside its box. */
function atFarPlane(m: MeshBasicNodeMaterial): MeshBasicNodeMaterial {
  const clip = modelViewProjection as unknown as Node<"vec4">;
  m.vertexNode = vec4(clip.x, clip.y, clip.w, clip.w);
  m.fog = false;
  return m;
}

/** Sets `mesh` up as a sky box: far larger than the map, never culled, drawn first. */
function skyBox<T extends Mesh>(mesh: T, name: string): T {
  mesh.scale.setScalar(200_000);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.name = name;
  return mesh;
}

/** What the sky reports, for tests and the debug panel. */
export interface SkyReport {
  preset: Preset;
  /** What is drawn behind everything. */
  sky: "atmospheric" | "gradient" | "flat";
  haze: boolean;
  /** The sky's colours, sRGB bytes as 0xrrggbb. */
  colours: { zenith: number; toward: number; away: number };
}

export interface Sky {
  /** Switches to `preset`'s sky, once its shaders are compiled. A later call wins over an earlier one still compiling. */
  setPreset(preset: Preset): Promise<void>;
  /**
   * Sets how the sky's light meets the output, its colours and the haze's
   * with it. The render pipeline takes it linear into its tone-mapped frame.
   */
  setOutput(output: SkyOutput): void;
  /** How the sky's light meets the output now. */
  output(): SkyOutput;
  /** The atmospheric sky's mesh, for the environment baked from it (sky-light.ts). */
  readonly atmospheric: Mesh;
  /** Whether the atmospheric sky draws the sun's disc, 1 or 0: the environment is baked without. */
  readonly showSunDisc: { value: number };
  /** How saturated the atmospheric sky is drawn, 1 as it is: the environment is baked greyer. */
  readonly saturation: { value: number };
  /** Whether the atmospheric sky draws its clouds, 1 or 0: the environment is baked without, since they move. */
  readonly showClouds: { value: number };
  report(): SkyReport;
}

const srgbHex = (c: Rgb) => new Color().setRGB(...c, LinearSRGBColorSpace).getHex();

/** Adds the sky and the haze to `scene`, as Low until `setPreset` says otherwise. */
export function createSky(renderer: WebGPURenderer, scene: Scene, camera: Camera, backend: Backend, compile: Compile = (proxy, cam) => renderer.compileAsync(proxy, cam)): Sky {
  let out: SkyOutput = { exposure: SKY.exposure, shoulder: SKY.shoulder };
  let colours = skyColours(LIGHTING.sun.direction, SKY, out);
  setColours(colours);

  // The atmospheric sky: the model for each pixel, its light into the output's range, and the clouds over it.
  const model = atmosphereUniforms(LIGHTING.sun.direction, SKY);
  const exposure = uniform(out.exposure);
  const shoulder = uniform(out.shoulder ? 1 : 0);
  const saturation = uniform(1);
  const showClouds = uniform(1);
  const skyMaterial = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  skyMaterial.name = "atmospheric sky";
  const scaled = radianceNode(normalize(positionWorld.sub(cameraPosition)), model).mul(exposure);
  const ranged = mix(scaled, float(1).sub(exp(scaled.negate())), shoulder);
  const grey = dot(ranged, vec3(0.2126, 0.7152, 0.0722));
  const clear = mix(vec3(grey, grey, grey), ranged, saturation);
  // The clouds (M5.5-15, clouds.ts): where the view meets their layer, faded out far along it and near the horizon.
  const view = normalize(positionWorld.sub(cameraPosition));
  const reach = float(CLOUDS.height).sub(cameraPosition.y).max(0).div(max(view.y, 0.01));
  const meets = vec2(cameraPosition.x.add(view.x.mul(reach)), cameraPosition.z.add(view.z.mul(reach)));
  const cover = cloudCover(meets as unknown as Node<"vec2">);
  // From above the layer no ray up meets it.
  const seen = cover
    .mul(step(cameraPosition.y, CLOUDS.height))
    .mul(float(1).sub(smoothstep(CLOUDS.fade.from, CLOUDS.fade.to, reach)))
    .mul(smoothstep(0, 0.05, view.y))
    .mul(cloudsShown)
    .mul(showClouds)
    .mul(CLOUDS.opacity);
  const cloud = mix(vec3(...CLOUDS.lit), vec3(...CLOUDS.shade), cover.mul(0.7));
  skyMaterial.colorNode = vec4(mix(clear, cloud, seen), 1);
  const atmospheric = skyBox(new Mesh(new BoxGeometry(1, 1, 1), atFarPlane(skyMaterial)), "atmospheric sky");

  const gradient = gradientMesh();
  // One fog node for the page: a new one would build every material's shader again.
  const fog = hazeFog();

  let preset: Preset = "low";
  let shown: SkyReport["sky"] = "flat";
  let request = 0;
  /** The atmospheric sky's compile, once started: a second switch waits on it rather than starting another at once. */
  let compiling: Promise<void> | null = null;

  // Both in the scene from the start, the one not drawn hidden: the lighting's shader compile for a preset
  // with shadows (lighting.ts) then builds the atmospheric sky's too, so the two are never compiled at once.
  scene.add(atmospheric, gradient);

  function apply(next: Preset): void {
    preset = next;
    shown = featureOn("atmosphericSky", next, backend) ? "atmospheric" : featureOn("skyGradient", next, backend) ? "gradient" : "flat";
    atmospheric.visible = shown === "atmospheric";
    gradient.visible = shown === "gradient";
    // Every preset hazes today; a preset without it would change every material's shader.
    scene.fogNode = featureOn("haze", next, backend) ? fog : null;
  }
  apply("low");

  return {
    async setPreset(next) {
      const mine = ++request;
      if (featureOn("atmosphericSky", next, backend)) {
        // Compiled off the frame loop, so the frame keeps drawing the gradient meanwhile: on a stand-in, since
        // the sky mesh stays in the scene. Its program is usually ready from the lighting's compile already.
        compiling ??= (async () => {
          const proxy = new Scene();
          const stand = new Mesh(atmospheric.geometry, atmospheric.material);
          stand.frustumCulled = false;
          proxy.add(stand);
          try {
            await compile(proxy, camera, next);
          } catch {
            // The switch still lands; the sky's shader then compiles on the frame that needs it, or the next switch tries again.
            compiling = null;
          }
        })();
        await compiling;
      }
      if (mine !== request) return;
      apply(next);
    },
    setOutput(next) {
      out = { ...next };
      exposure.value = out.exposure;
      shoulder.value = out.shoulder ? 1 : 0;
      colours = skyColours(LIGHTING.sun.direction, SKY, out);
      setColours(colours);
    },
    output: () => ({ ...out }),
    atmospheric,
    showSunDisc: model.showSunDisc,
    saturation,
    showClouds,
    report: () => ({
      preset,
      sky: shown,
      haze: scene.fogNode !== null,
      colours: { zenith: srgbHex(colours.zenith), toward: srgbHex(colours.toward), away: srgbHex(colours.away) },
    }),
  };
}
