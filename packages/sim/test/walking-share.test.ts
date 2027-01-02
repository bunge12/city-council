import { beforeAll, describe, expect, it } from "vitest";
import { BUILDING_TYPES } from "../src/buildings/balance";
import { POP_ALIVE } from "../src/pops/pops";
import { MODES, MODE_WALKING, splitPair, straightMetres } from "../src/traffic/modes";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { modeSplitterFor, peopleWorking, tripZonesOf, tripsInput, tripsOf, type TripTable, type TripsInput } from "../src/traffic/trips";
import { TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, type TrafficZones } from "../src/traffic/zones";
import { generate } from "./scale-cities";

// M6-07: the shape of the share of trips on foot on the scale city of 50,000
// residents, which has houses, flats and towers, shops, offices and
// factories, and a congested travel table. No national figure is the
// target (M6.md): the share falls smoothly with distance, and a dense mixed
// district walks several times more than a district of houses.

let input: TripsInput;
let zones: TrafficZones;
let table: TripTable;

beforeAll(() => {
  const { state } = generate(50_000);
  input = tripsInput(state);
  zones = tripZonesOf(input);
  table = tripsOf(input, zones);
}, 600_000);

describe("the share of trips on foot (M6-07)", () => {
  it("falls with distance, with no step where a pair crosses from one travel zone to the next", () => {
    const splitter = modeSplitterFor(input, zones);
    const out = new Uint16Array(MODES.length);
    // By 100 m of straight distance: the shares on foot summed and the pairs, for pairs in one travel zone, in two, and trips inside one traffic zone.
    const BINS = 26;
    const sums = [new Float64Array(BINS), new Float64Array(BINS), new Float64Array(BINS)];
    const counts = [new Float64Array(BINS), new Float64Array(BINS), new Float64Array(BINS)];
    const joined: number[] = [];
    for (let z = 0; z < TRAFFIC_ZONES; z++) if ((zones.first[z] ?? 0) !== (zones.first[z + 1] ?? 0)) joined.push(z);
    for (const o of joined) {
      for (const d of joined) {
        const bin = Math.floor(straightMetres(zones, o, d) / 100);
        if (bin >= BINS) continue;
        splitPair(splitter, o, d, 1, out);
        // A trip inside one traffic zone is none of the pairs compared: it walks `sameZoneWalkMetres`, all at one distance in the bin, where the bike (M6-11) makes the share fall quickly.
        const across = o === d ? 2 : splitter.travelOf[o] === splitter.travelOf[d] ? 0 : 1;
        (sums[across] as Float64Array)[bin] = ((sums[across] as Float64Array)[bin] ?? 0) + (out[MODE_WALKING] ?? 0);
        (counts[across] as Float64Array)[bin] = ((counts[across] as Float64Array)[bin] ?? 0) + 1;
      }
    }
    const mean = (k: number, bin: number): number => ((sums[k] as Float64Array)[bin] ?? 0) / ((counts[k] as Float64Array)[bin] || 1);
    // Pairs in one travel zone and across two, the same distance apart, walk alike.
    let compared = 0;
    for (let bin = 1; bin < BINS; bin++) {
      if (((counts[0] as Float64Array)[bin] ?? 0) < 300 || ((counts[1] as Float64Array)[bin] ?? 0) < 300) continue;
      expect(Math.abs(mean(0, bin) - mean(1, bin)), `${bin * 100} m`).toBeLessThan(50);
      compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(3);
    // Over all pairs: nearly every trip of a hundred metres or two on foot, falling with distance, none past the longest walk.
    const all = (bin: number): number => sums.reduce((t, a) => t + (a[bin] ?? 0), 0) / counts.reduce((t, a) => t + (a[bin] ?? 0), 0);
    expect(all(1)).toBeGreaterThan(850);
    for (let bin = 2; bin < BINS; bin++) expect(all(bin), `${bin * 100} m`).toBeLessThanOrEqual(all(bin - 1));
    const longest = TRAFFIC_BALANCE.modes.longestWalkMetres.value / TRAFFIC_BALANCE.modes.detourFactor.value;
    expect(all(Math.ceil(longest / 100))).toBe(0);
  });

  it("is several times as large from a dense mixed district as from a district of houses", () => {
    const residents = new Float64Array(TRAFFIC_ZONES);
    const inFlats = new Float64Array(TRAFFIC_ZONES);
    const working = new Float64Array(TRAFFIC_ZONES);
    for (let p = 0; p < input.popFlags.length; p++) {
      const home = input.popHome[p] ?? -1;
      if (((input.popFlags[p] ?? 0) & POP_ALIVE) === 0 || home < 0) continue;
      const z = zones.buildingZone[home] ?? -1;
      if (z < 0) continue;
      residents[z] = (residents[z] ?? 0) + (input.popSize[p] ?? 0);
      if ((BUILDING_TYPES[input.buildingType[home] ?? 0]?.density ?? 1) > 1) inFlats[z] = (inFlats[z] ?? 0) + (input.popSize[p] ?? 0);
    }
    const people = peopleWorking(input).working;
    for (let b = 0; b < people.length; b++) {
      const z = zones.buildingZone[b] ?? -1;
      if (z >= 0) working[z] = (working[z] ?? 0) + (people[b] ?? 0);
    }
    const perCar = TRAFFIC_BALANCE.trips.peoplePerCar.values;
    /** People leaving zone `z` a day by car and on foot. */
    const tripsOut = (z: number): [number, number] => {
      let car = 0;
      let foot = 0;
      for (const c of ["commute", "shopping"] as const) {
        for (let k = table[c].first[z] ?? 0; k < (table[c].first[z + 1] ?? 0); k++) for (let p = 0; p < 4; p++) car += (table[c].cars[k * 4 + p] ?? 0) * perCar[c];
        const w = table.walking[c];
        for (let k = w.first[z] ?? 0; k < (w.first[z + 1] ?? 0); k++) for (let p = 0; p < 4; p++) foot += w.cars[k * 4 + p] ?? 0;
      }
      return [car, foot];
    };
    const houses = [0, 0, 0];
    const mixed = [0, 0, 0];
    for (let z = 0; z < TRAFFIC_ZONES; z++) {
      const r = residents[z] ?? 0;
      if (r < 50) continue;
      // The district: the five by five zones around it.
      let near = 0;
      let jobs = 0;
      const x = z % TRAFFIC_ZONES_PER_SIDE;
      const y = Math.floor(z / TRAFFIC_ZONES_PER_SIDE);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (x + dx < 0 || y + dy < 0 || x + dx >= TRAFFIC_ZONES_PER_SIDE || y + dy >= TRAFFIC_ZONES_PER_SIDE) continue;
          near += residents[(y + dy) * TRAFFIC_ZONES_PER_SIDE + x + dx] ?? 0;
          jobs += working[(y + dy) * TRAFFIC_ZONES_PER_SIDE + x + dx] ?? 0;
        }
      }
      const into = (inFlats[z] ?? 0) === 0 && jobs < 0.2 * near ? houses : (inFlats[z] ?? 0) > 0.5 * r && (working[z] ?? 0) > 0.5 * r ? mixed : null;
      if (!into) continue;
      const [car, foot] = tripsOut(z);
      into[0] = (into[0] ?? 0) + car;
      into[1] = (into[1] ?? 0) + foot;
      into[2] = (into[2] ?? 0) + 1;
    }
    expect(houses[2], "zones in a district of houses").toBeGreaterThanOrEqual(3);
    expect(mixed[2], "zones in a dense mixed district").toBeGreaterThanOrEqual(3);
    const share = (g: number[]): number => (g[1] ?? 0) / ((g[0] ?? 0) + (g[1] ?? 0));
    expect(share(mixed) / share(houses)).toBeGreaterThan(3);
  });
});
