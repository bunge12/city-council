// The cars on screen (M5-19, PRD "What the player sees" under M5): below
// `CARS.highest` the client draws cars on the roads in view, each standing for
// a real pop and driving the route the last assignment gave its trip.
//
// The client holds no pop rows and keeps no route for any pair of zones, so
// it asks. When the view settles, and again when an assignment of the
// period shown lands, it asks the sim worker which pairs of zones cross the
// busiest segments in view (`segmentTrips`), picks pairs in proportion to
// their cars, and asks for the pops on all of them in one question
// (`tripPopsMany`, #541). Each car then
// routes on the mirror with `AssignedRoutes`, the pass's own route for its
// pair, with the streets from its home's lot to where that route starts and
// from where it ends to its workplace or shop found by the sim's own
// pathfinder (`findRouteBetween`), as the pass's zone joins stand for. A
// route is worked out once, when a car is spawned, never per frame.
//
// Cars run on the motion clock (render/motion-clock.ts, M5.5-01), real
// seconds from the page's frames, never the game's (render/config.ts
// `CARS`), so 4x does not speed them up, but pausing the game stops them
// where they are. A test can stand the clock still: then the cars stand
// still too, a filling view keeps filling anywhere in it however slow the
// page is, and once the tries an answer gives are spent no car comes or
// goes, so the view draws the same picture twice. A new assignment changes
// only the cars spawned after it. Nothing here writes
// state or sends a command (CLAUDE.md rules 2 and 8).
//
// A car turns through a junction on a curve, keeps a lane of each road and
// slows behind the car ahead in its lane (#547). At a junction with signals
// or yield signs the cars take turns: a light cycle gives each road its
// green in turn, and at yield signs the car that came first goes first. That
// is how it is drawn along its route, not traffic: the route and the sim's
// volumes and times stay as the assignment gave them, and nothing is fed
// back.
//
// A road over capacity is drawn as a queue (M5.7-04, #946). Each way along a
// road in view at or past its capacity gets the cars `drawnOnWay` gives it,
// rising toward a full queue as the load rises, filled first from the
// preset's cap and placed on the way itself. Every one stands for a real
// pop: a trip the sim gave for any asked segment whose route drives the way.
// Where those run out the queue stays short. Every drawn car keeps
// `CARS.queue.leastSpeed`, so a queue stops and goes rather than crawls.
//
// Trucks (M5.7-15, PRD "Trucks"). A truck stands for a freight trip as a
// car stands for a pop's: `tripPopsMany` gives each pair with freight its
// trucks, the building each leaves and reaches and its load, and the truck
// drives the route the pass gave the pair, from its lot to its lot, or from
// or to the outside connection's node at the stub's end, where it comes on
// and is taken off the map. Pairs are picked by the vehicles on them, pops'
// cars and trucks together, and a car spawned for a segment is a truck by
// the freight's share of the vehicles on the pairs found there. Trucks take
// places in the preset's cap like cars, pull away and brake more gently
// (`TRUCKS`) and keep gaps by their whole length.

import {
  AssignedRoutes,
  BACKWARD,
  FORWARD,
  PERIODS,
  TRAFFIC_BALANCE,
  TRIP_HOME,
  TRIP_POPS_LIMIT,
  TRIP_POPS_PAIRS_LIMIT,
  bridgeDeckLevel,
  directionLanes,
  findRouteBetween,
  junctionTypeOf,
  mainRoadAt,
  roadTypeOf,
  routingGraphOf,
  trafficCapacity,
  trafficTime,
  trafficSpill,
  trafficVehicles,
  trafficVolume,
  type AssignedRoute,
  type BuildingInfo,
  type PointRoute,
  type RoadNetwork,
  type SegmentTrips,
  type Terrain,
  type TripPopsMany,
  type TripQueryRefusal,
  NO_PLACE,
} from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { CARS, CAR_COUNTS, LONGEST_CAR_HALF, TRACTOR_TRAILER, TRAILER_MESH, TRUCKS, TRAFFIC_SCALE, TRUCK_MODEL, VEHICLE_MODELS, type Preset } from "../render/config";
import { carPath, distanceAt, pieceSpeed, placeAt, secondsAt, speedAt, type CarPath, type CarPlace, type PathPiece } from "../render/car-path";
import type { CarDraw } from "../render/car-meshes";
import { junctionAt, liveRoadSegment, roadHeightAlong, segPath, type Junction, type RoadNet } from "../render/road-geometry";
import { NORTH_AMERICAN } from "../theme/north-american";
import { waysCross, type HeldJunction } from "./bus-spacing";
import { stopForPeople, type FootCrossing } from "./give-way";
import { drawnVehicles, generator, pickPairs, pickWeighted } from "./pick";
import { brakeOf, halfLength, isTruck } from "./vehicle";

export { halfLength, isTruck };

/** The sim's state as its read-only questions take it. The cars only read the mirror's copy. */
type SimState = Parameters<typeof trafficVolume>[0];

/** What the cars read from the page: the mirror's copy, the map, and the two questions the sim worker answers. */
export interface CarsHost {
  state(): ReadonlyDeep<SimState> | null;
  /** The map on screen, or null before there is one. */
  terrain(): Terrain | null;
  building(id: number): BuildingInfo | null;
  segmentTrips(segment: number, period: number): Promise<{ tick: number; result: SegmentTrips | TripQueryRefusal }>;
  tripPopsMany(pairs: readonly (readonly [number, number])[], period: number, count: number): Promise<{ tick: number; result: TripPopsMany | TripQueryRefusal }>;
  /** The roads being crossed on foot, which the cars wait at (#1119). None if left out. */
  crossings?(): readonly FootCrossing[];
}

/** The camera as the cars see it each frame. */
export interface CarsView {
  /** Camera height over the ground below it, metres: no cars at `CARS.highest` and above. */
  height: number;
  /** The ground point the camera looks at. */
  x: number;
  z: number;
  /** Anything that changes when the camera moves: the view settles once it holds still. */
  pose: string;
  preset: Preset;
  /** Whether the game runs: while it is paused the cars stand where they are. */
  running: boolean;
  /** Seconds the motion clock moved this frame, which the cars drive by. The frame's own seconds if left out. */
  clock?: number;
  /** Whether the motion clock stands still. Then cars come into view only from the tries each answer gives (`CARS.frozenTriesPerCar`). */
  frozen?: boolean;
  /** The buses in view, which the cars keep behind (M6-14). */
  obstacles?: readonly RoadObstacle[];
  /** The junctions the buses hold (#1136). */
  busJunctions?: readonly HeldJunction[];
}

/** A pop's trip a car may stand for, as `tripPopsMany` gave it, or a truck's (M5.7-15). */
export interface CarTrip {
  /** The pop, or -1 for a truck, which stands for no pop. */
  pop: number;
  trip: number;
  size: number;
  home: number;
  place: number;
  origin: number;
  destination: number;
  period: number;
  /** The kept pass whose route it drives (#1001): 0 the last, as `segmentTrips` gave it for the segment it was found on. */
  pass: number;
  /** A truck's freight: the building it leaves and the one it reaches, `NO_PLACE` at a connection, its load, and a key no other truck given has. */
  truck?: TruckTrip;
}

/** What a truck carries and between which buildings, as `tripPopsMany` gave it (M5.7-15). */
export interface TruckTrip {
  from: number;
  to: number;
  /** Its pair's trucks over the trucks given for it: a pair with more freight puts more trucks on screen. */
  weight: number;
  /** The sim's `LOAD_MATERIALS` or `LOAD_GOODS`. */
  load: number;
  /** Below 0, so it never meets a pop's id where the cars count what they stand for. */
  key: number;
}

/** What a car or a truck counts as on screen: its pop, or its truck's key. */
export function standsFor(t: Pick<CarTrip, "pop" | "truck">): number {
  return t.truck ? t.truck.key : t.pop;
}

/** A car on screen. */
export interface Car extends CarTrip {
  id: number;
  path: CarPath;
  /** The stretches of road its path drives, in order, with any stretch driven there and straight back cut out (#943). */
  stretches: readonly Stretch[];
  /** Metres of road that cut took out of the streets from its lot to its pair's route and on to the other lot. */
  cut: number;
  /** Real seconds since it set out along `path`. */
  seconds: number;
  model: number;
  /** Its paint: an index into the theme's car paints (theme/theme.ts, `carPaints`). */
  paint: number;
  at: CarPlace;
  /** Share of its path's pace the car drives at, 1 with the road clear ahead and less behind a slower car. */
  rate: number;
  /** The car it is keeping its gap behind, or -1. */
  leader: number;
  /** Real seconds it has been held near still behind another car. */
  waited: number;
  /** The index in its path's crossings of the next junction it crosses. */
  crossing: number;
  /** The junction clock when it came up to that junction, near enough to join its turn (holdAtJunctions), or -1. */
  queued: number;
  /** Whether it may go through that junction: once let through, it is not stopped again. */
  cleared: boolean;
  /** Real seconds it has been held at that junction. */
  held: number;
  /** The junction node it is told to stop at this frame, or -1. */
  stoppedAt: number;
  /** Real seconds it has stood for people crossing the road ahead of it (#1119). */
  gaveWay: number;
  /** Metres along its path of the crossing it stood at for them. */
  gaveAt: number;
  /** The queue it came into (`queueKey`), or none for a car that came in along its route (#946). */
  queue?: number;
}

/** A key for truck `j` given on `origin` to `destination`, below 0 and no other truck's (M5.7-15). `j` is under `TRIP_POPS_LIMIT`, 100, and a pair's zones under 65,536. */
export function truckKey(origin: number, destination: number, j: number): number {
  return -1 - ((origin * 65536 + destination) * 128 + j);
}

/** A queue's key: its segment and way. */
export function queueKey(seg: number, dir: number): number {
  return seg * 2 + dir;
}

/** A car's fields for the junctions as it sets out. */
export function freshJunctionFields(): Pick<Car, "crossing" | "queued" | "cleared" | "held" | "stoppedAt" | "gaveWay" | "gaveAt"> {
  return { crossing: 0, queued: -1, cleared: false, held: 0, stoppedAt: -1, gaveWay: 0, gaveAt: -1 };
}

/**
 * How the cars take turns at a junction. A phase is a road and the road
 * straight across from it, which go together as they do in a real
 * junction. Signals give each phase its green in turn; the cycle starts at
 * `offset` seconds so neighbouring junctions are not in step. Yield signs
 * let the car that came first go first, and a car from the road across
 * from it goes with it. Where a junction has a main road (M6-25), its two
 * roads are the first phase, and a car on them waits for nobody but a car
 * still in the box; the others go once no car is coming along it.
 */
export interface JunctionControl {
  kind: "signals" | "priority" | "mainRoad";
  /** The phase of each road at the junction: 0 for the main road where it has one. */
  phase: Map<number, number>;
  phases: number;
  offset: number;
}

/** The light a road into a signal junction shows at `clock` real seconds. */
export function lightAt(control: JunctionControl, seg: number, clock: number): "green" | "amber" | "red" {
  const per = CARS.signalGreen + CARS.signalAmber + CARS.signalAllRed;
  const cycle = per * control.phases;
  const u = (((clock + control.offset) % cycle) + cycle) % cycle;
  const slot = Math.floor(u / per);
  const phase = control.phase.get(seg);
  // A road the junction was not worked out with (the roads changed under a car's path) is not held.
  if (phase === undefined) return "green";
  if (slot !== phase) return "red";
  const within = u - slot * per;
  return within < CARS.signalGreen ? "green" : within < CARS.signalGreen + CARS.signalAmber ? "amber" : "red";
}

/**
 * How the cars take turns at `node`, from the type the sim gives it: lights
 * at signals, first come first served at yield signs, the main road first where there is one, and nothing at a
 * merge or where the roads do not make a junction. `segs` are the roads at
 * the node.
 */
