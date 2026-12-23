// The trailers and shipping containers on screen (M5.7-16, PRD "Life in
// industrial districts"), near the camera in the street band, at every
// preset. Where they stand comes from yard-goods.ts, chunk by chunk, from
// the spots of the buildings' models (building-meshes.ts, `yardGoods`) and
// each building's truck loads a day.
//
// Every trailer in range is one instance of one mesh and every container
// one of another, each in its paint: two draw calls for the whole street
// band. The instances are written again when a chunk is built or dropped,
// when a landing changes a building's figures, or when the camera has moved
// far enough that others come within the distance they are drawn at. Nothing
// moves on its own, so a frame that changes nothing draws the same picture.

import { BoxGeometry, BufferAttribute, Color, InstancedBufferAttribute, InstancedMesh, Object3D, type BufferGeometry } from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "@city-council/sim";
import type { ZoomBand } from "../camera/zoom-band";
import { YARD_LOOK } from "./config";
import { litMaterial, setSurface } from "./materials";
import { stillGroup } from "./still";
import { YARD_GOODS } from "../theme/model";
import { YARD_GOOD_STRIDE, placeYardGoods, type YardGoods, type YardSpots } from "./yard-goods";

export interface YardGoodsLayer {
  /**
   * Builds the yard goods of chunks near the camera at (x, z), nearest first, for up to `budgetMs` milliseconds but
   * at least one chunk, frees those it has left behind, and draws those within `YARD_LOOK.drawWithin`. Call each
   * frame. True when what is drawn changed.
   */
  update(x: number, z: number, budgetMs: number): boolean;
  /** Places the goods of `chunks` again, or of every chunk built with none given: their lots or figures changed. */
  refresh(chunks?: Iterable<number>): void;
  /** They show in the street band only. */
  setBand(band: ZoomBand): void;
  /** Shows or hides them all: the underground view hides them. */
  setVisible(on: boolean): void;
  /** Trailers and containers drawn now. */
  counts(): { trailers: number; containers: number };
  /** Chunks near the camera waiting for their goods, while they are shown. */
  pending(): number;
  dispose(): void;
}

/** A box `long` along x, `wide` along z, from `y0` to `y1`, centred on x = `x`, in one colour. */
function box(long: number, wide: number, y0: number, y1: number, x: number, hex: number): BufferGeometry {
  const g = new BoxGeometry(long, y1 - y0, wide).translate(x, (y0 + y1) / 2, 0).toNonIndexed();
  g.deleteAttribute("uv");
  const c = new Color(hex);
  const n = g.getAttribute("position").count;
  const colors = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) colors.set([c.r, c.g, c.b], v * 3);
  g.setAttribute("color", new BufferAttribute(colors, 3));
  return g;
}

function merged(parts: BufferGeometry[]): BufferGeometry {
  const g = mergeGeometries(parts);
  if (!g) throw new Error("yard goods geometry parts do not match");
  for (const p of parts) p.dispose();
  return g;
}

/**
 * A box trailer with no tractor, its front toward +x: the box on its frame, a pair of axles at the back and the
 * landing legs it stands on at the front. The body is white, so the instance's paint colours it; the frame, wheels
 * and legs are dark under any paint.
 */
export function trailerGeometry(): BufferGeometry {
  const { long, wide, high } = YARD_GOODS.trailer;
  const floor = 1.25;
  const dark = YARD_LOOK.trailer.frame;
  return merged([
    box(long, wide, floor, high, 0, 0xffffff),
    box(long - 0.4, wide - 0.5, floor - 0.25, floor, 0, dark),
    box(2.6, wide - 0.1, 0, 1.0, -long / 2 + 2.2, dark),
    box(0.3, wide - 0.6, 0, floor - 0.25, long / 2 - 2.4, dark),
  ]);
}

/** A 20-foot container, its length along x: white, so the instance's paint colours it. */
export function containerGeometry(): BufferGeometry {
  const { long, wide, high } = YARD_GOODS.container;
  return merged([box(long, wide, 0, high - 0.02, 0, 0xffffff)]);
}

