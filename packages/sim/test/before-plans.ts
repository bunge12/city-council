// A state as it was before version 41 (M5-01): no plans. For the migration
// and snapshot tests, which check that a version 40 save loads to the same
// city with only an empty plan list added. Every older `without...` helper
// takes them out too, through `withoutLoans`, since a state from before any
// earlier version is from before this one.

type Loose = Record<string, unknown>;

/** `state` with the field version 41 added taken out. Leaves a state that has none as it is. */
export function withoutPlans<T extends object>(state: T): T {
  if (!("plans" in state)) return state;
  const out: Loose = { ...(state as Loose) };
  delete out["plans"];
  return out as T;
}
