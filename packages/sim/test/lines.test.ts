// M6-04 (#1058): bus lines in state. A line is an ordered list of 2 to 32
// stops, a name, a colour and a count of buses, made by `CreateLine` and
// changed by `SetLineStops`, `SetLineBuses`, `RenameLine`, `SetLineColour`
// and `DeleteLine`. A stop that goes leaves every line that has it, and a
// road's undo puts it back in each at its old place.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BALANCE_STAMP,
  ECONOMY,
  LINES_BALANCE,
  createBareState,
  createState,
  deserialize,
  hashState,
  isLine,
  lineCount,
  lineRunning,
  lineStops,
  planPlaceStop,
  readLine,
  serialize,
  step,
  withLines,
  type Command,
  type CommandResult,
  type LineRow,
  type SimState,
} from "../src/index";
import { checkLines } from "../src/transit/lines";
import { credited } from "./credited";
import { funded } from "./funds";
import { submit, withEnds } from "./seen-ends";
import fixtureJson from "./fixtures/replay/lines.json";
import { expectReplay, type ReplayFixture } from "./replay-helper";

const [X, Z] = [4400, 4700];

let seq = 0;
const command = (type: string, payload: unknown, playerId = "p1"): Command => ({
  seq: ++seq,
  playerId,
  type,
  payload,
});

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

function street(state: SimState, x0: number, z0: number, x1: number, z1: number): void {
  const r = run(
    state,
    command("BuildRoad", {
      from: { x: x0, z: z0 },
      to: { x: x1, z: z1 },
      type: "street",
    }),
  );
  expect(r, `the street from ${x0},${z0}: ${r.ok ? "" : r.reason}`).toEqual({
    ok: true,
  });
}

/** Places a stop at (x, z) and returns its id. */
function place(state: SimState, x: number, z: number): number {
  const plan = planPlaceStop(state, { x, z });
  if (!plan.ok) expect.fail(plan.reason);
  ok(state, command("PlaceStop", { x, z }));
  return plan.plan.id;
}

/** Flat ground, where the stops tests build a highway. */
const [FX, FZ] = [5500, 1500];

/** A city with one street on flat ground and `n` stops along it, 110 m apart, their ids. */
function stopsOnAStreet(n: number): { state: SimState; stops: number[] } {
  const state = city();
  street(state, FX - 600, FZ, FX, FZ);
  street(state, FX, FZ, FX + 600, FZ);
  const stops: number[] = [];
  for (let i = 0; i < n; i++) stops.push(place(state, FX - 550 + 110 * i, FZ));
  return { state, stops };
}

/** Makes a line and returns its id: the lowest free one. */
function makeLine(state: SimState, stops: number[], name?: string): number {
  let id = 0;
  while (isLine(state.lines, id)) id++;
  ok(state, command("CreateLine", name === undefined ? { stops } : { stops, name }));
  expect(isLine(state.lines, id)).toBe(true);
  return id;
}

