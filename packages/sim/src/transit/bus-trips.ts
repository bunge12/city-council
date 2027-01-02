// The bus in the split (M6-09, PRD "M6 Public transport: buses"): how a
// trip between two traffic zones goes by bus, what it costs the person,
// and where its riders ride.
//
// The assignment job routes the lines first (line-paths.ts), then builds a
// network of their stops and hops from what it found (`busNetworkOf`):
//
// - A line runs its hops round and round, out and back or round its loop,
//   so a rider can ride from any stop it serves to any other, the hops
//   between in the order a bus drives them. Riding a hop costs its morning
//   ride time at the riding weight.
// - Boarding a line costs half its wait at the waiting weight, the first
//   time, and a full line's extra wait (crowding.ts, M6-10) whole, every
//   time. Changing onto another costs the next line's whole wait, at a stop
//   both lines call at, or after a walk at the walking weight to a stop
//   within `modes.bus.transferMetres`. No station is needed; a bus station
//   (M6-23) is one stop, so changing inside it costs no walk. A trip rides
//   at most `mostChanges` + 1 lines.
// - A traffic zone reaches the stops within `modes.bus.accessMetres` of its
//   centre, and the bus stations within `modes.bus.stationAccessMetres`
//   (M6-23), on foot, in a straight line times the detour factor at walking
//   speed and weight, at either end of the trip.
//
// The search (`BusSearch`) runs from one origin zone at a time, in rounds,
// one a line ridden, as RAPTOR does: each round scans every line through a
// stop the round before reached, twice round its hops so a ride may pass
// its last hop, and then walks to the stops near each it reached. It costs
// a scan of the lines, not a search over the roads, so it fits once per
// zone a stop is in reach of. A destination zone takes the stop and round
// that reach it for least, the walk from the stop included.
//
// Every line runs in a circle, so any stop it serves reaches any other,
// and the walks are the same both ways: a zone that reaches another by bus
// is reached from it, with as many lines. A commute's bus is offered for
// its way out, and its way home is always there.
//
// Ties go to the lower id: lines scanned in ascending order, stops walked
// from in ascending order, each figure replaced only by a lower one. Exact
// arithmetic only (CLAUDE.md rule 6): sums, products, divisions and
// `Math.sqrt`.
//
// The riders (`busRidersOf`): the trip table's people by bus, pair by pair,
// are put on every hop of the lines they ride, period by period, and on the
// stops where they board, change and leave. A rider changing lines counts
// at the stop of the line they change onto, apart from those boarding and
// leaving there. All in whole thousandths of a person, as the table holds
// them, so the riders add up to the table's trips exactly.

import { NONE } from "../roads/network";
import { TRAFFIC_BALANCE } from "../traffic/balance";
import { MORNING_PEAK, TRAFFIC_PERIODS } from "../traffic/traffic";
import { TRAFFIC_ZONES, type TrafficZones } from "../traffic/zones";
import type { JobData } from "../jobs/jobs";
import type { LinePathState, LinesInput } from "./line-paths";
import { STOP_IN_USE, STOP_STATION } from "./stops";

const P = TRAFFIC_PERIODS;
const ZONES = TRAFFIC_ZONES;

/** The modes' numbers, read at each use so a test may change one. */
const modes = (): (typeof TRAFFIC_BALANCE)["modes"] => TRAFFIC_BALANCE.modes;

/** Compressed rows: row `r`'s entries are `first[r]` up to `first[r + 1]`. */
interface Rows {
  first: Int32Array;
  id: Int32Array;
  /** Beside each entry: the perceived seconds of the walk it stands for, where it is one. */
  seconds: Float64Array;
}

/** The stops and lines the search rides, built once a job from the lines' paths. */
export interface BusNetwork {
  /** Stop ids up to this. */
  stops: number;
  /** By line: its hops are `hopCount` from `hopFirst`, as in the paths; 0 for a line that runs nowhere or has no bus. */
  hopFirst: Int32Array;
  hopCount: Int32Array;
  /** By line: half its wait and its whole wait, perceived seconds. */
  halfWait: Float64Array;
  fullWait: Float64Array;
  /** By hop of the paths: its line, the stop it starts from, and the perceived seconds of riding it. */
  hopLine: Int32Array;
  hopStop: Int32Array;
  hopSeconds: Float64Array;
  /** The stops some line calls at, ascending: the only ones a search reaches. */
  served: Int32Array;
  /** By stop: the lines that call there, ascending. */
  stopLines: Rows;
  /** By stop: the stops within a walk to change lines, ascending, with the walk. */
  transfers: Rows;
  /** By traffic zone: the stops in reach of its centre, ascending, with the walk. */
  zoneStops: Rows;
  /** By stop: the traffic zones whose centre is in reach, ascending, with the walk. */
  stopZones: Rows;
}

