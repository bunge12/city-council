import { useRoundaboutHover } from "./store";

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/**
 * Next to the cursor while the roundabout tool is over a junction with no
 * draft open (M5.6-16): the ring that fits and that a click drafts it, or
 * the generator's reason none fits. Nothing shows away from any junction.
 * The answer is on data attributes too, for tests.
 */
export function RoundaboutReadout() {
  const hover = useRoundaboutHover((s) => s.hover);
  if (!hover || hover.hover.kind === "none") return null;
  const h = hover.hover;
  const refused = h.kind === "refused";
  return (
    <div
      className={refused ? "road-readout roundabout-readout refused" : "road-readout roundabout-readout"}
      id="roundabout-readout"
      role="status"
      data-kind={h.kind}
      data-arms={h.kind === "draft" ? String(h.draft.arms) : ""}
      data-radius={h.kind === "draft" ? String(h.draft.radius) : ""}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      {h.kind === "draft" ? (
        <>
          <div className="what">Roundabout, {h.draft.arms} roads</div>
          <div className="detail">
            {h.draft.lanes} {h.draft.lanes === 1 ? "lane" : "lanes"} · {Math.round(h.draft.radius * 2)} m across · click to draft it
          </div>
        </>
      ) : (
        <div className="reason" id="roundabout-reason">
          {h.reason}
        </div>
      )}
    </div>
  );
}
