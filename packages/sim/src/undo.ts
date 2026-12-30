// Undo (issue 14): each player takes back their own road and zoning
// changes, newest first, while the result still makes sense.
//
// Every BuildRoad, BuildRoadGrid, BulldozeRoad, UpgradeRoad and SetJunction that applies leaves an undo
// record: the journal of network changes it made (roads/network.ts), tied to
// its log entry, with the zoning of any road it took away for good
// (zoning/zone-undo.ts). Every ZoneCells leaves one too, holding what each
// cell it painted held before (issue 111). Buildings never come back: the
// road and the zoning do, and the grower builds again. An `Undo` command finds its sender's newest record and runs
// the reverse of each change, last first. A segment or node the command
// removed and left removed is held under its id until then, so it comes back as it was, at
// the same place in its nodes' lists. Built and then undone with nothing in
// between, the network is byte for byte what it was before the build.
//
// The reverse is checked first on a copy of the few rows it touches, so an
// undo is applied whole or refused whole. It is refused when the network has
// moved on in a way it cannot follow: a road it would remove has been
// changed or bulldozed by someone else, another road now joins a junction it
// would remove, or a road it would put back would cross or touch one built
// since, or buildings stand on a road it would remove or on ground a road
// it would put back would take (undo never clears a building, #369). A
// refused undo changes nothing and its record stays at the top of
// the player's history (PRD, "Undo").
//
// A record keeps the money its command moved (M4-03), and the undo moves
// it back on the same line: a road undone is refunded in full, and a
// bulldoze undone takes its refund back. The amount is on the record, not
// read from the log entry it points to, which can page out of live state.
// Upkeep paid in between stays paid. An undo that cannot pay is refused as
// any costing command is (economy/spend.ts).
//
// A plan command (M5-01) leaves a record too, with the plan and item rows it
// changed and no network changes (plans/journal.ts). Its undo puts the rows
// back, and is refused when one is no longer as the command left it. A
// BuildPlan (M5-03) leaves a road command's record with the items it took
// out of its plan (plans/build.ts): its undo takes the roads back, refunds
// each line it charged, and puts the items back in the plan, made again if
// it is gone.
//
// Each player keeps at most `undoSteps` records. Past that the oldest is
// forgotten and the ids it held go on the free list.
//
// `state.undo` is replaced, never changed in place, so a host can tell it
// changed by comparing references.

import type { SimState } from "./state";
import { isIncome, moveMoney, type LedgerLine } from "./economy/budget";
import { spendingRefusal } from "./economy/spend";
import { noteFrontCells } from "./buildings/candidates";
import { noteCellsPainted } from "./zoning/cell-changes";
import { NO_BUILDING, buildingsOnCells, buildingsOnSides, segmentBuildings, sidewalkSidesLost } from "./buildings/where";
import { buildingCount } from "./buildings/buildings";
import { CELL_KEY_STRIDE } from "./zoning/cell-changes";
import { laidOutCells, openCellsTakenBy, readyCells, restoreZones, syncCells, type ReturningSegment } from "./zoning/cell-index";
import { ZONING_BALANCE } from "./zoning/balance";
import { DENSITY_NONE, ZONE_NONE, localIndex } from "./zoning/cells";
import {
  ZONE_UNTOUCHED,
  checkJournals,
  isZoneValue,
  journalCells,
  journalFits,
  readJournals,
  type ZoneValue,
} from "./zoning/zone-undo";
import { ROAD_BUILD, ROAD_LEVELS } from "./roads/balance";
import { heightAlong, type LevelledShape } from "./roads/levels";
import { terrainOf } from "./terrain/cache";
import type { Terrain } from "./terrain/terrain";
import { isTypeNumber, roadTypeOf } from "./roads/types";
import { highwayJunctionBroken, isHighwayRampType, isHighwayType } from "./roads/build";
import { hullBox, isStraight, quadMeetings, quadPoint, quadsMeetAwayFrom, type Quad } from "./roads/curve";
import {
  LEVEL_COUNT,
  halfSpan,
  NETWORK_PATH,
  NETWORK_ROAD,
  NODE_CHOICE,
  NODE_SIGNALS,
  NODE_YIELDS,
  NONE,
  NO_TIER,
  SEG_ALIVE,
  heldByOps,
  isNode,
  isSegment,
  nextSegmentAt,
  readSegment,
  releaseHeld,
  reverseOps,
  sameRow,
  type HeldIds,
  type NetworkOp,
  type RoadNetwork,
  type SegmentRow,
} from "./roads/network";
import { NETWORKS_ALL, roadIndexOf, segmentsInBox } from "./roads/spatial";
import { landmarkSlots } from "./buildings/landmarks";
import { isPlanJournal, planUndoProblem, undoPlanJournal, type PlanJournal } from "./plans/journal";
import { builtUndoProblem, isPlanBuilt, undoBuilt, type PlanBuilt } from "./plans/build";
import { checkStopRow, restoreStops, type StopRow } from "./transit/stops";
import { checkLinePlace, restoreLinePlaces, type LinePlace } from "./transit/lines";

