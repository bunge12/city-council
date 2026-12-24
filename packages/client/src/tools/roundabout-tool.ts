// The roundabout tool (M5.6-16, PRD "Roundabout tool"). The player points
// at a ground junction of three to five roads and the ring that fits shows
// as an outline, with the corner lots it would take; a click makes it a
// draft, with a handle for the ring's radius and a choice of lanes, to
// build or keep as a plan.
//
// It works as the interchange tool does (interchange-tool.ts): the draft is
// held here, in the UI store, as the junction it was drafted at and what
// the player changed. The items are the generator's (`draftRoundabout`, run
// on the mirror's copy) for those choices, priced by a rehearsal of items
// that are not stored. "Keep as plan", and leaving the tool with a draft
// open, store it as one `CreatePlan`; "Build" then builds that plan with
// `BuildPlan`. Escape drops the draft. Nothing here writes sim state.

import {
  NO_JUNCTION,
  draftRoundabout,
  isStraight,
  planIds,
  planName,
  roundaboutSite,
  segmentQuad,
  type CommandResult,
  type PlanView,
  type RoundaboutDraft,
  type RoundaboutOptions,
  type RoundaboutResult,
  type SimState,
} from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { liveRoadSegment, type RoadNet } from "../render/road-geometry";
import { findPlan, type PlanModeState } from "./plan-mode";
import type { RoadToolState } from "./road-tool";

/** What the player chose for a draft. Null is the generator's own choice. */
export interface RoundaboutDraftState {
  /** The junction drafted at. */
  x: number;
  z: number;
  /** The ring's centre line radius, metres, or null for the smallest that fits. */
  radius: number | null;
  /** The ring's lanes, 1 to 3, or null for the widest road's. */
  lanes: number | null;
}

/** The roundabout tool's part of the UI store. */
export interface RoundaboutToolState {
  roundaboutDraft: RoundaboutDraftState | null;
  /** Why the last Build or Keep was refused, or null. */
  roundaboutNote: string | null;
  /** A Build or Keep sent and not yet answered. */
  roundaboutBusy: boolean;
}

export const INITIAL_ROUNDABOUT_TOOL: RoundaboutToolState = {
  roundaboutDraft: null,
  roundaboutNote: null,
  roundaboutBusy: false,
};

type City = ReadonlyDeep<SimState>;
type Store = RoadToolState & RoundaboutToolState & PlanModeState;

const asState = (city: City): SimState => city as unknown as SimState;

/** What the tool shows with the pointer at a point: nothing, why no ring fits there, or the ring that does. */
export type RoundaboutHover = { kind: "none" } | { kind: "refused"; reason: string } | { kind: "draft"; draft: RoundaboutDraft };

/** The radius handle: where it is, and the line out from the ring's centre it slides along. */
export interface RoundaboutHandle {
  x: number;
  z: number;
  /** The radius it shows now, metres. */
  value: number;
  /** The ring's centre and the handle's direction from it, a unit vector. */
  ox: number;
  oz: number;
  dx: number;
  dz: number;
  min: number;
  max: number;
}

/** The steps the radius moves in, metres, by the handle and the slider. */
export const RADIUS_STEP = 0.5;

/** The lane counts a ring can have. */
export const RING_LANES = [1, 2, 3] as const;

/** The generator's options for draft `d`. */
export function roundaboutOptionsOf(d: RoundaboutDraftState): RoundaboutOptions {
  const options: RoundaboutOptions = {};
  if (d.radius !== null) options.radius = d.radius;
  if (d.lanes !== null) options.lanes = d.lanes;
  return options;
}

/** The name a stored draft gets, "Roundabout 1", with the lowest number no live plan is named with. */
export function roundaboutPlanName(plans: PlanView | null): string {
  const taken = new Set(plans ? planIds(plans).map((id) => planName(plans, id)) : []);
  let n = 1;
  while (taken.has(`Roundabout ${n}`)) n++;
  return `Roundabout ${n}`;
}

/**
 * The direction from the ring's centre the radius handle sits in: the
 * middle of the widest gap between the roads that join it, each road read
 * as the line from the centre to its far end, so the handle is clear of them.
 */
