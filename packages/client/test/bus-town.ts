// A small town with bus lines for the bus tests (M6-14): a grid of three
// streets each way, 240 m apart, its middle row an avenue with bus lanes, on
// flat ground of seed 2026. Line 0 runs out and back over four stops, turning
// back at both ends. Line 1 runs one way round a block. Stepped on until an
// assignment has landed their paths, then paused.
import { busStationKind, cellAt, createState, creditMilestones, fundCity, linePathOf, planPlaceBusStation, planPlaceStop, step, type SimState } from "@city-council/sim";
import { command, withAssignment } from "./traffic-town";

export const BUS_TOWN = { x: [5300, 5540, 5780], z: [1300, 1540, 1780] } as const;
const [X0, X1, X2] = BUS_TOWN.x;
const [Z0, Z1, Z2] = BUS_TOWN.z;

export interface BusTownOptions {
  /** Buses on lines 0 and 1. */
  buses?: readonly [number, number];
  /** Called with the roads and lines built, before the assignment runs. */
  before?: (state: SimState, send: (type: string, payload: unknown) => void) => void;
}

export function busTown({ buses = [4, 3], before }: BusTownOptions = {}): SimState {
  return withAssignment(() => {
    const state = createState(2026);
    creditMilestones(state);
    fundCity(state, 1_000_000_000);
    const seq = { n: 0 };
    const send = (type: string, payload: unknown): void => {
      command(state, type, payload, seq);
      do step(state);
      while (state.pending.length > 0);
    };
    const road = (x0: number, z0: number, x1: number, z1: number, type: string) => send("BuildRoad", { from: { x: x0, z: z0 }, to: { x: x1, z: z1 }, type });
    for (const x of BUS_TOWN.x) road(x, Z0, x, Z2, "street");
    for (const z of BUS_TOWN.z) road(X0, z, X2, z, z === Z1 ? "avenueBus" : "street");
    const stop = (x: number, z: number): number => {
      const plan = planPlaceStop(state, { x, z });
      if (!plan.ok) throw new Error(`stop at ${x}, ${z}: ${plan.reason}`);
      send("PlaceStop", { x, z });
      return plan.plan.id;
    };
    const a = [stop(X0, Z0 + 120), stop(X0 + 120, Z1), stop(X1 + 120, Z1), stop(X2, Z1 + 120)];
    const b = [stop(X0 + 120, Z0), stop(X1, Z0 + 120), a[1] as number, a[0] as number];
    send("CreateLine", { stops: a });
    send("CreateLine", { stops: [...b, b[0]] });
    buses.forEach((n, line) => {
      if (n > 1) send("SetLineBuses", { line, buses: n });
    });
    before?.(state, send);
    for (let t = 0; t < 600 && linePathOf(state, 1) === null; t++) step(state);
    if (linePathOf(state, 1) === null) throw new Error("no assignment landed the lines' paths");
    send("SetSpeed", { speed: 0 });
    return state;
  });
}

/** `busTown` with three lines more that share its stops and cross at its middle, `each` buses on each: two end at the same stops from either side, where their buses turn round. */
export function busyTown(buses: readonly [number, number], each: number): SimState {
  return busTown({
    buses,
    before: (state, send) => {
      const stop = (x: number, z: number): number => {
        const plan = planPlaceStop(state, { x, z });
        if (!plan.ok) throw new Error(`stop at ${x}, ${z}: ${plan.reason}`);
        send("PlaceStop", { x, z });
        return plan.plan.id;
      };
      const [avenueWest, avenueEast] = [1, 2];
      const [south, southWest, southEast, east] = [stop(X1, Z2 - 120), stop(X0 + 120, Z2), stop(X2 - 120, Z2), stop(X2, Z0 + 120)];
      send("CreateLine", { stops: [south, avenueWest, southWest] });
      send("CreateLine", { stops: [southEast, south, avenueEast, east] });
      send("CreateLine", { stops: [avenueWest, avenueEast] });
      for (const line of [2, 3, 4]) send("SetLineBuses", { line, buses: each });
    },
  });
}

/** The `PlaceBusStation` payload for a station of kind `station` with the middle of its lot near (x, z), a point beside a road, or null where no road is. Worked out from the sim's cells alone: the browser specs cannot load the station tool. */
export function stationPayload(state: SimState, station: string, x: number, z: number): { station: string; segment: number; side: number; place: number } | null {
  const cell = cellAt(state, x, z);
  return cell && { station, segment: cell.segment, side: cell.side, place: Math.max(0, cell.place - Math.floor((busStationKind(station)?.width ?? 0) / 2)) };
}

/** Places a bus station of kind `station` with the middle of its lot near (x, z), a point beside a road (M6-24). Returns its stop. */
export function placeStation(state: SimState, send: (type: string, payload: unknown) => void, station: string, x: number, z: number): number {
  const payload = stationPayload(state, station, x, z);
  const plan = planPlaceBusStation(state, payload);
  if (!plan.ok) throw new Error(`station at ${x}, ${z}: ${plan.reason}`);
  send("PlaceBusStation", payload);
  return plan.plan.stop.id;
}
