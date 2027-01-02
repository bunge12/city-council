// The bulldozer (issue 116, PRD "Removing things"): one tool for everything
// the player can remove. With it on, the thing under the pointer is marked
// in the bulldoze orange, a price tag says what a click removes and what it
// costs, and the click removes it.
//
// Each kind of thing it removes is a target kind in `BULLDOZE_TARGETS`:
// buildings and roads (M2), bus stops (M6-05), and bus stations (M6-24), which
// are picked as buildings are. Where two are under the
// pointer at once, the one earlier in `PICK_ORDER` wins: a raised road's
// deck, then a bus stop, then a building, then any other road (M5-09). A kind supplies how the
// player saw a target when they picked it, so the command can name what
// they saw (`see`), and the plan for a list of targets: what the price tag
// shows and the command a click sends (`plan`). The plan runs the sim's own
// planner on the mirror's read-only copy, so the tag and the charge agree.
// How a kind is found under the pointer is the page's work (main.ts), since
// it needs the camera; the tool asks for it through `pick` on its host. The
// marks follow from the plan: the road segments and the buildings it
// removes. Later milestones add kinds here; nobody builds a second
// bulldozer.
//
// A left drag collects every target of the kind it touched first and sends
// one command on release, so one log entry. A drag over more buildings than
// one `BulldozeBuilding` may name (`bulldozeMaxBuildings`) sends a command
// for each that many, in the order the drag took them, and the sim applies
// them one a step (issue #353); each is refused on its own if a building in
// it changed. A drag that starts on a
// building passes over roads, and one that starts on a road removes the
// buildings on it, as a road bulldoze does. One that starts on
// a bus stop collects bus stops, and sends a `RemoveStop` for each, and one on a
// bus station collects stations, a `BulldozeBusStation` each. The
// bulldozer has no menu: it takes roads, buildings and stops alike (#669).
//
// A road is taken a short stretch at a time around the pointer, or whole
// with Shift held (issue 86, edit-section.ts): the road target carries the
// stretch, and a drag that passes over more of a road it has already taken
// grows that road's stretch.
//
// Removing a road can be undone, and brings back the bus stops that went with
// it, unless a building went with it too, a bus station among them: buildings
// never come back. Removing a building or a stop cannot, and asks for no confirmation: the
// tag is the warning. A plan cannot hold a bus stop (M6 spec), so with the
// Plan switch on one is refused. Tool state lives in the UI
// store; nothing here writes sim state.

import {
  BUILDINGS_BALANCE,
  NO_COMPENSATION,
  NONE,
  buildingInfo,
  isBuilding,
  isStation,
  isStationStop,
  isStop,
  planBulldozeBuildings,
  planBulldozeBusStation,
  planRemoveStop,
  spendingRefusal,
  previewBulldozeRoad,
  seeBuilding,
  stationStopOf,
  type BuildingInfo,
  type BuildingSeen,
  type CommandResult,
  type Compensation,
  type FilledIn,
  type PeopleIn,
  type PlanItemInput,
  type Section,
  type SimState,
  type Terrain,
} from "@city-council/sim";
import { sectionKey } from "./edit-section";
import type { ReadonlyDeep } from "../protocol/mirror";
import { liveRoadSegment } from "../render/road-geometry";
import { previewEdit, seeMore, seeSegment, type EditPreview, type SeenSegment } from "./edit-tool";
import { buildingItems, roadEditItems, type NamedBuilding, type PlanSink, type RoadEditPayload } from "./plan-mode";
import type { RoadToolState } from "./road-tool";
import { linesAt } from "./stop-tool";

/** The kinds of thing the bulldozer removes. Later milestones add theirs. */
export type BulldozeKind = "building" | "road" | "stop" | "station";

/** Why a bus stop is refused with the Plan switch on. */
export const STOP_IN_PLAN = "A plan can't hold bus stops. Turn the Plan switch off to remove one";

/** The world a plan reads: the mirror's copy of state, the map, and the people living in each building. Read only. */
export interface BulldozeWorld {
  state: ReadonlyDeep<SimState>;
  terrain: Terrain;
  /** The people living in a building, from the mirror (`buildingPeople`): the copy holds no pop rows (M3-05). */
  people: PeopleIn;
  /** The jobs filled in a building, from the mirror (`jobsFilled`), which the eminent domain price counts (M4-09). */
  filled: FilledIn;
}

