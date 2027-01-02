// How the buses on screen keep clear of each other (#1136, cars/buses.ts).
// Like all that moves on screen this is the client's drawing: the sim's ride
// times and waits stay as they are.
//
// Each bus near the point looked at holds a stretch of its own path: where it
// stands now, and on as far as it may need to stop. No two hold ground that
// overlaps, and a bus drives only on what it holds, so none ever touches
// another, whatever their roads, turns and speeds:
//
// - Each frame a bus asks for more of its path, a step at a time, up to what
//   its speed needs. A step is refused where the bus would stand on ground
//   another holds, or nearer than `BUSES.minGap` behind it. It slows to stop
//   at the end of what it holds.
// - A junction, and a turn round at the end of a line, is held whole or not
//   at all: a bus waits short of it until it can drive right through and off
//   it, so it never stands in the way there.
// - Those that have waited longest ask first. Once a bus has waited
//   `BUSES.turnWait` seconds for a junction or a turn, nobody else drives onto
//   it who is not on it yet, so a steady flow lets it in.
// - What else is on the road counts too (`RoadAhead`): a bus takes no ground a
//   car is on or cannot stop short of, takes a junction on green, and waits
//   for the cars already on it and for people on a crossing.
// - Buses may still come to wait for each other in a ring, as two do that
//   turn round at one stop from either side. Nothing on the road would end
//   that, so after `BUSES.knotWait` seconds one of them is given up
//   (`step`'s answer): buses.ts takes it off and brings it on again where
//   there is room. So is one that stood behind the same cars for
//   `BUSES.carWait`, which may wait for it to turn, and one that stood on its
//   way for `BUSES.mostWait`, as where a few streets carry more buses than
//   fit. Only the one the camera follows stays, and drives on past the cars.

import { BUSES, CARS } from "../render/config";
import type { CarPath, Crossing } from "../render/car-path";

/** Where a bus stands: its middle and the way it faces. */
export interface BusPose {
  x: number;
  y: number;
  z: number;
  heading: number;
}

/** A bus and where it is on its path before this frame's move. */
export interface SpacedBus {
  id: number;
  path: CarPath;
  /** Metres along its path of its middle. */
  metres: number;
  /** Real metres a second it drives at with nothing in its way. */
  free: number;
  standing: boolean;
}

export interface BusSize {
  length: number;
  width: number;
}

/** What is on the road besides the buses, as it is this frame. */
export interface RoadAhead {
  /**
   * Whether a car is on the ground of a bus at `pose`, `ahead` metres in front of it included, for a bus that is at
   * `from` now. One ahead of it going the same way is where it could stop by, and one behind it is no matter.
   */
  car(pose: BusPose, ahead: number, from: BusPose): boolean;
  /** What the light at `crossing` says to a bus `seconds` from it, `near` if it is about to drive onto it: whether it may go. Where there is none, a bus that has to yield comes up to the junction first. */
  green(crossing: Crossing, seconds: number, near: boolean): boolean;
  /** Whether a car is on a way over the junction at `crossing` that crosses that of a bus on `path`, or too near to stop. */
  cars(path: CarPath, crossing: Crossing): boolean;
  /** Whether anyone on foot is in the way between `from` and `to` metres along `path`. */
  people(path: CarPath, from: number, to: number): boolean;
}

/** A junction a bus holds, or has waited for so long that it is its turn: no car whose way crosses the bus's may drive onto it (`holdAtJunctions`). */
export interface HeldJunction {
  path: CarPath;
  crossing: Crossing;
}

/** Buses further apart in height than this are on roads over each other. */
const LEVEL = 3;
/** Metres between the places along its path a bus is tried at. */
const STEP = 1.5;
/** The cosine of the most a bus that drives straight faces off its road. */
const STRAIGHT = 0.999;
/** The cells, in metres, that buses are looked up by. */
const CELL = 20;

/**
 * Whether two buses overlap or come within `room` metres of it. `ahead` metres in front of `a` count as part of it.
 * `other` is the size of `b` where it is no bus.
 */
