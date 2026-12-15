// Where the parts near the camera stand (M5.5-13): the roof kit on each flat
// roof, and the cornices, balconies and entrances on the walls a generator
// marked for them (theme/model.ts, `roofs`, `solids` and `walls`). Plain
// typed arrays and no three.js, so placement can be tested in Node.
//
// The parts are decoration, as the street props are (street-props.ts): not
// sim state, never saved, and nothing in the game reads them. Each one is
// placed by a hash of the building's id, never by Math.random, so a building
// has the same parts for every player and after every reload.
//
// Every part is a box or an upright cylinder, `PART_STRIDE` floats: its
// kind (`PART`), the middle of its foot, its size along the model's x, up
// and along its z, and its colour as sRGB hex, which a float holds exactly.
// The model's frame is stretched to the lot (`sx`, `sz`), so sizes are in
// metres on the ground whatever the stretch; the layer turns and moves them
// to the building (building-part-meshes.ts).
//
// The roof kit is taken from the vertical slice's (M5.5-02), which drew the
// same kit on every roof of a size, as part of the model.

import { BUILDING_PARTS } from "./config";
import { cellHash, dice } from "./decor";
import { BALCONY_GROUND, FACADE, ROOF_STRIDE, SOLID_STRIDE, WALL_PARTS, WALL_STRIDE } from "../theme/model";

/** What a part is drawn as: a box in the kits' metal, a cylinder in it, a box in the building's trim, or a box of glass. */
export const PART = { metal: 0, round: 1, trim: 2, glass: 3 } as const;
export type PartKind = (typeof PART)[keyof typeof PART];
/** Floats per part: its kind, x, y and z of the middle of its foot, its size along x, up and along z, and its colour. */
export const PART_STRIDE = 8;

/** The colours the parts take, as sRGB hex: the kits' metals, the building's trim, and the glass. */
export interface PartColours {
  metals: readonly number[];
  trim: number;
  glass: number;
}

// Salts that give each kind of part its own dice from one hash.
const SALT_KIT = 0x3c6e;
const SALT_FACADE = 0x51a7;

/** x0, x1, z0, z1 on the ground. */
type Rect = readonly [number, number, number, number];

const between = (range: readonly [number, number], t: number) => range[0] + (range[1] - range[0]) * t;
const overlaps = (a: Rect, b: Rect) => a[0] < b[1] && b[0] < a[1] && a[2] < b[3] && b[2] < a[3];

/** The tallest a kit part stands over its roof, metres: a solid above that is no part's concern. */
const KIT_REACH = (() => {
  const u = BUILDING_PARTS.kit.units;
  return Math.max(u.h[1] + u.fan.h, BUILDING_PARTS.kit.vents.h[1], BUILDING_PARTS.kit.skylights.h, BUILDING_PARTS.kit.parapet.height[1]);
})();

function push(out: number[], kind: PartKind, x: number, y: number, z: number, w: number, h: number, d: number, colour: number): void {
  out.push(kind, x, y, z, w, h, d, colour);
}

/**
 * The roof kits of a model's flat roofs `roofs` (`ROOF_STRIDE` floats each), on a lot stretched by `sx` and `sz`, for
 * building `id`: a parapet round the edge of a share of roofs, mechanical units with fans, vents and skylights. Every
 * part but the parapet keeps `BUILDING_PARTS.kit.edge` in from the roof's edges, and none stands in any of `solids`
 * (`SOLID_STRIDE` floats each) or within `gap` of another part. Parts are added to `out`, `PART_STRIDE` floats each,
 * which is returned.
 */
