// Who rides each bus line and uses each stop (M6-17), read from the copy as
// the last landing left it: what the transit overlay draws, and what the
// line panel and a stop's readouts say. A line's figures count only while
// its landed path still fits the copy (`LineRoutes.landed`), and a stop's
// only while such a line calls there: the job's figures are by stop id, and
// a stop removed and another placed under its id is another stop. Until the
// next landing the others have none. Nothing here writes sim state.

import { PERIODS, TRAFFIC_BALANCE, TRAFFIC_PERIODS, hopRiders, isLine, isStop, lineLoad, lineStops, type LineLoad, type LineState, type SimState, type StopState } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import { TRANSIT_LOOK } from "../render/config";
import { segPath, type RoadNet, type SegPath } from "../render/road-geometry";
import { discRadius, layTransit, type StopDisc, type TransitHop, type TransitLine } from "../render/transit-geometry";
import type { TransitDrawing } from "../render/transit-layer";
import { hopCentreLine, type DrivenHop, type LandedLine, type LineRoutes } from "./line-routes";

/** What this reads of the copy. */
export type TransitState = ReadonlyDeep<Pick<SimState, "lines" | "linePaths" | "lineCrowds" | "stops" | "busTrips">>;

/** A stop's people by period, a day: getting on a first bus there, getting off a last one, and changing onto another line. */
export interface StopUse {
  on: number[];
  off: number[];
  change: number[];
}

/** What a line carries. */
export interface LineUse {
  /** People who board it a day, those changing onto it among them. */
  riders: number;
  /** Its fullest hop against what its buses carry, or null for a line that drives nowhere. */
  load: LineLoad | null;
}

const total = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);

/** A stop's people a day, all told: on, off and changing. */
export function stopDay(use: StopUse): number {
  return total(use.on) + total(use.off) + total(use.change);
}

/** Lines `state` holds that call at stop `stop`, by id. */
export function linesCalling(lines: ReadonlyDeep<LineState>, stop: number): number[] {
  const all = lines as LineState;
  return Array.from(all.flags.keys()).filter((id) => isLine(all, id) && lineStops(all, id).includes(stop));
}

/** What line `id` carries, `landed` its path: null where none fits the copy. */
export function lineUse(state: TransitState, id: number, landed: LandedLine | null): LineUse | null {
  if (!landed) return null;
  return { riders: (state.linePaths.riders[id] ?? 0) / 1000, load: lineLoad(state as SimState, id) };
}

export class TransitUse {
  private readonly routes: LineRoutes;
  private seen: readonly unknown[] = [];
  private lines: { id: number; landed: LandedLine }[] = [];
  private called = new Set<number>();
  private centres = new Map<number, Float64Array>();
  private centresFor = -1;
  private drawnFor: readonly unknown[] = [];
  private drawn: TransitDrawing | null = null;

  constructor(routes: LineRoutes) {
    this.routes = routes;
  }

  /** A number that changes whenever the roads the lines run on do. */
  version(): number {
    return this.routes.version();
  }

  /** Reads the lines again where the copy's lines, stops, paths or roads have changed. */
  private refresh(state: TransitState): void {
    const now = [state.lines, state.stops, state.linePaths, state.busTrips, this.routes.version()];
    if (now.every((v, i) => v === this.seen[i])) return;
    this.seen = now;
    this.lines = [];
    this.called = new Set();
    for (let id = 0; id < state.lines.flags.length; id++) {
      if (!isLine(state.lines as LineState, id)) continue;
      const landed = this.routes.landed(state, id);
      if (!landed || landed.hops.length === 0) continue;
      this.lines.push({ id, landed });
      for (const stop of lineStops(state.lines as LineState, id)) this.called.add(stop);
    }
  }

  /** Who uses stop `stop`, or null where no line with figures calls there. */
  stop(state: TransitState, stop: number): StopUse | null {
    this.refresh(state);
    if (!this.called.has(stop)) return null;
    const { stopBoard, stopLeave, stopChange } = state.busTrips;
    const of = (a: ArrayLike<number>) => Array.from({ length: TRAFFIC_PERIODS }, (_, p) => (a[stop * TRAFFIC_PERIODS + p] ?? 0) / 1000);
    return { on: of(stopBoard), off: of(stopLeave), change: of(stopChange) };
  }

  /**
   * What the overlay draws in `period`: a ribbon for each hop of every line
   * with a path, in the colour `colourOf` gives the line's, and a disc on
   * every stop. The same object until something it shows changes.
   */
  drawing(state: TransitState, net: RoadNet, period: number, colourOf: (colour: number) => number, heightOf: (path: SegPath) => (s: number) => number): TransitDrawing {
    this.refresh(state);
    const now = [...this.seen, period];
    if (this.drawn && now.every((v, i) => v === this.drawnFor[i])) return this.drawn;
    this.drawnFor = now;
    const hours = TRAFFIC_BALANCE.periods.hours[PERIODS[period] ?? "morningPeak"];
    const lines = this.lines.map(({ id, landed }): TransitLine => ({
      id,
      colour: colourOf(state.lines.colour[id] ?? 0),
      hops: landed.hops.map((hop, h) => ({ ...this.hopShape(net, hop, heightOf), perHour: hopRiders(state as SimState, id, h, period) / hours })),
    }));
    const discs: StopDisc[] = [];
    for (let id = 0; id < state.stops.flags.length; id++) {
      if (!isStop(state.stops as StopState, id)) continue;
      const seg = state.stops.seg[id] ?? 0;
      const path = segPath(net, seg);
      const use = this.stop(state, id);
      discs.push({ stop: id, x: state.stops.x[id] ?? 0, y: heightOf(path)(Math.min(path.length, (state.stops.along[id] ?? 0) / 8)), z: state.stops.z[id] ?? 0, radiusPx: discRadius(use ? stopDay(use) : 0) });
    }
    discs.sort((a, b) => a.radiusPx - b.radiusPx || a.stop - b.stop);
    this.drawn = { ribbons: layTransit(lines), discs };
    return this.drawn;
  }

  /** A hop's roads and the centre line of each, for the overlay and for the lines the open panel shows (panel-lines.ts). A road driven from end to end is laid once and kept, since lines share roads and every hop has a way back. */
  hopShape(net: RoadNet, hop: DrivenHop, heightOf: (path: SegPath) => (s: number) => number): Omit<TransitHop, "perHour"> {
    const version = this.routes.version();
    if (version !== this.centresFor) {
      this.centres.clear();
      this.centresFor = version;
    }
    const last = hop.segments.length - 1;
    const edges = hop.segments.map((seg, i) => 2 * seg + (hop.forward[i] ? 0 : 1));
    const lines = hop.segments.map((seg, i) => {
      const forward = hop.forward[i] ?? true;
      const length = segPath(net, seg).length;
      const whole = i > 0 && i < last;
      const kept = whole ? this.centres.get(edges[i] as number) : undefined;
      if (kept) return kept;
      const line = hopCentreLine(
        net,
        { segments: [seg], forward: [forward], distance: 0, start: i === 0 ? hop.start : { along: forward ? 0 : length }, end: i === last ? hop.end : { along: forward ? length : 0 } },
        heightOf,
        TRANSIT_LOOK.ribbon.step,
      );
      if (whole) this.centres.set(edges[i] as number, line);
      return line;
    });
    return { edges, lines };
  }
}
