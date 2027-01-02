import { useSim } from "./hooks";
import { ICONS, IconLabel, OVERLAY_ICONS } from "./icons";
import { OVERLAYS } from "./overlays";
import { closeInfoViews, toggleInfoViews, toggleOverlay, toggleUnderground, useUi } from "./store";

/**
 * Turns overlay `id` on or off from the list, and shuts the list so it does
 * not sit over the legend. Focus goes back to Info views, which the list hid.
 */
function pick(id: Parameters<typeof toggleOverlay>[0]): void {
  toggleOverlay(id);
  closeInfoViews();
  document.getElementById("info-views")?.focus();
}

/**
 * The map's views, stacked in the top left corner under the top bar (#669,
 * after Cities: Skylines' info views). Info views opens the list of
 * overlays from overlays.ts (issue M3-18) beside it, one labelled button
 * each with its key, and a pick shuts it again; the keys work with the
 * list shut, and the button names the overlay on. Zoning comes with
 * the zone tool, so it has no button. An overlay's legend opens under the
 * stack. Under Info views, the underground view (M5-09), which is not an
 * overlay: it shows with any of them.
 */
export function OverlayBar() {
  const ready = useSim((s) => s !== null);
  const overlay = useUi((s) => s.overlay);
  const underground = useUi((s) => s.underground);
  const open = useUi((s) => s.infoOpen);
  const showing = OVERLAYS.find((o) => o.id === overlay);
  return (
    <div className="view-stack" id="view-stack" role="group" aria-label="Views">
      <div className="info-views">
        <button
          type="button"
          className="view-button"
          id="info-views"
          aria-expanded={open}
          aria-controls="overlay-bar"
          disabled={!ready}
          title="Info views: overlays that colour the map by land value, budget, traffic or bike trips, or draw its bus lines by their riders"
          onClick={toggleInfoViews}
        >
          <IconLabel icon={ICONS.info} label="Info views" />
          {showing && <span className="view-on">{showing.label}</span>}
        </button>
        <div className="panel overlay-bar" id="overlay-bar" role="group" aria-label="Overlays" hidden={!open}>
          {OVERLAYS.map((o) => (
            <button
              key={o.id}
              type="button"
              id={`overlay-${o.id}`}
              aria-pressed={overlay === o.id}
              disabled={!ready}
              title={o.title}
              onClick={() => pick(o.id)}
            >
              <IconLabel icon={OVERLAY_ICONS[o.id]} label={o.label} /> <kbd>{o.key}</kbd>
            </button>
          ))}
        </div>
      </div>
      <button
        type="button"
        className="view-button"
        id="underground-view"
        aria-pressed={underground}
        disabled={!ready}
        title="Underground (6): see what is under the ground. Tunnels are drawn, buildings and trees hidden, and the other roads shown as outlines. The bulldozer picks a tunnel only in this view"
        onClick={toggleUnderground}
      >
        <IconLabel icon={ICONS.underground} label="Underground" />
      </button>
    </div>
  );
}
