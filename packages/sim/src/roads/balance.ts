// Road types from `balance/roads.json`, checked when the module loads and
// with every price brought to 2026 dollars.

import balance from "../../balance/roads.json" with { type: "json" };
import { checkSlotRow, parseSlot, type Slot, type WidthClass, type WidthClassBalance } from "./slots";

/** A price as written in the balance file: whole dollars in its source year. */
export interface BalancePrice {
  amount: number;
  sourceYear: number;
  source: string;
  sourceUrl?: string;
  /** True when no usable source was found and the number is a stand-in. */
  placeholder?: boolean;
  note?: string;
}

/** A share as written in the balance file: a fraction, with where it came from. */
export interface BalanceShare {
  share: number;
  sourceYear: number;
  source: string;
  sourceUrl?: string;
  /** True when no usable source was found and the number is a stand-in. */
  placeholder?: boolean;
  note?: string;
}

/** Where a figure that is not a price comes from. */
export interface BalanceSource {
  sourceYear: number;
  source: string;
  sourceUrl?: string;
  /** True when no usable source was found and the number is a stand-in. */
  placeholder?: boolean;
  note?: string;
}

/** One road type as written in the balance file. */
export interface RoadTypeBalance {
  id: string;
  name: string;
  /** Lanes across the whole road, both directions. */
  lanes: number;
  oneWay: boolean;
  speedKmh: number;
  /** Vehicles per hour per lane. */
  capacityPerLane: number;
  /** Where `capacityPerLane` comes from (M5-10). */
  capacitySource: BalanceSource;
  /** The id of its width class in `widthClasses` (M5.6-01), which sets its width. */
  class: string;
  /** Its row of slots, left to right looking forward, as `parseSlot` reads them. */
  slots: string[];
  zonable: boolean;
  /** Whether a player can build it. Highway is in the data before it is buildable. */
  buildable: boolean;
  /** Steepest grade allowed, rise over run. */
  maxSlope: number;
  /** Tightest curve allowed, metres. */
  minCurveRadius: number;
  buildCostPerMetre: BalancePrice;
  /** What keeping this road costs a year, as a share of its build cost (M4-04). */
  upkeepShare: BalanceShare;
  /** Taking a metre of this road out. A bridge costs `bridge.costMultiplier` times this. */
  demolitionCostPerMetre: BalancePrice;
  /** What happens where this type crosses water. */
  bridge: BridgeBalance;
}

/** A road type's bridges. */
export interface BridgeBalance {
  /** Longest bridge, metres, ramps included. */
  maxLength: number;
  /** A metre of bridge costs this many times a metre of the road on the ground. */
  costMultiplier: number;
  sourceYear: number;
  source: string;
  sourceUrl?: string;
  placeholder?: boolean;
  note?: string;
}

/** How the sim checks a road before it builds one. */
export interface RoadBuildBalance {
  /** Positions are rounded to multiples of this, in metres. */
  gridStep: number;
  /** An end this close to an existing node, in metres, joins that node. */
  mergeDistance: number;
  /** Shortest segment, in metres. */
  minLength: number;
  /** Narrowest angle between two segments that meet at a node, in degrees. */
  minAngleDegrees: number;
  /** Most metres between two ground samples along a road. */
  groundSampleStep: number;
  /** Metres from the water surface up to a bridge deck. */
  bridgeClearance: number;
  /**
   * The share of the old road's build cost taken off the price of upgrading
   * it to another type, from 0 to 1. Reuse of the roadbed, not a refund.
   */
  upgradeCredit: number;
  /** How many of their own road changes each player can undo. The oldest past this are forgotten. */
  undoSteps: number;
  /**
   * How much one BuildRoadGrid may build, in street sections: each piece of
   * street between two neighbouring junctions of the grid counts one, and
   * each place a section meets an existing road counts `gridMeetingSections`
   * more. Keeps the step that applies a grid inside the tick budget (issue 88).
   */
  gridMaxSections: number;
  /**
   * What one meeting with an existing road counts, in street sections: the
   * split or join it makes costs about this many sections on open ground.
   */
  gridMeetingSections: number;
  /**
   * Most segments one BulldozeRoad or UpgradeRoad may name. Keeps the step
   * that applies it inside the tick budget.
   */
  editMaxSegments: number;
  /**
   * Most of those segments that may be cut to edit only part of each
   * (issue 86). A cut adds nodes and pieces, so it costs more than a whole
   * segment.
   */
  editMaxSections: number;
  /**
   * The last block along a side of a grid takes what is left. Smaller than
   * this share of the asked-for block, it joins its neighbour instead.
   */
  gridMinBlockShare: number;
}

