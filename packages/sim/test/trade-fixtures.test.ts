// The replay fixtures M5.7's close-out asks for (M5.7-19, #961): a town that
// imports, a town that exports, the road to the outside cut and put back,
// and a jammed junction that lands with spill back and delay by turn. Each
// is commands on seed 2026 with every milestone credited and every demand
// bar held full from the first tick, so the replay holds them the same way.
// The first three are the trade money tests' quarter of 4 by 4 street blocks
// south of the north outside connection (assignment-quarter.ts).
//
// Record them again with `WRITE_TRADE_FIXTURES=1 pnpm exec vitest run test/trade-fixtures.test.ts`.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BALANCE_STAMP, TIME_BALANCE, createState, hashState, step, submit, type SimState } from "../src/index";
import { BUILDING_ABANDONED, BUILDING_ALIVE, buildingIdLimit } from "../src/buildings/buildings";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { segmentsReachingOutside } from "../src/roads/outside";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { tradeIndex, type TradeFlow, type TradeGood } from "../src/traffic/trade-figures";
import { MORNING_PEAK, trafficLoad, trafficSpill } from "../src/traffic/traffic";
import { credited } from "./credited";
import { FULL_DEMAND, holdDemand } from "./demand-helper";
import { expectReplay, replayFixture, type ReplayFixture } from "./replay-helper";
import importsJson from "./fixtures/replay/trade-imports.json";
import exportsJson from "./fixtures/replay/trade-exports.json";
import cutJson from "./fixtures/replay/trade-cut.json";
import jamJson from "./fixtures/replay/jammed-junction.json";

const DAY = TIME_BALANCE.ticksPerDay;
const STUB = { x: 5592, z: 200 };
const GATE = { x: 5592, z: 960 };
const SPACING = 96;
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };
/** The quarter's blocks, rows north to south: homes and shops and no industry, and the same with more industry than its shops need (trade-money.test.ts). */
const NO_INDUSTRY = ["rcr_", "rorr", "rrcr", "orrr"];
const MORE_INDUSTRY = ["rcri", "riri", "rrir", "irri"];
/** Game days each town grows before anything else, and the days the jammed town grows. */
const GROWN_DAYS = 30;
const JAM_DAYS = 70;

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const command = { seq: ++seq, playerId: "p1", type, payload };
  const result = submit(state, command);
  if (!result.ok) expect.fail(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(command.seq);
}
const until = (state: SimState, tick: number): void => {
  while (state.tick < tick) step(state);
};
/** Steps until the next assignment has landed whole. */
function untilLanded(state: SimState): void {
  const from = state.traffic.from;
  for (let k = 0; k < 2 * DAY && state.traffic.from === from; k++) step(state);
  expect(state.traffic.from).not.toBe(from);
}

/** A 4 by 4 grid of street blocks with its north-west corner at (x, z). */
function grid(state: SimState, x: number, z: number): void {
  send(state, "BuildRoadGrid", { origin: { x, z }, along: { x: x + 4 * SPACING, z }, across: { x, z: z + 4 * SPACING }, depth: SPACING - 12, width: SPACING - 12, type: "street" });
}
/** Zones block (col, row) of the grid whose north-west corner is (x, z). */
function zoneBlock(state: SimState, x: number, z: number, col: number, row: number, zone: string, density = 1): void {
  const bx = x + col * SPACING;
  const mid = z + row * SPACING + SPACING / 2;
  send(state, "ZoneCells", { zone, density, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] });
}

/** The quarter zoned from `map`, grown for `GROWN_DAYS` and then to the next landing: what each trade fixture starts with. */
function quarter(map: readonly string[]): SimState {
  seq = 0;
  const state = credited(createState(2026));
  send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
  const x = GATE.x - 2 * SPACING;
  grid(state, x, GATE.z);
  map.forEach((line, row) => [...line].forEach((letter, col) => LETTER[letter] && zoneBlock(state, x, GATE.z, col, row, LETTER[letter] ?? "")));
  until(state, GROWN_DAYS * DAY);
  untilLanded(state);
  return state;
}

