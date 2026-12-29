// Finds meshes a layer dropped without freeing them (#1032). The renderer
// holds every mesh it has drawn, arrays and all, until the mesh fires
// `dispose`, so one that only left the scene stays in memory.
import { LineSegments, Mesh, type Object3D } from "three/webgpu";

/** Watches the meshes in `scene` now. The function it returns names those that have since left the scene without being disposed, and how many left. */
export function watchMeshes(scene: Object3D): () => { left: number; unfreed: string[] } {
  const watched: Object3D[] = [];
  const freed = new Set<Object3D>();
  scene.traverse((o) => {
    if (!(o instanceof Mesh || o instanceof LineSegments)) return;
    watched.push(o);
    o.addEventListener("dispose", () => freed.add(o));
  });
  return () => {
    const still = new Set<Object3D>();
    scene.traverse((o) => still.add(o));
    const left = watched.filter((o) => !still.has(o));
    return { left: left.length, unfreed: left.filter((o) => !freed.has(o)).map((o) => o.name) };
  };
}
