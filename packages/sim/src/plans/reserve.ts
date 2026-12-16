// Reserved corridors (M5-03, PRD "Plan mode": "Reserving the corridor").
//
// A plan whose corridor is reserved (PLAN_RESERVED, set by
// `SetPlanReserved`) keeps new buildings off the ground its roads would
// take: the zoning cells under the surface of each of its road items, as
// `openCellsUnder` finds the cells a built road covers. The grower and
// redevelopment find no lot that holds such a cell (buildings/lots.ts). A
// building already standing there stays and pays tax as before, the cells
// stay zoned, and painting them is allowed (M5.md, "Reserved ground").
//
// The reserved ground is derived data, never saved: the surface pieces of
// the reserved plans' road items, worked out from the plans the first time
// they are asked about and kept by the `PlanState` they came from, which a
// plan command replaces rather than changes. A cell is tested against the
// pieces when a lot is sought, on the tick a building is placed, so the
// answer depends on the plans and the cells as they are then and never on
// when the pieces were last worked out.
//
// The grower sets aside a cell where no lot fits until its ground changes
// (buildings/lot-order.ts). Ground that stops being reserved, because the
// reservation was switched off, the plan deleted, its roads taken out or
// built, or any of those undone, is such a change: `releaseReserved`, which
// the grower calls before each try, notes the cells under the ground
// reserved when it last looked and no longer reserved now, as a stroke
// notes the cells it paints. Only exact arithmetic (CLAUDE.md rule 6).

import type { SimState } from "../state";
import { noteFrontCells } from "../buildings/candidates";
import type { BuildingState } from "../buildings/buildings";
import { cellQuadInto, cellUnderPiece, openCellsUnderPieces, plannedSurface, syncCells, type CellIndex } from "../zoning/cell-index";
import { CELL_KEY_STRIDE } from "../zoning/cell-changes";
import { quadBoxInto } from "../zoning/shape";
import { ITEM_GEOM, ITEM_ROAD, PLAN_ALIVE, PLAN_RESERVED, type PlanView } from "./plans";
import { DerivedCache } from "../derived-cache";
import { roadTypesOf, type HasRoadTypes } from "../roads/types";

/** The side of the squares the pieces are filed in, metres. */
const BUCKET = 64;

/** The reserved ground of one `PlanState`. */
interface Reserved {
  /** Surface pieces, eight floats each. */
  pieces: Float64Array;
  /** The box round each piece, `[minX, minZ, maxX, maxZ]`. */
  boxes: Float64Array;
  /** Piece numbers by the square their box touches. */
  buckets: Map<number, number[]>;
  /** Each reserved road item as text, and where its pieces start and end in `pieces`, in pieces. */
  items: Map<string, [number, number]>;
}

const NONE: Reserved = { pieces: new Float64Array(0), boxes: new Float64Array(0), buckets: new Map(), items: new Map() };

// Keyed by a plan view, which changes with every edit of the plans: a WeakMap, as its values are small (#612).
const known = new WeakMap<PlanView, Reserved>();

const bucketKey = (i: number, j: number): number => i * 65_536 + j;

/** Road item `id` of `plans` as text: everything its surface follows from. */
function itemKey(plans: PlanView, id: number): string {
  const g = id * ITEM_GEOM;
  const geom = Array.from(plans.itemGeom.subarray(g, g + ITEM_GEOM));
  return `${geom.join(",")},${plans.itemType[id] ?? 0},${plans.itemLevelA[id] ?? 0},${plans.itemLevelB[id] ?? 0}`;
}

/** The reserved ground of `plans`, worked out once per `PlanState`. */
function reservedOf(net: HasRoadTypes, plans: PlanView): Reserved {
  const found = known.get(plans);
  if (found) return found;
  const reserved = (plan: number) => ((plans.planFlags[plan] ?? 0) & (PLAN_ALIVE | PLAN_RESERVED)) === (PLAN_ALIVE | PLAN_RESERVED);
  const parts: Float64Array[] = [];
  const items = new Map<string, [number, number]>();
  let count = 0;
  for (let id = 0; id < plans.itemPlan.length; id++) {
    const plan = plans.itemPlan[id] ?? -1;
    if (plan < 0 || plans.itemKind[id] !== ITEM_ROAD || !reserved(plan)) continue;
    const key = itemKey(plans, id);
    if (items.has(key)) continue;
    const g = id * ITEM_GEOM;
    const at = (k: number) => plans.itemGeom[g + k] ?? 0;
    const surface = plannedSurface(roadTypesOf(net), at(0), at(1), at(2), at(3), at(4), at(5), plans.itemType[id] ?? 0, plans.itemLevelA[id] ?? 0, plans.itemLevelB[id] ?? 0);
    const n = surface.length / 8;
    items.set(key, [count, count + n]);
    parts.push(surface);
    count += n;
  }
  if (count === 0 && items.size === 0) {
    known.set(plans, NONE);
    return NONE;
  }
  const pieces = new Float64Array(count * 8);
  let at = 0;
  for (const part of parts) {
    pieces.set(part, at);
    at += part.length;
  }
  const boxes = new Float64Array(count * 4);
  const buckets = new Map<number, number[]>();
  for (let p = 0; p < count; p++) {
    quadBoxInto(pieces, boxes, p * 8, p * 4);
    const i0 = Math.floor((boxes[p * 4] ?? 0) / BUCKET);
    const j0 = Math.floor((boxes[p * 4 + 1] ?? 0) / BUCKET);
    const i1 = Math.floor((boxes[p * 4 + 2] ?? 0) / BUCKET);
    const j1 = Math.floor((boxes[p * 4 + 3] ?? 0) / BUCKET);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const key = bucketKey(i, j);
        const list = buckets.get(key);
        if (list) list.push(p);
        else buckets.set(key, [p]);
      }
    }
  }
  const made = { pieces, boxes, buckets, items };
  known.set(plans, made);
  return made;
}

