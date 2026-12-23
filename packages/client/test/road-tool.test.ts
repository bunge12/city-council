// The road tool (issue M1-07) against the same SimHost the worker runs, with
// an in-memory transport and a fake clock. The tool's state is a plain object
// standing in for the UI store.
import { describe, expect, it } from "vitest";
import {
  LEVEL_BORE,
  LEVEL_ELEVATED_1,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  ROAD_BALANCE,
  ROAD_LEVELS,
  ROAD_TYPES,
  curveLength,
  rampLength,
  createBareState,
  generateTerrain,
  heightAt,
  step,
  submit,
  type BuildRoadPayload,
  type CommandResult,
} from "@city-council/sim";
import { PUMP_INTERVAL_MS, SimHost } from "../src/protocol/host";
import { SimMirror } from "../src/protocol/mirror";
import { memoryTransportPair } from "../src/protocol/transport";
import { buildPreviewGeometry, previewKey, type PreviewShape } from "../src/render/road-preview-geometry";
import {
  INITIAL_ROAD_TOOL,
  ROAD_GONE,
  ROAD_LEVELS_ORDER,
  RoadToolController,
  autoRefusal,
  laneLines,
  previewRoad,
  previewShapes,
  roadPayload,
  steppedLevel,
  undergroundAfterStep,
  type RoadToolState,
} from "../src/tools/road-tool";
import type { PlanItemInput } from "@city-council/sim";

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000).
const SEED = 2026;
const terrain = generateTerrain(SEED);

/** The nearest water due east or west of (4400, 4700), found by walking out from the flat square. */
function waterPoint(): { x: number; z: number } {
  for (let d = 300; d < 6000; d += 25) {
    for (const x of [4400 + d, 4400 - d]) {
      if (heightAt(terrain, x, 4700) <= terrain.waterLevel) return { x, z: 4700 };
    }
  }
  throw new Error("no water near the flat square");
}

