// Clearing buildings (M2-11, PRD "Rezoning"): the `BulldozeBuilding`
// command, and what a road command would clear, for the tools' previews.
//
// A building id alone can name a different building a tick later, since ids
// are reused from a free list (issue 94 found the same with segment ids).
// So the command names each building by its id, its lot's first cell and
// the tick it was built on, as the player saw them, and refuses the whole
// command when any no longer match. The tick matters when the grower builds
// again on the lot it was cleared from: the new building can take the freed
// id and the same first cell (M2 review, #147). A cleared lot is free at once, and the grower may build on it
// under the cells' current zoning. Clearing is charged at the eminent
// domain price (economy/compensation.ts, M4-09).
//
// The previews give a road command's plan, the buildings it would clear
// with their compensation (M4-09), `price`, what the command charges: the
// plan's `cost` plus the compensation, and `refusal`: why the treasury
// cannot pay it, or null (M4-03). A refused plan is still a plan, so the
// tools can show its price and the reason together. The commands call the
// same functions, so the price shown is the price charged.

import { chargeCompensation, compensationFor, type Compensation } from "../economy/compensation";
import { spendingRefusal } from "../economy/spend";
import { grantFor, payloadTypeLock } from "../progression/milestones";
import { bulldozeRoad, planBulldoze, planUpgrade, upgradeRoad, type BulldozePlan, type UpgradePlan } from "../roads/edit";
import { buildRoad, planRoad, type BuildRoadPayload, type RoadPlan } from "../roads/build";
import { PAIR_SIDES, parallelPair } from "../roads/pair";
import type { RoadType } from "../roads/balance";
import { buildRoadGrid, gridProblemReason, type GridPlan, type GridProblem } from "../roads/grid";
import { endJournal, journalMark, journalOpen, journalSince, readSegment, reverseOps, rewindJournal, startJournal, type NetworkOp, type RoadNetwork } from "../roads/network";
import { roadTypeOf } from "../roads/types";
import type { SimState } from "../state";
import { STOPS_BALANCE, hasStops, stopNear, stopOnAny, stopsLostTo } from "../transit/stops";
import { terrainOf } from "../terrain/cache";
import { CELL_KEY_STRIDE } from "../zoning/cell-changes";
import { newCellsOf, openCellsTakenBy, openCellsUnder, syncCells, type CellIndex, type ReturningSegment } from "../zoning/cell-index";
import { BUILDINGS_BALANCE } from "./balance";
import { popIndexOf } from "../pops/where";
import { isBuilding, removeBuildings, type BuildingState } from "./buildings";
import { buildingsOnCells, buildingsOnCellsBefore, buildingsOnSegments, buildingsOnSides, buildingsOnStretch, sidewalkSidesLost } from "./where";

/** One building a `BulldozeBuilding` names, as the player saw it: its id, its lot's first cell and the tick it was built on. */
export interface BuildingSeen {
  id: number;
  segment: number;
  side: number;
  place: number;
  builtAt: number;
}

/** Building `id` of `b` as a `BulldozeBuilding` names it, or null when no building has that id. */
export function seeBuilding(b: BuildingState, id: number): BuildingSeen | null {
  if (!isBuilding(b, id)) return null;
  return { id, segment: b.firstSeg[id] ?? 0, side: b.firstSide[id] ?? 0, place: b.firstPlace[id] ?? 0, builtAt: b.builtAt[id] ?? 0 };
}

/** What a `BulldozeBuilding` command carries besides the player id. */
export interface BulldozeBuildingPayload {
  buildings: BuildingSeen[];
}

/** Words for a building that is not what the sender saw: removed, or its id handed to another building. */
export const BUILDING_CHANGED = "This building changed after you picked it, so nothing was done";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The people living in building `id`. The sim reads its own pops
 * (`buildingPeople`); a client's copy holds no pop rows, so it passes the
 * people its mirror keeps for each building (M3-05).
 */
export type PeopleIn = (id: number) => number;

