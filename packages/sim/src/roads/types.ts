// Road types (M5.6-06): the built-in ones in roads.json, and the ones a
// city's players make, which are city state.
//
// A segment stores its type as one byte. The built-in types are numbered
// from 0 in the order roads.json lists them. A custom type is numbered from
// `customTypes.base` up, by the row of the table it sits in, so a built-in
// type a later milestone appends never takes a custom type's number in a
// saved city. Commands name a type by a string id: a built-in one by its id
// in roads.json ("avenue"), a custom one as `custom:N`, where N is handed
// out once and never again, so a log replayed after a delete and a create
// cannot name the wrong type.
//
// A custom type holds only a class, a row of slot codes and a name. Its
// speed, capacity and prices are worked out from roads.json by
// `deriveRoadType`, as the built-in types' are, so a change to a slot's
// price reprices custom roads with the rest.
//
// The table hangs off the road network (`RoadNetwork.types`), since every
// reader of a segment's type already holds the network. It is never changed
// in place: a command replaces it, so the host tells a change by reference
// and a client copy takes the new table whole, as it takes the plans.

import { DerivedCache } from "../derived-cache";
import { KIND_OF_LANE, ROAD_CUSTOM_TYPES, ROAD_TYPES, ROAD_WIDTH_CLASSES, deriveRoadType, roadRowProblems, type RoadType } from "./balance";
import { isLane, parseSlot, slotSpelling, type Slot } from "./slots";

/** The type number of the first custom type (roads.json). */
export const CUSTOM_TYPE_BASE = ROAD_CUSTOM_TYPES.base;

// The built-in types under a name of this module's own. The lookups below
// run once or more per segment in the routing graph, upkeep and land value,
// and an imported name is read through a getter where tests and benches
// load the sim, so they read this one.
const BUILT_IN: readonly RoadType[] = ROAD_TYPES;

/** Most custom types a city may hold (roads.json). */
export const CUSTOM_TYPE_MAX = ROAD_CUSTOM_TYPES.max;

/** What a custom type's id starts with. */
export const CUSTOM_TYPE_PREFIX = "custom:";

/**
 * Every slot as a code: its place in this list plus one, 0 for no slot.
 * Codes are saved, so this list only ever grows at its end. The ring lane
 * (M5.6-11) has no code: no road of a player's own may hold one
 * (`RING_NOT_CUSTOM`). Allowing that means adding its codes here first.
 */
export const SLOT_CODES: readonly string[] = Object.freeze([
  "lane-forward",
  "lane-backward",
  "highwayLane-forward",
  "highwayLane-backward",
  "rampLane-forward",
  "rampLane-backward",
  "sidewalk",
  "sidewalk-half",
  "shoulder",
  "shoulder-half",
  "median",
  "median-half",
  "parking",
  "verge",
  "verge-half",
  "busLane-forward",
  "busLane-backward",
  "bikeLane",
  "bikeLane-half",
]);

/** Codes a row holds room for: the widest class's slots, all halves. */
export const ROW_SLOTS = 2 * Math.max(...ROAD_WIDTH_CLASSES.classes.map((c) => c.slots));

/** The custom types of a city. Plain arrays by row, as rule 7 asks. */
export interface RoadTypeTable {
  /** By row: 1 plus the class's place in roads.json's `widthClasses`, 0 for a free row. */
  readonly typeClass: Uint8Array;
  /** `ROW_SLOTS` codes a row (`SLOT_CODES`), from the road's left edge looking forward, then zeros. */
  readonly typeSlots: Uint8Array;
  /** By row: the N of its id, `custom:N`. 0 for a free row. */
  readonly typeNumber: Int32Array;
  /** By row: its name, "" for a free row. */
  readonly typeName: readonly string[];
  /** The N the next type takes. Above every N handed out, live or deleted. */
  readonly typeNumberNext: number;
}

/** A table with no custom types. */
export function createRoadTypeTable(): RoadTypeTable {
  return { typeClass: new Uint8Array(0), typeSlots: new Uint8Array(0), typeNumber: new Int32Array(0), typeName: [], typeNumberNext: 1 };
}

/**
 * The rows of a table a background job copies: typed arrays only, as a
 * job's input must be (jobs/jobs.ts). Names are left behind; a job needs
 * none.
 */
export type RoadTypeRows = Pick<RoadTypeTable, "typeClass" | "typeSlots" | "typeNumber">;

/** What the readers here need: a network or a client's copy of one, which holds a table, or a job's input, which holds its rows. */
export type HasRoadTypes = { readonly types: RoadTypeTable } | RoadTypeRows;

/** The table `net` holds, or its rows. Undefined for a network an older migration is still bringing up. */
function tableOf(net: HasRoadTypes): (RoadTypeRows & { typeName?: readonly string[] }) | undefined {
  return "types" in net ? (net.types as RoadTypeTable | undefined) : "typeClass" in net ? net : undefined;
}

