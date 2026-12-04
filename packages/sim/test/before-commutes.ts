// A state as it was before version 46 (M5-15): no commutes on the pops, no
// running totals of them, no commute part on the residential bar, and no
// copy of the congested times the travel table read. For the migration and
// snapshot tests, which check that a version 45 save loads to the same city
// with only those added. Every older `without...` helper takes them out
// too, through `withoutFreightDelay`. Version 48's `periodFrom` on the
// traffic goes as well (#569).
import { withoutPeriodFrom } from "./before-directions";

type Loose = Record<string, unknown>;

/** `state` with the fields version 46 added taken out. Leaves a state that has none as it is. */
export function withoutCommutes<T extends object>(state: T): T {
  const out: Loose = { ...(withoutPeriodFrom(state) as Loose) };
  delete out["travelBasis"];
  if (out["pops"] && typeof out["pops"] === "object") {
    const pops: Loose = { ...(out["pops"] as Loose) };
    delete pops["commute"];
    out["pops"] = pops;
  }
  if (out["stats"] && typeof out["stats"] === "object") {
    const stats = out["stats"] as Loose;
    const totals: Loose = { ...(stats["totals"] as Loose) };
    const history: Loose = { ...(stats["history"] as Loose) };
    delete totals["commuteSeconds"];
    delete totals["commuteWorkers"];
    delete history["commuteSeconds"];
    delete history["commuteWorkers"];
    out["stats"] = { ...stats, totals, history };
  }
  if (out["demand"] && typeof out["demand"] === "object") {
    const demand = out["demand"] as Loose;
    const residential = demand["residential"] as { value: number; parts: Loose } | undefined;
    if (residential) {
      const parts: Loose = { ...residential.parts };
      delete parts["commute"];
      out["demand"] = { ...demand, residential: { ...residential, parts } };
    }
  }
  return out as T;
}
