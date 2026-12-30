// Checking and pricing a plan (M5-02, PRD "Plan mode": "The cost panel"
// and "A plan stays live").
//
// `previewPlan` says, for the city as it is now, what a plan or a chosen
// set of its items would cost and which items can still be built. The cost
// panel (#469), the command that builds a plan (#467) and the grid tool all
// read it, so the figure shown is the figure charged.
//
// It rehearses the items on the city's own network with a journal open and
// takes everything back, as the road tools' previews do for one road
// (buildings/bulldoze.ts). The upgrades and road removals go first, since
// they name stretches of roads that exist now, then the roads in the order
// of their ids, so planned roads join each other and the city as they would
// if built. Each item is checked with the function its own command is
// checked with (`planRoad`, `planUpgrade`, `planBulldoze`) on the network
// the items before it have changed, and priced as that command prices it.
// An item the sim would refuse now, or whose road or building is gone, is
// flagged with the reason, taken back and adds nothing to the totals.
//
// Money is checked for the items as a whole, never per item: a plan short
// of money has no item flagged for it, and says how far short it is.
//
// Rehearsing a plan of 200 items on a big city takes a good part of a
// second, far more than a frame, so `rehearsePlan`, what depends on the
// ground, is kept apart from `pricePlan`, which adds the money and takes
// microseconds. A client asks the sim to rehearse (the `rehearsePlan`
// message), keeps the answer with the 500 m chunks it read, and prices it
// on its copy whenever it is shown; it asks again only when a later delta
// changes the plans or one of those chunks (the mirror's `planPreview`).
// Nothing here changes state.

import {
  bulldozeClearIds,
  upgradeCapReason,
  upgradeClearIds,
  filledOf,
  gridClearsReason,
  inTheWay,
  peopleOf,
  roadPrice,
  segmentsAdded,
  type BuildingsInTheWay,
  type FilledIn,
  type PeopleIn,
  type Refusal,
  type RoadPreview,
} from "../buildings/bulldoze";
import { isBuilding } from "../buildings/buildings";
import { buildingChunk, buildingsOnCellsBefore, lotCentres } from "../buildings/where";
import { compensationFor, type Compensation } from "../economy/compensation";
import { creditLeft } from "../economy/loans";
import { available, spendingRefusal } from "../economy/spend";
import { roadUpkeepPerYear } from "../economy/upkeep";
import { grantFor, payloadTypeLock, programFor, roadTypeLock } from "../progression/milestones";
import { ROAD_BUILD, ROAD_PLANS, ROAD_TYPES, ROAD_WIDTH_CLASSES, classWidth } from "../roads/balance";
import { roadTypeOf, type HasRoadTypes } from "../roads/types";
import { buildRoad, planRoad, type BuildRoadPayload } from "../roads/build";
import { SEGMENT_CHANGED, bulldozeRoad, planBulldoze, planSection, planUpgrade, segmentEnds, upgradeRoad, type BulldozeRoadPayload, type SectionCut, type UpgradeRoadPayload } from "../roads/edit";
import { segmentQuad, type Quad } from "../roads/curve";
import { assignTiers } from "../roads/frontage";
import { GRID_BRIDGE, planRoadGrid, type GridPlan, type GridProblem } from "../roads/grid";
import { BUILD_LEVELS, levelCostMultiplier } from "../roads/levels";
import {
  LEVEL_GROUND,
  endJournal,
  isSegment,
  journalMark,
  journalSince,
  reverseOps,
  rewindJournal,
  segmentIdLimit,
  startJournal,
  type NetworkOp,
  type RoadNetwork,
} from "../roads/network";
import type { SimState } from "../state";
import { terrainOf } from "../terrain/cache";
import { stopsLostTo } from "../transit/stops";
import { mapSize, type Terrain } from "../terrain/terrain";
import { draftItemRows, readItemInput, type PlanItemInput } from "./commands";
import { CELL_KEY_STRIDE } from "../zoning/cell-changes";
import { openCellsUnder, syncCells } from "../zoning/cell-index";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "../chunks";
import { ZONING_BALANCE } from "../zoning/balance";
import {
  ITEM_CURVED,
  ITEM_GRID,
  ITEM_REMOVE_BUILDING,
  ITEM_REMOVE_ROAD,
  ITEM_ROAD,
  ITEM_UPGRADE,
  isItem,
  isPlan,
  planItems,
  readItem,
} from "./plans";

/** Where an `ItemRow`'s geometry and refs start. */
const GEOM = 8;
const REF = 8 + 6;

/** What an item is, as words for a reader. */
export type PlanItemKind = "road" | "upgrade" | "removeRoad" | "removeBuilding";

const KIND_NAMES: Readonly<Record<number, PlanItemKind>> = Object.freeze({
  [ITEM_ROAD]: "road",
  [ITEM_UPGRADE]: "upgrade",
  [ITEM_REMOVE_ROAD]: "removeRoad",
  [ITEM_REMOVE_BUILDING]: "removeBuilding",
});

/** Why an upgrade or road removal is flagged when its stretch is gone or has changed. */
export const ITEM_ROAD_GONE = "The road this changes has been removed or changed since it was planned";
/** Why a stretch item is flagged when an earlier item of its plan already changes part of the same stretch (#652). */
export const ITEM_STRETCH_TAKEN = "Another change in this plan already takes part of this stretch of road";
/** Why a building removal is flagged when its building is gone. */
export const ITEM_BUILDING_GONE = "The building this removes has gone, or another stands in its place";

/** One item of a plan as the city is now: buildable, or flagged with the reason. */
export interface PlanItemCheck {
  /** The item's id. */
  id: number;
  kind: PlanItemKind;
  /** Null when it can be built now; why not when it is flagged. A flagged item adds nothing to the totals. */
  reason: string | null;
  /**
   * Whole dollars its own command charges besides compensation: a road's or
   * upgrade's construction, a removal's demolition less its refund. 0 for a
   * building removal, whose price is its compensation, and for a flagged item.
   */
  cost: number;
  /** Plan length it builds, changes or removes, metres. 0 for a building removal and a flagged item. */
  length: number;
  /** The buildings it would take, ascending. A building can be in the way of more than one item. */
  buildings: number[];
}

