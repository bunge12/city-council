import { createBikeTrips } from "../src/traffic/cycling";
import { describe, expect, it } from "vitest";
import { syncCells } from "../src/zoning/cell-index";
import {
  createPlans,
  BALANCE_STAMP,
  DEMAND_BARS,
  DEMAND_PARTS,
  WAITING_PART,
  recountTotals,
  DEMAND_BALANCE,
  replaysUnderThisBalance,
  LOG_LIVE_LIMIT,
  MAX_PENDING_COMMANDS,
  SNAPSHOT_FORMAT_VERSION,
  SNAPSHOT_VERSION,
  NO_LEAVING,
  SnapshotError,
  captureState,
  createBareState,
  createCaptureBuffers,
  createState,
  deserialize,
  fnv1a64,
  hashState,
  nextU32,
  readLog,
  readSnapshotHeader,
  replay,
  serialize,
  serializeDetached,
  serializeDetachedSteps,
  serializeSteps,
  step,
  submit,
  type LogEntry,
  type SimState,
  createStops,
  createLinePaths,
  createBusTrips,
  createLineCrowds,
  createLines,
  createRoadTypeTable,
  type SnapshotBuffer,
  MILESTONES,
  migrateState,
} from "../src/index";
import { withValue } from "./with-value";
import { assignmentInput, junctionDelays, passCosts, prepareAssignment, wayCosts } from "../src/traffic/assign";
import { MORNING_PEAK } from "../src/traffic/traffic";
import v1Fixture from "./fixtures/snapshots/v1.json";
import v2Fixture from "./fixtures/snapshots/v2.json";
import v3Fixture from "./fixtures/snapshots/v3.json";
import v4Fixture from "./fixtures/snapshots/v4.json";
import v5Fixture from "./fixtures/snapshots/v5.json";
import v6Fixture from "./fixtures/snapshots/v6.json";
import v7Fixture from "./fixtures/snapshots/v7.json";
import v8Fixture from "./fixtures/snapshots/v8.json";
import v9Fixture from "./fixtures/snapshots/v9.json";
import v10Fixture from "./fixtures/snapshots/v10.json";
import v11Fixture from "./fixtures/snapshots/v11.json";
import v12Fixture from "./fixtures/snapshots/v12.json";
import v13Fixture from "./fixtures/snapshots/v13.json";
import v14Fixture from "./fixtures/snapshots/v14.json";
import v15Fixture from "./fixtures/snapshots/v15.json";
import v16Fixture from "./fixtures/snapshots/v16.json";
import v17Fixture from "./fixtures/snapshots/v17.json";
import v18Fixture from "./fixtures/snapshots/v18.json";
import v19Fixture from "./fixtures/snapshots/v19.json";
import v20Fixture from "./fixtures/snapshots/v20.json";
import v21Fixture from "./fixtures/snapshots/v21.json";
import v22Fixture from "./fixtures/snapshots/v22.json";
import v23Fixture from "./fixtures/snapshots/v23.json";
import v24Fixture from "./fixtures/snapshots/v24.json";
import v25Fixture from "./fixtures/snapshots/v25.json";
import v26Fixture from "./fixtures/snapshots/v26.json";
import v27Fixture from "./fixtures/snapshots/v27.json";
import v28Fixture from "./fixtures/snapshots/v28.json";
import v29Fixture from "./fixtures/snapshots/v29.json";
import v30Fixture from "./fixtures/snapshots/v30.json";
import v31Fixture from "./fixtures/snapshots/v31.json";
import v32Fixture from "./fixtures/snapshots/v32.json";
import v33Fixture from "./fixtures/snapshots/v33.json";
import v34Fixture from "./fixtures/snapshots/v34.json";
import v35Fixture from "./fixtures/snapshots/v35.json";
import v36Fixture from "./fixtures/snapshots/v36.json";
import v37Fixture from "./fixtures/snapshots/v37.json";
import v38Fixture from "./fixtures/snapshots/v38.json";
import v39Fixture from "./fixtures/snapshots/v39.json";
import v40Fixture from "./fixtures/snapshots/v40.json";
import v41Fixture from "./fixtures/snapshots/v41.json";
import v42Fixture from "./fixtures/snapshots/v42.json";
import v43Fixture from "./fixtures/snapshots/v43.json";
import v44Fixture from "./fixtures/snapshots/v44.json";
import v45Fixture from "./fixtures/snapshots/v45.json";
import v46Fixture from "./fixtures/snapshots/v46.json";
import v47Fixture from "./fixtures/snapshots/v47.json";
import v48Fixture from "./fixtures/snapshots/v48.json";
import v49Fixture from "./fixtures/snapshots/v49.json";
import v50Fixture from "./fixtures/snapshots/v50.json";
import v51Fixture from "./fixtures/snapshots/v51.json";
import v52Fixture from "./fixtures/snapshots/v52.json";
import v53Fixture from "./fixtures/snapshots/v53.json";
import v54Fixture from "./fixtures/snapshots/v54.json";
import v55Fixture from "./fixtures/snapshots/v55.json";
import v56Fixture from "./fixtures/snapshots/v56.json";
import v57Fixture from "./fixtures/snapshots/v57.json";
import v58Fixture from "./fixtures/snapshots/v58.json";
import v59Fixture from "./fixtures/snapshots/v59.json";
import v60Fixture from "./fixtures/snapshots/v60.json";
import v61Fixture from "./fixtures/snapshots/v61.json";
import v62Fixture from "./fixtures/snapshots/v62.json";
import v63Fixture from "./fixtures/snapshots/v63.json";
import v64Fixture from "./fixtures/snapshots/v64.json";
import v65Fixture from "./fixtures/snapshots/v65.json";
import v66Fixture from "./fixtures/snapshots/v66.json";
import v67Fixture from "./fixtures/snapshots/v67.json";
import v68Fixture from "./fixtures/snapshots/v68.json";
import v69Fixture from "./fixtures/snapshots/v69.json";
import v70Fixture from "./fixtures/snapshots/v70.json";
import { withByteNodeFlags, withoutBlendAge, withoutEarlierPasses, withoutImports, withoutJunctionFactors, withoutLastIndustry, withoutBusTrips, withoutFares, withoutLineCrowds, withoutLinePaths, withoutModeTrips, withoutSpill, withoutStations, withoutBikeTrips, withoutTrade } from "./before-trade";
import { withoutDirections, withoutPeriodFrom } from "./before-directions";
import { TRAFFIC_FIGURES } from "../src/traffic/traffic";
import { withoutCommutes } from "./before-commutes";
import { withoutFreightDelay } from "./before-freight-delay";
import { withoutTraffic } from "./before-traffic";
import { withoutJobs } from "./before-jobs";
import { withoutSatisfaction } from "./before-satisfaction";
import { withoutVacancy } from "./before-vacancy";
import { withoutDisplaced } from "./before-displaced";
import { withoutRedevelopment } from "./before-redevelopment";
import { withoutTravelLast } from "./before-travel-last";
import { withoutTiers } from "./before-tiers";
import { withoutGrace } from "./before-grace";
import { withoutMoney } from "./before-money";
import { withoutSpending } from "./before-spending";
import { withoutWaiting } from "./before-waiting";
import { withoutCharges } from "./before-charges";
import { withoutExpropriations } from "./before-expropriations";
import { withoutTax } from "./before-tax";
import { withoutDisplacedMarks } from "./before-displaced-marks";
import { withoutMilestones } from "./before-milestones";
import { withoutLoans } from "./before-loans";
import { withoutPlans } from "./before-plans";
import { serializeStepsOf, snapshotChecksum, type SnapshotSteps } from "../src/snapshot";
import { Fnv64 } from "../src/hash";
import { checkConnections } from "../src/roads/connections";
import { heldIds } from "../src/undo";
import { createJobs } from "../src/jobs/jobs";
import { createTraffic } from "../src/traffic/traffic";
import { createPops } from "../src/pops/pops";
import { HISTORY_LENGTH, MONEY_SERIES, createStats, takeSample } from "../src/stats/stats";
import { CHARGE_ZONES, ECONOMY, ECONOMY_SLIDERS } from "../src/economy/balance";
import { LEDGER_LINES, LINE, emptyBudget } from "../src/economy/budget";
import { createDemand, type DemandState } from "../src/demand/demand";
import { NO_TIER, addNode, addSegment, checkRoadNetwork, isSegment, removeSegment, segmentsAt } from "../src/roads/network";

/**
 * The four tax rates' defaults before M4-19 tuned them, in `ECONOMY_SLIDERS`
 * order: what the committed fixtures and the hashes pinned here were
 * recorded with. Every older city migrates to M4-19's defaults, through
 * `emptyBudget` before version 30 and version 40's migration after, so a
 * hash pinned before then is compared with these put back.
 */
const RATES_BEFORE_M4_19 = [0.01, 0.02, 0.01, 0.01];

/** `state` with its tax rates at the defaults before M4-19. */
function atRatesBeforeM419<S extends SimState>(state: S): S {
  return { ...state, budget: { ...state.budget, taxRates: Float64Array.from(RATES_BEFORE_M4_19) } };
}

