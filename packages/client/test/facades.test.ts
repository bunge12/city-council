// The facade shaders at Balanced and rooms behind the glass at High (M5.5-11):
// their presets, the switch, and which shader draws each `FACADE` kind. The
// pictures themselves are checked in the look lab.
import { describe, expect, it } from "vitest";
import { Scene } from "three/webgpu";
import { FACADES, VISUAL_FEATURES, featureOn } from "../src/render/config";
import { FACADE } from "../src/theme/model";
import { FACADE_SHADERS, ROOM_SHADERS, SHADERS, SIGN_SHAPES, facadeLookNow, kindsOf, setFacades, setRooms, shopSeedOf, signOfShop } from "../src/render/facades";
import { LOOKS, lookFor, tintFor } from "../src/render/building-tint";
import { DETAIL_SURFACES, SHOP_CODES, detailLast, simplify } from "../src/theme/model";
import { BUILDING_TYPES } from "@city-council/sim";
import { BUILDINGS } from "../src/render/config";
import { createBuildingLayer } from "../src/render/building-meshes";
import { NORTH_AMERICAN } from "../src/theme/north-american";

describe("the facade shaders' presets", () => {
  it("draw at Balanced and High, and not at Low", () => {
    expect(VISUAL_FEATURES.facades).toBe("balanced");
    expect(featureOn("facades", "low", "webgpu")).toBe(false);
    expect(featureOn("facades", "balanced", "webgl2")).toBe(true);
    expect(featureOn("facades", "high", "webgpu")).toBe(true);
  });

  it("show the rooms behind the glass at High only, on both backends", () => {
    expect(VISUAL_FEATURES.rooms).toBe("high");
    expect(featureOn("rooms", "balanced", "webgpu")).toBe(false);
    expect(featureOn("rooms", "high", "webgl2")).toBe(true);
    expect(featureOn("rooms", "high", "webgpu")).toBe(true);
  });

  it("draw only where the materials are physically based, whose shader alone carries them", () => {
    for (const preset of ["low", "balanced", "high"] as const) {
      for (const backend of ["webgl2", "webgpu"] as const) {
        if (featureOn("facades", preset, backend)) expect(featureOn("physicalMaterials", preset, backend)).toBe(true);
      }
    }
  });

  it("switch with one uniform each", () => {
    setFacades(true);
    setRooms(true);
    expect(facadeLookNow()).toEqual({ facades: true, rooms: true });
    setFacades(false);
    setRooms(false);
    expect(facadeLookNow()).toEqual({ facades: false, rooms: false });
  });
});

describe("which shader draws each facade kind", () => {
  it("names every FACADE kind", () => {
    expect(Object.keys(FACADE_SHADERS).sort()).toEqual(Object.keys(FACADE).sort());
  });

  it("maps every wall's kind to exactly one shader, and the car park's lines and no facade to none", () => {
    for (const [name, code] of Object.entries(FACADE)) {
      const shader = FACADE_SHADERS[name as keyof typeof FACADE];
      const drawnBy = SHADERS.filter((s) => kindsOf(s).includes(code));
      if (name === "none" || name === "bays") {
        expect(shader).toBeNull();
        expect(drawnBy).toEqual([]);
      } else {
        expect(shader).not.toBeNull();
        expect(drawnBy).toEqual([shader]);
      }
    }
  });

  it("gives the masonry to windows, the curtain wall to curtains, and the ribbons to bands", () => {
    expect(kindsOf("masonry")).toEqual([FACADE.windows]);
    expect(kindsOf("curtain")).toEqual([FACADE.curtain]);
    expect(kindsOf("ribbon")).toEqual([FACADE.bands]);
    expect(kindsOf("shopfront")).toEqual([FACADE.storefront]);
    expect(kindsOf("door")).toEqual([FACADE.doors]);
  });

  it("puts a room behind every kind with glass, and none behind a door, a shopfront or a shop's awning and sign", () => {
    expect([...ROOM_SHADERS].sort()).toEqual(SHADERS.filter((s) => s !== "door" && s !== "shopfront" && s !== "shop").sort());
  });

  it("gives the shops' awnings and signs a shader of their own", () => {
    expect(kindsOf("shop")).toEqual([FACADE.shop]);
  });
});

describe("the facades' figures", () => {
  it("keep their detail fades and room sizes in order", () => {
    expect(FACADES.detailFade[0]).toBeLessThan(FACADES.detailFade[1]);
    expect(FACADES.rooms.meanFade[0]).toBeLessThan(FACADES.rooms.meanFade[1]);
    // The rooms fade to their mean before the detail fades to Low's pattern, so no room shows on a far wall.
    expect(FACADES.rooms.meanFade[1]).toBeLessThanOrEqual(FACADES.detailFade[1]);
    expect(FACADES.rooms.bayMetres[0]).toBeLessThan(FACADES.rooms.bayMetres[1]);
    expect(FACADES.rooms.floorMetres[0]).toBeLessThan(FACADES.rooms.floorMetres[1]);
  });

  it("make the glass less metal with a room behind it, so the room shows", () => {
    expect(FACADES.rooms.glass.metalness).toBeLessThan(NORTH_AMERICAN.surfaces.glass.metalness);
  });

  it("build into the buildings' materials", () => {
    const layer = createBuildingLayer(new Scene(), { buildingsInChunk: () => [], buildingChunk: () => -1 }, NORTH_AMERICAN, () => 0);
    expect(layer).toBeTruthy();
    layer.dispose();
  });
});

