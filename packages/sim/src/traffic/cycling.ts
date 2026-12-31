// Cycling in the split (M6-11, PRD "Cycling"): how long a trip between two
// traffic zones takes by bike, and on which roads.
//
// The bike has no vehicle to simulate. The assignment job builds the roads a
// bike may ride once (`cyclingNetworkOf`) and searches them from each origin
// zone with commutes or shopping, once a job (`CyclingSearch`):
//
// - A bike rides roads of kind road and roundabout rings, on the ground, on
//   a bridge over water or a valley. Never a highway, a highway ramp, a
//   tunnel or a road on the elevated levels. It rides both ways on a two-way road
//   and only with the traffic on a one-way and on a ring.
// - A segment costs its length over `modes.cycling.speed`, times 1 plus its
//   comfort penalty and its hill penalty. The comfort penalty is read by
//   the bike lane in the direction ridden (none, painted, protected) at the
//   road's speed; a ring is ridden as a street with none. The hill penalty
//   is read by the grade climbed in the direction ridden, the segment's rise
//   over its length; downhill adds nothing. Neither reads the day's traffic
//   (M6.md, "Cycling penalties read the road"), so one search serves every
//   period.
// - A zone's joins start the ride and end it: a zone is reached at the
//   least of its joins' times plus the ride between the join and its
//   centre, the metres a car drives there at street speed (`startSeconds`).
// - The search stops where a ride, its penalties included, would take
//   longer than `longestRideMetres` at the speed.
//
// Ties go to the lower node: the queue takes the earlier time and then the
// lower node, and a node's time is replaced only by a lower one. Exact
// arithmetic only (CLAUDE.md rule 6): sums, products and divisions.

import { NETWORK_ROAD, LEVEL_BRIDGE, LEVEL_GROUND, LEVEL_VIADUCT, NONE, SEG_ALIVE } from "../roads/network";
import { ROAD_TYPES, roadTypeIndex } from "../roads/balance";
import { roadTypesOf, type HasRoadTypes } from "../roads/types";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { STREET_SECONDS_PER_METRE, TRAFFIC_ZONES, type TrafficZones } from "./zones";

/** The bike's numbers, read at each use so a test or a balance run may change one. */
const cycling = (): (typeof TRAFFIC_BALANCE)["modes"]["cycling"] => TRAFFIC_BALANCE.modes.cycling;

/** What the network is built from: the job's copy of the roads, or the network itself. */
export type CyclingInput = HasRoadTypes & {
  nodeHeight: Float64Array;
  segA: Int32Array;
  segB: Int32Array;
  segType: Uint8Array;
  segNetwork: Uint8Array;
  segLevelA: Uint8Array;
  segLevelB: Uint8Array;
  segFlags: Uint8Array;
  segLength: Float64Array;
};

/** The roads a bike rides, as compressed rows, and where the traffic zones join them. Built once a job. */
export interface CyclingNetwork {
  /** Node `n`'s ways out are `first[n]` up to `first[n + 1]`, in segment order: to node `to` over segment `seg`, in direction `dir` (0 from A to B), taking `seconds`, penalties included. */
  first: Int32Array;
  to: Int32Array;
  seg: Int32Array;
  dir: Uint8Array;
  seconds: Float64Array;
  /** By node: the zones that join there are `joinFirst[n]` up to `joinFirst[n + 1]` in `joinZone`, with the seconds riding between the node and the zone's centre. */
  joinFirst: Int32Array;
  joinZone: Int32Array;
  joinSeconds: Float64Array;
  /** By join of the zones, as `TrafficZones.node`: the seconds riding between the zone's centre and the node. */
  startSeconds: Float64Array;
  zones: TrafficZones;
  /** The longest ride the search goes, in seconds. */
  limit: number;
}