export function busesTouch(a: BusPose, b: BusPose, size: BusSize, room = 0, ahead = 0, other: BusSize = size): boolean {
  const far = (size.length + size.width + other.length + other.width) / 2 + room + ahead;
  if (Math.abs(b.x - a.x) > far || Math.abs(b.z - a.z) > far) return false;
  const ca = Math.cos(a.heading);
  const sa = Math.sin(a.heading);
  const dx = b.x - a.x - (ca * ahead) / 2;
  const dz = b.z - a.z - (sa * ahead) / 2;
  const hl = size.length / 2;
  const hw = size.width / 2;
  const al = hl + ahead / 2;
  const bl = other.length / 2;
  const bw = other.width / 2;
  if (Math.abs(a.y - b.y) > LEVEL || dx * dx + dz * dz > (al + bl + hw + bw + room) ** 2) return false;
  const cb = Math.cos(b.heading);
  const sb = Math.sin(b.heading);
  const cos = Math.abs(ca * cb + sa * sb);
  const sin = Math.abs(ca * sb - sa * cb);
  // Apart along either one's length or across it, they do not touch.
  return Math.abs(dx * ca + dz * sa) < al + bl * cos + bw * sin + room
    && Math.abs(dz * ca - dx * sa) < hw + bl * sin + bw * cos + room
    && Math.abs(dx * cb + dz * sb) < bl + al * cos + hw * sin + room
    && Math.abs(dz * cb - dx * sb) < bw + al * sin + hw * cos + room;
}

/** The point of `path` `metres` along it, written into `out`. */
function pointAlong(path: CarPath, metres: number, out: { x: number; y: number; z: number }): void {
  const { x, y, z, dist } = path;
  let lo = 0;
  let hi = dist.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((dist[mid] ?? 0) <= metres) lo = mid;
    else hi = mid;
  }
  const d = (dist[hi] ?? 0) - (dist[lo] ?? 0);
  const u = d > 0 ? (metres - (dist[lo] ?? 0)) / d : 0;
  out.x = (x[lo] ?? 0) + ((x[hi] ?? 0) - (x[lo] ?? 0)) * u;
  out.y = (y[lo] ?? 0) + ((y[hi] ?? 0) - (y[lo] ?? 0)) * u;
  out.z = (z[lo] ?? 0) + ((z[hi] ?? 0) - (z[lo] ?? 0)) * u;
}

const [tail, nose] = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];

/** Where a bus is drawn with its middle `metres` along `path`: its two ends follow the path `BUSES.axle` each way, no further than the path runs. */
export function poseAt(path: CarPath, metres: number): BusPose {
  const m = Math.max(0, Math.min(path.length, metres));
  const reach = Math.min(BUSES.axle, m, path.length - m);
  // At an end it faces along the path there.
  const near = Math.max(reach, 0.1);
  pointAlong(path, m - near, tail);
  pointAlong(path, m + near, nose);
  const heading = Math.atan2(nose.z - tail.z, nose.x - tail.x);
  return { x: (nose.x + tail.x) / 2, y: (nose.y + tail.y) / 2, z: (nose.z + tail.z) / 2, heading };
}

/** A stretch of a path held whole: metres along it of the bus's middle where it waits for it, and where it is off it. */
export interface Whole {
  from: number;
  to: number;
}

const wholes = new WeakMap<CarPath, Whole[]>();

