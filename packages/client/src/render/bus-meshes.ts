// The buses on screen (M6-14): each is the theme's bus, its band in its
// line's colour, fading out with the cars as the camera climbs, or a short
// bar in that colour while the player looks at the bus lines from the
// district band. Which buses there are, where they stand and which form
// they take come from cars/buses.ts; this only draws them. Two draw calls
// at most, one for the buses and one for the bars, never both in one frame.

import { attribute, mix, varying, vec3, vec4 } from "three/tsl";
import { BufferAttribute, BufferGeometry, Color, DoubleSide, InstancedBufferAttribute, InstancedMesh, MeshBasicNodeMaterial, Object3D, type Material, type PerspectiveCamera, type Scene } from "three/webgpu";
import { CAR_PART, LIVERY_PART, createCarPaintMaterial, fadeTo } from "./car-meshes";
import { BUSES, BUS_COUNTS } from "./config";
import { pinMetres } from "./map-pins";
import { hazeLess } from "./sky";
import type { BusLook, BusSurface } from "../theme/theme";

/** One bus to draw: its middle on the road, the way it faces (radians from +x toward +z), its climb in radians, and its line's colour as sRGB hex. */
export interface BusDraw {
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  colour: number;
}

export type BusForm = "bus" | "bar" | "none";

export interface BusLayer {
  /** Draws these buses, and no others, in form `form` until the next call. `viewHeight` is the canvas's height in CSS pixels, which the bars are sized by. */
  draw(buses: readonly BusDraw[], form: BusForm, camera: PerspectiveCamera, viewHeight: number): void;
  /** How much of each bus shows, 0 to 1, as the cars' (`CarLayer.setOpacity`). The bars always show in full. */
  setOpacity(opacity: number): void;
  /** Draws the plain model, Low's, or the full one. */
  setPlain(on: boolean): void;
  counts(): { buses: number; bars: number };
  dispose(): void;
}

/** Each surface's part in the cars' material (`createCarPaintMaterial`): the band is the instance's paint. */
const PARTS: Record<BusSurface, number> = {
  band: CAR_PART.paint,
  body: LIVERY_PART.body,
  sign: LIVERY_PART.sign,
  glass: CAR_PART.glass,
  trim: CAR_PART.trim,
  headLamp: CAR_PART.headLamp,
  tailLamp: CAR_PART.tailLamp,
  wheel: CAR_PART.wheel,
};

/** The theme's bus as a geometry for the cars' material, each vertex's part as `carPart`. */
export function busGeometry(look: BusLook, plain: boolean): BufferGeometry {
  const m = look.model(plain);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(m.positions), 3));
  g.setAttribute("normal", new BufferAttribute(new Float32Array(m.normals), 3));
  g.setAttribute("carPart", new BufferAttribute(Float32Array.from(m.surfaces, (s) => PARTS[s]), 1));
  return g;
}

/** A bar 1 long and 1 wide, flat, its dark edge drawn under it: `core` is 0 on the edge and 1 on the bar. */
function barGeometry(): BufferGeometry {
  const { long, wide, edge } = BUSES.bar;
  const quad = (hx: number, hz: number, y: number) => [-hx, y, -hz, -hx, y, hz, hx, y, hz, -hx, y, -hz, hx, y, hz, hx, y, -hz];
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array([...quad(0.5, 0.5, 0), ...quad(0.5 - edge / long, 0.5 - edge / wide, 0)]), 3));
  g.setAttribute("core", new BufferAttribute(Float32Array.from({ length: 12 }, (_, k) => (k < 6 ? 0 : 1)), 1));
  return g;
}

function barMaterial(): MeshBasicNodeMaterial {
  // Over the buildings, as the bus lines are: a street between towers is out of sight from a district away.
  const m = new MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, side: DoubleSide });
  m.name = "bus bars";
  const edge = new Color(BUSES.bar.edgeColour);
  const line = varying(attribute<"vec4">("carPaint", "vec4"));
  m.colorNode = vec4(mix(vec3(edge.r, edge.g, edge.b), line.xyz, attribute<"float">("core", "float")), 1);
  hazeLess(m);
  return m;
}

