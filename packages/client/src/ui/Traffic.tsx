import { ROAD_TYPES } from "@city-council/sim";
import { TRAFFIC_SCALE } from "../render/config";
import { PERIOD_LABELS, trafficRatio, trafficStep } from "../render/traffic-colours";
import { formatDuration } from "../tools/route-tool";
import { useServices, useSim } from "./hooks";
import { setTrafficPeriod, setTrafficSegment, useTrafficHover, useTrafficRoutes, useTrafficTrips, useUi, type TrafficRoutes } from "./store";
import type { TrafficWay } from "../protocol/traffic-load";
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
          ? "Each road's cars in the period over what it can carry. A road in its own colour carries none, or has no figures yet: it is new or changed since the last routing. Click a road to see where its traffic comes from and goes to, and the routes through it."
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
/** The way of `ways` with the most cars for its capacity, the first on a tie, or null where none has figures: what a readout's data attributes give. */
function fullerWay(ways: readonly TrafficWay[]): (TrafficWay & { volume: number; ratio: number }) | null {
  let best: (TrafficWay & { volume: number; ratio: number }) | null = null;
  for (const w of ways) {
    if (w.volume === null) continue;
    const ratio = trafficRatio(w.volume, w.capacity);
    if (!best || ratio > best.ratio) best = { ...w, volume: w.volume, ratio };
  }
  return best;
}

/**
 * A direction's name in the panel and readout: "Teal way" or "White way",
 * after the colour its routes are drawn in on the map (#621), since the map
 * shows no north to read "northbound" by.
 */
export function wayLabel(dir: number): string {
  const names = TRAFFIC_SCALE.routes.names;
  const name = names[dir] ?? names[0];
  return `${name[0]?.toUpperCase() ?? ""}${name.slice(1)} way`;
}

/** A direction's colour chip, the colour of its routes on the map. */
function WayChip({ dir }: { dir: number }) {
  const colours = TRAFFIC_SCALE.routes.colours;
  return <span className="swatch way-chip" style={{ background: hex(colours[dir] ?? colours[0]) }} />;
}

/** One way's figures as a readout line: "Teal way: 2,100 cars of 1,800 it can carry, 117%: over capacity". */
function wayLine(way: TrafficWay, named: boolean): string {
  const lead = named ? `${wayLabel(way.dir)}: ` : "";
  if (way.volume === null) return `${lead}no figures yet. Carries up to ${formatCars(way.capacity)} cars`;
  const ratio = trafficRatio(way.volume, way.capacity);
  return `${lead}${formatCars(way.volume)} cars of ${formatCars(way.capacity)} it can carry, ${formatShare(ratio)}: ${trafficStep(ratio).label}`;
}

export function TrafficReadout() {
  const hover = useTrafficHover((s) => s.hover);
  if (!hover) return null;
  const period = PERIOD_LABELS[hover.period] ?? "";
  // Each direction on its own line (#568); the data attributes give the fuller one.
  const fuller = fullerWay(hover.ways);
  const named = hover.ways.length > 1;
  return (
    <div
      className="road-readout traffic-readout"
      id="traffic-readout"
      role="status"
      data-segment={String(hover.segment)}
      data-volume={fuller ? String(fuller.volume) : ""}
      data-capacity={String(fuller?.capacity ?? hover.ways[0]?.capacity ?? 0)}
      data-step={fuller ? trafficStep(fuller.ratio).label : ""}
      data-bound={fuller?.bound ?? ""}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">
        {roadName(hover.roadType)}, {period.toLowerCase()}
      </div>
      {hover.ways.map((w) => (
        <div className="detail" key={w.dir} data-dir={String(w.dir)} data-bound={w.bound}>
          {named && <WayChip dir={w.dir} />}{wayLine(w, named)}
        </div>
      ))}
    </div>
  );
}

