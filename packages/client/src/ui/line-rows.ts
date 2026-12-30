// What the bus line panel and the line tool's readout say (M6-06), worked
// out from the mirror's copy without a page, and the 12 colours a line may
// have. The sim keeps a line's colour as a number (`lines.colours` in
// economy.json) and the client holds what each looks like.

import { LINES_BALANCE, lineRows, lineRunning, type LineRow, type LineState } from "@city-council/sim";
import { closedStops, hopsLength, linePoints, openStops, type LineRoutes } from "../tools/line-routes";
import { formatDistance } from "../tools/route-tool";
import type { LineDraft, LinePreview } from "../tools/line-tool";
import { formatMoneyShort } from "./format";
import type { MirrorState } from "./hooks";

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
export interface LineEntry extends LineRow {
  /** Its stops with a loop's closing one left off. */
  open: number[];
  loop: boolean;
  running: boolean;
  /** Metres by road from its first stop to its last, or once round a loop, on the client's own route. */
  metres: number;
  /** The first hop no road leads along, counted from 0, or -1. */
  broken: number;
}

/** A line's length as last worked out, by the log entry that made the line. */
export type LineLengths = Map<number, { metres: number; broken: number }>;

/**
 * Every line of the city for the panel, by id. The most lines of the most
 * stops take about 0.4 s to route on a map full of roads, so with `more`
 * a line whose hops are not known yet is routed only while it says so, and
 * shows the length in `lengths`, its last, until then. `whole` is false
 * while any waits.
 */
export function lineEntries(state: Pick<NonNullable<MirrorState>, "lines" | "stops">, routes: LineRoutes, lengths: LineLengths = new Map(), more: () => boolean = () => true): { entries: LineEntry[]; whole: boolean } {
  const lines = state.lines as LineState;
  let whole = true;
  const entries = lineRows(lines).map((row) => {
    const { stops: open, loop } = openStops(row.stops);
    const { points } = linePoints(state, row.stops);
    if (routes.ready(points, loop) || more()) lengths.set(row.made, hopsLength(routes.out(points, loop)));
    else whole = false;
    return { ...row, open, loop, running: lineRunning(lines, row.id), ...(lengths.get(row.made) ?? { metres: 0, broken: -1 }) };
  });
  return { entries, whole };
}

/** Why a line is not running, or null while it is. */
export function whyNotRunning(line: Pick<LineEntry, "open" | "running">): string | null {
  if (line.running) return null;
  return line.open.length === 0 ? "Not running: it has no stops left" : "Not running: it has one stop left";
}

/** The hop of `line` no road leads along, in words, or null. */
export function brokenText(line: Pick<LineEntry, "open" | "broken">): string | null {
  if (line.broken < 0) return null;
  return `No road leads from stop ${line.broken + 1} to stop ${line.broken + 1 >= line.open.length ? 1 : line.broken + 2}`;
}

/** A line's figures on one row: its stops, length, buses and wait. The wait is a dash until the sim works one out (M6-08). */
export function lineFigures(line: Pick<LineEntry, "open" | "metres" | "buses" | "loop">): string {
  return [`${plural(line.open.length, "stop", "stops")}${line.loop ? ", loop" : ""}`, formatDistance(line.metres), plural(line.buses, "bus", "buses"), "wait –"].join(" · ");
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
export function lineToolLines(draft: LineDraft | null, metres: number, broken: number, p: LinePreview | null): { title: string; detail: string; reason: string | null } {
  const count = draft?.stops.length ?? 0;
  const enter = draft?.line ? "Enter saves it" : `Enter makes the line, first bus ${formatMoneyShort(LINES_BALANCE.busPrice)}`;
  const drawn = count === 0 ? "" : `${plural(count, "stop", "stops")}${draft?.loop ? ", loop" : ""} · ${formatDistance(metres)}${count > 1 ? ` · ${enter}` : ""}`;
  const next = count + 1;
  let title = count === 0 ? "" : draft?.line ? "Adding stops" : "New bus line";
  if (p?.does === "add") title = count === 0 ? "Start a bus line here" : `Add stop ${next}`;
  else if (p?.does === "close") title = "Close the loop";
  else if (p?.does === "place") title = `${count === 0 ? "Place the first stop" : `Place stop ${next}`} · ${formatMoneyShort(p.place?.price ?? 0)}`;
  const reason = p?.reason ?? (broken >= 0 && draft ? brokenText({ open: [...draft.stops], broken }) : null);
  if (title === "" && reason !== null) title = "New bus line";
  return { title, detail: drawn, reason };
}
