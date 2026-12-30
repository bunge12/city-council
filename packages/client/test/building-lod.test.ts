// Levels of detail for buildings (issue M2-13): which form a chunk takes,
// the fade between forms, and the merged geometry. building-lod.ts.

import { describe, expect, it } from "vitest";
import { BUILDING_TYPES, CHUNKS_PER_SIDE, CHUNK_SIZE, LANDMARKS } from "@city-council/sim";
import { Matrix4, Quaternion, Vector3 } from "three";
import { FLAT_GROUPS_PER_SIDE, FLAT_SLOTS, KINDS, MATERIAL_SLOTS, chunkDistance, farLookOf, materialSlot, roofShare, draws, fadeOf, flatGroupOf, flatSlotOf, flatSlots, formFor, isNear, massesOf, mergeBoxes, mergeFlats, mergeModels, modelExtent, joinFacadeUse, setMergedUse, splitFacadeUse, stepFade, useOf, vertexStarts, ABANDONED, IN_USE, VACANT, type ChunkFade, type Extent, type MergedItem } from "../src/render/building-lod";
import { LOOKS, MATERIAL_PACKS } from "../src/render/building-tint";
import { FACADE, GROUND_SURFACES, MATERIAL_CODES, MATERIAL_SURFACE, ModelBuilder, SURFACE, WALL_PARTS, balconyOf, baseSurface, baysOn, facadeKind, simplify } from "../src/theme/model";
import { NORTH_AMERICAN } from "../src/theme/north-american";
import { landmarkTypeId } from "../src/theme/theme";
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
    // A house's cladding and shingles are a wall and a roof (theme/model.ts, `MATERIAL_BASE`).
    expect([...simple.surfaces].map(baseSurface)).toContain(SURFACE.roof);
    expect([...simple.surfaces].map(baseSurface)).toContain(SURFACE.wall);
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
        expect([...s.surfaces].map(baseSurface), `${id} ${model}`).toContain(SURFACE.roof);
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
  const fixed = { glass: 0x0a0b0c, paving: 0x999999, hedge: 0x336633, lawn: 0x557733, asphalt: 0x555555, concrete: 0xaaaaaa, fence: 0xeeeeee };
  const item = (angle: number): MergedItem => ({ model, extent, x: 100, y: 20, z: 200, angle, sx: 1.5, sz: 0.8, wall: 0x112233, roof: 0x445566, trim: 0xaabbcc, flat: 0x778899 });

  it("takes a model's box without its paving", () => {
    const positions = Float32Array.of(-1, 0, -1, 1, 5, 1, -10, 0, -10, 10, 0, 10);
    const surfaces = Float32Array.of(0, 1, 4, 4);
    expect(modelExtent(positions, surfaces, [4])).toEqual({ minX: -1, maxX: 1, minY: 0, maxY: 5, minZ: -1, maxZ: 1 });
    expect(modelExtent(positions, Float32Array.of(4, 4, 4, 4), [4]).maxX).toBe(10);
    // The rest of the lot's ground stays out of the box too (M5.5-09).
    expect(modelExtent(positions, Float32Array.of(0, 1, SURFACE.lawn, SURFACE.fence), GROUND_SURFACES).maxX).toBe(1);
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

  it("carries a flat roof's finish on its facade number in both far forms, and nothing else's (M5.5-13)", () => {
    for (const merge of [mergeModels, mergeBoxes]) {
      const plain = merge([item(0.7)], fixed);
      const coded = merge([{ ...item(0.7), roofCode: 5 }], fixed);
      let roofs = 0;
      for (let v = 0; v < coded.positions.length / 3; v++) {
        const up = (coded.normals?.[v * 4 + 1] ?? 0) > 0.9 * 127;
        const roof = [...coded.colours.slice(v * 4, v * 4 + 3)].join() === [0x44, 0x55, 0x66].join();
        const kind = (coded.colours[v * 4 + 3] ?? 0) % KINDS;
        if (up && roof && kind === 0) {
          roofs++;
          expect(coded.facades?.[v * 2]).toBe(5);
        } else {
          expect(coded.facades?.[v * 2]).toBe(plain.facades?.[v * 2]);
        }
        // The floors and the use stay as they were.
        expect(coded.facades?.[v * 2 + 1]).toBe(plain.facades?.[v * 2 + 1]);
      }
      expect(roofs).toBeGreaterThan(0);
    }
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
      const a = mergeBoxes([{ ...item(angle), sz: 1 }], fixed);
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

  it("carries each vertex's material and its building's materials in the far forms' normals (M5.5-14)", () => {
    const mb = new ModelBuilder();
    mb.box(-4, 4, 0, 6, -6, 6, MATERIAL_SURFACE.cladding, MATERIAL_SURFACE.shingles, { kind: FACADE.windows, spacing: 2, floor: 3 });
    const house = mb.build();
    const houseItem: MergedItem = { ...item(0.7), model: house, masses: massesOf(house, GROUND_SURFACES, BUILDINGS.boxes), materials: MATERIAL_PACKS - 1, far: farLookOf(house) };
    for (const merge of [mergeModels, mergeBoxes]) {
      const a = merge([houseItem], fixed);
      const slots = new Set<number>();
      for (let v = 0; v < a.positions.length / 3; v++) {
        const byte = a.normals?.[v * 4 + 3] ?? -1;
        expect(Math.floor(byte / MATERIAL_SLOTS)).toBe(MATERIAL_PACKS - 1);
        slots.add(byte % MATERIAL_SLOTS);
      }
      // The walls are siding or brick, the roof shingles: on boxes too, whose roof takes the model's roof surface.
      expect([...slots].sort()).toEqual([materialSlot(MATERIAL_CODES.cladding), materialSlot(MATERIAL_CODES.shingles)].sort());
    }
    // A plain model's vertices carry no material, and every slot and pack fits a signed byte.
    expect(materialSlot(SURFACE.wall)).toBe(0);
    expect(materialSlot(MATERIAL_CODES.copper)).toBe(MATERIAL_SLOTS - 1);
    expect(MATERIAL_SLOTS - 1 + MATERIAL_SLOTS * (MATERIAL_PACKS - 1)).toBeLessThan(128);
  });

  it("gives a block its building's own colours, its materials and how much of it a camera sees as roof (M5.5-14)", () => {
    const far = farLookOf(model);
    expect(far.wallSurface).toBe(SURFACE.wall);
    expect(far.wallKind).toBe(FACADE.windows);
    expect(far.roofSurface).toBe(SURFACE.roof);
    // An 8 by 12 m box 9 m tall: its roof faces up, its walls along x and z.
    expect(far.roof.up).toBeCloseTo(96, 3);
    expect(far.wall.x).toBeGreaterThan(0);
    expect(far.wall.z).toBeGreaterThan(0);
    const a = mergeFlats([{ ...item(0.7), far, roofCode: 2, look: 9, materials: 3 }], fixed);
    const look = [...(a.blocks?.slice(0, 12) ?? [])];
    expect(look.slice(0, 4)).toEqual([0x11, 0x22, 0x33, FACADE.windows]);
    // A flat roof carries its finish.
    expect(look.slice(4, 8)).toEqual([0x44, 0x55, 0x66, MATERIAL_SLOTS * 2]);
    const share = roofShare(far, 1.5, 0.8);
    expect(look[8]).toBe(Math.round(share * 255));
    expect(look.slice(9, 12)).toEqual([9, 3, 0]);
    // Every vertex of a block the same.
    for (let v = 1; v < 4; v++) expect([...(a.blocks?.slice(v * 12, v * 12 + 12) ?? [])]).toEqual(look);
    // A low wide building is mostly roof from up there, a tower mostly wall.
    const tb = new ModelBuilder();
    tb.box(-10, 10, 0, 150, -10, 10, SURFACE.wall, SURFACE.roof, { kind: FACADE.curtain, spacing: 2, floor: 3 });
    const towerFar = farLookOf(tb.build());
    expect(share).toBeGreaterThan(0.5);
    expect(roofShare(towerFar, 1, 1)).toBeLessThan(0.3);
    expect(towerFar.wallKind).toBe(FACADE.curtain);
  });

  it("counts only the exposed roof area of a tower over a podium", () => {
    const b = new ModelBuilder();
    b.box(-10, 10, 0, 8, -10, 10, SURFACE.wall, SURFACE.roof);
    b.box(-8, 8, 8, 72, -8, 8, SURFACE.wall, SURFACE.roof, { kind: FACADE.curtain, spacing: 2, floor: 3 });
    const far = farLookOf(b.build());
    expect(far.roof.up).toBeCloseTo(400);
    expect(far.flatUp).toBeCloseTo(400);
    expect(far.wallKind).toBe(FACADE.curtain);
  });

  it("keeps a steep roof out of the block's wall colour and window pattern", () => {
    const b = new ModelBuilder();
    b.box(-12, 12, 0, 3, -4, 4, SURFACE.wall, null, { kind: FACADE.windows, spacing: 2, floor: 3 });
    b.gable(-12, 12, -4, 4, 3, 6, true, MATERIAL_SURFACE.shingles, SURFACE.wall);
    const far = farLookOf(b.build());
    expect(far.roofSurface).toBe(MATERIAL_SURFACE.shingles);
    expect(far.flatUp).toBe(0);
    expect(far.wallSurface).toBe(SURFACE.wall);
    expect(far.wallKind).toBe(FACADE.windows);
  });

  it("gives a block a tank's steel on its top, from the model's roof surface", () => {
    const tank = new ModelBuilder();
    tank.box(-4, 4, 0, 8, -4, 4, MATERIAL_SURFACE.tank, MATERIAL_SURFACE.tank);
    const m = tank.build();
    const far = farLookOf(m);
    const a = mergeFlats([{ ...item(0.7), model: m, far }], { ...fixed, tank: 0xc0c1c2 });
    expect([...(a.blocks?.slice(4, 7) ?? [])]).toEqual([0xc0, 0xc1, 0xc2]);
    const box = mergeBoxes([{ ...item(0.7), model: m, masses: massesOf(m, GROUND_SURFACES, BUILDINGS.boxes), far }], { ...fixed, tank: 0xc0c1c2 });
    expect([...box.colours.slice(16 * 4, 16 * 4 + 3)]).toEqual([0xc0, 0xc1, 0xc2]);
  });

  it("carries each building's use where the shaders read it, and rewrites one building's in place (issue M3-17)", () => {
    const items = [item(0.7), { ...item(0.7), use: ABANDONED }, { ...item(0.7), use: VACANT }];
    const plain = mergeModels([item(0.7)], fixed);
    for (const form of ["simple", "box", "flat"] as const) {
      const a = form === "simple" ? mergeModels(items, fixed) : form === "box" ? mergeBoxes(items, fixed) : mergeFlats(items);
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

describe("the box form's boxes (issue #507)", () => {
  const LIMITS = BUILDINGS.boxes;
  /** What a box leaves out of a model: its lot's ground (M5.5-09). */
  const OUTSIDE = GROUND_SURFACES;
  /** A box's extent rounded to centimetres: the model's positions are 32-bit. */
  const near = (e: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } | undefined) =>
    e && Object.fromEntries((["minX", "maxX", "minY", "maxY", "minZ", "maxZ"] as const).map((k) => [k, Math.round(e[k] * 100) / 100]));
  const WINDOWS = { kind: FACADE.windows, spacing: 2, floor: 3 };
  const CURTAIN = { kind: FACADE.curtain, spacing: 1.5, floor: 4 };
  /** A tower on a podium, as the theme builds one: foundations, the podium and its cap, the tower and its cap, a mast. */
  function podiumTower() {
    const b = new ModelBuilder();
    b.box(-10, 10, -13, 0.3, -18, 17, SURFACE.trim, null);
    b.box(-10, 10, 0.3, 12.8, -18, 17, SURFACE.wall, null, WINDOWS);
    b.box(-10.3, 10.3, 12.4, 13.3, -18.3, 17.3, SURFACE.trim, SURFACE.roof);
    b.box(-6, 6, 13.3, 64.5, -13, 8, SURFACE.glass, null, CURTAIN);
    b.box(-6.3, 6.3, 64.2, 65.1, -13.3, 8.3, SURFACE.trim, SURFACE.roof);
    b.box(-0.3, 0.3, 65.1, 80, -0.3, 0.3, SURFACE.trim, SURFACE.trim);
    return b.build();
  }

  it("draws a tower on a podium as the podium's box and the tower's, not one slab", () => {
    const masses = massesOf(podiumTower(), [SURFACE.paving], LIMITS);
    expect(masses.length).toBe(2);
    const [podium, shaft] = masses;
    // The podium from its foundations to the top of its cap, its own footprint.
    expect(near(podium)).toEqual({ minX: -10, maxX: 10, minY: -13, maxY: 13.3, minZ: -18, maxZ: 17 });
    // The tower its own width, to the top of its cap. The mast is too thin to see.
    expect(near(shaft)).toEqual({ minX: -6, maxX: 6, minY: 13.3, maxY: 65.1, minZ: -13, maxZ: 8 });
    // Each takes the window pattern and surface of its own walls.
    expect(podium?.sides.map((s) => s.kind)).toEqual([FACADE.windows, FACADE.windows, FACADE.windows, FACADE.windows]);
    expect(podium?.sides.map((s) => s.surface)).toEqual([SURFACE.wall, SURFACE.wall, SURFACE.wall, SURFACE.wall]);
    expect(shaft?.sides.map((s) => s.kind)).toEqual([FACADE.curtain, FACADE.curtain, FACADE.curtain, FACADE.curtain]);
    expect(shaft?.sides.map((s) => s.surface)).toEqual([SURFACE.glass, SURFACE.glass, SURFACE.glass, SURFACE.glass]);
  });

  it("carries each wall's window pattern over the whole side of its box, where the model's own wall has it", () => {
    const model = podiumTower();
    const [, shaft] = massesOf(model, [SURFACE.paving], LIMITS);
    const normals: [number, number][] = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    let checked = 0;
    for (let v = 0; v < model.surfaces.length; v++) {
      if (model.surfaces[v] !== SURFACE.glass) continue;
      const f = normals.findIndex(([nx, nz]) => (model.normals[v * 3] ?? 0) * nx + (model.normals[v * 3 + 2] ?? 0) * nz > 0.9);
      const side = shaft?.sides[f];
      if (!side) throw new Error("no side");
      const h = model.positions[v * 3 + (f < 2 ? 2 : 0)] ?? 0;
      const y = model.positions[v * 3 + 1] ?? 0;
      expect(side.t0 + (h - side.h0) * side.dt).toBeCloseTo(model.facades[v * 4] ?? 0, 5);
      expect(side.f0 + (y - side.y0) * side.df).toBeCloseTo(model.facades[v * 4 + 1] ?? 0, 5);
      expect(side.span).toBe(model.facades[v * 4 + 2]);
      checked++;
    }
    expect(checked).toBe(16);
  });

  it("draws a house as one box from its foundations to its ridge, leaving out its stoop and porch roof", () => {
    const b = new ModelBuilder();
    b.box(-3.2, 3.2, -13, 0.3, -5, 6, SURFACE.trim, null);
    b.box(-3.2, 3.2, 0.3, 6.1, -5, 6, SURFACE.wall, null, WINDOWS);
    b.gable(-3.2, 3.2, -5, 6, 6.1, 2.4, false, SURFACE.roof, SURFACE.wall);
    b.box(-1.5, 1.5, -13, 0.4, 6, 7.8, SURFACE.trim, SURFACE.trim);
    b.box(-1.6, 1.6, 2.6, 2.8, 6, 7.9, SURFACE.trim, SURFACE.roof);
    const masses = massesOf(b.build(), [SURFACE.paving], LIMITS);
    expect(masses.length).toBe(1);
    expect(near(masses[0])).toEqual({ minX: -3.2, maxX: 3.2, minY: -13, maxY: 8.5, minZ: -5, maxZ: 6 });
    expect(masses[0]?.sides.every((s) => s.kind === FACADE.windows)).toBe(true);
  });

  it("stands two slabs on one foundation each down to the foundation's bottom, so neither floats over a slope", () => {
    const b = new ModelBuilder();
    b.box(-10, 10, -13, 0.3, -18, 17, SURFACE.trim, null);
    b.box(-10, -2, 0.3, 40, -18, 10, SURFACE.wall, SURFACE.roof, WINDOWS);
    b.box(2, 10, 0.3, 70, -10, 17, SURFACE.wall, SURFACE.roof, WINDOWS);
    const masses = massesOf(b.build(), [SURFACE.paving], LIMITS);
    expect(masses.map((m) => [m.minX, m.maxX, m.minY, m.maxY])).toEqual([
      [-10, -2, -13, 40],
      [2, 10, -13, 70],
    ]);
  });

  it("drops the smallest top storeys when a model has more than a building may draw, never what holds one up", () => {
    const b = new ModelBuilder();
    // Five set-backs, each 4 m narrower and as tall: the lowest are the largest.
    for (let k = 0; k < 5; k++) b.box(-10 + 2 * k, 10 - 2 * k, k * 10, k * 10 + 10, -10 + 2 * k, 10 - 2 * k, SURFACE.wall, SURFACE.roof, WINDOWS);
    // The ground storey and three on it.
    const masses = massesOf(b.build(), [SURFACE.paving], { ...LIMITS, most: 3 });
    expect(masses.map((m) => m.minY)).toEqual([0, 10, 20, 30]);
  });

  it("falls back to the box round the model when nothing in it is big enough to see", () => {
    const b = new ModelBuilder();
    b.box(-0.2, 0.2, 0, 10, -0.2, 0.2, SURFACE.trim, SURFACE.trim);
    const masses = massesOf(b.build(), [SURFACE.paving], LIMITS);
    expect(masses.length).toBe(1);
    expect(near(masses[0])).toEqual({ minX: -0.2, maxX: 0.2, minY: 0, maxY: 10, minZ: -0.2, maxZ: 0.2 });
    expect(masses[0]?.sides.every((s) => s.kind === FACADE.none)).toBe(true);
  });

  it("merges a building's boxes with their windows, in the window bays the simple form gives the same wall", () => {
    const model = podiumTower();
    const masses = massesOf(model, [SURFACE.paving], LIMITS);
    const extent = modelExtent(model.positions, model.surfaces, OUTSIDE);
    const fixed = { glass: 0x0a0b0c, paving: 0x999999, hedge: 0x336633, lawn: 0x557733, asphalt: 0x555555, concrete: 0xaaaaaa, fence: 0xeeeeee };
    const item: MergedItem = { model, extent, masses, x: 0, y: 0, z: 0, angle: 0, sx: 1.3, sz: 0.9, wall: 0x112233, roof: 0x445566, trim: 0xaabbcc, flat: 0, look: 3, use: VACANT };
    const a = mergeBoxes([item], fixed);
    expect(a.positions.length / 3).toBe(masses.length * 20);
    expect(vertexStarts([item], "box")[1]).toBe(masses.length * 20);
    // The tower's +x wall: the second box's first face, in the glass colour with the curtain wall's pattern and the building's look.
    const v = 20;
    expect([...a.colours.slice(v * 4, v * 4 + 4)]).toEqual([0x0a, 0x0b, 0x0c, FACADE.curtain + KINDS * 3]);
    // Its window bays and floors at each corner: what the model's own wall has there, on the stretched lot.
    const wall = Array.from({ length: model.surfaces.length }, (_, k) => k).find((k) => model.surfaces[k] === SURFACE.glass && (model.normals[k * 3] ?? 0) > 0.9) ?? -1;
    const bays = baysOn(model, wall, 1.3, 0.9);
    const shaft = masses[1];
    if (!shaft) throw new Error("no tower box");
    for (let n = 0; n < 4; n++) {
      const z = (a.positions[(v + n) * 3 + 2] ?? 0) / 0.9;
      const y = a.positions[(v + n) * 3 + 1] ?? 0;
      const t = (z - -13) / 21;
      expect(a.facades?.[(v + n) * 2]).toBeCloseTo(t * bays, 4);
      const { up, use } = splitFacadeUse(a.facades?.[(v + n) * 2 + 1] ?? 0);
      expect(up).toBeCloseTo((y - 13.3) / 4, 4);
      expect(use).toBe(VACANT);
    }
    // The roofs take the roof colour and no pattern.
    expect([...a.colours.slice(16 * 4, 16 * 4 + 4)]).toEqual([0x44, 0x55, 0x66, 0]);
  });

  it("keeps every box on the ground however many there are: each unit of a row, each tank of a plant", () => {
    const b = new ModelBuilder();
    for (let k = 0; k < 6; k++) {
      b.box(k * 8, k * 8 + 7, -13, 0.3, 0, 12, SURFACE.trim, null);
      b.box(k * 8, k * 8 + 7, 0.3, 9 + (k % 2), 0, 12, SURFACE.wall, SURFACE.roof, WINDOWS);
    }
    const masses = massesOf(b.build(), [SURFACE.paving], LIMITS);
    expect(masses.map((m) => Math.round(m.minX))).toEqual([0, 8, 16, 24, 32, 40]);
  });

  it("patterns a side by its upper floors' windows over a larger shop front under them", () => {
    const b = new ModelBuilder();
    b.box(-5, 5, -13, 0.3, -6, 6, SURFACE.trim, null);
    b.box(-5, 5, 0.3, 4.5, -6, 6, SURFACE.wall, null, { kind: FACADE.storefront, spacing: 3, floor: 4.2 });
    b.box(-5, 5, 4.5, 8, -6, 6, SURFACE.wall, SURFACE.roof, WINDOWS);
    b.box(-5, 5, 8, 9, -6, 6, SURFACE.wall, SURFACE.roof, { kind: FACADE.bands, spacing: 2, floor: 1 });
    const [mass] = massesOf(b.build(), [SURFACE.paving], LIMITS);
    expect(mass?.sides.map((s) => s.kind)).toEqual([FACADE.windows, FACADE.windows, FACADE.windows, FACADE.windows]);
    // Not the crown band on top, which is smaller. Floors count from the upper floors' own first floor: below it, down over the shop front and the foundations, they are negative and the shader draws no panes.
    const side = mass?.sides[0];
    expect((side?.f0 ?? 0) + (4.5 - (side?.y0 ?? 0)) * (side?.df ?? 0)).toBeCloseTo(0, 5);
  });

  it("cuts every model of the theme at every width into a few boxes, none of them floating", () => {
    let boxes = 0;
    let models = 0;
    // Every building type at every width, and each landmark (M4-17) at its own.
    const types: [string, number[]][] = [
      ...[...new Set(BUILDING_TYPES.map((t) => t.id))].map((id): [string, number[]] => [id, [1, 2, 3, 4, 5, 6]]),
      ...LANDMARKS.map((l): [string, number[]] => [landmarkTypeId(l.id), [l.width]]),
    ];
    for (const [type, widths] of types) {
      for (let k = 0; k < NORTH_AMERICAN.modelCount(type); k++) {
        for (const width of widths) {
          const simple = simplify(NORTH_AMERICAN.model(type, k, width, NORTH_AMERICAN.modelDepth(type)), BUILDINGS.simplify);
          const masses = massesOf(simple, OUTSIDE, LIMITS);
          const all = massesOf(simple, OUTSIDE, { ...LIMITS, most: Infinity });
          const where = `${type} model ${k} width ${width}`;
          expect(masses.length, where).toBeGreaterThan(0);
          // Every box on the ground stays, whatever the cap.
          const grounded = (list: readonly Extent[]) => list.filter((e) => e.minY <= 0.5).length;
          expect(grounded(masses), where).toBe(grounded(all));
          // With no more storeys off the ground than the cap, nothing goes: City Hall keeps its tower and dome.
          if (all.length - grounded(all) <= LIMITS.most) expect(masses.length, where).toBe(all.length);
          // The cap never takes what holds a box up: a box off the ground stands on or in one under it that reaches its bottom,
          // unless the model's own geometry leaves it standing on nothing (small-factory model 3 at width 1 puts a chimney past its walls).
          const standsOn = (e: Extent, list: readonly Extent[]) => list.some((o) => o !== e && o.minY <= e.minY && o.maxY >= e.minY - LIMITS.reach - 0.5 && o.minX <= e.maxX && o.maxX >= e.minX && o.minZ <= e.maxZ && o.maxZ >= e.minZ);
          for (const e of masses) {
            if (e.minY <= 0.5) continue;
            const twin = all.find((o) => o.minX === e.minX && o.minY === e.minY && o.minZ === e.minZ) ?? e;
            expect(standsOn(e, masses) || !standsOn(twin, all), `${where}: the box from ${e.minY.toFixed(1)} m lost what it stands on`).toBe(true);
          }
          boxes += masses.length;
          models++;
        }
      }
    }
    // About two boxes a model: a box form near twice M2-13's, far under the simple form's hundred vertices a building.
    expect(boxes / models).toBeLessThan(3.5);
  });
});

describe("balconies painted far from the camera (#764)", () => {
  const fixed = { glass: 0x0a0b0c, paving: 0x999999, hedge: 0x336633, lawn: 0x557733, asphalt: 0x555555, concrete: 0xaaaaaa, fence: 0xeeeeee };
  const flats = new ModelBuilder();
  flats.box(-8, 8, 0, 30, -6, 6, SURFACE.wall, SURFACE.roof, { kind: FACADE.curtain, spacing: 1.6, floor: 3 }, WALL_PARTS.balconies);
  const model = flats.build();
  const extent = modelExtent(model.positions, model.surfaces, GROUND_SURFACES);
  const item: MergedItem = { model, extent, x: 0, y: 0, z: 0, angle: 0.3, sx: 1, sz: 1, wall: 0x112233, roof: 0x445566, trim: 0xaabbcc, flat: 0x778899, look: LOOKS - 1, use: VACANT };

  it("flag the front and back of a box with balconies, and neither of its ends", () => {
    for (let v = 0; v < model.surfaces.length; v++) {
      if (model.surfaces[v] !== SURFACE.wall) continue;
      const stored = model.facades[v * 4 + 3] ?? 0;
      const front = Math.abs(model.normals[v * 3 + 2] ?? 0) > 0.99;
      // On the ground: its ground floor takes none.
      expect(balconyOf(stored)).toBe(front ? 1 : 0);
      expect(facadeKind(stored)).toBe(FACADE.curtain);
    }
  });

  it("flag a box standing above the ground twice, so its first floor takes balconies too, as the parts near the camera do", () => {
    const b = new ModelBuilder();
    b.box(-8, 8, 4.5, 30, -6, 6, SURFACE.wall, SURFACE.roof, { kind: FACADE.windows, spacing: 3, floor: 3 }, WALL_PARTS.balconies);
    const m = b.build();
    const levels = new Set<number>();
    for (let v = 0; v < m.surfaces.length; v++) if (m.surfaces[v] === SURFACE.wall) levels.add(balconyOf(m.facades[v * 4 + 3] ?? 0));
    expect([...levels].sort()).toEqual([0, 2]);
    for (let use = 0; use <= 2; use++) for (const level of [0, 1, 2]) expect(splitFacadeUse(joinFacadeUse(-0.4, use, level))).toEqual({ up: expect.closeTo(-0.4, 4), use, balcony: level });
  });

  it("carry the flag in the simple form's floors, beside the use, and keep it when the use is rewritten", () => {
    const a = mergeModels([item], fixed);
    let flagged = 0;
    for (let v = 0; v < model.surfaces.length; v++) {
      const stored = model.facades[v * 4 + 3] ?? 0;
      // The byte keeps only the kind and the look, which still fit.
      expect((a.colours[v * 4 + 3] ?? 0) % KINDS).toBe(facadeKind(stored));
      const split = splitFacadeUse(a.facades?.[v * 2 + 1] ?? 0);
      expect(split.use).toBe(VACANT);
      expect(split.balcony).toBe(balconyOf(stored));
      expect(split.up).toBeCloseTo(model.facades[v * 4 + 1] ?? 0, 4);
      if (split.balcony > 0) flagged++;
    }
    expect(flagged).toBeGreaterThan(0);
    setMergedUse("simple", a, 0, model.surfaces.length, ABANDONED);
    for (let v = 0; v < model.surfaces.length; v++) {
      const split = splitFacadeUse(a.facades?.[v * 2 + 1] ?? 0);
      expect(split.use).toBe(ABANDONED);
      expect(split.balcony).toBe(balconyOf(model.facades[v * 4 + 3] ?? 0));
    }
  });

  it("carry the flag on the box form's front and back sides", () => {
    const masses = massesOf(model, GROUND_SURFACES, BUILDINGS.boxes);
    const sides = masses.flatMap((m) => m.sides).filter((s) => s.kind === FACADE.curtain);
    expect(sides.filter((s) => s.balcony === 1).length).toBe(2);
    const boxes = mergeBoxes([{ ...item, masses }], fixed);
    expect([...(boxes.facades ?? [])].filter((_, k) => k % 2 === 1).some((y) => splitFacadeUse(y).balcony === 1)).toBe(true);
    for (let k = 3; k < boxes.colours.length; k += 4) expect((boxes.colours[k] ?? 0) % KINDS).toBeLessThan(KINDS);
  });
});
