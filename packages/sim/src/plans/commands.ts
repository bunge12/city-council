// The plan commands (M5-01): CreatePlan, RenamePlan, DeletePlan,
// AddPlanItems and RemovePlanItems, and SetPlanReserved (M5-03). Each is
// free and never touches the treasury: drawing a plan costs nothing (PRD,
// "Plan mode"). BuildPlan, which does, is in build.ts. Each leaves an
// undo record with the rows it changed (journal.ts), so one undo takes it
// back as it would a road command.
//
// AddPlanItems takes a list, so one drag or one grid is one log entry. An
// item is checked for shape only: whether it can be built and what it costs
// is issue #466, against the city as it is when asked. A planned road's
// ends are put on the build grid and then join by position, as `BuildRoad`
// joins them: an end within the merge distance of an end of another road in
// the same plan, at the same level, takes that end's place, and failing
// that an end within the merge distance of a road node takes the node's.
// Only exact arithmetic (CLAUDE.md rule 6).

import type { Command, CommandDef } from "../commands";
import { logLength } from "../log";
import { ROAD_BUILD, ROAD_PLANS } from "../roads/balance";
import { roadTypeIndexOf, type HasRoadTypes } from "../roads/types";
import { snapToGrid, type BuildPoint } from "../roads/build";
import type { Section, SegmentEnds } from "../roads/edit";
import { BUILD_LEVELS, LEVELS_SURFACE } from "../roads/levels";
import { LEVEL_GROUND, NETWORK_ROAD } from "../roads/network";
import { NETWORKS_ROAD, nearestNode, roadIndexOf } from "../roads/spatial";
import type { SimState } from "../state";
import { mapSize } from "../terrain/terrain";
import { terrainOf } from "../terrain/cache";
import { recordUndo } from "../undo";
import { applyEdit, journalOf, type PlanEdit } from "./journal";
import {
  FREE_ITEM,
  ITEM_CURVED,
  ITEM_GEOM,
  ITEM_GRID,
  ITEM_REMOVE_BUILDING,
  ITEM_REMOVE_ROAD,
  ITEM_ROAD,
  ITEM_UPGRADE,
  PLAN_ALIVE,
  PLAN_RESERVED,
  freeIds,
  isItem,
  isPlan,
  itemCount,
  nameProblem,
  trimName,
  planItemCount,
  planItems,
  readPlan,
  type PlanState,
} from "./plans";

/** A road a plan proposes, as AddPlanItems carries it. */
export interface PlanRoadInput {
  kind: "road";
  from: BuildPoint;
  to: BuildPoint;
  /** The control point of a curve. Left out for a straight road. */
  control?: BuildPoint;
  /** A road type id from the balance file, such as "avenue". */
  type: string;
  /** The level at its start and at its end, keys of BUILD_LEVELS. Both on the ground if left out. */
  levels?: [string, string];
  /** "road", the only network plans hold until rail joins plan mode in M7. "road" if left out. */
  network?: string;
  /** True for a street of a grid drawn in plan mode, which never demolishes (M4-09). */
  grid?: boolean;
}

/** A stretch of road a plan upgrades or removes, named as `BulldozeRoad` names one (issue 94). */
interface PlanStretchInput {
  segment: number;
  /** Where the segment's ends were when the player picked it. */
  ends: SegmentEnds;
  /** Its road type id when the player picked it. */
  seen: string;
  /** The stretch of it, [0, 1] for the whole, which is what is taken if left out. */
  section?: Section;
}

export interface PlanUpgradeInput extends PlanStretchInput {
  kind: "upgrade";
  /** The road type id it becomes. */
  type: string;
}

export interface PlanRemoveRoadInput extends PlanStretchInput {
  kind: "removeRoad";
}

/** A building a plan removes, as `BulldozeBuilding` names one, with where its lot's segment's ends were. */
export interface PlanRemoveBuildingInput {
  kind: "removeBuilding";
  id: number;
  segment: number;
  side: number;
  place: number;
  builtAt: number;
  ends: SegmentEnds;
}

export type PlanItemInput = PlanRoadInput | PlanUpgradeInput | PlanRemoveRoadInput | PlanRemoveBuildingInput;