export function junctionControl(net: RoadNet, node: number, segs: readonly number[]): JunctionControl | null {
  const type = junctionTypeOf(net as unknown as RoadNetwork, node);
  if (type !== "signals" && type !== "priority" && type !== "mainRoad") return null;
  const main: readonly number[] = mainRoadAt(net as unknown as RoadNetwork, node) ?? [];
  // Each road's way out of the node.
  const away = segs.map((seg) => {
    const f = segPath(net, seg);
    const atA = net.segA[seg] === node;
    const fr = f.frame(atA ? 0 : f.length);
    return atA ? { x: fr.dx, z: fr.dz } : { x: -fr.dx, z: -fr.dz };
  });
  // Roads nearly straight across from each other pair up, the most nearly opposite pair first, each road in one pair at most.
  const pairs: { i: number; j: number; cos: number }[] = [];
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = away[i] ?? { x: 1, z: 0 };
      const b = away[j] ?? { x: 1, z: 0 };
      const cos = a.x * b.x + a.z * b.z;
      if (cos < -CARS.signalOppositeCos) pairs.push({ i, j, cos });
    }
  }
  pairs.sort((p, q) => p.cos - q.cos || (segs[p.i] ?? 0) - (segs[q.i] ?? 0) || (segs[p.j] ?? 0) - (segs[q.j] ?? 0));
  const partner = new Int32Array(segs.length).fill(-1);
  for (const { i, j } of pairs) {
    if (main.includes(segs[i] ?? -1) || main.includes(segs[j] ?? -1)) continue;
    if (partner[i] !== -1 || partner[j] !== -1) continue;
    partner[i] = j;
    partner[j] = i;
  }
  // Phases numbered in the order of each one's lowest road, so a junction's phases do not depend on the order `segs` came in.
  const phase = new Map<number, number>();
  const order = segs.map((_, i) => i).sort((a, b) => (segs[a] ?? 0) - (segs[b] ?? 0));
  for (const seg of main) phase.set(seg, 0);
  let phases = main.length > 0 ? 1 : 0;
  for (const i of order) {
    const seg = segs[i] ?? 0;
    if (phase.has(seg)) continue;
    phase.set(seg, phases);
    const j = partner[i] ?? -1;
    if (j >= 0) phase.set(segs[j] ?? 0, phases);
    phases++;
  }
  phases = Math.max(1, phases);
  // Golden-ratio steps put each junction's cycle at its own point.
  const cycle = phases * (CARS.signalGreen + CARS.signalAmber + CARS.signalAllRed);
  const offset = ((node * 0.6180339887) % 1) * cycle;
  return { kind: type, phase, phases, offset };
}

/**
 * Which cars wait at the junction ahead of them this frame, as the metres
 * along each car's path it must stop short of (Infinity where it may go).
 * `clock` is the junctions' real seconds, which stand still while the game is
 * paused. A car comes up to a junction `CARS.junctionApproach` before its
 * stop line, or further out where it needs more room to stop, and from then
 * on:
 *
 * - at signals it goes on green, or on amber or red if it is too near to stop,
 *   but not while a car let through from another phase is still in the box;
 * - at yield signs it goes once no car from a road of another phase is in the
 *   box or let through, and none came up before it. A car from the road
 *   across from it is of its phase and goes with it;
 * - at a main road a car on it goes, slowing only for a car from another road
 *   already crossing or held `CARS.junctionMostWait`. A car from another road
 *   goes as at yield signs once no car is coming along the main road, from
 *   `CARS.mainRoadApproach` out, and looks again until it is too near to stop.
 *
 * A car short of the line behind a car that stands, queued on its own road
 * or with no room past the junction, waits at the line and is not let
 * through, so it holds up no other road and does not block the box.
 * A car at the front of its road held `CARS.junctionMostWait` goes
 * regardless. Cars on one road follow each other through by keeping
 * their gaps.
 *
 * `buses` are the junctions buses hold (#1136). A car whose way crosses such a
 * bus's waits at its line until the bus is off, if it can still stop: the bus
 * took the junction with no car let through across its way.
 */
export function holdAtJunctions(list: readonly Car[], seconds: number, clock: number, controlOf: (node: number) => JunctionControl | null, buses: readonly HeldJunction[] = []): Float64Array {
  const n = list.length;
  const stops = new Float64Array(n).fill(Infinity);
  const along = new Float64Array(n);
  /** Each node's cars coming up to it or in it, by index in `list`. */
  const at = new Map<number, number[]>();
  const byId = new Map<number, Car>();
  for (let k = 0; k < n; k++) {
    const c = list[k] as Car;
    byId.set(c.id, c);
    const d = distanceAt(c.path, c.seconds);
    along[k] = d;
    c.stoppedAt = -1;
    const crossings = c.path.crossings;
    let i = c.crossing;
    // A truck has left a junction once its back has (M5.7-15), so the roads across wait for its trailer; a car by its middle, as ever.
    const back = isTruck(c.model) ? d - halfLength(c.model) : d;
    while (i < crossings.length && (crossings[i]?.exit ?? 0) <= back) i++;
    if (i !== c.crossing) {
      c.crossing = i;
      c.queued = -1;
      c.cleared = false;
      c.held = 0;
    }
    const x = crossings[i];
    const control = x && controlOf(x.node);
    if (!x || !control) continue;
    // A car joins its turn where it can still stop short of the line, from where the longest frame takes it: on a
    // fast road further out than `CARS.junctionApproach`, or it would come up too near to stop and run every red.
    // Once it has joined it stays, so slowing down does not drop it from the queue.
    if (c.queued < 0) {
      const v = speedAt(c.path, c.seconds) * c.rate;
      const stopping = Number.isFinite(v) ? halfLength(c.model) + (v * v) / (2 * brakeOf(c.model)) + v * CARS.mostSecondsPerFrame : 0;
      // On a main road from further out, so a car on another road sees it coming in time.
      const approach = control.kind === "mainRoad" && control.phase.get(x.from) === 0 ? CARS.mainRoadApproach : CARS.junctionApproach;
      if (x.line - d > Math.max(approach, stopping)) continue;
      c.queued = clock;
    }
    const group = at.get(x.node);
    if (group) group.push(k);
    else at.set(x.node, [k]);
  }
  for (const [node, group] of at) {
    const control = controlOf(node);
    if (!control) continue;
    const half = (k: number) => halfLength((list[k] as Car).model);
    const inBox = (k: number) => {
      const c = list[k] as Car;
      return (along[k] ?? 0) + half(k) > (c.path.crossings[c.crossing]?.line ?? Infinity);
    };
    const from = (k: number) => {
      const c = list[k] as Car;
      return c.path.crossings[c.crossing]?.from ?? -1;
    };
    // A road the junction was not worked out with (the roads changed under a car's path) is a phase of its own.
    const phaseOf = (road: number) => control.phase.get(road) ?? -1 - road;
    // Short of the line behind a car that stands: queued behind it, or with no room past the junction.
    const blocked = (k: number) => {
      const c = list[k] as Car;
      if (inBox(k) || c.leader < 0) return false;
      const ahead = byId.get(c.leader);
      return !!ahead && ahead.rate < 0.05;
    };
    // A car let through that cannot go in holds up no other road; it takes its turn again.
    for (const k of group) {
      const c = list[k] as Car;
      if (c.cleared && blocked(k)) c.cleared = false;
    }
    // In arrival order, so a car let through this frame counts for the cars after it.
    const order = [...group].sort((a, b) => (list[a] as Car).queued - (list[b] as Car).queued || (list[a] as Car).id - (list[b] as Car).id);
    for (const k of order) {
      const c = list[k] as Car;
      if (c.cleared) continue;
      const x = c.path.crossings[c.crossing];
      if (!x) continue;
      const road = x.from;
      const toLine = x.line - (along[k] ?? 0) - half(k);
      const v = speedAt(c.path, c.seconds) * c.rate;
      const canStop = Number.isFinite(v) && (v * v) / (2 * brakeOf(c.model)) <= Math.max(0, toLine);
      const cycle = control.phases * (CARS.signalGreen + CARS.signalAmber + CARS.signalAllRed);
      const mostWait = control.kind === "signals" ? cycle + CARS.junctionMostWait : CARS.junctionMostWait;
      if (inBox(k)) {
        c.cleared = true;
        continue;
      }
      // Behind a car that stands it waits at the line, so it does not block the box; its turn comes once that car moves.
      if (blocked(k)) {
        stops[k] = x.line;
        continue;
      }
      if (canStop && buses.some((b) => b.crossing.node === node && waysCross(b.path, b.crossing, c.path, x, BUS_WAY))) {
        stops[k] = x.line;
        c.stoppedAt = node;
        continue;
      }
      const overdue = c.held >= mostWait;
      // At a main road an overdue car waits for the cars on it to let it in, and goes regardless only after as long again.
      if (overdue && (control.kind !== "mainRoad" || c.held >= 2 * mostWait)) {
        c.cleared = true;
        continue;
      }
      // A car of another phase let through, in the box or on its way to it.
      const otherPhase = order.some((m) => m !== k && (list[m] as Car).cleared && phaseOf(from(m)) !== phaseOf(road));
      if (control.kind === "signals") {
        // Let through only once it is too near to stop: a car on green further back still stops if the light turns.
        const light = lightAt(control, road, clock);
        const go = light === "green" ? !otherPhase : !canStop;
        if (go && !canStop) c.cleared = true;
        if (go) continue;
      } else if (control.kind === "mainRoad" && phaseOf(road) === 0) {
        // Let through only once it is too near to stop: until then it slows for a car already crossing, or one that has waited long enough.
        const lets = otherPhase || order.some((m) => phaseOf(from(m)) !== 0 && !blocked(m) && (list[m] as Car).held >= CARS.junctionMostWait);
        if (!canStop) c.cleared = true;
        if (!canStop || !lets) continue;
      } else {
        // A car coming along the main road, whenever it came up.
        const onMain = (m: number) => control.kind === "mainRoad" && phaseOf(from(m)) === 0;
        // Or a car of another phase at the front of its road that came up first: it waits its turn.
        const earlier = order.some((m) => {
          const o = list[m] as Car;
          return m !== k && phaseOf(from(m)) !== phaseOf(road) && !blocked(m) && (onMain(m) ? !overdue : o.queued < c.queued || (o.queued === c.queued && o.id < c.id));
        });
        if (!otherPhase && !earlier) {
          // Where it yields to a main road it keeps looking until it is too near to stop.
          if (control.kind !== "mainRoad" || !canStop) c.cleared = true;
          continue;
        }
      }
      stops[k] = x.line;
      c.stoppedAt = node;
      // Only a car at the front of its road counts its wait: one behind it waits on it, not on the junction.
      if (c.rate < 0.05) c.held += seconds;
    }
  }
  return stops;
}

/** Metres between the middles of a bus's way and a car's that they pass each other at. */
const BUS_WAY = 2.5;

/** What the cars are doing, for tests and the debug readout. */
export interface CarsReport {
  /** Whether a question is out to the sim. */
  asking: boolean;
  /** Questions answered in full since the page opened. */
  asks: number;
  /** The cars the view should carry. */
  target: number;
  /**
   * Whether the view holds every car it will get while it and the clock stand still: above the height cars are
   * drawn to; or answered since the last reset, nothing out, and the fill done (with the clock standing, its tries
   * spent or the target met). The look lab waits for it before a picture (M5.5-01).
   */
  filled: boolean;
  /** The segments asked about with their share of the cars and the trips found on them, of them trucks, and the share of the vehicles on their pairs that are trucks (M5.7-15). */
  sources: { seg: number; weight: number; trips: number; trucks: number; truckShare: number }[];
  /** The ways along roads over capacity in view drawn as queues (#946): the cars each gets, and the cars on it now. */
  queues: { seg: number; dir: number; load: number; want: number; have: number }[];
  followed: number | null;
}

