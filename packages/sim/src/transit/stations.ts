// Bus stations (M6-23). A station is a city-owned building the player
// places beside a ground road of kind road, as a landmark is, in one of the
// kinds `busStations` in economy.json names: a lot, a price, a floor space,
// an upkeep and the most lines that may call at it, 6 or 12.
//
// It is a landmark's row in the building arrays with `BUILDING_STATION`
// beside `BUILDING_LANDMARK`, so every system that passes over a landmark
// passes over it: no zone, room, jobs, tax or statistics. Its upkeep joins
// the building upkeep, and clearing it costs a landmark's clearing. Unlike a
// landmark, a city may hold any number of each kind, and no unlock opens it.
//
// It has a stop of its own, a row in the stops table flagged
// `STOP_STATION` with the building's id, which stands on the road the lot
// fronts, at the middle of the lot's front. Every line command and the
// assignment job treat it as a stop. The two go together: removing the
// building, by the bulldozer, `BulldozeBusStation` or a change of roads that
// takes its lot, removes its stop and takes it out of every line through it
// (`removeStationStops`); a change of roads that leaves no road a stop may
// stand on under its stop removes the building (`removeStrandedStations`).
// A station is a building, and buildings never come back, so an undo never
// puts one back, and a road command that took one cannot be undone.
//
// A kerb stop takes at most `stops.mostLines` lines and a station its
// kind's `lines` (`lineCapProblem`). The cap applies to a change: a stop a
// city saved with more keeps them, and a line keeps a stop it has.

import { ECONOMY, type BusStationKind } from "../economy/balance";
import { moveMoney } from "../economy/budget";
import { spendingRefusal } from "../economy/spend";
import { NETWORK_ROAD, NONE, SEG_FIXED, isSegment } from "../roads/network";
import type { SimState } from "../state";
import { syncCells } from "../zoning/cell-index";
import { CELL_LEFT, CELL_RIGHT, placesAlong } from "../zoning/cells";
import { addLandmarkRow, buildingIdLimit, cityKindOf, isBuilding, isStation, removeBuildings, type BuildingState, type LandmarkLot } from "../buildings/buildings";
import { seeBuilding, type BuildingSeen } from "../buildings/bulldoze";
import { unzoneLot } from "../buildings/landmarks";
import { lotColumns, lotProblem, lotShapeCorners, lotShapeOf, lotSlots, type LotShape } from "../buildings/where";
import { dropStopsFromLines, isLine, lineStops, type LineState } from "./lines";
import { STOPS_BALANCE, STOP_IN_USE, STOP_STATION, clearStop, copyStops, freeStopId, isStop, nearestStopRoad, stationStopOf, stopRoadProblem, writeStop, type StopRow, type StopState } from "./stops";

/** The kinds of bus station, by their type. */
export const BUS_STATIONS: readonly BusStationKind[] = ECONOMY.busStations;

/** The kind with id `id`, or undefined. */
export function busStationKind(id: string): BusStationKind | undefined {
  return BUS_STATIONS.find((k) => k.id === id);
}

/** How far from the middle of a station's front its stop looks for its road, metres: past the widest road's half. */
const STOP_REACH_METRES = 40;

/** What a `PlaceBusStation` command carries besides the player id. */
export interface PlaceBusStationPayload {
  /** A station kind's id from economy.json, "busStation6" or "busStation12". */
  station: string;
  /** The lot's first cell: its segment, side and place along the segment from node A. */
  segment: number;
  side: number;
  place: number;
  /** Which way the lot runs from its first cell: 0 toward node B, the default, 1 toward node A. */
  dir?: number;
}

/** What placing a bus station would do. */
export interface BusStationPlan {
  kind: BusStationKind;
  lot: LandmarkLot;
  shape: LotShape;
  /** The slots in `state.cells` of the lot's cells: the footprint. */
  slots: number[];
  /** The lot's corners, x0, z0, ..., x3, z3, as `BuildingInfo.corners` gives a standing building's. */
  corners: readonly number[];
  /** Its stop: the id it takes and where it stands on the road the lot fronts. */
  stop: { id: number; seg: number; along: number; x: number; z: number };
  /** Whole dollars it costs, on the construction line. */
  price: number;
  /** Why the treasury cannot pay it, or null. */
  refusal: string | null;
}

export type BusStationPlanResult = { ok: true; plan: BusStationPlan } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Where `PlaceBusStation` with this payload would put its station and its
 * stop, and its price, or why `state` refuses it whatever the treasury
 * holds: off a road a stop may stand on, where a cell of its lot is not
 * there, open and free of buildings, or with every stop id taken. A plan
 * the treasury cannot pay is still a plan, with `refusal` saying why, as a
 * landmark's is. Changes nothing. For the placement tool (M6-24) and the
 * command.
 */
