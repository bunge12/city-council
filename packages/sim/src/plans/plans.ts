// Plans (M5-01): named lists of road changes that are not built.
//
// A plan has an id, a name, the player who made it and whether its corridor
// is reserved (issue #467 sets it). Its items are the changes it proposes:
// a road, an upgrade of a stretch of road, the removal of a stretch of road,
// or the removal of a building. Each item is kept by geometry, as the
// player drew it, so it means the same thing however the city changes
// under it. Checking an item against the city and pricing it is issue #466.
//
// Everything is flat (CLAUDE.md rule 7): plan rows and item rows in typed
// arrays indexed by id, and the names and player ids in one string table
// that the rows point into. A free row has no flags, and a free item row
// belongs to plan -1. A new plan or item takes the lowest free id, and free
// rows at the end are dropped, so a change and its undo leave the rows as
// they were.
//
// `SimState.plans` is replaced, never changed in place, so a host can tell
// it changed by comparing references, as it does the undo history.

import { ROAD_PLANS } from "../roads/balance";
import { isTypeNumber } from "../roads/types";
import { LEVEL_BRIDGE, LEVEL_COUNT, NETWORK_ROAD } from "../roads/network";

/** A live plan row. */
export const PLAN_ALIVE = 1;
/** The plan's corridor is reserved: nothing new grows under its roads (issue #467). */
export const PLAN_RESERVED = 2;
const PLAN_FLAGS = PLAN_ALIVE | PLAN_RESERVED;

/** A free item row. */
export const ITEM_NONE = 0;
/** A proposed road, from its start through an optional control point to its end. */
export const ITEM_ROAD = 1;
/** A stretch of an existing road changed to another type. */
export const ITEM_UPGRADE = 2;
/** A stretch of an existing road removed. */
export const ITEM_REMOVE_ROAD = 3;
/** A building removed, named by its lot. */
export const ITEM_REMOVE_BUILDING = 4;
const ITEM_KINDS = 5;

/** A road item that came from a grid, which never demolishes (M4-09): issue #466 refuses it where it would cover a building. */
export const ITEM_GRID = 1;
/** A road item that is a curve through its control point. A straight one keeps its midpoint there. */
export const ITEM_CURVED = 2;
const ITEM_FLAGS = ITEM_GRID | ITEM_CURVED;

/** Numbers of geometry per item in `itemGeom`. */
export const ITEM_GEOM = 6;
/** Whole numbers per item in `itemRef`. */
export const ITEM_REF = 5;

/**
 * Every plan and every item, flat.
 *
 * `itemGeom` holds, for a road, its start, control point and end as
 * `[ax, az, cx, cz, bx, bz]`; for an upgrade or a road removal, where the
 * segment's ends were when the player picked it and the stretch of it, as
 * `[ax, az, bx, bz, from, to]`; for a building removal, where its lot's
 * segment's ends were, as `[ax, az, bx, bz, 0, 0]`.
 *
 * `itemRef` holds, for an upgrade or a road removal, the segment id the
 * player picked, then zeros; for a building removal the building as
 * `BulldozeBuilding` names one, `[id, segment, side, place, builtAt]`; for
 * a road, zeros.
 */
export interface PlanState {
  /** By plan id: PLAN_ALIVE, and PLAN_RESERVED. 0 for a free row. */
  planFlags: Uint8Array;
  /** By plan id: the plan's name, a place in `strings`. -1 for a free row. */
  planName: Int32Array;
  /** By plan id: the id of the player who made it, a place in `strings`. -1 for a free row. */
  planPlayer: Int32Array;
  /** By item id: the plan it belongs to, or -1 for a free row. */
  itemPlan: Int32Array;
  /** By item id: ITEM_ROAD and the rest. ITEM_NONE for a free row. */
  itemKind: Uint8Array;
  /** By item id: ITEM_GRID and ITEM_CURVED, for a road. */
  itemFlags: Uint8Array;
  /** By item id: the network, NETWORK_ROAD until rail joins plan mode in M7. */
  itemNetwork: Uint8Array;
  /** By item id: the road type a road is or an upgrade makes, its number (roads/types.ts). 0 for a removal. */
  itemType: Uint8Array;
  /** By item id: the road type an upgrade or road removal saw on its segment. 0 for the rest. */
  itemSeen: Uint8Array;
  /** By item id: a road's level at its start and at its end, LEVEL_GROUND and the rest. 0 for the rest. */
  itemLevelA: Uint8Array;
  itemLevelB: Uint8Array;
  /** `ITEM_GEOM` numbers per item, as above. */
  itemGeom: Float64Array;
  /** `ITEM_REF` whole numbers per item, as above. */
  itemRef: Int32Array;
  /** Every plan's name and player id, each once, in the order the live plans name them by id, the name first. */
  strings: string[];
}

