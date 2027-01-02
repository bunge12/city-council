// The bus line tool (M6-06, PRD "Buses"). Each click on a stop adds it to a
// draft, drawn as a ribbon along the roads between its stops in the colour
// the line will get. A click on the first stop closes a loop, and any stop
// clicked after that joins the loop before it closes. A click on a road
// where there is no stop places one first, by the stop tool's own preview
// and `PlaceStop`, and adds it. Enter or a double click sends `CreateLine`,
// a right click takes the last step back and Escape drops the draft.
//
// "Add stops" in the line panel opens the draft on a line the city has, and
// finishing it then sends `SetLineStops`.
//
// A stop placed on the way is in the draft before the sim has answered, so
// clicks keep their order however long that takes: it stands there under a
// negative number until its id is known, and a draft finished meanwhile is
// sent once every stop in it has one.
//
// Tool state lives in the UI store (ui/store.ts); nothing here writes sim
// state.

import { LINES_BALANCE, STOPS_BALANCE, isLine, isStationStop, isStop, leastUsedColour, lineStops, linesAtStop, mostLinesAt, readLine, type CommandResult, type LineState, type SimState, type StopState } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { closedStops, openStops } from "./line-routes";
import type { RoadToolState } from "./road-tool";
import { previewStop, type StopHover, type StopPreview, type StopToolHost } from "./stop-tool";

type City = ReadonlyDeep<SimState>;

/** The line being drawn. */
export interface LineDraft {
  /** Its stops in order, a loop's first given once: a stop's id, or `-id` of the one being placed. */
  stops: readonly number[];
  loop: boolean;
  /** The line it changes, the log entry that made it, and the line's list as the draft last took it in, or null for a new one. */
  line: { id: number; made: number; base: readonly number[] } | null;
  /** Enter was pressed while a stop was still being placed: it is sent once that one stands. */
  finishing: boolean;
}

/** A stop sent for the draft and not yet placed. */
export interface PlacingStop {
  id: number;
  preview: StopPreview;
}

/** A line sent and not yet in the copy, drawn until it is. */
export interface SentLine {
  id: number;
  draft: LineDraft;
  colour: number;
}

/** The line tool's part of the UI store. */
export interface LineToolState {
  lineDraft: LineDraft | null;
  linePlacing: readonly PlacingStop[];
  lineSent: readonly SentLine[];
  /** The last refusal from the sim, or why a click or Enter did nothing. */
  lineNote: string | null;
}

export const INITIAL_LINE_TOOL: LineToolState = { lineDraft: null, linePlacing: [], lineSent: [], lineNote: null };

/** What the pointer is over: the stop tool's hover, and the stop there or -1. */
export interface LineHover extends StopHover {
  stop: number;
}

/** What a click would do now. */
export interface LinePreview {
  /**
   * `add` and `close` take the stop under the pointer, `place` puts a new
   * one down first, `last` is the stop just added, and `refused` does
   * nothing, for `reason`.
   */
  does: "add" | "close" | "place" | "last" | "refused";
  stop: number;
  /** The stop a click would place, or would if it could, or null over one that stands. */
  place: StopPreview | null;
  /** Why the click does nothing, or why the treasury cannot pay for the stop. */
  reason: string | null;
}

/** What the controller needs from the page. */
export interface LineToolHost {
  get(): RoadToolState & LineToolState;
  set(patch: Partial<RoadToolState & LineToolState>): void;
  city(): City | null;
  /** A number that changes whenever the copy's roads or stops do. */
  version(): number;
  plan: StopToolHost["plan"];
  send(type: "PlaceStop" | "CreateLine" | "SetLineStops", payload: unknown): Promise<CommandResult>;
  /** A draft was started: Escape should reach the tool before a panel opened after it. */
  started(): void;
  /** Line `id` was made, or its stops changed. */
  done(id: number): void;
}

const EMPTY: LineDraft = { stops: [], loop: false, line: null, finishing: false };

export const TOO_FEW_STOPS = "A line needs at least two stops";
const FULL = `A line can run through at most ${LINES_BALANCE.maxStops} stops`;
const ALREADY = "The line already stops here";

/** How many entries the sim would count: a loop's first stop twice. */
const listed = (d: LineDraft): number => d.stops.length + (d.loop ? 1 : 0);

