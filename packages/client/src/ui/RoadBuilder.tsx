import { useState } from "react";
import {
  CUSTOM_TYPE_BASE,
  ROAD_CUSTOM_TYPES,
  ROAD_TYPES,
  ROAD_WIDTH_CLASSES,
  customTypeRows,
  roadTypeUses,
  roadTypesOf,
  type RoadNumbers,
  type RoadType,
} from "@city-council/sim";
import { TOOL_ROAD_TYPES } from "../tools/road-tool";
import { useLockNote, useServices, useSim, type MirrorState } from "./hooks";
import {
  BUILDER_KINDS,
  KIND_LABELS,
  clear,
  draftOf,
  figuresOf,
  fill,
  flip,
  join,
  joinPartner,
  junctionRule,
  kindName,
  kindProblem,
  pickClass,
  problemsOf,
  sectionOf,
  sectionOfRow,
  spellingsOf,
  split,
  splitProblem,
  splits,
  zoningText,
  type BuilderKind,
  type SectionPiece,
} from "./road-builder";
import { setBuilderDraft, setBuilderName, toggleBuilder, usePanelOrder, useUi } from "./store";

// The road builder (M5.6-07, PRD "The builder"): the player fills a class's
// slots, sees what a road of them carries and costs, names it and saves it
// with `CreateRoadType`. The figures and the rules are the sim's own
// (road-builder.ts). Below, the city's own types with what uses them, and
// the built-in ones, each viewed read-only and copied as a start.

const CLASS_LABELS: Record<string, string> = { small: "Small", medium: "Medium", large: "Large" };
const SLOT_METRES = ROAD_WIDTH_CLASSES.slotWidth;
/** SVG units a half slot is drawn across, and the section's height. */
const HALF_W = 18;
const SECTION_H = 46;

const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** "2 lanes forward, 1 back", or "2 lanes one way". */
function lanesText(n: RoadNumbers): string {
  if (n.oneWay) return `${n.lanes} ${n.lanes === 1 ? "lane" : "lanes"} one way`;
  return `${n.lanesForward} forward, ${n.lanesBackward} back`;
}

/** A cross-section drawn from a row, left to right looking forward. Pieces with a `pick` are buttons. */
export function CrossSection({ pieces, label, selected, pick }: { pieces: SectionPiece[]; label: string; selected?: number | null; pick?: (piece: SectionPiece) => void }) {
  const halves = pieces.reduce((m, p) => Math.max(m, p.at + p.span), 0);
  const width = halves * HALF_W;
  return (
    <svg className="rb-section" viewBox={`0 0 ${width} ${SECTION_H}`} role="img" aria-label={label} data-slots={pieces.map((p) => (p.kind ?? "empty") + (p.span === 1 ? "-half" : "") + (p.direction ? `-${p.direction}` : "")).join(",")}>
      {pieces.map((p) => {
        const x = p.at * HALF_W;
        const w = p.span * HALF_W;
        const on = selected === p.cell;
        return (
          <g key={p.cell} className={`rb-piece rb-${p.kind ?? "empty"}${on ? " rb-on" : ""}`} onClick={pick ? () => pick(p) : undefined}>
            <rect x={x + 0.5} y={0.5} width={w - 1} height={SECTION_H - 1} rx={2} />
            {p.direction && <path className="rb-arrow" d={p.direction === "forward" ? `M${x + w / 2},${SECTION_H * 0.28} l6,10 h-12 z` : `M${x + w / 2},${SECTION_H * 0.72} l6,-10 h-12 z`} />}
          </g>
        );
      })}
    </svg>
  );
}

/** What a road of the row carries and costs, as a definition list. */
function Figures({ n, id }: { n: RoadNumbers; id: string }) {
  return (
    <dl className="rb-figures" id={id} data-lanes={n.lanes} data-capacity={n.capacityPerLane * n.lanes} data-price={Math.round(n.buildCostPerMetre)} data-zoning={`${n.zoneLeft ? "L" : ""}${n.zoneRight ? "R" : ""}`}>
      <dt>Kind</dt>
      <dd>{kindName(n)}, {n.width} m</dd>
      <dt>Lanes</dt>
      <dd>{lanesText(n)}</dd>
      <dt>Capacity</dt>
      <dd>{(n.capacityPerLane * n.lanes).toLocaleString("en-US")} vehicles an hour</dd>
      <dt>Speed</dt>
      <dd>{n.speedKmh} km/h</dd>
      <dt>Zoning</dt>
      <dd>{zoningText(n)}</dd>
      <dt>Junctions</dt>
      <dd>{junctionRule(n)}</dd>
      <dt>Price</dt>
      <dd>{money(n.buildCostPerMetre)} a metre, upkeep {money(n.buildCostPerMetre * n.upkeepShare)} a metre a year</dd>
    </dl>
  );
}

