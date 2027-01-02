import { useServices } from "./hooks";
import { releaseFocus } from "./CarPanel";
import { lineCss } from "./line-rows";
import { showBus, useBusPanel, type BusCard } from "./store";

// The bus card (M6-14): a click on a bus says which line it is, which of the
// line's buses, the stop it is heading for or stands at, and the riders aboard. Follow keeps
// the camera on it, as the car panel's does, and a pan lets it go. The card
// closes with Escape, and when the line stops running that bus. It sends
// nothing.

/** "Stop 3 of 6", counted from 1 as the line panel and the stops' marks number them. */
export function busStopLabel(bus: Pick<BusCard, "stop" | "stops">): string {
  return `Stop ${bus.stop} of ${bus.stops}`;
}

/** What it is doing, before the stop's name: heading for it, or standing at it. */
export function busGoing(bus: Pick<BusCard, "standing">): string {
  return bus.standing ? "Now at" : "Next stop";
}

/** The people aboard, a whole number, or "Under 1" for a line with riders too few to put one on every bus. */
export function busRiders(bus: Pick<BusCard, "riders">): string {
  return bus.riders > 0 && bus.riders < 1 ? "Under 1" : Math.round(bus.riders).toLocaleString("en-US");
}

export function BusPanel() {
  const { bus, following } = useBusPanel();
  const { showPlace } = useServices();
  if (!bus) return null;
  const at = bus.at;
  return (
    <div className="panel car-panel" id="bus-panel" role="dialog" aria-label="Bus" data-bus={String(bus.id)} data-line={String(bus.line)} data-following={String(following)}>
      <div className="stats-title">
        <h2>Bus</h2>
        <button type="button" className="stats-close" aria-label="Close the bus panel" onClick={() => showBus(null)}>
          ×
        </button>
      </div>
      <dl>
        <dt>Line</dt>
        <dd id="bus-line">
          <span className="line-swatch" style={{ background: lineCss(bus.colour) }} aria-hidden="true" />
          {bus.name}
        </dd>
        <dt>Bus</dt>
        <dd id="bus-number">{`${bus.number} of ${bus.buses}`}</dd>
        <dt>{busGoing(bus)}</dt>
        <dd>
          {at ? (
            <button
              type="button"
              className="car-place"
              id="bus-stop"
              title="Go to the stop"
              onClick={(e) => {
                releaseFocus(e);
                showPlace(at.x, at.z, 300);
              }}
            >
              <span className="car-place-name">{busStopLabel(bus)}</span>
            </button>
          ) : (
            <span id="bus-stop">{busStopLabel(bus)}</span>
          )}
        </dd>
        <dt>Riders</dt>
        <dd id="bus-riders" title="People aboard on this stretch, on average over the traffic period shown">
          {busRiders(bus)}
        </dd>
      </dl>
      <div className="actions">
        <button
          type="button"
          id="bus-follow"
          aria-pressed={following}
          onClick={(e) => {
            releaseFocus(e);
            useBusPanel.setState({ following: !following });
          }}
        >
          {following ? "Stop following" : "Follow"}
        </button>
      </div>
    </div>
  );
}
