// Traffic numbers from `balance/traffic.json`, checked when the module
// loads (M5-10, PRD "M5 Traffic"). Trips (#476), assignment (#477) and the
// traffic zones (zones.ts) read them, and the junction types and delays
// (roads/junctions.ts, #488).

import balance from "../../balance/traffic.json" with { type: "json" };
import time from "../../balance/time.json" with { type: "json" };
import { isRecord, numberProblem, shareProblems, unknownKeys, type NumberRule } from "../balance-fields";
import { ROAD_TYPES } from "../roads/balance";
import { TERRAIN_BALANCE, mapSize } from "../terrain/terrain";

/** The periods of a game day, in order. A period's place here is its id. */
export const PERIODS = ["morningPeak", "midday", "eveningPeak", "night"] as const;
export type Period = (typeof PERIODS)[number];

/**
 * The kinds of trip a period has a share of. A commute to or from a job in
 * a factory or a materials plant, an industrial building, goes by the
 * industry shares, its shifts (M5.7-09); every other commute by
 * `commuteOut` and `commuteHome`.
 */
export const TRIP_KINDS = ["commuteOut", "commuteHome", "industryCommuteOut", "industryCommuteHome", "shopping", "freight"] as const;
export type TripKind = (typeof TRIP_KINDS)[number];

/** A pop's wealth levels, as `pops.wealth` stores them: 0 low, 1 medium, 2 high (pops/pops.ts). */
export const WEALTH_LEVELS = ["low", "medium", "high"] as const;
export type WealthLevel = (typeof WEALTH_LEVELS)[number];

/**
 * What kind of junction a node is (#488): traffic lights, yield signs, a
 * highway merge, a roundabout, a main road the others yield to (M6-25), or none. A node's type is worked out by `junctionTypeOf`
 * (roads/junctions.ts) from the lists under `junctions` in traffic.json.
 */
export const JUNCTION_TYPES = ["none", "signals", "priority", "merge", "roundabout", "mainRoad"] as const;
export type JunctionType = (typeof JUNCTION_TYPES)[number];

/** The junction types that cost a delay. A junction of none costs nothing. */
export const DELAYED_JUNCTIONS = ["signals", "priority", "merge", "roundabout", "mainRoad"] as const;
export type DelayedJunction = (typeof DELAYED_JUNCTIONS)[number];

/** The kinds of turn that take a factor (M5.7-13): the way back, at a dead end, takes none. */
export const TURN_FACTOR_KINDS = ["straight", "right", "left"] as const;
export type TurnFactorKind = (typeof TURN_FACTOR_KINDS)[number];

/** The chain's rates a job (M5.7-06): raw materials a plant job makes and a factory job takes, goods a factory job makes and a shop job takes. */
export const CHAIN_RATES = ["plantMakes", "factoryTakes", "factoryMakes", "shopTakes"] as const;
export type ChainRate = (typeof CHAIN_RATES)[number];

/** The activities a trip's time is spent in, each with its weight in perceived time (M6-07, PRD "M6 Public transport: buses"). */
export const PERCEIVED_ACTIVITIES = ["riding", "walking", "waiting", "drivingCongested", "parking"] as const;
export type PerceivedActivity = (typeof PERCEIVED_ACTIVITIES)[number];

/** Where a figure comes from. */
export interface Sourced {
  source: string;
  sourceYear: number;
  sourceUrl?: string;
  /** True when no usable source was found, or none could be read, and the number is a stand-in. */
  placeholder?: boolean;
  note?: string;
}

/** One number and where it comes from. */
export interface SourcedValue extends Sourced {
  value: number;
}

/** Numbers by key and where they come from. */
export interface SourcedValues<K extends string> extends Sourced {
  values: Record<K, number>;
}

