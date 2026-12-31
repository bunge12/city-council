// Bus stops (M6-03). A stop stands on a ground road of kind road, at a
// point along one segment, and serves both directions of it; on a one-way
// the one direction there is. Stops live in flat arrays by stop id (CLAUDE.md
// rule 7), at most `stops.max` of them, and a freed id is taken again
// lowest first.
//
// A stop follows its road. No road command knows about stops: the network
// tells the watch here which segments a command removed or changed
// (`segmentRemoving`, which a restyle reports too), and after each command
// every stop on one of them is looked up again at its stored place
// (`followStops`). Where a ground road of kind road still runs under it,
// after a split, an upgrade inside its kind or a widening, the stop moves
// onto that segment at the same place. Where none does it is removed, and
// the command's undo record keeps it, so the undo puts it back with its
// id. While a record keeps a stop, its id is not given to a new one.
//
// `state.stops` is replaced, never changed in place, so a host tells a
// change by reference, as it does for the plans.

import { DerivedCache } from "../derived-cache";
import { ECONOMY } from "../economy/balance";
import { moveMoney } from "../economy/budget";
import { spendingRefusal } from "../economy/spend";
import { segmentQuad, subQuad, nearestOnQuad } from "../roads/curve";
import {
  LEVEL_BORE,
  LEVEL_BRIDGE,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  LEVEL_VIADUCT,
  NETWORK_ROAD,
  NONE,
  SEG_FIXED,
  curveLength,
  isSegment,
  observeNetwork,
  type NetworkOp,
  type RoadNetwork,
} from "../roads/network";
import { NETWORKS_ROAD, roadIndexOf, segmentsInBox } from "../roads/spatial";
import { roadTypeOf } from "../roads/types";
import type { SimState } from "../state";

/** The stops' numbers from economy.json (M6-03). */
export const STOPS_BALANCE = ECONOMY.stops;

/** A stop's flag: the id holds a stop. A free id has no flags. */
export const STOP_IN_USE = 1;
/**
 * Set beside `STOP_IN_USE` for a bus station's stop (M6-23,
 * stations.ts): it stands on the road its station's lot fronts, takes the
 * lines its kind names, and goes with the station. Its `building` is the
 * station's building id.
 */
export const STOP_STATION = 2;

/** Every stop of a city, in flat arrays by stop id. Replaced, never changed in place. */
export interface StopState {
  /** The segment the stop stands on, or NONE for a free id. */
  seg: Int32Array;
  /** How far along its segment from node A it stands, in whole eighths of a metre of the curve. */
  along: Int32Array;
  /** Where it stands, metres east: on its segment's centre line when placed. Never moves while the stop stands. */
  x: Float64Array;
  /** Where it stands, metres south. */
  z: Float64Array;
  /** STOP_IN_USE, with STOP_STATION beside it for a station's stop, or 0 for a free id. */
  flags: Uint8Array;
  /** The tick it was placed on. */
  placed: Float64Array;
  /** For a station's stop, its station's building id; NONE for a kerb stop and a free id (M6-23). */
  building: Int32Array;
}

/** One stop as a road command's undo record keeps it, to put back with its id. Plain data. */
export interface StopRow {
  id: number;
  seg: number;
  along: number;
  x: number;
  z: number;
  placed: number;
  /** A station's stop's building id (M6-23). Left out for a kerb stop, and in a record from before version 67. */
  building?: number;
}

/** A city with no stops. */
export function createStops(): StopState {
  return { seg: new Int32Array(0), along: new Int32Array(0), x: new Float64Array(0), z: new Float64Array(0), flags: new Uint8Array(0), placed: new Float64Array(0), building: new Int32Array(0) };
}

/** Whether stop `id` is a bus station's (M6-23). */
export function isStationStop(stops: StopState, id: number): boolean {
  return isStop(stops, id) && ((stops.flags[id] ?? 0) & STOP_STATION) !== 0;
}

/** The id of the stop of the station with building id `building`, or -1. */
export function stationStopOf(stops: StopState, building: number): number {
  for (let id = 0; id < stops.flags.length; id++) if (((stops.flags[id] ?? 0) & STOP_STATION) !== 0 && stops.building[id] === building) return id;
  return -1;
}

