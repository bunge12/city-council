import { BUILDINGS_BALANCE, BUILDING_TYPES, BUS_STATIONS, LANDMARKS, ZONING_BALANCE, type BuildingGround, type BuildingInfo, type HomeCommute } from "@city-council/sim";
import { formatMoneyShort } from "./format";
import { useBuildingHover } from "./store";
import { TRADE_HINT, chainRole } from "./trade-lines";

/** The kind a city-owned building is: its bus station's kind (M6-23) or its landmark. */
function cityKind(b: Pick<BuildingInfo, "type" | "station">): { id: string; name: string; upkeepPerYear: number } | undefined {
  return b.station ? BUS_STATIONS[b.type] : LANDMARKS[b.type];
}

/** Offset of the readout from the pointer, CSS pixels. */
const OFFSET = 18;

/** Why no newcomer would move into a home, as the mirror's `whyNoNewcomers` says (M3-08). */
export type NoNewcomers = "abandoned" | "noRoute" | "noDemand" | null;

/**
 * Who is in a building, from the mirror (issue M3-17): the people living
 * there, its jobs filled, and why no newcomer would move in. Each is left
 * out where the caller does not know it.
 */
export interface Occupants {
  people: number;
  filled?: number;
  why?: NoNewcomers;
  /** What it pays a year in tax, the sim's `buildingTaxPerYear` on the mirror (M4-16). Left out where not known. */
  tax?: number;
  /** Its traffic zone's freight delay, the sim's `buildingFreightDelay` on the mirror (#485). Left out where not known. */
  freightDelay?: number;
  /** What the imports take from its tax a year, the sim's `buildingImportCut` on the mirror (M5.7-14). Left out where not known. */
  importCut?: number;
  /**
   * Where its traffic zone's raw materials or goods come from, or go to,
   * as `supplyLine` says it (M5.7-17), or null where it says nothing. Left
   * out where not known.
   */
  supply?: string | null;
  /** Its pops' average commute, asked of the sim (#485). Left out until the sim has answered for this building. */
  commute?: HomeCommute;
}

/** A landmark's stage and how many it has (M4-17, protocol/landmark-stage.ts). */
export interface Stage {
  stage: number;
  stages: number;
}

/**
 * The money line: what a building is worth and what it pays a year in tax,
 * "Value $412K · Tax $3.1K a year" (M4-16). Tax is left out where not known.
 * A factory or a shop whose zone imports says what the imports took from
 * that tax, "Tax $3.1K a year, imports took $900" (M5.7-14).
 * A landmark pays no tax and is not for sale, so it gives its upkeep (M4-17).
 */
export function moneyLine(b: BuildingInfo, occupants?: Occupants): string {
  if (b.landmark) return `Upkeep ${formatMoneyShort(cityKind(b)?.upkeepPerYear ?? 0)} a year`;
  const value = `Value ${formatMoneyShort(b.value)}`;
  if (occupants?.tax === undefined) return value;
  const cut = occupants.importCut ?? 0;
  const imports = cut > 0 ? `, imports took ${formatMoneyShort(cut)}` : "";
  return `${value} · Tax ${formatMoneyShort(occupants.tax)} a year${imports}`;
}

/** What the state line says a reason for an empty home is. */
const WHY: Record<"noRoute" | "noDemand", string> = {
  noRoute: "no road to an outside connection",
  noDemand: "nobody is moving to the city",
};

function count(n: number): string {
  return n.toLocaleString("en-US");
}

/** The residents part: people living there against its room, or its room alone when `people` is not known. */
function homePart(b: BuildingInfo, people: number | undefined): string {
  const noun = b.residents === 1 ? "resident" : "residents";
  if (people === undefined) return `${count(b.residents)} ${noun}`;
  return `${count(people)}/${count(b.residents)} ${noun}`;
}

/** The jobs part: jobs filled against jobs offered, or the jobs alone when `filled` is not known. */
function jobsPart(b: BuildingInfo, filled: number | undefined): string {
  const noun = b.jobs === 1 ? "job" : "jobs";
  if (filled === undefined) return `${count(b.jobs)} ${noun}`;
  return `${count(filled)}/${count(b.jobs)} ${noun}`;
}

