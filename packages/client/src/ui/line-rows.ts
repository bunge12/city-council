// What the bus line panel and the line tool's readout say (M6-06), worked
// out from the mirror's copy without a page, and the 12 colours a line may
// have. The sim keeps a line's colour as a number (`lines.colours` in
// economy.json) and the client holds what each looks like.

import { LINES_BALANCE, lineRows, lineRunning, type LineRow, type LineState } from "@city-council/sim";
import { closedStops, linePoints, openStops, type LandedState, type LineLength, type LineRoutes } from "../tools/line-routes";
import { formatDistance, formatDuration } from "../tools/route-tool";
import { lineUse, type LineUse, type TransitState } from "../tools/transit-use";
import type { LineDraft, LinePreview } from "../tools/line-tool";
import { formatMoneyShort } from "./format";

/** A line's colour: its name for the picker, and sRGB hex for the map and the panel. */
export interface LineColour {
  name: string;
  hex: number;
}

/**
 * The colours by the sim's number. A new line takes the first the fewest
 * lines have, so the ones furthest apart come first. Each reads on the
 * panel's slate and over grass and asphalt.
 */
export const LINE_COLOURS: readonly LineColour[] = [
  { name: "Blue", hex: 0x3d8bff },
  { name: "Red", hex: 0xf0443a },
  { name: "Yellow", hex: 0xffd02e },
  { name: "Purple", hex: 0xa95cf0 },
  { name: "Orange", hex: 0xff8a1f },
  { name: "Cyan", hex: 0x35dcef },
  { name: "Pink", hex: 0xff6fc0 },
  { name: "Lime", hex: 0xb4f03c },
  { name: "White", hex: 0xf4f7fa },
  { name: "Brown", hex: 0xb5794a },
  { name: "Lavender", hex: 0xb9b4ff },
  { name: "Emerald", hex: 0x12b886 },
];

/** Colour `index` as sRGB hex. */
export function lineHex(index: number): number {
  return (LINE_COLOURS[index] ?? LINE_COLOURS[0])?.hex ?? 0xffffff;
}

/** Colour `index` for CSS. */
export function lineCss(index: number): string {
  return `#${lineHex(index).toString(16).padStart(6, "0")}`;
}

