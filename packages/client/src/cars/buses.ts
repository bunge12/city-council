// The buses on screen (M6-14, PRD "M6 Public transport: buses"): each bus a
// line runs, driving the path the last landing gave the line
// (`state.linePaths`) and standing at its stops. They are the client's, as
// the cars are: the sim moves none, two players need not see one at the
// same spot, and nothing here writes state or sends a command (CLAUDE.md
// rules 2 and 8).
//
// Each line has a timetable. Its round is its hops in the order driven, each
// the time to drive its path at the period's congested speeds, as the cars
// drive them, and the dwell at the stop it reaches. Bus k of n is due k/n of
// a round behind the first, so they are evenly spaced. Where the buses of all
// its lines would come to a stop faster than it can take them in turn, they
// stand there for less and drive slower to make up for it, and past that
// their lines' rounds take longer (`fitRounds`).
//
// Each bus then drives to its timetable as far as the others let it (#1136).
// It keeps behind a bus in its way and takes turns with them at junctions
// (cars/bus-spacing.ts), and it stays at a stop a little longer when the bus
// before it there has only just left. One held up so is late (`slip`): it
// makes that up as it drives, and its line's others fall back toward it, so
// they even out again. It keeps behind the cars ahead of it too, and waits at
// lights and for people on a crossing (cars/bus-road.ts); the cars keep their
// gap behind it and off a junction it holds (`keepGaps` and `holdAtJunctions`
// in traffic-cars.ts). The clock is the cars', and stands while the game does.
//
// A hop's path is laid out only once a bus on it is near the point looked
// at, a few milliseconds a frame, and kept until the roads change. A round's
// times are worked out for every line when a landing or a change to a line
// arrives, which costs a sum over its path.
//
// A road changed since a line's landing (its stamp) ends what is drawn of
// it: its buses run on the part of the round before that road, and none is
// drawn past it until the next landing routes the line again.

import { BACKWARD, FORWARD, TRAFFIC_BALANCE, bridgeDeckLevel, freeFlowTime, hopIndices, hopRiders, isStop, linePathOf, lineRoundTrip, roadTypeOf, trafficSpill, trafficTime, type LinePathRow, type RoadNetwork, type Terrain } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { BUSES, BUS_COUNTS, BUS_STOPS, CARS, type Preset } from "../render/config";
import { carPath, distanceAt, placeAt, secondsAt, speedAt, type CarPath, type CarPlace, type OffRoad, type PathPiece } from "../render/car-path";
import { junctionAt, liveRoadSegment, roadHeightAlong, type Junction, type RoadNet } from "../render/road-geometry";
import { busOffset } from "../render/road-strips";
import { zoomBand } from "../camera/zoom-band";
import type { Ray } from "../camera/pick";
import { rayBoxDistance } from "../render/building-pick";
import { BusSpacing, type HeldJunction, type SpacedBus } from "./bus-spacing";
import { roadAhead, type BusRoadHost } from "./bus-road";
import type { BusOnWay } from "./give-way";
import { assignBays, callId, type BayCall, type BayWay, type StationSite } from "./station-bays";
import { drawnSpeed, periodSeconds, type RoadObstacle } from "./traffic-cars";

type SimState = Parameters<typeof trafficTime>[0];

export interface BusesHost {
  state(): ReadonlyDeep<SimState> | null;
  terrain(): Terrain | null;
  /** Metres along its segment that stop `id`'s shelter and sign are drawn at (render/bus-stops.ts), or null where it is not drawn. */
  stopAt(id: number): { seg: number; t: number } | null;
  /** The cars, lights and people the buses look out for (#1136). None if left out. */
  road?: BusRoadHost;
  /** The bus station stop `id` belongs to, where its buses stand in bays, or null for a stop at the kerb (M6-24). None if left out. */
  stationAt?(id: number): StationSite | null;
}

export interface BusesView {
  /** Camera height over the ground below it, metres. */
  height: number;
  /** The ground point the camera looks at. */
  x: number;
  z: number;
  preset: Preset;
  running: boolean;
  /** Seconds the motion clock moved this frame. */
  clock: number;
}

/**
 * The people aboard one bus of `line` on its hop `hop`, on average over
 * `period`: the hop's riders in the period, shared between the buses that
 * pass in it. A line's buses each go round as often as the period holds its
 * round trip. 0 while the line has no landed path, or no riders.
 */
export function ridersAboard(state: Parameters<typeof lineRoundTrip>[0], line: number, hop: number, period: number): number {
  const trip = lineRoundTrip(state, line, period);
  const buses = state.lines.buses[line] ?? 0;
  if (trip === null || !(trip > 0) || buses < 1) return 0;
  return hopRiders(state, line, hop, period) / ((buses * periodSeconds(period)) / trip);
}

/** A bus on screen. */
export interface Bus {
  /** Its line and its place among the line's buses, as one number (`busId`). */
  id: number;
  line: number;
  /** Which of the line's buses it is, from 0. */
  index: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  seg: number;
  /** The line's colour, an index into the sim's palette. */
  colour: number;
  /** The hop of its line's round it is on, in the order driven, as `state.linePaths` keeps them. */
  hop: number;
  /** The place in the line's list, from 0, of the stop it is heading for, or stands at. */
  to: number;
  /** Whether it stands at that stop. */
  standing: boolean;
  /** Real metres a second it drives at now. */
  speed: number;
}

/** Buses a line may be numbered to in a bus's id: more than the sim's `mostBuses`. */
const IDS_PER_LINE = 1024;
export const busId = (line: number, index: number): number => line * IDS_PER_LINE + index;

