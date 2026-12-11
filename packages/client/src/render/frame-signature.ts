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

import { SHADOW_THICKNESS } from "./shadow-cascades";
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

function hashGeometry(h: Hash, g: BufferGeometry): void {
  h.int(g.id);
  for (const name in g.attributes) {
    const a = g.attributes[name];
    if (a) h.int(versionOf(a));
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

/** What a drawable's own state adds: its place, geometry, materials, instances and fades. */
function hashDrawable(h: Hash, o: Object3D & Drawable): void {
  h.floats(o.matrixWorld.elements);
  if (o.geometry) hashGeometry(h, o.geometry);
  if (Array.isArray(o.material)) for (const m of o.material) hashMaterial(h, m);
  else if (o.material) hashMaterial(h, o.material);
  if (typeof o.count === "number") h.float(o.count);
  if (o.instanceMatrix) h.int(o.instanceMatrix.version);
  if (o.instanceColor) h.int(o.instanceColor.version);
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
 * matrices up to date first, as a render would, so a moved object counts.
 */
export function frameSignature(root: Object3D, camera: Camera): number {
  root.updateMatrixWorld();
  const h = new Hash();
  h.floats(camera.matrixWorld.elements);
  h.floats(camera.projectionMatrix.elements);
  hashObject(h, root);
  return h.value;
}

/** Hashes each shown object under `object` that casts a shadow, and nothing else: a caster hidden or taken away drops out of the hash. */
function hashCasters(h: Hash, object: Object3D): void {
  if (!object.visible) return;
  const o = object as Object3D & Drawable;
  if (o.castShadow && o.geometry) {
    h.int(o.id);
    h.int(o.layers.mask);
    const thick: unknown = o.userData[SHADOW_THICKNESS];
    if (typeof thick === "number") h.float(thick);
    hashDrawable(h, o);
  }
  for (const child of object.children) hashCasters(h, child);
}

/**
 * A number that changes when a shadow map drawn now would come out
 * different from one drawn when it last had this value: a caster added,
 * taken away, shown, hidden or moved, given new geometry or new instances, or
 * a fade stepped, as `frameSignature` sees them, but only for objects that
 * cast a shadow, so a car driving or an overlay changing leaves it as it is.
 * It cannot see a uniform: whatever moves casters through one must be mixed
 * in (`mixSignature`), as the lighting mixes in the construction tick for a
 * cascade with a building going up. Brings world matrices up to date first,
 * as a render would.
 */
export function casterSignature(root: Object3D): number {
  root.updateMatrixWorld();
  const h = new Hash();
  hashCasters(h, root);
  return h.value;
}

/** `signature` with `value` mixed in. */
export function mixSignature(signature: number, value: number): number {
  const h = new Hash();
  h.int(signature);
  h.float(value);
  return h.value;
}
