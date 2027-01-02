// Bus lines (M6-04). A line is an ordered list of 2 to `lines.maxStops`
// stops, a name, a colour and a count of buses. It runs out and back, or
// round a loop when its last stop is its first; no other stop may appear
// twice. Lines live in flat arrays by line id (CLAUDE.md rule 7), at most
// `lines.max` of them, and their stops as runs in one shared array of stop
// ids, packed in line id order. A freed id is taken again lowest first.
//
// A stop that goes, by `RemoveStop` or with its road, is taken out of every
// line that has it. A line left with fewer than two different stops stays
// in state and is not running. A road command's undo record keeps the
// places the stops it removed had in their lines, and the undo puts each
// back where its line still has room.
//
// `state.lines` is replaced, never changed in place, so a host tells a
// change by reference, as it does for the stops.

import { ECONOMY } from "../economy/balance";
import { clearLineMoney, moveMoney } from "../economy/budget";
import { spendingRefusal } from "../economy/spend";
import { trimName } from "../plans/plans";
import { ROAD_CUSTOM_TYPES } from "../roads/balance";
import type { SimState } from "../state";
import { isStop } from "./stops";
import { lineCapProblem } from "./stations";
import { logLength } from "../log";

/** The lines' numbers from economy.json (M6-04). */
export const LINES_BALANCE = ECONOMY.lines;

/** The longest a line's name may be, in characters: a road type's rule. */
export const LINE_NAME_LENGTH = ROAD_CUSTOM_TYPES.maxNameLength;

/** A line's flag: the id holds a line. A free id has no flags. */
export const LINE_IN_USE = 1;

/** Every line of a city, in flat arrays by line id. Replaced, never changed in place. */
export interface LineState {
  /** LINE_IN_USE, or 0 for a free id. */
  flags: Uint8Array;
  /** Its colour, 0 to `lines.colours` - 1. The client holds the colours. */
  colour: Uint8Array;
  /** How many buses run on it, 1 to `lines.mostBuses`. 0 for a free id. */
  buses: Uint16Array;
  /**
   * The number of the log entry that made it, which no other line shares,
   * even one made on the same tick under a freed id. An undo puts a stop
   * back only into the line it was taken from.
   */
  made: Float64Array;
  /** Where its run of stops starts in `stops`. */
  first: Int32Array;
  /** How many entries its run has. */
  count: Uint8Array;
  /** Every line's stops, each line's a run, in line id order. */
  stops: Int32Array;
  /** Its name, trimmed, or "" for a free id. */
  names: string[];
}

/** One line as plain data, for a delta and for the commands' work. */
export interface LineRow {
  id: number;
  name: string;
  colour: number;
  buses: number;
  made: number;
  stops: number[];
}

/** Where a removed stop stood in a line, for a road command's undo record: line, the line's `made` entry, and index in its list. */
export interface LinePlace {
  stop: number;
  line: number;
  made: number;
  at: number;
}

/** A city with no lines. */
export function createLines(): LineState {
  return {
    flags: new Uint8Array(0),
    colour: new Uint8Array(0),
    buses: new Uint16Array(0),
    made: new Float64Array(0),
    first: new Int32Array(0),
    count: new Uint8Array(0),
    stops: new Int32Array(0),
    names: [],
  };
}

/** Whether `id` holds a line. */
export function isLine(lines: LineState, id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < lines.flags.length && ((lines.flags[id] ?? 0) & LINE_IN_USE) !== 0;
}

/** How many lines the city holds. */
export function lineCount(lines: LineState): number {
  let n = 0;
  for (let id = 0; id < lines.flags.length; id++) if (((lines.flags[id] ?? 0) & LINE_IN_USE) !== 0) n++;
  return n;
}

/** Line `id`'s list of stops, a copy. */
export function lineStops(lines: LineState, id: number): number[] {
  const first = lines.first[id] ?? 0;
  return Array.from(lines.stops.subarray(first, first + (lines.count[id] ?? 0)));
}

/** Whether a list of stops runs: two or more different stops. */
function runs(stops: readonly number[]): boolean {
  const first = stops[0];
  return stops.some((s) => s !== first);
}

