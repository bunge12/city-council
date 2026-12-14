// Flat roofs and the parts near the camera (M5.5-13, #666): every roof kit
// part stays on its roof, clear of its edges and of what stands on it; the
// cornices, balconies and entrances follow their walls' floors and window
// bays; and the same building gets the same roof and the same parts every
// time they are placed.

import { describe, expect, it } from "vitest";
import { BUILDING_TYPES } from "@city-council/sim";
import { BUILDING_PARTS, VISUAL_FEATURES, featureOn } from "../src/render/config";
import { PART, PART_STRIDE, facadeParts, roofKits, type PartColours } from "../src/render/building-parts";
import { roofCode } from "../src/render/roofs";
import { BALCONY_REACH, FACADE, ROOF_STRIDE, SOLID_STRIDE, WALL_PARTS, WALL_STRIDE, type ModelArrays } from "../src/theme/model";
import { NORTH_AMERICAN as theme } from "../src/theme/north-american";

const COLOURS: PartColours = { metals: theme.kits.colours, trim: 0xeeeeee, glass: theme.fixed.glass };

/** Every model of every building type, at the narrowest and widest lots it comes on. */
function* everyModel(): Generator<{ label: string; typeId: string; m: ModelArrays }> {
  for (const t of BUILDING_TYPES) {
    for (const w of new Set([t.width[0], t.width[1]])) {
      for (let k = 0; k < theme.modelCount(t.id); k++) yield { label: `${t.id} model ${k} at ${w} cells`, typeId: t.id, m: theme.model(t.id, k, w, theme.modelDepth(t.id)) };
    }
  }
}

/** The parts in `list`, one object each. */
function parts(list: number[]) {
  const out: { kind: number; x: number; y: number; z: number; w: number; h: number; d: number; colour: number }[] = [];
  for (let o = 0; o + PART_STRIDE <= list.length; o += PART_STRIDE) {
    const [kind, x, y, z, w, h, d, colour] = list.slice(o, o + PART_STRIDE) as [number, number, number, number, number, number, number, number];
    out.push({ kind, x, y, z, w, h, d, colour });
  }
  return out;
}

/** Stretches the lots take, along the road and back from it (render/building-meshes.ts, `placeInfo`). */
const STRETCHES: readonly (readonly [number, number])[] = [
  [1, 1],
  [0.9, 1.25],
  [1.1, 0.8],
];

