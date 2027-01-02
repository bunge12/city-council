// The people on bikes (M6-16): one figure on a bike in two poses, one foot
// down and then the other, each an instanced mesh, as the people on foot
// are (walker-meshes.ts). Who rides and where comes from cars/cyclists.ts;
// this only draws them. Two draw calls at most.

import { positionLocal, vec3 } from "three/tsl";
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, InstancedMesh, Object3D, type Scene } from "three/webgpu";
import { CYCLIST_COUNTS } from "./config";
import { roadLift } from "./road-meshes";
import { BODY_PART, Figure, figureMaterial, pickOf, type End } from "./walker-meshes";
import type { Theme } from "../theme/theme";

/** One person on a bike to draw: where it stands, the way it heads (radians from +x toward +z), the pose, 0 or 1, and a whole number their colours come from. */
export interface CyclistDraw {
  x: number;
  y: number;
  z: number;
  heading: number;
  pose: number;
  look: number;
}

export interface CyclistLayer {
  /** Draws these people, and no others, until the next call. */
  draw(cyclists: readonly CyclistDraw[]): void;
  /** People drawn by the last `draw`. */
  count(): number;
  dispose(): void;
}

const WHEEL = { radius: 0.34, rim: 0.055, half: 0.018, sides: 10, back: -0.52, front: 0.53 } as const;

/** A wheel standing along x at `x`: a ring seen from both sides, and its tread. */
function wheel(f: Figure, x: number): void {
  const { radius, rim, half, sides } = WHEEL;
  const at = (k: number, r: number, z: number): readonly [number, number, number] => {
    const a = (k / sides) * 2 * Math.PI;
    return [x + Math.cos(a) * r, radius + Math.sin(a) * r, z];
  };
  for (let k = 0; k < sides; k++) {
    f.face(at(k, radius - rim, half), at(k, radius, half), at(k + 1, radius, half), at(k + 1, radius - rim, half), BODY_PART.tyre);
    f.face(at(k + 1, radius - rim, -half), at(k + 1, radius, -half), at(k, radius, -half), at(k, radius - rim, -half), BODY_PART.tyre);
    f.face(at(k, radius, half), at(k, radius, -half), at(k + 1, radius, -half), at(k + 1, radius, half), BODY_PART.tyre);
  }
}