/** Whether two arrays hold the same numbers. */
function sameData(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

interface Built extends YardGoods {
  stale: boolean;
}

export function createYardGoodsLayer(seed: number, parent: Object3D, spotsIn: (chunk: number) => YardSpots | null): YardGoodsLayer {
  const root = stillGroup();
  root.name = "yard goods";
  parent.add(root);
  const material = litMaterial({ vertexColors: true });
  material.name = "yard goods";
  setSurface(material, 0.75, 0.15);
  const trailerModel = trailerGeometry();
  const containerModel = containerGeometry();
  const trailerPaints = YARD_LOOK.trailer.paints.map((hex) => new Color(hex));
  const containerPaints = YARD_LOOK.containerPaints.map((hex) => new Color(hex));

  let band: ZoomBand = "city";
  let visible = true;
  const built = new Map<number, Built>();
  let eye: { x: number; z: number } | null = null;
  let drawnAt: { x: number; z: number } | null = null;
  let shown = { trailers: 0, containers: 0 };
  const drawn = new Map<InstancedMesh, number>();

  const make = (geometry: BufferGeometry, name: string, capacity: number): InstancedMesh => {
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.name = name;
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
    mesh.frustumCulled = false;
    // None casts a shadow, as the parked cars do not: a street band of industry holds hundreds.
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    return mesh;
  };
  // Each stands in the scene from the start with one instance, hidden, so a switch's precompile builds its shaders (lighting.ts, `standInScene`).
  let trailers = make(trailerModel, "trailers", 1);
  let containers = make(containerModel, "containers", 1);
  for (const mesh of [trailers, containers]) {
    mesh.count = 1;
    mesh.visible = false;
    root.add(mesh);
  }

  const on = () => visible && band === "street";

  /** Ground distance from the camera to the nearest point of chunk `c`. */
  function reach(c: number): number {
    if (!eye) return Infinity;
    const cx = ((c % CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
    const cz = (Math.floor(c / CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
    const dx = Math.max(0, Math.abs(eye.x - cx) - CHUNK_SIZE / 2);
    const dz = Math.max(0, Math.abs(eye.z - cz) - CHUNK_SIZE / 2);
    return Math.hypot(dx, dz);
  }

  /** Chunks within `YARD_LOOK.buildWithin` of the camera, nearest first. */
  function near(): number[] {
    if (!eye) return [];
    const span = Math.ceil(YARD_LOOK.buildWithin / CHUNK_SIZE) + 1;
    const ci = Math.floor(eye.x / CHUNK_SIZE);
    const cj = Math.floor(eye.z / CHUNK_SIZE);
    const out: number[] = [];
    for (let j = Math.max(0, cj - span); j <= Math.min(CHUNKS_PER_SIDE - 1, cj + span); j++) {
      for (let i = Math.max(0, ci - span); i <= Math.min(CHUNKS_PER_SIDE - 1, ci + span); i++) {
        const c = j * CHUNKS_PER_SIDE + i;
        if (reach(c) <= YARD_LOOK.buildWithin) out.push(c);
      }
    }
    return out.sort((a, b) => reach(a) - reach(b) || a - b);
  }

  /** Places chunk `chunk`'s goods; true when they differ from what was there. */
  function build(chunk: number): boolean {
    const next = placeYardGoods(seed, spotsIn(chunk));
    const before = built.get(chunk);
    built.set(chunk, { ...next, stale: false });
    return !before || !sameData(before.trailers, next.trailers) || !sameData(before.containers, next.containers);
  }

  const matrix = new Object3D();

  /** A mesh like `mesh` with room for `count`, or `mesh` itself if it has. The old one leaves the scene; the geometry stays. */
  function room(mesh: InstancedMesh, count: number): InstancedMesh {
    if (count <= mesh.instanceMatrix.count) return mesh;
    const next = make(mesh.geometry, mesh.name, Math.max(count, mesh.instanceMatrix.count * 2, 64));
    root.remove(mesh);
    drawn.delete(mesh);
    mesh.dispose();
    root.add(next);
    return next;
  }

  /** Writes the goods of `list` within reach into `mesh`, in `paints`; returns how many. */
  function write(mesh: InstancedMesh, list: (b: Built) => Float32Array, paints: readonly Color[], within: (x: number, z: number) => boolean): number {
    let n = 0;
    for (const b of built.values()) {
      const d = list(b);
      for (let o = 0; o + YARD_GOOD_STRIDE <= d.length; o += YARD_GOOD_STRIDE) {
        const x = d[o] ?? 0;
        const z = d[o + 2] ?? 0;
        if (!within(x, z)) continue;
        matrix.position.set(x, d[o + 1] ?? 0, z);
        // Three turns +x toward -z for a positive angle about y.
        matrix.rotation.set(0, -(d[o + 3] ?? 0), 0);
        matrix.updateMatrix();
        mesh.setMatrixAt(n, matrix.matrix);
        mesh.setColorAt(n, paints[d[o + 4] ?? 0] ?? (paints[0] as Color));
        n++;
      }
    }
    drawn.set(mesh, n);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return n;
  }

  /** Writes every trailer and container within `YARD_LOOK.drawWithin` of the camera into the meshes. */
  function redraw(): void {
    if (!eye) return;
    const { x: ex, z: ez } = eye;
    const r2 = YARD_LOOK.drawWithin * YARD_LOOK.drawWithin;
    const within = (x: number, z: number) => (x - ex) ** 2 + (z - ez) ** 2 <= r2;
    let nt = 0;
    let nc = 0;
    for (const b of built.values()) {
      for (let o = 0; o + YARD_GOOD_STRIDE <= b.trailers.length; o += YARD_GOOD_STRIDE) if (within(b.trailers[o] ?? 0, b.trailers[o + 2] ?? 0)) nt++;
      for (let o = 0; o + YARD_GOOD_STRIDE <= b.containers.length; o += YARD_GOOD_STRIDE) if (within(b.containers[o] ?? 0, b.containers[o + 2] ?? 0)) nc++;
    }
    trailers = room(trailers, nt);
    containers = room(containers, nc);
    shown = { trailers: write(trailers, (b) => b.trailers, trailerPaints, within), containers: write(containers, (b) => b.containers, containerPaints, within) };
    drawnAt = { ...eye };
    show();
  }

  /** Shows the meshes with anything to draw while the goods are on; hidden, each keeps one instance for the precompile. */
  function show(): void {
    const yes = on();
    for (const mesh of [trailers, containers]) {
      const n = drawn.get(mesh) ?? 0;
      mesh.visible = yes && n > 0;
      mesh.count = Math.max(1, n);
    }
  }

  return {
    update(x, z, budgetMs) {
      eye = { x, z };
      if (!on()) return false;
      const start = performance.now();
      let any = false;
      let moved = false;
      const wanted = near();
      const keep = new Set(wanted);
      for (const c of [...built.keys()]) {
        if (keep.has(c)) continue;
        built.delete(c);
        moved = true;
      }
      // Stale chunks first: their old goods stand until the new ones replace them.
      for (const c of [...wanted.filter((c) => built.get(c)?.stale), ...wanted.filter((c) => !built.has(c))]) {
        if (any && performance.now() - start >= budgetMs) break;
        if (build(c)) moved = true;
        any = true;
      }
      if (moved || !drawnAt || Math.hypot(drawnAt.x - x, drawnAt.z - z) >= YARD_LOOK.redrawEvery) {
        redraw();
        return true;
      }
      return false;
    },
    refresh(chunks) {
      for (const c of chunks ?? built.keys()) {
        const b = built.get(c);
        if (b) b.stale = true;
      }
    },
    setBand(next) {
      band = next;
      show();
    },
    setVisible(v) {
      visible = v;
      show();
    },
    counts: () => (on() ? shown : { trailers: 0, containers: 0 }),
    pending() {
      if (!on() || !eye) return 0;
      return near().filter((c) => !built.has(c) || built.get(c)?.stale).length;
    },
    dispose() {
      parent.remove(root);
      for (const mesh of [trailers, containers]) mesh.dispose();
      trailerModel.dispose();
      containerModel.dispose();
      material.dispose();
    },
  };
}
