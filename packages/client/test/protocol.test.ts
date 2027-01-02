// Drives the full client-to-sim protocol with an in-memory transport and a
// fake clock: the same SimHost the worker runs, with no worker.
import { describe, expect, it } from "vitest";
import {
  planName,
  planPlayer,
  previewPlan,
  CHUNKS_PER_SIDE,
  CHUNK_SIZE,
  CHARGE_ZONES,
  ECONOMY,
  loansOf,
  ECONOMY_SLIDERS,
  LINE,
  MILESTONES,
  LOG_LIVE_LIMIT,
  MAX_PENDING_COMMANDS,
  PROTOCOL_VERSION,
  ROUTING_BALANCE,
  SCALE_TREASURY,
  createBareState,
  roadTypeById,
  fundCity,
  createState,
  STAT_TOTALS,
  TIME_BALANCE,
  createStats,
  encodeStatsDelta,
  createDemand,
  sampleCount,
  deserialize,
  serialize,
  hashMirrored,
  hashState,
  nextFloat,
  nextInt,
  replay,
  seedRng,
  type FromSimMessage,
  type SimState,
  segmentEnds,
  segmentTypeId,
  type PlanItemInput,
} from "@city-council/sim";
import { MAX_CATCH_UP_STEPS, MAX_DELTAS_OUT, PUMP_INTERVAL_MS, SimHost, typedArrayBuffers } from "../src/protocol/host";
import { SimMirror, type MirrorUpdate } from "../src/protocol/mirror";
import { memoryTransportPair, type ClientTransport } from "../src/protocol/transport";

function setup(seed = 7) {
  const { client, host: hostEnd } = memoryTransportPair();
  const received: FromSimMessage[] = [];
  client.onMessage((m) => received.push(m));
  let now = 0;
  const host = new SimHost(createBareState(seed), hostEnd, () => now);
  const mirror = new SimMirror(client, "p1");
  /** Advances real time in pump-sized steps, as the worker's timer would. */
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += PUMP_INTERVAL_MS) {
      now += PUMP_INTERVAL_MS;
      host.pump();
    }
  };
  const stall = (ms: number) => {
    now += ms;
    host.pump();
  };
  return { host, client, mirror, received, run, stall };
}