/**
 * One asked segment: its share of the cars, and the trips crossing it a car may stand for, pops' and trucks'.
 * `cars` and `freight` are the vehicles on the pairs those came from, pops' cars and trucks (M5.7-15): a car
 * spawned for it is a truck by freight's share of them.
 */
interface Source {
  seg: number;
  weight: number;
  trips: CarTrip[];
  cars: number;
  freight: number;
}

/** A way along a road over capacity in view, drawn as a queue (#946). */
interface Queue extends QueueWant {
  /** The cars it gets out of the preset's cap. */
  want: number;
  /** The asked segment's trips, or null where it was not asked. */
  source: Source | null;
  /** The source's trips found to drive it this way, and those looked at. */
  drivers: CarTrip[];
  seen: Set<CarTrip>;
  /** Cars the fill found no room for on it, which it stops trying after `CARS.queue.misses`. */
  misses: number;
  /** The junctions' clock until which it is not tried again, after a try found its way's start taken. */
  restUntil: number;
}

export interface TrafficCars {
  /** Moves the cars on by `seconds` of real time and spawns or takes off cars for the view. */
  update(seconds: number, view: CarsView): void;
  cars(): readonly Car[];
  car(id: number): Car | null;
  /** The cars to draw, written into a list kept from frame to frame. */
  draws(): readonly CarDraw[];
  /** The car whose drawn place is nearest screen point (sx, sy) within a few pixels, or null. */
  pickAt(sx: number, sy: number, project: (x: number, y: number, z: number) => { x: number; y: number } | null): Car | null;
  /** Keeps car `id` on screen until it arrives, or none. */
  follow(id: number | null): void;
  followed(): number | null;
  /** Keeps car `id` alive wherever the camera goes, as the car panel's car, until it arrives; or none. Unlike `follow` it does not hold the camera. */
  keep(id: number | null): void;
  /** Set when the followed or kept car arrives; read and cleared by the caller. */
  takeArrived(): Car | null;
  /**
   * The roads changed: routes are worked out again for cars spawned from
   * now, and a car whose way on runs over a road that is gone or has a
   * new shape leaves, as it would on arriving, so no car drives where a
   * road was.
   */
  roadsChanged(): void;
  /** A new city was loaded: every car and every answer about the old one goes. */
  reset(): void;
  setPeriod(period: number): void;
  /** The light segment `seg` has at junction `node`, `ahead` real seconds from now, or null where there are no lights that change (#1119). */
  light(node: number, seg: number, ahead: number): "green" | "amber" | "red" | null;
  /** How the cars take turns at `node`, or null where they do not. */
  control(node: number): JunctionControl | null;
  /** For tests: drops every trip the view was given, as if each had stopped coming into it. */
  dropTrips(): void;
  report(): CarsReport;
}

/**
 * The segments in view put together into stretches of road between
 * junctions (#1001): two segments that meet at a node where no other road
 * does, a bend or a change of level, both of a type no traffic zone joins
 * (`through`, a highway or a ramp), carry the same trips, since none starts
 * or ends between them, so they are asked about once. Each stretch is its
 * busiest segment, which is asked, with the vehicles at once and the
 * weight of all of it. Ranked one segment at a time, a curved ramp drawn as
 * a dozen short segments never came among the busiest in view, and no car
 * was spawned for its trips. A street keeps its segments apart: a zone can
 * join it at any node, and a trip that starts there drives only part of it.
 * `degree` counts, by node, the live road segments that end there.
 * `stretchOf` gives each segment in view its stretch's asked segment.
 */
export function stretchesInView(
  net: Pick<RoadNet, "segA" | "segB">,
  segs: readonly { seg: number; weight: number; busy: number }[],
  degree: ReadonlyMap<number, number>,
  through: (seg: number) => boolean,
): { segs: { seg: number; weight: number; busy: number }[]; stretchOf: Map<number, number> } {
  const index = new Map<number, number>();
  segs.forEach((s, i) => index.set(s.seg, i));
  const parent = segs.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      const up = parent[parent[i] ?? i] ?? i;
      parent[i] = up;
      i = up;
    }
    return i;
  };
  // The segment in view seen first at each node where only two roads meet, joined to the second.
  const seen = new Map<number, number>();
  segs.forEach((s, i) => {
    if (!through(s.seg)) return;
    for (const node of [net.segA[s.seg] ?? -1, net.segB[s.seg] ?? -1]) {
      if (degree.get(node) !== 2) continue;
      const other = seen.get(node);
      if (other === undefined) seen.set(node, i);
      else parent[root(i)] = root(other);
    }
  });
  const stretches = new Map<number, { seg: number; weight: number; busy: number; top: number }>();
  segs.forEach((s, i) => {
    const r = root(i);
    const t = stretches.get(r);
    if (!t) stretches.set(r, { seg: s.seg, weight: s.weight, busy: s.busy, top: s.busy });
    else {
      t.weight += s.weight;
      t.busy += s.busy;
      if (s.busy > t.top || (s.busy === t.top && s.seg < t.seg)) {
        t.top = s.busy;
        t.seg = s.seg;
      }
    }
  });
  const stretchOf = new Map<number, number>();
  segs.forEach((s, i) => stretchOf.set(s.seg, stretches.get(root(i))?.seg ?? s.seg));
  return { segs: [...stretches.values()].map(({ seg, weight, busy }) => ({ seg, weight, busy })), stretchOf };
}

/** Metres around the point the camera looks at that count as in view, from the camera's height. */
export function viewRadiusFor(height: number): number {
  return Math.min(CARS.mostViewRadius, Math.max(CARS.viewRadius, height * CARS.radiusPerHeight));
}

/**
 * The vehicles on live road segment `seg` at any moment of `period`, both
 * ways: each way's flow times its seconds to cross, over the period's
 * seconds (#568). Vehicles, not the volume's cars' worth, so a truck counts
 * once and a road of trucks draws as many as it did before a truck counted
 * as two cars (M5.7-08).
 */
export function vehiclesAtOnce(state: SimState, seg: number, period: number): number {
  return (trafficVehicles(state, seg, period, FORWARD) * trafficTime(state, seg, period, FORWARD) + trafficVehicles(state, seg, period, BACKWARD) * trafficTime(state, seg, period, BACKWARD)) / periodSeconds(period);
}

/** Seconds of a period, for turning its volume into vehicles on a road at once. */
export function periodSeconds(period: number): number {
  const name = PERIODS[period] ?? "morningPeak";
  return TRAFFIC_BALANCE.periods.hours[name] * 3600;
}

/**
 * The share of segment A to B's straight line that lies within `radius` of
 * (x, z), 0 to 1: how much of a road in view its queue may stand on.
 */
export function shareInView(ax: number, az: number, bx: number, bz: number, x: number, z: number, radius: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const a = dx * dx + dz * dz;
  const fx = ax - x;
  const fz = az - z;
  const c = fx * fx + fz * fz - radius * radius;
  if (!(a > 0)) return c <= 0 ? 1 : 0;
  const b = 2 * (fx * dx + fz * dz);
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return 0;
  const root = Math.sqrt(disc);
  const t0 = Math.max(0, (-b - root) / (2 * a));
  const t1 = Math.min(1, (-b + root) / (2 * a));
  return Math.max(0, t1 - t0);
}

/** The share of the way from the even spread to a full queue drawn on a road at `load`, volume over capacity, by `CARS.queue.curve`. */
export function queueShare(load: number): number {
  const curve = CARS.queue.curve;
  const first = curve[0];
  if (!first || !(load > first[0])) return first?.[1] ?? 0;
  for (let i = 1; i < curve.length; i++) {
    const [x1, y1] = curve[i] as readonly [number, number];
    const [x0, y0] = curve[i - 1] as readonly [number, number];
    if (load <= x1) return y0 + ((y1 - y0) * (load - x0)) / (x1 - x0);
  }
  return curve[curve.length - 1]?.[1] ?? 0;
}

/** One way along a road as the period's traffic loads it. */
export interface WayFigures {
  /** Vehicles the period sends along it, a truck once, and the game seconds each takes to cross it. */
  volume: number;
  /** Its volume in cars' worth, a truck as `CARS_PER_TRUCK` cars (M5.7-08), which its load reads; `volume` where left out. */
  worth?: number;
  seconds: number;
  /** Vehicles it can carry in the period. */
  capacity: number;
  /** Its length, metres, and its lanes that way. */
  metres: number;
  lanes: number;
  /** Game seconds in the period. */
  periodSeconds: number;
  /** The preset's cars per vehicle on the road at once (`CAR_COUNTS[preset].share`). */
  share: number;
  /** Game seconds the jams ahead add to it (M5.7-12): none where left out. */
  spill?: number;
}

/**
 * The cars drawn on one way of a road (#946). `spread` is what the period's
 * trips spread evenly over it put on it at once, times the preset's share,
 * as the cars have always been drawn, and never more than a full queue.
 * From 100% of capacity upward `drawn` rises from it toward a full queue,
 * `CARS.queue.perHundredMetres` in each lane, by `queueShare`; under 100% it
 * is the spread. `full` is the full queue. A way the jams ahead slow by
 * `TRAFFIC_SCALE.spill.least` seconds or more is a queue too (M5.7-12): its
 * load, as a queue reads it, is at least 1 and a whole capacity more for
 * each `CARS.queue.spillSeconds` of the delay, so the queue spreads back
 * from a bottleneck onto the roads that feed it.
 */
export function drawnOnWay(w: WayFigures): { spread: number; drawn: number; full: number; load: number } {
  const full = (CARS.queue.perHundredMetres * w.metres * w.lanes) / 100;
  const atOnce = w.periodSeconds > 0 ? (w.volume * w.seconds) / w.periodSeconds : 0;
  const spread = Math.min(full, atOnce * w.share);
  const own = w.capacity > 0 ? (w.worth ?? w.volume) / w.capacity : 0;
  const spill = w.spill ?? 0;
  const load = spill >= TRAFFIC_SCALE.spill.least ? Math.max(own, 1 + spill / CARS.queue.spillSeconds) : own;
  const drawn = load >= 1 ? spread + (full - spread) * queueShare(load) : spread;
  return { spread, drawn, full, load };
}

/** A way along a road over capacity, with the cars its queue draws (`drawnOnWay`). */
export interface QueueWant {
  seg: number;
  dir: number;
  load: number;
  cars: number;
}

/**
 * The cars each queue in view gets out of `budget` (#946): the roads over
 * capacity are filled first from the preset's cap, worst load first, each to
 * its whole queue while the budget lasts, the rest to none. In the order
 * `ways` came in.
 */
export function fillQueues(ways: readonly QueueWant[], budget: number): number[] {
  const out = ways.map(() => 0);
  const order = ways.map((_, i) => i).sort((a, b) => {
    const p = ways[a] as QueueWant;
    const q = ways[b] as QueueWant;
    return q.load - p.load || p.seg - q.seg || p.dir - q.dir;
  });
  let left = Math.max(0, Math.floor(budget));
  for (const i of order) {
    const take = Math.min(left, Math.max(0, Math.round((ways[i] as QueueWant).cars)));
    out[i] = take;
    left -= take;
  }
  return out;
}

/** A car's pace along a road, `pieceSpeed`, raised to `CARS.queue.leastSpeed` (#946). A road with no time of its own stays at 0, no limit. */
export function drawnSpeed(metres: number, seconds: number): number {
  const speed = pieceSpeed(metres, seconds);
  return speed > 0 ? Math.max(CARS.queue.leastSpeed, speed) : 0;
}

