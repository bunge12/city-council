// Levels of detail for buildings (issue M2-13, PRD "Zoom bands"): which
// form each 500 m chunk of buildings takes, how one form fades into the
// next, and the geometry of the three merged forms. No three.js scene here,
// so all of it can be tested without a GPU.
//
// Four forms:
// - full: the theme's models, drawn instanced (building-meshes.ts). Only
//   chunks near the camera in the street band take this form, and a chunk
//   that leaves frees its instances.
// - simple: each building its model without its small parts and paving
//   (theme/model.ts, `simplify`), all of a chunk's in one mesh. Chunks
//   within a few kilometres of the camera, in the street band beyond the
//   full form's reach and in the district band. It is the full model's own
//   geometry, colours and window pattern, so a chunk changing between it
//   and the full form keeps its shapes and colours. A chunk that leaves
//   frees it, which bounds its memory by the radius, not the city.
// - box: each building a few boxes, one for each storey of its shape
//   (`massesOf`: a podium and its tower, each tier of a set-back tower), in
//   its wall and roof colours with its window pattern, all of a chunk's in
//   one mesh. Chunks further out in the street and district bands, where a
//   building is a few pixels.
// - flat: each building a flat block on the ground, coloured by its zone
//   and density. The city band, where every chunk is in view, so the
//   blocks of `BUILDINGS.flatGroup` × `flatGroup` chunks share one mesh
//   (issue #133) and each vertex carries its chunk's slot in the group, by
//   which the shader reads that chunk's fade.
//
// A chunk going from one form to another shows both for `fadeSeconds`,
// the new one dithered in as the old one dithers out on the pixels it
// leaves, so nothing pops. The fade is one number a form carries, `fade`
// below, which the materials read.

import type { ZoomBand } from "../camera/zoom-band";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "@city-council/sim";
import { balconyOf, baseSurface, baysOn, facadeKind, FACADE, SURFACE, type ModelArrays } from "../theme/model";
import { BUILDINGS } from "./config";

export type BuildingForm = "full" | "simple" | "box" | "flat";

/**
 * The form a chunk wants. `near` is whether it is held within the full
 * form's reach (`isNear`), and `mid` within the simple form's; only the
 * street band draws near chunks in full.
 */
export function formFor(band: ZoomBand, near: boolean, mid: boolean): BuildingForm {
  if (band === "city") return "flat";
  if (band === "street" && near) return "full";
  return mid ? "simple" : "box";
}

/** Chunks a side of a group of flat blocks, chunks in one, and groups a side of the map. */
export const FLAT_GROUP = BUILDINGS.flatGroup;
export const FLAT_SLOTS = FLAT_GROUP * FLAT_GROUP;
export const FLAT_GROUPS_PER_SIDE = Math.ceil(CHUNKS_PER_SIDE / FLAT_GROUP);

/** The group of flat blocks chunk `c` is drawn in, numbered row by row as chunks are. */
export function flatGroupOf(c: number): number {
  const ci = c % CHUNKS_PER_SIDE;
  const cj = (c - ci) / CHUNKS_PER_SIDE;
  return Math.floor(cj / FLAT_GROUP) * FLAT_GROUPS_PER_SIDE + Math.floor(ci / FLAT_GROUP);
}

/** Chunk `c`'s slot in its group, 0 to `FLAT_SLOTS - 1`, row by row. */
export function flatSlotOf(c: number): number {
  const ci = c % CHUNKS_PER_SIDE;
  const cj = (c - ci) / CHUNKS_PER_SIDE;
  return (cj % FLAT_GROUP) * FLAT_GROUP + (ci % FLAT_GROUP);
}

/**
 * The slot attribute of a group's merged blocks: for each run of items in
 * `runs`, in order, `count` items of four vertices each, all in `slot`.
 */
export function flatSlots(runs: readonly { slot: number; count: number }[]): Float32Array {
  let n = 0;
  for (const r of runs) n += r.count * 4;
  const out = new Float32Array(n);
  let at = 0;
  for (const r of runs) {
    out.fill(r.slot, at, at + r.count * 4);
    at += r.count * 4;
  }
  return out;
}

/** Metres from (x, z) to the nearest point of chunk `c`'s square. */
export function chunkDistance(c: number, x: number, z: number): number {
  const ci = c % CHUNKS_PER_SIDE;
  const cj = (c - ci) / CHUNKS_PER_SIDE;
  const dx = Math.max(ci * CHUNK_SIZE - x, 0, x - (ci + 1) * CHUNK_SIZE);
  const dz = Math.max(cj * CHUNK_SIZE - z, 0, z - (cj + 1) * CHUNK_SIZE);
  return Math.hypot(dx, dz);
}

/**
 * Whether chunk `c` is near the camera at (x, z): within `radius` metres,
 * or within `radius + hysteresis` if it was near already, so a chunk on the
 * line does not flick between forms as the camera moves along it.
 */
export function isNear(c: number, x: number, z: number, wasNear: boolean, radius: number, hysteresis: number): boolean {
  return chunkDistance(c, x, z) <= radius + (wasNear ? hysteresis : 0);
}

/**
 * A chunk's forms over time. `shown` is drawn whole; `next`, while it is
 * set, fades in over it as `t` goes from 0 to 1, and then takes its place.
 */
export interface ChunkFade {
  shown: BuildingForm | null;
  next: BuildingForm | null;
  t: number;
}

/** What one step of a chunk's fade did: the form it let go of, if any. */
export interface FadeStep {
  released: BuildingForm | null;
}

/**
 * Moves a chunk's fade on by `seconds` towards `want`. `ready(form)` says
 * whether a form can be drawn now: a form not ready yet is not faded in,
 * and the chunk keeps what it shows until it is. A chunk showing nothing
 * takes the form it wants at once, with no fade, as after a snapshot.
 * A fade turned back half way runs back the way it came.
 */
export function stepFade(f: ChunkFade, want: BuildingForm, ready: (form: BuildingForm) => boolean, seconds: number, fadeSeconds: number): FadeStep {
  const rate = fadeSeconds > 0 ? seconds / fadeSeconds : Infinity;
  if (f.shown === null) {
    if (ready(want)) f.shown = want;
    return { released: null };
  }
  if (f.next === null) {
    if (want !== f.shown && ready(want)) {
      f.next = want;
      f.t = 0;
    } else return { released: null };
  }
  if (want === f.shown) {
    // Turned back: the fade runs out the way it came, and the form that was coming in is let go.
    f.t -= rate;
    if (f.t > 0) return { released: null };
    const gone = f.next;
    f.next = null;
    f.t = 0;
    return { released: gone };
  }
  f.t += rate;
  if (f.t < 1) return { released: null };
  const gone = f.shown;
  f.shown = f.next;
  f.next = null;
  f.t = 0;
  // A chunk that now wants a third form starts towards it on its next step.
  return { released: gone };
}

