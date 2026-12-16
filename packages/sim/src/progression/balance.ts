// The population milestones from `balance/progression.json`, checked when
// the module loads (M4-12, PRD "Progression"), and the registry of unlocks
// they open.

import balance from "../../balance/progression.json" with { type: "json" };
import { isRecord, isShare, unknownKeys } from "../balance-fields";
import { ECONOMY, PRICE_YEAR, priceNow, priceProblems, type EconomyPrice } from "../economy/balance";
import { ROAD_TYPES, type RoadKind } from "../roads/balance";

/**
 * Every unlock the sim knows: a thing a player cannot use until a milestone
 * opens it. M4 registers the two higher densities and City Hall (M4-12), and the
 * larger credit limit (M4-11);
 * each later module adds its own ids here and names the milestone that
 * opens each in progression.json. M5 adds the highway (M5-06). The order is not the shape of a save:
 * state keeps the milestones reached, and what is open is derived from them.
 */
export const UNLOCKS = ["density2", "density3", "cityHall", "largerLoans", "highways"] as const;
export type Unlock = (typeof UNLOCKS)[number];

/** The unlock that lets the zone tool paint each density above 1, by level. */
export const DENSITY_UNLOCKS: Readonly<Record<number, Unlock>> = Object.freeze({ 2: "density2", 3: "density3" });

/**
 * The unlock each road type waits for, by road type id (M5-06). A type not
 * named here is open from the start. The highway ramp opens with the
 * highway (M5-26), and so does the one-way highway (M5.6-04). The road tools refuse a locked type
 * (`roadTypeLock`), and the tool shows it locked.
 */
export const ROAD_TYPE_UNLOCKS: Readonly<Record<string, Unlock>> = Object.freeze({ highway: "highways", highwayRamp: "highways", highwayOneWay: "highways" });

/**
 * The unlock each kind of road waits for (M5.6-06): a custom type of the
 * highway or highway ramp kind is locked as the built-in ones are. Every
 * built-in type's entry in `ROAD_TYPE_UNLOCKS` agrees with its kind's.
 */
export const ROAD_KIND_UNLOCKS: Readonly<Partial<Record<RoadKind, Unlock>>> = Object.freeze({ highway: "highways", highwayRamp: "highways" });

/** One milestone as progression.json writes it. */
export interface MilestoneFile {
  population: number;
  name: string;
  grant: EconomyPrice;
  unlocks: string[];
  /** The landmarks (economy.json) that grow a stage at this milestone (M4-13). Left out for none. */
  grows?: string[];
}

/** One milestone, its grant in whole dollars of today. */
export interface Milestone {
  /** The population that reaches it: a whole number of residents, above the milestone before's. */
  population: number;
  /** Its name, for the toast and the reason a locked tool gives. */
  name: string;
  /** Whole dollars paid once, on the grants line, when it is reached. */
  grant: number;
  /** What it opens. */
  unlocks: readonly Unlock[];
  /** The ids of the landmarks that grow a stage at it (M4-13). */
  grows: readonly string[];
}

const MILESTONE_KEYS = ["population", "name", "grant", "unlocks", "grows"];
const COST_SHARING_KEYS = ["id", "name", "roadTypes", "share", "unlock", "source", "sourceUrl", "placeholder"];

/**
 * Every problem with a progression balance file, or none: milestones in
 * rising order of population, each with a name, a grant priced as
 * economy.json prices things, and unlocks the registry knows, every unlock
 * opened by exactly one milestone.
 */
export function checkProgressionBalance(data: unknown): string[] {
  if (!isRecord(data)) return ["the progression balance is not an object"];
  const errors: string[] = [...unknownKeys(data, ["milestones", "costSharing"], "the file"), ...costSharingProblems(data["costSharing"])];
  const list = data["milestones"];
  if (!Array.isArray(list) || list.length === 0) return [...errors, "milestones must be a non-empty list"];
  const opened = new Map<string, number>();
  const names = new Set<string>();
  let last = 0;
  list.forEach((entry: unknown, i) => {
    const at = `milestones[${i}]`;
    if (!isRecord(entry)) return void errors.push(`${at} is not an object`);
    const { population, name, unlocks } = entry;
    if (!Number.isSafeInteger(population) || (population as number) <= last) errors.push(`${at}.population must be a whole number of residents above ${last}`);
    else last = population as number;
    if (typeof name !== "string" || name.trim() === "") errors.push(`${at}.name is missing`);
    else if (names.has(name)) errors.push(`${at}.name "${name}" is used twice`);
    else names.add(name);
    errors.push(...priceProblems(entry["grant"], `${at}.grant`, PRICE_YEAR));
    if (!Array.isArray(unlocks)) errors.push(`${at}.unlocks must be a list`);
    else {
      for (const id of unlocks) {
        if (!(UNLOCKS as readonly unknown[]).includes(id)) errors.push(`${at}.unlocks names ${JSON.stringify(id)}, which is not one of ${UNLOCKS.join(", ")}`);
        else if (opened.has(id as string)) errors.push(`${at}.unlocks names ${id}, which milestones[${opened.get(id as string)}] opens already`);
        else opened.set(id as string, i);
      }
    }
    const grows = entry["grows"];
    if (grows !== undefined) {
      if (!Array.isArray(grows)) errors.push(`${at}.grows must be a list`);
      else {
        for (const id of grows) {
          const landmark = ECONOMY.landmarks.find((l) => l.id === id);
          if (!landmark) errors.push(`${at}.grows names ${JSON.stringify(id)}, which is not a landmark in economy.json`);
          else if (!opened.has(landmark.unlock) || opened.get(landmark.unlock) === i) errors.push(`${at}.grows names ${id}, which no milestone before it unlocks`);
        }
        if (new Set(grows).size !== grows.length) errors.push(`${at}.grows names a landmark twice`);
      }
    }
    errors.push(...unknownKeys(entry, MILESTONE_KEYS, at));
  });
  for (const id of UNLOCKS) if (!opened.has(id)) errors.push(`no milestone opens ${id}`);
  for (const landmark of ECONOMY.landmarks) {
    if (!(UNLOCKS as readonly string[]).includes(landmark.unlock)) errors.push(`landmark ${landmark.id} in economy.json is opened by ${JSON.stringify(landmark.unlock)}, which is not one of ${UNLOCKS.join(", ")}`);
  }
  return errors;
}

