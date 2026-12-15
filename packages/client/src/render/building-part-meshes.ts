// The parts near the camera on screen (M5.5-13): roof kits at Balanced and
// High (`roofKits` in VISUAL_FEATURES), and cornices, balconies and
// entrances at Balanced and High since #760 (`facadeParts`), in the street
// band. Where they stand
// comes from building-parts.ts, chunk by chunk, from the roofs and walls of
// the buildings drawn there (building-meshes.ts, `partsOf`).
//
// Every part is one instance of a unit box or cylinder, stretched to its
// size, turned with its building and coloured per instance: one mesh for
// each kind of part (building-parts.ts, `PART`) and each of the two sets, a
// few draw calls for the whole street band. As the street props do, a chunk
// is placed a few a frame, nearest first, and the instances are written
// again when a chunk is built or dropped, or the camera has moved far enough
// that others come within the distance they are drawn at.
//
// Each set fades out over the last metres of its distance, by a dither fixed
// to the pixel and the distance across the ground from the camera to the
// fragment, so a part comes in and goes out as the camera moves and never
// pops. As the building levels of detail do (M2-13), what is added near the
// camera is built a few chunks a frame, and the frame keeps drawing.

import { cameraPosition, dot, float, floor, fract, positionWorld, screenCoordinate, vec2 } from "three/tsl";
import { BoxGeometry, Color, CylinderGeometry, InstancedBufferAttribute, InstancedMesh, type BufferGeometry, type Object3D } from "three/webgpu";
import { stillGroup } from "./still";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "@city-council/sim";
import type { ZoomBand } from "../camera/zoom-band";
import { BUILDING_PARTS } from "./config";
import { PART, PART_STRIDE, facadeParts, roofKits, type PartColours, type PartKind } from "./building-parts";
import type { PartSource } from "./building-meshes";
import { litMaterial, setFinish, type LitMaterial, type SurfaceFinish } from "./materials";
import type { Theme } from "../theme/theme";

/** What the parts draw: the roof kits, and the cornices, balconies and entrances. */
export interface PartLook {
  /** `roofKits` in VISUAL_FEATURES. */
  kits: boolean;
  /** `facadeParts`. */
  facade: boolean;
}

/** Low's look: no parts. */
export const NO_PARTS: PartLook = { kits: false, facade: false };

/** The two sets of parts, each with its distances (`BUILDING_PARTS.kits` and `.facade`). */
type Set_ = "kits" | "facade";
const SETS: readonly Set_[] = ["kits", "facade"];

/** Floats per part in the world: its kind, x, y and z of the middle of its foot, its turn about +y, its size and its colour. */
const WORLD_STRIDE = 9;

export interface BuildingPartLayer {
  /**
   * Places the parts of chunks near the camera at (x, z), nearest first, for up to `budgetMs` milliseconds but at
   * least one chunk, frees those it has left behind, and draws those within their distance. Call each frame.
   */
  update(x: number, z: number, budgetMs: number): void;
  /** Places the parts of `chunks` again, for the buildings in them changed. */
  refresh(chunks: Iterable<number>): void;
  setLook(look: PartLook): void;
  look(): PartLook;
  /** The parts show in the street band only. */
  setBand(band: ZoomBand): void;
  /** Shows or hides them all: the underground view hides them. */
  setVisible(on: boolean): void;
  /** Parts drawn now, of each set. For the debug panel and tests. */
  counts(): { kits: number; facade: number };
  /** Chunks near the camera waiting for their parts, while they are shown. */
  pending(): number;
  dispose(): void;
}

/** A chunk's parts as placed: each set's, `WORLD_STRIDE` floats each, and each building's placement, kept for the next build. */
interface Built {
  kits: Float32Array;
  facade: Float32Array;
  stale: boolean;
  buildings: Map<number, Placement>;
}

/** One building's parts in the world, and what they were placed from: a building that has not changed keeps them. */
interface Placement {
  from: PartSource;
  kits: number[];
  facade: number[];
}

/** Whether `a` and `b` place the same parts: the same model's data, where and how it stands, and its trim. */
const sameSource = (a: PartSource, b: PartSource) =>
  a.roofs === b.roofs && a.solids === b.solids && a.walls === b.walls && a.x === b.x && a.y === b.y && a.z === b.z && a.angle === b.angle && a.sx === b.sx && a.sz === b.sz && a.trim === b.trim;

/**
 * 1 where a pixel of a part is drawn, 0 where it is not: every pixel within `within - fade` metres of the camera
 * across the ground, none past `within`, and between the two a share by a dither fixed to the pixel.
 */
