// M6-23 (#1079): bus stations in state. A station is a city-owned building
// placed beside a road as a landmark is, with a stop of its own on that
// road, which every line command treats as a stop. A kerb stop takes four
// lines, a small station six and a large one twelve.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BALANCE_STAMP,
  BUS_STATIONS,
  ECONOMY,
  STOPS_BALANCE,
  createBareState,
  createState,
  deserialize,
  hashState,
  isBuilding,
  isLine,
  isStation,
  isStationStop,
  isStop,
  lineStops,
  planPlaceBusStation,
  planPlaceStop,
  serialize,
  stationStopOf,
  step,
  withLines,
  type Command,
  type CommandResult,
  type SimState,
} from "../src/index";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { buildingUpkeepPerYear } from "../src/economy/upkeep";
import { removeStrandedStations } from "../src/transit/stations";
import { clearStop, copyStops, createStops, readStop } from "../src/transit/stops";
import { placesAlong } from "../src/zoning/cells";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit, withEnds } from "./seen-ends";
import fixtureJson from "./fixtures/replay/stations.json";
import { expectReplay, type ReplayFixture } from "./replay-helper";

let seq = 0;
const command = (type: string, payload: unknown, playerId = "p1"): Command => ({ seq: ++seq, playerId, type, payload });

/** Sends a command and steps until it applies: ok, or the reason it was refused or dropped. */
function run(state: SimState, c: Command): CommandResult {
  const result = submit(state, c);
  if (!result.ok) return result;
  let dropped = step(state);
  while (state.pending.length > 0) dropped = step(state);
  const lost = dropped[0];
  return lost ? { ok: false, reason: lost.reason } : result;
}

function ok(state: SimState, c: Command, what = c.type): void {
  expect(run(state, c), what).toEqual({ ok: true });
}

function refused(state: SimState, c: Command): string {
  const result = run(state, c);
  if (result.ok) expect.fail(`${c.type} applied`);
  return result.reason;
}

const city = () => credited(funded(createBareState(2026)));

/** Flat ground. */
const [FX, FZ] = [5500, 1500];

function street(state: SimState, x0: number, z0: number, x1: number, z1: number): void {
  ok(state, command("BuildRoad", { from: { x: x0, z: z0 }, to: { x: x1, z: z1 }, type: "street" }), `the street from ${x0},${z0}`);
}

/** Places a kerb stop at (x, z) and returns its id. */
function place(state: SimState, x: number, z: number): number {
  const plan = planPlaceStop(state, { x, z });
  if (!plan.ok) return expect.fail(plan.reason);
  ok(state, command("PlaceStop", { x, z }));
  return plan.plan.id;
}

/** The segments of the street along z = `z`, with cells. */
function segmentsAlong(state: SimState, z: number): number[] {
  const r = state.roads;
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(r); seg++) {
    if (!isSegment(r, seg) || placesAlong(r, seg) === 0) continue;
    if (Math.abs((r.nodeZ[r.segA[seg] ?? 0] ?? 0) - z) < 1 && Math.abs((r.nodeZ[r.segB[seg] ?? 0] ?? 0) - z) < 1) out.push(seg);
  }
  return out;
}

/** The `PlaceBusStation` payload whose stop stands nearest x = `x` on the street along z = `z`, on side `side`. */
function stationAt(state: SimState, x: number, z: number, station = "busStation6", side = 0): { station: string; segment: number; side: number; place: number } {
  let best: { station: string; segment: number; side: number; place: number } | null = null;
  let bestD = Infinity;
  for (const segment of segmentsAlong(state, z)) {
    for (let p = 0; p < placesAlong(state.roads, segment); p++) {
      const payload = { station, segment, side, place: p };
      const plan = planPlaceBusStation(state, payload);
      if (!plan.ok) continue;
      const d = Math.abs(plan.plan.stop.x - x);
      if (d < bestD) {
        best = payload;
        bestD = d;
      }
    }
  }
  if (best === null) return expect.fail(`no lot for a ${station} along z = ${z}`);
  return best;
}

/** Places a station and returns its building id and its stop's id. */
function station(state: SimState, x: number, z: number, kind = "busStation6", side = 0): { building: number; stop: number } {
  const payload = stationAt(state, x, z, kind, side);
  ok(state, command("PlaceBusStation", payload));
  const building = state.buildings.flags.findLastIndex((_, id) => isStation(state.buildings, id) && state.buildings.firstSeg[id] === payload.segment && state.buildings.firstPlace[id] === payload.place);
  return { building, stop: stationStopOf(state.stops, building) };
}

