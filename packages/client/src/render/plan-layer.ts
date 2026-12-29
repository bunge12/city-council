// The plans on the map (M5-04): each 500 m chunk with a plan item in it
// gets two meshes, the dashes and the faint fill under them, rebuilt only
// when that chunk's items change. Its own layer, apart from the road
// meshes and the road preview. Drawn through the terrain like the
// previews, under the tools' strips. Built from the mirror's plans; the sim
// knows nothing of it.

import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshBasicNodeMaterial, type Scene } from "three/webgpu";
import type { Terrain } from "@city-council/sim";
import { PLAN_OUTLINES } from "./config";
import { ShaderStands, freeMesh } from "./free-mesh";
import { hazeLess } from "./sky";
import { buildPlanGeometry, outlinesByChunk, outlinesKey, type PlanOutline } from "./plan-geometry";
import type { PreviewArrays } from "./road-preview-geometry";

export interface PlanLayer {
  /** Shows `outlines`, rebuilding the chunks whose items changed. */
  show(outlines: readonly PlanOutline[]): void;
  /** Dashes drawn, over every chunk, and how many chunks hold any. For tests. */
  dashes(): number;
  chunks(): number;
  dispose(): void;
}

interface ChunkMeshes {
  key: string;
  lines: Mesh;
  fill: Mesh;
  dashes: number;
}

function geometryOf(a: PreviewArrays): BufferGeometry {
  const geometry = new BufferGeometry();
  if (a.indices.length > 0) {
    geometry.setAttribute("position", new BufferAttribute(a.positions, 3));
    geometry.setAttribute("color", new BufferAttribute(a.colours, 3));
    geometry.setIndex(new BufferAttribute(a.indices, 1));
  }
  return geometry;
}

/** `name` names the layer's group: the interchange tool draws its draft with a layer of its own (M5.6-13). */
export function createPlanLayer(scene: Scene, terrain: () => Terrain, name = "plans"): PlanLayer {
  const material = (opacity: number) => {
    const m = new MeshBasicNodeMaterial({ vertexColors: true, transparent: true, opacity, depthTest: false, depthWrite: false, side: DoubleSide });
    hazeLess(m);
    return m;
  };
  const lineMaterial = material(PLAN_OUTLINES.lineOpacity);
  const fillMaterial = material(PLAN_OUTLINES.fillOpacity);
  const group = new Group();
  group.name = name;
  scene.add(group);
  const chunks = new Map<number, ChunkMeshes>();
  /** The list shown last: the page hands the same one back while nothing under it changed. */
  let shown: readonly PlanOutline[] | null = null;

  const stands = new ShaderStands();
  const drop = (chunk: number) => {
    const m = chunks.get(chunk);
    if (!m) return;
    freeMesh(m.lines);
    freeMesh(m.fill);
    chunks.delete(chunk);
  };

  return {
    show(outlines) {
      if (outlines === shown) return;
      shown = outlines;
      const byChunk = outlinesByChunk(outlines);
      for (const chunk of [...chunks.keys()]) if (!byChunk.has(chunk)) drop(chunk);
      for (const [chunk, list] of byChunk) {
        const key = outlinesKey(list);
        if (chunks.get(chunk)?.key === key) continue;
        drop(chunk);
        const built = buildPlanGeometry(terrain(), list);
        const make = (a: PreviewArrays, mat: MeshBasicNodeMaterial, order: number, name: string) => {
          const mesh = new Mesh(geometryOf(a), mat);
          mesh.name = name;
          // Over the zone and building marks, under the road preview at 9.
          mesh.renderOrder = order;
          mesh.frustumCulled = false;
          return mesh;
        };
        const fill = make(built.fill, fillMaterial, 8.7, `plan fill ${chunk}`);
        const lines = make(built.lines, lineMaterial, 8.8, `plan outlines ${chunk}`);
        group.add(fill, lines);
        // A chunk with no fill has a mesh with nothing to draw, and so no shader.
        for (const mesh of [fill, lines]) if (mesh.geometry.index) stands.keep(mesh);
        chunks.set(chunk, { key, lines, fill, dashes: built.dashes });
      }
    },
    dashes() {
      let n = 0;
      for (const m of chunks.values()) n += m.dashes;
      return n;
    },
    chunks() {
      return chunks.size;
    },
    dispose() {
      shown = null;
      for (const chunk of [...chunks.keys()]) drop(chunk);
      stands.dispose();
      scene.remove(group);
      lineMaterial.dispose();
      fillMaterial.dispose();
    },
  };
}
