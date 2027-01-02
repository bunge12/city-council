// The render pipeline (M5.5-04, #657): what a frame goes through at a preset
// with any of `ambientOcclusion`, `toneMapping`, `colourGrade` or `bloom`
// on, which today is Balanced and High. Low draws the scene to the canvas
// in one pass, as before.
//
// The scene pass writes four targets at once: the frame's light, its
// normals for the ambient occlusion, and the overlays' own colours and how
// much of each pixel they cover. The light is darkened by the occlusion
// (three.js's GTAO, then its denoiser), given the bloom, graded, and tone
// mapped. The overlays go over that last, before the output's conversion to
// sRGB, so the zoning, land value, budget and traffic colours, the tools'
// previews and marks and the plan layer keep the colours Low draws them in,
// and a legend's swatch matches the map at every preset.
//
// The reflections (M5.5-06, High on WebGPU): three.js's SSRNode marches a
// ray from each pixel that reflects through the scene pass's depth, and
// where it finds something on screen, that takes the place of the share of
// the pixel's light the surface reflects, before the grade. How much a pixel
// reflects and how rough it is go in the cover target's green and blue,
// which a lit material writes at every preset with the pipeline: its
// metalness, as far as its roughness lets it reflect, faded out with depth
// (`reflectionTarget`), and its roughness. So the scene pass's targets and
// every material's shader are the same at Balanced and High, and the switch
// between them compiles no material's shader again; the reflection pass's
// own quads compile on its first frame, as the bloom's do. Where the ray
// finds nothing on screen the light is left as it is, so the sky's
// environment each material reflects shows.
//
// An overlay's material says it is one through `hazeLess` (sky.ts), which
// calls `keepOverlayColour`. Every material writes the two overlay targets:
// an overlay its colour and its cover, anything else nothing, at its own
// alpha. The two targets take each material's own blending, as the light
// does (three.js leaves any target but the light unblended unless told), so
// a transparent overlay covers as far as it is opaque. A blend state's alpha
// channel adds rather than covers, so the cover has a colour channel of its
// own, one byte: a transparent car or fading building in front of an overlay
// then covers it as far as it is opaque, as it covers the light.
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/post-processing.js, MIT License, Copyright (c) 2026 Mr.doob (the
// notice is in slop-newyork-license.txt). Changed: three.js
// 0.187's RenderPipeline with its GTAO and denoiser in place of the
// occlusion Slop New York passes in; no vignette; the overlays drawn over
// the grade; tone mapping in the pipeline's own output node rather than the
// renderer's, so the overlays go in after it; settings in `PIPELINE`. The
// reflections from js/main.js (M5.5-06): its SSR set up as there, without
// its upscaling, its mask in the cover target's spare channels rather than
// targets of their own, and weighted by the material's metalness.

import { Fn, dot, float, max, metalness, min, mix, mrt, normalView, output, packNormalToRGB, pass, positionView, pow, roughness, sample, smoothstep, uniform, unpackRGBToNormal, vec3, vec4 } from "three/tsl";
import { acesFilmicToneMapping } from "three/tsl";
import { InstancedMesh, Mesh, type BufferGeometry, type InstancedBufferAttribute, BlendMode, MaterialBlending, NoToneMapping, RenderPipeline, SRGBColorSpace, UnsignedByteType, Vector2, Vector3, type Camera, type Material, type Node, type Object3D, type RenderTarget, type Scene, type WebGPURenderer } from "three/webgpu";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { denoise } from "three/addons/tsl/display/DenoiseNode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { ssr } from "three/addons/tsl/display/SSRNode.js";
import { PIPELINE, SKY, featureOn, type Backend, type Preset } from "./config";
import { standInScene } from "./lighting";
import { isLitMaterial } from "./materials";
import type { Sky } from "./sky";

/** What the pipeline does at a preset: each part on or off. */
export interface PipelineSettings {
  occlusion: boolean;
  toneMapping: boolean;
  grade: boolean;
  bloom: boolean;
  /** Screen space reflections (M5.5-06): High, on WebGPU only. */
  reflections: boolean;
}

/** The pipeline's parts at `preset` on `backend`, from `VISUAL_FEATURES`. */
export function pipelineFor(preset: Preset, backend: Backend): PipelineSettings {
  return {
    occlusion: featureOn("ambientOcclusion", preset, backend),
    toneMapping: featureOn("toneMapping", preset, backend),
    grade: featureOn("colourGrade", preset, backend),
    bloom: featureOn("bloom", preset, backend),
    reflections: featureOn("reflections", preset, backend),
  };
}

/** Whether `settings` need the scene pass and the post-processing, or the frame draws straight to the canvas. */
export function usesPipeline(settings: PipelineSettings): boolean {
  return settings.occlusion || settings.toneMapping || settings.grade || settings.bloom || settings.reflections;
}

/** The key `userData` marks an overlay's material by: its cover, 1 or a node. */
const OVERLAY = "overlayCover";

/**
 * Marks `material` as an overlay's, whose colour the pipeline draws over the
 * grade, as far as `cover` says its overlay colour covers it, all of it
 * when not given. Called by `hazeLess`, which keys the shader by it.
 */
export function keepOverlayColour(material: Material, cover?: Node<"float">): void {
  material.userData[OVERLAY] = cover ?? 1;
}

type Built = { material?: Material | null };

/** The key `userData` marks a material by whose pixels leave the normal under them as it was (`keepNormalUnder`). */
const KEEP_NORMAL = "keepNormal";

/**
 * Marks `material`'s pixels as leaving the normal target as it was under
 * them: a soft see-through thing standing in the air, such as a puff of
 * smoke, whose quad's normal would draw the occlusion as a dark square, or a
 * tint laid over a whole district (stop-areas.ts).
 */
export function keepNormalUnder(material: Material): void {
  material.userData[KEEP_NORMAL] = true;
  // three leaves `userData` out of the key it shares a built shader by (as in sky.ts, `hazeLess`), so without this one
  // alike but for the mark could be drawn with the other's shader, normals and all.
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()},keep-normal`;
}

/**
 * What a material writes to the normal target, blended as the material is:
 * its normal at full alpha, which every material's blending writes as it
 * is, or for one marked by `keepNormalUnder` nothing, at no alpha. Normal
 * blending is the only kind that does: a material with additive or other
 * blending would add its normal onto the one under it, and the occlusion and
 * reflections would read that sum.
 */
const normalTarget = Fn((builder: Built) => {
  if (builder.material?.userData[KEEP_NORMAL] === true) return vec4(0, 0, 0, 0);
  return vec4(packNormalToRGB(normalView), 1);
});

/** What a material writes to the overlay target: an overlay's colour, premultiplied by its cover unless blending does it, or nothing. */
const overlayTarget = Fn((builder: Built) => {
  const m = builder.material;
  const cover = m?.userData[OVERLAY] as Node<"float"> | number | undefined;
  if (m && cover !== undefined) {
    const c = typeof cover === "number" ? float(cover) : cover;
    // A transparent material is blended, by its alpha in this target; an opaque one writes it as it is.
    return m.transparent ? vec4(output.rgb, output.a.mul(c)) : vec4(output.rgb.mul(c), 1);
  }
  return vec4(0, 0, 0, output.a);
});

/**
 * How much a lit material reflects at this pixel, for the reflections: its
 * metalness, which is the water's Fresnel, as far as its roughness lets it
 * reflect, faded out with depth. Nothing for a Lambert material or one that
 * is not lit, nor for an overlay.
 */
function reflectionTarget(m: Material | null | undefined): Node<"float"> {
  if (!m || !isLitMaterial(m) || !m.physical) return float(0);
  const r = PIPELINE.reflections;
  const smooth = smoothstep(r.maxRoughness, r.roughFrom, roughness);
  const near = smoothstep(r.fadeTo, r.fadeFrom, positionView.z.negate());
  return metalness.mul(smooth).mul(near) as unknown as Node<"float">;
}

/**
 * What a material writes to the cover target, blended as the colour is: how
 * much of the pixel an overlay covers, in red; and in green and blue how much
 * the pixel reflects (`reflectionTarget`) and how rough it is, for the
 * reflections (M5.5-06). An overlay reflects nothing, so one over the water
 * hides the reflection as far as it covers it.
 */
const coverTarget = Fn((builder: Built) => {
  const m = builder.material;
  const cover = m?.userData[OVERLAY] as Node<"float"> | number | undefined;
  if (m && cover !== undefined) {
    const c = typeof cover === "number" ? float(cover) : cover;
    return m.transparent ? vec4(1, 0, 0, output.a.mul(c)) : vec4(c, 0, 0, 1);
  }
  if (m && isLitMaterial(m) && m.physical) return vec4(0, reflectionTarget(m), roughness, output.a);
  return vec4(0, 0, 0, output.a);
});

/** The parts of three.js's SSRNode `weighHits` reaches into: not in its types. */
interface SsrInternals {
  _buildSSRMaterial(): void;
  _ssrMaterial: Material & { fragmentNode: Node<"vec4"> | null };
}

/**
 * Makes `node`'s reflection texture hold in alpha the share of the light a
 * hit takes over, rather than the hit's distance in metres: the square of
 * how far short of `maxDistance` it is, as SSRNode weakens the hit's colour
 * by, and nothing on a miss. The texture is drawn at part of the frame's
 * size, filtered when read and blurred into its mips, so at the edge of
 * what the rays find, a pixel holds part hit and part miss: its colour then
 * falls off with how much of it hit, and so does this weight. A distance
 * did not: a pixel a hundredth hit still read as a whole hit, and the sky
 * it replaced gave way to a fraction of the colour, a dark outline round
 * every reflection, flickering with the waves.
 */
function weighHits(node: SsrInternals, maxDistance: number): void {
  const build = node._buildSSRMaterial.bind(node);
  node._buildSSRMaterial = () => {
    build();
    const shaded = node._ssrMaterial.fragmentNode;
    if (!shaded) return;
    const along = float(1).sub(shaded.a.div(maxDistance).clamp(0, 1));
    node._ssrMaterial.fragmentNode = vec4(shaded.rgb, shaded.a.greaterThan(0).select(along.mul(along), 0)) as unknown as Node<"vec4">;
  };
}

/** What the pipeline reports, for tests and the debug panel. */
export interface PipelineReport extends PipelineSettings {
  preset: Preset;
  /** Whether the frame goes through the scene pass and post-processing, or straight to the canvas. */
  on: boolean;
}

export interface FramePipeline {
  /**
   * Sets the frame up for `preset`, after the lighting and the sky have.
   * The scene's shaders for the scene pass compile first, off the frame
   * loop, the first time a preset needs them. A later call wins over an
   * earlier one still compiling.
   */
  setPreset(preset: Preset): Promise<void>;
  /** Draws a frame as the preset shows it: to the canvas, or into `target` (the first-run benchmark). */
  render(target?: RenderTarget | null): void;
  /**
   * Compiles `object`'s shaders as `preset` draws them, lit as `targetScene`
   * when given (`renderer.compileAsync`): into the scene pass at a preset
   * with the pipeline, to the canvas otherwise.
   */
  compile(object: Object3D, camera: Camera, preset: Preset, targetScene?: Scene): Promise<void>;
  /**
   * Runs `draw` with the renderer drawing to the canvas and no MRT, as a
   * compile into the scene pass may have left it otherwise meanwhile: for
   * anything that draws outside the frame, such as the benchmark.
   */
  clear<T>(draw: () => T): T;
  /** The exposure the light is tone mapped at, `PIPELINE.exposure` unless the vertical slice, whose light is brighter, sets its own. */
  readonly exposure: { value: number };
  report(): PipelineReport;
}

/**
 * Starts a new frame of three's node updates, as its animation loop does before each frame. A draw outside the
 * loop (`view.flush`, test addresses only) needs it: the scene pass draws once a frame, so a second draw in the
 * frame the loop last drew shows the scene as that frame drew it. three has no public call for this, so it reaches
 * the renderer's node frame, and says so loudly if a new three moved it.
 */
export function startNodeFrame(renderer: WebGPURenderer): void {
  const frame = (renderer as unknown as { _nodes?: { nodeFrame?: { update?: () => void } } | null })._nodes?.nodeFrame;
  if (typeof frame?.update !== "function") throw new Error("three's renderer has no node frame to start: see startNodeFrame");
  frame.update();
}

/**
 * A queued shader compile borrows geometry and instance buffers. The camera
 * can move while three.js yields between shaders, so the owner may dispose a
 * buffer before the compiler uploads it again. Release those late uploads
 * when the compile settles, leaving everything still in use alone.
 */
export function watchCompileBuffers(root: Object3D): () => void {
  type Resource = BufferGeometry | InstancedBufferAttribute;
  const borrowed = new Set<Resource>();
  const retired = new Set<Resource>();
  root.traverse((object) => {
    if (object instanceof Mesh) borrowed.add(object.geometry);
    if (object instanceof InstancedMesh) {
      borrowed.add(object.instanceMatrix);
      if (object.instanceColor) borrowed.add(object.instanceColor);
    }
  });
  const retire = (event: { target: Resource }) => retired.add(event.target);
  for (const buffer of borrowed) buffer.addEventListener("dispose", retire);
  return () => {
    for (const buffer of borrowed) buffer.removeEventListener("dispose", retire);
    for (const buffer of retired) buffer.dispose();
  };
}

/** The multisampled scene attachments shared by Balanced and High. */
export function createScenePass(scene: Scene, camera: Camera) {
  const scenePass = pass(scene, camera);
  const targets = mrt({ output, normal: normalTarget(), overlay: overlayTarget(), cover: coverTarget() });
  // Blended as each material says, as the light is: three.js leaves the others unblended.
  targets.setBlendMode("normal", new BlendMode(MaterialBlending));
  targets.setBlendMode("overlay", new BlendMode(MaterialBlending));
  targets.setBlendMode("cover", new BlendMode(MaterialBlending));
  scenePass.setMRT(targets);
  scenePass.getTexture("normal").type = UnsignedByteType;
  // Cover also carries reflectivity and roughness for High on WebGPU.
  scenePass.getTexture("cover").type = UnsignedByteType;
  // The overlay holds display colours. An sRGB byte preserves dark legend shades
  // that a linear byte rounds away. The GPU blends and samples in linear light,
  // leaving alpha linear and keeping the same MSAA coverage as the HDR scene.
  const overlayTexture = scenePass.getTexture("overlay");
  overlayTexture.type = UnsignedByteType;
  overlayTexture.colorSpace = SRGBColorSpace;
  return scenePass;
}

/** Creates the pipeline for `scene`, drawn by `camera` through `renderer`. As Low, straight to the canvas, until `setPreset` says otherwise. */
export function createPipeline(renderer: WebGPURenderer, scene: Scene, camera: Camera, backend: Backend, sky: Sky): FramePipeline {
  // Tone mapping is the pipeline's own: the renderer's stays off, so the canvas at Low and every pass are untouched by it.
  renderer.toneMapping = NoToneMapping;

  const scenePass = createScenePass(scene, camera);
  const colour = scenePass.getTextureNode("output");
  const depth = scenePass.getTextureNode("depth");
  const normalTexture = scenePass.getTextureNode("normal");
  // Sampled where the occlusion and its denoiser ask, not at this pixel: both read the normals round each point.
  const normals = sample((uv) => unpackRGBToNormal(normalTexture.sample(uv).rgb));
  const overlay = scenePass.getTextureNode("overlay");
  const cover = scenePass.getTextureNode("cover");

  /** The reflections, made the first time a preset asks for them. */
  let reflected: Node<"vec4"> | null = null;
  function reflections(): Node<"vec4"> {
    if (reflected) return reflected;
    const r = PIPELINE.reflections;
    // The cover target holds how much each pixel reflects in green and its roughness in blue (`coverTarget`).
    const node = ssr(colour, depth, normals, { metalnessNode: cover.g, roughnessNode: cover.b, camera, binaryRefine: true });
    node.resolutionScale = r.resolution;
    node.blurQuality = r.blur;
    node.maxDistance.value = r.maxDistance;
    node.thickness.value = r.thickness;
    node.quality.value = r.quality;
    node.intensity.value = r.intensity;
    weighHits(node as unknown as SsrInternals, r.maxDistance);
    const found = node as unknown as Node<"vec4">;
    // A rough surface's reflection is blurred, and the blur must not spread it onto a pixel that reflects nothing.
    const reflects = smoothstep(0, 0.02, cover.g);
    // rgb: what it reflects of the city on screen, already weighted by the surface. a: the share of the light it
    // replaces. Both are filtered alike (`weighHits`), so where a hit gives way to a miss they fade out together.
    reflected = vec4(found.rgb.mul(reflects), found.a.mul(cover.g).mul(reflects).clamp(0, 1)) as unknown as Node<"vec4">;
    return reflected;
  }

  const o = PIPELINE.occlusion;
  const occlusion = ao(depth, normals, camera);
  occlusion.radius.value = o.radius;
  occlusion.thickness.value = o.thickness;
  occlusion.scale.value = o.scale;
  occlusion.samples.value = o.samples;
  occlusion.resolutionScale = o.resolution;
  const denoised = denoise(occlusion.getTextureNode(), depth, normals, camera);
  denoised.lumaPhi.value = o.denoise.lumaPhi;
  denoised.depthPhi.value = o.denoise.depthPhi;
  denoised.normalPhi.value = o.denoise.normalPhi;
  denoised.radius.value = o.denoise.radius;

  const g = PIPELINE.grade;
  const exposure = uniform(PIPELINE.exposure);
  const contrast = uniform(g.contrast);
  const saturation = uniform(g.saturation);
  const balance = uniform(new Vector3(...g.balance));

  /** The output node for `s`: the light through each part that is on, then the overlays over it. Made once for each `s`. */
  function outputFor(s: PipelineSettings): Node<"vec4"> {
    // The light as plain expressions, not a variable assigned in steps: the bloom reads it in a pass of its own, where
    // only an expression carries the occlusion and the exposure with it.
    let light = max(colour.rgb, vec3(0)) as unknown as Node<"vec3">;
    if (s.occlusion) light = light.mul((denoised as unknown as Node<"vec4">).r) as unknown as Node<"vec3">;
    // Where the ray finds the city on screen, it takes the place of the sky the surface reflected there: the
    // reflected share of the light gives way to what it found. Unoccluded: the occlusion is of the light falling on it.
    if (s.reflections) {
      const r = reflections();
      light = light.mul(float(1).sub(r.a)).add(r.rgb) as unknown as Node<"vec3">;
    }
    if (s.toneMapping) light = light.mul(exposure) as unknown as Node<"vec3">;
    let glow: Node<"vec4"> | null = null;
    if (s.bloom) {
      const b = PIPELINE.bloom;
      const peak = max(max(light.x, light.y), light.z);
      const node = bloom(vec4(light.mul(float(b.ceiling).div(max(peak, b.ceiling))), 1), b.strength, b.radius, b.threshold);
      node.smoothWidth.value = b.smoothWidth;
      node.setResolutionScale(b.resolution);
      glow = node as unknown as Node<"vec4">;
    }
    const start = light;
    const bloomed = glow;
    return Fn(() => {
      const lit = (bloomed ? start.add(bloomed.rgb) : start).toVar();
      if (s.grade) {
        lit.mulAssign(balance);
        const luma = dot(lit, vec3(0.2126, 0.7152, 0.0722)).toVar();
        // Cool shadows and warm highlights, by multiplying, so black stays black.
        const shadows = mix(vec3(...g.shadowTint), vec3(1), smoothstep(g.shadowFrom, g.shadowTo, luma));
        const highlights = mix(vec3(1), vec3(...g.highlightTint), smoothstep(g.highlightFrom, g.highlightTo, luma));
        lit.mulAssign(shadows.mul(highlights));
        // Contrast about middle grey, every channel together.
        lit.mulAssign(pow(max(luma, 0.0001).div(0.18), contrast.sub(1)));
        const grey = dot(lit, vec3(0.2126, 0.7152, 0.0722));
        const top = max(max(lit.r, lit.g), lit.b);
        const chroma = top.sub(min(min(lit.r, lit.g), lit.b));
        const vibrance = float(g.vibrance).mul(float(1).sub(chroma.div(max(top, 0.0001))));
        lit.assign(max(mix(vec3(grey), lit, saturation.add(vibrance)), vec3(0)));
      }
      const shown = (s.toneMapping ? acesFilmicToneMapping(lit, float(1)) : lit) as unknown as Node<"vec3">;
      // The overlays over the graded light, as Low would draw them: their colour is premultiplied by their cover.
      return vec4(shown.mul(float(1).sub(cover.r)).add(overlay.rgb), 1);
    })() as unknown as Node<"vec4">;
  }

  /** One pipeline for each mix of parts asked for, made when first asked. */
  const pipelines = new Map<string, RenderPipeline>();
  function pipelineOf(s: PipelineSettings): RenderPipeline {
    const key = `${+s.occlusion}${+s.toneMapping}${+s.grade}${+s.bloom}${+s.reflections}`;
    let p = pipelines.get(key);
    if (!p) {
      p = new RenderPipeline(renderer, outputFor(s));
      pipelines.set(key, p);
    }
    return p;
  }

  let preset: Preset = "low";
  let settings = pipelineFor("low", backend);
  let request = 0;
  /** Whether the scene's shaders have been compiled for the scene pass, once. Later shaders compile as they are first drawn, as at Low. */
  let compiled = false;
  const size = new Vector2();

  /** The compile running, if any: compiles go one after another, since two at once on one renderer left it drawing nothing (sky.ts). */
  let compiling: Promise<void> = Promise.resolve();

  function compile(object: Object3D, cam: Camera, at: Preset, targetScene?: Scene): Promise<void> {
    const release = watchCompileBuffers(object);
    const next = compiling.then(() => compileNow(object, cam, at, targetScene)).finally(release);
    compiling = next.catch(() => undefined);
    return next;
  }

  async function compileNow(object: Object3D, cam: Camera, at: Preset, targetScene?: Scene): Promise<void> {
    if (!usesPipeline(pipelineFor(at, backend))) {
      await renderer.compileAsync(object, cam, targetScene);
      return;
    }
    // The scene pass's target as its own compile sets it up (PassNode.compileAsync), so the programs match the ones the pass draws with.
    const target = scenePass.renderTarget;
    target.samples = renderer.samples;
    target.texture.type = renderer.getOutputBufferType();
    renderer.getDrawingBufferSize(size);
    scenePass.setSize(size.width, size.height);
    const before = renderer.getRenderTarget();
    const beforeMRT = renderer.getMRT();
    renderer.setRenderTarget(target);
    renderer.setMRT(scenePass.getMRT());
    try {
      // Held until the compile ends: each material's shader is built during it, and reads the target and the MRT
      // then. A frame drawn meanwhile clears them for itself (`render`, `clear`), and compiles go one at a time, so
      // none puts back another's.
      await renderer.compileAsync(object, cam, targetScene);
      // A whole-scene stand-in's compile (the lighting's, at the switch to shadows) covers the one `setPreset` would make: building
      // every material's nodes again for a proxy with other light ids costs seconds on a big city and saves nothing.
      if (!targetScene && object.userData["standIn"] === true) compiled = true;
    } finally {
      renderer.setRenderTarget(before);
      renderer.setMRT(beforeMRT);
    }
  }

  /** Runs `draw` with the renderer's target and MRT cleared, as a compile into the scene pass may have left them, then puts them back. */
  function clear<T>(draw: () => T): T {
    const target = renderer.getRenderTarget();
    const targetMRT = renderer.getMRT();
    renderer.setRenderTarget(null);
    renderer.setMRT(null);
    try {
      return draw();
    } finally {
      renderer.setRenderTarget(target);
      renderer.setMRT(targetMRT);
    }
  }

  function apply(next: Preset, s: PipelineSettings): void {
    preset = next;
    settings = s;
    // The sky's light goes into the tone-mapped frame linear, or rolled off toward white where nothing tone maps it.
    sky.setOutput(s.toneMapping ? { exposure: PIPELINE.sky.exposure, shoulder: false } : { exposure: SKY.exposure, shoulder: SKY.shoulder });
  }

  return {
    async setPreset(next) {
      const mine = ++request;
      const s = pipelineFor(next, backend);
      if (usesPipeline(s) && !compiled) {
        try {
          // Only when nothing else compiled the scene into the scene pass: the lighting's switch to shadows does.
          const proxy = standInScene(scene);
          // The lights as the lighting set them for this preset; a directional light's clone brings a target of its own.
          for (const name of ["sun", "ambient"]) {
            const light = scene.getObjectByName(name)?.clone();
            if (!light) continue;
            proxy.add(light);
            const aimed = light as Object3D & { target?: Object3D };
            if (aimed.target) proxy.add(aimed.target);
          }
          await compile(proxy, camera, next);
          compiled = true;
        } catch {
          // The switch still lands; its shaders then compile on the frame that needs them.
        }
      }
      if (mine !== request) return;
      apply(next, s);
    },
    render(target = null) {
      clear(() => {
        // The pipeline's last pass draws into whatever target is set; its scene pass sets its own and puts this back.
        renderer.setRenderTarget(target);
        if (usesPipeline(settings)) pipelineOf(settings).render();
        else renderer.render(scene, camera);
      });
    },
    clear,
    compile,
    exposure,
    report: () => ({ preset, on: usesPipeline(settings), ...settings }),
  };
}
