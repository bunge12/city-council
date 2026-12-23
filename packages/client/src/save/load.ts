// Picks the city the worker starts with: the one most recently opened,
// imported or saved, or a new city when there is none or it cannot be opened. A save that cannot be
// opened is never written over.

import {
  ROAD_TYPES,
  LOG_PAGE_SIZE,
  SnapshotError,
  createState,
  deserialize,
  isLogEntry,
  type LogEntry,
  type SimState,
} from "@city-council/sim";
import { NEW_CITY_NAME, NEW_CITY_SEED } from "./config";
import type { LoadFileMessage, LoadedFrom } from "./channel";
import { storeCityFile } from "./city-file";
import { lastOpened, type CityMeta, type CityStore } from "./store";

export interface OpenedCity {
  id: string;
  name: string;
  state: SimState;
  pagedLog: LogEntry[];
  /** Log pages of this city already in the store, which a save need not write again. */
  logPagesStored: number;
  from: LoadedFrom;
  /** A message for the player when loading did not go to plan. */
  problem: string | null;
  /**
   * Something the player should know about a city that opened as it should:
   * the buildings a save from before M5.6 lost to the wider roads (#812),
   * and that a city's factories now import raw materials (M5.7-14).
   */
  notice?: string | null;
}

/**
 * What the player is told when a save from before M5.6's road widths
 * (#812) lost buildings as it opened, or null when it lost none.
 */
export function widthsNotice(removed: number): string | null {
  if (removed <= 0) return null;
  const one = removed === 1;
  const width = (id: string): number =>
    ROAD_TYPES.find((t) => t.id === id)?.width ?? 0;
  return (
    `Roads are wider now: streets, one-ways and ramps are ${width("street")} m, avenues ${width("avenue")} m and highways ${width("highway")} m. ` +
    `This city was saved before, and ${one ? "1 building no longer fits" : `${removed.toLocaleString("en-US")} buildings no longer fit`} beside the wider roads, so ${one ? "it was" : "they were"} cleared at no cost. ` +
    `Anyone who lived there is looking for a new home.`
  );
}

/**
 * What the player is told when a city with shops or industry saved before imports
 * cost money (M5.7-14) opens for the first time since, or null. It saves
 * at the new version, so it is said once.
 */
export function importsNotice(savedBefore: boolean): string | null {
  if (!savedBefore) return null;
  return (
    "Imports now cost money: a shop earns less on goods its city's factories did not make, and a factory on raw materials no materials plant in the city made. " +
    "This city was saved before, so until enough plants and factories grow it imports what it needs, and its shops and factories pay less tax. Zone more industry to make it at home."
  );
}

/** The notices for a city as it opened, one after the other, or null when there are none. */
export function openingNotice(removedForWidths: number, savedBeforeImportCosts: boolean): string | null {
  const notes = [widthsNotice(removedForWidths), importsNotice(savedBeforeImportCosts)].filter((n): n is string => n !== null);
  return notes.length > 0 ? notes.join(" ") : null;
}

function reason(error: unknown): string {
  if (error instanceof SnapshotError) return error.message;
  return `This save could not be read: ${error instanceof Error ? error.message : String(error)}.`;
}

const randomId = (): string => crypto.randomUUID();

/**
 * Told the seed of the city about to open, before its terrain is generated,
 * so the page can generate its own copy at the same time (#203), and
 * whether it is a saved city, which the page opens behind the loading
 * screen (#327). It is told before the save is read.
 */
export type OpeningSeed = (seed: number, saved: boolean) => void;

/** A new city under a fresh id, with a message saying why if there is one. */
export function newCityFallback(
  problem: string | null,
  makeId: () => string = randomId,
  opening: OpeningSeed = () => undefined,
): OpenedCity {
  opening(NEW_CITY_SEED, false);
  return {
    id: makeId(),
    name: NEW_CITY_NAME,
    state: createState(NEW_CITY_SEED),
    pagedLog: [],
    logPagesStored: 0,
    from: "new city",
    problem,
  };
}

/**
 * Opens the city most recently opened or imported, or for saves that never
 * recorded that, the most recently saved one. If its latest snapshot is damaged,
 * falls back to the one before it. If it was written by a newer version of
 * the game, or both snapshots are damaged, it is left as it is and a new
 * city starts under a new id, so nothing overwrites it.
 *
 * `preferredId` is the city this tab ran last. When it is still saved it is
 * opened in place of the most recently opened one, so a reload keeps a tab
 * on its own city whatever other tabs have opened since.
 */
export async function openLatestCity(
  store: CityStore,
  makeId: () => string = randomId,
  preferredId: string | null = null,
  opening: OpeningSeed = () => undefined,
): Promise<OpenedCity> {
  const cities = await store.list();
  const preferred =
    preferredId === null ? undefined : cities.find((c) => c.id === preferredId);
  if (preferred) return openCity(store, preferred, makeId, opening);
  // Ties go to the most recently saved, which `list` puts first.
  const meta = cities.reduce<CityMeta | undefined>(
    (best, c) => (!best || lastOpened(c) > lastOpened(best) ? c : best),
    undefined,
  );
  if (!meta) return newCityFallback(null, makeId, opening);
  return openCity(store, meta, makeId, opening);
}

