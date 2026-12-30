import { useEffect, useState, type ReactNode } from "react";
import { AUTO_LEVEL, CUSTOM_TYPE_BASE, ROAD_KIND_UNLOCKS, ROAD_TYPES, customTypeRows, roadTypesOf, type RoadType } from "@city-council/sim";
import { GUIDES, PAIR_GAPS } from "../tools/config";
import { DRAW_MODES, LEVEL_LABELS, PAIR_NOT_CONTINUOUS, ROAD_LEVELS_ORDER, pairGapMetres, type DrawMode } from "../tools/road-tool";
import { GridPanel } from "./GridPanel";
import { useLockNote, useServices, useSim } from "./hooks";
import { ROAD_SIZES, roadPicture, roadPrice, roadSpec, sizeLabel, sizeOf, typesOf, type RoadSize } from "./road-cards";
import { UnlockButton } from "./UnlockButton";
import { toggleBuilder, useUi } from "./store";

export const TYPE_KEYS: Record<string, string> = {
  street: "Z",
  avenue: "X",
  oneWay: "C",
  highway: "J",
  highwayRamp: "I",
  largeAvenue: "Shift X",
  oneWay3: "Shift C",
  highwayOneWay: "Shift J",
};

const MODES: Record<DrawMode, { label: string; key: string; title: string }> = {
  straight: {
    label: "Straight",
    key: "T",
    title: "Straight: click the start, then the end",
  },
  curved: {
    label: "Curved",
    key: "Y",
    title: "Curved: click the start, a point that sets the direction, then the end",
  },
  continuous: {
    label: "Continuous",
    key: "U",
    title: "Continuous: each click ends one segment and starts the next",
  },
};

const PAIR_TITLE = "Parallel (8): one line draws two parallel roads, the gap between them from the button beside it. One-ways run opposite ways, keeping right; Swap turns them round.";
const PAIR_NOT_GRID = "Parallel roads are not drawn by the grid tool";
const GRID_TITLE = "Grid (G): drag along one side of the grid, move to set how far it reaches, click, then Confirm or press Enter. Alt draws the side free-hand.";
const ROUNDABOUT_TITLE =
  "Roundabout (Shift U): point at a ground junction of three to five roads to see the ring that fits and the corner lots it takes. Click to draft it, drag its handle to change its size, pick its lanes, then build it or keep it as a plan.";
const JUNCTION_TITLE =
  "Road signs (Shift T): point at a junction to see how long it holds a car up, and click it to choose traffic lights, yield signs or a main road the others yield to. Free, and Undo takes it back.";
const INTERCHANGE_TITLE =
  "Interchange (Shift I): point at a highway crossing a road on another level, or ending on another highway, to see the interchange that fits. Click to draft it, drag its handles, then build it or keep it as a plan.";
const UPGRADE_TITLE =
  "Upgrade (V): click a road to change it to the type picked. Shift takes the whole road, a drag takes several, and a right-click reverses a one-way. An upgrade keeps a road at its level: to raise or lower one, bulldoze it and build it again.";

/**
 * Where a road being drawn has got to, on the road menu for tests: the
 * menu no longer explains each step in words (issue #332), since the
 * buttons' tooltips say how each mode draws.
 */
function roadStep(mode: DrawMode, drawing: boolean, curving: boolean): string {
  if (!drawing) return "start";
  if (mode === "curved") return curving ? "end" : "direction";
  return mode === "continuous" ? "next" : "end";
}

/**
 * The city's own road types, in the order they were made, and every type
 * by id, built-in or custom, from the copy's table (M5.6-07).
 */
export function useRoadTypes(): { custom: RoadType[]; byId: (id: string) => RoadType | undefined } {
  const table = useSim((s) => s?.roads.types ?? null);
  if (!table) return { custom: [], byId: (id) => ROAD_TYPES.find((t) => t.id === id) };
  const all = roadTypesOf({ types: table });
  const custom = customTypeRows(table)
    .map((row) => all[CUSTOM_TYPE_BASE + row])
    .filter((t): t is RoadType => t !== undefined);
  return { custom, byId: (id) => ROAD_TYPES.find((t) => t.id === id) ?? custom.find((t) => t.id === id) };
}

/** One labelled row of the tray's options: its label, then its buttons. */
function OptionRow({ label, id, name, children }: { label: string; id: string; name?: string; children: ReactNode }) {
  return (
    <div className={`menu-group ${id}`} role="group" aria-label={name ?? label}>
      <span className="group-label">{label}</span>
      <div className="menu-buttons">{children}</div>
    </div>
  );
}

