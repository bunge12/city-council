import { useEffect } from "react";
import { FILE_NOTE_MS } from "./config";
import { useSaveStatus } from "./hooks";
import { useUi } from "./store";

function Note({ id, text, problem = false }: { id: string; text: string | null; problem?: boolean }) {
  return (
    <p id={id} className={problem ? "note problem" : "note"} role={problem ? "alert" : "status"} hidden={text === null}>
      {text}
    </p>
  );
}

/** Clears `fileNote` once it has been on a ready page for `FILE_NOTE_MS`. */
function useFileNoteTimeout(fileNote: string | null): void {
  const pageReady = useUi((s) => s.pageReady);
  useEffect(() => {
    if (fileNote === null || !pageReady) return;
    const timer = setTimeout(() => useUi.setState((s) => (s.fileNote === fileNote ? { fileNote: null } : {})), FILE_NOTE_MS);
    return () => clearTimeout(timer);
  }, [fileNote, pageReady]);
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