/**
 * The lines the readout shows for a building: its type, then zone and
 * density with the lot size, for industry whether it is a materials plant
 * or a factory (M5.7-05), and who is in it, as
 * "Mixed M2 (6 × 6 lot) · 191/200 residents · 48/54 jobs" or
 * "Industrial I1 (3 × 4 lot) · Materials plant · 4/4 jobs", then its state
 * when it is not ordinary (issue M3-17). A part is left out where the
 * building offers none: no residents part for a building nobody lives in,
 * no jobs part for one with no jobs, and neither for an abandoned one,
 * which offers no room or jobs (M3-24) and whose state line says so. The
 * state line says when it is vacant or abandoned, or a home stands empty
 * and why no newcomer would come. Without `occupants`, a home says its
 * room and a workplace its jobs.
 */
export function buildingLines(b: BuildingInfo, occupants?: Occupants, stage?: Stage | null): { title: string; detail: string; state: string | null } {
  // A landmark has no zone, room or jobs (M4-13): its name, its stage and its lot (M4-17).
  if (b.landmark) {
    const parts = ["City-owned", ...(stage ? [`stage ${stage.stage} of ${stage.stages}`] : []), `${b.width} × ${b.depth} lot`];
    return { title: cityKind(b)?.name ?? "Landmark", detail: parts.join(" · "), state: null };
  }
  const type = BUILDING_TYPES[b.type];
  const zone = ZONING_BALANCE.zones[b.zone - 1];
  const home = (type?.residents[1] ?? 0) > 0;
  // A workplace by its type, so an abandoned one, which offers no jobs, still says it is one.
  const work = (type?.jobsPerCell ?? 0) > 0;
  const parts = [`${zone?.name ?? "?"} ${zone?.letter ?? "?"}${b.density} (${b.width} × ${b.depth} lot)`];
  const kind = industryKind(b.type);
  if (kind) parts.push(kind);
  if (home && !b.abandoned) parts.push(homePart(b, occupants?.people));
  if (work && !b.abandoned) parts.push(jobsPart(b, occupants?.filled));
  return {
    title: type?.name ?? "Building",
    detail: parts.join(" · "),
    state: stateLine(b, home, work, occupants),
  };
}

/** What an industrial building is in the chain (M5.7-05): "Materials plant" or "Factory", or null outside industry. */
export function industryKind(type: number): string | null {
  const makes = BUILDING_TYPES[type]?.makes;
  return makes === "materials" ? "Materials plant" : makes === "goods" ? "Factory" : null;
}

/** The state line, or null for a building in ordinary use. */
function stateLine(b: BuildingInfo, home: boolean, work: boolean, occupants: Occupants | undefined): string | null {
  if (b.abandoned) return "Abandoned";
  const why = home && occupants?.why && occupants.why !== "abandoned" ? WHY[occupants.why] : null;
  if (b.vacant) return why ? `Vacant · ${why}` : "Vacant";
  // A mixed building with people at work in it is not empty, though nobody lives there.
  if (home && occupants?.people === 0 && why && !(work && (occupants.filled ?? 0) > 0)) return `Empty · ${why}`;
  return null;
}

/** Whether a building of type `type` offers factory jobs, whose freight the traffic can hold up (#480). */
export function shipsFreight(type: number): boolean {
  const t = BUILDING_TYPES[type];
  if (!t || t.jobsPerCell <= 0) return false;
  return (BUILDINGS_BALANCE.jobMix[t.zone]?.[t.density - 1]?.industrial ?? 0) > 0;
}

/** Seconds as whole minutes, "14 min", or "under 1 min". */
export function minutesText(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 1 ? "under 1 min" : `${m.toLocaleString("en-US")} min`;
}

/**
 * The traffic line (#485): a home's average commute, its pops' as the sim
 * last read them, and a factory's freight delay, its traffic zone's. A
 * mixed building can say both. Null for a building that says neither, an
 * abandoned one, a home before the sim has answered and a home none of
 * whose workers commutes.
 */