/** The traffic balance file. */
export interface TrafficBalance {
  periods: Sourced & {
    /** Each period's length in hours, adding to 24. */
    hours: Record<Period, number>;
    /** For each kind of trip, the share of a day's trips that start in each period, adding to 1. */
    share: Record<TripKind, Record<Period, number>>;
  };
  trips: {
    commutesPerWorker: SourcedValue;
    shoppingPerHousehold: SourcedValues<WealthLevel>;
    /** People in a household, for a pop larger than one: it shops as its people over this many households (#476). */
    peoplePerHousehold: SourcedValue;
    /** An office's freight trips a day a person working there, all to shops. Factories and plants ship what the daily balance moves (`chain`, M5.7-07). */
    freightPerJob: SourcedValues<"office">;
    peoplePerCar: SourcedValues<"commute" | "shopping">;
    /** The cars' worth of road a truck, a freight trip, takes (M5.7-08): a whole number, so a road's load stays in whole thousandths of a car. */
    carsPerTruck: SourcedValue;
  };
  /** The BPR curve, t = t0 x (1 + alpha x (v/c)^beta), with beta 4. */
  congestion: Sourced & { alpha: number; beta: number };
  assignment: {
    /** Whether the daily assignment job runs (#477, on since #478). */
    enabled: boolean;
    /** The share of each pass blended in while a period's age is under `blendHold` (M5.7-10). */
    blendShare: SourcedValue;
    /** Passes of a period blended at `blendShare` after the blend starts again, before the share shrinks (M5.7-10): a whole number. */
    blendHold: SourcedValue;
    /** The least share of a pass blended in, however old a period's figures are (M5.7-10). */
    blendFloor: SourcedValue;
    /** Seconds the search prices each edge to: 1 over a whole power of two. */
    routeStepSeconds: SourcedValue;
    startTick: SourcedValue;
    /** Ticks from a job's start to the last part of its landing, on which its whole output holds. */
    landAfterTicks: SourcedValue;
    /** The ticks a job's output lands over, one part a tick, the last `landAfterTicks` after its start (#592). */
    landTicks: SourcedValue;
    /** Zones along each side of a group, square, whose long trips share one search (#478). */
    groupZones: SourcedValue;
    /** A destination this many zones or fewer from its origin along both axes is near, and routed from the origin zone alone (#478). */
    nearZones: SourcedValue;
    /**
     * Which periods each game day's job routes (#569): game day `d` routes
     * the periods of `days[d % days.length]`, each list in the order of
     * PERIODS. A period no day lists keeps its figures for good.
     */
    schedule: Sourced & { days: Period[][] };
  };
  /** The daily balance's rates (M5.7-06): truck loads a day for each person working. */
  chain: {
    perJob: SourcedValues<ChainRate>;
  };
  sparse: {
    longestDriveSeconds: SourcedValues<"shopping" | "freight">;
    destinationsPerOrigin: SourcedValue;
  };
  zones: {
    sizeMetres: SourcedValue;
  };
  /** Junction types and their delay (#488). */
  junctions: {
    /** Seconds a car loses entering a junction of each type, at no load. */
    delaySeconds: Record<DelayedJunction, SourcedValue>;
    /**
     * The factor on those seconds by the load entering the junction
     * (M5.7-11), a curve for each type (M5.7-20): `factors[i]` at volume over capacity `loads[i]`, the loads
     * ascending from 0, where the factor is 1, joined by straight lines and
     * flat past the last (`loadFactor` in junction-load.ts).
     */
    loadFactor: Record<DelayedJunction, Sourced & { loads: number[]; factors: number[] }>;
    /**
     * The factor on a junction's delay, at its load, for each kind of turn
     * through it (M5.7-13, turns.ts): a turn costs the delay times its
     * factor less one, on top of the delay every way into the junction
     * already pays. At least 1, so no turn costs less than nothing.
     */
    turnFactor: Record<DelayedJunction, SourcedValues<TurnFactorKind>>;
    /** What a junction with a main road (M6-25) has besides: how its load is worked out, and what a left off the main road costs. */
    mainRoad: {
      /** Cars an hour crossing a yielding road's way that make a load of 1. */
      carsPerHour: SourcedValue;
      /** How many of those one car an hour in a lane of the yielding roads counts as. */
      sideWeight: SourcedValue;
      /** The share of the yielding roads' delay a left off the main road costs. */
      leftOff: SourcedValue;
    };
  };
  /** How a trip is split between the ways it can be made (M6-07, modes.ts). */
  modes: {
    perceivedWeight: SourcedValues<PerceivedActivity>;
    /** In-game dollars an hour of perceived time, by wealth band. */
    valueOfTime: SourcedValues<WealthLevel>;
    drivingCostPerKm: SourcedValue;
    /**
     * Parking at a destination by the people living and working in its
     * traffic zone: at `people[i]`, `searchSeconds[i]` to find a space and
     * `price[i]` dollars, joined by straight lines and flat past the last.
     */
    parking: Sourced & { people: number[]; searchSeconds: number[]; price: number[] };
    /** Metres a second. */
    walkingSpeed: SourcedValue;
    detourFactor: SourcedValue;
    longestWalkMetres: SourcedValue;
    /** Over the last this many metres before the longest walk, walking's weight falls in a straight line to nothing. */
    walkFadeMetres: SourcedValue;
    sameZoneWalkMetres: SourcedValue;
    sharpness: SourcedValue;
    /**
     * A bus (M6-08, transit/line-paths.ts): seconds it stands at each stop
     * it serves, the riders it carries at most, how near a road that changed
     * must be for a line's path to be looked for again, and the longest ride
     * at free flow a line's path is looked for between two stops. And for
     * the bus in the split (M6-09, transit/bus-trips.ts): how far a zone's
     * centre may be from a stop to walk to it, how far apart two stops may
     * be to walk between them to change lines, the most changes a trip
     * makes. The fare is the player's, in state (M6-12, economy/fares.ts).
     * And a full line (M6-10, transit/crowding.ts): the factor on a line's
     * wait by its crowding, points joined by straight lines, 0 up to the
     * first and flat past the last. And how far a zone's centre may be from
     * a bus station (M6-23).
     */
    bus: {
      dwellSeconds: SourcedValue;
      capacity: SourcedValue;
      rerouteMetres: SourcedValue;
      longestHopSeconds: SourcedValue;
      accessMetres: SourcedValue;
      stationAccessMetres: SourcedValue;
      transferMetres: SourcedValue;
      mostChanges: SourcedValue;
      crowding: Sourced & { loads: number[]; factors: number[] };
    };
    /**
     * The bike (M6-11, cycling.ts): metres a second, its perceived weight,
     * the seconds at the ends of a ride, the comfort penalty by the bike
     * lane ridden in, at each point of the road's speed, the hill penalty
     * by the grade climbed, and how far the search rides, its weight fading
     * over the last stretch.
     */
    cycling: {
      speed: SourcedValue;
      perceivedWeight: SourcedValue;
      endsSeconds: SourcedValue;
      comfort: Sourced & { speedsKmh: number[]; none: number[]; painted: number[]; protected: number[] };
      hill: Sourced & { grades: number[]; penalties: number[] };
      longestRideMetres: SourcedValue;
      rideFadeMetres: SourcedValue;
    };
  };
  /**
   * Queues that spill back (M5.7-12, spill-back.ts): the seconds a direction
   * over capacity hands back for each whole capacity it is over, how far
   * back it reaches, falling to nothing there, the most segments the walk
   * goes, and the most one direction can gain.
   */
  spillBack: {
    secondsPerLoad: SourcedValue;
    reachMetres: SourcedValue;
    mostSegments: SourcedValue;
    mostSeconds: SourcedValue;
  };
}

