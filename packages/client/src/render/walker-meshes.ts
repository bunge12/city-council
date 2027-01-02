// The people on the sidewalks (M6-15): one simple figure in two poses, its
// legs apart in a stride and passing each other, each an instanced mesh. A
// walker is drawn in one pose and then the other as it goes, which reads as
// walking from a street away. Who walks and where comes from
// cars/walkers.ts; this only draws them. Two draw calls at most.

import { attribute, float, floor, mod, pow, select, varying, vec3, vec4 } from "three/tsl";
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, InstancedMesh, Object3D, type Scene } from "three/webgpu";
import { MATERIALS, WALKERS, WALKER_COUNTS } from "./config";
import { litMaterial, setFinish, type LitMaterial } from "./materials";
import type { Theme } from "../theme/theme";

/** One person to draw: where they stand, the way they face (radians from +x toward +z), the pose, 0 or 1, and a whole number their clothes and height come from. */
export interface WalkerDraw {
  x: number;
  y: number;
  z: number;
  heading: number;
  pose: number;
  look: number;
}

export interface WalkerLayer {
  /** Draws these people, and no others, until the next call. */
  draw(walkers: readonly WalkerDraw[]): void;
  /** People drawn by the last `draw`. */
  count(): number;
  dispose(): void;
}

/** A figure's parts, by the colour each takes: for someone on a bike the helmet is the hair, and the bike has its own two (cyclist-meshes.ts). */
export const BODY_PART = { top: 0, bottom: 1, shoes: 2, skin: 3, hair: 4, frame: 5, tyre: 6 } as const;

type P3 = readonly [number, number, number];
/** A block's end: its middle, and half its size along x and z. */
export type End = readonly [x: number, y: number, z: number, halfX: number, halfZ: number];

/** Blocks with four sides from one end to the other, each end level, and bars, collected as flat faces. */
export class Figure {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly parts: number[] = [];

  face(a: P3, b: P3, c: P3, d: P3, part: number): void {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const;
    const l = Math.hypot(...n) || 1;
    for (const p of [a, b, c, a, c, d]) {
      this.positions.push(...p);
      this.normals.push(n[0] / l, n[1] / l, n[2] / l);
      this.parts.push(part);
    }
  }

  block(low: End, high: End, part: number): void {
    const ring = ([x, y, z, hx, hz]: End): [P3, P3, P3, P3] => [
      [x + hx, y, z + hz],
      [x + hx, y, z - hz],
      [x - hx, y, z - hz],
      [x - hx, y, z + hz],
    ];
    const [a, b] = [ring(low), ring(high)];
    for (let k = 0; k < 4; k++) {
      const q = (k + 1) % 4;
      this.face(a[k] as P3, a[q] as P3, b[q] as P3, b[k] as P3, part);
    }
    this.face(b[0], b[1], b[2], b[3], part);
  }

  /** A square bar `half` metres from its middle line to each side, from `a` to `b`, its ends open. */
  bar(a: P3, b: P3, half: number, part: number): void {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const l = Math.hypot(...d) || 1;
    const [x, y, z] = [d[0] / l, d[1] / l, d[2] / l];
    // Two ways square to it: one across the bike where it runs along it, and along the bike where it runs across.
    const u: P3 = Math.abs(z) < 0.7 ? [0, 0, 1] : [1, 0, 0];
    const along = u[0] * x + u[1] * y + u[2] * z;
    const p = [u[0] - along * x, u[1] - along * y, u[2] - along * z] as const;
    const pl = Math.hypot(...p);
    const e: P3 = [p[0] / pl, p[1] / pl, p[2] / pl];
    const f: P3 = [y * e[2] - z * e[1], z * e[0] - x * e[2], x * e[1] - y * e[0]];
    const corner = (at: P3, i: number, j: number): P3 => [at[0] + (e[0] * i + f[0] * j) * half, at[1] + (e[1] * i + f[1] * j) * half, at[2] + (e[2] * i + f[2] * j) * half];
    const round = [[1, 1], [-1, 1], [-1, -1], [1, -1]] as const;
    for (let k = 0; k < 4; k++) {
      const [i0, j0] = round[k] as readonly [number, number];
      const [i1, j1] = round[(k + 1) % 4] as readonly [number, number];
      this.face(corner(a, i0, j0), corner(a, i1, j1), corner(b, i1, j1), corner(b, i0, j0), part);
    }
  }
}

/**
 * The figure in pose `pose`, `WALKERS.height` tall, facing +x and standing
 * on y = 0: legs, shoes, a body that narrows to the waist, arms swinging
 * against the legs, a head and hair.
 */
