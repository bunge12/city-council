// Plan mode in the road tools (M5-04, PRD "Plan mode").
//
// The Plan switch sits beside the tools in the build dock. With it on, the
// road, grid, upgrade and bulldoze tools draw, check and pick exactly as
// they do with it off, and a click sends what it would have built,
// upgraded or removed to a plan, as `AddPlanItems`, instead of the command
// it would have sent. The switch changes where a click's payload goes, not
// how a tool draws. The zone and landmark tools ignore it: zoning is not
// part of a plan.
//
// The items go to the plan chosen (the plans list, #469, chooses one). With
// none chosen, or the one chosen gone, the first click makes a plan with
// `CreatePlan`, named "Plan" and the lowest number free, waits for the sim to
// apply it, and draws into it from then on. Clicks made while it is being
// made wait for it too, so they all land in the one plan.
//
// Whether each plan is shown is the viewer's own choice (PRD "Plans are
// shared"), kept here and never in sim state. A hidden plan's items are not
// drawn.
//
// Nothing here writes sim state.

import {
  isPlan,
  planIds,
  planName,
  planPlayer,
  segmentEnds,
  type BuildPoint,
  type BuildRoadPayload,
  type CommandResult,
  type GridStreet,
  type PlanItemInput,
  type PlanRemoveBuildingInput,
  type PlanRoadInput,
  type PlanView,
  type Section,
  type SegmentEnds,
} from "@city-council/sim";
import type { RoadNet } from "../render/road-geometry";

/** Plan mode's part of the UI store. */
export interface PlanModeState {
  /** The Plan switch: the road tools draft into a plan instead of building. */
  planOn: boolean;
  /** The plan clicks go to, or null to make one on the next click. */
  planChosen: number | null;
  /** The plans this viewer has hidden, by id. Never sent to the sim. */
  planHidden: readonly number[];
  /** Why the last plan command was refused, or null. */
  planNote: string | null;
  /** The items of the chosen plan picked on the map for a build of part of it (M5-05), ascending. Never sent to the sim but in `BuildPlan`. */
  planSelected: readonly number[];
  /** Clicks and drags on the map pick planned items instead of moving the camera (M5-05). Off while a tool is on. */
  planSelecting: boolean;
  /** A second plan whose costs the panel shows beside the chosen one's, or null (M5-05). */
  planCompare: number | null;
}

export const INITIAL_PLAN_MODE: PlanModeState = {
  planOn: false,
  planChosen: null,
  planHidden: [],
  planNote: null,
  planSelected: [],
  planSelecting: false,
  planCompare: null,
};

/** What a tool needs to draft into a plan. Left out of a tool's host, the tool always builds. */
export interface PlanSink {
  /** Whether the Plan switch is on now. */
  planning(): boolean;
  /** Adds `items` to the plan being drawn, making it first if there is none, and resolves with the sim's answer. */
  draft(items: PlanItemInput[]): Promise<CommandResult>;
}

// ---- What a click would have sent, as plan items ----

/** The plan item for the road a `BuildRoad` with `payload` would build. */
export function roadItem(payload: BuildRoadPayload): PlanRoadInput {
  const item: PlanRoadInput = { kind: "road", from: payload.from, to: payload.to, type: payload.type };
  if (payload.control) item.control = payload.control;
  // A plan item names both ends' levels; a road command names its end's only when it is a ramp (issue #471).
  const level = payload.level ?? "ground";
  const toLevel = payload.toLevel ?? level;
  if (level !== "ground" || toLevel !== "ground") item.levels = [level, toLevel];
  return item;
}

/** The plan items for a grid's streets: each link between two of a street's points, marked as from a grid, as `BuildRoadGrid` builds them. */
export function gridItems(streets: readonly GridStreet[], type: string): PlanRoadInput[] {
  const items: PlanRoadInput[] = [];
  for (const street of streets) {
    for (let k = 1; k < street.points.length; k++) {
      const from = street.points[k - 1] as BuildPoint;
      const to = street.points[k] as BuildPoint;
      items.push({ kind: "road", from, to, type, grid: true });
    }
  }
  return items;
}