/** The keys a figure's source may carry beside its numbers. */
const SOURCE_KEYS = ["source", "sourceYear", "sourceUrl", "placeholder", "note"] as const;

/** The year the balance's prices and figures are brought to (roads.json's escalation). No source may be later. */
const LATEST_YEAR = 2026;

function isYear(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 1900 && (value as number) <= LATEST_YEAR;
}

/** Problems with where the figure `value` says it comes from. */
function sourceProblems(value: Record<string, unknown>, where: string): string[] {
  const errors: string[] = [];
  if (typeof value["source"] !== "string" || value["source"].trim() === "") errors.push(`${where}.source is missing`);
  if (!("sourceYear" in value)) errors.push(`${where}.sourceYear is missing`);
  else if (!isYear(value["sourceYear"])) errors.push(`${where}.sourceYear must be a year from 1900 to ${LATEST_YEAR}`);
  if (value["placeholder"] !== undefined && typeof value["placeholder"] !== "boolean") errors.push(`${where}.placeholder must be true or false`);
  for (const key of ["sourceUrl", "note"]) {
    if (value[key] !== undefined && typeof value[key] !== "string") errors.push(`${where}.${key} must be text`);
  }
  return errors;
}

/** Problems with a figure of one number, `{ value, source, sourceYear }`. */
function valueProblems(value: unknown, rule: NumberRule, where: string): string[] {
  if (!isRecord(value)) return [`${where} is missing`];
  const errors = sourceProblems(value, where);
  const problem = numberProblem(value, "value", rule, where);
  if (problem) errors.push(problem);
  errors.push(...unknownKeys(value, ["value", ...SOURCE_KEYS], where));
  return errors;
}

/** Problems with a figure of numbers by key, `{ values: { ... }, source, sourceYear }`. */
function valuesProblems(value: unknown, keys: readonly string[], rule: NumberRule, where: string): string[] {
  if (!isRecord(value)) return [`${where} is missing`];
  const errors = sourceProblems(value, where);
  const values = value["values"];
  if (!isRecord(values)) errors.push(`${where}.values is missing`);
  else {
    for (const key of keys) {
      const problem = numberProblem(values, key, rule, `${where}.values`);
      if (problem) errors.push(problem);
    }
    errors.push(...unknownKeys(values, keys, `${where}.values`));
  }
  errors.push(...unknownKeys(value, ["values", ...SOURCE_KEYS], where));
  return errors;
}

/** Problems with the section `key` of `data`, which must be an object, checked by `check`. */
function section(data: Record<string, unknown>, key: string, check: (value: Record<string, unknown>) => string[]): string[] {
  const value = data[key];
  return isRecord(value) ? check(value) : [`${key} is missing`];
}

const RATE: NumberRule = { min: 0 };