export function walkerGeometry(pose: number): BufferGeometry {
  const f = new Figure();
  const k = WALKERS.height / 1.74;
  const { top, bottom, shoes, skin, hair } = BODY_PART;
  // How far a foot is ahead of the hips, and a hand ahead of the shoulder the other way.
  const stride = pose === 0 ? 0.3 : 0.05;
  const block = (low: End, high: End, part: number): void => f.block(low.map((v) => v * k) as unknown as End, high.map((v) => v * k) as unknown as End, part);
  for (const side of [1, -1]) {
    const foot = side * stride;
    // The passing foot is lifted a little.
    const lift = pose === 1 && side < 0 ? 0.09 : 0;
    block([foot + 0.04, lift, side * 0.09, 0.14, 0.05], [foot + 0.02, lift + 0.09, side * 0.09, 0.1, 0.05], shoes);
    block([foot, lift + 0.07, side * 0.09, 0.06, 0.055], [0, 0.88, side * 0.085, 0.09, 0.08], bottom);
    const hand = -side * stride * 0.8;
    block([hand, 0.78, side * 0.25, 0.04, 0.04], [hand, 0.86, side * 0.25, 0.04, 0.035], skin);
    block([hand, 0.85, side * 0.25, 0.045, 0.045], [0, 1.42, side * 0.215, 0.06, 0.055], top);
  }
  block([0, 0.84, 0, 0.1, 0.165], [0.01, 1.2, 0, 0.115, 0.19], top);
  block([0.01, 1.2, 0, 0.115, 0.19], [0, 1.47, 0, 0.08, 0.17], top);
  block([0.01, 1.45, 0, 0.045, 0.045], [0.02, 1.53, 0, 0.045, 0.045], skin);
  block([0.03, 1.5, 0, 0.075, 0.06], [0.025, 1.66, 0, 0.095, 0.08], skin);
  block([0.0, 1.63, 0, 0.1, 0.09], [0.0, 1.74, 0, 0.07, 0.06], hair);
  block([-0.075, 1.52, 0, 0.03, 0.075], [-0.07, 1.66, 0, 0.04, 0.088], hair);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(f.positions), 3));
  g.setAttribute("normal", new BufferAttribute(new Float32Array(f.normals), 3));
  g.setAttribute("bodyPart", new BufferAttribute(new Float32Array(f.parts), 1));
  return g;
}

/** The colour of a bike's tyres, saddle and bar. */
const TYRE = 0x1b1c1f;

/** Each instance's colours as whole numbers, an sRGB hex each, which a float holds exactly: top, bottom, shoes and skin in `wears`, hair or a helmet in `hair`, and with `bike` its bike's in `frame`. */
export function figureMaterial(name: string, bike: boolean): LitMaterial {
  const m = litMaterial();
  m.name = name;
  setFinish(m, MATERIALS.walkers);
  const part = attribute<"float">("bodyPart", "float");
  const wears = attribute<"vec4">("wears", "vec4");
  const head = attribute<"float">("hair", "float");
  const top = bike ? select(part.lessThan(4.5), head, select(part.lessThan(5.5), attribute<"float">("frame", "float"), float(TYRE))) : head;
  const hex = select(part.lessThan(0.5), wears.x, select(part.lessThan(1.5), wears.y, select(part.lessThan(2.5), wears.z, select(part.lessThan(3.5), wears.w, top))));
  const srgb = vec3(floor(hex.div(65536)), mod(floor(hex.div(256)), 256), mod(hex, 256)).div(255);
  m.colorNode = vec4(varying(pow(srgb, vec3(float(2.2)))), 1);
  return m;
}

/** The pick of `list` that share `k` of `look` gives. */
export function pickOf<T>(list: readonly T[], look: number, k: number): T {
  // One hash to a share, so a jacket says nothing about the trousers.
  let h = Math.imul(look ^ Math.imul(k + 1, 0x9e3779b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return list[((h ^ (h >>> 16)) >>> 0) % list.length] as T;
}

/** Steps a person's height comes in. */
const HEIGHTS = Array.from({ length: 9 }, (_, k) => 1 + ((k - 4) / 4) * WALKERS.heightSpread);

export function createWalkerLayer(scene: Scene, people: Theme["people"]): WalkerLayer {
  const material = figureMaterial("walkers", false);
  const capacity = Math.max(...Object.values(WALKER_COUNTS).map((c) => c.most)) + 2;
  const meshes = [0, 1].map((pose) => {
    const geometry = walkerGeometry(pose);
    geometry.setAttribute("wears", new InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
    geometry.setAttribute("hair", new InstancedBufferAttribute(new Float32Array(capacity), 1));
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.name = `walkers ${pose}`;
    // One hidden instance stands in the scene, so a switch's precompile finds its shader (lighting.ts, `standInScene`).
    mesh.count = 1;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    scene.add(mesh);
    return mesh;
  });
  const dummy = new Object3D();
  let drawn = 0;
  return {
    draw(walkers) {
      const counts = [0, 0];
      for (const w of walkers) {
        const mesh = meshes[w.pose];
        const k = counts[w.pose] ?? 0;
        if (!mesh || k >= capacity) continue;
        dummy.position.set(w.x, w.y, w.z);
        // Three turns +x toward -z for a positive angle about y.
        dummy.rotation.set(0, -w.heading, 0);
        dummy.scale.setScalar(pickOf(HEIGHTS, w.look, 5));
        dummy.updateMatrix();
        mesh.setMatrixAt(k, dummy.matrix);
        const wears = mesh.geometry.getAttribute("wears") as InstancedBufferAttribute;
        wears.setXYZW(k, pickOf(people.tops, w.look, 0), pickOf(people.bottoms, w.look, 1), pickOf(people.shoes, w.look, 2), pickOf(people.skins, w.look, 3));
        (mesh.geometry.getAttribute("hair") as InstancedBufferAttribute).setX(k, pickOf(people.hair, w.look, 4));
        counts[w.pose] = k + 1;
      }
      drawn = 0;
      meshes.forEach((mesh, pose) => {
        const n = counts[pose] ?? 0;
        drawn += n;
        mesh.visible = n > 0;
        mesh.count = Math.max(1, n);
        if (n === 0) return;
        mesh.instanceMatrix.needsUpdate = true;
        for (const name of ["wears", "hair"]) (mesh.geometry.getAttribute(name) as InstancedBufferAttribute).needsUpdate = true;
      });
    },
    count: () => drawn,
    dispose() {
      for (const mesh of meshes) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.dispose();
      }
      material.dispose();
    },
  };
}
