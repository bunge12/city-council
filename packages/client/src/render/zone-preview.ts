// The zone tool's marks on screen (issue M2-07): the cells a click would
// change, and those of strokes sent and not yet painted. Two meshes, one per
// look, each rebuilt only when its cells change. Drawn through the terrain
// over the zoning overlay, like the road preview. Built from the tool's
// state; the sim knows nothing of it.

import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicNodeMaterial, type Scene } from "three/webgpu";
import { heightAt, type Terrain } from "@city-council/sim";
import { ZONE_PREVIEW } from "./config";
import { hazeLess } from "./sky";
import { linearRgb } from "./road-geometry";

/** One cell to mark: its corners and the colour to draw it in, as sRGB hex. */
export interface ZoneMark {
  corners: readonly number[];
  colour: number;
}

/** Typed arrays for the marks, ready for a BufferGeometry. */
export interface ZoneMarkArrays {
  positions: Float32Array;
  colours: Float32Array;
  indices: Uint32Array;
}

/** A frame round each cell: `colour` as sRGB hex, `width` a share of the cell's size on each side. */
export interface ZoneMarkEdge {
  colour: number;
  width: number;
}

/**
 * One quad a cell, shrunk around its centre by `inset` so neighbouring
 * cells read apart, lifted `lift` metres over the ground. With `edge`, each
 * cell is a ring in the edge's colour with the cell's own colour inside it
 * (M5.5-17): the cell's colour is the zone's, which can be close to the
 * ground under it, and the frame is what stands apart from every ground. The
 * building marks (building-marks.ts) draw lots the same way, with no frame.
 */
export function buildZoneMarks(
  marks: readonly ZoneMark[],
  height: (x: number, z: number) => number,
  inset: number = ZONE_PREVIEW.inset,
  lift: number = ZONE_PREVIEW.lift,
  edge: ZoneMarkEdge | null = null,
): ZoneMarkArrays {
  // A cell is 4 corners and 2 triangles; a frame round it 8 corners, its outer and inner edges, and 8 triangles.
  const verts = edge ? 12 : 4;
  const tris = edge ? 10 : 2;
  const positions = new Float32Array(marks.length * verts * 3);
  const colours = new Float32Array(marks.length * verts * 3);
  const indices = new Uint32Array(marks.length * tris * 3);
  const edgeRgb = edge ? linearRgb(edge.colour) : null;
  let v = 0;
  let t = 0;
  /** Adds the cell's corners shrunk to `k` around its middle in `rgb`, and returns the first one's number. */
  const corners = (c: readonly number[], cx: number, cz: number, k: number, rgb: ArrayLike<number>): number => {
    const first = v;
    for (let i = 0; i < 4; i++) {
      const x = cx + ((c[i * 2] ?? 0) - cx) * k;
      const z = cz + ((c[i * 2 + 1] ?? 0) - cz) * k;
      positions.set([x, height(x, z) + lift, z], v * 3);
      colours.set(rgb, v * 3);
      v++;
    }
    return first;
  };
  const triangle = (a: number, b: number, c: number) => {
    indices.set([a, b, c], t * 3);
    t++;
  };
  for (const m of marks) {
    const c = m.corners;
    const cx = ((c[0] ?? 0) + (c[2] ?? 0) + (c[4] ?? 0) + (c[6] ?? 0)) / 4;
    const cz = ((c[1] ?? 0) + (c[3] ?? 0) + (c[5] ?? 0) + (c[7] ?? 0)) / 4;
    const inner = edge ? inset - 2 * edge.width : inset;
    if (edge && edgeRgb) {
      // A ring between the outer and inner edges, so the cell's colour inside it is drawn over the ground and not over the frame.
      const o = corners(c, cx, cz, inset, edgeRgb);
      const n = corners(c, cx, cz, inner, edgeRgb);
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        triangle(o + i, o + j, n + j);
        triangle(o + i, n + j, n + i);
      }
    }
    const f = corners(c, cx, cz, inner, linearRgb(m.colour));
    triangle(f, f + 1, f + 2);
    triangle(f, f + 2, f + 3);
  }
  return { positions, colours, indices };
}

export interface ZonePreviewLayer {
  /**
   * Shows the cells a click would change, and those of strokes in flight.
   * `key` changes whenever the cells do; the marks are only asked for then.
   */
  show(preview: () => readonly ZoneMark[], pending: () => readonly ZoneMark[], key: string): void;
  dispose(): void;
}

/** How a layer of marks looks: its meshes' names and opacities. */
export interface ZoneMarkLook {
  name: string;
  opacity: number;
  pendingOpacity: number;
  /** A frame round each cell, so it stands apart from the ground whatever its colour. */
  edge?: ZoneMarkEdge;
}

const ZONE_LOOK: ZoneMarkLook = { name: "zone", opacity: ZONE_PREVIEW.opacity, pendingOpacity: ZONE_PREVIEW.pendingOpacity, edge: ZONE_PREVIEW.edge };

/** The zone tool's marks, or with `look` another tool's cells drawn the same way: the road tools' new cells. */
export function createZonePreviewLayer(scene: Scene, terrain: () => Terrain, look: ZoneMarkLook = ZONE_LOOK): ZonePreviewLayer {
  const make = (name: string, opacity: number, order: number) => {
    const material = new MeshBasicNodeMaterial({ vertexColors: true, transparent: true, opacity, depthTest: false, depthWrite: false, side: DoubleSide });
    hazeLess(material);
    const mesh = new Mesh(new BufferGeometry(), material);
    mesh.name = name;
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  };
  // Pending under the preview, both under the road preview at 9.
  const pendingMesh = make(`${look.name} pending`, look.pendingOpacity, 7);
  const previewMesh = make(`${look.name} preview`, look.opacity, 8);
  let shown = "";
  const height = (x: number, z: number) => {
    const t = terrain();
    return Math.max(heightAt(t, x, z), t.waterLevel);
  };
  const fill = (mesh: Mesh, marks: readonly ZoneMark[]) => {
    mesh.geometry.dispose();
    const geometry = new BufferGeometry();
    if (marks.length > 0) {
      const a = buildZoneMarks(marks, height, ZONE_PREVIEW.inset, ZONE_PREVIEW.lift, look.edge ?? null);
      geometry.setAttribute("position", new BufferAttribute(a.positions, 3));
      geometry.setAttribute("color", new BufferAttribute(a.colours, 3));
      geometry.setIndex(new BufferAttribute(a.indices, 1));
    }
    mesh.geometry = geometry;
    mesh.visible = marks.length > 0;
  };
  return {
    show(preview, pending, key) {
      if (key === shown) return;
      shown = key;
      fill(previewMesh, preview());
      fill(pendingMesh, pending());
    },
    dispose() {
      for (const mesh of [previewMesh, pendingMesh]) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as MeshBasicNodeMaterial).dispose();
      }
    },
  };
}