/** A copy of the rows of `net`'s table, for a background job's input. */
export function copyRoadTypeRows(net: { readonly types: RoadTypeTable }): RoadTypeRows {
  return { typeClass: net.types.typeClass.slice(), typeSlots: net.types.typeSlots.slice(), typeNumber: net.types.typeNumber.slice() };
}

/** Whether type number `index` is a custom type's number. */
export function isCustomTypeIndex(index: number): boolean {
  return index >= CUSTOM_TYPE_BASE;
}

/** The id of the custom type numbered `n`. */
export function customTypeId(n: number): string {
  return `${CUSTOM_TYPE_PREFIX}${n}`;
}

/** Live rows of `table`, in row order. */
export function customTypeRows(table: RoadTypeRows): number[] {
  const rows: number[] = [];
  for (let row = 0; row < table.typeClass.length; row++) if ((table.typeClass[row] ?? 0) !== 0) rows.push(row);
  return rows;
}

/** Row `row`'s class id and slots. Only for a live row. */
export function customTypeRow(table: RoadTypeRows, row: number): { classId: string; slots: Slot[] } {
  const classId = ROAD_WIDTH_CLASSES.classes[(table.typeClass[row] ?? 1) - 1]?.id ?? "";
  const slots: Slot[] = [];
  for (let k = 0; k < ROW_SLOTS; k++) {
    const code = table.typeSlots[row * ROW_SLOTS + k] ?? 0;
    if (code === 0) break;
    slots.push(parseSlot(SLOT_CODES[code - 1] ?? "") as Slot);
  }
  return { classId, slots };
}

/** The custom type in row `row`, worked out. Only for a live row. */
function customType(table: RoadTypeRows & { typeName?: readonly string[] }, row: number): RoadType {
  const { classId, slots } = customTypeRow(table, row);
  return { id: customTypeId(table.typeNumber[row] ?? 0), name: table.typeName?.[row] ?? "", index: CUSTOM_TYPE_BASE + row, ...deriveRoadType(classId, slots) };
}

// Each table's types by number, worked out once. A table is never changed in place, so an entry never goes stale.
const typesByTable = new DerivedCache<RoadTypeRows, readonly (RoadType | undefined)[]>();

/**
 * Every type a network can hold, by type number: the built-in ones, then
 * the custom ones at `CUSTOM_TYPE_BASE` plus their row, undefined where
 * there is none. With no custom type it is `ROAD_TYPES` itself. Fetch it
 * once outside a loop over segments.
 */
export function roadTypesOf(net: HasRoadTypes): readonly (RoadType | undefined)[] {
  const table = tableOf(net);
  if (table === undefined || table.typeClass.length === 0) return BUILT_IN;
  const known = typesByTable.get(table);
  if (known) return known;
  const all: (RoadType | undefined)[] = [...ROAD_TYPES];
  all.length = CUSTOM_TYPE_BASE + table.typeClass.length;
  for (const row of customTypeRows(table)) all[CUSTOM_TYPE_BASE + row] = customType(table, row);
  const frozen = Object.freeze(all);
  typesByTable.set(table, frozen);
  return frozen;
}

/** Whether `n` is a number a road type can have: a built-in type's, or one in the custom types' range. Whether that type exists is the network's to say. */
export function isTypeNumber(n: unknown): n is number {
  return Number.isSafeInteger(n) && (n as number) >= 0 && ((n as number) < ROAD_TYPES.length || ((n as number) >= CUSTOM_TYPE_BASE && (n as number) < 256));
}

/** Type number `index` in `net`, built-in or custom, or undefined if there is none. */
export function roadTypeOf(net: HasRoadTypes, index: number): RoadType | undefined {
  if (index < CUSTOM_TYPE_BASE) return BUILT_IN[index];
  return roadTypesOf(net)[index];
}

/** Type number `index` in `net`. Throws if there is none: for a segment's own type, which always exists. */
export function roadTypeAt(net: HasRoadTypes, index: number): RoadType {
  const type = roadTypeOf(net, index);
  if (type === undefined) throw new RangeError(`no road type ${index}`);
  return type;
}

/** The type number of the type with id `id` in `net`, or -1 if there is none. */
export function roadTypeIndexOf(net: HasRoadTypes, id: string): number {
  if (!id.startsWith(CUSTOM_TYPE_PREFIX)) return ROAD_TYPES.findIndex((t) => t.id === id);
  const n = Number(id.slice(CUSTOM_TYPE_PREFIX.length));
  if (!Number.isSafeInteger(n) || n < 1 || customTypeId(n) !== id) return -1;
  const table = tableOf(net);
  const row = table ? table.typeNumber.indexOf(n) : -1;
  return row >= 0 && (table?.typeClass[row] ?? 0) !== 0 ? CUSTOM_TYPE_BASE + row : -1;
}

