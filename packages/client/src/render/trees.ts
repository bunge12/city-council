// The one tree model (M5.5-08): trees with bark and a canopy of leaf cards,
// for the forests now and for yards and streets later (issues #662 and
// #663). Each species is grown once from a fixed seed into a skeleton of
// trunk, limbs, branches and twigs, and drawn at three levels of detail:
// bark tubes and a leaf card on every twig near the camera, larger cards on
// the branches further out, and cards round the crown's shell at a distance.
// One material draws the bark and the leaves of every species, the leaves
// alpha-tested from a leaf atlas drawn once on a canvas, whose mipmaps keep
// each tile's coverage so a far crown does not thin out. Crown normals and
// occlusion are baked into the geometry, so a crown shades as one leafy mass.
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/trees.js and createTreeMaterial in js/tsl-materials.js, MIT License,
// Copyright (c) 2026 Mr.doob (the license in full in slop-newyork-license.txt).
// Changed: typed for three.js 0.187; an atlas of 4 x 2 tiles of 256 pixels
// in place of 2 x 2 of 512; a spruce and its needles, and a far clump of
// needles, written here, since Slop New York has no conifers; a wind of our
// own (`SWAY`, issue #668) in place of its; no tree field, cells or per-tree levels, since the
// decoration layer (decor-meshes.ts) draws each chunk at one level; no
// clearance against buildings, since forest trees stand off roads and lots
// by the decoration mask; no translucency lighting model or street-canyon
// occlusion; the tint as the mesh's instance colour, and the bark's kind in
// the vertices; and its hashes through sin replaced by the seeded generator.

import { attribute, color, distance, float, frontFacing, mix, modelWorldMatrix, normalViewGeometry, positionLocal, sin, smoothstep, step, texture, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import {
  Box3,
  BufferGeometry,
  ClampToEdgeWrapping,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  PropertyNode,
  Quaternion,
  RGBAFormat,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  UnsignedByteType,
  Vector3,
  type Node,
} from "three/webgpu";
import { litMaterial, type LitMaterial } from "./materials";
import { tableNoise } from "./noise";
import { SWAY, WIND } from "./config";

type Rng = () => number;

/** mulberry32: numbers in [0, 1) from a 32-bit seed, the same on every machine. */
export function mulberry32(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// =============================================================================
// 1. The leaf atlas: 4 x 2 tiles of leaf sprays drawn in metres and fitted to
//    their tile. 0 London plane, 1 honey locust, 2 American elm, 3 spruce,
//    4 a far broadleaf clump, 5 a far conifer clump (whole-crown cards of the
//    far level). Texels: r leaf brightness, g a hue jitter per leaf, b the
//    twig and stalk mask, a coverage.
// =============================================================================

const COLS = 4;
const ROWS = 2;
const TILE = 256;
const ATLAS_W = COLS * TILE;
const ATLAS_H = ROWS * TILE;
/** Pixels kept clear round every tile, so mip levels do not bleed between tiles. */
const GUTTER = 4;
const TILE_FAR_BROADLEAF = 4;
const TILE_FAR_CONIFER = 5;
const TILES = 6;
const FAR_TILES = new Set([TILE_FAR_BROADLEAF, TILE_FAR_CONIFER]);
const tileOrigin = (k: number): [number, number] => [(k % COLS) * TILE, Math.floor(k / COLS) * TILE];

type P2 = [number, number];
type Prim =
  | { type: "twig"; pts: P2[]; w0: number; w1: number }
  | { type: "stalk"; pts: P2[]; w: number }
  | { type: "oval"; p: P2; a: number; len: number; wid: number; skew?: number; t: number }
  | { type: "palmate"; p: P2; a: number; len: number; t: number };

/** The sprays of each tile, from one generator, in metres: x right, y up from the card's attachment point. */
function buildSprays(rng: Rng): Prim[][] {
  const R = (a: number, b: number) => a + (b - a) * rng();
  // A curving twig from (x, y) at angle a off vertical, len metres long, curling by `curl` radians over its length.
  const twig = (x: number, y: number, a: number, len: number, curl: number, segs = 12): P2[] => {
    const pts: P2[] = [[x, y]];
    let ang = a;
    for (let i = 1; i <= segs; i++) {
      ang += curl / segs + R(-0.035, 0.035);
      const p = pts[i - 1] as P2;
      pts.push([p[0] + (Math.sin(ang) * len) / segs, p[1] + (Math.cos(ang) * len) / segs]);
    }
    return pts;
  };
  // The point and direction at arc fraction t of a polyline.
  const at = (pts: P2[], t: number): { p: P2; a: number } => {
    const f = Math.min(pts.length - 1.001, t * (pts.length - 1));
    const i = Math.floor(f);
    const k = f - i;
    const a = pts[i] as P2;
    const b = pts[i + 1] as P2;
    return { p: [lerp(a[0], b[0], k), lerp(a[1], b[1], k)], a: Math.atan2(b[0] - a[0], b[1] - a[1]) };
  };

  const sprays: Prim[][] = [];

  // 0. London plane: four or five twigs fanning out, big palmate leaves on long stalks, alternating along them.
  {
    const prims: Prim[] = [];
    const n = 5;
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n - 0.5;
      const pts = twig(f * 0.08, 0, f * 1.55 + R(-0.1, 0.1), R(0.62, 0.8) * (1 - Math.abs(f) * 0.32), f * 0.6);
      prims.push({ type: "twig", pts, w0: 0.016, w1: 0.006 });
      let side = rng() < 0.5 ? 1 : -1;
      for (let t = R(0.18, 0.26); t < 0.97; t += R(0.15, 0.19)) {
        const { p, a } = at(pts, t);
        side = -side;
        const la = a + side * R(0.55, 1.05);
        const len = R(0.17, 0.23) * (1 - t * 0.25);
        const stalk = len * 0.32;
        const q: P2 = [p[0] + Math.sin(la) * stalk, p[1] + Math.cos(la) * stalk];
        prims.push({ type: "stalk", pts: [p, q], w: 0.006 });
        prims.push({ type: "palmate", p: q, a: la + R(-0.25, 0.25), len, t });
      }
      const tip = at(pts, 1);
      prims.push({ type: "palmate", p: tip.p, a: tip.a + R(-0.2, 0.2), len: R(0.15, 0.19), t: 1 });
    }
    sprays.push(prims);
  }

  // 1. Honey locust: slender twigs bearing feathery compound fronds of tiny paired leaflets.
  {
    const prims: Prim[] = [];
    const n = 3;
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n - 0.5;
      const pts = twig(0, 0, f * 1.3 + R(-0.1, 0.1), R(0.5, 0.62), f * 0.5);
      prims.push({ type: "twig", pts, w0: 0.012, w1: 0.005 });
      let side = rng() < 0.5 ? 1 : -1;
      for (let t = R(0.12, 0.2); t <= 1.0; t += R(0.2, 0.26)) {
        const { p, a } = at(pts, Math.min(t, 1));
        side = -side;
        const fa = a + side * R(0.35, 0.8);
        const rachis = twig(p[0], p[1], fa, R(0.26, 0.36), side * R(-0.3, 0.1), 8);
        prims.push({ type: "stalk", pts: rachis, w: 0.004 });
        for (let s = 0.12; s < 0.98; s += 0.07) {
          const r = at(rachis, s);
          for (const sd of [-1, 1]) prims.push({ type: "oval", p: r.p, a: r.a + sd * R(1.0, 1.35), len: R(0.032, 0.042), wid: 0.38, t: Math.min(1, t + s * 0.3) });
        }
        const end = at(rachis, 1);
        prims.push({ type: "oval", p: end.p, a: end.a, len: 0.036, wid: 0.38, t: 1 });
      }
    }
    sprays.push(prims);
  }

  // 2. American elm: zigzag twigs, drooping a little, with two ranks of oval, pointed, lopsided leaves.
  {
    const prims: Prim[] = [];
    const n = 5;
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n - 0.5;
      const pts = twig(f * 0.06, 0, f * 1.6 + R(-0.1, 0.1), R(0.5, 0.66) * (1 - Math.abs(f) * 0.25), f * 0.9, 14);
      prims.push({ type: "twig", pts, w0: 0.012, w1: 0.004 });
      let side = rng() < 0.5 ? 1 : -1;
      for (let t = R(0.1, 0.16); t < 0.97; t += R(0.085, 0.11)) {
        const { p, a } = at(pts, t);
        side = -side;
        prims.push({ type: "oval", p, a: a + side * R(0.6, 1.0), len: R(0.1, 0.13) * (1 - t * 0.2), wid: 0.5, skew: side * 0.12, t });
      }
      const tip = at(pts, 1);
      prims.push({ type: "oval", p: tip.p, a: tip.a, len: 0.09, wid: 0.48, t: 1 });
    }
    sprays.push(prims);
  }

  // 3. Spruce (written here): a flat spray of side shoots off one stem, dense with short needles on both sides.
  {
    const prims: Prim[] = [];
    const stem = twig(0, 0, R(-0.05, 0.05), R(0.62, 0.7), R(-0.1, 0.1), 14);
    prims.push({ type: "twig", pts: stem, w0: 0.014, w1: 0.006 });
    const shoots: P2[][] = [stem];
    let side = rng() < 0.5 ? 1 : -1;
    for (let t = R(0.12, 0.18); t < 0.85; t += R(0.12, 0.16)) {
      const { p, a } = at(stem, t);
      side = -side;
      const shoot = twig(p[0], p[1], a + side * R(0.7, 1.0), R(0.22, 0.3) * (1 - t * 0.4), side * R(0.1, 0.3), 8);
      prims.push({ type: "twig", pts: shoot, w0: 0.008, w1: 0.004 });
      shoots.push(shoot);
    }
    for (const shoot of shoots) {
      for (let s = 0.04; s < 1; s += 0.045) {
        const r = at(shoot, s);
        for (const sd of [-1, 1]) prims.push({ type: "oval", p: r.p, a: r.a + sd * R(0.75, 1.15), len: R(0.045, 0.06), wid: 0.2, t: s });
      }
    }
    sprays.push(prims);
  }

  // 4. A far broadleaf clump: a ragged, roundish mass of leaves, one card standing for a whole section of a distant crown.
  // 5. A far conifer clump (written here): the same, of short dark needles.
  for (const needles of [false, true]) {
    const prims: Prim[] = [];
    const lobes = Array.from({ length: 7 }, () => ({ a: R(0, Math.PI * 2), r: R(0.75, 1.0), w: R(0.5, 0.9) }));
    const edge = (ang: number) =>
      1.25 * lobes.reduce((m, l) => Math.max(m, l.r * Math.cos(Math.min(Math.PI / 2, Math.abs(((ang - l.a + Math.PI * 3) % (Math.PI * 2)) - Math.PI) / l.w))), 0.6);
    const count = needles ? 900 : 520;
    for (let k = 0; k < count; k++) {
      const ang = R(0, Math.PI * 2);
      const rr = Math.sqrt(rng()) * edge(ang);
      const p: P2 = [Math.cos(ang) * rr, 1.3 + Math.sin(ang) * rr];
      const t = Math.min(1, Math.max(0, (p[1] - 0.2) / 2.2));
      prims.push(needles ? { type: "oval", p, a: R(-Math.PI, Math.PI), len: R(0.12, 0.16), wid: 0.22, t } : { type: "oval", p, a: R(-Math.PI, Math.PI), len: R(0.16, 0.22), wid: 0.55, t });
    }
    sprays.push(prims);
  }
  return sprays;
}

