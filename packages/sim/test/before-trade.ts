// A state as it was before version 53 (M5.7-06, #948): no daily balance in
// the traffic or in an assignment's output in flight, and no history of the
// shares imported in the statistics. For the migration and snapshot tests,
// which check that an older save loads to the same city with only that
// added.

type Loose = Record<string, unknown>;

/** `state` with what version 53 added taken out, at `version`. Leaves a state that has none of it as it is. */
export function withoutTrade<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(state as Loose) };
  if (version !== undefined) out["version"] = version;
  const traffic = out["traffic"];
  if (traffic && typeof traffic === "object") {
    const t: Loose = { ...(traffic as Loose) };
    delete t["trade"];
    delete t["tradeTotals"];
    out["traffic"] = t;
  }
  const stats = out["stats"];
  if (stats && typeof stats === "object") {
    const s: Loose = { ...(stats as Loose) };
    delete s["trade"];
    out["stats"] = s;
  }
  const jobs = out["jobs"] as { flight?: unknown[] } | undefined;
  if (jobs && Array.isArray(jobs.flight)) {
    const flight = jobs.flight.map((job) => {
      const j = job as { kind?: unknown; output?: unknown };
      if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
      const output: Loose = { ...(j.output as Loose) };
      delete output["trade"];
      delete output["tradeTotals"];
      return { ...j, output };
    });
    out["jobs"] = { ...jobs, flight };
  }
  return out as T;
}