/** The bus of `size` whose box `ray` enters first, no further than `limit`, or null. A bus far off is picked a little past its own size. */
export function pickBus(ray: Ray, list: readonly Bus[], size: { length: number; width: number; height: number }, limit = Infinity): { bus: Bus; distance: number } | null {
  let best: { bus: Bus; distance: number } | null = null;
  for (const bus of list) {
    const grow = Math.hypot(bus.x - ray.ox, bus.y - ray.oy, bus.z - ray.oz) * BUSES.pickGrow;
    const [hx, hz] = [size.length / 2 + grow, size.width / 2 + grow];
    const d = rayBoxDistance(ray, { extent: { minX: -hx, maxX: hx, minY: 0, maxY: size.height + grow, minZ: -hz, maxZ: hz }, x: bus.x, y: bus.y, z: bus.z, angle: -bus.heading, sx: 1, sz: 1 }, best?.distance ?? limit);
    if (d !== null && d < (best?.distance ?? Infinity)) best = { bus, distance: d };
  }
  return best;
}

/** One hop of a line's round, in real seconds. */
export interface HopRun {
  /** Seconds into the round it starts at. */
  start: number;
  /** Seconds it drives, and those with the dwell at its end. */
  drive: number;
  total: number;
  /** Seconds into it that a bus on it is drawn for: all of it, less where a road on it changed, 0 past one. */
  drawn: number;
  /** The place in the line's list of the stop it reaches. */
  to: number;
  pieces: PathPiece[];
  /** Out of a bus station's bay at its start, and into one at its end (M6-24). */
  leave: OffRoad | null;
  enter: OffRoad | null;
  /** Its pieces' speeds as a key: a path laid out at others is laid out again. */
  speeds: string;
  /** Set once a road on it changed after its path was laid out: the path is driven as it is, up to `drawn`, and not laid out again. */
  ended?: boolean;
}

/** Where in its round bus `index` of `buses` is at `seconds` into the first bus's: the hop, and the seconds into it. */
export function busAt(hops: readonly Pick<HopRun, "start" | "total">[], round: number, seconds: number, index: number, buses: number): { hop: number; seconds: number } {
  let p = (seconds - (index * round) / Math.max(1, buses)) % round;
  if (p < 0) p += round;
  let lo = 0;
  let hi = hops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((hops[mid]?.start ?? 0) <= p) lo = mid;
    else hi = mid - 1;
  }
  return { hop: lo, seconds: p - (hops[lo]?.start ?? 0) };
}

/** What `fitRounds` reads of a line: how many buses it runs, its hops as `lineRound` gives them, and the stop and way each ends at, as one key. */
export interface RoundToFit {
  buses: number;
  hops: readonly HopRun[];
  stops: readonly string[];
}

/**
 * The lines' rounds as they are driven, so no stop is due more buses than it can take one after another. A stop's
 * buses come, from all its lines together, `every` so many seconds on average. Where that leaves less than the dwell
 * and `BUSES.clearSeconds` for one to pull out and the next to pull in, they stand there for less, no less than
 * `BUSES.leastDwell`, and the time goes to the drive there: the round stays as long. Where even that does not fit,
 * each line that calls there takes longer over its whole round.
 */
export function fitRounds(lines: readonly RoundToFit[]): { rounds: { hops: HopRun[]; round: number }[]; every: Map<string, number> } {
  const often = new Map<string, number>();
  const lengths = lines.map(({ hops }) => hops.reduce((sum, h) => sum + h.total, 0));
  lines.forEach(({ buses, stops }, i) => {
    for (const key of stops) often.set(key, (often.get(key) ?? 0) + buses / (lengths[i] ?? 1));
  });
  const least = BUSES.leastDwell + BUSES.clearSeconds;
  const stretch = lines.map(({ stops }) => stops.reduce((most, key) => Math.max(most, least * (often.get(key) ?? 0)), 1));
  const every = new Map<string, number>();
  lines.forEach(({ buses, stops }, i) => {
    for (const key of stops) every.set(key, (every.get(key) ?? 0) + buses / ((lengths[i] ?? 1) * (stretch[i] ?? 1)));
  });
  for (const [key, rate] of every) every.set(key, 1 / rate);
  const rounds = lines.map(({ hops, stops }, i) => {
    let start = 0;
    const fitted = hops.map((hop, h) => {
      const total = hop.total * (stretch[i] ?? 1);
      const whole = hop.drawn >= hop.total;
      const stands = Math.max(0, Math.min(hop.total - hop.drive, (every.get(stops[h] ?? "") ?? Infinity) - BUSES.clearSeconds));
      const drive = whole ? total - stands : hop.drive;
      const out = { ...hop, start, drive, total, drawn: whole ? total : hop.drawn };
      start += total;
      return out;
    });
    return { hops: fitted, round: start };
  });
  return { rounds, every };
}

/** Seconds to drive `pieces` from standing to standing, at their speeds: what the round is reckoned by before a path is laid out. */
function driveSeconds(pieces: readonly PathPiece[]): number {
  let seconds = 0;
  for (const p of pieces) if (p.speed > 0) seconds += Math.abs(p.to - p.from) / p.speed;
  const first = pieces[0]?.speed ?? 0;
  const last = pieces[pieces.length - 1]?.speed ?? 0;
  return seconds + first / (2 * BUSES.accel) + last / (2 * BUSES.brake);
}

/** Seconds about to drive a way between a road and a bay, the road's lanes and sidewalk as `YARD_ROAD` metres of it. */
function yardSeconds(way: OffRoad | null): number {
  if (!way) return 0;
  let metres = YARD_ROAD + way.round;
  for (let i = 1; i < way.way.length; i++) metres += Math.hypot((way.way[i]?.x ?? 0) - (way.way[i - 1]?.x ?? 0), (way.way[i]?.z ?? 0) - (way.way[i - 1]?.z ?? 0));
  return metres / way.speed;
}
const YARD_ROAD = 7;

/** Metres along a segment `length` long a bus's middle stands with the stop drawn at `t`, driving toward node B or A. */
export function standsAt(t: number, forward: boolean, length: number, busLength: number): number {
  const nose = BUS_STOPS.shelter.long / 2 + BUS_STOPS.sign.ahead + BUSES.pastSign;
  const s = t + (forward ? 1 : -1) * (nose - busLength / 2);
  const end = Math.min(BUSES.fromEnd, length / 2);
  return Math.max(end, Math.min(length - end, s));
}