/** The bounding box of a spray in metres, with leaves taken as discs round their centre. */
function sprayBounds(prims: Prim[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number, r = 0) => {
    minX = Math.min(minX, x - r);
    maxX = Math.max(maxX, x + r);
    minY = Math.min(minY, y - r);
    maxY = Math.max(maxY, y + r);
  };
  for (const q of prims) {
    if (q.type === "twig" || q.type === "stalk") for (const p of q.pts) add(p[0], p[1]);
    else add(q.p[0] + Math.sin(q.a) * q.len * 0.5, q.p[1] + Math.cos(q.a) * q.len * 0.5, q.len * 0.62);
  }
  return { minX, maxX, minY, maxY };
}

/** How each tile's spray fits it: pixels a metre, where its attachment point lands, and the card's side in metres. */
interface TileFit {
  scale: number;
  cx: number;
  by: number;
  metres: number;
}

/** The sprays and how each fits its tile: the attachment point at the bottom middle, a far clump centred, the widest extent at the gutter. */
function fitSprays(): { sprays: Prim[][]; fits: TileFit[]; rng: Rng } {
  const rng = mulberry32(20261015);
  const sprays = buildSprays(rng);
  const room = TILE - 2 * GUTTER;
  const fits = sprays.map((prims, k) => {
    const b = sprayBounds(prims);
    const [ox, oy] = tileOrigin(k);
    if (FAR_TILES.has(k)) {
      const scale = room / Math.max(b.maxX - b.minX, b.maxY - b.minY);
      return { scale, cx: ox + TILE / 2 - ((b.minX + b.maxX) / 2) * scale, by: oy + TILE / 2 + ((b.minY + b.maxY) / 2) * scale, metres: room / scale };
    }
    const scale = Math.min(room / 2 / Math.max(-b.minX, b.maxX), room / Math.max(b.maxY, 0.01));
    return { scale, cx: ox + TILE / 2, by: oy + TILE - GUTTER, metres: room / scale };
  });
  return { sprays, fits, rng };
}

/** Each tile's card side in metres: what a card of size 1 shows. Worked out without drawing, so the models build in Node. */
export function tileMetres(): number[] {
  return fitSprays().fits.map((f) => f.metres);
}

/** A 2D canvas to draw the atlas on. */
function canvas2d(): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
  if (typeof OffscreenCanvas !== "undefined") {
    const c = new OffscreenCanvas(ATLAS_W, ATLAS_H).getContext("2d", { willReadFrequently: true });
    if (c) return c;
  }
  const el = document.createElement("canvas");
  el.width = ATLAS_W;
  el.height = ATLAS_H;
  const c = el.getContext("2d", { willReadFrequently: true });
  if (!c) throw new Error("no 2D canvas for the leaf atlas");
  return c;
}

