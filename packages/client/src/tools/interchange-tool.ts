// The interchange tool (M5.6-13, PRD "Interchange tool"). The player points
// at a highway crossing a road on another level, or ending on another
// highway, and the generator's default template shows as an outline; a
// click makes it a draft to adjust and build.
//
// The draft is held here, in the UI store, and never in sim state while it
// is open: the point it was drafted at and what the player changed (the
// template, how far along each road the ramps leave and land, the ramps
// left out). The items are the generator's (`draftInterchange`, run on the
// mirror's copy) for those choices, worked out again whenever one changes
// or the roads do, and priced by a rehearsal of items that are not stored
// (`rehearsePlan`'s draft form, through the mirror's `draftPreview`).
//
// "Keep as plan", and leaving the tool with a draft open, store the draft as
// one `CreatePlan` that carries its items: one log entry. "Build" stores it
// the same way and then builds it with `BuildPlan`. Escape drops the draft.
// Nothing here writes sim state.

import {
  CLOVERLEAF_RAMPS,
  DIAMOND_RAMPS,
  INTERCHANGE_BALANCE,
  ROAD_TYPE_UNLOCKS,
  TRUMPET_RAMPS,
  draftInterchange,
  lockNote,
  nowhereForInterchange,
  planIds,
  planName,
  readCrossing,
  readHighways,
  readJunction,
  type CommandResult,
  type InterchangeDraft,
  type InterchangeOptions,
  type InterchangeResult,
  type InterchangeTemplate,
  type TrumpetCross,
  type BuildRoadPayload,
  type PlanRoadInput,
  type PlanView,
  type SimState,
} from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { findPlan, type PlanModeState } from "./plan-mode";
import type { RoadToolState } from "./road-tool";

/** What the player chose for a draft. Null lengths are the generator's own. */
export interface InterchangeDraftState {
  /** The point drafted at: the crossing or the junction the click found. */
  x: number;
  z: number;
  template: InterchangeTemplate;
  /** How far from the crossing the ramps leave and join the highway, metres, or null for the template's. */
  leave: number | null;
  /** How far from the crossing the ramps land on the road, or meet the ending highway, or null for the template's. */
  land: number | null;
  /** The ramps left out, by name (`DIAMOND_RAMPS`, `TRUMPET_RAMPS`). */
  drop: readonly string[];
  /** A T's ramps across the through highway, over or under it, where the player chose; left out, the generator's. */
  cross?: TrumpetCross;
  /** A trumpet's loop, on the left or the right of the ending highway, where the player chose; left out, the left. */
  loop?: "left" | "right";
  /**
   * A highway drawn with the road tool to end on another at its level, not
   * built: Make interchange drafts the T for it, the highway its first item.
   */
  road?: BuildRoadPayload;
}

/** The interchange tool's part of the UI store. */
export interface InterchangeToolState {
  /** The draft open, or null. */
  interchangeDraft: InterchangeDraftState | null;
  /** Why the last Build or Keep was refused, or null. */
  interchangeNote: string | null;
  /** A Build or Keep sent and not yet answered. */
  interchangeBusy: boolean;
}

export const INITIAL_INTERCHANGE_TOOL: InterchangeToolState = {
  interchangeDraft: null,
  interchangeNote: null,
  interchangeBusy: false,
};

type City = ReadonlyDeep<SimState>;
type Store = RoadToolState & InterchangeToolState & PlanModeState;

const asState = (city: City): SimState => city as unknown as SimState;

/** What the tool shows with the pointer at a point: nothing, why no interchange fits there, or the default template's draft. */
export type InterchangeHover = { kind: "none" } | { kind: "refused"; reason: string } | { kind: "draft"; draft: InterchangeDraft };

