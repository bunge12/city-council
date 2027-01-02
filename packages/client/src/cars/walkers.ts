// The people on foot on screen (M6-15, PRD "Pedestrians"). The sim says who
// walks in and out of the traffic zones in view (`zoneWalks`), each on a
// trip a pop makes: all the way on foot, or between a building and the bus
// stop at one end of a trip by bus. They are the client's, as the cars are:
// the sim moves none, two players need not see one at the same spot, and
// nothing here writes state or sends a command (CLAUDE.md rules 2 and 8).
//
// How many are drawn, where they come in and when they leave are any
// crowd's (crowd.ts). The sim counts commutes and trips to the shops and
// none of a day's other walks, so few are out at once and the preset draws
// each `WALKER_COUNTS` times as long. A shop street or a bus stop, where
// many walks start and end, has more than a row of houses.

import { NO_PLACE, TRAFFIC_BALANCE, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, TRIP_HOME, WALK_ZONES_LIMIT, type BuildingInfo, type StopState, type Terrain, type TripQueryRefusal, type ZoneWalks } from "@city-council/sim";
import { distanceAt, secondsAt, type Crossing } from "../render/car-path";
import { GIVE_WAY, WALKERS, WALKER_COUNTS } from "../render/config";
import { segPath, type RoadNet } from "../render/road-geometry";
import type { WalkerDraw } from "../render/walker-meshes";
import type { ReadonlyDeep } from "../protocol/mirror";
import { createCrowd, doorstepOf, junctionCache, pickFigure, type Crowd, type CrowdReport, type CrowdSource, type CrowdState, type CrowdView, type Member } from "./crowd";
import { walkOn, type BusOnWay, type FootCrossing } from "./give-way";
import { periodSeconds, type Car } from "./traffic-cars";
import { WALKING_SPEED, WalkFinder, roughlyAt, walkPath, walkable, type Narrow, type WalkEnd, type WalkRoute } from "./walk-path";

/** Where a stop is drawn: along its segment, and whether it has a sign on each side of the road. */
export interface StopSpot {
  seg: number;
  along: number;
  /** What stands on each sidewalk there. */
  stands: readonly Narrow[];
  /** A bus station's (M6-24): the side of the road it is on, and its hall's door. */
  side?: 1 | -1;
  door?: { x: number; y: number; z: number };
}

/** The parts of the mirror's copy the walkers read. */
export interface WalkersState extends CrowdState {
  stops: ReadonlyDeep<StopState>;
}

export interface WalkersHost {
  state(): WalkersState | null;
  terrain(): Terrain | null;
  building(id: number): BuildingInfo | null;
  zoneWalks(zones: readonly number[], period: number, count: number): Promise<{ tick: number; result: ZoneWalks | TripQueryRefusal }>;
  /** Where stop `id` is drawn, or null once it is gone. */
  stop(id: number): StopSpot | null;
  /** The stops on segment `seg`. */
  stopsOn(seg: number): readonly StopSpot[];
  /** The cars on screen, which people give way to (#1119). None if left out. */
  cars?(): readonly Car[];
  /** The ways of the buses on screen, which wait for nobody. */
  buses?(): readonly BusOnWay[];
  /** The light a road has at a junction `ahead` seconds from now, or null where there are none. */
  light?(node: number, seg: number, ahead: number): "green" | "amber" | "red" | null;
}

export type WalkersView = CrowdView;

/** Which walk of its trip someone is on: all of it, or to the first bus stop, or from the last. */
export const WALK_ALL = 0;
export const WALK_TO_STOP = 1;
export const WALK_FROM_STOP = 2;

/** One walk the sim gave: a pop's trip, or one end of its trip by bus. */
export interface Walk {
  pop: number;
  size: number;
  /** `TRIP_TO_WORK`, `TRIP_HOME` or `TRIP_SHOPPING`. */
  trip: number;
  home: number;
  /** The workplace or shop. */
  place: number;
  part: number;
  /** The stop at the end of it that is not a building, or -1. */
  stop: number;
}

/** A person on screen. */
export interface Walker extends Walk, Member {
  /** Their own pace, about 1. */
  pace: number;
  /** A whole number their clothes, skin and height come from. */
  look: number;
  /** Their place among those waiting at the kerb, 0 the nearest it, or -1 while they walk. */
  waiting: number;
  /** Whether they stand, at the kerb or part way over. */
  stands: boolean;
}

/** Walkers' ids start here, so they never meet a car's. */
export const WALKER_IDS = 1_000_000_000;

export type WalkersReport = Omit<CrowdReport, "trips"> & { walks: number };

