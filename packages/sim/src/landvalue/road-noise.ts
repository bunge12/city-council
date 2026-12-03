// Congestion and road noise in land value (M5-17, PRD "Land value").
// Derived data: both follow from the roads and the volumes in state, so
// nothing here is saved, and a city loaded from a save builds the same.
//
// - Congestion belongs to a segment: the points a cell fronting it loses
//   for its volume over capacity in the morning peak, in whichever
//   direction is fuller (`congestion`, #568): a jam on either side holds up
//   whoever lives or trades there. Noise comes from both directions' cars
//   together. It is
//   kept by segment id, not by square, so a quiet street's cells never take
//   the loss of a jammed avenue that shares a square with them.
// - Noise belongs to the ground: each segment takes points off the squares
//   within its reach, as an industrial building does (pollution.ts), on a
//   grid of the same squares. Every stamp is whole points, so the grid is a
//   sum of integers and comes out the same in any order.
//
// What each segment stamped is kept with it: its strength, reach, the
// stretch of it that makes noise and where its curve lay. So a segment
// whose figures or shape changed is taken off where it was and stamped
// again where it is, and a grid kept through a city's history holds the
// same numbers as one built at load. The figures change in two ways: an
// assignment lands, or a command touches a segment, which empties it until
// the next landing (traffic/traffic.ts). Either puts a new traffic object
// in state, so a look at it tells whether anything can have changed, and
// only then are the segments walked.
//
// Distances use add, multiply, divide and `Math.sqrt` only (CLAUDE.md
// rule 6). A curve is measured as a chain of straight pieces, the same
// chain for stamping on and off.

import { ROAD_TYPES } from "../roads/balance";
import { LEVEL_ELEVATED_1, LEVEL_ELEVATED_2, LEVEL_TUNNEL, segmentIdLimit } from "../roads/network";
import type { SimState } from "../state";
import type { TrafficState } from "../traffic/traffic";
import { BACKWARD, FORWARD, MORNING_PEAK, TRAFFIC_FIGURES, directionLanes, isRoadSegment, trafficIndex, trafficVolume } from "../traffic/traffic";
import { PERIODS, TRAFFIC_BALANCE } from "../traffic/balance";
import { ZONING_BALANCE } from "../zoning/balance";
import { LAND_VALUE_BALANCE } from "./balance";
import { createPollutionGrid, pollutionSide } from "./pollution";

/** Numbers kept per segment for what it stamped: A, control and B, the stretch's ends as curve parameters, and its reach. */
const STRIDE = 9;
/** The longest straight piece a curve is measured in, metres. */
const PIECE = 16;

/** By road type: its noise, from the balance. */
const NOISE = ROAD_TYPES.map((t) => LAND_VALUE_BALANCE.noise.byType[t.id] ?? { points: 0, radius: 1, fullVolume: 1 });
/** The morning peak's length in hours: a volume over it is cars an hour. */
const PEAK_HOURS = TRAFFIC_BALANCE.periods.hours[PERIODS[MORNING_PEAK] ?? "morningPeak"];

/** The road noise grid and congestion, kept current with the roads and their volumes. */
export interface RoadNoise {
  /** Noise points by square, as `pollutionAt` reads squares. */
  grid: Int32Array;
  /** By segment id: the points a cell fronting it loses to congestion. */
  congestion: Uint8Array;
  /** By segment id: the strength it stamped onto `grid`, 0 for none. */
  strength: Int16Array;
  /** By segment id, `STRIDE` numbers: where and how far it stamped. */
  shape: Float64Array;
  /**
   * By segment id and direction, `2 * seg + dir`: the morning peak's
   * volume each way the above were worked out from, 0 for a segment that is
   * not a live road or whose figures do not hold. A segment whose volumes
   * are the same has the same noise and congestion, since a command that
   * changes its shape, type or level also stamps it, which reads as no
   * volume (traffic/traffic.ts).
   */
  seen: Float64Array;
  /** The traffic in state the above are for, or null before the first catch-up. */
  traffic: TrafficState | null;
}

/** A box on the map whose land values may have changed: x0, z0, x1, z1. */
export type NoteBox = (x0: number, z0: number, x1: number, z1: number) => void;