/** What one applied road command needs to be taken back. Plain data. */
export interface UndoRecord {
  /** Who sent the command. Only they can undo it. */
  playerId: string;
  /** Absolute index of the command's log entry. */
  entry: number;
  /** The command type, such as "BuildRoad". */
  type: string;
  /** Every change it made to the network, oldest first. Empty for a ZoneCells. */
  ops: NetworkOp[];
  /**
   * For a road command, the zoning of each segment it took away for good,
   * to give back with the segment. For a ZoneCells, what each cell it
   * painted held before. One flat array of journals: see zoning/zone-undo.ts.
   */
  zones: Int32Array;
  /** For a ZoneCells only: the zone and density it painted. */
  painted?: ZoneValue;
  /**
   * Whole dollars the command moved on its ledger line (`undoLine`), as
   * `moveMoney` takes them: above zero for a charge, below for a bulldoze
   * that paid in. 0 for a ZoneCells, which is free.
   */
  spent: number;
  /**
   * How many buildings the command took (M4-09): a bulldoze's, and a new
   * road's or upgrade's, as its plan found them. Undo refuses a record that
   * took any, since buildings never come back. 0 for a ZoneCells, and for
   * a record from before version 34, which kept no count.
   */
  took: number;
  /**
   * For a ZoneCells that is one part of a stroke too big for one command:
   * the stroke's id, the same on every part. One undo takes back the run of
   * the sender's newest records that share it (M2 review, #147).
   */
  stroke?: number;
  /**
   * For a plan command only (M5-01): the plan and item rows it changed, as
   * they were before and after (plans/journal.ts). Its `ops` and `zones`
   * are empty.
   */
  plan?: PlanJournal;
  /**
   * For a BuildPlan only (M5-03): the items it took out of its plan, the
   * plan's row, and what it charged on the construction and demolition
   * lines, which add up to `spent` (plans/build.ts). Its undo puts the
   * items back.
   */
  built?: PlanBuilt;
  /**
   * For a road command that removed bus stops (M6-03): each as it stood
   * before, ascending by id (transit/stops.ts `followStops`). Its undo puts
   * them back with their ids, which no new stop takes meanwhile.
   */
  stops?: StopRow[];
  /**
   * For a road command that removed stops some bus lines ran through
   * (M6-04): each place one had in a line, ascending by line and index
   * (transit/lines.ts `dropStopsFromLines`). Its undo puts each stop back
   * at its place where the line has room.
   */
  lines?: LinePlace[];
}

/** The command type whose records hold a plan's built items. */
const BUILD_PLAN = "BuildPlan";

/** The command type whose records hold a paint, not road changes. */
const ZONE_CELLS = "ZoneCells";

/** The command types whose records hold plan rows (plans/commands.ts), named here so a loaded record is checked without the commands. */
const PLAN_TYPES: ReadonlySet<string> = new Set(["CreatePlan", "RenamePlan", "DeletePlan", "AddPlanItems", "RemovePlanItems", "SetPlanReserved"]);

/** The ledger line a record of command type `type` moved its money on: demolition for a bulldoze, construction for the rest. */
export function undoLine(type: string): LedgerLine {
  return type === "BulldozeRoad" ? "demolition" : "construction";
}

/**
 * Whole dollars undoing the records at `indices` of `state.undo` takes from
 * the treasury: what each moved, moved back. Below zero when it pays in,
 * as the undo of a build does.
 */
export function undoPrice(state: SimState, indices: readonly number[]): number {
  let price = 0;
  for (const i of indices) {
    const record = state.undo[i];
    if (!record || record.spent === 0) continue;
    // Money back out of the treasury for an income line, back into it for an expense.
    price += isIncome(undoLine(record.type)) ? record.spent : -record.spent;
  }
  return price;
}

/** Most records each player keeps. */
export const UNDO_STEPS = ROAD_BUILD.undoSteps;

const NOTHING = "Nothing to undo";
const SWITCHED = "Cannot undo: someone has changed or removed that junction since";
const CHANGED = "Cannot undo: someone has changed or removed that road since";
const JOINED = "Cannot undo: another road now joins one of its junctions";
const IN_THE_WAY = "Cannot undo: a road built since is in the way";
/** An undo that would put a highway back through a junction another road now joins (M5-06, roads/build.ts `HIGHWAY_SIDE`). */
const HIGHWAY_JOINED = "Cannot undo: a road now joins the highway this would put back, and only a highway or a highway ramp may join a highway along its length";
const ROAD_GONE = "Cannot undo: someone has changed or removed a road those cells are on";
const REZONED = "Cannot undo: someone has rezoned those cells since";
const BUILT_ON = "Cannot undo: buildings now stand on ground that road would take back";
const STANDS_ON = "Cannot undo: buildings stand on that road";
const STANDS_BESIDE = "Cannot undo: buildings stand beside the sidewalk it would take away";

/** The ids a record holds: everything it removed and left removed, which waits for it to come back. */
export function heldBy(record: UndoRecord): HeldIds {
  return heldByOps(record.ops);
}

/** Every id the history holds, for checking a loaded network. */
export function heldIds(history: readonly UndoRecord[]): HeldIds {
  const nodes: number[] = [];
  const segs: number[] = [];
  for (const record of history) {
    const held = heldBy(record);
    nodes.push(...held.nodes);
    segs.push(...held.segs);
  }
  return { nodes, segs };
}

/** Frees what a forgotten record held, in ascending id order. */
function forget(net: RoadNetwork, record: UndoRecord): void {
  const held = heldBy(record);
  const ascending = (a: number, b: number) => a - b;
  releaseHeld(net, [...held.nodes].sort(ascending), [...held.segs].sort(ascending));
}

/**
 * Whether `later`, the next record of its player after `earlier`, is another
 * part of the same stroke: both ZoneCells with one stroke id, painting one
 * zone and density. Parts of one stroke paint cells no other part did, since
 * a part leaves alone cells that already hold what it paints, so they can be
 * taken back in any order (M2 review, #147).
 */
