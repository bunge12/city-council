import { inkOn, lineCss, lineToolLines } from "./line-rows";
import { useLineMarks, useLineToolHover, useUi } from "./store";

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/**
 * Next to the cursor while the bus line tool is on (M6-06): what a click
 * does there, with the price of a stop it would place, the line drawn so
 * far, and why a click would be refused. The figures are on data attributes
 * too, for tests.
 */
export function LineToolReadout() {
  const hover = useLineToolHover((s) => s.hover);
  const draft = useUi((s) => s.lineDraft);
  if (!hover) return null;
  const { title, detail, reason } = lineToolLines(draft, hover.metres, hover.broken, hover.preview);
  if (title === "") return null;
  const refused = hover.preview !== null && hover.preview.reason !== null;
  return (
    <div
      className={refused ? "road-readout line-tool-readout refused" : "road-readout line-tool-readout"}
      id="line-tool-readout"
      role="status"
      data-does={hover.preview?.does ?? ""}
      data-stop={String(hover.preview?.stop ?? -1)}
      data-metres={String(Math.round(hover.metres))}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">{title}</div>
      {detail !== "" && <div className="detail">{detail}</div>}
      {reason !== null && (
        <div className="reason" id="line-reason">
          {reason}
        </div>
      )}
    </div>
  );
}

/** The numbers of the drawn line's stops, over them on the map, as the panel's list counts them (M6-06). */
export function LineMarks() {
  const marks = useLineMarks((s) => s.marks);
  if (marks.length === 0) return null;
  return (
    <div className="line-marks" aria-hidden="true">
      {marks.map((m) => (
        <div key={m.number} className="line-mark" data-number={String(m.number)} data-stop={String(m.stop)} style={{ left: m.x, top: m.y, background: lineCss(m.colour), color: inkOn(m.colour) }}>
          {m.number}
        </div>
      ))}
    </div>
  );
}
