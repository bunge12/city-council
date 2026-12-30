import type { JunctionChoice } from "@city-council/sim";
import { PERIOD_LABELS } from "../render/traffic-colours";
import { mainRoadShown, nextMainRoad } from "../tools/junction-tool";
import { releaseFocus } from "./CarPanel";
import { useServices } from "./hooks";
import { useJunctionCard, useJunctionHover, useUi } from "./store";

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/** What a junction of each choice has, as the player reads it. */
export const CHOICE_NAMES: Readonly<Record<JunctionChoice, string>> = { signals: "Traffic lights", priority: "Yield signs", mainRoad: "Main road" };

const CHOICES: readonly JunctionChoice[] = ["signals", "priority", "mainRoad"];

const CHOICE_TITLES: Readonly<Record<JunctionChoice, string>> = {
  signals: "Every road takes its turn. Holds up best when all the roads are busy.",
  priority: "Every road gives way. Quickest when all the roads are quiet.",
  mainRoad: "One road drives through and the others give way to it. Quickest when most of the traffic is on one road.",
};

/** "1 second" or "15 seconds", whole. */
function wholeSeconds(s: number): string {
  const n = Math.round(s);
  return `${n} ${n === 1 ? "second" : "seconds"}`;
}

/** What a main road does to a trip, where the other roads wait `side` seconds. */
export function mainRoadLine(side: number): string {
  return `No wait on the main road, ${wholeSeconds(side)} on the others`;
}

/**
 * Next to the cursor while the road signs tool is over a junction
 * (M5.7-20, M6-25): what it has and adds to each trip, at the traffic it
 * carries in the period picked for the traffic overlay. Over a merge or a
 * roundabout, why it cannot be changed. Not over the junction whose card is
 * open. The figures are on data attributes too, for tests.
 */
export function JunctionToolReadout() {
  const hover = useJunctionHover((s) => s.hover);
  const open = useJunctionCard((s) => s.card?.offer.node);
  if (!hover || hover.hover.node === open) return null;
  const h = hover.hover;
  const at = { left: hover.x + OFFSET, top: hover.y + OFFSET };
  if (h.kind === "refused") {
    return (
      <div className="road-readout refused" id="junction-tool-readout" role="status" data-kind="refused" data-node={String(h.node)} style={at}>
        <div className="reason">{h.reason}</div>
      </div>
    );
  }
  const side = h.now.type === "mainRoad" ? mainRoadShown(h.now)?.side : undefined;
  return (
    <div className="road-readout" id="junction-tool-readout" role="status" data-kind="switch" data-node={String(h.node)} data-type={h.now.type} style={at}>
      <div className="what">{CHOICE_NAMES[h.now.type]}</div>
      <div>{side === undefined ? `Adds ${wholeSeconds(h.now.seconds[h.now.type])} to each trip through it` : mainRoadLine(side)}</div>
      <div className="detail">{PERIOD_LABELS[h.period]} traffic · click to change</div>
    </div>
  );
}

/**
 * The card of the junction clicked with the road signs tool (M6-25), beside
 * it on the map: the three choices, each with the seconds it costs the
 * average car there, and which roads wait how long with a main road.
 */
export function JunctionCard() {
  const card = useJunctionCard((s) => s.card);
  const pending = useUi((s) => s.junctionPending);
  const { junctionTool } = useServices();
  if (!card) return null;
  const { now, node, period } = card.offer;
  const main = mainRoadShown(now);
  return (
    <section className="panel junction-card" id="junction-card" aria-label="Road signs" data-node={String(node)} data-type={now.type} data-side={main ? main.side.toFixed(1) : ""} style={{ left: card.x, top: card.y }}>
      <h2>Road signs</h2>
      <div className="detail">Average wait for a car, {(PERIOD_LABELS[period] ?? "").toLowerCase()}</div>
      <div className="junction-choices" role="group" aria-label="Signs">
        {CHOICES.map((type) => (
          <button
            key={type}
            type="button"
            id={`junction-${type}`}
            aria-pressed={now.type === type}
            disabled={pending !== null || (type === "mainRoad" && !main)}
            title={CHOICE_TITLES[type]}
            data-seconds={now.seconds[type].toFixed(1)}
            onClick={(e) => {
              releaseFocus(e);
              junctionTool.choose(type);
            }}
          >
            <span>{CHOICE_NAMES[type]}</span>
            <span className="seconds">{type === "mainRoad" && !main ? "-" : `${Math.round(now.seconds[type])} s`}</span>
          </button>
        ))}
      </div>
      {main && now.type === "mainRoad" && (
        <div className="junction-main">
          <div>{mainRoadLine(main.side)}</div>
          {nextMainRoad(now) && (
            <button
              type="button"
              id="junction-main-next"
              disabled={pending !== null}
              title="Give the way to another two of the roads here. The green on the map shows which have it."
              onClick={(e) => {
                releaseFocus(e);
                junctionTool.turnMainRoad();
              }}
            >
              Change main road
            </button>
          )}
        </div>
      )}
    </section>
  );
}
