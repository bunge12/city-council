import { describe, expect, it } from "vitest";
import { BufferGeometry, Group, InstancedMesh, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, Scene, SRGBColorSpace, UnsignedByteType, HalfFloatType } from "three/webgpu";
import { LIGHTING, PIPELINE, VISUAL_FEATURES } from "../src/render/config";
import { createScenePass, keepOverlayColour, pipelineFor, usesPipeline, watchCompileBuffers } from "../src/render/pipeline";
import { hazeLess } from "../src/render/sky";

// The render pipeline (M5.5-04, #657): which parts each preset draws, and how an overlay's material is marked.

describe("the render pipeline's parts", () => {
  it("keeps HDR light and stores the overlay in four sRGB bytes per sample", () => {
    const scenePass = createScenePass(new Scene(), new PerspectiveCamera());
    expect(scenePass.getTexture("output").type).toBe(HalfFloatType);
    expect(scenePass.getTexture("overlay")).toMatchObject({ type: UnsignedByteType, colorSpace: SRGBColorSpace });
    expect(scenePass.getTexture("cover").type).toBe(UnsignedByteType);
    expect(scenePass.getTexture("normal").type).toBe(UnsignedByteType);
    scenePass.dispose();
  });

  it("are in the feature list at the presets the spec gives", () => {
    expect(VISUAL_FEATURES.ambientOcclusion).toBe("balanced");
    expect(VISUAL_FEATURES.toneMapping).toBe("balanced");
    expect(VISUAL_FEATURES.colourGrade).toBe("balanced");
    expect(VISUAL_FEATURES.bloom).toBe("high");
    // M5.5-06: reflections at High, on WebGPU only.
    expect(VISUAL_FEATURES.reflections).toEqual({ preset: "high", webgpu: true });
  });

  it("are all off at Low, so Low draws to the canvas in one pass", () => {
    for (const backend of ["webgpu", "webgl2"] as const) {
      const low = pipelineFor("low", backend);
      expect(low).toEqual({ occlusion: false, toneMapping: false, grade: false, bloom: false, reflections: false });
      expect(usesPipeline(low)).toBe(false);
    }
  });

  it("has occlusion, tone mapping and the grade at Balanced, and bloom too at High, on both backends", () => {
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(pipelineFor("balanced", backend)).toEqual({ occlusion: true, toneMapping: true, grade: true, bloom: false, reflections: false });
      expect(pipelineFor("high", backend)).toEqual({ occlusion: true, toneMapping: true, grade: true, bloom: true, reflections: backend === "webgpu" });
      expect(usesPipeline(pipelineFor("balanced", backend))).toBe(true);
    }
  });

  it("reflects only what is smooth enough, and fades the reflections out where the haze takes over (M5.5-06)", () => {
    const r = PIPELINE.reflections;
    expect(r.roughFrom).toBeLessThan(r.maxRoughness);
    expect(r.fadeFrom).toBeLessThan(r.fadeTo);
    // A matte wall (0.85 in the theme) and the terrain (0.95) reflect nothing; the glass (0.1) does.
    expect(r.maxRoughness).toBeLessThan(0.85);
    expect(r.roughFrom).toBeGreaterThan(0.1);
    expect(r.quality).toBeGreaterThan(0);
    expect(r.quality).toBeLessThanOrEqual(1);
  });

  it("goes through the scene pass when any one part is on", () => {
    const off = { occlusion: false, toneMapping: false, grade: false, bloom: false, reflections: false };
    for (const part of Object.keys(off) as (keyof typeof off)[]) expect(usesPipeline({ ...off, [part]: true }), part).toBe(true);
  });

  it("keeps a sunlit midtone near where Low drew it, under the sky-lit sun, through the exposure and ACES (M5.5-05)", () => {
    // three.js's ACES filmic fit (ToneMappingFunctions.js), for a grey: the matrices keep a grey grey.
    const aces = (x: number) => {
      const c = x / 0.6;
      const a = c * (c + 0.0245786) - 0.000090537;
      const b = c * (0.983729 * c + 0.432951) + 0.238081;
      return Math.min(1, Math.max(0, a / b));
    };
    // The sky-lit sun is this many times Low's; the environment and the fill add less than a sunlit face takes.
    const brighter = LIGHTING.skyLit.sun.intensity / LIGHTING.sun.intensity;
    for (const grey of [0.2, 0.5]) expect(Math.abs(aces(grey * brighter * PIPELINE.exposure) - grey) / grey, String(grey)).toBeLessThan(0.3);
  });
});

describe("an overlay's material", () => {
  it("is marked by hazeLess, with its cover, and keyed apart from one that is not", () => {
    const plain = new MeshBasicNodeMaterial();
    const overlay = new MeshBasicNodeMaterial();
    hazeLess(overlay);
    expect(plain.userData["overlayCover"]).toBeUndefined();
    expect(overlay.userData["overlayCover"]).toBe(1);
    expect(overlay.customProgramCacheKey()).not.toBe(plain.customProgramCacheKey());
  });

  it("can be marked on its own", () => {
    const m = new MeshBasicNodeMaterial();
    keepOverlayColour(m);
    expect(m.userData["overlayCover"]).toBe(1);
  });
});

it("releases late uploads of retired compile buffers and leaves live buffers alone", () => {
  const proxy = new Group();
  const live = new Mesh(new BufferGeometry());
  const trees = new InstancedMesh(live.geometry, live.material, 1);
  const marks = new Mesh(new BufferGeometry());
  proxy.add(live, trees, marks);
  const finish = watchCompileBuffers(proxy);
  trees.dispose();
  marks.geometry.dispose();

  // The asynchronous compiler registers its upload listeners after the owner has gone.
  const released: string[] = [];
  trees.instanceMatrix.addEventListener("dispose", () => released.push("trees"));
  marks.geometry.addEventListener("dispose", () => released.push("marks"));
  live.geometry.addEventListener("dispose", () => released.push("live"));
  finish();
  expect(released.sort()).toEqual(["marks", "trees"]);
});
