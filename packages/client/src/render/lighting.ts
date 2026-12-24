// The scene's light: one fixed sun and one ambient light, set up for the
// graphics preset in use. Low has a flat fill, Lambert materials and no
// shadows. Balanced and High are lit by the sky's environment (sky-light.ts)
// with a warmer, stronger sun and a weak sky and earth fill tuned to it
// (`LIGHTING.skyLit`), draw every lit surface as a physically based material
// (materials.ts), and the sun casts shadows through cascades centred ahead of
// the camera (shadow-cascades.ts): two at Balanced, three at High.
//
// Shadows, the physically based materials and the environment cost new
// shaders for every lit material. They are compiled before the switch, on a
// stand-in scene that shares the real scene's geometry and copies of its
// materials lit the new way, so the frame loop keeps drawing the old
// lighting meanwhile and no frame waits for them. On load
// the loading screen covers the wait (main.ts, `finishStartView`).

import { uniform } from "three/tsl";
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
import { cloudShade } from "./clouds";
import { LIGHTING, SHADOWS, type Backend } from "./config";
import { isLitMaterial, physicalTwin, setPhysicalMaterials } from "./materials";
import { lightingFor, type Cascade, type LightingSettings, type Preset } from "./presets";
import { mixSignature, type FoundCasters } from "./frame-signature";
import { useCascades, type CascadeShadowNode } from "./shadow-cascades";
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

const sunDir = new Vector3(...LIGHTING.sun.direction).normalize();
const sunRight = new Vector3(0, 1, 0).cross(sunDir).normalize();
const sunUp = new Vector3().crossVectors(sunDir, sunRight);

/** How far `offset` reaches across the sun's view, along either axis of a shadow map: the larger of the two, metres. */
function acrossSun(offset: Vec3): number {
  const [x, y, z] = offset;
  return Math.max(Math.abs(x * sunRight.x + y * sunRight.y + z * sunRight.z), Math.abs(x * sunUp.x + y * sunUp.y + z * sunUp.z));
}

/**
 * Where each cascade centres, smallest first: the ground point the camera
 * looks at, but no further across the ground than the cascade's own range
 * (`shadowFocus`), so a small cascade starts at the camera's feet. Each is
 * snapped to its own texel grid (`snapToTexels`).
 */
export function cascadeCentres(eye: Vec3, forward: Vec3, groundAt: (x: number, z: number) => number, cascades: readonly Cascade[], sun: Vec3): Vec3[] {
  return cascades.map((c) => snapToTexels(shadowFocus(eye, forward, groundAt, c.range), sun, cascadeTexel(c)));
}

/** The side of one of a cascade's texels, metres. */
export function cascadeTexel(c: Cascade): number {
  return (2 * c.range) / c.mapSize;
}

/** What casts a shadow now, as the view tells the lighting each frame. */
export interface ShadowCasters {
  /** Every shown caster now, from which each cascade takes the signature of those its map draws (`findCasters`). */
  find(): FoundCasters;
  /** Calls `visit` with the ground point of each building going up, which the construction tick raises in the shader. */
  rising(visit: (x: number, y: number, z: number) => void): void;
  /** The construction tick on screen, or null. */
  tick: number | null;
}