/** The crowd on foot, and what the cars and the page ask of it. */
export interface Walkers extends Omit<Crowd<Walker>, "list" | "get" | "report"> {
  walkers(): readonly Walker[];
  walker(id: number): Walker | null;
  /** The roads being crossed or waited at on foot, for the cars (#1119). */
  crossings(): readonly FootCrossing[];
  draws(): readonly WalkerDraw[];
  /** The one drawn nearest screen point (sx, sy), within `WALKERS.pickPixels` of the figure, or null. */
  pickAt(sx: number, sy: number, project: (x: number, y: number, z: number) => { x: number; y: number } | null): Walker | null;
  report(): WalkersReport;
}

/** The traffic zones within `radius` of (x, z), nearest first, no more than the sim takes in one question. */
export function zonesNear(x: number, z: number, radius: number): number[] {
  const S = TRAFFIC_ZONE_SIZE;
  const n = TRAFFIC_ZONES_PER_SIDE;
  const found: { zone: number; d: number }[] = [];
  const range = (v: number) => [Math.max(0, Math.floor((v - radius) / S)), Math.min(n - 1, Math.floor((v + radius) / S))] as const;
  const [i0, i1] = range(x);
  const [j0, j1] = range(z);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const dx = Math.max(i * S - x, 0, x - (i + 1) * S);
      const dz = Math.max(j * S - z, 0, z - (j + 1) * S);
      const d = dx * dx + dz * dz;
      if (d <= radius * radius) found.push({ zone: j * n + i, d });
    }
  }
  return found.sort((p, q) => p.d - q.d || p.zone - q.zone).slice(0, WALK_ZONES_LIMIT).map((f) => f.zone);
}

/** The walks of the sim's answer: one for each pick on foot, and two for one by bus. */
export function walksOf(answer: ZoneWalks): Walk[] {
  const out: Walk[] = [];
  for (let k = 0; k < answer.pop.length; k++) {
    const of = { pop: answer.pop[k] ?? 0, size: answer.size[k] ?? 0, trip: answer.trip[k] ?? 0, home: answer.home[k] ?? NO_PLACE, place: answer.place[k] ?? NO_PLACE };
    if (of.home === NO_PLACE || of.place === NO_PLACE) continue;
    const [board, leave] = [answer.board[k] ?? -1, answer.leave[k] ?? -1];
    if (board < 0 && leave < 0) out.push({ ...of, part: WALK_ALL, stop: -1 });
    if (board >= 0) out.push({ ...of, part: WALK_TO_STOP, stop: board });
    if (leave >= 0) out.push({ ...of, part: WALK_FROM_STOP, stop: leave });
  }
  return out;
}

/** The building a walk starts from, or -1 where it starts at a stop, and the one it ends at. */
export function walkEnds(w: Pick<Walk, "trip" | "home" | "place" | "part">): { from: number; to: number } {
  const [origin, destination] = w.trip === TRIP_HOME ? [w.place, w.home] : [w.home, w.place];
  return { from: w.part === WALK_FROM_STOP ? -1 : origin, to: w.part === WALK_TO_STOP ? -1 : destination };
}

/** A walk in the view asked about, with what has been worked out of it. Its `shows` goes by the straight line between its ends. */
interface Source extends Walk, CrowdSource {
  from: WalkEnd;
  to: WalkEnd;
}