/** One line of the construction total: the items of one kind, road type and level. */
export interface ConstructionLine {
  kind: "road" | "upgrade" | "removeRoad";
  /** Index into ROAD_TYPES: the type built, the type an upgrade makes, or the type removed. */
  type: number;
  /** LEVEL_GROUND and the rest: the level a road was drawn at, or the level of the road changed or removed. */
  level: number;
  /** Metres. */
  length: number;
  /** Whole dollars. A removal's is its demolition less its refund, which is below zero when the refund is larger. */
  cost: number;
}

/** What the ground says about a plan: everything `pricePlan` needs but the money. */
export interface PlanRehearsal {
  ok: true;
  /** The plan's id. */
  plan: number;
  /** Each item asked about, by ascending id. */
  items: PlanItemCheck[];
  /** By kind, road type and level, in that order. */
  construction: ConstructionLine[];
  /** Every building the buildable items take, ascending. */
  buildings: number[];
  /**
   * Whole dollars a year: the upkeep of the roads the buildable items add
   * less that of the roads they remove or replace, as `segmentUpkeepPerYear`
   * prices each road.
   */
  upkeepChange: number;
  /**
   * The 500 m chunks, ascending, whose roads, cells or buildings the
   * rehearsal read: around every item and every road it changed, and where
   * each building it takes stands. The rehearsal holds while a change
   * touches none of them.
   */
  chunks: number[];
  /**
   * Each item's own ground, four numbers an item, `[minX, minZ, maxX, maxZ]`
   * metres, its geometry widened by how far the rehearsal reads around it.
   * A building that grows or goes outside all of them cannot change the
   * rehearsal (`buildingsMatter`).
   */
  boxes: number[];
  /**
   * The bus stops the buildable items would remove, ascending (M6-03): each
   * on a road they remove or change where no road a stop may stand on runs
   * after them. Empty for a build, which follows its stops once it applies.
   */
  stops: number[];
}

/** A building a plan takes, and what clearing it costs on its own. */
export interface PlanBuilding {
  id: number;
  /** Whole dollars, `compensationFor` this building alone. */
  compensation: number;
  /** The people living there, who would be displaced. */
  residents: number;
  /** The jobs filled there. */
  jobs: number;
}

/** What one cost-sharing program would pay. */
export interface GrantLine {
  /** The program's id in progression.json. */
  program: string;
  name: string;
  share: number;
  /** The construction it shares, whole dollars. */
  shared: number;
  /** What it pays, whole dollars. */
  amount: number;
}

/** The PRD's cost panel for a plan or some of its items, against the city as it is now. */
export interface PlanPreview extends Omit<PlanRehearsal, "construction" | "buildings"> {
  construction: { lines: ConstructionLine[]; total: number };
  /** The buildings in the way, each with its own compensation, and what clearing them all costs. */
  eminentDomain: { buildings: PlanBuilding[]; compensation: Compensation };
  /** What open cost-sharing programs pay. $0 with none open. */
  grants: { lines: GrantLine[]; total: number };
  /** Whole dollars the city pays: construction plus eminent domain less grants. */
  netCost: number;
  /** The treasury now. */
  treasury: number;
  /** What the treasury can pay, down to the overdraft. */
  available: number;
  /** What the city can still borrow: its credit limit less what its open loans owe (M4-11). */
  credit: number;
  /** Whether the treasury, down to the overdraft, covers the net cost. */
  covered: boolean;
  /** How far short it falls, whole dollars. 0 when covered. */
  shortBy: number;
  /** The words a build of these items would be refused with for money, or null. */
  refusal: Refusal;
}

// ---- Items as the commands their kinds are ----

type Row = readonly number[];

const at = (row: Row, k: number): number => row[k] ?? 0;

/** The key of BUILD_LEVELS for `level`, or null. */
function levelKey(level: number): string | null {
  for (const [key, value] of Object.entries(BUILD_LEVELS)) if (value === level) return key;
  return null;
}

/** The `BuildRoad` payload a road item stands for. */
function roadPayload(net: HasRoadTypes, row: Row): BuildRoadPayload {
  const payload: BuildRoadPayload = {
    from: { x: at(row, GEOM), z: at(row, GEOM + 1) },
    to: { x: at(row, GEOM + 4), z: at(row, GEOM + 5) },
    type: roadTypeOf(net, at(row, 4))?.id ?? "",
  };
  if ((at(row, 2) & ITEM_CURVED) !== 0) payload.control = { x: at(row, GEOM + 2), z: at(row, GEOM + 3) };
  const level = at(row, 6);
  const levelTo = at(row, 7);
  if (level !== LEVEL_GROUND) payload.level = levelKey(level) ?? "";
  // A road whose ends differ is a ramp (issue #471).
  if (levelTo !== level) payload.toLevel = levelKey(levelTo) ?? "";
  return payload;
}

/** The `BulldozeRoad` payload a road removal stands for, or what an upgrade names besides its new type. */
function stretchPayload(net: HasRoadTypes, row: Row): BulldozeRoadPayload {
  const from = at(row, GEOM + 4);
  const to = at(row, GEOM + 5);
  const payload: BulldozeRoadPayload = {
    segments: [at(row, REF)],
    ends: [[at(row, GEOM), at(row, GEOM + 1), at(row, GEOM + 2), at(row, GEOM + 3)]],
    types: [roadTypeOf(net, at(row, 5))?.id ?? ""],
  };
  if (from !== 0 || to !== 1) payload.sections = [[from, to]];
  return payload;
}

function upgradePayload(net: HasRoadTypes, row: Row): UpgradeRoadPayload {
  return { ...stretchPayload(net, row), type: roadTypeOf(net, at(row, 4))?.id ?? "" };
}

/** A refusal of an upgrade or removal as a plan item reads it: the stretch it names is gone or changed. */
function stretchReason(reason: string): string {
  return reason === SEGMENT_CHANGED || /^Segment \d+ does not exist$/.test(reason) ? ITEM_ROAD_GONE : reason;
}

/** Whether the building a building removal names still stands as it was named. */
function buildingStands(state: SimState, row: Row): boolean {
  const b = state.buildings;
  const id = at(row, REF);
  return (
    isBuilding(b, id) &&
    b.firstSeg[id] === at(row, REF + 1) &&
    b.firstSide[id] === at(row, REF + 2) &&
    b.firstPlace[id] === at(row, REF + 3) &&
    b.builtAt[id] === at(row, REF + 4)
  );
}

// ---- Chunks ----