/**
 * A plan view of a road of type `type`, drawn from its row (M5.6-07): each
 * slot a stripe to scale, the lanes' lines between them and an arrow on
 * each lane the way it runs, so two types that differ by one slot differ
 * here too.
 */
export function RoadPicture({ type }: { type: RoadType }) {
  const shape = roadPicture(type);
  const height = shape.frame;
  return (
    <svg className="road-picture" viewBox={`0 0 ${shape.frame} ${height}`} aria-hidden="true" focusable="false" data-width={shape.width} data-slots={shape.stripes.map((p) => p.kind + (p.width < 3 ? "-half" : "") + (p.direction ? `-${p.direction}` : "")).join(",")}>
      {shape.stripes.map((p, i) => (
        <rect key={i} x={p.x} y={0} width={p.width} height={height} className={`slot-${p.kind}`} />
      ))}
      {shape.lines.map((l, i) => (
        <path key={i} d={`M${l.x} 0V${height}`} className={l.kind === "centre" ? "marking" : "marking dashed"} />
      ))}
      {shape.stripes.map((p, i) =>
        p.direction === null ? null : (
          <path key={i} className="arrow" d={p.direction === "forward" ? `M${p.x + p.width / 2} ${height * 0.3}l${p.width * 0.3} 4h${-p.width * 0.6}z` : `M${p.x + p.width / 2} ${height * 0.7}l${p.width * 0.3} -4h${-p.width * 0.6}z`} />
        ),
      )}
    </svg>
  );
}

/** A road type's card: picture, name, key, lanes and speed, and its price, or the population that opens it. */
function RoadCard({ type, picked, ready, onPick }: { type: RoadType; picked: boolean; ready: boolean; onPick: () => void }) {
  const unlock = ROAD_KIND_UNLOCKS[type.kind];
  const locked = useLockNote(unlock) !== null;
  const key = TYPE_KEYS[type.id];
  return (
    <UnlockButton
      unlock={unlock}
      id={`road-type-${type.id.replace(":", "-")}`}
      className="road-card"
      aria-pressed={picked}
      disabled={!ready}
      data-type={type.id}
      title={key ? `${type.name} (${key})` : type.name}
      onClick={onPick}
    >
      <RoadPicture type={type} />
      <span className="road-card-name">
        <span className="label">{type.name}</span> {key && <kbd>{key.replace("Shift ", "⇧")}</kbd>}
        {!locked && <span className="road-card-price">{roadPrice(type)}</span>}
      </span>
      <span className="road-card-spec">{roadSpec(type)}</span>
    </UnlockButton>
  );
}

/**
 * The road tray (#669, after Cities: Skylines): over the dock while the
 * road, upgrade or grid tool is on, no taller than the menu it replaced so
 * it keeps off the map. On its left every option shows at once, with no
 * tabs: build or upgrade, the level, the shape, which takes in the grid,
 * and the snapping guides. On the right, the road types as cards under
 * Small, Medium and Large tabs, which open on the type picked.
 */