/** What a click on stop `stop`, one that stands, would do to `draft`. */
export function clickOnStop(draft: LineDraft, stop: number): Omit<LinePreview, "place"> {
  const at = draft.stops.indexOf(stop);
  if (at < 0) return listed(draft) >= LINES_BALANCE.maxStops ? { does: "refused", stop, reason: FULL } : { does: "add", stop, reason: null };
  if (at === 0 && !draft.loop && draft.stops.length > 1) return listed(draft) >= LINES_BALANCE.maxStops ? { does: "refused", stop, reason: FULL } : { does: "close", stop, reason: null };
  // The second click of a double click lands on the stop the first one added, or on the one that closed the loop.
  if (at === draft.stops.length - 1 || at === 0) return { does: "last", stop, reason: null };
  return { does: "refused", stop, reason: ALREADY };
}

/**
 * Why `draft` may not call at stop `stop`, or null: as many lines call there as it takes, a bus station's kind or a kerb
 * stop's own cap (M6-23). A line that calls there already keeps it, as the sim lets it.
 */
export function stopFull(city: City, draft: LineDraft, stop: number): string | null {
  const lines = city.lines as LineState;
  if (draft.line && isLine(lines, draft.line.id) && lineStops(lines, draft.line.id).includes(stop)) return null;
  const stops = city.stops as StopState;
  const most = mostLinesAt(stops, city.buildings as SimState["buildings"], stop);
  if (linesAtStop(lines, stop) < most) return null;
  return isStationStop(stops, stop) ? `This bus station is full: it takes ${most} lines` : `This stop is full: it takes ${most} lines. A bus station takes more`;
}

/** The colour `draft` is drawn in: its line's, or the one the sim would give a new line. */
export function draftColour(lines: ReadonlyDeep<LineState>, draft: LineDraft): number {
  const all = lines as LineState;
  return draft.line && isLine(all, draft.line.id) ? (all.colour[draft.line.id] ?? 0) : leastUsedColour(all);
}

/** The stop nearest (x, z) no further than `radius` metres, or -1. */
export function nearestStop(stops: ReadonlyDeep<StopState>, x: number, z: number, radius: number): number {
  let best = radius * radius;
  let found = -1;
  for (let id = 0; id < stops.flags.length; id++) {
    if (!isStop(stops as StopState, id)) continue;
    const dx = (stops.x[id] ?? 0) - x;
    const dz = (stops.z[id] ?? 0) - z;
    const d2 = dx * dx + dz * dz;
    if (d2 > best || (d2 === best && found >= 0)) continue;
    best = d2;
    found = id;
  }
  return found;
}

/** The bus line tool's input handling. Its state is in the UI store. */
export class LineToolController {
  private readonly host: LineToolHost;
  private nextId = 1;
  private memo: { key: string; place: StopPreview | null } = { key: "", place: null };

  constructor(host: LineToolHost) {
    this.host = host;
  }

  active(): boolean {
    return this.host.get().tool === "line";
  }

  /** Turns the tool on, or off when it is on. A road being drawn is dropped. */
  toggle(): void {
    if (this.active()) this.leave();
    else this.start(null);
  }

  /** Turns the tool on with nothing drawn. */
  begin(): void {
    this.start(null);
  }

  /** Picks the tool up with line `id` as the draft, to add stops to its end, or to a loop before it closes. */
  edit(id: number): void {
    const lines = this.host.city()?.lines as LineState | undefined;
    if (!lines || !isLine(lines, id)) return;
    const row = readLine(lines, id);
    this.start({ ...EMPTY, ...openStops(row.stops), line: { id, made: row.made, base: row.stops } });
    this.host.started();
  }

  leave(): void {
    this.host.set({ tool: null, lineDraft: null, linePlacing: [], lineNote: null });
  }

  /** Escape: drops what is drawn, or leaves the tool. Returns whether it was on. A line's draft goes with the tool: there is nothing to start again from. */
  escape(): boolean {
    if (!this.active()) return false;
    const draft = this.host.get().lineDraft;
    if (draft && draft.line === null) this.host.set({ lineDraft: null, linePlacing: [], lineNote: null });
    else this.leave();
    return true;
  }

  /** A right click: opens a closed loop, or takes the last stop off. A stop placed on the way stays on the road. */
  back(): void {
    const draft = this.host.get().lineDraft;
    if (!this.active() || !draft) return;
    const stops = draft.loop ? draft.stops : draft.stops.slice(0, -1);
    const next = { ...draft, stops, loop: false, finishing: false };
    this.host.set({ lineNote: null, lineDraft: stops.length === 0 && draft.line === null ? null : next });
  }

