import { useEffect, useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { CITY_NAME_MAX_LENGTH } from "../save/config";
import { useSaveStatus, useServices } from "./hooks";
import { ICONS, IconLabel } from "./icons";
import { parseSeed, randomSeed } from "./seed";
import { usePanelOrder, useUi } from "./store";

function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function savedWhen(ms: number): string {
  const date = new Date(ms);
  const today = new Date().toDateString() === date.toDateString();
  return today ? clockTime(ms) : date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function NewCityForm() {
  const { newCity } = useServices();
  const busy = useUi((s) => s.busy);
  const [name, setName] = useState("New city");
  const [seedText, setSeedText] = useState(() => String(randomSeed()));
  const seed = parseSeed(seedText);
  const nameId = useId();
  const seedId = useId();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (seed !== null) void newCity(name, seed);
  };

  return (
    <form className="new-city" onSubmit={submit} aria-label="New city">
      <h3><IconLabel icon={ICONS.newCity} label="New city" /></h3>
      <label htmlFor={nameId}>Name</label>
      <input id={nameId} name="name" value={name} maxLength={CITY_NAME_MAX_LENGTH} onChange={(e) => setName(e.target.value)} />
      <label htmlFor={seedId}>Seed</label>
      <div className="row">
        <input
          id={seedId}
          name="seed"
          inputMode="numeric"
          value={seedText}
          aria-invalid={seed === null}
          aria-describedby={`${seedId}-hint`}
          onChange={(e) => setSeedText(e.target.value)}
        />
        <button type="button" onClick={() => setSeedText(String(randomSeed()))}><IconLabel icon={ICONS.random} label="Random" /></button>
      </div>
      <p id={`${seedId}-hint`} className="hint">
        {seed === null ? "A seed is a whole number from 0 to 4294967295." : "The same seed always makes the same map."}
      </p>
      <button type="submit" className="primary" disabled={seed === null || busy}>Start new city</button>
    </form>
  );
}

/** The running city's name with a button to rename it, or the field to rename it in. */
function RunningCity({ name, seed, saved }: { name: string; seed: number; saved: number }) {
  const { renameCity } = useServices();
  const open = useUi((s) => s.menuOpen);
  const busy = useUi((s) => s.busy);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(name);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const stop = () => {
    setEditing(false);
    setProblem(null);
  };
  // The menu stays mounted when it closes, so a rename left open there is dropped.
  useEffect(() => {
    if (open) return;
    setEditing(false);
    setProblem(null);
  }, [open]);
  if (!editing) {
    return (
      <span className="running-city">
        <span>{`${name}, seed ${seed} (${saved} saved)`}</span>
        <button
          type="button"
          className="city-rename"
          title="Give this city a new name"
          disabled={busy}
          onClick={() => {
            setText(name);
            setEditing(true);
          }}
        >
          <IconLabel icon={ICONS.rename} label="Rename" hideLabel />
        </button>
      </span>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    void renameCity(text).then((error) => {
      setSending(false);
      if (error === null) stop();
      else setProblem(error);
    });
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Escape") return;
    // The field answers Escape itself, so the page does not close the menu as well.
    e.preventDefault();
    stop();
  };
  return (
    <form className="city-rename-form" onSubmit={submit} aria-label="Rename city">
      <input
        aria-label={`New name for ${name}`}
        value={text}
        autoFocus
        maxLength={CITY_NAME_MAX_LENGTH}
        aria-invalid={problem !== null}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <button type="submit" disabled={sending || busy || text.trim() === ""}>Save</button>
      <button type="button" onClick={stop}>Cancel</button>
      {problem && <span className="hint bad" role="alert">{problem}</span>}
    </form>
  );
}

/** New city, save, saved cities, download and import. */
export function CityMenu() {
  const { saveNow, downloadCity, importCityFile, openCity } = useServices();
  const open = useUi((s) => s.menuOpen);
  const busy = useUi((s) => s.busy);
  const status = useSaveStatus();

  const elsewhere = status?.openElsewhere ?? false;
  const last = status?.lastSave;
  const saveText = !status || elsewhere
    ? "-"
    : last
      ? `tick ${last.tick} at ${clockTime(last.savedAt)} (${last.reason})`
      : `not yet, resumed at tick ${status.loadedTick} from ${status.loadedFrom}`;

  const order = usePanelOrder("city");
  return (
    <section id="city-menu" className="panel city-menu" aria-label="City menu" hidden={!open} style={{ order }}>
      <h2><IconLabel icon={ICONS.city} label="City" /></h2>
      <dl>
        <dt>Running</dt>
        <dd id="save-city">
          {!status
            ? "loading"
            : elsewhere
              ? `nothing, "${status.city.name}" is open in another tab (${status.cities.length} saved)`
              : <RunningCity name={status.city.name} seed={status.city.seed} saved={status.cities.length} />}
        </dd>
        <dt>Saved</dt>
        <dd id="save-status">{saveText}</dd>
      </dl>
      <div className="actions">
        <button type="button" disabled={elsewhere} onClick={() => void saveNow()}><IconLabel icon={ICONS.save} label="Save" /></button>
        <button id="download-city" type="button" disabled={elsewhere} onClick={() => void downloadCity().catch(() => undefined)}>
          <IconLabel icon={ICONS.download} label="Download" />
        </button>
        <label className="button">
          <IconLabel icon={ICONS.import} label="Import" />
          <input
            id="import-file"
            type="file"
            accept=".city"
            disabled={busy}
            onChange={(e) => {
              const input = e.currentTarget;
              const file = input.files?.[0];
              // Clear it so picking the same file again still fires `change`.
              input.value = "";
              if (file) void importCityFile(file);
            }}
          />
        </label>
      </div>

      <h3>Saved cities</h3>
      <ul className="city-list" aria-label="Saved cities">
        {status?.cities.map((c) => {
          const running = c.id === status.city.id;
          return (
            <li key={c.id}>
              <span className="name">{c.name}</span>
              <span className="meta">
                seed {c.seed}, tick {c.tick}, saved {savedWhen(c.savedAt)}
              </span>
              {running ? (
                <span className="running">{elsewhere ? "open in another tab" : "open now"}</span>
              ) : (
                <button type="button" disabled={busy} aria-label={`Open ${c.name}`} onClick={() => void openCity(c.id)}>
                  <IconLabel icon={ICONS.open} label="Open" />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <NewCityForm />
    </section>
  );
}