/**
 * A line's round from its landed row (M6-14). `speed` is the real metres a
 * second a bus makes on an edge of its path, `2 * seg + dir`; `changed` tells
 * a segment changed since the row was routed; `stop` where along its segment
 * the stop at a place in the list is drawn. `bay` is the bay hop `h` ends in, which the next sets out from, or null
 * where it ends at a kerb: a bus turns off its road into it and out of it again either way, so it never turns round
 * on the road there.
 */
export function lineRound(
  net: Pick<RoadNet, "segLength">,
  row: LinePathRow,
  period: number,
  busLength: number,
  speed: (edge: number) => number,
  changed: (seg: number) => boolean,
  stop: (place: number) => number,
  bay: (h: number) => BayWay | null = () => null,
): { hops: HopRun[]; round: number } {
  const places = hopIndices(row.stops.length, row.served, row.loop);
  const dwell = TRAFFIC_BALANCE.modes.bus.dwellSeconds.value;
  const hops: HopRun[] = [];
  const n = row.hops.length;
  const onSeg = (seg: number, s: number): number => Math.max(0, Math.min(net.segLength[seg] ?? 0, s));
  /**
   * Metres along its segment a bus stands at the kerb where hop `h` ends, and so where the next hop sets out. Past the
   * stop, or short of it, where a station stands so close on the same road that the way out of its yard meets the road
   * beyond the stop, or the way in leaves it before: a bus drives on and never back.
   */
  const kerb = (h: number): number => {
    const path = row.hops[h]?.path ?? [];
    const edge = path[path.length - 1] ?? 0;
    const [seg, forward] = [edge >> 1, (edge & 1) === 0];
    const dir = forward ? 1 : -1;
    let s = standsAt(stop(places[h]?.[1] ?? 0), forward, net.segLength[seg] ?? 0, busLength);
    const leave = path.length === 1 ? bay((h + n - 1) % n)?.leave(forward) : undefined;
    if (leave) s = dir * Math.max(dir * s, dir * onSeg(seg, leave.at + dir * leave.round) + CARS.leastPiece);
    const next = row.hops[(h + 1) % n]?.path ?? [];
    const enter = next.length === 1 && next[0] === edge ? bay((h + 1) % n)?.enter(forward) : undefined;
    if (enter) s = dir * Math.min(dir * s, dir * onSeg(seg, enter.at - dir * enter.round) - CARS.leastPiece);
    return onSeg(seg, s);
  };
  let start = 0;
  let gone = false;
  row.hops.forEach((hop, h) => {
    const [a, b] = places[h] ?? [0, 0];
    const pieces: PathPiece[] = [];
    const last = hop.path.length - 1;
    const [out, into] = [bay((h + row.hops.length - 1) % row.hops.length), bay(h)];
    let leave: OffRoad | null = null;
    let enter: OffRoad | null = null;
    const before = row.hops[(h + row.hops.length - 1) % row.hops.length]?.path ?? [];
    for (let i = 0; i <= last && !gone; i++) {
      const edge = hop.path[i] ?? 0;
      const seg = edge >> 1;
      if (changed(seg)) {
        gone = true;
        break;
      }
      const forward = (edge & 1) === 0;
      const length = net.segLength[seg] ?? 0;
      const v = speed(edge);
      let from = forward ? 0 : length;
      const dir = forward ? 1 : -1;
      const onRoad = (s: number): number => Math.max(0, Math.min(length, s));
      if (i === 0 && out) {
        leave = out.leave(forward);
        from = onRoad(leave.at + dir * leave.round);
      } else if (i === 0) {
        // On from where the last hop stood.
        from = before[before.length - 1] === edge ? kerb((h + n - 1) % n) : standsAt(stop(a), forward, length, busLength);
        // Where the last hop came in the other way the line turns back: on a little, and round.
        if (before[before.length - 1] === (edge ^ 1)) {
          const stood = kerb((h + n - 1) % n);
          from = Math.max(0, Math.min(length, stood + (forward ? -1 : 1) * BUSES.turnAhead));
          pieces.push({ seg, from: stood, to: from, speed: v });
        }
      }
      let to = forward ? length : 0;
      if (i === last && into) {
        enter = into.enter(forward);
        to = onRoad(enter.at - dir * enter.round);
      } else if (i === last) to = kerb(h);
      // Into a yard close by: straight from another's, or after a turn round, which is then made further on.
      if (enter && i === last && (to - from) * dir < CARS.leastPiece) {
        from = onRoad(to - dir * CARS.leastPiece);
        const turn = i === 0 ? pieces[0] : undefined;
        if (turn) turn.to = from;
      }
      pieces.push({ seg, from, to, speed: v });
    }
    const whole = !gone;
    const drive = pieces.length > 0 ? driveSeconds(pieces) + yardSeconds(leave) + yardSeconds(enter) : 0;
    // Past a changed road the round keeps the time the landing gave the hop, so the buses before it stay spaced.
    const landed = (hop.time[period] ?? dwell) / CARS.carTimeScale;
    const total = whole ? drive + dwell / CARS.carTimeScale : Math.max(landed, drive);
    hops.push({ start, drive, total, drawn: whole ? total : pieces.length > 0 ? drive : 0, to: b, pieces, leave, enter, speeds: pieces.map((p) => p.speed.toFixed(3)).join() });
    start += total;
  });
  return { hops, round: start };
}

/** Whether two rows drive the same edges from the same stops. */
function sameHops(p: LinePathRow, q: LinePathRow): boolean {
  return p.served === q.served && p.loop === q.loop && p.stops.length === q.stops.length && p.hops.length === q.hops.length && p.hops.every((hop, h) => {
    const other = q.hops[h]?.path ?? [];
    return hop.path.length === other.length && hop.path.every((edge, i) => edge === other[i]);
  });
}

/** The first edge of `row`'s round on a segment `changed` names, counted from its start, or -1. */
function firstChanged(row: LinePathRow, changed: (seg: number) => boolean): number {
  let at = 0;
  for (const hop of row.hops) {
    for (const edge of hop.path) {
      if (changed(edge >> 1)) return at;
      at++;
    }
  }
  return -1;
}

