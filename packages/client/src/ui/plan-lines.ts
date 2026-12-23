// The plan cost panel's lines (M5-05, PRD "Plan mode": "The cost panel").
//
// Every figure is one the sim's `previewPlan` gave, through the mirror's
// `planPreview`: the construction lines by kind, road type and level, the
// compensation for the buildings in the way, the grants, the net cost, the
// treasury, the credit still available and the change in yearly upkeep.
// Nothing here adds them up, so the panel cannot disagree with what
// `BuildPlan` charges. Plain functions, so they can be tested without a page.

import { keepsLots } from "../tools/edit-tool";
import {
  ITEM_REMOVE_BUILDING,
  ITEM_REMOVE_ROAD,
  ITEM_ROAD,
  ITEM_UPGRADE,
  LEVEL_BRIDGE,
  LEVEL_BORE,
  LEVEL_VIADUCT,
  LEVEL_ELEVATED_1,
  LEVEL_ELEVATED_2,
  LEVEL_TUNNEL,
  isItem,
  nothingToBuild,
  planBuildRefusal,
  planName,
  planPlayer,
  type ConstructionLine,
  type PlanPreview,
  type PlanView,
} from "@city-council/sim";
import { shownRoadType } from "../protocol/road-types-shown";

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
  [LEVEL_VIADUCT]: "bridge",
  [LEVEL_BORE]: "tunnel",
  [LEVEL_TUNNEL]: "tunnel",
  [LEVEL_ELEVATED_1]: "elevated",
  [LEVEL_ELEVATED_2]: "elevated, upper",
};

function typeName(type: number): string {
  return shownRoadType(type)?.name ?? "Road";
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
 * Why `BuildPlan` would refuse to build what `p` priced, or null when it
 * would build it: the sim's own `planBuildRefusal`, an item flagged and
 * then money. A preview the sim could not make gives its own reason, and a
 * plan with no items the sim's words for that.
 */
export function buildRefusal(p: PlanPreview | { ok: false; reason: string }): string | null {
  if (!p.ok) return p.reason;
  if (p.items.length === 0) return nothingToBuild(p.plan);
  return planBuildRefusal(p);
}

/** What the panel warns before a build that takes buildings, or null: buildings never come back, so it cannot be undone. */
export function noUndoWarning(p: PlanPreview): string | null {
  const n = p.eminentDomain.buildings.length;
  if (n === 0) return null;
  return `Takes ${counted(n, "building", "buildings")}: this build cannot be undone`;
}

/** What the mirror's `planPreview` gives for a plan: the sim's answer and whether it is current, or null before the first. */
export type ShownPreview = { preview: PlanPreview | { ok: false; reason: string }; current: boolean } | null;

/** What the readout over a planned item says (#513). */
export interface PlanItemReadout {
  item: number;
  plan: number;
  kind: "road" | "upgrade" | "removeRoad" | "removeBuilding";
  /** "Planned avenue", "Planned upgrade to avenue", "Planned removal of street", "Planned removal of a building". */
  title: string;
  planName: string;
  /** The id of the player who drew the plan. */
  player: string;
  /** Waiting for the sim's first answer, buildable now, or flagged. */
  state: "checking" | "ok" | "flagged";
  /** Metres it builds, changes or removes; 0 for a building removal, and until checked. */
  length: number;
  /**
   * Whole dollars it costs on its own: its construction, or demolition less
   * refund, and the compensation for the buildings it takes. Null until
   * checked and when flagged.
   */
  cost: number | null;
  /** The buildings it takes. */
  buildings: number;
  /** An upgrade to a type of the width class its road already has (M5.6-08): it takes no lots. */
  keepsEdge: boolean;
  /** Why it cannot be built now, or null. */
  reason: string | null;
  /** Whether the answer it was read from is current. */
  current: boolean;
}

const KIND_OF: Readonly<Record<number, PlanItemReadout["kind"]>> = {
  [ITEM_ROAD]: "road",
  [ITEM_UPGRADE]: "upgrade",
  [ITEM_REMOVE_ROAD]: "removeRoad",
  [ITEM_REMOVE_BUILDING]: "removeBuilding",
};

/** Whether changing road type `a` to `b`, by number, keeps every lot beside the road (`keepsLots`). */
function sameClass(a: number, b: number): boolean {
  const x = shownRoadType(a);
  const y = shownRoadType(b);
  return x !== undefined && y !== undefined && keepsLots(x, y);
}

/** The readout's first line for item `item`. */
function itemTitle(plans: PlanView, item: number, kind: PlanItemReadout["kind"]): string {
  if (kind === "removeBuilding") return "Planned removal of a building";
  if (kind === "removeRoad") return `Planned removal of ${typeName(plans.itemSeen[item] ?? 0).toLowerCase()}`;
  const name = typeName(plans.itemType[item] ?? 0).toLowerCase();
  if (kind === "upgrade") return `Planned upgrade to ${name}`;
  const level = LEVEL_WORDS[plans.itemLevelA[item] ?? 0] ?? LEVEL_WORDS[plans.itemLevelB[item] ?? 0];
  return `Planned ${name}${level ? `, ${level}` : ""}`;
}

/**
 * What the readout over planned item `item` says: its plan, who drew it,
 * and its state in `shown`, the mirror's `planPreview` for the whole plan:
 * its own cost with the compensation for the buildings it takes, or why it
 * is flagged. Null for an item that is gone. Every figure is the sim's.
 */
export function planItemReadout(plans: PlanView, item: number, shown: ShownPreview): PlanItemReadout | null {
  if (!isItem(plans, item)) return null;
  const kind = KIND_OF[plans.itemKind[item] ?? 0];
  if (!kind) return null;
  const plan = plans.itemPlan[item] ?? -1;
  const out: PlanItemReadout = {
    item,
    plan,
    kind,
    title: itemTitle(plans, item, kind),
    planName: planName(plans, plan),
    player: planPlayer(plans, plan),
    state: "checking",
    length: 0,
    cost: null,
    buildings: 0,
    keepsEdge: kind === "upgrade" && sameClass(plans.itemSeen[item] ?? 0, plans.itemType[item] ?? 0),
    reason: null,
    current: shown?.current ?? false,
  };
  const p = shown?.preview;
  if (!p) return out;
  if (!p.ok) return { ...out, state: "flagged", reason: p.reason };
  // An item drawn after the answer came is not in it yet.
  const check = p.items.find((i) => i.id === item);
  if (!check) return { ...out, current: false };
  if (check.reason !== null) return { ...out, state: "flagged", reason: check.reason };
  const taken = new Set(check.buildings);
  let compensation = 0;
  for (const b of p.eminentDomain.buildings) if (taken.has(b.id)) compensation += b.compensation;
  return { ...out, state: "ok", length: check.length, cost: check.cost + compensation, buildings: check.buildings.length };
}

/** Whether two readouts say the same. */
export function sameReadout(a: PlanItemReadout, b: PlanItemReadout): boolean {
  return (Object.keys(a) as (keyof PlanItemReadout)[]).every((k) => a[k] === b[k]);
}
