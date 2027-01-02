// Land value near a served bus stop (M6-13, PRD "Land value"). Derived
// data: it follows from the stops and the lines' paths in state, so nothing
// here is saved, and a city loaded from a save builds the same.
//
// A cell takes `busStop` points for the nearest stop that a running line
// serves: all of them within `near`, none from `far` on, a straight line
// between, rounded down. They sit on the pollution squares' grid, each
// square holding the points of the nearest served stop to its centre. The
// nearest, not a sum, so a row of stops is worth no more than one.
//
// A stop is served while the lines' paths the last assignment landed
// (`SimState.linePaths`, transit/line-paths.ts) run through it: it is in
// the part of a line's list that the line serves. So service changes only
// when a landing writes the paths, or when a stop is removed, by
// `RemoveStop` or with its road or its station. Both the stops and the
// paths are replaced in state, never changed in place, so a look at the two
// tells whether anything can have changed, and only then are the stops
// walked.
//
// A square's points are the most of the served stops within reach, which
// does not depend on the order they are stamped in. Where a stop gains or
// loses service, the squares in its reach are worked out again from every
// served stop that reaches them. So a grid kept through a city's history
// holds the same numbers as one built at load. Distances use add, multiply,
// divide and `Math.sqrt` only (CLAUDE.md rule 6).

import type { SimState } from "../state";
import type { LinePathState } from "../transit/line-paths";
import { STOP_IN_USE, type StopState } from "../transit/stops";
import { LAND_VALUE_BALANCE, falloff } from "./balance";
import { pollutionSide } from "./pollution";
import type { NoteBox } from "./road-noise";

/** The served stops' points, kept current with the stops and the lines' paths in state. */
export interface StopValue {
  /** Points by square, as `pollutionAt` reads squares: the nearest served stop's. */
  grid: Uint8Array;
  /** By stop id: 1 where the stop was served when the grid was last brought up to date. */
  served: Uint8Array;
  /** By stop id: where each served stop stood then. */
  x: Float64Array;
  z: Float64Array;
  /** The stops and the lines' paths in state the above are for, or null before the first catch-up. */
  stops: StopState | null;
  paths: LinePathState | null;
}

/** Empty: no stop stamped. `catchUpStopValue` fills it. */
export function createStopValue(): StopValue {
  const side = pollutionSide();
  return { grid: new Uint8Array(side * side), served: new Uint8Array(0), x: new Float64Array(0), z: new Float64Array(0), stops: null, paths: null };
}

/** Whether the stops or the lines' paths in state have been replaced since `value` was brought up to date. */
export function stopValueBehind(value: StopValue, state: Pick<SimState, "stops" | "linePaths">): boolean {
  return value.stops !== state.stops || value.paths !== state.linePaths;
}

/**
 * By stop id, 1 for each stop in `stops` that a line in `paths` serves: in
 * the part of its list from the first that it serves, when it serves two or
 * more. A stop placed after the job that routed the line started is not the
 * stop it was routed through, even under the same id.
 */
export function servedStops(stops: StopState, paths: LinePathState): Uint8Array {
  const out = new Uint8Array(stops.flags.length);
  for (let line = 0; line < paths.from.length; line++) {
    const from = paths.from[line] ?? -1;
    const served = paths.served[line] ?? 0;
    if (from < 0 || served < 2) continue;
    const first = paths.stopFirst[line] ?? 0;
    for (let k = 0; k < served; k++) {
      const s = paths.stops[first + k] ?? -1;
      if (s < 0 || s >= out.length || ((stops.flags[s] ?? 0) & STOP_IN_USE) === 0) continue;
      if ((stops.placed[s] ?? 0) > from) continue;
      out[s] = 1;
    }
  }
  return out;
}

/** Where a stop's change of service is worked out again from every stop at once, not square by square round each: past this many stops changed. */
const REBUILD_FROM = 16;

/**
 * Brings `value` up to date with the stops and the lines' paths in
 * `state`, telling `note` the box round each stop that gained or lost
 * service, or moved, in which land values may have changed.
 */
