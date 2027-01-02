import type { StopPreview } from "../tools/stop-tool";
import { formatMoneyShort } from "./format";
import { formatPeople } from "./line-rows";
import { shownRoadType } from "../protocol/road-types-shown";
import { useStopHover, useStopToolHover } from "./store";

/** Offset of a readout from the pointer, CSS pixels. */
const OFFSET = 18;

/** What a stop says of its lines, by name (`linesAt`): its readout and the bulldozer's tag both ask here. */
export function stopLinesText(names: readonly string[]): string {
  return names.length === 0 ? "No bus line stops here yet" : `Lines: ${names.join(", ")}`;
}

/** How many more lines a bus station with `calling` of its `most` can take (M6-24). */
export function stationRoomText(calling: number, most: number): string {
  const more = most - calling;
  return more <= 0 ? `Full: it takes ${most} lines` : `Takes ${more} more ${more === 1 ? "line" : "lines"}`;
}

/** The people using a stop a day, in words (M6-17): "1,240 get on and 1,190 get off a day", and those changing lines there where any do. */
export function stopDayText(day: { on: number; off: number; change: number }): string {
  const text = `${formatPeople(day.on)} get on and ${formatPeople(day.off)} get off a day`;
  return day.change >= 0.5 ? `${text}, ${formatPeople(day.change)} change lines` : text;
}

/** The name of road type `type`, as the tray gives it. */
function roadName(type: number): string {
  return shownRoadType(type)?.name ?? "Road";
}

/** The stop tool's lines: what a click places and its price, the road it goes on and the ways it serves, and why it would be refused, if it would. */
export function stopToolLines(p: StopPreview, road: { type: number; oneWay: boolean } | null): { title: string; detail: string; reason: string | null } {
  const detail = road === null ? "" : p.ok ? `${roadName(road.type)} · ${road.oneWay ? "one direction" : "both directions"}` : roadName(road.type);
  return { title: "Place a bus stop", detail, reason: p.reason ?? p.refusal };
}

/**
 * Next to the cursor while the bus stop tool is over a road (M6-05): the
 * price, the road the stop goes on, and when the sim would refuse it, or
 * the treasury cannot pay, the reason in the warning colour. The figures
 * come from `planPlaceStop` on the copy. They are on data attributes too,
 * for tests.
 */
export function StopToolReadout() {
  const hover = useStopToolHover((s) => s.hover);
  if (!hover) return null;
  const p = hover.preview;
  const { title, detail, reason } = stopToolLines(p, hover.road);
  return (
    <div
      className={reason === null ? "road-readout stop-tool-readout" : "road-readout stop-tool-readout refused"}
      id="stop-tool-readout"
      role="status"
      data-ok={String(p.ok)}
      data-price={String(p.price)}
      data-refusal={p.refusal ?? ""}
      data-reason={p.reason ?? ""}
      data-segment={String(p.seg)}
      data-along={String(p.along)}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">
        {title} · <span id="stop-price">{formatMoneyShort(p.price)}</span>
      </div>
      {detail !== "" && <div className="detail">{detail}</div>}
      {reason !== null && (
        <div className="reason" id="stop-reason">
          {reason}
        </div>
      )}
    </div>
  );
}

/** Next to the cursor over a bus stop while no tool is on (M6-05): the road it serves, which ways, its lines and its riders (M6-17). Over a bus station, its size and how many more lines it can take (M6-24). */
export function StopReadout() {
  const hover = useStopHover((s) => s.hover);
  if (!hover) return null;
  return (
    <div className="road-readout stop-readout" id="stop-readout" role="status" data-stop={String(hover.stop)} data-station={hover.station?.kind ?? ""} data-segment={String(hover.segment)} style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}>
      <div className="what">{hover.station?.name ?? "Bus stop"}</div>
      <div className="detail">
        {hover.station ? (
          <>
            {hover.station.width} × {hover.station.depth} lot · room for {hover.station.most} lines
          </>
        ) : (
          <>
            {roadName(hover.road.type)} · {hover.road.oneWay ? "one direction" : "both directions"}
          </>
        )}
      </div>
      <div className="lines" id="stop-lines">
        {stopLinesText(hover.lines)}
      </div>
      {hover.station && (
        <div className="lines" id="station-room">
          {stationRoomText(hover.lines.length, hover.station.most)}
        </div>
      )}
      {hover.day && (
        <div className="riders" id="stop-riders" data-on={String(hover.day.on)} data-off={String(hover.day.off)} data-change={String(hover.day.change)}>
          {stopDayText(hover.day)}
        </div>
      )}
    </div>
  );
}