/** The type with id `id` in `net`, or undefined. */
export function roadTypeById(net: HasRoadTypes, id: string): RoadType | undefined {
  const index = roadTypeIndexOf(net, id);
  return index < 0 ? undefined : roadTypeOf(net, index);
}

/**
 * The built-in type a type takes the numbers of that the balance keeps by
 * type id, land value's road access and noise. For a custom type, and for a
 * built-in one with a bus lane or a bike lane (M6-01), it is the first
 * built-in type of its kind and class, else of its kind, else the first.
 * Any other built-in type is its own.
 */
export function builtInLike(type: RoadType): RoadType {
  if (type.index < CUSTOM_TYPE_BASE && !hasSideLanes(type)) return type;
  return (
    ROAD_TYPES.find((t) => t.kind === type.kind && t.class === type.class) ??
    ROAD_TYPES.find((t) => t.kind === type.kind) ??
    (ROAD_TYPES[0] as RoadType)
  );
}

/** Whether a type has a bus lane or a bike lane, either way. */
function hasSideLanes(t: RoadType): boolean {
  return t.busLaneForward || t.busLaneBackward || t.bikeLaneForward !== "none" || t.bikeLaneBackward !== "none";
}

/** The id land value and noise read type number `index` by in `net` (`builtInLike`), or undefined when there is no such type. */
export function roadAccessId(net: HasRoadTypes, index: number): string | undefined {
  const type = roadTypeOf(net, index);
  return type === undefined ? undefined : builtInLike(type).id;
}

/** A table with a new type in the first free row, and its type number. The row must already have been checked. */
export function withCustomType(table: RoadTypeTable, classId: string, slots: readonly Slot[], name: string): { table: RoadTypeTable; index: number } {
  let row = table.typeClass.indexOf(0);
  const rows = row < 0 ? table.typeClass.length + 1 : table.typeClass.length;
  if (row < 0) row = table.typeClass.length;
  const typeClass = new Uint8Array(rows);
  typeClass.set(table.typeClass);
  const typeSlots = new Uint8Array(rows * ROW_SLOTS);
  typeSlots.set(table.typeSlots);
  const typeNumber = new Int32Array(rows);
  typeNumber.set(table.typeNumber);
  const typeName = [...table.typeName];
  typeClass[row] = ROAD_WIDTH_CLASSES.classes.findIndex((c) => c.id === classId) + 1;
  slots.forEach((slot, k) => {
    typeSlots[row * ROW_SLOTS + k] = SLOT_CODES.indexOf(slotSpelling(slot)) + 1;
  });
  typeNumber[row] = table.typeNumberNext;
  typeName[row] = name;
  return { table: { typeClass, typeSlots, typeNumber, typeName, typeNumberNext: table.typeNumberNext + 1 }, index: CUSTOM_TYPE_BASE + row };
}

/** A table with type number `index`'s row freed. Its N is never handed out again. */
export function withoutCustomType(table: RoadTypeTable, index: number): RoadTypeTable {
  const row = index - CUSTOM_TYPE_BASE;
  const typeClass = table.typeClass.slice();
  const typeSlots = table.typeSlots.slice();
  const typeNumber = table.typeNumber.slice();
  const typeName = [...table.typeName];
  typeClass[row] = 0;
  typeSlots.fill(0, row * ROW_SLOTS, (row + 1) * ROW_SLOTS);
  typeNumber[row] = 0;
  typeName[row] = "";
  return { typeClass, typeSlots, typeNumber, typeName, typeNumberNext: table.typeNumberNext };
}

/** How many custom types `table` holds. */
export function customTypeCount(table: RoadTypeTable): number {
  return customTypeRows(table).length;
}