/**
 * Heights of the levels, in metres above the ground under a segment, and
 * the clearance two roads need to cross without a junction. A bridge's
 * height comes from the water instead (`bridgeClearance`).
 */
export interface RoadLevelBalance {
  /** Below the ground, so negative. */
  tunnel: number;
  /** Always 0: the ground itself. */
  ground: number;
  elevated1: number;
  /** Above `elevated1`. */
  elevated2: number;
  /** Least height between two road surfaces that cross without a junction. */
  clearance: number;
  sourceYear: number;
  source: string;
  sourceUrl?: string;
  placeholder?: boolean;
}

/** A metre of road off the ground, as a multiple of the same road on the ground (M5-06). */
export interface LevelCostBalance {
  multiplier: number;
  sourceYear: number;
  source: string;
  sourceUrl?: string;
  placeholder?: boolean;
  note?: string;
}

/** What raised and buried roads cost, as multiples of the ground (M5-06). */
export interface RoadLevelCostBalance {
  /** Both elevated levels. */
  elevated: LevelCostBalance;
  tunnel: LevelCostBalance;
}

/** Plan mode's limits (M5-01). */
export interface RoadPlanBalance {
  /** Most items one plan may hold. */
  maxItems: number;
  /** Most plans a city may hold. */
  maxPlans: number;
  /** Most items all the city's plans may hold between them. */
  maxCityItems: number;
  /** Longest name a plan may have, in characters. */
  maxNameLength: number;
}

export interface RoadBalance {
  escalation: { toYear: number; annualFactor: number; source: string; sourceUrl?: string; sourceYear: number };
  build: RoadBuildBalance;
  plans: RoadPlanBalance;
  levels: RoadLevelBalance;
  levelCosts: RoadLevelCostBalance;
  widthClasses: WidthClassBalance;
  types: RoadTypeBalance[];
}

/** A road type with its prices in whole 2026 dollars. */
export interface RoadType extends Omit<RoadTypeBalance, "buildCostPerMetre" | "upkeepShare" | "demolitionCostPerMetre" | "slots"> {
  /** Index in the balance file. This is what segments store. */
  index: number;
  /** Its row of slots, left to right looking forward. */
  slots: readonly Slot[];
  /** Metres, kerb to kerb: its class's slots times the slot width (M5.6-01). */
  width: number;
  buildCostPerMetre: number;
  /** The share of a segment's build cost, the bridge multiplier included on a bridge, that it costs a year to keep. */
  upkeepShare: number;
  demolitionCostPerMetre: number;
}

const NUMBER_FIELDS = ["lanes", "speedKmh", "capacityPerLane", "maxSlope", "minCurveRadius"] as const;
const BOOLEAN_FIELDS = ["oneWay", "zonable", "buildable"] as const;
const BUILD_FIELDS = [
  "gridStep",
  "mergeDistance",
  "minLength",
  "minAngleDegrees",
  "groundSampleStep",
  "bridgeClearance",
] as const;
const PRICE_FIELDS = ["buildCostPerMetre", "demolitionCostPerMetre"] as const;
/** Segments store the type in a Uint8Array. */
const MAX_TYPES = 256;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isPowerOfTwo(value: number): boolean {
  if (!Number.isInteger(value) || value < 1) return false;
  let v = value;
  while (v > 1) {
    if (v % 2 !== 0) return false;
    v /= 2;
  }
  return true;
}

