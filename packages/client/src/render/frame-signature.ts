// A number that changes when what the next frame would draw changes, for the
// test switch's "draw only when something changed" (issue #226). It covers
// what the layers change between frames: objects added, removed, shown or
// hidden, moved, given new geometry or new instances, a buffer or material
// marked for upload, a fade stepped (`userData.fade` and `userData.fades`),
// and the camera. It does not cover uniform values: the view counts the
// construction tick itself, and a preset change marks the frame dirty.
//
// Client only. The frame's signature is only for the test switch: a
// player's page draws every frame. The casters' signature below is for
// every page: the lighting draws a shadow map again only when it changes.

import { SHADOW_THICKNESS, SHADOW_UNFADED } from "./shadow-cascades";
import { Frustum, Matrix4 } from "three/webgpu";
import type { BufferAttribute, BufferGeometry, Camera, InterleavedBufferAttribute, Material, Object3D } from "three/webgpu";

const bits = new Float64Array(1);
const words = new Int32Array(bits.buffer);

/** FNV-1a over 32-bit words. */
class Hash {
  value = 0x811c9dc5;
  int(n: number): void {
    this.value = Math.imul(this.value ^ (n | 0), 0x01000193);
  }
  float(x: number): void {
    bits[0] = x;
    this.int(words[0] ?? 0);
    this.int(words[1] ?? 0);
  }
  floats(xs: ArrayLike<number>): void {
    for (let k = 0; k < xs.length; k++) this.float(xs[k] ?? 0);
  }
}

type Attribute = BufferAttribute | InterleavedBufferAttribute;
const versionOf = (a: Attribute): number => ("isInterleavedBufferAttribute" in a && a.isInterleavedBufferAttribute ? a.data.version : (a as BufferAttribute).version);

function hashGeometry(h: Hash, g: BufferGeometry, skip: readonly string[] = []): void {
  h.int(g.id);
  for (const name in g.attributes) {
    const a = g.attributes[name];
    if (a && !skip.includes(name)) h.int(versionOf(a));
  }
  h.int(g.index?.version ?? -1);
  h.float(g.drawRange.start);
  h.float(g.drawRange.count);
}

function hashMaterial(h: Hash, m: Material): void {
  h.int(m.id);
  h.int(m.version);
  h.int(m.visible ? 1 : 0);
  h.float(m.opacity);
}

/** What a mesh, instanced mesh, line or points adds to an Object3D. */
interface Drawable {
  geometry?: BufferGeometry | undefined;
  material?: Material | Material[] | undefined;
  count?: number | undefined;
  instanceMatrix?: BufferAttribute | undefined;
  instanceColor?: BufferAttribute | null | undefined;
}

/**
 * What a drawable's own state adds: its place, geometry, materials, instances and fades. `unfaded` names the fade
 * attributes to leave out, and leaves out its `userData` fades, for a caster whose shadow does not fade.
 */
function hashDrawable(h: Hash, o: Object3D & Drawable, unfaded: readonly string[] | null = null): void {
  h.floats(o.matrixWorld.elements);
  if (o.geometry) hashGeometry(h, o.geometry, unfaded ?? []);
  if (Array.isArray(o.material)) for (const m of o.material) hashMaterial(h, m);
  else if (o.material) hashMaterial(h, o.material);
  if (typeof o.count === "number") h.float(o.count);
  if (o.instanceMatrix) h.int(o.instanceMatrix.version);
  if (o.instanceColor) h.int(o.instanceColor.version);
  if (unfaded) return;
  const fade: unknown = o.userData["fade"];
  if (typeof fade === "number") h.float(fade);
  const fades: unknown = o.userData["fades"];
  if (fades && typeof fades === "object" && "length" in fades) h.floats(fades as ArrayLike<number>);
}

function hashObject(h: Hash, object: Object3D): void {
  const o = object as Object3D & Drawable;
  h.int(o.id);
  if (!o.visible) {
    h.int(0);
    return;
  }
  h.int(1);
  hashDrawable(h, o);
  h.int(o.children.length);
  for (const child of o.children) hashObject(h, child);
}