/** `x` on a curve through `(xs[i], ys[i])`, xs ascending from 0, read in straight lines between the points and flat past the last. */
function onCurve(xs: readonly number[], ys: readonly number[], x: number): number {
  const last = xs.length - 1;
  if (x >= (xs[last] ?? 0)) return ys[last] ?? 0;
  if (x <= 0) return ys[0] ?? 0;
  let i = 1;
  while (i < last && x >= (xs[i] ?? 0)) i++;
  const x0 = xs[i - 1] ?? 0;
  const x1 = xs[i] ?? 0;
  const y0 = ys[i - 1] ?? 0;
  const y1 = ys[i] ?? 0;
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/** The comfort penalty of riding beside `lane` on a road of `speedKmh`: the penalty at the last speed point at or below it. */
export function comfortPenalty(lane: "none" | "painted" | "protected", speedKmh: number): number {
  const C = cycling().comfort;
  let i = 0;
  while (i + 1 < C.speedsKmh.length && speedKmh >= (C.speedsKmh[i + 1] ?? Infinity)) i++;
  return C[lane][i] ?? 0;
}

/** The hill penalty of climbing at `grade`, rise over length; 0 on the flat and downhill. */
export function hillPenalty(grade: number): number {
  const H = cycling().hill;
  return grade > 0 ? onCurve(H.grades, H.penalties, grade) : 0;
}

/** Whether a segment at `levelA` and `levelB` is one a bike rides: on the ground, or a bridge at both ends. */
function rideableLevel(level: number): boolean {
  return level === LEVEL_GROUND || level === LEVEL_BRIDGE || level === LEVEL_VIADUCT;
}

/** The street's speed, at which a ring is ridden. */
const STREET_KMH = (ROAD_TYPES[roadTypeIndex("street")] as { speedKmh: number }).speedKmh;

/**
 * The roads a bike rides in `input`, the job's copy of the network, with
 * the city's traffic zones' joins. Each way's seconds have its penalties in.
 */
export function cyclingNetworkOf(input: CyclingInput, zones: TrafficZones): CyclingNetwork {
  const C = cycling();
  const speed = C.speed.value;
  const nodes = input.nodeHeight.length;
  const segs = input.segFlags.length;
  const types = roadTypesOf(input);
  // By type number: 0 not ridden, 1 ridden both ways, 2 one way, and the comfort penalty forward and back.
  const ridden = new Uint8Array(256);
  const comfortForward = new Float64Array(256);
  const comfortBack = new Float64Array(256);
  types.forEach((t, i) => {
    if (!t || (t.kind !== "road" && t.kind !== "roundabout")) return;
    ridden[i] = t.oneWay ? 2 : 1;
    if (t.kind === "roundabout") {
      comfortForward[i] = comfortPenalty("none", STREET_KMH);
      comfortBack[i] = comfortForward[i] ?? 0;
    } else {
      comfortForward[i] = comfortPenalty(t.bikeLaneForward, t.speedKmh);
      comfortBack[i] = comfortPenalty(t.bikeLaneBackward, t.speedKmh);
    }
  });
  const rideable = (s: number): number => {
    if (((input.segFlags[s] ?? 0) & SEG_ALIVE) === 0 || input.segNetwork[s] !== NETWORK_ROAD) return 0;
    if (!rideableLevel(input.segLevelA[s] ?? 0) || !rideableLevel(input.segLevelB[s] ?? 0)) return 0;
    return ridden[input.segType[s] ?? 0] ?? 0;
  };
  const first = new Int32Array(nodes + 1);
  for (let s = 0; s < segs; s++) {
    const r = rideable(s);
    if (r === 0) continue;
    const a = input.segA[s] ?? 0;
    first[a + 1] = (first[a + 1] ?? 0) + 1;
    if (r === 1) {
      const b = input.segB[s] ?? 0;
      first[b + 1] = (first[b + 1] ?? 0) + 1;
    }
  }
  for (let n = 0; n < nodes; n++) first[n + 1] = (first[n + 1] ?? 0) + (first[n] ?? 0);
  const ways = first[nodes] ?? 0;
  const to = new Int32Array(ways);
  const seg = new Int32Array(ways);
  const dir = new Uint8Array(ways);
  const seconds = new Float64Array(ways);
  const fill = first.slice(0, nodes);
  const put = (from: number, into: number, s: number, d: number, comfort: number): void => {
    const w = fill[from] ?? 0;
    fill[from] = w + 1;
    const length = input.segLength[s] ?? 0;
    const rise = (input.nodeHeight[into] ?? 0) - (input.nodeHeight[from] ?? 0);
    const hill = length > 0 ? hillPenalty(rise / length) : 0;
    to[w] = into;
    seg[w] = s;
    dir[w] = d;
    seconds[w] = (length / speed) * (1 + comfort + hill);
  };
  for (let s = 0; s < segs; s++) {
    const r = rideable(s);
    if (r === 0) continue;
    const a = input.segA[s] ?? 0;
    const b = input.segB[s] ?? 0;
    const t = input.segType[s] ?? 0;
    put(a, b, s, 0, comfortForward[t] ?? 0);
    if (r === 1) put(b, a, s, 1, comfortBack[t] ?? 0);
  }
  // Where the zones join: a zone's joins by node, the seconds riding between the node and the zone's centre.
  const joins = zones.node.length;
  const startSeconds = new Float64Array(joins);
  for (let k = 0; k < joins; k++) startSeconds[k] = (zones.startSeconds[k] ?? 0) / STREET_SECONDS_PER_METRE / speed;
  const joinFirst = new Int32Array(nodes + 1);
  for (let k = 0; k < joins; k++) {
    const n = zones.node[k] ?? NONE;
    if (n >= 0 && n < nodes) joinFirst[n + 1] = (joinFirst[n + 1] ?? 0) + 1;
  }
  for (let n = 0; n < nodes; n++) joinFirst[n + 1] = (joinFirst[n + 1] ?? 0) + (joinFirst[n] ?? 0);
  const joinZone = new Int32Array(joinFirst[nodes] ?? 0);
  const joinSeconds = new Float64Array(joinZone.length);
  const at = joinFirst.slice(0, nodes);
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    for (let k = zones.first[z] ?? 0; k < (zones.first[z + 1] ?? 0); k++) {
      const n = zones.node[k] ?? NONE;
      if (n < 0 || n >= nodes) continue;
      const i = at[n] ?? 0;
      at[n] = i + 1;
      joinZone[i] = z;
      joinSeconds[i] = startSeconds[k] ?? 0;
    }
  }
  return { first, to, seg, dir, seconds, joinFirst, joinZone, joinSeconds, startSeconds, zones, limit: C.longestRideMetres.value / speed };
}