export function handleDirection(draft: RoundaboutDraft, control: (segment: number) => { x: number; z: number } | null = () => null): { dx: number; dz: number } {
  const angles: number[] = [];
  for (const item of draft.items) {
    // One per road: the segment the ring cuts back, not the pieces of a road wholly inside the ring.
    if (item.kind !== "removeRoad" || item.section === undefined) continue;
    const [ax, az, bx, bz] = item.ends;
    // The way the road leaves the junction: toward the far end where it is straight, toward its control point where it curves.
    const atA = (ax - draft.x) ** 2 + (az - draft.z) ** 2 <= (bx - draft.x) ** 2 + (bz - draft.z) ** 2;
    const far = control(item.segment) ?? (atA ? { x: bx, z: bz } : { x: ax, z: az });
    angles.push(Math.atan2(far.z - draft.z, far.x - draft.x));
  }
  if (angles.length === 0) return { dx: 1, dz: 0 };
  angles.sort((a, b) => a - b);
  let best = 0;
  let bestGap = -1;
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i] ?? 0;
    const b = i + 1 < angles.length ? (angles[i + 1] ?? 0) : (angles[0] ?? 0) + 2 * Math.PI;
    if (b - a > bestGap) {
      bestGap = b - a;
      best = a + (b - a) / 2;
    }
  }
  return { dx: Math.cos(best), dz: Math.sin(best) };
}

/** The radius the handle takes with the pointer at ground point (x, z): its distance out along the handle's line, in steps, within range. */
export function radiusAt(h: RoundaboutHandle, x: number, z: number): number {
  // Steps counted from the smallest radius, as the panel's slider counts them, to the nearest tenth so no float noise is left.
  const t = (x - h.ox) * h.dx + (z - h.oz) * h.dz;
  const stepped = Math.round((h.min + Math.round((t - h.min) / RADIUS_STEP) * RADIUS_STEP) * 10) / 10;
  return Math.max(h.min, Math.min(h.max, stepped));
}

/** The control point of live segment `seg`, or null where it is straight or gone. */
function controlOf(city: City | null, seg: number): { x: number; z: number } | null {
  if (!city) return null;
  const net = asState(city).roads;
  if (!liveRoadSegment(net as unknown as RoadNet, seg)) return null;
  const q = segmentQuad(net, seg);
  return isStraight(q) ? null : { x: q.cx, z: q.cz };
}

/** What the controller needs from the page. */
export interface RoundaboutToolHost {
  get(): Store;
  set(patch: Partial<Store>): void;
  city(): City | null;
  /** A number that changes whenever the copy's roads do. */
  version(): number;
  player(): string;
  send(type: "CreatePlan" | "BuildPlan", payload: unknown): Promise<CommandResult>;
}

/** The roundabout tool's input handling. Holds nothing but caches of what it worked out from the copy. */
export class RoundaboutToolController {
  private readonly host: RoundaboutToolHost;
  private hoverMemo: { key: string; hover: RoundaboutHover } = { key: "", hover: { kind: "none" } };
  private draftMemo: { key: string; result: RoundaboutResult | null } = { key: "", result: null };
  /** The last ring the generator could make for the open draft, for where the handle goes while a radius is refused. */
  private lastGood: RoundaboutDraft | null = null;
  /** The handle's direction while it is dragged, so it does not swing as the ring's pieces change under it. */
  private dragging: { dx: number; dz: number } | null = null;

  constructor(host: RoundaboutToolHost) {
    this.host = host;
  }

  active(): boolean {
    return this.host.get().tool === "roundabout";
  }

  /** Turns the tool on, or off when it is on. A road being drawn is dropped. */
  toggle(): void {
    if (this.active()) {
      this.host.set({ tool: null, roundaboutNote: null });
      return;
    }
    this.host.set({ tool: "roundabout", roundaboutNote: null, roadStart: null, roadControl: null, roadChain: 0, roadNote: null });
  }

  /** Leaving the tool keeps a draft open as a plan where the sim takes it, and drops it where not. */
  toolChanged(now: string | null, before: string | null): void {
    if (before === "roundabout" && now !== "roundabout") this.close();
  }

