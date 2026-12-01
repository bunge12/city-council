// The plan cost panel's lines (M5-05, PRD "Plan mode": "The cost panel").
//
// Every figure is one the sim's `previewPlan` gave, through the mirror's
// `planPreview`: the construction lines by kind, road type and level, the
// compensation for the buildings in the way, the grants, the net cost, the
// treasury, the credit still available and the change in yearly upkeep.
// Nothing here adds them up, so the panel cannot disagree with what
// `BuildPlan` charges. Plain functions, so they can be tested without a page.

import { LEVEL_BRIDGE, LEVEL_ELEVATED_1, LEVEL_ELEVATED_2, LEVEL_TUNNEL, ROAD_TYPES, type ConstructionLine, type PlanPreview } from "@city-council/sim";

/** One line of the panel: what it is, and its whole dollars. */
export interface PlanLine {
  /** Names the line for tests and styling: `construction`, `eminentDomain`, `grants`, `net`, `treasury`, `credit`, `short`, `upkeep`, or a part of one. */
  id: string;
  label: string;
  amount: number;
  /** Paid by someone else, so shown with a minus. */
  minus?: boolean;
  /** A part of the line above it, shown indented. */
  part?: boolean;
  /** The city cannot pay it: shown in the warning colour. */
  warn?: boolean;
  /** A yearly change, shown with its sign. */
  signed?: boolean;
}

/** Words for a level a plan item is at. Ground says nothing. */
const LEVEL_WORDS: Readonly<Record<number, string>> = {
  [LEVEL_BRIDGE]: "bridge",
  [LEVEL_TUNNEL]: "tunnel",
  [LEVEL_ELEVATED_1]: "elevated",
  [LEVEL_ELEVATED_2]: "elevated, upper",
};

function typeName(type: number): string {
  return ROAD_TYPES[type]?.name ?? "Road";
}

/** A construction line's label: "Avenue, 320 m", "Upgrade to avenue, 120 m", "Remove street, tunnel, 60 m". */
export function constructionLabel(line: ConstructionLine): string {
  const name = typeName(line.type);
  const what = line.kind === "road" ? name : line.kind === "upgrade" ? `Upgrade to ${name.toLowerCase()}` : `Remove ${name.toLowerCase()}`;
  const level = LEVEL_WORDS[line.level];
  return `${what}${level ? `, ${level}` : ""}, ${Math.round(line.length).toLocaleString("en-US")} m`;
}

function counted(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n.toLocaleString("en-US")} ${many}`;
}

/**
 * The panel's lines for preview `p`: construction and its lines, eminent
 * domain, grants and each program, the net cost, then what the city has to
 * pay it with, how far short it is when the treasury and the overdraft do
 * not cover it, and the change in yearly upkeep. The net cost, and the
 * shortfall, are in the warning colour when it is not covered.
 */
export function planLines(p: PlanPreview): PlanLine[] {
  const lines: PlanLine[] = [];
  lines.push({ id: "construction", label: "Construction", amount: p.construction.total });
  for (const l of p.construction.lines) {
    lines.push({ id: `construction:${l.kind}:${l.type}:${l.level}`, label: constructionLabel(l), amount: l.cost, part: true });
  }
  const taken = p.eminentDomain.buildings.length;
  lines.push({
    id: "eminentDomain",
    label: taken === 0 ? "Eminent domain" : `Eminent domain, ${counted(taken, "building", "buildings")}`,
    amount: p.eminentDomain.compensation.total,
  });
  lines.push({ id: "grants", label: "Grants", amount: p.grants.total, minus: true });
  for (const g of p.grants.lines) {
    lines.push({ id: `grants:${g.program}`, label: `${g.name}, ${Math.round(g.share * 100)}%`, amount: g.amount, minus: true, part: true });
  }
  lines.push({ id: "net", label: "Net cost", amount: p.netCost, warn: !p.covered });
  lines.push({ id: "treasury", label: "Treasury", amount: p.treasury });
  lines.push({ id: "credit", label: "Credit available", amount: p.credit });
  if (!p.covered) lines.push({ id: "short", label: "Short by", amount: p.shortBy, warn: true });
  lines.push({ id: "upkeep", label: "Upkeep a year", amount: p.upkeepChange, signed: true });
  return lines;
}

/** The items the city cannot build now, each with why: those `previewPlan` flagged. */
export function flaggedItems(p: PlanPreview): { id: number; kind: string; reason: string }[] {
  const out: { id: number; kind: string; reason: string }[] = [];
  for (const i of p.items) if (i.reason !== null) out.push({ id: i.id, kind: i.kind, reason: i.reason });
  return out;
}

/** Words for each kind of plan item. */
export const ITEM_WORDS: Readonly<Record<string, string>> = {
  road: "Road",
  upgrade: "Upgrade",
  removeRoad: "Road removal",
  removeBuilding: "Building removal",
};

/**
 * Why `BuildPlan` would refuse to build what `p` priced, in the words it
 * would refuse with, or null when it would build it: an item flagged, then
 * money the treasury and the overdraft cannot cover. A preview the sim
 * could not make gives its own reason, and one with no items says there is
 * nothing to build.
 */
export function buildRefusal(p: PlanPreview | { ok: false; reason: string }): string | null {
  if (!p.ok) return p.reason;
  if (p.items.length === 0) return "There is nothing to build";
  const first = p.items.find((i) => i.reason !== null);
  if (first) return `Item ${first.id} cannot be built: ${first.reason ?? ""}`;
  return p.refusal;
}

/** What the panel warns before a build that takes buildings, or null: buildings never come back, so it cannot be undone. */
export function noUndoWarning(p: PlanPreview): string | null {
  const n = p.eminentDomain.buildings.length;
  if (n === 0) return null;
  return `Takes ${counted(n, "building", "buildings")}: this build cannot be undone`;
}