/** The search's times are whole steps of this many seconds, so its queue is a row of buckets and two machines add them up alike. */
export const RIDE_STEP = 0.1;

/** `seconds` in whole steps, to the nearest. */
function steps(seconds: number): number {
  return Math.floor(seconds / RIDE_STEP + 0.5);
}

/**
 * The search for the bike from one origin zone at a time, Dial's: every
 * time is a whole number of `RIDE_STEP`s, so the queue is a bucket a step
 * out to the longest ride, each a list of the nodes due then, and the
 * search takes the buckets in turn. A node offered sooner since stays in
 * its older bucket and is passed over there. Its arrays are kept from one
 * search to the next and told apart by a search number.
 */
export class CyclingSearch {
  readonly net: CyclingNetwork;
  /** By way: its seconds in whole steps. */
  private cost: Int32Array;
  /** By join of the zones and by node's join: the ride between the zone's centre and the node in whole steps. */
  private startSteps: Int32Array;
  private joinSteps: Int32Array;
  /** The longest ride in steps. */
  private limit: number;
  /** By node: steps from the origin's centre, and the way it was reached over, NONE at a start. */
  private time: Int32Array;
  private via: Int32Array;
  /** By node: twice the search number once queued, one more once settled. */
  private mark: Uint32Array;
  /** By zone: the steps to its centre, the search number where reached. */
  private best: Int32Array;
  private bestMark: Uint32Array;
  /** The zones reached, in the order first reached. */
  private reachedZones: Int32Array;
  private reachedCount = 0;
  /** Nodes settled, in order, and how many the last search settled. */
  private order: Int32Array;
  private settled = 0;
  private search = 0;
  private origin = NONE;
  /** The buckets: by step, the last entry queued then; by entry, its node and the entry queued before it in its bucket. */
  private head: Int32Array;
  private entryNode: Int32Array;
  private entryNext: Int32Array;

