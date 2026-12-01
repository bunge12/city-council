// Levels of detail for buildings (issue M2-13): which form a chunk takes,
// the fade between forms, and the merged geometry. building-lod.ts.

import { describe, expect, it } from "vitest";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "@city-council/sim";
import { Matrix4, Quaternion, Vector3 } from "three";
import { FLAT_GROUPS_PER_SIDE, FLAT_SLOTS, KINDS, chunkDistance, draws, fadeOf, flatGroupOf, flatSlotOf, flatSlots, formFor, isNear, mergeBoxes, mergeFlats, mergeModels, modelExtent, setMergedUse, splitFacadeUse, stepFade, useOf, vertexStarts, ABANDONED, IN_USE, VACANT, type ChunkFade, type MergedItem } from "../src/render/building-lod";
import { LOOKS } from "../src/render/building-tint";
import { FACADE, ModelBuilder, SURFACE, baysOn, simplify } from "../src/theme/model";
import { NORTH_AMERICAN } from "../src/theme/north-american";
import { tower } from "../src/theme/north-american/generators";
import { BUILDINGS } from "../src/render/config";

describe("a chunk's form", () => {
  it("is full only near the camera in the street band, simple within the simple form's reach and boxes beyond", () => {
    expect(formFor("street", true, true)).toBe("full");
    expect(formFor("street", false, true)).toBe("simple");
    expect(formFor("street", false, false)).toBe("box");
    expect(formFor("district", true, true)).toBe("simple");
    expect(formFor("district", false, false)).toBe("box");
    expect(formFor("city", true, true)).toBe("flat");
  });

  it("counts nearness from the nearest point of the chunk, and keeps a near chunk near a little further", () => {
    const c = 3 * CHUNKS_PER_SIDE + 2;
    const x0 = 2 * CHUNK_SIZE;
    const z0 = 3 * CHUNK_SIZE;
    expect(chunkDistance(c, x0 + 10, z0 + 10)).toBe(0);
    expect(chunkDistance(c, x0 - 300, z0 + 10)).toBe(300);
    expect(chunkDistance(c, x0 - 300, z0 - 400)).toBe(500);
    expect(isNear(c, x0 - 650, z0, false, 600, 150)).toBe(false);
    expect(isNear(c, x0 - 650, z0, true, 600, 150)).toBe(true);
    expect(isNear(c, x0 - 800, z0, true, 600, 150)).toBe(false);
  });
});