/** What the readers below need: a `PlanState`, or a client's read-only copy of one. */
export type PlanView = { readonly [K in Exclude<keyof PlanState, "strings">]: PlanState[K] } & { readonly strings: readonly string[] };

export function createPlans(): PlanState {
  return {
    planFlags: new Uint8Array(0),
    planName: new Int32Array(0),
    planPlayer: new Int32Array(0),
    itemPlan: new Int32Array(0),
    itemKind: new Uint8Array(0),
    itemFlags: new Uint8Array(0),
    itemNetwork: new Uint8Array(0),
    itemType: new Uint8Array(0),
    itemSeen: new Uint8Array(0),
    itemLevelA: new Uint8Array(0),
    itemLevelB: new Uint8Array(0),
    itemGeom: new Float64Array(0),
    itemRef: new Int32Array(0),
    strings: [],
  };
}

/** Whether `id` is a live plan. */
export function isPlan(plans: PlanView, id: number): boolean {
  return Number.isSafeInteger(id) && id >= 0 && ((plans.planFlags[id] ?? 0) & PLAN_ALIVE) !== 0;
}

/** Whether `id` is a live item. */
export function isItem(plans: PlanView, id: number): boolean {
  return Number.isSafeInteger(id) && id >= 0 && id < plans.itemPlan.length && (plans.itemPlan[id] ?? -1) >= 0;
}

/** Plan `id`'s name. Only for a live plan. */
export function planName(plans: PlanView, id: number): string {
  return plans.strings[plans.planName[id] ?? -1] ?? "";
}

/** The id of the player who made plan `id`. Only for a live plan. */
export function planPlayer(plans: PlanView, id: number): string {
  return plans.strings[plans.planPlayer[id] ?? -1] ?? "";
}

/** The live plans' ids, ascending. */
export function planIds(plans: PlanView): number[] {
  const out: number[] = [];
  for (let id = 0; id < plans.planFlags.length; id++) if (isPlan(plans, id)) out.push(id);
  return out;
}

/**
 * The ids of plan `plan`'s items, ascending. Ids are reused lowest first, so
 * this is not always the order they were drawn in.
 */
export function planItems(plans: PlanView, plan: number): number[] {
  const out: number[] = [];
  for (let id = 0; id < plans.itemPlan.length; id++) if (plans.itemPlan[id] === plan) out.push(id);
  return out;
}

/** How many items the city's plans hold between them. */
export function itemCount(plans: PlanView): number {
  let count = 0;
  for (let id = 0; id < plans.itemPlan.length; id++) if ((plans.itemPlan[id] ?? -1) >= 0) count++;
  return count;
}

/** How many items plan `plan` holds. */
export function planItemCount(plans: PlanView, plan: number): number {
  let count = 0;
  for (let id = 0; id < plans.itemPlan.length; id++) if (plans.itemPlan[id] === plan) count++;
  return count;
}

// ---- Rows as plain values, for commands and undo ----

/** A live plan row, its strings as text. */
export interface PlanRow {
  flags: number;
  name: string;
  player: string;
}

/** Numbers in an `ItemRow`: plan, kind, flags, network, type, seen, levelA, levelB, then geometry and refs. */
export const ITEM_FIELDS = 8 + ITEM_GEOM + ITEM_REF;

/** An item row as `ITEM_FIELDS` numbers, in the order above. A free row is plan -1 and zeros. */
export type ItemRow = number[];

/** The free item row. */
export const FREE_ITEM: readonly number[] = Object.freeze([-1, ...new Array<number>(ITEM_FIELDS - 1).fill(0)]);

/** Plan `id` as a row, or null when it is free. */
export function readPlan(plans: PlanView, id: number): PlanRow | null {
  if (!isPlan(plans, id)) return null;
  return { flags: plans.planFlags[id] ?? 0, name: planName(plans, id), player: planPlayer(plans, id) };
}