export function catchUpStopValue(value: StopValue, state: Pick<SimState, "stops" | "linePaths">, note?: NoteBox): void {
  if (!stopValueBehind(value, state)) return;
  const { stops, linePaths } = state;
  const now = servedStops(stops, linePaths);
  const n = Math.max(now.length, value.served.length);
  const changed: number[] = [];
  for (let id = 0; id < n; id++) {
    const was = value.served[id] ?? 0;
    const is = now[id] ?? 0;
    if (was !== is || (is === 1 && (value.x[id] !== stops.x[id] || value.z[id] !== stops.z[id]))) changed.push(id);
  }
  const x = new Float64Array(now.length);
  const z = new Float64Array(now.length);
  for (let id = 0; id < now.length; id++) {
    if (now[id] !== 1) continue;
    x[id] = stops.x[id] ?? 0;
    z[id] = stops.z[id] ?? 0;
  }
  const oldServed = value.served;
  const oldX = value.x;
  const oldZ = value.z;
  value.served = now;
  value.x = x;
  value.z = z;
  value.stops = stops;
  value.paths = linePaths;
  if (changed.length === 0) return;

  const far = LAND_VALUE_BALANCE.busStop.far;
  const q = LAND_VALUE_BALANCE.squareSize;
  // The boxes whose squares are worked out again: round each stop where it was stamped and where it is.
  const boxes: number[] = [];
  for (const id of changed) {
    if ((oldServed[id] ?? 0) === 1) boxes.push(oldX[id] ?? 0, oldZ[id] ?? 0);
    if (now[id] === 1) boxes.push(x[id] ?? 0, z[id] ?? 0);
  }
  if (changed.length > REBUILD_FROM) {
    value.grid.fill(0);
    for (let id = 0; id < now.length; id++) if (now[id] === 1) stampStop(value.grid, x[id] ?? 0, z[id] ?? 0, -Infinity, -Infinity, Infinity, Infinity);
  } else {
    for (let b = 0; b < boxes.length; b += 2) restamp(value, (boxes[b] ?? 0) - far, (boxes[b + 1] ?? 0) - far, (boxes[b] ?? 0) + far, (boxes[b + 1] ?? 0) + far);
  }
  // A value reads the square its point is in: a square more than the reach.
  if (note) for (let b = 0; b < boxes.length; b += 2) note((boxes[b] ?? 0) - far - q, (boxes[b + 1] ?? 0) - far - q, (boxes[b] ?? 0) + far + q, (boxes[b + 1] ?? 0) + far + q);
}

/** The squares that hold a point of the box from (x0, z0) to (x1, z1), clamped to the map: i0, j0, i1, j1. */
function squaresIn(x0: number, z0: number, x1: number, z1: number): [number, number, number, number] {
  const q = LAND_VALUE_BALANCE.squareSize;
  const side = pollutionSide();
  return [Math.max(0, Math.floor(x0 / q)), Math.max(0, Math.floor(z0 / q)), Math.min(side - 1, Math.floor(x1 / q)), Math.min(side - 1, Math.floor(z1 / q))];
}

/** Works out again every square in the box from (x0, z0) to (x1, z1), from every served stop that reaches it. */
function restamp(value: StopValue, x0: number, z0: number, x1: number, z1: number): void {
  const side = pollutionSide();
  const [i0, j0, i1, j1] = squaresIn(x0, z0, x1, z1);
  for (let j = j0; j <= j1; j++) value.grid.fill(0, j * side + i0, j * side + i1 + 1);
  // Every stop that reaches a square cleared, whose centre may lie outside the box by up to a square.
  const reach = LAND_VALUE_BALANCE.busStop.far + LAND_VALUE_BALANCE.squareSize;
  for (let id = 0; id < value.served.length; id++) {
    if (value.served[id] !== 1) continue;
    const sx = value.x[id] ?? 0;
    const sz = value.z[id] ?? 0;
    if (sx + reach < x0 || sx - reach > x1 || sz + reach < z0 || sz - reach > z1) continue;
    stampStop(value.grid, sx, sz, x0, z0, x1, z1);
  }
}

/**
 * Raises each square within `far` of a served stop at (x, z), and inside
 * the box from (x0, z0) to (x1, z1), to the points the stop gives its
 * centre, where those are more than it holds.
 */
function stampStop(grid: Uint8Array, x: number, z: number, x0: number, z0: number, x1: number, z1: number): void {
  const f = LAND_VALUE_BALANCE.busStop;
  const q = LAND_VALUE_BALANCE.squareSize;
  const side = pollutionSide();
  const [a0, b0, a1, b1] = squaresIn(x - f.far, z - f.far, x + f.far, z + f.far);
  const [c0, d0, c1, d1] = squaresIn(x0, z0, x1, z1);
  const i0 = Math.max(a0, c0);
  const i1 = Math.min(a1, c1);
  const j0 = Math.max(b0, d0);
  const j1 = Math.min(b1, d1);
  for (let j = j0; j <= j1; j++) {
    const dz = (j + 0.5) * q - z;
    for (let i = i0; i <= i1; i++) {
      const dx = (i + 0.5) * q - x;
      const points = falloff(f, Math.sqrt(dx * dx + dz * dz));
      if (points > (grid[j * side + i] ?? 0)) grid[j * side + i] = points;
    }
  }
}

/** The served stop points on the square that holds (x, z); 0 off the map. */
export function stopPointsAt(grid: Uint8Array, x: number, z: number): number {
  const q = LAND_VALUE_BALANCE.squareSize;
  const side = pollutionSide();
  const i = Math.floor(x / q);
  const j = Math.floor(z / q);
  if (i < 0 || j < 0 || i >= side || j >= side) return 0;
  return grid[j * side + i] ?? 0;
}
