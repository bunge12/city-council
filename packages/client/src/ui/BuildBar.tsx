import { useEffect, type ReactNode } from "react";
import { BUS_STATIONS, DENSITY_UNLOCKS, LANDMARKS, ZONING_BALANCE, type Unlock } from "@city-council/sim";
import { ZONE_DEPTHS, ZONE_MODES, type ZoneMode } from "../tools/zone-tool";
import { ICONS, IconLabel, ZONE_ICONS } from "./icons";
import { useLockNote, useServices, useSim } from "./hooks";
import { RoadTray } from "./RoadTray";
import { UnlockButton } from "./UnlockButton";
import { useUi } from "./store";

const ZONE_MODE_LABELS: Record<ZoneMode, { label: string; title: string }> = {
  fill: {
    label: "Fill",
    title:
      "Fill: hover a road and click to zone the strip on that side, as deep as the depth picked",
  },
  brush: {
    label: "Brush",
    title: "Brush: click or drag over cells to zone the ones under the pointer",
  },
};

/** One labelled row of buttons in a tool menu. */
function MenuGroup({
  label,
  id,
  children,
}: {
  label: string;
  id: string;
  children: ReactNode;
}) {
  return (
    <div className={`menu-group ${id}`} role="group" aria-label={label}>
      <span className="group-label">{label}</span>
      <div className="menu-buttons">{children}</div>
    </div>
  );
}

/**
 * The build dock along the bottom edge: one tile a tool, each with its
 * icon and name (#669, after Cities: Skylines), keys in the tooltips. The
 * road tile opens the road tray above it (RoadTray.tsx), which is hidden
 * while no road tool is on (issue 47). Upgrade is an action in the tray,
 * and the grid is a shape beside straight, curved and continuous. The
 * bulldozer and the zone tool open their menus above the dock too (issues
 * 116, #332). Undo has no button: it is Ctrl+Z or Cmd+Z.
 */
