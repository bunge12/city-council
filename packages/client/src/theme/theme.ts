// What a theme is (PRD, "Art direction"): a pack of building models and the
// palettes they are tinted from, kept apart from the sim. The renderer asks
// a theme for a model by the building's type and the model number its
// variant picks, and for the colours its id picks. The theme is the only
// place that knows where a model came from: the North American one builds
// every model in code (north-american/), and an authored model could stand
// in for any one of them without the renderer knowing.

import type { ModelArrays, SURFACE } from "./model";

/**
 * The type id a theme files a landmark's models and palette under:
 * `landmark:` and its id in the sim's economy.json (M4-17). A landmark's
 * models are one a stage, so the stage picks the model, as a variant does
 * for an ordinary building.
 */
export function landmarkTypeId(id: string): string {
  return `landmark:${id}`;
}

/** The type id a theme files a bus station's model and palette under (M6-24): `station:` and its kind's id in the sim's economy.json. */
export function stationTypeId(id: string): string {
  return `station:${id}`;
}

/**
 * One bay of a bus station (M6-24): a lane along the road that one bus stands in, nose toward -x and its doors on a
 * platform on the lane's -z side. Metres in the station's model frame, +z at the road.
 */
export interface StationBay {
  /** The middle of a bus standing in it. */
  x: number;
  z: number;
  /** The x of the lanes a bus comes in from the road by and goes out to it by. */
  inX: number;
  outX: number;
  /** Metres a bus comes in and goes out on a slant, each side of those lanes: a bay beside the road leaves no room to turn square to it. */
  slant: number;
}

/** Where buses and people move on a bus station's lot (M6-24), in its model's frame: the model and what is drawn on it agree on it. */
export interface StationYard {
  /** The lot it is laid out for, metres: the model and the yard stretch to a lot together. */
  width: number;
  depth: number;
  /** One for each line the station takes. */
  bays: readonly StationBay[];
  /** Height of its asphalt over the lot's ground. */
  top: number;
  /** The hall's door, which people come from and go to along a marked way straight from the sidewalk. */
  door: { x: number; z: number };
}

/** The colours a building type's buildings are tinted from, as sRGB hex. */
export interface Palette {
  wall: readonly number[];
  roof: readonly number[];
  trim: readonly number[];
  /** The glass tints its windows may take, as indices into the theme's `fixed.glassTints` (M5.5-12). */
  glass: readonly number[];
  /** What its walls and pitched roofs are built of, by weight, and its brick reds (M5.5-12). None for a family without. */
  materials?: PaletteMaterials;
}

/** A wall's materials, in the order render/building-tint.ts numbers them. */
export const WALL_MATERIALS = ["siding", "brick", "stucco"] as const;
/** A pitched roof's materials, in the same way. */
export const ROOF_MATERIALS = ["shingles", "metal"] as const;
export type WallMaterial = (typeof WALL_MATERIALS)[number];
export type RoofMaterial = (typeof ROOF_MATERIALS)[number];

/**
 * The materials a family's walls and pitched roofs are built of, each by its weight, picked per building by a hash
 * of its id (render/building-tint.ts, `materialsFor`), and the brick reds a brick wall takes in place
 * of a wall colour, so a brick house is red at every preset.
 */
export interface PaletteMaterials {
  walls: Readonly<Record<WallMaterial, number>>;
  roofs: Readonly<Record<RoofMaterial, number>>;
  brick: readonly number[];
}

/** The finishes the house and industrial materials draw with at Balanced and High (M5.5-12, render/building-materials.ts). */
export const MATERIAL_FINISHES = ["siding", "brick", "stucco", "shingles", "standingSeam", "metalWall", "metalRoof", "tank", "garageDoor", "rollerDoor"] as const;
export type MaterialFinish = (typeof MATERIAL_FINISHES)[number];

/** How a surface is finished for the physically based materials: roughness, 0 a mirror and 1 fully diffuse, and metalness, 0 to 1. */
export interface Finish {
  roughness: number;
  metalness: number;
}

/** A car's paint: its colour, as sRGB hex, and whether it is metallic. */
export interface CarPaint {
  colour: number;
  metallic: boolean;
}

/** What each face of a bus's model is (M6-14). `band` is painted in its line's colour, and `sign` is its lit destination sign. */
export const BUS_SURFACES = ["band", "body", "glass", "trim", "headLamp", "tailLamp", "wheel", "sign"] as const;
export type BusSurface = (typeof BUS_SURFACES)[number];

/** A bus's model: flat shaded triangles, three floats a corner, along +x with its nose at +x and its doors toward +z, standing on y = 0. */
export interface BusModel {
  positions: number[];
  normals: number[];
  /** One for each corner. */
  surfaces: BusSurface[];
}

