import { useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { STAT_TOTALS, TIME_BALANCE, YEAR_COUNTS, gameDate, tradeSample, type YearCount } from "@city-council/sim";
import { useSim, type MirrorState } from "./hooks";
import { MODE_ENTRIES, MODE_SHARE, busRidersADay, cityModeTrips, modeMonths, modePath, shareText, spread } from "./mode-share";
import { STAT_GROUPS, STAT_RANGES, STAT_SERIES, axisNumber, lastSamples, moneyTicks, monthShort, newestMonth, niceTicks, rangeMonths, sampleDate, seriesById, steppedTick, type StatRange, type StatSeries } from "./stat-series";
import { setStatsRange, setStatsSeries, toggleStats, usePanelOrder, useUi } from "./store";

// The statistics panel (issue M3-16, PRD "City statistics"): a graph of one
// series' monthly history over 1, 10 or 100 game years, the breakdowns
// from the running totals, and the year's births, deaths, arrivals and
// departures. Read from the mirror; it sends nothing. One graph holds four
// lines and not one: how the city travels (M6-19), each mode's share of the
// trips.

const YEAR_LABELS: Record<YearCount, string> = { births: "Births", deaths: "Deaths", arrivals: "Arrivals", departures: "Departures" };

/** The graph's size in SVG units; it scales to the panel's width. */
const W = 336;
const H = 168;
const PAD = { left: 40, right: 44, top: 10, bottom: 20 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;
/** Months between the x axis's ticks, by range. */
const TICK_MONTHS: Record<StatRange, number> = { 1: 3, 10: 24, 100: 240 };
const RANGE_LABELS: Record<StatRange, string> = { 1: "1 year", 10: "10 years", 100: "100 years" };

/**
 * A key that changes whenever anything the panel shows does: the totals,
 * the year's counts and the history's write position. Cheap to build on
 * every update, and a string, so `useSim` re-renders only on a change.
 */
function statsKey(s: MirrorState): string {
  if (!s) return "";
  const st = s.stats;
  const parts: number[] = [st.next, st.history["population"]?.length ?? 0, newestMonth(s.tick)];
  for (const name of STAT_TOTALS) parts.push(st.totals[name] ?? 0);
  for (const what of YEAR_COUNTS) parts.push(st.year[what], st.lastYear[what]);
  // The money series' values now (M4-15): the treasury moves daily, and the month closed last on each close.
  parts.push(s.budget.treasury, s.budget.opening);
  // The trade series' values now (M5.7-17): the last daily balance's.
  const trade = tradeSample(s.traffic.tradeTotals);
  parts.push(trade.materialsImported, trade.goodsImported);
  // The trips by mode and the bus riders (M6-19): the last landing's.
  parts.push(...(cityModeTrips(s.traffic.modeTrips)?.byMode ?? []), busRidersADay(s.linePaths));
  return parts.join(",");
}

interface Axes {
  /** Samples drawn. */
  n: number;
  /** Month number of the newest sample. */
  newest: number;
  xOf(k: number): number;
  yOf(v: number): number;
  yTicks: number[];
  xTicks: { x: number; label: string }[];
}

interface Plot extends Axes {
  samples: number[];
  path: string;
}

/** The axes for `n` samples between `yTicks`' ends, newest at the right edge of a window `months` long, or as long as the city is old. */
function axesOf(n: number, newest: number, months: number, range: StatRange, yTicks: number[]): Axes {
  // The window never reaches back before the city's first month, so a young city fills the width.
  const span = Math.max(n, Math.min(months, newest + 1));
  const slots = Math.max(1, span - 1);
  // Sample k is (n - 1 - k) months before the newest, which sits on the right edge.
  const xOf = (k: number) => PAD.left + PLOT_W * (1 - (n - 1 - k) / slots);
  const bottom = yTicks[0] ?? 0;
  const top = yTicks.at(-1) ?? 1;
  const yOf = (v: number) => PAD.top + PLOT_H * (1 - (v - bottom) / (top - bottom || 1));
  const step = TICK_MONTHS[range];
  const first = newest - (span - 1);
  const xTicks: { x: number; label: string }[] = [];
  for (let m = Math.ceil(Math.max(0, first) / step) * step; m <= newest; m += step) {
    const x = PAD.left + PLOT_W * (1 - (newest - m) / slots);
    xTicks.push({ x, label: m % 12 === 0 ? `Year ${m / 12 + TIME_BALANCE.firstYear}` : monthShort(m) });
  }
  return { n, newest, xOf, yOf, yTicks, xTicks };
}

/** The line and axes for `samples`. */
function plotOf(samples: number[], newest: number, months: number, range: StatRange, axisTop = 0): Plot {
  const n = samples.length;
  const max = samples.reduce((m, v) => (v > m ? v : m), axisTop);
  const min = samples.reduce((m, v) => (v < m ? v : m), 0);
  // A count never falls below zero; money can, as an overdrawn treasury does (M4-15).
  const axes = axesOf(n, newest, months, range, min < 0 ? moneyTicks(min, max) : niceTicks(max));
  let path = "";
  for (let k = 0; k < n; k++) path += `${k === 0 ? "M" : "L"}${axes.xOf(k).toFixed(1)},${axes.yOf(samples[k] ?? 0).toFixed(1)}`;
  return { ...axes, samples, path };
}

/** The axes' lines and labels. */
function AxisMarks({ axes, label }: { axes: Axes; label(v: number): string }) {
  return (
    <>
      {axes.yTicks.map((v) => (
        <g key={v} className="stats-grid">
          <line x1={PAD.left} x2={PAD.left + PLOT_W} y1={axes.yOf(v)} y2={axes.yOf(v)} />
          <text x={PAD.left - 4} y={axes.yOf(v)} dy="0.32em" textAnchor="end">{label(v)}</text>
        </g>
      ))}
      {axes.xTicks.map((t) => (
        <text key={t.x} className="stats-axis" x={t.x} y={H - 6} textAnchor="middle">{t.label}</text>
      ))}
    </>
  );
}

/** The month under the pointer, the nearest sample's, and the area that catches the pointer. */
function useHover(plot: Axes): { at: number | null; hit: ReactNode } {
  const [hover, setHover] = useState<number | null>(null);
  const n = plot.n;
  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!box || n === 0) return;
    const x = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    for (let k = 1; k < n; k++) if (Math.abs(plot.xOf(k) - x) < Math.abs(plot.xOf(best) - x)) best = k;
    setHover(best);
  };
  const hit = <rect className="stats-hit" x={PAD.left} y={0} width={PLOT_W} height={H} onPointerMove={onMove} onPointerLeave={() => setHover(null)} />;
  return { at: hover !== null && hover < n ? hover : null, hit };
}

