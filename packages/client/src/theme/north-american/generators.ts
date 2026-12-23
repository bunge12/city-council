// The North American theme's building generators (issue M2-12, PRD "Art
// direction"). One generator per building type in the sim's
// `buildings.json`, each a short function that builds the type's model from
// the lot it stands on and one of its variants: the floor count, the roof
// shape, the window rhythm and what stands at street level. Plain shapes
// for now; a generator can be replaced by a better one, or by an authored
// model, without touching the sim or the renderer.
//
// The kits below are the shapes the generators share: a house, a plex built
// as one large house, a row of units, a block, a tower on a podium, a shed
// and a tank farm. Every model covers its whole lot with ground (M5.5-09):
// a house or a plex stands on a lawn with a drive, paths and a fenced or
// hedged back yard, and leaves spots for the yard trees the decoration
// plants (render/decor.ts); shops and offices on asphalt with parking bays,
// factories on a concrete yard, towers on a paved plaza, each with a grass
// verge along the sidewalk broken where a drive comes in.

import { BAY_ROW_STRIDE, CAR_SPOT, CAR_SPOT_STRIDE, CONTAINER_SPOT_STRIDE, FACADE, MATERIAL_SURFACE, ModelBuilder, ROOF_STRIDE, SHOP_SURFACE, SMOKE_SPOT_STRIDE, SOLID_STRIDE, STEP_CODE, SURFACE, TRAILER_SPOT_STRIDE, WALL_PARTS, WALL_STRIDE, YARD_GOODS, type Facade, type FacadeKind, type ModelArrays, type Surface } from "../model";
import { landmarkTypeId } from "../theme";

/** The lot a model is built for, in metres: x from -w/2 to w/2 along the road, z from -d/2 at the back to d/2 at the road. */
export interface Lot {
  w: number;
  d: number;
}

/**
 * How far a building's base reaches below its floor, in metres. A building
 * stands at the highest ground under it (render/building-place.ts); on a
 * slope the base fills the gap down to the ground. Zoning allows a rise of
 * 0.25 (zoning.json), 12 m over a lot six cells deep.
 */
export const BASE_DEPTH = 13;
/** Height of the base above the ground at its highest corner. */
const BASE_TOP = 0.3;

const { wall: WALL, roof: ROOF, trim: TRIM, glass: GLASS, paving: PAVING, hedge: HEDGE, lawn: LAWN, asphalt: ASPHALT, concrete: CONCRETE, fence: FENCE } = SURFACE;

/**
 * A house's walls and pitched roofs, a plex's and a townhome's (M5.5-12): siding, brick or stucco, and shingles or
 * standing-seam metal, by the building (render/building-tint.ts, `materialsFor`). Walls and a roof everywhere the
 * materials do not draw (theme/model.ts, `MATERIAL_BASE`).
 */
const { cladding: CLADDING, shingles: SHINGLES, metalWall: METAL_WALL, metalRoof: METAL_ROOF, tank: TANK, stone: STONE, copper: COPPER } = MATERIAL_SURFACE;

function facade(kind: FacadeKind, spacing: number, floor: number): Facade {
  return { kind, spacing, floor };
}

/** The walls of an upper floor: windows `spacing` metres apart, a glass curtain wall, or ribbons of glass. */
function facadeOf(kind: "windows" | "curtain" | "bands", spacing: number, storey: number): Facade {
  if (kind === "curtain") return facade(FACADE.curtain, 1.6, storey);
  if (kind === "bands") return facade(FACADE.bands, 1.5, storey);
  return facade(FACADE.windows, spacing, storey);
}

/** The base a building stands on, under x0..x1, z0..z1. */
function base(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number): void {
  b.box(x0, x1, -BASE_DEPTH, BASE_TOP, z0, z1, TRIM, TRIM);
}

/** Paving at street level over x0..x1, z0..z1: a drive, a path or a forecourt. It lies over the lot's ground. */
function paving(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number): void {
  b.box(x0, x1, -BASE_DEPTH, 0.12, z0, z1, PAVING, PAVING);
}

// The lot's ground (M5.5-09). Each layer lies a few centimetres over the one
// under it, so none of them fights another for the same pixels: the cover
// over the whole lot, then the verges and parking bays, then the paving.

/** The height of the ground that covers a whole lot. */
const COVER_TOP = 0.04;
/** The height of a verge or a row of parking bays, over the cover. */
const OVER_TOP = 0.08;
/** Metres from a verge's road edge to its lot edge. */
const VERGE = 1.5;
/** Metres a parking bay is wide and deep, and an aisle between rows. */
const BAY = { wide: 2.6, deep: 5, aisle: 6.5 } as const;
/** Metres a car park's entrance is wide, between the verges either side of it. */
const ENTRANCE = 7;

/** What covers a lot that is not a house's: a lawn, asphalt for a car park, concrete for a yard, or a paved plaza. */
export type LotGround = "lawn" | "parking" | "yard" | "plaza";

const GROUND_SURFACE: Record<LotGround, Surface> = { lawn: LAWN, parking: ASPHALT, yard: CONCRETE, plaza: PAVING };

/**
 * `surface` over the whole lot, reaching down as a base does, so on a slope it meets the ground. Its sides are
 * concrete: where the lot stands over the ground downhill they read as a retaining wall, not a cliff of lawn.
 */
function lotCover(b: ModelBuilder, lot: Lot, surface: Surface): void {
  b.box(-lot.w / 2, lot.w / 2, -BASE_DEPTH, COVER_TOP, -lot.d / 2, lot.d / 2, CONCRETE, surface);
}

/** Asphalt over x0..x1, z0..z1 on a lot of another ground: a drive or a car park behind a building. */
function asphalt(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number): Rect {
  b.box(x0, x1, -BASE_DEPTH, OVER_TOP, z0, z1, ASPHALT, ASPHALT);
  return [x0, x1, z0, z1];
}

/**
 * A grass verge along the front of the lot (`side` 1) or its back (-1), where it meets the sidewalk, broken by
 * `gaps`, each an x0..x1 where a drive comes in. A piece under a metre long is left out.
 */
function verge(b: ModelBuilder, lot: Lot, side: 1 | -1, gaps: readonly (readonly [number, number])[]): void {
  const edge = (side * lot.d) / 2;
  const [z0, z1] = side > 0 ? [edge - VERGE, edge] : [edge, edge + VERGE];
  for (const [a, c] of gaps) b.driveMouth(a, c, edge);
  let x = -lot.w / 2;
  for (const [a, c] of [...gaps].sort((p, q) => p[0] - q[0])) {
    if (a - x >= 1) b.box(x, a, -BASE_DEPTH, OVER_TOP, z0, z1, LAWN, LAWN);
    x = Math.max(x, c);
  }
  if (lot.w / 2 - x >= 1) b.box(x, lot.w / 2, -BASE_DEPTH, OVER_TOP, z0, z1, LAWN, LAWN);
}

/** An entrance `ENTRANCE` wide at the side `side` of x0..x1 (-1 the low end, 1 the high), or all of it if it is narrower. */
function entrance(x0: number, x1: number, side: -1 | 1): readonly [number, number] {
  if (x1 - x0 <= ENTRANCE) return [x0, x1];
  return side > 0 ? [x1 - ENTRANCE, x1] : [x0, x0 + ENTRANCE];
}

/**
 * A row of parking bays over x0..x1, z0..z1, the bays side by side along x with painted lines between them, and a
 * car spot in each (M5.5-10), its nose toward +z for `nose` 1 and -z for -1: away from the aisle it opens on.
 */
function bayRow(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number, nose: 1 | -1): void {
  if (x1 - x0 < BAY.wide) return;
  // Its bays are counted on the stretched lot, as its painted lines are (theme/model.ts, `baysAlong`).
  b.bayRow(x0, x1, (z0 + z1) / 2, (nose * Math.PI) / 2, BAY.wide);
  b.face(
    [
      [x0, OVER_TOP, z0],
      [x1, OVER_TOP, z0],
      [x1, OVER_TOP, z1],
      [x0, OVER_TOP, z1],
    ],
    ASPHALT,
    [(x0 + x1) / 2, 0, (z0 + z1) / 2],
    facade(FACADE.bays, BAY.wide, 1),
    OVER_TOP,
  );
}

/**
 * Parking bays over x0..x1 between a building at z = `from` and the far side of the car park at `to`, on its
 * asphalt: a row of bays against the building, an aisle, then rows two deep back to back each with an aisle beyond
 * it, so every bay opens on an aisle and the last aisle runs along the far side.
 */
function carPark(b: ModelBuilder, x0: number, x1: number, from: number, to: number): void {
  const dir = to >= from ? 1 : -1;
  const room = () => (to - z) * dir;
  // `toward` 1 for a row whose aisle lies further from the building, -1 for one whose aisle lies nearer: its cars' noses point away from it.
  const row = (at: number, toward: 1 | -1) => bayRow(b, x0, x1, Math.min(at, at + dir * BAY.deep), Math.max(at, at + dir * BAY.deep), (-dir * toward) as 1 | -1);
  let z = from;
  if (room() < BAY.deep + BAY.aisle) return;
  row(z, 1);
  z += dir * (BAY.deep + BAY.aisle);
  while (room() >= BAY.deep + BAY.aisle) {
    row(z, -1);
    z += dir * BAY.deep;
    if (room() >= BAY.deep + BAY.aisle) {
      row(z, 1);
      z += dir * BAY.deep;
    }
    z += dir * BAY.aisle;
  }
}

/**
 * A flat roof with a cornice: the roof's top at `y` over x0..x1, z0..z1, edged in trim. Every flat roof takes a roof
 * kit near the camera at Balanced (M5.5-13, render/building-parts.ts), placed clear of its edges and of whatever
 * stands on it, from the vertical slice's (M5.5-02).
 */
function flatRoof(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number, y: number, lip = 0.35): void {
  b.box(x0 - lip, x1 + lip, y - 0.5, y + 0.4, z0 - lip, z1 + lip, TRIM, ROOF);
  b.flatRoof(x0, x1, z0, z1, y + 0.4);
}

/**
 * A row of shops' awnings and signs (M5.5-11) along a shopfront at z = front over x0..x1, its fascia's foot at y:
 * one shop every `bay` metres or so, a whole number of them, and the facade's cells one per shop, so the facade
 * shader gives each shop its colours and its sign's shape (render/facades.ts). With `awning`, a canvas awning
 * sloping out 1.3 m over the sidewalk with a valance; always a sign board on the fascia above it. Drawn only at
 * Balanced and High (`SHOP_CODES`, theme/model.ts). Ported in spirit from Slop New York's js/storefront-details.js
 * (MIT, Copyright (c) 2026 Mr.doob; the license in full in render/slop-newyork-license.txt): its shed awning's slope and valance,
 * without its lettering, its blade signs and its lights.
 */
function shopfront(b: ModelBuilder, x0: number, x1: number, front: number, y: number, bay: number, awning: boolean, first = 0): void {
  const shops = Math.max(1, Math.round((x1 - x0) / bay));
  const shop = (floor: number): Facade => ({ kind: FACADE.shop, spacing: (x1 - x0) / shops, floor, first });
  const { awning: canvas, sign } = SHOP_SURFACE;
  if (awning) {
    const top = y - 0.15;
    const low = top - 0.7;
    const out = front + 1.3;
    // The slope, seen from above and from below, and the valance: across every shop, each its own colour by the facade.
    b.face([[x0, top, front], [x1, top, front], [x1, low, out], [x0, low, out]], canvas, [(x0 + x1) / 2, low - 1, front], shop(top - low), low);
    // The underside 3 cm under the slope, so from above the slope is always nearer.
    b.face([[x0, top - 0.03, front], [x0, low - 0.03, out], [x1, low - 0.03, out], [x1, top - 0.03, front]], canvas, [(x0 + x1) / 2, top + 1, out], shop(top - low), low - 0.03);
    // Its ends closed, so nothing is seen between the slope and the underside.
    // Each end one cell across, the colour of the shop at that end.
    for (const [x, end] of [[x0, first], [x1, first + shops - 1]] as const) {
      b.face([[x, top, front], [x, low, out], [x, low - 0.03, out], [x, top - 0.03, front]], canvas, [(x0 + x1) / 2, (top + low) / 2, (front + out) / 2], { kind: FACADE.shop, spacing: out - front, floor: top - low, first: end }, low - 0.03);
    }
    b.box(x0, x1, low - 0.28, low, out - 0.03, out, canvas, canvas, shop(0.28));
  }
  // The sign board on the fascia, a little proud of it.
  b.box(x0, x1, y + 0.05, y + 0.6, front, front + 0.08, sign, sign, shop(0.55));
}

/** A small box on a roof: a plant room or a stair head. */
function plantRoom(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number, y: number, h: number): void {
  b.box(x0, x1, y, y + h, z0, z1, TRIM, TRIM);
}

// The kits.

export interface HouseVariant {
  floors: 1 | 2;
  /** `gable` has its ridge along the road, `side-gable` a gable end to the road. */
  roof: "gable" | "hip" | "side-gable";
  porch: boolean;
  garage: boolean;
  /** Metres from the road to the front wall. */
  front: number;
  /** Metres between windows. */
  spacing: number;
  /** Share of the width beside the garage the house takes on a lot two cells wide; the rest is a side yard. */
  cover: number;
  /** Most metres the house reaches back from its front wall. */
  deep: number;
  /** Garage and drive on the left, not the right. */
  mirror: boolean;
  /** A gabled wing a step forward of the front wall, at the end away from the garage. Ridge along the road only. */
  wing: boolean;
  chimney: boolean;
  /** Spots in its yard where the decoration plants trees (M5.5-09). */
  trees: boolean;
}

