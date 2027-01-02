// The people on bikes on screen (M6-16, PRD "Cycling as built"). The sim
// keeps the trips by bike between each pair of traffic zones
// (`state.bikeTrips`) and no count by street, so the client takes the pairs
// whose straight line passes the view and asks who rides on them
// (`pairRides`), each on a trip a pop makes. It finds each one's way with
// the sim's own ride costs (ride-path.ts). Nobody is asked about where no
// pair passes, as in a city with no bike trips yet.
//
// How many are drawn, where they come in and when they leave are any
// crowd's (crowd.ts). On the road they are among the cars: a cyclist has a
// car's fields, and the cars' update takes them through the junctions'
// turns, the crossings people walk over and the gaps in a lane, and sets
// the `rate` each is moved by here.

import { NO_PLACE, TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, TRIP_HOME, type BikeTripState, type BuildingInfo, type PairRides, type Terrain, type TripQueryRefusal } from "@city-council/sim";
import { distanceAt, placeAt, secondsAt, type CarPlace, type PathPiece } from "../render/car-path";
import { BIKE_MODEL, CARS, CYCLISTS, CYCLIST_COUNTS } from "../render/config";
import type { RoadNet } from "../render/road-geometry";
import type { CyclistDraw } from "../render/cyclist-meshes";
import type { ReadonlyDeep } from "../protocol/mirror";
import { createCrowd, doorstepOf, junctionCache, pickFigure, type Crowd, type CrowdSource, type CrowdState, type Doorstep, type Member } from "./crowd";
import { CYCLING_SPEED, RideFinder, ridePath, roughlyOn } from "./ride-path";
import { freshJunctionFields, periodSeconds, shareInView, type Car } from "./traffic-cars";
import { halfLength, laneTolerance } from "./vehicle";

/** The parts of the mirror's copy the cyclists read. */
export interface CyclistsState extends CrowdState {
  bikeTrips: ReadonlyDeep<BikeTripState>;
}

export interface CyclistsHost {
  state(): CyclistsState | null;
  terrain(): Terrain | null;
  building(id: number): BuildingInfo | null;
  pairRides(pairs: readonly (readonly [number, number])[], period: number, count: number): Promise<{ tick: number; result: PairRides | TripQueryRefusal }>;
  /** The cars on screen, whom no one comes in on top of. None if left out. */
  cars?(): readonly Car[];
}

/** One ride the sim gave: a pop's trip by bike. */
export interface Ride {
  pop: number;
  size: number;
  /** `TRIP_TO_WORK`, `TRIP_HOME` or `TRIP_SHOPPING`. */
  trip: number;
  home: number;
  /** The workplace or shop. */
  place: number;
}

/** Someone on a bike on screen: a car to the junctions and the cars round them. */
export interface Cyclist extends Ride, Member, Omit<Car, keyof Ride | keyof Member> {
  /** A whole number their clothes, skin, helmet and bike come from. */
  look: number;
}

/** Cyclists' ids start here, past the people on foot (`WALKER_IDS`). */
export const CYCLIST_IDS = 2_000_000_000;

/** The crowd on bikes, and what the cars and the page ask of it. */
export interface Cyclists extends Omit<Crowd<Cyclist>, "list" | "get"> {
  riders(): readonly Cyclist[];
  rider(id: number): Cyclist | null;
  draws(): readonly CyclistDraw[];
  /** The one drawn nearest screen point (sx, sy), within `CYCLISTS.pickPixels` of the figure, or null. */
  pickAt(sx: number, sy: number, project: (x: number, y: number, z: number) => { x: number; y: number } | null): Cyclist | null;
}

