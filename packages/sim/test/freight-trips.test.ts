// M5.7-07 (#949): the freight trips the daily balance sends, on hand-built
// zones (trade-town.ts). Every flow of the balance is freight: raw
// materials from a plant's zone to a factory's, goods from a factory's zone
// to a shop's, exports out to a connection and imports in from one, a trip
// for each load.

import { describe, expect, it } from "vitest";
import { PERIODS, TRAFFIC_BALANCE } from "../src/traffic/balance";
import { tradeOf, type TradeBalance } from "../src/traffic/trade";
import { TRADE_GOODS, tradeIndex } from "../src/traffic/trade-figures";
import { CAR_UNITS, OUTSIDE_DESTINATION, tripsOf, type TripTable } from "../src/traffic/trips";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { town, zoneAt, type Place } from "./trade-town";

const P = PERIODS.length;

/** The freight table's pairs: origin, destination, the day's loads (its periods added up), of them raw materials, and its periods. */
function freightPairs(table: TripTable): { o: number; d: number; day: number; materials: number; cars: number[] }[] {
  const f = table.freight;
  const out: { o: number; d: number; day: number; materials: number; cars: number[] }[] = [];
  for (let o = 0; o < f.first.length - 1; o++) {
    for (let k = f.first[o] ?? 0; k < (f.first[o + 1] ?? 0); k++) {
      const cars = [...f.cars.subarray(k * P, (k + 1) * P)];
      out.push({ o, d: f.to[k] ?? 0, day: cars.reduce((a, b) => a + b, 0), materials: table.freightMaterials[k] ?? 0, cars });
    }
  }
  return out;
}

/** The town of `places`, its balance and its trip table, built from one copy. */
function freightOf(places: readonly Place[], outside = true): { balance: TradeBalance; table: TripTable } {
  const { input, zones } = town(places, outside);
  const balance = tradeOf(input, zones);
  return { balance, table: tripsOf(input, zones) };
}

/** `body` with the chain's rates set to `rates`, put back after, so the tests do not move with the placeholders. */
function withRates<T>(rates: { plantMakes: number; factoryTakes: number; factoryMakes: number; shopTakes: number }, body: () => T): T {
  const values = TRAFFIC_BALANCE.chain.perJob.values;
  const was = { ...values };
  Object.assign(values, rates);
  try {
    return body();
  } finally {
    Object.assign(values, was);
  }
}

const RATES = { plantMakes: 0.3, factoryTakes: 0.3, factoryMakes: 0.3, shopTakes: 0.1 };

/** A busy town: plants, factories and shops on the main road, and an island of its own. */
const BUSY: Place[] = [
  { col: 3, plant: 25 },
  { col: 5, factory: 40, shop: 12 },
  { col: 8, shop: 70, tower: 30 },
  { col: 9, plant: 8, factory: 9 },
  { col: 14, factory: 33 },
  { col: 20, shop: 50 },
  { col: 30, plant: 12, island: true },
  { col: 32, factory: 20, island: true },
  { col: 33, shop: 31, island: true },
];