function periodProblems(p: Record<string, unknown>): string[] {
  const errors = sourceProblems(p, "periods");
  const hours = p["hours"];
  if (!isRecord(hours)) errors.push("periods.hours is missing");
  else {
    let sum = 0;
    const hourErrors: string[] = [];
    for (const period of PERIODS) {
      const problem = numberProblem(hours, period, { min: 0, max: 24, aboveMin: true }, "periods.hours");
      if (problem) hourErrors.push(problem);
      else sum += hours[period] as number;
    }
    hourErrors.push(...unknownKeys(hours, PERIODS, "periods.hours"));
    if (hourErrors.length === 0 && sum !== 24) hourErrors.push(`periods.hours must add to 24, not ${sum}`);
    errors.push(...hourErrors);
  }
  const share = p["share"];
  if (!isRecord(share)) errors.push("periods.share is missing");
  else {
    for (const kind of TRIP_KINDS) {
      if (!(kind in share)) errors.push(`periods.share.${kind} is missing`);
      else errors.push(...shareProblems(share[kind], PERIODS, `periods.share.${kind}`));
    }
    errors.push(...unknownKeys(share, TRIP_KINDS, "periods.share"));
  }
  errors.push(...unknownKeys(p, ["hours", "share", ...SOURCE_KEYS], "periods"));
  return errors;
}

function tripProblems(t: Record<string, unknown>): string[] {
  return [
    ...valueProblems(t["commutesPerWorker"], RATE, "trips.commutesPerWorker"),
    ...valuesProblems(t["shoppingPerHousehold"], WEALTH_LEVELS, RATE, "trips.shoppingPerHousehold"),
    ...valuesProblems(t["freightPerJob"], ["office"], RATE, "trips.freightPerJob"),
    // A car carries at least its driver.
    ...valuesProblems(t["peoplePerCar"], ["commute", "shopping"], { min: 1 }, "trips.peoplePerCar"),
    // A household holds at least one person.
    ...valueProblems(t["peoplePerHousehold"], { min: 1 }, "trips.peoplePerHousehold"),
    // A truck takes at least a car's room, and a whole number of cars' worth keeps the loads exact.
    ...valueProblems(t["carsPerTruck"], { min: 1, whole: true }, "trips.carsPerTruck"),
    ...unknownKeys(t, ["commutesPerWorker", "shoppingPerHousehold", "peoplePerHousehold", "freightPerJob", "peoplePerCar", "carsPerTruck"], "trips"),
  ];
}

function congestionProblems(c: Record<string, unknown>): string[] {
  const errors = sourceProblems(c, "congestion");
  const alpha = numberProblem(c, "alpha", RATE, "congestion");
  if (alpha) errors.push(alpha);
  // The code squares twice, so the power is fixed (CLAUDE.md rule 6).
  if (c["beta"] !== 4) errors.push("congestion.beta must be 4: the code applies (v/c)^4 as two multiplications");
  errors.push(...unknownKeys(c, ["alpha", "beta", ...SOURCE_KEYS], "congestion"));
  return errors;
}

/** Whether `v` is 1, 1/2, 1/4 ... down to 1/1024. */
function isPowerOfTwoStep(v: unknown): boolean {
  for (let step = 1; step >= 1 / 1024; step /= 2) if (v === step) return true;
  return false;
}

function assignmentProblems(a: Record<string, unknown>, ticksPerDay: number): string[] {
  return [
    ...valueProblems(a["blendShare"], { min: 0, max: 1, aboveMin: true }, "assignment.blendShare"),
    // At least 1, so the first pass after a road change blends at the starting share.
    ...valueProblems(a["blendHold"], { min: 1, max: 1000, whole: true }, "assignment.blendHold"),
    // Above 0, so a pass always moves the figures, and at most the starting share, which the share only shrinks from.
    ...valueProblems(a["blendFloor"], { min: 0, max: (a["blendShare"] as { value?: number } | undefined)?.value ?? 1, aboveMin: true }, "assignment.blendFloor"),
    // Not the day's first tick: a stamp of 0 means a segment no command has touched, which must read older than the first job's start.
    ...valueProblems(a["startTick"], { min: 1, max: ticksPerDay - 1, whole: true }, "assignment.startTick"),
    // At least a tick after its start; a job landing a day or more later would overlap the next.
    ...valueProblems(a["landAfterTicks"], { min: 1, max: ticksPerDay - 1, whole: true }, "assignment.landAfterTicks"),
    // The first part lands at least a tick after the start.
    ...valueProblems(a["landTicks"], { min: 1, max: Math.max(1, (a["landAfterTicks"] as { value?: number } | undefined)?.value ?? 1), whole: true }, "assignment.landTicks"),
    ...valueProblems(a["routeStepSeconds"], { min: 0, max: 1, aboveMin: true }, "assignment.routeStepSeconds"),
    ...(isPowerOfTwoStep((a["routeStepSeconds"] as { value?: unknown } | undefined)?.value) ? [] : ["assignment.routeStepSeconds.value must be 1 over a whole power of two, so sums of edges are exact"]),
    ...(typeof a["enabled"] === "boolean" ? [] : ["assignment.enabled must be true or false"]),
    ...valueProblems(a["groupZones"], { min: 1, max: 48, whole: true }, "assignment.groupZones"),
    ...valueProblems(a["nearZones"], { min: 0, max: 48, whole: true }, "assignment.nearZones"),
    ...scheduleProblems(a["schedule"]),
    ...unknownKeys(a, ["enabled", "blendShare", "blendHold", "blendFloor", "routeStepSeconds", "startTick", "landAfterTicks", "landTicks", "groupZones", "nearZones", "schedule"], "assignment"),
  ];
}

