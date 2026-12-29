// M5.5-08: the ground's cover. The rule that weighs sand, scrub and rock is
// the code the shader is built from (ground-cover.ts runs it over nodes
// there and over numbers here). The order the shader lays them over the
// meadow is written again in `coverShares`, which these read.
import { describe, expect, it } from "vitest";
import { Group, InstancedMesh, Vector3 } from "three/webgpu";
import { generateTerrain } from "@city-council/sim";
import { CHUNK_SIZE, GROUND_COVER, VISUAL_FEATURES, featureOn } from "../src/render/config";
import { NUMBER_OPS, coverAt, coverShares, coverTones, coverWeights, groundCover, setGroundCover, shoreDistances, shoreTexture } from "../src/render/ground-cover";
import { createDecorLayer } from "../src/render/decor-meshes";

/** The up part of the normal of ground `degrees` steep. */
const up = (degrees: number) => Math.cos((degrees * Math.PI) / 180);
const shares = (above: number, slope: number, shore: number, jitter = 0) => coverShares(coverWeights(NUMBER_OPS, above, up(slope), shore, jitter));

describe("the ground's cover", () => {
  it("is drawn at Balanced and High, on both backends, and not at Low", () => {
    expect(VISUAL_FEATURES.groundCover).toBe("balanced");
    expect(featureOn("groundCover", "low", "webgpu")).toBe(false);
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(featureOn("groundCover", "balanced", backend)).toBe(true);
      expect(featureOn("groundCover", "high", backend)).toBe(true);
    }
  });

  it("blends wet sand into the dry beach before the lowland tint fades", () => {
    const { wetSandTop, lowlandTop } = GROUND_COVER.tones;
    expect(coverTones(NUMBER_OPS, 0)).toEqual({ wet: 1, lowland: 1, dry: 0 });
    expect(coverTones(NUMBER_OPS, wetSandTop / 2).wet).toBeCloseTo(0.5);
    expect(coverTones(NUMBER_OPS, wetSandTop).wet).toBe(0);
    expect(coverTones(NUMBER_OPS, wetSandTop).lowland).toBeGreaterThan(0.9);
    expect(coverTones(NUMBER_OPS, lowlandTop).lowland).toBe(0);
  });

  it("dries exposed scrub gradually with elevation and keeps every blend bounded", () => {
    const { dryFrom, dryTo } = GROUND_COVER.tones;
    expect(coverTones(NUMBER_OPS, dryFrom).dry).toBe(0);
    expect(coverTones(NUMBER_OPS, (dryFrom + dryTo) / 2).dry).toBeCloseTo(0.5);
    expect(coverTones(NUMBER_OPS, dryTo).dry).toBe(1);
    expect(coverTones(NUMBER_OPS, -5)).toEqual({ wet: 1, lowland: 1, dry: 0 });
    expect(coverTones(NUMBER_OPS, 425)).toEqual({ wet: 0, lowland: 0, dry: 1 });
  });

  it("is meadow on flat ground away from the water", () => {
    expect(coverAt(20, up(0), 500)).toBe("meadow");
    expect(coverAt(120, up(5), 500)).toBe("meadow");
    expect(shares(20, 0, 500).meadow).toBe(1);
  });

  it("is sand on low ground by the shore", () => {
    expect(coverAt(0.5, up(2), 0)).toBe("sand");
    expect(coverAt(1.5, up(4), 12)).toBe("sand");
    expect(shares(1, 0, 0).sand).toBe(1);
  });

  it("is not sand where low ground lies far from the water, or high ground stands at it", () => {
    // A low plain inland: the height alone would have made it beach.
    expect(coverAt(1, up(0), GROUND_COVER.shoreReach)).toBe("meadow");
    // A bluff over the water, flat on top.
    expect(coverAt(12, up(0), 5)).toBe("meadow");
  });

  it("is scrub on gentle slopes and rock on steep ones", () => {
    expect(coverAt(40, up(18), 500)).toBe("scrub");
    expect(coverAt(40, up(25), 500)).toBe("scrub");
    expect(coverAt(40, up(40), 500)).toBe("rock");
    expect(coverAt(300, up(60), 500)).toBe("rock");
  });

  it("is rock on a cliff at the shore, not sand", () => {
    expect(coverAt(1, up(45), 0)).toBe("rock");
  });

  it("blends at every edge: a small step in slope or in distance moves the colour a little", () => {
    const step = (a: Record<string, number>, b: Record<string, number>) => Math.max(...Object.keys(a).map((k) => Math.abs((a[k] ?? 0) - (b[k] ?? 0))));
    let last = shares(10, 0, 500);
    for (let deg = 0.25; deg <= 60; deg += 0.25) {
      const now = shares(10, deg, 500);
      expect(step(last, now), `slope ${deg}`).toBeLessThan(0.1);
      last = now;
    }
    last = shares(1, 0, 0);
    for (let m = 0.5; m <= 64; m += 0.5) {
      const now = shares(1, 0, m);
      expect(step(last, now), `${m} m from the water`).toBeLessThan(0.1);
      last = now;
    }
    // Each edge is a blend and not a line: somewhere both covers show.
    expect(Math.min(shares(10, 15, 500).scrub, shares(10, 15, 500).meadow)).toBeGreaterThan(0.1);
    expect(Math.min(shares(1, 0, 28).sand, shares(1, 0, 28).meadow)).toBeGreaterThan(0.1);
  });

  it("gives shares from 0 to 1 that sum to 1", () => {
    for (const above of [0, 2, 5, 30, 200])
      for (const slope of [0, 10, 20, 30, 45, 70])
        for (const shore of [0, 10, 30, 64])
          for (const jitter of [-1, 0, 1]) {
            const s = shares(above, slope, shore, jitter);
            const values = Object.values(s);
            for (const v of values) {
              expect(v).toBeGreaterThanOrEqual(-1e-12);
              expect(v).toBeLessThanOrEqual(1 + 1e-12);
            }
            expect(values.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
          }
  });

  it("lets the noise move an edge either way, by the jitter's reach", () => {
    // On the sand's middle line, the noise tips it toward sand or toward meadow.
    const middle = (GROUND_COVER.sand.from + GROUND_COVER.sand.to) / 2;
    expect(shares(1, 0, middle, -1).sand).toBeGreaterThan(shares(1, 0, middle, 0).sand);
    expect(shares(1, 0, middle, 1).sand).toBeLessThan(shares(1, 0, middle, 0).sand);
    // With no jitter the rule is the noise-free one.
    expect(shares(40, 18, 500, 0)).toEqual(shares(40, 18, 500));
  });

  it("is switched on and off through one setting", () => {
    setGroundCover(true);
    expect(groundCover()).toBe(true);
    setGroundCover(false);
    expect(groundCover()).toBe(false);
  });
});