/** Whether `pieces` drive segment `seg` the way `dir`, more than a meeting at a node. */
export function drivesWay(pieces: readonly Pick<PathPiece, "seg" | "from" | "to">[], seg: number, dir: number): boolean {
  return pieces.some((p) => p.seg === seg && Math.abs(p.to - p.from) > CARS.leastPiece && p.to > p.from === (dir === FORWARD));
}

/**
 * Segment `seg`'s shape as a car's path reads it: its ends, their places
 * and levels, its control point and type. Null where it is no live road.
 */
export function segShape(net: RoadNet, seg: number): string | null {
  if (!liveRoadSegment(net, seg)) return null;
  const a = net.segA[seg] ?? 0;
  const b = net.segB[seg] ?? 0;
  return [a, b, net.nodeX[a], net.nodeZ[a], net.nodeX[b], net.nodeZ[b], net.segCX[seg], net.segCZ[seg], net.segType[seg], net.segLevelA[seg], net.segLevelB[seg]].join(",");
}

/** Where a building's lot meets its road: the middle of its frontage, or null. */
export function frontageOf(b: BuildingInfo | null): { x: number; z: number } | null {
  const c = b?.corners;
  if (!c || c.length < 8) return null;
  return { x: ((c[0] ?? 0) + (c[6] ?? 0)) / 2, z: ((c[1] ?? 0) + (c[7] ?? 0)) / 2 };
}

/** The pieces of a route between points, as `findRouteBetween` gives it. */
function legPieces(net: RoadNet, route: PointRoute): Stretch[] {
  const out: Stretch[] = [];
  const n = route.segments.length;
  for (let i = 0; i < n; i++) {
    const seg = route.segments[i] ?? 0;
    const f = segPath(net, seg);
    const forward = route.forward[i] ?? true;
    let from = forward ? 0 : f.length;
    let to = forward ? f.length : 0;
    if (i === 0) from = f.distanceAt(route.start.t);
    if (i === n - 1) to = f.distanceAt(route.end.t);
    out.push({ seg, from, to });
  }
  return out;
}

/** The pieces of the route the pass gave a pair, from its first node to its last. */
function routePieces(net: RoadNet, route: Pick<AssignedRoute, "nodes" | "segments">): Stretch[] {
  const out: Stretch[] = [];
  for (let i = 0; i < route.segments.length; i++) {
    const seg = route.segments[i] ?? 0;
    const length = segPath(net, seg).length;
    const forward = net.segA[seg] === route.nodes[i];
    out.push({ seg, from: forward ? 0 : length, to: forward ? length : 0 });
  }
  return out;
}

/** A stretch of one road segment a car drives, from `from` to `to` metres from its node A, in the order driven. */
export interface Stretch {
  seg: number;
  from: number;
  to: number;
}

/**
 * The stretches a car drives for a pair's route: the streets from the lot at
 * `startAt` to the route's first node, the route, and the streets from its
 * last node to the lot at `endAt`, each lot's streets found by the sim's own
 * pathfinder. An end with no lot, or no road near it, starts or ends at the
 * route's node.
 */
export function drivenStretches(net: RoadNet, route: Pick<AssignedRoute, "nodes" | "segments">, startAt: { x: number; z: number } | null, endAt: { x: number; z: number } | null): Stretch[] {
  return cutDoubleBack(joinedStretches(net, route, startAt, endAt));
}

/** `drivenStretches` before any stretch driven both ways is cut out: the three pieces end to end. */
export function joinedStretches(net: RoadNet, route: Pick<AssignedRoute, "nodes" | "segments">, startAt: { x: number; z: number } | null, endAt: { x: number; z: number } | null): Stretch[] {
  const graph = routingGraphOf(net as unknown as RoadNetwork);
  const first = route.nodes[0] ?? 0;
  const last = route.nodes[route.nodes.length - 1] ?? 0;
  const options = { radius: CARS.attachRadius };
  const lead = startAt ? findRouteBetween(graph, startAt.x, startAt.z, net.nodeX[first] ?? 0, net.nodeZ[first] ?? 0, options) : null;
  const tail = endAt ? findRouteBetween(graph, net.nodeX[last] ?? 0, net.nodeZ[last] ?? 0, endAt.x, endAt.z, options) : null;
  return [...(lead?.ok ? legPieces(net, lead.route) : []), ...routePieces(net, route), ...(tail?.ok ? legPieces(net, tail.route) : [])];
}

/** Metres driven along `stretches`. */
export function stretchesLength(stretches: readonly Stretch[]): number {
  let metres = 0;
  for (const s of stretches) metres += Math.abs(s.to - s.from);
  return metres;
}

/** Metres two stretches may be apart where one ends and the next begins and still count as joined. */
const JOINED = 0.01;

/**
 * `stretches` with each stretch of road driven there and straight back cut
 * out (#943). The route starts at a join of the traffic zone, so a car whose
 * lot lies along it would drive to the join and back past its lot; where a
 * stretch ends on the road the next one starts back along, the two cancel
 * over the length they share and the car joins the route where the loop
 * began. Only a stretch driven both ways is cut: on such a road both ways
 * are open, so what is left is still a way the car may drive. A turn round a
 * block that a one-way asks for drives no stretch both ways and is kept.
 * Stretches no longer than `JOINED` are dropped: a lead that ends at the
 * route's node can end on another road there, by a hair or by nothing.
 */
export function cutDoubleBack(stretches: readonly Stretch[]): Stretch[] {
  const out: Stretch[] = [];
  for (const s of stretches) {
    let next: Stretch | null = Math.abs(s.to - s.from) <= JOINED ? null : { seg: s.seg, from: s.from, to: s.to };
    while (next) {
      const top = out[out.length - 1];
      const back = top && top.seg === next.seg && Math.abs(top.to - next.from) <= JOINED && top.to > top.from !== next.to > next.from;
      if (!top || !back) {
        out.push(next);
        break;
      }
      const had = Math.abs(top.to - top.from);
      const goes = Math.abs(next.to - next.from);
      if (goes < had - JOINED) {
        // Back only part of the way: the car turns short of where it came from.
        top.to = next.to;
        next = null;
      } else {
        // Back past where the stretch before began, or exactly to it: that stretch goes, and the rest goes on.
        out.pop();
        next = goes > had + JOINED ? { seg: next.seg, from: top.from, to: next.to } : null;
      }
    }
  }
  return out;
}

/**
 * Vehicle model `model`'s parts to draw with the middle of its length `metres` along `path` (M5.7-15), written
 * into `out` from index `at`: one, or a tractor and its trailer. The tractor runs at the front of the whole
 * length, and the trailer from the back of it to its coupling over the tractor's deck, square to the line
 * between them, so the pair bends through a turn. Returns the count written.
 */
export function vehicleParts(path: CarPath, metres: number, model: number, paint: number, out: CarDraw[], at: number, scratch: CarPlace): number {
  const write = (k: number, x: number, y: number, z: number, heading: number, mesh: number): void => {
    const d = out[k];
    if (d) {
      d.x = x;
      d.y = y;
      d.z = z;
      d.heading = heading;
      d.model = mesh;
      d.paint = paint;
    } else out[k] = { x, y, z, heading, model: mesh, paint };
  };
  const placeAlong = (m: number) => placeAt(path, secondsAt(path, m), scratch);
  if (model !== TRACTOR_TRAILER) {
    placeAlong(metres);
    write(at, scratch.x, scratch.y, scratch.z, scratch.heading, model);
    return 1;
  }
  const whole = 2 * halfLength(model);
  const nose = metres + whole / 2;
  placeAlong(nose - TRUCKS.tractor.length / 2);
  write(at, scratch.x, scratch.y, scratch.z, scratch.heading, model);
  // The coupling: the trailer's front, the overlap of the two lengths back from the tractor's back.
  placeAlong(metres - whole / 2 + TRUCKS.trailer.length);
  const fx = scratch.x;
  const fy = scratch.y;
  const fz = scratch.z;
  const fh = scratch.heading;
  placeAlong(metres - whole / 2);
  const dx = fx - scratch.x;
  const dz = fz - scratch.z;
  const span = Math.hypot(dx, dz);
  // Where the path ends before the trailer's back, as it sets out, the trailer keeps the tractor's heading.
  const heading = span > 1 ? Math.atan2(dz, dx) : fh;
  const half = TRUCKS.trailer.length / 2;
  write(at + 1, fx - Math.cos(heading) * half, (fy + scratch.y) / 2, fz - Math.sin(heading) * half, heading, TRAILER_MESH);
  return 2;
}

/** Something on the road the cars keep behind and that keeps behind nothing itself: a bus (M6-14). `half` is half its length, `width` its width where a car keeps clear of it at any angle (#1136), `speed` real metres a second. */
export interface RoadObstacle {
  x: number;
  y: number;
  z: number;
  heading: number;
  half: number;
  width?: number;
  speed: number;
}

/**
 * Each car's pace for this frame. Its leader is the car ahead of it in its
 * lane going its way, within `CARS.lookAhead`. Behind it, the car drives at
 * the leader's speed plus what closes the gap to `CARS.minGap` and
 * `CARS.headway` seconds over `CARS.relax` seconds, braking no harder than
 * `CARS.brake` until the gap is under `minGap`, when it stops at once.
 * Two cars more than half on top of each other (a turn into a lane already
 * taken) pass through rather than each waiting on the other, and a car held
 * `CARS.mostWait` seconds drives on, so no knot of cars stops for good.
 * Cars are found through a grid of cells `lookAhead` wide: a frame looks at
 * the cars near each car, not at every pair.
 *
 * `stops` holds, for each car, the metres along its path it must stop short
 * of, its junction's stop line (holdAtJunctions), or Infinity. It closes on
 * the line as on a stopped car, `CARS.stopShort` from it, braking no harder
 * than `CARS.brake` so a car that could stop does. A car queued behind
 * one held at a junction is waiting its turn, not knotted, and does not count
 * towards `CARS.mostWait`.
 */
