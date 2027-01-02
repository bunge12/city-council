import { beforeAll, describe, expect, it } from "vitest";
import {
  BUILDING_TYPES,
  buildingJobs,
  cellAt,
  createState,
  deserialize,
  findLot,
  hashState,
  serialize,
  step,
  submit,
  type SimState,
} from "../src/index";
import { addBuilding, buildingIdLimit } from "../src/buildings/buildings";
import { NO_HOME, NO_WORK, POP_ALIVE, addPop, setPopWork, workersFor } from "../src/pops/pops";
import { TIME_BALANCE } from "../src/index";
import trafficJson from "../balance/traffic.json";
import { PERIODS, TRAFFIC_BALANCE, checkTrafficBalance, type Period } from "../src/traffic/balance";
import { NO_ZONE, TRAFFIC_ZONES, buildTrafficZones, buildTrafficZonesFrom } from "../src/traffic/zones";
import { CAR_UNITS, OUTSIDE_DESTINATION, TRIP_CLASSES, tripTableData, tripZonesOf, tripsInput, tripsOf, type ClassTrips, type TripTable, type TripsInput } from "../src/traffic/trips";
import { tradeOf } from "../src/traffic/trade";
import { TRADE_GOODS, tradeIndex } from "../src/traffic/trade-figures";
import { credited } from "./credited";
import { withoutWalking } from "./modes-helper";
import { FULL_DEMAND, holdDemand } from "./demand-helper";

// M5-12: the trip table, on a small town grown on seed 2026 south of its
// north outside connection (economy-towns.ts): a street in from the
// connection's stub and a quarter of 4 by 4 street blocks of homes, shops,
// offices and factories, grown for a month with every bar held full.

const DAY = TIME_BALANCE.ticksPerDay;
const STUB = { x: 5592, z: 200 };
const GATE = { x: 5592, z: 960 };
const SPACING = 96;
/** Blocks by letter, rows north to south: r homes, c shops, o offices, i factories. */
const QUARTER = ["rcri", "rorr", "rrcr", "orri"];
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const command = { seq: ++seq, playerId: "p1", type, payload };
  const result = submit(state, command);
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(command.seq);
}

function grownTown(): SimState {
  const state = credited(createState(2026));
  send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
  const x = GATE.x - 2 * SPACING;
  const z = GATE.z;
  send(state, "BuildRoadGrid", {
    origin: { x, z },
    along: { x: x + 4 * SPACING, z },
    across: { x, z: z + 4 * SPACING },
    depth: SPACING - 12,
    width: SPACING - 12,
    type: "street",
  });
  QUARTER.forEach((line, row) =>
    [...line].forEach((letter, col) => {
      const bx = x + col * SPACING;
      const mid = z + row * SPACING + SPACING / 2;
      send(state, "ZoneCells", { zone: LETTER[letter], density: 1, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] });
    }),
  );
  holdDemand(FULL_DEMAND, () => {
    for (let k = 0; k < 30 * DAY; k++) step(state);
  });
  return state;
}

/** Each class's cars in each period, summed over the table, and its pairs. */
function totals(c: ClassTrips): { cars: number[]; pairs: number } {
  const cars = PERIODS.map(() => 0);
  for (let k = 0; k < c.to.length; k++) for (let p = 0; p < PERIODS.length; p++) cars[p] = (cars[p] ?? 0) + (c.cars[k * PERIODS.length + p] ?? 0);
  return { cars, pairs: c.to.length };
}

/**
 * A class's trips by every mode in each period, in thousandths of a car's
 * worth: its cars, and for commutes and shopping its people on foot over the
 * people in a car (M6-07). Its pairs are those of both tables.
 */