  /** What a click over `hover` would do, or null where it does nothing and there is nothing to say. The treasury moves every tick, so `money` is part of the key. */
  preview(hover: LineHover, money = 0): LinePreview | null {
    const city = this.host.city();
    if (!this.active() || !city) return null;
    const draft = this.host.get().lineDraft ?? EMPTY;
    if (hover.stop >= 0) {
      const does = clickOnStop(draft, hover.stop);
      const full = does.does === "add" ? stopFull(city, draft, hover.stop) : null;
      return full === null ? { ...does, place: null } : { does: "refused", stop: hover.stop, reason: full, place: null };
    }
    if (!hover.ground) return null;
    const key = `${this.host.version()},${money},${hover.ground.x},${hover.ground.z},${hover.segment},${hover.deck ?? -1}`;
    if (key !== this.memo.key) this.memo = { key, place: previewStop(city, hover, (p) => this.host.plan(p)) };
    const place = this.memo.place;
    if (!place) return null;
    if (this.placingNear(hover.ground)) return { does: "last", stop: -1, place: null, reason: null };
    if (place.reason !== null) return { does: "refused", stop: -1, place, reason: place.reason };
    if (listed(draft) >= LINES_BALANCE.maxStops) return { does: "refused", stop: -1, place: null, reason: FULL };
    return { does: "place", stop: -1, place, reason: place.refusal };
  }

  /** A left click: does what the preview shows, or says why not. */
  click(hover: LineHover, money = 0): void {
    if (!this.active()) return;
    const p = this.preview(hover, money);
    if (!p) {
      const plan = hover.ground ? this.host.plan({ x: hover.ground.x, z: hover.ground.z }) : null;
      this.host.set({ lineNote: plan && !plan.ok ? plan.reason : null });
      return;
    }
    if (p.does === "last") return;
    if (p.does === "refused") {
      this.host.set({ lineNote: p.reason });
      return;
    }
    const s = this.host.get();
    // A click after Enter goes on with the line, so it waits for another Enter.
    const draft = { ...(s.lineDraft ?? EMPTY), finishing: false };
    if (s.lineDraft === null) this.host.started();
    if (p.does === "close") this.host.set({ lineNote: null, lineDraft: { ...draft, loop: true } });
    else if (p.does === "add") this.host.set({ lineNote: null, lineDraft: { ...draft, stops: [...draft.stops, p.stop] } });
    else if (p.place) this.place(draft, p.place);
  }

  /** Enter or a double click: sends the draft, or says why it cannot be. */
  finish(): void {
    const s = this.host.get();
    const draft = s.lineDraft;
    if (!this.active() || !draft) return;
    if (draft.stops.length < 2) {
      this.host.set({ lineNote: TOO_FEW_STOPS });
      return;
    }
    if (draft.stops.some((id) => id < 0)) {
      if (!draft.finishing) this.host.set({ lineDraft: { ...draft, finishing: true } });
      return;
    }
    const city = this.host.city();
    if (!city) return;
    const sent: SentLine = { id: this.nextId++, draft: { ...draft, finishing: false }, colour: draftColour(city.lines, draft) };
    const stops = closedStops(draft.stops, draft.loop);
    const { line } = draft;
    // A line's own draft goes with the tool; a new one leaves it on for the next line.
    this.host.set({ lineDraft: null, lineNote: null, lineSent: [...s.lineSent, sent], ...(line ? { tool: null } : {}) });
    const before = new Set(this.madeBy(city));
    void this.host.send(line ? "SetLineStops" : "CreateLine", line ? { line: line.id, stops } : { stops }).then((result) => {
      const now = this.host.get();
      this.host.set({ lineSent: now.lineSent.filter((l) => l.id !== sent.id) });
      if (result.ok) {
        const id = line ? line.id : this.newLine(before, stops);
        if (id >= 0) this.host.done(id);
        return;
      }
      // What was drawn comes back with the reason, unless the player has gone on to something else.
      if (now.lineDraft === null && (now.tool === "line" || (line && now.tool === null))) {
        this.host.set({ tool: "line", lineDraft: sent.draft, lineNote: result.reason });
        // The copy may have lost a stop, or the line, while it was out.
        this.refresh();
      }
    });
  }

