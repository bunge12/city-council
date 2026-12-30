// Road types from `balance/roads.json`, checked when the module loads and
// with every price brought to 2026 dollars.

import balance from "../../balance/roads.json" with { type: "json" };
import { HALF_KINDS, SLOT_KINDS, checkSlotRow, isLane, parseSlot, rowSideLanes, type LaneKind, type RowSideLanes, type Slot, type SlotKind, type WidthClassBalance } from "./slots";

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

/** One road type as written in the balance file: a name, a width class and a row of slots (M5.6-02). */
export interface RoadTypeBalance {
  id: string;
  name: string;
  /** The id of its width class in `widthClasses` (M5.6-01), which sets its width. */
  class: string;
  /** Its row of slots, left to right looking forward, as `parseSlot` reads them. */
  slots: string[];
}

/** A road's kind, from the kind of its lanes (M5.6-02). */
export type RoadKind = "road" | "highway" | "highwayRamp" | "roundabout";

/** The kind each lane kind makes. */
export const KIND_OF_LANE: Readonly<Record<LaneKind, RoadKind>> = { lane: "road", highwayLane: "highway", rampLane: "highwayRamp", ringLane: "roundabout" };

/** What a kind and class set, as written in `kinds`. */
export interface KindNumbers {
  speedKmh: number;
  /** Vehicles per hour per lane. */
  capacityPerLane: number;
  /** Where `capacityPerLane` comes from (M5-10). */
  capacitySource: BalanceSource;
  /** Steepest grade allowed, rise over run. */
  maxSlope: number;
  /** Tightest curve allowed, metres. */
  minCurveRadius: number;
}

/** Each kind's numbers by the classes it exists in. */
export type KindsBalance = { [K in RoadKind]: Record<string, KindNumbers> };

/** A slot kind's price a metre: a whole slot's, and a half's for the kinds that come in halves. */
export interface SlotPriceBalance {
  whole: BalancePrice;
  half?: BalancePrice;
}

/** Bridges, for every type (M5.6-02). */
export interface BridgesBalance {
  /** Longest bridge, metres, ramps included. */
  maxLength: number;
  maxLengthSource: string;
  /** A square metre of deck. */
  deckPerSquareMetre: BalancePrice;
  /** Metres a deck is wider than its road, for its barriers. */
  extraDeckWidth: number;
}

