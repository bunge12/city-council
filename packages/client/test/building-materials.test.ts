// The house and industrial materials and the wider palettes (M5.5-12): their
// presets and switch, which surfaces each model marks, and the colours and
// materials each building picks. The pictures themselves are checked in the
// look lab.
import { describe, expect, it } from "vitest";
import { BUILDING_TYPES } from "@city-council/sim";
import { BUILDING_MATERIALS, VISUAL_FEATURES, featureOn } from "../src/render/config";
import { buildingMaterialsNow, setBuildingMaterials } from "../src/render/building-materials";
import { SEEDS, STYLES, lookFor, materialsFor, packMaterials, tintFor, MATERIAL_PACKS } from "../src/render/building-tint";
import { mergeModels, type MergedItem } from "../src/render/building-lod";
import { DETAIL_SURFACES, MATERIAL_BASE, MATERIAL_CODES, STEP_CODE, SURFACE, baseSurface, detailLast, simplify } from "../src/theme/model";
import { BUILDINGS } from "../src/render/config";
import { MATERIAL_FINISHES, ROOF_MATERIALS, WALL_MATERIALS } from "../src/theme/theme";
import { NORTH_AMERICAN } from "../src/theme/north-american";

const theme = NORTH_AMERICAN;
const IDS = Array.from({ length: 400 }, (_, k) => k * 7919 + 3);

describe("the materials' presets", () => {
  it("draw the wider palettes at every preset, and the materials at Balanced and High", () => {
    expect(VISUAL_FEATURES.widerPalettes).toBe("low");
    expect(VISUAL_FEATURES.houseMaterials).toBe("balanced");
    expect(VISUAL_FEATURES.industrialMaterials).toBe("balanced");
    for (const backend of ["webgl2", "webgpu"] as const) {
      expect(featureOn("houseMaterials", "low", backend)).toBe(false);
      expect(featureOn("industrialMaterials", "high", backend)).toBe(true);
    }
  });

  it("draw only where the materials are physically based, whose shader alone carries them, and with the steps and docks' draw range", () => {
    for (const preset of ["low", "balanced", "high"] as const) {
      for (const backend of ["webgl2", "webgpu"] as const) {
        for (const f of ["houseMaterials", "industrialMaterials"] as const) {
          if (featureOn(f, preset, backend)) expect(featureOn("physicalMaterials", preset, backend)).toBe(true);
          // The steps and the docks are detail, which `yardDetail` switches.
          expect(featureOn(f, preset, backend)).toBe(featureOn("yardDetail", preset, backend));
        }
      }
    }
  });

  it("switch with one uniform each", () => {
    setBuildingMaterials(true, false);
    expect(buildingMaterialsNow()).toEqual({ house: true, industrial: false });
    setBuildingMaterials(false, true);
    expect(buildingMaterialsNow()).toEqual({ house: false, industrial: true });
    setBuildingMaterials(false, false);
  });

  it("keep their fades in order", () => {
    expect(BUILDING_MATERIALS.fade[0]).toBeLessThan(BUILDING_MATERIALS.fade[1]);
  });
});

