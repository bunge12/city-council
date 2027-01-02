// The North American theme (PRD, "Art direction"): the generators in
// generators.ts and the palettes in palettes.json. It reads the building
// types' and the landmarks' lot sizes from the sim's balance, and nothing
// else from the sim.

import { CITY_BUS } from "./bus";
import { BUILDING_TYPES, BUS_STATIONS, LANDMARKS, ZONING_BALANCE } from "@city-council/sim";
import { SURFACE, type ModelArrays } from "../model";
import { MATERIAL_FINISHES, ROOF_KINDS, ROOF_MATERIALS, WALL_MATERIALS, landmarkTypeId, stationTypeId, type CarPaint, type Finish, type MaterialFinish, type Palette, type PaletteMaterials, type RoofFinish, type Theme } from "../theme";
import { GENERATORS, LANDMARK_GENERATORS } from "./generators";
import { STATION_GENERATORS, stationYard } from "./bus-station";
import palettes from "./palettes.json" with { type: "json" };

function hex(value: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`palettes.json: ${value} is not a #rrggbb colour`);
  return parseInt(value.slice(1), 16);
}

interface FamilyJson {
  wall: string[];
  roof: string[];
  trim: string[];
  glass: number[];
  materials?: { walls: Record<string, number>; roofs: Record<string, number>; brick: string[] };
}

function palette(name: string): Palette {
  const family = (palettes.families as Record<string, FamilyJson | undefined>)[name];
  if (!family) throw new Error(`palettes.json: no family ${name}`);
  const read = (list: string[], part: string) => {
    if (list.length === 0) throw new Error(`palettes.json: family ${name} has no ${part} colours`);
    return list.map(hex);
  };
  const tints = palettes.fixed.glassTints.length;
  if (family.glass.length === 0 || family.glass.some((k) => !Number.isInteger(k) || k < 0 || k >= tints)) throw new Error(`palettes.json: family ${name}'s glass is not a list of indices into fixed.glassTints`);
  const out: Palette = { wall: read(family.wall, "wall"), roof: read(family.roof, "roof"), trim: read(family.trim, "trim"), glass: family.glass };
  return family.materials ? { ...out, materials: materialsOf(name, family.materials) } : out;
}

/** A family's materials, checked: a weight of at least 0 for each, some above 0, and a brick red if brick has weight. */
function materialsOf(name: string, m: NonNullable<FamilyJson["materials"]>): PaletteMaterials {
  const weights = <K extends string>(list: readonly K[], given: Record<string, number>, part: string): Record<K, number> => {
    const out = Object.fromEntries(list.map((k) => [k, given[k] ?? 0])) as Record<K, number>;
    const all = Object.values<number>(out);
    if (all.some((w) => !(w >= 0)) || !all.some((w) => w > 0)) throw new Error(`palettes.json: family ${name}'s ${part} materials need weights of 0 or more, one above 0`);
    return out;
  };
  const walls = weights(WALL_MATERIALS, m.walls, "wall");
  if (walls.brick > 0 && m.brick.length === 0) throw new Error(`palettes.json: family ${name} builds in brick and has no brick colours`);
  return { walls, roofs: weights(ROOF_MATERIALS, m.roofs, "roof"), brick: m.brick.map(hex) };
}

/** A surface's finish, checked: each figure a number from 0 to 1. */
function finish(name: string): Finish {
  const f = (palettes.surfaces as Record<string, { roughness?: unknown; metalness?: unknown } | undefined>)[name];
  if (!f) throw new Error(`palettes.json: no finish for the ${name} surface`);
  const figure = (value: unknown, what: string) => {
    if (typeof value !== "number" || !(value >= 0 && value <= 1)) throw new Error(`palettes.json: the ${name} surface's ${what} is not a number from 0 to 1`);
    return value;
  };
  return { roughness: figure(f.roughness, "roughness"), metalness: figure(f.metalness, "metalness") };
}

const SURFACES = Object.fromEntries((Object.keys(SURFACE) as (keyof typeof SURFACE)[]).map((name) => [name, finish(name)])) as Record<keyof typeof SURFACE, Finish>;

/** The house and industrial materials' colours and finishes (M5.5-12). */
const MATERIALS: Theme["materials"] = (() => {
  const m = palettes.materials;
  const finishes = Object.fromEntries(
    MATERIAL_FINISHES.map((name) => {
      const f = (m.finishes as Record<string, { roughness?: unknown; metalness?: unknown } | undefined>)[name];
      const ok = (x: unknown): x is number => typeof x === "number" && x >= 0 && x <= 1;
      if (!f || !ok(f.roughness) || !ok(f.metalness)) throw new Error(`palettes.json: the ${name} material has no roughness and metalness from 0 to 1`);
      return [name, { roughness: f.roughness, metalness: f.metalness }];
    }),
  ) as Record<MaterialFinish, Finish>;
  return { mortar: hex(m.mortar), garageDoor: hex(m.garageDoor), rollerDoor: hex(m.rollerDoor), finishes };
})();