/** Draws the leaf atlas, with its mip chain. Needs a canvas: the browser's, not Node's. */
export function createLeafAtlas(): DataTexture {
  type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  const col = canvas2d(); // r leaf brightness, g hue jitter, b twig mask
  const cov = canvas2d(); // coverage
  // The mean leaf value under the empty texels, so filtering never pulls black or twig brown into the leaf edges.
  col.fillStyle = "rgb(170, 128, 0)";
  col.fillRect(0, 0, ATLAS_W, ATLAS_H);
  for (const c of [col, cov]) {
    c.lineCap = "round";
    c.lineJoin = "round";
  }
  const { sprays, fits, rng } = fitSprays();
  const R = (a: number, b: number) => a + (b - a) * rng();

  sprays.forEach((prims, k) => {
    const { scale: s, cx, by } = fits[k] as TileFit;
    const X = (p: P2) => cx + p[0] * s;
    const Y = (p: P2) => by - p[1] * s;
    // The canvas point (u along, v across) of a leaf from P at angle a, L long and W wide.
    const frame = (P: P2, a: number, L: number, W: number) => {
      const d = [Math.sin(a), -Math.cos(a)] as const;
      const x0 = X(P);
      const y0 = Y(P);
      return (u: number, v: number): P2 => [x0 + d[0] * u * L * s - d[1] * v * W * s, y0 + d[1] * u * L * s + d[0] * v * W * s];
    };
    type Frame = ReturnType<typeof frame>;
    const ovalPath = (c: Ctx, f: Frame, skew = 0) => {
      c.moveTo(...f(0, 0));
      c.bezierCurveTo(...f(0.05, 0.6 + skew), ...f(0.6, 0.62), ...f(1, 0));
      c.bezierCurveTo(...f(0.6, -0.62), ...f(0.05, -0.6 + skew), ...f(0, 0));
    };
    const halfPath = (c: Ctx, f: Frame, skew = 0) => {
      c.moveTo(...f(0, 0));
      c.bezierCurveTo(...f(0.05, 0.6 + skew), ...f(0.6, 0.62), ...f(1, 0));
      c.closePath();
    };
    // The same path on both canvases: the data colour on one, white coverage on the other.
    const fill = (path: (c: Ctx) => void, rgb: string) => {
      for (const [c, style] of [
        [col, rgb],
        [cov, "#fff"],
      ] as const) {
        c.beginPath();
        path(c);
        c.fillStyle = style;
        c.fill();
      }
    };
    const stroke = (pts: P2[], w0: number, w1: number, rgb: string) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const w = Math.max(0.8, lerp(w0, w1, i / (pts.length - 1)) * s);
        for (const [c, style] of [
          [col, rgb],
          [cov, "#fff"],
        ] as const) {
          c.beginPath();
          c.moveTo(X(pts[i] as P2), Y(pts[i] as P2));
          c.lineTo(X(pts[i + 1] as P2), Y(pts[i + 1] as P2));
          c.lineWidth = w;
          c.strokeStyle = style;
          c.stroke();
        }
      }
    };
    // Brighter toward the sunlit outer end of the spray, a few darker or older leaves.
    const leafRGB = (t: number): [number, number] => [Math.min(255, Math.round(255 * R(0.6, 0.9) * (0.8 + 0.2 * t))), Math.round(255 * rng())];
    const rgb = (r: number, g: number, bl = 0) => `rgb(${r}, ${g}, ${bl})`;

    for (const q of prims) {
      if (q.type === "twig") stroke(q.pts, q.w0, q.w1, rgb(110, 128, 255));
      else if (q.type === "stalk") stroke(q.pts, q.w, q.w * 0.7, rgb(120, 128, 150));
      else if (q.type === "oval") {
        const [r, g] = leafRGB(q.t);
        const f = frame(q.p, q.a, q.len, q.len * q.wid);
        fill((c) => ovalPath(c, f, q.skew ?? 0), rgb(r, g));
        if (q.len * s > 9) {
          // One half of the blade a little darker, folded along the midrib.
          col.beginPath();
          halfPath(col, f, q.skew ?? 0);
          col.fillStyle = rgb(Math.round(r * 0.84), g);
          col.fill();
        }
      } else {
        // Five pointed lobes from the blade's centre: the main one, two side ones and two small ones at the base.
        const [r, g] = leafRGB(q.t);
        const L = q.len;
        const cP: P2 = [q.p[0] + Math.sin(q.a) * L * 0.22, q.p[1] + Math.cos(q.a) * L * 0.22];
        const lobes = [
          [0, 0.78, 0.36],
          [0.85, 0.62, 0.34],
          [-0.85, 0.62, 0.34],
          [1.65, 0.34, 0.36],
          [-1.65, 0.34, 0.36],
        ] as const;
        lobes.forEach(([da, ll, ww], li) => {
          const f = frame(cP, q.a + da + R(-0.08, 0.08), L * ll, L * ll * ww);
          const shade = li === 0 ? 1 : da > 0 ? 0.88 : 0.95;
          fill((c) => ovalPath(c, f), rgb(Math.round(r * shade), g));
        });
        fill((c) => c.arc(X(cP), Y(cP), L * 0.24 * s, 0, Math.PI * 2), rgb(Math.round(r * 0.96), g));
      }
    }
  });

  // The colour data and the coverage make level 0, then a mip chain whose alpha keeps each tile's coverage.
  const data = col.getImageData(0, 0, ATLAS_W, ATLAS_H).data;
  const mask = cov.getImageData(0, 0, ATLAS_W, ATLAS_H).data;
  const level0 = new Uint8Array(ATLAS_W * ATLAS_H * 4);
  for (let i = 0; i < level0.length; i += 4) {
    level0[i] = data[i] ?? 0;
    level0[i + 1] = data[i + 1] ?? 0;
    level0[i + 2] = data[i + 2] ?? 0;
    level0[i + 3] = mask[i + 3] ?? 0;
  }
  const tex = new DataTexture(level0, ATLAS_W, ATLAS_H, RGBAFormat, UnsignedByteType);
  tex.mipmaps = coverageMips(level0, ATLAS_W, ATLAS_H);
  tex.generateMipmaps = false;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = NoColorSpace;
  tex.flipY = false;
  tex.needsUpdate = true;
  tex.name = "leaf atlas";
  return tex;
}

/** One level of a mip chain. */
export interface MipLevel {
  data: Uint8Array;
  width: number;
  height: number;
}

/**
 * A box-filtered mip chain of an RGBA image of `COLS` x `ROWS` tiles, whose
 * alpha is rescaled per tile so the share of texels at or over the
 * alpha-test cutoff stays as it is at level 0. Otherwise alpha-tested
 * foliage thins out and vanishes with distance. Once a tile is under a
 * texel, the whole level keeps the mean share.
 */