/** The built-in types the panel lists: the ones the road tool draws. */
const BUILT_IN: readonly RoadType[] = ROAD_TYPES.filter((t) => (TOOL_ROAD_TYPES as readonly string[]).includes(t.id));

/** The city's custom types and the built-in ones, by number, from the copy's table. */
function useTypes(): { custom: RoadType[]; builtIn: readonly RoadType[] } {
  const table = useSim((s) => s?.roads.types ?? null);
  if (!table) return { custom: [], builtIn: BUILT_IN };
  const all = roadTypesOf({ types: table });
  return { custom: customTypeRows(table).map((row) => all[CUSTOM_TYPE_BASE + row]).filter((t): t is RoadType => t !== undefined), builtIn: BUILT_IN };
}

type Uses = { segments: number; items: number; undo: number };
const NO_USES: Uses = { segments: 0, items: 0, undo: 0 };

/**
 * What uses each type, counted with the sim's `roadTypeUses` only when the
 * log moves: roads, plans and the undo history change by commands alone, so
 * between two commands the counts stand, however many ticks pass.
 */
let usesCache: { at: number; uses: Map<number, string> } | null = null;

function usesKey(s: NonNullable<MirrorState>, index: number): string {
  const at = s.logOffset + s.log.length;
  if (usesCache?.at !== at) usesCache = { at, uses: new Map() };
  let key = usesCache.uses.get(index);
  if (key === undefined) {
    key = JSON.stringify(roadTypeUses(s as unknown as Parameters<typeof roadTypeUses>[0], index));
    usesCache.uses.set(index, key);
  }
  return key;
}

/** How many roads, plan items and undo records use type number `index`. */
function useUses(index: number): Uses {
  const key = useSim((s) => (s ? usesKey(s, index) : null));
  return key === null ? NO_USES : (JSON.parse(key) as Uses);
}

function CustomRow({ type, view }: { type: RoadType; view(id: string): void }) {
  const { sendCommand } = useServices();
  const uses = useUses(type.index);
  const [reason, setReason] = useState<string | null>(null);
  const inUse = uses.segments + uses.items;
  const why = inUse > 0 ? `Used by ${uses.segments} ${uses.segments === 1 ? "road" : "roads"} and ${uses.items} plan ${uses.items === 1 ? "item" : "items"}` : uses.undo > 0 ? `Named by ${uses.undo} ${uses.undo === 1 ? "change" : "changes"} you can still undo` : null;
  return (
    <li className="rb-type" data-type={type.id} data-roads={uses.segments} data-items={uses.items}>
      <button type="button" className="rb-type-name" onClick={() => view(type.id)} title="Open it in the builder, to copy">
        {type.name}
      </button>
      <span className="rb-type-figures">{lanesText(type)} · {money(type.buildCostPerMetre)}/m · {uses.segments} {uses.segments === 1 ? "road" : "roads"}, {uses.items} plan {uses.items === 1 ? "item" : "items"}</span>
      <button
        type="button"
        className="rb-delete"
        disabled={why !== null}
        title={why ?? `Delete ${type.name}`}
        onClick={() => {
          setReason(null);
          void sendCommand("DeleteRoadType", { type: type.id }).then((r) => setReason(r.ok ? null : r.reason));
        }}
      >
        Delete
      </button>
      {reason && <p className="rb-reason" role="alert">{reason}</p>}
    </li>
  );
}

