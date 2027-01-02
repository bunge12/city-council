// The people the client draws out of those the sim says are out (M6-15 on
// foot, M6-16 by bike): asked about for the view, each on a way of their
// own, moved on, and taken off where they arrive or leave the view. Who
// they are, the way they take and how they move come from the kind
// (walkers.ts, cyclists.ts). They are the client's, as the cars are: the
// sim moves none, two players need not see one at the same spot, and
// nothing here writes state or sends a command (CLAUDE.md rules 2 and 8).
//
// How many: a trip's people set out evenly through the period and each is
// out for as long as the way takes, so the people out at once are the
// trip's people times its seconds over the period's. That is few, so the
// preset draws each for `share` times as long, though never more people
// than are on the trip, up to its cap. A new view fills by drawing that
// many people from the trips, each by how many it shows at once and at a
// point anywhere along its way, and keeping those whose point is in view.
// So a street has as many as pass along it. After that one comes in for
// each that arrives or leaves the view, from their own door, or where
// their way comes into view.
//
// A way is found once for each trip, a few milliseconds of a frame at
// most, and forgotten when the roads change.

import type { BuildingInfo, Terrain, TrafficState } from "@city-council/sim";
import { zoomBand } from "../camera/zoom-band";
import { distanceAt, placeAt, secondsAt, type CarPath, type CarPlace } from "../render/car-path";
import { CARS, type Preset } from "../render/config";
import { junctionAt, liveRoadSegment, segPath, type Junction, type RoadNet } from "../render/road-geometry";
import type { ReadonlyDeep } from "../protocol/mirror";
import { generator } from "./pick";
import { frontageOf, segShape } from "./traffic-cars";

/** The parts of the mirror's copy every crowd reads. */
export interface CrowdState {
  roads: RoadNet;
  traffic: ReadonlyDeep<Pick<TrafficState, "periodFrom">>;
}