describe("CreateLine (#1058)", () => {
  it("makes a line with one bus, charged on the construction line, the first colour and the name Line 1", () => {
    const { state, stops } = stopsOnAStreet(3);
    const before = state.budget.treasury;
    const line = makeLine(state, stops);
    expect(line).toBe(0);
    expect(readLine(state.lines, line)).toMatchObject({
      name: "Line 1",
      colour: 0,
      buses: 1,
      stops,
    });
    expect(before - state.budget.treasury).toBe(ECONOMY.lines.busPrice);
    expect(state.logSpent.at(-1)).toBe(ECONOMY.lines.busPrice);
    expect(lineRunning(state.lines, line)).toBe(true);
    expect(lineCount(state.lines)).toBe(1);
  });

  it("takes a name, trimmed, and makes a loop when the last stop is the first", () => {
    const { state, stops } = stopsOnAStreet(3);
    const loop = [...stops, stops[0] ?? -1];
    const line = makeLine(state, loop, "  Harbour loop ");
    expect(readLine(state.lines, line)).toMatchObject({
      name: "Harbour loop",
      stops: loop,
    });
    // The next default name skips none: Line 1 is free.
    const next = makeLine(state, stops.slice(0, 2));
    expect(readLine(state.lines, next).name).toBe("Line 1");
  });

  it("refuses an unknown stop, one stop, a stop twice in the middle, a 33rd stop and a list that is not one", () => {
    const { state, stops } = stopsOnAStreet(4);
    const [a, b, c] = stops as [number, number, number];
    expect(refused(state, command("CreateLine", { stops: [a, 99] }))).toMatch(/gone/);
    expect(refused(state, command("CreateLine", { stops: [a] }))).toMatch(/at least two stops/);
    expect(refused(state, command("CreateLine", { stops: [a, a] }))).toMatch(/two different stops/);
    expect(refused(state, command("CreateLine", { stops: [a, b, a, c] }))).toMatch(/only once/);
    expect(refused(state, command("CreateLine", { stops: [a, b, c, b] }))).toMatch(/only once/);
    expect(refused(state, command("CreateLine", { stops: "a to c" }))).toMatch(/list of stops/);
    expect(refused(state, command("CreateLine", {}))).toMatch(/list of stops/);
    const long = Array.from({ length: LINES_BALANCE.maxStops + 1 }, (_, i) => (i % 2 === 0 ? a : b));
    expect(refused(state, command("CreateLine", { stops: long }))).toMatch(new RegExp(`at most ${LINES_BALANCE.maxStops} stops`));
    expect(lineCount(state.lines)).toBe(0);
  });

  it("refuses a name too long, an empty one, and one another line has in any case", () => {
    const { state, stops } = stopsOnAStreet(2);
    expect(refused(state, command("CreateLine", { stops, name: "x".repeat(41) }))).toMatch(/at most 40 characters/);
    expect(refused(state, command("CreateLine", { stops, name: 7 }))).toMatch(/must be text/);
    makeLine(state, stops, "Crosstown");
    expect(refused(state, command("CreateLine", { stops, name: "CROSSTOWN" }))).toMatch(/already a line called/);
    // An empty name takes the default.
    ok(state, command("CreateLine", { stops, name: "   " }));
    expect(state.lines.names[1]).toBe("Line 1");
  });

  it("refuses a 65th line", () => {
    const { state, stops } = stopsOnAStreet(4);
    // A kerb stop takes four lines (M6-23), so the 64 are written in, past the cap a city saved with may hold.
    const rows = Array.from({ length: LINES_BALANCE.max }, (_, id) => ({ id, name: `L${id}`, colour: 0, buses: 1, made: id, stops: stops.slice(0, 2) }));
    state.lines = withLines(state.lines, rows);
    expect(lineCount(state.lines)).toBe(LINES_BALANCE.max);
    expect(refused(state, command("CreateLine", { stops: stops.slice(2) }))).toMatch(new RegExp(`${LINES_BALANCE.max} lines`));
  });

  it("refuses when the treasury cannot pay for the first bus", () => {
    const { state, stops } = stopsOnAStreet(2);
    funded(state, -ECONOMY.overdraft);
    expect(refused(state, command("CreateLine", { stops }))).toMatch(/available/);
    expect(lineCount(state.lines)).toBe(0);
  });

  it("gives new lines different colours until all 12 are used, then the least used, lowest first", () => {
    // Five pairs of stops, each line on the next pair, so no stop has more than the four lines a kerb stop takes (M6-23).
    const { state, stops } = stopsOnAStreet(10);
    const pair = (i: number): number[] => stops.slice((i % 5) * 2, (i % 5) * 2 + 2);
    const colours: number[] = [];
    for (let i = 0; i < LINES_BALANCE.colours + 2; i++) {
      const line = makeLine(state, pair(i), `L${i}`);
      colours.push(state.lines.colour[line] ?? -1);
    }
    expect(colours.slice(0, LINES_BALANCE.colours)).toEqual(Array.from({ length: LINES_BALANCE.colours }, (_, c) => c));
    expect(colours.slice(LINES_BALANCE.colours)).toEqual([0, 1]);
    // Line 2 recoloured 5 leaves colour 2 unused, so the next line takes it.
    ok(state, command("SetLineColour", { line: 2, colour: 5 }));
    const next = makeLine(state, pair(LINES_BALANCE.colours + 2), "next");
    expect(state.lines.colour[next]).toBe(2);
  });
});

