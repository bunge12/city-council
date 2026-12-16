// M5.6-13: a tool's draft is priced without being stored, and enters state
// as one `CreatePlan` that carries its items.

import { describe, expect, it } from "vitest";
import {
  CONNECTION_BALANCE,
  ROAD_PLANS,
  TIME_BALANCE,
  ZONING_BALANCE,
  NONE,
  connectionEnd,
  createBareState,
  createState,
  draftInterchange,
  planItems,
  previewDraft,
  previewPlan,
  readItem,
  rehearseDraft,
  step,
  type Command,
  type PlanItemInput,
  type PlanPreview,
  type SimState,
} from "../src/index";
import { isPlan } from "../src/plans/plans";
import { credited } from "./credited";
import { holdDemand } from "./demand-helper";
import { funded } from "./funds";
import { submit } from "./seen-ends";

const SEED = 2026;
const CELL = ZONING_BALANCE.cellSize;

let seq = 0;
const command = (type: string, payload: unknown, playerId = "p1"): Command => ({ seq: ++seq, playerId, type, payload });

function ok(state: SimState, c: Command): void {
  expect(submit(state, c), c.type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${c.type} should apply`).toBe(c.seq);
}

const newest = (state: SimState) => state.plans.planFlags.length - 1;

/** The parts of a preview a draft and the stored plan must agree on. */
function priced(p: PlanPreview | { ok: false; reason: string }) {
  if (!p.ok) throw new Error(p.reason);
  return {
    reasons: p.items.map((i) => i.reason),
    construction: p.construction,
    buildings: p.eminentDomain.buildings.map((b) => b.id),
    compensation: p.eminentDomain.compensation,
    grants: p.grants,
    netCost: p.netCost,
    upkeepChange: p.upkeepChange,
  };
}

/** An elevated highway east-west over a street north-south at (5500, 1500), on a funded, credited city. */
function crossing(): SimState {
  const state = credited(funded(createBareState(SEED)));
  const [x, z] = [5500, 1500];
  for (const payload of [
    { from: { x: x - 900, z }, to: { x: x - 500, z }, type: "highway", level: "ground", toLevel: "elevated1" },
    { from: { x: x - 500, z }, to: { x: x + 500, z }, type: "highway", level: "elevated1", toLevel: "elevated1" },
    { from: { x: x + 500, z }, to: { x: x + 900, z }, type: "highway", level: "elevated1", toLevel: "ground" },
    { from: { x, z: z - 900 }, to: { x, z: z + 900 }, type: "street" },
  ]) {
    ok(state, command("BuildRoad", payload));
  }
  return state;
}

const diamond = (state: SimState): PlanItemInput[] => {
  const d = draftInterchange(state, 5500, 1500);
  if (!d.ok) throw new Error(d.reason);
  return d.items;
};

describe("CreatePlan with items", () => {
  it("stores a draft in one log entry, as CreatePlan then AddPlanItems would, and one undo takes it all back", () => {
    const state = crossing();
    const items = diamond(state);
    const entries = state.log.length;
    ok(state, command("CreatePlan", { name: "Diamond", items }));
    expect(state.log.length).toBe(entries + 1);
    const plan = newest(state);
    const stored = planItems(state.plans, plan).map((id) => readItem(state.plans, id));
    expect(stored).toHaveLength(items.length);

    const twin = crossing();
    ok(twin, command("CreatePlan", { name: "Diamond" }));
    ok(twin, command("AddPlanItems", { plan: newest(twin), items }));
    expect(planItems(twin.plans, newest(twin)).map((id) => readItem(twin.plans, id))).toEqual(stored);

    ok(state, command("Undo", {}));
    expect(isPlan(state.plans, plan)).toBe(false);
    expect(planItems(state.plans, plan)).toEqual([]);
  });

  it("refuses an empty list, an item it cannot read and more items than a plan holds, and stores nothing", () => {
    const state = crossing();
    const refused = (payload: unknown) => {
      const r = submit(state, command("CreatePlan", payload));
      return r.ok ? "" : r.reason;
    };
    expect(refused({ name: "A", items: [] })).toMatch(/one or more items/);
    expect(refused({ name: "A", items: {} })).toMatch(/one or more items/);
    expect(refused({ name: "A", items: [{ kind: "road", from: { x: 0, z: 0 }, type: "street" }, { kind: "tower" }] })).toMatch(/^Item 1: /);
    const road = { kind: "road", from: { x: 5000, z: 3000 }, to: { x: 5050, z: 3000 }, type: "street" };
    expect(refused({ name: "A", items: Array.from({ length: ROAD_PLANS.maxItems + 1 }, () => road) })).toMatch(/at most/);
    step(state);
    expect(state.plans.planFlags.length).toBe(0);
  });
});

describe("rehearseDraft", () => {
  it("prices a diamond's draft as its plan is priced once stored", () => {
    const state = crossing();
    const items = diamond(state);
    const draft = priced(previewDraft(state, items));
    expect(draft.netCost).toBeGreaterThan(0);
    expect(draft.reasons).toEqual(items.map(() => null));
    ok(state, command("CreatePlan", { name: "Diamond", items }));
    expect(priced(previewPlan(state, newest(state)))).toEqual(draft);
  });

  it("finds the buildings a draft takes, the same ones the stored plan takes", () => {
    const state = credited(funded(createState(SEED)));
    const r = state.roads;
    const edge = state.connections[0] ?? NONE;
    const inner = connectionEnd(r, edge);
    const dx = ((r.nodeX[inner] ?? 0) - (r.nodeX[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
    const dz = ((r.nodeZ[inner] ?? 0) - (r.nodeZ[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
    const x = r.nodeX[inner] ?? 0;
    const z = r.nodeZ[inner] ?? 0;
    const length = CELL * 20;
    ok(state, command("BuildRoad", { from: { x, z }, to: { x: x + dx * length, z: z + dz * length }, type: "street" }));
    const off = 6 + (CELL * 6) / 2;
    const rect = { from: { x: x + dx * 2 - dz * off, z: z + dz * 2 + dx * off }, to: { x: x + dx * (length - 2) - dz * off, z: z + dz * (length - 2) + dx * off }, width: CELL * 6 - 4 };
    ok(state, command("ZoneCells", { zone: "residential", density: 1, rects: [rect] }));
    holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
      for (let i = 0; i < 20 * TIME_BALANCE.ticksPerDay; i++) step(state);
    });
    // A street across the houses, 10 cells along.
    const at = CELL * 10;
    const items: PlanItemInput[] = [{ kind: "road", from: { x: x + dx * at, z: z + dz * at }, to: { x: x + dx * at - dz * 90, z: z + dz * at + dx * 90 }, type: "street" }];
    const draft = priced(previewDraft(state, items));
    expect(draft.buildings.length).toBeGreaterThan(0);
    ok(state, command("CreatePlan", { name: "Cut", items }));
    expect(priced(previewPlan(state, newest(state)))).toEqual(draft);
  });

  it("says why a draft cannot be asked about, and names an item it cannot build", () => {
    const state = crossing();
    expect(rehearseDraft(state, [])).toEqual({ ok: false, reason: "A draft needs one or more items" });
    expect(rehearseDraft(state, [{ kind: "nope" }]).ok).toBe(false);
    const rehearsal = rehearseDraft(state, [{ kind: "road", from: { x: 100, z: 100 }, to: { x: 104, z: 100 }, type: "street" }]);
    if (!rehearsal.ok) throw new Error(rehearsal.reason);
    expect(rehearsal.plan).toBe(-1);
    expect(rehearsal.items[0]?.reason).toMatch(/short/i);
  });
});