export function planPlaceBusStation(state: SimState, payload: unknown): BusStationPlanResult {
  const need = "PlaceBusStation needs { station, segment, side, place }, and optionally dir";
  if (!isRecord(payload)) return { ok: false, reason: need };
  const { station: id, segment, side, place } = payload;
  const dir = payload["dir"] ?? 0;
  if (typeof id !== "string" || ![segment, side, place, dir].every((v) => Number.isSafeInteger(v))) return { ok: false, reason: need };
  const kind = busStationKind(id);
  if (!kind) return { ok: false, reason: `unknown bus station ${JSON.stringify(id)}: it must be one of ${BUS_STATIONS.map((k) => k.id).join(", ")}` };
  if (side !== CELL_LEFT && side !== CELL_RIGHT) return { ok: false, reason: "side must be 0 or 1" };
  if (dir !== 0 && dir !== 1) return { ok: false, reason: "dir must be 0 or 1" };
  const net = state.roads;
  const seg = segment as number;
  const frontage = isSegment(net, seg) && net.segNetwork[seg] === NETWORK_ROAD && ((net.segFlags[seg] ?? 0) & SEG_FIXED) === 0;
  if (!frontage || (place as number) < 0 || (place as number) >= placesAlong(net, seg)) return { ok: false, reason: `A ${kind.name.toLowerCase()} needs road frontage: its lot must start at a cell along a road` };
  const roadProblem = stopRoadProblem(net, seg);
  if (roadProblem !== null) return { ok: false, reason: `A ${kind.name.toLowerCase()} needs a road its buses can stop on. ${roadProblem}` };
  const lot: LandmarkLot = { firstSeg: seg, firstSide: side, firstPlace: place as number, dir };
  const shape = lotShapeOf({ ...lot, width: kind.width, depth: kind.depth, backSeg: 0, backSide: 0, backPlace: 0, backDir: 0, backDepth: 0 });
  const problem = lotProblem(state, shape, null, null);
  if (problem !== null) return { ok: false, reason: `A ${kind.name.toLowerCase()} needs a free lot of ${kind.width} by ${kind.depth} cells: ${problem}` };
  const slots = lotSlots(state, shape) ?? [];
  const stop = stationStopSpot(state, shape);
  if (stop === null) return { ok: false, reason: `A ${kind.name.toLowerCase()} needs a road its buses can stop on along the whole front of its lot` };
  const stopId = freeStopId(state);
  if (stopId < 0) return { ok: false, reason: `A city can hold ${STOPS_BALANCE.max} stops, a station's among them, and this one has them all` };
  return { ok: true, plan: { kind, lot, shape, slots, stop: { id: stopId, ...stop }, corners: lotShapeCorners(syncCells(state), shape) ?? [], price: kind.price, refusal: spendingRefusal(state, kind.price) } };
}

/**
 * Where the stop of a station on the lot `shape` stands: the point on a
 * road a stop may stand on, of the segments the lot's front columns face,
 * nearest the middle of the lot's front. Null where there is none.
 */
function stationStopSpot(state: SimState, shape: LotShape): { seg: number; along: number; x: number; z: number } | null {
  const index = syncCells(state);
  const corners = lotShapeCorners(index, shape);
  const cols = lotColumns(index, shape.first, shape.width);
  if (corners === null || cols === null) return null;
  const segs = new Set(cols.map((c) => c.seg));
  for (const seg of segs) if (stopRoadProblem(state.roads, seg) !== null) return null;
  // The corners at the road: the first column's near edge, then the last column's far edge.
  const mx = ((corners[0] ?? 0) + (corners[6] ?? 0)) / 2;
  const mz = ((corners[1] ?? 0) + (corners[7] ?? 0)) / 2;
  const { spot } = nearestStopRoad(state.roads, mx, mz, STOP_REACH_METRES, segs);
  return spot === null ? null : { seg: spot.seg, along: spot.along, x: spot.x, z: spot.z };
}

/**
 * Places the station `plan` describes: unzones its cells, adds its row and
 * its stop, and charges its price on the construction line. Only after the
 * plan passed, on the state it was made from. Returns its building id.
 */
export function placeBusStation(state: SimState, plan: BusStationPlan): number {
  unzoneLot(state, plan.slots);
  const building = addLandmarkRow(state, plan.kind.index, plan.lot, true);
  const stops = copyStops(state.stops, Math.max(state.stops.flags.length, plan.stop.id + 1));
  writeStop(stops, { ...plan.stop, placed: state.tick, building });
  state.stops = stops;
  if (plan.price !== 0) moveMoney(state, "construction", plan.price);
  return building;
}

/**
 * Checks a `BulldozeBusStation` payload, `{ building }`: the id of a bus
 * station the city holds. The station as a `BulldozeBuilding` names it,
 * which clears it, or why it is refused.
 */