/**
 * How far around an item's geometry the rehearsal can read, metres: the
 * widest road's half width, the merge distance a planned end joins within,
 * the shortest road a junction must leave, and a lot's depth, since a
 * building whose cells the road covers can stand that far back.
 */
const READ_MARGIN = Math.max(...ROAD_WIDTH_CLASSES.classes.map((c) => classWidth(c.id))) + ROAD_BUILD.mergeDistance + ROAD_BUILD.minLength + ZONING_BALANCE.zoneDepthCells * ZONING_BALANCE.cellSize;

function addBox(chunks: Set<number>, xs: readonly number[], zs: readonly number[], margin: number): void {
  const cell = (v: number) => Math.min(CHUNKS_PER_SIDE - 1, Math.max(0, Math.floor(v / CHUNK_SIZE)));
  const i0 = cell(Math.min(...xs) - margin);
  const i1 = cell(Math.max(...xs) + margin);
  const j0 = cell(Math.min(...zs) - margin);
  const j1 = cell(Math.max(...zs) + margin);
  for (let cj = j0; cj <= j1; cj++) for (let ci = i0; ci <= i1; ci++) chunks.add(cj * CHUNKS_PER_SIDE + ci);
}

/** The chunks around segment `seg` of `net` as it stands. */
function addSegment(chunks: Set<number>, net: RoadNetwork, seg: number): void {
  if (!isSegment(net, seg)) return;
  const a = net.segA[seg] ?? 0;
  const b = net.segB[seg] ?? 0;
  addBox(chunks, [net.nodeX[a] ?? 0, net.segCX[seg] ?? 0, net.nodeX[b] ?? 0], [net.nodeZ[a] ?? 0, net.segCZ[seg] ?? 0, net.nodeZ[b] ?? 0], READ_MARGIN);
}

/** The chunks around every segment `ops` removed, where it stood. */
function addRemoved(chunks: Set<number>, ops: readonly NetworkOp[]): void {
  for (const op of ops) {
    if (op.op !== "removeSeg") continue;
    addBox(chunks, [op.ax, op.row.cx, op.bx], [op.az, op.row.cz, op.bz], READ_MARGIN);
  }
}

// ---- The rehearsal ----

/** An item to rehearse: its id and its row as `readItem` gives it. */
interface Entry {
  id: number;
  row: Row;
}

/** What one rehearsal of entries found. `stopped` is the place in `entries` of the first flagged item when `whole`, or -1. */
interface Rehearsed {
  boxes: number[];
  checks: Map<number, PlanItemCheck>;
  stopped: number;
  construction: ConstructionLine[];
  buildings: number[];
  upkeepChange: number;
  chunks: number[];
  /** The bus stops the items would remove (M6-03), for a preview only. */
  stops: number[];
}

const STRETCH = (row: Row) => at(row, 1) === ITEM_UPGRADE || at(row, 1) === ITEM_REMOVE_ROAD;

/**
 * Rehearses `entries` on the network of `state` and takes them back, or,
 * with `keep`, leaves them built for the caller, who has the network's
 * journal open and takes them back itself if it must (`BuildPlan`). A kept
 * rehearsal works out neither the chunks nor the upkeep, which only a
 * preview reads, and gives a grid its strips' tiers, which only a build
 * keeps.
 *
 * With `whole`, the entries are one command's, a grid's streets: the first
 * one refused stops the rehearsal, nothing after it is tried, and nothing is
 * cleared; and a grid item is not held back for a building in its way here,
 * since the grid is refused whole for that (`previewBuildRoadGrid`).
 * Without it, each entry stands or falls alone, and a grid item whose own
 * surface would take a building the plan does not remove is flagged
 * (M4-09: a grid never demolishes).
 */