/** The junctions `path` crosses and the places it turns round at, in order, those a bus cannot stand between as one. */
export function wholesOf(path: CarPath, length: number): Whole[] {
  const known = wholes.get(path);
  if (known) return known;
  const half = length / 2;
  const all: Whole[] = path.crossings.map((c) => ({ from: c.line - half - BUSES.shortOfLine, to: c.exit + half }));
  const heading = (m: number): number => poseAt(path, m).heading;
  // A turn round, where the path comes back the other way within `turnSpan` metres, and a sharp bend: one at a corner
  // of two roads, or on and off a bus station's lot, where a bus swings over the lane beside its own.
  const span = BUSES.turnSpan;
  const sharp = (most: number): Whole[] => {
    const found: Whole[] = [];
    for (let m = 0, last: Whole | null = null; m + span <= path.length; m += STEP) {
      if (Math.cos(heading(m) - heading(m + span)) >= most) last = null;
      else if (last) last.to = m + span;
      else found.push((last = { from: m, to: m + span }));
    }
    // It is off it once it drives straight again, and may stand there behind one that waits to turn round from the other side.
    for (const w of found) {
      const out = heading(w.to);
      while (w.to - STEP > w.from && Math.cos(heading(w.to - STEP) - out) > STRAIGHT) w.to -= STEP;
    }
    return found;
  };
  all.push(...sharp(-0.7));
  for (const w of sharp(BUSES.sharpBend)) {
    const into = heading(w.from);
    while (w.from + STEP < w.to && Math.cos(heading(w.from + STEP) - into) > STRAIGHT) w.from += STEP;
    // It waits half its length short of the bend, clear of one that swings round it the other way.
    all.push({ from: Math.max(0, w.from - half), to: w.to });
  }
  all.sort((p, q) => p.from - q.from);
  const out: Whole[] = [];
  for (const w of all) {
    const last = out.at(-1);
    if (last && w.from < last.to) last.to = Math.max(last.to, w.to);
    else out.push({ ...w });
  }
  for (const w of out) w.to = Math.min(path.length, w.to);
  wholes.set(path, out);
  return out;
}

const ways = new WeakMap<Crossing, WeakMap<Crossing, boolean>>();

/** Metres between the middles of a bus's way and a car's, or less, where the two do not pass each other. */
export const WAY_WIDTH = 2.6;

/** Whether two ways through one junction come within `WAY_WIDTH` of each other. Two that come in by the same lane follow one another. */
export function waysCross(a: CarPath, p: Crossing, b: CarPath, q: Crossing): boolean {
  const known = ways.get(p)?.get(q);
  if (known !== undefined) return known;
  const points = (path: CarPath, c: Crossing): { x: number; z: number }[] => {
    const n = Math.max(1, Math.ceil((c.exit - c.entry) / STEP));
    return Array.from({ length: n + 1 }, (_, k) => {
      const at = { x: 0, y: 0, z: 0 };
      pointAlong(path, c.entry + ((c.exit - c.entry) * k) / n, at);
      return at;
    });
  };
  const others = points(b, q);
  const mine = points(a, p);
  const [u0, v0] = [mine[0] ?? { x: 0, z: 0 }, others[0] ?? { x: 0, z: 0 }];
  const sameLane = p.from === q.from && Math.hypot(u0.x - v0.x, u0.z - v0.z) < CARS.laneTolerance;
  const cross = !sameLane && mine.some((u) => others.some((v) => Math.hypot(u.x - v.x, u.z - v.z) < WAY_WIDTH));
  let row = ways.get(p);
  if (!row) ways.set(p, (row = new WeakMap()));
  row.set(q, cross);
  return cross;
}

/** What a bus holds, and what it remembers of waiting. */
interface Held {
  id: number;
  path: CarPath;
  metres: number;
  /** Metres along its path it may drive to. */
  end: number;
  /** Where it stands now, then the places it holds ahead of it with their metres. */
  at: BusPose;
  ahead: { m: number; pose: BusPose }[];
  /** The share of its own pace it drives at, 1 with the road clear. */
  rate: number;
  /** Seconds it has stood waiting for others. */
  waited: number;
  /** Seconds it has stood on its way, for whatever reason. */
  idle: number;
  /** The bus that holds the ground it asked for last, or -1. */
  by: number;
  /** Its place in the order they ask in, 0 first. */
  rank: number;
  /** Seconds it has stood behind cars, and the metres along its path up to which it then heeds none. */
  stuck: number;
  heedless: number;
  /** Whether a car holds the ground it asked for last. */
  behindCar: boolean;
  /** Seconds it has stood at a junction for the cars that cross it, and the junctions it then claims. */
  refused: number;
  claims: readonly Crossing[];
  /** The junction or turn it was refused last, while it stands waiting for it. */
  wants: readonly BusPose[] | null;
  /** The places on the stretch it asked for last, kept while it asks for the same, and the one it was refused. */
  tried: { from: number; to: number; places: { m: number; pose: BusPose }[]; at: number } | null;
}