function isYear(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1900 && (value as number) <= 2100;
}

function checkPrice(price: unknown, where: string, toYear: number, errors: string[]): void {
  if (!isRecord(price)) {
    errors.push(`${where} is missing`);
    return;
  }
  if (!Number.isSafeInteger(price["amount"]) || (price["amount"] as number) < 0) {
    errors.push(`${where}.amount must be a whole number of dollars`);
  }
  if (!isYear(price["sourceYear"])) errors.push(`${where}.sourceYear is missing`);
  else if ((price["sourceYear"] as number) > toYear) errors.push(`${where}.sourceYear is after ${toYear}`);
  if (typeof price["source"] !== "string" || price["source"].trim() === "") errors.push(`${where}.source is missing`);
  if (price["placeholder"] !== undefined && typeof price["placeholder"] !== "boolean") {
    errors.push(`${where}.placeholder must be true or false`);
  }
}

function checkShare(share: unknown, where: string, toYear: number, errors: string[]): void {
  if (!isRecord(share)) {
    errors.push(`${where} is missing`);
    return;
  }
  const value = share["share"];
  if (typeof value !== "number" || !(value >= 0 && value <= 1)) errors.push(`${where}.share must be a number from 0 to 1`);
  if (!isYear(share["sourceYear"])) errors.push(`${where}.sourceYear is missing`);
  else if ((share["sourceYear"] as number) > toYear) errors.push(`${where}.sourceYear is after ${toYear}`);
  if (typeof share["source"] !== "string" || share["source"].trim() === "") errors.push(`${where}.source is missing`);
  if (share["placeholder"] !== undefined && typeof share["placeholder"] !== "boolean") {
    errors.push(`${where}.placeholder must be true or false`);
  }
}

function checkSource(source: unknown, where: string, toYear: number, errors: string[]): void {
  if (!isRecord(source)) {
    errors.push(`${where} is missing`);
    return;
  }
  if (!isYear(source["sourceYear"])) errors.push(`${where}.sourceYear is missing`);
  else if ((source["sourceYear"] as number) > toYear) errors.push(`${where}.sourceYear is after ${toYear}`);
  if (typeof source["source"] !== "string" || source["source"].trim() === "") errors.push(`${where}.source is missing`);
  if (source["placeholder"] !== undefined && typeof source["placeholder"] !== "boolean") {
    errors.push(`${where}.placeholder must be true or false`);
  }
}

function checkBridge(bridge: unknown, where: string, toYear: number, errors: string[]): void {
  if (!isRecord(bridge)) {
    errors.push(`${where} is missing`);
    return;
  }
  if (!isPositive(bridge["maxLength"])) errors.push(`${where}.maxLength must be a positive number`);
  if (!isPositive(bridge["costMultiplier"])) errors.push(`${where}.costMultiplier must be a positive number`);
  if (!isYear(bridge["sourceYear"])) errors.push(`${where}.sourceYear is missing`);
  else if ((bridge["sourceYear"] as number) > toYear) errors.push(`${where}.sourceYear is after ${toYear}`);
  if (typeof bridge["source"] !== "string" || bridge["source"].trim() === "") errors.push(`${where}.source is missing`);
}

/** Adds every problem with the level heights to `errors`. */
function checkLevels(levels: unknown, errors: string[]): void {
  if (!isRecord(levels)) {
    errors.push("levels is missing");
    return;
  }
  const { tunnel, ground, elevated1, elevated2, clearance } = levels;
  if (ground !== 0) errors.push("levels.ground must be 0");
  if (typeof tunnel !== "number" || !(tunnel < 0) || !Number.isFinite(tunnel)) errors.push("levels.tunnel must be a negative number");
  if (!isPositive(elevated1)) errors.push("levels.elevated1 must be a positive number");
  if (!isPositive(elevated2) || !(isPositive(elevated1) && (elevated2 as number) > (elevated1 as number))) {
    errors.push("levels.elevated2 must be a number above levels.elevated1");
  }
  if (!isPositive(clearance)) errors.push("levels.clearance must be a positive number");
  if (!isYear(levels["sourceYear"])) errors.push("levels.sourceYear is missing");
  if (typeof levels["source"] !== "string" || levels["source"] === "") errors.push("levels.source is missing");
}

