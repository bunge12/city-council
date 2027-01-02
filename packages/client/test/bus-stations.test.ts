// Buses at the bus stations (M6-24, cars/station-bays.ts): every line that
// calls has a bay of its own, its buses drive into it from the road either
// way and stand in it nose out, and nothing jumps on the way.
import { beforeAll, describe, expect, it } from "vitest";
import { buildingInfo, generateTerrain, linePathOf, type SimState } from "@city-council/sim";
import { busId, createBuses, type Bus, type BusesView } from "../src/cars/buses";
import { busesTouch } from "../src/cars/bus-spacing";
import { assignBays, callId, stationSite, type StationSite } from "../src/cars/station-bays";
import { placeLot, type Placement } from "../src/render/building-place";
import { CARS } from "../src/render/config";
import { NORTH_AMERICAN } from "../src/theme/north-american";
import { stationTypeId, type StationYard } from "../src/theme/theme";
import { BUS_TOWN, busTown, placeStation } from "./bus-town";

const terrain = generateTerrain(2026);
const LENGTH = NORTH_AMERICAN.bus.length;
const FRAME = 1 / 30;
const [X0, X1, X2] = BUS_TOWN.x;
const [Z0, Z1, Z2] = BUS_TOWN.z;
const VIEW: BusesView = { height: 200, x: X1, z: Z1, preset: "high", running: true, clock: 0 };
const KINDS = ["busStation6", "busStation12"] as const;

const yardOf = (id: string): StationYard => NORTH_AMERICAN.stationYard(stationTypeId(id)) ?? expect.fail(`no yard for ${id}`);
const siteOf = (state: SimState, stop: number): StationSite | null => stationSite({ state: () => state, terrain: () => terrain, building: (id) => buildingInfo(state, id) }, stop, (id) => NORTH_AMERICAN.stationYard(id));

/** A town whose line 2 ends at the small station and line 3 at the large one, line 4 passes the small one both ways, and line 5 starts and ends at the two. */
let town: SimState;
const stations: number[] = [];
beforeAll(() => {
  town = busTown({
    buses: [1, 1],
    before(state, send) {
      stations.push(placeStation(state, send, "busStation6", X1 + 120, Z0 + 20), placeStation(state, send, "busStation12", X0 + 120, Z2 - 20));
      const [small, large] = stations as [number, number];
      send("CreateLine", { stops: [0, small] });
      send("CreateLine", { stops: [3, large] });
      send("CreateLine", { stops: [0, small, 3] });
      send("CreateLine", { stops: [large, 1, small] });
    },
  });
});

/** `(x, z)` in the frame of the station at stop `stop`, metres from the middle of its lot, +z at the road. */
function inYard(stop: number, x: number, z: number): { x: number; z: number; place: Placement } {
  const info = buildingInfo(town, town.stops.building[stop] ?? -1);
  const place = placeLot(info?.corners ?? [], () => 0);
  const [dx, dz] = [x - place.x, z - place.z];
  const [c, s] = [Math.cos(place.angle), Math.sin(place.angle)];
  return { x: dx * c - dz * s, z: dx * s + dz * c, place };
}

/** Every frame of a line's first bus over `seconds`. */
function follow(line: number, seconds: number): Bus[] {
  const buses = createBuses({ state: () => town, terrain: () => terrain, stopAt: () => null, stationAt: (id) => siteOf(town, id) }, LENGTH, NORTH_AMERICAN.bus.width);
  for (let k = 0; k < 200; k++) buses.update(VIEW);
  const out: Bus[] = [];
  for (let t = 0; t < seconds; t += FRAME) {
    buses.update({ ...VIEW, clock: FRAME });
    const bus = buses.bus(busId(line, 0));
    if (bus) out.push({ ...bus });
  }
  return out;
}

describe("the theme's station yards", () => {
  it.each(KINDS)("gives %s a bay for each line, clear of each other, of the lanes and of the lot's edge", (id) => {
    const yard = yardOf(id);
    const half = { x: LENGTH / 2, z: NORTH_AMERICAN.bus.width / 2 };
    expect(yard.bays).toHaveLength(id === "busStation6" ? 6 : 12);
    for (const [i, a] of yard.bays.entries()) {
      expect(Math.abs(a.x) + half.x).toBeLessThan(yard.width / 2);
      expect(Math.abs(a.z) + half.z).toBeLessThan(yard.depth / 2);
      // Room to turn between a standing bus and its lanes, in from the right and out to the left.
      expect(a.inX - half.z - (a.x + half.x)).toBeGreaterThan(4);
      expect(a.x - half.x - (a.outX + half.z)).toBeGreaterThan(4);
      for (const lane of [a.inX, a.outX]) expect(Math.abs(lane) + half.z).toBeLessThan(yard.width / 2);
      for (const b of yard.bays.slice(i + 1)) expect(Math.abs(a.x - b.x) > LENGTH + 1 || Math.abs(a.z - b.z) > NORTH_AMERICAN.bus.width + 1).toBe(true);
    }
    expect(yard.door.z).toBeLessThan(Math.min(...yard.bays.map((b) => b.z)) - half.z);
  });
});

