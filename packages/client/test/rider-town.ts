// A small town for following a bus rider (M6-18), on flat ground of seed
// 2026: a main street 3 km long with houses at its west end and shops by
// its east end, further apart than people walk, and a cross street in its
// middle. Line 0 runs from the houses to the middle. Line 1 starts a short
// walk away, on the cross street, and runs to the shops. Or, `direct`, one
// line runs all the way, and the town grows until people ride it. Stepped on
// until an assignment has landed the lines' paths, then paused.
import { BUILDING_ALIVE, ZONING_BALANCE, buildingInfo, createState, creditMilestones, fundCity, linePathOf, planPlaceStop, step, type SimState } from "@city-council/sim";
import { holdDemandBars } from "../src/protocol/held-demand";
import { command, withAssignment } from "./traffic-town";

const [X0, XM, X1] = [5300, 6800, 8300];
/** The houses and the shops reach this far from their ends of the street. */
const REACH = 600;
const Z = 1300;
/** Game days a `direct` town grows. */
const DAYS = 14;
export const RIDER_TOWN = { x: [X0, XM, X1], z: Z, home: { x: X0 + 300, z: Z }, work: { x: X1 - 300, z: Z } } as const;

export function riderTown({ direct = false }: { direct?: boolean } = {}): { state: SimState; stops: { home: number; change: number; cross: number; work: number }; home: number; office: number } {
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
    const road = (x0: number, z0: number, x1: number, z1: number) => send("BuildRoad", { from: { x: x0, z: z0 }, to: { x: x1, z: z1 }, type: "street" });
    road(5592, 200, 5592, Z);
    // In pieces, so each travel zone along it has a node (e2e/cars-town.ts).
    for (let x = X0; x < X1; x += 375) road(x, Z, x + 375, Z);
    road(XM, Z, XM, Z + 240);
    const zone = (kind: string, from: number, to: number): void => {
      for (let x = from; x < to; x += 200) for (const side of [-30, 30]) send("ZoneCells", { zone: kind, density: 1, rects: [{ from: { x, z: Z + side }, to: { x: Math.min(to, x + 200), z: Z + side }, width: 40 }] });
    };
    zone("residential", X0 + 20, X0 + REACH);
    zone("commercial", X1 - REACH, X1 - 20);
    const stop = (x: number, z: number): number => {
      const plan = planPlaceStop(state, { x, z });
      if (!plan.ok) throw new Error(`stop at ${x}, ${z}: ${plan.reason}`);
      send("PlaceStop", { x, z });
      return plan.plan.id;
    };
    const stops = { home: stop(RIDER_TOWN.home.x, Z), change: stop(XM - 90, Z), cross: stop(XM, Z + 90), work: stop(RIDER_TOWN.work.x, Z) };
    const lines = direct ? [[stops.home, stops.work]] : [[stops.home, stops.change], [stops.cross, stops.work]];
    lines.forEach((of, line) => {
      send("CreateLine", { stops: of });
      send("SetLineBuses", { line, buses: direct ? 8 : 3 });
    });
    const last = lines.length - 1;
    const nearest = (zoned: string, x: number): number => {
      let best = -1;
      let bestD = Infinity;
      for (let id = 0; id < state.buildings.flags.length; id++) {
        if (((state.buildings.flags[id] ?? 0) & BUILDING_ALIVE) === 0) continue;
        const b = buildingInfo(state, id);
        if (!b?.corners || b.zone !== ZONING_BALANCE.zones.findIndex((z) => z.id === zoned) + 1) continue;
        const d = Math.abs((b.corners[0] ?? 0) - x);
        if (d < bestD) {
          bestD = d;
          best = id;
        }
      }
      return best;
    };
    const release = holdDemandBars(100);
    try {
      for (let t = 0; direct && t < DAYS * 100; t++) step(state);
      for (let t = 0; t < 1500 && (linePathOf(state, last) === null || nearest("residential", 0) < 0 || nearest("commercial", 0) < 0); t++) step(state);
    } finally {
      release();
    }
    const [home, office] = [nearest("residential", X0), nearest("commercial", X1)];
    if (linePathOf(state, last) === null || home < 0 || office < 0) throw new Error("the town did not grow");
    send("SetSpeed", { speed: 0 });
    return { state, stops, home, office };
  });
}