/** Whether line `id` is running: in use, with two or more different stops. Derived, never stored. */
export function lineRunning(lines: LineState, id: number): boolean {
  return isLine(lines, id) && runs(lineStops(lines, id));
}

/** Whether a line's list is a loop: its last stop is its first. */
export function lineIsLoop(stops: readonly number[]): boolean {
  return stops.length > 2 && stops[0] === stops[stops.length - 1];
}

/** Line `id` as a row. */
export function readLine(lines: LineState, id: number): LineRow {
  return {
    id,
    name: lines.names[id] ?? "",
    colour: lines.colour[id] ?? 0,
    buses: lines.buses[id] ?? 0,
    made: lines.made[id] ?? 0,
    stops: lineStops(lines, id),
  };
}

/** Every line in use, as rows, ascending by id. */
export function lineRows(lines: LineState): LineRow[] {
  const rows: LineRow[] = [];
  for (let id = 0; id < lines.flags.length; id++) if (((lines.flags[id] ?? 0) & LINE_IN_USE) !== 0) rows.push(readLine(lines, id));
  return rows;
}

/**
 * The lines `rows` describe, a new table, the ids past the last in use
 * dropped. Rows for ids not in `rows` are free.
 */
export function linesFrom(rows: readonly LineRow[]): LineState {
  const sorted = [...rows].sort((p, q) => p.id - q.id);
  const length = sorted.length === 0 ? 0 : (sorted[sorted.length - 1]?.id ?? -1) + 1;
  const total = sorted.reduce((n, r) => n + r.stops.length, 0);
  const out: LineState = {
    flags: new Uint8Array(length),
    colour: new Uint8Array(length),
    buses: new Uint16Array(length),
    made: new Float64Array(length),
    first: new Int32Array(length),
    count: new Uint8Array(length),
    stops: new Int32Array(total),
    names: Array.from({ length }, () => ""),
  };
  let at = 0;
  let next = 0;
  for (let id = 0; id < length; id++) {
    out.first[id] = at;
    const row = sorted[next];
    if (row === undefined || row.id !== id) continue;
    next++;
    out.flags[id] = LINE_IN_USE;
    out.colour[id] = row.colour;
    out.buses[id] = row.buses;
    out.made[id] = row.made;
    out.count[id] = row.stops.length;
    out.names[id] = row.name;
    out.stops.set(row.stops, at);
    at += row.stops.length;
  }
  return out;
}

/** `lines` with each of `rows` put in under its id, and each of `free` freed. */
export function withLines(lines: LineState, rows: readonly LineRow[], free: readonly number[] = []): LineState {
  const byId = new Map(lineRows(lines).map((r) => [r.id, r]));
  for (const id of free) byId.delete(id);
  for (const row of rows) byId.set(row.id, row);
  return linesFrom([...byId.values()]);
}

// ---- Checking a command ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Why `value` is not a list of stops a line may run through, or null: 2 to
 * `lines.maxStops` ids of stops the city holds, none twice except the first
 * as the last, and none that has as many lines as it takes, unless line
 * `line` calls at it already (M6-23, stations.ts). -1 for a new line.
 */
export function stopListProblem(state: SimState, value: unknown, line = -1): string | null {
  if (!Array.isArray(value)) return "A line needs a list of stops";
  if (value.length < 2) return "A line needs at least two stops";
  if (value.length > LINES_BALANCE.maxStops) return `A line can run through at most ${LINES_BALANCE.maxStops} stops`;
  for (const id of value) if (typeof id !== "number" || !isStop(state.stops, id)) return "One of those stops is gone";
  const list = value as number[];
  return repeatProblem(list) ?? lineCapProblem(state, list, line);
}

/** Why a list repeats a stop it may not, or null: only the first may come again, and only as the last. */
function repeatProblem(list: readonly number[]): string | null {
  const seen = new Set<number>();
  const last = list.length - 1;
  for (let i = 0; i < list.length; i++) {
    const id = list[i] as number;
    if (!seen.has(id)) {
      seen.add(id);
      continue;
    }
    if (i === last && id === list[0] && last >= 2) continue;
    return last === 1 ? "A line needs two different stops" : "A line can pass a stop only once. Only its first stop may come again, as its last, to make a loop";
  }
  return null;
}