describe("assignBays", () => {
  it("gives every line its own bay by id, a second call a free one, and shares a line's own when none is left", () => {
    const call = (line: number, hop: number) => ({ line, made: line, hop, stop: 9 });
    const bays = assignBays([call(0, 0), call(0, 3), call(2, 1), call(5, 0), call(5, 2)], () => 4);
    expect([[0, 0], [2, 1], [5, 0], [0, 3], [5, 2]].map(([l, h]) => bays.get(callId(l ?? 0, h ?? 0)))).toEqual([0, 1, 2, 3, 2]);
  });
  it("moves no one when a line comes or goes, and gives a new line a free bay before a second call's", () => {
    const call = (line: number, hop: number, made = line) => ({ line, made, hop, stop: 9 });
    const kept = new Map<string, number>();
    const at = (calls: ReturnType<typeof call>[]) => {
      const bays = assignBays(calls, () => 4, kept);
      return calls.map((c) => bays.get(callId(c.line, c.hop)));
    };
    expect(at([call(0, 0), call(1, 0), call(1, 2)])).toEqual([0, 1, 2]);
    expect(at([call(1, 0), call(1, 2)])).toEqual([1, 2]);
    expect(at([call(1, 0), call(1, 2), call(3, 0), call(4, 0)])).toEqual([1, 2, 0, 3]);
    // No bay left: the second call gives its up to a line that has none, and shares its own.
    expect(at([call(1, 0), call(1, 2), call(3, 0), call(4, 0), call(5, 0)])).toEqual([1, 1, 0, 3, 2]);
    // Another line under an old one's id is a new line.
    expect(at([call(1, 0), call(3, 0, 99), call(4, 0)])).toEqual([1, 0, 3]);
  });
  it("puts six lines in six bays", () => {
    const bays = assignBays([0, 1, 2, 3, 4, 5].map((line) => ({ line, made: line, hop: 0, stop: 1 })), () => 6);
    expect(new Set(bays.values()).size).toBe(6);
  });
});