export class BusSpacing {
  private held = new Map<number, Held>();
  /** By cell, the places held in it, and whose each is. */
  private grid = new Map<number, { h: Held; pose: BusPose }[]>();
  /** By cell, the junctions and turns that it is someone's turn at who waits for them, and their rank, 0 the longest waiting. */
  private due = new Map<number, { h: Held; pose: BusPose; rank: number }[]>();
  private road: RoadAhead | null = null;

  constructor(private readonly size: BusSize) {}

  has(id: number): boolean {
    return this.held.has(id);
  }

  ids(): IterableIterator<number> {
    return this.held.keys();
  }

  /** The share of its own pace bus `id` drives at. */
  rate(id: number): number {
    return this.held.get(id)?.rate ?? 1;
  }

  /** Metres along its path bus `id` may drive to. */
  end(id: number): number {
    return this.held.get(id)?.end ?? Infinity;
  }

  /** Whether bus `id` is on a junction or a turn, or has it ahead for the taking. */
  crossing(id: number): boolean {
    const h = this.held.get(id);
    return !!h && wholesOf(h.path, this.size.length).some((w) => h.metres < w.to && h.end > w.from);
  }

  remove(id: number): void {
    const h = this.held.get(id);
    if (!h) return;
    this.held.delete(id);
    for (const pose of [h.at, ...h.ahead.map((p) => p.pose)]) {
      const key = this.key(pose.x, pose.z);
      const cell = this.grid.get(key);
      if (cell) this.grid.set(key, cell.filter((p) => p.h !== h));
    }
  }

  clear(): void {
    this.held.clear();
    this.grid.clear();
    this.due.clear();
    this.road = null;
  }

  /** Takes `road` for what is on the road from now on, or nothing but buses. */
  look(road: RoadAhead | null): void {
    this.road = road;
  }

  /** Brings a bus on `metres` along `path` if there is room for it there, clear of what the others hold. */
  add(id: number, path: CarPath, metres: number): boolean {
    const at = poseAt(path, metres);
    // Not in a junction or a turn: it could not wait there for the way on.
    if (wholesOf(path, this.size.length).some((w) => metres > w.from && metres < w.to && w.to < path.length)) return false;
    if (this.holder(at, id, BUSES.minGap, 0) || this.road?.car(at, BUSES.minGap, at)) return false;
    const h: Held = { id, path, metres, end: metres, at, ahead: [], rate: 1, waited: 0, idle: 0, by: -1, rank: 0, stuck: 0, heedless: 0, behindCar: false, refused: 0, claims: [], wants: null, tried: null };
    this.held.set(id, h);
    this.enter(h);
    return true;
  }

  /** The junctions the buses `shown` tells of hold, whole, from before they drive onto them until they are off them, and those it is their turn at. */
  junctions(shown: (id: number) => boolean = () => true): HeldJunction[] {
    const half = this.size.length / 2;
    const out: HeldJunction[] = [];
    for (const { id, path, metres, end, claims } of this.held.values()) {
      if (!shown(id)) continue;
      for (const crossing of claims) out.push({ path, crossing });
      for (const crossing of path.crossings) {
        if (crossing.exit + half <= metres) continue;
        // On it already, or the way over it held.
        if (metres + half > crossing.line || Math.min(path.length, crossing.exit) <= end) out.push({ path, crossing });
      }
    }
    return out;
  }