/** One type, read-only: its section and figures, and Copy to start a new type from it. */
function TypeView({ type, back }: { type: RoadType; back(): void }) {
  return (
    <section className="rb-view" id="rb-view" aria-label={`${type.name}, read-only`} data-type={type.id}>
      <h3>{type.name}</h3>
      <p className="hint">{type.id.startsWith("custom:") ? "Your type" : "Built in"}: it cannot be changed. Copy it to start a new type from its slots.</p>
      <CrossSection pieces={sectionOfRow(type.class, type.slots)} label={`${type.name}'s slots`} />
      <Figures n={type} id="rb-view-figures" />
      <div className="actions">
        <button
          type="button"
          id="rb-copy"
          disabled={type.kind === "roundabout"}
          title={type.kind === "roundabout" ? "A roundabout's ring is one of the three built-in ring types only" : "Fill the builder's slots from this type"}
          onClick={() => {
            setBuilderDraft(draftOf(type.class, type.slots));
            back();
          }}
        >
          Copy
        </button>
        <button type="button" id="rb-back" onClick={back}>
          Back
        </button>
      </div>
    </section>
  );
}

function Editor() {
  const { sendCommand } = useServices();
  const draft = useUi((s) => s.builderDraft);
  const highwaysLock = useLockNote("highways");
  const highways: true | string = highwaysLock ?? true;
  const [selected, setSelected] = useState<number | null>(null);
  const name = useUi((s) => s.builderName);
  const [pending, setPending] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const problems = problemsOf(draft, highways);
  const figures = figuresOf(draft);
  const cell = selected === null ? undefined : draft.cells[selected];
  const set = (next: typeof draft) => {
    setBuilderDraft(next);
    setReason(null);
    setSaved(null);
  };
  const saveBlocked = pending ? "Saving" : problems.length > 0 ? "Fix the row first" : name.trim() === "" ? "Name the type first" : null;
  const save = () => {
    const slots = spellingsOf(draft);
    if (!slots || saveBlocked) return;
    setReason(null);
    setSaved(null);
    setPending(true);
    void sendCommand("CreateRoadType", { name, class: draft.classId, slots }).then((r) => {
      setPending(false);
      if (r.ok) {
        setSaved(name.trim());
        setBuilderName("");
      } else setReason(r.reason);
    });
  };
  const pieces = sectionOf(draft);
  return (
    <section className="rb-editor" aria-label="New road type">
      <div className="rb-classes" role="group" aria-label="Width class">
        {ROAD_WIDTH_CLASSES.classes.map((c) => (
          <button
            key={c.id}
            type="button"
            id={`rb-class-${c.id}`}
            aria-pressed={draft.classId === c.id}
            onClick={() => {
              const next = pickClass(draft, c.id);
              set(next);
              if (selected !== null && selected >= next.cells.length) setSelected(null);
            }}
          >
            {CLASS_LABELS[c.id] ?? c.id} {c.slots * SLOT_METRES} m
          </button>
        ))}
      </div>
      <CrossSection pieces={pieces} label="The new type's slots, left to right looking forward" selected={selected} pick={(p) => setSelected(p.cell)} />
      <div className="rb-slots" role="group" aria-label="Slots, left to right">
        {pieces.map((p) => {
          const what = p.kind ? `${KIND_LABELS[p.kind as BuilderKind] ?? p.kind}${p.direction ? `, ${p.direction}` : ""}` : "empty";
          return (
            <button key={p.cell} type="button" id={`rb-slot-${p.cell}`} className={`rb-slot${p.span === 1 ? " rb-half" : ""}`} data-kind={p.kind ?? ""} aria-pressed={selected === p.cell} aria-label={`Slot ${p.cell + 1}${p.span === 1 ? ", a half" : ""}: ${what}`} onClick={() => setSelected(p.cell)}>
              {p.cell + 1}
            </button>
          );
        })}
      </div>
      {selected !== null && cell ? (
        <div className="rb-fill" role="group" aria-label={`Fill slot ${selected + 1}`}>
          {BUILDER_KINDS.map((kind) => {
            const halfOnly = cell.half && !splits(kind);
            const why = halfOnly ? `A ${KIND_LABELS[kind].toLowerCase()} is always a whole slot` : kindProblem(draft, kind, highways, selected);
            return (
              <button key={kind} type="button" id={`rb-kind-${kind}`} aria-pressed={cell.kind === kind} disabled={why !== null} title={why ?? `Make it ${KIND_LABELS[kind].toLowerCase()}`} onClick={() => set(fill(draft, selected, kind, highways))}>
                {KIND_LABELS[kind]}
              </button>
            );
          })}
          <span className="rb-cell-actions">
            {cell.direction !== null && (
              <button type="button" id="rb-flip" onClick={() => set(flip(draft, selected))}>
                Flip direction
              </button>
            )}
            {cell.half ? (
              <button
                type="button"
                id="rb-join"
                disabled={joinPartner(draft, selected) === null}
                title={joinPartner(draft, selected) === null ? "No half beside it to join" : "Join with the half beside it"}
                onClick={() => {
                  const other = joinPartner(draft, selected);
                  set(join(draft, selected));
                  if (other !== null) setSelected(Math.min(selected, other));
                }}
              >
                Join halves
              </button>
            ) : (
              <button type="button" id="rb-split" disabled={splitProblem(draft, selected) !== null} title={splitProblem(draft, selected) ?? "Split into two 1.5 m halves"} onClick={() => set(split(draft, selected))}>
                Split in halves
              </button>
            )}
            <button type="button" id="rb-clear" onClick={() => set(clear(draft, selected))}>
              Clear
            </button>
          </span>
        </div>
      ) : (
        <p className="hint">Pick a slot, then what goes in it. A side can be zoned when its outermost slot is a sidewalk.</p>
      )}
      {figures ? (
        <Figures n={figures} id="rb-figures" />
      ) : (
        <ul className="rb-problems" id="rb-problems" aria-live="polite">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="rb-save">
        <label htmlFor="rb-name">Name</label>
        <input id="rb-name" type="text" maxLength={ROAD_CUSTOM_TYPES.maxNameLength} value={name} onChange={(e) => {
            setBuilderName(e.target.value);
            setReason(null);
            setSaved(null);
          }} onKeyDown={(e) => e.key === "Enter" && save()} />
        <button type="button" id="rb-save" disabled={saveBlocked !== null} title={saveBlocked ?? "Save the type for this city"} onClick={save}>
          Save
        </button>
        <button type="button" id="rb-cancel" title="Drop this type and close the road builder" onClick={toggleBuilder}>
          Cancel
        </button>
      </div>
      <p className="hint" id="rb-save-note">A type cannot be changed once it is saved: to change a road, make a new type and upgrade to it.</p>
      {reason && (
        <p className="rb-reason" id="rb-reason" role="alert">
          {reason}
        </p>
      )}
      {saved && (
        <p className="hint" id="rb-saved" role="status">
          Saved {saved}.
        </p>
      )}
    </section>
  );
}

function BuilderBody() {
  const { custom, builtIn } = useTypes();
  const [viewing, setViewing] = useState<string | null>(null);
  const shown = viewing ? [...custom, ...builtIn].find((t) => t.id === viewing) : undefined;
  return (
    <>
      <div className="stats-sticky">
        <div className="stats-title">
          <h2>Road builder</h2>
          <button type="button" className="stats-close" aria-label="Close the road builder" onClick={toggleBuilder}>
            ×
          </button>
        </div>
      </div>
      {shown ? <TypeView type={shown} back={() => setViewing(null)} /> : <Editor />}
      <h3>Your types</h3>
      {custom.length === 0 ? (
        <p className="hint" id="rb-no-custom">None yet. A saved type is the city's, for every player.</p>
      ) : (
        <ul className="rb-types" id="rb-custom">
          {custom.map((t) => (
            <CustomRow key={t.id} type={t} view={setViewing} />
          ))}
        </ul>
      )}
      <h3>Built-in types</h3>
      <ul className="rb-types" id="rb-builtin">
        {builtIn.map((t) => (
          <li key={t.id} className="rb-type" data-type={t.id}>
            <button type="button" className="rb-type-name" onClick={() => setViewing(t.id)} title="Open it read-only, to copy">
              {t.name}
            </button>
            <span className="rb-type-figures">
              {lanesText(t)} · {money(t.buildCostPerMetre)}/m
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The road builder panel, in the column under the top bar's buttons. */
export function RoadBuilder() {
  const open = useUi((u) => u.builderOpen);
  const order = usePanelOrder("builder");
  return (
    <section id="road-builder" className="panel stats-panel road-builder" aria-label="Road builder" hidden={!open} style={{ order }}>
      {open && <BuilderBody />}
    </section>
  );
}