/** The name in a payload, trimmed, or why it is not one line `except` may take. "" when the payload has none and `optional`. */
function nameIn(state: SimState, raw: unknown, except: number, optional: boolean): string | { reason: string } {
  if (raw === undefined && optional) return "";
  if (typeof raw !== "string") return { reason: "A line's name must be text" };
  const name = trimName(raw);
  if (name === "") return optional ? "" : { reason: "A line needs a name" };
  if (Array.from(name).length > LINE_NAME_LENGTH)
    return {
      reason: `A line's name can be at most ${LINE_NAME_LENGTH} characters`,
    };
  if (nameTaken(state.lines, name, except)) return { reason: `There is already a line called ${name}` };
  return name;
}

/** Whether a line other than `except` has `name`, in any case. */
function nameTaken(lines: LineState, name: string, except: number): boolean {
  const lower = name.toLowerCase();
  for (let id = 0; id < lines.flags.length; id++) if (id !== except && isLine(lines, id) && (lines.names[id] ?? "").toLowerCase() === lower) return true;
  return false;
}

/** The line id in a payload, or why it is not one. */
function lineIn(state: SimState, payload: unknown, type: string): number | { reason: string } {
  const id = isRecord(payload) ? payload["line"] : undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return { reason: `${type} payload.line must be a line id` };
  if (!isLine(state.lines, id)) return { reason: "That line is gone" };
  return id;
}

/** The lowest free line id, or -1 at the cap. */
function freeLineId(lines: LineState): number {
  for (let id = 0; id < LINES_BALANCE.max; id++) if (!isLine(lines, id)) return id;
  return -1;
}

/** The first of the fixed colours the fewest lines use. */
export function leastUsedColour(lines: LineState): number {
  const used = new Array<number>(LINES_BALANCE.colours).fill(0);
  for (let id = 0; id < lines.flags.length; id++) {
    const c = lines.colour[id] ?? 0;
    if (isLine(lines, id) && c < used.length) used[c] = (used[c] ?? 0) + 1;
  }
  let best = 0;
  for (let c = 1; c < used.length; c++) if ((used[c] ?? 0) < (used[best] ?? 0)) best = c;
  return best;
}

/** "Line N" for the lowest N from 1 no line is called. */
function defaultName(lines: LineState): string {
  for (let n = 1; ; n++) {
    const name = `Line ${n}`;
    if (!nameTaken(lines, name, -1)) return name;
  }
}

/** What a `CreateLine` would make: the line as a row, and the price of its first bus. */
export interface LinePlan {
  row: LineRow;
  price: number;
}

/**
 * Checks a `CreateLine` payload, `{ stops, name? }`, against `state`: the
 * line it would make, or why it is refused. The first bus's price is
 * checked against the treasury. Changes nothing.
 */
export function planCreateLine(state: SimState, payload: unknown): { ok: true; plan: LinePlan } | { ok: false; reason: string } {
  if (!isRecord(payload)) return { ok: false, reason: "CreateLine needs a list of stops" };
  const problem = stopListProblem(state, payload["stops"]);
  if (problem !== null) return { ok: false, reason: problem };
  const name = nameIn(state, payload["name"], -1, true);
  if (typeof name !== "string") return { ok: false, reason: name.reason };
  const id = freeLineId(state.lines);
  if (id < 0)
    return {
      ok: false,
      reason: `A city can hold ${LINES_BALANCE.max} lines, and this one has them all`,
    };
  const price = LINES_BALANCE.busPrice;
  const refusal = spendingRefusal(state, price);
  if (refusal !== null) return { ok: false, reason: refusal };
  const row: LineRow = {
    id,
    name: name === "" ? defaultName(state.lines) : name,
    colour: leastUsedColour(state.lines),
    buses: 1,
    made: logLength(state),
    stops: [...(payload["stops"] as number[])],
  };
  return { ok: true, plan: { row, price } };
}

