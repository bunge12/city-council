// The road signs tool (M5.7-20, M6-25): pointing at a junction says what
// controls it and what that costs a car there. A click opens a card with the
// three choices, traffic lights, yield signs or a main road, and what each
// costs. Picking one sends a `SetJunction`. With a main road, the card's
// button moves it to the next two roads it can run along. Which junctions can
// be switched, which main roads they can have and what each choice costs is
// the sim's answer on the page's copy.

import { junctionSwitchAt, junctionTypeOf, type CommandResult, type JunctionChoice, type JunctionSwitch, type MainRoad, type RoadNetwork, type SimState } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import type { PreviewShape } from "../render/road-preview-geometry";
import { JUNCTION_TOOL } from "./config";
import type { RoadToolState } from "./road-tool";
import { roadStrip } from "./route-tool";

/** The road signs tool's part of the UI store. */
export interface JunctionToolState {
  /** The junction whose card is open, with where it stands, or null. */
  junctionPicked: { node: number; x: number; z: number } | null;
  /** The junction a switch is on its way for, or null. One goes at a time. */
  junctionPending: number | null;
  /** Why the last click changed nothing. */
  junctionNote: string | null;
}

export const INITIAL_JUNCTION_TOOL: JunctionToolState = { junctionPicked: null, junctionPending: null, junctionNote: null };

/** A junction that can be switched: what it has and what each choice costs in `period`. */
export interface JunctionOffer {
  kind: "switch";
  node: number;
  x: number;
  z: number;
  now: JunctionSwitch;
  period: number;
}

/** What the pointer is over: a junction that can be switched, or one that cannot, with the reason. */
export type JunctionHover = JunctionOffer | { kind: "refused"; node: number; x: number; z: number; reason: string };

type City = ReadonlyDeep<SimState>;

/** The payload of the command a choice sends. */
export interface SetJunctionPayload {
  node: number;
  x: number;
  z: number;
  type: JunctionChoice;
  main?: MainRoad;
}

/** What the controller needs from the page. */
export interface JunctionToolHost {
  get(): RoadToolState & JunctionToolState & { trafficPeriod: number };
  set(patch: Partial<RoadToolState & JunctionToolState>): void;
  city(): City | null;
  /** A number that changes whenever the copy does. */
  version(): number;
  send(payload: SetJunctionPayload): Promise<CommandResult>;
}

/** The junction nearest (x, z) within the tool's reach, or -1. Bends, road ends and nodes off the ground are not junctions. */
export function junctionNear(net: ReadonlyDeep<RoadNetwork>, x: number, z: number): number {
  let best = -1;
  let bestD = JUNCTION_TOOL.reachMetres ** 2;
  for (let node = 0; node < net.nodeFlags.length; node++) {
    const d = ((net.nodeX[node] ?? 0) - x) ** 2 + ((net.nodeZ[node] ?? 0) - z) ** 2;
    if (d > bestD || junctionTypeOf(net as RoadNetwork, node) === "none") continue;
    best = node;
    bestD = d;
  }
  return best;
}

/** The main road at a junction it can have one at: the one it has, or the one a pick of it would give. */
export function mainRoadShown(now: JunctionSwitch): JunctionSwitch["mains"][number] | null {
  const { main } = now;
  return (main && now.mains.find((m) => m.road[0] === main[0] && m.road[1] === main[1])) ?? now.mains[0] ?? null;
}

/** The main road after the one the junction has, in the sim's order, the first again after the last; null where there is no other. */
export function nextMainRoad(now: JunctionSwitch): MainRoad | null {
  const { main, mains } = now;
  if (!main || mains.length < 2) return null;
  const at = mains.findIndex((m) => m.road[0] === main[0] && m.road[1] === main[1]);
  return mains[(at + 1) % mains.length]?.road ?? null;
}

/** Ribbons along the main road at `node`, from the junction out along its two roads. */
export function mainRoadShapes(net: ReadonlyDeep<RoadNetwork>, node: number, main: MainRoad): PreviewShape[] {
  return main.map((seg) => {
    const length = net.segLength[seg] ?? 0;
    const share = length > JUNCTION_TOOL.mainMetres ? JUNCTION_TOOL.mainMetres / length : 1;
    const strip = net.segA[seg] === node ? roadStrip(net as RoadNetwork, seg, 0, share) : roadStrip(net as RoadNetwork, seg, 1 - share, 1);
    return { ...strip, width: JUNCTION_TOOL.mainWidth };
  });
}

/** Where the card goes for a junction drawn at `at` on a page `width` by `height`: to its right, or its left where there is no room, and whole on the page. Whole pixels. */
export function junctionCardPlace(at: { x: number; y: number }, width: number, height: number): { x: number; y: number } {
  const { width: w, height: h, gap, margin, dock } = JUNCTION_TOOL.card;
  const right = at.x + gap;
  const x = right + w + margin <= width ? right : at.x - gap - w;
  const y = at.y - h / 2;
  return { x: Math.round(Math.max(margin, Math.min(x, width - w - margin))), y: Math.round(Math.max(margin, Math.min(y, height - h - dock))) };
}

