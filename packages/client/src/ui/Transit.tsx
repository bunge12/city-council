import { BUS_STATIONS, isStationStop, isStop, type LineState, type StopState } from "@city-council/sim";
import { TRANSIT_LOOK } from "../render/config";
import { PERIOD_LABELS } from "../render/traffic-colours";
import { discRadius, ribbonWidth } from "../render/transit-geometry";
import { formatDuration } from "../tools/route-tool";
import { lineUse, linesCalling } from "../tools/transit-use";
import { useServices, useSim } from "./hooks";
import { IconLabel, OVERLAY_ICONS } from "./icons";
import { formatPeople, fullWaitText, isFull, lineCss, sumOf } from "./line-rows";
import { selectLine, setPanel, setTransitStop, useTransitHover, useUi } from "./store";
import { PeriodPicker, roadName } from "./Traffic";

// The transit overlay's legend, the readout of a line under the pointer and
// the panel of a stop clicked (M6-17, PRD "M6 Public transport: buses"). The
// figures are the last landing's, read from the copy (tools/transit-use.ts).

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

const hex = (n: number): string => `#${n.toString(16).padStart(6, "0")}`;

/** Opens line `id` in the bus line panel. */
export function openLine(id: number): void {
  selectLine(id);
  setPanel("lines", true);
}

/** The overlay's legend: the period picker, and how wide a line and how large a stop is drawn for how many people. */
export function TransitLegend() {
  const on = useUi((s) => s.overlay === "transit");
  const landed = useSim((s) => (s ? s.linePaths.from.some((f) => f >= 0) : false));
  const any = useSim((s) => (s ? s.lines.flags.some((f) => f !== 0) : false));
  if (!on) return null;
  const { ribbon, disc } = TRANSIT_LOOK;
  const over = (n: number, most: number) => `${formatPeople(n)}${n >= most ? "+" : ""}`;
  return (
    <section className="panel zone-legend traffic-legend transit-legend" id="transit-legend" aria-label="Transit legend">
      <h2>
        <IconLabel icon={OVERLAY_ICONS["transit"]} label="Transit" />
      </h2>
      <PeriodPicker />
      <h3>Riders an hour on a line</h3>
      <ul className="transit-samples">
        {ribbon.samples.map((n) => (
          <li key={n}>
            <span className="ribbon-sample" style={{ height: ribbonWidth(n) }} />
            {over(n, ribbon.fullAt)}
          </li>
        ))}
      </ul>
      <h3>People using a stop in a day</h3>
      <ul className="transit-samples">
        {disc.samples.map((n) => (
          <li key={n}>
            <span className="disc-sample" style={{ width: 2 * discRadius(n), height: 2 * discRadius(n), background: hex(disc.fill), borderWidth: disc.rimPx, borderColor: hex(disc.rim) }} />
            {over(n, disc.fullAt)}
          </li>
        ))}
      </ul>
      <p className="hint">{landed ? "Click a line or a stop to read it." : any ? "No riders yet. A new line gets its first within two days." : "No bus lines yet."}</p>
    </section>
  );
}

/** Next to the cursor over a line while the overlay is on: its name and the people riding it there in the period picked. On data attributes too, for tests. */
export function TransitReadout() {
  const hover = useTransitHover((s) => s.hover);
  if (!hover) return null;
  return (
    <div className="road-readout transit-readout" id="transit-readout" role="status" data-line={String(hover.line)} data-hop={String(hover.hop)} data-per-hour={String(hover.perHour)} style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}>
      <div className="what">
        <span className="line-swatch" style={{ background: lineCss(hover.colour) }} />
        {hover.name}
      </div>
      <div className="detail">
        {formatPeople(hover.perHour)} {Math.round(hover.perHour) === 1 ? "rider" : "riders"} an hour here, {(PERIOD_LABELS[hover.period] ?? "").toLowerCase()}
      </div>
    </div>
  );
}