/** A rectangle in a model's frame: x0, x1, z0, z1. */
type Rect = readonly [number, number, number, number];

/**
 * Leaves a spot for a yard tree of crown radius `r` at (x, z) if the crown
 * clears `body`, the building with its eaves, porch and garage, by 0.3 m and
 * the trunk stands off every drive and path (M5.5-09). Returns whether it did.
 */
function treeSpot(b: ModelBuilder, body: Rect, paved: readonly Rect[], x: number, z: number, r: number): boolean {
  const [x0, x1, z0, z1] = body;
  const clear = x + r <= x0 - 0.3 || x - r >= x1 + 0.3 || z + r <= z0 - 0.3 || z - r >= z1 + 0.3;
  const onPaving = paved.some(([a, c, e, f]) => x >= a - 0.8 && x <= c + 0.8 && z >= e - 0.8 && z <= f + 0.8);
  if (!clear || onPaving) return false;
  b.treeSpot(x, z, r);
  return true;
}

/**
 * The spots for a lot's yard trees: in the back yard at the side `side` (-1
 * or 1) and, on a lot wide enough, at the other side too; and in the front
 * yard at each side where it has room. Each stays inside the lot. The
 * decoration plants one to three of them (render/decor.ts, `yardTrees`).
 */
function treeSpots(b: ModelBuilder, lot: Lot, body: Rect, paved: readonly Rect[], side: -1 | 1): void {
  const back = body[2] + lot.d / 2;
  const r = Math.min(2.6, (back - 1.2) / 2, lot.w / 2 - 0.6);
  if (r >= 1.4) {
    const z = -lot.d / 2 + 0.4 + r;
    const x = lot.w / 2 - 0.4 - r;
    treeSpot(b, body, paved, side * x, z, r);
    if (lot.w >= 14) treeSpot(b, body, paved, -side * x, z, r * 0.85);
  }
  const f = Math.min(1.8, lot.w / 2 - 0.6, (lot.d / 2 - body[3] - 0.4) / 2);
  if (f < 1.2) return;
  const z = lot.d / 2 - 0.4 - f;
  for (const s of [side, -side]) treeSpot(b, body, paved, s * (lot.w / 2 - 0.4 - f), z, f);
}

/** Where a house or plex stands on its lot, for the ground round it. */
interface Yard {
  /** The building's walls, with its garages: x0..x1 along the road, z0 at the back to z1 at the front. */
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** Where the back yard's fence or hedge comes in to meet the building's sides. */
  zc: number;
  /** Each front door's x, and the z its step comes out to. */
  doors: readonly number[];
  step: number;
  /** A hedge round the back yard, not a fence. */
  hedge: boolean;
}

/**
 * A house's or plex's lot (M5.5-09): a lawn over all of it, a path from each
 * door to the sidewalk unless a drive runs there, and a fence or a hedge
 * round the back yard, along the back and up both sides, and in to the
 * building's walls behind the drives. Returns the paths. Slop New York has
 * no suburbs: written here, from the vertical slice's (M5.5-02).
 */
function houseLot(b: ModelBuilder, lot: Lot, yard: Yard, drives: readonly Rect[]): Rect[] {
  const hw = lot.w / 2;
  const hd = lot.d / 2;
  lotCover(b, lot, LAWN);
  const paths: Rect[] = [];
  for (const door of yard.doors) {
    const p: Rect = [door - 0.55, door + 0.55, yard.step, hd];
    if (drives.some(([a, c]) => p[1] > a - 0.2 && p[0] < c + 0.2)) continue;
    b.box(p[0], p[1], -BASE_DEPTH, 0.1, p[2], p[3], PAVING, PAVING);
    paths.push(p);
  }
  const run = (x0: number, x1: number, z0: number, z1: number) => {
    if (yard.hedge) b.box(x0 - 0.3, x1 + 0.3, 0, 1.25, z0 - 0.3, z1 + 0.3, HEDGE, HEDGE);
    else b.box(x0, x1, 0, 1.6, z0, z1, FENCE, FENCE);
  };
  const t = 0.04;
  const e = yard.hedge ? 0.55 : 0.12;
  const zc = yard.zc;
  run(-hw + e, hw - e, -hd + e - t, -hd + e + t);
  run(-hw + e - t, -hw + e + t, -hd + e, zc);
  run(hw - e - t, hw - e + t, -hd + e, zc);
  if (yard.x0 > -hw + e + 0.3) run(-hw + e, yard.x0, zc - t, zc + t);
  if (yard.x1 < hw - e - 0.3) run(yard.x1, hw - e, zc - t, zc + t);
  return paths;
}

/** A porch across x0..x1 in front of a wall at z1: a deck, a roof on two posts. */
function porch(b: ModelBuilder, x0: number, x1: number, z1: number): void {
  b.box(x0, x1, -BASE_DEPTH, BASE_TOP + 0.15, z1, z1 + 1.8, TRIM, TRIM);
  b.box(x0, x1, 2.6, 2.85, z1, z1 + 1.9, TRIM, ROOF);
  b.box(x0, x0 + 0.2, BASE_TOP, 2.6, z1 + 1.6, z1 + 1.8, TRIM, null);
  b.box(x1 - 0.2, x1, BASE_TOP, 2.6, z1 + 1.6, z1 + 1.8, TRIM, null);
}

/**
 * Two steps down from a porch or a stoop whose deck is `high` metres up, its front at z, to a door at x (M5.5-12),
 * `wide` across. Steps, so only Balanced and High draw them (theme/model.ts, `STEP_CODE`).
 */
function steps(b: ModelBuilder, x: number, z: number, high: number, wide = 1.4): void {
  const tread = 0.3;
  for (let k = 1; k <= 2; k++) b.box(x - wide / 2, x + wide / 2, -BASE_DEPTH, (high * (3 - k)) / 3, z, z + tread * k, STEP_CODE, STEP_CODE);
}

/** A garage over x0..x1 with its front at z1, and its drive to the road at `road`. Returns the drive. */
function garage(b: ModelBuilder, x0: number, x1: number, z1: number, road: number): Rect {
  const z0 = z1 - 6.5;
  base(b, x0, x1, z0, z1);
  b.box(x0, x1, BASE_TOP, 3, z0, z1, CLADDING, null, facade(FACADE.doors, 3.6, 3));
  b.gable(x0, x1, z0, z1, 3, 1.2, false, SHINGLES, CLADDING, 0.25);
  return drive(b, x0 + 0.3, x1 - 0.3, z1, road);
}

/** A drive's least width and length for a car to park on it, and its most width, past which it is a forecourt, in metres (M5.5-10). */
const PARKS_ON = { wide: 1.9, long: 6, most: 4.6 } as const;

/**
 * A drive or a path over x0..x1 from z0 to the road at z1, where it meets the road (M5.5-10). One a car fits on,
 * and no wider than a drive, has a spot for a car at its end away from the road, nose in.
 */
function drive(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number): Rect {
  paving(b, x0, x1, z0, z1);
  b.driveMouth(x0, x1, z1);
  const wide = x1 - x0;
  const long = Math.abs(z1 - z0);
  if (wide >= PARKS_ON.wide && wide <= PARKS_ON.most && long >= PARKS_ON.long) {
    const into = z1 > z0 ? -1 : 1;
    // Half a metre from the drive's far end, or in its middle where it is only a little longer than a van.
    b.carSpot((x0 + x1) / 2, z0 - into * Math.min(2.85, long / 2), (into * Math.PI) / 2, CAR_SPOT.drive);
  }
  return [x0, x1, z0, z1];
}

/** A chimney of brick in the trim colour, at (x, z), from inside the walls to above the ridge at `ridge`. */
function chimney(b: ModelBuilder, x: number, z: number, wallTop: number, ridge: number): void {
  b.box(x - 0.45, x + 0.45, wallTop - 0.5, ridge + 0.7, z - 0.45, z + 0.45, TRIM, TRIM);
}

/** Where a chimney stands on a roof over x0..x1, z0..z1: on the ridge, near the end away from a house's wing. */
function chimneyAt(roof: HouseVariant["roof"], x0: number, x1: number, z0: number, z1: number): [number, number] {
  if (roof === "gable") return [x1 - 1.1, (z0 + z1) / 2];
  if (roof === "side-gable") return [(x0 + x1) / 2, z0 + 1.1];
  return [(x0 + x1) / 2, (z0 + z1) / 2];
}

/** The walls and roof of a house-sized block over x0..x1, z0..z1, `floors` high, its ridge `pitch` metres up per metre of its narrower side. Returns the top of its walls and of its ridge. */
function houseBlock(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number, floors: number, roof: HouseVariant["roof"], pitch: number, spacing: number): { top: number; ridge: number } {
  const storey = 2.9;
  const top = BASE_TOP + floors * storey;
  base(b, x0, x1, z0, z1);
  b.box(x0, x1, BASE_TOP, top, z0, z1, CLADDING, null, facade(FACADE.windows, spacing, storey));
  const rise = Math.min(x1 - x0, z1 - z0) * pitch;
  if (roof === "hip") b.hip(x0, x1, z0, z1, top, rise, SHINGLES);
  else b.gable(x0, x1, z0, z1, top, rise, roof === "gable", SHINGLES, CLADDING);
  return { top, ridge: top + rise };
}

/**
 * A gabled wing over x0..x1 stepping forward of a front wall at z1 to
 * `front`, reaching back to the middle of the block at `zm` under a ridge
 * lower than the block's, so it meets the block's roof.
 */
function wing(b: ModelBuilder, x0: number, x1: number, zm: number, front: number, top: number, ridge: number, spacing: number): void {
  base(b, x0, x1, zm, front);
  b.box(x0, x1, BASE_TOP, top, zm, front, CLADDING, null, facade(FACADE.windows, spacing, 2.9));
  b.gable(x0, x1, zm, front, top, Math.min((x1 - x0) * 0.5, (ridge - top) * 0.85), false, SHINGLES, CLADDING, 0.3);
}

/** A model turned over left to right: x negated, and each triangle wound the other way so it still faces out. */
function mirrored(m: ModelArrays): ModelArrays {
  const positions = m.positions.slice();
  const normals = m.normals.slice();
  for (let v = 0; v < positions.length; v += 3) {
    positions[v] = -(positions[v] ?? 0);
    normals[v] = -(normals[v] ?? 0);
  }
  const indices = m.indices.slice();
  for (let k = 0; k + 2 < indices.length; k += 3) {
    const t = indices[k + 1] ?? 0;
    indices[k + 1] = indices[k + 2] ?? 0;
    indices[k + 2] = t;
  }
  const treeSpots = m.treeSpots?.slice();
  for (let k = 0; treeSpots && k < treeSpots.length; k += 3) treeSpots[k] = -(treeSpots[k] ?? 0);
  const smokeSpots = m.smokeSpots?.slice();
  for (let k = 0; smokeSpots && k < smokeSpots.length; k += SMOKE_SPOT_STRIDE) smokeSpots[k] = -(smokeSpots[k] ?? 0);
  // A car's nose turned over too: from +x toward +z by h becomes by pi - h.
  const carSpots = m.carSpots?.slice();
  for (let k = 0; carSpots && k + 2 < carSpots.length; k += CAR_SPOT_STRIDE) {
    carSpots[k] = -(carSpots[k] ?? 0);
    carSpots[k + 2] = Math.PI - (carSpots[k + 2] ?? 0);
  }
  const bayRows = m.bayRows?.slice();
  for (let k = 0; bayRows && k + BAY_ROW_STRIDE <= bayRows.length; k += BAY_ROW_STRIDE) {
    const x0 = bayRows[k] ?? 0;
    bayRows[k] = -(bayRows[k + 1] ?? 0);
    bayRows[k + 1] = -x0;
    bayRows[k + 3] = Math.PI - (bayRows[k + 3] ?? 0);
  }
  // A trailer's front and a stack's doors turned over the same way.
  const facing = (list: Float32Array | undefined, stride: number) => {
    const out = list?.slice();
    for (let k = 0; out && k + stride <= out.length; k += stride) {
      out[k] = -(out[k] ?? 0);
      out[k + 2] = Math.PI - (out[k + 2] ?? 0);
    }
    return out;
  };
  const trailerSpots = facing(m.trailerSpots, TRAILER_SPOT_STRIDE);
  const containerSpots = facing(m.containerSpots, CONTAINER_SPOT_STRIDE);
  const driveMouths = m.driveMouths?.slice();
  for (let k = 0; driveMouths && k + 2 < driveMouths.length; k += 3) {
    const x0 = driveMouths[k] ?? 0;
    driveMouths[k] = -(driveMouths[k + 1] ?? 0);
    driveMouths[k + 1] = -x0;
  }
  // Each roof, solid and wall: its x0..x1 turned over.
  const turned = (list: Float32Array | undefined, stride: number) => {
    const out = list?.slice();
    for (let k = 0; out && k + stride <= out.length; k += stride) {
      const x0 = out[k] ?? 0;
      out[k] = -(out[k + 1] ?? 0);
      out[k + 1] = -x0;
    }
    return out;
  };
  const roofs = turned(m.roofs, ROOF_STRIDE);
  const solids = turned(m.solids, SOLID_STRIDE);
  const walls = turned(m.walls, WALL_STRIDE);
  return { ...m, positions, normals, indices, ...(roofs ? { roofs } : {}), ...(solids ? { solids } : {}), ...(walls ? { walls } : {}), ...(treeSpots ? { treeSpots } : {}), ...(smokeSpots ? { smokeSpots } : {}), ...(carSpots ? { carSpots } : {}), ...(bayRows ? { bayRows } : {}), ...(driveMouths ? { driveMouths } : {}), ...(trailerSpots ? { trailerSpots } : {}), ...(containerSpots ? { containerSpots } : {}) };
}

