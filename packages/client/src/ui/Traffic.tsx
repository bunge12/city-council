import { CUSTOM_TYPE_BASE, vehiclesOf, type JunctionDelay } from "@city-council/sim";
import { shownRoadType } from "../protocol/road-types-shown";
import { TRAFFIC_SCALE, type TrafficStep } from "../render/config";
import { PERIOD_LABELS, trafficRatio, trafficStep } from "../render/traffic-colours";
import { formatDuration } from "../tools/route-tool";
import { CHOICE_NAMES, mainRoadLine } from "./JunctionToolReadout";
import { useServices, useSim } from "./hooks";
import { setTrafficPeriod, setTrafficSegment, useTrafficHover, useTrafficRoutes, useTrafficTrips, useUi, type TrafficRoutes } from "./store";
import type { TrafficWay } from "../protocol/traffic-load";
import { placeWhere, summariseTrips, type TripEnd } from "./traffic-trips";
import { IconLabel, OVERLAY_ICONS } from "./icons";
import { BottleneckButton } from "./Bottlenecks";

const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/** Whole cars, with thousands marked. */
export function formatCars(cars: number): string {
  return Math.round(cars).toLocaleString("en-US");
}

/** "1 car", "0 cars", "1,900 cars": a whole count and its noun. */
function counted(n: number, noun: string): string {
  return `${formatCars(n)} ${Math.round(n) === 1 ? noun : `${noun}s`}`;
}

/** Whether `trucks` shows as at least one when rounded, so the readouts name trucks apart. */
export function hasTrucks(trucks: number | null): trucks is number {
  return trucks !== null && Math.round(trucks) > 0;
}

/**
 * Cars and trucks apart (M5.7-08): "1,900 cars, 100 trucks". Just the cars
 * where no truck rounds to one: "2,100 cars". Artur asked on PR 980 for the
 * cars' worth to stay out of it.
 */
export function carsAndTrucks(volume: number, trucks: number | null, when = ""): string {
  const at = when === "" ? "" : ` ${when}`;
  if (!hasTrucks(trucks)) return `${formatCars(volume)} cars${at}`;
  const cars = vehiclesOf(volume, trucks) - trucks;
  return `${counted(cars, "car")}, ${counted(trucks, "truck")}${at}`;
}