describe("groups of flat blocks (issue #133)", () => {
  it("puts every chunk in one group and one slot of it, no two chunks in the same slot of a group", () => {
    const seen = new Set<string>();
    for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
      const g = flatGroupOf(c);
      const slot = flatSlotOf(c);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(g).toBeLessThan(FLAT_GROUPS_PER_SIDE * FLAT_GROUPS_PER_SIDE);
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(slot).toBeLessThan(FLAT_SLOTS);
      const key = `${g}/${slot}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    // Neighbours within a group, and the group's corner chunks.
    const at = (i: number, j: number) => j * CHUNKS_PER_SIDE + i;
    const n = BUILDINGS.flatGroup;
    expect(flatGroupOf(at(0, 0))).toBe(flatGroupOf(at(n - 1, n - 1)));
    expect(flatGroupOf(at(n, 0))).toBe(1);
    expect(flatGroupOf(at(0, n))).toBe(FLAT_GROUPS_PER_SIDE);
    expect([flatSlotOf(at(0, 0)), flatSlotOf(at(1, 0)), flatSlotOf(at(0, 1)), flatSlotOf(at(n, n))]).toEqual([0, 1, n, 0]);
  });

  it("gives each block's four vertices its chunk's slot, in the order the blocks were merged", () => {
    expect(Array.from(flatSlots([{ slot: 3, count: 1 }, { slot: 0, count: 0 }, { slot: 7, count: 2 }]))).toEqual([3, 3, 3, 3, 7, 7, 7, 7, 7, 7, 7, 7]);
  });
});

describe("the fade between forms", () => {
  const all = () => true;

  it("shows a chunk's first form at once, with no fade", () => {
    const f: ChunkFade = { shown: null, next: null, t: 0 };
    stepFade(f, "simple", all, 0.01, 0.35);
    expect(f).toEqual({ shown: "simple", next: null, t: 0 });
  });

  it("waits for the new form to be built, then fades it in and lets the old one go", () => {
    const f: ChunkFade = { shown: "simple", next: null, t: 0 };
    expect(stepFade(f, "full", () => false, 0.1, 0.4).released).toBeNull();
    expect(f.next).toBeNull();
    stepFade(f, "full", all, 0.1, 0.4);
    expect(f).toEqual({ shown: "simple", next: "full", t: 0.25 });
    // The two share the screen: the new one the pixels under its fade, the old one the rest.
    expect(fadeOf(f, "full")).toBe(0.25);
    expect(fadeOf(f, "simple")).toBe(2.25);
    expect(fadeOf(f, "flat")).toBe(0);
    expect(draws(f, "simple") && draws(f, "full")).toBe(true);
    stepFade(f, "full", all, 0.2, 0.4);
    expect(stepFade(f, "full", all, 0.2, 0.4).released).toBe("simple");
    expect(f).toEqual({ shown: "full", next: null, t: 0 });
    expect(fadeOf(f, "full")).toBe(1);
  });

  it("runs back the way it came when the chunk wants its old form again", () => {
    const f: ChunkFade = { shown: "simple", next: "full", t: 0.5 };
    expect(stepFade(f, "simple", all, 0.1, 0.4).released).toBeNull();
    expect(f.t).toBeCloseTo(0.25);
    expect(stepFade(f, "simple", all, 0.2, 0.4).released).toBe("full");
    expect(f).toEqual({ shown: "simple", next: null, t: 0 });
  });
});

describe("simplified models", () => {
  it("drop the small parts and the paving, and keep the building's own shape", () => {
    // A tower on a podium with a plant room and a mast: two masses, not one box round both.
    const full = tower({ w: 40, d: 40 }, { podium: 3, shops: true, floors: 26, share: 0.6, curtain: true, spacing: 3, storey: 3.2, crown: "mast" });
    const simple = simplify(full, BUILDINGS.simplify);
    expect(simple.surfaces.length).toBeGreaterThan(0);
    // The mast stays, thin as it is: it is the skyline. The tower is as tall as it was.
    const top = (m: typeof full) => Math.max(...m.positions.filter((_, k) => k % 3 === 1));
    expect(top(simple)).toBe(top(full));
    // The tower is narrower than the podium: the simplified model is two masses, not one box round both.
    const widthAt = (m: typeof full, y: number) => {
      let w = 0;
      for (let v = 0; v < m.surfaces.length; v++) if ((m.positions[v * 3 + 1] ?? 0) >= y) w = Math.max(w, Math.abs(m.positions[v * 3] ?? 0));
      return w * 2;
    };
    expect(widthAt(simple, 50)).toBeLessThan(widthAt(simple, 1) * 0.7);
    expect([...simple.surfaces]).not.toContain(SURFACE.paving);
    // Its triangles use only its own vertices.
    for (const i of simple.indices) expect(i).toBeLessThan(simple.surfaces.length);
  });

  it("drop a porch's posts and floor but keep the house and its roof", () => {
    const full = NORTH_AMERICAN.model("single-family-home", 0, 2, NORTH_AMERICAN.modelDepth("single-family-home"));
    const simple = simplify(full, BUILDINGS.simplify);
    expect(simple.surfaces.length).toBeLessThan(full.surfaces.length);
    expect([...simple.surfaces]).toContain(SURFACE.roof);
    expect([...simple.surfaces]).toContain(SURFACE.wall);
  });

  it("leave a model with no parts as it is", () => {
    const b = new ModelBuilder();
    b.box(-0.1, 0.1, 0, 2, -0.1, 0.1, SURFACE.trim, SURFACE.trim);
    const built = b.build();
    const m = { positions: built.positions, normals: built.normals, surfaces: built.surfaces, facades: built.facades, indices: built.indices };
    expect(simplify(m, BUILDINGS.simplify)).toBe(m);
  });

  it("keep something of every model of every type, with walls and a roof", () => {
    const theme = NORTH_AMERICAN;
    for (const id of ["single-family-home", "high-tower", "shop-top-row", "tank-farm", "large-factory", "tall-podium-tower"]) {
      for (let model = 0; model < theme.modelCount(id); model++) {
        const s = simplify(theme.model(id, model, 4, theme.modelDepth(id)), BUILDINGS.simplify);
        expect(s.indices.length, `${id} ${model}`).toBeGreaterThan(0);
        expect([...s.surfaces], `${id} ${model}`).toContain(SURFACE.roof);
      }
    }
  });
});

describe("merged geometry", () => {
  const extent = { minX: -4, maxX: 4, minY: -1, maxY: 9, minZ: -6, maxZ: 6 };
  const b = new ModelBuilder();
  b.box(-4, 4, 0, 9, -6, 6, SURFACE.wall, SURFACE.roof, { kind: FACADE.windows, spacing: 2, floor: 3 });
  b.box(-4.2, 4.2, -1, 0.3, -6.2, 6.2, SURFACE.trim, null);
  const model = b.build();
  const fixed = { glass: 0x0a0b0c, paving: 0x999999, leaves: 0x336633, bark: 0x553311 };
  const item = (angle: number): MergedItem => ({ model, extent, x: 100, y: 20, z: 200, angle, sx: 1.5, sz: 0.8, wall: 0x112233, roof: 0x445566, trim: 0xaabbcc, flat: 0x778899 });

  it("takes a model's box without its paving", () => {
    const positions = Float32Array.of(-1, 0, -1, 1, 5, 1, -10, 0, -10, 10, 0, 10);
    const surfaces = Float32Array.of(0, 1, 4, 4);
    expect(modelExtent(positions, surfaces, [4])).toEqual({ minX: -1, maxX: 1, minY: 0, maxY: 5, minZ: -1, maxZ: 1 });
    expect(modelExtent(positions, Float32Array.of(4, 4, 4, 4), [4]).maxX).toBe(10);
    // A yard tree's leaves and bark stay out of the box too (issue #503).
    expect(modelExtent(positions, Float32Array.of(0, 1, 5, 6), [4, 5, 6]).maxX).toBe(1);
  });

  for (const angle of [0, 0.7, Math.PI / 2, 2.5]) {
    it(`sets a model down where its full model's instance stands, facing out, at angle ${angle}`, () => {
      const a = mergeModels([item(angle), item(angle)], fixed);
      const n = model.surfaces.length;
      expect(a.positions.length).toBe(2 * n * 3);
      expect(a.indices.length).toBe(2 * model.indices.length);
      expect(a.indices).toBeInstanceOf(Uint16Array);
      expect(a.indices[model.indices.length]).toBe((model.indices[0] ?? 0) + n);
      // The same matrix the full form gives the instance (building-meshes.ts, `write`).
      const matrix = new Matrix4().compose(new Vector3(100, 20, 200), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), angle), new Vector3(1.5, 1, 0.8));
      const normalMatrix = new Matrix4().copy(matrix).invert().transpose();
      for (let v = 0; v < n; v++) {
        const p = new Vector3(model.positions[v * 3], model.positions[v * 3 + 1], model.positions[v * 3 + 2]).applyMatrix4(matrix);
        expect(a.positions[v * 3]).toBeCloseTo(p.x, 3);
        expect(a.positions[v * 3 + 1]).toBeCloseTo(p.y, 3);
        expect(a.positions[v * 3 + 2]).toBeCloseTo(p.z, 3);
        const want = new Vector3(model.normals[v * 3], model.normals[v * 3 + 1], model.normals[v * 3 + 2]).transformDirection(normalMatrix);
        const got = new Vector3(a.normals?.[v * 4] ?? 0, a.normals?.[v * 4 + 1] ?? 0, a.normals?.[v * 4 + 2] ?? 0).divideScalar(127);
        expect(got.distanceTo(want)).toBeLessThan(0.02);
        expect(a.normals?.[v * 4 + 3]).toBe(0);
      }
    });
  }

  it("colours each vertex by its surface and carries its window pattern", () => {
    const a = mergeModels([item(0.7)], fixed);
    const colour = (v: number) => [...a.colours.slice(v * 4, v * 4 + 3)];
    for (let v = 0; v < model.surfaces.length; v++) {
      const s = model.surfaces[v];
      expect(colour(v)).toEqual(s === SURFACE.wall ? [0x11, 0x22, 0x33] : s === SURFACE.roof ? [0x44, 0x55, 0x66] : [0xaa, 0xbb, 0xcc]);
      expect(a.colours[v * 4 + 3]).toBe(model.facades[v * 4 + 3]);
      // Window bays from the start of the face, a whole number of them on the stretched lot, as the full models' shader works out.
      const bays = baysOn(model, v, 1.5, 0.8);
      expect(Number.isInteger(bays)).toBe(true);
      expect(a.facades?.[v * 2]).toBeCloseTo((model.facades[v * 4] ?? 0) * bays, 5);
      expect(a.facades?.[v * 2 + 1]).toBeCloseTo(model.facades[v * 4 + 1] ?? 0, 5);
    }
    expect([...a.colours.slice(0, 4)]).toEqual([0x11, 0x22, 0x33, FACADE.windows]);
  });

  it("packs the building's look beside each vertex's facade kind, in one byte (issue #137)", () => {
    const look = LOOKS - 1;
    const a = mergeModels([{ ...item(0.7), look }], fixed);
    for (let v = 0; v < model.surfaces.length; v++) {
      const byte = a.colours[v * 4 + 3] ?? 0;
      expect(byte % KINDS).toBe(model.facades[v * 4 + 3]);
      expect(Math.floor(byte / KINDS)).toBe(look);
    }
    // The largest kind and look still fit.
    expect(Math.max(...Object.values(FACADE)) + KINDS * (LOOKS - 1)).toBeLessThan(256);
    expect(Math.max(...Object.values(FACADE))).toBeLessThan(KINDS);
  });

  for (const angle of [0, 0.7, Math.PI / 2, 2.5]) {
    it(`makes a box of four walls and a roof, facing out, with no facade pattern, at angle ${angle}`, () => {
      const a = mergeBoxes([{ ...item(angle), sz: 1 }]);
      expect(a.positions.length).toBe(5 * 4 * 3);
      expect(a.indices.length).toBe(5 * 6);
      const ys = a.positions.filter((_, k) => k % 3 === 1);
      expect(Math.min(...ys)).toBe(19);
      expect(Math.max(...ys)).toBe(29);
      // Stretched 1.5 times along the road: 12 m by 12 m, so every corner is the same distance from the middle across the ground.
      for (let v = 0; v < a.positions.length / 3; v++) {
        expect(Math.hypot((a.positions[v * 3] ?? 0) - 100, (a.positions[v * 3 + 2] ?? 0) - 200)).toBeCloseTo(Math.hypot(6, 6), 4);
      }
      for (let f = 0; f < 5; f++) {
        const v = f * 4;
        const n = [0, 1, 2].map((k) => (a.normals?.[v * 4 + k] ?? 0) / 127);
        const c = [0, 1, 2].map((k) => [0, 1, 2, 3].reduce((s, i) => s + (a.positions[(v + i) * 3 + k] ?? 0), 0) / 4);
        expect((n[0] ?? 0) * ((c[0] ?? 0) - 100) + (n[1] ?? 0) * ((c[1] ?? 0) - 24) + (n[2] ?? 0) * ((c[2] ?? 0) - 200)).toBeGreaterThan(0);
        // The winding agrees with the normal, so the face is front-facing from outside.
        const p = (i: number, k: number) => a.positions[(v + i) * 3 + k] ?? 0;
        const cx = (p(1, 1) - p(0, 1)) * (p(2, 2) - p(0, 2)) - (p(1, 2) - p(0, 2)) * (p(2, 1) - p(0, 1));
        const cy = (p(1, 2) - p(0, 2)) * (p(2, 0) - p(0, 0)) - (p(1, 0) - p(0, 0)) * (p(2, 2) - p(0, 2));
        const cz = (p(1, 0) - p(0, 0)) * (p(2, 1) - p(0, 1)) - (p(1, 1) - p(0, 1)) * (p(2, 0) - p(0, 0));
        expect(cx * (n[0] ?? 0) + cy * (n[1] ?? 0) + cz * (n[2] ?? 0)).toBeGreaterThan(0);
      }
      // The roof is the last face, in the roof colour; walls take the wall colour. Alpha 0: no facade pattern.
      expect([...a.colours.slice(16 * 4, 16 * 4 + 4)]).toEqual([0x44, 0x55, 0x66, 0]);
      expect([...a.colours.slice(0, 4)]).toEqual([0x11, 0x22, 0x33, 0]);
      expect(a.facades?.length).toBe(5 * 4 * 2);
    });
  }

  it("makes a flat block of the box's footprint, facing up, in its zone's colour", () => {
    const a = mergeFlats([item(0.7), item(2.5)]);
    expect(a.positions.length).toBe(2 * 4 * 3);
    expect(a.normals).toBeNull();
    for (let b = 0; b < 2; b++) {
      const p = (i: number, k: number) => a.positions[(b * 4 + i) * 3 + k] ?? 0;
      expect(p(0, 1)).toBe(20);
      const up = (p(1, 2) - p(0, 2)) * (p(2, 0) - p(0, 0)) - (p(1, 0) - p(0, 0)) * (p(2, 2) - p(0, 2));
      expect(up).toBeGreaterThan(0);
    }
    expect([...a.colours.slice(0, 4)]).toEqual([0x77, 0x88, 0x99, 0]);
    expect(a.radius).toBeGreaterThan(8);
  });

  it("carries each building's use where the shaders read it, and rewrites one building's in place (issue M3-17)", () => {
    const items = [item(0.7), { ...item(0.7), use: ABANDONED }, { ...item(0.7), use: VACANT }];
    const plain = mergeModels([item(0.7)], fixed);
    for (const form of ["simple", "box", "flat"] as const) {
      const a = form === "simple" ? mergeModels(items, fixed) : form === "box" ? mergeBoxes(items) : mergeFlats(items);
      const starts = vertexStarts(items, form);
      expect(starts[3]).toBe(a.colours.length / 4);
      const useAt = (v: number) => (form === "flat" ? (a.colours[v * 4 + 3] ?? -1) : splitFacadeUse(a.facades?.[v * 2 + 1] ?? 0).use);
      const usesOf = (k: number) => new Set(Array.from({ length: (starts[k + 1] ?? 0) - (starts[k] ?? 0) }, (_, v) => useAt((starts[k] ?? 0) + v)));
      expect([0, 1, 2].map(usesOf)).toEqual([new Set([IN_USE]), new Set([ABANDONED]), new Set([VACANT])]);
      // The second building back in use: its vertices alone change, and the range written is theirs.
      const range = setMergedUse(form, a, starts[1] ?? 0, starts[2] ?? 0, IN_USE);
      const per = form === "flat" ? 4 : 2;
      expect(range).toEqual({ from: (starts[1] ?? 0) * per, count: ((starts[2] ?? 0) - (starts[1] ?? 0)) * per });
      expect([0, 1, 2].map(usesOf)).toEqual([new Set([IN_USE]), new Set([IN_USE]), new Set([VACANT])]);
    }
    // The floors come back whole, so the window pattern is where it was.
    const a = mergeModels(items, fixed);
    const n = model.surfaces.length;
    for (let v = 0; v < n; v++) expect(splitFacadeUse(a.facades?.[(n + v) * 2 + 1] ?? 0).up).toBeCloseTo(plain.facades?.[v * 2 + 1] ?? 0, 3);
  });

  it("names a building's use from the mirror's row", () => {
    expect(useOf({ vacant: false, abandoned: false })).toBe(IN_USE);
    expect(useOf({ vacant: true, abandoned: false })).toBe(VACANT);
    expect(useOf({ vacant: false, abandoned: true })).toBe(ABANDONED);
  });
});