/** The sim's own `PeopleIn`: the pop index read once, so a plan over thousands of buildings looks it up once. */
export function peopleOf(state: SimState): PeopleIn {
  const people = popIndexOf(state).people;
  return (id) => people[id] ?? 0;
}

/**
 * The jobs filled in building `id`, as `PeopleIn` gives its residents: the
 * sim's from its pops (`jobsFilled`), a client's copy from its mirror.
 */
export type FilledIn = PeopleIn;

/** The sim's own `FilledIn`. */
export function filledOf(state: SimState): FilledIn {
  const filled = popIndexOf(state).filled;
  return (id) => filled[id] ?? 0;
}

/**
 * The building ids a `BulldozeBuilding` payload names, ascending, the
 * people living in them, who would be displaced (M3-12), what clearing
 * them costs (M4-09), and why the treasury cannot pay it, or null; or the
 * reason it cannot apply to `state` at all. Changes nothing.
 */
export function planBulldozeBuildings(
  state: SimState,
  payload: unknown,
  people: PeopleIn = peopleOf(state),
  filled: FilledIn = filledOf(state),
): { ok: true; ids: number[]; residents: number; compensation: Compensation; refusal: Refusal } | { ok: false; reason: string } {
  const need = "BulldozeBuilding needs a list of buildings, each { id, segment, side, place, builtAt }";
  if (!isRecord(payload) || !Array.isArray(payload["buildings"]) || payload["buildings"].length === 0) return { ok: false, reason: need };
  const list = payload["buildings"] as unknown[];
  const most = BUILDINGS_BALANCE.bulldozeMaxBuildings;
  if (list.length > most) return { ok: false, reason: `BulldozeBuilding takes at most ${most} buildings at once, and this names ${list.length}` };
  const b = state.buildings;
  // By building id, 1 once named. Only a live building gets this far, so
  // its id is within the rows: a list naming one twice has passed it once.
  const named = new Uint8Array(b.flags.length);
  const ids: number[] = [];
  for (const item of list) {
    if (!isRecord(item)) return { ok: false, reason: need };
    const { id, segment, side, place, builtAt } = item;
    if (![id, segment, side, place, builtAt].every((v) => Number.isSafeInteger(v))) return { ok: false, reason: need };
    const i = id as number;
    if (!isBuilding(b, i)) return { ok: false, reason: BUILDING_CHANGED };
    if (named[i] === 1) return { ok: false, reason: `Building ${id} is named twice` };
    named[i] = 1;
    ids.push(i);
    if (b.firstSeg[i] !== segment || b.firstSide[i] !== side || b.firstPlace[i] !== place || b.builtAt[i] !== builtAt) {
      return { ok: false, reason: BUILDING_CHANGED };
    }
  }
  const sorted = ids.sort((p, q) => p - q);
  let residents = 0;
  for (const id of sorted) residents += people(id);
  const compensation = compensationFor(state, sorted, people, filled);
  return { ok: true, ids: sorted, residents, compensation, refusal: spendingRefusal(state, compensation.total) };
}

/**
 * Charges what clearing `ids` costs, `compensation` as a plan priced it, on
 * the compensation line, and records each occupied one for `playerId`
 * (economy/compensation.ts). The commands call it before the buildings or
 * the road under them go, while their pops and lots are as the plan saw them.
 */
export function chargeClears(state: SimState, playerId: string, clears: Pick<BuildingsInTheWay, "ids" | "compensation">): void {
  chargeCompensation(state, playerId, clears.ids, clears.compensation, peopleOf(state), filledOf(state));
}

/** Removes the buildings a plan named, in ascending id order. */
export function bulldozeBuildings(state: SimState, ids: readonly number[]): void {
  removeBuildings(state, ids);
}

/** The buildings a road command would clear, for a preview. */
export interface BuildingsInTheWay {
  /** Building ids, ascending. */
  ids: number[];
  /** The people living in them, added up: the residents who would be displaced (M3-12), not the room the buildings hold. */
  residents: number;
  /** What clearing them costs, which the command charges on the compensation line (M4-09). */
  compensation: Compensation;
}

