// The city bus (M6-14): a 40 foot low floor transit bus, built in code. A
// pale body with a band in its line's colour along each side under the
// windows, across the back and down the middle of the roof, since the
// camera sees more roof than side.

import type { BusLook, BusModel, BusSurface } from "../theme";

const LENGTH = 12.2;
const WIDTH = 2.55;
const HEIGHT = 3.15;

type P3 = readonly [number, number, number];

class Builder implements BusModel {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly surfaces: BusSurface[] = [];

  /** A flat, convex face through `corners`, in either order, facing the way `out` points. */
  face(corners: readonly P3[], out: P3, surface: BusSurface): void {
    const [a, b, c] = corners as readonly [P3, P3, P3];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]] as [number, number, number];
    const long = Math.hypot(...n);
    let order = corners;
    n = [n[0] / long, n[1] / long, n[2] / long];
    if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) {
      n = [-n[0], -n[1], -n[2]];
      order = [...corners].reverse();
    }
    for (let k = 1; k + 1 < order.length; k++) {
      for (const p of [order[0], order[k], order[k + 1]] as P3[]) {
        this.positions.push(...p);
        this.normals.push(...n);
        this.surfaces.push(surface);
      }
    }
  }

  /** An upright rectangle on side `side` of the bus (1 its doors'), `z` from the middle. */
  side(side: 1 | -1, x0: number, x1: number, y0: number, y1: number, z: number, surface: BusSurface): void {
    this.face([[x0, y0, side * z], [x1, y0, side * z], [x1, y1, side * z], [x0, y1, side * z]], [0, 0, side], surface);
  }

  /** An upright rectangle on the nose (`way` 1) or the tail (-1) at `x`. */
  end(way: 1 | -1, x: number, y0: number, y1: number, z0: number, z1: number, surface: BusSurface): void {
    this.face([[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]], [way, 0, 0], surface);
  }

  /** A flat rectangle facing up at `y`. */
  top(x0: number, x1: number, y: number, z: number, surface: BusSurface): void {
    this.face([[x0, y, -z], [x1, y, -z], [x1, y, z], [x0, y, z]], [0, 1, 0], surface);
  }

  /** A box on the roof, without its underside. */
  pod(x0: number, x1: number, y0: number, y1: number, z: number, surface: BusSurface): void {
    this.side(1, x0, x1, y0, y1, z, surface);
    this.side(-1, x0, x1, y0, y1, z, surface);
    this.end(1, x1, y0, y1, -z, z, surface);
    this.end(-1, x0, y0, y1, -z, z, surface);
    this.top(x0, x1, y1, z, surface);
  }
}

/** Heights up the side: the skirt's foot, the band, the windows, and where the wall leans in to the roof. */
const SILL = 0.32;
const BAND = [0.85, 1.35] as const;
const GLASS = [1.42, 2.5] as const;
const SHOULDER = 2.75;
const ROOF = 2.95;
/** How far the roof's edges and the windshield's head lean in. */
const LEAN = 0.22;
/** A part laid on a wall stands this far proud of it: enough for the depth buffer from a street camera. */
const PROUD = 0.03;