describe("the surfaces of the models (M5.5-12)", () => {
  /** The set of surfaces model `k` of type `id` marks, at its least width. */
  const surfacesOf = (id: string, k: number) => {
    const t = BUILDING_TYPES.find((b) => b.id === id);
    return new Set(theme.model(id, k, t?.width[0] ?? 2, theme.modelDepth(id)).surfaces);
  };

  it("draw each material code as a wall or a roof everywhere the materials do not", () => {
    expect(baseSurface(MATERIAL_CODES.cladding)).toBe(SURFACE.wall);
    expect(baseSurface(MATERIAL_CODES.shingles)).toBe(SURFACE.roof);
    expect(baseSurface(MATERIAL_CODES.metalWall)).toBe(SURFACE.wall);
    expect(baseSurface(MATERIAL_CODES.metalRoof)).toBe(SURFACE.roof);
    expect(baseSurface(MATERIAL_CODES.tank)).toBe(SURFACE.wall);
    expect(baseSurface(SURFACE.trim)).toBe(SURFACE.trim);
    expect(Object.keys(MATERIAL_BASE).map(Number).sort()).toEqual(Object.values(MATERIAL_CODES).sort());
  });

  it("build houses, plexes and townhomes in cladding under shingles, with steps", () => {
    for (const id of ["single-family-home", "plex", "townhomes"]) {
      for (let k = 0; k < theme.modelCount(id); k++) {
        const s = surfacesOf(id, k);
        expect(s.has(MATERIAL_CODES.cladding), `${id} ${k}`).toBe(true);
        expect(s.has(SURFACE.wall), `${id} ${k}`).toBe(false);
        if (id !== "townhomes") expect(s.has(MATERIAL_CODES.shingles), `${id} ${k}`).toBe(true);
      }
    }
    const houses = Array.from({ length: theme.modelCount("single-family-home") }, (_, k) => new Set(theme.model("single-family-home", k, 2, theme.modelDepth("single-family-home")).surfaces));
    expect(houses.some((s) => s.has(STEP_CODE))).toBe(true);
    expect(surfacesOf("townhomes", 0).has(STEP_CODE)).toBe(true);
  });

  it("build factories in metal, tanks in steel, and leave shops and stores in masonry", () => {
    for (const id of ["workshop", "warehouse", "large-factory", "heavy-plant"]) {
      for (let k = 0; k < theme.modelCount(id); k++) expect(surfacesOf(id, k).has(MATERIAL_CODES.metalWall), `${id} ${k}`).toBe(true);
    }
    for (let k = 0; k < theme.modelCount("tank-farm"); k++) expect(surfacesOf("tank-farm", k).has(MATERIAL_CODES.tank)).toBe(true);
    for (const id of ["big-box-store", "shop-row", "shop-top-row", "apartments", "office-tower"]) {
      for (let k = 0; k < theme.modelCount(id); k++) {
        const s = surfacesOf(id, k);
        for (const code of Object.values(MATERIAL_CODES)) expect(s.has(code), `${id} ${k}`).toBe(false);
      }
    }
  });

  it("give a factory with a yard a loading dock, which Low leaves out and the far forms drop", () => {
    const docked = theme.model("medium-factory", 0, 4, theme.modelDepth("medium-factory"));
    expect(new Set(docked.surfaces).has(STEP_CODE)).toBe(true);
    expect(DETAIL_SURFACES).toContain(STEP_CODE);
    const { model, solid } = detailLast(docked);
    for (let k = 0; k < solid; k++) expect(model.surfaces[model.indices[k] ?? 0]).not.toBe(STEP_CODE);
    expect(new Set(simplify(docked, BUILDINGS.simplify).surfaces).has(STEP_CODE)).toBe(false);
  });

  it("colour the far forms' material surfaces as the wall, the roof and the tank", () => {
    const m = theme.model("tank-farm", 1, 6, theme.modelDepth("tank-farm"));
    const extent = { minX: -30, maxX: 30, minY: -1, maxY: 20, minZ: -30, maxZ: 30 };
    const item: MergedItem = { model: m, extent, x: 0, y: 0, z: 0, angle: 0, sx: 1, sz: 1, wall: 0x112233, roof: 0x445566, trim: 0xaabbcc, flat: 0 };
    const fixed = { ...theme.fixed, tank: 0xd9d7d0 };
    const merged = mergeModels([item], fixed);
    const seen = new Set<string>();
    for (let v = 0; v < m.surfaces.length; v++) {
      const s = m.surfaces[v] ?? 0;
      const rgb = ((merged.colours[v * 4] ?? 0) << 16) | ((merged.colours[v * 4 + 1] ?? 0) << 8) | (merged.colours[v * 4 + 2] ?? 0);
      if (s === MATERIAL_CODES.tank) expect(rgb).toBe(0xd9d7d0);
      if (s === MATERIAL_CODES.metalWall) expect(rgb).toBe(0x112233);
      seen.add(String(s));
    }
    expect(seen.has(String(MATERIAL_CODES.tank))).toBe(true);
  });
});