function sameStroke(earlier: UndoRecord, later: UndoRecord): boolean {
  return (
    later.stroke !== undefined &&
    earlier.stroke === later.stroke &&
    earlier.type === ZONE_CELLS &&
    later.type === ZONE_CELLS &&
    earlier.painted?.zone === later.painted?.zone &&
    earlier.painted?.density === later.painted?.density
  );
}

/**
 * `playerId`'s undo steps in `history`, oldest first, each the places of
 * its records, oldest first. A step is one record, or the run of parts of
 * one stroke, at most `UNDO_STEPS` of them, so a client that names one
 * stroke on every command still gets a bounded step (M2 review, #147).
 */
function playerSteps(history: readonly UndoRecord[], playerId: string): number[][] {
  const steps: number[][] = [];
  let last: UndoRecord | undefined;
  for (let i = 0; i < history.length; i++) {
    const record = history[i];
    if (record?.playerId !== playerId) continue;
    const current = steps[steps.length - 1];
    if (current && last && sameStroke(last, record) && current.length < UNDO_STEPS) current.push(i);
    else steps.push([i]);
    last = record;
  }
  return steps;
}

/**
 * Places in `history` of `playerId`'s newest step, newest first: the newest
 * record and, for a part of a stroke, the parts before it. Empty when the
 * player has nothing to undo.
 */
function newestStep(history: readonly UndoRecord[], playerId: string): number[] {
  return [...(playerSteps(history, playerId).at(-1) ?? [])].reverse();
}

/**
 * Adds a record for a command that just applied and forgets the player's
 * oldest steps past `UNDO_STEPS`. The parts of one stroke are one step.
 */
export function recordUndo(state: SimState, record: UndoRecord): void {
  const history = [...state.undo, record];
  const steps = playerSteps(history, record.playerId);
  const over = steps.length - UNDO_STEPS;
  if (over > 0) {
    // Forgets the oldest `over` steps, oldest record first.
    const goneIds = new Set(steps.slice(0, over).flat());
    for (const i of goneIds) forget(state.roads, history[i] as UndoRecord);
    state.undo = history.filter((_, i) => !goneIds.has(i));
    return;
  }
  state.undo = history;
}

/**
 * Whether `playerId`'s next undo reads the cells: it puts back roads its
 * command removed (`takesBuiltGround`), or it removes roads while buildings
 * stand in the city, which could stand on them (`clearsBuildings`).
 */
export function undoReadsCells(state: SimState, playerId: string): boolean {
  const record = state.undo[newestStep(state.undo, playerId)[0] ?? -1];
  if (record === undefined || record.type === ZONE_CELLS) return false;
  if (returningSegments(state.roads, record.ops).back.length > 0) return true;
  return record.ops.some((op) => op.op === "addSeg") && buildingCount(state.buildings) > 0;
}

/** Whether `playerId` has any record to undo, without checking it still applies. */
export function hasUndo(state: SimState, playerId: string): boolean {
  return state.undo.some((r) => r.playerId === playerId);
}

/** Why a record that took `count` buildings cannot be undone. */
export function tookReason(count: number): string {
  return `Can't undo: that change demolished ${count === 1 ? "a building" : `${count} buildings`}, and buildings never come back`;
}

export type UndoPlanResult = { ok: true; index: number; indices: number[] } | { ok: false; reason: string };

/**
 * Checks that `playerId` has something to undo and that its reverse still
 * applies: its newest record, or every part of its newest stroke. `index`
 * is the newest record's place in `state.undo`, `indices` every record's,
 * newest first. Changes nothing.
 */
export function planUndo(state: SimState, playerId: string): UndoPlanResult {
  const indices = newestStep(state.undo, playerId);
  const index = indices[0] ?? -1;
  const record = state.undo[index];
  if (!record) return { ok: false, reason: NOTHING };
  if (record.plan !== undefined) {
    const reason = planUndoProblem(state.plans, record.plan);
    return reason === null ? { ok: true, index, indices } : { ok: false, reason };
  }
  if (record.type !== ZONE_CELLS) {
    if (record.took > 0) return { ok: false, reason: tookReason(record.took) };
    const reason =
      rehearse(state.roads, terrainOf(state.seed), record.ops) ??
      clearsBuildings(state, record.ops) ??
      takesBuiltGround(state, record.ops) ??
      (record.built ? builtUndoProblem(state.plans, record.built) : null) ??
      spendingRefusal(state, undoPrice(state, indices));
    return reason === null ? { ok: true, index, indices } : { ok: false, reason };
  }
  // The parts are taken back one after another, so they must not share a
  // cell: one that does, as when another player's command between two parts
  // changed a cell both painted, would find the cell changed by the time its
  // turn came and be skipped (M2 review, #147). Refused whole instead.
  const seen = new Set<number>();
  for (const i of indices) {
    const reason = checkPaint(state, state.undo[i] as UndoRecord);
    if (reason !== null) return { ok: false, reason };
    if (indices.length === 1) break;
    for (let k = 0; k < backCount; k++) {
      const slot = backSlots[k] ?? 0;
      if (seen.has(slot)) return { ok: false, reason: REZONED };
      seen.add(slot);
    }
  }
  return { ok: true, index, indices };
}

/**
 * Applies a plan from `planUndo`: reverses each record's changes, newest
 * first, moves back the money each moved, and drops them from the history.
 */
