// Plan mode in the road tools (M5-04) against the same SimHost the worker
// runs, with an in-memory transport and a fake clock, on a street with
// houses grown by the sim's own grower. The tools' state is a plain object
// standing in for the UI store. With the Plan switch off a tool's command
// is caught and answered without reaching the sim, so the same click can
// then be made with it on against the same city.
import { describe, expect, it } from "vitest";
import {
  ITEM_REMOVE_BUILDING,
  ITEM_REMOVE_ROAD,
  ITEM_ROAD,
  ITEM_UPGRADE,
  SEG_FIXED,
  addPop,
  buildingCount,
  createState,
  generateTerrain,
  isBuilding,
  planIds,
  planItems,
  planName,
  planPlayer,
  planRoadGrid,
  segmentEnds,
  segmentTypeId,
  step,
  submit,
  type BuildRoadGridPayload,
  type BuildRoadPayload,
  type CommandResult,
  type PlanItemInput,
  type RoadNetwork,
  type SimState,
} from "@city-council/sim";
import { PUMP_INTERVAL_MS, SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";
import { buildPlanGeometry, outlinesKey, planItemAt, planOutlines } from "../src/render/plan-geometry";
import { BulldozeToolController, INITIAL_BULLDOZE_TOOL, type BulldozeToolState } from "../src/tools/bulldoze-tool";
import { DEFAULT_GUIDES } from "../src/tools/config";
import { EditToolController, INITIAL_EDIT_TOOL, PLAN_NO_REVERSE, type EditToolState } from "../src/tools/edit-tool";
import { GridToolController, INITIAL_GRID_TOOL, type GridToolState } from "../src/tools/grid-tool";
import {
  INITIAL_PLAN_MODE,
  PlanDrafter,
  buildingItems,
  findPlan,
  gridItems,
  nextPlanName,
  roadEditItems,
  roadItem,
  type PlanModeState,
  type RoadEditPayload,
} from "../src/tools/plan-mode";
import { INITIAL_ROAD_TOOL, RoadToolController, type RoadToolState } from "../src/tools/road-tool";

const SEED = 2026;
const terrain = generateTerrain(SEED);

function run(state: SimState, type: string, payload: unknown, seq: { n: number }): void {
  const result = submit(state, { seq: ++seq.n, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`fixture ${type} refused: ${result.reason}`);
  step(state);
}

/** A street along z = 4600 from x = 4200 to 4392, its north side zoned R1 and grown until at least four houses stand. */
function houseCity(): SimState {
  const state = createState(SEED);
  const seq = { n: 0 };
  run(state, "BuildRoad", { from: { x: 4200, z: 4600 }, to: { x: 4392, z: 4600 }, type: "street" }, seq);
  run(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4202, z: 4571 }, to: { x: 4390, z: 4571 }, width: 44 }] }, seq);
  for (let t = 0; t < 6000 && buildingCount(state.buildings) < 4; t++) step(state);
  if (buildingCount(state.buildings) < 4) throw new Error("the houses did not grow");
  for (let id = 0; id < state.buildings.flags.length; id++) {
    if (isBuilding(state.buildings, id)) addPop(state, { home: id, size: 2, education: 1, wealth: 1, children: 0, satisfaction: 70 });
  }
  return state;
}

type Ui = RoadToolState & GridToolState & EditToolState & BulldozeToolState & PlanModeState;

const OK: CommandResult = { ok: true };

