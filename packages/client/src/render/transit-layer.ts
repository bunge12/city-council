// The transit overlay on screen (M6-17): a mesh of ribbons, one for each hop
// of each bus line, and a mesh of discs on the stops, over the ground, the
// buildings and the traffic. Built again only when what it shows or the
// scale changes. Shapes in transit-geometry.ts. Built from the mirror; the
// sim knows nothing of it.

import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicNodeMaterial, type Scene } from "three/webgpu";
import { TRANSIT_LOOK } from "./config";
import { keepNormalUnder } from "./pipeline";
import { buildRouteLines } from "./route-line-geometry";
import { hazeLess } from "./sky";
import { buildStopDiscs, discAt, ribbonAt, ribbonBoxes, type StopDisc, type ToScreen, type TransitRibbon } from "./transit-geometry";

/** What the overlay shows: a new object whenever any of it changes. */
export interface TransitDrawing {
  ribbons: readonly TransitRibbon[];
  /** The fewest people first, so a busy stop is drawn over a quiet one. */
  discs: readonly StopDisc[];
}

export interface TransitLayer {
  /** Shows `drawing` at `metresPerPixel`, or nothing with null. */
  show(drawing: TransitDrawing | null, metresPerPixel: number): void;
  /** The stop whose disc, or else the ribbon, drawn under screen point `at`, or null. */
  pick(at: { x: number; y: number }, toScreen: ToScreen): { stop: number } | { ribbon: TransitRibbon } | null;
  /** Ribbons and discs shown now. */
  counts(): { ribbons: number; discs: number };
  dispose(): void;
}

export function createTransitLayer(scene: Scene): TransitLayer {
  const part = (name: string, order: number) => {
    // Opaque, so a line on the map is the colour it has in the panel (overlay-colours.spec.ts). Transparent all the same,
    // so it is drawn after the city, in its order.
    const material = new MeshBasicNodeMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: DoubleSide });
    hazeLess(material);
    keepNormalUnder(material);
    const mesh = new Mesh(new BufferGeometry(), material);
    mesh.name = name;
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  };
  // Under the line selected in the panel (8.5) and the tools' marks.
  const ribbons = part("transit ribbons", 8.3);
  const discs = part("transit stops", 8.4);
  let shown: TransitDrawing | null = null;
  let step = 0;
  let positions: Float32Array = new Float32Array(0);
  /** Round each ribbon, worked out at the first pick after they are built. */
  let boxes: Float64Array | null = null;

  const put = (mesh: Mesh, arrays: { positions: Float32Array; colours: Float32Array; indices: Uint32Array } | null): void => {
    mesh.geometry.dispose();
    mesh.geometry = new BufferGeometry();
    mesh.visible = arrays !== null && arrays.indices.length > 0;
    if (!arrays || !mesh.visible) return;
    mesh.geometry.setAttribute("position", new BufferAttribute(arrays.positions, 3));
    mesh.geometry.setAttribute("color", new BufferAttribute(arrays.colours, 3));
    mesh.geometry.setIndex(new BufferAttribute(arrays.indices, 1));
  };

  return {
    show(drawing, metresPerPixel) {
      // The scale on a log step of about 5%, as the route lines take it.
      const now = drawing ? Math.round(Math.log(Math.max(1e-6, metresPerPixel)) * 20) : 0;
      if (drawing === shown && now === step) return;
      shown = drawing;
      step = now;
      const scale = Math.exp(now / 20);
      const lines = drawing ? buildRouteLines(drawing.ribbons, scale, { gapPx: 0, lift: TRANSIT_LOOK.ribbon.lift }) : null;
      positions = lines?.positions ?? new Float32Array(0);
      boxes = null;
      put(ribbons, lines);
      put(discs, drawing ? buildStopDiscs(drawing.discs, scale) : null);
    },
    pick(at, toScreen) {
      if (!shown) return null;
      const disc = shown.discs[discAt(shown.discs, Math.exp(step / 20), at, toScreen, TRANSIT_LOOK.catchPx)];
      if (disc) return { stop: disc.stop };
      boxes ??= ribbonBoxes(shown.ribbons, positions);
      const ribbon = shown.ribbons[ribbonAt(shown.ribbons, positions, boxes, at, toScreen, TRANSIT_LOOK.catchPx)];
      return ribbon ? { ribbon } : null;
    },
    counts: () => ({ ribbons: shown?.ribbons.length ?? 0, discs: shown?.discs.length ?? 0 }),
    dispose() {
      for (const mesh of [ribbons, discs]) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as MeshBasicNodeMaterial).dispose();
      }
    },
  };
}