/** Whether `id` holds a stop. */
export function isStop(stops: StopState, id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < stops.flags.length && ((stops.flags[id] ?? 0) & STOP_IN_USE) !== 0;
}

/** How many stops the city holds. */
export function stopCount(stops: StopState): number {
  let n = 0;
  for (let id = 0; id < stops.flags.length; id++) if (((stops.flags[id] ?? 0) & STOP_IN_USE) !== 0) n++;
  return n;
}

/** Stop `id` as a row, for an undo record. */
export function readStop(stops: StopState, id: number): StopRow {
  const row: StopRow = { id, seg: stops.seg[id] ?? NONE, along: stops.along[id] ?? 0, x: stops.x[id] ?? 0, z: stops.z[id] ?? 0, placed: stops.placed[id] ?? 0 };
  if (((stops.flags[id] ?? 0) & STOP_STATION) !== 0) row.building = stops.building[id] ?? NONE;
  return row;
}

/** A copy of `stops` with room for ids below `length`, the new ids free. */
export function copyStops(stops: StopState, length = stops.flags.length): StopState {
  const grow = <T extends Int32Array | Float64Array | Uint8Array>(a: T, fill = 0): T => {
    const out = new (a.constructor as new (n: number) => T)(length);
    out.set(a.subarray(0, Math.min(a.length, length)) as unknown as ArrayLike<number>);
    if (length > a.length) out.fill(fill, a.length);
    return out;
  };
  return { seg: grow(stops.seg, NONE), along: grow(stops.along), x: grow(stops.x), z: grow(stops.z), flags: grow(stops.flags), placed: grow(stops.placed), building: grow(stops.building, NONE) };
}

/** Writes `row` into `stops`, which has room for it, as a stop in use. */
export function writeStop(stops: StopState, row: StopRow): void {
  stops.seg[row.id] = row.seg;
  stops.along[row.id] = row.along;
  stops.x[row.id] = row.x;
  stops.z[row.id] = row.z;
  stops.flags[row.id] = row.building === undefined ? STOP_IN_USE : STOP_IN_USE | STOP_STATION;
  stops.placed[row.id] = row.placed;
  stops.building[row.id] = row.building ?? NONE;
}

/** Frees id `id` in `stops`. */
export function clearStop(stops: StopState, id: number): void {
  stops.seg[id] = NONE;
  stops.along[id] = 0;
  stops.x[id] = 0;
  stops.z[id] = 0;
  stops.flags[id] = 0;
  stops.placed[id] = 0;
  stops.building[id] = NONE;
}

// ---- Where a stop may stand ----

/**
 * Why a stop cannot stand on segment `seg`, or null for a ground road of
 * kind road. A ring is left out (M6 spec), and so are a bridge, a tunnel, a
 * ramp, any other level and an outside connection's stub.
 */
export function stopRoadProblem(net: RoadNetwork, seg: number): string | null {
  if (!isSegment(net, seg) || net.segNetwork[seg] !== NETWORK_ROAD) return "A stop must stand on a road";
  if (((net.segFlags[seg] ?? 0) & SEG_FIXED) !== 0) return "A stop can't stand on an outside connection's road";
  const kind = roadTypeOf(net, net.segType[seg] ?? 0)?.kind;
  if (kind === "roundabout") return "A stop can't stand on a roundabout's ring";
  if (kind === "highwayRamp") return "A stop can't stand on a ramp";
  if (kind === "highway") return "A stop can't stand on a highway";
  const a = net.segLevelA[seg] ?? LEVEL_GROUND;
  const b = net.segLevelB[seg] ?? LEVEL_GROUND;
  if (a !== b) return "A stop can't stand on a ramp";
  if (a === LEVEL_BRIDGE || a === LEVEL_VIADUCT) return "A stop can't stand on a bridge";
  if (a === LEVEL_TUNNEL || a === LEVEL_BORE) return "A stop can't stand in a tunnel";
  if (a !== LEVEL_GROUND) return "A stop can't stand on an elevated road";
  return null;
}

/** The point on a road nearest a place, and how far along its segment that is. */
export interface StopSpot {
  seg: number;
  /** Eighths of a metre from node A, along the curve. */
  along: number;
  x: number;
  z: number;
  /** Squared distance from the place asked about. */
  d2: number;
}

