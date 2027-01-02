// The cycling overlay's town (M6-16): the commute town (packages/sim/test/
// commute-town.ts), homes on a grid, a 2 km avenue south to a grid of
// offices and shops. With no bike lane the avenue is too uncomfortable for
// its length and next to nobody rides it; with protected lanes a good part
// of the commuters do (packages/sim/test/cycling-split.test.ts). Run until
// the trips have settled, then paused.

import { TIME_BALANCE, isRoadSegment, roadTypeIndex, segmentEnds, segmentTypeId, serialize, step, submit, type SimState } from "../packages/sim/src/index";
import { AVENUE_NORTH, AVENUE_SOUTH, GATE, commuteTown } from "../packages/sim/test/commute-town";

export { AVENUE_NORTH, AVENUE_SOUTH, GATE };

/** The `UpgradeRoad` payload that gives the whole avenue protected bike lanes. */
export function lanesForAvenue(state: SimState): { segments: number[]; ends: ReturnType<typeof segmentEnds>[]; types: string[]; type: string } {
  const r = state.roads;
  const segments = Array.from(r.segFlags.keys()).filter((seg) => isRoadSegment(r, seg) && r.segType[seg] === roadTypeIndex("avenue"));
  return { segments, ends: segments.map((seg) => segmentEnds(r, seg)), types: segments.map((seg) => segmentTypeId(r, seg)), type: "avenueBike" };
}

/** The town after `days` days, with bike lanes down the avenue from the first if `lanes`. */
export function cyclingTownFile({ lanes, days = 4 }: { lanes: boolean; days?: number }): { state: SimState; bytes: Uint8Array } {
  const state = commuteTown();
  let seq = 60_000;
  const send = (type: string, payload: unknown): void => {
    const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
    if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
    do step(state);
    while (state.pending.length > 0);
    if (state.log.at(-1)?.seq !== seq) throw new Error(`${type} did not apply`);
  };
  if (lanes) send("UpgradeRoad", lanesForAvenue(state));
  for (let k = 0; k < days * TIME_BALANCE.ticksPerDay; k++) step(state);
  send("SetSpeed", { speed: 0 });
  return { state, bytes: serialize(state) };
}
