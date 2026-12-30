// Smoke and steam (M5.5-15, #668): a few soft puffs rising from each stack
// and vent the industrial models name (theme/model.ts, `smokeSpots`), within
// `SMOKE.range` of the camera, at Balanced and High (`smoke` in
// VISUAL_FEATURES).
//
// The puffs move in the vertex shader from the motion clock (clouds.ts,
// `motionTime`): each rises from its source, drifts down the wind and swells
// as it thins, then starts again, each a share of `SMOKE.life` behind the
// one before. The CPU only gathers the sources near the camera every few
// seconds, or when the camera has moved, into one mesh of camera-facing
// quads. With the clock frozen every frame draws the same picture.

import { attribute, cameraPosition, color, cross, float, fract, length, mix, normalize, positionLocal, smoothstep, vec3, vec4 } from "three/tsl";
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicNodeMaterial, Uint32BufferAttribute, type Node, type Scene } from "three/webgpu";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "@city-council/sim";
import { motionTime } from "./clouds";
import { SMOKE, WIND } from "./config";
import { keepNormalUnder } from "./pipeline";
import { SMOKE_SPOT_STRIDE } from "../theme/model";

/** Per puff vertex: the puff's share of the life it starts at, a seed of its source, its `SMOKE_KIND`, and a seed of its own from -1 to 1. */
const PUFF = "smokePuff";
/** Per puff vertex: its corner, -1 or 1 across and up. */
const CORNER = "smokeCorner";

export interface SmokeStats {
  /** Sources drawn now: none while the smoke is hidden. */
  sources: number;
  /** Puffs drawn now. */
  puffs: number;
}

export interface Smoke {
  /** Shows or hides the smoke: the preset's `smoke` feature. */
  setShown(on: boolean): void;
  /** Shows or hides the smoke with the buildings it rises from: the underground view hides both (#1094). */
  setVisible(on: boolean): void;
  /** Whether any smoke is drawn now, so the view draws a frame when the clock moves. */
  drawing(): boolean;
  /**
   * Looks for the sources near the camera at (x, z) once `SMOKE.refresh`
   * seconds have passed since the last look, or the camera has moved
   * `SMOKE.moved` metres, or `force` asks. True when what is drawn changed.
   */
  update(x: number, z: number, seconds: number, force?: boolean): boolean;
  stats(): SmokeStats;
  dispose(): void;
}

/** The puffs' material: each quad faces the camera from its puff's place now, and fades in and out over its life. */
function smokeMaterial(): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  m.name = "smoke";
  const puff = attribute<"vec4">(PUFF, "vec4");
  const corner = attribute<"vec2">(CORNER, "vec2");
  const age = fract(motionTime.div(SMOKE.life).add(puff.x).add(puff.y));
  const travel = age.mul(SMOKE.life);
  const source = positionLocal;
  // Down the wind, and to one side of it by the puff's own seed, so the plume spreads rather than rising as a string of beads.
  const aside = travel.mul(puff.w.mul(SMOKE.scatter));
  const centre = source.add(
    vec3(travel.mul(SMOKE.drift * WIND.direction[0]).sub(aside.mul(WIND.direction[1])), travel.mul(SMOKE.rise), travel.mul(SMOKE.drift * WIND.direction[1]).add(aside.mul(WIND.direction[0]))),
  );
  const size = mix(float(SMOKE.size.from), float(SMOKE.size.to), age).mul(0.5);
  const toCamera = normalize(cameraPosition.sub(centre));
  const across = normalize(cross(vec3(0, 1, 0), toCamera));
  const up = cross(toCamera, across);
  m.positionNode = centre.add(across.mul(corner.x.mul(size))).add(up.mul(corner.y.mul(size)));
  // A soft round puff, thinner at the edge, fading in as it leaves the stack and out as it spreads.
  const soft = float(1).sub(smoothstep(0.25, 1, length(corner)));
  const life = smoothstep(0, 0.1, age).mul(float(1).sub(smoothstep(0.45, 1, age)));
  const opacity = mix(float(SMOKE.opacity.smoke), float(SMOKE.opacity.steam), puff.z);
  m.colorNode = vec4(mix(color(SMOKE.colour.smoke), color(SMOKE.colour.steam), puff.z), soft.mul(life).mul(opacity)) as unknown as Node<"vec4">;
  // A puff's quad would write its normal over the ground's, and the occlusion would draw it as a dark square.
  keepNormalUnder(m);
  return m;
}

/** A seed from 0 to 1 for the source at (x, z), so two stacks side by side do not puff in step. */
function seedAt(x: number, z: number): number {
  let h = (Math.floor(x * 4) * 73856093) ^ (Math.floor(z * 4) * 19349663);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 0x100000000;
}

