// M6-13 (#1067): land value near a served bus stop. A cell takes `busStop`
// points for the nearest stop a running line serves, all of them within
// `near`, none from `far` on. The points sit on the pollution squares'
// grid, derived from the stops and the lines' paths in state, and move when
// a landing writes the paths or a stop is removed.

import { beforeAll, describe, expect, it } from "vitest";
import { LAND_VALUE_BALANCE, landValueAtPoint, type SimState } from "../src/index";
import { catchUpStopValue, createStopValue, servedStops, stopPointsAt } from "../src/landvalue/bus-stops";
import { checkLandValueBalance, wealthMixAt } from "../src/landvalue/balance";
import { buildingValues } from "../src/landvalue/land-value";
import { homeWeight } from "../src/pops/arrivals";
import { stopValueSets } from "../src/buildings/where";
import { BUILDING_TYPES } from "../src/buildings/balance";
import { isBuilding } from "../src/buildings/buildings";
import { linePathsFrom, type LinePathRow } from "../src/transit/line-paths";
import { createStops, copyStops, writeStop, clearStop, type StopState } from "../src/transit/stops";
import { roadTypeIndex } from "../src/roads/balance";
import { cloneState } from "../src/state";
import { deserialize, serialize } from "../src/snapshot";
import { nextFloat, seedRng } from "../src/rng";
import { busTown, days, line, send, type Town } from "./bus-town";
import { GATE } from "./commute-town";

const F = LAND_VALUE_BALANCE.busStop;
const Q = LAND_VALUE_BALANCE.squareSize;
const STREET = roadTypeIndex("street");

/** Stops at `places`, ids in order, all placed on tick 0. */
function stopsAt(places: readonly { x: number; z: number }[]): StopState {
  const stops = copyStops(createStops(), places.length);
  places.forEach((p, id) => writeStop(stops, { id, seg: 0, along: 0, x: p.x, z: p.z, placed: 0 }));
  return stops;
}

/** Line figures for lines through `lists`, each serving the first `served` of its stops, routed by a job that started on tick 10. */
function pathsFor(lists: readonly { stops: number[]; served: number }[]) {
  const rows: LinePathRow[] = lists.map((l, id) => ({
    id,
    from: 10,
    made: 1,
    stops: l.stops,
    placeSeg: l.stops.map(() => 0),
    placeAlong: l.stops.map(() => 0),
    served: l.served,
    loop: false,
    hops: [],
    riders: 0,
  }));
  // Out and back over the served stops: hops as many as that gives.
  for (const row of rows) row.hops = row.served < 2 ? [] : new Array(2 * (row.served - 1)).fill(0).map(() => ({ time: [0, 0, 0, 0], path: [], riders: [0, 0, 0, 0] }));
  return linePathsFrom(rows);
}

describe("served stop points on their own (M6-13)", () => {
  it("are small beside water and the centre, and checked in the balance", () => {
    expect(F.points).toBeGreaterThan(0);
    expect(F.points).toBeLessThan(LAND_VALUE_BALANCE.water.points / 3);
    expect(F.points).toBeLessThan(LAND_VALUE_BALANCE.centre.points / 3);
    expect(checkLandValueBalance({ ...LAND_VALUE_BALANCE, busStop: { points: 5, near: 100, far: 600 } }).join("; ")).toMatch(/busStop\.far/);
    expect(checkLandValueBalance(LAND_VALUE_BALANCE)).toEqual([]);
  });

  it("give full points beside a served stop, none past the far distance, and none for a stop no line serves", () => {
    const stops = stopsAt([
      { x: 3000, z: 3000 },
      { x: 3300, z: 3000 },
      { x: 6000, z: 6000 },
    ]);
    const paths = pathsFor([{ stops: [0, 1], served: 2 }]);
    const value = createStopValue();
    catchUpStopValue(value, { stops, linePaths: paths });
    expect(stopPointsAt(value.grid, 3000, 3000)).toBe(F.points);
    expect(stopPointsAt(value.grid, 3000 + F.near / 2, 3000)).toBe(F.points);
    expect(stopPointsAt(value.grid, 3300, 3000 + F.far + Q)).toBe(0);
    expect(stopPointsAt(value.grid, 3000 - F.far - Q, 3000)).toBe(0);
    // Half way between near and far, some of the points.
    const mid = stopPointsAt(value.grid, 3300 + (F.near + F.far) / 2, 3000);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(F.points);
    // Stop 2 is on no line.
    expect(stopPointsAt(value.grid, 6000, 6000)).toBe(0);
  });

  it("take the nearest stop, not a sum: two stops beside each other give no more than one", () => {
    const one = createStopValue();
    catchUpStopValue(one, { stops: stopsAt([{ x: 3000, z: 3000 }, { x: 3600, z: 3000 }]), linePaths: pathsFor([{ stops: [0, 1], served: 2 }]) });
    const two = createStopValue();
    catchUpStopValue(two, { stops: stopsAt([{ x: 3000, z: 3000 }, { x: 3040, z: 3000 }]), linePaths: pathsFor([{ stops: [0, 1], served: 2 }]) });
    const most = (g: Uint8Array) => g.reduce((m, p) => Math.max(m, p), 0);
    expect(most(two.grid)).toBe(F.points);
    expect(most(one.grid)).toBe(F.points);
  });

  it("give none for the stops past where a broken line stops serving, nor for a line serving fewer than two", () => {
    const stops = stopsAt([
      { x: 2000, z: 2000 },
      { x: 2300, z: 2000 },
      { x: 4000, z: 4000 },
      { x: 7000, z: 7000 },
    ]);
    const served = servedStops(stops, pathsFor([{ stops: [0, 1, 2], served: 2 }, { stops: [3], served: 0 }]));
    expect(Array.from(served)).toEqual([1, 1, 0, 0]);
  });

  it("give none for a stop placed under a served id after the job that routed the line started", () => {
    const stops = stopsAt([{ x: 2000, z: 2000 }, { x: 2300, z: 2000 }]);
    stops.placed[1] = 11;
    expect(Array.from(servedStops(stops, pathsFor([{ stops: [0, 1], served: 2 }])))).toEqual([1, 0]);
  });

  it("kept through stops coming and going equal a grid built afresh", () => {
    const rng = seedRng(1067);
    const kept = createStopValue();
    const noted: number[][] = [];
    let stops = createStops();
    const lists: { stops: number[]; served: number }[] = [];
    for (let round = 0; round < 60; round++) {
      // A few stops placed or removed, and the lines' paths written again.
      stops = copyStops(stops, 40);
      for (let k = 0; k < 1 + Math.floor(nextFloat(rng) * (round % 7 === 0 ? 30 : 3)); k++) {
        const id = Math.floor(nextFloat(rng) * 40);
        if (nextFloat(rng) < 0.3) clearStop(stops, id);
        else writeStop(stops, { id, seg: 0, along: 0, x: 2000 + Math.floor(nextFloat(rng) * 3000), z: 2000 + Math.floor(nextFloat(rng) * 3000), placed: 0 });
      }
      lists.length = 0;
      for (let l = 0; l < 4; l++) {
        const list = [0, 1, 2, 3, 4].map(() => Math.floor(nextFloat(rng) * 40));
        lists.push({ stops: list, served: Math.floor(nextFloat(rng) * 6) });
      }
      const state = { stops, linePaths: pathsFor(lists) };
      catchUpStopValue(kept, state, (...box) => void noted.push(box));
      const fresh = createStopValue();
      catchUpStopValue(fresh, state);
      expect(kept.grid, `round ${round}`).toEqual(fresh.grid);
    }
    expect(noted.length).toBeGreaterThan(0);
    expect(kept.grid.some((p) => p > 0)).toBe(true);
  });
});

