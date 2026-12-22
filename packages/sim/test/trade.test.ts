// M5.7-06 (#948): the daily balance on hand-built zones. Each test lays
// zones along a row of the traffic grid, each joined to the roads at one node
// at its middle: the main road, which an outside connection is on, or an
// island road that reaches none. Each building has as many pops of one
// person working there as it has people working, and the balance reads its
// drives as straight lines at street speed, as a copy with no travel table
// does.

import { describe, expect, it } from "vitest";
import { BUILDING_TYPES } from "../src/buildings/balance";
import { BUILDING_ALIVE } from "../src/buildings/buildings";
import { jobsByKind } from "../src/buildings/jobs";
import { NO_HOME, POP_ALIVE } from "../src/pops/pops";
import { NETWORK_ROAD, NODE_ALIVE, SEG_ALIVE } from "../src/roads/network";
import { roadTypeIndex } from "../src/roads/balance";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { tradeOf, type TradeBalance } from "../src/traffic/trade";
import { LOAD_UNITS, TRADE_FIGURES, TRADE_FLOWS, TRADE_GOODS, tradeIndex, tradeSample, type TradeFlow, type TradeGood } from "../src/traffic/trade-figures";
import type { TripsInput } from "../src/traffic/trips";
import { TRAVEL_ZONES } from "../src/travel-times";
import { TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, type TrafficZones } from "../src/traffic/zones";

const RATES = TRAFFIC_BALANCE.chain.perJob.values;
const PLANT = BUILDING_TYPES.findIndex((t) => t.makes === "materials");
const FACTORY = BUILDING_TYPES.findIndex((t) => t.makes === "goods");
const SHOP = BUILDING_TYPES.findIndex((t) => t.zone === "commercial");
/** A mixed building at density 3, whose jobs are half shop and half office. */
const TOWER = BUILDING_TYPES.findIndex((t) => t.zone === "mixed" && t.density === 3);
const STREET = roadTypeIndex("street");
/** The row of the grid the zones are on, in the middle of the map. */
const ROW = TRAFFIC_ZONES_PER_SIDE / 2;

/** A zone of the town: its column on the row, the people working at its plant, factory and shop, and whether it is on the island road. */
interface Place {
  col: number;
  plant?: number;
  factory?: number;
  shop?: number;
  tower?: number;
  island?: boolean;
}

const zoneAt = (col: number): number => ROW * TRAFFIC_ZONES_PER_SIDE + col;