/** Black or white, whichever reads better on colour `index`, for a number on it. */
export function inkOn(index: number): string {
  const h = lineHex(index);
  const light = ((h >> 16) & 255) * 0.299 + ((h >> 8) & 255) * 0.587 + (h & 255) * 0.114;
  return light > 125 ? "#0b1a22" : "#ffffff";
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** A line as the panel lists it. */
export interface LineEntry extends LineRow, LineLength {
  /** Its stops with a loop's closing one left off. */
  open: number[];
  loop: boolean;
  running: boolean;
  /** Seconds between its buses in the morning peak, by the sim (M6-08), or null: none has landed for its stops and roads as they are, it does not run, or it is broken. */
  wait: number | null;
  /** The stop its buses turn back at, counted from 1, where the sim found no way on though the copy's roads have one, or null. 0 where they get no further than the first. */
  turnsBack: number | null;
  /** Who rides it and its load against its capacity (M6-17), or null until a landing has counted it as it is. */
  use: LineUse | null;
}

/** A line's length as last worked out, by the log entry that made the line. */
export type LineLengths = Map<number, LineLength>;

/**
 * Every line of the city for the panel, by id. A line on the path the job
 * landed has that path's length (M6-08). Any other is routed here. The most
 * lines of the most stops take about 0.4 s to route on a map full of roads,
 * so of the lines whose hops are not known yet the first is routed each call
 * and the rest only while `more` says so. Until its turn a line shows the
 * length in `lengths`, its last. `whole` is false while any waits.
 */
export function lineEntries(state: LandedState & TransitState, routes: LineRoutes, lengths: LineLengths = new Map(), more: () => boolean = () => true): { entries: LineEntry[]; whole: boolean } {
  const lines = state.lines as LineState;
  let whole = true;
  let routed = 0;
  const entries = lineRows(lines).map((row) => {
    const { stops: open, loop } = openStops(row.stops);
    const { points } = linePoints(state, row.stops);
    const running = lineRunning(lines, row.id);
    const landed = running ? routes.landed(state, row.id) : null;
    if (landed && !landed.broken) lengths.set(row.made, { metres: landed.hops.slice(0, loop ? undefined : open.length - 1).reduce((m, h) => m + h.distance, 0), broken: null });
    else if (routes.ready(points, loop) || routed++ === 0 || more()) lengths.set(row.made, routes.measure(points, loop));
    else whole = false;
    const length = lengths.get(row.made) ?? { metres: 0, broken: null };
    const turnsBack = landed?.broken && length.broken === null ? landed.served : null;
    return { ...row, open, loop, running, ...length, wait: landed?.wait ?? null, turnsBack, use: lineUse(state, row.id, landed) };
  });
  return { entries, whole };
}

/** Why a line is not running, or null while it is. */
export function whyNotRunning(line: Pick<LineEntry, "open" | "running">): string | null {
  if (line.running) return null;
  return line.open.length === 0 ? "Not running: it has no stops left" : "Not running: it has one stop left";
}

/** The two stops no road joins, in words, or null. */
export function brokenText(broken: LineLength["broken"]): string | null {
  return broken === null ? null : `No road leads from stop ${broken[0]} to stop ${broken[1]}`;
}

/** Where the sim's buses turn back short of the line's end, in words, or null. */
export function turnsBackText(stop: number | null): string | null {
  if (stop === null) return null;
  const why = "the way on is too long, or not open yet";
  return stop < 2 ? `No buses run: ${why}` : `Buses turn back at stop ${stop}: ${why}`;
}

/** A line's figures on one row: its stops, length, buses and wait. The wait is a dash while the sim has none for it. */
export function lineFigures(line: Pick<LineEntry, "open" | "metres" | "buses" | "loop" | "wait">): string {
  return [`${plural(line.open.length, "stop", "stops")}${line.loop ? ", loop" : ""}`, formatDistance(line.metres), plural(line.buses, "bus", "buses"), `wait ${line.wait === null ? "–" : formatDuration(line.wait)}`].join(" · ");
}

/** Whole people, with thousands marked. */
export function formatPeople(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export const sumOf = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);

/** What a line carries, on one row (M6-17): "8,300 riders a day · fullest 1,120 of 2,050 an hour", or null before a landing has counted it. */
export function lineUseText(use: LineUse | null): string | null {
  if (!use) return null;
  const riders = `${formatPeople(use.riders)} ${Math.round(use.riders) === 1 ? "rider" : "riders"} a day`;
  return use.load ? `${riders} · fullest ${formatPeople(use.load.load)} of ${formatPeople(use.load.capacity)} an hour` : riders;
}

/** Whether a line is asked to carry more than its buses can. */
export function isFull(use: LineUse | null): boolean {
  return (use?.load?.crowding ?? 0) > 1;
}

/** How much longer a full line's riders wait: its extra wait is in whole seconds, and is 0 where the line is barely over. */
export function fullWaitText(extraWait: number): string {
  return extraWait < 1 ? "under 1 s" : formatDuration(extraWait);
}

/** `stops` with the one at `from` moved to `to`. */
export function moved(stops: readonly number[], from: number, to: number): number[] {
  const out = [...stops];
  const [stop] = out.splice(from, 1);
  if (stop !== undefined) out.splice(Math.max(0, Math.min(out.length, to)), 0, stop);
  return out;
}

/** The list for `SetLineStops` after an edit of a line's open list: a loop closes again on whichever stop is first now. */
export function stopsToSend(open: readonly number[], loop: boolean): number[] {
  return closedStops(open, loop);
}

/**
 * Where a row dragged to height `y` lands: the number of the other rows
 * whose middles are above it. `middles` are the rows' middles before the
 * drag, in order.
 */
export function dropIndex(middles: readonly number[], from: number, y: number): number {
  return middles.filter((m, i) => i !== from && m < y).length;
}

/** The line tool's readout: what a click does, what is drawn so far, and why not. */
export function lineToolLines(draft: LineDraft | null, metres: number, broken: LineLength["broken"], p: LinePreview | null): { title: string; detail: string; reason: string | null } {
  const count = draft?.stops.length ?? 0;
  const enter = draft?.line ? "Enter saves it" : `Enter makes the line, first bus ${formatMoneyShort(LINES_BALANCE.busPrice)}`;
  const drawn = count === 0 ? "" : `${plural(count, "stop", "stops")}${draft?.loop ? ", loop" : ""} · ${formatDistance(metres)}${count > 1 ? ` · ${enter}` : ""}`;
  const next = count + 1;
  let title = count === 0 ? "" : draft?.line ? "Adding stops" : "New bus line";
  if (p?.does === "add") title = count === 0 ? "Start a bus line here" : `Add stop ${next}`;
  else if (p?.does === "close") title = "Close the loop";
  else if (p?.does === "place") title = `${count === 0 ? "Place the first stop" : `Place stop ${next}`} · ${formatMoneyShort(p.place?.price ?? 0)}`;
  const reason = p?.reason ?? brokenText(broken);
  if (title === "" && reason !== null) title = "New bus line";
  return { title, detail: drawn, reason };
}
