// The cars on screen (M5-19, PRD "What the player sees" under M5): in the
// street band the client draws cars on the roads in view, each standing for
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
// Cars run on a clock of their own, the page's frames, never the game's
// (render/config.ts `CARS`), so 4x does not speed them up, but pausing the
// game stops them where they are. A new assignment changes only the cars
// spawned after it. Nothing here writes
// state or sends a command (CLAUDE.md rules 2 and 8).

import {
  AssignedRoutes,
  PERIODS,
  TRAFFIC_BALANCE,
  TRIP_HOME,
  TRIP_POPS_LIMIT,
  TRIP_POPS_PAIRS_LIMIT,
  assignmentPeriod,
  bridgeDeckLevel,
  findRouteBetween,
  routingGraphOf,
  trafficTime,
  trafficVolume,
  type AssignedRoute,
  type BuildingInfo,
  type PointRoute,
  type RoadNetwork,
  type SegmentTrips,
  type Terrain,
  type TripPopsMany,
  type TripQueryRefusal,
} from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import type { ZoomBand } from "../camera/zoom-band";
import { CARS, CAR_COUNTS, type Preset } from "../render/config";
import { carPath, lanesOneWay, pieceSpeed, placeAt, secondsAt, type CarPath, type CarPlace, type PathPiece } from "../render/car-path";
import type { CarDraw } from "../render/car-meshes";
import { liveRoadSegment, roadHeightAlong, segPath, type RoadNet } from "../render/road-geometry";
import { drivenCars, generator, pickPairs, pickWeighted } from "./pick";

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
}

/** The camera as the cars see it each frame. */
export interface CarsView {
  band: ZoomBand;
  /** The ground point the camera looks at. */
  x: number;
  z: number;
  /** Anything that changes when the camera moves: the view settles once it holds still. */
  pose: string;
  preset: Preset;
  /** Whether the game runs: while it is paused the cars stand where they are. */
  running: boolean;
}

/** A pop's trip a car may stand for, as `tripPopsMany` gave it. */
export interface CarTrip {
  pop: number;
  trip: number;
  size: number;
  home: number;
  place: number;
  origin: number;
  destination: number;
  period: number;
}

/** A car on screen. */
export interface Car extends CarTrip {
  id: number;
  path: CarPath;
  /** Real seconds since it set out along `path`. */
  seconds: number;
  model: number;
  colour: number;
  at: CarPlace;
}

/** What the cars are doing, for tests and the debug readout. */
export interface CarsReport {
  /** Whether a question is out to the sim. */
  asking: boolean;
  /** Questions answered in full since the page opened. */
  asks: number;
  /** The cars the view should carry. */
  target: number;
  /** The segments asked about with their share of the cars and the trips found on them. */
  sources: { seg: number; weight: number; trips: number }[];
  followed: number | null;
}

/** One asked segment: its share of the cars, and the trips crossing it a car may stand for. */
interface Source {
  seg: number;
  weight: number;
  trips: CarTrip[];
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
  /** Set when the followed car arrives; read and cleared by the caller. */
  takeArrived(): Car | null;
  /** The roads changed: routes are worked out again for cars spawned from now. */
  roadsChanged(): void;
  /** A new city was loaded: every car and every answer about the old one goes. */
  reset(): void;
  setPeriod(period: number): void;
  report(): CarsReport;
}

/** Seconds of a period, for turning its volume into vehicles on a road at once. */
function periodSeconds(period: number): number {
  const name = PERIODS[period] ?? "morningPeak";
  return TRAFFIC_BALANCE.periods.hours[name] * 3600;
}

/** Where a building's lot meets its road: the middle of its frontage, or null. */
export function frontageOf(b: BuildingInfo | null): { x: number; z: number } | null {
  const c = b?.corners;
  if (!c || c.length < 8) return null;
  return { x: ((c[0] ?? 0) + (c[6] ?? 0)) / 2, z: ((c[1] ?? 0) + (c[7] ?? 0)) / 2 };
}

