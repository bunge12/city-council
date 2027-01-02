// The bus stop tool (M6-05, PRD "Buses"). With it on, a ghost of the stop
// follows the pointer along the roads: a sign and a shelter where the stop
// would be drawn, green where the sim would take it and red where it would
// not, with the road's name and the price beside the pointer. A click sends
// `PlaceStop`, and the tool stays on for the next one.
//
// What it shows is `planPlaceStop`, the function the sim checks the command
// with, run on the mirror's copy: the point the stop snaps to, the price
// and the reason it is refused. A stop the treasury cannot pay for is still
// sent, so the sim refuses it and the page plays its "rejected" cue, as the
// landmark tool's is; one the sim would refuse whatever the treasury holds
// sends nothing. The tool has no remove mode: the bulldozer removes stops
// (bulldoze-tool.ts). A plan cannot hold a stop (M6 spec), so with the Plan
// switch on it places one at once, as a zone or a landmark is.
//
// Tool state lives in the UI store (ui/store.ts); nothing here writes sim
// state.

import { NONE, STOPS_BALANCE, isLine, lineStops, nearestStopRoad, stopRoadProblem, type CommandResult, type LineState, type RoadNetwork, type SimState, type StopPlan } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { liveRoadSegment, segPath } from "../render/road-geometry";
import { alongSegment } from "./edit-section";
import type { RoadToolState } from "./road-tool";

/** What a click would do now, from `planPlaceStop`. */
export interface StopPreview {
  payload: { x: number; z: number };
  /** Whether the sim would take it, the treasury apart. */
  ok: boolean;
  /** Whole dollars it costs. */
  price: number;
  /** Why the treasury cannot pay, when the place is fine. */
  refusal: string | null;
  /** Why the sim refuses the place, or null. */
  reason: string | null;
  /** The road it would stand on, or the one that refuses it, and how far along it in eighths of a metre. */
  seg: number;
  along: number;
  /** The snapped point on the road's centre line, or null where the sim refuses the place. */
  spot: { x: number; z: number } | null;
}

/** A stop sent and not yet in the copy. */
export interface PendingStop {
  id: number;
  preview: StopPreview;
}

/** The bus stop tool's part of the UI store. */
export interface StopToolState {
  stopPending: readonly PendingStop[];
  /** The last refusal from the sim, or why a click sent nothing. */
  stopNote: string | null;
}

export const INITIAL_STOP_TOOL: StopToolState = { stopPending: [], stopNote: null };

/** What the pointer is over, worked out by the page each frame. */
export interface StopHover {
  ground: { x: number; z: number } | null;
  /** The road segment under the pointer, as the bulldozer picks it, or NONE. */
  segment: number;
  /** The raised road whose deck is drawn under the pointer, or NONE. The ground behind it may be near another road. */
  deck?: number;
}

/** The names of the bus lines that call at any of `stops`, in line id order (M6-04). */
export function linesAt(lines: ReadonlyDeep<LineState>, stops: readonly number[]): string[] {
  const all = lines as LineState;
  const names: string[] = [];
  for (let id = 0; id < all.flags.length; id++) if (isLine(all, id) && lineStops(all, id).some((s) => stops.includes(s))) names.push(all.names[id] ?? "");
  return names;
}

type City = ReadonlyDeep<SimState>;
type StopPlanResult = { ok: true; plan: StopPlan } | { ok: false; reason: string };

/** What the controller needs from the page. */
export interface StopToolHost {
  get(): RoadToolState & StopToolState;
  set(patch: Partial<RoadToolState & StopToolState>): void;
  city(): City | null;
  /** A number that changes whenever the copy's roads or stops do. */
  version(): number;
  /** The sim's plan for `payload` on the copy. */
  plan(payload: { x: number; z: number }): StopPlanResult;
  send(payload: { x: number; z: number }): Promise<CommandResult>;
}

/** How far along segment `seg` the point nearest (x, z) is, in eighths of a metre as the sim keeps it. For a ghost the sim gave no place. */
function alongNear(net: RoadNetwork, seg: number, x: number, z: number): number {
  return Math.round(segPath(net, seg).distanceAt(alongSegment(net, seg, x, z)) * 8);
}