/** The shopfronts' colours (M5.5-11), each list checked to hold at least one. */
const SHOPFRONTS = (() => {
  const read = (part: "awnings" | "signs" | "marks") => {
    const list = palettes.shopfronts[part];
    if (list.length === 0) throw new Error(`palettes.json: the shopfronts have no ${part} colours`);
    return list.map(hex);
  };
  return { awnings: read("awnings"), signs: read("signs"), marks: read("marks") };
})();

/** The cars' paints (M5.5-10), checked to hold at least one. */
const CAR_PAINTS: readonly CarPaint[] = (() => {
  const list = palettes.cars.paints;
  if (list.length === 0) throw new Error("palettes.json: the cars have no paints");
  return list.map((p) => {
    if (typeof p.metallic !== "boolean") throw new Error(`palettes.json: the car paint ${p.colour} does not say whether it is metallic`);
    return { colour: hex(p.colour), metallic: p.metallic };
  });
})();

/** A finish's roughness and metalness, each checked to be a number from 0 to 1. */
function figures(what: string, f: { roughness?: unknown; metalness?: unknown }): Finish {
  const figure = (value: unknown, name: string) => {
    if (typeof value !== "number" || !(value >= 0 && value <= 1)) throw new Error(`palettes.json: ${what}'s ${name} is not a number from 0 to 1`);
    return value;
  };
  return { roughness: figure(f.roughness, "roughness"), metalness: figure(f.metalness, "metalness") };
}

/** The flat roofs' finishes (M5.5-13), one entry per colour of each kind, and each family's weight for each entry. */
const ROOFS = (() => {
  const finishes: RoofFinish[] = [];
  for (const kind of ROOF_KINDS) {
    const f = palettes.roofs.finishes[kind];
    if (f.colours.length === 0) throw new Error(`palettes.json: the ${kind} roofs have no colours`);
    const finish = figures(`the ${kind} roofs`, f);
    for (const colour of f.colours) finishes.push({ kind, colour: hex(colour), ...finish });
  }
  const weights = new Map<string, number[]>();
  for (const [family, w] of Object.entries(palettes.roofs.families as Record<string, Partial<Record<string, number>>>)) {
    if (!(palettes.families as Record<string, unknown>)[family]) throw new Error(`palettes.json: the roofs weigh a family ${family} there is none of`);
    const each = finishes.map((f) => {
      const k = w[f.kind] ?? 0;
      if (!(k >= 0)) throw new Error(`palettes.json: the ${family} roofs' weight for ${f.kind} is not a number of 0 or more`);
      // A kind's weight is shared among its colours.
      return k / palettes.roofs.finishes[f.kind].colours.length;
    });
    if (!(each.reduce((a, b) => a + b, 0) > 0)) throw new Error(`palettes.json: the ${family} roofs weigh no finish`);
    weights.set(family, each);
  }
  return { finishes, weights };
})();

/** A roof kit's colours (M5.5-13), checked to hold at least one, and their finish. */
const KITS = (() => {
  const k = palettes.roofs.kits;
  if (k.colours.length === 0) throw new Error("palettes.json: the roof kits have no colours");
  return { colours: k.colours.map(hex), finish: figures("the roof kits", k) };
})();

const FAMILIES = new Map(Object.keys(palettes.families).map((name) => [name, palette(name)]));
const TYPES = new Map(BUILDING_TYPES.map((t) => [t.id, t]));
/** The landmarks' lots and the bus stations', by `landmarkTypeId` and `stationTypeId` of their ids (M4-17, M6-24). */
const CITY_LOTS = new Map([...LANDMARKS.map((l) => [landmarkTypeId(l.id), l] as const), ...BUS_STATIONS.map((k) => [stationTypeId(k.id), k] as const)]);
/** Every generator, the building types', the landmarks' and the bus stations'. */
const ALL_GENERATORS = { ...GENERATORS, ...LANDMARK_GENERATORS, ...STATION_GENERATORS };

