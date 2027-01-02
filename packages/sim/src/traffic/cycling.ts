// Cycling in the split (M6-11, PRD "Cycling"): what a ride along each road
// costs, and the trips by bike the job keeps.
//
// The bike has no vehicle to simulate, and no search of its own in the
// assignment job: a search from every origin zone did not fit the job's
// budget on the city of 500,000 (#1065). Its times come from the travel
// table instead (travel-times.ts), which builds a second row for each
// 500 m travel zone on the same road graph with the bike's costs
// (`bikeWaysOf`), out to the longest ride:
//
// - A bike rides roads of kind road and roundabout rings, on the ground, on
//   a bridge or a viaduct. Never a highway, a highway ramp, a tunnel or a
//   bore. It rides both ways on a two-way road and only with the traffic
//   on a one-way and on a ring.
// - A segment costs its length over `modes.cycling.speed`, times 1 plus its
//   comfort penalty and its hill penalty. The comfort penalty is read by
//   the bike lane in the direction ridden (none, painted, protected) at the
//   road's speed; a ring is ridden as a street with none. The hill penalty
//   is read by the grade climbed in the direction ridden, the segment's rise
//   over its length; downhill adds nothing. Neither reads the day's traffic
//   (M6.md, "Cycling penalties read the road"), so the bike's rows change
//   only with the roads.
//
// Exact arithmetic only (CLAUDE.md rule 6): sums, products and divisions.

import { NETWORK_ROAD, LEVEL_BRIDGE, LEVEL_GROUND, LEVEL_VIADUCT, SEG_ALIVE, type RoadNetwork } from "../roads/network";
import { ROAD_TYPES, roadTypeIndex } from "../roads/balance";
import { NO_EDGE, buildRoutingGraph, type RoutingGraph } from "../roads/routing";
import { roadTypesOf, type HasRoadTypes } from "../roads/types";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { TRAFFIC_ZONES } from "./zones";

/** The bike's numbers, read at each use so a test or a balance run may change one. */
const cycling = (): (typeof TRAFFIC_BALANCE)["modes"]["cycling"] => TRAFFIC_BALANCE.modes.cycling;

/** What a bike's ways are read from: the road network, or a copy of its arrays. */
export type BikeRoads = HasRoadTypes & {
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

/** Whether a segment end at `level` is one a bike rides: on the ground, a bridge or a viaduct. */
export function rideableLevel(level: number): boolean {
  return level === LEVEL_GROUND || level === LEVEL_BRIDGE || level === LEVEL_VIADUCT;
}

/** The street's speed, at which a ring is ridden. */
const STREET_KMH = (ROAD_TYPES[roadTypeIndex("street")] as { speedKmh: number }).speedKmh;

/** By road type: whether a bike rides it, and the comfort penalty each way. Worked out once a rebuild. */
export interface BikeWays {
  /** 0 not ridden, 1 ridden both ways, 2 only from A to B. */
  ridden: Uint8Array;
  comfortForward: Float64Array;
  comfortBack: Float64Array;
  /** `modes.cycling.speed`, metres a second. */
  speed: number;
  /** The hill curve, `modes.cycling.hill`, and the steepest grade at which it is still 0, so a flat segment skips it. */
  grades: readonly number[];
  penalties: readonly number[];
  flat: number;
}

/** The bike's ways by road type for `roads`' types. */
export function bikeWaysOf(roads: HasRoadTypes): BikeWays {
  const ridden = new Uint8Array(256);
  const comfortForward = new Float64Array(256);
  const comfortBack = new Float64Array(256);
  roadTypesOf(roads).forEach((t, i) => {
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
  const H = cycling().hill;
  let flat = 0;
  for (let i = 0; i < H.grades.length && (H.penalties[i] ?? 0) === 0; i++) flat = H.grades[i] ?? 0;
  return { ridden, comfortForward, comfortBack, speed: cycling().speed.value, grades: H.grades, penalties: H.penalties, flat };
}

/**
 * Seconds riding each segment of `roads` each way, penalties in, into
 * `out`: from A to B at `2 * seg`, from B to A at `2 * seg + 1`, or Infinity
 * where a bike does not ride it that way. One pass with the arrays in
 * locals, as the rebuild's compaction reads it for every segment.
 */
export function bikeRides(ways: BikeWays, roads: BikeRoads, out: Float64Array): void {
  const { segType, segFlags, segNetwork, segLevelA, segLevelB, segA, segB, segLength, nodeHeight } = roads;
  const { ridden, comfortForward, comfortBack, speed, grades, penalties, flat } = ways;
  const alive = SEG_ALIVE;
  const road = NETWORK_ROAD;
  const n = segFlags.length;
  out.fill(Infinity, 0, 2 * n);
  for (let seg = 0; seg < n; seg++) {
    // The type first: it turns away every highway and ramp in one read.
    const type = segType[seg] ?? 0;
    const r = ridden[type] ?? 0;
    if (r === 0 || ((segFlags[seg] ?? 0) & alive) === 0 || segNetwork[seg] !== road) continue;
    if (!rideableLevel(segLevelA[seg] ?? 0) || !rideableLevel(segLevelB[seg] ?? 0)) continue;
    const length = segLength[seg] ?? 0;
    const rise = (nodeHeight[segB[seg] ?? 0] ?? 0) - (nodeHeight[segA[seg] ?? 0] ?? 0);
    // Over the grades where the curve is still 0 it reads 0, so most segments skip it. Downhill adds nothing.
    const up = length > 0 ? rise / length : 0;
    const down = -up;
    const hillForward = up > flat ? onCurve(grades, penalties, up) : 0;
    out[2 * seg] = (length / speed) * (1 + (comfortForward[type] ?? 0) + hillForward);
    if (r === 2) continue;
    const hillBack = down > flat ? onCurve(grades, penalties, down) : 0;
    out[2 * seg + 1] = (length / speed) * (1 + (comfortBack[type] ?? 0) + hillBack);
  }
}

/**
 * A routing graph of `net` as it is now with the bike's costs (`bikeRides`),
 * for a client to find the way someone it draws rides (M6-16). The sim's own
 * ride times come from the travel table. It does not follow later changes.
 */
export function buildBikeGraph(net: RoadNetwork): RoutingGraph {
  const rides = new Float64Array(2 * net.segFlags.length);
  bikeRides(bikeWaysOf(net), net, rides);
  return buildRoutingGraph(net, (_, seg, forward) => {
    const seconds = rides[forward ? 2 * seg : 2 * seg + 1] ?? Infinity;
    return seconds < Infinity ? seconds : NO_EDGE;
  });
}

/** The longest ride, in metres: `longestRideMetres`. */
export function longestRideMetres(): number {
  return cycling().longestRideMetres.value;
}

/** The longest ride a bike row of the travel table searches, in seconds, penalties in: `longestRideMetres` at the bike's speed. */
export function longestRideSeconds(): number {
  const C = cycling();
  return C.longestRideMetres.value / C.speed.value;
}

/** Seconds a metre a ride on a street with no bike lane takes, on the flat: a short ride's pace where the table has nothing near. */
export function streetRidePerMetre(): number {
  return (1 + comfortPenalty("none", STREET_KMH)) / cycling().speed.value;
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