describe("SimMirror and SimHost over an in-memory transport", () => {
  it("gets a snapshot on connect", () => {
    const { mirror, received } = setup();
    expect(received.map((m) => m.type)).toEqual(["snapshot"]);
    expect(mirror.state?.tick).toBe(0);
    expect(mirror.state?.seed).toBe(7);
  });

  it("follows the tick through deltas, 10 ticks per real second at 1x", () => {
    const { mirror, run } = setup();
    run(1000);
    expect(mirror.state?.tick).toBe(10);
    run(2000);
    expect(mirror.state?.tick).toBe(30);
  });

  it("round-trips a NoOp to an ok commandResult and logs it with the player id", async () => {
    const { mirror, run, received } = setup();
    const result = mirror.sendCommand("NoOp");
    await expect(result).resolves.toEqual({ ok: true });
    expect(received.find((m) => m.type === "commandResult")).toMatchObject({
      v: PROTOCOL_VERSION,
      seq: 1,
      playerId: "p1",
      result: { ok: true },
    });
    run(100);
    expect(mirror.state?.log).toEqual([{ tick: 0, seq: 1, playerId: "p1", type: "NoOp", payload: {} }]);
  });

  it("returns the reason for a refused command", async () => {
    const { mirror } = setup();
    await expect(mirror.sendCommand("Nope")).resolves.toEqual({
      ok: false,
      reason: 'unknown command type "Nope"',
    });
  });

  it("stops the tick while paused and still applies the command that unpauses", async () => {
    const { mirror, run } = setup();
    run(500);
    await mirror.sendCommand("SetSpeed", { speed: 0 });
    run(100);
    const pausedAt = mirror.state?.tick;
    expect(mirror.state?.speed).toBe(0);
    run(2000);
    expect(mirror.state?.tick).toBe(pausedAt);
    await mirror.sendCommand("SetSpeed", { speed: 1 });
    run(1000);
    expect(mirror.state?.speed).toBe(1);
    expect(mirror.state?.tick).toBeGreaterThan(pausedAt ?? 0);
  });

  it("runs 2x and 4x at two and four times the 1x rate", async () => {
    const rates: number[] = [];
    for (const speed of [1, 2, 4] as const) {
      const { mirror, run } = setup();
      await mirror.sendCommand("SetSpeed", { speed });
      run(100); // apply it
      const from = mirror.state?.tick ?? 0;
      run(2000);
      rates.push(((mirror.state?.tick ?? 0) - from) / 2);
    }
    expect(rates).toEqual([10, 20, 40]);
  });

  it("catches up by at most a few steps after a stall", () => {
    const { mirror, run, stall } = setup();
    run(1000);
    stall(60_000);
    expect(mirror.state?.tick).toBe(10 + MAX_CATCH_UP_STEPS);
    // And carries on at the normal rate afterwards.
    run(1000);
    expect(mirror.state?.tick).toBe(20 + MAX_CATCH_UP_STEPS);
  });

  describe("a held clock (issue #224)", () => {
    it("steps nothing on its own, however much real time passes, and runs exactly the steps asked for", async () => {
      const { host, mirror, run, stall } = setup();
      run(500);
      host.hold();
      run(5000);
      stall(60_000);
      expect(mirror.state?.tick).toBe(5);
      await mirror.sendCommand("SetSpeed", { speed: 4 });
      host.advance(1);
      expect(mirror.state?.speed).toBe(4);
      expect(mirror.state?.tick).toBe(6);
      host.advance(200);
      expect(mirror.state?.tick).toBe(206);
    });

    it("applies queued commands only when it advances, and leaves the tick alone while paused", async () => {
      const { host, mirror, run } = setup();
      host.hold();
      const settled = mirror.sendCommandSettled("SetSpeed", { speed: 0 });
      run(1000);
      expect(mirror.state?.speed).toBe(1);
      host.advance(1);
      await expect(settled).resolves.toEqual({ ok: true });
      host.advance(50);
      expect(mirror.state?.tick).toBe(0);
    });

    it("lands on the same state as the clock for the same number of steps", async () => {
      const clocked = setup(11);
      const held = setup(11);
      held.host.hold();
      for (const { mirror } of [clocked, held]) await mirror.sendCommand("SetSpeed", { speed: 4 });
      clocked.run(10_000);
      const ticks = clocked.mirror.state?.tick ?? 0;
      expect(ticks).toBeGreaterThan(390);
      held.host.advance(ticks);
      expect(held.mirror.state?.tick).toBe(ticks);
      const [a, b] = [held.mirror.state, clocked.mirror.state];
      if (!a || !b) throw new Error("no state");
      expect(hashMirrored(a)).toBe(hashMirrored(b));
    });

    it("carries on from now when released, without catching up the held time", () => {
      const { host, mirror, run } = setup();
      host.hold();
      run(5000);
      host.release();
      run(1000);
      expect(mirror.state?.tick).toBe(10);
    });
  });

  it("sends deltas only when something changed, carrying only tick, speed, the generator, the cell count, the city centre, the statistics, the day's redevelopments and new log", async () => {
    const { mirror, run, received } = setup();
    await mirror.sendCommand("SetSpeed", { speed: 0 });
    run(100);
    const before = received.length;
    run(1000);
    expect(received.length).toBe(before);
    const delta = received.filter((m) => m.type === "delta").at(-1);
    // The first delta after the snapshot also carries the host's job reports and its job worker's status (M5-11).
    expect(delta && Object.keys(delta).sort()).toEqual(
      ["cellReads", "centre", "log", "logFrom", "logSpent", "rng", "seq", "speed", "stats", "steps", "tick", "demand", "redevelopedToday", "timings", "travelReadyAt", "type", "v", "jobReports", "jobWorker"].sort(),
    );
    // No month began since the last delta, so it carries no sample.
    expect(delta?.type === "delta" && delta.stats.samples.length).toBe(0);
  });

  it("reports per-system timings from the host", () => {
    const { mirror, run } = setup();
    run(100);
    expect(mirror.stats.timings.map((t) => t.system)).toEqual(["buildings", "commands", "cells", "travel", "background jobs", "stats", "upkeep", "tax", "demand", "pops", "displaced", "arrivals", "turnover", "jobs", "satisfaction", "vacancy", "landValue", "redevelop", "grower", "progression", "budget"]);
    expect(mirror.stats.timings[0]?.ms).toBeGreaterThanOrEqual(0);
  });

  it("keeps the mirror equal to the host's state", async () => {
    const { mirror, run, received } = setup();
    for (let i = 0; i < 5; i++) {
      await mirror.sendCommand("NoOp");
      await mirror.sendCommand("SetSpeed", { speed: ([1, 2, 4] as const)[i % 3] });
      run(300);
    }
    const mirrored = hashMirrored(mirror.state);
    mirror.requestSnapshot();
    const snap = received.at(-1);
    expect(snap?.type).toBe("snapshot");
    expect(snap?.type === "snapshot" && hashMirrored(snap.state)).toBe(mirrored);
  });

  it("carries the bus stops in a delta when they change, and the mirror stays equal to the host (M6-03)", async () => {
    const { mirror, run, received } = setup(2026);
    await mirror.sendCommand("BuildRoad", { from: { x: 4100, z: 4700 }, to: { x: 4700, z: 4700 }, type: "street" });
    run(300);
    await expect(mirror.sendCommand("PlaceStop", { x: 4400, z: 4705 })).resolves.toEqual({ ok: true });
    run(300);
    const withStops = received.filter((m) => m.type === "delta" && m.stops !== undefined);
    expect(withStops).toHaveLength(1);
    expect(mirror.state?.stops.seg.length).toBe(1);
    expect(mirror.state?.stops.z[0]).toBe(4700);
    const mirrored = hashMirrored(mirror.state);
    mirror.requestSnapshot();
    const snap = received.at(-1);
    expect(snap?.type === "snapshot" && hashMirrored(snap.state)).toBe(mirrored);
  });

  it("carries a bus line that changed in a delta, whole, and a deleted one by id, and the mirror stays equal to the host (M6-04)", async () => {
    const { mirror, run, received } = setup(2026);
    await mirror.sendCommand("BuildRoad", { from: { x: 4100, z: 4700 }, to: { x: 4700, z: 4700 }, type: "street" });
    run(300);
    await mirror.sendCommand("PlaceStop", { x: 4200, z: 4700 });
    await mirror.sendCommand("PlaceStop", { x: 4400, z: 4700 });
    await mirror.sendCommand("PlaceStop", { x: 4600, z: 4700 });
    run(300);
    await expect(mirror.sendCommand("CreateLine", { stops: [0, 1] })).resolves.toEqual({ ok: true });
    await expect(mirror.sendCommand("CreateLine", { stops: [1, 2], name: "Second" })).resolves.toEqual({ ok: true });
    run(300);
    await expect(mirror.sendCommand("SetLineStops", { line: 0, stops: [0, 1, 2] })).resolves.toEqual({ ok: true });
    run(300);
    const edit = received.filter((m) => m.type === "delta" && m.lines !== undefined).at(-1);
    // Only the line that changed comes, whole.
    expect(edit?.type === "delta" && edit.lines).toEqual({ rows: [expect.objectContaining({ id: 0, name: "Line 1", stops: [0, 1, 2] })], freed: [] });
    await expect(mirror.sendCommand("DeleteLine", { line: 1 })).resolves.toEqual({ ok: true });
    run(300);
    const gone = received.filter((m) => m.type === "delta" && m.lines !== undefined).at(-1);
    expect(gone?.type === "delta" && gone.lines).toEqual({ rows: [], freed: [1] });
    expect(mirror.state?.lines.names).toEqual(["Line 1"]);
    const mirrored = hashMirrored(mirror.state);
    mirror.requestSnapshot();
    const snap = received.at(-1);
    expect(snap?.type === "snapshot" && hashMirrored(snap.state)).toBe(mirrored);
  });

  it("keeps the mirror's statistics and their monthly history equal to the host's across month starts", async () => {
    const { mirror, run, received } = setup();
    await mirror.sendCommand("SetSpeed", { speed: 4 });
    // January and February at 4x: samples on 1 January, 1 February and 1 March.
    const ticks = (31 + 28) * TIME_BALANCE.ticksPerDay + 1;
    run((ticks * 100) / 4 + 1000);
    const state = mirror.state;
    if (!state) throw new Error("no state");
    expect(state.tick).toBeGreaterThanOrEqual(ticks);
    expect(sampleCount(state.stats)).toBe(3);
    const mirrored = hashMirrored(state);
    mirror.requestSnapshot();
    const snap = received.at(-1);
    expect(snap?.type === "snapshot" && hashMirrored(snap.state)).toBe(mirrored);
    expect(snap?.type === "snapshot" && snap.state.stats.history).toEqual(state.stats.history);
    // And the money: the treasury, the ledger and the history's money series (M4-02).
    expect(snap?.type === "snapshot" && snap.state.budget).toEqual(state.budget);
    expect(snap?.type === "snapshot" && snap.state.stats.money).toEqual(state.stats.money);
  });

  it("sends the treasury and the ledger in a delta when they change, and not otherwise", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    client.onMessage((m) => received.push(m));
    let now = 0;
    // A city with tax already taken in January, set as a save would hold it, so the close on 1 February changes the ledger.
    const state = createBareState(7);
    state.budget.month[LINE.taxResidential] = 500;
    state.budget.treasury += 500;
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const runUntil = (tick: number) => {
      while (host.tick < tick) {
        now += PUMP_INTERVAL_MS;
        host.pump();
      }
      now += PUMP_INTERVAL_MS;
      host.pump();
    };
    const deltas = () => received.filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    await mirror.sendCommand("SetSpeed", { speed: 4 });
    const day = TIME_BALANCE.ticksPerDay;
    // Through January nothing moves money, so no delta carries the budget.
    runUntil(31 * day - 50);
    expect(deltas().length).toBeGreaterThan(0);
    expect(deltas().filter((d) => d.budget !== undefined)).toHaveLength(0);
    // The close on 1 February changes it, and one delta carries it.
    runUntil(31 * day + 50);
    expect(deltas().filter((d) => d.budget !== undefined)).toHaveLength(1);
    expect(mirror.state?.budget.lastMonth[LINE.taxResidential]).toBe(500);
    expect(mirror.state?.budget.month[LINE.taxResidential]).toBe(0);
    expect(mirror.state?.budget.treasury).toBe(state.budget.treasury);
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
    // After it, nothing again.
    const seen = deltas().length;
    runUntil(33 * day);
    expect(deltas().length).toBeGreaterThan(seen);
    expect(deltas().slice(seen).every((d) => d.budget === undefined)).toBe(true);
  });

  it("sends a tax rate the player sets in the next delta, with the budget, and its bar's tax part from the next day (M4-07)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    client.onMessage((m) => received.push(m));
    let now = 0;
    const state = createBareState(7);
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const pump = () => {
      now += PUMP_INTERVAL_MS;
      host.pump();
    };
    pump();
    const before = received.length;
    const rate = ECONOMY.taxRates.commercial.max;
    await mirror.sendCommand("SetTaxRate", { zone: "commercial", rate });
    const commercial = ECONOMY_SLIDERS.indexOf("commercial");
    for (let i = 0; i < 50 && mirror.state?.budget.taxRates[commercial] !== rate; i++) pump();
    const deltas = received.slice(before).filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    expect(deltas.filter((d) => d.budget !== undefined)).toHaveLength(1);
    expect(mirror.state?.budget.taxRates[commercial]).toBe(rate);
    // The day after, the commercial bar's tax part pulls it down, on the mirror too.
    for (let i = 0; i < 500 && (mirror.state?.demand.commercial.parts["tax"] ?? 0) === 0; i++) pump();
    expect(mirror.state?.demand.commercial.parts["tax"]).toBeLessThan(0);
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
  });

  it("sends a development charge the player sets in the next delta, with the budget (M4-08)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    client.onMessage((m) => received.push(m));
    let now = 0;
    const state = createBareState(7);
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const pump = () => {
      now += PUMP_INTERVAL_MS;
      host.pump();
    };
    pump();
    const before = received.length;
    await mirror.sendCommand("SetDevelopmentCharge", { zone: "office", rate: ECONOMY.developmentCharges.office.max });
    const office = CHARGE_ZONES.indexOf("office");
    for (let i = 0; i < 50 && mirror.state?.budget.chargeRates[office] !== ECONOMY.developmentCharges.office.max; i++) pump();
    const deltas = received.slice(before).filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    expect(deltas.filter((d) => d.budget !== undefined)).toHaveLength(1);
    expect(mirror.state?.budget.chargeRates[office]).toBe(ECONOMY.developmentCharges.office.max);
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
  });

  it("sends a loan the player takes in the next delta, with the budget (M4-11)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    client.onMessage((m) => received.push(m));
    let now = 0;
    const state = createBareState(7);
    // Room to borrow, through the population the credit limit weighs.
    state.stats.totals["population"] = 5_000;
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const pump = () => {
      now += PUMP_INTERVAL_MS;
      host.pump();
    };
    pump();
    const before = received.length;
    const termMonths = ECONOMY.loans.offers[0]?.termMonths;
    await mirror.sendCommand("TakeLoan", { principal: 2_000_000, termMonths });
    for (let i = 0; i < 50 && mirror.state?.budget.loans.length === 0; i++) pump();
    const deltas = received.slice(before).filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    expect(deltas.filter((d) => d.budget !== undefined).length).toBeGreaterThanOrEqual(1);
    expect(mirror.state && loansOf(mirror.state.budget)).toEqual(loansOf(state.budget));
    expect(mirror.state && loansOf(mirror.state.budget)[0]).toMatchObject({ id: 0, principal: 2_000_000, balance: 2_000_000, termMonths });
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
  });

  it("sends the milestones reached in the next delta once one is reached, and only then (M4-12)", () => {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    client.onMessage((m) => received.push(m));
    let now = 0;
    const state = createBareState(7);
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const pump = () => {
      now += PUMP_INTERVAL_MS;
      host.pump();
    };
    for (let i = 0; i < 5; i++) pump();
    const deltas = () => received.filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    expect(deltas().every((d) => d.milestones === undefined)).toBe(true);
    const before = deltas().length;
    state.stats.highestPopulation = (MILESTONES[0]?.population ?? 0) + 1;
    for (let i = 0; i < 20 && mirror.state?.milestones.length !== 1; i++) pump();
    expect(mirror.state?.milestones.length).toBe(1);
    for (let i = 0; i < 10; i++) pump();
    expect(deltas().slice(before).filter((d) => d.milestones !== undefined)).toHaveLength(1);
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
  });

  it("sends the custom road type table in the next delta when a type is made or deleted, and only then (#817)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    client.onMessage((m) => received.push(m));
    let now = 0;
    const state = createBareState(7);
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const pump = () => {
      now += PUMP_INTERVAL_MS;
      host.pump();
    };
    for (let i = 0; i < 5; i++) pump();
    const deltas = () => received.filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    expect(deltas().every((d) => d.roadTypes === undefined)).toBe(true);
    const before = deltas().length;
    await mirror.sendCommand("CreateRoadType", { name: "Boulevard", class: "medium", slots: ["sidewalk", "parking", "lane-backward", "lane-forward", "parking", "sidewalk"] });
    for (let i = 0; i < 20 && mirror.state && !roadTypeById(mirror.state.roads, "custom:1"); i++) pump();
    expect(mirror.state && roadTypeById(mirror.state.roads, "custom:1")?.name).toBe("Boulevard");
    expect(mirror.state?.roads.types).toEqual(state.roads.types);
    // A copy: the host's own table stays with the sim.
    expect(mirror.state?.roads.types).not.toBe(state.roads.types);
    await mirror.sendCommand("BuildRoad", { from: { x: 100, z: 100 }, to: { x: 300, z: 100 }, type: "custom:1" });
    for (let i = 0; i < 10; i++) pump();
    expect(deltas().slice(before).filter((d) => d.roadTypes !== undefined)).toHaveLength(1);
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
    await mirror.sendCommand("CreateRoadType", { name: "Spare", class: "small", slots: ["sidewalk", "lane-backward", "lane-forward", "sidewalk"] });
    for (let i = 0; i < 20 && mirror.state && !roadTypeById(mirror.state.roads, "custom:2"); i++) pump();
    await mirror.sendCommand("DeleteRoadType", { type: "custom:2" });
    for (let i = 0; i < 20; i++) pump();
    expect(mirror.state && roadTypeById(mirror.state.roads, "custom:2")).toBeUndefined();
    expect(mirror.state?.roads.types).toEqual(state.roads.types);
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
  });

  it("sends the plans in the next delta when a plan command or an undo changes them, and only then (M5-01)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    client.onMessage((m) => received.push(m));
    let now = 0;
    const state = createBareState(7);
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const pump = () => {
      now += PUMP_INTERVAL_MS;
      host.pump();
    };
    for (let i = 0; i < 5; i++) pump();
    const deltas = () => received.filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    expect(deltas().every((d) => d.plans === undefined)).toBe(true);
    const before = deltas().length;
    await mirror.sendCommand("CreatePlan", { name: "Bypass" });
    await mirror.sendCommand("AddPlanItems", { plan: 0, items: [{ kind: "road", from: { x: 100, z: 100 }, to: { x: 300, z: 100 }, type: "avenue" }] });
    for (let i = 0; i < 20 && mirror.state?.plans.itemPlan.length !== 1; i++) pump();
    expect(mirror.state && planName(mirror.state.plans, 0)).toBe("Bypass");
    expect(mirror.state && planPlayer(mirror.state.plans, 0)).toBe("p1");
    expect(mirror.state?.plans).toEqual(state.plans);
    // A copy: the host's own rows stay with the sim.
    expect(mirror.state?.plans).not.toBe(state.plans);
    for (let i = 0; i < 10; i++) pump();
    const sent = deltas().slice(before).filter((d) => d.plans !== undefined).length;
    expect(sent).toBeGreaterThanOrEqual(1);
    expect(sent).toBeLessThanOrEqual(2);
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
    await mirror.sendCommand("Undo");
    for (let i = 0; i < 20 && mirror.state?.plans.itemPlan.length !== 0; i++) pump();
    expect(mirror.state?.plans).toEqual(state.plans);
    for (let i = 0; i < 10; i++) pump();
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(state));
  });

  it("prices a plan from the sim's rehearsal, asked for again only when a later delta touches a chunk it read (M5-02)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    // Questions about plans wait here until `answer`, so the test sees the copy between asking and hearing.
    const held: Parameters<ClientTransport["send"]>[0][] = [];
    let questions = 0;
    const asked = () => questions;
    const counted: ClientTransport = {
      send: (m) => {
        if (m.type !== "rehearsePlan") return client.send(m);
        questions++;
        held.push(m);
      },
      onMessage: (h) => client.onMessage(h),
    };
    const answer = () => {
      for (const m of held.splice(0)) client.send(m);
    };
    let now = 0;
    const state = createBareState(2026);
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(counted, "p1");
    let heard = 0;
    mirror.subscribePlans(() => heard++);
    const pump = (times = 1) => {
      for (let i = 0; i < times; i++) {
        now += PUMP_INTERVAL_MS;
        host.pump();
      }
    };
    pump(5);
    const shown = (plan = 0, items?: number[]) => {
      const p = mirror.planPreview(plan, items);
      if (!p?.preview.ok) throw new Error(p ? p.preview.ok ? "" : p.preview.reason : "no answer yet");
      return { ...p, preview: p.preview };
    };
    // On a copy: a rehearsal on the host's own roads, outside the host, would be heard by its road recorder.
    const sim = (plan = 0) => previewPlan(deserialize(serialize(state)).state, plan, undefined, (id) => mirror.buildingPeople(id), (id) => mirror.jobsFilled(id));
    // Asked, and no answer until the sim gives one.
    expect(mirror.planPreview(0)).toBeNull();
    answer();
    expect(mirror.planPreview(0)).toEqual({ preview: { ok: false, reason: "There is no plan 0" }, current: true });
    expect(heard).toBe(1);
    expect(await mirror.sendCommand("CreatePlan", { name: "Bypass" })).toEqual({ ok: true });
    for (let i = 0; i < 20 && mirror.state?.plans.planFlags.length !== 1; i++) pump();
    const added = await mirror.sendCommand("AddPlanItems", {
      plan: 0,
      items: [
        { kind: "road", from: { x: 4200, z: 4300 }, to: { x: 4400, z: 4300 }, type: "avenue" },
        { kind: "road", from: { x: 4400, z: 4300 }, to: { x: 4400, z: 4450 }, type: "avenue" },
      ],
    });
    expect(added).toEqual({ ok: true });
    for (let i = 0; i < 20 && mirror.state?.plans.itemPlan.length !== 2; i++) pump();
    pump(5);
    // The plans changed after that answer: the old one, not current, while it is asked for again.
    expect(mirror.planPreview(0)?.current).toBe(false);
    answer();
    const first = shown();
    expect(first.current).toBe(true);
    expect(first.preview).toEqual(sim());
    expect(first.preview.items.map((i) => i.reason)).toEqual([null, null]);
    expect(first.preview.construction.total).toBeGreaterThan(0);
    // Asked about once for the plan, not on every look.
    const before = asked();
    expect(shown().preview.items).toBe(first.preview.items);
    expect(asked()).toBe(before);
    // Some of its items are a question of their own.
    expect(mirror.planPreview(0, [1])).toBeNull();
    answer();
    expect(shown(0, [1]).preview.items).toEqual([first.preview.items[1]]);
    // A road far off, in a chunk the plan never read: still current.
    const far = { from: { x: 4200, z: 5400 }, to: { x: 4392, z: 5400 }, type: "street" };
    expect(first.preview.chunks).not.toContain(Math.floor(5400 / CHUNK_SIZE) * CHUNKS_PER_SIDE + Math.floor(4300 / CHUNK_SIZE));
    expect(await mirror.sendCommand("BuildRoad", far)).toEqual({ ok: true });
    for (let i = 0; i < 20 && (mirror.state?.roads.segFlags.length ?? 0) < 1; i++) pump();
    expect(mirror.state?.roads.segFlags.length).toBe(1);
    expect(shown().current).toBe(true);
    expect(asked()).toBe(before + 1);
    // The treasury fell by the road's price, and the money is priced again on the copy at once.
    expect(shown().preview.treasury).toBe(mirror.state?.budget.treasury);
    expect(shown().preview).toEqual(sim());
    // A street across the plan's first avenue: not current, asked again, and the avenue now crosses it.
    expect(await mirror.sendCommand("BuildRoad", { from: { x: 4300, z: 4200 }, to: { x: 4300, z: 4400 }, type: "street" })).toEqual({ ok: true });
    for (let i = 0; i < 20 && (mirror.state?.roads.segFlags.length ?? 0) < 3; i++) pump();
    // And its cells and frontage settle over the next ticks.
    pump(20);
    expect(mirror.planPreview(0)?.current).toBe(false);
    expect(asked()).toBe(before + 2);
    answer();
    const again = shown();
    expect(again.current).toBe(true);
    expect(again.preview.items).not.toBe(first.preview.items);
    expect(again.preview).toEqual(sim());
    // Now joined to the roads, its rehearsal on the sim's roads sends no rows of its own in the deltas after it,
    // so the answer stays current and nothing is asked again.
    let roadDeltas = 0;
    const stop = mirror.subscribe((u) => void (u.kind === "delta" && u.roadSegs.length > 0 && roadDeltas++));
    pump(20);
    stop();
    expect(roadDeltas).toBe(0);
    expect(shown().current).toBe(true);
    expect(asked()).toBe(before + 2);
  });

  it("asks again about a plan changed while the city is paused, when the tick stands still (M5-05)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    let now = 0;
    const state = createBareState(2026);
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(client, "p1");
    const pump = (times = 1) => {
      for (let i = 0; i < times; i++) {
        now += PUMP_INTERVAL_MS;
        host.pump();
      }
    };
    pump(5);
    expect(await mirror.sendCommand("SetSpeed", { speed: 0 })).toEqual({ ok: true });
    expect(await mirror.sendCommand("CreatePlan", { name: "Bypass" })).toEqual({ ok: true });
    for (let i = 0; i < 20 && mirror.state?.plans.planFlags.length !== 1; i++) pump();
    const tick = mirror.state?.tick;
    // Asked and answered for the empty plan: this transport answers at once.
    const empty = mirror.planPreview(0);
    expect(empty?.current).toBe(true);
    expect(empty?.preview.ok && empty.preview.items).toEqual([]);
    // An item drawn while paused: the same tick, and still a change after the answer.
    expect(await mirror.sendCommand("AddPlanItems", { plan: 0, items: [{ kind: "road", from: { x: 4200, z: 4300 }, to: { x: 4400, z: 4300 }, type: "avenue" }] })).toEqual({ ok: true });
    for (let i = 0; i < 20 && mirror.state?.plans.itemPlan.length !== 1; i++) pump();
    expect(mirror.state?.tick).toBe(tick);
    // Shown as not current until the answer to the question this asks comes, which here is at once.
    const drawn = mirror.planPreview(0);
    expect(drawn?.current).toBe(true);
    expect(drawn?.preview.ok && drawn.preview.items.map((i) => i.id)).toEqual([0]);
    // A second plan drawn and renamed: the first plan's items did not change, so its answer holds and nothing is asked again.
    let questions = 0;
    const stop = mirror.subscribePlans(() => questions++);
    expect(await mirror.sendCommand("CreatePlan", { name: "Other" })).toEqual({ ok: true });
    expect(await mirror.sendCommand("RenamePlan", { plan: 0, name: "Bypass east" })).toEqual({ ok: true });
    for (let i = 0; i < 20 && mirror.state?.plans.planFlags.length !== 2; i++) pump();
    pump(3);
    expect(mirror.planPreview(0)?.current).toBe(true);
    expect(questions).toBe(0);
    stop();
  });

  it("prices a draft that is not stored from the sim's rehearsal, kept by its items, and asks again once a road near it changes (M5.6-13)", async () => {
    const { client, host: hostEnd } = memoryTransportPair();
    let now = 0;
    let questions = 0;
    const counted: ClientTransport = {
      send: (m) => {
        if (m.type === "rehearsePlan") questions++;
        client.send(m);
      },
      onMessage: (h) => client.onMessage(h),
    };
    const state = createBareState(2026);
    const host = new SimHost(state, hostEnd, () => now);
    const mirror = new SimMirror(counted, "p1");
    const pump = (times = 1) => {
      for (let i = 0; i < times; i++) {
        now += PUMP_INTERVAL_MS;
        host.pump();
      }
    };
    pump(5);
    expect(await mirror.sendCommand("SetSpeed", { speed: 0 })).toEqual({ ok: true });
    const draft: PlanItemInput[] = [{ kind: "road", from: { x: 4200, z: 4300 }, to: { x: 4400, z: 4300 }, type: "avenue" }];
    // This transport answers at once.
    const first = mirror.draftPreview(draft);
    expect(first?.current).toBe(true);
    if (!first?.preview.ok) throw new Error("the draft should rehearse");
    expect(first.preview.plan).toBe(-1);
    expect(first.preview.netCost).toBeGreaterThan(0);
    // Regenerated to the same items: answered from what is kept.
    expect(mirror.draftPreview(draft.map((i) => ({ ...i })))?.current).toBe(true);
    expect(questions).toBe(1);
    // A road built across it makes the answer stale.
    expect(await mirror.sendCommand("BuildRoad", { from: { x: 4300, z: 4200 }, to: { x: 4300, z: 4400 }, type: "street" })).toEqual({ ok: true });
    for (let i = 0; i < 20 && (mirror.state?.roads.segFlags.length ?? 0) < 3; i++) pump();
    pump(3);
    const refused: PlanItemInput[] = [{ kind: "road", from: { x: 4100, z: 4300 }, to: { x: 4100, z: 4300 }, type: "avenue" }];
    expect(mirror.draftPreview(refused)?.preview.ok).toBe(false);
    const again = mirror.draftPreview(draft);
    expect(questions).toBe(3);
    expect(again?.current).toBe(true);
    // A refusal names no chunk, so any road change asks it again: where a draft's ends join depends on the roads.
    expect(await mirror.sendCommand("BuildRoad", { from: { x: 6000, z: 6000 }, to: { x: 6100, z: 6000 }, type: "street" })).toEqual({ ok: true });
    for (let i = 0; i < 20 && (mirror.state?.roads.segFlags.length ?? 0) < 4; i++) pump();
    pump(3);
    mirror.draftPreview(refused);
    expect(questions).toBe(4);
  });

  it("keeps the host's full log after live state pages entries out", () => {
    const { host, mirror, run } = setup();
    const count = LOG_LIVE_LIMIT + 200;
    // A full queue each tick, the most one step may apply.
    for (let sent = 0; sent < count; sent += MAX_PENDING_COMMANDS) {
      for (let i = sent; i < Math.min(count, sent + MAX_PENDING_COMMANDS); i++) {
        void mirror.sendCommand("NoOp");
      }
      run(100);
    }
    expect(host.fullLog).toHaveLength(count);
    expect((mirror.state?.logOffset ?? 0) + (mirror.state?.log.length ?? 0)).toBe(count);
  });

  it("refuses commands past a full queue instead of losing log entries", async () => {
    const { mirror } = setup();
    const results = [];
    for (let i = 0; i <= MAX_PENDING_COMMANDS; i++) results.push(mirror.sendCommand("NoOp"));
    const last = await results.at(-1);
    expect(last).toMatchObject({ ok: false });
  });

  it("asks for a new snapshot when a delta does not line up", () => {
    const { mirror, received } = setup();
    const before = received.length;
    // A delta from a host the mirror is out of step with.
    (mirror as unknown as { receive(m: FromSimMessage): void }).receive({
      v: PROTOCOL_VERSION,
      type: "delta",
      seq: 0,
      tick: 3,
      speed: 1,
      logFrom: 99,
      log: [],
      logSpent: [],
      rng: new Uint32Array(4),
      stats: encodeStatsDelta(createStats(), 0),
      cellReads: 0,
      centre: { x: 0, z: 0, weight: 0, due: 0 },
      travelReadyAt: 0,
      demand: createDemand(),
      redevelopedToday: 0,
      pending: [],
      steps: 1,
      timings: [],
    });
    expect(mirror.state?.tick).toBe(0);
    expect(received.length).toBe(before + 1);
    expect(received.at(-1)?.type).toBe("snapshot");
  });

  it("keeps the demand bars level with the sim, and asks for a snapshot on bars of the wrong shape (M3-06)", () => {
    const { client, host: hostEnd } = memoryTransportPair();
    let spoil = false;
    const filtered: typeof client = {
      send: (m, t) => client.send(m, t),
      onMessage: (handler) =>
        client.onMessage((m) => {
          if (spoil && m.type === "delta") {
            const demand: Record<string, unknown> = { ...m.demand };
            delete demand["office"];
            handler({ ...m, demand: demand as typeof m.demand });
          } else handler(m);
        }),
    };
    let now = 0;
    const host = new SimHost(createBareState(7), hostEnd, () => now);
    const mirror = new SimMirror(filtered, "p1");
    const run = (ms: number) => {
      for (let t = 0; t < ms; t += PUMP_INTERVAL_MS) {
        now += PUMP_INTERVAL_MS;
        host.pump();
      }
    };
    const sim = (host as unknown as { state: SimState }).state;
    // Two game days: the pull from outside lifts the residential bar on each day's first tick.
    run(21_000);
    expect(mirror.state?.demand.residential.value).toBeGreaterThan(0);
    expect(mirror.state?.demand).toEqual(sim.demand);
    // Mirrored: the first assignment to land starts a travel rebuild, whose copy of congested times no delta carries (M5-15).
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(sim));
    // A delta without the office bar changes nothing, and the mirror asks again.
    const tick = mirror.state?.tick;
    spoil = true;
    run(PUMP_INTERVAL_MS);
    expect(mirror.state?.tick).toBe(tick);
    spoil = false;
    run(1000);
    expect(mirror.state?.demand).toEqual(sim.demand);
    expect(mirror.state && hashMirrored(mirror.state)).toBe(hashMirrored(sim));
  });
});