/** Problems with the assignment's schedule (#569): a cycle of game days, each a list of periods in the order of PERIODS, none repeated. */
function scheduleProblems(value: unknown): string[] {
  const where = "assignment.schedule";
  if (!isRecord(value)) return [`${where} is missing`];
  const errors = sourceProblems(value, where);
  const days = value["days"];
  if (!Array.isArray(days) || days.length === 0 || days.length > 28) errors.push(`${where}.days must be a list of 1 to 28 game days`);
  else {
    days.forEach((day: unknown, d) => {
      if (!Array.isArray(day) || day.length === 0) {
        errors.push(`${where}.days[${d}] must list at least one period`);
        return;
      }
      let last = -1;
      for (const name of day) {
        const p = PERIODS.indexOf(name as Period);
        if (p < 0) errors.push(`${where}.days[${d}] names "${String(name)}", which is not a period`);
        else if (p <= last) errors.push(`${where}.days[${d}] must list its periods once each, in the order of the periods`);
        else last = p;
      }
    });
  }
  errors.push(...unknownKeys(value, ["days", ...SOURCE_KEYS], where));
  return errors;
}

function chainProblems(c: Record<string, unknown>): string[] {
  return [...valuesProblems(c["perJob"], CHAIN_RATES, RATE, "chain.perJob"), ...unknownKeys(c, ["perJob"], "chain")];
}

function sparseProblems(s: Record<string, unknown>): string[] {
  return [
    ...valuesProblems(s["longestDriveSeconds"], ["shopping", "freight"], { min: 0, aboveMin: true }, "sparse.longestDriveSeconds"),
    ...valueProblems(s["destinationsPerOrigin"], { min: 1, whole: true }, "sparse.destinationsPerOrigin"),
    ...unknownKeys(s, ["longestDriveSeconds", "destinationsPerOrigin"], "sparse"),
  ];
}

function zoneProblems(z: Record<string, unknown>, width: number): string[] {
  const errors = valueProblems(z["sizeMetres"], { min: 1, whole: true }, "zones.sizeMetres");
  const size = (z["sizeMetres"] as { value?: unknown } | undefined)?.value;
  if (errors.length === 0 && width % (size as number) !== 0) errors.push(`zones.sizeMetres must divide the map's ${width} m`);
  // Start times are worked out at street speed.
  if (!ROAD_TYPES.some((t) => t.id === "street")) errors.push('zones need a road type "street" for the drive to a joining node');
  errors.push(...unknownKeys(z, ["sizeMetres"], "zones"));
  return errors;
}

function spillBackProblems(s: Record<string, unknown>): string[] {
  return [
    ...valueProblems(s["secondsPerLoad"], RATE, "spillBack.secondsPerLoad"),
    ...valueProblems(s["reachMetres"], { min: 0, aboveMin: true }, "spillBack.reachMetres"),
    ...valueProblems(s["mostSegments"], { min: 1, whole: true }, "spillBack.mostSegments"),
    // Kept in hundredths of a second in 16 bits (traffic.ts SPILL_STEPS): 655.35 s at most.
    ...valueProblems(s["mostSeconds"], { min: 0, max: 655.35 }, "spillBack.mostSeconds"),
    ...unknownKeys(s, ["secondsPerLoad", "reachMetres", "mostSegments", "mostSeconds"], "spillBack"),
  ];
}