/** A detached house with a yard, often a porch, a garage on a drive and trees. */
export function house(lot: Lot, v: HouseVariant): ModelArrays {
  const b = new ModelBuilder();
  const hasGarage = v.garage && lot.w >= 12;
  const side = Math.min(1.5, lot.w * 0.1);
  const x0 = -lot.w / 2 + side;
  const room = lot.w / 2 - side - (hasGarage ? 4 : 0);
  const x1 = x0 + (room - x0) * (lot.w >= 12 ? v.cover : 1);
  const z1 = lot.d / 2 - Math.min(v.front, lot.d * 0.3);
  const z0 = Math.max(-lot.d / 2 + Math.max(2, lot.d * 0.2), z1 - v.deep);
  const { top, ridge } = houseBlock(b, x0, x1, z0, z1, v.floors, v.roof, 0.38, v.spacing);
  // The frontmost wall, eave or porch, and the far end of anything built.
  let front = z1 + 0.4;
  let right = x1 + 0.4;
  let p0 = x0 + 0.6;
  if (v.wing && v.roof === "gable" && x1 - x0 >= 8) {
    const w1 = x0 + 0.6 + Math.min(5, (x1 - x0) * 0.42);
    wing(b, x0 + 0.6, w1, (z0 + z1) / 2, z1 + 2.2, top, ridge, v.spacing);
    p0 = w1 + 0.3;
    front = z1 + 2.5;
  }
  const p1 = Math.min(x1 - 0.6, p0 + Math.max(3, (x1 - x0) * 0.45));
  const porched = v.porch && p1 - p0 >= 2;
  if (porched) {
    porch(b, p0, p1, z1);
    front = Math.max(front, z1 + 1.9);
  }
  if (v.chimney) {
    const [cx, cz] = chimneyAt(v.roof, x0, x1, z0, z1);
    chimney(b, cx, cz, top, ridge);
  }
  const drives: Rect[] = [];
  if (hasGarage) {
    // Clear of the house by more than the garage's eave, so its gable end does not lie on the house's wall.
    const g0 = x1 + 0.3;
    drives.push(garage(b, g0, g0 + 3.6, z1, lot.d / 2));
    right = g0 + 3.85;
  } else if (room - x1 >= 2.6) {
    // A parking pad beside the house.
    drives.push(drive(b, x1 + 0.6, x1 + 2.6, z1 - 3, lot.d / 2));
  } else {
    // No room beside the house: the drive is a parking pad in the front yard.
    drives.push(drive(b, x0 + 0.4, x0 + 3, porched || front > z1 + 0.4 ? front - 0.4 : z1, lot.d / 2));
  }
  // Steps down to the path, unless a parking pad in the front yard comes up to the porch there.
  const door = (p0 + p1) / 2;
  if (porched && !drives.some(([a, c, e, f]) => door + 0.7 > a && door - 0.7 < c && Math.max(e, f) > z1 + 1.8)) steps(b, door, z1 + 1.8, BASE_TOP + 0.15);
  const garageBack = hasGarage ? z1 - 6.5 : Infinity;
  const zc = Math.max(z0 + 0.5, z1 - 3.5);
  const paths = houseLot(b, lot, { x0, x1: garageBack <= zc ? right : x1, z0, z1, zc, doors: [porched ? (p0 + p1) / 2 : (x0 + x1) / 2], step: porched ? z1 + 1.8 : z1, hedge: v.chimney }, drives);
  if (v.trees) treeSpots(b, lot, [x0 - 0.4, right, z0 - 0.4, front], [...drives, ...paths], -1);
  const m = b.build();
  return v.mirror ? mirrored(m) : m;
}

export interface PlexVariant {
  floors: 1 | 2;
  /** Most metres of road front the block takes. */
  width: number;
  /** Most metres it reaches back from its front wall. */
  deep: number;
  roof: HouseVariant["roof"];
  /** Metres the ridge rises per metre of the block's narrower side: about 0.5 makes an attic floor. */
  pitch: number;
  /** A porch at each end, one in the middle, or one across the whole front. */
  entries: "ends" | "middle" | "full";
  /** A garage at each end on its own drive. */
  garages: boolean;
  /** A gabled wing a step forward at each end. Ridge along the road only. */
  wings: boolean;
  front: number;
  spacing: number;
  chimney: boolean;
  /** Spots in its yard where the decoration plants trees (M5.5-09). */
  trees: boolean;
}

/**
 * A duplex, triplex or fourplex built as one large house (issue #503): one
 * block of at most two floors under a pitched roof, with its units' doors
 * on porches and their drives beside it, as R1 zones that allow plexes ask.
 */
export function plex(lot: Lot, v: PlexVariant): ModelArrays {
  const b = new ModelBuilder();
  const side = Math.min(1.5, lot.w * 0.1);
  // Room at each end for a garage, a drive at each end for two front doors, or one drive.
  const ends = v.garages ? 4.2 : v.entries === "ends" ? 2.9 : 0;
  const one = !v.garages && v.entries !== "ends";
  const w = Math.min(v.width, lot.w - 2 * (side + ends) - (one ? 2.9 : 0));
  const x0 = -w / 2 + (one ? 1.45 : 0);
  const x1 = x0 + w;
  const z1 = lot.d / 2 - Math.min(v.front, lot.d * 0.3);
  const z0 = Math.max(-lot.d / 2 + Math.max(2, lot.d * 0.2), z1 - v.deep);
  const { top, ridge } = houseBlock(b, x0, x1, z0, z1, v.floors, v.roof, v.pitch, v.spacing);
  let front = z1 + 0.4;
  let left = x0 - 0.4;
  let right = x1 + 0.4;
  let p0 = x0 + 0.6;
  let p1 = x1 - 0.6;
  if (v.wings && v.roof === "gable" && w >= 12) {
    const ww = Math.min(4.5, w * 0.28);
    wing(b, x0 + 0.6, x0 + 0.6 + ww, (z0 + z1) / 2, z1 + 2.2, top, ridge, v.spacing);
    wing(b, x1 - 0.6 - ww, x1 - 0.6, (z0 + z1) / 2, z1 + 2.2, top, ridge, v.spacing);
    p0 += ww + 0.3;
    p1 -= ww + 0.3;
    front = z1 + 2.5;
  }
  let doors: number[];
  if (v.entries === "full") {
    porch(b, p0, p1, z1);
    doors = [p0 + 1.5, p1 - 1.5];
  } else if (v.entries === "middle") {
    porch(b, -2 + (x0 + x1) / 2, 2 + (x0 + x1) / 2, z1);
    doors = [(x0 + x1) / 2];
  } else {
    const each = Math.min(3.2, (p1 - p0) / 2 - 0.5);
    porch(b, p0, p0 + each, z1);
    porch(b, p1 - each, p1, z1);
    doors = [p0 + each / 2, p1 - each / 2];
  }
  front = Math.max(front, z1 + 1.9);
  for (const door of doors) steps(b, door, z1 + 1.8, BASE_TOP + 0.15, 1.2);
  if (v.chimney) {
    const [cx, cz] = chimneyAt(v.roof, x0, x1, z0, z1);
    chimney(b, v.roof === "gable" ? (x0 + x1) / 2 : cx, cz, top, ridge);
  }
  const drives: Rect[] = [];
  if (v.garages) {
    drives.push(garage(b, x0 - 3.9, x0 - 0.3, z1, lot.d / 2), garage(b, x1 + 0.3, x1 + 3.9, z1, lot.d / 2));
    left = x0 - 4.15;
    right = x1 + 4.15;
  } else {
    drives.push(drive(b, x0 - 2.6, x0 - 0.6, z1 - 4, lot.d / 2));
    if (!one) drives.push(drive(b, x1 + 0.6, x1 + 2.6, z1 - 4, lot.d / 2));
  }
  const zc = Math.max(z0 + 0.5, z1 - (v.garages ? 6.8 : 4.5));
  const paths = houseLot(b, lot, { x0: left + 0.4, x1: right - 0.4, z0, z1, zc, doors, step: z1 + 1.8, hedge: v.chimney }, drives);
  if (v.trees) treeSpots(b, lot, [left, right, z0 - 0.4, front], [...drives, ...paths], 1);
  return b.build();
}

export interface RowVariant {
  floors: number;
  /** Metres of road front each unit takes, about. */
  unit: number;
  roof: "gable" | "flat";
  /** Units step back and up in turn, so a row reads as houses. */
  stagger: boolean;
  /** Shops at street level. */
  shops: boolean;
  front: number;
  spacing: number;
}

/**
 * A row of units side by side: townhomes, shops with flats over them. Townhomes stand on a lawn with a path from
 * each stoop and a fence round each back yard; shops on `ground` behind a paved front.
 */
export function row(lot: Lot, v: RowVariant, lotGround: LotGround = "lawn"): ModelArrays {
  const b = new ModelBuilder();
  lotCover(b, lot, v.shops ? GROUND_SURFACE[lotGround] : LAWN);
  const side = lot.w >= 16 ? 0.8 : 0.4;
  const x0 = -lot.w / 2 + side;
  const x1 = lot.w / 2 - side;
  const front = Math.min(v.front, lot.d * 0.3);
  const z1 = lot.d / 2 - front;
  const z0 = Math.max(-lot.d / 2 + Math.min(3, lot.d * 0.15), z1 - 13);
  const units = Math.max(1, Math.round((x1 - x0) / v.unit));
  const each = (x1 - x0) / units;
  const ground = v.shops ? 4.2 : 3;
  // A cornice under each unit's flat roof near the camera at High (M5.5-13).
  const cornice = v.roof === "flat" ? WALL_PARTS.cornice : 0;
  const paved: Rect[] = [];
  for (let i = 0; i < units; i++) {
    const a = x0 + i * each;
    const c = a + each;
    const back = v.stagger && i % 2 === 1 ? 0.8 : 0;
    const extra = v.stagger ? ((i * 5 + 2) % 3) * 0.5 : 0;
    const uz1 = z1 - back;
    const top = BASE_TOP + ground + (v.floors - 1) * 3 + extra;
    base(b, a, c, z0, uz1);
    if (v.shops) {
      b.box(a, c, BASE_TOP, BASE_TOP + ground, z0, uz1, WALL, null, facade(FACADE.storefront, Math.min(each, 6), ground));
      // The fascia wraps the unit, so none of its faces lies on a wall of storefronts.
      b.box(a - 0.1, c + 0.1, BASE_TOP + ground - 0.35, BASE_TOP + ground, z0 - 0.1, uz1 + 0.5, TRIM, TRIM);
      // One shop a unit, each counted from its place in the row so the units' shops differ.
      shopfront(b, a, c, uz1 + 0.5, BASE_TOP + ground - 0.35, Math.max(each, 4), true, i);
      if (v.floors > 1) b.box(a, c, BASE_TOP + ground, top, z0, uz1, WALL, null, facade(FACADE.windows, v.spacing, 3), cornice);
    } else {
      b.box(a, c, BASE_TOP, top, z0, uz1, CLADDING, null, facade(FACADE.windows, v.spacing, 3), cornice);
    }
    // No eave along the row: a unit's eave would hang over its neighbour's slope and leave a slit to see into the roof through.
    // A townhome's walls and roof are a house's (M5.5-12); a row of shops keeps its masonry.
    if (v.roof === "gable") b.gable(a, c, z0, uz1, top, Math.min(each, uz1 - z0) * 0.42, false, v.shops ? ROOF : SHINGLES, v.shops ? WALL : CLADDING, 0);
    else flatRoof(b, a, c, z0, uz1, top, 0.2);
    if (!v.shops) {
      b.box(a + each * 0.2, a + each * 0.2 + 1.4, -BASE_DEPTH, BASE_TOP + 0.2, uz1, uz1 + 1.2, TRIM, TRIM);
      steps(b, a + each * 0.2 + 0.7, uz1 + 1.2, BASE_TOP + 0.2, 1.1);
      b.box(a + each * 0.2 + 0.15, a + each * 0.2 + 1.25, -BASE_DEPTH, 0.1, uz1 + 1.2, lot.d / 2, PAVING, PAVING);
      paved.push([a + each * 0.2 + 0.15, a + each * 0.2 + 1.25, uz1 + 1.2, lot.d / 2]);
      // A parking pad in front of the unit, at the end away from its stoop, where the unit is wide and its front yard deep enough for a car.
      if (each >= 5.5 && lot.d / 2 - uz1 >= 5) paved.push(drive(b, c - 2.9, c - 0.3, uz1, lot.d / 2));
    }
  }
  if (v.shops) paving(b, -lot.w / 2, lot.w / 2, z1 - 0.8, lot.d / 2);
  else if (z0 + lot.d / 2 >= 2) {
    // Each unit's back yard, fenced along the back and from its neighbours'.
    const fence = (fx0: number, fx1: number, fz0: number, fz1: number) => b.box(fx0, fx1, 0, 1.6, fz0, fz1, FENCE, FENCE);
    const zb = -lot.d / 2 + 0.12;
    fence(x0, x1, zb - 0.04, zb + 0.04);
    for (let i = 0; i <= units; i++) fence(x0 + i * each - 0.04, x0 + i * each + 0.04, zb, z0);
    // A spot for a tree in each unit's back yard, where it is deep enough for a small crown.
    const r = Math.min(2, (z0 - zb - 0.6) / 2, each / 2 - 0.4);
    if (r >= 1.2) for (let i = 0; i < units; i++) treeSpot(b, [x0, x1, z0, z1], paved, x0 + (i + 0.5) * each, zb + 0.2 + r, r);
  }
  if (!v.shops) verge(b, lot, 1, paved.map(([a, c]) => [a, c] as const));
  return b.build();
}

