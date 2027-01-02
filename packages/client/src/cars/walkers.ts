// The people on foot on screen (M6-15, PRD "Pedestrians"). The sim says who
// walks in and out of the traffic zones in view (`zoneWalks`), each on a
// trip a pop makes: all the way on foot, or between a building and the bus
// stop at one end of a trip by bus. They are the client's, as the cars are:
// the sim moves none, two players need not see one at the same spot, and
// nothing here writes state or sends a command (CLAUDE.md rules 2 and 8).
//
// How many: a trip's people set out evenly through the period and each is
// out for as long as the walk takes, so the people out at once are the
// trip's people times its seconds over the period's. That is few: the sim
// counts commutes and trips to the shops and none of a day's other walks.
// So the preset draws each for `share` times as long, though never more
// people than are on the trip, up to its cap. A new view fills by drawing that many
// people from the walks, each by how many it shows at once and at a point
// anywhere along its way, and keeping those whose point is in view. So a
// street has as many as walk along it, and a shop street or a bus stop,
// where many walks start and end, more than a row of houses. After that one
// comes in for each that arrives or leaves the view, from its own door, or
// where its way comes into view.
//
// Someone on a trip by bus (M6-18) waits at the stop, facing the road, until
// a drawn bus of their line stands there going their way, and is hidden once
// aboard. The one the player follows, or whose card is open, rides on: they
// are where their bus is until it stands at the stop they leave at, and then
// walk to another line's stop or to where they are going. Anyone else is
// taken off as they board. Which buses they ride is bus-rides.ts's to say.
//
// A way is found once for each walk (walk-path.ts), a few milliseconds of a
// frame at most, and forgotten when the roads change.

import { NO_PLACE, TRAFFIC_BALANCE, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, TRIP_HOME, WALK_ZONES_LIMIT, type BuildingInfo, type StopState, type Terrain, type TrafficState, type TripQueryRefusal, type ZoneWalks } from "@city-council/sim";
import { zoomBand } from "../camera/zoom-band";
import { distanceAt, placeAt, secondsAt, type CarPath, type CarPlace, type Crossing } from "../render/car-path";
import { BUS_STOPS, CARS, GIVE_WAY, WALKERS, WALKER_COUNTS, type Preset } from "../render/config";
import { junctionAt, liveRoadSegment, segPath, type Junction, type RoadNet } from "../render/road-geometry";
import type { WalkerDraw } from "../render/walker-meshes";
import type { ReadonlyDeep } from "../protocol/mirror";
import { legsOf, walksToChange, type BusRides, type RideOn } from "./bus-rides";
import type { Bus } from "./buses";
import { walkOn, type BusOnWay, type FootCrossing } from "./give-way";
import { generator } from "./pick";
import { frontageOf, periodSeconds, segShape, type Car } from "./traffic-cars";
import { WALKING_SPEED, WalkFinder, roughlyAt, walkPath, walkable, type Narrow, type Side, type WalkEnd, type WalkRoute } from "./walk-path";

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
export interface WalkersState {
  roads: RoadNet;
  traffic: ReadonlyDeep<Pick<TrafficState, "periodFrom">>;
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
  /** The lines and their buses, for those who ride them (M6-18). Left out, a rider's walk ends at the stop. */
  transit?: Transit;
  /** The light a road has at a junction `ahead` seconds from now, or null where there are none. */
  light?(node: number, seg: number, ahead: number): "green" | "amber" | "red" | null;
}

/** What a rider needs of the lines and the buses on screen (bus-rides.ts, buses.ts). */
export interface Transit {
  rides: BusRides;
  /** The buses drawn, and bus `id` of them. */
  buses(): readonly Bus[];
  bus(id: number): Bus | null;
  runs(id: number): boolean;
  next(line: number, hop: number): number | null;
}

export interface WalkersView {
  /** Camera height over the ground below it, metres. */
  height: number;
  /** The ground point the camera looks at. */
  x: number;
  z: number;
  /** The camera's pose as a key: any move changes it. */
  pose: string;
  preset: Preset;
  running: boolean;
  /** Seconds the motion clock moved this frame. */
  clock: number;
  frozen: boolean;
}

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
  /** For a trip by bus, the stop it boards at first and the one it leaves at last, or -1. */
  board: number;
  leave: number;
}

/** What a rider is doing (M6-18). Someone on foot all the way is always on `walk`. */
export type Stage = "walk" | "wait" | "ride";