  constructor(net: CyclingNetwork) {
    this.net = net;
    const nodes = net.first.length - 1;
    // A step at least, so a node a bucket queues is due in a later one.
    this.cost = Int32Array.from(net.seconds, (t) => Math.max(1, steps(t)));
    this.startSteps = Int32Array.from(net.startSeconds, steps);
    this.joinSteps = Int32Array.from(net.joinSeconds, steps);
    this.limit = steps(net.limit);
    this.head = new Int32Array(this.limit + 1).fill(NONE);
    // A search queues a node once a way into it and once a join it starts from, at most.
    this.entryNode = new Int32Array(net.to.length + net.zones.node.length);
    this.entryNext = new Int32Array(this.entryNode.length);
    this.time = new Int32Array(nodes);
    this.via = new Int32Array(nodes);
    this.mark = new Uint32Array(nodes);
    this.order = new Int32Array(nodes);
    this.best = new Int32Array(TRAFFIC_ZONES);
    this.bestMark = new Uint32Array(TRAFFIC_ZONES);
    this.reachedZones = new Int32Array(TRAFFIC_ZONES);
  }

  /** Searches from zone `origin`'s joins out to the longest ride. */
  from(origin: number): void {
    if (this.origin === origin && this.search > 0) return;
    this.search++;
    if (2 * this.search + 1 > 0xffffffff) {
      this.mark.fill(0);
      this.bestMark.fill(0);
      this.search = 1;
    }
    this.origin = origin;
    this.reachedCount = 0;
    const { net, time, via, mark, head, cost, entryNode, entryNext, order } = this;
    const zones = net.zones;
    const seen = 2 * this.search;
    const done = seen + 1;
    const limit = this.limit;
    let entries = 0;
    let settled = 0;
    let low = limit + 1;
    let high = -1;
    for (let k = zones.first[origin] ?? 0; k < (zones.first[origin + 1] ?? 0); k++) {
      const n = zones.node[k] ?? NONE;
      if (n < 0 || n >= time.length) continue;
      const t = this.startSteps[k] ?? 0;
      if (t > limit || (mark[n] === seen && (time[n] as number) <= t)) continue;
      mark[n] = seen;
      time[n] = t;
      via[n] = NONE;
      entryNode[entries] = n;
      entryNext[entries] = head[t] as number;
      head[t] = entries++;
      if (t < low) low = t;
      if (t > high) high = t;
    }
    const { first, to } = net;
    // The buckets in turn, to the last one anything was queued in.
    for (let b = low; b <= high; b++) {
      let e = head[b] as number;
      if (e === NONE) continue;
      head[b] = NONE;
      // The bucket's nodes, the last queued first. A node queued while it is taken goes in a later bucket: every way costs a step at least.
      for (; e !== NONE; e = entryNext[e] as number) {
        const n = entryNode[e] as number;
        if (mark[n] === done || time[n] !== b) continue;
        mark[n] = done;
        order[settled++] = n;
        const end = first[n + 1] as number;
        for (let w = first[n] as number; w < end; w++) {
          const m = to[w] as number;
          const k = mark[m] as number;
          if (k === done) continue;
          const u = b + (cost[w] as number);
          if (u > limit || (k === seen && u >= (time[m] as number))) continue;
          mark[m] = seen;
          time[m] = u;
          via[m] = w;
          entryNode[entries] = m;
          entryNext[entries] = head[u] as number;
          head[u] = entries++;
          if (u > high) high = u;
        }
      }
    }
    this.settled = settled;
    // The zones joined at each node settled, in the order settled: a zone's time is its least join's.
    const { joinFirst, joinZone } = net;
    const { best, bestMark, reachedZones, joinSteps } = this;
    const search = this.search;
    for (let i = 0; i < settled; i++) {
      const n = order[i] as number;
      const t = time[n] as number;
      for (let j = joinFirst[n] as number; j < (joinFirst[n + 1] as number); j++) {
        const z = joinZone[j] as number;
        const u = t + (joinSteps[j] as number);
        if (bestMark[z] !== search) {
          bestMark[z] = search;
          best[z] = u;
          reachedZones[this.reachedCount++] = z;
        } else if (u < (best[z] as number)) best[z] = u;
      }
    }
  }

