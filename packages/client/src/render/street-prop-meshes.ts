// The street props on screen (M5.5-10): fire hydrants and parked cars, near
// the camera in the street band, at Balanced and High. Where they stand
// comes from street-props.ts, chunk by chunk, from the sidewalks the road
// layer gives (road-geometry.ts, `kerbRuns`) and the drives and car spots of
// the buildings' lots (building-meshes.ts, `parking`). The street trees are
// placed the same way and drawn by the decoration with the other canopy
// trees (decor-meshes.ts), which asks this layer for them.
//
// Every hydrant in range is one instance of one mesh, and every parked car
// one instance of its model's mesh, in the cars' paint and glass
// (car-meshes.ts): a few draw calls for the whole street band. The instances
// are written again when a chunk is built or dropped, or the camera has
// moved far enough that others come within the distance they are drawn at.

import { Color, InstancedMesh, Object3D, type BufferGeometry, type InstancedBufferAttribute } from "three/webgpu";
import { stillGroup } from "./still";
import { CHUNKS_PER_SIDE, CHUNK_SIZE, type Terrain } from "@city-council/sim";
import type { ZoomBand } from "../camera/zoom-band";
import { CARS, STREET_PROPS } from "./config";
import { createCarPaintMaterial, paintedCarMesh, writePaint } from "./car-meshes";
import type { DecorInstances } from "./decor";
import { createPropMaterial, hydrantGeometry } from "./road-meshes";
import { PROP_STRIDE, neighbourhood, type DeckLine, type KerbRun } from "./road-geometry";
import { PARKED_STRIDE, lotCars, placeStreetProps, type Density, type StreetProps } from "./street-props";
import type { CarPaint } from "../theme/theme";

/** What the street props draw: each kind on or off, and how dense. */
export interface StreetPropLook {
  /** `streetTrees` in VISUAL_FEATURES: the decoration asks for them. */
  trees: boolean;
  /** `hydrants`. */
  hydrants: boolean;
  /** `parkedCars`. */
  parked: boolean;
  /** `denseProps`: High's figures. */
  density: Density;
}

/** Low's look: no street props. */
export const NO_PROPS: StreetPropLook = { trees: false, hydrants: false, parked: false, density: "balanced" };

/** Where the props come from: the sidewalks and decks of the roads round a chunk, the parking of the lots filed under a chunk, and its bus stops. */
export interface StreetPropSources {
  sides(chunk: number): { runs: readonly KerbRun[]; decks: readonly DeckLine[] };
  parking(chunk: number): { cars: Float32Array; mouths: Float32Array } | null;
  /** The ground the bus stops in a chunk keep clear, as drive mouths are given (bus-stop-meshes.ts, `clear`, M6-05). */
  stops?(chunk: number): Float32Array | null;
}

export interface StreetPropLayer {
  /** The street trees standing in chunk `chunk`, for the decoration, or null when the look plants none. */
  trees(chunk: number): DecorInstances | null;
  /**
   * Builds the props of chunks near the camera at (x, z), nearest first, for
   * up to `budgetMs` milliseconds but at least one chunk, frees those it has
   * left behind, and draws those within `STREET_PROPS.drawWithin`. Call each frame.
   */
  update(x: number, z: number, budgetMs: number): void;
  /**
   * Places the props of `chunks` again, for their roads or the lots near them changed. Returns those of them whose
   * street trees moved, for the decoration to build again.
   */
  refresh(chunks: Iterable<number>): number[];
  setLook(look: StreetPropLook): void;
  look(): StreetPropLook;
  /** The props show in the street band only. */
  setBand(band: ZoomBand): void;
  /** Shows or hides them all: the underground view hides them. */
  setVisible(on: boolean): void;
  /** Hydrants and parked cars drawn now. */
  counts(): { hydrants: number; parkedCars: number };
  /** Chunks near the camera waiting for their props, while they are shown. */
  pending(): number;
  dispose(): void;
}

/** A chunk's props as built: hydrants (`PROP_STRIDE` floats each) and parked cars along its kerbs and on its lots (`PARKED_STRIDE`). */
interface Built {
  hydrants: Float32Array;
  cars: Float32Array;
  stale: boolean;
}

