// The plan cost panel and the plans list (M5-05, PRD "Plan mode": "The cost
// panel", "Several plans" and "Building a plan").
//
// It opens with the Plan switch. The list names every plan with who drew it
// and its net cost, and each can be drawn into, renamed, deleted, shown or
// hidden, compared and have its corridor reserved. The table prices the
// plan drawn into, the items of it picked on the map, and a second plan to
// compare, side by side. Every figure is `previewPlan`'s, through the
// mirror's `planPreview`, so it is the figure `BuildPlan` would charge, and
// the table follows the city: the mirror asks the sim again whenever a
// change touches what the plan reads. "Build selected" and "Build all" send
// `BuildPlan`, and are disabled with the reason the sim would refuse with.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from "react";
import {
  PLAN_RESERVED,
  ROAD_PLANS,
  formatMoneyFull,
  formatMoneyShort,
  interchangePartWords,
  planIds,
  planItemCount,
  planName,
  planPlayer,
  type InterchangeTemplate,
  type PlanPreview,
} from "@city-council/sim";
import { rampsOf, templateName } from "../tools/interchange-tool";
import { RADIUS_STEP, RING_LANES } from "../tools/roundabout-tool";
import { useServices } from "./hooks";
import { ITEM_WORDS, buildRefusal, flaggedItems, noUndoWarning, planLines, type PlanLine } from "./plan-lines";
import { useUi } from "./store";

type Shown = { preview: PlanPreview | { ok: false; reason: string }; current: boolean } | null;

/** A number that moves whenever the mirror changes or the sim answers a plan's rehearsal, so the panel prices again. */
function usePlanVersion(): number {
  const { mirror } = useServices();
  const version = useRef(0);
  const subscribe = useCallback(
    (listener: () => void) => {
      const bump = () => {
        version.current++;
        listener();
      };
      const a = mirror.subscribe(bump);
      const b = mirror.subscribePlans(bump);
      return () => {
        a();
        b();
      };
    },
    [mirror],
  );
  return useSyncExternalStore(subscribe, () => version.current);
}

function money(line: PlanLine): string {
  const sign = line.minus && line.amount !== 0 ? "-" : line.signed && line.amount > 0 ? "+" : "";
  return `${sign}${formatMoneyShort(line.amount)}`;
}

/** One column of the table: what it prices and the sim's answer. */
interface Column {
  id: string;
  heading: string;
  shown: Shown;
}

/** The table's rows: every line any column has, in the order the first column with it gives them. */
function rowsOf(columns: readonly Column[]): { id: string; label: string; part: boolean }[] {
  const out: { id: string; label: string; part: boolean }[] = [];
  const seen = new Set<string>();
  for (const c of columns) {
    if (!c.shown?.preview.ok) continue;
    let after = -1;
    for (const l of planLines(c.shown.preview)) {
      const at = out.findIndex((r) => r.id === l.id);
      if (at >= 0) {
        after = at;
        continue;
      }
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      out.splice(after + 1, 0, { id: l.id, label: l.label, part: l.part ?? false });
      after++;
    }
  }
  return out;
}

