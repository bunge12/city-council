// A state as it was before version 44 (M5-13): no traffic. For the
// migration and snapshot tests, which check that a version 43 save loads to
// the same city with only that added.

type Loose = Record<string, unknown>;

/** `state` with the field version 44 added taken out. Leaves a state that has none as it is. */
export function withoutTraffic<T extends object>(state: T): T {
  if (!("traffic" in state)) return state;
  const out: Loose = { ...(state as Loose) };
  delete out["traffic"];
  return out as T;
}
