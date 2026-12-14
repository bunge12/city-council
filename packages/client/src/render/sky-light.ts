// The sky's light on the city (M5.5-05): the atmospheric sky (sky.ts) baked
// into an environment that the physically based materials (materials.ts)
// read for their ambient and specular light, at a preset with `skyLight`.
// The sun does not move, so the environment is built once when such a
// preset is switched to, and freed at Low. It is never drawn per frame.
// The PMREM generator, with its 256 texel cube and its shaders, is kept
// after the first bake, so a later switch up bakes without compiling. The
// first bake builds those shaders in the switch's handler: a pause of the
// page then, never of a frame already drawing.
//
// Taken from the vertical slice's baked light (look-slice.ts, M5.5-02),
// itself after Slop New York's js/lighting.js (MIT License, Copyright (c)
// 2026 Mr.doob; the license in full in look-slice.ts). Changed: built at a
// preset switch rather than at the slice's, its settings in the render
// config.

import { BoxGeometry, Mesh, MeshBasicNodeMaterial, PMREMGenerator, Scene, type RenderTarget, type Texture, type WebGPURenderer } from "three/webgpu";
import { LIGHTING, SKY_ENVIRONMENT } from "./config";
import type { Sky } from "./sky";

export interface SkyEnvironment {
  /** The environment, baked now if it is not already. */
  texture(): Texture;
  /** Whether it is baked and held now. */
  built(): boolean;
  /** Frees it; the next `texture` bakes it again. */
  dispose(): void;
}

/**
 * The sky's environment, baked from `sky` the first time it is asked for.
 * `clear` runs the bake with the renderer's own target and MRT cleared, as
 * the render pipeline's compile may have left them (pipeline.ts).
 */
export function createSkyEnvironment(renderer: WebGPURenderer, sky: Sky, clear: <T>(draw: () => T) => T): SkyEnvironment {
  let baked: RenderTarget | null = null;
  let pmrem: PMREMGenerator | null = null;
  // The ground below the horizon, so a reflection that looks down finds ground and not the sky's dark underside.
  const groundGeometry = new BoxGeometry(1, 1, 1);
  const groundMaterial = new MeshBasicNodeMaterial({ color: LIGHTING.skyLit.ground });

  function bake(): RenderTarget {
    pmrem ??= new PMREMGenerator(renderer);
    const mesh = sky.atmospheric;
    // The sky mesh can have one parent: it goes back to the scene after the bake.
    const parent = mesh.parent;
    const visible = mesh.visible;
    const output = sky.output();
    const envScene = new Scene();
    const ground = new Mesh(groundGeometry, groundMaterial);
    ground.scale.set(SKY_ENVIRONMENT.far, 1, SKY_ENVIRONMENT.far);
    ground.position.y = -2;
    try {
      mesh.visible = true;
      sky.showSunDisc.value = 0;
      sky.showClouds.value = 0;
      sky.saturation.value = LIGHTING.skyLit.bake.saturation;
      sky.setOutput({ exposure: LIGHTING.skyLit.bake.exposure, shoulder: false });
      envScene.add(mesh, ground);
      const generator = pmrem;
      return clear(() => generator.fromScene(envScene, 0, SKY_ENVIRONMENT.near, SKY_ENVIRONMENT.far, { size: SKY_ENVIRONMENT.size }));
    } finally {
      sky.showSunDisc.value = 1;
      sky.showClouds.value = 1;
      sky.saturation.value = 1;
      sky.setOutput(output);
      envScene.remove(mesh);
      parent?.add(mesh);
      mesh.visible = visible;
    }
  }

  return {
    texture() {
      baked ??= bake();
      return baked.texture;
    },
    built: () => baked !== null,
    dispose() {
      baked?.dispose();
      baked = null;
    },
  };
}
