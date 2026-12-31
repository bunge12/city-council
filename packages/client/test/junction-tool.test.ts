// The road signs tool (M5.7-20, M6-25): what it says over a junction, the
// card a click opens, the command each choice sends, moving the main road,
// the junctions it cannot switch, and a refusal from the sim. The host runs the sim's own commands on a city
// built in Node; the tool's state is a plain object standing in for the UI
// store.
import { describe, expect, it } from "vitest";
import { MORNING_PEAK, TRAFFIC_BALANCE, createBareState, creditMilestones, fundCity, junctionTypeOf, mainRoadAt, step, submit, unlockMilestone, type CommandResult, type SimState } from "@city-council/sim";
import { JUNCTION_TOOL } from "../src/tools/config";
import { INITIAL_JUNCTION_TOOL, JunctionToolController, junctionCardPlace, mainRoadShapes, mainRoadShown, type JunctionToolState } from "../src/tools/junction-tool";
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

describe("the road signs tool (M5.7-20, M6-25)", () => {
  it("says what a junction has, opens its card on a click, and each choice sends one command", async () => {
    const state = city("avenue", FOUR);
    const { tool, sent, ui } = setUp(state);
    expect(tool.hover(X, Z), "off").toBeNull();
    tool.toggle();
    const hover = tool.hover(X + 5, Z - 5);
    expect(hover).toMatchObject({ kind: "switch", x: X, z: Z, now: { type: "signals", main: null, seconds: { signals: signals.value, priority: priority.value } } });
    const node = hover?.node ?? -1;
    expect(tool.card()).toBeNull();
    tool.choose("priority");
    expect(sent, "no card is open").toEqual([]);
    tool.click(X + 5, Z - 5);
    expect(sent, "a click only opens the card").toEqual([]);
    expect(tool.card()).toMatchObject({ node, now: { type: "signals" } });
    tool.choose("signals");
    expect(sent, "it has them already").toEqual([]);
    tool.choose("priority");
    expect(ui().junctionPending, "on its way").toBe(node);
    tool.choose("priority"); // A double click sends one command.
    await settle();
    expect(sent).toEqual([{ node, x: X, z: Z, type: "priority" }]);
    expect(ui().junctionPending).toBeNull();
    expect(junctionTypeOf(state.roads, node)).toBe("priority");
    expect(tool.card(), "the card stays open").toMatchObject({ node, now: { type: "priority" } });
    tool.choose("signals");
    await settle();
    expect(junctionTypeOf(state.roads, node)).toBe("signals");
  });

  it("gives a crossing the main road the card shows, and moves it round every two roads and back", async () => {
    const state = city("street", FOUR);
    const { tool, sent } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const card = tool.card();
    const node = card?.node ?? -1;
    if (!card) return expect(card).not.toBeNull();
    const first = mainRoadShown(card.now)?.road;
    tool.turnMainRoad();
    expect(sent, "it has no main road to move").toEqual([]);
    tool.choose("mainRoad");
    await settle();
    expect(sent).toEqual([{ node, x: X, z: Z, type: "mainRoad", main: first }]);
    expect(mainRoadAt(state.roads, node)).toEqual(first);
    // Six ways to pick two of four roads.
    const seen = new Set([String(first)]);
    for (let k = 0; k < 5; k++) {
      tool.turnMainRoad();
      await settle();
      seen.add(String(mainRoadAt(state.roads, node)));
    }
    expect(seen.size).toBe(6);
    tool.turnMainRoad();
    await settle();
    expect(mainRoadAt(state.roads, node)).toEqual(first);
    // Its strips start at the junction and go no further than they should.
    const shapes = mainRoadShapes(state.roads, node, first as [number, number]);
    expect(shapes).toHaveLength(2);
  });

  it("closes the card on a click away or on the same junction, with Escape, and when the junction goes", () => {
    const state = city("street", FOUR);
    const { tool, set, ui } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    expect(tool.card()).not.toBeNull();
    tool.click(X, Z);
    expect(tool.card()).toBeNull();
    tool.click(X, Z);
    tool.click(X + 100, Z + 100);
    expect(tool.card()).toBeNull();
    tool.click(X, Z);
    expect(tool.escape()).toBe(true);
    expect(tool.card()).toBeNull();
    expect(ui().tool, "Escape closes the card first").toBe("junction");
    set({ junctionPicked: { node: tool.hover(X, Z)?.node ?? -1, x: X + 1, z: Z } });
    expect(tool.card(), "another node took its place").toBeNull();
  });

  it("puts the card beside the junction and whole on the page", () => {
    const { width, height, gap, margin } = JUNCTION_TOOL.card;
    expect(junctionCardPlace({ x: 500, y: 400 }, 1280, 800)).toEqual({ x: 500 + gap, y: Math.min(400 - height / 2, 800 - height - JUNCTION_TOOL.card.dock) });
    expect(junctionCardPlace({ x: 1200, y: 400 }, 1280, 800).x).toBe(1200 - gap - width);
    for (const at of [{ x: -50, y: -50 }, { x: 1300, y: 900 }]) {
      const p = junctionCardPlace(at, 1280, 800);
      expect(p.x).toBeGreaterThanOrEqual(margin);
      expect(p.y).toBeGreaterThanOrEqual(margin);
      expect(p.x + width).toBeLessThanOrEqual(1280);
      expect(p.y + height).toBeLessThanOrEqual(800);
    }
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
    tool.choose("signals");
    await settle();
    expect(ui().junctionNote).toBe("no");
    expect(tool.escape()).toBe(true);
    expect(tool.escape()).toBe(true);
    expect(ui()).toMatchObject({ tool: null, junctionPicked: null, junctionNote: null, junctionPending: null });
    tool.toggle();
    tool.toggle();
    expect(ui().tool).toBeNull();
  });
});