describe("the line edits (#1058)", () => {
  it("replaces a line's stops under CreateLine's rules", () => {
    const { state, stops } = stopsOnAStreet(4);
    const [a, b, c, d] = stops as [number, number, number, number];
    const line = makeLine(state, [a, b]);
    ok(state, command("SetLineStops", { line, stops: [d, c, b, a, d] }));
    expect(lineStops(state.lines, line)).toEqual([d, c, b, a, d]);
    expect(refused(state, command("SetLineStops", { line, stops: [a] }))).toMatch(/at least two/);
    expect(refused(state, command("SetLineStops", { line, stops: [a, b, a, c] }))).toMatch(/only once/);
    expect(refused(state, command("SetLineStops", { line: 9, stops: [a, b] }))).toMatch(/line is gone/);
    expect(refused(state, command("SetLineStops", { line: "one", stops: [a, b] }))).toMatch(/must be a line id/);
  });

  it("buys each bus added, gives nothing back for one taken away, and keeps to 1 to mostBuses", () => {
    const { state, stops } = stopsOnAStreet(2);
    const line = makeLine(state, stops);
    let before = state.budget.treasury;
    ok(state, command("SetLineBuses", { line, buses: 4 }));
    expect(before - state.budget.treasury).toBe(3 * ECONOMY.lines.busPrice);
    before = state.budget.treasury;
    ok(state, command("SetLineBuses", { line, buses: 2 }));
    expect(state.budget.treasury).toBe(before);
    expect(state.lines.buses[line]).toBe(2);
    expect(refused(state, command("SetLineBuses", { line, buses: 0 }))).toMatch(/1 to/);
    expect(refused(state, command("SetLineBuses", { line, buses: LINES_BALANCE.mostBuses + 1 }))).toMatch(/1 to/);
    expect(refused(state, command("SetLineBuses", { line, buses: 2.5 }))).toMatch(/1 to/);
    funded(state, -ECONOMY.overdraft);
    expect(refused(state, command("SetLineBuses", { line, buses: 3 }))).toMatch(/available/);
    // Taking one away costs nothing, so it still goes through.
    ok(state, command("SetLineBuses", { line, buses: 1 }));
  });

  it("renames, recolours and deletes a line, and the freed id goes to the next", () => {
    const { state, stops } = stopsOnAStreet(2);
    const first = makeLine(state, stops, "First");
    const second = makeLine(state, stops, "Second");
    expect(refused(state, command("RenameLine", { line: first, name: "second" }))).toMatch(/already a line called/);
    expect(refused(state, command("RenameLine", { line: first, name: " " }))).toMatch(/needs a name/);
    ok(state, command("RenameLine", { line: first, name: "First" }));
    ok(state, command("RenameLine", { line: first, name: "Waterfront" }));
    expect(state.lines.names[first]).toBe("Waterfront");
    ok(state, command("SetLineColour", { line: first, colour: 11 }));
    expect(state.lines.colour[first]).toBe(11);
    expect(refused(state, command("SetLineColour", { line: first, colour: 12 }))).toMatch(/one of the 12/);
    const before = state.budget.treasury;
    ok(state, command("DeleteLine", { line: first }));
    expect(state.budget.treasury).toBe(before);
    expect(isLine(state.lines, first)).toBe(false);
    expect(isLine(state.lines, second)).toBe(true);
    expect(refused(state, command("DeleteLine", { line: first }))).toMatch(/line is gone/);
    expect(makeLine(state, stops, "Third")).toBe(first);
  });
});