/**
 * A client end that takes what the host sends only when told to, as a page
 * busy drawing does: `take(n)` hands over the next `n` messages, oldest first.
 */
function slowClient(client: ClientTransport) {
  const waiting: FromSimMessage[] = [];
  const handlers = new Set<(message: FromSimMessage) => void>();
  client.onMessage((m) => waiting.push(m));
  const slow: ClientTransport = {
    send: (message, transfer) => client.send(message, transfer),
    onMessage: (handler) => {
      handlers.add(handler);
      return () => void handlers.delete(handler);
    },
  };
  const take = (n = waiting.length) => {
    for (let i = 0; i < n && waiting.length > 0; i++) {
      const message = waiting.shift() as FromSimMessage;
      for (const handler of handlers) handler(message);
    }
  };
  return { slow, waiting, take };
}

describe("a client slower than the sim (issue #345)", () => {
  function slowSetup() {
    const { client, host: hostEnd } = memoryTransportPair();
    const { slow, waiting, take } = slowClient(client);
    let now = 0;
    const host = new SimHost(createBareState(7), hostEnd, () => now);
    const run = (ms: number) => {
      for (let t = 0; t < ms; t += PUMP_INTERVAL_MS) {
        now += PUMP_INTERVAL_MS;
        host.pump();
      }
    };
    return { host, client, slow, waiting, take, run };
  }
  const deltas = (messages: readonly FromSimMessage[]) => messages.filter((m) => m.type === "delta");
  const ack = (client: ClientTransport, seq: number) => client.send({ v: PROTOCOL_VERSION, type: "deltaAck", seq });

  it("has no more than MAX_DELTAS_OUT deltas waiting however long the client takes", () => {
    const { host, waiting, run } = slowSetup();
    run(60_000);
    expect(host.tick).toBe(600);
    expect(deltas(waiting).length).toBe(MAX_DELTAS_OUT);
  });

  it("sends the steps taken meanwhile as one delta, as soon as the client takes one", () => {
    const { host, client, waiting, run } = slowSetup();
    run(1000);
    expect(deltas(waiting).map((d) => d.tick)).toEqual([1, 2]);
    ack(client, 0);
    // Without a pump: the ack itself sends it.
    expect(deltas(waiting).map((d) => [d.seq, d.tick, d.steps])).toEqual([[0, 1, 1], [1, 2, 1], [2, 10, 8]]);
    expect(host.tick).toBe(10);
    // Still two out, so the next waits again.
    run(500);
    expect(deltas(waiting).length).toBe(3);
  });

  it("counts a delta taken as those before it taken too, and ignores an ack for one not out", () => {
    const { client, waiting, run } = slowSetup();
    run(1000);
    // Never sent, and so not a reason to send more.
    ack(client, 7);
    run(100);
    expect(deltas(waiting).length).toBe(2);
    ack(client, 1);
    run(200);
    expect(deltas(waiting).map((d) => d.seq)).toEqual([0, 1, 2, 3]);
    // Already counted.
    ack(client, 0);
    run(200);
    expect(deltas(waiting).length).toBe(4);
  });

  it("answers a snapshot request with everything stepped so far, and starts counting again", () => {
    const { client, waiting, run } = slowSetup();
    run(1000);
    client.send({ v: PROTOCOL_VERSION, type: "requestSnapshot" });
    const sent = waiting.map((m) => m.type);
    expect(sent).toEqual(["delta", "delta", "delta", "snapshot"]);
    const snapshot = waiting.at(-1);
    const last = waiting.at(-2);
    expect(snapshot?.type === "snapshot" && snapshot.state.tick).toBe(10);
    expect(last?.type === "delta" && last.tick).toBe(10);
    expect(snapshot?.type === "snapshot" && last?.type === "delta" && snapshot.deltaSeq === last.seq + 1).toBe(true);
    run(1000);
    expect(deltas(waiting).length).toBe(3 + MAX_DELTAS_OUT);
  });

  it("sends an advance's delta at once, whatever is out, for the caller waiting on it", () => {
    const { host, waiting, run } = slowSetup();
    run(1000);
    host.hold();
    host.advance(3);
    expect(deltas(waiting).map((d) => [d.seq, d.tick, d.steps])).toEqual([[0, 1, 1], [1, 2, 1], [2, 13, 11]]);
  });

  it("is told a delta was taken even when something listening to the mirror threw", () => {
    const { host, slow, waiting, take, run } = slowSetup();
    const mirror = new SimMirror(slow, "p1");
    take();
    let thrown = 0;
    mirror.subscribe((update) => {
      if (update.kind !== "delta" || thrown > 0) return;
      thrown++;
      throw new Error("a listener broke");
    });
    run(1000);
    expect(() => take(1)).toThrow("a listener broke");
    take();
    run(1000);
    for (let i = 0; i < 10 && waiting.length > 0; i++) take();
    expect(mirror.state?.tick).toBe(host.tick);
    expect(host.tick).toBe(20);
  });

  it("keeps a mirror that takes a message every 700 ms equal to the host, commands and all", async () => {
    const { host, slow, waiting, take, run } = slowSetup();
    const mirror = new SimMirror(slow, "p1");
    take();
    const rng = seedRng(3);
    let most = 0;
    const outcomes: Promise<unknown>[] = [];
    for (let i = 0; i < 60; i++) {
      if (nextInt(rng, 3) === 0) outcomes.push(mirror.sendCommandSettled("SetSpeed", { speed: ([0, 1, 2, 4] as const)[nextInt(rng, 4)] }));
      if (nextInt(rng, 2) === 0) outcomes.push(mirror.sendCommandSettled("NoOp"));
      run(700);
      most = Math.max(most, deltas(waiting).length);
      take(1);
    }
    expect(most).toBe(MAX_DELTAS_OUT);
    // Let it catch up: each one taken lets the next out.
    for (let i = 0; i < 10 && waiting.length > 0; i++) take();
    expect(waiting.length).toBe(0);
    expect(mirror.state?.tick).toBe(host.tick);
    // Every command's outcome reached the page, in deltas of many steps.
    expect(outcomes.length).toBeGreaterThan(30);
    expect(await Promise.all(outcomes)).toEqual(outcomes.map(() => ({ ok: true })));
    const mirrored = hashMirrored(mirror.state);
    mirror.requestSnapshot();
    take();
    expect(hashMirrored(mirror.state)).toBe(mirrored);
    expect(mirror.state?.tick).toBe(host.tick);
  });
});

