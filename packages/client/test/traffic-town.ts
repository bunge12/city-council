// A small town for the traffic tests (M5-13): a street in from seed 2026's
// north outside connection, zoned R1 on its north side and C1 on its south,
// grown for ten game days, and a switch that holds the daily assignment on.
// With `industry` (M5.7-15) a strip of factories lines the street's west
// side too: they take raw materials in from the connection and send what
// goods the shops do not take out to it.
import { TRAFFIC_BALANCE, createState, step, submit, type SimState } from "@city-council/sim";
import { holdDemandBars } from "../src/protocol/held-demand";

const DAY = 100;

/** Submits a command for the next step, or throws why it was refused. */
export function command(state: SimState, type: string, payload: unknown, seq: { n: number }): void {
  const result = submit(state, { seq: ++seq.n, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
}

/** The town, grown with every bar held full. */
export function trafficTown(seq: { n: number } = { n: 0 }, options: { industry?: boolean } = {}): SimState {
  const state = createState(2026);
  command(state, "BuildRoad", { from: { x: 5592, z: 200 }, to: { x: 5592, z: 960 }, type: "street" }, seq);
  step(state);
  command(state, "BuildRoad", { from: { x: 5592, z: 960 }, to: { x: 5592 + 384, z: 960 }, type: "street" }, seq);
  step(state);
  command(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 5594, z: 931 }, to: { x: 5840, z: 931 }, width: 44 }] }, seq);
  command(state, "ZoneCells", { zone: "commercial", density: 1, rects: [{ from: { x: 5594, z: 989 }, to: { x: 5840, z: 989 }, width: 44 }] }, seq);
  if (options.industry) command(state, "ZoneCells", { zone: "industrial", density: 1, rects: [{ from: { x: 5566, z: 660 }, to: { x: 5566, z: 900 }, width: 48 }] }, seq);
  const release = holdDemandBars(100);
  try {
    for (let t = 0; t < 10 * DAY; t++) step(state);
  } finally {
    release();
  }
  return state;
}

/** Runs `body` with the daily assignment job on, whatever traffic.json says. Puts the switch back after. */
export function withAssignment<T>(body: () => T): T {
  const was = TRAFFIC_BALANCE.assignment.enabled;
  TRAFFIC_BALANCE.assignment.enabled = true;
  try {
    return body();
  } finally {
    TRAFFIC_BALANCE.assignment.enabled = was;
  }
}