/** A hop's path on screen, and what it was laid out for: where that changed, the old one is driven until it is laid out again. */
interface Laid {
  /** The segments it drives, in order. */
  segs: string;
  path: CarPath | null;
  /** What `path` was laid out for: the roads' version, the ends and the speeds. */
  made: string;
}

interface Run {
  line: number;
  made: number;
  colour: number;
  buses: number;
  /** Seconds the first bus is ahead of the clock. */
  offset: number;
  /** By bus: seconds it is ahead of its even place, or behind it, since the round or the line's buses changed under it or another bus held it up. It wears off as the bus drives. */
  slip: Float64Array;
  /** By bus: the seconds it has stayed at its stop past its dwell. */
  stayed: Float64Array;
  round: number;
  hops: HopRun[];
  /** The hops as `lineRound` gave them, before `fitRounds`. */
  own: HopRun[];
  /** By hop: the stop it ends at and the way driven there, as one key. */
  stops: string[];
  laid: Laid[];
  /** By hop: the corners x0, z0, x1, z1 of the box round its roads' ends. */
  boxes: Float64Array;
  /** What the round was worked out from (`refresh`). */
  row: LinePathRow;
  cut: number;
  stands: string;
}

/** How a bus that comes near on top of another is set back: this many seconds at a time, and how often at most. */
const SET_BACK = { seconds: 0.7, tries: 60 };

export interface BusesReport {
  /** Buses near enough to draw whose path is not laid out yet. */
  waiting: number;
  /** Lines with a round to drive. */
  lines: number;
}

export interface Buses {
  /** Moves the buses on with the clock and works out which are near the point looked at. */
  update(view: BusesView): void;
  /** The buses to draw, nearest the point looked at first past the preset's cap. */
  buses(): readonly Bus[];
  /** Bus `id` where it is now, or null: its line runs no such bus, or it is on a part of its round not drawn. */
  bus(id: number): Bus | null;
  /** Keeps bus `id` worked out wherever the camera goes and past the preset's cap, or none. */
  keep(id: number | null): void;
  /** What the cars keep their gap behind. */
  obstacles(): readonly RoadObstacle[];
  /** The junctions the buses hold, which the cars keep off (#1136). */
  junctions(): readonly HeldJunction[];
  /** The ways those drive, for the people who cross them (#1119). */
  ways(): readonly BusOnWay[];
  setPeriod(period: number): void;
  roadsChanged(): void;
  /** A new city was loaded. */
  reset(): void;
  report(): BusesReport;
}