/** `state` without what version 50 added (#605): the tick its travel rebuild started on, the dirty flag and the graph a dirty rebuild builds on. */
function withoutRebuild(state: SimState): SimState {
  const { travelStart, travelDirty, travelGraph, ...rest } = state;
  void [travelStart, travelDirty, travelGraph];
  // The shape before version 50, which the helpers for older versions take as a state.
  return rest as SimState;
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** `state` without the bus stops version 61 added (#1057) and the bus lines version 62 added last (#1058), at `version`. */
function withoutStops(state: SimState, version: number): SimState {
  const out: Partial<SimState> = { ...withoutLines(state, version) };
  delete out.stops;
  return out as SimState;
}

/** `state` without the bus lines version 62 added last (#1058), at `version`. */
function withoutLines(state: SimState, version: number): SimState {
  const out: Partial<SimState> = { ...withoutModeTrips(state), version };
  delete out.lines;
  return out as SimState;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `state` as it was before version 52 added the custom road types (#817), at `version`, and so before version 53 too (before-trade.ts). */
function beforeRoadTypes<S extends { version: number }>(given: S, version: number = given.version): S {
  const state = withoutTrade(given);
  const roads = (state as { roads?: Record<string, unknown> }).roads;
  if (roads === undefined) return { ...state, version };
  const rest = { ...roads };
  Reflect.deleteProperty(rest, "types");
  return { ...state, version, roads: rest } as S;
}

/**
 * `state` with the grower's plan that versions 13 to 20 held put back after
 * the buildings, where they kept it, so an older version's bytes and hash
 * can be rebuilt from a current state. Version 21 dropped it (M3-07).
 */
function withPlan<T extends object>(state: T, growth: unknown = v13Fixture.growth): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(withoutOwed(state))) {
    out[key] = value;
    if (key === "buildings") out["growth"] = growth;
  }
  return out as T;
}

/** `state` as it was before version 22 gave the pops the day's plan of arrivals, and so before version 23 too. */
function withoutOwed<T extends object>(state: T): T {
  const before = withoutSatisfaction(state);
  const pops = (before as Record<string, unknown>)["pops"];
  if (typeof pops !== "object" || pops === null || !("owed" in pops)) return before;
  const { owed, ...rest } = pops as Record<string, unknown>;
  void owed;
  return { ...before, pops: rest };
}

/** Rewrites the checksum after a test edits the body, so only the edit is wrong. */
function resign(bytes: Uint8Array): Uint8Array {
  const sum = snapshotChecksum(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(32, parseInt(sum.slice(0, 8), 16), true);
  view.setUint32(36, parseInt(sum.slice(8), 16), true);
  return bytes;
}

function refusal(bytes: Uint8Array): SnapshotError {
  try {
    deserialize(bytes);
  } catch (error) {
    if (error instanceof SnapshotError) return error;
    throw error;
  }
  throw new Error("deserialize accepted the bytes");
}

/** A state with commands applied and one still queued. */
function busyState(seed = 11): SimState {
  const state = createBareState(seed);
  nextU32(state.rng);
  submit(state, { seq: 1, playerId: "p1", type: "NoOp", payload: {} });
  step(state);
  submit(state, { seq: 2, playerId: "p2", type: "SetSpeed", payload: { speed: 4 } });
  step(state);
  step(state);
  submit(state, { seq: 3, playerId: "p1", type: "NoOp", payload: undefined });
  return state;
}

describe("serialize and deserialize", () => {
  it("round-trips a new city to the same hash", () => {
    const state = createBareState(1);
    const { state: back, pagedLog } = deserialize(serialize(state));
    expect(hashState(back)).toBe(hashState(state));
    expect(back).toEqual(state);
    expect(pagedLog).toEqual([]);
  });

  it("round-trips a city with log entries and a queued command", () => {
    const state = busyState();
    const back = deserialize(serialize(state)).state;
    expect(hashState(back)).toBe(hashState(state));
    expect(back.rng).toBeInstanceOf(Uint32Array);
    expect(back.pending).toHaveLength(1);
    expect(Object.hasOwn(back.pending[0] ?? {}, "payload")).toBe(true);
  });

  it("keeps values plain JSON would lose or confuse", () => {
    const state = createBareState(3);
    const payload = {
      $: "looks like a tag",
      nested: { $: "section", name: "rng" },
      nan: NaN,
      inf: Infinity,
      ninf: -Infinity,
      negZero: -0,
      missing: undefined,
      text: "Zürich 🏙️ \ud800 lone surrogate",
      list: [1, null, undefined, { $: "undefined" }],
    };
    state.log.push({ tick: 0, seq: 1, playerId: "pé", type: "NoOp", payload });
    state.logSpent.push(0);
    const back = deserialize(serialize(state)).state;
    expect(hashState(back)).toBe(hashState(state));
    const entry = back.log[0] as LogEntry;
    expect(entry.payload).toEqual(payload);
    expect(Object.is((entry.payload as { negZero: number }).negZero, -0)).toBe(true);
  });

  it("gives state its own memory, apart from the bytes it was read from", () => {
    const bytes = serialize(busyState());
    const { state } = deserialize(bytes);
    const before = Array.from(state.rng);
    bytes.fill(0);
    expect(Array.from(state.rng)).toEqual(before);
    expect(state.rng.byteOffset).toBe(0);
    expect(state.rng.buffer.byteLength).toBe(state.rng.byteLength);
  });

  it("does not change the state it writes", () => {
    const state = busyState();
    const hash = hashState(state);
    serialize(state);
    expect(hashState(state)).toBe(hash);
  });

  it("writes a header that can be read without decoding the rest", () => {
    const state = busyState(77);
    const header = readSnapshotHeader(serialize(state));
    // A snapshot that carries its paged log is written as format 1, which
    // builds from before detached logs still read.
    expect(header).toEqual({
      formatVersion: 1,
      stateVersion: SNAPSHOT_VERSION,
      seed: 77,
      tick: state.tick,
    });
  });

  it("refuses to write a paged log that does not match logOffset", () => {
    const state = createBareState(1);
    state.logOffset = 2;
    expect(() => serialize(state, [])).toThrow(/pagedLog has 0 entries but 2/);
  });

  it("refuses state that is not plain data", () => {
    const state = createBareState(1) as SimState & { bad?: unknown };
    state.bad = new Map();
    expect(() => serialize(state)).toThrow(/not plain data/);
  });
});

describe("the activity log across a save", () => {
  it("keeps paged-out entries, and the full log replays to the saved hash", () => {
    const state = createState(9);
    const read: LogEntry[] = [];
    let seq = 1;
    // Enough commands that live state pages some out, read after every step
    // as the host does.
    while (state.logOffset === 0 || state.log.length < 100) {
      for (let i = 0; i < MAX_PENDING_COMMANDS; i++) {
        expect(submit(state, { seq: seq++, playerId: i % 2 ? "a" : "b", type: "NoOp", payload: { i } }).ok).toBe(true);
      }
      step(state);
      read.push(...readLog(state, read.length));
    }
    expect(state.logOffset).toBeGreaterThan(0);
    expect(state.log.length).toBeLessThanOrEqual(LOG_LIVE_LIMIT);
    const hash = hashState(state);

    const back = deserialize(serialize(state, read.slice(0, state.logOffset)));
    expect(hashState(back.state)).toBe(hash);
    expect(back.pagedLog).toEqual(read.slice(0, state.logOffset));
    const fullLog = [...back.pagedLog, ...back.state.log];
    expect(fullLog).toEqual(read);
    expect(hashState(replay(back.state.seed, fullLog, back.state.tick))).toBe(hash);
  });
});

describe("a snapshot written without its paged log", () => {
  /** A city with entries paged out of live state, and the entries a host would have read. */
  function pagedCity(): { state: SimState; fullLog: LogEntry[] } {
    const state = createBareState(21);
    const fullLog: LogEntry[] = [];
    let seq = 0;
    while (state.logOffset === 0) {
      for (let i = 0; i < MAX_PENDING_COMMANDS; i++) submit(state, { seq: seq++, playerId: "a", type: "NoOp", payload: { i } });
      step(state);
      fullLog.push(...readLog(state, fullLog.length));
    }
    return { state, fullLog };
  }

  it("comes back to the same hash and says its log is elsewhere", () => {
    const { state } = pagedCity();
    const back = deserialize(serializeDetached(state));
    expect(back.logDetached).toBe(true);
    expect(back.pagedLog).toEqual([]);
    expect(back.state.logOffset).toBe(state.logOffset);
    expect(hashState(back.state)).toBe(hashState(state));
    expect(back.header.formatVersion).toBe(SNAPSHOT_FORMAT_VERSION);
  });

  it("is written as format 3, whose checksum reads the body a word at a time", () => {
    const { state } = pagedCity();
    const bytes = serializeDetached(state);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint16(4, true)).toBe(3);
    // The two sums, written out the slow way.
    let a = 0x811c9dc5;
    let b = 0xcbf29ce4;
    for (let at = 40; at < bytes.byteLength; at += 4) {
      const word = view.getInt32(at, true);
      a = Math.imul(a ^ word, 0x01000193);
      b = Math.imul(((b << 5) | (b >>> 27)) ^ word, 0x9e3779b1);
    }
    expect(view.getUint32(32, true)).toBe(a >>> 0);
    expect(view.getUint32(36, true)).toBe(b >>> 0);
    // Not the checksum of formats 1 and 2.
    expect(snapshotChecksum(bytes)).not.toBe(fnv1a64(bytes.subarray(40)));
  });

  it("still reads a format 2 save, which has the FNV-1a checksum", () => {
    const { state } = pagedCity();
    const bytes = serializeDetached(state);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint16(4, 2, true);
    expect(refusal(bytes.slice()).message).toMatch(/checksum does not match/);
    const sum = fnv1a64(bytes.subarray(40));
    expect(snapshotChecksum(bytes)).toBe(sum);
    view.setUint32(32, parseInt(sum.slice(0, 8), 16), true);
    view.setUint32(36, parseInt(sum.slice(8), 16), true);
    const back = deserialize(bytes);
    expect(back.header.formatVersion).toBe(2);
    expect(back.logDetached).toBe(true);
    expect(hashState(back.state)).toBe(hashState(state));
  });

  it("notices any one byte of the body changing", () => {
    // One expect at the end, not one per byte: the body is about 17,000
    // bytes, and an expect for each took the test past 5 s on CI.
    const bytes = serializeDetached(busyState());
    const missed: string[] = [];
    for (let at = 40; at < bytes.byteLength; at++) {
      const bit = 1 << (at % 8);
      bytes[at] = (bytes[at] ?? 0) ^ bit;
      try {
        readSnapshotHeader(bytes);
        missed.push(`byte ${at}: read`);
      } catch (e) {
        if (!/checksum does not match/.test((e as Error).message)) missed.push(`byte ${at}: ${(e as Error).message}`);
      }
      bytes[at] = (bytes[at] ?? 0) ^ bit;
    }
    expect(missed).toEqual([]);
  });

  it("reads a save that does not start on a word boundary of its buffer", () => {
    const { state } = pagedCity();
    const bytes = serializeDetached(state);
    for (const shift of [1, 2, 3]) {
      const moved = new Uint8Array(bytes.byteLength + shift);
      moved.set(bytes, shift);
      expect(hashState(deserialize(moved.subarray(shift)).state)).toBe(hashState(state));
    }
  });

  it("does not grow with the entries that have left live state", () => {
    const { state, fullLog } = pagedCity();
    const detached = serializeDetached(state).byteLength;
    const whole = serialize(state, fullLog.slice(0, state.logOffset)).byteLength;
    expect(whole - detached).toBeGreaterThan(state.logOffset * 50);
    expect(deserialize(serialize(state, fullLog.slice(0, state.logOffset))).logDetached).toBe(false);
  });

  it("is refused in the old layout, where the paged log is required", () => {
    const bytes = serializeDetached(pagedCity().state);
    new DataView(bytes.buffer).setUint16(4, 1, true);
    expect(refusal(bytes).code).toBe("corrupt");
  });
});

describe("save and resume against an uninterrupted run", () => {
  // Steps the host loop from step `from` to step `to`. The commands depend
  // only on the step number, so two runs send the same ones. They include
  // pauses, so some steps do not advance the tick.
  function drive(state: SimState, from: number, to: number): void {
    for (let i = from; i < to; i++) {
      if (i % 13 === 0) submit(state, { seq: i, playerId: i % 2 ? "a" : "b", type: "NoOp", payload: { i } });
      if (i % 97 === 0) {
        const speed = ([0, 1, 2, 4] as const)[(i / 97) % 4];
        submit(state, { seq: i, playerId: "a", type: "SetSpeed", payload: { speed } });
      }
      if (i % 97 === 5) submit(state, { seq: i, playerId: "b", type: "SetSpeed", payload: { speed: 2 } });
      step(state);
    }
  }

  it("1,000 steps straight equal 500, a save, a load and 500 more", () => {
    const straight = createState(42);
    drive(straight, 0, 1000);

    let resumed = createState(42);
    drive(resumed, 0, 500);
    resumed = deserialize(serialize(resumed)).state;
    drive(resumed, 500, 1000);

    expect(straight.tick).toBeGreaterThan(900);
    expect(straight.log.length).toBeGreaterThan(80);
    expect(resumed.tick).toBe(straight.tick);
    expect(hashState(resumed)).toBe(hashState(straight));
    expect(hashState(replay(42, resumed.log, resumed.tick))).toBe(hashState(straight));
  });

  it("holds when the save lands with a command still queued", () => {
    const run = (save: boolean): SimState => {
      let state = createBareState(42);
      drive(state, 0, 500);
      submit(state, { seq: 9999, playerId: "a", type: "SetSpeed", payload: { speed: 4 } });
      if (save) state = deserialize(serialize(state)).state;
      drive(state, 500, 1000);
      return state;
    };
    expect(hashState(run(true))).toBe(hashState(run(false)));
  });
});

describe("committed snapshots", () => {
  it("loads the version 1 fixture and migrates it to the current version", () => {
    const { state, header } = deserialize(fromHex(v1Fixture.hex));
    expect(header.stateVersion).toBe(1);
    const rng = createBareState(5).rng;
    nextU32(rng);
    const fresh = createState(5);
    expect(state).toEqual({
      version: SNAPSHOT_VERSION,
      tick: 42,
      seed: 5,
      rng,
      speed: 2,
      pending: [],
      log: [],
      logOffset: 0,
      roads: fresh.roads,
      undo: [],
      connections: fresh.connections,
      balance: "",
      cells: fresh.cells,
      cellsReadyAt: 0,
      buildings: fresh.buildings,
      cellReads: 0,
      pops: createPops(),
      // No centre yet, due on the tick it was saved on.
      centre: { x: 0, z: 0, weight: 0, due: 42 },
      // No buildings or pops to count, and no history yet.
      stats: createStats(),
      travelReadyAt: 0,
      demand: createDemand(),
      redevelopedToday: 0,
      travelLast: null,
      budget: emptyBudget(ECONOMY.startingGrant),
      logSpent: [],
      expropriations: [],
      milestones: new Int32Array(0),
      plans: createPlans(),
      jobs: createJobs(),
      traffic: createTraffic(state.roads.segFlags.length),
      travelBasis: null,
      travelStart: -1,
      travelDirty: false,
      travelGraph: null,
      lastIndustry: "factory",
      stops: createStops(),
      lines: createLines(),
      linePaths: createLinePaths(),
      busTrips: createBusTrips(),
      lineCrowds: createLineCrowds(),
      bikeTrips: createBikeTrips(),
    });
  });

  it("loads the version 2 fixture as a current city with no roads but its outside connections and no undo history", () => {
    const { state, header } = deserialize(fromHex(v2Fixture.hex));
    expect(header.stateVersion).toBe(2);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    const { roads, undo, connections, balance, cells, cellsReadyAt, buildings, cellReads, pops, centre, stats, travelReadyAt, demand, redevelopedToday, travelLast, budget, logSpent, expropriations, milestones, plans, jobs, traffic, travelBasis, ...rest } = withoutRebuild(state);
    // Version 50 (#605): no rebuild start, nothing dirty and no graph.
    expect([state.travelStart, state.travelDirty, state.travelGraph]).toEqual([-1, false, null]);
    expect(travelBasis).toBeNull();
    expect(logSpent).toEqual(state.log.map(() => 0));
    expect(expropriations).toEqual([]);
    expect(milestones).toEqual(new Int32Array(0));
    expect(plans).toEqual(createPlans());
    expect(jobs).toEqual(createJobs());
    expect(traffic).toEqual(createTraffic(state.roads.segFlags.length));
    const fresh = createState(state.seed);
    expect(budget).toEqual(emptyBudget(ECONOMY.startingGrant));
    expect(redevelopedToday).toBe(0);
    expect(travelLast).toBeNull();
    expect(roads).toEqual(fresh.roads);
    expect(connections).toEqual(fresh.connections);
    expect(undo).toEqual([]);
    expect(balance).toBe("");
    expect(cells).toEqual(fresh.cells);
    expect(cellsReadyAt).toBe(0);
    expect(buildings).toEqual(fresh.buildings);
    expect(cellReads).toBe(0);
    expect(pops).toEqual(createPops());
    expect(centre).toEqual({ x: 0, z: 0, weight: 0, due: state.tick });
    expect(stats).toEqual(createStats());
    expect(travelReadyAt).toBe(0);
    expect(demand).toEqual(createDemand());
    // Everything the version 2 save held comes back unchanged.
    expect(hashState(beforeRoadTypes({ ...rest, version: 2 }))).toBe(v2Fixture.hash);
  });

  it("loads the version 3 fixture with an empty undo history, and connections in its free ids", () => {
    const { state, header } = deserialize(fromHex(v3Fixture.hex));
    expect(header.stateVersion).toBe(3);
    expect(state.undo).toEqual([]);
    expect(segmentsAt(state.roads, 1)).toHaveLength(2);
    // The connections take the ids the save had free, then new ones.
    expect(Array.from(state.connections)).toEqual([4, 6]);
    expect(Array.from(state.roads.segFree)).toEqual([]);
    expect(Array.from(state.roads.nodeFree)).toEqual([]);
    expect(checkConnections(state.connections, state.roads)).toBeNull();
    // 837c1f5f97e7223e before version 16 added the pops, none of them,
    // 047f63c44d3532c6 before version 17 added the city centre,
    // 2c8417bd488aaf2c before version 18 added the statistics and
    // b90ed457773da23b before version 19 added `travelReadyAt` and
    // ca9cac638ae35bc2 before version 20 added the demand bars and M3-06's
    // demand numbers moved the stamp, 73bdd4f0f1feda71 before version 21
    // dropped the grower's plan, and c9e3752ab3c3c792 before version 22 gave
    // the pops the day's plan of arrivals.
    const { stats, travelReadyAt, demand, ...before } = withoutRebuild(state);
    expect(stats).toEqual(createStats());
    expect(travelReadyAt).toBe(0);
    expect(demand).toEqual(createDemand());
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, version: 17 })))))))).toBe("2c8417bd488aaf2c");
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, stats, version: 18 })))))))).toBe("b90ed457773da23b");
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, stats, travelReadyAt, version: 19 })))))))).toBe("ca9cac638ae35bc2");
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 20 })))))))).toBe("73bdd4f0f1feda71");
    expect(hashState(beforeRoadTypes(withoutOwed(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 21 })))))))).toBe("c9e3752ab3c3c792");
    expect(state.pops.owed).toBe(0);
    // d9d6b0d11b282721 before version 23 added what satisfaction keeps (M3-10).
    expect(hashState(beforeRoadTypes(withoutSatisfaction(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 22 })))))))).toBe("d9d6b0d11b282721");
    // 0690c599161c774a before version 24 gave the buildings the tick each became what it is (M3-24).
    expect(hashState(beforeRoadTypes(withoutVacancy(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 23 })))))))).toBe("0690c599161c774a");
    // e2daa92cde0fdfbf before version 25 added the queue of displaced pops (M3-12).
    expect(hashState(beforeRoadTypes(withoutDisplaced(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 24 })))))))).toBe("e2daa92cde0fdfbf");
    // 0a7b5b33789aa45d before version 26 added the count of buildings redeveloped today (M3-14).
    expect(hashState(beforeRoadTypes(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 25 }))))))).toBe("0a7b5b33789aa45d");
    expect(state.redevelopedToday).toBe(0);
    // 10e82429ba0b0d29 before version 27 added the last travel-time table (#313).
    expect(hashState(beforeRoadTypes(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 26 })))))).toBe("10e82429ba0b0d29");
    expect(state.travelLast).toBeNull();
    // f753e91d9059e2a6 before version 28 gave every segment's strips a tier (#341).
    expect(hashState(beforeRoadTypes(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 27 }))))).toBe("f753e91d9059e2a6");
    // 3a464ff76463e88b before version 29 gave the pops their days of grace (#361).
    expect(hashState(beforeRoadTypes(withoutGrace({ ...withoutRebuild(state), version: 28 })))).toBe("3a464ff76463e88b");
    // 7d710d3c180e0bdb before version 30 added the treasury and the ledger (M4-02).
    expect(hashState(beforeRoadTypes(withoutMoney({ ...withoutRebuild(state), version: 29 })))).toBe("7d710d3c180e0bdb");
    expect(state.budget).toEqual(emptyBudget(ECONOMY.startingGrant));
    // 56fd8f4be81af521 before version 31 kept the money each command moved (M4-03).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutSpending({ ...withoutRebuild(withoutFares(state)), version: 30 }))))).toBe("56fd8f4be81af521");
    expect(state.logSpent).toEqual(state.log.map(() => 0));
    // 2936d5641bcb8bd4 before version 32 gave each demand bar its waiting part (#420).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutWaiting({ ...withoutRebuild(withoutFares(state)), version: 31 }))))).toBe("2936d5641bcb8bd4");
    // ade63b3456add5be before version 33 added the development charges (M4-08).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutCharges({ ...withoutRebuild(withoutFares(state)), version: 32 }))))).toBe("ade63b3456add5be");
    // 23e53461567107d4 before version 34 kept the expropriations (M4-09).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutExpropriations({ ...withoutRebuild(state), version: 33 }))))).toBe("23e53461567107d4");
    // b1c22e8ab158c671 before version 35 gave each demand bar its tax part (M4-07).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutTax({ ...withoutRebuild(state), version: 34 }))))).toBe("b1c22e8ab158c671");
    // e71dbb1189d86cc5 before version 36 marked the pops displaced by the city or an owner (M4-10).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutDisplacedMarks({ ...withoutRebuild(state), version: 35 }))))).toBe("e71dbb1189d86cc5");
    // f91dd14352785403 before version 37 added the milestones reached (M4-12).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutMilestones({ ...withoutRebuild(state), version: 36 }))))).toBe("f91dd14352785403");
    // 80b10c3f9f0522ed before version 38 added the loans (M4-11).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutLoans({ ...withoutRebuild(state), version: 37 }))))).toBe("80b10c3f9f0522ed");
    // adeb1b6e652dc143 before version 39 let a building row be a landmark (M4-13).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutPlans({ ...withoutRebuild(state), version: 38 }))))).toBe("adeb1b6e652dc143");
    // 592d9b6bf12e6bc3 before version 40 moved its tax rates, at the defaults before M4-19, to M4-19's (#394).
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutPlans({ ...withoutRebuild(state), version: 39 }))))).toBe("592d9b6bf12e6bc3");
    // 78e3bcb248921455 before version 41 added the plans (M5-01).
    expect(hashState(beforeRoadTypes(withoutPlans({ ...withoutRebuild(state), version: 40 })))).toBe("78e3bcb248921455");
    // 511be145d4d11052 before version 42 added the background jobs (M5-11).
    expect(hashState(beforeRoadTypes(withoutJobs({ ...withoutRebuild(state), version: 41 })))).toBe("511be145d4d11052");
    // 9d99967ec6382746 before version 43 let an undo record hold a built plan (M5-03).
    expect(hashState(beforeRoadTypes(withoutTraffic({ ...withoutRebuild(state), version: 42 })))).toBe("9d99967ec6382746");
    // f25716813a377cc6 before version 44 added the traffic (M5-13).
    expect(hashState(beforeRoadTypes(withoutTraffic({ ...withoutRebuild(state), version: 43 })))).toBe("f25716813a377cc6");
    // d9c7e5eb4f725e2f before version 45 added the zones' shopping and freight figures and the freight delay part (M5-16).
    expect(hashState(beforeRoadTypes(withoutFreightDelay({ ...withoutRebuild(state), version: 44 })))).toBe("d9c7e5eb4f725e2f");
    // f0da947637acdc80 before version 46 added the commutes (M5-15).
    expect(hashState(beforeRoadTypes(withoutCommutes({ ...withoutRebuild(state), version: 45 })))).toBe("f0da947637acdc80");
    // 97d288945b839f4a before version 47 split the traffic figures by direction (M5-29).
    expect(hashState(beforeRoadTypes(withoutDirections({ ...withoutRebuild(state), version: 46 })))).toBe("97d288945b839f4a");
    // 43150891e78449ca before version 48 landed an assignment in parts, which moved only the version (#592).
    expect(hashState(beforeRoadTypes(withoutPeriodFrom({ ...withoutRebuild(state), version: 47 })))).toBe("43150891e78449ca");
    // 97c18a945b752f7d before version 49 let an assignment job route several periods and kept which job last routed each (M5-30).
    expect(hashState(beforeRoadTypes(withoutPeriodFrom({ ...withoutRebuild(state), version: 48 })))).toBe("97c18a945b752f7d");
  });

  it("loads the version 4 fixture to its recorded hash, with the ids its undo history holds", () => {
    const { state, header } = deserialize(fromHex(v4Fixture.hex));
    expect(header.stateVersion).toBe(4);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(Array.from(state.connections)).toEqual(v5Fixture.connections);
    expect(state.undo.map((r) => [r.playerId, r.type])).toEqual([
      ["p1", "BuildRoad"],
      ["p2", "BuildRoad"],
      ["p1", "UpgradeRoad"],
      ["p2", "BulldozeRoad"],
    ]);
    expect(heldIds(state.undo)).toEqual(v4Fixture.held);
    // p2's bulldoze comes back on undo.
    expect(submit(state, { seq: 1, playerId: "p2", type: "Undo", payload: {} })).toEqual({ ok: true });
  });

  it("loads the version 5 fixture with each segment's level at both its ends", () => {
    const { state, header } = deserialize(fromHex(v5Fixture.hex));
    expect(header.stateVersion).toBe(5);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v5Fixture.held);
    expect(Array.from(state.connections)).toEqual(v5Fixture.connections);
    expect(Array.from(state.roads.segLevelB)).toEqual(Array.from(state.roads.segLevelA));
    expect("segLevel" in state.roads).toBe(false);
    for (const record of state.undo) {
      for (const op of record.ops) {
        if (op.op === "addSeg" || op.op === "removeSeg") {
          expect(op.row.levelB).toBe(op.row.levelA);
          expect("level" in op.row).toBe(false);
        }
      }
    }
    // An undo of a migrated record still applies.
    expect(submit(state, { seq: 1, playerId: "p2", type: "Undo", payload: {} })).toEqual({ ok: true });
  });

  it("loads the version 6 fixture with every undo op saying which road it means", () => {
    const { state, header } = deserialize(fromHex(v6Fixture.hex));
    expect(header.stateVersion).toBe(6);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v6Fixture.held);
    expect(Array.from(state.connections)).toEqual(v6Fixture.connections);
    let filled = 0;
    for (const record of state.undo) {
      for (const op of record.ops) {
        if (op.op === "removeSeg") {
          expect([op.ax, op.az, op.bx, op.bz].every(Number.isFinite)).toBe(true);
          filled++;
        }
        if (op.op === "restyle") {
          expect(op.a).not.toBe(op.b);
          filled++;
        }
      }
    }
    expect(filled).toBeGreaterThan(1);
    // Undos of migrated records still apply: p2's bulldoze, then p1's upgrade.
    expect(submit(state, { seq: 1, playerId: "p2", type: "Undo", payload: {} })).toEqual({ ok: true });
    expect(submit(state, { seq: 2, playerId: "p1", type: "Undo", payload: {} })).toEqual({ ok: true });
  });

  it("loads the version 7 fixture with an empty balance stamp, so it is not taken to replay", () => {
    const { state, header } = deserialize(fromHex(v7Fixture.hex));
    expect(header.stateVersion).toBe(7);
    expect(state.balance).toBe("");
    expect(replaysUnderThisBalance(state)).toBe(false);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v7Fixture.held);
    expect(Array.from(state.connections)).toEqual(v7Fixture.connections);
  });

  it("loads the version 8 fixture with a build order on every segment, in id order", () => {
    const { state, header } = deserialize(fromHex(v8Fixture.hex));
    expect(header.stateVersion).toBe(8);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v8Fixture.held);
    expect(Array.from(state.connections)).toEqual(v8Fixture.connections);
    const net = state.roads;
    const live: number[] = [];
    for (let id = 0; id < net.segFlags.length; id++) if (isSegment(net, id)) live.push(id);
    expect(live.map((id) => net.segOrder[id])).toEqual(live.map((_, i) => i));
    // The segment p2's bulldoze holds comes next, and the counter is past it.
    const [heldSeg] = v8Fixture.held.segs;
    const removed = state.undo.flatMap((r) => r.ops).find((op) => op.op === "removeSeg" && op.id === heldSeg);
    expect(removed?.op === "removeSeg" && removed.row.order).toBe(live.length);
    expect(net.segOrderNext).toBe(live.length + 1);
    for (const op of state.undo.flatMap((r) => r.ops)) if (op.op === "addSeg") expect(op.fresh).toBe(false);
    // p2's bulldoze comes back with that number, then p1's upgrade is taken back.
    expect(submit(state, { seq: 1, playerId: "p2", type: "Undo", payload: {} })).toEqual({ ok: true });
    expect(submit(state, { seq: 2, playerId: "p1", type: "Undo", payload: {} })).toEqual({ ok: true });
    // Both read the cells, so they apply a tick apart (`cellCommandsPerTick`, M2 review #147).
    while (state.pending.length > 0) step(state);
    expect(state.undo.map((r) => r.playerId)).toEqual(["p1", "p2"]);
    expect(net.segOrder[heldSeg ?? -1]).toBe(live.length);
    expect(checkRoadNetwork(net, heldIds(state.undo))).toBeNull();
  });

  it("loads the version 9 fixture with unzoned cells along every zonable road", () => {
    const { state, header } = deserialize(fromHex(v9Fixture.hex));
    expect(header.stateVersion).toBe(9);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.cells.zone).toHaveLength(v10Fixture.cells);
    expect(state.cells.zone.every((z) => z === 0) && state.cells.density.every((d) => d === 0)).toBe(true);
    expect(state.cells.offset).toHaveLength(state.roads.segFlags.length + 1);
    expect(heldIds(state.undo)).toEqual(v9Fixture.held);
  });

  it("loads the version 10 fixture with no buildings", () => {
    const { state, header } = deserialize(fromHex(v10Fixture.hex));
    expect(header.stateVersion).toBe(10);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.buildings).toEqual(createBareState(0).buildings);
    expect(heldIds(state.undo)).toEqual(v10Fixture.held);
    expect(Array.from(state.connections)).toEqual(v10Fixture.connections);
  });

  it("loads the version 11 fixture with the back-lot arrays of a through-lot, empty", () => {
    const { state, header } = deserialize(fromHex(v11Fixture.hex));
    expect(header.stateVersion).toBe(11);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.buildings).toEqual(createBareState(0).buildings);
    expect(heldIds(state.undo)).toEqual(v11Fixture.held);
    expect(Array.from(state.connections)).toEqual(v11Fixture.connections);
  });

  it("loads the version 12 fixture, and its grower's plan goes in version 21", () => {
    const { state, header } = deserialize(fromHex(v12Fixture.hex));
    expect(header.stateVersion).toBe(12);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    // Migrated, it is the version 70 fixture.
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v12Fixture.held);
    expect(Array.from(state.connections)).toEqual(v12Fixture.connections);
  });

  it("loads the version 13 fixture with an empty zone journal on every undo record", () => {
    const { state, header } = deserialize(fromHex(v13Fixture.hex));
    expect(header.stateVersion).toBe(13);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.undo.map((r) => [r.playerId, r.type])).toEqual(v14Fixture.undo);
    for (const record of state.undo) expect(record.zones).toEqual(new Int32Array(0));
    expect(heldIds(state.undo)).toEqual(v13Fixture.held);
    expect(Array.from(state.connections)).toEqual(v13Fixture.connections);
    // Its undos still apply: p2's bulldoze, then p1's upgrade.
    expect(submit(state, { seq: 1, playerId: "p2", type: "Undo", payload: {} })).toEqual({ ok: true });
    expect(submit(state, { seq: 2, playerId: "p1", type: "Undo", payload: {} })).toEqual({ ok: true });
  });

  it("loads the version 14 fixture and migrates it, adding only the version, a count of no cell commands, no pops and no centre yet", () => {
    const { state, header } = deserialize(fromHex(v14Fixture.hex));
    expect(header.stateVersion).toBe(14);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    expect(hashState(state)).toBe(v70Fixture.hash);
    const { cellReads, pops, centre, stats, travelReadyAt, demand, ...before } = withoutRebuild(state);
    expect(stats).toEqual(createStats());
    expect(cellReads).toBe(0);
    expect(pops).toEqual(createPops());
    expect(centre).toEqual({ x: 0, z: 0, weight: 0, due: state.tick });
    expect(travelReadyAt).toBe(0);
    expect(demand).toEqual(createDemand());
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, version: 14 })))))))).toBe(v14Fixture.hash);
    for (const record of state.undo) expect(record.stroke).toBeUndefined();
    expect(heldIds(state.undo)).toEqual(v14Fixture.held);
    expect(Array.from(state.connections)).toEqual(v14Fixture.connections);
  });

  it("loads the version 15 fixture unchanged apart from an empty pop table, no centre yet and no travel rebuild under way", () => {
    const { state, header } = deserialize(fromHex(v15Fixture.hex));
    expect(header.stateVersion).toBe(15);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    expect(hashState(state)).toBe(v70Fixture.hash);
    const { pops, centre, stats, travelReadyAt, demand, ...before } = withoutRebuild(state);
    expect(stats).toEqual(createStats());
    expect(centre).toEqual({ x: 0, z: 0, weight: 0, due: state.tick });
    expect(pops).toEqual(createPops());
    expect(pops.sweep).toBe(0);
    expect(travelReadyAt).toBe(0);
    expect(demand).toEqual(createDemand());
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, version: 15 })))))))).toBe(v15Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v15Fixture.held);
    expect(Array.from(state.connections)).toEqual(v15Fixture.connections);
  });

  it("loads the version 16 fixture and migrates it, adding only the version, a city centre due on its tick and statistics with no history", () => {
    const { state, header } = deserialize(fromHex(v16Fixture.hex));
    expect(header.stateVersion).toBe(16);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    expect(hashState(state)).toBe(v70Fixture.hash);
    const { centre, stats, travelReadyAt, demand, ...before } = withoutRebuild(state);
    expect(stats).toEqual(createStats());
    expect(centre).toEqual({ x: 0, z: 0, weight: 0, due: state.tick });
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, version: 16 })))))))).toBe(v16Fixture.hash);
    expect(travelReadyAt).toBe(0);
    expect(demand).toEqual(createDemand());
    expect(heldIds(state.undo)).toEqual(v16Fixture.held);
    expect(Array.from(state.connections)).toEqual(v16Fixture.connections);
  });

  it("loads the version 17 fixture and migrates it, adding only the version, its statistics, counted, with no history, and no travel rebuild under way", () => {
    const { state, header } = deserialize(fromHex(v17Fixture.hex));
    expect(header.stateVersion).toBe(17);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    expect(hashState(state)).toBe(v70Fixture.hash);
    const { stats, travelReadyAt, demand, ...before } = withoutRebuild(state);
    // No buildings and no pops, so every total is 0.
    expect(stats).toEqual(createStats());
    expect(travelReadyAt).toBe(0);
    expect(demand).toEqual(createDemand());
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, version: 17 })))))))).toBe(v17Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v17Fixture.held);
    expect(Array.from(state.connections)).toEqual(v17Fixture.connections);
  });

  it("loads the version 18 fixture and migrates it, adding only the version, no rebuild of the travel times under way and the bars at 0", () => {
    const { state, header } = deserialize(fromHex(v18Fixture.hex));
    expect(header.stateVersion).toBe(18);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    expect(hashState(state)).toBe(v70Fixture.hash);
    const { travelReadyAt, demand, ...before } = withoutRebuild(state);
    expect(travelReadyAt).toBe(0);
    expect(demand).toEqual(createDemand());
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, version: 18 })))))))).toBe(v18Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v18Fixture.held);
    expect(Array.from(state.connections)).toEqual(v18Fixture.connections);
  });

  it("loads the version 19 fixture and migrates it to version 70, adding only the version and the demand bars, all at 0, dropping the grower's plan and adding the plan of arrivals", () => {
    const { state, header } = deserialize(fromHex(v19Fixture.hex));
    expect(header.stateVersion).toBe(19);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    const { demand, ...before } = withoutRebuild(state);
    expect(demand).toEqual(createDemand());
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...before, version: 19 })))))))).toBe(v19Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v19Fixture.held);
    expect(Array.from(state.connections)).toEqual(v19Fixture.connections);
  });

  it("loads the version 20 fixture and migrates it to version 70, dropping only the grower's plan and adding the plan of arrivals", () => {
    const { state, header } = deserialize(fromHex(v20Fixture.hex));
    expect(header.stateVersion).toBe(20);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect("growth" in state).toBe(false);
    expect(hashState(beforeRoadTypes(withPlan(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 20 })))))))).toBe(v20Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v20Fixture.held);
    expect(Array.from(state.connections)).toEqual(v20Fixture.connections);
  });

  it("loads the version 21 fixture and migrates it to version 70, adding only the plan of arrivals, at 0", () => {
    const { state, header } = deserialize(fromHex(v21Fixture.hex));
    expect(header.stateVersion).toBe(21);
    expect(state.version).toBe(70);
    expect(state.pops.owed).toBe(0);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(withoutOwed(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 21 })))))))).toBe(v21Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v21Fixture.held);
    expect(Array.from(state.connections)).toEqual(v21Fixture.connections);
  });

  it("loads the version 22 fixture and migrates it to version 70, adding only the days low, no plan of departures, the residents' summed satisfaction and the bar's satisfaction part", () => {
    const { state, header } = deserialize(fromHex(v22Fixture.hex));
    expect(header.stateVersion).toBe(22);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.pops.leaveScore).toBe(NO_LEAVING);
    expect(state.pops.leaveAtScore).toBe(0);
    expect(state.stats.totals["residentSatisfaction"]).toBe(0);
    expect(state.stats.history["residentSatisfaction"]?.length).toBe(state.stats.history["population"]?.length);
    expect(state.demand.residential.parts["satisfaction"]).toBe(0);
    expect(hashState(beforeRoadTypes(withoutSatisfaction(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 22 })))))))).toBe(v22Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v22Fixture.held);
    expect(Array.from(state.connections)).toEqual(v22Fixture.connections);
  });

  it("loads the version 23 fixture and migrates it to version 70, adding only the tick each building became what it is", () => {
    const { state, header } = deserialize(fromHex(v23Fixture.hex));
    expect(header.stateVersion).toBe(23);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.buildings.statusSince).toEqual(new Float64Array(0));
    expect(hashState(beforeRoadTypes(withoutVacancy(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 23 })))))))).toBe(v23Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v23Fixture.held);
    expect(Array.from(state.connections)).toEqual(v23Fixture.connections);
  });

  it("loads the version 24 fixture and migrates it to version 70, adding only an empty queue of displaced pops", () => {
    const { state, header } = deserialize(fromHex(v24Fixture.hex));
    expect(header.stateVersion).toBe(24);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.pops.displaced).toEqual(new Int32Array(0));
    expect(hashState(beforeRoadTypes(withoutDisplaced(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 24 })))))))).toBe(v24Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v24Fixture.held);
    expect(Array.from(state.connections)).toEqual(v24Fixture.connections);
  });

  it("loads the version 25 fixture and migrates it to version 70, adding only no buildings redeveloped today", () => {
    const { state, header } = deserialize(fromHex(v25Fixture.hex));
    expect(header.stateVersion).toBe(25);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.redevelopedToday).toBe(0);
    expect(hashState(beforeRoadTypes(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 25 }))))))).toBe(v25Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v25Fixture.held);
    expect(Array.from(state.connections)).toEqual(v25Fixture.connections);
  });

  it("loads the version 26 fixture and migrates it to version 70, adding only no last travel-time table", () => {
    const { state, header } = deserialize(fromHex(v26Fixture.hex));
    expect(header.stateVersion).toBe(26);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.travelLast).toBeNull();
    expect(hashState(beforeRoadTypes(withoutTravelLast(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 26 })))))).toBe(v26Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v26Fixture.held);
    expect(Array.from(state.connections)).toEqual(v26Fixture.connections);
  });

  it("loads the version 27 fixture and migrates it to version 70, adding only strip tiers that front no block, and no days of grace", () => {
    const { state, header } = deserialize(fromHex(v27Fixture.hex));
    expect(header.stateVersion).toBe(27);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    for (let seg = 0; seg < state.roads.segFlags.length; seg++) {
      const want = isSegment(state.roads, seg) ? NO_TIER : 0;
      expect([state.roads.segTierL[seg], state.roads.segTierR[seg]]).toEqual([want, want]);
    }
    expect(hashState(beforeRoadTypes(withoutGrace(withoutTiers({ ...withoutRebuild(state), version: 27 }))))).toBe(v27Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v27Fixture.held);
    expect(Array.from(state.connections)).toEqual(v27Fixture.connections);
  });

  it("loads the version 28 fixture and migrates it to version 70, adding only no days of grace and no unemployed newcomers", () => {
    const { state, header } = deserialize(fromHex(v28Fixture.hex));
    expect(header.stateVersion).toBe(28);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(Array.from(state.pops.graceDays).every((d) => d === 0)).toBe(true);
    expect(state.pops.graceDays.length).toBe(state.pops.flags.length);
    expect(state.stats.totals["workersUnemployedNew"]).toBe(0);
    expect(state.stats.history["workersUnemployedNew"]?.length).toBe(state.stats.history["population"]?.length);
    expect(Array.from(state.stats.history["workersUnemployedNew"] ?? []).every((n) => n === 0)).toBe(true);
    expect(hashState(beforeRoadTypes(withoutGrace({ ...withoutRebuild(state), version: 28 })))).toBe(v28Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v28Fixture.held);
    expect(Array.from(state.connections)).toEqual(v28Fixture.connections);
  });

  it("loads the version 29 fixture and migrates it to version 70, adding only the starting grant, an empty ledger and money series of zeros", () => {
    const { state, header } = deserialize(fromHex(v29Fixture.hex));
    expect(header.stateVersion).toBe(29);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.budget.treasury).toBe(ECONOMY.startingGrant);
    expect(state.budget.opening).toBe(ECONOMY.startingGrant);
    expect(Array.from(state.budget.month).every((n) => n === 0)).toBe(true);
    expect(Array.from(state.budget.lastMonth).every((n) => n === 0)).toBe(true);
    for (const name of MONEY_SERIES) {
      expect(state.stats.money[name].length).toBe(state.stats.history["population"]?.length);
      expect(Array.from(state.stats.money[name]).every((n) => n === 0)).toBe(true);
    }
    expect(hashState(beforeRoadTypes(withoutMoney({ ...withoutRebuild(state), version: 29 })))).toBe(v29Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v29Fixture.held);
    expect(Array.from(state.connections)).toEqual(v29Fixture.connections);
  });

  it("loads the version 30 fixture and migrates it to version 70, adding only no money moved by its log entries and undo records", () => {
    const { state, header } = deserialize(fromHex(v30Fixture.hex));
    expect(header.stateVersion).toBe(30);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.logSpent).toEqual(state.log.map(() => 0));
    expect(state.undo.length).toBeGreaterThan(0);
    for (const record of state.undo) expect(record.spent).toBe(0);
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutSpending({ ...withoutRebuild(withoutFares(state)), version: 30 }))))).toBe(v30Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v30Fixture.held);
    expect(Array.from(state.connections)).toEqual(v30Fixture.connections);
  });

  it("loads the version 31 fixture and migrates it to version 70, adding only each demand bar's waiting part, at 0, and the development charges", () => {
    const { state, header } = deserialize(fromHex(v31Fixture.hex));
    expect(header.stateVersion).toBe(31);
    expect(state.version).toBe(SNAPSHOT_VERSION);
    expect(hashState(state)).toBe(v70Fixture.hash);
    for (const bar of DEMAND_BARS) expect(state.demand[bar].parts[WAITING_PART[bar]]).toBe(0);
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutWaiting({ ...withoutRebuild(withoutFares(state)), version: 31 }))))).toBe(v31Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v31Fixture.held);
    expect(Array.from(state.connections)).toEqual(v31Fixture.connections);
  });

  it("loads the version 32 fixture and migrates it to version 70, adding only the development charges at their defaults and an empty mixed charge line", () => {
    const { state, header } = deserialize(fromHex(v32Fixture.hex));
    expect(header.stateVersion).toBe(32);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(Array.from(state.budget.chargeRates)).toEqual(CHARGE_ZONES.map((zone) => ECONOMY.developmentCharges[zone].default));
    expect(state.budget.month[LINE.chargeMixed]).toBe(0);
    expect(state.budget.lastMonth[LINE.chargeMixed]).toBe(0);
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutCharges({ ...withoutRebuild(withoutFares(state)), version: 32 }))))).toBe(v32Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v32Fixture.held);
    expect(Array.from(state.connections)).toEqual(v32Fixture.connections);
  });

  it("loads the version 33 fixture and migrates it to version 70, adding only no expropriations, no building paid for and undo records that took none", () => {
    const { state, header } = deserialize(fromHex(v33Fixture.hex));
    expect(header.stateVersion).toBe(33);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.expropriations).toEqual([]);
    expect(state.buildings.paid.every((p) => p === 0)).toBe(true);
    for (const record of state.undo) expect(record.took).toBe(0);
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutExpropriations({ ...withoutRebuild(state), version: 33 }))))).toBe(v33Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v33Fixture.held);
    expect(Array.from(state.connections)).toEqual(v33Fixture.connections);
  });

  it("loads the version 34 fixture and migrates it to version 70, adding only each demand bar's tax part, at 0", () => {
    const { state, header } = deserialize(fromHex(v34Fixture.hex));
    expect(header.stateVersion).toBe(34);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    for (const bar of DEMAND_BARS) expect(state.demand[bar].parts["tax"]).toBe(0);
    for (const bar of DEMAND_BARS) expect(Object.keys(state.demand[bar].parts)).toEqual([...DEMAND_PARTS[bar]]);
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutTax({ ...withoutRebuild(state), version: 34 }))))).toBe(v34Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v34Fixture.held);
    expect(Array.from(state.connections)).toEqual(v34Fixture.connections);
  });

  it("loads the version 35 fixture and migrates it to version 70, adding only pops with no displacement mark and no milestones", () => {
    const { state, header } = deserialize(fromHex(v35Fixture.hex));
    expect(header.stateVersion).toBe(35);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.pops.displacedBy).toEqual(new Uint8Array(state.pops.flags.length));
    expect(state.pops.displacedTick).toEqual(new Int32Array(state.pops.flags.length));
    expect(state.pops.displacedWith).toEqual(new Uint16Array(state.pops.flags.length));
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutDisplacedMarks({ ...withoutRebuild(state), version: 35 }))))).toBe(v35Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v35Fixture.held);
    expect(Array.from(state.connections)).toEqual(v35Fixture.connections);
  });

  it("loads the version 36 fixture and migrates it to version 70, adding only the milestones its highest population passed, none", () => {
    const { state, header } = deserialize(fromHex(v36Fixture.hex));
    expect(header.stateVersion).toBe(36);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.milestones).toEqual(new Int32Array(0));
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutMilestones({ ...withoutRebuild(state), version: 36 }))))).toBe(v36Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v36Fixture.held);
    expect(Array.from(state.connections)).toEqual(v36Fixture.connections);
  });

  it("loads the version 37 fixture and migrates it to version 70, adding only no loans", () => {
    const { state, header } = deserialize(fromHex(v37Fixture.hex));
    expect(header.stateVersion).toBe(37);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.budget.loans).toEqual(new Float64Array(0));
    expect(state.budget.nextLoan).toBe(0);
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutLoans({ ...withoutRebuild(state), version: 37 }))))).toBe(v37Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v37Fixture.held);
    expect(Array.from(state.connections)).toEqual(v37Fixture.connections);
  });

  it("loads the version 38 fixture and migrates it to version 70, changing only the version and its tax rates", () => {
    const { state, header } = deserialize(fromHex(v38Fixture.hex));
    expect(header.stateVersion).toBe(38);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutPlans({ ...withoutRebuild(state), version: 38 }))))).toBe(v38Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v38Fixture.held);
    expect(Array.from(state.connections)).toEqual(v38Fixture.connections);
  });

  it("loads the version 39 fixture and migrates it to version 70, moving only its tax rates at the defaults before M4-19 to M4-19's", () => {
    const { state, header } = deserialize(fromHex(v39Fixture.hex));
    expect(header.stateVersion).toBe(39);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(atRatesBeforeM419(withoutPlans({ ...withoutRebuild(state), version: 39 }))))).toBe(v39Fixture.hash);
    // The rates it moves to are today's defaults, so an old city and a new one start the same.
    expect(Array.from(state.budget.taxRates)).toEqual(ECONOMY_SLIDERS.map((slider) => ECONOMY.taxRates[slider].default));
    expect(heldIds(state.undo)).toEqual(v39Fixture.held);
    expect(Array.from(state.connections)).toEqual(v39Fixture.connections);
  });

  it("keeps a tax rate the player moved off its old default when it migrates to version 40", () => {
    const { state } = deserialize(fromHex(v40Fixture.hex));
    const v39 = { ...withoutRebuild(state), version: 39, budget: { ...state.budget, taxRates: Float64Array.from([0.01, 0.03, 0.005, 0.01]) } };
    const migrated = migrateState(v39 as unknown as { version: unknown } & Record<string, unknown>);
    expect(Array.from(migrated.budget.taxRates)).toEqual([0.0165, 0.03, 0.005, 0.018]);
  });

  it("loads the version 40 fixture and migrates it to version 70, adding only an empty plan list", () => {
    const { state, header } = deserialize(fromHex(v40Fixture.hex));
    expect(header.stateVersion).toBe(40);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(state.plans).toEqual(createPlans());
    expect(hashState(beforeRoadTypes(withoutPlans({ ...withoutRebuild(state), version: 40 })))).toBe(v40Fixture.hash);
    expect(state.jobs).toEqual(createJobs());
    expect(heldIds(state.undo)).toEqual(v40Fixture.held);
    expect(Array.from(state.connections)).toEqual(v40Fixture.connections);
  });

  it("loads the version 41 fixture and migrates it to version 70, adding only the version, no background jobs and no traffic", () => {
    const { state, header } = deserialize(fromHex(v41Fixture.hex));
    expect(header.stateVersion).toBe(41);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(withoutJobs({ ...withoutRebuild(state), version: 41 })))).toBe(v41Fixture.hash);
    // No job in flight, and the test job never asked for.
    expect(state.jobs).toEqual(createJobs());
    expect(Object.keys(state).at(-13)).toBe("jobs");
    expect(heldIds(state.undo)).toEqual(v41Fixture.held);
    expect(Array.from(state.connections)).toEqual(v41Fixture.connections);
  });

  it("loads the version 42 fixture and migrates it to version 70, adding only the version and no traffic", () => {
    const { state, header } = deserialize(fromHex(v42Fixture.hex));
    expect(header.stateVersion).toBe(42);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    // Nothing but the version: no record could hold a built plan before it (M5-03).
    expect(hashState(beforeRoadTypes(withoutTraffic({ ...withoutRebuild(state), version: 42 })))).toBe(v42Fixture.hash);
    expect(state.undo.every((r) => r.built === undefined)).toBe(true);
    expect(heldIds(state.undo)).toEqual(v42Fixture.held);
    expect(Array.from(state.connections)).toEqual(v42Fixture.connections);
  });

  it("loads the version 43 fixture and migrates it to version 70, adding only the traffic, with none landed", () => {
    const { state, header } = deserialize(fromHex(v43Fixture.hex));
    expect(header.stateVersion).toBe(43);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(withoutTraffic({ ...withoutRebuild(state), version: 43 })))).toBe(v43Fixture.hash);
    // Every segment empty at its free-flow time, stamped 0, and no assignment landed.
    expect(state.traffic).toEqual(createTraffic(state.roads.segFlags.length));
    expect(state.traffic.stamp.length).toBe(state.roads.segFlags.length);
    expect(Object.keys(state).at(-12)).toBe("traffic");
    expect(heldIds(state.undo)).toEqual(v43Fixture.held);
    expect(Array.from(state.connections)).toEqual(v43Fixture.connections);
  });

  it("loads the version 44 fixture and migrates it to version 70, adding only the zones' empty figures and a freight delay part at 0 before each tax part, and no commutes", () => {
    const { state, header } = deserialize(fromHex(v44Fixture.hex));
    expect(header.stateVersion).toBe(44);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(withoutFreightDelay({ ...withoutRebuild(state), version: 44 })))).toBe(v44Fixture.hash);
    expect(state.traffic).toEqual(createTraffic(state.roads.segFlags.length));
    expect(Object.keys(state.demand.commercial.parts)).toEqual(["spendingPower", "availableWorkers", "shopSurplus", "freightDelay", "tax", "jobsOpen"]);
    expect(Object.keys(state.demand.industrial.parts)).toEqual(["unemployedWorkers", "imports", "openOfficeJobs", "freightDelay", "tax", "outsideRoute", "jobsOpen"]);
    expect(state.demand.commercial.parts["freightDelay"]).toBe(0);
    expect(state.demand.industrial.parts["freightDelay"]).toBe(0);
    expect(heldIds(state.undo)).toEqual(v44Fixture.held);
    expect(Array.from(state.connections)).toEqual(v44Fixture.connections);
  });

  it("loads the version 45 fixture and migrates it to version 70, adding only the commutes, none of them", () => {
    const { state, header } = deserialize(fromHex(v45Fixture.hex));
    expect(header.stateVersion).toBe(45);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(withoutCommutes({ ...withoutRebuild(state), version: 45 })))).toBe(v45Fixture.hash);
    // No pop has a commute, the totals of them are 0 with a history of zeros, the bar's part is 0, and the table has no copy.
    expect(state.pops.commute).toEqual(new Uint16Array(state.pops.flags.length));
    expect(state.stats.totals["commuteSeconds"]).toBe(0);
    expect(state.stats.totals["commuteWorkers"]).toBe(0);
    expect(state.stats.history["commuteSeconds"]).toEqual(new Int32Array(state.stats.history["population"]?.length ?? 0));
    expect(state.demand.residential.parts["commute"]).toBe(0);
    expect(Object.keys(state.demand.residential.parts)).toEqual(["openJobs", "unemployment", "satisfaction", "commute", "tax", "outsidePull", "homesFilling"]);
    expect(state.travelBasis).toBeNull();
    expect(Object.keys(state).at(-11)).toBe("travelBasis");
    expect(heldIds(state.undo)).toEqual(v45Fixture.held);
    expect(Array.from(state.connections)).toEqual(v45Fixture.connections);
  });

  it("loads the version 46 fixture and migrates it to version 70, adding only the traffic figures' directions, none landed", () => {
    const { state, header } = deserialize(fromHex(v46Fixture.hex));
    expect(header.stateVersion).toBe(46);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(withoutDirections({ ...withoutRebuild(state), version: 46 })))).toBe(v46Fixture.hash);
    // No assignment has landed: the figures are by segment, period and direction, and the table has no copy.
    expect(state.traffic.from).toBe(-1);
    expect(state.traffic.volume.length % TRAFFIC_FIGURES).toBe(0);
    expect(state.travelBasis).toBeNull();
    expect(heldIds(state.undo)).toEqual(v46Fixture.held);
    expect(Array.from(state.connections)).toEqual(v46Fixture.connections);
  });

  it("loads the version 47 fixture and migrates it to version 70, changing only the version and adding which job last routed each period, none, with no job in flight", () => {
    const { state, header } = deserialize(fromHex(v47Fixture.hex));
    expect(header.stateVersion).toBe(47);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(Array.from(state.traffic.periodFrom)).toEqual([-1, -1, -1, -1]);
    expect(hashState(beforeRoadTypes(withoutPeriodFrom({ ...withoutRebuild(state), version: 47 })))).toBe(v47Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v47Fixture.held);
    expect(Array.from(state.connections)).toEqual(v47Fixture.connections);
  });

  it("loads the version 48 fixture and migrates it to version 70, adding only which job last routed each period, with no job in flight (#569)", () => {
    const { state, header } = deserialize(fromHex(v48Fixture.hex));
    expect(header.stateVersion).toBe(48);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes({ ...withoutRebuild(state), version: 49 }))).toBe(v49Fixture.hash);
    expect(hashState(beforeRoadTypes(withoutPeriodFrom({ ...withoutRebuild(state), version: 48 })))).toBe(v48Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v48Fixture.held);
    expect(Array.from(state.connections)).toEqual(v48Fixture.connections);
  });

  it("loads the version 49 fixture and migrates it to version 70, with no rebuild start and nothing dirty (#605)", () => {
    const { state, header } = deserialize(fromHex(v49Fixture.hex));
    expect(header.stateVersion).toBe(49);
    expect(state.version).toBe(70);
    expect([state.travelStart, state.travelDirty, state.travelGraph]).toEqual([-1, false, null]);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes({ ...withoutRebuild(state), version: 49 }))).toBe(v49Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v49Fixture.held);
    expect(Array.from(state.connections)).toEqual(v49Fixture.connections);
  });

  it("loads the version 50 fixture and migrates it to version 70, moving only the version: it has no buildings for the new road widths to take (#812)", () => {
    const snapshot = deserialize(fromHex(v50Fixture.hex));
    const { state, header } = snapshot;
    expect(header.stateVersion).toBe(50);
    expect(state.version).toBe(70);
    expect(snapshot.removedForWidths).toBe(0);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(beforeRoadTypes(state, 50))).toBe(v50Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v50Fixture.held);
    expect(Array.from(state.connections)).toEqual(v50Fixture.connections);
  });

  it("loads the version 51 fixture and migrates it to version 70, adding only an empty table of custom road types (#817)", () => {
    const snapshot = deserialize(fromHex(v51Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(51);
    expect(snapshot.state.version).toBe(70);
    expect(snapshot.removedForWidths).toBe(0);
    expect(snapshot.state.roads.types).toEqual(createRoadTypeTable());
    expect(hashState(snapshot.state)).toBe(v70Fixture.hash);
    expect(hashState(withoutTrade(snapshot.state, 52))).toBe(v52Fixture.hash);
    expect(hashState(beforeRoadTypes(snapshot.state, 51))).toBe(v51Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v51Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v51Fixture.connections);
  });

  it("loads the version 52 fixture and migrates it to version 70, adding only the daily balance, with no figures, and a history of its shares (#948)", () => {
    const snapshot = deserialize(fromHex(v52Fixture.hex));
    const { state } = snapshot;
    expect(snapshot.header.stateVersion).toBe(52);
    expect(state.version).toBe(70);
    expect(state.traffic.trade.length).toBe(0);
    expect(state.traffic.tradeTotals.length).toBe(0);
    expect(state.stats.trade.materialsImported.length).toBe(state.stats.history["population"]?.length);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutTrade(state, 52))).toBe(v52Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v52Fixture.held);
    expect(Array.from(state.connections)).toEqual(v52Fixture.connections);
  });

  it("loads the version 53 fixture and migrates it to version 70, adding only a factory as the kind of industry built last (#948)", () => {
    const snapshot = deserialize(fromHex(v53Fixture.hex));
    const { state } = snapshot;
    expect(snapshot.header.stateVersion).toBe(53);
    expect(state.version).toBe(70);
    expect(state.lastIndustry).toBe("factory");
    expect(Object.keys(state).at(-7)).toBe("lastIndustry");
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutLastIndustry(state, 53))).toBe(v53Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v53Fixture.held);
    expect(Array.from(state.connections)).toEqual(v53Fixture.connections);
  });

  it("loads the version 54 fixture and migrates it to version 70, replacing only the industrial bar's goods part with an imports part at 0 (#956)", () => {
    const snapshot = deserialize(fromHex(v54Fixture.hex));
    const { state } = snapshot;
    expect(snapshot.header.stateVersion).toBe(54);
    expect(state.version).toBe(70);
    expect(Object.keys(state.demand.industrial.parts)).toEqual(["unemployedWorkers", "imports", "openOfficeJobs", "freightDelay", "tax", "outsideRoute", "jobsOpen"]);
    expect(state.demand.industrial.parts["imports"]).toBe(0);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutImports(state, 54))).toBe(v54Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v54Fixture.held);
    expect(Array.from(state.connections)).toEqual(v54Fixture.connections);
  });

  it("loads the version 55 fixture and migrates it to version 70, adding only each period's age, all at zero, and no road change (#952)", () => {
    const snapshot = deserialize(fromHex(v55Fixture.hex));
    const { state } = snapshot;
    expect(snapshot.header.stateVersion).toBe(55);
    expect(state.version).toBe(70);
    expect(Array.from(state.traffic.blendAge)).toEqual([0, 0, 0, 0]);
    expect(state.traffic.blendFrom).toBe(-1);
    // At the end of the traffic, where a city made today holds them.
    expect(Object.keys(state.traffic).slice(-9, -7)).toEqual(["blendAge", "blendFrom"]);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutBlendAge(state, 55))).toBe(v55Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v55Fixture.held);
    expect(Array.from(state.connections)).toEqual(v55Fixture.connections);
  });

  it("loads the version 56 fixture and migrates it to version 70, adding only no junction factors, which read 1 (#953)", () => {
    const snapshot = deserialize(fromHex(v56Fixture.hex));
    const { state } = snapshot;
    expect(snapshot.header.stateVersion).toBe(56);
    expect(state.version).toBe(70);
    expect(state.traffic.junctionFactor).toEqual(new Uint16Array(0));
    expect(state.traffic.routedFactor).toEqual(new Uint16Array(0));
    // At the end of the traffic, where a city made today holds them.
    expect(Object.keys(state.traffic).slice(-7, -5)).toEqual(["junctionFactor", "routedFactor"]);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutJunctionFactors(state, 56))).toBe(v56Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v56Fixture.held);
    expect(Array.from(state.connections)).toEqual(v56Fixture.connections);
    // Its next job routes on the flat delays.
    const work = prepareAssignment(assignmentInput(state, [MORNING_PEAK]));
    expect(work.input.junctionFactor.length).toBe(0);
    expect(junctionDelays(state.roads).some((d) => d > 0)).toBe(true);
    expect(passCosts(work)).toEqual(wayCosts(work, work.input.time));
  });

  it("loads the version 57 fixture and migrates it, adding earlier passes like the last, with no weight (#1001)", () => {
    const snapshot = deserialize(fromHex(v57Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(57);
    expect(snapshot.state.version).toBe(70);
    // Before the delay spilled back (version 59), at the end of the traffic, where a city made today holds them.
    expect(Object.keys(snapshot.state.traffic).slice(-5, -2)).toEqual(["routedEarlier", "routedEarliest", "passWeight"]);
    expect(snapshot.state.traffic.routedEarlier).toEqual(snapshot.state.traffic.routed);
    expect(snapshot.state.traffic.routedEarliest).toEqual(snapshot.state.traffic.routed);
    expect(hashState(withoutSpill(snapshot.state, 58))).toBe(v58Fixture.hash);
    expect(hashState(withoutEarlierPasses(snapshot.state, 57))).toBe(v57Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v57Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v57Fixture.connections);
  });

  it("loads the version 58 fixture and migrates it to version 70, adding only no delay spilled back, which reads 0 (#954)", () => {
    const snapshot = deserialize(fromHex(v58Fixture.hex));
    const { state } = snapshot;
    expect(snapshot.header.stateVersion).toBe(58);
    expect(state.version).toBe(70);
    expect(state.traffic.spill).toEqual(new Uint16Array(0));
    // At the end of the traffic, where a city made today holds it.
    expect(Object.keys(state.traffic).slice(-2, -1)).toEqual(["spill"]);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutSpill(state, 58))).toBe(v58Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v58Fixture.held);
    expect(Array.from(state.connections)).toEqual(v58Fixture.connections);
    // Its next job routes on the BPR times alone: it reads no delay spilled back.
    expect(assignmentInput(state, [MORNING_PEAK]).heldSpill.length).toBe(0);
  });

  it("loads the version 59 fixture and migrates it to version 70, changing only the version: it has no switched junction and no factors (#1031)", () => {
    const { state, header } = deserialize(fromHex(v59Fixture.hex));
    expect(header.stateVersion).toBe(59);
    expect(state.version).toBe(70);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutStops(state, 59))).toBe(v59Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v59Fixture.held);
    expect(Array.from(state.connections)).toEqual(v59Fixture.connections);
  });

  it("loads the version 60 fixture and migrates it to version 70, adding only the version, no bus stops and no bus lines, last (#1057, #1058)", () => {
    const { state, header } = deserialize(fromHex(v60Fixture.hex));
    expect(header.stateVersion).toBe(60);
    expect(state.version).toBe(70);
    expect(state.stops).toEqual(createStops());
    expect(Object.keys(state).slice(-6)).toEqual(["stops", "lines", "linePaths", "busTrips", "lineCrowds", "bikeTrips"]);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutStops(state, 60))).toBe(v60Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v60Fixture.held);
    expect(Array.from(state.connections)).toEqual(v60Fixture.connections);
  });

  it("loads the version 61 fixture and migrates it to version 70, adding only the version and no bus lines, last (#1058)", () => {
    const { state, header } = deserialize(fromHex(v61Fixture.hex));
    expect(header.stateVersion).toBe(61);
    expect(state.version).toBe(70);
    expect(state.lines).toEqual(createLines());
    expect(Object.keys(state).at(-5)).toBe("lines");
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutLines(state, 61))).toBe(v61Fixture.hash);
    expect(hashState(withoutModeTrips(state, 62))).toBe(v62Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v61Fixture.held);
    expect(Array.from(state.connections)).toEqual(v61Fixture.connections);
  });

  it("loads the version 62 fixture and migrates it to version 70, adding only the version and no trips by mode (#1061)", () => {
    const { state, header } = deserialize(fromHex(v62Fixture.hex));
    expect(header.stateVersion).toBe(62);
    expect(state.version).toBe(70);
    expect(state.traffic.modeTrips).toEqual(new Float64Array(0));
    expect(Object.keys(state.traffic).at(-1)).toBe("modeTrips");
    expect(Object.keys(state.stats).at(-1)).toBe("modes");
    expect(state.stats.modes.walkingShare.length).toBe(state.stats.history["population"]?.length);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withoutModeTrips(state, 62))).toBe(v62Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v62Fixture.held);
    expect(Array.from(state.connections)).toEqual(v62Fixture.connections);
  });

  it("loads the version 63 fixture and migrates it to version 70, changing only the version and the width of its node flags (#1098)", () => {
    const { state, header } = deserialize(fromHex(v63Fixture.hex));
    expect(header.stateVersion).toBe(63);
    expect(state.version).toBe(70);
    expect(state.roads.nodeFlags).toBeInstanceOf(Int32Array);
    expect(hashState(state)).toBe(v70Fixture.hash);
    expect(hashState(withByteNodeFlags(withoutLinePaths(state), 63))).toBe(v63Fixture.hash);
    expect(heldIds(state.undo)).toEqual(v63Fixture.held);
    expect(Array.from(state.connections)).toEqual(v63Fixture.connections);
  });

  it("loads the version 64 fixture and migrates it to version 70, adding only the version and no paths for its bus lines, last (#1062)", () => {
    const snapshot = deserialize(fromHex(v64Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(64);
    expect(snapshot.state.version).toBe(70);
    expect(snapshot.state.linePaths).toEqual(createLinePaths());
    expect(Object.keys(snapshot.state).at(-4)).toBe("linePaths");
    expect(hashState(snapshot.state)).toBe(v70Fixture.hash);
    expect(hashState(withoutLinePaths(snapshot.state, 64))).toBe(v64Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v64Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v64Fixture.connections);
  });

  it("loads the version 65 fixture and migrates it to version 70, adding only the version, no riders on its line paths and no bus trips, last (#1063)", () => {
    const snapshot = deserialize(fromHex(v65Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(65);
    expect(snapshot.state.version).toBe(70);
    expect(snapshot.state.busTrips).toEqual(createBusTrips());
    expect(snapshot.state.linePaths.riders).toEqual(new Float64Array(0));
    expect(Object.keys(snapshot.state).at(-3)).toBe("busTrips");
    expect(hashState(snapshot.state)).toBe(v70Fixture.hash);
    expect(hashState(withoutBusTrips(snapshot.state, 65))).toBe(v65Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v65Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v65Fixture.connections);
  });

  it("loads the version 66 fixture and migrates it to version 70, adding only the version and no crowding on its bus lines, last (#1064)", () => {
    const snapshot = deserialize(fromHex(v66Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(66);
    expect(snapshot.state.version).toBe(70);
    expect(snapshot.state.lineCrowds).toEqual(createLineCrowds());
    expect(Object.keys(snapshot.state).at(-2)).toBe("lineCrowds");
    expect(hashState(snapshot.state)).toBe(v70Fixture.hash);
    expect(hashState(withoutLineCrowds(snapshot.state, 66))).toBe(v66Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v66Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v66Fixture.connections);
  });

  it("loads the version 67 fixture and migrates it to version 70, adding only the version and no station building for any stop (#1079)", () => {
    const snapshot = deserialize(fromHex(v67Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(67);
    expect(snapshot.state.version).toBe(70);
    expect(Array.from(snapshot.state.stops.building)).toEqual(new Array(snapshot.state.stops.building.length).fill(-1));
    expect(hashState(withoutFares(snapshot.state, 68))).toBe(v68Fixture.hash);
    expect(hashState(withoutStations(snapshot.state, 67))).toBe(v67Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v67Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v67Fixture.connections);
  });

  it("loads the version 68 fixture and migrates it to version 70, adding only the version, the two transit lines at 0 in their places, the fare at its default and no money by line, last (#1066)", () => {
    const snapshot = deserialize(fromHex(v68Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(68);
    expect(snapshot.state.version).toBe(70);
    const { budget } = snapshot.state;
    expect(budget.fare).toBe(ECONOMY.transit.fareCents);
    expect(Object.keys(budget).slice(-3)).toEqual(["fare", "lineMonth", "lineLastMonth"]);
    expect(budget.lineMonth).toEqual(new Float64Array(0));
    expect(budget.month[LINE.transitFares]).toBe(0);
    expect(budget.month[LINE.transitOperating]).toBe(0);
    expect(budget.lastMonth[LINE.transitFares]).toBe(0);
    expect(budget.lastMonth[LINE.transitOperating]).toBe(0);
    expect(hashState(snapshot.state)).toBe(v70Fixture.hash);
    expect(hashState(withoutFares(snapshot.state, 68))).toBe(v68Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v68Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v68Fixture.connections);
  });

  it("loads the version 69 fixture and migrates it to version 70, adding only the version, no trips by bike, last, and no bike rows in its travel table (#1065)", () => {
    const snapshot = deserialize(fromHex(v69Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(69);
    expect(snapshot.state.version).toBe(70);
    expect(snapshot.state.bikeTrips).toEqual(createBikeTrips());
    expect(Object.keys(snapshot.state).at(-1)).toBe("bikeTrips");
    expect(hashState(snapshot.state)).toBe(v70Fixture.hash);
    expect(hashState(withoutBikeTrips(snapshot.state, 69))).toBe(v69Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v69Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v69Fixture.connections);
  });

  it("loads the version 70 fixture to its recorded hash", () => {
    const snapshot = deserialize(fromHex(v70Fixture.hex));
    expect(snapshot.header.stateVersion).toBe(70);
    expect(hashState(snapshot.state)).toBe(v70Fixture.hash);
    expect(heldIds(snapshot.state.undo)).toEqual(v70Fixture.held);
    expect(Array.from(snapshot.state.connections)).toEqual(v70Fixture.connections);
  });

  it("refuses a save whose loans are not whole loans, owing whole dollars within their terms", () => {
    // One good loan: id 0, taken on tick 0, $1,000 at 4% over 120 months, 120 left, $1,000 owed, $10 a month.
    const good = [0, 0, 1000, 0.04, 120, 120, 1000, 10];
    const breaks: ((b: Record<string, unknown>) => void)[] = [
      (b) => delete b["loans"],
      (b) => delete b["nextLoan"],
      (b) => (b["loans"] = [...good]),
      (b) => (b["loans"] = Float64Array.from(good.slice(0, 7))),
      (b) => (b["loans"] = Float64Array.from(good)),
      (b) => ((b["loans"] = Float64Array.from([...good, ...good])), (b["nextLoan"] = 2)),
      (b) => ((b["loans"] = Float64Array.from(good.map((n, i) => (i === 6 ? 0.5 : n)))), (b["nextLoan"] = 1)),
      (b) => ((b["loans"] = Float64Array.from(good.map((n, i) => (i === 6 ? 0 : n)))), (b["nextLoan"] = 1)),
      (b) => ((b["loans"] = Float64Array.from(good.map((n, i) => (i === 5 ? 121 : n)))), (b["nextLoan"] = 1)),
      (b) => ((b["loans"] = Float64Array.from(good.map((n, i) => (i === 3 ? 2 : n)))), (b["nextLoan"] = 1)),
      (b) => (b["nextLoan"] = -1),
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v38Fixture.hex));
      breakIt(state.budget as unknown as Record<string, unknown>);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/treasury and ledger/);
    }
    const { state } = deserialize(fromHex(v38Fixture.hex));
    state.budget.loans = Float64Array.from(good);
    state.budget.nextLoan = 1;
    expect(deserialize(serialize(state)).state.budget.loans).toEqual(Float64Array.from(good));
  });

  it("refuses a save whose milestones reached are not ticks of its past, or more than there are", () => {
    const breaks: ((s: Record<string, unknown>) => void)[] = [
      (s) => delete s["milestones"],
      (s) => (s["milestones"] = [0]),
      (s) => (s["milestones"] = Int32Array.from([1_000_000])),
      (s) => (s["milestones"] = new Int32Array(MILESTONES.length + 1)),
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v37Fixture.hex));
      breakIt(state as unknown as Record<string, unknown>);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/milestones reached/);
    }
  });

  it("refuses a save whose development charges are not one whole dollar rate per zone", () => {
    const breaks: ((budget: Record<string, unknown>) => void)[] = [
      (b) => delete b["chargeRates"],
      (b) => (b["chargeRates"] = new Float64Array(4)),
      (b) => (b["chargeRates"] = Float64Array.from([100, 150, 150, 50, 0.5])),
      (b) => (b["chargeRates"] = Float64Array.from([100, 150, 150, 50, -1])),
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      breakIt(state.budget as unknown as Record<string, unknown>);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/treasury and ledger/);
    }
  });

  it("refuses a save whose expropriations are malformed or out of order", () => {
    const record = { tick: 0, x: 1, z: 2, people: 3, jobs: 0, playerId: "p1" };
    const breaks: unknown[] = [
      undefined,
      {},
      [{ ...record, people: 0.5 }],
      [{ ...record, playerId: "" }],
      [{ ...record, x: Number.NaN }],
      [{ ...record, extra: 1 }],
      [{ ...record, tick: 5 }, { ...record, tick: 4 }],
      [{ ...record, tick: 1e9 }],
    ];
    for (const expropriations of breaks) {
      const { state } = deserialize(fromHex(v35Fixture.hex));
      (state as unknown as Record<string, unknown>)["expropriations"] = expropriations;
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/expropriations/);
    }
    const { state } = deserialize(fromHex(v35Fixture.hex));
    state.expropriations = [{ ...record, tick: state.tick }];
    const back = deserialize(serialize(state)).state;
    expect(back.expropriations).toEqual(state.expropriations);
    expect(hashState(back)).toBe(hashState(state));
  });

  it("refuses a save whose money beside the log is not one whole dollar amount per live entry", () => {
    const breaks: ((state: Record<string, unknown>) => void)[] = [
      (s) => delete s["logSpent"],
      (s) => (s["logSpent"] = [...(s["logSpent"] as number[]), 0]),
      (s) => (s["logSpent"] = (s["logSpent"] as number[]).map(() => 0.5)),
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      expect(state.log.length).toBeGreaterThan(0);
      breakIt(state as unknown as Record<string, unknown>);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/money its log entries moved/);
    }
  });

  it("refuses a save whose undo record holds money that is not whole dollars, or any on a ZoneCells", () => {
    const { state } = deserialize(fromHex(v34Fixture.hex));
    (state.undo[0] as { spent: number }).spent = 0.5;
    expect(refusal(serialize(state)).message).toMatch(/undo history/);
    const zoning = { ...state.undo[0], type: "ZoneCells", ops: [], spent: 5, painted: { zone: 1, density: 1 } } as unknown as SimState["undo"][number];
    const again = deserialize(fromHex(v34Fixture.hex)).state;
    again.undo = [...again.undo, zoning];
    expect(refusal(serialize(again)).message).toMatch(/undo history/);
  });

  it("refuses a save whose treasury and ledger are malformed or do not add up", () => {
    const breaks: ((budget: Record<string, unknown>) => void)[] = [
      (b) => delete b["treasury"],
      (b) => (b["treasury"] = 0.5),
      (b) => (b["treasury"] = (b["treasury"] as number) + 1),
      (b) => (b["month"] = new Float64Array(3)),
      (b) => (b["lastMonth"] = new Int32Array(LEDGER_LINES.length)),
      (b) => ((b["lastMonth"] as Float64Array)[0] = 0.5),
      (b) => (b["taxRates"] = new Float64Array([0.01, -1, 0.01, 0.01])),
      (b) => (b["extra"] = 1),
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      breakIt(state.budget as unknown as Record<string, unknown>);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/treasury and ledger/);
    }
  });

  it("refuses a save whose money history is not whole dollars as long as the rest", () => {
    const breaks: ((money: Record<string, Float64Array>) => void)[] = [
      (m) => (m["treasury"] = new Float64Array(2)),
      (m) => delete m["taxIncome"],
      (m) => (m["income"] = new Float64Array(1).fill(0.5)),
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      // One sample, so a series can hold a fraction of a dollar.
      takeSample(state.stats, { treasury: 1, income: 2, expenses: 3, taxIncome: 1 });
      expect(state.stats.money.income.length).toBe(1);
      breakIt(state.stats.money as unknown as Record<string, Float64Array>);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/money history/);
    }
  });

  it("refuses a save whose last travel-time table is malformed", () => {
    const zones = 576;
    const breaks: unknown[] = [
      undefined,
      7,
      { table: new Uint16Array(zones * zones), sources: new Int32Array(zones) },
      { table: new Uint16Array(3), sources: new Int32Array(zones), tick: 0 },
      { table: new Uint16Array(zones * zones), sources: new Int32Array(2), tick: 0 },
      { table: new Uint16Array(zones * zones), sources: new Int32Array(zones), tick: 0.5 },
      { table: new Uint16Array(zones * zones), sources: new Int32Array(zones), tick: 1e9 },
      { table: new Uint16Array(zones * zones), sources: new Int32Array(zones), tick: 0, more: 1 },
    ];
    for (const travelLast of breaks) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      (state as unknown as Record<string, unknown>)["travelLast"] = travelLast;
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/last travel-time table/);
    }
  });

  it("keeps a last travel-time table through a save, byte for byte", () => {
    const { state } = deserialize(fromHex(v34Fixture.hex));
    // The car's rows, then the bike's (M6-11).
    const table = new Uint16Array(2 * 576 * 576).map((_, i) => i % 65536);
    const sources = new Int32Array(2 * 576).map((_, i) => (i % 576) - 1);
    state.travelLast = { table, sources, tick: state.tick };
    const back = deserialize(serialize(state)).state;
    expect(back.travelLast).toEqual({ table, sources, tick: state.tick });
    expect(hashState(back)).toBe(hashState(state));
  });

  it("still writes the version 70 fixture byte for byte", () => {
    // If this fails the byte layout changed: bump SNAPSHOT_FORMAT_VERSION and
    // keep reading the old layout, or explain in the pull request why not.
    const { state } = deserialize(fromHex(v70Fixture.hex));
    expect(toHex(serialize(state))).toBe(v70Fixture.hex);
  });

  it("refuses a save whose count of buildings redeveloped today is not a whole number of 0 or more", () => {
    for (const redevelopedToday of [undefined, -1, 0.5]) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      (state as unknown as Record<string, unknown>)["redevelopedToday"] = redevelopedToday;
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/redeveloped today/);
    }
  });

  it("refuses a save whose plan of departures is malformed", () => {
    const breaks: ((pops: Record<string, unknown>) => void)[] = [
      (p) => delete p["leaveScore"],
      (p) => (p["leaveScore"] = -2),
      (p) => (p["leaveScore"] = 101),
      (p) => (p["leaveScore"] = 0.5),
      (p) => (p["leaveAtScore"] = 0.5),
      (p) => delete p["daysLow"],
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      breakIt(state.pops as unknown as Record<string, unknown>);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/pops/);
    }
  });

  it("refuses a save whose plan of arrivals is not a whole number of 0 or below", () => {
    for (const owed of [undefined, -0.5, 3]) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      (state.pops as unknown as Record<string, unknown>)["owed"] = owed;
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/pops/);
    }
  });

  it("refuses a save whose demand bars are malformed", () => {
    type Loose = Record<string, { value: unknown; parts: Record<string, unknown> }>;
    const breaks: ((demand: Loose) => void)[] = [
      (d) => delete d["office"],
      (d) => ((d as unknown as DemandState).residential.value = 101),
      (d) => ((d as unknown as DemandState).commercial.value = Number.NaN),
      (d) => delete (d as unknown as DemandState).industrial.parts["outsideRoute"],
      (d) => ((d as unknown as DemandState).industrial.parts["extra"] = 1),
      (d) => (((d as unknown as DemandState).office.parts as Record<string, unknown>)["serviceBuyers"] = "1"),
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      breakIt(state.demand as unknown as Loose);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/demand bars/);
    }
  });

  it("refuses a save whose tick for the travel times is not a whole number", () => {
    for (const travelReadyAt of [undefined, -1, 0.5]) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      (state as unknown as Record<string, unknown>)["travelReadyAt"] = travelReadyAt;
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/travel times/);
    }
  });

  it("refuses a save whose statistics are malformed", () => {
    const breaks: ((stats: Record<string, unknown>) => void)[] = [
      (st) => delete st["next"],
      (st) => ((st["totals"] as Record<string, number>)["population"] = -1),
      (st) => ((st["totals"] as Record<string, number>)["population"] = 0.5),
      (st) => delete (st["totals"] as Record<string, number>)["pops"],
      (st) => ((st["totals"] as Record<string, number>)["population"] = 10),
      (st) => ((st["year"] as Record<string, number>)["births"] = -2),
      (st) => ((st["history"] as Record<string, Int32Array>)["pops"] = new Int32Array(1)),
      (st) => delete (st["history"] as Record<string, Int32Array>)["pops"],
      (st) => (st["next"] = 3),
      (st) => (st["next"] = HISTORY_LENGTH),
    ];
    for (const breakIt of breaks) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      // Under this build's numbers: a city from another balance has its totals counted again instead (below).
      state.balance = BALANCE_STAMP;
      breakIt(state.stats as unknown as Record<string, unknown>);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/statistics/);
    }
  });

  it("counts the totals of a city from another balance again as it loads, whatever they were (M3 review, #365)", () => {
    const { state } = deserialize(fromHex(v34Fixture.hex));
    expect(state.balance).not.toBe(BALANCE_STAMP);
    const recounted = recountTotals(state);
    expect(state.stats.totals).toEqual(recounted);
    const totals = state.stats.totals as Record<string, number>;
    totals["population"] = -1;
    delete totals["pops"];
    expect(deserialize(serialize(state)).state.stats.totals).toEqual(recounted);
  });

  it("refuses a save whose city centre is malformed", () => {
    for (const centre of [undefined, { x: 0, z: 0, weight: -1, due: 0 }, { x: Number.NaN, z: 0, weight: 0, due: 0 }, { x: 0, z: 0, weight: 0, due: 0.5 }, { x: 0, z: 0, weight: 0 }]) {
      const { state } = deserialize(fromHex(v34Fixture.hex));
      (state as unknown as Record<string, unknown>)["centre"] = centre;
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/city centre/);
    }
  });

  it("refuses a save whose undo history gives a stroke id to a road record, or a bad one", () => {
    const { state } = deserialize(fromHex(v34Fixture.hex));
    const road = state.undo[0];
    if (!road) throw new Error("the fixture has no undo record");
    state.undo = [{ ...road, stroke: 3 }, ...state.undo.slice(1)];
    expect(refusal(serialize(state)).message).toMatch(/undo history is malformed/);
  });

  it("refuses a save whose undo history holds a bad cell anchor", () => {
    const { state } = deserialize(fromHex(v34Fixture.hex));
    const op = state.undo.flatMap((r) => r.ops).find((o) => o.op === "removeSeg");
    if (op?.op !== "removeSeg") throw new Error("the fixture's undo history removes no segment");
    op.row.anchor = { ...op.row.anchor, tA: 2 };
    expect(refusal(serialize(state)).message).toMatch(/undo history is malformed/);
    (op.row as unknown as Record<string, unknown>)["anchor"] = undefined;
    expect(refusal(serialize(state)).message).toMatch(/undo history is malformed/);
  });

  it("refuses a save whose zoning cells do not fit its roads", () => {
    const { state } = deserialize(fromHex(v34Fixture.hex));
    state.cells = { ...state.cells, zone: state.cells.zone.slice(1) };
    const error = refusal(serialize(state));
    expect(error.code).toBe("corrupt");
    expect(error.message).toMatch(/zoning cells are malformed/);
  });

  it("refuses a save whose balance stamp is not text", () => {
    const { state } = deserialize(fromHex(v34Fixture.hex));
    (state as unknown as Record<string, unknown>)["balance"] = 7;
    const error = refusal(serialize(state));
    expect(error.code).toBe("corrupt");
    expect(error.message).toMatch(/balance stamp/);
  });

  it("keeps a new city's stamp through a save, and a city from another balance keeps its own", () => {
    const fresh = createState(7);
    expect(fresh.balance).toBe(BALANCE_STAMP);
    expect(replaysUnderThisBalance(deserialize(serialize(fresh)).state)).toBe(true);
    const other = deserialize(serialize({ ...fresh, balance: "0123456789abcdef" })).state;
    expect(other.balance).toBe("0123456789abcdef");
    expect(replaysUnderThisBalance(other)).toBe(false);
  });

  it("refuses a save whose connection list names a node that is not a connection", () => {
    const { state } = deserialize(fromHex(v34Fixture.hex));
    state.connections = Int32Array.of(0);
    const error = refusal(serialize(state));
    expect(error.code).toBe("corrupt");
    expect(error.message).toMatch(/outside connections are malformed/);
  });
});

