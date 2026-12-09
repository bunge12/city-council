import { describe, expect, it } from "vitest";
import { generateTerrain } from "@city-council/sim";
import { VISUAL_FEATURES, WATER } from "../src/render/config";
import { mulberry32, waterDepths, waterLookFor, waveLevels } from "../src/render/water";

// The water (M5.5-06, #659): which water each preset draws, the depth it is tinted by, and the wave texture.

describe("the water's presets", () => {
  it("are in the feature list as the issue gives them", () => {
    expect(VISUAL_FEATURES.waterMaterial).toBe("balanced");
    expect(VISUAL_FEATURES.waves).toEqual({ preset: "high", webgpu: true });
    expect(VISUAL_FEATURES.reflections).toEqual({ preset: "high", webgpu: true });
  });

  it("keeps Low's flat water, ripples at Balanced, and waves at High on WebGPU only", () => {
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(waterLookFor("low", backend)).toBe("flat");
      expect(waterLookFor("balanced", backend)).toBe("ripple");
    }
    expect(waterLookFor("high", "webgpu")).toBe("waves");
    expect(waterLookFor("high", "webgl2")).toBe("ripple");
  });

  it("ripples less than it waves, and lets the bed show through only where it is shallow", () => {
    const rms = (layers: readonly (readonly number[])[]) => Math.hypot(...layers.map((l) => l[2] ?? 0));
    expect(rms(WATER.ripple.layers) * WATER.ripple.energy[1]).toBeLessThan(rms(WATER.waves.layers) * WATER.waves.energy[1]);
    expect(WATER.opacity.shore).toBeLessThan(WATER.opacity.deep);
    expect(WATER.clearTo).toBeLessThan(WATER.deepAt);
  });
});

describe("the water's depth", () => {
  it("is the water level less the ground, clamped, at every height sample", () => {
    const terrain = { samples: 2, heights: new Float32Array([10, 7, -100, 40]), waterLevel: 8 };
    expect([...waterDepths(terrain)]).toEqual([-2, 1, 64, -8]);
  });

  it("is deep in the middle of seed 2026's water and dry on its land", () => {
    const terrain = generateTerrain(2026);
    const depths = waterDepths(terrain);
    let wet = 0;
    for (let k = 0; k < depths.length; k++) {
      const under = (terrain.heights[k] ?? 0) <= terrain.waterLevel;
      expect((depths[k] ?? 0) >= 0, String(k)).toBe(under);
      if (under) wet++;
    }
    expect(wet / depths.length).toBeGreaterThan(0.05);
  });
});

describe("the wave texture", () => {
  const small = { ...WATER.texture, size: 32, peak: 3, cut: 10 };

  it("is the same every time from its seed", () => {
    expect(mulberry32(7)()).toBe(mulberry32(7)());
    const a = waveLevels(small);
    const b = waveLevels(small);
    expect(a.levels[0]).toEqual(b.levels[0]);
  });

  it("has slopes and heights of unit RMS, and its squared slope in the third channel", () => {
    const { levels } = waveLevels(small);
    const top = levels[0] ?? new Float32Array();
    let s2 = 0;
    let h2 = 0;
    for (let i = 0; i < top.length; i += 4) {
      const sx = top[i] ?? 0;
      const sy = top[i + 1] ?? 0;
      s2 += sx * sx + sy * sy;
      h2 += (top[i + 3] ?? 0) ** 2;
      expect(top[i + 2]).toBeCloseTo(sx * sx + sy * sy, 5);
    }
    const texels = top.length / 4;
    expect(s2 / texels).toBeCloseTo(1, 4);
    expect(h2 / texels).toBeCloseTo(1, 4);
  });

  it("averages each level from the one above, down to one texel, so the slopes too small to see become variance", () => {
    const { size, levels } = waveLevels(small);
    expect(levels.length).toBe(Math.log2(size) + 1);
    expect(levels.at(-1)?.length).toBe(4);
    for (let k = 1; k < levels.length; k++) {
      const level = levels[k] ?? new Float32Array();
      // Mean squared slope at least the squared mean slope: the variance is never negative.
      for (let i = 0; i < level.length; i += 4) expect((level[i + 2] ?? 0) + 1e-6).toBeGreaterThanOrEqual((level[i] ?? 0) ** 2 + (level[i + 1] ?? 0) ** 2);
    }
    // The whole tile's mean slope is nothing: the waves tile.
    const last = levels.at(-1) ?? new Float32Array();
    expect(Math.abs(last[0] ?? 1)).toBeLessThan(1e-4);
    expect(Math.abs(last[1] ?? 1)).toBeLessThan(1e-4);
  });
});
