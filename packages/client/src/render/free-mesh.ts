import { BufferAttribute, BufferGeometry, type LineSegments, type Material, type Mesh, type TypedArray } from "three/webgpu";

/**
 * Takes a mesh a layer is done with out of the scene and frees it with its
 * geometry, which must be the mesh's own.
 *
 * The mesh's own `dispose` matters even for a plain `Mesh` (#1032). The
 * renderer keeps a record of every mesh it has drawn, which holds the
 * geometry's arrays and the mesh's uniform buffers, and drops it only when
 * the mesh or its material is disposed. A layer's materials live as long as
 * the layer, so with `geometry.dispose()` alone each chunk left behind
 * stayed in memory for good.
 */
export function freeMesh(mesh: Mesh | LineSegments): void {
  mesh.removeFromParent();
  mesh.geometry.dispose();
  mesh.dispose();
}

/**
 * Keeps a layer's shaders while its meshes come and go. The renderer drops a
 * shader with the last mesh freed that used it, and builds it again on the
 * frame that next needs it. So the first mesh of each material leaves a
 * stand-in beside it: one triangle of no size, which draws nothing and
 * holds the shader for as long as the layer lives.
 */
export class ShaderStands {
  private readonly stands = new Map<Material, Mesh>();

  /** Leaves a stand-in for `mesh`'s material beside `mesh`, which must be in the scene, if there is none yet. */
  keep(mesh: Mesh): void {
    const material = mesh.material as Material;
    if (this.stands.has(material)) return;
    // The shader is chosen by the attributes a mesh has and how it takes shadows, so the stand-in has the same.
    const geometry = new BufferGeometry();
    for (const [name, attribute] of Object.entries(mesh.geometry.attributes)) {
      const Type = attribute.array.constructor as new (length: number) => TypedArray;
      geometry.setAttribute(name, new BufferAttribute(new Type(3 * attribute.itemSize), attribute.itemSize, attribute.normalized));
    }
    geometry.setIndex([0, 1, 2]);
    const stand = mesh.clone();
    stand.geometry = geometry;
    stand.name = `warm-up ${material.name}`;
    stand.visible = true;
    stand.frustumCulled = false;
    mesh.parent?.add(stand);
    this.stands.set(material, stand);
  }

  dispose(): void {
    for (const stand of this.stands.values()) freeMesh(stand);
    this.stands.clear();
  }
}
