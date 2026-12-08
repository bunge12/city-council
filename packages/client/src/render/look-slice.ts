// The vertical slice (M5.5-02, #655): a throwaway probe of the M5.5 look,
// judged on the look lab's pictures and not on its code. It is on only when
// the address asks for `?look=slice`, which no player's does, and every
// number it uses is written here rather than in the render config: issues
// 03 to 15 each take a part of it into the real look, with its config and
// its preset plumbing, and remove that part from here. The close-out checks
// this file is gone.
//
// What it draws, by preset, to show what each would keep:
// - Low: the lot ground (house generators, theme/), today's flat light. One
//   pass, no post-processing.
// - Balanced: the sky lighting the scene from a baked environment map, the
//   sun and the fill retuned for it, and physically based materials
//   (`litMaterial`), through the render pipeline every scene has now
//   (pipeline.ts, M5.5-04): ambient occlusion, filmic tone mapping and one
//   colour grade.
// - High: Balanced, with the pipeline's bloom.
//
// The sky and the haze it drew at first serve every scene now (sky.ts,
// M5.5-03). The slice still bakes that sky into the light on the city, and
// takes the sky's light linear into its tone-mapped frame. The
// post-processing it ported moved to pipeline.ts (M5.5-04), which now
// serves every scene; the slice sets the exposure its brighter light needs.
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/lighting.js and js/post-processing.js, MIT License, Copyright (c) 2026
// Mr.doob. Changed: one fixed daylight in place of its times of day, no
// moon, no cascaded SunLight (our own shadow map stays), the post-processing ported to three.js 0.187's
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

import { float } from "three/tsl";
import {
  BoxGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  MeshStandardNodeMaterial,
  PMREMGenerator,
  Scene,
  type DirectionalLight,
  type HemisphereLight,
  type Node,
  type RenderTarget,
  type WebGPURenderer,
} from "three/webgpu";
import { LIGHTING, PIPELINE } from "./config";
import type { FramePipeline } from "./pipeline";
import type { Sky } from "./sky";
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
  /** The sky's light as the slice's tone-mapped frame takes it, linear, and how saturated it is baked into the light. */
  sky: { exposure: 0.14, bakedSaturation: 0.55 },
  /** The exposure its brighter light is tone mapped at, in the render pipeline (pipeline.ts) in place of `PIPELINE.exposure`. */
  exposure: 0.34,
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
  /** Sets the slice's light up for `preset`, after the lighting, the sky and the render pipeline have. */
  setPreset(preset: Preset): Promise<void>;
}

/**
 * Creates the slice's light on `scene`, lit by `sky`, drawn through
 * `pipeline`. Lit as Low until `setPreset` says otherwise. The ambient
 * occlusion, the tone mapping, the grade and the bloom are the render
 * pipeline's, which every scene has (M5.5-04): the slice sets only the
 * exposure its brighter light needs.
 */
export function createSliceFrame(renderer: WebGPURenderer, scene: Scene, sky: Sky, pipeline: FramePipeline): SliceFrame {
  const sun = scene.getObjectByName("sun") as DirectionalLight;
  const fill = scene.getObjectByName("ambient") as HemisphereLight;

  // The sky baked into an environment map once, for the fill.
  const pmrem = new PMREMGenerator(renderer);
  let baked: RenderTarget | null = null;
  function bake(): RenderTarget {
    if (baked) return baked;
    const mesh = sky.atmospheric;
    // The sky mesh can have one parent: it goes back to the scene after the bake.
    const parent = mesh.parent;
    const visible = mesh.visible;
    mesh.visible = true;
    const envScene = new Scene();
    // The ground below the horizon, so a reflection that looks down finds ground and not the sky's dark underside.
    const ground = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicNodeMaterial({ color: SLICE.envGround }));
    ground.scale.set(1000, 1, 1000);
    ground.position.y = -2;
    try {
      sky.showSunDisc.value = 0;
      sky.saturation.value = SLICE.sky.bakedSaturation;
      envScene.add(mesh, ground);
      baked = pipeline.clear(() => pmrem.fromScene(envScene, 0, 0.1, 1000));
    } finally {
      sky.showSunDisc.value = 1;
      sky.saturation.value = 1;
      envScene.remove(mesh);
      parent?.add(mesh);
      mesh.visible = visible;
    }
    return baked;
  }

  function apply(next: Preset): void {
    const lit = next !== "low";
    if (lit) {
      sky.setOutput({ exposure: SLICE.sky.exposure, shoulder: false });
      const env = bake();
      scene.environment = env.texture;
      scene.environmentIntensity = SLICE.environment;
      sun.color.set(SLICE.sun.colour);
      sun.intensity = SLICE.sun.intensity;
      fill.color.set(SLICE.fill.sky);
      fill.groundColor.set(SLICE.fill.ground);
      fill.intensity = SLICE.fill.intensity;
      pipeline.exposure.value = SLICE.exposure;
    } else {
      scene.environment = null;
      sun.color.set(LIGHTING.sun.colour);
      sun.intensity = LIGHTING.sun.intensity;
      fill.intensity = LIGHTING.ambient.intensity;
      pipeline.exposure.value = PIPELINE.exposure;
    }
  }
  apply("low");

  return {
    async setPreset(next) {
      apply(next);
      await Promise.resolve();
    },
  };
}