export interface CrowdView {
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

/** One person on screen. */
export interface Member {
  id: number;
  pop: number;
  path: CarPath;
  /** Seconds along `path`, whose times are at the pace drawn. */
  seconds: number;
  at: CarPlace;
}

/** A trip in the view asked about. */
export interface CrowdSource {
  pop: number;
  /** People it shows at once: those it has out, `share` times over, and no more than are on it. */
  shows: number;
}

export interface CrowdAnswer<S> {
  /** People on all the trips asked about, in the period. */
  people: number;
  sources: S[];
}

/** What tells one crowd from another. `R` is a way as found, before it is laid out. */
export interface CrowdKind<S extends CrowdSource, R, M extends Member> {
  /** Ids start here, so they never meet another kind's. */
  firstId: number;
  counts: Readonly<Record<Preset, { share: number; most: number }>>;
  config: {
    /** Metres from the point the camera looks at that people are asked for and drawn within, and how far past it one goes before they are taken off. */
    viewRadius: number;
    leaveMargin: number;
    /** Real seconds the camera must hold still before the client asks, metres it moves before a settled view is asked about again, and real seconds at least between asking about one view as the city changes. */
    settleSeconds: number;
    askAgainMetres: number;
    askAgainSeconds: number;
    /** Seconds to wait for the sim's answer before asking again. */
    answerSeconds: number;
    /** Most figures one pop shows as at once. */
    mostPerPop: number;
    /** Milliseconds of a frame finding their ways may take, past the first, and the most tried in a frame. */
    spawnBudgetMs: number;
    triesPerFrame: number;
  };
  state(): CrowdState | null;
  terrain(): Terrain | null;
  /** The trips that may pass the view at (x, z) in `period`, or null where the sim has no answer. */
  ask(x: number, z: number, period: number, share: number): Promise<CrowdAnswer<S> | null>;
  /** Whether what a trip runs between still stands: one may have gone since the answer. */
  stands(source: S): boolean;
  /** Whether `share` of the way along may be in the view at (x, z), before the way is found: where finding one is dear. Yes if left out. */
  mayBe?(source: S, share: number, x: number, z: number): boolean;
  /** The way a trip takes, or null where there is none. */
  route(net: RoadNet, source: S): R | null;
  /** About where `share` of the way along is, worked out without laying it out. */
  roughly(net: RoadNet, source: S, route: R, share: number): { x: number; z: number };
  path(net: RoadNet, terrain: Terrain, source: S, route: R, random: () => number): CarPath;
  /** Someone `metres` along `path`, or a little off it where they may not come in there; null for no room. */
  make(source: S, path: CarPath, metres: number, id: number, random: () => number): M | null;
  /** Moves everyone on by `moved` real seconds. */
  move(list: readonly M[], moved: number): void;
  /** The roads changed, or a new city was loaded: forgets what was worked out of them. */
  forget(): void;
}

export interface CrowdReport {
  asking: boolean;
  asks: number;
  /** Whether the view asked about last has all its people. */
  filled: boolean;
  /** People kept in view, and trips the sim gave that may pass it. */
  target: number;
  trips: number;
  people: number;
  followed: number | null;
}

export interface Crowd<M extends Member> {
  /** Moves everyone on, and asks and fills the view as it needs. `elapsed` is the frame's real seconds. */
  update(elapsed: number, view: CrowdView): void;
  list(): readonly M[];
  get(id: number): M | null;
  follow(id: number | null): void;
  followed(): number | null;
  /** Keeps `id` going wherever the camera goes, or none. */
  keep(id: number | null): void;
  /** The followed or kept one that arrived since the last call, or null. */
  takeArrived(): M | null;
  setPeriod(period: number): void;
  roadsChanged(): void;
  /** A new city was loaded. */
  reset(): void;
  report(): CrowdReport;
}

/** The junctions of the roads as they are, each worked out once until they change. */
export function junctionCache(): { at(net: RoadNet, node: number): Junction | null; clear(): void } {
  const junctions = new Map<number, Junction | null>();
  return {
    at(net, node) {
      if (!junctions.has(node)) junctions.set(node, junctionAt(net, node));
      return junctions.get(node) ?? null;
    },
    clear: () => junctions.clear(),
  };
}

/** A building's door and the nearest point to it of its own road: which side, +1 right of A to B, and how far along. */
export interface Doorstep {
  seg: number;
  side: 1 | -1;
  along: number;
  door: { x: number; z: number };
}

/** Where building `b`'s lot meets its road, or null where it has no road. */
export function doorstepOf(net: RoadNet, b: BuildingInfo | null): Doorstep | null {
  const door = frontageOf(b);
  if (!b || !door || !liveRoadSegment(net, b.firstSeg)) return null;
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

export function createCrowd<S extends CrowdSource, R, M extends Member>(kind: CrowdKind<S, R, M>, seed: number): Crowd<M> {
  const { config, counts } = kind;
  let random = generator(seed);
  let period: number = CARS.period;
  let list: M[] = [];
  let nextId = kind.firstId;
  /** By person, the shapes of the roads their path was laid out on. */
  const shapes = new WeakMap<M, Map<number, string>>();

  let sources: S[] = [];
  /** The ways found, null where there is none. */
  let routes = new Map<S, R | null>();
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
  /** The view filled before that one. No one is placed inside it: its own people go on there. */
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
  let arrived: M | null = null;
  let current: CrowdView | null = null;
  /** Whether `view` is another than the one last asked about. */
  const isNew = (view: CrowdView): boolean => askedAt === null || askedPreset !== view.preset || Math.hypot(view.x - askedAt.x, view.z - askedAt.z) > config.askAgainMetres;
  const held = (id: number): boolean => id === followedId || id === keptId;

  function takeSources(next: S[]): void {
    sources = next;
    let sum = 0;
    sums = Float64Array.from(sources, (s) => (sum += s.shows));
  }

  async function ask(x: number, z: number, preset: Preset, landing: number, fresh: boolean): Promise<void> {
    const gen = ++generation;
    asking = true;
    askedAt = { x, z };
    askedPreset = preset;
    askedLanding = landing;
    sinceAsked = 0;
    const answer = await within(kind.ask(x, z, period, counts[preset].share));
    if (gen !== generation) return;
    asking = false;
    if (!answer) {
      // Asked again once the camera has stood still as long again.
      askedAt = null;
      still = 0;
      return;
    }
    asks++;
    answered = true;
    routes = new Map();
    takeSources(answer.sources);
    const sum = sums[sums.length - 1] ?? 0;
    people = answer.people;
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
  function within<T>(answer: Promise<T | null>): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), config.answerSeconds * 1000);
      void answer.then((a) => {
        clearTimeout(timer);
        resolve(a);
      });
    });
  }

  function routeOf(net: RoadNet, s: S): R | null {
    let route = routes.get(s);
    if (route === undefined) routes.set(s, (route = kind.route(net, s)));
    return route;
  }

  function add(net: RoadNet, s: S, path: CarPath, metres: number): boolean {
    const w = kind.make(s, path, metres, nextId, random);
    if (!w) return false;
    nextId++;
    placeAt(path, w.seconds, w.at);
    const shaped = new Map<number, string>();
    for (const seg of path.seg) if (!shaped.has(seg)) shaped.set(seg, segShape(net, seg) ?? "");
    shapes.set(w, shaped);
    list.push(w);
    return true;
  }

  const shownOf = (pop: number): number => {
    let n = 0;
    for (const w of list) if (w.pop === pop) n++;
    return n;
  };

  const spot: CarPlace = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };

  /** Draws one of the people out at once, anywhere along a way, and puts them on screen if that is in view. */
  function drawOne(net: RoadNet, terrain: Terrain, view: CrowdView): void {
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
    if (!s || n >= config.mostPerPop || !kind.stands(s)) return;
    const share = random();
    if (kind.mayBe && !kind.mayBe(s, share, view.x, view.z)) return;
    const route = routeOf(net, s);
    if (!route) return;
    const about = kind.roughly(net, s, route, share);
    if (Math.hypot(about.x - view.x, about.z - view.z) > config.viewRadius + config.leaveMargin) return;
    const path = kind.path(net, terrain, s, route, random);
    const metres = share * path.length;
    placeAt(path, secondsAt(path, metres), spot);
    if (Math.hypot(spot.x - view.x, spot.z - view.z) > config.viewRadius) return;
    const shownAlready = !placing || (before && Math.hypot(spot.x - before.x, spot.z - before.z) <= config.viewRadius) || shownOf(s.pop) >= config.mostPerPop;
    // One with no room where they would be is not counted, so the next one drawn takes the place on screen.
    if (!shownAlready && !add(net, s, path, metres)) return;
    found++;
    foundOf.set(s.pop, n + 1);
  }

  /** Brings one more in: from their own door when that is in view, or where their way comes into it. False when the trip tried gives none. */
  function comeIn(net: RoadNet, terrain: Terrain, view: CrowdView): boolean {
    const i = Math.floor(random() * sources.length);
    const s = sources[i];
    if (!s || shownOf(s.pop) >= config.mostPerPop) return false;
    const route = kind.stands(s) ? routeOf(net, s) : null;
    const path = route ? kind.path(net, terrain, s, route, random) : null;
    let enters = -1;
    for (let k = 0; path && k + 1 < path.x.length && enters < 0; k++) {
      if (Math.hypot((path.x[k] ?? 0) - view.x, (path.z[k] ?? 0) - view.z) <= config.viewRadius) enters = path.dist[k] ?? 0;
    }
    if (!path || enters < 0) {
      // Not in this view: not tried again until the next answer.
      takeSources(sources.filter((_, k) => k !== i));
      return false;
    }
    return add(net, s, path, enters);
  }

  /** Whether the roads `w` has still to pass are as their path was laid out on. */
  function onRoadsAsBuilt(net: RoadNet, w: M): boolean {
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

  function leave(w: M): void {
    if (!held(w.id)) return;
    arrived = w;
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
    takeSources([]);
    toDraw = 0;
    target = 0;
    people = 0;
  }

  return {
    update(elapsed, view) {
      const state = kind.state();
      const terrain = kind.terrain();
      if (!state || !terrain) return;
      const net = state.roads;
      const moved = Math.min(view.clock, CARS.mostSecondsPerFrame);
      const out = config.viewRadius + config.leaveMargin;
      const { most } = counts[view.preset];
      current = view;
      // Until the new view is asked about, the last one's people are kept, in case the camera goes back to it.
      const near = (w: M, at: { x: number; z: number } | null): boolean => at !== null && Math.hypot(w.at.x - at.x, w.at.z - at.z) <= out;
      const shown = most > 0 && zoomBand(view.height) === "street";
      if (view.running && moved > 0) kind.move(list, moved);
      list = list.filter((w) => {
        placeAt(w.path, w.seconds, w.at);
        if (w.seconds >= w.path.duration) {
          leave(w);
          return false;
        }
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
      // No one is out before the first landing: the mode shares are the assignment's.
      const landing = state.traffic.periodFrom[period] ?? -1;
      // Following someone moves the camera every frame, so it never settles: the street round them is asked about as they go.
      const settled = still >= config.settleSeconds || (followedId !== null && sinceAsked >= config.settleSeconds);
      if (!asking && settled && landing >= 0) {
        const fresh = isNew(view);
        if (askedPreset !== view.preset) covered = null;
        if (fresh || (landing !== askedLanding && sinceAsked >= config.askAgainSeconds)) void ask(view.x, view.z, view.preset, landing, fresh);
      }

      let tries = 0;
      const now = performance.now();
      const time = (): boolean => tries++ === 0 || (tries <= config.triesPerFrame && performance.now() - now < config.spawnBudgetMs);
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
        while (list.length < target && sources.length > 0 && time()) if (comeIn(net, terrain, view)) break;
      }
      if (list.length > most) list = list.filter((w, i) => i < most || held(w.id));
    },
    list: () => list,
    get: (id) => list.find((w) => w.id === id) ?? null,
    follow(id) {
      // One taken off with its road since the last frame is still to be told of.
      if (arrived?.id !== id) arrived = null;
      followedId = id;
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
    setPeriod(next) {
      if (next === period) return;
      period = next;
      forgetView();
      list = list.filter((w) => held(w.id));
    },
    roadsChanged() {
      kind.forget();
      const net = kind.state()?.roads;
      if (!net) return;
      // A road edited may have moved the ends too: the trips left are given up, and the view is asked about again without emptying it.
      takeSources([]);
      // The fill it cuts short is asked for again as a new view.
      if (placing && toDraw > 0) {
        askedAt = null;
        covered = null;
      }
      toDraw = 0;
      askedLanding = -2;
      sinceAsked = Math.max(sinceAsked, config.askAgainSeconds - 2);
      list = list.filter((w) => {
        if (onRoadsAsBuilt(net, w)) return true;
        leave(w);
        return false;
      });
    },
    reset() {
      random = generator(seed);
      kind.forget();
      forgetView();
      list = [];
      still = 0;
      followedId = null;
      keptId = null;
      arrived = null;
    },
    report: () => ({ asking, asks, filled: answered && !asking && toDraw === 0 && current !== null && !isNew(current), target, trips: sources.length, people, followed: followedId }),
  };
}

/** Of `list`, the one drawn nearest screen point (sx, sy), within `within` pixels of the line from feet to head, `height` metres up, or null. */
export function pickFigure<M extends Member>(list: readonly M[], height: number, within: number, sx: number, sy: number, project: (x: number, y: number, z: number) => { x: number; y: number } | null): M | null {
  let best: M | null = null;
  let bestD = within;
  for (const w of list) {
    const a = project(w.at.x, w.at.y, w.at.z);
    const b = project(w.at.x, w.at.y + height, w.at.z);
    if (!a || !b) continue;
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
}