/**
 * The signature of `root` as `camera` would draw it now. Brings world
 * matrices up to date first, as a render would, so a moved object counts,
 * unless the caller says they are `fresh`.
 */
export function frameSignature(root: Object3D, camera: Camera, fresh = false): number {
  if (!fresh) root.updateMatrixWorld();
  const h = new Hash();
  h.floats(camera.matrixWorld.elements);
  h.floats(camera.projectionMatrix.elements);
  hashObject(h, root);
  return h.value;
}

/** A shown caster, its own hash, and how thick it says it is (`userData.shadowThickness`), or Infinity. */
interface Caster {
  object: Object3D;
  value: number;
  thick: number;
}

/**
 * Hashes each shown object under `object` that casts a shadow, and nothing else: a caster hidden or taken away
 * drops out. A caster whose shadow does not fade (`userData.shadowUnfaded`) is hashed without its fades.
 */
function findIn(found: Caster[], object: Object3D): void {
  if (!object.visible) return;
  const o = object as Object3D & Drawable;
  if (o.castShadow && o.geometry) {
    const h = new Hash();
    h.int(o.id);
    h.int(o.layers.mask);
    const unfaded: unknown = o.userData[SHADOW_UNFADED];
    hashDrawable(h, o, Array.isArray(unfaded) ? (unfaded as string[]) : null);
    const thick: unknown = o.userData[SHADOW_THICKNESS];
    found.push({ object: o, value: h.value, thick: typeof thick === "number" ? thick : Infinity });
  }
  for (const child of object.children) findIn(found, child);
}

const frustum = new Frustum();
const viewProjection = new Matrix4();

/** The shown casters of a scene as they are now (`findCasters`), from which each shadow map takes its own signature. */
export class FoundCasters {
  constructor(private readonly casters: readonly Caster[]) {}

  /**
   * A number that changes when a shadow map drawn now with `camera`, its
   * texels `texel` metres wide, would come out different from one drawn when
   * it last had this value: a caster added, taken away, shown, hidden or
   * moved, given new geometry or new instances, or a fade stepped, as
   * `frameSignature` sees them, but only for objects that cast a shadow, so a
   * car driving or an overlay changing leaves it as it is, and not a fade of
   * a caster drawn whole in the shadow pass (`SHADOW_UNFADED`). It leaves
   * out what the map leaves out: a caster thinner than a texel, which the
   * cascade does not draw (shadow-cascades.ts), and one three culls as
   * outside the camera's box, when it is frustum culled, as the renderer
   * tests it (`StandardDrawingPipeline.isCulled`). It keeps a caster off the
   * camera's layers: three draws a shadow with the main camera's layers
   * (`ShadowNode.updateShadow`). So a chunk of
   * traffic lights hidden far off, or trees streamed in past a cascade's
   * edge, do not draw that cascade's map again (#741). With no camera it
   * culls nothing. It cannot see a uniform: whatever moves casters through
   * one must be mixed in (`mixSignature`), as the lighting mixes in the
   * construction tick for a cascade with a building going up.
   */
  signature(camera: Camera | null, texel: number): number {
    if (camera) {
      viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem, camera.reversedDepth);
    }
    const h = new Hash();
    for (const c of this.casters) {
      if (c.thick < texel) continue;
      if (camera && c.object.frustumCulled && !c.object.intersectsFrustum(frustum)) continue;
      h.int(c.value);
    }
    return h.value;
  }
}

/** The shown casters under `root`, for their signatures. Brings world matrices up to date first, as a render would, unless the caller says they are `fresh`. */
export function findCasters(root: Object3D, fresh = false): FoundCasters {
  if (!fresh) root.updateMatrixWorld();
  const found: Caster[] = [];
  findIn(found, root);
  return new FoundCasters(found);
}

/** The signature of every shown caster under `root`, leaving none out (`FoundCasters.signature`). */
export function casterSignature(root: Object3D): number {
  return findCasters(root).signature(null, 0);
}

/** `signature` with `value` mixed in. */
export function mixSignature(signature: number, value: number): number {
  const h = new Hash();
  h.int(signature);
  h.float(value);
  return h.value;
}