function modeProblems(m: Record<string, unknown>): string[] {
  return [
    // A weight of 0 would make an activity free and a mode's cost 0, which the split divides by.
    ...valuesProblems(m["perceivedWeight"], PERCEIVED_ACTIVITIES, { min: 0, aboveMin: true }, "modes.perceivedWeight"),
    ...valuesProblems(m["valueOfTime"], WEALTH_LEVELS, { min: 0, aboveMin: true }, "modes.valueOfTime"),
    ...valueProblems(m["drivingCostPerKm"], RATE, "modes.drivingCostPerKm"),
    ...parkingProblems(m["parking"]),
    ...valueProblems(m["walkingSpeed"], { min: 0, aboveMin: true }, "modes.walkingSpeed"),
    // The way along the streets is never shorter than the straight line.
    ...valueProblems(m["detourFactor"], { min: 1 }, "modes.detourFactor"),
    ...valueProblems(m["longestWalkMetres"], RATE, "modes.longestWalkMetres"),
    ...valueProblems(m["walkFadeMetres"], RATE, "modes.walkFadeMetres"),
    ...valueProblems(m["sameZoneWalkMetres"], { min: 0, aboveMin: true }, "modes.sameZoneWalkMetres"),
    ...valueProblems(m["sharpness"], { min: 0, aboveMin: true }, "modes.sharpness"),
    ...busProblems(m["bus"]),
    ...cyclingProblems(m["cycling"]),
    ...unknownKeys(m, ["perceivedWeight", "valueOfTime", "drivingCostPerKm", "parking", "walkingSpeed", "detourFactor", "longestWalkMetres", "walkFadeMetres", "sameZoneWalkMetres", "sharpness", "bus", "cycling"], "modes"),
  ];
}

/**
 * Problems with the curve of a full line's extra wait by its crowding
 * (M6-10): as many factors as loads, at least two points, the loads rising
 * from 1, the factor 0 at 1 and never falling, so a fuller line never waits
 * less, and no line under its capacity waits more.
 */
function crowdingProblems(value: unknown, where: string): string[] {
  if (!isRecord(value)) return [`${where} is missing`];
  const errors = sourceProblems(value, where);
  const { loads, factors } = value;
  const numbers = (list: unknown): list is number[] => Array.isArray(list) && list.every((v) => typeof v === "number" && Number.isFinite(v));
  if (!numbers(loads) || !numbers(factors) || loads.length < 2 || loads.length !== factors.length) errors.push(`${where} must have as many loads as factors, two or more, all numbers`);
  else {
    if (loads[0] !== 1) errors.push(`${where}.loads must start at 1, a line at its capacity`);
    if (factors[0] !== 0) errors.push(`${where}.factors must start at 0, a line at its capacity waiting no more`);
    for (let i = 1; i < loads.length; i++) {
      if (!((loads[i] as number) > (loads[i - 1] as number))) errors.push(`${where}.loads must rise from each point to the next`);
      if (!((factors[i] as number) >= (factors[i - 1] as number))) errors.push(`${where}.factors must never fall`);
    }
    if (factors.some((f) => f > 1000)) errors.push(`${where}.factors must be at most 1000`);
  }
  errors.push(...unknownKeys(value, ["loads", "factors", ...SOURCE_KEYS], where));
  return errors;
}

/** Problems with the bike's numbers (M6-11). */
function cyclingProblems(value: unknown): string[] {
  const where = "modes.cycling";
  if (!isRecord(value)) return [`${where} is missing`];
  const errors = [
    ...valueProblems(value["speed"], { min: 0, aboveMin: true }, `${where}.speed`),
    ...valueProblems(value["perceivedWeight"], { min: 0, aboveMin: true }, `${where}.perceivedWeight`),
    ...valueProblems(value["endsSeconds"], RATE, `${where}.endsSeconds`),
    // The search rides out to it from every origin zone: past about 10 km it would cross the whole city from each.
    ...valueProblems(value["longestRideMetres"], { min: 0, aboveMin: true, max: 10000 }, `${where}.longestRideMetres`),
    ...valueProblems(value["rideFadeMetres"], RATE, `${where}.rideFadeMetres`),
  ];
  const numbers = (list: unknown): list is number[] => Array.isArray(list) && list.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
  const comfort = value["comfort"];
  if (!isRecord(comfort)) errors.push(`${where}.comfort is missing`);
  else {
    errors.push(...sourceProblems(comfort, `${where}.comfort`));
    const { speedsKmh, none, painted } = comfort;
    const kept = comfort["protected"];
    if (!numbers(speedsKmh) || !numbers(none) || !numbers(painted) || !numbers(kept) || speedsKmh.length < 1 || none.length !== speedsKmh.length || painted.length !== speedsKmh.length || kept.length !== speedsKmh.length) {
      errors.push(`${where}.comfort must have a penalty for each bike lane at each speed, one or more, none below 0`);
    } else {
      if (speedsKmh[0] !== 0) errors.push(`${where}.comfort.speedsKmh must start at 0`);
      for (let i = 1; i < speedsKmh.length; i++) if (!((speedsKmh[i] as number) > (speedsKmh[i - 1] as number))) errors.push(`${where}.comfort.speedsKmh must rise from each point to the next`);
    }
    errors.push(...unknownKeys(comfort, ["speedsKmh", "none", "painted", "protected", ...SOURCE_KEYS], `${where}.comfort`));
  }
  const hill = value["hill"];
  if (!isRecord(hill)) errors.push(`${where}.hill is missing`);
  else {
    errors.push(...sourceProblems(hill, `${where}.hill`));
    const { grades, penalties } = hill;
    if (!numbers(grades) || !numbers(penalties) || grades.length < 2 || penalties.length !== grades.length) errors.push(`${where}.hill must have as many penalties as grades, two or more, none below 0`);
    else {
      if (grades[0] !== 0) errors.push(`${where}.hill.grades must start at 0`);
      for (let i = 1; i < grades.length; i++) {
        if (!((grades[i] as number) > (grades[i - 1] as number))) errors.push(`${where}.hill.grades must rise from each point to the next`);
        if (!((penalties[i] as number) >= (penalties[i - 1] as number))) errors.push(`${where}.hill.penalties must never fall`);
      }
    }
    errors.push(...unknownKeys(hill, ["grades", "penalties", ...SOURCE_KEYS], `${where}.hill`));
  }
  errors.push(...unknownKeys(value, ["speed", "perceivedWeight", "endsSeconds", "comfort", "hill", "longestRideMetres", "rideFadeMetres"], where));
  return errors;
}

