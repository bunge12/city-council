// The cars on screen (M5-19): one instanced mesh per model, as buildings
// are, written afresh each frame from where the cars are. Which cars there
// are, and their paths, come from outside the renderer (cars/traffic-cars.ts);
// this only draws them.
//
// At Balanced and High (`carPaint` in VISUAL_FEATURES, M5.5-10) every car,
// parked or driving, is a body, a raked glasshouse and four wheels, drawn by
// one material with paint and glass that take the sky's light. Low keeps the
// flat two-box cars. The parked cars (street-prop-meshes.ts) draw with the
// same models and material.
//
// The paint and the glass are ported from Slop New York
// (https://github.com/mrdoob/slop-newyork), js/cars.js, MIT License,
// Copyright (c) 2026 Mr.doob; the license in full in slop-newyork-license.txt. Changed:
// only its paint (the white held back, a metallic flop, the clear coat's
// roughness and metalness with Fresnel) and its glass (a dark cabin under a
// green-grey tint giving way to the reflection at a glancing view), on boxes
// of our own; no lofted bodies, lamps, liveries, plates, dirt or traced
// cabins. Its figures are in the render config (`CAR_LOOK`).

import { attribute, clamp, dot, float, mix, normalView, positionViewDirection, pow, select, smoothstep, varying, vec3, vec4 } from "three/tsl";
import { BoxGeometry, BufferAttribute, BufferGeometry, Color, InstancedBufferAttribute, InstancedMesh, Object3D, type Scene } from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CARS, CAR_COUNTS, CAR_LOOK, MATERIALS } from "./config";
import { litMaterial, setFinish, setSurface, type LitMaterial } from "./materials";
import type { CarPaint } from "../theme/theme";

/** One car to draw: where it is, the way it faces (radians from +x toward +z), its model and its paint, an index into the theme's car paints. */
export interface CarDraw {
  x: number;
  y: number;
  z: number;
  heading: number;
  model: number;
  paint: number;
}

export interface CarLayer {
  /** Draws these cars, and no others, until the next call. */
  draw(cars: readonly CarDraw[]): void;
  setVisible(on: boolean): void;
  /** How much of each car shows, 0 to 1: the cars fade out as the camera climbs. */
  setOpacity(opacity: number): void;
  /** Draws the cars with paint and glass (`carPaint`), or as Low's flat boxes. Takes effect at the next `draw`. */
  setPaint(on: boolean): void;
  /** Cars drawn by the last `draw` while visible. */
  count(): number;
  dispose(): void;
}

/** The most cars any preset draws: each model's mesh holds this many. */
const CAPACITY = Math.max(...Object.values(CAR_COUNTS).map((c) => c.most));

/** A body and a cabin set back from its nose, along +x, standing on y = 0: Low's car. */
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

/** A car's parts, for its material: paint, glass, and trim (tyres, bumpers and the underside). */
export const CAR_PART = { paint: 0, glass: 1, trim: 2 } as const;

/** Collects flat-shaded faces of a car, each with its part. */
class CarBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly parts: number[] = [];

  /** A flat polygon, its corners in order counter-clockwise seen from outside. */
  face(corners: readonly (readonly [number, number, number])[], part: number): void {
    const [a, b, c] = corners as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [(u[1] ?? 0) * (v[2] ?? 0) - (u[2] ?? 0) * (v[1] ?? 0), (u[2] ?? 0) * (v[0] ?? 0) - (u[0] ?? 0) * (v[2] ?? 0), (u[0] ?? 0) * (v[1] ?? 0) - (u[1] ?? 0) * (v[0] ?? 0)];
    const len = Math.hypot(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0) || 1;
    for (let k = 1; k + 1 < corners.length; k++) {
      for (const p of [corners[0], corners[k], corners[k + 1]]) {
        this.positions.push(p?.[0] ?? 0, p?.[1] ?? 0, p?.[2] ?? 0);
        this.normals.push((n[0] ?? 0) / len, (n[1] ?? 0) / len, (n[2] ?? 0) / len);
        this.parts.push(part);
      }
    }
  }

  /**
   * A side profile `profile`, (x, y) points counter-clockwise seen from +z, run across from z = -w/2 to w/2: its two
   * sides in `sides`, and the band from each point to the next in `bands[k]`, or `fallback`.
   */
  prism(profile: readonly (readonly [number, number])[], w: number, sides: number, bands: readonly number[], fallback: number): void {
    const n = profile.length;
    const at = (k: number, z: number): [number, number, number] => [profile[k % n]?.[0] ?? 0, profile[k % n]?.[1] ?? 0, z];
    this.face(
      profile.map((_, k) => at(k, w / 2)),
      sides,
    );
    this.face(
      profile.map((_, k) => at(n - 1 - k, -w / 2)),
      sides,
    );
    for (let k = 0; k < n; k++) this.face([at(k, -w / 2), at(k + 1, -w / 2), at(k + 1, w / 2), at(k, w / 2)], bands[k] ?? fallback);
  }

  /** A wheel of radius r, `wide` across, centred on (x, r, z), its outer face toward `out` (1 or -1 along z). */
  wheel(x: number, z: number, r: number, wide: number, out: number): void {
    const sides = 8;
    const ring = (dz: number) => Array.from({ length: sides }, (_, k) => [x + r * Math.cos((2 * Math.PI * k) / sides), r + r * Math.sin((2 * Math.PI * k) / sides), z + dz] as [number, number, number]);
    const outer = ring((out * wide) / 2);
    const inner = ring((-out * wide) / 2);
    this.face(out > 0 ? outer : [...outer].reverse(), CAR_PART.trim);
    for (let k = 0; k < sides; k++) {
      const q = (k + 1) % sides;
      const quad = [inner[k], inner[q], outer[q], outer[k]] as [number, number, number][];
      this.face(out > 0 ? quad : [...quad].reverse(), CAR_PART.trim);
    }
  }
}