/** `ids`, ascending, as buildings in the way: their residents added up and what clearing them costs. */
export function inTheWay(state: SimState, ids: number[], people: PeopleIn, filled: FilledIn): BuildingsInTheWay {
  let residents = 0;
  for (const id of ids) residents += people(id);
  return { ids, residents, compensation: compensationFor(state, ids, people, filled) };
}

/**
 * The buildings that stand on the cells of the segments a bulldoze removes,
 * or of the stretch of each it cuts out. Their cells go with the road, so
 * the command removes them at once.
 */
export function bulldozeClears(state: SimState, plan: BulldozePlan, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): BuildingsInTheWay {
  return inTheWay(state, bulldozeClearIds(state, plan), people, filled);
}

/** The ids of the buildings `bulldozeClears` finds, ascending, without their price. */
export function bulldozeClearIds(state: SimState, plan: BulldozePlan): number[] {
  const cut = new Set(plan.sections.map((s) => s.seg));
  const ids = new Set(buildingsOnSegments(state, plan.segments.filter((seg) => !cut.has(seg))));
  for (const s of plan.sections) for (const id of buildingsOnStretch(state, s.seg, s.from, s.to)) ids.add(id);
  return [...ids].sort((p, q) => p - q);
}

/**
 * Builds on `net` with its journal open, hands `read` the segments the
 * build added, ascending, with the cell index as it was before the build,
 * and takes the build back. `read` must not sync the index, so once the
 * network is as it was the index has never seen the change. Inside a
 * journal a caller opened, as `BuildPlan`'s rehearsal is, it writes into
 * that one and rewinds it to where it found it. That journal must hold
 * nothing yet: the index is synced first, and must not see a change the
 * caller may still take back.
 */
function rehearse<T>(state: SimState, build: (net: RoadNetwork) => boolean, read: (index: CellIndex, added: number[], ops: readonly NetworkOp[]) => T, none: T): T {
  const index = syncCells(state);
  const net = state.roads;
  if (journalOpen(net)) {
    const mark = journalMark(net);
    if (mark !== 0) throw new Error("rehearse: the open journal already holds changes");
    try {
      if (!build(net)) return none;
      const ops = journalSince(net, mark);
      return read(index, segmentsAdded(ops), ops);
    } finally {
      rewindJournal(net, mark);
    }
  }
  startJournal(net);
  let ops: NetworkOp[] | null = null;
  try {
    if (!build(net)) return none;
    ops = endJournal(net);
    return read(index, segmentsAdded(ops), ops);
  } finally {
    reverseOps(net, ops ?? endJournal(net));
  }
}

/**
 * The segments a journal added or restyled and left standing, ascending:
 * the ones whose surface may cover ground. A restyled segment counts, as an
 * upgrade's wider surface covers ground its old one did not.
 */
export function segmentsAdded(ops: readonly NetworkOp[]): number[] {
  const added = new Set<number>();
  for (const op of ops) {
    if (op.op === "addSeg" || op.op === "restyle") added.add(op.id);
    else if (op.op === "removeSeg") added.delete(op.id);
  }
  return [...added].sort((p, q) => p - q);
}

/** The points a road payload names, its ends and control point, for `stopNear`. */
function roadPoints(payload: unknown): { x: number; z: number }[] {
  const p = payload as { from?: unknown; to?: unknown; control?: unknown } | null;
  const out: { x: number; z: number }[] = [];
  for (const point of [p?.from, p?.to, p?.control]) {
    const q = point as { x?: unknown; z?: unknown } | undefined;
    if (q && typeof q.x === "number" && typeof q.z === "number" && Number.isFinite(q.x) && Number.isFinite(q.z)) out.push({ x: q.x, z: q.z });
  }
  return out;
}

/**
 * The bus stops a change of roads would remove, ascending (M6-03,
 * `stopsLostTo`): rehearsed, so only for a tool's tag. None, with no
 * rehearsal, in a city with no stops, or when `count` is false, as for a
 * command, whose stops are followed once it applies.
 */
