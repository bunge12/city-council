// The plan panel's map side and its memory (M5-05): picking a planned item
// under the pointer, the items picked and the plan compared in the store,
// and which plans this viewer hides, kept in this browser by city.
import { describe, expect, it } from "vitest";
import { Scene } from "three/webgpu";
import { createPlans, generateTerrain, type PlanView } from "@city-council/sim";
import type { PlanOutline } from "../src/render/plan-geometry";
import { createPlanLayer } from "../src/render/plan-layer";
import { watchMeshes } from "./unfreed";
import { planItemAt } from "../src/render/plan-geometry";
import { HIDDEN_PLANS_KEY, HiddenPlans } from "../src/ui/hidden-plans";
import { INITIAL_PLAN_MODE, PlanDrafter, type PlanModeState } from "../src/tools/plan-mode";

const road = (item: number, plan: number, ax: number, az: number, bx: number, bz: number, width = 16): PlanOutline => ({
  item,
  plan,
  kind: "road",
  look: "road",
  chunk: 0,
  quad: { ax, az, cx: (ax + bx) / 2, cz: (az + bz) / 2, bx, bz },
  width,
  raise: { a: 0, b: 0 },
  corners: null,
});

const lot = (item: number, plan: number, corners: number[]): PlanOutline => ({ item, plan, kind: "removeBuilding", look: "remove", chunk: 0, quad: null, width: 0, raise: { a: 0, b: 0 }, corners });

describe("the plan layer", () => {
  it("frees a chunk's outlines when its items change (#1032)", () => {
    const terrain = generateTerrain(1);
    const scene = new Scene();
    const layer = createPlanLayer(scene, () => terrain);
    layer.show([road(0, 1, 100, 100, 200, 100)]);
    const old = watchMeshes(scene);
    layer.show([road(0, 1, 100, 100, 200, 100), road(1, 1, 100, 130, 200, 130)]);
    // The dashes and the fill.
    expect(old()).toEqual({ left: 2, unfreed: [] });
    layer.dispose();
  });
});

describe("planItemAt", () => {
  const outlines = [road(0, 1, 0, 0, 100, 0), road(1, 1, 0, 30, 100, 30), road(2, 2, 0, 10, 100, 10), lot(3, 1, [200, 0, 220, 0, 220, 20, 200, 20])];

  it("picks the item of the plan whose road the point is on, kerb to kerb and the slack more", () => {
    expect(planItemAt(outlines, 1, 50, 2, 1)).toBe(0);
    expect(planItemAt(outlines, 1, 50, 9, 1)).toBe(0);
    expect(planItemAt(outlines, 1, 50, 12, 1)).toBe(-1);
    expect(planItemAt(outlines, 1, 50, 28, 1)).toBe(1);
    // The nearest of two within reach.
    expect(planItemAt(outlines, 1, 50, 14, 10)).toBe(0);
    expect(planItemAt(outlines, 1, 50, 17, 10)).toBe(1);
  });

  it("picks a building removal inside its lot, and nothing of another plan", () => {
    expect(planItemAt(outlines, 1, 210, 10, 1)).toBe(3);
    expect(planItemAt(outlines, 1, 230, 10, 1)).toBe(-1);
    // Item 2 is under the point, but it is plan 2's.
    expect(planItemAt(outlines, 1, 50, 10, 2)).toBe(0);
    expect(planItemAt(outlines, 2, 50, 10, 0)).toBe(2);
    expect(planItemAt([], 1, 50, 0, 10)).toBe(-1);
  });

  it("with no plan named, picks from every plan drawn, nearest centre line first, then the item drawn last (#513)", () => {
    expect(planItemAt(outlines, null, 50, 10, 2)).toBe(2);
    expect(planItemAt(outlines, null, 50, 1, 1)).toBe(0);
    expect(planItemAt(outlines, null, 210, 10, 1)).toBe(3);
    expect(planItemAt(outlines, null, 50, 50, 1)).toBe(-1);
    // A removal drawn over part of a wider upgrade is found on its stretch, and the upgrade beyond it.
    const upgrade: PlanOutline = { ...road(4, 1, 0, 100, 100, 100, 24), kind: "upgrade" };
    const removal: PlanOutline = { ...road(5, 2, 60, 100, 90, 100, 10), kind: "removeRoad", look: "remove" };
    expect(planItemAt([upgrade, removal], null, 75, 101, 1)).toBe(5);
    expect(planItemAt([upgrade, removal], null, 30, 101, 1)).toBe(4);
    // Drawn the other way round, the removal is still found on its stretch.
    expect(planItemAt([removal, upgrade], null, 75, 101, 1)).toBe(5);
    expect(planItemAt([removal, upgrade], null, 30, 101, 1)).toBe(4);
  });

  it("puts an item the point is inside before one it is only near (#513)", () => {
    // A planned avenue 24 m wide along z = 0, and a building removal whose lot starts 2 m past its kerb.
    const avenue: PlanOutline = { ...road(0, 1, 0, 0, 100, 0, 24), kind: "upgrade" };
    const house = lot(1, 1, [40, 14, 60, 14, 60, 34, 40, 34]);
    // 8 m from the avenue's centre line, inside it, and 6 m from the lot: the avenue.
    expect(planItemAt([avenue, house], null, 50, 8, 8)).toBe(0);
    expect(planItemAt([house, avenue], null, 50, 8, 8)).toBe(0);
    // Past the kerb and nearer the lot's edge: the lot.
    expect(planItemAt([avenue, house], null, 50, 13.5, 8)).toBe(1);
    // Two parallel roads of different widths: inside the wide one, near the narrow one, the wide one.
    const wide = road(2, 1, 0, 0, 100, 0, 30);
    const narrow = road(3, 2, 0, 22, 100, 22, 8);
    expect(planItemAt([wide, narrow], null, 50, 13, 6)).toBe(2);
  });
});

