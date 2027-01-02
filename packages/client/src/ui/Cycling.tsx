import type { BikeLane } from "@city-council/sim";
import { CYCLING_SCALE } from "../render/config";
import { cyclingPlace } from "../render/cell-geometry";
import { useSim } from "./hooks";
import { IconLabel, OVERLAY_ICONS } from "./icons";
import { useCyclingHover, useUi } from "./store";
import { roadName } from "./Traffic";

const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/** A scale tick as the legend writes it: 1, 10, 100, 1k, 10k. */
const tick = (trips: number) => (trips >= 1000 ? `${trips / 1000}k` : String(trips));

/** Bike trips a day in words: whole trips, "none" for none, and "under 1" for a part of one. */
export function formatBikeTrips(trips: number): string {
  if (trips <= 0) return "none";
  return trips < 1 ? "under 1" : Math.round(trips).toLocaleString("en-US");
}

/** What a road's bike lanes are, by direction: "Protected bike lanes both ways", "Painted bike lane one way only", "No bike lane". */
export function bikeLaneLine(lanes: readonly BikeLane[]): string {
  const [a = "none", b] = lanes;
  const named = (lane: BikeLane) => (lane === "protected" ? "Protected" : "Painted");
  if (b === undefined) return a === "none" ? "No bike lane" : `${named(a)} bike lane`;
  if (a === "none" && b === "none") return "No bike lane";
  if (a === b) return `${named(a)} bike lanes both ways`;
  if (a === "none" || b === "none") return `${named(a === "none" ? b : a)} bike lane one way only`;
  return "Protected bike lane one way, painted the other";
}

/**
 * The cycling overlay's legend (M6-16): its sequential scale as a bar with
 * the bike trips a day under it, and the two colours a road with a bike
 * lane takes. The colours come from `CYCLING_SCALE`, as the overlay's do.
 * Shown while the overlay is.
 */
export function CyclingLegend() {
  const on = useUi((s) => s.overlay === "cycling");
  const landed = useSim((s) => (s ? s.bikeTrips.from >= 0 : false));
  if (!on) return null;
  const stops = CYCLING_SCALE.stops;
  const first = stops[0];
  const last = stops[stops.length - 1];
  const at = (trips: number) => `${cyclingPlace(trips) * 100}%`;
  return (
    <section className="panel zone-legend land-value-legend cycling-legend" id="cycling-legend" aria-label="Cycling legend">
      <h2><IconLabel icon={OVERLAY_ICONS["cycling"]} label="Bike trips a day" /></h2>
      <div
        className="scale"
        role="img"
        aria-label={`From ${hex(first?.colour ?? 0)}, ${first?.trips} trip, to ${hex(last?.colour ?? 0)}, ${last?.trips.toLocaleString("en-US")} trips or more`}
        style={{ background: `linear-gradient(to right, ${stops.map((s) => `${hex(s.colour)} ${at(s.trips)}`).join(", ")})` }}
      />
      <div className="ticks">
        {stops.map((s) => (
          <span key={s.trips} style={{ left: at(s.trips) }}>
            {tick(s.trips)}
          </span>
        ))}
      </div>
      <ul className="keys">
        <li><span className="swatch" style={{ background: hex(CYCLING_SCALE.none) }} /> No bike trips</li>
        <li><span className="swatch" style={{ background: hex(CYCLING_SCALE.lanes.painted) }} /> Road with a painted bike lane</li>
        <li><span className="swatch" style={{ background: hex(CYCLING_SCALE.lanes.protected) }} /> Road with a protected bike lane</li>
      </ul>
      <p className="hint">
        {landed
          ? "Each 250 m square is coloured by the bike trips that start or end in it. A road that keeps its own colour has no bike lane. Point at a road or a coloured square to read it."
          : "No trips worked out yet."}
      </p>
    </section>
  );
}

/**
 * Next to the cursor while the cycling overlay is on and no tool is: the
 * bike trips a day from and to the traffic zone under it, and over a road
 * its bike lanes. The figures are on data attributes too, for tests.
 */
export function CyclingReadout() {
  const hover = useCyclingHover((s) => s.hover);
  if (!hover) return null;
  const { from, to, road } = hover;
  return (
    <div
      className="road-readout land-value-readout cycling-readout"
      id="cycling-readout"
      role="status"
      data-from={String(from)}
      data-to={String(to)}
      data-segment={road ? String(road.segment) : ""}
      data-lanes={road ? road.lanes.join(" ") : ""}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      {road && (
        <>
          <div className="what">{roadName(road.type)}</div>
          <div className="detail">{bikeLaneLine(road.lanes)}</div>
        </>
      )}
      <div className={road ? "detail" : "what"}>This 250 m square, bike trips a day</div>
      <div className="detail">
        From here <strong>{formatBikeTrips(from)}</strong> · to here <strong>{formatBikeTrips(to)}</strong>
      </div>
    </div>
  );
}
