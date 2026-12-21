import { BufferAttribute, BufferGeometry, LOD, Mesh, type Camera, type Material } from "three/webgpu";
import type { Terrain } from "@city-council/sim";
import { LOD_HYSTERESIS, TERRAIN_LODS } from "./config";
import { buildChunk, chunkCentre, chunksPerSide, type ChunkGeometry } from "./terrain-chunks";
import { SURFACE_HEIGHT_ATTRIBUTE } from "./terrain-material";

// Three selects a level before traversing its meshes. Populate the finest
// mesh here so culling sees its bounds on the very first frame in range.
class TerrainLOD extends LOD {
  prepareFine: (() => void) | null = null;

  override update(camera: Camera): void {
    super.update(camera);
    if (this.prepareFine && this.getCurrentLevel() === 0) {
      this.prepareFine();
      this.prepareFine = null;
    }
  }
}

/** Keep visited chunks warm until the map retires, including across preset changes. */
export function createTerrainLods(terrain: Terrain, material: Material): { lods: LOD[]; dispose(): void } {
  const per = chunksPerSide(terrain);
  const lods: LOD[] = [];
  const geometries: BufferGeometry[] = [];
  // All terrain meshes retire together. Share one immutable index buffer per
  // resolution for this map, keeping only the vertex data local to a chunk.
  const grids = new Map<number, { indices: ChunkGeometry["indices"]; attribute: BufferAttribute }>();
  for (let cj = 0; cj < per; cj++) {
    for (let ci = 0; ci < per; ci++) {
      const lod = new TerrainLOD();
      const c = chunkCentre(ci, cj);
      lod.position.set(c.x, 0, c.z);
      lod.name = `chunk ${ci},${cj}`;
      for (const level of TERRAIN_LODS) {
        const geometry = new BufferGeometry();
        const prepare = () => {
          let grid = grids.get(level.segments);
          const g = buildChunk(terrain, ci, cj, level.segments, grid?.indices);
          if (!grid) {
            grid = { indices: g.indices, attribute: new BufferAttribute(g.indices, 1) };
            grids.set(level.segments, grid);
          }
          geometry.setAttribute("position", new BufferAttribute(g.positions, 3));
          geometry.setAttribute("normal", new BufferAttribute(g.normals, 3));
          geometry.setAttribute(SURFACE_HEIGHT_ATTRIBUTE, new BufferAttribute(g.surfaceHeights, 1));
          geometry.setIndex(grid.attribute);
          geometry.computeBoundingSphere();
        };
        if (level === TERRAIN_LODS[0]) lod.prepareFine = prepare;
        else prepare();
        geometries.push(geometry);
        const mesh = new Mesh(geometry, material);
        // Terrain takes shadows but casts none: it would shade itself in stripes.
        mesh.receiveShadow = true;
        // The LOD sits at the chunk centre so its distance test works; the
        // mesh undoes that offset. c + (-c) is exactly 0, so every chunk's
        // world matrix is exactly the identity (see terrain-chunks.ts).
        mesh.position.set(-c.x, 0, -c.z);
        mesh.updateMatrix();
        mesh.matrixAutoUpdate = false;
        lod.addLevel(mesh, level.from, LOD_HYSTERESIS);
      }
      lod.updateMatrix();
      lod.matrixAutoUpdate = false;
      lods.push(lod);
    }
  }

  return {
    lods,
    dispose() {
      for (const geometry of geometries) geometry.dispose();
    },
  };
}