describe("the shopfronts (M5.5-11)", () => {
  const theme = NORTH_AMERICAN;

  it("draw at Balanced and High, at the preset the fences and hedges draw at, whose draw range they share", () => {
    expect(VISUAL_FEATURES.shopfronts).toBe("balanced");
    expect(VISUAL_FEATURES.shopfronts).toBe(VISUAL_FEATURES.yardDetail);
    for (const preset of ["low", "balanced", "high"] as const) {
      for (const backend of ["webgl2", "webgpu"] as const) expect(featureOn("shopfronts", preset, backend)).toBe(featureOn("yardDetail", preset, backend));
    }
  });

  it("give a building the same signs twice, from its id", () => {
    const palette = theme.palette("shop-row");
    const shopsOf = (id: number) => {
      const wall = tintFor(id, palette).wall;
      return Array.from({ length: 6 }, (_, shop) => signOfShop(shopSeedOf(lookFor(id), wall), shop));
    };
    for (const id of [1, 7, 42, 9001]) expect(shopsOf(id)).toEqual(shopsOf(id));
    // And not every building the same: across a hundred buildings, every shape, striped and plain awnings, and many first signs.
    const firsts = Array.from({ length: 100 }, (_, id) => shopsOf(id + 1));
    expect(new Set(firsts.flat().map((s) => s.shape))).toEqual(new Set(Array.from({ length: SIGN_SHAPES }, (_, k) => k)));
    expect(new Set(firsts.flat().map((s) => s.striped))).toEqual(new Set([0, 1]));
    // Most of a hundred buildings start their row with a shop of their own.
    expect(new Set(firsts.map((row) => JSON.stringify(row[0]))).size).toBeGreaterThan(60);
    // Every look stays apart from the next wall colour's.
    expect(LOOKS).toBeLessThanOrEqual(32);
    // Each pick a share of the theme's lists, so every colour is reachable and none is past the end.
    for (const s of firsts.flat()) for (const k of [s.awning, s.sign, s.mark]) expect(k >= 0 && k < 1).toBe(true);
  });

  it("have colours to pick from", () => {
    expect(theme.shopfronts.awnings.length).toBeGreaterThan(1);
    expect(theme.shopfronts.signs.length).toBeGreaterThan(1);
    expect(theme.shopfronts.marks.length).toBeGreaterThan(1);
  });

  it("stand on the ground floors of the shops, after the triangles Low draws, and not in the far forms", () => {
    const isShop = (code: number) => code === SHOP_CODES.awning || code === SHOP_CODES.sign;
    expect(DETAIL_SURFACES).toContain(SHOP_CODES.awning);
    expect(DETAIL_SURFACES).toContain(SHOP_CODES.sign);
    const withShops = new Set<string>();
    for (const t of BUILDING_TYPES) {
      for (let model = 0; model < theme.modelCount(t.id); model++) {
        const m = theme.model(t.id, model, t.width[0], theme.modelDepth(t.id));
        const { model: sorted, solid } = detailLast(m);
        let shops = 0;
        for (let k = 0; k + 2 < sorted.indices.length; k += 3) {
          const code = sorted.surfaces[sorted.indices[k] ?? 0] ?? 0;
          if (!isShop(code)) continue;
          shops++;
          // Low draws the first `solid` indices: no shopfront among them.
          expect(k, `${t.id} model ${model}`).toBeGreaterThanOrEqual(solid);
        }
        if (shops > 0) withShops.add(t.id);
        // A shop's awning and sign carry the shop's facade, but for the tops of the sign boards and valances, a few centimetres of trim.
        for (let v = 0; v < m.surfaces.length; v++) {
          if (!isShop(m.surfaces[v] ?? 0)) continue;
          const kind = m.facades[v * 4 + 3];
          const up = m.normals[v * 3 + 1] ?? 0;
          expect(kind === FACADE.shop || (kind === FACADE.none && up > 0.99), `${t.id} model ${model}`).toBe(true);
        }
        const far = simplify(m, BUILDINGS.simplify);
        expect([...far.surfaces].some(isShop), `${t.id} model ${model}`).toBe(false);
      }
    }
    // The shop types and the mixed ones with shops below have them; houses and factories do not.
    for (const id of ["shop-row", "strip-mall", "corner-store"]) if (BUILDING_TYPES.some((t) => t.id === id)) expect(withShops.has(id), id).toBe(true);
    expect(withShops.has("single-family-home")).toBe(false);
  });

  it("count each shop of a row of units as its own, so the units' signs differ", () => {
    // The shader's shop is the facade cell, `along` times the span rounded (render/building-meshes.ts).
    const width = BUILDING_TYPES.find((t) => t.id === "shop-row")?.width[1] ?? 30;
    for (let model = 0; model < theme.modelCount("shop-row"); model++) {
      const m = theme.model("shop-row", model, width, theme.modelDepth("shop-row"));
      const signs = new Set<number>();
      for (let v = 0; v < m.surfaces.length; v++) {
        if (m.surfaces[v] !== SHOP_CODES.sign || (m.normals[v * 3 + 2] ?? 0) < 0.99) continue;
        const span = Math.abs(m.facades[v * 4 + 2] ?? 0);
        const along = m.facades[v * 4] ?? 0;
        // A vertex at a face's start: inside its first cell, not on the line it shares with the cell before.
        signs.add(Math.floor(along * Math.max(1, Math.round(span)) + 1e-6));
      }
      // A board's ends count its shop and the next: one board alone gives two.
      expect(signs.size, `model ${model}`).toBeGreaterThan(2);
    }
  });
});
