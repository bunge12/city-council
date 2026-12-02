// A state as it was before version 45 (M5-16, #480): the traffic has no
// per-zone figures, and the commercial and industrial bars no part for
// freight delay. For the migration and snapshot tests, which check that a
// version 44 save loads to the same city with only those added.

// It takes out version 46's commutes as well.

import { withoutCommutes } from "./before-commutes";

type Loose = Record<string, unknown>;
type Bar = { value: number; parts: Record<string, number> };

const ZONE_FIELDS = ["shopTrips", "shopWorkers", "shopTripsMade", "freightCongested", "freightFree"];

/** `state` with what version 45 added taken out. Leaves a state that has none of it as it is. */
export function withoutFreightDelay<T extends object>(state: T): T {
  const out: Loose = { ...(withoutCommutes(state) as Loose) };
  const traffic = out["traffic"] as Loose | undefined;
  if (traffic && typeof traffic === "object") {
    for (const key of ZONE_FIELDS) {
      const v = traffic[key];
      if (v !== undefined && (typeof v === "number" ? v !== 0 : (v as Float64Array).length !== 0)) throw new Error("a city from before version 45 had no figures by zone");
    }
    out["traffic"] = Object.fromEntries(Object.entries(traffic).filter(([key]) => !ZONE_FIELDS.includes(key)));
  }
  const demand = out["demand"] as Record<string, Bar> | undefined;
  if (demand && typeof demand === "object") {
    const bars: Record<string, Bar> = {};
    for (const [bar, was] of Object.entries(demand)) {
      if (!was || typeof was !== "object" || !was.parts) return out as T;
      if ((was.parts["freightDelay"] ?? 0) !== 0) throw new Error("a city from before version 45 had no freight delay part on its bars");
      bars[bar] = { value: was.value, parts: Object.fromEntries(Object.entries(was.parts).filter(([name]) => name !== "freightDelay")) };
    }
    out["demand"] = bars;
  }
  return out as T;
}
