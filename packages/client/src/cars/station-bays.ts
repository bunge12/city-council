// The bays of the bus stations in the city (M6-24): where a bus of a line
// that calls at a station leaves the road, stands and joins the road again,
// worked out from the theme's yard (`stationYard`) laid on the station's
// lot as its model is. A drawing like the buses are: the sim has the line
// call at the station's stop on the road, and the yard's metres are the
// client's alone.

import { BUS_STATIONS, heightAt, isStop, type BuildingInfo, type StopState, type Terrain } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { placeLot } from "../render/building-place";
import type { OffRoad, OffRoadPoint } from "../render/car-path";
import { BUSES, CARS } from "../render/config";
import { segPath, type RoadNet } from "../render/road-geometry";
import { stationTypeId, type StationYard } from "../theme/theme";

/** How a bus comes into one bay and goes out of it, driving its road toward node B (`forward`) or A. */
export interface BayWay {
  enter(forward: boolean): OffRoad;
  leave(forward: boolean): OffRoad;
}

/** A station in the city, as the buses and the people see it. */
export interface StationSite {
  seg: number;
  /** Changes when a bay moves. */
  key: string;
  bays: readonly BayWay[];
  /** The hall's door, and where along the road and on which side of it the way to it starts. */
  door: { x: number; y: number; z: number };
  doorAlong: number;
  side: 1 | -1;
}

export interface StationHost {
  state(): { roads: RoadNet; stops: ReadonlyDeep<StopState> } | null;
  terrain(): Terrain | null;
  building(id: number): BuildingInfo | null;
}

/** Metres from node A of segment `seg` to its point nearest (x, z). */
function nearestAlong(net: RoadNet, seg: number, x: number, z: number): number {
  const f = segPath(net, seg);
  let along = 0;
  let best = Infinity;
  const look = (s: number): void => {
    const p = f.point(s);
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d >= best) return;
    best = d;
    along = s;
  };
  for (let s = 0; s <= f.length; s += 4) look(s);
  look(f.length);
  for (const step of [1, 0.25]) {
    const middle = along;
    for (let k = -4; k <= 4; k++) look(Math.max(0, Math.min(f.length, middle + k * step)));
  }
  return along;
}

/** The station whose stop is `id`, or null: no stop, or one at the kerb. `yardOf` is the theme's. */
export function stationSite(host: StationHost, id: number, yardOf: (typeId: string) => StationYard | null): StationSite | null {
  const state = host.state();
  const terrain = host.terrain();
  if (!state || !terrain || !isStop(state.stops as StopState, id)) return null;
  const building = state.stops.building[id] ?? -1;
  const info = building >= 0 ? host.building(building) : null;
  if (!info?.station || !info.corners) return null;
  const yard = yardOf(stationTypeId(BUS_STATIONS[info.type]?.id ?? ""));
  if (!yard) return null;
  const net = state.roads;
  const seg = state.stops.seg[id] ?? -1;
  const place = placeLot(info.corners, (x, z) => heightAt(terrain, x, z));
  const [cos, sin] = [Math.cos(place.angle), Math.sin(place.angle)];
  const [sx, sz] = [place.width / yard.width, place.depth / yard.depth];
  const ground = place.y + yard.top;
  const at = (x: number, z: number): OffRoadPoint => ({ x: place.x + x * sx * cos + z * sz * sin, y: ground, z: place.z - x * sx * sin + z * sz * cos });
  const front = yard.depth / 2;
  const alongs = new Map<number, number>();
  /** Metres along the road abreast of `x` on the lot's front. */
  const along = (x: number): number => {
    let s = alongs.get(x);
    if (s === undefined) {
      const p = at(x, front);
      s = nearestAlong(net, seg, p.x, p.z);
      alongs.set(x, s);
    }
    return s;
  };
  // A bus stands nose toward -x. One that drives the road that way too takes the slant of a bay beside it.
  const middle = segPath(net, seg).frame((state.stops.along[id] ?? 0) / 8);
  const toward = (forward: boolean): boolean => (middle.dx * cos - middle.dz * sin < 0) === forward;
  const way = (x: number, bay: StationYard["bays"][number], lane: number): OffRoadPoint[] => {
    const turn = at(x, bay.z);
    // Level from the lot's edge on, so a yard standing over its road does not swallow the bus on the way up.
    const edge = x === lane ? [at(x, front)] : [];
    return [...edge, turn, at(bay.x, bay.z)].map((p) => ({ ...p, y: p.y + CARS.lift }));
  };
  const bays = yard.bays.map((bay): BayWay => {
    const off = (lane: number, slant: number): OffRoad => ({ at: along(lane + slant), way: way(lane - slant, bay, lane), speed: BUSES.yard.speed, round: BUSES.yard.round });
    return {
      enter: (forward) => off(bay.inX, toward(forward) ? bay.slant : 0),
      leave: (forward) => off(bay.outX, toward(forward) ? -bay.slant : 0),
    };
  });
  const door = at(yard.door.x, yard.door.z);
  const doorAlong = along(yard.door.x);
  const c = segPath(net, seg).frame(doorAlong);
  const side = (door.x - c.x) * c.nx + (door.z - c.z) * c.nz >= 0 ? 1 : -1;
  const key = [building, seg, place.x, place.y, place.z, place.angle, place.width, place.depth].map((v) => v.toFixed(2)).join();
  return { seg, key, bays, door, doorAlong, side };
}

/** One call of a line's round at a station: the hop that ends there. */
export interface BayCall {
  line: number;
  hop: number;
  stop: number;
}

export const callId = (line: number, hop: number): number => line * 4096 + hop;

/**
 * The bay each call stands in, by `callId`, of the `count(stop)` at its station. Every line has one of its own, in the
 * order of their ids, and a line that calls twice a round, once each way, takes a second where one is left, or shares
 * its own. `calls` are in the order of their lines.
 */
export function assignBays(calls: readonly BayCall[], count: (stop: number) => number): Map<number, number> {
  const out = new Map<number, number>();
  const own = new Map<string, number>();
  const taken = new Map<number, number>();
  const later: BayCall[] = [];
  for (const c of calls) {
    const key = `${c.stop}/${c.line}`;
    const bays = count(c.stop);
    if (bays < 1) continue;
    if (own.has(key)) {
      later.push(c);
      continue;
    }
    const n = taken.get(c.stop) ?? 0;
    taken.set(c.stop, n + 1);
    own.set(key, n % bays);
    out.set(callId(c.line, c.hop), n % bays);
  }
  for (const c of later) {
    const n = taken.get(c.stop) ?? 0;
    const free = n < count(c.stop);
    if (free) taken.set(c.stop, n + 1);
    out.set(callId(c.line, c.hop), free ? n : (own.get(`${c.stop}/${c.line}`) ?? 0));
  }
  return out;
}
