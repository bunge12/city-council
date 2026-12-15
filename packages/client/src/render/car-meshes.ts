// The cars on screen (M5-19): one instanced mesh per model, as buildings
// are, written afresh each frame from where the cars are. Which cars there
// are, and their paths, come from outside the renderer (cars/traffic-cars.ts);
// this only draws them.
//
// At Balanced and High (`carPaint` in VISUAL_FEATURES, M5.5-10) every car,
// parked or driving, is a lofted body, a raked glasshouse, lamps and four wheels (#807), drawn by
// one material with paint and glass that take the sky's light. Low keeps the
// flat two-box cars. The parked cars (street-prop-meshes.ts) draw with the
// same models and material.
//
// The paint and the glass are ported from Slop New York
// (https://github.com/mrdoob/slop-newyork), js/cars.js, MIT License,
// Copyright (c) 2026 Mr.doob; the license in full in slop-newyork-license.txt. Changed:
// only its paint (the white held back, a metallic flop, the clear coat's
// roughness and metalness with Fresnel, made rougher and less metal for a
// camera 60 m off, #807) and its glass (a dark cabin under a green-grey tint
// giving way to the reflection at a glancing view), on bodies of our own; no
// liveries, plates, dirt or traced cabins. Its figures are in the render config (`CAR_LOOK`).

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

/** A car's parts, for its material: paint, glass, trim (tyres, bumpers and the underside), and the head and tail lamps. */
export const CAR_PART = { paint: 0, glass: 1, trim: 2, headLamp: 3, tailLamp: 4 } as const;

type Point = readonly [number, number, number];

/**
 * One cross-section of a lofted part (`CarBuilder.loft`), square to the car's length at `x`: from `bottom` to `top`
 * metres up, `half` metres either side of the middle at its widest.
 */
interface Station {
  x: number;
  bottom: number;
  top: number;
  half: number;
}

/**
 * A cross-section's shape, (across, up) as shares of a station's half width and height, from the bottom of the right
 * side round to the top: the left side mirrors it. The body tucks in under the sill and rounds in to the shoulder;
 * the glasshouse leans in from the belt line to the roof (tumblehome).
 */
const BODY_RING: readonly (readonly [number, number])[] = [
  [0.84, 0],
  [1, 0.32],
  [0.97, 0.8],
  [0.8, 1],
];
const GLASS_RING: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.86, 0.86],
  [0.7, 1],
];