export function roofKits(id: number, roofs: Float32Array | undefined, solids: Float32Array | undefined, sx: number, sz: number, colours: PartColours, out: number[] = []): number[] {
  const K = BUILDING_PARTS.kit;
  const metal = (roll: () => number) => colours.metals[Math.floor(roll() * colours.metals.length)] ?? colours.trim;
  for (let r = 0; roofs && r + ROOF_STRIDE <= roofs.length; r += ROOF_STRIDE) {
    const x0 = (roofs[r] ?? 0) * sx;
    const x1 = (roofs[r + 1] ?? 0) * sx;
    const z0 = (roofs[r + 2] ?? 0) * sz;
    const z1 = (roofs[r + 3] ?? 0) * sz;
    const y = roofs[r + 4] ?? 0;
    const w = x1 - x0;
    const d = z1 - z0;
    if (!(w > 0 && d > 0)) continue;
    const roll = dice(cellHash(0, id, r / ROOF_STRIDE, SALT_KIT));
    // What stands on the roof, or hangs low enough over it to meet a part, grown by the gap a part keeps.
    const taken: Rect[] = [];
    for (let s = 0; solids && s + SOLID_STRIDE <= solids.length; s += SOLID_STRIDE) {
      const top = solids[s + 3] ?? 0;
      const foot = solids[s + 2] ?? 0;
      if (top <= y + 0.01 || foot >= y + KIT_REACH) continue;
      const rect: Rect = [(solids[s] ?? 0) * sx - K.gap, (solids[s + 1] ?? 0) * sx + K.gap, (solids[s + 4] ?? 0) * sz - K.gap, (solids[s + 5] ?? 0) * sz + K.gap];
      if (overlaps(rect, [x0, x1, z0, z1])) taken.push(rect);
    }
    // Where a part's footprint may lie: `edge` in from every side.
    const a0 = x0 + K.edge;
    const a1 = x1 - K.edge;
    const c0 = z0 + K.edge;
    const c1 = z1 - K.edge;
    /** Finds a place for a footprint `pw` by `pd` by up to `tries` rolls, takes it, and returns its middle, or null. */
    const place = (pw: number, pd: number): [number, number] | null => {
      if (a1 - a0 < pw || c1 - c0 < pd) return null;
      for (let t = 0; t < K.tries; t++) {
        const cx = a0 + pw / 2 + roll() * (a1 - a0 - pw);
        const cz = c0 + pd / 2 + roll() * (c1 - c0 - pd);
        const rect: Rect = [cx - pw / 2, cx + pw / 2, cz - pd / 2, cz + pd / 2];
        if (taken.some((o) => overlaps(o, rect))) continue;
        taken.push([rect[0] - K.gap, rect[1] + K.gap, rect[2] - K.gap, rect[3] + K.gap]);
        return [cx, cz];
      }
      return null;
    };
    const area = w * d;
    const P = K.parapet;
    if (w >= P.least && d >= P.least && roll() < P.share) {
      const h = between(P.height, roll());
      const t = P.thick;
      push(out, PART.trim, (x0 + x1) / 2, y, z1 - t / 2, w, h, t, colours.trim);
      push(out, PART.trim, (x0 + x1) / 2, y, z0 + t / 2, w, h, t, colours.trim);
      push(out, PART.trim, x0 + t / 2, y, (z0 + z1) / 2, t, h, d - 2 * t, colours.trim);
      push(out, PART.trim, x1 - t / 2, y, (z0 + z1) / 2, t, h, d - 2 * t, colours.trim);
    }
    const S = K.skylights;
    if (Math.min(w, d) >= S.least && roll() < S.share) {
      const n = 1 + Math.floor(roll() * S.most);
      for (let k = 0; k < n; k++) {
        const sw = between(S.w, roll());
        const sd = between(S.d, roll());
        const at = place(sw, sd);
        if (at) push(out, PART.glass, at[0], y, at[1], sw, S.h, sd, colours.glass);
      }
    }
    const U = K.units;
    const units = Math.min(U.most, Math.floor(area / U.perArea));
    for (let k = 0; k < units; k++) {
      let uw = between(U.w, roll());
      let ud = between(U.d, roll());
      if (roll() < 0.5) [uw, ud] = [ud, uw];
      const uh = between(U.h, roll());
      const colour = metal(roll);
      const fan = roll() < U.fan.share;
      const radius = Math.min(between(U.fan.radius, roll()), Math.min(uw, ud) / 2 - 0.1);
      const at = place(uw, ud);
      if (!at) continue;
      push(out, PART.metal, at[0], y, at[1], uw, uh, ud, colour);
      if (fan && radius > 0.1) push(out, PART.round, at[0], y + uh, at[1], radius * 2, U.fan.h, radius * 2, colour);
    }
    const V = K.vents;
    const vents = Math.min(V.most, Math.floor(area / V.perArea));
    for (let k = 0; k < vents; k++) {
      const radius = between(V.radius, roll());
      const h = between(V.h, roll());
      const colour = metal(roll);
      const at = place(radius * 2, radius * 2);
      if (at) push(out, PART.round, at[0], y, at[1], radius * 2, h, radius * 2, colour);
    }
  }
  return out;
}

