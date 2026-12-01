// A state as it was before version 42 (M5-11): no background jobs. For the
// migration and snapshot tests, which check that a version 41 save loads to
// the same city with only those added. Every older `without...` helper
// takes them out too, through `withoutPlans`, since a state from before any
// earlier version is from before this one.

type Loose = Record<string, unknown>;

// It takes out version 44's traffic as well.

import { withoutTraffic } from "./before-traffic";

/** `state` with the field version 42 added taken out. Leaves a state that has none as it is. */
export function withoutJobs<T extends object>(input: T): T {
  const state = withoutTraffic(input);
  if (!("jobs" in state)) return state;
  const out: Loose = { ...(state as Loose) };
  delete out["jobs"];
  return out as T;
}