/** What the crosshair's month says, beside it. */
function GraphTooltip({ plot, at, children }: { plot: Axes; at: number; children: ReactNode }) {
  return (
    <div
      className="stats-tooltip"
      id="stats-tooltip"
      role="status"
      style={{ left: `${(plot.xOf(at) / W) * 100}%`, transform: plot.xOf(at) > W / 2 ? "translateX(-100%)" : undefined }}
    >
      <span className="stats-tooltip-date">{sampleDate(plot.newest - (plot.n - 1 - at))}:</span>{" "}
      {children}
    </div>
  );
}

/** The graph of one series. A crosshair and a tooltip follow the pointer to the nearest month. */
function Graph({ series, plot }: { series: StatSeries; plot: Plot }) {
  const { at, hit } = useHover(plot);
  const n = plot.n;
  const last = plot.samples[n - 1];
  const atValue = at !== null ? (plot.samples[at] ?? 0) : null;
  return (
    <div className="stats-graph-wrap">
      <svg
        id="stats-graph"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={n === 0 ? `${series.label}: no history yet` : `${series.label} by month, ${n} months, ${series.format(last ?? 0)} now`}
        data-series={series.id}
        data-samples={n}
      >
        <AxisMarks axes={plot} label={series.short ?? axisNumber} />
        {n > 0 && <path id="stats-line" d={plot.path} stroke={series.color} />}
        {n > 0 && last !== undefined && (
          <>
            <circle className="stats-dot" cx={plot.xOf(n - 1)} cy={plot.yOf(last)} r={4} fill={series.color} />
            <text className="stats-end" x={plot.xOf(n - 1) + 7} y={plot.yOf(last)} dy="0.32em">{series.short ? series.short(last) : axisNumber(last)}</text>
          </>
        )}
        {at !== null && atValue !== null && (
          <g className="stats-cross">
            <line x1={plot.xOf(at)} x2={plot.xOf(at)} y1={PAD.top} y2={PAD.top + PLOT_H} />
            <circle className="stats-dot" cx={plot.xOf(at)} cy={plot.yOf(atValue)} r={4} fill={series.color} />
          </g>
        )}
        {hit}
      </svg>
      {n === 0 && <p className="hint stats-empty">No history yet. The first sample is taken as the clock starts.</p>}
      {at !== null && atValue !== null && (
        <GraphTooltip plot={plot} at={at}>
          <span><span className="stats-key" style={{ background: series.color }} />{series.format(atValue)}</span>
        </GraphTooltip>
      )}
    </div>
  );
}