export function RoadTray() {
  const { roadTool, gridTool, editTool, interchangeTool, roundaboutTool, junctionTool } = useServices();
  const ready = useSim((s) => s !== null);
  const tool = useUi((s) => s.tool);
  const roadType = useUi((s) => s.roadType);
  const picks = useUi((s) => s.roadTypePicks);
  const roadMode = useUi((s) => s.roadMode);
  const roadLevel = useUi((s) => s.roadLevel);
  const drawing = useUi((s) => s.roadStart !== null);
  const curving = useUi((s) => s.roadControl !== null);
  const guides = useUi((s) => s.guides);
  const active = tool === "road";
  const pair = useUi((s) => s.roadPair);
  const pairGap = useUi((s) => s.roadPairGap);
  const pairSwap = useUi((s) => s.roadPairSwap);
  const gridding = tool === "grid";
  const editing = tool === "upgrade";
  const interchanging = tool === "interchange";
  const ringing = tool === "roundabout";
  const switching = tool === "junction";
  // The Parallel switch works with straight and curved drawing only, so it is off in continuous mode and in the grid (M5.6-10).
  const pairBlocked = gridding ? PAIR_NOT_GRID : active && roadMode === "continuous" ? PAIR_NOT_CONTINUOUS : null;
  const pairOn = pair && pairBlocked === null && active;

  // The tab follows the type picked, by key or by card, until the player opens another.
  const builderOpen = useUi((s) => s.builderOpen);
  const [tab, setTab] = useState<RoadSize | null>(null);
  useEffect(() => setTab(null), [roadType, picks]);
  const { custom, byId } = useRoadTypes();
  const sizes = ROAD_SIZES;
  const shown = tab ?? sizeOf(roadType, custom) ?? sizes[0] ?? "small";
  // A tab can hold more cards than fit, so the card picked by key scrolls into view.
  useEffect(() => {
    document.getElementById(`road-type-${roadType.replace(":", "-")}`)?.scrollIntoView({ block: "nearest" });
  }, [roadType, shown]);

  // A type the city has not opened cannot stay picked: a new or loaded city goes back to streets (M5-06). Nor can a custom type that is gone (M5.6-07).
  const pickedType = byId(roadType);
  const typeLocked = useLockNote(pickedType ? ROAD_KIND_UNLOCKS[pickedType.kind] : undefined) !== null;
  const typeGone = ready && pickedType === undefined;
  useEffect(() => {
    if (typeLocked || typeGone) roadTool.dropLockedType(typeGone);
  }, [typeLocked, typeGone, roadTool]);

  // Build goes back to drawing roads in the shape picked; Upgrade and Grid go back to drawing roads when clicked again.
  const build = () => {
    if (!active) roadTool.pickMode(roadMode);
  };
  const upgrade = () => {
    editTool.toggle("upgrade");
    if (editing) roadTool.toggle();
  };
  const interchange = () => {
    interchangeTool.toggle();
    if (interchanging) roadTool.toggle();
  };
  const roundabout = () => {
    roundaboutTool.toggle();
    if (ringing) roadTool.toggle();
  };
  const junction = () => {
    junctionTool.toggle();
    if (switching) roadTool.toggle();
  };
  const grid = () => {
    gridTool.toggle();
    if (gridding) roadTool.toggle();
  };

  return (
    <div className="panel tool-menu road-tray" id="road-menu" aria-label="Road tool options" data-step={active ? roadStep(roadMode, drawing, curving) : undefined}>
      <div className="tray-options">
        <OptionRow label="Action" id="actions">
          <button type="button" id="road-build" aria-pressed={active || gridding} disabled={!ready} title="Build: draw new roads" onClick={build}>
            Build
          </button>
          <button type="button" id="upgrade-tool" aria-pressed={editing} disabled={!ready} title={UPGRADE_TITLE} onClick={upgrade}>
            Upgrade <kbd>V</kbd>
          </button>
          <UnlockButton unlock={ROAD_KIND_UNLOCKS.highway} id="interchange-tool" aria-pressed={interchanging} disabled={!ready} title={INTERCHANGE_TITLE} onClick={interchange}>
            Interchange <kbd>⇧I</kbd>
          </UnlockButton>
          <button type="button" id="roundabout-tool" aria-pressed={ringing} disabled={!ready} title={ROUNDABOUT_TITLE} onClick={roundabout}>
            Roundabout <kbd>⇧U</kbd>
          </button>
        </OptionRow>
        {/* The level the road is drawn at (M5-08). Either button turns road drawing on. */}
        <OptionRow label="Level" id="road-levels-row">
          <span className="road-levels" id="road-levels" role="group" aria-label="Level">
            <button
              type="button"
              id="road-level-down"
              disabled={!ready || roadLevel === ROAD_LEVELS_ORDER[0]}
              title="Lower (4): the road being drawn goes down a level, to the ground and then a tunnel, which opens the underground view. Part way through a road it makes a ramp from the start."
              onClick={() => roadTool.stepLevel(-1)}
            >
              Lower <kbd>4</kbd>
            </button>
            <span className="road-level" id="road-level" data-level={roadLevel}>
              {LEVEL_LABELS[roadLevel] ?? roadLevel}
            </span>
            <button
              type="button"
              id="road-level-up"
              disabled={!ready || roadLevel === ROAD_LEVELS_ORDER[ROAD_LEVELS_ORDER.length - 1]}
              title="Raise (5): the road being drawn goes up a level, out of a tunnel, which closes the underground view, then to elevated level 1 and 2. Part way through a road it makes a ramp from the start."
              onClick={() => roadTool.stepLevel(1)}
            >
              Raise <kbd>5</kbd>
            </button>
            <button
              type="button"
              id="road-level-auto"
              aria-pressed={roadLevel === AUTO_LEVEL}
              disabled={!ready}
              title="Auto: the road runs on one even grade from where it starts to where it ends instead of following the ground. Where that line runs deep under a hill it becomes a tunnel, and where it runs high over a valley or water a bridge. Lower or Raise leaves Auto."
              onClick={() => roadTool.toggleAuto()}
            >
              Auto
            </button>
          </span>
        </OptionRow>
      {/* Every row in one column, labels aligned (Artur, Dec 18). Grid and Parallel draw more than one road from a drag: tools under the shapes, not shapes (#821). */}
        <OptionRow label="Shape" id="draw-modes">
          {DRAW_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              id={`draw-mode-${mode}`}
              aria-pressed={active && roadMode === mode}
              disabled={!ready}
              title={`${MODES[mode].title} (${MODES[mode].key})`}
              onClick={() => roadTool.pickMode(mode)}
            >
              {MODES[mode].label} <kbd>{MODES[mode].key}</kbd>
            </button>
          ))}
        </OptionRow>
        <OptionRow label="Tools" name="Road tools" id="road-tools">
          <button type="button" id="grid-tool" aria-pressed={gridding} disabled={!ready} title={GRID_TITLE} onClick={grid}>
            Grid <kbd>G</kbd>
          </button>
          {/* Parallel (M5.6-10): a switch on straight and curved drawing, not a mode of its own. */}
          <button
            type="button"
            id="road-parallel"
            aria-pressed={pairOn}
            disabled={!ready || pairBlocked !== null}
            title={pairBlocked ?? PAIR_TITLE}
            onClick={() => roadTool.togglePair()}
          >
            Parallel <kbd>8</kbd>
          </button>
          {pairOn && (
            <>
              <button type="button" id="road-parallel-gap" data-gap={pairGapMetres(pairGap)} title="Gap between the two roads' edges (9): steps through the presets" onClick={() => roadTool.stepPairGap()}>
                {PAIR_GAPS[pairGap]?.label} <kbd>9</kbd>
              </button>
              <button type="button" id="road-parallel-swap" aria-pressed={pairSwap} title="Swap (0): turns both one-ways round" onClick={() => roadTool.swapPair()}>
                Swap <kbd>0</kbd>
              </button>
            </>
          )}
          <button type="button" id="junction-tool" aria-pressed={switching} disabled={!ready} title={JUNCTION_TITLE} onClick={junction}>
            Road signs <kbd>⇧T</kbd>
          </button>
        </OptionRow>
        <OptionRow label="Snapping" id="guides">
          {GUIDES.map((g) => (
            <button key={g.id} type="button" id={`guide-${g.id}`} aria-pressed={guides[g.id]} title={g.title} onClick={() => roadTool.toggleGuide(g.id)}>
              {g.label}
            </button>
          ))}
        </OptionRow>
        {gridding && <GridPanel />}
      </div>
      <div className="tray-roads">
        <div className="road-sizes" role="tablist" aria-label="Road sizes">
          {sizes.map((size) => (
            <button
              key={size}
              type="button"
              role="tab"
              id={`road-size-${size}`}
              aria-selected={shown === size}
              aria-controls="road-types"
              tabIndex={shown === size ? 0 : -1}
              onClick={() => setTab(size)}
              onKeyDown={(e) => {
                // Arrow keys move between the tabs, as in any tab list, and do not pan the camera; Tab goes on to the cards.
                const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                if (by === 0) return;
                e.preventDefault();
                e.stopPropagation();
                const next = sizes[(sizes.indexOf(size) + by + sizes.length) % sizes.length] ?? size;
                setTab(next);
                document.getElementById(`road-size-${next}`)?.focus();
              }}
            >
              {sizeLabel(size)} <span className="count">{typesOf(size, custom).length}</span>
            </button>
          ))}
          <button type="button" className="road-builder-open" id="road-builder-open" aria-expanded={builderOpen} aria-controls="road-builder" aria-label="Road builder" title="Road builder: make a road type of your own from a row of slots (Shift R)" onClick={toggleBuilder}>
            +
          </button>
        </div>
        <div className="menu-group road-types" id="road-types" role="tabpanel" aria-label="Road type" data-size={shown}>
          {typesOf(shown, custom).map((id) => {
            const type = byId(id);
            return type && <RoadCard key={id} type={type} picked={roadType === id} ready={ready} onPick={() => roadTool.pickType(id)} />;
          })}
        </div>
      </div>
    </div>
  );
}