function stopsLostBy(state: SimState, count: boolean, build: (net: RoadNetwork) => boolean): number[] {
  if (!count || !hasStops(state.stops)) return [];
  return rehearse(state, build, (_index, _added, ops) => stopsLostTo(state, ops), []);
}

/** The open cells the new segments' surfaces would cover, by key. */
function cellsCoveredBy(state: SimState, build: (net: RoadNetwork) => boolean): number[] {
  return rehearse(state, build, (index, added) => openCellsUnder(index, state.roads, added), []);
}

/** What a road or grid would do to the ground: the buildings it would clear and the cells it would open. */
export interface RoadEffects {
  clears: BuildingsInTheWay;
  /** The open cells on its own new segments, eight corner numbers a cell (`newCellsOf`). */
  cells: Float64Array;
}

/**
 * The buildings a build would clear and the cells it would open, from one
 * rehearsal. The pieces of a road it splits keep their cells, so only
 * segments with a new build order bring cells.
 */
function effectsOf(state: SimState, build: (net: RoadNetwork) => boolean, people: PeopleIn, filled: FilledIn): RoadEffects {
  const firstNew = state.roads.segOrderNext;
  const { lost, cells } = rehearse(
    state,
    build,
    (index, added) => {
      const net = state.roads;
      const lost = openCellsUnder(index, net, added);
      return { lost, cells: newCellsOf(index, net, added.filter((id) => (net.segOrder[id] ?? 0) >= firstNew), new Set(lost)) };
    },
    { lost: [] as number[], cells: new Float64Array(0) },
  );
  // Asked once the build is taken back: the building index follows the cell index, which must not see the rehearsal.
  return { clears: inTheWay(state, buildingsOnCells(state, lost, CELL_KEY_STRIDE), people, filled), cells };
}

/**
 * The buildings a new road would clear, as `roadClears` finds them, and
 * the cells it would bring that a player could zone: open, on its own
 * segments. For the road tool's preview, so the player sees the lots a
 * road makes before building it.
 */
export function roadEffects(state: SimState, plan: RoadPlan, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): RoadEffects {
  const terrain = terrainOf(state.seed);
  return effectsOf(
    state,
    (net) => {
      buildRoad(net, terrain, plan);
      return true;
    },
    people,
    filled,
  );
}

/** As `roadEffects`, for every street of a grid. Nothing for a grid a street of which is refused. */
export function gridEffects(state: SimState, plan: GridPlan, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): RoadEffects {
  const terrain = terrainOf(state.seed);
  return effectsOf(state, (net) => buildRoadGrid(net, terrain, plan) === null, people, filled);
}

/**
 * The buildings a new road would clear: the ones with a cell under its
 * surface. The command finds the same once the cells settle (upkeep.ts).
 * The pieces of a road it splits keep their cells, and the buildings on
 * them stand.
 */
export function roadClears(state: SimState, plan: RoadPlan, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): BuildingsInTheWay {
  const terrain = terrainOf(state.seed);
  const keys = cellsCoveredBy(state, (net) => {
    buildRoad(net, terrain, plan);
    return true;
  });
  return inTheWay(state, buildingsOnCells(state, keys, CELL_KEY_STRIDE), people, filled);
}

/** The buildings a grid would clear, as `roadClears` says for each street. None for a grid a street of which is refused. */
export function gridClears(state: SimState, plan: GridPlan, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): BuildingsInTheWay {
  return gridRehearsal(state, plan, people, filled).clears;
}

/**
 * One rehearsal of a grid: the street it is refused at, or null, and the
 * buildings it would clear, none when refused. For the grid tool's
 * preview and `BuildRoadGrid`'s `validate`.
 */
