// The vertical slice (M5.5-02, #655): a throwaway probe of the M5.5 look,
// judged on the look lab's pictures and not on its code. It is on only when
// the address asks for `?look=slice`, which no player's does, and every
// number it uses is written here rather than in the render config: issues
// 03 to 15 each take a part of it into the real look, with its config and
// its preset plumbing, and remove that part from here. The close-out checks
// this file is gone.
//
// What it draws, by preset, to show what each would keep:
// - Low: the sky as a gradient, haze by distance and height in the sky's
//   horizon colour, the lot ground (house generators, theme/), today's
//   flat light. One pass, no post-processing.
// - Balanced: a physical sky that also lights the scene from a baked
//   environment map, the sun and the fill retuned for it, the haze in the
//   sky's own colour, physically based materials (`litMaterial`), ambient
//   occlusion, filmic tone mapping and one colour grade.
// - High: Balanced, with bloom.
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/lighting.js and js/post-processing.js, MIT License, Copyright (c) 2026
// Mr.doob. Changed: one fixed daylight in place of its times of day, no
// moon, no cascaded SunLight (our own shadow map stays), the sky's clouds
// stood still so the lab's pictures hold, the aerial haze kept without its
// sun inscatter, the post-processing ported to three.js 0.187's
// RenderPipeline with its GTAO in place of the occlusion Slop New York
// passes in, and no vignette.
//
// Slop New York's license, which covers every part of the slice ported from
// it (here, look-slice-materials.ts and the awnings in
// theme/north-american/generators.ts):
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

import {
  Fn,
  abs,
  cameraPosition,
  dot,
  exp,
  float,
  length,
  max,
  min,
  mix,
  modelViewProjection,
  mrt,
  normalView,
  normalize,
  output,
  pass,
  pmremTexture,
  positionWorld,
  pow,
  select,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from "three/tsl";
import {
  ACESFilmicToneMapping,
  BackSide,
  BoxGeometry,
  Color,
  Mesh,
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  MeshStandardNodeMaterial,
  NoToneMapping,
  PMREMGenerator,
  RenderPipeline,
  Scene,
  Vector3,
  type Camera,
  type DirectionalLight,
  type HemisphereLight,
  type Node,
  type RenderTarget,
  type Texture,
  type WebGPURenderer,
} from "three/webgpu";
import { SkyMesh } from "three/addons/objects/SkyMesh.js";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { LIGHTING } from "./config";
import { setSliceParts } from "../theme/north-american/generators";
import type { Preset } from "./presets";

/** The look `?look=` asks for: only `slice` is one. */
export function lookFromAddress(search: string): "slice" | null {
  return new URLSearchParams(search).get("look") === "slice" ? "slice" : null;
}

let on = false;

/** Turns the slice on for this page. Called once, before any layer makes its materials or any model is built. */
export function setLookSlice(value: boolean): void {
  on = value;
  setSliceParts(value);
}

/** Whether `?look=slice` turned the slice on. */
export function lookSlice(): boolean {
  return on;
}

/**
 * Every number the slice uses. Midday in Slop New York (js/lighting.js and
 * js/post-processing.js), the sun moved to ours.
 */
export const SLICE = {
  sun: { colour: 0xfff5e8, intensity: 6.6 },
  fill: { sky: 0xaad2ff, ground: 0xb89678, intensity: 0.5 },
  /** How much the baked sky lights the scene. */
  environment: 1,
  /** The ground under the baked sky, as bright as sunlit ground: what glass looking down reflects. */
  envGround: 0xd8cbb6,
  sky: { rayleigh: 2, mieCoefficient: 0.02, mieDirectionalG: 0.7, turbidity: 2, exposure: 0.14, cloudCoverage: 0.32, cloudDensity: 0.35, bakedSaturation: 0.55 },
  /** Low's gradient, sRGB: overhead and at the horizon. */
  gradient: { top: 0x5d8fc9, horizon: 0xd3e3f2 },
  /** Haze: density per metre, and the height in metres it thins by e. */
  haze: { density: 0.00018, height: 900 },
  /** Midday's look. */
  grade: { exposure: 0.34, contrast: 1.1, saturation: 0.96, balance: [1.015, 1, 0.985] as const, bloom: 0.18, threshold: 1.35 },
  /** Ambient occlusion: its radius in metres and strength. */
  occlusion: { radius: 2, thickness: 1, scale: 1, resolution: 0.5 },
} as const;

/**
 * A lit material: Lambert as players see it, or with the slice on the
 * physically based one, rough and not metal unless the caller says.
 * Typed as Lambert so the layers keep their own types; the nodes they set
 * (colour, emissive, position, mask) are on both.
 */
export function litMaterial(params?: ConstructorParameters<typeof MeshLambertNodeMaterial>[0]): MeshLambertNodeMaterial {
  if (!on) return new MeshLambertNodeMaterial(params);
  const m = new MeshStandardNodeMaterial(params);
  m.roughness = 0.9;
  m.metalness = 0;
  return m as unknown as MeshLambertNodeMaterial;
}

/** Sets a lit material's roughness and metalness nodes, when the slice made it physically based. */
export function setSurface(m: MeshLambertNodeMaterial, roughness: Node<"float"> | number, metalness: Node<"float"> | number = 0): void {
  if (!on) return;
  const s = m as unknown as MeshStandardNodeMaterial;
  s.roughnessNode = typeof roughness === "number" ? float(roughness) : roughness;
  s.metalnessNode = typeof metalness === "number" ? float(metalness) : metalness;
}

export interface SliceFrame {
  /** Sets the frame up for `preset`, after the lighting has. */
  setPreset(preset: Preset): Promise<void>;
  /** Draws a frame. */
  render(): void;
}

const linear = (hex: number) => new Color(hex);

/** The sky at Low: a gradient from the horizon up, drawn at the far plane behind everything. */
function gradientSky(): Mesh {
  const m = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  const up = max(normalize(positionWorld.sub(cameraPosition)).y, 0);
  m.colorNode = mix(uniform(linear(SLICE.gradient.horizon)), uniform(linear(SLICE.gradient.top)), pow(up, 0.6));
  const clip = modelViewProjection as unknown as Node<"vec4">;
  m.vertexNode = vec4(clip.x, clip.y, clip.w, clip.w);
  m.fog = false;
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), m);
  mesh.scale.setScalar(200_000);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  mesh.name = "slice gradient sky";
  return mesh;
}

