// The vertical slice's surfaces (M5.5-02, #655; look-slice.ts says what the
// slice is and how it goes away): worn asphalt with patches, cracks and tar
// snakes, concrete sidewalk flags with tooled joints, worn road paint, and
// the walls, glass, roofs, lawns and paint of buildings. Only used with
// `?look=slice`.
//
// The noise table, gridLine, the asphalt's patches and
// cracks, the sidewalk's flags and the paint's wear are ported from Slop New
// York (https://github.com/mrdoob/slop-newyork), js/tsl-materials.js, MIT
// License, Copyright (c) 2026 Mr.doob. Changed: typed for three.js 0.187's
// TSL; noise2D and hash2D (a hash through sin) replaced by the noise table,
// which needs no sin; no wetness, puddles, potholes, manholes, chewing gum,
// stone chips, relief or bump normals; the asphalt and concrete take the
// road's own vertex colour as their mean, so each road type keeps its
// shade; the curtain wall's colours kept, its faked reflections and rooms
// behind the glass left to the environment map and to issue 11. The house
// cladding, shingles, lawns and car paint are written here: Slop New York
// has no suburbs.

import {
  Fn,
  abs,
  clamp,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  normalWorld,
  positionWorld,
  select,
  smoothstep,
  step,
  texture,
  vec2,
  vec3,
} from "three/tsl";
import { Color, DataTexture, LinearFilter, RGBAFormat, RepeatWrapping, type Node } from "three/webgpu";

type F = Node<"float">;
type V2 = Node<"vec2">;
type V3 = Node<"vec3">;

const NOISE_TABLE = 256;
let table: DataTexture | null = null;

/** 256 x 256 random lattice values in four channels, from a fixed xorshift: the same on every machine. */
function noiseTable(): DataTexture {
  if (table) return table;
  const data = new Uint8Array(NOISE_TABLE * NOISE_TABLE * 4);
  let seed = 0x2545f491;
  for (let i = 0; i < data.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[i] = seed >>> 24;
  }
  table = new DataTexture(data, NOISE_TABLE, NOISE_TABLE, RGBAFormat);
  table.wrapS = RepeatWrapping;
  table.wrapT = RepeatWrapping;
  table.magFilter = LinearFilter;
  table.minFilter = LinearFilter;
  table.generateMipmaps = false;
  table.needsUpdate = true;
  return table;
}

/** Smooth value noise in four channels at `p`, in lattice cells. */
function tableNoise(p: V2) {
  const i = floor(p);
  const f = p.sub(i);
  const u = f.mul(f).mul(float(3).sub(f.mul(2)));
  return texture(noiseTable(), fract(i.mul(1 / NOISE_TABLE)).add(u.add(0.5).mul(1 / NOISE_TABLE))).level(float(0));
}

/** One lattice cell's four values, unfiltered. */
function tableCell(i: V2) {
  return texture(noiseTable(), fract(i.mul(1 / NOISE_TABLE)).add(0.5 / NOISE_TABLE)).level(float(0));
}

/** Anti-aliased repeating line every `period` along `coord`, `halfWidth` either side of it. */
function gridLine(coord: F, period: number, halfWidth: number): F {
  const g = coord.div(period);
  const d = float(0.5).sub(abs(fract(g).sub(0.5)));
  const aa = max(fwidth(g), 0.0001);
  const hw = float(halfWidth / period);
  const eff = max(hw, aa.mul(0.5));
  return smoothstep(eff.add(aa), eff.sub(aa), d).mul(min(float(1), hw.div(eff)));
}

const lin = (hex: number): V3 => {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
};

/** What a slice surface comes to: its colour, and how rough and how metal it is. */
export interface SliceSurface {
  colour: V3;
  roughness: F;
  metalness: F;
}

/**
 * One family of cracks along v, one in each band `spacing` metres wide across u, meandering, broken into runs;
 * `sealedShare` of them carry tar sealant. Returns (open crack, sealant) coverage.
 */