/**
 * Stores the city file the page fetched from its `?load=` address as a new
 * city and opens it, as an import does but without the reload. A file that
 * could not be fetched or is not a good city is reported in `problem`, and
 * the city the worker would have opened opens instead.
 */
export async function openLoadedFile(
  store: CityStore,
  file: LoadFileMessage,
  now: number,
  makeId: () => string = randomId,
  preferredId: string | null = null,
  opening: OpeningSeed = () => undefined,
): Promise<OpenedCity> {
  const stored = file.bytes
    ? await storeCityFile(
        store,
        undefined,
        file.fileName,
        new Uint8Array(file.bytes),
        now,
        makeId,
      )
    : {
        ok: false as const,
        error: `Could not open "${file.fileName}". ${file.error ?? "It could not be fetched."}`,
      };
  const city = await openLatestCity(
    store,
    makeId,
    stored.ok ? stored.city.id : preferredId,
    opening,
  );
  if (stored.ok) return city;
  return {
    ...city,
    problem: city.problem ? `${stored.error} ${city.problem}` : stored.error,
  };
}

interface Decoded {
  state: SimState;
  pagedLog: LogEntry[];
  logPagesStored: number;
  /** Buildings the save lost to M5.6's wider roads as it was read (#812). */
  removedForWidths: number;
  /** Whether it is a city with industry saved before imports cost money (M5.7-14). */
  savedBeforeImportCosts: boolean;
}

/**
 * Decodes stored snapshot bytes and, when the snapshot was saved without
 * its paged log, reads those entries from the city's log pages. A snapshot
 * whose pages are missing or malformed is refused like any damaged save.
 */
async function decode(
  store: CityStore,
  id: string,
  bytes: Uint8Array,
): Promise<Decoded> {
  const snapshot = deserialize(bytes);
  const { removedForWidths, savedBeforeImportCosts } = snapshot;
  if (!snapshot.logDetached)
    return {
      state: snapshot.state,
      pagedLog: snapshot.pagedLog,
      logPagesStored: 0,
      removedForWidths,
      savedBeforeImportCosts,
    };
  const { logOffset } = snapshot.state;
  const damaged = (what: string) =>
    new SnapshotError("corrupt", `This save is damaged: ${what}.`);
  if (logOffset % LOG_PAGE_SIZE !== 0)
    throw damaged("its log offset is not a whole number of pages");
  const count = logOffset / LOG_PAGE_SIZE;
  const pages = await store.readLogPages(id, count);
  if (!pages) throw damaged("part of its activity log is missing");
  const pagedLog: LogEntry[] = [];
  for (const page of pages) {
    if (
      !Array.isArray(page.entries) ||
      page.entries.length !== LOG_PAGE_SIZE ||
      !page.entries.every(isLogEntry)
    ) {
      throw damaged(`page ${page.index} of its activity log is malformed`);
    }
    for (const entry of page.entries) pagedLog.push(entry);
  }
  return {
    state: snapshot.state,
    pagedLog,
    logPagesStored: count,
    removedForWidths,
    savedBeforeImportCosts,
  };
}

async function openCity(
  store: CityStore,
  meta: CityMeta,
  makeId: () => string,
  opening: OpeningSeed,
): Promise<OpenedCity> {
  // The host generates the terrain once the save is decoded (prepareDerived).
  opening(meta.seed, true);
  const left = `"${meta.name}" was left as it is, and a new city was started.`;
  const snapshots = await store.read(meta.id);
  if (!snapshots)
    return newCityFallback(
      `The save of "${meta.name}" is missing. ${left}`,
      makeId,
      opening,
    );
  const opened = (
    { removedForWidths, savedBeforeImportCosts, ...snapshot }: Decoded,
    from: LoadedFrom,
    problem: string | null,
  ): OpenedCity => ({
    id: meta.id,
    name: meta.name,
    ...snapshot,
    from,
    problem,
    notice: openingNotice(removedForWidths, savedBeforeImportCosts),
  });
  try {
    return opened(
      await decode(store, meta.id, snapshots.latest),
      "latest save",
      null,
    );
  } catch (error) {
    if (error instanceof SnapshotError && error.code === "newer-version") {
      return newCityFallback(
        `Could not open "${meta.name}". ${error.message} ${left}`,
        makeId,
        opening,
      );
    }
    const latestProblem = reason(error);
    if (snapshots.previous) {
      try {
        const previous = await decode(store, meta.id, snapshots.previous);
        return opened(
          previous,
          "previous save",
          `The latest save of "${meta.name}" could not be used. ${latestProblem} ` +
            `Loaded the save before it, from tick ${previous.state.tick}.`,
        );
      } catch (previousError) {
        return newCityFallback(
          `Could not open "${meta.name}". ${latestProblem} The save before it could not be used either. ` +
            `${reason(previousError)} ${left}`,
          makeId,
          opening,
        );
      }
    }
    return newCityFallback(
      `Could not open "${meta.name}". ${latestProblem} ${left}`,
      makeId,
      opening,
    );
  }
}
