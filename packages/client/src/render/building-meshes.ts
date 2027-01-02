// Buildings on screen (issues M2-12 and M2-13): every building in the
// mirror, in one of four forms by how far out the camera is (PRD, "Zoom
// bands"; building-lod.ts):
// - full: one instanced mesh per model, with the building's tint as data on
//   its instance. Only for chunks near the camera in the street band. A
//   chunk that leaves frees its instances.
// - simple: each building's model without its small parts and paving,
//   merged into one mesh per chunk and drawn with the full models' window
//   patterns and colours. Chunks within `BUILDINGS.simpleRadius` in the
//   street and district bands, beyond the full form's reach. A chunk that
//   leaves frees it.
// - box: a plain box per building in its wall and roof colours, one mesh per
//   chunk, in the simple form's vertex format and material. Chunks further
//   out in the street and district bands.
// - flat: a flat block on the ground per building, coloured by its zone and
//   density. The city band, where every chunk is in view, so the blocks of
//   `BUILDINGS.flatGroup` × `flatGroup` chunks share one mesh (issue #133),
//   built again when a building in any of them changes. Each chunk still
//   fades on its own: its vertices carry its slot in the group, and the
//   mesh carries a fade per slot.
// A chunk changing form fades from one to the next, dithered, so nothing
// pops.
//
// A model is one of a type's generator variants at one lot width, built by
// the theme (theme/). The sim's variant number picks the variant and the
// id, map seed and lot centre pick its colours (building-tint.ts), so
// neither depends on this page. A model is built the first time a building
// needs it, since its simplified copy is what the simple form draws. A lot deeper or
// shallower than the model's, or bent on a curve, stretches the model back
// from the road; the shader takes the stretch out of the window pattern, so
// windows keep their rhythm.
//
// Buildings are filed by the 500 m chunk the mirror puts them in. Chunks
// waiting to be read are read nearest the camera first, within a time
// budget per frame, so a snapshot fills in from the camera outward and no
// frame stalls. Reading a chunk for a delta that only added or removed
// buildings places only those buildings: adding one in a full chunk touches
// one instance. A chunk whose roads changed is placed again whole, since its
// lots may have moved. A chunk's merged meshes are built again only when a
// building in it changed, and only once the form is drawn.
//
// The renderer reads the mirror; it never writes it.

import { Fn, If, attribute, cameraViewMatrix, clamp, dot, float, floor, fract, fwidth, max, mix, mod, normalize, positionGeometry, positionLocal, positionWorld, cameraPosition, screenCoordinate, select, smoothstep, sRGBTransferEOTF, step, uniform, varying, vec2, vec3, vec4 } from "three/tsl";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  DynamicDrawUsage,
  Frustum,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  Quaternion,
  Sphere,
  Vector3,
  type Node,
  type Object3D,
} from "three/webgpu";
import { freeMesh } from "./free-mesh";
import { stillGroup } from "./still";
import { BUILDING_TYPES, BUS_STATIONS, CHUNKS_PER_SIDE, CHUNK_SIZE, LANDMARKS, ZONING_BALANCE, type BuildingInfo } from "@city-council/sim";
import { landmarkTypeId, stationTypeId } from "../theme/theme";
import type { ZoomBand } from "../camera/zoom-band";
import { BALCONY_FACE, BAY_ROW_STRIDE, CAR_SPOT, CAR_SPOT_STRIDE, CONTAINER_SPOT_STRIDE, TRAILER_SPOT_STRIDE, DETAIL_SURFACES, baysAlong, FACADE, GROUND_SURFACES, MATERIAL_BASE, MATERIAL_CODES, SHOP_CODES, SMOKE_SPOT_STRIDE, STEP_CODE, SURFACE, detailLast, simplify, type ModelArrays } from "../theme/model";
import type { Theme } from "../theme/theme";
import type { Ray } from "../camera/pick";
import { rayBoxDistance, type PickBox } from "./building-pick";
import { placeLot, type Placement } from "./building-place";
import {
  FLAT_GROUPS_PER_SIDE,
  FLAT_SLOTS,
  chunkDistance,
  draws,
  fadeOf,
  flatGroupOf,
  flatSlotOf,
  flatSlots,
  formFor,
  isNear,
  mergeBoxes,
  massesOf,
  farLookOf,
  MATERIAL_SLOTS,
  type FarLook,
  mergeFlats,
  mergeModels,
  KINDS,
  mergedRise,
  modelExtent,
  setMergedUse,
  useOf,
  vertexStarts,
  FLAT_VERTICES,
  USE_STRIDE,
  BALCONY_USE,
  stepFade,
  type BuildingForm,
  type ChunkFade,
  type Extent,
  type Mass,
  type MergedArrays,
  type MergedItem,
} from "./building-lod";
import { MASK_GRASS, MASK_SIDE, MASK_TREES } from "./road-geometry";
import { BUILDINGS, CELLS, CONSTRUCTION, ROADS } from "./config";
import { MATERIAL_PACKS, STYLES, lookFor, tintFor, type Tint } from "./building-tint";
import { materialLook } from "./building-materials";
import { LONG_AGO, finishedAt, riseNode, rising, scaffoldMaterial, siteGeometry, tickUniform, underConstruction } from "./construction";
import { fakedLight, litMaterial, setSurface, type LitMaterial } from "./materials";
import { facadeLook, shopSeed } from "./facades";
import { facesUp, farRoofLook, flatRoofLook, roofCode } from "./roofs";
import { SHADOW_UNFADED } from "./shadow-cascades";
import { gridLine, tableNoise } from "./noise";
import type { YardSpots } from "./yard-goods";

/** Where the layer reads buildings from: the mirror's copy of state. */
export interface BuildingSource {
  /** Every building whose lot's centre is in the chunk, with its lot's corners. Empty before the first snapshot. */
  buildingsInChunk(chunk: number): BuildingInfo[];
  /** The chunk building `id`'s lot's centre is in, or -1 if there is no such building or lot. */
  buildingChunk(id: number): number;
  /**
   * The stage of a landmark of kind `type` placed on tick `builtAt`, and the
   * tick it last grew on (M4-17, protocol/landmark-stage.ts). Without it a
   * landmark is drawn at its first stage, going up from when it was placed.
   */
  landmarkLook?(type: number, builtAt: number): { stage: number; since: number };
  /**
   * Building `id`'s jobs filled (M5.7-16): its stacks smoke only while
   * someone works there. Without it every stack smokes.
   */
  jobsFilled?(id: number): number;
  /** Truck loads a day building `id`, its lot's middle at (x, z), ships and takes in (protocol/freight.ts), for its trailers and containers. Without it, none. */
  loadsOf?(id: number, x: number, z: number): number;
}

/** What one form draws in the last frame: chunks, buildings and meshes, each mesh one draw call. */
export interface FormStats {
  chunks: number;
  buildings: number;
  meshes: number;
}

/** What the layer reports, for the debug panel and tests. */
export interface BuildingStats {
  /** Buildings the layer knows, in whatever form. */
  buildings: number;
  /** Models built. Each is one instanced mesh while a building near the camera uses it. */
  models: number;
  /** Chunks waiting to be read. */
  pending: number;
  /**
   * Instances written and chunks rebuilt by the last change, counted from
   * when chunks started waiting until none were left, and in all since the
   * layer was made. The writes of a frame that read chunks include the
   * instances its forms wrote, so a building that comes to a chunk with
   * none, written when that chunk is filled, is counted. A chunk is rebuilt when every building in it is placed
   * again, after a snapshot or a change of its roads; a delta that only
   * adds or removes buildings rebuilds none. `lastBuildMs` is the time the
   * last change took, summed over the frames it was spread across.
   */
  lastWrites: number;
  totalWrites: number;
  lastRebuilt: number;
  totalRebuilt: number;
  lastBuildMs: number;
  /** Merged meshes, simple buildings and flat blocks, built in the last frame that built any, and in all. */
  lastMerged: number;
  totalMerged: number;
  /** Bytes of geometry the merged meshes held now, by form: vertices and indices, which the GPU holds a copy of too. */
  mergedBytes: Record<Merged, number>;
  /** What each form drew in the last frame, counting only meshes in the camera's view. */
  forms: Record<BuildingForm, FormStats>;
  /** Chunks fading from one form to another, and chunks waiting for the form they want to be built. */
  fading: number;
  waiting: number;
  /**
   * Buildings under construction the layer knows, and those of them drawing
   * scaffolding: in full, near the camera in the street band. The
   * scaffolding is one instanced mesh, one draw call.
   */
  building: number;
  scaffolds: number;
  /** Buildings re-tinted in place since the layer was made because they came into or out of use (issue M3-17). */
  retints: number;
}

/** One building, as the parts near the camera need it (`partsOf`). */
export interface PartSource {
  id: number;
  /** The middle of its lot at the ground it stands on, and its turn about +y, as its instance's matrix turns its model. */
  x: number;
  y: number;
  z: number;
  angle: number;
  sx: number;
  sz: number;
  roofs: Float32Array | undefined;
  solids: Float32Array | undefined;
  walls: Float32Array | undefined;
  /** Its trim colour, sRGB hex. */
  trim: number;
}

/** Where the camera is, for the layer's frame work. */
export interface BuildingView {
  band: ZoomBand;
  /** Seconds since the last frame, for the fades. */
  seconds: number;
  /** The camera's view, to count what is drawn. Without it every mesh counts. */
  frustum?: Frustum;
  /**
   * The game tick on screen, for buildings under construction (issue 136,
   * construction.ts). Without it every building is drawn finished.
   */
  tick?: number;
}

export interface BuildingLayer {
  /** Every chunk may have changed, as after a snapshot. Rebuilds them all, nearest the camera first. */
  reset(): void;
  /** The roads of these chunks changed: every building in them is placed again. */
  rebuild(chunks: readonly number[]): void;
  /** Buildings came or went in these chunks: only those are written. */
  apply(chunks: readonly number[]): void;
  /**
   * These buildings came, went or changed, in chunks not known yet: the
   * chunks they are drawn in and the ones the mirror puts them in now are
   * brought up to date, as `apply` does, on the next update.
   */
  applyIds(ids: readonly number[]): void;
  /**
   * Called once a frame: reads waiting chunks, nearest the camera at (x, z)
   * first, then moves each chunk towards the form `view` wants for it, all
   * in about `budgetMs`. Without `view`, the street band with no fades.
   */
  update(camera: { x: number; z: number }, budgetMs: number, view?: BuildingView): void;
  /**
   * True when nothing is left to read and every chunk shows the form it
   * wanted at the last update, built from its buildings as they are now,
   * with no fade under way. The forms built ahead for a later zoom do not
   * count.
   */
  idle(): boolean;
  /**
   * How many chunks waiting to be read have their middle within `radius`
   * metres of (x, z), across the ground. The loading screen waits for none
   * round the start view (#327).
   */
  pendingWithin(x: number, z: number, radius: number): number;
  /**
   * The chunks a lot that a building came onto or left since the last call
   * reaches, with the ground round it kept clear of trees. A lot can reach
   * over a chunk line, so the zoning overlay and the decoration redraw these
   * as well as the lot's own chunk.
   */
  takeLotChunks(): number[];
  /**
   * Which cells of chunk `chunk`'s decoration mask (road-geometry.ts,
   * `roadMask`) a drawn building's lot covers, so no tree or tuft of grass
   * stands in a yard or through a roof. Null when no lot reaches the chunk.
   */
  lotMask(chunk: number): Uint8Array | null;
  /**
   * The spots where yard trees may stand on the lots of the buildings drawn
   * in chunk `chunk` (theme/model.ts, `treeSpots`), in the world:
   * `YARD_STRIDE` floats each, the building's id, x, the ground under its
   * lot, z and the most metres a crown may reach. Null when none has any.
   * A building still under construction has none until it stands. Ids are
   * exact as floats up to 2^24, far past the most buildings a city holds.
   * The decoration picks which take a tree (decor.ts, `yardTrees`).
   */
  yardSpots(chunk: number): Float32Array | null;
  /**
   * Where smoke and steam rise from the buildings drawn in chunk `chunk`
   * (theme/model.ts, `smokeSpots`, M5.5-15), in the world:
   * `SMOKE_SPOT_STRIDE` floats each, x, the top's height, z and its
   * `SMOKE_KIND`. None from a building still under construction, or one
   * with no jobs filled (M5.7-16). Null when none has any.
   */
  smokeSpots(chunk: number): Float32Array | null;
  /**
   * The trailer and container spots of the buildings drawn in chunk `chunk` (theme/model.ts, `trailerSpots` and
   * `containerSpots`, M5.7-16), in the world, each with its building's truck loads a day (`loadsOf`):
   * `YARD_TRAILER_STRIDE` and `YARD_STACK_STRIDE` floats each (yard-goods.ts). None for a building still under
   * construction. Null when no building there has a spot.
   */
  yardGoods(chunk: number): YardSpots | null;
  /**
   * The parking of the buildings drawn in chunk `chunk`, in the world (M5.5-10): `cars`, the spots on their drives
   * and in their bays (theme/model.ts, `carSpots` and `bayRows`), `LOT_CAR_STRIDE` floats each (street-props.ts): the building's id,
   * x, the ground under its lot, z, the way a car's nose points and the spot's `CAR_SPOT` kind; and `mouths`, where
   * their drives, lanes and paths meet a road (`driveMouths`), `MOUTH_STRIDE` floats each, the x and z of the mouth's
   * two ends along the lot's edge. A building still under
   * construction has no cars until it stands. Null when no building there has either.
   */
  parking(chunk: number): { cars: Float32Array; mouths: Float32Array } | null;
  /**
   * What the parts near the camera stand on, for the buildings drawn in chunk `chunk` (M5.5-13,
   * building-part-meshes.ts): each one's id, where it stands and how it is turned, its model's stretch, its flat
   * roofs, solids and walls (theme/model.ts), and its trim colour. A building still under construction has none
   * until it stands. Null when the chunk has no building.
   */
  partsOf(chunk: number): PartSource[] | null;
  /**
   * Draws the fences and hedges and the shopfronts of the models near the camera, or leaves them out (`yardDetail` and
   * `shopfronts` in VISUAL_FEATURES, M5.5-09 and M5.5-11, which share one preset): the model's `DETAIL_SURFACES`.
   */
  setYardDetail(on: boolean): void;
  /** The colours building `id` is drawn in, as sRGB hex, or null if it is not drawn. For tests. */
  tintOf(id: number): { wall: number; roof: number; trim: number } | null;
  /** Building `id`'s use as drawn (building-lod.ts, `IN_USE`, `VACANT`, `ABANDONED`), or null if it is not drawn. For tests. */
  useOf(id: number): number | null;
  /** The form chunk `chunk` shows whole, or null. For tests. */
  formOf(chunk: number): BuildingForm | null;
  /**
   * Draws every chunk in `form`, whatever the band and the distance, or with null as the camera says (M5.5-14). For
   * tests: the colour check draws one camera in each form to compare a building's colour across the switches.
   */
  forceForm(form: BuildingForm | null): void;
  /**
   * The building whose drawn box `ray` enters first, no further than
   * `limit` along it, or -1 (issue 116): the bulldozer's pick. The page
   * passes where the ray meets the ground, so a building behind a hill is
   * not picked. A chunk drawn as flat blocks is tested as its blocks, and
   * one not drawn yet is skipped.
   * See building-pick.ts.
   */
  pick(ray: Ray, limit?: number, skip?: (id: number) => boolean): number;
  /** Counts the times a chunk's shown form changed, so a pick made on the old form is known to be stale. */
  formVersion(): number;
  /** The middle of the top of building `id`'s box as drawn, in world metres, or null. Where the bulldozer's price tag stands. */
  topOf(id: number): { x: number; y: number; z: number } | null;
  /**
   * Calls `fn` with the middle of the lot of every building drawn under
   * construction, at the ground (issue M3-19): where the construction layer
   * places its sound.
   */
  forEachRising(fn: (x: number, y: number, z: number) => void): void;
  /**
   * Calls `fn` with the id and the middle of the lot, at the ground, of every
   * building the layer knows in a chunk whose middle is within `radius`
   * metres of (x, z), give or take a chunk (M5-20): what the industry and
   * hum layers hear.
   */
  forEachNear(x: number, z: number, radius: number, fn: (id: number, x: number, y: number, z: number) => void): void;
  stats(): BuildingStats;
  /** Shows or hides every building: the underground view hides them (M5-09). A hidden building is never picked. */
  setVisible(on: boolean): void;
  /**
   * Draws the city band's blocks in their zones' colours, unlit, as while the zoning overlay shows, or in their
   * buildings' own (M5.5-14). Under the overlay a block is the zone its cells would show.
   */
  setZoned(on: boolean): void;
  dispose(): void;
}