/** The bus's length and width are the theme's. */
export function createBuses(host: BusesHost, busLength: number, busWidth: number): Buses {
  const size = { length: busLength, width: busWidth };
  const spacing = new BusSpacing(size);
  let period: number = CARS.period;
  let clock = 0;
  let kept: number | null = null;
  let runs = new Map<number, Run>();
  let list: Bus[] = [];
  /** The ids in `list`: the cars heed no bus that is not drawn. */
  let shown = new Set<number>();
  let near: RoadObstacle[] = [];
  let ways: BusOnWay[] = [];
  let waiting = 0;
  /** What the rounds were worked out from: a landing, a line or a road that changed gives new ones. */
  let seen: readonly unknown[] = [];
  let seenSpeeds: readonly unknown[] = [];
  let roads = 0;
  /** The bays the calls at the stations were given last (`assignBays`). */
  const bayOf = new Map<string, number>();
  const junctions = new Map<number, Junction | null>();
  /** By stop and way: the seconds between its buses on average, and the clock when one last left. */
  let every = new Map<string, number>();
  const left = new Map<string, number>();
  /** Those not drawn for want of room, each with the clock from when it may come on again. */
  const off = new Map<number, number>();

  const junctionOf = (net: RoadNet, node: number): Junction | null => {
    if (node < 0) return null;
    if (!junctions.has(node)) junctions.set(node, junctionAt(net, node));
    return junctions.get(node) ?? null;
  };

  /**
   * Works out again the round of each line that something changed under, each bus kept where it was on its hop. A line
   * whose path, stops, buses and speeds are as they were keeps its round, so an edit elsewhere costs a look at each path.
   */
  function refresh(state: ReadonlyDeep<SimState>, allSpeeds: boolean): void {
    const s = state as unknown as SimState;
    const net = state.roads as RoadNet;
    const speeds = new Map<number, number>();
    const speed = (edge: number): number => {
      let v = speeds.get(edge);
      if (v === undefined) {
        const seg = edge >> 1;
        const dir = (edge & 1) === 0 ? FORWARD : BACKWARD;
        const type = roadTypeOf(net as unknown as RoadNetwork, net.segType[seg] ?? 0);
        // A bus lane is clear of the traffic, as the sim times it (`segmentSeconds` in the sim's line-paths.ts).
        const clear = type !== undefined && (dir === FORWARD ? type.busLaneForward : type.busLaneBackward);
        v = drawnSpeed(net.segLength[seg] ?? 0, clear ? freeFlowTime(net as unknown as RoadNetwork, seg, true) : trafficTime(s, seg, period, dir) + trafficSpill(s, seg, period, dir));
        speeds.set(edge, v);
      }
      return v;
    };
    const next = new Map<number, Run>();
    const sites = new Map<number, StationSite | null>();
    const siteOf = (id: number): StationSite | null => {
      if (!sites.has(id)) sites.set(id, host.stationAt?.(id) ?? null);
      return sites.get(id) ?? null;
    };
    // Each line's calls at the stations, so every line has a bay of its own.
    const calls: BayCall[] = [];
    for (let line = 0; line < state.lines.flags.length; line++) {
      const row = (state.lines.buses[line] ?? 0) > 0 ? linePathOf(s, line) : null;
      if (!row) continue;
      hopIndices(row.stops.length, row.served, row.loop).forEach(([, b], hop) => {
        const stop = row.stops[b] ?? -1;
        if (hop < row.hops.length && siteOf(stop)?.seg === row.placeSeg[b]) calls.push({ line, made: row.made, hop, stop });
      });
    }
    const bays = assignBays(calls, (stop) => siteOf(stop)?.bays.length ?? 0, bayOf);
    for (let line = 0; line < state.lines.flags.length; line++) {
      const buses = state.lines.buses[line] ?? 0;
      const row = buses > 0 ? linePathOf(s, line) : null;
      if (!row || row.hops.length === 0) continue;
      const changed = (seg: number): boolean => !liveRoadSegment(net, seg) || (state.traffic.stamp[seg] ?? 0) >= row.from;
      const stop = (place: number): number => {
        const id = row.stops[place] ?? -1;
        const seg = row.placeSeg[place] ?? -1;
        const along = row.placeAlong[place] ?? 0;
        const drawn = isStop(s.stops, id) && s.stops.seg[id] === seg && s.stops.along[id] === along ? host.stopAt(id) : null;
        return drawn && drawn.seg === seg ? drawn.t : along / 8;
      };
      const was = runs.get(line);
      const same = was && was.made === row.made ? was : null;
      const cut = firstChanged(row, changed);
      const places = hopIndices(row.stops.length, row.served, row.loop);
      const bay = (h: number): BayWay | null => {
        const k = bays.get(callId(line, h));
        return k === undefined ? null : (siteOf(row.stops[places[h]?.[1] ?? -1] ?? -1)?.bays[k] ?? null);
      };
      const inBays = row.hops.map((_, h) => (bay(h) ? `${bays.get(callId(line, h))}@${siteOf(row.stops[places[h]?.[1] ?? -1] ?? -1)?.key}` : "")).join(";");
      const stands = row.stops.map((_, place) => stop(place).toFixed(2)).join() + inBays;
      // Past a changed road the round takes the landing's times, so a line with one is worked out again at each.
      if (same && !allSpeeds && cut < 0 && same.cut < 0 && same.buses === buses && same.stands === stands && sameHops(same.row, row)) {
        same.colour = state.lines.colour[line] ?? 0;
        next.set(line, same);
        continue;
      }
      // A road changed under a round being driven: its buses go on as they were up to it, and are not drawn past it.
      if (same && !allSpeeds && cut >= 0 && same.row.from === row.from && same.buses === buses && sameHops(same.row, row)) {
        same.colour = state.lines.colour[line] ?? 0;
        if (cut !== same.cut) endAt(same, row, cut);
        same.cut = cut;
        next.set(line, same);
        continue;
      }
      const { hops, round } = lineRound(net, row, period, busLength, speed, changed, stop, bay);
      if (!(round > 0)) continue;
      const boxes = new Float64Array(hops.length * 4);
      const laid = hops.map((hop, h): Laid => {
        let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
        for (const p of hop.pieces) {
          for (const node of [net.segA[p.seg] ?? 0, net.segB[p.seg] ?? 0]) {
            x0 = Math.min(x0, net.nodeX[node] ?? 0);
            x1 = Math.max(x1, net.nodeX[node] ?? 0);
            z0 = Math.min(z0, net.nodeZ[node] ?? 0);
            z1 = Math.max(z1, net.nodeZ[node] ?? 0);
          }
        }
        boxes.set([x0, z0, x1, z1], h * 4);
        const segs = hop.pieces.map((p) => p.seg).join();
        const old = same?.laid[h];
        return old && old.segs === segs ? old : { segs, path: null, made: "" };
      });
      const stops = hops.map((hop, h) => {
        const edge = row.hops[h]?.path.at(-1) ?? 0;
        // Each bay of a station is a place of its own.
        return `${row.stops[hop.to] ?? -1}:${bays.get(callId(line, h)) ?? ""}:${edge}`;
      });
      next.set(line, { line, made: row.made, colour: state.lines.colour[line] ?? 0, buses, offset: 0, slip: new Float64Array(buses), stayed: new Float64Array(buses), round, hops, own: hops, stops, laid, boxes, row, cut, stands });
    }
    // The stops' buses are counted over all the lines, so a line changed can change another's round.
    const all = [...next.values()];
    const fit = fitRounds(all.map((run) => ({ buses: run.buses, hops: run.own, stops: run.stops })));
    every = fit.every;
    for (const key of left.keys()) if (!every.has(key)) left.delete(key);
    all.forEach((run, i) => {
      const { hops, round } = fit.rounds[i] as { hops: HopRun[]; round: number };
      const was = runs.get(run.line);
      // A round cut short under its buses stays as they drive it.
      if (was === run && (run.cut >= 0 || hops.every((h, k) => h.drive === run.hops[k]?.drive && h.total === run.hops[k]?.total))) return;
      next.set(run.line, carriedOver(was && was.made === run.made ? was : null, { ...run, hops, round }));
    });
    runs = next;
  }

  /** `run` with its buses where they were on `same`, the line's round until now, or spread over its round where it had none. */
  function carriedOver(same: Run | null, run: Run): Run {
    const { hops, round, buses, line } = run;
    // A city's lines set out spread over their rounds, not all from their first stops at once.
    let at = round * ((line * 0.6180339887) % 1);
    const slip = new Float64Array(buses);
    if (same && same.hops.length === hops.length) {
      /** Seconds into the new round where bus `k` is on its hop now. */
      const now = (k: number): number => {
        const from = busAt(same.hops, same.round, clock + same.offset + (same.slip[k] ?? 0), k, same.buses);
        const a = same.hops[from.hop] as HopRun;
        const b = hops[from.hop] as HopRun;
        // A hop cut at a changed road is driven only so far: a bus stays the same way along it, and past the cut it is not drawn.
        if ((a.drawn < a.total && !a.ended) || b.drawn < b.total) return b.start + Math.min(b.total, from.seconds);
        return b.start + (from.seconds < a.drive ? (from.seconds / a.drive) * b.drive : Math.min(b.total, b.drive + from.seconds - a.drive));
      };
      at = now(0);
      // The rest stay where they are too, and close up or fall back to their even places as they drive.
      for (let k = 1; k < Math.min(buses, same.buses); k++) {
        const off = (now(k) - at + (k * round) / buses) % round;
        slip[k] = off > round / 2 ? off - round : off < -round / 2 ? off + round : off;
      }
    } else if (same) at = (((clock + same.offset) % same.round) / same.round) * round;
    return { ...run, offset: at - clock, slip, stayed: Float64Array.from(slip, (_, k) => same?.stayed[k] ?? 0) };
  }

  /** Ends what is drawn of `run` at edge `cut` of its row's round, a road that changed: its hops before it stay as they are. */
  function endAt(run: Run, row: LinePathRow, cut: number): void {
    let first = 0;
    row.hops.forEach(({ path: edges }, h) => {
      const hop = run.hops[h] as HopRun;
      const laid = run.laid[h] as Laid;
      const at = cut - first;
      first += edges.length;
      if (at >= edges.length) return;
      if (at < 0) hop.drawn = 0;
      else if (laid.path) {
        const path = laid.path;
        const point = path.seg.indexOf((edges[at] ?? 0) >> 1);
        const reach = point > 0 ? (path.time[point - 1] ?? 0) : 0;
        hop.drawn = Math.min(hop.drawn, path.duration > 0 ? (reach / path.duration) * hop.drive : 0);
        hop.ended = true;
      } else {
        // Never laid out, so only the part before the road will be. A turn round at its start is one piece more.
        hop.pieces = hop.pieces.slice(0, at === 0 ? 0 : at + hop.pieces.length - edges.length);
        if (at === 0) hop.leave = null;
        hop.enter = null;
        hop.drive = hop.pieces.length > 0 ? driveSeconds(hop.pieces) + yardSeconds(hop.leave) : 0;
        hop.drawn = hop.pieces.length > 0 ? Math.min(hop.drawn, hop.drive) : 0;
        laid.segs = hop.pieces.map((p) => p.seg).join();
      }
    });
  }

  /** What hop `hop`'s path has to have been laid out for. A road built or taken away anywhere can move a junction it turns at. */
  const wanted = (hop: HopRun): string => {
    const [first, last] = [hop.pieces[0], hop.pieces[hop.pieces.length - 1]];
    const end = (way: OffRoad | null): string => way?.way.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`).join(" ") ?? "";
    return `${roads}|${first?.from.toFixed(2)}|${last?.to.toFixed(2)}|${hop.speeds}|${end(hop.leave)}|${end(hop.enter)}`;
  };

  function layOut(net: RoadNet, terrain: Terrain, hop: HopRun): CarPath {
    const deck = bridgeDeckLevel(terrain.waterLevel);
    return carPath(net, hop.pieces, (f) => roadHeightAlong(net, terrain, f, deck, undefined, (node) => junctionOf(net, node)), 0, { junction: (node) => junctionOf(net, node), accel: BUSES.accel, brake: BUSES.brake, offsetOf: busOffset, leave: hop.leave, enter: hop.enter });
  }

  const [front, back]: [CarPlace, CarPlace] = [
    { x: 0, y: 0, z: 0, heading: 0, seg: -1 },
    { x: 0, y: 0, z: 0, heading: 0, seg: -1 },
  ];

  /** Bus `index` of `run` where it is `seconds` into hop `h`, on that hop's path. */
  function place(run: Run, index: number, h: number, seconds: number, path: CarPath): Bus {
    const hop = run.hops[h] as HopRun;
    const standing = seconds >= hop.drive;
    // The path takes a little more or less than the round reckons, by its turns: it is driven in the round's time.
    const pace = hop.drive > 0 ? path.duration / hop.drive : 1;
    const on = standing ? path.duration : seconds * pace;
    const metres = standing ? path.length : distanceAt(path, on);
    // Its ends each keep to the path, no further from its middle than the path runs, so it is at a hop's end where the next starts it.
    const reach = Math.min(BUSES.axle, metres, path.length - metres);
    placeAt(path, reach > 0 ? secondsAt(path, metres - reach) : on, back);
    placeAt(path, reach > 0 ? secondsAt(path, metres + reach) : on, front);
    const dx = front.x - back.x;
    const dz = front.z - back.z;
    const flat = Math.hypot(dx, dz);
    const [x, y, z, heading, seg] = [(front.x + back.x) / 2, (front.y + back.y) / 2, (front.z + back.z) / 2, flat > 0.05 ? Math.atan2(dz, dx) : front.heading, front.seg];
    // Its climb is the road's under the whole of it, so one standing at a hop's end is not laid flat on a slope.
    const [from, to] = [Math.max(0, metres - BUSES.axle), Math.min(path.length, metres + BUSES.axle)];
    placeAt(path, secondsAt(path, from), back);
    placeAt(path, secondsAt(path, to), front);
    const pitch = to > from ? Math.atan2(front.y - back.y, to - from) : 0;
    const v = standing ? 0 : speedAt(path, on) * pace * spacing.rate(busId(run.line, index));
    return {
      id: busId(run.line, index),
      line: run.line,
      index,
      x,
      y,
      z,
      heading,
      pitch,
      seg,
      colour: run.colour,
      hop: h,
      to: hop.to,
      standing,
      speed: Number.isFinite(v) ? v : 0,
    };
  }

  /** Metres from (x, z) to hop `h`'s box, squared. */
  function fromBox(run: Run, h: number, x: number, z: number): number {
    const b = run.boxes;
    const dx = Math.max((b[h * 4] ?? 0) - x, 0, x - (b[h * 4 + 2] ?? 0));
    const dz = Math.max((b[h * 4 + 1] ?? 0) - z, 0, z - (b[h * 4 + 3] ?? 0));
    return dx * dx + dz * dz;
  }

  /** Where bus `k` of `run` is on its round now. */
  const on = (run: Run, k: number): { hop: number; seconds: number } => busAt(run.hops, run.round, clock + run.offset + (run.slip[k] ?? 0), k, run.buses);

  /** Seconds on hop `hop`'s path a bus gets through in a real one: the path takes a little more or less than the round reckons. */
  const paceOn = (hop: HopRun, path: CarPath): number => (hop.drive > 0 ? path.duration / hop.drive : 1);

  /** Metres along `path` of a bus `seconds` into `hop`. */
  const metresOn = (hop: HopRun, seconds: number, path: CarPath): number => (seconds >= hop.drive ? path.length : distanceAt(path, seconds * paceOn(hop, path)));

  /**
   * Drives every bus on by `moved` seconds, which the clock has already gone on by, as far as the others let it. Only
   * those within `r2` of the point looked at, metres squared, with their paths laid out, look out for each other.
   */
  function drive(moved: number, view: BusesView, r2: number): void {
    interface Move {
      run: Run;
      k: number;
      hop: number;
      seconds: number;
      /** Seconds it may go on. */
      go: number;
    }
    const moves: Move[] = [];
    const near: { move: Move; hop: HopRun; bus: SpacedBus }[] = [];
    for (const run of runs.values()) {
      // Each bus's place is reckoned from its line's mean, so one held up is waited for and does not race to catch up alone.
      const mean = run.slip.reduce((sum, v) => sum + v, 0) / run.buses;
      run.offset += mean - moved;
      for (let k = 0; k < run.buses; k++) {
        const slip = (run.slip[k] ?? 0) - mean;
        run.slip[k] = slip;
        const { hop, seconds } = on(run, k);
        const move = { run, k, hop, seconds, go: seconds >= (run.hops[hop]?.drive ?? 0) ? moved : moved - Math.sign(slip) * Math.min(Math.abs(slip), moved * BUSES.catchUp) };
        moves.push(move);
        const path = run.laid[hop]?.path;
        const id = busId(run.line, k);
        const h = run.hops[hop] as HopRun;
        if (r2 === 0 || !path || !spacing.has(id) || seconds >= h.drawn || (id !== kept && fromBox(run, hop, view.x, view.z) > r2)) continue;
        const standing = seconds >= h.drive;
        const pace = paceOn(h, path);
        const free = standing ? 0 : speedAt(path, seconds * pace) * pace;
        near.push({ move, hop: h, bus: { id, path, metres: metresOn(h, seconds, path), free: Number.isFinite(free) ? free : 0, standing } });
      }
      run.offset += moved;
    }
    const knotted = spacing.step(near.map((n) => n.bus), moved, kept);
    for (const { move, hop, bus } of near) {
      if (bus.standing) continue;
      // Out of a stop, through a junction and round a turn it drives as the road allows, however slow its line's round is.
      const brisk = bus.metres < busLength + BUSES.minGap || spacing.crossing(bus.id) ? Math.max(1, 1 / paceOn(hop, bus.path)) : 1;
      const go = Math.max(0, move.go) * spacing.rate(bus.id) * brisk;
      // Never past what it holds, however long the frame.
      const end = spacing.end(bus.id);
      move.go = end >= bus.path.length ? go : Math.min(go, Math.max(0, secondsAt(bus.path, end) / paceOn(hop, bus.path) - move.seconds));
    }
    for (const id of knotted) {
      spacing.remove(id);
      off.set(id, clock + BUSES.offFor);
    }
    for (const move of moves) {
      const { run, k } = move;
      const hop = run.hops[move.hop] as HopRun;
      if (move.seconds + move.go >= hop.total && hop.drawn >= hop.total) {
        // About to leave its stop: not yet, if the one before it has only just gone.
        const stop = run.stops[move.hop] ?? "";
        const since = clock - (left.get(stop) ?? -Infinity);
        const stayed = (run.stayed[k] ?? 0) + moved;
        if (since < (every.get(stop) ?? 0) * BUSES.evenShare && stayed <= BUSES.mostStay) {
          run.stayed[k] = stayed;
          move.go = Math.max(0, hop.total - move.seconds - 1e-6);
        } else {
          run.stayed[k] = 0;
          left.set(stop, clock);
        }
      }
      run.slip[k] = (run.slip[k] ?? 0) + move.go - moved;
    }
  }

  /** Keeps the buses on hop path `laid`, just laid out again in place of `old`, as far along it as they were, so none jumps onto another. */
  function stayOn(found: readonly { run: Run; index: number; hop: number; seconds: number }[], laid: Laid, old: CarPath): void {
    const path = laid.path as CarPath;
    for (const f of found) {
      if (f.run.laid[f.hop] !== laid) continue;
      const hop = f.run.hops[f.hop] as HopRun;
      if (f.seconds >= hop.drive || !(old.length > 0)) continue;
      const along = distanceAt(old, f.seconds * paceOn(hop, old)) / old.length;
      const seconds = secondsAt(path, along * path.length) / paceOn(hop, path);
      f.run.slip[f.index] = (f.run.slip[f.index] ?? 0) + seconds - f.seconds;
      f.seconds = seconds;
    }
  }

  /**
   * Brings on a bus that was not drawn, where its timetable has it or, when it comes near for the first time, set back
   * along its round until there is room. False where there is none, as on a road with more buses than fit: it is not
   * drawn, and comes on once its place is clear.
   */
  function bringOn(run: Run, k: number): boolean {
    const id = busId(run.line, k);
    const from = off.get(id);
    if (from !== undefined && clock < from) return false;
    const was = run.slip[k] ?? 0;
    for (let n = 0; n < (from === undefined ? SET_BACK.tries : 1); n++) {
      run.slip[k] = was - n * SET_BACK.seconds;
      const { hop, seconds } = on(run, k);
      const path = run.laid[hop]?.path;
      const h = run.hops[hop] as HopRun;
      if (!path || seconds >= h.drawn) break;
      if (spacing.add(id, path, metresOn(h, seconds, path))) {
        off.delete(id);
        return true;
      }
    }
    run.slip[k] = was;
    off.set(id, clock);
    return false;
  }

  return {
    update(view) {
      const state = host.state();
      const terrain = host.terrain();
      if (!state || !terrain) return;
      const moved = view.running ? Math.min(view.clock, CARS.mostSecondsPerFrame) : 0;
      clock += moved;
      const speedsNow = [state.traffic.periodFrom[period], period];
      const allSpeeds = speedsNow.some((v, i) => v !== seenSpeeds[i]);
      const now = [state.linePaths, state.lines, state.traffic.stamp, state.stops, roads];
      if (allSpeeds || now.some((v, i) => v !== seen[i])) {
        seen = now;
        seenSpeeds = speedsNow;
        refresh(state, allSpeeds);
      }
      const net = state.roads as RoadNet;
      const band = zoomBand(view.height);
      const cap = band === "city" ? 0 : BUS_COUNTS[view.preset][band];
      const radius = Math.max(BUSES.viewRadius, view.height * BUSES.radiusPerHeight);
      const r2 = radius * radius;
      const apart2 = Math.min(r2, BUSES.apartWithin ** 2);
      spacing.look(host.road ? roadAhead(host.road, size) : null);
      if (moved > 0) drive(moved, view, cap === 0 && kept === null ? 0 : apart2);
      /** Each bus that may be near: where it is on its line, and how far off, by its hop's box until its path says. */
      const found: { run: Run; index: number; hop: number; seconds: number; d: number; held: boolean }[] = [];
      for (const run of runs.values()) {
        for (let k = 0; k < run.buses; k++) {
          const held = busId(run.line, k) === kept;
          if (!held && cap === 0) continue;
          const at = on(run, k);
          if (at.seconds >= (run.hops[at.hop]?.drawn ?? 0)) continue;
          const d = held ? -1 : fromBox(run, at.hop, view.x, view.z);
          if (d <= r2) found.push({ run, index: k, hop: at.hop, seconds: at.seconds, d, held });
        }
      }
      // Paths are laid out nearest first: those with none before those laid out for roads or speeds that changed.
      const toLay = new Map<Laid, { hop: HopRun; made: string; d: number }>();
      for (const f of found) {
        const hop = f.run.hops[f.hop] as HopRun;
        const laid = f.run.laid[f.hop] as Laid;
        if (toLay.has(laid)) continue;
        const made = wanted(hop);
        if (laid.made !== made && !hop.ended) toLay.set(laid, { hop, made, d: f.d + (laid.path ? 4 * r2 : 0) });
      }
      // And the way on from a stop while a bus stands at it, so it is there when the bus sets out.
      for (const f of found) {
        if (f.seconds < (f.run.hops[f.hop]?.drive ?? 0)) continue;
        const next = (f.hop + 1) % f.run.hops.length;
        const hop = f.run.hops[next] as HopRun;
        const laid = f.run.laid[next] as Laid;
        if (!laid.path && !toLay.has(laid) && hop.drawn > 0 && !hop.ended) toLay.set(laid, { hop, made: wanted(hop), d: f.d + 4 * r2 });
      }
      const started = performance.now();
      for (const [k, [laid, want]] of [...toLay].sort((p, q) => p[1].d - q[1].d).entries()) {
        if (k > 0 && performance.now() - started >= BUSES.layoutBudgetMs) break;
        const old = laid.path;
        laid.path = layOut(net, terrain, want.hop);
        laid.made = want.made;
        if (old) stayOn(found, laid, old);
      }
      waiting = 0;
      let drawn = found.filter((f) => {
        const path = f.run.laid[f.hop]?.path;
        if (!path) {
          waiting++;
          return false;
        }
        if (f.held) return true;
        const hop = f.run.hops[f.hop] as HopRun;
        placeAt(path, hop.drive > 0 ? Math.min(1, f.seconds / hop.drive) * path.duration : path.duration, front);
        f.d = (front.x - view.x) ** 2 + (front.z - view.z) ** 2;
        return f.d <= r2;
      });
      // Those not near before come on where there is room.
      drawn = drawn.filter((f) => {
        if (spacing.has(busId(f.run.line, f.index)) || (!f.held && fromBox(f.run, f.hop, view.x, view.z) > apart2)) return true;
        if (!bringOn(f.run, f.index)) return false;
        const at = on(f.run, f.index);
        f.hop = at.hop;
        f.seconds = at.seconds;
        return true;
      });
      if (drawn.length > cap) drawn.sort((p, q) => p.d - q.d || p.run.line - q.run.line || p.index - q.index);
      // The kept bus is first, and drawn past the cap.
      const taken = drawn.filter((f, i) => i < cap || f.held);
      list = taken.map((f) => place(f.run, f.index, f.hop, f.seconds, f.run.laid[f.hop]?.path as CarPath));
      shown = new Set(list.map((b) => b.id));
      ways = band !== "street" ? [] : taken.map((f) => {
        const path = f.run.laid[f.hop]?.path as CarPath;
        const { drive } = f.run.hops[f.hop] as HopRun;
        const pace = drive > 0 ? path.duration / drive : 1;
        return { path, seconds: Math.min(path.duration, f.seconds * pace), pace, rate: spacing.rate(busId(f.run.line, f.index)), end: spacing.end(busId(f.run.line, f.index)), half: busLength / 2 };
      });
      near = band === "city" ? [] : [
        ...list.map((b) => ({ x: b.x, y: b.y, z: b.z, heading: b.heading, half: busLength / 2, width: busWidth, speed: b.speed })),
        ...spacing.sweeps((id) => shown.has(id)).map((at) => ({ ...at, half: busLength / 2, width: busWidth, speed: 0 })),
      ];
    },
    buses: () => list,
    bus: (id) => list.find((b) => b.id === id) ?? null,
    keep(id) {
      kept = id;
    },
    obstacles: () => near,
    junctions: () => spacing.junctions((id) => shown.has(id)),
    ways: () => ways,
    setPeriod(next) {
      period = next;
    },
    roadsChanged() {
      roads++;
      junctions.clear();
    },
    reset() {
      roads++;
      junctions.clear();
      runs = new Map();
      every = new Map();
      left.clear();
      spacing.clear();
      off.clear();
      shown.clear();
      bayOf.clear();
      list = [];
      near = [];
      ways = [];
      kept = null;
      seen = [];
      seenSpeeds = [];
    },
    report: () => ({ waiting, lines: runs.size }),
  };
}