  /** Seconds riding from the last search's origin to zone `d`'s centre, penalties included, in whole steps, or Infinity where the search did not reach it or it is the origin. */
  secondsTo(d: number): number {
    if (d === this.origin || d < 0 || d >= TRAFFIC_ZONES || this.bestMark[d] !== this.search) return Infinity;
    return (this.best[d] ?? 0) * RIDE_STEP;
  }

  /** The zones the last search reached where `keep` is 1, and the seconds to each, in pairs, zone then seconds: to keep for a later reading. */
  costsReached(keep: Uint8Array): Float64Array {
    let count = 0;
    for (let i = 0; i < this.reachedCount; i++) if (keep[this.reachedZones[i] ?? 0] === 1 && this.reachedZones[i] !== this.origin) count++;
    const out = new Float64Array(2 * count);
    let at = 0;
    for (let i = 0; i < this.reachedCount; i++) {
      const z = this.reachedZones[i] ?? 0;
      if (keep[z] !== 1 || z === this.origin) continue;
      out[at++] = z;
      out[at++] = (this.best[z] ?? 0) * RIDE_STEP;
    }
    return out;
  }

  /** Nodes the last search settled. */
  settledCount(): number {
    return this.settled;
  }
}

// ---- The trips by bike, kept ----

const P = PERIODS.length;

/** The trips by bike between zones a day (M6-11), kept in state for the client's questions and the cycling overlay. Whole thousandths of a person. Replaced, never changed in place. */
export interface BikeTripState {
  /** The start tick of the job they came from, or -1 for none. */
  from: number;
  /** By origin zone: its pairs are `first[o]` up to `first[o + 1]`. Empty where there are none. */
  first: Int32Array;
  /** By pair: the destination zone, ascending in a row, and the people a day, commutes both ways and shopping. */
  to: Int32Array;
  people: Float64Array;
}

/** No trips by bike. */
export function createBikeTrips(): BikeTripState {
  return { from: -1, first: new Int32Array(0), to: new Int32Array(0), people: new Float64Array(0) };
}

/** A class's trips by bike: rows by origin, people by pair and period in whole thousandths (trips.ts's `ClassTrips`). */
interface ClassRows {
  first: Int32Array;
  to: Int32Array;
  cars: Uint32Array;
}

/** The pairs of `tables`, the trip table's trips by bike, merged by origin and destination, their periods added up, for the job started on `start`. */
export function bikeTripsOf(tables: readonly ClassRows[], start: number): BikeTripState {
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  const to: number[] = [];
  const people: number[] = [];
  const cursor = new Int32Array(tables.length);
  for (let o = 0; o < TRAFFIC_ZONES; o++) {
    first[o] = to.length;
    for (let i = 0; i < tables.length; i++) cursor[i] = tables[i]?.first[o] ?? 0;
    for (;;) {
      let d = Infinity;
      for (let i = 0; i < tables.length; i++) {
        const t = tables[i] as ClassRows;
        if ((cursor[i] ?? 0) < (t.first[o + 1] ?? 0)) d = Math.min(d, t.to[cursor[i] ?? 0] ?? Infinity);
      }
      if (d === Infinity) break;
      let day = 0;
      for (let i = 0; i < tables.length; i++) {
        const t = tables[i] as ClassRows;
        const k = cursor[i] ?? 0;
        if (k >= (t.first[o + 1] ?? 0) || t.to[k] !== d) continue;
        for (let p = 0; p < P; p++) day += t.cars[k * P + p] ?? 0;
        cursor[i] = k + 1;
      }
      if (day <= 0) continue;
      to.push(d);
      people.push(day);
    }
  }
  first[TRAFFIC_ZONES] = to.length;
  return { from: start, first: to.length > 0 ? first : new Int32Array(0), to: Int32Array.from(to), people: Float64Array.from(people) };
}

