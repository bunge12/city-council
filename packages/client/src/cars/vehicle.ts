// What the drawing rules need of a vehicle's model: its length and how hard it brakes.

import { CARS, VEHICLE_MODELS } from "../render/config";

/** Whether model `model` of `VEHICLE_MODELS` is a truck. */
export function isTruck(model: number): boolean {
  return VEHICLE_MODELS[model]?.truck === true;
}

/** Half of vehicle model `model`'s length, metres: the gap rules space a truck by its whole length. */
export function halfLength(model: number): number {
  return (VEHICLE_MODELS[model]?.length ?? 4.6) / 2;
}

/** How hard vehicle model `model` brakes, real metres a second squared: a truck more gently than a car. */
export function brakeOf(model: number): number {
  return VEHICLE_MODELS[model]?.brake ?? CARS.brake;
}