function setup() {
  const { client, host: hostEnd } = memoryTransportPair();
  let now = 0;
  const host = new SimHost(houseCity(), hostEnd, () => now);
  const mirror = new SimMirror(client, "p1");
  let ui: Ui = { ...INITIAL_ROAD_TOOL, ...INITIAL_GRID_TOOL, ...INITIAL_EDIT_TOOL, ...INITIAL_BULLDOZE_TOOL, ...INITIAL_PLAN_MODE, guides: DEFAULT_GUIDES };
  const get = () => ui;
  const set = (patch: Partial<Ui>) => {
    ui = { ...ui, ...patch };
  };
  /** The commands the tools sent with the Plan switch off: caught, answered, never applied. */
  const built: { type: string; payload: unknown }[] = [];
  const build = (type: string, payload: unknown): Promise<CommandResult> => {
    built.push({ type, payload });
    return Promise.resolve(OK);
  };
  /** The plan commands, which do reach the sim. */
  const planCommands: { type: string; payload: unknown }[] = [];
  const drafter = new PlanDrafter({
    get,
    set,
    plans: () => mirror.state?.plans ?? null,
    player: () => mirror.playerId,
    send: (type, payload) => {
      planCommands.push({ type, payload });
      return mirror.sendCommandSettled(type, payload);
    },
  });
  /** What each click with the Plan switch on drafted. */
  const drafts: PlanItemInput[][] = [];
  const plan = {
    planning: () => drafter.planning(),
    draft: (items: PlanItemInput[]) => {
      drafts.push(items);
      return drafter.draft(items);
    },
  };
  const road = new RoadToolController({
    get,
    set,
    world: () => (mirror.state ? { net: mirror.state.roads, terrain } : null),
    send: (payload) => build("BuildRoad", payload),
    plan,
  });
  const grid = new GridToolController({
    get,
    set,
    world: () => (mirror.state ? { net: mirror.state.roads, terrain } : null),
    send: (payload) => build("BuildRoadGrid", payload),
    plan,
  });
  mirror.subscribe((u) => grid.mirrorUpdated(u));
  const edit = new EditToolController({
    get,
    set,
    world: () => (mirror.state ? { net: mirror.state.roads, terrain } : null),
    send: (type, payload) => build(type, payload),
    plan,
  });
  const bulldoze = new BulldozeToolController({
    get,
    set,
    world: () => (mirror.state ? { state: mirror.state, terrain, people: (id: number) => mirror.buildingPeople(id), filled: (id: number) => mirror.jobsFilled(id) } : null),
    send: (type, payload) => build(type, payload),
    plan,
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  /** Lets the sim apply what the tools sent: a plan made first takes a step of its own. */
  const apply = async () => {
    for (let i = 0; i < 4; i++) {
      await settle();
      for (let t = 0; t < 100; t += PUMP_INTERVAL_MS) {
        now += PUMP_INTERVAL_MS;
        host.pump();
      }
      await settle();
    }
  };
  const copy = (): SimState => {
    const s = mirror.state;
    if (!s) throw new Error("no snapshot");
    return s as unknown as SimState;
  };
  return { mirror, drafter, road, grid, edit, bulldoze, built, planCommands, drafts, apply, copy, ui: () => ui, set };
}

/** The one live segment of the street. */
function street(state: SimState): number {
  const net = state.roads;
  for (let s = 0; s < net.segFlags.length; s++) {
    const flags = net.segFlags[s] ?? 0;
    if ((flags & 1) !== 0 && (flags & SEG_FIXED) === 0 && net.nodeZ[net.segA[s] ?? 0] === 4600 && net.nodeX[net.segA[s] ?? 0] === 4200) return s;
  }
  throw new Error("no street");
}

function firstHouse(state: SimState): number {
  for (let id = 0; id < state.buildings.flags.length; id++) if (isBuilding(state.buildings, id)) return id;
  throw new Error("no house");
}

/** A rectangle drawn with the grid tool: a drag along its first side, then the reach and a click. */
function drawGrid(grid: GridToolController): void {
  grid.dragStart({ x: 4420, z: 4720 });
  grid.dragMove({ x: 4660, z: 4720 });
  grid.dragEnd();
  grid.hover({ kind: "node", x: 4660, z: 4960, lengthSnapped: false, source: null, angle: null, square: false, squareTo: null });
  grid.click();
}

/** Segments, nodes and treasury: what building would have changed. */
function builtWorld(state: SimState): string {
  let segs = 0;
  for (let s = 0; s < state.roads.segFlags.length; s++) if (((state.roads.segFlags[s] ?? 0) & 1) !== 0) segs++;
  return `${segs}|${buildingCount(state.buildings)}|${state.budget.treasury}`;
}

describe("the Plan switch", () => {
  it("turns on and off, and leaves the tools building while it is off", async () => {
    const t = setup();
    await t.apply();
    expect(t.ui().planOn).toBe(false);
    t.drafter.toggle();
    expect(t.ui().planOn).toBe(true);
    t.drafter.toggle();
    expect(t.ui().planOn).toBe(false);
    t.set({ tool: "road" });
    t.road.click({ x: 4440, z: 4700 });
    t.road.click({ x: 4560, z: 4700 });
    await t.apply();
    expect(t.built.map((c) => c.type)).toEqual(["BuildRoad"]);
    expect(t.drafts).toEqual([]);
    expect(t.planCommands).toEqual([]);
  });

  it("makes a plan on the first click when none is chosen, and draws into it after", async () => {
    const t = setup();
    await t.apply();
    const before = builtWorld(t.copy());
    t.drafter.toggle();
    t.set({ tool: "road" });
    t.road.click({ x: 4440, z: 4700 });
    t.road.click({ x: 4560, z: 4700 });
    // A second road clicked before the first plan command is answered goes to the same plan.
    t.road.click({ x: 4440, z: 4760 });
    t.road.click({ x: 4560, z: 4760 });
    await t.apply();
    const plans = t.copy().plans;
    expect(planIds(plans)).toHaveLength(1);
    const id = planIds(plans)[0] ?? -1;
    expect(planName(plans, id)).toBe("Plan 1");
    expect(planPlayer(plans, id)).toBe("p1");
    expect(t.ui().planChosen).toBe(id);
    expect(t.planCommands.map((c) => c.type)).toEqual(["CreatePlan", "AddPlanItems", "AddPlanItems"]);
    expect(t.planCommands.slice(1).every((c) => (c.payload as { plan: number }).plan === id)).toBe(true);
    expect(planItems(plans, id)).toHaveLength(2);
    expect(t.ui().roadPending).toEqual([]);
    // Nothing was built and nothing was charged.
    expect(builtWorld(t.copy())).toBe(before);
    expect(t.built).toEqual([]);
  });

  it("takes back the last plan command with an undo", async () => {
    const t = setup();
    await t.apply();
    t.drafter.toggle();
    t.set({ tool: "road" });
    t.road.click({ x: 4440, z: 4700 });
    t.road.click({ x: 4560, z: 4700 });
    await t.apply();
    t.road.click({ x: 4440, z: 4760 });
    t.road.click({ x: 4560, z: 4760 });
    await t.apply();
    const id = t.ui().planChosen ?? -1;
    expect(planItems(t.copy().plans, id)).toHaveLength(2);
    const undone = t.mirror.sendCommandSettled("Undo", {});
    await t.apply();
    expect((await undone).ok).toBe(true);
    expect(planItems(t.copy().plans, id)).toHaveLength(1);
  });

  it("makes a new plan once the one chosen is gone", async () => {
    const t = setup();
    await t.apply();
    t.drafter.toggle();
    t.set({ tool: "road" });
    t.road.click({ x: 4440, z: 4700 });
    t.road.click({ x: 4560, z: 4700 });
    await t.apply();
    const first = t.ui().planChosen ?? -1;
    const deleted = t.mirror.sendCommandSettled("DeletePlan", { plan: first });
    await t.apply();
    expect((await deleted).ok).toBe(true);
    expect(t.drafter.target()).toBeNull();
    t.road.click({ x: 4440, z: 4760 });
    t.road.click({ x: 4560, z: 4760 });
    await t.apply();
    const plans = t.copy().plans;
    expect(planIds(plans)).toHaveLength(1);
    expect(planItems(plans, t.ui().planChosen ?? -1)).toHaveLength(1);
  });
});

describe("a click with the Plan switch on sends AddPlanItems with what it would have sent", () => {
  it("the road tool: a straight road and a curve", async () => {
    const t = setup();
    await t.apply();
    t.set({ tool: "road", roadType: "avenue" });
    const straight = () => {
      t.set({ roadMode: "straight" });
      t.road.click({ x: 4440, z: 4700 });
      t.road.click({ x: 4560.3, z: 4700.1 });
    };
    const curve = () => {
      t.set({ roadMode: "curved" });
      t.road.click({ x: 4440, z: 4800 });
      t.road.click({ x: 4500, z: 4860 });
      t.road.click({ x: 4560, z: 4800 });
    };
    straight();
    curve();
    await t.apply();
    const sent = t.built.map((c) => c.payload as BuildRoadPayload);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.control).toBeDefined();
    t.drafter.toggle();
    straight();
    curve();
    await t.apply();
    expect(t.drafts).toEqual(sent.map((p) => [roadItem(p)]));
    expect(t.drafts[0]).toEqual([{ kind: "road", from: { x: 4440, z: 4700 }, to: sent[0]?.to, type: "avenue" }]);
    expect(t.drafts[1]?.[0]).toMatchObject({ kind: "road", control: sent[1]?.control, type: "avenue" });
    const plans = t.copy().plans;
    const items = planItems(plans, t.ui().planChosen ?? -1);
    expect(items.map((i) => plans.itemKind[i])).toEqual([ITEM_ROAD, ITEM_ROAD]);
  });

  it("a road at a level, and a ramp, name both ends' levels as the plan item holds them (issue #471)", () => {
    const from = { x: 10, z: 20 };
    const to = { x: 300, z: 20 };
    expect(roadItem({ from, to, type: "street" }).levels).toBeUndefined();
    expect(roadItem({ from, to, type: "street", level: "elevated1" }).levels).toEqual(["elevated1", "elevated1"]);
    expect(roadItem({ from, to, type: "street", toLevel: "tunnel" }).levels).toEqual(["ground", "tunnel"]);
    expect(roadItem({ from, to, type: "highway", level: "elevated2", toLevel: "ground" }).levels).toEqual(["elevated2", "ground"]);
  });

  it("the grid tool: each link of each street, marked as from a grid", async () => {
    const t = setup();
    await t.apply();
    t.set({ tool: "grid" });
    drawGrid(t.grid);
    t.grid.confirm();
    await t.apply();
    const sent = t.built.map((c) => c.payload as BuildRoadGridPayload);
    expect(t.built.map((c) => c.type)).toEqual(["BuildRoadGrid"]);
    const payload = sent[0] as BuildRoadGridPayload;
    t.drafter.toggle();
    drawGrid(t.grid);
    t.grid.confirm();
    await t.apply();
    const planned = planRoadGrid(t.copy().roads as unknown as RoadNetwork, terrain, payload);
    if (!planned.ok) throw new Error(planned.reason);
    const links = planned.plan.streets.reduce((n, s) => n + s.points.length - 1, 0);
    expect(t.drafts).toEqual([gridItems(planned.plan.streets, payload.type)]);
    expect(t.drafts[0]).toHaveLength(links);
    expect(t.drafts[0]?.every((i) => i.kind === "road" && i.grid === true && i.type === payload.type)).toBe(true);
    expect(planItems(t.copy().plans, t.ui().planChosen ?? -1)).toHaveLength(links);
  });

  it("the upgrade tool: an upgrade of the stretch picked", async () => {
    const t = setup();
    await t.apply();
    const seg = street(t.copy());
    t.set({ tool: "upgrade", roadType: "avenue" });
    t.edit.click(seg, [0.25, 0.75]);
    await t.apply();
    expect(t.built.map((c) => c.type)).toEqual(["UpgradeRoad"]);
    const payload = t.built[0]?.payload as RoadEditPayload;
    t.drafter.toggle();
    t.edit.click(seg, [0.25, 0.75]);
    await t.apply();
    expect(t.drafts).toEqual([roadEditItems("UpgradeRoad", payload)]);
    expect(t.drafts[0]).toEqual([
      { kind: "upgrade", segment: seg, ends: segmentEnds(t.copy().roads, seg), seen: segmentTypeId(t.copy().roads, seg), type: "avenue", section: payload.sections?.[0] },
    ]);
    const plans = t.copy().plans;
    expect(planItems(plans, t.ui().planChosen ?? -1).map((i) => plans.itemKind[i])).toEqual([ITEM_UPGRADE]);
  });

  it("the upgrade tool says a plan cannot turn a one-way round", async () => {
    const t = setup();
    await t.apply();
    t.drafter.toggle();
    t.set({ tool: "upgrade" });
    // No one-way on the map: a right-click says what it does, as with the switch off.
    expect(t.edit.rightClick(street(t.copy()))).toBe(true);
    expect(t.drafts).toEqual([]);
    expect(PLAN_NO_REVERSE).toMatch(/one-way/);
  });

  it("the bulldozer: a road's removal and a building's", async () => {
    const t = setup();
    await t.apply();
    const seg = street(t.copy());
    const house = firstHouse(t.copy());
    t.set({ tool: "bulldoze" });
    const click = () => {
      t.bulldoze.click({ kind: "road", id: seg, section: [0.1, 0.4] });
      t.bulldoze.click({ kind: "building", id: house });
    };
    click();
    await t.apply();
    expect(t.built.map((c) => c.type)).toEqual(["BulldozeRoad", "BulldozeBuilding"]);
    const roadPayload = t.built[0]?.payload as RoadEditPayload;
    const buildingPayload = t.built[1]?.payload as { buildings: { id: number; segment: number; side: number; place: number; builtAt: number }[] };
    // A bulldoze is pending until answered: the copy still shows what it would take, so let it go first.
    t.set({ bulldozePending: [] });
    t.drafter.toggle();
    click();
    await t.apply();
    expect(t.drafts).toEqual([roadEditItems("BulldozeRoad", roadPayload), buildingItems(t.copy().roads, buildingPayload.buildings)]);
    expect(t.drafts[1]).toEqual([{ kind: "removeBuilding", ...buildingPayload.buildings[0], ends: segmentEnds(t.copy().roads, seg) }]);
    const plans = t.copy().plans;
    expect(planItems(plans, t.ui().planChosen ?? -1).map((i) => plans.itemKind[i])).toEqual([ITEM_REMOVE_ROAD, ITEM_REMOVE_BUILDING]);
    // The house still stands and the street is whole.
    expect(isBuilding(t.copy().buildings, house)).toBe(true);
  });
});

describe("flipping the switch part way", () => {
  it("carries a continuous road on as a new chain, so a built segment never waits on a planned one", async () => {
    const t = setup();
    await t.apply();
    t.set({ tool: "road", roadMode: "continuous" });
    t.road.click({ x: 4440, z: 4700 });
    t.road.click({ x: 4520, z: 4700 });
    const built = t.ui().roadChain;
    t.drafter.toggle();
    t.road.planSwitched();
    expect(t.ui().roadChain).not.toBe(built);
    t.road.click({ x: 4600, z: 4700 });
    t.drafter.toggle();
    t.road.planSwitched();
    // The pending planned segment is in another chain, so this one is sent at once rather than queued.
    t.road.click({ x: 4680, z: 4700 });
    expect(t.ui().roadPending.every((p) => p.status === "sending")).toBe(true);
    await t.apply();
    expect(t.built.map((c) => c.type)).toEqual(["BuildRoad", "BuildRoad"]);
    expect(t.drafts).toHaveLength(1);
  });

  it("lets go of a plan being made, so a lost CreatePlan does not hold later clicks", async () => {
    const t = setup();
    await t.apply();
    t.drafter.toggle();
    t.set({ tool: "road" });
    t.road.click({ x: 4440, z: 4700 });
    t.road.click({ x: 4560, z: 4700 });
    t.drafter.reset();
    t.road.click({ x: 4440, z: 4760 });
    t.road.click({ x: 4560, z: 4760 });
    await t.apply();
    // Each click made its own plan once the first was let go; neither is lost.
    expect(t.planCommands.filter((c) => c.type === "CreatePlan")).toHaveLength(2);
    expect(t.ui().roadPending).toEqual([]);
  });
});

describe("plan names", () => {
  it("names a new plan with the lowest number free, and finds it by name and player", () => {
    const state = createState(SEED);
    expect(nextPlanName(state.plans)).toBe("Plan 1");
    const seq = { n: 0 };
    run(state, "CreatePlan", { name: "Plan 1" }, seq);
    run(state, "CreatePlan", { name: "Plan 3" }, seq);
    expect(nextPlanName(state.plans)).toBe("Plan 2");
    expect(findPlan(state.plans, "Plan 3", "fixture")).toBe(1);
    expect(findPlan(state.plans, "Plan 3", "someone else")).toBeNull();
  });
});

describe("the plans on the map", () => {
  it("draws each kind of item dashed, and nothing of a hidden plan", async () => {
    const t = setup();
    await t.apply();
    const seg = street(t.copy());
    const house = firstHouse(t.copy());
    t.drafter.toggle();
    t.set({ tool: "road", roadType: "avenue" });
    t.road.click({ x: 4440, z: 4700 });
    t.road.click({ x: 4560, z: 4700 });
    t.set({ tool: "upgrade" });
    t.edit.click(seg, [0.6, 0.9]);
    t.set({ tool: "bulldoze" });
    t.bulldoze.click({ kind: "road", id: seg, section: [0.1, 0.4] });
    t.bulldoze.click({ kind: "building", id: house });
    await t.apply();
    const state = t.copy();
    const lotOf = (id: number) => (isBuilding(state.buildings, id) ? [0, 0, 10, 0, 10, 10, 0, 10].map((v, k) => v + (k % 2 === 0 ? 4300 : 4560)) : null);
    const outlines = planOutlines(state.plans, state.roads, [], lotOf);
    expect(outlines.map((o) => o.kind)).toEqual(["road", "upgrade", "removeRoad", "removeBuilding"]);
    expect(outlines.map((o) => o.look)).toEqual(["road", "road", "remove", "remove"]);
    // The upgrade is as wide as the avenue it makes; the removal as the street it takes.
    expect(outlines[1]?.width).toBeGreaterThan(outlines[2]?.width ?? Infinity);
    for (const o of outlines) {
      const built = buildPlanGeometry(terrain, [o]);
      expect(built.dashes).toBeGreaterThan(1);
      expect(built.lines.indices.length).toBeGreaterThan(0);
      expect(built.fill.indices.length).toBeGreaterThan(0);
    }
    const id = t.ui().planChosen ?? -1;
    expect(planOutlines(state.plans, state.roads, [id], lotOf)).toEqual([]);
    // The key changes when an item does, so only its chunk is built again.
    const moved = outlines.map((o, i) => (i === 0 && o.quad ? { ...o, quad: { ...o.quad, bx: o.quad.bx + 4 } } : o));
    expect(outlinesKey(moved)).not.toBe(outlinesKey(outlines));
  });

  it("finds the planned item under the pointer, of any plan shown, and nothing of a hidden plan (#513)", async () => {
    const t = setup();
    await t.apply();
    const seg = street(t.copy());
    const house = firstHouse(t.copy());
    t.drafter.toggle();
    t.set({ tool: "road", roadType: "avenue" });
    t.road.click({ x: 4440, z: 4700 });
    t.road.click({ x: 4560, z: 4700 });
    t.set({ tool: "upgrade" });
    t.edit.click(seg, [0.6, 0.9]);
    t.set({ tool: "bulldoze" });
    t.bulldoze.click({ kind: "road", id: seg, section: [0.1, 0.4] });
    t.bulldoze.click({ kind: "building", id: house });
    await t.apply();
    const state = t.copy();
    const lotOf = (id: number) => (isBuilding(state.buildings, id) ? [4300, 4560, 4310, 4560, 4310, 4570, 4300, 4570] : null);
    const outlines = planOutlines(state.plans, state.roads, [], lotOf);
    const [road, upgrade, removal, building] = outlines;
    if (!road?.quad || !upgrade?.quad || !removal?.quad || !building) throw new Error("not every item is drawn");
    const mid = (o: { quad: { ax: number; az: number; bx: number; bz: number } }) => ({ x: (o.quad.ax + o.quad.bx) / 2, z: (o.quad.az + o.quad.bz) / 2 });
    const at = (p: { x: number; z: number }, list = outlines) => planItemAt(list, null, p.x, p.z, 2);
    // Each by its outline, the removal by its stretch and the building by its lot.
    expect(at(mid({ quad: road.quad }))).toBe(road.item);
    expect(at(mid({ quad: upgrade.quad }))).toBe(upgrade.item);
    expect(at(mid({ quad: removal.quad }))).toBe(removal.item);
    expect(at({ x: 4305, z: 4565 })).toBe(building.item);
    // Off every item, nothing.
    expect(at({ x: 4440, z: 4800 })).toBe(-1);
    // Hidden, the plan's items are not drawn, so the pointer finds none of them.
    const plan = t.ui().planChosen ?? -1;
    const hidden = planOutlines(state.plans, state.roads, [plan], lotOf);
    expect(at(mid({ quad: road.quad }), hidden)).toBe(-1);
    expect(at({ x: 4305, z: 4565 }, hidden)).toBe(-1);
  });
});