/** A city with one street along z = FZ, 1,200 m long, split at its middle. */
function town(): SimState {
  const state = city();
  street(state, FX - 600, FZ, FX, FZ);
  street(state, FX, FZ, FX + 600, FZ);
  return state;
}

describe("PlaceBusStation (#1079)", () => {
  it("places a station beside the road with a stop of its own on it, charged its price, its upkeep on the building upkeep line", () => {
    const state = town();
    const kind = BUS_STATIONS[0];
    if (!kind) return expect.fail("no station kinds");
    const before = state.budget.treasury;
    const { building, stop } = station(state, FX - 300, FZ);
    expect(isBuilding(state.buildings, building)).toBe(true);
    expect(isStation(state.buildings, building)).toBe(true);
    expect(state.buildings.width[building]).toBe(kind.width);
    expect(state.buildings.depth[building]).toBe(kind.depth);
    expect(isStationStop(state.stops, stop)).toBe(true);
    expect(state.stops.building[stop]).toBe(building);
    // It stands on the street, at the middle of the lot's front.
    expect(segmentsAlong(state, FZ)).toContain(state.stops.seg[stop]);
    expect(state.stops.z[stop]).toBeCloseTo(FZ, 3);
    expect(Math.abs((state.stops.x[stop] ?? 0) - (FX - 300))).toBeLessThan(20);
    expect(before - state.budget.treasury).toBe(kind.price);
    expect(buildingUpkeepPerYear(state)).toBe(kind.upkeepPerYear);
    expect(kind.upkeepPerYear).toBeGreaterThan(0);
  });

  it("refuses built ground, ground off a road, an unknown kind, and a treasury that cannot pay", () => {
    const state = town();
    const payload = stationAt(state, FX - 300, FZ);
    ok(state, command("PlaceBusStation", payload));
    expect(refused(state, command("PlaceBusStation", payload))).toMatch(/free lot/);
    expect(refused(state, command("PlaceBusStation", { ...payload, segment: 999_999 }))).toMatch(/road frontage/);
    expect(refused(state, command("PlaceBusStation", { ...payload, station: "depot" }))).toMatch(/unknown bus station/);
    const poor = town();
    funded(poor, -ECONOMY.overdraft);
    expect(refused(poor, command("PlaceBusStation", stationAt(poor, FX + 300, FZ)))).toMatch(/available/);
  });

  it("stands its stop within 100 m of a kerb stop, and a kerb stop is not placed within 100 m of it", () => {
    const state = town();
    const kerb = place(state, FX - 300, FZ);
    const { stop } = station(state, FX - 260, FZ);
    expect(isStop(state.stops, kerb) && isStop(state.stops, stop)).toBe(true);
    expect(refused(state, command("PlaceStop", { x: (state.stops.x[stop] ?? 0) + 60, z: FZ }))).toMatch(/within 100 m/);
  });

  it("refuses RemoveStop on a station's stop", () => {
    const state = town();
    const { stop } = station(state, FX - 300, FZ);
    expect(refused(state, command("RemoveStop", { stop }))).toMatch(/Bulldoze the station/);
    expect(isStop(state.stops, stop)).toBe(true);
  });

  it("survives a save and a load, and a save whose station's stop names no station is refused", () => {
    const state = town();
    const { building, stop } = station(state, FX - 300, FZ);
    const back = deserialize(serialize(state)).state;
    expect(hashState(back)).toBe(hashState(state));
    expect(back.stops.building[stop]).toBe(building);
    const broken = deserialize(serialize(state)).state;
    broken.stops = { ...broken.stops, building: Int32Array.from(broken.stops.building, (b) => (b === building ? building + 1 : b)) };
    expect(() => deserialize(serialize(broken))).toThrow(/bus stations/);
  });
});