/**
 * The sim's planners take the mutable state because the sim calls them on
 * live state; on the copy they only read it, apart from the derived cell
 * index, which is not state a player set.
 */
function asState(world: BulldozeWorld): SimState {
  return world.state as unknown as SimState;
}

/** What removing some targets would do, or why the sim would refuse it. */
export interface BulldozePreview {
  kind: BulldozeKind;
  /** The targets, in the order they were picked: segment ids, building ids or bus stop ids. */
  ids: readonly number[];
  ok: boolean;
  /** Why the sim would refuse it, or null. */
  reason: string | null;
  /** A target in it can never be removed, such as an outside connection's road. */
  fixed: boolean;
  /**
   * Whole dollars a click is charged, from the target's plan: for roads
   * their demolition less the refund plus the compensation for the
   * buildings on them, for buildings their compensation (M4-09). Zero when
   * refused.
   */
  cost: number;
  /** The compensation for the buildings that go, and its parts, as the plan priced it. The tag shows the parts (M4-16). */
  compensation: Compensation;
  /** For roads, their demolition and the refund it pays back, from the road's plan (M4-03). Zero for buildings. */
  demolition: number;
  refund: number;
  /** Why the treasury cannot pay `cost`, as the sim would refuse it, or null. A click of one command is still sent, so the sim's "rejected" cue plays; a split drag sends nothing. */
  refusal: string | null;
  /**
   * A drag over more than `bulldozeMaxBuildings` buildings, sent as several
   * commands: pops the first moves can land in a building of the next, so
   * the charge can come out different from `cost`.
   */
  split: boolean;
  /** Metres of road removed; 0 for buildings. */
  length: number;
  /** The road segments it removes, for the marks. Empty for buildings. */
  segments: readonly number[];
  /** Every building that goes: the targets themselves, or those standing on the roads' cells. Ascending ids. */
  buildings: readonly number[];
  /** Every bus stop at a kerb that goes (M6-05): the targets themselves, or those standing on the roads. */
  stops: readonly number[];
  /** How many bus stations go (M6-24), which `buildings` holds too. */
  stations: number;
  /** The names of the bus lines that call at the stops or the stations picked, for the tag. Empty for the other kinds. */
  stopLines: readonly string[];
  /** The people living in those buildings, who would be displaced (M3-12). Not the room they hold. */
  residents: number;
  /** One building picked alone, for the readout in the tag. Null otherwise. */
  building: BuildingInfo | null;
  /** Whether Undo can take it back. */
  undoable: boolean;
  /** The commands a click sends, in order: one, except for a drag over more than `bulldozeMaxBuildings` buildings, which sends one for each that many, and a drag over bus stops, which sends one each. */
  commands: readonly BulldozeCommand[];
  /** For roads, the edit preview the strips are drawn from. */
  road: EditPreview | null;
}

/** One command the bulldozer sends. */
export interface BulldozeCommand {
  type: "BulldozeRoad" | "BulldozeBuilding" | "RemoveStop" | "BulldozeBusStation";
  payload: unknown;
}

/** What a target kind supplies to the bulldozer. */
export interface BulldozeTargetKind {
  id: BulldozeKind;
  /** How `target` is now, as a command names it, or null when it is not there. */
  see(world: BulldozeWorld, target: BulldozeTarget): unknown;
  /**
   * Optional: how a target already in a drag, seen as `seen`, looks once the
   * drag passes over it again as `target`. Left out, a second pass changes nothing.
   */
  seeMore?(seen: unknown, target: BulldozeTarget): unknown;
  /** A short text key for how a target was seen, for telling when a preview needs working out again. */
  seenKey?(seen: unknown): string;
  /** Whether a drag may take target `id` alone: something a click on it would not refuse. */
  takes(world: BulldozeWorld, id: number): boolean;
  /** What removing `ids` would do, each as `seen` says the player saw it. */
  plan(world: BulldozeWorld, ids: readonly number[], seen: readonly unknown[]): BulldozePreview;
}