/** A theme's bus (M6-14): its size in metres, the paints no line tints, as sRGB hex, and its model. */
export interface BusLook {
  length: number;
  width: number;
  height: number;
  body: number;
  sign: number;
  /** `plain` is the one Low draws, without pillars, doors and round wheels. */
  model(plain: boolean): BusModel;
}

/** What a flat roof is covered in (M5.5-13). */
export type RoofKind = "gravel" | "membrane" | "tar";
export const ROOF_KINDS: readonly RoofKind[] = ["gravel", "membrane", "tar"];

/** One finish a flat roof can take: its kind, its colour as sRGB hex, and how rough and how metal it is. */
export interface RoofFinish extends Finish {
  kind: RoofKind;
  colour: number;
}

export interface Theme {
  /** A name for the debug panel. */
  name: string;
  /** How many models a type has. The sim's variant number picks one of them. Every type has at least one. */
  modelCount(typeId: string): number;
  /**
   * Model `model` of a type for a lot `widthCells` cells along the road and
   * `depthCells` cells deep, built at that size in metres, with the origin
   * at the middle of the lot and the front at +z (model.ts). The renderer
   * builds one for every width a type comes in and stretches it to a lot's
   * depth, so `depthCells` is the type's usual depth, `modelDepth`.
   */
  model(typeId: string, model: number, widthCells: number, depthCells: number): ModelArrays;
  /** The depth in cells a type's models are built at. */
  modelDepth(typeId: string): number;
  palette(typeId: string): Palette;
  /**
   * Colours no building tints. `glass` is the glass of skylights and saw
   * roofs, and `glassTints` the glass of windows, one tint per building by
   * its look (render/building-tint.ts). `sky` is what the glass reflects,
   * lighter towards the top of each pane. `paving`, `hedge`, `lawn`,
   * `asphalt`, `concrete` and `fence` colour the lot ground round a building
   * (M5.5-09), and `bays` the lines between parking bays on its asphalt. `tank` is a tank's painted steel (M5.5-12).
   */
  fixed: { glass: number; glassTints: readonly number[]; sky: number; paving: number; hedge: number; lawn: number; asphalt: number; concrete: number; tank: number; fence: number; bays: number };
  /**
   * What the house and industrial materials draw with at Balanced and High (M5.5-12, render/building-materials.ts):
   * the mortar between bricks, a garage door's paint, a roller door's steel, and each material's finish.
   */
  materials: { mortar: number; garageDoor: number; rollerDoor: number; finishes: Readonly<Record<MaterialFinish, Finish>> };
  /**
   * The colours a row of shops picks from at Balanced and High (M5.5-11, render/facades.ts): its awnings' canvas,
   * its signs and the marks on them, each shop its own by a hash of its building and its place in the row.
   */
  shopfronts: { awnings: readonly number[]; signs: readonly number[]; marks: readonly number[] };
  /**
   * The paints a car picks from, parked or driving (M5.5-10): its colour, as sRGB hex, and whether it is metallic,
   * which the car paint at Balanced and High draws with a flop and a little more metal (render/car-meshes.ts).
   */
  carPaints: readonly CarPaint[];
  /** Where the buses stand and turn on a bus station's lot, by its type id, or null for any other type (M6-24). */
  stationYard(typeId: string): StationYard | null;
  /** The bus every line runs (M6-14). */
  bus: BusLook;
  /** The colours people on the sidewalks (M6-15) and on bikes (M6-16) are dressed and drawn in, as sRGB hex: each takes one of each at random. */
  people: { tops: readonly number[]; bottoms: readonly number[]; shoes: readonly number[]; skins: readonly number[]; hair: readonly number[]; helmets: readonly number[]; bikes: readonly number[] };
  /**
   * Each of the model's surfaces' finish, at a preset with physically based
   * materials (render/materials.ts, M5.5-05). One material draws every
   * building, so a surface's finish is the same on every building.
   */
  surfaces: Readonly<Record<keyof typeof SURFACE, Finish>>;
  /**
   * Flat roofs at Balanced and High (M5.5-13, render/roofs.ts). `finishes` lists every finish a flat roof can take,
   * one entry per colour of each kind. `weights` gives a type's weight for each entry, in the same order, or null for
   * a type whose flat roofs keep their roof tint.
   */
  roofs: { finishes: readonly RoofFinish[]; weights(typeId: string): readonly number[] | null };
  /** The colours a roof kit's units, vents and fans pick from (M5.5-13, render/building-parts.ts), as sRGB hex, and their finish. */
  kits: { colours: readonly number[]; finish: Finish };
}
