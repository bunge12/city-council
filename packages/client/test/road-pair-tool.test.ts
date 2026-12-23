// The road tool's Pair switch (M5.6-10): one line draws two parallel roads,
// sent as one BuildRoadPair, against the same SimHost the worker runs.
import { describe, expect, it } from "vitest";
import { SEG_ALIVE, createBareState, generateTerrain, type BuildRoadPairPayload, type CommandResult, type PlanItemInput } from "@city-council/sim";
import { PUMP_INTERVAL_MS, SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";
import { INITIAL_ROAD_TOOL, PAIR_NOT_CONTINUOUS, RoadToolController, pairPayload, pairing, previewPair, previewShapes, type RoadToolState } from "../src/tools/road-tool";
import { PAIR_GAPS } from "../src/tools/config";

const SEED = 2026;
const terrain = generateTerrain(SEED);

function setup(opts: { plan?: (items: PlanItemInput[]) => Promise<CommandResult> } = {}) {
  const { client, host: hostEnd } = memoryTransportPair();
  let now = 0;
  const host = new SimHost(createBareState(SEED), hostEnd, () => now);
  const mirror = new SimMirror(client, "p1");
  let state: RoadToolState = { ...INITIAL_ROAD_TOOL };
  const pairs: BuildRoadPairPayload[] = [];
  const tool = new RoadToolController({
    get: () => state,
    set: (patch) => {
      state = { ...state, ...patch };
    },
    world: () => (mirror.state ? { net: mirror.state.roads, terrain, pair: (p) => mirror.pairCheck(p) } : null),
    send: (payload) => mirror.sendCommandSettled("BuildRoad", payload),
    sendPair: (payload) => {
      pairs.push(payload);
      return mirror.sendCommandSettled("BuildRoadPair", payload);
    },
    ...(opts.plan ? { plan: { planning: () => true, draft: opts.plan } } : {}),
  });
  const tick = () => {
    for (let t = 0; t < 100; t += PUMP_INTERVAL_MS) {
      now += PUMP_INTERVAL_MS;
      host.pump();
    }
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { mirror, tool, tick, settle, pairs, state: () => state };
}

describe("the Pair switch (M5.6-10)", () => {
  it("turns on the road tool, and steps the gap through the presets round to the first", () => {
    const { tool, state } = setup();
    tool.togglePair();
    expect(state()).toMatchObject({ tool: "road", roadPair: true, roadPairGap: 0 });
    const seen: number[] = [];
    for (let i = 0; i < PAIR_GAPS.length; i++) {
      tool.stepPairGap();
      seen.push(state().roadPairGap);
    }
    expect(seen).toEqual([1, 2, 3, 0]);
    tool.swapPair();
    expect(state().roadPairSwap).toBe(true);
    tool.togglePair();
    expect(state().roadPair).toBe(false);
  });

  it("does nothing in continuous mode, where the switch says why", () => {
    expect(pairing({ roadPair: true, roadMode: "continuous" })).toBe(false);
    expect(pairing({ roadPair: true, roadMode: "straight" })).toBe(true);
    expect(pairing({ roadPair: true, roadMode: "curved" })).toBe(true);
    expect(PAIR_NOT_CONTINUOUS).toMatch(/straight or curved/);
  });

  it("leaves the switch alone in continuous mode and in the grid, as the tray shows it disabled", () => {
    const { tool, state } = setup();
    tool.toggle();
    tool.pickMode("continuous");
    tool.togglePair();
    expect(state()).toMatchObject({ roadPair: false, roadNote: PAIR_NOT_CONTINUOUS });
    tool.pickMode("straight");
    tool.togglePair();
    expect(state().roadPair).toBe(true);
  });

  it("sends a pair at once when the road switched out of continuous mode part way", async () => {
    const { tool, tick, settle, pairs, state } = setup();
    tick();
    await settle();
    tool.toggle();
    tool.pickType("oneWay");
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4500 });
    tool.click({ x: 4300, z: 4500 });
    tool.pickMode("straight");
    tool.togglePair();
    tool.click({ x: 4300, z: 4700 });
    expect(pairs).toHaveLength(1);
    expect(state().roadPending.find((p) => p.pair)?.status).toBe("sending");
  });

  it("names the gap in metres and the swap in the payload", () => {
    const a = { x: 4200, z: 4500 };
    const b = { x: 4600, z: 4500 };
    expect(pairPayload(a, b, "oneWay", null, "ground", "ground", 0, false)).toEqual({ from: a, to: b, type: "oneWay", gap: 2 });
    expect(pairPayload(a, b, "oneWay", null, "ground", "ground", 3, true)).toEqual({ from: a, to: b, type: "oneWay", gap: PAIR_GAPS[3]?.metres, swap: true });
  });

  it("previews both roads of a one-way pair, opposite ways, with arrows, and swaps them", () => {
    const net = createBareState(SEED).roads;
    const payload = pairPayload({ x: 4200, z: 4500 }, { x: 4600, z: 4500 }, "oneWay", null, "ground", "ground", 0, false);
    const p = previewPair(net, terrain, payload);
    expect(p.ok).toBe(true);
    // East: the right-hand road is south (+z) and runs east, the left-hand one north and runs west.
    expect(p.from.z).toBeGreaterThan(4500);
    expect(p.to.x).toBeGreaterThan(p.from.x);
    expect(p.pair?.second.from.z).toBeLessThan(4500);
    expect(p.pair?.second.to.x).toBeLessThan(p.pair?.second.from.x ?? 0);
    expect(p.length).toBeCloseTo(800, 0);
    const shapes = previewShapes(p, "ok");
    expect(shapes.length).toBeGreaterThanOrEqual(2);
    expect(shapes.every((s) => s.arrows === true)).toBe(true);

    const swapped = previewPair(net, terrain, { ...payload, swap: true });
    expect(swapped.from.z).toBeGreaterThan(4500);
    expect(swapped.to.x).toBeLessThan(swapped.from.x);
  });

  it("draws no arrows on a two-way pair", () => {
    const net = createBareState(SEED).roads;
    const p = previewPair(net, terrain, pairPayload({ x: 4200, z: 4500 }, { x: 4600, z: 4500 }, "street", null, "ground", "ground", 1, false));
    expect(p.ok).toBe(true);
    expect(previewShapes(p, "ok").some((s) => s.arrows)).toBe(false);
  });

  it("refuses the whole pair when one side would be refused, and names that side", () => {
    const net = createBareState(SEED).roads;
    // A hillside where a street 7 m south of a line east is buildable and one 7 m north is too steep.
    const p = previewPair(net, terrain, pairPayload({ x: 1760, z: 1540 }, { x: 1820, z: 1540 }, "street", null, "ground", "ground", 0, false));
    expect(p.ok).toBe(false);
    expect(p.reason).toMatch(/^The left-hand road: Too steep: /);
    expect(p.pair).toBeDefined();
    // Water south of the end of a line east near the shore.
    const wet = previewPair(net, terrain, pairPayload({ x: 3250, z: 6650 }, { x: 3430, z: 6650 }, "street", null, "ground", "ground", 0, false));
    expect(wet.reason).toBe("The right-hand road: A road cannot start or end in water");
  });

  it("sends one BuildRoadPair, prices it from the sim's preview, and builds both roads", async () => {
    const { mirror, tool, tick, settle, pairs, state } = setup();
    tick();
    await settle();
    tool.togglePair();
    tool.pickType("oneWay");
    tool.click({ x: 4200, z: 4500 });
    const preview = tool.preview({ x: 4600, z: 4500 });
    expect(preview?.ok).toBe(true);
    const checked = mirror.pairCheck(pairPayload({ x: 4200, z: 4500 }, { x: 4600, z: 4500 }, "oneWay", null, "ground", "ground", 0, false));
    expect(checked.ok && preview?.cost === checked.cost).toBe(true);
    tool.click({ x: 4600, z: 4500 });
    expect(pairs).toEqual([{ from: { x: 4200, z: 4500 }, to: { x: 4600, z: 4500 }, type: "oneWay", gap: 2 }]);
    for (let i = 0; i < 3; i++) {
      tick();
      await settle();
    }
    expect(state().roadNote).toBeNull();
    const flags = mirror.state?.roads.segFlags ?? new Uint8Array();
    expect(flags.filter((f) => (f & SEG_ALIVE) !== 0).length).toBe(2);
  });

  it("drafts a pair into a plan as its two roads", async () => {
    const drafted: PlanItemInput[][] = [];
    const { tool, tick, settle } = setup({
      plan: (items) => {
        drafted.push(items);
        return Promise.resolve({ ok: true });
      },
    });
    tick();
    await settle();
    tool.togglePair();
    tool.pickType("oneWay");
    tool.click({ x: 4200, z: 4500 });
    tool.click({ x: 4600, z: 4500 });
    await settle();
    expect(drafted).toHaveLength(1);
    expect(drafted[0]).toEqual([
      { kind: "road", from: { x: 4200, z: 4507 }, to: { x: 4600, z: 4507 }, type: "oneWay" },
      { kind: "road", from: { x: 4600, z: 4493 }, to: { x: 4200, z: 4493 }, type: "oneWay" },
    ]);
  });

  it("carries a curved pair on from an earlier pair: the cursor on one road's end catches the middle of both ends, and the curve leaves straight on", async () => {
    const { mirror, tool, tick, settle, pairs } = setup();
    tick();
    await settle();
    tool.togglePair();
    tool.pickType("oneWay");
    tool.click({ x: 4200, z: 4500 });
    tool.click({ x: 4400, z: 4500 });
    for (let i = 0; i < 3; i++) {
      tick();
      await settle();
    }
    tool.pickMode("curved");
    const fine = { metresPerPixel: 0.25, free: false };
    // The right-hand road's end is 7 m south of the centre line: the cursor there catches the midpoint, not that end.
    const start = tool.snap({ x: 4401, z: 4507 }, fine);
    expect(start).toMatchObject({ kind: "node", x: 4400, z: 4500 });
    tool.click(start);
    // The control point is held straight on from the pair, east.
    const control = tool.snap({ x: 4500, z: 4520 }, fine);
    expect(control?.kind).toBe("tangent");
    expect(control?.z).toBeCloseTo(4500, 9);
    tool.click(control);
    tool.click({ x: 4560, z: 4400 });
    expect(pairs).toHaveLength(2);
    expect(pairs[1]?.from).toEqual({ x: 4400, z: 4500 });
    for (let i = 0; i < 3; i++) {
      tick();
      await settle();
    }
    const net = mirror.state?.roads;
    if (!net) throw new Error("no roads");
    // Each old road's end now joins a new road: two joints, and four free ends.
    const degree = new Map<number, number>();
    for (let seg = 0; seg < net.segFlags.length; seg++) {
      if (((net.segFlags[seg] ?? 0) & SEG_ALIVE) === 0) continue;
      for (const node of [net.segA[seg] ?? 0, net.segB[seg] ?? 0]) degree.set(node, (degree.get(node) ?? 0) + 1);
    }
    const counts = [...degree.values()];
    expect(counts.filter((n) => n === 2)).toHaveLength(2);
    expect(counts.filter((n) => n === 1)).toHaveLength(4);
  });

  it("catches the middle of an earlier pair's ends for a straight pair's end, as for its start", async () => {
    const { tool, tick, settle } = setup();
    tick();
    await settle();
    tool.togglePair();
    tool.pickType("oneWay");
    tool.click({ x: 4200, z: 4500 });
    tool.click({ x: 4400, z: 4500 });
    for (let i = 0; i < 3; i++) {
      tick();
      await settle();
    }
    tool.click({ x: 4600, z: 4500 });
    expect(tool.snap({ x: 4399, z: 4493 }, { metresPerPixel: 0.25, free: false })).toMatchObject({ kind: "node", x: 4400, z: 4500 });
    // With the switch off the same cursor catches the road's own end.
    tool.togglePair();
    expect(tool.snap({ x: 4399, z: 4493 }, { metresPerPixel: 0.25, free: false })).toMatchObject({ kind: "node", x: 4400, z: 4493 });
  });
});
