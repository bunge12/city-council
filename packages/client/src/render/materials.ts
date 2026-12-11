// The lit materials (M5.5-05): every surface the sun lights, drawn as
// Lambert at Low and as a physically based material at Balanced and High
// (`physicalMaterials` in VISUAL_FEATURES), with its roughness and
// metalness. One material object serves both, so a layer makes its
// materials once and a preset switch changes how they are lit, never which
// material a mesh holds: a mesh made after the switch, a new chunk or a new
// building, takes the same material and the same light.
//
// At Low a lit material builds the shader Lambert builds: the Lambert
// lighting model, no roughness or metalness, and no scene environment. Above
// Low it builds the physically based one, lit by the sun and by the sky's
// environment (lighting.ts). The two are told apart by the material's
// `physical` flag, which is part of its shader's cache key, so each
// compiles once and a switch back finds the other ready.
//
// Taken from the vertical slice's `litMaterial` and `setSurface`
// (look-slice.ts, M5.5-02), which made the physically based material only
// with `?look=slice`.

import { float, Fn, uniform } from "three/tsl";
import { BasicEnvironmentNode, MeshStandardNodeMaterial, NodeMaterial, PhongLightingModel, PhysicalLightingModel, type Node, type NodeBuilder } from "three/webgpu";

/** The parameters a lit material takes: those of a standard material. */
export type LitParameters = ConstructorParameters<typeof MeshStandardNodeMaterial>[0];

/** A surface's figures: how rough, 0 a mirror and 1 fully diffuse, and how metal, 0 to 1. */
export interface SurfaceFinish {
  roughness: number;
  metalness: number;
}

/** True when the materials are lit as physically based materials now. */
let physicalNow = false;
/** Every lit material a layer made, so a switch reaches them all. */
const made = new Set<LitMaterial>();

/**
 * 1 while the materials are Lambert, 0 while they are physically based. A
 * surface that fakes what the sky's light now gives it, such as the glass's
 * painted reflection of the sky (building-meshes.ts), scales it by this. A
 * uniform, so a switch changes no shader.
 */
export const fakedLight = uniform(1);

/**
 * A material lit by the sun and the fill: Lambert, or physically based when
 * `physical` is set. Made by `litMaterial`, which keeps it in step with the
 * preset.
 */
export class LitMaterial extends MeshStandardNodeMaterial {
  /** Lit as a physically based material; false is Lambert. Changing it builds the other shader. */
  physical = false;
  readonly isLitMaterial = true;

  constructor(params?: LitParameters) {
    super(params);
    // Fully diffuse and not metal unless the layer says: what Lambert draws.
    if (params?.roughness === undefined) this.roughness = 1;
    if (params?.metalness === undefined) this.metalness = 0;
  }

  override setupLightingModel(): PhysicalLightingModel {
    // Lambert's own model (MeshLambertNodeMaterial): Phong without its specular.
    return (this.physical ? new PhysicalLightingModel() : new PhongLightingModel(false)) as PhysicalLightingModel;
  }

  override setupEnvironment(builder: NodeBuilder) {
    if (this.physical) return super.setupEnvironment(builder);
    // As Lambert: only an environment map the material itself holds, which none does, and never the scene's.
    const env = NodeMaterial.prototype.setupEnvironment.call(this, builder);
    return (env ? new BasicEnvironmentNode(env) : null) as ReturnType<MeshStandardNodeMaterial["setupEnvironment"]>;
  }

  override setupVariants(builder: NodeBuilder): void {
    // Roughness, metalness and the specular colour mean nothing to Lambert.
    if (this.physical) super.setupVariants(builder);
  }

  override copy(source: LitMaterial): this {
    super.copy(source);
    this.physical = source.physical;
    // NodeMaterial's copy sends userData through JSON, which turns a node kept there into a plain object: the
    // road surface keeps its haze share there as a node (sky.ts, `hazeLess`), and its twin then built a broken mix.
    // The same nodes, as the material's own node fields are shared.
    this.userData = { ...source.userData };
    return this;
  }
}

/**
 * A lit material, Lambert or physically based as the preset in use says,
 * fully diffuse and not metal until `setSurface` says otherwise.
 */
export function litMaterial(params?: LitParameters): LitMaterial {
  const m = new LitMaterial(params);
  m.physical = physicalNow;
  made.add(m);
  m.addEventListener("dispose", () => made.delete(m));
  return m;
}

/** Sets a lit material's roughness and metalness, as numbers or as nodes. Lambert leaves them out. */
export function setSurface(m: LitMaterial, roughness: Node<"float"> | number, metalness: Node<"float"> | number = 0): void {
  m.roughnessNode = typeof roughness === "number" ? float(roughness) : roughness;
  m.metalnessNode = typeof metalness === "number" ? float(metalness) : metalness;
}

/** Sets a lit material's finish from a surface's figures. */
export function setFinish(m: LitMaterial, finish: SurfaceFinish): void {
  setSurface(m, finish.roughness, finish.metalness);
}

/** Whether the lit materials are physically based now. */
export function physicalMaterials(): boolean {
  return physicalNow;
}

/**
 * Lights every lit material as physically based, or as Lambert. Each one
 * builds its shader again at the next frame that draws it, so compile the
 * new shaders first (`physicalTwin`) where the frame must not wait.
 */
export function setPhysicalMaterials(on: boolean): void {
  fakedLight.value = on ? 0 : 1;
  if (on === physicalNow) return;
  physicalNow = on;
  for (const m of made) {
    m.physical = on;
    m.needsUpdate = true;
  }
}

/**
 * A copy of `m` lit as `physical` says, sharing its nodes, for compiling a
 * switch's shaders on a stand-in scene before the switch (lighting.ts). The
 * copy's shader is the one `m` builds once it is switched, so the switch
 * finds it compiled. Not kept in step with the preset.
 */
export function physicalTwin(m: LitMaterial, physical: boolean): LitMaterial {
  if (m.physical === physical) return m;
  const twin = new LitMaterial().copy(m);
  twin.physical = physical;
  return twin;
}

/** True for a material `litMaterial` made. */
export function isLitMaterial(m: unknown): m is LitMaterial {
  return m instanceof LitMaterial;
}

/**
 * `physical` in the physically based shader of a lit material and `lambert` in every other shader, Lambert's
 * included: chosen while the shader is built, so a look drawn only above Low (the facades, facades.ts) is no
 * part of Low's shader, which then compiles and draws as it did without it.
 */
export function physicalOnly<T extends Node>(lambert: T, physical: T): T {
  return Fn((builder: NodeBuilder) => (isLitMaterial(builder.material) && builder.material.physical ? physical : lambert))() as unknown as T;
}