/**
 * What placing a stop with the pointer over `hover` would do, or null with
 * no road in reach. A refused place has no spot of its own from the plan,
 * so the ghost goes to the road the pointer is on, or the nearest a stop
 * could stand on.
 */
export function previewStop(city: City, hover: StopHover, plan: (payload: { x: number; z: number }) => StopPlanResult): StopPreview | null {
  if (!hover.ground) return null;
  const payload = { x: hover.ground.x, z: hover.ground.z };
  const net = city.roads as unknown as RoadNetwork;
  const deck = hover.deck ?? NONE;
  const above = deck === NONE ? null : stopRoadProblem(net, deck);
  if (above !== null) return { payload, ok: false, price: STOPS_BALANCE.price, refusal: null, reason: above, spot: null, seg: deck, along: alongNear(net, deck, payload.x, payload.z) };
  const result = plan(payload);
  if (result.ok) {
    const p = result.plan;
    return { payload, ok: true, price: p.price, refusal: p.refusal, reason: null, seg: p.seg, along: p.along, spot: { x: p.x, z: p.z } };
  }
  const near = nearestStopRoad(net, payload.x, payload.z, STOPS_BALANCE.snapMetres);
  const on = hover.segment !== NONE && liveRoadSegment(net, hover.segment) ? hover.segment : NONE;
  // On open ground there is nothing to say until a click asks.
  if (near.spot === null && near.refused === null && on === NONE) return null;
  const refused = { payload, ok: false, price: STOPS_BALANCE.price, refusal: null, reason: result.reason, spot: null };
  if (near.refused === null && near.spot) return { ...refused, seg: near.spot.seg, along: near.spot.along };
  return on === NONE ? { ...refused, seg: NONE, along: 0 } : { ...refused, seg: on, along: alongNear(net, on, payload.x, payload.z) };
}

/** The bus stop tool's input handling. Holds nothing but what it last worked out from the copy. */
export class StopToolController {
  private readonly host: StopToolHost;
  private nextId = 1;
  private memo: { key: string; preview: StopPreview | null } = { key: "", preview: null };

  constructor(host: StopToolHost) {
    this.host = host;
  }

  active(): boolean {
    return this.host.get().tool === "stop";
  }

  /** Turns the tool on, or off when it is on. A road being drawn is dropped. */
  toggle(): void {
    if (this.active()) {
      this.leave();
      return;
    }
    this.host.set({ tool: "stop", stopNote: null, roadStart: null, roadControl: null, roadChain: 0, roadNote: null });
  }

  leave(): void {
    this.host.set({ tool: null, stopNote: null });
  }

  /** Escape: leaves the tool. Returns whether it was on. */
  escape(): boolean {
    if (!this.active()) return false;
    this.leave();
    return true;
  }

  /** What the tool shows with the pointer over `hover`, or null. The treasury moves every tick, so `money` is part of the key. */
  preview(hover: StopHover, money = 0): StopPreview | null {
    const city = this.host.city();
    if (!this.active() || !city || !hover.ground) return null;
    const key = `${this.host.version()},${money},${hover.ground.x},${hover.ground.z},${hover.segment},${hover.deck ?? NONE}`;
    if (key !== this.memo.key) this.memo = { key, preview: previewStop(city, hover, (p) => this.host.plan(p)) };
    return this.memo.preview;
  }

  /** A left click: places the stop the preview shows, or says why not. */
  click(hover: StopHover, money = 0): void {
    if (!this.active() || !hover.ground) return;
    const preview = this.preview(hover, money);
    if (!preview || preview.reason !== null) {
      const result = preview ? null : this.host.plan({ x: hover.ground.x, z: hover.ground.z });
      this.host.set({ stopNote: preview?.reason ?? (result && !result.ok ? result.reason : null) });
      return;
    }
    const pending: PendingStop = { id: this.nextId++, preview };
    this.host.set({ stopNote: null, stopPending: [...this.host.get().stopPending, pending] });
    void this.host.send(preview.payload).then((result) => {
      this.host.set({ stopPending: this.host.get().stopPending.filter((p) => p.id !== pending.id), ...(result.ok ? {} : { stopNote: result.reason }) });
    });
  }
}
