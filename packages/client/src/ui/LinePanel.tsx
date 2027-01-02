import { useEffect, useReducer, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { BUS_STATIONS, LINES_BALANCE, LINE_NAME_LENGTH, formatMoneyFull, readLine, type CommandResult, type LineRow, type LineState } from "@city-council/sim";
import { shownRoadType } from "../protocol/road-types-shown";
import { openStops, stopPoint } from "../tools/line-routes";
import { formatDistance } from "../tools/route-tool";
import { formatFare, monthColumns } from "./budget-table";
import { formatMoneyShort } from "./format";
import { useServices, useSim } from "./hooks";
import { anyMoney, lineMoney, transitMoney, type TwoMonths } from "./line-money";
import { LINE_COLOURS, brokenText, dropIndex, inkOn, lineCss, lineEntries, lineFigures, fullWaitText, isFull, lineUseText, moved, stopsToSend, turnsBackText, whyNotRunning, type LineEntry, type LineLengths } from "./line-rows";
import { selectLine, toggleLines, usePanelOrder, useUi } from "./store";

// The bus line panel (M6-06, PRD "Buses"): every line of the city, and the
// one selected opened up to change it. It reads the mirror's copy and
// changes a line only by sending the sim's commands, so what it shows is
// what the sim answered. The line selected is drawn on the map in its
// colour, its stops numbered as the list here numbers them (main.ts).
//
// A line's length and wait are the sim's, from the last landing (M6-08).
// Until a line's first one its length is the client's own route
// (tools/line-routes.ts) and its wait a dash. Its riders and how full it
// is (M6-17) come from the same landing, and how full follows a bus bought
// or taken off at once, as the wait does.

/** Milliseconds a frame the panel gives to routing lines whose lengths are not known. */
const ROUTING_MS = 6;

/**
 * Sends a change to the line. `payload` is worked out from the line as the
 * copy has it once every change sent before has been answered, so two quick
 * presses are two changes and neither undoes the other.
 */
type Send = (type: string, payload: (now: LineRow) => object) => Promise<CommandResult>;

/** A line's name in its opened row, or a field to change it in. */
function LineName({ line, send }: { line: LineEntry; send: Send }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(line.name);
  if (!editing) {
    return (
      <button
        type="button"
        id="line-rename"
        onClick={() => {
          setText(line.name);
          setEditing(true);
        }}
      >
        Rename
      </button>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send("RenameLine", () => ({ name: text })).then((r) => {
      if (r.ok) setEditing(false);
    });
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Escape") return;
    // The field answers Escape itself, so the page does not close the panel as well.
    e.preventDefault();
    setEditing(false);
  };
  return (
    <form className="line-rename-form" onSubmit={submit}>
      <input id="line-name-input" aria-label={`New name for ${line.name}`} value={text} autoFocus maxLength={LINE_NAME_LENGTH} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
      <button type="submit">Save</button>
    </form>
  );
}

/** The road a stop stands on, by its type's name, or its bus station's name (M6-24). */
function useStopRoads(line: LineEntry): string[] {
  const { mirror } = useServices();
  const state = mirror.state;
  const station = (id: number) => {
    const info = mirror.building(state?.stops.building[id] ?? -1);
    return info?.station ? BUS_STATIONS[info.type]?.name : undefined;
  };
  return line.open.map((id) => station(id) ?? shownRoadType(state?.roads.segType[state.stops.seg[id] ?? -1] ?? -1)?.name ?? "Road");
}

/** The line's stops in order: dragged by their handles, or moved with the arrow keys on one, and taken off the line. */
function LineStops({ line, send }: { line: LineEntry; send: Send }) {
  const { mirror, showPlace, lineRoutes } = useServices();
  const roads = useStopRoads(line);
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number; dy: number } | null>(null);
  const start = useRef<{ y: number; middles: number[] } | null>(null);
  const key = line.open.join();
  // The list changed under a drag, by its own command or a stop that went: the drag is over.
  useEffect(() => {
    setDrag(null);
    start.current = null;
  }, [key]);

  const setStops = (change: (open: readonly number[]) => readonly number[]) =>
    void send("SetLineStops", (now) => {
      const { stops, loop } = openStops(now.stops);
      return { stops: stopsToSend(change(stops), loop) };
    });
  const move = (from: number, to: number) => {
    if (to < 0 || to >= line.open.length || to === from) return;
    const stop = line.open[from] as number;
    setStops((open) => (open.includes(stop) ? moved(open, open.indexOf(stop), to) : open));
  };
  const onDown = (e: PointerEvent<HTMLButtonElement>, from: number) => {
    if (e.button !== 0) return;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("li[data-stop]") ?? [])];
    start.current = { y: e.clientY, middles: rows.map((r) => r.getBoundingClientRect()).map((r) => r.top + r.height / 2) };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ from, to: from, dy: 0 });
  };
  const onMove = (e: PointerEvent<HTMLButtonElement>) => {
    const s = start.current;
    if (!drag || !s) return;
    const dy = e.clientY - s.y;
    setDrag({ ...drag, dy, to: dropIndex(s.middles, drag.from, (s.middles[drag.from] ?? 0) + dy) });
  };
  const onUp = () => {
    if (drag) move(drag.from, drag.to);
    setDrag(null);
    start.current = null;
  };
  const onCancel = () => {
    setDrag(null);
    start.current = null;
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (by === 0) return;
    // Not the camera's: the arrows pan the map from anywhere else.
    e.preventDefault();
    e.stopPropagation();
    move(at, at + by);
  };

  const state = mirror.state;
  const points = line.open.map((id) => (state ? stopPoint(state.stops, id) : null));
  const landed = state ? lineRoutes.landed(state, line.id) : null;
  return (
    <ol className="line-stops" id="line-stops" ref={list} data-stops={key}>
      {line.open.map((stop, i) => {
        const before = points[i - 1];
        const here = points[i];
        const hop = i > 0 && before && here ? (landed && !landed.broken ? landed.hops[i - 1] : lineRoutes.hop(before, here)) : null;
        const dragged = drag?.from === i;
        // Where a drop now would put it: under the row there when it goes down, over it when it goes up.
        const below = drag !== null && drag.to > drag.from && drag.to === i;
        const above = drag !== null && drag.to < drag.from && drag.to === i;
        return (
          <li key={stop} data-stop={String(stop)} className={dragged ? "dragged" : below ? "drop-below" : above ? "drop-above" : undefined} style={dragged ? { transform: `translateY(${drag.dy}px)` } : undefined}>
            <button
              type="button"
              className="line-stop-handle"
              aria-label={`Move stop ${i + 1}`}
              title="Drag to change the order, or use the up and down arrow keys"
              onPointerDown={(e) => onDown(e, i)}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onCancel}
              onKeyDown={(e) => onKey(e, i)}
            >
              ⠿
            </button>
            <span className="line-stop-number" style={{ background: lineCss(line.colour), color: inkOn(line.colour) }}>
              {i + 1}
            </span>
            <button type="button" className="line-stop-name" title="Show this stop on the map" onClick={() => here && showPlace(here.x, here.z, 0)}>
              {roads[i]}
            </button>
            <span className="line-stop-hop">{i === 0 ? "" : hop ? `+${formatDistance(hop.distance)}` : "no road"}</span>
            <button
              type="button"
              className="line-stop-remove"
              aria-label={`Take stop ${i + 1} off the line`}
              title={line.open.length <= 2 ? "A line needs at least two stops" : "Take this stop off the line. The stop stays on its road."}
              disabled={line.open.length <= 2}
              onClick={() => setStops((open) => open.filter((s) => s !== stop))}
            >
              ×
            </button>
          </li>
        );
      })}
      {line.loop && <li className="line-loop hint">Back to stop 1</li>}
    </ol>
  );
}