function crackFamily(u: F, v: F, fu: F, fv: F, spacing: number, seed: number, sealedShare: number, runShare: number): V2 {
  const band = floor(u.div(spacing));
  const line = tableCell(vec2(band, seed));
  const course = tableNoise(vec2(v.mul(0.22), band.mul(7.13).add(seed)))
    .x.sub(0.5)
    .mul(spacing * 0.1)
    .add(tableNoise(vec2(v.mul(3.1), band.mul(3.71).add(seed + 0.5))).y.sub(0.5).mul(0.04));
  const dist = abs(u.sub(band.add(line.x.mul(0.6).add(0.2)).mul(spacing)).sub(course));
  const run = smoothstep(0.5 - runShare * 0.5, 0.56 - runShare * 0.5, tableNoise(vec2(v.mul(0.14), band.mul(5.31).add(seed + 0.75))).w);
  const sealed = step(1 - sealedShare, line.y);
  const halfWidth = mix(line.z.mul(0.002).add(0.001), line.z.mul(0.015).add(0.015), sealed);
  const across = fu.add(fv.mul(0.3));
  const eff = max(halfWidth, across.mul(0.6));
  const cover = float(1).sub(smoothstep(eff, eff.add(across), dist)).mul(halfWidth.div(eff)).mul(run);
  return vec2(cover.mul(float(1).sub(sealed)), cover.mul(sealed));
}

/**
 * Asphalt round the road's own colour `base`: grit and mottling, worn stretches, utility-cut patches with
 * tar-sealed edges, transverse and longitudinal cracks and tar snakes.
 */
export function asphalt(own: V3): SliceSurface {
  let base = own;
  const wxz = positionWorld.xz;
  const pixel = length(fwidth(wxz));
  const foot = fwidth(wxz);
  // Grit and mottling round the mean.
  const grit = tableNoise(vec2(wxz.x.mul(0.8).sub(wxz.y.mul(0.6)), wxz.x.mul(0.6).add(wxz.y.mul(0.8))).mul(14)).x;
  const patchNoise = tableNoise(wxz.mul(0.18)).z;
  const mottle = tableNoise(wxz.mul(0.9).add(41)).x.mul(0.65).add(tableNoise(wxz.mul(2.3).add(7)).y.mul(0.35));
  const worn = smoothstep(0.5, 0.78, tableNoise(wxz.mul(0.045).add(71)).x);
  // The road's own colour, mostly grey: asphalt is a neutral, whatever tint the flat look gave it.
  const g = base.r.mul(0.2126).add(base.g.mul(0.7152)).add(base.b.mul(0.0722));
  base = mix(vec3(g, g, g), base, 0.3);
  const tone = float(1)
    .add(grit.sub(0.5).mul(0.18).mul(smoothstep(0.08, 0.02, pixel)))
    .add(patchNoise.sub(0.5).mul(0.16))
    .add(smoothstep(0.3, 0.7, mottle).sub(0.5).mul(0.14))
    .add(worn.mul(0.12));
  const road = base.mul(tone);
  // Rectangular utility cuts, one 11 m cell in two, some long trenches.
  const cell = floor(wxz.div(11));
  const pa = tableCell(cell);
  const pb = tableCell(cell.add(vec2(101, 37)));
  const hasPatch = step(0.5, pa.x);
  const trench = step(0.6, pa.y);
  const alongX = step(0.5, pa.z);
  const centre = cell.add(0.5).add(vec2(pa.w, pb.x).sub(0.5).mul(mix(float(0.4), float(0.08), trench))).mul(11);
  const cutHalf = vec2(pb.y.mul(1.8).add(0.6), pb.z.mul(1.4).add(0.5));
  const long = pb.w.mul(2).add(2.4);
  const narrow = fract(pa.x.mul(7.31).add(pb.w.mul(3.17))).mul(0.25).add(0.3);
  const trenchHalf = mix(vec2(narrow, long), vec2(long, narrow), alongX);
  const q = abs(wxz.sub(centre)).sub(mix(cutHalf, trenchHalf, trench));
  const patchDist = max(q.x, q.y);
  const patchCover = smoothstep(pixel, pixel.negate(), patchDist).mul(hasPatch);
  const sealWidth = max(float(0.022), pixel.mul(0.75));
  const patchSeal = float(1).sub(smoothstep(sealWidth, sealWidth.add(pixel), abs(patchDist))).mul(float(0.022).div(sealWidth)).mul(hasPatch);
  const fresh = step(0.55, pb.x);
  const patchColour = mix(mix(road, lin(0x77787a), 0.45).mul(1.08), base.mul(0.82), fresh);
  // Cracks and tar snakes, none in the patches, traced only near the camera.
  const near = step(min(foot.x, foot.y), 0.3);
  const cracks = max(crackFamily(wxz.y, wxz.x, foot.y, foot.x, 6.5, 11, 0.55, 0.45), crackFamily(wxz.x, wxz.y, foot.x, foot.y, 7.5, 151, 0.55, 0.45))
    .mul(near)
    .mul(float(1).sub(patchCover));
  const repaired = mix(road, patchColour, patchCover).mul(float(1).sub(patchSeal.mul(0.5)));
  const colour = mix(repaired, lin(0x343537), cracks.y).mul(float(1).sub(cracks.x.mul(0.75)));
  const roughness = mix(float(0.62).add(worn.mul(0.06)), float(0.45), max(patchSeal, cracks.y));
  return { colour, roughness, metalness: float(0) };
}