describe("freight trips from the daily balance (#949)", () => {
  it("brings in all of a town's freight through a connection when it has shops and no industry", () => {
    const { balance, table } = withRates(RATES, () => freightOf([{ col: 10, shop: 30 }, { col: 14, shop: 12, tower: 20 }]));
    const pairs = freightPairs(table);
    expect(pairs.length).toBeGreaterThan(0);
    for (const p of pairs) {
      expect(p.o, `${p.o} to ${p.d}`).toBeGreaterThanOrEqual(OUTSIDE_DESTINATION);
      expect(p.d).toBeLessThan(OUTSIDE_DESTINATION);
      expect(p.materials).toBe(0);
    }
    expect(pairs.reduce((a, p) => a + p.day, 0)).toBe(balance.totals[tradeIndex(0, "goods", "need")]);
  });

  it("sends all of a town's freight out through a connection when it has plants and nothing to take their raw materials", () => {
    const { balance, table } = withRates(RATES, () => freightOf([{ col: 10, plant: 30 }, { col: 20, plant: 5 }]));
    const pairs = freightPairs(table);
    expect(pairs.length).toBe(2);
    for (const p of pairs) {
      expect(p.o).toBeLessThan(OUTSIDE_DESTINATION);
      expect(p.d).toBe(OUTSIDE_DESTINATION);
      // Raw materials, every load.
      expect(p.materials).toBe(p.day);
    }
    expect(pairs.reduce((a, p) => a + p.day, 0)).toBe(balance.totals[tradeIndex(0, "materials", "made")]);
  });

  it("sends nothing through a connection from a town in balance, and carries each thing from its maker to its taker", () => {
    // A plant makes what the factory takes, and the factory what the shop takes.
    const { balance, table } = withRates(RATES, () =>
      freightOf([
        { col: 10, plant: 10 },
        { col: 11, factory: 10 },
        { col: 12, shop: 30 },
      ]),
    );
    for (const good of TRADE_GOODS) {
      expect(balance.totals[tradeIndex(0, good, "imported")], good).toBe(0);
      expect(balance.totals[tradeIndex(0, good, "exported")], good).toBe(0);
    }
    const pairs = freightPairs(table);
    expect(pairs.map((p) => [p.o, p.d, p.day, p.materials])).toEqual([
      [zoneAt(10), zoneAt(11), 3000, 3000],
      [zoneAt(11), zoneAt(12), 3000, 0],
    ]);
  });

  it("adds up to the balance's flows exactly, pair by pair, thing by thing and period by period", () => {
    const { input, zones } = town(BUSY);
    const balance = tradeOf(input, zones);
    const table = tripsOf(input, zones);
    // What the balance moves, by pair "origin>destination": all of it, and the raw materials.
    const want = new Map<string, { day: number; materials: number }>();
    const put = (o: number, d: number, loads: number, materials: boolean): void => {
      const key = `${o}>${d}`;
      const w = want.get(key) ?? { day: 0, materials: 0 };
      w.day += loads;
      if (materials) w.materials += loads;
      want.set(key, w);
    };
    TRADE_GOODS.forEach((good, g) => {
      const links = balance.links[g];
      if (!links) throw new Error("no links");
      for (let k = 0; k < links.loads.length; k++) put(links.from[k] ?? 0, links.to[k] ?? 0, links.loads[k] ?? 0, good === "materials");
      // The town has one connection, so every import and export is all of it.
      for (let z = 0; z < TRAFFIC_ZONES; z++) {
        const imported = balance.zones[tradeIndex(z, good, "imported")] ?? 0;
        const exported = balance.zones[tradeIndex(z, good, "exported")] ?? 0;
        if (imported > 0) put(OUTSIDE_DESTINATION, z, imported, good === "materials");
        if (exported > 0) put(z, OUTSIDE_DESTINATION, exported, good === "materials");
      }
    });
    const pairs = freightPairs(table);
    expect(new Map(pairs.map((p) => [`${p.o}>${p.d}`, { day: p.day, materials: p.materials }]))).toEqual(want);
    // The town trades every way: local links of both things, imports and exports, and an island that trades with nobody outside.
    expect(pairs.some((p) => p.o >= OUTSIDE_DESTINATION)).toBe(true);
    expect(pairs.some((p) => p.d >= OUTSIDE_DESTINATION)).toBe(true);
    expect(pairs.some((p) => p.materials > 0 && p.o < OUTSIDE_DESTINATION && p.d < OUTSIDE_DESTINATION)).toBe(true);
    expect(pairs.some((p) => p.materials === 0 && p.o < OUTSIDE_DESTINATION && p.d < OUTSIDE_DESTINATION)).toBe(true);
    expect(pairs.some((p) => p.o === zoneAt(32) && p.d === zoneAt(33))).toBe(true);
    // Each period its share of the day rounded down, and the largest share's period what that leaves.
    const share = PERIODS.map((q) => TRAFFIC_BALANCE.periods.share.freight[q]);
    const largest = share.indexOf(Math.max(...share));
    for (const p of pairs) {
      p.cars.forEach((c, q) => {
        if (q !== largest) expect(c).toBe(Math.floor(p.day * (share[q] ?? 0)));
      });
    }
    // Over the city, the trips are every load the balance moves, local, imported and exported.
    let moved = 0;
    for (const good of TRADE_GOODS) for (const flow of ["local", "imported", "exported"] as const) moved += balance.totals[tradeIndex(0, good, flow)] ?? 0;
    expect(pairs.reduce((a, p) => a + p.day, 0)).toBe(moved);
    expect(CAR_UNITS).toBe(1000);
  });

  it("keeps the rows ascending, imports in rows after the zones', and drops nothing of the balance's", () => {
    const { table } = withRates(RATES, () => freightOf(BUSY));
    const f = table.freight;
    expect(f.first.length).toBe(TRAFFIC_ZONES + 1 + 1);
    expect(f.first[f.first.length - 1]).toBe(f.to.length);
    expect(table.freightMaterials.length).toBe(f.to.length);
    for (let o = 0; o < f.first.length - 1; o++) {
      const row = [...f.to.subarray(f.first[o] ?? 0, f.first[o + 1] ?? 0)];
      expect(row).toEqual([...new Set(row)].sort((a, b) => a - b));
      // An import goes to a zone, never on to another connection.
      if (o >= OUTSIDE_DESTINATION) for (const d of row) expect(d).toBeLessThan(OUTSIDE_DESTINATION);
    }
    expect(table.droppedCars[2]).toBe(0);
    expect(table.unservedCars[2]).toBe(0);
  });

  it("sends no freight through a connection from a town whose road reaches none, only its local links", () => {
    const { balance, table } = withRates(RATES, () => freightOf(BUSY, false));
    const pairs = freightPairs(table);
    expect(table.freight.first.length).toBe(TRAFFIC_ZONES + 1);
    for (const p of pairs) expect(p.o < OUTSIDE_DESTINATION && p.d < OUTSIDE_DESTINATION).toBe(true);
    let local = 0;
    for (const good of TRADE_GOODS) local += balance.totals[tradeIndex(0, good, "local")] ?? 0;
    expect(pairs.reduce((a, p) => a + p.day, 0)).toBe(local);
    // What the balance could not trade is unmet and unsold there, not freight.
    expect(balance.totals[tradeIndex(0, "goods", "unmet")]).toBeGreaterThan(0);
  });

  it("splits a zone's imports between the connections it reaches by the drive, the largest share taking what rounding left", () => {
    const { input, zones } = town([{ col: 10, shop: 37 }]);
    // A second connection on the same road, at the far end: the shop is nearer the first.
    const nodes = input.nodeX.length;
    const far = nodes;
    input.nodeX = Float64Array.from([...input.nodeX, 12000 - 1]);
    input.nodeZ = Float64Array.from([...input.nodeZ, input.nodeZ[0] ?? 0]);
    input.nodeFlags = Uint8Array.from([...input.nodeFlags, input.nodeFlags[0] ?? 0]);
    input.segA = Int32Array.from([...input.segA, nodes - 1]);
    input.segB = Int32Array.from([...input.segB, far]);
    for (const key of ["segType", "segNetwork", "segFlags"] as const) input[key] = Uint8Array.from([...input[key], input[key][0] ?? 0]);
    input.segLevelA = Uint8Array.from([...input.segLevelA, 0]);
    input.segLevelB = Uint8Array.from([...input.segLevelB, 0]);
    // The town's builder gives the one zone's road a segment from the connection already.
    expect(input.segA.length).toBe(2);
    input.connections = Int32Array.of(input.connections[0] ?? 0, far);
    const balance = tradeOf(input, zones);
    const table = tripsOf(input, zones);
    const need = balance.zones[tradeIndex(zoneAt(10), "goods", "imported")] ?? 0;
    expect(need).toBeGreaterThan(0);
    const pairs = freightPairs(table);
    expect(pairs.map((p) => p.o)).toEqual([OUTSIDE_DESTINATION, OUTSIDE_DESTINATION + 1]);
    const [near, away] = pairs;
    expect((near?.day ?? 0) + (away?.day ?? 0)).toBe(need);
    expect(near?.day ?? 0).toBeGreaterThan(away?.day ?? 0);
    expect(away?.day ?? 0).toBeGreaterThan(0);
  });
});