/** Whole eighths of a metre along segment `seg` from node A to curve parameter `t`, with exact arithmetic only (rule 6). */
export function alongAt(net: RoadNetwork, seg: number, t: number): number {
  const q = subQuad(segmentQuad(net, seg), 0, t);
  return Math.floor(curveLength(q.ax, q.az, q.cx, q.cz, q.bx, q.bz) * 8 + 0.5);
}

/**
 * The road nearest (x, z) within `radius` metres a stop may stand on, or
 * null, and the reason of the nearest road in reach a stop may not stand
 * on, or null when there is none nearer than the one found. Of roads at the
 * same distance, the lowest id.
 */
export function nearestStopRoad(net: RoadNetwork, x: number, z: number, radius: number, only?: ReadonlySet<number>): { spot: StopSpot | null; refused: string | null } {
  const r2 = radius * radius;
  let spot: StopSpot | null = null;
  let bestT = 0;
  let refused: string | null = null;
  let refusedD2 = Infinity;
  for (const seg of segmentsInBox(roadIndexOf(net), x - radius, z - radius, x + radius, z + radius, NETWORKS_ROAD)) {
    if (only !== undefined && !only.has(seg)) continue;
    const near = nearestOnQuad(segmentQuad(net, seg), x, z);
    if (near.d2 > r2) continue;
    const problem = stopRoadProblem(net, seg);
    if (problem !== null) {
      if (near.d2 < refusedD2) {
        refused = problem;
        refusedD2 = near.d2;
      }
      continue;
    }
    if (spot === null || near.d2 < spot.d2) {
      spot = { seg, along: 0, x: near.x, z: near.z, d2: near.d2 };
      bestT = near.t;
    }
  }
  if (spot !== null) spot.along = alongAt(net, spot.seg, bestT);
  return { spot, refused: spot !== null && refusedD2 >= spot.d2 ? null : refused };
}

/** The stop in use nearest (x, z) closer than `distance` metres, other than `except`, or -1. */
function stopWithin(stops: StopState, x: number, z: number, distance: number, except = -1): number {
  const d2 = distance * distance;
  let found = -1;
  let best = Infinity;
  for (let id = 0; id < stops.flags.length; id++) {
    if (id === except || ((stops.flags[id] ?? 0) & STOP_IN_USE) === 0) continue;
    const dx = (stops.x[id] ?? 0) - x;
    const dz = (stops.z[id] ?? 0) - z;
    const e = dx * dx + dz * dz;
    if (e < d2 && e < best) {
      found = id;
      best = e;
    }
  }
  return found;
}

// ---- Placing and removing ----

/** The stop ids the undo history keeps for stops its commands removed: none of them is given to a new stop. */
export function heldStopIds(state: Pick<SimState, "undo">): Set<number> {
  const held = new Set<number>();
  for (const record of state.undo) for (const row of record.stops ?? []) held.add(row.id);
  return held;
}

/** Whether a stop the undo history keeps stood closer than `distance` metres to (x, z): its undo would put it back there. */
function heldStopWithin(state: Pick<SimState, "undo">, x: number, z: number, distance: number): boolean {
  const d2 = distance * distance;
  for (const record of state.undo) for (const row of record.stops ?? []) if ((row.x - x) * (row.x - x) + (row.z - z) * (row.z - z) < d2) return true;
  return false;
}

/** Whether a stop stands on any of `segments`. */
export function stopOnAny(stops: StopState, segments: readonly number[]): boolean {
  if (stops.flags.length === 0) return false;
  const set = new Set(segments);
  for (let id = 0; id < stops.flags.length; id++) if (((stops.flags[id] ?? 0) & STOP_IN_USE) !== 0 && set.has(stops.seg[id] ?? NONE)) return true;
  return false;
}

