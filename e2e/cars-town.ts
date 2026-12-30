// The cars town (M5-19, #483): a small town on seed 2026 south of its north
// outside connection, grown in Node with the daily assignment on until a
// morning peak has landed. A street comes in from the connection's stub to
// an avenue running east to west. Homes line the avenue's west end and
// offices its east end, 1.6 km apart, so the morning's commutes all drive along the
// avenue. A quiet street runs south off the avenue's west end with a few
// homes on it, and carries only their trips.
//
// With `industry` (M5-20), factories line the quiet street's west side too,
// for the industry sound.
import { MORNING_PEAK, TRAFFIC_BALANCE, creditMilestones, createState, fundCity, step, submit, trafficRoadVolume, type SimState } from "../packages/sim/src/index";
import { segmentIdLimit } from "../packages/sim/src/roads/network";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";

export const STUB = { x: 5592, z: 200 };
export const GATE = { x: 5592, z: 960 };
/**
 * How far east of the homes the offices start: past the longest walk
 * (M6-07), so the commutes drive. At 50 m most of them walked, and the
 * avenue was nearly empty.
 */
export const OFFICES_EAST = 1600;
/** The avenue, west to east. */
export const AVENUE = { from: { x: 5150, z: 960 }, to: { x: 6150 + OFFICES_EAST, z: 960 } };
/** The quiet street, south off the avenue near its west end. */
export const QUIET = { from: { x: 5250, z: 960 }, to: { x: 5250, z: 1250 } };
const DAY = 100;

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
}

/** The segment nearest the middle of a straight stretch from `a` to `b`, or -1. */
export function segmentNear(state: SimState, x: number, z: number): number {
  const net = state.roads;
  let best = -1;
  let bestD = Infinity;
  for (let s = 0; s < segmentIdLimit(net); s++) {
    if (((net.segFlags[s] ?? 0) & 1) === 0) continue;
    const a = net.segA[s] ?? 0;
    const b = net.segB[s] ?? 0;
    const mx = ((net.nodeX[a] ?? 0) + (net.nodeX[b] ?? 0)) / 2;
    const mz = ((net.nodeZ[a] ?? 0) + (net.nodeZ[b] ?? 0)) / 2;
    const d = Math.hypot(mx - x, mz - z);
    if (d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best;
}

/** The quiet street's west side, zoned industrial with `industry`. */
export const FACTORIES = { x: 5223, from: 1000, to: 1240 };

/** The town, grown with every bar held full, stepped on until the morning peak's assignment has landed. */
export function carsTown(options: { industry?: boolean } = {}): SimState {
  const was = TRAFFIC_BALANCE.assignment.enabled;
  TRAFFIC_BALANCE.assignment.enabled = true;
  try {
    const state = createState(2026);
    creditMilestones(state);
    fundCity(state, 50_000_000);
    send(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
    // In pieces of 400 m east of the old end, so each 500 m travel zone the offices stand in has a node, and with it a
    // source the travel table measures from: a zone with none has no route, and no one would take a job there.
    send(state, "BuildRoad", { from: AVENUE.from, to: { x: 6150, z: AVENUE.from.z }, type: "avenue" });
    for (let x = 6150; x < AVENUE.to.x; x += 400) send(state, "BuildRoad", { from: { x, z: AVENUE.from.z }, to: { x: Math.min(x + 400, AVENUE.to.x), z: AVENUE.from.z }, type: "avenue" });
    send(state, "BuildRoad", { from: QUIET.from, to: QUIET.to, type: "street" });
    // Homes along the avenue's west end and offices along its east end, both sides.
    for (const side of [-1, 1]) {
      const z = AVENUE.from.z + side * 35;
      send(state, "ZoneCells", { zone: "residential", density: 3, rects: [{ from: { x: 5280, z }, to: { x: 5420, z }, width: 44 }, { from: { x: 5430, z }, to: { x: 5570, z }, width: 44 }] });
      send(state, "ZoneCells", { zone: "office", density: 3, rects: [{ from: { x: 5620 + OFFICES_EAST, z }, to: { x: 5870 + OFFICES_EAST, z }, width: 44 }] });
      send(state, "ZoneCells", { zone: "office", density: 3, rects: [{ from: { x: 5890 + OFFICES_EAST, z }, to: { x: 6140 + OFFICES_EAST, z }, width: 44 }] });
    }
    // A few houses on the quiet street's east side.
    send(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 5277, z: 1000 }, to: { x: 5277, z: 1240 }, width: 44 }] });
    if (options.industry) send(state, "ZoneCells", { zone: "industrial", density: 1, rects: [{ from: { x: FACTORIES.x, z: FACTORIES.from }, to: { x: FACTORIES.x, z: FACTORIES.to }, width: 44 }] });
    holdDemand(FULL_DEMAND, () => {
      for (let t = 0; t < 30 * DAY; t++) step(state);
    });
    // On until a job that routed the morning peak has landed: every day's does since #569.
    while (state.traffic.from < 0 || state.traffic.periodFrom[MORNING_PEAK] !== state.traffic.from) step(state);
    return state;
  } finally {
    TRAFFIC_BALANCE.assignment.enabled = was;
  }
}

/** The morning volumes on the avenue and the quiet street, both ways together, for a check that the one is busier. */
export function volumes(state: SimState): { avenue: number; quiet: number; avenueSeg: number; quietSeg: number } {
  const avenueSeg = segmentNear(state, 5420, 960);
  const quietSeg = segmentNear(state, 5250, 1120);
  return { avenue: trafficRoadVolume(state, avenueSeg, 0), quiet: trafficRoadVolume(state, quietSeg, 0), avenueSeg, quietSeg };
}