describe("road deltas", () => {
  // Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000).
  // The sim's build-road tests check it is still there.
  const FLAT = { x0: 4100, z0: 4400, x1: 4700, z1: 5000 };
  const TYPES = ["street", "avenue", "oneway"];

  /** A host and mirror where the test picks which host messages reach the mirror. */
  function roadSetup() {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    let drop: (m: FromSimMessage) => boolean = () => false;
    // Sit between the host and the mirror so a test can lose a message.
    const filtered: typeof client = {
      send: (m, t) => client.send(m, t),
      onMessage: (handler) =>
        client.onMessage((m) => {
          received.push(m);
          if (!drop(m)) handler(m);
        }),
    };
    let now = 0;
    // Funded (M4-03): a thousand ticks of random roads cost more than the starting grant.
    const city = createBareState(2026);
    fundCity(city, SCALE_TREASURY);
    const host = new SimHost(city, hostEnd, () => now);
    const mirror = new SimMirror(filtered, "p1");
    const updates: MirrorUpdate[] = [];
    mirror.subscribe((u) => updates.push(u));
    const tick = () => {
      for (let t = 0; t < 100; t += PUMP_INTERVAL_MS) {
        now += PUMP_INTERVAL_MS;
        host.pump();
      }
    };
    /** The host's state now, from a snapshot that goes only to the test. */
    const hostState = () => {
      const before = drop;
      drop = () => true;
      filtered.send({ v: PROTOCOL_VERSION, type: "requestSnapshot" });
      drop = before;
      const snap = received.at(-1);
      if (snap?.type !== "snapshot") throw new Error("no snapshot");
      return snap.state;
    };
    /** The host's network now. */
    const hostRoads = () => hostState().roads;
    /**
     * Another player on the same host. The host here trusts the id each
     * message claims, as a server trusts the id it stamps on a connection.
     */
    const join = (playerId: string) =>
      // Its own copy of each message, as its own connection would give it.
      new SimMirror({ send: (m, t) => client.send(m, t), onMessage: (h) => client.onMessage((m) => h(structuredClone(m))) }, playerId);
    return { mirror, received, updates, tick, hostState, hostRoads, join, setDrop: (f: typeof drop) => (drop = f) };
  }

  const arrays = (net: unknown) =>
    Object.fromEntries(Object.entries(net as object).map(([k, a]) => [k, Array.from(a as ArrayLike<number>)]));

  const road = (from: [number, number], to: [number, number], type = "street") => ({
    from: { x: from[0], z: from[1] },
    to: { x: to[0], z: to[1] },
    type,
  });

  it("keeps the mirror's network equal to the sim's through 1,000 ticks of random road commands", () => {
    const { mirror, tick, hostRoads } = roadSetup();
    const rng = seedRng(31);
    const point = (): [number, number] => {
      // Mostly inside the flat square, where roads are accepted and cross.
      if (nextFloat(rng) < 0.85) {
        return [FLAT.x0 + nextFloat(rng) * (FLAT.x1 - FLAT.x0), FLAT.z0 + nextFloat(rng) * (FLAT.z1 - FLAT.z0)];
      }
      return [nextFloat(rng) * 12_000, nextFloat(rng) * 12_000];
    };
    for (let t = 0; t < 1000; t++) {
      const commands = nextInt(rng, 3);
      for (let i = 0; i < commands; i++) {
        void mirror.sendCommand("BuildRoad", road(point(), point(), TYPES[nextInt(rng, 3)]));
      }
      tick();
      if (t % 250 === 249) expect(arrays(mirror.state?.roads)).toEqual(arrays(hostRoads()));
    }
    const roads = hostRoads();
    expect(arrays(mirror.state?.roads)).toEqual(arrays(roads));
    // Enough happened for this to mean something: splits removed and reused ids.
    expect(roads.segFlags.length).toBeGreaterThan(200);
    expect(mirror.state?.tick).toBe(1000);
  });

  it("adds no road data to a delta on a tick with no road changes", async () => {
    const { mirror, received, tick } = roadSetup();
    await mirror.sendCommand("NoOp");
    tick();
    await mirror.sendCommand("BuildRoad", road([4200, 4500], [4600, 4500]));
    tick();
    tick();
    const deltas = received.filter((m) => m.type === "delta");
    expect(deltas.map((d) => d.roads !== undefined)).toEqual([false, true, false]);
    expect(deltas.every((d) => d.type === "delta" && (d.roads === undefined) === !("roads" in d))).toBe(true);
  });

  it("settles an applied command with the money it took, as the log beside it holds, and a refused one with its reason (M4-14)", async () => {
    const { mirror, tick } = roadSetup();
    await mirror.sendCommand("SetSpeed", { speed: 1 });
    tick();
    const treasury = mirror.state?.budget.treasury ?? 0;
    const built = mirror.sendCommandSpending("BuildRoad", road([4200, 4500], [4600, 4500]));
    tick();
    const result = await built;
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.spent).toBeGreaterThan(0);
    expect(mirror.state?.logSpent.at(-1)).toBe(result.spent);
    expect(mirror.state?.log.at(-1)?.type).toBe("BuildRoad");
    // Nothing else moved money in the tick, so the treasury fell by exactly what it spent.
    expect(mirror.state?.budget.treasury).toBe(treasury - result.spent);
    // A NoOp moves nothing.
    const noop = mirror.sendCommandSpending("NoOp");
    tick();
    expect(await noop).toEqual({ ok: true, spent: 0 });
    const refused = mirror.sendCommandSpending("BuildRoad", {});
    // sendCommandSettled keeps the sim's own result, with no amount.
    const plain = mirror.sendCommandSettled("NoOp");
    tick();
    expect((await refused).ok).toBe(false);
    expect(await plain).toEqual({ ok: true });
  });

  it("tells listeners which chunks and rows changed", async () => {
    const { mirror, updates, tick } = roadSetup();
    const chunk = (x: number, z: number) => Math.floor(z / CHUNK_SIZE) * CHUNKS_PER_SIDE + Math.floor(x / CHUNK_SIZE);
    // Inside one chunk, then across the line z = 4500 between two.
    await mirror.sendCommand("BuildRoad", road([4200, 4510], [4200, 4590]));
    tick();
    tick();
    await mirror.sendCommand("BuildRoad", road([4300, 4450], [4300, 4550]));
    tick();
    mirror.requestSnapshot();
    expect(updates).toEqual([
      { kind: "delta", roadChunks: [chunk(4200, 4510)], roadNodes: [0, 1], roadSegs: [0], cellChunks: [], buildingChunks: [], buildingIds: [], peopleIds: [], statTotals: [], statSamples: 1, steps: 1 },
      { kind: "delta", roadChunks: [], roadNodes: [], roadSegs: [], cellChunks: [], buildingChunks: [], buildingIds: [], peopleIds: [], statTotals: [], statSamples: 0, steps: 1 },
      { kind: "delta", roadChunks: [chunk(4300, 4450), chunk(4300, 4550)], roadNodes: [2, 3], roadSegs: [1], cellChunks: [], buildingChunks: [], buildingIds: [], peopleIds: [], statTotals: [], statSamples: 0, steps: 1 },
      { kind: "snapshot" },
    ]);
  });

  it("spots a missed delta, asks for a snapshot and catches up", async () => {
    const { mirror, received, tick, hostRoads, setDrop } = roadSetup();
    await mirror.sendCommand("BuildRoad", road([4200, 4500], [4600, 4500]));
    tick();
    // Lose the delta that carries the second road.
    let lost = false;
    setDrop((m) => {
      if (lost || m.type !== "delta" || !m.roads) return false;
      lost = true;
      return true;
    });
    await mirror.sendCommand("BuildRoad", road([4400, 4420], [4400, 4900]));
    tick();
    expect(lost).toBe(true);
    setDrop(() => false);
    const before = received.filter((m) => m.type === "snapshot").length;
    tick();
    expect(received.filter((m) => m.type === "snapshot").length).toBe(before + 1);
    tick();
    expect(arrays(mirror.state?.roads)).toEqual(arrays(hostRoads()));
    expect(mirror.state?.roads.segFlags.length).toBe(4);
  });

  it("delivers a segment removed and its id reused in the same tick as the new segment", async () => {
    const { mirror, received, tick, hostRoads } = roadSetup();
    await mirror.sendCommand("BuildRoad", road([4200, 4500], [4600, 4500]));
    tick();
    const old = { a: mirror.state?.roads.segA[0], b: mirror.state?.roads.segB[0] };
    // Crossing it splits segment 0: it is removed and its first piece takes id 0.
    await mirror.sendCommand("BuildRoad", road([4400, 4420], [4400, 4900]));
    tick();
    const delta = received.filter((m) => m.type === "delta").at(-1);
    expect(delta?.type === "delta" && Array.from(delta.roads?.segIds ?? [])).toContain(0);
    const roads = hostRoads();
    expect({ a: roads.segA[0], b: roads.segB[0] }).not.toEqual(old);
    expect(mirror.state?.roads.segA[0]).toBe(roads.segA[0]);
    expect(mirror.state?.roads.segB[0]).toBe(roads.segB[0]);
    expect(mirror.state?.roads.segLength[0]).toBe(roads.segLength[0]);
    expect(arrays(mirror.state?.roads)).toEqual(arrays(roads));
  });

  it("keeps the mirror's network and undo history equal to the sim's through random builds, edits and undos", () => {
    const { mirror, tick, hostRoads, received } = roadSetup();
    const rng = seedRng(47);
    const point = (): [number, number] => [FLAT.x0 + nextFloat(rng) * (FLAT.x1 - FLAT.x0), FLAT.z0 + nextFloat(rng) * (FLAT.z1 - FLAT.z0)];
    const live = () => {
      const roads = mirror.state?.roads;
      const out: number[] = [];
      for (let id = 0; roads && id < roads.segFlags.length; id++) if ((roads.segFlags[id] ?? 0) & 1) out.push(id);
      return out;
    };
    /** A bulldoze or upgrade payload naming segment `seg`, with its ends as the copy has them. */
    const picked = (seg: number | undefined) => {
      const roads = mirror.state?.roads;
      const known = roads && seg !== undefined;
      return { segments: [seg], ends: known ? [segmentEnds(roads, seg)] : [], types: known ? [segmentTypeId(roads, seg)] : [] };
    };
    for (let t = 0; t < 400; t++) {
      const roll = nextInt(rng, 10);
      const segs = live();
      if (roll < 4 || segs.length === 0) void mirror.sendCommand("BuildRoad", road(point(), point(), TYPES[nextInt(rng, 3)]));
      else if (roll < 5) void mirror.sendCommand("BulldozeRoad", picked(segs[nextInt(rng, segs.length)]));
      else if (roll < 6) void mirror.sendCommand("UpgradeRoad", { ...picked(segs[nextInt(rng, segs.length)]), type: "avenue" });
      else void mirror.sendCommand("Undo");
      tick();
      if (t % 100 === 99) expect(arrays(mirror.state?.roads)).toEqual(arrays(hostRoads()));
    }
    expect(arrays(mirror.state?.roads)).toEqual(arrays(hostRoads()));
    const snap = received.filter((m) => m.type === "snapshot").at(-1);
    expect(snap?.type === "snapshot" && snap.state.undo).toEqual(mirror.state?.undo);
    // Enough happened for this to mean something.
    expect(mirror.state?.log.filter((e) => e.type === "Undo").length).toBeGreaterThan(50);
  });

  it("agrees with the host's hash while the travel table rebuilds", async () => {
    // A rebuild slow enough to watch: on a city this small it is otherwise whole at once.
    const was = ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick;
    ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = 1;
    try {
      const { mirror, tick, hostState } = roadSetup();
      await mirror.sendCommand("BuildRoad", road([4200, 4500], [4600, 4500]));
      for (let i = 0; i < 50 && (mirror.state?.tick ?? 0) <= (mirror.state?.travelReadyAt ?? 0); i++) tick();
      expect(hostState().travelLast).toBeNull();
      await mirror.sendCommand("BuildRoad", road([4400, 4420], [4400, 4900]));
      tick();
      const host = hostState();
      // Mid-rebuild the sim holds the last whole table for job matching
      // (#313) and the copy does not, so the hash a copy is judged by leaves it out.
      expect(host.tick).toBeLessThan(host.travelReadyAt);
      expect(host.travelLast).not.toBeNull();
      expect(mirror.state?.travelLast).toBeNull();
      expect(hashMirrored(mirror.state)).toBe(hashMirrored(host));
    } finally {
      ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = was;
    }
  });

  it("sends the undo history only in a delta where it changed", async () => {
    const { mirror, received, tick } = roadSetup();
    await mirror.sendCommand("BuildRoad", road([4200, 4500], [4600, 4500]));
    tick();
    const deltas = () => received.filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    expect(deltas().some((d) => d.undo?.added.length === 1 && d.undo.kept.length === 0)).toBe(true);
    expect(mirror.state?.undo.map((r) => r.playerId)).toEqual(["p1"]);
    const before = deltas().length;
    tick();
    expect(deltas().slice(before).every((d) => d.undo === undefined)).toBe(true);
    expect(await mirror.sendCommand("Undo")).toEqual({ ok: true });
    tick();
    expect(mirror.state?.undo).toEqual([]);
    expect(mirror.state?.roads.segFlags.length).toBe(0);
    expect(await mirror.sendCommand("Undo")).toEqual({ ok: false, reason: "Nothing to undo" });
  });

  it("sends the records the history kept by place and only the new ones whole", async () => {
    const { mirror, received, tick } = roadSetup();
    const deltas = () => received.filter((m): m is Extract<FromSimMessage, { type: "delta" }> => m.type === "delta");
    await mirror.sendCommand("BuildRoad", road([4200, 4500], [4600, 4500]));
    tick();
    const first = mirror.state?.undo[0];
    let before = deltas().length;
    await mirror.sendCommand("BuildRoad", road([4200, 4700], [4600, 4700]));
    tick();
    const built = deltas().slice(before).flatMap((d) => (d.undo ? [d.undo] : []));
    expect(built.map((u) => [[...u.kept], u.added.length])).toEqual([[[0], 1]]);
    // The copy keeps its own record object for the one it already had.
    expect(mirror.state?.undo[0]).toBe(first);
    expect(mirror.state?.undo.length).toBe(2);
    before = deltas().length;
    expect(await mirror.sendCommand("Undo")).toEqual({ ok: true });
    tick();
    const undone = deltas().slice(before).flatMap((d) => (d.undo ? [d.undo] : []));
    expect(undone.map((u) => [[...u.kept], u.added.length])).toEqual([[[0], 0]]);
    expect(mirror.state?.undo).toEqual([first]);
  });

  it("carries the whole network in a snapshot", async () => {
    const { mirror, tick, hostRoads } = roadSetup();
    await mirror.sendCommand("BuildRoad", road([4200, 4500], [4600, 4500]));
    tick();
    mirror.requestSnapshot();
    expect(arrays(mirror.state?.roads)).toEqual(arrays(hostRoads()));
    expect(mirror.state?.roads.segFlags.length).toBe(1);
  });

  describe("two players in one tick (issue 94)", () => {
    it("tells the second player its command was dropped at the step, and why", async () => {
      const { mirror, received, tick, join } = roadSetup();
      const other = join("p2");
      // The same street from both players. Each is valid when it arrives, so both are queued.
      const first = mirror.sendCommandSettled("BuildRoad", road([4200, 4600], [4500, 4600]));
      const second = other.sendCommandSettled("BuildRoad", road([4200, 4600], [4500, 4600]));
      const queued = received.filter((m) => m.type === "commandResult").map((m) => [m.playerId, m.result]);
      expect(queued).toEqual([
        ["p1", { ok: true }],
        ["p2", { ok: true }],
      ]);
      tick();
      await expect(first).resolves.toEqual({ ok: true });
      const result = await second;
      expect(result.ok).toBe(false);
      // The reason is the sim's, the one the second player would get had it arrived after the first was built.
      const late = await other.sendCommand("BuildRoad", road([4200, 4600], [4500, 4600]));
      expect(result).toEqual(late);
      const delta = received.find((m) => m.type === "delta" && m.dropped);
      expect(delta?.type === "delta" && delta.dropped).toEqual([
        { seq: 1, playerId: "p2", type: "BuildRoad", reason: late.ok ? "" : late.reason },
      ]);
      // Only the first is in the log. The first player hears nothing about the second's.
      expect(other.state?.log.map((e) => [e.playerId, e.seq])).toEqual([["p1", 1]]);
    });

    it("starts a reloaded page's seqs past those of its player still in the city", async () => {
      const { mirror, received, tick, join } = roadSetup();
      void mirror.sendCommand("NoOp");
      tick();
      void mirror.sendCommand("NoOp");
      // A new page for the same player, as after a reload, while seq 2 is still queued.
      const again = join("p1");
      await again.sendCommand("NoOp");
      const seqs = received.filter((m) => m.type === "commandResult").map((m) => m.seq);
      expect(seqs).toEqual([1, 2, 3]);
    });

    it("still answers a plain sendCommand at the queue, before the step", async () => {
      const { mirror, join } = roadSetup();
      const other = join("p2");
      void mirror.sendCommand("BuildRoad", road([4200, 4600], [4500, 4600]));
      await expect(other.sendCommand("BuildRoad", road([4200, 4600], [4500, 4600]))).resolves.toEqual({ ok: true });
    });

    it("settles a command whose delta went missing from the snapshot that follows", async () => {
      const { mirror, join, tick, setDrop } = roadSetup();
      const other = join("p2");
      const built = mirror.sendCommandSpending("BuildRoad", road([4200, 4600], [4500, 4600]));
      const dropped = other.sendCommandSettled("BuildRoad", road([4200, 4600], [4500, 4600]));
      // The first player's mirror loses the delta, then the next one does not line up and it asks for a snapshot.
      let lost = false;
      setDrop((m) => {
        if (m.type !== "delta" || lost) return false;
        lost = true;
        return true;
      });
      tick();
      await expect(dropped).resolves.toMatchObject({ ok: false });
      void mirror.sendCommand("NoOp");
      tick();
      // Settled from the snapshot, with the money its log entry says it spent (M4-14).
      const result = await built;
      expect(result).toEqual({ ok: true, spent: mirror.state?.logSpent[0] });
      expect(result.ok && result.spent).toBeGreaterThan(0);
      expect(mirror.state?.log.map((e) => e.type)).toEqual(["BuildRoad", "NoOp"]);
    });
  });
});

