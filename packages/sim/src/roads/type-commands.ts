// The custom road type commands (M5.6-06): CreateRoadType and
// DeleteRoadType. Both are free, both go in the log, and neither is taken
// back by Undo, which is for road changes. A type is never edited: to change
// a road, a player makes a new type and upgrades to it (PRD, "The builder").

import type { Command, CommandDef } from "../commands";
import { ITEM_FIELDS, isItem, trimName } from "../plans/plans";
import { ROAD_KIND_UNLOCKS } from "../progression/balance";
import { lockNote } from "../progression/milestones";
import type { SimState } from "../state";
import type { UndoRecord } from "../undo";
import { KIND_OF_LANE, ROAD_CUSTOM_TYPES, ROAD_TYPES, roadRowProblems } from "./balance";
import { NETWORK_ROAD, isSegment, segmentIdLimit } from "./network";
import { isLane, parseSlot, type Slot } from "./slots";
import {
  CUSTOM_TYPE_BASE,
  CUSTOM_TYPE_PREFIX,
  ROW_SLOTS,
  customTypeCount,
  customTypeRows,
  roadTypeIndexOf,
  withCustomType,
  withoutCustomType,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What `CreateRoadType` would add, or why it cannot. */
function readCreate(state: SimState, command: Command): { name: string; classId: string; slots: Slot[] } | string {
  const payload = command.payload;
  if (!isRecord(payload)) return "CreateRoadType needs a name, a class and a row of slots";
  const rawName = payload["name"];
  if (typeof rawName !== "string") return "CreateRoadType needs a name";
  const name = trimName(rawName);
  if (name === "") return "A road type needs a name";
  if (Array.from(name).length > ROAD_CUSTOM_TYPES.maxNameLength) return `A road type's name can be at most ${ROAD_CUSTOM_TYPES.maxNameLength} characters`;
  const lower = name.toLowerCase();
  const table = state.roads.types;
  if (ROAD_TYPES.some((t) => t.name.toLowerCase() === lower) || customTypeRows(table).some((row) => (table.typeName[row] ?? "").toLowerCase() === lower)) {
    return `There is already a road type called ${name}`;
  }
  const classId = payload["class"];
  if (typeof classId !== "string") return "CreateRoadType needs a width class";
  const spellings = payload["slots"];
  if (!Array.isArray(spellings) || spellings.length === 0) return "CreateRoadType needs a row of slots";
  if (spellings.length > ROW_SLOTS) return `A row holds at most ${ROW_SLOTS} slots`;
  const slots: Slot[] = [];
  for (const spelling of spellings) {
    const slot = typeof spelling === "string" ? parseSlot(spelling) : undefined;
    if (slot === undefined) return `There is no slot ${JSON.stringify(spelling)}`;
    slots.push(slot);
  }
  const problems = roadRowProblems(classId, slots);
  if (problems.length > 0) return `That row of slots is not a road: ${problems.join("; ")}`;
  if (customTypeCount(table) >= ROAD_CUSTOM_TYPES.max) return `A city can hold at most ${ROAD_CUSTOM_TYPES.max} road types of its own`;
  const lane = slots.find(isLane);
  const kind = lane === undefined ? "road" : KIND_OF_LANE[lane.kind];
  // The road builder does not offer the ring lane: a roundabout's rings are the three built-in types (M5.6-11).
  if (kind === "roundabout") return RING_NOT_CUSTOM;
  const unlock = ROAD_KIND_UNLOCKS[kind];
  const lock = unlock === undefined ? null : lockNote(state, unlock);
  if (lock !== null) return lock;
  return { name, classId, slots };
}

/** Why a road of a player's own may not be a roundabout's ring (M5.6-11). */
export const RING_NOT_CUSTOM = "A road of your own cannot be a roundabout ring: build one of the three roundabout types";

/**
 * Makes a road type from a name, a width class and a row of slots, which
 * must make a road (issue 01's row check and issue 02's kind rule). The
 * new type is named `custom:N` in later commands.
 */
export const CreateRoadType: CommandDef = {
  validate: (state, command) => {
    const read = readCreate(state, command);
    return typeof read === "string" ? read : null;
  },
  apply: (state, command) => {
    const read = readCreate(state, command);
    if (typeof read === "string") return;
    state.roads.types = withCustomType(state.roads.types, read.classId, read.slots, read.name).table;
  },
};

/** Whether undo record `record` would rebuild, restyle to, or put back a plan item of type number `index`. */
function recordNamesType(record: UndoRecord, index: number): boolean {
  for (const op of record.ops) {
    if ((op.op === "addSeg" || op.op === "removeSeg") && op.row.network === NETWORK_ROAD && op.row.type === index) return true;
    if (op.op === "restyle" && (op.from === index || op.to === index)) return true;
  }
  const rowsName = (rows: Float64Array) => {
    for (let k = 0; k < rows.length; k += ITEM_FIELDS) if ((rows[k] ?? -1) >= 0 && (rows[k + 4] === index || rows[k + 5] === index)) return true;
    return false;
  };
  if (record.plan && (rowsName(record.plan.before) || rowsName(record.plan.after))) return true;
  return record.built !== undefined && rowsName(record.built.rows);
}

/** What uses type number `index` in `state`: segments, plan items and undo records. */
export function roadTypeUses(state: SimState, index: number): { segments: number; items: number; undo: number } {
  const net = state.roads;
  let segments = 0;
  for (let seg = 0; seg < segmentIdLimit(net); seg++) if (isSegment(net, seg) && net.segNetwork[seg] === NETWORK_ROAD && net.segType[seg] === index) segments++;
  const plans = state.plans;
  let items = 0;
  for (let id = 0; id < plans.itemPlan.length; id++) if (isItem(plans, id) && (plans.itemType[id] === index || plans.itemSeen[id] === index)) items++;
  const undo = state.undo.filter((r) => recordNamesType(r, index)).length;
  return { segments, items, undo };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The custom type number a `DeleteRoadType` names, or why it cannot go. */
function readDelete(state: SimState, command: Command): number | string {
  const payload = command.payload;
  const id = isRecord(payload) ? payload["type"] : undefined;
  if (typeof id !== "string") return "DeleteRoadType needs the id of a road type";
  if (!id.startsWith(CUSTOM_TYPE_PREFIX)) return ROAD_TYPES.some((t) => t.id === id) ? "A built-in road type cannot be deleted" : `There is no road type ${JSON.stringify(id)}`;
  const index = roadTypeIndexOf(state.roads, id);
  if (index < CUSTOM_TYPE_BASE) return `There is no road type ${JSON.stringify(id)}`;
  const uses = roadTypeUses(state, index);
  const name = state.roads.types.typeName[index - CUSTOM_TYPE_BASE] ?? id;
  if (uses.segments > 0 || uses.items > 0) {
    const what = [uses.segments > 0 ? plural(uses.segments, "road segment", "road segments") : "", uses.items > 0 ? plural(uses.items, "plan item", "plan items") : ""].filter(Boolean).join(" and ");
    return `${name} is still used by ${what}`;
  }
  if (uses.undo > 0) return `${name} cannot be deleted while an undo could build a road of it: ${plural(uses.undo, "change", "changes")} in the undo history name it`;
  return index;
}

/** Deletes a custom road type that no road, plan item or undo record uses. Its id is never handed out again. */
export const DeleteRoadType: CommandDef = {
  validate: (state, command) => {
    const read = readDelete(state, command);
    return typeof read === "string" ? read : null;
  },
  apply: (state, command) => {
    const read = readDelete(state, command);
    if (typeof read === "string") return;
    state.roads.types = withoutCustomType(state.roads.types, read);
  },
};
