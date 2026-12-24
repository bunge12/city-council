import { HISTORY_LENGTH, type TradeSeries } from "@city-council/sim";
import { useSim } from "./hooks";
import { lastSamples } from "./stat-series";
import { toggleTrade, usePanelOrder, useUi } from "./store";
import { fromOutside, loadsShort, partlyNote, shareText, tradeTable, type TradeRow } from "./trade-lines";

// The trade panel (M5.7-17, PRD "What the player sees" under M5.7): a day's
// raw materials and goods, made, used, imported and exported, in truck
// loads, with the share imported of each. The figures are the city's from
// the last daily balance (traffic/trade.ts), as the mirror's copy holds
// them. No dollars: money is in the budget panel and the tax readout. It
// opens from the top bar and from a click on a factory, a shop or a
// materials plant. Read from the mirror; it sends nothing.
//
// Each thing is a card of its own, its four figures side by side in short
// form ("33.4K"), so the panel fits its column at any size of city, and a
// small line of the share imported over the past year, so the trend is
// read in place, without the statistics panel opening beside it (#959).

/** Months the trend line covers. */
const TREND_MONTHS = 12;

/** The statistics series each thing's trend reads (M5.7-06). */
const SERIES: Record<TradeRow["good"], TradeSeries> = { materials: "materialsImported", goods: "goodsImported" };

/** The trend's size in SVG units; it stretches to the card's width. */
const W = 300;
const H = 40;
const PAD = 4;

/** A path through `samples`, shares in thousandths, oldest first, 0 at the bottom and 100% at the top. Empty under two samples. */
export function trendPath(samples: readonly number[]): string {
  const n = samples.length;
  if (n < 2) return "";
  const y = (v: number) => H - PAD - (Math.min(1000, Math.max(0, v)) / 1000) * (H - 2 * PAD);
  return samples.map((v, k) => `${k === 0 ? "M" : "L"}${((k / (n - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join("");
}

/** The share imported of thing `good` over the past year, from the statistics history, oldest first. Drawn again when a sample is taken. */
function useTrend(good: TradeRow["good"]): number[] {
  useSim((s) => (s ? `${s.stats.next},${s.stats.trade[SERIES[good]].length}` : ""));
  const s = useSim((state) => state);
  if (!s) return [];
  return lastSamples({ values: s.stats.trade[SERIES[good]], next: s.stats.next, capacity: HISTORY_LENGTH }, TREND_MONTHS);
}

function Trend({ good, cutOff }: { good: TradeRow["good"]; cutOff: boolean }) {
  const samples = useTrend(good);
  const path = trendPath(samples);
  const words = cutOff ? "from outside" : "imported";
  return (
    <div className="trade-trend" data-samples={samples.length}>
      {path === "" ? (
        <p className="hint">The share {words} each month shows here once the city has two months of history.</p>
      ) : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Share ${words} each month, the past ${samples.length} months`}>
            <line className="trade-trend-bound" x1={0} x2={W} y1={PAD} y2={PAD} />
            <line className="trade-trend-bound" x1={0} x2={W} y1={H - PAD} y2={H - PAD} />
            <path d={path} />
          </svg>
          <span className="trade-trend-label">
            <span>Share {words}, past {samples.length} months</span>
            <span>0 to 100%</span>
          </span>
        </>
      )}
    </div>
  );
}

/** One figure of a card: its name above, the loads below, in full on hover. */
function Figure({ name, value, kind }: { name: string; value: number; kind: string }) {
  return (
    <div className={`trade-figure ${kind}`} title={`${(value / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })} truck loads a day`}>
      <dt>{name}</dt>
      <dd>{loadsShort(value)}</dd>
    </div>
  );
}

/** One thing's card. In a city cut off from outside, its unmet and unsold stand where imported and exported would. */
function Card({ row, cutOff }: { row: TradeRow; cutOff: boolean }) {
  const share = row.need > 0 ? `${shareText(fromOutside(row), row.need)} ${cutOff ? "unmet" : "imported"}` : "none needed";
  return (
    <section className="trade-good" aria-label={row.label} data-good={row.good} data-need={row.need} data-made={row.made} data-used={row.used} data-imported={row.imported} data-exported={row.exported} data-unmet={row.unmet} data-unsold={row.unsold}>
      <header>
        <h3>{row.label}</h3>
        <span className="share">{share}</span>
      </header>
      <dl className="trade-figures">
        <Figure name="Made" value={row.made} kind="made" />
        <Figure name="Used" value={row.used} kind="used" />
        <Figure name={cutOff ? "Unmet" : "Imported"} value={cutOff ? row.unmet : row.imported} kind="in" />
        <Figure name={cutOff ? "Unsold" : "Exported"} value={cutOff ? row.unsold : row.exported} kind="out" />
      </dl>
      <Trend good={row.good} cutOff={cutOff} />
    </section>
  );
}

function TradeBody() {
  const totals = useSim((s) => s?.traffic.tradeTotals ?? null);
  const table = tradeTable(totals ?? new Float64Array(0));
  const cutOff = table.state === "cutOff";
  const note = table.state === "open" && table.partly ? partlyNote(table.rows) : null;
  return (
    <>
      <header className="trade-title">
        <h2>Trade</h2>
        <button type="button" className="trade-close" aria-label="Close trade" onClick={toggleTrade}>×</button>
      </header>
      <p className="hint">A day's raw materials and goods, in truck loads.</p>
      {table.state === "none" ? (
        <p className="trade-note" id="trade-none">No figures yet. The first come at the end of the first game day.</p>
      ) : table.state === "empty" ? (
        <p className="trade-note" id="trade-empty">The city makes and uses no raw materials or goods yet.</p>
      ) : (
        <div className="trade-goods" id="trade-goods" data-state={table.state}>
          {cutOff ? (
            <p className="trade-note" id="trade-cut-off">Nothing came in or went out: no road from the city's industry and shops reaches an outside connection.</p>
          ) : null}
          {table.rows.map((row) => (
            <Card key={row.good} row={row} cutOff={cutOff} />
          ))}
          {note ? (
            <p className="hint" id="trade-partly">{note}</p>
          ) : null}
        </div>
      )}
    </>
  );
}

/** The panel itself. Closed, it reads nothing and draws nothing. */
export function TradePanel() {
  const open = useUi((u) => u.tradeOpen);
  const order = usePanelOrder("trade");
  return (
    <section id="trade-panel" className="panel trade-panel" aria-label="Trade" hidden={!open} style={{ order }}>
      {open && <TradeBody />}
    </section>
  );
}