// Every type the sim knows has a generator and a palette, checked when the
// theme loads, so a type added to buildings.json without a model fails at
// once and not when the first one grows.
for (const t of BUILDING_TYPES) {
  if (!GENERATORS[t.id]) throw new Error(`the North American theme has no generator for ${t.id}`);
  const family = (palettes.types as Record<string, string | undefined>)[t.id];
  if (!family || !FAMILIES.has(family)) throw new Error(`the North American theme has no palette for ${t.id}`);
}
// And every landmark, so the central station added to economy.json in M7 fails here until it has a model.
for (const l of LANDMARKS) {
  const id = landmarkTypeId(l.id);
  if (!LANDMARK_GENERATORS[id]) throw new Error(`the North American theme has no generator for the ${l.name}`);
  const family = (palettes.types as Record<string, string | undefined>)[id];
  if (!family || !FAMILIES.has(family)) throw new Error(`the North American theme has no palette for the ${l.name}`);
}

// And every bus station, whose yard has a bay for each line it takes.
for (const k of BUS_STATIONS) {
  const id = stationTypeId(k.id);
  if (!STATION_GENERATORS[id] || (stationYard(id)?.bays.length ?? 0) < k.lines) throw new Error(`the North American theme has no generator with ${k.lines} bays for the ${k.name}`);
  const family = (palettes.types as Record<string, string | undefined>)[id];
  if (!family || !FAMILIES.has(family)) throw new Error(`the North American theme has no palette for the ${k.name}`);
}

const FALLBACK: Palette = { wall: [0xcccccc], roof: [0x777777], trim: [0xeeeeee], glass: [0] };

export const NORTH_AMERICAN: Theme = {
  name: "North American",
  modelCount: (typeId) => ALL_GENERATORS[typeId]?.models ?? 1,
  model(typeId, model, widthCells, depthCells): ModelArrays {
    const gen = ALL_GENERATORS[typeId] ?? GENERATORS["single-family-home"];
    if (!gen) throw new Error("no generator");
    const cell = ZONING_BALANCE.cellSize;
    return gen.generate({ w: widthCells * cell, d: depthCells * cell }, model);
  },
  modelDepth(typeId) {
    const own = CITY_LOTS.get(typeId);
    if (own) return own.depth;
    const t = TYPES.get(typeId);
    return t ? Math.round((t.depth[0] + t.depth[1]) / 2) : 2;
  },
  palette(typeId) {
    const family = (palettes.types as Record<string, string | undefined>)[typeId];
    return (family && FAMILIES.get(family)) || FALLBACK;
  },
  fixed: {
    glass: hex(palettes.fixed.glass),
    glassTints: palettes.fixed.glassTints.map(hex),
    sky: hex(palettes.fixed.sky),
    paving: hex(palettes.fixed.paving),
    hedge: hex(palettes.fixed.hedge),
    lawn: hex(palettes.fixed.lawn),
    asphalt: hex(palettes.fixed.asphalt),
    concrete: hex(palettes.fixed.concrete),
    tank: hex(palettes.fixed.tank),
    fence: hex(palettes.fixed.fence),
    bays: hex(palettes.fixed.bays),
  },
  shopfronts: SHOPFRONTS,
  roofs: {
    finishes: ROOFS.finishes,
    weights(typeId) {
      const family = (palettes.types as Record<string, string | undefined>)[typeId];
      return (family && ROOFS.weights.get(family)) || null;
    },
  },
  kits: KITS,
  carPaints: CAR_PAINTS,
  stationYard,
  bus: CITY_BUS,
  people: {
    tops: [0xc8443a, 0x2f5d9b, 0xe4e0d6, 0x2c2f36, 0xd9a23b, 0x4f8a5b, 0x8c97a6, 0x7a4b8f, 0x3d8f9e, 0xd97b5a, 0xf0efe9, 0x5a6b7d],
    bottoms: [0x2b3a55, 0x1f2126, 0x4a5a78, 0x8a7a5e, 0x5b5f66, 0x3b3f34, 0xb8ab90],
    shoes: [0x1c1c1e, 0xe8e6e1, 0x5a3d28],
    skins: [0xf0c8a4, 0xe0ac82, 0xc68a5c, 0x9a6238, 0x6e4427, 0x4a2e1c],
    hair: [0x1d1712, 0x3a2718, 0x6b4a2b, 0xb08a4f, 0x8a8784, 0x7a3b20],
    helmets: [0xf0efe9, 0x1f2126, 0xc8443a, 0x2f6fb0, 0xe0b53a, 0x6fae5c],
    bikes: [0xb23a34, 0x2a4f86, 0x23262b, 0xd8d5cc, 0x3f7d5a, 0xd98a2f, 0x5f9fb0],
  },
  materials: MATERIALS,
  surfaces: SURFACES,
};
