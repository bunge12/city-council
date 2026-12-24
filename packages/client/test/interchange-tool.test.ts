// The interchange tool's state (M5.6-13): hovering a crossing, opening a
// draft, each adjustment working the items out again from the generator,
// and closing the tool, which keeps the draft as one plan. The host here
// runs the sim's own commands on a city built in Node; the tool's state is
// a plain object standing in for the UI store.
import { describe, expect, it } from "vitest";
import {
  INTERCHANGE_BALANCE,
  createState,
  creditMilestones,
  draftInterchange,
  fundCity,
  planIds,
  planItems,
  planName,
  step,
  submit,
  terrainOf,
  unlockMilestone,
  type CommandResult,
  type PlanRoadInput,
  type SimState,
} from "@city-council/sim";
import { INITIAL_INTERCHANGE_TOOL, InterchangeToolController, draftPlanName, handlesOf, lengthAt, optionsOf, templateName, type InterchangeToolState } from "../src/tools/interchange-tool";
import { INITIAL_PLAN_MODE, type PlanModeState } from "../src/tools/plan-mode";
import { INITIAL_ROAD_TOOL, RoadToolController, offersInterchange, previewRoad, type RoadToolState } from "../src/tools/road-tool";
import { sameLevelT } from "./same-level-saves";

const [X, Z] = [5500, 1500];
let seq = 0;

function run(state: SimState, type: string, payload: unknown): CommandResult {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) return result;
  do step(state);
  while (state.pending.length > 0);
  return result;
}

/** A funded city past the highway's milestone with an elevated highway east to west over a street at `degrees`. */
function crossingCity(degrees = 90): SimState {
  const state = createState(2026);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  state.speed = 0;
  const at = (x: number, z: number) => ({ x: Math.round(x), z: Math.round(z) });
  const roads = [
    { from: at(X - 900, Z), to: at(X - 500, Z), type: "highway", level: "ground", toLevel: "elevated1" },
    { from: at(X - 500, Z), to: at(X + 500, Z), type: "highway", level: "elevated1" },
    { from: at(X + 500, Z), to: at(X + 900, Z), type: "highway", level: "elevated1", toLevel: "ground" },
  ];
  const [dx, dz] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  roads.push({ from: at(X - 900 * dx, Z - 900 * dz), to: at(X + 900 * dx, Z + 900 * dz), type: "street", level: "ground", toLevel: "ground" });
  for (const road of roads) {
    const r = run(state, "BuildRoad", road);
    if (!r.ok) throw new Error(r.reason);
  }
  return state;
}

type Ui = RoadToolState & InterchangeToolState & PlanModeState;