function setup(send?: (payload: BuildRoadPayload) => Promise<CommandResult>) {
  const { client, host: hostEnd } = memoryTransportPair();
  let now = 0;
  const host = new SimHost(createBareState(SEED), hostEnd, () => now);
  const mirror = new SimMirror(client, "p1");
  let state: RoadToolState = { ...INITIAL_ROAD_TOOL };
  const sent: BuildRoadPayload[] = [];
  const tool = new RoadToolController({
    get: () => state,
    set: (patch) => {
      state = { ...state, ...patch };
    },
    world: () => (mirror.state ? { net: mirror.state.roads, terrain } : null),
    send: (payload) => {
      sent.push(payload);
      return send ? send(payload) : mirror.sendCommandSettled("BuildRoad", payload);
    },
  });
  const tick = () => {
    for (let t = 0; t < 100; t += PUMP_INTERVAL_MS) {
      now += PUMP_INTERVAL_MS;
      host.pump();
    }
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  /** Another player on the same host, with its own copy of each message. */
  const join = (playerId: string) =>
    new SimMirror({ send: (m, t) => client.send(m, t), onMessage: (h) => client.onMessage((m) => h(structuredClone(m))) }, playerId);
  return { mirror, tool, tick, settle, sent, join, state: () => state };
}

describe("previewRoad", () => {
  it("prices a road at its length times the type's price from the balance file", () => {
    const { mirror } = setup();
    const net = mirror.state?.roads;
    if (!net) throw new Error("no snapshot");
    for (const type of ["street", "avenue", "oneWay"]) {
      const preview = previewRoad(net, terrain, { x: 4200, z: 4600 }, { x: 4433.3, z: 4655.55 }, type);
      expect(preview.ok).toBe(true);
      const price = ROAD_TYPES.find((t) => t.id === type)?.buildCostPerMetre ?? NaN;
      expect(preview.cost).toBe(Math.round(preview.length * price));
      // The ends land on the build grid, as the sim builds them.
      expect(preview.to).toEqual({ x: 4433.25, z: 4655.5 });
      expect(preview.length).toBeCloseTo(Math.hypot(233.25, 55.5), 9);
    }
    // The price is the sum of its slots' prices in the file, each brought to the escalation year (M5.6-02).
    const slotPrice = (p: { amount: number; sourceYear: number }): number => {
      let price = p.amount;
      for (let y = p.sourceYear; y < ROAD_BALANCE.escalation.toYear; y++) price *= ROAD_BALANCE.escalation.annualFactor;
      return Math.round(price);
    };
    const { lane, sidewalk } = ROAD_BALANCE.slotPrices;
    expect(ROAD_TYPES.find((t) => t.id === "street")?.buildCostPerMetre).toBe(2 * slotPrice(lane.whole) + 2 * slotPrice(sidewalk.whole));
  });

  it("gives the sim's reason for a road it would refuse", () => {
    const { mirror } = setup();
    const net = mirror.state?.roads;
    if (!net) throw new Error("no snapshot");
    const water = previewRoad(net, terrain, { x: 4400, z: 4700 }, waterPoint(), "street");
    expect(water).toMatchObject({ ok: false, cost: 0, junctions: [] });
    expect(water.reason).toMatch(/water/);
    const short = previewRoad(net, terrain, { x: 4400, z: 4700 }, { x: 4405, z: 4700 }, "avenue");
    expect(short.reason).toMatch(/Too short/);
    expect(short.length).toBe(5);
  });
});

describe("the preview of a road across water", () => {
  it("shows the bridge, bank to bank, and puts it in the cost", () => {
    const { mirror } = setup();
    const net = mirror.state?.roads;
    if (!net) throw new Error("no snapshot");
    // Seed 2026's inlet: water from x = 3488 to 3600 along z = 6600.
    const p = previewRoad(net, terrain, { x: 3400, z: 6600 }, { x: 3700, z: 6600 }, "street");
    expect(p.ok).toBe(true);
    expect(p.bridges).toHaveLength(1);
    const bridge = p.bridges[0];
    expect(bridge?.from.x).toBeLessThan(3488);
    expect(bridge?.to.x).toBeGreaterThan(3600);
    expect(p.bridgeLength).toBe((bridge?.to.x ?? 0) - (bridge?.from.x ?? 0));
    const street = ROAD_TYPES.find((t) => t.id === "street");
    if (!street) throw new Error("no street");
    const price = street.buildCostPerMetre;
    expect(p.cost).toBe(Math.round((p.length - p.bridgeLength) * price + p.bridgeLength * price * street.bridge.costMultiplier));
    // A road on dry ground has none.
    expect(previewRoad(net, terrain, { x: 4200, z: 4600 }, { x: 4400, z: 4600 }, "street")).toMatchObject({ bridges: [], bridgeLength: 0 });
  });

  it("draws the bridge part in its own colour over the strip", () => {
    const shape = { ax: 3400, az: 6600, bx: 3700, bz: 6600, control: null, width: 10, look: "ok" as const, junctions: [] };
    const plain = buildPreviewGeometry(terrain, [{ ...shape, bridges: [] }]);
    const bridged = buildPreviewGeometry(terrain, [{ ...shape, bridges: [{ ax: 3450, az: 6600, bx: 3640, bz: 6600, control: null }] }]);
    expect(bridged.positions.length).toBeGreaterThan(plain.positions.length);
    expect(previewKey([{ ...shape, bridges: [] }])).not.toBe(previewKey([{ ...shape, bridges: [{ ax: 3450, az: 6600, bx: 3640, bz: 6600, control: null }] }]));
  });
});

describe("RoadToolController", () => {
  it("draws a street, then an avenue across it, and marks the crossing", async () => {
    const { mirror, tool, tick, settle, sent, state } = setup();
    tool.toggle();
    expect(state().tool).toBe("road");
    tool.click({ x: 4200, z: 4600 });
    expect(state().roadStart).toEqual({ x: 4200, z: 4600 });
    tool.click({ x: 4500, z: 4600 });
    expect(sent).toEqual([{ from: { x: 4200, z: 4600 }, to: { x: 4500, z: 4600 }, type: "street" }]);
    expect(state().roadStart).toBeNull();
    expect(state().roadPending.map((p) => p.status)).toEqual(["sending"]);
    await settle();
    // Queued, not built: the preview stays until the step that builds it.
    expect(state().roadPending.map((p) => p.status)).toEqual(["sending"]);
    tick();
    await settle();
    expect(state().roadPending).toEqual([]);

    tool.pickType("avenue");
    tool.click({ x: 4350, z: 4450 });
    const crossing = tool.preview({ x: 4350, z: 4750 });
    expect(crossing).toMatchObject({ ok: true, junctions: [{ x: 4350, z: 4600 }] });
    tool.click({ x: 4350, z: 4750 });
    await settle();
    tick();
    const log = mirror.state?.log ?? [];
    expect(log.map((e) => [e.type, e.playerId])).toEqual([
      ["BuildRoad", "p1"],
      ["BuildRoad", "p1"],
    ]);
    // Four segments now meet at the crossing.
    const net = mirror.state?.roads;
    if (!net) throw new Error("no snapshot");
    const at = [...net.nodeX.keys()].filter((i) => net.nodeX[i] === 4350 && net.nodeZ[i] === 4600);
    expect(at).toHaveLength(1);
    let meeting = 0;
    for (let s = 0; s < net.segFlags.length; s++) {
      if ((net.segFlags[s] ?? 0) & 1 && (net.segA[s] === at[0] || net.segB[s] === at[0])) meeting++;
    }
    expect(meeting).toBe(4);
  });

  it("keeps the start and shows the reason when the preview refuses the click", () => {
    const { tool, sent, state } = setup();
    tool.toggle();
    tool.click({ x: 4400, z: 4700 });
    tool.click(waterPoint());
    expect(sent).toEqual([]);
    expect(state().roadStart).toEqual({ x: 4400, z: 4700 });
    expect(state().roadNote).toMatch(/water/);
  });

  it("removes the preview and shows the reason when the sim refuses", async () => {
    let answer: (r: CommandResult) => void = () => undefined;
    const { tool, state } = setup(() => new Promise((r) => (answer = r)));
    tool.toggle();
    tool.click({ x: 4200, z: 4600 });
    tool.click({ x: 4500, z: 4600 });
    // In flight for as long as the answer takes, as from a server.
    expect(state().roadPending).toHaveLength(1);
    answer({ ok: false, reason: "A road already joins these two points" });
    await Promise.resolve();
    expect(state().roadPending).toEqual([]);
    expect(state().roadNote).toBe("A road already joins these two points");
  });

  it("cancels with Escape or a right-click, and Escape with nothing drawn leaves the tool", () => {
    const { tool, state } = setup();
    expect(tool.escape()).toBe(false);
    tool.toggle();
    tool.click({ x: 4200, z: 4600 });
    tool.cancel();
    expect(state()).toMatchObject({ tool: "road", roadStart: null });
    tool.click({ x: 4200, z: 4600 });
    expect(tool.escape()).toBe(true);
    expect(state()).toMatchObject({ tool: "road", roadStart: null });
    expect(tool.escape()).toBe(true);
    expect(state().tool).toBeNull();
    // Off, a click does nothing.
    tool.click({ x: 4200, z: 4600 });
    expect(state().roadStart).toBeNull();
  });

  it("sends points on the build grid", () => {
    const { tool, sent } = setup();
    tool.toggle();
    tool.click({ x: 4200.0000038, z: 4599.97 });
    tool.click({ x: 4480.06, z: 4600.0000012 });
    expect(sent).toEqual([{ from: { x: 4200, z: 4600 }, to: { x: 4480, z: 4600 }, type: "street" }]);
  });

  it("ignores clicks on the sky", () => {
    const { tool, state } = setup();
    tool.toggle();
    tool.click(null);
    expect(state().roadStart).toBeNull();
  });
});

describe("preview geometry", () => {
  it("lays a strip as wide as the road type on the ground, with a marker per junction", () => {
    const width = ROAD_TYPES.find((t) => t.id === "avenue")?.width ?? 0;
    const shape = { ax: 4200, az: 4600, bx: 4280, bz: 4600, control: null, width, look: "ok" as const, junctions: [{ x: 4240, z: 4600 }], bridges: [] };
    const arrays = buildPreviewGeometry(terrain, [shape]);
    const zs: number[] = [];
    for (let i = 0; i < arrays.positions.length; i += 3) {
      const x = arrays.positions[i] ?? 0;
      const y = arrays.positions[i + 1] ?? 0;
      const z = arrays.positions[i + 2] ?? 0;
      expect(y).toBeGreaterThan(heightAt(terrain, x, z));
      zs.push(z);
    }
    expect(Math.min(...zs)).toBeLessThanOrEqual(4600 - width / 2);
    expect(Math.max(...zs)).toBeGreaterThanOrEqual(4600 + width / 2);
    // 80 m in 8 m steps is 11 cross-sections, 10 quads; the marker is a 20-sided fan.
    expect(arrays.indices.length).toBe(10 * 6 + 20 * 3);
    expect(previewKey([shape])).not.toBe(previewKey([{ ...shape, look: "refused" }]));
  });
});

/** The live road segments of the mirror's network. */
function liveSegments(net: { segFlags: ArrayLike<number> }): number[] {
  const out: number[] = [];
  for (let s = 0; s < net.segFlags.length; s++) if ((net.segFlags[s] ?? 0) & 1) out.push(s);
  return out;
}

const FINE = { metresPerPixel: 0.25, free: false };

describe("curved mode (M1-10)", () => {
  it("takes three clicks: the start, a point that sets the direction, the end", async () => {
    const { mirror, tool, tick, settle, sent, state } = setup();
    tool.pickMode("curved");
    expect(state()).toMatchObject({ tool: "road", roadMode: "curved" });
    tool.click({ x: 4200, z: 4700 });
    // No curve until the direction is set.
    expect(tool.preview({ x: 4400, z: 4700 })).toBeNull();
    tool.click({ x: 4300, z: 4600 });
    expect(state().roadControl).toEqual({ x: 4300, z: 4600 });
    expect(sent).toEqual([]);
    const preview = tool.preview({ x: 4400, z: 4700 });
    if (!preview) throw new Error("no preview");
    expect(preview).toMatchObject({ ok: true, control: { x: 4300, z: 4600 } });
    // Length and cost follow the curve, not the chord.
    expect(preview.length).toBeGreaterThan(200 + 20);
    expect(preview.cost).toBe(Math.round(preview.length * preview.type.buildCostPerMetre));
    tool.click({ x: 4400, z: 4700 });
    expect(sent).toEqual([{ from: { x: 4200, z: 4700 }, to: { x: 4400, z: 4700 }, type: "street", control: { x: 4300, z: 4600 } }]);
    expect(state()).toMatchObject({ roadStart: null, roadControl: null });
    await settle();
    tick();
    const net = mirror.state?.roads;
    if (!net) throw new Error("no snapshot");
    const [seg] = liveSegments(net);
    if (seg === undefined) throw new Error("no road");
    expect([net.segCX[seg], net.segCZ[seg]]).toEqual([4300, 4600]);
    expect(net.segLength[seg]).toBeCloseTo(preview.length, 9);
  });

  it("shows a curve that is too tight as refused, with the radius in the reason, and sends nothing", () => {
    const { tool, sent, state } = setup();
    tool.pickType("avenue");
    tool.pickMode("curved");
    tool.click({ x: 4200, z: 4700 });
    tool.click({ x: 4230, z: 4600 });
    const preview = tool.preview({ x: 4260, z: 4700 });
    expect(preview).toMatchObject({ ok: false, cost: 0 });
    expect(preview?.reason).toMatch(/too tight: a \d+ m radius/);
    expect(preview?.control).toEqual({ x: 4230, z: 4600 });
    // A refused curve is still measured along the curve.
    expect(preview?.length ?? 0).toBeGreaterThan(60);
    tool.click({ x: 4260, z: 4700 });
    expect(sent).toEqual([]);
    expect(state().roadNote).toMatch(/too tight/);
    expect(state().roadControl).toEqual({ x: 4230, z: 4600 });
  });

  it("leaves the end of a road in line with it, so the join has no kink", async () => {
    const { mirror, tool, tick, settle, state } = setup();
    // A street ending at (4300, 4700), arriving from the west on a curve.
    tool.pickMode("curved");
    tool.click({ x: 4150, z: 4760 });
    tool.click({ x: 4230, z: 4680 });
    tool.click({ x: 4300, z: 4700 });
    await settle();
    tick();
    // A curve from that end: the direction click is held on the line the street carries on along.
    tool.click({ x: 4300, z: 4700 });
    const snap = tool.snap({ x: 4360, z: 4650 }, FINE);
    expect(snap?.kind).toBe("tangent");
    if (!snap?.ray) throw new Error("no ray");
    // The street's tangent at its end points from its control point to the end.
    const tx = 4300 - 4230;
    const tz = 4700 - 4680;
    const tl = Math.hypot(tx, tz);
    expect(snap.ray.dx).toBeCloseTo(tx / tl, 12);
    expect(snap.ray.dz).toBeCloseTo(tz / tl, 12);
    tool.click(snap);
    const control = state().roadControl;
    if (!control) throw new Error("no control point");
    tool.click({ x: 4420, z: 4560 });
    await settle();
    tick();
    const net = mirror.state?.roads;
    if (!net) throw new Error("no snapshot");
    const segs = liveSegments(net);
    expect(segs).toHaveLength(2);
    const [first, second] = segs as [number, number];
    const node = net.segB[first];
    expect(net.segA[second]).toBe(node);
    // The angle between the two tangents at the shared node.
    const nx = net.nodeX[node ?? 0] ?? 0;
    const nz = net.nodeZ[node ?? 0] ?? 0;
    const inX = nx - (net.segCX[first] ?? 0);
    const inZ = nz - (net.segCZ[first] ?? 0);
    const outX = (net.segCX[second] ?? 0) - nx;
    const outZ = (net.segCZ[second] ?? 0) - nz;
    const cos = (inX * outX + inZ * outZ) / (Math.hypot(inX, inZ) * Math.hypot(outX, outZ));
    const kinkDegrees = (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
    expect(kinkDegrees).toBeLessThan(0.2);
  });

  it("lets the direction go free with the free-hand key, and off a junction", async () => {
    const { tool, tick, settle } = setup();
    tool.toggle();
    tool.click({ x: 4200, z: 4700 });
    tool.click({ x: 4300, z: 4700 });
    await settle();
    tick();
    tool.pickMode("curved");
    tool.click({ x: 4300, z: 4700 });
    expect(tool.snap({ x: 4360, z: 4650 }, FINE)?.kind).toBe("tangent");
    expect(tool.snap({ x: 4360, z: 4650 }, { ...FINE, free: true })?.kind).not.toBe("tangent");
    // From the middle of the street, which is not an end, the direction is free.
    tool.escape();
    tool.click({ x: 4250, z: 4700 });
    expect(tool.snap({ x: 4290, z: 4650 }, FINE)?.kind).not.toBe("tangent");
  });
});

describe("continuous mode (M1-10)", () => {
  it("draws a three-segment road, one BuildRoad and one log entry per segment, until Escape", async () => {
    const { mirror, tool, tick, settle, sent, state } = setup();
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4600 });
    tool.click({ x: 4300, z: 4600 });
    // The next segment starts where this one ended.
    expect(state().roadStart).toEqual({ x: 4300, z: 4600 });
    // Clicked before the first is built, the second waits for it.
    tool.click({ x: 4300, z: 4700 });
    expect(state().roadPending.map((p) => p.status)).toEqual(["sending", "queued"]);
    expect(sent).toHaveLength(1);
    await settle();
    tick();
    await settle();
    expect(sent).toHaveLength(2);
    tick();
    tool.click({ x: 4400, z: 4700 });
    await settle();
    tick();
    await settle();
    expect(state().roadStart).toEqual({ x: 4400, z: 4700 });
    expect(tool.escape()).toBe(true);
    expect(state()).toMatchObject({ tool: "road", roadStart: null, roadChain: 0 });
    expect(sent).toEqual([
      { from: { x: 4200, z: 4600 }, to: { x: 4300, z: 4600 }, type: "street" },
      { from: { x: 4300, z: 4600 }, to: { x: 4300, z: 4700 }, type: "street" },
      { from: { x: 4300, z: 4700 }, to: { x: 4400, z: 4700 }, type: "street" },
    ]);
    expect(mirror.state?.log.map((e) => e.type)).toEqual(["BuildRoad", "BuildRoad", "BuildRoad"]);
    const net = mirror.state?.roads;
    if (!net) throw new Error("no snapshot");
    // Joined end to end: four nodes, three segments.
    expect(liveSegments(net)).toHaveLength(3);
    expect(net.nodeFlags.filter((f) => f & 1)).toHaveLength(4);
    expect(state().roadPending).toEqual([]);
  });

  it("ends on a double click and keeps every segment clicked", async () => {
    const { mirror, tool, tick, settle, state } = setup();
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4600 });
    tool.click({ x: 4300, z: 4600 });
    // A double click's two clicks land on the end just clicked. The second ends the road, with no note.
    // Length snap puts it a cell from the end, still too short to be a road.
    tool.click({ x: 4308, z: 4600 });
    expect(state()).toMatchObject({ roadStart: null, roadNote: null });
    // The double click event after it changes nothing.
    tool.finish();
    expect(state()).toMatchObject({ roadStart: null, roadNote: null });
    await settle();
    tick();
    expect(mirror.state?.log).toHaveLength(1);
  });

  it("stops at a segment the sim would refuse and keeps the ones already built", async () => {
    const { mirror, tool, tick, settle, sent, state } = setup();
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4600 });
    tool.click({ x: 4300, z: 4600 });
    // Doubling back at 10 degrees, clicked before the first segment is built,
    // so only the check after it is built can refuse it. The next one goes too.
    tool.click({ x: 4200, z: 4618 });
    tool.click({ x: 4200, z: 4700 });
    expect(state().roadPending.map((p) => p.status)).toEqual(["sending", "queued", "queued"]);
    await settle();
    tick();
    await settle();
    expect(sent).toHaveLength(1);
    expect(state().roadPending).toEqual([]);
    expect(state().roadNote).toMatch(/too sharp/);
    expect(state().roadStart).toBeNull();
    tick();
    expect(mirror.state?.log).toHaveLength(1);
    expect(liveSegments(mirror.state?.roads ?? { segFlags: [] })).toHaveLength(1);
  });

  it("stops at a click the preview refuses, keeping the segments built", async () => {
    const { mirror, tool, tick, settle, sent, state } = setup();
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4600 });
    tool.click({ x: 4300, z: 4600 });
    await settle();
    tick();
    tool.click({ x: 4200, z: 4618 });
    expect(sent).toHaveLength(1);
    expect(state()).toMatchObject({ roadStart: null, roadChain: 0 });
    expect(state().roadNote).toMatch(/too sharp/);
    tick();
    expect(mirror.state?.log).toHaveLength(1);
  });

  it("stops when the sim itself refuses a segment", async () => {
    let calls = 0;
    const { tool, tick, settle, state, mirror } = setup((payload) => {
      calls++;
      return calls === 2 ? Promise.resolve({ ok: false, reason: "Refused by the sim" }) : mirror.sendCommandSettled("BuildRoad", payload);
    });
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4600 });
    tool.click({ x: 4300, z: 4600 });
    await settle();
    tick();
    tool.click({ x: 4300, z: 4700 });
    await settle();
    expect(state()).toMatchObject({ roadStart: null, roadNote: "Refused by the sim", roadPending: [] });
    tick();
    expect(mirror.state?.log).toHaveLength(1);
  });
});

