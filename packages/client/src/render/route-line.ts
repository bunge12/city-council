// Routes drawn on the roads (#619): one mesh for every route shown, built
// again only when what it shows changes. Each route is a polyline the sim
// already assigned; the client draws it and moves nothing (CLAUDE.md rule
// 8). Drawn over the roads and behind the buildings, with a faint copy
// through them, so a route between towers still shows where it goes.

import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicNodeMaterial, type Scene } from "three/webgpu";
import { cameraPosition, positionLocal, vec3 } from "three/tsl";
import { ROADS, ROUTE_LINE } from "./config";
import { buildRouteLines, type RouteLineStyle, type RoutePolyline } from "./route-line-geometry";

export interface RouteLineLayer {
  /**
   * Shows the lines `build` gives, each with its style, or none. `key` changes
   * whenever they do; `build` is only called then. Returns how many points
   * the lines shown have, for tests.
   */
  show(build: () => { lines: readonly RoutePolyline[]; styles: readonly RouteLineStyle[] }, key: string): number;
  dispose(): void;
}

export function createRouteLineLayer(scene: Scene, name = "route lines"): RouteLineLayer {
  // Transparent though it is opaque, so it is drawn in the same pass as its faint copy and after it: three draws transparent meshes after opaque ones whatever their order.
  const material = new MeshBasicNodeMaterial({ vertexColors: true, transparent: true, opacity: 1, depthWrite: false, side: DoubleSide });
  // Raised as the road surfaces are, more the further from the camera (ROADS.lift), so the line stays over the road it is on.
  const lifted = positionLocal.add(vec3(0, cameraPosition.distance(positionLocal).mul(ROADS.lift.perMetre).add(ROADS.lift.base), 0));
  material.positionNode = lifted;
  const mesh = new Mesh(new BufferGeometry(), material);
  mesh.name = name;
  // Over the roads (2) and the connection marks (8), under the road preview (9).
  mesh.renderOrder = 8.5;
  mesh.frustumCulled = false;
  mesh.visible = false;
  // The same line faint through whatever stands in front of it, drawn first, so a street between towers still shows where it goes.
  const ghostMaterial = new MeshBasicNodeMaterial({ vertexColors: true, transparent: true, opacity: ROUTE_LINE.hiddenOpacity, depthTest: false, depthWrite: false, side: DoubleSide });
  ghostMaterial.positionNode = lifted;
  const ghost = new Mesh(mesh.geometry, ghostMaterial);
  ghost.name = `${name}, hidden parts`;
  ghost.renderOrder = 8.4;
  ghost.frustumCulled = false;
  ghost.visible = false;
  scene.add(mesh, ghost);
  let key = "";
  let points = 0;

  return {
    show(build, next) {
      if (next === key) return points;
      key = next;
      mesh.geometry.dispose();
      const geometry = new BufferGeometry();
      const { lines, styles } = build();
      points = lines.reduce((n, l) => n + (l.dist.length >= 2 ? l.dist.length : 0), 0);
      const count = points;
      if (count > 0) {
        const arrays = buildRouteLines(lines, styles);
        geometry.setAttribute("position", new BufferAttribute(arrays.positions, 3));
        geometry.setAttribute("color", new BufferAttribute(arrays.colours, 3));
        geometry.setIndex(new BufferAttribute(arrays.indices, 1));
      }
      mesh.geometry = geometry;
      ghost.geometry = geometry;
      mesh.visible = count > 0;
      ghost.visible = count > 0;
      return points;
    },
    dispose() {
      scene.remove(mesh, ghost);
      mesh.geometry.dispose();
      material.dispose();
      ghostMaterial.dispose();
    },
  };
}