/** A figure in short form, with its whole dollars on hover. */
function Dollars({ value, signed = false }: { value: number; signed?: boolean }) {
  return <span title={formatMoneyFull(value)}>{`${signed && value > 0 ? "+" : ""}${formatMoneyShort(value)}`}</span>;
}

/** Fares, cost and their difference, last month and this month so far, the months named as the budget panel names them. */
function MoneyTable({ id, label, money }: { id: string; label: string; money: TwoMonths }) {
  const last = useSim((s) => (s ? monthColumns(s.tick).last : ""));
  const now = useSim((s) => (s ? monthColumns(s.tick).now : ""));
  const row = (month: keyof TwoMonths, name: string) => (
    <tr data-month={month} data-fares={money[month].fares} data-cost={money[month].cost} data-net={money[month].net}>
      <th scope="row">{name}</th>
      <td><Dollars value={money[month].fares} /></td>
      <td><Dollars value={money[month].cost} /></td>
      <td><Dollars value={money[month].net} signed /></td>
    </tr>
  );
  return (
    <table className="line-money" id={id}>
      <thead>
        <tr>
          <th scope="col">{label}</th>
          <th scope="col">Fares</th>
          <th scope="col">Cost</th>
          <th scope="col">Difference</th>
        </tr>
      </thead>
      <tbody>
        {row("last", last)}
        {row("now", now)}
      </tbody>
    </table>
  );
}