/** The street from the stub to the quarter, which joins it to the outside. */
function link(state: SimState): { segments: number[]; ends: number[][]; types: string[] } {
  const r = state.roads;
  for (let s = 0; s < segmentIdLimit(r); s++) {
    if (!isSegment(r, s)) continue;
    const a = r.segA[s] ?? 0;
    const b = r.segB[s] ?? 0;
    const xs = [r.nodeX[a] ?? 0, r.nodeX[b] ?? 0];
    const zs = [r.nodeZ[a] ?? 0, r.nodeZ[b] ?? 0];
    if (xs.every((v) => v === STUB.x) && zs.includes(GATE.z) && Math.min(...zs) > STUB.z - 1 && Math.min(...zs) < GATE.z) return { segments: [s], ends: [[xs[0] ?? 0, zs[0] ?? 0, xs[1] ?? 0, zs[1] ?? 0]], types: ["street"] };
  }
  throw new Error("no link from the stub to the quarter");
}

function playCut(): SimState {
  const state = quarter(MORE_INDUSTRY);
  send(state, "BulldozeRoad", link(state));
  untilLanded(state);
  untilLanded(state);
  send(state, "Undo", {});
  untilLanded(state);
  untilLanded(state);
  return state;
}

/**
 * A grid of homes at density 3 at the end of the street from the stub, and a
 * grid of offices and shops 500 m south of it, joined by one street and
 * nothing else, so every commute crosses the homes' south edge, drives the
 * street and turns into the workplaces' grid. Grown for `JAM_DAYS`, the
 * morning peak runs the street far over capacity.
 */
function playJam(): SimState {
  seq = 0;
  const state = credited(createState(2026));
  send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
  const x = GATE.x - 2 * SPACING;
  const south = GATE.z + 4 * SPACING;
  const work = south + 1950;
  grid(state, x, GATE.z);
  send(state, "BuildRoad", { from: { x: GATE.x, z: south }, to: { x: GATE.x, z: work }, type: "street" });
  grid(state, x, work);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      zoneBlock(state, x, GATE.z, col, row, "residential", 3);
      zoneBlock(state, x, work, col, row, (col + row) % 3 === 0 ? "commercial" : "office", 2);
    }
  }
  until(state, JAM_DAYS * DAY);
  return state;
}

function write(name: string, description: string, state: SimState): void {
  const out: ReplayFixture = { description, seed: 2026, untilTick: state.tick, log: state.log, balance: BALANCE_STAMP, hash: hashState(state), heldDemand: 100, credited: true };
  writeFileSync(new URL(`./fixtures/replay/${name}.json`, import.meta.url), JSON.stringify(out, null, 2) + "\n");
}
const held = <T>(body: () => T): T => holdDemand(FULL_DEMAND, body);
const city = (state: SimState, good: TradeGood, flow: TradeFlow): number => state.traffic.tradeTotals[tradeIndex(0, good, flow)] ?? 0;
function standing(state: SimState): { alive: number; abandoned: number } {
  let alive = 0;
  let abandoned = 0;
  for (let id = 0; id < buildingIdLimit(state.buildings); id++) {
    const flags = state.buildings.flags[id] ?? 0;
    if ((flags & BUILDING_ALIVE) === 0) continue;
    alive++;
    if ((flags & BUILDING_ABANDONED) !== 0) abandoned++;
  }
  return { alive, abandoned };
}
const types = (state: SimState) => state.log.map((e) => e.type);

describe("replay fixture trade-imports", () => {
  it("replays to its recorded hash, with all its goods imported", () => {
    if (process.env["WRITE_TRADE_FIXTURES"]) {
      write(
        "trade-imports",
        "A town that imports (M5.7-19, #961). A street from the north outside connection's stub to a quarter of 4 by 4 street blocks on seed 2026, zoned for homes, shops and offices at density 1 and no industry, grown with every bar held full to the first landing after day 30. Its shops import every load of goods they take.",
        held(() => quarter(NO_INDUSTRY)),
      );
    }
    const state = held(() => expectReplay(importsJson as ReplayFixture));
    expect(types(state)).toEqual(["BuildRoad", "BuildRoadGrid", ...Array<string>(15).fill("ZoneCells")]);
    expect(city(state, "goods", "need")).toBeGreaterThan(0);
    expect(city(state, "goods", "imported")).toBe(city(state, "goods", "need"));
    expect(city(state, "goods", "made")).toBe(0);
    expect(city(state, "goods", "exported")).toBe(0);
  }, 300_000);
});