/** Whether `plans` reserve any ground. */
export function hasReserved(net: HasRoadTypes, plans: PlanView): boolean {
  return reservedOf(net, plans).pieces.length > 0;
}

/** The surface pieces of every reserved road item of `plans`, eight floats each. For the client's overlay and for tests. */
export function reservedPieces(net: HasRoadTypes, plans: PlanView): Float64Array {
  return reservedOf(net, plans).pieces;
}

// Scratch for `cellReserved`, one call at a time. Not state.
const quad = new Float64Array(8);
const box = new Float64Array(4);

/**
 * Whether cell `local` of segment `seg`, as `index` lays it out, lies under
 * ground `plans` reserve. False at once when nothing is reserved.
 */
export function cellReserved(index: CellIndex, plans: PlanView, seg: number, local: number): boolean {
  const r = reservedOf(index.net, plans);
  if (r.pieces.length === 0) return false;
  if (!cellQuadInto(index, seg, local, quad)) return false;
  quadBoxInto(quad, box);
  const minX = box[0] ?? 0;
  const minZ = box[1] ?? 0;
  const maxX = box[2] ?? 0;
  const maxZ = box[3] ?? 0;
  const i0 = Math.floor(minX / BUCKET);
  const j0 = Math.floor(minZ / BUCKET);
  const i1 = Math.floor(maxX / BUCKET);
  const j1 = Math.floor(maxZ / BUCKET);
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      for (const p of r.buckets.get(bucketKey(i, j)) ?? []) {
        const b = p * 4;
        if ((r.boxes[b] ?? 0) > maxX || (r.boxes[b + 2] ?? 0) < minX || (r.boxes[b + 1] ?? 0) > maxZ || (r.boxes[b + 3] ?? 0) < minZ) continue;
        if (cellUnderPiece(r.pieces.subarray(p * 8, p * 8 + 8), quad)) return true;
      }
    }
  }
  return false;
}

/**
 * The open cells under ground `state`'s plans reserve now, as
 * `segment * CELL_KEY_STRIDE + place in its run`, ascending. Settles the
 * cells. For tests and the client's overlay.
 */
export function reservedCells(state: SimState): number[] {
  const pieces = reservedPieces(state.roads, state.plans);
  return pieces.length === 0 ? [] : openCellsUnderPieces(syncCells(state), pieces);
}

/**
 * The open cells under ground `state`'s plans reserve now, as their slots
 * in `state.cells`, ascending: `reservedCells` as the client's zoning
 * overlay indexes cells (M5-05). Settles the cells.
 */
export function reservedSlots(state: SimState): number[] {
  // Read after `reservedCells`, which settles the cells and may lay them out anew.
  const keys = reservedCells(state);
  const offset = state.cells.offset;
  return keys.map((key) => {
    const seg = Math.floor(key / CELL_KEY_STRIDE);
    return (offset[seg] ?? 0) + key - seg * CELL_KEY_STRIDE;
  });
}

/** By the buildings object the grower's candidates are kept by: the plans the grower last looked at. Not state. */
const lastSeen = new DerivedCache<BuildingState, PlanView>();

/**
 * Notes, for the grower's set-aside cells, the cells under ground reserved
 * when the grower last looked and not now (see the header). Settles the
 * cells, as the grower's own try does. Cheap when the plans have not
 * changed, or no ground was released.
 */
export function releaseReserved(state: SimState): void {
  const before = lastSeen.get(state.buildings);
  const now = state.plans;
  if (before === now) return;
  lastSeen.set(state.buildings, now);
  if (before === undefined) return;
  const was = reservedOf(state.roads, before);
  if (was.items.size === 0) return;
  const is = reservedOf(state.roads, now);
  const freed: number[] = [];
  for (const [key, [from, to]] of was.items) {
    if (is.items.has(key)) continue;
    for (let p = from; p < to; p++) freed.push(p);
  }
  if (freed.length === 0) return;
  const pieces = new Float64Array(freed.length * 8);
  freed.forEach((p, k) => pieces.set(was.pieces.subarray(p * 8, p * 8 + 8), k * 8));
  const index = syncCells(state);
  const offset = state.cells.offset;
  const slots = openCellsUnderPieces(index, pieces).map((key) => {
    const seg = Math.floor(key / CELL_KEY_STRIDE);
    return (offset[seg] ?? 0) + key - seg * CELL_KEY_STRIDE;
  });
  noteFrontCells(state, slots);
}
