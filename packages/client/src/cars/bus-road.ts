// What a bus sees on the road besides the other buses (#1136): the cars, the
// lights and the people on the crossings, for `BusSpacing` to ask about.

import { BUSES, VEHICLE_MODELS, CARS, TRUCKS } from "../render/config";
import { speedAt, type CarPath } from "../render/car-path";
import { busesTouch, waysCross, type BusPose, type BusSize, type RoadAhead } from "./bus-spacing";
import { peopleBetween, type FootCrossing } from "./give-way";
import type { Car, JunctionControl } from "./traffic-cars";
import { brakeOf } from "./vehicle";

export interface BusRoadHost {
  cars(): readonly Car[];
  /** The light road `seg` has at `node`, `ahead` real seconds from now, or null where there are none that change. */
  light(node: number, seg: number, ahead: number): "green" | "amber" | "red" | null;
  /** How the cars take turns at `node`, or null where they do not. */
  control(node: number): JunctionControl | null;
  crossings(): readonly FootCrossing[];
}

const CELL = 32;
/** A car by model: how wide it is. */
const widthOf = (model: number): number => [...CARS.models, ...TRUCKS.models][model]?.width ?? 2;

/** The road as it is now. */
export function roadAhead(host: BusRoadHost, size: BusSize): RoadAhead {
  const grid = new Map<number, { car: Car; pose: BusPose; size: BusSize; stops: number }[]>();
  const onJunction = new Map<number, Car[]>();
  for (const car of host.cars()) {
    const at = speedAt(car.path, car.seconds) * car.rate;
    const v = Number.isFinite(at) ? at : 0;
    const key = Math.floor(car.at.x / CELL) * 65536 + Math.floor(car.at.z / CELL);
    const cell = grid.get(key);
    const entry = { car, pose: car.at, size: { length: VEHICLE_MODELS[car.model]?.length ?? 5, width: widthOf(car.model) }, stops: (v * v) / (2 * brakeOf(car.model) * BUSES.carBrakes) };
    if (cell) cell.push(entry);
    else grid.set(key, [entry]);
    const node = car.cleared ? car.path.crossings[car.crossing]?.node : undefined;
    if (node === undefined) continue;
    const there = onJunction.get(node);
    if (there) there.push(car);
    else onJunction.set(node, [car]);
  }
  /** The furthest a car's middle may be from a bus's and the car still matter: both their lengths, and the most a car needs to stop. */
  const reach = size.length + CELL;
  const moved: BusPose = { x: 0, y: 0, z: 0, heading: 0 };
  return {
    car(pose, ahead) {
      if (grid.size === 0) return false;
      const [i0, i1, j0, j1] = [pose.x - reach, pose.x + reach, pose.z - reach, pose.z + reach].map((v) => Math.floor(v / CELL)) as [number, number, number, number];
      const [hx, hz] = [Math.cos(pose.heading), Math.sin(pose.heading)];
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          for (const c of grid.get(i * 65536 + j) ?? []) {
            const along = hx * Math.cos(c.pose.heading) + hz * Math.sin(c.pose.heading);
            // One going the bus's way will have driven on as far as it takes to stop.
            const on = along > CARS.straightCos ? c.stops : 0;
            moved.x = c.pose.x + Math.cos(c.pose.heading) * on;
            moved.y = c.pose.y;
            moved.z = c.pose.z + Math.sin(c.pose.heading) * on;
            moved.heading = c.pose.heading;
            if (busesTouch(pose, moved, size, 0, ahead, c.size)) return true;
          }
        }
      }
      return false;
    },
    lets(path: CarPath, crossing, seconds, near) {
      const { node, from } = crossing;
      const light = host.light(node, from, 0);
      if (light !== null) {
        if (light !== "green" || host.light(node, from, seconds) !== "green") return false;
      } else {
        const control = host.control(node);
        // At yield signs, and off the main road, it comes up to the junction before it takes it.
        const yields = control !== null && !(control.kind === "mainRoad" && control.phase.get(from) === 0);
        if (yields && !near) return false;
      }
      return !(onJunction.get(node) ?? []).some((c) => {
        const way = c.path.crossings[c.crossing];
        return way !== undefined && waysCross(path, crossing, c.path, way, size.width / 2 + widthOf(c.model) / 2 + BUSES.beside);
      });
    },
    people: (path, from, to) => peopleBetween(path, from, to, host.crossings()),
  };
}
