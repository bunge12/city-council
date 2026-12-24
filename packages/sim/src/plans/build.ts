// Building a plan (M5-03, PRD "Plan mode": "Building a plan").
//
// `BuildPlan` builds a whole plan, or the items of it the player chose, as
// one command: checked as a whole by the code that prices the plan
// (`rehearsePlan` and `pricePlan`, preview.ts), charged once on each of the
// construction, compensation and demolition lines, one log entry and one
// undo record. It is refused whole when any chosen item is flagged or the
// treasury, down to the overdraft, cannot pay the net cost, so the figure
// the cost panel shows is the figure charged. The items built leave the
// plan, and the rest stay in it, joined by position to the roads the build
// made, as they were drawn to join each other. A plan whose last items it
// builds goes with them, so a whole plan built leaves no empty plan behind.
//
// Its undo takes the roads back, refunds what it charged on each line and
// puts the items back in the plan: at the ids they had where those are
// free, and in a plan made again with its old name, drawer and reservation
// if the plan is gone. A build that took buildings cannot be undone, as for
// any road command since M4-09: buildings never come back.

import { bulldozeBuildings, chargeClears } from "../buildings/bulldoze";
import type { Command, CommandDef } from "../commands";
import { moveMoney } from "../economy/budget";
import { logLength } from "../log";
import { ROAD_PLANS } from "../roads/balance";
import { endJournal, reverseOps, rewindJournal, startJournal } from "../roads/network";
import type { SimState } from "../state";
import { recordUndo } from "../undo";
import { journalLostZones } from "../zoning/zone-undo";
import {
  FREE_ITEM,
  ITEM_FIELDS,
  checkPlans,
  freeIds,
  isItem,
  isPlan,
  itemCount,
  planItemCount,
  planName,
  planPlayer,
  readItem,
  readPlan,
  withRows,
  type PlanRow,
  type PlanState,
} from "./plans";
import { buildEntries, nothingToBuild, planBuildRefusal, pricePlan, rehearsePlan, rehearseToBuild } from "./preview";

