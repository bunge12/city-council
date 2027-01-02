// How the people and the cars on screen give way to each other where a walk
// crosses a road (#1119). Both are the client's drawing: a car held for
// someone arrives later on screen, a person waits at the kerb, and nothing
// goes back to the sim, whose travel times stay as they are.
//
// The rules, each frame:
//
// - A car that can stop short of a crossing stops for anyone on it who has
//   not yet passed its lane, and for anyone waiting to step out. Held for
//   `GIVE_WAY.mostWait` seconds it takes its turn: those waiting let it by,
//   and it goes once the road ahead of it is clear.
// - A person steps out once no car is on the crossing or too near to stop.
//   At a junction with lights they also wait until the road they cross has
//   red, for long enough to get over.
// - Someone part way over stops short of a lane a car is driving through.
// - A bus stops for people already on a crossing (cars/bus-spacing.ts), and for
//   nobody at the kerb, so people let it by: no one steps out who would meet it
//   in its lane, unless it stands waiting short of their crossing.

import { distanceAt, placeAt, secondsAt, speedAt, type CarPath, type CarPlace, type Crossing } from "../render/car-path";
import { CARS, GIVE_WAY, WALKERS } from "../render/config";
import { brakeOf, halfLength } from "./vehicle";
import { WALKING_SPEED } from "./walk-path";
import type { Car } from "./traffic-cars";

/** Someone on the road: metres along the crossing's line, and which way they walk it. */
interface OnFoot {
  q: number;
  dir: 1 | -1;
}

/** A road being crossed on foot, as a straight line from kerb to kerb. */
export interface FootCrossing {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  y: number;
  length: number;
  /** Those on the road. */
  on: OnFoot[];
  /** Whether anyone at the kerb would step out now if the cars let them. */
  asking: boolean;
}

/** A bus's way: its path, how far along it the bus is in the path's seconds, how many of those it drives in a real one, the share of that it makes behind another bus (#1136), and half its length. */
export interface BusOnWay {
  path: CarPath;
  seconds: number;
  pace: number;
  rate?: number;
  /** Metres along its path its middle may drive to as it is: what it holds (#1136). */
  end?: number;
  half: number;
}

/** When a bus is on a crossing: real seconds from now until its front reaches the line and its back leaves it, and where along the line. */
interface BusMeeting {
  from: number;
  to: number;
  p: number;
}

/** Where a car's path runs over a crossing. */
interface Meeting {
  /** Metres from the car's front to the crossing's line, below 0 once the front is over it. */
  nose: number;
  /** Metres the car has to drive until its back is over the line. */
  tail: number;
  /** Metres along the crossing's line where the car's middle crosses it. */
  p: number;
  /** Metres along the car's path of the line. */
  at: number;
}

/** Metres a second people are drawn walking at, before their own pace. */
const PACE = WALKING_SPEED * WALKERS.timeScale;

/** A car with what the rules ask of it again and again, worked out once a frame. */
interface Moving {
  car: Car;
  /** Its speed on screen now, metres a second. */
  v: number;
  /** Metres it needs to stop, braking as hard as it can. */
  stopping: number;
}

interface Traffic {
  cars: Moving[];
  byId: Map<number, Car>;
}

function trafficOf(list: readonly Car[]): Traffic {
  const cars = list.map((car) => {
    const at = speedAt(car.path, car.seconds) * car.rate;
    const v = Number.isFinite(at) ? at : 0;
    return { car, v, stopping: (v * v) / (2 * brakeOf(car.model)) };
  });
  return { cars, byId: new Map(list.map((c) => [c.id, c])) };
}

/** The first place `car`'s path runs over `c`'s line, from its back to `ahead` metres past its front, or null. */
export function meetingOf(car: Car, c: FootCrossing, ahead: number): Meeting | null {
  const half = halfLength(car.model);
  const reach = half + ahead + c.length;
  const mx = (c.ax + c.bx) / 2 - car.at.x;
  const mz = (c.az + c.bz) / 2 - car.at.z;
  if (mx * mx + mz * mz > reach * reach) return null;
  const path = car.path;
  const d = distanceAt(path, car.seconds);
  const at = lineMet(path, c, d - half - GIVE_WAY.clear, d + half + ahead);
  if (!at) return null;
  return { nose: at.at - d - half, tail: at.at - d + half, p: at.p, at: at.at };
}

