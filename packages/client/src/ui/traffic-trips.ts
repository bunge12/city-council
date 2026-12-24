// Where a road segment's traffic comes from and goes to (issue #482): the
// sim's `segmentTrips` answer, the pairs of zones whose route crosses the
// segment in the last pass with their cars, summed by origin and by
// destination, each direction apart (#568), for the traffic panel and the
// marks on the map. Cars here are cars' worth, a truck as `CARS_PER_TRUCK`
// cars (M5.7-08), so they add up to the road's volume; the trucks are
// counted beside them. A destination may be an outside connection rather than
// a zone.

import { OUTSIDE_DESTINATION, TRAFFIC_DIRECTIONS, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, type SegmentTrips } from "@city-council/sim";

/** A zone, or an outside connection by its index in `state.connections`. */
export type TripPlace = { kind: "zone"; zone: number } | { kind: "outside"; connection: number };

/** One place on one side of the segment and the cars' worth it sends or takes. */
export interface TripEnd {
  place: TripPlace;
  cars: number;
}

/** One direction's trips summed by where they start and where they end, the most cars first, ties by place. */
export interface WayTrips {
  /** `FORWARD`, from the segment's node A to its node B, or `BACKWARD`. */
  dir: number;
  /** Cars' worth over the direction's pairs: its volume in the last pass. */
  cars: number;
  /** Trucks among them, each once. */
  trucks: number;
  origins: TripEnd[];
  destinations: TripEnd[];
}

/** The segment's trips: over both directions, and each direction's apart, A to B first (#568). */
export interface TripSummary {
  /** Cars' worth over every pair: the segment's volume both ways in the last pass. */
  cars: number;
  /** Trucks among them, each once. */
  freight: number;
  /** Pairs in the answer, a pair once a direction it drives. */
  pairs: number;
  ways: WayTrips[];
}

/** The place destination `d` of a trip names. */
export function destinationPlace(d: number): TripPlace {
  return d >= OUTSIDE_DESTINATION ? { kind: "outside", connection: d - OUTSIDE_DESTINATION } : { kind: "zone", zone: d };
}

/** A key that tells places apart: an outside connection after every zone. */
function placeKey(p: TripPlace): number {
  return p.kind === "zone" ? p.zone : OUTSIDE_DESTINATION + p.connection;
}

function ranked(by: Map<number, number>): TripEnd[] {
  return [...by.entries()]
    .filter(([, cars]) => cars > 0)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([key, cars]) => ({ place: destinationPlace(key), cars }));
}

/** Sums `trips` by direction, and in each by origin and by destination. */
export function summariseTrips(trips: SegmentTrips): TripSummary {
  const from = Array.from({ length: TRAFFIC_DIRECTIONS }, () => new Map<number, number>());
  const to = Array.from({ length: TRAFFIC_DIRECTIONS }, () => new Map<number, number>());
  const wayCars = new Array<number>(TRAFFIC_DIRECTIONS).fill(0);
  const wayTrucks = new Array<number>(TRAFFIC_DIRECTIONS).fill(0);
  let cars = 0;
  let freight = 0;
  for (let i = 0; i < trips.origin.length; i++) {
    const c = trips.load[i] ?? 0;
    const truckCount = trips.freight[i] ?? 0;
    const o = trips.origin[i] ?? 0;
    const d = placeKey(destinationPlace(trips.destination[i] ?? 0));
    const dir = trips.dir[i] ?? 0;
    const f = from[dir];
    const t = to[dir];
    if (!f || !t) continue;
    cars += c;
    freight += truckCount;
    wayCars[dir] = (wayCars[dir] ?? 0) + c;
    wayTrucks[dir] = (wayTrucks[dir] ?? 0) + truckCount;
    f.set(o, (f.get(o) ?? 0) + c);
    t.set(d, (t.get(d) ?? 0) + c);
  }
  const ways = from.map((f, dir) => ({ dir, cars: wayCars[dir] ?? 0, trucks: wayTrucks[dir] ?? 0, origins: ranked(f), destinations: ranked(to[dir] ?? new Map<number, number>()) }));
  return { cars, freight, pairs: trips.origin.length, ways };
}

/** Zone `zone`'s square on the ground, its corners x0, z0, ..., x3, z3 in order round it. */
export function zoneCorners(zone: number): number[] {
  const x0 = (zone % TRAFFIC_ZONES_PER_SIDE) * TRAFFIC_ZONE_SIZE;
  const z0 = Math.floor(zone / TRAFFIC_ZONES_PER_SIDE) * TRAFFIC_ZONE_SIZE;
  const x1 = x0 + TRAFFIC_ZONE_SIZE;
  const z1 = z0 + TRAFFIC_ZONE_SIZE;
  return [x0, z0, x1, z0, x1, z1, x0, z1];
}