const most = (form: "bus" | "bar") => Math.max(...Object.values(BUS_COUNTS).map((c) => c[form])) + 1;

export function createBusLayer(scene: Scene, look: BusLook): BusLayer {
  const paint = createCarPaintMaterial({ body: look.body, sign: look.sign });
  paint.name = "buses";
  const bars = barMaterial();
  const make = (geometry: BufferGeometry, material: Material, capacity: number, name: string): InstancedMesh => {
    geometry.setAttribute("carPaint", new InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.name = name;
    // One hidden instance stands in the scene, so a switch's precompile finds its shader (lighting.ts, `standInScene`).
    mesh.count = 1;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    scene.add(mesh);
    return mesh;
  };
  const full = make(busGeometry(look, false), paint, most("bus"), "buses");
  const plain = make(busGeometry(look, true), paint, most("bus"), "buses plain");
  const bar = make(barGeometry(), bars, most("bar"), "bus bars");
  // Over the bus lines' ribbons (8.5).
  bar.renderOrder = 8.6;
  const meshes = [full, plain, bar];
  let plainOn = false;
  let drawn = { buses: 0, bars: 0 };

  const at = new Object3D();
  // Turned to its heading, then tipped to its climb.
  at.rotation.order = "YZX";
  const colour = new Color();
  /** Writes instance `k` where it differs from what it was, so a bus that stands uploads nothing. */
  const write = (mesh: InstancedMesh, k: number, hex: number): void => {
    at.updateMatrix();
    const m = mesh.instanceMatrix.array;
    const e = at.matrix.elements;
    for (let i = 0; i < 16; i++) {
      if (m[k * 16 + i] === Math.fround(e[i] ?? 0)) continue;
      m.set(e, k * 16);
      mesh.instanceMatrix.needsUpdate = true;
      break;
    }
    const attr = mesh.geometry.getAttribute("carPaint") as InstancedBufferAttribute;
    colour.setHex(hex);
    if (attr.array[k * 4] === Math.fround(colour.r) && attr.array[k * 4 + 1] === Math.fround(colour.g) && attr.array[k * 4 + 2] === Math.fround(colour.b)) return;
    attr.setXYZW(k, colour.r, colour.g, colour.b, 0);
    attr.needsUpdate = true;
  };

  return {
    draw(buses, form, camera, viewHeight) {
      const mesh = form === "bar" ? bar : plainOn ? plain : full;
      const n = form === "none" ? 0 : Math.min(buses.length, mesh.instanceMatrix.count);
      for (let k = 0; k < n; k++) {
        const b = buses[k] as BusDraw;
        if (form === "bar") {
          const c = camera.position;
          const perPixel = Math.max(look.length / BUSES.bar.long, pinMetres(Math.hypot(b.x - c.x, b.y - c.y, b.z - c.z), camera.fov, viewHeight, 1));
          at.position.set(b.x, b.y + BUSES.bar.lift, b.z);
          at.scale.set(perPixel * BUSES.bar.long, 1, perPixel * BUSES.bar.wide);
        } else {
          at.position.set(b.x, b.y, b.z);
          at.scale.set(1, 1, 1);
        }
        // Three turns +x toward -z for a positive angle about y.
        at.rotation.set(0, -b.heading, b.pitch);
        write(mesh, k, b.colour);
      }
      for (const m of meshes) {
        const shown = m === mesh && n > 0;
        m.visible = shown;
        m.count = shown ? n : 1;
      }
      drawn = { buses: form === "bus" ? n : 0, bars: form === "bar" ? n : 0 };
    },
    setOpacity(opacity) {
      fadeTo(paint, opacity);
    },
    setPlain(on) {
      plainOn = on;
    },
    counts: () => drawn,
    dispose() {
      for (const m of meshes) {
        scene.remove(m);
        m.geometry.dispose();
        m.dispose();
      }
      paint.dispose();
      bars.dispose();
    },
  };
}
