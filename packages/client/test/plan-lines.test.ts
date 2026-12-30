// The plan cost panel's lines (M5-05): each figure as `previewPlan` gave
// it, the net cost in the warning colour when the treasury and the overdraft
// do not cover it, and why a build would be refused.
import { describe, expect, it } from "vitest";
import {
  ITEM_ROAD_GONE,
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  createState,
  fundCity,
  previewPlan,
  roadTypeIndex,
  segmentEnds,
  step,
  submit,
  type PlanPreview,
  type SimState,
} from "@city-council/sim";
import { buildRefusal, constructionLabel, flaggedItems, noUndoWarning, planItemReadout, planLines } from "../src/ui/plan-lines";

const AVENUE = roadTypeIndex("avenue");
const STREET = roadTypeIndex("street");

/** A preview as the sim gives one, with every figure set by hand. */
function preview(patch: Partial<PlanPreview> = {}): PlanPreview {
  return {
    ok: true,
    plan: 0,
    items: [
      { id: 0, kind: "road", reason: null, cost: 300_000, length: 200, buildings: [7] },
      { id: 1, kind: "upgrade", reason: null, cost: 50_000, length: 100, buildings: [] },
    ],
    construction: {
      lines: [
        { kind: "upgrade", type: AVENUE, level: LEVEL_GROUND, length: 100, cost: 50_000 },
        { kind: "road", type: AVENUE, level: LEVEL_GROUND, length: 200, cost: 300_000 },
      ],
      total: 350_000,
    },
    eminentDomain: {
      buildings: [{ id: 7, compensation: 420_000, residents: 3, jobs: 0 }],
      compensation: { total: 420_000, value: 300_000, relocation: 30_000, premium: 90_000, demolition: 0, cityDemolition: 0, refund: 0, residents: 3, jobs: 0, occupied: 1, empty: 0, paid: 0, cityOwned: 0 },
    },
    grants: { lines: [], total: 0 },
    netCost: 770_000,
    treasury: 1_000_000,
    available: 1_500_000,
    credit: 2_000_000,
    covered: true,
    shortBy: 0,
    refusal: null,
    upkeepChange: 4_200,
    chunks: [],
    boxes: [],
    stops: [],
    ...patch,
  };
}

const byId = (p: PlanPreview) => new Map(planLines(p).map((l) => [l.id, l]));

describe("planLines", () => {
  it("lists construction by kind, type and level, eminent domain, grants, the net cost, the money to pay it and the upkeep", () => {
    const lines = planLines(preview());
    expect(lines.map((l) => l.id)).toEqual([
      "construction",
      `construction:upgrade:${AVENUE}:${LEVEL_GROUND}`,
      `construction:road:${AVENUE}:${LEVEL_GROUND}`,
      "eminentDomain",
      "grants",
      "net",
      "treasury",
      "credit",
      "upkeep",
    ]);
    const l = byId(preview());
    expect(l.get("construction")?.amount).toBe(350_000);
    expect(l.get(`construction:road:${AVENUE}:${LEVEL_GROUND}`)).toMatchObject({ label: "Avenue, 200 m", amount: 300_000, part: true });
    expect(l.get(`construction:upgrade:${AVENUE}:${LEVEL_GROUND}`)).toMatchObject({ label: "Upgrade to avenue, 100 m", amount: 50_000, part: true });
    expect(l.get("eminentDomain")).toMatchObject({ label: "Eminent domain, 1 building", amount: 420_000 });
    expect(l.get("grants")).toMatchObject({ amount: 0, minus: true });
    expect(l.get("net")).toMatchObject({ amount: 770_000, warn: false });
    expect(l.get("treasury")?.amount).toBe(1_000_000);
    expect(l.get("credit")?.amount).toBe(2_000_000);
    expect(l.get("upkeep")).toMatchObject({ amount: 4_200, signed: true });
  });

  it("shows each grant under the grants line, paid by someone else", () => {
    const p = preview({ grants: { lines: [{ program: "freeway", name: "Freeway program", share: 0.5, shared: 300_000, amount: 150_000 }], total: 150_000 }, netCost: 620_000 });
    const l = byId(p);
    expect(l.get("grants")).toMatchObject({ amount: 150_000, minus: true });
    expect(l.get("grants:freeway")).toMatchObject({ label: "Freeway program, 50%", amount: 150_000, minus: true, part: true });
    // Every figure is the preview's own: construction plus eminent domain less grants is its net cost.
    expect((l.get("construction")?.amount ?? 0) + (l.get("eminentDomain")?.amount ?? 0) - (l.get("grants")?.amount ?? 0)).toBe(l.get("net")?.amount);
  });

  it("puts the net cost, and how far short it falls, in the warning colour when the treasury and the overdraft do not cover it", () => {
    const p = preview({ treasury: 100_000, available: 600_000, covered: false, shortBy: 170_000, refusal: "Costs $770,000, $600,000 available" });
    const l = byId(p);
    expect(l.get("net")).toMatchObject({ amount: 770_000, warn: true });
    expect(l.get("short")).toMatchObject({ label: "Short by", amount: 170_000, warn: true });
    expect(planLines(preview()).some((x) => x.id === "short")).toBe(false);
  });

  it("names a level other than the ground, and a removal", () => {
    expect(constructionLabel({ kind: "road", type: AVENUE, level: LEVEL_ELEVATED_1, length: 99.6, cost: 1 })).toBe("Avenue, elevated, 100 m");
    expect(constructionLabel({ kind: "removeRoad", type: STREET, level: LEVEL_GROUND, length: 60, cost: -1 })).toBe("Remove street, 60 m");
  });
});