describe("snapshots with a road network", () => {
  function withRoads(): SimState {
    const state = busyState(3);
    const r = state.roads;
    const a = addNode(r, 10, 20, 5, true);
    const b = addNode(r, 110, 20, 6);
    const c = addNode(r, 110, 220, 7.5);
    addSegment(r, a, b, { type: 0 });
    const gone = addSegment(r, b, c, { type: 1, cx: 200, cz: 100 });
    addSegment(r, a, c, { type: 2, level: 1 });
    removeSegment(r, gone);
    // Spare capacity behind the arrays must not reach the save or the hash.
    for (let i = 0; i < 20; i++) addNode(r, i, i, 0);
    return state;
  }

  it("writes the same bytes a part at a time", () => {
    const state = withRoads();
    for (const [steps, whole] of [
      [serializeSteps(state), serialize(state)],
      [serializeDetachedSteps(state), serializeDetached(state)],
    ] as const) {
      let parts = 0;
      let part = steps.next();
      while (!part.done) {
        parts++;
        part = steps.next();
      }
      // Find the arrays, write the JSON, then lay out the bytes and take
      // their checksum, which for a city this small fits in one part.
      expect(parts).toBe(2);
      expect(toHex(part.value)).toBe(toHex(whole));
    }
  });

  it("splits the layout and the checksum into parts of a few bytes each, to the same bytes (issue #204)", () => {
    const state = withRoads();
    const run = (steps: SnapshotSteps): { parts: number; bytes: Uint8Array } => {
      let parts = 0;
      for (;;) {
        const part = steps.next();
        if (part.done) return { parts, bytes: part.value };
        parts++;
      }
    };
    const into: SnapshotBuffer = { buffer: null };
    for (const [pagedLog, whole] of [
      [null, serializeDetached(state)],
      [[], serialize(state)],
    ] as const) {
      let lastParts = Infinity;
      // Sizes that split a section anywhere: a word, an odd number of words, part of the JSON.
      for (const partBytes of [1, 8, 24, 40, 1000, 1 << 20]) {
        const fresh = run(serializeStepsOf(state, pagedLog, partBytes));
        expect(toHex(fresh.bytes), `${partBytes} bytes a part`).toBe(toHex(whole));
        const kept = run(serializeStepsOf(state, pagedLog, partBytes, into));
        expect(toHex(kept.bytes), `${partBytes} bytes a part, into a kept buffer`).toBe(toHex(whole));
        expect(kept.parts).toBe(fresh.parts);
        // Fewer parts as each holds more, and never one laying out more than its share.
        expect(fresh.parts).toBeLessThanOrEqual(lastParts);
        lastParts = fresh.parts;
      }
      expect(run(serializeStepsOf(state, pagedLog, 8)).parts).toBeGreaterThan(whole.byteLength / 16);
    }
    // The bytes the build before #204 wrote for this state, so a split
    // that changes them shows here and not only as a mismatch with itself.
    // The balance stamp is in them, so they move with any balance number:
    // M3-01's new files moved it, and with the old stamp put back the bytes
    // were the same. M3-03's empty pop table moved them again: with it taken
    // out and the version set back to 15 they were 8712:67d557fe3b9bcf92 and
    // 8688:eb848d418513d897. M3-13's landvalue.json and the city centre
    // version 17 adds moved them once more: with the centre taken out, the
    // version set back to 16 and the old stamp put back they were
    // 9760:b326e4c3f30b6cf9 and 9736:1a2e2319ea47dd8c. M3-04's statistics,
    // version 18, moved them again; with them taken out and the version set
    // back to 17 the bytes are the same, which the first two lines check.
    // M3-23's `travelReadyAt`, version 19, and its balance numbers moved them
    // once more; with the field taken out, the version set back to 18 and the
    // old stamp the bytes are main's, which the next two lines check.
    // M3-06's demand bars, version 20, and its demand numbers moved them
    // again; with the bars taken out, the version set back to 19 and the
    // stamp before them the bytes are main's, which the two after check.
    // M3-07 dropped the grower's plan, version 21, and moved the stamp: with
    // a new city's plan put back after the buildings, the version set back
    // to 20 and the stamp before it the bytes are main's, which the two
    // after those check. M3-08's plan of arrivals, version 22, and its
    // balance numbers moved them again: with the plan taken out, the version
    // set back to 21 and the stamp before it the bytes are main's, which the
    // next two check. M3-10's satisfaction, version 23, and its balance
    // numbers moved them again: with what it added taken out, the version
    // set back to 22 and the stamp before it the bytes are main's, which the
    // two after those check. M3-24's vacancy, version 24, and M3-12's queue
    // of displaced pops, version 25, M3-14's count of buildings redeveloped
    // today, version 26, and #313's last travel-time table, version 27,
    // moved them again: with each taken out,
    // the version set back and the stamp before it, the bytes are main's,
    // which the lines below check.
    // M3-21 slowed the bars (`dailyShare`), so the stepped city's bars, which
    // these bytes hold, moved: the city for the lines below is stepped at the
    // old share, and with it the bytes are main's but for the stamp, which
    // only the last two lines carry. Versions 26 and 27 hold the stamp from
    // before #353 lowered `bulldozeMaxBuildings`.
    const digest = (bytes: Uint8Array): string => {
      const h = new Fnv64();
      h.bytes(bytes);
      return `${bytes.length}:${h.hex()}`;
    };
    const withTypes = withValue(DEMAND_BALANCE, "dailyShare", 0.2, withRoads);
    // #817's custom road type table, version 52, is taken out of every version before it.
    const now = beforeRoadTypes(withTypes, 51);
    // #605's travel rebuild start, dirty flag and graph, version 50, are taken out for every version before it.
    const current = withoutRebuild(now);
    // M4-19's tax rate defaults are in the budget: with the ones before put back, the bytes below are main's.
    // M5-01's plans, version 41, are taken out too.
    const old = withoutPlans(atRatesBeforeM419(current));
    const { stats, travelReadyAt, demand, ...rest } = withoutSatisfaction(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers(old)))));
    const before = withPlan(rest, { quota: 1, day: 0, deadline: 30, free: 0, used: 0 });
    // The stamp main had, before M3-23's balance numbers.
    const v17 = { ...before, version: 17, balance: "1cbab0077b3a0b86" } as SimState;
    const v18 = { ...before, stats, version: 18, balance: "1cbab0077b3a0b86" } as SimState;
    expect(digest(serialize(v17))).toBe("9848:2fef5b1f49b30497");
    expect(digest(serializeDetached(v17))).toBe("9824:8ef9f989c0e9f202");
    expect(digest(serialize(v18))).toBe("18048:c7190637feaf2d5e");
    expect(digest(serializeDetached(v18))).toBe("18024:09c0e7870579ae73");
    const v19 = { ...before, stats, travelReadyAt, version: 19, balance: "fde8ade604d3a3df" } as SimState;
    expect(digest(serialize(v19))).toBe("18080:13dfab8c365e6187");
    expect(digest(serializeDetached(v19))).toBe("18056:5745030fc67f00ad");
    const v20 = { ...before, stats, travelReadyAt, demand, version: 20, balance: "0ef336e5d5886479" } as SimState;
    expect(digest(serialize(v20))).toBe("18800:729675b587eff893");
    expect(digest(serializeDetached(v20))).toBe("18776:0b455789496e4d74");
    const v21 = { ...withoutOwed(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers(old))))), version: 21, balance: "8f43a4e4c054be82" } as SimState;
    expect(digest(serialize(v21))).toBe("18680:4ef9247766983ea3");
    expect(digest(serializeDetached(v21))).toBe("18656:bc87851caa95eed8");
    const v22 = { ...withoutSatisfaction(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers(old))))), version: 22, balance: "03b81fd101b40744" } as SimState;
    expect(digest(serialize(v22))).toBe("18696:91fd3064b4cf8893");
    expect(digest(serializeDetached(v22))).toBe("18672:4a93762c49972633");
    const v23 = { ...withoutVacancy(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers(old))))), version: 23, balance: "4672c4929d82c237" } as SimState;
    expect(digest(serialize(v23))).toBe("19184:0054c66e8dde554f");
    expect(digest(serializeDetached(v23))).toBe("19160:afbc14db5924acc5");
    const v24 = { ...withoutDisplaced(withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers(old))))), version: 24, balance: "9095ef77f1543543" } as SimState;
    expect(digest(serialize(v24))).toBe("19336:dbd6a79733c4b461");
    expect(digest(serializeDetached(v24))).toBe("19312:aff953be152a7156");
    const v25 = { ...withoutRedevelopment(withoutTravelLast(withoutGrace(withoutTiers(old)))), version: 25, balance: "8dc8d084bbb30043" } as SimState;
    expect(digest(serialize(v25))).toBe("19464:2848b690113dc7a6");
    expect(digest(serializeDetached(v25))).toBe("19440:084523f65622559e");
    // #361's balance number moved the stamp the versions after this carry: they are given the one before it.
    const v26 = { ...withoutTravelLast(withoutGrace(withoutTiers(old))), version: 26, balance: "5f9aaa58dfbdf70d" } as SimState;
    expect(digest(serialize(v26))).toBe("19504:9334083718722ed8");
    expect(digest(serializeDetached(v26))).toBe("19480:2199f4673d2afec5");
    // #341's strip tiers, version 28, moved them again: taken out, with the version set back, the bytes are main's.
    const v27 = { ...withoutGrace(withoutTiers(old)), version: 27, balance: "5f9aaa58dfbdf70d" } as SimState;
    expect(digest(serialize(v27))).toBe("19544:8605f32d704923f8");
    expect(digest(serializeDetached(v27))).toBe("19520:bb3141d10113b7d0");
    // #361's days of grace, version 29, moved them again: taken out, with the version and #353's stamp set back, the bytes are main's.
    const v28 = { ...withoutGrace(old), version: 28, balance: "ee59f5383ffe4031" } as SimState;
    expect(digest(serialize(v28))).toBe("19824:f332e77b26fa3d95");
    expect(digest(serializeDetached(v28))).toBe("19800:25cde55808090ce1");
    // #376's economy.json moved the stamp: with #358's stamp set back, the bytes are main's.
    const v29 = { ...withoutMoney(old), version: 29, balance: "b4bf13924505f870" } as SimState;
    expect(digest(serialize(v29))).toBe("20216:79e42e6b91dbf347");
    expect(digest(serializeDetached(v29))).toBe("20192:1f85133032e1067d");
    // M4-02's treasury and ledger, version 30, moved them again: taken out, with the version set back, the bytes are main's, which the two lines above check.
    // M4-04's upkeep share in roads.json moved the stamp: with #376's stamp put back, the bytes are main's.
    const v30 = { ...withoutSpending(old), version: 30, balance: "7a23208d1f2e0407" } as SimState;
    expect(digest(serialize(v30))).toBe("21640:1ee3431e5995d193");
    expect(digest(serializeDetached(v30))).toBe("21616:4f7a50d129b3e3f6");
    // M4-03's money beside the log and on the undo records, version 31, moved them again.
    // M4-06's sales and output per job in economy.json moved the stamp: with #379's stamp put back, the bytes are main's.
    // #420's waiting parts, version 32, moved them again: taken out, with the version and the stamp set back, the bytes are main's.
    const v31 = { ...withoutWaiting(old), version: 31, balance: "6c9d9e70e48201d9" } as SimState;
    expect(digest(serialize(v31))).toBe("21672:30ee59b0a0f8c5d3");
    expect(digest(serializeDetached(v31))).toBe("21648:9781ef771ac22259");
    const m406 = { ...withoutWaiting(old), version: 31, balance: "822e51681489bea7" } as SimState;
    expect(digest(serialize(m406))).toBe("21672:9bb096139e876f4d");
    expect(digest(serializeDetached(m406))).toBe("21648:17ac7a8191f322e3");
    // M4-08's development charges, version 33, moved them again: taken out, with the version and #420's stamp set back, the bytes are main's.
    const v32 = { ...withoutCharges(old), version: 32, balance: "822e51681489bea7" } as SimState;
    expect(digest(serialize(v32))).toBe("21784:da3a751939f4b5c9");
    expect(digest(serializeDetached(v32))).toBe("21760:d4a6cd894128db68");
    // M4-09's cap on expropriation records in economy.json moved the stamp: with #383's stamp put back, the bytes are main's.
    const v33 = { ...withoutExpropriations(old), version: 33, balance: "8b9bac30b9f09d2b" } as SimState;
    expect(digest(serialize(v33))).toBe("21984:d876354e7248656b");
    expect(digest(serializeDetached(v33))).toBe("21960:24aaacd0fc045b49");
    // M4-09's expropriations and the marks of what it paid for and took, version 34, moved them again.
    // M4-07's tax parts, version 35, and its tax weights moved them again: taken out, with the version and M4-09's stamp set back, the bytes are main's.
    const v34 = { ...withoutTax(old), version: 34, balance: "81bba359afc9473f" } as SimState;
    expect(digest(serialize(v34))).toBe("22136:bf8141d91a1b550a");
    expect(digest(serializeDetached(v34))).toBe("22112:0a2ba4fe0b5b89c2");
    // M4-10's displacement hit in pops.json moved the stamp: with #382's stamp put back, the bytes are main's.
    const v35 = { ...withoutDisplacedMarks(old), version: 35, balance: "bfce92a72429cfc5" } as SimState;
    expect(digest(serialize(v35))).toBe("22200:23a273dbe9a82c06");
    expect(digest(serializeDetached(v35))).toBe("22176:c949790592c2b34d");
    // M4-10's marks on the pops, version 36, moved them again.
    // M4-12's milestones, version 37, and progression.json in the stamp moved them again: taken out, with the version and M4-10's stamp set back, the bytes are main's.
    const v36 = { ...withoutMilestones(old), version: 36, balance: "171c0e4853668cbf" } as SimState;
    expect(digest(serialize(v36))).toBe("22624:efa20f38db898cfe");
    expect(digest(serializeDetached(v36))).toBe("22600:2f5d36757df92034");
    // M4-11's loans, version 38, and the larger credit limit in economy.json and progression.json moved them again: taken out, with the version and M4-12's stamp set back, the bytes are main's.
    const v37 = { ...withoutLoans(old), version: 37, balance: "e6539edbabada062" } as SimState;
    expect(digest(serialize(v37))).toBe("22744:c035ba108306979a");
    expect(digest(serializeDetached(v37))).toBe("22720:2f09a9963dfb5fab");
    // #426's residentsPerUnfilledHome in demand.json moved the stamp: with #386's stamp put back, the bytes are main's.
    const v38 = { ...old, version: 38, balance: "fe11b6813de08748" } as SimState;
    expect(digest(serialize(v38))).toBe("22880:3df79efeadd0c816");
    expect(digest(serializeDetached(v38))).toBe("22856:b5c3db0fa96b43ae");
    // M4-13's landmarks moved the stamp again, and version 39 the version: with both set back, the bytes are main's.
    const v38b = { ...old, version: 38, balance: "2d5eb9d7d37b066a" } as SimState;
    expect(digest(serialize(v38b))).toBe("22880:1307bda85d5bad1a");
    expect(digest(serializeDetached(v38b))).toBe("22856:e5ba711768330863");
    // #442's buildingsPerDayPer100kResidents in demand.json moved the stamp: with M4-13's stamp put back, the bytes are main's.
    const v39 = { ...old, version: 39, balance: "2898fd9a9653d487" } as SimState;
    expect(digest(serialize(v39))).toBe("22880:3b4809340d0cca33");
    expect(digest(serializeDetached(v39))).toBe("22856:0c5a31883852f067");
    // M4-19's other spending in economy.json and upkeep shares in roads.json moved the stamp again, its tax rate defaults the budget, and version 40 the version: with all three set back to #442's, the bytes are main's.
    const v39b = { ...old, version: 39, balance: "e05a537c97d8b372" } as SimState;
    expect(digest(serialize(v39b))).toBe("22880:a73fe949aba24853");
    expect(digest(serializeDetached(v39b))).toBe("22856:8f566b39737095a9");
    // M5-01's plans, version 41, and the plan limits in roads.json moved them again: taken out, with the version and M4-19's stamp set back, the bytes are main's.
    const v40 = { ...withoutPlans(current), version: 40, balance: "928c2788239e9195" } as SimState;
    expect(digest(serialize(v40))).toBe("22880:923e73b46e3caf5c");
    expect(digest(serializeDetached(v40))).toBe("22856:200c1d8e5ba9abdd");
    // M5-11's jobs, version 42, and jobs.json in the stamp moved them again: with the jobs taken out and the version and M5-01's stamp set back, the bytes are main's.
    const v41 = { ...withoutJobs(current), version: 41, balance: "11b6726afbc1a5f3" } as SimState;
    expect(digest(serialize(v41))).toBe("24608:99b300c42983df62");
    expect(digest(serializeDetached(v41))).toBe("24584:a31628595184009e");
    // #496's smaller maxRectsPerCommand in zoning.json moved the stamp: with M5-11's stamp put back, the bytes are main's.
    const v42 = { ...withoutTraffic(current), version: 42, balance: "13cd9fe518487229" } as SimState;
    expect(digest(serialize(v42))).toBe("24752:64a9c714105da474");
    expect(digest(serializeDetached(v42))).toBe("24728:8c1b1f0c9b30871c");
    // M5-10's traffic.json and roads.json's capacity sources moved the stamp: with #496's stamp put back, and M5-03's version, the bytes are main's.
    const v42b = { ...withoutTraffic(current), version: 42, balance: "cddc81a75ea5d619" } as SimState;
    expect(digest(serialize(v42b))).toBe("24752:e880da1deb3303f9");
    expect(digest(serializeDetached(v42b))).toBe("24728:71d4b1ad85af0f09");
    // M5-03's version 43 moved them again: with M5-10's stamp put back, the bytes are main's.
    const v43 = { ...withoutTraffic(current), version: 43, balance: "f0bc76e517a7028c" } as SimState;
    expect(digest(serialize(v43))).toBe("24752:41e6009ca668d2ff");
    expect(digest(serializeDetached(v43))).toBe("24728:1f342c2095a33fb2");
    // M5-12's peoplePerHousehold and freightOutsideShare in traffic.json moved the stamp again.
    // M5-06's highway unlock and level prices moved the stamp: with M5-12's put back, the bytes are main's.
    const v43b = { ...withoutTraffic(current), version: 43, balance: "02de3c908e4f74dc" } as SimState;
    expect(digest(serialize(v43b))).toBe("24752:79f759cf3bf632dd");
    expect(digest(serializeDetached(v43b))).toBe("24728:60317bbd3f462f49");
    // #488's junction types and delays in traffic.json moved the stamp again: with M5-06's put back, the bytes are main's.
    const v43c = { ...withoutTraffic(current), version: 43, balance: "ce8c779db5d1d80b" } as SimState;
    expect(digest(serialize(v43c))).toBe("24752:61a211439b229735");
    expect(digest(serializeDetached(v43c))).toBe("24728:729b0d375f61dbef");
    // #523's highway grade and curve limits in roads.json moved the stamp: with the traffic taken out and #488's put back, and version 43, the bytes are main's before it.
    const v43d = { ...withoutTraffic(current), version: 43, balance: "a76854b83b9a7d91" } as SimState;
    expect(digest(serialize(v43d))).toBe("24752:cff7173138b73691");
    expect(digest(serializeDetached(v43d))).toBe("24728:5238b1164bbc2c96");
    // M5-13's traffic, version 44, and the assignment switch, route step and blend share in traffic.json moved them again: with the traffic taken out and #523's stamp and version 43 put back, the bytes are main's.
    const v43e = { ...withoutTraffic(current), version: 43, balance: "d4d7986d8faa7250" } as SimState;
    expect(digest(serialize(v43e))).toBe("24752:86b71cd424ac5072");
    expect(digest(serializeDetached(v43e))).toBe("24728:f5370b9bcf1487ff");
    // #527's highway ramp in roads.json and traffic.json moved the stamp: with M5-13's stamp put back, the bytes are main's.
    const v44 = { ...withoutFreightDelay(current), version: 44, balance: "c2e7c64e123ed1c4" } as SimState;
    expect(digest(serialize(v44))).toBe("25400:56eb9030ed2b4540");
    expect(digest(serializeDetached(v44))).toBe("25376:f51e5d477b62abaa");
    // #478's assignment switch, land tick and long-trip groups in traffic.json moved the stamp: with #527's put back, the bytes are main's.
    const v44b = { ...withoutFreightDelay(current), version: 44, balance: "d1f8ccf183224754" } as SimState;
    expect(digest(serialize(v44b))).toBe("25400:b56088acf931420a");
    expect(digest(serializeDetached(v44b))).toBe("25376:2d24451482d1a62a");
    // M5-16's figures by zone and freight delay parts, version 45, and the freight delay numbers in economy.json and demand.json moved them again: with those taken out, version 44 and #478's stamp put back, the bytes are main's.
    const v45 = { ...withoutCommutes(current), version: 45, balance: "f9b12ad8bd65f26b" } as SimState;
    expect(digest(serialize(v45))).toBe("26104:8244b9f2e1ca2070");
    expect(digest(serializeDetached(v45))).toBe("26080:3e46d233dacdc313");
    // M5-15's commutes, version 46, and the commute figures in demand.json and pops.json moved them again: with the commutes taken out and version 45 and #480's stamp put back, the bytes are main's.
    const v46 = { ...withoutDirections(current), version: 46, balance: "72d13d09aa57c5cd" } as SimState;
    expect(digest(serialize(v46))).toBe("26744:0f664da183a990a2");
    expect(digest(serializeDetached(v46))).toBe("26720:0fa82b1732d97b8c");
    // #481's congestion and road noise in landvalue.json moved the stamp: with #479's put back, the bytes are main's.
    const v46b = { ...withoutDirections(current), version: 46, balance: "ece5669050f774e3" } as SimState;
    expect(digest(serialize(v46b))).toBe("26744:0aa477eb7b70bffe");
    expect(digest(serializeDetached(v46b))).toBe("26720:bbff53a65bca313c");
    // M5-29's figures by direction, version 47, moved them again: with the directions taken out and version 46 put back, the bytes are main's.
    // #592 moved them again: `landTicks` in traffic.json moved the stamp, and version 48 the header. With the stamp before it put back, here and above, and version 47, the bytes are main's.
    const v47 = { ...withoutPeriodFrom(current), version: 47, balance: "ece5669050f774e3" } as SimState;
    expect(digest(serialize(v47))).toBe("26744:feddb8d8adc1da7c");
    expect(digest(serializeDetached(v47))).toBe("26720:9df009aac100a204");
    // M5-30's schedule in traffic.json and version 49, with which job last routed each period, moved them again: with those taken out and version 48 and #592's stamp put back, the bytes are main's.
    const v48 = { ...withoutPeriodFrom(current), version: 48, balance: "b4aecb7eb5947f9f" } as SimState;
    expect(digest(serialize(v48))).toBe("26744:6a75055d6e2f1422");
    expect(digest(serializeDetached(v48))).toBe("26720:f53f904e0f2ac1a7");
    // #605's travel rebuild, version 50, moved them again: taken out, with version 49 put back, the bytes are main's.
    // #486's commute figures in demand.json moved the stamp: with the stamp before it put back too, the bytes are main's.
    const v49 = { ...current, version: 49, balance: "559a2bac92a21115" } as SimState;
    expect(digest(serialize(v49))).toBe("26912:9a13aa36e76120d2");
    expect(digest(serializeDetached(v49))).toBe("26888:d2043142bbae2bd9");
    // #646's lower `bulldozeMaxBuildings` in buildings.json moved the stamp: with #486's put back, the bytes are main's.
    const v50 = { ...now, version: 50, balance: "ae7e1e4b0151da55" } as SimState;
    expect(digest(serialize(v50))).toBe("27024:f86cb917e3e9d4b3");
    expect(digest(serializeDetached(v50))).toBe("27000:b09eb58a31ec37ad");
    // #812's width classes in roads.json moved the stamp: with the stamp before it put back, the bytes are main's.
    const beforeSlots = { ...now, version: 50, balance: "36edafc43a555225" } as SimState;
    expect(digest(serialize(beforeSlots))).toBe("27024:d7cb85ecb3b95156");
    expect(digest(serializeDetached(beforeSlots))).toBe("27000:7336234026bd4cf5");
    // #812's new widths, version 51, moved the header and the stamp again: with version 50 and the slots' stamp put back, the bytes are main's.
    const beforeWidths = { ...now, version: 50, balance: "15085de355837443" } as SimState;
    expect(digest(serialize(beforeWidths))).toBe("27024:348041e37f2caf4a");
    expect(digest(serializeDetached(beforeWidths))).toBe("27000:3c1fc66eeeb29803");
    // #813's road numbers from slots moved the stamp: with the widths' stamp put back, the bytes are main's.
    const beforeNumbers = { ...now, balance: "9c99519626e7cb59" } as SimState;
    expect(digest(serialize(beforeNumbers))).toBe("27024:675a27899c4609cb");
    expect(digest(serializeDetached(beforeNumbers))).toBe("27000:d9078666a61fbb6b");
    // #817's custom road type numbers moved the stamp: with #813's put back, the bytes are main's.
    const beforeTypes = { ...now, balance: "177c1be771ca00db" } as SimState;
    expect(digest(serialize(beforeTypes))).toBe("27024:0294a5ce9993afa0");
    expect(digest(serializeDetached(beforeTypes))).toBe("27000:d1b5b585be94bdf9");
    // #948's daily balance, version 53, is taken out of the versions before it.
    const v52Shape = withoutTrade(withTypes, 52);
    // #823's interchanges.json joined the stamp: with #817's put back, the bytes are main's.
    const beforeInterchanges = { ...v52Shape, balance: "10530af1787e76fc" } as SimState;
    expect(digest(serialize(beforeInterchanges))).toBe("27568:c166317f7c5b0a5d");
    expect(digest(serializeDetached(beforeInterchanges))).toBe("27544:73e76fe79592b9ab");
    // #823's trumpet numbers moved it again: with part 1's stamp put back, the bytes are main's.
    const beforeTrumpet = { ...v52Shape, balance: "8f2e57a171832e77" } as SimState;
    expect(digest(serialize(beforeTrumpet))).toBe("27568:640dc27460c49481");
    expect(digest(serializeDetached(beforeTrumpet))).toBe("27544:833477d0ba38ad13");
    // M5.6-04's three road types moved the stamp: with the trumpet's put back, the bytes are main's.
    const beforeMoreTypes = { ...v52Shape, balance: "c43c99ab11384729" } as SimState;
    expect(digest(serialize(beforeMoreTypes))).toBe("27568:cb06e77dc2e05b36");
    expect(digest(serializeDetached(beforeMoreTypes))).toBe("27544:e739d9238432af3e");
    // M5.6-16's roundabout sizes in interchanges.json moved the stamp: with the one before it put back, the bytes are main's.
    const beforeRoundabouts = { ...v52Shape, balance: "d57078fcf7487d40" } as SimState;
    expect(digest(serialize(beforeRoundabouts))).toBe("27568:54953e733ac72d3b");
    expect(digest(serializeDetached(beforeRoundabouts))).toBe("27544:d362ac3560052cf2");
    // M5.6-15's cloverleaf sizes in interchanges.json moved it again: with the one before it put back, the bytes are main's.
    const beforeCloverleaf = { ...v52Shape, balance: "46a0332b3739b3ae" } as SimState;
    expect(digest(serialize(beforeCloverleaf))).toBe("27568:16b477de7f933f35");
    expect(digest(serializeDetached(beforeCloverleaf))).toBe("27544:a1e9eb9011ec9f52");
    // The directional T's sweeping ramps moved it again.
    const beforeDirectionalT = { ...v52Shape, balance: "6321ae6575ee0f23" } as SimState;
    expect(digest(serialize(beforeDirectionalT))).toBe("27568:51552250776708ef");
    expect(digest(serializeDetached(beforeDirectionalT))).toBe("27544:5cefce28a3ab8a6e");
    // The leaf-shaped cloverleaf and the two-level directional T moved it again.
    const beforeLeaves = { ...v52Shape, balance: "8803f75c197b7f11" } as SimState;
    expect(digest(serialize(beforeLeaves))).toBe("27568:b4157b86d7b551f3");
    expect(digest(serializeDetached(beforeLeaves))).toBe("27544:573601b1b5e72619");
    // The trumpet's reach for a pair's far carriageway (#825) moved it again.
    const beforePairReach = { ...v52Shape, balance: "cedb8f1d2628978d" } as SimState;
    expect(digest(serialize(beforePairReach))).toBe("27568:75a4d11bb7c931df");
    expect(digest(serializeDetached(beforePairReach))).toBe("27544:66e4c7787c5b3085");
    // The tightest curve a T's through highway may take under its ramps (#930) moved it again.
    const beforeThroughRadius = { ...v52Shape, balance: "0035d94766c09666" } as SimState;
    expect(digest(serialize(beforeThroughRadius))).toBe("27568:a7b7b16b1496395a");
    expect(digest(serializeDetached(beforeThroughRadius))).toBe("27544:ca1a7f152d8bb107");
    // Looser interchange fit limits (#968) moved it again: joints, curves to 100 m, how deep ramps may lie inside a curve.
    const beforeLooserFit = { ...v52Shape, balance: "28632e6b3a9b591a" } as SimState;
    expect(digest(serialize(beforeLooserFit))).toBe("27568:6be0b6c06246adca");
    expect(digest(serializeDetached(beforeLooserFit))).toBe("27544:d5d1c71267acf295");
    // The materials plants (#947) moved it again.
    const beforePlants = { ...v52Shape, balance: "714476947e2e8cf3" } as SimState;
    expect(digest(serialize(beforePlants))).toBe("27568:698ca795480f59b5");
    expect(digest(serializeDetached(beforePlants))).toBe("27544:81e92f72d52827be");
    // Auto's tunnel depth, bridge height and land bridge price (#967) moved it again.
    const beforeAutoLevel = { ...v52Shape, balance: "6eb2c421ea05fe64" } as SimState;
    expect(digest(serialize(beforeAutoLevel))).toBe("27568:67cb20f8ec63c0fb");
    expect(digest(serializeDetached(beforeAutoLevel))).toBe("27544:6aa5f644c5602031");
    // The daily balance's rates in traffic.json (#948) moved it again: with #967's stamp and version 52's shape put back, the bytes are main's.
    const beforeTradeBalance = { ...v52Shape, balance: "a882eb365ba4f4b3" } as SimState;
    expect(digest(serialize(beforeTradeBalance))).toBe("27568:05d7cb0c27f03a6d");
    expect(digest(serializeDetached(beforeTradeBalance))).toBe("27544:86b7214c6b6fdfbf");
    // Shift times for factory and plant commutes (#951) moved it again.
    const beforeShifts = { ...withoutLastIndustry(withTypes, 53), balance: "218eef20ae7bd615" } as SimState;
    expect(digest(serialize(beforeShifts))).toBe("28224:a97d78ad0045285f");
    expect(digest(serializeDetached(beforeShifts))).toBe("28200:8abc84ce8727a962");
    // The grower's margin in buildings.json and the kind built last, version 54 (#948), moved it again: with #951's stamp and version 53's shape put back, the bytes are main's.
    const beforeIndustryKind = { ...withoutLastIndustry(withTypes, 53), balance: "a85df77a741cf837" } as SimState;
    expect(digest(serialize(beforeIndustryKind))).toBe("28224:2ca51ee40b1a0519");
    expect(digest(serializeDetached(beforeIndustryKind))).toBe("28200:384f212daf0b3ef1");
    // Freight trips from the balance (#949) moved it again, with traffic.json's freight rates: with #948's stamp put back, the bytes are main's.
    const beforeFreightTrips = { ...withoutImports(withTypes, 54), balance: "284605784577cf8f" } as SimState;
    expect(digest(serialize(beforeFreightTrips))).toBe("28272:c165f8afe46f82e5");
    expect(digest(serializeDetached(beforeFreightTrips))).toBe("28248:da81e481f3678279");
    // The import cuts in economy.json and the industrial bar's imports part, version 55 (#956), moved it again: with #949's stamp and version 54's shape put back, the bytes are main's.
    const beforeImportCuts = { ...withoutImports(withTypes, 54), balance: "7175673aa4acbccc" } as SimState;
    expect(digest(serialize(beforeImportCuts))).toBe("28272:654a07b2487687b2");
    expect(digest(serializeDetached(beforeImportCuts))).toBe("28248:904561a66c2dde4b");
    // A truck counting as two cars (#950) moved it again, with traffic.json's carsPerTruck: with #956's stamp put back, the bytes are main's.
    const beforeTwoCars = { ...withoutBlendAge(withTypes, 55), balance: "f7455a00d82f87e0" } as SimState;
    expect(digest(serialize(beforeTwoCars))).toBe("28264:c522bf239d3f0c22");
    expect(digest(serializeDetached(beforeTwoCars))).toBe("28240:0df3c194618b846b");
    // The blend's hold and floor in traffic.json and each period's age, version 56 (#952), moved it again: with #950's stamp and version 55's shape put back, the bytes are main's.
    const beforeSettling = { ...withoutBlendAge(withTypes, 55), balance: "bc9723e6565496a7" } as SimState;
    expect(digest(serialize(beforeSettling))).toBe("28264:daad6eeb38f0f861");
    expect(digest(serializeDetached(beforeSettling))).toBe("28240:0d6a15d784997c16");
    // The junctions' load curve in traffic.json and their factors, version 57 (#953), moved it again: with #952's stamp and version 56's shape put back, the bytes are main's.
    const beforeJunctionLoad = { ...withoutJunctionFactors(withTypes, 56), balance: "21d9a1a3c7009b43" } as SimState;
    expect(digest(serialize(beforeJunctionLoad))).toBe("28456:e742d56dc00a3691");
    expect(digest(serializeDetached(beforeJunctionLoad))).toBe("28432:848d547a1f94a522");
    // The earlier passes' times and each kept pass's weight, version 58 (#1001), moved it again: with version 57's shape put back, the bytes are main's.
    const beforeEarlierPasses = { ...withoutEarlierPasses(withTypes, 57), balance: "e833dc3f449c65e2" } as SimState;
    expect(digest(serialize(beforeEarlierPasses))).toBe("28776:789031cdb08f6521");
    expect(digest(serializeDetached(beforeEarlierPasses))).toBe("28752:efa46ee6c5244da9");
    // The delay spilled back, version 59 (#954), and its numbers in traffic.json moved it again: with #1001's shape put back, the bytes are main's.
    const beforeSpill = { ...withoutSpill(withTypes, 58), balance: "e833dc3f449c65e2" } as SimState;
    expect(digest(serialize(beforeSpill))).toBe("29328:f2b731c8a4ad9dd4");
    expect(digest(serializeDetached(beforeSpill))).toBe("29304:8ef9eec9b5d64fc7");
    // The turn factors in traffic.json (#955) moved it again: with #954's stamp put back, the bytes are main's.
    // Version 61 (#1057) added the bus stops last: taken out, with version 60, it is the shape every line below wrote.
    const v60Shape = withoutStops(withTypes, 60);
    const beforeTurns = { ...v60Shape, version: 59, balance: "ecfd422a328fa2cd" } as unknown as SimState;
    expect(digest(serialize(beforeTurns))).toBe("29448:7f9d34360e1e7b3b");
    expect(digest(serializeDetached(beforeTurns))).toBe("29424:1a43b2d29d42fb02");
    // The junctions' curves in traffic.json and version 60 (#1031) moved it again: with #955's stamp and version 59 put back, the bytes are main's.
    const beforeSwitches = { ...v60Shape, version: 59, balance: "5fe68348cd4153e6" } as unknown as SimState;
    expect(digest(serialize(beforeSwitches))).toBe("29448:66e3befea54d38b2");
    expect(digest(serializeDetached(beforeSwitches))).toBe("29424:ec8ad438ebb0c7b7");
    // The shop import cut in economy.json (#960) moved it again: with #1031's stamp put back, the bytes are main's.
    const beforeShopCut = { ...v60Shape, balance: "28ff4fad7caec2d7" } as unknown as SimState;
    expect(digest(serialize(beforeShopCut))).toBe("29448:10129a4ac07ff486");
    expect(digest(serializeDetached(beforeShopCut))).toBe("29424:4160903f7e297ac9");
    // The bus and bike lanes' prices and road types in roads.json (#1055) moved it again: with #960's stamp put back, the bytes are main's.
    const beforeBusLanes = { ...v60Shape, balance: "ab7603c241ef052a" } as unknown as SimState;
    expect(digest(serialize(beforeBusLanes))).toBe("29448:506c681fc0743210");
    expect(digest(serializeDetached(beforeBusLanes))).toBe("29424:07db8082f5896204");
    // The bus stops in economy.json and version 61 (#1057) moved it again: with #1055's stamp and version 60's shape put back, the bytes are main's.
    const beforeStops = { ...v60Shape, balance: "f62274e99be532e6" } as unknown as SimState;
    expect(digest(serialize(beforeStops))).toBe("29448:6b5f553b7c5544da");
    expect(digest(serializeDetached(beforeStops))).toBe("29424:d3144d506164866a");
    // The bus lines in economy.json and version 62 (#1058) moved it again: with #1057's stamp and version 61's shape put back, the bytes are main's.
    const beforeLines = { ...withoutLines(withTypes, 61), balance: "c831d9dadfe34939" } as unknown as SimState;
    expect(digest(serialize(beforeLines))).toBe("30088:f7ce2bfea0eb5df9");
    expect(digest(serializeDetached(beforeLines))).toBe("30064:d21e1384d6fdf3af");
    // The main road's figures in traffic.json and version 64 (#1098) moved it again: with #1058's stamp and version 63's node flags put back, the bytes are main's.
    const beforeMainRoads = { ...withByteNodeFlags(withoutLinePaths(withTypes), 63), balance: "4d2ed56b9b30b59e" } as unknown as SimState;
    expect(digest(serialize(beforeMainRoads))).toBe("31744:4516127105effc3b");
    expect(digest(serializeDetached(beforeMainRoads))).toBe("31720:1381f3c6ad0d87c6");
    // The lines' paths, version 65 (#1062), and a bus's numbers in traffic.json moved it again: with version 64's shape and main's stamp put back, the bytes are main's.
    const beforeLinePaths = { ...withoutLinePaths(withTypes, 64), balance: "b7b6b5612e4f7441" } as unknown as SimState;
    expect(digest(serialize(beforeLinePaths))).toBe("31816:66a7d39c1fab2e48");
    expect(digest(serializeDetached(beforeLinePaths))).toBe("31792:c5203d4f92cda444");
    // The bus trips and line riders, version 66 (#1063), and the bus's reach, changes and fare in traffic.json moved it again: with version 65's shape and main's stamp put back, the bytes are main's.
    const beforeBusTrips = { ...withoutBusTrips(withTypes, 65), balance: "918f879316aeed2c" } as unknown as SimState;
    expect(digest(serialize(beforeBusTrips))).toBe("33824:5561b1a1a043cd49");
    expect(digest(serializeDetached(beforeBusTrips))).toBe("33800:263e00a357263279");
    // The lines' crowding, version 67 (#1064), and a full line's curve in traffic.json moved it again: with version 66's shape and main's stamp put back, the bytes are main's.
    const beforeCrowds = { ...withoutLineCrowds(withTypes, 66), balance: "389a6a5f4846f691" } as unknown as SimState;
    expect(digest(serialize(beforeCrowds))).toBe("35160:e35f49626a0ebd40");
    expect(digest(serializeDetached(beforeCrowds))).toBe("35136:7ef7deb48e091b2a");
    // The bus stations, version 68 (#1079), and the stations and kerb stop cap in economy.json and the station's reach in traffic.json moved it again: with version 67's shape and main's stamp put back, the bytes are main's.
    const beforeStations = { ...withoutStations(withTypes, 67), balance: "73b57bb6a25b2637" } as unknown as SimState;
    expect(digest(serialize(beforeStations))).toBe("35960:670dd16b9fe2e1af");
    expect(digest(serializeDetached(beforeStations))).toBe("35936:0d947e80edc1320b");
    // The fare, the two transit lines and the money by line, version 69 (#1066), and the fare and a bus's cost in economy.json moved it again: with version 68's shape and main's stamp put back, the bytes are main's.
    const beforeFares = { ...withoutFares(withTypes, 68), balance: "60d670b6e5345c18" } as unknown as SimState;
    expect(digest(serialize(beforeFares))).toBe("36088:8be6ef4532f5969b");
    expect(digest(serializeDetached(beforeFares))).toBe("36064:1a7c62f2405a6009");
    // The trips by bike and the travel table's bike rows, version 70 (#1065), and the bike's numbers in traffic.json moved it again: with version 69's shape and main's stamp put back, the bytes are main's.
    const beforeBikes = { ...withoutBikeTrips(withTypes, 69), balance: "01149b614d10141b" } as unknown as SimState;
    expect(digest(serialize(beforeBikes))).toBe("36424:160bf00ac3a2163d");
    expect(digest(serializeDetached(beforeBikes))).toBe("36400:9cf1327315ec33d9");
    // The large bus station's lot (#1080) moved only the stamp: with main's stamp put back, the bytes are main's.
    const beforeStationLot = { ...withTypes, balance: "0cf3c77bd1351dad" } as SimState;
    expect(digest(serialize(beforeStationLot))).toBe("36832:e388036b82aded5a");
    expect(digest(serializeDetached(beforeStationLot))).toBe("36808:b4f7544032655b02");
    // The served bus stop's points in landvalue.json (#1067) moved only the stamp: with main's stamp put back, the bytes are main's.
    const beforeStopValue = { ...withTypes, balance: "b964ddc0cc877f75" } as SimState;
    expect(digest(serialize(beforeStopValue))).toBe("36832:6a5818eb8cd34f7c");
    expect(digest(serializeDetached(beforeStopValue))).toBe("36808:c467f0bef40b64d7");
    // The city as it is now.
    expect(digest(serialize(withTypes))).toBe("36832:68f8a57252f4e1d9");
    expect(digest(serializeDetached(withTypes))).toBe("36808:f1a6ac94f2491bd6");
    expect(() => serializeStepsOf(state, null, Number.NaN)).toThrow(RangeError);
  });

  it("refuses a bad state on the first part", () => {
    const state = withRoads();
    state.tick = -1;
    expect(() => serializeDetachedSteps(state).next()).toThrow(RangeError);
  });

  it("captures a state that a save can be written from while the city changes", () => {
    const state = withRoads();
    state.undo = [{ playerId: "p1", entry: 0, type: "BuildRoad", ops: [{ op: "addNode", id: 1, grown: true }], zones: new Int32Array(0), spent: 0, took: 0 }];
    const before = toHex(serialize(state));
    const hash = hashState(state);
    const captured = captureState(state);
    expect(hashState(captured)).toBe(hash);
    // The entries are the same objects; the arrays and lists are copies.
    expect(captured.log[0]).toBe(state.log[0]);
    expect(captured.undo).toBe(state.undo);
    expect(captured.log).not.toBe(state.log);
    expect(captured.pending).not.toBe(state.pending);
    expect(captured.rng).not.toBe(state.rng);
    expect(captured.roads.nodeX).not.toBe(state.roads.nodeX);

    // A save started on the capture, then the city moves on between parts.
    const steps = serializeSteps(captured);
    const change = (n: number): void => {
      const r = state.roads;
      const a = addNode(r, 500 + n, 40, 1);
      const b = addNode(r, 600 + n, 40, 2);
      const seg = addSegment(r, a, b, { type: 0 });
      if (n % 2 === 0) removeSegment(r, seg);
      r.nodeX[0] = 999 + n;
      submit(state, { seq: 100 + n, playerId: "p1", type: "NoOp", payload: { n } });
      step(state);
      state.undo = [...state.undo, { playerId: "p2", entry: n, type: "BuildRoad", ops: [], zones: new Int32Array(0), spent: 0, took: 0 }];
    };
    let n = 0;
    let part = steps.next();
    while (!part.done) {
      change(n++);
      part = steps.next();
    }
    expect(n).toBeGreaterThan(0);
    expect(hashState(state)).not.toBe(hash);
    expect(toHex(part.value)).toBe(before);
    expect(hashState(captured)).toBe(hash);
  });

  it("writes the same bytes into buffers kept from one save to the next (issue #158)", () => {
    const state = withRoads();
    const keep = createCaptureBuffers();
    const into: SnapshotBuffer = { buffer: null };
    const saveKept = (): Uint8Array => {
      const steps = serializeDetachedSteps(captureState(state, keep), into);
      for (;;) {
        const part = steps.next();
        if (part.done) return part.value;
      }
    };
    const grow = (n: number): void => {
      const r = state.roads;
      for (let k = 0; k < n; k++) {
        const a = addNode(r, 100 + k * 13, 200 + n, 1);
        const b = addNode(r, 140 + k * 13, 260 + n, 2);
        addSegment(r, a, b, { type: 0 });
      }
      submit(state, { seq: 1000 + n, playerId: "p1", type: "NoOp", payload: { note: "x".repeat(n * 7) } });
      step(state);
    };
    const first = saveKept();
    expect(toHex(first)).toBe(toHex(serializeDetached(state)));
    const firstBuffer = into.buffer;
    // The city grows past what the kept arrays and buffer hold, then a
    // smaller change: each save matches a fresh one byte for byte, with
    // nothing left over from the larger save before it.
    for (const n of [1, 40, 2, 0, 300, 3]) {
      grow(n);
      const kept = saveKept();
      expect(toHex(kept), `after growing by ${n}`).toBe(toHex(serializeDetached(state)));
      // A view into a larger buffer reads back as the city.
      expect(kept.buffer.byteLength).toBeGreaterThanOrEqual(kept.byteLength);
      expect(hashState(deserialize(kept).state)).toBe(hashState(deserialize(serializeDetached(state)).state));
    }
    // The buffers were reused, not made afresh each time.
    expect(into.buffer).not.toBeNull();
    expect(keep.arrays.size).toBeGreaterThan(5);
    expect(firstBuffer).not.toBe(into.buffer);
  });

  it("a capture into kept buffers hashes as the state does", () => {
    const state = withRoads();
    const keep = createCaptureBuffers();
    expect(hashState(captureState(state, keep))).toBe(hashState(state));
    state.roads.nodeX[0] = 1234;
    expect(hashState(captureState(state, keep))).toBe(hashState(state));
  });

  it("serialises, deserialises and hashes the same", () => {
    const state = withRoads();
    // The roads were changed by hand, not by a step, so lay their cells out first.
    syncCells(state);
    const { state: back } = deserialize(serialize(state));
    expect(hashState(back)).toBe(hashState(state));
    expect(back.roads).toEqual(state.roads);
    expect(toHex(serialize(back))).toBe(toHex(serialize(state)));
  });

  it("refuses a save whose road network is malformed", () => {
    const state = withRoads();
    state.roads.segA[0] = 99;
    const error = refusal(serialize(state));
    expect(error.code).toBe("corrupt");
    expect(error.message).toMatch(/road network is malformed/);
  });

  it("refuses a save whose road arrays differ in length", () => {
    const state = withRoads();
    state.roads.nodeX = state.roads.nodeX.slice(1);
    expect(refusal(serialize(state)).message).toMatch(/node arrays differ in length/);
  });
});

