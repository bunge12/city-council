// Value noise for the shaders, from a table: a fixed 256 x 256 lattice of
// random values in four channels, read through a texture. It needs no sin,
// so two machines draw the same pattern. Ported from Slop New York's
// js/tsl-materials.js by the vertical slice (M5.5-02, look-slice-materials.ts,
// which has the license), and moved here when the ground cover (M5.5-08) came
// to use it as well.

import { abs, float, floor, fract, fwidth, max, min, smoothstep, texture } from "three/tsl";
import { DataTexture, LinearFilter, RGBAFormat, RepeatWrapping, type Node } from "three/webgpu";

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

/** Smooth value noise in four channels at `p`, in lattice cells, each from 0 to 1. */
export function tableNoise(p: Node<"vec2">) {
  const i = floor(p);
  const f = p.sub(i);
  const u = f.mul(f).mul(float(3).sub(f.mul(2)));
  return texture(noiseTable(), fract(i.mul(1 / NOISE_TABLE)).add(u.add(0.5).mul(1 / NOISE_TABLE))).level(float(0));
}

/** One lattice cell's four values, unfiltered. */
export function tableCell(i: Node<"vec2">) {
  return texture(noiseTable(), fract(i.mul(1 / NOISE_TABLE)).add(0.5 / NOISE_TABLE)).level(float(0));
}

/** Anti-aliased repeating line every `period` along `coord`, `halfWidth` either side of it. From Slop New York's js/tsl-materials.js (look-slice-materials.ts has the license). */
export function gridLine(coord: Node<"float">, period: number, halfWidth: number): Node<"float"> {
  return gridLineD(coord, fwidth(coord), period, halfWidth);
}

/** `gridLine` with `coord`'s screen derivative `dCoord` given, taken where a branch does not hide it. */
export function gridLineD(coord: Node<"float">, dCoord: Node<"float">, period: number, halfWidth: number): Node<"float"> {
  const g = coord.div(period);
  const d = float(0.5).sub(abs(fract(g).sub(0.5)));
  const aa = max(dCoord.div(period), 0.0001);
  const hw = float(halfWidth / period);
  const eff = max(hw, aa.mul(0.5));
  return smoothstep(eff.add(aa), eff.sub(aa), d).mul(min(float(1), hw.div(eff)));
}
