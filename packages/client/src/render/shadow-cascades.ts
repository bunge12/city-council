// The sun's cascaded shadows (M5.5-05): square shadow maps one inside the
// next, each centred ahead of the camera on its own texel grid by the
// lighting (lighting.ts, `cascadeCentres`). A lit fragment takes its shadow
// from the smallest cascade that holds it, so the ground at the camera's feet
// gets the finest texels and the far city still gets a shadow.
//
// The shader is built for the most cascades any preset draws
// (`SHADOWS.cascades.high`), and a preset with fewer turns the rest off: an
// off cascade is never picked, holds a 1 x 1 map, and covers a square a metre
// across, for the one draw three asks of it when its lookup is built. So a
// switch between Balanced and High changes uniforms and map sizes, never a
// shader.
//
// It is the sun's `shadow.shadowNode`, which three's light node builds in
// place of its own single shadow map, the way three's CSMShadowNode does. The
// cascades place themselves here rather than from the view frustum, as
// CSMShadowNode does, so each one can be snapped to its texel grid.

import { DirectionalLight, Matrix4, ShadowBaseNode, type DirectionalLightShadow, type Node, type NodeBuilder, type UniformNode } from "three/webgpu";
import { Fn, If, float, positionWorld, shadow, uniform, vec4 } from "three/tsl";

/** A cascade's own light: never added to the scene, only placed for its shadow camera. */
interface CascadeLight {
  light: DirectionalLight;
  /** Its shadow map and the lookup into it, made at the first build after a dispose. */
  node: ReturnType<typeof shadow> | null;
  /** World to the shadow map's [0, 1] square, as the shadow camera stood at the last `place`. */
  matrix: UniformNode<"mat4", Matrix4>;
  /** 1 when the preset draws this cascade, 0 when it is off. */
  on: UniformNode<"float", number>;
  /** How far inside its square a fragment must be to take this cascade, in the square's [0, 1] units. */
  edge: UniformNode<"float", number>;
}

/** A cascade's square edge left out, in texels: the filter reads a texel either side. */
const EDGE_TEXELS = 2;

export class CascadeShadowNode extends ShadowBaseNode {
  readonly cascades: CascadeLight[];

  /** `count` cascades, each with a copy of `sun`'s shadow settings. */
  constructor(sun: DirectionalLight, count: number) {
    super(sun);
    this.cascades = [];
    for (let i = 0; i < count; i++) {
      const light = new DirectionalLight();
      light.name = `${sun.name} cascade ${i}`;
      light.castShadow = true;
      light.shadow = sun.shadow.clone() as DirectionalLightShadow;
      this.cascades.push({ light, node: null, matrix: uniform(new Matrix4()), on: uniform(0), edge: uniform(0) });
    }
  }

  /**
   * Sets cascade `i` up: its square's half-width in metres, its map's side,
   * the normal bias in metres, or off when `size` is null.
   */
  configure(i: number, size: { range: number; mapSize: number; normalBias: number } | null): void {
    const c = this.cascades[i];
    if (!c) return;
    const s = c.light.shadow;
    if (!size) {
      c.on.value = 0;
      s.autoUpdate = false;
      s.needsUpdate = false;
      s.mapSize.set(1, 1);
      // An off cascade keeps a map, since the shader reads it, but the smallest one.
      shrink(c);
      // Building its lookup asks for one draw (three's ShadowNode sets needsUpdate), at Low to Balanced: a
      // square a metre across holds next to nothing to draw.
      square(s.camera, 0.5);
      return;
    }
    c.on.value = 1;
    s.autoUpdate = true;
    s.normalBias = size.normalBias;
    s.mapSize.set(size.mapSize, size.mapSize);
    c.edge.value = EDGE_TEXELS / size.mapSize;
    square(s.camera, size.range);
  }

  /** Stands cascade `i`'s shadow camera at `from`, looking at `at`, and keeps the matrix the shader picks with. */
  place(i: number, from: readonly [number, number, number], at: readonly [number, number, number]): void {
    const c = this.cascades[i];
    if (!c) return;
    c.light.position.set(...from);
    c.light.target.position.set(...at);
    c.light.updateMatrixWorld();
    c.light.target.updateMatrixWorld();
    c.light.shadow.updateMatrices(c.light);
    c.matrix.value.copy(c.light.shadow.matrix);
  }

  override setup(builder: NodeBuilder): Node {
    const lookups = this.cascades.map((c) => (c.node ??= shadow(c.light, c.light.shadow)));
    return Fn(() => {
      this.setupShadowPosition(builder);
      const lit = vec4(1, 1, 1, 1).toVar("cascadeShadow");
      const taken = float(0).toVar("cascadeTaken");
      // Smallest first, and only until one holds the fragment: the squares are nested, so the ground near the
      // camera is inside them all, and each lookup is a filtered read of a map.
      for (let i = 0; i < this.cascades.length; i++) {
        const c = this.cascades[i];
        const lookup = lookups[i];
        if (!c || !lookup) continue;
        const uv = c.matrix.mul(vec4(positionWorld, 1)).xy;
        const lo = c.edge;
        const hi = float(1).sub(c.edge);
        const inside = taken.lessThan(0.5).and(c.on.greaterThan(0.5)).and(uv.x.greaterThanEqual(lo)).and(uv.x.lessThanEqual(hi)).and(uv.y.greaterThanEqual(lo)).and(uv.y.lessThanEqual(hi));
        If(inside, () => {
          lit.assign(lookup);
          taken.assign(1);
        });
      }
      return lit;
    })();
  }

  /** Nothing to do before a frame: the lighting places the cascades (`place`) before it draws. ShadowBaseNode asks for the call. */
  override updateBefore(): undefined {
    return undefined;
  }

  /** The light node calls this when the sun stops casting shadows: the maps are freed and made again at the next build. */
  override dispose(): void {
    for (const c of this.cascades) {
      c.node?.dispose();
      c.node = null;
    }
    super.dispose();
  }
}

/** Sets an orthographic shadow camera to a square `half` metres either side of its axis. */
function square(cam: { left: number; right: number; top: number; bottom: number; updateProjectionMatrix(): void }, half: number): void {
  cam.left = -half;
  cam.right = half;
  cam.top = half;
  cam.bottom = -half;
  cam.updateProjectionMatrix();
}

/** Shrinks an off cascade's map to 1 x 1 now, if it has one, rather than at a draw that never comes. */
function shrink(c: CascadeLight): void {
  const map = (c.node as unknown as { shadowMap?: { setSize(w: number, h: number, d?: number): void } | null } | null)?.shadowMap;
  map?.setSize(1, 1);
}

/** Makes `sun` cast its shadows through `count` cascades. */
export function useCascades(sun: DirectionalLight, count: number): CascadeShadowNode {
  const node = new CascadeShadowNode(sun, count);
  (sun.shadow as DirectionalLightShadow & { shadowNode?: Node }).shadowNode = node;
  return node;
}
