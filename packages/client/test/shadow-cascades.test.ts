import { describe, expect, it } from "vitest";
import { DirectionalLight, Vector3, Vector4 } from "three/webgpu";
import { LIGHTING, SHADOWS } from "../src/render/config";
import { cascadeCentres, cascadeTexel, snapToTexels, type Vec3 } from "../src/render/lighting";
import { CascadeShadowNode, useCascades } from "../src/render/shadow-cascades";
import type { Cascade } from "../src/render/presets";

const PRESETS: readonly (readonly Cascade[])[] = [SHADOWS.cascades.balanced, SHADOWS.cascades.high];
const sun = LIGHTING.sun.direction;
const flat = () => 10;

/** `list[i]`, which the test knows is there. */
function nth<T>(list: readonly T[], i: number): T {
  const v = list[i];
  if (v === undefined) throw new Error(`nothing at ${i}`);
  return v;
}

/** The sun's light-space axes across its view, as snapToTexels uses them. */
function lightAxes(): { right: Vector3; up: Vector3 } {
  const d = new Vector3(...sun).normalize();
  const right = new Vector3(0, 1, 0).cross(d).normalize();
  return { right, up: new Vector3().crossVectors(d, right) };
}

describe("the shadow cascades' ranges (M5.5-05)", () => {
  it("has two cascades at Balanced and three at High, as many as the shader is built for", () => {
    expect(SHADOWS.cascades.balanced).toHaveLength(2);
    expect(SHADOWS.cascades.high).toHaveLength(3);
    for (const cascades of PRESETS) expect(cascades.length).toBeLessThanOrEqual(SHADOWS.cascades.high.length);
  });

  it("grows each cascade wider than the one inside it, with texels no finer", () => {
    for (const cascades of PRESETS) {
      for (let i = 1; i < cascades.length; i++) {
        expect(nth(cascades, i).range).toBeGreaterThan(nth(cascades, i - 1).range);
        expect(cascadeTexel(nth(cascades, i))).toBeGreaterThan(cascadeTexel(nth(cascades, i - 1)));
      }
    }
  });

  it("uses whole powers of two for its maps, and a texel under a metre at the camera's feet", () => {
    for (const cascades of PRESETS) {
      for (const c of cascades) expect(Math.log2(c.mapSize) % 1).toBe(0);
      expect(cascadeTexel(nth(cascades, 0))).toBeLessThan(1);
    }
  });

  it("puts each cascade's square inside the next one's, from the camera's feet out, looking along the ground", () => {
    const eye: Vec3 = [0, 2, 0];
    const forward: Vec3 = [0, -0.05, -1];
    for (const cascades of PRESETS) {
      const centres = cascadeCentres(eye, forward, flat, cascades, sun);
      // Each square, seen from the sun, holds the camera and the next one in holds the whole of it.
      const { right, up } = lightAxes();
      const span = (i: number) => {
        const c = new Vector3(...nth(centres, i));
        const r = nth(cascades, i).range;
        return { u: [c.dot(right) - r, c.dot(right) + r], v: [c.dot(up) - r, c.dot(up) + r] };
      };
      const e = new Vector3(...eye);
      for (let i = 0; i < cascades.length; i++) {
        const s = span(i);
        expect(e.dot(right)).toBeGreaterThan(nth(s.u, 0));
        expect(e.dot(right)).toBeLessThan(nth(s.u, 1));
        expect(e.dot(up)).toBeGreaterThan(nth(s.v, 0));
        expect(e.dot(up)).toBeLessThan(nth(s.v, 1));
      }
    }
  });
});