interface ModePlot extends Axes {
  months: (number[] | null)[];
  /** One line a mode, in `MODE_ENTRIES` order. */
  paths: string[];
}

/** A share's axis runs to 100%, in thousandths. */
const SHARE_TICKS = [0, 250, 500, 750, 1000];
/** Least distance between two names at the lines' ends, in SVG units. */
const NAME_GAP = 12;

function modePlotOf(months: (number[] | null)[], newest: number, window: number, range: StatRange): ModePlot {
  const axes = axesOf(months.length, newest, window, range, SHARE_TICKS);
  return { ...axes, months, paths: MODE_ENTRIES.map((_, m) => modePath(months, m, axes.xOf, axes.yOf)) };
}

/** How the city travels (M6-19): each mode's share of the trips by month, from the first month that counted any. */
function ModeGraph({ plot }: { plot: ModePlot }) {
  const { at, hit } = useHover(plot);
  const { n, months } = plot;
  const counted = months.filter((m) => m !== null).length;
  const last = months[n - 1] ?? null;
  const shares = at !== null ? (months[at] ?? null) : null;
  const names = last ? spread(last.map(plot.yOf), NAME_GAP, PAD.top, PAD.top + PLOT_H) : [];
  return (
    <div className="stats-graph-wrap">
      <svg
        id="stats-graph"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={last ? `How people travel by month, ${counted} months, ${MODE_ENTRIES.map((e, m) => `${e.label.toLowerCase()} ${shareText(last[m] ?? 0, 1000)}`).join(", ")} now` : "How people travel: no trips this month"}
        data-series={MODE_SHARE}
        data-samples={n}
        data-counted={counted}
      >
        <AxisMarks axes={plot} label={(v) => `${v / 10}%`} />
        {MODE_ENTRIES.map((e, m) => (
          <path key={e.mode} id={`stats-line-${e.mode}`} className="stats-mode-line" d={plot.paths[m]} stroke={e.color} />
        ))}
        {last && MODE_ENTRIES.map((e, m) => (
          <g key={e.mode}>
            <circle className="stats-dot" cx={plot.xOf(n - 1)} cy={plot.yOf(last[m] ?? 0)} r={4} fill={e.color} />
            <text className="stats-end" x={plot.xOf(n - 1) + 8} y={names[m]} dy="0.32em">{e.short}</text>
          </g>
        ))}
        {at !== null && shares && (
          <g className="stats-cross">
            <line x1={plot.xOf(at)} x2={plot.xOf(at)} y1={PAD.top} y2={PAD.top + PLOT_H} />
            {MODE_ENTRIES.map((e, m) => <circle key={e.mode} className="stats-dot" cx={plot.xOf(at)} cy={plot.yOf(shares[m] ?? 0)} r={4} fill={e.color} />)}
          </g>
        )}
        {hit}
      </svg>
      {counted === 0 && <p className="hint stats-empty">No history yet. Each month&apos;s trips are added on its first day.</p>}
      {at !== null && shares && (
        <GraphTooltip plot={plot} at={at}>
          {MODE_ENTRIES.map((e, m) => (
            <span key={e.mode}><span className="stats-key" style={{ background: e.color }} />{e.label} {shareText(shares[m] ?? 0, 1000)}</span>
          ))}
        </GraphTooltip>
      )}
    </div>
  );
}