const NOTHING = { ids: [] as number[], residents: 0, compensation: NO_COMPENSATION };

function roadPlan(world: BulldozeWorld, ids: readonly number[], seen: readonly unknown[]): BulldozePreview {
  const net = world.state.roads;
  const state = asState(world);
  const edit = previewEdit(net, world.terrain, "bulldoze", ids, "street", seen as readonly SeenSegment[]);
  // The buildings on the roads' cells go with them (M2-11), counted by the sim's own planner.
  const planned = edit.ok ? previewBulldozeRoad(state, edit.command.payload, world.people, world.filled) : null;
  const clears = planned?.ok ? planned.clears : NOTHING;
  return {
    kind: "road",
    ids: [...ids],
    ok: edit.ok,
    reason: edit.reason,
    fixed: edit.fixed,
    cost: planned?.ok ? planned.price : edit.cost,
    compensation: clears.compensation,
    demolition: edit.demolition,
    refund: edit.refund,
    refusal: planned?.ok ? planned.refusal : null,
    split: false,
    length: edit.length,
    segments: [...ids],
    buildings: clears.ids,
    // A station's stop goes with its building, and is counted there.
    stops: planned?.ok ? planned.stops.filter((id) => !isStationStop(state.stops, id)) : [],
    stations: clears.ids.filter((id) => isStation(state.buildings, id)).length,
    stopLines: [],
    residents: clears.residents,
    building: null,
    undoable: clears.ids.length === 0,
    commands: [{ type: "BulldozeRoad", payload: edit.command.payload }],
    road: edit,
  };
}

function buildingPlan(world: BulldozeWorld, ids: readonly number[], seen: readonly unknown[]): BulldozePreview {
  const buildings = (seen as readonly BuildingSeen[]).map((b) => ({ id: b.id, segment: b.segment, side: b.side, place: b.place, builtAt: b.builtAt }));
  const state = asState(world);
  // One command for each `bulldozeMaxBuildings` of them, each planned as the sim will check it.
  const most = BUILDINGS_BALANCE.bulldozeMaxBuildings;
  const commands: BulldozeCommand[] = [];
  const cleared: number[] = [];
  let residents = 0;
  let cost = 0;
  const compensation: Compensation = { ...NO_COMPENSATION };
  let reason: string | null = null;
  for (let from = 0; from < buildings.length; from += most) {
    const payload = { buildings: buildings.slice(from, from + most) };
    commands.push({ type: "BulldozeBuilding", payload });
    const result = planBulldozeBuildings(state, payload, world.people, world.filled);
    if (!result.ok) {
      reason ??= result.reason;
      continue;
    }
    for (const id of result.ids) cleared.push(id);
    residents += result.residents;
    cost += result.compensation.total;
    for (const key of Object.keys(compensation) as (keyof Compensation)[]) compensation[key] += result.compensation[key];
  }
  const ok = reason === null;
  return {
    kind: "building",
    ids: [...ids],
    ok,
    reason,
    fixed: false,
    // Each command's plan, added up. Each part is charged what its own plan says when it applies.
    cost: ok ? cost : 0,
    compensation: ok ? compensation : { ...NO_COMPENSATION },
    demolition: 0,
    refund: 0,
    // The total against the treasury: the parts of a split drag are charged one a step, so together they must fit.
    refusal: ok ? spendingRefusal(state, cost) : null,
    split: commands.length > 1,
    length: 0,
    segments: [],
    buildings: ok ? cleared.sort((p, q) => p - q) : [],
    stops: [],
    stations: 0,
    stopLines: [],
    residents: ok ? residents : 0,
    building: ids.length === 1 && ok ? buildingInfo(state, ids[0] ?? NONE) : null,
    undoable: false,
    commands,
    road: null,
  };
}

