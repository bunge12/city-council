// The bus station tool's ghost (M6-24): the theme's own model of the station
// standing on the lot a click would build it on, in one colour a look, green
// where the sim would take it and red where it would not, and paler once it
// is sent. Each face is shaded by the way it points, so the canopies and the
// hall read apart in one flat colour. The lot under it is the landmark
// tool's marks (main.ts). It is hidden while it has nothing to show.

import { BufferAttribute, BufferGeometry, Color, Mesh, MeshBasicNodeMaterial, type Scene } from "three/webgpu";
import { busStationKind } from "@city-council/sim";
import { GROUND_SURFACES } from "../theme/model";
import { stationTypeId, type Theme } from "../theme/theme";
import { placeLot } from "./building-place";
import { BUS_STOPS } from "./config";
import { hazeLess } from "./sky";
import { stillGroup } from "./still";

export interface StationGhost {
  /** The kind's id in economy.json. */
  station: string;
  /** Its lot's corners, as a building's. */
  corners: readonly number[];
  look: "ok" | "refused" | "pending";
}

export interface StationGhostLayer {
  /** Draws `ghosts`. `key` changes whenever they do. */
  show(ghosts: readonly StationGhost[], key: string): void;
  /** Ghosts drawn now. */
  count(): number;
  dispose(): void;
}

/** The model of `station` without its lot's ground, each vertex shaded by its face: `colour` lightest on top. */
function ghostGeometry(theme: Theme, station: string, colour: number): BufferGeometry {
  const kind = busStationKind(station);
  const m = theme.model(stationTypeId(station), 0, kind?.width ?? 1, kind?.depth ?? 1);
  const base = new Color(colour);
  const colours = new Float32Array(m.positions.length);
  for (let v = 0; v < m.surfaces.length; v++) {
    const [nx, ny, nz] = [m.normals[v * 3] ?? 0, m.normals[v * 3 + 1] ?? 0, m.normals[v * 3 + 2] ?? 0];
    const shade = 0.55 + 0.45 * Math.max(0, ny) + 0.15 * Math.abs(nz) + 0.05 * Math.abs(nx);
    colours.set([base.r * shade, base.g * shade, base.b * shade], v * 3);
  }
  const indices: number[] = [];
  for (let k = 0; k + 2 < m.indices.length; k += 3) {
    const a = m.indices[k] ?? 0;
    if (!GROUND_SURFACES.includes(m.surfaces[a] ?? 0)) indices.push(a, m.indices[k + 1] ?? 0, m.indices[k + 2] ?? 0);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(m.positions, 3));
  g.setAttribute("color", new BufferAttribute(colours, 3));
  g.setIndex(indices);
  return g;
}

export function createStationGhostLayer(scene: Scene, theme: Theme, height: (x: number, z: number) => number): StationGhostLayer {
  const g = BUS_STOPS.ghost;
  const root = stillGroup();
  root.name = "bus station ghosts";
  scene.add(root);
  const materials = Object.fromEntries(
    (["ok", "refused", "pending"] as const).map((look) => {
      const m = new MeshBasicNodeMaterial({ vertexColors: true, transparent: true, opacity: look === "pending" ? g.pendingOpacity : g.opacity });
      hazeLess(m);
      return [look, m];
    }),
  ) as Record<StationGhost["look"], MeshBasicNodeMaterial>;
  const models = new Map<string, BufferGeometry>();
  const geometry = (station: string, look: StationGhost["look"]): BufferGeometry => {
    const colour = look === "refused" ? g.refused : g.ok;
    const key = `${station}/${colour}`;
    let model = models.get(key);
    if (!model) models.set(key, (model = ghostGeometry(theme, station, colour)));
    return model;
  };
  let meshes: Mesh[] = [];
  let shown = "";
  const clear = (): void => {
    for (const m of meshes) root.remove(m);
    meshes = [];
  };
  return {
    show(ghosts, key) {
      if (key === shown) return;
      shown = key;
      clear();
      for (const ghost of ghosts) {
        const kind = busStationKind(ghost.station);
        const yard = theme.stationYard(stationTypeId(ghost.station));
        if (!kind || !yard) continue;
        const place = placeLot(ghost.corners, height);
        const mesh = new Mesh(geometry(ghost.station, ghost.look), materials[ghost.look]);
        mesh.name = `bus station ghost, ${ghost.look}`;
        mesh.position.set(place.x, place.y, place.z);
        mesh.rotation.set(0, place.angle, 0);
        mesh.scale.set(place.width / yard.width, 1, place.depth / yard.depth);
        mesh.updateMatrix();
        mesh.matrixAutoUpdate = false;
        mesh.castShadow = false;
        mesh.renderOrder = 9.1;
        root.add(mesh);
        meshes.push(mesh);
      }
    },
    count: () => meshes.length,
    dispose() {
      clear();
      for (const m of models.values()) m.dispose();
      for (const m of Object.values(materials)) m.dispose();
      scene.remove(root);
    },
  };
}
