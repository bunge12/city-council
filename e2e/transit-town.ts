// The transit overlay's town (M6-17): the commute town (packages/sim/test/
// commute-town.ts), homes on a grid, a 2 km avenue south to a grid of
// offices and shops, with bus lanes on the avenue and two lines down it.
// Line 0 runs from the homes to the workplaces. Line 1 starts further into
// the homes and leaves the avenue at the workplaces' north edge, so the two
// share most of the avenue. Run until both have riders, then paused.

import { TIME_BALANCE, isRoadSegment, planPlaceStop, roadTypeIndex, segmentEnds, segmentTypeId, serialize, step, submit, type SimState } from "../packages/sim/src/index";
import { AVENUE_NORTH, AVENUE_SOUTH, GATE, commuteTown } from "../packages/sim/test/commute-town";

export { AVENUE_NORTH, AVENUE_SOUTH, GATE };
/** Where line 0's stops stand on the avenue's line, north to south. */
export const STOP_Z = [1110, 1490, 1870, 2630, 3390, 3770] as const;
/** The buses each line is saved with: line 0 runs just under full. */
export const BUSES = [14, 6] as const;

let seq = 50_000;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
  if (state.log.at(-1)?.seq !== seq) throw new Error(`${type} did not apply`);
}

function place(state: SimState, x: number, z: number): number {
  const plan = planPlaceStop(state, { x, z });
  if (!plan.ok) throw new Error(`no stop at ${x}, ${z}: ${plan.reason}`);
  send(state, "PlaceStop", { x, z });
  return plan.plan.id;
}

export function transitTown(days = 8, buses: readonly number[] = BUSES): SimState {
  const state = commuteTown();
  const r = state.roads;
  const avenue = Array.from(r.segFlags.keys()).filter((seg) => isRoadSegment(r, seg) && r.segType[seg] === roadTypeIndex("avenue"));
  send(state, "UpgradeRoad", { segments: avenue, ends: avenue.map((seg) => segmentEnds(r, seg)), types: avenue.map((seg) => segmentTypeId(r, seg)), type: "avenueBus" });
  const main = STOP_Z.map((z) => place(state, GATE.x, z));
  const homes = place(state, GATE.x - 144, GATE.z + 192);
  const works = place(state, GATE.x + 144, AVENUE_SOUTH.z + 96);
  send(state, "CreateLine", { stops: main });
  send(state, "CreateLine", { stops: [homes, main[1], main[2], main[4], works] });
  buses.forEach((n, line) => send(state, "SetLineBuses", { line, buses: n }));
  for (let k = 0; k < days * TIME_BALANCE.ticksPerDay; k++) step(state);
  send(state, "SetSpeed", { speed: 0 });
  return state;
}

export const transitTownFile = (): { state: SimState; bytes: Uint8Array } => {
  const state = transitTown();
  return { state, bytes: serialize(state) };
};
