import type { EditPreview } from "../tools/edit-tool";
import { formatClears, formatMoneyShort } from "./format";
import { useEditHover } from "./store";

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

function count(n: number): string {
  return n === 1 ? "1 segment" : `${n} segments`;
}

/** What the readout's first line says the edit is. */
export function editTitle(preview: EditPreview): string {
  const n = preview.segments.length;
  if (preview.kind === "reverse") return "Reverse this one-way";
  if (preview.kind === "bulldoze") return n === 1 ? "Bulldoze this road" : `Bulldoze ${count(n)}`;
  const to = preview.type?.name.toLowerCase() ?? "?";
  return n === 1 ? `Upgrade to ${to}` : `Upgrade ${count(n)} to ${to}`;
}

/**
 * Next to the cursor while the bulldoze or upgrade tool is over a road:
 * what the click would do, its length and price with the buildings a
 * change of width takes (M5.6-05), split into construction and
 * compensation, or the reason the sim would refuse it. When the
 * treasury cannot pay, the price stays, in the warning colour, with the
 * sim's reason (M4-16). The numbers are on data attributes too, in metres and
 * whole dollars, for tests.
 */
export function EditReadout() {
  const hover = useEditHover((s) => s.hover);
  if (!hover) return null;
  const { preview } = hover;
  const reason = preview.ok ? preview.refusal : preview.reason;
  const clears = preview.ok ? formatClears(preview.clears) : null;
  // An upgrade to another width buys the buildings beside it (M5.6-05): the price split into the road's part, after the
  // upgrade credit and any grant, and the compensation, so the player sees what the buildings cost.
  // Same class and no zoned side losing its sidewalk, and the sim's own count agrees: nothing taken.
  const noLots = preview.ok && preview.keepsEdge && (preview.clears?.ids.length ?? 0) === 0;
  const compensation = preview.ok && preview.kind === "upgrade" && clears !== null ? (preview.clears?.compensation.total ?? 0) : null;
  return (
    <div
      className={reason === null ? "road-readout edit-readout" : "road-readout edit-readout refused"}
      id="edit-readout"
      role="status"
      data-kind={preview.kind}
      data-ok={String(preview.ok)}
      data-fixed={String(preview.fixed)}
      data-segments={preview.segments.join(",")}
      data-length={String(preview.length)}
      data-cost={String(preview.cost)}
      data-price={String(preview.price)}
      data-refusal={preview.refusal ?? ""}
      data-clears={String(preview.clears?.ids.length ?? 0)}
      data-compensation={String(compensation ?? 0)}
      data-keeps-edge={String(noLots)}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">
        {editTitle(preview)}
        {preview.ok && (
          <>
            , {preview.length.toFixed(0)} m · <span id="edit-cost">{preview.price === 0 ? "free" : formatMoneyShort(preview.price)}</span>
          </>
        )}
      </div>
      {noLots && (
        <div className="keeps-edge" id="edit-no-lots">
          Takes no lots: the road keeps its edge
        </div>
      )}
      {clears !== null && (
        <div className="clears" id="edit-clears">
          {clears}
        </div>
      )}
      {compensation !== null && (
        <div className="split" id="edit-split">
          Construction {formatMoneyShort(preview.price - compensation)} · compensation {formatMoneyShort(compensation)} · total {formatMoneyShort(preview.price)}
        </div>
      )}
      {reason !== null && (
        <div className="reason" id="edit-reason">
          {reason}
        </div>
      )}
    </div>
  );
}