/** Adds every problem with the raised and buried roads' prices to `errors`. */
function checkLevelCosts(costs: unknown, toYear: number, errors: string[]): void {
  if (!isRecord(costs)) {
    errors.push("levelCosts is missing");
    return;
  }
  for (const key of ["elevated", "tunnel"] as const) {
    const cost = costs[key];
    const where = `levelCosts.${key}`;
    if (!isRecord(cost)) {
      errors.push(`${where} is missing`);
      continue;
    }
    if (!isPositive(cost["multiplier"])) errors.push(`${where}.multiplier must be a positive number`);
    if (!isYear(cost["sourceYear"])) errors.push(`${where}.sourceYear is missing`);
    else if ((cost["sourceYear"] as number) > toYear) errors.push(`${where}.sourceYear is after ${toYear}`);
    if (typeof cost["source"] !== "string" || cost["source"].trim() === "") errors.push(`${where}.source is missing`);
    if (cost["placeholder"] !== undefined && typeof cost["placeholder"] !== "boolean") errors.push(`${where}.placeholder must be true or false`);
  }
}

/** Adds every problem with plan mode's limits to `errors`. */
function checkPlanLimits(plans: unknown, errors: string[]): void {
  if (!isRecord(plans)) {
    errors.push("plans is missing");
    return;
  }
  for (const field of ["maxItems", "maxPlans", "maxCityItems", "maxNameLength"] as const) {
    const value = plans[field];
    if (!Number.isSafeInteger(value) || (value as number) < 1) errors.push(`plans.${field} must be a whole number of at least 1`);
  }
}

/** Adds every problem with the width classes to `errors`. Returns the classes' slot counts by id. */
function checkWidthClasses(widthClasses: unknown, errors: string[]): Map<string, number> {
  const slots = new Map<string, number>();
  if (!isRecord(widthClasses)) {
    errors.push("widthClasses is missing");
    return slots;
  }
  if (!isPositive(widthClasses["slotWidth"])) errors.push("widthClasses.slotWidth must be a positive number");
  const classes = widthClasses["classes"];
  if (!Array.isArray(classes) || classes.length === 0) {
    errors.push("widthClasses.classes must be a non-empty list");
    return slots;
  }
  classes.forEach((entry: unknown, i) => {
    const where = `widthClasses.classes[${i}]`;
    if (!isRecord(entry)) {
      errors.push(`${where} is not an object`);
      return;
    }
    const id = entry["id"];
    const count = entry["slots"];
    if (typeof id !== "string" || id === "") errors.push(`${where}.id is missing`);
    else if (slots.has(id)) errors.push(`${where}.id "${id}" appears twice`);
    if (!Number.isSafeInteger(count) || (count as number) < 1) errors.push(`${where}.slots must be a whole number of at least 1`);
    else if (typeof id === "string" && id !== "" && !slots.has(id)) slots.set(id, count as number);
  });
  return slots;
}

/** Adds every problem with a type's class and row of slots to `errors`. */
function checkTypeSlots(type: Record<string, unknown>, where: string, classes: ReadonlyMap<string, number>, errors: string[]): void {
  const id = type["class"];
  const classSlots = typeof id === "string" ? classes.get(id) : undefined;
  if (classSlots === undefined) errors.push(`${where}.class must name one of widthClasses.classes`);
  const spellings = type["slots"];
  if (!Array.isArray(spellings)) {
    errors.push(`${where}.slots must be a list`);
    return;
  }
  const row: Slot[] = [];
  spellings.forEach((spelling: unknown, i) => {
    const slot = typeof spelling === "string" ? parseSlot(spelling) : undefined;
    if (slot === undefined) errors.push(`${where}.slots[${i}] names no slot: ${JSON.stringify(spelling)}`);
    else row.push(slot);
  });
  if (classSlots === undefined || row.length !== spellings.length) return;
  for (const problem of checkSlotRow(row, classSlots)) errors.push(`${where}.slots: ${problem}`);
}