/** The first place `path` runs over `c`'s line between `from` and `to` metres along it. */
function lineMet(path: CarPath, c: FootCrossing, from: number, to: number): { at: number; p: number } | null {
  const { x, y, z, dist } = path;
  const lx = c.bx - c.ax;
  const lz = c.bz - c.az;
  let lo = 0;
  let hi = dist.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((dist[mid] ?? 0) <= from) lo = mid;
    else hi = mid;
  }
  for (let i = lo; i + 1 < dist.length && (dist[i] ?? 0) <= to; i++) {
    const x0 = x[i] ?? 0;
    const z0 = z[i] ?? 0;
    const dx = (x[i + 1] ?? 0) - x0;
    const dz = (z[i + 1] ?? 0) - z0;
    const det = dx * lz - dz * lx;
    if (Math.abs(det) < 1e-9) continue;
    const u = ((c.ax - x0) * lz - (c.az - z0) * lx) / det;
    const w = ((c.ax - x0) * dz - (c.az - z0) * dx) / det;
    if (u < 0 || u > 1 || w < 0 || w > 1) continue;
    // A road over or under it is not the one crossed.
    if (Math.abs((y[i] ?? 0) - c.y) > 3) continue;
    const at = (dist[i] ?? 0) + u * ((dist[i + 1] ?? 0) - (dist[i] ?? 0));
    if (at < from || at > to) continue;
    return { at, p: w * c.length };
  }
  return null;
}

/** Whether anyone on foot on one of `crossings` is in the lane of a bus on `path`, or has yet to cross it, where it runs over their crossing between `from` and `to` metres along it (#1136). */
export function peopleBetween(path: CarPath, from: number, to: number, crossings: readonly FootCrossing[]): boolean {
  return crossings.some((c) => {
    if (c.on.length === 0) return false;
    const m = lineMet(path, c, from, to);
    return m !== null && c.on.some((o) => inWay(o, m.p));
  });
}

/** Whether someone at `o` has still to cross, or is in, the lane of a car that meets the line at `p`. */
function inWay(o: OnFoot, p: number): boolean {
  return (p - o.q) * o.dir > -GIVE_WAY.lane;
}

/** Whether a car has waited long enough for people at the crossing it meets at `m` that it goes next, unless the car ahead stands with no room past the crossing. */
function takesTurn(car: Car, m: Meeting, { byId }: Traffic): boolean {
  if (car.gaveWay < GIVE_WAY.mostWait || Math.abs(car.gaveAt - m.at) > 1) return false;
  const ahead = car.leader >= 0 ? byId.get(car.leader) : undefined;
  if (!ahead || ahead.rate >= 0.05) return true;
  return Math.hypot(ahead.at.x - car.at.x, ahead.at.z - car.at.z) - halfLength(ahead.model) - halfLength(car.model) > m.tail + CARS.minGap;
}

/**
 * Brings each car's stop (`stops`, from holdAtJunctions, metres along its
 * path) back to the near edge of a crossing it has to wait at for people.
 * A car too near to stop drives on; no one has stepped out in front of it.
 */
export function stopForPeople(list: readonly Car[], stops: Float64Array, crossings: readonly FootCrossing[], seconds: number): void {
  const held = new Uint8Array(list.length);
  const traffic = trafficOf(crossings.length > 0 ? list : []);
  for (const c of crossings) {
    if (c.on.length === 0 && !c.asking) continue;
    for (const [k, { car, v, stopping }] of traffic.cars.entries()) {
      const m = meetingOf(car, c, stopping + v * CARS.mostSecondsPerFrame + GIVE_WAY.notice);
      if (!m || m.nose < GIVE_WAY.clear || stopping > m.nose - GIVE_WAY.clear) continue;
      // For someone still at the kerb it stops only if it can do so at its line, not with a jolt past it.
      const atLine = v < 0.5 || stopping + v * seconds <= m.nose - GIVE_WAY.halfWidth - CARS.stopShort;
      if (!c.on.some((o) => inWay(o, m.p)) && !(c.asking && atLine && !takesTurn(car, m, traffic))) continue;
      held[k] = 1;
      if (car.rate < 0.05 && m.at - GIVE_WAY.halfWidth <= (stops[k] ?? Infinity) && Math.abs(car.gaveAt - m.at) > 1) {
        car.gaveAt = m.at;
        car.gaveWay = 0;
      }
      stops[k] = Math.min(stops[k] ?? Infinity, m.at - GIVE_WAY.halfWidth);
    }
  }
  for (let k = 0; k < list.length; k++) {
    const car = list[k] as Car;
    // Only what it waits for people counts, not its wait for the light or its turn; and once its front is over the crossing it has had its turn.
    if (car.stoppedAt >= 0 || (car.gaveWay > 0 && distanceAt(car.path, car.seconds) + halfLength(car.model) > car.gaveAt)) car.gaveWay = 0;
    else if (held[k] === 1 && car.rate < 0.05) car.gaveWay += seconds;
  }
}

/** The cars on `c` or near enough to matter to someone crossing it, each with where it meets the line. */
function meetingsOn(c: FootCrossing, traffic: Traffic): (Moving & Meeting)[] {
  const out: (Moving & Meeting)[] = [];
  for (const one of traffic.cars) {
    const m = meetingOf(one.car, c, roomFor(one) + GIVE_WAY.notice);
    if (m && m.tail >= -GIVE_WAY.clear) out.push({ ...one, ...m });
  }
  return out;
}