/** One side of the panel's breakdown: where the segment's cars come from, or go to. */
function TripEnds({ title, kind, ends, total, at, more }: { title: string; kind: string; ends: TripEnd[]; total: number; at: { x: number; z: number }; more: number }) {
  const { mirror } = useServices();
  const connectionAt = (k: number) => {
    const state = mirror.state;
    const node = state?.connections[k];
    return state && node !== undefined ? { x: state.roads.nodeX[node] ?? 0, z: state.roads.nodeZ[node] ?? 0 } : null;
  };
  return (
    <div className={`trip-ends ${kind}`}>
      <h4>{title}</h4>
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
 * What the panel says of the routes through its road drawn on the map
 * (#621): how many, of how many, a swatch for each way's colour, and how
 * many miss the road, or find no route, when routed again on the copy.
 */
function RouteNote({ routes, ways }: { routes: TrafficRoutes; ways: { dir: number; name: string }[] }) {
  return (
    <div
      className="traffic-routes"
      id="traffic-routes"
      data-drawn={String(routes.drawn)}
      data-routable={String(routes.routable)}
      data-astray={String(routes.astray)}
      data-unrouted={String(routes.unrouted)}
    >
      <p className="hint">
        {routes.routable === 0
          ? "No route through this road to draw: its trips stay inside one zone."
          : routes.listed === routes.routable
            ? `The map draws ${routes.listed === 1 ? "the route" : `all ${routes.listed} routes`} through this road, wider for more cars.`
            : `The map draws the ${routes.listed} busiest of the ${routes.routable} routes through this road, up to ${TRAFFIC_SCALE.routes.most} each way, wider for more cars.`}
        {routes.astray > 0 ? ` ${routes.astray} of them ${routes.astray === 1 ? "misses this road, or drives it" : "miss this road, or drive it"} the other way, when routed again now.` : ""}
        {routes.unrouted > 0 ? ` ${routes.unrouted} of them ${routes.unrouted === 1 ? "finds" : "find"} no route at all when routed again now, and ${routes.unrouted === 1 ? "is" : "are"} not drawn.` : ""}
        {routes.astray + routes.unrouted > 0 ? " The roads or the city have changed since that routing, or the routing disagrees with itself." : ""}
      </p>
      {routes.drawn > 0 && (
        <div className="legend-marks">
          {ways.map((w) => (
            <span key={w.dir} data-dir={String(w.dir)}>
              <WayChip dir={w.dir} />{w.name.toLowerCase()} routes
            </span>
          ))}
        </div>
      )}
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
  const routes = useTrafficRoutes((s) => s.routes);
  // The copy's traffic and roads: the figures below are read again when either changes.
  useSim((s) => s?.traffic);
  const state = mirror.state;
  if (segment === null || !state) return null;
  // Each way the road is driven has its own cars, capacity and time (#568): a column each, the fuller leading the panel's data attributes.
  const ways = mirror.segmentWays(segment, period).map((w) => ({ ...w, ratio: w.volume === null ? null : trafficRatio(w.volume, w.capacity), times: mirror.segmentTimes(segment, period, w.dir) }));
  const fuller = fullerWay(ways);
  const wayName = (w: { dir: number }) => (ways.length > 1 ? wayLabel(w.dir) : "One way");
  const roads = state.roads;
  const a = roads.segA[segment] ?? 0;
  const b = roads.segB[segment] ?? 0;
  const at = { x: ((roads.nodeX[a] ?? 0) + (roads.nodeX[b] ?? 0)) / 2, z: ((roads.nodeZ[a] ?? 0) + (roads.nodeZ[b] ?? 0)) / 2 };
  const periodLabel = PERIOD_LABELS[period] ?? "";
  const current = trips && trips.segment === segment && trips.period === period ? trips : null;
  const summary = current?.status === "done" && current.result.ok ? summariseTrips(current.result) : null;
  const listed = TRAFFIC_SCALE.listed;
  const routesNow = current?.status === "done" && routes && routes.segment === segment && routes.period === period && routes.tick === current.tick ? routes : null;
  return (
    <section
      className="panel traffic-panel"
      id="traffic-panel"
      aria-label="Road traffic"
      data-segment={String(segment)}
      data-period={String(period)}
      data-status={current?.status ?? "waiting"}
      data-step={fuller ? trafficStep(fuller.ratio).label : ""}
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
      <table className="figures traffic-ways" id="traffic-ways" data-volume={fuller ? String(fuller.volume) : ""} data-capacity={String(fuller?.capacity ?? ways[0]?.capacity ?? 0)}>
        <thead>
          <tr>
            <td />
            {ways.map((w) => (
              <th key={w.dir} scope="col" data-dir={String(w.dir)}>
                {ways.length > 1 && <WayChip dir={w.dir} />}{wayName(w)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Cars</th>
            {ways.map((w) => (
              <td key={w.dir} className="traffic-volume" data-dir={String(w.dir)} data-volume={w.volume === null ? "" : String(w.volume)}>
                {w.volume === null ? "no figures yet" : formatCars(w.volume)}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">Can carry</th>
            {ways.map((w) => (
              <td key={w.dir} className="traffic-capacity" data-dir={String(w.dir)} data-capacity={String(w.capacity)}>
                {formatCars(w.capacity)}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">Full</th>
            {ways.map((w) => (
              <td key={w.dir} className="traffic-share" data-dir={String(w.dir)} data-step={w.ratio === null ? "" : trafficStep(w.ratio).label}>
                {w.ratio === null ? (
                  "-"
                ) : (
                  <>
                    <span className="swatch" style={{ background: hex(trafficStep(w.ratio).colour) }} /> {formatShare(w.ratio)}, {trafficStep(w.ratio).label}
                  </>
                )}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">Time to drive it</th>
            {ways.map((w) => (
              <td key={w.dir} className="traffic-time" data-dir={String(w.dir)} data-time={w.times ? String(w.times.time) : ""}>
                {w.times ? `${formatDuration(w.times.time)}, ${formatDuration(w.times.free)} free` : "-"}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <p className="hint source">
        Where it comes from and goes to is from the last day's routing of the {periodLabel.toLowerCase()}, each way apart, with the city's people as they are now. The cars above blend that
        day with the days before, so the two can differ.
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
          {routesNow && <RouteNote routes={routesNow} ways={ways.map((w) => ({ dir: w.dir, name: wayName(w) }))} />}
          {/* Each way the road is driven lists its own origins and destinations (#568), in the table's order. */}
          {ways.map((w) => {
            const trips = summary.ways[w.dir];
            if (!trips) return null;
            return (
              <div key={w.dir} className="traffic-way-trips" id={`traffic-trips-${w.dir}`} data-dir={String(w.dir)} data-cars={String(trips.cars)}>
                <h3>
                  {ways.length > 1 && <WayChip dir={w.dir} />}{wayName(w)}, {formatCars(trips.cars)} cars
                </h3>
                <TripEnds title="Comes from" kind="traffic-origins" ends={trips.origins.slice(0, listed)} total={trips.cars} at={at} more={Math.max(0, trips.origins.length - listed)} />
                <TripEnds title="Goes to" kind="traffic-destinations" ends={trips.destinations.slice(0, listed)} total={trips.cars} at={at} more={Math.max(0, trips.destinations.length - listed)} />
              </div>
            );
          })}
        </>
      ) : null}
    </section>
  );
}