/** Rows from lists by row, each kept in the order given. */
function rowsOf(count: number, lists: readonly (readonly [number, number][] | undefined)[]): Rows {
  const first = new Int32Array(count + 1);
  let total = 0;
  for (let r = 0; r < count; r++) {
    first[r] = total;
    total += lists[r]?.length ?? 0;
  }
  first[count] = total;
  const id = new Int32Array(total);
  const seconds = new Float64Array(total);
  let at = 0;
  for (let r = 0; r < count; r++) {
    for (const [k, s] of lists[r] ?? []) {
      id[at] = k;
      seconds[at++] = s;
    }
  }
  return { first, id, seconds };
}

/** The perceived seconds of a walk `metres` long in a straight line. */
function walkSeconds(metres: number): number {
  const M = modes();
  return (M.perceivedWeight.values.walking / M.walkingSpeed.value) * metres * M.detourFactor.value;
}

/**
 * The bus network of a job: its copy of the stops and lines, `input`, the
 * paths and ride times it found for them, `paths`, and the city's traffic
 * zones. A line with no hop, or no bus, runs nowhere. Null where no line
 * runs, so a city with no bus pays nothing.
 */
export function busNetworkOf(input: Pick<LinesInput, "stopX" | "stopZ" | "stopFlags" | "lineBuses" | "lineExtraWait">, paths: LinePathState, zones: { [K in "buildings" | "centreX" | "centreZ"]: ArrayLike<number> }): BusNetwork | null {
  const M = modes();
  const W = M.perceivedWeight.values;
  const lines = paths.from.length;
  const hops = paths.hopFirst.length > 0 ? paths.pathFirst.length : 0;
  const hopFirst = new Int32Array(lines);
  const hopCount = new Int32Array(lines);
  const halfWait = new Float64Array(lines);
  const fullWait = new Float64Array(lines);
  const hopLine = new Int32Array(hops).fill(NONE);
  const hopStop = new Int32Array(hops).fill(NONE);
  const hopSeconds = new Float64Array(hops);
  const stops = input.stopFlags.length;
  const linesAt: [number, number][][] = [];
  let running = 0;
  for (let line = 0; line < lines; line++) {
    const count = paths.hopCount[line] ?? 0;
    const buses = line < input.lineBuses.length ? (input.lineBuses[line] ?? 0) : 0;
    if ((paths.from[line] ?? -1) < 0 || count === 0 || buses < 1) continue;
    const first = paths.hopFirst[line] ?? 0;
    const stopAt = paths.stopFirst[line] ?? 0;
    const list = Array.from(paths.stops.subarray(stopAt, stopAt + (paths.stopCount[line] ?? 0)));
    // The stop each hop starts from, in the order a bus drives them: out along the served stops and back, or round the loop.
    const served = paths.served[line] ?? 0;
    const starts: number[] = [];
    if ((paths.loop[line] ?? 0) === 1) for (let i = 0; i + 1 < list.length; i++) starts.push(list[i] ?? NONE);
    else {
      for (let i = 0; i + 1 < served; i++) starts.push(list[i] ?? NONE);
      for (let i = served - 1; i > 0; i--) starts.push(list[i] ?? NONE);
    }
    if (starts.length !== count || starts.some((s) => s < 0 || s >= stops || ((input.stopFlags[s] ?? 0) & STOP_IN_USE) === 0)) continue;
    let trip = 0;
    for (let h = first; h < first + count; h++) trip += paths.hopTime[h * P + MORNING_PEAK] ?? 0;
    // The wait as the line panel reads it (`lineWait`), in whole seconds.
    const wait = Math.floor(trip / buses + 0.5);
    // A full line's riders wait more at every boarding (M6-10, crowding.ts). An input from before version 67 has none.
    const extra = line < (input.lineExtraWait?.length ?? 0) ? (input.lineExtraWait[line] ?? 0) : 0;
    hopFirst[line] = first;
    hopCount[line] = count;
    halfWait[line] = W.waiting * (wait / 2 + extra);
    fullWait[line] = W.waiting * (wait + extra);
    for (let k = 0; k < count; k++) {
      const h = first + k;
      const stop = starts[k] ?? NONE;
      hopLine[h] = line;
      hopStop[h] = stop;
      hopSeconds[h] = W.riding * (paths.hopTime[h * P + MORNING_PEAK] ?? 0);
      const at = (linesAt[stop] ??= []);
      if (at[at.length - 1]?.[0] !== line) at.push([line, 0]);
    }
    running++;
  }
  if (running === 0) return null;
  // The stops the lines call at, ascending: no other stop is walked to or from.
  const served: number[] = [];
  for (let s = 0; s < stops; s++) if (linesAt[s] !== undefined) served.push(s);
  const transferMetres = M.bus.transferMetres.value;
  const kerbMetres = M.bus.accessMetres.value;
  const stationMetres = M.bus.stationAccessMetres.value;
  const walks: [number, number][][] = [];
  for (const a of served) {
    for (const b of served) {
      if (a === b) continue;
      const dx = (input.stopX[b] ?? 0) - (input.stopX[a] ?? 0);
      const dz = (input.stopZ[b] ?? 0) - (input.stopZ[a] ?? 0);
      const metres = Math.sqrt(dx * dx + dz * dz);
      if (metres <= transferMetres) (walks[a] ??= []).push([b, walkSeconds(metres)]);
    }
  }
  // A zone reaches a stop within the walk of its centre: only a zone with buildings makes or draws trips.
  const zoneLists: [number, number][][] = [];
  const stopLists: [number, number][][] = [];
  for (let z = 0; z < ZONES; z++) {
    if ((zones.buildings[z] ?? 0) === 0) continue;
    const cx = zones.centreX[z] ?? 0;
    const cz = zones.centreZ[z] ?? 0;
    for (const s of served) {
      // People walk further to a bus station than to a kerb stop (M6-23).
      const accessMetres = ((input.stopFlags[s] ?? 0) & STOP_STATION) !== 0 ? stationMetres : kerbMetres;
      const dx = (input.stopX[s] ?? 0) - cx;
      const dz = (input.stopZ[s] ?? 0) - cz;
      if (dx > accessMetres || dx < -accessMetres || dz > accessMetres || dz < -accessMetres) continue;
      const metres = Math.sqrt(dx * dx + dz * dz);
      if (metres > accessMetres) continue;
      const seconds = walkSeconds(metres);
      (zoneLists[z] ??= []).push([s, seconds]);
      (stopLists[s] ??= []).push([z, seconds]);
    }
  }
  return {
    stops,
    hopFirst,
    hopCount,
    halfWait,
    fullWait,
    hopLine,
    hopStop,
    hopSeconds,
    served: Int32Array.from(served),
    stopLines: rowsOf(stops, linesAt),
    transfers: rowsOf(stops, walks),
    zoneStops: rowsOf(ZONES, zoneLists),
    stopZones: rowsOf(stops, stopLists),
  };
}

