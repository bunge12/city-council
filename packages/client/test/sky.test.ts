import { describe, expect, it } from "vitest";
import { float } from "three/tsl";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { HAZE, LIGHTING, SKY, VISUAL_FEATURES } from "../src/render/config";
import { gradientColour, hazeAmount, hazeLess, horizonColour, skyColours, skyRadiance, toOutput, towardSun, type Rgb, type Vec3 } from "../src/render/sky";

const SUN = LIGHTING.sun.direction;
const luma = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** How blue a colour is against red. */
const blueness = (c: Rgb) => c[2] / Math.max(c[0], 1e-9);
/** Turns `v` by `angle` radians about the vertical. */
const turn = (v: Vec3, angle: number): Vec3 => [v[0] * Math.cos(angle) - v[2] * Math.sin(angle), v[1], v[0] * Math.sin(angle) + v[2] * Math.cos(angle)];
/** A direction `elevation` degrees up, at `azimuth` radians round from +x toward +z. */
const at = (elevation: number, azimuth: number): Vec3 => {
  const e = (elevation * Math.PI) / 180;
  return [Math.cos(e) * Math.cos(azimuth), Math.sin(e), Math.cos(e) * Math.sin(azimuth)];
};
const sunAzimuth = Math.atan2(SUN[2], SUN[0]);

describe("the sky's colours from the sun's direction", () => {
  const colours = skyColours(SUN);

  it("is blue overhead, and paler and brighter at the horizon", () => {
    const z = colours.zenith;
    expect(z[2]).toBeGreaterThan(z[1]);
    expect(z[1]).toBeGreaterThan(z[0]);
    for (const h of [colours.away, colours.toward]) {
      expect(luma(h)).toBeGreaterThan(luma(z));
      expect(blueness(h)).toBeLessThan(blueness(z));
    }
  });

  it("is brighter and whiter at the horizon toward the sun than away from it", () => {
    expect(luma(colours.toward)).toBeGreaterThan(luma(colours.away) * 1.5);
    expect(blueness(colours.toward)).toBeLessThan(blueness(colours.away));
  });

  it("stays in the output's range everywhere above the horizon, short of the sun's own disc", () => {
    for (let elevation = 0; elevation <= 90; elevation += 5) {
      for (let k = 0; k < 24; k++) {
        const c = toOutput(skyRadiance(at(elevation, (k / 24) * 2 * Math.PI), SUN));
        for (const v of c) {
          expect(v).toBeGreaterThan(0);
          expect(v).toBeLessThan(1);
        }
      }
    }
  });

  it("turns with the sun about the vertical", () => {
    const turned = turn(SUN, 1.1);
    for (const dir of [at(0, 0.3), at(20, 2), at(60, 4)]) {
      const a = skyRadiance(dir, SUN);
      const b = skyRadiance(turn(dir, 1.1), turned);
      for (let i = 0; i < 3; i++) expect(b[i]).toBeCloseTo(a[i] ?? 0, 9);
    }
    const c = skyColours(turned);
    for (let i = 0; i < 3; i++) expect(c.away[i]).toBeCloseTo(colours.away[i] ?? 0, 9);
  });

  it("warms toward a lower sun", () => {
    const low = skyColours(at(12, sunAzimuth));
    expect(blueness(low.toward)).toBeLessThan(blueness(colours.toward));
  });

  it("is darker overhead with a lower sun", () => {
    expect(luma(skyColours(at(12, sunAzimuth)).zenith)).toBeLessThan(luma(colours.zenith));
  });

  it("matches the model's horizon side on to the sun, between its colours toward and away", () => {
    const side = toOutput(skyRadiance(at(0, sunAzimuth + Math.PI / 2), SUN));
    const drawn = horizonColour(at(0, sunAzimuth + Math.PI / 2), SUN, colours);
    for (let i = 0; i < 3; i++) expect(Math.abs((drawn[i] ?? 0) - (side[i] ?? 0))).toBeLessThan(0.04);
  });

  it("goes by how far the view turns to the sun, at the horizon", () => {
    expect(towardSun(at(0, sunAzimuth), SUN)).toBeCloseTo(1, 9);
    expect(towardSun(at(0, sunAzimuth + Math.PI), SUN)).toBeCloseTo(0, 9);
    expect(towardSun(at(0, sunAzimuth + Math.PI / 2), SUN)).toBeCloseTo(0.5 ** SKY.towardPower, 9);
    // Up and down from a heading leave it where it was.
    expect(towardSun(at(40, sunAzimuth + 1), SUN)).toBeCloseTo(towardSun(at(0, sunAzimuth + 1), SUN), 9);
    // Facing straight away, rounding cannot take it below 0, whose power would be NaN.
    for (const d of [1e-7, 0, -1e-7]) expect(towardSun(at(0, sunAzimuth + Math.PI + d), SUN)).toBeGreaterThanOrEqual(0);
  });

  it("makes Low's gradient from the horizon's colour up to the zenith's", () => {
    for (const azimuth of [0, 1.5, 3, 4.5]) {
      const horizon = horizonColour(at(0, azimuth), SUN, colours);
      const g0 = gradientColour(at(0, azimuth), SUN, colours);
      const g90 = gradientColour([0, 1, 0], SUN, colours);
      for (let i = 0; i < 3; i++) {
        expect(g0[i]).toBeCloseTo(horizon[i] ?? 0, 9);
        expect(g90[i]).toBeCloseTo(colours.zenith[i] ?? 0, 9);
      }
      // Bluer the higher it looks, up to the middle stop.
      let last = blueness(g0);
      for (const elevation of [5, 10, 15, 20]) {
        const b = blueness(gradientColour(at(elevation, azimuth), SUN, colours));
        expect(b).toBeGreaterThan(last);
        last = b;
      }
    }
  });

  it("is the model's own colour at its stops, facing the sun and facing away", () => {
    for (const [turned, high] of [
      [0, colours.highToward],
      [Math.PI, colours.highAway],
    ] as const) {
      const dir = at(SKY.high.elevation, sunAzimuth + turned);
      const model = toOutput(skyRadiance(dir, SUN));
      const drawn = gradientColour(dir, SUN, colours);
      for (let i = 0; i < 3; i++) {
        expect(drawn[i]).toBeCloseTo(model[i] ?? 0, 9);
        expect(high[i]).toBeCloseTo(model[i] ?? 0, 9);
      }
    }
  });

  it("follows the model's sky between its stops, by brightness", () => {
    for (const turned of [Math.PI, Math.PI / 2, Math.PI / 4]) {
      const azimuth = sunAzimuth + turned;
      for (const elevation of [5, 10, 15, 30]) {
        const model = luma(toOutput(skyRadiance(at(elevation, azimuth), SUN)));
        expect(Math.abs(luma(gradientColour(at(elevation, azimuth), SUN, colours)) - model), `${elevation}° up, ${turned.toFixed(2)} from the sun`).toBeLessThan(0.1);
      }
    }
  });

  it("is linear in the light without the shoulder, as the slice's tone-mapped frame takes it", () => {
    const light = skyRadiance([0, 1, 0], SUN);
    const out = toOutput(light, { exposure: 0.5, shoulder: false });
    for (let i = 0; i < 3; i++) expect(out[i]).toBeCloseTo((light[i] ?? 0) * 0.5, 12);
  });
});