describe("the distance to the water", () => {
  const terrain = generateTerrain(2026);
  const n = terrain.samples;
  const d = shoreDistances(terrain);
  const wet = (k: number) => (terrain.heights[k] ?? 0) <= terrain.waterLevel;

  it("is 0 on the water and at least a sample's spacing on land, and no more than its reach", () => {
    let water = 0;
    let land = 0;
    for (let k = 0; k < n * n; k++) {
      const v = d[k] ?? -1;
      if (wet(k)) {
        expect(v).toBe(0);
        water++;
      } else {
        expect(v).toBeGreaterThanOrEqual(terrain.spacing);
        expect(v).toBeLessThanOrEqual(GROUND_COVER.shoreReach);
        land++;
      }
    }
    expect(Math.min(water, land)).toBeGreaterThan(0);
  });

  it("is within a tenth of the straight-line distance to the nearest water sample", () => {
    const reach = Math.ceil(GROUND_COVER.shoreReach / terrain.spacing) + 1;
    let checked = 0;
    for (let j = 0; j < n; j += 7) {
      for (let i = 0; i < n; i += 7) {
        const k = j * n + i;
        if (wet(k)) continue;
        let best = Infinity;
        for (let dj = -reach; dj <= reach; dj++) {
          for (let di = -reach; di <= reach; di++) {
            const x = i + di;
            const y = j + dj;
            if (x < 0 || y < 0 || x >= n || y >= n || !wet(y * n + x)) continue;
            best = Math.min(best, Math.hypot(di, dj) * terrain.spacing);
          }
        }
        const want = Math.min(GROUND_COVER.shoreReach, best);
        expect(Math.abs((d[k] ?? 0) - want), `sample ${i}, ${j}`).toBeLessThanOrEqual(want * 0.1 + 1e-6);
        if (want < GROUND_COVER.shoreReach) checked++;
      }
    }
    // The fixture seed has a coast, so near-shore samples were checked.
    expect(checked).toBeGreaterThan(20);
  });

  it("goes to the shader as a texture with a texel per sample, 255 at the reach", () => {
    const t = shoreTexture(terrain);
    expect(t.image.width).toBe(n);
    expect(t.image.height).toBe(n);
    const data = t.image.data as Uint8Array;
    for (let k = 0; k < n * n; k += 97) expect(data[k]).toBe(Math.round(((d[k] ?? 0) / GROUND_COVER.shoreReach) * 255));
    t.dispose();
  });
});

describe("the grass tufts", () => {
  it("take the meadow's greens with the cover, and Low's without it", () => {
    const terrain = generateTerrain(2026);
    const tints = (cover: boolean) => {
      const parent = new Group();
      const layer = createDecorLayer(terrain, parent, () => null, { canopy: false, cover, yard: false, street: false, dense: false });
      // The middle of the map, which has open ground.
      const mid = (terrain.samples * terrain.spacing) / 2;
      const eye = new Vector3(Math.floor(mid / CHUNK_SIZE) * CHUNK_SIZE + CHUNK_SIZE / 2, terrain.waterLevel + 100, Math.floor(mid / CHUNK_SIZE) * CHUNK_SIZE + CHUNK_SIZE / 2);
      layer.update(eye, Infinity);
      const seen: number[] = [];
      parent.traverse((o) => {
        if (o instanceof InstancedMesh && o.name === "grass" && o.instanceColor && seen.length === 0) seen.push(...Array.from(o.instanceColor.array.slice(0, 3)));
      });
      layer.dispose();
      return seen;
    };
    const meadow = tints(true);
    const low = tints(false);
    expect(meadow).toHaveLength(3);
    expect(low).toHaveLength(3);
    // The same tuft, picked between other greens.
    expect(meadow).not.toEqual(low);
  });
});