export interface BlockVariant {
  floors: number;
  /** What stands at street level. */
  ground: "storefront" | "windows" | "lobby";
  /** The walls above it. */
  upper: "windows" | "curtain" | "bands";
  roof: "flat" | "gable" | "hip";
  /** Metres between windows. */
  spacing: number;
  /** Metres from one floor to the next. */
  storey: number;
  /** Metres from the road to the front wall, and from the lot's sides. */
  front: number;
  side: number;
  /** Share of the lot's depth the building takes, from its front. */
  cover: number;
  /** A plant room on the roof. */
  plant: boolean;
  /** Paving between the building and the road. */
  forecourt: boolean;
  /** Top floors set back from the front and sides, behind a terrace, 0 for none. Flat roofs only. */
  setback?: number;
  /** Balconies on its front and back above the ground floor, near the camera (M5.5-13, #760): flats. */
  balconies?: boolean;
}

/**
 * One block of several floors: apartments, shops, offices, a main street block. Apartments stand on a lawn with a
 * path to the door; the rest on `ground` with a paved front and, where the lot runs back far enough, parking bays
 * behind.
 */
export function block(lot: Lot, v: BlockVariant, ground: LotGround = "parking"): ModelArrays {
  const b = new ModelBuilder();
  lotCover(b, lot, GROUND_SURFACE[ground]);
  const side = Math.min(v.side, lot.w * 0.15);
  const z1 = lot.d / 2 - Math.min(v.front, lot.d * 0.35);
  const z0 = Math.max(-lot.d / 2 + 1, z1 - (lot.d - 1) * v.cover);
  // Where the lot runs back far enough behind the building for a row of bays and its aisle, and is wide enough to
  // spare a lane down one side to reach them, cars park behind; a narrower or shallower lot parks none.
  const parks = ground !== "plaza" && lot.w >= 24 && z0 + lot.d / 2 - 1 >= BAY.deep + BAY.aisle + 0.5;
  const LANE = 4.5;
  const x0 = -lot.w / 2 + side;
  const x1 = lot.w / 2 - (parks ? Math.max(side, LANE) : side);
  const groundH = v.ground === "storefront" ? 4.5 : v.ground === "lobby" ? 4.2 : v.storey;
  const top = BASE_TOP + groundH + (v.floors - 1) * v.storey;
  base(b, x0, x1, z0, z1);
  const groundFacade = v.ground === "windows" ? facade(FACADE.windows, v.spacing, v.storey) : facade(v.ground === "lobby" ? FACADE.curtain : FACADE.storefront, 5, groundH);
  // The parts near the camera (M5.5-13): an entrance where the ground floor is not shops, a cornice under a flat roof
  // over masonry, and balconies on flats, glass walls included (#760).
  const masonry = v.upper === "windows" && v.roof === "flat";
  const balconies = v.balconies ? WALL_PARTS.balconies : 0;
  const entrance = v.ground === "storefront" ? 0 : WALL_PARTS.entrance;
  const onlyFloor = v.floors > 1 ? 0 : (v.ground === "windows" && v.roof === "flat" ? WALL_PARTS.cornice : 0);
  b.box(x0, x1, BASE_TOP, BASE_TOP + groundH, z0, z1, WALL, null, groundFacade, entrance | onlyFloor);
  if (v.ground === "storefront") {
    // A canopy over the shops, at every preset, and at Balanced and High each shop's sign along its front.
    b.box(x0 - 0.1, x1 + 0.1, BASE_TOP + groundH - 0.45, BASE_TOP + groundH, z1, z1 + 1.2, TRIM, TRIM);
    shopfront(b, x0, x1, z1 + 1.2, BASE_TOP + groundH - 0.5, 5, false);
  }
  const upper = facadeOf(v.upper, v.spacing, v.storey);
  // The top floors set back keep at least one floor in front of them.
  const back = v.roof === "flat" ? Math.max(0, Math.min(v.setback ?? 0, v.floors - 2)) : 0;
  const lowTop = top - back * v.storey;
  if (v.floors > 1) b.box(x0, x1, BASE_TOP + groundH, lowTop, z0, z1, WALL, null, upper, (masonry ? WALL_PARTS.cornice : 0) | balconies);
  // The outline of the top floors, and the height of their roof.
  let [r0, r1, q0, q1, roofY] = [x0, x1, z0, z1, top];
  if (back > 0) {
    const inset = Math.min(3, (x1 - x0) * 0.15, (z1 - z0) * 0.2);
    flatRoof(b, x0, x1, z0, z1, lowTop, 0.25);
    [r0, r1, q0, q1, roofY] = [x0 + inset, x1 - inset, z0 + inset * 0.5, z1 - inset, top + 0.4];
    b.box(r0, r1, lowTop + 0.4, roofY, q0, q1, WALL, null, upper, masonry ? WALL_PARTS.cornice : 0);
  }
  const rise = Math.min(x1 - x0, z1 - z0) * 0.3;
  if (v.roof === "gable") b.gable(x0, x1, z0, z1, top, rise, true, ROOF, WALL);
  else if (v.roof === "hip") b.hip(x0, x1, z0, z1, top, rise, ROOF);
  else flatRoof(b, r0, r1, q0, q1, roofY);
  if (v.plant && v.roof === "flat") {
    const w = (r1 - r0) * 0.3;
    const d = (q1 - q0) * 0.3;
    const xm = (r0 + r1) / 2;
    const zm = (q0 + q1) / 2;
    plantRoom(b, xm - w / 2, xm + w / 2, zm - d / 2, zm + d / 2, roofY + 0.4, 2.6);
  }
  const paved: Rect[] = [];
  if (ground !== "lawn") paving(b, -lot.w / 2, lot.w / 2, z1, lot.d / 2);
  else paved.push(v.forecourt ? drive(b, x0, x1, z1, lot.d / 2) : drive(b, -1, 1, z1, lot.d / 2));
  if (parks) {
    // The lane from the road down the building's side, and the car park behind it.
    const lane: Rect = [lot.w / 2 - LANE + 0.3, lot.w / 2 - 0.5, z0 - 0.5, lot.d / 2];
    if (ground === "lawn") paved.push(asphalt(b, ...lane), asphalt(b, -lot.w / 2 + 0.5, lot.w / 2 - 0.5, -lot.d / 2 + 0.5, z0 - 0.5));
    else {
      paved.push(lane);
      b.driveMouth(lane[0], lane[1], lot.d / 2);
    }
    carPark(b, x0, x1, z0 - 0.5, -lot.d / 2 + 0.5);
  }
  if (ground === "lawn") {
    verge(b, lot, 1, paved.map(([a, c]) => [a, c] as const));
    treeSpots(b, lot, [x0, x1, z0, z1], paved, -1);
  }
  return b.build();
}

export interface TowerVariant {
  /** Floors of the podium, 0 for none. */
  podium: number;
  /** Shops in the podium's street level. */
  shops: boolean;
  floors: number;
  /** Share of the podium's width and depth the tower takes. */
  share: number;
  curtain: boolean;
  /** Ribbons of glass along each floor, where `curtain` is false. */
  bands?: boolean;
  spacing: number;
  storey: number;
  /** What tops the tower: a flat roof with a plant room, a narrower top storey, a mast, or a pyramid. */
  crown: "flat" | "step" | "mast" | "pyramid";
  /** Times the tower steps in on its way up, 0 to 2. */
  setbacks?: number;
  /** Two slabs side by side, one shorter than the other, in place of one shaft. */
  split?: boolean;
  /** Balconies on the shaft's front and back, near the camera (M5.5-13, #760): flats, glass walls included. */
  balconies?: boolean;
}

/** A tower, alone on its lot or on a podium, on a paved plaza. */
export function tower(lot: Lot, v: TowerVariant): ModelArrays {
  const b = new ModelBuilder();
  lotCover(b, lot, PAVING);
  const x0 = -lot.w / 2 + 2;
  const x1 = lot.w / 2 - 2;
  const z1 = lot.d / 2 - 3;
  const z0 = -lot.d / 2 + 2;
  let y = BASE_TOP;
  base(b, x0, x1, z0, z1);
  if (v.podium > 0) {
    const ground = 4.5;
    b.box(x0, x1, y, y + ground, z0, z1, WALL, null, facade(v.shops ? FACADE.storefront : FACADE.curtain, v.shops ? 5 : 1.8, ground), v.shops ? 0 : WALL_PARTS.entrance);
    if (v.shops) shopfront(b, x0, x1, z1, y + ground - 0.9, 5, true);
    y += ground;
    if (v.podium > 1) {
      b.box(x0, x1, y, y + (v.podium - 1) * 4, z0, z1, WALL, null, facade(FACADE.windows, 4, 4), WALL_PARTS.cornice);
      y += (v.podium - 1) * 4;
    }
    flatRoof(b, x0, x1, z0, z1, y + 0.1, 0.3);
    y += 0.5;
  }
  const tw = (x1 - x0) * (v.podium > 0 ? v.share : 1);
  const td = (z1 - z0) * (v.podium > 0 ? v.share : 1);
  const tz = v.podium > 0 ? z0 + (z1 - z0 - td) * 0.35 + td / 2 : (z0 + z1) / 2;
  const t0 = -tw / 2;
  const t1 = tw / 2;
  const u0 = tz - td / 2;
  const u1 = tz + td / 2;
  const walls = facadeOf(v.curtain ? "curtain" : v.bands ? "bands" : "windows", v.spacing, v.storey);
  // The shaft's parts near the camera (M5.5-13): balconies on flats, glass walls included (#760), an
  // entrance at the foot of a shaft that stands on the plaza, and a cornice at the top of masonry.
  const balconies = v.balconies ? WALL_PARTS.balconies : 0;
  const foot = v.podium > 0 ? 0 : WALL_PARTS.entrance;
  const cornice = !v.curtain && !v.bands && v.crown !== "pyramid" ? WALL_PARTS.cornice : 0;
  // The outline of the shaft's top, which the crown stands on, and its height.
  let [r0, r1, q0, q1] = [t0, t1, u0, u1];
  let top = y + v.floors * v.storey;
  if (v.split) {
    // The shorter slab beside the tall one, a little shallower.
    const xm = t0 + tw * 0.56;
    const low = y + Math.max(2, Math.round(v.floors * 0.6)) * v.storey;
    const inset = td * 0.08;
    b.box(xm, t1, y, low, u0 + inset, u1 - inset, WALL, null, walls, balconies | cornice);
    flatRoof(b, xm, t1, u0 + inset, u1 - inset, low + 0.2, 0.3);
    b.box(t0, xm, y, top, u0, u1, WALL, null, walls, balconies | foot | cornice);
    r1 = xm;
  } else {
    // Each tier but the last is about a fifth of the floors less, then steps in.
    const tiers = Math.max(0, Math.min(2, v.setbacks ?? 0)) + 1;
    let floors = v.floors;
    let at = y;
    for (let k = 0; k < tiers; k++) {
      const last = k === tiers - 1;
      const these = last ? floors : Math.min(floors - 1, Math.max(2, Math.round(v.floors * (k === 0 ? 1 - 0.22 * (tiers - 1) : 0.22))));
      floors -= these;
      b.box(r0, r1, at, at + these * v.storey, q0, q1, WALL, null, walls, balconies | (k === 0 ? foot : 0) | (last ? cornice : 0));
      at += these * v.storey;
      if (last) break;
      flatRoof(b, r0, r1, q0, q1, at + 0.2, 0.3);
      at += 0.6;
      const ix = (r1 - r0) * 0.13;
      const iz = (q1 - q0) * 0.13;
      [r0, r1, q0, q1] = [r0 + ix, r1 - ix, q0 + iz, q1 - iz];
    }
    top = at;
  }
  const rw = r1 - r0;
  const rd = q1 - q0;
  const xm = (r0 + r1) / 2;
  const zm = (q0 + q1) / 2;
  // Every crown closes the shaft's top: a roof the camera cannot see past. Its roof kit keeps clear of the crown's
  // plant room, steps or pyramid, as of any solid (theme/model.ts, `solids`).
  flatRoof(b, r0, r1, q0, q1, top + 0.2, 0.3);
  if (v.crown === "step") {
    b.box(r0 + 1.2, r1 - 1.2, top + 0.6, top + 0.6 + v.storey * 1.5, q0 + 1.2, q1 - 1.2, TRIM, null, facade(FACADE.windows, v.spacing, v.storey));
    flatRoof(b, r0 + 1.2, r1 - 1.2, q0 + 1.2, q1 - 1.2, top + 0.6 + v.storey * 1.5 + 0.3, 0.25);
  } else if (v.crown === "pyramid") {
    b.hip(r0, r1, q0, q1, top + 0.6, Math.min(rw, rd) * 0.45, ROOF, 0);
  } else {
    plantRoom(b, r0 + rw * 0.3, r1 - rw * 0.3, q0 + rd * 0.3, q1 - rd * 0.3, top + 0.6, 3);
    if (v.crown === "mast") b.prism(xm, zm, 0.4, top + 3.6, top + 3.6 + Math.max(8, v.floors * 0.6), 6, TRIM, TRIM);
  }
  return b.build();
}

