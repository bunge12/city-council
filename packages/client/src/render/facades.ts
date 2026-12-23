// The facade shaders at Balanced and High (M5.5-11, `facades` in
// VISUAL_FEATURES, `FACADES` in the render config), and the rooms behind
// the glass at High (`rooms`). Each wall kind of the theme's `FACADE` maps to
// one shader (`FACADE_SHADERS`): masonry for `windows`, a curtain wall for
// `curtain`, ribbons of glass for `bands`, a shopfront for `storefront` and a
// framed door for `doors`. Each draws over the window pattern Low draws
// (building-meshes.ts, `patterned`), in the same window bays and floors, so a
// window stays where Low has it and keeps its building's spacing and floor
// height, and its look picks the panes' shapes as before.
//
// Two uniforms switch them, as the road surfaces' does (M5.5-07): each
// building shader holds every look and skips the facades' branch at Low, so a
// preset switch compiles no building shader. Every screen derivative is
// taken before the branches.
//
// The vertical slice (M5.5-02) drew the curtain wall's frames and spandrels
// with `?look=slice` only; they serve every building now.
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/tsl-materials.js: `createCurtainWallMaterial`, `createPreWarBuildingMaterial`,
// `evaluateApartmentInterior` and `filteredPulse`. MIT License, Copyright (c)
// 2026 Mr.doob (the license in full in slop-newyork-license.txt). Changed: typed for
// three.js 0.187's TSL; one material for every building, in our window bays
// and floors, with the pane shapes of each building's look, in place of one
// material per style; its hash through sin replaced by a multiply-and-fraction
// hash; no lit windows, lamps, light colours or glow, since the sun is fixed
// and there is no night; no faked reflections of neighbouring towers or the
// sky, which the environment and the screen space reflections give (M5.5-05,
// M5.5-06); no bump normals, air conditioners, painted signs on party walls,
// canyon bounce light or entrances; its drapes' pleats a triangle wave; the
// room's size in metres read from the screen, since a building's bay and
// floor are not attributes; and a shopfront and a framed door written here.