export function coverageMips(level0: Uint8Array, width: number, height: number, cutoff = 128): MipLevel[] {
  const levels: MipLevel[] = [{ data: level0, width, height }];
  const tileW = width / COLS;
  const tileH = height / ROWS;
  const target: number[] = [];
  for (let ty = 0; ty < ROWS; ty++) {
    for (let tx = 0; tx < COLS; tx++) {
      let n = 0;
      for (let y = ty * tileH; y < (ty + 1) * tileH; y++) for (let x = tx * tileW; x < (tx + 1) * tileW; x++) if ((level0[(y * width + x) * 4 + 3] ?? 0) >= cutoff) n++;
      target.push(n / (tileW * tileH));
    }
  }
  const used = target.slice(0, TILES);
  const meanTarget = used.reduce((a, b) => a + b, 0) / used.length;
  let src = level0;
  let w = width;
  let h = height;
  const hist = new Uint32Array(256);
  while (w > 1 || h > 1) {
    const nw = Math.max(1, w >> 1);
    const nh = Math.max(1, h >> 1);
    const dst = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const x0 = Math.min(w - 1, 2 * x);
        const x1 = Math.min(w - 1, 2 * x + 1);
        const y0 = Math.min(h - 1, 2 * y);
        const y1 = Math.min(h - 1, 2 * y + 1);
        const o = (y * nw + x) * 4;
        for (let c = 0; c < 4; c++) {
          const sum = (src[(y0 * w + x0) * 4 + c] ?? 0) + (src[(y0 * w + x1) * 4 + c] ?? 0) + (src[(y1 * w + x0) * 4 + c] ?? 0) + (src[(y1 * w + x1) * 4 + c] ?? 0);
          dst[o + c] = (sum + 2) >> 2;
        }
      }
    }
    const tiled = nw >= COLS && nh >= ROWS;
    const cols = tiled ? COLS : 1;
    const rows = tiled ? ROWS : 1;
    const tw = nw / cols;
    const th = nh / rows;
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const want = (tiled ? (target[ty * COLS + tx] ?? 0) : meanTarget) * tw * th;
        if (want <= 0) continue;
        hist.fill(0);
        for (let y = ty * th; y < (ty + 1) * th; y++) for (let x = tx * tw; x < (tx + 1) * tw; x++) {
            const a = dst[(y * nw + x) * 4 + 3] ?? 0;
            hist[a] = (hist[a] ?? 0) + 1;
          }
        let acc = 0;
        let aStar = 255;
        for (let a = 255; a >= 1; a--) {
          acc += hist[a] ?? 0;
          if (acc >= want) {
            aStar = a;
            break;
          }
        }
        const scale = cutoff / Math.max(aStar, 1);
        if (Math.abs(scale - 1) < 0.01) continue;
        for (let y = ty * th; y < (ty + 1) * th; y++) {
          for (let x = tx * tw; x < (tx + 1) * tw; x++) {
            const i = (y * nw + x) * 4 + 3;
            dst[i] = Math.min(255, Math.round((dst[i] ?? 0) * scale));
          }
        }
      }
    }
    levels.push({ data: dst, width: nw, height: nh });
    src = dst;
    w = nw;
    h = nh;
  }
  return levels;
}

// =============================================================================
// 2. Species: trunk (radius, top, lean), scaffold limbs (count, heights up
//    the trunk, tilt off vertical and length from the lowest limb to the
//    highest), branches and twigs (count, span along the parent, angle off
//    it, length as a share of the parent or in metres), bending per metre
//    (up toward the sky, out away from the trunk, droop down toward the
//    tips), leaf cards per twig, the bark, and the tints a tree picks between
//    (sRGB).
// =============================================================================

interface Bend {
  up: number;
  out: number;
  droop: number;
  jitter: number;
}

interface Species {
  name: "plane" | "locust" | "elm" | "spruce";
  tile: number;
  farTile: number;
  /** 0 the plane's flaking bark, 1 furrowed. */
  bark: number;
  trunk: { r: number; top: number; lean: number; segs: number };
  limbs: Bend & { n: number; y: [number, number]; tilt: [number, number]; len: [number, number]; r: number; segs: number };
  branches: Bend & { n: number; t: [number, number]; angle: [number, number]; len: [number, number]; segs: number };
  twigs: Bend & { n: number; t: [number, number]; angle: [number, number]; len: [number, number]; segs: number };
  cards: { perTwig: number; scale: [number, number]; droop: number };
  tints: readonly number[];
}

/** The species, in the order `TreeSpecies` names them. Scale 1 is a mature tree; the decoration scales each to its height. */
const SPECIES: readonly Species[] = [
  {
    // London plane: a tall clear trunk with heavy ascending limbs, a broad rounded crown of big leaves.
    name: "plane",
    tile: 0,
    farTile: TILE_FAR_BROADLEAF,
    bark: 0,
    trunk: { r: 0.3, top: 8.6, lean: 0.04, segs: 8 },
    limbs: { n: 6, y: [3.4, 7.4], tilt: [1.0, 0.36], len: [4.6, 2.8], r: 0.62, up: 0.07, out: 0, droop: 0, jitter: 0.07, segs: 6 },
    branches: { n: 4, t: [0.3, 0.98], angle: [0.55, 0.95], len: [0.62, 0.42], up: 0.06, out: 0.02, droop: 0, jitter: 0.1, segs: 4 },
    twigs: { n: 3, t: [0.3, 1.0], angle: [0.6, 1.05], len: [1.15, 0.75], up: 0.02, out: 0, droop: 0.04, jitter: 0.12, segs: 2 },
    cards: { perTwig: 2, scale: [0.85, 1.1], droop: 0.05 },
    tints: [0x4b6a29, 0x5a7a2f, 0x3f5e25],
  },
  {
    // Honey locust: a slim trunk forking into spreading, zigzag limbs, an open layered crown of feathery fronds.
    name: "locust",
    tile: 1,
    farTile: TILE_FAR_BROADLEAF,
    bark: 1,
    trunk: { r: 0.19, top: 5.4, lean: 0.07, segs: 7 },
    limbs: { n: 5, y: [2.6, 5.0], tilt: [1.12, 0.55], len: [4.2, 2.8], r: 0.68, up: 0.04, out: 0, droop: 0, jitter: 0.16, segs: 6 },
    branches: { n: 4, t: [0.3, 0.98], angle: [0.6, 1.05], len: [0.6, 0.42], up: 0.03, out: 0.03, droop: 0.02, jitter: 0.16, segs: 4 },
    twigs: { n: 3, t: [0.3, 1.0], angle: [0.55, 1.0], len: [1.0, 0.65], up: 0, out: 0, droop: 0.06, jitter: 0.14, segs: 2 },
    cards: { perTwig: 2, scale: [0.85, 1.1], droop: 0.1 },
    tints: [0x7b8c33, 0x8d9b3d, 0x6c7f2d],
  },
  {
    // American elm: a trunk forking low into upright limbs that arch outward, a tall vase with drooping twigs.
    name: "elm",
    tile: 2,
    farTile: TILE_FAR_BROADLEAF,
    bark: 1,
    trunk: { r: 0.28, top: 4.3, lean: 0.03, segs: 6 },
    limbs: { n: 5, y: [3.3, 4.1], tilt: [0.36, 0.22], len: [7.4, 7.0], r: 0.6, up: 0, out: 0.075, droop: 0, jitter: 0.06, segs: 7 },
    branches: { n: 5, t: [0.35, 1.0], angle: [0.5, 0.85], len: [0.44, 0.3], up: 0, out: 0.05, droop: 0.07, jitter: 0.1, segs: 4 },
    twigs: { n: 3, t: [0.3, 1.0], angle: [0.5, 0.95], len: [1.3, 0.85], up: 0, out: 0, droop: 0.16, jitter: 0.12, segs: 2 },
    cards: { perTwig: 2, scale: [0.85, 1.1], droop: 0.4 },
    tints: [0x44622a, 0x53702e, 0x3a5724],
  },
  {
    // Spruce (written here): a straight trunk to the top, whorls of near-level limbs that shorten upward, drooping at the tips.
    name: "spruce",
    tile: 3,
    farTile: TILE_FAR_CONIFER,
    bark: 1,
    trunk: { r: 0.24, top: 15, lean: 0.01, segs: 10 },
    limbs: { n: 22, y: [1.4, 14.2], tilt: [1.72, 1.15], len: [3.1, 0.9], r: 0.4, up: 0.02, out: 0, droop: 0.05, jitter: 0.05, segs: 4 },
    branches: { n: 3, t: [0.25, 0.95], angle: [0.7, 1.05], len: [0.5, 0.35], up: 0, out: 0.02, droop: 0.08, jitter: 0.08, segs: 3 },
    twigs: { n: 2, t: [0.3, 1.0], angle: [0.6, 1.0], len: [0.7, 0.45], up: 0, out: 0, droop: 0.12, jitter: 0.1, segs: 2 },
    cards: { perTwig: 3, scale: [1.5, 1.9], droop: 0.25 },
    tints: [0x2c4a2c, 0x34553a, 0x26402a],
  },
];