/**
 * The number a form's material reads to fade it, for a chunk in state `f`:
 * 1 for a form drawn whole, `t` in [0, 1) for one fading in, which keeps
 * the pixels whose dither value is under it, and 2 + `t` for one fading
 * out, which keeps the rest. 0 when the form is not drawn.
 */
export function fadeOf(f: ChunkFade, form: BuildingForm): number {
  if (f.next === null) return f.shown === form ? 1 : 0;
  if (f.next === form) return f.t;
  if (f.shown === form) return 2 + f.t;
  return 0;
}

/** Whether a chunk in state `f` draws `form` at all. */
export function draws(f: ChunkFade, form: BuildingForm): boolean {
  return f.shown === form || f.next === form;
}

/** An axis-aligned box in a model's own frame, metres. */
export interface Extent {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/**
 * The box round a model's positions, leaving out the vertices of surface
 * `skip`: the theme's paving, so a flat block is the building and not its car park.
 * A model with nothing else gets the box round everything.
 */
export function modelExtent(positions: ArrayLike<number>, surfaces: ArrayLike<number>, skip: readonly number[]): Extent {
  const e: Extent = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  const take = (all: boolean) => {
    for (let v = 0; v < surfaces.length; v++) {
      if (!all && skip.includes(surfaces[v] ?? -1)) continue;
      const x = positions[v * 3] ?? 0;
      const y = positions[v * 3 + 1] ?? 0;
      const z = positions[v * 3 + 2] ?? 0;
      e.minX = Math.min(e.minX, x);
      e.maxX = Math.max(e.maxX, x);
      e.minY = Math.min(e.minY, y);
      e.maxY = Math.max(e.maxY, y);
      e.minZ = Math.min(e.minZ, z);
      e.maxZ = Math.max(e.maxZ, z);
    }
  };
  take(false);
  if (e.minX > e.maxX) take(true);
  if (e.minX > e.maxX) return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  return e;
}

/**
 * One wall of a mass as the box form draws it: the surface and window
 * pattern of the model's wall it stands for, carried over to the whole side
 * of the box by the lines the model's own facade follows, so its windows
 * keep their size and rhythm. Along the face the facade's start is `t0` at
 * `h0` and moves by `dt` a metre, `h` being z on a side facing ±x and x on
 * one facing ±z; up the face it is `f0` floors at `y0` and moves by `df` a
 * metre. `span` is the face's length in windows, as `ModelArrays.facades`
 * holds it.
 */
export interface MassSide {
  surface: number;
  /** Its `FACADE` kind, without `BALCONY_FACE`. */
  kind: number;
  /** How many times its face carried `BALCONY_FACE` (theme/model.ts, `balconyOf`): balconies the facade shader paints (#764). */
  balcony: number;
  span: number;
  h0: number;
  t0: number;
  dt: number;
  y0: number;
  f0: number;
  df: number;
}

/**
 * A box of the box form (PRD, "Building levels of detail"): one storey of a
 * building's shape, such as a podium, the tower on it or one of its
 * set-backs, in its model's frame. `sides` are its walls facing +x, -x, +z
 * and -z, in `BOX_FACES` order.
 */
export interface Mass extends Extent {
  sides: readonly MassSide[];
}

/** A plain wall: no window pattern. */
const PLAIN_SIDE: MassSide = { surface: SURFACE.wall, kind: 0, balcony: 0, span: 0, h0: 0, t0: 0, dt: 0, y0: 0, f0: 0, df: 0 };

/** The box round a whole extent, with plain walls: the box form before masses, and the fallback for a model with no parts. */
export function plainMass(e: Extent): Mass {
  return { ...e, sides: [PLAIN_SIDE, PLAIN_SIDE, PLAIN_SIDE, PLAIN_SIDE] };
}

/** How `massesOf` cuts a model into boxes, in metres and shares of a footprint. */
export interface MassLimits {
  /** The most boxes a building keeps standing on its others, its top storeys; every box on the ground stays. */
  most: number;
  /** How far a part can stick out past what it stands on and still count as on it: an eave, a cornice. */
  reach: number;
  /** A part covering at least this share of the footprint it stands on carries that box up; a smaller one starts a box of its own. */
  similar: number;
  /** A box standing less than this above the ground, or narrower than `thin`, is left out: a stoop, a porch roof, a spire. */
  low: number;
  thin: number;
}

/** The outward directions of a mass's four walls, x and z, in `BOX_FACES` order. */
const SIDE_NORMALS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * A model as a few boxes, one for each storey of its shape (issue #507): a
 * tower on a podium is the podium's box and the tower's, a set-back tower
 * one box a tier, and a house one box from its foundations to its ridge.
 * Built from `m`'s parts (theme/model.ts), lowest first, leaving out
 * vertices of the surfaces in `skip`: a part that stands on a box and
 * covers about its footprint (`limits.similar`, give or take
 * `limits.reach`) carries that box up; one inside a box's height adds
 * nothing; anything else starts a box of its own. Boxes too low or thin to
 * see that far out go (`limits.low`, `limits.thin`), and past `limits.most` storeys on
 * others a building loses its smallest top ones, never a box on the ground. Each box's
 * walls take the window pattern of the largest patterned wall of its parts
 * facing the same way, an upper floors' before a shop front's, or failing
 * one the largest wall.
 *
 * One box round the whole model made a tower on a podium a slab the
 * podium's width at the tower's height, and drew a glass tower grey.
 */
export function massesOf(m: ModelArrays, skip: readonly number[], limits: MassLimits): Mass[] {
  const total = m.surfaces.length;
  const starts = m.parts && m.parts.length > 0 ? m.parts : Uint32Array.of(0);
  interface Part extends Extent {
    from: number;
    to: number;
  }
  const parts: Part[] = [];
  for (let p = 0; p < starts.length; p++) {
    const from = starts[p] ?? 0;
    const to = p + 1 < starts.length ? (starts[p + 1] ?? total) : total;
    const e: Part = { from, to, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (let v = from; v < to; v++) {
      if (skip.includes(m.surfaces[v] ?? -1)) continue;
      const x = m.positions[v * 3] ?? 0;
      const y = m.positions[v * 3 + 1] ?? 0;
      const z = m.positions[v * 3 + 2] ?? 0;
      e.minX = Math.min(e.minX, x);
      e.maxX = Math.max(e.maxX, x);
      e.minY = Math.min(e.minY, y);
      e.maxY = Math.max(e.maxY, y);
      e.minZ = Math.min(e.minZ, z);
      e.maxZ = Math.max(e.maxZ, z);
    }
    if (e.minX <= e.maxX) parts.push(e);
  }
  if (parts.length === 0) return [plainMass(modelExtent(m.positions, m.surfaces, skip))];
  // Lowest first, and in the model's order where two start level.
  parts.sort((a, b) => a.minY - b.minY || a.from - b.from);
  const area = (e: Extent) => Math.max(0, e.maxX - e.minX) * Math.max(0, e.maxZ - e.minZ);
  const r = limits.reach;
  const within = (inner: Extent, outer: Extent) => inner.minX >= outer.minX - r && inner.maxX <= outer.maxX + r && inner.minZ >= outer.minZ - r && inner.maxZ <= outer.maxZ + r;
  /** A box, the parts it stands for, and the box it stands on, or null for one on the ground. */
  interface Box {
    extent: Extent;
    parts: Part[];
    on: Box | null;
  }
  const boxes: Box[] = [];
  for (const part of parts) {
    // The latest box it stands on or in: the highest storey under it.
    let host: Box | null = null;
    for (let k = boxes.length - 1; k >= 0; k--) {
      const b = boxes[k] as Box;
      if (within(part, b.extent) && part.minY <= b.extent.maxY + r && part.maxY > b.extent.minY) {
        host = b;
        break;
      }
    }
    if (host && part.maxY <= host.extent.maxY + r) {
      // A cap or a parapet: the box's top is its top.
      host.extent.maxY = Math.max(host.extent.maxY, part.maxY);
      host.parts.push(part);
    } else if (host && area(part) >= limits.similar * area(host.extent)) {
      host.extent.maxY = Math.max(host.extent.maxY, part.maxY);
      host.parts.push(part);
    } else {
      boxes.push({ extent: { minX: part.minX, maxX: part.maxX, minY: part.minY, maxY: part.maxY, minZ: part.minZ, maxZ: part.maxZ }, parts: [part], on: host });
    }
  }
  // Too low or too thin to see past the simple form's reach: a stoop, a porch roof, a spire. A building on a low one, such as a
  // split slab on its foundations, reaches down to the low one's bottom, so it does not float over a slope.
  const seen = (e: Extent) => e.maxY - Math.max(e.minY, 0) >= limits.low && Math.min(e.maxX - e.minX, e.maxZ - e.minZ) >= limits.thin;
  for (const low of boxes) {
    if (seen(low.extent) || low.extent.maxY - Math.max(low.extent.minY, 0) >= limits.low) continue;
    for (const b of boxes) if (b !== low && Math.abs(b.extent.minY - low.extent.maxY) <= r && within(b.extent, low.extent)) b.extent.minY = Math.min(b.extent.minY, low.extent.minY);
  }
  const shown = boxes.filter((b) => seen(b.extent));
  if (shown.length === 0) return [plainMass(modelExtent(m.positions, m.surfaces, skip))];
  // A box whose footing went with the low or thin ones stands on the ground now.
  for (const b of shown) if (b.on && !shown.includes(b.on)) b.on = null;
  // Over `limits.most` storeys standing on others, the smallest top ones go, one at a time: a box nothing stands on. Boxes on
  // the ground all stay, so a row keeps every unit, a plant every tank and City Hall its tower, and no box is left with nothing under it.
  const volume = (e: Extent) => area(e) * (e.maxY - e.minY);
  const kept = [...shown];
  while (kept.filter((b) => b.on).length > limits.most) {
    let drop = -1;
    for (let k = 0; k < kept.length; k++) {
      const b = kept[k] as Box;
      if (!b.on || kept.some((o) => o.on === b)) continue;
      if (drop < 0 || volume(b.extent) < volume((kept[drop] as Box).extent)) drop = k;
    }
    if (drop < 0) break;
    kept.splice(drop, 1);
  }
  return kept.map(({ extent, parts: mine }) => ({ ...extent, sides: SIDE_NORMALS.map(([nx, nz]) => sideOf(m, mine, skip, nx, nz)) }));
}

/**
 * A mass's wall facing (nx, 0, nz), from the largest patterned wall of
 * `parts` facing that way, an upper floors' pattern before a ground
 * floor's, or failing one the largest wall. Only faces square to that way count, so the faces
 * of a prism a little off it do not mix into one pattern.
 */
function sideOf(m: ModelArrays, parts: readonly { from: number; to: number }[], skip: readonly number[], nx: number, nz: number): MassSide {
  let best: MassSide | null = null;
  let bestScore = -1;
  for (const { from, to } of parts) {
    let hMin = Infinity;
    let hMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    let atH0 = -1;
    let atH1 = -1;
    let atY0 = -1;
    let atY1 = -1;
    for (let v = from; v < to; v++) {
      if (skip.includes(m.surfaces[v] ?? -1)) continue;
      if ((m.normals[v * 3] ?? 0) * nx + (m.normals[v * 3 + 2] ?? 0) * nz < 0.999) continue;
      const h = m.positions[v * 3 + (nx !== 0 ? 2 : 0)] ?? 0;
      const y = m.positions[v * 3 + 1] ?? 0;
      if (h < hMin) [hMin, atH0] = [h, v];
      if (h > hMax) [hMax, atH1] = [h, v];
      if (y < yMin) [yMin, atY0] = [y, v];
      if (y > yMax) [yMax, atY1] = [y, v];
    }
    if (atH0 < 0) continue;
    const stored = m.facades[atH0 * 4 + 3] ?? 0;
    const kind = facadeKind(stored);
    // A patterned wall beats any plain one, and an upper floors' pattern beats a ground floor's, so a shop front or loading doors
    // under upper floors give way to them; then the larger wins. The box's floors count from that wall's first, and the shader
    // draws no panes below it, so a short crown band at the top would leave the building under it bare.
    const ground = kind === FACADE.storefront || kind === FACADE.doors;
    const score = (kind > 0 ? 2e9 : 0) + (kind > 0 && !ground ? 1e9 : 0) + (hMax - hMin) * (yMax - yMin);
    if (score <= bestScore) continue;
    bestScore = score;
    const t = (v: number) => m.facades[v * 4] ?? 0;
    const f = (v: number) => m.facades[v * 4 + 1] ?? 0;
    best = {
      surface: m.surfaces[atH0] ?? SURFACE.wall,
      kind,
      balcony: balconyOf(stored),
      span: m.facades[atH0 * 4 + 2] ?? 0,
      h0: hMin,
      t0: t(atH0),
      dt: hMax > hMin ? (t(atH1) - t(atH0)) / (hMax - hMin) : 0,
      y0: yMin,
      f0: f(atY0),
      df: yMax > yMin ? (f(atY1) - f(atY0)) / (yMax - yMin) : 0,
    };
  }
  return best ?? PLAIN_SIDE;
}

/**
 * Where one building of a merged chunk stands: its model and the model's
 * extent, and the place that takes the model's frame to the world. The model is stretched
 * by `sx` along the road and `sz` back from it, turned by `angle` about +y
 * as three.js turns, and set down at (x, y, z).
 */
export interface MergedItem {
  /** The geometry the simple form draws: the model, simplified. */
  model: ModelArrays;
  extent: Extent;
  /** The boxes the box form draws (`massesOf`). One plain box round `extent` when left out. */
  masses?: readonly Mass[];
  x: number;
  y: number;
  z: number;
  angle: number;
  sx: number;
  sz: number;
  /** Colours as sRGB hex: the building's tints for the simple form, `flat` for a flat block. */
  wall: number;
  roof: number;
  trim: number;
  /** Its look (building-tint.ts, `lookFor`), for the simple form's windows. */
  look?: number;
  flat: number;
  /** The tick the sim built it on, and its model's height in metres above the ground, for a building under construction (construction.ts). */
  built?: number;
  height?: number;
  /** Whether anyone uses it (issue M3-17): `IN_USE`, `VACANT` or `ABANDONED`. In use when left out. */
  use?: number;
  /** Its flat roofs' finish (roofs.ts, `roofCode`): 0, or left out, keeps the roof tint. */
  roofCode?: number;
  /** Its materials, packed (building-tint.ts, `packMaterials`, M5.5-12): 0, siding and shingles, when left out. */
  materials?: number;
  /** What its model shows from afar (`farLookOf`), for its block in the city band: a plain wall and roof when left out. */
  far?: FarLook;
}

/**
 * Slots a vertex of the simple form and boxes carries its material in (M5.5-14): 0 for none, and 1 to 10 for the
 * theme's material codes 10 to 19 (theme/model.ts, `MATERIAL_CODES`). The fourth byte of its normal holds the slot
 * plus `MATERIAL_SLOTS` times its building's packed materials, which the shader takes apart, so the far forms draw the
 * same materials as the full models. Below 127 for every pack (building-tint.ts, `MATERIAL_PACKS`).
 */
export const MATERIAL_SLOTS = 11;

/** The slot (`MATERIAL_SLOTS`) of a stored surface: its material code less 9, or 0 for a surface that is no material. */
export function materialSlot(surface: number): number {
  return surface >= 10 && surface < 10 + MATERIAL_SLOTS - 1 ? surface - 9 : 0;
}

/** The fourth byte of a far vertex's normal: its surface's slot and its building's materials. */
function materialByte(surface: number, materials: number): number {
  return materialSlot(surface) + MATERIAL_SLOTS * materials;
}

/**
 * What a model shows from afar (M5.5-14): for its walls and for its roofs, anything facing up counted as roof, the area they face up (`up`) and the
 * area they face along x and along z (`x`, `z`), each projected, in its own frame before any stretch, and the
 * surface and facade kind the most of its walls take and the surface the most of its roofs take. A city band block
 * takes its colour from them, so a building keeps its colour as the camera pulls back.
 */
export interface FarLook {
  wall: { up: number; x: number; z: number };
  roof: { up: number; x: number; z: number };
  /** Of the roofs' area facing up, how much is flat: faces within about 25 degrees of level. */
  flatUp: number;
  wallSurface: number;
  wallKind: number;
  roofSurface: number;
}

/** A model's `FarLook`, from its simplified copy (theme/model.ts, `simplify`), which has no lot ground. */
export function farLookOf(m: ModelArrays, extent = modelExtent(m.positions, m.surfaces, [])): FarLook {
  const wall = { up: 0, x: 0, z: 0 };
  const roof = { up: 0, x: 0, z: 0 };
  let flatUp = 0;
  const walls = new Map<string, number>();
  const roofs = new Map<number, number>();
  const p = m.positions;
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const a = m.indices[t] ?? 0;
    const b = m.indices[t + 1] ?? 0;
    const c = m.indices[t + 2] ?? 0;
    const ux = (p[b * 3] ?? 0) - (p[a * 3] ?? 0);
    const uy = (p[b * 3 + 1] ?? 0) - (p[a * 3 + 1] ?? 0);
    const uz = (p[b * 3 + 2] ?? 0) - (p[a * 3 + 2] ?? 0);
    const vx = (p[c * 3] ?? 0) - (p[a * 3] ?? 0);
    const vy = (p[c * 3 + 1] ?? 0) - (p[a * 3 + 1] ?? 0);
    const vz = (p[c * 3 + 2] ?? 0) - (p[a * 3 + 2] ?? 0);
    // Half the cross product: the triangle's area along each axis, signed by the way it faces.
    const nx = (uy * vz - uz * vy) / 2;
    const ny = (uz * vx - ux * vz) / 2;
    const nz = (ux * vy - uy * vx) / 2;
    // Not the foundations under the ground, nor the plinth's top round the building's foot: neither shows from afar.
    const top = Math.max(p[a * 3 + 1] ?? 0, p[b * 3 + 1] ?? 0, p[c * 3 + 1] ?? 0);
    const low = Math.min(p[a * 3 + 1] ?? 0, p[b * 3 + 1] ?? 0, p[c * 3 + 1] ?? 0);
    const mid = ((p[a * 3 + 1] ?? 0) + (p[b * 3 + 1] ?? 0) + (p[c * 3 + 1] ?? 0)) / 3;
    if (top <= 0.05 || (ny > 0 && mid < 1.5)) continue;
    // A face reaching down into the foundations counts for its share above the ground, about.
    const above = top > low ? (top - Math.max(low, 0)) / (top - low) : 1;
    const surface = Math.round(m.surfaces[a] ?? SURFACE.wall);
    // A roof by its surface, or anything facing up, as a tank's top: from up there it is roof.
    const isRoof = baseSurface(surface) === SURFACE.roof || ny > 0.9 * Math.hypot(nx, ny, nz);
    const into = isRoof ? roof : wall;
    into.up += Math.max(ny, 0);
    into.x += Math.abs(nx) * above;
    into.z += Math.abs(nz) * above;
    // The roof a box's top and a block take is the one the most of the model's area facing up is.
    if (isRoof) {
      roofs.set(surface, (roofs.get(surface) ?? 0) + Math.max(ny, 0));
      if (ny > 0.9 * Math.hypot(nx, ny, nz)) flatUp += ny;
    } else {
      const key = `${surface} ${facadeKind(m.facades[a * 4 + 3] ?? 0)}`;
      walls.set(key, (walls.get(key) ?? 0) + (Math.abs(nx) + Math.abs(nz)) * above);
    }
  }
  // A tower hides part of its podium's roof, and a crown hides part of the tower's.
  // Their combined area seen from above cannot exceed the building's footprint.
  // Keep the flat fraction used to choose the finish independent of this bound.
  const footprint = (extent.maxX - extent.minX) * (extent.maxZ - extent.minZ);
  if (roof.up > footprint) {
    flatUp *= footprint / roof.up;
    roof.up = footprint;
  }
  const most = <K>(map: Map<K, number>, none: K): K => {
    let best = none;
    let area = -1;
    for (const [k, v] of map) if (v > area) [best, area] = [k, v];
    return best;
  };
  const [wallSurface, wallKind] = most(walls, `${SURFACE.wall} 0`).split(" ").map(Number) as [number, number];
  return { wall, roof, flatUp, wallSurface, wallKind, roofSurface: most(roofs, SURFACE.roof as number) };
}

/**
 * The flat roof finish a box's top or a block takes (roofs.ts, `roofCode`): the item's, where its model's roof is the
 * plain roof surface and most of it facing up is flat, as the simple form and the full models only finish a flat
 * plain roof; and 0 for a pitched roof or one of a material, such as a factory's metal, which they draw in their own
 * roofing (M5.5-14). A box's top, flat whatever its model's roof, took a pitched roof's building's finish before.
 */
function flatRoofCode(item: MergedItem): number {
  const far = item.far;
  if (!far) return item.roofCode ?? 0;
  return far.roofSurface === SURFACE.roof && far.flatUp * 2 > far.roof.up ? (item.roofCode ?? 0) : 0;
}

/** A far look with no model to draw it from: a plain wall and a flat roof. */
const PLAIN_FAR: FarLook = { wall: { up: 0, x: 1, z: 1 }, roof: { up: 1, x: 0, z: 0 }, flatUp: 1, wallSurface: SURFACE.wall, wallKind: 0, roofSurface: SURFACE.roof };

/**
 * How much of a building's colour on screen from the city band is its roofs', 0 to 1, from its far look stretched
 * as its lot stretches it: each area as a camera `BUILDINGS.blockPitch` above the horizon sees it, from any side, a
 * face up at the sine of the pitch and a wall at the cosine over pi, the share of the turns of the camera that face it.
 */
export function roofShare(far: FarLook, sx: number, sz: number): number {
  const up = Math.sin(BUILDINGS.blockPitch);
  const side = Math.cos(BUILDINGS.blockPitch) / Math.PI;
  const seen = (a: { up: number; x: number; z: number }) => a.up * sx * sz * up + (a.x * sz + a.z * sx) * side;
  const roof = seen(far.roof);
  const all = roof + seen(far.wall);
  return all > 0 ? roof / all : 1;
}

/**
 * How far up a normal points, of 127, for a face to count as a flat roof in the far forms, as `facesUp` (roofs.ts)
 * counts one in the full form. A flat roof's facade number carries its roof code there: it has no facade pattern.
 */
const FLAT_UP = 0.9 * 127;

/**
 * How a building is used, as its forms carry it (issue M3-17): in use,
 * vacant or abandoned. The shaders dull a vacant building and darken and
 * board up an abandoned one.
 */
export const IN_USE = 0;
export const VACANT = 1;
export const ABANDONED = 2;

/** `IN_USE`, `VACANT` or `ABANDONED` for a building as the mirror has it. */
export function useOf(b: { vacant: boolean; abandoned: boolean }): number {
  return b.abandoned ? ABANDONED : b.vacant ? VACANT : IN_USE;
}

/**
 * The simple form and boxes carry a building's use in the second number of
 * each vertex's facade, its height in floors, as `USE_STRIDE` floors per
 * step of use: no building is near that tall, so the floors and the use
 * come apart again in the shader, and the window pattern, which reads the
 * floors' fractions, is not moved. No new attribute, so a merged chunk
 * costs no more memory, and a building's use is rewritten in place
 * (`setMergedUse`) without building its chunk again. The flat form carries
 * it in the alpha byte of its colour, which nothing else reads.
 */
export const USE_STRIDE = 1024;

/**
 * Steps of `USE_STRIDE` added to the floors of a face with balconies, once for each time its kind carried
 * `BALCONY_FACE` (theme/model.ts, `balconyOf`, #764): more than any use, so the shader tells the two apart. The alpha
 * byte that carries the kind has no room for it.
 */
export const BALCONY_USE = 4;

/** The floors the simple form and boxes carry for a face `up` floors high, of a building in `use`, with its balconies (`balconyOf`). */
export function joinFacadeUse(up: number, use: number, balcony: number): number {
  return up + USE_STRIDE * (use + balcony * BALCONY_USE);
}

/** A facade's floors with any use taken out, the use, and its balconies (`balconyOf`), from the number the simple form and boxes carry. */
export function splitFacadeUse(up: number): { up: number; use: number; balcony: number } {
  const steps = Math.floor((up + USE_STRIDE / 2) / USE_STRIDE);
  const balcony = Math.floor(steps / BALCONY_USE);
  return { up: up - steps * USE_STRIDE, use: steps - balcony * BALCONY_USE, balcony };
}

/** The colours no building tints, as sRGB hex: the glass and the lot ground's (theme/theme.ts, `fixed`). */
export interface FixedColours {
  glass: number;
  paving: number;
  hedge: number;
  lawn: number;
  asphalt: number;
  concrete: number;
  fence: number;
  /** A tank's painted steel (M5.5-12); its wall colour where left out. */
  tank?: number;
}

/**
 * An item's colour for each `SURFACE` and material code, by its number: its own
 * tints, the fixed colours, then the materials' surfaces (theme/model.ts,
 * `MATERIAL_CODES`, M5.5-12) in their wall's and roof's colours and a tank's
 * steel, then the shopfronts' in the wall's, and steps and docks in concrete.
 */
function surfaceColours(item: MergedItem, fixed: FixedColours): [number, number, number, number][] {
  const w = item.wall;
  const r = item.roof;
  return [w, r, item.trim, fixed.glass, fixed.paving, fixed.hedge, fixed.lawn, fixed.asphalt, fixed.concrete, fixed.fence, w, r, w, r, fixed.tank ?? w, w, w, fixed.concrete].map(rgbaOf);
}

/**
 * Kinds of `FACADE` the alpha byte of a merged colour leaves room for: the
 * byte is the kind plus `KINDS` times the building's look.
 */
export const KINDS = 8;

/**
 * A merged chunk's arrays. Colours are sRGB bytes, which the shader takes
 * to linear light; for the simple form the alpha byte is the vertex's
 * `FACADE` and its building's look, packed as `KINDS` says, and `facades`
 * holds where it is on its facade, in window bays from the start of its
 * face on the stretched lot and in floors up, as the full models' shader
 * works them out (theme/model.ts, `baysOn`). Normals are signed bytes, x, y, z and
 * the material byte (`MATERIAL_SLOTS`). The flat form has neither, its colour is its zone's, for the zoning overlay,
 * and its alpha is the building's use (`IN_USE`, `VACANT`, `ABANDONED`). The simple form and boxes carry the use
 * in their facades (`USE_STRIDE`). The flat form's `blocks` are its own look (`mergeFlats`).
 */
export interface MergedArrays {
  positions: Float32Array;
  normals: Int8Array | null;
  colours: Uint8Array;
  facades: Float32Array | null;
  indices: Uint16Array | Uint32Array;
  /**
   * The flat form's look, twelve bytes a vertex (M5.5-14): its wall's colour as sRGB bytes and its facade kind plus
   * `KINDS` times its material slot; its roof's colour and its material slot plus `MATERIAL_SLOTS` times its flat
   * roof's finish (roofs.ts, `roofCode`); and its roof share (`roofShare`) of 255, its look and its materials.
   */
  blocks?: Uint8Array | null;
  /** The centre and radius of a sphere round every vertex, for culling. */
  centre: [number, number, number];
  radius: number;
}

/** A point of an item's extent, in the world. */
function place(item: MergedItem, lx: number, ly: number, lz: number, out: number[], at: number): void {
  const c = Math.cos(item.angle);
  const s = Math.sin(item.angle);
  const x = lx * item.sx;
  const z = lz * item.sz;
  // three.js's turn about +y: x' = x cos + z sin, z' = -x sin + z cos.
  out[at] = item.x + x * c + z * s;
  out[at + 1] = item.y + ly;
  out[at + 2] = item.z - x * s + z * c;
}

function rgbaOf(hex: number): [number, number, number, number] {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff, 255];
}

function bounds(positions: Float32Array): { centre: [number, number, number]; radius: number } {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let k = 0; k < positions.length; k += 3) {
    const x = positions[k] ?? 0;
    const y = positions[k + 1] ?? 0;
    const z = positions[k + 2] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  if (minX > maxX) return { centre: [0, 0, 0], radius: 0 };
  const centre: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  return { centre, radius: Math.hypot(maxX - centre[0], maxY - centre[1], maxZ - centre[2]) };
}

/**
 * One chunk's buildings as their simplified models, merged: each model
 * stretched, turned and set down as its building is, every vertex in the
 * colour of its surface, from the building's tints or `fixed`.
 */
export function mergeModels(items: readonly MergedItem[], fixed: FixedColours): MergedArrays {
  let vertices = 0;
  let count = 0;
  for (const item of items) {
    vertices += item.model.surfaces.length;
    count += item.model.indices.length;
  }
  const positions = new Float32Array(vertices * 3);
  const normals = new Int8Array(vertices * 4);
  const colours = new Uint8Array(vertices * 4);
  const facades = new Float32Array(vertices * 2);
  const indices = vertices > 0xffff ? new Uint32Array(count) : new Uint16Array(count);
  const at = [0, 0, 0];
  let v = 0;
  let i = 0;
  for (const item of items) {
    const m = item.model;
    const c = Math.cos(item.angle);
    const s = Math.sin(item.angle);
    const bySurface = surfaceColours(item, fixed);
    const n = m.surfaces.length;
    for (let k = 0; k < n; k++) {
      place(item, m.positions[k * 3] ?? 0, m.positions[k * 3 + 1] ?? 0, m.positions[k * 3 + 2] ?? 0, at, 0);
      positions[(v + k) * 3] = at[0] ?? 0;
      positions[(v + k) * 3 + 1] = at[1] ?? 0;
      positions[(v + k) * 3 + 2] = at[2] ?? 0;
      // A stretch turns a normal by the inverse: divide by the scale, then turn as the positions turn.
      const lx = (m.normals[k * 3] ?? 0) / item.sx;
      const ly = m.normals[k * 3 + 1] ?? 0;
      const lz = (m.normals[k * 3 + 2] ?? 0) / item.sz;
      const len = Math.hypot(lx, ly, lz) || 1;
      normals[(v + k) * 4] = Math.round(((lx * c + lz * s) / len) * 127);
      normals[(v + k) * 4 + 1] = Math.round((ly / len) * 127);
      normals[(v + k) * 4 + 2] = Math.round(((-lx * s + lz * c) / len) * 127);
      const surface = Math.round(m.surfaces[k] ?? SURFACE.wall);
      normals[(v + k) * 4 + 3] = materialByte(surface, item.materials ?? 0);
      const colour = bySurface[surface] ?? bySurface[SURFACE.wall] ?? [0, 0, 0, 0];
      colours[(v + k) * 4] = colour[0];
      colours[(v + k) * 4 + 1] = colour[1];
      colours[(v + k) * 4 + 2] = colour[2];
      const stored = m.facades[k * 4 + 3] ?? 0;
      const kind = facadeKind(stored);
      colours[(v + k) * 4 + 3] = kind + KINDS * (item.look ?? 0);
      const flatRoof = (item.roofCode ?? 0) > 0 && surface === SURFACE.roof && kind === 0 && (normals[(v + k) * 4 + 1] ?? 0) > FLAT_UP;
      facades[(v + k) * 2] = flatRoof ? (item.roofCode ?? 0) : (m.facades[k * 4] ?? 0) * baysOn(m, k, item.sx, item.sz);
      facades[(v + k) * 2 + 1] = joinFacadeUse(m.facades[k * 4 + 1] ?? 0, item.use ?? IN_USE, balconyOf(stored));
    }
    for (let k = 0; k < m.indices.length; k++) indices[i + k] = v + (m.indices[k] ?? 0);
    v += n;
    i += m.indices.length;
  }
  return { positions, normals, colours, facades, indices, ...bounds(positions) };
}

/** Corners of a box face, as bits of the corner index: x is bit 0, y bit 1, z bit 2. */
const BOX_FACES: readonly { corners: readonly [number, number, number, number]; roof: boolean }[] = [
  { corners: [1, 3, 7, 5], roof: false },
  { corners: [0, 4, 6, 2], roof: false },
  { corners: [4, 5, 7, 6], roof: false },
  { corners: [0, 2, 3, 1], roof: false },
  { corners: [2, 6, 7, 3], roof: true },
];

/**
 * One chunk's buildings as boxes, merged: each building's masses
 * (`massesOf`), or the box round its model without its paving when it has
 * none, four walls and a roof each, no floor, flat shaded. A wall takes the
 * colour of its mass's surface on that side and its window pattern, carried
 * on from the model's wall, so the shader draws its windows as on the
 * simple form; the roof takes the building's roof colour. In the simple
 * form's vertex format, so one material draws both.
 */
export function mergeBoxes(items: readonly MergedItem[], fixed: FixedColours): MergedArrays {
  const faces = BOX_FACES.length;
  let boxes = 0;
  for (const item of items) boxes += massesFor(item).length;
  const vertices = boxes * faces * 4;
  const positions = new Float32Array(vertices * 3);
  const normals = new Int8Array(vertices * 4);
  const colours = new Uint8Array(vertices * 4);
  const facades = new Float32Array(vertices * 2);
  const indices = vertices > 0xffff ? new Uint32Array(boxes * faces * 6) : new Uint16Array(boxes * faces * 6);
  const corner = new Array<number>(24).fill(0);
  const mid = [0, 0, 0];
  let v = 0;
  let i = 0;
  for (const item of items) {
    const bySurface = surfaceColours(item, fixed);
    // The roof in its model's roof surface's colour and material: a tank's top is its steel.
    const roofSurface = item.far?.roofSurface ?? SURFACE.roof;
    const roof = bySurface[roofSurface] ?? rgbaOf(item.roof);
    const used = USE_STRIDE * (item.use ?? IN_USE);
    for (const e of massesFor(item)) {
      const local = (k: number, axis: 0 | 1 | 2) => (axis === 0 ? (k & 1 ? e.maxX : e.minX) : axis === 1 ? (k & 2 ? e.maxY : e.minY) : k & 4 ? e.maxZ : e.minZ);
      for (let k = 0; k < 8; k++) place(item, local(k, 0), local(k, 1), local(k, 2), corner, k * 3);
      place(item, (e.minX + e.maxX) / 2, (e.minY + e.maxY) / 2, (e.minZ + e.maxZ) / 2, mid, 0);
      for (let f = 0; f < faces; f++) {
        const face = BOX_FACES[f] as (typeof BOX_FACES)[number];
        let q = [...face.corners];
        const p = (n: number, a: number) => corner[(q[n] ?? 0) * 3 + a] ?? 0;
        // The face's normal from its corners, turned to point away from the box's middle.
        let nx = (p(1, 1) - p(0, 1)) * (p(2, 2) - p(0, 2)) - (p(1, 2) - p(0, 2)) * (p(2, 1) - p(0, 1));
        let ny = (p(1, 2) - p(0, 2)) * (p(2, 0) - p(0, 0)) - (p(1, 0) - p(0, 0)) * (p(2, 2) - p(0, 2));
        let nz = (p(1, 0) - p(0, 0)) * (p(2, 1) - p(0, 1)) - (p(1, 1) - p(0, 1)) * (p(2, 0) - p(0, 0));
        const out = (p(0, 0) + p(2, 0)) / 2 - (mid[0] ?? 0);
        const up = (p(0, 1) + p(2, 1)) / 2 - (mid[1] ?? 0);
        const across = (p(0, 2) + p(2, 2)) / 2 - (mid[2] ?? 0);
        if (nx * out + ny * up + nz * across < 0) {
          q = [q[0] ?? 0, q[3] ?? 0, q[2] ?? 0, q[1] ?? 0];
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const len = Math.hypot(nx, ny, nz) || 1;
        const side = face.roof ? null : (e.sides[f] ?? null);
        const colour = side ? (bySurface[side.surface] ?? bySurface[SURFACE.wall] ?? roof) : roof;
        // Whole window bays along the side on the stretched lot, as `baysOn` works them out for the model's wall.
        const bays = side ? Math.floor(Math.abs(side.span) * (side.span >= 0 ? item.sx : item.sz) + 0.5) : 0;
        for (let n = 0; n < 4; n++) {
          const c = q[n] ?? 0;
          positions[(v + n) * 3] = p(n, 0);
          positions[(v + n) * 3 + 1] = p(n, 1);
          positions[(v + n) * 3 + 2] = p(n, 2);
          normals[(v + n) * 4] = Math.round((nx / len) * 127);
          normals[(v + n) * 4 + 1] = Math.round((ny / len) * 127);
          normals[(v + n) * 4 + 2] = Math.round((nz / len) * 127);
          normals[(v + n) * 4 + 3] = materialByte(side ? side.surface : roofSurface, item.materials ?? 0);
          colours[(v + n) * 4] = colour[0];
          colours[(v + n) * 4 + 1] = colour[1];
          colours[(v + n) * 4 + 2] = colour[2];
          if (side) {
            const h = local(c, f < 2 ? 2 : 0);
            colours[(v + n) * 4 + 3] = side.kind + KINDS * (item.look ?? 0);
            facades[(v + n) * 2] = (side.t0 + (h - side.h0) * side.dt) * bays;
            facades[(v + n) * 2 + 1] = side.f0 + (local(c, 1) - side.y0) * side.df + used + side.balcony * BALCONY_USE * USE_STRIDE;
          } else {
            // A roof has no facade pattern: a flat one carries its roof code instead.
            colours[(v + n) * 4 + 3] = 0;
            facades[(v + n) * 2] = (normals[(v + n) * 4 + 1] ?? 0) > FLAT_UP ? flatRoofCode(item) : 0;
            facades[(v + n) * 2 + 1] = used;
          }
        }
        indices.set([v, v + 1, v + 2, v, v + 2, v + 3], i);
        v += 4;
        i += 6;
      }
    }
  }
  return { positions, normals, colours, facades, indices, ...bounds(positions) };
}

/** The boxes the box form draws for `item`: its masses, or one plain box round its extent. */
function massesFor(item: MergedItem): readonly Mass[] {
  return item.masses && item.masses.length > 0 ? item.masses : [plainMass(item.extent)];
}

/**
 * Buildings as flat blocks, merged: each the footprint of its
 * box, at the highest ground under its lot, in its `flat` colour, with its
 * look from afar in `blocks` (M5.5-14): its walls' and roofs' colours from
 * its tints or `fixed`, their materials, and how much of it is roof. Wound to
 * face up.
 */
export function mergeFlats(items: readonly MergedItem[], fixed?: FixedColours): MergedArrays {
  const positions = new Float32Array(items.length * 4 * 3);
  const colours = new Uint8Array(items.length * 4 * 4);
  const blocks = new Uint8Array(items.length * 4 * 12);
  const indices = new Uint32Array(items.length * 6);
  const at = new Array<number>(12).fill(0);
  let v = 0;
  let i = 0;
  for (const item of items) {
    const e = item.extent;
    place(item, e.minX, 0, e.minZ, at, 0);
    place(item, e.minX, 0, e.maxZ, at, 3);
    place(item, e.maxX, 0, e.maxZ, at, 6);
    place(item, e.maxX, 0, e.minZ, at, 9);
    // Upward when (b - a) x (c - a) has a positive y.
    const cross = ((at[5] ?? 0) - (at[2] ?? 0)) * ((at[6] ?? 0) - (at[0] ?? 0)) - ((at[3] ?? 0) - (at[0] ?? 0)) * ((at[8] ?? 0) - (at[2] ?? 0));
    const order = cross >= 0 ? [0, 1, 2, 3] : [0, 3, 2, 1];
    const colour = rgbaOf(item.flat);
    colour[3] = item.use ?? IN_USE;
    const far = item.far ?? PLAIN_FAR;
    const bySurface = fixed ? surfaceColours(item, fixed) : [rgbaOf(item.wall), rgbaOf(item.roof)];
    const wall = bySurface[far.wallSurface] ?? rgbaOf(item.wall);
    const roof = bySurface[far.roofSurface] ?? rgbaOf(item.roof);
    // A roof facing up more than along counts as flat, and takes its finish.
    const flatRoof = flatRoofCode(item);
    const look = [
      wall[0],
      wall[1],
      wall[2],
      far.wallKind + KINDS * materialSlot(far.wallSurface),
      roof[0],
      roof[1],
      roof[2],
      materialSlot(far.roofSurface) + MATERIAL_SLOTS * flatRoof,
      Math.round(roofShare(far, item.sx, item.sz) * 255),
      item.look ?? 0,
      item.materials ?? 0,
      0,
    ];
    for (let n = 0; n < 4; n++) {
      const k = (order[n] ?? 0) * 3;
      positions.set([at[k] ?? 0, at[k + 1] ?? 0, at[k + 2] ?? 0], (v + n) * 3);
      colours.set(colour, (v + n) * 4);
      blocks.set(look, (v + n) * 12);
    }
    indices.set([v, v + 1, v + 2, v, v + 2, v + 3], i);
    v += 4;
    i += 6;
  }
  return { positions, normals: null, colours, facades: null, blocks, indices, ...bounds(positions) };
}

/**
 * Where each item's vertices start in a merged form's arrays, as `form`'s
 * merge function wrote them for `items`, and past the last one where they
 * end: `items.length + 1` numbers.
 */
export function vertexStarts(items: readonly MergedItem[], form: "simple" | "box" | "flat"): Int32Array {
  const out = new Int32Array(items.length + 1);
  for (let k = 0; k < items.length; k++) out[k + 1] = (out[k] ?? 0) + verticesOf(items[k] as MergedItem, form);
  return out;
}

/**
 * Writes `use` into vertices `start` to `end` of a merged form's arrays, as
 * the merge functions write it: into the facades of the simple form and
 * boxes, and the colours' alpha of the flat form. Returns the range of the
 * array it wrote, in numbers, for the upload.
 */
export function setMergedUse(form: "simple" | "box" | "flat", arrays: { facades: Float32Array | null; colours: Uint8Array }, start: number, end: number, use: number): { from: number; count: number } {
  if (form === "flat") {
    for (let v = start; v < end; v++) arrays.colours[v * 4 + 3] = use;
    return { from: start * 4, count: (end - start) * 4 };
  }
  const f = arrays.facades;
  if (!f) return { from: 0, count: 0 };
  for (let v = start; v < end; v++) {
    const was = splitFacadeUse(f[v * 2 + 1] ?? 0);
    f[v * 2 + 1] = joinFacadeUse(was.up, use, was.balcony);
  }
  return { from: start * 2, count: (end - start) * 2 };
}

/** Vertices one box of a building and its flat block have in their merged meshes. */
export const BOX_VERTICES = BOX_FACES.length * 4;
export const FLAT_VERTICES = 4;

/** Vertices a merged form gives each item, in the order the merge functions above write them. */
function verticesOf(item: MergedItem, form: "simple" | "box" | "flat"): number {
  if (form === "simple") return item.model.surfaces.length;
  return form === "box" ? BOX_VERTICES * massesFor(item).length : FLAT_VERTICES;
}

/**
 * The attribute a merged chunk with a building under construction rises by
 * (issue 136): per vertex of `positions`, as `form`'s merge function wrote
 * them for `items`, its building's `built` tick, its building's height above
 * the ground, and its own height above the bottom of its foundations. The
 * shader sinks each building into the ground by the share it has still to
 * rise.
 */
export function mergedRise(items: readonly MergedItem[], positions: Float32Array, form: "simple" | "box" | "flat"): Float32Array {
  const out = new Float32Array(positions.length);
  let v = 0;
  for (const item of items) {
    const n = verticesOf(item, form);
    for (let k = 0; k < n; k++) {
      out[(v + k) * 3] = item.built ?? -1e9;
      out[(v + k) * 3 + 1] = item.height ?? 0;
      out[(v + k) * 3 + 2] = (positions[(v + k) * 3 + 1] ?? 0) - item.y - item.extent.minY;
    }
    v += n;
  }
  return out;
}
