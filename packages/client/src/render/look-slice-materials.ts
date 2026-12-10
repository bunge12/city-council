// The vertical slice's surfaces (M5.5-02, #655; look-slice.ts says what the
// slice is and how it goes away): the walls, glass, roofs, lawns and paint of
// buildings, and the slice's muted greens. Only used with `?look=slice`. Its
// asphalt, sidewalk flags and worn paint moved to road-materials.ts, which
// draws every road at Balanced and High (M5.5-07).
//
// The curtain wall's colours are ported from Slop New York
// (https://github.com/mrdoob/slop-newyork), js/tsl-materials.js, MIT
// License, Copyright (c) 2026 Mr.doob (the license in full in look-slice.ts).
// Changed: typed for three.js 0.187's TSL; its faked reflections and rooms
// behind the glass left to the environment map and to issue 11. The house
// cladding, shingles, lawns and car paint are written here: Slop New York
// has no suburbs.

import {
  clamp,
  float,
  floor,
  fract,
  fwidth,
  max,
  mix,
  normalWorld,
  positionWorld,
  select,
  smoothstep,
  step,
  vec2,
  vec3,
} from "three/tsl";
import { SLICE_CODES as SLICE_SURFACE } from "../theme/model";
import { Color, type Node } from "three/webgpu";
import { gridLine, tableCell, tableNoise } from "./noise";

type F = Node<"float">;
type V3 = Node<"vec3">;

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