/** The tool's input handling. Holds nothing but a cache of its last answers. */
export class JunctionToolController {
  private readonly host: JunctionToolHost;
  private memo: { key: string; hover: JunctionHover | null } = { key: "", hover: null };
  private cardMemo: { key: string; card: JunctionOffer | null } = { key: "", card: null };

  constructor(host: JunctionToolHost) {
    this.host = host;
  }

  active(): boolean {
    return this.host.get().tool === "junction";
  }

  /** Turns the tool on, or off when it is on. A road being drawn is dropped. */
  toggle(): void {
    if (this.active()) this.host.set({ tool: null, junctionNote: null, junctionPicked: null });
    else this.host.set({ tool: "junction", junctionNote: null, junctionPicked: null, roadStart: null, roadControl: null, roadChain: 0, roadNote: null });
  }

  /** Escape: closes the card, or leaves the tool with none open. Returns whether it did either. */
  escape(): boolean {
    if (!this.active()) return false;
    if (this.host.get().junctionPicked) this.host.set({ junctionPicked: null, junctionNote: null });
    else this.toggle();
    return true;
  }

  /** What the tool says with the pointer at (x, z) on the ground, or null away from any junction. */
  hover(x: number, z: number): JunctionHover | null {
    const city = this.host.city();
    if (!this.active() || !city) return null;
    const period = this.host.get().trafficPeriod;
    const key = `${this.host.version()},${x},${z},${period}`;
    if (key !== this.memo.key) this.memo = { key, hover: hoverAt(city, junctionNear(city.roads, x, z), period) };
    return this.memo.hover;
  }

  /** The junction whose card is open, as it is now, or null: none is, or it has gone or changed into one that cannot be switched. */
  card(): JunctionOffer | null {
    const city = this.host.city();
    const { junctionPicked: picked, trafficPeriod: period } = this.host.get();
    if (!this.active() || !city || !picked) return null;
    const key = `${this.host.version()},${picked.node},${picked.x},${picked.z},${period}`;
    if (key !== this.cardMemo.key) {
      const net = city.roads;
      const stands = net.nodeX[picked.node] === picked.x && net.nodeZ[picked.node] === picked.z;
      const at = stands ? hoverAt(city, picked.node, period) : null;
      this.cardMemo = { key, card: at?.kind === "switch" ? at : null };
    }
    return this.cardMemo.card;
  }

  /** A left click at (x, z): opens the card of the junction there, or says why it has none. Away from any junction, or on the one it is open for, closes it. */
  click(x: number, z: number): void {
    const hover = this.hover(x, z);
    if (hover?.kind === "refused") this.host.set({ junctionNote: hover.reason, junctionPicked: null });
    else if (!hover || hover.node === this.card()?.node) this.host.set({ junctionNote: null, junctionPicked: null });
    else this.host.set({ junctionNote: null, junctionPicked: { node: hover.node, x: hover.x, z: hover.z } });
  }

  /** Picks `type` on the open card. A main road is the one the card shows. Nothing where the junction has it already. */
  choose(type: JunctionChoice): void {
    const card = this.card();
    if (!card || card.now.type === type) return;
    const main = type === "mainRoad" ? mainRoadShown(card.now)?.road : undefined;
    if (type === "mainRoad" && !main) return;
    this.send(card, type, main);
  }

  /** Moves the main road on the open card to the next two roads it can run along. */
  turnMainRoad(): void {
    const card = this.card();
    const next = card && nextMainRoad(card.now);
    if (card && next) this.send(card, "mainRoad", next);
  }

  private send(card: JunctionOffer, type: JunctionChoice, main?: MainRoad): void {
    if (this.host.get().junctionPending !== null) return;
    this.host.set({ junctionNote: null, junctionPending: card.node });
    void this.host.send({ node: card.node, x: card.x, z: card.z, type, ...(main ? { main } : {}) }).then((result) => {
      this.host.set({ junctionPending: null, junctionNote: result.ok || !this.active() ? null : result.reason });
    });
  }
}

function hoverAt(city: City, node: number, period: number): JunctionHover | null {
  const net = city.roads;
  if (node < 0) return null;
  const at = { node, x: net.nodeX[node] ?? 0, z: net.nodeZ[node] ?? 0 };
  const now = junctionSwitchAt(city as SimState, node, period);
  if (now) return { kind: "switch", ...at, now, period };
  const type = junctionTypeOf(net as RoadNetwork, node);
  if (type === "none") return null;
  return { kind: "refused", ...at, reason: type === "merge" ? "A highway merge has no traffic lights or yield signs" : "Roads into a roundabout always yield" };
}
