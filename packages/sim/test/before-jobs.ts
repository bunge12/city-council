// A state as it was before version 41 (M5-11): no background jobs. For the
// migration and snapshot tests, which check that a version 40 save loads to
// the same city with only those added. Every older `without...` helper
// takes them out too, through `withoutLoans`, since a state from before any
// earlier version is from before this one.

type Loose = Record<string, unknown>;

/** `state` with the field version 41 added taken out. Leaves a state that has none as it is. */
export function withoutJobs<T extends object>(state: T): T {
  if (!("jobs" in state)) return state;
  const out: Loose = { ...(state as Loose) };
  delete out["jobs"];
  return out as T;
}
