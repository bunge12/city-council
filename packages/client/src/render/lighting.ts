// The scene's light: one fixed sun and one ambient light, set up for the
// graphics preset in use. Low has a flat fill, Lambert materials and no
// shadows. Balanced and High are lit by the sky's environment (sky-light.ts)
// with a warmer, stronger sun and a weak sky and earth fill tuned to it
// (`LIGHTING.skyLit`), draw every lit surface as a physically based material
// (materials.ts), and the sun casts shadows from one shadow map that follows
// the point the camera looks at.
//
// Shadows, the physically based materials and the environment cost new
// shaders for every lit material. They are compiled before the switch, on a
// stand-in scene that shares the real scene's geometry and copies of its
// materials lit the new way, so the frame loop keeps drawing the old
// lighting meanwhile and the first frame never waits for them.

import {
  Color,
  DirectionalLight,
  HemisphereLight,
  InstancedMesh,
  Mesh,
  Scene,
  Vector3,
  type BufferGeometry,
  type Camera,
  type Material,
  type Object3D,
  type Texture,
  type WebGPURenderer,
} from "three/webgpu";
import { LIGHTING, SHADOWS, type Backend } from "./config";
import { isLitMaterial, physicalTwin, setPhysicalMaterials } from "./materials";
import { lightingFor, type LightingSettings, type Preset } from "./presets";
import type { SkyEnvironment } from "./sky-light";

/** A world point as x, y, z in metres. */
export type Vec3 = readonly [number, number, number];

/**
 * Where the shadow map centres: the ground point the camera looks at, found
 * by marching the view ray down to `groundAt`, but never more than `range`
 * metres from the camera across the ground, so shadows stay near the camera
 * when it looks at the horizon.
 */
export function shadowFocus(eye: Vec3, forward: Vec3, groundAt: (x: number, z: number) => number, range: number): Vec3 {
  const [ex, ey, ez] = eye;
  const [fx, fy, fz] = forward;
  const across = Math.hypot(fx, fz);
  // How far along the ray the camera may look before the cap applies.
  const cap = across > 1e-6 ? range / across : 0;
  let t = cap;
  if (fy < -1e-6) {
    // Two refinements of the plane through the ground below, then the ground at the hit.
    let ground = groundAt(ex, ez);
    for (let k = 0; k < 3; k++) {
      const hit = (ground - ey) / fy;
      if (!(hit > 0)) break;
      t = Math.min(hit, cap);
      ground = groundAt(ex + fx * t, ez + fz * t);
    }
  }
  const x = ex + fx * t;
  const z = ez + fz * t;
  return [x, groundAt(x, z), z];
}

/**
 * Moves `focus` to the nearest point on the shadow map's texel grid, seen
 * from the sun, so the shadows of things standing still do not crawl as the
 * camera pans. The axes match a DirectionalLight's shadow camera, which looks
 * down `-sun` with +y up.
 */
export function snapToTexels(focus: Vec3, sun: Vec3, texel: number): Vec3 {
  const d = new Vector3(...sun).normalize();
  const right = new Vector3(0, 1, 0).cross(d).normalize();
  const up = new Vector3().crossVectors(d, right);
  const p = new Vector3(...focus);
  const u = Math.round(p.dot(right) / texel) * texel;
  const v = Math.round(p.dot(up) / texel) * texel;
  const w = p.dot(d);
  const out = right.multiplyScalar(u).add(up.multiplyScalar(v)).add(d.multiplyScalar(w));
  return [out.x, out.y, out.z];
}

/** What the lighting reports, for tests and the debug panel. */
export interface LightingReport {
  preset: Preset;
  shadows: boolean;
  /** Half-width of the square the shadow map covers, metres, or 0. */
  shadowRange: number;
  shadowMapSize: number;
  /** The sky's environment, sun and fill are on. */
  skyLight: boolean;
  /** The lit materials are physically based. */
  physical: boolean;
  /** Whether the sky's environment is baked and held now: at a preset with sky light, and not at Low. */
  environment: boolean;
  /** Where the shadow map centres now. */
  focus: Vec3 | null;
}

export interface Lighting {
  /** The preset whose lighting is on screen. */
  preset(): Preset;
  /**
   * Switches to `preset`. Shaders it needs are compiled first, off the frame
   * loop, and the switch lands once they are ready. A later call wins over
   * an earlier one still compiling.
   */
  setPreset(preset: Preset): Promise<void>;
  /**
   * Compiles the shaders `preset` needs, off the frame loop, without
   * switching. Resolves true when nothing newer was asked for meanwhile, so
   * the caller may `land` it once the rest of the frame is ready too.
   */
  prepare(preset: Preset): Promise<boolean>;
  /** Switches to `preset` now: call after `prepare`, or its shaders compile on the frame that needs them. */
  land(preset: Preset): void;
  /** Gives the lighting the sky's environment, which it bakes at the first switch to a preset with sky light. */
  useSkyEnvironment(environment: SkyEnvironment): void;
  /** Moves the shadow map to follow the camera. Call before each frame. */
  update(camera: Camera, groundAt: ((x: number, z: number) => number) | null): void;
  report(): LightingReport;
}