export interface ShedVariant {
  height: number;
  roof: "flat" | "gable" | "saw";
  /** Share of the lot's depth the building takes. */
  cover: number;
  /** What its front wall shows. */
  front: "storefront" | "doors" | "windows" | "curtain" | "bands";
  /** Paving: a car park in front, or a yard beside the building. */
  lot: "front" | "yard" | "none";
  /** A small office block at the front corner. */
  office: boolean;
  chimneys: number;
  /** It stands on a through-lot (M2-14), with a road at its back as well as its front: a lane beside it joins the two. */
  through?: boolean;
}

/**
 * A low, wide building: a workshop, a warehouse, a factory, a store, a mall. It stands on `ground`, asphalt or a
 * concrete yard, with parking bays in a car park in front, and a grass verge along the sidewalk broken where a drive
 * comes in. On a through-lot a lane runs beside it, or its yard does, to a second drive from the road at its back.
 */
export function shed(lot: Lot, v: ShedVariant, ground: LotGround = "parking", metal = false): ModelArrays {
  const b = new ModelBuilder();
  lotCover(b, lot, GROUND_SURFACE[ground]);
  // A lot one cell wide has no room for a yard beside the shed and a drive into it.
  const yard = v.lot === "yard" && lot.w >= 16;
  const lane = v.through && !yard ? 9 : 0;
  const x0 = -lot.w / 2 + 1;
  const x1 = lot.w / 2 - 1 - (yard ? lot.w * 0.3 : 0) - lane;
  // A car park in front is at least deep enough for a walk, a row of bays and its aisle, where the lot leaves 8 m for the building.
  const front = v.lot === "front" ? Math.max(2.5, Math.min(Math.max(lot.d * 0.4, 16), 22, lot.d - 8)) : 2.5;
  const z1 = lot.d / 2 - front;
  const z0 = Math.max(-lot.d / 2 + 1, z1 - (lot.d - front - 1) * v.cover);
  const top = BASE_TOP + v.height;
  base(b, x0, x1, z0, z1);
  const frontFacade =
    v.front === "storefront"
      ? facade(FACADE.storefront, 6, Math.min(v.height, 5))
      : v.front === "doors"
        ? facade(FACADE.doors, 6, v.height)
        : v.front === "curtain"
          ? facade(FACADE.curtain, 1.8, 3.8)
          : v.front === "bands"
            ? facade(FACADE.bands, 1.8, 3.8)
            : facade(FACADE.windows, 4, 4);
  // A factory's walls and pitched roofs are ribbed metal, its doors roller doors (M5.5-12); a store's are masonry.
  const wall = metal ? METAL_WALL : WALL;
  const roof = metal ? METAL_ROOF : ROOF;
  b.box(x0, x1, BASE_TOP, top, z0, z1, wall, null, frontFacade);
  if (v.front === "storefront") shopfront(b, x0, x1, z1, BASE_TOP + Math.min(v.height, 5) - 0.9, 6, true);
  if (v.roof === "gable") b.gable(x0, x1, z0, z1, top, Math.min(x1 - x0, z1 - z0) * 0.12, false, roof, wall, 0.3);
  else if (v.roof === "saw") {
    const teeth = Math.max(2, Math.round((z1 - z0) / 8));
    const each = (z1 - z0) / teeth;
    for (let k = 0; k < teeth; k++) {
      const a = z0 + k * each;
      b.face(
        [
          [x0, top, a],
          [x1, top, a],
          [x1, top + 2.4, a + each],
          [x0, top + 2.4, a + each],
        ],
        roof,
        [(x0 + x1) / 2, top - 1, a + each * 0.6],
      );
      b.face(
        [
          [x1, top, a + each],
          [x0, top, a + each],
          [x0, top + 2.4, a + each],
          [x1, top + 2.4, a + each],
        ],
        GLASS,
        [(x0 + x1) / 2, top + 1, a],
      );
      b.face([[x0, top, a], [x0, top + 2.4, a + each], [x0, top, a + each]], wall, [x0 + 1, top, a + each / 2]);
      b.face([[x1, top, a], [x1, top, a + each], [x1, top + 2.4, a + each]], wall, [x1 - 1, top, a + each / 2]);
    }
  } else flatRoof(b, x0, x1, z0, z1, top, 0.3);
  if (v.office) {
    // It stands proud of the shed's side and its cornice, so its windows are not drawn on the plane of the shed's doors or trim.
    const ow = Math.min(12, (x1 - x0) * 0.4);
    const o0 = x0 - 0.5;
    base(b, o0, x0 + ow, z1, z1 + 1);
    b.box(o0, x0 + ow, BASE_TOP, BASE_TOP + 7.6, z1 - 6, z1 + 1, WALL, null, facade(FACADE.windows, 2.6, 3.8));
    flatRoof(b, o0, x0 + ow, z1 - 6, z1 + 1, BASE_TOP + 7.8, 0.2);
  }
  if (metal && yard && v.front === "doors") {
    const deep = Math.min(2.4, (lot.w / 2 - 1 - x1) * 0.4);
    loadingDock(b, x1, deep, z0 + 2, z1 - 2);
    // Only where the dock is drawn: `loadingDock` leaves out one too shallow or too short.
    if (deep >= 1.2 && z1 - z0 - 4 >= 6) yardGoods(b, x1 + deep, lot.w / 2 - 1, z0 + 2, z1 - 2);
  } else if (metal) {
    // No yard: the trailers wait along the back wall, where the lot leaves room behind the shed.
    backTrailers(b, x0, x1, -lot.d / 2 + 1, z0);
  }
  for (let k = 0; k < v.chimneys; k++) {
    const cx = x1 - 3 - k * 4;
    b.prism(cx, z0 + 3, 0.9, top, top + v.height * 1.4 + 4, 8, TRIM, TRIM);
    b.smokeSpot(cx, top + v.height * 1.4 + 4, z0 + 3, "smoke");
  }
  if (v.lot === "front") {
    // A walk along the front, then the car park out to the verge.
    paving(b, x0, x1, z1, z1 + 2.5);
    carPark(b, -lot.w / 2 + 1, lot.w / 2 - 1, z1 + 2.5, lot.d / 2 - VERGE);
  }
  // The drive comes in at the yard or the lane, or at the end away from the office.
  // A narrow yard or lane gets an entrance as wide as any, its near side across the paved apron in front of the shed.
  const way = entrance(yard || lane > 0 ? Math.min(x1 + 0.5, lot.w / 2 - 1 - ENTRANCE) : -lot.w / 2 + 1, lot.w / 2 - 1, 1);
  verge(b, lot, 1, [way]);
  if (v.through) verge(b, lot, -1, [way]);
  return b.build();
}

/** A factory: a shed of ribbed metal with roller doors, and a loading dock on its yard (M5.5-12). */
function factory(lot: Lot, v: ShedVariant, ground: LotGround): ModelArrays {
  return shed(lot, v, ground, true);
}

/**
 * A loading dock along a factory's wall at x, out over its yard `deep` metres from z0 to z1 (M5.5-12): a concrete
 * platform at a lorry's bed height. Steps and docks are drawn only at Balanced and High (theme/model.ts, `STEP_CODE`).
 */
function loadingDock(b: ModelBuilder, x: number, deep: number, z0: number, z1: number): void {
  if (deep < 1.2 || z1 - z0 < 6) return;
  b.box(x, x + deep, -BASE_DEPTH, 1.2, z0, z1, STEP_CODE, STEP_CODE);
}

/**
 * The trailers at a factory's loading dock and the stacks of containers in its yard beyond them (M5.7-16): a
 * trailer alongside the dock, its front toward the road, every trailer's length from z0 to z1, then rows of stacks
 * along the yard out to x1. The spots go in the order they fill: trailers from the front, then each row of
 * stacks from the dock out.
 */
function yardGoods(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number): void {
  const { trailer, container, gap } = YARD_GOODS;
  if (x1 - x0 < trailer.wide + 2 * gap) return;
  const tx = x0 + gap + trailer.wide / 2;
  const fits = Math.floor((z1 - z0 + gap) / (trailer.long + gap));
  for (let k = 0; k < fits; k++) b.trailerSpot(tx, z1 - trailer.long / 2 - k * (trailer.long + gap), Math.PI / 2);
  // Rows of stacks beyond the trailers' lane, each a container wide, along z.
  let cx = tx + trailer.wide / 2 + 2 * gap + container.wide / 2;
  for (let row = 0; cx + container.wide / 2 <= x1 && row < 2; row++, cx += container.wide + gap) {
    const stacks = Math.floor((z1 - z0 + gap) / (container.long + gap));
    for (let k = 0; k < stacks; k++) b.containerSpot(cx, z0 + container.long / 2 + k * (container.long + gap), Math.PI / 2, container.tiers);
  }
}

/** Trailers along a shed's back wall at z1, in the strip back to z0, from x0 to x1, nose to tail (M5.7-16). */
function backTrailers(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number): void {
  const { trailer, gap } = YARD_GOODS;
  if (z1 - z0 < trailer.wide + 2 * gap) return;
  const z = z1 - gap - trailer.wide / 2;
  const fits = Math.floor((x1 - x0 + gap) / (trailer.long + gap));
  for (let k = 0; k < fits; k++) b.trailerSpot(x1 - trailer.long / 2 - k * (trailer.long + gap), z, 0);
}

export interface TanksVariant {
  /** Tanks across and back. */
  across: number;
  back: number;
  height: number;
  /** A process hall at the front, as a share of the lot's depth, 0 for none. */
  hall: number;
  chimneys: number;
}

/** Tanks in a concrete yard, with a process hall at the front, behind a verge. */
export function tanks(lot: Lot, v: TanksVariant): ModelArrays {
  const b = new ModelBuilder();
  lotCover(b, lot, CONCRETE);
  verge(b, lot, 1, [entrance(-lot.w / 2 + 1, lot.w / 2 - 1, 1)]);
  const hallD = (lot.d - 2) * v.hall;
  const z1 = lot.d / 2 - 1 - hallD;
  const z0 = -lot.d / 2 + 1;
  const cw = (lot.w - 2) / v.across;
  const cd = (z1 - z0) / v.back;
  const r = Math.min(cw, cd) * 0.4;
  for (let i = 0; i < v.across; i++) {
    for (let j = 0; j < v.back; j++) {
      const x = -lot.w / 2 + 1 + cw * (i + 0.5);
      const z = z0 + cd * (j + 0.5);
      // Storage tanks hold their contents: nothing rises from them. Smoke leaves the hall's stacks (#778).
      b.prism(x, z, r, -BASE_DEPTH, v.height, 12, TANK, ROOF);
    }
  }
  if (hallD > 0) {
    const h0 = -lot.w / 2 + 1.5;
    const h1 = lot.w / 2 - 1.5;
    const hz0 = z1 + 0.5;
    const hz1 = lot.d / 2 - 1.5;
    base(b, h0, h1, hz0, hz1);
    b.box(h0, h1, BASE_TOP, BASE_TOP + 9, hz0, hz1, METAL_WALL, null, facade(FACADE.doors, 7, 9));
    flatRoof(b, h0, h1, hz0, hz1, BASE_TOP + 9, 0.2);
    for (let k = 0; k < v.chimneys; k++) {
      b.prism(h1 - 2.5 - k * 3.5, (hz0 + hz1) / 2, 0.8, BASE_TOP + 9, BASE_TOP + 26, 8, TRIM, TRIM);
      b.smokeSpot(h1 - 2.5 - k * 3.5, BASE_TOP + 26, (hz0 + hz1) / 2, "smoke");
    }
  }
  return b.build();
}

/** A materials plant's variant (M5.7-05): its process hall at the front and what stands in the yard behind it. */
export interface PlantVariant {
  /** The hall's height to its eaves, its roof, and the share of the lot's depth and width it takes. Vents stand only on a flat roof. */
  height: number;
  roof: "flat" | "gable";
  deep: number;
  across: number;
  /** Silos in the yard, their height, and an elevator tower at the end of their row of this height, 0 for none. */
  silos: number;
  siloHeight: number;
  tower: number;
  /** Heaps of material in the yard: gravel, sand, scrap or sawdust. */
  heaps: number;
  /** Stacks at the back of the hall, smoke rising from each, and their height over the ground. */
  stacks: number;
  stackHeight: number;
  /** Vents on a flat roof, steam rising from each. */
  vents: number;
  /** It stands on a through-lot (M2-14): a verge with a drive at the back road too. */
  through?: boolean;
}

/**
 * A materials plant (M5.7-05): a hall of ribbed metal at the front of a concrete yard, and behind it what the
 * plant makes raw materials with: silos with an elevator tower, heaps of material, stacks with smoke rising and
 * vents with steam. The yard's things stand in rows across the lot, two rows on a deep one, each item given an
 * equal share of a row. A lot too shallow for a yard behind the hall keeps the hall alone.
 */