/** A person on screen. */
export interface Walker extends Walk {
  id: number;
  path: CarPath;
  /** Seconds along `path`, whose times are at the pace drawn. */
  seconds: number;
  /** Their own pace, about 1. */
  pace: number;
  /** A whole number their clothes, skin and height come from. */
  look: number;
  at: CarPlace;
  /** Their place among those waiting at the kerb, 0 the nearest it, or -1 while they walk. */
  waiting: number;
  /** Whether they stand, at the kerb, part way over or at a stop. */
  stands: boolean;
  /** Walking, at a stop or aboard a bus, where `at` is the bus. */
  stage: Stage;
  /** The buses still to ride, the one waited for or ridden first. */
  rides: readonly RideOn[];
  /** Which leg of the trip they are on, from 1, and how many it has: waiting is part of the ride. */
  leg: number;
  legs: number;
  /** The bus they are aboard, or -1. */
  bus: number;
  /** Counts the times they boarded or left a bus. */
  moves: number;
}

/** Walkers' ids start here, so they never meet a car's. */
export const WALKER_IDS = 1_000_000_000;

export interface WalkersReport {
  asking: boolean;
  asks: number;
  /** Whether the view asked about last has all its people. */
  filled: boolean;
  /** People kept in view, and walks the sim gave that may pass it. */
  target: number;
  walks: number;
  /** People on all the trips with an end in the zones asked about, in the period. */
  people: number;
  followed: number | null;
}

export interface Walkers {
  /** Moves everyone on, and asks and fills the view as it needs. `elapsed` is the frame's real seconds. */
  update(elapsed: number, view: WalkersView): void;
  walkers(): readonly Walker[];
  /** The roads being crossed or waited at on foot, for the cars (#1119). */
  crossings(): readonly FootCrossing[];
  walker(id: number): Walker | null;
  draws(): readonly WalkerDraw[];
  /** The one drawn nearest screen point (sx, sy), within `WALKERS.pickPixels` of the figure, or null. */
  pickAt(sx: number, sy: number, project: (x: number, y: number, z: number) => { x: number; y: number } | null): Walker | null;
  follow(id: number | null): void;
  followed(): number | null;
  /** Keeps `id` walking wherever the camera goes, or none. */
  keep(id: number | null): void;
  /** The bus the followed or kept one rides or waits for, to draw whatever the preset's cap, or null. */
  busWanted(): number | null;
  /** The followed or kept one that arrived since the last call, or null. */
  takeArrived(): Walker | null;
  setPeriod(period: number): void;
  roadsChanged(): void;
  /** A new city was loaded. */
  reset(): void;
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
    if (board < 0 && leave < 0) out.push({ ...of, part: WALK_ALL, stop: -1, board, leave });
    if (board >= 0) out.push({ ...of, part: WALK_TO_STOP, stop: board, board, leave });
    if (leave >= 0) out.push({ ...of, part: WALK_FROM_STOP, stop: leave, board, leave });
  }
  return out;
}

/** The building a walk starts from, or -1 where it starts at a stop, and the one it ends at. */
export function walkEnds(w: Pick<Walk, "trip" | "home" | "place" | "part">): { from: number; to: number } {
  const [origin, destination] = w.trip === TRIP_HOME ? [w.place, w.home] : [w.home, w.place];
  return { from: w.part === WALK_FROM_STOP ? -1 : origin, to: w.part === WALK_TO_STOP ? -1 : destination };
}

/** A walk in the view asked about, with what has been worked out of it. */
interface Source extends Walk {
  from: WalkEnd;
  to: WalkEnd;
  /** People it shows at once: those it has out by the straight line between its ends, `share` times over, and no more than are on it. */
  shows: number;
  /** The buses the whole trip rides, once looked for, and the lines they were worked out on (`BusRides.version`). */
  rides?: readonly RideOn[];
  planned?: number;
  /** Its ends at the side of the road the bus calls at, which `route` runs between. */
  ends?: { from: WalkEnd; to: WalkEnd };
  /** Undefined until looked for, null where no sidewalks join its ends. */
  route?: WalkRoute | null;
}

/** Someone's place at a side of a stop: the stop and side as a key, their place from the front door, and the heading that faces the road there. */
interface QueuePlace {
  key: number;
  place: number;
  facing: number;
}

