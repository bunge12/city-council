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
import { CARS, CAR_COUNTS, CAR_LOOK, MATERIALS, TRACTOR_TRAILER, TRAILER_MESH, TRUCKS, TRUCK_MODEL, VEHICLE_MODELS } from "./config";
import { litMaterial, setFinish, setSurface, type LitMaterial } from "./materials";
import type { CarPaint } from "../theme/theme";

/**
 * One car to draw: where it is, the way it faces (radians from +x toward +z), its model, an index into
 * `DRAWN_MODELS`, and its paint, an index into the theme's car paints. A truck is one or two of them: a box
 * truck, or a tractor and its trailer (M5.7-15).
 */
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

/**
 * The models drawn, each an instanced mesh: the cars' `CARS.models`, then the box truck, the tractor and the
 * trailer (M5.7-15). A vehicle's model in `VEHICLE_MODELS` is its mesh here, a tractor trailer's its tractor's.
 */
export const DRAWN_MODELS: readonly { name: string; length: number; width: number; height: number }[] = [
  ...CARS.models,
  ...TRUCKS.models.map((m, k) => (TRUCK_MODEL + k === TRACTOR_TRAILER ? { name: "tractor", ...TRUCKS.tractor } : m)),
  { name: "trailer", ...TRUCKS.trailer },
];
if (DRAWN_MODELS.length !== VEHICLE_MODELS.length + 1 || DRAWN_MODELS[TRAILER_MESH]?.name !== "trailer") throw new Error("car meshes: one mesh for each vehicle model, then the trailer's");

/** Low's truck parts (M5.7-15): boxes, as Low's cars are. A box truck is a cab before a cargo box, a tractor a hood before a cab, a trailer one box on its wheels. */
function flatTruckGeometry(name: string, length: number, width: number, height: number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const box = (x0: number, x1: number, y0: number, y1: number, w: number) => {
    const g = new BoxGeometry(x1 - x0, y1 - y0, w);
    g.translate((x0 + x1) / 2 - length / 2, (y0 + y1) / 2, 0);
    parts.push(g);
  };
  if (name === "trailer") box(0, length, height * 0.3, height, width);
  else if (name === "tractor") {
    box(0, length, height * 0.15, height * 0.32, width * 0.85);
    box(length * 0.36, length * 0.72, height * 0.15, height * 0.95, width);
    box(length * 0.72, length, height * 0.15, height * 0.5, width * 0.85);
  } else {
    box(0, length * 0.72, height * 0.25, height, width);
    box(length * 0.72, length, height * 0.15, height * 0.72, width * 0.95);
  }
  const merged = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return merged ?? new BoxGeometry(length, height, width);
}

/** Low's geometry for model `m` of `DRAWN_MODELS`: a car's body and cabin, or a truck's boxes. */
function flatGeometry(index: number): BufferGeometry {
  const m = DRAWN_MODELS[index] ?? (DRAWN_MODELS[0] as (typeof DRAWN_MODELS)[number]);
  return index < CARS.models.length ? modelGeometry(m.length, m.width, m.height) : flatTruckGeometry(m.name, m.length, m.width, m.height);
}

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

/** A car's parts, for its material: paint, glass, trim (tyres, bumpers and the underside), the head and tail lamps, and the wheels' rims. */
export const CAR_PART = { paint: 0, glass: 1, trim: 2, headLamp: 3, tailLamp: 4, wheel: 5 } as const;

/** The parts past `CAR_PART`'s that a livery colours (`createCarPaintMaterial`): the body, and a bus's lit destination sign. */
export const LIVERY_PART = { body: 6, sign: 7 } as const;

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

type Ring = readonly (readonly [number, number])[];

/**
 * A cross-section's shape, (across, up) as shares of a station's half width and height, from the bottom of the right
 * side round to the top: the left side mirrors it. The body tucks in under the sill and rounds a little at the
 * shoulder; a van's cargo box is squarer.
 */