/** How far a building's box can reach past the chunk its lot's centre is in, metres: more than the deepest through-lot. */
const PICK_CHUNK_PAD = 150;
/** Lowest and highest a building's box can reach, metres, for the chunk test before the buildings'. */
const PICK_CHUNK_Y = { min: -200, max: 2000 };
/** A flat block's box, in its frame: the blocks lie on the ground. */
const FLAT_PICK_Y = { minY: -1, maxY: 1 };

/** Numbers an instance has in `buildingBuilt`, and which of them is its chunk's fade (`meshFor`). */
const BUILT_STRIDE = 4;
const BUILT_FADE = 3;
/** The same for the scaffolding's `scaffoldBuilt`. */
const SCAFFOLD_BUILT_STRIDE = 3;
const SCAFFOLD_FADE = 2;
/** Instances a model's mesh has room for at first. It doubles when full. */
const FIRST_CAPACITY = 16;
/**
 * Surfaces a model's extent leaves out: its lot ground (M5.5-09), its
 * shopfronts' awnings and signs (M5.5-11), and its steps and docks (M5.5-12).
 * The box form, the scaffolding and picking take the building, not the
 * ground, what stands on it and what hangs over the sidewalk.
 */
const OUTSIDE: readonly number[] = [...GROUND_SURFACES, ...DETAIL_SURFACES];
const CELL = ZONING_BALANCE.cellSize;
const CHUNK_COUNT = CHUNKS_PER_SIDE * CHUNKS_PER_SIDE;
/** Update ranges an attribute may carry in a frame before it is sent whole instead. */
const MAX_RANGES = 32;

/** A colour as one float: r * 65536 + g * 256 + b, exact in a float32. */
function packed(hex: number): number {
  return hex & 0xffffff;
}

/** sRGB bytes packed by `packed`, back as a linear colour. */
function unpack(p: Node<"float">) {
  const c = vec3(floor(p.div(65536)), mod(floor(p.div(256)), 256), mod(p, 256)).div(255);
  return sRGBTransferEOTF(c) as unknown as typeof c;
}

/** An sRGB hex colour as a linear vec3 uniform, as the renderer works in linear light. */
function linear(hex: number) {
  const c = new Color(hex);
  return uniform(new Vector3(c.r, c.g, c.b));
}

/** 1 where u is in [r.x, r.y] and v in [r.z, r.w], else 0. */
function insideRect(u: Node<"float">, v: Node<"float">, r: Node<"vec4">) {
  return step(r.x, u).mul(step(u, r.y)).mul(step(r.z, v)).mul(step(v, r.w));
}
/**
 * 1 where a pixel of a form with fade number `fade` (building-lod.ts,
 * `fadeOf`) is drawn and 0 where it is not, by a dither value fixed to the
 * pixel: a form fading in takes the pixels under its fade, and one fading
 * out the rest, so the two share the screen with no gap and no overlap.
 * Interleaved gradient noise, so the dither has no pattern to see.
 */
function kept(fade: Node<"float">) {
  const d = dither();
  // Fading in keeps d < t and fading out d >= t, so each pixel is drawn by
  // exactly one of the two. A form drawn whole keeps every pixel, also when
  // its fade reaches the fragment a hair under 1: a pixel dropped there
  // shows the lot's grass through the wall.
  const coming = max(step(0.9999, fade), step(fade, d).oneMinus());
  return select(fade.lessThan(1.5), coming, step(fade.sub(2), d));
}

/** The pixel's dither value in [0, 1), fixed to the pixel. */
function dither() {
  return fract(fract(dot(floor(screenCoordinate.xy), vec2(0.06711056, 0.00583715))).mul(52.9829189));
}

/** A pane's place in its window bay, as u0, u1, v0, v1 in the bay, for each of the four window styles. */
type Rects = readonly [readonly number[], readonly number[], readonly number[], readonly number[]];

/**
 * The panes of each `FACADE` in its four styles (issue #137). Windows:
 * square, tall and narrow, wide, and in pairs, drawn on the bay folded in
 * two. Storefronts: tall panes, panes under a band of wall, panes in
 * deeper frames, and all glass. Curtain walls: a grid, bands of wall at
 * each floor, deep fins, and thin frames. Ribbons: deep, tall, narrow and
 * low. Doors have one shape.
 */
const PANES: Record<"windows" | "storefront" | "curtain" | "doors" | "bands", Rects> = {
  windows: [
    [0.27, 0.73, 0.32, 0.8],
    [0.35, 0.65, 0.2, 0.84],
    [0.14, 0.86, 0.36, 0.76],
    [0.2, 0.8, 0.3, 0.8],
  ],
  storefront: [
    [0.05, 0.95, 0.06, 0.78],
    [0.05, 0.95, 0.06, 0.6],
    [0.1, 0.9, 0.06, 0.72],
    [0.04, 0.96, 0.06, 0.82],
  ],
  curtain: [
    [0.05, 0.95, 0.05, 0.95],
    [0.04, 0.96, 0.3, 0.97],
    [0.14, 0.86, 0.02, 0.98],
    [0.03, 0.97, 0.03, 0.97],
  ],
  doors: [
    [0.1, 0.9, 0, 0.82],
    [0.1, 0.9, 0, 0.82],
    [0.1, 0.9, 0, 0.82],
    [0.1, 0.9, 0, 0.82],
  ],
  bands: [
    [0.02, 0.98, 0.34, 0.8],
    [0.02, 0.98, 0.28, 0.86],
    [0.05, 0.95, 0.38, 0.78],
    [0.02, 0.98, 0.3, 0.72],
  ],
};

/** One of four values by `style`, 0 to 3. */
function byStyle(style: Node<"float">, rects: Rects): Node<"vec4"> {
  const [a, b, c, d] = rects.map((r) => vec4(r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 0)) as unknown as [Node<"vec4">, Node<"vec4">, Node<"vec4">, Node<"vec4">];
  return select(style.lessThan(0.5), a, select(style.lessThan(1.5), b, select(style.lessThan(2.5), c, d)));
}

/**
 * A number in [0, 1) from a window's place, by multiplies and fractions
 * alone: a hash through `sin` bands into visible swirls where GPUs round
 * it. Drawn and never stored, so it may still differ a little from one GPU
 * to the next.
 */
function hash2(p: Node<"vec2">) {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const b = a.add(dot(a, a.yzx.add(33.33)));
  return fract(b.x.add(b.y).mul(b.z));
}

/** The glass colours a pattern needs, linear. */
interface GlassColours {
  /** One per seed in turn. */
  tints: Node<"vec3">[];
  sky: Node<"vec3">;
}

function glassColours(theme: Theme): GlassColours {
  const tints = theme.fixed.glassTints.length > 0 ? theme.fixed.glassTints : [theme.fixed.glass];
  return { tints: tints.map(linear), sky: linear(theme.fixed.sky) };
}

/**
 * In the full form's tint, the look, the building's use and its materials
 * share the fourth number: the look plus `LOOK_STRIDE` times the use (issue
 * M3-17) plus `MATERIAL_STRIDE` times its packed materials (building-tint.ts,
 * `packMaterials`, M5.5-12). Whole numbers, exact in a float32.
 */
const LOOK_STRIDE = 32;
/** Past the look and the use, of which there are three (building-lod.ts, `ABANDONED`). */
const MATERIAL_STRIDE = 128;
/**
 * Past the materials: the flat roofs' finish (M5.5-13, roofs.ts, `roofCode`) is `ROOF_CODE_STRIDE` times the roof
 * code. Every packed number stays far below 2^24, so whole in a float32.
 */
const ROOF_CODE_STRIDE = MATERIAL_STRIDE * MATERIAL_PACKS;

/** A tint's fourth number taken apart (`LOOK_STRIDE`, `MATERIAL_STRIDE`, `ROOF_CODE_STRIDE`): whole numbers, read per vertex. */
function lookParts(packed: Node<"float">): { look: Node<"float">; use: Node<"float">; materials: Node<"float">; roof: Node<"float"> } {
  const whole = floor(packed.add(0.5));
  const roof = floor(whole.add(0.5).div(ROOF_CODE_STRIDE));
  const all = whole.sub(roof.mul(ROOF_CODE_STRIDE));
  const materials = floor(all.add(0.5).div(MATERIAL_STRIDE));
  const lookUse = all.sub(materials.mul(MATERIAL_STRIDE));
  const use = floor(lookUse.add(0.5).div(LOOK_STRIDE));
  return { look: lookUse.sub(use.mul(LOOK_STRIDE)), use, materials, roof };
}

/**
 * The shop seed and the materials share the second number of the full form's
 * per-instance varying: the seed plus `SEED_STRIDE` times the materials. More
 * than any shop seed (facades.ts, `shopSeed`, under 32 times 997).
 */
const SEED_STRIDE = 32768;

/** The boards over an abandoned building's windows, linear. */
const boards = linear(BUILDINGS.disuse.boards);

/** How far `colour` dulls for a building in use `use`: 0 for in use, else its grey share, darkening and glass, from `BUILDINGS.disuse`. */
function disuseOf(use: Node<"float">) {
  const { vacant, abandoned } = BUILDINGS.disuse;
  return {
    grey: select(use.lessThan(0.5), 0, select(use.lessThan(1.5), vacant.grey, abandoned.grey)),
    dark: select(use.lessThan(0.5), 1, select(use.lessThan(1.5), vacant.dark, abandoned.dark)),
    glass: select(use.lessThan(0.5), 1, select(use.lessThan(1.5), vacant.glass, abandoned.glass)),
    boarded: use.greaterThan(1.5),
  };
}

/**
 * `colour`, linear, dulled for a building in use `use` (issue M3-17): moved
 * towards its own grey and darkened, so a vacant or abandoned building
 * reads as one whatever tint its id gave it.
 */
function dulled(colour: Node<"vec3">, use: Node<"float">): Node<"vec3"> {
  const d = disuseOf(use);
  const grey = dot(colour, vec3(0.2126, 0.7152, 0.0722));
  return mix(colour, vec3(grey, grey, grey), d.grey).mul(d.dark);
}

/**
 * A wall's colour with its pattern drawn on, and the light its glass
 * reflects: `kind` is the vertex's `FACADE`, `bay` where it is along its
 * face in window bays from one end, a whole number of them to the other
 * end so no window is cut at a corner, `up` how high in floors, `look`
 * the building's look (building-tint.ts, `lookFor`), and `use` whether
 * anyone uses it (building-lod.ts, `IN_USE`): a vacant building is dulled
 * and its glass dimmed, an abandoned one darker with its panes boarded.
 * Loading and garage doors are a darker shade of the wall; every other
 * opening is glass.
 *
 * Glass is drawn so it never reads as asphalt (issue #137): each building's
 * windows take one of the theme's glass tints, each pane a little lighter
 * or darker than the next, lighter again towards its top where it reflects
 * the sky. There are no blinds: a pale blind read as a missing window. The
 * reflection is emitted, not lit, so windows on a wall in shadow still show.
 */
function patterned(base: Node<"vec3">, glass: GlassColours, kind: Node<"float">, bay: Node<"float">, up: Node<"float">, look: Node<"float">, use: Node<"float">, far = false) {
  const disuse = disuseOf(use);
  const colour = dulled(base, use);
  // Whole numbers first: the look reaches the fragment a hair either side
  // of its value, and a floor on it then flips from pixel to pixel.
  const whole = floor(look.add(0.5));
  const seed = floor(whole.add(0.5).div(STYLES));
  const style = whole.sub(seed.mul(STYLES));
  // Paired windows are the window bay folded in two.
  // Paired windows are the window bay folded in two: a cell is half a bay.
  const cellU = select(kind.lessThan(1.5).and(style.greaterThan(2.5)), bay.mul(2), bay);
  const u = fract(cellU);
  const v = fract(up);
  const rect = select(
    kind.lessThan(1.5),
    byStyle(style, PANES.windows),
    select(kind.lessThan(2.5), byStyle(style, PANES.storefront), select(kind.lessThan(3.5), byStyle(style, PANES.curtain), select(kind.lessThan(4.5), byStyle(style, PANES.doors), byStyle(style, PANES.bands)))),
  );
  // Where a window bay or a floor comes to less than a couple of pixels, the
  // panes fade to the share of the wall they cover, so a far facade has no
  // moiré.
  // A city band block stands for walls it has no facade of (M5.5-14): its panes are always the share they cover.
  const blur = far ? float(1) : smoothstep(0.25, 0.6, max(fwidth(cellU), fwidth(up)));
  const cover = rect.y.sub(rect.x).mul(rect.w.sub(rect.z));
  // No panes below a wall's first floor: a box of the box form runs its walls' pattern down over its foundations (issue #507),
  // which a slope can bare. No model's own wall has a floor below zero.
  // Nor on the ground: a car park's bays are painted lines, drawn by the full form's material.
  const pane = select(kind.lessThan(0.5).or(kind.greaterThan(FACADE.bays - 0.5)).or(up.lessThan(0)), 0, mix(insideRect(u, v, rect), cover, blur));
  // Each pane's shade, from where it is and the building's seed.
  const cell = vec2(floor(bay), floor(up)).add(vec2(seed.mul(17.3), seed.mul(5.9)));
  const shade = hash2(cell);
  // How far up the pane, 0 at its sill and 1 at its head.
  const high = clamp(v.sub(rect.z).div(rect.w.sub(rect.z)), 0, 1);
  let tint = glass.tints[0] as Node<"vec3">;
  const pick = seed.sub(floor(seed.add(0.5).div(glass.tints.length)).mul(glass.tints.length));
  for (let k = 1; k < glass.tints.length; k++) tint = select(pick.greaterThan(k - 0.5), glass.tints[k] as Node<"vec3">, tint);
  const lit = tint.mul(shade.mul(BUILDINGS.glass.variation).add(1 - BUILDINGS.glass.variation / 2));
  const reflected = mix(lit, glass.sky, high.mul(high).mul(BUILDINGS.glass.skyMix));
  const door = kind.greaterThan(3.5).and(kind.lessThan(4.5));
  // An abandoned building's panes are boarded (issue M3-17): plywood, each board a little lighter or darker. Not dulled with the walls, so the boards stand out.
  const board = boards.mul(shade.mul(0.3).add(0.7));
  const opening = select(door, colour.mul(0.6), select(disuse.boarded, board, dulled(reflected, use)));
  const glassy = select(door, 0, pane);
  return {
    colour: mix(colour, opening, pane),
    emissive: glass.sky.mul(glassy.mul(high.mul(0.6).add(0.4)).mul(BUILDINGS.glass.reflection).mul(disuse.glass)),
    // How much is glass and how much a door, and the building's seed.
    glassy,
    door: select(door, pane, 0),
    seed,
    // For the facade shaders (facades.ts): where the fragment is in its window cells and floors, the pane's shape,
    // the wall and what Low draws in an opening, and whether its panes are boarded.
    cellU,
    bay,
    rect,
    wall: colour,
    opening,
    boarded: disuse.boarded,
    roomDark: disuse.glass.mul(0.5).add(0.5),
    // A colour dulled as the walls are, for the shopfronts.
    dull: (c: Node<"vec3">) => dulled(c, use),
  };
}