/** A handle on the map: which length it moves, where it is, and the line it slides along. */
export interface InterchangeHandle {
  which: "leave" | "land";
  x: number;
  z: number;
  /** The length it shows now, metres. */
  value: number;
  /** Where the handle's line starts and its direction, a unit vector: the length is the distance along it. */
  ox: number;
  oz: number;
  dx: number;
  dz: number;
  /** The range the length may take. */
  min: number;
  max: number;
}

/** The ramps a template has, in the order the panel lists them. */
export function rampsOf(template: InterchangeTemplate): readonly string[] {
  return template === "trumpet" || template === "directionalT" ? TRUMPET_RAMPS : template === "cloverleaf" ? CLOVERLEAF_RAMPS : DIAMOND_RAMPS;
}

/** The generator's options for draft `d`. */
export function optionsOf(d: InterchangeDraftState): InterchangeOptions {
  const options: InterchangeOptions = { template: d.template };
  if (d.leave !== null) options.leave = d.leave;
  if (d.land !== null) options.land = d.land;
  if (d.road !== undefined) options.road = d.road;
  if (d.cross !== undefined) options.cross = d.cross;
  if (d.loop !== undefined) options.loop = d.loop;
  if (d.drop.length > 0) options.keep = rampsOf(d.template).filter((r) => !d.drop.includes(r)) as NonNullable<InterchangeOptions["keep"]>;
  return options;
}

/** A template's name for the panel and a plan: "Diamond", "Trumpet", "Directional T", "Cloverleaf". */
export function templateName(template: InterchangeTemplate): string {
  return template === "trumpet" ? "Trumpet" : template === "directionalT" ? "Directional T" : template === "cloverleaf" ? "Cloverleaf" : "Diamond";
}