export function gridRehearsal(state: SimState, plan: GridPlan, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): { problem: GridProblem | null; clears: BuildingsInTheWay } {
  const terrain = terrainOf(state.seed);
  let problem: GridProblem | null = null;
  const keys = cellsCoveredBy(state, (net) => {
    problem = buildRoadGrid(net, terrain, plan);
    return problem === null;
  });
  return { problem, clears: inTheWay(state, buildingsOnCells(state, keys, CELL_KEY_STRIDE), people, filled) };
}

/**
 * Whether upgrading segment `seg` of `net` to `type` changes its width: the
 * two types' width classes differ, wider or narrower (M5.6-05). The road's
 * edge then moves and its cells are relaid at it. The same class, and a
 * one-way reversed, keep every cell where it is.
 */
export function changesWidth(net: RoadNetwork, seg: number, type: Pick<RoadType, "class">): boolean {
  const now = roadTypeOf(net, net.segType[seg] ?? 0);
  return now !== undefined && now.class !== type.class;
}

/**
 * Which sides of segment `seg` of `net`, left then right as it is now, an
 * upgrade to `type` that keeps its width class leaves without a sidewalk
 * where it had one (#901). Those sides' cells close (CELL_NO_SIDEWALK), so
 * the buildings on them are taken. `reverse` swaps the segment's ends, and
 * with them its sides: its left then has the new type's right edge. A
 * one-way with a sidewalk on one side only, reversed, so loses that side.
 */
export function sidesLosingLots(net: RoadNetwork, seg: number, type: Pick<RoadType, "zonable" | "zoneLeft" | "zoneRight">, reverse: boolean): [boolean, boolean] {
  const now = roadTypeOf(net, net.segType[seg] ?? 0);
  return now === undefined ? [false, false] : sidewalkSidesLost(now, type, reverse);
}

/** Whether a restyle from type `from` to `to` gives a side a sidewalk it did not have, so its cells open and can claim ground. */
function gainsSidewalk(from: Pick<RoadType, "zonable" | "zoneLeft" | "zoneRight">, to: Pick<RoadType, "zonable" | "zoneLeft" | "zoneRight">, reverse: boolean): boolean {
  // The sides `to` has that `from` lacks are the sides `from` loses going back, the other way.
  const [left, right] = sidewalkSidesLost(to, from, reverse);
  return left || right;
}

/**
 * The buildings an upgrade would clear (PRD, "Widening takes the lots
 * beside it", M5.6-05): the ones with a cell under the wider surface of a
 * segment it restyles, or of a piece it cuts, as a new road's; and, where
 * it changes a stretch's width, every building with a cell on that
 * stretch, on either side, and every building on another road whose ground
 * the stretch's relaid cells would claim once they settle. A building is
 * never moved, so the city buys each of them.
 */
export function upgradeClears(state: SimState, plan: UpgradePlan, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state)): BuildingsInTheWay {
  return inTheWay(state, upgradeClearIds(state, plan), people, filled);
}