/**
 * How far over a whole number of window bays a balcony's `span` may come and still take that many: the parts near
 * the camera and the balconies the facade shader paints far from it (facades.ts, #764) count a balcony's bays alike.
 */
export const BALCONY_TOLERANCE = 0.02;

/** How many window bays `bay` metres wide one balcony spans: as few as make it `BUILDING_PARTS.balconies.span` wide. */
export function balconyGroup(bay: number): number {
  return Math.max(1, Math.floor(BUILDING_PARTS.balconies.span / bay - BALCONY_TOLERANCE) + 1);
}

/** Which columns of balconies a building takes, by `BUILDING_PARTS.balconies.patterns`. */
type Pattern = keyof typeof BUILDING_PARTS.balconies.patterns;

function pickPattern(roll: number): Pattern {
  const patterns = BUILDING_PARTS.balconies.patterns;
  const names = Object.keys(patterns) as Pattern[];
  let left = roll * names.reduce((sum, n) => sum + patterns[n], 0);
  for (const n of names) {
    left -= patterns[n];
    if (left < 0) return n;
  }
  return names[names.length - 1] ?? "every";
}

/** Whether column `j` of `bays` takes a balcony under `pattern`. Alternate columns keep the middle one, so a facade stays even. */
function hasBalcony(pattern: Pattern, j: number, bays: number): boolean {
  if (pattern === "every") return true;
  if (pattern === "alternate") return (j + (bays % 2 === 1 ? 0 : 1)) % 2 === 0;
  return j % 3 !== 2;
}

/**
 * The cornices, balconies and entrances on a model's walls `walls` (`WALL_STRIDE` floats each), on a lot stretched by
 * `sx` and `sz`, for building `id`, each where its wall's `WALL_PARTS` ask. Balconies stand in the wall's window bays,
 * one or a few bays to a balcony, as the shader lays them out on the stretched lot (theme/model.ts, `baysOn`), at each
 * whole floor above the ground, and the entrance in the middle bay of its front. Parts are added to `out`, `PART_STRIDE` floats each, which is
 * returned.
 */
