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
// An overlay's material says it is one through `hazeLess` (sky.ts), which
// calls `keepOverlayColour`. Every material writes the two overlay targets:
// an overlay its colour and its cover, anything else nothing, at its own
// alpha. Transparent materials blend every target by one blend state, whose
// alpha channel adds rather than covers, so the cover has a colour channel of
// its own: a transparent car or fading building in front of an overlay then
// covers it as far as it is opaque, as it covers the light.
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/post-processing.js, MIT License, Copyright (c) 2026 Mr.doob (the
// notice is in look-slice.ts, which first ported it). Changed: three.js
// 0.187's RenderPipeline with its GTAO and denoiser in place of the
// occlusion Slop New York passes in; no vignette; the overlays drawn over
// the grade; tone mapping in the pipeline's own output node rather than the
// renderer's, so the overlays go in after it; settings in `PIPELINE`.

import { Fn, dot, float, max, min, mix, mrt, normalView, output, packNormalToRGB, pass, pow, sample, smoothstep, uniform, unpackRGBToNormal, vec3, vec4 } from "three/tsl";
import { acesFilmicToneMapping } from "three/tsl";
import { NoToneMapping, RenderPipeline, UnsignedByteType, Vector2, Vector3, type Camera, type Material, type Node, type Object3D, type Scene, type WebGPURenderer } from "three/webgpu";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { denoise } from "three/addons/tsl/display/DenoiseNode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { PIPELINE, SKY, featureOn, type Backend, type Preset } from "./config";
import { standInScene } from "./lighting";
import type { Sky } from "./sky";

/** What the pipeline does at a preset: each part on or off. */
export interface PipelineSettings {
  occlusion: boolean;
  toneMapping: boolean;
  grade: boolean;
  bloom: boolean;
}

/** The pipeline's parts at `preset` on `backend`, from `VISUAL_FEATURES`. */
export function pipelineFor(preset: Preset, backend: Backend): PipelineSettings {
  return {
    occlusion: featureOn("ambientOcclusion", preset, backend),
    toneMapping: featureOn("toneMapping", preset, backend),
    grade: featureOn("colourGrade", preset, backend),
    bloom: featureOn("bloom", preset, backend),
  };
}

/** Whether `settings` need the scene pass and the post-processing, or the frame draws straight to the canvas. */
export function usesPipeline(settings: PipelineSettings): boolean {
  return settings.occlusion || settings.toneMapping || settings.grade || settings.bloom;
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

/** What a material writes to the cover target: how much of the pixel an overlay covers, in red, blended as the colour is. */
const coverTarget = Fn((builder: Built) => {
  const m = builder.material;
  const cover = m?.userData[OVERLAY] as Node<"float"> | number | undefined;
  if (m && cover !== undefined) {
    const c = typeof cover === "number" ? float(cover) : cover;
    return m.transparent ? vec4(1, 0, 0, output.a.mul(c)) : vec4(c, 0, 0, 1);
  }
  return vec4(0, 0, 0, output.a);
});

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
  /** Draws a frame. */
  render(): void;
  /**
   * Compiles `object`'s shaders as `preset` draws them, lit as `targetScene`
   * when given (`renderer.compileAsync`): into the scene pass at a preset
   * with the pipeline, to the canvas otherwise.
   */
  compile(object: Object3D, camera: Camera, preset: Preset, targetScene?: Scene): Promise<void>;
  /** The exposure the light is tone mapped at, `PIPELINE.exposure` unless the vertical slice, whose light is brighter, sets its own. */
  readonly exposure: { value: number };
  report(): PipelineReport;
}

/** Creates the pipeline for `scene`, drawn by `camera` through `renderer`. As Low, straight to the canvas, until `setPreset` says otherwise. */
export function createPipeline(renderer: WebGPURenderer, scene: Scene, camera: Camera, backend: Backend, sky: Sky): FramePipeline {
  // Tone mapping is the pipeline's own: the renderer's stays off, so the canvas at Low and every pass are untouched by it.
  renderer.toneMapping = NoToneMapping;

  const scenePass = pass(scene, camera);
  scenePass.setMRT(mrt({ output, normal: packNormalToRGB(normalView), overlay: overlayTarget(), cover: coverTarget() }));
  // Bytes, not half floats, where a byte holds it: a normal for the occlusion, and the cover. The overlay's colour keeps a half float, so a dark legend colour is not rounded off.
  scenePass.getTexture("normal").type = UnsignedByteType;
  scenePass.getTexture("cover").type = UnsignedByteType;
  const colour = scenePass.getTextureNode("output");
  const depth = scenePass.getTextureNode("depth");
  const normalTexture = scenePass.getTextureNode("normal");
  // Sampled where the occlusion and its denoiser ask, not at this pixel: both read the normals round each point.
  const normals = sample((uv) => unpackRGBToNormal(normalTexture.sample(uv).rgb));
  const overlay = scenePass.getTextureNode("overlay");
  const cover = scenePass.getTextureNode("cover");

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

  /** The output node for `s`: the light through each part that is on, then the overlays over it. */
  function outputFor(s: PipelineSettings): Node<"vec4"> {
    return Fn(() => {
      const lit = max(colour.rgb, vec3(0)).toVar();
      if (s.occlusion) lit.mulAssign((denoised as unknown as Node<"vec4">).r);
      if (s.toneMapping) lit.mulAssign(exposure);
      if (s.bloom) {
        const b = PIPELINE.bloom;
        const peak = max(max(lit.r, lit.g), lit.b);
        const glow = bloom(vec4(lit.mul(float(b.ceiling).div(max(peak, b.ceiling))), 1), b.strength, b.radius, b.threshold);
        glow.smoothWidth.value = b.smoothWidth;
        glow.setResolutionScale(b.resolution);
        lit.addAssign(glow.rgb);
      }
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
    const key = `${+s.occlusion}${+s.toneMapping}${+s.grade}${+s.bloom}`;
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

  async function compile(object: Object3D, cam: Camera, at: Preset, targetScene?: Scene): Promise<void> {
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
      await renderer.compileAsync(object, cam, targetScene);
    } finally {
      renderer.setRenderTarget(before);
      renderer.setMRT(beforeMRT);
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
          // The lighting's switch usually compiled these already, into the same target: cached, this is quick.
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
    render() {
      // A compile in progress may have set the scene pass's target: the frame draws as if it had not.
      const target = renderer.getRenderTarget();
      const targetMRT = renderer.getMRT();
      renderer.setRenderTarget(null);
      renderer.setMRT(null);
      try {
        if (usesPipeline(settings)) pipelineOf(settings).render();
        else renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(target);
        renderer.setMRT(targetMRT);
      }
    },
    compile,
    exposure,
    report: () => ({ preset, on: usesPipeline(settings), ...settings }),
  };
}