export function applyUndo(state: SimState, indices: readonly number[]): void {
  for (const index of indices) {
    const record = state.undo[index];
    if (!record) continue;
    if (record.built) {
      // Back on each line it was charged on (plans/build.ts).
      if (record.built.construction !== 0) moveMoney(state, "construction", -record.built.construction);
      if (record.built.demolition !== 0) moveMoney(state, "demolition", -record.built.demolition);
    } else if (record.spent !== 0) moveMoney(state, undoLine(record.type), -record.spent);
    if (record.plan !== undefined) state.plans = undoPlanJournal(state.plans, record.plan);
    else if (record.type === ZONE_CELLS) unpaint(state, record);
    else {
      // The cells must be laid out for the roads as they are before the
      // roads change back, so the next layout sees the segments come back.
      const zones = record.zones.length > 0;
      if (zones) readyCells(state);
      reverseOps(state.roads, record.ops);
      if (zones) restoreZones(state, record.zones);
      if (record.built) state.plans = undoBuilt(state.plans, record.built);
      // Its road is back, so the stops it took come back with their ids (M6-03).
      if (record.stops) restoreStops(state, record.stops);
      // And into the lines they were taken out of (M6-04).
      if (record.lines) restoreLinePlaces(state, record.lines);
    }
  }
  const gone = new Set(indices);
  state.undo = state.undo.filter((_, i) => !gone.has(i));
}

/**
 * The segments the reverse of `ops` puts back: each one the command
 * removed that it had not added itself first, and each one it changed to
 * another road type, as it was before, which can be wider. With the ids of
 * every segment the command touched, which the reverse removes or changes.
 */
function returningSegments(net: RoadNetwork, ops: readonly NetworkOp[]): { back: ReturningSegment[]; touched: Set<number> } {
  const touched = new Set<number>();
  const back: ReturningSegment[] = [];
  for (const op of ops) {
    if (op.op === "removeSeg" && !touched.has(op.id)) back.push({ id: op.id, row: op.row, ax: op.ax, az: op.az, bx: op.bx, bz: op.bz });
    if (op.op === "restyle" && op.from !== op.to && !touched.has(op.id) && isSegment(net, op.id)) {
      const row = readSegment(net, op.id);
      back.push({ id: op.id, row: { ...row, type: op.from }, ax: net.nodeX[row.a] ?? 0, az: net.nodeZ[row.a] ?? 0, bx: net.nodeX[row.b] ?? 0, bz: net.nodeZ[row.b] ?? 0 });
    }
    if (op.op === "addSeg" || op.op === "removeSeg" || op.op === "restyle") touched.add(op.id);
  }
  return { back, touched };
}

/**
 * Why putting back the roads `ops` removed would take ground buildings now
 * stand on, or null (M2 review, #147). A road that comes back is as old as
 * it was, so its cells win the ground back from any newer road's built
 * since, and its surface blocks what grew under it. With two players that
 * would clear another player's buildings without a word, so the undo is
 * refused instead. Buildings on the segments the undo removes refuse it too
 * (`clearsBuildings`). The cells must be settled: the step holds an Undo while
 * they settle (commands.ts).
 */
function takesBuiltGround(state: SimState, ops: readonly NetworkOp[]): string | null {
  const { back, touched } = returningSegments(state.roads, ops);
  if (back.length === 0) return null;
  const keys = openCellsTakenBy(syncCells(state), back, touched);
  return keys.length > 0 && buildingsOnCells(state, keys, CELL_KEY_STRIDE).length > 0 ? BUILT_ON : null;
}

/**
 * Why taking away the roads `ops` added would clear buildings, or null
 * (#369). Undo never clears a building, as it never brings one back, so an
 * undo is refused while any building, occupied, vacant or abandoned, and
 * whoever's, stands on a segment it would remove. A segment whose ground a
 * road the same undo puts back carries on, as when the undo joins the
 * pieces of a road the command split, keeps its buildings (`columnMover`)
 * and does not count. A piece that comes back wider moves its cells out,
 * and this does not check that ground: see PRD, "An undo that would remove
 * a built road is refused too". Only after `rehearse` passed, so every segment the
 * command added and left is there as it added it. The cells must be
 * settled, as for `takesBuiltGround`.
 */
function clearsBuildings(state: SimState, ops: readonly NetworkOp[]): string | null {
  const net = state.roads;
  // The segments the reverse removes: added by the command and still there.
  const removed: number[] = [];
  const added = new Set<number>();
  for (const op of ops) {
    if (op.op === "addSeg") added.add(op.id);
    else if (op.op === "removeSeg") added.delete(op.id);
  }
  for (const id of added) if (isSegment(net, id)) removed.push(id);
  if (buildingCount(state.buildings) === 0) return null;
  // A restyle taken back that leaves a side without the sidewalk it has now closes that side's cells (#901).
  for (const op of ops) {
    if (op.op !== "restyle" || added.has(op.id) || !isSegment(net, op.id)) continue;
    const now = roadTypeOf(net, net.segType[op.id] ?? 0);
    const back = roadTypeOf(net, op.from);
    if (now === undefined || back === undefined) continue;
    const sides = sidewalkSidesLost(now, back, op.reverse);
    if ((sides[0] || sides[1]) && buildingsOnSides(state, op.id, sides).length > 0) return STANDS_BESIDE;
  }
  if (removed.length === 0) return null;
  const { back } = returningSegments(net, ops);
  const bySeg = segmentBuildings(state);
  for (const id of removed) {
    const cells = bySeg[id];
    if (!cells || !cells.some((b) => b !== NO_BUILDING)) continue;
    if (!carriedOn(readSegment(net, id), back)) return STANDS_ON;
  }
  return null;
}