function rehearseEntries(state: SimState, entries: readonly Entry[], whole: boolean, keep = false): Rehearsed {
  const terrain = terrainOf(state.seed);
  const net = state.roads;
  const checks = new Map<number, PlanItemCheck>();
  const chunks = new Set<number>();
  const check = (e: Entry, reason: string | null): PlanItemCheck => {
    const made: PlanItemCheck = { id: e.id, kind: KIND_NAMES[at(e.row, 1)] ?? "road", reason, cost: 0, length: 0, buildings: [] };
    checks.set(e.id, made);
    return made;
  };
  const lines = new Map<string, ConstructionLine>();
  const line = (kind: ConstructionLine["kind"], type: number, level: number, length: number, cost: number) => {
    const key = `${kind}:${type}:${level}`;
    const found = lines.get(key);
    if (found) {
      found.length += length;
      found.cost += cost;
    } else lines.set(key, { kind, type, level, length, cost });
  };

  const boxes: number[] = [];
  for (const e of entries) {
    const row = e.row;
    const road = at(row, 1) === ITEM_ROAD;
    const xs = road ? [at(row, GEOM), at(row, GEOM + 2), at(row, GEOM + 4)] : [at(row, GEOM), at(row, GEOM + 2)];
    const zs = road ? [at(row, GEOM + 1), at(row, GEOM + 3), at(row, GEOM + 5)] : [at(row, GEOM + 1), at(row, GEOM + 3)];
    addBox(chunks, xs, zs, READ_MARGIN);
    boxes.push(Math.min(...xs) - READ_MARGIN, Math.min(...zs) - READ_MARGIN, Math.max(...xs) + READ_MARGIN, Math.max(...zs) + READ_MARGIN);
    if (STRETCH(row)) addSegment(chunks, net, at(row, REF));
  }

  // Everything that reads the building index first, before the network
  // changes under it: the buildings each removal names, and those on each
  // road a removal takes up, as `BulldozeRoad` finds them now.
  const index = syncCells(state);
  const taken = new Set<number>();
  for (const e of entries) {
    if (at(e.row, 1) !== ITEM_REMOVE_BUILDING) continue;
    const made = check(e, buildingStands(state, e.row) ? null : ITEM_BUILDING_GONE);
    if (made.reason === null) {
      made.buildings = [at(e.row, REF)];
      taken.add(at(e.row, REF));
    }
  }
  const removalClears = new Map<number, number[]>();
  for (const e of entries) {
    if (at(e.row, 1) !== ITEM_REMOVE_ROAD) continue;
    const planned = planBulldoze(net, stretchPayload(net, e.row));
    if (planned.ok) removalClears.set(e.id, bulldozeClearIds(state, planned.plan));
  }
  // And the buildings beside each stretch an upgrade changes the width of, as `UpgradeRoad` finds them now (M5.6-05).
  const upgradeClears = new Map<number, number[]>();
  for (const e of entries) {
    if (at(e.row, 1) !== ITEM_UPGRADE) continue;
    const planned = planUpgrade(net, terrain, upgradePayload(net, e.row));
    if (planned.ok) upgradeClears.set(e.id, upgradeClearIds(state, planned.plan));
  }
  const buildingsOn = buildingsOnCellsBefore(state);
  // The grid tool asks on every move and needs neither the upkeep nor the chunks, and a build needs neither.
  const extras = !whole && !keep;
  const upkeepBefore = extras ? roadUpkeepPerYear(net) : 0;

  // Stretches first, then roads, each kind in the order given.
  const order = [...entries.filter((e) => STRETCH(e.row)), ...entries.filter((e) => at(e.row, 1) === ITEM_ROAD)];
  const gridAge: { order?: number } = {};
  const cutRoads: CutRoads = new Map();
  // By build order, the item whose surface a segment is: a road's new
  // segments each take a fresh order, and the pieces of a road an upgrade
  // restyled keep that road's. A grid's items share one order, GRID. A
  // piece of any other road the items split covers only the ground the
  // road covered, which holds no open cell, so it is not looked under.
  const GRID = -1;
  const owner = new Map<number, number>();
  // Each grid item's own segments as it was looked under, the buildings found there, and the journal's length after.
  const gridLooks: { segs: number[]; buildings: number[]; mark: number }[] = [];
  let stopped = -1;
  let covered: number[] = [];
  let upkeepAfter = upkeepBefore;
  let stops: number[] = [];
  if (!keep) startJournal(net);
  try {
    for (const e of order) {
      const row = e.row;
      const kind = at(row, 1);
      const mark = journalMark(net);
      let reason: string | null = null;
      let cost = 0;
      let length = 0;
      let mine: number[] = [];
      const firstOrder = net.segOrderNext;
      const gridOrder = gridAge.order;
      const stepped = stepItem(net, terrain, row, gridAge, cutRoads, (type) => roadTypeLock(state, type));
      if (stepped.reason !== null) reason = stepped.reason;
      else {
        ({ cost, length } = stepped);
        if (kind === ITEM_UPGRADE) {
          // Planned the same before the rehearsal, as a removal is, and held to the same cap as the upgrade tool.
          mine = upgradeClears.get(e.id) ?? [];
          // Flagged over it, its change stays in the rehearsal, as a later item's stretch was cut by it, and a build stops at it.
          reason = upgradeCapReason(mine.length);
          if (reason !== null) mine = [];
          else {
            for (const id of mine) taken.add(id);
            for (const op of journalSince(net, mark)) {
              const o = op.op === "restyle" ? (net.segOrder[op.id] ?? -1) : -1;
              if (o >= 0 && !owner.has(o)) owner.set(o, e.id);
            }
          }
        } else if (kind === ITEM_REMOVE_ROAD) {
          // Planned the same before the rehearsal: an earlier item that changed its stretch would have it refused here.
          mine = removalClears.get(e.id) ?? [];
          for (const id of mine) taken.add(id);
        } else {
          const grid = (at(row, 2) & ITEM_GRID) !== 0;
          if (!grid) for (let o = firstOrder; o < net.segOrderNext; o++) owner.set(o, e.id);
          else if (!whole) {
            // Looked under now, while its own segments are whole: a grid street that would take a building is left out.
            // Only its own: the pieces of a road it splits, which this plan may have drawn or widened over a building, are not its doing.
            const own = segmentsAdded(journalSince(net, mark)).filter((seg) => net.segOrder[seg] === gridAge.order);
            mine = buildingsOn(openCellsUnder(index, net, own), CELL_KEY_STRIDE);
            const blocking = mine.filter((id) => !taken.has(id));
            if (blocking.length > 0) {
              rewindJournal(net, mark);
              // Its order number goes back with it, and the next road may take it.
              if (gridOrder === undefined) delete gridAge.order;
              else gridAge.order = gridOrder;
              reason = gridClearsReason(blocking.length);
              mine = [];
            } else {
              if (gridAge.order !== undefined) owner.set(gridAge.order, GRID);
              gridLooks.push({ segs: own, buildings: mine, mark: journalMark(net) });
            }
          }
        }
        if (reason === null) line(stepped.kind, stepped.type, stepped.level, length, cost);
      }
      const made = check(e, reason);
      if (reason === null) {
        made.cost = cost;
        made.length = length;
        made.buildings = mine;
      } else if (whole) {
        stopped = entries.indexOf(e);
        break;
      }
    }
    if (stopped < 0) {
      const all = journalSince(net, 0);
      const added = segmentsAdded(all);
      if (whole) covered = buildingsOn(openCellsUnder(index, net, added), CELL_KEY_STRIDE);
      else {
        const groups = new Map<number, number[]>();
        for (const seg of added) {
          const item = owner.get(net.segOrder[seg] ?? -1);
          if (item === undefined) continue;
          const list = groups.get(item);
          if (list) list.push(seg);
          else groups.set(item, [seg]);
        }
        const found = new Set<number>();
        const grid = groups.get(GRID);
        if (grid) groups.set(GRID, lookedUnder(gridLooks, all, grid, found));
        for (const [item, segs] of groups) {
          const ids = segs.length > 0 ? buildingsOn(openCellsUnder(index, net, segs), CELL_KEY_STRIDE) : [];
          for (const id of ids) found.add(id);
          const made = checks.get(item);
          // An upgrade's own: the buildings beside a stretch it changes the width of, and those under its wider surface.
          if (item !== GRID && made) made.buildings = [...new Set([...made.buildings, ...ids])].sort((p, q) => p - q);
        }
        covered = [...found];
      }
      if (extras) {
        for (const seg of added) addSegment(chunks, net, seg);
        addRemoved(chunks, all);
        upkeepAfter = roadUpkeepPerYear(net);
        stops = stopsLostTo(state, all);
      }
      // A grid's segments take their strips' tiers from the blocks it makes, as `buildRoadGrid` gives them.
      // Only for a build: nothing a preview gives reads them.
      if (keep && gridAge.order !== undefined) {
        const ours: number[] = [];
        for (let seg = 0; seg < segmentIdLimit(net); seg++) if (isSegment(net, seg) && net.segOrder[seg] === gridAge.order) ours.push(seg);
        assignTiers(net, ours);
      }
    }
  } finally {
    if (!keep) reverseOps(net, endJournal(net));
  }

  const buildings = stopped >= 0 ? [] : [...new Set([...covered, ...taken])].sort((p, q) => p - q);
  for (const id of extras ? buildings : []) {
    const chunk = buildingChunk(state, id);
    if (chunk >= 0) chunks.add(chunk);
  }
  const construction = [...lines.values()].sort((p, q) => kindOrder(p.kind) - kindOrder(q.kind) || p.type - q.type || p.level - q.level);
  return { boxes, checks, stopped, construction, buildings, upkeepChange: upkeepAfter - upkeepBefore, chunks: [...chunks].sort((p, q) => p - q), stops };
}

