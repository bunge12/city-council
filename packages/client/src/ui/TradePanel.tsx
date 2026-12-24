import { useSim } from "./hooks";
import { setPanel, setStatsSeries, toggleTrade, usePanelOrder, useUi } from "./store";
import { fromOutside, loadsText, partlyNote, shareText, tradeTable, type TradeRow } from "./trade-lines";

// The trade panel (M5.7-17, PRD "What the player sees" under M5.7): a day's
// raw materials and goods in one table, made, used, imported and exported,
// in truck loads, with the share imported of each. The figures are the
// city's from the last daily balance (traffic/trade.ts), as the mirror's
// copy holds them. No dollars: money is in the budget panel and the tax
// readout. It opens from the top bar and from a click on a factory, a shop
// or a materials plant. Read from the mirror; it sends nothing.

/** One thing's row. In a city cut off from outside, its unmet and unsold stand where imported and exported would. */
function Row({ row, cutOff }: { row: TradeRow; cutOff: boolean }) {
  const inCell = cutOff ? row.unmet : row.imported;
  const outCell = cutOff ? row.unsold : row.exported;
  return (
    <tr data-good={row.good} data-need={row.need} data-made={row.made} data-used={row.used} data-imported={row.imported} data-exported={row.exported} data-unmet={row.unmet} data-unsold={row.unsold}>
      <th scope="row">{row.label}</th>
      <td className="made">{loadsText(row.made)}</td>
      <td className="used">{loadsText(row.used)}</td>
      <td className="in">{loadsText(inCell)}</td>
      <td className="out">{loadsText(outCell)}</td>
      {/* Imported and unmet together, as the statistics graph keeps the share; in a city with no area cut off that is the imported. */}
      <td className="share">{row.need > 0 ? shareText(fromOutside(row), row.need) : "-"}</td>
    </tr>
  );
}

function TradeBody() {
  const totals = useSim((s) => s?.traffic.tradeTotals ?? null);
  const table = tradeTable(totals ?? new Float64Array(0));
  const cutOff = table.state === "cutOff";
  const note = table.state === "open" && table.partly ? partlyNote(table.rows) : null;
  const graph = (series: string) => {
    setStatsSeries(series);
    setPanel("stats", true);
  };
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
        <>
          {cutOff ? (
            <p className="trade-note" id="trade-cut-off">Nothing came in or went out: no road from the city's industry and shops reaches an outside connection.</p>
          ) : null}
          <table className="trade-table" id="trade-table" data-state={table.state}>
            <thead>
              <tr>
                <td />
                <th scope="col">Made</th>
                <th scope="col">Used</th>
                <th scope="col">{cutOff ? "Unmet" : "Imported"}</th>
                <th scope="col">{cutOff ? "Unsold" : "Exported"}</th>
                <th scope="col">{cutOff ? "Share unmet" : "Share imported"}</th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <Row key={row.good} row={row} cutOff={cutOff} />
              ))}
            </tbody>
          </table>
          {note ? (
            <p className="hint" id="trade-partly">{note}</p>
          ) : null}
          <div className="trade-graphs" role="group" aria-label="Graph over time">
            <button type="button" id="trade-graph-materials" onClick={() => graph("materialsImported")}>Graph raw materials imported</button>
            <button type="button" id="trade-graph-goods" onClick={() => graph("goodsImported")}>Graph goods imported</button>
          </div>
        </>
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