export function plant(lot: Lot, v: PlantVariant): ModelArrays {
  const b = new ModelBuilder();
  lotCover(b, lot, CONCRETE);
  const way = entrance(-lot.w / 2 + 1, lot.w / 2 - 1, 1);
  verge(b, lot, 1, [way]);
  if (v.through) verge(b, lot, -1, [way]);
  const x0 = -lot.w / 2 + 1.5;
  const x1 = lot.w / 2 - 1.5;
  const front = lot.d / 2 - VERGE - 2;
  const back = -lot.d / 2 + 1.5;
  // The hall, against the front, from the low end across its share of the width.
  const hz1 = front;
  const hz0 = Math.max(back, front - Math.max(6, (front - back) * v.deep));
  const hx1 = x0 + Math.max(5, (x1 - x0) * v.across);
  const top = BASE_TOP + v.height;
  base(b, x0, hx1, hz0, hz1);
  b.box(x0, hx1, BASE_TOP, top, hz0, hz1, METAL_WALL, null, facade(FACADE.doors, 7, v.height));
  if (v.roof === "gable") b.gable(x0, hx1, hz0, hz1, top, Math.min(hx1 - x0, hz1 - hz0) * 0.12, false, METAL_ROOF, METAL_WALL, 0.3);
  else {
    flatRoof(b, x0, hx1, hz0, hz1, top, 0.2);
    for (let k = 0; k < v.vents; k++) {
      const vx = hx1 - 2 - k * 3;
      if (vx - 0.6 < x0 + 1) break;
      const vz = (hz0 + hz1) / 2;
      b.box(vx - 0.6, vx + 0.6, top, top + 1.8, vz - 0.6, vz + 0.6, TRIM, TRIM);
      b.smokeSpot(vx, top + 1.8, vz, "steam");
    }
  }
  // Trailers wait beside the hall, where it leaves the front of the yard open (M5.7-16).
  if (x1 - hx1 >= YARD_GOODS.trailer.wide + 2 * YARD_GOODS.gap) {
    const { trailer, gap } = YARD_GOODS;
    const fits = Math.floor((hz1 - hz0 + gap) / (trailer.long + gap));
    for (let k = 0; k < fits; k++) b.trailerSpot(hx1 + gap + trailer.wide / 2, hz1 - trailer.long / 2 - k * (trailer.long + gap), Math.PI / 2);
  }
  // The stacks rise from the hall's back edge: the highest things on the lot.
  for (let k = 0; k < v.stacks; k++) {
    const sx = x0 + 2 + k * 3.5;
    if (sx + 0.9 > hx1 - 1) break;
    b.prism(sx, hz0 + 1.5, 0.9, top, v.stackHeight, 8, TRIM, TRIM);
    b.smokeSpot(sx, v.stackHeight, hz0 + 1.5, "smoke");
  }
  // The yard behind the hall: silos first, then the tower, then heaps, in rows across the lot.
  const yz1 = hz0 - 2;
  const span = yz1 - back;
  if (span < 4) return b.build();
  const items: ("silo" | "tower" | "heap")[] = [...Array<"silo">(v.silos).fill("silo"), ...(v.tower > 0 ? ["tower" as const] : []), ...Array<"heap">(v.heaps).fill("heap")];
  if (items.length === 0) return b.build();
  const rows = span >= 30 ? 2 : 1;
  const perRow = Math.max(1, Math.min(Math.ceil(items.length / rows), Math.floor((x1 - x0) / 4)));
  const slot = (x1 - x0) / perRow;
  const rowDepth = span / rows;
  // Trailers along the back of the yard, where the back row's silos, tower and heaps leave room (M5.7-16).
  const reach = Math.min(slot, rowDepth) * 0.4 * (items.includes("heap") ? 1.1 : 1);
  backTrailers(b, x0, x1, back - 0.5, back + rowDepth / 2 - reach);
  for (let k = 0; k < Math.min(items.length, perRow * rows); k++) {
    const cx = x0 + slot * ((k % perRow) + 0.5);
    const cz = back + rowDepth * (Math.floor(k / perRow) + 0.5);
    const r = Math.min(slot, rowDepth) * 0.4;
    const item = items[k];
    if (item === "silo") {
      const rs = Math.min(r, 5);
      b.prism(cx, cz, rs, -BASE_DEPTH, v.siloHeight, 12, TANK, ROOF);
      b.dome(cx, cz, rs, v.siloHeight, rs * 0.35, 12, 2, ROOF);
    } else if (item === "tower") {
      const t = Math.min(r, 2.5);
      base(b, cx - t, cx + t, cz - t, cz + t);
      b.box(cx - t, cx + t, BASE_TOP, v.tower, cz - t, cz + t, METAL_WALL, null);
      flatRoof(b, cx - t, cx + t, cz - t, cz + t, v.tower, 0.15);
    } else {
      // Gravel, sand, scrap or sawdust, in the dark grey of the industrial roofs, not the trim's paint.
      b.dome(cx, cz, r * 1.1, 0, Math.min(r * 0.8, 6), 10, 3, ROOF);
    }
  }
  return b.build();
}

/** A generator: the model of variant `variant` for a lot. */
export type Generator = (lot: Lot, variant: number) => ModelArrays;

/** A generator for one type, from its kit and its variants. */
function of<V>(kit: (lot: Lot, v: V, ground: LotGround) => ModelArrays, variants: readonly V[], ground: LotGround = "lawn"): { generate: Generator; models: number } {
  return { generate: (lot, k) => kit(lot, variants[k % variants.length] as V, ground), models: variants.length };
}

const H = (floors: 1 | 2, roof: HouseVariant["roof"], porch: boolean, garage: boolean, more: Partial<HouseVariant> = {}): HouseVariant => ({
  floors,
  roof,
  porch,
  garage,
  front: 6,
  spacing: 3.2,
  cover: 1,
  deep: 11,
  mirror: false,
  wing: false,
  chimney: false,
  trees: true,
  ...more,
});
const P = (width: number, roof: PlexVariant["roof"], entries: PlexVariant["entries"], more: Partial<PlexVariant> = {}): PlexVariant => ({
  floors: 2,
  width,
  deep: 11,
  roof,
  pitch: 0.38,
  entries,
  garages: false,
  wings: false,
  front: 6.5,
  spacing: 3,
  chimney: false,
  trees: true,
  ...more,
});
const R = (floors: number, unit: number, roof: RowVariant["roof"], stagger: boolean, shops = false, front = 4, spacing = 2.8): RowVariant => ({
  floors,
  unit,
  roof,
  stagger,
  shops,
  front,
  spacing,
});
const B = (
  floors: number,
  ground: BlockVariant["ground"],
  roof: BlockVariant["roof"],
  more: Partial<BlockVariant> = {},
): BlockVariant => ({ floors, ground, roof, upper: "windows", spacing: 3, storey: 3.1, front: 3, side: 1, cover: 0.85, plant: true, forecourt: false, setback: 0, ...more });
const T = (floors: number, podium: number, share: number, more: Partial<TowerVariant> = {}): TowerVariant => ({
  floors,
  podium,
  share,
  shops: false,
  curtain: false,
  bands: false,
  spacing: 3,
  storey: 3.2,
  crown: "flat",
  setbacks: 0,
  split: false,
  ...more,
});
/** A materials plant's variant: its hall, then what stands in its yard. */
const PL = (height: number, roof: PlantVariant["roof"], deep: number, across: number, more: Partial<PlantVariant> = {}): PlantVariant => ({
  height,
  roof,
  deep,
  across,
  silos: 0,
  siloHeight: 0,
  tower: 0,
  heaps: 0,
  stacks: 0,
  stackHeight: 0,
  vents: 0,
  ...more,
});
const S = (height: number, roof: ShedVariant["roof"], front: ShedVariant["front"], lot: ShedVariant["lot"], more: Partial<ShedVariant> = {}): ShedVariant => ({
  height,
  roof,
  front,
  lot,
  cover: 0.9,
  office: false,
  chimneys: 0,
  ...more,
});