/**
 * A road that stretch items of one pass have cut, by the segment and ends
 * the items recorded (#652): its shape as they saw it, the cuts made in it
 * since and the stretches already changed, both in that shape's curve
 * parameters. Without it the second item on one road found the segment's
 * ends moved by the first's cut and was flagged as if the city had changed.
 */
interface CutRoad {
  shape: Quad;
  /** Ascending by `u`. */
  cuts: SectionCut[];
  taken: [number, number][];
}
type CutRoads = Map<string, CutRoad>;

const cutKey = (row: Row): string => `${at(row, REF)}:${at(row, GEOM)}:${at(row, GEOM + 1)}:${at(row, GEOM + 2)}:${at(row, GEOM + 3)}`;

/**
 * How far apart, in the road's curve parameter, two marks may be and still be
 * one: a grid step over the chord. The cuts are snapped to the grid and a
 * later item's stretch is not, so a stretch that meets an earlier one at
 * the mark the player saw may begin a few centimetres short of its cut.
 */
function snapSlack(road: CutRoad): number {
  const { ax, az, bx, bz } = road.shape;
  const chord = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az));
  return chord > 0 ? ROAD_BUILD.gridStep / chord : 0;
}

/** The curve parameters of the piece of `road` between the cuts either side of stretch [`from`, `to`]. */
function pieceRange(road: CutRoad, from: number, to: number): [number, number] {
  const slack = snapSlack(road);
  let p0 = 0;
  let p1 = 1;
  for (const c of road.cuts) {
    if (c.u <= from + slack) p0 = c.u;
    else if (c.u >= to - slack) {
      p1 = c.u;
      break;
    }
  }
  return [p0, p1];
}

/**
 * Item `row`, a stretch of a road earlier items of this pass cut, named
 * as it is now: the piece that holds its stretch, that piece's ends, and
 * the stretch in the piece's own curve parameters. A piece of a quadratic
 * curve is the same curve with its parameter scaled, so the stretch lands
 * where the player put it. Refused when an earlier item changed any of it,
 * or the piece is gone.
 */
function carryStretch(net: RoadNetwork, row: Row, road: CutRoad): Row | string {
  const from = at(row, GEOM + 4);
  const to = at(row, GEOM + 5);
  const slack = snapSlack(road);
  if (road.taken.some(([t0, t1]) => from < t1 - slack && to > t0 + slack)) return ITEM_STRETCH_TAKEN;
  if (road.cuts.some((c) => c.u > from + slack && c.u < to - slack)) return ITEM_STRETCH_TAKEN;
  const [p0, p1] = pieceRange(road, from, to);
  const pointAt = (u: number): { x: number; z: number } => {
    if (u === 0) return { x: at(row, GEOM), z: at(row, GEOM + 1) };
    if (u === 1) return { x: at(row, GEOM + 2), z: at(row, GEOM + 3) };
    const c = road.cuts.find((k) => k.u === u);
    return c ? { x: c.x, z: c.z } : { x: NaN, z: NaN };
  };
  const a = pointAt(p0);
  const b = pointAt(p1);
  let piece = -1;
  for (let seg = 0; seg < segmentIdLimit(net) && piece < 0; seg++) {
    if (!isSegment(net, seg)) continue;
    const [ax, az, bx, bz] = segmentEnds(net, seg);
    if (ax === a.x && az === a.z && bx === b.x && bz === b.z) piece = seg;
  }
  if (piece < 0) return ITEM_ROAD_GONE;
  const out = [...row];
  out[REF] = piece;
  [a.x, a.z, b.x, b.z].forEach((v, k) => (out[GEOM + k] = v));
  out[GEOM + 4] = from <= p0 ? 0 : Math.min(1, (from - p0) / (p1 - p0));
  out[GEOM + 5] = to >= p1 ? 1 : Math.max(0, (to - p0) / (p1 - p0));
  return out;
}

/** What one item did to the network: why it was refused, or what it cost and the construction line it goes on. */
type Stepped = { reason: string } | { reason: null; kind: ConstructionLine["kind"]; type: number; level: number; cost: number; length: number };

/**
 * Checks item `row` against `net` as it stands and, when its command would
 * take it, makes the change, as that command does: an upgrade, a road
 * removal, or a road. A grid's streets share `gridAge`, so they take one
 * build order as a grid's do. The one place a plan item is turned into a
 * change of roads, so a rehearsal and a build cannot part.
 */