/**
 * Whether the ground of segment `row` comes back on the segments `back`
 * puts back: together they cover its stretch of its cell anchor, with the
 * same build order, so its cells stay on their anchor cells (`relayout`).
 */
function carriedOn(row: SegmentRow, back: readonly ReturningSegment[]): boolean {
  const a = row.anchor;
  const spans: [number, number][] = [];
  for (const seg of back) {
    const o = seg.row.anchor;
    if (seg.row.order !== row.order || o.ax !== a.ax || o.az !== a.az || o.cx !== a.cx || o.cz !== a.cz || o.bx !== a.bx || o.bz !== a.bz) continue;
    spans.push([Math.min(o.tA, o.tB), Math.max(o.tA, o.tB)]);
  }
  spans.sort((p, q) => p[0] - q[0]);
  let at = Math.min(a.tA, a.tB);
  const end = Math.max(a.tA, a.tB);
  for (const [lo, hi] of spans) {
    if (lo > at) break;
    if (hi > at) at = hi;
  }
  return spans.length > 0 && at >= end;
}

// What an undo of a paint puts back: the slot of each cell and the zone
// and density it gets, gathered while the record is checked. Kept between
// undos, so taking back a stroke at the cap grows no lists (issue #155).
// Not state.
let backSlots = new Int32Array(1 << 12);
let backValues = new Uint8Array(2 << 12);
let backCount = 0;

/** Makes room for `more` cells after the ones gathered. */
function backRoom(more: number): void {
  if (backCount + more <= backSlots.length) return;
  let size = backSlots.length * 2;
  while (size < backCount + more) size *= 2;
  const slots = new Int32Array(size);
  slots.set(backSlots.subarray(0, backCount));
  const values = new Uint8Array(size * 2);
  values.set(backValues.subarray(0, backCount * 2));
  backSlots = slots;
  backValues = values;
}

/**
 * Gathers the slot in `state.cells` of each cell a ZoneCells record
 * changed, and what it held before, into the buffers above. Returns why
 * the record no longer applies, or null: a segment it painted is gone or
 * is not the road it was, or a cell no longer holds what it painted.
 */
function gatherPainted(state: SimState, record: UndoRecord): string | null {
  // The cells laid out for the roads as they are, which can replace `state.cells`.
  const index = laidOutCells(state);
  const cells = state.cells;
  const painted = record.painted ?? { zone: ZONE_NONE, density: DENSITY_NONE };
  const zones = record.zones;
  const depth = ZONING_BALANCE.zoneDepthCells;
  backCount = 0;
  // A landmark's cells are out of the zoning while it stands, so an undo passes over them as a stroke does (M4-13).
  const landmark = landmarkSlots(state, index);
  for (const journal of readJournals(zones)) {
    if (!journalFits(state.roads, journal)) return ROAD_GONE;
    const start = cells.offset[journal.seg] ?? 0;
    const count = (cells.offset[journal.seg + 1] ?? 0) - start;
    if (journalCells(zones, journal) !== count) return ROAD_GONE;
    backRoom(count);
    // The runs in the order they were written: side, depth, place along the road (zoning/zone-undo.ts).
    const places = count / (2 * depth);
    let at = journal.from;
    let left = zones[at] ?? 0;
    for (let side = 0; side < 2; side++) {
      for (let d = 0; d < depth; d++) {
        for (let place = 0; place < places; place++) {
          while (left === 0) {
            at += 3;
            if (at >= journal.to) return ROAD_GONE;
            left = zones[at] ?? 0;
          }
          left--;
          const zone = zones[at + 1] ?? 0;
          if (zone === ZONE_UNTOUCHED) continue;
          const slot = start + localIndex(side, place, d);
          if (landmark.has(slot)) continue;
          if (cells.zone[slot] !== painted.zone || cells.density[slot] !== painted.density) return REZONED;
          backSlots[backCount] = slot;
          backValues[backCount * 2] = zone;
          backValues[backCount * 2 + 1] = zones[at + 2] ?? 0;
          backCount++;
        }
      }
    }
  }
  return null;
}

/** Why a ZoneCells record can no longer be undone, or null. */
function checkPaint(state: SimState, record: UndoRecord): string | null {
  return gatherPainted(state, record);
}

/** Puts back what a ZoneCells record's cells held. Only after `checkPaint` passed. */
function unpaint(state: SimState, record: UndoRecord): void {
  if (gatherPainted(state, record) !== null) return;
  const cells = state.cells;
  for (let i = 0; i < backCount; i++) {
    const slot = backSlots[i] ?? 0;
    cells.zone[slot] = backValues[i * 2] ?? ZONE_NONE;
    cells.density[slot] = backValues[i * 2 + 1] ?? DENSITY_NONE;
  }
  const slots = backSlots.subarray(0, backCount);
  noteCellsPainted(state.roads, cells, slots);
  noteFrontCells(state, slots);
}

/**
 * Runs the reverse of `ops` on an overlay of the rows it touches and returns
 * the first reason it cannot apply, or null.
 */