/**
 * A wall's pattern with the facade shaders at Balanced and High (facades.ts): `pattern` from `patterned`,
 * `colour` what Low draws, `finish` the surface's finish with the glass's on its panes, `own` its finish without, `kind` and `up` the
 * vertex's facade, `sign` 1 on a shop's sign board, `building` its shops' seed (facades.ts, `shopSeed`), and `balcony`
 * on the front or back of a box with balconies (theme/model.ts, `balconyOf`, #764). Low's look while the facades are off.
 */
function withFacade(
  theme: Theme,
  pattern: ReturnType<typeof patterned>,
  colour: Node<"vec3">,
  finish: { roughness: Node<"float">; metalness: Node<"float"> },
  own: { roughness: Node<"float">; metalness: Node<"float"> },
  kind: Node<"float">,
  up: Node<"float">,
  sign: Node<"float">,
  building: Node<"float">,
  material: Node<"float">,
  balcony: Node<"float">,
) {
  return facadeLook({
    kind,
    cellU: pattern.cellU,
    bay: pattern.bay,
    balcony,
    up,
    rect: pattern.rect,
    wall: pattern.wall,
    opening: pattern.opening,
    seed: pattern.seed,
    boarded: pattern.boarded,
    roomDark: pattern.roomDark,
    low: { colour, roughness: finish.roughness, metalness: finish.metalness },
    glass: theme.surfaces.glass,
    wallFinish: own,
    building,
    sign,
    shops: theme.shopfronts,
    dull: pattern.dull,
    material,
    doorPaint: {
      garage: linear(theme.materials.garageDoor),
      roller: linear(theme.materials.rollerDoor),
      garageFinish: theme.materials.finishes.garageDoor,
      rollerFinish: theme.materials.finishes.rollerDoor,
    },
  });
}

/**
 * How rough and how metal each surface is (the theme's `surfaces`, M5.5-05),
 * picked by the vertex's `SURFACE`, and the glass's where a wall shows a
 * pane (`glassy`). Lambert at Low leaves both out.
 */
function finishOf(theme: Theme, surface: Node<"float">, glassy: Node<"float">): { roughness: Node<"float">; metalness: Node<"float"> } {
  const pick = (figure: "roughness" | "metalness"): Node<"float"> => {
    let out: Node<"float"> = float(theme.surfaces.wall[figure]);
    for (const name of Object.keys(SURFACE) as (keyof typeof SURFACE)[]) {
      if (name !== "wall") out = select(isSurface(surface, SURFACE[name]), float(theme.surfaces[name][figure]), out);
    }
    return mix(out, float(theme.surfaces.glass[figure]), glassy);
  };
  return { roughness: pick("roughness"), metalness: pick("metalness") };
}

/** 1 where a vertex's surface, a whole number carried as a float, is `code`. */
function isSurface(surface: Node<"float">, code: number): Node<"bool"> {
  return surface.greaterThan(code - 0.5).and(surface.lessThan(code + 0.5));
}

/**
 * `other` where `surface` is not the lot's ground, and the ground's colour
 * where it is (M5.5-09): flat at Low, and at Balanced and High, where the
 * materials are physically based, a lawn mown in stripes with thinner
 * patches, and asphalt and concrete a little patchy, from the vertical
 * slice's lawn (M5.5-02). Only the full form draws the ground.
 */
function groundColour(theme: Theme, surface: Node<"float">, other: Node<"vec3">, lot: Node<"vec2">): Node<"vec3"> {
  const { fixed } = theme;
  const g = BUILDINGS.ground;
  const flat: Node<"vec3"> = select(
    isSurface(surface, SURFACE.paving),
    linear(fixed.paving),
    select(
      isSurface(surface, SURFACE.hedge),
      linear(fixed.hedge),
      select(isSurface(surface, SURFACE.lawn), linear(fixed.lawn), select(isSurface(surface, SURFACE.asphalt), linear(fixed.asphalt), linear(fixed.concrete))),
    ),
  );
  const ground = surface.greaterThan(SURFACE.paving - 0.5).and(surface.lessThan(SURFACE.fence - 0.5));
  return Fn(() => {
    const out = vec3(other).toVar();
    If(surface.greaterThan(SURFACE.fence - 0.5).and(surface.lessThan(SURFACE.fence + 0.5)), () => {
      out.assign(linear(fixed.fence));
    });
    If(ground, () => {
      out.assign(flat);
      // Low draws the ground flat; above it, a uniform's branch, so the noise is not fetched at Low and a switch changes no shader.
      If(fakedLight.lessThan(0.5), () => {
        const wp = positionWorld.xz;
        // Metres a pixel covers: the stripes and the grain fade out before they are under two pixels, so far off they do not shimmer.
        const px = fwidth(wp.x).add(fwidth(wp.y));
        const grainOn = clamp(float(1).sub(px.mul(2 / g.grainMetres)), 0, 1);
        const stripeOn = clamp(float(1).sub(px.mul(2 / g.stripeMetres)), 0, 1);
        const patches = tableNoise(wp.mul(1 / g.patchMetres));
        const fine = tableNoise(wp.mul(1 / g.grainMetres));
        // Mown across the lot, in its own metres, so the stripes run square to the road whichever way the lot turns.
        const stripe = step(0.5, fract(lot.x.div(g.stripeMetres))).sub(0.5).mul(g.stripe).mul(stripeOn);
        const shade = patches.z.sub(0.5).mul(g.patch).add(fine.w.sub(0.5).mul(g.grain).mul(grainOn));
        const lawnShade = stripe.add(patches.x.sub(0.5).mul(g.patch)).add(fine.y.sub(0.5).mul(g.grain).mul(grainOn));
        const hedgeShade = fine.x.sub(0.5).mul(g.grain * 2).mul(grainOn);
        const k = select(isSurface(surface, SURFACE.lawn), lawnShade, select(isSurface(surface, SURFACE.hedge), hedgeShade, shade));
        out.assign(flat.mul(float(1).add(k)));
      });
    });
    return out;
  })();
}

/**
 * The buildings' material: lit like the terrain and the trees, so it takes
 * the preset's sun, fill and shadows (lighting.ts), and each surface's finish. Each surface takes its
 * colour from the instance's tints or the theme, and walls draw their
 * pattern from the vertex's place on the facade (theme/model.ts).
 */
function buildingMaterial(theme: Theme, tick: Node<"float">): LitMaterial {
  const m = litMaterial();
  m.name = "buildings";
  const stored = attribute<"float">("buildingSurface", "float");
  // A shop's awning and sign are trim where the facade shader does not draw them (theme/model.ts, SHOP_CODES).
  const sign = select(isSurface(stored, SHOP_CODES.sign), float(1), float(0));
  // A material's surface is the wall or roof it stands for (theme/model.ts, `MATERIAL_BASE`), and steps and docks are concrete.
  let surface: Node<"float"> = select(isSurface(stored, SHOP_CODES.awning).or(isSurface(stored, SHOP_CODES.sign)), float(SURFACE.trim), stored);
  for (const [code, as] of Object.entries(MATERIAL_BASE)) surface = select(isSurface(stored, Number(code)), float(as), surface);
  surface = select(isSurface(stored, STEP_CODE), float(SURFACE.concrete), surface);
  const storedFacade = attribute<"vec4">("buildingFacade", "vec4");
  // A face's kind, and whether it is the front or back of a box with balconies (theme/model.ts, `BALCONY_FACE`, #764).
  const balcony = floor(storedFacade.w.add(0.5).div(BALCONY_FACE));
  const facade = vec4(storedFacade.xyz, storedFacade.w.sub(balcony.mul(BALCONY_FACE)));
  // The wall, roof and trim colours, packed, and the building's look, use and materials.
  const tint = attribute<"vec4">("buildingTint", "vec4");
  const parts = lookParts(tint.w);
  // When the building was built, how tall its model is above the ground, and where the bottom of its foundations is, for its
  // construction (construction.ts), and its chunk's fade: one attribute of four, so a model's mesh has seven and shares its
  // shaders with every other model's (`meshFor`).
  const built = attribute<"vec4">("buildingBuilt", "vec4");
  // The fade, and the building's shop seed (facades.ts, `shopSeed`) with its materials, share one varying: the shader is at its limit of them.
  const perInstance = varying(vec2(built.w, shopSeed(parts.look, tint.x).add(parts.materials.mul(SEED_STRIDE))));
  const fade = perInstance.x;
  const seedMaterials = floor(perInstance.y.add(0.5));
  const materials = floor(seedMaterials.add(0.5).div(SEED_STRIDE));
  const buildingSeed = seedMaterials.sub(materials.mul(SEED_STRIDE));
  const rise = rising(tick, built.x, built.y, positionGeometry.y.sub(built.z));
  const glass = linear(theme.fixed.glass);
  // Unpacked per vertex: the packed number is exact there, and the same at
  // every vertex of an instance, so the colours reach the fragments whole.
  const wall = varying(unpack(tint.x));
  const roof = varying(unpack(tint.y));
  const trim = varying(unpack(tint.z));
  const stretch = attribute<"vec2">("buildingScale", "vec2");
  // Where the fragment is on its lot, in metres across and back.
  const lot = positionGeometry.xz.mul(stretch);
  // A tank is the theme's painted steel at every preset (M5.5-12).
  const tinted = select(isSurface(stored, MATERIAL_CODES.tank), linear(theme.fixed.tank), select(surface.lessThan(0.5), wall, select(surface.lessThan(1.5), roof, select(surface.lessThan(2.5), trim, glass))));
  const lowColour = groundColour(theme, surface, tinted, lot);
  // The house and industrial materials over it at Balanced and High (building-materials.ts, M5.5-12).
  // Seeded by the look, as the far forms are, which carry no wall colour to make the shop seed of.
  const material = materialLook(theme, { stored, colour: lowColour, materials, seed: parts.look, finish: finishOf(theme, surface, float(0)), sink: rise.sink });
  const colour = material.colour;
  // A whole number of window bays along the face, on the lot as this
  // instance stretches it along the face's axis (theme/model.ts, `baysOn`).
  const span = facade.z.abs().mul(select(facade.z.lessThan(0), stretch.y, stretch.x));
  const bay = facade.x.mul(floor(span.add(0.5)));
  const pattern = patterned(colour, glassColours(theme), facade.w, bay, facade.y, parts.look, parts.use);
  // A car park's bays: a painted line between each bay and the next, the whole number of them its row comes to.
  const bays = linear(theme.fixed.bays);
  const painted = select(isSurface(facade.w, FACADE.bays), gridLine(bay, 1, BUILDINGS.ground.bayLine / 2), float(0));
  // The surface's own finish, its material's where one draws, and the glass's on its panes.
  const own = { roughness: material.roughness, metalness: material.metalness };
  const finish = { roughness: mix(own.roughness, float(theme.surfaces.glass.roughness), pattern.glassy), metalness: mix(own.metalness, float(theme.surfaces.glass.metalness), pattern.glassy) };
  // Walls take the facade shaders at Balanced and High (M5.5-11); every other surface has no facade kind.
  const look = withFacade(theme, pattern, mix(pattern.colour, bays, painted), finish, own, facade.w, facade.y, sign, buildingSeed, material.doors, balcony);
  // Flat roofs in gravel, membrane or tar at Balanced and High (M5.5-13).
  const flatRoof = isSurface(surface, SURFACE.roof).and(facesUp());
  const roofed = flatRoofLook(theme, parts.roof, flatRoof, lot, buildingSeed, trim, look, (c) => dulled(c, parts.use));
  m.colorNode = roofed.colour;
  // The glass's painted sky gives way to the sky's own light where the materials are physically based.
  m.emissiveNode = pattern.emissive.mul(fakedLight);
  setSurface(m, roofed.roughness, roofed.metalness);
  // After the instance's matrix, which turns about y only, so down is down.
  m.positionNode = positionLocal.sub(vec3(0, rise.sink, 0));
  // A mask and not an opacity, so a fading form leaves the pixels the other form takes.
  m.maskNode = kept(fade).greaterThan(0.5).and(rise.keep);
  // Its shadow is the whole form's while it fades: the forms a chunk changes between are the same buildings, so
  // the two shadows over each other during the fade are either one's, and a shadow map need not be drawn again for
  // each step of a fade (#741). The casters' signature leaves the fade out to match (`SHADOW_UNFADED`).
  m.maskShadowNode = rise.keep;
  return m;
}

/** A merged mesh's fade, read from the mesh drawn: each chunk's mesh carries its own in `userData.fade`. */
function objectFade() {
  return uniform(1).onObjectUpdate(({ object }) => {
    const f = (object as Object3D | null)?.userData["fade"];
    return typeof f === "number" ? f : 1;
  });
}

/**
 * A group of flat blocks' fade, per vertex: the fade of the chunk in the
 * vertex's slot, from the fades the mesh drawn carries in `userData.fades`.
 */
function slotFade(slot: Node<"float">): Node<"float"> {
  const at = (k: number) =>
    uniform(1).onObjectUpdate(({ object }) => {
      const f = ((object as Object3D | null)?.userData["fades"] as ArrayLike<number> | undefined)?.[k];
      return typeof f === "number" ? f : 1;
    });
  let f: Node<"float"> = at(FLAT_SLOTS - 1);
  for (let k = FLAT_SLOTS - 2; k >= 0; k--) f = select(slot.lessThan(k + 0.5), at(k), f);
  return f;
}

/**
 * A far vertex's material byte taken apart (building-lod.ts, `MATERIAL_SLOTS`): the material code it stands for, or 0
 * where it is none, and its building's packed materials. `byte` is the normal's fourth number, a signed byte over 127.
 */
function materialOf(byte: Node<"float">): { stored: Node<"float">; materials: Node<"float"> } {
  const whole = floor(byte.mul(127).add(0.5));
  const materials = floor(whole.add(0.5).div(MATERIAL_SLOTS));
  const slot = whole.sub(materials.mul(MATERIAL_SLOTS));
  return { stored: select(slot.greaterThan(0.5), slot.add(9), float(0)), materials };
}

/**
 * The simple form's material: lit as the full models are, each vertex in
 * its surface's colour, with the same window pattern drawn from where it is
 * on its facade (building-lod.ts, `mergeModels`).
 */