/** Creates the slice's frame on `scene`. Lit as Low until `setPreset` says otherwise. */
export function createSliceFrame(renderer: WebGPURenderer, scene: Scene, camera: Camera): SliceFrame {
  const sun = scene.getObjectByName("sun") as DirectionalLight;
  const fill = scene.getObjectByName("ambient") as HemisphereLight;
  const sunDirection = new Vector3(...LIGHTING.sun.direction).normalize();

  // The physical sky, its clouds standing still (they move in issue 15, on the motion clock).
  const sky = new SkyMesh();
  sky.scale.setScalar(200_000);
  sky.frustumCulled = false;
  sky.turbidity.value = SLICE.sky.turbidity;
  sky.rayleigh.value = SLICE.sky.rayleigh;
  sky.mieCoefficient.value = SLICE.sky.mieCoefficient;
  sky.mieDirectionalG.value = SLICE.sky.mieDirectionalG;
  sky.cloudSpeed.value = 0;
  sky.cloudCoverage.value = SLICE.sky.cloudCoverage;
  sky.cloudDensity.value = SLICE.sky.cloudDensity;
  sky.sunPosition.value.copy(sunDirection);
  const skyExposure = uniform(SLICE.sky.exposure);
  // How saturated the sky is: less when it is baked into the light, so shade is a cool grey and not navy.
  const skySaturation = uniform(1);
  const raw = sky.material.colorNode as Node<"vec4">;
  const skyRgb = raw.rgb.mul(skyExposure);
  const skyGrey = dot(skyRgb, vec3(0.2126, 0.7152, 0.0722));
  sky.material.colorNode = vec4(mix(vec3(skyGrey, skyGrey, skyGrey), skyRgb, skySaturation), 1);
  sky.material.fog = false;
  sky.name = "slice sky";

  const gradient = gradientSky();

  // The sky baked into an environment map once, for the fill and the haze's colour.
  const pmrem = new PMREMGenerator(renderer);
  let baked: RenderTarget | null = null;
  function bake(): RenderTarget {
    if (baked) return baked;
    const envScene = new Scene();
    sky.showSunDisc.value = 0;
    skySaturation.value = SLICE.sky.bakedSaturation;
    envScene.add(sky);
    // The ground below the horizon, so a reflection that looks down finds ground and not the sky's dark underside.
    const ground = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicNodeMaterial({ color: SLICE.envGround }));
    ground.scale.set(1000, 1, 1000);
    ground.position.y = -2;
    envScene.add(ground);
    baked = pmrem.fromScene(envScene, 0, 0.1, 1000);
    sky.showSunDisc.value = 1;
    skySaturation.value = 1;
    return baked;
  }

  // Haze by distance and height (Slop New York's aerial fog): the mean density along the ray, from exp(-y / H).
  const hazeDensity = uniform(SLICE.haze.density);
  const hazeHeight = uniform(SLICE.haze.height);
  const hazeFlat = uniform(linear(SLICE.gradient.horizon));
  function hazeNode(env: Texture | null) {
    const toFrag = positionWorld.sub(cameraPosition);
    const dist = length(toFrag);
    const dir = toFrag.div(max(dist, 0.001));
    // The baked sky just above the horizon in the view's direction, or Low's flat horizon colour.
    const colour = env ? pmremTexture(env, normalize(vec3(dir.x, max(dir.y, 0.015), dir.z)), float(0)).rgb : hazeFlat;
    const ya = max(positionWorld.y, 0);
    const yb = max(cameraPosition.y, 0);
    const dy = yb.sub(ya);
    const ea = exp(ya.div(hazeHeight).negate());
    const eb = exp(yb.div(hazeHeight).negate());
    const mean = select(abs(dy).greaterThan(1), ea.sub(eb).mul(hazeHeight).div(dy), ea);
    const tau = hazeDensity.mul(dist).mul(mean);
    const factor = float(1).sub(exp(tau.mul(tau).negate()));
    return Fn(() => vec4(mix(output.rgb, colour, factor), output.a))();
  }

  // The frame at Balanced and High: the scene with its normals, ambient occlusion, then the grade.
  const scenePass = pass(scene, camera);
  scenePass.setMRT(mrt({ output, normal: normalView }));
  const colour = scenePass.getTextureNode("output");
  const depth = scenePass.getTextureNode("depth");
  const normals = scenePass.getTextureNode("normal");
  const occlusion = ao(depth, normals, camera);
  occlusion.radius.value = SLICE.occlusion.radius;
  occlusion.thickness.value = SLICE.occlusion.thickness;
  occlusion.scale.value = SLICE.occlusion.scale;
  occlusion.resolutionScale = SLICE.occlusion.resolution;
  const g = SLICE.grade;
  const exposure = uniform(g.exposure);
  const contrast = uniform(g.contrast);
  const saturation = uniform(g.saturation);
  const balance = uniform(new Vector3(...g.balance));
  const exposed = max(colour.rgb.mul(occlusion.getTextureNode().r), vec3(0)).mul(exposure).mul(balance);
  const peak = max(max(exposed.r, exposed.g), exposed.b);
  const bloomPass = bloom(vec4(exposed.mul(float(8).div(max(peak, 8))), 1), g.bloom, 0.4, g.threshold);
  bloomPass.smoothWidth.value = 0.3;
  bloomPass.setResolutionScale(0.35);

  /** The grade, after the bloom when there is one. */
  const graded = (withBloom: boolean) => Fn(() => {
    const c = (withBloom ? exposed.add(bloomPass.rgb) : exposed).toVar();
    const luma = dot(c, vec3(0.2126, 0.7152, 0.0722)).toVar();
    // Cool shadows and warm highlights, by multiplying, so black stays black.
    const shadows = mix(vec3(0.965, 1.005, 1.045), vec3(1), smoothstep(0.02, 0.6, luma));
    const highlights = mix(vec3(1), vec3(1.035, 1.005, 0.965), smoothstep(0.6, 3, luma));
    c.mulAssign(shadows.mul(highlights));
    // Contrast about middle grey, every channel together.
    c.mulAssign(pow(max(luma, 0.0001).div(0.18), contrast.sub(1)));
    const grey = dot(c, vec3(0.2126, 0.7152, 0.0722));
    const top = max(max(c.r, c.g), c.b);
    const chroma = top.sub(min(min(c.r, c.g), c.b));
    const vibrance = float(0.1).mul(float(1).sub(chroma.div(max(top, 0.0001))));
    c.assign(max(mix(vec3(grey), c, saturation.add(vibrance)), vec3(0)));
    return vec4(c, 1);
  })();
  const pipelines = {
    balanced: new RenderPipeline(renderer, graded(false)),
    high: new RenderPipeline(renderer, graded(true)),
  };

  let preset: Preset = "low";

  function apply(next: Preset): void {
    preset = next;
    const lit = next !== "low";
    scene.remove(sky, gradient);
    if (lit) {
      const env = bake();
      scene.add(sky);
      scene.environment = env.texture;
      scene.environmentIntensity = SLICE.environment;
      scene.background = null;
      scene.fogNode = hazeNode(env.texture);
      sun.color.set(SLICE.sun.colour);
      sun.intensity = SLICE.sun.intensity;
      fill.color.set(SLICE.fill.sky);
      fill.groundColor.set(SLICE.fill.ground);
      fill.intensity = SLICE.fill.intensity;
      renderer.toneMapping = ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1;
    } else {
      scene.add(gradient);
      scene.environment = null;
      scene.background = null;
      scene.fogNode = hazeNode(null);
      sun.color.set(LIGHTING.sun.colour);
      sun.intensity = LIGHTING.sun.intensity;
      fill.intensity = LIGHTING.ambient.intensity;
      renderer.toneMapping = NoToneMapping;
    }
  }
  apply("low");

  return {
    async setPreset(next) {
      apply(next);
      await Promise.resolve();
    },
    render() {
      if (preset === "low") renderer.render(scene, camera);
      else pipelines[preset].render();
    },
  };
}