function rehearse(net: RoadNetwork, terrain: Terrain, ops: readonly NetworkOp[]): string | null {
  // Rows the rehearsal changed: a segment's row, or null once it is gone; a
  // node's position and ground height, or null once it is gone.
  const segs = new Map<number, SegmentRow | null>();
  const nodes = new Map<number, { x: number; z: number; height: number } | null>();
  const segAt = (id: number): SegmentRow | null => {
    if (segs.has(id)) return segs.get(id) ?? null;
    return isSegment(net, id) ? readSegment(net, id) : null;
  };
  const nodeAt = (id: number): { x: number; z: number; height: number } | null => {
    if (nodes.has(id)) return nodes.get(id) ?? null;
    return isNode(net, id) ? { x: net.nodeX[id] ?? 0, z: net.nodeZ[id] ?? 0, height: net.nodeHeight[id] ?? 0 } : null;
  };
  // Whether any segment joins `node` once the rehearsed changes are made. An
  // id in the node's list may since stand for something else, as when a
  // split's piece reused the id of the segment it came from.
  const touches = (node: number): boolean => {
    const ends = (row: SegmentRow | null) => row !== null && (row.a === node || row.b === node);
    for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE; seg = nextSegmentAt(net, seg, node)) {
      if (ends(segAt(seg))) return true;
    }
    for (const row of segs.values()) if (ends(row)) return true;
    return false;
  };
  // Segments the rehearsal puts back: they stood together before, so they
  // are not checked against each other.
  const restored = new Set<number>();
  // Nodes the command added, which the undo takes away.
  const removedNodes = new Set<number>();
  for (const op of ops) if (op.op === "addNode") removedNodes.add(op.id);

  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i] as NetworkOp;
    switch (op.op) {
      case "addNode":
        if (nodeAt(op.id) === null) return CHANGED;
        if (touches(op.id)) return JOINED;
        nodes.set(op.id, null);
        break;
      case "removeNode":
        nodes.set(op.id, { x: op.x, z: op.z, height: op.height });
        break;
      case "addSeg": {
        const row = segAt(op.id);
        if (row === null || !sameRow(row, op.row)) return CHANGED;
        segs.set(op.id, null);
        restored.delete(op.id);
        break;
      }
      case "removeSeg": {
        const a = nodeAt(op.row.a);
        const b = nodeAt(op.row.b);
        if (a === null || b === null) return CHANGED;
        // A node id is reused once its node is gone for good. The road goes
        // back only between the nodes it stood between.
        if (a.x !== op.ax || a.z !== op.az || b.x !== op.bx || b.z !== op.bz) return CHANGED;
        const shape: Quad = { ax: a.x, az: a.z, cx: op.row.cx, cz: op.row.cz, bx: b.x, bz: b.z };
        const levelled = levelledRow(net, op.row, shape, a.height, b.height);
        const other = blocking(net, terrain, levelled, op.row, segAt, restored);
        if (other !== null) {
          // A road that joins a junction this undo would take away gets in
          // the way of what it puts back there: say which.
          return removedNodes.has(other.a) || removedNodes.has(other.b) ? JOINED : IN_THE_WAY;
        }
        segs.set(op.id, op.row);
        restored.add(op.id);
        break;
      }
      case "restyle": {
        const row = segAt(op.id);
        if (row === null || row.type !== op.to) return CHANGED;
        // A split leaves the id on one piece of the road: not the same road.
        if (row.a !== (op.reverse ? op.b : op.a) || row.b !== (op.reverse ? op.a : op.b)) return CHANGED;
        const back = { ...row, type: op.from };
        if (op.reverse) {
          back.a = row.b;
          back.b = row.a;
          back.tierL = row.tierR;
          back.tierR = row.tierL;
        }
        segs.set(op.id, back);
        break;
      }
      case "switch":
        // Only a SetJunction writes one, alone in its record, so the network itself is what the rehearsal has.
        // A node id is reused once its node is gone for good: the same junction stands in the same place.
        if (!isNode(net, op.id) || net.nodeX[op.id] !== op.x || net.nodeZ[op.id] !== op.z || ((net.nodeFlags[op.id] ?? 0) & NODE_CHOICE) !== op.to) return SWITCHED;
        break;
    }
  }
  return highwayProblem(net, segs, segAt);
}

/**
 * Why the roads a rehearsed undo puts back or restyles, `segs`, would break
 * the highway rule at one of their ends, or null (M5-06). Another player may
 * have joined a street to a highway's end since; putting the highway's next
 * segment back would then carry that street on its length.
 */
function highwayProblem(net: RoadNetwork, segs: ReadonlyMap<number, SegmentRow | null>, segAt: (id: number) => SegmentRow | null): string | null {
  const checked = new Set<number>();
  for (const row of segs.values()) {
    if (row === null) continue;
    for (const node of [row.a, row.b]) {
      if (checked.has(node)) continue;
      checked.add(node);
      let highways = 0;
      let others = 0;
      const seen = new Set<number>();
      const count = (id: number) => {
        const r = segAt(id);
        if (seen.has(id) || r === null || (r.a !== node && r.b !== node) || r.network !== NETWORK_ROAD) return;
        seen.add(id);
        if (isHighwayType(net, r.type)) highways++;
        else if (!isHighwayRampType(net, r.type)) others++;
      };
      // The network's own list only for a node that stands now: a node this undo puts back has none, and its
      // stale first link could lead into another node's list. Its roads are all in `segs`.
      if (isNode(net, node)) {
        for (let seg = net.nodeFirstSeg[node] ?? NONE; seg !== NONE && (net.segA[seg] === node || net.segB[seg] === node); seg = nextSegmentAt(net, seg, node)) count(seg);
      }
      for (const id of segs.keys()) count(id);
      if (highwayJunctionBroken(highways, others)) return HIGHWAY_JOINED;
    }
  }
  return null;
}

/** The levelled shape of segment row `row` with plan shape `q`, its end nodes' ground heights `hA` and `hB`. */
function levelledRow(net: RoadNetwork, row: SegmentRow, q: Quad, hA: number, hB: number): LevelledShape {
  return { q, levelA: row.levelA, levelB: row.levelB, hA, hB, length: row.length, grade: roadTypeOf(net, row.type)?.maxSlope ?? 1 };
}