const tmpDir = new Vector3();

/** A key for the shader a mesh needs: its material, its attributes and how it is drawn. */
function shaderKey(mesh: Mesh): string {
  const g = mesh.geometry as BufferGeometry;
  const attrs = Object.keys(g.attributes).sort().join(",");
  const inst = mesh instanceof InstancedMesh ? `i${mesh.instanceColor ? "c" : ""}` : "m";
  const material = mesh.material as Material | Material[];
  const mats = Array.isArray(material) ? material.map((m) => m.uuid).join("+") : material.uuid;
  return `${mats}|${attrs}|${inst}|${g.index ? "x" : "-"}|${mesh.castShadow ? 1 : 0}${mesh.receiveShadow ? 1 : 0}`;
}

/**
 * Compiles the shaders of a stand-in scene as `preset` will draw them: to
 * the canvas, or into the render pipeline's scene pass at a preset that has
 * one (pipeline.ts).
 */
export type Compile = (proxy: Scene, camera: Camera, preset: Preset) => Promise<void>;

/**
 * A stand-in for `scene`'s shaders: one mesh per distinct shader in it,
 * sharing its geometry and material, with the scene's fog and environment
 * and none of its lights, which the caller adds as it wants them. With
 * `physical` given, each lit material (materials.ts) is a copy lit that way,
 * so the stand-in builds the shaders a switch to it will need.
 */
export function standInScene(scene: Scene, physical?: boolean): Scene {
  const proxy = new Scene();
  // Marks a whole-scene stand-in, which the pipeline takes as its scene compiled (pipeline.ts).
  proxy.userData["standIn"] = true;
  proxy.fogNode = scene.fogNode;
  proxy.environment = scene.environment;
  proxy.environmentIntensity = scene.environmentIntensity;
  const seen = new Set<string>();
  const twins = new Map<Material, Material>();
  const lit = (m: Material): Material => {
    if (physical === undefined || !isLitMaterial(m)) return m;
    let twin = twins.get(m);
    if (!twin) {
      twin = physicalTwin(m, physical);
      twins.set(m, twin);
    }
    return twin;
  };
  scene.traverse((o: Object3D) => {
    if (!(o instanceof Mesh) || o.parent === null) return;
    if (!(o.geometry as BufferGeometry).getAttribute("position")) return;
    const key = shaderKey(o);
    if (seen.has(key)) return;
    seen.add(key);
    let stand: Mesh;
    const material = Array.isArray(o.material) ? (o.material as Material[]).map(lit) : lit(o.material as Material);
    if (o instanceof InstancedMesh) {
      const inst = new InstancedMesh(o.geometry, material, o.count);
      inst.instanceMatrix = o.instanceMatrix;
      inst.instanceColor = o.instanceColor;
      stand = inst;
    } else {
      stand = new Mesh(o.geometry, material);
    }
    stand.castShadow = o.castShadow;
    stand.receiveShadow = o.receiveShadow;
    stand.renderOrder = o.renderOrder;
    stand.frustumCulled = false;
    proxy.add(stand);
  });
  return proxy;
}

/**
 * Adds the sun and the ambient light to `scene`, lit as Low until `setPreset`
 * says otherwise. `compile` compiles the shaders a switch needs before it
 * lands; by default to the canvas.
 */