/** A road type's bridges, as the sim reads them. */
export interface RoadBridge {
  /** Longest bridge, metres, ramps included. */
  maxLength: number;
  /** A metre of bridge costs this many times a metre of the road on the ground. */
  costMultiplier: number;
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
  /**
   * Narrowest gap between the edges of two roads built as a pair, metres
   * (`BuildRoadPair`, M5.6-09). Wider where a road crossing the pair would
   * leave a piece shorter than `minLength` between its two junctions.
   */
  pairMinGap: number;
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
  /**
   * A road built on Auto (#967) runs on an even grade between its ends. A
   * stretch of it becomes a tunnel where the grade line runs at least this
   * far under the ground somewhere along it, metres, positive.
   */
  autoTunnelDepth: number;
  /** ... and a bridge where it runs at least this far above the ground, metres. */
  autoBridgeHeight: number;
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
  /** The bridge an Auto road builds over the ground, a valley's (#967). */
  landBridge: LevelCostBalance;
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

/** Road types a city's players make (M5.6-06). */
export interface CustomTypesBalance {
  /** The type number of the first custom type, above every built-in one. Never moves once a city has saved one. */
  base: number;
  /** Most custom types a city may hold. */
  max: number;
  /** Longest name a custom type may have, in characters. */
  maxNameLength: number;
}

export interface RoadBalance {
  escalation: { toYear: number; annualFactor: number; source: string; sourceUrl?: string; sourceYear: number };
  build: RoadBuildBalance;
  plans: RoadPlanBalance;
  customTypes: CustomTypesBalance;
  levels: RoadLevelBalance;
  levelCosts: RoadLevelCostBalance;
  widthClasses: WidthClassBalance;
  kinds: KindsBalance;
  slotPrices: Record<SlotKind, SlotPriceBalance>;
  /** What keeping a road costs a year, as a share of its build cost (M4-04). */
  upkeepShare: BalanceShare;
  demolition: { perSquareMetre: BalancePrice };
  bridges: BridgesBalance;
  types: RoadTypeBalance[];
}

/**
 * What the sim reads from a road type, worked out from its class and its
 * row of slots (M5.6-02), prices in whole 2026 dollars.
 */
export interface RoadNumbers extends KindNumbers, RowSideLanes {
  /** The id of its width class. */
  class: string;
  /** Its row of slots, left to right looking forward. */
  slots: readonly Slot[];
  /** Metres, kerb to kerb: its class's slots times the slot width (M5.6-01). */
  width: number;
  /** Road, highway or highway ramp, from its lanes. */
  kind: RoadKind;
  /** Lanes across the whole road, both directions. Bus lanes and bike lanes are not counted here or below. */
  lanes: number;
  /** True when every lane runs forward. */
  oneWay: boolean;
  /** Lanes running forward, from A to B. */
  lanesForward: number;
  /** Lanes running backward, from B to A. */
  lanesBackward: number;
  /** Whether its left side, looking forward, can be zoned: a road whose leftmost slot is a sidewalk. */
  zoneLeft: boolean;
  /** Whether its right side can be zoned. */
  zoneRight: boolean;
  /** Whether either side can be zoned. */
  zonable: boolean;
  /** Whether a player can build it. Every type can; the highway kinds stay locked by `highways` in progression.json. */
  buildable: boolean;
  /** A junction with a road of this type on the ground has signals. */
  signals: boolean;
  /** A junction of only such roads, on the ground, has yield signs. */
  priority: boolean;
  /** A junction of only such roads, on any level, is a merge. */
  merge: boolean;
  /** A roundabout's ring (M5.6-11): a ground junction with one of its segments is a roundabout junction. */
  roundabout: boolean;
  /** Its nodes on the ground join a traffic zone, so trips can start on it. */
  joinsZones: boolean;
  /** The sum of its slots' prices, a metre. */
  buildCostPerMetre: number;
  /** The share of a segment's build cost, the bridge multiplier included on a bridge, that it costs a year to keep. */
  upkeepShare: number;
  /** Taking a metre of it out: the demolition price over its width. */
  demolitionCostPerMetre: number;
  bridge: RoadBridge;
}

/** A road type: its name and its numbers. */
export interface RoadType extends RoadNumbers {
  id: string;
  name: string;
  /** Index in the balance file. This is what segments store. */
  index: number;
}

const BUILD_FIELDS = [
  "gridStep",
  "mergeDistance",
  "minLength",
  "minAngleDegrees",
  "groundSampleStep",
  "bridgeClearance",
  "pairMinGap",
] as const;
/** Segments store the type in a Uint8Array. */
const MAX_TYPES = 256;
/** The kinds, in the order `kinds` lists them. */
const ROAD_KINDS: readonly RoadKind[] = ["road", "highway", "highwayRamp", "roundabout"];
/** How a kind is named in a reason. */
const KIND_NAMES: Readonly<Record<RoadKind, string>> = { road: "road", highway: "highway", highwayRamp: "highway ramp", roundabout: "roundabout" };
const KIND_FIELDS = ["speedKmh", "capacityPerLane", "maxSlope", "minCurveRadius"] as const;
/** The only keys a type has. */
const TYPE_KEYS = ["id", "name", "class", "slots"];
/** The class whose roads of fewer than three lanes yield rather than signal. */
const SMALL_CLASS = "small";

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
  if (!isPositive(levels["autoTunnelDepth"])) errors.push("levels.autoTunnelDepth must be a positive number");
  if (!isPositive(levels["autoBridgeHeight"])) errors.push("levels.autoBridgeHeight must be a positive number");
  if (!isYear(levels["sourceYear"])) errors.push("levels.sourceYear is missing");
  if (typeof levels["source"] !== "string" || levels["source"] === "") errors.push("levels.source is missing");
}