/** The name a stored draft gets: the template's, "Diamond interchange", with the lowest number no live plan is named with. */
export function draftPlanName(plans: PlanView | null, template: InterchangeTemplate): string {
  const base = `${templateName(template)} interchange`;
  const taken = new Set(plans ? planIds(plans).map((id) => planName(plans, id)) : []);
  let n = 1;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** The point a draft is anchored at: the crossing or junction the generator read. */
export function anchorOf(draft: InterchangeDraft): { x: number; z: number } {
  const at = draft.crossing ?? draft.junction;
  return { x: at?.x ?? 0, z: at?.z ?? 0 };
}

/**
 * The handles of a draft the generator made with lengths `leave` and
 * `land` (the template's where null). A diamond has one on the highway,
 * where its first ramp kept leaves or joins it, and one on the road where
 * that ramp lands, so both sit by the ramps a half diamond keeps. A trumpet
 * has one on the ending highway where the ramps meet it, and one on the
 * through highway where a slip ramp leaves or joins it, while one is kept;
 * a directional T the same. A cloverleaf has one where its first outer ramp
 * kept leaves its highway.
 */
export function handlesOf(draft: InterchangeDraft, leave: number | null, land: number | null): InterchangeHandle[] {
  const out: InterchangeHandle[] = [];
  const c = draft.crossing;
  if (draft.template === "diamond" && c) {
    const d = INTERCHANGE_BALANCE.diamond;
    const lands = land ?? draft.land ?? d.land;
    const leaves = leave ?? draft.leave ?? d.leave;
    const shift = lands * Math.abs(c.hx * c.sx + c.hz * c.sz);
    const first = draft.items.findIndex((item) => item.kind === "road");
    const ramp = draft.items[first] as PlanRoadInput | undefined;
    if (!ramp) return out;
    const exit = (draft.names[first] ?? "").startsWith("exit");
    const onHighway = exit ? ramp.from : ramp.to;
    const onRoad = exit ? ramp.to : ramp.from;
    // Each ramp leaves the highway `leave` along it from the foot of its landing, so the foot is that far back from its end.
    const hs = (onHighway.x - c.x) * c.hx + (onHighway.z - c.z) * c.hz - ((onRoad.x - c.x) * c.hx + (onRoad.z - c.z) * c.hz) < 0 ? -1 : 1;
    out.push({ which: "leave", value: leaves, x: onHighway.x, z: onHighway.z, ox: onHighway.x - hs * c.hx * leaves, oz: onHighway.z - hs * c.hz * leaves, dx: hs * c.hx, dz: hs * c.hz, min: Math.ceil(shift + d.min), max: d.max });
    const rs = (onRoad.x - c.x) * c.sx + (onRoad.z - c.z) * c.sz < 0 ? -1 : 1;
    out.push({ which: "land", value: lands, x: onRoad.x, z: onRoad.z, ox: c.x, oz: c.z, dx: rs * c.sx, dz: rs * c.sz, min: d.min, max: d.max });
    return out;
  }
  if (draft.template === "cloverleaf" && c) {
    // One handle, where the first outer ramp kept leaves its highway: the outer ramps all stand that far from the crossing.
    const first = draft.names.findIndex((n) => n.startsWith("outer"));
    const ramp = draft.items[first] as PlanRoadInput | undefined;
    if (!ramp) return out;
    const dx = ramp.from.x - c.x;
    const dz = ramp.from.z - c.z;
    const l = Math.hypot(dx, dz);
    if (l === 0) return out;
    const cl = INTERCHANGE_BALANCE.cloverleaf;
    out.push({ which: "leave", value: leave ?? Math.round(l), x: ramp.from.x, z: ramp.from.z, ox: c.x, oz: c.z, dx: dx / l, dz: dz / l, min: cl.min, max: cl.max });
    return out;
  }
  const j = draft.junction;
  if (!j) return out;
  const t = INTERCHANGE_BALANCE.trumpet;
  // Left to the generator, the cut back it laid the draft out with: its own, or the shortest where that did not fit (#968).
  const lands = land ?? draft.land ?? t.land;
  out.push({ which: "land", value: lands, x: j.x + j.bx * lands, z: j.z + j.bz * lands, ox: j.x, oz: j.z, dx: j.bx, dz: j.bz, min: t.min, max: t.max });
  // The foot, on the through highway's line, of where the ramps meet the ending highway: slip ramps are placed from there.
  const along = lands * (j.bx * j.hx + j.bz * j.hz);
  const fx = j.x + j.hx * along;
  const fz = j.z + j.hz * along;
  const at = slipEnd(draft);
  if (at) {
    const t0 = (at.x - fx) * j.hx + (at.z - fz) * j.hz;
    const sign = t0 < 0 ? -1 : 1;
    out.push({ which: "leave", value: leave ?? Math.round(Math.abs(t0)), x: at.x, z: at.z, ox: fx, oz: fz, dx: j.hx * sign, dz: j.hz * sign, min: 1, max: t.max });
  }
  return out;
}

/** Where a trumpet's slip ramp leaves or joins the through highway, from its items, or null with both slip ramps left out. */
function slipEnd(draft: InterchangeDraft): { x: number; z: number } | null {
  for (let i = 0; i < draft.names.length; i++) {
    const item = draft.items[i];
    if (!item || item.kind !== "road") continue;
    if (draft.names[i] === "nearExit") return (item as PlanRoadInput).from;
    if (draft.names[i] === "nearEntry") return (item as PlanRoadInput).to;
  }
  return null;
}

/** The length handle `h` takes with the pointer at ground point (x, z): along its line, within its range, in whole metres. */
export function lengthAt(h: InterchangeHandle, x: number, z: number): number {
  const t = Math.abs((x - h.ox) * h.dx + (z - h.oz) * h.dz);
  return Math.max(h.min, Math.min(h.max, Math.round(t)));
}

/** What the controller needs from the page. */
export interface InterchangeToolHost {
  get(): Store;
  set(patch: Partial<Store>): void;
  city(): City | null;
  /** A number that changes whenever the copy's roads do. */
  version(): number;
  /** The id this page sends commands as. */
  player(): string;
  /** Sends a plan command and resolves once the sim has applied it and the copy shows it, or with why it did not. */
  send(type: "CreatePlan" | "BuildPlan", payload: unknown): Promise<CommandResult>;
}

/** The interchange tool's input handling. Holds nothing but caches of what it worked out from the copy. */
export class InterchangeToolController {
  private readonly host: InterchangeToolHost;
  private hoverMemo: { key: string; hover: InterchangeHover } = { key: "", hover: { kind: "none" } };
  private draftMemo: { key: string; result: InterchangeResult | null } = { key: "", result: null };
  /** The last draft the generator could make for the open draft, for where the handles go while an adjustment is refused. */
  private lastGood: InterchangeDraft | null = null;
  /** The lengths `lastGood` was made with, so its handles measure from where it put them. */
  private lastGoodLengths: { leave: number | null; land: number | null } = { leave: null, land: null };
  /** The handle being dragged, or null. */
  private dragging: InterchangeHandle["which"] | null = null;

  constructor(host: InterchangeToolHost) {
    this.host = host;
  }

  active(): boolean {
    return this.host.get().tool === "interchange";
  }

  /** Why the tool cannot be used yet, or null: highways open it. Null before the first snapshot. */
  lock(): string | null {
    const city = this.host.city();
    const unlock = ROAD_TYPE_UNLOCKS["highway"];
    return city === null || unlock === undefined ? null : lockNote(city, unlock);
  }

  /** Turns the tool on, unless it is locked, or off when it is on. A road being drawn is dropped. */
  toggle(): void {
    if (this.active()) {
      this.leave();
      return;
    }
    if (this.lock() !== null) return;
    this.host.set({ tool: "interchange", interchangeNote: null, roadStart: null, roadControl: null, roadChain: 0, roadNote: null });
  }

  /** Leaves the tool. The page then calls `toolChanged`, which keeps a draft open as a plan. */
  leave(): void {
    this.host.set({ tool: null, interchangeNote: null });
  }

  /**
   * The tool on changed, by this tool's button or another's: leaving this
   * one keeps a draft open as a plan, as the PRD has it, when the sim would
   * take it, and drops it when not.
   */
  toolChanged(now: string | null, before: string | null): void {
    if (before === "interchange" && now !== "interchange") this.close();
  }

  /** The Plan switch, where the draft is shown, was turned off: as leaving the tool. */
  planToggled(on: boolean): void {
    if (!on) this.close();
  }

  /** Keeps the draft open as a plan where the sim takes it, and drops it where not, so no draft is left where it cannot be reached. */
  private close(): void {
    const s = this.host.get();
    if (s.interchangeDraft === null || s.interchangeBusy) return;
    if (!this.current()?.ok) {
      this.discard();
      return;
    }
    void this.keep().then((kept) => {
      if (typeof kept !== "number" && !this.host.get().interchangeBusy) {
        this.lastGood = null;
        this.host.set({ interchangeDraft: null });
      }
    });
  }

  /** Escape: drops the draft open, or leaves the tool when there is none. Returns whether it did anything. */
  escape(): boolean {
    if (!this.active()) return false;
    if (this.host.get().interchangeDraft !== null) {
      // A draft being stored or built is past dropping.
      if (!this.host.get().interchangeBusy) this.discard();
      return true;
    }
    this.host.set({ tool: null, interchangeNote: null });
    return true;
  }

  /** Drops the draft open without storing it. */
  discard(): void {
    if (this.host.get().interchangeBusy) return;
    this.lastGood = null;
    this.dragging = null;
    this.host.set({ interchangeDraft: null, interchangeNote: null });
  }

  /** What the tool shows with the pointer at ground point (x, z), with no draft open. */
  hover(x: number, z: number): InterchangeHover {
    const city = this.host.city();
    if (!this.active() || !city || this.host.get().interchangeDraft !== null) return { kind: "none" };
    const state = asState(city);
    // The generator reads the junction or the crossing nearest the point; the answer is the same for every point that finds the same one.
    const j = readJunction(state.roads, x, z);
    const c = readCrossing(state.roads, x, z);
    const h = readHighways(state.roads, x, z);
    const site = `${typeof j === "string" ? j : `j${j.node}`}|${typeof c === "string" ? c : `c${c.highway},${c.road}`}|${typeof h === "string" ? h : `h${h.highway},${h.road}`}`;
    const key = `${this.host.version()}|${site}`;
    if (key !== this.hoverMemo.key) {
      const result = typeof j === "string" && typeof c === "string" && nowhereForInterchange(c) && typeof h === "string" && nowhereForInterchange(h) ? null : draftInterchange(state, x, z);
      const hover: InterchangeHover = result === null ? { kind: "none" } : result.ok ? { kind: "draft", draft: result } : nowhereForInterchange(result.reason) ? { kind: "none" } : { kind: "refused", reason: result.reason };
      this.hoverMemo = { key, hover };
    }
    return this.hoverMemo.hover;
  }

  /** A left click at ground point (x, z): makes the hovered draft the one open. Does nothing with one open, or where nothing fits. */
  click(x: number, z: number): void {
    if (!this.active() || this.host.get().interchangeDraft !== null) return;
    const hover = this.hover(x, z);
    if (hover.kind === "refused") {
      this.host.set({ interchangeNote: hover.reason });
      return;
    }
    if (hover.kind !== "draft") return;
    const at = anchorOf(hover.draft);
    this.lastGood = hover.draft;
    this.lastGoodLengths = { leave: null, land: null };
    // The draft is shown and priced in the plan panel, which opens with the Plan switch.
    this.host.set({ interchangeDraft: { x: at.x, z: at.z, template: hover.draft.template, leave: null, land: null, drop: [] }, interchangeNote: null, planOn: true });
  }

  /**
   * Make interchange: the road tool's highway `road`, refused for ending on
   * another at its level, drafted as a trumpet or a directional T with this
   * tool, which it turns on with the draft open. Null when it did, or why
   * no interchange fits there.
   */
  makeFor(road: BuildRoadPayload): string | null {
    const city = this.host.city();
    if (!city) return "The city has not loaded yet";
    if (this.lock() !== null) return this.lock();
    // A draft being stored as the tool was left would land after this one and drop it.
    if (this.host.get().interchangeBusy) return "The last interchange draft is still being stored";
    const result = this.draftFor(road);
    if (!result) return "The city has not loaded yet";
    if (!result.ok) return result.reason;
    const at = anchorOf(result);
    this.lastGood = result;
    this.lastGoodLengths = { leave: null, land: null };
    this.host.set({
      tool: "interchange",
      interchangeDraft: { x: at.x, z: at.z, template: result.template, leave: null, land: null, drop: [], road },
      interchangeNote: null,
      roadStart: null,
      roadControl: null,
      roadChain: 0,
      roadNote: null,
      planOn: true,
    });
    return null;
  }

  /**
   * Why no interchange fits for the road tool's highway `road`, or null where
   * one does: the road tool offers Make interchange only where one fits (#968).
   */
  fitsFor(road: BuildRoadPayload): string | null {
    if (this.lock() !== null) return this.lock();
    const result = this.draftFor(road);
    return !result ? "The city has not loaded yet" : result.ok ? null : result.reason;
  }

  /** The last road drafted for Make interchange, the city it was drafted on and the answer: the preview asks each frame the pointer rests. */
  private madeFor: { key: string; result: InterchangeResult } | null = null;

  /** The generator's draft for highway `road`, kept while neither it nor the city changes. */
  private draftFor(road: BuildRoadPayload): InterchangeResult | null {
    const city = this.host.city();
    if (!city) return null;
    const key = `${this.host.version()}|${JSON.stringify(road)}`;
    if (this.madeFor?.key === key) return this.madeFor.result;
    const result = draftInterchange(asState(city), road.to.x, road.to.z, { road });
    this.madeFor = { key, result };
    return result;
  }

  /** The generator's answer for the draft open, on the copy as it is now, or null with none open. */
  current(): InterchangeResult | null {
    const d = this.host.get().interchangeDraft;
    const city = this.host.city();
    if (!d || !city) return null;
    const options = optionsOf(d);
    const key = `${this.host.version()}|${d.x},${d.z}|${JSON.stringify(options)}`;
    if (key !== this.draftMemo.key) {
      const result = draftInterchange(asState(city), d.x, d.z, options);
      if (result.ok) {
        this.lastGood = result;
        this.lastGoodLengths = { leave: d.leave, land: d.land };
      }
      this.draftMemo = { key, result };
    }
    return this.draftMemo.result;
  }

  /** The templates that fit where the draft open is, the one drafted among them. */
  fits(): readonly InterchangeTemplate[] {
    const d = this.host.get().interchangeDraft;
    const result = this.current();
    const shown = result?.ok ? result : this.lastGood;
    return shown ? shown.fits : d ? [d.template] : [];
  }

  /**
   * A T's ways across the through highway, for the draft open: the one
   * drafted, and for each way null where it clears or why it does not. Null
   * for a diamond or a cloverleaf, or with no draft open.
   */
  crossing(): { shown: TrumpetCross; crosses: Readonly<Record<TrumpetCross, string | null>> } | null {
    const result = this.current();
    const shown = result?.ok ? result : this.lastGood;
    if (!shown || shown.cross === undefined || shown.crosses === undefined) return null;
    return { shown: shown.cross, crosses: shown.crosses };
  }

  /** Passes a T's ramps across the through highway over or under it. */
  setCross(cross: TrumpetCross): void {
    const d = this.host.get().interchangeDraft;
    if (!d || d.cross === cross) return;
    this.patchDraft({ cross });
  }

  /** Puts a trumpet's loop on the left or the right of the ending highway. */
  setLoop(loop: "left" | "right"): void {
    const d = this.host.get().interchangeDraft;
    if (!d || this.loopShown() === loop) return;
    this.patchDraft({ loop });
  }

  /** The side the open draft's loop is on: the player's choice, or the generator's where they made none (#968). */
  loopShown(): "left" | "right" {
    const d = this.host.get().interchangeDraft;
    if (d?.loop !== undefined) return d.loop;
    const result = this.current();
    return (result?.ok ? result.loop : this.lastGood?.loop) ?? "left";
  }

  /** The handles of the draft open, where the player has put them. */
  handles(): InterchangeHandle[] {
    const d = this.host.get().interchangeDraft;
    const result = this.current();
    if (!d) return [];
    if (result?.ok) return handlesOf(result, d.leave, d.land);
    // Refused: the handles stay where the last draft that fitted put them, measured with its lengths, so a drag does not run away.
    return this.lastGood ? handlesOf(this.lastGood, this.lastGoodLengths.leave, this.lastGoodLengths.land) : [];
  }

  private patchDraft(patch: Partial<InterchangeDraftState>): void {
    const d = this.host.get().interchangeDraft;
    // While the draft is being stored, the items sent are the ones it becomes.
    if (!d || this.host.get().interchangeBusy) return;
    // What the generator chose where the player had not, kept from here on: left out, the next draft would search again and could pick otherwise mid-drag (#968).
    const chosen: Partial<InterchangeDraftState> = {};
    const shown = this.lastGood;
    if (patch.template === undefined && shown && shown.template === d.template) {
      if (d.loop === undefined && shown.loop !== undefined) chosen.loop = shown.loop;
      if (d.land === null && shown.land !== undefined) chosen.land = shown.land;
      if (d.leave === null && shown.leave !== undefined) chosen.leave = shown.leave;
    }
    this.host.set({ interchangeDraft: { ...d, ...chosen, ...patch }, interchangeNote: null });
  }

  /** Picks a template among those that fit, starting its lengths and ramps afresh. */
  setTemplate(template: InterchangeTemplate): void {
    const d = this.host.get().interchangeDraft;
    if (!d || d.template === template) return;
    this.patchDraft({ template, leave: null, land: null, drop: [] });
  }

  /** Sets how far the ramps leave and join the highway, or land on the road, metres. */
  setLength(which: "leave" | "land", metres: number): void {
    const d = this.host.get().interchangeDraft;
    if (!d || d[which] === metres) return;
    this.patchDraft(which === "leave" ? { leave: metres } : { land: metres });
  }

  /** Leaves ramp `name` out, or puts it back. */
  toggleRamp(name: string): void {
    const d = this.host.get().interchangeDraft;
    if (!d) return;
    this.patchDraft({ drop: d.drop.includes(name) ? d.drop.filter((r) => r !== name) : [...d.drop, name] });
  }

  /** The handle within `slack` metres of ground point (x, z), nearest first, or null. */
  handleAt(x: number, z: number, slack: number): InterchangeHandle | null {
    let best: InterchangeHandle | null = null;
    let bestD = slack * slack;
    for (const h of this.handles()) {
      const d = (h.x - x) ** 2 + (h.z - z) ** 2;
      if (d <= bestD) {
        bestD = d;
        best = h;
      }
    }
    return best;
  }

  /** Starts dragging handle `which`. */
  dragStart(which: InterchangeHandle["which"]): void {
    this.dragging = which;
  }

  /** Moves the handle being dragged to the point along its line nearest ground point (x, z). */
  dragMove(x: number, z: number): void {
    if (this.dragging === null) return;
    const h = this.handles().find((k) => k.which === this.dragging);
    if (h) this.setLength(h.which, lengthAt(h, x, z));
  }

  dragEnd(): void {
    this.dragging = null;
  }

  /** Whether a handle is being dragged. */
  draggingHandle(): boolean {
    return this.dragging !== null;
  }

  /** Stores the draft open as a plan, with its items, in one `CreatePlan`, and makes that plan the one the panel shows. Resolves with the plan's id, or why not. */
  async keep(): Promise<number | { reason: string }> {
    const d = this.host.get().interchangeDraft;
    const result = this.current();
    const city = this.host.city();
    if (!d || !result || !city) return { reason: "There is no draft open" };
    if (this.host.get().interchangeBusy) return { reason: "The draft is being stored already" };
    if (!result.ok) {
      this.host.set({ interchangeNote: result.reason });
      return { reason: result.reason };
    }
    const plans = (city.plans ?? null) as unknown as PlanView | null;
    const name = draftPlanName(plans, result.template);
    this.host.set({ interchangeBusy: true, interchangeNote: null });
    const sent = await this.host.send("CreatePlan", { name, items: result.items });
    if (!sent.ok) {
      this.host.set({ interchangeBusy: false, interchangeNote: sent.reason });
      return { reason: sent.reason };
    }
    const id = findPlan((this.host.city()?.plans ?? null) as unknown as PlanView | null, name, this.host.player());
    this.lastGood = null;
    this.host.set({ interchangeBusy: false, interchangeDraft: null, ...(id !== null ? { planChosen: id, planSelected: [] } : {}) });
    return id ?? { reason: "The new plan did not appear" };
  }

  /** Stores the draft open as a plan and builds all of it with the plan's own build. A refused build leaves the plan stored, with the reason. */
  async build(): Promise<CommandResult> {
    const kept = await this.keep();
    if (typeof kept !== "number") return { ok: false, reason: kept.reason };
    this.host.set({ interchangeBusy: true });
    const built = await this.host.send("BuildPlan", { plan: kept });
    // Built, the plan is gone and plan mode, which the draft turned on, goes off, so the next road is not drawn into a plan unseen.
    // Refused, the plan stays, shown, with the reason.
    this.host.set(built.ok ? { interchangeBusy: false, interchangeNote: null, planOn: false, planSelecting: false } : { interchangeBusy: false, interchangeNote: built.reason });
    return built;
  }
}
