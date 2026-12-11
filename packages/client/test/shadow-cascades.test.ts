import { describe, expect, it } from "vitest";
import { DirectionalLight, Mesh, PCFShadowMap, Scene, Vector3, Vector4, type Camera } from "three/webgpu";
import { LIGHTING, SHADOWS } from "../src/render/config";
import { cascadeCentres, cascadeTexel, snapToTexels, type Vec3 } from "../src/render/lighting";
import { CascadeShadowNode, SHADOW_THICKNESS, useCascades } from "../src/render/shadow-cascades";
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
    // Drawn when `place` asks, starting with the next frame.
    expect(s.autoUpdate).toBe(false);
    expect(s.needsUpdate).toBe(true);
    expect(nth(node.cascades, 0).on.value).toBe(1);
    // With no margin, a fragment takes the cascade anywhere in its map but the two texels at the edge.
    const at: Vec3 = [5, 10, 5];
    const d = new Vector3(...sun).normalize().multiplyScalar(SHADOWS.depth);
    node.place(0, [at[0] + d.x, at[1] + d.y, at[2] + d.z], at, 0);
    const b = nth(node.cascades, 0).bounds.value;
    for (const [got, want] of [
      [b.x, 2 / 2048],
      [b.y, 2 / 2048],
      [b.z, 1 - 2 / 2048],
      [b.w, 1 - 2 / 2048],
    ] as const)
      expect(got).toBeCloseTo(want, 6);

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
    node.place(0, [at[0] + d.x, at[1] + d.y, at[2] + d.z], at, 0);
    const m = nth(node.cascades, 0).matrix.value;
    const centre = new Vector4(...at, 1).applyMatrix4(m);
    expect(centre.x).toBeCloseTo(0.5);
    expect(centre.y).toBeCloseTo(0.5);
    const { right } = lightAxes();
    const edge = new Vector3(...at).addScaledVector(right, 100);
    const e = new Vector4(edge.x, edge.y, edge.z, 1).applyMatrix4(m);
    expect(Math.min(Math.abs(e.x), Math.abs(e.x - 1))).toBeLessThan(1e-6);
  });

  /** A cascade configured and placed at `at` with `casters`, its map then drawn (three clears `needsUpdate` once it draws). */
  function drawnAt(node: CascadeShadowNode, at: Vec3, casters: number): void {
    const d = new Vector3(...sun).normalize().multiplyScalar(SHADOWS.depth);
    node.place(0, [at[0] + d.x, at[1] + d.y, at[2] + d.z], at, casters);
    nth(node.cascades, 0).light.shadow.needsUpdate = false;
  }

  it("keeps a map drawn from where the cascade stands while the casters do not change, and draws it again when either does", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1 });
    const c = nth(node.cascades, 0);
    drawnAt(node, [50, 10, -20], 7);
    const matrix = c.matrix.value.clone();
    const position = c.light.position.clone();

    node.place(0, [0, 0, 0], [50, 10, -20], 7);
    expect(c.light.shadow.needsUpdate).toBe(false);
    // The camera stays where it drew the map, so the map and the matrix the shader reads still agree.
    expect(c.light.position.equals(position)).toBe(true);
    expect(c.matrix.value.equals(matrix)).toBe(true);

    node.place(0, [0, 0, 0], [50, 10, -20], 8);
    expect(c.light.shadow.needsUpdate, "the casters changed").toBe(true);

    drawnAt(node, [50, 10, -20], 8);
    drawnAt(node, [50, 10, -20], 8);
    expect(c.light.shadow.needsUpdate).toBe(false);
    node.place(0, [0, 0, 0], [51, 10, -20], 8);
    expect(c.light.shadow.needsUpdate, "the cascade moved").toBe(true);
    expect(c.matrix.value.equals(matrix)).toBe(false);
  });

  it("draws every map again after a redraw or a new square, wherever it stands", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1 });
    const c = nth(node.cascades, 0);
    drawnAt(node, [50, 10, -20], 7);
    node.redraw();
    node.place(0, [0, 0, 0], [50, 10, -20], 7);
    expect(c.light.shadow.needsUpdate).toBe(true);

    drawnAt(node, [50, 10, -20], 7);
    node.configure(0, { range: 300, mapSize: 1024, normalBias: 0.1 });
    c.light.shadow.needsUpdate = false;
    node.place(0, [0, 0, 0], [50, 10, -20], 7);
    expect(c.light.shadow.needsUpdate).toBe(true);
  });

  it("leaves a caster thinner than a cascade's texels out of that cascade's map, and keeps it in a finer one", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 2);
    node.configure(0, { range: 300, mapSize: 2048, normalBias: 0.1 });
    node.configure(1, { range: 1200, mapSize: 2048, normalBias: 0.1 });
    // Builds each cascade's map and lookup, as a material's build does.
    node.setup({ material: null } as never);
    const drawn: string[] = [];
    const renderer = { shadowMap: { type: PCFShadowMap }, renderObject: (o: { name: string }) => drawn.push(o.name) } as never;
    const thin = Object.assign(new Mesh(), { name: "signal", castShadow: true });
    thin.userData[SHADOW_THICKNESS] = 0.4;
    const plain = Object.assign(new Mesh(), { name: "tree", castShadow: true });
    for (const c of node.cascades) {
      const lookup = c.node as unknown as { getShadowRenderObjectFunction(r: never, s: unknown): (...args: unknown[]) => void };
      const draw = lookup.getShadowRenderObjectFunction(renderer, c.light.shadow);
      expect(lookup.getShadowRenderObjectFunction(renderer, c.light.shadow), "made once").toBe(draw);
      drawn.length = 0;
      for (const o of [thin, plain]) draw(o, new Scene(), null, null, null, null, null);
      // 300 m at 2048 texels is 0.29 m a texel, which a 0.4 m head covers; 1200 m is 1.17 m, which it does not.
      expect(drawn, `${(2 * (c === nth(node.cascades, 0) ? 300 : 1200)) / 2048} m texels`).toEqual(c === nth(node.cascades, 0) ? ["signal", "tree"] : ["tree"]);
    }
  });

  it("keeps a map when the centre moves only along the sun's direction, within its reach, and draws it again for a texel across", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1 });
    const c = nth(node.cascades, 0);
    const d = new Vector3(...sun).normalize();
    const at: Vec3 = [50, 10, -20];
    drawnAt(node, at, 7);
    const place = (shift: Vector3) => {
      const to = new Vector3(...at).add(shift);
      const from = to.clone().addScaledVector(d, SHADOWS.depth);
      node.place(0, [from.x, from.y, from.z], [to.x, to.y, to.z], 7);
      return c.light.shadow.needsUpdate;
    };
    expect(place(d.clone().multiplyScalar(3.7)), "3.7 m along the sun").toBe(false);
    expect(place(d.clone().multiplyScalar(-SHADOWS.keepAlong + 1)), "just within keepAlong").toBe(false);
    expect(place(d.clone().multiplyScalar(SHADOWS.keepAlong + 1)), "past keepAlong").toBe(true);
    drawnAt(node, at, 7);
    const { right } = lightAxes();
    expect(place(right.clone().multiplyScalar((2 * 100) / 1024)), "a texel across").toBe(true);
  });
});