  /** The Plan switch, where the draft is shown, was turned off: as leaving the tool. */
  planToggled(on: boolean): void {
    if (!on) this.close();
  }

  private close(): void {
    const s = this.host.get();
    if (s.roundaboutDraft === null || s.roundaboutBusy) return;
    if (!this.current()?.ok) {
      this.discard();
      return;
    }
    void this.keep().then((kept) => {
      if (typeof kept !== "number" && !this.host.get().roundaboutBusy) {
        this.lastGood = null;
        this.host.set({ roundaboutDraft: null });
      }
    });
  }

  /** Escape: drops the draft open, or leaves the tool when there is none. Returns whether it did anything. */
  escape(): boolean {
    if (!this.active()) return false;
    if (this.host.get().roundaboutDraft !== null) {
      if (!this.host.get().roundaboutBusy) this.discard();
      return true;
    }
    this.host.set({ tool: null, roundaboutNote: null });
    return true;
  }

  /** Drops the draft open without storing it. */
  discard(): void {
    if (this.host.get().roundaboutBusy) return;
    this.lastGood = null;
    this.dragging = null;
    this.host.set({ roundaboutDraft: null, roundaboutNote: null });
  }

  /** What the tool shows with the pointer at ground point (x, z), with no draft open. */
  hover(x: number, z: number): RoundaboutHover {
    const city = this.host.city();
    if (!this.active() || !city || this.host.get().roundaboutDraft !== null) return { kind: "none" };
    const state = asState(city);
    // The generator reads the node nearest the point: the answer is the same for every point that finds the same one.
    const node = roundaboutSite(state, x, z);
    const key = `${this.host.version()}|${node}`;
    if (key !== this.hoverMemo.key) {
      // A road's end or a joint of two roads is not a junction: the tool shows nothing there, as away from roads.
      const result = node < 0 ? null : draftRoundabout(state, x, z);
      const hover: RoundaboutHover = result === null || (!result.ok && result.reason === NO_JUNCTION) ? { kind: "none" } : result.ok ? { kind: "draft", draft: result } : { kind: "refused", reason: result.reason };
      this.hoverMemo = { key, hover };
    }
    return this.hoverMemo.hover;
  }

  /** A left click at ground point (x, z): makes the ring hovered the draft open. Does nothing with one open, or where nothing fits. */
  click(x: number, z: number): void {
    if (!this.active() || this.host.get().roundaboutDraft !== null) return;
    const hover = this.hover(x, z);
    if (hover.kind === "refused") {
      this.host.set({ roundaboutNote: hover.reason });
      return;
    }
    if (hover.kind !== "draft") return;
    this.lastGood = hover.draft;
    this.host.set({ roundaboutDraft: { x: hover.draft.x, z: hover.draft.z, radius: null, lanes: null }, roundaboutNote: null, planOn: true });
  }

  /** The generator's answer for the draft open, on the copy as it is now, or null with none open. */
  current(): RoundaboutResult | null {
    const d = this.host.get().roundaboutDraft;
    const city = this.host.city();
    if (!d || !city) return null;
    const options = roundaboutOptionsOf(d);
    const key = `${this.host.version()}|${d.x},${d.z}|${options.radius ?? ""},${options.lanes ?? ""}`;
    if (key !== this.draftMemo.key) {
      const result = draftRoundabout(asState(city), d.x, d.z, options);
      if (result.ok) this.lastGood = result;
      this.draftMemo = { key, result };
    }
    return this.draftMemo.result;
  }

  /** The ring the draft open would build, or null with none open or the generator refusing it. */
  shown(): RoundaboutDraft | null {
    const result = this.current();
    return result?.ok ? result : null;
  }

  /** The ring the handle, the slider and the lanes read from: the draft's, or the last that fitted while an adjustment is refused, so the player can always take the adjustment back. */
  measured(): RoundaboutDraft | null {
    return this.shown() ?? (this.host.get().roundaboutDraft ? this.lastGood : null);
  }