  /**
   * The copy changed: takes stops that are gone out of the draft, and puts
   * away the draft of a line that is. A line changed under its own draft, in
   * the panel or by an undo, is taken in as it stands now, with what the
   * draft added and without what it took off.
   */
  refresh(): void {
    const city = this.host.city();
    const draft = this.host.get().lineDraft;
    if (!city || !draft) return;
    const lines = city.lines as LineState;
    if (draft.line && (!isLine(lines, draft.line.id) || lines.made[draft.line.id] !== draft.line.made)) {
      this.leave();
      return;
    }
    const list = draft.line ? readLine(lines, draft.line.id).stops : null;
    if (draft.line && list && list.join() !== draft.line.base.join()) {
      const now = openStops(list);
      const was = openStops(draft.line.base);
      const kept = now.stops.filter((id) => draft.stops.includes(id) || !was.stops.includes(id));
      const added = draft.stops.filter((id) => !was.stops.includes(id) && !kept.includes(id) && (id < 0 || isStop(city.stops as StopState, id)));
      this.host.set({ lineDraft: { stops: [...kept, ...added], loop: now.loop === was.loop ? draft.loop : now.loop, line: { ...draft.line, base: list }, finishing: false } });
      return;
    }
    const stops = draft.stops.filter((id) => id < 0 || isStop(city.stops as StopState, id));
    if (stops.length === draft.stops.length) return;
    this.host.set({ lineNote: "A stop on the line was removed", lineDraft: stops.length === 0 && !draft.line ? null : { ...draft, stops, loop: draft.loop && stops.length > 1, finishing: false } });
  }

  private start(draft: LineDraft | null): void {
    this.host.set({ tool: "line", lineDraft: draft, linePlacing: [], lineNote: null, roadStart: null, roadControl: null, roadChain: 0, roadNote: null });
  }

  /** Sends a stop and adds it to the draft, to take its id once it stands. */
  private place(draft: LineDraft, preview: StopPreview): void {
    const id = this.nextId++;
    this.host.set({ lineNote: null, lineDraft: { ...draft, stops: [...draft.stops, -id] }, linePlacing: [...this.host.get().linePlacing, { id, preview }] });
    void this.host.send("PlaceStop", preview.payload).then((result) => {
      const now = this.host.get();
      const linePlacing = now.linePlacing.filter((p) => p.id !== id);
      const draftNow = now.lineDraft;
      // Dropped meanwhile, or taken back off: the stop stands on its road all the same.
      if (!draftNow || !draftNow.stops.includes(-id)) {
        this.host.set({ linePlacing, ...(result.ok ? {} : { lineNote: result.reason }) });
        return;
      }
      const city = this.host.city();
      const stands = result.ok && city ? nearestStop(city.stops, preview.payload.x, preview.payload.z, STOPS_BALANCE.snapMetres + 1) : -1;
      if (stands < 0) {
        const stops = draftNow.stops.filter((s) => s !== -id);
        const lineDraft = stops.length === 0 && !draftNow.line ? null : { ...draftNow, stops, loop: draftNow.loop && stops.length > 1, finishing: false };
        this.host.set({ linePlacing, lineDraft, lineNote: result.ok ? "The stop was removed again" : result.reason });
        return;
      }
      this.host.set({ linePlacing, lineDraft: { ...draftNow, stops: draftNow.stops.map((s) => (s === -id ? stands : s)) } });
      if (draftNow.finishing) this.finish();
    });
  }

  /** Whether a stop is being placed where `at` is: a second click there is the first one's double. */
  private placingNear(at: { x: number; z: number }): boolean {
    return this.host.get().linePlacing.some(({ preview: { payload: p } }) => (p.x - at.x) ** 2 + (p.z - at.z) ** 2 < STOPS_BALANCE.snapMetres ** 2);
  }

  /** The log entries that made the city's lines, which no two lines share. */
  private madeBy(city: City): number[] {
    const lines = city.lines as LineState;
    return Array.from(lines.made).filter((_, id) => isLine(lines, id));
  }

  /** The newest line that was not there `before` and runs through `stops`, or -1. */
  private newLine(before: ReadonlySet<number>, stops: readonly number[]): number {
    const lines = this.host.city()?.lines as LineState | undefined;
    if (!lines) return -1;
    let found = -1;
    for (let id = 0; id < lines.flags.length; id++) {
      if (!isLine(lines, id) || before.has(lines.made[id] ?? -1)) continue;
      if (readLine(lines, id).stops.join() !== stops.join()) continue;
      if (found < 0 || (lines.made[id] ?? 0) > (lines.made[found] ?? 0)) found = id;
    }
    return found;
  }
}
