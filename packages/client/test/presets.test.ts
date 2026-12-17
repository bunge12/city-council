import { describe, expect, it } from "vitest";
import { BENCHMARK_BASE, BENCHMARK_PIPELINE_RATIO, DEFAULT_PRESET, PRESETS, PRESET_BENCHMARK, SHADOWS, scaledThresholds, VISUAL_FEATURES, featureOn, featureState, type FeatureEntry } from "../src/render/config";
import { shadowFocus, snapToTexels } from "../src/render/lighting";
import {
  PRESET_STORAGE_KEY,
  choosePreset,
  framePixelRatio,
  lightingFor,
  loadPreset,
  presetForBenchmark,
  presetFromAddress,
  savePreset,
  type StoredPreset,
} from "../src/render/presets";
import { featureList, graphicsReadout } from "../src/ui/DebugPanel";

/** A Storage stand-in over a Map. */
function memoryStorage(): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

describe("the feature list", () => {
  it("names a real preset for every feature", () => {
    for (const [feature, entry] of Object.entries(VISUAL_FEATURES) as [string, FeatureEntry][]) expect(PRESETS, feature).toContain(typeof entry === "string" ? entry : entry.preset);
  });

  it("turns a feature on at its preset and every later one, on either backend", () => {
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(featureOn("sunShadows", "low", backend)).toBe(false);
      expect(featureOn("sunShadows", "balanced", backend)).toBe(true);
      expect(featureOn("sunShadows", "high", backend)).toBe(true);
      expect(featureOn("longShadows", "balanced", backend)).toBe(false);
      expect(featureOn("longShadows", "high", backend)).toBe(true);
      expect(featureOn("trees", "low", backend)).toBe(true);
    }
  });

  it("puts nothing that costs a shader in Low", () => {
    expect(featureOn("sunShadows", "low", "webgpu")).toBe(false);
    expect(featureOn("skyLight", "low", "webgpu")).toBe(false);
    expect(featureOn("physicalMaterials", "low", "webgpu")).toBe(false);
  });

  it("keeps a feature that needs WebGPU off on WebGL 2 at every preset, and says which reason comes first (M5.5-01)", () => {
    const needsWebGPU: FeatureEntry = { preset: "high", webgpu: true };
    expect(featureState(needsWebGPU, "high", "webgpu")).toBe("on");
    expect(featureState(needsWebGPU, "high", "webgl2")).toBe("offOnWebGL2");
    // Below its preset it is off for that reason first, on either backend.
    expect(featureState(needsWebGPU, "balanced", "webgpu")).toBe("offAtPreset");
    expect(featureState(needsWebGPU, "balanced", "webgl2")).toBe("offAtPreset");
    const atLow: FeatureEntry = { preset: "low", webgpu: true };
    for (const preset of PRESETS) {
      expect(featureState(atLow, preset, "webgpu")).toBe("on");
      expect(featureState(atLow, preset, "webgl2")).toBe("offOnWebGL2");
    }
    // A plain entry does not care about the backend.
    expect(featureState("balanced", "balanced", "webgl2")).toBe("on");
    expect(featureState("balanced", "low", "webgl2")).toBe("offAtPreset");
  });
});

describe("the debug panel's feature list (M5.5-01)", () => {
  it("lists every feature once, in the order of VISUAL_FEATURES", () => {
    expect(featureList("high", "webgpu").map((l) => l.feature)).toEqual(Object.keys(VISUAL_FEATURES));
  });

  it("says each is on, off at this preset, or off on WebGL 2", () => {
    const low = featureList("low", "webgl2");
    expect(low.find((l) => l.feature === "terrain")).toEqual({ feature: "terrain", state: "on", text: "terrain: on" });
    expect(low.find((l) => l.feature === "sunShadows")).toEqual({ feature: "sunShadows", state: "offAtPreset", text: "sunShadows: off at Low" });
    expect(featureList("balanced", "webgpu").find((l) => l.feature === "longShadows")?.text).toBe("longShadows: off at Balanced");
    expect(featureList("high", "webgl2").every((l) => l.state === featureState(VISUAL_FEATURES[l.feature], "high", "webgl2"))).toBe(true);
    // At High on WebGPU everything is on.
    expect(featureList("high", "webgpu").every((l) => l.state === "on")).toBe(true);
  });
});

describe("lighting per preset", () => {
  it("gives Low flat light, Lambert materials and no shadows", () => {
    expect(lightingFor("low", "webgpu")).toEqual({ preset: "low", skyLight: false, physical: false, shadows: null });
  });

  it("gives Balanced the sky's light, physically based materials and shadows near the camera, on both backends (M5.5-05)", () => {
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(lightingFor("balanced", backend)).toEqual({ preset: "balanced", skyLight: true, physical: true, shadows: SHADOWS.cascades.balanced.map((c) => ({ ...c })) });
      expect(lightingFor("high", backend)).toMatchObject({ skyLight: true, physical: true });
    }
  });

  it("gives Balanced two shadow cascades and High three, reaching further (M5.5-05)", () => {
    const balanced = lightingFor("balanced", "webgpu").shadows ?? [];
    const high = lightingFor("high", "webgpu").shadows ?? [];
    expect(balanced).toHaveLength(2);
    expect(high).toHaveLength(3);
    expect(high.at(-1)?.range ?? 0).toBeGreaterThan(balanced.at(-1)?.range ?? Infinity);
  });
});