/**
 * Grass, scrub and leaves under the slice's light: the M2 palette's greens are made for flat light, and under the
 * sun and the sky they read as lime. Moved a quarter of the way to their own grey, a little darker, with meadow
 * patches tens of metres across and a fine mottle.
 */
export function natural(c: V3, mottle = true): V3 {
  const grey = c.r.mul(0.2126).add(c.g.mul(0.7152)).add(c.b.mul(0.0722));
  const muted = mix(vec3(grey, grey, grey), c, 0.72).mul(0.86);
  if (!mottle) return muted;
  const patches = tableNoise(positionWorld.xz.mul(0.025).add(9)).x.mul(0.6).add(tableNoise(positionWorld.xz.mul(0.11)).y.mul(0.4));
  const fine = tableNoise(positionWorld.xz.mul(1.7)).z;
  return muted.mul(float(0.84).add(patches.mul(0.28)).add(fine.sub(0.5).mul(0.08))).mul(mix(vec3(1, 1, 1), vec3(1.06, 1, 0.88), patches));
}

/** True where `c` is a grey: the concrete of a sidewalk or kerb, not a verge's grass. */
function greyOf(c: V3): F {
  const spread = max(max(c.r, c.g), c.b).sub(min(min(c.r, c.g), c.b));
  return smoothstep(0.06, 0.02, spread);
}

/** Concrete sidewalk flags 1.524 m square, with tooled joints and their grime, each flag its own shade, round `base`. */
export function sidewalk(base: V3): SliceSurface {
  const FLAG = 1.524;
  const wx = positionWorld.x;
  const wz = positionWorld.z;
  const flagId = floor(positionWorld.xz.div(FLAG));
  const flag = tableCell(flagId.add(vec2(13, 29))).x;
  const replaced = step(0.86, flag);
  const band = (hw: number) => max(gridLine(wx, FLAG, hw), gridLine(wz, FLAG, hw));
  const joints = band(0.003);
  const grime = band(0.018);
  const tooled = max(band(0.045).sub(grime), 0);
  const tone = tableNoise(positionWorld.xz.mul(0.48)).x;
  const stain = smoothstep(0.52, 0.86, tableNoise(positionWorld.xz.mul(0.8).add(17)).y).mul(mix(float(0.24), float(0.08), replaced));
  const flagTone = flag.sub(0.5).mul(0.2).add(1).mul(mix(float(1), float(1.1), replaced));
  const concrete = base
    .mul(mix(float(0.92), float(1.06), tone))
    .mul(flagTone)
    .mul(float(1).sub(stain))
    .mul(tooled.mul(0.06).add(1))
    .mul(float(1).sub(grime.mul(0.18)))
    .mul(float(1).sub(joints.mul(0.55)));
  const grey = greyOf(base);
  return {
    colour: mix(base, concrete, grey),
    roughness: mix(float(0.95), float(0.9).sub(flag.mul(0.06)).sub(tooled.mul(0.1)), grey),
    metalness: float(0),
  };
}

