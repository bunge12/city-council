// The traffic light tool (M5.7-20): pointing at a junction says whether it
// has traffic lights or yield signs and what each costs a car there, and a
// click switches it with a `SetJunction`. Which junctions can be switched,
// and what each choice costs, is the sim's answer on the page's copy.

import { junctionSwitchAt, junctionTypeOf, type CommandResult, type JunctionChoice, type JunctionSwitch, type RoadNetwork, type SimState } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { JUNCTION_TOOL } from "./config";
import type { RoadToolState } from "./road-tool";

/** The traffic light tool's part of the UI store. */
export interface JunctionToolState {
  /** The junction a switch is on its way for, or null. One goes at a time. */
  junctionPending: number | null;
  /** Why the last click changed nothing. */
  junctionNote: string | null;
}

export const INITIAL_JUNCTION_TOOL: JunctionToolState = { junctionPending: null, junctionNote: null };

/** What the pointer is over: a junction that can be switched, or one that cannot, with the reason. */
export type JunctionHover =
  | { kind: "switch"; node: number; x: number; z: number; now: JunctionSwitch; to: JunctionChoice; period: number }
  | { kind: "refused"; node: number; x: number; z: number; reason: string };

type City = ReadonlyDeep<SimState>;

/** The payload of the command a click sends. */
export interface SetJunctionPayload {
  node: number;
  x: number;
  z: number;
  type: JunctionChoice;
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

/** The tool's input handling. Holds nothing but a cache of its last answer. */
export class JunctionToolController {
  private readonly host: JunctionToolHost;
  private memo: { key: string; hover: JunctionHover | null } = { key: "", hover: null };

  constructor(host: JunctionToolHost) {
    this.host = host;
  }

  active(): boolean {
    return this.host.get().tool === "junction";
  }

  /** Turns the tool on, or off when it is on. A road being drawn is dropped. */
  toggle(): void {
    if (this.active()) this.host.set({ tool: null, junctionNote: null });
    else this.host.set({ tool: "junction", junctionNote: null, roadStart: null, roadControl: null, roadChain: 0, roadNote: null });
  }

  /** Escape: leaves the tool. Returns whether it was on. */
  escape(): boolean {
    if (!this.active()) return false;
    this.toggle();
    return true;
  }

  /** What the tool says with the pointer at (x, z) on the ground, or null away from any junction. */
  hover(x: number, z: number): JunctionHover | null {
    const city = this.host.city();
    if (!this.active() || !city) return null;
    const period = this.host.get().trafficPeriod;
    const key = `${this.host.version()},${x},${z},${period}`;
    if (key !== this.memo.key) this.memo = { key, hover: hoverAt(city, x, z, period) };
    return this.memo.hover;
  }

  /** A left click at (x, z): switches the junction there, or says why not. */
  click(x: number, z: number): void {
    const hover = this.hover(x, z);
    if (!hover || this.host.get().junctionPending !== null) return;
    if (hover.kind === "refused") {
      this.host.set({ junctionNote: hover.reason });
      return;
    }
    this.host.set({ junctionNote: null, junctionPending: hover.node });
    void this.host.send({ node: hover.node, x: hover.x, z: hover.z, type: hover.to }).then((result) => {
      this.host.set({ junctionPending: null, junctionNote: result.ok || !this.active() ? null : result.reason });
    });
  }
}

function hoverAt(city: City, x: number, z: number, period: number): JunctionHover | null {
  const net = city.roads;
  const node = junctionNear(net, x, z);
  if (node < 0) return null;
  const at = { node, x: net.nodeX[node] ?? 0, z: net.nodeZ[node] ?? 0 };
  const now = junctionSwitchAt(city as SimState, node, period);
  if (now) return { kind: "switch", ...at, now, to: now.type === "signals" ? "priority" : "signals", period };
  return { kind: "refused", ...at, reason: junctionTypeOf(net as RoadNetwork, node) === "merge" ? "A highway merge has no traffic lights or yield signs" : "Roads into a roundabout always yield" };
}
