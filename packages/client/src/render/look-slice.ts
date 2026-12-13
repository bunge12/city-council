// The vertical slice (M5.5-02, #655): a throwaway probe of the M5.5 look,
// judged on the look lab's pictures and not on its code. It is on only when
// the address asks for `?look=slice`, which no player's does, and every
// number it uses is written here rather than in the render config: issues
// 03 to 15 each take a part of it into the real look, with its config and
// its preset plumbing, and remove that part from here. The close-out checks
// this file is gone.
//
// What it still draws of its own: the houses' cladding (house generators,
// theme/), and its surfaces (look-slice-materials.ts): cladding and
// shingles, each with its roughness and metalness. Its car on a drive and
// its car paint serve every parked car and every car in traffic now
// (street-props.ts, car-meshes.ts, M5.5-10).
// Its lot round a house, the lawn, path and fence or hedge, now serves every
// house, with the rest of the lot ground (M5.5-09).
//
// The rest of it serves every scene now. Its roof kit serves every flat roof
// near the camera (building-parts.ts), and its gravel every flat roof with
// the membrane and the tar (roofs.ts, M5.5-13). Its curtain walls moved to
// facades.ts (M5.5-11). Its asphalt, sidewalk flags and
// worn paint moved to road-materials.ts (M5.5-07). The sky and the haze moved to
// sky.ts (M5.5-03); the post-processing to pipeline.ts (M5.5-04); and the
// sky's light baked into an environment, the sun and the fill retuned for
// it, the physically based materials and its exposure to sky-light.ts,
// materials.ts, lighting.ts and the render config (M5.5-05).
//
// Ported from Slop New York (https://github.com/mrdoob/slop-newyork),
// js/lighting.js and js/post-processing.js, MIT License, Copyright (c) 2026
// Mr.doob. Changed: one fixed daylight in place of its times of day, no
// moon, no cascaded SunLight (our own shadow map stays), the post-processing ported to three.js 0.187's
// RenderPipeline with its GTAO in place of the occlusion Slop New York
// passes in, and no vignette. Those parts now live in the files named above.
//
// Slop New York's license, which covers every part of the slice ported from
// it (look-slice-materials.ts, road-materials.ts, facades.ts, car-meshes.ts, the shopfronts in
// theme/north-american/generators.ts, and the light now in sky-light.ts):
//
//   MIT License
//
//   Copyright (c) 2026 Mr.doob
//
//   Permission is hereby granted, free of charge, to any person obtaining a
//   copy of this software and associated documentation files (the
//   "Software"), to deal in the Software without restriction, including
//   without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to
//   the following conditions:
//
//   The above copyright notice and this permission notice shall be included
//   in all copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
//   OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
//   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
//   IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
//   CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
//   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
//   SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { setSliceParts } from "../theme/north-american/generators";

/** The look `?look=` asks for: only `slice` is one. */
export function lookFromAddress(search: string): "slice" | null {
  return new URLSearchParams(search).get("look") === "slice" ? "slice" : null;
}

let on = false;

/** Turns the slice on for this page. Called once, before any layer makes its materials or any model is built. */
export function setLookSlice(value: boolean): void {
  on = value;
  setSliceParts(value);
}

/** Whether `?look=slice` turned the slice on. */
export function lookSlice(): boolean {
  return on;
}