/** The ids of the buildings `upgradeClears` finds, ascending, without their price. */
export function upgradeClearIds(state: SimState, plan: UpgradePlan): number[] {
  const net = state.roads;
  const terrain = terrainOf(state.seed);
  const ids = new Set<number>();
  // The segments whose width changes, as they are before the upgrade: their cells, or the cut stretch's, are relaid.
  // And the segments that keep their width but gain a sidewalk: their cells are walked again and may claim ground.
  const relays = new Set<number>();
  plan.segments.forEach((seg, i) => {
    const section = plan.sections[i];
    if (!changesWidth(net, seg, plan.type)) {
      // The same width keeps every cell where it is. A side that gets a sidewalk opens its cells, which can
      // win ground from a newer road's, and a side that loses its sidewalk loses its lots.
      const now = roadTypeOf(net, net.segType[seg] ?? 0);
      if (now !== undefined && gainsSidewalk(now, plan.type, plan.reverse[i] === true)) relays.add(seg);
      const sides = sidesLosingLots(net, seg, plan.type, plan.reverse[i] === true);
      if (!sides[0] && !sides[1]) return;
      for (const id of section ? buildingsOnStretch(state, section.seg, section.from, section.to, sides) : buildingsOnSides(state, seg, sides)) ids.add(id);
      return;
    }
    relays.add(seg);
    for (const id of section ? buildingsOnStretch(state, section.seg, section.from, section.to) : buildingsOnSegments(state, [seg])) ids.add(id);
  });
  const keys = rehearse(
    state,
    (n) => {
      upgradeRoad(n, terrain, plan);
      return true;
    },
    (index, added, ops) => {
      const covered = openCellsUnder(index, state.roads, added);
      if (relays.size === 0) return covered;
      // The relaid segments, as the upgrade leaves them: their cells claim ground in their own build order, so they can win it from a newer road's.
      const relaid: ReturningSegment[] = [];
      for (const op of ops) {
        if (op.op !== "restyle") continue;
        const was = roadTypeOf(state.roads, op.from);
        if (was === undefined || (was.class === plan.type.class && !gainsSidewalk(was, plan.type, op.reverse))) continue;
        const row = readSegment(state.roads, op.id);
        relaid.push({ id: op.id, row, ax: state.roads.nodeX[row.a] ?? 0, az: state.roads.nodeZ[row.a] ?? 0, bx: state.roads.nodeX[row.b] ?? 0, bz: state.roads.nodeZ[row.b] ?? 0 });
      }
      return [...covered, ...openCellsTakenBy(index, relaid, relays)];
    },
    [] as number[],
  );
  for (const id of buildingsOnCells(state, keys, CELL_KEY_STRIDE)) ids.add(id);
  return [...ids].sort((p, q) => p - q);
}

/** Why an upgrade that would take `count` buildings is refused, when that is over the cap (M5.6-05), or null. */
export function upgradeCapReason(count: number): string | null {
  const most = BUILDINGS_BALANCE.bulldozeMaxBuildings;
  return count > most ? `This would take ${count} buildings, and one change can take ${most}. Change a shorter stretch` : null;
}

/** Why the treasury of `state` cannot pay a plan's cost, or null: what the command would be refused with. */
export type Refusal = string | null;

/** What a road command's preview gives besides its plan: the buildings it clears, its price and why it is refused for money. */
export interface RoadPreview<P> {
  ok: true;
  plan: P;
  clears: BuildingsInTheWay;
  /**
   * Whole dollars the command charges: the plan's `cost` less `grant`, plus
   * the compensation for the buildings it clears.
   */
  price: number;
  /** Whole dollars of the plan's `cost` an open cost-sharing program pays (M5-06, `grantFor`). 0 with none. */
  grant: number;
  refusal: Refusal;
  /**
   * The bus stops the command would remove, ascending (M6-03), for the
   * tag. Empty when the preview was asked not to count them, as a command
   * asks.
   */
  stops: number[];
}

/**
 * What a road command whose plan costs `cost` charges, when it clears
 * `clears` (none for a grid), and why the treasury of `state` cannot pay
 * it, or null. With `type`, the road type it builds or upgrades to as an
 * index into ROAD_TYPES, an open cost-sharing program pays its share of
 * `cost` (`grantFor`), which comes off the price. Every preview here prices
 * with this, and so do the tools on a client's copy (M4-16), so the price
 * shown is the price charged.
 */
export function roadPrice(state: SimState, cost: number, clears: Pick<BuildingsInTheWay, "compensation"> | null, type = -1): { price: number; grant: number; refusal: Refusal } {
  const grant = grantFor(state, type, cost);
  const price = cost - grant + (clears?.compensation.total ?? 0);
  return { price, grant, refusal: spendingRefusal(state, price) };
}

function priced<P extends { cost: number }>(state: SimState, plan: P, clears: BuildingsInTheWay, type: number, stops: number[]): RoadPreview<P> {
  return { ok: true, plan, clears, ...roadPrice(state, plan.cost, clears, type), stops };
}

/**
 * `planRoad` on `state`, with the buildings the road would clear and their
 * compensation, the price, and why the treasury cannot pay it, or null.
 * For the road tool's preview, and what `BuildRoad` checks and charges.
 */