describe("which preset the page uses", () => {
  const kept: StoredPreset = { preset: "high", source: "benchmark", benchmarkMs: 3.1, benchmarkBackend: "WebGPU" };

  it("reads ?preset= and ignores names that are not presets", () => {
    expect(presetFromAddress("?preset=low")).toBe("low");
    expect(presetFromAddress("?webgl&preset=balanced")).toBe("balanced");
    expect(presetFromAddress("?preset=high")).toBe("high");
    expect(presetFromAddress("?preset=ultra")).toBeNull();
    expect(presetFromAddress("")).toBeNull();
  });

  it("lets the address win and skip the benchmark", () => {
    expect(choosePreset("?preset=low", kept)).toMatchObject({ preset: "low", source: "address", runBenchmark: false });
    expect(choosePreset("?preset=low", null)).toMatchObject({ preset: "low", source: "address", runBenchmark: false });
  });

  it("uses the kept preset on a second visit, without the benchmark", () => {
    expect(choosePreset("", kept)).toMatchObject({ preset: "high", source: "benchmark", runBenchmark: false });
    expect(choosePreset("", { ...kept, source: "player", preset: "low" })).toMatchObject({ preset: "low", source: "player", runBenchmark: false });
  });

  it("runs the benchmark on a first visit, starting from the default", () => {
    expect(choosePreset("", null)).toMatchObject({ preset: DEFAULT_PRESET, runBenchmark: true });
  });
});

describe("the benchmark's rule", () => {
  it("picks by milliseconds per draw", () => {
    expect(presetForBenchmark(PRESET_BENCHMARK.lowAbove + 0.1)).toBe("low");
    expect(presetForBenchmark(PRESET_BENCHMARK.lowAbove)).toBe("balanced");
    expect(presetForBenchmark(PRESET_BENCHMARK.highBelow)).toBe("balanced");
    expect(presetForBenchmark(PRESET_BENCHMARK.highBelow - 0.1)).toBe("high");
  });

  it("picks Low when the benchmark could not measure", () => {
    expect(presetForBenchmark(Infinity)).toBe("low");
    expect(presetForBenchmark(NaN)).toBe("low");
  });

  it("has thresholds in order", () => {
    expect(PRESET_BENCHMARK.highBelow).toBeLessThan(PRESET_BENCHMARK.lowAbove);
  });
});

describe("the benchmark's thresholds, scaled for the render pipeline (M5.5-04)", () => {
  it("scales both thresholds by the ratio", () => {
    expect(scaledThresholds({ lowAbove: 12, highBelow: 4 }, 1.2)).toEqual({ lowAbove: 12 * 1.2, highBelow: 4 * 1.2 });
    expect(scaledThresholds({ lowAbove: 12, highBelow: 4 }, 1)).toEqual({ lowAbove: 12, highBelow: 4 });
  });

  it("are the base thresholds times the measured ratio: 14.4 and 4.8 ms", () => {
    expect(BENCHMARK_PIPELINE_RATIO).toBeGreaterThan(1);
    expect(PRESET_BENCHMARK.lowAbove).toBeCloseTo(BENCHMARK_BASE.lowAbove * BENCHMARK_PIPELINE_RATIO, 10);
    expect(PRESET_BENCHMARK.highBelow).toBeCloseTo(BENCHMARK_BASE.highBelow * BENCHMARK_PIPELINE_RATIO, 10);
    expect(PRESET_BENCHMARK.lowAbove).toBeCloseTo(14.4, 10);
    expect(PRESET_BENCHMARK.highBelow).toBeCloseTo(4.8, 10);
  });

  it("give the old pick to a draw exactly the ratio slower (the assumption the scaling rests on)", () => {
    const before = (ms: number) => presetForBenchmark(ms, BENCHMARK_BASE);
    const after = (ms: number) => presetForBenchmark(ms * BENCHMARK_PIPELINE_RATIO);
    for (const ms of [1, 3.9, 4, 4.1, 8, 11.9, 12, 12.1, 30]) expect(after(ms)).toBe(before(ms));
  });
});