/** What a `BuildPlan` took out of its plan and charged, kept on its undo record so the undo can put it back. Plain data, made once. */
export interface PlanBuilt {
  /** The id of the plan it built from. */
  plan: number;
  /** That plan's row when it built: flags, name and who drew it. */
  row: PlanRow;
  /** The ids the items it built had, ascending. */
  items: Int32Array;
  /** Their rows, `ITEM_FIELDS` numbers apiece, in the same order. */
  rows: Float64Array;
  /** Whole dollars it charged on the construction line: its roads and upgrades, less any grants. */
  construction: number;
  /** Whole dollars it charged on the demolition line: its road removals less their refunds. Below zero when the refunds are larger. */
  demolition: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isWhole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** The plan and, when the payload names some, the items a `BuildPlan` payload asks for, or why it asks for none. */
function readPayload(state: SimState, payload: unknown): { plan: number; items: number[] | undefined } | { reason: string } {
  if (!isRecord(payload)) return { reason: "BuildPlan needs the id of a plan" };
  const plan = payload["plan"];
  if (!isWhole(plan)) return { reason: "BuildPlan needs the id of a plan" };
  if (!isPlan(state.plans, plan)) return { reason: `There is no plan ${plan}` };
  const list = payload["items"];
  if (list === undefined) {
    if (planItemCount(state.plans, plan) === 0) return { reason: nothingToBuild(plan) };
    return { plan, items: undefined };
  }
  if (!Array.isArray(list) || list.length === 0) return { reason: "BuildPlan needs a list of one or more item ids, or none to build the whole plan" };
  if (list.length > ROAD_PLANS.maxItems) return { reason: `A plan holds at most ${ROAD_PLANS.maxItems} items` };
  if (!list.every(isWhole)) return { reason: "BuildPlan needs whole-number item ids" };
  return { plan, items: list as number[] };
}

/**
 * Checks, charges and builds a `BuildPlan` in one pass: null once applied,
 * or the reason, with state as it was.
 *
 * The rehearsal that checks the items builds them, with the network's
 * journal open, and when nothing is flagged, the treasury can pay and no
 * building stands in the way, as on open ground, that is the build. A
 * build that takes buildings takes the rehearsal back, clears them first,
 * while the cells are laid out for the roads as they were, as every road
 * command does (commands.ts, `roadCommand`), and builds the items again on
 * the same network, where nothing reads a building and each does what the
 * rehearsal saw (`buildEntries`).
 */
function buildPlan(state: SimState, command: Command): string | null {
  const asked = readPayload(state, command.payload);
  if ("reason" in asked) return asked.reason;
  const net = state.roads;
  let refusal: string | null = null;
  let charges: { construction: number; demolition: number } = { construction: 0, demolition: 0 };
  let took: number[] = [];
  let ids: number[] = [];
  let built = false;
  let ops;
  startJournal(net);
  try {
    const rehearsal = rehearseToBuild(state, asked.plan, asked.items);
    if (!rehearsal.ok) refusal = rehearsal.reason;
    else {
      const flagged = rehearsal.items.filter((i) => i.reason !== null);
      const first = flagged[0];
      // Compensation reads the building index, which must see the roads as they are, not as the rehearsal left them:
      // with buildings in the way, the rehearsal goes back before anything is priced.
      if (!first && rehearsal.buildings.length > 0) rewindJournal(net, 0);
      const preview = first ? null : pricePlan(state, rehearsal);
      if (first) refusal = `Item ${first.id} cannot be built: ${first.reason ?? ""}${flagged.length > 1 ? `, and ${flagged.length - 1} more cannot be built either` : ""}`;
      else if (preview && preview.refusal !== null) refusal = preview.refusal;
      else if (preview) {
        // Charged from the preview's own lines, so the treasury moves by exactly its net cost.
        charges = { construction: -preview.grants.total, demolition: 0 };
        for (const line of preview.construction.lines) {
          if (line.kind === "removeRoad") charges.demolition += line.cost;
          else charges.construction += line.cost;
        }
        ids = rehearsal.items.map((i) => i.id);
        took = rehearsal.buildings;
        if (took.length > 0) {
          chargeClears(state, command.playerId, { ids: took, compensation: preview.eminentDomain.compensation });
          bulldozeBuildings(state, took);
          buildEntries(state, ids);
        }
        built = true;
      }
    }
  } finally {
    ops = endJournal(net);
    if (!built) reverseOps(net, ops);
  }
  if (!built) return refusal;
  const { construction, demolition } = charges;
  if (construction !== 0) moveMoney(state, "construction", construction);
  if (demolition !== 0) moveMoney(state, "demolition", demolition);

  const plans = state.plans;
  const row = readPlan(plans, asked.plan) as PlanRow;
  const rows = new Float64Array(ids.length * ITEM_FIELDS);
  ids.forEach((id, i) => rows.set(readItem(plans, id), i * ITEM_FIELDS));
  // A plan the build emptied goes with its last item: nothing is left in it to build or show. Its undo makes it again.
  const emptied = planItemCount(plans, asked.plan) === ids.length;
  state.plans = withRows(plans, emptied ? new Map([[asked.plan, null]]) : new Map(), new Map(ids.map((id) => [id, FREE_ITEM])));
  const record: PlanBuilt = { plan: asked.plan, row, items: Int32Array.from(ids), rows, construction, demolition };
  // The cells are still laid out for the roads before the build: the step lays them out again after it.
  const zones = journalLostZones(net, state.cells, ops);
  recordUndo(state, { playerId: command.playerId, entry: logLength(state), type: command.type, ops, zones, spent: construction + demolition, took: took.length, built: record });
  return null;
}

/**
 * Builds plan `payload.plan`, or the items of it whose ids are in
 * `payload.items`, as one command (see the header). Rehearsing the items
 * costs about as much as building them, so the step checks and applies in
 * one pass.
 */
export const BuildPlan: CommandDef = {
  validate: (state, command) => {
    const asked = readPayload(state, command.payload);
    if ("reason" in asked) return asked.reason;
    const preview = rehearsePlan(state, asked.plan, asked.items);
    if (!preview.ok) return preview.reason;
    // Flagged items first, so a plan short of money and with an item flagged is refused for the item, unpriced.
    if (preview.items.some((i) => i.reason !== null)) return planBuildRefusal({ items: preview.items, refusal: null });
    return planBuildRefusal(pricePlan(state, preview));
  },
  apply: (state, command) => void buildPlan(state, command),
  applyIfValid: buildPlan,
};

// ---- Its undo ----

const PLAN_LIMIT = `Cannot undo: the city would hold more than ${ROAD_PLANS.maxPlans} plans`;

/**
 * The plan a build's items go back to: the plan it built from, if it is
 * still there with the same name and drawer, or a new one made again with
 * the lowest free id.
 */
function targetOf(plans: PlanState, built: PlanBuilt): { plan: number; made: boolean } {
  if (isPlan(plans, built.plan) && planName(plans, built.plan) === built.row.name && planPlayer(plans, built.plan) === built.row.player) return { plan: built.plan, made: false };
  const [id] = freeIds(plans.planFlags.length, (i) => isPlan(plans, i), 1);
  return { plan: id ?? 0, made: true };
}

/** Why the items `built` took out of a plan cannot go back into `plans`, or null: a plan would hold too many, or the city too many plans or items. */
export function builtUndoProblem(plans: PlanState, built: PlanBuilt): string | null {
  const back = built.items.length;
  const { plan, made } = targetOf(plans, built);
  if (made) {
    let live = 0;
    for (let id = 0; id < plans.planFlags.length; id++) if (isPlan(plans, id)) live++;
    if (live + 1 > ROAD_PLANS.maxPlans) return PLAN_LIMIT;
  }
  const count = made ? 0 : planItemCount(plans, plan);
  if (count + back > ROAD_PLANS.maxItems) return `Cannot undo: that plan would hold more than ${ROAD_PLANS.maxItems} items`;
  if (itemCount(plans) + back > ROAD_PLANS.maxCityItems) return `Cannot undo: the city's plans would hold more than ${ROAD_PLANS.maxCityItems} items between them`;
  // A record from a damaged save could put back rows no plan can hold.
  return checkPlans(undoBuilt(plans, built)) === null ? null : "Cannot undo: the plan items that build took cannot be put back";
}

/**
 * `plans` with the items `built` took out put back, after
 * `builtUndoProblem` gave null: each at the id it had if that is free,
 * else at the lowest free id, in their order, in the plan they came from or
 * that plan made again.
 */
export function undoBuilt(plans: PlanState, built: PlanBuilt): PlanState {
  const { plan, made } = targetOf(plans, built);
  const chosen = new Set<number>();
  const ids: number[] = [];
  for (const id of built.items) {
    if (!isItem(plans, id) && !chosen.has(id)) {
      chosen.add(id);
      ids.push(id);
    } else ids.push(-1);
  }
  const spare = freeIds(plans.itemPlan.length, (id) => isItem(plans, id) || chosen.has(id), ids.filter((id) => id < 0).length);
  let next = 0;
  const items = new Map<number, readonly number[]>();
  ids.forEach((id, i) => {
    const at = id >= 0 ? id : (spare[next++] ?? 0);
    const row = Array.from(built.rows.subarray(i * ITEM_FIELDS, (i + 1) * ITEM_FIELDS));
    row[0] = plan;
    items.set(at, row);
  });
  return withRows(plans, made ? new Map([[plan, built.row]]) : new Map(), items);
}

/** Item ids, like plan ids, are handed out lowest first and never reach this: a record naming one past it is damaged. */
const MAX_ID = 1 << 24;

/** Whether `value` is a `PlanBuilt` whose charges add up to `spent`, for a loaded undo history. */
export function isPlanBuilt(value: unknown, spent: unknown): boolean {
  if (!isRecord(value)) return false;
  const { plan, row, items, rows, construction, demolition } = value;
  if (!isWhole(plan) || plan >= MAX_ID || !(items instanceof Int32Array) || !(rows instanceof Float64Array)) return false;
  if (!isRecord(row) || !Number.isSafeInteger(row["flags"]) || typeof row["name"] !== "string" || row["name"] === "" || typeof row["player"] !== "string" || row["player"] === "") return false;
  if (items.length === 0 || rows.length !== items.length * ITEM_FIELDS || !rows.every(Number.isFinite)) return false;
  for (let i = 0; i < items.length; i++) {
    const id = items[i] ?? -1;
    if (id < 0 || id >= MAX_ID || (i > 0 && id <= (items[i - 1] ?? 0))) return false;
  }
  if (!Number.isSafeInteger(construction) || !Number.isSafeInteger(demolition)) return false;
  return spent === (construction as number) + (demolition as number);
}