/** Item `id` as a row, the free row when there is none. */
export function readItem(plans: PlanView, id: number): ItemRow {
  if (!isItem(plans, id)) return [...FREE_ITEM];
  const row: number[] = [
    plans.itemPlan[id] ?? -1,
    plans.itemKind[id] ?? 0,
    plans.itemFlags[id] ?? 0,
    plans.itemNetwork[id] ?? 0,
    plans.itemType[id] ?? 0,
    plans.itemSeen[id] ?? 0,
    plans.itemLevelA[id] ?? 0,
    plans.itemLevelB[id] ?? 0,
  ];
  for (let k = 0; k < ITEM_GEOM; k++) row.push(plans.itemGeom[id * ITEM_GEOM + k] ?? 0);
  for (let k = 0; k < ITEM_REF; k++) row.push(plans.itemRef[id * ITEM_REF + k] ?? 0);
  return row;
}

/** Whether two plan rows are the same, null for a free row. */
export function samePlanRow(a: PlanRow | null, b: PlanRow | null): boolean {
  if (a === null || b === null) return a === b;
  return a.flags === b.flags && a.name === b.name && a.player === b.player;
}

/** Whether two item rows are the same. */
export function sameItemRow(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

/**
 * Plans `plans` with the plan rows in `planRows` and the item rows in
 * `itemRows` set, each by id, null or the free row to free one. A new
 * `PlanState`: `plans` is left as it is. Free rows at the end are dropped,
 * and the string table is written again for the plans as they then are.
 */
export function withRows(plans: PlanState, planRows: ReadonlyMap<number, PlanRow | null>, itemRows: ReadonlyMap<number, readonly number[]>): PlanState {
  // Plans as rows, so the string table can be written afresh.
  const rows: (PlanRow | null)[] = [];
  for (let id = 0; id < plans.planFlags.length; id++) rows.push(readPlan(plans, id));
  for (const [id, row] of planRows) {
    while (rows.length <= id) rows.push(null);
    rows[id] = row;
  }
  while (rows.length > 0 && rows[rows.length - 1] === null) rows.pop();

  let items = plans.itemPlan.length;
  for (const id of itemRows.keys()) if (id >= items) items = id + 1;
  // Free rows at the end are dropped.
  const freeAt = (id: number) => {
    const set = itemRows.get(id);
    return set !== undefined ? (set[0] ?? -1) < 0 : !isItem(plans, id);
  };
  while (items > 0 && freeAt(items - 1)) items--;

  const out = createPlans();
  out.planFlags = new Uint8Array(rows.length);
  out.planName = new Int32Array(rows.length).fill(-1);
  out.planPlayer = new Int32Array(rows.length).fill(-1);
  const strings: string[] = [];
  const at = new Map<string, number>();
  const place = (s: string): number => {
    let i = at.get(s);
    if (i === undefined) {
      i = strings.length;
      strings.push(s);
      at.set(s, i);
    }
    return i;
  };
  rows.forEach((row, id) => {
    if (row === null) return;
    out.planFlags[id] = row.flags;
    out.planName[id] = place(row.name);
    out.planPlayer[id] = place(row.player);
  });
  out.strings = strings;

  out.itemPlan = new Int32Array(items).fill(-1);
  out.itemKind = new Uint8Array(items);
  out.itemFlags = new Uint8Array(items);
  out.itemNetwork = new Uint8Array(items);
  out.itemType = new Uint8Array(items);
  out.itemSeen = new Uint8Array(items);
  out.itemLevelA = new Uint8Array(items);
  out.itemLevelB = new Uint8Array(items);
  out.itemGeom = new Float64Array(items * ITEM_GEOM);
  out.itemRef = new Int32Array(items * ITEM_REF);
  const kept = Math.min(items, plans.itemPlan.length);
  out.itemPlan.set(plans.itemPlan.subarray(0, kept));
  out.itemKind.set(plans.itemKind.subarray(0, kept));
  out.itemFlags.set(plans.itemFlags.subarray(0, kept));
  out.itemNetwork.set(plans.itemNetwork.subarray(0, kept));
  out.itemType.set(plans.itemType.subarray(0, kept));
  out.itemSeen.set(plans.itemSeen.subarray(0, kept));
  out.itemLevelA.set(plans.itemLevelA.subarray(0, kept));
  out.itemLevelB.set(plans.itemLevelB.subarray(0, kept));
  out.itemGeom.set(plans.itemGeom.subarray(0, kept * ITEM_GEOM));
  out.itemRef.set(plans.itemRef.subarray(0, kept * ITEM_REF));
  for (const [id, row] of itemRows) {
    if (id >= items) continue;
    writeItem(out, id, row);
  }
  return out;
}

function writeItem(plans: PlanState, id: number, row: readonly number[]): void {
  plans.itemPlan[id] = row[0] ?? -1;
  plans.itemKind[id] = row[1] ?? 0;
  plans.itemFlags[id] = row[2] ?? 0;
  plans.itemNetwork[id] = row[3] ?? 0;
  plans.itemType[id] = row[4] ?? 0;
  plans.itemSeen[id] = row[5] ?? 0;
  plans.itemLevelA[id] = row[6] ?? 0;
  plans.itemLevelB[id] = row[7] ?? 0;
  for (let k = 0; k < ITEM_GEOM; k++) plans.itemGeom[id * ITEM_GEOM + k] = row[8 + k] ?? 0;
  for (let k = 0; k < ITEM_REF; k++) plans.itemRef[id * ITEM_REF + k] = row[8 + ITEM_GEOM + k] ?? 0;
}

/** The lowest `count` ids free in rows of length `length` where `taken` says which are used, past the end once those run out. */
export function freeIds(length: number, taken: (id: number) => boolean, count: number): number[] {
  const out: number[] = [];
  for (let id = 0; out.length < count; id++) if (id >= length || !taken(id)) out.push(id);
  return out;
}

// ---- Checking a loaded state ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ARRAYS: readonly [keyof PlanState, new (n: number) => ArrayBufferView][] = [
  ["planFlags", Uint8Array],
  ["planName", Int32Array],
  ["planPlayer", Int32Array],
  ["itemPlan", Int32Array],
  ["itemKind", Uint8Array],
  ["itemFlags", Uint8Array],
  ["itemNetwork", Uint8Array],
  ["itemType", Uint8Array],
  ["itemSeen", Uint8Array],
  ["itemLevelA", Uint8Array],
  ["itemLevelB", Uint8Array],
  ["itemGeom", Float64Array],
  ["itemRef", Int32Array],
];