/**
 * A live segment that a segment put back with `mine` between nodes `row.a`
 * and `row.b` would meet anywhere but at a node they share, or null. Two
 * roads whose surfaces are at least `levels.clearance` apart where their
 * shapes cross pass with no junction, as `planRoad` lets them (#938).
 */
function blocking(
  net: RoadNetwork,
  terrain: Terrain,
  mine: LevelledShape,
  row: SegmentRow,
  segAt: (id: number) => SegmentRow | null,
  restored: ReadonlySet<number>,
): SegmentRow | null {
  const shape = mine.q;
  const box = hullBox(shape);
  for (const other of segmentsInBox(roadIndexOf(net), box.minX, box.minZ, box.maxX, box.maxZ, NETWORKS_ALL)) {
    if (restored.has(other)) continue;
    const live = segAt(other);
    if (live === null) continue;
    const shared: { x: number; z: number }[] = [];
    for (const node of [row.a, row.b]) {
      if (live.a === node || live.b === node) shared.push({ x: net.nodeX[node] ?? 0, z: net.nodeZ[node] ?? 0 });
    }
    const otherShape: Quad = {
      ax: net.nodeX[live.a] ?? 0,
      az: net.nodeZ[live.a] ?? 0,
      cx: live.cx,
      cz: live.cz,
      bx: net.nodeX[live.b] ?? 0,
      bz: net.nodeZ[live.b] ?? 0,
    };
    // Two straight segments that share a node meet only there.
    if (shared.length > 0 && isStraight(shape) && isStraight(otherShape)) continue;
    if (!quadsMeetAwayFrom(shape, otherShape, shared)) continue;
    const theirs = levelledRow(net, live, otherShape, net.nodeHeight[live.a] ?? 0, net.nodeHeight[live.b] ?? 0);
    if (!passesClear(terrain, mine, theirs, shared)) return live;
  }
  return null;
}

/** Shared ends closer than this, in metres, are where two roads meet at a node, not a crossing. */
const AT_SHARED = 1e-3;

/**
 * Whether two roads whose shapes meet away from their shared nodes `shared`
 * pass each other with `levels.clearance` between their surfaces at every
 * crossing. Two roads each at one level running along each other pass when
 * the levels differ; one that changes level along another is taken to meet it.
 */
