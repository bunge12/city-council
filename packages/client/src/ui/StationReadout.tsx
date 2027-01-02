import { busStationKind } from "@city-council/sim";
import type { StationPreview } from "../tools/station-tool";
import { formatMoneyShort } from "./format";
import { useStationHover } from "./store";

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/** The station tool's lines: what a click places, its lot, the lines it takes and its upkeep, and why it would be refused, if it would. */
export function stationToolLines(p: StationPreview): { title: string; detail: string; reason: string | null } {
  const kind = busStationKind(p.station);
  const detail = kind ? `${kind.width} × ${kind.depth} lot · room for ${kind.lines} lines · Upkeep ${formatMoneyShort(kind.upkeepPerYear)} a year` : "";
  return { title: `Place a ${p.name.toLowerCase()}`, detail, reason: p.reason ?? p.refusal };
}

/**
 * Next to the cursor while the bus station tool is over a road (M6-24): what
 * a click places and its price, its lot, its lines and its upkeep, and when
 * the sim would refuse it, or the treasury cannot pay, the reason in the
 * warning colour. The figures come from `planPlaceBusStation` on the copy.
 * They are on data attributes too, for tests.
 */
export function StationToolReadout() {
  const hover = useStationHover((s) => s.hover);
  if (!hover) return null;
  const p = hover.preview;
  const { title, detail, reason } = stationToolLines(p);
  return (
    <div
      className={reason === null ? "road-readout" : "road-readout refused"}
      id="station-tool-readout"
      role="status"
      data-station={p.station}
      data-ok={String(p.ok)}
      data-price={String(p.price)}
      data-refusal={p.refusal ?? ""}
      data-reason={p.reason ?? ""}
      data-segment={String(p.payload.segment)}
      data-side={String(p.payload.side)}
      data-place={String(p.payload.place)}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">
        {title} · <span id="station-price">{formatMoneyShort(p.price)}</span>
      </div>
      <div className="detail">{detail}</div>
      {reason !== null && (
        <div className="reason" id="station-reason">
          {reason}
        </div>
      )}
    </div>
  );
}