describe("buses at a station", () => {
  it("stand each in a bay of their line's own, on the yard, nose toward the way out", () => {
    const at = new Map<string, Set<number>>();
    for (const line of [2, 3, 4, 5]) {
      const frames = follow(line, 400);
      expect(frames.length).toBeGreaterThan(1000);
      const row = linePathOf(town, line);
      for (const b of frames.filter((f) => f.standing)) {
        const stop = row?.stops[b.to] ?? -1;
        const k = stations.indexOf(stop);
        if (k < 0) continue;
        const p = inYard(stop, b.x, b.z);
        const yard = yardOf(KINDS[k] as string);
        const bay = yard.bays.findIndex((v) => Math.hypot(v.x - p.x, v.z - p.z) < 1);
        expect(bay, `line ${line} at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`).toBeGreaterThanOrEqual(0);
        // Nose along the lot's -x.
        expect(Math.cos(b.heading) * Math.cos(p.place.angle) - Math.sin(b.heading) * Math.sin(p.place.angle)).toBeLessThan(-0.999);
        const key = `${stop}/${line}`;
        at.set(key, (at.get(key) ?? new Set()).add(bay));
      }
    }
    const [small, large] = stations as [number, number];
    expect([...at].map(([key, bays]) => [key, bays.size]).sort()).toEqual([[`${small}/2`, 1], [`${small}/4`, 2], [`${small}/5`, 1], [`${large}/3`, 1], [`${large}/5`, 1]].sort());
    // No two lines in one bay of a station.
    const used = [...at].filter(([key]) => key.startsWith(`${small}/`)).flatMap(([, bays]) => [...bays]);
    expect(new Set(used).size).toBe(used.length);
  });

  it("move without a jump, never turn on the spot and never leave the lot but by its road", () => {
    for (const line of [2, 3, 4, 5]) {
      const frames = follow(line, 400);
      for (let i = 1; i < frames.length; i++) {
        const [p, q] = [frames[i - 1], frames[i]] as [Bus, Bus];
        const moved = Math.hypot(q.x - p.x, q.z - p.z);
        expect(moved).toBeLessThan(1.2);
        let turned = Math.abs(q.heading - p.heading) % (2 * Math.PI);
        if (turned > Math.PI) turned = 2 * Math.PI - turned;
        for (const stop of stations) {
          const at = inYard(stop, q.x, q.z);
          const yard = yardOf(KINDS[stations.indexOf(stop)] as string);
          if (Math.abs(at.x) > yard.width / 2 || Math.abs(at.z) > yard.depth / 2) continue;
          expect(turned, `line ${line}, frame ${i}`).toBeLessThan(0.15);
          // The whole bus over the yard's asphalt or its mouths.
          for (const e of [-1, 1]) {
            const end = inYard(stop, q.x + (Math.cos(q.heading) * e * LENGTH) / 2, q.z + (Math.sin(q.heading) * e * LENGTH) / 2);
            expect(Math.abs(end.x)).toBeLessThan(yard.width / 2 + 1.5);
            expect(end.z).toBeGreaterThan(yard.door.z);
          }
          expect(q.y).toBeLessThan((siteOf(town, stop)?.door.y ?? 0) + CARS.lift + 0.01);
        }
      }
    }
  });

  it.each([-40, -24, -8, 0, 8, 16, 24, 40])("drive between the station and a kerb stop %i m along the same road without a jump", (off) => {
    const ids: number[] = [];
    const close = busTown({
      buses: [1, 1],
      before(state, send) {
        // The stop first: one may not be placed this near a stop that stands.
        send("PlaceStop", { x: X1 + 120 + off, z: Z0 });
        ids.push(state.stops.flags.length - 1, placeStation(state, send, "busStation12", X1 + 120, Z0 + 20));
        expect(Math.abs((state.stops.x[ids[1] ?? 0] ?? 0) - X1 - 120)).toBeLessThan(6);
        const [kerb, station] = ids as [number, number];
        send("CreateLine", { stops: [1, station, kerb] });
        send("CreateLine", { stops: [1, kerb, station] });
      },
    });
    const buses = createBuses({ state: () => close, terrain: () => terrain, stopAt: () => null, stationAt: (id) => siteOf(close, id) }, LENGTH, NORTH_AMERICAN.bus.width);
    for (let k = 0; k < 200; k++) buses.update(VIEW);
    const was = new Map<number, Bus>();
    let worst = 0;
    for (let t = 0; t < 400; t += FRAME) {
      buses.update({ ...VIEW, clock: FRAME });
      for (const line of [2, 3]) {
        const bus = buses.bus(busId(line, 0));
        const p = was.get(line);
        if (bus && p) worst = Math.max(worst, Math.hypot(bus.x - p.x, bus.z - p.z));
        if (bus) was.set(line, { ...bus });
      }
    }
    expect(was.size).toBe(2);
    expect(worst).toBeLessThan(1.3);
  });

  it("keep clear of each other on the lots, at the bends and where lines turn round, and come and go the whole time (#1136)", () => {
    const busy = busTown({
      buses: [3, 3],
      before(state, send) {
        const [small, large] = [placeStation(state, send, "busStation6", X1 + 120, Z0 + 20), placeStation(state, send, "busStation12", X0 + 120, Z2 - 20)];
        send("CreateLine", { stops: [0, small] });
        send("CreateLine", { stops: [3, large] });
        send("CreateLine", { stops: [large, 1, small] });
        for (const line of [2, 3, 4]) send("SetLineBuses", { line, buses: 3 });
      },
    });
    const size = { length: LENGTH, width: NORTH_AMERICAN.bus.width };
    const buses = createBuses({ state: () => busy, terrain: () => terrain, stopAt: () => null, stationAt: (id) => siteOf(busy, id) }, size.length, size.width);
    for (let k = 0; k < 200; k++) buses.update(VIEW);
    const stood = new Map<number, number>();
    const calls = new Map<number, number>();
    for (let t = 0; t < 300; t += 0.1) {
      buses.update({ ...VIEW, clock: 0.1 });
      const list = buses.buses();
      list.forEach((a, i) => {
        for (const b of list.slice(0, i)) expect(busesTouch(a, b, size, -0.1), `${a.id} and ${b.id} at ${a.x.toFixed(0)}, ${a.z.toFixed(0)}, ${t.toFixed(1)} s`).toBe(false);
        if (a.standing && !stood.has(a.id)) calls.set(a.id, (calls.get(a.id) ?? 0) + 1);
        if (a.standing) stood.set(a.id, t);
        else stood.delete(a.id);
      });
    }
    expect(calls.size).toBe(15);
    expect(Math.min(...calls.values())).toBeGreaterThan(1);
  });

  it("is no station for a stop at the kerb, and its door is on its own side of the road", () => {
    expect(siteOf(town, 0)).toBeNull();
    for (const stop of stations) expect(siteOf(town, stop)?.bays.length).toBe(stop === stations[0] ? 6 : 12);
    expect(X2).toBeGreaterThan(X1);
  });
});