describe("another player's road in the same tick (issue 94)", () => {
  it("stops a continuous road at a segment dropped at the step, and says why", async () => {
    const { mirror, tool, tick, settle, sent, join, state } = setup();
    const other = join("p2");
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4600 });
    // The other player's street lands first, in the same tick, where this player's first segment goes.
    void other.sendCommand("BuildRoad", { from: { x: 4200, z: 4600 }, to: { x: 4300, z: 4600 }, type: "street" });
    tool.click({ x: 4300, z: 4600 });
    tool.click({ x: 4300, z: 4700 });
    await settle();
    // Both were valid when they arrived, so the sim queued this player's segment.
    expect(state().roadPending.map((p) => p.status)).toEqual(["sending", "queued"]);
    tick();
    await settle();
    // Dropped at the step: its preview goes with the reason, and the road ends there.
    expect(state().roadPending).toEqual([]);
    const net = mirror.state?.roads;
    if (!net) throw new Error("no snapshot");
    // The reason is the sim's: the one the preview gives now the other street is there.
    expect(state().roadNote).toBe(previewRoad(net, terrain, { x: 4200, z: 4600 }, { x: 4300, z: 4600 }, "street").reason);
    expect(state().roadNote).not.toBeNull();
    expect(state().roadStart).toBeNull();
    // The segment queued after it was never sent, so nothing carries on from a segment that is not there.
    expect(sent).toHaveLength(1);
    tick();
    expect(mirror.state?.log.map((e) => e.playerId)).toEqual(["p2"]);
  });
});