export function keepGaps(list: readonly Car[], seconds: number, stops?: Float64Array, obstacles: readonly RoadObstacle[] = []): void {
  const n = list.length;
  const cell = CARS.lookAhead;
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  const free = new Float64Array(n);
  const half = new Float64Array(n);
  const cx = new Int32Array(n);
  const cz = new Int32Array(n);
  const grid = new Map<number, number[]>();
  const key = (i: number, j: number) => i * 65536 + j;
  for (let k = 0; k < n; k++) {
    const c = list[k] as Car;
    cos[k] = Math.cos(c.at.heading);
    sin[k] = Math.sin(c.at.heading);
    free[k] = speedAt(c.path, c.seconds);
    half[k] = halfLength(c.model);
    cx[k] = Math.floor(c.at.x / cell);
    cz[k] = Math.floor(c.at.z / cell);
    const bucket = grid.get(key(cx[k] ?? 0, cz[k] ?? 0));
    if (bucket) bucket.push(k);
    else grid.set(key(cx[k] ?? 0, cz[k] ?? 0), [k]);
  }
  const rate = new Float64Array(n);
  const leader = new Int32Array(n);
  const ahead = new Int32Array(n).fill(-1);
  // Held by an obstacle: the cars behind it wait for it as for a light, since it always moves on.
  const behind = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const c = list[k] as Car;
    const hx = cos[k] ?? 1;
    const hz = sin[k] ?? 0;
    const f = free[k] ?? 0;
    rate[k] = 1;
    leader[k] = -1;
    if (!(f > 0 && f < Infinity)) continue;
    const stop = stops?.[k] ?? Infinity;
    if (stop < Infinity) {
      // The stop line ahead, as a stopped car whose back is on it.
      const gap = stop - distanceAt(c.path, c.seconds) - (half[k] ?? 0);
      // No faster than it can stop from at `CARS.brake` after this frame's move, as holdAtJunctions reckons the next
      // frame, so a fast car slows in time and is not let through on red for being too near to stop.
      const room = Math.max(0, gap - CARS.stopShort - f * seconds);
      const want = gap < CARS.stopShort ? 0 : Math.min((gap - CARS.stopShort) / CARS.relax, Math.sqrt(2 * brakeOf(c.model) * room));
      rate[k] = Math.min(1, want / f);
    }
    for (const o of obstacles) {
      const dx = o.x - c.at.x;
      const dz = o.z - c.at.z;
      const along = dx * hx + dz * hz;
      if (along > CARS.lookAhead + o.half || Math.abs(o.y - c.at.y) > 3) continue;
      const cosTo = hx * Math.cos(o.heading) + hz * Math.sin(o.heading);
      const across = Math.abs(dz * hx - dx * hz);
      let long = o.half;
      if (cosTo < CARS.straightCos) {
        // Turned across the car's way, as it is while it turns round; one coming the other way passes by.
        if (o.width === undefined || cosTo < -CARS.straightCos) continue;
        const sinTo = Math.sqrt(Math.max(0, 1 - cosTo * cosTo));
        long = o.half * Math.abs(cosTo) + (o.width / 2) * sinTo;
        if (across > o.half * sinTo + (o.width / 2) * Math.abs(cosTo) + CARS.laneTolerance / 2) continue;
      } else if (across > CARS.laneTolerance) continue;
      if (along < ((half[k] ?? 0) + long) / 2) continue;
      const gap = along - (half[k] ?? 0) - long;
      const v = Math.max(0, o.speed * cosTo);
      const want = gap < CARS.minGap ? 0 : Math.max(0, v + (gap - CARS.minGap - v * CARS.headway) / CARS.relax);
      if (want / f >= (rate[k] ?? 1)) continue;
      rate[k] = want / f;
      behind[k] = 1;
    }
    if (c.waited >= CARS.mostWait) continue;
    let best = -1;
    let bestAlong = Infinity;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const m of grid.get(key((cx[k] ?? 0) + i, (cz[k] ?? 0) + j)) ?? []) {
          if (m === k) continue;
          const o = list[m] as Car;
          // Its way: two cars meeting at a crossing do not wait on each other.
          if (hx * (cos[m] ?? 0) + hz * (sin[m] ?? 0) < CARS.straightCos) continue;
          const dx = o.at.x - c.at.x;
          const dz = o.at.z - c.at.z;
          const along = dx * hx + dz * hz;
          // More than half on top of it, or behind: not a car to wait on.
          if (along < ((half[k] ?? 0) + (half[m] ?? 0)) / 2 || along > CARS.lookAhead || along >= bestAlong) continue;
          if (Math.abs(dz * hx - dx * hz) > CARS.laneTolerance || Math.abs(o.at.y - c.at.y) > 3) continue;
          best = m;
          bestAlong = along;
        }
      }
    }
    if (best < 0) continue;
    const o = list[best] as Car;
    const of = free[best] ?? 0;
    const pace = of > 0 && of < Infinity ? of * o.rate : f;
    const gap = bestAlong - (half[k] ?? 0) - (half[best] ?? 0);
    const want = gap < CARS.minGap ? 0 : Math.max(0, pace + (gap - CARS.minGap - pace * CARS.headway) / CARS.relax);
    rate[k] = Math.min(rate[k] ?? 1, want / f);
    leader[k] = o.id;
    ahead[k] = best;
  }
  // Whether each car is held at a junction, or queued behind one that is.
  const queued = new Int8Array(n).fill(-1);
  const isQueued = (k: number): boolean => {
    let m = k;
    for (let depth = 0; depth < n && m >= 0; depth++) {
      const known = queued[m] ?? -1;
      if (known >= 0) return known === 1;
      if ((stops?.[m] ?? Infinity) < Infinity || behind[m] === 1) return true;
      m = ahead[m] ?? -1;
    }
    return false;
  };
  for (let k = 0; k < n; k++) queued[k] = isQueued(k) ? 1 : 0;
  for (let k = 0; k < n; k++) {
    const c = list[k] as Car;
    const f = free[k] ?? 0;
    const t = rate[k] ?? 1;
    const finite = f > 0 && f < Infinity;
    const up = finite ? ((VEHICLE_MODELS[c.model]?.accel ?? CARS.accel) * seconds) / f : 1;
    const down = finite ? (brakeOf(c.model) * seconds) / f : 1;
    // Under the least gap it stops at once; otherwise it brakes and speeds up no harder than its model does, a truck more gently than a car.
    if (t <= 0) c.rate = 0;
    else c.rate = t < c.rate ? Math.max(t, c.rate - down) : Math.min(t, c.rate + up);
    c.leader = leader[k] ?? -1;
    // Held near still behind another car, it counts the time; past CARS.mostWait it drives on until it is moving again.
    if (c.leader >= 0 && c.rate < 0.05 && queued[k] !== 1) c.waited += seconds;
    else if (c.rate > 0.5) c.waited = 0;
  }
}