describe("snapshots that are refused", () => {
  it("refuses a newer state version with a clear message", () => {
    const bytes = serialize(createBareState(1));
    new DataView(bytes.buffer).setUint16(6, SNAPSHOT_VERSION + 1, true);
    const error = refusal(bytes);
    expect(error.code).toBe("newer-version");
    expect(error.message).toMatch(/newer version of the game/);
    expect(error.message).toContain(`save version ${SNAPSHOT_VERSION + 1}`);
  });

  it("refuses a newer file format before reading anything after the version", () => {
    const bytes = serialize(createBareState(1)).slice(0, 8);
    new DataView(bytes.buffer).setUint16(4, SNAPSHOT_FORMAT_VERSION + 1, true);
    const error = refusal(bytes);
    expect(error.code).toBe("newer-version");
    expect(error.message).toContain(`file format ${SNAPSHOT_FORMAT_VERSION + 1}`);
  });

  it("refuses bytes that are not a snapshot", () => {
    for (const bytes of [new Uint8Array(), new TextEncoderLike().encode("hello, this is a text file")]) {
      expect(refusal(bytes).code).toBe("not-a-snapshot");
    }
  });

  it("refuses a snapshot that was cut short", () => {
    const bytes = serialize(busyState());
    for (const length of [20, 40, bytes.length - 1]) {
      expect(refusal(bytes.slice(0, length)).code).toBe("truncated");
    }
  });

  it("detects a flipped byte anywhere in the body", () => {
    const bytes = serialize(busyState());
    for (const at of [40, 60, Math.floor(bytes.length / 2), bytes.length - 1]) {
      const copy = bytes.slice();
      copy[at] = (copy[at] ?? 0) ^ 0x10;
      expect(refusal(copy).code).toBe("corrupt");
    }
  });

  it("refuses a queued command that is not a command, which would throw on the first step", () => {
    for (const bad of [null, 7, { seq: 1, playerId: "p1" }, { seq: 1, playerId: "p1", type: ["NoOp"] }]) {
      const state = createBareState(3);
      state.pending.push(bad as never);
      const error = refusal(serialize(state));
      expect(error.code).toBe("corrupt");
      expect(error.message).toMatch(/queued command 0/);
    }
  });

  it("detects bad contents even when the checksum matches", () => {
    const good = serialize(busyState());
    // Change the speed digit in the state JSON ("speed":4 to "speed":7).
    const units = new Uint16Array(good.slice(40).buffer.slice(0, good.length - 40 - ((good.length - 40) % 2)));
    const text = String.fromCharCode(...units);
    const at = text.indexOf('"speed":4');
    expect(at).toBeGreaterThan(0);
    const bytes = good.slice();
    new DataView(bytes.buffer).setUint16(40 + (at + 8) * 2, "7".charCodeAt(0), true);
    const error = refusal(resign(bytes));
    expect(error.code).toBe("corrupt");
    expect(error.message).toMatch(/speed 7 is not a game speed/);
  });

  it("detects a header that disagrees with the contents", () => {
    const bytes = serialize(busyState());
    new DataView(bytes.buffer).setUint32(8, 12345, true);
    expect(refusal(bytes).message).toMatch(/header does not match/);
  });
});

/** ASCII only; the sim's test types have no TextEncoder. */
class TextEncoderLike {
  encode(text: string): Uint8Array {
    return Uint8Array.from(text, (c) => c.charCodeAt(0));
  }
}