/** A drafter over a plain object standing in for the UI store. */
function drafter(patch: Partial<PlanModeState> = {}): { d: PlanDrafter; s: PlanModeState } {
  const s: PlanModeState = { ...INITIAL_PLAN_MODE, ...patch };
  const plans = createPlans() as PlanView;
  const d = new PlanDrafter({ get: () => s, set: (p) => Object.assign(s, p), plans: () => plans, player: () => "p1", send: () => Promise.resolve({ ok: true }) });
  return { d, s };
}

describe("picking items and comparing plans", () => {
  it("picks items by click, letting one go on a second click, and by drag, never letting go", () => {
    const { d, s } = drafter({ planChosen: 0 });
    d.toggleSelected(4);
    d.toggleSelected(2);
    expect(s.planSelected).toEqual([2, 4]);
    d.toggleSelected(4);
    expect(s.planSelected).toEqual([2]);
    d.addSelected(2);
    d.addSelected(7);
    expect(s.planSelected).toEqual([2, 7]);
    d.clearSelection();
    expect(s.planSelected).toEqual([]);
  });

  it("lets go of what was picked when another plan is chosen, or a new one started, and compares only another plan", () => {
    const { d, s } = drafter({ planChosen: 0, planSelected: [1, 2], planCompare: 1 });
    d.setCompare(0);
    expect(s.planCompare).toBeNull();
    d.setCompare(1);
    expect(s.planCompare).toBe(1);
    // Choosing the plan compared stops comparing it with itself.
    d.choose(1);
    expect(s).toMatchObject({ planChosen: 1, planSelected: [], planCompare: null });
    s.planSelected = [3];
    d.startNew();
    expect(s).toMatchObject({ planChosen: null, planSelected: [] });
  });

  it("ends picking with Escape and with the switch", () => {
    const { d, s } = drafter({ planOn: true });
    expect(d.escape()).toBe(false);
    d.setSelecting(true);
    expect(d.escape()).toBe(true);
    expect(s.planSelecting).toBe(false);
    d.setSelecting(true);
    d.toggle();
    expect(s).toMatchObject({ planOn: false, planSelecting: false });
  });
});

/** Local storage as a map. */
function storage(): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe("HiddenPlans", () => {
  it("keeps the plans hidden in each city, and gives them back when that city opens again", () => {
    const store = storage();
    const a = new HiddenPlans(store);
    // Nothing is kept before a city opens.
    a.keep([9]);
    expect(store.data.size).toBe(0);
    const restored: number[][] = [];
    a.open("city-a", (ids) => restored.push(ids));
    a.keep([1, 3]);
    const b = new HiddenPlans(store);
    b.open("city-b", (ids) => restored.push(ids));
    b.keep([2]);
    // A reload of city A.
    new HiddenPlans(store).open("city-a", (ids) => restored.push(ids));
    expect(restored).toEqual([[], [], [1, 3]]);
    // Showing every plan again forgets the city.
    a.keep([]);
    expect(JSON.parse(store.data.get(HIDDEN_PLANS_KEY) ?? "{}")).toEqual({ "city-b": [2] });
  });

  it("reads nothing from a damaged entry, and works without storage", () => {
    const store = storage();
    store.data.set(HIDDEN_PLANS_KEY, "{not json");
    const restored: number[][] = [];
    new HiddenPlans(store).open("c", (ids) => restored.push(ids));
    store.data.set(HIDDEN_PLANS_KEY, JSON.stringify({ c: [1, -2, "x", 2.5, 4] }));
    new HiddenPlans(store).open("c", (ids) => restored.push(ids));
    const none = new HiddenPlans(null);
    none.open("c", (ids) => restored.push(ids));
    none.keep([1]);
    expect(restored).toEqual([[], [1, 4], []]);
  });
});