/** Checks a progression balance and resolves every grant to whole dollars of today. Throws listing every problem. */
export function resolveProgression(data: unknown): readonly Milestone[] {
  const errors = checkProgressionBalance(data);
  if (errors.length > 0) throw new TypeError(`balance/progression.json: ${errors.join("; ")}`);
  return (data as { milestones: MilestoneFile[] }).milestones.map((m) =>
    Object.freeze({
      population: m.population,
      name: m.name,
      grant: priceNow(m.grant),
      unlocks: Object.freeze([...m.unlocks] as Unlock[]),
      grows: Object.freeze([...(m.grows ?? [])]),
    }),
  );
}

/** The milestones, in rising order of population, frozen. */
export const MILESTONES: readonly Milestone[] = Object.freeze(resolveProgression(balance));

/** Where in `MILESTONES` each unlock is opened. */
const OPENED_BY: Readonly<Record<Unlock, number>> = Object.freeze(
  Object.fromEntries(UNLOCKS.map((id) => [id, MILESTONES.findIndex((m) => m.unlocks.includes(id))])) as Record<Unlock, number>,
);

/** The place in `MILESTONES` of the milestone that opens `unlock`. */
export function unlockMilestone(unlock: Unlock): number {
  return OPENED_BY[unlock];
}

// ---- Cost-sharing programs (M5-02, PRD "Plan mode", "The cost panel") ----

/**
 * One cost-sharing program as progression.json writes one: a share of the
 * construction of the road types it names, paid by a higher government
 * once the milestone that opens `unlock` is reached. The plan's cost panel
 * shows it on the grants line (plans/preview.ts), and a road command takes
 * it off what it charges (`grantFor`). The list is left out of the file
 * while there is none: the milestone grants stand for the help of higher
 * governments with highways, so M5 registers none (#470), and rail and the
 * rest come with M7 and later.
 */
export interface CostSharingFile {
  id: string;
  name: string;
  /** Road type ids from roads.json whose construction it shares. */
  roadTypes: string[];
  /** The share of their construction it pays, from 0 to 1. */
  share: number;
  /** The unlock that opens it, one of `UNLOCKS`. */
  unlock: string;
  source: string;
  sourceUrl?: string;
  placeholder?: boolean;
}

/** One cost-sharing program, its road types as indexes into ROAD_TYPES. */
export interface CostSharing {
  id: string;
  name: string;
  roadTypes: readonly number[];
  share: number;
  unlock: Unlock;
}


/** Every problem with a `costSharing` list, or none. Left out is no program. */
export function costSharingProblems(list: unknown): string[] {
  if (list === undefined) return [];
  if (!Array.isArray(list)) return ["costSharing must be a list"];
  const errors: string[] = [];
  const ids = new Set<string>();
  list.forEach((entry: unknown, i) => {
    const at = `costSharing[${i}]`;
    if (!isRecord(entry)) return void errors.push(`${at} is not an object`);
    const { id, name, roadTypes, share, unlock, source } = entry;
    if (typeof id !== "string" || id === "") errors.push(`${at}.id is missing`);
    else if (ids.has(id)) errors.push(`${at}.id "${id}" is used twice`);
    else ids.add(id);
    if (typeof name !== "string" || name.trim() === "") errors.push(`${at}.name is missing`);
    if (!Array.isArray(roadTypes) || roadTypes.length === 0) errors.push(`${at}.roadTypes must be a non-empty list`);
    else {
      for (const type of roadTypes) {
        if (!ROAD_TYPES.some((t) => t.id === type)) errors.push(`${at}.roadTypes names ${JSON.stringify(type)}, which is not a road type in roads.json`);
      }
    }
    if (!isShare(share)) errors.push(`${at}.share must be a share from 0 to 1`);
    if (!(UNLOCKS as readonly unknown[]).includes(unlock)) errors.push(`${at}.unlock names ${JSON.stringify(unlock)}, which is not one of ${UNLOCKS.join(", ")}`);
    if (typeof source !== "string" || source.trim() === "") errors.push(`${at}.source is missing`);
    errors.push(...unknownKeys(entry, COST_SHARING_KEYS, at));
  });
  return errors;
}

/** The programs in `data`, which `checkProgressionBalance` has passed. */
export function resolveCostSharing(data: unknown): readonly CostSharing[] {
  const list = isRecord(data) ? data["costSharing"] : undefined;
  if (!Array.isArray(list)) return Object.freeze([]);
  return Object.freeze(
    (list as CostSharingFile[]).map((p) =>
      Object.freeze({
        id: p.id,
        name: p.name,
        roadTypes: Object.freeze(p.roadTypes.map((t) => ROAD_TYPES.findIndex((r) => r.id === t))),
        share: p.share,
        unlock: p.unlock as Unlock,
      }),
    ),
  );
}

/** Every cost-sharing program the balance registers, frozen. */
export const COST_SHARING: readonly CostSharing[] = resolveCostSharing(balance);