/** Whether a stop stands within the box around `points`, widened by `margin` metres. */
export function stopNear(stops: StopState, points: readonly { x: number; z: number }[], margin: number): boolean {
  if (stops.flags.length === 0 || points.length === 0) return false;
  const minX = Math.min(...points.map((p) => p.x)) - margin;
  const maxX = Math.max(...points.map((p) => p.x)) + margin;
  const minZ = Math.min(...points.map((p) => p.z)) - margin;
  const maxZ = Math.max(...points.map((p) => p.z)) + margin;
  for (let id = 0; id < stops.flags.length; id++) {
    if (((stops.flags[id] ?? 0) & STOP_IN_USE) === 0) continue;
    const x = stops.x[id] ?? 0;
    const z = stops.z[id] ?? 0;
    if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) return true;
  }
  return false;
}

/** The id a new stop takes: the lowest free one no undo record keeps, or -1 at the cap. */
export function freeStopId(state: SimState): number {
  const held = heldStopIds(state);
  const flags = state.stops.flags;
  for (let id = 0; id < STOPS_BALANCE.max; id++) {
    if (id < flags.length && ((flags[id] ?? 0) & STOP_IN_USE) !== 0) continue;
    if (!held.has(id)) return id;
  }
  return -1;
}

/** What a `PlaceStop` would do: the stop's id, where it stands, its price, and why the treasury cannot pay, or null. */
export interface StopPlan {
  id: number;
  seg: number;
  along: number;
  x: number;
  z: number;
  /** Whole dollars, on the construction line. */
  price: number;
  refusal: string | null;
}

/**
 * Checks a `PlaceStop` payload, `{ x, z }`, against `state`: the road it
 * snaps to, within `stops.snapMetres`, and the reasons it is refused. For
 * the stop tool, on a client's copy too, and for the command. Changes
 * nothing.
 */
export function planPlaceStop(state: SimState, payload: unknown): { ok: true; plan: StopPlan } | { ok: false; reason: string } {
  if (typeof payload !== "object" || payload === null) return { ok: false, reason: "PlaceStop payload must be an object" };
  const { x, z } = payload as { x?: unknown; z?: unknown };
  if (typeof x !== "number" || typeof z !== "number" || !Number.isFinite(x) || !Number.isFinite(z)) return { ok: false, reason: "PlaceStop payload.x and payload.z must be numbers" };
  const { spot, refused } = nearestStopRoad(state.roads, x, z, STOPS_BALANCE.snapMetres);
  if (refused !== null) return { ok: false, reason: refused };
  if (spot === null) return { ok: false, reason: "A stop must stand on a road. There is none in reach here" };
  // A stop a road command took, which its undo would put back, keeps its ground too.
  if (stopWithin(state.stops, spot.x, spot.z, STOPS_BALANCE.spacingMetres) >= 0 || heldStopWithin(state, spot.x, spot.z, STOPS_BALANCE.spacingMetres)) return { ok: false, reason: `Another stop stands within ${STOPS_BALANCE.spacingMetres} m` };
  const id = freeStopId(state);
  if (id < 0) return { ok: false, reason: `A city can hold ${STOPS_BALANCE.max} stops, and this one has them all` };
  const price = STOPS_BALANCE.price;
  return { ok: true, plan: { id, seg: spot.seg, along: spot.along, x: spot.x, z: spot.z, price, refusal: spendingRefusal(state, price) } };
}

/** Places the stop `plan` describes and charges its price on the construction line. */
export function placeStop(state: SimState, plan: StopPlan): void {
  const stops = copyStops(state.stops, Math.max(state.stops.flags.length, plan.id + 1));
  writeStop(stops, { id: plan.id, seg: plan.seg, along: plan.along, x: plan.x, z: plan.z, placed: state.tick });
  state.stops = stops;
  if (plan.price !== 0) moveMoney(state, "construction", plan.price);
}

/** Checks a `RemoveStop` payload, `{ stop }`: the id of a stop the city holds. The id, or why it is refused. */
export function planRemoveStop(state: SimState, payload: unknown): { ok: true; id: number } | { ok: false; reason: string } {
  const id = typeof payload === "object" && payload !== null ? (payload as { stop?: unknown }).stop : undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return { ok: false, reason: "RemoveStop payload.stop must be a stop id" };
  if (!isStop(state.stops, id)) return { ok: false, reason: "That stop is gone" };
  if (isStationStop(state.stops, id)) return { ok: false, reason: "That stop is a bus station's. Bulldoze the station to take it away" };
  return { ok: true, id };
}