/** The bike and its rider in pose `pose`, facing +x, the wheels standing on y = 0 and the bike's middle at x = 0. */
export function cyclistGeometry(pose: number): BufferGeometry {
  const f = new Figure();
  const { top, bottom, shoes, skin, hair, frame } = BODY_PART;
  const { back, front, radius } = WHEEL;
  wheel(f, back);
  wheel(f, front);
  // Frame: from the cranks to the saddle and to the head, along the top, and the two forks.
  const crank = [-0.08, 0.3] as const;
  const tube = (x0: number, y0: number, x1: number, y1: number, r = 0.02): void => f.bar([x0, y0, 0], [x1, y1, 0], r, frame);
  tube(crank[0], crank[1], -0.24, 0.9);
  tube(crank[0], crank[1], 0.38, 0.8, 0.024);
  tube(-0.2, 0.76, 0.38, 0.84);
  tube(back, radius, crank[0], crank[1]);
  tube(back, radius, -0.2, 0.76);
  tube(front, radius, 0.35, 0.98);
  f.block([-0.26, 0.9, 0, 0.13, 0.06], [-0.27, 0.95, 0, 0.14, 0.075], BODY_PART.tyre);
  f.bar([0.38, 1.0, -0.26], [0.38, 1.0, 0.26], 0.017, BODY_PART.tyre);
  // The pedals, half a turn apart.
  for (const side of [1, -1]) {
    const down = (side > 0) === (pose === 0);
    const [px, py] = down ? [-0.06, 0.15] : [-0.02, 0.47];
    const knee = down ? ([0.13, 0.64] as const) : ([0.24, 0.84] as const);
    const z = side * 0.1;
    const block = (low: End, high: End, part: number): void => f.block(low, high, part);
    block([px + 0.04, py, z, 0.13, 0.045], [px + 0.02, py + 0.09, z, 0.09, 0.045], shoes);
    block([px - 0.02, py + 0.07, z, 0.055, 0.05], [knee[0], knee[1], z, 0.07, 0.06], bottom);
    f.bar([knee[0], knee[1], z], [-0.2, 0.98, side * 0.09], 0.08, bottom);
    // Arms from the shoulders to the bar.
    f.bar([0.13, 1.4, side * 0.19], [0.34, 1.06, side * 0.24], 0.045, top);
    block([0.37, 1.0, side * 0.24, 0.045, 0.04], [0.35, 1.08, side * 0.24, 0.045, 0.04], skin);
  }
  // A body leaning forward, the head up, and a helmet.
  f.block([-0.22, 0.93, 0, 0.12, 0.16], [-0.06, 1.2, 0, 0.115, 0.17], top);
  f.block([-0.06, 1.2, 0, 0.115, 0.17], [0.1, 1.46, 0, 0.09, 0.18], top);
  f.block([0.12, 1.44, 0, 0.05, 0.045], [0.17, 1.53, 0, 0.045, 0.045], skin);
  f.block([0.2, 1.5, 0, 0.07, 0.06], [0.19, 1.64, 0, 0.09, 0.078], skin);
  f.block([0.17, 1.61, 0, 0.13, 0.095], [0.15, 1.75, 0, 0.075, 0.055], hair);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(f.positions), 3));
  g.setAttribute("normal", new BufferAttribute(new Float32Array(f.normals), 3));
  g.setAttribute("bodyPart", new BufferAttribute(new Float32Array(f.parts), 1));
  return g;
}

export function createCyclistLayer(scene: Scene, people: Theme["people"]): CyclistLayer {
  const material = figureMaterial("cyclists", true);
  // The road surface is raised in its shader, so the wheels are raised as much.
  material.positionNode = positionLocal.add(vec3(0, roadLift(), 0));
  const capacity = Math.max(...Object.values(CYCLIST_COUNTS).map((c) => c.most)) + 2;
  const meshes = [0, 1].map((pose) => {
    const geometry = cyclistGeometry(pose);
    geometry.setAttribute("wears", new InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
    geometry.setAttribute("hair", new InstancedBufferAttribute(new Float32Array(capacity), 1));
    geometry.setAttribute("frame", new InstancedBufferAttribute(new Float32Array(capacity), 1));
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.name = `cyclists ${pose}`;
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
    draw(cyclists) {
      const counts = [0, 0];
      for (const c of cyclists) {
        const mesh = meshes[c.pose];
        const k = counts[c.pose] ?? 0;
        if (!mesh || k >= capacity) continue;
        dummy.position.set(c.x, c.y, c.z);
        // Three turns +x toward -z for a positive angle about y.
        dummy.rotation.set(0, -c.heading, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(k, dummy.matrix);
        const set = (name: string) => mesh.geometry.getAttribute(name) as InstancedBufferAttribute;
        set("wears").setXYZW(k, pickOf(people.tops, c.look, 0), pickOf(people.bottoms, c.look, 1), pickOf(people.shoes, c.look, 2), pickOf(people.skins, c.look, 3));
        set("hair").setX(k, pickOf(people.helmets, c.look, 4));
        set("frame").setX(k, pickOf(people.bikes, c.look, 5));
        counts[c.pose] = k + 1;
      }
      drawn = 0;
      meshes.forEach((mesh, pose) => {
        const n = counts[pose] ?? 0;
        drawn += n;
        mesh.visible = n > 0;
        mesh.count = Math.max(1, n);
        if (n === 0) return;
        mesh.instanceMatrix.needsUpdate = true;
        for (const name of ["wears", "hair", "frame"]) (mesh.geometry.getAttribute(name) as InstancedBufferAttribute).needsUpdate = true;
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
