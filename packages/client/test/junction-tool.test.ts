// The traffic light tool (M5.7-20): what it says over a junction, a click's
// command and the click after it, the junctions it cannot switch, and a
// refusal from the sim. The host runs the sim's own commands on a city
// built in Node; the tool's state is a plain object standing in for the UI
// store.
import { describe, expect, it } from "vitest";
import { MORNING_PEAK, TRAFFIC_BALANCE, createBareState, creditMilestones, fundCity, junctionTypeOf, step, submit, unlockMilestone, type CommandResult, type SimState } from "@city-council/sim";
import { JUNCTION_TOOL } from "../src/tools/config";
import { INITIAL_JUNCTION_TOOL, JunctionToolController, type JunctionToolState } from "../src/tools/junction-tool";
import { INITIAL_ROAD_TOOL, type RoadToolState } from "../src/tools/road-tool";

const [X, Z] = [4400, 4700];
const { signals, priority } = TRAFFIC_BALANCE.junctions.delaySeconds;
let seq = 0;

function run(state: SimState, type: string, payload: unknown): CommandResult {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) return result;
  do step(state);
  while (state.pending.length > 0);
  return result;
}

/** Roads of `type` out from (X, Z) in `dirs`, 200 m each. */
function city(type: string, dirs: readonly [number, number][], first: readonly { from: readonly [number, number]; to: readonly [number, number]; type: string }[] = []): SimState {
  const state = createBareState(2026);
  fundCity(state, 1_000_000_000);
  creditMilestones(state, unlockMilestone("highways") + 1);
  state.speed = 0;
  const roads = [...first, ...dirs.map(([dx, dz]) => ({ from: [0, 0] as const, to: [200 * dx, 200 * dz] as const, type }))];
  for (const { from, to, type } of roads) {
    const r = run(state, "BuildRoad", { from: { x: X + from[0], z: Z + from[1] }, to: { x: X + to[0], z: Z + to[1] }, type });
    if (!r.ok) throw new Error(r.reason);
  }
  return state;
}

const FOUR: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function setUp(state: SimState) {
  let ui: RoadToolState & JunctionToolState & { trafficPeriod: number } = { ...INITIAL_ROAD_TOOL, ...INITIAL_JUNCTION_TOOL, trafficPeriod: MORNING_PEAK };
  let version = 0;
  const sent: unknown[] = [];
  let refuse: string | null = null;
  const tool = new JunctionToolController({
    get: () => ui,
    set: (patch) => (ui = { ...ui, ...patch }),
    city: () => state as never,
    version: () => version,
    send: (payload) => {
      sent.push(payload);
      const result = refuse === null ? run(state, "SetJunction", payload) : ({ ok: false, reason: refuse } as CommandResult);
      version++;
      return Promise.resolve(result);
    },
  });
  return { tool, sent, ui: () => ui, set: (patch: Partial<typeof ui>) => (ui = { ...ui, ...patch }), refuseWith: (r: string) => (refuse = r) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the traffic light tool (M5.7-20)", () => {
  it("says what a junction has and what each choice costs, and a click switches it and the next switches it back", async () => {
    const state = city("avenue", FOUR);
    const { tool, sent, ui } = setUp(state);
    expect(tool.hover(X, Z), "off").toBeNull();
    tool.toggle();
    const hover = tool.hover(X + 5, Z - 5);
    expect(hover).toMatchObject({ kind: "switch", x: X, z: Z, to: "priority", now: { type: "signals", seconds: { signals: signals.value, priority: priority.value } } });
    if (hover?.kind !== "switch") return;
    tool.click(X + 5, Z - 5);
    expect(ui().junctionPending, "on its way").toBe(hover.node);
    tool.click(X + 5, Z - 5); // A double click sends one command.
    await settle();
    expect(sent).toEqual([{ node: hover.node, x: X, z: Z, type: "priority" }]);
    expect(ui().junctionPending).toBeNull();
    expect(junctionTypeOf(state.roads, hover.node)).toBe("priority");
    expect(tool.hover(X + 5, Z - 5)).toMatchObject({ to: "signals", now: { type: "priority" } });
    tool.click(X, Z);
    await settle();
    expect(junctionTypeOf(state.roads, hover.node)).toBe("signals");
  });

  it("puts lights on a junction of streets, which gets yield signs from its roads", async () => {
    const state = city("street", FOUR.slice(0, 3));
    const { tool } = setUp(state);
    tool.toggle();
    const hover = tool.hover(X, Z);
    expect(hover).toMatchObject({ to: "signals", now: { type: "priority" } });
    tool.click(X, Z);
    await settle();
    expect(junctionTypeOf(state.roads, hover?.node ?? -1)).toBe("signals");
  });

  it("finds nothing out of reach, at a road's end or at a bend", () => {
    const { tool, sent } = setUp(city("street", FOUR.slice(0, 2)));
    tool.toggle();
    expect(tool.hover(X, Z), "a bend").toBeNull();
    expect(tool.hover(X + 200, Z), "an end").toBeNull();
    tool.click(X, Z);
    const four = setUp(city("street", FOUR)).tool;
    four.toggle();
    expect(four.hover(X + JUNCTION_TOOL.reachMetres - 1, Z)).not.toBeNull();
    expect(four.hover(X + JUNCTION_TOOL.reachMetres + 1, Z)).toBeNull();
    expect(sent).toEqual([]);
  });

  it("says why a merge cannot be switched, and sends nothing", () => {
    const { tool, sent, ui } = setUp(city("highwayRamp", [[1, 0.5]], [{ from: [-200, 0], to: [200, 0], type: "highway" }]));
    tool.toggle();
    const hover = tool.hover(X, Z);
    expect(hover?.kind).toBe("refused");
    tool.click(X, Z);
    expect(ui().junctionNote).toBe("A highway merge has no traffic lights or yield signs");
    expect(sent).toEqual([]);
  });

  it("gives the sim's reason when it refuses, and Escape and the button put the tool away", async () => {
    const { tool, ui, refuseWith } = setUp(city("street", FOUR));
    expect(tool.escape()).toBe(false);
    tool.toggle();
    refuseWith("no");
    tool.click(X, Z);
    await settle();
    expect(ui().junctionNote).toBe("no");
    expect(tool.escape()).toBe(true);
    expect(ui()).toMatchObject({ tool: null, junctionNote: null, junctionPending: null });
    tool.toggle();
    tool.toggle();
    expect(ui().tool).toBeNull();
  });
});