describe("an undo in the same step as a continuous road's segment", () => {
  it("stops the road rather than carry on from the segment the undo took away", async () => {
    const { mirror, tool, tick, settle, sent, state } = setup();
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4600 });
    tool.click({ x: 4300, z: 4600 });
    await settle();
    tick();
    await settle();
    tool.click({ x: 4300, z: 4700 });
    tool.click({ x: 4400, z: 4700 });
    // Ctrl+Z before the second segment is built: queued behind it, it takes it straight back.
    void mirror.sendCommand("Undo");
    await settle();
    tick();
    await settle();
    expect(sent).toHaveLength(2);
    expect(state().roadPending).toEqual([]);
    expect(state().roadNote).toBe(ROAD_GONE);
    expect(state().roadStart).toBeNull();
    expect(mirror.state?.log.map((e) => e.type)).toEqual(["BuildRoad", "BuildRoad", "Undo"]);
  });
});

describe("switching part way through a road", () => {
  it("keeps the start when the mode changes, and drops a curve's direction", async () => {
    const { tool, tick, settle, sent, state } = setup();
    tool.pickMode("curved");
    tool.click({ x: 4200, z: 4700 });
    tool.click({ x: 4300, z: 4600 });
    tool.pickMode("straight");
    expect(state()).toMatchObject({ roadMode: "straight", roadStart: { x: 4200, z: 4700 }, roadControl: null, roadChain: 0 });
    expect(tool.preview({ x: 4400, z: 4700 })).toMatchObject({ ok: true, control: null });
    // Back to curved: the start stays, the direction is asked for again.
    tool.pickMode("curved");
    expect(state()).toMatchObject({ roadStart: { x: 4200, z: 4700 }, roadControl: null });
    expect(tool.preview({ x: 4400, z: 4700 })).toBeNull();
    tool.pickMode("straight");
    tool.click({ x: 4400, z: 4700 });
    expect(sent).toEqual([{ from: { x: 4200, z: 4700 }, to: { x: 4400, z: 4700 }, type: "street" }]);
    expect(state().roadStart).toBeNull();
    await settle();
    tick();
    await settle();
    expect(state().roadPending).toEqual([]);
  });

  it("carries a straight start on into continuous mode, and continuous on into a single road", async () => {
    const { tool, tick, settle, sent, state } = setup();
    tool.pickMode("straight");
    tool.click({ x: 4200, z: 4700 });
    tool.pickMode("continuous");
    expect(state().roadChain).not.toBe(0);
    tool.click({ x: 4300, z: 4700 });
    tool.click({ x: 4400, z: 4700 });
    // The second segment waits for the first.
    expect(sent).toHaveLength(1);
    const chain = state().roadChain;
    tool.pickMode("curved");
    expect(state()).toMatchObject({ roadStart: { x: 4400, z: 4700 }, roadControl: null, roadChain: chain });
    tool.click({ x: 4500, z: 4650 });
    tool.click({ x: 4550, z: 4550 });
    // The curve waits behind the chain it starts from, and ends the road.
    expect(sent).toHaveLength(1);
    expect(state()).toMatchObject({ roadStart: null, roadChain: 0 });
    for (let i = 0; i < 3; i++) {
      await settle();
      tick();
      await settle();
    }
    expect(sent.map((p) => p.from)).toEqual([
      { x: 4200, z: 4700 },
      { x: 4300, z: 4700 },
      { x: 4400, z: 4700 },
    ]);
    expect(sent[2]?.control).toEqual({ x: 4500, z: 4650 });
    expect(state().roadPending).toEqual([]);
  });

  it("drops the road being drawn when the tool is left", () => {
    const { tool, sent, state } = setup();
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4700 });
    tool.toggle();
    expect(state()).toMatchObject({ tool: null, roadStart: null, roadChain: 0, roadPending: [] });
    tool.toggle();
    expect(state().roadStart).toBeNull();
    tool.pickMode("curved");
    expect(state().roadStart).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe("curved preview geometry", () => {
  it("follows the curve, with pieces that each turn at most the surface limit", () => {
    const width = 10;
    const shape = { ax: 4200, az: 4700, bx: 4400, bz: 4700, control: { x: 4300, z: 4600 }, width, look: "ok" as const, junctions: [], bridges: [] };
    const arrays = buildPreviewGeometry(terrain, [shape]);
    const sections = arrays.positions.length / 6;
    // The apex of the curve is at t = 0.5: (4300, 4650).
    let nearest = Infinity;
    for (let i = 0; i < arrays.positions.length; i += 6) {
      const x = ((arrays.positions[i] ?? 0) + (arrays.positions[i + 3] ?? 0)) / 2;
      const z = ((arrays.positions[i + 2] ?? 0) + (arrays.positions[i + 5] ?? 0)) / 2;
      nearest = Math.min(nearest, Math.hypot(x - 4300, z - 4650));
    }
    expect(nearest).toBeLessThan(0.01);
    expect(sections).toBeGreaterThan(20);
    expect(previewKey([shape])).not.toBe(previewKey([{ ...shape, control: { x: 4300, z: 4610 } }]));
  });
});

describe("the road tool's level", () => {
  it("is left out of the command on the ground, and named on any other level", () => {
    const from = { x: 4200, z: 4600 };
    const to = { x: 4400, z: 4600 };
    expect(INITIAL_ROAD_TOOL.roadLevel).toBe("ground");
    expect(roadPayload(from, to, "street", null, "ground")).toEqual({ from, to, type: "street" });
    expect(roadPayload(from, to, "street", null, "elevated2")).toEqual({ from, to, type: "street", level: "elevated2" });
  });

  it("previews a raised road over a ground one with no junction", () => {
    const state = createBareState(SEED);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4200, z: 4600 }, to: { x: 4600, z: 4600 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    const ground = previewRoad(state.roads, terrain, { x: 4400, z: 4500 }, { x: 4400, z: 4700 }, "street");
    expect(ground.junctions).toHaveLength(1);
    const raised = previewRoad(state.roads, terrain, { x: 4400, z: 4500 }, { x: 4400, z: 4700 }, "street", null, "elevated1");
    expect(raised).toMatchObject({ ok: true, junctions: [] });
  });
});

describe("the level keys (M5-08)", () => {
  it("step through tunnel, ground and the two elevated levels, and stop at either end", () => {
    expect(ROAD_LEVELS_ORDER).toEqual(["tunnel", "ground", "elevated1", "elevated2"]);
    expect(steppedLevel("ground", 1)).toBe("elevated1");
    expect(steppedLevel("elevated1", 1)).toBe("elevated2");
    expect(steppedLevel("elevated2", 1)).toBe("elevated2");
    expect(steppedLevel("ground", -1)).toBe("tunnel");
    expect(steppedLevel("tunnel", -1)).toBe("tunnel");
    expect(steppedLevel("elevated2", -1)).toBe("elevated1");
  });

  it("open the underground view going down into a tunnel and close it coming back up, and leave it alone otherwise", () => {
    expect(undergroundAfterStep("ground", "tunnel", false)).toBe(true);
    expect(undergroundAfterStep("tunnel", "ground", true)).toBe(false);
    // Held at the bottom, the view stays as the player left it.
    expect(undergroundAfterStep("tunnel", "tunnel", false)).toBe(false);
    for (const [from, to] of [
      ["ground", "elevated1"],
      ["elevated1", "elevated2"],
      ["elevated2", "elevated1"],
      ["elevated1", "ground"],
    ] as const) {
      expect(undergroundAfterStep(from, to, false)).toBe(false);
      expect(undergroundAfterStep(from, to, true)).toBe(true);
    }
  });

  it("turn the road tool on and set the level the next road starts at", async () => {
    const { tool, tick, settle, sent, state } = setup();
    tick();
    await settle();
    tool.stepLevel(1);
    expect(state()).toMatchObject({ tool: "road", roadLevel: "elevated1" });
    tool.click({ x: 4200, z: 4700 });
    expect(state().roadStartLevel).toBe("elevated1");
    tool.click({ x: 4400, z: 4700 });
    expect(sent).toEqual([{ from: { x: 4200, z: 4700 }, to: { x: 4400, z: 4700 }, type: "street", level: "elevated1" }]);
    // The level stays for the next road.
    expect(state().roadLevel).toBe("elevated1");
  });

  it("make a ramp of a road stepped up part way: the start at the level it was clicked at, the end at the level stepped to", async () => {
    const { tool, tick, settle, sent, state, mirror } = setup();
    tick();
    await settle();
    tool.toggle();
    tool.click({ x: 4200, z: 4700 });
    tool.stepLevel(1);
    expect(state()).toMatchObject({ roadStartLevel: "ground", roadLevel: "elevated1" });
    const preview = tool.preview({ x: 4400, z: 4700 });
    expect(preview).toMatchObject({ ok: true, level: LEVEL_GROUND, levelTo: LEVEL_ELEVATED_1 });
    const street = ROAD_TYPES.find((t) => t.id === "street");
    if (!street) throw new Error("no street");
    // The ramp starts where the road does and is as long as the street's slope limit needs.
    expect(preview?.ramp?.start).toEqual({ x: 4200, z: 4700 });
    expect(preview?.ramp?.length).toBeCloseTo(rampLength(LEVEL_GROUND, LEVEL_ELEVATED_1, street), 6);
    expect(preview?.pieces.map((p) => [p.levelA, p.levelB])).toEqual([
      [LEVEL_GROUND, LEVEL_ELEVATED_1],
      [LEVEL_ELEVATED_1, LEVEL_ELEVATED_1],
    ]);
    tool.click({ x: 4400, z: 4700 });
    expect(sent).toEqual([{ from: { x: 4200, z: 4700 }, to: { x: 4400, z: 4700 }, type: "street", toLevel: "elevated1" }]);
    tick();
    await settle();
    // Built as the preview showed: a ramp and an elevated stretch.
    const net = mirror.state?.roads;
    const levels: [number, number][] = [];
    if (net) for (let seg = 0; seg < net.segFlags.length; seg++) if ((net.segFlags[seg] ?? 0) & 1) levels.push([net.segLevelA[seg] ?? 0, net.segLevelB[seg] ?? 0]);
    expect(levels).toEqual([
      [LEVEL_GROUND, LEVEL_ELEVATED_1],
      [LEVEL_ELEVATED_1, LEVEL_ELEVATED_1],
    ]);
  });

  it("carry a continuous road on from the level its last segment ended at", async () => {
    const { tool, tick, settle, sent } = setup();
    tick();
    await settle();
    tool.pickMode("continuous");
    tool.click({ x: 4200, z: 4700 });
    tool.stepLevel(1);
    tool.click({ x: 4400, z: 4700 });
    tick();
    await settle();
    tool.stepLevel(-1);
    tool.click({ x: 4600, z: 4700 });
    tick();
    await settle();
    expect(sent).toEqual([
      { from: { x: 4200, z: 4700 }, to: { x: 4400, z: 4700 }, type: "street", toLevel: "elevated1" },
      { from: { x: 4400, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street", level: "elevated1", toLevel: "ground" },
    ]);
  });

  it("shows the sim's reason for a ramp too short", async () => {
    const { tool, tick, settle, sent, state } = setup();
    tick();
    await settle();
    tool.toggle();
    tool.click({ x: 4200, z: 4700 });
    tool.stepLevel(-1);
    tool.click({ x: 4230, z: 4700 });
    expect(sent).toEqual([]);
    expect(state().roadNote).toMatch(/^Too short for its ramp: a street needs at least \d+ m to go from the ground to a tunnel/);
  });

  it("draft a ramp into a plan with both ends' levels", async () => {
    const { mirror, tick, settle } = setup();
    tick();
    await settle();
    let state: RoadToolState = { ...INITIAL_ROAD_TOOL };
    const drafted: PlanItemInput[][] = [];
    const tool = new RoadToolController({
      get: () => state,
      set: (patch) => {
        state = { ...state, ...patch };
      },
      world: () => (mirror.state ? { net: mirror.state.roads, terrain } : null),
      send: () => Promise.reject(new Error("built with the Plan switch on")),
      plan: {
        planning: () => true,
        draft: (items) => {
          drafted.push(items);
          return Promise.resolve({ ok: true });
        },
      },
    });
    tool.stepLevel(-1);
    tool.click({ x: 4200, z: 4700 });
    tool.click({ x: 4400, z: 4700 });
    expect(drafted).toEqual([[{ kind: "road", from: { x: 4200, z: 4700 }, to: { x: 4400, z: 4700 }, type: "street", levels: ["tunnel", "tunnel"] }]]);
  });

  it("draws a ramp's preview from planRoad's profile, with marks where it starts and lands, and a tunnel buried", () => {
    const net = createBareState(SEED).roads;
    const ramp = previewRoad(net, terrain, { x: 4200, z: 4700 }, { x: 4400, z: 4700 }, "avenue", null, "ground", "elevated1");
    const [up, deck, ...rest] = previewShapes(ramp, "ok");
    expect(rest).toEqual([]);
    expect(up?.rampMarks).toBe(true);
    expect(up?.pillars).toBe(true);
    expect(up?.profile?.length).toBe(ramp.ramp?.profile.length);
    expect(up?.profile?.at(-1)?.height).toBeCloseTo(heightAt(terrain, up?.bx ?? 0, up?.bz ?? 0) + ROAD_LEVELS.elevated1, 6);
    expect(deck).toMatchObject({ raise: { a: ROAD_LEVELS.elevated1, b: ROAD_LEVELS.elevated1 }, pillars: true });
    expect(deck?.rampMarks).toBeUndefined();

    const tunnel = previewRoad(net, terrain, { x: 4200, z: 4700 }, { x: 4400, z: 4700 }, "street", null, "tunnel");
    expect(tunnel.ok).toBe(true);
    expect(previewShapes(tunnel, "ok")).toEqual([expect.objectContaining({ raise: { a: ROAD_LEVELS.tunnel, b: ROAD_LEVELS.tunnel }, buried: true })]);
    // A road on the ground is one strip, as before.
    const ground = previewRoad(net, terrain, { x: 4200, z: 4700 }, { x: 4400, z: 4700 }, "street");
    expect(previewShapes(ground, "ok")).toEqual([{ ax: 4200, az: 4700, bx: 4400, bz: 4700, control: null, width: ground.type.width, look: "ok", junctions: [], bridges: [], lanes: [0] }]);
    expect(ramp.level).toBe(LEVEL_GROUND);
    expect(tunnel.levelTo).toBe(LEVEL_TUNNEL);
  });
});

describe("a custom type in the road tool (M5.6-07)", () => {
  it("previews a road of the city's own type at its width, with a line between each two lanes", () => {
    const state = createBareState(SEED);
    const slots = ["sidewalk", "parking", "lane-backward", "lane-forward", "lane-forward", "sidewalk"];
    expect(submit(state, { seq: 1, playerId: "p1", type: "CreateRoadType", payload: { name: "Wide one side", class: "medium", slots } })).toEqual({ ok: true });
    step(state);
    const id = "custom:1";
    const p = previewRoad(state.roads, terrain, { x: 4200, z: 4700 }, { x: 4400, z: 4700 }, id);
    expect(p.ok).toBe(true);
    expect(p.type).toMatchObject({ id, name: "Wide one side", width: 18, lanes: 3 });
    // Slots run left to right looking along the road, 3 m each: the lines sit 9 m and 12 m from the left kerb, on the centre line and 3 m right of it.
    expect(laneLines(p.type)).toEqual([0, -3]);
    const [shape, ...rest] = previewShapes(p, "ok");
    expect(rest).toEqual([]);
    expect(shape).toMatchObject({ width: 18, lanes: [0, -3] });
    // The lines add to the strip's mesh.
    const without = buildPreviewGeometry(terrain, [{ ...(shape as PreviewShape), lanes: [] }]);
    const lined = buildPreviewGeometry(terrain, [shape as PreviewShape]);
    expect(lined.indices.length).toBeGreaterThan(without.indices.length);
    expect(previewKey([shape as PreviewShape])).not.toBe(previewKey([{ ...(shape as PreviewShape), lanes: [] }]));
    expect(laneLines(ROAD_TYPES.find((t) => t.id === "street") as (typeof ROAD_TYPES)[number])).toEqual([0]);
  });

  it("goes back to streets when the custom type picked is deleted", () => {
    const state = createBareState(SEED);
    expect(submit(state, { seq: 1, playerId: "p1", type: "CreateRoadType", payload: { name: "Mine", class: "small", slots: ["sidewalk", "lane-backward", "lane-forward", "sidewalk"] } })).toEqual({ ok: true });
    step(state);
    let ui: RoadToolState = { ...INITIAL_ROAD_TOOL };
    const tool = new RoadToolController({ get: () => ui, set: (patch) => (ui = { ...ui, ...patch }), world: () => ({ net: state.roads, terrain }), send: () => Promise.resolve({ ok: true }) });
    tool.pickType("custom:1");
    expect(ui.roadType).toBe("custom:1");
    tool.dropLockedType();
    expect(ui.roadType).toBe("custom:1");
    expect(submit(state, { seq: 2, playerId: "p1", type: "DeleteRoadType", payload: { type: "custom:1" } })).toEqual({ ok: true });
    step(state);
    tool.dropLockedType();
    expect(ui.roadType).toBe("street");
  });
});

describe("a refused ramp's preview (M5-08)", () => {
  it("climbs over the length the slope limit needs and runs on at the end's level, as the sim would place it", () => {
    const state = createBareState(SEED);
    expect(submit(state, { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4220, z: 4600 }, to: { x: 4220, z: 4800 }, type: "street" } })).toEqual({ ok: true });
    step(state);
    // The ramp is still low where it passes over the street, so the sim refuses it for clearance.
    const p = previewRoad(state.roads, terrain, { x: 4200, z: 4700 }, { x: 4400, z: 4700 }, "street", null, "ground", "elevated1");
    expect(p.ok).toBe(false);
    const street = ROAD_TYPES.find((t) => t.id === "street");
    if (!street) throw new Error("no street");
    const need = rampLength(LEVEL_GROUND, LEVEL_ELEVATED_1, street);
    expect(p.pieces.map((q) => [q.levelA, q.levelB])).toEqual([
      [LEVEL_GROUND, LEVEL_ELEVATED_1],
      [LEVEL_ELEVATED_1, LEVEL_ELEVATED_1],
    ]);
    expect(p.pieces[0]?.to.x).toBeCloseTo(4200 + need, 6);
    // A curved one lands where its measured length reaches the ramp's.
    const curved = previewRoad(state.roads, terrain, { x: 4200, z: 4700 }, { x: 4400, z: 4700 }, "street", { x: 4300, z: 4650 }, "ground", "elevated1");
    expect(curved.ok).toBe(false);
    const first = curved.pieces[0];
    if (!first?.control) throw new Error("no curved ramp piece");
    expect(curveLength(first.from.x, first.from.z, first.control.x, first.control.z, first.to.x, first.to.z)).toBeCloseTo(need, 3);
  });
});

describe("level preview geometry (M5-08)", () => {
  const base = { ax: 4200, az: 4700, bx: 4400, bz: 4700, control: null, width: 10, look: "ok" as const, junctions: [], bridges: [] };
  /** Vertices of the arrays at least `above` metres over the ground under them. */
  const over = (a: { positions: Float32Array }, above: number): number => {
    let n = 0;
    for (let i = 0; i < a.positions.length; i += 3) {
      const x = a.positions[i] ?? 0;
      const z = a.positions[i + 2] ?? 0;
      if ((a.positions[i + 1] ?? 0) - heightAt(terrain, x, z) >= above) n++;
    }
    return n;
  };

  it("stands a raised road on pillars that reach the ground", () => {
    const deck = buildPreviewGeometry(terrain, [{ ...base, raise: { a: 7.5, b: 7.5 } }]);
    const pillared = buildPreviewGeometry(terrain, [{ ...base, raise: { a: 7.5, b: 7.5 }, pillars: true }]);
    expect(over(deck, 7)).toBe(deck.positions.length / 3);
    // Each pillar is two upright quads, four vertices each, half at the ground.
    const added = pillared.positions.length / 3 - deck.positions.length / 3;
    expect(added).toBeGreaterThan(0);
    expect(added % 8).toBe(0);
    let atGround = 0;
    // The pillars come first, so the deck is drawn over them.
    for (let i = 0; i < added * 3; i += 3) {
      const x = pillared.positions[i] ?? 0;
      const z = pillared.positions[i + 2] ?? 0;
      if (Math.abs((pillared.positions[i + 1] ?? 0) - heightAt(terrain, x, z)) < 1) atGround++;
    }
    expect(atGround).toBe(added / 2);
  });

  it("draws a tunnel as dashes below the ground, and a mouth where a ramp down to it meets the ground", () => {
    const tunnel = buildPreviewGeometry(terrain, [{ ...base, raise: { a: -10, b: -10 }, buried: true }]);
    const filled = buildPreviewGeometry(terrain, [{ ...base, raise: { a: -10, b: -10 } }]);
    // Dashes, not a filled strip: none of it is over the ground, and it is broken into pieces of four vertices.
    expect(over(tunnel, -9)).toBe(0);
    expect(tunnel.positions.length / 3 % 4).toBe(0);
    expect(tunnel.positions.length).not.toBe(filled.positions.length);
    // A ramp from the ground down to it: open at the top, a mouth where it goes under, which stands above the ground.
    const down = buildPreviewGeometry(terrain, [{ ...base, raise: { a: 0, b: -10 }, buried: true }]);
    expect(over(down, 3)).toBeGreaterThan(0);
    expect(over(tunnel, 3)).toBe(0);
  });

  it("follows a ramp's profile and marks where it starts and lands", () => {
    const g = (x: number) => heightAt(terrain, x, 4700);
    const profile = [
      { s: 0, height: g(4200) },
      { s: 100, height: g(4300) + 3.75 },
      { s: 200, height: g(4400) + 7.5 },
    ];
    const plain = buildPreviewGeometry(terrain, [{ ...base, profile }]);
    const marked = buildPreviewGeometry(terrain, [{ ...base, profile, rampMarks: true }]);
    expect(marked.positions.length - plain.positions.length).toBe(2 * 4 * 3);
    // The last cross-section of the strip sits on the profile's end, with the preview's lift, its edges following the ground across.
    const n = plain.positions.length;
    const centre = ((plain.positions[n - 5] ?? 0) + (plain.positions[n - 2] ?? 0)) / 2;
    expect(centre).toBeCloseTo(g(4400) + 7.5 + 0.6, 1);
  });
});

describe("the Auto level (#967)", () => {
  // Seed 2026 has a hill from (3000, 4800) to (3000, 5100), too steep to drive over, and a valley from (1700, 2500) to (2000, 2500).
  const net = createBareState(SEED).roads;

  it("sends one Auto level for a road finished on Auto, and the ground for one only started on it", () => {
    expect(roadPayload({ x: 0, z: 0 }, { x: 100, z: 0 }, "street", null, "auto")).toEqual({ from: { x: 0, z: 0 }, to: { x: 100, z: 0 }, type: "street", level: "auto" });
    expect(roadPayload({ x: 0, z: 0 }, { x: 100, z: 0 }, "street", null, "ground", "auto").level).toBe("auto");
    const startedOnAuto = roadPayload({ x: 0, z: 0 }, { x: 100, z: 0 }, "street", null, "auto", "elevated1");
    expect(startedOnAuto.level).not.toBe("auto");
    expect(startedOnAuto.toLevel).toBe("elevated1");
  });

  it("refuses Auto in the preview with Parallel, with the Plan switch, or after a start off the ground", () => {
    const base = { roadLevel: "auto", roadStartLevel: "ground", roadPair: false, roadMode: "straight" } as const;
    expect(autoRefusal(base, false)).toBeNull();
    expect(autoRefusal({ ...base, roadStartLevel: "auto" }, false)).toBeNull();
    expect(autoRefusal({ ...base, roadLevel: "ground" }, true)).toBeNull();
    expect(autoRefusal(base, true)).toMatch(/plan/i);
    expect(autoRefusal({ ...base, roadPair: true }, false)).toMatch(/Parallel/);
    expect(autoRefusal({ ...base, roadStartLevel: "elevated1" }, false)).toMatch(/starts on the ground/);
  });

  it("previews a tunnel through the hill, dashed under the ground along its line", () => {
    const p = previewRoad(net, terrain, { x: 3000, z: 4800 }, { x: 3000, z: 5100 }, "street", null, "auto");
    expect(p.ok).toBe(true);
    expect(p.tunnelLength).toBeGreaterThan(250);
    const tunnel = p.pieces.find((piece) => piece.levelA === LEVEL_BORE);
    expect(tunnel?.line).toBeDefined();
    const shapes = previewShapes(p, "ok");
    expect(shapes.some((s) => s.buried === true && s.profile !== undefined)).toBe(true);
    expect(buildPreviewGeometry(terrain, shapes).positions.length).toBeGreaterThan(0);
  });

  it("previews a bridge over the valley on pillars, marked as a bridge", () => {
    const p = previewRoad(net, terrain, { x: 1700, z: 2500 }, { x: 2000, z: 2500 }, "street", null, "auto");
    expect(p.ok).toBe(true);
    expect(p.bridgeLength).toBeGreaterThan(250);
    expect(p.bridges.length).toBe(1);
    const shapes = previewShapes(p, "ok");
    expect(shapes.some((s) => s.pillars === true && s.profile !== undefined && s.bridges.length === 1)).toBe(true);
  });
});