import {
  Fn,
  If,
  abs,
  clamp,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  mod,
  normalWorld,
  normalize,
  positionWorld,
  cameraPosition,
  select,
  smoothstep,
  sqrt,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { Color, type Node } from "three/webgpu";
import { BALCONY_TOLERANCE } from "./building-parts";
import { BUILDING_MATERIALS, BUILDING_PARTS, FACADES } from "./config";
import { physicalOnly } from "./materials";
import { FACADE } from "../theme/model";
import { gridLineD, tableCell, tableNoise } from "./noise";

type F = Node<"float">;
type V2 = Node<"vec2">;
type V3 = Node<"vec3">;
type V4 = Node<"vec4">;

/** Which shader draws each `FACADE` kind. `none` is no wall's, and `bays` the lines on a car park's asphalt. */
export const FACADE_SHADERS = {
  none: null,
  windows: "masonry",
  storefront: "shopfront",
  curtain: "curtain",
  doors: "door",
  bands: "ribbon",
  bays: null,
  shop: "shop",
} as const satisfies Record<keyof typeof FACADE, FacadeShader | null>;

/** The facade shaders. */
export const SHADERS = ["masonry", "curtain", "ribbon", "shopfront", "door", "shop"] as const;
export type FacadeShader = (typeof SHADERS)[number];

/** The `FACADE` kinds `shader` draws. */
export function kindsOf(shader: FacadeShader): number[] {
  return (Object.keys(FACADE_SHADERS) as (keyof typeof FACADE)[]).filter((k) => FACADE_SHADERS[k] === shader).map((k) => FACADE[k]);
}

/** The shaders that show a room behind their glass at High: every one with glass but the shopfront, whose shop comes with its awnings and signs. */
export const ROOM_SHADERS: readonly FacadeShader[] = ["masonry", "curtain", "ribbon"];
const ROOM_KINDS = ROOM_SHADERS.flatMap(kindsOf);

/** Every `FACADE` kind a facade shader draws: the walls' and the shops', and not a car park's bays. */
const FACADE_KINDS = (Object.keys(FACADE_SHADERS) as (keyof typeof FACADE)[]).filter((k) => FACADE_SHADERS[k] !== null).map((k) => FACADE[k]);

/** True where `kind`, a whole number carried as a float, is one of `kinds`. */
function isKind(kind: F, kinds: readonly number[]): Node<"bool"> {
  let out: Node<"bool"> | null = null;
  for (const k of kinds) {
    const is = kind.greaterThan(k - 0.5).and(kind.lessThan(k + 0.5));
    out = out ? out.or(is) : is;
  }
  return out ?? kind.lessThan(-1);
}

/** 1 while the facade shaders draw, 0 while the walls keep Low's window pattern. A uniform: a switch changes no shader. */
const facadesOn = uniform(0);
/** 1 while the rooms behind the glass draw. Only with the facades on. */
const roomsOn = uniform(0);

/** Draws the facade shaders, or Low's window pattern. */
export function setFacades(on: boolean): void {
  facadesOn.value = on ? 1 : 0;
}

/** Draws the rooms behind the glass, or the glass alone. */
export function setRooms(on: boolean): void {
  roomsOn.value = on ? 1 : 0;
}

/** Whether the facade shaders and the rooms draw now. */
export function facadeLookNow(): { facades: boolean; rooms: boolean } {
  return { facades: facadesOn.value === 1, rooms: roomsOn.value === 1 };
}

/** A colour as a vec3 node, in the linear working space. */
function lin(hex: number): V3 {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
}

/** One of `colours` by `k` in [0, 1). */
function pick(colours: readonly number[], k: F): V3 {
  const at = floor(k.mul(colours.length));
  let out = lin(colours[0] ?? 0);
  for (let i = 1; i < colours.length; i++) out = select(at.greaterThan(i - 0.5), lin(colours[i] ?? 0), out) as unknown as V3;
  return out;
}

/** A number in [0, 1) from `p`, by multiplies and fractions alone (building-meshes.ts, `hash2`). */
function hash(p: V2): F {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const b = a.add(dot(a, a.yzx.add(33.33)));
  return fract(b.x.add(b.y).mul(b.z));
}

/** The shapes a shop's sign comes in: a wide board with a border and a disc, a short board and a pill each with a disc, and a wide board with a band. */
export const SIGN_SHAPES = 4;

/** The wall colours a shop seed reads, packed as building-meshes.ts packs them: a remainder, exact in a float32. */
const WALL_SPREAD = 997;
/** More than the looks a building can have (building-tint.ts, `LOOKS`), so each wall colour's looks stay apart. */
const LOOK_SPREAD = 32;

/**
 * The number a building's shops are picked by: its look (building-tint.ts, `lookFor`) and its packed wall colour,
 * so two neighbours with one look still differ. Both come from the building's id, so the same building gets the
 * same shops every time, whatever its use.
 */
export function shopSeed(look: F, wallPacked: F): F {
  return look.add(mod(wallPacked, WALL_SPREAD).mul(LOOK_SPREAD));
}

/** `shopSeed` in numbers, for the tests. */
export function shopSeedOf(look: number, wallPacked: number): number {
  return look + (wallPacked % WALL_SPREAD) * LOOK_SPREAD;
}

/**
 * A shop's sign and colours, from its building's shop seed (`shopSeed`) and its place in the row, the shop's facade cell: its sign's
 * shape, 0 to `SIGN_SHAPES` - 1, whether its awning is striped, 0 or 1, and where in the theme's lists its awning,
 * sign and mark colours are, each in [0, 1). The same shop gets the same every time, and so does `signOfShop`,
 * its twin in numbers, which the tests read.
 */
function signOf(seed: F, shop: F): { shape: F; striped: F; awning: F; sign: F; mark: F } {
  // Rounded: the seed reaches the fragment through a varying, a few thousandths off its whole number in places, and the hash
  // would make each of those a different sign, a speckle of signs across the board.
  const building = floor(seed.add(0.5));
  const a = hash(vec2(shop.add(0.5), building.mul(0.37).add(11.3)));
  const b = hash(vec2(building.add(3.1), shop.mul(1.7).add(5.9)));
  return { shape: floor(a.mul(SIGN_SHAPES)), striped: floor(fract(a.mul(3.7)).add(0.5)), awning: fract(a.mul(7.31)), sign: b, mark: fract(b.mul(5.17)) };
}

/** `signOf` in numbers: the same arithmetic, for the tests. */
export function signOfShop(building: number, shop: number): { shape: number; striped: number; awning: number; sign: number; mark: number } {
  const fr = (x: number) => x - Math.floor(x);
  const h = (x: number, y: number) => {
    const a = [fr(x * 0.1031), fr(y * 0.1031), fr(x * 0.1031)] as const;
    const d = a[0] * (a[1] + 33.33) + a[1] * (a[2] + 33.33) + a[2] * (a[0] + 33.33);
    return fr((a[0] + d + (a[1] + d)) * (a[2] + d));
  };
  const a = h(shop + 0.5, building * 0.37 + 11.3);
  const b = h(building + 3.1, shop * 1.7 + 5.9);
  return { shape: Math.floor(a * SIGN_SHAPES), striped: Math.floor(fr(a * 3.7) + 0.5), awning: fr(a * 7.31), sign: b, mark: fr(b * 5.17) };
}

/**
 * The share of a footprint `w` wide round `x` where `x`'s fraction lies in [a, b]: a pulse box-filtered, so it
 * settles to its mean, b - a, once its period is under a pixel. Slop New York's `filteredPulse`.
 */
function pulse(x: F, a: F | number, b: F | number, w: F): F {
  const lo = typeof a === "number" ? float(a) : a;
  const hi = typeof b === "number" ? float(b) : b;
  const hw = max(w, 0.0001).mul(0.5);
  const integral = (t: F) =>
    floor(t)
      .mul(hi.sub(lo))
      .add(clamp(fract(t), lo, hi).sub(lo));
  return clamp(
    integral(x.add(hw))
      .sub(integral(x.sub(hw)))
      .div(hw.mul(2)),
    0,
    1,
  );
}

/** What the facade shaders need of a wall's fragment. */
export interface FacadeInput {
  /** The vertex's `FACADE`. */
  kind: F;
  /** Where the fragment is along its face in window cells: bays, or half bays for paired windows. */
  cellU: F;
  /** Where the fragment is along its face in window bays. */
  bay: F;
  /**
   * On the front or back of a box with balconies (theme/model.ts, `BALCONY_FACE`, #764): 1 where the box stands on the
   * ground, so its ground floor takes none, 2 where it stands higher and its first floor takes them too; else 0.
   */
  balcony: F;
  /** How high, in floors from the foot of its box. */
  up: F;
  /** The pane's place in its cell: u0, u1, v0, v1 (building-meshes.ts, `PANES`). */
  rect: V4;
  /** The wall's colour, linear, dulled for a building nobody uses. */
  wall: V3;
  /** What Low draws in an opening: tinted glass, boards or a door, dulled the same way. */
  opening: V3;
  /** The building's seed, from its look. */
  seed: F;
  /** An abandoned building's panes are boarded: no room behind them. */
  boarded: Node<"bool">;
  /** How dark its rooms are for its use: 1 in use. */
  roomDark: F;
  /** What Low draws: the pattern's colour, and the surface's finish with the glass's on its panes. */
  low: { colour: V3; roughness: F; metalness: F };
  /** The glass's finish, the theme's. */
  glass: { roughness: number; metalness: number };
  /** The surface's own finish, with no glass: a wall's, or a trim box's that carries windows. */
  wallFinish: { roughness: F; metalness: F };
  /** A whole number for the building that its shops' colours and signs are picked by (`shopSeed`). */
  building: F;
  /** On a `FACADE.shop`: 1 on a sign board, 0 on an awning's canvas (`SHOP_CODES`, theme/model.ts). */
  sign: F;
  /** The theme's shopfront colours (`shopfronts` in its palettes): awnings' canvas, signs and the marks on them. */
  shops: ShopColours;
  /** A colour, linear, dulled as the wall is for a building nobody uses: a closed shop's awning and sign fade with it. */
  dull: (colour: V3) => V3;
  /**
   * What the wall is built of, by the house and industrial materials (building-materials.ts, `DOOR_STYLE`): 0 the
   * facade's own masonry, 1 a house's cladding, with painted garage doors, 2 a factory's metal, with roller doors.
   * A material wall has no stone courses: the material draws its own.
   */
  material: F;
  /** A garage door's paint and a roller door's steel, linear, and their finishes (the theme's `materials`, M5.5-12). */
  doorPaint: { garage: V3; roller: V3; garageFinish: { roughness: number; metalness: number }; rollerFinish: { roughness: number; metalness: number } };
}

/** The colours the shopfronts pick from, by a hash of the building and the shop (`signOf`). */
export interface ShopColours {
  awnings: readonly number[];
  signs: readonly number[];
  marks: readonly number[];
}

/** A facade's look: its colour and finish. */
export interface FacadeLook {
  colour: V3;
  roughness: F;
  metalness: F;
}

/** Roughness and metalness, each 0 to 1, in one float: exact in a float32. */
function packFinish(roughness: F, metalness: F): F {
  return floor(clamp(roughness, 0, 1).mul(1023).add(0.5))
    .mul(1024)
    .add(floor(clamp(metalness, 0, 1).mul(1023).add(0.5)));
}

/**
 * A wall's look with the facade shaders: Low's `low` where they are off, on a surface that is no wall, and where a
 * bay or a floor is too small on screen to show detail; else the kind's shader, faded to Low's as it shrinks.
 */
export function facadeLook(i: FacadeInput): FacadeLook {
  const F_ = FACADES;
  const look = Fn(() => {
    // Every screen derivative first, outside the branches.
    const fw = vec2(fwidth(i.cellU), fwidth(i.up)).toVar();
    // The wall's horizontal direction in the world, and how many metres a cell and a floor are: both coordinates
    // are affine over a face, so the ratio of their derivatives is exact.
    const n = normalWorld;
    const across = normalize(vec3(n.z.negate(), 0, n.x.add(1e-5)));
    const along = dot(positionWorld, across);
    const dax = dFdx(along);
    const day = dFdy(along);
    const dux = dFdx(i.cellU);
    const duy = dFdy(i.cellU);
    const dyx = dFdx(positionWorld.y);
    const dyy = dFdy(positionWorld.y);
    const dvx = dFdx(i.up);
    const dvy = dFdy(i.up);
    const cellRaw = sqrt(
      dax
        .mul(dax)
        .add(day.mul(day))
        .div(max(dux.mul(dux).add(duy.mul(duy)), 1e-14)),
    );
    const floorRaw = sqrt(
      dyx
        .mul(dyx)
        .add(dyy.mul(dyy))
        .div(max(dvx.mul(dvx).add(dvy.mul(dvy)), 1e-14)),
    );
    const dbx = dFdx(i.bay);
    const dby = dFdy(i.bay);
    const bayRaw = sqrt(
      dax
        .mul(dax)
        .add(day.mul(day))
        .div(max(dbx.mul(dbx).add(dby.mul(dby)), 1e-14)),
    );
    const bayMetres = clamp(bayRaw, 0.8, 12).toVar();
    const fwBay = fwidth(i.bay).toVar();
    // How far the fragment is from the camera, for the balconies painted where the parts near the camera are not.
    // Across the ground, as the parts near the camera measure it (building-part-meshes.ts).
    const distance = length(positionWorld.xz.sub(cameraPosition.xz)).toVar();
    const cellMetres = clamp(cellRaw, F_.rooms.bayMetres[0], F_.rooms.bayMetres[1]).toVar();
    const floorMetres = clamp(floorRaw, F_.rooms.floorMetres[0], F_.rooms.floorMetres[1]).toVar();
    // A shop's sign board is its cell wide and its floor high: how many board heights wide it is, so its shapes keep theirs.
    const boardAspect = clamp(cellRaw.div(max(floorRaw, 1e-4)), 1, 40).toVar();
    // Which way along the wall the cells count, so a room's perspective runs the right way.
    const sense = select(dax.mul(dux).add(day.mul(duy)).lessThan(0), float(-1), float(1)).toVar();

    const detail = float(1)
      .sub(smoothstep(F_.detailFade[0], F_.detailFade[1], max(fw.x, fw.y)))
      .toVar();
    const out = vec4(i.low.colour, packFinish(i.low.roughness, i.low.metalness)).toVar();
    const wallKind = isKind(i.kind, FACADE_KINDS);
    // A shopfront fades its own sign when it is small, and keeps its colours however far: a canvas going grey with distance would show.
    const shop = isKind(i.kind, [FACADE.shop]);
    const shown = select(shop, float(1), detail).toVar();
    // Balconies on flats (#764) are painted where the balconies near the camera have faded out (building-parts.ts),
    // and stay when a wall's other detail fades to Low's: a floor is still a few pixels tall there.
    const far = smoothstep(float(BUILDING_PARTS.facade.drawWithin - BUILDING_PARTS.facade.fade), float(BUILDING_PARTS.facade.drawWithin), distance)
      .mul(select(i.balcony.greaterThan(0.5), float(1), float(0)))
      .toVar();
    If(facadesOn.greaterThan(0.5).and(wallKind).and(i.up.greaterThan(0)).and(shown.greaterThan(0)), () => {
      const u = fract(i.cellU);
      const v = fract(i.up);
      const r = i.rect;
      const colour = vec3(i.wall).toVar();
      const rough = float(i.wallFinish.roughness).toVar();
      const metal = float(i.wallFinish.metalness).toVar();
      // The glass: how much of the fragment, and what it shows, Low's tint or, at High, the room behind it.
      const glassShare = float(0).toVar();
      const glassColour = vec3(i.opening).toVar();
      const glassRough = float(i.glass.roughness).toVar();
      const glassMetal = float(i.glass.metalness).toVar();
      // Where the fragment is on the pane, 0 to 1 from its sill and from its left.
      const winU = clamp(u.sub(r.x).div(max(r.y.sub(r.x), 0.01)), 0, 1);
      const winV = clamp(v.sub(r.z).div(max(r.w.sub(r.z), 0.01)), 0, 1);
      const cell = vec2(floor(i.cellU), floor(i.up));

      const draw: Record<FacadeShader, () => void> = {
        masonry: () => {
          // Masonry: a window set into the wall, its frame, a sill and a head, in stone courses.
          const M = F_.masonry;
          const fx = float(M.frame);
          const open = pulse(u, r.x, r.y, fw.x).mul(pulse(v, r.z, r.w, fw.y));
          const pane = pulse(u, r.x.add(fx), r.y.sub(fx), fw.x).mul(pulse(v, r.z.add(fx), r.w.sub(fx), fw.y));
          // The meeting rail of the sashes, and a mullion down a wide window.
          const midV = r.z.add(r.w).mul(0.5);
          const rail = pulse(v, midV.sub(M.sash), midV.add(M.sash), fw.y);
          const midU = r.x.add(r.y).mul(0.5);
          const mullion = pulse(u, midU.sub(M.sash), midU.add(M.sash), fw.x).mul(step01(r.y.sub(r.x).sub(0.55)));
          const sash = max(rail, mullion).mul(pane);
          const glass = pane.sub(sash);
          // The recess: the head and one jamb in shadow.
          const shadow = max(smoothstep(float(1 - M.lintel), float(1), winV), float(1).sub(smoothstep(float(0), float(M.jamb), winU))).mul(M.recessDark);
          const span = pulse(u, r.x.sub(M.sillReach), r.y.add(M.sillReach), fw.x);
          const sillTop = pulse(v, r.z.sub(M.sill), r.z, fw.y).mul(span);
          const sillShadow = pulse(v, r.z.sub(M.sill + M.sillShadow), r.z.sub(M.sill), fw.y).mul(span);
          const head = pulse(v, r.w, r.w.add(M.head), fw.y).mul(span);
          // Stone courses, each block its own shade, faded before a course is under a couple of pixels.
          const courseUp = i.up.mul(M.courses);
          const course = floor(courseUp);
          // None on a material wall (M5.5-12): its siding, brick, stucco or metal draws its own.
          const courseFade = float(1)
            .sub(smoothstep(0.25, 0.6, max(fw.y.mul(M.courses), fw.x.mul(3))))
            .mul(select(i.material.lessThan(0.5), float(1), float(0)));
          const joint = gridLineD(courseUp, fw.y.mul(M.courses), 1, 0.04).mul(courseFade);
          const block = tableCell(vec2(floor(i.cellU.mul(3).add(mod(course, 2).mul(0.5))), course).add(i.seed.mul(7)))
            .x.sub(0.5)
            .mul(courseFade);
          // Streaks of dirt washed down from each sill.
          const streak = tableNoise(vec2(i.cellU.mul(5), i.up.mul(0.6)).add(i.seed.mul(3))).x.mul(float(1).sub(smoothstep(float(0), r.z, v))).mul(float(1).sub(smoothstep(0.25, 0.6, fw.x.mul(5))));
          const stone = i.wall
            .mul(float(1).add(block.mul(M.blockTone)))
            .mul(float(1).sub(joint.mul(M.courseDark)))
            .mul(float(1).sub(streak.mul(M.streaks)));
          const wall = mix(mix(stone, i.wall.mul(M.headTone), head), lin(M.sillColour), sillTop).mul(float(1).sub(sillShadow.mul(M.sillShadowDark)));
          const frameColour = pick(M.frameColours, fract(i.seed.mul(0.61803)));
          const frame = open.sub(glass);
          colour.assign(mix(wall, frameColour.mul(float(1).sub(shadow.mul(0.5))), frame));
          rough.assign(mix(rough, float(M.frameRoughness), frame));
          glassShare.assign(glass);
          glassColour.assign(glassColour.mul(float(1).sub(shadow)));
        },
        shop: () => {
          // A row of shops (M5.5-11): each shop's cell its own colours and its own sign, by a hash of the building and the shop.
          const S = F_.shop;
          const pick3 = signOf(i.building, floor(i.cellU));
          If(i.sign.lessThan(0.5), () => {
            // Canvas: the shop's colour, striped with the cream on some, a darker seam between shops and a lighter crown.
            const stripeU = i.cellU.mul(S.stripes);
            // Box-filtered, the stripes settle to half cream before they are under a pixel.
            const stripe = pulse(stripeU, float(0), float(0.5), fw.x.mul(S.stripes)).mul(pick3.striped);
            const base = i.dull(pick(i.shops.awnings, pick3.awning));
            // Bind striped awnings in their solid colour and plain ones in cream.
            const hem = pulse(v, float(0), float(S.hem), fw.y).mul(detail);
            const cream = mix(stripe, float(1).sub(pick3.striped), hem);
            const canvas = mix(base, i.dull(lin(S.cream)), cream);
            const seam = gridLineD(i.cellU, fw.x, 1, S.seam);
            colour.assign(canvas.mul(float(1).sub(seam.mul(S.seamDark))).mul(mix(float(S.foot), float(1), clamp(v, 0, 1))));
            rough.assign(float(S.canvasRoughness));
            metal.assign(float(0));
          }).Else(() => {
            // A sign board: the fascia's colour round a sign of the shop's shape and colours, with a mark and no words.
            const p = vec2(u.sub(0.5).mul(boardAspect), v.sub(0.5));
            // The shapes: 0 a wide board with a border and a disc, 1 a short board with a disc, 2 a pill with a disc, 3 a wide board with a band.
            const isPill = pick3.shape.greaterThan(1.5).and(pick3.shape.lessThan(2.5));
            const half = vec2(select(pick3.shape.lessThan(0.5).or(pick3.shape.greaterThan(2.5)), float(S.wide), select(pick3.shape.lessThan(1.5), float(S.short), float(S.pill))).mul(boardAspect), float(S.high));
            const radius = select(isPill, float(S.high), float(S.corner));
            const q = abs(p).sub(half).add(radius);
            const sdf = length(max(q, vec2(0, 0))).add(min(max(q.x, q.y), float(0))).sub(radius);
            // A pixel's size in board heights, the larger of up the board and along it: seen at an angle the board narrows along before it shrinks up.
            const aa = max(max(fw.x.mul(boardAspect), fw.y), 0.0001);
            const panel = smoothstep(aa, aa.negate(), sdf);
            const border = panel.sub(smoothstep(aa, aa.negate(), sdf.add(S.border)));
            const disc = smoothstep(aa, aa.negate(), length(p.sub(vec2(half.x.negate().add(S.logo * 1.6), 0))).sub(S.logo)).mul(panel);
            const band = pulse(v, float(0.5 - S.band), float(0.5 + S.band), aa).mul(pulse(u, float(0.5).sub(half.x.div(boardAspect).mul(0.6)), float(0.5).add(half.x.div(boardAspect).mul(0.6)), aa.div(boardAspect)));
            // The shapes fade to their share of the board before they are under a couple of pixels, either way.
            const fade = float(1).sub(smoothstep(0.25, 0.6, aa));
            const mark = select(pick3.shape.lessThan(0.5), border.add(disc), select(pick3.shape.greaterThan(2.5), band, disc));
            const sign = i.dull(pick(i.shops.signs, pick3.sign));
            const markColour = i.dull(pick(i.shops.marks, pick3.mark));
            const drawn = mix(mix(i.wall, sign, panel), markColour, clamp(mark, 0, 1).mul(panel));
            const far = mix(i.wall, sign, float(S.cover));
            colour.assign(mix(far, drawn, fade));
            rough.assign(mix(rough, float(S.signRoughness), panel.mul(fade)));
          });
        },
        shopfront: () => {
          // A shopfront: glass in a metal frame, a mullion and a transom bar, over a stall riser.
          const S = F_.storefront;
          const f = float(S.frame);
          const riserTop = max(r.z, float(S.riser));
          const inX = pulse(u, r.x, r.y, fw.x);
          const open = inX.mul(pulse(v, riserTop, r.w, fw.y));
          const riser = inX.mul(pulse(v, float(0), riserTop, fw.y));
          const transomAt = riserTop.add(r.w.sub(riserTop).mul(S.transom));
          const bars = max(pulse(u, float(0.5).sub(f.mul(0.5)), float(0.5).add(f.mul(0.5)), fw.x), pulse(v, transomAt.sub(f.mul(0.5)), transomAt.add(f.mul(0.5)), fw.y));
          const glass = pulse(u, r.x.add(f), r.y.sub(f), fw.x)
            .mul(pulse(v, riserTop.add(f), r.w.sub(f), fw.y))
            .mul(float(1).sub(bars));
          const frame = open.sub(glass);
          colour.assign(mix(mix(i.wall, i.wall.mul(S.riserTone), riser), lin(S.frameColour), frame));
          rough.assign(mix(rough, float(S.frameRoughness), frame));
          metal.assign(mix(metal, float(S.frameMetalness), frame));
          glassShare.assign(glass);
        },
        curtain: () => curtainWall(true),
        ribbon: () => curtainWall(false),
        door: () => {
          // A loading or garage door: framed, with joints between its panels. A house's garage door is painted, in
          // sections; a factory's a roller door of steel slats (M5.5-12, `BUILDING_MATERIALS.doors`).
          const D = F_.doors;
          const MD = BUILDING_MATERIALS.doors;
          const house = i.material.greaterThan(0.5).and(i.material.lessThan(1.5));
          const factory = i.material.greaterThan(1.5);
          const f = float(D.frame);
          const open = pulse(u, r.x, r.y, fw.x).mul(pulse(v, r.z, r.w, fw.y));
          const leaf = pulse(u, r.x.add(f), r.y.sub(f), fw.x).mul(pulse(v, r.z, r.w.sub(f), fw.y));
          const panels = select(house, float(MD.garageSections), select(factory, float(MD.rollerSlats), float(D.panels)));
          const panelUp = winV.mul(panels);
          const joints = gridLineD(panelUp, fw.y.div(max(r.w.sub(r.z), 0.01)).mul(panels), 1, 0.04);
          const jointDark = select(house.or(factory), float(MD.jointDark), float(D.jointDark));
          const paint = select(house, i.dull(i.doorPaint.garage), select(factory, i.dull(i.doorPaint.roller), i.opening));
          const frame = open.sub(leaf);
          colour.assign(mix(mix(i.wall, paint.mul(float(1).sub(joints.mul(jointDark))), leaf), i.wall.mul(D.frameTone), frame));
          const g = i.doorPaint.garageFinish;
          const k = i.doorPaint.rollerFinish;
          rough.assign(mix(rough, select(house, float(g.roughness), select(factory, float(k.roughness), rough)), leaf));
          metal.assign(mix(metal, select(house, float(g.metalness), select(factory, float(k.metalness), metal)), leaf));
        },
      };
      /** A curtain wall, with a floor of louvres now and then, or ribbons of glass: panes between aluminium mullions, a spandrel at each floor. */
      function curtainWall(plantFloors: boolean): void {
        const C = F_.curtain;
        const frame = mix(i.wall, lin(C.frameColour), C.frameMix);
        const floorNo = floor(i.up);
        const plantShare = plantFloors
          ? select(floorNo.greaterThan(C.plantFrom - 0.5).and(mod(floorNo.add(floor(i.seed)), C.plantEvery).greaterThan(C.plantEvery - 1.5)), float(1), float(0))
          : float(0);
        const inV = pulse(v, r.z, r.w, fw.y);
        const glass = pulse(u, r.x, r.y, fw.x).mul(inV).mul(float(1).sub(plantShare));
        const spandrel = float(1).sub(inV);
        const caps = pulse(u, r.x.sub(C.cap), r.x, fw.x)
          .add(pulse(u, r.y, r.y.add(C.cap), fw.x))
          .mul(inV);
        // Louvres: a triangle wave up the floor, so its slats have no seam.
        const slat = abs(fract(v.mul(C.louvres)).sub(0.5)).mul(2);
        const louvres = frame.mul(mix(float(0.36), float(0.76), slat));
        const metalWall = mix(mix(frame, frame.mul(C.spandrelTone), spandrel), frame.mul(1.25), clamp(caps, 0, 1));
        colour.assign(mix(metalWall, louvres, plantShare));
        rough.assign(float(C.frameRoughness));
        metal.assign(float(C.frameMetalness));
        glassShare.assign(glass);
        // Each pane a little rougher or smoother than the next: no two reflect quite alike.
        glassRough.assign(
          glassRough.add(
            hash(cell.add(vec2(i.seed.mul(3.7), 11.3)))
              .sub(0.5)
              .mul(C.warble),
          ),
        );
      }
      // One branch for each shader, on the kinds `FACADE_SHADERS` gives it.
      let chain: ReturnType<typeof If> | null = null;
      for (const shader of SHADERS) {
        const these = isKind(i.kind, kindsOf(shader));
        chain = chain ? chain.ElseIf(these, draw[shader]) : If(these, draw[shader]);
      }

      // The rooms behind the glass, at High, where there is glass and no boards.
      If(roomsOn.greaterThan(0.5).and(glassShare.greaterThan(0.001)).and(i.boarded.not()).and(isKind(i.kind, ROOM_KINDS)), () => {
        const room = roomBehind(i.cellU, i.up, winU, winV, cell, cellMetres, floorMetres, sense, i.seed, fw).mul(i.roomDark);
        const grime = float(F_.glass.grime).add(
          float(1)
            .sub(smoothstep(0, 0.32, winV))
            .mul(F_.glass.sillGrime),
        );
        glassColour.assign(mix(room, glassColour, clamp(grime, 0, 0.9)));
        glassRough.assign(float(F_.rooms.glass.roughness));
        glassMetal.assign(float(F_.rooms.glass.metalness));
      });

      const c = mix(colour, glassColour, glassShare);
      const rr = mix(rough, glassRough, glassShare);
      const mm = mix(metal, glassMetal, glassShare);
      out.assign(vec4(mix(i.low.colour, c, shown), packFinish(mix(i.low.roughness, rr, shown), mix(i.low.metalness, mm, shown))));
    });
    // The balconies, over whatever the wall shows, its detail or Low's pattern: in columns of whole window bays at least
    // `span` wide from the face's start, as the parts near the camera stand, at each floor that takes one a slab under
    // the floor line, a shadow under the slab and a railing over the foot of the floor.
    If(facadesOn.greaterThan(0.5).and(wallKind).and(i.up.greaterThan(0)).and(far.greaterThan(0)), () => {
      const P = BUILDING_PARTS.balconies;
      const B = F_.balconies;
      // building-parts.ts, `balconyGroup`.
      const group = max(float(1), floor(float(P.span).div(bayMetres).sub(BALCONY_TOLERANCE)).add(1));
      const columnMetres = bayMetres.mul(group);
      const share = min(float(P.most), columnMetres.mul(P.width)).div(columnMetres);
      const inColumn = pulse(i.bay.div(group), float(0.5).sub(share.mul(0.5)), float(0.5).add(share.mul(0.5)), fwBay.div(group));
      const floorM = clamp(floorRaw, 2.4, 8);
      const slabH = float(P.slab).div(floorM);
      const railTop = float(P.rail.height).div(floorM);
      const shadowH = float(B.shadow).div(floorM);
      // The first floor that takes one: a box on the ground keeps its ground floor bare (theme/model.ts, `BALCONY_FACE`).
      const first = select(i.balcony.greaterThan(1.5), float(0), float(1));
      const storey = floor(i.up);
      const v = fract(i.up);
      const amount = far.mul(inColumn);
      // The railing stands on this floor's balcony; the slab and its shadow, near the top of this floor, are the next one's.
      const here = select(storey.greaterThan(first.sub(0.5)), float(1), float(0));
      const next = select(storey.add(1).greaterThan(first.sub(0.5)), float(1), float(0));
      const rail = pulse(v, float(0), railTop, fw.y).mul(here).mul(amount).mul(B.railCover);
      const slab = pulse(v, float(1).sub(slabH), float(1), fw.y).mul(next).mul(amount);
      const shade = pulse(v, float(1).sub(slabH).sub(shadowH), float(1).sub(slabH), fw.y).mul(next).mul(amount).mul(B.shadowDark);
      // Glass railings on a glass wall, as the parts near the camera have.
      const railColour = i.dull(select(isKind(i.kind, [FACADE.curtain]), lin(B.glassRail), lin(B.railColour)));
      const finish = out.w;
      const packedRough = floor(finish.div(1024));
      const rough = packedRough.div(1023);
      const metal = finish.sub(packedRough.mul(1024)).div(1023);
      const colour = mix(mix(out.xyz.mul(float(1).sub(shade)), railColour, rail), i.dull(lin(B.slabColour)), slab);
      out.assign(vec4(colour, packFinish(mix(mix(rough, float(B.railRoughness), rail), float(B.slabRoughness), slab), mix(mix(metal, float(B.railMetalness), rail), float(0), slab))));
    });
    return out;
  })();
  const p = look.w;
  const r = floor(p.div(1024));
  // The facades are on only where the materials are physically based (Balanced and High), so Low's Lambert shader
  // leaves them out and keeps Low's pattern: no facade code to compile or skip there.
  return {
    colour: physicalOnly(i.low.colour, look.xyz),
    roughness: physicalOnly(i.low.roughness, r.div(1023)),
    metalness: physicalOnly(i.low.metalness, p.sub(r.mul(1024)).div(1023)),
  };
}

/** 1 where `x` is above 0, else 0. */
function step01(x: F): F {
  return select(x.greaterThan(0), float(1), float(0));
}

/**
 * The room behind a window, never lit, as Slop New York's `evaluateApartmentInterior`: a box two or three cells wide
 * and a floor high, its far walls found along the ray from the camera, with a plaster wall, a skirting, a wooden floor
 * and a rug, a ceiling, a door and a picture on the back wall, darker into its corners and towards the back, and the
 * window's curtains. `cellU` and `up` place the fragment in cells and floors, `winU` and `winV` on its pane, `cell`
 * its window; `cellMetres` and `floorMetres` say how big they are, `sense` which way the cells count along the wall,
 * `fw` how many cells and floors a pixel covers. Where that is more than a few pixels' worth the room fades to its
 * mean colour.
 */
function roomBehind(cellU: F, up: F, winU: F, winV: F, cell: V2, cellMetres: F, floorMetres: F, sense: F, seed: F, fw: V2): V3 {
  const R = FACADES.rooms;
  const floorNo = floor(up);
  const h1 = hash(vec2(floorNo.mul(41.3), seed.mul(1.7).add(4.1)));
  const h2 = hash(vec2(floorNo.mul(73.7), seed.add(9.2)));
  // Each room two or three cells wide, its partitions behind the piers, shifted a whole cell from floor to floor.
  const roomCells = select(h1.greaterThan(0.5), float(3), float(2));
  const phase = floor(h2.mul(roomCells));
  const roomU = cellU.add(phase).div(roomCells);
  const roomId = vec2(floor(roomU), floorNo);
  const roomW = cellMetres.mul(roomCells);
  const roomH = floorMetres.mul(0.92);
  const depth = roomH.mul(R.depth);
  // Where the ray enters: across the room from its middle, and up from its middle, the sill a little over the floor.
  const ox = fract(roomU).sub(0.5).mul(roomW);
  const oy = winV.sub(0.46).mul(roomH.mul(0.62));
  // The ray in the room's frame: across the wall, up, and into the building.
  const n = normalWorld;
  const across = normalize(vec3(n.z.negate(), 0, n.x.add(1e-5)));
  const ray = normalize(positionWorld.sub(cameraPosition));
  const dx = dot(ray, across).mul(sense);
  const dy = ray.y;
  const dz = max(abs(dot(ray, n)), 0.05);
  const sx = select(dx.lessThan(0), float(-1), float(1));
  const sy = select(dy.lessThan(0), float(-1), float(1));
  const tx = roomW
    .mul(0.5)
    .sub(ox.mul(sx))
    .div(max(abs(dx), 0.0001));
  const ty = roomH
    .mul(0.5)
    .sub(oy.mul(sy))
    .div(max(abs(dy), 0.0001));
  const tz = float(R.setback).add(depth).div(dz);
  const t = min(min(tx, ty), tz);
  const hx = ox.add(dx.mul(t));
  const hy = oy.add(dy.mul(t));
  const hz = dz.mul(t);
  const q = clamp(vec3(hx.div(roomW).add(0.5), hy.div(roomH).add(0.5), hz.sub(R.setback).div(depth)), vec3(0, 0, 0), vec3(1, 1, 1));
  const onBack = select(tz.lessThanEqual(tx).and(tz.lessThanEqual(ty)), float(1), float(0));
  const onY = select(ty.lessThanEqual(tx).and(ty.lessThanEqual(tz)), float(1), float(0));
  const onCeiling = onY.mul(select(dy.greaterThan(0), float(1), float(0)));
  const onFloor = onY.sub(onCeiling);

  const s1 = hash(roomId.add(vec2(seed, 19.4)));
  const s2 = hash(roomId.add(vec2(seed.mul(1.9), 83.1)));
  const plaster = mix(mix(lin(R.walls[0]), lin(R.walls[1]), s1), lin(R.walls[2]), s2.mul(0.6));
  const wall = mix(plaster, plaster.mul(0.5), select(q.y.lessThan(0.06), float(1), float(0)));
  const seam = select(fract(q.x.mul(7)).greaterThan(0.92), float(1), float(0));
  const boards = mix(lin(R.floors[0]), lin(R.floors[1]), s1).mul(float(1).sub(seam.mul(0.3)));
  const rug = mix(lin(R.rugs[0]), lin(R.rugs[1]), s2);
  const inRug = select(
    abs(q.x.sub(0.5))
      .lessThan(0.28)
      .and(abs(q.z.sub(0.58)).lessThan(0.25)),
    float(0.88),
    float(0),
  );
  const floorColour = mix(boards, rug, inRug);
  const ceiling = mix(plaster, lin(R.ceiling), 0.28);
  const doorX = mix(float(0.24), float(0.76), s1);
  const door = mix(lin(R.doors[0]), lin(R.doors[1]), select(s2.greaterThan(0.5), float(1), float(0)));
  const inDoor = select(
    abs(q.x.sub(doorX))
      .lessThan(0.09)
      .and(abs(q.y.sub(0.34)).lessThan(0.34)),
    float(1),
    float(0),
  );
  const picX = select(s1.greaterThan(0.5), float(0.28), float(0.72));
  const inFrame = select(
    abs(q.x.sub(picX))
      .lessThan(0.085)
      .and(abs(q.y.sub(0.56)).lessThan(0.095)),
    float(1),
    float(0),
  );
  const inCanvas = select(
    abs(q.x.sub(picX))
      .lessThan(0.065)
      .and(abs(q.y.sub(0.56)).lessThan(0.075)),
    float(1),
    float(0),
  );
  const picture = mix(lin(R.pictures[0]), lin(R.pictures[1]), fract(s1.add(s2)));
  const back = mix(mix(mix(wall, door, inDoor), lin(R.pictureFrame), inFrame), picture, inCanvas);
  const shell = mix(mix(mix(wall, floorColour, onFloor), ceiling, onCeiling), back, onBack);
  // Darker into the corners and towards the back.
  const edge = (x: F) => smoothstep(0, 0.16, x).mul(smoothstep(0, 0.16, float(1).sub(x)));
  const corners = mix(mix(edge(q.y).mul(edge(q.z)), edge(q.x).mul(edge(q.z)), onY), edge(q.x).mul(edge(q.y)), onBack);
  const shaded = shell.mul(mix(float(1 - R.corner), float(1), corners)).mul(mix(float(1), float(R.backDark), q.z));

  // The curtains, hung just inside the glass, each side its own width, by a hash of the window.
  const cu = clamp(winU.add(dx.div(dz).mul(0.06)), 0, 1);
  const w1 = hash(cell.add(vec2(seed.mul(0.8), 41.2)));
  const w2 = hash(cell.add(vec2(17.9, seed.mul(1.3))));
  const left = smoothstep(0.18, 1, w1);
  const right = smoothstep(0.18, 1, w2);
  const lw = left.mul(left).mul(0.48);
  const rw = right.mul(right).mul(0.48);
  const edgeAA = fw.x.mul(4).add(0.015);
  const inLeft = smoothstep(lw.add(edgeAA), lw.sub(edgeAA), cu).mul(select(lw.greaterThan(0.03), float(1), float(0)));
  const inRight = smoothstep(float(1).sub(rw).sub(edgeAA), float(1).sub(rw).add(edgeAA), cu).mul(select(rw.greaterThan(0.03), float(1), float(0)));
  const drape = clamp(max(inLeft, inRight), 0, 1);
  const fabric = pick(R.curtainColours, fract(s1.mul(5.7)));
  const pleatFade = float(1).sub(smoothstep(0.6, 1.6, fw.x.mul(48)));
  const pleat = abs(fract(cu.mul(24).add(w1)).sub(0.5))
    .mul(2)
    .sub(0.5)
    .mul(0.2)
    .mul(pleatFade)
    .add(0.95);
  const inside = mix(shaded, fabric.mul(pleat).mul(0.92), drape).mul(R.brightness);
  // Where a window is under a few pixels, its mean colour.
  return mix(inside, lin(R.mean), smoothstep(R.meanFade[0], R.meanFade[1], max(fw.x, fw.y)));
}
