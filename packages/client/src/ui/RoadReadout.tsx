import { AUTO_LEVEL, LEVEL_BORE, levelOffset } from "@city-council/sim";
import { SNAP } from "../tools/config";
import { LEVEL_LABELS, laneLines, levelValue, offersInterchange } from "../tools/road-tool";
import type { Snap } from "../tools/snap";
import { formatClears, formatMoneyShort } from "./format";
import { useRoadHover } from "./store";

/** A length in whole cells when it is one, otherwise to a tenth. */
export function formatCells(metres: number): string {
  const cells = Math.round((metres / SNAP.cellSize) * 10) / 10;
  const text = Number.isInteger(cells) ? String(cells) : cells.toFixed(1);
  return cells === 1 ? "1 cell" : `${text} cells`;
}

/** A pair's gap: in cells when it is whole cells of at least one, otherwise in metres (M5.6-10). */
export function formatGap(metres: number): string {
  const cells = metres / SNAP.cellSize;
  return cells >= 1 && Number.isInteger(cells) ? formatCells(metres) : `${Number.isInteger(metres) ? metres : metres.toFixed(1)} m`;
}

/** The gap a parallel offset snap holds between the road edges, in cells, or null for any other snap. */
export function offsetCells(snap: Snap | null | undefined): number | null {
  return snap?.guides?.find((g) => g.kind === "offset")?.cells ?? null;
}

/** What the readout says about a parallel offset. */
export function formatOffset(cells: number): string {
  return `${formatCells(cells * SNAP.cellSize)} beside the road, edge to edge`;
}

/** The height of a road drawn at `level` above the ground under it, metres: below it when negative (M5-08). */
export function levelHeight(level: string): number {
  return levelOffset(levelValue(level));
}

/** What the readout says of the height a road is drawn at, as the level and metres from the ground under it. */
export function formatLevelHeight(level: string): string {
  // Auto (#967) has no one height: the road keeps an even grade from end to end.
  if (level === AUTO_LEVEL) return "Auto, an even grade from end to end";
  const h = levelHeight(level);
  const name = LEVEL_LABELS[level] ?? level;
  if (h === 0) return `${name}, on the ground`;
  const metres = Number.isInteger(Math.abs(h)) ? String(Math.abs(h)) : Math.abs(h).toFixed(1);
  return `${name}, ${metres} m ${h > 0 ? "above" : "below"} the ground`;
}

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/**
 * Next to the cursor while a road is being drawn: its type, length in metres
 * and in cells, cost, how much of it is bridge, and angle to the road it
 * starts from, or the reason the sim would refuse it, and when the treasury cannot pay, the price with the sim's reason (M4-16), and the gap a parallel
 * offset holds, and the buildings it would clear with their residents. Before the first click it shows only the offset, when one
 * caught the cursor. The numbers are also on data attributes, in metres,
 * whole dollars and degrees, for tests.
 */
