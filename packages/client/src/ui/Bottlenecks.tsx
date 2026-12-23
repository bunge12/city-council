import { useEffect } from "react";
import type { Bottleneck } from "../protocol/bottlenecks";
import { PERIOD_LABELS } from "../render/traffic-colours";
import { useServices, useSim } from "./hooks";
import { pickBottleneck, setBottlenecks, useBottlenecks, useUi, type BottleneckList } from "./store";
import { averageOver, formatShare, roadName } from "./Traffic";

/** A stretch's length: "350 m", or "1.2 km" from a kilometre up. */
export function formatLength(metres: number): string {
  return metres < 1000 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`;
}

/** An entry's line: "Avenue, 700 m eastbound". */
export function entryLine(entry: Bottleneck): string {
  return `${roadName(entry.roadType)}, ${formatLength(entry.length)} ${entry.bound}`;
}

/**
 * Draws the list up from the page's copy and its average for `period`, or
 * null with no copy yet. Off the frame: on a click, never in the draw loop.
 */
function drawUp(mirror: ReturnType<typeof useServices>["mirror"], period: number): BottleneckList | null {
  const state = mirror.state;
  if (!state) return null;
  const start = performance.now();
  const entries = mirror.bottlenecks(period);
  const ms = performance.now() - start;
  let days = 0;
  for (const e of entries) for (const seg of e.segments) days = Math.max(days, mirror.trafficAverage.daysKept(seg, period));
  return { period, tick: state.tick, from: state.traffic.from, days, entries, picked: null, ms };
}

/**
 * The button on the traffic legend that opens the bottleneck list (M5.7-03),
 * or closes it again.
 */
export function BottleneckButton() {
  const { mirror } = useServices();
  const open = useBottlenecks((s) => s.list !== null);
  const period = useUi((s) => s.trafficPeriod);
  return (
    <button
      type="button"
      id="bottlenecks-open"
      className="bottlenecks-open"
      aria-expanded={open}
      aria-controls="bottleneck-list"
      onClick={() => setBottlenecks(open ? null : drawUp(mirror, period))}
    >
      Bottlenecks
    </button>
  );
}

/**
 * The bottleneck list (M5.7-03): the stretches most over capacity in the
 * period the legend shows, by the overlay's average, worst first. As it
 * stood when opened or refreshed: landings do not reorder it under the
 * pointer, but picking another period draws it up again for that period.
 * A click on an entry moves the camera over its stretch and marks it on the
 * map, until another is picked or the list closes.
 */
export function BottleneckList() {
  const { mirror, showPlace } = useServices();
  const list = useBottlenecks((s) => s.list);
  const period = useUi((s) => s.trafficPeriod);
  const landed = useSim((s) => (s ? s.traffic.from >= 0 : false));
  // Another period picked while the list is open: the list is for the period the legend shows.
  useEffect(() => {
    const now = useBottlenecks.getState().list;
    if (now && now.period !== period) setBottlenecks(drawUp(mirror, period));
  }, [period, mirror]);
  if (!list) return null;
  const periodLabel = (PERIOD_LABELS[list.period] ?? "").toLowerCase();
  const pick = (i: number, entry: Bottleneck) => {
    pickBottleneck(i);
    showPlace(entry.centre.x, entry.centre.z, entry.extent);
  };
  return (
    <section
      className="panel bottleneck-list"
      id="bottleneck-list"
      aria-label="Bottlenecks"
      data-period={String(list.period)}
      data-entries={String(list.entries.length)}
      data-tick={String(list.tick)}
      data-ms={list.ms.toFixed(2)}
    >
      <header>
        <h2>Bottlenecks</h2>
        <button type="button" className="refresh" id="bottlenecks-refresh" aria-label="Refresh the bottleneck list" onClick={() => setBottlenecks(drawUp(mirror, period))}>
          Refresh
        </button>
        <button type="button" className="close" aria-label="Close the bottleneck list" onClick={() => setBottlenecks(null)}>
          ×
        </button>
      </header>
      {list.entries.length === 0 ? (
        <p className="hint" id="bottlenecks-empty">
          {landed ? `No road is over capacity in the ${periodLabel}.` : "No traffic yet."}
        </p>
      ) : (
        <>
          <p className="hint" id="bottlenecks-note">
            {PERIOD_LABELS[list.period] ?? ""}, over capacity on average over {averageOver(list.days)}, worst first. Click one to see it.
          </p>
          <ol>
            {list.entries.map((e, i) => (
              <li key={`${e.segments[0]}:${e.dirs[0]}`} data-segments={e.segments.join(",")} data-dir={String(e.dirs[0])} data-bound={e.bound} data-ratio={e.ratio.toFixed(3)} data-length={e.length.toFixed(0)} data-x={e.centre.x.toFixed(0)} data-z={e.centre.z.toFixed(0)}>
                <button type="button" aria-pressed={list.picked === i} onClick={() => pick(i, e)}>
                  <span className="what">{entryLine(e)}</span>
                  <span className="load">{formatShare(e.ratio)}</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
