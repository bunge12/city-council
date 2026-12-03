// The traffic overlay's scale (issue #482): a road segment's volume over its
// capacity in the period the player picked, placed on the steps of
// `TRAFFIC_SCALE`. The mirror reads each segment's figures and writes their
// colours for the road shaders (protocol/traffic-load.ts, road-meshes.ts).

import { PERIODS } from "@city-council/sim";
import { TRAFFIC_SCALE, type TrafficStep } from "./config";
import { linearRgb } from "./road-geometry";

/** What the period picker and the readouts call each period, by its index in `PERIODS`. */
export const PERIOD_LABELS: readonly string[] = PERIODS.map((p) => ({ morningPeak: "Morning peak", midday: "Midday", eveningPeak: "Evening peak", night: "Night" })[p]);

/** The period the overlay shows until the player picks another: the morning peak (M5.md, "Periods"). */
export const DEFAULT_PERIOD = 0;

/** Whether `period` is a period's index. */
export function isPeriod(period: unknown): period is number {
  return typeof period === "number" && Number.isInteger(period) && period >= 0 && period < PERIODS.length;
}

/** The step of the scale volume over capacity `ratio` is on: the last whose `from` it reaches. */
export function trafficStep(ratio: number, steps: readonly TrafficStep[] = TRAFFIC_SCALE.steps): TrafficStep {
  let at = steps[0] as TrafficStep;
  for (const s of steps) if (ratio >= s.from) at = s;
  return at;
}

/** The colour, as sRGB hex, of a road at volume over capacity `ratio`. */
export function trafficColour(ratio: number): number {
  return trafficStep(ratio).colour;
}

/** Volume over capacity for `volume` cars on a road that carries `capacity` in the period; 0 for a road with none. */
export function trafficRatio(volume: number, capacity: number): number {
  return capacity > 0 ? volume / capacity : 0;
}

/** Linear RGB, as the road shaders take it, of the step volume over capacity `ratio` is on. */
export function trafficRgb(ratio: number): readonly number[] {
  const colour = trafficStep(ratio).colour;
  let rgb = STEP_RGB.get(colour);
  if (!rgb) {
    rgb = linearRgb(colour);
    STEP_RGB.set(colour, rgb);
  }
  return rgb;
}

const STEP_RGB = new Map<number, readonly number[]>();