export function RoadReadout() {
  const hover = useRoadHover((s) => s.hover);
  const cells = offsetCells(hover?.snap);
  if (!hover) return null;
  const { preview, snap } = hover;
  const level = hover.level ?? "ground";
  // The height at the cursor: the end being placed is at the level drawn (M5-08).
  const height = (
    <div className="level" id="road-height" data-level={level} data-height={String(levelHeight(level))}>
      {formatLevelHeight(level)}
    </div>
  );
  const offset = cells !== null && (
    <div className="offset" id="road-offset">
      {formatOffset(cells)}
    </div>
  );
  if (!preview) {
    if (cells === null && level === "ground") return null;
    return (
      <div
        className="road-readout"
        id="road-readout"
        role="status"
        data-snap={snap?.kind ?? "none"}
        data-offset-cells={cells === null ? "" : String(cells)}
        style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
      >
        {level !== "ground" && height}
        {offset}
      </div>
    );
  }
  const ramp = preview.ok ? preview.ramp : null;
  const tunnels = preview.pieces.filter((p) => p.levelA === LEVEL_BORE).length;
  const length = `${preview.length.toFixed(0)} m`;
  const angle = snap?.angle ?? null;
  const clears = preview.ok ? formatClears(preview.clears) : null;
  // The treasury cannot pay (M4-16): the price stays, in the warning colour, with the sim's reason.
  const reason = preview.ok ? preview.refusal : preview.reason;
  return (
    <div
      className={reason === null ? "road-readout" : "road-readout refused"}
      id="road-readout"
      role="status"
      data-ok={String(preview.ok)}
      data-length={String(preview.length)}
      data-cost={String(preview.cost)}
      data-price={String(preview.price)}
      data-refusal={preview.refusal ?? ""}
      data-bridge={String(preview.bridgeLength)}
      data-tunnel={String(preview.tunnelLength)}
      data-type={preview.type.id}
      data-width={String(preview.type.width)}
      data-lane-lines={laneLines(preview.type).join(",")}
      data-cells={String(preview.length / SNAP.cellSize)}
      data-angle={angle === null ? "" : String(angle)}
      data-snap={snap?.kind ?? "none"}
      data-square={String(snap?.square ?? false)}
      data-offset-cells={cells === null ? "" : String(cells)}
      data-clears={String(preview.clears?.ids.length ?? 0)}
      data-residents={String(preview.clears?.residents ?? 0)}
      data-level-from={String(preview.level)}
      data-level-to={String(preview.levelTo)}
      data-ramp-length={ramp ? String(ramp.length) : ""}
      data-ramp-grade={ramp ? String(ramp.grade) : ""}
      data-pair-gap={preview.pair ? String(preview.pair.gap) : ""}
      data-pair-swap={preview.pair ? String(preview.pair.swap) : ""}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">
        {preview.type.name}, {length} · <span id="road-cells">{formatCells(preview.length)}</span>
        {preview.ok && <> · <span id="road-cost">{formatMoneyShort(preview.price)}</span></>}
      </div>
      {preview.pair && (
        <div className="pair" id="road-parallel-readout">
          Parallel roads, {formatGap(preview.pair.gap)} apart{preview.type.oneWay ? (preview.pair.swap ? ", left-hand road forward" : ", keeping right") : ""}
        </div>
      )}
      {(level !== "ground" || preview.level !== preview.levelTo) && height}
      {ramp && (
        <div className="ramp" id="road-ramp">
          Ramp {ramp.length.toFixed(0)} m at {Math.round(ramp.grade * 100)}%
        </div>
      )}
      {angle !== null && (
        <div className="angle" id="road-angle">
          {Math.round(angle)}° to the road{snap?.square ? ", square" : ""}
        </div>
      )}
      {offset}
      {preview.ok && preview.bridgeLength > 0 && (
        <div className="bridge" id="road-bridge">
          {preview.bridges.length === 1 ? "Bridge" : `${preview.bridges.length} bridges`}, {preview.bridgeLength.toFixed(0)} m
        </div>
      )}
      {preview.ok && preview.tunnelLength > 0 && (
        <div className="tunnel" id="road-tunnel">
          {tunnels === 1 ? "Tunnel" : `${tunnels} tunnels`}, {preview.tunnelLength.toFixed(0)} m
        </div>
      )}
      {preview.ok && preview.junctions.length > 0 && (
        <div className="junctions">
          {preview.junctions.length === 1 ? "1 junction" : `${preview.junctions.length} junctions`}
        </div>
      )}
      {clears !== null && (
        <div className="clears" id="road-clears">
          {clears}
        </div>
      )}
      {reason !== null && (
        <div className="reason" id="road-reason">
          {/* The sim's reason names the road tool; drawing with it already, the offer below says the rest. */}
          {preview.interchange && !preview.pair ? "Two highways may not meet at one level." : reason}
        </div>
      )}
      {offersInterchange(preview) && (
        <div className="offer" id="road-make-interchange">
          Click: Make interchange, with ramps in place of the junction
        </div>
      )}
      {preview.interchange && !preview.pair && typeof preview.interchangeWhy === "string" && (
        <div className="reason" id="road-no-interchange">
          No interchange fits here: {preview.interchangeWhy}
        </div>
      )}
    </div>
  );
}