describe("a host that knows who is on its connection", () => {
  it("stamps that player on every command, whatever id the message claims", () => {
    const { client, host: hostEnd } = memoryTransportPair();
    const received: FromSimMessage[] = [];
    client.onMessage((m) => received.push(m));
    let now = 0;
    const host = new SimHost(createBareState(3), hostEnd, () => now, [], "local");
    client.send({ v: PROTOCOL_VERSION, type: "command", command: { seq: 1, playerId: "someone else", type: "NoOp", payload: {} } });
    client.send({ v: PROTOCOL_VERSION, type: "command", command: { seq: 2, playerId: "", type: "NoOp", payload: {} } });
    now += 100;
    host.pump();
    expect(received.filter((m) => m.type === "commandResult")).toEqual([
      { v: PROTOCOL_VERSION, type: "commandResult", seq: 1, playerId: "local", result: { ok: true } },
      { v: PROTOCOL_VERSION, type: "commandResult", seq: 2, playerId: "local", result: { ok: true } },
    ]);
    expect(host.fullLog.map((e) => e.playerId)).toEqual(["local", "local"]);
  });
});

describe("a host resumed from its own save", () => {
  // Drives a host for `ms` of real time from `from`, sending commands that
  // depend only on the time, enough of them to page entries out of live
  // state before the save.
  function drive(host: SimHost, inject: (message: unknown) => void, clock: { now: number }, from: number, ms: number): void {
    for (let t = from; t < from + ms; t += PUMP_INTERVAL_MS) {
      if (t % 100 === 0) {
        for (let i = 0; i < 10; i++) {
          inject({ v: PROTOCOL_VERSION, type: "command", command: { seq: t + i, playerId: i % 2 ? "a" : "b", type: "NoOp", payload: { t, i } } });
        }
      }
      if (t % 7000 === 0) {
        const speed = ([1, 2, 0, 4] as const)[(t / 7000) % 4];
        inject({ v: PROTOCOL_VERSION, type: "command", command: { seq: t, playerId: "a", type: "SetSpeed", payload: { speed } } });
      }
      clock.now += PUMP_INTERVAL_MS;
      host.pump();
    }
  }

  function start(bytes?: Uint8Array) {
    const { client, host: hostEnd } = memoryTransportPair();
    const clock = { now: 0 };
    const saved = bytes ? deserialize(bytes) : null;
    const host = new SimHost(saved?.state ?? createState(9), hostEnd, () => clock.now, saved?.pagedLog ?? []);
    return { host, clock, inject: (message: unknown) => client.send(message as never) };
  }

  it("ends on the same hash and the same full log as a host that never stopped", () => {
    const HALF_MS = 50_000;
    const straight = start();
    drive(straight.host, straight.inject, straight.clock, 0, 2 * HALF_MS);

    const first = start();
    drive(first.host, first.inject, first.clock, 0, HALF_MS);
    const second = start(first.host.snapshotBytes());
    drive(second.host, second.inject, second.clock, HALF_MS, HALF_MS);

    const a = deserialize(straight.host.snapshotBytes());
    const b = deserialize(second.host.snapshotBytes());
    expect(a.pagedLog.length).toBeGreaterThan(0);
    expect(deserialize(first.host.snapshotBytes()).pagedLog.length).toBeGreaterThan(0);
    expect(b.state.tick).toBe(a.state.tick);
    expect(a.state.tick).toBeGreaterThan(1000);
    expect(hashState(b.state)).toBe(hashState(a.state));
    expect(second.host.fullLog).toEqual(straight.host.fullLog);
    expect(hashState(replay(9, second.host.fullLog, second.host.tick))).toBe(hashState(a.state));
  });
});