export type TreeSpecies = Species["name"];
export const TREE_SPECIES: readonly TreeSpecies[] = SPECIES.map((s) => s.name);

/** The tints a species' trees pick between, as sRGB hex. */
export function speciesTints(species: TreeSpecies): readonly number[] {
  return speciesOf(species).tints;
}

function speciesOf(name: TreeSpecies): Species {
  const s = SPECIES.find((sp) => sp.name === name);
  if (!s) throw new Error(`no tree species ${name}`);
  return s;
}

// =============================================================================
// 3. The skeleton.
// =============================================================================

interface Branch {
  pts: Vector3[];
  rad: number[];
  len: number;
  level: number;
  ts: number[];
}

/** A unit vector `angle` off `dir`, turned `azimuth` round it. */
function deflect(dir: Vector3, angle: number, azimuth: number): Vector3 {
  const ref = Math.abs(dir.y) < 0.95 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const u = new Vector3().crossVectors(dir, ref).normalize();
  const w = new Vector3().crossVectors(dir, u);
  return dir
    .clone()
    .multiplyScalar(Math.cos(angle))
    .addScaledVector(u, Math.sin(angle) * Math.cos(azimuth))
    .addScaledVector(w, Math.sin(angle) * Math.sin(azimuth))
    .normalize();
}

/**
 * A branch as a polyline from p0 along dir, len metres in segs steps (or at
 * the given length fractions), bending per metre toward the sky, away from
 * the trunk and down toward its tip, with some wander.
 */
function growBranch(p0: Vector3, dir: Vector3, len: number, r0: number, r1: number, segs: number, bend: Bend, rng: Rng, level: number, schedule: number[] | null = null): Branch {
  const ts = schedule ?? Array.from({ length: segs + 1 }, (_, i) => i / segs);
  const pts = [p0.clone()];
  const rad = [r0];
  const d = dir.clone();
  const p = p0.clone();
  const out = new Vector3();
  for (let i = 1; i < ts.length; i++) {
    const t = ts[i] ?? 1;
    const stepLen = (t - (ts[i - 1] ?? 0)) * len;
    out.set(p.x, 0, p.z);
    if (out.lengthSq() > 1e-6) out.normalize();
    d.x += out.x * bend.out * stepLen + (rng() - 0.5) * bend.jitter;
    d.y += (bend.up - bend.droop * t * 2.0) * stepLen + (rng() - 0.5) * bend.jitter * 0.6;
    d.z += out.z * bend.out * stepLen + (rng() - 0.5) * bend.jitter;
    d.normalize();
    p.addScaledVector(d, stepLen);
    pts.push(p.clone());
    rad.push(r0 + (r1 - r0) * Math.pow(t, 0.8));
  }
  return { pts, rad, len, level, ts };
}

/** The point, direction and radius at length fraction t of a branch. */
function along(b: Branch, t: number): { p: Vector3; d: Vector3; r: number } {
  const ts = b.ts;
  let i = 0;
  while (i < ts.length - 2 && (ts[i + 1] ?? 1) < t) i++;
  const t0 = ts[i] ?? 0;
  const t1 = ts[i + 1] ?? 1;
  const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  const a = b.pts[i] as Vector3;
  const c = b.pts[i + 1] as Vector3;
  return { p: a.clone().lerp(c, k), d: c.clone().sub(a).normalize(), r: lerp(b.rad[i] ?? 0, b.rad[i + 1] ?? 0, k) };
}