function stepItem(net: RoadNetwork, terrain: Terrain, given: Row, gridAge: { order?: number }, cutRoads: CutRoads, lock: (type: string) => string | null): Stepped {
  const kind = at(given, 1);
  if (kind === ITEM_UPGRADE || kind === ITEM_REMOVE_ROAD) {
    // A road an earlier item of this pass cut: this item's stretch, on the piece of it that holds it now (#652).
    const key = cutKey(given);
    const earlier = cutRoads.get(key);
    const row = earlier ? carryStretch(net, given, earlier) : given;
    if (typeof row === "string") return { reason: row };
    const seg = at(row, REF);
    // Where the item will cut its segment, read before it does, to carry the items after it on the same road.
    const section = isSegment(net, seg) ? planSection(net, seg, [at(row, GEOM + 4), at(row, GEOM + 5)]) : null;
    const shape = isSegment(net, seg) ? segmentQuad(net, seg) : null;
    const noteCut = (): void => {
      if (typeof section !== "object" || section === null || shape === null) return;
      const road = earlier ?? { shape, cuts: [], taken: [] };
      // The piece's curve parameters as the road the plan saw it: [0, 1] the first time.
      const [p0, p1] = earlier ? pieceRange(earlier, at(given, GEOM + 4), at(given, GEOM + 5)) : [0, 1];
      const along = (u: number) => (u === 0 ? p0 : u === 1 ? p1 : p0 + u * (p1 - p0));
      for (const c of section.cuts) road.cuts.push({ u: along(c.u), x: c.x, z: c.z });
      road.cuts.sort((p, q) => p.u - q.u);
      road.taken.push([along(section.from), along(section.to)]);
      cutRoads.set(key, road);
    };
    // A ramp's line is its dearer end's, as a new road's is.
    const levelA = isSegment(net, seg) ? (net.segLevelA[seg] ?? LEVEL_GROUND) : LEVEL_GROUND;
    const levelB = isSegment(net, seg) ? (net.segLevelB[seg] ?? LEVEL_GROUND) : LEVEL_GROUND;
    const segType = roadTypeOf(net, net.segType[seg] ?? 0) ?? ROAD_TYPES[0];
    const level = segType && levelCostMultiplier(levelB, segType) > levelCostMultiplier(levelA, segType) ? levelB : levelA;
    if (kind === ITEM_UPGRADE) {
      const planned = planUpgrade(net, terrain, upgradePayload(net, row));
      if (!planned.ok) return { reason: stretchReason(planned.reason) };
      // A type locked until its milestone (M5-06).
      const locked = lock(planned.plan.type.id);
      if (locked !== null) return { reason: locked };
      upgradeRoad(net, terrain, planned.plan);
      noteCut();
      return { reason: null, kind: "upgrade", type: planned.plan.type.index, level, cost: planned.plan.cost, length: planned.plan.length };
    }
    const planned = planBulldoze(net, stretchPayload(net, row));
    if (!planned.ok) return { reason: stretchReason(planned.reason) };
    bulldozeRoad(net, terrain, planned.plan);
    noteCut();
    return { reason: null, kind: "removeRoad", type: at(row, 5), level, cost: planned.plan.cost, length: planned.plan.length };
  }
  const row = given;
  const grid = (at(row, 2) & ITEM_GRID) !== 0;
  const planned = planRoad(net, terrain, roadPayload(net, row));
  if (!planned.ok) return { reason: planned.reason };
  const locked = lock(planned.plan.type.id);
  if (locked !== null) return { reason: locked };
  // The links of a grid are dry where they were sampled, but a piece past a junction is sampled elsewhere (roads/grid.ts).
  if (grid && planned.plan.levels.some((l) => l !== LEVEL_GROUND)) return { reason: GRID_BRIDGE };
  buildRoad(net, terrain, planned.plan, grid ? gridAge : undefined);
  // A ramp goes on the line of its dearer end, as the most of its cost is there.
  const { plan } = planned;
  const level = levelCostMultiplier(plan.levelTo, plan.type) > levelCostMultiplier(plan.level, plan.type) ? plan.levelTo : plan.level;
  return { reason: null, kind: "road", type: plan.type.index, level, cost: plan.cost, length: plan.length };
}

/** The ledger lines a build of plan items charges, whole dollars: construction for roads and upgrades, demolition for road removals. */
export interface PlanCharges {
  construction: number;
  demolition: number;
}

/**
 * Builds `entries` on the network of `state` for good, in the order a
 * rehearsal takes them, with the journal the caller opened writing it down.
 * Only after `rehearsePlan` found every one buildable on this network, and
 * after the buildings it found in the way are gone: nothing here reads a
 * building, so each item does what the rehearsal saw it do. Returns what
 * the items cost by ledger line.
 */
export function buildEntries(state: SimState, ids: readonly number[]): PlanCharges {
  const net = state.roads;
  const terrain = terrainOf(state.seed);
  const entries = ids.map((id) => ({ id, row: readItem(state.plans, id) }));
  const order = [...entries.filter((e) => STRETCH(e.row)), ...entries.filter((e) => at(e.row, 1) === ITEM_ROAD)];
  const gridAge: { order?: number } = {};
  const cutRoads: CutRoads = new Map();
  const charges: PlanCharges = { construction: 0, demolition: 0 };
  for (const e of order) {
    const stepped = stepItem(net, terrain, e.row, gridAge, cutRoads, (type) => roadTypeLock(state, type));
    // The rehearsal on this same network took it: a refusal now is a bug, not a player's mistake.
    if (stepped.reason !== null) throw new Error(`Plan item ${e.id} was buildable in the rehearsal and is refused now: ${stepped.reason}`);
    if (stepped.kind === "removeRoad") charges.demolition += stepped.cost;
    else charges.construction += stepped.cost;
  }
  if (gridAge.order !== undefined) {
    const ours: number[] = [];
    for (let seg = 0; seg < segmentIdLimit(net); seg++) if (isSegment(net, seg) && net.segOrder[seg] === gridAge.order) ours.push(seg);
    assignTiers(net, ours);
  }
  return charges;
}

/**
 * The grid segments `segs`, as a rehearsal left them, less those a grid
 * item was looked under as they still are, whose buildings it adds to
 * `found`: nothing in `ops` after the look removed or restyled one of them.
 * A segment's surface follows from its row and its nodes, which do not
 * move, so the cells under it are the ones the look found, and looking
 * again would find the same buildings.
 */
function lookedUnder(looks: readonly { segs: number[]; buildings: number[]; mark: number }[], ops: readonly NetworkOp[], segs: readonly number[], found: Set<number>): number[] {
  const left = new Set(segs);
  for (const look of looks) {
    const own = new Set(look.segs);
    let same = true;
    for (let k = look.mark; k < ops.length && same; k++) {
      const op = ops[k] as NetworkOp;
      if ((op.op === "removeSeg" || op.op === "restyle" || op.op === "addSeg") && own.has(op.id)) same = false;
    }
    if (!same || !look.segs.every((seg) => left.has(seg))) continue;
    for (const seg of look.segs) left.delete(seg);
    for (const id of look.buildings) found.add(id);
  }
  return [...left];
}

const kindOrder = (kind: ConstructionLine["kind"]) => (kind === "road" ? 0 : kind === "upgrade" ? 1 : 2);

// ---- The public functions ----