/** What the lighting reports, for tests and the debug panel. */
export interface LightingReport {
  preset: Preset;
  shadows: boolean;
  /** Half-width of the square the largest cascade covers, metres, or 0. */
  shadowRange: number;
  /** The largest cascade's side in texels, or 0. */
  shadowMapSize: number;
  /** The cascades drawn, smallest first, with where each centres now. */
  cascades: { range: number; mapSize: number; centre: Vec3 | null }[];
  /** The sky's environment, sun and fill are on. */
  skyLight: boolean;
  /** The lit materials are physically based. */
  physical: boolean;
  /** Whether the sky's environment is baked and held now: at a preset with sky light, and not at Low. */
  environment: boolean;
  /** Where the largest cascade centres now: on the ground the camera looks at, unless that is further than its range. */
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
  /**
   * Moves the shadow maps to follow the camera. Call before each frame. A
   * map is drawn again only when its cascade moved or what casts in it
   * changed (`ShadowCasters`), which is asked only when the preset draws
   * shadows.
   */
  update(camera: Camera, groundAt: ((x: number, z: number) => number) | null, casters: ShadowCasters): void;
  /** Has the next frame draw every shadow map, as a frame did before they were kept (frame-figures.ts counts such a frame). */
  redrawShadows(): void;
  /**
   * For tests: draws the preset on screen with or without the sun's shadows, and
   * nothing else changed, so a test can tell a shadow's edge from a thing's
   * (e2e/shadow-pan.spec.ts). Stays until called again, across presets.
   */
  showShadows(on: boolean): void;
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

/** The colour and intensity the sun's light carries before the clouds, which `apply` sets: its colour node reads it. */
const SUN_LIGHT = "sunLight";

/**
 * Gives `light` a colour node of its colour times its intensity, times the
 * clouds' shade over the point it lights (clouds.ts, M5.5-15). With a colour
 * node of its own three.js no longer multiplies the intensity in, so `apply`
 * keeps the colour this reads.
 */
function cloudLit(light: DirectionalLight): void {
  const lit = new Color().copy(light.color).multiplyScalar(light.intensity);
  light.userData[SUN_LIGHT] = lit;
  (light as DirectionalLight & { colorNode: unknown }).colorNode = uniform(lit).mul(cloudShade());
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
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = SHADOWS.depth * 2;
  cloudLit(sun);
  /** As many cascades as any preset draws: the shader is the same at Balanced and High. */
  const cascadeCount = SHADOWS.cascades.high.length;
  const cascades = useCascades(sun, cascadeCount);
  scene.add(sun, sun.target);

  const ambient = new HemisphereLight(LIGHTING.ambient.flat, LIGHTING.ambient.flat, LIGHTING.ambient.intensity);
  ambient.name = "ambient";
  scene.add(ambient);

  let settings: LightingSettings = lightingFor("low", backend);
  /** False while a test asks for the preset without its shadows. */
  let shadowsShown = true;
  let centres: Vec3[] | null = null;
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
  function apply(next: LightingSettings, light: DirectionalLight, fill: HemisphereLight, node: CascadeShadowNode): void {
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
    (light.userData[SUN_LIGHT] as Color | undefined)?.copy(light.color).multiplyScalar(light.intensity);
    const shadows = next.shadows;
    light.castShadow = shadows !== null;
    for (let i = 0; i < cascadeCount; i++) {
      const c = shadows?.[i];
      // A map of a new size is made at its next draw (three's ShadowNode sizes it each time).
      node.configure(i, c ? { ...c, normalBias: SHADOWS.normalBiasTexels * cascadeTexel(c), slack: SHADOWS.slackTexels } : null);
    }
  }
  apply(settings, sun, ambient, cascades);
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
    // A clone has no colour node: the same as the sun's, so the shaders compiled are the ones the sun needs.
    cloudLit(light);
    const fill = ambient.clone();
    // The clone's own cascades: the same shader as the sun's, as the same count.
    const clone = useCascades(light, cascadeCount);
    apply(next, light, fill, clone);
    const proxy = standInScene(scene, next.physical);
    proxy.environment = environmentFor(next);
    proxy.environmentIntensity = LIGHTING.skyLit.environment;
    proxy.add(light, light.target, fill);
    try {
      await compile(proxy, camera, next.preset);
    } finally {
      // The compile made the clone's maps on the GPU, 32 MB each: the programs stay cached, the maps go.
      clone.dispose();
    }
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
    apply(settings, sun, ambient, cascades);
    if (!shadowsShown) sun.castShadow = false;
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
    update(cam, groundAt, casters) {
      camera = cam;
      const shadows = settings.shadows;
      if (!shadows || !groundAt) {
        centres = null;
        return;
      }
      cam.getWorldDirection(tmpDir);
      const eye: Vec3 = [cam.position.x, cam.position.y, cam.position.z];
      centres = cascadeCentres(eye, [tmpDir.x, tmpDir.y, tmpDir.z], groundAt, shadows, LIGHTING.sun.direction);
      const found = casters.find();
      // A cascade with a building going up in it takes the tick, which raises the building, into its signature.
      const tick = casters.tick;
      const ticking = shadows.map(() => false);
      if (tick !== null) {
        casters.rising((x, y, z) => {
          for (let i = 0; i < ticking.length; i++) {
            const at = centres?.[i];
            const c = shadows[i];
            // Its map reaches `slackTexels` past the square, and may be kept while the square moves over that.
            if (at && c && !ticking[i]) ticking[i] = acrossSun([x - at[0], y - at[1], z - at[2]]) <= c.range + 2 * SHADOWS.slackTexels * cascadeTexel(c) + SHADOWS.risingReach;
          }
        });
      }
      const d = tmpDir.set(...LIGHTING.sun.direction).normalize();
      centres.forEach((at, i) => {
        const c = shadows[i];
        const texel = c ? cascadeTexel(c) : 0;
        const casting = (shadowCamera: Camera): number => {
          const signature = found.signature(shadowCamera, texel);
          return ticking[i] && tick !== null ? mixSignature(signature, tick) : signature;
        };
        cascades.place(i, [at[0] + d.x * SHADOWS.depth, at[1] + d.y * SHADOWS.depth, at[2] + d.z * SHADOWS.depth], at, casting);
      });
    },
    redrawShadows() {
      cascades.redraw();
    },
    showShadows(on) {
      shadowsShown = on;
      sun.castShadow = on && settings.shadows !== null;
    },
    report() {
      return {
        preset: settings.preset,
        shadows: settings.shadows !== null,
        shadowRange: settings.shadows?.at(-1)?.range ?? 0,
        shadowMapSize: settings.shadows?.at(-1)?.mapSize ?? 0,
        cascades: (settings.shadows ?? []).map((c, i) => ({ ...c, centre: centres?.[i] ?? null })),
        skyLight: settings.skyLight,
        physical: settings.physical,
        environment: environment?.built() ?? false,
        focus: centres?.at(-1) ?? null,
      };
    },
  };
}

/** The colour the frame is cleared to, under the sky (sky.ts). */
export function skyColour(): Color {
  return new Color(LIGHTING.sky);
}