export function planBulldozeBusStation(state: SimState, payload: unknown): { ok: true; seen: BuildingSeen } | { ok: false; reason: string } {
  const id = isRecord(payload) ? payload["building"] : undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return { ok: false, reason: "BulldozeBusStation payload.building must be a building id" };
  if (!isBuilding(state.buildings, id) || !isStation(state.buildings, id)) return { ok: false, reason: "That bus station is gone" };
  return { ok: true, seen: seeBuilding(state.buildings, id) as BuildingSeen };
}

/**
 * Removes the stops of the stations with building ids `buildings`, as the
 * buildings go, and takes them out of every line through them. Internal:
 * `removeBuildings` calls it. A station whose stop a change of roads took
 * already has none.
 */
export function removeStationStops(state: SimState, buildings: readonly number[]): void {
  const gone: number[] = [];
  for (const building of buildings) {
    const stop = stationStopOf(state.stops, building);
    if (stop >= 0) gone.push(stop);
  }
  if (gone.length === 0) return;
  const stops = copyStops(state.stops);
  for (const stop of gone) clearStop(stops, stop);
  state.stops = stops;
  dropStopsFromLines(state, gone);
}

/**
 * Removes the stations whose stops `lost` holds, the stops a change of
 * roads took, where the building still stands: a road under its stop
 * changed to one a stop may not stand on while its lot stood. After each
 * command, once its stops followed their roads. A command that never
 * priced clearing it gives its whole price back on the demolition line, as a
 * landmark's does when a road takes its lot unpaid for.
 */
export function removeStrandedStations(state: SimState, lost: readonly StopRow[]): void {
  const b = state.buildings;
  const stranded: number[] = [];
  let refund = 0;
  for (const row of lost) {
    const id = row.building;
    if (id === undefined || !isBuilding(b, id) || !isStation(b, id) || stationStopOf(state.stops, id) >= 0) continue;
    stranded.push(id);
    // One the command already paid to clear, as a building in its way, waits for nothing more.
    if ((b.paid[id] ?? 0) === 0) refund += cityKindOf(b, id)?.price ?? 0;
  }
  if (stranded.length === 0) return;
  removeBuildings(state, stranded.sort((p, q) => p - q));
  if (refund !== 0) moveMoney(state, "demolition", -refund);
}

// ---- The cap on lines ----

/** How many lines in use call at stop `stop`. */
export function linesAtStop(lines: LineState, stop: number): number {
  let n = 0;
  for (let id = 0; id < lines.flags.length; id++) if (isLine(lines, id) && lineStops(lines, id).includes(stop)) n++;
  return n;
}

/** The most lines that may call at stop `stop`: its station's kind's, or `stops.mostLines` for a kerb stop. */
export function mostLinesAt(stops: StopState, buildings: Pick<BuildingState, "type">, stop: number): number {
  if (((stops.flags[stop] ?? 0) & STOP_STATION) === 0) return STOPS_BALANCE.mostLines;
  return BUS_STATIONS[buildings.type[stops.building[stop] ?? 0] ?? 0]?.lines ?? STOPS_BALANCE.mostLines;
}

/**
 * Why line `line`, or a new line with `line` -1, may not run through the
 * stops in `list`, or null: a stop it does not call at already, which has
 * as many lines as it takes. A stop it calls at already is never refused,
 * so a city saved with more lines at a stop than its cap keeps them.
 */
export function lineCapProblem(state: SimState, list: readonly number[], line: number): string | null {
  const had = line >= 0 && isLine(state.lines, line) ? new Set(lineStops(state.lines, line)) : new Set<number>();
  for (const stop of new Set(list)) {
    if (had.has(stop) || !isStop(state.stops, stop)) continue;
    const most = mostLinesAt(state.stops, state.buildings, stop);
    if (linesAtStop(state.lines, stop) < most) continue;
    if (((state.stops.flags[stop] ?? 0) & STOP_STATION) === 0) return `A stop takes at most ${most} lines, and one of these has them all. A bus station takes more`;
    return `A bus station of this size takes at most ${most} lines, and one of these has them all`;
  }
  return null;
}

// ---- Checking a save ----

/**
 * Why the stations and their stops do not match, or null: every station's
 * stop names a live bus station, and every bus station has exactly one
 * stop.
 */
export function checkStations(stops: StopState, b: BuildingState): string | null {
  const seen = new Set<number>();
  for (let id = 0; id < stops.flags.length; id++) {
    if (((stops.flags[id] ?? 0) & (STOP_IN_USE | STOP_STATION)) !== (STOP_IN_USE | STOP_STATION)) continue;
    const building = stops.building[id] ?? NONE;
    if (!isBuilding(b, building) || !isStation(b, building)) return `stop ${id} names building ${building}, which is no bus station`;
    if (seen.has(building)) return `bus station ${building} has two stops`;
    seen.add(building);
  }
  const limit = buildingIdLimit(b);
  for (let id = 0; id < limit; id++) if (isStation(b, id) && isBuilding(b, id) && !seen.has(id)) return `bus station ${id} has no stop`;
  return null;
}