/** Empty: no segment stamped. `catchUpRoadNoise` fills it. */
export function createRoadNoise(): RoadNoise {
  return { grid: createPollutionGrid(), congestion: new Uint8Array(0), strength: new Int16Array(0), shape: new Float64Array(0), seen: new Float64Array(0), traffic: null };
}

/** The congestion points for volume over capacity `load`. */
export function congestionPoints(load: number): number {
  const c = LAND_VALUE_BALANCE.congestion;
  if (load <= c.from) return 0;
  if (load >= c.full) return c.points;
  return Math.floor((c.points * (load - c.from)) / (c.full - c.from));
}

/** The noise strength of a segment of type `type` with `perHour` cars an hour: `points` times the square root of its share of `fullVolume`. */
export function noiseStrength(type: number, perHour: number): number {
  const n = NOISE[type];
  if (!n || perHour <= 0) return 0;
  return Math.floor(n.points * Math.sqrt(Math.min(1, perHour / n.fullVolume)));
}

function isElevated(level: number): boolean {
  return level === LEVEL_ELEVATED_1 || level === LEVEL_ELEVATED_2;
}

/**
 * Writes into `out` at `o` where segment `seg` makes noise, and returns its
 * strength: 0 for none. A tunnel makes none; a ramp with one end in a
 * tunnel makes it along `mouthLength` from its other end, at the ground
 * reach; an elevated road, or a ramp up to one, reaches farther.
 */
function noiseOf(state: SimState, seg: number, volume: number, out: Float64Array, o: number): number {
  const net = state.roads;
  const type = net.segType[seg] ?? 0;
  const strength = noiseStrength(type, volume / PEAK_HOURS);
  if (strength <= 0) return 0;
  const la = net.segLevelA[seg] ?? 0;
  const lb = net.segLevelB[seg] ?? 0;
  const tunnelA = la === LEVEL_TUNNEL;
  const tunnelB = lb === LEVEL_TUNNEL;
  if (tunnelA && tunnelB) return 0;
  const radius = (NOISE[type] as { radius: number }).radius;
  let t0 = 0;
  let t1 = 1;
  let reach = radius;
  if (tunnelA || tunnelB) {
    const length = net.segLength[seg] ?? 0;
    const share = length > 0 ? Math.min(1, LAND_VALUE_BALANCE.noise.mouthLength / length) : 1;
    if (tunnelA) t0 = 1 - share;
    else t1 = share;
  } else if (isElevated(la) || isElevated(lb)) reach = radius * LAND_VALUE_BALANCE.noise.elevatedReach;
  out[o] = net.nodeX[net.segA[seg] ?? 0] ?? 0;
  out[o + 1] = net.nodeZ[net.segA[seg] ?? 0] ?? 0;
  out[o + 2] = net.segCX[seg] ?? 0;
  out[o + 3] = net.segCZ[seg] ?? 0;
  out[o + 4] = net.nodeX[net.segB[seg] ?? 0] ?? 0;
  out[o + 5] = net.nodeZ[net.segB[seg] ?? 0] ?? 0;
  out[o + 6] = t0;
  out[o + 7] = t1;
  out[o + 8] = reach;
  return strength;
}

/** Scratch for `stampNoise`: the chain's points. */
const px: number[] = [];
const pz: number[] = [];

/**
 * The chain of straight pieces along the stretch `shape` holds at `o`,
 * into `px` and `pz`, and its box grown by the reach: [x0, z0, x1, z1].
 * One piece for a straight segment, whose control point is its midpoint.
 */