/** The graph's legend, each mode with its share now. */
function ModeLegend({ s }: { s: NonNullable<MirrorState> }) {
  const trips = cityModeTrips(s.traffic.modeTrips);
  return (
    <ul className="stats-modes" id="stats-modes">
      {MODE_ENTRIES.map((e, m) => (
        <li key={e.mode}>
          <span className="stats-key" style={{ background: e.color }} />
          {e.label} <strong>{trips ? shareText(trips.byMode[m] ?? 0, trips.all) : "–"}</strong>
        </li>
      ))}
    </ul>
  );
}

/** A day's trips by each mode, at the last count, and the bus riders. Any of the four puts the graph up. */
function ModeFigures({ s, plotted }: { s: NonNullable<MirrorState>; plotted: boolean }) {
  const trips = cityModeTrips(s.traffic.modeTrips);
  const whole = (v: number) => Math.round(v).toLocaleString("en-US");
  const riders = busRidersADay(s.linePaths);
  return (
    <section className="stats-group" aria-label="How people travel">
      <h3>How people travel</h3>
      <dl>
        {MODE_ENTRIES.map((e, m) => (
          <div key={e.mode} className="stats-row">
            <dt><span className="stats-key" style={{ background: e.color }} />{e.label}</dt>
            <dd>
              <button type="button" id={`stat-trips-${e.mode}`} className="stat-pick" aria-pressed={plotted} title="Graph each way to travel's share over time" onClick={() => setStatsSeries(MODE_SHARE)}>
                {trips ? `${whole(trips.byMode[m] ?? 0)} ${Math.round(trips.byMode[m] ?? 0) === 1 ? "trip" : "trips"} a day` : "–"}
              </button>
            </dd>
          </div>
        ))}
        <div className="stats-row">
          <dt>All trips</dt>
          <dd id="stats-trips-all" className="stat-plain">{trips ? `${whole(trips.all)} a day` : "–"}</dd>
        </div>
        <div className="stats-row" title="People boarding a bus. Someone who changes lines counts on each.">
          <dt>Bus riders</dt>
          <dd id="stats-bus-riders" className="stat-plain">{trips ? `${whole(riders)} a day` : "–"}</dd>
        </div>
      </dl>
    </section>
  );
}

/** A breakdown's value as a button that puts its series on the graph. */
function Pick({ series, value, plotted }: { series: StatSeries; value: number; plotted: boolean }) {
  return (
    <button
      type="button"
      id={`stat-${series.id}`}
      className="stat-pick"
      aria-pressed={plotted}
      title={`Graph ${series.label.toLowerCase()} over time`}
      onClick={() => setStatsSeries(series.id)}
    >
      {series.short ? series.short(value) : value.toLocaleString("en-US")}
    </button>
  );
}

/** The groups of `STAT_GROUPS`, how people travel after the traffic. */
function Breakdowns({ s, plotted }: { s: NonNullable<MirrorState>; plotted: string }) {
  const source = { stats: s.stats, budget: s.budget, tradeTotals: s.traffic.tradeTotals };
  return (
    <>
      {STAT_GROUPS.map((group) => [
        <section key={group} className="stats-group" aria-label={group}>
          <h3>{group}</h3>
          <dl>
            {STAT_SERIES.filter((series) => series.group === group).map((series) => (
              <div key={series.id} className="stats-row">
                <dt>{series.label}</dt>
                <dd>
                  <Pick series={series} value={series.now(source)} plotted={plotted === series.id} />
                </dd>
              </div>
            ))}
          </dl>
        </section>,
        group === "Traffic" && <ModeFigures key={MODE_SHARE} s={s} plotted={plotted === MODE_SHARE} />,
      ])}
    </>
  );
}