function everyMode(table: TripTable, c: (typeof TRIP_CLASSES)[number]): { cars: number[]; pairs: number } {
  const driving = totals(table[c]);
  if (c === "freight") return driving;
  const walking = totals(table.walking[c]);
  // And the people on bikes (M6-11).
  const cycling = table.cycling ? totals(table.cycling[c]) : { cars: [], pairs: 0 };
  const perCar = TRAFFIC_BALANCE.trips.peoplePerCar.values[c];
  return { cars: driving.cars.map((x, p) => x + ((walking.cars[p] ?? 0) + (cycling.cars[p] ?? 0)) / perCar), pairs: driving.pairs + walking.pairs + cycling.pairs };
}

/** By pair "origin>destination": its cars in each period. */
function pairs(c: ClassTrips): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (let o = 0; o < c.first.length - 1; o++) {
    for (let k = c.first[o] ?? 0; k < (c.first[o + 1] ?? 0); k++) {
      out.set(`${o}>${c.to[k]}`, [...c.cars.subarray(k * PERIODS.length, (k + 1) * PERIODS.length)]);
    }
  }
  return out;
}

/** What the trips should come to from the rates in traffic.json, read off the state's pops and buildings without the trips code. Freight here is an office's alone: the rest is the daily balance's (freight-trips.test.ts). */
function expected(state: SimState): { commute: number[]; shopping: number[]; freight: number[]; workers: number; households: number; factoryJobs: number; officeJobs: number } {
  const t = TRAFFIC_BALANCE.trips;
  const share = TRAFFIC_BALANCE.periods.share;
  const p = state.pops;
  const working = new Map<number, number>();
  let workers = 0;
  // Workers in industry commute by the industry shares (M5.7-09).
  let shiftWorkers = 0;
  let households = 0;
  let shopTrips = 0;
  const rate = [t.shoppingPerHousehold.values.low, t.shoppingPerHousehold.values.medium, t.shoppingPerHousehold.values.high];
  for (let id = 0; id < p.flags.length; id++) {
    if (((p.flags[id] ?? 0) & POP_ALIVE) === 0 || p.home[id] === NO_HOME) continue;
    const size = p.size[id] ?? 0;
    const density = BUILDING_TYPES[state.buildings.type[p.home[id] ?? 0] ?? 0]?.density ?? 1;
    const h = density <= 1 || size <= t.peoplePerHousehold.value ? 1 : size / t.peoplePerHousehold.value;
    households += h;
    shopTrips += h * (rate[p.wealth[id] ?? 0] ?? 0);
    const work = p.work[id] ?? NO_WORK;
    if (work === NO_WORK) continue;
    const w = workersFor(size, p.children[id] ?? 0);
    workers += w;
    if (BUILDING_TYPES[state.buildings.type[work] ?? 0]?.zone === "industrial") shiftWorkers += w;
    working.set(work, (working.get(work) ?? 0) + w);
  }
  let factoryJobs = 0;
  let officeJobs = 0;
  for (const [id, w] of working) {
    const zone = BUILDING_TYPES[state.buildings.type[id] ?? 0]?.zone;
    if (zone === "industrial") factoryJobs += w;
    if (zone === "office") officeJobs += w;
  }
  const freightTrips = officeJobs * t.freightPerJob.values.office;
  const perWorker = t.commutesPerWorker.value / t.peoplePerCar.values.commute;
  const dayCars = (workers - shiftWorkers) * perWorker;
  const shiftCars = shiftWorkers * perWorker;
  return {
    commute: PERIODS.map((q: Period) => (dayCars * (share.commuteOut[q] + share.commuteHome[q]) + shiftCars * (share.industryCommuteOut[q] + share.industryCommuteHome[q])) * CAR_UNITS),
    shopping: PERIODS.map((q: Period) => (shopTrips / t.peoplePerCar.values.shopping) * share.shopping[q] * CAR_UNITS),
    freight: PERIODS.map((q: Period) => freightTrips * share.freight[q] * CAR_UNITS),
    workers,
    households,
    factoryJobs,
    officeJobs,
  };
}