/** One line ridden on a trip: the first hop and the last, of the paths' hops. */
export interface BusLeg {
  board: number;
  last: number;
}

/**
 * The least cost by bus from one origin zone to every other, and the way
 * it rides, worked out in rounds (see the top of the file). Reused from
 * zone to zone: each search clears only what the last one wrote.
 */
export class BusSearch {
  readonly net: BusNetwork;
  /** Rounds: the most lines a trip rides. */
  readonly rounds: number;
  /** By round and stop, `k * stops + s`: the least cost at the stop ready to board the next line, and the stop it was reached from on foot (itself after riding there; NONE from the origin). */
  private readonly ready: Float64Array;
  private readonly readyFrom: Int32Array;
  /** By round and stop: the least cost leaving a bus there in round `k`, and the first and last hop ridden to it. */
  private readonly arrive: Float64Array;
  private readonly arriveBoard: Int32Array;
  private readonly arriveLast: Int32Array;
  /** By destination zone: the least cost, the stop and the round that reach it. */
  private readonly cost: Float64Array;
  private readonly destStop: Int32Array;
  private readonly destRound: Uint8Array;
  /** What the last search wrote, to clear. */
  private readonly touchedSlots: number[] = [];
  private readonly touchedZones: number[] = [];
  /** By line: the search and round it was last marked in. */
  private readonly lineMark: Int32Array;
  private mark = 0;
  /** The zone the last search ran from, NONE for none. */
  origin = NONE;
  /** The stop it ran from instead (`fromStop`), NONE for none. */
  private stop = NONE;