/** Adds every problem with the raised and buried roads' prices to `errors`. */
function checkLevelCosts(costs: unknown, toYear: number, errors: string[]): void {
  if (!isRecord(costs)) {
    errors.push("levelCosts is missing");
    return;
  }
  for (const key of ["elevated", "tunnel", "landBridge"] as const) {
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
/** Checks `customTypes`: a base above every built-in type, and base plus max within a segment's one byte of type. */
function checkCustomTypes(custom: unknown, builtIn: number, errors: string[]): void {
  if (!isRecord(custom)) {
    errors.push("customTypes is missing");
    return;
  }
  for (const field of ["base", "max", "maxNameLength"] as const) {
    const value = custom[field];
    if (!Number.isSafeInteger(value) || (value as number) < 1) errors.push(`customTypes.${field} must be a whole number of at least 1`);
  }
  const { base, max } = custom as Partial<CustomTypesBalance>;
  if (Number.isSafeInteger(base) && (base as number) < builtIn) errors.push(`customTypes.base must be at least the ${builtIn} built-in types`);
  if (Number.isSafeInteger(base) && Number.isSafeInteger(max) && (base as number) + (max as number) > MAX_TYPES) errors.push(`customTypes.base plus customTypes.max must be at most ${MAX_TYPES}`);
  const extra = Object.keys(custom).find((k) => !["_about", "base", "max", "maxNameLength"].includes(k));
  if (extra !== undefined) errors.push(`customTypes has an unknown field "${extra}"`);
}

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

/** Adds every problem with the kinds' numbers to `errors`. */
function checkKinds(kinds: unknown, classes: ReadonlyMap<string, number>, toYear: number, errors: string[]): void {
  if (!isRecord(kinds)) {
    errors.push("kinds is missing");
    return;
  }
  for (const kind of ROAD_KINDS) {
    const byClass = kinds[kind];
    if (!isRecord(byClass) || Object.keys(byClass).filter((k) => !k.startsWith("_")).length === 0) {
      errors.push(`kinds.${kind} must give its numbers for at least one class`);
      continue;
    }
    for (const [classId, numbers] of Object.entries(byClass)) {
      if (classId.startsWith("_")) continue;
      const where = `kinds.${kind}.${classId}`;
      if (!classes.has(classId)) errors.push(`${where} names no width class`);
      if (!isRecord(numbers)) {
        errors.push(`${where} is not an object`);
        continue;
      }
      for (const field of KIND_FIELDS) if (!isPositive(numbers[field])) errors.push(`${where}.${field} must be a positive number`);
      checkSource(numbers["capacitySource"], `${where}.capacitySource`, toYear, errors);
    }
  }
}

/** Adds every problem with the slot prices to `errors`. */
function checkSlotPrices(prices: unknown, toYear: number, errors: string[]): void {
  if (!isRecord(prices)) {
    errors.push("slotPrices is missing");
    return;
  }
  for (const key of Object.keys(prices)) {
    if (!key.startsWith("_") && !(SLOT_KINDS as readonly string[]).includes(key)) errors.push(`slotPrices.${key} names no kind of slot`);
  }
  for (const kind of SLOT_KINDS) {
    const entry = prices[kind];
    if (!isRecord(entry)) {
      errors.push(`slotPrices.${kind} is missing`);
      continue;
    }
    checkPrice(entry["whole"], `slotPrices.${kind}.whole`, toYear, errors);
    if (HALF_KINDS.has(kind)) checkPrice(entry["half"], `slotPrices.${kind}.half`, toYear, errors);
    else if (entry["half"] !== undefined) errors.push(`slotPrices.${kind}.half: a ${kind} has no half`);
  }
}

/** Adds every problem with demolition and bridges to `errors`. */
function checkWidthPrices(data: Record<string, unknown>, toYear: number, errors: string[]): void {
  const demolition = data["demolition"];
  if (!isRecord(demolition)) errors.push("demolition is missing");
  else checkPrice(demolition["perSquareMetre"], "demolition.perSquareMetre", toYear, errors);
  const bridges = data["bridges"];
  if (!isRecord(bridges)) {
    errors.push("bridges is missing");
    return;
  }
  if (!isPositive(bridges["maxLength"])) errors.push("bridges.maxLength must be a positive number");
  if (typeof bridges["maxLengthSource"] !== "string" || bridges["maxLengthSource"] === "") errors.push("bridges.maxLengthSource is missing");
  checkPrice(bridges["deckPerSquareMetre"], "bridges.deckPerSquareMetre", toYear, errors);
  const extra = bridges["extraDeckWidth"];
  if (typeof extra !== "number" || !Number.isFinite(extra) || extra < 0) errors.push("bridges.extraDeckWidth must be a number of at least 0");
}

/**
 * Every problem with a type of class `classId` and row `row`, or none: the
 * row's own (`checkSlotRow`), a class with no such class, a kind that does not
 * come in the class (a highway ramp outside the small class), and lanes that
 * all run backward. Run on the built-in types when the balance loads, and by
 * the road builder on a row the player made.
 */
export function roadRowProblems(classId: string, row: readonly Slot[], balance: Pick<RoadBalance, "widthClasses" | "kinds"> = ROAD_BALANCE): string[] {
  const found = balance.widthClasses.classes.find((c) => c.id === classId);
  if (found === undefined) return [`there is no width class "${classId}"`];
  const errors = checkSlotRow(row, found.slots);
  if (errors.length > 0) return errors;
  const lanes = row.filter(isLane);
  const kind = KIND_OF_LANE[(lanes[0] as Slot & { kind: LaneKind }).kind];
  if (!isRecord(balance.kinds[kind]) || balance.kinds[kind][classId] === undefined) {
    const classesOf = Object.keys(balance.kinds[kind] ?? {}).filter((k) => !k.startsWith("_"));
    errors.push(`a ${KIND_NAMES[kind]} comes in the ${classesOf.join(" and ")} class${classesOf.length === 1 ? "" : "es"} only`);
  }
  if (lanes.every((l) => l.direction === "backward")) errors.push("a one-way's lanes run forward, the way the road is drawn");
  return errors;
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
  checkCustomTypes(data["customTypes"], Array.isArray(data["types"]) ? data["types"].length : 0, errors);
  const classes = checkWidthClasses(data["widthClasses"], errors);
  checkKinds(data["kinds"], classes, toYear, errors);
  checkSlotPrices(data["slotPrices"], toYear, errors);
  checkShare(data["upkeepShare"], "upkeepShare", toYear, errors);
  checkWidthPrices(data, toYear, errors);
  const types = data["types"];
  if (!Array.isArray(types) || types.length === 0) return [...errors, "types must be a non-empty list"];
  if (types.length > MAX_TYPES) errors.push(`there are more than ${MAX_TYPES} road types`);
  const ids = new Set<string>();
  // A type's row is read against the rest only when the rest is sound.
  const sound = errors.length === 0;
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
    for (const key of Object.keys(type)) if (!TYPE_KEYS.includes(key)) errors.push(`${where}.${key}: a type is a name, a class and a row of slots, and its numbers come from them`);
    const classId = type["class"];
    if (typeof classId !== "string" || !classes.has(classId)) errors.push(`${where}.class must name one of widthClasses.classes`);
    const spellings = type["slots"];
    if (!Array.isArray(spellings)) {
      errors.push(`${where}.slots must be a list`);
      return;
    }
    const row: Slot[] = [];
    spellings.forEach((spelling: unknown, j) => {
      const slot = typeof spelling === "string" ? parseSlot(spelling) : undefined;
      if (slot === undefined) errors.push(`${where}.slots[${j}] names no slot: ${JSON.stringify(spelling)}`);
      else row.push(slot);
    });
    if (!sound || typeof classId !== "string" || !classes.has(classId) || row.length !== spellings.length) return;
    for (const problem of roadRowProblems(classId, row, data as unknown as RoadBalance)) errors.push(`${where}.slots: ${problem}`);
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

/** Sums the escalated prices of a row's slots. */
function rowPrice(row: readonly Slot[], balance: RoadBalance): number {
  let total = 0;
  for (const slot of row) {
    const entry = balance.slotPrices[slot.kind];
    total += escalate(slot.half ? (entry.half as BalancePrice) : entry.whole, balance.escalation);
  }
  return total;
}

/**
 * Everything the sim reads from a road type of class `classId` and row `row`
 * (M5.6-02; PRD, "What the sim reads from a road type"). Lanes and direction
 * come from the lane slots, the kind from the kind of lane, speed, capacity,
 * grade and radius from the kind and class, each direction's bus lane and
 * bike lane from those slots (M6-01), the price a metre from the
 * slots, and demolition and bridges from the class's width. A side can be
 * zoned when the road is of kind road and that side's outermost slot is a
 * sidewalk. The junction rule: a highway is a merge type only; a highway
 * ramp is a merge type and a priority type; a small road with fewer than
 * three lanes is a priority type, and every other road a signals type.
 * Trips start on roads, never on a highway or a ramp. Throws listing the
 * row's problems (`roadRowProblems`).
 */
export function deriveRoadType(classId: string, row: readonly Slot[], balance: RoadBalance = ROAD_BALANCE): RoadNumbers {
  const problems = roadRowProblems(classId, row, balance);
  if (problems.length > 0) throw new RangeError(`a ${classId} road of ${row.length} slots: ${problems.join("; ")}`);
  const cls = balance.widthClasses.classes.find((c) => c.id === classId) as { slots: number };
  const width = cls.slots * balance.widthClasses.slotWidth;
  const lanes = row.filter(isLane);
  const kind = KIND_OF_LANE[(lanes[0] as Slot & { kind: LaneKind }).kind];
  const numbers = balance.kinds[kind][classId] as KindNumbers;
  const road = kind === "road";
  const zoneLeft = road && row[0]?.kind === "sidewalk";
  const zoneRight = road && row[row.length - 1]?.kind === "sidewalk";
  const small = classId === SMALL_CLASS;
  const buildCostPerMetre = rowPrice(row, balance);
  const deck = escalate(balance.bridges.deckPerSquareMetre, balance.escalation) * (width + balance.bridges.extraDeckWidth);
  return {
    speedKmh: numbers.speedKmh,
    capacityPerLane: numbers.capacityPerLane,
    capacitySource: numbers.capacitySource,
    maxSlope: numbers.maxSlope,
    minCurveRadius: numbers.minCurveRadius,
    class: classId,
    slots: row,
    width,
    kind,
    lanes: lanes.length,
    oneWay: lanes.every((l) => l.direction === "forward"),
    lanesForward: lanes.filter((l) => l.direction === "forward").length,
    lanesBackward: lanes.filter((l) => l.direction === "backward").length,
    ...rowSideLanes(row),
    zoneLeft,
    zoneRight,
    zonable: zoneLeft || zoneRight,
    buildable: true,
    signals: road && !(small && lanes.length < 3),
    priority: kind === "highwayRamp" || (road && small && lanes.length < 3),
    merge: kind === "highway" || kind === "highwayRamp",
    roundabout: kind === "roundabout",
    joinsZones: road,
    buildCostPerMetre,
    upkeepShare: balance.upkeepShare.share,
    demolitionCostPerMetre: escalate({ ...balance.demolition.perSquareMetre, amount: balance.demolition.perSquareMetre.amount * width }, balance.escalation),
    bridge: { maxLength: balance.bridges.maxLength, costMultiplier: deck / buildCostPerMetre },
  };
}

/** Checks a road balance and works out its types. Throws listing every problem. */
export function resolveRoadTypes(data: unknown): RoadType[] {
  const errors = checkRoadBalance(data);
  if (errors.length > 0) throw new TypeError(`balance/roads.json: ${errors.join("; ")}`);
  const balance = data as RoadBalance;
  return balance.types.map((type, index) => ({
    id: type.id,
    name: type.name,
    index,
    ...deriveRoadType(
      type.class,
      type.slots.map((spelling) => parseSlot(spelling) as Slot),
      balance,
    ),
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

/** Custom road types' limits (M5.6-06). Checked with the types above. */
export const ROAD_CUSTOM_TYPES: CustomTypesBalance = ROAD_BALANCE.customTypes;

/** Plan mode's limits (M5-01). Checked with the types above. */
export const ROAD_PLANS: RoadPlanBalance = ROAD_BALANCE.plans;

/** Level heights and the crossing clearance. Checked with the types above. */
export const ROAD_LEVELS: RoadLevelBalance = ROAD_BALANCE.levels;

/** What raised and buried roads cost, as multiples of the ground. Checked with the types above. */
export const ROAD_LEVEL_COSTS: RoadLevelCostBalance = ROAD_BALANCE.levelCosts;