/** Why `value` is not a `PlanState`, or null when it is. For a loaded save and a delta. */
export function checkPlans(value: unknown): string | null {
  if (!isRecord(value)) return "they are not an object";
  const keys = Object.keys(value);
  if (keys.length !== ARRAYS.length + 1) return "they do not have the fields a plan list has";
  for (const [key, Type] of ARRAYS) {
    if (!(value[key] instanceof Type)) return `${key} is not a ${Type.name}`;
  }
  const strings = value["strings"];
  if (!Array.isArray(strings) || !strings.every((s) => typeof s === "string")) return "the string table is not a list of text";
  const p = value as unknown as PlanState;
  const plans = p.planFlags.length;
  if (p.planName.length !== plans || p.planPlayer.length !== plans) return "the plan rows are not all the same length";
  const items = p.itemPlan.length;
  for (const key of ["itemKind", "itemFlags", "itemNetwork", "itemType", "itemSeen", "itemLevelA", "itemLevelB"] as const) {
    if (p[key].length !== items) return "the item rows are not all the same length";
  }
  if (p.itemGeom.length !== items * ITEM_GEOM || p.itemRef.length !== items * ITEM_REF) return "the item rows are not all the same length";
  if (plans > 0 && !isPlan(p, plans - 1)) return "the last plan row is free";
  if (items > 0 && !isItem(p, items - 1)) return "the last item row is free";
  // The string table is what `withRows` writes for these plans, so a plan's change and its undo give the same bytes.
  const expected: string[] = [];
  const seen = new Set<string>();
  const counts = new Map<number, number>();
  for (let id = 0; id < plans; id++) {
    const flags = p.planFlags[id] ?? 0;
    if (flags === 0) {
      if (p.planName[id] !== -1 || p.planPlayer[id] !== -1) return `free plan row ${id} names a plan`;
      continue;
    }
    if ((flags & PLAN_ALIVE) === 0 || (flags & ~PLAN_FLAGS) !== 0) return `plan ${id} has unknown flags`;
    const name = strings[p.planName[id] ?? -1] as unknown;
    const player = strings[p.planPlayer[id] ?? -1] as unknown;
    if (typeof name !== "string" || typeof player !== "string") return `plan ${id} names text the table does not have`;
    // Only what any name must be: the limits in roads.json hold commands back, not saves made under older numbers.
    if (name === "" || trimName(name) !== name) return `plan ${id}'s name is not one a plan can have`;
    if (player === "") return `plan ${id} has no player`;
    for (const s of [name, player]) {
      if (!seen.has(s)) {
        seen.add(s);
        expected.push(s);
      }
    }
    counts.set(id, 0);
  }
  if (expected.length !== strings.length || expected.some((s, i) => strings[i] !== s)) return "the string table is not the plans' names and players in order";
  for (let id = 0; id < items; id++) {
    const problem = itemProblem(p, id);
    if (problem !== null) return `item ${id} ${problem}`;
    const plan = p.itemPlan[id] ?? -1;
    if (plan >= 0) counts.set(plan, (counts.get(plan) ?? 0) + 1);
  }
  return null;
}

