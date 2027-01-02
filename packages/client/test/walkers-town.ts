// A small town where people walk, for the walkers' tests (M6-15): on flat
// ground of seed 2026, a street of shops with a street of houses a block
// south of it and another a block further, joined by three cross streets,
// and an avenue east from the shops to blocks of flats past walking
// distance, with a bus line between the two. Grown until a morning peak's
// assignment has landed with riders on the bus, then paused.
import { createState, creditMilestones, fundCity, planPlaceStop, step, type SimState } from "@city-council/sim";
import { holdDemandBars } from "../src/protocol/held-demand";
import { command, withAssignment } from "./traffic-town";

const DAY = 100;
/** The cross streets, west to east, and the shops' and houses' streets, north to south. */
export const WALK_TOWN = { x: [5300, 5540, 5780], shops: 1300, houses: [1540, 1780], flats: { from: 7300, to: 7600 } } as const;
/** The middle of the shops' west block, and of the quiet street's. */
export const SHOP_STREET = { x: 5420, z: WALK_TOWN.shops };
export const HOUSE_STREET = { x: 5420, z: WALK_TOWN.houses[1] };

/** The town after `days` days, its own streets of type `street`: "streetBike" for bike lanes (M6-16). */
export function walkersTown(days = 12, street = "street"): SimState {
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
    const [x0, , x2] = WALK_TOWN.x;
    const z0 = WALK_TOWN.shops;
    const z2 = WALK_TOWN.houses[1];
    road(5592, 200, 5592, z0, "street");
    for (const x of WALK_TOWN.x) road(x, z0, x, z2, street);
    for (const z of [z0, ...WALK_TOWN.houses]) road(x0, z, x2, z, street);
    // In pieces, so each travel zone along it has a node (e2e/cars-town.ts).
    for (let x: number = x2; x < WALK_TOWN.flats.to; x += 380) road(x, z0, Math.min(x + 380, WALK_TOWN.flats.to), z0, "avenue");
    /** Zones a strip along a road, in the 200 m pieces one command takes. */
    const zone = (kind: string, density: number, z: number, from: number, to: number): void => {
      for (let x = from; x < to; x += 200) send("ZoneCells", { zone: kind, density, rects: [{ from: { x, z }, to: { x: Math.min(x + 200, to), z }, width: 40 }] });
    };
    for (const [a, b] of [[x0 + 30, 5510], [5570, x2 - 30]] as const) {
      zone("commercial", 1, z0 - 30, a, b);
      zone("commercial", 1, z0 + 30, a, b);
      for (const z of WALK_TOWN.houses) for (const side of [-30, 30]) zone("residential", 1, z + side, a, b);
    }
    for (const side of [-35, 35]) zone("residential", 3, z0 + side, WALK_TOWN.flats.from, WALK_TOWN.flats.to - 20);
    const stop = (x: number): number => {
      const plan = planPlaceStop(state, { x, z: z0 });
      if (!plan.ok) throw new Error(`stop at ${x}: ${plan.reason}`);
      send("PlaceStop", { x, z: z0 });
      return plan.plan.id;
    };
    const line = [stop(5420), stop(5660), stop(7450)];
    send("CreateLine", { stops: line });
    send("SetLineBuses", { line: 0, buses: 8 });
    const release = holdDemandBars(100);
    try {
      for (let t = 0; t < days * DAY; t++) step(state);
      while (state.traffic.periodFrom[0] !== state.traffic.from || state.traffic.from < 0) step(state);
    } finally {
      release();
    }
    send("SetSpeed", { speed: 0 });
    return state;
  });
}
