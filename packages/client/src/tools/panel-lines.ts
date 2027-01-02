// Every bus line of the city on the map while the line panel is open
// (#1135). Each runs the path its buses drive, or the client's own route
// until one has landed (line-routes.ts). Lines that share a road lie side by
// side there, as the transit overlay lays them (transit-geometry.ts), and a
// line selected in the panel is wider than the rest and drawn over them.
// Read from the mirror's copy. Nothing here writes sim state.

import { isLine, lineStops, type LineState } from "@city-council/sim";
import { LINE_LOOK } from "../render/config";
import type { RoadNet, SegPath } from "../render/road-geometry";
import { layTransit, type TransitHop, type TransitLine, type TransitRibbon } from "../render/transit-geometry";
import { linePoints, type LandedLine, type LineRoutes } from "./line-routes";
import type { TransitState, TransitUse } from "./transit-use";

/** Milliseconds a frame given to finding lines' routes and laying them along their roads. */
const SHAPING_MS = 6;

/** What is drawn. `version` changes whenever `ribbons` does, and is 0 for nothing. */
export interface PanelRibbons {
  ribbons: readonly TransitRibbon[];
  version: number;
}

export const NO_PANEL_RIBBONS: PanelRibbons = { ribbons: [], version: 0 };

export interface PanelView {
  /** The line selected, or -1. */
  selected: number;
  /** The line the tool is changing, which its draft stands in for, or -1. */
  editing: number;
  /** Whether the transit overlay is on: it draws every line with a landed path. */
  overlay: boolean;
}

export class PanelLines {
  private readonly routes: LineRoutes;
  private readonly use: TransitUse;
  private readonly clock: () => number;
  private seen: readonly unknown[] = [];
  private drawn: PanelRibbons = NO_PANEL_RIBBONS;
  private versions = 0;
  /** The ribbons side by side, all as wide as each other, and the lines they were laid from. */
  private laid: readonly TransitRibbon[] = [];
  private laidFrom: readonly TransitLine[] = [];
  /** By line: its hops along the roads, and the landed path or the stops they were laid from. */
  private readonly shapes = new Map<number, { of: LandedLine | string; hops: TransitHop[] }>();

  constructor(routes: LineRoutes, use: TransitUse, clock: () => number = () => performance.now()) {
    this.routes = routes;
    this.use = use;
    this.clock = clock;
  }

  /**
   * The ribbons of every line, the same object until something they show
   * changes. New shapes are worked out a few milliseconds a call, and what
   * was drawn before stays until they are all there.
   */
  drawing(state: TransitState, net: RoadNet, view: PanelView, colourOf: (colour: number) => number, heightOf: (path: SegPath) => (s: number) => number): PanelRibbons {
    const now = [state.lines, state.stops, state.linePaths, this.routes.version(), view.selected, view.editing, view.overlay];
    if (now.every((v, i) => v === this.seen[i])) return this.drawn;
    const until = this.clock() + SHAPING_MS;
    let shaped = 0;
    const all = state.lines as LineState;
    const lines: TransitLine[] = [];
    for (let id = 0; id < all.flags.length; id++) {
      if (!isLine(all, id)) {
        this.shapes.delete(id);
        continue;
      }
      if (id === view.editing) continue;
      const landed = this.routes.landed(state, id);
      if (landed && view.overlay) continue;
      const { points, loop } = linePoints(state, lineStops(all, id));
      // `landed` gives the same object until the path or the roads change.
      const of = landed ?? `${this.routes.version()}|${loop}|${points.map((p) => `${p.seg},${p.x},${p.z}`).join(";")}`;
      let shape = this.shapes.get(id);
      if (!shape || shape.of !== of) {
        // At least one line a call, however slow the machine.
        if (shaped > 0 && this.clock() >= until) return this.drawn;
        shaped++;
        const hops = (landed?.hops ?? this.routes.drive(points, loop)).flatMap((hop) => (hop ? [{ ...this.use.hopShape(net, hop, heightOf), perHour: 0 }] : []));
        shape = { of, hops };
        this.shapes.set(id, shape);
      }
      lines.push({ id, colour: colourOf(all.colour[id] ?? 0), hops: shape.hops });
    }
    this.seen = now;
    // Laid again only when a line's way changes: a selection or a colour changes only how the same ribbons look.
    if (lines.length !== this.laidFrom.length || lines.some((l, i) => l.id !== this.laidFrom[i]?.id || l.hops !== this.laidFrom[i]?.hops)) {
      this.laid = layTransit(lines, () => LINE_LOOK.widthPx);
    }
    this.laidFrom = lines;
    const colours = new Map(lines.map((l) => [l.id, l.colour]));
    const ribbons = this.laid.map((r) => ({ ...r, colour: colours.get(r.line) ?? r.colour, widthPx: view.selected < 0 || r.line === view.selected ? LINE_LOOK.widthPx : LINE_LOOK.otherPx }));
    // The selected one last, over the others where they cross.
    ribbons.sort((a, b) => Number(a.line === view.selected) - Number(b.line === view.selected));
    this.drawn = ribbons.length > 0 ? { ribbons, version: ++this.versions } : NO_PANEL_RIBBONS;
    return this.drawn;
  }
}
