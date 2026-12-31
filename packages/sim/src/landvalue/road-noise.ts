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
// only then are the segments walked. An assignment lands in parts, one a
// tick, each every few segment ids (traffic/assign.ts, #592), and only the
// ids of the parts landed since are walked, so the work of a landing
// spreads over its ticks as the figures do.
//
// Distances use add, multiply, divide and `Math.sqrt` only (CLAUDE.md
// rule 6). A curve is measured as a chain of straight pieces, the same
// chain for stamping on and off.

import { roadAccessId, type HasRoadTypes } from "../roads/types";
import { LEVEL_BORE, LEVEL_ELEVATED_1, LEVEL_ELEVATED_2, LEVEL_TUNNEL, LEVEL_VIADUCT, NETWORK_ROAD, SEG_ALIVE, segmentIdLimit } from "../roads/network";
import type { SimState } from "../state";
import type { TrafficState } from "../traffic/traffic";
import { BACKWARD, FORWARD, MORNING_PEAK, TRAFFIC_FIGURES, assignmentLanding, isRoadSegment, loadOf, trafficIndex, trafficVolume, type AssignmentLanding } from "../traffic/traffic";
import { PERIODS, TRAFFIC_BALANCE } from "../traffic/balance";
import { ZONING_BALANCE } from "../zoning/balance";
import { LAND_VALUE_BALANCE } from "./balance";
import { createPollutionGrid, pollutionSide } from "./pollution";

/** Numbers kept per segment for what it stamped: A, control and B, the stretch's ends as curve parameters, and its reach. */
const STRIDE = 9;
/** The longest straight piece a curve is measured in, metres. */
const PIECE = 16;

/** A road that makes no noise. */
const QUIET = { points: 0, radius: 1, fullVolume: 1 };

/** The noise of road type number `type` in `net`, from the balance: a custom type's is that of the built-in type it is like (`builtInLike`). */
function noiseOfType(net: HasRoadTypes, type: number): { points: number; radius: number; fullVolume: number } {
  const id = roadAccessId(net, type);
  return (id === undefined ? undefined : LAND_VALUE_BALANCE.noise.byType[id]) ?? QUIET;
}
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
  /**
   * By segment id, `BAND` numbers (#569): the morning volume both ways
   * together within which its noise strength stays what it is, the fuller
   * direction's volume over capacity within which its congestion stays what
   * it is, and the stamp it had when they were worked out, -1 for none. A
   * landing moves nearly every volume a little and few of them past a whole
   * point, so a segment whose volumes stay inside both bands, and whose
   * stamp has not moved, is left as it is without working it out again.
   * Each band is narrowed a little at both ends, so a volume that may round
   * either way is always worked out.
   */
  band: Float64Array;
  /** The traffic in state the above are for, or null before the first catch-up. */
  traffic: TrafficState | null;
  /**
   * The assignment landing in parts when the above were last brought up to
   * date, by its job's start, -1 for none; how many parts it lands in; and
   * how many of them the above surely hold, which every catch-up after
   * walks again from (`catchUpRoadNoise`).
   */
  landing: number;
  landingParts: number;
  partsSeen: number;
}

/** A box on the map whose land values may have changed: x0, z0, x1, z1. */
export type NoteBox = (x0: number, z0: number, x1: number, z1: number) => void;

/** Empty: no segment stamped. `catchUpRoadNoise` fills it. */
export function createRoadNoise(): RoadNoise {
  return { grid: createPollutionGrid(), congestion: new Uint8Array(0), strength: new Int16Array(0), shape: new Float64Array(0), seen: new Float64Array(0), band: new Float64Array(0), traffic: null, landing: -1, landingParts: 0, partsSeen: 0 };
}

/** Numbers kept per segment for its bands: the noise band's ends, the congestion band's, and the stamp. */
const BAND = 5;
/** How far each band is narrowed at each end, as a share of where it is: far more than a square root or a division is ever off by. */
const BAND_MARGIN = 1e-9;

