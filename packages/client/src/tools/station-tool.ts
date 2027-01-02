// The bus station tool (M6-24, PRD "Buses"). With it on, the station picked
// follows the pointer along the roads on the side the pointer is, as the
// landmark tool's lot does: a ghost of the building and its lot, green where
// the sim would take it and red where it would not, with the price, the
// lines it takes and the reason beside the pointer. A click sends
// `PlaceBusStation`, and the tool stays on for the next one.
//
// What it shows is `planPlaceBusStation`, the function the sim checks the
// command with, run on the mirror's copy. One the treasury cannot pay for is
// still sent, so the sim refuses it and the page plays its "rejected" cue,
// as a stop's is; one the sim would refuse whatever the treasury holds
// sends nothing. A plan holds no stations, so with the Plan switch on it
// places one at once, as a stop or a landmark is. The bulldozer removes
// stations (bulldoze-tool.ts).
//
// Tool state lives in the UI store (ui/store.ts); nothing here writes sim
// state.

import { BUS_STATIONS, NONE, busStationKind, cellAt, type BusStationPlanResult, type CommandResult, type PlaceBusStationPayload, type SimState } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { edgeCells, lotStartAt, stripLot, type LandmarkHover, type LotCell } from "./landmark-tool";
import type { RoadToolState } from "./road-tool";
import { targetOfSlot } from "./zone-tool";

/** What a click would do now, from `planPlaceBusStation`. */
export interface StationPreview {
  /** The station kind's id in economy.json and its name. */
  station: string;
  name: string;
  payload: PlaceBusStationPayload;
  /** Whether the sim would take the lot, the treasury apart. */
  ok: boolean;
  /** Whole dollars it costs. */
  price: number;
  /** Why the treasury cannot pay, when the lot is fine. */
  refusal: string | null;
  /** Why the sim refuses the lot, or null. */
  reason: string | null;
  /** The lot's cells, the plan's own when it passed. */
  cells: readonly LotCell[];
  /** The lot's corners as a standing building's, for the ghost, or null where the road has no room for the lot. */
  corners: readonly number[] | null;
  /** Where its stop would stand on the road, or null. */
  stop: { x: number; z: number } | null;
}

/** A station sent and not yet in the copy. */
export interface PendingStation {
  id: number;
  preview: StationPreview;
}

/** The station tool's part of the UI store. */
export interface StationToolState {
  /** The station picked, an id from economy.json's `busStations`. */
  stationPick: string;
  stationPending: readonly PendingStation[];
  /** The last refusal from the sim, or why a click sent nothing. */
  stationNote: string | null;
}

export const INITIAL_STATION_TOOL: StationToolState = { stationPick: BUS_STATIONS[0]?.id ?? "busStation6", stationPending: [], stationNote: null };

/** What the pointer is over: as the landmark tool's. */
export type StationHover = LandmarkHover;

type City = ReadonlyDeep<SimState>;

/** The corners of the lot whose cells `stripLot` gave, in the order of a building's, or null where the strip has not all of them. */
function cornersOf(cells: readonly LotCell[], width: number, depth: number): number[] | null {
  if (cells.length !== width * depth) return null;
  // A cell's corners: at the road near node A, at the road near B, and the two behind them, B's first.
  const pick = (cell: number, corner: number): number[] => [cells[cell]?.corners[corner * 2] ?? 0, cells[cell]?.corners[corner * 2 + 1] ?? 0];
  const last = (width - 1) * depth;
  return [...pick(0, 0), ...pick(depth - 1, 3), ...pick(last + depth - 1, 2), ...pick(last, 1)];
}

/** What placing a station with `payload` would do, from the plan the sim gives (`plan`). */
export function previewStation(city: City, payload: PlaceBusStationPayload, plan: BusStationPlanResult): StationPreview {
  const kind = busStationKind(payload.station);
  const name = kind?.name ?? payload.station;
  const same = { station: payload.station, name, payload };
  if (!plan.ok) {
    const cells = kind ? stripLot(city, payload, kind.width, kind.depth) : [];
    return { ...same, ok: false, price: kind?.price ?? 0, refusal: null, reason: plan.reason, cells, corners: kind ? cornersOf(cells, kind.width, kind.depth) : null, stop: null };
  }
  const p = plan.plan;
  const cells = p.slots.flatMap((slot) => {
    const t = targetOfSlot(city, slot);
    return t ? [{ corners: t.corners }] : [];
  });
  return { ...same, ok: true, price: p.price, refusal: p.refusal, reason: null, cells, corners: p.corners, stop: { x: p.stop.x, z: p.stop.z } };
}