/** The puffs of `sources` (x, y, z and kind each) in one geometry of camera-facing quads. */
export function puffGeometry(sources: Float32Array): BufferGeometry {
  const n = sources.length / SMOKE_SPOT_STRIDE;
  const quads = n * SMOKE.puffs;
  const position = new Float32Array(quads * 12);
  const puff = new Float32Array(quads * 16);
  const corner = new Float32Array(quads * 8);
  const index = new Uint32Array(quads * 6);
  const corners = [-1, -1, 1, -1, 1, 1, -1, 1];
  let q = 0;
  for (let s = 0; s < n; s++) {
    const o = s * SMOKE_SPOT_STRIDE;
    const x = sources[o] ?? 0;
    const y = sources[o + 1] ?? 0;
    const z = sources[o + 2] ?? 0;
    const kind = sources[o + 3] ?? 0;
    const seed = seedAt(x, z);
    for (let p = 0; p < SMOKE.puffs; p++, q++) {
      const aside = seedAt(x + p * 7.31, z - p * 3.17) * 2 - 1;
      for (let v = 0; v < 4; v++) {
        const i = q * 4 + v;
        position.set([x, y, z], i * 3);
        puff.set([p / SMOKE.puffs, seed, kind, aside], i * 4);
        corner.set([corners[v * 2] ?? 0, corners[v * 2 + 1] ?? 0], i * 2);
      }
      index.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3], q * 6);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(position, 3));
  g.setAttribute(PUFF, new Float32BufferAttribute(puff, 4));
  g.setAttribute(CORNER, new Float32BufferAttribute(corner, 2));
  g.setIndex(new Uint32BufferAttribute(index, 1));
  return g;
}

/**
 * The sources within `SMOKE.range` of (x, z) from the chunks round it, the
 * nearest `SMOKE.most`, in the order the chunks give them.
 */
export function nearSources(x: number, z: number, spotsIn: (chunk: number) => Float32Array | null): Float32Array {
  const reach = Math.ceil(SMOKE.range / CHUNK_SIZE);
  const ci = Math.floor(x / CHUNK_SIZE);
  const cj = Math.floor(z / CHUNK_SIZE);
  const found: { d: number; at: number[] }[] = [];
  for (let j = Math.max(0, cj - reach); j <= Math.min(CHUNKS_PER_SIDE - 1, cj + reach); j++) {
    for (let i = Math.max(0, ci - reach); i <= Math.min(CHUNKS_PER_SIDE - 1, ci + reach); i++) {
      const spots = spotsIn(j * CHUNKS_PER_SIDE + i);
      for (let k = 0; spots && k + SMOKE_SPOT_STRIDE <= spots.length; k += SMOKE_SPOT_STRIDE) {
        const d = Math.hypot((spots[k] ?? 0) - x, (spots[k + 2] ?? 0) - z);
        if (d <= SMOKE.range) found.push({ d, at: Array.from(spots.subarray(k, k + SMOKE_SPOT_STRIDE)) });
      }
    }
  }
  if (found.length > SMOKE.most) {
    found.sort((a, b) => a.d - b.d);
    found.length = SMOKE.most;
  }
  return Float32Array.from(found.flatMap((f) => f.at));
}

const same = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((v, k) => v === b[k]);

/** Adds the smoke layer to `scene`, hidden until `setShown`. `spotsIn` gives a chunk's sources (building-meshes.ts, `smokeSpots`). */
export function createSmoke(scene: Scene, spotsIn: (chunk: number) => Float32Array | null): Smoke {
  const material = smokeMaterial();
  // No puffs yet, but the attributes, so a preset's stand-in scene compiles the shader before the first stack comes in range.
  const mesh = new Mesh(puffGeometry(new Float32Array(0)), material);
  mesh.name = "smoke";
  mesh.frustumCulled = false;
  mesh.visible = false;
  // After the opaque scene and the water.
  mesh.renderOrder = 2;
  scene.add(mesh);
  let shown = false;
  let visible = true;
  let sources: Float32Array = new Float32Array(0);
  let since = Infinity;
  let at: [number, number] | null = null;
  const show = (): void => {
    mesh.visible = shown && visible && sources.length > 0;
  };

  return {
    setShown(on) {
      shown = on;
      show();
      since = Infinity;
    },
    setVisible(on) {
      visible = on;
      show();
    },
    drawing: () => mesh.visible,
    update(x, z, seconds, force = false) {
      if (!shown) return false;
      since += seconds;
      const moved = at === null || Math.hypot(x - at[0], z - at[1]) >= SMOKE.moved;
      if (!force && !moved && since < SMOKE.refresh) return false;
      since = 0;
      at = [x, z];
      const next = nearSources(x, z, spotsIn);
      if (same(next, sources)) return false;
      sources = next;
      mesh.geometry.dispose();
      mesh.geometry = puffGeometry(sources);
      show();
      return true;
    },
    dispose() {
      scene.remove(mesh);
      mesh.geometry.dispose();
      material.dispose();
    },
    stats() {
      const drawn = mesh.visible ? sources.length / SMOKE_SPOT_STRIDE : 0;
      return { sources: drawn, puffs: drawn * SMOKE.puffs };
    },
  };
}