/** How much road paint is left: worn in patches near the camera, its mean further out. */
export function paintLeft(): F {
  const xz = positionWorld.xz;
  const wear = tableNoise(xz.mul(0.8)).x.mul(0.6).add(tableNoise(xz.mul(2.3)).y.mul(0.4));
  return smoothstep(0.1, 0.6, wear).mul(0.4).add(0.5);
}

/** Slice surface codes the house generators write with the slice on (theme/model.ts `SURFACE`). */
export const SLICE_SURFACE = { lawn: 7, cladding: 8, paint: 9, rubber: 10, canvas: 11 } as const;

/** Car paint colours: whites, silvers, greys, blacks, a few colours. */
const CAR_PAINTS = [0xe8e8e6, 0xb9bcbf, 0x6d7177, 0x1d1f22, 0x7d1d1d, 0x1f3a63, 0x2f4f3a, 0xc7c2b4];
/** Awning canvas, from Slop New York's js/storefront-details.js. */
const CANVAS = [0x8e1b23, 0x1d5236, 0x1f3561, 0x5a1626, 0x1d1d20, 0xc8641e, 0xd9a52a, 0x2456a6];
/** Brick reds for the brick houses. */
const BRICKS = [0x8a3b2a, 0x9c5038, 0x7a3a2e, 0xa4664a];

/** One of `colours` by `k`, 0 to length - 1. */
function pick(colours: readonly number[], k: F): V3 {
  let out = lin(colours[0] ?? 0);
  for (let i = 1; i < colours.length; i++) out = select(k.greaterThan(i - 0.5), lin(colours[i] ?? 0), out) as unknown as V3;
  return out;
}

/**
 * A building's surface with the slice on. `surface` is the vertex's `SURFACE`, `colour` what the pattern made of it
 * (linear), `pane` how much of it is glass, `door` how much a loading or garage door, `kind` its `FACADE`, `seed`
 * the building's. Walls get a little weathering, curtain walls dark frames and spandrels, pitched roofs shingles,
 * flat roofs gravel, house cladding siding or brick, lawns stripes.
 */