function simpleMaterial(theme: Theme, tick: Node<"float"> | null): LitMaterial {
  const m = litMaterial();
  m.name = tick ? "rising simple buildings" : "simple buildings";
  const fill = attribute<"vec4">("mergedColour", "vec4");
  const facade = attribute<"vec2">("mergedFacade", "vec2");
  const colour = sRGBTransferEOTF(fill.rgb) as unknown as typeof fill.rgb;
  // The alpha byte holds the facade's kind and the building's look (building-lod.ts, `mergeModels`).
  const packedKind = floor(fill.a.mul(255).add(0.5));
  const look = floor(packedKind.add(0.5).div(KINDS));
  // The building's use rides on the floors (building-lod.ts, `USE_STRIDE`).
  // And so does whether the face has balconies (building-lod.ts, `BALCONY_USE`, #764).
  const steps = floor(facade.y.add(USE_STRIDE / 2).div(USE_STRIDE));
  const balcony = floor(steps.add(0.5).div(BALCONY_USE));
  const use = steps.sub(balcony.mul(BALCONY_USE));
  const kind = packedKind.sub(look.mul(KINDS));
  const up = facade.y.sub(steps.mul(USE_STRIDE));
  // A chunk with a building under construction (issue 136): each vertex's builtAt, its building's height and its own height in its model.
  const rise = tick ? rising(tick, attribute<"vec3">("mergedRise", "vec3").x, attribute<"vec3">("mergedRise", "vec3").y, attribute<"vec3">("mergedRise", "vec3").z) : null;
  // Its material and its building's materials ride on the normal's fourth byte (building-lod.ts, `MATERIAL_SLOTS`,
  // M5.5-14), so the far forms draw the house, industrial and civic materials the full models do (building-materials.ts).
  const { stored, materials } = materialOf(attribute<"vec4">("normal", "vec4").w);
  const wallFinish = finishOf(theme, float(SURFACE.wall), float(0));
  const material = materialLook(theme, { stored, colour, materials, seed: look, finish: wallFinish, sink: rise ? rise.sink : float(0) });
  const pattern = patterned(material.colour, glassColours(theme), kind, facade.x, up, look, use);
  // The simple form keeps no surface but its materials: a wall's finish, or its material's, and the glass's on its panes.
  const own = { roughness: material.roughness, metalness: material.metalness };
  const finish = { roughness: mix(own.roughness, float(theme.surfaces.glass.roughness), pattern.glassy), metalness: mix(own.metalness, float(theme.surfaces.glass.metalness), pattern.glassy) };
  // The same facade shaders as the full form's (M5.5-11), which fade to Low's pattern as a window shrinks.
  // The far forms have no shopfronts (theme/model.ts, `simplify`).
  const faced = withFacade(theme, pattern, pattern.colour, finish, own, kind, up, float(0), pattern.seed, material.doors, balcony);
  // A flat roof in its finish's colour, as the full form draws it (roofs.ts, M5.5-13): its roof code rides on the
  // facade number, which a roof has no use for (building-lod.ts, `mergeModels`).
  const flatRoof = kind.lessThan(0.5).and(facesUp());
  const roofed = farRoofLook(theme, facade.x, flatRoof, faced, (c) => dulled(c, use));
  m.colorNode = roofed.colour;
  m.emissiveNode = pattern.emissive.mul(fakedLight);
  setSurface(m, roofed.roughness, roofed.metalness);
  const shown = kept(objectFade()).greaterThan(0.5);
  if (!rise) {
    m.maskNode = shown;
    // Its shadow whole while it fades, as the full form's (`buildingMaterial`).
    m.maskShadowNode = float(1).greaterThan(0);
    return m;
  }
  m.positionNode = positionLocal.sub(vec3(0, rise.sink, 0));
  m.maskNode = shown.and(rise.keep);
  m.maskShadowNode = rise.keep;
  return m;
}

/** How much darker the blocks draw at the preset in use (`BUILDINGS.blockShade`). A uniform: a switch changes no shader. */
const blockShade = uniform(1);

/** Sets how much darker the blocks draw, for the preset in use (`BUILDINGS.blockShade`). */
export function setBlockShade(shade: number): void {
  blockShade.value = shade;
}

/** A block's lift, its fade and its rise, shared by both of the flat form's materials. */
function blockShape(m: MeshBasicNodeMaterial | LitMaterial, tick: Node<"float"> | null): void {
  const distance = cameraPosition.distance(positionLocal);
  m.positionNode = positionLocal.add(vec3(0, distance.mul(BUILDINGS.flatLift.perMetre).add(BUILDINGS.flatLift.base), 0));
  const shown = kept(varying(slotFade(attribute<"float">("mergedSlot", "float")))).greaterThan(0.5);
  // A block has no height to rise by: one under construction dithers in over the stage its building rises in.
  m.maskNode = tick ? shown.and(dither().lessThan(varying(riseNode(tick, attribute<"vec3">("mergedRise", "vec3").x)).sub(1e-4))) : shown;
  m.polygonOffset = true;
  m.polygonOffsetFactor = -1;
  m.polygonOffsetUnits = -1;
}

/**
 * The flat form's material while the zoning overlay shows: unlit like the
 * overlay, so a block's colour is its zone's in the legend at every preset,
 * and lifted in the shader as the overlay's cells are, a little higher so a
 * block lies over them.
 */
function zoneBlockMaterial(tick: Node<"float"> | null): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = tick ? "rising zoned building blocks" : "zoned building blocks";
  const fill = attribute<"vec4">("mergedColour", "vec4");
  // The alpha byte is the building's use (building-lod.ts, `mergeFlats`).
  m.colorNode = vec4(dulled(sRGBTransferEOTF(fill.rgb) as unknown as Node<"vec3">, floor(fill.a.mul(255).add(0.5))), 1);
  blockShape(m, tick);
  return m;
}

/**
 * The flat form's material (M5.5-14): a block in its building's own colours, lit as the far forms are, so a building
 * keeps its colour as the camera pulls back into the city band. A block is the mean of what the box it stands for
 * shows from there (building-lod.ts, `mergeFlats`): its walls, their windows and their material at the share they
 * cover, and its roof in its material or its flat roof's finish, mixed by how much of it a camera at the opening
 * pitch sees. It is lit as that mix faces: up for its roof's share, towards the camera for its walls'.
 */
function blockMaterial(theme: Theme, tick: Node<"float"> | null): LitMaterial {
  const m = litMaterial();
  m.name = tick ? "rising building blocks" : "building blocks";
  const fill = attribute<"vec4">("mergedColour", "vec4");
  const use = floor(fill.a.mul(255).add(0.5));
  const wallIn = attribute<"vec4">("blockWall", "vec4");
  const roofIn = attribute<"vec4">("blockRoof", "vec4");
  const mixIn = attribute<"vec4">("blockMix", "vec4");
  const wallByte = floor(wallIn.a.mul(255).add(0.5));
  const wallSlot = floor(wallByte.add(0.5).div(KINDS));
  const kind = wallByte.sub(wallSlot.mul(KINDS));
  const roofByte = floor(roofIn.a.mul(255).add(0.5));
  const roofCodeOf = floor(roofByte.add(0.5).div(MATERIAL_SLOTS));
  const roofSlot = roofByte.sub(roofCodeOf.mul(MATERIAL_SLOTS));
  const share = mixIn.x;
  const look = floor(mixIn.y.mul(255).add(0.5));
  const materials = floor(mixIn.z.mul(255).add(0.5));
  const slotCode = (slot: Node<"float">) => select(slot.greaterThan(0.5), slot.add(9), float(0));
  const wallFinish = finishOf(theme, float(SURFACE.wall), float(0));
  const roofFinish = finishOf(theme, float(SURFACE.roof), float(0));
  const at = (c: Node<"vec4">) => sRGBTransferEOTF(c.rgb) as unknown as Node<"vec3">;
  const wallMaterial = materialLook(theme, { stored: slotCode(wallSlot), colour: at(wallIn), materials, seed: look, finish: wallFinish, sink: float(0), far: true });
  const roofMaterial = materialLook(theme, { stored: slotCode(roofSlot), colour: at(roofIn), materials, seed: look, finish: roofFinish, sink: float(0), far: true });
  // A wall at the share of it its panes cover, half way up a floor, a bay along.
  const pattern = patterned(wallMaterial.colour, glassColours(theme), kind, float(0.5), float(1.5), look, use, true);
  const wallRough = mix(wallMaterial.roughness, float(theme.surfaces.glass.roughness), pattern.glassy);
  const wallMetal = mix(wallMaterial.metalness, float(theme.surfaces.glass.metalness), pattern.glassy);
  const roof = farRoofLook(theme, roofCodeOf, roofCodeOf.greaterThan(0.5), { colour: dulled(roofMaterial.colour, use), roughness: roofMaterial.roughness, metalness: roofMaterial.metalness }, (c) => dulled(c, use));
  m.colorNode = mix(pattern.colour.mul(BUILDINGS.blockWallLight), roof.colour, share).mul(blockShade);
  m.emissiveNode = pattern.emissive.mul(float(1).sub(share)).mul(fakedLight);
  // Fully diffuse: a block's one normal cannot reflect what a box's walls and roof each reflect, and its glass facing
  // part way up caught the sky the box's walls, facing across, do not.
  void wallRough;
  void wallMetal;
  setSurface(m, 1, 0);
  // Facing up for its roof and towards the camera across the ground for its walls, in view space.
  const toCamera = cameraPosition.sub(positionWorld);
  const across = normalize(vec3(toCamera.x, 0, toCamera.z).add(vec3(0, 0, 1e-5)));
  const facing = normalize(mix(across, vec3(0, 1, 0), share));
  m.normalNode = cameraViewMatrix.mul(vec4(facing, 0)).xyz.normalize();
  blockShape(m, tick);
  return m;
}

/** A model's geometry, its simplified copy and its extent, and the instanced mesh drawing the buildings near the camera that use it. */
interface Model {
  key: string;
  arrays: ModelArrays;
  simple: ModelArrays;
  extent: Extent;
  /**
   * How many of `arrays.indices` come before its fences and hedges, which
   * `detailLast` put at the end: Low draws only these (M5.5-09).
   */
  solid: number;
  /**
   * The model's highest point, its fences and hedges included. A building
   * rising out of the ground sinks by this, so nothing of its lot shows
   * before the building comes up.
   */
  top: number;
  /** The boxes the box form draws for it, from its simplified model without its lot ground (building-lod.ts, `massesOf`). */
  masses: readonly Mass[];
  /** What it shows from afar, for its block in the city band (building-lod.ts, `farLookOf`). */
  far: FarLook;
  /** Null while no building near the camera uses the model. */
  mesh: InstancedMesh | null;
  tints: InstancedBufferAttribute | null;
  scales: InstancedBufferAttribute | null;
  builts: InstancedBufferAttribute | null;
  /** The building drawn by each instance. */
  ids: Int32Array;
  count: number;
}

/** The scaffolding of the buildings under construction drawn in full: one instanced mesh, and the building each instance stands round. */
interface Scaffolds {
  mesh: InstancedMesh;
  sizes: InstancedBufferAttribute;
  builts: InstancedBufferAttribute;
  ids: Int32Array;
  count: number;
}

/** A building the layer knows. */
interface Placed {
  id: number;
  model: Model;
  /** Its instance in `model`'s mesh, or -1 while its chunk is not drawn in full. */
  slot: number;
  chunk: number;
  /** What the building is: its model and the row fields that decide where and how it is drawn. */
  sig: string;
  /** Chunks its lot, and the ground round it kept clear of trees, reach. */
  lotChunks: number[];
  /** Its lot's corners, as the mirror gave them. */
  corners: number[];
  tint: Tint;
  /** Its look: the shape of its windows and the shade of its glass. */
  look: number;
  /** Its flat roofs' finish (roofs.ts, `roofCode`). */
  roof: number;
  place: Placement;
  /** The model's stretch along the road and back from it. */
  sx: number;
  sz: number;
  /** Its zone and density's colour, for the flat form. */
  flat: number;
  /** The tick the sim built it on. */
  builtAt: number;
  /** Its instance in the scaffolding's mesh, or -1. */
  scaffold: number;
  /** Whether anyone uses it (building-lod.ts, `IN_USE`, `VACANT`, `ABANDONED`), as drawn. */
  use: number;
}

/** A chunk's forms. */
interface Chunk {
  ids: Set<number>;
  fade: ChunkFade;
  /** Whether it is held within the full form's reach, and within the simple form's. */
  near: boolean;
  mid: boolean;
  /** Whether every building in it has an instance. */
  full: boolean;
  /** The fade number its instances were last written with. */
  fullFade: number;
  /** Each form merged per chunk: its mesh, whether it has been built, and whether a building changed since. */
  mesh: Record<PerChunk, Mesh | null>;
  built: Record<PerChunk, boolean>;
  stale: Record<PerChunk, boolean>;
  /**
   * For a merged mesh built with a building under construction in it, the
   * tick the last of them finishes on, else 0. The mesh is built again then,
   * without the construction attribute.
   */
  rising: Record<PerChunk, number>;
  /** The group its flat blocks are drawn in, and its slot there. */
  group: FlatGroup;
  slot: number;
}

/**
 * The flat blocks of a group of chunks, in one mesh: as a chunk's merged
 * forms, whether it has been built, whether a building in any of its
 * chunks changed since, and the tick its last building under construction
 * finishes on. `fades` is each slot's fade, which the material reads.
 */
interface FlatGroup {
  id: number;
  chunks: Set<number>;
  mesh: Mesh | null;
  built: boolean;
  stale: boolean;
  rising: number;
  fades: Float32Array;
}

/** The merged forms, and those merged per chunk. Flat blocks are merged per group of chunks. */
type Merged = "simple" | "box" | "flat";
type PerChunk = "simple" | "box";
const MERGED: readonly Merged[] = ["simple", "box", "flat"];
const PER_CHUNK: readonly PerChunk[] = ["simple", "box"];
const MERGED_NAMES: Record<Merged, string> = { simple: "simple buildings", box: "building boxes", flat: "building blocks" };

function sameCorners(a: readonly number[], b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

/** Whether (x, z) is inside the convex quadrilateral `q`, corners in order either way round. */
function inQuad(q: readonly number[], x: number, z: number): boolean {
  let sign = 0;
  for (let k = 0; k < 4; k++) {
    const ax = q[k * 2] ?? 0;
    const az = q[k * 2 + 1] ?? 0;
    const bx = q[((k + 1) % 4) * 2] ?? 0;
    const bz = q[((k + 1) % 4) * 2 + 1] ?? 0;
    const cross = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    if (cross === 0) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function chunkOf(x: number, z: number): number {
  const ci = Math.min(CHUNKS_PER_SIDE - 1, Math.max(0, Math.floor(x / CHUNK_SIZE)));
  const cj = Math.min(CHUNKS_PER_SIDE - 1, Math.max(0, Math.floor(z / CHUNK_SIZE)));
  return cj * CHUNKS_PER_SIDE + ci;
}

/** The chunks a lot reaches, with the ground round it kept clear of trees. */
function cornerChunks(corners: ArrayLike<number>): number[] {
  // Every chunk under the lot's box, widened by the trees' reach, so a turned lot or one over a chunk's corner misses none.
  const reach = treeReach();
  let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let k = 0; k < 4; k++) {
    const x = corners[k * 2] ?? 0;
    const z = corners[k * 2 + 1] ?? 0;
    [minX, maxX, minZ, maxZ] = [Math.min(minX, x), Math.max(maxX, x), Math.min(minZ, z), Math.max(maxZ, z)];
  }
  const a = chunkOf(minX - reach, minZ - reach);
  const b = chunkOf(maxX + reach, maxZ + reach);
  const out: number[] = [];
  for (let cj = Math.floor(a / CHUNKS_PER_SIDE); cj <= Math.floor(b / CHUNKS_PER_SIDE); cj++) {
    for (let ci = a % CHUNKS_PER_SIDE; ci <= b % CHUNKS_PER_SIDE; ci++) out.push(cj * CHUNKS_PER_SIDE + ci);
  }
  return out;
}

/** Metres round a lot whose decoration mask cells are kept clear of trees: the clearance, and half a cell's diagonal, as a cell is clear when any point of it could be within the clearance. */
function treeReach(): number {
  return BUILDINGS.treeClearance + (ROADS.maskCell * Math.SQRT2) / 2;
}

/** The square of the distance from (x, z) to the edges of the quadrilateral `q`. */
function edgeDistance2(q: readonly number[], x: number, z: number): number {
  let best = Infinity;
  for (let k = 0; k < 4; k++) {
    const ax = q[k * 2] ?? 0;
    const az = q[k * 2 + 1] ?? 0;
    const ex = (q[((k + 1) % 4) * 2] ?? 0) - ax;
    const ez = (q[((k + 1) % 4) * 2 + 1] ?? 0) - az;
    const len2 = ex * ex + ez * ez;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / len2)) : 0;
    const dx = x - ax - ex * t;
    const dz = z - az - ez * t;
    best = Math.min(best, dx * dx + dz * dz);
  }
  return best;
}

/** The theme's key for a building's models and palette: its type's id, for a landmark `landmark:` and its kind's id (M4-17), and for a bus station `station:` and its kind's (M6-24). */
export function typeIdOf(info: Pick<BuildingInfo, "type" | "landmark" | "station">): string {
  if (info.station) return stationTypeId(BUS_STATIONS[info.type]?.id ?? "");
  if (info.landmark) return landmarkTypeId(LANDMARKS[info.type]?.id ?? "");
  return BUILDING_TYPES[info.type]?.id ?? "";
}