describe("a building's colours and materials (M5.5-12)", () => {
  it("give every building type walls and a roof from its palette", () => {
    for (const t of BUILDING_TYPES) {
      const palette = theme.palette(t.id);
      const walls = [...palette.wall, ...(palette.materials?.brick ?? [])];
      for (const id of IDS.slice(0, 60)) {
        const tint = tintFor(id, palette);
        expect(walls, t.id).toContain(tint.wall);
        expect(palette.roof, t.id).toContain(tint.roof);
        expect(palette.trim, t.id).toContain(tint.trim);
        // A brick wall is one of the palette's brick reds, and only a brick wall is.
        const brick = materialsFor(id, palette).wall === "brick";
        if (palette.materials) expect(palette.materials.brick.includes(tint.wall), t.id).toBe(brick);
      }
      // And every model of it marks a wall and a roof for them to tint.
      for (let k = 0; k < theme.modelCount(t.id); k++) {
        const s = new Set([...theme.model(t.id, k, t.width[0], theme.modelDepth(t.id)).surfaces].map(baseSurface));
        expect(s.has(SURFACE.wall), `${t.id} ${k}`).toBe(true);
        expect(s.has(SURFACE.roof), `${t.id} ${k}`).toBe(true);
      }
    }
  });

  it("give the same building the same colours, materials and glass twice", () => {
    for (const type of ["single-family-home", "townhomes", "warehouse", "office-tower"]) {
      const palette = theme.palette(type);
      for (const id of IDS) {
        expect(tintFor(id, palette)).toEqual(tintFor(id, palette));
        expect(materialsFor(id, palette)).toEqual(materialsFor(id, palette));
        expect(lookFor(id, palette)).toBe(lookFor(id, palette));
      }
    }
  });

  it("build houses in every material, about as often as the palette weighs them", () => {
    const palette = theme.palette("single-family-home");
    const m = palette.materials;
    if (!m) throw new Error("houses have materials");
    const walls = new Map<string, number>();
    const roofs = new Map<string, number>();
    const n = 3000;
    for (let id = 0; id < n; id++) {
      const got = materialsFor(id, palette);
      walls.set(got.wall, (walls.get(got.wall) ?? 0) + 1);
      roofs.set(got.roof, (roofs.get(got.roof) ?? 0) + 1);
    }
    const share = (w: Record<string, number>, k: string) => (w[k] ?? 0) / Object.values(w).reduce((a, b) => a + b, 0);
    for (const k of WALL_MATERIALS) expect(Math.abs((walls.get(k) ?? 0) / n - share(m.walls, k))).toBeLessThan(0.04);
    for (const k of ROOF_MATERIALS) expect(Math.abs((roofs.get(k) ?? 0) / n - share(m.roofs, k))).toBeLessThan(0.04);
  });

  it("pack every pair of materials into its own number, below the packs' count", () => {
    const seen = new Set<number>();
    for (const wall of WALL_MATERIALS) for (const roof of ROOF_MATERIALS) seen.add(packMaterials({ wall, roof }));
    expect(seen.size).toBe(MATERIAL_PACKS);
    expect(Math.max(...seen)).toBe(MATERIAL_PACKS - 1);
  });

  it("give a family without materials siding and shingles, which none of its surfaces draws", () => {
    expect(materialsFor(5, theme.palette("office-tower"))).toEqual({ wall: "siding", roof: "shingles" });
    expect(tintFor(5, theme.palette("office-tower")).material).toBe(0);
  });

  it("load a finish for every material", () => {
    for (const name of MATERIAL_FINISHES) {
      const f = theme.materials.finishes[name];
      expect(f.roughness).toBeGreaterThanOrEqual(0);
      expect(f.metalness).toBeLessThanOrEqual(1);
    }
    // Metal is more metal than paint on wood.
    expect(theme.materials.finishes.metalWall.metalness).toBeGreaterThan(theme.materials.finishes.siding.metalness);
  });
});

describe("the wider palettes (M5.5-12)", () => {
  const luma = (hex: number) => 0.2126 * ((hex >> 16) & 0xff) + 0.7152 * ((hex >> 8) & 0xff) + 0.0722 * (hex & 0xff);
  const isRed = (hex: number) => ((hex >> 16) & 0xff) > ((hex >> 8) & 0xff) + 40 && luma(hex) < 120;
  const isCream = (hex: number) => luma(hex) > 205 && ((hex >> 16) & 0xff) > (hex & 0xff);

  it("give shops, stores, offices and factories brick reds, sandstone and cream walls", () => {
    for (const type of ["corner-store", "strip-mall", "low-office-block", "warehouse"]) {
      const walls = theme.palette(type).wall;
      expect(walls.some(isRed), type).toBe(true);
      expect(walls.some(isCream), type).toBe(true);
      expect(walls.length, type).toBeGreaterThanOrEqual(8);
    }
  });

  it("have one glass tint for each glass seed, and give offices, shops and factories the green and blue glass and homes the softer", () => {
    expect(theme.fixed.glassTints.length).toBe(SEEDS);
    for (const type of ["office-tower", "corner-store", "warehouse", "low-office-block"]) expect(theme.palette(type).glass.length, type).toBe(SEEDS);
    for (const type of ["single-family-home", "townhomes", "apartments"]) expect(theme.palette(type).glass, type).toEqual([0, 1, 2, 3]);
  });

  it("pick a building's glass from its palette's, and every style still", () => {
    for (const type of ["single-family-home", "office-tower"]) {
      const palette = theme.palette(type);
      const styles = new Set<number>();
      const seeds = new Set<number>();
      for (const id of IDS) {
        const look = lookFor(id, palette);
        styles.add(look % STYLES);
        seeds.add(Math.floor(look / STYLES));
      }
      expect(styles.size).toBe(STYLES);
      expect([...seeds].sort()).toEqual([...palette.glass].sort());
    }
  });
});
