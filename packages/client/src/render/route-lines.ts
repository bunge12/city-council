// Route lines on screen (#621): one mesh of ribbons along routes the sim
// assigned, rebuilt only when its lines or the scale change. Drawn through
// the terrain and the buildings, over the roads and the zone marks, so a
// route behind a hill or a tower still shows. Built from the mirror; the sim
// knows nothing of it. Geometry in route-line-geometry.ts.

import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicNodeMaterial, type Scene } from "three/webgpu";
import { buildRouteLines, type RouteLine, type RouteLineLayout } from "./route-line-geometry";
import { hazeLess } from "./sky";

export interface RouteLineLayer {
  /**
   * Shows `lines` at `metresPerPixel`. `key` changes whenever the lines do;
   * the geometry is built again only then or when the scale moves by more
   * than a few percent.
   */
  show(lines: readonly RouteLine[], metresPerPixel: number, key: string): void;
  /** Lines shown now. */
  count(): number;
  dispose(): void;
}

/** How a layer of lines looks: its mesh's name, its opacity and how the ribbons are laid. */
export interface RouteLineLook extends RouteLineLayout {
  name: string;
  opacity: number;
}

export function createRouteLineLayer(scene: Scene, look: RouteLineLook): RouteLineLayer {
  const material = new MeshBasicNodeMaterial({ vertexColors: true, transparent: true, opacity: look.opacity, depthTest: false, depthWrite: false, side: DoubleSide });
  hazeLess(material);
  const mesh = new Mesh(new BufferGeometry(), material);
  mesh.name = look.name;
  // Over the zone marks (8), under the road preview (9).
  mesh.renderOrder = 8.5;
  mesh.frustumCulled = false;
  mesh.visible = false;
  scene.add(mesh);
  let shownKey = "";
  let shownScale = 0;
  let shown = 0;

  return {
    show(lines, metresPerPixel, key) {
      // The scale on a log step of about 5%, so a camera move rebuilds the ribbons only now and then.
      const step = Math.round(Math.log(Math.max(1e-6, metresPerPixel)) * 20);
      if (key === shownKey && step === shownScale) return;
      shownKey = key;
      shownScale = step;
      shown = lines.length;
      mesh.geometry.dispose();
      const geometry = new BufferGeometry();
      if (lines.length > 0) {
        const arrays = buildRouteLines(lines, Math.exp(step / 20), look);
        geometry.setAttribute("position", new BufferAttribute(arrays.positions, 3));
        geometry.setAttribute("color", new BufferAttribute(arrays.colours, 3));
        geometry.setIndex(new BufferAttribute(arrays.indices, 1));
      }
      mesh.geometry = geometry;
      mesh.visible = lines.length > 0;
    },
    count() {
      return shown;
    },
    dispose() {
      scene.remove(mesh);
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
