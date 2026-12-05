// Saves the hosted city, writes it out as a city file and takes city files
// in. Runs next to the SimHost in the worker: the host owns the real state,
// so the snapshot is taken there and written straight to IndexedDB without
// a trip through the page.

import { createState, creditMilestones, serialize, type SnapshotSteps } from "@city-council/sim";
import { PUMP_INTERVAL_MS, type LocalSave, type PendingSave, type SimHost } from "../protocol/host";
import {
  SAVES_CHANNEL,
  parseSaveRequest,
  type ExportReply,
  type ImportReply,
  type LoadedFrom,
  type SaveReason,
  type SaveStatus,
  type SwitchReply,
  type WorkerSaveTransport,
} from "./channel";
import { cityFileName, storeCityFile, uniqueCityName } from "./city-file";
import type { CityStore } from "./store";

export interface SaverOptions {
  /** Null when IndexedDB could not be opened; saves then report why. */
  store: CityStore | null;
  /** Why the store is null, shown with every failed save. */
  storeError?: string;
  /**
   * The host of the running city. Null when another tab is running the
   * city, so this worker hosts nothing: it saves nothing and can only start
   * or open a different city, or take in a city file.
   */
  host: SimHost | null;
  /** With a null host, the seed and tick of the city this tab could not run. */
  elsewhere?: { seed: number; tick: number };
  transport: WorkerSaveTransport;
  city: { id: string; name: string };
  /** Log pages of the city already in the store. A new or imported city has none. */
  logPagesStored?: number;
  loadedFrom: LoadedFrom;
  problem: string | null;
  /** Wall clock, for the last-saved time. */
  wallClock: () => number;
  /** Makes the id of an imported city. */
  makeId?: () => string;
  /** Whether a new city starts with every milestone credited, under the test switch's `milestones` (M4-12). */
  creditNewCities?: boolean;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class Saver {
  private readonly options: SaverOptions;
  private status: SaveStatus;
  /** Saves run one at a time, in the order asked, so the latest is written last. */
  private queue: Promise<void> = Promise.resolve();
  /** Log pages of the city in the store. Pages are written once, with the first save that needs them. */
  private logPagesStored: number;
  /** Saves asked for and not yet written that must not wait on a timer. */
  private urgent = 0;
  /** True while an autosave has copied the city and waits for a job's output from the worker. */
  private autosaveWaiting = false;
  /** Ends the pause between two parts of an autosave early. */
  private wake: (() => void) | null = null;

  constructor(options: SaverOptions) {
    this.options = options;
    this.logPagesStored = options.logPagesStored ?? 0;
    const { host, city, loadedFrom, problem, elsewhere } = options;
    this.status = {
      city: { ...city, seed: host?.seed ?? elsewhere?.seed ?? 0 },
      openElsewhere: host === null,
      loadedFrom,
      loadedTick: host?.tick ?? elsewhere?.tick ?? 0,
      lastSave: null,
      problem,
      saveError: null,
      cities: [],
    };
    options.transport.onMessage((raw) => {
      const request = parseSaveRequest(raw);
      if (!request) return;
      switch (request.type) {
        case "save":
          void this.save(request.reason, request.requestId);
          return;
        case "export":
          void this.exportCity(request.requestId);
          return;
        case "import":
          void this.importCity(request.fileName, new Uint8Array(request.bytes), request.requestId);
          return;
        case "new":
          void this.newCity(request.name, request.seed, request.requestId);
          return;
        case "open":
          void this.openCity(request.id, request.requestId);
          return;
      }
    });
  }

  /** Runs `job` after every earlier save, export and import. */
  private enqueue(job: () => Promise<void>): Promise<void> {
    const next = this.queue.then(job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Writes the running city out as file bytes for the page to download, and
   * records the time so the reminder can wait. The snapshot is taken when
   * this is called. A download still works when local saves do not, since
   * then it is the only copy the player can keep.
   */
  exportCity(requestId: number): Promise<void> {
    const { host, city } = this.options;
    if (!host) {
      this.reply({ channel: SAVES_CHANNEL, type: "exported", requestId, result: { ok: false, error: `"${city.name}" is open in another tab. Download it from there.` } });
      return Promise.resolve();
    }
    // A file stores each background job's output, so the jobs in flight
    // finish first (M5-11). The export keeps its place in the queue while
    // it waits, so it stays in order with the saves and imports around it.
    if (host.jobsInFlight) {
      return this.enqueue(async () => {
        try {
          await host.finishJobs();
        } catch (error) {
          this.reply({ channel: SAVES_CHANNEL, type: "exported", requestId, result: { ok: false, error: `The city could not be written out: ${message(error)}` } });
          return;
        }
        await this.exportNow(requestId)?.();
      });
    }
    const write = this.exportNow(requestId);
    return write ? this.enqueue(write) : Promise.resolve();
  }

  /** Writes the city out as file bytes now, and gives what is left to do, or null when it could not be written. */
  private exportNow(requestId: number): (() => Promise<void>) | null {
    const { host, city } = this.options;
    if (!host) return null;
    const tick = host.tick;
    let bytes: Uint8Array;
    try {
      bytes = host.snapshotBytes();
    } catch (error) {
      this.reply({ channel: SAVES_CHANNEL, type: "exported", requestId, result: { ok: false, error: `The city could not be written out: ${message(error)}` } });
      return null;
    }
    return async () => {
      const { store, wallClock } = this.options;
      if (store) {
        try {
          await store.touch(city.id, { exportedAt: wallClock() });
          await this.refreshList();
        } catch {
          // The time is only for the reminder; the file is what matters.
        }
      }
      const buffer = bytes.slice().buffer;
      this.reply(
        { channel: SAVES_CHANNEL, type: "exported", requestId, result: { ok: true, fileName: cityFileName(city.name), tick, bytes: buffer } },
        [buffer],
      );
      this.send(null);
    };
  }

  /**
   * Checks a city file and stores it as a new city under a new id, marked to
   * open next. A file that is not a good city is refused and nothing is
   * written. The running city is left as it is.
   */
  importCity(fileName: string, bytes: Uint8Array, requestId: number): Promise<void> {
    return this.enqueue(async () => {
      const { store, storeError, wallClock } = this.options;
      const refuse = (error: string): void =>
        this.reply({ channel: SAVES_CHANNEL, type: "imported", requestId, result: { ok: false, error } });
      const stored = await storeCityFile(store, storeError, fileName, bytes, wallClock(), this.options.makeId);
      if (!stored.ok) {
        refuse(stored.error);
        return;
      }
      const { city } = stored;
      try {
        await this.refreshList();
        this.reply({ channel: SAVES_CHANNEL, type: "imported", requestId, result: { ok: true, city } });
        this.send(null);
      } catch (error) {
        refuse(`Could not import "${fileName}". It could not be stored: ${message(error)}.`);
      }
    });
  }

  /**
   * Stores a new city made from `seed` under a new id, marked to open next,
   * after saving the running city. The running city is left as it is; the
   * page reloads to open the new one.
   */
  newCity(name: string, seed: number, requestId: number): Promise<void> {
    void this.save("switching city");
    return this.enqueue(async () => {
      const { store, storeError, wallClock } = this.options;
      const refuse = (error: string): void =>
        this.reply({ channel: SAVES_CHANNEL, type: "switched", requestId, result: { ok: false, error } });
      let bytes: Uint8Array;
      try {
        const state = createState(seed);
        if (this.options.creditNewCities === true) creditMilestones(state);
        bytes = serialize(state, []);
      } catch (error) {
        refuse(`Could not start a new city: ${message(error)}.`);
        return;
      }
      if (!store) {
        refuse(`Could not start a new city. ${storeError ?? "Saving is not available in this browser"}.`);
        return;
      }
      try {
        const taken = (await store.list()).map((c) => c.name);
        const now = wallClock();
        const city = {
          id: (this.options.makeId ?? (() => crypto.randomUUID()))(),
          name: uniqueCityName(name.trim() || "New city", taken),
          seed,
          tick: 0,
          savedAt: now,
          createdAt: now,
          openedAt: now,
        };
        await store.add(city, bytes);
        await this.refreshList();
        this.reply({ channel: SAVES_CHANNEL, type: "switched", requestId, result: { ok: true, city } });
        this.send(null);
      } catch (error) {
        refuse(`Could not start a new city: it could not be stored: ${message(error)}.`);
      }
    });
  }

  /**
   * Marks saved city `id` to open next, after saving the running city. The
   * page reloads to open it.
   */
  openCity(id: string, requestId: number): Promise<void> {
    void this.save("switching city");
    return this.enqueue(async () => {
      const { store, storeError, wallClock } = this.options;
      const refuse = (error: string): void =>
        this.reply({ channel: SAVES_CHANNEL, type: "switched", requestId, result: { ok: false, error } });
      if (!store) {
        refuse(`Could not open the city. ${storeError ?? "Saving is not available in this browser"}.`);
        return;
      }
      try {
        const city = (await store.list()).find((c) => c.id === id);
        if (!city) {
          refuse("Could not open the city: it is no longer saved in this browser.");
          return;
        }
        const openedAt = wallClock();
        await store.touch(id, { openedAt });
        await this.refreshList();
        this.reply({ channel: SAVES_CHANNEL, type: "switched", requestId, result: { ok: true, city: { ...city, openedAt } } });
        this.send(null);
      } catch (error) {
        refuse(`Could not open the city: ${message(error)}.`);
      }
    });
  }

  /**
   * Runs once the city is hosted. A new city is saved at once so it is in
   * the list from the start. The city is then marked as the one to open next
   * time, so a save of another city from a tab closing elsewhere, such as
   * the tab that just imported this one, does not take its place.
   */
  async start(): Promise<void> {
    const { store, loadedFrom, city, wallClock, host } = this.options;
    // A city another tab is running is that tab's to save and to mark.
    if (host) {
      if (loadedFrom === "new city" && store) await this.save("new city");
      await store?.touch(city.id, { openedAt: wallClock() }).catch(() => undefined);
    }
    await this.announce();
  }

  /** Sends the current status, with the city list. */
  async announce(): Promise<void> {
    await this.refreshList();
    this.send(null);
  }

  /**
   * Snapshots the city now and writes it. The snapshot is taken when this
   * is called, between steps, so a save is always a whole tick. It holds
   * the live part of the log only; entries that have left live state go
   * out as pages, each written once.
   */
  save(reason: SaveReason, requestId: number | null = null): Promise<void> {
    const { host } = this.options;
    // Nothing is running here, so there is nothing to save and nothing wrong.
    if (!host) return this.enqueue(() => Promise.resolve(this.send(requestId)));
    // Any save but an autosave is one the player asked for or one taken as
    // the tab goes away, where timers may not run again. It does not wait
    // behind an autosave that is pausing between parts.
    const urgent = reason !== "autosave";
    // An autosave still waiting for a job's output already holds a copy of
    // the city. Another would copy it again, and a worker that never
    // answers would pile one up every interval (issue #628).
    if (!urgent && this.autosaveWaiting) return this.enqueue(() => Promise.resolve(this.send(requestId)));
    if (urgent) {
      this.urgent++;
      this.wake?.();
    }
    // A save stores each background job's output, not its input (M5-11,
    // M5.md "Where the assignment runs"). An autosave copies the city now
    // and takes each output still in the worker when it arrives, so the
    // steps do not wait for it (issue #628). Any other save writes at once,
    // so a job whose output is still in the worker is finished first. The
    // save takes its place in the queue now, so a city switch queued after
    // it still waits for it, and copies the city once the jobs are done,
    // while the host holds its steps.
    const done =
      urgent && host.jobsInFlight
        ? this.enqueue(async () => {
            let waited = 0;
            let failed: string | null = null;
            try {
              waited = await host.finishJobs();
            } catch (error) {
              failed = `the background jobs could not be finished: ${message(error)}`;
            }
            if (failed !== null) await this.write(reason, host.seed, host.tick, null, failed, requestId, 0);
            else await this.takeSave(reason, requestId, waited)();
          })
        : this.enqueue(this.takeSave(reason, requestId, 0));
    return urgent ? done.finally(() => this.urgent--) : done;
  }

  /**
   * Snapshots the city now, between steps, so a save is always a whole
   * tick, and gives the write that is left to do. An autosave copies the
   * city and writes the copy a part at a time, since writing a large one
   * at once holds its ticks up; any other save writes at once.
   */
  private takeSave(reason: SaveReason, requestId: number | null, waited: number): () => Promise<void> {
    const host = this.options.host as SimHost;
    const { seed } = host;
    const tick = host.tick;
    let snapshotError: string | null = null;
    if (reason === "autosave") {
      let pending: PendingSave | null = null;
      try {
        pending = host.startSave(this.logPagesStored);
      } catch (error) {
        snapshotError = String(error);
      }
      // Handled now, so a worker that fails before the write starts is not an unhandled rejection.
      const outputs: Promise<number | string> = pending
        ? pending.outputs.catch((error: unknown) => `the background jobs could not be finished: ${message(error)}`)
        : Promise.resolve(0);
      if (pending && host.jobsRunning) {
        this.autosaveWaiting = true;
        void outputs.then(() => (this.autosaveWaiting = false));
      }
      return async () => {
        let save: LocalSave | null = null;
        let jobWaitMs = waited;
        try {
          // The city went on stepping while the worker finished; only this save waited.
          const ready = await outputs;
          if (typeof ready === "string") snapshotError = ready;
          else if (pending) {
            jobWaitMs += ready;
            save = { bytes: await this.inParts(pending.steps), pages: pending.pages, pageCount: pending.pageCount };
          }
        } catch (error) {
          snapshotError = String(error);
        }
        try {
          await this.write(reason, seed, tick, save, snapshotError, requestId, jobWaitMs);
        } finally {
          // The store has its own copy of the bytes now (store.ts), so the host may write the next save over them.
          pending?.release();
        }
      };
    }
    let save: LocalSave | null = null;
    try {
      save = host.saveBytes(this.logPagesStored);
    } catch (error) {
      snapshotError = String(error);
    }
    return () => this.write(reason, seed, tick, save, snapshotError, requestId, waited);
  }

  /** Runs `steps` to the end, with time for the host to pump between parts unless a save is waiting that cannot. */
  private async inParts(steps: SnapshotSteps): Promise<Uint8Array> {
    for (;;) {
      const part = steps.next();
      if (part.done) return part.value;
      if (this.urgent > 0) continue;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        setTimeout(resolve, PUMP_INTERVAL_MS);
      });
      this.wake = null;
    }
  }

  private async write(
    reason: SaveReason,
    seed: number,
    tick: number,
    save: LocalSave | null,
    snapshotError: string | null,
    requestId: number | null,
    jobWaitMs: number,
  ): Promise<void> {
    const { store, storeError, city, wallClock } = this.options;
    try {
      if (!store) throw new Error(storeError ?? "saving is not available in this browser");
      if (!save) throw new Error(snapshotError ?? "the city could not be written out");
      const savedAt = wallClock();
      await store.save({ id: city.id, name: city.name, seed, tick, savedAt }, save.bytes, save.pages);
      // Only now are the pages known to be stored. A save queued before this
      // one finished carries the same pages again, which is harmless.
      this.logPagesStored = Math.max(this.logPagesStored, save.pageCount);
      this.status = { ...this.status, lastSave: { tick, savedAt, reason, jobWaitMs }, saveError: null };
      await this.refreshList();
    } catch (error) {
      this.status = { ...this.status, saveError: `Saving failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    this.send(requestId);
  }

  private async refreshList(): Promise<void> {
    if (!this.options.store) return;
    try {
      this.status = { ...this.status, cities: await this.options.store.list() };
    } catch {
      // The list is for show; a failed read leaves the old one.
    }
  }

  private send(requestId: number | null): void {
    this.options.transport.send({ channel: SAVES_CHANNEL, type: "status", status: this.status, requestId });
  }

  private reply(message: ExportReply | ImportReply | SwitchReply, transfer: Transferable[] = []): void {
    this.options.transport.send(message, transfer);
  }
}