/** Every type's generator, by the type's id in `buildings.json`. */
export const GENERATORS: Readonly<Record<string, { generate: Generator; models: number }>> = {
  // Residential.
  // Twelve houses (issue #503): set back from 5 to 7 m, filling more or less
  // of the lot's width, the garage on either side, some with a front wing or
  // a chimney, and a hedge round the back yard where there is a chimney.
  "single-family-home": of(house, [
    H(2, "gable", true, true, { wing: true, chimney: true }),
    H(1, "hip", false, true, { front: 7, cover: 0.9, mirror: true }),
    H(2, "side-gable", true, false, { front: 5, cover: 0.8, deep: 10 }),
    H(1, "gable", true, false, { spacing: 2.6, wing: true, mirror: true }),
    H(2, "hip", true, true, { spacing: 3.6, chimney: true, deep: 10 }),
    H(1, "side-gable", false, true, { front: 7, spacing: 2.8, mirror: true }),
    H(2, "gable", false, true, { front: 5, cover: 0.85, mirror: true, chimney: true }),
    H(1, "hip", true, false, { front: 6.5, cover: 0.75, deep: 9.5 }),
    H(2, "side-gable", false, true, { front: 6.5, deep: 9, chimney: true }),
    H(1, "gable", false, true, { front: 7, cover: 0.95, deep: 12, wing: true, mirror: true }),
    H(2, "hip", false, false, { front: 5.5, cover: 0.8, mirror: true }),
    H(1, "side-gable", true, true, { spacing: 3, chimney: true }),
  ]),
  // Plexes built as one large house (issue #503): a side by side duplex
  // with a wing at each end, a duplex between two garages, an up-down
  // triplex under a steep gable, a hipped fourplex and a one-floor duplex.
  // Since #673 also a side-gabled duplex between garages set close to the
  // road, a one-floor plex with rooms in its steep roof behind a porch across
  // its front, and a narrow up-down plex set far back under a gable.
  plex: of(plex, [
    P(17, "gable", "ends", { wings: true, chimney: true }),
    P(12, "hip", "ends", { garages: true }),
    P(10, "side-gable", "full", { deep: 14, pitch: 0.5 }),
    P(14, "hip", "middle", { deep: 13, chimney: true }),
    P(16, "gable", "ends", { floors: 1, deep: 10, spacing: 2.8, chimney: true }),
    P(13, "side-gable", "middle", { garages: true, front: 5 }),
    P(15, "side-gable", "full", { floors: 1, deep: 12, pitch: 0.55, chimney: true }),
    P(11, "gable", "middle", { deep: 15, pitch: 0.45, front: 8 }),
  ]),
  // Townhomes; since #673 also a low flat-roofed row of narrow units, a
  // staggered row of four floors, and a gabled row of wide units set back.
  townhomes: of(row, [
    R(3, 6, "flat", true),
    R(2, 6, "gable", true, false, 3.5),
    R(3, 7, "gable", false, false, 5.5, 2.6),
    R(3, 5.5, "flat", false, false, 5.5, 2.4),
    R(2, 5, "flat", false, false, 3, 2.6),
    R(4, 6.5, "flat", true, false, 4.5, 3),
    R(2, 8, "gable", false, false, 6.5, 3.2),
  ]),
  // Apartments; since #673 also a hipped block with a lobby, a gabled
  // walk-up close to the road, and a taller block behind a forecourt with
  // its top floors set back.
  apartments: of(block, [
    B(4, "windows", "flat", { front: 5, cover: 0.7, balconies: true }),
    B(6, "lobby", "flat", { front: 6, cover: 0.7, spacing: 3.4, balconies: true }),
    B(3, "windows", "hip", { front: 5, cover: 0.65, spacing: 2.8, balconies: true }),
    B(5, "windows", "flat", { front: 5, cover: 0.7, upper: "bands", balconies: true }),
    B(6, "lobby", "flat", { front: 6, cover: 0.7, spacing: 2.8, setback: 1, balconies: true }),
    B(4, "lobby", "hip", { front: 6, cover: 0.6, spacing: 3.2, balconies: true }),
    B(3, "windows", "gable", { front: 3.5, cover: 0.75, spacing: 3, balconies: true }),
    B(7, "lobby", "flat", { front: 7, cover: 0.6, upper: "bands", setback: 2, forecourt: true, balconies: true }),
  ]),
  // Low towers; since #673 also one with a mast on a tall podium, two
  // banded slabs side by side, and one that steps in twice under a pyramid.
  "low-tower": of(tower, [
    T(12, 0, 1, { spacing: 3.2, balconies: true }),
    T(10, 2, 0.75, { crown: "step", balconies: true }),
    T(14, 0, 1, { curtain: true, balconies: true }),
    T(12, 0, 1, { setbacks: 1, spacing: 2.8, balconies: true }),
    T(11, 2, 0.7, { bands: true, crown: "pyramid", balconies: true }),
    T(13, 3, 0.7, { crown: "mast", balconies: true }),
    T(10, 0, 1, { split: true, bands: true, balconies: true }),
    T(15, 1, 0.85, { setbacks: 2, crown: "pyramid", spacing: 3.4, balconies: true }),
  ]),
  // High towers; since #673 also a slim one under a pyramid, a shorter
  // banded one with a stepped top, and two glass slabs on a podium.
  "high-tower": of(tower, [
    T(26, 3, 0.6, { curtain: true, crown: "mast", balconies: true }),
    T(22, 2, 0.65, { crown: "step", spacing: 3.4, balconies: true }),
    T(30, 0, 1, { curtain: true, balconies: true }),
    T(28, 2, 0.6, { curtain: true, setbacks: 2, balconies: true }),
    T(24, 0, 1, { split: true, spacing: 3, balconies: true }),
    T(32, 3, 0.55, { crown: "pyramid", setbacks: 1, balconies: true }),
    T(20, 0, 1, { bands: true, crown: "step", balconies: true }),
    T(27, 2, 0.65, { split: true, curtain: true, crown: "mast", balconies: true }),
  ]),

  // Commercial.
  "corner-store": of(block, [
    B(1, "storefront", "flat", { front: 2, plant: false }),
    B(2, "storefront", "flat", { front: 1.5, plant: false }),
    B(1, "storefront", "gable", { front: 3 }),
    B(2, "storefront", "hip", { front: 2 }),
  ], "parking"),
  restaurant: of(block, [B(1, "storefront", "gable", { front: 4, cover: 0.6 }), B(2, "storefront", "flat", { front: 2, cover: 0.7, plant: false }), B(1, "storefront", "hip", { front: 5, cover: 0.55, forecourt: true })], "parking"),
  "shop-row": of(row, [R(1, 6, "flat", false, true, 2), R(2, 7, "flat", true, true, 2), R(1, 8, "gable", false, true, 3), R(2, 6, "gable", true, true, 2)], "parking"),
  "retail-block": of(block, [
    B(2, "storefront", "flat", { front: 2 }),
    B(3, "storefront", "flat", { front: 2, spacing: 4 }),
    B(2, "storefront", "flat", { front: 6, forecourt: true }),
    B(3, "storefront", "flat", { front: 2, upper: "bands" }),
  ], "parking"),
  "small-office-park": of(shed, [
    S(7.6, "flat", "curtain", "front", { cover: 0.7 }),
    S(8, "flat", "windows", "front", { cover: 0.75 }),
    S(4, "flat", "curtain", "front", { cover: 0.7 }),
    S(8, "flat", "bands", "front", { cover: 0.75 }),
  ], "parking"),
  "strip-mall": of(shed, [S(5, "flat", "storefront", "front"), S(6, "flat", "storefront", "front", { cover: 0.95 }), S(5, "gable", "storefront", "front")], "parking"),
  "small-mall": of(shed, [S(9, "flat", "storefront", "front", { cover: 0.85 }), S(10, "flat", "curtain", "front", { cover: 0.9 }), S(8, "gable", "storefront", "front")], "parking"),
  "retail-podium": of(tower, [T(6, 2, 0.7, { shops: true }), T(8, 2, 0.6, { shops: true, curtain: true }), T(5, 3, 0.75, { shops: true, crown: "step" }), T(6, 2, 0.7, { shops: true, bands: true })]),
  "department-store": of(block, [
    B(5, "storefront", "flat", { front: 2, storey: 4.2, spacing: 5, cover: 0.95 }),
    B(4, "storefront", "flat", { front: 2, storey: 4.5, upper: "curtain", cover: 0.95 }),
    B(6, "storefront", "flat", { front: 3, storey: 4, spacing: 4, cover: 0.9 }),
    B(5, "storefront", "flat", { front: 2, storey: 4.2, upper: "bands", cover: 0.95 }),
  ], "parking"),
  "big-box-store": of(shed, [S(9, "flat", "storefront", "front", { cover: 0.9 }), S(8, "flat", "doors", "front"), S(10, "gable", "storefront", "front")], "parking"),
  "shopping-centre": of(shed, [S(14, "flat", "storefront", "front"), S(12, "flat", "curtain", "front"), S(16, "saw", "storefront", "front")], "parking"),

  // Office.
  "converted-house-office": of(house, [
    H(2, "gable", true, false, { front: 7, trees: false }),
    H(2, "hip", true, true, { trees: false }),
    H(2, "side-gable", false, false, { front: 5, trees: false }),
    H(2, "gable", false, true, { spacing: 2.8, trees: false }),
  ]),
  "low-office-block": of(block, [
    B(2, "lobby", "flat", { front: 6, forecourt: true, storey: 3.8 }),
    B(3, "windows", "flat", { front: 5, storey: 3.8, spacing: 3.5 }),
    B(2, "windows", "hip", { front: 6, storey: 3.8 }),
    B(3, "lobby", "flat", { front: 5, storey: 3.8, upper: "bands", forecourt: true }),
  ], "parking"),
  "office-pavilion": of(shed, [
    S(8, "flat", "curtain", "front", { cover: 0.8 }),
    S(4.5, "flat", "curtain", "front"),
    S(8, "flat", "windows", "front", { cover: 0.85 }),
    S(7.6, "flat", "bands", "front", { cover: 0.8 }),
  ], "parking"),
  "mid-rise-office": of(block, [
    B(6, "lobby", "flat", { storey: 3.8, upper: "curtain" }),
    B(5, "lobby", "flat", { storey: 3.8, spacing: 3.6 }),
    B(7, "lobby", "flat", { storey: 3.8, spacing: 2.4 }),
    B(6, "lobby", "flat", { storey: 3.8, upper: "bands" }),
    B(8, "lobby", "flat", { storey: 3.8, spacing: 3, setback: 2 }),
  ], "parking"),
  "office-slab": of(block, [
    B(8, "lobby", "flat", { storey: 3.8, upper: "curtain", front: 5, forecourt: true }),
    B(7, "lobby", "flat", { storey: 3.8, spacing: 3, front: 4 }),
    B(9, "lobby", "flat", { storey: 3.8, spacing: 2.2, front: 6, forecourt: true }),
    B(10, "lobby", "flat", { storey: 3.8, upper: "bands", front: 5, forecourt: true }),
    B(9, "lobby", "flat", { storey: 3.8, upper: "curtain", front: 4, setback: 2 }),
  ], "parking"),
  "mid-rise-office-tower": of(tower, [
    T(10, 0, 1, { curtain: true, storey: 3.8 }),
    T(9, 1, 0.8, { storey: 3.8, spacing: 2.6 }),
    T(12, 0, 1, { storey: 3.8, crown: "step" }),
    T(11, 0, 1, { storey: 3.8, bands: true, crown: "pyramid" }),
    T(12, 1, 0.8, { storey: 3.8, curtain: true, split: true }),
  ]),
  "slim-office-tower": of(tower, [
    T(18, 0, 1, { curtain: true, storey: 3.8 }),
    T(16, 0, 1, { storey: 3.8, crown: "step", spacing: 2.4 }),
    T(20, 0, 1, { curtain: true, crown: "mast", storey: 3.8 }),
    T(19, 0, 1, { storey: 3.8, bands: true, setbacks: 1 }),
    T(17, 0, 1, { storey: 3.8, curtain: true, crown: "pyramid" }),
  ]),
  "office-tower": of(tower, [
    T(24, 2, 0.7, { curtain: true, storey: 3.8 }),
    T(20, 0, 1, { storey: 3.8, spacing: 2.6, crown: "step" }),
    T(28, 2, 0.65, { curtain: true, storey: 3.8, crown: "mast" }),
    T(26, 2, 0.7, { curtain: true, storey: 3.8, setbacks: 2, crown: "mast" }),
    T(22, 0, 1, { storey: 3.8, bands: true, split: true }),
  ]),
  "tall-office-tower": of(tower, [
    T(40, 3, 0.6, { curtain: true, storey: 3.8, crown: "mast" }),
    T(34, 3, 0.62, { curtain: true, storey: 3.8, crown: "step" }),
    T(44, 2, 0.55, { storey: 3.8, spacing: 2.2 }),
    T(42, 3, 0.6, { curtain: true, storey: 3.8, setbacks: 2, crown: "pyramid" }),
    T(38, 2, 0.62, { storey: 3.8, bands: true, split: true }),
  ]),

  // Industrial.
  workshop: of(factory, [S(5, "gable", "doors", "none", { cover: 0.8 }), S(4.5, "flat", "doors", "none"), S(6, "saw", "doors", "none", { cover: 0.85 }), S(5.5, "gable", "doors", "yard", { cover: 0.6 })], "yard"),
  "yard-depot": of(factory, [S(5, "flat", "doors", "yard", { cover: 0.4 }), S(6, "gable", "doors", "yard", { cover: 0.5 }), S(4, "flat", "windows", "yard", { cover: 0.35 })], "yard"),
  "small-factory": of(factory, [
    S(7, "saw", "doors", "none", { office: true }),
    S(8, "flat", "doors", "none", { chimneys: 1 }),
    S(7, "gable", "doors", "yard", { cover: 0.85, chimneys: 1 }),
    S(8, "flat", "doors", "yard", { chimneys: 2, office: true }),
  ], "yard"),
  "light-industrial-unit": of(factory, [
    S(6, "flat", "doors", "none", { office: true, cover: 0.8 }),
    S(7, "gable", "doors", "none"),
    S(6, "flat", "windows", "front", { cover: 0.8 }),
    S(7, "flat", "bands", "front", { cover: 0.75 }),
  ], "yard"),
  warehouse: of(factory, [S(10, "flat", "doors", "none"), S(11, "gable", "doors", "none", { cover: 0.85 }), S(9, "flat", "doors", "yard", { office: true }), S(12, "saw", "doors", "none", { office: true })], "yard"),
  "medium-factory": of(factory, [S(11, "saw", "doors", "yard", { chimneys: 2, office: true }), S(12, "flat", "doors", "none", { chimneys: 1 }), S(10, "gable", "doors", "yard", { chimneys: 2 })], "yard"),
  "tank-farm": of(tanks, [
    { across: 2, back: 3, height: 12, hall: 0, chimneys: 0 },
    { across: 1, back: 2, height: 16, hall: 0.3, chimneys: 1 },
    { across: 2, back: 2, height: 9, hall: 0.25, chimneys: 0 },
  ]),
  "processing-plant": of(tanks, [
    { across: 2, back: 2, height: 14, hall: 0.45, chimneys: 2 },
    { across: 3, back: 2, height: 10, hall: 0.4, chimneys: 1 },
    { across: 2, back: 1, height: 18, hall: 0.5, chimneys: 3 },
  ]),
  "large-factory": of(factory, [S(14, "saw", "doors", "yard", { chimneys: 3, office: true }), S(15, "flat", "doors", "none", { chimneys: 2, office: true }), S(13, "gable", "doors", "yard", { chimneys: 3 })], "yard"),

  // Mixed.
  // Mixed density 1; since #673 each type has five models: a hipped and a
  // banded walk-up with its top floor set back, a gabled row and a row of
  // four floors, and a low and a banded main street block.
  "corner-walk-up": of(block, [
    B(3, "storefront", "flat", { front: 1, side: 0.5 }),
    B(4, "storefront", "flat", { front: 1, side: 0.5, spacing: 2.6 }),
    B(3, "storefront", "gable", { front: 1.5, side: 0.5 }),
    B(3, "storefront", "hip", { front: 1, side: 0.5, spacing: 3.4 }),
    B(4, "storefront", "flat", { front: 1, side: 0.5, upper: "bands", setback: 1 }),
  ], "parking"),
  "shop-top-row": of(row, [
    R(3, 6, "flat", false, true, 1),
    R(2, 7, "flat", true, true, 1),
    R(3, 8, "gable", false, true, 1.5),
    R(2, 6, "gable", true, true, 1),
    R(4, 7, "flat", false, true, 1, 3.2),
  ], "parking"),
  "main-street-block": of(block, [
    B(3, "storefront", "flat", { front: 1, side: 0.3, cover: 0.75 }),
    B(4, "storefront", "flat", { front: 1, side: 0.3, cover: 0.7, spacing: 2.6 }),
    B(3, "storefront", "flat", { front: 1.5, side: 0.5, cover: 0.8, spacing: 3.6 }),
    B(2, "storefront", "flat", { front: 1, side: 0.3, cover: 0.85, spacing: 4 }),
    B(4, "storefront", "flat", { front: 1, side: 0.3, cover: 0.7, upper: "bands", setback: 1 }),
  ], "parking"),
  "walk-up-over-shops": of(block, [
    B(4, "storefront", "flat", { front: 1, balconies: true }),
    B(5, "storefront", "flat", { front: 1, spacing: 2.6, balconies: true }),
    B(4, "storefront", "hip", { front: 1.5, balconies: true }),
    B(5, "storefront", "gable", { front: 1, spacing: 3.2, balconies: true }),
  ], "parking"),
  "mixed-mid-rise": of(block, [
    B(7, "storefront", "flat", { front: 1, balconies: true }),
    B(6, "storefront", "flat", { front: 1.5, upper: "curtain", balconies: true }),
    B(8, "storefront", "flat", { front: 1, spacing: 2.8, balconies: true }),
    B(7, "storefront", "flat", { front: 1, setback: 2, balconies: true }),
    B(6, "storefront", "flat", { front: 1, upper: "bands", balconies: true }),
  ], "parking"),
  "perimeter-block": of(block, [
    B(6, "storefront", "flat", { front: 1, side: 0.5, cover: 0.9, balconies: true }),
    B(5, "storefront", "hip", { front: 1, side: 0.5, balconies: true }),
    B(7, "storefront", "flat", { front: 1, side: 0.5, spacing: 2.6, balconies: true }),
    B(6, "storefront", "flat", { front: 1, side: 0.5, cover: 0.9, setback: 1, balconies: true }),
  ], "parking"),
  "mixed-slab": of(tower, [T(12, 2, 0.7, { shops: true, balconies: true }), T(14, 2, 0.65, { shops: true, curtain: true, balconies: true }), T(10, 3, 0.75, { shops: true, crown: "step", balconies: true }), T(12, 2, 0.7, { shops: true, bands: true, setbacks: 1, balconies: true })]),
  "podium-tower": of(tower, [
    T(16, 3, 0.6, { shops: true }),
    T(18, 3, 0.55, { shops: true, curtain: true }),
    T(14, 2, 0.65, { shops: true, crown: "step" }),
    T(17, 3, 0.6, { shops: true, curtain: true, crown: "pyramid" }),
  ]),
  "tall-podium-tower": of(tower, [
    T(30, 4, 0.55, { shops: true, curtain: true, crown: "mast" }),
    T(26, 3, 0.6, { shops: true, crown: "step" }),
    T(34, 4, 0.5, { shops: true, curtain: true }),
    T(28, 4, 0.55, { shops: true, setbacks: 2, crown: "mast" }),
    T(32, 3, 0.6, { shops: true, curtain: true, split: true }),
  ]),

  // Through-lots (M2-14): a lot across a whole block, from one road to the
  // next, up to 96 m square. The car park or yard faces the front road, and
  // a lane or the yard runs beside the building to a drive from the back road.
  "big-box-centre": of(shed, [S(10, "flat", "storefront", "front", { cover: 0.85, through: true }), S(9, "flat", "storefront", "front", { cover: 0.8, office: true, through: true }), S(11, "gable", "storefront", "front", { cover: 0.85, through: true })], "parking"),
  "regional-mall": of(shed, [S(16, "flat", "storefront", "front", { cover: 0.9, through: true }), S(14, "flat", "curtain", "front", { cover: 0.85, through: true }), S(18, "saw", "storefront", "front", { cover: 0.9, through: true })], "parking"),
  "distribution-centre": of(factory, [S(13, "flat", "doors", "yard", { cover: 0.85, office: true, through: true }), S(12, "flat", "doors", "front", { cover: 0.8, office: true, through: true }), S(14, "gable", "doors", "yard", { cover: 0.8, through: true })], "yard"),
  "heavy-plant": of(factory, [S(18, "saw", "doors", "yard", { chimneys: 4, office: true, through: true }), S(16, "flat", "doors", "yard", { chimneys: 3, office: true, through: true }), S(20, "gable", "doors", "none", { chimneys: 5, through: true })], "yard"),

  // Materials plants (M5.7-05): a hall at the front of a yard of silos, heaps and stacks, each type with its own
  // mix, so a plant reads apart from a factory's long shed. Stacks give smoke and roof vents steam (M5.5-15).
  "gravel-yard": of(plant, [
    PL(5, "gable", 0.3, 0.6, { heaps: 2 }),
    PL(4, "flat", 0.25, 0.7, { heaps: 3, vents: 1 }),
    PL(6, "gable", 0.3, 0.5, { silos: 1, siloHeight: 14, heaps: 1 }),
  ]),
  sawmill: of(plant, [
    PL(7, "gable", 0.5, 1, { heaps: 2, stacks: 1, stackHeight: 16 }),
    PL(6, "flat", 0.45, 0.8, { heaps: 3, vents: 2 }),
    PL(8, "gable", 0.55, 0.9, { silos: 1, siloHeight: 15, heaps: 1, stacks: 1, stackHeight: 18 }),
  ]),
  brickworks: of(plant, [
    PL(7, "flat", 0.45, 0.8, { heaps: 2, stacks: 2, stackHeight: 24, vents: 1 }),
    PL(8, "gable", 0.5, 0.9, { heaps: 1, stacks: 1, stackHeight: 28 }),
    PL(6, "flat", 0.4, 0.7, { heaps: 3, stacks: 1, stackHeight: 22, vents: 2 }),
  ]),
  "recycling-plant": of(plant, [
    PL(10, "flat", 0.45, 0.7, { heaps: 4, vents: 2 }),
    PL(9, "gable", 0.4, 0.8, { heaps: 3, silos: 1, siloHeight: 16 }),
    PL(11, "flat", 0.5, 0.6, { heaps: 3, stacks: 1, stackHeight: 26, vents: 1 }),
  ]),
  "cement-works": of(plant, [
    PL(9, "flat", 0.3, 0.8, { silos: 3, siloHeight: 26, tower: 34, stacks: 1, stackHeight: 32, vents: 1 }),
    PL(8, "gable", 0.3, 0.7, { silos: 2, siloHeight: 22, tower: 30, heaps: 1 }),
    PL(10, "flat", 0.35, 0.9, { silos: 2, siloHeight: 28, heaps: 1, stacks: 1, stackHeight: 36 }),
  ]),
  smelter: of(plant, [
    PL(14, "gable", 0.45, 0.8, { stacks: 3, stackHeight: 38, silos: 1, siloHeight: 20, heaps: 2 }),
    PL(12, "flat", 0.5, 0.9, { stacks: 2, stackHeight: 34, heaps: 3, vents: 2 }),
    PL(15, "gable", 0.4, 0.7, { stacks: 2, stackHeight: 42, silos: 2, siloHeight: 22, tower: 28 }),
  ]),
  steelworks: of(plant, [
    PL(18, "gable", 0.4, 0.8, { stacks: 4, stackHeight: 50, silos: 2, siloHeight: 26, tower: 36, heaps: 3, through: true }),
    PL(16, "flat", 0.45, 0.9, { stacks: 3, stackHeight: 46, heaps: 4, silos: 1, siloHeight: 24, vents: 3, through: true }),
    PL(20, "gable", 0.35, 0.7, { stacks: 5, stackHeight: 54, silos: 3, siloHeight: 28, heaps: 2, through: true }),
  ]),
};