export function createWalkers(host: WalkersHost, seed = 1069): Walkers {
  /** The roads being crossed or waited at, by segment and end, as of the last frame. */
  let crossings = new Map<number, FootCrossing>();
  const finder = new WalkFinder();
  const junctions = junctionCache();
  let drawList: WalkerDraw[] = [];
  const crossingKey = (c: Crossing): number => c.from * 2 + (host.state()?.roads.segB[c.from] === c.node ? 1 : 0);

  /** Where building `id`'s lot meets the sidewalk, or null when it is gone. */
  function doorOf(net: RoadNet, id: number): WalkEnd | null {
    const b = host.building(id);
    return b && walkable(net, b.firstSeg) ? doorstepOf(net, b) : null;
  }

  /** The sources of `walks`: those whose ends stand and that may pass within the view at (x, z). */
  function sourcesOf(net: RoadNet, walks: readonly Walk[], each: number, share: number, period: number, x: number, z: number): Source[] {
    const doors = new Map<number, WalkEnd | null>();
    const door = (id: number): WalkEnd | null => {
      if (!doors.has(id)) doors.set(id, doorOf(net, id));
      return doors.get(id) ?? null;
    };
    const stop = (id: number): WalkEnd | null => {
      const s = host.stop(id);
      // Either side of the road: a bus calls at the stop both ways.
      return s && walkable(net, s.seg) ? { seg: s.seg, side: s.side ?? 0, along: s.along, ...(s.door ? { door: s.door } : {}) } : null;
    };
    const out: Source[] = [];
    const detour = TRAFFIC_BALANCE.modes.detourFactor.value;
    for (const w of walks) {
      const ends = walkEnds(w);
      const from = ends.from < 0 ? stop(w.stop) : door(ends.from);
      const to = ends.to < 0 ? stop(w.stop) : door(ends.to);
      if (!from || !to) continue;
      const [a, b] = [segPath(net, from.seg).point(from.along), segPath(net, to.seg).point(to.along)];
      const straight = Math.hypot(b.x - a.x, b.z - a.z);
      // A way that goes no further round than the sim reckons stays within this of the middle.
      if (Math.hypot((a.x + b.x) / 2 - x, (a.z + b.z) / 2 - z) > WALKERS.viewRadius + (straight * detour) / 2 + WALKERS.leaveMargin) continue;
      out.push({ ...w, from, to, shows: each * Math.min(1, (share * (Math.max(straight * detour, 10) / WALKING_SPEED)) / periodSeconds(period)) });
    }
    return out;
  }

  const crowd = createCrowd<Source, WalkRoute, Walker>(
    {
      firstId: WALKER_IDS,
      counts: WALKER_COUNTS,
      config: WALKERS,
      state: () => host.state(),
      terrain: () => host.terrain(),
      async ask(x, z, period, share) {
        const { result } = await host.zoneWalks(zonesNear(x, z, WALKERS.viewRadius), period, WALKERS.picks);
        const state = host.state();
        return result.ok && state ? { people: result.people, sources: sourcesOf(state.roads, walksOf(result), result.each, share, period, x, z) } : null;
      },
      stands(s) {
        const { from, to } = walkEnds(s);
        return (from < 0 || host.building(from) !== null) && (to < 0 || host.building(to) !== null) && (s.stop < 0 || host.stop(s.stop) !== null);
      },
      route: (net, s) => finder.find(net, s.from, s.to),
      roughly: (net, _, route, share) => roughlyAt(net, route, share),
      path: (net, terrain, s, route, random) =>
        walkPath(net, terrain, route, s.from, s.to, {
          junction: (node) => junctions.at(net, node),
          across: random(),
          speed: WALKING_SPEED * WALKERS.timeScale,
          narrow: (seg) => host.stopsOn(seg).flatMap((p) => p.stands),
        }),
      make({ pop, size, trip, home, place, part, stop }, path, metres, id, random) {
        // No one comes in on the road itself, where a car may be: they start short of the kerb, not all on one spot.
        const on = path.crossings.find((c) => metres > c.entry - GIVE_WAY.kerb && metres < c.exit);
        if (on) metres = Math.max(0, on.entry - GIVE_WAY.kerb - random() * GIVE_WAY.spacing * GIVE_WAY.deep);
        return { pop, size, trip, home, place, part, stop, id, path, seconds: secondsAt(path, metres), pace: 1 + (random() * 2 - 1) * WALKERS.paceSpread, look: Math.floor(random() * 0x7fffffff), at: { x: 0, y: 0, z: 0, heading: 0, seg: -1 }, waiting: -1, stands: false };
      },
      move(list, moved) {
        crossings = walkOn(list, moved, { cars: host.cars?.() ?? [], buses: host.buses?.() ?? [], light: host.light, keyOf: crossingKey });
      },
      forget() {
        finder.clear();
        crossings = new Map();
        junctions.clear();
      },
    },
    seed,
  );

  return {
    ...crowd,
    walkers: () => crowd.list(),
    walker: (id) => crowd.get(id),
    crossings: () => (crowd.list().length > 0 ? [...crossings.values()] : []),
    setPeriod(period) {
      crowd.setPeriod(period);
      crossings = new Map();
    },
    draws() {
      drawList = crowd.list().map((w) => ({ x: w.at.x, y: w.at.y, z: w.at.z, heading: w.at.heading, pose: w.stands ? 1 : Math.floor(distanceAt(w.path, w.seconds) / (WALKERS.step / 2)) % 2, look: w.look }));
      return drawList;
    },
    pickAt: (sx, sy, project) => pickFigure(crowd.list(), WALKERS.height, WALKERS.pickPixels, sx, sy, project),
    report() {
      const { trips, ...rest } = crowd.report();
      return { ...rest, walks: trips };
    },
  };
}