/** Why item row `id` is malformed, or null. */
function itemProblem(p: PlanState, id: number): string | null {
  const plan = p.itemPlan[id] ?? -1;
  const kind = p.itemKind[id] ?? 0;
  const geom = p.itemGeom.subarray(id * ITEM_GEOM, (id + 1) * ITEM_GEOM);
  const ref = p.itemRef.subarray(id * ITEM_REF, (id + 1) * ITEM_REF);
  const others = [p.itemFlags[id], p.itemNetwork[id], p.itemType[id], p.itemSeen[id], p.itemLevelA[id], p.itemLevelB[id]];
  if (plan < 0) {
    if (plan !== -1 || kind !== ITEM_NONE || others.some((v) => v !== 0) || geom.some((v) => !Object.is(v, 0)) || ref.some((v) => v !== 0)) return "is free but not empty";
    return null;
  }
  if (!isPlan(p, plan)) return "belongs to no plan";
  if (kind === ITEM_NONE || kind >= ITEM_KINDS) return "is of no kind";
  if (!geom.every((v) => Number.isFinite(v))) return "has geometry that is not finite";
  if (p.itemNetwork[id] !== NETWORK_ROAD) return "is on a network plans do not hold yet";
  const flags = p.itemFlags[id] ?? 0;
  if ((flags & ~ITEM_FLAGS) !== 0) return "has unknown flags";
  const type = p.itemType[id] ?? 0;
  const seen = p.itemSeen[id] ?? 0;
  const levelA = p.itemLevelA[id] ?? 0;
  const levelB = p.itemLevelB[id] ?? 0;
  if (kind === ITEM_ROAD) {
    if (!isTypeNumber(type) || seen !== 0) return "has a road type there is not";
    if (levelA >= LEVEL_COUNT || levelB >= LEVEL_COUNT || levelA === LEVEL_BRIDGE || levelB === LEVEL_BRIDGE) return "is at a level a road cannot be drawn at";
    if (ref.some((v) => v !== 0)) return "refers to something a road does not";
    if (geom[0] === geom[4] && geom[1] === geom[5]) return "starts where it ends";
    return null;
  }
  if (flags !== 0 || levelA !== 0 || levelB !== 0) return "has a road's flags or levels";
  if (kind === ITEM_REMOVE_BUILDING) {
    if (type !== 0 || seen !== 0 || geom[4] !== 0 || geom[5] !== 0) return "has a road's fields";
    if (ref.some((v) => v < 0) || ((ref[2] ?? 0) !== 0 && (ref[2] ?? 0) !== 1)) return "does not name a building";
    return null;
  }
  if (!isTypeNumber(type) || !isTypeNumber(seen)) return "has a road type there is not";
  if (kind === ITEM_REMOVE_ROAD && type !== 0) return "has a new road type";
  const from = geom[4] ?? 0;
  const to = geom[5] ?? 0;
  if (!(from >= 0 && from < to && to <= 1)) return "has a stretch that is not one";
  if ((ref[0] ?? -1) < 0 || ref.subarray(1).some((v) => v !== 0)) return "does not name a segment";
  return null;
}

/**
 * `name` without spaces, tabs and line breaks at either end. Not
 * `String.prototype.trim`, whose idea of white space follows the engine's
 * Unicode version, so two hosts could disagree on whether a name is empty.
 */
export function trimName(name: string): string {
  return name.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
}

/** Why `name`, trimmed already, cannot be a plan's name, or null. */
export function nameProblem(name: string): string | null {
  if (name === "") return "A plan needs a name";
  if (trimName(name) !== name) return "A plan's name cannot start or end with a space";
  const length = Array.from(name).length;
  if (length > ROAD_PLANS.maxNameLength) return `A plan's name can be at most ${ROAD_PLANS.maxNameLength} characters, and this is ${length}`;
  return null;
}
