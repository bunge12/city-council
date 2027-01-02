// How the bikes on screen and the cars and buses give way to each other
// where their ways cross inside a junction (M6-16). The junction's own rules
// (`holdAtJunctions`) hold one road while another goes, but let all of one
// phase go together, and there a car turning right crosses the way of
// someone riding straight on beside it. Like the rest it is the client's
// drawing: nothing goes back to the sim.
//
// For each bike near or in a junction and each vehicle near or in the same
// one whose way crosses its own:
//
// - One that is on the crossing point, or too near it to stop, goes first.
// - Otherwise, if neither would be gone before the other comes, the one
//   that turns less goes first, and the bike where they turn alike: a car
//   turning right waits for a bike going straight, and a bike turning left
//   for the cars coming the other way.
// - The other waits at its stop line, or short of the point once it is past
//   the line. Held for `GIVE_WAY.mostWait` seconds it goes regardless.
// - A bus waits for nobody (cars/buses.ts), so a bike lets it by.

import { distanceAt, secondsAt, speedAt, type CarPath, type Crossing } from "../render/car-path";
import { CARS, CYCLISTS, GIVE_WAY, TRUCK_MODEL } from "../render/config";
import type { BusOnWay } from "./give-way";
import type { Car } from "./traffic-cars";
import { brakeOf, halfLength, halfWidth } from "./vehicle";