export function createTrafficCars(host: CarsHost, seed = 483): TrafficCars {
  let random = generator(seed);
  let period: number = CARS.period;
  let list: Car[] = [];
  const drawList: CarDraw[] = [];
  const partPlace: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
  let nextId = 1;
  let followedId: number | null = null;
  let keptId: number | null = null;
  let arrived: Car | null = null;
  /** Whether car `id` stays in the list wherever the camera is: the followed car and the panel's. */
  const held = (id: number): boolean => id === followedId || id === keptId;

  // The view and what was last asked about it.
  let lastPose = "";
  let still = 0;
  let askedAt: { x: number; z: number } | null = null;
  let askedFrom = -2;
  /**
   * After the roads change, the period's routing then, read on the next frame: a landing past it may send
   * traffic onto roads the view never asked about. Null when the roads have not changed since the last ask.
   */
  let roadsChanging = false;
  let roadsFrom: number | null = null;
  let askedPeriod = -1;
  let askedRadius = 0;
  /** The preset the view was last asked about at: the queues' share of the cap is its (#946). */
  let askedPreset: Preset | null = null;
  let generation = 0;
  let asking = false;
  let asks = 0;
  let target = 0;
  let sources: Source[] = [];
  let queues: Queue[] = [];
  /**
   * Real seconds left in which a new car may come in anywhere in view: the
   * fill of a view the player has not watched yet (#643). Past them, or
   * once the view carries its target, a car comes in at its lot or at the
   * edge of the view, so none appears on a stretch of road being watched.
   */
  let filling = 0;
  /** Spawn tries left while the motion clock stands still, given afresh by each answer. */
  let frozenTries = 0;
  /** Whether an answer has landed since the last reset or change of period, and whether the view is filled (CarsReport.filled). */
  let answered = false;
  let filled = false;

  // Routes, worked out on the mirror and kept until the roads or the traffic change.
  let routes: AssignedRoutes | null = null;
  let routesFrom = -2;
  const pairRoutes = new Map<string, AssignedRoute | null>();
  const tripPiecesCache = new Map<string, { pieces: PathPiece[]; cut: number } | null>();
  const junctions = new Map<number, Junction | null>();
  const controls = new Map<number, JunctionControl | null>();
  /** Real seconds the junctions' lights have run, standing still while the game is paused. */
  let clock = 0;
  /** The buses, which no car comes in on top of. */
  let obstacles: readonly RoadObstacle[] = [];
  /** By car, the shape of each road its path was worked out on (`segShape`), to tell when one changes under it. */
  const shapes = new WeakMap<Car, Map<number, string>>();

  function forgetRoutes(): void {
    routes = null;
    pairRoutes.clear();
    tripPiecesCache.clear();
    junctions.clear();
    controls.clear();
  }

  /** How the cars take turns at `node` on the mirror's roads, worked out once until the roads change. */
  function controlOf(node: number): JunctionControl | null {
    if (!controls.has(node)) {
      const state = host.state();
      const net = state?.roads as RoadNet | undefined;
      const j = net ? junctionOf(net, node) : null;
      controls.set(node, net && j ? junctionControl(net, node, j.segs) : null);
    }
    return controls.get(node) ?? null;
  }

  /** The junction at `node` on the mirror's roads, worked out once until the roads change. */
  function junctionOf(net: RoadNet, node: number): Junction | null {
    if (node < 0) return null;
    if (!junctions.has(node)) junctions.set(node, junctionAt(net, node, (n) => junctionOf(net, n)));
    return junctions.get(node) ?? null;
  }

  /**
   * Forgets the routes when a job routing the period shown has landed since
   * they were worked out. A job lands every game day and routes the periods
   * its output names (#569), and building the route table is tens of
   * milliseconds on a big city, so a landing that left the period shown
   * alone keeps them.
   */
  function freshRoutes(state: ReadonlyDeep<SimState>): void {
    const from = state.traffic.periodFrom[period] ?? -1;
    if (from !== routesFrom) forgetRoutes();
    routesFrom = from;
  }

  function pairRoute(state: ReadonlyDeep<SimState>, origin: number, destination: number, pass: number): AssignedRoute | null {
    if (routes === null) routes = new AssignedRoutes(state as unknown as ConstructorParameters<typeof AssignedRoutes>[0]);
    const key = `${origin}:${destination}:${period}:${pass}`;
    if (!pairRoutes.has(key)) {
      let route: AssignedRoute | null = null;
      try {
        route = routes.route(origin, destination, period, pass);
      } catch {
        // A pair from an answer about a city since replaced: no route.
      }
      pairRoutes.set(key, route);
    }
    return pairRoutes.get(key) ?? null;
  }

  /** The pieces a car standing for `trip` drives, with their speeds and the metres cut out of them (#943), or null where there is no route. */
  function tripPieces(state: ReadonlyDeep<SimState>, trip: CarTrip): { pieces: PathPiece[]; cut: number } | null {
    freshRoutes(state);
    const key = trip.truck ? `t${trip.truck.from}:${trip.truck.to}:${trip.origin}:${trip.destination}:${trip.period}:${trip.pass}` : `${trip.pop}:${trip.trip}:${trip.origin}:${trip.destination}:${trip.period}:${trip.pass}`;
    if (tripPiecesCache.has(key)) return tripPiecesCache.get(key) ?? null;
    const net = state.roads as RoadNet;
    const route = pairRoute(state, trip.origin, trip.destination, trip.pass);
    let found: { pieces: PathPiece[]; cut: number } | null = null;
    if (route && route.segments.length > 0) {
      // A commute home starts at the workplace; every other trip at home. A truck goes from lot to lot, and starts
      // or ends at an outside connection's node, the stub's end, where it has no lot (M5.7-15).
      const lot = (id: number) => (id === NO_PLACE ? null : frontageOf(host.building(id)));
      const startAt = trip.truck ? lot(trip.truck.from) : frontageOf(host.building(trip.trip === TRIP_HOME ? trip.place : trip.home));
      const endAt = trip.truck ? lot(trip.truck.to) : frontageOf(host.building(trip.trip === TRIP_HOME ? trip.home : trip.place));
      const joined = joinedStretches(net, route, startAt, endAt);
      const driven = cutDoubleBack(joined);
      const pieces = driven.map((p) => {
        const length = net.segLength[p.seg] ?? 0;
        // The time the way the car drives the piece: from A to B when its distance grows (#568).
        const dir = p.to >= p.from ? FORWARD : BACKWARD;
        // With the delay the jams ahead add (M5.7-12): a car on a road a queue backs onto drives as slowly as the sim prices it.
        const s = state as unknown as SimState;
        return { ...p, speed: drawnSpeed(length, trafficTime(s, p.seg, trip.period, dir) + trafficSpill(s, p.seg, trip.period, dir)) };
      });
      found = { pieces, cut: stretchesLength(joined) - stretchesLength(driven) };
    }
    tripPiecesCache.set(key, found);
    return found;
  }

  /**
   * The segments in view with the vehicles each carries at once in the period shown (`busy`), which ranks them for
   * asking, and the ways over capacity, each drawn as a queue on the way itself (#946). A segment's `weight`, its
   * share of the cars that come in along their routes anywhere in view, counts only its ways under capacity, each
   * no more than a full queue holds. `share` is the preset's.
   */
  function segmentsInView(state: ReadonlyDeep<SimState>, x: number, z: number, radius: number, share: number): { segs: { seg: number; weight: number; busy: number }[]; ways: QueueWant[]; stretchOf: Map<number, number> } {
    const net = state.roads as RoadNet;
    const s = state as unknown as SimState;
    const segs: { seg: number; weight: number; busy: number }[] = [];
    const ways: QueueWant[] = [];
    const r2 = radius * radius;
    const per = periodSeconds(period);
    // By node, the live road segments that end there: a node with two is a bend or a change of level along one road.
    const degree = new Map<number, number>();
    for (let seg = 0; seg < net.segFlags.length; seg++) {
      if (!liveRoadSegment(net, seg)) continue;
      for (const node of [net.segA[seg] ?? 0, net.segB[seg] ?? 0]) degree.set(node, (degree.get(node) ?? 0) + 1);
    }
    // A highway or a ramp: no traffic zone joins it, so no trip starts or ends part way along it.
    const through = (seg: number) => roadTypeOf(net as unknown as RoadNetwork, net.segType[seg] ?? 0)?.joinsZones === false;
    for (let seg = 0; seg < net.segFlags.length; seg++) {
      if (!liveRoadSegment(net, seg)) continue;
      const a = net.segA[seg] ?? 0;
      const b = net.segB[seg] ?? 0;
      const mx = ((net.nodeX[a] ?? 0) + (net.nodeX[b] ?? 0)) / 2 - x;
      const mz = ((net.nodeZ[a] ?? 0) + (net.nodeZ[b] ?? 0)) / 2 - z;
      if (mx * mx + mz * mz > r2) continue;
      const type = roadTypeOf(net as unknown as RoadNetwork, net.segType[seg] ?? 0);
      let weight = 0;
      let busy = 0;
      for (const dir of [FORWARD, BACKWARD]) {
        // Cars' worth fills the road; the vehicles, a truck once, are what is drawn (M5.7-08).
        const worth = trafficVolume(s, seg, period, dir);
        if (!(worth > 0)) continue;
        const volume = trafficVehicles(s, seg, period, dir);
        // Flow times the seconds to cross (#568): the vehicles on the road at any moment of the period.
        const seconds = trafficTime(s, seg, period, dir);
        busy += (volume * seconds) / per;
        const way = drawnOnWay({
          volume,
          worth,
          seconds,
          capacity: trafficCapacity(net as unknown as RoadNetwork, seg, period, dir),
          // Only the length in view: a queue stands where it is seen, and a long road's whole queue would not fit there.
          metres: (net.segLength[seg] ?? 0) * shareInView(net.nodeX[a] ?? 0, net.nodeZ[a] ?? 0, net.nodeX[b] ?? 0, net.nodeZ[b] ?? 0, x, z, radius),
          lanes: type ? directionLanes(type, dir) : 1,
          periodSeconds: per,
          share,
          spill: trafficSpill(s, seg, period, dir),
        });
        if (way.load >= 1) ways.push({ seg, dir, load: way.load, cars: way.drawn });
        else weight += way.spread / share;
      }
      if (busy > 0) segs.push({ seg, weight, busy });
    }
    return { ...stretchesInView(net, segs, degree, through), ways };
  }

  /**
   * Asks the sim about the view at (x, z): the busiest segments' pairs, then
   * the pops on the pairs picked. `fresh` is a view the player has not
   * watched with these cars, a new place or period: its answer fills it
   * anywhere for `CARS.fillSeconds`. An answer after a landing on the view
   * being watched changes only which cars come in next, and where they come
   * in stays the lot or the edge.
   */
  async function ask(state: ReadonlyDeep<SimState>, x: number, z: number, radius: number, preset: Preset, fresh: boolean): Promise<void> {
    const gen = ++generation;
    asking = true;
    askedAt = { x, z };
    askedFrom = state.traffic.periodFrom[period] ?? -1;
    roadsFrom = null;
    askedPeriod = period;
    askedRadius = radius;
    askedPreset = preset;
    const counts = CAR_COUNTS[preset];
    const { segs: inView, ways, stretchOf } = segmentsInView(state, x, z, radius, counts.share);
    const total = inView.reduce((sum, s) => sum + s.weight, 0);
    // The busiest are asked about, a road over capacity too: its trips are the cars of its queue.
    const busiest = inView.sort((p, q) => q.busy - p.busy || p.seg - q.seg).slice(0, counts.segments);
    const asked = busiest.reduce((sum, s) => sum + s.busy, 0);
    const found: Source[] = [];
    try {
      // The pairs picked on each segment, then the pops on all of them in one question (#541).
      const picks: { source: Source; share: number; pairs: [number, number][]; passes: number[] }[] = [];
      for (const s of busiest) {
        const answer = await within(host.segmentTrips(s.seg, period));
        if (gen !== generation) return;
        if (!answer?.result.ok) continue;
        // Each segment's share of the pairs asked about, at least one. A pair that turns out to have no pops or
        // trucks to give does not count, so twice the share are asked for.
        const share = Math.max(1, Math.round((counts.pairs * s.busy) / Math.max(asked, 1e-9)));
        const pairs = answer.result;
        const picked: [number, number][] = [];
        const passes: number[] = [];
        for (const i of pickPairs(pairs, 2 * share, random)) {
          if (drawnVehicles(pairs, i) <= 0) continue;
          picked.push([pairs.origin[i] ?? 0, pairs.destination[i] ?? 0]);
          passes.push(pairs.pass[i] ?? 0);
        }
        picks.push({ source: { seg: s.seg, weight: s.weight, trips: [], cars: 0, freight: 0 }, share, pairs: picked, passes });
      }
      const listed = picks.flatMap((p) => p.pairs).slice(0, TRIP_POPS_PAIRS_LIMIT);
      const answer = listed.length > 0 ? await within(host.tripPopsMany(listed, period, Math.min(TRIP_POPS_LIMIT, CARS.popsPerPair))) : null;
      if (gen !== generation) return;
      if (answer?.result.ok) {
        const answers = answer.result.pairs;
        let k = 0;
        for (const { source, share, pairs, passes } of picks) {
          // The segment's pairs in the order picked, up to its share of pairs with pops.
          let useful = 0;
          for (const [n, [origin, destination]] of pairs.entries()) {
            const pass = passes[n] ?? 0;
            const r = k < answers.length ? answers[k] : undefined;
            k++;
            if (useful >= share || !r?.ok) continue;
            // An answer from a sim before trucks (M5.7-15) has none.
            const trucks = r.truckFrom?.length ?? 0;
            if (r.pop.length > 0 || trucks > 0) useful++;
            for (let j = 0; j < r.pop.length; j++) {
              source.trips.push({ pop: r.pop[j] ?? 0, trip: r.trip[j] ?? 0, size: r.size[j] ?? 0, home: r.home[j] ?? 0, place: r.place[j] ?? 0, origin, destination, period, pass });
            }
            // The vehicles on the pair that its pops and its trucks stand for: the pair's own cars, but a trip inside one zone has no route.
            if (r.pop.length > 0) source.cars += Math.max(0, r.cars - r.freight);
            if (trucks > 0 && origin !== destination) {
              source.freight += r.freight;
              for (let j = 0; j < trucks; j++) {
                const truck = { from: r.truckFrom[j] ?? NO_PLACE, to: r.truckTo[j] ?? NO_PLACE, load: r.truckLoad[j] ?? 0, weight: r.freight / trucks, key: truckKey(origin, destination, j) };
                source.trips.push({ pop: -1, trip: -1, size: 1, home: NO_PLACE, place: NO_PLACE, origin, destination, period, pass, truck });
              }
            }
          }
          if (source.trips.length > 0) found.push(source);
        }
      }
      sources = found;
      // The roads over capacity are filled first, from the preset's cap, which does not rise (#946).
      const allotted = fillQueues(ways, CARS.queue.share * counts.most);
      queues = [];
      ways.forEach((w, i) => {
        const want = allotted[i] ?? 0;
        if (want > 0) queues.push({ ...w, want, source: found.find((f) => f.seg === (stretchOf.get(w.seg) ?? w.seg)) ?? null, drivers: [], seen: new Set(), misses: 0, restUntil: -1 });
      });
      const queued = queues.reduce((sum, q) => sum + q.want, 0);
      // The rest come in along their routes, from the trips of the segments with cars under capacity.
      const spread = found.some((f) => f.weight > 0) ? Math.max(1, Math.round(total * counts.share)) : 0;
      target = Math.min(counts.most, queued + spread);
      if (fresh) filling = CARS.fillSeconds;
      frozenTries = target * CARS.frozenTriesPerCar;
      asks++;
      answered = true;
    } finally {
      if (gen === generation) asking = false;
    }
  }

  /** `answer`, or null when the sim has not answered within `CARS.answerSeconds`, so a lost answer does not stop the asking. */
  function within<T>(answer: Promise<T>): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), CARS.answerSeconds * 1000);
      void answer.then((a) => {
        clearTimeout(timer);
        resolve(a);
      });
    });
  }

  /** Cars on screen standing for each pop, and trucks for each truck given (`standsFor`). */
  function perPop(): Map<number, number> {
    const m = new Map<number, number>();
    for (const c of list) m.set(standsFor(c), (m.get(standsFor(c)) ?? 0) + 1);
    return m;
  }

  /** Spawns one car for the view at (x, z), or returns false when none could be. */
  function spawn(state: ReadonlyDeep<SimState>, x: number, z: number, radius: number, shown: Map<number, number>): boolean {
    const usable = sources.filter((s) => s.trips.length > 0);
    const s = usable[pickWeighted(usable.map((u) => u.weight), random())];
    if (!s) return false;
    const isOpen = (t: CarTrip) => (shown.get(standsFor(t)) ?? 0) < Math.min(CARS.mostPerPop, Math.max(1, t.size));
    // A truck by freight's share of the vehicles on the segment's pairs (M5.7-15); a segment with no freight draws as before.
    const wanted = s.freight > 0 && random() * (s.cars + s.freight) < s.freight;
    // With none of that kind free, the other: a try spent on nothing would leave a still view short.
    let truck = wanted;
    let open = s.trips.filter((t) => !!t.truck === truck && isOpen(t));
    if (open.length === 0 && s.freight > 0) {
      truck = !wanted;
      open = s.trips.filter((t) => !!t.truck === truck && isOpen(t));
    }
    // Trucks by their pair's freight; a pop's car, as ever, any of those open.
    const trip = truck ? open[pickWeighted(open.map((t) => t.truck?.weight ?? 0), random())] : open[Math.floor(random() * open.length)];
    if (!trip) return false;
    const found = tripPieces(state, trip);
    const pieces = found?.pieces;
    if (!found || !pieces || pieces.length === 0) {
      // No route for it now: it is not tried again until the next ask.
      s.trips.splice(s.trips.indexOf(trip), 1);
      return false;
    }
    const terrain = host.terrain();
    if (!terrain) return false;
    const net = state.roads as RoadNet;
    const deck = bridgeDeckLevel(terrain.waterLevel);
    const path = carPath(net, pieces, (f) => roadHeightAlong(net, terrain, f, deck, undefined, (node) => junctionOf(net, node)), random(), { junction: (node) => junctionOf(net, node) });
    if (path.duration <= 0) return false;
    // Where it comes into view: anywhere in it while the view fills, then at its edge.
    const r2 = radius * radius;
    const inside: number[] = [];
    // Not its last point: a car set there has arrived, and would leave the view on the next frame for another to
    // take its place, after a still view was filled.
    for (let i = 0; i + 1 < path.x.length; i++) {
      const dx = (path.x[i] ?? 0) - x;
      const dz = (path.z[i] ?? 0) - z;
      if (dx * dx + dz * dz <= r2) inside.push(path.dist[i] ?? 0);
    }
    if (inside.length === 0) {
      // Its route never comes into this view: not tried again until the next ask.
      s.trips.splice(s.trips.indexOf(trip), 1);
      return false;
    }
    // While a new view fills, anywhere along its route in view. After that a car the player could be watching
    // sets out from its lot when the lot is in view, and otherwise comes in near where its route enters the view,
    // a little apart from any other car doing the same (#643).
    // Never on top of a car already there: a few places are tried, and none clear means no car this time.
    const fromLot = filling <= 0 && inside[0] === 0;
    const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    let seconds = -1;
    const half = trip.truck ? halfLength(truckModel(trip)) : LONGEST_CAR_HALF;
    for (let attempt = 0; attempt < (fromLot ? 1 : 4) && seconds < 0; attempt++) {
      const metres = filling > 0 ? (inside[Math.floor(random() * inside.length)] ?? 0) : fromLot ? 0 : (inside[Math.floor(random() * Math.min(inside.length, CARS.entryPoints))] ?? 0);
      const t = secondsAt(path, offZebra(path, metres, half));
      placeAt(path, t, at);
      if (clearAt(at.x, at.z, half)) seconds = t;
    }
    if (seconds < 0) return false;
    addCar(net, trip, pieces, found.cut, path, at, seconds, shown);
    return true;
  }

  /** Puts a car standing for `trip` on screen, `seconds` along `path`, at `at`. */
  function addCar(net: RoadNet, trip: CarTrip, pieces: readonly PathPiece[], cut: number, path: CarPath, at: CarPlace, seconds: number, shown: Map<number, number>, queue = -1): void {
    const model = trip.truck ? truckModel(trip) : Math.max(0, pickWeighted(CARS.models.map((m) => m.share), random()));
    const paint = Math.floor(random() * NORTH_AMERICAN.carPaints.length);
    const stretches = pieces.map(({ seg, from, to }) => ({ seg, from, to }));
    const car: Car = { ...trip, id: nextId++, path, stretches, cut, seconds, model, paint, at, rate: 1, leader: -1, waited: 0, ...freshJunctionFields(), queue };
    const shaped = new Map<number, string>();
    for (const seg of path.seg) if (!shaped.has(seg)) shaped.set(seg, segShape(net, seg) ?? "");
    shapes.set(car, shaped);
    list.push(car);
    shown.set(standsFor(trip), (shown.get(standsFor(trip)) ?? 0) + 1);
  }

  /** The way car `c` drives the segment it is on, FORWARD or BACKWARD, or -1 off the stretches it was given. */
  function wayOf(c: Car): number {
    for (const st of c.stretches) if (st.seg === c.at.seg && Math.abs(st.to - st.from) > CARS.leastPiece) return st.to > st.from ? FORWARD : BACKWARD;
    return -1;
  }

  /**
   * For each queue, in the order of `queues`: the cars on its way now (`on`), and the cars that came into it still
   * on screen anywhere (`came`), which a queue may not take past `CARS.queue.carry` times its cars, so the cars
   * that have left it do not take the cap from the roads under capacity.
   */
  function queueCounts(): { on: number[]; came: number[] } {
    const on = queues.map(() => 0);
    const came = queues.map(() => 0);
    if (queues.length === 0) return { on, came };
    const bySeg = new Map<number, number[]>();
    const byKey = new Map<number, number>();
    queues.forEach((q, i) => {
      const at = bySeg.get(q.seg);
      if (at) at.push(i);
      else bySeg.set(q.seg, [i]);
      byKey.set(queueKey(q.seg, q.dir), i);
    });
    for (const c of list) {
      const from = c.queue === undefined || c.queue < 0 ? undefined : byKey.get(c.queue);
      if (from !== undefined) came[from] = (came[from] ?? 0) + 1;
      const here = bySeg.get(c.at.seg);
      if (!here) continue;
      const way = wayOf(c);
      for (const i of here) if ((queues[i] as Queue).dir === way) on[i] = (on[i] ?? 0) + 1;
    }
    return { on, came };
  }

  /**
   * Whether no car on screen is in the lane at `at` within `CARS.queue.clear` of it, ahead or behind, nor on top of
   * it; a truck, or a vehicle coming in next to one, within both their half lengths and the least gap (M5.7-15).
   * `half` is the half length of the one coming in.
   */
  function clearInLane(at: CarPlace, half: number): boolean {
    const hx = Math.cos(at.heading);
    const hz = Math.sin(at.heading);
    if (!clearOfPeople(at.x, at.z, half) || !clearOfBuses(at.x, at.z, half)) return false;
    for (const c of list) {
      // Two cars keep the queue's own spacing, as before trucks.
      const room = isTruck(c.model) || half > LONGEST_CAR_HALF ? Math.max(CARS.queue.clear, half + halfLength(c.model) + CARS.minGap) : CARS.queue.clear;
      const dx = c.at.x - at.x;
      const dz = c.at.z - at.z;
      if (Math.abs(dx) > room + 3 || Math.abs(dz) > room + 3) continue;
      if (dx * dx + dz * dz < 9) return false;
      if (Math.abs(c.at.y - at.y) > 3) continue;
      if (Math.abs(dx * hx + dz * hz) < room && Math.abs(dz * hx - dx * hz) < CARS.laneTolerance) return false;
    }
    return true;
  }

  /**
   * Puts one car on queue `q`'s way (#946), standing for a trip the sim gave for an asked segment whose route
   * drives the way, at most `CARS.mostPerPop` cars to a pop. While the view fills the queue builds back from its
   * head, in the first clear place in the car's lane; after that a car comes in where the way starts, behind the
   * queue, so none appears on a stretch being watched. "none" when there was no room for it, "checking" when it
   * has looked at some of the trips and found none yet and will look at more, and "dry" when no trip given is
   * left for it: then the queue stays short, since every car on screen stands for a real pop.
   */
  function spawnQueued(state: ReadonlyDeep<SimState>, q: Queue, x: number, z: number, radius: number, shown: Map<number, number>): "placed" | "none" | "checking" | "dry" {
    const open = (t: CarTrip) => (shown.get(standsFor(t)) ?? 0) < Math.min(CARS.mostPerPop, Math.max(1, t.size));
    let candidates = q.drivers.filter(open);
    // Its own segment's trips first, then every other asked segment's: a route through a busy road in view often
    // runs on over the jammed roads beside it, which were not asked about themselves.
    const trips = [...(q.source?.trips ?? []), ...sources.filter((src) => src !== q.source).flatMap((src) => src.trips)];
    // A route takes milliseconds on a big city: a few trips looked at a try.
    for (let i = 0, looked = 0; candidates.length === 0 && i < trips.length && looked < 4; i++) {
      const t = trips[i] as CarTrip;
      if (q.seen.has(t)) continue;
      q.seen.add(t);
      looked++;
      const f = tripPieces(state, t);
      if (f && drivesWay(f.pieces, q.seg, q.dir)) {
        q.drivers.push(t);
        if (open(t)) candidates = [t];
      }
    }
    const trip = candidates[Math.floor(random() * candidates.length)];
    if (!trip) return trips.some((t) => !q.seen.has(t)) ? "checking" : "dry";
    const found = tripPieces(state, trip);
    if (!found) return "none";
    const { pieces, cut } = found;
    const terrain = host.terrain();
    if (!terrain || pieces.length === 0) return "none";
    const net = state.roads as RoadNet;
    const deck = bridgeDeckLevel(terrain.waterLevel);
    const path = carPath(net, pieces, (f) => roadHeightAlong(net, terrain, f, deck, undefined, (node) => junctionOf(net, node)), random(), { junction: (node) => junctionOf(net, node) });
    if (path.duration <= 0) return "none";
    // The metres along the path on the queue's way in view; its first, where the way starts.
    const r2 = radius * radius;
    const on: number[] = [];
    for (let i = 1; i + 1 < path.x.length; i++) {
      if (path.seg[i] !== q.seg) continue;
      const dx = (path.x[i] ?? 0) - x;
      const dz = (path.z[i] ?? 0) - z;
      if (dx * dx + dz * dz <= r2) on.push(on.length === 0 ? (path.dist[i - 1] ?? 0) : (path.dist[i] ?? 0));
    }
    if (on.length === 0) return "none";
    const half = trip.truck ? halfLength(truckModel(trip)) : LONGEST_CAR_HALF;
    const at: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
    const tryAt = (metres: number): boolean => {
      const t = secondsAt(path, offZebra(path, metres, half));
      placeAt(path, t, at);
      if (!clearInLane(at, half)) return false;
      addCar(net, trip, pieces, cut, path, at, t, shown, queueKey(q.seg, q.dir));
      return true;
    };
    if (filling <= 0) return tryAt(on[0] ?? 0) ? "placed" : "none";
    // While the view fills, the queue builds back from its head: the first clear place in the car's lane from the
    // way's end, so the cars stand as close as a queue does.
    const head = on[on.length - 1] ?? 0;
    for (let metres = head - CARS.queue.clear / 2; metres >= (on[0] ?? 0); metres -= CARS.queue.step) if (tryAt(metres)) return "placed";
    return "none";
  }

  /** Whether nobody is crossing a road where a car of half length `half` would come in at (x, z). */
  function clearOfPeople(x: number, z: number, half: number): boolean {
    for (const c of host.crossings?.() ?? []) {
      for (const { q } of c.on) {
        const u = q / c.length;
        if (Math.hypot(c.ax + (c.bx - c.ax) * u - x, c.az + (c.bz - c.az) * u - z) < half + CARS.minGap) return false;
      }
    }
    return true;
  }

  /** Whether a car of half length `half` at (x, z) would stand clear of the buses. */
  function clearOfBuses(x: number, z: number, half: number): boolean {
    return obstacles.every((o) => {
      const [dx, dz, hx, hz] = [x - o.x, z - o.z, Math.cos(o.heading), Math.sin(o.heading)];
      return Math.abs(dx * hx + dz * hz) > half + o.half + CARS.minGap || Math.abs(dz * hx - dx * hz) > BUS_WAY;
    });
  }

  /** `metres` along `path`, or short of the stop line where a car of half length `half` there would stand over it, on the zebra. */
  function offZebra(path: CarPath, metres: number, half: number): number {
    for (const c of path.crossings) if (metres + half > c.line - CARS.stopShort && metres < c.entry) return Math.max(0, c.line - CARS.stopShort - half);
    return metres;
  }

  /**
   * Whether no car on screen is within `CARS.spawnClear` of (x, z), nor a vehicle within both their half lengths and
   * the least gap of a truck there (M5.7-15). `half` is the half length of the one coming in.
   */
  function clearAt(x: number, z: number, half: number): boolean {
    if (!clearOfPeople(x, z, half) || !clearOfBuses(x, z, half)) return false;
    for (const c of list) {
      const room = Math.max(CARS.spawnClear, half + halfLength(c.model) + CARS.minGap);
      const dx = c.at.x - x;
      const dz = c.at.z - z;
      if (dx * dx + dz * dz < room * room) return false;
    }
    return true;
  }

  /**
   * The model truck `trip` is drawn as, by its key's hash, so it is known before the truck is placed and costs no
   * draw from the cars' generator (M5.7-15).
   */
  function truckModel(trip: CarTrip): number {
    const key = trip.truck?.key ?? 0;
    const u = (Math.imul(key ^ 0x9e3779b9, 0x85ebca6b) >>> 0) / 4294967296;
    return TRUCK_MODEL + Math.max(0, pickWeighted(TRUCKS.models.map((m) => m.share), u));
  }

  /** Whether every road car `car` has still to drive is there, in the shape its path was worked out on. */
  function onRoadsAsBuilt(net: RoadNet, car: Car): boolean {
    const shaped = shapes.get(car);
    if (!shaped) return true;
    const { dist, seg } = car.path;
    const d = distanceAt(car.path, car.seconds);
    const checked = new Set<number>();
    // The stretch ending at each point past where it is, and the one it is on.
    for (let i = 0; i < seg.length; i++) {
      if ((dist[i] ?? 0) < d && (i + 1 >= seg.length || (dist[i + 1] ?? 0) < d)) continue;
      const s = seg[i] ?? -1;
      if (checked.has(s)) continue;
      checked.add(s);
      const now = segShape(net, s);
      if (now === null || now !== shaped.get(s)) return false;
    }
    return true;
  }

  function clear(): void {
    list = list.filter((c) => held(c.id));
  }

  return {
    update(elapsed, view) {
      const state = host.state();
      if (!state) return;
      // After a hidden tab or a long frame the cars go on from where they were, not all at once.
      const seconds = Math.min(elapsed, CARS.mostSecondsPerFrame);
      const moved = Math.min(view.clock ?? elapsed, CARS.mostSecondsPerFrame);
      const radius = viewRadiusFor(view.height);
      // Paused, or with the clock standing, the cars stand still; the view is still asked about and filled.
      const driven = view.running ? moved : 0;
      // Move every car on, on its own clock, taking turns at junctions, at its pace behind the car ahead.
      clock += driven;
      obstacles = view.obstacles ?? [];
      const stops = holdAtJunctions(list, driven, clock, controlOf, view.busJunctions);
      stopForPeople(list, stops, host.crossings?.() ?? [], driven);
      keepGaps(list, driven, stops, view.obstacles);
      const out = radius + CARS.leaveMargin;
      const kept: Car[] = [];
      for (const car of list) {
        car.seconds += driven * car.rate;
        placeAt(car.path, car.seconds, car.at);
        const followed = held(car.id);
        if (car.seconds >= car.path.duration) {
          if (followed) {
            arrived = car;
            if (car.id === followedId) followedId = null;
            if (car.id === keptId) keptId = null;
          }
          continue;
        }
        const dx = car.at.x - view.x;
        const dz = car.at.z - view.z;
        if (!followed && dx * dx + dz * dz > out * out) continue;
        kept.push(car);
      }
      list = kept;

      if (view.height >= CARS.highest) {
        // Cars vanish high up; what was asked is asked again on the way back down.
        clear();
        filled = true;
        // Back down, the view is filled again only by its own answer.
        answered = false;
        if (asking) generation++;
        asking = false;
        askedAt = null;
        still = 0;
        lastPose = view.pose;
        return;
      }
      if (roadsChanging) {
        roadsChanging = false;
        roadsFrom = state.traffic.periodFrom[period] ?? -1;
      }
      still = view.pose === lastPose ? still + seconds : 0;
      lastPose = view.pose;
      const from = state.traffic.from;
      if (!asking && still >= CARS.settleSeconds && from >= 0) {
        const moved = askedAt === null || Math.hypot(view.x - askedAt.x, view.z - askedAt.z) > Math.max(CARS.askAgainMetres, radius - CARS.viewRadius + CARS.askAgainMetres) || radius - askedRadius > CARS.askAgainMetres;
        // Only a landing that routed the period shown changes its routes (#569). Asking again for one holds up
        // the sim worker for seconds on a big city (`segmentTrips`), so a still view asks again only once the
        // trips it was given have all dropped out, or the roads changed since it asked, and otherwise keeps
        // them until the camera moves (#652). A road the player built in view gets cars once a job routes it.
        const dry = sources.every((s) => s.trips.length === 0);
        const routed = state.traffic.periodFrom[period] ?? -1;
        const landed = (dry && routed !== askedFrom) || (roadsFrom !== null && routed !== roadsFrom);
        if (moved || landed || askedPeriod !== period || askedPreset !== view.preset) void ask(state, view.x, view.z, radius, view.preset, moved || askedPeriod !== period);
      }

      const goal = Math.min(target, CAR_COUNTS[view.preset].most);
      const shown = perPop();
      // The queues come first: each way over capacity is filled to its share of the cap before the rest (#946).
      const { on, came } = queueCounts();
      const short = queues.map((q, i) => Math.max(0, Math.min(q.want - (on[i] ?? 0), Math.ceil(CARS.queue.carry * q.want) - (came[i] ?? 0))));
      let owed = short.reduce((sum, n) => sum + n, 0);
      /** Queues with no room for another car this frame. */
      const full = new Set<number>();
      // Within a few milliseconds of the frame: a route on a big city is worked out on this thread.
      const start = performance.now();
      for (let tries = 0; list.length < goal && tries < CARS.spawnsPerFrame && (tries === 0 || performance.now() - start < CARS.spawnBudgetMs); tries++) {
        const qi = short.findIndex((n, i) => {
          const q = queues[i] as Queue;
          return n > 0 && !full.has(i) && !(filling > 0 && q.misses >= CARS.queue.misses) && !(filling <= 0 && clock < q.restUntil);
        });
        // A queue's place is kept for it: the rest fill only the cap past what the queues are owed.
        if (qi < 0 && list.length + owed >= goal) break;
        // With the clock standing, a view fills from its answer's tries and then holds, so the picture holds too.
        // A test stepping the frozen clock (driveCars) moves time on, and cars come in as they would.
        const counted = view.frozen === true && moved <= 0;
        if (counted && frozenTries <= 0) break;
        if (qi >= 0) {
          const got = spawnQueued(state, queues[qi] as Queue, view.x, view.z, radius, shown);
          if (got === "dry") {
            // No trip given is left for it: its place goes back to the cars that come in along their routes.
            owed -= short[qi] ?? 0;
            short[qi] = 0;
            continue;
          }
          if (got === "placed") {
            short[qi] = (short[qi] ?? 1) - 1;
            owed--;
          } else if (got === "none") {
            full.add(qi);
            const q = queues[qi] as Queue;
            // While the view fills, a queue with no room is full; after it, a car comes in once the way's start clears.
            if (filling > 0) q.misses++;
            else q.restUntil = clock + CARS.queue.rest;
          }
          // Looking at a segment's trips spends no try: it places no car and gives up no place.
          if (counted && got !== "checking") frozenTries--;
          continue;
        }
        if (counted) frozenTries--;
        spawn(state, view.x, view.z, radius, shown);
      }
      // The fill's time is the clock's: standing, every car fills in anywhere in view, however slow the page.
      filling = list.length >= goal && goal > 0 ? 0 : Math.max(0, filling - moved);
      // A queue the fill found no more room on holds the rest of its place, so a view whose queues are all full is filled.
      const packed = owed > 0 && list.length + owed >= goal && queues.every((q, i) => (short[i] ?? 0) <= 0 || q.misses >= CARS.queue.misses);
      filled = answered && !asking && (list.length >= goal || (view.frozen === true && frozenTries <= 0) || packed);
      // A preset with fewer cars takes the newest off. A smaller target after a landing does not: the cars on
      // screen drive on until they arrive or leave the view, and none comes in until there are fewer (#643).
      const most = CAR_COUNTS[view.preset].most;
      if (list.length > most) list = list.filter((c, i) => i < most || held(c.id));
    },
    light(node, seg, ahead) {
      const control = controlOf(node);
      return control?.kind === "signals" && control.phases > 1 && control.phase.has(seg) ? lightAt(control, seg, clock + ahead) : null;
    },
    control: controlOf,
    cars: () => list,
    car: (id) => list.find((c) => c.id === id) ?? null,
    draws() {
      let n = 0;
      for (const c of list) {
        // A tractor trailer is two parts along its path (M5.7-15); every other vehicle is drawn where it is.
        if (c.model === TRACTOR_TRAILER) n += vehicleParts(c.path, distanceAt(c.path, c.seconds), c.model, c.paint, drawList, n, partPlace);
        else drawList[n++] = { x: c.at.x, y: c.at.y, z: c.at.z, heading: c.at.heading, model: c.model, paint: c.paint };
      }
      drawList.length = n;
      return drawList;
    },
    pickAt(sx, sy, project) {
      let best: Car | null = null;
      let bestD = Infinity;
      for (const c of list) {
        const p = project(c.at.x, c.at.y + 0.8, c.at.z);
        // The car's half length on screen, so a near car is picked anywhere on its body.
        const half = halfLength(c.model);
        const q = project(c.at.x + Math.cos(c.at.heading) * half, c.at.y + 0.8, c.at.z + Math.sin(c.at.heading) * half);
        if (!p || !q) continue;
        const reach = Math.hypot(q.x - p.x, q.y - p.y) + CARS.pickPixels;
        const d = Math.hypot(p.x - sx, p.y - sy);
        if (d <= reach && d < bestD) {
          best = c;
          bestD = d;
        }
      }
      return best;
    },
    follow(id) {
      followedId = id;
      arrived = null;
    },
    followed: () => followedId,
    keep(id) {
      keptId = id;
    },
    takeArrived() {
      const a = arrived;
      arrived = null;
      return a;
    },
    roadsChanged() {
      roadsChanging = true;
      forgetRoutes();
      const net = host.state()?.roads as RoadNet | undefined;
      if (!net) return;
      // A queue on a road gone stops; the rest find their cars' routes again on the roads as they are now (#946).
      queues = queues.filter((q) => liveRoadSegment(net, q.seg));
      for (const q of queues) {
        q.drivers = [];
        q.seen.clear();
      }
      list = list.filter((car) => {
        if (onRoadsAsBuilt(net, car)) return true;
        // Taken off as if it had arrived, so a panel showing it lets it go.
        if (held(car.id)) {
          arrived = car;
          if (car.id === followedId) followedId = null;
          if (car.id === keptId) keptId = null;
        }
        return false;
      });
    },
    reset() {
      // A new city: nothing asked about the old one is used, and its cars go. The picks start again from the seed,
      // so a city opened twice fills a view with the same cars.
      random = generator(seed);
      frozenTries = 0;
      answered = false;
      filled = false;
      generation++;
      asking = false;
      askedAt = null;
      askedFrom = -2;
      roadsChanging = false;
      roadsFrom = null;
      sources = [];
      queues = [];
      target = 0;
      list = [];
      filling = 0;
      followedId = null;
      keptId = null;
      arrived = null;
      routesFrom = -2;
      forgetRoutes();
    },
    dropTrips() {
      for (const source of sources) source.trips.length = 0;
    },
    setPeriod(next) {
      if (next === period) return;
      period = next;
      generation++;
      asking = false;
      answered = false;
      filled = false;
      sources = [];
      queues = [];
      target = 0;
      filling = 0;
      // The other period's cars go, but a followed or kept one, and the view fills again with this period's.
      clear();
      forgetRoutes();
    },
    report: () => {
      const have = queueCounts().on;
      return {
        asking,
        asks,
        target,
        filled,
        sources: sources.map((s) => ({ seg: s.seg, weight: s.weight, trips: s.trips.length, trucks: s.trips.filter((t) => t.truck).length, truckShare: s.cars + s.freight > 0 ? s.freight / (s.cars + s.freight) : 0 })),
        queues: queues.map((q, i) => ({ seg: q.seg, dir: q.dir, load: q.load, want: q.want, have: have[i] ?? 0 })),
        followed: followedId,
      };
    },
  };
}