describe("the flat roofs and the parts near the camera (M5.5-13)", () => {
  it("are in VISUAL_FEATURES: the roofs, the roof kits and the facade parts at Balanced (#760)", () => {
    expect(VISUAL_FEATURES.flatRoofs).toBe("balanced");
    expect(VISUAL_FEATURES.roofKits).toBe("balanced");
    expect(VISUAL_FEATURES.facadeParts).toBe("balanced");
    for (const backend of ["webgl2", "webgpu"] as const) {
      expect(featureOn("roofKits", "low", backend)).toBe(false);
      expect(featureOn("facadeParts", "low", backend)).toBe(false);
      expect(featureOn("facadeParts", "balanced", backend)).toBe(true);
      expect(featureOn("facadeParts", "high", backend)).toBe(true);
    }
  });

  it("place parts further out than they draw, by at least the camera's move between redraws", () => {
    for (const set of ["kits", "facade"] as const) {
      const r = BUILDING_PARTS[set];
      expect(r.buildWithin).toBeGreaterThanOrEqual(r.drawWithin + BUILDING_PARTS.redrawEvery);
      expect(r.fade).toBeLessThan(r.drawWithin);
    }
  });

  it("give every flat roof a kit on most office and apartment roofs, and keep each part on its roof, clear of its edges and of what stands on it", () => {
    const { edge } = BUILDING_PARTS.kit;
    let kitted = 0;
    for (const { label, m } of everyModel()) {
      const roofs = m.roofs;
      if (!roofs) continue;
      for (const [sx, sz] of STRETCHES) {
        for (let r = 0; r + ROOF_STRIDE <= roofs.length; r += ROOF_STRIDE) {
          const [x0, x1, z0, z1, y] = Array.from(roofs.subarray(r, r + ROOF_STRIDE)) as [number, number, number, number, number];
          const [a0, a1, c0, c1] = [x0 * sx, x1 * sx, z0 * sz, z1 * sz];
          const placed = parts(roofKits(7 + r, roofs.subarray(r, r + ROOF_STRIDE), m.solids, sx, sz, COLOURS));
          if (placed.length > 0) kitted++;
          for (const p of placed) {
            const where = `${label}, roof ${r / ROOF_STRIDE}, stretched ${sx} by ${sz}`;
            // On the roof.
            expect(p.y, where).toBeGreaterThanOrEqual(y - 1e-4);
            expect(p.x - p.w / 2, where).toBeGreaterThanOrEqual(a0 - 1e-4);
            expect(p.x + p.w / 2, where).toBeLessThanOrEqual(a1 + 1e-4);
            expect(p.z - p.d / 2, where).toBeGreaterThanOrEqual(c0 - 1e-4);
            expect(p.z + p.d / 2, where).toBeLessThanOrEqual(c1 + 1e-4);
            // The parapet stands on the edge; nothing else comes within `edge` of it.
            const parapet = p.kind === PART.trim;
            if (!parapet) {
              expect(p.x - p.w / 2, where).toBeGreaterThanOrEqual(a0 + edge - 1e-4);
              expect(p.x + p.w / 2, where).toBeLessThanOrEqual(a1 - edge + 1e-4);
              expect(p.z - p.d / 2, where).toBeGreaterThanOrEqual(c0 + edge - 1e-4);
              expect(p.z + p.d / 2, where).toBeLessThanOrEqual(c1 - edge + 1e-4);
            }
            // Out of every solid it would meet.
            const solids = m.solids ?? new Float32Array(0);
            for (let s = 0; !parapet && s + SOLID_STRIDE <= solids.length; s += SOLID_STRIDE) {
              const [sx0, sx1, sy0, sy1, sz0, sz1] = Array.from(solids.subarray(s, s + SOLID_STRIDE)) as [number, number, number, number, number, number];
              const meets = p.y < sy1 - 0.01 && p.y + p.h > sy0 + 0.01 && p.x - p.w / 2 < sx1 * sx && p.x + p.w / 2 > sx0 * sx && p.z - p.d / 2 < sz1 * sz && p.z + p.d / 2 > sz0 * sz;
              expect(meets, `${where}: a part in solid ${s / SOLID_STRIDE}`).toBe(false);
            }
          }
        }
      }
    }
    expect(kitted).toBeGreaterThan(100);
  });

  it("keep roof kits from under balconies: a box with balconies stands as far out as they reach", () => {
    expect(BUILDING_PARTS.balconies.depth).toBeLessThanOrEqual(BALCONY_REACH);
  });

  it("give a tower's podium a kit that keeps clear of the tower", () => {
    const m = theme.model("podium-tower", 0, 4, theme.modelDepth("podium-tower"));
    const roofs = m.roofs ?? new Float32Array(0);
    const podium = Array.from({ length: roofs.length / ROOF_STRIDE }, (_, k) => k).find((k) => (roofs[k * ROOF_STRIDE + 4] ?? 0) < 20);
    expect(podium).toBeDefined();
    const one = roofs.subarray((podium ?? 0) * ROOF_STRIDE, ((podium ?? 0) + 1) * ROOF_STRIDE);
    // The tower is the tallest solid.
    const solids = m.solids ?? new Float32Array(0);
    let tower = 0;
    for (let s = 0; s + SOLID_STRIDE <= solids.length; s += SOLID_STRIDE) if ((solids[s + 3] ?? 0) > (solids[tower + 3] ?? 0)) tower = s;
    const [tx0, tx1, , , tz0, tz1] = Array.from(solids.subarray(tower, tower + SOLID_STRIDE)) as number[];
    let any = 0;
    for (let id = 0; id < 40; id++) {
      for (const p of parts(roofKits(id, one, solids, 1, 1, COLOURS))) {
        if (p.kind === PART.trim) continue;
        any++;
        const inside = p.x + p.w / 2 > (tx0 ?? 0) && p.x - p.w / 2 < (tx1 ?? 0) && p.z + p.d / 2 > (tz0 ?? 0) && p.z - p.d / 2 < (tz1 ?? 0);
        expect(inside).toBe(false);
      }
    }
    expect(any).toBeGreaterThan(0);
  });

  it("give the same building the same kit and the same facade parts twice, and other buildings others", () => {
    const m = theme.model("apartments", 0, 3, theme.modelDepth("apartments"));
    expect(m.roofs).toBeDefined();
    expect(m.walls).toBeDefined();
    const kit = (id: number) => roofKits(id, m.roofs, m.solids, 1, 1.1, COLOURS);
    const facade = (id: number) => facadeParts(id, m.walls, 1, 1.1, COLOURS);
    expect(kit(42)).toEqual(kit(42));
    expect(facade(42)).toEqual(facade(42));
    const kits = new Set(Array.from({ length: 20 }, (_, id) => JSON.stringify(kit(id))));
    const facades = new Set(Array.from({ length: 20 }, (_, id) => JSON.stringify(facade(id))));
    expect(kits.size).toBeGreaterThan(10);
    expect(facades.size).toBeGreaterThan(1);
  });

  it("stand balconies in the walls' window bays, at whole floors above the ground, out from the wall", () => {
    const B = BUILDING_PARTS.balconies;
    let seen = 0;
    for (const { label, m } of everyModel()) {
      const walls = m.walls;
      if (!walls) continue;
      for (const [sx, sz] of STRETCHES) {
        for (let o = 0; o + WALL_STRIDE <= walls.length; o += WALL_STRIDE) {
          const [x0, x1, y0, y1, z0, z1, storey, spacing, , flags] = Array.from(walls.subarray(o, o + WALL_STRIDE)) as number[];
          if (!((flags ?? 0) & WALL_PARTS.balconies)) continue;
          const bays = Math.floor((((x1 ?? 0) - (x0 ?? 0)) / (spacing ?? 1)) * sx + 0.5);
          const bay = (((x1 ?? 0) - (x0 ?? 0)) * sx) / bays;
          // A balcony spans whole bays, at least `span` wide, its columns centred on the front.
          const group = Math.max(1, Math.ceil(B.span / bay - 1e-6));
          const columns = Math.floor(bays / group);
          const offset = (x0 ?? 0) * sx + ((bays - columns * group) * bay) / 2;
          const one = walls.slice(o, o + WALL_STRIDE);
          one[9] = WALL_PARTS.balconies;
          for (const p of parts(facadeParts(3, one, sx, sz, COLOURS))) {
            // Each slab: its top on a floor, in the middle of a bay, and out from the front or the back.
            if (p.kind !== PART.trim) continue;
            seen++;
            const top = p.y + p.h;
            const floor = (top - (y0 ?? 0)) / (storey ?? 1);
            expect(Math.abs(floor - Math.round(floor)), label).toBeLessThan(1e-3);
            expect(top, label).toBeGreaterThan((y0 ?? 0) + ((y0 ?? 0) < 1.5 ? (storey ?? 0) - 1e-3 : -1e-3));
            expect(top + B.rail.height, label).toBeLessThanOrEqual((y1 ?? 0) - 0.3 + 1e-3);
            const column = (p.x - offset) / (bay * group) - 0.5;
            expect(Math.abs(column - Math.round(column)), label).toBeLessThan(1e-3);
            expect(p.w, label).toBeLessThanOrEqual(bay * group);
            expect(p.w, label).toBeGreaterThanOrEqual(Math.min(B.most, B.span * B.width) - 1e-3);
            const front = Math.abs(p.z - p.d / 2 - (z1 ?? 0) * sz) < 1e-3;
            const back = Math.abs(p.z + p.d / 2 - (z0 ?? 0) * sz) < 1e-3;
            expect(front || back, label).toBe(true);
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(100);
  });

  it("give apartments and flats balconies, masonry under a flat roof a cornice, and an office lobby an entrance", () => {
    const flagsOf = (typeId: string) => {
      let all = 0;
      for (let k = 0; k < theme.modelCount(typeId); k++) {
        const w = theme.model(typeId, k, 3, theme.modelDepth(typeId)).walls ?? new Float32Array(0);
        for (let o = 0; o + WALL_STRIDE <= w.length; o += WALL_STRIDE) all |= w[o + 9] ?? 0;
      }
      return all;
    };
    expect(flagsOf("apartments") & WALL_PARTS.balconies).toBeTruthy();
    expect(flagsOf("apartments") & WALL_PARTS.cornice).toBeTruthy();
    expect(flagsOf("mid-rise-office") & WALL_PARTS.entrance).toBeTruthy();
    expect(flagsOf("mid-rise-office") & WALL_PARTS.balconies).toBeFalsy();
    // Houses take none: their porches and stoops are their own.
    expect(flagsOf("single-family-home")).toBe(0);
    expect(theme.model("single-family-home", 0, 2, theme.modelDepth("single-family-home")).roofs).toBeUndefined();
  });

  it("give every apartment block and residential tower balconies, glass walls glass railings (#760)", () => {
    const balconiesOnly = (walls: Float32Array) => {
      const w = walls.slice();
      for (let o = 0; o + WALL_STRIDE <= w.length; o += WALL_STRIDE) w[o + 9] = (w[o + 9] ?? 0) & WALL_PARTS.balconies;
      return w;
    };
    let glassWalls = 0;
    for (const typeId of ["apartments", "low-tower", "high-tower"]) {
      for (let k = 0; k < theme.modelCount(typeId); k++) {
        const walls = theme.model(typeId, k, 3, theme.modelDepth(typeId)).walls ?? new Float32Array(0);
        for (const id of [1, 2, 3]) expect(parts(facadeParts(id, balconiesOnly(walls), 1, 1, COLOURS)).length, `${typeId} ${k}`).toBeGreaterThan(0);
        for (let o = 0; o + WALL_STRIDE <= walls.length; o += WALL_STRIDE) {
          if (walls[o + 8] !== FACADE.curtain || !((walls[o + 9] ?? 0) & WALL_PARTS.balconies)) continue;
          glassWalls++;
          const one = walls.slice(o, o + WALL_STRIDE);
          one[9] = WALL_PARTS.balconies;
          for (const id of [1, 2, 3]) {
            const rails = parts(facadeParts(id, one, 1, 1, COLOURS)).filter((p) => p.kind !== PART.trim);
            expect(rails.length).toBeGreaterThan(0);
            expect(rails.every((p) => p.kind === PART.glass)).toBe(true);
          }
        }
      }
    }
    expect(glassWalls).toBeGreaterThan(0);
  });

  it("put an entrance in the middle of the front at the ground, its door between its jambs", () => {
    const m = theme.model("mid-rise-office", 1, 3, theme.modelDepth("mid-rise-office"));
    const walls = m.walls ?? new Float32Array(0);
    const o = Array.from({ length: walls.length / WALL_STRIDE }, (_, k) => k * WALL_STRIDE).find((k) => ((walls[k + 9] ?? 0) & WALL_PARTS.entrance) !== 0) ?? -1;
    expect(o).toBeGreaterThanOrEqual(0);
    const one = walls.slice(o, o + WALL_STRIDE);
    one[9] = WALL_PARTS.entrance;
    const placed = parts(facadeParts(1, one, 1, 1, COLOURS));
    const door = placed.find((p) => p.kind === PART.glass);
    expect(door).toBeDefined();
    const [x0, x1, y0, , , z1] = Array.from(one) as number[];
    expect(door?.y).toBeCloseTo(y0 ?? 0, 5);
    expect(Math.abs((door?.x ?? 0) - ((x0 ?? 0) + (x1 ?? 0)) / 2)).toBeLessThan(((x1 ?? 0) - (x0 ?? 0)) / 2);
    expect((door?.z ?? 0) - (door?.d ?? 0) / 2).toBeCloseTo(z1 ?? 0, 5);
    const jambs = placed.filter((p) => p.kind === PART.trim && p.y === y0);
    expect(jambs.length).toBe(2);
  });

  it("give each building its roof by a hash of its id and its family's weights, and houses none", () => {
    expect(roofCode(theme, "single-family-home", 5)).toBe(0);
    const finishes = theme.roofs.finishes;
    const kinds = new Set<string>();
    for (let id = 0; id < 400; id++) {
      const code = roofCode(theme, "office-slab", id);
      expect(code).toBe(roofCode(theme, "office-slab", id));
      expect(code).toBeGreaterThanOrEqual(1);
      expect(code).toBeLessThanOrEqual(finishes.length);
      kinds.add(finishes[code - 1]?.kind ?? "");
    }
    expect([...kinds].sort()).toEqual(["gravel", "membrane", "tar"]);
    // Every type with flat roofs that take kits takes a finish too.
    for (const t of BUILDING_TYPES) {
      if (t.id === "single-family-home" || t.id === "plex" || t.id === "converted-house-office") continue;
      expect(theme.roofs.weights(t.id), t.id).not.toBeNull();
    }
  });
});
