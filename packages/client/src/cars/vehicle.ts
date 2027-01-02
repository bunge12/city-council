// What the drawing rules need of a vehicle's model: its size and how hard it speeds up and brakes.

import { BIKE_MODEL, CARS, CYCLISTS, TRUCKS, VEHICLE_MODELS } from "../render/config";

/** Whether model `model` of `VEHICLE_MODELS` is a truck. */
export function isTruck(model: number): boolean {
  return VEHICLE_MODELS[model]?.truck === true;
}

/** Whether `model` is a bike (M6-16), which shares the road with the cars but is drawn and moved by cars/cyclists.ts. */
export function isBike(model: number): boolean {
  return model === BIKE_MODEL;
}

/** Half of vehicle model `model`'s length, metres: the gap rules space a truck by its whole length. */
export function halfLength(model: number): number {
  return (isBike(model) ? CYCLISTS.length : (VEHICLE_MODELS[model]?.length ?? 4.6)) / 2;
}

/** Half of vehicle model `model`'s width, metres. */
export function halfWidth(model: number): number {
  if (isBike(model)) return CYCLISTS.width / 2;
  return (CARS.models[model]?.width ?? TRUCKS.models[model - CARS.models.length]?.width ?? 1.8) / 2;
}

/** How hard vehicle model `model` brakes, real metres a second squared: a truck more gently than a car. */
export function brakeOf(model: number): number {
  return isBike(model) ? CYCLISTS.brake : (VEHICLE_MODELS[model]?.brake ?? CARS.brake);
}

/** How hard vehicle model `model` speeds up, real metres a second squared. */
export function accelOf(model: number): number {
  return isBike(model) ? CYCLISTS.accel : (VEHICLE_MODELS[model]?.accel ?? CARS.accel);
}

/** Metres sideways vehicles of models `a` and `b` may be apart and be in one lane. A car passes a bike at the road's edge where the two fit side by side; a truck does not fit, and follows it. */
export function laneTolerance(a: number, b: number): number {
  return isBike(a) || isBike(b) ? halfWidth(a) + halfWidth(b) : CARS.laneTolerance;
}