/** Why `value` is not a well-formed table, or null. For loading a save. */
export function checkRoadTypeTable(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "it is not an object";
  const t = value as Record<string, unknown>;
  const keys = ["typeClass", "typeSlots", "typeNumber", "typeName", "typeNumberNext"];
  const extra = Object.keys(t).find((k) => !keys.includes(k));
  if (extra !== undefined) return `it has an unknown field "${extra}"`;
  if (!(t["typeClass"] instanceof Uint8Array) || !(t["typeSlots"] instanceof Uint8Array) || !(t["typeNumber"] instanceof Int32Array)) return "its arrays are not typed arrays of the right kind";
  const { typeClass, typeSlots, typeNumber, typeName, typeNumberNext } = t as unknown as RoadTypeTable;
  const rows = typeClass.length;
  if (CUSTOM_TYPE_BASE + rows > 256) return "it has more rows than a segment's type can number";
  if (typeSlots.length !== rows * ROW_SLOTS || typeNumber.length !== rows) return "its arrays differ in length";
  if (!Array.isArray(typeName) || typeName.length !== rows || typeName.some((n) => typeof n !== "string")) return "its names are not one string a row";
  if (!Number.isSafeInteger(typeNumberNext) || typeNumberNext < 1) return "typeNumberNext is not a whole number of at least 1";
  const numbers = new Set<number>();
  for (let row = 0; row < rows; row++) {
    const cls = typeClass[row] ?? 0;
    const n = typeNumber[row] ?? 0;
    const name = typeName[row] ?? "";
    const codes = typeSlots.subarray(row * ROW_SLOTS, (row + 1) * ROW_SLOTS);
    if (cls === 0) {
      if (n !== 0 || name !== "" || codes.some((c) => c !== 0)) return `free row ${row} holds a type`;
      continue;
    }
    if (cls > ROAD_WIDTH_CLASSES.classes.length) return `row ${row} has no width class`;
    if (!(n >= 1 && n < typeNumberNext) || numbers.has(n)) return `row ${row}'s number is not one handed out once`;
    numbers.add(n);
    if (name === "") return `row ${row} has no name`;
    let end = codes.indexOf(0);
    if (end < 0) end = ROW_SLOTS;
    if (codes.subarray(end).some((c) => c !== 0)) return `row ${row} has a slot after its end`;
    if (Array.from(codes.subarray(0, end)).some((c) => c > SLOT_CODES.length)) return `row ${row} has a slot code there is not`;
    const { classId, slots } = customTypeRow(value as RoadTypeTable, row);
    const problems = roadRowProblems(classId, slots);
    if (problems.length > 0) return `row ${row}'s slots are not a road: ${problems.join("; ")}`;
  }
  return null;
}

/** The kind a row's lanes give it, for a reason. */
export function rowKind(slots: readonly Slot[]): string | undefined {
  const lane = slots.find(isLane);
  return lane === undefined ? undefined : KIND_OF_LANE[lane.kind];
}

/** `RoadTypeFlags.split`: a type whose segments never make a split node. */
export const SPLIT_NONE = 0;
/** `RoadTypeFlags.split`: a one-way highway ramp, or a one-way highway (M5.6-04), which joins one carriageway of a split node. */
export const SPLIT_RAMP = 1;
/** `RoadTypeFlags.split`: a two-way highway, whose two carriageways a split node keeps apart. */
export const SPLIT_HIGHWAY = 2;

/** What the hot loops read of each type, by type number, one byte a type. */
export interface RoadTypeFlags {
  /** `SPLIT_NONE`, `SPLIT_RAMP` or `SPLIT_HIGHWAY`, by kind (carriageways.ts, M5-32). */
  split: Uint8Array;
  /** 1 for a type whose lanes all run forward. */
  oneWay: Uint8Array;
  /** 1 for a type whose ground segments are a traffic zone's own streets (`joinsZones`). */
  ownStreet: Uint8Array;
  /** 1 for a type of each junction rule (junctions.ts). */
  signals: Uint8Array;
  priority: Uint8Array;
  merge: Uint8Array;
  /** 1 for a roundabout ring type (M5.6-11). */
  roundabout: Uint8Array;
}

/** Room for every type number a segment can hold. */
export const TYPE_NUMBERS = 256;

const flagsByTypes = new WeakMap<readonly (RoadType | undefined)[], RoadTypeFlags>();

/**
 * `roadTypesOf(net)` as flags, `TYPE_NUMBERS` long, worked out once per
 * table. A copy for a background job is the same arrays (traffic/assign.ts).
 */
export function roadTypeFlags(net: HasRoadTypes): RoadTypeFlags {
  const types = roadTypesOf(net);
  const known = flagsByTypes.get(types);
  if (known) return known;
  const flag = (f: (t: RoadType) => boolean) => {
    const out = new Uint8Array(TYPE_NUMBERS);
    types.forEach((t, i) => {
      if (t && f(t)) out[i] = 1;
    });
    return out;
  };
  const split = new Uint8Array(TYPE_NUMBERS);
  types.forEach((t, i) => {
    if (t?.kind === "highway" && !t.oneWay) split[i] = SPLIT_HIGHWAY;
    else if ((t?.kind === "highwayRamp" || t?.kind === "highway") && t.oneWay) split[i] = SPLIT_RAMP;
  });
  const flags: RoadTypeFlags = {
    split,
    oneWay: flag((t) => t.oneWay),
    ownStreet: flag((t) => t.joinsZones),
    signals: flag((t) => t.signals),
    priority: flag((t) => t.priority),
    merge: flag((t) => t.merge),
    roundabout: flag((t) => t.roundabout),
  };
  flagsByTypes.set(types, flags);
  return flags;
}