const BODY_RING: Ring = [
  [0.86, 0],
  [1, 0.3],
  [1, 0.72],
  [0.93, 1],
];
const BOX_RING: Ring = [
  [0.97, 0],
  [1, 0.1],
  [1, 0.93],
  [0.93, 1],
];
/** The glasshouse's cross-section, leaning in from the belt line to a roof `roof` as wide (tumblehome). */
const glassRing = (roof: number): Ring => [
  [1, 0],
  [1 - (1 - roof) * 0.45, 0.8],
  [roof, 1],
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

/** A station of a car's shape: x from the tail (0) to the nose (1) as a share of its length, heights as shares of its height, `half` of its half width. */
type ShapeStation = readonly [x: number, bottom: number, top: number, half: number];
/** Which part each face of a band of the glasshouse is: its sides, the edge between the sides and the top (the pillars and roof rails), and its top. */
type GlassBand = readonly [side: number, edge: number, top: number];
/** A lamp pair on one end: its bottom and top as shares of the height, and its inner and outer edge as shares of the half width. */
type LampShape = readonly [low: number, high: number, inner: number, outer: number];

/**
 * A car model's side profile and plan, after a real car, as shares of `CARS.models`' length, width and height so it
 * fits the model's size. `body` runs to the belt line, `glass` is the glasshouse over it with `bands` naming each band
 * between its stations, and a van's `box` is its cargo box up to the roof.
 */
interface CarShape {
  /** The axles from the tail, a truck's three or a trailer's two at its back, and the wheels' radius, of the height. */
  axles: readonly number[];
  wheel: number;
  body: readonly ShapeStation[];
  box?: readonly ShapeStation[];
  glass: readonly ShapeStation[];
  roof: number;
  bands: readonly GlassBand[];
  /** Its head lamps, none on a trailer. */
  head?: LampShape;
  tail: LampShape;
  /** Whether the tail lamps stand on the cargo box's back, a van's, and not on the body's. */
  tailOnBox?: boolean;
}

const { paint: P, glass: G } = CAR_PART;

/**
 * The shapes (#807), after the 2025 Toyota Camry (4,920 x 1,840 x 1,445 mm, wheelbase 2,825), the 2025 Toyota RAV4
 * (4,600 x 1,855 x 1,685, wheelbase 2,690, 194 mm off the ground) and the Ford Transit low roof (5,585 long, 2,088
 * high, wheelbase 3,300), from CarsGuide's and iSeeCars' dimension tables. Where the tables give no figure, such as
 * how the overhang splits or where the belt line runs, the share was read off the cars' side views.
 */
const SHAPES: Record<string, CarShape> = {
  // A three-box sedan: a long hood, a fast windshield, a roof that ends in a sloped back window over a short deck.
  sedan: {
    axles: [0.225, 0.8],
    wheel: 0.235,
    body: [
      [0, 0.22, 0.56, 0.86],
      [0.02, 0.15, 0.63, 0.95],
      [0.12, 0.12, 0.645, 0.99],
      [0.7, 0.12, 0.63, 1],
      [0.9, 0.13, 0.57, 0.97],
      [0.98, 0.16, 0.51, 0.9],
      [1, 0.2, 0.47, 0.84],
    ],
    glass: [
      [0.19, 0.625, 0.645, 0.86],
      [0.35, 0.625, 1, 0.86],
      [0.37, 0.625, 1, 0.86],
      [0.6, 0.625, 1, 0.86],
      [0.75, 0.605, 0.625, 0.86],
    ],
    roof: 0.79,
    // The back window, the C pillar, the side windows under the roof, and the windshield between the A pillars with
    // the front doors' windows reaching forward under them.
    bands: [
      [P, P, G],
      [P, P, P],
      [G, P, P],
      [G, P, G],
    ],
    head: [0.36, 0.44, 0.42, 0.8],
    tail: [0.42, 0.53, 0.5, 0.84],
  },
  // A two-box SUV: higher off the ground, a short tall hood, the roof run out to an upright tailgate.
  suv: {
    axles: [0.21, 0.795],
    wheel: 0.22,
    body: [
      [0, 0.24, 0.6, 0.9],
      [0.015, 0.16, 0.62, 0.97],
      [0.1, 0.14, 0.625, 1],
      [0.72, 0.14, 0.62, 1],
      [0.9, 0.15, 0.585, 0.98],
      [0.985, 0.2, 0.52, 0.9],
      [1, 0.26, 0.47, 0.85],
    ],
    glass: [
      [0.012, 0.6, 0.62, 0.86],
      [0.07, 0.6, 1, 0.86],
      [0.13, 0.6, 1, 0.86],
      [0.6, 0.6, 1, 0.86],
      [0.74, 0.6, 0.62, 0.86],
    ],
    roof: 0.84,
    // The tailgate's window, the D pillar, the side windows, and the windshield.
    bands: [
      [P, P, G],
      [P, P, P],
      [G, P, P],
      [G, P, G],
    ],
    head: [0.38, 0.46, 0.45, 0.82],
    tail: [0.46, 0.56, 0.6, 0.88],
  },
  // A panel van: a short hood under a steep windshield, the cab's door windows, then the cargo box to the roof.
  van: {
    axles: [0.24, 0.83],
    wheel: 0.16,
    body: [
      [0, 0.2, 0.56, 0.95],
      [0.01, 0.16, 0.57, 0.98],
      [0.86, 0.16, 0.55, 0.98],
      [0.95, 0.17, 0.48, 0.94],
      [1, 0.2, 0.4, 0.86],
    ],
    box: [
      [0, 0.2, 0.97, 0.95],
      [0.01, 0.18, 1, 0.98],
      [0.62, 0.18, 1, 0.98],
      [0.63, 0.18, 0.98, 0.95],
    ],
    glass: [
      [0.625, 0.55, 1, 0.9],
      [0.69, 0.55, 1, 0.9],
      [0.86, 0.535, 0.55, 0.9],
    ],
    roof: 0.98,
    // The door windows under the roof, then the windshield and the windows beside its foot.
    bands: [
      [G, P, P],
      [G, P, G],
    ],
    head: [0.3, 0.37, 0.48, 0.8],
    tail: [0.3, 0.52, 0.8, 0.95],
    tailOnBox: true,
  },
  // The trucks (M5.7-15), drawn as a camera 60 m off sees them. A box truck: a low cab-forward cab with its
  // windshield over a short nose, the cargo box behind it to the full height, two axles.
  "box truck": {
    axles: [0.2, 0.84],
    wheel: 0.13,
    body: [
      [0, 0.17, 0.3, 0.9],
      [0.7, 0.17, 0.3, 0.9],
      [0.72, 0.16, 0.5, 0.96],
      [0.94, 0.16, 0.5, 0.96],
      [0.99, 0.18, 0.43, 0.92],
      [1, 0.2, 0.37, 0.86],
    ],
    box: [
      [0, 0.27, 0.99, 0.98],
      [0.006, 0.26, 1, 1],
      [0.7, 0.26, 1, 1],
      [0.706, 0.27, 0.99, 0.98],
    ],
    glass: [
      [0.72, 0.5, 0.72, 0.94],
      [0.82, 0.5, 0.72, 0.94],
      [0.93, 0.49, 0.51, 0.94],
    ],
    roof: 0.92,
    bands: [
      [G, P, P],
      [G, P, G],
    ],
    head: [0.3, 0.38, 0.5, 0.85],
    tail: [0.1, 0.2, 0.75, 0.95],
    tailOnBox: true,
  },
  // A conventional day cab: a long hood, the cab behind it with its side windows and a raked windshield, and the
  // fifth wheel's deck behind the cab over two drive axles.
  tractor: {
    axles: [0.13, 0.29, 0.84],
    wheel: 0.125,
    body: [
      [0, 0.2, 0.3, 0.82],
      [0.34, 0.2, 0.3, 0.82],
      [0.36, 0.16, 0.56, 0.98],
      [0.68, 0.16, 0.56, 0.98],
      [0.71, 0.16, 0.52, 0.92],
      [0.95, 0.16, 0.48, 0.86],
      [1, 0.2, 0.42, 0.8],
    ],
    glass: [
      [0.36, 0.56, 0.97, 0.94],
      [0.5, 0.56, 0.97, 0.94],
      [0.64, 0.56, 0.97, 0.94],
      [0.71, 0.55, 0.57, 0.92],
    ],
    roof: 0.9,
    bands: [
      [P, P, P],
      [G, P, P],
      [G, P, G],
    ],
    head: [0.3, 0.36, 0.55, 0.85],
    tail: [0.22, 0.28, 0.6, 0.85],
  },
  // A 53 ft dry van: a box on a thin underframe, its two axles at the back, its front over the tractor's deck.
  trailer: {
    axles: [0.06, 0.14],
    wheel: 0.12,
    body: [
      [0, 0.24, 0.3, 0.9],
      [1, 0.24, 0.3, 0.9],
    ],
    box: [
      [0, 0.3, 0.99, 0.99],
      [0.003, 0.29, 1, 1],
      [0.997, 0.29, 1, 1],
      [1, 0.3, 0.99, 0.99],
    ],
    glass: [],
    roof: 1,
    bands: [],
    tail: [0.12, 0.2, 0.75, 0.95],
    tailOnBox: true,
  },
};

/**
 * A car of `CARS.models`' size with paint and glass (M5.5-10, reshaped in #807), along +x with its nose at +x,
 * standing on y = 0, after its `SHAPES` entry. The body is lofted through cross-sections that tuck in under the sill
 * and round a little at the shoulder, narrowing toward each end, with bumpers, head and tail lamps and a dark
 * underside. Over it the glasshouse leans in to a painted roof, its windows framed by painted pillars. A van has its
 * cargo box behind the cab. Each vertex carries its `CAR_PART` as `carPart`.
 */
export function paintedCarGeometry(m: { name: string; length: number; width: number; height: number }): BufferGeometry {
  const shape = SHAPES[m.name] ?? (SHAPES["sedan"] as CarShape);
  const b = new CarBuilder();
  const L = m.length;
  const H = m.height;
  const h = m.width / 2;
  const { paint, glass, trim, headLamp, tailLamp } = CAR_PART;
  const station = ([x, bottom, top, half]: ShapeStation): Station => ({ x: (x - 0.5) * L, bottom: bottom * H, top: top * H, half: half * h });
  const body = shape.body.map(station);
  b.loft(body, BODY_RING, (_, k) => (k === BODY_RING.length * 2 - 1 ? trim : paint), paint);
  const box = shape.box?.map(station);
  if (box) b.loft(box, BOX_RING, (_, k) => (k === BOX_RING.length * 2 - 1 ? trim : paint), paint);
  const ring = glassRing(shape.roof);
  b.loft(shape.glass.map(station), ring, (i, k) => {
    const band = shape.bands[i] ?? [paint, paint, paint];
    // Round the ring from the bottom of the right side: its side, its edge, the top, then the left's edge and side.
    const n = ring.length * 2;
    const j = k < ring.length - 1 ? k : k === ring.length - 1 ? -1 : n - 2 - k;
    if (k === n - 1) return glass;
    return j < 0 ? band[2] : j === 0 ? band[0] : band[1];
  });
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
  }
  if (shape.head) {
    const [hl, hh, hi, ho] = shape.head;
    b.lamps(nose.x + 0.006, 1, hl * H, hh * H, hi * nose.half, ho * nose.half, headLamp);
  }
  const back = box ? (box[0] as Station) : tail;
  const [tl, th, ti, to] = shape.tail;
  b.lamps((shape.tailOnBox ? back : tail).x - 0.006, -1, tl * H, th * H, ti * tail.half, to * tail.half, tailLamp);
  const r = shape.wheel * H;
  for (const share of shape.axles) {
    const x = (share - 0.5) * L;
    const sill = Math.min(...body.map((s) => s.bottom));
    for (const side of [1, -1]) {
      b.wheel(x, (side * (m.width - 0.22)) / 2, r, 0.22, side);
      // The wheel arch, dark round the tyre's top on the body's side, and a silver wheel in it.
      const R = r * 1.14;
      const arch: Point[] = [[x + R, sill, 0]];
      for (let k = 0; k <= 6; k++) arch.push([x + R * Math.cos((Math.PI * k) / 6), r + R * Math.sin((Math.PI * k) / 6), 0]);
      arch.push([x - R, sill, 0]);
      const z = side * (h + 0.004);
      b.face(
        arch.map(([px, py]) => [px, py, z] as Point),
        trim,
        [x, r, 0],
      );
      const hub: Point[] = Array.from({ length: 8 }, (_, k) => [x + r * 0.56 * Math.cos((Math.PI * k) / 4), r + r * 0.56 * Math.sin((Math.PI * k) / 4), side * (h + 0.008)]);
      b.face(hub, CAR_PART.wheel, [x, r, 0]);
    }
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
 * With `livery` a part past the wheels' is painted in one of its colours, by `LIVERY_PART`, whatever the instance's paint: a
 * bus's (M6-14), whose own paint is only its band.
 */
export function createCarPaintMaterial(livery?: { body: number; sign: number }): LitMaterial {
  const P = CAR_LOOK.paint;
  const G = CAR_LOOK.glass;
  const T = CAR_LOOK.trim;
  const m = litMaterial();
  m.name = "car paint";
  const instance = varying(attribute<"vec4">("carPaint", "vec4"));
  const part = attribute<"float">("carPart", "float");
  const liveryBody = new Color(livery?.body ?? 0xffffff);
  const liverySign = new Color(livery?.sign ?? 0xffffff);
  const paint = livery ? select(part.greaterThan(LIVERY_PART.sign - 0.5), vec3(liverySign.r, liverySign.g, liverySign.b), select(part.greaterThan(LIVERY_PART.body - 0.5), vec3(liveryBody.r, liveryBody.g, liveryBody.b), instance.xyz)) : instance.xyz;
  const metallic = instance.w;
  const isGlass = part.greaterThan(0.5).and(part.lessThan(1.5));
  const isTrim = part.greaterThan(1.5).and(part.lessThan(2.5));
  const isLamp = part.greaterThan(2.5).and(part.lessThan(4.5));
  const isTail = part.greaterThan(3.5);
  const isWheel = livery ? part.greaterThan(4.5).and(part.lessThan(5.5)) : part.greaterThan(4.5);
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
  const rim = new Color(CAR_LOOK.wheels.colour);
  const lampColour = select(isTail, vec3(tail.r, tail.g, tail.b), vec3(head.r, head.g, head.b));
  const colour = select(isGlass, glassColour, select(isTrim, vec3(trimColour.r, trimColour.g, trimColour.b), select(isWheel, vec3(rim.r, rim.g, rim.b), select(isLamp, lampColour, body))));
  m.colorNode = vec4(colour, 1);
  const paintRoughness = mix(float(P.roughness), float(P.metallicRoughness), metallic);
  const paintMetalness = mix(float(P.metalness), float(P.metallicMetalness), metallic).add(fresnel.mul(P.glancingMetalness));
  setSurface(
    m,
    select(isGlass, float(G.roughness), select(isTrim, float(T.roughness), select(isWheel, float(CAR_LOOK.wheels.roughness), select(isLamp, float(CAR_LOOK.lamps.roughness), paintRoughness)))),
    select(isGlass, mix(float(G.metalness.square), float(G.metalness.glancing), fresnel), select(isTrim.or(isLamp), float(T.metalness), select(isWheel, float(CAR_LOOK.wheels.metalness), paintMetalness))),
  );
  return m;
}

/** Shows `m` at `opacity`, 0 to 1, blended only while it is below 1. */
export function fadeTo(m: LitMaterial, opacity: number): void {
  const a = Math.min(1, Math.max(0, opacity));
  if (a === m.opacity) return;
  const fading = a < 1;
  if (fading !== m.transparent) {
    m.transparent = fading;
    m.needsUpdate = true;
  }
  m.opacity = a;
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

/** An instanced mesh of model `model` of `DRAWN_MODELS` with paint and glass, room for `capacity` cars, its `carPaint` attribute ready. */
export function paintedCarMesh(model: number, material: LitMaterial, capacity: number): InstancedMesh {
  const m = DRAWN_MODELS[model] ?? (DRAWN_MODELS[0] as (typeof DRAWN_MODELS)[number]);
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
  const flat = DRAWN_MODELS.map((m, i) => {
    const mesh = new InstancedMesh(flatGeometry(i), material, CAPACITY);
    mesh.name = `cars ${m.name}`;
    mesh.setColorAt(0, new Color(0xffffff));
    return mesh;
  });
  const paintMaterial = createCarPaintMaterial();
  const painted = DRAWN_MODELS.map((_, i) => paintedCarMesh(i, paintMaterial, CAPACITY));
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
      for (const m of [material, paintMaterial]) fadeTo(m, opacity);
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