describe("buildRefusal, flaggedItems and noUndoWarning", () => {
  it("say nothing against a plan the city can build and that takes no building", () => {
    const p = preview({ items: [{ id: 1, kind: "upgrade", reason: null, cost: 50_000, length: 100, buildings: [] }], eminentDomain: { ...preview().eminentDomain, buildings: [] } });
    expect(buildRefusal(p)).toBeNull();
    expect(flaggedItems(p)).toEqual([]);
    expect(noUndoWarning(p)).toBeNull();
  });

  it("refuse for a flagged item before money, and give the flagged items with their reasons", () => {
    const items = [
      { id: 0, kind: "road" as const, reason: null, cost: 300_000, length: 200, buildings: [7] },
      { id: 1, kind: "upgrade" as const, reason: "The road this changes has been removed or changed since it was planned", cost: 0, length: 0, buildings: [] },
    ];
    const p = preview({ items, covered: false, refusal: "Costs $770,000, $600,000 available" });
    expect(buildRefusal(p)).toBe("Item 1 cannot be built: The road this changes has been removed or changed since it was planned");
    expect(flaggedItems(p)).toEqual([{ id: 1, kind: "upgrade", reason: "The road this changes has been removed or changed since it was planned" }]);
  });

  it("refuse for money the city does not have, and for a preview the sim could not make", () => {
    expect(buildRefusal(preview({ covered: false, refusal: "Costs $770,000, $600,000 available" }))).toBe("Costs $770,000, $600,000 available");
    expect(buildRefusal({ ok: false, reason: "There is no plan 3" })).toBe("There is no plan 3");
    expect(buildRefusal(preview({ items: [] }))).toBe("Plan 0 has nothing to build");
  });

  it("warn that a build which takes buildings cannot be undone", () => {
    expect(noUndoWarning(preview())).toBe("Takes 1 building: this build cannot be undone");
  });
});

describe("planLines from the sim's own preview", () => {
  it("gives the figures previewPlan gives, net cost and all, and the warning once the treasury cannot pay", () => {
    const state: SimState = createState(2026);
    fundCity(state, 10_000_000);
    let seq = 0;
    const run = (type: string, payload: unknown) => {
      expect(submit(state, { seq: ++seq, playerId: "p1", type, payload })).toEqual({ ok: true });
      while (state.pending.length > 0 || state.log.at(-1)?.seq !== seq) step(state);
    };
    run("BuildRoad", { from: { x: 4200, z: 4450 }, to: { x: 4500, z: 4450 }, type: "street" });
    // The street is the newest segment: the city starts with its outside connections' stubs.
    const street = state.roads.segFlags.length - 1;
    run("SetSpeed", { speed: 0 });
    run("CreatePlan", { name: "Bypass" });
    run("AddPlanItems", {
      plan: 0,
      items: [
        { kind: "road", from: { x: 4200, z: 4300 }, to: { x: 4400, z: 4300 }, type: "avenue" },
        { kind: "upgrade", segment: street, ends: segmentEnds(state.roads, street), seen: "street", type: "avenue" },
      ],
    });
    const p = previewPlan(state, 0);
    if (!p.ok) throw new Error(p.reason);
    const l = byId(p);
    expect(l.get("construction")?.amount).toBe(p.construction.total);
    expect(p.construction.total).toBeGreaterThan(0);
    expect(l.get("net")?.amount).toBe(p.construction.total + p.eminentDomain.compensation.total - p.grants.total);
    expect(l.get("net")?.warn).toBe(false);
    expect(l.get("upkeep")?.amount).toBe(p.upkeepChange);
    expect(buildRefusal(p)).toBeNull();
    // Spend the treasury down past the overdraft: the same plan is now in the warning colour, and refused for it.
    fundCity(state, -10_000_000);
    const poor = previewPlan(state, 0);
    if (!poor.ok) throw new Error(poor.reason);
    expect(byId(poor).get("net")?.warn).toBe(true);
    expect(byId(poor).get("short")?.amount).toBe(poor.shortBy);
    expect(buildRefusal(poor)).toBe(poor.refusal);
    expect(poor.refusal).not.toBeNull();
  });
});