/** Makes the line `plan` describes and charges its first bus on the construction line. */
export function createLine(state: SimState, plan: LinePlan): void {
  state.lines = withLines(state.lines, [plan.row]);
  clearLineMoney(state.budget, plan.row.id);
  moveMoney(state, "construction", plan.price);
}

/** What one of the line edits would leave: the line's new row, and what it costs. */
export interface LineEdit {
  row: LineRow;
  price: number;
}

/**
 * Checks a `SetLineStops`, `SetLineBuses`, `RenameLine` or `SetLineColour`
 * payload: the line as the command would leave it, or why it is refused.
 * Changes nothing.
 */
export function planLineEdit(state: SimState, type: string, payload: unknown): { ok: true; edit: LineEdit } | { ok: false; reason: string } {
  const id = lineIn(state, payload, type);
  if (typeof id !== "number") return { ok: false, reason: id.reason };
  const p = payload as Record<string, unknown>;
  const row = readLine(state.lines, id);
  switch (type) {
    case "SetLineStops": {
      const problem = stopListProblem(state, p["stops"], id);
      if (problem !== null) return { ok: false, reason: problem };
      return {
        ok: true,
        edit: {
          row: { ...row, stops: [...(p["stops"] as number[])] },
          price: 0,
        },
      };
    }
    case "SetLineBuses": {
      const buses = p["buses"];
      if (typeof buses !== "number" || !Number.isSafeInteger(buses) || buses < 1 || buses > LINES_BALANCE.mostBuses)
        return {
          ok: false,
          reason: `A line runs 1 to ${LINES_BALANCE.mostBuses} buses`,
        };
      // Each bus added is bought, and one taken away brings nothing back.
      const price = Math.max(0, buses - row.buses) * LINES_BALANCE.busPrice;
      const refusal = spendingRefusal(state, price);
      if (refusal !== null) return { ok: false, reason: refusal };
      return { ok: true, edit: { row: { ...row, buses }, price } };
    }
    case "RenameLine": {
      const name = nameIn(state, p["name"], id, false);
      if (typeof name !== "string") return { ok: false, reason: name.reason };
      return { ok: true, edit: { row: { ...row, name }, price: 0 } };
    }
    case "SetLineColour": {
      const colour = p["colour"];
      if (typeof colour !== "number" || !Number.isSafeInteger(colour) || colour < 0 || colour >= LINES_BALANCE.colours)
        return {
          ok: false,
          reason: `A line's colour is one of the ${LINES_BALANCE.colours}, 0 to ${LINES_BALANCE.colours - 1}`,
        };
      return { ok: true, edit: { row: { ...row, colour }, price: 0 } };
    }
    default:
      return { ok: false, reason: `${type} is not a line edit` };
  }
}

/** Applies an edit `planLineEdit` gave, and charges what it costs on the construction line. */
export function editLine(state: SimState, edit: LineEdit): void {
  state.lines = withLines(state.lines, [edit.row]);
  if (edit.price !== 0) moveMoney(state, "construction", edit.price);
}

/** Checks a `DeleteLine` payload, `{ line }`. The id, or why it is refused. */
export function planDeleteLine(state: SimState, payload: unknown): { ok: true; id: number } | { ok: false; reason: string } {
  const id = lineIn(state, payload, "DeleteLine");
  return typeof id === "number" ? { ok: true, id } : { ok: false, reason: id.reason };
}

/** Deletes line `id`. Its buses bring nothing back. */
export function deleteLine(state: SimState, id: number): void {
  state.lines = withLines(state.lines, [], [id]);
  clearLineMoney(state.budget, id);
}

// ---- Stops that go and come back ----

/**
 * Takes each of the stops `gone` out of every line that has it, and
 * returns the places they had, ascending by line and then by index, for a
 * road command's undo record. A line left with fewer than two different
 * stops stays, and is not running. Changes nothing when no line has one.
 */