/**
 * A car of `CARS.models`' size with paint and glass (M5.5-10), along +x with its nose at +x, standing on y = 0: a
 * body to the belt line, sloped at the nose and the tail, a glasshouse narrower than it with a raked windshield and
 * back window under a painted roof, four wheels and a dark underside. A van's glasshouse is its cab, its cargo box
 * behind it painted. Each vertex carries its `CAR_PART` as `carPart`.
 */
export function paintedCarGeometry(m: { name: string; length: number; width: number; height: number }): BufferGeometry {
  const b = new CarBuilder();
  const L = m.length / 2;
  const W = m.width;
  const r = Math.min(0.36, m.height * 0.22);
  const sill = r * 0.75;
  const van = m.name === "van";
  const belt = van ? m.height * 0.48 : m.height * 0.56;
  const { paint, glass, trim } = CAR_PART;
  // The body: its bumpers' faces trim, the hood and the deck painted.
  b.prism(
    [
      [-L, sill],
      [L, sill],
      [L, belt - 0.14],
      [L - 0.3, belt],
      [-L + 0.18, belt],
      [-L, belt - 0.1],
    ],
    W,
    paint,
    [trim, trim, paint, paint, paint, trim],
    paint,
  );
  // The glasshouse: narrower than the body, so the belt line shows round it.
  const g = W * 0.86;
  const top = m.height;
  if (van) {
    const cab = L - m.length * 0.24;
    b.prism(
      [
        [cab - 0.9, belt],
        [L - 0.32, belt],
        [cab + 0.1, top - 0.05],
        [cab - 0.9, top - 0.05],
      ],
      g,
      glass,
      [glass, glass, paint, paint],
      paint,
    );
    b.prism(
      [
        [-L + 0.02, belt],
        [cab - 0.9, belt],
        [cab - 0.9, top],
        [-L + 0.04, top],
      ],
      W * 0.98,
      paint,
      [paint, paint, paint, paint],
      paint,
    );
  } else {
    const front = L - m.length * 0.3;
    const back = -L + m.length * 0.2;
    b.prism(
      [
        [back, belt],
        [front, belt],
        [front - m.length * 0.16, top],
        [back + m.length * 0.12, top],
      ],
      g,
      glass,
      [glass, glass, paint, glass],
      paint,
    );
  }
  for (const [x, z] of [
    [L - m.length * 0.2, 1],
    [-L + m.length * 0.2, 1],
    [L - m.length * 0.2, -1],
    [-L + m.length * 0.2, -1],
  ] as const) {
    b.wheel(x, (z * (W - 0.22)) / 2, r, 0.22, z);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(b.positions), 3));
  geometry.setAttribute("normal", new BufferAttribute(new Float32Array(b.normals), 3));
  geometry.setAttribute("carPart", new BufferAttribute(new Float32Array(b.parts), 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * The material of the cars with paint and glass (`CAR_LOOK`, M5.5-10, ported from Slop New York): each instance's
 * paint from its `carPaint` attribute, linear RGB and 1 for a metallic paint, and each vertex's part from `carPart`.
 */
export function createCarPaintMaterial(): LitMaterial {
  const P = CAR_LOOK.paint;
  const G = CAR_LOOK.glass;
  const T = CAR_LOOK.trim;
  const m = litMaterial();
  m.name = "car paint";
  const instance = varying(attribute<"vec4">("carPaint", "vec4"));
  const paint = instance.xyz;
  const metallic = instance.w;
  const part = attribute<"float">("carPart", "float");
  const isGlass = part.greaterThan(0.5).and(part.lessThan(1.5));
  const isTrim = part.greaterThan(1.5);
  const ndv = clamp(dot(normalView, positionViewDirection), 0, 1);
  const fresnel = pow(float(1).sub(ndv), CAR_LOOK.fresnelPower);
  // The paint: held back from white, and a metallic one darker at a glancing view.
  const luma = dot(paint, vec3(0.299, 0.587, 0.114));
  const white = mix(float(P.white.most), float(P.white.least), smoothstep(P.white.from, P.white.to, luma));
  const flop = mix(float(1), ndv.mul(P.flopRise).add(P.flop), metallic);
  const body = paint.mul(white).mul(flop);
  // The glass: the dark cabin behind its tint, giving way to what it reflects at a glancing view.
  const glassColour = vec3(G.tint[0], G.tint[1], G.tint[2]).mul(G.cabin).mul(float(1).sub(fresnel.mul(G.glancing)));
  const trimColour = new Color(T.colour);
  const colour = select(isGlass, glassColour, select(isTrim, vec3(trimColour.r, trimColour.g, trimColour.b), body));
  m.colorNode = vec4(colour, 1);
  const paintRoughness = mix(float(P.roughness), float(P.metallicRoughness), metallic);
  const paintMetalness = mix(float(P.metalness), float(P.metallicMetalness), metallic).add(fresnel.mul(P.glancingMetalness));
  setSurface(
    m,
    select(isGlass, float(G.roughness), select(isTrim, float(T.roughness), paintRoughness)),
    select(isGlass, mix(float(G.metalness.square), float(G.metalness.glancing), fresnel), select(isTrim, float(T.metalness), paintMetalness)),
  );
  return m;
}

/** Writes paint `p` of `paints` into `out` at instance `k` of a `carPaint` attribute: linear RGB, and 1 for metallic. */
export function writePaint(out: Float32Array, k: number, paints: readonly CarPaint[], p: number, scratch: Color): void {
  const paint = paints[p] ?? paints[0];
  scratch.setHex(paint?.colour ?? 0xffffff);
  out[k * 4] = scratch.r;
  out[k * 4 + 1] = scratch.g;
  out[k * 4 + 2] = scratch.b;
  out[k * 4 + 3] = paint?.metallic ? 1 : 0;
}

/** An instanced mesh of model `model` with paint and glass, room for `capacity` cars, its `carPaint` attribute ready. */
export function paintedCarMesh(model: number, material: LitMaterial, capacity: number): InstancedMesh {
  const m = CARS.models[model] ?? (CARS.models[0] as (typeof CARS.models)[number]);
  const geometry = paintedCarGeometry(m);
  const paint = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  geometry.setAttribute("carPaint", paint);
  const mesh = new InstancedMesh(geometry, material, capacity);
  mesh.name = `cars ${m.name} painted`;
  mesh.count = 0;
  return mesh;
}

export function createCarLayer(scene: Scene, paints: readonly CarPaint[]): CarLayer {
  const material = litMaterial();
  material.name = "cars";
  setFinish(material, MATERIALS.cars);
  const flat = CARS.models.map((m) => {
    const mesh = new InstancedMesh(modelGeometry(m.length, m.width, m.height), material, CAPACITY);
    mesh.name = `cars ${m.name}`;
    mesh.setColorAt(0, new Color(0xffffff));
    return mesh;
  });
  const paintMaterial = createCarPaintMaterial();
  const painted = CARS.models.map((_, i) => paintedCarMesh(i, paintMaterial, CAPACITY));
  // The painted cars stand in the scene from the start, hidden, so a switch's precompile builds their shaders.
  for (const mesh of [...flat, ...painted]) {
    mesh.count = 0;
    // The instances spread over the view; the geometry's own bounds would cull them all.
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    scene.add(mesh);
  }
  for (const mesh of painted) {
    mesh.visible = false;
    mesh.count = 1;
  }
  const dummy = new Object3D();
  const colour = new Color();
  let visible = true;
  let paintOn = false;
  let drawn = 0;

  return {
    draw(cars) {
      const meshes = paintOn ? painted : flat;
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
        if (paintOn) {
          const attr = mesh.geometry.getAttribute("carPaint") as InstancedBufferAttribute;
          writePaint(attr.array as Float32Array, k, paints, car.paint, colour);
        } else mesh.setColorAt(k, colour.setHex(paints[car.paint]?.colour ?? 0xffffff));
        counts[car.model] = k + 1;
      }
      drawn = 0;
      meshes.forEach((mesh, i) => {
        mesh.count = counts[i] ?? 0;
        drawn += mesh.count;
        if (mesh.count > 0) {
          mesh.instanceMatrix.needsUpdate = true;
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
          const attr = mesh.geometry.getAttribute("carPaint");
          if (attr) attr.needsUpdate = true;
        }
      });
      // The set not drawn is hidden, one car each, so a switch's precompile still finds its shaders (lighting.ts, `standInScene`).
      for (const mesh of paintOn ? flat : painted) mesh.count = 1;
    },
    setOpacity(opacity) {
      const a = Math.min(1, Math.max(0, opacity));
      for (const m of [material, paintMaterial]) {
        if (a === m.opacity) continue;
        const fading = a < 1;
        if (fading !== m.transparent) {
          m.transparent = fading;
          m.needsUpdate = true;
        }
        m.opacity = a;
      }
    },
    setPaint(on) {
      paintOn = on;
      for (const mesh of flat) mesh.visible = visible && !on;
      for (const mesh of painted) mesh.visible = visible && on;
    },
    setVisible(on) {
      visible = on;
      for (const mesh of flat) mesh.visible = on && !paintOn;
      for (const mesh of painted) mesh.visible = on && paintOn;
    },
    count: () => (visible ? drawn : 0),
    dispose() {
      for (const mesh of [...flat, ...painted]) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.dispose();
      }
      material.dispose();
      paintMaterial.dispose();
    },
  };
}