describe("replay fixture trade-exports", () => {
  it("replays to its recorded hash, with goods exported", () => {
    if (process.env["WRITE_TRADE_FIXTURES"]) {
      write(
        "trade-exports",
        "A town that exports (M5.7-19, #961). The quarter of trade-imports, with seven of its sixteen blocks zoned industrial instead, so its plants and factories make more than its shops take. Grown with every bar held full to the first landing after day 30, it exports goods through the connection.",
        held(() => quarter(MORE_INDUSTRY)),
      );
    }
    const state = held(() => expectReplay(exportsJson as ReplayFixture));
    expect(types(state)).toEqual(["BuildRoad", "BuildRoadGrid", ...Array<string>(16).fill("ZoneCells")]);
    expect(city(state, "goods", "made")).toBeGreaterThan(0);
    expect(city(state, "goods", "exported")).toBeGreaterThan(0);
  }, 300_000);
});

describe("replay fixture trade-cut", () => {
  it("replays to its recorded hash, trading again after the cut is undone", () => {
    if (process.env["WRITE_TRADE_FIXTURES"]) {
      write(
        "trade-cut",
        "The road to the outside cut and put back (M5.7-19, #961). The town of trade-exports, then the street from the stub to it bulldozed, two landings, the bulldozing undone and two landings more. Cut off, it imports and exports nothing and every building stands; put back, it exports again.",
        held(playCut),
      );
    }
    const fixture = cutJson as ReplayFixture;
    const state = held(() => expectReplay(fixture));
    expect(types(state)).toEqual(["BuildRoad", "BuildRoadGrid", ...Array<string>(16).fill("ZoneCells"), "BulldozeRoad", "Undo"]);
    expect(city(state, "goods", "exported")).toBeGreaterThan(0);
    expect(segmentsReachingOutside(state)).toBeGreaterThan(0);
    // The city just before the undo: cut off, after two landings.
    const undo = fixture.log.at(-1)?.tick ?? 0;
    const before = held(() => replayFixture(fixture, fixture.log.at(-2)?.tick ?? 0));
    const cut = held(() => replayFixture(fixture, undo));
    expect(segmentsReachingOutside(cut)).toBe(0);
    for (const good of ["materials", "goods"] as const) {
      expect(city(cut, good, "imported"), good).toBe(0);
      expect(city(cut, good, "exported"), good).toBe(0);
    }
    expect(standing(cut).abandoned).toBe(standing(before).abandoned);
    expect(standing(cut).alive).toBeGreaterThanOrEqual(standing(before).alive);
  }, 600_000);
});

describe("replay fixture jammed-junction", () => {
  /** Runs `body` with spill back adding nothing. */
  function noSpill<T>(body: () => T): T {
    const spill = TRAFFIC_BALANCE.spillBack.secondsPerLoad;
    const was = spill.value;
    spill.value = 0;
    try {
      return body();
    } finally {
      spill.value = was;
    }
  }

  it("replays to its recorded hash, its street far over capacity and the roads feeding it slowed", () => {
    if (process.env["WRITE_TRADE_FIXTURES"]) {
      write(
        "jammed-junction",
        "A junction jammed every morning (M5.7-19, #961). On seed 2026 a street from the north outside connection's stub to a grid of 4 by 4 street blocks of homes at density 3, and 1.95 km south of it, near the longest walk (M6-07), joined by one street, a grid of offices and shops at density 2. Grown 70 game days with every bar held full, every commute drives that one street, which runs far over capacity in the morning peak, spills delay back onto the streets of the homes' grid that feed it, and prices the lefts through the grids' junctions.",
        held(playJam),
      );
    }
    const fixture = jamJson as ReplayFixture;
    const state = held(() => expectReplay(fixture));
    let worst = 0;
    let slowed = 0;
    for (let s = 0; s < segmentIdLimit(state.roads); s++) {
      if (!isSegment(state.roads, s)) continue;
      for (let dir = 0; dir < 2; dir++) {
        worst = Math.max(worst, trafficLoad(state, s, MORNING_PEAK, dir));
        if (trafficSpill(state, s, MORNING_PEAK, dir) > 0) slowed++;
      }
    }
    expect(worst).toBeGreaterThan(1.5);
    expect(slowed).toBeGreaterThan(4);
  }, 300_000);

  // Delay by turn has no switch to replay without: its factors are read once, when the module loads. The lefts
  // through the grids' signals and priority junctions are priced on every pass, so the recorded hash holds them.
  it("lands another city without spill back", () => {
    const fixture = jamJson as ReplayFixture;
    expect(hashState(held(() => noSpill(() => replayFixture(fixture))))).not.toBe(fixture.hash);
  }, 600_000);
});