/** The plan commands, by name. */
export const PLAN_COMMAND_TYPES: ReadonlySet<string> = new Set(["CreatePlan", "RenamePlan", "DeletePlan", "AddPlanItems", "RemovePlanItems", "SetPlanReserved"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPoint(value: unknown): value is BuildPoint {
  return isRecord(value) && Number.isFinite(value["x"]) && Number.isFinite(value["z"]);
}

/** The largest id or tick an item's refs hold, in an Int32Array. */
const INT32_MAX = 0x7fffffff;

const isWhole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** The name in a payload, trimmed, or why it cannot be a plan's. */
function readName(command: string, payload: Record<string, unknown>): string | { reason: string } {
  const name = payload["name"];
  if (typeof name !== "string") return { reason: `${command} needs a name` };
  const trimmed = trimName(name);
  const problem = nameProblem(trimmed);
  return problem === null ? trimmed : { reason: problem };
}

/** The live plan a payload names, or why it names none. */
function readPlanId(command: string, plans: PlanState, payload: Record<string, unknown>): number | { reason: string } {
  const plan = payload["plan"];
  if (!isWhole(plan)) return { reason: `${command} needs the id of a plan` };
  if (!isPlan(plans, plan)) return { reason: `There is no plan ${plan}` };
  return plan;
}

function payloadOf(command: Command): Record<string, unknown> | null {
  return isRecord(command.payload) ? command.payload : null;
}

// ---- The edits each command makes ----

type EditOf = (state: SimState, command: Command) => PlanEdit | { reason: string };

function createEdit(state: SimState, command: Command): PlanEdit | { reason: string } {
  const payload = payloadOf(command);
  if (payload === null) return { reason: "CreatePlan needs a name" };
  const name = readName("CreatePlan", payload);
  if (typeof name !== "string") return name;
  const plans = state.plans;
  let live = 0;
  for (let id = 0; id < plans.planFlags.length; id++) if (isPlan(plans, id)) live++;
  if (live >= ROAD_PLANS.maxPlans) return { reason: `A city can hold at most ${ROAD_PLANS.maxPlans} plans` };
  const [plan = 0] = freeIds(plans.planFlags.length, (i) => isPlan(plans, i), 1);
  const items = new Map<number, readonly number[]>();
  // A draft from a tool (M5.6-13) comes with its items, so it is stored in one log entry and taken back by one undo.
  const list = payload["items"];
  if (list !== undefined) {
    if (!Array.isArray(list) || list.length === 0) return { reason: "CreatePlan's items must be a list of one or more items" };
    const room = roomFor(plans, 0, list.length);
    if (room !== null) return { reason: room };
    const ids = freeIds(plans.itemPlan.length, (id) => isItem(plans, id), list.length);
    const rows = itemRows(state, plan, list, ids);
    if (typeof rows === "string") return { reason: rows };
    ids.forEach((id, i) => items.set(id, rows[i] ?? FREE_ITEM));
  }
  return { plans: new Map([[plan, { flags: PLAN_ALIVE, name, player: command.playerId }]]), items };
}

/** Why a plan holding `count` items cannot take `adding` more, by the plan's cap and the city's, or null. */
function roomFor(plans: PlanState, count: number, adding: number): string | null {
  if (count + adding > ROAD_PLANS.maxItems) return `A plan can hold at most ${ROAD_PLANS.maxItems} items, and this one would hold ${count + adding}`;
  const total = itemCount(plans);
  if (total + adding > ROAD_PLANS.maxCityItems) return `The city's plans can hold at most ${ROAD_PLANS.maxCityItems} items between them, and they would hold ${total + adding}`;
  return null;
}

/**
 * The rows items `list`, as `AddPlanItems` carries them, are stored as in
 * plan `plan` under ids `ids`, their ends joined to the plan's roads and
 * the network (`joinEnds`), or why one cannot be.
 */
function itemRows(state: SimState, plan: number, list: readonly unknown[], ids: readonly number[]): number[][] | string {
  const size = mapSize(terrainOf(state.seed));
  const rows: number[][] = [];
  for (let i = 0; i < list.length; i++) {
    const row = readItemInput(state.roads, plan, list[i], size);
    if (typeof row === "string") return list.length === 1 ? row : `Item ${i + 1}: ${row}`;
    rows.push(row);
  }
  return joinEnds(state, plan, ids, rows) ?? rows;
}

/**
 * The rows draft items `inputs` would be stored as in a new plan, in
 * order, as a `CreatePlan` that carries them stores them, or why one
 * cannot be. For pricing a draft that is not stored (`rehearseDraft`).
 */
export function draftItemRows(state: SimState, inputs: readonly unknown[]): number[][] | string {
  return itemRows(state, -1, inputs, inputs.map((_, i) => i));
}

function renameEdit(state: SimState, command: Command): PlanEdit | { reason: string } {
  const payload = payloadOf(command);
  if (payload === null) return { reason: "RenamePlan needs the id of a plan and a name" };
  const plan = readPlanId("RenamePlan", state.plans, payload);
  if (typeof plan !== "number") return plan;
  const name = readName("RenamePlan", payload);
  if (typeof name !== "string") return name;
  const row = readPlan(state.plans, plan);
  if (row === null) return { reason: `There is no plan ${plan}` };
  return { plans: new Map([[plan, { ...row, name }]]), items: new Map() };
}

function deleteEdit(state: SimState, command: Command): PlanEdit | { reason: string } {
  const payload = payloadOf(command);
  if (payload === null) return { reason: "DeletePlan needs the id of a plan" };
  const plan = readPlanId("DeletePlan", state.plans, payload);
  if (typeof plan !== "number") return plan;
  const items = new Map<number, readonly number[]>();
  for (const id of planItems(state.plans, plan)) items.set(id, FREE_ITEM);
  return { plans: new Map([[plan, null]]), items };
}

function reserveEdit(state: SimState, command: Command): PlanEdit | { reason: string } {
  const payload = payloadOf(command);
  if (payload === null) return { reason: "SetPlanReserved needs the id of a plan and whether to reserve its corridor" };
  const plan = readPlanId("SetPlanReserved", state.plans, payload);
  if (typeof plan !== "number") return plan;
  const reserved = payload["reserved"];
  if (typeof reserved !== "boolean") return { reason: "SetPlanReserved needs reserved to be true or false" };
  const row = readPlan(state.plans, plan);
  if (row === null) return { reason: `There is no plan ${plan}` };
  if (((row.flags & PLAN_RESERVED) !== 0) === reserved) return { reason: reserved ? `Plan ${plan}'s corridor is reserved already` : `Plan ${plan}'s corridor is not reserved` };
  return { plans: new Map([[plan, { ...row, flags: reserved ? row.flags | PLAN_RESERVED : row.flags & ~PLAN_RESERVED }]]), items: new Map() };
}

function removeItemsEdit(state: SimState, command: Command): PlanEdit | { reason: string } {
  const payload = payloadOf(command);
  if (payload === null) return { reason: "RemovePlanItems needs the id of a plan and a list of its items" };
  const plan = readPlanId("RemovePlanItems", state.plans, payload);
  if (typeof plan !== "number") return plan;
  const list = payload["items"];
  if (!Array.isArray(list) || list.length === 0) return { reason: "RemovePlanItems needs a list of one or more item ids" };
  if (list.length > ROAD_PLANS.maxItems) return { reason: `A plan holds at most ${ROAD_PLANS.maxItems} items` };
  const items = new Map<number, readonly number[]>();
  for (const id of list as unknown[]) {
    if (!isWhole(id)) return { reason: "RemovePlanItems needs whole-number item ids" };
    if (items.has(id)) return { reason: `Item ${id} is named twice` };
    if (!isItem(state.plans, id) || state.plans.itemPlan[id] !== plan) return { reason: `Item ${id} is not in plan ${plan}` };
    items.set(id, FREE_ITEM);
  }
  return { plans: new Map(), items };
}

function addItemsEdit(state: SimState, command: Command): PlanEdit | { reason: string } {
  const payload = payloadOf(command);
  if (payload === null) return { reason: "AddPlanItems needs the id of a plan and a list of items" };
  const plans = state.plans;
  const plan = readPlanId("AddPlanItems", plans, payload);
  if (typeof plan !== "number") return plan;
  const list = payload["items"];
  if (!Array.isArray(list) || list.length === 0) return { reason: "AddPlanItems needs a list of one or more items" };
  const room = roomFor(plans, planItemCount(plans, plan), list.length);
  if (room !== null) return { reason: room };
  const ids = freeIds(plans.itemPlan.length, (id) => isItem(plans, id), list.length);
  const rows = itemRows(state, plan, list, ids);
  if (typeof rows === "string") return { reason: rows };
  const items = new Map<number, readonly number[]>();
  ids.forEach((id, i) => items.set(id, rows[i] ?? FREE_ITEM));
  return { plans: new Map(), items };
}

// ---- Reading items ----

/** Words for a payload item with no kind this build knows. */
const KINDS = "road, upgrade, removeRoad or removeBuilding";

/** The road type index of type id `id`, or null. */
function typeIndex(net: HasRoadTypes, id: unknown): number | null {
  if (typeof id !== "string") return null;
  const index = roadTypeIndexOf(net, id);
  return index < 0 ? null : index;
}

function readEnds(value: unknown): SegmentEnds | null {
  return Array.isArray(value) && value.length === 4 && value.every((v) => Number.isFinite(v)) ? (value as SegmentEnds) : null;
}

/** An item row for payload item `value` of plan `plan`, or why it is not one. */
export function readItemInput(net: HasRoadTypes, plan: number, value: unknown, size: number): number[] | string {
  if (!isRecord(value)) return `each item needs a kind, one of ${KINDS}`;
  const network = value["network"];
  if (network !== undefined && network !== "road") return "Plans hold roads only, until rail joins plan mode";
  const row = Array.from(FREE_ITEM);
  row[0] = plan;
  row[3] = NETWORK_ROAD;
  switch (value["kind"]) {
    case "road":
      return readRoad(net, value, row, size);
    case "upgrade":
    case "removeRoad":
      return readStretch(net, value, row);
    case "removeBuilding":
      return readBuilding(value, row);
    default:
      return `each item needs a kind, one of ${KINDS}`;
  }
}

const GEOM = 8;
const REF = 8 + ITEM_GEOM;

function readRoad(net: HasRoadTypes, value: Record<string, unknown>, row: number[], size: number): number[] | string {
  const { from, to, control, type, levels, grid } = value;
  if (!isPoint(from) || !isPoint(to)) return "A planned road needs a start and an end, each with a finite x and z";
  if (control !== undefined && !isPoint(control)) return "A curved road's control point needs a finite x and z";
  const onMap = (p: BuildPoint) => p.x >= 0 && p.x <= size && p.z >= 0 && p.z <= size;
  if (!onMap(from) || !onMap(to)) return "A planned road runs off the map";
  // A control point within a map width of the map, as BuildRoad takes one (M5 review, #652).
  const curve = control === undefined ? null : { x: snapToGrid(control.x), z: snapToGrid(control.z) };
  if (curve && !(curve.x >= -size && curve.x <= 2 * size && curve.z >= -size && curve.z <= 2 * size)) return "A planned curve's control point is too far off the map";
  const index = typeIndex(net, type);
  if (index === null) return `There is no road type "${String(type)}"`;
  let levelA = LEVEL_GROUND;
  let levelB = LEVEL_GROUND;
  if (levels !== undefined) {
    const need = `A planned road's levels must be two of ${Object.keys(BUILD_LEVELS).join(", ")}`;
    if (!Array.isArray(levels) || levels.length !== 2) return need;
    const [a, b] = levels as unknown[];
    if (typeof a !== "string" || typeof b !== "string" || !Object.hasOwn(BUILD_LEVELS, a) || !Object.hasOwn(BUILD_LEVELS, b)) return need;
    levelA = BUILD_LEVELS[a] ?? LEVEL_GROUND;
    levelB = BUILD_LEVELS[b] ?? LEVEL_GROUND;
  }
  if (grid !== undefined && typeof grid !== "boolean") return "A planned road's grid flag must be true or false";
  const ax = snapToGrid(from.x);
  const az = snapToGrid(from.z);
  const bx = snapToGrid(to.x);
  const bz = snapToGrid(to.z);
  row[1] = ITEM_ROAD;
  row[2] = (grid === true ? ITEM_GRID : 0) | (control !== undefined ? ITEM_CURVED : 0);
  row[4] = index;
  row[6] = levelA;
  row[7] = levelB;
  // A straight road keeps its midpoint as its control point, as a segment does.
  // A curve's control point snapped as BuildRoad snaps it, so the corridor reserved is the curve built and no -0 is stored (#652).
  const cx = curve ? curve.x : (ax + bx) / 2;
  const cz = curve ? curve.z : (az + bz) / 2;
  [ax, az, cx, cz, bx, bz].forEach((v, k) => (row[GEOM + k] = v));
  return row;
}

function readStretch(net: HasRoadTypes, value: Record<string, unknown>, row: number[]): number[] | string {
  const upgrade = value["kind"] === "upgrade";
  const what = upgrade ? "A planned upgrade" : "A planned removal";
  const { segment, seen, section } = value;
  const ends = readEnds(value["ends"]);
  if (!isWhole(segment) || segment > INT32_MAX) return `${what} needs the id of the segment it takes`;
  if (ends === null) return `${what} needs the ends of its segment, as [ax, az, bx, bz]`;
  const seenIndex = typeIndex(net, seen);
  if (seenIndex === null) return `${what} needs the road type its segment had when it was picked`;
  let from = 0;
  let to = 1;
  if (section !== undefined) {
    const need = `${what}'s stretch must be [from, to] with 0 <= from < to <= 1`;
    if (!Array.isArray(section) || section.length !== 2) return need;
    const [f, t] = section as unknown[];
    if (typeof f !== "number" || typeof t !== "number" || !(f >= 0 && f < t && t <= 1)) return need;
    from = f;
    to = t;
  }
  row[1] = upgrade ? ITEM_UPGRADE : ITEM_REMOVE_ROAD;
  if (upgrade) {
    const index = typeIndex(net, value["type"]);
    if (index === null) return `There is no road type "${String(value["type"])}"`;
    row[4] = index;
  }
  row[5] = seenIndex;
  [...ends, from, to].forEach((v, k) => (row[GEOM + k] = v));
  row[REF] = segment;
  return row;
}

function readBuilding(value: Record<string, unknown>, row: number[]): number[] | string {
  const { id, segment, side, place, builtAt } = value;
  const ends = readEnds(value["ends"]);
  if (!isWhole(id) || !isWhole(segment) || (side !== 0 && side !== 1) || !isWhole(place) || !isWhole(builtAt)) {
    return "A planned building removal needs the building's id, its lot's segment, side and place, and the tick it was built on";
  }
  if (ends === null) return "A planned building removal needs the ends of its lot's segment, as [ax, az, bx, bz]";
  if ([id, segment, place, builtAt].some((v) => v > INT32_MAX)) return "A planned building removal names a building there cannot be";
  row[1] = ITEM_REMOVE_BUILDING;
  [...ends, 0, 0].forEach((v, k) => (row[GEOM + k] = v));
  [id, segment, side, place, builtAt].forEach((v, k) => (row[REF + k] = v));
  return row;
}

// ---- Joining planned ends ----

/** A planned road end: where it is, its level, and which item and end it is, for ties. */
interface PlannedEnd {
  x: number;
  z: number;
  level: number;
  order: number;
}

/** Buckets of planned ends by the merge distance square they are in. */
class EndBuckets {
  private readonly size = ROAD_BUILD.mergeDistance;
  private readonly buckets = new Map<number, PlannedEnd[]>();

  private key(cx: number, cz: number): number {
    return cx * 1_000_003 + cz;
  }

  add(end: PlannedEnd): void {
    const key = this.key(Math.floor(end.x / this.size), Math.floor(end.z / this.size));
    const list = this.buckets.get(key);
    if (list) list.push(end);
    else this.buckets.set(key, [end]);
  }

  /** The nearest end within the merge distance of (x, z) at `level`, ties to the lowest `order`, or null. */
  nearest(x: number, z: number, level: number): PlannedEnd | null {
    const r = this.size;
    const cx = Math.floor(x / r);
    const cz = Math.floor(z / r);
    let best: PlannedEnd | null = null;
    let bestD2 = r * r;
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cz - 1; j <= cz + 1; j++) {
        for (const end of this.buckets.get(this.key(i, j)) ?? []) {
          if (end.level !== level) continue;
          const dx = end.x - x;
          const dz = end.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 > bestD2 || (best !== null && d2 === bestD2 && end.order > best.order)) continue;
          best = end;
          bestD2 = d2;
        }
      }
    }
    return best;
  }
}