  constructor(net: BusNetwork) {
    this.net = net;
    this.rounds = modes().bus.mostChanges.value + 1;
    const slots = (this.rounds + 1) * net.stops;
    this.ready = new Float64Array(slots).fill(Infinity);
    this.readyFrom = new Int32Array(slots).fill(NONE);
    this.arrive = new Float64Array(slots).fill(Infinity);
    this.arriveBoard = new Int32Array(slots).fill(NONE);
    this.arriveLast = new Int32Array(slots).fill(NONE);
    this.cost = new Float64Array(ZONES).fill(Infinity);
    this.destStop = new Int32Array(ZONES).fill(NONE);
    this.destRound = new Uint8Array(ZONES);
    this.lineMark = new Int32Array(net.hopFirst.length);
  }

  /** Runs the search from zone `o`, unless it was the last one run. */
  from(o: number): void {
    if (this.origin === o) return;
    this.clear();
    this.origin = o;
    const access = this.net.zoneStops;
    const [a, b] = [access.first[o] ?? 0, access.first[o + 1] ?? 0];
    for (let k = a; k < b; k++) this.startAt(access.id[k] ?? 0, access.seconds[k] ?? 0);
    if (a !== b) this.reachZones(o, this.ride());
  }

  /** Runs the search from someone standing at stop `s` (M6-18), for `legsBetween`. It reaches stops only, no zone. */
  private fromStop(s: number): void {
    if (this.stop === s) return;
    this.clear();
    this.stop = s;
    this.startAt(s, 0);
    this.ride();
  }

  /** The lines ridden for least from stop `board` to stop `leave`, first to last, boarding at the one and leaving at the other: none where no bus goes between them. */
  legsBetween(board: number, leave: number): BusLeg[] {
    this.fromStop(board);
    let base = Infinity;
    let round = 0;
    for (let k = 1; k <= this.rounds; k++) {
      const c = this.arrive[k * this.net.stops + leave] ?? Infinity;
      if (c < base) {
        base = c;
        round = k;
      }
    }
    return round === 0 ? [] : this.legsAt(leave, round);
  }

  /** Forgets what the last search wrote. */
  private clear(): void {
    this.origin = NONE;
    this.stop = NONE;
    for (const i of this.touchedSlots) {
      this.ready[i] = Infinity;
      this.readyFrom[i] = NONE;
      this.arrive[i] = Infinity;
      this.arriveBoard[i] = NONE;
      this.arriveLast[i] = NONE;
    }
    this.touchedSlots.length = 0;
    for (const z of this.touchedZones) {
      this.cost[z] = Infinity;
      this.destStop[z] = NONE;
      this.destRound[z] = 0;
    }
    this.touchedZones.length = 0;
  }

  /** Puts the rider at stop `s` ready to board, `seconds` into the trip. */
  private startAt(s: number, seconds: number): void {
    this.ready[s] = seconds;
    this.readyFrom[s] = NONE;
    this.touchedSlots.push(s);
  }

