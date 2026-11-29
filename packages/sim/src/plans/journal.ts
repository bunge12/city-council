// What a plan command changed, kept on its undo record so `Undo` can take it
// back (M5-01). Plan commands change only plan and item rows, so the journal
// is those rows as they were before the command and as it left them. An undo
// puts the rows before back, and is refused when any row is no longer as the
// command left it: another player renamed or deleted the plan, or took an
// item out, since. A refused undo changes nothing, as a road undo does.

import { ROAD_PLANS } from "../roads/balance";
import {
  ITEM_FIELDS,
  checkPlans,
  isPlan,
  readItem,
  readPlan,
  sameItemRow,
  samePlanRow,
  withRows,
  type PlanRow,
  type PlanState,
} from "./plans";

/** One plan row a command changed. */
export interface PlanChange {
  id: number;
  /** The row before the command, null where there was no plan. */
  before: PlanRow | null;
  /** The row after it, null where it deleted the plan. */
  after: PlanRow | null;
}

/** What a plan command changed. Plain data, made once and never changed. */
export interface PlanJournal {
  /** The plan rows it changed, by id ascending. */
  plans: PlanChange[];
  /** The ids of the item rows it changed, ascending. */
  items: Int32Array;
  /** Each of those rows before the command, `ITEM_FIELDS` numbers apiece, in the same order. A free row is plan -1 and zeros. */
  before: Float64Array;
  /** Each of them after it, the same way. */
  after: Float64Array;
}

/** The changes a plan command makes: plan rows and item rows by id, null or the free row to free one. */
export interface PlanEdit {
  plans: Map<number, PlanRow | null>;
  items: Map<number, readonly number[]>;
}

/** The journal of `edit` made to `plans`, which gave `after`. */
export function journalOf(plans: PlanState, edit: PlanEdit, after: PlanState): PlanJournal {
  const planIds = [...edit.plans.keys()].sort((a, b) => a - b);
  const itemIds = [...edit.items.keys()].sort((a, b) => a - b);
  const before = new Float64Array(itemIds.length * ITEM_FIELDS);
  const rows = new Float64Array(itemIds.length * ITEM_FIELDS);
  itemIds.forEach((id, i) => {
    before.set(readItem(plans, id), i * ITEM_FIELDS);
    rows.set(readItem(after, id), i * ITEM_FIELDS);
  });
  return {
    plans: planIds.map((id) => ({ id, before: readPlan(plans, id), after: readPlan(after, id) })),
    items: Int32Array.from(itemIds),
    before,
    after: rows,
  };
}

/** `plans` with `edit` made. */
export function applyEdit(plans: PlanState, edit: PlanEdit): PlanState {
  return withRows(plans, edit.plans, edit.items);
}

const CHANGED = "Cannot undo: someone has changed that plan since";
const GONE = "Cannot undo: someone has deleted that plan since";
const ADDED = "Cannot undo: someone has added to that plan since";

/** The rows `journal` puts back, as an edit. */
function reverseOf(journal: PlanJournal): PlanEdit {
  const items = new Map<number, readonly number[]>();
  journal.items.forEach((id, i) => items.set(id, Array.from(journal.before.subarray(i * ITEM_FIELDS, (i + 1) * ITEM_FIELDS))));
  return { plans: new Map(journal.plans.map((c) => [c.id, c.before])), items };
}

/**
 * Why `journal` can no longer be taken back from `plans`, or null: a row it
 * changed is not as it left it, or putting the rows back would leave an
 * item in a plan that is gone, or a plan over its limits.
 */
export function planUndoProblem(plans: PlanState, journal: PlanJournal): string | null {
  for (const change of journal.plans) {
    if (!samePlanRow(readPlan(plans, change.id), change.after)) return CHANGED;
  }
  for (let i = 0; i < journal.items.length; i++) {
    const after = Array.from(journal.after.subarray(i * ITEM_FIELDS, (i + 1) * ITEM_FIELDS));
    if (!sameItemRow(readItem(plans, journal.items[i] ?? 0), after)) return CHANGED;
  }
  // The rows as the undo would leave them, checked as a whole.
  const back = applyEdit(plans, reverseOf(journal));
  const counts = new Map<number, number>();
  for (let id = 0; id < back.itemPlan.length; id++) {
    const plan = back.itemPlan[id] ?? -1;
    if (plan < 0) continue;
    if (!isPlan(back, plan)) return journal.plans.some((c) => c.id === plan && c.before === null) ? ADDED : GONE;
    counts.set(plan, (counts.get(plan) ?? 0) + 1);
  }
  for (const count of counts.values()) {
    if (count > ROAD_PLANS.maxItems) return `Cannot undo: that plan would hold more than ${ROAD_PLANS.maxItems} items`;
  }
  let live = 0;
  for (let id = 0; id < back.planFlags.length; id++) if (isPlan(back, id)) live++;
  if (live > ROAD_PLANS.maxPlans) return `Cannot undo: the city would hold more than ${ROAD_PLANS.maxPlans} plans`;
  // A record from a damaged save could put back rows no plan can hold.
  return checkPlans(back) === null ? null : CHANGED;
}

/** `plans` with `journal` taken back. Only after `planUndoProblem` gave null. */
export function undoPlanJournal(plans: PlanState, journal: PlanJournal): PlanState {
  return applyEdit(plans, reverseOf(journal));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlanRow(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value)) return false;
  return Number.isSafeInteger(value["flags"]) && typeof value["name"] === "string" && typeof value["player"] === "string";
}

/**
 * Ids are handed out lowest first, so no plan or item id reaches this. A
 * loaded record naming one past it is damaged, and putting it back would
 * make rows up to it.
 */
const MAX_JOURNAL_ID = 1 << 24;

/** Whether `value` is a `PlanJournal`, for a loaded undo history. */
export function isPlanJournal(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { plans, items, before, after } = value;
  if (!Array.isArray(plans) || !(items instanceof Int32Array) || !(before instanceof Float64Array) || !(after instanceof Float64Array)) return false;
  if (before.length !== items.length * ITEM_FIELDS || after.length !== items.length * ITEM_FIELDS) return false;
  for (let i = 0; i < items.length; i++) {
    if ((items[i] ?? -1) < 0 || (items[i] ?? 0) >= MAX_JOURNAL_ID || (i > 0 && (items[i] ?? 0) <= (items[i - 1] ?? 0))) return false;
  }
  if (!before.every(Number.isFinite) || !after.every(Number.isFinite)) return false;
  let last = -1;
  for (const change of plans as unknown[]) {
    if (!isRecord(change) || !Number.isSafeInteger(change["id"]) || (change["id"] as number) <= last || (change["id"] as number) >= MAX_JOURNAL_ID) return false;
    if (!isPlanRow(change["before"]) || !isPlanRow(change["after"])) return false;
    last = change["id"] as number;
  }
  return true;
}