describe("planItemReadout (#513)", () => {
  it("says an upgrade inside the road's width class takes no lots (M5.6-08)", () => {
    const state: SimState = createState(2026);
    fundCity(state, 10_000_000);
    let seq = 0;
    const run = (type: string, payload: unknown) => {
      expect(submit(state, { seq: ++seq, playerId: "p1", type, payload })).toEqual({ ok: true });
      while (state.pending.length > 0 || state.log.at(-1)?.seq !== seq) step(state);
    };
    run("BuildRoad", { from: { x: 4200, z: 4450 }, to: { x: 4500, z: 4450 }, type: "street" });
    const street = state.roads.segFlags.length - 1;
    run("CreatePlan", { name: "Lanes" });
    run("AddPlanItems", { plan: 0, items: [{ kind: "upgrade", segment: street, ends: segmentEnds(state.roads, street), seen: "street", type: "oneWay3" }] });
    expect(planItemReadout(state.plans, 0, null)?.keepsEdge).toBe(true);
  });

  it("names the item, its plan and who drew it, gives its own cost, and once its road is gone its reason", () => {
    const state: SimState = createState(2026);
    fundCity(state, 10_000_000);
    let seq = 0;
    const run = (type: string, payload: unknown, player = "p1") => {
      expect(submit(state, { seq: ++seq, playerId: player, type, payload })).toEqual({ ok: true });
      while (state.pending.length > 0 || state.log.at(-1)?.seq !== seq) step(state);
    };
    run("BuildRoad", { from: { x: 4200, z: 4450 }, to: { x: 4500, z: 4450 }, type: "street" });
    const street = state.roads.segFlags.length - 1;
    run("SetSpeed", { speed: 0 });
    run("CreatePlan", { name: "Bypass" }, "drawer");
    run(
      "AddPlanItems",
      {
        plan: 0,
        items: [
          { kind: "road", from: { x: 4200, z: 4300 }, to: { x: 4400, z: 4300 }, type: "avenue" },
          { kind: "upgrade", segment: street, ends: segmentEnds(state.roads, street), seen: "street", type: "avenue" },
        ],
      },
      "drawer",
    );
    // Before the sim's first answer it says what the item is and whose plan, and that it is being checked.
    expect(planItemReadout(state.plans, 0, null)).toMatchObject({ item: 0, plan: 0, kind: "road", title: "Planned avenue", planName: "Bypass", player: "drawer", state: "checking", cost: null });
    const p = previewPlan(state, 0);
    if (!p.ok) throw new Error(p.reason);
    const road = planItemReadout(state.plans, 0, { preview: p, current: true });
    expect(road).toMatchObject({ state: "ok", reason: null, current: true, cost: p.items[0]?.cost, length: p.items[0]?.length, buildings: 0 });
    expect(road?.cost).toBeGreaterThan(0);
    expect(planItemReadout(state.plans, 1, { preview: p, current: true })).toMatchObject({ title: "Planned upgrade to avenue", kind: "upgrade", state: "ok", cost: p.items[1]?.cost });
    // A street to an avenue is a wider class: it does not keep the road's edge (M5.6-08). The road item is not an upgrade.
    expect(planItemReadout(state.plans, 1, { preview: p, current: true })?.keepsEdge).toBe(false);
    expect(road?.keepsEdge).toBe(false);
    // An item's cost includes the compensation for the buildings it takes: the hand-made preview's item 0 takes building 7.
    expect(planItemReadout(state.plans, 0, { preview: preview(), current: false })).toMatchObject({ state: "ok", cost: 300_000 + 420_000, buildings: 1, current: false });
    // The street the upgrade names is bulldozed: the upgrade is flagged with the sim's reason and costs nothing.
    run("BulldozeRoad", { segments: [street], ends: [segmentEnds(state.roads, street)], types: ["street"] });
    const after = previewPlan(state, 0);
    if (!after.ok) throw new Error(after.reason);
    expect(planItemReadout(state.plans, 1, { preview: after, current: true })).toMatchObject({ state: "flagged", cost: null, reason: ITEM_ROAD_GONE });
    // A plan the sim could not price gives its reason, and an item that is gone gives nothing.
    expect(planItemReadout(state.plans, 0, { preview: { ok: false, reason: "No such plan" }, current: true })).toMatchObject({ state: "flagged", reason: "No such plan" });
    expect(planItemReadout(state.plans, 99, { preview: after, current: true })).toBeNull();
  });
});