/** The flat form's colour for a building: its zone's at its density, as the overlay draws them, or the landmarks' own (M4-17) or the bus stations' (M6-24). */
function flatColour(info: Pick<BuildingInfo, "type" | "landmark" | "station">): number {
  if (info.station) return BUILDINGS.stationFlat;
  if (info.landmark) return BUILDINGS.landmarkFlat;
  const t = BUILDING_TYPES[info.type];
  const shades = t ? CELLS.zones[t.zone] : undefined;
  return shades?.[(t?.density ?? 1) - 1] ?? CELLS.unzoned;
}

function zeroStats(): Record<BuildingForm, FormStats> {
  return { full: { chunks: 0, buildings: 0, meshes: 0 }, simple: { chunks: 0, buildings: 0, meshes: 0 }, box: { chunks: 0, buildings: 0, meshes: 0 }, flat: { chunks: 0, buildings: 0, meshes: 0 } };
}

export function createBuildingLayer(parent: Object3D, source: BuildingSource, theme: Theme, height: (x: number, z: number) => number, seed = 0): BuildingLayer {
  const root = stillGroup();
  root.name = "buildings";
  parent.add(root);
  /** The game tick on screen, and the uniform the construction shaders read it from (construction.ts). */
  const tick = tickUniform();
  let now = tick.value;
  const material = buildingMaterial(theme, tick);
  const simples = simpleMaterial(theme, null);
  const risingSimples = simpleMaterial(theme, tick);
  const flats = blockMaterial(theme, null);
  const risingFlats = blockMaterial(theme, tick);
  const zonedFlats = zoneBlockMaterial(null);
  const risingZonedFlats = zoneBlockMaterial(tick);
  /** Whether the blocks show their zones' colours, as while the zoning overlay shows (`setZoned`). */
  let zoned = false;
  const flatMaterialFor = (rising: boolean) => (zoned ? (rising ? risingZonedFlats : zonedFlats) : rising ? risingFlats : flats);
  const scaffolding = scaffoldMaterial(tick, kept);
  const models = new Map<string, Model>();
  /** Whether the models near the camera draw their fences and hedges (`yardDetail`). */
  let yardDetail = false;
  const placed = new Map<number, Placed>();
  /** Drawn buildings by the chunks their lots' corners are in. */
  const byLotChunk = new Map<number, Set<number>>();
  /** Each chunk's decoration mask as `lotMask` last made it, until a lot comes into the chunk or leaves it. The decoration asks twice per change. */
  const lotMasks = new Map<number, Uint8Array | null>();
  const chunks = new Map<number, Chunk>();
  const groups = new Map<number, FlatGroup>();
  /** Chunks waiting, and whether each is to be rebuilt or only brought up to date. */
  const dirty = new Map<number, "rebuild" | "apply">();
  let lotChunks = new Set<number>();
  /** Buildings whose chunks are to be found at the next update. */
  let pendingIds = new Set<number>();
  let stats: BuildingStats = {
    buildings: 0,
    models: 0,
    pending: 0,
    lastWrites: 0,
    totalWrites: 0,
    lastRebuilt: 0,
    totalRebuilt: 0,
    lastBuildMs: 0,
    lastMerged: 0,
    totalMerged: 0,
    mergedBytes: { simple: 0, box: 0, flat: 0 },
    forms: zeroStats(),
    fading: 0,
    waiting: 0,
    building: 0,
    scaffolds: 0,
    retints: 0,
  };
  /** Buildings under construction, checked each frame until they finish. Every building drawing scaffolding is one. */
  const young = new Set<Placed>();
  /** Instances written since the layer was made, and by the reads since chunks started waiting. */
  let writes = 0;
  let batchWrites = 0;
  let batchRebuilt = 0;
  let batchMs = 0;
  let merged = 0;
  let formChanges = 0;
  /** The form every chunk takes for a test, or null (`forceForm`). */
  let forced: BuildingForm | null = null;
  /** Buildings re-tinted in place for a change of use since the layer was made (issue M3-17). */
  let retints = 0;
  /** One box reused for every test, so a pick allocates nothing per building. */
  const probe: PickBox = { extent: { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 }, x: 0, y: 0, z: 0, angle: 0, sx: 1, sz: 1 };
  const mergedBytes: Record<Merged, number> = { simple: 0, box: 0, flat: 0 };

  // Stand-ins drawn from the first frame: a single triangle of each
  // material, scaled to nothing. Every model shares one material and its
  // attributes, and every merged chunk one of the other two, so the shaders
  // all buildings need are compiled with the first frame, and again by the
  // lighting before a switch to shadows (lighting.ts), not on the frame the
  // first building or merged chunk arrives.
  const warmArrays: ModelArrays = {
    positions: new Float32Array(9),
    normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0),
    surfaces: new Float32Array(3),
    facades: new Float32Array(12),
    indices: Uint16Array.of(0, 1, 2),
  };
  const warm = meshFor("warm-up", warmArrays, 1);
  warm.mesh.setMatrixAt(0, new Matrix4().makeScale(0, 0, 0));
  warm.mesh.count = 1;
  root.add(warm.mesh);
  const warmMerged: MergedArrays = {
    positions: new Float32Array(9),
    normals: Int8Array.of(0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0, 0),
    colours: new Uint8Array(12),
    facades: new Float32Array(6),
    indices: Uint16Array.of(0, 1, 2),
    centre: [0, 0, 0],
    radius: 0,
  };
  const warmSimple = mergedMesh("warm-up simple buildings", warmMerged, "simple");
  const warmSlots = new Float32Array(3);
  const warmBlocks = new Uint8Array(36);
  const warmFlat = mergedMesh("warm-up blocks", { ...warmMerged, normals: null, facades: null, slots: warmSlots, blocks: warmBlocks }, "flat");
  const warmRise = new Float32Array(9);
  const warmRisingSimple = mergedMesh("warm-up rising simple buildings", { ...warmMerged, rise: warmRise }, "simple");
  const warmRisingFlat = mergedMesh("warm-up rising blocks", { ...warmMerged, normals: null, facades: null, rise: warmRise, slots: warmSlots, blocks: warmBlocks }, "flat");
  const warmScaffold = scaffoldMeshFor(1);
  warmScaffold.mesh.name = "warm-up scaffolding";
  warmScaffold.mesh.setMatrixAt(0, new Matrix4().makeScale(0, 0, 0));
  warmScaffold.mesh.count = 1;
  root.add(warmScaffold.mesh);
  for (const m of [warmSimple, warmFlat, warmRisingSimple, warmRisingFlat]) {
    m.frustumCulled = false;
    root.add(m);
  }

  const matrix = new Matrix4();
  const position = new Vector3();
  const turn = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const size = new Vector3();
  const sphere = new Sphere();

  function geometryFor(arrays: ModelArrays, tints: InstancedBufferAttribute, scales: InstancedBufferAttribute, builts: InstancedBufferAttribute): BufferGeometry {
    // Attributes of its own around the model's arrays, so disposing an
    // outgrown mesh's geometry frees nothing a newer one uses.
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(arrays.positions, 3));
    g.setAttribute("normal", new BufferAttribute(arrays.normals, 3));
    g.setAttribute("buildingSurface", new BufferAttribute(arrays.surfaces, 1));
    g.setAttribute("buildingFacade", new BufferAttribute(arrays.facades, 4));
    g.setAttribute("buildingTint", tints);
    g.setAttribute("buildingScale", scales);
    g.setAttribute("buildingBuilt", builts);
    g.setIndex(new BufferAttribute(arrays.indices, 1));
    return g;
  }

  /**
   * A model's mesh with room for `capacity` buildings. Its geometry carries seven attributes, and the instances'
   * matrices make eight vertex buffers, the most three.js binds per mesh from one shader build shared by every mesh of
   * the material (its `canReferenceInstanceData`). With an eighth attribute each model's mesh built the
   * material's nodes again for itself, and again for each shadow cascade, the first time it was drawn: about 60 ms a
   * model, and a street band coming into view holds two hundred models, so a zoom into it stood still for seconds.
   * So a building's fade rides in the fourth number of `buildingBuilt`.
   */
  function meshFor(key: string, arrays: ModelArrays, capacity: number): { mesh: InstancedMesh; tints: InstancedBufferAttribute; scales: InstancedBufferAttribute; builts: InstancedBufferAttribute } {
    const tints = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage);
    const scales = new InstancedBufferAttribute(new Float32Array(capacity * 2), 2).setUsage(DynamicDrawUsage);
    // Built long ago, and drawn whole.
    const builts = new InstancedBufferAttribute(new Float32Array(capacity * BUILT_STRIDE).fill(LONG_AGO), BUILT_STRIDE).setUsage(DynamicDrawUsage);
    for (let k = 0; k < capacity; k++) builts.array[k * BUILT_STRIDE + BUILT_FADE] = 1;
    const mesh = new InstancedMesh(geometryFor(arrays, tints, scales, builts), material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.name = `buildings ${key}`;
    mesh.count = 0;
    mesh.castShadow = true;
    // The fade's attribute: every other number in it is written with the instance's matrix and tints, which the shadow's signature does see.
    mesh.userData[SHADOW_UNFADED] = ["buildingBuilt"];
    mesh.receiveShadow = true;
    // The instances spread over the chunks near the camera: one bounding sphere would cull little.
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return { mesh, tints, scales, builts };
  }

  /** The scaffolding's mesh, with room for `capacity` buildings: one instance of the four walls each (construction.ts). */
  function scaffoldMeshFor(capacity: number): Scaffolds {
    const g = siteGeometry();
    const sizes = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage);
    // When each was built, its ground over the box's bottom, and its chunk's fade, in one attribute, as a model's mesh carries them (`meshFor`).
    const builts = new InstancedBufferAttribute(new Float32Array(capacity * SCAFFOLD_BUILT_STRIDE).fill(LONG_AGO), SCAFFOLD_BUILT_STRIDE).setUsage(DynamicDrawUsage);
    for (let k = 0; k < capacity; k++) builts.array[k * SCAFFOLD_BUILT_STRIDE + SCAFFOLD_FADE] = 1;
    g.setAttribute("scaffoldSize", sizes);
    g.setAttribute("scaffoldBuilt", builts);
    const mesh = new InstancedMesh(g, scaffolding, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.name = "scaffolding";
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.userData[SHADOW_UNFADED] = ["scaffoldBuilt"];
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return { mesh, sizes, builts, ids: new Int32Array(capacity).fill(-1), count: 0 };
  }

  function mergedMesh(name: string, a: MergedArrays & { rise?: Float32Array | null; slots?: Float32Array }, form: Merged): Mesh {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(a.positions, 3));
    if (a.normals) g.setAttribute("normal", new BufferAttribute(a.normals, 4, true));
    g.setAttribute("mergedColour", new BufferAttribute(a.colours, 4, true));
    if (a.facades) g.setAttribute("mergedFacade", new BufferAttribute(a.facades, 2));
    if (a.rise) g.setAttribute("mergedRise", new BufferAttribute(a.rise, 3));
    if (a.slots) g.setAttribute("mergedSlot", new BufferAttribute(a.slots, 1));
    if (a.blocks) {
      // A block's look, twelve bytes a vertex (building-lod.ts, `mergeFlats`).
      const look = new InterleavedBuffer(a.blocks, 12);
      g.setAttribute("blockWall", new InterleavedBufferAttribute(look, 4, 0, true));
      g.setAttribute("blockRoof", new InterleavedBufferAttribute(look, 4, 4, true));
      g.setAttribute("blockMix", new InterleavedBufferAttribute(look, 4, 8, true));
    }
    g.setIndex(new BufferAttribute(a.indices, 1));
    // The flat form is lifted in the shader: the sphere allows for it.
    g.boundingSphere = new Sphere(new Vector3(...a.centre), a.radius + (form === "flat" ? 40 : 0));
    // Simple buildings and boxes share one vertex format and one material.
    // A chunk with a building under construction draws with the rising materials until the last of them is finished.
    const mesh = new Mesh(g, form === "flat" ? flatMaterialFor(!!a.rise) : a.rise ? risingSimples : simples);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.userData["fade"] = 1;
    if (form !== "flat") {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData[SHADOW_UNFADED] = [];
    } else {
      // Nothing in the city band casts a shadow. Over the cells, which draw at 1.5, and under the roads at 2.
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 1.6;
    }
    return mesh;
  }

  /**
   * The model number a building draws and the tick it goes up from: its
   * variant's model and the tick it was built, or for a landmark its
   * stage's model and when it last grew (M4-17). A bus station grows no stages.
   */
  function lookOf(info: BuildingInfo): { model: number; builtAt: number } {
    if (!info.landmark || info.station) return { model: info.variant % theme.modelCount(typeIdOf(info)), builtAt: info.builtAt };
    const look = source.landmarkLook?.(info.type, info.builtAt) ?? { stage: 1, since: info.builtAt };
    return { model: Math.max(0, Math.min(theme.modelCount(typeIdOf(info)) - 1, look.stage - 1)), builtAt: look.since };
  }

  function modelFor(info: BuildingInfo, model: number): Model {
    const typeId = typeIdOf(info);
    const key = `${typeId}/${model}/${info.width}`;
    let m = models.get(key);
    if (m) return m;
    const { model: arrays, solid } = detailLast(theme.model(typeId, model, info.width, theme.modelDepth(typeId)));
    const simple = simplify(arrays, BUILDINGS.simplify);
    const top = modelExtent(arrays.positions, arrays.surfaces, GROUND_SURFACES.filter((g) => !DETAIL_SURFACES.includes(g))).maxY;
    const extent = modelExtent(arrays.positions, arrays.surfaces, OUTSIDE);
    m = { key, arrays, solid, simple, extent, masses: massesOf(simple, OUTSIDE, BUILDINGS.boxes), far: farLookOf(simple, extent), top, mesh: null, tints: null, scales: null, builts: null, ids: new Int32Array(0), count: 0 };
    models.set(key, m);
    return m;
  }

  /** Makes a model's mesh, or doubles its room for instances: a new mesh with the old one's instances copied over. */
  function grow(m: Model): void {
    const capacity = Math.max(FIRST_CAPACITY, m.ids.length * 2);
    const next = meshFor(m.key, m.arrays, capacity);
    const ids = new Int32Array(capacity).fill(-1);
    if (m.mesh && m.tints && m.scales && m.builts) {
      next.mesh.instanceMatrix.array.set(m.mesh.instanceMatrix.array);
      next.tints.array.set(m.tints.array);
      next.scales.array.set(m.scales.array);
      next.builts.array.set(m.builts.array);
      ids.set(m.ids);
      m.mesh.removeFromParent();
      m.mesh.geometry.dispose();
      m.mesh.dispose();
    }
    next.mesh.count = m.count;
    next.mesh.geometry.setDrawRange(0, yardDetail ? Infinity : m.solid);
    root.add(next.mesh);
    m.mesh = next.mesh;
    m.tints = next.tints;
    m.scales = next.scales;
    m.builts = next.builts;
    m.ids = ids;
  }

  /** Frees a model's mesh once no building near the camera uses it. The model's arrays are kept. */
  function shrink(m: Model): void {
    if (m.count > 0 || !m.mesh) return;
    m.mesh.removeFromParent();
    m.mesh.geometry.dispose();
    m.mesh.dispose();
    m.mesh = null;
    m.tints = null;
    m.scales = null;
    m.builts = null;
    m.ids = new Int32Array(0);
  }

  /**
   * Attributes sent whole this frame. Each update range is one upload, so
   * an attribute with more than `MAX_RANGES` of them in a frame, as when a
   * chunk is drawn in full or fades, goes up in one.
   */
  const whole = new Set<BufferAttribute>();
  function dirtyRange(a: BufferAttribute, start: number, count: number): void {
    a.needsUpdate = true;
    if (whole.has(a)) return;
    if (a.updateRanges.length >= MAX_RANGES) {
      a.clearUpdateRanges();
      whole.add(a);
      return;
    }
    a.addUpdateRange(start, count);
  }

  function touched(m: Model, slot: number): void {
    if (!m.mesh || !m.tints || !m.scales || !m.builts) return;
    dirtyRange(m.mesh.instanceMatrix, slot * 16, 16);
    dirtyRange(m.tints, slot * 4, 4);
    dirtyRange(m.scales, slot * 2, 2);
    dirtyRange(m.builts, slot * BUILT_STRIDE, BUILT_STRIDE);
    writes++;
  }

  function write(p: Placed): void {
    const m = p.model;
    if (!m.mesh || !m.tints || !m.scales || !m.builts || p.slot < 0) return;
    position.set(p.place.x, p.place.y, p.place.z);
    turn.setFromAxisAngle(up, p.place.angle);
    size.set(p.sx, 1, p.sz);
    matrix.compose(position, turn, size);
    m.mesh.setMatrixAt(p.slot, matrix);
    m.tints.setXYZW(p.slot, packed(p.tint.wall), packed(p.tint.roof), packed(p.tint.trim), p.look + LOOK_STRIDE * p.use + MATERIAL_STRIDE * p.tint.material + ROOF_CODE_STRIDE * p.roof);
    m.scales.setXY(p.slot, p.sx, p.sz);
    m.builts.setXYZW(p.slot, p.builtAt, m.top, m.extent.minY, chunkAt(p.chunk).fullFade);
    touched(m, p.slot);
    if (p.scaffold >= 0) writeScaffold(p);
  }

  /** Gives a building an instance in its model's mesh. */
  function addInstance(p: Placed): void {
    const m = p.model;
    if (!m.mesh || m.count === m.ids.length) grow(m);
    p.slot = m.count++;
    if (m.mesh) m.mesh.count = m.count;
    m.ids[p.slot] = p.id;
    write(p);
    // Drawn in full while under construction: scaffolding round it.
    if (p.scaffold < 0 && underConstruction(p.builtAt, now)) addScaffold(p);
  }

  /** Takes a building's instance away: the last instance moves into the gap. */
  function removeInstance(p: Placed): void {
    const m = p.model;
    removeScaffold(p);
    if (p.slot < 0 || !m.mesh || !m.tints || !m.scales || !m.builts) {
      p.slot = -1;
      return;
    }
    const last = m.count - 1;
    if (p.slot !== last) {
      const moved = m.ids[last] ?? -1;
      m.mesh.instanceMatrix.array.copyWithin(p.slot * 16, last * 16, last * 16 + 16);
      m.tints.array.copyWithin(p.slot * 4, last * 4, last * 4 + 4);
      m.scales.array.copyWithin(p.slot * 2, last * 2, last * 2 + 2);
      m.builts.array.copyWithin(p.slot * BUILT_STRIDE, last * BUILT_STRIDE, (last + 1) * BUILT_STRIDE);
      m.ids[p.slot] = moved;
      const other = placed.get(moved);
      if (other) other.slot = p.slot;
      touched(m, p.slot);
    }
    m.ids[last] = -1;
    m.count = last;
    m.mesh.count = last;
    p.slot = -1;
    shrink(m);
  }

  let scaffolds = scaffoldMeshFor(FIRST_CAPACITY);
  root.add(scaffolds.mesh);

  /** Writes building `p`'s scaffolding: a box round its model, from the ground under its lot to a little over its roof. */
  function writeScaffold(p: Placed): void {
    const e = p.model.extent;
    const c = Math.cos(p.place.angle);
    const s = Math.sin(p.place.angle);
    const cx = ((e.minX + e.maxX) / 2) * p.sx;
    const cz = ((e.minZ + e.maxZ) / 2) * p.sz;
    const base = Math.min(0, e.minY);
    const w = (e.maxX - e.minX) * p.sx + 2 * CONSTRUCTION.margin;
    const h = e.maxY - base + CONSTRUCTION.over;
    const d = (e.maxZ - e.minZ) * p.sz + 2 * CONSTRUCTION.margin;
    position.set(p.place.x + cx * c + cz * s, p.place.y + base, p.place.z - cx * s + cz * c);
    turn.setFromAxisAngle(up, p.place.angle);
    size.set(w, h, d);
    matrix.compose(position, turn, size);
    const k = p.scaffold;
    scaffolds.mesh.setMatrixAt(k, matrix);
    scaffolds.sizes.setXYZW(k, w, h, d, p.place.angle);
    // When it was built, and how far the lot's ground is over the bottom of the box.
    scaffolds.builts.setXYZ(k, p.builtAt, -base, chunkAt(p.chunk).fullFade);
    touchScaffold(k);
  }

  function touchScaffold(k: number): void {
    dirtyRange(scaffolds.mesh.instanceMatrix, k * 16, 16);
    dirtyRange(scaffolds.sizes, k * 4, 4);
    dirtyRange(scaffolds.builts, k * SCAFFOLD_BUILT_STRIDE, SCAFFOLD_BUILT_STRIDE);
  }

  function addScaffold(p: Placed): void {
    if (scaffolds.count === scaffolds.ids.length) {
      const next = scaffoldMeshFor(scaffolds.ids.length * 2);
      next.mesh.instanceMatrix.array.set(scaffolds.mesh.instanceMatrix.array);
      next.sizes.array.set(scaffolds.sizes.array);
      next.builts.array.set(scaffolds.builts.array);
      next.ids.set(scaffolds.ids);
      next.count = scaffolds.count;
      next.mesh.count = scaffolds.count;
      scaffolds.mesh.removeFromParent();
      scaffolds.mesh.geometry.dispose();
      scaffolds.mesh.dispose();
      scaffolds = next;
      root.add(scaffolds.mesh);
    }
    p.scaffold = scaffolds.count++;
    scaffolds.mesh.count = scaffolds.count;
    scaffolds.ids[p.scaffold] = p.id;
    // Checked each frame, so the scaffolding comes away when it finishes, however the building came to be under construction.
    young.add(p);
    writeScaffold(p);
  }

  /** Takes building `p`'s scaffolding away: the last one moves into the gap. */
  function removeScaffold(p: Placed): void {
    if (p.scaffold < 0) return;
    const k = p.scaffold;
    const last = scaffolds.count - 1;
    if (k !== last) {
      const moved = scaffolds.ids[last] ?? -1;
      scaffolds.mesh.instanceMatrix.array.copyWithin(k * 16, last * 16, last * 16 + 16);
      scaffolds.sizes.array.copyWithin(k * 4, last * 4, last * 4 + 4);
      scaffolds.builts.array.copyWithin(k * SCAFFOLD_BUILT_STRIDE, last * SCAFFOLD_BUILT_STRIDE, (last + 1) * SCAFFOLD_BUILT_STRIDE);
      scaffolds.ids[k] = moved;
      const other = placed.get(moved);
      if (other) other.scaffold = k;
      touchScaffold(k);
    }
    scaffolds.ids[last] = -1;
    scaffolds.count = last;
    scaffolds.mesh.count = last;
    p.scaffold = -1;
  }

  /** Lets go of buildings whose construction finished: their scaffolding comes away, and they are no longer checked. */
  function finishConstruction(): void {
    for (const p of young) {
      if (underConstruction(p.builtAt, now)) continue;
      removeScaffold(p);
      young.delete(p);
      // Its yard trees come once it stands (`yardSpots`): the decoration of its chunk is made again.
      lotChunks.add(p.chunk);
    }
  }

  function groupAt(g: number): FlatGroup {
    let group = groups.get(g);
    if (!group) {
      group = { id: g, chunks: new Set(), mesh: null, built: false, stale: false, rising: 0, fades: new Float32Array(FLAT_SLOTS) };
      groups.set(g, group);
    }
    return group;
  }

  function chunkAt(c: number): Chunk {
    let ch = chunks.get(c);
    if (!ch) {
      const group = groupAt(flatGroupOf(c));
      group.chunks.add(c);
      ch = {
        ids: new Set(),
        fade: { shown: null, next: null, t: 0 },
        near: false,
        mid: false,
        full: false,
        fullFade: 0,
        mesh: { simple: null, box: null },
        built: { simple: false, box: false },
        stale: { simple: false, box: false },
        rising: { simple: 0, box: 0 },
        group,
        slot: flatSlotOf(c),
      };
      chunks.set(c, ch);
    }
    return ch;
  }

  /** A building in chunk `c` came, went or moved: its merged forms are out of date. */
  function staleChunk(c: number): void {
    const ch = chunkAt(c);
    for (const form of PER_CHUNK) ch.stale[form] = true;
    ch.group.stale = true;
  }

  /** Whether a chunk's merged form has been built, and whether a building changed since: for flat blocks, its group's. */
  function builtOf(ch: Chunk, form: Merged): boolean {
    return form === "flat" ? ch.group.built : ch.built[form];
  }
  function staleOf(ch: Chunk, form: Merged): boolean {
    return form === "flat" ? ch.group.stale : ch.stale[form];
  }

  /** Brings a building's instance in line with its chunk: one while the chunk is drawn in full, none otherwise. */
  function syncInstance(p: Placed): void {
    const want = chunkAt(p.chunk).full;
    if (p.slot >= 0 && !want) removeInstance(p);
    if (want && p.slot < 0) addInstance(p);
    else if (want) write(p);
  }

  /** Files a lot by its corners' chunks, and notes them for the overlay and the decoration. */
  function fileLot(id: number, list: readonly number[]): void {
    for (const c of list) {
      lotChunks.add(c);
      lotMasks.delete(c);
      let set = byLotChunk.get(c);
      if (!set) byLotChunk.set(c, (set = new Set()));
      set.add(id);
    }
  }

  function unfileLot(id: number, list: readonly number[]): void {
    for (const c of list) {
      lotChunks.add(c);
      lotMasks.delete(c);
      byLotChunk.get(c)?.delete(id);
    }
  }

  function remove(id: number): void {
    const p = placed.get(id);
    if (!p) return;
    removeInstance(p);
    young.delete(p);
    chunkAt(p.chunk).ids.delete(id);
    staleChunk(p.chunk);
    unfileLot(id, p.lotChunks);
    // The chunk `yardSpots` files its yard trees under, which its corners may not reach.
    lotChunks.add(p.chunk);
    placed.delete(id);
  }

  function placeInfo(info: BuildingInfo, place: Placement): { sx: number; sz: number } {
    const typeId = typeIdOf(info);
    return { sx: place.width / (info.width * CELL), sz: place.depth / (theme.modelDepth(typeId) * CELL) };
  }

  function add(info: BuildingInfo, place: Placement, sig: string, chunk: number): void {
    const look = lookOf(info);
    const model = modelFor(info, look.model);
    const palette = theme.palette(typeIdOf(info));
    const tint = tintFor(info.id, palette, place, seed);
    const corners = info.corners ? [...info.corners] : [];
    const lots = cornerChunks(corners);
    fileLot(info.id, lots);
    lotChunks.add(chunk);
    const p: Placed = { id: info.id, model, slot: -1, chunk, sig, lotChunks: lots, corners, tint, look: lookFor(info.id, palette), roof: roofCode(theme, typeIdOf(info), info.id), place, ...placeInfo(info, place), flat: flatColour(info), builtAt: look.builtAt, scaffold: -1, use: useOf(info) };
    placed.set(info.id, p);
    if (underConstruction(p.builtAt, now)) young.add(p);
    chunkAt(chunk).ids.add(info.id);
    staleChunk(chunk);
    syncInstance(p);
  }

  /** Brings the buildings of chunk `c` in line with the mirror. */
  function read(c: number, mode: "rebuild" | "apply"): void {
    const infos = source.buildingsInChunk(c);
    const seen = new Set<number>();
    for (const info of infos) {
      if (!info.corners) continue;
      seen.add(info.id);
      // A landmark's model and the tick it goes up from follow its stage, so a stage it grows is a new model (M4-17).
      const look = info.landmark && !info.station ? lookOf(info) : null;
      const sig = look ? `landmark/${info.type}/${look.model}/${info.width}/${info.depth}/${look.builtAt}` : `${info.station ? "station/" : ""}${info.type}/${info.variant}/${info.width}/${info.depth}/${info.builtAt}`;
      const p = placed.get(info.id);
      const use = useOf(info);
      if (p && p.sig === sig && mode === "apply" && p.chunk === c && sameCorners(p.corners, info.corners)) {
        // Only its use changed, or nothing: re-tinted where it is drawn, no chunk built again (issue M3-17).
        if (p.use !== use) retint(p, use);
        continue;
      }
      const place = placeLot(info.corners, height);
      if (p && p.sig === sig) {
        // The same building: placed again in its own instance, on its lot as it is now.
        p.place = place;
        p.use = use;
        Object.assign(p, placeInfo(info, place));
        staleChunk(p.chunk);
        // Its yard trees stand at its ground, which may have moved.
        lotChunks.add(p.chunk);
        lotChunks.add(c);
        if (p.chunk !== c) {
          chunkAt(p.chunk).ids.delete(info.id);
          p.chunk = c;
          chunkAt(c).ids.add(info.id);
          staleChunk(c);
        }
        if (!sameCorners(p.corners, info.corners)) {
          unfileLot(info.id, p.lotChunks);
          p.corners = [...info.corners];
          p.lotChunks = cornerChunks(p.corners);
          fileLot(info.id, p.lotChunks);
        }
        syncInstance(p);
        continue;
      }
      if (p) remove(info.id);
      add(info, place, sig, c);
    }
    for (const id of [...(chunks.get(c)?.ids ?? [])]) if (!seen.has(id)) remove(id);
    if (mode === "rebuild") batchRebuilt++;
  }

  /**
   * Building `p` came to be used, or stopped being used (issue M3-17): its
   * instance, if it has one, and its vertices in each merged mesh built
   * with it are written again with its new use. No chunk is built again.
   */
  function retint(p: Placed, use: number): void {
    p.use = use;
    retints++;
    if (p.slot >= 0) write(p);
    const ch = chunkAt(p.chunk);
    for (const form of PER_CHUNK) {
      const mesh = ch.mesh[form];
      if (mesh) restate(mesh, form, p.id, use);
    }
    if (ch.group.mesh) restate(ch.group.mesh, "flat", p.id, use);
  }

  /** Writes building `id`'s use into merged mesh `mesh` of `form`, if the mesh was built with it. */
  function restate(mesh: Mesh, form: Merged, id: number, use: number): void {
    const ids = mesh.userData["ids"] as Int32Array | undefined;
    const k = ids ? ids.indexOf(id) : -1;
    if (k < 0) return;
    const starts = mesh.userData["starts"] as Int32Array | undefined;
    // The simple form's and the boxes' buildings differ in vertices, so their meshes carry where each starts.
    if (form !== "flat" && !starts) throw new Error(`a ${MERGED_NAMES[form]} mesh has no vertex starts`);
    const start = starts ? (starts[k] ?? 0) : k * FLAT_VERTICES;
    const end = starts ? (starts[k + 1] ?? 0) : start + FLAT_VERTICES;
    const name = form === "flat" ? "mergedColour" : "mergedFacade";
    const attr = mesh.geometry.getAttribute(name) as BufferAttribute;
    const arrays = form === "flat" ? { facades: null, colours: attr.array as Uint8Array } : { facades: attr.array as Float32Array, colours: new Uint8Array(0) };
    const range = setMergedUse(form, arrays, start, end, use);
    dirtyRange(attr, range.from, range.count);
  }

  function mark(list: Iterable<number>, mode: "rebuild" | "apply"): void {
    for (const c of list) if (mode === "rebuild" || !dirty.has(c)) dirty.set(c, mode);
    stats = { ...stats, pending: dirty.size };
  }

  /** Writes building `p`'s box as drawn into `box`, for picking: its model's, or its flat block's when its chunk shows blocks. */
  function setPickBox(box: PickBox, p: Placed, flat: boolean): PickBox {
    const m = p.model.extent;
    const e = box.extent;
    e.minX = m.minX;
    e.maxX = m.maxX;
    e.minZ = m.minZ;
    e.maxZ = m.maxZ;
    e.minY = flat ? FLAT_PICK_Y.minY : m.minY;
    e.maxY = flat ? FLAT_PICK_Y.maxY : m.maxY;
    box.x = p.place.x;
    box.y = p.place.y;
    box.z = p.place.z;
    box.angle = p.place.angle;
    box.sx = p.sx;
    box.sz = p.sz;
    return box;
  }

  /** The merged items of a chunk's buildings, and their ids in the same order into `ids` when given. */
  function itemsOf(ch: Chunk, ids?: number[]): MergedItem[] {
    const items: MergedItem[] = [];
    for (const id of ch.ids) {
      const p = placed.get(id);
      if (!p) continue;
      items.push({
        model: p.model.simple,
        extent: p.model.extent,
        masses: p.model.masses,
        x: p.place.x,
        y: p.place.y,
        z: p.place.z,
        angle: p.place.angle,
        sx: p.sx,
        sz: p.sz,
        wall: p.tint.wall,
        roof: p.tint.roof,
        trim: p.tint.trim,
        look: p.look,
        flat: p.flat,
        built: p.builtAt,
        height: p.model.top,
        use: p.use,
        roofCode: p.roof,
        materials: p.tint.material,
        far: p.model.far,
      });
      if (ids) ids.push(id);
    }
    return items;
  }

  /** Frees a chunk's merged mesh for `form`: it is built again before it is drawn. */
  function dropMerged(ch: Chunk, form: PerChunk): void {
    ch.built[form] = false;
    ch.rising[form] = 0;
    const mesh = ch.mesh[form];
    if (!mesh) return;
    mergedBytes[form] -= Number(mesh.userData["bytes"] ?? 0);
    freeMesh(mesh);
    ch.mesh[form] = null;
  }

  /** Frees a group's mesh of flat blocks. */
  function dropGroup(group: FlatGroup): void {
    group.built = false;
    group.rising = 0;
    const mesh = group.mesh;
    if (!mesh) return;
    mergedBytes.flat -= Number(mesh.userData["bytes"] ?? 0);
    freeMesh(mesh);
    group.mesh = null;
  }

  /** Whether any chunk of a group draws flat blocks. */
  function groupDrawn(group: FlatGroup): boolean {
    for (const f of group.fades) if (f > 0) return true;
    return false;
  }

  /** Builds a group's mesh of flat blocks from the buildings of its chunks as they are now. */
  function buildGroup(group: FlatGroup): void {
    dropGroup(group);
    const items: MergedItem[] = [];
    const ids: number[] = [];
    const runs: { slot: number; count: number }[] = [];
    for (const c of [...group.chunks].sort((a, b) => a - b)) {
      const ch = chunks.get(c);
      if (!ch) continue;
      const own = itemsOf(ch, ids);
      for (const item of own) items.push(item);
      runs.push({ slot: ch.slot, count: own.length });
    }
    if (items.length > 0) {
      const arrays = mergeFlats(items, theme.fixed);
      const slots = flatSlots(runs);
      let until = 0;
      for (const item of items) if (underConstruction(item.built ?? LONG_AGO, now)) until = Math.max(until, finishedAt(item.built ?? LONG_AGO));
      const rise = until > 0 ? mergedRise(items, arrays.positions, "flat") : null;
      group.rising = until;
      const gi = group.id % FLAT_GROUPS_PER_SIDE;
      const gj = (group.id - gi) / FLAT_GROUPS_PER_SIDE;
      const mesh = mergedMesh(`${MERGED_NAMES.flat} ${gi},${gj}`, { ...arrays, rise, slots }, "flat");
      const bytes = arrays.positions.byteLength + arrays.colours.byteLength + (arrays.blocks?.byteLength ?? 0) + arrays.indices.byteLength + slots.byteLength + (rise?.byteLength ?? 0);
      mesh.userData["bytes"] = bytes;
      mesh.userData["fades"] = group.fades;
      mesh.userData["ids"] = Int32Array.from(ids);
      mergedBytes.flat += bytes;
      mesh.visible = groupDrawn(group);
      root.add(mesh);
      group.mesh = mesh;
    }
    group.built = true;
    group.stale = false;
    merged++;
  }

  /** Builds a chunk's merged mesh for `form` from its buildings as they are now: for flat blocks, its group's. */
  function buildMerged(c: number, ch: Chunk, form: Merged): void {
    if (form === "flat") {
      buildGroup(ch.group);
      return;
    }
    dropMerged(ch, form);
    const ids: number[] = [];
    const items = itemsOf(ch, ids);
    if (items.length > 0) {
      const ci = c % CHUNKS_PER_SIDE;
      const cj = (c - ci) / CHUNKS_PER_SIDE;
      const arrays = form === "simple" ? mergeModels(items, theme.fixed) : mergeBoxes(items, theme.fixed);
      // Only a chunk with a building under construction carries the attribute it rises by, so a finished city costs nothing more.
      let until = 0;
      for (const item of items) if (underConstruction(item.built ?? LONG_AGO, now)) until = Math.max(until, finishedAt(item.built ?? LONG_AGO));
      const rise = until > 0 ? mergedRise(items, arrays.positions, form) : null;
      ch.rising[form] = until;
      const mesh = mergedMesh(`${MERGED_NAMES[form]} ${ci},${cj}`, { ...arrays, rise }, form);
      const bytes = arrays.positions.byteLength + (arrays.normals?.byteLength ?? 0) + arrays.colours.byteLength + (arrays.facades?.byteLength ?? 0) + arrays.indices.byteLength + (rise?.byteLength ?? 0);
      mesh.userData["bytes"] = bytes;
      mesh.userData["ids"] = Int32Array.from(ids);
      // A building's vertices follow its model in the simple form and its masses in boxes.
      mesh.userData["starts"] = vertexStarts(items, form);
      mergedBytes[form] += bytes;
      mesh.visible = draws(ch.fade, form);
      mesh.userData["fade"] = fadeOf(ch.fade, form);
      root.add(mesh);
      ch.mesh[form] = mesh;
    }
    ch.built[form] = true;
    ch.stale[form] = false;
    merged++;
  }

  /**
   * Whether a chunk keeps a merged form it is not drawing: the simple form
   * only within its reach, boxes only beyond it, so the simple form's
   * memory grows with the radius and not the city. Boxes, about 600 bytes a
   * building, and flat blocks, smaller, grow with the city, as the boxes
   * did when they were the only far form.
   */
  function keeps(ch: Chunk, form: Merged): boolean {
    if (form === "simple") return ch.mid;
    if (form === "box") return !ch.mid;
    return true;
  }

  /** Whether a merged form needs building for a chunk: never built, or a building changed since. A group built this frame for another of its chunks does not. */
  function unbuilt(ch: Chunk, form: Merged): boolean {
    return !builtOf(ch, form) || staleOf(ch, form);
  }

  /** Gives every building in a chunk an instance, so it can be drawn in full. */
  function fill(ch: Chunk): void {
    ch.full = true;
    for (const id of ch.ids) {
      const p = placed.get(id);
      if (p && p.slot < 0) addInstance(p);
    }
  }

  /** Takes every instance of a chunk away: its full form is freed. */
  function free(ch: Chunk): void {
    ch.full = false;
    for (const id of ch.ids) {
      const p = placed.get(id);
      if (p) removeInstance(p);
    }
  }

  /**
   * Whether a chunk can draw `form` now. A merged form that a building
   * changed since it was built is not ready to fade in, though one already
   * drawn stays drawn until it is built again.
   */
  function ready(ch: Chunk, form: BuildingForm): boolean {
    if (form === "full") return ch.full;
    return builtOf(ch, form) && (!staleOf(ch, form) || draws(ch.fade, form));
  }

  /** Writes a chunk's fade into its merged meshes and, when it changed, into its instances. */
  function showFade(ch: Chunk): void {
    for (const form of PER_CHUNK) {
      const mesh = ch.mesh[form];
      if (!mesh) continue;
      mesh.visible = draws(ch.fade, form);
      mesh.userData["fade"] = fadeOf(ch.fade, form);
    }
    // The group's mesh is shown while any of its chunks draws it: see `forms`.
    ch.group.fades[ch.slot] = fadeOf(ch.fade, "flat");
    const f = fadeOf(ch.fade, "full");
    if (f === ch.fullFade) return;
    ch.fullFade = f;
    for (const id of ch.ids) {
      const p = placed.get(id);
      const m = p?.model;
      if (!p || !m?.builts || p.slot < 0) continue;
      m.builts.setW(p.slot, f);
      dirtyRange(m.builts, p.slot * BUILT_STRIDE + BUILT_FADE, 1);
      if (p.scaffold >= 0) {
        scaffolds.builts.setZ(p.scaffold, f);
        dirtyRange(scaffolds.builts, p.scaffold * SCAFFOLD_BUILT_STRIDE + SCAFFOLD_FADE, 1);
      }
    }
  }

  /** Chunks whose wanted form the last update left to build, for want of budget. */
  let queued = 0;

  /** One step of the forms, after the reads: what each chunk wants, what that needs built, and the fades. */
  function forms(camera: { x: number; z: number }, view: BuildingView, start: number, budgetMs: number): void {
    const needs: { c: number; ch: Chunk; d: number; form: BuildingForm }[] = [];
    for (const [c, ch] of chunks) {
      if (ch.ids.size === 0) {
        // Every building gone: nothing left to draw or fade. Its blocks leave its group's mesh at once, and the group is built again without them.
        free(ch);
        for (const form of PER_CHUNK) dropMerged(ch, form);
        ch.group.fades[ch.slot] = 0;
        ch.group.stale = true;
        ch.group.chunks.delete(c);
        if (ch.group.chunks.size === 0) {
          dropGroup(ch.group);
          groups.delete(ch.group.id);
        }
        chunks.delete(c);
        continue;
      }
      // A drawn merged mesh whose buildings have all finished is built again, plain. One not drawn keeps
      // the rising material, which draws them finished, until something else builds it again.
      for (const form of PER_CHUNK) {
        if (ch.rising[form] > 0 && now >= ch.rising[form]) {
          ch.rising[form] = 0;
          if (draws(ch.fade, form)) ch.stale[form] = true;
        }
      }
      ch.near = isNear(c, camera.x, camera.z, ch.near, BUILDINGS.fullRadius, BUILDINGS.fullHysteresis);
      ch.mid = isNear(c, camera.x, camera.z, ch.mid, BUILDINGS.simpleRadius, BUILDINGS.simpleHysteresis);
      const want = forced ?? formFor(view.band, ch.near, ch.mid);
      const d = chunkDistance(c, camera.x, camera.z);
      if (!ready(ch, want)) needs.push({ c, ch, d, form: want });
      else if (want !== "full" && staleOf(ch, want)) needs.push({ c, ch, d, form: want });
    }
    for (const group of groups.values()) {
      if (group.rising > 0 && now >= group.rising) {
        group.rising = 0;
        if (groupDrawn(group)) group.stale = true;
      }
    }
    needs.sort((a, b) => a.d - b.d || a.c - b.c);
    let done = 0;
    queued = 0;
    for (const n of needs) {
      if (n.form !== "full" && !unbuilt(n.ch, n.form)) continue;
      // Left for a later frame: a stale form still drawn counts as ready, so neither `fading` nor `waiting` sees it.
      if (done > 0 && performance.now() - start >= budgetMs) {
        queued++;
        continue;
      }
      if (n.form === "full") fill(n.ch);
      else buildMerged(n.c, n.ch, n.form);
      done++;
    }
    let fading = 0;
    let waiting = 0;
    for (const ch of chunks.values()) {
      const want = forced ?? formFor(view.band, ch.near, ch.mid);
      const shownBefore = ch.fade.shown;
      const { released } = stepFade(ch.fade, want, (form) => ready(ch, form), view.seconds, BUILDINGS.fadeSeconds);
      // A chunk filled for a fade that never started, because another was under way and then the camera left, is freed too.
      if (ch.full && !draws(ch.fade, "full") && (released === "full" || want !== "full")) free(ch);
      // A merged form the chunk no longer keeps is freed once it is not drawn.
      for (const form of PER_CHUNK) if (ch.built[form] && !keeps(ch, form) && !draws(ch.fade, form)) dropMerged(ch, form);
      showFade(ch);
      if (ch.fade.shown !== shownBefore) formChanges++;
      if (ch.fade.next !== null) fading++;
      else if (ch.fade.shown !== want) waiting++;
    }
    for (const group of groups.values()) if (group.mesh) group.mesh.visible = groupDrawn(group);
    // With time left, the merged forms a chunk keeps but does not draw are built ahead, or again if a building changed, nearest first, so a zoom finds them ready.
    if (performance.now() - start < budgetMs) {
      const ahead: { c: number; ch: Chunk; d: number; form: Merged }[] = [];
      for (const [c, ch] of chunks) {
        const d = chunkDistance(c, camera.x, camera.z);
        // The city band draws neither simple buildings nor boxes: they are built when a zoom in wants them, not ahead.
        for (const form of MERGED) if ((form === "flat" || view.band !== "city") && keeps(ch, form) && unbuilt(ch, form)) ahead.push({ c, ch, d, form });
      }
      ahead.sort((a, b) => a.d - b.d || a.c - b.c || (a.form < b.form ? -1 : 1));
      for (const a of ahead) {
        if (!unbuilt(a.ch, a.form)) continue;
        if (performance.now() - start >= budgetMs) break;
        buildMerged(a.c, a.ch, a.form);
      }
    }
    stats = { ...stats, fading, waiting };
  }

  /** What each form drew, counting meshes in the camera's view. */
  function count(frustum: Frustum | undefined): Record<BuildingForm, FormStats> {
    const out = zeroStats();
    for (const m of models.values()) {
      if (!m.mesh || m.count === 0) continue;
      out.full.meshes++;
      out.full.buildings += m.count;
    }
    const inView = (mesh: Mesh | null): boolean => {
      if (!mesh?.visible) return false;
      const bs = mesh.geometry.boundingSphere;
      return !frustum || !bs || frustum.intersectsSphere(sphere.copy(bs));
    };
    for (const ch of chunks.values()) {
      if (draws(ch.fade, "full")) out.full.chunks++;
      for (const form of PER_CHUNK) {
        if (!inView(ch.mesh[form])) continue;
        out[form].chunks++;
        out[form].meshes++;
        out[form].buildings += ch.ids.size;
      }
      if (draws(ch.fade, "flat") && inView(ch.group.mesh)) {
        out.flat.chunks++;
        out.flat.buildings += ch.ids.size;
      }
    }
    for (const group of groups.values()) if (inView(group.mesh)) out.flat.meshes++;
    return out;
  }

  return {
    reset() {
      mark(
        Array.from({ length: CHUNK_COUNT }, (_, c) => c),
        "rebuild",
      );
    },
    rebuild: (list) => mark(list, "rebuild"),
    apply: (list) => mark(list, "apply"),
    applyIds(ids) {
      for (const id of ids) pendingIds.add(id);
    },
    update(camera, budgetMs, view = { band: "street", seconds: Infinity }) {
      now = view.tick ?? 1e9;
      tick.value = now;
      if (pendingIds.size > 0) {
        const ids = pendingIds;
        pendingIds = new Set();
        const list: number[] = [];
        for (const id of ids) {
          const p = placed.get(id);
          if (p) list.push(p.chunk);
          const now = source.buildingChunk(id);
          if (now >= 0) list.push(now);
        }
        mark(list, "apply");
      }
      whole.clear();
      const start = performance.now();
      const writesBefore = writes;
      const mergedBefore = merged;
      const wasDirty = dirty.size > 0;
      if (wasDirty) {
        const distance = (c: number) => {
          const ci = c % CHUNKS_PER_SIDE;
          const cj = (c - ci) / CHUNKS_PER_SIDE;
          return Math.hypot((ci + 0.5) * CHUNK_SIZE - camera.x, (cj + 0.5) * CHUNK_SIZE - camera.z);
        };
        const list = [...dirty.keys()].map((c) => ({ c, d: distance(c) })).sort((a, b) => a.d - b.d || a.c - b.c);
        let done = 0;
        for (const { c } of list) {
          if (done > 0 && performance.now() - start >= budgetMs) break;
          const mode = dirty.get(c) ?? "apply";
          dirty.delete(c);
          read(c, mode);
          done++;
        }
      }
      if (wasDirty) batchMs += performance.now() - start;
      forms(camera, view, start, budgetMs);
      // A building that comes to a chunk with none is written when the forms fill that chunk, after the reads, so the writes count until here.
      if (wasDirty) batchWrites += writes - writesBefore;
      finishConstruction();
      stats = {
        ...stats,
        buildings: placed.size,
        models: models.size,
        pending: dirty.size,
        totalWrites: writes,
        lastMerged: merged > mergedBefore ? merged - mergedBefore : stats.lastMerged,
        totalMerged: merged,
        mergedBytes: { ...mergedBytes },
        forms: count(view.frustum),
        building: young.size,
        scaffolds: scaffolds.count,
        retints,
      };
      if (dirty.size === 0 && wasDirty) {
        stats = { ...stats, lastWrites: batchWrites, lastRebuilt: batchRebuilt, totalRebuilt: stats.totalRebuilt + batchRebuilt, lastBuildMs: batchMs };
        batchWrites = 0;
        batchRebuilt = 0;
        batchMs = 0;
      }
    },
    idle: () => dirty.size === 0 && pendingIds.size === 0 && queued === 0 && stats.fading === 0 && stats.waiting === 0,
    pendingWithin(x, z, radius) {
      let n = 0;
      for (const c of dirty.keys()) {
        const ci = c % CHUNKS_PER_SIDE;
        const cj = (c - ci) / CHUNKS_PER_SIDE;
        if (Math.hypot((ci + 0.5) * CHUNK_SIZE - x, (cj + 0.5) * CHUNK_SIZE - z) <= radius) n++;
      }
      return n;
    },
    takeLotChunks() {
      const out = [...lotChunks];
      lotChunks = new Set();
      return out;
    },
    lotMask(chunk) {
      const kept = lotMasks.get(chunk);
      if (kept !== undefined) return kept;
      const ids = byLotChunk.get(chunk);
      if (!ids || ids.size === 0) {
        lotMasks.set(chunk, null);
        return null;
      }
      const cell = ROADS.maskCell;
      const ci = chunk % CHUNKS_PER_SIDE;
      const cj = (chunk - ci) / CHUNKS_PER_SIDE;
      const x0 = ci * CHUNK_SIZE;
      const z0 = cj * CHUNK_SIZE;
      const mask = new Uint8Array(MASK_SIDE * MASK_SIDE);
      // Grass stays off the lot, and trees off the ground round it too, so no crown reaches a wall (issue #137).
      const reach = treeReach();
      const reach2 = reach * reach;
      for (const id of ids) {
        const q = placed.get(id)?.corners;
        if (!q || q.length < 8) continue;
        const xs = [q[0] ?? 0, q[2] ?? 0, q[4] ?? 0, q[6] ?? 0];
        const zs = [q[1] ?? 0, q[3] ?? 0, q[5] ?? 0, q[7] ?? 0];
        const i0 = Math.max(0, Math.floor((Math.min(...xs) - reach - x0) / cell));
        const i1 = Math.min(MASK_SIDE - 1, Math.floor((Math.max(...xs) + reach - x0) / cell));
        const j0 = Math.max(0, Math.floor((Math.min(...zs) - reach - z0) / cell));
        const j1 = Math.min(MASK_SIDE - 1, Math.floor((Math.max(...zs) + reach - z0) / cell));
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const x = x0 + (i + 0.5) * cell;
            const z = z0 + (j + 0.5) * cell;
            const m = j * MASK_SIDE + i;
            if (inQuad(q, x, z)) mask[m] = MASK_TREES | MASK_GRASS;
            else if ((mask[m] ?? 0) === 0 && edgeDistance2(q, x, z) <= reach2) mask[m] = MASK_TREES;
          }
        }
      }
      lotMasks.set(chunk, mask);
      return mask;
    },
    yardSpots(chunk) {
      const ids = chunks.get(chunk)?.ids;
      if (!ids) return null;
      const out: number[] = [];
      for (const id of ids) {
        const p = placed.get(id);
        const spots = p?.model.arrays.treeSpots;
        // None for a building still rising: full-grown trees would stand on a lot before its house.
        if (!p || !spots || young.has(p)) continue;
        const c = Math.cos(p.place.angle);
        const s = Math.sin(p.place.angle);
        for (let k = 0; k + 2 < spots.length; k += 3) {
          const x = (spots[k] ?? 0) * p.sx;
          const z = (spots[k + 1] ?? 0) * p.sz;
          // three.js's turn about +y, as the instance's matrix turns the model.
          out.push(id, p.place.x + x * c + z * s, p.place.y, p.place.z - x * s + z * c, (spots[k + 2] ?? 0) * Math.min(p.sx, p.sz));
        }
      }
      return out.length > 0 ? Float32Array.from(out) : null;
    },
    smokeSpots(chunk) {
      const ids = chunks.get(chunk)?.ids;
      if (!ids) return null;
      const out: number[] = [];
      for (const id of ids) {
        const p = placed.get(id);
        const spots = p?.model.arrays.smokeSpots;
        // None while it rises: its stacks are not lit yet. None while nobody works there (M5.7-16).
        if (!p || !spots || young.has(p)) continue;
        if (source.jobsFilled && !(source.jobsFilled(id) > 0)) continue;
        const c = Math.cos(p.place.angle);
        const s = Math.sin(p.place.angle);
        for (let k = 0; k + SMOKE_SPOT_STRIDE <= spots.length; k += SMOKE_SPOT_STRIDE) {
          const x = (spots[k] ?? 0) * p.sx;
          const z = (spots[k + 2] ?? 0) * p.sz;
          // three.js's turn about +y, as the instance's matrix turns the model.
          out.push(p.place.x + x * c + z * s, p.place.y + (spots[k + 1] ?? 0), p.place.z - x * s + z * c, spots[k + 3] ?? 0);
        }
      }
      return out.length > 0 ? Float32Array.from(out) : null;
    },
    yardGoods(chunk) {
      const ids = chunks.get(chunk)?.ids;
      if (!ids) return null;
      const trailers: number[] = [];
      const stacks: number[] = [];
      for (const id of ids) {
        const p = placed.get(id);
        const a = p?.model.arrays;
        if (!p || !a || (!a.trailerSpots && !a.containerSpots) || young.has(p)) continue;
        const loads = source.loadsOf?.(id, p.place.x, p.place.z) ?? 0;
        const c = Math.cos(p.place.angle);
        const s = Math.sin(p.place.angle);
        // three.js's turn about +y, as the instance's matrix turns the model; a heading from +x toward +z turns by minus the angle.
        const wx = (x: number, z: number) => p.place.x + x * p.sx * c + z * p.sz * s;
        const wz = (x: number, z: number) => p.place.z - x * p.sx * s + z * p.sz * c;
        const t = a.trailerSpots;
        for (let k = 0; t && k + TRAILER_SPOT_STRIDE <= t.length; k += TRAILER_SPOT_STRIDE) {
          const x = t[k] ?? 0;
          const z = t[k + 1] ?? 0;
          trailers.push(id, wx(x, z), p.place.y, wz(x, z), (t[k + 2] ?? 0) - p.place.angle, loads);
        }
        const q = a.containerSpots;
        for (let k = 0; q && k + CONTAINER_SPOT_STRIDE <= q.length; k += CONTAINER_SPOT_STRIDE) {
          const x = q[k] ?? 0;
          const z = q[k + 1] ?? 0;
          stacks.push(id, wx(x, z), p.place.y, wz(x, z), (q[k + 2] ?? 0) - p.place.angle, q[k + 3] ?? 0, loads);
        }
      }
      return trailers.length + stacks.length > 0 ? { trailers: Float32Array.from(trailers), stacks: Float32Array.from(stacks) } : null;
    },
    parking(chunk) {
      const ids = chunks.get(chunk)?.ids;
      if (!ids) return null;
      const cars: number[] = [];
      const mouths: number[] = [];
      for (const id of ids) {
        const p = placed.get(id);
        if (!p) continue;
        const c = Math.cos(p.place.angle);
        const s = Math.sin(p.place.angle);
        // three.js's turn about +y, as the instance's matrix turns the model.
        const wx = (x: number, z: number) => p.place.x + x * p.sx * c + z * p.sz * s;
        const wz = (x: number, z: number) => p.place.z - x * p.sx * s + z * p.sz * c;
        const m = p.model.arrays.driveMouths;
        for (let k = 0; m && k + 2 < m.length; k += 3) {
          const x0 = m[k] ?? 0;
          const x1 = m[k + 1] ?? 0;
          const z = m[k + 2] ?? 0;
          mouths.push(wx(x0, z), wz(x0, z), wx(x1, z), wz(x1, z));
        }
        // None for a building still rising: no one has moved in to park.
        if (young.has(p)) continue;
        const spots = p.model.arrays.carSpots;
        for (let k = 0; spots && k + CAR_SPOT_STRIDE <= spots.length; k += CAR_SPOT_STRIDE) {
          const x = spots[k] ?? 0;
          const z = spots[k + 1] ?? 0;
          // A heading from +x toward +z turns by minus the building's angle.
          cars.push(id, wx(x, z), p.place.y, wz(x, z), (spots[k + 2] ?? 0) - p.place.angle, spots[k + 3] ?? 0);
        }
        // A row's bays as its painted lines count them on this lot, so each car stands in one.
        const rows = p.model.arrays.bayRows;
        for (let k = 0; rows && k + BAY_ROW_STRIDE <= rows.length; k += BAY_ROW_STRIDE) {
          const x0 = rows[k] ?? 0;
          const x1 = rows[k + 1] ?? 0;
          const z = rows[k + 2] ?? 0;
          const bays = baysAlong(x0, x1, rows[k + 4] ?? 1, p.sx);
          for (let n = 0; n < bays; n++) {
            const x = x0 + ((n + 0.5) * (x1 - x0)) / bays;
            cars.push(id, wx(x, z), p.place.y, wz(x, z), (rows[k + 3] ?? 0) - p.place.angle, CAR_SPOT.bay);
          }
        }
      }
      return cars.length + mouths.length > 0 ? { cars: Float32Array.from(cars), mouths: Float32Array.from(mouths) } : null;
    },
    partsOf(chunk) {
      const ids = chunks.get(chunk)?.ids;
      if (!ids) return null;
      const out: PartSource[] = [];
      for (const id of ids) {
        const p = placed.get(id);
        // None for a building still rising: its parts would stand in the air over it.
        if (!p || young.has(p)) continue;
        const a = p.model.arrays;
        if (!a.roofs && !a.walls) continue;
        out.push({ id, x: p.place.x, y: p.place.y, z: p.place.z, angle: p.place.angle, sx: p.sx, sz: p.sz, roofs: a.roofs, solids: a.solids, walls: a.walls, trim: p.tint.trim });
      }
      return out;
    },
    setYardDetail(on) {
      if (on === yardDetail) return;
      yardDetail = on;
      for (const m of models.values()) m.mesh?.geometry.setDrawRange(0, on ? Infinity : m.solid);
    },
    tintOf: (id) => {
      const t = placed.get(id)?.tint;
      return t ? { wall: t.wall, roof: t.roof, trim: t.trim } : null;
    },
    useOf: (id) => placed.get(id)?.use ?? null,
    formOf: (chunk) => chunks.get(chunk)?.fade.shown ?? null,
    forceForm(form) {
      forced = form;
    },
    setZoned(on) {
      if (on === zoned) return;
      zoned = on;
      const meshes = [warmFlat, warmRisingFlat, ...[...groups.values()].map((g) => g.mesh)];
      for (const mesh of meshes) if (mesh) mesh.material = flatMaterialFor(!!mesh.geometry.getAttribute("mergedRise"));
    },
    pick(ray, limit = Infinity, skip) {
      if (!root.visible) return -1;
      let best = -1;
      let bestT = limit;
      for (const [c, ch] of chunks) {
        if (ch.ids.size === 0 || ch.fade.shown === null) continue;
        const ci = c % CHUNKS_PER_SIDE;
        const cj = Math.floor(c / CHUNKS_PER_SIDE);
        const e = probe.extent;
        e.minX = ci * CHUNK_SIZE - PICK_CHUNK_PAD;
        e.maxX = (ci + 1) * CHUNK_SIZE + PICK_CHUNK_PAD;
        e.minY = PICK_CHUNK_Y.min;
        e.maxY = PICK_CHUNK_Y.max;
        e.minZ = cj * CHUNK_SIZE - PICK_CHUNK_PAD;
        e.maxZ = (cj + 1) * CHUNK_SIZE + PICK_CHUNK_PAD;
        probe.x = probe.y = probe.z = probe.angle = 0;
        probe.sx = probe.sz = 1;
        if (rayBoxDistance(ray, probe, bestT) === null) continue;
        const flat = ch.fade.shown === "flat";
        for (const id of ch.ids) {
          const p = placed.get(id);
          if (!p) continue;
          setPickBox(probe, p, flat);
          const t = rayBoxDistance(ray, probe, bestT);
          if (t !== null && (t < bestT || (t === bestT && id < best)) && !skip?.(id)) {
            best = id;
            bestT = t;
          }
        }
      }
      return best;
    },
    formVersion: () => formChanges,
    topOf(id) {
      const p = placed.get(id);
      if (!p) return null;
      const flat = chunks.get(p.chunk)?.fade.shown === "flat";
      const box = setPickBox({ extent: { ...p.model.extent }, x: 0, y: 0, z: 0, angle: 0, sx: 1, sz: 1 }, p, flat);
      const e = box.extent;
      const lx = ((e.minX + e.maxX) / 2) * box.sx;
      const lz = ((e.minZ + e.maxZ) / 2) * box.sz;
      const c = Math.cos(box.angle);
      const s = Math.sin(box.angle);
      return { x: box.x + lx * c + lz * s, y: box.y + e.maxY, z: box.z - lx * s + lz * c };
    },
    forEachRising(fn) {
      for (const p of young) fn(p.place.x, p.place.y, p.place.z);
    },
    forEachNear(x, z, radius, fn) {
      const reach = radius + CHUNK_SIZE * Math.SQRT1_2;
      const a = chunkOf(x - reach, z - reach);
      const b = chunkOf(x + reach, z + reach);
      const ci0 = a % CHUNKS_PER_SIDE;
      const ci1 = b % CHUNKS_PER_SIDE;
      for (let cj = (a - ci0) / CHUNKS_PER_SIDE; cj <= (b - ci1) / CHUNKS_PER_SIDE; cj++) {
        for (let ci = ci0; ci <= ci1; ci++) {
          if (Math.hypot((ci + 0.5) * CHUNK_SIZE - x, (cj + 0.5) * CHUNK_SIZE - z) > reach) continue;
          const ch = chunks.get(cj * CHUNKS_PER_SIDE + ci);
          if (!ch) continue;
          for (const id of ch.ids) {
            const p = placed.get(id);
            if (p) fn(id, p.place.x, p.place.y, p.place.z);
          }
        }
      }
    },
    stats: () => stats,
    setVisible(on) {
      root.visible = on;
    },
    dispose() {
      for (const m of [warm.mesh, warmSimple, warmFlat, warmRisingSimple, warmRisingFlat, warmScaffold.mesh, scaffolds.mesh]) {
        m.geometry.dispose();
        if (m instanceof InstancedMesh) m.dispose();
      }
      for (const m of models.values()) {
        m.mesh?.geometry.dispose();
        m.mesh?.dispose();
      }
      for (const ch of chunks.values()) {
        for (const form of PER_CHUNK) dropMerged(ch, form);
      }
      for (const group of groups.values()) dropGroup(group);
      root.removeFromParent();
      material.dispose();
      simples.dispose();
      flats.dispose();
      risingSimples.dispose();
      risingFlats.dispose();
      zonedFlats.dispose();
      risingZonedFlats.dispose();
      scaffolding.dispose();
    },
  };
}