  /**
   * The places ahead of the buses `shown` tells of, on ground they hold, where they stand askew: in a bend or a turn round they swing
   * out over the lanes beside theirs, and the cars there keep back from it.
   */
  sweeps(shown: (id: number) => boolean): BusPose[] {
    const out: BusPose[] = [];
    for (const { id, ahead, at } of this.held.values()) {
      if (!shown(id)) continue;
      for (let i = 1, before = at; i < ahead.length; i += 2) {
        const { pose } = ahead[i] as { pose: BusPose };
        if (Math.cos(pose.heading - before.heading) < 0.985) out.push(pose);
        before = pose;
      }
    }
    return out;
  }

  private key(x: number, z: number): number {
    return Math.floor(x / CELL) * 65536 + Math.floor(z / CELL);
  }

  /** Files the places `h` holds under their cells, from the `from`th on. */
  private enter(h: Held, from = 0): void {
    for (let i = from; i <= h.ahead.length; i++) {
      const pose = i === 0 ? h.at : (h.ahead[i - 1] as { pose: BusPose }).pose;
      const key = this.key(pose.x, pose.z);
      const cell = this.grid.get(key);
      if (!cell) this.grid.set(key, [{ h, pose }]);
      else cell.push({ h, pose });
    }
  }

  /** The bus other than `id` that holds ground a bus at `pose` would touch, or null. */
  private holder(pose: BusPose, id: number, room: number, ahead: number): Held | null {
    const reach = this.size.length + this.size.width + room + ahead;
    const [i0, i1] = [Math.floor((pose.x - reach) / CELL), Math.floor((pose.x + reach) / CELL)];
    const [j0, j1] = [Math.floor((pose.z - reach) / CELL), Math.floor((pose.z + reach) / CELL)];
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const cell = this.grid.get(i * 65536 + j);
        if (!cell) continue;
        for (const p of cell) if (p.h.id !== id && busesTouch(pose, p.pose, this.size, room, ahead)) return p.h;
      }
    }
    return null;
  }

  /**
   * Gives each bus of `list` as much of its path as it needs and the others leave it, and its pace over the next
   * `seconds`. A bus held before and not in `list` gives up its ground. Returns those to take off the road, caught in
   * a ring of buses that wait for each other, but never `kept`.
   */
  step(list: readonly SpacedBus[], seconds: number, kept: number | null = null): number[] {
    const { road } = this;
    /** By bus whose path was laid out again as it drove: how many metres ahead it held. */
    const again = new Map<Held, number>();
    const now = new Map<number, Held>();
    const order: { bus: SpacedBus; h: Held }[] = [];
    this.grid.clear();
    for (const bus of list) {
      const h = this.held.get(bus.id);
      if (!h) continue;
      if (h.path !== bus.path) {
        // On to its next stop, or its path laid out again: it holds where it stands, and asks anew.
        if (Math.abs(bus.metres - h.metres) < this.size.length && h.end > h.metres && h.metres < h.path.length) again.set(h, h.end - h.metres);
        h.path = bus.path;
        h.end = bus.metres;
        h.ahead = [];
        h.heedless = 0;
        h.tried = null;
        h.claims = [];
      }
      h.metres = bus.metres;
      h.end = Math.max(h.end, bus.metres);
      h.at = poseAt(bus.path, bus.metres);
      const first = h.ahead.findIndex((p) => p.m > bus.metres);
      if (first !== 0) h.ahead = first < 0 ? [] : h.ahead.slice(first);
      // A car that turned or pulled out onto what it holds: it gives up the rest.
      const cut = road && bus.metres >= h.heedless ? h.ahead.findIndex((p) => road.car(p.pose, 0, h.at)) : -1;
      if (cut >= 0) {
        h.ahead = h.ahead.slice(0, cut);
        h.end = h.ahead.at(-1)?.m ?? bus.metres;
      }
      now.set(bus.id, h);
      this.enter(h);
      order.push({ bus, h });
    }
    this.held = now;
    // One that was driving keeps what it can of what it held, and brakes as it would have.
    for (const [h, ahead] of again) while (h.end < Math.min(h.path.length, h.metres + ahead) && this.take(h, Math.min(h.path.length, h.end + STEP)));
    order.sort((p, q) => q.h.waited - p.h.waited || p.h.id - q.h.id);
    // One that waits in a ring of others keeps nobody back: that may be whom the others wait for.
    this.due.clear();
    const waitFor = this.rings(null);
    order.forEach(({ h }, rank) => {
      h.rank = rank;
      if (!h.wants || h.waited < BUSES.turnWait || waitFor.has(h)) return;
      for (const pose of h.wants) {
        const key = this.key(pose.x, pose.z);
        const cell = this.due.get(key);
        if (cell) cell.push({ h, pose, rank });
        else this.due.set(key, [{ h, pose, rank }]);
      }
    });
    for (const { bus, h } of order) {
      h.by = -1;
      h.wants = null;
      h.behindCar = false;
      h.claims = [];
      const refused = h.refused;
      if (!bus.standing) this.ask(h, bus.free, seconds);
      const { free } = bus;
      const left = Math.max(0, h.end - h.metres);
      const want = bus.standing || h.end >= h.path.length ? 1 : Math.min(1, Math.sqrt(2 * BUSES.brake * left) / Math.max(0.01, free));
      // It pulls away again no harder than a bus does.
      h.rate = bus.standing ? 1 : Math.min(want, h.rate + (BUSES.accel * seconds) / Math.max(0.01, free));
      const still = want * free < 0.3;
      h.waited = h.by >= 0 && still ? h.waited + seconds : 0;
      h.idle = still && !bus.standing ? h.idle + seconds : 0;
      h.stuck = h.behindCar && still ? h.stuck + seconds : 0;
      if (!still || h.refused === refused) h.refused = 0;
      if (h.stuck > BUSES.carWait && h.id === kept) h.heedless = h.metres + 2 * this.size.length;
    }
    const off: number[] = [];
    const rings = this.rings(kept);
    for (const { h } of order) {
      if (h.id !== kept && (h.stuck > BUSES.carWait || h.idle > BUSES.mostWait)) {
        off.push(h.id);
        continue;
      }
      if (h.waited < BUSES.knotWait) continue;
      // Of each ring one goes, the one with the lowest id.
      if (rings.get(h) === h.id) off.push(h.id);
    }
    return off;
  }

  /** Each bus that stands in a ring of buses, each waiting for the next, with the lowest id in its ring but `kept`. */
  private rings(kept: number | null): Map<Held, number> {
    const rings = new Map<Held, number>();
    const seen = new Map<Held, number>();
    let walk = 0;
    for (const start of this.held.values()) {
      if (!(start.waited > 0) || seen.has(start)) continue;
      walk++;
      const way: Held[] = [];
      let h: Held | undefined = start;
      while (h && h.waited > 0 && !seen.has(h)) {
        seen.set(h, walk);
        way.push(h);
        h = this.held.get(h.by);
      }
      if (!h || seen.get(h) !== walk) continue;
      const ring = way.slice(way.indexOf(h));
      const lowest = ring.reduce((low, r) => (r.id === kept ? low : Math.min(low, r.id)), Infinity);
      for (const r of ring) rings.set(r, lowest);
    }
    return rings;
  }

  /** Extends what `h` holds toward what it needs at `free` metres a second, as far as the others leave it. */
  private ask(h: Held, free: number, seconds: number): void {
    const { path } = h;
    const need = Math.min(path.length, h.metres + (free * free) / (2 * BUSES.brake) + free * seconds + 2 * STEP);
    const whole = wholesOf(path, this.size.length);
    while (h.end < need) {
      // The step on, or all of a junction or a turn it would take it onto.
      const on = Math.min(path.length, h.end + STEP);
      const w = whole.find((v) => h.end < v.to && on > v.from);
      // Up to where it waits for it first.
      if (w && h.end < w.from - 1e-6) {
        if (!this.take(h, w.from)) return;
        continue;
      }
      if (w && !this.mayEnter(h, w, free, seconds)) return;
      if (!this.take(h, w ? w.to : on)) {
        if (w && h.by >= 0) h.wants = this.places(h, w.to).map((p) => p.pose);
        return;
      }
    }
  }

  /**
   * Whether the light, the cars and the people let `h` onto the junctions of `w`. Two so close that a bus cannot stand
   * between them go by the first one's light; the cars at the second keep off it while the bus holds it. One that cars
   * have kept out for `BUSES.claimWait` seconds claims its turn: those that can still stop do.
   */
  private mayEnter(h: Held, w: Whole, free: number, seconds: number): boolean {
    const { road } = this;
    if (!road) return true;
    const half = this.size.length / 2;
    const on = h.path.crossings.filter((c) => c.line - half - BUSES.shortOfLine >= w.from - 1e-6 && c.line - half < w.to && c.line > h.metres + half);
    const [first] = on;
    if (!first) return true;
    const toLine = first.line - half - h.metres;
    if (!road.green(first, toLine / Math.max(3, free), toLine < BUSES.entersWithin)) {
      // The wait for the light is not for the cars, but what it has waited for them stands until it is through.
      if (h.refused > 0) h.refused += 1e-9;
      return false;
    }
    if (on.some((c) => road.cars(h.path, c))) {
      h.refused += seconds;
      if (h.refused > BUSES.claimWait) h.claims = on;
      return false;
    }
    return !road.people(h.path, h.metres + half, w.to + half);
  }

  /** The places `h` would stand at from `h.end` to `to`. */
  private places(h: Held, to: number): { m: number; pose: BusPose }[] {
    if (h.tried && h.tried.from === h.end && h.tried.to === to) return h.tried.places;
    const places: { m: number; pose: BusPose }[] = [];
    for (let m = h.end; m < to; ) {
      m = Math.min(to, m + STEP);
      places.push({ m, pose: poseAt(h.path, m) });
    }
    h.tried = { from: h.end, to, places, at: 0 };
    return places;
  }

  /** Takes the stretch from `h.end` to `to` for `h`, all of it or nothing. */
  private take(h: Held, to: number): boolean {
    const places = this.places(h, to);
    // The place it was refused last first: most often it still is.
    const first = h.tried?.at ?? 0;
    for (let n = 0; n < places.length; n++) {
      const i = (first + n) % places.length;
      const { pose } = places[i] as { pose: BusPose };
      const other = this.holder(pose, h.id, BUSES.beside, BUSES.minGap) ?? this.dueAt(h, pose);
      if (other) {
        h.by = other.id;
        if (h.tried) h.tried.at = i;
        return false;
      }
    }
    const { road } = this;
    if (road && h.metres >= h.heedless && places.some((p) => road.car(p.pose, BUSES.minGap, h.at))) {
      h.behindCar = true;
      return false;
    }
    const before = h.ahead.length;
    h.ahead.push(...places);
    h.end = to;
    this.enter(h, before + 1);
    return true;
  }

  /** The bus whose turn it is, before that of `h`, at the junction or turn `pose` stands on, unless `h` is on it already and has to get off. */
  private dueAt(h: Held, pose: BusPose): Held | null {
    if (this.due.size === 0) return null;
    const reach = this.size.length + this.size.width;
    for (let i = Math.floor((pose.x - reach) / CELL); i <= Math.floor((pose.x + reach) / CELL); i++) {
      for (let j = Math.floor((pose.z - reach) / CELL); j <= Math.floor((pose.z + reach) / CELL); j++) {
        for (const d of this.due.get(i * 65536 + j) ?? []) {
          if (d.rank >= h.rank || !busesTouch(pose, d.pose, this.size)) continue;
          const on = (at: BusPose): boolean => d.h.wants?.some((w) => busesTouch(at, w, this.size)) === true;
          if (!on(h.at) && !h.ahead.some((p) => on(p.pose))) return d.h;
        }
      }
    }
    return null;
  }
}