  /** Runs the rounds from the stops started at, and returns how many it took. */
  private ride(): number {
    const net = this.net;
    const S = net.stops;
    const { ready, readyFrom, arrive, arriveBoard, arriveLast, touchedSlots } = this;
    const served = net.served;
    const lineCount = net.hopFirst.length;
    // Each round scans the served stops in ascending order where a sort would order them: the same order, without the sort.
    let rounds = 0;
    for (let k = 1; k <= this.rounds; k++) {
      const before = (k - 1) * S;
      const here = k * S;
      // The lines through a stop the last round reached, ascending.
      this.mark++;
      let any = false;
      for (let j = 0; j < served.length; j++) {
        const s = served[j] ?? 0;
        if ((ready[before + s] ?? Infinity) === Infinity) continue;
        any = true;
        for (let i = net.stopLines.first[s] ?? 0; i < (net.stopLines.first[s + 1] ?? 0); i++) this.lineMark[net.stopLines.id[i] ?? 0] = this.mark;
      }
      if (!any) break;
      rounds = k;
      const wait = k === 1 ? net.halfWait : net.fullWait;
      for (let line = 0; line < lineCount; line++) {
        if (this.lineMark[line] !== this.mark) continue;
        const first = net.hopFirst[line] ?? 0;
        const count = net.hopCount[line] ?? 0;
        const boardCost = wait[line] ?? 0;
        let onboard = Infinity;
        let board = NONE;
        let ridden = 0;
        // Twice round, so a ride may run on past the line's last hop to its first.
        for (let i = 0; i < 2 * count; i++) {
          const h = first + (i % count);
          const r = ready[before + (net.hopStop[h] ?? 0)] ?? Infinity;
          if (r < Infinity && r + boardCost < onboard) {
            onboard = r + boardCost;
            board = h;
            ridden = 0;
          }
          // On the second lap a stop boards no cheaper than it did on the first: with no bus to ride on, the line is done.
          if (onboard === Infinity) {
            if (i >= count) break;
            continue;
          }
          // Never more than once round: `legHops` lists a leg's hops up to one circle.
          if (ridden === count) {
            onboard = Infinity;
            board = NONE;
            continue;
          }
          ridden++;
          onboard += net.hopSeconds[h] ?? 0;
          const at = here + (net.hopStop[first + ((i + 1) % count)] ?? 0);
          if (onboard < (arrive[at] ?? Infinity)) {
            if ((arrive[at] ?? Infinity) === Infinity && (ready[at] ?? Infinity) === Infinity) touchedSlots.push(at);
            arrive[at] = onboard;
            arriveBoard[at] = board;
            arriveLast[at] = h;
          }
        }
      }
      if (k === this.rounds) break;
      // Ready for the next line: where the bus left them, then a walk to a stop near.
      for (let j = 0; j < served.length; j++) {
        const s = served[j] ?? 0;
        const base = arrive[here + s] ?? Infinity;
        if (base === Infinity) continue;
        ready[here + s] = base;
        readyFrom[here + s] = s;
      }
      for (let j = 0; j < served.length; j++) {
        const s = served[j] ?? 0;
        const base = arrive[here + s] ?? Infinity;
        if (base === Infinity) continue;
        for (let i = net.transfers.first[s] ?? 0; i < (net.transfers.first[s + 1] ?? 0); i++) {
          const t = net.transfers.id[i] ?? 0;
          const c = base + (net.transfers.seconds[i] ?? 0);
          const at = here + t;
          if (c < (ready[at] ?? Infinity)) {
            if ((ready[at] ?? Infinity) === Infinity && (arrive[at] ?? Infinity) === Infinity) touchedSlots.push(at);
            ready[at] = c;
            readyFrom[at] = s;
          }
        }
      }
    }
    return rounds;
  }

  /** Each destination by the stop and round that reach it for least, the walk from the stop included; the lower stop, then round, on a tie. */
  private reachZones(o: number, rounds: number): void {
    // A stop's walks are the same whatever the round, so only its least arrival, the lowest round on a tie, can win a zone.
    const { arrive, cost, destStop, destRound, touchedZones } = this;
    const { served, stopZones: egress, stops: S } = this.net;
    for (let j = 0; j < served.length; j++) {
      const s = served[j] ?? 0;
      let base = Infinity;
      let round = 0;
      for (let k = 1; k <= rounds; k++) {
        const c = arrive[k * S + s] ?? Infinity;
        if (c < base) {
          base = c;
          round = k;
        }
      }
      if (base === Infinity) continue;
      for (let i = egress.first[s] ?? 0; i < (egress.first[s + 1] ?? 0); i++) {
        const z = egress.id[i] ?? 0;
        if (z === o) continue;
        const c = base + (egress.seconds[i] ?? 0);
        if (c < (cost[z] ?? Infinity)) {
          if ((cost[z] ?? Infinity) === Infinity) touchedZones.push(z);
          cost[z] = c;
          destStop[z] = s;
          destRound[z] = round;
        }
      }
    }
  }

  /** The zones the last search reached and their costs, `[zone, seconds, ...]`, to read back with `secondsTo` later (`keptCosts`). */
  costsReached(): Float64Array {
    const out = new Float64Array(2 * this.touchedZones.length);
    this.touchedZones.forEach((z, i) => {
      out[2 * i] = z;
      out[2 * i + 1] = this.cost[z] ?? Infinity;
    });
    return out;
  }

  /** The least perceived seconds by bus from the last search's origin to zone `d`, Infinity where no bus reaches it. */
  secondsTo(d: number): number {
    return this.cost[d] ?? Infinity;
  }

  /** The lines ridden from the last search's origin to zone `d`, first to last: none where no bus reaches it. */
  legsTo(d: number): BusLeg[] {
    return this.legsAt(this.destStop[d] ?? NONE, this.destRound[d] ?? 0);
  }