describe("snapshot transfer", () => {
  it("lists the state's typed array buffers so a worker can move them", () => {
    const state = createBareState(3);
    // Every road field but the build order counter, which is a number, and
    // the custom road type table's three arrays where the table sits (#817).
    const { types } = state.roads;
    const typeBuffers = [types.typeClass.buffer, types.typeSlots.buffer, types.typeNumber.buffer];
    const roadBuffers = Object.values(state.roads).flatMap((value) => (ArrayBuffer.isView(value) ? [value.buffer] : value === types ? typeBuffers : []));
    const cellBuffers = [state.cells.offset.buffer, state.cells.zone.buffer, state.cells.density.buffer];
    const buildingBuffers = Object.values(state.buildings).map((value) => value.buffer);
    // Every pop field but the sweep's limit, which is a number.
    const popBuffers = Object.values(state.pops).flatMap((value) => (ArrayBuffer.isView(value) ? [value.buffer] : []));
    // One history series a total.
    const statBuffers = Object.values(state.stats.history).map((value) => value.buffer);
    // One money series each, the treasury and the month's income, expenses and tax income (M4-02).
    const moneyBuffers = Object.values(state.stats.money).map((value) => value.buffer);
    // One series each of the shares imported, raw materials and goods (M5.7-06).
    const tradeBuffers = Object.values(state.stats.trade).map((value) => value.buffer);
    // One series each of the modes' shares of the trips (M6-07).
    const modeBuffers = Object.values(state.stats.modes).map((value) => value.buffer);
    // The ledger's two months, the tax rates, the development charges (M4-08) and the loans (M4-11).
    const budgetBuffers = [state.budget.month.buffer, state.budget.lastMonth.buffer, state.budget.taxRates.buffer, state.budget.chargeRates.buffer, state.budget.loans.buffer, state.budget.lineMonth.buffer, state.budget.lineLastMonth.buffer];
    expect(typedArrayBuffers(state)).toEqual([
      state.rng.buffer,
      ...roadBuffers,
      state.connections.buffer,
      ...cellBuffers,
      ...buildingBuffers,
      ...popBuffers,
      ...statBuffers,
      ...moneyBuffers,
      ...tradeBuffers,
      ...modeBuffers,
      ...budgetBuffers,
      // The milestones reached (M4-12).
      state.milestones.buffer,
      // The plan and item rows (M5-01).
      ...Object.values(state.plans).flatMap((value) => (ArrayBuffer.isView(value) ? [value.buffer] : [])),
      // The traffic's stamps and its four arrays by segment and period (M5-13).
      ...Object.values(state.traffic).flatMap((value) => (ArrayBuffer.isView(value) ? [value.buffer] : [])),
      // The copy of congested times the travel table read (M5-15), when there is one.
      ...(state.travelBasis ? [state.travelBasis.buffer] : []),
      // The six arrays of the bus stops (M6-03).
      ...Object.values(state.stops).map((value) => value.buffer),
      // The seven typed arrays of the bus lines (M6-04), and not their names.
      ...Object.values(state.lines).flatMap((value) => (ArrayBuffer.isView(value) ? [value.buffer] : [])),
      // The fifteen arrays of the lines' paths, ride times and riders (M6-08, M6-09).
      ...Object.values(state.linePaths).map((value) => value.buffer),
      // The eight typed arrays of the trips by bus (M6-09), and not their start tick.
      ...Object.values(state.busTrips).flatMap((value) => (ArrayBuffer.isView(value) ? [value.buffer] : [])),
      // The six arrays of the lines' load and crowding (M6-10).
      ...Object.values(state.lineCrowds).map((value) => value.buffer),
      // The three typed arrays of the trips by bike (M6-11), last in state, and not their start tick.
      ...Object.values(state.bikeTrips).flatMap((value) => (ArrayBuffer.isView(value) ? [value.buffer] : [])),
    ]);
    expect(moneyBuffers).toHaveLength(4);
    expect(tradeBuffers).toHaveLength(2);
    expect(modeBuffers).toHaveLength(4);
    // Twenty-one building arrays, the mark of a building paid for (M4-09) among them.
    expect(buildingBuffers).toHaveLength(21);
    // Fifteen pop arrays, the days of grace (#361), the three of the displacement mark (M4-10) and the commute (M5-15) among them, and the queue of displaced pops.
    expect(popBuffers).toHaveLength(16);
    expect(statBuffers).toHaveLength(STAT_TOTALS.length);
    expect(roadBuffers.length).toBeGreaterThan(10);
  });
});