function CostTable({ columns }: { columns: readonly Column[] }) {
  const rows = rowsOf(columns);
  const byColumn = columns.map((c) => new Map((c.shown?.preview.ok ? planLines(c.shown.preview) : []).map((l) => [l.id, l])));
  return (
    <table className="plan-costs" id="plan-costs">
      <thead>
        <tr>
          <th scope="col" />
          {columns.map((c) => (
            <th scope="col" key={c.id} data-column={c.id} data-current={String(c.shown?.current ?? false)}>
              {c.heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} data-line={r.id} className={r.part ? "part" : undefined}>
            <th scope="row">{r.label}</th>
            {columns.map((c, k) => {
              const l = byColumn[k]?.get(r.id);
              if (!c.shown) return <td key={c.id} data-column={c.id}>…</td>;
              if (!c.shown.preview.ok) return <td key={c.id} data-column={c.id} />;
              if (!l) return <td key={c.id} data-column={c.id} data-amount="0">-</td>;
              return (
                <td key={c.id} data-column={c.id} data-amount={String(l.amount)} className={l.warn ? "warn" : undefined} title={formatMoneyFull(l.amount)}>
                  {money(l)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A plan's name, or a field to rename it in. */
function PlanName({ id, name, chosen, onChoose }: { id: number; name: string; chosen: boolean; onChoose: () => void }) {
  const { sendCommand } = useServices();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(name);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!editing) setText(name);
  }, [name, editing]);
  if (!editing) {
    return (
      <span className="plan-name-row">
        <button type="button" className="plan-name" aria-pressed={chosen} title="Draw into this plan and price it" onClick={onChoose}>
          {name}
        </button>
        <button type="button" className="plan-rename" title="Rename this plan" onClick={() => setEditing(true)}>
          Rename
        </button>
      </span>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void sendCommand("RenamePlan", { plan: id, name: text }).then((r) => {
      if (r.ok) {
        setEditing(false);
        setProblem(null);
      } else setProblem(r.reason);
    });
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Escape") return;
    // The field answers Escape itself, so the page does not close a window as well.
    e.preventDefault();
    setEditing(false);
    setProblem(null);
  };
  return (
    <form className="plan-rename-form" onSubmit={submit}>
      <input aria-label={`New name for ${name}`} className="plan-name-input" value={text} autoFocus maxLength={ROAD_PLANS.maxNameLength} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
      <button type="submit">Save</button>
      {problem && <span className="hint bad">{problem}</span>}
    </form>
  );
}

/** One plan in the list. */
function PlanRow({ id, version }: { id: number; version: number }) {
  const { mirror, sendCommand, planMode } = useServices();
  const chosen = useUi((s) => s.planChosen === id);
  const hidden = useUi((s) => s.planHidden.includes(id));
  const compared = useUi((s) => s.planCompare === id);
  const plans = mirror.state?.plans;
  if (!plans) return null;
  const name = planName(plans, id);
  const player = planPlayer(plans, id);
  const items = planItemCount(plans, id);
  const reserved = ((plans.planFlags[id] ?? 0) & PLAN_RESERVED) !== 0;
  const shown = mirror.planPreview(id);
  const p = shown?.preview.ok ? shown.preview : null;
  void version;
  return (
    <li className={chosen ? "plan-row chosen" : "plan-row"} data-plan={id} data-name={name} data-net={p ? String(p.netCost) : ""} data-reserved={String(reserved)}>
      <PlanName id={id} name={name} chosen={chosen} onChoose={() => planMode.choose(id)} />
      <span className="plan-meta">
        <span className="plan-player">by {player}</span> · {items === 1 ? "1 item" : `${items} items`} ·{" "}
        <span className={p && !p.covered ? "plan-net warn" : "plan-net"} title={p ? formatMoneyFull(p.netCost) : undefined}>
          {p ? formatMoneyShort(p.netCost) : "…"}
        </span>
      </span>
      <span className="plan-actions">
        <button type="button" className="plan-show" aria-pressed={!hidden} title="Show or hide this plan on your map. Other players choose for themselves." onClick={() => planMode.setShown(id, hidden)}>
          {hidden ? "Hidden" : "Shown"}
        </button>
        <button type="button" className="plan-compare" aria-pressed={compared} disabled={chosen} title="Show this plan's costs beside the plan you are drawing into" onClick={() => planMode.setCompare(compared ? null : id)}>
          Compare
        </button>
        <button
          type="button"
          className="plan-reserve"
          aria-pressed={reserved}
          title="Reserve corridor: nothing new grows on the ground this plan's roads would take. Buildings there stay. Free."
          onClick={() => void sendCommand("SetPlanReserved", { plan: id, reserved: !reserved })}
        >
          Reserve corridor
        </button>
        <button type="button" className="plan-delete" title="Delete this plan. Undo brings it back." onClick={() => void sendCommand("DeletePlan", { plan: id })}>
          Delete
        </button>
      </span>
    </li>
  );
}

/** The panel's build buttons for the plan drawn into: what each would be refused with, and the warning that a build taking buildings is for good. */
function BuildButtons({ plan, whole, part, picked }: { plan: number; whole: Shown; part: Shown; picked: readonly number[] }) {
  const { sendCommand, planMode } = useServices();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const build = (items: readonly number[] | null) => {
    setBusy(true);
    setNote(null);
    void sendCommand("BuildPlan", items === null ? { plan } : { plan, items: [...items] }).then((r) => {
      setBusy(false);
      if (r.ok) planMode.clearSelection();
      else setNote(r.reason);
    });
  };
  // An answer from before the city last changed under the plan may miss a building grown in its way since, and a build
  // that takes one is for good: so no build, and no word on what it takes, until the answer is for the city as it is.
  const pricing = (shown: Shown, what: string) => (!shown ? `Pricing ${what}…` : !shown.current ? `Pricing ${what} again for the city as it is now…` : null);
  const wholeWhy = pricing(whole, "the plan") ?? (whole ? buildRefusal(whole.preview) : null);
  const partWhy = picked.length === 0 ? "Pick items of the plan on the map first" : (pricing(part, "the items picked") ?? (part ? buildRefusal(part.preview) : null));
  const partWarn = part?.current && part.preview.ok && picked.length > 0 ? noUndoWarning(part.preview) : null;
  const wholeWarn = whole?.current && whole.preview.ok ? noUndoWarning(whole.preview) : null;
  return (
    <div className="plan-build">
      <div className="actions">
        <button type="button" id="plan-build-selected" disabled={busy || partWhy !== null} title={partWhy ?? partWarn ?? "Build the items picked, as one command"} onClick={() => build(picked)}>
          Build selected
        </button>
        <button type="button" id="plan-build-all" disabled={busy || wholeWhy !== null} title={wholeWhy ?? wholeWarn ?? "Build the whole plan, as one command"} onClick={() => build(null)}>
          Build all
        </button>
      </div>
      {picked.length > 0 && partWhy !== null && (
        <p className="hint bad" id="plan-selected-why">
          {partWhy}
        </p>
      )}
      {partWarn && (
        <p className="hint no-undo" id="plan-selected-no-undo">
          Selected: {partWarn}
        </p>
      )}
      {wholeWhy !== null && (
        <p className="hint bad" id="plan-all-why">
          {wholeWhy}
        </p>
      )}
      {wholeWarn && (
        <p className="hint no-undo" id="plan-all-no-undo">
          All: {wholeWarn}
        </p>
      )}
      {note && (
        <p className="hint bad" id="plan-build-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** A sentence's first letter in capitals. */
function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The interchange tool's draft (M5.6-13), at the top of the panel while one
 * is open: its template among those that fit, how far along each road the
 * ramps leave and land (the handles on the map move them too), the ramps
 * kept, and its cost, priced by the sim from items that are not stored.
 * "Build" and "Keep as plan" store it as one plan.
 */
function InterchangeDraftSection({ version }: { version: number }) {
  const { mirror, interchangeTool } = useServices();
  const draft = useUi((s) => s.interchangeDraft);
  const busy = useUi((s) => s.interchangeBusy);
  const note = useUi((s) => s.interchangeNote);
  if (!draft) return null;
  void version;
  const result = interchangeTool.current();
  const shown = result?.ok ? mirror.draftPreview(result.items) : null;
  const preview = shown?.preview.ok ? shown.preview : null;
  const fits = interchangeTool.fits();
  const handles = interchangeTool.handles();
  const crossing = interchangeTool.crossing();
  const columns: Column[] = [{ id: "draft", heading: `${templateName(draft.template)} draft`, shown }];
  const names = result?.ok ? result.names : [];
  const flagged = preview ? flaggedItems(preview) : [];
  const pricing = !result?.ok ? null : !shown ? "Pricing the draft…" : !shown.current ? "Pricing the draft again for the city as it is now…" : null;
  // A draft's items are named by their part, not by their place in the list the sim numbers them by.
  const first = flagged[0];
  const why = !result
    ? "There is no draft open"
    : !result.ok
      ? result.reason
      : (pricing ?? (first ? `The ${interchangePartWords(names[first.id] ?? "")} cannot be built: ${first.reason}` : shown ? buildRefusal(shown.preview) : null));
  const warn = shown?.current && preview ? noUndoWarning(preview) : null;
  return (
    <div
      className="interchange-draft"
      id="interchange-draft"
      data-template={draft.template}
      data-ok={String(result?.ok ?? false)}
      data-items={String(names.length)}
      data-net={preview ? String(preview.netCost) : ""}
      data-taken={preview ? String(preview.eminentDomain.buildings.length) : ""}
      data-current={String(shown?.current ?? false)}
    >
      <h3>Interchange draft</h3>
      <div className="actions" role="group" aria-label="Template">
        {fits.map((t: InterchangeTemplate) => (
          <button key={t} type="button" className="interchange-template" data-template={t} aria-pressed={draft.template === t} onClick={() => interchangeTool.setTemplate(t)}>
            {templateName(t)}
          </button>
        ))}
      </div>
      {crossing && (
        <div className="actions interchange-cross" role="group" aria-label="Ramps across" data-cross={crossing.shown}>
          <span>Ramps across</span>
          {(["under", "over"] as const).map((c) => {
            const reason = crossing.shown === c ? null : crossing.crosses[c];
            return (
              <button
                key={c}
                type="button"
                id={`interchange-cross-${c}`}
                data-cross={c}
                aria-pressed={crossing.shown === c}
                disabled={busy || reason !== null}
                title={reason ?? (c === "under" ? "The ramps across pass under the through highway" : "The ramps across pass over the through highway")}
                onClick={() => interchangeTool.setCross(c)}
              >
                {c === "under" ? "Under" : "Over"}
              </button>
            );
          })}
        </div>
      )}
      {crossing && (["under", "over"] as const).map((c) =>
        crossing.shown !== c && crossing.crosses[c] !== null ? (
          <p key={c} className="hint" id={`interchange-cross-why-${c}`}>
            {c === "under" ? "Under" : "Over"}: {crossing.crosses[c]}
          </p>
        ) : null,
      )}
      {draft.template === "trumpet" && (
        <div className="actions interchange-loop" role="group" aria-label="Loop side" data-loop={interchangeTool.loopShown()}>
          <span>Loop on the</span>
          {(["left", "right"] as const).map((side) => (
            <button
              key={side}
              type="button"
              id={`interchange-loop-${side}`}
              aria-pressed={interchangeTool.loopShown() === side}
              disabled={busy}
              title={`The loop on the ${side} of the ending highway, seen from it facing the junction`}
              onClick={() => interchangeTool.setLoop(side)}
            >
              {side === "left" ? "Left" : "Right"}
            </button>
          ))}
        </div>
      )}
      {handles.map((h) => {
        const value = h.value;
        const tee = draft.template === "trumpet" || draft.template === "directionalT";
        const label = h.which === "leave" ? (tee ? "Slip ramps leave" : draft.template === "cloverleaf" ? "Outer ramps from the crossing" : "Ramps leave the highway") : tee ? "Ramps meet the ending highway" : "Ramps land on the road";
        return (
          <label key={h.which} className="interchange-length" data-which={h.which} data-value={String(value)}>
            <span>
              {label}, {value} m
            </span>
            <input type="range" id={`interchange-${h.which}`} min={h.min} max={h.max} step={10} value={value} onChange={(e) => interchangeTool.setLength(h.which, Number(e.target.value))} />
          </label>
        );
      })}
      <fieldset className="interchange-ramps" id="interchange-ramps">
        <legend>Ramps</legend>
        {rampsOf(draft.template).map((r) => (
          <label key={r} data-ramp={r}>
            <input type="checkbox" checked={!draft.drop.includes(r)} onChange={() => interchangeTool.toggleRamp(r)} /> {capital(interchangePartWords(r))}
          </label>
        ))}
      </fieldset>
      {result && !result.ok && (
        <p className="hint bad" id="interchange-refused" role="status">
          {result.reason}
        </p>
      )}
      {result?.ok && <CostTable columns={columns} />}
      {flagged.length > 0 && (
        <ul className="plan-flagged" id="interchange-flagged">
          {flagged.map((f) => (
            <li key={f.id} data-item={f.id} data-kind={f.kind}>
              <strong>{capital(interchangePartWords(names[f.id] ?? ""))}</strong>: {f.reason}
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <button type="button" id="interchange-build" disabled={busy || why !== null} title={why ?? warn ?? "Store the draft as a plan, then build all of it with the plan's build. Undo takes back the build and leaves the plan."} onClick={() => void interchangeTool.build()}>
          Build
        </button>
        <button type="button" id="interchange-keep" disabled={busy || !result?.ok} title="Store the draft as a plan, to build later or edit with the plan tools" onClick={() => void interchangeTool.keep()}>
          Keep as plan
        </button>
        <button type="button" id="interchange-discard" disabled={busy} title="Drop the draft (Esc)" onClick={() => interchangeTool.discard()}>
          Discard
        </button>
      </div>
      {why !== null && result?.ok && (
        <p className="hint bad" id="interchange-why">
          {why}
        </p>
      )}
      {warn && (
        <p className="hint no-undo" id="interchange-no-undo">
          {warn}
        </p>
      )}
      {note && (
        <p className="hint bad" id="interchange-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/**
 * The roundabout tool's draft (M5.6-16), at the top of the panel while one
 * is open: the ring's radius (the handle on the map moves it too), its
 * lanes, and its cost with the buildings it takes, priced by the sim from
 * items that are not stored. "Build" and "Keep as plan" store it as one plan.
 */
function RoundaboutDraftSection({ version }: { version: number }) {
  const { mirror, roundaboutTool } = useServices();
  const draft = useUi((s) => s.roundaboutDraft);
  const busy = useUi((s) => s.roundaboutBusy);
  const note = useUi((s) => s.roundaboutNote);
  if (!draft) return null;
  void version;
  const result = roundaboutTool.current();
  // The last ring that fitted while this one is refused: the slider stays, so a radius that went too far can come back.
  const ring = roundaboutTool.measured();
  const shown = result?.ok ? mirror.draftPreview(result.items) : null;
  const preview = shown?.preview.ok ? shown.preview : null;
  const columns: Column[] = [{ id: "draft", heading: "Roundabout draft", shown }];
  const names = result?.ok ? result.names : [];
  const flagged = preview ? flaggedItems(preview) : [];
  const pricing = !result?.ok ? null : !shown ? "Pricing the draft…" : !shown.current ? "Pricing the draft again for the city as it is now…" : null;
  const first = flagged[0];
  const part = (id: number) => (names[id] === "cut" ? "road cut back to the ring" : "ring");
  const why = !result ? "There is no draft open" : !result.ok ? result.reason : (pricing ?? (first ? `The ${part(first.id)} cannot be built: ${first.reason}` : shown ? buildRefusal(shown.preview) : null));
  const warn = shown?.current && preview ? noUndoWarning(preview) : null;
  const radius = draft.radius ?? ring?.radius ?? 0;
  const lanes = draft.lanes ?? ring?.lanes ?? 1;
  return (
    <div
      className="interchange-draft roundabout-draft"
      id="roundabout-draft"
      data-ok={String(result?.ok ?? false)}
      data-items={String(names.length)}
      data-radius={String(radius)}
      data-lanes={String(lanes)}
      data-net={preview ? String(preview.netCost) : ""}
      data-taken={preview ? String(preview.eminentDomain.buildings.length) : ""}
      data-current={String(shown?.current ?? false)}
    >
      <h3>Roundabout draft</h3>
      {ring && (
        <label className="interchange-length" data-which="radius" data-value={String(radius)}>
          <span>
            Ring radius, {radius} m ({Math.round(radius * 2)} m across)
          </span>
          <input type="range" id="roundabout-radius" min={ring.smallest} max={ring.largest} step={RADIUS_STEP} value={radius} onChange={(e) => roundaboutTool.setRadius(Number(e.target.value))} />
        </label>
      )}
      <div className="actions" role="group" aria-label="Lanes">
        {RING_LANES.map((n) => (
          <button key={n} type="button" className="roundabout-lanes" data-lanes={n} aria-pressed={lanes === n} onClick={() => roundaboutTool.setLanes(n)}>
            {n} {n === 1 ? "lane" : "lanes"}
          </button>
        ))}
      </div>
      {result && !result.ok && (
        <p className="hint bad" id="roundabout-refused" role="status">
          {result.reason}
        </p>
      )}
      {result?.ok && <CostTable columns={columns} />}
      {flagged.length > 0 && (
        <ul className="plan-flagged" id="roundabout-flagged">
          {flagged.map((f) => (
            <li key={f.id} data-item={f.id} data-kind={f.kind}>
              <strong>{capital(part(f.id))}</strong>: {f.reason}
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <button type="button" id="roundabout-build" disabled={busy || why !== null} title={why ?? warn ?? "Store the draft as a plan, then build all of it with the plan's build. Undo takes back the build and leaves the plan."} onClick={() => void roundaboutTool.build()}>
          Build
        </button>
        <button type="button" id="roundabout-keep" disabled={busy || !result?.ok} title="Store the draft as a plan, to build later or edit with the plan tools" onClick={() => void roundaboutTool.keep()}>
          Keep as plan
        </button>
        <button type="button" id="roundabout-discard" disabled={busy} title="Drop the draft (Esc)" onClick={() => roundaboutTool.discard()}>
          Discard
        </button>
      </div>
      {why !== null && result?.ok && (
        <p className="hint bad" id="roundabout-why">
          {why}
        </p>
      )}
      {warn && (
        <p className="hint no-undo" id="roundabout-no-undo">
          {warn}
        </p>
      )}
      {note && (
        <p className="hint bad" id="roundabout-note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** Puts tool `tool` away as its own button would. */
function toolOff(s: ReturnType<typeof useServices>, tool: string | null): void {
  if (tool === "road") s.roadTool.toggle();
  else if (tool === "grid") s.gridTool.toggle();
  else if (tool === "bulldoze") s.bulldozeTool.toggle();
  else if (tool === "upgrade") s.editTool.toggle("upgrade");
  else if (tool === "zone") s.zoneTool.toggle();
  else if (tool === "landmark") s.landmarkTool.toggle();
  else if (tool === "stop") s.stopTool.toggle();
  else if (tool === "station") s.stationTool.leave();
  else if (tool === "line") s.lineTool.leave();
  else if (tool === "interchange") s.interchangeTool.toggle();
  else if (tool === "roundabout") s.roundaboutTool.toggle();
  else if (tool === "junction") s.junctionTool.toggle();
  else if (tool === "route") s.routeTool.toggle();
  if (useUi.getState().tool !== null) useUi.setState({ tool: null });
}

/**
 * The panel, beside the map while the Plan switch is on. Ids and data
 * attributes carry the figures as whole dollars, for tests.
 */
export function PlanPanel() {
  const planOn = useUi((s) => s.planOn);
  return planOn ? <OpenPlanPanel /> : null;
}

function OpenPlanPanel() {
  const services = useServices();
  const { mirror, planMode } = services;
  // The chosen plan is read through `planMode.target()`, which checks it is live; subscribing re-renders when it changes.
  useUi((s) => s.planChosen);
  const compare = useUi((s) => s.planCompare);
  const picked = useUi((s) => s.planSelected);
  const selecting = useUi((s) => s.planSelecting);
  const tool = useUi((s) => s.tool);
  const hidden = useUi((s) => s.planHidden);
  const version = usePlanVersion();
  const plans = mirror.state?.plans;
  const ids = plans ? planIds(plans) : [];
  const target = planMode.target();
  const targetHidden = target !== null && hidden.includes(target);
  const whole = target === null ? null : mirror.planPreview(target);
  const part = target === null || picked.length === 0 ? null : mirror.planPreview(target, picked);
  const other = compare === null || compare === target ? null : mirror.planPreview(compare);
  const columns: Column[] = [];
  if (target !== null && plans) {
    columns.push({ id: "plan", heading: planName(plans, target), shown: whole });
    if (picked.length > 0) columns.push({ id: "selected", heading: `${picked.length} selected`, shown: part });
  }
  if (compare !== null && other !== null && plans) columns.push({ id: "compare", heading: planName(plans, compare), shown: other });
  const flagged = whole?.preview.ok ? flaggedItems(whole.preview) : [];
  return (
    <section className="panel plan-panel" id="plan-panel" aria-label="Plans" data-version={version} data-plan={target ?? ""} data-selected={picked.join(",")}>
      <h2>Plans</h2>
      <InterchangeDraftSection version={version} />
      <RoundaboutDraftSection version={version} />
      {/* Which plan the next click with a road tool draws into (M5-04), here since the panel opens with the switch. */}
      <p className="plan-target" id="plan-target">
        Drawing into{" "}
        {target === null || !plans ? (
          <span className="hint" id="plan-target-name">
            A new plan, made on the next click
          </span>
        ) : (
          <>
            <span id="plan-target-name">
              {planName(plans, target)} · {planItemCount(plans, target) === 1 ? "1 item" : `${planItemCount(plans, target)} items`}
            </span>{" "}
            <button
              type="button"
              id="plan-shown"
              aria-pressed={!targetHidden}
              title="Show or hide this plan on your map. Other players choose for themselves."
              onClick={() => planMode.setShown(target, targetHidden)}
            >
              {targetHidden ? "Hidden" : "Shown"}
            </button>
          </>
        )}
      </p>
      {ids.length === 0 ? (
        <p className="hint">No plans yet. Draw with the road, grid, upgrade or bulldoze tool to start one.</p>
      ) : (
        <ul className="plan-list" id="plan-list">
          {ids.map((id) => (
            <PlanRow key={id} id={id} version={version} />
          ))}
        </ul>
      )}
      <div className="actions">
        <button type="button" id="plan-new" disabled={target === null} title="The next click with a road tool starts a new plan" onClick={() => planMode.startNew()}>
          New plan
        </button>
      </div>
      {target !== null && (
        <>
          <h3>Cost</h3>
          <CostTable columns={columns} />
          {whole && !whole.current && <p className="hint" id="plan-pricing">Pricing again for the city as it is now…</p>}
          {flagged.length > 0 && (
            <ul className="plan-flagged" id="plan-flagged">
              {flagged.map((f) => (
                <li key={f.id} data-item={f.id} data-kind={f.kind}>
                  <strong>{ITEM_WORDS[f.kind] ?? f.kind}</strong>: {f.reason}
                </li>
              ))}
            </ul>
          )}
          <h3>Build</h3>
          <div className="actions">
            <button
              type="button"
              id="plan-select"
              aria-pressed={selecting && tool === null}
              title="Click or drag over this plan's items on the map to pick them, then build the ones picked"
              onClick={() => {
                if (selecting && tool === null) planMode.setSelecting(false);
                else {
                  // Picking is for the map with no tool on: the tool on is put away as its own button would.
                  toolOff(services, tool);
                  planMode.setSelecting(true);
                }
              }}
            >
              Select items
            </button>
            <button type="button" id="plan-clear-selection" disabled={picked.length === 0} onClick={() => planMode.clearSelection()}>
              Clear selection
            </button>
            <button
              type="button"
              id="plan-remove-selected"
              disabled={picked.length === 0}
              title="Take the items picked out of the plan. Free, and undo puts them back."
              onClick={() => void services.sendCommand("RemovePlanItems", { plan: target, items: [...picked] })}
            >
              Remove selected
            </button>
          </div>
          <BuildButtons key={target} plan={target} whole={whole} part={part} picked={picked} />
        </>
      )}
    </section>
  );
}