  /** The lines ridden to stop `s`, left by bus in round `k`. */
  private legsAt(s: number, k: number): BusLeg[] {
    const legs: BusLeg[] = [];
    const S = this.net.stops;
    while (s !== NONE && k >= 1) {
      const at = k * S + s;
      const board = this.arriveBoard[at] ?? NONE;
      legs.push({ board, last: this.arriveLast[at] ?? NONE });
      // Where the rider stood to board: reached in the round before, by bus or on foot from where a bus left them.
      const from = this.net.hopStop[board] ?? NONE;
      k--;
      s = k === 0 ? NONE : (this.readyFrom[k * S + from] ?? NONE);
    }
    return legs.reverse();
  }
}

/** The hops a leg rides, in order: from its first round its line to its last. */
export function legHops(net: BusNetwork, leg: BusLeg): number[] {
  const line = net.hopLine[leg.board] ?? NONE;
  const first = net.hopFirst[line] ?? 0;
  const count = net.hopCount[line] ?? 1;
  const hops: number[] = [];
  for (let h = leg.board; ; h = first + ((h - first + 1) % count)) {
    hops.push(h);
    if (h === leg.last || hops.length >= count) break;
  }
  return hops;
}

/** One bus ridden on a trip (M6-18), for the client to draw: the line, its hops ridden as `LinePathRow.hops` orders them, `first` round to `last`, and the stops it is boarded and left at. */
export interface BusRide {
  line: number;
  first: number;
  last: number;
  board: number;
  leave: number;
}

/** What a client asks about rides between stops (M6-18): the least costly way from stop `board` to stop `leave`, as the split's riders take it, or none where no bus goes. */
export type BusRidesBetween = (board: number, leave: number) => BusRide[];

/** `BusRidesBetween` on `net`. A way from stop to stop, so it boards and leaves where `zoneWalks` says a trip does. */
export function busRidesOn(net: BusNetwork): BusRidesBetween {
  const search = new BusSearch(net);
  const known = (s: number): boolean => Number.isInteger(s) && s >= 0 && s < net.stops;
  return (board, leave) => {
    if (!known(board) || !known(leave) || board === leave) return [];
    return search.legsBetween(board, leave).map((leg) => {
      const line = net.hopLine[leg.board] ?? 0;
      const at = net.hopFirst[line] ?? 0;
      const [first, last] = [leg.board - at, leg.last - at];
      return { line, first, last, board: net.hopStop[leg.board] ?? NONE, leave: net.hopStop[at + ((last + 1) % (net.hopCount[line] ?? 1))] ?? NONE };
    });
  };
}

// ---- Riders ----

/** The trips by bus between zones a day (M6-09), kept in state for the client's questions. Whole thousandths of a person. Replaced, never changed in place. */
export interface BusTripState {
  /** The start tick of the job they came from, or -1 for none. */
  from: number;
  /** By stop and period, `stop * TRAFFIC_PERIODS + period`: people boarding a first line there, leaving their last there, and changing onto a line there. */
  stopBoard: Float64Array;
  stopLeave: Float64Array;
  stopChange: Float64Array;
  /** By origin zone: its pairs are `first[o]` up to `first[o + 1]`. Empty where there are none. */
  first: Int32Array;
  /** By pair: the destination zone, ascending in a row; the people a day, commutes both ways and shopping; the stop they board first and the one they leave last. */
  to: Int32Array;
  people: Float64Array;
  board: Int32Array;
  leave: Int32Array;
}

/** No trips by bus. */
export function createBusTrips(): BusTripState {
  return { from: -1, stopBoard: new Float64Array(0), stopLeave: new Float64Array(0), stopChange: new Float64Array(0), first: new Int32Array(0), to: new Int32Array(0), people: new Float64Array(0), board: new Int32Array(0), leave: new Int32Array(0) };
}

/** A class's trips by bus: rows by origin, people by pair and period in whole thousandths (trips.ts's `ClassTrips`). */
interface ClassRows {
  first: Int32Array;
  to: Int32Array;
  cars: Uint32Array;
}

/** What the riders put on the lines and stops, and the pairs kept (`busRidersOf`). */
export interface BusRiders {
  /** By hop of the paths and period, and by line, as `LinePathState.hopRiders` and `riders`. */
  hopRiders: Float64Array;
  lineRiders: Float64Array;
  trips: BusTripState;
}

/**
 * Puts the people of `tables`, the trip table's trips by bus, commutes and
 * shopping, on the hops and stops they ride, each pair on the way `search`
 * finds from its origin, and keeps each pair. `hops` and `lines` size the
 * arrays by hop and by line, as the paths have them. `start` is the job's
 * start tick.
 */
