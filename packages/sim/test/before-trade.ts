// A state as it was before version 53 (M5.7-06, #948): no daily balance in
// the traffic or in an assignment's output in flight, and no history of the
// shares imported in the statistics. For the migration and snapshot tests,
// which check that an older save loads to the same city with only that
// added. Version 54 (#948's second half) added the kind of industry the
// grower built last, so a state before version 53 has none of that either.

type Loose = Record<string, unknown>;

/**
 * `state` with the delay spilled back, which version 59 (M5.7-12, #954)
 * added to the traffic and to an assignment's output in flight, taken out,
 * at `version`. Leaves a state that has none as it is. The bus stops,
 * which version 61 (M6-03, #1057) added, the bus lines version 62
 * (M6-04, #1058) added, the trips by mode version 63 (M6-07, #1061)
 * added and the lines' paths version 64 (M6-08, #1062) added last, go too.
 */
export function withoutSpill<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...withoutModeTrips(state as Loose) };
  delete out["stops"];
  delete out["lines"];
  if (version !== undefined) out["version"] = version;
  const traffic = out["traffic"];
  if (traffic && typeof traffic === "object") {
    const t: Loose = { ...(traffic as Loose) };
    delete t["spill"];
    out["traffic"] = t;
  }
  const jobs = out["jobs"] as { flight?: unknown } | undefined;
  if (jobs && Array.isArray(jobs.flight)) {
    const flight = jobs.flight.map((job: unknown) => {
      const j = job as { kind?: unknown; output?: unknown };
      if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
      const o: Loose = { ...(j.output as Loose) };
      delete o["spill"];
      return { ...j, output: o };
    });
    out["jobs"] = { ...jobs, flight };
  }
  return out as T;
}

/**
 * `state` with the earlier passes' times and every kept pass's weight,
 * which version 58 (#1001) added to the traffic, taken out, at `version`,
 * and what version 59 added after it (`withoutSpill`).
 * Leaves a state whose traffic has none of them as it is.
 */
export function withoutEarlierPasses<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...withoutSpill(state as Loose) };
  if (version !== undefined) out["version"] = version;
  const traffic = out["traffic"];
  if (traffic && typeof traffic === "object") {
    const t: Loose = { ...(traffic as Loose) };
    delete t["routedEarlier"];
    delete t["routedEarliest"];
    delete t["passWeight"];
    out["traffic"] = t;
  }
  return out as T;
}

/**
 * `state` with the junctions' factors, which version 57 (M5.7-11, #953)
 * added to the traffic and to an assignment's output in flight, taken out,
 * at `version`. Leaves a state that has none as it is. What versions 58
 * and 59 added is taken out too (`withoutEarlierPasses`).
 */
export function withoutJunctionFactors<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...withoutEarlierPasses(state as Loose) };
  if (version !== undefined) out["version"] = version;
  const traffic = out["traffic"];
  if (traffic && typeof traffic === "object") {
    const t: Loose = { ...(traffic as Loose) };
    delete t["junctionFactor"];
    delete t["routedFactor"];
    out["traffic"] = t;
  }
  const jobs = out["jobs"] as { flight?: unknown } | undefined;
  if (jobs && Array.isArray(jobs.flight)) {
    const flight = jobs.flight.map((job: unknown) => {
      const j = job as { kind?: unknown; output?: unknown };
      if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
      const o: Loose = { ...(j.output as Loose) };
      delete o["junctionFactor"];
      return { ...j, output: o };
    });
    out["jobs"] = { ...jobs, flight };
  }
  return out as T;
}

/**
 * `state` with each period's age and the tick of the last road change,
 * which version 56 (M5.7-10, #952) added to the traffic, taken out, at
 * `version`. Leaves a state whose traffic has neither as it is. What
 * versions 57 and 58 added is taken out too (`withoutJunctionFactors`).
 */
export function withoutBlendAge<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...withoutJunctionFactors(state as Loose) };
  if (version !== undefined) out["version"] = version;
  const traffic = out["traffic"];
  if (traffic && typeof traffic === "object") {
    const t: Loose = { ...(traffic as Loose) };
    delete t["blendAge"];
    delete t["blendFrom"];
    out["traffic"] = t;
  }
  return out as T;
}

/**
 * `state` with the industrial bar's `imports` part, which version 55
 * (M5.7-14, #956) put in place of `goodsNeeded`, named `goodsNeeded` again
 * at 0, at `version`. Leaves a state whose bar has no `imports` part as it is.
 * What version 56 added is taken out too (`withoutBlendAge`).
 */