export function createLighting(renderer: WebGPURenderer, scene: Scene, backend: Backend, compile: Compile = (proxy, camera) => renderer.compileAsync(proxy, camera)): Lighting {
  // Always on: whether a frame draws shadows is the sun's castShadow. Turning
  // the renderer's flag on and off would change every material's shaders.
  renderer.shadowMap.enabled = true;

  const sun = new DirectionalLight(LIGHTING.sun.colour, LIGHTING.sun.intensity);
  sun.name = "sun";
  sun.position.set(...LIGHTING.sun.direction);
  sun.castShadow = false;
  sun.shadow.bias = SHADOWS.bias;
  sun.shadow.normalBias = SHADOWS.normalBias;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = SHADOWS.depth * 2;
  scene.add(sun, sun.target);

  const ambient = new HemisphereLight(LIGHTING.ambient.flat, LIGHTING.ambient.flat, LIGHTING.ambient.intensity);
  ambient.name = "ambient";
  scene.add(ambient);

  let settings: LightingSettings = lightingFor("low", backend);
  let focus: Vec3 | null = null;
  /** Bumped by every setPreset, so a slow compile does not land after a newer choice. */
  let request = 0;

  let environment: SkyEnvironment | null = null;
  /** Compiles running now: the environment is not freed under one that reads it. */
  let compiling = 0;

  /** Frees the environment when the preset on screen does not light with it and no compile reads it. */
  function freeEnvironment(): void {
    if (!settings.skyLight && compiling === 0) environment?.dispose();
  }

  /** Sets the sun and the fill up as `next` lights them. Uniforms only: no shader changes. */
  function apply(next: LightingSettings, light: DirectionalLight, fill: HemisphereLight): void {
    if (next.skyLight) {
      const lit = LIGHTING.skyLit;
      light.color.set(lit.sun.colour);
      light.intensity = lit.sun.intensity;
      fill.color.set(lit.fill.sky);
      fill.groundColor.set(lit.fill.ground);
      fill.intensity = lit.fill.intensity;
    } else {
      light.color.set(LIGHTING.sun.colour);
      light.intensity = LIGHTING.sun.intensity;
      fill.color.set(LIGHTING.ambient.flat);
      fill.groundColor.set(LIGHTING.ambient.flat);
      fill.intensity = LIGHTING.ambient.intensity;
    }
    const shadows = next.shadows;
    light.castShadow = shadows !== null;
    if (shadows) {
      const cam = light.shadow.camera;
      cam.left = -shadows.range;
      cam.right = shadows.range;
      cam.top = shadows.range;
      cam.bottom = -shadows.range;
      cam.updateProjectionMatrix();
      if (light.shadow.mapSize.x !== shadows.mapSize) {
        light.shadow.mapSize.set(shadows.mapSize, shadows.mapSize);
        // A shadow map of the old size is thrown away and made again at the next frame.
        light.shadow.map?.dispose();
        light.shadow.map = null;
      }
    }
  }
  apply(settings, sun, ambient);
  setPhysicalMaterials(settings.physical);

  /** The environment `next` lights the scene with, baked now if it is not already, or null. */
  function environmentFor(next: LightingSettings): Texture | null {
    if (!next.skyLight || !environment) return null;
    return environment.texture();
  }

  /**
   * Compiles the shaders `next` needs on a stand-in scene (`standInScene`),
   * lit by a copy of the lights set up as `next`. Shader programs are cached
   * by their code, so when the real scene switches it finds them ready.
   */
  async function compileFor(next: LightingSettings, camera: Camera): Promise<void> {
    const light = sun.clone();
    const fill = ambient.clone();
    apply(next, light, fill);
    const proxy = standInScene(scene, next.physical);
    proxy.environment = environmentFor(next);
    proxy.environmentIntensity = LIGHTING.skyLit.environment;
    proxy.add(light, light.target, fill);
    await compile(proxy, camera, next.preset);
  }

  let camera: Camera | null = null;

  /** Whether switching from `now` to `next` needs shaders the scene has not drawn. The light's colours are uniforms. */
  function newShaders(now: LightingSettings, next: LightingSettings): boolean {
    return (next.shadows !== null && now.shadows === null) || (next.physical && !now.physical) || (next.skyLight && !now.skyLight);
  }

  async function prepare(preset: Preset): Promise<boolean> {
    const mine = ++request;
    const next = lightingFor(preset, backend);
    if (newShaders(settings, next) && camera) {
      compiling++;
      try {
        await compileFor(next, camera);
      } catch {
        // The switch still lands; its shaders then compile on the frame that needs them.
      } finally {
        compiling--;
        // A switch to Low that landed meanwhile left the environment for this compile to finish with.
        freeEnvironment();
      }
    }
    return mine === request;
  }

  function land(preset: Preset): void {
    settings = lightingFor(preset, backend);
    apply(settings, sun, ambient);
    setPhysicalMaterials(settings.physical);
    scene.environment = environmentFor(settings);
    scene.environmentIntensity = LIGHTING.skyLit.environment;
    // Low holds no environment: it is baked again at the next switch up.
    freeEnvironment();
  }

  return {
    preset: () => settings.preset,
    async setPreset(preset) {
      if (await prepare(preset)) land(preset);
    },
    prepare,
    land,
    useSkyEnvironment(env) {
      environment = env;
    },
    update(cam, groundAt) {
      camera = cam;
      const shadows = settings.shadows;
      if (!shadows || !groundAt) {
        focus = null;
        return;
      }
      cam.getWorldDirection(tmpDir);
      const eye: Vec3 = [cam.position.x, cam.position.y, cam.position.z];
      const raw = shadowFocus(eye, [tmpDir.x, tmpDir.y, tmpDir.z], groundAt, shadows.range);
      const at = snapToTexels(raw, LIGHTING.sun.direction, (2 * shadows.range) / shadows.mapSize);
      focus = at;
      const d = tmpDir.set(...LIGHTING.sun.direction).normalize();
      sun.target.position.set(...at);
      sun.position.set(at[0] + d.x * SHADOWS.depth, at[1] + d.y * SHADOWS.depth, at[2] + d.z * SHADOWS.depth);
      sun.target.updateMatrixWorld();
      sun.updateMatrixWorld();
    },
    report() {
      return {
        preset: settings.preset,
        shadows: settings.shadows !== null,
        shadowRange: settings.shadows?.range ?? 0,
        shadowMapSize: settings.shadows?.mapSize ?? 0,
        skyLight: settings.skyLight,
        physical: settings.physical,
        environment: environment?.built() ?? false,
        focus,
      };
    },
  };
}

/** The colour the frame is cleared to, under the sky (sky.ts). */
export function skyColour(): Color {
  return new Color(LIGHTING.sky);
}