/** The trips by bike as the job's output names them. */
export const BIKE_OUTPUT_KEYS = { bikeFirst: "first", bikeTo: "to", bikePeople: "people" } as const satisfies Record<string, Exclude<keyof BikeTripState, "from">>;

export type BikeOutput = { [K in keyof typeof BIKE_OUTPUT_KEYS]: BikeTripState[(typeof BIKE_OUTPUT_KEYS)[K]] };

/** `trips` under the job output's names. */
export function bikeOutputOf(trips: BikeTripState): BikeOutput {
  return { bikeFirst: trips.first, bikeTo: trips.to, bikePeople: trips.people };
}

/** The trips by bike a job's output carries, from its start tick `start`. */
export function bikeTripsOfOutput(output: BikeOutput, start: number): BikeTripState {
  return { from: start, first: output.bikeFirst, to: output.bikeTo, people: output.bikePeople };
}

/** The people a day riding a bike from zone `o` to zone `d`, as the last landing kept them (M6-11): commutes both ways and shopping. 0 for a pair with none. */
export function bikeTrips(state: { bikeTrips: BikeTripState }, o: number, d: number): number {
  const t = state.bikeTrips;
  if (t.first.length === 0 || !Number.isInteger(o) || o < 0 || o >= TRAFFIC_ZONES) return 0;
  for (let k = t.first[o] ?? 0; k < (t.first[o + 1] ?? 0); k++) if (t.to[k] === d) return (t.people[k] ?? 0) / 1000;
  return 0;
}

/** Why `value` is not trips by bike as a job's output or state hold them, or null. `withFrom` for state's, which carries its start tick. */
export function checkBikeTrips(value: unknown, withFrom = true): string | null {
  if (typeof value !== "object" || value === null) return "they are not an object";
  const v = value as Record<string, unknown>;
  const kinds: [Exclude<keyof BikeTripState, "from">, new (n: number) => unknown][] = [
    ["first", Int32Array],
    ["to", Int32Array],
    ["people", Float64Array],
  ];
  if (Object.keys(v).length !== kinds.length + (withFrom ? 1 : 0)) return "they do not have the arrays of trips by bike";
  if (withFrom && !(Number.isSafeInteger(v["from"]) && (v["from"] as number) >= -1)) return "their start tick is not a whole number";
  for (const [key, kind] of kinds) if (!(v[key] instanceof kind)) return `their ${key} is not the right kind of typed array`;
  const t = value as BikeTripState;
  for (let i = 0; i < t.people.length; i++) {
    const p = t.people[i] as number;
    if (!(Number.isSafeInteger(p) && p >= 0)) return "their figures are not whole thousandths of a person, at least 0";
  }
  const pairs = t.to.length;
  if (t.people.length !== pairs) return "their arrays by pair differ in length";
  if (pairs === 0 ? t.first.length !== 0 : t.first.length !== TRAFFIC_ZONES + 1) return "their rows are not one a traffic zone";
  if (pairs > 0) {
    if (t.first[0] !== 0 || t.first[TRAFFIC_ZONES] !== pairs) return "their rows do not cover their pairs";
    for (let o = 0; o < TRAFFIC_ZONES; o++) {
      const a = t.first[o] as number;
      const b = t.first[o + 1] as number;
      if (b < a) return "their rows go backwards";
      for (let k = a; k < b; k++) if ((t.to[k] as number) < 0 || (t.to[k] as number) >= TRAFFIC_ZONES || (k > a && (t.to[k] as number) <= (t.to[k - 1] as number))) return `zone ${o}'s pairs are not zones, ascending`;
    }
  }
  return null;
}