/** The pieces of a route between points, as `findRouteBetween` gives it. */
function legPieces(net: RoadNet, route: PointRoute): { seg: number; from: number; to: number }[] {
  const out: { seg: number; from: number; to: number }[] = [];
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
function routePieces(net: RoadNet, route: AssignedRoute): { seg: number; from: number; to: number }[] {
  const out: { seg: number; from: number; to: number }[] = [];
  for (let i = 0; i < route.segments.length; i++) {
    const seg = route.segments[i] ?? 0;
    const length = segPath(net, seg).length;
    const forward = net.segA[seg] === route.nodes[i];
    out.push({ seg, from: forward ? 0 : length, to: forward ? length : 0 });
  }
  return out;
}

export function createTrafficCars(host: CarsHost, seed = 483): TrafficCars {
  const random = generator(seed);
  let period: number = CARS.period;
  let list: Car[] = [];
  const drawList: CarDraw[] = [];
  let nextId = 1;
  let followedId: number | null = null;
  let arrived: Car | null = null;

  // The view and what was last asked about it.
  let lastPose = "";
  let still = 0;
  let askedAt: { x: number; z: number } | null = null;
  let askedFrom = -2;
  let askedPeriod = -1;
  let generation = 0;
  let asking = false;
  let asks = 0;
  let target = 0;
  let sources: Source[] = [];
  /** Once the view has carried its target, new cars come in from the edge of the view instead of anywhere in it. */
  let filled = false;

  // Routes, worked out on the mirror and kept until the roads or the traffic change.
  let routes: AssignedRoutes | null = null;
  let routesFrom = -2;
  const pairRoutes = new Map<string, AssignedRoute | null>();
  const tripPiecesCache = new Map<string, PathPiece[] | null>();

  function forgetRoutes(): void {
    routes = null;
    pairRoutes.clear();
    tripPiecesCache.clear();
  }

  /**
   * Forgets the routes when a job routing the period shown has landed since
   * they were worked out. A job lands every game day but routes one period
   * (#478), and building the route table is tens of milliseconds on a big
   * city, so a landing of another period keeps them.
   */
  function freshRoutes(state: ReadonlyDeep<SimState>): void {
    const from = state.traffic.from;
    if (from !== routesFrom && (routesFrom < 0 || assignmentPeriod(from) === period)) forgetRoutes();
    routesFrom = from;
  }

  function pairRoute(state: ReadonlyDeep<SimState>, origin: number, destination: number): AssignedRoute | null {
    if (routes === null) routes = new AssignedRoutes(state as unknown as ConstructorParameters<typeof AssignedRoutes>[0]);
    const key = `${origin}:${destination}:${period}`;
    if (!pairRoutes.has(key)) {
      let route: AssignedRoute | null = null;
      try {
        route = routes.route(origin, destination, period);
      } catch {
        // A pair from an answer about a city since replaced: no route.
      }
      pairRoutes.set(key, route);
    }
    return pairRoutes.get(key) ?? null;
  }

  /** The pieces a car standing for `trip` drives, with their speeds, or null where there is no route. */
  function tripPieces(state: ReadonlyDeep<SimState>, trip: CarTrip): PathPiece[] | null {
    freshRoutes(state);
    const key = `${trip.pop}:${trip.trip}:${trip.origin}:${trip.destination}:${trip.period}`;
    if (tripPiecesCache.has(key)) return tripPiecesCache.get(key) ?? null;
    const net = state.roads as RoadNet;
    const network = state.roads as unknown as RoadNetwork;
    const route = pairRoute(state, trip.origin, trip.destination);
    let pieces: { seg: number; from: number; to: number }[] | null = null;
    if (route && route.segments.length > 0) {
      const first = route.nodes[0] ?? 0;
      const last = route.nodes[route.nodes.length - 1] ?? 0;
      // A commute home starts at the workplace; every other trip at home.
      const startAt = frontageOf(host.building(trip.trip === TRIP_HOME ? trip.place : trip.home));
      const endAt = frontageOf(host.building(trip.trip === TRIP_HOME ? trip.home : trip.place));
      const graph = routingGraphOf(network);
      const options = { radius: CARS.attachRadius };
      const lead = startAt ? findRouteBetween(graph, startAt.x, startAt.z, net.nodeX[first] ?? 0, net.nodeZ[first] ?? 0, options) : null;
      const tail = endAt ? findRouteBetween(graph, net.nodeX[last] ?? 0, net.nodeZ[last] ?? 0, endAt.x, endAt.z, options) : null;
      pieces = [...(lead?.ok ? legPieces(net, lead.route) : []), ...routePieces(net, route), ...(tail?.ok ? legPieces(net, tail.route) : [])];
    }
    const withSpeed = pieces
      ? pieces.map((p) => {
          const length = net.segLength[p.seg] ?? 0;
          return { ...p, speed: pieceSpeed(length, trafficTime(state as unknown as SimState, p.seg, trip.period)) };
        })
      : null;
    tripPiecesCache.set(key, withSpeed);
    return withSpeed;
  }

  /** The segments in view with the vehicles each carries at once in the period shown. */
  function segmentsInView(state: ReadonlyDeep<SimState>, x: number, z: number): { seg: number; weight: number }[] {
    const net = state.roads as RoadNet;
    const s = state as unknown as SimState;
    const out: { seg: number; weight: number }[] = [];
    const r2 = CARS.viewRadius * CARS.viewRadius;
    const per = periodSeconds(period);
    for (let seg = 0; seg < net.segFlags.length; seg++) {
      if (!liveRoadSegment(net, seg)) continue;
      const a = net.segA[seg] ?? 0;
      const b = net.segB[seg] ?? 0;
      const mx = ((net.nodeX[a] ?? 0) + (net.nodeX[b] ?? 0)) / 2 - x;
      const mz = ((net.nodeZ[a] ?? 0) + (net.nodeZ[b] ?? 0)) / 2 - z;
      if (mx * mx + mz * mz > r2) continue;
      // Flow times the seconds to cross: the vehicles on the road at any moment of the period.
      const weight = (trafficVolume(s, seg, period) * trafficTime(s, seg, period)) / per;
      if (weight > 0) out.push({ seg, weight });
    }
    return out;
  }

  /** Asks the sim about the view at (x, z): the busiest segments' pairs, then the pops on the pairs picked. */
  async function ask(state: ReadonlyDeep<SimState>, x: number, z: number, preset: Preset): Promise<void> {
    const gen = ++generation;
    asking = true;
    askedAt = { x, z };
    askedFrom = state.traffic.from;
    askedPeriod = period;
    const counts = CAR_COUNTS[preset];
    const inView = segmentsInView(state, x, z);
    const total = inView.reduce((sum, s) => sum + s.weight, 0);
    const busiest = inView.sort((p, q) => q.weight - p.weight || p.seg - q.seg).slice(0, counts.segments);
    const asked = busiest.reduce((sum, s) => sum + s.weight, 0);
    const found: Source[] = [];
    try {
      // The pairs picked on each segment, then the pops on all of them in one question (#541).
      const picks: { source: Source; share: number; pairs: [number, number][] }[] = [];
      for (const s of busiest) {
        const answer = await within(host.segmentTrips(s.seg, period));
        if (gen !== generation) return;
        if (!answer?.result.ok) continue;
        // Each segment's share of the pairs asked about, at least one. A pair no pop drives on
        // (a trip to an outside connection) does not count, so twice the share are asked for.
        const share = Math.max(1, Math.round((counts.pairs * s.weight) / Math.max(asked, 1e-9)));
        const pairs = answer.result;
        const picked: [number, number][] = [];
        for (const i of pickPairs(pairs, 2 * share, random)) if (drivenCars(pairs, i) > 0) picked.push([pairs.origin[i] ?? 0, pairs.destination[i] ?? 0]);
        picks.push({ source: { seg: s.seg, weight: s.weight, trips: [] }, share, pairs: picked });
      }
      const listed = picks.flatMap((p) => p.pairs).slice(0, TRIP_POPS_PAIRS_LIMIT);
      const answer = listed.length > 0 ? await within(host.tripPopsMany(listed, period, Math.min(TRIP_POPS_LIMIT, CARS.popsPerPair))) : null;
      if (gen !== generation) return;
      if (answer?.result.ok) {
        const answers = answer.result.pairs;
        let k = 0;
        for (const { source, share, pairs } of picks) {
          // The segment's pairs in the order picked, up to its share of pairs with pops.
          let useful = 0;
          for (const [origin, destination] of pairs) {
            const r = k < answers.length ? answers[k] : undefined;
            k++;
            if (useful >= share || !r?.ok) continue;
            if (r.pop.length > 0) useful++;
            for (let j = 0; j < r.pop.length; j++) {
              source.trips.push({ pop: r.pop[j] ?? 0, trip: r.trip[j] ?? 0, size: r.size[j] ?? 0, home: r.home[j] ?? 0, place: r.place[j] ?? 0, origin, destination, period });
            }
          }
          if (source.trips.length > 0) found.push(source);
        }
      }
      sources = found;
      target = found.length === 0 ? 0 : Math.min(counts.most, Math.max(1, Math.round(total * counts.share)));
      filled = false;
      asks++;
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

  /** Cars on screen standing for each pop. */
  function perPop(): Map<number, number> {
    const m = new Map<number, number>();
    for (const c of list) m.set(c.pop, (m.get(c.pop) ?? 0) + 1);
    return m;
  }

  /** Spawns one car for the view at (x, z), or returns false when none could be. */
  function spawn(state: ReadonlyDeep<SimState>, x: number, z: number, shown: Map<number, number>): boolean {
    const usable = sources.filter((s) => s.trips.length > 0);
    const s = usable[pickWeighted(usable.map((u) => u.weight), random())];
    if (!s) return false;
    const open = s.trips.filter((t) => (shown.get(t.pop) ?? 0) < Math.min(CARS.mostPerPop, Math.max(1, t.size)));
    const trip = open[Math.floor(random() * open.length)];
    if (!trip) return false;
    const pieces = tripPieces(state, trip);
    if (!pieces || pieces.length === 0) {
      // No route for it now: it is not tried again until the next ask.
      s.trips.splice(s.trips.indexOf(trip), 1);
      return false;
    }
    const terrain = host.terrain();
    if (!terrain) return false;
    const net = state.roads as RoadNet;
    const deck = bridgeDeckLevel(terrain.waterLevel);
    const lanes = Math.min(...pieces.map((p) => lanesOneWay(net, p.seg)));
    const path = carPath(net, pieces, (f) => roadHeightAlong(net, terrain, f, deck), Math.floor(random() * lanes));
    if (path.duration <= 0) return false;
    // Where it comes into view: anywhere in it while the view fills, then at its edge.
    const r2 = CARS.viewRadius * CARS.viewRadius;
    const inside: number[] = [];
    for (let i = 0; i < path.x.length; i++) {
      const dx = (path.x[i] ?? 0) - x;
      const dz = (path.z[i] ?? 0) - z;
      if (dx * dx + dz * dz <= r2) inside.push(path.dist[i] ?? 0);
    }
    if (inside.length === 0) {
      // Its route never comes into this view: not tried again until the next ask.
      s.trips.splice(s.trips.indexOf(trip), 1);
      return false;
    }
    // Once the view is full, near where it comes into view, a little apart from any other car doing the same.
    const metres = filled ? (inside[Math.floor(random() * Math.min(inside.length, CARS.entryPoints))] ?? 0) : (inside[Math.floor(random() * inside.length)] ?? 0);
    const model = pickWeighted(CARS.models.map((m) => m.share), random());
    const colour = CARS.colours[Math.floor(random() * CARS.colours.length)] ?? 0xffffff;
    const car: Car = { ...trip, id: nextId++, path, seconds: secondsAt(path, metres), model: Math.max(0, model), colour, at: { x: 0, y: 0, z: 0, heading: 0, seg: -1 } };
    placeAt(path, car.seconds, car.at);
    list.push(car);
    shown.set(trip.pop, (shown.get(trip.pop) ?? 0) + 1);
    return true;
  }

  function clear(): void {
    list = list.filter((c) => c.id === followedId);
  }

  return {
    update(elapsed, view) {
      const state = host.state();
      if (!state) return;
      // After a hidden tab or a long frame the cars go on from where they were, not all at once.
      const seconds = Math.min(elapsed, CARS.mostSecondsPerFrame);
      // Paused, the cars stand still; the view is still asked about and filled.
      const driven = view.running ? seconds : 0;
      // Move every car on, on its own clock.
      const out = CARS.viewRadius + CARS.leaveMargin;
      const kept: Car[] = [];
      for (const car of list) {
        car.seconds += driven;
        placeAt(car.path, car.seconds, car.at);
        const followed = car.id === followedId;
        if (car.seconds >= car.path.duration) {
          if (followed) {
            arrived = car;
            followedId = null;
          }
          continue;
        }
        const dx = car.at.x - view.x;
        const dz = car.at.z - view.z;
        if (!followed && dx * dx + dz * dz > out * out) continue;
        kept.push(car);
      }
      list = kept;

      if (view.band !== "street") {
        // Cars vanish above the street band; what was asked is asked again on the way back down.
        clear();
        if (asking) generation++;
        asking = false;
        askedAt = null;
        still = 0;
        lastPose = view.pose;
        return;
      }
      still = view.pose === lastPose ? still + seconds : 0;
      lastPose = view.pose;
      const from = state.traffic.from;
      if (!asking && still >= CARS.settleSeconds && from >= 0) {
        const moved = askedAt === null || Math.hypot(view.x - askedAt.x, view.z - askedAt.z) > CARS.askAgainMetres;
        // Each job routes one period (#478): only a landing of the period shown changes its routes.
        const landed = from !== askedFrom && (askedFrom < 0 || assignmentPeriod(from) === period);
        if (moved || landed || askedPeriod !== period) void ask(state, view.x, view.z, view.preset);
      }

      const goal = Math.min(target, CAR_COUNTS[view.preset].most);
      const shown = perPop();
      // Within a few milliseconds of the frame: a route on a big city is worked out on this thread.
      const start = performance.now();
      for (let tries = 0; list.length < goal && tries < CARS.spawnsPerFrame && (tries === 0 || performance.now() - start < CARS.spawnBudgetMs); tries++) spawn(state, view.x, view.z, shown);
      if (list.length >= goal && goal > 0) filled = true;
      // A preset with fewer cars takes the newest off.
      if (list.length > goal) list = list.filter((c, i) => i < goal || c.id === followedId);
    },
    cars: () => list,
    car: (id) => list.find((c) => c.id === id) ?? null,
    draws() {
      drawList.length = list.length;
      list.forEach((c, i) => {
        drawList[i] = { x: c.at.x, y: c.at.y, z: c.at.z, heading: c.at.heading, model: c.model, colour: c.id === followedId ? CARS.picked : c.colour };
      });
      return drawList;
    },
    pickAt(sx, sy, project) {
      let best: Car | null = null;
      let bestD = Infinity;
      for (const c of list) {
        const p = project(c.at.x, c.at.y + 0.8, c.at.z);
        // The car's half length on screen, so a near car is picked anywhere on its body.
        const q = project(c.at.x + Math.cos(c.at.heading) * 2.4, c.at.y + 0.8, c.at.z + Math.sin(c.at.heading) * 2.4);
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
    takeArrived() {
      const a = arrived;
      arrived = null;
      return a;
    },
    roadsChanged() {
      forgetRoutes();
    },
    reset() {
      // A new city: nothing asked about the old one is used, and its cars go.
      generation++;
      asking = false;
      askedAt = null;
      askedFrom = -2;
      sources = [];
      target = 0;
      list = [];
      followedId = null;
      arrived = null;
      routesFrom = -2;
      forgetRoutes();
    },
    setPeriod(next) {
      if (next === period) return;
      period = next;
      generation++;
      asking = false;
      sources = [];
      target = 0;
      forgetRoutes();
    },
    report: () => ({ asking, asks, target, sources: sources.map((s) => ({ seg: s.seg, weight: s.weight, trips: s.trips.length })), followed: followedId }),
  };
}