function YearTable({ s }: { s: NonNullable<MirrorState> }) {
  const year = gameDate(steppedTick(s.tick)).year;
  return (
    <section className="stats-group" aria-label="The year">
      <h3>People in and out</h3>
      <table className="stats-year" id="stats-year">
        <thead>
          <tr>
            <th scope="col" />
            <th scope="col">{year > TIME_BALANCE.firstYear ? `Year ${year - 1}` : "Last year"}</th>
            <th scope="col">Year {year} so far</th>
          </tr>
        </thead>
        <tbody>
          {YEAR_COUNTS.map((what) => (
            <tr key={what}>
              <th scope="row">{YEAR_LABELS[what]}</th>
              <td id={`stats-${what}-last`}>{s.stats.lastYear[what].toLocaleString("en-US")}</td>
              <td id={`stats-${what}-now`}>{s.stats.year[what].toLocaleString("en-US")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function StatsBody() {
  // Re-renders when anything shown changes, and when a snapshot replaces the copy.
  useSim(statsKey);
  const s = useSim((state) => state);
  const seriesId = useUi((u) => u.statsSeries);
  const range = useUi((u) => u.statsRange);
  const modes = seriesId === MODE_SHARE;
  const series = seriesById(seriesId);
  const ring = s && !modes ? series.history({ stats: s.stats, budget: s.budget, tradeTotals: s.traffic.tradeTotals }) : null;
  const months = rangeMonths(range);
  const next = s?.stats.next ?? 0;
  const count = s?.stats.history["population"]?.length ?? 0;
  const newest = s ? newestMonth(s.tick) : 0;
  // The line changes only when a sample is taken, a snapshot lands, or the choice changes.
  const plot = useMemo(
    () => plotOf(ring ? lastSamples(ring, months) : [], newest, months, range, series.axisTop),
    // `ring` is a new object each render over the same arrays: these say when the arrays changed.
    [s, series, months, range, next, count, newest],
  );
  const modePlot = useMemo(
    () => (s && modes ? modePlotOf(modeMonths(s.stats, months), newest, months, range) : null),
    [s, modes, months, range, next, count, newest],
  );
  if (!s) return <h2>Statistics</h2>;
  return (
    <>
      {/* Stays in view while the breakdowns scroll under it, so a number picked below is graphed where it can be seen. */}
      <div className="stats-sticky">
        <div className="stats-title">
          <h2>Statistics</h2>
          <button type="button" className="stats-close" aria-label="Close statistics" onClick={toggleStats}>×</button>
        </div>
        <div className="stats-head">
          <h3 id="stats-series-title">{modes ? "How people travel" : series.label}</h3>
          {!modes && <span className="stats-now">{series.format(series.now({ stats: s.stats, budget: s.budget, tradeTotals: s.traffic.tradeTotals }))}</span>}
        </div>
        {modes && <ModeLegend s={s} />}
        {modePlot ? <ModeGraph plot={modePlot} /> : <Graph series={series} plot={plot} />}
        <div className="stats-ranges" role="group" aria-label="Range">
          {STAT_RANGES.map((r) => (
            <button key={r} type="button" id={`stats-range-${r}`} aria-pressed={range === r} onClick={() => setStatsRange(r)}>
              {RANGE_LABELS[r]}
            </button>
          ))}
          {(modes || series.id !== "population") && (
            <button type="button" id="stats-back" onClick={() => setStatsSeries("population")}>Back to population</button>
          )}
        </div>
        <p className="hint">Pick a number below to graph it.</p>
      </div>
      <YearTable s={s} />
      <Breakdowns s={s} plotted={modes ? MODE_SHARE : series.id} />
    </>
  );
}

/** The panel itself. Closed, it reads nothing and draws nothing. */
export function StatsPanel() {
  const open = useUi((u) => u.statsOpen);
  const order = usePanelOrder("stats");
  return (
    <section id="stats-panel" className="panel stats-panel" aria-label="Statistics" hidden={!open} style={{ order }}>
      {open && <StatsBody />}
    </section>
  );
}