/**
 * Joins the ends of the new road items `rows`, to take ids `ids`, to the
 * plan's other roads and to the road network by position, in place. Each
 * end in turn, start before end and the items in order, joins the nearest
 * end within the merge distance at its level among the plan's roads and
 * the new ones before it, and failing that the nearest road node within
 * it. Returns why a road would be left with both ends in one place, or
 * null.
 */
function joinEnds(state: SimState, plan: number, ids: readonly number[], rows: number[][]): string | null {
  const plans = state.plans;
  const ends = new EndBuckets();
  for (const id of planItems(plans, plan)) {
    if (plans.itemKind[id] !== ITEM_ROAD) continue;
    const g = id * ITEM_GEOM;
    ends.add({ x: plans.itemGeom[g] ?? 0, z: plans.itemGeom[g + 1] ?? 0, level: plans.itemLevelA[id] ?? 0, order: id * 2 });
    ends.add({ x: plans.itemGeom[g + 4] ?? 0, z: plans.itemGeom[g + 5] ?? 0, level: plans.itemLevelB[id] ?? 0, order: id * 2 + 1 });
  }
  const index = roadIndexOf(state.roads);
  const net = state.roads;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as number[];
    if (row[1] !== ITEM_ROAD) continue;
    const curved = ((row[2] ?? 0) & ITEM_CURVED) !== 0;
    for (const end of [0, 1]) {
      const at = GEOM + end * 4;
      const level = row[6 + end] ?? LEVEL_GROUND;
      const x = row[at] ?? 0;
      const z = row[at + 1] ?? 0;
      const planned = ends.nearest(x, z, level);
      if (planned !== null) {
        row[at] = planned.x;
        row[at + 1] = planned.z;
      } else {
        const node = nearestNode(index, x, z, ROAD_BUILD.mergeDistance, NETWORKS_ROAD, level === LEVEL_GROUND ? LEVELS_SURFACE : 1 << level);
        if (node !== null) {
          row[at] = net.nodeX[node.node] ?? x;
          row[at + 1] = net.nodeZ[node.node] ?? z;
        }
      }
    }
    if (!curved) {
      row[GEOM + 2] = ((row[GEOM] ?? 0) + (row[GEOM + 4] ?? 0)) / 2;
      row[GEOM + 3] = ((row[GEOM + 1] ?? 0) + (row[GEOM + 5] ?? 0)) / 2;
    }
    if (row[GEOM] === row[GEOM + 4] && row[GEOM + 1] === row[GEOM + 5]) return rows.length === 1 ? "A planned road needs two different ends" : `Item ${i + 1}: A planned road needs two different ends`;
    const id = ids[i] ?? 0;
    ends.add({ x: row[GEOM] ?? 0, z: row[GEOM + 1] ?? 0, level: row[6] ?? 0, order: id * 2 });
    ends.add({ x: row[GEOM + 4] ?? 0, z: row[GEOM + 5] ?? 0, level: row[7] ?? 0, order: id * 2 + 1 });
  }
  return null;
}

