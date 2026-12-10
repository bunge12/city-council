// M5.5-08: the one tree model, ported from Slop New York. Its geometry
// builds in Node; its leaf atlas needs a canvas, so the atlas's pictures are
// the look lab's, and its mip chain is checked here on an image of its own.
import { describe, expect, it } from "vitest";
import { generateTerrain } from "@city-council/sim";
import { CANOPY_TREES, VISUAL_FEATURES, featureOn } from "../src/render/config";
import { broadleafSpecies, canopyLevel } from "../src/render/decor-meshes";
import { TREE_ATTRIBUTE, TREE_LEVELS, TREE_SPECIES, buildTreeModel, coverageMips, mulberry32, tileMetres } from "../src/render/trees";

const triangles = (g: { index: { count: number } | null }) => (g.index?.count ?? 0) / 3;

describe("the tree model", () => {
  it("is drawn at Balanced and High, and Low keeps the low-poly trees", () => {
    expect(VISUAL_FEATURES.canopyTrees).toBe("balanced");
    expect(featureOn("canopyTrees", "low", "webgl2")).toBe(false);
    expect(featureOn("canopyTrees", "balanced", "webgl2")).toBe(true);
  });

  it("has a few species, broadleaf and conifer", () => {
    expect(TREE_SPECIES).toEqual(["plane", "locust", "elm", "spruce"]);
  });

  for (const species of TREE_SPECIES) {
    it(`grows the ${species} the same every time, at ${TREE_LEVELS} levels of detail, each cheaper than the last`, () => {
      const a = buildTreeModel(species);
      const b = buildTreeModel(species);
      expect(a.levels).toHaveLength(TREE_LEVELS);
      expect(Array.from(a.levels[0]?.getAttribute("position").array ?? [])).toEqual(Array.from(b.levels[0]?.getAttribute("position").array ?? []));
      const tris = a.levels.map(triangles);
      for (let l = 1; l < tris.length; l++) expect(tris[l]).toBeLessThan(tris[l - 1] ?? 0);
      // The far level is about what a low-poly tree costs, since a forest draws thousands of them.
      expect(tris[TREE_LEVELS - 1]).toBeLessThanOrEqual(50);
      // Only the chunks nearest the camera draw the first level; the spruce's twenty-two whorls of limbs make it the dearest.
      expect(tris[0]).toBeLessThanOrEqual(1300);
      // A mature tree, which the decoration scales to the height it places.
      expect(a.height).toBeGreaterThan(8);
      expect(a.height).toBeLessThan(20);
    });
  }

  it("marks leaves and bark apart, and gives each leaf card a uv inside one tile of the atlas", () => {
    const model = buildTreeModel("elm");
    for (const g of model.levels) {
      const tree = g.getAttribute(TREE_ATTRIBUTE);
      const uv = g.getAttribute("uv");
      let leaves = 0;
      let bark = 0;
      for (let v = 0; v < tree.count; v++) {
        const leaf = tree.getX(v);
        expect(leaf === 0 || leaf === 1).toBe(true);
        // Crown occlusion, from deep inside to the shell.
        expect(tree.getY(v)).toBeGreaterThan(0);
        expect(tree.getY(v)).toBeLessThanOrEqual(1);
        if (leaf === 1) {
          leaves++;
          expect(uv.getX(v)).toBeGreaterThanOrEqual(0);
          expect(uv.getX(v)).toBeLessThanOrEqual(1);
          expect(uv.getY(v)).toBeGreaterThanOrEqual(0);
          expect(uv.getY(v)).toBeLessThanOrEqual(1);
        } else bark++;
      }
      expect(leaves).toBeGreaterThan(0);
      expect(bark).toBeGreaterThan(0);
    }
  });

  it("fits every spray to a tile a metre or so across", () => {
    const metres = tileMetres();
    expect(metres).toHaveLength(6);
    for (const m of metres) {
      expect(m).toBeGreaterThan(0.3);
      expect(m).toBeLessThan(6);
    }
  });
});

describe("the leaf atlas's mip chain", () => {
  it("keeps each tile's share of texels over the alpha-test cutoff as the levels shrink", () => {
    // 4 x 2 tiles of 64 pixels, each covered by a dither of its own density, as fine leaves are.
    const w = 256;
    const h = 128;
    const data = new Uint8Array(w * h * 4);
    const rng = mulberry32(7);
    const density = [0.2, 0.35, 0.5, 0.65, 0.3, 0.45, 0, 0];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const tile = Math.floor(y / 64) * 4 + Math.floor(x / 64);
        data[(y * w + x) * 4 + 3] = rng() < (density[tile] ?? 0) ? 255 : 0;
      }
    }
    const levels = coverageMips(data, w, h);
    expect(levels.at(-1)).toMatchObject({ width: 1, height: 1 });
    // Without the rescale a dither of under a half averages below the cutoff and vanishes by the second level.
    const level = levels[3];
    if (!level) throw new Error("no level 3");
    const tw = level.width / 4;
    const th = level.height / 2;
    for (let tile = 0; tile < 6; tile++) {
      const tx = tile % 4;
      const ty = Math.floor(tile / 4);
      let over = 0;
      for (let y = ty * th; y < (ty + 1) * th; y++) for (let x = tx * tw; x < (tx + 1) * tw; x++) if ((level.data[(y * level.width + x) * 4 + 3] ?? 0) >= 128) over++;
      // Ties at the cutoff make it coarse on a tile of 64 texels, but the tile neither vanishes nor fills.
      expect(Math.abs(over / (tw * th) - (density[tile] ?? 0)), `tile ${tile}`).toBeLessThan(0.2);
      expect(over, `tile ${tile}`).toBeGreaterThan(0);
    }
  });
});

describe("the forest's trees", () => {
  const terrain = generateTerrain(2026);

  it("are each broadleaf species by its weight, the same for every player", () => {
    const counts: Record<string, number> = {};
    for (let k = 0; k < 4000; k++) {
      const x = 1000 + (k % 80) * 13.7;
      const z = 2000 + Math.floor(k / 80) * 14.3;
      const s = broadleafSpecies(terrain.seed, x, z);
      expect(broadleafSpecies(terrain.seed, x, z)).toBe(s);
      counts[s] = (counts[s] ?? 0) + 1;
    }
    const weights = CANOPY_TREES.forestBroadleaf;
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    for (const [species, w] of Object.entries(weights)) expect((counts[species] ?? 0) / 4000).toBeCloseTo(w / total, 1);
  });

  it("draw a chunk at a level by its distance, and hold the level near a line", () => {
    const [near, mid] = CANOPY_TREES.levels;
    expect(canopyLevel(50, 2)).toBe(0);
    expect(canopyLevel(near + 200, 0)).toBe(1);
    expect(canopyLevel(mid + 500, 0)).toBe(2);
    // Just past a line, a chunk keeps the nearer level it has, and just inside it the further one.
    expect(canopyLevel(near + 1, 0)).toBe(0);
    expect(canopyLevel(near - 1, 1)).toBe(1);
    expect(canopyLevel(mid + 1, 1)).toBe(1);
    expect(canopyLevel(mid - 1, 2)).toBe(2);
    // Two levels at once: the band is round the line next to the level it has, not the far one.
    expect(canopyLevel(near - 10, 2)).toBe(0);
    expect(canopyLevel(mid + 10, 0)).toBe(2);
    // A chunk just built takes the level its distance says, with no band.
    expect(canopyLevel(near - 1, null)).toBe(0);
    expect(canopyLevel(near + 1, null)).toBe(1);
  });
});