export function dropStopsFromLines(state: SimState, gone: readonly number[]): LinePlace[] {
  if (gone.length === 0 || state.lines.flags.length === 0) return [];
  const set = new Set(gone);
  const places: LinePlace[] = [];
  const changed: LineRow[] = [];
  for (const row of lineRows(state.lines)) {
    if (!row.stops.some((s) => set.has(s))) continue;
    row.stops.forEach((stop, at) => {
      if (set.has(stop)) places.push({ stop, line: row.id, made: row.made, at });
    });
    changed.push({ ...row, stops: row.stops.filter((s) => !set.has(s)) });
  }
  if (changed.length > 0) state.lines = withLines(state.lines, changed);
  return places;
}

/**
 * Puts back the stops an undo record kept in the lines they were taken
 * from: each at its old index, or the end when the line is shorter now,
 * where the line is still the one it was taken from, its stop is back,
 * the line has room, and the list stays one a line may run through.
 * Places go in ascending by index, so a stop that was a loop's first and
 * last comes back at both ends.
 */
export function restoreLinePlaces(state: SimState, places: readonly LinePlace[]): void {
  if (places.length === 0) return;
  const rows = new Map<number, LineRow>();
  const sorted = [...places].sort((p, q) => p.line - q.line || p.at - q.at);
  for (const place of sorted) {
    if (!isLine(state.lines, place.line) || (state.lines.made[place.line] ?? -1) !== place.made || !isStop(state.stops, place.stop)) continue;
    const row = rows.get(place.line) ?? readLine(state.lines, place.line);
    if (row.stops.length >= LINES_BALANCE.maxStops) continue;
    const stops = [...row.stops];
    stops.splice(Math.min(place.at, stops.length), 0, place.stop);
    if (repeatProblem(stops) !== null) continue;
    rows.set(place.line, { ...row, stops });
  }
  if (rows.size > 0) state.lines = withLines(state.lines, [...rows.values()]);
}

// ---- Deltas ----

/**
 * The lines that differ between `before` and `after`, each whole, and the
 * ids freed, for a delta (M6-04). Ascending by id.
 */
export function lineDelta(before: LineState, after: LineState): { rows: LineRow[]; freed: number[] } {
  const rows: LineRow[] = [];
  const freed: number[] = [];
  const n = Math.max(before.flags.length, after.flags.length);
  for (let id = 0; id < n; id++) {
    const was = isLine(before, id);
    const is = isLine(after, id);
    if (!is) {
      if (was) freed.push(id);
      continue;
    }
    const row = readLine(after, id);
    if (was && sameRow(readLine(before, id), row)) continue;
    rows.push(row);
  }
  return { rows, freed };
}

function sameRow(p: LineRow, q: LineRow): boolean {
  return p.name === q.name && p.colour === q.colour && p.buses === q.buses && p.made === q.made && p.stops.length === q.stops.length && p.stops.every((s, i) => s === q.stops[i]);
}

/** Why `value` is not one line row of a delta, or null. Shape only: the stops it names come with the same delta. */
export function checkLineRow(value: unknown): string | null {
  if (!isRecord(value)) return "a line is not an object";
  const { id, name, colour, buses, made, stops } = value;
  if (!Number.isSafeInteger(id) || (id as number) < 0 || (id as number) >= LINES_BALANCE.max) return "a line has no id";
  if (typeof name !== "string" || name === "") return `line ${id} has no name`;
  if (!Number.isSafeInteger(colour) || (colour as number) < 0 || (colour as number) >= LINES_BALANCE.colours) return `line ${id} has no colour`;
  if (!Number.isSafeInteger(buses) || (buses as number) < 1 || (buses as number) > LINES_BALANCE.mostBuses) return `line ${id} runs ${String(buses)} buses`;
  if (!Number.isSafeInteger(made) || (made as number) < 0) return `line ${id} has no entry it was made by`;
  if (!Array.isArray(stops) || stops.length > LINES_BALANCE.maxStops || stops.some((s) => !Number.isSafeInteger(s) || s < 0)) return `line ${id} has a malformed list of stops`;
  return null;
}

// ---- Checking a save ----

