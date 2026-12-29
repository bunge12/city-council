import type { JunctionChoice } from "@city-council/sim";
import { PERIOD_LABELS } from "../render/traffic-colours";
import { useJunctionHover } from "./store";

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/** What a junction of each choice has, as the player reads it. */
export const CHOICE_NAMES: Readonly<Record<JunctionChoice, string>> = { signals: "Traffic lights", priority: "Yield signs" };

/** "1 second" or "15 seconds", whole. */
function wholeSeconds(s: number): string {
  const n = Math.round(s);
  return `${n} ${n === 1 ? "second" : "seconds"}`;
}

/**
 * Next to the cursor while the traffic light tool is over a junction
 * (M5.7-20): what it has and adds to each trip, and what the other choice
 * would add, at the traffic it carries in the period picked for the
 * traffic overlay. Over a merge or a roundabout, why it cannot be switched.
 * The figures are on data attributes too, for tests.
 */
export function JunctionToolReadout() {
  const hover = useJunctionHover((s) => s.hover);
  if (!hover) return null;
  const h = hover.hover;
  const at = { left: hover.x + OFFSET, top: hover.y + OFFSET };
  if (h.kind === "refused") {
    return (
      <div className="road-readout refused" id="junction-tool-readout" role="status" data-kind="refused" data-node={String(h.node)} style={at}>
        <div className="reason">{h.reason}</div>
      </div>
    );
  }
  const other = CHOICE_NAMES[h.to];
  return (
    <div
      className="road-readout"
      id="junction-tool-readout"
      role="status"
      data-kind="switch"
      data-node={String(h.node)}
      data-type={h.now.type}
      data-signals={h.now.seconds.signals.toFixed(1)}
      data-priority={h.now.seconds.priority.toFixed(1)}
      style={at}
    >
      <div className="what">{CHOICE_NAMES[h.now.type]}</div>
      <div>Adds {wholeSeconds(h.now.seconds[h.now.type])} to each trip through it</div>
      <div>
        {other} would add {wholeSeconds(h.now.seconds[h.to])}
      </div>
      <div className="detail">{PERIOD_LABELS[h.period]} traffic · click to switch</div>
    </div>
  );
}