/** Bus stops, one `RemoveStop` each: free, with nothing given back, and never undone (M6-03). */
function stopPlan(world: BulldozeWorld, ids: readonly number[]): BulldozePreview {
  const state = asState(world);
  let reason: string | null = null;
  const commands: BulldozeCommand[] = [];
  for (const stop of ids) {
    const payload = { stop };
    commands.push({ type: "RemoveStop", payload });
    const result = planRemoveStop(state, payload);
    if (!result.ok) reason ??= result.reason;
  }
  return {
    kind: "stop",
    ids: [...ids],
    ok: reason === null,
    reason,
    fixed: false,
    cost: 0,
    compensation: { ...NO_COMPENSATION },
    demolition: 0,
    refund: 0,
    refusal: null,
    // Each is free and stands alone, so nothing in one command moves another's price.
    split: false,
    length: 0,
    segments: [],
    buildings: [],
    stops: reason === null ? [...ids] : [],
    stations: 0,
    stopLines: linesAt(state.lines, ids),
    residents: 0,
    building: null,
    undoable: false,
    commands,
    road: null,
  };
}

/**
 * Bus stations, one `BulldozeBusStation` each (M6-24): priced as the buildings they are, a landmark's demolition less the
 * refund, with their stops and their lines' calls going with them.
 */
function stationPlan(world: BulldozeWorld, ids: readonly number[], seen: readonly unknown[]): BulldozePreview {
  const state = asState(world);
  const plan = buildingPlan(world, ids, seen);
  const payloads = ids.map((building) => ({ building }));
  const gone = payloads.map((p) => planBulldozeBusStation(state, p)).find((r) => !r.ok);
  return {
    ...plan,
    kind: "station",
    ok: plan.ok && !gone,
    reason: gone && !gone.ok ? gone.reason : plan.reason,
    split: ids.length > 1,
    stations: plan.ok ? ids.length : 0,
    stopLines: linesAt(state.lines, ids.map((id) => stationStopOf(state.stops, id))),
    commands: payloads.map((payload) => ({ type: "BulldozeBusStation", payload })),
  };
}

/** Every target kind. `PICK_ORDER` says which wins where two are under the pointer. */
export const BULLDOZE_TARGETS: readonly BulldozeTargetKind[] = [
  {
    id: "building",
    see: (world, target) => seeBuilding(asState(world).buildings, target.id),
    takes: (world, id) => isBuilding(asState(world).buildings, id),
    plan: buildingPlan,
  },
  {
    id: "station",
    see: (world, target) => (isStation(asState(world).buildings, target.id) ? seeBuilding(asState(world).buildings, target.id) : null),
    takes: (world, id) => isBuilding(asState(world).buildings, id) && isStation(asState(world).buildings, id),
    plan: stationPlan,
  },
  {
    id: "road",
    see: (world, target) => (liveRoadSegment(world.state.roads, target.id) ? seeSegment(world.state.roads, target.id, target.section) : null),
    seeMore: (seen, target) => seeMore(seen as SeenSegment, target.section),
    seenKey: (seen) => sectionKey((seen as SeenSegment | null)?.section),
    // A fixed segment would refuse the whole drag, so a drag leaves it out. The road's own plan says so; the buildings on it do not matter.
    takes: (world, id) => liveRoadSegment(world.state.roads, id) && previewEdit(world.state.roads, world.terrain, "bulldoze", [id], "street").ok,
    plan: roadPlan,
  },
  {
    id: "stop",
    see: (world, target) => (isStop(asState(world).stops, target.id) ? target.id : null),
    takes: (world, id) => isStop(asState(world).stops, id),
    plan: stopPlan,
  },
];

function targetKind(kind: BulldozeKind): BulldozeTargetKind {
  const t = BULLDOZE_TARGETS.find((k) => k.id === kind);
  if (!t) throw new Error(`no bulldoze target kind ${kind}`);
  return t;
}

/** One thing under the pointer. */
export interface BulldozeTarget {
  kind: BulldozeKind;
  id: number;
  /** For a road, the stretch of the segment the pointer marks; the whole when left out. */
  section?: Section;
}

/** A bulldoze the tool has sent and the sim has not yet applied or refused. */
export interface PendingBulldoze {
  /** Local to this page, for keys. Not a sim id. */
  id: number;
  preview: BulldozePreview;
  /** Sent with the Plan switch on: it went to a plan as `AddPlanItems` (M5-04). */
  plan?: boolean;
}

/** What the commands of a pending bulldoze have answered so far. */
interface Answers {
  left: number;
  /** The first refusal's reason, or null. */
  reason: string | null;
}