  /** The radius handle of the draft open, or null. */
  handle(): RoundaboutHandle | null {
    const d = this.host.get().roundaboutDraft;
    const ring = this.measured();
    if (!d || !ring) return null;
    const value = d.radius ?? ring.radius;
    const { dx, dz } = this.dragging ?? handleDirection(ring, (seg) => controlOf(this.host.city(), seg));
    return { x: ring.x + dx * value, z: ring.z + dz * value, value, ox: ring.x, oz: ring.z, dx, dz, min: ring.smallest, max: ring.largest };
  }

  private patchDraft(patch: Partial<RoundaboutDraftState>): void {
    const d = this.host.get().roundaboutDraft;
    if (!d || this.host.get().roundaboutBusy) return;
    this.host.set({ roundaboutDraft: { ...d, ...patch }, roundaboutNote: null });
  }

  /** Sets the ring's radius, metres. */
  setRadius(metres: number): void {
    const d = this.host.get().roundaboutDraft;
    if (!d || d.radius === metres) return;
    this.patchDraft({ radius: metres });
  }

  /** Sets the ring's lanes. */
  setLanes(lanes: number): void {
    const d = this.host.get().roundaboutDraft;
    if (!d || d.lanes === lanes) return;
    this.patchDraft({ lanes });
  }

  /** Whether the handle is within `slack` metres of ground point (x, z). */
  handleAt(x: number, z: number, slack: number): boolean {
    const h = this.handle();
    return h !== null && (h.x - x) ** 2 + (h.z - z) ** 2 <= slack * slack;
  }

  dragStart(): void {
    const h = this.handle();
    if (h) this.dragging = { dx: h.dx, dz: h.dz };
  }

  /** Moves the handle being dragged to the point along its line nearest ground point (x, z). */
  dragMove(x: number, z: number): void {
    const h = this.dragging ? this.handle() : null;
    if (h) this.setRadius(radiusAt(h, x, z));
  }

  dragEnd(): void {
    this.dragging = null;
  }

  draggingHandle(): boolean {
    return this.dragging !== null;
  }

  /** Stores the draft open as a plan, with its items, in one `CreatePlan`, and makes it the plan the panel shows. Resolves with the plan's id, or why not. */
  async keep(): Promise<number | { reason: string }> {
    const d = this.host.get().roundaboutDraft;
    const result = this.current();
    const city = this.host.city();
    if (!d || !result || !city) return { reason: "There is no draft open" };
    if (this.host.get().roundaboutBusy) return { reason: "The draft is being stored already" };
    if (!result.ok) {
      this.host.set({ roundaboutNote: result.reason });
      return { reason: result.reason };
    }
    const name = roundaboutPlanName((city.plans ?? null) as unknown as PlanView | null);
    this.host.set({ roundaboutBusy: true, roundaboutNote: null });
    const sent = await this.host.send("CreatePlan", { name, items: result.items });
    if (!sent.ok) {
      this.host.set({ roundaboutBusy: false, roundaboutNote: sent.reason });
      return { reason: sent.reason };
    }
    const id = findPlan((this.host.city()?.plans ?? null) as unknown as PlanView | null, name, this.host.player());
    this.lastGood = null;
    this.host.set({ roundaboutBusy: false, roundaboutDraft: null, ...(id !== null ? { planChosen: id, planSelected: [] } : {}) });
    return id ?? { reason: "The new plan did not appear" };
  }

  /** Stores the draft open as a plan and builds all of it. A refused build leaves the plan stored, with the reason. */
  async build(): Promise<CommandResult> {
    const kept = await this.keep();
    if (typeof kept !== "number") return { ok: false, reason: kept.reason };
    this.host.set({ roundaboutBusy: true });
    const built = await this.host.send("BuildPlan", { plan: kept });
    // Built, the plan is gone and plan mode, which the draft turned on, goes off, so the next road is not drawn into a plan unseen.
    // Refused, the plan stays, shown, with the reason.
    this.host.set(built.ok ? { roundaboutBusy: false, roundaboutNote: null, planOn: false, planSelecting: false } : { roundaboutBusy: false, roundaboutNote: built.reason });
    return built;
  }
}