/** Removes stop `id`. Nothing comes back for it, and it is charged nothing. */
export function removeStop(state: SimState, id: number): void {
  const stops = copyStops(state.stops);
  clearStop(stops, id);
  state.stops = stops;
}

// ---- Following the roads ----

/** Segments the network reported removed or changed, and added or changed, since the watch began. Not state. */
interface StopWatch {
  touched: Set<number>;
  added: Set<number>;
}

const watches = new DerivedCache<RoadNetwork, StopWatch>();

function watched(net: RoadNetwork): StopWatch {
  let watch = watches.get(net);
  if (!watch) {
    const w: StopWatch = { touched: new Set(), added: new Set() };
    observeNetwork(net, { nodeAdded: () => undefined, nodeRemoving: () => undefined, segmentAdded: (id) => void w.added.add(id), segmentRemoving: (id) => void w.touched.add(id) });
    watches.set(net, w);
    watch = w;
  }
  return watch;
}

/** Before a command applies: forget what the network reported since the last one. */
export function startStopWatch(state: SimState): void {
  const watch = watched(state.roads);
  watch.touched.clear();
  watch.added.clear();
}

/**
 * Where stop `id`, on a segment that changed, stands now: the road a stop
 * may stand on nearest its place within `stops.followMetres`, or null. Only
 * a segment in `onto` counts, the ones the change added or changed: the
 * pieces of a split, a road restyled in place, a road an undo put back. A
 * stop by a junction whose road went does not move onto another arm of it.
 */
function followedSpot(state: SimState, id: number, onto: ReadonlySet<number>): StopSpot | null {
  return nearestStopRoad(state.roads, state.stops.x[id] ?? 0, state.stops.z[id] ?? 0, STOPS_BALANCE.followMetres, onto).spot;
}

/**
 * After a command that applied: each stop on a segment the command removed
 * or changed is looked up again at its place. It moves onto the road that
 * runs there now, or is removed where none a stop may stand on does.
 * Returns the stops removed, as they stood before the command, ascending
 * by id, for the command's undo record. A command that was dropped, or
 * touched no segment under a stop, changes nothing.
 */
export function followStops(state: SimState, applied: boolean): StopRow[] {
  const watch = watched(state.roads);
  const { touched, added } = watch;
  if (!applied || touched.size === 0) {
    touched.clear();
    added.clear();
    return [];
  }
  const removed: StopRow[] = [];
  let stops: StopState | null = null;
  const old = state.stops;
  for (let id = 0; id < old.flags.length; id++) {
    if (((old.flags[id] ?? 0) & STOP_IN_USE) === 0 || !touched.has(old.seg[id] ?? NONE)) continue;
    const spot = followedSpot(state, id, added);
    if (spot !== null && spot.seg === old.seg[id] && spot.along === old.along[id]) continue;
    stops ??= copyStops(old);
    if (spot === null) {
      removed.push(readStop(old, id));
      clearStop(stops, id);
    } else {
      stops.seg[id] = spot.seg;
      stops.along[id] = spot.along;
    }
  }
  touched.clear();
  added.clear();
  if (stops !== null) state.stops = stops;
  return removed;
}

/**
 * The stops the change of roads in `ops`, standing on the network as
 * `ops` left it, would remove, ascending: each on a segment `ops` removed
 * or changed where no road a stop may stand on runs now. For the road
 * tools' tags, read inside a rehearsal before it is taken back.
 */
export function stopsLostTo(state: SimState, ops: readonly NetworkOp[]): number[] {
  const stops = state.stops;
  if (stops.flags.length === 0) return [];
  const touched = new Set<number>();
  const added = new Set<number>();
  for (const op of ops) {
    if (op.op === "removeSeg" || op.op === "restyle") touched.add(op.id);
    if (op.op === "addSeg" || op.op === "restyle") added.add(op.id);
  }
  const lost: number[] = [];
  for (let id = 0; id < stops.flags.length; id++) {
    if (((stops.flags[id] ?? 0) & STOP_IN_USE) === 0 || !touched.has(stops.seg[id] ?? NONE)) continue;
    if (followedSpot(state, id, added) === null) lost.push(id);
  }
  return lost;
}