/** A `BulldozeRoad` or `UpgradeRoad` payload, as the tools send them. */
export interface RoadEditPayload {
  segments: number[];
  ends: SegmentEnds[];
  types: string[];
  type?: string;
  sections?: Section[];
}

/**
 * The plan items for a road edit: one removal for each segment of a
 * `BulldozeRoad`, one upgrade for each of an `UpgradeRoad`, each with how
 * the player saw the segment and the stretch of it picked.
 */
export function roadEditItems(kind: "BulldozeRoad" | "UpgradeRoad", payload: RoadEditPayload): PlanItemInput[] {
  return payload.segments.map((segment, i): PlanItemInput => {
    const ends = payload.ends[i] ?? [0, 0, 0, 0];
    const seen = payload.types[i] ?? "";
    const section = payload.sections?.[i];
    const stretch = section ? { section } : {};
    if (kind === "BulldozeRoad") return { kind: "removeRoad", segment, ends, seen, ...stretch };
    return { kind: "upgrade", segment, ends, seen, type: payload.type ?? "", ...stretch };
  });
}

/** A building as `BulldozeBuilding` names one. */
export interface NamedBuilding {
  id: number;
  segment: number;
  side: number;
  place: number;
  builtAt: number;
}

/** The plan items for buildings a `BulldozeBuilding` would remove, each with where its lot's segment's ends are in `net` now. */
export function buildingItems(net: RoadNet, buildings: readonly NamedBuilding[]): PlanRemoveBuildingInput[] {
  return buildings.map((b) => ({
    kind: "removeBuilding",
    id: b.id,
    segment: b.segment,
    side: b.side,
    place: b.place,
    builtAt: b.builtAt,
    ends: segmentEnds(net, b.segment),
  }));
}

// ---- Making and choosing the plan ----

/** The name a new plan gets: "Plan" and the lowest number no live plan is named with. */
export function nextPlanName(plans: PlanView | null): string {
  const taken = new Set(plans ? planIds(plans).map((id) => planName(plans, id)) : []);
  let n = 1;
  while (taken.has(`Plan ${n}`)) n++;
  return `Plan ${n}`;
}

/** The newest live plan named `name` that `player` made, or null. */
export function findPlan(plans: PlanView | null, name: string, player: string): number | null {
  if (!plans) return null;
  const ids = planIds(plans);
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i] ?? -1;
    if (planName(plans, id) === name && planPlayer(plans, id) === player) return id;
  }
  return null;
}

/** What the drafter needs from the page. */
export interface PlanDraftHost {
  get(): PlanModeState;
  set(patch: Partial<PlanModeState>): void;
  /** The mirror's plans, or null before the first snapshot. */
  plans(): PlanView | null;
  /** The id this page sends commands as. */
  player(): string;
  /** Sends a plan command and resolves once the sim has applied it and the copy shows it, or with why it did not. */
  send(type: "CreatePlan" | "AddPlanItems", payload: unknown): Promise<CommandResult>;
}

/** Why a click could not find a plan to draw into. */
export const PLAN_NOT_FOUND = "The new plan did not appear";

/** The Plan switch and the plan a click draws into. Holds no state of its own beyond the plan being made. */
export class PlanDrafter implements PlanSink {
  private readonly host: PlanDraftHost;
  /** The plan being made for the clicks waiting on it, or null. */
  private making: Promise<number | { reason: string }> | null = null;

  constructor(host: PlanDraftHost) {
    this.host = host;
  }

  planning(): boolean {
    return this.host.get().planOn;
  }

  /** Turns the Plan switch on or off. A road being drawn carries on; only where its click goes changes. */
  toggle(): void {
    const on = !this.host.get().planOn;
    this.host.set(on ? { planOn: true, planNote: null } : { planOn: false, planNote: null, planSelecting: false });
  }