/** The buses still to pass over `c` on their way to their next stops. */
function busesOver(c: FootCrossing, buses: readonly BusOnWay[]): BusMeeting[] {
  const out: BusMeeting[] = [];
  for (const { path, seconds, pace, rate = 1, end = Infinity, half } of buses) {
    const d = distanceAt(path, seconds);
    const m = lineMet(path, c, d - half - GIVE_WAY.clear, d + half + GIVE_WAY.busAhead);
    if (!m) continue;
    const after = (metres: number): number => (secondsAt(path, metres) - seconds) / pace;
    // One that waits short of the crossing, at a light or behind others, stops for whoever is on it when it may go on.
    if (rate < 0.05 && end + half < m.at - GIVE_WAY.clear) continue;
    // One that stops with its back over the line stands there. One held up by another bus may set off again at any
    // time, so it comes no later than at its own pace, and is gone no sooner than at the pace it makes now.
    out.push({ from: after(m.at - half - GIVE_WAY.clear), to: m.at + half > path.length || rate < 0.05 ? Infinity : after(m.at + half + GIVE_WAY.clear) / rate, p: m.p });
  }
  return out;
}

/** Whether nobody who steps out now would be in a bus's lane as it passes, however fast they walk. */
function busesLet(near: readonly BusMeeting[], length: number, dir: 1 | -1): boolean {
  return near.every((m) => {
    const lane = dir > 0 ? m.p : length - m.p;
    const enters = (lane - GIVE_WAY.lane) / (PACE * (1 + WALKERS.paceSpread));
    const leaves = (lane + GIVE_WAY.lane + GIVE_WAY.spacing * GIVE_WAY.deep) / (PACE * (1 - WALKERS.paceSpread));
    return m.from > leaves + GIVE_WAY.busRoom || m.to < enters;
  });
}

/** Metres a car needs to stop for someone who steps out now, without braking as hard as it can, and for the frame it takes to see them. */
function roomFor({ v, stopping }: Moving): number {
  return stopping / GIVE_WAY.gentle + v * (CARS.mostSecondsPerFrame + 0.1) + (v > 0.3 ? 1 : 0) + GIVE_WAY.clear;
}

/** Whether the cars let someone step out: none on the crossing, none too near to stop, and none whose turn it is. */
function mayStep(near: readonly (Moving & Meeting)[], traffic: Traffic): boolean {
  return near.every((m) => m.nose >= roomFor(m) && !takesTurn(m.car, m, traffic));
}

/**
 * How far someone at `q`, walking `dir`, may go on toward `next`: up to the
 * lane of a car on the crossing or too near to stop, or of a bus about to
 * pass, if they are not in it yet.
 */
function goOn(near: readonly (Moving & Meeting)[], buses: readonly BusMeeting[], q: number, dir: 1 | -1, next: number): number {
  let to = next;
  for (const m of near) {
    if (m.nose >= m.stopping + GIVE_WAY.clear) continue;
    const edge = m.p - dir * GIVE_WAY.lane;
    if ((edge - q) * dir >= 0 && (to - edge) * dir > 0) to = edge;
  }
  for (const m of buses) {
    // Time to get through its lane before it comes, or it has gone by.
    if (m.to <= 0 || m.from > (2 * GIVE_WAY.lane) / (PACE * (1 - WALKERS.paceSpread)) + GIVE_WAY.busRoom) continue;
    const edge = m.p - dir * GIVE_WAY.lane;
    if ((edge - q) * dir >= 0 && (to - edge) * dir > 0) to = edge;
  }
  return to;
}

/** Whether someone may cross a road whose light is `light(ahead)` in `ahead` seconds, if they take `takes` to get over: on red that lasts, or that has just begun, or where there is no light. */
function lightLets(light: (ahead: number) => "green" | "amber" | "red" | null, takes: number): boolean {
  if (light(0) === null) return true;
  if (light(0) !== "red") return false;
  if (light(-GIVE_WAY.freshRed) !== "red") return true;
  // Red all the way over, not only at both ends with a green between.
  for (let s = Math.min(1, takes); s < takes; s++) if (light(s) !== "red") return false;
  return light(takes) === "red";
}

/** What walks change as they go: part of a `Walker`. */
export interface OnWalk {
  id: number;
  path: CarPath;
  seconds: number;
  pace: number;
  waiting: number;
  stands: boolean;
}

export interface Around {
  cars: readonly Car[];
  buses?: readonly BusOnWay[];
  /** The light road `seg` has at `node`, `ahead` real seconds from now, or null where there are none that change. */
  light?: ((node: number, seg: number, ahead: number) => "green" | "amber" | "red" | null) | undefined;
  /** One number for each road and end crossed, whichever way it is walked. */
  keyOf: (c: Crossing) => number;
}