describe("autosave buffers (issue #158)", () => {
  const finish = (steps: ReturnType<SimHost["startSave"]>["steps"]): Uint8Array => {
    for (;;) {
      const part = steps.next();
      if (part.done) return part.value;
    }
  };

  it("writes the next save into the last one's buffers once it is released, and never into a save still held", () => {
    const { host, client, run } = setup(11);
    client.send({ v: PROTOCOL_VERSION, type: "command", command: { seq: 1, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4000, z: 4000 }, to: { x: 4200, z: 4000 }, type: "street" } } });
    run(200);
    const first = host.startSave(0);
    const firstBytes = finish(first.steps);
    const firstCopy = firstBytes.slice();
    expect(Array.from(firstCopy)).toEqual(Array.from(host.saveBytes(0).bytes));

    // Held: a second save gets buffers of its own and leaves the first one's bytes alone.
    client.send({ v: PROTOCOL_VERSION, type: "command", command: { seq: 2, playerId: "p1", type: "BuildRoad", payload: { from: { x: 4000, z: 4300 }, to: { x: 4200, z: 4300 }, type: "street" } } });
    run(200);
    const second = host.startSave(0);
    const secondBytes = finish(second.steps);
    expect(secondBytes.buffer).not.toBe(firstBytes.buffer);
    expect(Array.from(firstBytes)).toEqual(Array.from(firstCopy));
    expect(Array.from(secondBytes)).toEqual(Array.from(host.saveBytes(0).bytes));
    second.release();

    // Released: the next save reuses the first one's buffer and still writes the city as it is.
    first.release();
    first.release();
    const third = host.startSave(0);
    const thirdBytes = finish(third.steps);
    expect(thirdBytes.buffer).toBe(firstBytes.buffer);
    expect(Array.from(thirdBytes)).toEqual(Array.from(host.saveBytes(0).bytes));
    expect(hashState(deserialize(thirdBytes).state)).toBe(hashState(deserialize(host.saveBytes(0).bytes).state));
    third.release();
  });
});