// ---- The commands ----

/**
 * A plan command from the edit it makes: checked and applied from one
 * reading of its payload, with the rows it changed kept as the sender's
 * newest undo record. Free, so it moves no money.
 */
function planCommand(edit: EditOf): CommandDef {
  const applyIfValid = (state: SimState, command: Command): string | null => {
    const made = edit(state, command);
    if ("reason" in made) return made.reason;
    const after = applyEdit(state.plans, made);
    // The rows as stored, so the journal and the state can never disagree.
    const journal = journalOf(state.plans, made, after);
    state.plans = after;
    recordUndo(state, { playerId: command.playerId, entry: logLength(state), type: command.type, ops: [], zones: new Int32Array(0), spent: 0, took: 0, plan: journal });
    return null;
  };
  return {
    validate: (state, command) => {
      const made = edit(state, command);
      return "reason" in made ? made.reason : null;
    },
    apply: (state, command) => void applyIfValid(state, command),
    applyIfValid,
  };
}

/**
 * A new plan named `payload.name`, made by the sender, its corridor not
 * reserved. With no items, or with `payload.items`, a list as `AddPlanItems`
 * carries, stored in the same log entry and undo record (M5.6-13): how a
 * tool's draft enters state.
 */
export const CreatePlan = planCommand(createEdit);
/** Renames plan `payload.plan` to `payload.name`. */
export const RenamePlan = planCommand(renameEdit);
/** Deletes plan `payload.plan` and every item in it. */
export const DeletePlan = planCommand(deleteEdit);
/** Adds the items in `payload.items` to plan `payload.plan`, as one command (`PlanItemInput`). */
export const AddPlanItems = planCommand(addItemsEdit);
/** Takes the items whose ids are in `payload.items` out of plan `payload.plan`. */
export const RemovePlanItems = planCommand(removeItemsEdit);
/**
 * Reserves plan `payload.plan`'s corridor when `payload.reserved` is true, so
 * nothing new grows on the ground its roads would take, and stops reserving
 * it when false (M5-03, plans/reserve.ts). Free, as reserving is. Refused when
 * the plan is already as asked, so an undo always has something to take back.
 */
export const SetPlanReserved = planCommand(reserveEdit);
