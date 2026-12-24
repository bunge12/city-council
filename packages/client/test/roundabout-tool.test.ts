// The roundabout tool's state (M5.6-16): hovering a junction, opening a
// draft, the radius handle and the lanes each working the ring out again
// from the generator, and closing the tool, which keeps the draft as one
// plan. The host runs the sim's own commands on a city built in Node; the
// tool's state is a plain object standing in for the UI store.
import { describe, expect, it } from "vitest";
import {
  INTERCHANGE_BALANCE,
  createBareState,
  draftRoundabout,
  fundCity,
  planIds,
  planItems,
  planName,
  step,
  submit,
  type CommandResult,
  type SimState,
} from "@city-council/sim";
import { INITIAL_PLAN_MODE, type PlanModeState } from "../src/tools/plan-mode";
import { INITIAL_ROAD_TOOL, type RoadToolState } from "../src/tools/road-tool";
import { INITIAL_ROUNDABOUT_TOOL, RADIUS_STEP, RoundaboutToolController, handleDirection, radiusAt, roundaboutPlanName, type RoundaboutToolState } from "../src/tools/roundabout-tool";

/** Seed 2026 has a dry, nearly flat square round here (the generator's tests use it too). */
const [X, Z] = [4400, 4700];
const { minRadius: SMALLEST, maxRadius: LARGEST } = INTERCHANGE_BALANCE.roundabout;
let seq = 0;

function run(state: SimState, type: string, payload: unknown): CommandResult {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) return result;
  do step(state);
  while (state.pending.length > 0);
  return result;
}

/** A funded city with streets meeting at (X, Z) from the directions given, east (1, 0) and so on. */
function junctionCity(dirs: readonly [number, number][], type = "street"): SimState {
  const state = createBareState(2026);
  fundCity(state, 1_000_000_000);
  state.speed = 0;
  for (const [dx, dz] of dirs) {
    const r = run(state, "BuildRoad", { from: { x: X, z: Z }, to: { x: X + 200 * dx, z: Z + 200 * dz }, type, level: "ground", toLevel: "ground" });
    if (!r.ok) throw new Error(r.reason);
  }
  return state;
}

const FOUR: [number, number][] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

type Ui = RoadToolState & RoundaboutToolState & PlanModeState;

function setUp(state: SimState) {
  let ui: Ui = { ...INITIAL_ROAD_TOOL, ...INITIAL_ROUNDABOUT_TOOL, ...INITIAL_PLAN_MODE };
  let version = 0;
  const sent: { type: string; payload: unknown }[] = [];
  const tool = new RoundaboutToolController({
    get: () => ui,
    set: (patch) => {
      const before = ui.tool;
      ui = { ...ui, ...patch };
      if (ui.tool !== before) tool.toolChanged(ui.tool, before);
    },
    city: () => state as never,
    version: () => version,
    player: () => "p1",
    send: (type, payload) => {
      sent.push({ type, payload });
      const result = run(state, type, payload);
      version++;
      return Promise.resolve(result);
    },
  });
  return { tool, ui: () => ui, sent, bump: () => version++ };
}