export function buildingSurface(surface: F, base: V3, colour: V3, pane: F, door: F, kind: F, seed: F, up: F): SliceSurface {
  const wp = positionWorld;
  const along = wp.x.add(wp.z);
  const n = normalWorld;
  const noise = tableNoise(vec2(along.mul(0.35), wp.y.mul(0.35)).add(seed.mul(3.1)));
  // Walls: a little weathering, darker at the foot.
  const weathered = colour.mul(float(0.94).add(noise.x.mul(0.12)));
  // Curtain walls: the glass between dark frames and spandrels, which take the wall's colour darkened.
  const curtain = kind.greaterThan(2.5).and(kind.lessThan(3.5));
  const frame = mix(colour.mul(0.8), lin(0x8f969d), 0.6);
  const spandrel = smoothstep(0.02, 0, fract(up)).add(smoothstep(0.92, 1, fract(up)));
  const wall = select(curtain, mix(frame, frame.mul(0.6), clamp(spandrel, 0, 1)), weathered);
  // The glass a dark neutral, a little of its tint left: what it shows is what it reflects, from the environment.
  const tintGrey = colour.r.mul(0.2126).add(colour.g.mul(0.7152)).add(colour.b.mul(0.0722));
  // Metal enough that it mirrors the sky and the ground: its colour is what it tints the reflection by.
  const glass = mix(vec3(tintGrey, tintGrey, tintGrey), colour, 0.5).mul(0.55).add(0.25);
  const isWall = surface.lessThan(0.5);
  const wallColour = select(isWall, mix(wall, glass, pane), colour);

  // Roofs: shingles on a pitch, in courses 0.22 m high, each tab its own shade; gravel on a flat roof.
  const flat = n.y.greaterThan(0.9);
  const course = floor(wp.y.div(0.22));
  const tab = tableCell(vec2(floor(along.div(0.34).add(course.mul(0.5))), course).add(seed.mul(7))).x;
  const shingleLine = smoothstep(0.12, 0, fract(wp.y.div(0.22)));
  const shingles = colour.mul(float(0.82).add(tab.mul(0.3))).mul(float(1).sub(shingleLine.mul(0.35)));
  const gravel = colour.mul(float(0.85).add(tableNoise(wp.xz.mul(6)).y.mul(0.25)).add(tableNoise(wp.xz.mul(0.6)).z.mul(0.1)));
  const roof = select(flat, gravel, shingles);

  // House cladding: lap siding in the wall's colour, or brick for one house in three.
  const brick = fract(seed.mul(0.37)).lessThan(0.34);
  // Each pattern settles to its mean where it shrinks below a couple of pixels, so a far wall has no moiré.
  const boardsY = wp.y.div(0.2);
  const boards = mix(fract(boardsY), float(0.5), smoothstep(0.25, 0.6, fwidth(boardsY)));
  const siding = base.mul(float(0.8).add(boards.mul(0.22)));
  const rowY = wp.y.div(0.075);
  const row = floor(rowY);
  const bx = along.div(0.22).add(row.mul(0.5));
  const tiny = smoothstep(0.25, 0.6, max(fwidth(rowY), fwidth(bx)));
  const brickTone = mix(tableCell(vec2(floor(bx), row).add(seed.mul(5))).x, float(0.5), tiny);
  const brickColour = pick(BRICKS, floor(fract(seed.mul(0.61)).mul(BRICKS.length))).mul(float(0.82).add(brickTone.mul(0.3)));
  const mortar = mix(max(gridLine(wp.y, 0.075, 0.006), gridLine(bx, 1, 0.03)), float(0.18), tiny);
  const brickWall = mix(brickColour, lin(0xb8b2a6), clamp(mortar, 0, 1));
  const cladding = mix(select(brick, brickWall, siding), glass, pane);
  const cladded = select(door.greaterThan(0.5), colour.mul(0.9), cladding);

  // Lawns: mown stripes 1.2 m wide and patches of thinner grass.
  const stripe = step(0.5, fract(wp.x.div(1.2)));
  const lawn = mix(lin(0x4f7a2c), lin(0x5f8a35), stripe.mul(0.5).add(tableNoise(wp.xz.mul(0.7)).x.mul(0.5))).mul(float(0.9).add(tableNoise(wp.xz.mul(4)).y.mul(0.2)));

  const paint = pick(CAR_PAINTS, floor(fract(seed.mul(0.173).add(along.mul(0.0))).mul(CAR_PAINTS.length)));
  const rubber = lin(0x1a1a1b);
  // Each shop's awning its own colour, by where it is along the street.
  const canvas = pick(CANVAS, floor(tableCell(vec2(floor(along.div(4.6)), seed)).x.mul(CANVAS.length - 0.01)));

  const is = (k: number) => surface.greaterThan(k - 0.5).and(surface.lessThan(k + 0.5));
  let out: V3 = wallColour;
  out = select(is(1), roof, out) as unknown as V3;
  out = select(is(SLICE_SURFACE.lawn), lawn, out) as unknown as V3;
  out = select(is(SLICE_SURFACE.cladding), cladded, out) as unknown as V3;
  out = select(is(SLICE_SURFACE.paint), paint, out) as unknown as V3;
  out = select(is(SLICE_SURFACE.rubber), rubber, out) as unknown as V3;
  out = select(is(SLICE_SURFACE.canvas), canvas, out) as unknown as V3;

  const glassy = pane.mul(select(isWall.or(is(SLICE_SURFACE.cladding)), float(1), float(0)));
  let roughness: F = mix(float(0.85), float(0.1), glassy);
  roughness = select(is(1), select(flat, float(0.8), float(0.88)), roughness) as unknown as F;
  roughness = select(is(2), float(0.6), roughness) as unknown as F;
  roughness = select(is(3), float(0.1), roughness) as unknown as F;
  roughness = select(is(SLICE_SURFACE.lawn), float(1), roughness) as unknown as F;
  roughness = select(is(SLICE_SURFACE.paint), float(0.3), roughness) as unknown as F;
  roughness = select(is(SLICE_SURFACE.rubber), float(0.9), roughness) as unknown as F;
  roughness = select(is(SLICE_SURFACE.canvas), float(0.82), roughness) as unknown as F;
  let metalness: F = glassy.mul(0.8);
  metalness = select(is(3), float(0.8), metalness) as unknown as F;
  metalness = select(is(SLICE_SURFACE.paint), float(0.5), metalness) as unknown as F;
  return { colour: out, roughness, metalness };
}