function faded(within: number, fade: number) {
  const dx = positionWorld.x.sub(cameraPosition.x);
  const dz = positionWorld.z.sub(cameraPosition.z);
  const reach = dx.mul(dx).add(dz.mul(dz)).sqrt();
  const share = float(within).sub(reach).div(fade).clamp(0, 1);
  const d = fract(fract(dot(floor(screenCoordinate.xy), vec2(0.06711056, 0.00583715))).mul(52.9829189));
  return d.lessThan(share);
}

/** The unit shape each kind of part is drawn from, standing on its foot: a box, or a cylinder of eight sides. */
function unitShape(kind: PartKind): BufferGeometry {
  const g = kind === PART.round ? new CylinderGeometry(0.5, 0.5, 1, 8, 1) : new BoxGeometry(1, 1, 1);
  g.translate(0, 0.5, 0);
  // The parts take their colour per instance and need nothing else of the geometry.
  g.deleteAttribute("uv");
  return g;
}

/** The kinds of part each set draws. */
const KINDS: Record<Set_, readonly PartKind[]> = { kits: [PART.metal, PART.round, PART.trim, PART.glass], facade: [PART.metal, PART.trim, PART.glass] };

export function createBuildingPartLayer(parent: Object3D, partsOf: (chunk: number) => PartSource[] | null, theme: Theme, initial: PartLook = NO_PARTS): BuildingPartLayer {
  const root = stillGroup();
  root.name = "building parts";
  parent.add(root);
  const finishes: Record<PartKind, SurfaceFinish> = { [PART.metal]: theme.kits.finish, [PART.round]: theme.kits.finish, [PART.trim]: theme.surfaces.trim, [PART.glass]: theme.surfaces.glass };
  const shapes = new Map<PartKind, BufferGeometry>();
  const shapeOf = (kind: PartKind) => {
    let g = shapes.get(kind);
    if (!g) {
      g = unitShape(kind);
      shapes.set(kind, g);
    }
    return g;
  };
  const materials: LitMaterial[] = [];
  /** One mesh for each set and kind, grown as needed. */
  const meshes = new Map<string, InstancedMesh>();
  const keyOf = (set: Set_, kind: PartKind) => `${set} ${kind}`;
  const materialOf = new Map<string, LitMaterial>();
  for (const set of SETS) {
    const range = BUILDING_PARTS[set];
    for (const kind of KINDS[set]) {
      const m = litMaterial();
      m.name = `building parts: ${set} ${kind}`;
      setFinish(m, finishes[kind]);
      // A mask and not an opacity, as the building forms' fade is.
      m.maskNode = faded(range.drawWithin, range.fade);
      materials.push(m);
      materialOf.set(keyOf(set, kind), m);
    }
  }
  /** A mesh for `set` and `kind` with room for `capacity`. Each stands in the scene from the start, hidden, so a switch's precompile builds its shaders. */
  function make(set: Set_, kind: PartKind, capacity: number): InstancedMesh {
    const material = materialOf.get(keyOf(set, kind));
    if (!material) throw new Error(`no material for ${set} ${kind}`);
    const mesh = new InstancedMesh(shapeOf(kind), material, capacity);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
    mesh.name = `building parts: ${set} ${kind}`;
    mesh.frustumCulled = false;
    // None casts a shadow, as the street props do not: the street band holds tens of thousands of them.
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.count = 1;
    mesh.visible = false;
    root.add(mesh);
    return mesh;
  }
  for (const set of SETS) for (const kind of KINDS[set]) meshes.set(keyOf(set, kind), make(set, kind, 1));

  let look: PartLook = { ...initial };
  let band: ZoomBand = "city";
  let visible = true;
  const built = new Map<number, Built>();
  let eye: { x: number; z: number } | null = null;
  /** Where the camera was when the parts drawn were chosen, or null to choose again. */
  let drawnAt: { x: number; z: number } | null = null;
  const drawn = new Map<InstancedMesh, number>();
  let shown = { kits: 0, facade: 0 };

  const on = () => visible && band === "street" && (look.kits || look.facade);
  /** How far out chunks are placed: the furthest set's. */
  const buildWithin = () => Math.max(look.kits ? BUILDING_PARTS.kits.buildWithin : 0, look.facade ? BUILDING_PARTS.facade.buildWithin : 0);

  /**
   * The parts of chunk `chunk`'s buildings, in the world. A building whose model, place and trim are as at the chunk's
   * last build keeps its parts, so a chunk built again for one building that came or went places only that one.
   */
  function build(chunk: number): void {
    const before = built.get(chunk)?.buildings;
    const buildings = new Map<number, Placement>();
    const local: number[] = [];
    for (const b of partsOf(chunk) ?? []) {
      const kept = before?.get(b.id);
      if (kept && sameSource(kept.from, b)) {
        buildings.set(b.id, kept);
        continue;
      }
      const colours: PartColours = { metals: theme.kits.colours, trim: b.trim, glass: theme.fixed.glass };
      const c = Math.cos(b.angle);
      const s = Math.sin(b.angle);
      // three.js's turn about +y, as the building's instance matrix turns its model.
      const toWorld = (): number[] => {
        const into: number[] = [];
        for (let o = 0; o + PART_STRIDE <= local.length; o += PART_STRIDE) {
          const x = local[o + 1] ?? 0;
          const z = local[o + 3] ?? 0;
          into.push(local[o] ?? 0, b.x + x * c + z * s, b.y + (local[o + 2] ?? 0), b.z - x * s + z * c, b.angle, local[o + 4] ?? 0, local[o + 5] ?? 0, local[o + 6] ?? 0, local[o + 7] ?? 0);
        }
        local.length = 0;
        return into;
      };
      if (look.kits) roofKits(b.id, b.roofs, b.solids, b.sx, b.sz, colours, local);
      const kits = toWorld();
      if (look.facade) facadeParts(b.id, b.walls, b.sx, b.sz, colours, local);
      const facade = toWorld();
      buildings.set(b.id, { from: b, kits, facade });
    }
    const join = (set: Set_) => {
      let n = 0;
      for (const p of buildings.values()) n += p[set].length;
      const out = new Float32Array(n);
      let o = 0;
      for (const p of buildings.values()) {
        out.set(p[set], o);
        o += p[set].length;
      }
      return out;
    };
    built.set(chunk, { kits: join("kits"), facade: join("facade"), stale: false, buildings });
    // Drawn again only when the chunk holds parts the camera is near enough to see.
    if (reach(chunk) <= Math.max(BUILDING_PARTS.kits.drawWithin, BUILDING_PARTS.facade.drawWithin) + BUILDING_PARTS.redrawEvery) drawnAt = null;
  }

  /** Ground distance from the camera to the nearest point of chunk `c`. */
  function reach(c: number): number {
    if (!eye) return Infinity;
    const cx = ((c % CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
    const cz = (Math.floor(c / CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
    const dx = Math.max(0, Math.abs(eye.x - cx) - CHUNK_SIZE / 2);
    const dz = Math.max(0, Math.abs(eye.z - cz) - CHUNK_SIZE / 2);
    return Math.hypot(dx, dz);
  }

  /** Chunks within the placing distance of the camera, nearest first. */
  function near(): number[] {
    if (!eye) return [];
    const within = buildWithin();
    const span = Math.ceil(within / CHUNK_SIZE) + 1;
    const ci = Math.floor(eye.x / CHUNK_SIZE);
    const cj = Math.floor(eye.z / CHUNK_SIZE);
    const out: number[] = [];
    for (let j = Math.max(0, cj - span); j <= Math.min(CHUNKS_PER_SIDE - 1, cj + span); j++) {
      for (let i = Math.max(0, ci - span); i <= Math.min(CHUNKS_PER_SIDE - 1, ci + span); i++) {
        const c = j * CHUNKS_PER_SIDE + i;
        if (reach(c) <= within) out.push(c);
      }
    }
    return out.sort((a, b) => reach(a) - reach(b) || a - b);
  }

  const colour = new Color();

  /** Writes every part within its set's distance of the camera, and the distance it moves before the next redraw, into the meshes. */
  function redraw(): void {
    if (!eye) return;
    const ex = eye.x;
    const ez = eye.z;
    const counts = new Map<string, number>();
    const within = (set: Set_) => {
      const r = BUILDING_PARTS[set].drawWithin + BUILDING_PARTS.redrawEvery;
      return r * r;
    };
    const each = (set: Set_, fn: (data: Float32Array, o: number) => void) => {
      const r2 = within(set);
      for (const b of built.values()) {
        const data = b[set];
        for (let o = 0; o + WORLD_STRIDE <= data.length; o += WORLD_STRIDE) {
          const dx = (data[o + 1] ?? 0) - ex;
          const dz = (data[o + 3] ?? 0) - ez;
          if (dx * dx + dz * dz <= r2) fn(data, o);
        }
      }
    };
    const sets = SETS.filter((set) => look[set]);
    for (const set of sets) each(set, (data, o) => counts.set(keyOf(set, data[o] as PartKind), (counts.get(keyOf(set, data[o] as PartKind)) ?? 0) + 1));
    // Room for every instance: a mesh too small for its count is replaced by one twice as big.
    for (const set of SETS) {
      for (const kind of KINDS[set]) {
        const key = keyOf(set, kind);
        const mesh = meshes.get(key);
        const n = counts.get(key) ?? 0;
        if (!mesh || n <= mesh.instanceMatrix.count) continue;
        root.remove(mesh);
        drawn.delete(mesh);
        mesh.dispose();
        meshes.set(key, make(set, kind, Math.max(n, mesh.instanceMatrix.count * 2, 256)));
      }
    }
    const written = new Map<string, number>();
    for (const set of sets) {
      each(set, (data, o) => {
        const key = keyOf(set, data[o] as PartKind);
        const mesh = meshes.get(key);
        if (!mesh) return;
        const k = written.get(key) ?? 0;
        written.set(key, k + 1);
        const angle = data[o + 4] ?? 0;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const w = data[o + 5] ?? 1;
        const h = data[o + 6] ?? 1;
        const d = data[o + 7] ?? 1;
        // A turn about +y, then the part's size, then where it stands: column by column.
        const m = mesh.instanceMatrix.array as Float32Array;
        const at = k * 16;
        m[at] = c * w;
        m[at + 1] = 0;
        m[at + 2] = -s * w;
        m[at + 3] = 0;
        m[at + 4] = 0;
        m[at + 5] = h;
        m[at + 6] = 0;
        m[at + 7] = 0;
        m[at + 8] = s * d;
        m[at + 9] = 0;
        m[at + 10] = c * d;
        m[at + 11] = 0;
        m[at + 12] = data[o + 1] ?? 0;
        m[at + 13] = data[o + 2] ?? 0;
        m[at + 14] = data[o + 3] ?? 0;
        m[at + 15] = 1;
        colour.setHex(data[o + 8] ?? 0);
        const rgb = mesh.instanceColor?.array as Float32Array | undefined;
        if (rgb) {
          rgb[k * 3] = colour.r;
          rgb[k * 3 + 1] = colour.g;
          rgb[k * 3 + 2] = colour.b;
        }
      });
    }
    shown = { kits: 0, facade: 0 };
    for (const set of SETS) {
      for (const kind of KINDS[set]) {
        const key = keyOf(set, kind);
        const mesh = meshes.get(key);
        if (!mesh) continue;
        const n = look[set] ? (written.get(key) ?? 0) : 0;
        drawn.set(mesh, n);
        shown[set] += n;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    drawnAt = { x: ex, z: ez };
    show();
  }

  /** Shows the meshes with anything to draw while the parts are on; hidden, each keeps one instance for the precompile. */
  function show(): void {
    const yes = on();
    for (const mesh of meshes.values()) {
      const n = drawn.get(mesh) ?? 0;
      mesh.visible = yes && n > 0;
      mesh.count = Math.max(1, n);
    }
  }

  function clearAll(): void {
    built.clear();
    drawnAt = null;
    for (const mesh of meshes.values()) drawn.set(mesh, 0);
    shown = { kits: 0, facade: 0 };
    show();
  }

  return {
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
      // Stale chunks first: their old parts stand until the new ones replace them.
      for (const c of [...wanted.filter((c) => built.get(c)?.stale), ...wanted.filter((c) => !built.has(c))]) {
        if (any && performance.now() - start >= budgetMs) break;
        build(c);
        any = true;
      }
      if (!drawnAt || Math.hypot(drawnAt.x - x, drawnAt.z - z) >= BUILDING_PARTS.redrawEvery) redraw();
    },
    refresh(chunks) {
      for (const c of chunks) {
        const b = built.get(c);
        if (b) b.stale = true;
      }
    },
    setLook(next) {
      if (next.kits === look.kits && next.facade === look.facade) return;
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
    counts: () => (on() ? { ...shown } : { kits: 0, facade: 0 }),
    pending() {
      if (!on() || !eye) return 0;
      return near().filter((c) => !built.has(c) || built.get(c)?.stale).length;
    },
    dispose() {
      parent.remove(root);
      for (const mesh of meshes.values()) mesh.dispose();
      for (const g of shapes.values()) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