/**
 * Moves everyone in `list` on by `moved` real seconds, waiting at the kerb
 * and giving way to the cars as they cross. Returns the roads being crossed
 * or waited at, which the cars stop for on their next frame.
 */
export function walkOn(list: readonly OnWalk[], moved: number, { cars, buses = [], light, keyOf }: Around): Map<number, FootCrossing> {
  const traffic = trafficOf(cars);
  const spot: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
  const now = new Map<number, FootCrossing>();
  /** Whether the cars and the light let someone step out, by crossing and the way it is walked. */
  const lets = new Map<number, { cars: boolean; light: boolean }>();
  /** The places taken by those waiting, by the same key. */
  const taken = new Map<number, number>();
  const meetings = new Map<FootCrossing, (Moving & Meeting)[]>();
  const nearOf = (line: FootCrossing): (Moving & Meeting)[] => {
    let near = meetings.get(line);
    if (!near) meetings.set(line, (near = meetingsOn(line, traffic)));
    return near;
  };
  const passing = new Map<FootCrossing, BusMeeting[]>();
  const busesAt = (line: FootCrossing): BusMeeting[] => {
    let over = passing.get(line);
    if (!over) passing.set(line, (over = busesOver(line, buses)));
    return over;
  };
  const around = list.map((w) => {
    const d = distanceAt(w.path, w.seconds);
    const c = w.path.crossings.find((x) => x.exit > d);
    if (!c || d < c.entry - 2 * GIVE_WAY.spacing * GIVE_WAY.deep) return null;
    const key = keyOf(c);
    placeAt(w.path, secondsAt(w.path, c.entry), spot);
    const [x0, z0] = [spot.x, spot.z];
    let line = now.get(key);
    if (!line) {
      const y = spot.y;
      placeAt(w.path, secondsAt(w.path, c.exit), spot);
      line = { ax: x0, az: z0, bx: spot.x, bz: spot.z, y, length: c.exit - c.entry, on: [], asking: false };
      now.set(key, line);
    }
    const dir: 1 | -1 = Math.hypot(x0 - line.ax, z0 - line.az) <= Math.hypot(x0 - line.bx, z0 - line.bz) ? 1 : -1;
    const way = key * 2 + (dir > 0 ? 0 : 1);
    if (w.waiting >= 0) taken.set(way, (taken.get(way) ?? 0) | (1 << w.waiting));
    return { d, c, line, dir, way };
  });
  list.forEach((w, i) => {
    const a = around[i];
    const step = moved * w.pace * PACE;
    w.stands = false;
    if (!a) {
      w.waiting = -1;
      w.seconds += moved * w.pace;
      return;
    }
    const { d, c, line, dir, way } = a;
    const q = (at: number): number => (dir > 0 ? at - c.entry : line.length - (at - c.entry));
    let to = d + step;
    if (d >= c.entry) {
      w.waiting = -1;
      const q1 = q(Math.min(to, c.exit));
      const go = goOn(nearOf(line), busesAt(line), q(d), dir, q1);
      if (go !== q1) {
        to = c.entry + (dir > 0 ? go : line.length - go);
        w.stands = to - d < step / 2;
      }
    } else {
      let place = w.waiting;
      if (place < 0) {
        const full = taken.get(way) ?? 0;
        place = 0;
        while (place < GIVE_WAY.deep && full & (1 << place)) place++;
        if (place === GIVE_WAY.deep) place = w.id % GIVE_WAY.deep;
      }
      const kerb = c.entry - GIVE_WAY.kerb;
      if (to >= kerb - place * GIVE_WAY.spacing) {
        let may = lets.get(way);
        if (!may) {
          const takes = line.length / (PACE * (1 - WALKERS.paceSpread));
          const onRed = lightLets((s) => light?.(c.node, c.from, s) ?? null, takes);
          may = { light: onRed, cars: onRed && busesLet(busesAt(line), line.length, dir) && mayStep(nearOf(line), traffic) };
          lets.set(way, may);
        }
        if (may.light && may.cars) w.waiting = -1;
        else {
          w.waiting = place;
          taken.set(way, (taken.get(way) ?? 0) | (1 << place));
          to = Math.max(d, kerb - place * GIVE_WAY.spacing);
          w.stands = to - d < step / 2;
          if (may.light) line.asking = true;
        }
      }
    }
    w.seconds = to >= d + step ? w.seconds + moved * w.pace : secondsAt(w.path, to);
    if (w.waiting < 0 && to > c.entry - GIVE_WAY.kerb && to < c.exit) line.on.push({ q: Math.max(0, Math.min(line.length, q(to))), dir });
  });
  return now;
}