describe("served stop points in a city (M6-13)", () => {
  let town: Town;
  let served: SimState;
  const near = (state: SimState, stop: number) => landValueAtPoint(state, (state.stops.x[stop] ?? 0) + 20, state.stops.z[stop] ?? 0, STREET);

  beforeAll(() => {
    town = busTown(1);
    served = cloneState(town.state);
    // A line down the north half of the avenue; the south half's stops serve no line.
    line(served, town.stops.slice(0, 4), 4);
    days(served, 2);
  }, 600_000);

  it("raise the ground beside a served stop once the line's paths land, and not beside one no line serves", () => {
    expect(served.linePaths.served[0]).toBe(4);
    const [first, , , fourth, fifth] = town.stops as [number, number, number, number, number];
    expect(near(town.state, first).busStop).toBe(0);
    expect(near(served, first).busStop).toBe(F.points);
    expect(near(served, fourth).busStop).toBe(F.points);
    expect(near(served, fifth).busStop).toBeLessThan(F.points);
    const last = town.stops.at(-1) ?? 0;
    expect(near(served, last).busStop).toBe(0);
    // Past the far distance to the side of the avenue, nothing.
    expect(landValueAtPoint(served, GATE.x + F.far + Q, served.stops.z[first] ?? 0, STREET).busStop).toBe(0);
    const sets = stopValueSets(served);
    expect(sets.kept).toEqual(sets.fresh);
  });

  it("kept through the city's history equal a grid built at load, after a removed stop and the landings after it", () => {
    const state = cloneState(served);
    // Built and kept from here, so the removal and the landings after are caught up, not built.
    stopValueSets(state);
    const first = town.stops[0] ?? 0;
    send(state, "RemoveStop", { stop: first });
    // Gone with its stop, before any landing.
    expect(near(state, first).busStop).toBeLessThan(F.points);
    let sets = stopValueSets(state);
    expect(sets.kept).toEqual(sets.fresh);
    days(state, 2);
    sets = stopValueSets(state);
    expect(sets.kept).toEqual(sets.fresh);
    expect(sets.kept.some((p) => p > 0)).toBe(true);
    const loaded = deserialize(serialize(state)).state;
    expect(stopValueSets(loaded).kept).toEqual(sets.kept);
  });

  it("draws newcomers to a district with stops a little wealthier than to the same district without", () => {
    const homes = (state: SimState): number[] => {
      const out: number[] = [];
      const b = state.buildings;
      for (let id = 0; id < b.flags.length; id++) if (isBuilding(b, id) && BUILDING_TYPES[b.type[id] ?? 0]?.zone === "residential") out.push(id);
      return out;
    };
    // The share of newcomers drawn high, over the homes a newcomer is drawn to by weight.
    const highShare = (state: SimState): number => {
      const ids = homes(state);
      const values = buildingValues(state, ids);
      let weight = 0;
      let high = 0;
      for (const v of values) {
        const w = homeWeight(v);
        weight += w;
        high += w * wealthMixAt(v).high;
      }
      return high / weight;
    };
    const without = cloneState(town.state);
    days(without, 2);
    expect(homes(without).length).toBeGreaterThan(0);
    const a = highShare(without);
    const b = highShare(served);
    expect(b).toBeGreaterThan(a);
    // A little: well under what the water or the centre can do.
    expect(b - a).toBeLessThan(0.1);
  });
});