export function facadeParts(id: number, walls: Float32Array | undefined, sx: number, sz: number, colours: PartColours, out: number[] = []): number[] {
  if (!walls) return out;
  const roll = dice(cellHash(0, id, 0, SALT_FACADE));
  const B = BUILDING_PARTS.balconies;
  const pattern = pickPattern(roll());
  const glassRails = roll() < B.glass;
  const rail = colours.metals[Math.floor(roll() * colours.metals.length)] ?? colours.trim;
  for (let o = 0; o + WALL_STRIDE <= walls.length; o += WALL_STRIDE) {
    const mx0 = walls[o] ?? 0;
    const mx1 = walls[o + 1] ?? 0;
    const y0 = walls[o + 2] ?? 0;
    const y1 = walls[o + 3] ?? 0;
    const x0 = mx0 * sx;
    const x1 = mx1 * sx;
    const z0 = (walls[o + 4] ?? 0) * sz;
    const z1 = (walls[o + 5] ?? 0) * sz;
    const storey = walls[o + 6] ?? 3;
    const spacing = walls[o + 7] ?? 3;
    const flags = walls[o + 9] ?? 0;
    const w = x1 - x0;
    const d = z1 - z0;
    const xm = (x0 + x1) / 2;
    const zm = (z0 + z1) / 2;
    // Window bays along the front and back, as the shader counts them (theme/model.ts, `baysOn`).
    const bays = Math.floor(((mx1 - mx0) / spacing) * sx + 0.5);
    const bay = bays > 0 ? w / bays : w;
    if (flags & WALL_PARTS.cornice) {
      const C = BUILDING_PARTS.cornice;
      const top = y1 - C.under;
      for (const [h, out_, foot] of [
        [C.fascia.height, C.fascia.out, top - C.corona.height - C.fascia.height],
        [C.corona.height, C.corona.out, top - C.corona.height],
      ] as const) {
        push(out, PART.trim, xm, foot, z1 + out_ / 2, w + 2 * out_, h, out_, colours.trim);
        push(out, PART.trim, xm, foot, z0 - out_ / 2, w + 2 * out_, h, out_, colours.trim);
        push(out, PART.trim, x0 - out_ / 2, foot, zm, out_, h, d, colours.trim);
        push(out, PART.trim, x1 + out_ / 2, foot, zm, out_, h, d, colours.trim);
      }
    }
    // A balcony spans as many window bays as it takes to be `span` wide, so narrow glass and banded bays still take
    // balconies one flat wide; its columns run from the face's start, as the facade shader paints them far away.
    const group = bays > 0 ? balconyGroup(bay) : 1;
    const columns = Math.floor(bays / group);
    const column = bay * group;
    const offset = x0;
    if (flags & WALL_PARTS.balconies && columns > 0 && column >= B.least / B.width) {
      const bw = Math.min(B.most, column * B.width);
      // Glass walls take glass railings; others take metal or glass by the building's roll.
      const glassy = glassRails || (walls[o + 8] ?? 0) === FACADE.curtain;
      const floors = Math.floor((y1 - y0) / storey + 0.01);
      // A box standing on the ground has its ground floor at the street, which takes none.
      const first = y0 < BALCONY_GROUND ? 1 : 0;
      const t = B.rail.thick;
      for (const side of [1, -1] as const) {
        const face = side > 0 ? z1 : z0;
        for (let k = first; k < floors; k++) {
          const at = y0 + k * storey;
          // Room for the railing under the wall's top.
          if (at + B.rail.height > y1 - 0.3) break;
          for (let j = 0; j < columns; j++) {
            if (!hasBalcony(pattern, j, columns)) continue;
            const cx = offset + (j + 0.5) * column;
            push(out, PART.trim, cx, at - B.slab, face + (side * B.depth) / 2, bw, B.slab, B.depth, colours.trim);
            const railKind = glassy ? PART.glass : PART.metal;
            const railColour = glassy ? colours.glass : rail;
            push(out, railKind, cx, at, face + side * (B.depth - t / 2), bw, B.rail.height, t, railColour);
            push(out, railKind, cx - bw / 2 + t / 2, at, face + (side * B.depth) / 2, t, B.rail.height, B.depth - t, railColour);
            push(out, railKind, cx + bw / 2 - t / 2, at, face + (side * B.depth) / 2, t, B.rail.height, B.depth - t, railColour);
          }
        }
      }
    }
    if (flags & WALL_PARTS.entrance && w >= BUILDING_PARTS.entrance.width) {
      const E = BUILDING_PARTS.entrance;
      // The middle bay of the front, or the middle of the front where its bays are narrower than a door.
      const cx = bays > 0 && bay >= E.opening ? x0 + (Math.floor(bays / 2) + 0.5) * bay : xm;
      const top = y0 + Math.min(storey * E.canopy.at, E.canopy.most);
      const half = E.opening / 2;
      push(out, PART.trim, cx, top, z1 + E.canopy.depth / 2, E.width, E.canopy.thick, E.canopy.depth, colours.trim);
      push(out, PART.trim, cx - half - E.jamb.width / 2, y0, z1 + E.jamb.depth / 2, E.jamb.width, top - y0, E.jamb.depth, colours.trim);
      push(out, PART.trim, cx + half + E.jamb.width / 2, y0, z1 + E.jamb.depth / 2, E.jamb.width, top - y0, E.jamb.depth, colours.trim);
      push(out, PART.glass, cx, y0, z1 + E.door / 2, E.opening, top - y0 - 0.1, E.door, colours.glass);
      // The step stands down into the ground, so on a slope it never floats.
      push(out, PART.trim, cx, y0 - 1, z1 + E.step.depth / 2, E.opening + 0.6, 1 + E.step.height, E.step.depth, colours.trim);
    }
  }
  return out;
}