describe("the roundabout tool (M5.6-16)", () => {
  it("shows the generator's ring at a junction, and nothing at the end of a road or away from roads", () => {
    const state = junctionCity(FOUR);
    const { tool } = setUp(state);
    expect(tool.hover(X, Z)).toEqual({ kind: "none" });
    tool.toggle();
    const hover = tool.hover(X + 3, Z - 2);
    expect(hover.kind).toBe("draft");
    if (hover.kind !== "draft") return;
    expect(hover.draft).toEqual(draftRoundabout(state, X + 3, Z - 2));
    expect(hover.draft.arms).toBe(4);
    // The same junction found from another point is the same answer, kept.
    expect(tool.hover(X - 4, Z + 1)).toBe(hover);
    expect(tool.hover(X + 200, Z)).toEqual({ kind: "none" });
    expect(tool.hover(X + 100, Z + 100)).toEqual({ kind: "none" });
  });

  it("a click opens the draft, with the Plan switch on and its handle out at the ring's radius", () => {
    const state = junctionCity(FOUR);
    const { tool, ui } = setUp(state);
    tool.toggle();
    tool.click(X + 2, Z + 2);
    expect(ui().roundaboutDraft).toEqual({ x: X, z: Z, radius: null, lanes: null });
    expect(ui().planOn).toBe(true);
    const result = tool.current();
    expect(result?.ok).toBe(true);
    if (!result?.ok) return;
    expect(result.radius).toBe(SMALLEST);
    const h = tool.handle();
    expect(h).not.toBeNull();
    if (!h) return;
    expect(h.value).toBe(SMALLEST);
    expect(Math.hypot(h.x - X, h.z - Z)).toBeCloseTo(SMALLEST, 6);
    // Between two roads, off the axes the four streets run along.
    expect(Math.abs(h.dx)).toBeGreaterThan(0.3);
    expect(Math.abs(h.dz)).toBeGreaterThan(0.3);
    expect([h.min, h.max]).toEqual([result.smallest, LARGEST]);
  });

  it("dragging the handle out changes the radius in steps, held to the range, along the line it started on", () => {
    const state = junctionCity(FOUR);
    const { tool, ui } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const h = tool.handle();
    if (!h) throw new Error("no handle");
    expect(tool.handleAt(h.x + 1, h.z, 2)).toBe(true);
    expect(tool.handleAt(h.x + 5, h.z, 2)).toBe(false);
    tool.dragStart();
    expect(tool.draggingHandle()).toBe(true);
    tool.dragMove(X + h.dx * 22.3, Z + h.dz * 22.3);
    expect(ui().roundaboutDraft?.radius).toBe(22.1);
    const wider = tool.current();
    expect(wider?.ok && wider.radius).toBe(22.1);
    // The handle keeps to the line it was grabbed on while the ring's pieces change under it.
    expect(tool.handle()?.dx).toBe(h.dx);
    tool.dragMove(X + h.dx * 400, Z + h.dz * 400);
    expect(ui().roundaboutDraft?.radius).toBe(LARGEST);
    tool.dragMove(X, Z);
    expect(ui().roundaboutDraft?.radius).toBe(h.min);
    tool.dragEnd();
    expect(tool.draggingHandle()).toBe(false);
  });

  it("radiusAt measures along the handle's line from the ring's centre, in steps", () => {
    const h = { x: 0, z: 0, value: 14, ox: 10, oz: 10, dx: 0.6, dz: 0.8, min: 13.1, max: 40 };
    // In half metres counted from the smallest, as the panel's slider counts them.
    expect(radiusAt(h, 10 + 0.6 * 20.2, 10 + 0.8 * 20.2)).toBe(20.1);
    expect(radiusAt(h, 10 + 0.6 * 20.4, 10 + 0.8 * 20.4)).toBe(20.6);
    expect(radiusAt(h, 10, 10)).toBe(13.1);
    expect(radiusAt(h, 1000, 1000)).toBe(40);
    expect(RADIUS_STEP).toBe(0.5);
  });

  it("a junction no ring fits carries the generator's reason, and a click says it", () => {
    // Two streets 8 m apart along the east road: the cut runs into the next junction.
    const state = junctionCity(FOUR);
    const r = run(state, "BuildRoad", { from: { x: X + 12, z: Z }, to: { x: X + 12, z: Z + 150 }, type: "street", level: "ground", toLevel: "ground" });
    if (!r.ok) throw new Error(r.reason);
    const { tool, ui } = setUp(state);
    tool.toggle();
    const hover = tool.hover(X, Z);
    expect(hover.kind).toBe("refused");
    tool.click(X, Z);
    expect(ui().roundaboutDraft).toBeNull();
    expect(ui().roundaboutNote).toBe(hover.kind === "refused" ? hover.reason : "");
  });

  it("a refused radius shows no ring, but the handle stays where the last ring put it", () => {
    const state = junctionCity(FOUR);
    const { tool } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const h = tool.handle();
    tool.setRadius(1);
    expect(tool.current()?.ok).toBe(false);
    expect(tool.shown()).toBeNull();
    expect(tool.handle()?.dx).toBe(h?.dx);
  });

  it("a radius refused part way up the range keeps the slider's range and the lanes, and a smaller one fits again", () => {
    // A large avenue whose east side is drawn in two strokes joined 24 m out: a ring of more than 14 m leaves under 10 m of the first.
    const state = junctionCity([[0, 1], [-1, 0], [0, -1]], "largeAvenue");
    for (const [from, to] of [[0, 24], [24, 200]] as const) {
      const r = run(state, "BuildRoad", { from: { x: X + from, z: Z }, to: { x: X + to, z: Z }, type: "largeAvenue", level: "ground", toLevel: "ground" });
      if (!r.ok) throw new Error(r.reason);
    }
    const { tool } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const first = tool.current();
    if (!first?.ok) throw new Error("no draft");
    expect(first.lanes).toBe(3);
    tool.setRadius(17.1);
    const refused = tool.current();
    expect(refused?.ok === false && refused.reason).toMatch(/would leave less than 10 m of a large avenue/);
    expect(tool.shown()).toBeNull();
    expect(tool.measured()).toMatchObject({ smallest: first.smallest, largest: LARGEST, lanes: 3 });
    expect(tool.handle()).toMatchObject({ value: 17.1, min: first.smallest, max: LARGEST });
    tool.setRadius(first.smallest);
    expect(tool.current()).toMatchObject({ ok: true, radius: first.smallest, lanes: 3 });
  });

  it("picking lanes drafts the ring of that type", () => {
    const state = junctionCity(FOUR);
    const { tool } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const before = tool.current();
    expect(before?.ok && before.type).toBe("roundabout1");
    tool.setLanes(2);
    const after = tool.current();
    expect(after?.ok && after.type).toBe("roundabout2");
    expect(after?.ok && after.lanes).toBe(2);
  });

  it("the handle sits through the widest gap between the roads", () => {
    // A T: roads east, west and south, so the widest gap faces north (negative z).
    const state = junctionCity([
      [1, 0],
      [-1, 0],
      [0, 1],
    ]);
    const draft = draftRoundabout(state, X, Z);
    if (!draft.ok) throw new Error(draft.reason);
    const d = handleDirection(draft);
    expect(d.dz).toBeCloseTo(-1, 6);
  });

  it("Build stores the draft as one plan and builds it; the junction is a ring afterwards", async () => {
    const state = junctionCity(FOUR);
    const { tool, ui, sent } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const result = tool.current();
    if (!result?.ok) throw new Error("no draft");
    const built = await tool.build();
    expect(built).toEqual({ ok: true });
    expect(sent.map((s) => s.type)).toEqual(["CreatePlan", "BuildPlan"]);
    expect((sent[0]?.payload as { name: string }).name).toBe("Roundabout 1");
    expect(ui().roundaboutDraft).toBeNull();
    expect(ui().roundaboutBusy).toBe(false);
    // The plan it was stored as is gone, and plan mode, which the draft turned on, is off again.
    expect(planIds(state.plans)).toEqual([]);
    expect(ui().planOn).toBe(false);
    // The ring's node is gone, and pointing there again reads the ring.
    const again = draftRoundabout(state, X, Z);
    expect(again.ok).toBe(false);
  });

  it("leaving the tool with a draft open keeps it as a plan; Escape drops it instead", async () => {
    const state = junctionCity(FOUR);
    const { tool, ui, sent } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    expect(tool.escape()).toBe(true);
    expect(ui().roundaboutDraft).toBeNull();
    expect(ui().tool).toBe("roundabout");
    tool.click(X, Z);
    const items = (tool.current() as { items: unknown[] }).items.length;
    tool.toggle();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.map((s) => s.type)).toEqual(["CreatePlan"]);
    const plans = state.plans;
    const ids = planIds(plans);
    expect(ids.map((id) => planName(plans, id))).toEqual(["Roundabout 1"]);
    expect(planItems(plans, ids[0] ?? -1).length).toBe(items);
    expect(ui().roundaboutDraft).toBeNull();
    expect(roundaboutPlanName(plans)).toBe("Roundabout 2");
  });
});