/** `body` with the commute shares, a factory's and a plant's too, set to `out` and `home`, the balance put back after. */
function withCommuteShares<T>(out: Record<Period, number>, home: Record<Period, number>, body: () => T): T {
  const share = TRAFFIC_BALANCE.periods.share;
  const was = { ...share };
  share.commuteOut = out;
  share.commuteHome = home;
  share.industryCommuteOut = out;
  share.industryCommuteHome = home;
  try {
    return body();
  } finally {
    Object.assign(share, was);
  }
}

function bytesOf(table: TripTable): Map<string, string> {
  return new Map(Object.entries(tripTableData(table)).map(([k, a]) => [k, Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("hex")]));
}

describe("the trips' balance figures", () => {
  const edited = (path: string[], value: unknown): unknown => {
    const data = JSON.parse(JSON.stringify(trafficJson)) as Record<string, Record<string, Record<string, unknown>>>;
    const [section = "", figure = "", key = ""] = path;
    const at = data[section]?.[figure] as Record<string, unknown>;
    if (value === undefined) Reflect.deleteProperty(at, key);
    else at[key] = value;
    return data;
  };

  it("give people per household a source and keep it at one or more", () => {
    expect(TRAFFIC_BALANCE.trips.peoplePerHousehold.value).toBeGreaterThanOrEqual(1);
    expect(checkTrafficBalance(edited(["trips", "peoplePerHousehold", "value"], 0.5)).join()).toContain("trips.peoplePerHousehold.value must be a number at least 1");
    expect(checkTrafficBalance(edited(["trips", "peoplePerHousehold", "source"], undefined)).join()).toContain("trips.peoplePerHousehold.source is missing");
  });

  it("have no outside share of freight and no freight rate for a factory: the daily balance sends theirs (M5.7-07)", () => {
    const data = JSON.parse(JSON.stringify(trafficJson)) as { trips: Record<string, unknown> };
    data.trips["freightOutsideShare"] = { value: 0.5, sourceYear: 2026, source: "x" };
    expect(checkTrafficBalance(data).join()).toContain("freightOutsideShare");
    expect(Object.keys(TRAFFIC_BALANCE.trips.freightPerJob.values)).toEqual(["office"]);
    expect(checkTrafficBalance(edited(["trips", "freightPerJob", "sourceYear"], undefined)).join()).toContain("trips.freightPerJob.sourceYear is missing");
  });
});

let town: SimState;
let table: TripTable;
let input: TripsInput;
beforeAll(() => {
  town = grownTown();
  input = tripsInput(town);
  table = tripsOf(input);
}, 120_000);

