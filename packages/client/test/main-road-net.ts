// Gives a junction of a test's road network a main road (M6-25), with the
// sim's own command.
import { createBareState, junctionTypeOf, step, submit, type RoadNetwork } from "@city-council/sim";

/** Runs the main road at `node` along segments `a` and `b`. */
export function giveMainRoad(net: RoadNetwork, node: number, a: number, b: number): void {
  const state = createBareState(1);
  state.roads = net;
  const payload = { node, x: net.nodeX[node], z: net.nodeZ[node], type: "mainRoad", main: [a, b] };
  const result = submit(state, { seq: 1, playerId: "p1", type: "SetJunction", payload });
  if (!result.ok) throw new Error(result.reason);
  while (state.pending.length > 0) step(state);
  if (junctionTypeOf(net, node) !== "mainRoad") throw new Error("the junction has no main road");
}