export function busRidersOf(search: BusSearch, tables: readonly ClassRows[], hops: number, lines: number, start: number): BusRiders {
  const net = search.net;
  const S = net.stops;
  const hopRiders = new Float64Array(hops * P);
  const lineRiders = new Float64Array(lines);
  const stopBoard = new Float64Array(S * P);
  const stopLeave = new Float64Array(S * P);
  const stopChange = new Float64Array(S * P);
  const first = new Int32Array(ZONES + 1);
  const to: number[] = [];
  const people: number[] = [];
  const board: number[] = [];
  const leave: number[] = [];
  const byPeriod = new Float64Array(P);
  const cursor = new Int32Array(tables.length);
  for (let o = 0; o < ZONES; o++) {
    first[o] = to.length;
    for (let i = 0; i < tables.length; i++) cursor[i] = tables[i]?.first[o] ?? 0;
    // Merge the tables' rows by destination, ascending.
    for (;;) {
      let d = Infinity;
      for (let i = 0; i < tables.length; i++) {
        const t = tables[i] as ClassRows;
        if ((cursor[i] ?? 0) < (t.first[o + 1] ?? 0)) d = Math.min(d, t.to[cursor[i] ?? 0] ?? Infinity);
      }
      if (d === Infinity) break;
      byPeriod.fill(0);
      for (let i = 0; i < tables.length; i++) {
        const t = tables[i] as ClassRows;
        const k = cursor[i] ?? 0;
        if (k >= (t.first[o + 1] ?? 0) || t.to[k] !== d) continue;
        for (let p = 0; p < P; p++) byPeriod[p] = (byPeriod[p] ?? 0) + (t.cars[k * P + p] ?? 0);
        cursor[i] = k + 1;
      }
      let day = 0;
      for (let p = 0; p < P; p++) day += byPeriod[p] ?? 0;
      if (day <= 0) continue;
      search.from(o);
      const legs = search.legsTo(d);
      if (legs.length === 0) throw new Error(`bus trips from zone ${o} to zone ${d} have no way by bus`);
      legs.forEach((leg, l) => {
        const line = net.hopLine[leg.board] ?? 0;
        lineRiders[line] = (lineRiders[line] ?? 0) + day;
        for (const h of legHops(net, leg)) for (let p = 0; p < P; p++) hopRiders[h * P + p] = (hopRiders[h * P + p] ?? 0) + (byPeriod[p] ?? 0);
        const at = (net.hopStop[leg.board] ?? 0) * P;
        const into = l === 0 ? stopBoard : stopChange;
        for (let p = 0; p < P; p++) into[at + p] = (into[at + p] ?? 0) + (byPeriod[p] ?? 0);
      });
      const last = legs[legs.length - 1] as BusLeg;
      const lastLine = net.hopLine[last.board] ?? 0;
      const lineFirst = net.hopFirst[lastLine] ?? 0;
      const lineCount = net.hopCount[lastLine] ?? 1;
      const end = net.hopStop[lineFirst + ((last.last - lineFirst + 1) % lineCount)] ?? 0;
      for (let p = 0; p < P; p++) stopLeave[end * P + p] = (stopLeave[end * P + p] ?? 0) + (byPeriod[p] ?? 0);
      to.push(d);
      people.push(day);
      board.push(net.hopStop[legs[0]?.board ?? 0] ?? NONE);
      leave.push(end);
    }
  }
  first[ZONES] = to.length;
  const trips: BusTripState = {
    from: start,
    stopBoard,
    stopLeave,
    stopChange,
    first: to.length > 0 ? first : new Int32Array(0),
    to: Int32Array.from(to),
    people: Float64Array.from(people),
    board: Int32Array.from(board),
    leave: Int32Array.from(leave),
  };
  return { hopRiders, lineRiders, trips };
}

// ---- The job's output and the landing ----

/** The trips by bus as the job's output names them. */
export const BUS_OUTPUT_KEYS = {
  busStopBoard: "stopBoard",
  busStopLeave: "stopLeave",
  busStopChange: "stopChange",
  busFirst: "first",
  busTo: "to",
  busPeople: "people",
  busBoard: "board",
  busLeave: "leave",
} as const satisfies Record<string, Exclude<keyof BusTripState, "from">>;

export type BusOutput = { [K in keyof typeof BUS_OUTPUT_KEYS]: BusTripState[(typeof BUS_OUTPUT_KEYS)[K]] };