/** The assignment job's copy of a town of `places`, and its traffic zones. With `outside` false the main road reaches no connection either. */
function town(places: readonly Place[], outside = true, travelSeconds?: number): { input: TripsInput; zones: TrafficZones } {
  const nodeX: number[] = [];
  const nodeZ: number[] = [];
  const segA: number[] = [];
  const segB: number[] = [];
  const node = (x: number, z: number): number => {
    nodeX.push(x);
    nodeZ.push(z);
    return nodeX.length - 1;
  };
  const centre = (col: number): number => (col + 0.5) * TRAFFIC_ZONE_SIZE;
  const middle = centre(ROW);
  // The outside connection, on the main road, west of every zone.
  const connection = node(1, middle);
  const last: Record<"main" | "island", number> = { main: connection, island: -1 };
  const joinOf = new Map<number, number>();
  for (const place of [...places].sort((a, b) => a.col - b.col)) {
    const n = node(centre(place.col), middle);
    joinOf.set(place.col, n);
    const road = place.island ? "island" : "main";
    if (last[road] >= 0) {
      segA.push(last[road]);
      segB.push(n);
    }
    last[road] = n;
  }
  const segs = segA.length;

  const buildingType: number[] = [];
  const buildingZone: number[] = [];
  const popWork: number[] = [];
  for (const place of places) {
    for (const [type, people] of [
      [PLANT, place.plant ?? 0],
      [FACTORY, place.factory ?? 0],
      [SHOP, place.shop ?? 0],
      [TOWER, place.tower ?? 0],
    ] as const) {
      if (people === 0) continue;
      const id = buildingType.length;
      buildingType.push(type);
      buildingZone.push(zoneAt(place.col));
      for (let k = 0; k < people; k++) popWork.push(id);
    }
  }
  const buildings = buildingType.length;
  const pops = popWork.length;

  const first = new Int32Array(TRAFFIC_ZONES + 1);
  const joinNode: number[] = [];
  const centreX = new Float64Array(TRAFFIC_ZONES);
  const centreZ = new Float64Array(TRAFFIC_ZONES);
  const perZone = new Int32Array(TRAFFIC_ZONES);
  for (const z of buildingZone) perZone[z] = (perZone[z] ?? 0) + 1;
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    const col = z - ROW * TRAFFIC_ZONES_PER_SIDE;
    const n = z >= ROW * TRAFFIC_ZONES_PER_SIDE && z < (ROW + 1) * TRAFFIC_ZONES_PER_SIDE ? joinOf.get(col) : undefined;
    if (n !== undefined) {
      joinNode.push(n);
      centreX[z] = centre(col);
      centreZ[z] = middle;
    }
    first[z + 1] = joinNode.length;
  }
  const zones: TrafficZones = {
    buildingZone: Int32Array.from(buildingZone),
    buildings: perZone,
    centreX,
    centreZ,
    outside: new Uint8Array(TRAFFIC_ZONES),
    first,
    node: Int32Array.from(joinNode),
    weight: new Int32Array(joinNode.length).fill(1),
    startSeconds: new Float64Array(joinNode.length),
  };
  const nodes = nodeX.length;
  const input: TripsInput = {
    nodeX: Float64Array.from(nodeX),
    nodeZ: Float64Array.from(nodeZ),
    nodeFlags: new Uint8Array(nodes).fill(NODE_ALIVE),
    segA: Int32Array.from(segA),
    segB: Int32Array.from(segB),
    segType: new Uint8Array(segs).fill(STREET),
    segNetwork: new Uint8Array(segs).fill(NETWORK_ROAD),
    segLevelA: new Uint8Array(segs),
    segLevelB: new Uint8Array(segs),
    segFlags: new Uint8Array(segs).fill(SEG_ALIVE),
    typeClass: new Uint8Array(0),
    typeSlots: new Uint8Array(0),
    typeNumber: new Int32Array(0),
    lotPlaced: new Uint8Array(buildings).fill(1),
    lotX: new Float64Array(buildings),
    lotZ: new Float64Array(buildings),
    lotFirstSeg: new Int32Array(buildings),
    buildingFlags: new Uint8Array(buildings).fill(BUILDING_ALIVE),
    buildingType: Uint16Array.from(buildingType),
    popFlags: new Uint8Array(pops).fill(POP_ALIVE),
    popHome: new Int32Array(pops).fill(NO_HOME),
    popWork: Int32Array.from(popWork),
    popSize: new Uint8Array(pops).fill(1),
    popChildren: new Uint8Array(pops),
    popWealth: new Uint8Array(pops),
    connections: outside ? Int32Array.of(connection) : new Int32Array(0),
    // With `travelSeconds`, a travel table that puts every pair of 500 m zones that far apart.
    travelTable: travelSeconds === undefined ? new Uint16Array(0) : new Uint16Array(TRAVEL_ZONES * TRAVEL_ZONES).fill(travelSeconds),
    travelSources: travelSeconds === undefined ? new Int32Array(0) : new Int32Array(TRAVEL_ZONES).fill(connection),
  };
  return { input, zones };
}

/** What `people` working at the rate `rate` come to, in thousandths of a load, as the balance rounds it. */
const loads = (people: number, rate: number): number => Math.floor(people * rate * LOAD_UNITS + 0.5);

/** One figure of zone `col`'s, or the city's with no column. */
function figure(balance: TradeBalance, good: TradeGood, flow: TradeFlow, col?: number): number {
  return col === undefined ? (balance.totals[tradeIndex(0, good, flow)] ?? 0) : (balance.zones[tradeIndex(zoneAt(col), good, flow)] ?? 0);
}

function balanceOf(places: readonly Place[], outside = true, travelSeconds?: number): TradeBalance {
  const { input, zones } = town(places, outside, travelSeconds);
  return tradeOf(input, zones);
}