/** Whether two arrays hold the same numbers. */
function sameData(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

/** How far the camera moves before the props drawn are chosen again, metres. */
const REDRAW_EVERY = 20;

export function createStreetPropLayer(terrain: Terrain, parent: Object3D, sources: StreetPropSources, paints: readonly CarPaint[], initial: StreetPropLook = NO_PROPS): StreetPropLayer {
  const root = stillGroup();
  root.name = "street props";
  parent.add(root);
  const propMaterial = createPropMaterial();
  propMaterial.name = "street props";
  const carMaterial = createCarPaintMaterial();
  carMaterial.name = "parked cars";
  const hydrantModel: BufferGeometry = hydrantGeometry();

  let look: StreetPropLook = { ...initial };
  let band: ZoomBand = "city";
  let visible = true;
  /** Each chunk's placement along its sidewalks, for the look's density, made when first asked for. */
  const placed = new Map<number, StreetProps>();
  const built = new Map<number, Built>();
  let eye: { x: number; z: number } | null = null;
  /** Where the camera was when the props drawn were chosen, or null to choose again. */
  let drawnAt: { x: number; z: number } | null = null;
  let shown = { hydrants: 0, parkedCars: 0 };
  /** The instances each mesh draws, which may be none: a hidden mesh keeps one for the precompile, so its count does not say. */
  const drawn = new Map<InstancedMesh, number>();

  // One mesh for the hydrants and one per car model, grown as needed. Each stands in the scene from the start with one
  // instance, hidden, so a switch's precompile builds its shaders (lighting.ts, `standInScene`).
  let hydrants: InstancedMesh = new InstancedMesh(hydrantModel, propMaterial, 1);
  let cars = CARS.models.map((_, i) => paintedCarMesh(i, carMaterial, 1));
  const ready = (mesh: InstancedMesh, name: string, shadows: boolean) => {
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.castShadow = shadows;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.count = 1;
    mesh.visible = false;
    root.add(mesh);
  };
  // Neither casts a shadow, as the street lights and the traffic do not: a street band holds thousands of them.
  ready(hydrants, "hydrants", false);
  cars.forEach((m, i) => ready(m, `parked ${CARS.models[i]?.name ?? i}`, false));

  const seed = terrain.seed;

  function propsOf(chunk: number): StreetProps {
    let p = placed.get(chunk);
    if (!p) {
      const { runs, decks } = sources.sides(chunk);
      let mouths: Float32Array | null = null;
      if (runs.length > 0) {
        // A drive filed under the next chunk can still meet a road in this one.
        const parts = neighbourhood(chunk).flatMap((c) => [sources.parking(c)?.mouths ?? null, sources.stops?.(c) ?? null]);
        const n = parts.reduce((sum, m) => sum + (m?.length ?? 0), 0);
        if (n > 0) {
          mouths = new Float32Array(n);
          let o = 0;
          for (const m of parts) {
            if (!m) continue;
            mouths.set(m, o);
            o += m.length;
          }
        }
      }
      p = placeStreetProps(seed, terrain, chunk, runs, mouths, look.density, paints.length, decks);
      placed.set(chunk, p);
    }
    return p;
  }

  function build(chunk: number): void {
    const p = propsOf(chunk);
    const lot = look.parked ? lotCars(seed, sources.parking(chunk)?.cars ?? null, look.density, paints.length) : new Float32Array(0);
    const kerb = look.parked ? p.kerbCars : new Float32Array(0);
    const carsHere = new Float32Array(kerb.length + lot.length);
    carsHere.set(kerb);
    carsHere.set(lot, kerb.length);
    built.set(chunk, { hydrants: look.hydrants ? p.hydrants : new Float32Array(0), cars: carsHere, stale: false });
    drawnAt = null;
  }

  const on = () => visible && band === "street" && (look.hydrants || look.parked);

  /** Ground distance from the camera to the nearest point of chunk `c`. */
  function reach(c: number): number {
    if (!eye) return Infinity;
    const cx = ((c % CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
    const cz = (Math.floor(c / CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
    const dx = Math.max(0, Math.abs(eye.x - cx) - CHUNK_SIZE / 2);
    const dz = Math.max(0, Math.abs(eye.z - cz) - CHUNK_SIZE / 2);
    return Math.hypot(dx, dz);
  }

  /** Chunks within `STREET_PROPS.buildWithin` of the camera, nearest first. */
  function near(): number[] {
    if (!eye) return [];
    const span = Math.ceil(STREET_PROPS.buildWithin / CHUNK_SIZE) + 1;
    const ci = Math.floor(eye.x / CHUNK_SIZE);
    const cj = Math.floor(eye.z / CHUNK_SIZE);
    const out: number[] = [];
    for (let j = Math.max(0, cj - span); j <= Math.min(CHUNKS_PER_SIDE - 1, cj + span); j++) {
      for (let i = Math.max(0, ci - span); i <= Math.min(CHUNKS_PER_SIDE - 1, ci + span); i++) {
        const c = j * CHUNKS_PER_SIDE + i;
        if (reach(c) <= STREET_PROPS.buildWithin) out.push(c);
      }
    }
    return out.sort((a, b) => reach(a) - reach(b) || a - b);
  }

  const matrix = new Object3D();
  const colour = new Color();

  /** A mesh like `mesh` with room for `count`, or `mesh` itself if it has. The old one leaves the scene. */
  function room(mesh: InstancedMesh, count: number, make: (capacity: number) => InstancedMesh): InstancedMesh {
    if (count <= mesh.instanceMatrix.count) return mesh;
    const next = make(Math.max(count, mesh.instanceMatrix.count * 2, 64));
    next.name = mesh.name;
    next.frustumCulled = false;
    next.castShadow = mesh.castShadow;
    next.receiveShadow = true;
    next.matrixAutoUpdate = false;
    root.remove(mesh);
    drawn.delete(mesh);
    // The hydrants share one geometry, which stays; a car mesh's geometry carries its own paints and goes with it.
    if (mesh !== hydrants) mesh.geometry.dispose();
    mesh.dispose();
    root.add(next);
    return next;
  }

  /** Writes every hydrant and parked car within `STREET_PROPS.drawWithin` of the camera into the meshes. */
  function redraw(): void {
    if (!eye) return;
    const r2 = STREET_PROPS.drawWithin * STREET_PROPS.drawWithin;
    const within = (x: number, z: number) => (x - (eye?.x ?? 0)) ** 2 + (z - (eye?.z ?? 0)) ** 2 <= r2;
    let nHydrants = 0;
    const perModel = CARS.models.map(() => 0);
    for (const b of built.values()) {
      for (let o = 0; o + PROP_STRIDE <= b.hydrants.length; o += PROP_STRIDE) if (within(b.hydrants[o] ?? 0, b.hydrants[o + 2] ?? 0)) nHydrants++;
      for (let o = 0; o + PARKED_STRIDE <= b.cars.length; o += PARKED_STRIDE) {
        if (!within(b.cars[o] ?? 0, b.cars[o + 2] ?? 0)) continue;
        const m = b.cars[o + 4] ?? 0;
        perModel[m] = (perModel[m] ?? 0) + 1;
      }
    }
    hydrants = room(hydrants, nHydrants, (n) => new InstancedMesh(hydrantModel, propMaterial, n));
    cars = cars.map((mesh, i) => room(mesh, perModel[i] ?? 0, (n) => paintedCarMesh(i, carMaterial, n)));
    let h = 0;
    const k = CARS.models.map(() => 0);
    for (const b of built.values()) {
      for (let o = 0; o + PROP_STRIDE <= b.hydrants.length; o += PROP_STRIDE) {
        const x = b.hydrants[o] ?? 0;
        const z = b.hydrants[o + 2] ?? 0;
        if (!within(x, z)) continue;
        matrix.position.set(x, b.hydrants[o + 1] ?? 0, z);
        matrix.rotation.set(0, b.hydrants[o + 3] ?? 0, 0);
        matrix.updateMatrix();
        hydrants.setMatrixAt(h++, matrix.matrix);
      }
      for (let o = 0; o + PARKED_STRIDE <= b.cars.length; o += PARKED_STRIDE) {
        const x = b.cars[o] ?? 0;
        const z = b.cars[o + 2] ?? 0;
        if (!within(x, z)) continue;
        const m = b.cars[o + 4] ?? 0;
        const mesh = cars[m];
        if (!mesh) continue;
        const slot = k[m] ?? 0;
        matrix.position.set(x, b.cars[o + 1] ?? 0, z);
        // Three turns +x toward -z for a positive angle about y (car-meshes.ts).
        matrix.rotation.set(0, -(b.cars[o + 3] ?? 0), 0);
        matrix.updateMatrix();
        mesh.setMatrixAt(slot, matrix.matrix);
        writePaint((mesh.geometry.getAttribute("carPaint") as InstancedBufferAttribute).array as Float32Array, slot, paints, b.cars[o + 5] ?? 0, colour);
        k[m] = slot + 1;
      }
    }
    hydrants.count = h;
    drawn.set(hydrants, h);
    hydrants.instanceMatrix.needsUpdate = true;
    cars.forEach((mesh, i) => {
      mesh.count = k[i] ?? 0;
      drawn.set(mesh, mesh.count);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.geometry.getAttribute("carPaint").needsUpdate = true;
    });
    shown = { hydrants: h, parkedCars: k.reduce((sum, n) => sum + n, 0) };
    drawnAt = { ...eye };
    show();
  }

  /** Shows the meshes with anything to draw while the props are on; hidden, each keeps one instance for the precompile. */
  function show(): void {
    const yes = on();
    for (const mesh of [hydrants, ...cars]) {
      const n = drawn.get(mesh) ?? 0;
      mesh.visible = yes && n > 0;
      mesh.count = Math.max(1, n);
    }
    if (!yes) shown = { hydrants: 0, parkedCars: 0 };
  }

  function clearAll(): void {
    built.clear();
    drawnAt = null;
    for (const mesh of [hydrants, ...cars]) drawn.set(mesh, 0);
    shown = { hydrants: 0, parkedCars: 0 };
    show();
  }

  return {
    trees(chunk) {
      if (!look.trees) return null;
      return propsOf(chunk).trees;
    },
    update(x, z, budgetMs) {
      eye = { x, z };
      if (!on()) return;
      const start = performance.now();
      let any = false;
      const wanted = near();
      const keep = new Set(wanted);
      for (const c of [...built.keys()]) {
        if (keep.has(c)) continue;
        built.delete(c);
        drawnAt = null;
      }
      // Stale chunks first: their old props stand until the new ones replace them.
      for (const c of [...wanted.filter((c) => built.get(c)?.stale), ...wanted.filter((c) => !built.has(c))]) {
        if (any && performance.now() - start >= budgetMs) break;
        build(c);
        any = true;
      }
      if (!drawnAt || Math.hypot(drawnAt.x - x, drawnAt.z - z) >= REDRAW_EVERY) redraw();
    },
    refresh(chunks) {
      const moved: number[] = [];
      for (const c of chunks) {
        const before = placed.get(c);
        placed.delete(c);
        const b = built.get(c);
        if (b) b.stale = true;
        // A chunk never asked for has no trees drawn to move.
        if (!before || !look.trees) continue;
        if (!sameData(before.trees.data, propsOf(c).trees.data)) moved.push(c);
      }
      return moved;
    },
    setLook(next) {
      if (next.trees === look.trees && next.hydrants === look.hydrants && next.parked === look.parked && next.density === look.density) return;
      // Where the props stand hangs on the density alone.
      if (next.density !== look.density) placed.clear();
      look = { ...next };
      clearAll();
    },
    look: () => ({ ...look }),
    setBand(next) {
      band = next;
      show();
    },
    setVisible(v) {
      visible = v;
      show();
    },
    counts: () => (on() ? shown : { hydrants: 0, parkedCars: 0 }),
    pending() {
      if (!on() || !eye) return 0;
      return near().filter((c) => !built.has(c) || built.get(c)?.stale).length;
    },
    dispose() {
      parent.remove(root);
      for (const mesh of cars) mesh.geometry.dispose();
      for (const mesh of [hydrants, ...cars]) mesh.dispose();
      hydrantModel.dispose();
      propMaterial.dispose();
      carMaterial.dispose();
    },
  };
}
