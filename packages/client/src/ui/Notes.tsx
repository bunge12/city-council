import { useEffect, useState } from "react";
import { FILE_NOTE_MS } from "./config";
import { useSaveStatus } from "./hooks";
import { useGraphics, useUi } from "./store";

function Note({ id, text, problem = false }: { id: string; text: string | null; problem?: boolean }) {
  return (
    <p id={id} className={problem ? "note problem" : "note"} role={problem ? "alert" : "status"} hidden={text === null}>
      {text}
    </p>
  );
}

/**
 * Clears `fileNote` once it has been up for `FILE_NOTE_MS` on a ready page
 * whose preset has landed: a preset switch compiles shaders on the main
 * thread for seconds on a slow machine, and the note's time should not run
 * out while the page cannot be used.
 */
function useFileNoteTimeout(fileNote: string | null): void {
  const pageReady = useUi((s) => s.pageReady);
  const presetSettled = useGraphics((g) => g.shown !== null && g.shown === g.wanted && g.benchmark.state !== "running");
  useEffect(() => {
    if (fileNote === null || !pageReady || !presetSettled) return;
    const timer = setTimeout(() => useUi.setState((s) => (s.fileNote === fileNote ? { fileNote: null } : {})), FILE_NOTE_MS);
    return () => clearTimeout(timer);
  }, [fileNote, pageReady, presetSettled]);
}

/** Messages to the player about saving, storage and city files. */
export function Notes() {
  const status = useSaveStatus();
  const fileNote = useUi((s) => s.fileNote);
  const fileProblem = useUi((s) => s.fileProblem);
  const storageNote = useUi((s) => s.storageNote);
  useFileNoteTimeout(fileNote);

  const saveProblem = status ? [status.problem, status.saveError].filter(Boolean).join(" ") || null : null;
  const elsewhere = status?.openElsewhere ?? false;
  // The notice stays until the player closes it: it says what happened to their city once.
  const [closedNotice, setClosedNotice] = useState<string | null>(null);
  const notice = status?.notice && status.notice !== closedNotice ? status.notice : null;

  return (
    <section className="notes" aria-label="Notes">
      <div id="open-elsewhere" className="note problem" role="alert" hidden={!elsewhere}>
        <span>
          {status && elsewhere
            ? `"${status.city.name}" is open in another tab. Two tabs cannot run the same city, ` +
              "because each would save over the other. Close the other tab and try again, " +
              "or start or open a different city in the City menu."
            : null}
        </span>
        <div className="actions">
          <button type="button" onClick={() => location.reload()}>Try again</button>
        </div>
      </div>
      <Note id="save-problem" text={saveProblem} problem />
      <div className="note dismissible" hidden={notice === null}>
        <p id="open-notice" role="status">{notice}</p>
        <button type="button" className="close" aria-label="Close the note" title="Close" onClick={() => setClosedNotice(notice)}>
          ×
        </button>
      </div>
      <Note id="storage-note" text={storageNote} />
      <Note id="file-problem" text={fileProblem} problem />
      <div className="note dismissible" hidden={fileNote === null}>
        <p id="file-note" role="status">{fileNote}</p>
        <button type="button" className="close" aria-label="Close the note" title="Close" onClick={() => useUi.setState({ fileNote: null })}>
          ×
        </button>
      </div>
    </section>
  );
}