/** Volume over capacity as a whole percentage. */
export function formatShare(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/** A road type's name as the readouts give it: "Avenue", "One-way road". */
export function roadName(type: number): string {
  const shown = shownRoadType(type);
  // A custom type (#817) goes by the name its player gave it.
  if (shown && shown.index >= CUSTOM_TYPE_BASE) return shown.name;
  const id = shown?.id ?? "road";
  const names: Record<string, string> = { street: "Street", avenue: "Avenue", oneWay: "One-way road", highway: "Highway", highwayRamp: "Highway ramp" };
  // The types added in M5.6-04 read as their balance data names them.
  return names[id] ?? shown?.name ?? id;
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

/** The legend's swatch for a way the jams ahead slow (M5.7-12): stripes of `TRAFFIC_SCALE.spill.colour` over the busy step's colour, as the overlay draws them. */
function spillStripes(): string {
  const under = hex(TRAFFIC_SCALE.steps[1]?.colour ?? 0);
  const stripe = hex(TRAFFIC_SCALE.spill.colour);
  return `repeating-linear-gradient(135deg, ${stripe} 0 3px, ${under} 3px 7px)`;
}

/**
 * The period picker (issue #482): the four periods of a game day, one
 * button each, the period shown pressed. The choice is the viewer's alone.
 */
export function PeriodPicker() {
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
      <h2><IconLabel icon={OVERLAY_ICONS["traffic"]} label="Traffic" /></h2>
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
          <tr data-step="spill">
            <td>
              <span className="swatch spill-swatch" style={{ background: spillStripes() }} />
            </td>
            <th scope="row">{TRAFFIC_SCALE.spill.label}</th>
            <td className="range">slowed by a road over capacity ahead</td>
          </tr>
        </tbody>
      </table>
      <p className="hint">
        {landed
          ? "Click a road to see where its traffic comes from and goes to."
          : "No traffic yet."}
      </p>
      <BottleneckButton />
    </section>
  );
}

/**
 * Next to the cursor over a road while the traffic overlay is on and no
 * tool is: its type, and its cars and capacity in the period picked. The
 * figures are on data attributes too, for tests.
 */
/**
 * The way of `ways` with the most cars for its capacity on average, the
 * first on a tie, or null where none has figures: what a readout's data
 * attributes give. `volume` is today's, `step` the one the overlay shows.
 */
function fullerWay<W extends TrafficWay>(ways: readonly W[]): (W & { volume: number; average: number; step: TrafficStep; ratio: number }) | null {
  let best: (W & { volume: number; average: number; step: TrafficStep; ratio: number }) | null = null;
  for (const w of ways) {
    if (w.volume === null || w.average === null || w.step === null) continue;
    const ratio = trafficRatio(w.average, w.capacity);
    if (!best || ratio > best.ratio) best = { ...w, volume: w.volume, average: w.average, step: w.step, ratio };
  }
  return best;
}

/** "the last 5 days", or "today" while the page has seen only one. */
export function averageOver(days: number): string {
  return days > 1 ? `the last ${days} days` : "today";
}

/**
 * A direction's name in the panel and readout: "Teal way" or "White way",
 * after the colour its routes are drawn in on the map (#621), so a
 * way is matched by eye, without turning "northbound" by the compass.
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

/**
 * One way's figures as the readout gives them, in two lines so the readout
 * stays narrow: "Teal way: 2,100 cars today, 1,950 on average over the last
 * 5 days" and "of 1,800 it can carry, 108%: over capacity". The share and
 * step are the average's, as the overlay colours the road (M5.7-02). On a
 * road with trucks the cars and trucks are said apart (M5.7-08): "Teal way:
 * 1,900 cars, 100 trucks today, 2,050 on average over the last 5 days". The
 * average and the share are the road's cars' worth, a truck as two cars.
 * A way the jams ahead slow by `TRAFFIC_SCALE.spill.least` or more says by
 * how much, after its step (M5.7-12): "of 1,800 it can carry, 70%: busy,
 * and the jam ahead adds 25 s".
 */
export function wayLines(way: TrafficWay, named: boolean): [string, string] {
  const lead = named ? `${wayLabel(way.dir)}: ` : "";
  if (way.volume === null) return [`${lead}no figures yet`, `carries up to ${formatCars(way.capacity)} cars`];
  const average = way.average ?? way.volume;
  const ratio = trafficRatio(average, way.capacity);
  const label = (way.step ?? trafficStep(ratio)).label;
  const today = carsAndTrucks(way.volume, way.trucks, "today");
  const cars = way.days <= 1 ? today : `${today}, ${formatCars(average)} on average over ${averageOver(way.days)}`;
  return [`${lead}${cars}`, `of ${formatCars(way.capacity)} it can carry, ${formatShare(ratio)}: ${label}${jamAhead(way.spill)}`];
}

/** ", and the jam ahead adds 25 s" for a way the jams ahead slow by `TRAFFIC_SCALE.spill.least` seconds or more (M5.7-12), and nothing otherwise. */
export function jamAhead(spill: number | null | undefined): string {
  return spill != null && spill >= TRAFFIC_SCALE.spill.least ? `, and the jam ahead adds ${formatDuration(spill)}` : "";
}

/** A junction type's name as the readout gives it. */
const JUNCTION_NAMES: Record<JunctionDelay["type"], string> = { merge: "Merge", ...CHOICE_NAMES, roundabout: "Roundabout" };

/** A junction's delay as the readout gives it (M5.7-11), in plain words (Artur on PR 1000). */
export function junctionLine(delay: JunctionDelay): string {
  if (delay.type === "mainRoad") return mainRoadLine(delay.seconds);
  return `Adds ${Math.round(delay.seconds)} seconds to each trip through it`;
}

export function TrafficReadout() {
  const hover = useTrafficHover((s) => s.hover);
  if (!hover) return null;
  const period = PERIOD_LABELS[hover.period] ?? "";
  if (hover.junction) return <JunctionReadout x={hover.x} y={hover.y} node={hover.junction.node} delay={hover.junction.delay} period={period} />;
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
      data-trucks={fuller ? String(fuller.trucks ?? 0) : ""}
      data-average={fuller ? String(fuller.average) : ""}
      data-days={fuller ? String(fuller.days) : ""}
      data-capacity={String(fuller?.capacity ?? hover.ways[0]?.capacity ?? 0)}
      data-step={fuller ? fuller.step.label : ""}
      data-bound={fuller?.bound ?? ""}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">
        {roadName(hover.roadType)}, {period.toLowerCase()}
      </div>
      {hover.ways.map((w) => (
        <div className="detail" key={w.dir} data-dir={String(w.dir)} data-bound={w.bound} data-spill={w.spill === null ? "" : String(w.spill)}>
          <div>
            {named && <WayChip dir={w.dir} />}
            {wayLines(w, named)[0]}
          </div>
          <div className="way-load">{wayLines(w, named)[1]}</div>
        </div>
      ))}
    </div>
  );
}

