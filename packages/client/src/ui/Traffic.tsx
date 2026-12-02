import { ROAD_TYPES } from "@city-council/sim";
import { TRAFFIC_SCALE } from "../render/config";
import { PERIOD_LABELS, trafficRatio, trafficStep } from "../render/traffic-colours";
import { formatDuration } from "../tools/route-tool";
import { useServices, useSim } from "./hooks";
import { setTrafficPeriod, setTrafficSegment, useTrafficHover, useTrafficTrips, useUi } from "./store";
import { placeWhere, summariseTrips, type TripEnd } from "./traffic-trips";

const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/** Whole cars, with thousands marked. */
export function formatCars(cars: number): string {
  return Math.round(cars).toLocaleString("en-US");
}

/** Volume over capacity as a whole percentage. */
export function formatShare(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/** A road type's name as the readouts give it: "Avenue", "One-way road". */
function roadName(type: number): string {
  const id = ROAD_TYPES[type]?.id ?? "road";
  const names: Record<string, string> = { street: "Street", avenue: "Avenue", oneWay: "One-way road", highway: "Highway", highwayRamp: "Highway ramp" };
  return names[id] ?? id;
}

/** The scale's steps with the range of volume over capacity each covers, as the legend lists them. */
export function stepRanges(): { colour: number; label: string; range: string }[] {
  const steps = TRAFFIC_SCALE.steps;
  return steps.map((s, i) => {
    const next = steps[i + 1];
    const range = next ? `${formatShare(s.from)} to ${formatShare(next.from)}` : `${formatShare(s.from)} and over`;
    return { colour: s.colour, label: s.label, range };
  });
}

/**
 * The period picker (issue #482): the four periods of a game day, one
 * button each, the period shown pressed. The choice is the viewer's alone.
 */
function PeriodPicker() {
  const period = useUi((s) => s.trafficPeriod);
  return (
    <div className="period-picker" role="group" aria-label="Period">
      {PERIOD_LABELS.map((label, i) => (
        <button key={label} type="button" id={`traffic-period-${i}`} aria-pressed={period === i} onClick={() => setTrafficPeriod(i)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * The traffic overlay's legend (issue #482): the period picker, and the
 * scale's steps, each road coloured by its volume over its capacity in the
 * period picked. Shown while the overlay is.
 */
export function TrafficLegend() {
  const on = useUi((s) => s.overlay === "traffic");
  const landed = useSim((s) => (s ? s.traffic.from >= 0 : false));
  if (!on) return null;
  return (
    <section className="panel zone-legend traffic-legend" id="traffic-legend" aria-label="Traffic legend">
      <h2>Traffic</h2>
      <PeriodPicker />
      <table>
        <tbody>
          {stepRanges().map((s) => (
            <tr key={s.label} data-step={s.label}>
              <td>
                <span className="swatch" style={{ background: hex(s.colour) }} />
              </td>
              <th scope="row">{s.label}</th>
              <td className="range">{s.range}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        {landed
          ? "Each road's cars in the period over what it can carry. A road in its own colour carries none, or has no figures yet: it is new or changed since the last routing. Click a road to see where its traffic comes from and goes to."
          : "No traffic yet: the city's trips are routed once a game day, and the first routing has not landed."}
      </p>
    </section>
  );
}

/**
 * Next to the cursor over a road while the traffic overlay is on and no
 * tool is: its type, and its cars and capacity in the period picked. The
 * figures are on data attributes too, for tests.
 */
export function TrafficReadout() {
  const hover = useTrafficHover((s) => s.hover);
  if (!hover) return null;
  const period = PERIOD_LABELS[hover.period] ?? "";
  const ratio = hover.volume === null ? null : trafficRatio(hover.volume, hover.capacity);
  return (
    <div
      className="road-readout traffic-readout"
      id="traffic-readout"
      role="status"
      data-segment={String(hover.segment)}
      data-volume={hover.volume === null ? "" : String(hover.volume)}
      data-capacity={String(hover.capacity)}
      data-step={ratio === null ? "" : trafficStep(ratio).label}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">
        {roadName(hover.roadType)}, {period.toLowerCase()}
      </div>
      <div className="detail">
        {hover.volume === null || ratio === null
          ? `No figures yet. Carries up to ${formatCars(hover.capacity)} cars`
          : `${formatCars(hover.volume)} cars of ${formatCars(hover.capacity)} it can carry, ${formatShare(ratio)}: ${trafficStep(ratio).label}`}
      </div>
    </div>
  );
}

/** One side of the panel's breakdown: where the segment's cars come from, or go to. */
function TripEnds({ title, id, ends, total, at, more }: { title: string; id: string; ends: TripEnd[]; total: number; at: { x: number; z: number }; more: number }) {
  const { mirror } = useServices();
  const connectionAt = (k: number) => {
    const state = mirror.state;
    const node = state?.connections[k];
    return state && node !== undefined ? { x: state.roads.nodeX[node] ?? 0, z: state.roads.nodeZ[node] ?? 0 } : null;
  };
  return (
    <div className="trip-ends" id={id}>
      <h3>{title}</h3>
      {ends.length === 0 ? (
        <p className="hint">None.</p>
      ) : (
        <ol>
          {ends.map((e) => (
            <li key={e.place.kind === "zone" ? `z${e.place.zone}` : `c${e.place.connection}`} data-place={e.place.kind === "zone" ? `zone ${e.place.zone}` : `outside ${e.place.connection}`} data-cars={String(e.cars)}>
              <span className="where">{placeWhere(e.place, at.x, at.z, connectionAt)}</span>
              <span className="cars">
                {formatCars(e.cars)} {total > 0 ? `(${formatShare(e.cars / total)})` : ""}
              </span>
            </li>
          ))}
        </ol>
      )}
      {more > 0 && <p className="hint">and {more} more</p>}
    </div>
  );
}

/**
 * The traffic panel (issue #482): opened by clicking a road with the
 * traffic overlay on. Its cars, capacity and time in the period picked, as
 * the overlay colours it, and where its traffic comes from and goes to, by
 * zone, from the sim's `segmentTrips`: the last day's routing of the
 * period, which the colours blend with the days before. The zones listed
 * are marked on the map. Waits while the sim worker answers.
 */
export function TrafficPanel() {
  const { mirror } = useServices();
  const segment = useUi((s) => s.trafficSegment);
  const period = useUi((s) => s.trafficPeriod);
  const trips = useTrafficTrips((s) => s.trips);
  // The copy's traffic and roads: the figures below are read again when either changes.
  useSim((s) => s?.traffic);
  const state = mirror.state;
  if (segment === null || !state) return null;
  const load = mirror.segmentLoad(segment, period);
  const capacity = mirror.trafficCapacity(segment, period);
  const times = mirror.segmentTimes(segment, period);
  const roads = state.roads;
  const a = roads.segA[segment] ?? 0;
  const b = roads.segB[segment] ?? 0;
  const at = { x: ((roads.nodeX[a] ?? 0) + (roads.nodeX[b] ?? 0)) / 2, z: ((roads.nodeZ[a] ?? 0) + (roads.nodeZ[b] ?? 0)) / 2 };
  const periodLabel = PERIOD_LABELS[period] ?? "";
  const current = trips && trips.segment === segment && trips.period === period ? trips : null;
  const summary = current?.status === "done" && current.result.ok ? summariseTrips(current.result) : null;
  const listed = TRAFFIC_SCALE.listed;
  return (
    <section
      className="panel traffic-panel"
      id="traffic-panel"
      aria-label="Road traffic"
      data-segment={String(segment)}
      data-period={String(period)}
      data-status={current?.status ?? "waiting"}
      data-step={load?.step.label ?? ""}
      aria-busy={current?.status !== "done"}
    >
      <header>
        <h2>
          {roadName(roads.segType[segment] ?? 0)} traffic, {periodLabel.toLowerCase()}
        </h2>
        <button type="button" className="close" aria-label="Close the traffic panel" onClick={() => setTrafficSegment(null)}>
          ×
        </button>
      </header>
      <dl className="figures">
        <dt>Cars</dt>
        <dd id="traffic-volume" data-volume={load ? String(load.volume) : ""}>
          {load ? formatCars(load.volume) : "no figures yet"}
        </dd>
        <dt>Can carry</dt>
        <dd id="traffic-capacity" data-capacity={String(capacity)}>
          {formatCars(capacity)}
        </dd>
        <dt>Full</dt>
        <dd id="traffic-share">
          {load ? (
            <>
              <span className="swatch" style={{ background: hex(load.step.colour) }} /> {formatShare(load.ratio)}, {load.step.label}
            </>
          ) : (
            "-"
          )}
        </dd>
        <dt>Time to drive it</dt>
        <dd id="traffic-time" data-time={times ? String(times.time) : ""}>
          {times ? `${formatDuration(times.time)}, ${formatDuration(times.free)} with no traffic` : "-"}
        </dd>
      </dl>
      <p className="hint source">
        Where it comes from and goes to is from the last day's routing of the {periodLabel.toLowerCase()}, with the city's people as they are now. The cars above blend that day with the days
        before, so the two can differ.
      </p>
      {current?.status !== "done" ? (
        <p className="waiting" id="traffic-waiting" role="status">
          Asking the sim which trips use this road…
        </p>
      ) : !current.result.ok ? (
        <p className="hint" id="traffic-refused">
          {current.result.reason === "no assignment has landed yet" ? "No routing has landed yet." : `The sim could not say: ${current.result.reason}.`}
        </p>
      ) : summary ? (
        <>
          <p className="hint" id="traffic-pairs" data-cars={String(summary.cars)} data-pairs={String(summary.pairs)} data-ms={current.ms.toFixed(0)}>
            {formatCars(summary.cars)} cars on {summary.pairs} {summary.pairs === 1 ? "pair" : "pairs"} of zones in that routing
            {summary.freight >= 0.5 ? `, ${formatCars(summary.freight)} of them freight` : ""}.
          </p>
          <div className="legend-marks">
            <span>
              <span className="swatch" style={{ background: hex(TRAFFIC_SCALE.marks.origin) }} /> comes from
            </span>
            <span>
              <span className="swatch" style={{ background: hex(TRAFFIC_SCALE.marks.destination) }} /> goes to
            </span>
            <span>
              <span className="swatch" style={{ background: hex(TRAFFIC_SCALE.marks.both) }} /> both
            </span>
          </div>
          <TripEnds title="Comes from" id="traffic-origins" ends={summary.origins.slice(0, listed)} total={summary.cars} at={at} more={Math.max(0, summary.origins.length - listed)} />
          <TripEnds title="Goes to" id="traffic-destinations" ends={summary.destinations.slice(0, listed)} total={summary.cars} at={at} more={Math.max(0, summary.destinations.length - listed)} />
        </>
      ) : null}
    </section>
  );
}