/** Whether the city holds any stop: when it holds none, no change of roads can remove one. */
export function hasStops(stops: StopState): boolean {
  for (let id = 0; id < stops.flags.length; id++) if (((stops.flags[id] ?? 0) & STOP_IN_USE) !== 0) return true;
  return false;
}

/**
 * Puts back the stops an undo record kept, each with its id, as they stood
 * before its command. Their road is back too, as the undo just put it, and
 * the watch looks each up again after the undo, as after any command. An
 * id taken meanwhile, which the history never allows, is left as it is.
 */
export function restoreStops(state: SimState, rows: readonly StopRow[]): void {
  if (rows.length === 0) return;
  const top = Math.max(state.stops.flags.length, ...rows.map((r) => r.id + 1));
  const stops = copyStops(state.stops, top);
  // A station's stop never comes back: its station is a building, and buildings never do (M6-23).
  for (const row of rows) if (row.building === undefined && !isStop(stops, row.id)) writeStop(stops, row);
  state.stops = stops;
}

// ---- Checking a save ----

function isId(value: unknown, below: number): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < below;
}

/** Why `value` is not one stop row an undo record keeps, or null. */
export function checkStopRow(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return "a stop it keeps is not an object";
  const row = value as Record<string, unknown>;
  if (!isId(row["id"], STOPS_BALANCE.max)) return "a stop it keeps has no id";
  if (!Number.isSafeInteger(row["seg"]) || (row["seg"] as number) < 0 || !Number.isSafeInteger(row["along"]) || (row["along"] as number) < 0) return "a stop it keeps has no segment";
  for (const key of ["x", "z", "placed"]) if (typeof row[key] !== "number" || !Number.isFinite(row[key])) return "a stop it keeps has no place";
  if (row["building"] !== undefined && (!Number.isSafeInteger(row["building"]) || (row["building"] as number) < 0)) return "a station's stop it keeps has no building";
  return null;
}

/**
 * Why `value` is not the stops of a city with network `net`, or null:
 * arrays of one length, no longer than `stops.max`, each stop on a live
 * road segment, and no stop under an id the undo history keeps (`held`).
 * With no network, as for a delta, which brings its roads with it, the
 * segments are not checked.
 */
export function checkStops(value: unknown, net: RoadNetwork | null, held: ReadonlySet<number>): string | null {
  if (typeof value !== "object" || value === null) return "they are not an object";
  const s = value as Record<string, unknown>;
  const { seg, along, x, z, flags, placed, building } = s;
  if (!(seg instanceof Int32Array) || !(along instanceof Int32Array) || !(x instanceof Float64Array) || !(z instanceof Float64Array) || !(flags instanceof Uint8Array) || !(placed instanceof Float64Array) || !(building instanceof Int32Array))
    return "their arrays are not typed arrays of the right kind";
  const n = flags.length;
  if (n > STOPS_BALANCE.max) return `they hold ${n} ids, more than ${STOPS_BALANCE.max}`;
  if (seg.length !== n || along.length !== n || x.length !== n || z.length !== n || placed.length !== n || building.length !== n) return "their arrays differ in length";
  for (let id = 0; id < n; id++) {
    const f = flags[id] ?? 0;
    const station = f === (STOP_IN_USE | STOP_STATION);
    if ((building[id] ?? NONE) !== NONE && !station) return `stop ${id} names a building but is no station's`;
    if (station && (building[id] ?? NONE) < 0) return `station stop ${id} names no building`;
    if (f === 0) continue;
    if (f !== STOP_IN_USE && !station) return `stop ${id} has flags ${f}`;
    if (held.has(id)) return `stop ${id} is in use and kept by an undo record`;
    if (net !== null && !isSegment(net, seg[id] ?? NONE)) return `stop ${id} stands on no segment`;
    if (net !== null && stopRoadProblem(net, seg[id] ?? NONE) !== null) return `stop ${id} stands on a road a stop cannot stand on`;
    if ((along[id] ?? -1) < 0) return `stop ${id} stands before its segment's start`;
    if (!Number.isFinite(x[id]) || !Number.isFinite(z[id]) || !Number.isFinite(placed[id])) return `stop ${id} has no place`;
  }
  return null;
}
