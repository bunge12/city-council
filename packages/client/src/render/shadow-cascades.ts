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
//
// A cascade's map is drawn again only when it would come out different
// (`place`): when the cascade moved, or when something that casts a shadow
// changed, which the lighting learns from `casterSignature`
// (frame-signature.ts). Until then the map and the matrix it was drawn with
// stay as they were, so the shadows are the ones the last draw gave, and
// world-locked: a camera standing still over a city that is not changing
// draws no shadow map at all. A cascade whose texels are wider than a
// caster's thickest part (`userData.shadowThickness`, metres) leaves that
// caster out: in it the caster's shadow is under a texel and would only
// speckle.

import { DirectionalLight, Matrix4, ShadowBaseNode, type DirectionalLightShadow, type Node, type NodeBuilder, type UniformNode } from "three/webgpu";
import { Fn, If, float, positionWorld, shadow, uniform, vec4 } from "three/tsl";
import { SHADOWS } from "./config";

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
  /** The side of one of its texels, metres, or 0 when off. */
  texel: number;
  /** Where its map was last drawn from, and the casters' signature then; null until it is drawn after a `configure`. */
  drawn: { at: readonly [number, number, number]; casters: number } | null;
  /** The render-object function three gave its last draw, and the one that leaves the thin casters out of it. */
  filter: { base: ShadowRenderObject; thin: ShadowRenderObject } | null;
}

type ShadowRenderObject = ReturnType<ShadowBaseNode["getShadowRenderObjectFunction"]>;

/** The `userData` key a caster gives its thickest part by, in metres: a cascade with wider texels leaves it out. */
export const SHADOW_THICKNESS = "shadowThickness";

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
      this.cascades.push({ light, node: null, matrix: uniform(new Matrix4()), on: uniform(0), edge: uniform(0), texel: 0, drawn: null, filter: null });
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
    // Drawn again at the next `place`, whatever it says: the square or the map changed.
    c.drawn = null;
    if (!size) {
      c.on.value = 0;
      c.texel = 0;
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
    // Drawn when `place` asks, not every frame.
    s.autoUpdate = false;
    s.needsUpdate = true;
    s.normalBias = size.normalBias;
    s.mapSize.set(size.mapSize, size.mapSize);
    c.edge.value = EDGE_TEXELS / size.mapSize;
    c.texel = (2 * size.range) / size.mapSize;
    // The matrix the shader picks with is set again at the next `place`, which comes before the next draw.
    square(s.camera, size.range);
  }

  /**
   * Stands cascade `i`'s shadow camera at `from`, looking at `at`, keeps the
   * matrix the shader picks with, and has its map drawn in the next frame,
   * unless the map already holds the shadows from there: drawn with the same
   * `casters` signature from an `at` on the same texel across the sun's view,
   * no more than `SHADOWS.keepAlong` away along it. A move along the sun's
   * direction changes no shadow, only how deep the shadow camera stands, and
   * its `depth` either side holds it. Then the camera stays where it drew
   * them, so the map and the matrix still agree.
   *
   * A placed map is drawn by three in the next frame that renders the scene
   * (ShadowNode.updateBefore), once per node frame: a cascade moves only when
   * the camera did, which starts a new frame, so it is never moved after its
   * frame's draw and then read with the new matrix.
   */
  place(i: number, from: readonly [number, number, number], at: readonly [number, number, number], casters: number): void {
    const c = this.cascades[i];
    if (!c) return;
    const d = c.drawn;
    if (d && d.casters === casters && sameTexel(d.at, at, from, c.texel)) return;
    c.drawn = { at: [at[0], at[1], at[2]], casters };
    c.light.shadow.needsUpdate = true;
    c.light.position.set(...from);
    c.light.target.position.set(...at);
    c.light.updateMatrixWorld();
    c.light.target.updateMatrixWorld();
    c.light.shadow.updateMatrices(c.light);
    c.matrix.value.copy(c.light.shadow.matrix);
  }

  /** Has every cascade's map drawn again at its next `place`, wherever it stands: for a frame that must draw them (`View.frameFigures`). */
  redraw(): void {
    for (const c of this.cascades) c.drawn = null;
  }

  override setup(builder: NodeBuilder): Node {
    const lookups = this.cascades.map((c) => (c.node ??= leaveOutThin(c, shadow(c.light, c.light.shadow))));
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
      c.drawn = null;
      c.filter = null;
    }
    super.dispose();
  }
}

/**
 * Whether `at` is on the texel `was` was on, across the view of a light
 * shining from `from` to `at`, and within `SHADOWS.keepAlong` of it along the
 * light. Centres are snapped to their texel grid (lighting.ts), so a move
 * across the light is a whole number of texels or none.
 */
function sameTexel(was: readonly [number, number, number], at: readonly [number, number, number], from: readonly [number, number, number], texel: number): boolean {
  const lx = from[0] - at[0];
  const ly = from[1] - at[1];
  const lz = from[2] - at[2];
  const length = Math.hypot(lx, ly, lz);
  if (length === 0) return false;
  const ox = at[0] - was[0];
  const oy = at[1] - was[1];
  const oz = at[2] - was[2];
  const along = (ox * lx + oy * ly + oz * lz) / length;
  if (Math.abs(along) > SHADOWS.keepAlong) return false;
  const across = Math.hypot(ox - (along * lx) / length, oy - (along * ly) / length, oz - (along * lz) / length);
  return across < texel / 4;
}

/**
 * Has `node`, cascade `c`'s shadow map, leave out each caster whose
 * `userData.shadowThickness` is under `c`'s texel. three asks the node for
 * the function that draws each object into the map at every draw
 * (ShadowNode.updateShadow); it is wrapped once for each function three
 * gives, and only casters that say how thick they are are looked at.
 */
function leaveOutThin(c: CascadeLight, node: ReturnType<typeof shadow>): ReturnType<typeof shadow> {
  const n = node as unknown as ShadowBaseNode;
  if (typeof n.getShadowRenderObjectFunction !== "function") throw new Error("three's shadow node has no getShadowRenderObjectFunction: see leaveOutThin");
  const own = n.getShadowRenderObjectFunction.bind(n);
  n.getShadowRenderObjectFunction = (renderer, s) => {
    const base = own(renderer, s);
    if (c.filter?.base !== base) {
      const thin: ShadowRenderObject = (object, ...rest) => {
        const thick: unknown = object.userData[SHADOW_THICKNESS];
        if (typeof thick === "number" && thick < c.texel) return;
        base(object, ...rest);
      };
      c.filter = { base, thin };
    }
    return c.filter.thin;
  };
  return node;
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