describe("the cascades' margins (#741)", () => {
  /** Places cascade 0 at `at`, as the lighting does, and marks its map drawn when it asked for a draw. Returns whether it did. */
  function placeAt(node: CascadeShadowNode, at: Vec3, casters: number | ((camera: Camera) => number) = 1): boolean {
    const d = new Vector3(...sun).normalize().multiplyScalar(SHADOWS.depth);
    node.place(0, [at[0] + d.x, at[1] + d.y, at[2] + d.z], at, casters);
    const s = nth(node.cascades, 0).light.shadow;
    const drew = s.needsUpdate;
    s.needsUpdate = false;
    return drew;
  }

  /** `at` moved `metres` across the sun's view. */
  function across(at: Vec3, metres: number): Vec3 {
    const { right } = lightAxes();
    return [at[0] + right.x * metres, at[1] + right.y * metres, at[2] + right.z * metres];
  }

  it("draws a map wider by its margin at the same texel size", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1, slack: 128 });
    const c = nth(node.cascades, 0);
    expect(c.light.shadow.mapSize.x).toBe(1024 + 256);
    expect(c.texel).toBeCloseTo(200 / 1024);
    expect(c.slack).toBeCloseTo(128 * (200 / 1024));
    expect(c.light.shadow.camera.right).toBeCloseTo(100 + 128 * (200 / 1024));
  });

  it("keeps the map while its square moves less than the margin across the sun, and draws it again past it", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1, slack: 128 });
    const slack = nth(node.cascades, 0).slack;
    const start: Vec3 = [50, 10, -20];
    expect(placeAt(node, start)).toBe(true);
    expect(placeAt(node, across(start, slack * 0.5))).toBe(false);
    expect(placeAt(node, across(start, slack * 0.99))).toBe(false);
    expect(placeAt(node, across(start, slack * 1.1)), "past the margin").toBe(true);
    // The casters changing draws it again however near.
    expect(placeAt(node, across(start, slack * 1.1), 2)).toBe(true);
  });

  it("takes the casters' signature for its shadow camera where it stands after a move, so the next frame keeps the map", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1, slack: 128 });
    const c = nth(node.cascades, 0);
    // A signature that is where the shadow camera stands, as one taken from the casters inside its box would differ.
    const where = (camera: Camera) => Math.round(camera.position.x * 1000);
    const start: Vec3 = [50, 10, -20];
    expect(placeAt(node, start, where)).toBe(true);
    const far = across(start, c.slack * 3);
    expect(placeAt(node, far, where)).toBe(true);
    expect(placeAt(node, far, where), "the next frame, from the same place").toBe(false);
  });

  it("takes a fragment from the cascade only inside the square it serves now, wherever that is in the kept map", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1, slack: 128 });
    const c = nth(node.cascades, 0);
    const start: Vec3 = [50, 10, -20];
    placeAt(node, start);
    const side = 1024 + 256;
    const half = 512 / side;
    const check = (at: Vec3) => {
      const m = c.matrix.value;
      const p = new Vector4(...at, 1).applyMatrix4(m);
      const b = c.bounds.value;
      expect(b.x).toBeCloseTo(p.x - half, 6);
      expect(b.z).toBeCloseTo(p.x + half, 6);
      expect(b.y).toBeCloseTo(p.y - half, 6);
      expect(b.w).toBeCloseTo(p.y + half, 6);
      // The square's edge, seen from the sun, is at the bounds: its fragments are in, the next ones out.
      const { right } = lightAxes();
      const edge = new Vector3(...at).addScaledVector(right, 100);
      const e = new Vector4(edge.x, edge.y, edge.z, 1).applyMatrix4(m);
      expect(Math.min(Math.abs(e.x - b.x), Math.abs(e.x - b.z))).toBeLessThan(1e-6);
    };
    check(start);
    const moved = across(start, c.slack * 0.6);
    expect(placeAt(node, moved)).toBe(false);
    check(moved);
  });

  it("keeps the square's bounds two texels inside the map's edge", () => {
    const node = new CascadeShadowNode(new DirectionalLight(), 1);
    node.configure(0, { range: 100, mapSize: 1024, normalBias: 0.1, slack: 128 });
    const c = nth(node.cascades, 0);
    const start: Vec3 = [50, 10, -20];
    placeAt(node, start);
    expect(placeAt(node, across(start, c.slack))).toBe(false);
    const b = c.bounds.value;
    const side = 1024 + 256;
    expect(Math.min(b.x, b.y)).toBeGreaterThanOrEqual(2 / side - 1e-9);
    expect(Math.max(b.z, b.w)).toBeLessThanOrEqual(1 - 2 / side + 1e-9);
  });
});