/** Holds the balance's sums exactly: in each zone and the city, the need met or left and what was made taken or left, and local trade adding up. */
function expectBalanced(balance: TradeBalance): void {
  const at = (z: number, good: TradeGood, flow: TradeFlow, of: Float64Array = balance.zones): number => of[z * TRADE_FIGURES + TRADE_GOODS.indexOf(good) * TRADE_FLOWS.length + TRADE_FLOWS.indexOf(flow)] ?? 0;
  for (const good of TRADE_GOODS) {
    for (let z = 0; z <= TRAFFIC_ZONES; z++) {
      const of = z === TRAFFIC_ZONES ? balance.totals : balance.zones;
      const k = z === TRAFFIC_ZONES ? 0 : z;
      expect(at(k, good, "need", of), `zone ${z} ${good}`).toBe(at(k, good, "local", of) + at(k, good, "imported", of) + at(k, good, "unmet", of));
      expect(at(k, good, "made", of), `zone ${z} ${good}`).toBe(at(k, good, "supplied", of) + at(k, good, "exported", of) + at(k, good, "unsold", of));
    }
    const t = balance.totals;
    expect(at(0, good, "local", t)).toBe(at(0, good, "supplied", t));
    // What is made plus imports is what is taken plus exports plus what is unsold.
    expect(at(0, good, "made", t) + at(0, good, "imported", t)).toBe(at(0, good, "local", t) + at(0, good, "imported", t) + at(0, good, "exported", t) + at(0, good, "unsold", t));
    // Every need is what was taken, locally or imported, plus what is unmet.
    expect(at(0, good, "need", t)).toBe(at(0, good, "local", t) + at(0, good, "imported", t) + at(0, good, "unmet", t));
  }
  for (let i = 0; i < TRADE_FIGURES; i++) {
    let sum = 0;
    for (let z = 0; z < TRAFFIC_ZONES; z++) sum += balance.zones[z * TRADE_FIGURES + i] ?? 0;
    expect(balance.totals[i]).toBe(sum);
    expect(Number.isSafeInteger(balance.totals[i])).toBe(true);
  }
}