export function trafficLine(b: BuildingInfo, occupants?: Occupants): string | null {
  if (b.landmark || b.abandoned) return null;
  const parts: string[] = [];
  const c = occupants?.commute;
  if (c && c.workers > 0 && (BUILDING_TYPES[b.type]?.residents[1] ?? 0) > 0) parts.push(`Commute ${minutesText(c.seconds)} on average`);
  const delay = occupants?.freightDelay;
  if (delay !== undefined && shipsFreight(b.type)) {
    const times = Math.round(delay * 10) / 10;
    parts.push(times > 1 ? `Freight takes ${times.toFixed(1)}× as long as on empty roads` : "Freight moves at free-flow speed");
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The state a building's data attribute names: `abandoned`, `vacant` or `inUse`. */
export function useName(b: BuildingInfo): "abandoned" | "vacant" | "inUse" {
  return b.abandoned ? "abandoned" : b.vacant ? "vacant" : "inUse";
}

/**
 * What the readout says of a building's ground when it is no longer zoned
 * as it was built (M3-14), or null when it is: on ground zoned for
 * something else it stands as a permitted existing use and the ground
 * rebuilds under its zoning once it is abandoned; on ground zoned up its
 * owner may redevelop.
 */
export function groundLine(ground: BuildingGround | null): string | null {
  if (!ground || ground.kind === "as-built") return null;
  const zone = ZONING_BALANCE.zones[ground.zone - 1];
  const label = zone ? `${zone.name} ${zone.letter}${ground.density}` : null;
  if (ground.kind === "zoned-up") return `Zoned up to ${label ?? "?"} · may redevelop`;
  return label ? `Permitted existing use · rebuilds as ${label} once abandoned` : "Permitted existing use · its ground is no longer zoned";
}

/**
 * Next to the cursor over a building while no tool is on (issue M2-15): its
 * type, zone and density, lot size in cells, who is in it and, when it is
 * not in ordinary use, its state (issue M3-17). When its ground is zoned
 * for something else, or zoned up, a line says so (M3-14). Then what it is
 * worth and its yearly tax (M4-16). A factory, a shop and a materials plant
 * say where their area's supply comes from or goes (M5.7-17), and that a
 * click opens the trade panel. The bulldozer shows the same but the
 * money line, since its tag prices the building (issue 116). The numbers are on data attributes too, for
 * tests.
 */
export function BuildingReadout() {
  const hover = useBuildingHover((s) => s.hover);
  if (!hover) return null;
  const b = hover.building;
  const o = hover.occupants;
  const { title, detail, state } = buildingLines(b, o, hover.stage);
  const ground = groundLine(hover.ground);
  const traffic = trafficLine(b, o);
  return (
    <div
      className="road-readout building-readout"
      id="building-readout"
      role="status"
      data-building={String(b.id)}
      data-type={b.landmark ? (cityKind(b)?.id ?? "") : (BUILDING_TYPES[b.type]?.id ?? "")}
      data-landmark={String(b.landmark)}
      data-stage={hover.stage ? String(hover.stage.stage) : ""}
      data-upkeep={b.landmark ? String(cityKind(b)?.upkeepPerYear ?? 0) : ""}
      data-zone={String(b.zone)}
      data-makes={b.landmark ? "" : (BUILDING_TYPES[b.type]?.makes ?? "")}
      data-density={String(b.density)}
      data-width={String(b.width)}
      data-depth={String(b.depth)}
      data-residents={String(b.residents)}
      data-ground={hover.ground?.kind ?? ""}
      data-people={String(o.people)}
      data-jobs={String(b.jobs)}
      data-filled={String(o.filled ?? 0)}
      data-use={useName(b)}
      data-why={o.why ?? ""}
      data-value={String(b.value)}
      data-tax={o.tax === undefined ? "" : String(o.tax)}
      data-supply={o.supply ?? ""}
      data-import-cut={o.importCut === undefined ? "" : String(o.importCut)}
      data-freight-delay={o.freightDelay === undefined || !shipsFreight(b.type) ? "" : String(o.freightDelay)}
      data-commute={o.commute ? String(o.commute.seconds) : ""}
      data-commute-workers={o.commute ? String(o.commute.workers) : ""}
      style={{ left: hover.x + OFFSET, top: hover.y + OFFSET }}
    >
      <div className="what">{title}</div>
      <div className="detail">{detail}</div>
      {state && (
        <div className="state" id="building-state">
          {state}
        </div>
      )}
      {ground ? <div className="detail ground">{ground}</div> : null}
      {traffic ? (
        <div className="traffic" id="building-traffic">
          {traffic}
        </div>
      ) : null}
      {o.supply ? (
        <div className="traffic supply" id="building-supply">
          {o.supply}
        </div>
      ) : null}
      <div className="money" id="building-money">
        {moneyLine(b, o)}
      </div>
      {!b.landmark && !b.abandoned && chainRole(b.type) ? (
        <div className="hint" id="building-trade-hint">
          {TRADE_HINT}
        </div>
      ) : null}
      {hover.plan ? (
        <div className="state plan-take" id="building-plan" data-compensation={String(hover.plan.compensation)}>
          {hover.plan.name} takes it · {formatMoneyShort(hover.plan.compensation)} compensation
        </div>
      ) : null}
    </div>
  );
}