export function previewBuildRoad(state: SimState, payload: unknown, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state), countStops = true): RoadPreview<RoadPlan> | { ok: false; reason: string } {
  const lock = payloadTypeLock(state, payload);
  if (lock !== null) return { ok: false, reason: lock };
  const terrain = terrainOf(state.seed);
  const result = planRoad(state.roads, terrain, payload);
  if (!result.ok) return result;
  const plan = result.plan;
  // A new road only splits the roads it crosses, and their stops follow the pieces: rehearsed only with a stop near it.
  const near = countStops && stopNear(state.stops, roadPoints(payload), STOPS_BALANCE.snapMetres);
  const stops = stopsLostBy(state, near, (net) => (buildRoad(net, terrain, plan), true));
  return priced(state, plan, roadClears(state, plan, people, filled), plan.type.index, stops);
}

/**
 * What a `BuildRoadPair` builds: the right-hand road's plan on the network
 * as it is, then the left-hand road's payload, planned once the first
 * stands, so it splits and joins the first as a second `BuildRoad` would.
 */
export interface PairPlan {
  type: RoadType;
  /** Whole dollars: both roads. */
  cost: number;
  first: RoadPlan;
  second: BuildRoadPayload;
}

/** The left-hand road of a pair planned on `net`, where the right-hand one already stands, or why it is refused. */
function planSecond(net: RoadNetwork, terrain: ReturnType<typeof terrainOf>, payload: BuildRoadPayload): RoadPlan | string {
  const result = planRoad(net, terrain, payload);
  return result.ok ? result.plan : `The ${PAIR_SIDES[1]} road: ${result.reason}`;
}

/**
 * Builds a pair's two roads on `net`, as `previewBuildRoadPair` rehearsed
 * them. Its second road was buildable in the rehearsal on this same
 * network, so a refusal now is a bug, not a player's mistake.
 */
export function buildRoadPair(net: RoadNetwork, terrain: ReturnType<typeof terrainOf>, plan: PairPlan): void {
  buildRoad(net, terrain, plan.first);
  const second = planSecond(net, terrain, plan.second);
  if (typeof second === "string") throw new Error(`A pair's second road was buildable in the rehearsal and is refused now: ${second}`);
  buildRoad(net, terrain, second);
}

/**
 * `parallelPair`'s two roads on `state`, each as `BuildRoad` would plan it,
 * the second after the first: their cost together, the buildings both
 * clear and their compensation, the price, and why the treasury cannot pay
 * it, or null. Refused whole when either road is. For the parallel road
 * tool's preview, and what `BuildRoadPair` checks and charges (M5.6-09).
 */
export function previewBuildRoadPair(state: SimState, payload: unknown, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state), countStops = true): RoadPreview<PairPlan> | { ok: false; reason: string } {
  const lock = payloadTypeLock(state, payload);
  if (lock !== null) return { ok: false, reason: lock };
  const pair = parallelPair(state.roads, payload);
  if (!pair.ok) return pair;
  const terrain = terrainOf(state.seed);
  const [right, left] = pair.pair.roads;
  const first = planRoad(state.roads, terrain, right);
  if (!first.ok) return { ok: false, reason: `The ${PAIR_SIDES[0]} road: ${first.reason}` };
  let second: RoadPlan | string = "";
  const keys = cellsCoveredBy(state, (net) => {
    buildRoad(net, terrain, first.plan);
    second = planSecond(net, terrain, left);
    if (typeof second === "string") return false;
    buildRoad(net, terrain, second);
    return true;
  });
  // Assigned in the rehearsal; read through a cast, as TypeScript cannot see the callback ran.
  const found = second as RoadPlan | string;
  if (typeof found === "string") return { ok: false, reason: found };
  const plan: PairPlan = { type: first.plan.type, cost: first.plan.cost + found.cost, first: first.plan, second: left };
  const gap = (payload as { gap?: unknown }).gap;
  const near = countStops && stopNear(state.stops, roadPoints(payload), (typeof gap === "number" && Number.isFinite(gap) ? gap : 0) + plan.type.width + STOPS_BALANCE.snapMetres);
  const stops = stopsLostBy(state, near, (net) => (buildRoadPair(net, terrain, plan), true));
  return priced(state, plan, inTheWay(state, buildingsOnCells(state, keys, CELL_KEY_STRIDE), people, filled), plan.type.index, stops);
}