  /** Makes plan `id` the one clicks draw into and the panel prices, letting go of what was picked in another. */
  choose(id: number): void {
    const s = this.host.get();
    if (s.planChosen === id) return;
    this.host.set({ planChosen: id, planSelected: [], planCompare: s.planCompare === id ? null : s.planCompare, planNote: null });
  }

  /** Chooses no plan, so the next click makes a new one. */
  startNew(): void {
    this.host.set({ planChosen: null, planSelected: [], planNote: null });
  }

  /** Shows plan `id`'s costs beside the chosen plan's, or stops, with null. */
  setCompare(id: number | null): void {
    this.host.set({ planCompare: id !== null && id === this.host.get().planChosen ? null : id });
  }

  /** Turns picking items on the map on or off. */
  setSelecting(on: boolean): void {
    if (this.host.get().planSelecting !== on) this.host.set({ planSelecting: on });
  }

  /** Escape: ends picking items on the map. Returns whether it did anything. */
  escape(): boolean {
    if (!this.host.get().planSelecting) return false;
    this.host.set({ planSelecting: false });
    return true;
  }

  /** Picks item `item` of the chosen plan, or lets it go if it is picked: a click on the map. */
  toggleSelected(item: number): void {
    const picked = this.host.get().planSelected;
    this.host.set({ planSelected: picked.includes(item) ? picked.filter((i) => i !== item) : [...picked, item].sort((a, b) => a - b) });
  }

  /** Picks item `item` of the chosen plan, leaving it picked if it is: a drag over it. */
  addSelected(item: number): void {
    const picked = this.host.get().planSelected;
    if (!picked.includes(item)) this.host.set({ planSelected: [...picked, item].sort((a, b) => a - b) });
  }

  clearSelection(): void {
    if (this.host.get().planSelected.length > 0) this.host.set({ planSelected: [] });
  }

  /**
   * Lets go of a plan being made. A snapshot settles no command still
   * waiting for the host, so a `CreatePlan` lost that way would otherwise
   * hold every later click. Clicks already waiting on it stay waiting.
   */
  reset(): void {
    this.making = null;
  }

  /** The plan clicks go to now, or null when the next click makes one. */
  target(): number | null {
    const chosen = this.host.get().planChosen;
    const plans = this.host.plans();
    return chosen !== null && plans && isPlan(plans, chosen) ? chosen : null;
  }

  /** Shows plan `id` or hides it, for this viewer only. */
  setShown(id: number, shown: boolean): void {
    const hidden = this.host.get().planHidden;
    const has = hidden.includes(id);
    if (shown === !has) return;
    this.host.set({ planHidden: shown ? hidden.filter((h) => h !== id) : [...hidden, id] });
  }

  async draft(items: PlanItemInput[]): Promise<CommandResult> {
    const plan = await this.planToDrawInto();
    if (typeof plan !== "number") {
      this.host.set({ planNote: plan.reason });
      return { ok: false, reason: plan.reason };
    }
    const result = await this.host.send("AddPlanItems", { plan, items });
    this.host.set({ planNote: result.ok ? null : result.reason });
    return result;
  }

  /** The plan chosen, or one made for these clicks. */
  private planToDrawInto(): Promise<number | { reason: string }> {
    const chosen = this.target();
    if (chosen !== null) return Promise.resolve(chosen);
    if (this.making) return this.making;
    const name = nextPlanName(this.host.plans());
    const making = this.host.send("CreatePlan", { name }).then((result): number | { reason: string } => {
      if (this.making === making) this.making = null;
      if (!result.ok) return { reason: result.reason };
      const id = findPlan(this.host.plans(), name, this.host.player());
      if (id === null) return { reason: PLAN_NOT_FOUND };
      this.host.set({ planChosen: id, planSelected: [] });
      return id;
    });
    this.making = making;
    return making;
  }
}