/** Whether two lots on one side of a road share frontage. */
function overlap(a: StationPreview, b: StationPreview): boolean {
  const [p, q] = [a.payload, b.payload];
  const wide = (v: StationPreview): number => busStationKind(v.station)?.width ?? 0;
  return p.segment === q.segment && p.side === q.side && p.place < q.place + wide(b) && q.place < p.place + wide(a);
}

/** What the controller needs from the page. */
export interface StationToolHost {
  get(): RoadToolState & StationToolState;
  set(patch: Partial<RoadToolState & StationToolState>): void;
  city(): City | null;
  /** A number that changes whenever the copy's roads, cells, buildings or stops do. */
  version(): number;
  /** The sim's plan for `payload` on the copy. */
  plan(payload: PlaceBusStationPayload): BusStationPlanResult;
  send(payload: PlaceBusStationPayload): Promise<CommandResult>;
}

/** The bus station tool's input handling. Holds nothing but caches of what it worked out from the copy. */
export class StationToolController {
  private readonly host: StationToolHost;
  private nextId = 1;
  private edge: { key: string; cells: ReturnType<typeof edgeCells> } = { key: "", cells: [] };
  private memo: { key: string; preview: StationPreview | null } = { key: "", preview: null };

  constructor(host: StationToolHost) {
    this.host = host;
  }

  active(): boolean {
    return this.host.get().tool === "station";
  }

  /** Turns the tool on with the station `id`, or off when it is on with that one. A road being drawn is dropped. */
  toggle(id: string): void {
    if (this.active() && this.host.get().stationPick === id) {
      this.leave();
      return;
    }
    if (!busStationKind(id)) return;
    this.host.set({ tool: "station", stationPick: id, stationNote: null, roadStart: null, roadControl: null, roadChain: 0, roadNote: null });
  }

  leave(): void {
    this.host.set({ tool: null, stationNote: null });
  }

  /** Escape: leaves the tool. Returns whether it was on. */
  escape(): boolean {
    if (!this.active()) return false;
    this.leave();
    return true;
  }

  /** The payload a click would send with the pointer over `hover`, or null when it is over no road or cell. */
  payloadAt(hover: StationHover): PlaceBusStationPayload | null {
    const city = this.host.city();
    const kind = busStationKind(this.host.get().stationPick);
    if (!this.active() || !city || !kind || !hover.ground) return null;
    let segment = hover.segment;
    if (segment === NONE) {
      const cell = cellAt(city as unknown as SimState, hover.ground.x, hover.ground.z);
      if (!cell) return null;
      segment = cell.segment;
    }
    const key = `${this.host.version()},${segment}`;
    if (key !== this.edge.key) this.edge = { key, cells: edgeCells(city, segment) };
    const start = lotStartAt(city, segment, hover.ground.x, hover.ground.z, kind.width, this.edge.cells);
    return start ? { station: kind.id, segment, side: start.side, place: start.place } : null;
  }

  /** What the tool shows with the pointer over `hover`, or null. The treasury moves every tick, so `money` is part of the key. */
  preview(hover: StationHover, money = 0): StationPreview | null {
    const city = this.host.city();
    const payload = this.payloadAt(hover);
    if (!city || !payload) return null;
    const pending = this.host.get().stationPending;
    const key = `${this.host.version()},${money},${payload.station},${payload.segment},${payload.side},${payload.place},${pending.map((p) => p.id).join(";")}`;
    if (key !== this.memo.key) {
      const preview = previewStation(city, payload, this.host.plan(payload));
      // One sent onto this lot and not answered yet: a second would only be refused.
      const taken = pending.some(({ preview: p }) => overlap(p, preview));
      this.memo = { key, preview: taken && preview.ok ? { ...preview, ok: false, reason: "A bus station is being built here already" } : preview };
    }
    return this.memo.preview;
  }

  /** A left click: places the station the preview shows, or says why not. */
  click(hover: StationHover, money = 0): void {
    if (!this.active()) return;
    const preview = this.preview(hover, money);
    if (!preview) return;
    if (preview.reason !== null) {
      this.host.set({ stationNote: preview.reason });
      return;
    }
    const pending: PendingStation = { id: this.nextId++, preview };
    this.host.set({ stationNote: null, stationPending: [...this.host.get().stationPending, pending] });
    void this.host.send(preview.payload).then((result) => {
      this.host.set({ stationPending: this.host.get().stationPending.filter((p) => p.id !== pending.id), ...(result.ok ? {} : { stationNote: result.reason }) });
    });
  }
}