/**
 * Every problem with a road balance file, or none. A type missing a field,
 * or a price with no source or source year, is a problem.
 */
export function checkRoadBalance(data: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(data)) return ["the road balance is not an object"];
  const escalation = data["escalation"];
  let toYear = 2026;
  if (!isRecord(escalation)) {
    errors.push("escalation is missing");
  } else {
    if (!isYear(escalation["toYear"])) errors.push("escalation.toYear is missing");
    else toYear = escalation["toYear"] as number;
    if (!isPositive(escalation["annualFactor"])) errors.push("escalation.annualFactor must be a positive number");
    if (!isYear(escalation["sourceYear"])) errors.push("escalation.sourceYear is missing");
    if (typeof escalation["source"] !== "string" || escalation["source"] === "") errors.push("escalation.source is missing");
  }
  const build = data["build"];
  if (!isRecord(build)) {
    errors.push("build is missing");
  } else {
    for (const field of BUILD_FIELDS) {
      if (!isPositive(build[field])) errors.push(`build.${field} must be a positive number`);
    }
    if (isPositive(build["minAngleDegrees"]) && (build["minAngleDegrees"] as number) >= 180) {
      errors.push("build.minAngleDegrees must be under 180");
    }
    const credit = build["upgradeCredit"];
    if (typeof credit !== "number" || !(credit >= 0 && credit <= 1)) errors.push("build.upgradeCredit must be a number from 0 to 1");
    const undoSteps = build["undoSteps"];
    if (!Number.isSafeInteger(undoSteps) || (undoSteps as number) < 1) errors.push("build.undoSteps must be a whole number of at least 1");
    const gridMax = build["gridMaxSections"];
    if (!Number.isSafeInteger(gridMax) || (gridMax as number) < 4) errors.push("build.gridMaxSections must be a whole number of at least 4");
    const meeting = build["gridMeetingSections"];
    if (!Number.isSafeInteger(meeting) || (meeting as number) < 0) errors.push("build.gridMeetingSections must be a whole number of at least 0");
    const editMax = build["editMaxSegments"];
    if (!Number.isSafeInteger(editMax) || (editMax as number) < 1) errors.push("build.editMaxSegments must be a whole number of at least 1");
    const sections = build["editMaxSections"];
    if (!Number.isSafeInteger(sections) || (sections as number) < 1) errors.push("build.editMaxSections must be a whole number of at least 1");
    const share = build["gridMinBlockShare"];
    if (typeof share !== "number" || !(share > 0 && share <= 1)) errors.push("build.gridMinBlockShare must be a number over 0 and at most 1");
    // Positions are whole multiples of the step, so it must divide a metre
    // into a power of two for them to be exact in a float64.
    const step = build["gridStep"];
    if (isPositive(step) && !isPowerOfTwo(1 / step)) errors.push("build.gridStep must be 1 over a power of two");
  }
  checkLevels(data["levels"], errors);
  checkLevelCosts(data["levelCosts"], toYear, errors);
  checkPlanLimits(data["plans"], errors);
  const classes = checkWidthClasses(data["widthClasses"], errors);
  const types = data["types"];
  if (!Array.isArray(types) || types.length === 0) return [...errors, "types must be a non-empty list"];
  if (types.length > MAX_TYPES) errors.push(`there are more than ${MAX_TYPES} road types`);
  const ids = new Set<string>();
  types.forEach((type: unknown, i) => {
    const where = `types[${i}]`;
    if (!isRecord(type)) {
      errors.push(`${where} is not an object`);
      return;
    }
    const id = type["id"];
    if (typeof id !== "string" || id === "") errors.push(`${where}.id is missing`);
    else if (ids.has(id)) errors.push(`${where}.id "${id}" appears twice`);
    else ids.add(id);
    if (typeof type["name"] !== "string" || type["name"] === "") errors.push(`${where}.name is missing`);
    for (const field of NUMBER_FIELDS) {
      if (!isPositive(type[field])) errors.push(`${where}.${field} must be a positive number`);
    }
    if (!Number.isInteger(type["lanes"])) errors.push(`${where}.lanes must be a whole number`);
    for (const field of BOOLEAN_FIELDS) {
      if (typeof type[field] !== "boolean") errors.push(`${where}.${field} must be true or false`);
    }
    for (const field of PRICE_FIELDS) checkPrice(type[field], `${where}.${field}`, toYear, errors);
    checkShare(type["upkeepShare"], `${where}.upkeepShare`, toYear, errors);
    checkSource(type["capacitySource"], `${where}.capacitySource`, toYear, errors);
    checkBridge(type["bridge"], `${where}.bridge`, toYear, errors);
    checkTypeSlots(type, where, classes, errors);
  });
  return errors;
}