function setUp(state: SimState) {
  let ui: Ui = { ...INITIAL_ROAD_TOOL, ...INITIAL_INTERCHANGE_TOOL, ...INITIAL_PLAN_MODE };
  let version = 0;
  const sent: { type: string; payload: unknown }[] = [];
  const tool = new InterchangeToolController({
    get: () => ui,
    set: (patch) => {
      const before = ui.tool;
      ui = { ...ui, ...patch };
      // As the page's store subscription does.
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

describe("the interchange tool", () => {
  it("is locked until highways open, and turns on with them", () => {
    const short = createState(2026);
    creditMilestones(short, unlockMilestone("highways"));
    const locked = setUp(short);
    expect(locked.tool.lock()).toMatch(/locked until/i);
    locked.tool.toggle();
    expect(locked.ui().tool).toBe(null);
    const open = setUp(crossingCity());
    expect(open.tool.lock()).toBe(null);
    open.tool.toggle();
    expect(open.ui().tool).toBe("interchange");
  });

  it("hovering the crossing shows the generator's default diamond, and anywhere else shows nothing", () => {
    const state = crossingCity();
    const { tool } = setUp(state);
    tool.toggle();
    const hover = tool.hover(X + 5, Z - 5);
    expect(hover.kind).toBe("draft");
    if (hover.kind !== "draft") return;
    expect(hover.draft.template).toBe("diamond");
    const same = draftInterchange(state, X, Z);
    if (!same.ok) expect.fail(same.reason);
    expect(hover.draft.items).toEqual(same.items);
    // The same crossing from another point gives the same answer, worked out once.
    expect(tool.hover(X - 10, Z + 10)).toBe(hover);
    // Over the highway far from the street, and over open ground: nothing.
    expect(tool.hover(X + 450, Z).kind).toBe("none");
    expect(tool.hover(X + 300, Z + 400).kind).toBe("none");
  });

  it("a crossing at too sharp an angle carries the generator's reason, and a click opens no draft", () => {
    const { tool, ui } = setUp(crossingCity(40));
    tool.toggle();
    const hover = tool.hover(X, Z);
    expect(hover).toEqual({ kind: "refused", reason: expect.stringContaining("less than 60 degrees") });
    tool.click(X, Z);
    expect(ui().interchangeDraft).toBe(null);
    expect(ui().interchangeNote).toContain("less than 60 degrees");
  });

  it("a click opens the draft at the crossing, with the Plan switch on, and nothing is sent", () => {
    const { tool, ui, sent } = setUp(crossingCity());
    tool.toggle();
    tool.click(X + 8, Z + 3);
    expect(ui().interchangeDraft).toEqual({ x: X, z: Z, template: "diamond", leave: null, land: null, drop: [] });
    expect(ui().planOn).toBe(true);
    expect(sent).toEqual([]);
    const result = tool.current();
    expect(result?.ok && result.items.length).toBe(4);
    expect(tool.fits()).toEqual(["diamond"]);
    // With a draft open the hover shows nothing of its own.
    expect(tool.hover(X, Z).kind).toBe("none");
  });

  it("each adjustment works the items out again from the generator", () => {
    const state = crossingCity();
    const { tool, ui } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const first = tool.current();
    if (!first?.ok) expect.fail("no draft");

    tool.setLength("land", 300);
    const landed = tool.current();
    if (!landed?.ok) expect.fail("no draft");
    expect(landed.items).toEqual((draftInterchange(state, X, Z, { template: "diamond", land: 300 }) as { items: unknown }).items);
    expect(landed.items).not.toEqual(first.items);

    tool.setLength("leave", 400);
    expect(optionsOf(ui().interchangeDraft as NonNullable<Ui["interchangeDraft"]>)).toEqual({ template: "diamond", leave: 400, land: 300 });
    const left = tool.current();
    if (!left?.ok) expect.fail("no draft");
    expect(left.items).toEqual((draftInterchange(state, X, Z, { template: "diamond", leave: 400, land: 300 }) as { items: unknown }).items);

    tool.toggleRamp("entry1");
    tool.toggleRamp("exit2");
    const half = tool.current();
    if (!half?.ok) expect.fail("no draft");
    expect(half.names).toEqual(["exit1", "entry2"]);
    tool.toggleRamp("exit2");
    expect((tool.current() as { names: string[] }).names).toEqual(["exit1", "entry2", "exit2"]);

    // Every ramp left out: the generator's reason, and the handles stay where they were.
    for (const r of ["exit1", "entry2", "exit2"]) tool.toggleRamp(r);
    expect(tool.current()).toEqual({ ok: false, reason: "A diamond needs at least one ramp" });
    expect(tool.handles().length).toBe(2);
  });

  it("the handles sit where the first ramp kept leaves the highway and lands on the road, and a drag along them sets the lengths", () => {
    const { tool, ui } = setUp(crossingCity());
    tool.toggle();
    tool.click(X, Z);
    const d = INTERCHANGE_BALANCE.diamond;
    const handles = tool.handles();
    const leave = handles.find((h) => h.which === "leave");
    const land = handles.find((h) => h.which === "land");
    if (!leave || !land) expect.fail("no handles");
    expect(leave.value).toBe(d.leave);
    expect(land.value).toBe(d.land);
    expect(Math.abs(leave.z - Z)).toBeLessThan(1);
    expect(Math.abs(Math.abs(leave.x - X) - d.leave)).toBeLessThan(1);
    expect(Math.abs(land.x - X)).toBeLessThan(1);
    expect(Math.abs(Math.abs(land.z - Z) - d.land)).toBeLessThan(1);
    expect(tool.handleAt(land.x + 3, land.z - 2, 10)).toEqual(land);
    expect(tool.handleAt(land.x + 30, land.z, 10)).toBe(null);

    tool.dragStart("land");
    tool.dragMove(land.x + 7, Z + Math.sign(land.z - Z) * 351.4);
    tool.dragEnd();
    expect(ui().interchangeDraft?.land).toBe(351);
    // Past the end of its range a handle stops there.
    tool.dragStart("leave");
    tool.dragMove(X + Math.sign(leave.x - X) * 5000, Z);
    tool.dragEnd();
    expect(ui().interchangeDraft?.leave).toBe(d.max);
    expect(lengthAt(leave, leave.x, leave.z)).toBe(d.leave);
    // So far along, the highway is not straight and level for the ramps: the generator's reason.
    expect(tool.current()).toMatchObject({ ok: false });
    tool.setLength("leave", d.leave);
    // A half diamond on the other side: the handles move to its ramps.
    tool.toggleRamp("exit1");
    tool.toggleRamp("entry2");
    const other = tool.handles().find((h) => h.which === "leave");
    expect(Math.sign((other?.x ?? X) - X)).toBe(-Math.sign(leave.x - X));
  });

  it("a trumpet's handles are on the ending highway and where a slip ramp leaves the through highway", () => {
    // A same-level T stands only in a city saved before M5.6-14.
    const state = sameLevelT();
    const draft = draftInterchange(state, X, Z);
    if (!draft.ok) expect.fail(draft.reason);
    expect(draft.template).toBe("trumpet");
    const handles = handlesOf(draft, null, null);
    const land = handles.find((h) => h.which === "land");
    const leave = handles.find((h) => h.which === "leave");
    expect(land?.value).toBe(INTERCHANGE_BALANCE.trumpet.land);
    expect(land && Math.round(land.z - Z)).toBe(INTERCHANGE_BALANCE.trumpet.land);
    expect(leave && Math.abs(leave.z - Z)).toBeLessThan(1);
    // The slip ramp's own end: the generator's item.
    const slip = draft.items[draft.names.indexOf("nearExit")] as PlanRoadInput;
    expect(leave && { x: leave.x, z: leave.z }).toEqual(slip.from);
  });

  it("switches a T's draft between the trumpet and the directional T, which keeps the trumpet's handles", () => {
    const { tool, ui } = setUp(sameLevelT());
    tool.toggle();
    tool.click(X, Z);
    expect(ui().interchangeDraft?.template).toBe("trumpet");
    expect(tool.fits()).toEqual(["trumpet", "directionalT"]);
    tool.setTemplate("directionalT");
    const result = tool.current();
    if (!result?.ok) expect.fail(result ? result.reason : "no draft");
    expect(result.template).toBe("directionalT");
    expect(templateName("directionalT")).toBe("Directional T");
    expect(tool.handles().map((h) => h.which).sort()).toEqual(["land", "leave"]);
  });

  it("a T's draft passes its ramps over or under the through highway, keeps the choice across templates, and puts the loop on either side", () => {
    const { tool, ui } = setUp(sameLevelT());
    tool.toggle();
    tool.click(X, Z);
    // On the ground the ramps go over by default, and both ways clear.
    expect(tool.crossing()).toEqual({ shown: "over", crosses: { over: null, under: null } });
    tool.setCross("under");
    expect(ui().interchangeDraft?.cross).toBe("under");
    expect(optionsOf(ui().interchangeDraft ?? expect.fail("no draft")).cross).toBe("under");
    const under = tool.current();
    if (!under?.ok) expect.fail(under ? under.reason : "no draft");
    expect(under.items.some((i) => i.kind === "road" && i.levels?.[0] === "tunnel" && i.levels[1] === "tunnel")).toBe(true);
    expect(tool.crossing()?.shown).toBe("under");
    tool.setTemplate("directionalT");
    expect(tool.crossing()?.shown).toBe("under");
    tool.setTemplate("trumpet");
    const left = tool.current();
    tool.setLoop("right");
    expect(optionsOf(ui().interchangeDraft ?? expect.fail("no draft")).loop).toBe("right");
    const right = tool.current();
    if (!left?.ok || !right?.ok) expect.fail("no draft");
    expect(right.items).not.toEqual(left.items);
  });

  it("a diamond has no way across to choose", () => {
    const { tool } = setUp(crossingCity());
    tool.toggle();
    tool.click(X, Z);
    expect(tool.current()?.ok).toBe(true);
    expect(tool.crossing()).toBe(null);
  });

  it("a cloverleaf has one handle, where its first outer ramp leaves its highway, and moves the outer ramps out", () => {
    const state = createState(2026);
    creditMilestones(state, unlockMilestone("highways") + 1);
    fundCity(state, 1_000_000_000);
    state.speed = 0;
    const roads = [
      { from: { x: X - 900, z: Z }, to: { x: X - 500, z: Z }, type: "highway", level: "ground", toLevel: "elevated1" },
      { from: { x: X - 500, z: Z }, to: { x: X + 500, z: Z }, type: "highway", level: "elevated1" },
      { from: { x: X + 500, z: Z }, to: { x: X + 900, z: Z }, type: "highway", level: "elevated1", toLevel: "ground" },
      { from: { x: X, z: Z - 900 }, to: { x: X, z: Z + 900 }, type: "highway", level: "ground", toLevel: "ground" },
    ];
    for (const road of roads) {
      const r = run(state, "BuildRoad", road);
      if (!r.ok) throw new Error(r.reason);
    }
    const { tool, ui } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const result = tool.current();
    if (!result?.ok) expect.fail(result ? result.reason : "no draft");
    expect(result.template).toBe("cloverleaf");
    const handles = tool.handles();
    expect(handles.map((h) => h.which)).toEqual(["leave"]);
    const leave = handles[0];
    if (!leave) expect.fail("no handle");
    const outer = result.items[result.names.findIndex((n) => n.startsWith("outer"))] as PlanRoadInput;
    expect({ x: leave.x, z: leave.z }).toEqual(outer.from);
    expect(leave.value).toBe(Math.round(Math.hypot(outer.from.x - X, outer.from.z - Z)));
    tool.setLength("leave", 300);
    expect(ui().interchangeDraft?.leave).toBe(300);
    const moved = tool.current();
    if (!moved?.ok) expect.fail(moved ? moved.reason : "no draft");
    const again = tool.handles()[0];
    expect(again && Math.round(Math.hypot(again.x - X, again.z - Z))).toBe(300);
  });

  it("a handle dragged while the draft is refused measures from where the last draft that fitted put it, so it does not run away", () => {
    const { tool, ui } = setUp(crossingCity());
    tool.toggle();
    tool.click(X, Z);
    const leave = tool.handles().find((h) => h.which === "leave");
    if (!leave) expect.fail("no handle");
    const side = Math.sign(leave.x - X);
    tool.dragStart("leave");
    tool.dragMove(X + side * 5000, Z);
    expect(tool.current()).toMatchObject({ ok: false });
    // The pointer held still: the length stays put.
    for (let k = 0; k < 5; k++) tool.dragMove(X + side * 5000, Z);
    expect(ui().interchangeDraft?.leave).toBe(INTERCHANGE_BALANCE.diamond.max);
    // Back to where the first draft left the highway: its length again.
    tool.dragMove(leave.x, leave.z);
    tool.dragEnd();
    expect(ui().interchangeDraft?.leave).toBe(INTERCHANGE_BALANCE.diamond.leave);
    expect(tool.current()?.ok).toBe(true);
  });

  it("turning the Plan switch off keeps the draft as a plan, and nothing can change or drop it while it is stored", async () => {
    const state = crossingCity();
    const { tool, ui, sent } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    tool.planToggled(false);
    // Stored at once: the store is busy until the sim answers.
    expect(ui().interchangeBusy).toBe(true);
    tool.setLength("land", 300);
    expect(tool.escape()).toBe(true);
    expect(ui().interchangeDraft?.land).toBe(null);
    expect(ui().interchangeDraft).not.toBe(null);
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.map((s) => s.type)).toEqual(["CreatePlan"]);
    expect(ui().interchangeDraft).toBe(null);
  });

  it("Keep as plan stores the draft as one CreatePlan carrying its items, named after the template, and chooses it", async () => {
    const state = crossingCity();
    const { tool, ui, sent } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    tool.toggleRamp("exit2");
    const items = (tool.current() as { items: unknown[] }).items;
    const kept = await tool.keep();
    expect(sent).toEqual([{ type: "CreatePlan", payload: { name: "Diamond interchange 1", items } }]);
    expect(typeof kept).toBe("number");
    expect(ui().interchangeDraft).toBe(null);
    expect(ui().planChosen).toBe(kept);
    expect(planName(state.plans, kept as number)).toBe("Diamond interchange 1");
    expect(planItems(state.plans, kept as number)).toHaveLength(3);
    expect(draftPlanName(state.plans, "diamond")).toBe("Diamond interchange 2");
  });

  it("leaving the tool keeps a draft open as a plan; Escape drops it", async () => {
    const state = crossingCity();
    const { tool, ui, sent } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    expect(tool.escape()).toBe(true);
    expect(ui().interchangeDraft).toBe(null);
    expect(ui().tool).toBe("interchange");
    expect(sent).toEqual([]);
    tool.click(X, Z);
    tool.toggle();
    await Promise.resolve();
    expect(ui().tool).toBe(null);
    expect(sent.map((s) => s.type)).toEqual(["CreatePlan"]);
    expect(planIds(state.plans)).toHaveLength(1);
    // A second Escape with no draft leaves the tool.
    tool.toggle();
    expect(tool.escape()).toBe(true);
    expect(ui().tool).toBe(null);
  });

  it("Build stores the draft and builds all of it through the plan's own build", async () => {
    const state = crossingCity();
    const { tool, ui, sent } = setUp(state);
    tool.toggle();
    tool.click(X, Z);
    const before = state.budget.treasury;
    const result = await tool.build();
    expect(result).toEqual({ ok: true });
    expect(sent.map((s) => s.type)).toEqual(["CreatePlan", "BuildPlan"]);
    expect(state.budget.treasury).toBeLessThan(before);
    expect(ui().interchangeDraft).toBe(null);
    expect(ui().interchangeBusy).toBe(false);
    // Plan mode, which the draft turned on, is off again.
    expect(ui().planOn).toBe(false);
    // The crossing has its diamond now: the generator finds the ramps in the way of another.
    expect(draftInterchange(state, X, Z).ok).toBe(false);
  });
});

/** A funded city past the highway's milestone with a highway west to east through (X, Z) on the ground. */
function throughCity(): SimState {
  const state = createState(2026);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  state.speed = 0;
  const r = run(state, "BuildRoad", { from: { x: X - 1500, z: Z }, to: { x: X + 1500, z: Z }, type: "highway" });
  if (!r.ok) throw new Error(r.reason);
  return state;
}

describe("Make interchange (M5.6-14)", () => {
  const road = { from: { x: X, z: Z + 1200 }, to: { x: X, z: Z }, type: "highway" };

  it("opens the tool on a trumpet draft with the new highway in it, and Build builds both", async () => {
    const state = throughCity();
    const { tool, ui, sent } = setUp(state);
    expect(tool.makeFor(road)).toBe(null);
    expect(ui().tool).toBe("interchange");
    expect(ui().planOn).toBe(true);
    expect(ui().interchangeDraft).toMatchObject({ x: X, z: Z, template: "trumpet", road });
    const drafted = tool.current();
    if (!drafted?.ok) throw new Error("no draft");
    expect(drafted.names[0]).toBe("highway");
    expect(tool.fits()).toEqual(["trumpet", "directionalT"]);
    // The land handle still moves where the ramps meet the new highway.
    expect(tool.handles().map((h) => h.which)).toEqual(["land", "leave"]);
    tool.setTemplate("directionalT");
    expect(tool.current()?.ok).toBe(true);
    expect(await tool.build()).toEqual({ ok: true });
    expect(sent.map((s) => s.type)).toEqual(["CreatePlan", "BuildPlan"]);
    expect(sent[0]?.payload).toMatchObject({ name: "Directional T interchange 1" });
    // The plan it was stored as goes once it is built.
    expect(planIds(state.plans)).toEqual([]);
  });

  it("is offered for a highway ending on the other, drawn either way, and not for one crossing it", () => {
    const state = throughCity();
    const terrain = terrainOf(state.seed);
    const preview = (from: { x: number; z: number }, to: { x: number; z: number }) => previewRoad(state.roads, terrain, from, to, "highway");
    expect(offersInterchange(preview(road.from, road.to))).toBe(true);
    expect(offersInterchange(preview(road.to, road.from))).toBe(true);
    const across = preview({ x: X + 50, z: Z + 400 }, { x: X + 50, z: Z - 400 });
    expect(across.ok).toBe(false);
    expect(offersInterchange(across)).toBe(false);
  });

  it("says why where no interchange fits, and opens nothing", () => {
    const state = throughCity();
    const { tool, ui } = setUp(state);
    expect(tool.makeFor({ ...road, from: { x: X, z: Z + 120 } })).toMatch(/too short/);
    expect(ui().tool).toBe(null);
    expect(ui().interchangeDraft).toBe(null);
  });

  it("is what the road tool's click does with a highway ending on another at its level", () => {
    const state = throughCity();
    let ui: RoadToolState = { ...INITIAL_ROAD_TOOL };
    const made: unknown[] = [];
    let answer: string | null = null;
    const sent: unknown[] = [];
    const roads = new RoadToolController({
      get: () => ui,
      set: (patch) => (ui = { ...ui, ...patch }),
      world: () => ({ net: state.roads, terrain: terrainOf(state.seed) }),
      send: (payload) => {
        sent.push(payload);
        return Promise.resolve({ ok: true });
      },
      makeInterchange: (payload) => {
        made.push(payload);
        return answer;
      },
    });
    roads.pickType("highway");
    roads.click(road.from);
    roads.click(road.to);
    expect(sent).toEqual([]);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ from: road.from, to: road.to, type: "highway" });
    expect(ui.roadStart).toBe(null);
    expect(ui.roadNote).toBe(null);
    // Where none fits, the road stays drawn with why.
    answer = "The new highway is too short";
    roads.click(road.from);
    roads.click(road.to);
    expect(ui.roadStart).not.toBe(null);
    expect(ui.roadNote).toBe("No interchange fits here: The new highway is too short");
  });
});