export function BuildBar() {
  const { roadTool, bulldozeTool, zoneTool, landmarkTool, stopTool, stationTool, lineTool, planMode } =
    useServices();
  const planOn = useUi((s) => s.planOn);
  const planNote = useUi((s) => s.planNote);
  const ready = useSim((s) => s !== null);
  const undoNote = useUi((s) => s.undoNote);
  const tool = useUi((s) => s.tool);
  // What a click with the Plan switch on sent builds nothing, so it is counted apart.
  const pending = useUi((s) => s.roadPending.filter((p) => !p.plan).length);
  const drafting = useUi((s) => s.roadPending.filter((p) => p.plan).length + s.gridPending.filter((p) => p.plan).length + s.editPending.filter((p) => p.plan).length + s.bulldozePending.filter((p) => p.plan).length);
  const note = useUi((s) => s.roadNote);
  const editPending = useUi((s) => s.editPending.filter((p) => !p.plan).length);
  const editNote = useUi((s) => s.editNote);
  const gridPending = useUi((s) => s.gridPending.filter((p) => !p.plan).length);
  const gridNote = useUi((s) => s.gridNote);
  const zonePick = useUi((s) => s.zonePick);
  const zoneDensity = useUi((s) => s.zoneDensity);
  const zoneErase = useUi((s) => s.zoneErase);
  const zoneMode = useUi((s) => s.zoneMode);
  const zoneDepth = useUi((s) => s.zoneDepth);
  const zonePending = useUi((s) => s.zonePending.length);
  const zoneNote = useUi((s) => s.zoneNote);
  const bulldozePending = useUi((s) => s.bulldozePending.filter((p) => !p.plan).length);
  const bulldozeNote = useUi((s) => s.bulldozeNote);
  const landmarkPick = useUi((s) => s.landmarkPick);
  const landmarkNote = useUi((s) => s.landmarkNote);
  const landmarkPending = useUi((s) => s.landmarkPending.length);
  const landmark = LANDMARKS.find((l) => l.id === landmarkPick);
  const placing = tool === "landmark";
  const stopNote = useUi((s) => s.stopNote);
  // A stop the line tool sends on the way is built like any other.
  const stopPending = useUi((s) => s.stopPending.length + s.linePlacing.length);
  const stopping = tool === "stop";
  const stationPick = useUi((s) => s.stationPick);
  const stationNote = useUi((s) => s.stationNote);
  const stationPending = useUi((s) => s.stationPending.length);
  const stationing = tool === "station";
  const lineNote = useUi((s) => s.lineNote);
  const lineSent = useUi((s) => s.lineSent.length);
  const lining = tool === "line";
  const zoning = tool === "zone";
  // A density the city has not opened yet cannot stay picked: a new or loaded city goes back to density 1 (M4-12).
  const pickedLocked = useLockNote(DENSITY_UNLOCKS[zoneDensity]) !== null;
  useEffect(() => {
    if (pickedLocked) zoneTool.dropLockedDensity();
  }, [pickedLocked, zoneTool]);
  const bulldozing = tool === "bulldoze";
  const active = tool === "road";
  const gridding = tool === "grid";
  const editing = tool === "upgrade";
  const interchanging = tool === "interchange";
  const ringing = tool === "roundabout";
  const switching = tool === "junction";
  const roadMenu = active || editing || gridding || interchanging || ringing || switching;

  const anyPending =
    pending + gridPending + bulldozePending + editPending + zonePending + landmarkPending + stopPending + stationPending + lineSent + drafting > 0;
  const interchangeNote = useUi((s) => s.interchangeNote);
  const roundaboutNote = useUi((s) => s.roundaboutNote);
  const junctionNote = useUi((s) => s.junctionNote);
  const shownNote = placing
    ? landmarkNote
    : stopping
    ? stopNote
    : stationing
    ? stationNote
    : lining
    ? lineNote
    : interchanging
    ? interchangeNote
    : ringing
    ? roundaboutNote
    : switching
    ? junctionNote
    : editing
    ? editNote
    : bulldozing
      ? bulldozeNote
      : gridding
        ? gridNote
        : zoning
          ? zoneNote
          : note;

  return (
    <section className="build-bar" id="build-bar" aria-label="Build">
      <div className="dock" role="group" aria-label="Tools">
        <div className="dock-slot">
          {roadMenu && <RoadTray />}
          <button
            type="button"
            className="tile"
            id="road-tool"
            aria-pressed={active}
            aria-expanded={roadMenu}
            aria-controls={roadMenu ? "road-menu" : undefined}
            disabled={!ready}
            title="Road tool (R): click to start a road and again to end it. 5 raises it a level and 4 lowers it, down to a tunnel and up to elevated level 2; a step while drawing makes a ramp from the start. Alt draws free-hand. Esc or a right-click drops it."
            onClick={() => roadTool.toggle()}
          >
            <IconLabel icon={ICONS.road} label="Road" />
          </button>
        </div>
        <div className="dock-slot">
          {zoning && (
            <div
              className="panel tool-menu"
              id="zone-menu"
              aria-label="Zone tool options"
            >
              <MenuGroup label="Zone" id="zone-picks">
                {ZONING_BALANCE.zones.map((z) => (
                  <button
                    key={z.id}
                    type="button"
                    id={`zone-${z.id}`}
                    aria-pressed={!zoneErase && zonePick === z.id}
                    title={z.name}
                    onClick={() => zoneTool.pickZone(z.id)}
                  >
                    <IconLabel icon={ZONE_ICONS[z.id]} label={z.name} />
                  </button>
                ))}
                <button
                  type="button"
                  id="zone-erase"
                  aria-pressed={zoneErase}
                  title="Erase: clear the zoning from cells"
                  onClick={() => zoneTool.toggleErase()}
                >
                  <IconLabel icon={ICONS.erase} label="Erase" />
                </button>
              </MenuGroup>
              {!zoneErase && (
                <MenuGroup label="Density" id="zone-densities">
                  {ZONING_BALANCE.densities.map((d) => (
                    <UnlockButton
                      key={d.level}
                      unlock={DENSITY_UNLOCKS[d.level]}
                      id={`zone-density-${d.level}`}
                      aria-pressed={zoneDensity === d.level}
                      title={`${d.name} density`}
                      onClick={() => zoneTool.pickDensity(d.level)}
                    >
                      {d.level} {d.name}
                    </UnlockButton>
                  ))}
                </MenuGroup>
              )}
              <MenuGroup label="Paint" id="zone-modes">
                {ZONE_MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    id={`zone-mode-${mode}`}
                    aria-pressed={zoneMode === mode}
                    title={ZONE_MODE_LABELS[mode].title}
                    onClick={() => zoneTool.pickMode(mode)}
                  >
                    <IconLabel icon={mode === "fill" ? ICONS.fill : ICONS.brush} label={ZONE_MODE_LABELS[mode].label} />
                  </button>
                ))}
              </MenuGroup>
              {zoneMode === "fill" && (
                <MenuGroup label="Depth" id="zone-depths">
                  {ZONE_DEPTHS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      id={`zone-depth-${d}`}
                      aria-pressed={zoneDepth === d}
                      title={`Fill ${d === 1 ? "1 cell" : `${d} cells`} back from the road ([ and ] step it)`}
                      onClick={() => zoneTool.setDepth(d)}
                    >
                      {d}
                    </button>
                  ))}
                </MenuGroup>
              )}
            </div>
          )}
          <button
            type="button"
            className="tile"
            id="zone-tool"
            aria-pressed={zoning}
            aria-expanded={zoning}
            aria-controls={zoning ? "zone-menu" : undefined}
            disabled={!ready}
            title="Zone (K): show the cells along every street and what each is zoned for, and paint zones on them"
            onClick={() => zoneTool.toggle()}
          >
            <IconLabel icon={ICONS.zone} label="Zone" />
          </button>
        </div>
        <div className="dock-slot">
          <button
            type="button"
            className="tile"
            id="stop-tool"
            aria-pressed={stopping}
            disabled={!ready}
            title="Bus stop (period key): point at a road to see the stop and its price, and click to place it, for both directions. The bulldozer removes stops."
            onClick={() => stopTool.toggle()}
          >
            <IconLabel icon={ICONS.stop} label="Bus stop" />
          </button>
        </div>
        {BUS_STATIONS.map((k) => (
          <div className="dock-slot" key={k.id}>
            <button
              type="button"
              className="tile"
              id={`station-tool-${k.lines}`}
              aria-label={k.name}
              aria-pressed={stationing && stationPick === k.id}
              disabled={!ready}
              title={`${k.name}: room for ${k.lines} bus lines on a lot of ${k.width} by ${k.depth} cells. Point at a road to see it and its price, and click to build it on the side the pointer is. The bulldozer removes it.`}
              onClick={() => stationTool.toggle(k.id)}
            >
              <IconLabel icon={k.lines > 6 ? ICONS.largeStation : ICONS.station} label={`Station ${k.lines}`} />
            </button>
          </div>
        ))}
        <div className="dock-slot">
          <button
            type="button"
            className="tile"
            id="line-tool"
            aria-pressed={lining}
            disabled={!ready}
            title="Bus line (comma key): click stops in order, or a road to place a stop there first. A click on the first stop closes a loop. Enter or a double click makes the line, a right click takes back the last stop, Esc drops it."
            onClick={() => lineTool.toggle()}
          >
            <IconLabel icon={ICONS.line} label="Bus line" />
          </button>
        </div>
        <div className="dock-slot">
          <button
            type="button"
            className="tile"
            id="bulldoze-tool"
            aria-pressed={bulldozing}
            disabled={!ready}
            title="Bulldozer (B): click to remove what is under the pointer. Shift takes the whole road, and a drag takes every thing of the kind it starts on."
            onClick={() => bulldozeTool.toggle()}
          >
            <IconLabel icon={ICONS.bulldoze} label="Bulldoze" />
          </button>
        </div>
        <div className="dock-slot">
          <button
            type="button"
            className="tile"
            id="plan-switch"
            aria-pressed={planOn}
            aria-expanded={planOn}
            aria-controls={planOn ? "plan-panel" : undefined}
            disabled={!ready}
            title="Plan (F): the road, grid, upgrade and bulldoze tools draw into a plan instead of building. Nothing is built or charged."
            onClick={() => planMode.toggle()}
          >
            <IconLabel icon={ICONS.plan} label="Plan" />
          </button>
        </div>
        <div className="dock-slot">
          {/* Greyed with the population that opens it until the milestone does (M4-12, M4-16). */}
          <UnlockButton
            unlock={landmark?.unlock as Unlock | undefined}
            className="tile"
            id="landmark-tool"
            aria-pressed={placing}
            disabled={!ready}
            title={`${landmark?.name ?? "Landmark"} (H): point at a road to see the lot, its price and its upkeep, and click to build it on the side the pointer is`}
            onClick={() => landmarkTool.toggle()}
          >
            <IconLabel icon={ICONS.landmark} label={landmark?.name ?? "Landmark"} />
          </UnlockButton>
        </div>
      </div>
      {anyPending && (
        <p className="hint" id="build-pending" role="status">
          {pending > 0 && (
            <span id="road-pending">
              {" "}
              Building {pending === 1 ? "1 road" : `${pending} roads`}…
            </span>
          )}
          {drafting > 0 && (
            <span id="plan-pending">
              {" "}
              Adding {drafting === 1 ? "1 change" : `${drafting} changes`} to the plan…
            </span>
          )}
          {gridPending > 0 && (
            <span id="grid-pending">
              {" "}
              Building {gridPending === 1 ? "1 grid" : `${gridPending} grids`}…
            </span>
          )}
          {bulldozePending > 0 && (
            <span id="bulldoze-pending">
              {" "}
              Removing{" "}
              {bulldozePending === 1 ? "1 thing" : `${bulldozePending} things`}…
            </span>
          )}
          {editPending > 0 && (
            <span id="edit-pending">
              {" "}
              Applying{" "}
              {editPending === 1 ? "1 change" : `${editPending} changes`}…
            </span>
          )}
          {landmarkPending > 0 && (
            <span id="landmark-pending">
              {" "}
              Building {landmark?.name ?? "the landmark"}…
            </span>
          )}
          {stopPending > 0 && (
            <span id="stop-pending">
              {" "}
              Building {stopPending === 1 ? "1 bus stop" : `${stopPending} bus stops`}…
            </span>
          )}
          {stationPending > 0 && (
            <span id="station-pending">
              {" "}
              Building {stationPending === 1 ? "1 bus station" : `${stationPending} bus stations`}…
            </span>
          )}
          {lineSent > 0 && (
            <span id="line-pending"> Saving {lineSent === 1 ? "1 bus line" : `${lineSent} bus lines`}…</span>
          )}
          {zonePending > 0 && (
            <span id="zone-pending">
              {" "}
              Zoning {zonePending === 1 ? "1 stroke" : `${zonePending} strokes`}
              …
            </span>
          )}
        </p>
      )}
      {planOn && planNote && (
        <p className="road-note" id="plan-note" role="status">
          {planNote}
        </p>
      )}
      {undoNote && (
        <p className="road-note" id="undo-note" role="status">
          {undoNote}
        </p>
      )}
      {shownNote && (
        <p className="road-note" id="road-note" role="status">
          {shownNote}
        </p>
      )}
    </section>
  );
}