/** Why `value` is not one place an undo record keeps, or null. */
export function checkLinePlace(value: unknown): string | null {
  if (!isRecord(value)) return "a line place it keeps is not an object";
  const { stop, line, made, at } = value;
  if (!Number.isSafeInteger(stop) || (stop as number) < 0) return "a line place it keeps has no stop";
  if (!Number.isSafeInteger(line) || (line as number) < 0 || (line as number) >= LINES_BALANCE.max) return "a line place it keeps has no line";
  if (!Number.isSafeInteger(made) || (made as number) < 0) return "a line place it keeps has no entry";
  if (!Number.isSafeInteger(at) || (at as number) < 0 || (at as number) >= LINES_BALANCE.maxStops) return "a line place it keeps has no index";
  return null;
}

/**
 * Why `value` is not the lines of a city with bus stops `stops`, or null:
 * arrays of one length, no longer than `lines.max`, packed runs, each line
 * in use with a name no other has, a colour, 1 to `lines.mostBuses` buses
 * and a list of stops the city holds with no repeat but a loop's. A line
 * may be left with fewer than two stops, or one stop twice, by stops that
 * went. With no stops, as for a delta, the stops are not looked up.
 */
export function checkLines(value: unknown, stops: SimState["stops"] | null): string | null {
  if (!isRecord(value)) return "they are not an object";
  const { flags, colour, buses, made, first, count, stops: list, names } = value;
  if (
    !(flags instanceof Uint8Array) ||
    !(colour instanceof Uint8Array) ||
    !(buses instanceof Uint16Array) ||
    !(made instanceof Float64Array) ||
    !(first instanceof Int32Array) ||
    !(count instanceof Uint8Array) ||
    !(list instanceof Int32Array)
  ) {
    return "their arrays are not typed arrays of the right kind";
  }
  if (!Array.isArray(names) || names.some((n) => typeof n !== "string")) return "their names are not one string a line";
  const n = flags.length;
  if (n > LINES_BALANCE.max) return `they hold ${n} ids, more than ${LINES_BALANCE.max}`;
  if (colour.length !== n || buses.length !== n || made.length !== n || first.length !== n || count.length !== n || names.length !== n) return "their arrays differ in length";
  const lower = new Set<string>();
  let at = 0;
  for (let id = 0; id < n; id++) {
    if ((first[id] ?? -1) !== at) return `line ${id}'s stops are not packed`;
    const f = flags[id] ?? 0;
    if (f === 0) {
      // As `linesFrom` writes it, so a save and a mirror's copy have one shape.
      if ((count[id] ?? 0) !== 0 || names[id] !== "" || (buses[id] ?? 0) !== 0 || (colour[id] ?? 0) !== 0 || (made[id] ?? 0) !== 0) return `free line ${id} holds something`;
      if (id === n - 1) return "they end with a free id";
      continue;
    }
    if (f !== LINE_IN_USE) return `line ${id} has flags ${f}`;
    const name = names[id] as string;
    if (name === "" || name !== trimName(name) || Array.from(name).length > LINE_NAME_LENGTH) return `line ${id} has a malformed name`;
    if (lower.has(name.toLowerCase())) return `two lines are called ${name}`;
    lower.add(name.toLowerCase());
    if ((colour[id] ?? 0) >= LINES_BALANCE.colours) return `line ${id} has colour ${colour[id]}`;
    if ((buses[id] ?? 0) < 1 || (buses[id] ?? 0) > LINES_BALANCE.mostBuses) return `line ${id} runs ${buses[id]} buses`;
    if (!Number.isSafeInteger(made[id]) || (made[id] ?? -1) < 0) return `line ${id} has no entry it was made by`;
    const c = count[id] ?? 0;
    if (c > LINES_BALANCE.maxStops) return `line ${id} runs through ${c} stops`;
    const run = Array.from(list.subarray(at, at + c));
    if (run.length !== c) return `line ${id}'s stops run past the end`;
    if (stops !== null && run.some((s) => !isStop(stops, s))) return `line ${id} runs through a stop that is gone`;
    // A line that stops left may be one stop twice, [A, A]: that is the one other list allowed.
    if (!(c === 2 && run[0] === run[1]) && repeatProblem(run) !== null) return `line ${id} passes a stop twice`;
    at += c;
  }
  if (at !== list.length) return "their stops run past the last line";
  return null;
}
