// The cars on screen (M5-19): one instanced mesh per model, as buildings
// are, written afresh each frame from where the cars are. Which cars there
// are, and their paths, come from outside the renderer (cars/traffic-cars.ts);
// this only draws them.

import { BoxGeometry, BufferGeometry, Color, InstancedMesh, MeshLambertNodeMaterial, Object3D, type Scene } from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CARS, CAR_COUNTS } from "./config";

/** One car to draw: where it is, the way it faces (radians from +x toward +z), its model and its body colour (sRGB hex). */
export interface CarDraw {
  x: number;
  y: number;
  z: number;
  heading: number;
  model: number;
  colour: number;
}

export interface CarLayer {
  /** Draws these cars, and no others, until the next call. */
  draw(cars: readonly CarDraw[]): void;
  setVisible(on: boolean): void;
  /** How much of each car shows, 0 to 1: the cars fade out as the camera climbs. */
  setOpacity(opacity: number): void;
  /** Cars drawn by the last `draw` while visible. */
  count(): number;
  dispose(): void;
}

/** The most cars any preset draws: each model's mesh holds this many. */
const CAPACITY = Math.max(...Object.values(CAR_COUNTS).map((c) => c.most));

/** A body and a cabin set back from its nose, along +x, standing on y = 0. */
function modelGeometry(length: number, width: number, height: number): BufferGeometry {
  const bodyHeight = height * 0.55;
  const body = new BoxGeometry(length, bodyHeight, width);
  body.translate(0, bodyHeight / 2, 0);
  const cabin = new BoxGeometry(length * 0.55, height - bodyHeight, width * 0.9);
  cabin.translate(-length * 0.08, bodyHeight + (height - bodyHeight) / 2, 0);
  const merged = mergeGeometries([body, cabin]);
  body.dispose();
  cabin.dispose();
  return merged ?? new BoxGeometry(length, height, width);
}

export function createCarLayer(scene: Scene): CarLayer {
  const material = new MeshLambertNodeMaterial();
  const meshes = CARS.models.map((m) => {
    const mesh = new InstancedMesh(modelGeometry(m.length, m.width, m.height), material, CAPACITY);
    mesh.name = `cars ${m.name}`;
    mesh.count = 0;
    // The instances spread over the view; the geometry's own bounds would cull them all.
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.setColorAt(0, new Color(0xffffff));
    scene.add(mesh);
    return mesh;
  });
  const dummy = new Object3D();
  const colour = new Color();
  let visible = true;
  let drawn = 0;
  /** What the last draw put in the instance buffers: x, y, z, heading, model and colour of each car. */
  let last = new Float64Array(0);

  /** Whether `cars` are the cars of the last draw, in the same places. A frame with the clock standing uploads nothing. */
  function same(cars: readonly CarDraw[]): boolean {
    if (last.length !== cars.length * 6) return false;
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      const o = k * 6;
      if (!c || last[o] !== c.x || last[o + 1] !== c.y || last[o + 2] !== c.z || last[o + 3] !== c.heading || last[o + 4] !== c.model || last[o + 5] !== c.colour) return false;
    }
    return true;
  }

  return {
    draw(cars) {
      // Writing the same instances again each frame changed a few pixels from one frame to the next on WebGPU in
      // software, so a frame with nothing moved draws the buffers as they are (M5.5-01).
      if (same(cars)) return;
      if (last.length !== cars.length * 6) last = new Float64Array(cars.length * 6);
      cars.forEach((c, k) => last.set([c.x, c.y, c.z, c.heading, c.model, c.colour], k * 6));
      const counts = meshes.map(() => 0);
      for (const car of cars) {
        const mesh = meshes[car.model];
        const k = counts[car.model] ?? 0;
        if (!mesh || k >= CAPACITY) continue;
        dummy.position.set(car.x, car.y, car.z);
        // Three turns +x toward -z for a positive angle about y.
        dummy.rotation.set(0, -car.heading, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(k, dummy.matrix);
        mesh.setColorAt(k, colour.setHex(car.colour));
        counts[car.model] = k + 1;
      }
      drawn = 0;
      meshes.forEach((mesh, i) => {
        mesh.count = counts[i] ?? 0;
        drawn += mesh.count;
        if (mesh.count > 0) {
          mesh.instanceMatrix.needsUpdate = true;
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        }
      });
    },
    setOpacity(opacity) {
      const a = Math.min(1, Math.max(0, opacity));
      if (a === material.opacity) return;
      const fading = a < 1;
      if (fading !== material.transparent) {
        material.transparent = fading;
        material.needsUpdate = true;
      }
      material.opacity = a;
    },
    setVisible(on) {
      visible = on;
      for (const mesh of meshes) mesh.visible = on;
    },
    count: () => (visible ? drawn : 0),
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