/**
 * Whether a building in `ids`, which came or went since `rehearsal` was
 * made, could change it: one the rehearsal found in the way, or one whose
 * lot's centre is within an item's box. A client asks the
 * sim again only then, so growth elsewhere in a chunk the plan reads does
 * not. A building no longer standing counts only if it was in the way.
 */
export function buildingsMatter(state: SimState, rehearsal: PlanRehearsal, ids: readonly number[]): boolean {
  if (ids.length === 0) return false;
  const inWay = new Set(rehearsal.buildings);
  const centres = lotCentres(state);
  const boxes = rehearsal.boxes;
  for (const id of ids) {
    if (inWay.has(id)) return true;
    if (!isBuilding(state.buildings, id)) continue;
    const x = centres.x[id] ?? NaN;
    const z = centres.z[id] ?? NaN;
    // The boxes are widened by a lot's depth and more already (READ_MARGIN), so a lot that reaches a covered cell has its centre inside one.
    for (let k = 0; k < boxes.length; k += 4) {
      if (x >= (boxes[k] ?? 0) && z >= (boxes[k + 1] ?? 0) && x <= (boxes[k + 2] ?? 0) && z <= (boxes[k + 3] ?? 0)) return true;
    }
  }
  return false;
}

/** The items of plan `plan` a preview asks about: `items` when given, checked, or every item. */
function entriesOf(state: SimState, plan: number, items?: readonly number[]): Entry[] | string {
  if (!isPlan(state.plans, plan)) return `There is no plan ${plan}`;
  let ids: number[];
  if (items === undefined) ids = planItems(state.plans, plan);
  else {
    const seen = new Set<number>();
    for (const id of items) {
      if (!isItem(state.plans, id) || state.plans.itemPlan[id] !== plan) return `Item ${id} is not in plan ${plan}`;
      if (seen.has(id)) return `Item ${id} is named twice`;
      seen.add(id);
    }
    ids = [...seen].sort((p, q) => p - q);
  }
  return ids.map((id) => ({ id, row: readItem(state.plans, id) }));
}

/**
 * What the ground says about plan `plan`, or the items `items` of it: each
 * item buildable or flagged, construction by kind, road type and level, the
 * buildings in the way, the change in yearly upkeep and the chunks read.
 * Or why the plan or an item cannot be asked about. Changes nothing.
 */
export function rehearsePlan(state: SimState, plan: number, items?: readonly number[]): PlanRehearsal | { ok: false; reason: string } {
  return rehearsal(state, plan, items, false);
}

/**
 * `rehearsePlan` for `BuildPlan`: the items are left built, written into
 * the journal the caller opened on the network, for it to keep or take
 * back. Its `chunks` and `upkeepChange` are left empty, since a build reads
 * neither.
 */
export function rehearseToBuild(state: SimState, plan: number, items?: readonly number[]): PlanRehearsal | { ok: false; reason: string } {
  return rehearsal(state, plan, items, true);
}

function rehearsal(state: SimState, plan: number, items: readonly number[] | undefined, keep: boolean): PlanRehearsal | { ok: false; reason: string } {
  const entries = entriesOf(state, plan, items);
  if (typeof entries === "string") return { ok: false, reason: entries };
  const found = rehearseEntries(state, entries, false, keep);
  return {
    ok: true,
    plan,
    items: entries.map((e) => found.checks.get(e.id) as PlanItemCheck),
    construction: found.construction,
    buildings: found.buildings,
    upkeepChange: found.upkeepChange,
    chunks: found.chunks,
    boxes: found.boxes,
    stops: found.stops,
  };
}

/**
 * `rehearsePlan` for items that are not stored: a tool's draft (M5.6-13).
 * The items, as `AddPlanItems` carries them, are read and their ends joined
 * as a `CreatePlan` carrying them would store them, so the price and the
 * buildings are the ones the stored plan gives. `plan` is -1, and each
 * item's id is its place in `inputs`. Changes nothing.
 */
export function rehearseDraft(state: SimState, inputs: readonly unknown[]): PlanRehearsal | { ok: false; reason: string } {
  if (inputs.length === 0) return { ok: false, reason: "A draft needs one or more items" };
  if (inputs.length > ROAD_PLANS.maxItems) return { ok: false, reason: `A plan can hold at most ${ROAD_PLANS.maxItems} items, and this one would hold ${inputs.length}` };
  const rows = draftItemRows(state, inputs);
  if (typeof rows === "string") return { ok: false, reason: rows };
  const entries = rows.map((row, id) => ({ id, row }));
  const found = rehearseEntries(state, entries, false);
  return {
    ok: true,
    plan: -1,
    items: entries.map((e) => found.checks.get(e.id) as PlanItemCheck),
    construction: found.construction,
    buildings: found.buildings,
    upkeepChange: found.upkeepChange,
    chunks: found.chunks,
    boxes: found.boxes,
    stops: found.stops,
  };
}

/** `rehearseDraft`, priced as `previewPlan` prices a stored plan. */
export function previewDraft(state: SimState, inputs: readonly unknown[], people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): PlanPreview | { ok: false; reason: string } {
  const rehearsal = rehearseDraft(state, inputs);
  return rehearsal.ok ? pricePlan(state, rehearsal, people, filled) : rehearsal;
}

/**
 * A rehearsal priced against the treasury, the credit and the cost-sharing
 * programs of `state` as they are now: each building in the way with its
 * compensation, the grants, the net cost, and whether the treasury down to
 * the overdraft covers it. `people` and `filled` give each building's
 * residents and jobs filled, the sim's own pops unless a client's copy
 * passes the counts its mirror keeps. Cheap: no rehearsal.
 */
export function pricePlan(state: SimState, rehearsal: PlanRehearsal, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): PlanPreview {
  const { construction: lines, buildings: ids, ...rest } = rehearsal;
  const construction = lines.reduce((sum, l) => sum + l.cost, 0);
  const compensation = compensationFor(state, ids, people, filled);
  const buildings = ids.map((id) => {
    const alone = compensationFor(state, [id], people, filled);
    return { id, compensation: alone.total, residents: alone.residents, jobs: alone.jobs };
  });
  const grants = grantLines(state, lines);
  const grantTotal = grants.reduce((sum, g) => sum + g.amount, 0);
  const netCost = construction + compensation.total - grantTotal;
  const left = available(state);
  const refusal = spendingRefusal(state, netCost);
  return {
    ...rest,
    construction: { lines, total: construction },
    eminentDomain: { buildings, compensation },
    grants: { lines: grants, total: grantTotal },
    netCost,
    treasury: state.budget.treasury,
    available: left,
    credit: creditLeft(state),
    covered: refusal === null,
    shortBy: refusal === null ? 0 : netCost - left,
    refusal,
  };
}