describe("the daily balance on hand-built zones (#948)", () => {
  it("has a materials plant, a factory and a shop type to build towns from", () => {
    expect(PLANT).toBeGreaterThanOrEqual(0);
    expect(FACTORY).toBeGreaterThanOrEqual(0);
    expect(SHOP).toBeGreaterThanOrEqual(0);
  });

  it("feeds a factory beside a plant that makes enough, importing nothing", () => {
    const balance = balanceOf([
      { col: 10, plant: 20 },
      { col: 11, factory: 20 },
    ]);
    expect(figure(balance, "materials", "need", 11)).toBe(loads(20, RATES.factoryTakes));
    expect(figure(balance, "materials", "local", 11)).toBe(loads(20, RATES.factoryTakes));
    expect(figure(balance, "materials", "imported")).toBe(0);
    expect(figure(balance, "materials", "exported")).toBe(loads(20, RATES.plantMakes) - loads(20, RATES.factoryTakes));
    // With no shop, the factory's goods leave the city.
    expect(figure(balance, "goods", "made", 11)).toBe(loads(20, RATES.factoryMakes));
    expect(figure(balance, "goods", "exported", 11)).toBe(loads(20, RATES.factoryMakes));
    expectBalanced(balance);
  });

  it("imports every load a factory alone needs, and the factory makes all its goods from them", () => {
    const balance = balanceOf([
      { col: 10, factory: 30 },
      { col: 12, shop: 10 },
    ]);
    expect(figure(balance, "materials", "imported", 10)).toBe(loads(30, RATES.factoryTakes));
    expect(figure(balance, "materials", "local")).toBe(0);
    expect(figure(balance, "goods", "made", 10)).toBe(loads(30, RATES.factoryMakes));
    // The shop takes its goods from the factory, and the rest leaves.
    expect(figure(balance, "goods", "local", 12)).toBe(loads(10, RATES.shopTakes));
    expect(figure(balance, "goods", "exported", 10)).toBe(loads(30, RATES.factoryMakes) - loads(10, RATES.shopTakes));
    expectBalanced(balance);
  });

  it("exports everything a plant alone makes", () => {
    const balance = balanceOf([{ col: 20, plant: 15 }]);
    expect(figure(balance, "materials", "made", 20)).toBe(loads(15, RATES.plantMakes));
    expect(figure(balance, "materials", "exported", 20)).toBe(loads(15, RATES.plantMakes));
    expect(figure(balance, "materials", "supplied")).toBe(0);
    expect(figure(balance, "goods", "need")).toBe(0);
    expectBalanced(balance);
  });

  it("cuts two factories sharing a plant too small for both by the same ratio, and imports the rest", () => {
    const balance = balanceOf([
      { col: 9, factory: 10 },
      { col: 10, plant: 10 },
      { col: 12, factory: 20 },
    ]);
    const made = loads(10, RATES.plantMakes);
    const a = loads(10, RATES.factoryTakes);
    const b = loads(20, RATES.factoryTakes);
    expect(a + b).toBeGreaterThan(made);
    // Each asked the plant for its whole need, the only plant in reach.
    // Each cut by the same ratio, to within the thousandth the rounding leaves, and the plant taken whole.
    expect(Math.abs(figure(balance, "materials", "local", 9) - (a * made) / (a + b))).toBeLessThanOrEqual(1);
    expect(Math.abs(figure(balance, "materials", "local", 12) - (b * made) / (a + b))).toBeLessThanOrEqual(1);
    expect(figure(balance, "materials", "local", 9) + figure(balance, "materials", "local", 12)).toBe(made);
    expect(figure(balance, "materials", "imported", 9)).toBe(a - figure(balance, "materials", "local", 9));
    expect(figure(balance, "materials", "supplied", 10)).toBe(made);
    expect(figure(balance, "materials", "exported")).toBe(0);
    expectBalanced(balance);
  });

  it("leaves nothing exported at a maker asked for more than it makes, however the cut rounds", () => {
    // Three factories whose cut shares each round down.
    const balance = balanceOf([
      { col: 9, factory: 7 },
      { col: 10, plant: 1 },
      { col: 11, factory: 11 },
      { col: 12, factory: 13 },
    ]);
    expect(figure(balance, "materials", "supplied", 10)).toBe(loads(1, RATES.plantMakes));
    expect(figure(balance, "materials", "exported")).toBe(0);
    expectBalanced(balance);
  });

  it("counts only the shop jobs of a mixed building as taking goods, not its offices", () => {
    const people = 40;
    const shopJobs = jobsByKind(BUILDING_TYPES[TOWER] as (typeof BUILDING_TYPES)[number], people).commercial;
    expect(shopJobs).toBeLessThan(people);
    const balance = balanceOf([{ col: 20, tower: people }]);
    expect(figure(balance, "goods", "need", 20)).toBe(loads(shopJobs, RATES.shopTakes));
  });

  it("splits a need over the plants in reach by what each makes and the drive, the largest share taking what rounding left", () => {
    const balance = balanceOf([
      { col: 10, plant: 40 },
      { col: 12, factory: 7 },
      { col: 14, plant: 40 },
      { col: 15, plant: 40 },
    ]);
    const need = loads(7, RATES.factoryTakes);
    const from = [10, 14, 15].map((col) => figure(balance, "materials", "supplied", col));
    expect(from.reduce((a, b) => a + b, 0)).toBe(need);
    // Every plant in reach gives some; the nearer of two plants that make the same gives more.
    for (const share of from) expect(share).toBeGreaterThan(0);
    expect(from[1]).toBeGreaterThan(from[2] as number);
    expect(figure(balance, "materials", "imported")).toBe(0);
    expectBalanced(balance);
  });

  it("does not reach a plant past freight's longest drive, and imports instead", () => {
    const far = TRAFFIC_BALANCE.sparse.longestDriveSeconds.values.freight;
    const balance = balanceOf(
      [
        { col: 1, plant: 30 },
        { col: TRAFFIC_ZONES_PER_SIDE - 2, factory: 10 },
      ],
      true,
      far + 1,
    );
    expect(figure(balance, "materials", "local")).toBe(0);
    expect(figure(balance, "materials", "imported")).toBe(loads(10, RATES.factoryTakes));
    expect(figure(balance, "materials", "exported")).toBe(loads(30, RATES.plantMakes));
    expectBalanced(balance);
  });

  it("trades nothing in a zone whose road reaches no outside connection", () => {
    const balance = balanceOf([
      { col: 10, plant: 10 },
      { col: 30, factory: 30, island: true },
      { col: 31, plant: 5, island: true },
      { col: 32, shop: 40, island: true },
    ]);
    for (const col of [30, 31, 32]) {
      for (const good of TRADE_GOODS) {
        expect(figure(balance, good, "imported", col)).toBe(0);
        expect(figure(balance, good, "exported", col)).toBe(0);
      }
    }
    // The island's factory takes the island's plant's raw materials, never the main road's.
    expect(figure(balance, "materials", "local", 30)).toBe(loads(5, RATES.plantMakes));
    expect(figure(balance, "materials", "unmet", 30)).toBe(loads(30, RATES.factoryTakes) - loads(5, RATES.plantMakes));
    expect(figure(balance, "materials", "exported", 10)).toBe(loads(10, RATES.plantMakes));
    // It makes goods only from what it got.
    expect(figure(balance, "goods", "made", 30)).toBe(Math.floor((loads(30, RATES.factoryMakes) * loads(5, RATES.plantMakes)) / loads(30, RATES.factoryTakes)));
    expectBalanced(balance);
  });

  it("leaves a town with no road outside with its shops' whole need unmet when it has no factory", () => {
    const balance = balanceOf(
      [
        { col: 20, shop: 25 },
        { col: 21, shop: 5 },
      ],
      false,
    );
    expect(figure(balance, "goods", "need")).toBe(loads(25, RATES.shopTakes) + loads(5, RATES.shopTakes));
    expect(figure(balance, "goods", "unmet")).toBe(figure(balance, "goods", "need"));
    expect(figure(balance, "goods", "imported")).toBe(0);
    expectBalanced(balance);
  });

  it("leaves a factory in a town with no road outside with the goods its shops do not take unsold", () => {
    const balance = balanceOf(
      [
        { col: 20, plant: 40 },
        { col: 21, factory: 40 },
        { col: 22, shop: 10 },
      ],
      false,
    );
    const goods = loads(40, RATES.factoryMakes);
    expect(figure(balance, "materials", "unmet")).toBe(0);
    expect(figure(balance, "goods", "made")).toBe(goods);
    expect(figure(balance, "goods", "local", 22)).toBe(loads(10, RATES.shopTakes));
    expect(figure(balance, "goods", "unsold", 21)).toBe(goods - loads(10, RATES.shopTakes));
    expect(figure(balance, "goods", "exported")).toBe(0);
    expectBalanced(balance);
  });

  it("holds every sum exactly on a busy town, and gives the same bytes every run", () => {
    const places: Place[] = [];
    for (let col = 2; col < 46; col += 1) {
      const k = (col * 7) % 11;
      places.push({ col, plant: k % 3 === 0 ? 3 + k : 0, factory: k % 4 === 1 ? 5 + k : 0, shop: k % 2 === 0 ? 1 + k : 0, island: col % 9 === 0 });
    }
    const balance = balanceOf(places);
    expectBalanced(balance);
    expect(figure(balance, "materials", "local")).toBeGreaterThan(0);
    expect(figure(balance, "goods", "local")).toBeGreaterThan(0);
    expect(figure(balance, "materials", "unmet") + figure(balance, "goods", "unsold")).toBeGreaterThan(0);
    const again = balanceOf(places);
    expect(Array.from(again.zones)).toEqual(Array.from(balance.zones));
    expect(Array.from(again.totals)).toEqual(Array.from(balance.totals));
  });

  it("gives the history the shares the city did not make for itself, in thousandths", () => {
    const balance = balanceOf([
      { col: 10, plant: 10 },
      { col: 11, factory: 40 },
      { col: 12, shop: 30 },
    ]);
    const sample = tradeSample(balance.totals);
    const materials = figure(balance, "materials", "imported") / figure(balance, "materials", "need");
    expect(sample.materialsImported).toBe(Math.floor(materials * 1000 + 0.5));
    expect(sample.goodsImported).toBe(0);
    expect(tradeSample(new Float64Array(0))).toEqual({ materialsImported: 0, goodsImported: 0 });
  });
});
