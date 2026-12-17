import { templateName } from "../tools/interchange-tool";
import { useInterchangeHover } from "./store";

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/**
 * Next to the cursor while the interchange tool is over a highway crossing
 * or junction with no draft open (M5.6-13): the template that fits and that
 * a click drafts it, or the generator's reason none fits. Nothing shows
 * where there is no interchange to build. The answer is on data attributes
 * too, for tests.
 */
export function InterchangeReadout() {
  const hover = useInterchangeHover((s) => s.hover);
  if (!hover || hover.hover.kind === "none") return null;
  const h = hover.hover;
  const refused = h.kind === "refused";
  return (
    <div
      className={refused ? "road-readout interchange-readout refused" : "road-readout interchange-readout"}
      id="interchange-readout"
      role="status"
      data-kind={h.kind}
      data-template={h.kind === "draft" ? h.draft.template : ""}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      {h.kind === "draft" ? (
        <>
          <div className="what">{templateName(h.draft.template)} interchange</div>
          <div className="detail">
            {h.draft.names.filter((n) => n !== "cut").length} ramps · click to draft it
          </div>
        </>
      ) : (
        <div className="reason" id="interchange-reason">
          {h.reason}
        </div>
      )}
    </div>
  );
}