function build(plain: boolean): BusModel {
  const b = new Builder();
  const [back, nose] = [-LENGTH / 2, LENGTH / 2];
  const half = WIDTH / 2;
  const head = nose - LEAN;
  for (const s of [1, -1] as const) {
    // The wall in strips, so the band and the glass are not laid over another face.
    b.side(s, back, nose, SILL, BAND[0], half, "body");
    b.side(s, back, nose, BAND[0], BAND[1], half, "band");
    b.side(s, back, nose, BAND[1], GLASS[0], half, "body");
    b.side(s, back, back + 0.9, GLASS[0], GLASS[1], half, "body");
    b.side(s, back + 0.9, head, GLASS[0], GLASS[1], half, "glass");
    b.face([[head, GLASS[0], s * half], [nose, GLASS[0], s * half], [head, GLASS[1], s * half]], [0, 0, s], "glass");
    b.side(s, back, head, GLASS[1], SHOULDER, half, "body");
    b.face([[back, SHOULDER, s * half], [head, SHOULDER, s * half], [head, ROOF, s * (half - LEAN)], [back, ROOF, s * (half - LEAN)]], [0, 1, s], "body");
  }
  // The roof, its middle in the band's colour.
  const stripe = 0.62;
  b.top(back, head, ROOF, stripe, "band");
  for (const s of [1, -1] as const) b.face([[back, ROOF, s * stripe], [head, ROOF, s * stripe], [head, ROOF, s * (half - LEAN)], [back, ROOF, s * (half - LEAN)]], [0, 1, 0], "body");
  // The nose: the band across it, a windshield that leans back, and the destination sign over it.
  b.end(1, nose, SILL, BAND[0], -half, half, "body");
  b.end(1, nose, BAND[0], BAND[1], -half, half, "band");
  b.end(1, nose, BAND[1], GLASS[0], -half, half, "body");
  b.face([[nose, GLASS[0], -half], [nose, GLASS[0], half], [head, GLASS[1], half], [head, GLASS[1], -half]], [1, 0, 0], "glass");
  const crown: P3[] = [[head, GLASS[1], -half], [head, GLASS[1], half], [head, SHOULDER, half], [head, ROOF, half - LEAN], [head, ROOF, -(half - LEAN)], [head, SHOULDER, -half]];
  b.face(crown, [1, 0, 0], "trim");
  b.end(1, head + PROUD, GLASS[1] + 0.06, ROOF - 0.08, -0.85, 0.85, "sign");
  // The tail: the engine's grille under a band and a small window.
  b.end(-1, back, SILL, BAND[0], -half, half, "body");
  b.end(-1, back, BAND[0], BAND[1], -half, half, "band");
  b.end(-1, back, BAND[1], SHOULDER, -half, half, "body");
  b.face([[back, SHOULDER, -half], [back, SHOULDER, half], [back, ROOF, half - LEAN], [back, ROOF, -(half - LEAN)]], [-1, 0, 0], "body");
  b.end(-1, back - PROUD, 0.45, 0.8, -0.85, 0.85, "trim");
  b.end(-1, back - PROUD, 1.65, 2.35, -0.95, 0.95, "glass");
  for (const s of [1, -1] as const) {
    b.end(1, nose + PROUD, 0.55, 0.78, s * 0.72, s * 1.12, "headLamp");
    b.end(-1, back - PROUD, 0.9, 1.28, s * 0.95, s * 1.15, "tailLamp");
  }
  // The roof's air conditioning and hatch.
  b.pod(back + 1.2, back + 3.6, ROOF, HEIGHT, 0.8, "body");
  b.pod(1.6, 3, ROOF, HEIGHT - 0.05, 0.7, "body");

  const r = 0.48;
  for (const x of [back + 3.1, nose - 2.7]) {
    for (const s of [1, -1] as const) {
      if (plain) {
        b.side(s, x - r, x + r, 0, 0.95, half + PROUD, "trim");
        continue;
      }
      const ring = (radius: number, z: number): P3[] => Array.from({ length: 10 }, (_, k) => [x + radius * Math.cos((Math.PI * k) / 5), r + radius * Math.sin((Math.PI * k) / 5), s * z]);
      // The arch, the tyre in it and its hub.
      const arch: P3[] = [];
      for (let k = 0; k <= 6; k++) arch.push([x + 0.62 * Math.cos((Math.PI * k) / 6), Math.max(SILL, r + 0.56 * Math.sin((Math.PI * k) / 6)), s * (half + PROUD / 2)]);
      b.face(arch, [0, 0, s], "trim");
      b.face(ring(r, half + PROUD), [0, 0, s], "trim");
      b.face(ring(r * 0.55, half + PROUD * 1.6), [0, 0, s], "wheel");
    }
  }
  if (plain) return b;
  // The pillars between the windows, and the two doors on the kerb side.
  for (const s of [1, -1] as const) for (let x = back + 2.4; x < head - 1; x += 1.55) b.side(s, x - 0.05, x + 0.05, GLASS[0], GLASS[1], half + PROUD, "trim");
  for (const [x0, x1] of [[nose - 1.75, nose - 0.65], [-0.9, 0.5]] as const) {
    b.side(1, x0 - 0.08, x1 + 0.08, SILL + 0.02, 2.62, half + PROUD, "trim");
    const mid = (x0 + x1) / 2;
    b.side(1, x0, mid - 0.03, SILL + 0.12, 2.52, half + PROUD * 2, "glass");
    b.side(1, mid + 0.03, x1, SILL + 0.12, 2.52, half + PROUD * 2, "glass");
  }
  // The mirrors.
  for (const s of [1, -1] as const) {
    b.end(1, nose + 0.18, 1.75, 2.3, s * (half + 0.02), s * (half + 0.22), "trim");
    b.end(-1, nose + 0.17, 1.75, 2.3, s * (half + 0.02), s * (half + 0.22), "trim");
  }
  return b;
}

export const CITY_BUS: BusLook = { length: LENGTH, width: WIDTH, height: HEIGHT, body: 0xf1f3f4, sign: 0xffb02e, model: build };