describe("the most lines at a stop (#1079)", () => {
  it("takes six lines at a small station and refuses the seventh", () => {
    const state = town();
    const { stop } = station(state, FX - 300, FZ);
    const kerbs = [place(state, FX + 100, FZ), place(state, FX + 300, FZ)];
    for (let i = 0; i < 6; i++) ok(state, command("CreateLine", { stops: [stop, kerbs[i % 2] ?? -1] }), `line ${i + 1}`);
    expect(refused(state, command("CreateLine", { stops: [stop, kerbs[0] ?? -1] }))).toMatch(/at most 6 lines/);
  });

  it("takes twelve lines at a large station", () => {
    const state = town();
    const { stop } = station(state, FX - 300, FZ, "busStation12");
    const kerbs = [place(state, FX + 100, FZ), place(state, FX + 300, FZ), place(state, FX + 500, FZ)];
    for (let i = 0; i < 12; i++) ok(state, command("CreateLine", { stops: [stop, kerbs[i % 3] ?? -1] }), `line ${i + 1}`);
    const fresh = place(state, FX - 550, FZ);
    expect(refused(state, command("CreateLine", { stops: [fresh, stop] }))).toMatch(/at most 12 lines/);
  });

  it("takes four lines at a kerb stop and refuses the fifth, by CreateLine and by SetLineStops", () => {
    const state = town();
    const [a, b, c, d] = [place(state, FX - 300, FZ), place(state, FX - 100, FZ), place(state, FX + 100, FZ), place(state, FX + 300, FZ)];
    expect(STOPS_BALANCE.mostLines).toBe(4);
    for (let i = 0; i < 4; i++) ok(state, command("CreateLine", { stops: [a, b] }), `line ${i + 1}`);
    expect(refused(state, command("CreateLine", { stops: [c, a] }))).toMatch(/at most 4 lines/);
    ok(state, command("CreateLine", { stops: [c, d] }));
    expect(refused(state, command("SetLineStops", { line: 4, stops: [c, d, a] }))).toMatch(/at most 4 lines/);
    expect(lineStops(state.lines, 4)).toEqual([c, d]);
  });

  it("lets a city saved with five lines at a kerb stop keep them, and a line there change its other stops", () => {
    const state = town();
    const [a, b, c] = [place(state, FX - 300, FZ), place(state, FX - 100, FZ), place(state, FX + 100, FZ)];
    state.lines = withLines(
      state.lines,
      Array.from({ length: 5 }, (_, id) => ({ id, name: `L${id}`, colour: id, buses: 1, made: id, stops: [a, b] })),
    );
    const back = deserialize(serialize(state)).state;
    expect([0, 1, 2, 3, 4].every((id) => isLine(back.lines, id) && lineStops(back.lines, id).includes(a))).toBe(true);
    ok(back, command("SetLineStops", { line: 0, stops: [a, c] }));
    expect(lineStops(back.lines, 0)).toEqual([a, c]);
    expect(refused(back, command("SetLineStops", { line: 0, stops: [a, c, b] }))).toMatch(/at most 4 lines/);
  });
});

describe("removing a station (#1079)", () => {
  it("clears it with BulldozeBusStation, at a landmark's clearing, and takes its stop out of its lines", () => {
    const state = town();
    const { building, stop } = station(state, FX - 300, FZ);
    const [a, b] = [place(state, FX - 500, FZ), place(state, FX + 100, FZ)];
    ok(state, command("CreateLine", { stops: [a, stop, b] }));
    const kind = BUS_STATIONS[0];
    if (!kind) return expect.fail("no station kinds");
    const before = state.budget.treasury;
    ok(state, command("BulldozeBusStation", { building }));
    expect(isBuilding(state.buildings, building)).toBe(false);
    expect(isStop(state.stops, stop)).toBe(false);
    expect(lineStops(state.lines, 0)).toEqual([a, b]);
    const demolition = Math.floor(kind.floorSpace * ECONOMY.eminentDomain.demolitionPerSquareMetre);
    const refund = Math.floor(kind.price * ECONOMY.eminentDomain.refundShare);
    expect(before - state.budget.treasury).toBe(demolition - refund);
    expect(buildingUpkeepPerYear(state)).toBe(0);
    expect(refused(state, command("BulldozeBusStation", { building }))).toMatch(/gone/);
  });

  it("takes its stop out of its lines when the bulldozer clears it as a building", () => {
    const state = town();
    const { building, stop } = station(state, FX - 300, FZ);
    const [a, b] = [place(state, FX - 500, FZ), place(state, FX + 100, FZ)];
    ok(state, command("CreateLine", { stops: [a, stop, b] }));
    const b0 = state.buildings;
    ok(state, command("BulldozeBuilding", { buildings: [{ id: building, segment: b0.firstSeg[building], side: b0.firstSide[building], place: b0.firstPlace[building], builtAt: b0.builtAt[building] }] }));
    expect(isStop(state.stops, stop)).toBe(false);
    expect(lineStops(state.lines, 0)).toEqual([a, b]);
  });

  it("goes with its road, shortening its lines, and the bulldoze cannot be undone, since buildings never come back", () => {
    const state = town();
    const { building, stop } = station(state, FX - 300, FZ);
    const [a, b] = [place(state, FX + 100, FZ), place(state, FX + 300, FZ)];
    ok(state, command("CreateLine", { stops: [stop, a, b] }));
    ok(state, command("CreateLine", { stops: [a, stop] }));
    const seg = state.stops.seg[stop] ?? -1;
    ok(state, command("BulldozeRoad", withEnds(state.roads, { segments: [seg] })));
    expect(isBuilding(state.buildings, building)).toBe(false);
    expect(isStop(state.stops, stop)).toBe(false);
    expect(lineStops(state.lines, 0)).toEqual([a, b]);
    expect(lineStops(state.lines, 1)).toEqual([a]);
    expect(refused(state, command("Undo", {}))).toMatch(/demolished a building/);
    expect(isStop(state.stops, stop)).toBe(false);
  });
});

