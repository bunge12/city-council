// Which plans this viewer hides, kept in this browser (M5-05, PRD "Plans
// are shared"). Whether a plan shows is each viewer's own choice, so it is
// never sim state: it lives in local storage, by city, and comes back after
// a reload. A plan's id is reused once the plan is gone, and the page drops
// a gone plan's id from what it hides (main.ts), which this then keeps.

/** The local storage key: a JSON object of hidden plan ids by city id. */
export const HIDDEN_PLANS_KEY = "city-council:hidden-plans";

/** At most this many cities are remembered; the oldest kept goes first. */
const CITIES_KEPT = 32;

type Store = Pick<Storage, "getItem" | "setItem">;

function read(storage: Store | null): Record<string, number[]> {
  try {
    const raw = storage?.getItem(HIDDEN_PLANS_KEY);
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const out: Record<string, number[]> = {};
    for (const [city, ids] of Object.entries(value as Record<string, unknown>)) {
      if (Array.isArray(ids)) out[city] = ids.filter((id): id is number => Number.isSafeInteger(id) && (id as number) >= 0);
    }
    return out;
  } catch {
    return {};
  }
}

/** The hidden plans of the city this page runs, read when it opens and written when they change. */
export class HiddenPlans {
  private readonly storage: Store | null;
  private city: string | null = null;

  constructor(storage: Store | null) {
    this.storage = storage;
  }

  /** The city `city` is open: calls `restore` with the plans hidden in it, once a city, when it first opens. */
  open(city: string, restore: (ids: number[]) => void): void {
    if (this.city === city) return;
    this.city = city;
    restore(read(this.storage)[city] ?? []);
  }

  /** Keeps `ids` as the hidden plans of the open city. Nothing before a city opens. */
  keep(ids: readonly number[]): void {
    if (this.city === null) return;
    const city = this.city;
    // Newest last, so the oldest go first once too many are kept.
    const others = Object.entries(read(this.storage)).filter(([c]) => c !== city);
    const kept = ids.length > 0 ? [...others, [city, [...ids]] as const] : others;
    const all = Object.fromEntries(kept.slice(Math.max(0, kept.length - CITIES_KEPT)));
    try {
      this.storage?.setItem(HIDDEN_PLANS_KEY, JSON.stringify(all));
    } catch {
      // Storage full or blocked: the choice holds for this visit only.
    }
  }
}