/**
 * Why a grid that would clear `count` buildings is refused. A grid never
 * demolishes: it is drawn on open ground, and may cross or join streets
 * where no building stands on the ground it covers (M4-09).
 */
export function gridClearsReason(count: number): string {
  return `A grid can't demolish buildings, and this one would take ${count === 1 ? "1 building" : `${count} buildings`}. Move it, or bulldoze them first`;
}

/**
 * Builds the grid `plan` on `state` with the network's journal open and
 * returns what it wrote, or takes it back and says why it is refused: the
 * street a refusal came from, or the buildings it would clear
 * (`gridClearsReason`). One build, with no rehearsal: which cells it covers
 * is read with the build standing, against the cells and buildings as they
 * were before it (`buildingsOnCellsBefore`), as a rehearsal reads them.
 */
export function buildGridOnOpenGround(state: SimState, plan: GridPlan): { ok: true; ops: NetworkOp[] } | { ok: false; reason: string } {
  const terrain = terrainOf(state.seed);
  const index = syncCells(state);
  const buildingsOn = buildingsOnCellsBefore(state);
  const net = state.roads;
  startJournal(net);
  let problem: GridProblem | null = null;
  let ops: NetworkOp[];
  try {
    problem = buildRoadGrid(net, terrain, plan);
  } finally {
    ops = endJournal(net);
    if (problem !== null) reverseOps(net, ops);
  }
  if (problem !== null) return { ok: false, reason: gridProblemReason(plan, problem) };
  const clears = buildingsOn(openCellsUnder(index, net, segmentsAdded(ops)), CELL_KEY_STRIDE);
  if (clears.length > 0) {
    reverseOps(net, ops);
    return { ok: false, reason: gridClearsReason(clears.length) };
  }
  return { ok: true, ops };
}

/** `planBulldoze` on `state`, priced: the road's demolition less its refund, plus the compensation for the buildings on it. For the bulldoze tool's preview. */
export function previewBulldozeRoad(state: SimState, payload: unknown, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state), countStops = true): RoadPreview<BulldozePlan> | { ok: false; reason: string } {
  const result = planBulldoze(state.roads, payload);
  if (!result.ok) return result;
  const plan = result.plan;
  const terrain = terrainOf(state.seed);
  // Only a stop on a segment it names can go.
  const stops = stopsLostBy(state, countStops && stopOnAny(state.stops, plan.segments), (net) => (bulldozeRoad(net, terrain, plan), true));
  return priced(state, plan, bulldozeClears(state, plan, people, filled), -1, stops);
}

/** `planUpgrade` on `state`, priced with the buildings a wider road clears. For the upgrade tool's preview. */
export function previewUpgradeRoad(state: SimState, payload: unknown, people: PeopleIn = peopleOf(state), filled: FilledIn = filledOf(state), countStops = true): RoadPreview<UpgradePlan> | { ok: false; reason: string } {
  const lock = payloadTypeLock(state, payload);
  if (lock !== null) return { ok: false, reason: lock };
  const result = planUpgrade(state.roads, terrainOf(state.seed), payload);
  if (!result.ok) return result;
  const clears = upgradeClears(state, result.plan, people, filled);
  const cap = upgradeCapReason(clears.ids.length);
  if (cap !== null) return { ok: false, reason: cap };
  const plan = result.plan;
  const terrain = terrainOf(state.seed);
  const stops = stopsLostBy(state, countStops && stopOnAny(state.stops, plan.segments), (net) => (upgradeRoad(net, terrain, plan), true));
  return priced(state, plan, clears, plan.type.index, stops);
}