describe("the shadow cascades' texel snap (M5.5-05)", () => {
  it("puts every cascade's centre on its own texel grid, however the camera pans", () => {
    const { right, up } = lightAxes();
    for (const cascades of PRESETS) {
      for (const dx of [0, 0.37, 1.9, 13.05]) {
        const centres = cascadeCentres([100 + dx, 40, 200 - dx * 0.5], [0.3, -0.5, -0.8], flat, cascades, sun);
        centres.forEach((c, i) => {
          const texel = cascadeTexel(nth(cascades, i));
          const p = new Vector3(...c);
          for (const axis of [right, up]) {
            const t = p.dot(axis) / texel;
            expect(Math.abs(t - Math.round(t))).toBeLessThan(1e-6);
          }
          // Snapping again leaves it where it is.
          const again = snapToTexels(c, sun, texel);
          expect(Math.hypot(again[0] - c[0], again[1] - c[1], again[2] - c[2])).toBeLessThan(1e-6);
        });
      }
    }
  });

  it("moves a cascade by whole texels as the camera pans, so a still shadow lands on the same texels", () => {
    const { right, up } = lightAxes();
    const cascades = SHADOWS.cascades.high;
    const a = cascadeCentres([0, 30, 0], [0, -0.3, -1], flat, cascades, sun);
    const b = cascadeCentres([2.7, 30, -1.3], [0, -0.3, -1], flat, cascades, sun);
    a.forEach((ca, i) => {
      const texel = cascadeTexel(nth(cascades, i));
      const move = new Vector3(...nth(b, i)).sub(new Vector3(...ca));
      for (const axis of [right, up]) {
        const t = move.dot(axis) / texel;
        expect(Math.abs(t - Math.round(t))).toBeLessThan(1e-6);
      }
    });
  });
});

describe("the cascades' shadow node (M5.5-05)", () => {
  it("is the sun's shadow node, with one light per cascade copying the sun's shadow settings", () => {
    const light = new DirectionalLight();
    light.shadow.bias = SHADOWS.bias;
    const node = useCascades(light, 3);
    expect((light.shadow as unknown as { shadowNode: unknown }).shadowNode).toBe(node);
    expect(node.cascades).toHaveLength(3);
    for (const c of node.cascades) {
      expect(c.light.shadow).not.toBe(light.shadow);
      expect(c.light.shadow.bias).toBe(SHADOWS.bias);
    }
  });

  it("sets a cascade's square, map and bias, and turns one off so it is never picked and covers next to nothing", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 3);
    node.configure(0, { range: 80, mapSize: 2048, normalBias: 0.1 });
    const s = nth(node.cascades, 0).light.shadow;
    expect([s.camera.left, s.camera.right, s.camera.top, s.camera.bottom]).toEqual([-80, 80, 80, -80]);
    expect(s.mapSize.x).toBe(2048);
    expect(s.normalBias).toBe(0.1);
    expect(s.autoUpdate).toBe(true);
    expect(nth(node.cascades, 0).on.value).toBe(1);
    expect(nth(node.cascades, 0).edge.value).toBeCloseTo(2 / 2048);

    node.configure(2, null);
    const off = nth(node.cascades, 2);
    expect(off.on.value).toBe(0);
    expect(off.light.shadow.autoUpdate).toBe(false);
    expect(off.light.shadow.mapSize.x).toBe(1);
    expect(off.light.shadow.camera.right).toBeLessThanOrEqual(1);
  });

  it("keeps the matrix that maps the cascade's centre to the middle of its map and its edge to the border", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1 });
    const at: Vec3 = [50, 10, -20];
    const d = new Vector3(...sun).normalize().multiplyScalar(SHADOWS.depth);
    node.place(0, [at[0] + d.x, at[1] + d.y, at[2] + d.z], at);
    const m = nth(node.cascades, 0).matrix.value;
    const centre = new Vector4(...at, 1).applyMatrix4(m);
    expect(centre.x).toBeCloseTo(0.5);
    expect(centre.y).toBeCloseTo(0.5);
    const { right } = lightAxes();
    const edge = new Vector3(...at).addScaledVector(right, 100);
    const e = new Vector4(edge.x, edge.y, edge.z, 1).applyMatrix4(m);
    expect(Math.min(Math.abs(e.x), Math.abs(e.x - 1))).toBeLessThan(1e-6);
  });
});