export function createWalkers(host: WalkersHost, seed = 1069): Walkers {
  let random = generator(seed);
  let period: number = CARS.period;
  let list: Walker[] = [];
  let nextId = WALKER_IDS;
  let drawList: WalkerDraw[] = [];
  /** The roads being crossed or waited at, by segment and end, as of the last frame. */
  let crossings = new Map<number, FootCrossing>();
  const finder = new WalkFinder();
  const junctions = new Map<number, Junction | null>();
  /** By walker, the shapes of the roads its path was laid out on. */
  const shapes = new WeakMap<Walker, Map<number, string>>();
  /** By walker, for one on the way to a stop or waiting at it: the stop and side, as a key, their place from the front door, and the way to face there. */
  const places = new WeakMap<Walker, QueuePlace>();
  /** By rider, the lines as their buses were last worked out on (`BusRides.version`). */
  const plannedOn = new WeakMap<Walker, number>();
  /** Riders on the way to a stop no bus takes them on from any more, and those whose bus calls at the other side of the road now. */
  const lost = new WeakSet<Walker>();
  const wrongSide = new WeakSet<Walker>();

  let sources: Source[] = [];
  /** The running sum of `shows` over `sources`. */
  let sums = new Float64Array(0);
  let people = 0;
  let target = 0;
  /** People still to draw for the view, and those of them found in it so far. `placing` puts them on screen as they are found; if not, only their number is wanted. */
  let toDraw = 0;
  let found = 0;
  let placing = false;
  /** Of the people found for this view, how many of each pop, so their number is one the cap on a pop allows. */
  const foundOf = new Map<number, number>();
  /** The middle of the view last filled, whose people stay on when the camera moves on a little, or null: the next fill starts afresh. */
  let covered: { x: number; z: number } | null = null;
  /** The view filled before that one. No one is placed inside it: its own people walk on there. */
  let before: { x: number; z: number } | null = null;

  let generation = 0;
  let asking = false;
  let answered = false;
  let asks = 0;
  let askedAt: { x: number; z: number } | null = null;
  let askedPreset: Preset | null = null;
  let askedLanding = -2;
  let sinceAsked = 0;
  let still = 0;
  let lastPose = "";

  let followedId: number | null = null;
  let keptId: number | null = null;
  let arrived: Walker | null = null;
  let current: WalkersView | null = null;
  /** Whether `view` is another than the one last asked about. */
  const isNew = (view: WalkersView): boolean => askedAt === null || askedPreset !== view.preset || Math.hypot(view.x - askedAt.x, view.z - askedAt.z) > WALKERS.askAgainMetres;
  const held = (id: number): boolean => id === followedId || id === keptId;

  const junctionOf = (net: RoadNet, node: number): Junction | null => {
    if (!junctions.has(node)) junctions.set(node, junctionAt(net, node));
    return junctions.get(node) ?? null;
  };

  /** Where building `id`'s lot meets the sidewalk, or null when it is gone. */
  function doorOf(net: RoadNet, id: number): WalkEnd | null {
    const b = host.building(id);
    const door = frontageOf(b);
    if (!b || !door || !walkable(net, b.firstSeg)) return null;
    const f = segPath(net, b.firstSeg);
    // The nearest point of its road: every few metres, then closer in round the best.
    let along = 0;
    let best = Infinity;
    const look = (s: number): void => {
      const p = f.point(s);
      const d = (p.x - door.x) ** 2 + (p.z - door.z) ** 2;
      if (d < best) {
        best = d;
        along = s;
      }
    };
    for (let s = 0; s <= f.length; s += 4) look(s);
    look(f.length);
    for (const step of [1, 0.25]) {
      const middle = along;
      for (let k = -4; k <= 4; k++) look(Math.max(0, Math.min(f.length, middle + k * step)));
    }
    const c = f.frame(along);
    return { seg: b.firstSeg, side: (door.x - c.x) * c.nx + (door.z - c.z) * c.nz >= 0 ? 1 : -1, along, door };
  }

  /** Metres along the road that place `place` at a stop drawn at `along` is, on the side the buses call at: 0 at the sign, where the front door is. */
  function queueAt(net: RoadNet, seg: number, along: number, side: Side, place: number): number {
    const front = BUS_STOPS.shelter.long / 2 + BUS_STOPS.sign.ahead;
    const length = net.segLength[seg] ?? 0;
    return Math.max(Math.min(1, length / 2), Math.min(Math.max(length - 1, length / 2), along + side * (front - place * WALKERS.queue.spacing)));
  }
  const queueKey = (stop: number, side: Side | 0): number => stop * 3 + side + 1;
  /** The first place at the stop no one has, whether they wait or are on their way; past the last, one of those at random. */
  function freePlace(key: number): number {
    const taken = new Set<number>();
    for (const w of list) {
      const p = places.get(w);
      if (p?.key === key && w.stage !== "ride") taken.add(p.place);
    }
    for (let k = 0; k < WALKERS.queue.most; k++) if (!taken.has(k)) return k;
    return Math.floor(random() * WALKERS.queue.most);
  }

  /** The sources of `walks`: those whose ends stand and that may pass within the view at (x, z). */
  function sourcesOf(net: RoadNet, walks: readonly Walk[], each: number, share: number, x: number, z: number): Source[] {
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

  async function ask(x: number, z: number, preset: Preset, landing: number, fresh: boolean): Promise<void> {
    const gen = ++generation;
    asking = true;
    askedAt = { x, z };
    askedPreset = preset;
    askedLanding = landing;
    sinceAsked = 0;
    const answer = await within(host.zoneWalks(zonesNear(x, z, WALKERS.viewRadius), period, WALKERS.picks));
    if (gen !== generation) return;
    asking = false;
    const state = host.state();
    if (!answer?.result.ok || !state) {
      // Asked again once the camera has stood still as long again.
      askedAt = null;
      still = 0;
      return;
    }
    asks++;
    answered = true;
    const result = answer.result;
    sources = sourcesOf(state.roads, walksOf(result), result.each, WALKER_COUNTS[preset].share, x, z);
    sums = new Float64Array(sources.length);
    let sum = 0;
    sources.forEach((s, i) => (sums[i] = sum += s.shows));
    people = result.people;
    // A fill cut short is made again whole.
    const cut = placing && toDraw > 0;
    // A part of a person is one by chance, so a quiet view is not always empty.
    toDraw = Math.floor(sum) + (random() < sum % 1 ? 1 : 0);
    found = 0;
    foundOf.clear();
    placing = fresh || cut;
    if (!placing) return;
    // The people of the last view stay where the two overlap, unless it was not filled whole or for this preset.
    if (cut || !covered) {
      covered = null;
      list = list.filter((w) => held(w.id));
    }
    before = covered;
    covered = { x, z };
  }

  /** `answer`, or null when the sim has not answered in time, so a lost answer does not stop the asking. */
  function within<T>(answer: Promise<T>): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), WALKERS.answerSeconds * 1000);
      void answer.then((a) => {
        clearTimeout(timer);
        resolve(a);
      });
    });
  }

  /** Whether the buildings and the stop at a walk's ends are still there: one may have gone since the answer. */
  function stands(s: Source): boolean {
    const { from, to } = walkEnds(s);
    return (from < 0 || host.building(from) !== null) && (to < 0 || host.building(to) !== null) && (s.stop < 0 || host.stop(s.stop) !== null);
  }

  function routeOf(net: RoadNet, s: Source): WalkRoute | null {
    const rides = host.transit?.rides;
    const version = s.board >= 0 && rides ? rides.version() : 0;
    if (s.route !== undefined && s.planned === version) return s.route;
    const had = (s.rides?.length ?? 0) > 0;
    const way = s.board >= 0 ? (rides?.between(s.board, s.leave) ?? []) : [];
    // A way that sets out from another stop is not the one the sim counted them on.
    s.rides = way[0]?.board === s.board ? way : [];
    s.planned = version;
    const [first, last] = [s.rides[0], s.rides[s.rides.length - 1]];
    // No one sets out for a bus that has stopped running.
    if (had && !first) return (s.route = null);
    // To the side the bus calls at, or from it. Where the sidewalks do not lead there, from whichever side they do.
    const any = { from: s.from, to: s.to };
    s.ends = any;
    if (first && last) {
      if (s.part === WALK_TO_STOP) s.ends = { from: s.from, to: { ...s.to, side: first.boardSide } };
      else s.ends = { from: { ...s.from, side: last.leaveSide, along: queueAt(net, s.from.seg, s.from.along, last.leaveSide, 0) }, to: s.to };
    }
    s.route = finder.find(net, s.ends.from, s.ends.to);
    if (!s.route && first) {
      s.ends = any;
      s.route = finder.find(net, any.from, any.to);
    }
    return s.route;
  }

  function layOut(net: RoadNet, terrain: Terrain, route: WalkRoute, from: WalkEnd, to: WalkEnd): CarPath {
    return walkPath(net, terrain, route, from, to, {
      junction: (node) => junctionOf(net, node),
      across: random(),
      speed: WALKING_SPEED * WALKERS.timeScale,
      narrow: (seg) => host.stopsOn(seg).flatMap((p) => p.stands),
    });
  }

  /** `route` to where someone at the stop `to` stands waits: at a place of their own there. */
  function toQueue(net: RoadNet, route: WalkRoute, to: WalkEnd, stop: number): { route: WalkRoute; at: QueuePlace } {
    const last = route.steps[route.steps.length - 1];
    const side = last?.side ?? 1;
    const key = queueKey(stop, side);
    const place = freePlace(key);
    const along = queueAt(net, to.seg, to.along, side, place);
    const steps = last?.kind === "along" ? [...route.steps.slice(0, -1), { ...last, to: along }] : route.steps;
    const c = segPath(net, to.seg).frame(along);
    return { route: { ...route, steps }, at: { key, place, facing: Math.atan2(-c.nz * side, -c.nx * side) } };
  }

  /** The path of a walk, and the place at the stop it ends at if it ends at one. */
  function pathOf(net: RoadNet, terrain: Terrain, s: Source, route: WalkRoute): { path: CarPath; at: QueuePlace | null } {
    const { from, to } = s.ends ?? s;
    if (s.part !== WALK_TO_STOP || !s.rides?.length) return { path: layOut(net, terrain, route, from, to), at: null };
    const queued = toQueue(net, route, to, s.stop);
    return { path: layOut(net, terrain, queued.route, from, to), at: queued.at };
  }

  /** Keeps the shapes of the roads `w`'s path is laid out on. */
  function shapeOf(net: RoadNet, w: Walker): void {
    const shaped = new Map<number, string>();
    for (const seg of w.path.seg) if (!shaped.has(seg)) shaped.set(seg, segShape(net, seg) ?? "");
    shapes.set(w, shaped);
  }

  function add(net: RoadNet, s: Source, { path, at }: ReturnType<typeof pathOf>, metres: number): void {
    const { pop, size, trip, home, place, part, stop, board, leave } = s;
    const all = s.rides ?? [];
    const legs = all.length > 0 ? legsOf(all) : part === WALK_ALL ? 1 : 0;
    // No one comes in on the road itself, where a car may be: they start short of the kerb, not all on one spot.
    const on = path.crossings.find((c) => metres > c.entry - GIVE_WAY.kerb && metres < c.exit);
    if (on) metres = Math.max(0, on.entry - GIVE_WAY.kerb - random() * GIVE_WAY.spacing * GIVE_WAY.deep);
    const w: Walker = {
      pop, size, trip, home, place, part, stop, board, leave,
      id: nextId++,
      path,
      seconds: secondsAt(path, metres),
      pace: 1 + (random() * 2 - 1) * WALKERS.paceSpread,
      look: Math.floor(random() * 0x7fffffff),
      at: { x: 0, y: 0, z: 0, heading: 0, seg: -1 },
      waiting: -1,
      stands: false,
      stage: "walk",
      rides: part === WALK_TO_STOP ? all : [],
      leg: part === WALK_FROM_STOP ? legs : 1,
      legs,
      bus: -1,
      moves: 0,
    };
    placeAt(path, w.seconds, w.at);
    shapeOf(net, w);
    if (at) places.set(w, at);
    if (s.planned !== undefined) plannedOn.set(w, s.planned);
    list.push(w);
  }

  /** Works out again the buses `w` has still to ride, where the lines have changed since. False when there is none any more. */
  function planAgain(w: Walker, transit: Transit): boolean {
    const now = transit.rides.version();
    if (w.rides.length === 0 || plannedOn.get(w) === now) return true;
    plannedOn.set(w, now);
    const ride = w.rides[0] as RideOn;
    if (w.stage === "ride") {
      const last = transit.rides.hopTo(ride.line, transit.bus(w.bus)?.hop ?? ride.last, ride.leave);
      if (last < 0) return false;
      // On from the stop they change at, and where no bus goes from there now, any other way from where they get off.
      const next = w.rides[1];
      let on: readonly RideOn[] = next ? transit.rides.between(next.board, w.leave) : [];
      if (next && on[0]?.board !== next.board) on = transit.rides.between(ride.leave, w.leave);
      if (next && on.length === 0) return false;
      w.rides = [{ ...ride, last, leaveSide: transit.rides.sideAt(ride.line, last) }, ...on];
    } else {
      const way = transit.rides.between(ride.board, w.leave);
      w.rides = way[0]?.board === ride.board ? way : [];
      const first = w.rides[0];
      if (!first) {
        lost.add(w);
        return false;
      }
      if (first.boardSide !== ride.boardSide) wrongSide.add(w);
    }
    w.legs = w.leg - 1 + legsOf(w.rides) - (w.stage === "walk" ? 0 : 1);
    return true;
  }

  /** What became of someone this frame: still on their way, there, or taken off short of it. */
  type Fate = "on" | "arrived" | "gone";

  /** Takes a rider through the stop and the bus (M6-18), and tells who has come to the end of their way. */
  function rideOn(net: RoadNet, terrain: Terrain, w: Walker): Fate {
    const transit = host.transit;
    const goes = transit ? planAgain(w, transit) : true;
    if (w.stage === "walk") {
      // One whose bus is no more still walks to the stop, and that is as far as they get.
      if (w.seconds < w.path.duration) return "on";
      if (lost.has(w)) return "gone";
      if (wrongSide.has(w) && goOver(net, terrain, w)) return "on";
      const at = places.get(w);
      if (!transit || w.rides.length === 0 || !at) return "arrived";
      if (!held(w.id) && list.filter((o) => o.stage === "wait" && places.get(o)?.key === at.key).length >= WALKERS.queue.most) return "arrived";
      w.stage = "wait";
      w.stands = true;
      w.leg++;
      // Boards from the next frame on, even if their bus stands there.
      return "on";
    }
    if (!transit || !goes) return "gone";
    const ride = w.rides[0];
    if (!ride) return "gone";
    if (w.stage === "wait") {
      if (wrongSide.has(w) && goOver(net, terrain, w)) {
        w.stage = "walk";
        w.leg--;
        return "on";
      }
      w.stands = true;
      const bus = transit.buses().find((b) => b.line === ride.line && b.standing && b.hop === ride.before);
      if (!bus) return "on";
      // No one else's ride is drawn, so they go with the bus.
      if (!held(w.id)) return "gone";
      w.stage = "ride";
      w.bus = bus.id;
      w.moves++;
      return "on";
    }
    const bus = transit.bus(w.bus);
    // Past a road changed since the landing a bus is not drawn, and its rider waits out of sight with it.
    if (!bus) return transit.runs(w.bus) ? "on" : "gone";
    return bus.standing && bus.hop === ride.last ? getOff(net, terrain, w, ride) : "on";
  }

  /** Sends someone at a stop over to its other side, where their bus calls since the lines changed. False where no sidewalk leads there. */
  function goOver(net: RoadNet, terrain: Terrain, w: Walker): boolean {
    wrongSide.delete(w);
    const ride = w.rides[0];
    const here = ride && host.stop(ride.board);
    if (!here) return false;
    const side: Side = ride.boardSide;
    const to: WalkEnd = { seg: here.seg, side, along: here.along };
    const from: WalkEnd = { seg: here.seg, side: side > 0 ? -1 : 1, along: here.along, door: { x: w.at.x, z: w.at.z } };
    const route = finder.find(net, from, to);
    if (!route) return false;
    const queued = toQueue(net, route, to, ride.board);
    places.set(w, queued.at);
    w.path = layOut(net, terrain, queued.route, from, to);
    w.seconds = 0;
    w.stands = false;
    shapeOf(net, w);
    return true;
  }

  /** Puts `w` on the sidewalk by the front door of the bus that brought them, on the way to the next one or to where they are going. */
  function getOff(net: RoadNet, terrain: Terrain, w: Walker, ride: RideOn): Fate {
    const next = w.rides[1];
    const here = host.stop(ride.leave);
    const there = next ? host.stop(next.board) : null;
    const building = walkEnds({ ...w, part: WALK_FROM_STOP }).to;
    const to: WalkEnd | null = next ? there && { seg: there.seg, side: next.boardSide, along: there.along } : doorOf(net, building);
    if (!here || !to) return "gone";
    const from: WalkEnd = { seg: here.seg, side: ride.leaveSide, along: queueAt(net, here.seg, here.along, ride.leaveSide, 0) };
    let route = finder.find(net, from, to) ?? finder.find(net, from, { ...to, side: 0 });
    if (!route) return "gone";
    places.delete(w);
    if (next) {
      const queued = toQueue(net, route, to, next.board);
      route = queued.route;
      places.set(w, queued.at);
    }
    w.path = layOut(net, terrain, route, from, to);
    w.seconds = 0;
    w.stage = "walk";
    w.stands = false;
    w.bus = -1;
    w.moves++;
    w.rides = w.rides.slice(1);
    w.part = next ? WALK_TO_STOP : WALK_FROM_STOP;
    w.stop = next ? next.board : ride.leave;
    // A change at the same side of the same stop is no walk of its own.
    if (!next || walksToChange(ride, next)) w.leg++;
    shapeOf(net, w);
    return "on";
  }

  /** Where `w` is now: along their path, at the stop facing the road, or where their bus is. */
  function putInPlace(net: RoadNet, w: Walker): void {
    if (w.stage === "ride") {
      const bus = host.transit?.bus(w.bus);
      if (bus) Object.assign(w.at, { x: bus.x, y: bus.y, z: bus.z, heading: bus.heading, seg: bus.seg });
      return;
    }
    placeAt(w.path, w.seconds, w.at);
    if (w.stage === "wait") w.at.heading = places.get(w)?.facing ?? w.at.heading;
  }

  const shownOf = (pop: number): number => {
    let n = 0;
    for (const w of list) if (w.pop === pop) n++;
    return n;
  };

  /** Draws one of the people out at once, anywhere along a walk, and puts it on screen if that is in view. */
  function drawOne(net: RoadNet, terrain: Terrain, view: WalkersView): void {
    const r = random() * (sums[sums.length - 1] ?? 0);
    let lo = 0;
    let hi = sums.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((sums[mid] ?? 0) <= r) lo = mid + 1;
      else hi = mid;
    }
    const s = sources[lo];
    const n = s ? (foundOf.get(s.pop) ?? 0) : 0;
    if (!s || n >= WALKERS.mostPerPop || !stands(s)) return;
    const route = routeOf(net, s);
    if (!route) return;
    const share = random();
    const about = roughlyAt(net, route, share);
    if (Math.hypot(about.x - view.x, about.z - view.z) > WALKERS.viewRadius + WALKERS.leaveMargin) return;
    const way = pathOf(net, terrain, s, route);
    const { path } = way;
    const metres = share * path.length;
    placeAt(path, secondsAt(path, metres), spot);
    if (Math.hypot(spot.x - view.x, spot.z - view.z) > WALKERS.viewRadius) return;
    found++;
    foundOf.set(s.pop, n + 1);
    if (!placing || (before && Math.hypot(spot.x - before.x, spot.z - before.z) <= WALKERS.viewRadius) || shownOf(s.pop) >= WALKERS.mostPerPop) return;
    add(net, s, way, metres);
  }
  const crossingKey = (c: Crossing): number => c.from * 2 + (host.state()?.roads.segB[c.from] === c.node ? 1 : 0);
  const spot: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };

  /** Brings one more in: from its own door or stop when that is in view, or where its way comes into it. False when the walk tried gives none. */
  function comeIn(net: RoadNet, terrain: Terrain, view: WalkersView): boolean {
    const i = Math.floor(random() * sources.length);
    const s = sources[i];
    if (!s || shownOf(s.pop) >= WALKERS.mostPerPop) return false;
    const route = stands(s) ? routeOf(net, s) : null;
    const way = route ? pathOf(net, terrain, s, route) : null;
    const path = way?.path;
    let enters = -1;
    for (let k = 0; path && k + 1 < path.x.length && enters < 0; k++) {
      if (Math.hypot((path.x[k] ?? 0) - view.x, (path.z[k] ?? 0) - view.z) <= WALKERS.viewRadius) enters = path.dist[k] ?? 0;
    }
    if (!way || enters < 0) {
      // Not in this view: not tried again until the next answer.
      sources.splice(i, 1);
      let sum = 0;
      sums = Float64Array.from(sources, (q) => (sum += q.shows));
      return false;
    }
    add(net, s, way, enters);
    return true;
  }

  /** Whether the roads walker `w` has still to walk are as its path was laid out on. */
  function onRoadsAsBuilt(net: RoadNet, w: Walker): boolean {
    const shaped = shapes.get(w);
    const d = distanceAt(w.path, w.seconds);
    const { dist, seg } = w.path;
    const checked = new Set<number>();
    for (let i = seg.length - 1; i >= 0 && (dist[i] ?? 0) >= d; i--) {
      const s = seg[i] ?? -1;
      if (checked.has(s)) continue;
      checked.add(s);
      if (!liveRoadSegment(net, s) || segShape(net, s) !== shaped?.get(s)) return false;
    }
    return true;
  }

  function leave(w: Walker): void {
    if (!held(w.id)) return;
    arrived = w;
    if (w.id === followedId) followedId = null;
    if (w.id === keptId) keptId = null;
  }

  /** Taken off short of where they were going: followed no more, and not as one who arrived. */
  function letGo(w: Walker): void {
    if (w.id === followedId) followedId = null;
    if (w.id === keptId) keptId = null;
  }

  function forgetView(): void {
    generation++;
    asking = false;
    answered = false;
    askedAt = null;
    covered = null;
    placing = false;
    sources = [];
    sums = new Float64Array(0);
    toDraw = 0;
    target = 0;
    people = 0;
  }

  return {
    update(elapsed, view) {
      const state = host.state();
      const terrain = host.terrain();
      if (!state || !terrain) return;
      const net = state.roads;
      const moved = Math.min(view.clock, CARS.mostSecondsPerFrame);
      const out = WALKERS.viewRadius + WALKERS.leaveMargin;
      const { most } = WALKER_COUNTS[view.preset];
      current = view;
      // Until the new view is asked about, the last one's people are kept, in case the camera goes back to it.
      const near = (w: Walker, at: { x: number; z: number } | null): boolean => at !== null && Math.hypot(w.at.x - at.x, w.at.z - at.z) <= out;
      const shown = most > 0 && zoomBand(view.height) === "street";
      if (view.running && moved > 0) crossings = walkOn(list.filter((w) => w.stage === "walk"), moved, { cars: host.cars?.() ?? [], buses: host.buses?.() ?? [], light: host.light, keyOf: crossingKey });
      const moves = view.running && moved > 0;
      list = list.filter((w) => {
        const fate = moves ? rideOn(net, terrain, w) : "on";
        putInPlace(net, w);
        if (fate !== "on") {
          if (fate === "arrived") leave(w);
          else letGo(w);
          return false;
        }
        // The ride of one let go part way is no one's to see.
        if (w.stage === "ride" && !held(w.id)) return false;
        return held(w.id) || (shown && (near(w, view) || near(w, covered)));
      });
      if (!shown) {
        if (answered || asking) forgetView();
        still = 0;
        lastPose = view.pose;
        return;
      }

      const seconds = Math.min(elapsed, CARS.mostSecondsPerFrame);
      sinceAsked += seconds;
      still = view.pose === lastPose ? still + seconds : 0;
      lastPose = view.pose;
      // Nothing walks before the first landing: the walking shares and the bus trips are the assignment's.
      const landing = state.traffic.periodFrom[period] ?? -1;
      // Following someone moves the camera every frame, so it never settles: the street round them is asked about as they go.
      const settled = still >= WALKERS.settleSeconds || (followedId !== null && sinceAsked >= WALKERS.settleSeconds);
      if (!asking && settled && landing >= 0) {
        const fresh = isNew(view);
        if (askedPreset !== view.preset) covered = null;
        if (fresh || (landing !== askedLanding && sinceAsked >= WALKERS.askAgainSeconds)) void ask(view.x, view.z, view.preset, landing, fresh);
      }

      let tries = 0;
      const now = performance.now();
      const time = (): boolean => tries++ === 0 || (tries <= WALKERS.triesPerFrame && performance.now() - now < WALKERS.spawnBudgetMs);
      if (toDraw > 0) {
        while (toDraw > 0 && sums.length > 0 && found < most && time()) {
          drawOne(net, terrain, view);
          toDraw--;
        }
        if (toDraw === 0 || sums.length === 0 || found >= most) {
          toDraw = 0;
          target = Math.min(most, found);
        }
      } else if (!(view.frozen && moved <= 0) && view.running) {
        // Those waiting for a bus stand there besides the people who walk.
        const walking = list.reduce((n, w) => n + (w.stage === "walk" ? 1 : 0), 0);
        while (walking < target && list.length < most && sources.length > 0 && time()) if (comeIn(net, terrain, view)) break;
      }
      if (list.length > most) list = list.filter((w, i) => i < most || held(w.id));
    },
    walkers: () => list,
    crossings: () => (list.length > 0 ? [...crossings.values()] : []),
    walker: (id) => list.find((w) => w.id === id) ?? null,
    draws() {
      drawList = list.filter((w) => w.stage !== "ride").map((w) => ({ x: w.at.x, y: w.at.y, z: w.at.z, heading: w.at.heading, pose: w.stands ? 1 : Math.floor(distanceAt(w.path, w.seconds) / (WALKERS.step / 2)) % 2, look: w.look }));
      return drawList;
    },
    pickAt(sx, sy, project) {
      let best: Walker | null = null;
      let bestD: number = WALKERS.pickPixels;
      for (const w of list) {
        if (w.stage === "ride") continue;
        const a = project(w.at.x, w.at.y, w.at.z);
        const b = project(w.at.x, w.at.y + WALKERS.height, w.at.z);
        if (!a || !b) continue;
        // From the pointer to the line from feet to head.
        const [vx, vy] = [b.x - a.x, b.y - a.y];
        const l2 = vx * vx + vy * vy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((sx - a.x) * vx + (sy - a.y) * vy) / l2)) : 0;
        const d = Math.hypot(a.x + vx * t - sx, a.y + vy * t - sy);
        if (d < bestD) {
          best = w;
          bestD = d;
        }
      }
      return best;
    },
    follow(id) {
      // One taken off with its road since the last frame is still to be told of.
      if (arrived?.id !== id) arrived = null;
      followedId = id;
    },
    followed: () => followedId,
    keep(id) {
      keptId = id;
    },
    busWanted() {
      const w = list.find((o) => o.id === followedId) ?? list.find((o) => o.id === keptId);
      const ride = w?.rides[0];
      if (!w || !ride || w.stage === "walk") return null;
      return w.stage === "ride" ? w.bus : (host.transit?.next(ride.line, ride.before) ?? null);
    },
    takeArrived() {
      const a = arrived;
      arrived = null;
      return a;
    },
    setPeriod(next) {
      if (next === period) return;
      period = next;
      forgetView();
      crossings = new Map();
      list = list.filter((w) => held(w.id));
    },
    roadsChanged() {
      finder.clear();
      crossings = new Map();
      junctions.clear();
      const net = host.state()?.roads;
      if (!net) return;
      // A road edited may have moved the ends too: the walks left are given up, and the view is asked about again without emptying it.
      sources = [];
      sums = new Float64Array(0);
      // The fill it cuts short is asked for again as a new view.
      if (placing && toDraw > 0) {
        askedAt = null;
        covered = null;
      }
      toDraw = 0;
      askedLanding = -2;
      sinceAsked = Math.max(sinceAsked, WALKERS.askAgainSeconds - 2);
      list = list.filter((w) => {
        // Who waits or rides goes by what becomes of their line.
        if (w.stage !== "walk" || onRoadsAsBuilt(net, w)) return true;
        leave(w);
        return false;
      });
    },
    reset() {
      random = generator(seed);
      finder.clear();
      crossings = new Map();
      junctions.clear();
      forgetView();
      list = [];
      still = 0;
      followedId = null;
      keptId = null;
      arrived = null;
    },
    report: () => ({ asking, asks, filled: answered && !asking && toDraw === 0 && current !== null && !isNew(current), target, walks: sources.length, people, followed: followedId }),
  };
}
