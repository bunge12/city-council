// The towns the bus tests ride (M6-09, M6-10): the commute town
// (commute-town.ts), homes on a grid, a 2 km avenue south to a grid of
// offices and shops, and nothing else, so every commute drives the avenue.
// Stops run down the avenue, which has bus lanes so a bus rides at free
// flow while the cars queue beside it.

import { expect } from "vitest";
import { TIME_BALANCE, planPlaceStop, step, type SimState } from "../src/index";
import { MODES, MODE_BUS, MODE_DRIVING } from "../src/traffic/modes";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { MORNING_PEAK, TRAFFIC_PERIODS, trafficVolume } from "../src/traffic/traffic";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { roadTypeIndex } from "../src/roads/balance";
import { AVENUE_NORTH, AVENUE_SOUTH, GATE, commuteTown } from "./commute-town";
import { submit } from "./seen-ends";

export const DAY = TIME_BALANCE.ticksPerDay;
export const P = TRAFFIC_PERIODS;

let seq = 10_000;

/** Sends a command, steps until it applies, and fails if it was refused or dropped. */
export function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  expect(result, type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(seq);
}

export function place(state: SimState, x: number, z: number): number {
  const plan = planPlaceStop(state, { x, z });
  if (!plan.ok) return expect.fail(`no stop at ${x},${z}: ${plan.reason}`);
  send(state, "PlaceStop", { x, z });
  return plan.plan.id;
}

/** Makes a line through `stops` and returns its id: the lowest free. */
export function line(state: SimState, stops: number[], buses = 4): number {
  let id = 0;
  while (id < state.lines.made.length && (state.lines.made[id] ?? -1) >= 0) id++;
  send(state, "CreateLine", { stops });
  if (buses !== 1) send(state, "SetLineBuses", { line: id, buses });
  return id;
}

export function days(state: SimState, n: number): void {
  for (let k = 0; k < n * DAY; k++) step(state);
}

/** The avenue's segments, from the homes to the workplaces. */
export function avenue(state: SimState): number[] {
  const r = state.roads;
  const types = [roadTypeIndex("avenue"), roadTypeIndex("avenueBus"), roadTypeIndex("avenueBike")];
  const out: number[] = [];
  for (let seg = 0; seg < segmentIdLimit(r); seg++) {
    if (isSegment(r, seg) && types.includes(r.segType[seg] ?? -1) && Math.abs((r.nodeX[r.segA[seg] ?? 0] ?? 0) - AVENUE_NORTH.x) < 1) out.push(seg);
  }
  return out;
}

/** The avenue's busiest morning figure, cars both ways. */
export function avenueMorning(state: SimState): number {
  let most = 0;
  for (const seg of avenue(state)) most = Math.max(most, trafficVolume(state, seg, MORNING_PEAK, 0) + trafficVolume(state, seg, MORNING_PEAK, 1));
  return most;
}

/** The city's trips a day by mode, in whole thousandths of a person, as the traffic keeps them. */
export function tripsByMode(state: SimState): number[] {
  const out = new Array<number>(MODES.length).fill(0);
  const m = state.traffic.modeTrips;
  for (let i = 0; i < m.length; i++) out[i % MODES.length] = (out[i % MODES.length] ?? 0) + (m[i] ?? 0);
  return out;
}

/** The zones the bus trips start from, ascending. */
export const trips = (state: SimState): number[] => {
  const out: number[] = [];
  for (let o = 0; o < TRAFFIC_ZONES; o++) if ((state.busTrips.first[o + 1] ?? 0) > (state.busTrips.first[o] ?? 0)) out.push(o);
  return out;
};

export const busShare = (state: SimState): number => {
  const t = tripsByMode(state);
  return (t[MODE_BUS] ?? 0) / ((t[MODE_BUS] ?? 0) + (t[MODE_DRIVING] ?? 0));
};

export const sum = (a: ArrayLike<number>): number => Array.from(a).reduce((x, y) => x + y, 0);

/** The stops a stop's figures by period add up to a day. */
export const daily = (figures: Float64Array, stop: number): number => sum(figures.subarray(stop * P, stop * P + P));

/** Down the avenue every 380 m, from inside the homes' grid to inside the workplaces': eight stops, north to south. */
export const STOP_Z = [1110, 1490, 1870, 2250, 2630, 3010, 3390, 3770];

export interface Town {
  state: SimState;
  stops: number[];
}

/** The commute town zoned at `density`, the avenue given bus lanes, stops down it and three days run with no line. */
export function busTown(density: number): Town {
  const state = commuteTown(density);
  send(state, "UpgradeRoad", { segments: avenue(state), type: "avenueBus" });
  expect(AVENUE_SOUTH.z).toBeLessThan(STOP_Z.at(-1) ?? 0);
  const stops = STOP_Z.map((z) => place(state, GATE.x, z));
  days(state, 3);
  return { state, stops };
}