// Landmarks (M4-17, PRD "Landmarks"). Each kind has a generator of its own,
// keyed `landmark:` and its id in economy.json, and one model per stage: the
// sim's stage, 1 and up, picks model `stage - 1`.

/**
 * City Hall at stage `stage`, 1 to 4, on its lot of 6 by 6 cells. It reads
 * as civic from any distance: a wide base of two wings, a taller central
 * block behind a columned portico and a forecourt with steps and flags, and
 * on the central block something that rises with each stage, a flat roof,
 * then a square tower, then a drum and dome, then a taller drum, a dome
 * with a lantern and a spire.
 */
/** A stone parapet 0.9 m tall round a flat roof x0..x1, z0..z1 standing at `y`, with a coping in trim (M5.5-14). */
function parapet(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number, y: number): void {
  const t = 0.35;
  const h = 0.9;
  for (const [a0, a1, c0, c1] of [
    [x0, x1, z0, z0 + t],
    [x0, x1, z1 - t, z1],
    [x0, x0 + t, z0 + t, z1 - t],
    [x1 - t, x1, z0 + t, z1 - t],
  ] as const) {
    b.box(a0, a1, y, y + h, c0, c1, STONE, STONE);
    b.box(a0 - 0.05, a1 + 0.05, y + h, y + h + 0.15, c0 - 0.05, c1 + 0.05, TRIM, TRIM);
  }
}

export function cityHall(lot: Lot, stage: number): ModelArrays {
  const b = new ModelBuilder();
  // A lawn round it, under the forecourt.
  lotCover(b, lot, LAWN);
  const s = Math.max(1, Math.min(4, Math.floor(stage)));
  const storey = 4.2;
  const front = lot.d / 2 - Math.max(8, lot.d * 0.3);
  const back = -lot.d / 2 + Math.max(3, lot.d * 0.1);
  const half = lot.w / 2 - Math.max(2, lot.w * 0.06);
  const core = Math.min(9, lot.w * 0.2);
  const windows = facade(FACADE.windows, 3.6, storey);
  // The wings, either side of the central block, a floor taller from stage 2.
  const wingTop = BASE_TOP + (s >= 2 ? 3 : 2) * storey;
  const wingFront = front - 2;
  for (const [x0, x1] of [
    [-half, -core + 0.5],
    [core - 0.5, half],
  ] as const) {
    base(b, x0, x1, back + 2, wingFront);
    b.box(x0, x1, BASE_TOP, BASE_TOP + storey, back + 2, wingFront, STONE, null, facade(FACADE.windows, 3.6, storey));
    b.box(x0, x1, BASE_TOP + storey, wingTop, back + 2, wingFront, STONE, null, windows);
    b.box(x0 - 0.3, x1 + 0.3, wingTop - 0.4, wingTop + 0.6, back + 1.7, wingFront + 0.3, TRIM, TRIM);
    // A string course over the ground floor, and a stone parapet round the roof (M5.5-14).
    b.box(x0 - 0.15, x1 + 0.15, BASE_TOP + storey - 0.25, BASE_TOP + storey + 0.1, back + 1.85, wingFront + 0.15, TRIM, TRIM);
    parapet(b, x0 - 0.2, x1 + 0.2, back + 1.8, wingFront + 0.2, wingTop + 0.6);
  }
  // The central block, a floor taller at each of the first three stages.
  const floors = 2 + Math.min(s, 3);
  const top = BASE_TOP + floors * storey;
  base(b, -core, core, back, front);
  b.box(-core, core, BASE_TOP, top, back, front, STONE, null, windows);
  b.box(-core - 0.4, core + 0.4, top - 0.5, top + 0.8, back - 0.4, front + 0.4, TRIM, TRIM);
  if (s < 3) parapet(b, -core - 0.3, core + 0.3, back - 0.3, front + 0.3, top + 0.8);
  // The portico: columns two storeys tall, the beam across them and a pediment, with steps down to the forecourt.
  const deep = 4.5;
  const portico = BASE_TOP + 2 * storey;
  const p0 = -core + 1.5;
  const p1 = core - 1.5;
  b.box(p0 - 0.5, p1 + 0.5, -BASE_DEPTH, BASE_TOP + 0.6, front, front + deep, TRIM, TRIM);
  const columns = 6;
  for (let k = 0; k < columns; k++) {
    const x = p0 + ((p1 - p0) * k) / (columns - 1);
    b.prism(x, front + deep - 0.9, 0.55, BASE_TOP + 0.6, portico, 8, TRIM, null);
  }
  b.box(p0 - 0.5, p1 + 0.5, portico, portico + 1.1, front, front + deep, TRIM, TRIM);
  b.gable(p0 - 0.5, p1 + 0.5, front, front + deep, portico + 1.1, 2.6, false, TRIM, TRIM, 0.2);
  for (let k = 0; k < 3; k++) b.box(p0 - 0.5 - k * 0.6, p1 + 0.5 + k * 0.6, -BASE_DEPTH, BASE_TOP + 0.4 - k * 0.15, front + deep, front + deep + 0.8 + k * 0.8, TRIM, TRIM);
  // The forecourt, from the steps to the road, with a flag either side.
  paving(b, -half, half, front + deep, lot.d / 2);
  paving(b, -half, half, wingFront, front + deep);
  for (const x of [-core - 3, core + 3]) b.box(x - 0.12, x + 0.12, 0.12, 13, lot.d / 2 - 3.12, lot.d / 2 - 2.88, TRIM, TRIM);
  // What rises on the central block.
  const zm = (back + front) / 2;
  if (s === 2) {
    const t = Math.min(4.5, core * 0.5);
    b.box(-t, t, top + 0.8, top + 0.8 + 2 * storey, zm - t, zm + t, STONE, null, facade(FACADE.windows, 2.4, storey));
    b.box(-t - 0.3, t + 0.3, top + 0.8 + 2 * storey - 0.3, top + 0.8 + 2 * storey + 0.5, zm - t - 0.3, zm + t + 0.3, TRIM, TRIM);
    b.hip(-t, t, zm - t, zm + t, top + 0.8 + 2 * storey + 0.5, t * 0.9, COPPER, 0.3);
  } else if (s >= 3) {
    const r = Math.min(6.5, core * 0.7);
    const drum = s === 4 ? 7 : 4.5;
    b.prism(0, zm, r + 0.6, top + 0.8, top + 1.6, 16, TRIM, TRIM);
    b.prism(0, zm, r, top + 1.6, top + 1.6 + drum, 16, STONE, null);
    b.prism(0, zm, r + 0.3, top + 1.6 + drum, top + 2.2 + drum, 16, TRIM, null);
    const domeY = top + 2.2 + drum;
    const rise = s === 4 ? r * 1.05 : r * 0.9;
    b.dome(0, zm, r, domeY, rise, 16, 5, COPPER);
    if (s === 4) {
      const lantern = domeY + rise - 0.6;
      b.prism(0, zm, 1.5, lantern, lantern + 3, 8, TRIM, null);
      b.dome(0, zm, 1.7, lantern + 3, 1.4, 8, 3, COPPER);
      b.prism(0, zm, 0.18, lantern + 4.2, lantern + 9, 6, TRIM, TRIM);
    }
  }
  return b.build();
}

/** Every landmark's generator, by `landmarkTypeId` of its id in economy.json: one model a stage. */
export const LANDMARK_GENERATORS: Readonly<Record<string, { generate: Generator; models: number }>> = {
  [landmarkTypeId("cityHall")]: { generate: (lot, k) => cityHall(lot, k + 1), models: 4 },
};