/** Problems with a bus's numbers (M6-08). */
function busProblems(value: unknown): string[] {
  if (!isRecord(value)) return ["modes.bus is missing"];
  return [
    ...valueProblems(value["dwellSeconds"], { min: 0 }, "modes.bus.dwellSeconds"),
    ...valueProblems(value["capacity"], { min: 1, whole: true }, "modes.bus.capacity"),
    ...valueProblems(value["rerouteMetres"], { min: 0 }, "modes.bus.rerouteMetres"),
    // A search with no bound would cross the whole city for a hop that has no route.
    ...valueProblems(value["longestHopSeconds"], { min: 0, aboveMin: true, max: 7200 }, "modes.bus.longestHopSeconds"),
    // A walk to a stop is a short one: past a traffic zone's neighbours the search would file each stop under too many zones.
    ...valueProblems(value["accessMetres"], { min: 0, aboveMin: true, max: 1000 }, "modes.bus.accessMetres"),
    ...valueProblems(value["stationAccessMetres"], { min: 0, aboveMin: true, max: 1000 }, "modes.bus.stationAccessMetres"),
    ...valueProblems(value["transferMetres"], { min: 0, max: 1000 }, "modes.bus.transferMetres"),
    ...valueProblems(value["mostChanges"], { min: 0, max: 4, whole: true }, "modes.bus.mostChanges"),
    ...crowdingProblems(value["crowding"], "modes.bus.crowding"),
    ...unknownKeys(value, ["dwellSeconds", "capacity", "rerouteMetres", "longestHopSeconds", "accessMetres", "stationAccessMetres", "transferMetres", "mostChanges", "crowding"], "modes.bus"),
  ];
}

/** Problems with the parking curve (M6-07): as many seconds and prices as points, two or more, people rising from 0, neither figure falling nor below 0. */
function parkingProblems(value: unknown): string[] {
  const where = "modes.parking";
  if (!isRecord(value)) return [`${where} is missing`];
  const errors = sourceProblems(value, where);
  const { people, searchSeconds, price } = value;
  const numbers = (list: unknown): list is number[] => Array.isArray(list) && list.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (!numbers(people) || !numbers(searchSeconds) || !numbers(price) || people.length < 2 || searchSeconds.length !== people.length || price.length !== people.length) {
    errors.push(`${where} must have as many search seconds and prices as people, two or more, none below 0`);
  } else {
    if (people[0] !== 0) errors.push(`${where}.people must start at 0`);
    for (let i = 1; i < people.length; i++) {
      if (!((people[i] as number) > (people[i - 1] as number))) errors.push(`${where}.people must rise from each point to the next`);
      if (!((searchSeconds[i] as number) >= (searchSeconds[i - 1] as number)) || !((price[i] as number) >= (price[i - 1] as number))) errors.push(`${where}'s seconds and prices must never fall`);
    }
  }
  errors.push(...unknownKeys(value, ["people", "searchSeconds", "price", ...SOURCE_KEYS], where));
  return errors;
}