/** Writes into `out` at `o` the morning volume both ways together, in cars, within which a segment of type `type` keeps noise strength `s` before tunnels: [lo, hi), narrowed. No tuple: a landing after a big change works out thousands (#1049). */
function noiseBandInto(out: Float64Array, o: number, n: { points: number; fullVolume: number }, s: number): void {
  if (n.points <= 0) {
    out[o] = -Infinity;
    out[o + 1] = Infinity;
    return;
  }
  // strength = floor(points x sqrt(min(1, v / hours / fullVolume))): s holds for v from full x (s / points)^2 up to full x ((s + 1) / points)^2.
  const full = n.fullVolume * PEAK_HOURS;
  out[o] = s <= 0 ? -Infinity : full * (s / n.points) * (s / n.points) * (1 + BAND_MARGIN) + BAND_MARGIN;
  out[o + 1] = s >= n.points ? Infinity : full * ((s + 1) / n.points) * ((s + 1) / n.points) * (1 - BAND_MARGIN);
}

/** Writes into `out` at `o` the volume over capacity within which the congestion points stay `c`: [lo, hi), narrowed. */
function congestionBandInto(out: Float64Array, o: number, c: number): void {
  const { from, full, points } = LAND_VALUE_BALANCE.congestion;
  if (points <= 0) {
    out[o] = -Infinity;
    out[o + 1] = Infinity;
    return;
  }
  const step = (full - from) / points;
  out[o] = c <= 0 ? -Infinity : (c >= points ? full : from + c * step) * (1 + BAND_MARGIN) + BAND_MARGIN;
  out[o + 1] = c >= points ? Infinity : (c + 1 >= points ? full : from + (c + 1) * step) * (1 - BAND_MARGIN);
}

/** The congestion points for volume over capacity `load`. */
export function congestionPoints(load: number): number {
  const c = LAND_VALUE_BALANCE.congestion;
  if (load <= c.from) return 0;
  if (load >= c.full) return c.points;
  return Math.floor((c.points * (load - c.from)) / (c.full - c.from));
}

/** The noise strength of a segment of type number `type` in `net` with `perHour` cars an hour: `points` times the square root of its share of `fullVolume`. */
export function noiseStrength(net: HasRoadTypes, type: number, perHour: number): number {
  const n = noiseOfType(net, type);
  if (perHour <= 0) return 0;
  return Math.floor(n.points * Math.sqrt(Math.min(1, perHour / n.fullVolume)));
}

function isElevated(level: number): boolean {
  return level === LEVEL_ELEVATED_1 || level === LEVEL_ELEVATED_2 || level === LEVEL_VIADUCT;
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
  const strength = noiseStrength(net, type, volume / PEAK_HOURS);
  if (strength <= 0) return 0;
  const la = net.segLevelA[seg] ?? 0;
  const lb = net.segLevelB[seg] ?? 0;
  const tunnelA = la === LEVEL_TUNNEL;
  const tunnelB = lb === LEVEL_TUNNEL;
  // A tunnel on an even grade (#967) ends on the ground, so it makes none along its length.
  if ((tunnelA && tunnelB) || la === LEVEL_BORE) return 0;
  const radius = noiseOfType(net, type).radius;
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

/** Scratch for `stampNoise`: the chain's box, then the box a stamp may have changed, [x0, z0, x1, z1]. */
const BOX = new Float64Array(4);

/**
 * The chain of straight pieces along the stretch `shape` holds at `o`,
 * into `px` and `pz`, and its box grown by the reach into `BOX`. One piece
 * for a straight segment, whose control point is its midpoint.
 */
function chain(shape: Float64Array, o: number): void {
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
  BOX[0] = x0 - reach;
  BOX[1] = z0 - reach;
  BOX[2] = x1 + reach;
  BOX[3] = z1 + reach;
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
  restamp(grid, shape, o, sign === 1 ? 0 : strength, sign === 1 ? strength : 0);
  return [BOX[0] as number, BOX[1] as number, BOX[2] as number, BOX[3] as number];
}

/**
 * Takes the noise of strength `was` off the stretch `shape` holds at `o`
 * and puts it on again at strength `now`, in one pass over its squares: on
 * each, what `stampNoise` would take off and put on, so the grid ends as
 * the two would leave it. Either may be 0. Leaves in `BOX` the box it may
 * have changed, as `stampNoise` returns it. Makes no object (#583).
 */
function restamp(grid: Int32Array, shape: Float64Array, o: number, was: number, now: number): void {
  chain(shape, o);
  const reach = shape[o + 8] as number;
  const q = LAND_VALUE_BALANCE.squareSize;
  const side = pollutionSide();
  const i0 = Math.max(0, Math.floor((BOX[0] as number) / q));
  const i1 = Math.min(side - 1, Math.floor((BOX[2] as number) / q));
  const j0 = Math.max(0, Math.floor((BOX[1] as number) / q));
  const j1 = Math.min(side - 1, Math.floor((BOX[3] as number) / q));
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
      const left = reach - Math.sqrt(best);
      const change = Math.floor((now * left) / reach) - Math.floor((was * left) / reach);
      if (change !== 0) grid[j * side + i] = (grid[j * side + i] ?? 0) + change;
    }
  }
  BOX[0] = (BOX[0] as number) - q;
  BOX[1] = (BOX[1] as number) - q;
  BOX[2] = (BOX[2] as number) + q;
  BOX[3] = (BOX[3] as number) + q;
}