export function withoutImports<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...withoutBlendAge(state as Loose) };
  if (version !== undefined) out["version"] = version;
  const demand = out["demand"] as Record<string, { value: number; parts: Record<string, number> }> | undefined;
  const industrial = demand?.["industrial"];
  if (!demand || !industrial || !("imports" in industrial.parts)) return out as T;
  const parts: Record<string, number> = {};
  for (const [name, part] of Object.entries(industrial.parts)) {
    if (name === "imports") parts["goodsNeeded"] = 0;
    else parts[name] = part;
  }
  out["demand"] = { ...demand, industrial: { value: industrial.value, parts } };
  return out as T;
}

/** `state` with the kind of industry built last, which version 54 added, taken out, at `version`: what version 55 changed is taken back too (`withoutImports`). */
export function withoutLastIndustry<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...withoutImports(state as Loose) };
  if (version !== undefined) out["version"] = version;
  delete out["lastIndustry"];
  return out as T;
}

/** `state` with what versions 53 and 54 added taken out, at `version`. Leaves a state that has none of it as it is. */
export function withoutTrade<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...withoutLastIndustry(state as Loose, version) };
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

/**
 * `state` with the trips by mode, which version 63 (M6-07, #1061) added to
 * the traffic, to an assignment's output in flight and, as a history, to
 * the statistics, taken out, at `version`. Leaves a state that has none as
 * it is. The node flags version 64 widened go back to bytes too.
 */
export function withoutModeTrips<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(withByteNodeFlags(withoutLinePaths(state)) as Loose) };
  if (version !== undefined) out["version"] = version;
  const traffic = out["traffic"];
  if (traffic && typeof traffic === "object") {
    const t: Loose = { ...(traffic as Loose) };
    delete t["modeTrips"];
    out["traffic"] = t;
  }
  const stats = out["stats"];
  if (stats && typeof stats === "object") {
    const s: Loose = { ...(stats as Loose) };
    delete s["modes"];
    out["stats"] = s;
  }
  const jobs = out["jobs"] as { flight?: unknown } | undefined;
  if (jobs && Array.isArray(jobs.flight)) {
    const flight = jobs.flight.map((job: unknown) => {
      const j = job as { kind?: unknown; output?: unknown };
      if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
      const o: Loose = { ...(j.output as Loose) };
      delete o["modeTrips"];
      return { ...j, output: o };
    });
    out["jobs"] = { ...jobs, flight };
  }
  return out as T;
}

/**
 * `state` with the lines' paths, which version 65 (M6-08, #1062) added
 * last, and an assignment in flight's line figures, taken out, at
 * `version`. Leaves a state that has none as it is.
 */
export function withoutLinePaths<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(withoutBusTrips(state) as Loose) };
  if (version !== undefined) out["version"] = version;
  delete out["linePaths"];
  const jobs = out["jobs"] as { flight?: unknown } | undefined;
  if (jobs && Array.isArray(jobs.flight)) {
    const flight = jobs.flight.map((job: unknown) => {
      const j = job as { kind?: unknown; output?: unknown };
      if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
      const o: Loose = Object.fromEntries(Object.entries(j.output as Loose).filter(([key]) => !key.startsWith("line")));
      return { ...j, output: o };
    });
    out["jobs"] = { ...jobs, flight };
  }
  return out as T;
}

/**
 * `state` with what version 66 (M6-09, #1063) added taken out, at `version`:
 * the bus trips, the riders on each line and hop, and both in an assignment's
 * output in flight, and what versions 67 and 68 added (`withoutLineCrowds`).
 * Leaves a state that has none as it is.
 */
export function withoutBusTrips<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(withoutLineCrowds(state) as Loose) };
  if (version !== undefined) out["version"] = version;
  delete out["busTrips"];
  const paths = out["linePaths"];
  if (paths && typeof paths === "object") {
    const p: Loose = { ...(paths as Loose) };
    delete p["hopRiders"];
    delete p["riders"];
    out["linePaths"] = p;
  }
  const jobs = out["jobs"] as { flight?: unknown } | undefined;
  if (jobs && Array.isArray(jobs.flight)) {
    const flight = jobs.flight.map((job: unknown) => {
      const j = job as { kind?: unknown; output?: unknown };
      if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
      const o: Loose = Object.fromEntries(Object.entries(j.output as Loose).filter(([key]) => !key.startsWith("bus") && key !== "lineHopRiders" && key !== "lineRiders"));
      return { ...j, output: o };
    });
    out["jobs"] = { ...jobs, flight };
  }
  return out as T;
}