function growTree(sp: Species, seed: number): Branch[] {
  const rng = mulberry32(seed);
  const R = (a: number, b: number) => a + (b - a) * rng();
  const branches: Branch[] = [];
  const still: Bend = { up: 0, out: 0, droop: 0, jitter: 0.025 };

  // The trunk: leaning a little, flaring at the root, tapering to a slim top.
  const T = sp.trunk;
  const lean = R(0, Math.PI * 2);
  const trunkDir = new Vector3(Math.cos(lean) * T.lean, 1, Math.sin(lean) * T.lean).normalize();
  const schedule = [0, 0.03, 0.08];
  for (let i = 1; i <= T.segs; i++) schedule.push(0.08 + (0.92 * i) / T.segs);
  const trunk = growBranch(new Vector3(0, 0, 0), trunkDir, T.top, T.r, T.r * 0.3, T.segs, still, rng, 0, schedule);
  trunk.rad = trunk.rad.map((r, i) => r * (1 + 0.75 * Math.exp(-((trunk.ts[i] ?? 0) * T.top) / 0.28)));
  branches.push(trunk);

  // Scaffold limbs spiralling up the trunk by the golden angle, branches along each limb, twigs along each branch.
  const L = sp.limbs;
  const B = sp.branches;
  const W = sp.twigs;
  let az = R(0, Math.PI * 2);
  for (let i = 0; i < L.n; i++) {
    const f = L.n > 1 ? i / (L.n - 1) : 0;
    const y = lerp(L.y[0], L.y[1], f) + R(-0.25, 0.25);
    const base = along(trunk, Math.min(0.98, y / T.top));
    az += 2.39996 + R(-0.35, 0.35);
    const tilt = lerp(L.tilt[0], L.tilt[1], f) + R(-0.08, 0.08);
    const dir = new Vector3(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
    const len = lerp(L.len[0], L.len[1], f) * R(0.88, 1.1);
    const limb = growBranch(base.p, dir, len, base.r * L.r, 0.035, L.segs, L, rng, 1);
    branches.push(limb);

    const nb = B.n + (rng() < 0.5 ? 1 : 0);
    let baz = R(0, Math.PI * 2);
    for (let j = 0; j < nb; j++) {
      const bt = lerp(B.t[0], B.t[1], (j + R(0.15, 0.85)) / nb);
      const a = along(limb, bt);
      baz += 2.39996 + R(-0.4, 0.4);
      const bdir = deflect(a.d, R(B.angle[0], B.angle[1]), baz);
      const outw = new Vector3(a.p.x, 0, a.p.z).normalize();
      // Kept out of the crown's core.
      if (bdir.dot(outw) < -0.15) bdir.addScaledVector(outw, 0.7).normalize();
      const blen = len * lerp(B.len[0], B.len[1], bt) * R(0.85, 1.12);
      const br = growBranch(a.p, bdir, blen, Math.max(0.022, a.r * 0.62), 0.014, B.segs, B, rng, 2);
      branches.push(br);

      const nw = W.n + (rng() < 0.4 ? 1 : 0);
      let taz = R(0, Math.PI * 2);
      for (let k = 0; k < nw; k++) {
        const tt = lerp(W.t[0], W.t[1], (k + R(0.2, 0.8)) / nw);
        const ta = along(br, tt);
        taz += 2.39996 + R(-0.5, 0.5);
        const tdir = deflect(ta.d, R(W.angle[0], W.angle[1]), taz);
        branches.push(growBranch(ta.p, tdir, lerp(W.len[0], W.len[1], tt) * R(0.8, 1.2), Math.max(0.012, ta.r * 0.7), 0.006, W.segs, W, rng, 3));
      }
    }
  }
  return branches;
}

// =============================================================================
// 4. Geometry: bark tubes and leaf cards of one species at one level of detail.
// =============================================================================

/**
 * Vertex attribute: x 1 on leaf cards and 0 on bark, y crown occlusion (0
 * deep inside, 1 on the shell), z sway weight, w a random number per card,
 * and on the bark its kind, 0 the plane's and 1 furrowed.
 */
export const TREE_ATTRIBUTE = "treeVertex";

class TreeGeometryBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  attr: number[] = [];
  idx: number[] = [];

  vertex(p: Vector3, n: Vector3, u: number, v: number, leaf: number, ao: number, sway: number, rnd: number): number {
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.attr.push(leaf, ao, sway, rnd);
    return this.pos.length / 3 - 1;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new Float32BufferAttribute(this.nrm, 3));
    g.setAttribute("uv", new Float32BufferAttribute(this.uv, 2));
    g.setAttribute(TREE_ATTRIBUTE, new Float32BufferAttribute(this.attr, 4));
    const vCount = this.pos.length / 3;
    g.setIndex(vCount > 65535 ? new Uint32BufferAttribute(this.idx, 1) : new Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

interface Crown {
  C: Vector3;
  R: Vector3;
  shade(p: Vector3, face: Vector3): { n: Vector3; ao: number };
  barkAO(p: Vector3): number;
}

/** A tapered tube along a branch with parallel-transported rings, at every `stride`-th skeleton point; uv in metres. */
function addTube(gb: TreeGeometryBuilder, b: Branch, radial: number, stride: number, aoAt: (p: Vector3) => number, bark: number): void {
  const n = b.pts.length;
  const keep: number[] = [];
  for (let i = 0; i < n; i += stride) keep.push(i);
  if (keep[keep.length - 1] !== n - 1) keep.push(n - 1);
  const tangent = (i: number) => (b.pts[Math.min(n - 1, i + 1)] as Vector3).clone().sub(b.pts[Math.max(0, i - 1)] as Vector3).normalize();
  let T = tangent(keep[0] ?? 0);
  const N = Math.abs(T.y) < 0.9 ? new Vector3(0, 1, 0).cross(T).normalize() : new Vector3(1, 0, 0).cross(T).normalize();
  const q = new Quaternion();
  const around = 2 * Math.PI * Math.max(b.rad[0] ?? 0, 0.02);
  let vLen = 0;
  const base = gb.pos.length / 3;
  const dir = new Vector3();
  const p = new Vector3();
  keep.forEach((i, ki) => {
    if (ki > 0) {
      const T2 = tangent(i);
      q.setFromUnitVectors(T, T2);
      N.applyQuaternion(q).normalize();
      T = T2;
      vLen += (b.pts[i] as Vector3).distanceTo(b.pts[keep[ki - 1] ?? 0] as Vector3);
    }
    const Bn = new Vector3().crossVectors(T, N);
    const ao = aoAt(b.pts[i] as Vector3);
    const t = b.ts[i] ?? 0;
    const sway = b.level === 0 ? 0 : b.level === 1 ? 0.18 * t : b.level === 2 ? 0.18 + 0.4 * t : 0.58 + 0.4 * t;
    for (let j = 0; j <= radial; j++) {
      const ang = (j / radial) * Math.PI * 2;
      dir.copy(N).multiplyScalar(Math.cos(ang)).addScaledVector(Bn, Math.sin(ang));
      p.copy(b.pts[i] as Vector3).addScaledVector(dir, b.rad[i] ?? 0);
      gb.vertex(p, dir, (j / radial) * around, vLen, 0, ao, sway, bark);
    }
  });
  // Rings run counter-clockwise round the tangent, so the front faces point out along the normals.
  for (let k = 0; k < keep.length - 1; k++) {
    for (let j = 0; j < radial; j++) {
      const a = base + k * (radial + 1) + j;
      const c = a + radial + 1;
      gb.idx.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
}

interface Card {
  at: Vector3;
  up: Vector3;
  face: Vector3;
  size: number;
  tile: number;
  mirror?: boolean;
  random?: number;
}

/** A leaf card: its bottom edge centred on `at`, rising along `up`, facing `face`; uv over its atlas tile, mirrored or not. */
function addCard(gb: TreeGeometryBuilder, c: Card, crown: Crown): void {
  const side = new Vector3().crossVectors(c.up, c.face).normalize();
  const nrm = new Vector3().crossVectors(side, c.up).normalize();
  const [ox, oy] = tileOrigin(c.tile);
  let u0 = (ox + GUTTER) / ATLAS_W;
  let u1 = (ox + TILE - GUTTER) / ATLAS_W;
  if (c.mirror) [u0, u1] = [u1, u0];
  // The atlas is not flipped: row 0 of the data is v = 0, the top of the tile as drawn.
  const vTop = (oy + GUTTER) / ATLAS_H;
  const vBot = (oy + TILE - GUTTER) / ATLAS_H;
  const corners = [
    [-0.5, 0, u0, vBot],
    [0.5, 0, u1, vBot],
    [0.5, 1, u1, vTop],
    [-0.5, 1, u0, vTop],
  ] as const;
  const base = gb.pos.length / 3;
  const p = new Vector3();
  for (const [sx, sy, u, v] of corners) {
    p.copy(c.at).addScaledVector(side, sx * c.size).addScaledVector(c.up, sy * c.size);
    const { n, ao } = crown.shade(p, nrm);
    gb.vertex(p, n, u, v, 1, ao, lerp(0.8, 1.0, sy), c.random ?? 0);
  }
  gb.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/** The crown's ellipsoid, from the foliage, for shell normals and the occlusion inside it. */
function makeCrown(points: Vector3[]): Crown {
  const box = new Box3().setFromPoints(points);
  const C = box.getCenter(new Vector3());
  const R = box.getSize(new Vector3()).multiplyScalar(0.5).max(new Vector3(0.5, 0.5, 0.5));
  const tmp = new Vector3();
  const sn = new Vector3();
  return {
    C,
    R,
    // The shell's normal, out from the centre and a little skyward, blended with the card's face turned to agree with it.
    shade(p, face) {
      tmp.copy(p).sub(C).divide(R);
      const e = tmp.length();
      sn.copy(tmp).normalize();
      sn.y += 0.22;
      sn.normalize();
      const f = face.dot(sn) < 0 ? face.clone().negate() : face.clone();
      const n = sn.clone().multiplyScalar(0.72).addScaledVector(f, 0.28).normalize();
      const top = Math.min(1, Math.max(-1, (p.y - C.y) / R.y));
      const ao = (0.22 + 0.78 * smooth(0.15, 1.0, e)) * (0.86 + 0.14 * top);
      return { n, ao };
    },
    // Bark: open below the crown, darker the deeper inside it.
    barkAO(p) {
      if (p.y < box.min.y) return 0.9;
      tmp.copy(p).sub(C).divide(R);
      return lerp(0.32, 0.8, smooth(0.2, 1.0, tmp.length()));
    },
  };
}

/** Fine twig cards (level 0), larger branch cards (level 1), and the cards round the crown's shell that every level draws (level 2). */
function placeCards(sp: Species, branches: Branch[], lod: number, metres: number[], rng: Rng, crown: Crown): Card[] {
  const R = (a: number, b: number) => a + (b - a) * rng();
  const cards: Card[] = [];
  const outward = (p: Vector3) => new Vector3(p.x - crown.C.x, (p.y - crown.C.y) * 0.6, p.z - crown.C.z).normalize();
  const orient = (p: Vector3, d: Vector3, droop: number) => {
    const o = outward(p);
    const up = d
      .clone()
      .multiplyScalar(0.55)
      .addScaledVector(o, 0.45)
      .add(new Vector3(R(-0.3, 0.3), R(-0.2, 0.3), R(-0.3, 0.3)));
    up.y -= droop;
    up.normalize();
    let face = o
      .clone()
      .add(new Vector3(R(-0.9, 0.9), R(-0.6, 0.9), R(-0.9, 0.9)))
      .normalize();
    face.addScaledVector(up, -face.dot(up));
    if (face.lengthSq() < 1e-4) face = new Vector3(0, 1, 0).cross(up);
    return { up, face: face.normalize() };
  };
  const size = metres[sp.tile] ?? 1;
  if (lod === 0) {
    for (const b of branches) {
      if (b.level !== 3) continue;
      const n = sp.cards.perTwig;
      for (let k = 0; k < n; k++) {
        const a = along(b, lerp(0.4, 1.0, (k + R(0.3, 0.9)) / n));
        const { up, face } = orient(a.p, a.d, sp.cards.droop);
        cards.push({ at: a.p, up, face, size: size * R(sp.cards.scale[0], sp.cards.scale[1]), tile: sp.tile });
      }
    }
    // A card at the end of every branch fills the gap between its twigs.
    for (const b of branches) {
      if (b.level !== 2) continue;
      const a = along(b, 1);
      const { up, face } = orient(a.p, a.d, sp.cards.droop);
      cards.push({ at: a.p, up, face, size: size * R(0.9, 1.1), tile: sp.tile });
    }
  } else if (lod === 1) {
    for (const b of branches) {
      if (b.level !== 2) continue;
      for (const t of [0.42, 0.72, 1.0]) {
        const a = along(b, Math.min(1, t + R(-0.06, 0.04)));
        const { up, face } = orient(a.p, a.d, sp.cards.droop);
        cards.push({ at: a.p.clone().addScaledVector(outward(a.p), 0.35), up, face, size: size * R(1.35, 1.6), tile: sp.tile });
      }
    }
  }
  if (lod <= 1 && sp.farTile === TILE_FAR_CONIFER) {
    // A conifer's needles grow along its limbs too, so the crown is full to the trunk and not a shell round it (written here).
    for (const b of branches) {
      if (b.level !== 1) continue;
      for (const t of lod === 0 ? [0.25, 0.5, 0.75] : [0.3, 0.65, 0.95]) {
        const a = along(b, Math.min(1, t + R(-0.08, 0.08)));
        const { up, face } = orient(a.p, a.d, sp.cards.droop);
        cards.push({ at: a.p, up, face, size: size * R(sp.cards.scale[0], sp.cards.scale[1]) * (lod === 0 ? 1 : 1.3), tile: sp.tile });
      }
    }
  }
  if (lod === 2 && sp.farTile === TILE_FAR_CONIFER) {
    // A conifer's shell is a cone (written here): rings of cards from the crown's foot, wide, to its tip, narrow, facing out and a little up.
    const n = 20;
    const bottom = crown.C.y - crown.R.y;
    const span = 2 * crown.R.y;
    const wide = Math.max(crown.R.x, crown.R.z);
    for (let i = 0; i < n; i++) {
      const f = (i + 0.5) / n;
      // Height up the crown, from its foot to its tip; more cards low down, where the cone is wide.
      const hf = 0.04 + 0.9 * f * f;
      const radius = wide * (1 - hf) * 0.9 + 0.2;
      const ph = i * 2.39996 + R(-0.2, 0.2);
      const out = new Vector3(Math.cos(ph), 0, Math.sin(ph));
      const s = Math.max(radius * 1.35, 1.4);
      const at = new Vector3(crown.C.x, bottom + hf * span, crown.C.z).addScaledVector(out, radius * 0.55);
      const face = out
        .clone()
        .add(new Vector3(R(-0.2, 0.2), 0.35, R(-0.2, 0.2)))
        .normalize();
      const up = new Vector3(0, 1, 0).addScaledVector(face, -face.y).normalize();
      cards.push({ at: at.addScaledVector(up, -s * 0.5), up, face, size: s, tile: sp.farTile });
    }
  } else if (lod === 2) {
    // Fibonacci directions over the crown, fewer underneath; cards centred just inside the shell, facing out.
    const n = 18;
    const meanR = (crown.R.x + crown.R.y + crown.R.z) / 3;
    const s = Math.max(meanR * 1.25, 2.4);
    for (let i = 0; i < n; i++) {
      const y = 1 - ((i + 0.5) / n) * 1.55;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const ph = i * 2.39996 + R(-0.2, 0.2);
      const dir = new Vector3(Math.cos(ph) * r, y, Math.sin(ph) * r);
      const center = crown.C.clone().add(dir.clone().multiply(crown.R).multiplyScalar(0.58));
      const face = dir
        .clone()
        .add(new Vector3(R(-0.25, 0.25), R(-0.25, 0.25), R(-0.25, 0.25)))
        .normalize();
      let up = new Vector3(0, 1, 0).addScaledVector(face, -face.y);
      if (up.lengthSq() < 1e-3) up = new Vector3(1, 0, 0);
      up.normalize().applyAxisAngle(face, R(-0.5, 0.5));
      cards.push({ at: center.clone().addScaledVector(up, -s * 0.5), up, face, size: s, tile: sp.farTile });
    }
  }
  return cards;
}

/** The levels of detail of one tree model: nearest first. */
export const TREE_LEVELS = 3;

/** One species' geometry at each level of detail, nearest first, and the height of its tallest point in metres. */
export interface TreeModel {
  species: TreeSpecies;
  levels: BufferGeometry[];
  height: number;
}

/** Grows `species` and builds its geometry at every level of detail. The same each time: the seed is the species'. */
export function buildTreeModel(species: TreeSpecies, metres: number[] = tileMetres()): TreeModel {
  const index = SPECIES.findIndex((s) => s.name === species);
  const sp = speciesOf(species);
  const seed = 7919 * (index + 1) + 104729;
  const branches = growTree(sp, seed);

  // The crown from the full-detail foliage: card anchors pushed out by half a card.
  const rngC = mulberry32(seed ^ 0x5bd1e995);
  const tips: Vector3[] = [];
  for (const b of branches) if (b.level === 3) tips.push(b.pts[b.pts.length - 1] as Vector3);
  const roughCrown = makeCrown(tips);
  const cards0 = placeCards(sp, branches, 0, metres, rngC, roughCrown);
  const pts: Vector3[] = [];
  for (const c of cards0) {
    pts.push(c.at.clone().addScaledVector(c.up, c.size * 0.5));
    pts.push(c.at.clone().addScaledVector(c.up, c.size));
  }
  const crown = makeCrown(pts);

  // The shell's cards are the same at every level, so the crown keeps its shape as the level changes.
  const canopyRng = mulberry32(seed + 2 * 31337);
  const canopyCards = placeCards(sp, branches, 2, metres, canopyRng, crown).map((c) => ({ ...c, mirror: canopyRng() < 0.5, random: canopyRng() }));

  const levels: BufferGeometry[] = [];
  for (let lod = 0; lod < TREE_LEVELS; lod++) {
    const gb = new TreeGeometryBuilder();
    const rng = mulberry32(seed + lod * 31337);
    const aoAt = (p: Vector3) => crown.barkAO(p);
    // Small twigs are drawn in the leaf cards; the bark that is left is simpler with distance.
    for (const b of branches) {
      // A conifer's branches are hidden in its needles: its trunk and limbs are bark enough.
      if (lod === 0 && b.level <= (sp.farTile === TILE_FAR_CONIFER ? 1 : 2)) addTube(gb, b, [5, 3, 3][b.level] ?? 3, [2, 3, 4][b.level] ?? 4, aoAt, sp.bark);
      else if (lod === 1 && b.level <= 1) addTube(gb, b, 3, b.level === 0 ? 4 : 8, aoAt, sp.bark);
      // Far off, only the trunk shows under the crown: the limbs are inside it (Slop New York kept them).
      else if (lod === 2 && b.level === 0) addTube(gb, b, 3, b.pts.length - 1, aoAt, sp.bark);
    }
    const cards = (lod === 0 ? cards0 : lod === 1 ? placeCards(sp, branches, lod, metres, rng, crown) : [])
      .map((c) => ({ ...c, mirror: rng() < 0.5, random: rng() }))
      .filter((_, i) => i % 2 === 0);
    for (const c of cards) addCard(gb, c, crown);
    for (const c of canopyCards) addCard(gb, c, crown);
    const g = gb.build();
    g.name = `tree ${species} ${lod}`;
    levels.push(g);
  }
  const box = new Box3();
  for (const g of levels) if (g.boundingBox) box.union(g.boundingBox);
  return { species, levels, height: box.max.y };
}

// =============================================================================
// 5. The material: bark and leaves of every species, in one draw a mesh.
// =============================================================================

/** 1 where the preset sways the trees (`swayingTrees` in VISUAL_FEATURES, M5.5-15), 0 where not: one shader for every preset. */
export const swayShown = uniform(0);

/** The view camera's place, set by the view each frame: the sway fades by it, so the shadow pass, whose camera is the sun's, sways the same trees. */
export const swayCentre = uniform(new Vector3());

/** The seconds the trees have swayed (`sway` in motion-clock.ts), set by the view each frame: they stand while the game is paused. */
export const swayTime = uniform(0);

const TURN = 2 * Math.PI;

/**
 * Where a tree's vertex is drawn in the wind (M5.5-15): its crown bent down
 * the wind as the square of its height in the tree, back and forth, its
 * leaf cards fluttering, each tree's phase from where it stands, faded out
 * past the street band. Exactly where it stands with `swayShown` at 0.
 */
function swayed(isLeaf: Node<"float">): Node<"vec3"> {
  const raw = attribute<"vec3">("position", "vec3");
  const at = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz;
  const up = raw.y.max(0).div(SWAY.height);
  const phase = at.x.mul(0.025).add(at.z.mul(0.018));
  const t = swayTime;
  const sway = sin(t.mul(TURN / SWAY.period).add(phase))
    .mul(0.65)
    .add(sin(t.mul(TURN / (SWAY.period * 0.37)).add(phase.mul(1.7))).mul(0.35));
  const near = float(1).sub(smoothstep(SWAY.fade.from, SWAY.fade.to, distance(at, swayCentre)));
  const amount = swayShown.mul(near);
  const bend = up.mul(up).mul(SWAY.bend).mul(sway.add(0.35)).mul(amount);
  const flutter = sin(t.mul(TURN / SWAY.flutterPeriod).add(raw.x.mul(3.1)).add(raw.z.mul(2.3)).add(phase.mul(5)))
    .mul(SWAY.flutter)
    .mul(isLeaf)
    .mul(amount);
  return positionLocal.add(vec3(bend.add(flutter).mul(WIND.direction[0]), flutter.mul(0.6), bend.add(flutter).mul(WIND.direction[1]))) as unknown as Node<"vec3">;
}

/** The instance colour three.js passes from the vertex stage, which it multiplies into the material's colour. */
const instanceTint = new PropertyNode("vec3", "vInstanceColor", true) as unknown as Node<"vec3">;

/**
 * The trees' material, lit as every lit material is (materials.ts), for
 * instanced meshes whose instance colour is each tree's foliage tint, in the
 * linear working space. Leaves are alpha-tested from the atlas, both sides
 * lit alike by the crown's normals; bark drops its back faces. Its colour:
 * the tint times the leaf's brightness, with a share of sun-yellowed and of
 * cooler leaves, brown twigs, and darker deep in the crown.
 */
export function createTreeMaterial(atlas: DataTexture): LitMaterial {
  const m = litMaterial({ side: DoubleSide });
  m.name = "canopy trees";
  m.alphaTest = 0.5;
  const tree = attribute<"vec4">(TREE_ATTRIBUTE, "vec4");
  const isLeaf = tree.x;
  const crownAO = tree.y;
  const bark = tree.w;
  const leaf = texture(atlas, uv());

  // Leaves: the tree's tint times the atlas' brightness, a share sun-yellowed and a share cooler, brown twigs and stalks.
  const tint = instanceTint;
  const base = tint.mul(leaf.r.mul(1.4));
  const warm = smoothstep(0.62, 1.0, leaf.g).mul(0.55);
  const cool = float(1).sub(smoothstep(0.0, 0.38, leaf.g)).mul(0.45);
  const leafColour = mix(mix(base, base.mul(vec3(1.25, 1.08, 0.5)), warm), base.mul(vec3(0.8, 0.92, 1.05)), cool);
  const foliage = mix(leafColour, color(0x4a3b2c), leaf.b).mul(crownAO.mul(0.45).add(0.55));

  // Bark, its uv in metres: furrowed grey-brown ridges, or the plane's olive bark flaking to cream and tan.
  const bu = uv();
  const n1 = tableNoise(vec2(bu.x.mul(5.0), bu.y.mul(1.1))).x;
  const n2 = tableNoise(bu.mul(vec2(3.2, 1.9))).y;
  const ridge = float(1).sub(n1.sub(0.5).mul(2.0).abs());
  const furrowed = mix(color(0x2e261f), color(0x5c5043), smoothstep(0.35, 0.9, ridge));
  const planeBark = mix(mix(color(0x645e4b), color(0x948c73), smoothstep(0.56, 0.66, n2)), color(0x4a3f31), float(1).sub(smoothstep(0.22, 0.3, n2)));
  const barkColour = mix(planeBark, furrowed, step(0.5, bark)).mul(crownAO.mul(0.4).add(0.6));

  // Coverage: the leaf cards from the atlas; the bark solid from outside.
  const alpha = mix(float(frontFacing), leaf.a, isLeaf);
  // three.js multiplies the instance colour in after this, so the colour wanted is divided by it here: the bark keeps its own.
  m.colorNode = vec4(mix(barkColour, foliage, isLeaf).div(tint.max(1e-4)), alpha);
  m.roughnessNode = mix(float(0.93), float(0.72).sub(leaf.r.mul(0.1)), isLeaf);
  m.metalnessNode = float(0);
  // The cards' normals are the crown's on both faces: no flip on the back.
  m.normalNode = normalViewGeometry;
  // Deep inside the crown the sky's light reaches far less.
  m.aoNode = crownAO.mul(0.75).add(0.25);
  m.positionNode = swayed(isLeaf);
  return m;
}