/** The bulldozer's part of the UI store. */
export interface BulldozeToolState {
  /** The kind a drag took first and what it has collected, in order, or null when no drag is on. */
  bulldozeDrag: { kind: BulldozeKind | null; ids: readonly number[] } | null;
  bulldozePending: readonly PendingBulldoze[];
  /** The last refusal, from the plan at the click or from the sim. Null when there is none. */
  bulldozeNote: string | null;
}

export const INITIAL_BULLDOZE_TOOL: BulldozeToolState = {
  bulldozeDrag: null,
  bulldozePending: [],
  bulldozeNote: null,
};

/** What the controller needs from the page. */
export interface BulldozeToolHost {
  get(): RoadToolState & BulldozeToolState;
  set(patch: Partial<RoadToolState & BulldozeToolState>): void;
  /** The mirror's copy of state and the map, or null before the first snapshot. */
  world(): BulldozeWorld | null;
  /** Sends a command and resolves once the sim has applied it, or with why it did not. */
  send(type: string, payload: unknown): Promise<CommandResult>;
  /** The Plan switch (M5-04). Left out, everything is removed now. */
  plan?: PlanSink;
}

/**
 * The plan items for what a bulldoze would remove (M5-04): each road
 * segment's stretch as a road removal, each building as a building
 * removal with where its lot's segment's ends are now. All in one list, so
 * a drag over more buildings than one command may name is one plan command.
 * A bus stop has none: the tool refuses it before it comes to this.
 */
export function bulldozeItems(world: BulldozeWorld, preview: BulldozePreview): PlanItemInput[] {
  const items: PlanItemInput[] = [];
  for (const { type, payload } of preview.commands) {
    if (type === "BulldozeRoad") items.push(...roadEditItems(type, payload as RoadEditPayload));
    else if (type === "BulldozeBuilding") items.push(...buildingItems(world.state.roads, (payload as { buildings: NamedBuilding[] }).buildings));
    else if (type === "BulldozeBusStation") {
      const seen = seeBuilding(asState(world).buildings, (payload as { building: number }).building);
      if (seen) items.push(...buildingItems(world.state.roads, [seen]));
    }
  }
  return items;
}

/**
 * Where each kind is looked for under the pointer, in pick order: where two
 * are there at once, the earlier wins. A raised road's deck comes first,
 * since it is drawn above the stops and the buildings under and beside it
 * (M5-09); a bus stop, whose sign and shelter are small and stand in front
 * of a house and on a road's edge, before both (M6-05); a
 * building before a road on the ground, since near a building's front the
 * pointer is on the building and inside the road's few pixels of grace, and
 * at a tilt a tall building covers the road behind it (M2). Elevated roads,
 * ramps and tunnels are all targets of the road kind.
 */
export const PICK_ORDER: readonly { kind: BulldozeKind; decks: boolean }[] = [
  { kind: "road", decks: true },
  { kind: "stop", decks: false },
  { kind: "station", decks: false },
  { kind: "building", decks: false },
  { kind: "road", decks: false },
];

/**
 * Finds the target of kind `kind` under the pointer, or NONE. `prefer` is the
 * one a drag took last, which wins while the pointer is still on it. With
 * `decks`, only a road raised off the ground whose deck is under the pointer.
 */
export type BulldozePicker = (kind: BulldozeKind, prefer: number, decks: boolean) => number;

/** The stretch of road segment `seg` the pointer marks, or undefined for the whole. */
export type SectionPicker = (seg: number) => Section | undefined;

/** Nothing being drawn with the road tool. */
const ROAD_IDLE = { roadStart: null, roadControl: null, roadChain: 0 } as const;

/** The bulldozer's input handling. Holds no state of its own beyond a counter for ids and what a drag saw. */
export class BulldozeToolController {
  private readonly host: BulldozeToolHost;
  private nextId = 1;
  /** How each target of the drag on looked when the pointer passed over it, in drag order. */
  private dragSeen: unknown[] = [];

  constructor(host: BulldozeToolHost) {
    this.host = host;
  }

  active(): boolean {
    return this.host.get().tool === "bulldoze";
  }