/**
 * Makes room for segment ids up to `size`, with an eighth more to spare: a
 * city loaded from a save builds these at its segment count, and the first
 * road built after it took one more id and copied every array to twice the
 * size inside that command's step, 1.7 ms on the scale city of 500,000
 * (#627). Past the spare they double, as before.
 */
function grow(noise: RoadNoise, size: number): void {
  if (noise.strength.length >= size) return;
  const n = Math.max(size + (size >> 3), noise.strength.length * 2, 64);
  const congestion = new Uint8Array(n);
  congestion.set(noise.congestion);
  const strength = new Int16Array(n);
  strength.set(noise.strength);
  const shape = new Float64Array(n * STRIDE);
  shape.set(noise.shape);
  const seen = new Float64Array(2 * n);
  seen.set(noise.seen);
  noise.seen = seen;
  const band = new Float64Array(n * BAND);
  band.set(noise.band);
  // A segment with no bands yet is always worked out: its stamp reads -1.
  band.fill(-1, noise.band.length);
  noise.band = band;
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
 * Only the segment ids that can have changed since the last catch-up are
 * looked at, and every one of them is: the same segments a walk over every
 * id would find changed.
 *
 * - A road command leaves the volumes as they were and stamps the segments
 *   it touched (traffic/traffic.ts), and a segment's figures, shape, type
 *   and level change only with its stamp, so the ids whose stamp moved
 *   (#583).
 * - An assignment lands in parts, one a tick (traffic/assign.ts, #592),
 *   and the part of a tick writes every `parts`th id. Until its last part
 *   `from` stays, so the ids of the parts landed since. At a tick in the
 *   landing the step may not have landed that tick's part yet, so a catch-up
 *   walks it and counts it seen only from the next tick on, unless
 *   `partLanded` says it has: the step's own catch-up, right after the
 *   part lands, then leaves the next tick only its own part to walk, and
 *   not this one's again (#1049).
 * - On the last part `from` moves to the job's start, and a segment a
 *   command touched between the last job's start and this one's begins to
 *   hold its figures. So the parts not yet seen, and those segments.
 *
 * Anything else, such as the first catch-up, a city loaded, a copy given new
 * figures by a delta (protocol/mirror.ts in the client) or a landing whose
 * parts it never saw, walks every id.
 */
export function catchUpRoadNoise(noise: RoadNoise, state: SimState, note?: NoteBox, partLanded = false): void {
  if (!roadNoiseBehind(noise, state)) return;
  const before = noise.traffic;
  const traffic = state.traffic;
  noise.traffic = traffic;
  grow(noise, segmentIdLimit(state.roads));
  const landing = assignmentLanding(state);
  // The tracked landing's last part landed since: `from` moved to its start, and the figures are the ones its parts wrote.
  const finished = before !== null && noise.landing >= 0 && traffic.from === noise.landing && before.from !== traffic.from && before.volume === traffic.volume;
  if (before && (finished || (before.from === traffic.from && (landing || before.volume === traffic.volume)))) {
    if (before.stamp !== traffic.stamp) stampsMoved(noise, state, before.stamp, note);
    if (finished) {
      walk(noise, state, noise.partsSeen, noise.landingParts, noise.landingParts, note);
      beganToHold(noise, state, before.from, traffic.from, note);
      noise.landing = -1;
    }
    if (landing) {
      // Parts up to this tick's, which the step may have landed already.
      const may = Math.min(landing.parts, state.tick - landing.land + 1);
      walk(noise, state, noise.landing === landing.start ? noise.partsSeen : 0, may, landing.parts, note);
      track(noise, landing, partLanded ? may : may - 1);
    }
    return;
  }
  walk(noise, state, 0, 1, 1, note);
  noise.landing = -1;
  // Every id walked: the landing under way, if any, is seen up to the tick before this, or this one's once it has landed.
  if (landing) track(noise, landing, Math.min(landing.parts, state.tick - landing.land + (partLanded ? 1 : 0)));
}

/** Notes that `landing`'s first `seen` parts are surely in `noise`. */
function track(noise: RoadNoise, landing: AssignmentLanding, seen: number): void {
  noise.landing = landing.start;
  noise.landingParts = landing.parts;
  noise.partsSeen = Math.max(0, seen);
}

/** Looks again at every segment id whose stamp in state differs from `old`. Past the end of either a stamp reads 0. */
function stampsMoved(noise: RoadNoise, state: SimState, old: Float64Array, note: NoteBox | undefined): void {
  const { stamp } = state.traffic;
  const ids = noise.strength.length;
  const shared = Math.min(old.length, stamp.length, ids);
  for (let seg = 0; seg < shared; seg++) if (old[seg] !== stamp[seg]) lookAgain(noise, state, seg, note);
  const end = Math.min(Math.max(old.length, stamp.length), ids);
  for (let seg = shared; seg < end; seg++) {
    if ((seg < old.length ? old[seg] : 0) !== (seg < stamp.length ? stamp[seg] : 0)) lookAgain(noise, state, seg, note);
  }
}

/** Looks again at every segment id stamped at or after `from` and before `to`: those that hold their figures once `from` moves to `to`. */
function beganToHold(noise: RoadNoise, state: SimState, from: number, to: number, note: NoteBox | undefined): void {
  const { stamp } = state.traffic;
  const end = Math.min(stamp.length, noise.strength.length);
  for (let seg = 0; seg < end; seg++) {
    const s = stamp[seg] as number;
    if (s >= from && s < to) lookAgain(noise, state, seg, note);
  }
}

/**
 * Looks again at every segment id `seg` with `seg % stride` from `first` up
 * to `last`, and brings each whose morning volume moved up to date: the ids
 * of an assignment's parts `first` to `last` of `stride`, or with a stride of
 * 1 every id.
 */
function walk(noise: RoadNoise, state: SimState, first: number, last: number, stride: number, note: NoteBox | undefined): void {
  // Read once: on a whole walk this looks at every segment id (CONTRIBUTING, "A red soak").
  const traffic = state.traffic;
  const net = state.roads;
  const limit = segmentIdLimit(net);
  const { seen } = noise;
  const { volume, from, stamp } = traffic;
  const stamps = stamp.length;
  const covered = from >= 0 ? Math.floor(volume.length / TRAFFIC_FIGURES) : 0;
  // `isRoadSegment`, over locals. Past the id limit no segment ever was, so each id there has stayed at nothing.
  const { segFlags, segNetwork } = net;
  const { band } = noise;
  for (let part = first; part < last; part++) {
    for (let seg = part; seg < limit; seg += stride) {
      const live = ((segFlags[seg] as number) & SEG_ALIVE) !== 0 && segNetwork[seg] === NETWORK_ROAD;
      // `trafficVolume` each way (#568), inline.
      const stamped = seg < stamps ? (stamp[seg] as number) : 0;
      const holds = live && seg < covered && stamped < from;
      const at = trafficIndex(seg, MORNING_PEAK, FORWARD);
      const v0 = holds ? (volume[at] as number) : 0;
      const v1 = holds ? (volume[at + 1] as number) : 0;
      if (v0 === seen[2 * seg] && v1 === seen[2 * seg + 1]) continue;
      // Inside both bands, on the stamp they were worked out at: the same noise and congestion (#569).
      const b = seg * BAND;
      if (live && band[b + 4] === stamped) {
        const sum = v0 + v1;
        if (sum >= (band[b] as number) && sum < (band[b + 1] as number)) {
          const l0 = loadOf(net, seg, MORNING_PEAK, FORWARD, v0);
          const l1 = loadOf(net, seg, MORNING_PEAK, BACKWARD, v1);
          const worst = l0 > l1 ? l0 : l1;
          if (worst >= (band[b + 2] as number) && worst < (band[b + 3] as number)) {
            seen[2 * seg] = v0;
            seen[2 * seg + 1] = v1;
            continue;
          }
        }
      }
      catchUpSegment(noise, state, seg, live, v0, v1, note);
    }
  }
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
 * Brings segment `seg`'s noise and congestion up to date, whose morning
 * volume moved to `v0` from A to B and `v1` back; `live` for a live road
 * segment. Noise hears both directions' cars together; congestion reads the
 * fuller direction (#568).
 */
function catchUpSegment(noise: RoadNoise, state: SimState, seg: number, live: boolean, v0: number, v1: number, note: NoteBox | undefined): void {
  const net = state.roads;
  const { grid, congestion, strength, shape, seen, band } = noise;
  seen[2 * seg] = v0;
  seen[2 * seg + 1] = v1;
  // Congestion reads the fuller direction, each against its own lanes (#568).
  let c = 0;
  const b = seg * BAND;
  // Its noise strength before tunnels, and whether its stamp is the one its bands were worked out at: then its shape, type and level are as they were.
  let plain = 0;
  let sameStamp = false;
  if (live) {
    const l0 = loadOf(net, seg, MORNING_PEAK, FORWARD, v0);
    const l1 = loadOf(net, seg, MORNING_PEAK, BACKWARD, v1);
    c = congestionPoints(l0 > l1 ? l0 : l1);
    // The bands this segment's figures may move in before its noise or congestion does (#569).
    const type = net.segType[seg] ?? 0;
    plain = noiseStrength(net, type, (v0 + v1) / PEAK_HOURS);
    const stamped = seg < state.traffic.stamp.length ? (state.traffic.stamp[seg] ?? 0) : 0;
    sameStamp = band[b + 4] === stamped;
    noiseBandInto(band, b, noiseOfType(net, type), plain);
    congestionBandInto(band, b + 2, c);
    band[b + 4] = stamped;
  } else band[b + 4] = -1;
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
  const was = strength[seg] as number;
  const o = seg * STRIDE;
  // Stamped before on the stamp it has now: the same stretch, and no tunnel took its noise, so its strength is the plain one (#1049).
  if (live && sameStamp && was > 0) {
    if (plain === was) return;
    if (plain > 0) {
      strength[seg] = plain;
      restamp(grid, shape, o, was, plain);
      if (note) note(BOX[0] as number, BOX[1] as number, BOX[2] as number, BOX[3] as number);
      return;
    }
  }
  const s = live ? noiseOf(state, seg, v0 + v1, fresh, 0) : 0;
  const same = was > 0 && s > 0 && sameShape(shape, o);
  if (s === was && (s === 0 || same)) return;
  strength[seg] = s;
  if (same) {
    // Where it was, at another strength: one pass, which changes what the two would and the same squares.
    restamp(grid, shape, o, was, s);
    if (note) note(BOX[0] as number, BOX[1] as number, BOX[2] as number, BOX[3] as number);
    return;
  }
  if (was > 0) {
    restamp(grid, shape, o, was, 0);
    if (note) note(BOX[0] as number, BOX[1] as number, BOX[2] as number, BOX[3] as number);
  }
  if (s > 0) {
    shape.set(fresh, o);
    restamp(grid, shape, o, 0, s);
    if (note) note(BOX[0] as number, BOX[1] as number, BOX[2] as number, BOX[3] as number);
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