/** Every line's money together, as the budget panel has it, and the fare. Nothing until there is a line or some money. */
function NetworkMoney({ lines }: { lines: number }) {
  const budget = useSim((s) => s?.budget ?? null);
  if (!budget) return null;
  const money = transitMoney(budget);
  if (lines === 0 && !anyMoney(money)) return null;
  return (
    <>
      <MoneyTable id="lines-money" label="All lines" money={money} />
      <p className="hint" id="lines-fare" data-fare={budget.fare}>
        {budget.fare === 0 ? "Buses are free to ride" : `The fare is ${formatFare(budget.fare)} a trip`}, set in the budget. Cost includes every stop’s upkeep.
      </p>
    </>
  );
}

/** The selected line, opened under its row. */
function LineDetail({ line }: { line: LineEntry }) {
  const { mirror, sendCommand, lineTool } = useServices();
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const budget = useSim((s) => s?.budget ?? null);
  const adding = useUi((s) => s.tool === "line" && s.lineDraft?.line?.id === line.id);
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const send: Send = (type, payload) => {
    const answer = last.current.then(async () => {
      const lines = mirror.state?.lines as LineState | undefined;
      const result = await sendCommand(type, { line: line.id, ...(lines ? payload(readLine(lines, line.id)) : {}) });
      setNote(result.ok ? null : result.reason);
      return result;
    });
    last.current = answer;
    return answer;
  };
  const buses = (by: number) => void send("SetLineBuses", (now) => ({ buses: now.buses + by }));
  const most = line.buses >= LINES_BALANCE.mostBuses;
  return (
    <div className="line-detail" id="line-detail">
      <div className="line-buses" role="group" aria-label="Buses">
        <span className="group-label">Buses</span>
        <button type="button" id="line-bus-less" aria-label="Take a bus off" title={line.buses <= 1 ? "A line runs at least one bus" : "Take a bus off. Nothing is paid back for it."} disabled={line.buses <= 1} onClick={() => buses(-1)}>
          −
        </button>
        <output id="line-bus-count">{line.buses}</output>
        <button type="button" id="line-bus-more" disabled={most} title={most ? `A line runs at most ${LINES_BALANCE.mostBuses} buses` : "Buy a bus for this line"} onClick={() => buses(1)}>
          + Add a bus, {formatMoneyShort(LINES_BALANCE.busPrice)}
        </button>
      </div>
      {budget && <MoneyTable id="line-money" label="This line" money={lineMoney(budget, line.id)} />}
      <div className="line-colours" role="group" aria-label="Colour">
        {LINE_COLOURS.map((c, i) => (
          <button key={c.name} type="button" className="line-colour" data-colour={String(i)} aria-label={c.name} aria-pressed={line.colour === i} title={c.name} style={{ background: lineCss(i) }} onClick={() => line.colour !== i && void send("SetLineColour", () => ({ colour: i }))} />
        ))}
      </div>
      <LineStops line={line} send={send} />
      <div className="actions">
        <button type="button" id="line-add-stops" aria-pressed={adding} title="Click stops, or roads, on the map to add them to the end of the line, then press Enter" onClick={() => (adding ? lineTool.leave() : lineTool.edit(line.id))}>
          Add stops
        </button>
        <LineName line={line} send={send} />
        {!asking && (
          <button type="button" id="line-delete" onClick={() => setAsking(true)}>
            Delete
          </button>
        )}
      </div>
      {asking && (
        <div className="line-confirm" role="alertdialog" aria-label={`Delete ${line.name}?`}>
          <p>Delete {line.name}? Its buses are not paid back, and this can’t be undone. Its stops stay.</p>
          <div className="actions">
            <button type="button" id="line-delete-yes" className="danger" onClick={() => void send("DeleteLine", () => ({}))}>
              Delete the line
            </button>
            <button type="button" id="line-delete-no" autoFocus onClick={() => setAsking(false)}>
              Keep it
            </button>
          </div>
        </div>
      )}
      {note !== null && (
        <p className="hint bad" id="line-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** One line in the list. */
function LineItem({ line, selected }: { line: LineEntry; selected: boolean }) {
  const why = whyNotRunning(line);
  const budget = useSim((s) => s?.budget ?? null);
  const month = useSim((s) => (s ? monthColumns(s.tick).now : ""));
  const money = budget ? lineMoney(budget, line.id) : null;
  const broken = why === null ? (brokenText(line.broken) ?? turnsBackText(line.turnsBack)) : null;
  const use = lineUseText(line.use);
  const load = line.use?.load ?? null;
  return (
    <li className={selected ? "line selected" : "line"} data-line={String(line.id)} data-colour={String(line.colour)} data-buses={String(line.buses)} data-running={String(line.running)} data-metres={String(Math.round(line.metres))} data-wait={line.wait === null ? undefined : String(line.wait)} data-riders={line.use ? String(line.use.riders) : undefined} data-load={load ? String(load.load) : undefined} data-capacity={load ? String(load.capacity) : undefined} data-full={String(line.wait !== null && isFull(line.use))}>
      <button type="button" className="line-row" aria-expanded={selected} onClick={() => selectLine(selected ? null : line.id)}>
        <span className="line-swatch" style={{ background: lineCss(line.colour) }} />
        <span className="line-name">{line.name}</span>
        {money && anyMoney(money) && (
          <span className="line-net" title={`Fares less what its buses cost: ${formatMoneyFull(money.now.net)}`}>
            {month}: net {money.now.net > 0 ? "+" : ""}{formatMoneyShort(money.now.net)}
          </span>
        )}
        <span className="line-figures">{lineFigures(line)}</span>
        {use !== null && <span className="line-use">{use}</span>}
        {load && line.wait !== null && isFull(line.use) && (
          <span className="line-crowd">
            <span className="line-full">Full</span> riders wait {fullWaitText(load.extraWait)} more. The busiest period sets it for the whole day.
          </span>
        )}
        {(why ?? broken) !== null && <span className="line-why">{why ?? broken}</span>}
      </button>
      {selected && <LineDetail line={line} />}
    </li>
  );
}

function LinesBody() {
  const { mirror, lineRoutes, lineTool } = useServices();
  useSim((s) => s?.lines ?? null);
  useSim((s) => s?.stops ?? null);
  useSim((s) => s?.linePaths ?? null);
  useSim((s) => s?.lineCrowds ?? null);
  useSim(() => lineRoutes.version());
  const selected = useUi((s) => s.lineSelected);
  // Lengths are worked out a few milliseconds a frame, so a road built with the panel open does not hold the page.
  const lengths = useRef<LineLengths>(new Map());
  const [, again] = useReducer((n: number) => n + 1, 0);
  const until = performance.now() + ROUTING_MS;
  const { entries: lines, whole } = mirror.state ? lineEntries(mirror.state, lineRoutes, lengths.current, () => performance.now() < until) : { entries: [], whole: true };
  useEffect(() => {
    if (whole) return;
    const frame = requestAnimationFrame(again);
    return () => cancelAnimationFrame(frame);
  });
  return (
    <>
      <header className="trade-title">
        <h2>Bus lines</h2>
        <button type="button" className="trade-close" aria-label="Close bus lines" onClick={toggleLines}>×</button>
      </header>
      <div className="lines-top">
        <span className="hint" id="lines-count">{lines.length === 0 ? "No bus lines yet" : `${lines.length} of ${LINES_BALANCE.max} lines`}</span>
        <button type="button" id="line-new" title="Draw a line: click stops, or roads, in order, then press Enter (comma key)" onClick={() => lineTool.begin()}>New line</button>
      </div>
      <NetworkMoney lines={lines.length} />
      <ul className="lines-list" id="lines-list">
        {lines.map((line) => (
          <LineItem key={`${line.id}:${line.made}`} line={line} selected={line.id === selected} />
        ))}
      </ul>
    </>
  );
}

export function LinePanel() {
  const open = useUi((u) => u.linesOpen);
  const order = usePanelOrder("lines");
  return (
    <section id="lines-panel" className="panel lines-panel" aria-label="Bus lines" hidden={!open} style={{ order }}>
      {open && <LinesBody />}
    </section>
  );
}