/**
 * `price` in whole dollars of the escalation's target year. The factor is
 * applied once per year by multiplication, so every engine gets the same
 * number (CLAUDE.md rule 6), and rounded to whole dollars (rule 9).
 */
export function escalate(price: BalancePrice, escalation: RoadBalance["escalation"]): number {
  let amount = price.amount;
  for (let year = price.sourceYear; year < escalation.toYear; year++) amount *= escalation.annualFactor;
  return Math.round(amount);
}

/** Checks a road balance and resolves its prices. Throws listing every problem. */
export function resolveRoadTypes(data: unknown): RoadType[] {
  const errors = checkRoadBalance(data);
  if (errors.length > 0) throw new TypeError(`balance/roads.json: ${errors.join("; ")}`);
  const { escalation, types, widthClasses } = data as RoadBalance;
  return types.map((type, index) => ({
    ...type,
    index,
    slots: type.slots.map((spelling) => parseSlot(spelling) as Slot),
    width: (widthClasses.classes.find((c) => c.id === type.class) as WidthClass).slots * widthClasses.slotWidth,
    buildCostPerMetre: escalate(type.buildCostPerMetre, escalation),
    upkeepShare: type.upkeepShare.share,
    demolitionCostPerMetre: escalate(type.demolitionCostPerMetre, escalation),
  }));
}

/** The road balance file as written. */
export const ROAD_BALANCE: RoadBalance = balance;

/** The width classes and the slot width (M5.6-01). Checked with the types below. */
export const ROAD_WIDTH_CLASSES: WidthClassBalance = ROAD_BALANCE.widthClasses;

/** How many whole slots a class holds. Throws if there is no such class. */
export function classSlots(classId: string): number {
  const found = ROAD_WIDTH_CLASSES.classes.find((c) => c.id === classId);
  if (found === undefined) throw new RangeError(`no width class "${classId}"`);
  return found.slots;
}

/** Metres across a road of a class: its slots times the slot width. */
export function classWidth(classId: string): number {
  return classSlots(classId) * ROAD_WIDTH_CLASSES.slotWidth;
}

/** Road types in id order, prices in 2026 dollars. */
export const ROAD_TYPES: readonly RoadType[] = resolveRoadTypes(balance);

/** The index of the road type with this id. Throws if there is none. */
export function roadTypeIndex(id: string): number {
  const index = ROAD_TYPES.findIndex((type) => type.id === id);
  if (index < 0) throw new RangeError(`no road type "${id}"`);
  return index;
}

/** How the sim checks a road before it builds one. Checked with the types above. */
export const ROAD_BUILD: RoadBuildBalance = ROAD_BALANCE.build;

/** Plan mode's limits (M5-01). Checked with the types above. */
export const ROAD_PLANS: RoadPlanBalance = ROAD_BALANCE.plans;

/** Level heights and the crossing clearance. Checked with the types above. */
export const ROAD_LEVELS: RoadLevelBalance = ROAD_BALANCE.levels;

/** What raised and buried roads cost, as multiples of the ground. Checked with the types above. */
export const ROAD_LEVEL_COSTS: RoadLevelCostBalance = ROAD_BALANCE.levelCosts;