const middleOf = (zone: number): { x: number; z: number } => ({ x: ((zone % TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE, z: (Math.floor(zone / TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE });

/**
 * The pairs of zones whose trips by bike may pass within `radius` of (x, z),
 * by the straight line between their middles: the `most` with the most
 * riders in view at once. `left` is how many times over those stand for all
 * the pairs that pass, by the same measure.
 */
export function pairsNear(trips: ReadonlyDeep<BikeTripState>, x: number, z: number, radius: number, most: number): { pairs: [number, number][]; left: number } {
  const found: { o: number; d: number; weight: number }[] = [];
  if (trips.first.length === 0) return { pairs: [], left: 1 };
  // A zone's trips start anywhere in it.
  const reach = radius + TRAFFIC_ZONE_SIZE / 2;
  let all = 0;
  for (let o = 0; o < TRAFFIC_ZONES; o++) {
    const a = middleOf(o);
    for (let k = trips.first[o] ?? 0; k < (trips.first[o + 1] ?? 0); k++) {
      const d = trips.to[k] ?? 0;
      const b = middleOf(d);
      const share = shareInView(a.x, a.z, b.x, b.z, x, z, reach);
      if (share <= 0) continue;
      const weight = (trips.people[k] ?? 0) * share * Math.max(TRAFFIC_ZONE_SIZE / 2, Math.hypot(b.x - a.x, b.z - a.z));
      all += weight;
      found.push({ o, d, weight });
    }
  }
  found.sort((p, q) => q.weight - p.weight || p.o - q.o || p.d - q.d);
  const taken = found.slice(0, most);
  const sum = taken.reduce((s, f) => s + f.weight, 0);
  return { pairs: taken.map((f) => [f.o, f.d]), left: sum > 0 ? all / sum : 1 };
}

/** The buildings a ride starts from and ends at. */
function rideEnds(r: Pick<Ride, "trip" | "home" | "place">): { from: number; to: number } {
  return r.trip === TRIP_HOME ? { from: r.place, to: r.home } : { from: r.home, to: r.place };
}

/** A ride in the view asked about. */
interface Source extends Ride, CrowdSource {
  from: Doorstep;
  to: Doorstep;
}

export function createCyclists(host: CyclistsHost, mostPairs: number, seed = 1070): Cyclists {
  const finder = new RideFinder();
  const junctions = junctionCache();
  const spot: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
  let drawList: CyclistDraw[] = [];

  function sourcesOf(net: RoadNet, answer: PairRides, times: number, period: number): Source[] {
    const doors = new Map<number, Doorstep | null>();
    const door = (id: number): Doorstep | null => {
      if (!doors.has(id)) doors.set(id, doorstepOf(net, host.building(id)));
      return doors.get(id) ?? null;
    };
    const out: Source[] = [];
    for (let k = 0; k < answer.pop.length; k++) {
      const ride: Ride = { pop: answer.pop[k] ?? 0, size: answer.size[k] ?? 0, trip: answer.trip[k] ?? 0, home: answer.home[k] ?? NO_PLACE, place: answer.place[k] ?? NO_PLACE };
      const ends = rideEnds(ride);
      const from = door(ends.from);
      const to = door(ends.to);
      if (!from || !to) continue;
      const metres = Math.max(50, CYCLISTS.detour * Math.hypot(to.door.x - from.door.x, to.door.z - from.door.z));
      out.push({ ...ride, from, to, shows: answer.each * Math.min(1, (times * metres) / CYCLING_SPEED / periodSeconds(period)) });
    }
    return out;
  }

  /** Whether someone may come in `metres` along `path`: clear of the cars and the others on bikes there. */
  function clear(at: CarPlace): boolean {
    const hx = Math.cos(at.heading);
    const hz = Math.sin(at.heading);
    return [...(host.cars?.() ?? []), ...crowd.list()].every((c) => {
      const dx = c.at.x - at.x;
      const dz = c.at.z - at.z;
      return Math.abs(dx * hx + dz * hz) > halfLength(c.model) + halfLength(BIKE_MODEL) + CARS.minGap || Math.abs(dz * hx - dx * hz) > laneTolerance(BIKE_MODEL, c.model) || Math.abs(c.at.y - at.y) > 3;
    });
  }

  const crowd: Crowd<Cyclist> = createCrowd<Source, PathPiece[], Cyclist>(
    {
      firstId: CYCLIST_IDS,
      counts: CYCLIST_COUNTS,
      config: CYCLISTS,
      state: () => host.state(),
      terrain: () => host.terrain(),
      async ask(x, z, period, share) {
        const trips = host.state()?.bikeTrips;
        if (!trips) return null;
        const { pairs, left } = pairsNear(trips, x, z, CYCLISTS.viewRadius, mostPairs);
        if (pairs.length === 0) return { people: 0, sources: [] };
        const { result } = await host.pairRides(pairs, period, CYCLISTS.picks);
        const state = host.state();
        return result.ok && state ? { people: result.people, sources: sourcesOf(state.roads, result, share * left, period) } : null;
      },
      stands(s) {
        return host.building(s.home) !== null && host.building(s.place) !== null;
      },
      mayBe({ from: { door: a }, to: { door: b } }, share, x, z) {
        const astray = CYCLISTS.astray * Math.hypot(b.x - a.x, b.z - a.z);
        return Math.hypot(a.x + (b.x - a.x) * share - x, a.z + (b.z - a.z) * share - z) <= CYCLISTS.viewRadius + CYCLISTS.leaveMargin + astray;
      },
      route: (net, s) => finder.find(net, s.from, s.to),
      roughly: (net, _, route, share) => roughlyOn(net, route, share),
      path: (net, terrain, _, route) => ridePath(net, terrain, route, (node) => junctions.at(net, node)),
      make({ pop, size, trip, home, place }, path, metres, id, random) {
        // No one comes in on a zebra or inside a junction.
        const half = halfLength(BIKE_MODEL);
        const at = path.crossings.find((c) => metres + half > c.line - CARS.stopShort && metres - half < c.exit);
        if (at) metres = Math.max(0, at.line - CARS.stopShort - half);
        const seconds = secondsAt(path, metres);
        const look = Math.floor(random() * 0x7fffffff);
        if (path.duration <= 0 || !clear(placeAt(path, seconds, spot))) return null;
        return {
          pop, size, trip, home, place, id, path, seconds, look,
          at: { ...spot },
          origin: -1, destination: -1, period: -1, pass: 0, stretches: [], cut: 0,
          model: BIKE_MODEL, paint: 0, rate: 1, leader: -1, waited: 0,
          ...freshJunctionFields(),
        };
      },
      move(list, moved) {
        for (const r of list) r.seconds += moved * r.rate;
      },
      forget() {
        finder.clear();
        junctions.clear();
      },
    },
    seed,
  );

  return {
    ...crowd,
    riders: () => crowd.list(),
    rider: (id) => crowd.get(id),
    draws() {
      drawList = crowd.list().map((r) => ({ x: r.at.x, y: r.at.y, z: r.at.z, heading: r.at.heading, pose: Math.floor(distanceAt(r.path, r.seconds) / (CYCLISTS.pedalTurn / 2)) % 2, look: r.look }));
      return drawList;
    },
    pickAt: (sx, sy, project) => pickFigure(crowd.list(), CYCLISTS.height, CYCLISTS.pickPixels, sx, sy, project),
  };
}

/** Minutes a ride along `metres` of road takes at the sim's cycling speed. */
export function rideMinutes(metres: number): number {
  return metres / CYCLING_SPEED / 60;
}