/**
 * `state` with what version 69 (M6-12, #1066) and later added taken out, at
 * `version`: the transit fares line, the transit operating line, the
 * fare and the money by line, and the bikes (`withoutBikeTrips`). Leaves a
 * budget that has none as it is.
 */
export function withoutFares<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(withoutBikeTrips(state) as Loose) };
  if (version !== undefined) out["version"] = version;
  const budget = out["budget"] as Loose | undefined;
  if (budget && "fare" in budget) {
    const b: Loose = { ...budget };
    delete b["fare"];
    delete b["lineMonth"];
    delete b["lineLastMonth"];
    // The fares line after the loans taken, the operating line last.
    const drop = (ledger: Float64Array) => Float64Array.from([...ledger.subarray(0, 11), ...ledger.subarray(12, ledger.length - 1)]);
    b["month"] = drop(b["month"] as Float64Array);
    b["lastMonth"] = drop(b["lastMonth"] as Float64Array);
    out["budget"] = b;
  }
  return out as T;
}

/** `state` without the lines' crowding version 67 (M6-10, #1064) added last, at `version`. And what version 68 added (`withoutFares`). Leaves a state that has none as it is. */
export function withoutLineCrowds<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(withoutStations(state) as Loose) };
  if (version !== undefined) out["version"] = version;
  delete out["lineCrowds"];
  return out as T;
}

/**
 * `state` with what version 68 (M6-23, #1079) and later added taken out,
 * at `version`: each stop's station building, the fares and the bikes. Leaves a state that has none as
 * it is.
 */
export function withoutStations<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(state as Loose) };
  if (version !== undefined) out["version"] = version;
  const stops = out["stops"];
  if (stops && typeof stops === "object") {
    const s: Loose = { ...(stops as Loose) };
    delete s["building"];
    out["stops"] = s;
  }
  return withoutFares(out as T);
}

/**
 * `state` with what version 69 (M6-11, #1065) added taken out, at
 * `version`: the trips by bike, and in an assignment's output in flight;
 * the travel table's bike rows and bike sources in the last whole table; a
 * dirty rebuild's bike times, zones and sources. Leaves a state that has
 * none as it is.
 */
export function withoutBikeTrips<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(state as Loose) };
  if (version !== undefined) out["version"] = version;
  delete out["bikeTrips"];
  const jobs = out["jobs"] as { flight?: unknown } | undefined;
  if (jobs && Array.isArray(jobs.flight)) {
    const flight = jobs.flight.map((job: unknown) => {
      const j = job as { kind?: unknown; output?: unknown };
      if (j.kind !== "assignment" || typeof j.output !== "object" || j.output === null) return job;
      const o: Loose = Object.fromEntries(Object.entries(j.output as Loose).filter(([key]) => !key.startsWith("bike")));
      return { ...j, output: o };
    });
    out["jobs"] = { ...jobs, flight };
  }
  const last = out["travelLast"] as { table?: unknown; sources?: unknown } | null | undefined;
  // Only a table with its bike rows, so a state already without them keeps its car rows.
  if (last && last.table instanceof Uint16Array && last.sources instanceof Int32Array && "bikeTrips" in (state as Loose)) {
    out["travelLast"] = { ...last, table: last.table.slice(0, last.table.length / 2), sources: last.sources.slice(0, last.sources.length / 2) };
  }
  const graph = out["travelGraph"] as Loose | null | undefined;
  if (graph && graph["sources"] instanceof Int32Array && "bikeTime" in graph) {
    const g: Loose = { ...graph };
    const sources = g["sources"] as Int32Array;
    g["sources"] = sources.slice(0, sources.length / 2);
    delete g["bikeTime"];
    delete g["bikeZoneOf"];
    delete g["bikeSources"];
    out["travelGraph"] = g;
  }
  return out as T;
}

/** `state` with its node flags in bytes, as they were before version 64 (M6-25, #1098) gave them 32 bits for the main road, at `version`. */
export function withByteNodeFlags<T extends object>(state: T, version?: number): T {
  const out: Loose = { ...(state as Loose) };
  if (version !== undefined) out["version"] = version;
  const roads = out["roads"] as { nodeFlags?: ArrayLike<number> } | undefined;
  if (roads?.nodeFlags) out["roads"] = { ...roads, nodeFlags: Uint8Array.from(roads.nodeFlags) };
  return out as T;
}