/** Collects flat-shaded faces of a car, each with its part. */
class CarBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly parts: number[] = [];

  /**
   * A flat polygon, its corners in order counter-clockwise seen from outside, or, given `inside`, a point it faces
   * away from, in either order. The normal is Newell's, which holds for a corner that repeats or a quad a little
   * out of plane.
   */
  face(corners: readonly Point[], part: number, inside?: Point): void {
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < corners.length; k++) {
      const p = corners[k] as Point;
      const q = corners[(k + 1) % corners.length] as Point;
      nx += (p[1] - q[1]) * (p[2] + q[2]);
      ny += (p[2] - q[2]) * (p[0] + q[0]);
      nz += (p[0] - q[0]) * (p[1] + q[1]);
      cx += p[0];
      cy += p[1];
      cz += p[2];
    }
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    let order = corners;
    if (inside) {
      const n = corners.length;
      const away = (cx / n - inside[0]) * nx + (cy / n - inside[1]) * ny + (cz / n - inside[2]) * nz;
      if (away < 0) {
        order = [...corners].reverse();
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
    }
    for (let k = 1; k + 1 < order.length; k++) {
      for (const p of [order[0], order[k], order[k + 1]] as Point[]) {
        this.positions.push(p[0], p[1], p[2]);
        this.normals.push(nx / len, ny / len, nz / len);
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
    const at = (k: number, z: number): Point => [profile[k % n]?.[0] ?? 0, profile[k % n]?.[1] ?? 0, z];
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

  /** The points of `ring` at station `s`, round from the bottom of the right side (+z) to the bottom of the left. */
  private ringAt(s: Station, ring: readonly (readonly [number, number])[]): Point[] {
    const right = ring.map(([a, u]): Point => [s.x, s.bottom + (s.top - s.bottom) * u, s.half * a]);
    const left = [...ring].reverse().map(([a, u]): Point => [s.x, s.bottom + (s.top - s.bottom) * u, -s.half * a]);
    return [...right, ...left];
  }

  /**
   * A part lofted through `stations`, in order along x, with `ring`'s cross-section: the band between stations `i`
   * and `i + 1` from ring point `k` to the next in `part(i, k)`, the last of them the underside. Ends with a cap
   * in `cap`, where a station has height.
   */
  loft(stations: readonly Station[], ring: readonly (readonly [number, number])[], part: (i: number, k: number, upper: boolean) => number, cap?: number): void {
    const rings = stations.map((s) => this.ringAt(s, ring));
    const n = 2 * ring.length;
    for (let i = 0; i + 1 < stations.length; i++) {
      const a = stations[i] as Station;
      const b = stations[i + 1] as Station;
      const inside: Point = [(a.x + b.x) / 2, (a.bottom + a.top + b.bottom + b.top) / 4, 0];
      for (let k = 0; k < n; k++) {
        const q = (k + 1) % n;
        // A band whose both ends are on the ring's top half: the roof or the top of the hood and deck.
        const upper = (ring[Math.min(k, n - 1 - k)]?.[1] ?? 0) >= 0.8 && (ring[Math.min(q, n - 1 - q)]?.[1] ?? 0) >= 0.8;
        // Two triangles, each with its own normal: a band from a low station to a tall one is far from flat.
        const a0 = rings[i]?.[k] as Point;
        const a1 = rings[i]?.[q] as Point;
        const b0 = rings[i + 1]?.[k] as Point;
        const b1 = rings[i + 1]?.[q] as Point;
        this.face([a0, a1, b1], part(i, k, upper), inside);
        this.face([a0, b1, b0], part(i, k, upper), inside);
      }
    }
    if (cap === undefined) return;
    for (const [s, r, dx] of [
      [stations[0], rings[0], 1],
      [stations[stations.length - 1], rings[rings.length - 1], -1],
    ] as const) {
      if (!s || !r || s.top - s.bottom < 0.05) continue;
      this.face(r, cap, [s.x + dx, (s.bottom + s.top) / 2, 0]);
    }
  }

  /** A lamp on the end of the car at `x`, facing `dx` (1 for the nose), a pair either side of the middle. */
  lamps(x: number, dx: number, low: number, high: number, inner: number, outer: number, part: number): void {
    for (const side of [1, -1]) {
      const z0 = side * inner;
      const z1 = side * outer;
      this.face(
        [
          [x, low, z0],
          [x, low, z1],
          [x, high, z1],
          [x, high, z0],
        ],
        part,
        [x - dx, (low + high) / 2, (z0 + z1) / 2],
      );
    }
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
 * A car of `CARS.models`' size with paint and glass (M5.5-10), along +x with its nose at +x, standing on y = 0. The
 * body is lofted through cross-sections that tuck in under the sill and round over the shoulder, narrowing and
 * dropping toward a sloped nose and a rounded tail, with bumpers, head and tail lamps and a dark underside. Over it a
 * glasshouse leans in to a painted roof, its windshield and back window raked. A van's glasshouse is its cab, its
 * cargo box behind it painted and rounded at the shoulders. Four wheels stand proud of the tucked-in sills. Each
 * vertex carries its `CAR_PART` as `carPart`.
 */
export function paintedCarGeometry(m: { name: string; length: number; width: number; height: number }): BufferGeometry {
  const b = new CarBuilder();
  const L = m.length / 2;
  const h = m.width / 2;
  const r = Math.min(0.36, m.height * 0.22);
  const sill = r * 0.7;
  const van = m.name === "van";
  const suv = m.name === "suv";
  const belt = van ? m.height * 0.48 : m.height * 0.56;
  const top = m.height;
  const { paint, glass, trim, headLamp, tailLamp } = CAR_PART;
  // How far the nose drops below the belt line: a sedan's long sloping hood, an SUV's and a van's blunter.
  const drop = van ? 0.1 : suv ? 0.16 : 0.24;
  const body: Station[] = [
    { x: -L, bottom: sill + 0.1, top: belt - 0.1, half: h * 0.86 },
    { x: -L + 0.2, bottom: sill + 0.02, top: belt - 0.01, half: h * 0.96 },
    { x: -L + 0.7, bottom: sill, top: belt, half: h },
    { x: L - 0.95, bottom: sill, top: belt - drop * 0.15, half: h },
    { x: L - 0.3, bottom: sill + 0.02, top: belt - drop * 0.55, half: h * 0.96 },
    { x: L, bottom: sill + 0.08, top: belt - drop, half: h * 0.84 },
  ];
  b.loft(body, BODY_RING, (_, k) => (k === BODY_RING.length * 2 - 1 ? trim : paint), paint);
  // Bumpers, a little proud of each end, and the lamps over them.
  const nose = body[body.length - 1] as Station;
  const tail = body[0] as Station;
  for (const [s, dx] of [
    [nose, 1],
    [tail, -1],
  ] as const) {
    const x0 = s.x - dx * 0.12;
    const x1 = s.x + dx * 0.05;
    b.prism(
      [
        [Math.min(x0, x1), s.bottom - 0.04],
        [Math.max(x0, x1), s.bottom - 0.04],
        [Math.max(x0, x1), s.bottom + 0.12],
        [Math.min(x0, x1), s.bottom + 0.12],
      ],
      s.half * 2 * 0.98,
      trim,
      [trim, trim, trim, trim],
      trim,
    );
    const lampTop = s.top - 0.04;
    b.lamps(s.x + dx * 0.006, dx, Math.max(s.bottom + 0.15, lampTop - 0.12), lampTop, s.half * 0.5, s.half * 0.82, dx > 0 ? headLamp : tailLamp);
  }
  if (van) {
    const cab = L - m.length * 0.24;
    const back = cab - 0.9;
    // The cargo box: the body's sides carried up to the roof behind the cab.
    b.loft(
      [
        { x: -L + 0.02, bottom: belt - 0.06, top: top - 0.04, half: h * 0.95 },
        { x: -L + 0.12, bottom: belt - 0.06, top, half: h * 0.98 },
        { x: back - 0.08, bottom: belt - 0.06, top, half: h * 0.98 },
        { x: back, bottom: belt - 0.06, top: top - 0.04, half: h * 0.95 },
      ],
      BODY_RING,
      () => paint,
      paint,
    );
    b.loft(
      [
        { x: back, bottom: belt - 0.02, top: top - 0.06, half: h * 0.8 },
        { x: cab + 0.1, bottom: belt - 0.02, top: top - 0.06, half: h * 0.8 },
        { x: L - 0.32, bottom: belt - drop - 0.02, top: belt - drop + 0.01, half: h * 0.84 },
      ],
      GLASS_RING,
      (i, _k, upper) => (upper && i === 0 ? paint : glass),
    );
  } else {
    // The glasshouse: narrower than the body, so the shoulder shows round it, leaning in to the roof.
    const front = L - m.length * (suv ? 0.27 : 0.3);
    const back = -L + m.length * (suv ? 0.1 : 0.2);
    const roofFront = front - m.length * (suv ? 0.14 : 0.18);
    const roofBack = back + m.length * (suv ? 0.05 : 0.13);
    const g = h * 0.8;
    b.loft(
      [
        { x: back, bottom: belt - 0.02, top: belt + 0.01, half: g },
        { x: roofBack, bottom: belt - 0.02, top, half: g },
        { x: roofFront, bottom: belt - 0.02, top, half: g },
        { x: front, bottom: belt - drop * 0.15 - 0.02, top: belt - drop * 0.15 + 0.01, half: g },
      ],
      GLASS_RING,
      (i, _k, upper) => (upper && i === 1 ? paint : glass),
    );
  }
  for (const [x, z] of [
    [L - m.length * 0.2, 1],
    [-L + m.length * 0.2, 1],
    [L - m.length * 0.2, -1],
    [-L + m.length * 0.2, -1],
  ] as const) {
    b.wheel(x, (z * (m.width - 0.22)) / 2, r, 0.22, z);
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
  const isTrim = part.greaterThan(1.5).and(part.lessThan(2.5));
  const isLamp = part.greaterThan(2.5);
  const isTail = part.greaterThan(3.5);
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
  const head = new Color(CAR_LOOK.lamps.head);
  const tail = new Color(CAR_LOOK.lamps.tail);
  const lampColour = select(isTail, vec3(tail.r, tail.g, tail.b), vec3(head.r, head.g, head.b));
  const colour = select(isGlass, glassColour, select(isTrim, vec3(trimColour.r, trimColour.g, trimColour.b), select(isLamp, lampColour, body)));
  m.colorNode = vec4(colour, 1);
  const paintRoughness = mix(float(P.roughness), float(P.metallicRoughness), metallic);
  const paintMetalness = mix(float(P.metalness), float(P.metallicMetalness), metallic).add(fresnel.mul(P.glancingMetalness));
  setSurface(
    m,
    select(isGlass, float(G.roughness), select(isTrim, float(T.roughness), select(isLamp, float(CAR_LOOK.lamps.roughness), paintRoughness))),
    select(isGlass, mix(float(G.metalness.square), float(G.metalness.glancing), fresnel), select(isTrim.or(isLamp), float(T.metalness), paintMetalness)),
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