function junctionProblems(j: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const delays = j["delaySeconds"];
  if (!isRecord(delays)) errors.push("junctions.delaySeconds is missing");
  else {
    for (const type of DELAYED_JUNCTIONS) errors.push(...valueProblems(delays[type], RATE, `junctions.delaySeconds.${type}`));
    errors.push(...unknownKeys(delays, DELAYED_JUNCTIONS, "junctions.delaySeconds"));
  }
  const curves = j["loadFactor"];
  if (!isRecord(curves)) errors.push("junctions.loadFactor is missing");
  else {
    for (const type of DELAYED_JUNCTIONS) errors.push(...loadFactorProblems(curves[type], `junctions.loadFactor.${type}`));
    errors.push(...unknownKeys(curves, DELAYED_JUNCTIONS, "junctions.loadFactor"));
  }
  const turns = j["turnFactor"];
  if (!isRecord(turns)) errors.push("junctions.turnFactor is missing");
  else {
    for (const type of DELAYED_JUNCTIONS) errors.push(...valuesProblems(turns[type], TURN_FACTOR_KINDS, { min: 1 }, `junctions.turnFactor.${type}`));
    errors.push(...unknownKeys(turns, DELAYED_JUNCTIONS, "junctions.turnFactor"));
  }
  const main = j["mainRoad"];
  if (!isRecord(main)) errors.push("junctions.mainRoad is missing");
  else {
    errors.push(...valueProblems(main["carsPerHour"], { min: 0, aboveMin: true }, "junctions.mainRoad.carsPerHour"));
    errors.push(...valueProblems(main["sideWeight"], RATE, "junctions.mainRoad.sideWeight"));
    errors.push(...valueProblems(main["leftOff"], { min: 0, max: 1 }, "junctions.mainRoad.leftOff"));
    errors.push(...unknownKeys(main, ["_about", "carsPerHour", "sideWeight", "leftOff"], "junctions.mainRoad"));
  }
  errors.push(...unknownKeys(j, ["delaySeconds", "loadFactor", "turnFactor", "mainRoad"], "junctions"));
  return errors;
}

/**
 * Problems with the curve of a junction's delay by its load (M5.7-11): as
 * many factors as loads, at least two points, the loads ascending from 0,
 * the factor 1 at 0 and never falling, so a busier junction never costs
 * less.
 */
function loadFactorProblems(value: unknown, where: string): string[] {
  if (!isRecord(value)) return [`${where} is missing`];
  const errors = sourceProblems(value, where);
  const { loads, factors } = value;
  const numbers = (list: unknown): list is number[] => Array.isArray(list) && list.every((v) => typeof v === "number" && Number.isFinite(v));
  if (!numbers(loads) || !numbers(factors) || loads.length < 2 || loads.length !== factors.length) errors.push(`${where} must have as many loads as factors, two or more, all numbers`);
  else {
    if (loads[0] !== 0) errors.push(`${where}.loads must start at 0`);
    if (factors[0] !== 1) errors.push(`${where}.factors must start at 1, no load costing a junction's own seconds`);
    for (let i = 1; i < loads.length; i++) {
      if (!((loads[i] as number) > (loads[i - 1] as number))) errors.push(`${where}.loads must rise from each point to the next`);
      if (!((factors[i] as number) >= (factors[i - 1] as number))) errors.push(`${where}.factors must never fall`);
    }
    // State keeps a factor in 16 bits of 1,024ths over 1 (junction-load.ts).
    if (factors.some((f) => f > 64)) errors.push(`${where}.factors must be at most 64`);
  }
  errors.push(...unknownKeys(value, ["loads", "factors", ...SOURCE_KEYS], where));
  return errors;
}

/**
 * Every problem with a traffic balance file, or none: a missing field or
 * source, a period's shares that do not add to 1, hours that do not add to
 * 24, a negative rate, or a zone size that does not divide the map. Which
 * road types make which junction, and which join a zone, is a rule of the
 * road types (M5.6-02, `deriveRoadType`), not a list here.
 */
export function checkTrafficBalance(data: unknown, width: number = mapSize(TERRAIN_BALANCE), ticksPerDay: number = time.ticksPerDay): string[] {
  if (!isRecord(data)) return ["the traffic balance is not an object"];
  const sections = ["periods", "trips", "congestion", "assignment", "chain", "sparse", "zones", "junctions", "spillBack", "modes"];
  return [
    ...section(data, "periods", periodProblems),
    ...section(data, "trips", tripProblems),
    ...section(data, "congestion", congestionProblems),
    ...section(data, "assignment", (a) => assignmentProblems(a, ticksPerDay)),
    ...section(data, "chain", chainProblems),
    ...section(data, "sparse", sparseProblems),
    ...section(data, "zones", (z) => zoneProblems(z, width)),
    ...section(data, "junctions", junctionProblems),
    ...section(data, "spillBack", spillBackProblems),
    ...section(data, "modes", modeProblems),
    ...unknownKeys(data, sections, "the file"),
  ];
}

const problems = checkTrafficBalance(balance);
if (problems.length > 0) throw new TypeError(`balance/traffic.json: ${problems.join("; ")}`);

/** The traffic balance file as written. */
export const TRAFFIC_BALANCE: TrafficBalance = balance as TrafficBalance;