/**
 * Why `BuildPlan` refuses to build what `preview` priced, or null when it
 * builds it: the first item flagged, then money the treasury and the
 * overdraft cannot cover. The command checks with this, and the cost
 * panel (#469) shows it, so the two say the same (M5-05).
 */
export function planBuildRefusal(preview: Pick<PlanPreview, "items" | "refusal">): string | null {
  const first = preview.items.find((i) => i.reason !== null);
  if (first) return `Item ${first.id} cannot be built: ${first.reason ?? ""}`;
  return preview.refusal;
}

/** Why `BuildPlan` refuses a plan with nothing in it. */
export function nothingToBuild(plan: number): string {
  return `Plan ${plan} has nothing to build`;
}

/**
 * The share of construction each open cost-sharing program pays: for each
 * line it covers, built or upgraded, its share of the line's cost, floored.
 * A line two programs cover takes the larger share. None open, none.
 */
function grantLines(state: SimState, lines: readonly ConstructionLine[]): GrantLine[] {
  const out = new Map<string, GrantLine>();
  for (const l of lines) {
    if (l.kind === "removeRoad" || l.cost <= 0) continue;
    const best = programFor(state, l.type);
    if (best === null) continue;
    const g = out.get(best.id) ?? { program: best.id, name: best.name, share: best.share, shared: 0, amount: 0 };
    g.shared += l.cost;
    g.amount += grantFor(state, l.type, l.cost);
    out.set(best.id, g);
  }
  return [...out.values()];
}

/**
 * What plan `plan`, or the items `items` of it, would cost against the
 * city as it is now, and which items can still be built: `rehearsePlan`
 * then `pricePlan`. For the cost panel, and what the command that builds a
 * plan checks and charges (#467). Changes nothing.
 */
export function previewPlan(
  state: SimState,
  plan: number,
  items?: readonly number[],
  people: PeopleIn = peopleOf(state),
  filled: FilledIn = filledOf(state),
): PlanPreview | { ok: false; reason: string } {
  const rehearsal = rehearsePlan(state, plan, items);
  return rehearsal.ok ? pricePlan(state, rehearsal, people, filled) : rehearsal;
}

/**
 * Whether plan items `inputs`, as AddPlanItems carries them, would each be
 * accepted on `state` as it is now, built in order: null when they would,
 * or the first that would not and why. For the interchange generator
 * (M5.6-12), which never returns a plan the sim then refuses. Changes nothing.
 */
export function rehearseItemInputs(state: SimState, inputs: readonly PlanItemInput[]): { item: number; reason: string } | null {
  // Read and joined as a CreatePlan carrying them stores them (M5.6-13), so what passes here is what the stored plan builds.
  const size = mapSize(terrainOf(state.seed));
  for (let i = 0; i < inputs.length; i++) {
    const row = readItemInput(state.roads, -1, inputs[i], size);
    if (typeof row === "string") return { item: i, reason: row };
  }
  const rows = draftItemRows(state, inputs);
  if (typeof rows === "string") return { item: 0, reason: rows };
  const entries: Entry[] = rows.map((row, id) => ({ id, row }));
  const found = rehearseEntries(state, entries, false);
  for (const e of entries) {
    const reason = found.checks.get(e.id)?.reason ?? null;
    if (reason !== null) return { item: e.id, reason };
  }
  return null;
}

// ---- The grid tool's preview, as a small plan ----

/**
 * `planRoadGrid` on `state`, with the buildings it would clear, for the
 * grid tool's preview and `BuildRoadGrid`'s check. The grid's links are
 * rehearsed as plan items marked as from a grid, by the code that checks a
 * plan (PRD, "The grid tool's preview becomes a small plan"), and the grid
 * is built whole or refused whole: a link refused stops it, `problem` says
 * which street it was on, and it clears nothing. A grid never demolishes,
 * so one that would clear a building is refused (`gridClearsReason`), and
 * `price` is the grid's cost alone.
 */
export function previewBuildRoadGrid(
  state: SimState,
  payload: unknown,
  people: PeopleIn = peopleOf(state),
  filled: FilledIn = filledOf(state),
): (RoadPreview<GridPlan> & { problem: GridProblem | null }) | { ok: false; reason: string } {
  const lock = payloadTypeLock(state, payload);
  if (lock !== null) return { ok: false, reason: lock };
  const result = planRoadGrid(state.roads, terrainOf(state.seed), payload);
  if (!result.ok) return result;
  const plan = result.plan;
  const entries: Entry[] = [];
  const streetOf: number[] = [];
  plan.streets.forEach((street, s) => {
    for (let k = 1; k < street.points.length; k++) {
      const a = street.points[k - 1] ?? { x: 0, z: 0 };
      const b = street.points[k] ?? { x: 0, z: 0 };
      entries.push({ id: entries.length, row: [-1, ITEM_ROAD, ITEM_GRID, 0, plan.type.index, 0, LEVEL_GROUND, LEVEL_GROUND, a.x, a.z, (a.x + b.x) / 2, (a.z + b.z) / 2, b.x, b.z, 0, 0, 0, 0, 0] });
      streetOf.push(s);
    }
  });
  const found = rehearseEntries(state, entries, true);
  const stopped = found.stopped >= 0 ? (entries[found.stopped] as Entry) : null;
  const problem: GridProblem | null = stopped ? { street: streetOf[stopped.id] ?? 0, reason: found.checks.get(stopped.id)?.reason ?? "" } : null;
  const clears: BuildingsInTheWay = inTheWay(state, found.buildings, people, filled);
  // A grid never demolishes, so it is priced with no clears: one that would take a building is refused for that instead.
  const { price, grant, refusal: money } = roadPrice(state, plan.cost, null, plan.type.index);
  const refusal = clears.ids.length > 0 ? gridClearsReason(clears.ids.length) : money;
  // A grid only adds roads and splits the ones it crosses, which its stops follow, so it removes none (M6-03).
  return { ok: true, plan, clears, price, grant, refusal, problem, stops: [] };
}