  /** Turns the bulldozer on, or off when it is on. Either way a road being drawn and a drag are dropped. */
  toggle(): void {
    const on = this.active();
    this.host.set({ tool: on ? null : "bulldoze", bulldozeDrag: null, bulldozeNote: null, roadNote: null, ...ROAD_IDLE });
  }

  leave(): void {
    this.host.set({ tool: null, bulldozeDrag: null, bulldozeNote: null });
  }

  /** Escape: drops a drag, or leaves the tool. Returns whether it did anything. */
  escape(): boolean {
    if (!this.active()) return false;
    if (this.host.get().bulldozeDrag) this.host.set({ bulldozeDrag: null, bulldozeNote: null });
    else this.leave();
    return true;
  }

  /**
   * Whether `target` goes with a bulldoze already sent and not yet applied:
   * one the sim has not answered still shows in the copy, and a second
   * click on it would only be refused.
   */
  private going(target: BulldozeTarget): boolean {
    return this.host.get().bulldozePending.some(({ preview: p }) => (p.kind === target.kind && p.ids.includes(target.id)) || ((target.kind === "building" || target.kind === "station") && p.buildings.includes(target.id)) || (target.kind === "stop" && p.stops.includes(target.id)));
  }

  /**
   * The target under the pointer: the first place in `PICK_ORDER` whose
   * `pick` finds one. Something a bulldoze
   * sent already takes is passed over. While a drag is on, only the drag's
   * kind, with the one it took last preferred.
   */
  pick(pick: BulldozePicker, section?: SectionPicker): BulldozeTarget | null {
    if (!this.active()) return null;
    const s = this.host.get();
    const drag = s.bulldozeDrag;
    for (const { kind, decks } of PICK_ORDER) {
      if (drag?.kind && drag.kind !== kind) continue;
      // A deck goes first only to win over a building. A drag of roads passes over buildings anyway, and asked for decks
      // first it would take an overpass it runs under ahead of the road it follows (M5-09 review).
      if (decks && drag?.kind) continue;
      const prefer = drag?.kind === kind ? (drag.ids[drag.ids.length - 1] ?? NONE) : NONE;
      const id = pick(kind, prefer, decks);
      if (id === NONE || this.going({ kind, id })) continue;
      const part = kind === "road" ? section?.(id) : undefined;
      return part ? { kind, id, section: part } : { kind, id };
    }
    return null;
  }

  /**
   * What the price tag shows with `target` under the pointer: the drag so
   * far while one is on, otherwise that target alone. Null when there is
   * nothing to show.
   */
  preview(target: BulldozeTarget | null): BulldozePreview | null {
    const world = this.host.world();
    if (!this.active() || !world) return null;
    const drag = this.host.get().bulldozeDrag;
    if (drag) return drag.kind && drag.ids.length > 0 ? this.planned(world, drag.kind, drag.ids, this.dragSeen) : null;
    if (!target) return null;
    if (this.going(target)) return null;
    const kind = targetKind(target.kind);
    const seen = kind.see(world, target);
    return seen === null ? null : this.planned(world, target.kind, [target.id], [seen]);
  }

  /** The plan of kind `kind` for `ids`, refused where the Plan switch is on and a plan cannot hold them. */
  private planned(world: BulldozeWorld, kind: BulldozeKind, ids: readonly number[], seen: readonly unknown[]): BulldozePreview {
    const plan = targetKind(kind).plan(world, ids, seen);
    return kind === "stop" && plan.ok && this.host.plan?.planning() ? { ...plan, ok: false, reason: STOP_IN_PLAN, stops: [] } : plan;
  }

  /** A key that changes whenever how the drag saw its targets does, for telling when its preview needs working out again. */
  dragKey(): string {
    const kind = this.host.get().bulldozeDrag?.kind;
    const key = kind ? targetKind(kind).seenKey : undefined;
    return key ? this.dragSeen.map(key).join(";") : "";
  }

  /** A left click with `target` under the pointer, or null. */
  click(target: BulldozeTarget | null): void {
    const preview = this.preview(target);
    if (preview) this.sendIfOk(preview);
  }

  /** A drag started. Its kind is the first target it passes over. */
  dragStart(): void {
    if (!this.active()) return;
    this.dragSeen = [];
    this.host.set({ bulldozeDrag: { kind: null, ids: [] }, bulldozeNote: null });
  }