/** The index of the last point of `path` at or before `metres` along it. */
function pointAt(path: CarPath, metres: number): number {
  const { dist } = path;
  let lo = 0;
  let hi = dist.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((dist[mid] ?? 0) <= metres) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The first place path `p`, from `p0` to `p1` metres along it, crosses `q` from `q0` to `q1`, as the metres along each, or null. */
export function waysCross(p: CarPath, p0: number, p1: number, q: CarPath, q0: number, q1: number): { p: number; q: number } | null {
  const qFrom = pointAt(q, q0);
  for (let i = pointAt(p, p0); i + 1 < p.x.length && (p.dist[i] ?? 0) <= p1; i++) {
    const ax = p.x[i] ?? 0;
    const az = p.z[i] ?? 0;
    const rx = (p.x[i + 1] ?? 0) - ax;
    const rz = (p.z[i + 1] ?? 0) - az;
    for (let j = qFrom; j + 1 < q.x.length && (q.dist[j] ?? 0) <= q1; j++) {
      const bx = (q.x[j] ?? 0) - ax;
      const bz = (q.z[j] ?? 0) - az;
      const sx = (q.x[j + 1] ?? 0) - (q.x[j] ?? 0);
      const sz = (q.z[j + 1] ?? 0) - (q.z[j] ?? 0);
      const det = rx * sz - rz * sx;
      if (Math.abs(det) < 1e-9) continue;
      const u = (bx * sz - bz * sx) / det;
      const w = (bx * rz - bz * rx) / det;
      if (u < 0 || u > 1 || w < 0 || w > 1 || Math.abs((p.y[i] ?? 0) - (q.y[j] ?? 0)) > 3) continue;
      const at = { p: (p.dist[i] ?? 0) + u * ((p.dist[i + 1] ?? 0) - (p.dist[i] ?? 0)), q: (q.dist[j] ?? 0) + w * ((q.dist[j + 1] ?? 0) - (q.dist[j] ?? 0)) };
      if (at.p >= p0 && at.p <= p1 && at.q >= q0 && at.q <= q1) return at;
    }
  }
  return null;
}

/** Where a bike's way and another's meet in the junction: where they cross, or the ends of both where they come out too near each other to go side by side. Cars and bikes from one road (`together`) keep their gaps in the lane instead; a bus keeps none. */
function meetIn(bike: CarPath, b: Crossing, path: CarPath, x: Crossing, half: number, together: boolean): { p: number; q: number } | null {
  const crossed = waysCross(bike, b.entry, b.exit, path, x.entry, x.exit);
  if (crossed || b.to !== x.to || (together && b.from === x.from)) return crossed;
  const [p, q] = [pointAt(bike, b.exit + 1e-6), pointAt(path, x.exit + 1e-6)];
  const apart = Math.hypot((bike.x[p] ?? 0) - (path.x[q] ?? 0), (bike.z[p] ?? 0) - (path.z[q] ?? 0));
  return apart < CYCLISTS.width / 2 + half ? { p: b.exit, q: x.exit } : null;
}

/** How far a way turns through junction `x`: 0 straight on, 1 a right angle, 2 back on itself. */
function turnOf(path: CarPath, x: Crossing): number {
  const way = (metres: number): readonly [number, number] => {
    const i = Math.min(pointAt(path, metres), path.x.length - 2);
    const dx = (path.x[i + 1] ?? 0) - (path.x[i] ?? 0);
    const dz = (path.z[i + 1] ?? 0) - (path.z[i] ?? 0);
    const l = Math.hypot(dx, dz) || 1;
    return [dx / l, dz / l];
  };
  const [ax, az] = way(Math.max(0, x.entry - 1));
  const [bx, bz] = way(x.exit);
  return 1 - (ax * bx + az * bz);
}

/** Two turns this near each other are alike. */
const ALIKE = 0.25;
/** Metres a second one that stands is reckoned to come on at. */
const SETS_OFF = 3;

/** A bike or a car at the junction ahead of it or in it. */
interface Near {
  car: Car;
  /** Its index in the stops. */
  k: number;
  x: Crossing;
  d: number;
  half: number;
  v: number;
  stopping: number;
}

/** A way's crossing point as one vehicle comes to it: metres until its front is at it and until its back is past it, and where it would stop short of it. */
interface Coming {
  to: number;
  past: number;
  stop: number;
}

function coming(n: Pick<Near, "d" | "half">, at: number, otherHalfWidth: number): Coming {
  const room = otherHalfWidth + CYCLISTS.crossing.clear;
  return { to: at - room - n.half - n.d, past: at + room + n.half - n.d, stop: at - room };
}

/** Whether `n` can still stop short of `c`. */
function canStop(n: Near, c: Coming): boolean {
  return n.stopping <= c.to || (n.v < 0.3 && c.to > 0);
}

/**
 * Brings the stops (`stops`, from holdAtJunctions: the cars' and then the
 * riders', metres along each one's path) back where a bike and another
 * vehicle would meet inside a junction, for the one that waits.
 */
export function riderRules(cars: readonly Car[], riders: readonly Car[], stops: Float64Array, buses: readonly BusOnWay[], seconds: number): void {
  if (riders.length === 0) return;
  const at = new Map<number, Near[]>();
  const nearOf = (car: Car, k: number): Near | null => {
    const x = car.path.crossings[car.crossing];
    // One that waits at the line already is no one's concern.
    if (!x || (stops[k] ?? Infinity) < Infinity) return null;
    const d = distanceAt(car.path, car.seconds);
    if (x.line - d > CYCLISTS.crossing.ahead) return null;
    const speed = speedAt(car.path, car.seconds) * car.rate;
    const v = Number.isFinite(speed) ? speed : 0;
    return { car, k, x, d, half: halfLength(car.model), v, stopping: (v * v) / (2 * brakeOf(car.model)) + v * CARS.mostSecondsPerFrame };
  };
  const bikes: Near[] = [];
  riders.forEach((car, i) => {
    const n = nearOf(car, cars.length + i);
    if (!n) return;
    bikes.push(n);
    at.set(n.x.node, []);
  });
  if (bikes.length === 0) return;
  cars.forEach((car, k) => {
    const node = car.path.crossings[car.crossing]?.node;
    const group = node === undefined ? undefined : at.get(node);
    const n = group ? nearOf(car, k) : null;
    if (n) group?.push(n);
  });
  const held = new Set<Car>();
  const wait = (n: Near, c: Coming, other: Coming, forBus = false): void => {
    held.add(n.car);
    // A bus always moves on, so the wait for one is not cut short.
    if (forBus) n.car.yielded = 0;
    else if ((n.car.yielded ?? 0) >= (other.to <= 0 ? CYCLISTS.crossing.standing : GIVE_WAY.mostWait)) return;
    const atLine = n.d + n.half <= n.x.line && n.stopping <= n.x.line - n.d - n.half;
    stops[n.k] = Math.min(stops[n.k] ?? Infinity, atLine ? n.x.line : c.stop);
  };
  for (const b of bikes) {
    for (const o of [...(at.get(b.x.node) ?? []), ...bikes.filter((r) => r.k > b.k && r.x.node === b.x.node)]) {
      const point = meetIn(b.car.path, b.x, o.car.path, o.x, halfWidth(o.car.model), true);
      if (!point) continue;
      const bike = coming(b, point.p, halfWidth(o.car.model));
      const other = coming(o, point.q, halfWidth(b.car.model));
      if (bike.past <= 0 || other.past <= 0) continue;
      const [bv, ov] = [Math.max(SETS_OFF, b.v), Math.max(SETS_OFF, o.v)];
      // One is gone before the other comes.
      const spare = CYCLISTS.crossing.seconds;
      const clear = bike.past / bv + spare < other.to / ov || other.past / ov + spare < bike.to / bv;
      const [bikeStops, otherStops] = [canStop(b, bike), canStop(o, other)];
      if ((clear && bikeStops && otherStops) || (!bikeStops && !otherStops)) continue;
      const turns = turnOf(b.car.path, b.x) - turnOf(o.car.path, o.x);
      if (!otherStops || (bikeStops && turns > ALIKE)) wait(b, bike, other);
      else wait(o, other, bike);
    }
    for (const bus of buses) {
      const d = distanceAt(bus.path, bus.seconds);
      const x = bus.path.crossings.find((c) => c.node === b.x.node && c.exit > d - bus.half);
      if (!x || x.entry > d + GIVE_WAY.busAhead) continue;
      const point = meetIn(b.car.path, b.x, bus.path, x, halfWidth(TRUCK_MODEL), false);
      if (!point) continue;
      const bike = coming(b, point.p, halfWidth(TRUCK_MODEL));
      if (bike.past <= 0 || !canStop(b, bike)) continue;
      const c = coming({ d, half: bus.half }, point.q, halfWidth(b.car.model));
      const after = (metres: number): number => (secondsAt(bus.path, d + metres) - bus.seconds) / bus.pace;
      const v = Math.max(SETS_OFF, b.v);
      if (c.past <= 0 || bike.past / v + GIVE_WAY.busRoom < after(c.to) || after(c.past) < bike.to / v) continue;
      wait(b, bike, c, true);
    }
  }
  for (const list of [cars, riders]) {
    for (const car of list) {
      if (!car.yielded && !held.has(car)) continue;
      // It keeps its turn until it is through, then starts again.
      if (held.has(car)) {
        if (car.rate < 0.05) car.yielded = (car.yielded ?? 0) + seconds;
      } else car.yielded = 0;
    }
  }
}