describe("a stop that goes leaves its lines (#1058)", () => {
  it("RemoveStop shortens every line that has it, and a line left with one stop is not running", () => {
    const { state, stops } = stopsOnAStreet(3);
    const [a, b, c] = stops as [number, number, number];
    const long = makeLine(state, [a, b, c]);
    const short = makeLine(state, [a, b]);
    const loop = makeLine(state, [a, b, c, a]);
    ok(state, command("RemoveStop", { stop: b }));
    expect(lineStops(state.lines, long)).toEqual([a, c]);
    expect(lineStops(state.lines, short)).toEqual([a]);
    expect(lineStops(state.lines, loop)).toEqual([a, c, a]);
    expect(lineRunning(state.lines, long)).toBe(true);
    expect(lineRunning(state.lines, short)).toBe(false);
    // Still in state, with its bus, and it can be given stops again.
    expect(isLine(state.lines, short)).toBe(true);
    expect(state.lines.buses[short]).toBe(1);
    ok(state, command("SetLineStops", { line: short, stops: [a, c] }));
    expect(lineRunning(state.lines, short)).toBe(true);
    // The loop loses c too: one stop twice, which does not run.
    ok(state, command("RemoveStop", { stop: c }));
    expect(lineStops(state.lines, loop)).toEqual([a, a]);
    expect(lineRunning(state.lines, loop)).toBe(false);
    expect(checkLines(state.lines, state.stops)).toBeNull();
  });

  it("bulldozing a road under a stop shortens its lines, and the undo puts the stop back in each at its old place", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    street(state, X, Z - 300, X, Z + 300);
    const a = place(state, X - 150, Z);
    const b = place(state, X + 150, Z);
    const c = place(state, X, Z + 150);
    const through = makeLine(state, [a, c, b]);
    const loop = makeLine(state, [c, a, b, c]);
    const untouched = makeLine(state, [a, b]);
    ok(state, command("BulldozeRoad", withEnds(state.roads, { segments: [state.stops.seg[c] ?? -1] })));
    expect(lineStops(state.lines, through)).toEqual([a, b]);
    expect(lineStops(state.lines, loop)).toEqual([a, b]);
    expect(lineStops(state.lines, untouched)).toEqual([a, b]);
    expect(state.undo.at(-1)?.lines).toEqual([
      { stop: c, line: through, made: state.lines.made[through], at: 1 },
      { stop: c, line: loop, made: state.lines.made[loop], at: 0 },
      { stop: c, line: loop, made: state.lines.made[loop], at: 3 },
    ]);
    // The undo record saves and loads with its places.
    const back = deserialize(serialize(state)).state;
    expect(back.undo.at(-1)?.lines).toEqual(state.undo.at(-1)?.lines);
    ok(state, command("Undo", {}));
    expect(lineStops(state.lines, through)).toEqual([a, c, b]);
    expect(lineStops(state.lines, loop)).toEqual([c, a, b, c]);
    expect(lineStops(state.lines, untouched)).toEqual([a, b]);
  });

  it("an undo puts a stop back only where its line still is, has room, and stays a list a line may run", () => {
    const state = city();
    street(state, X - 300, Z, X + 300, Z);
    street(state, X, Z - 300, X, Z + 300);
    const a = place(state, X - 150, Z);
    const b = place(state, X + 150, Z);
    const c = place(state, X, Z + 150);
    const kept = makeLine(state, [a, c, b], "Kept");
    const replaced = makeLine(state, [c, a, b], "Replaced");
    ok(state, command("BulldozeRoad", withEnds(state.roads, { segments: [state.stops.seg[c] ?? -1] })));
    // The second line is deleted, and its id made again on the same tick: a new line, which gets nothing back.
    expect(submit(state, command("DeleteLine", { line: replaced }))).toEqual({ ok: true });
    expect(submit(state, command("CreateLine", { stops: [b, a], name: "New" }))).toEqual({ ok: true });
    const tick = state.tick;
    while (state.pending.length > 0) expect(step(state)).toEqual([]);
    expect(state.tick).toBe(tick + 1);
    expect(state.lines.names[replaced]).toBe("New");
    ok(state, command("Undo", {}));
    expect(lineStops(state.lines, kept)).toEqual([a, c, b]);
    expect(lineStops(state.lines, replaced)).toEqual([b, a]);
  });
});