/** One line at the stop: its wait, and how much longer while it is full. */
function StopLine({ id }: { id: number }) {
  const { mirror, lineRoutes } = useServices();
  const state = mirror.state;
  if (!state) return null;
  const landed = lineRoutes.landed(state, id);
  const wait = landed?.wait ?? null;
  const use = lineUse(state, id, landed);
  const full = wait !== null && isFull(use);
  const extra = full ? (use?.load?.extraWait ?? 0) : 0;
  return (
    <li data-line={String(id)} data-wait={wait === null ? undefined : String(wait)} data-extra-wait={String(extra)}>
      <button type="button" className="stop-line" title="Open this line in the bus line panel" onClick={() => openLine(id)}>
        <span className="line-swatch" style={{ background: lineCss(state.lines.colour[id] ?? 0) }} />
        {state.lines.names[id]}
      </button>
      <span className="stop-wait">
        {wait === null ? "wait –" : `wait ${formatDuration(wait)}`}
        {full && <span className="line-full">full, {fullWaitText(extra)} more</span>}
      </span>
    </li>
  );
}

/** The name of the bus station stop `id` belongs to, or null at a kerb (M6-24). */
function stationName(state: { stops: unknown; buildings: { type: ArrayLike<number> } }, id: number): string | null {
  const stops = state.stops as StopState;
  return isStationStop(stops, id) ? (BUS_STATIONS[state.buildings.type[stops.building[id] ?? -1] ?? -1]?.name ?? null) : null;
}

/**
 * A stop's panel, opened by a click on it with the transit overlay on: the
 * people getting on, getting off and, where any do, changing lines there in
 * each period, and each line that calls with its wait.
 */
export function StopPanel() {
  const { mirror, transitUse } = useServices();
  const stop = useUi((s) => s.transitStop);
  const period = useUi((s) => s.trafficPeriod);
  useSim((s) => s?.stops ?? null);
  useSim((s) => s?.lines ?? null);
  useSim((s) => s?.linePaths ?? null);
  useSim((s) => s?.busTrips ?? null);
  useSim((s) => s?.lineCrowds ?? null);
  useSim(() => transitUse.version());
  const state = mirror.state;
  if (stop === null || !state || !isStop(state.stops as StopState, stop)) return null;
  const use = transitUse.stop(state, stop);
  const lines = linesCalling(state.lines as LineState, stop);
  const columns = use ? ([["On", "on", use.on], ["Off", "off", use.off], ...(sumOf(use.change) >= 0.5 ? [["Changing", "change", use.change] as const] : [])] as const) : [];
  return (
    <section className="panel traffic-panel stop-panel" id="stop-panel" aria-label="Bus stop" data-stop={String(stop)}>
      <header>
        <h2>{stationName(state, stop) ?? "Bus stop"}, {roadName(state.roads.segType[state.stops.seg[stop] ?? -1] ?? 0).toLowerCase()}</h2>
        <button type="button" className="close" aria-label="Close the bus stop panel" onClick={() => setTransitStop(null)}>
          ×
        </button>
      </header>
      {use ? (
        <table className="figures" id="stop-use">
          <thead>
            <tr>
              <td />
              {columns.map(([label]) => (
                <th key={label} scope="col">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERIOD_LABELS.map((label, p) => (
              <tr key={label} data-period={String(p)} className={p === period ? "shown" : undefined}>
                <th scope="row">{label}</th>
                {columns.map(([, key, by]) => (
                  <td key={key} data-use={key} data-people={String(by[p] ?? 0)}>{formatPeople(by[p] ?? 0)}</td>
                ))}
              </tr>
            ))}
            <tr data-period="day" className="total">
              <th scope="row">All day</th>
              {columns.map(([, key, by]) => (
                <td key={key} data-use={key} data-people={String(sumOf(by))}>{formatPeople(sumOf(by))}</td>
              ))}
            </tr>
          </tbody>
        </table>
      ) : (
        lines.length > 0 && <p className="hint">No riders counted yet.</p>
      )}
      {lines.length === 0 ? (
        <p className="hint">No bus line stops here yet.</p>
      ) : (
        <ul className="stop-lines" id="stop-panel-lines">
          {lines.map((id) => (
            <StopLine key={id} id={id} />
          ))}
        </ul>
      )}
    </section>
  );
}