  /**
   * The drag passed over `target`. It joins unless it is another kind or a
   * click on it alone would be refused. One there already is seen again
   * (`seeMore`): a road's stretch grows.
   */
  dragOver(target: BulldozeTarget | null): void {
    const s = this.host.get();
    const drag = s.bulldozeDrag;
    const world = this.host.world();
    if (!this.active() || !drag || !world || !target || target.id === NONE) return;
    if (drag.kind && drag.kind !== target.kind) return;
    if (this.going(target)) return;
    const kind = targetKind(target.kind);
    const at = drag.ids.indexOf(target.id);
    if (at >= 0) {
      if (!kind.seeMore) return;
      const before = this.dragSeen[at];
      const more = kind.seeMore(before, target);
      if (kind.seenKey && kind.seenKey(more) === kind.seenKey(before)) return;
      this.dragSeen = this.dragSeen.map((x, i) => (i === at ? more : x));
      // A new drag object, so the page works the preview out again.
      this.host.set({ bulldozeDrag: { kind: drag.kind, ids: [...drag.ids] } });
      return;
    }
    if (!kind.takes(world, target.id)) return;
    this.dragSeen = [...this.dragSeen.slice(0, drag.ids.length), kind.see(world, target)];
    this.host.set({ bulldozeDrag: { kind: target.kind, ids: [...drag.ids, target.id] } });
  }

  /** The drag ended: sends one command for everything it collected. */
  dragEnd(): void {
    const drag = this.host.get().bulldozeDrag;
    const world = this.host.world();
    this.host.set({ bulldozeDrag: null });
    if (!this.active() || !world || !drag?.kind || drag.ids.length === 0) return;
    // As each target was when the pointer passed over it: one changed since refuses the drag.
    this.sendIfOk(this.planned(world, drag.kind, drag.ids, this.dragSeen));
  }

  /** The drag was cut off: drops it. */
  dragCancel(): void {
    if (this.host.get().bulldozeDrag) this.host.set({ bulldozeDrag: null });
  }

  private sendIfOk(preview: BulldozePreview): void {
    if (!preview.ok) {
      this.host.set({ bulldozeNote: preview.reason });
      return;
    }
    // With the Plan switch on, what it would remove goes to a plan, which costs nothing (M5-04).
    const sink = this.host.plan;
    const world = this.host.world();
    if (sink?.planning() && world) {
      const pending: PendingBulldoze = { id: this.nextId++, preview, plan: true };
      this.host.set({ bulldozeNote: null, bulldozePending: [...this.host.get().bulldozePending, pending] });
      const answers: Answers = { left: 1, reason: null };
      void sink.draft(bulldozeItems(world, preview)).then((result) => this.answered(pending.id, answers, result));
      return;
    }
    // A drag split into several commands is checked against the treasury one part at a time when they
    // apply, so a drag it cannot pay for would clear its first parts, pay their owners and stop part way.
    // So it sends none and shows why; a drag of one command is still sent, for the sim to refuse (M4 review, #456).
    if (preview.split && preview.refusal) {
      this.host.set({ bulldozeNote: preview.refusal });
      return;
    }
    const pending: PendingBulldoze = { id: this.nextId++, preview };
    this.host.set({ bulldozeNote: null, bulldozePending: [...this.host.get().bulldozePending, pending] });
    const answers: Answers = { left: preview.commands.length, reason: null };
    for (const { type, payload } of preview.commands) {
      void this.host.send(type, payload).then((result) => this.answered(pending.id, answers, result));
    }
  }

  /**
   * One of the bulldoze's commands was applied, and the copy shows it, or
   * refused. Once all have answered its mark goes, with the first refusal's
   * reason if any was refused.
   */
  private answered(id: number, answers: Answers, result: CommandResult): void {
    if (!result.ok) answers.reason ??= result.reason;
    if (--answers.left > 0) return;
    const pending = this.host.get().bulldozePending.filter((p) => p.id !== id);
    this.host.set(answers.reason === null ? { bulldozePending: pending } : { bulldozePending: pending, bulldozeNote: answers.reason });
  }
}