function passesClear(terrain: Terrain, mine: LevelledShape, theirs: LevelledShape, shared: readonly { x: number; z: number }[]): boolean {
  const met = quadMeetings(mine.q, theirs.q);
  if (met.along) {
    const flat = (s: LevelledShape) => s.levelA === s.levelB;
    return flat(mine) && flat(theirs) && mine.levelA !== theirs.levelA;
  }
  const clearance = ROAD_LEVELS.clearance;
  for (const m of met.at) {
    const at = quadPoint(mine.q, m.t);
    if (shared.some((e) => (at.x - e.x) * (at.x - e.x) + (at.z - e.z) * (at.z - e.z) <= AT_SHARED * AT_SHARED)) continue;
    const gap = heightAlong(terrain, mine, m.t) - heightAlong(terrain, theirs, m.u);
    if ((gap < 0 ? -gap : gap) < clearance) return false;
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isId = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const isNumber = (v: unknown) => typeof v === "number";

// A type number in range; that the type exists is checked against the network once both are read (snapshot.ts).
const isRoadType = (v: unknown) => isTypeNumber(v);

function isRow(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!["a", "b", "type", "network", "levelA", "levelB", "flags"].every((k) => isId(value[k]))) return false;
  if (!["cx", "cz", "length"].every((k) => isNumber(value[k]))) return false;
  if (!isId(value["order"])) return false;
  if (![value["tierL"], value["tierR"]].every((t) => isId(t) && (t as number) <= NO_TIER)) return false;
  // The cell anchor, as `checkRoadNetwork` checks a live segment's.
  const anchor = value["anchor"];
  if (!isRecord(anchor)) return false;
  if (!["ax", "az", "cx", "cz", "bx", "bz", "tA", "tB"].every((k) => Number.isFinite(anchor[k]))) return false;
  if (!["tA", "tB"].every((k) => (anchor[k] as number) >= 0 && (anchor[k] as number) <= 1)) return false;
  if ((value["network"] as number) > NETWORK_PATH) return false;
  if ((value["levelA"] as number) >= LEVEL_COUNT || (value["levelB"] as number) >= LEVEL_COUNT) return false;
  if (halfSpan(value["levelA"] as number, value["levelB"] as number)) return false;
  if (value["network"] === NETWORK_ROAD && !isRoadType(value["type"])) return false;
  return value["a"] !== value["b"] && ((value["flags"] as number) & SEG_ALIVE) !== 0;
}

function isOp(value: unknown): boolean {
  if (!isRecord(value) || !isId(value["id"])) return false;
  switch (value["op"]) {
    case "addNode":
      return typeof value["grown"] === "boolean";
    case "removeNode":
      return ["x", "z", "height"].every((k) => isNumber(value[k])) && isId(value["flags"]);
    case "addSeg":
      return typeof value["grown"] === "boolean" && typeof value["fresh"] === "boolean" && isRow(value["row"]);
    case "removeSeg":
      return isRow(value["row"]) && isId(value["atA"]) && isId(value["atB"]) && ["ax", "az", "bx", "bz"].every((k) => isNumber(value[k]));
    case "restyle":
      return isRoadType(value["from"]) && isRoadType(value["to"]) && typeof value["reverse"] === "boolean" && isId(value["a"]) && isId(value["b"]);
    case "switch":
      return [value["from"], value["to"]].every((c) => c === 0 || c === NODE_SIGNALS || c === NODE_YIELDS) && isNumber(value["x"]) && isNumber(value["z"]);
    default:
      return false;
  }
}

function isRecordZones(record: Record<string, unknown>): boolean {
  const zones = record["zones"];
  if (!Number.isSafeInteger(record["spent"]) || (record["type"] === ZONE_CELLS && record["spent"] !== 0)) return false;
  const took = record["took"];
  if (!Number.isSafeInteger(took) || (took as number) < 0 || (record["type"] === ZONE_CELLS && took !== 0)) return false;
  const plan = record["plan"];
  if (PLAN_TYPES.has(record["type"] as string)) {
    return isPlanJournal(plan) && record["spent"] === 0 && took === 0 && record["painted"] === undefined && record["stroke"] === undefined && (record["ops"] as unknown[]).length === 0 && zones instanceof Int32Array && zones.length === 0;
  }
  if (plan !== undefined) return false;
  const built = record["built"];
  if ((record["type"] === BUILD_PLAN) !== (built !== undefined)) return false;
  if (built !== undefined && !isPlanBuilt(built, record["spent"])) return false;
  if (record["type"] !== ZONE_CELLS) return record["painted"] === undefined && record["stroke"] === undefined && checkJournals(zones, false);
  const painted = record["painted"];
  if (!isRecord(painted) || !isZoneValue(painted["zone"], painted["density"])) return false;
  const stroke = record["stroke"];
  if (stroke !== undefined && !isId(stroke)) return false;
  return (record["ops"] as unknown[]).length === 0 && checkJournals(zones, true);
}

/** Why `value` is not an undo history, or null if it is. For loading a save. */
export function checkUndoHistory(value: unknown): string | null {
  if (!Array.isArray(value)) return "it is not a list";
  for (let i = 0; i < value.length; i++) {
    const record: unknown = value[i];
    if (
      !isRecord(record) ||
      typeof record["playerId"] !== "string" ||
      !isId(record["entry"]) ||
      typeof record["type"] !== "string" ||
      !Array.isArray(record["ops"]) ||
      !record["ops"].every(isOp) ||
      !isRecordZones(record)
    ) {
      return `record ${i} is malformed`;
    }
    const stops = record["stops"];
    if (stops !== undefined) {
      if (!Array.isArray(stops) || record["type"] === ZONE_CELLS || PLAN_TYPES.has(record["type"] as string)) return `record ${i} keeps stops it cannot`;
      for (const row of stops) {
        const problem = checkStopRow(row);
        if (problem !== null) return `record ${i}: ${problem}`;
      }
    }
    const places = record["lines"];
    if (places !== undefined) {
      if (!Array.isArray(places) || !Array.isArray(stops)) return `record ${i} keeps line places it cannot`;
      const kept = new Set((stops as StopRow[]).map((row) => row.id));
      for (const place of places) {
        const problem = checkLinePlace(place);
        if (problem !== null) return `record ${i}: ${problem}`;
        if (!kept.has((place as LinePlace).stop)) return `record ${i} keeps a line place for a stop it does not keep`;
      }
    }
  }
  const ids = new Set<number>();
  for (const record of value as UndoRecord[]) {
    for (const row of record.stops ?? []) {
      if (ids.has(row.id)) return `two records keep stop ${row.id}`;
      ids.add(row.id);
    }
  }
  return null;
}

/**
 * How the undo history changed between two deltas (issue #155). The
 * history only changes by records added at the end and records dropped
 * from anywhere, and a record is never changed in place, so a copy that
 * held the history before needs only which of its records stay and the
 * new ones. Sending the whole history instead cost a host megabytes a
 * stroke once it held fifty strokes at the cap.
 */
export interface UndoDelta {
  /** Places in the history before of the records still in it, ascending. They come first, in this order. */
  kept: Int32Array;
  /** The records new since, after those, oldest first. */
  added: UndoRecord[];
}

/**
 * The change from history `before` to history `after`, by record identity:
 * the longest run at the start of `after` of records from `before`, in
 * their order there, and everything after that as new.
 */
export function diffUndo(before: readonly UndoRecord[], after: readonly UndoRecord[]): UndoDelta {
  const place = new Map<UndoRecord, number>();
  for (let i = 0; i < before.length; i++) place.set(before[i] as UndoRecord, i);
  const kept: number[] = [];
  let i = 0;
  for (; i < after.length; i++) {
    const at = place.get(after[i] as UndoRecord);
    if (at === undefined || (kept.length > 0 && at <= (kept[kept.length - 1] ?? -1))) break;
    kept.push(at);
  }
  return { kept: Int32Array.from(kept), added: after.slice(i) };
}

/** The history `delta` gives from `before`, or why it cannot belong to it. */
export function applyUndoDelta(before: readonly UndoRecord[], delta: UndoDelta): UndoRecord[] | string {
  const { kept, added } = delta;
  if (!(kept instanceof Int32Array) || !Array.isArray(added)) return "the undo delta is not a list of kept places and added records";
  const out: UndoRecord[] = [];
  for (let i = 0; i < kept.length; i++) {
    const at = kept[i] ?? -1;
    if (at < 0 || at >= before.length || (i > 0 && at <= (kept[i - 1] ?? -1))) return "the undo delta keeps a record the copy does not have";
    out.push(before[at] as UndoRecord);
  }
  for (const record of added) out.push(record);
  return out;
}