describe("a station whose stop its road took (#1079)", () => {
  it("is removed with its whole price back where its lot still stands, and not where none of it is", () => {
    const state = town();
    const { building, stop } = station(state, FX - 300, FZ);
    const kind = BUS_STATIONS[0];
    if (!kind) return expect.fail("no station kinds");
    // As followStops leaves it after a road under the stop became one a stop may not stand on.
    const row = readStop(state.stops, stop);
    const stops = copyStops(state.stops);
    clearStop(stops, stop);
    state.stops = stops;
    const before = state.budget.treasury;
    removeStrandedStations(state, [readStop(createStops(), 0), row]);
    expect(isBuilding(state.buildings, building)).toBe(false);
    expect(state.budget.treasury - before).toBe(kind.price);
    removeStrandedStations(state, [row]);
    expect(state.budget.treasury - before).toBe(kind.price);
  });
});

// ---- The replay fixture ----

const FIXTURE_TREASURY = 80_000_000;
const [X, Z] = [4400, 4700];

/** The session the fixture records: a station on a street, three lines through it, one ending there, one passing through and one starting there. */
function playSession(): SimState {
  seq = 0;
  const state = funded(createState(2026), FIXTURE_TREASURY);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  street(state, X - 300, Z, X + 300, Z);
  street(state, X, Z - 300, X, Z + 300);
  at(5);
  const west = place(state, X - 250, Z);
  const east = place(state, X + 250, Z);
  const north = place(state, X, Z - 250);
  const south = place(state, X, Z + 250);
  const { stop } = station(state, X + 120, Z, "busStation6", 1);
  at(10);
  ok(state, command("CreateLine", { stops: [west, stop] }));
  ok(state, command("CreateLine", { stops: [north, stop, east] }));
  ok(state, command("CreateLine", { stops: [stop, south] }));
  at(20);
  return state;
}

/** Records the fixture again: `WRITE_STATIONS_FIXTURE=1 pnpm exec vitest run test/stations.test.ts`. */
function writeFixture(): void {
  const state = playSession();
  const out: ReplayFixture = {
    description:
      "Bus stations on seed 2026 (M6-23, #1079). p1 builds two crossing streets, places a kerb stop at each end, and a bus station for six lines on the east arm, with its stop on the street, then makes three lines through the station: one ending there, one passing through and one starting there.",
    seed: 2026,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
    treasury: FIXTURE_TREASURY,
  };
  writeFileSync(new URL("./fixtures/replay/stations.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

const fixture = fixtureJson as ReplayFixture;

describe("replay fixture stations (#1079)", () => {
  if (process.env["WRITE_STATIONS_FIXTURE"] === "1") it("writes the fixture", writeFixture);

  it("replays to its recorded hash, with three lines through the station", () => {
    const state = expectReplay(fixture);
    const building = state.buildings.flags.findIndex((_, id) => isStation(state.buildings, id));
    const stop = stationStopOf(state.stops, building);
    expect(stop).toBeGreaterThanOrEqual(0);
    expect([0, 1, 2].every((line) => lineStops(state.lines, line).includes(stop))).toBe(true);
    expect(state.log.map((e) => e.type)).toEqual(expect.arrayContaining(["PlaceBusStation", "CreateLine"]));
  });

  it("matches the session played live", () => {
    expect(hashState(playSession())).toBe(fixture.hash);
  });
});