describe("saving lines (#1058)", () => {
  it("saves, loads and hashes the same a city with 64 lines of 32 stops", () => {
    const state = city();
    const stops: number[] = [];
    for (const z of [FZ - 300, FZ, FZ + 300]) {
      street(state, FX - 660, z, FX, z);
      street(state, FX, z, FX + 660, z);
      for (let i = 0; i < 11 && stops.length < LINES_BALANCE.maxStops; i++) stops.push(place(state, FX - 600 + 120 * i, z));
    }
    expect(stops).toHaveLength(LINES_BALANCE.maxStops);
    const rows: LineRow[] = Array.from({ length: LINES_BALANCE.max }, (_, id) => ({
      id,
      name: `Route ${id + 1}`,
      colour: id % LINES_BALANCE.colours,
      buses: 1 + (id % LINES_BALANCE.mostBuses),
      made: 0,
      // Each line a turn of the same stops, so no two are alike.
      stops: stops.map((_, i) => stops[(i + id) % stops.length] ?? -1),
    }));
    state.lines = withLines(state.lines, rows);
    expect(checkLines(state.lines, state.stops)).toBeNull();
    const back = deserialize(serialize(state)).state;
    expect(hashState(back)).toBe(hashState(state));
    expect(back.lines).toEqual(state.lines);
    expect(readLine(back.lines, 63).stops).toEqual(rows[63]?.stops);
  });

  it("refuses a save whose lines run through a stop that is gone, or two lines of one name", () => {
    const { state, stops } = stopsOnAStreet(2);
    const line = makeLine(state, stops, "Only");
    const goneStop = {
      ...state,
      lines: withLines(state.lines, [{ ...readLine(state.lines, line), stops: [0, 7] }]),
    };
    expect(() => deserialize(serialize(goneStop))).toThrow(/bus lines/);
    const twice = {
      ...state,
      lines: withLines(state.lines, [{ ...readLine(state.lines, line), id: 1, name: "ONLY" }]),
    };
    expect(() => deserialize(serialize(twice))).toThrow(/bus lines/);
  });
});

const FIXTURE_TREASURY = 50_000_000;

/** The fixture's session: three stops, two lines made and edited, the cross street bulldozed under a stop and undone, and a line deleted. */
function playSession(): SimState {
  seq = 0;
  const state = funded(createState(2026), FIXTURE_TREASURY);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  street(state, X - 300, Z, X + 300, Z);
  street(state, X, Z - 300, X, Z + 300);
  at(5);
  const a = place(state, X - 150, Z);
  const b = place(state, X + 150, Z);
  const c = place(state, X, Z + 150);
  at(10);
  ok(state, command("CreateLine", { stops: [a, c, b] }));
  ok(state, command("CreateLine", { stops: [c, a, b, c], name: "Loop" }));
  at(15);
  ok(state, command("RenameLine", { line: 0, name: "Crosstown" }));
  ok(state, command("SetLineBuses", { line: 0, buses: 3 }));
  ok(state, command("SetLineColour", { line: 1, colour: 7 }));
  ok(state, command("SetLineStops", { line: 1, stops: [a, b, c, a] }));
  at(20);
  ok(state, command("BulldozeRoad", withEnds(state.roads, { segments: [state.stops.seg[c] ?? -1] })));
  at(25);
  ok(state, command("Undo", {}));
  at(30);
  ok(state, command("DeleteLine", { line: 1 }));
  at(35);
  return state;
}

/** Records the fixture again: `WRITE_LINES_FIXTURE=1 pnpm exec vitest run test/lines.test.ts`. */
function writeFixture(): void {
  const state = playSession();
  const out: ReplayFixture = {
    description:
      "Bus lines on seed 2026 (M6-04, #1058). p1 builds two crossing streets and places three stops, makes a line through all three and a loop, renames the first, gives it three buses, recolours the loop and changes its stops, bulldozes the stretch of the cross street under the third stop, which leaves both lines, undoes the bulldoze, which puts it back in each, and deletes the loop.",
    seed: 2026,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
    treasury: FIXTURE_TREASURY,
  };
  writeFileSync(new URL("./fixtures/replay/lines.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

const fixture = fixtureJson as ReplayFixture;

describe("replay fixture lines (#1058)", () => {
  if (process.env["WRITE_LINES_FIXTURE"] === "1") it("writes the fixture", writeFixture);

  it("replays to its recorded hash, with the first line back through the third stop and the loop gone", () => {
    const state = expectReplay(fixture);
    expect(lineCount(state.lines)).toBe(1);
    expect(readLine(state.lines, 0)).toMatchObject({
      name: "Crosstown",
      buses: 3,
      stops: [0, 2, 1],
    });
    expect(state.log.map((e) => e.type)).toEqual(expect.arrayContaining(["CreateLine", "RenameLine", "SetLineBuses", "SetLineColour", "SetLineStops", "Undo", "DeleteLine"]));
  });

  it("matches the session played live", () => {
    expect(hashState(playSession())).toBe(fixture.hash);
  });
});