/** A square `size` metres a side about (x, z), its corners in order round it, for an outside connection's mark. */
export function squareAt(x: number, z: number, size: number): number[] {
  const h = size / 2;
  return [x - h, z - h, x + h, z - h, x + h, z + h, x - h, z + h];
}

/** How the panel names a place: a zone by its column and row on the zone grid, a connection by its number. */
export function placeLabel(p: TripPlace): string {
  if (p.kind === "outside") return `Outside connection ${p.connection + 1}`;
  return `Zone ${(p.zone % TRAFFIC_ZONES_PER_SIDE) + 1}, ${Math.floor(p.zone / TRAFFIC_ZONES_PER_SIDE) + 1}`;
}

const COMPASS = ["east", "south-east", "south", "south-west", "west", "north-west", "north", "north-east"] as const;

/** The compass point from (x0, z0) toward (x1, z1): north is toward z 0, the map's top edge. */
export function compassTo(x0: number, z0: number, x1: number, z1: number): string {
  const turn = Math.atan2(z1 - z0, x1 - x0) / (Math.PI / 4);
  return COMPASS[((Math.round(turn) % 8) + 8) % 8] ?? "east";
}

/** A distance as the panel gives it: metres to the nearest 50 under a kilometre, else kilometres to a tenth. */
export function formatReach(metres: number): string {
  return metres < 950 ? `${Math.max(50, Math.round(metres / 50) * 50)} m` : `${(metres / 1000).toFixed(1)} km`;
}

/** The middle of a place: a zone's centre, or the connection's edge node at (`at.x`, `at.z`). */
export function placeCentre(p: TripPlace, connectionAt: (connection: number) => { x: number; z: number } | null): { x: number; z: number } | null {
  if (p.kind === "outside") return connectionAt(p.connection);
  return {
    x: ((p.zone % TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE,
    z: (Math.floor(p.zone / TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE,
  };
}

/** Where a place lies from the segment's middle (x, z), as the panel says it: "this zone", "1.2 km north-west", or a connection and its way. */
export function placeWhere(p: TripPlace, x: number, z: number, connectionAt: (connection: number) => { x: number; z: number } | null): string {
  const c = placeCentre(p, connectionAt);
  if (p.kind === "zone" && Math.floor(x / TRAFFIC_ZONE_SIZE) + Math.floor(z / TRAFFIC_ZONE_SIZE) * TRAFFIC_ZONES_PER_SIDE === p.zone) return "this zone";
  if (!c) return placeLabel(p);
  const way = `${formatReach(Math.hypot(c.x - x, c.z - z))} ${compassTo(x, z, c.x, c.z)}`;
  return p.kind === "outside" ? `${placeLabel(p)}, ${way}` : way;
}

/** A pair of zones whose route crosses the segment one way, and its cars' worth. */
export interface PairOnRoad {
  origin: number;
  destination: number;
  /** `FORWARD`, from the segment's node A to its node B, or `BACKWARD`. */
  dir: number;
  cars: number;
  /** The kept pass whose route the pair drives over the segment (#1001). */
  pass: number;
}

/**
 * The routes through the segment the map draws (#621): of `trips`, the pairs
 * with a route of their own, up to `most` each way it is driven, so a
 * road full one way and nearly empty the other still shows both. The most
 * cars' worth first, ties by origin, destination and direction. A trip inside one
 * zone has no route, as the pass shares it over the zone's own streets, so
 * none is listed. With `routable`, the number of pairs that have a route,
 * listed or not.
 */
export function busiestPairs(trips: SegmentTrips, most: number): { pairs: PairOnRoad[]; routable: number } {
  const all: PairOnRoad[] = [];
  for (let i = 0; i < trips.origin.length; i++) {
    const origin = trips.origin[i] ?? 0;
    const destination = trips.destination[i] ?? 0;
    const cars = trips.load[i] ?? 0;
    if (origin === destination || cars <= 0) continue;
    all.push({ origin, destination, dir: trips.dir[i] ?? 0, cars, pass: trips.pass[i] ?? 0 });
  }
  all.sort((a, b) => b.cars - a.cars || a.origin - b.origin || a.destination - b.destination || a.dir - b.dir);
  const taken = new Map<number, number>();
  const pairs = all.filter((p) => {
    const n = taken.get(p.dir) ?? 0;
    if (n >= most) return false;
    taken.set(p.dir, n + 1);
    return true;
  });
  return { pairs, routable: all.length };
}