/** `trips` under the job output's names. */
export function busOutputOf(trips: BusTripState): BusOutput {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(BUS_OUTPUT_KEYS)) out[key] = trips[field];
  return out as BusOutput & JobData;
}

/** The trips by bus a job's output carries, from its start tick `start`. */
export function busTripsOfOutput(output: BusOutput, start: number): BusTripState {
  const trips: Record<string, unknown> = { from: start };
  for (const [key, field] of Object.entries(BUS_OUTPUT_KEYS)) trips[field] = output[key as keyof BusOutput];
  return trips as unknown as BusTripState;
}

/** The people riding hop `hop` of line `line` in period `period`, a day, as the last landing put them (M6-09). 0 for a line or hop that holds none. */
export function hopRiders(state: { linePaths: LinePathState; lines: { made: Float64Array } }, line: number, hop: number, period: number): number {
  const { linePaths } = state;
  if (!Number.isInteger(line) || line < 0 || line >= linePaths.from.length || (linePaths.from[line] ?? -1) < 0 || linePaths.made[line] !== state.lines.made[line]) return 0;
  if (!Number.isInteger(hop) || hop < 0 || hop >= (linePaths.hopCount[line] ?? 0) || !Number.isInteger(period) || period < 0 || period >= P) return 0;
  return (linePaths.hopRiders[((linePaths.hopFirst[line] ?? 0) + hop) * P + period] ?? 0) / 1000;
}

/** Whether every figure of `array` is a whole number of at least 0. */
function wholeFigures(array: Float64Array): boolean {
  for (let i = 0; i < array.length; i++) {
    const v = array[i] as number;
    if (!(Number.isSafeInteger(v) && v >= 0)) return false;
  }
  return true;
}

/** Why `value` is not trips by bus as a job's output or state hold them, or null. `withFrom` for state's, which carries its start tick. */
export function checkBusTrips(value: unknown, withFrom = true): string | null {
  if (typeof value !== "object" || value === null) return "they are not an object";
  const v = value as Record<string, unknown>;
  const kinds: [Exclude<keyof BusTripState, "from">, new (n: number) => unknown][] = [
    ["stopBoard", Float64Array],
    ["stopLeave", Float64Array],
    ["stopChange", Float64Array],
    ["first", Int32Array],
    ["to", Int32Array],
    ["people", Float64Array],
    ["board", Int32Array],
    ["leave", Int32Array],
  ];
  if (Object.keys(v).length !== kinds.length + (withFrom ? 1 : 0)) return "they do not have the arrays of trips by bus";
  if (withFrom && !(Number.isSafeInteger(v["from"]) && (v["from"] as number) >= -1)) return "their start tick is not a whole number";
  for (const [key, kind] of kinds) if (!(v[key] instanceof kind)) return `their ${key} is not the right kind of typed array`;
  const t = value as BusTripState;
  const stops = t.stopBoard.length;
  if (stops % P !== 0 || t.stopLeave.length !== stops || t.stopChange.length !== stops) return "their stops' figures are not one a stop and period";
  for (const a of [t.stopBoard, t.stopLeave, t.stopChange, t.people]) if (!wholeFigures(a)) return "their figures are not whole thousandths of a person, at least 0";
  const pairs = t.to.length;
  if (t.people.length !== pairs || t.board.length !== pairs || t.leave.length !== pairs) return "their arrays by pair differ in length";
  if (pairs === 0 ? t.first.length !== 0 : t.first.length !== ZONES + 1) return "their rows are not one a traffic zone";
  if (pairs > 0) {
    if (t.first[0] !== 0 || t.first[ZONES] !== pairs) return "their rows do not cover their pairs";
    for (let o = 0; o < ZONES; o++) {
      const a = t.first[o] as number;
      const b = t.first[o + 1] as number;
      if (b < a) return "their rows go backwards";
      for (let k = a; k < b; k++) if ((t.to[k] as number) < 0 || (t.to[k] as number) >= ZONES || (k > a && (t.to[k] as number) <= (t.to[k - 1] as number))) return `zone ${o}'s pairs are not zones, ascending`;
    }
    // A pair's stops are among the stops the figures are by.
    const ids = stops / P;
    for (let k = 0; k < pairs; k++) if ((t.board[k] as number) < 0 || (t.leave[k] as number) < 0 || (t.board[k] as number) >= ids || (t.leave[k] as number) >= ids) return "a pair has a malformed stop";
  }
  return null;
}
