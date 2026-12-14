// The clouds and the wind (M5.5-15, #668). One layer of clouds at a fixed
// height, its cover from the value noise table (noise.ts), drifting on the
// wind with the motion clock (motion-clock.ts). The atmospheric sky draws
// them (sky.ts), and the sun's light reads the same cover where its ray to
// a lit point crosses the layer (lighting.ts), so each cloud's shadow is
// under it as the sun sees it and drifts with it across the ground,
// buildings and water. The sky's light, which comes from every side, is not
// dimmed.
//
// `motionTime` is the clock's seconds, which the view sets once a frame; the
// trees' sway and the smoke read it too. With the clock frozen, every frame
// draws the same picture.

import { Fn, If, float, positionWorld, smoothstep, uniform, vec2 } from "three/tsl";
import type { Node } from "three/webgpu";
import { CLOUDS, LIGHTING, WIND } from "./config";
import { tableNoise } from "./noise";

/** The motion clock's seconds, set by the view each frame (view.ts). */
export const motionTime = uniform(0);

/** 1 where the preset draws clouds (`clouds` in VISUAL_FEATURES), 0 where not: one shader for every preset. */
export const cloudsShown = uniform(0);

/** Where the wind has carried the cloud layer by now, in noise cells. */
function drift(): Node<"vec2"> {
  return vec2(WIND.direction[0], WIND.direction[1]).mul(motionTime.mul(CLOUDS.speed / CLOUDS.cellMetres)) as unknown as Node<"vec2">;
}

/**
 * The cloud cover over the point (x, z) of the layer, from 0 to 1: three
 * octaves of value noise moved by the wind, over `CLOUDS.cover`, blended
 * over `CLOUDS.softness` either way.
 */
export function cloudCover(xz: Node<"vec2">): Node<"float"> {
  const p = xz.mul(1 / CLOUDS.cellMetres).sub(drift());
  const n = tableNoise(p)
    .x.mul(0.55)
    .add(tableNoise(p.mul(2.03).add(vec2(17.3, 5.1))).y.mul(0.3))
    .add(tableNoise(p.mul(4.11).add(vec2(3.7, 29.9))).z.mul(0.15));
  return smoothstep(CLOUDS.cover - CLOUDS.softness, CLOUDS.cover + CLOUDS.softness, n) as unknown as Node<"float">;
}

const SUN = (() => {
  const [x, y, z] = LIGHTING.sun.direction;
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l] as const;
})();

/**
 * How much of the sun's direct light reaches the lit point being drawn,
 * from 1 - `CLOUDS.shadow` under a cloud to 1 in the open: the cover where
 * the ray from the point toward the sun crosses the layer. 1 everywhere
 * where the preset draws no clouds, and then the noise is not read.
 */
export const cloudShade = Fn(() => {
  const shade = float(1).toVar();
  If(cloudsShown.greaterThan(0.5), () => {
    const p = positionWorld;
    const up = float(CLOUDS.height).sub(p.y).max(0).div(SUN[1]);
    const at = vec2(p.x.add(up.mul(SUN[0])), p.z.add(up.mul(SUN[2])));
    shade.assign(float(1).sub(cloudCover(at as unknown as Node<"vec2">).mul(CLOUDS.shadow)));
  });
  return shade;
});