describe("trips", () => {
  it("come from a town with commuters, shoppers, shops, offices and factories", () => {
    const e = expected(town);
    expect(e.workers).toBeGreaterThan(50);
    expect(e.factoryJobs).toBeGreaterThan(0);
    expect(e.officeJobs).toBeGreaterThan(0);
    for (const c of TRIP_CLASSES) expect(table[c].to.length, c).toBeGreaterThan(0);
    // The town is joined up and reaches outside, so nothing is dropped.
    expect([...table.droppedCars]).toEqual([0, 0, 0]);
    expect([...table.unservedCars]).toEqual([0, 0, 0]);
  });

  it("count commutes, shopping and freight in each period at the rates in traffic.json times the pops and jobs", () => {
    const e = expected(town);
    // Freight is an office's and every load of the day's balance, local or through the connection.
    const balance = tradeOf(input, tripZonesOf(input));
    let loads = 0;
    for (const good of TRADE_GOODS) for (const flow of ["local", "imported", "exported"] as const) loads += balance.totals[tradeIndex(0, good, flow)] ?? 0;
    expect(loads).toBeGreaterThan(0);
    e.freight = e.freight.map((cars, p) => cars + loads * TRAFFIC_BALANCE.periods.share.freight[PERIODS[p] as Period]);
    // Every trip is made by some mode: the cars and the people on foot add up to the trips (M6-07).
    for (const c of TRIP_CLASSES) {
      const { cars, pairs: n } = everyMode(table, c);
      for (let p = 0; p < PERIODS.length; p++) {
        // Each figure is rounded once, a commute's twice, to the nearest thousandth of a car. A freight pair's periods are rounded down, and the one with the largest share takes what that leaves.
        const want = e[c][p] ?? 0;
        expect(Math.abs((cars[p] ?? 0) - want), `${c} ${PERIODS[p]}: ${cars[p]} against ${want}`).toBeLessThanOrEqual(c === "freight" ? (PERIODS.length - 1) * n : n);
        expect(want).toBeGreaterThan(n * 20);
      }
    }
  });

  it("keep each row's destinations ascending and within the cut-offs, and send freight outside at its share", () => {
    const keep = TRAFFIC_BALANCE.sparse.destinationsPerOrigin.value;
    for (const c of TRIP_CLASSES) {
      const t = table[c];
      // Freight has a row for each outside connection after the zones', its imports.
      expect(t.first.length).toBe(TRAFFIC_ZONES + 1 + (c === "freight" ? town.connections.length : 0));
      expect(t.first[t.first.length - 1]).toBe(t.to.length);
      expect(t.cars.length).toBe(t.to.length * PERIODS.length);
      for (let o = 0; o < TRAFFIC_ZONES; o++) {
        const row = [...t.to.subarray(t.first[o] ?? 0, t.first[o + 1] ?? 0)];
        expect(row, `${c} row ${o}`).toEqual([...row].sort((a, b) => a - b));
        expect(new Set(row).size).toBe(row.length);
        if (c !== "commute") expect(row.filter((d) => d < OUTSIDE_DESTINATION).length).toBeLessThanOrEqual(keep);
      }
    }
    // Shopping goes to zones with shop workers, never outside.
    const zones = buildTrafficZonesFrom(input, { placed: input.lotPlaced, x: input.lotX, z: input.lotZ, firstSeg: input.lotFirstSeg });
    const shopZones = new Set<number>();
    for (let p = 0; p < town.pops.flags.length; p++) {
      const work = town.pops.work[p] ?? NO_WORK;
      if (((town.pops.flags[p] ?? 0) & POP_ALIVE) === 0 || work === NO_WORK) continue;
      const zone = BUILDING_TYPES[town.buildings.type[work] ?? 0]?.zone;
      if (zone === "commercial" || zone === "mixed") shopZones.add(zones.buildingZone[work] ?? NO_ZONE);
    }
    for (const d of table.shopping.to) expect(shopZones.has(d), `shopping to ${d}`).toBe(true);
    // Freight: out through the town's connection and in from it, and between its zones.
    const f = table.freight;
    let exports = 0;
    let imports = 0;
    for (let o = 0; o < f.first.length - 1; o++) {
      for (let k = f.first[o] ?? 0; k < (f.first[o + 1] ?? 0); k++) {
        const d = f.to[k] ?? 0;
        if (d >= OUTSIDE_DESTINATION) exports++;
        if (o >= OUTSIDE_DESTINATION) {
          imports++;
          expect(town.connections[o - OUTSIDE_DESTINATION]).toBeDefined();
          expect(d).toBeLessThan(OUTSIDE_DESTINATION);
        }
      }
    }
    expect(exports + imports).toBeGreaterThan(0);
  });

  it("put a trip inside one zone on the zone's own row", () => {
    let own = 0;
    for (const c of TRIP_CLASSES) {
      const t = table[c];
      for (let o = 0; o < TRAFFIC_ZONES; o++) for (let k = t.first[o] ?? 0; k < (t.first[o + 1] ?? 0); k++) if (t.to[k] === o) own++;
    }
    expect(own).toBeGreaterThan(0);
  });

  it("find the morning peak's commutes the evening peak's turned round", () => {
    // With the shares mirrored, morning out = evening home and the reverse, the two peaks are the same pairs turned round, to the car.
    const out = { morningPeak: 0.6, midday: 0.2, eveningPeak: 0.1, night: 0.1 };
    const home = { morningPeak: 0.1, midday: 0.2, eveningPeak: 0.6, night: 0.1 };
    const mirrored = withCommuteShares(out, home, () => pairs(tripsOf(input).commute));
    const m = PERIODS.indexOf("morningPeak");
    const e = PERIODS.indexOf("eveningPeak");
    expect(mirrored.size).toBeGreaterThan(10);
    for (const [key, cars] of mirrored) {
      const [o, d] = key.split(">");
      expect(mirrored.get(`${d}>${o}`)?.[e], key).toBe(cars[m]);
    }
    // With the shares as they are, each pair's morning has a mirror in the evening.
    const real = pairs(table.commute);
    for (const key of real.keys()) {
      const [o, d] = key.split(">");
      expect(real.has(`${d}>${o}`), key).toBe(true);
    }
  });

  it("read a straight drive where the travel table has no route but a road joins the zones", () => {
    // No travel table at all, as before the first is built: every pair falls back, and nothing a road joins is dropped.
    const blind = tripsInput(town);
    blind.travelTable = new Uint16Array(0);
    blind.travelSources = new Int32Array(0);
    const t = tripsOf(blind);
    expect([...t.droppedCars]).toEqual([0, 0, 0]);
    expect([...t.unservedCars]).toEqual([0, 0, 0]);
    // The drive times move the split between modes (M6-07), not the trips.
    for (const c of TRIP_CLASSES) {
      const a = everyMode(t, c);
      const b = everyMode(table, c);
      expect(Math.abs(a.cars.reduce((x, y) => x + y, 0) - b.cars.reduce((x, y) => x + y, 0)), c).toBeLessThanOrEqual(a.pairs + b.pairs);
    }
    // The outside connection is still reached.
    expect([...t.freight.to].some((d) => d >= OUTSIDE_DESTINATION)).toBe(true);
  });

  it("count a pop in flats or a tower as its people over the people in a household, and one in a house as one", () => {
    // Shopping by every mode (M6-07): more people in the zone moves its parking, and with it the split.
    const shoppingCars = (t: TripTable): number => everyMode(t, "shopping").cars.reduce((a, b) => a + b, 0);
    const copy = tripsInput(town);
    // A pop alone in its home, so the change of type touches no other.
    const living = new Map<number, number>();
    for (let p = 0; p < copy.popFlags.length; p++) {
      if (((copy.popFlags[p] ?? 0) & POP_ALIVE) !== 0 && copy.popHome[p] !== NO_HOME) living.set(copy.popHome[p] ?? 0, (living.get(copy.popHome[p] ?? 0) ?? 0) + 1);
    }
    let pop = -1;
    for (let p = 0; p < copy.popFlags.length && pop < 0; p++) {
      if (((copy.popFlags[p] ?? 0) & POP_ALIVE) !== 0 && copy.popHome[p] !== NO_HOME && living.get(copy.popHome[p] ?? 0) === 1) pop = p;
    }
    expect(pop).toBeGreaterThanOrEqual(0);
    const home = copy.popHome[pop] ?? 0;
    copy.popSize[pop] = 20;
    copy.popWealth[pop] = 1;
    const asHouse = shoppingCars(tripsOf(copy));
    // The same pop in a density 2 block of flats.
    const flats = BUILDING_TYPES.findIndex((b) => b.id === "apartments");
    expect(BUILDING_TYPES[flats]?.density).toBe(2);
    copy.buildingType[home] = flats;
    const asFlats = shoppingCars(tripsOf(copy));
    const t = TRAFFIC_BALANCE.trips;
    const more = (20 / t.peoplePerHousehold.value - 1) * (t.shoppingPerHousehold.values.medium / t.peoplePerCar.values.shopping) * CAR_UNITS;
    expect(Math.abs(asFlats - asHouse - more)).toBeLessThanOrEqual(table.shopping.to.length + table.walking.shopping.to.length);
  });

  it("keep only each origin's nearest shop zones, and count shopping with no shop in reach as unserved", () => {
    const sparse = TRAFFIC_BALANCE.sparse;
    const wasKeep = sparse.destinationsPerOrigin.value;
    const wasLongest = sparse.longestDriveSeconds.values.shopping;
    try {
      sparse.destinationsPerOrigin.value = 1;
      const one = tripsOf(input);
      for (let o = 0; o < TRAFFIC_ZONES; o++) {
        const row = [...one.shopping.to.subarray(one.shopping.first[o] ?? 0, one.shopping.first[o + 1] ?? 0)];
        expect(row.length).toBeLessThanOrEqual(1);
        // The one kept is among those the full count keeps.
        const full = [...table.shopping.to.subarray(table.shopping.first[o] ?? 0, table.shopping.first[o + 1] ?? 0)];
        for (const d of row) expect(full).toContain(d);
      }
      expect(totals(one.shopping).pairs).toBeLessThan(totals(table.shopping).pairs);
      // Nothing is in reach under a drive shorter than the time inside one zone.
      sparse.destinationsPerOrigin.value = wasKeep;
      sparse.longestDriveSeconds.values.shopping = 1;
      const none = tripsOf(input);
      expect(none.shopping.to.length).toBe(0);
      const perDay = expected(town).shopping.reduce((a, b) => a + b, 0);
      expect(Math.abs((none.unservedCars[1] ?? 0) - perDay)).toBeLessThanOrEqual(1);
      expect(none.droppedCars[1]).toBe(0);
    } finally {
      sparse.destinationsPerOrigin.value = wasKeep;
      sparse.longestDriveSeconds.values.shopping = wasLongest;
    }
  });

  it("send no freight through a connection from a town whose roads reach none, and drop none of it", () => {
    const shut = tripsInput(town);
    shut.connections = new Int32Array(0);
    const t = tripsOf(shut);
    expect(t.freight.first.length).toBe(TRAFFIC_ZONES + 1);
    expect([...t.freight.to].some((d) => d >= OUTSIDE_DESTINATION)).toBe(false);
    // The balance leaves unmet and unsold what it cannot trade: that is no trip, and nothing is dropped.
    expect(t.droppedCars[2]).toBe(0);
    const balance = tradeOf(shut, tripZonesOf(shut));
    let local = 0;
    for (const good of TRADE_GOODS) local += balance.totals[tradeIndex(0, good, "local")] ?? 0;
    const office = expected(town).freight.reduce((a, b) => a + b, 0);
    const shipped = totals(t.freight).cars.reduce((a, b) => a + b, 0);
    expect(Math.abs(shipped - local - office)).toBeLessThanOrEqual(t.freight.to.length);
  });

  it("build the same zones from the copy as from state", () => {
    const fromState = buildTrafficZones(town);
    const fromCopy = buildTrafficZonesFrom(input, { placed: input.lotPlaced, x: input.lotX, z: input.lotZ, firstSeg: input.lotFirstSeg });
    expect(fromCopy).toEqual(fromState);
  });

  it("drop and count every trip from a city whose zones no road joins", () => {
    const e = expected(town);
    const cut = tripsInput(town);
    cut.segFlags.fill(0);
    const none = tripsOf(cut);
    for (const c of TRIP_CLASSES) expect(none[c].to.length, c).toBe(0);
    // A day's cars: the periods' shares add to one, a commute's to two, out and home.
    for (const [k, c] of TRIP_CLASSES.entries()) {
      const perDay = e[c].reduce((a, b) => a + b, 0);
      expect(perDay, c).toBeGreaterThan(0);
      expect(Math.abs((none.droppedCars[k] ?? 0) - perDay), c).toBeLessThanOrEqual(1);
    }
  });

  // With no one on foot: one more person working moves the parking at the workplace, and the split of every trip there with it (M6-07).
  it("drop and count the commute and shopping of a house on a street that joins nothing", () => withoutWalking(() => {
    const state = deserialize(serialize(town)).state;
    // A street of its own on the flat ground at (4100 to 4700, 4400 to 5000), far from the town.
    send(state, "BuildRoad", { from: { x: 4300, z: 4510 }, to: { x: 4480, z: 4510 }, type: "street" });
    send(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4302, z: 4535 }, to: { x: 4458, z: 4535 }, width: 44 }] });
    const cell = cellAt(state, 4304, 4519);
    if (!cell) throw new Error("no cell by the lone street");
    const found = findLot(state, { segment: cell.segment, side: cell.side, place: cell.place, depth: cell.depth });
    if (!found.ok) throw new Error(found.reason);
    const house = addBuilding(state, { ...found.lot, residents: 4, variant: 0 });
    // A worker in the town, at a workplace with a job left; high education takes a job at any level.
    let workplace = -1;
    const filled = new Map<number, number>();
    for (let p = 0; p < state.pops.flags.length; p++) {
      const w = state.pops.work[p] ?? NO_WORK;
      if (((state.pops.flags[p] ?? 0) & POP_ALIVE) !== 0 && w !== NO_WORK) filled.set(w, (filled.get(w) ?? 0) + workersFor(state.pops.size[p] ?? 0, state.pops.children[p] ?? 0));
    }
    for (let id = 0; id < buildingIdLimit(state.buildings) && workplace < 0; id++) {
      if (buildingJobs(state.buildings, id) > (filled.get(id) ?? 0) + 1) workplace = id;
    }
    expect(workplace).toBeGreaterThanOrEqual(0);
    const before = tripsOf(tripsInput(state));
    const pop = addPop(state, { home: house, size: 1, education: 2, wealth: 1, children: 0, satisfaction: 70 });
    expect(workersFor(1, 0)).toBe(1);
    setPopWork(state, pop, workplace);
    const after = tripsOf(tripsInput(state));
    const t = TRAFFIC_BALANCE.trips;
    expect((after.droppedCars[0] ?? 0) - (before.droppedCars[0] ?? 0)).toBe(Math.floor((2 * t.commutesPerWorker.value * CAR_UNITS) / t.peoplePerCar.values.commute + 0.5));
    // Its street joins no shop: its shopping has nowhere to go, counted apart from trips with no route.
    expect(after.droppedCars[1]).toBe(before.droppedCars[1]);
    expect((after.unservedCars[1] ?? 0) - (before.unservedCars[1] ?? 0)).toBeCloseTo((t.shoppingPerHousehold.values.medium / t.peoplePerCar.values.shopping) * CAR_UNITS, -1);
    // The rest of the town's commutes are as they were.
    expect(after.commute.to).toEqual(before.commute.to);
    expect(after.commute.cars).toEqual(before.commute.cars);
  }));

  it("give the same bytes on two runs and after a save and load, and change nothing in state", () => {
    const hash = hashState(town);
    const again = tripsOf(tripsInput(town));
    expect(bytesOf(again)).toEqual(bytesOf(table));
    const loaded = deserialize(serialize(town)).state;
    expect(bytesOf(tripsOf(tripsInput(loaded)))).toEqual(bytesOf(table));
    expect(hashState(town)).toBe(hash);
    // tripsOf leaves its input as it was.
    const copy = tripsInput(town);
    const was = Object.fromEntries(Object.entries(copy).map(([k, a]) => [k, a.slice()]));
    tripsOf(copy);
    for (const [k, a] of Object.entries(copy)) expect(a, k).toEqual(was[k]);
  });
});