function chain(shape: Float64Array, o: number): [number, number, number, number] {
  const ax = shape[o] as number;
  const az = shape[o + 1] as number;
  const cx = shape[o + 2] as number;
  const cz = shape[o + 3] as number;
  const bx = shape[o + 4] as number;
  const bz = shape[o + 5] as number;
  const t0 = shape[o + 6] as number;
  const t1 = shape[o + 7] as number;
  const reach = shape[o + 8] as number;
  const straight = cx * 2 === ax + bx && cz * 2 === az + bz;
  // The control polygon is at least as long as the curve.
  const around = Math.sqrt((cx - ax) * (cx - ax) + (cz - az) * (cz - az)) + Math.sqrt((bx - cx) * (bx - cx) + (bz - cz) * (bz - cz));
  const n = straight ? 1 : Math.max(2, Math.ceil(((t1 - t0) * around) / PIECE));
  px.length = 0;
  pz.length = 0;
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (let k = 0; k <= n; k++) {
    const t = t0 + ((t1 - t0) * k) / n;
    const u = 1 - t;
    const x = u * u * ax + 2 * u * t * cx + t * t * bx;
    const z = u * u * az + 2 * u * t * cz + t * t * bz;
    px.push(x);
    pz.push(z);
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return [x0 - reach, z0 - reach, x1 + reach, z1 + reach];
}

/**
 * Adds (`sign` 1) or takes away (`sign` -1) the noise of strength
 * `strength` along the stretch `shape` holds at `o`: `strength` on the
 * road, falling in a straight line to nothing at the reach, rounded down,
 * measured from each square's centre to the nearest point of the stretch.
 * The stretch has square ends: a square past either end, beyond the line
 * across the road there, takes nothing from it, so where two segments meet
 * end to end the ground beside the node is stamped once, not twice. Returns
 * the box it may have changed: every square it may have stamped, whole,
 * since a cell reads the square its centre is in and a square runs up to
 * a square's side past the reach.
 */
export function stampNoise(grid: Int32Array, shape: Float64Array, o: number, strength: number, sign: 1 | -1): [number, number, number, number] {
  const box = chain(shape, o);
  const reach = shape[o + 8] as number;
  const q = LAND_VALUE_BALANCE.squareSize;
  const side = pollutionSide();
  const i0 = Math.max(0, Math.floor(box[0] / q));
  const i1 = Math.min(side - 1, Math.floor(box[2] / q));
  const j0 = Math.max(0, Math.floor(box[1] / q));
  const j1 = Math.min(side - 1, Math.floor(box[3] / q));
  const last = px.length - 2;
  const reach2 = reach * reach;
  for (let j = j0; j <= j1; j++) {
    const z = (j + 0.5) * q;
    for (let i = i0; i <= i1; i++) {
      const x = (i + 0.5) * q;
      let best = Infinity;
      for (let k = 0; k <= last; k++) {
        const sx = px[k] as number;
        const sz = pz[k] as number;
        const dx = (px[k + 1] as number) - sx;
        const dz = (pz[k + 1] as number) - sz;
        const len2 = dx * dx + dz * dz;
        if (len2 === 0) continue;
        let u = ((x - sx) * dx + (z - sz) * dz) / len2;
        if (u < 0) {
          if (k === 0) continue;
          u = 0;
        } else if (u > 1) {
          if (k === last) continue;
          u = 1;
        }
        const ex = x - (sx + u * dx);
        const ez = z - (sz + u * dz);
        const d2 = ex * ex + ez * ez;
        if (d2 < best) best = d2;
      }
      if (best >= reach2) continue;
      const points = Math.floor((strength * (reach - Math.sqrt(best))) / reach);
      if (points > 0) grid[j * side + i] = (grid[j * side + i] ?? 0) + sign * points;
    }
  }
  return [box[0] - q, box[1] - q, box[2] + q, box[3] + q];
}

function grow(noise: RoadNoise, size: number): void {
  if (noise.strength.length >= size) return;
  const n = Math.max(size, noise.strength.length * 2, 64);
  const congestion = new Uint8Array(n);
  congestion.set(noise.congestion);
  const strength = new Int16Array(n);
  strength.set(noise.strength);
  const shape = new Float64Array(n * STRIDE);
  shape.set(noise.shape);
  const seen = new Float64Array(2 * n);
  seen.set(noise.seen);
  noise.seen = seen;
  noise.congestion = congestion;
  noise.strength = strength;
  noise.shape = shape;
}

/** Scratch for one segment's new stretch. */
const fresh = new Float64Array(STRIDE);

function sameShape(shape: Float64Array, o: number): boolean {
  for (let k = 0; k < STRIDE; k++) if (shape[o + k] !== fresh[k]) return false;
  return true;
}

/** Whether `noise` may be behind `state`: an assignment landed or a command touched a segment since it was brought up to date. */
export function roadNoiseBehind(noise: RoadNoise, state: SimState): boolean {
  return noise.traffic !== state.traffic;
}

/**
 * Brings `noise` up to date with the roads and volumes in `state`: each
 * segment whose noise or congestion changed is taken off and stamped again,
 * and `note`, when given, hears of the ground whose land value that may
 * have moved. Costs nothing when nothing in state could have changed it.
 *
 * A landing brings new volumes, and every segment id is looked at. A road
 * command leaves the volumes as they were and stamps the segments it
 * touched (traffic/traffic.ts), and a segment's figures, shape, type and
 * level change only with its stamp, so only the ids whose stamp moved since
 * the last catch-up are looked at: the same segments the walk over every id
 * would have found changed (#583).
 */
export function catchUpRoadNoise(noise: RoadNoise, state: SimState, note?: NoteBox): void {
  if (!roadNoiseBehind(noise, state)) return;
  const before = noise.traffic;
  const traffic = state.traffic;
  noise.traffic = traffic;
  grow(noise, segmentIdLimit(state.roads));
  const { stamp } = traffic;
  if (before && onlyStampsMoved(before, traffic)) {
    // The ids where the new stamps differ. Past the end of the old ones a stamp read 0.
    const old = before.stamp;
    const ids = noise.strength.length;
    const shared = Math.min(old.length, stamp.length, ids);
    for (let seg = 0; seg < shared; seg++) if (old[seg] !== stamp[seg]) lookAgain(noise, state, seg, note);
    const end = Math.min(Math.max(old.length, stamp.length), ids);
    for (let seg = shared; seg < end; seg++) {
      if ((seg < old.length ? old[seg] : 0) !== (seg < stamp.length ? stamp[seg] : 0)) lookAgain(noise, state, seg, note);
    }
    return;
  }
  // Read once: this walks every segment id on each landing (CONTRIBUTING, "A red soak").
  const net = state.roads;
  const limit = segmentIdLimit(net);
  const { seen } = noise;
  const { volume, from } = traffic;
  const stamps = stamp.length;
  const covered = from >= 0 ? Math.floor(volume.length / TRAFFIC_FIGURES) : 0;
  // Past the id limit no segment ever was, so each id there has stayed at nothing.
  for (let seg = 0; seg < limit; seg++) {
    const live = isRoadSegment(net, seg);
    // `trafficVolume` each way (#568), inline.
    const holds = live && seg < covered && (seg < stamps ? (stamp[seg] as number) : 0) < from;
    const at = trafficIndex(seg, MORNING_PEAK, FORWARD);
    const v0 = holds ? (volume[at] as number) : 0;
    const v1 = holds ? (volume[at + 1] as number) : 0;
    if (v0 !== seen[2 * seg] || v1 !== seen[2 * seg + 1]) catchUpSegment(noise, state, seg, live, v0, v1, note);
  }
}

/**
 * Whether `now` is `before` with other stamps: every other part the same
 * object. A landing puts new figures in state (traffic/assign.ts), and may
 * write the volumes into the arrays it had, so the volumes alone do not
 * tell; its per-zone figures are new arrays each time.
 */
function onlyStampsMoved(before: TrafficState, now: TrafficState): boolean {
  const b = before as unknown as Record<string, unknown>;
  const n = now as unknown as Record<string, unknown>;
  for (const key in n) if (key !== "stamp" && n[key] !== b[key]) return false;
  for (const key in b) if (!(key in n)) return false;
  return true;
}

/** Cells stand up to the zone depth from their road; a cell reads the square its centre is in. */
const DEPTH = ZONING_BALANCE.zoneDepthCells * ZONING_BALANCE.cellSize + LAND_VALUE_BALANCE.squareSize;

/** `catchUpSegment` for segment `seg`, its morning volume each way read as a landing's walk reads it. */
function lookAgain(noise: RoadNoise, state: SimState, seg: number, note: NoteBox | undefined): void {
  const live = seg < segmentIdLimit(state.roads) && isRoadSegment(state.roads, seg);
  const v0 = live ? trafficVolume(state, seg, MORNING_PEAK, FORWARD) : 0;
  const v1 = live ? trafficVolume(state, seg, MORNING_PEAK, BACKWARD) : 0;
  if (v0 !== noise.seen[2 * seg] || v1 !== noise.seen[2 * seg + 1]) catchUpSegment(noise, state, seg, live, v0, v1, note);
}

/**
 * Each road type's morning peak capacity each way, as `trafficCapacity`
 * gives it, A to B then back, worked out on first use: a `trafficLoad` a
 * segment and direction slowed the landing's walk (#568). Not at load time,
 * where the modules that import each other may not all be ready yet.
 */
let capacities: { ahead: number[]; back: number[] } | null = null;
function peakCapacities(): { ahead: number[]; back: number[] } {
  capacities ??= {
    ahead: ROAD_TYPES.map((t) => directionLanes(t, FORWARD) * t.capacityPerLane * PEAK_HOURS),
    back: ROAD_TYPES.map((t) => directionLanes(t, BACKWARD) * t.capacityPerLane * PEAK_HOURS),
  };
  return capacities;
}

/**
 * Brings segment `seg`'s noise and congestion up to date, whose morning
 * volume moved to `v0` from A to B and `v1` back; `live` for a live road
 * segment. Noise hears both directions' cars together; congestion reads the
 * fuller direction (#568).
 */
function catchUpSegment(noise: RoadNoise, state: SimState, seg: number, live: boolean, v0: number, v1: number, note: NoteBox | undefined): void {
  const net = state.roads;
  const { grid, congestion, strength, shape, seen } = noise;
  seen[2 * seg] = v0;
  seen[2 * seg + 1] = v1;
  let c = 0;
  if (live) {
    // `trafficLoad` each way, inline.
    const type = net.segType[seg] ?? 0;
    const peak = peakCapacities();
    const ahead = peak.ahead[type] ?? 0;
    const back = peak.back[type] ?? 0;
    const l0 = v0 !== 0 && ahead > 0 ? v0 / ahead : 0;
    const l1 = v1 !== 0 && back > 0 ? v1 / back : 0;
    c = congestionPoints(l0 > l1 ? l0 : l1);
  }
  if (c !== congestion[seg]) {
    congestion[seg] = c;
    if (note && live) {
      const ax = net.nodeX[net.segA[seg] ?? 0] ?? 0;
      const az = net.nodeZ[net.segA[seg] ?? 0] ?? 0;
      const bx = net.nodeX[net.segB[seg] ?? 0] ?? 0;
      const bz = net.nodeZ[net.segB[seg] ?? 0] ?? 0;
      const cx = net.segCX[seg] ?? 0;
      const cz = net.segCZ[seg] ?? 0;
      note(Math.min(ax, bx, cx) - DEPTH, Math.min(az, bz, cz) - DEPTH, Math.max(ax, bx, cx) + DEPTH, Math.max(az, bz, cz) + DEPTH);
    }
  }
  const s = live ? noiseOf(state, seg, v0 + v1, fresh, 0) : 0;
  const was = strength[seg] as number;
  const o = seg * STRIDE;
  if (s === was && (s === 0 || sameShape(shape, o))) return;
  if (was > 0) {
    const box = stampNoise(grid, shape, o, was, -1);
    if (note) note(box[0], box[1], box[2], box[3]);
  }
  strength[seg] = s;
  if (s > 0) {
    shape.set(fresh, o);
    const box = stampNoise(grid, shape, o, s, 1);
    if (note) note(box[0], box[1], box[2], box[3]);
  }
}

/** The noise points on the square that holds (x, z), as `pollutionAt` reads a square; 0 off the map. */
export function noiseAt(grid: Int32Array, x: number, z: number): number {
  const q = LAND_VALUE_BALANCE.squareSize;
  const side = pollutionSide();
  const i = Math.floor(x / q);
  const j = Math.floor(z / q);
  if (i < 0 || j < 0 || i >= side || j >= side) return 0;
  return grid[j * side + i] ?? 0;
}

/** The congestion points of a cell fronting segment `seg`. */
export function congestionOf(congestion: Uint8Array, seg: number): number {
  return seg >= 0 && seg < congestion.length ? (congestion[seg] as number) : 0;
}
