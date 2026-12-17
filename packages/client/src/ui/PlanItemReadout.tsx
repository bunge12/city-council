import { formatMoneyFull, formatMoneyShort } from "@city-council/sim";
import { usePlanItemHover } from "./store";

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n.toLocaleString("en-US")} ${many}`;
}

/**
 * Next to the pointer over a planned item (#513), as the road and bulldozer
 * readouts are over what they would build: what the item is, the plan it is
 * in and who drew it, and its state from the mirror's `planPreview`, its
 * own cost with the buildings it takes, or why it cannot be built now. The
 * figures are on data attributes too, for tests.
 */
export function PlanItemReadout() {
  const hover = usePlanItemHover((s) => s.hover);
  if (!hover) return null;
  const r = hover.readout;
  return (
    <div
      className={r.state === "flagged" ? "road-readout plan-item-readout refused" : "road-readout plan-item-readout"}
      id="plan-item-readout"
      role="status"
      data-item={String(r.item)}
      data-plan={String(r.plan)}
      data-plan-name={r.planName}
      data-player={r.player}
      data-kind={r.kind}
      data-state={r.state}
      data-cost={r.cost === null ? "" : String(r.cost)}
      data-reason={r.reason ?? ""}
      data-current={String(r.current)}
      data-keeps-edge={String(r.keepsEdge)}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">{r.title}</div>
      <div className="plan-of" id="plan-item-plan">
        {r.planName} · drawn by <span className="plan-player">{r.player}</span>
      </div>
      {r.state === "checking" && <div className="detail">Checking…</div>}
      {r.state === "ok" && r.cost !== null && (
        <div className="detail" id="plan-item-cost-line">
          {r.length > 0 && `${Math.round(r.length).toLocaleString("en-US")} m · `}
          <span id="plan-item-cost" title={formatMoneyFull(r.cost)}>
            {formatMoneyShort(r.cost)}
          </span>
          {r.buildings > 0 && ` · takes ${plural(r.buildings, "building", "buildings")}`}
          {r.buildings === 0 && r.keepsEdge && " · takes no lots"}
        </div>
      )}
      {r.reason !== null && (
        <div className="reason" id="plan-item-reason">
          {r.reason}
        </div>
      )}
    </div>
  );
}