/** The junction near the pointer while the traffic overlay is on (M5.7-11): its delay in the period shown, as the next day's routing prices it. */
function JunctionReadout({ x, y, node, delay, period }: { x: number; y: number; node: number; delay: JunctionDelay; period: string }) {

  return (
    <div
      className="road-readout traffic-readout"
      id="traffic-readout"
      role="status"
      data-junction={String(node)}
      data-junction-type={delay.type}
      data-seconds={String(delay.seconds)}
      data-flat={String(delay.flat)}
      data-factor={String(delay.factor)}
      style={{ left: x + OFFSET, top: y + OFFSET }}
    >
      <div className="what">
        {JUNCTION_NAMES[delay.type]}, {period.toLowerCase()}
      </div>
      <div className="detail">{junctionLine(delay)}</div>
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
 * The key to the routes through its road drawn on the map (#621): a swatch
 * for each way's colour. How many are drawn, of how many, and how many miss
 * the road or find no route when routed again on the copy, are on data
 * attributes, for tests.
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
 * traffic overlay on. Its cars today and on average over the last few game
 * days (M5.7-02), capacity and time in the period picked, the share full by
 * the average as the overlay colours it, and where its traffic comes from and goes to, by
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
  const ways = mirror.segmentWays(segment, period).map((w) => ({ ...w, ratio: w.average === null ? null : trafficRatio(w.average, w.capacity), times: mirror.segmentTimes(segment, period, w.dir) }));
  const days = Math.max(1, ...ways.map((w) => w.days));
  // Trucks on either way: their row shows, and the cars row counts cars alone (M5.7-08).
  const trucked = ways.some((w) => hasTrucks(w.trucks));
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
      data-step={fuller ? fuller.step.label : ""}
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
            <th scope="row">Cars today</th>
            {ways.map((w) => (
              <td key={w.dir} className="traffic-volume" data-dir={String(w.dir)} data-volume={w.volume === null ? "" : String(w.volume)}>
                {w.volume === null ? "no figures yet" : formatCars(trucked ? vehiclesOf(w.volume, w.trucks ?? 0) - (w.trucks ?? 0) : w.volume)}
              </td>
            ))}
          </tr>
          {trucked && (
            <tr>
              <th scope="row">Trucks today</th>
              {ways.map((w) => (
                <td key={w.dir} className="traffic-trucks" data-dir={String(w.dir)} data-trucks={w.trucks === null ? "" : String(w.trucks)}>
                  {w.volume === null || w.trucks === null ? "-" : formatCars(w.trucks)}
                </td>
              ))}
            </tr>
          )}
          <tr>
            <th scope="row">On average, {averageOver(days)}</th>
            {ways.map((w) => (
              <td key={w.dir} className="traffic-average" data-dir={String(w.dir)} data-average={w.average === null ? "" : String(w.average)} data-days={String(w.days)}>
                {w.average === null ? "-" : formatCars(w.average)}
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
            <th scope="row">Full on average</th>
            {ways.map((w) => (
              <td key={w.dir} className="traffic-share" data-dir={String(w.dir)} data-step={w.step === null ? "" : w.step.label}>
                {w.ratio === null || w.step === null ? (
                  "-"
                ) : (
                  <>
                    <span className="swatch" style={{ background: hex(w.step.colour) }} /> {formatShare(w.ratio)}, {w.step.label}
                  </>
                )}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">Time to drive it</th>
            {ways.map((w) => (
              <td key={w.dir} className="traffic-time" data-dir={String(w.dir)} data-time={w.times ? String(w.times.time) : ""} data-spill={w.spill === null ? "" : String(w.spill)}>
                {w.times ? `${formatDuration(w.times.time + (w.spill ?? 0))}, ${formatDuration(w.times.free)} free${jamAhead(w.spill)}` : "-"}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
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
          <div className="legend-marks" id="traffic-pairs" data-cars={String(summary.cars)} data-pairs={String(summary.pairs)} data-ms={current.ms.toFixed(0)}>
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
              <div key={w.dir} className="traffic-way-trips" id={`traffic-trips-${w.dir}`} data-dir={String(w.dir)} data-cars={String(trips.cars)} data-trucks={String(trips.trucks)}>
                <h3>
                  {ways.length > 1 && <WayChip dir={w.dir} />}{wayName(w)}, {carsAndTrucks(trips.cars, trips.trucks)}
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