describe("keeping the preset in the browser", () => {
  it("round-trips through storage under one key", () => {
    const storage = memoryStorage();
    const value: StoredPreset = { preset: "balanced", source: "player", benchmarkMs: 5.5, benchmarkBackend: "WebGL 2" };
    expect(savePreset(storage, value)).toBe(true);
    expect([...storage.data.keys()]).toEqual([PRESET_STORAGE_KEY]);
    expect(loadPreset(storage)).toEqual(value);
  });

  it("reads missing, broken or unknown values as nothing kept", () => {
    const storage = memoryStorage();
    expect(loadPreset(storage)).toBeNull();
    storage.setItem(PRESET_STORAGE_KEY, "{not json");
    expect(loadPreset(storage)).toBeNull();
    storage.setItem(PRESET_STORAGE_KEY, JSON.stringify({ preset: "ultra", source: "player" }));
    expect(loadPreset(storage)).toBeNull();
    storage.setItem(PRESET_STORAGE_KEY, JSON.stringify({ preset: "low", source: "someone" }));
    expect(loadPreset(storage)).toBeNull();
    expect(loadPreset(null)).toBeNull();
  });

  it("survives a browser that refuses storage", () => {
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadPreset(refusing)).toBeNull();
    expect(savePreset(refusing, { preset: "low", source: "player", benchmarkMs: null, benchmarkBackend: null })).toBe(false);
  });
});

describe("the debug panel's readout", () => {
  const base = { wanted: "balanced", shown: "balanced", source: "benchmark", benchmark: { state: "done", ms: 6.25, backend: "WebGPU", thisVisit: true }, backend: "webgpu" } as const;

  it("says what the benchmark measured and when it ran", () => {
    expect(graphicsReadout(base)).toBe("Balanced (picked by the benchmark on this visit: 6.3 ms per draw on WebGPU)");
    expect(graphicsReadout({ ...base, benchmark: { ...base.benchmark, thisVisit: false } })).toBe(
      "Balanced (picked by the benchmark on an earlier visit: 6.3 ms per draw on WebGPU)",
    );
  });

  it("says when the address forced the preset", () => {
    expect(graphicsReadout({ ...base, wanted: "low", shown: "low", source: "address", benchmark: { state: "none", ms: null, backend: null, thisVisit: false } })).toBe(
      "Low (forced by ?preset= in the address, benchmark skipped)",
    );
  });

  it("says while a switch waits for its shaders", () => {
    expect(graphicsReadout({ ...base, wanted: "high", shown: "low", source: "player" })).toMatch(/^Low, switching to High \(chosen in settings/);
  });
});

describe("where the shadows centre", () => {
  const flat = () => 10;

  it("is the ground point the camera looks at", () => {
    const [x, y, z] = shadowFocus([0, 110, 0], [0, -Math.SQRT1_2, -Math.SQRT1_2], flat, 1000);
    expect(x).toBeCloseTo(0);
    expect(y).toBe(10);
    expect(z).toBeCloseTo(-100);
  });

  it("stays within the range of the camera when it looks at the horizon", () => {
    const [x, , z] = shadowFocus([0, 110, 0], [0.6, -0.01, 0.8], flat, 300);
    expect(Math.hypot(x, z)).toBeCloseTo(300);
  });

  it("follows hills along the view ray", () => {
    // A slope rising 0.5 m per metre from x = 0: the ray from 100 m up at 45 degrees meets it at x = 66.7.
    const slope = (x: number) => Math.max(0, x * 0.5);
    const [x, y] = shadowFocus([0, 100, 0], [Math.SQRT1_2, -Math.SQRT1_2, 0], slope, 1000);
    expect(x).toBeGreaterThan(60);
    expect(x).toBeLessThan(80);
    expect(y).toBeCloseTo(slope(x));
  });

  it("snaps to the shadow map's texel grid, moving less than a texel", () => {
    const sun = [0.55, 0.55, 0.3] as const;
    const texel = 0.3125;
    const p = [1234.5, 40, 987.25] as const;
    const a = snapToTexels(p, sun, texel);
    expect(Math.hypot(a[0] - p[0], a[1] - p[1], a[2] - p[2])).toBeLessThan(texel);
    // A point on the grid stays put.
    const again = snapToTexels(a, sun, texel);
    expect(Math.hypot(again[0] - a[0], again[1] - a[1], again[2] - a[2])).toBeLessThan(1e-6);
  });
});

describe("3D drawing buffer size", () => {
  it("keeps the display ratio below budget, up to the existing density limit", () => {
    for (const preset of PRESETS) {
      expect(framePixelRatio(preset, 1280, 720, 2)).toBe(1.5);
      expect(framePixelRatio(preset, 1280, 720, 1.25)).toBe(1.25);
      expect(framePixelRatio(preset, 1920, 1080, 1)).toBe(1);
    }
  });

  it("limits pixels at each preset, including on a native 4K display", () => {
    for (const [preset, limit] of [["low", 1920], ["balanced", 2560], ["high", 2880]] as const) {
      for (const width of [1920, 2560, 3840]) {
        for (const dpr of [1, 1.5]) {
          const height = width * 9 / 16;
          const ratio = framePixelRatio(preset, width, height, dpr);
          const expected = Math.min(width * dpr, limit);
          expect([Math.floor(width * ratio), Math.floor(height * ratio)]).toEqual([expected, expected * 9 / 16]);
        }
      }
    }
  });

  it("uses the same area budget in portrait and ultrawide windows", () => {
    const ratio = framePixelRatio("low", 3440, 1440, 1);
    expect(ratio).toBe(framePixelRatio("low", 1440, 3440, 1));
    expect(3440 * 1440 * ratio ** 2).toBeCloseTo(1920 * 1080);
  });
});