describe("the haze at distances and heights", () => {
  it("is clear within its start distance", () => {
    expect(hazeAmount(0, 50, 20)).toBe(0);
    expect(hazeAmount(HAZE.start, 50, 20)).toBe(0);
  });

  it("is faint across the street band", () => {
    expect(hazeAmount(HAZE.start + 100, 30, 20)).toBeLessThan(0.001);
    expect(hazeAmount(1000, 300, 20)).toBeLessThan(0.02);
  });

  it("thickens with distance along the ground", () => {
    let last = 0;
    for (const d of [1000, 2000, 4000, 6000, 10_000, 15_000]) {
      const h = hazeAmount(d, 100, 20);
      expect(h).toBeGreaterThan(last);
      last = h;
    }
    expect(hazeAmount(6000, 100, 20)).toBeGreaterThan(0.4);
    expect(hazeAmount(30_000, 100, 20)).toBeGreaterThan(0.99);
  });

  it("thins with height: from a higher camera, and over higher ground", () => {
    expect(hazeAmount(5000, 2000, 20)).toBeLessThan(hazeAmount(5000, 100, 20));
    expect(hazeAmount(5000, 100, 400)).toBeLessThan(hazeAmount(5000, 100, 20));
    // A view between two heights takes the same haze from either end.
    expect(hazeAmount(5000, 1500, 100)).toBeCloseTo(hazeAmount(5000, 100, 1500), 12);
  });

  it("reaches over the far city from the district and city bands", () => {
    expect(hazeAmount(3000, 650, 20)).toBeGreaterThan(0.05);
    expect(hazeAmount(12_000, 8000, 20)).toBeGreaterThan(0.02);
    expect(hazeAmount(12_000, 8000, 20)).toBeLessThan(0.5);
  });

  it("treats ground below sea level as at it", () => {
    expect(hazeAmount(5000, 100, -30)).toBe(hazeAmount(5000, 100, 0));
  });

  it("takes an overlay's share on its materials", () => {
    const plain = new MeshBasicNodeMaterial();
    const overlay = new MeshBasicNodeMaterial();
    hazeLess(overlay);
    expect(plain.userData["hazeShare"]).toBeUndefined();
    expect(overlay.userData["hazeShare"]).toBeDefined();
    expect(HAZE.overlayShare).toBeGreaterThan(0);
    expect(HAZE.overlayShare).toBeLessThan(1);
  });

  it("builds an overlay's shader apart from a plain material's, since three leaves userData out of its key", () => {
    const plain = new MeshBasicNodeMaterial();
    const overlay = new MeshBasicNodeMaterial();
    const covered = new MeshBasicNodeMaterial();
    hazeLess(overlay);
    hazeLess(covered, float(0.5));
    const keys = [plain, overlay, covered].map((m) => m.customProgramCacheKey());
    expect(new Set(keys).size).toBe(3);
    expect(keys[1]?.startsWith(keys[0] ?? "-")).toBe(true);
  });
});

describe("the sky's and the haze's presets", () => {
  it("draws the gradient and the haze at Low, and the atmospheric sky from Balanced", () => {
    expect(VISUAL_FEATURES.skyGradient).toBe("low");
    expect(VISUAL_FEATURES.haze).toBe("low");
    expect(VISUAL_FEATURES.atmosphericSky).toBe("balanced");
  });
});
