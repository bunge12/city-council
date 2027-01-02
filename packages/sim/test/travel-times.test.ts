// Free-flow travel times between zones (M3-23, issue #177).

import { describe, expect, it } from "vitest";
import {
  TRAVEL_ZONES,
  buildingTravelTime,
  buildingTravelZone,
  createBareState,
  createState,
  deserialize,
  hashState,
  prepareDerived,
  replay,
  serialize,
  step,
  travelTimesReady,
  validateCommand,
  zoneTravelTime,
  type SimState,
} from "../src/index";
import { buildingInfo } from "../src/buildings/where";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "../src/chunks";
import { roadTypeIndex } from "../src/roads/balance";
import { NONE, addNode, addSegment, isNode, isSegment, nodeIdLimit, removeSegment, segmentIdLimit, type RoadNetwork } from "../src/roads/network";
import { ROUTING_BALANCE, findRoute, findRouteBetween } from "../src/roads/routing";
import { congestedGraphOf } from "../src/roads/junctions";
import { nextFloat, seedRng } from "../src/rng";
import { cloneState } from "../src/state";
import { NO_ROUTE_SECONDS, markRoadsChanged, prepareTravelTimes, readableTravelTimes, travelRebuildSize, travelStepSettled, travelZoneSources } from "../src/travel-times";
import { chunkAt } from "../src/zoning/cell-index";
import { jobEndsLandingNext } from "../src/jobs/jobs";
import { runFixture } from "./replay-helper";
import { submit } from "./seen-ends";
import growthFixture from "./fixtures/replay/growth.json";

const STREET = roadTypeIndex("street");
const AVENUE = roadTypeIndex("avenue");
const ONE_WAY = roadTypeIndex("oneWay");

/** Runs `body` with the rebuild given `settles` road nodes a tick, so a small town rebuilds over several ticks. */
function withSettlesPerTick<T>(settles: number, body: () => T): T {
  const was = ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick;
  ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = settles;
  try {
    return body();
  } finally {
    ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = was;
  }
}

/**
 * A street grid of `cols` by `rows` nodes `step` metres apart from (x0, z0),
 * every third row an avenue and one one-way across the middle. Returns the
 * node ids by (i, j).
 */
function grid(net: RoadNetwork, x0: number, z0: number, cols: number, rows: number, step: number): number[] {
  const ids: number[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) ids.push(addNode(net, x0 + i * step, z0 + j * step, 0));
  const at = (i: number, j: number) => ids[j * cols + i] ?? NONE;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (i + 1 < cols) addSegment(net, at(i, j), at(i + 1, j), { type: j === Math.floor(rows / 2) ? ONE_WAY : j % 3 === 0 ? AVENUE : STREET });
      if (j + 1 < rows) addSegment(net, at(i, j), at(i, j + 1), { type: STREET });
    }
  }
  return ids;
}

/** Every answer the table gives, as a list, for comparing two tables. */
function allAnswers(state: SimState): (number | null)[] {
  const out: (number | null)[] = [];
  for (let a = 0; a < TRAVEL_ZONES; a++) for (let b = 0; b < TRAVEL_ZONES; b++) out.push(zoneTravelTime(state, a, b));
  return out;
}

/** The answers between the zones that have a road. */
function answersWithin(state: SimState, zones: readonly number[]): (number | null)[] {
  return zones.flatMap((a) => zones.map((b) => zoneTravelTime(state, a, b)));
}

/** Steps until the table for the roads as they are is ready: past a dirty rebuild's ready tick to the one after it (#605). */
function stepUntilReady(state: SimState): number {
  let steps = 0;
  while (!travelTimesReady(state) || state.travelDirty) {
    step(state);
    steps++;
    if (steps > 10_000) throw new Error("the travel times never settled");
  }
  return steps;
}

describe("travel zones", () => {
  it("measures each zone from the road node nearest its middle, and a zone with no road has no source", () => {
    const state = createBareState(1);
    grid(state.roads, 1010, 1010, 16, 11, 100);
    const net = state.roads;
    const sources = travelZoneSources(state);
    expect(sources.length).toBe(TRAVEL_ZONES);
    for (let zone = 0; zone < TRAVEL_ZONES; zone++) {
      const cx = ((zone % CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
      const cz = (Math.floor(zone / CHUNKS_PER_SIDE) + 0.5) * CHUNK_SIZE;
      let best = NONE;
      let bestD = Infinity;
      for (let node = 0; node < nodeIdLimit(net); node++) {
        if (!isNode(net, node) || chunkAt(net.nodeX[node] ?? 0, net.nodeZ[node] ?? 0) !== zone) continue;
        const d = ((net.nodeX[node] ?? 0) - cx) ** 2 + ((net.nodeZ[node] ?? 0) - cz) ** 2;
        if (d < bestD) {
          best = node;
          bestD = d;
        }
      }
      expect(sources[zone], `zone ${zone}`).toBe(best);
    }
    // 1010 to 2510 by 1010 to 2010: zones 2 to 5 across and 2 to 4 down.
    expect(sources.filter((s) => s !== NONE).length).toBe(4 * 3);
    // A zone far from the grid answers "no route", to and from it and within it.
    const empty = 20 * CHUNKS_PER_SIDE + 20;
    const town = 3 * CHUNKS_PER_SIDE + 3;
    expect(sources[empty]).toBe(NONE);
    expect(zoneTravelTime(state, empty, town)).toBeNull();
    expect(zoneTravelTime(state, town, empty)).toBeNull();
    expect(zoneTravelTime(state, empty, empty)).toBeNull();
    expect(zoneTravelTime(state, town, town)).toBe(ROUTING_BALANCE.travelTimes.sameZoneSeconds);
  });

  it("refuses a zone off the map", () => {
    const state = createBareState(1);
    expect(() => zoneTravelTime(state, -1, 0)).toThrow(RangeError);
    expect(() => zoneTravelTime(state, 0, TRAVEL_ZONES)).toThrow(RangeError);
    expect(() => zoneTravelTime(state, 0.5, 0)).toThrow(RangeError);
  });
});

describe("the table against the pathfinder", () => {
  const state = createBareState(1);
  grid(state.roads, 1010, 1010, 16, 11, 100);
  // No traffic: the table's edges are free-flow times plus the delay of the junction each enters, as the congested graph prices them (#479).
  const graph = congestedGraphOf(state.roads);
  const sources = travelZoneSources(state);
  const zones = [...sources.keys()].filter((z) => sources[z] !== NONE);

  it("gives the time of the quickest route between two zones' sources, to the second", () => {
    let pairs = 0;
    for (const a of zones) {
      for (const b of zones) {
        if (a === b) continue;
        const route = findRoute(graph, sources[a] ?? NONE, sources[b] ?? NONE);
        if (!route.ok) throw new Error(`no route from zone ${a} to ${b}`);
        const time = zoneTravelTime(state, a, b);
        expect(time).not.toBeNull();
        expect(Math.abs((time ?? 0) - route.route.time), `zone ${a} to ${b}`).toBeLessThanOrEqual(0.5);
        pairs++;
      }
    }
    expect(pairs).toBe(12 * 11);
  });

  it("gives the time between two points in different zones within the time from each to its zone's source", () => {
    const net = state.roads;
    const rng = seedRng(177);
    // Two minutes covers driving from any point of a 500 m zone to its source on this grid.
    const TOLERANCE = 120;
    let checked = 0;
    for (let n = 0; n < 200; n++) {
      const px = 1010 + nextFloat(rng) * 1500;
      const pz = 1010 + nextFloat(rng) * 1000;
      const qx = 1010 + nextFloat(rng) * 1500;
      const qz = 1010 + nextFloat(rng) * 1000;
      const a = chunkAt(px, pz);
      const b = chunkAt(qx, qz);
      if (a === b) continue;
      const route = findRouteBetween(graph, px, pz, qx, qz);
      if (!route.ok) throw new Error("no route between two points on the grid");
      const time = zoneTravelTime(state, a, b) ?? NaN;
      const sa = sources[a] ?? NONE;
      const sb = sources[b] ?? NONE;
      // Both ways between a point and its source, for the bound either way round.
      const leg = (x: number, z: number, s: number) => {
        const sx = net.nodeX[s] ?? 0;
        const sz = net.nodeZ[s] ?? 0;
        const out = findRouteBetween(graph, x, z, sx, sz);
        const back = findRouteBetween(graph, sx, sz, x, z);
        if (!out.ok || !back.ok) throw new Error("no route to a source");
        return Math.max(out.route.time, back.route.time);
      };
      const bound = leg(px, pz, sa) + leg(qx, qz, sb) + 0.5;
      expect(Math.abs(time - route.route.time)).toBeLessThanOrEqual(bound);
      expect(Math.abs(time - route.route.time)).toBeLessThanOrEqual(TOLERANCE);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
  });

  it("follows a one-way: the table is not the same both ways", () => {
    const one = createBareState(1);
    const net = one.roads;
    // Two zones joined by a one-way east, and a long way back round to the west.
    const w = addNode(net, 1250, 1250, 0);
    const e = addNode(net, 1750, 1250, 0);
    const n1 = addNode(net, 1750, 2900, 0);
    const n2 = addNode(net, 1250, 2900, 0);
    addSegment(net, w, e, { type: ONE_WAY });
    addSegment(net, e, n1, { type: STREET });
    addSegment(net, n1, n2, { type: STREET });
    addSegment(net, n2, w, { type: STREET });
    const west = chunkAt(1250, 1250);
    const east = chunkAt(1750, 1250);
    const there = zoneTravelTime(one, west, east) ?? 0;
    const back = zoneTravelTime(one, east, west) ?? 0;
    expect(there).toBeGreaterThan(0);
    expect(back).toBeGreaterThan(there * 3);
  });
});

describe("keeping the table current", () => {
  it("ends a session of road changes with the table a city built from scratch gets, rebuilding over several ticks", () => {
    withSettlesPerTick(2_000, () => {
      const state = createBareState(1);
      const net = state.roads;
      const ids = grid(net, 1010, 1010, 16, 11, 100);
      prepareTravelTimes(state);
      const rng = seedRng(23);
      let multiTick = 0;
      for (let round = 0; round < 12; round++) {
        // A change: take out a few streets, or add a diagonal avenue, or a piece on its own.
        const kind = round % 3;
        if (kind === 0) {
          for (let k = 0; k < 3; k++) {
            const live = [...Array(segmentIdLimit(net)).keys()].filter((s) => isSegment(net, s));
            const seg = live[Math.floor(nextFloat(rng) * live.length)];
            if (seg !== undefined) removeSegment(net, seg);
          }
        } else if (kind === 1) {
          const a = ids[Math.floor(nextFloat(rng) * ids.length)] ?? 0;
          const b = ids[Math.floor(nextFloat(rng) * ids.length)] ?? 0;
          if (a !== b) addSegment(net, a, b, { type: AVENUE });
        } else {
          const x = 3000 + round * 400;
          const p = addNode(net, x, 3000, 0);
          const q = addNode(net, x + 300, 3000, 0);
          addSegment(net, p, q, { type: STREET });
        }
        // Built outside a command, so the test says so, as no game needs to.
        markRoadsChanged(state);
        step(state);
        if (!travelTimesReady(state)) multiTick++;
        // Half the time the next change comes while this one is still rebuilding.
        if (round % 2 === 1) stepUntilReady(state);
      }
      stepUntilReady(state);
      expect(multiTick).toBeGreaterThan(3);
      const fresh = cloneState(state);
      // The size kept from the network's events, which sets the ready tick, is a fresh city's.
      expect(travelRebuildSize(state)).toEqual(travelRebuildSize(fresh));
      expect(travelRebuildSize(fresh).zones).toBeGreaterThan(10);
      expect(allAnswers(state)).toEqual(allAnswers(fresh));
      expect(travelZoneSources(state)).toEqual(travelZoneSources(fresh));
    });
  });

  it("gives the table a fresh city gets when each step's share is smaller than one row's search (#326)", () => {
    // 176 nodes and 40 settles a tick: every row's search stops part way
    // through at least four steps and carries on in the next.
    withSettlesPerTick(40, () => {
      const state = createBareState(1);
      const net = state.roads;
      const ids = grid(net, 1010, 1010, 16, 11, 100);
      prepareTravelTimes(state);
      addSegment(net, ids[0] ?? 0, ids[ids.length - 1] ?? 0, { type: AVENUE });
      markRoadsChanged(state);
      step(state);
      const { nodes, zones, bikeMost } = travelRebuildSize(state);
      expect(nodes).toBe(176);
      // The longest ride reaches every zone of the grid, so the bike's rows may settle as many nodes as the car's (M6-11).
      expect(bikeMost).toBe(zones * nodes);
      // The rows' ticks, after the three steps a rebuild takes to start (#496).
      expect(state.travelReadyAt - state.tick).toBe(Math.ceil((zones * nodes + bikeMost) / 40) + 3);
      // No step settles more than its share, the last one included, which
      // finishes what is left: the ticks were given for every row at a share a tick.
      const settled: number[] = [];
      while (!travelTimesReady(state)) {
        step(state);
        settled.push(travelStepSettled(state));
      }
      expect(Math.max(...settled)).toBeLessThanOrEqual(40);
      expect(settled.filter((n) => n === 40).length).toBeGreaterThan(zones * 4);
      expect(allAnswers(state)).toEqual(allAnswers(cloneState(state)));
    });
  });

  it("gives the bike's rows ticks for no more than a ride reaches, and no step settles more than its share (M6-11)", () => {
    withSettlesPerTick(40, () => {
      /** A strip of streets 9.9 km long, two rows 100 m apart: the rows search a few zones of it, where the car's search the whole. */
      const strip = (protectedLane: boolean): SimState => {
        const state = createBareState(1);
        const ids = grid(state.roads, 1010, 1010, 100, 2, 100);
        if (protectedLane) addSegment(state.roads, ids[0] ?? 0, ids[101] ?? 0, { type: roadTypeIndex("avenueBike") });
        prepareTravelTimes(state);
        addSegment(state.roads, ids[50] ?? 0, ids[151] ?? 0, { type: STREET });
        markRoadsChanged(state);
        step(state);
        return state;
      };
      const plain = strip(false);
      const { nodes, zones, bikeMost } = travelRebuildSize(plain);
      expect(bikeMost).toBeGreaterThan(0);
      expect(bikeMost).toBeLessThan(0.6 * zones * nodes);
      // One road type with a protected lane lets a ride reach further, so the rows get more ticks.
      expect(travelRebuildSize(strip(true)).bikeMost).toBeGreaterThan(bikeMost);
      for (const state of [plain, strip(true)]) {
        const settled: number[] = [];
        while (!travelTimesReady(state)) {
          step(state);
          settled.push(travelStepSettled(state));
        }
        // The rows settled no more than the ticks were given for, so the last step had nothing left to finish.
        const size = travelRebuildSize(state);
        expect(settled.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(size.zones * size.nodes + size.bikeMost);
        expect(settled.at(-1)).toBeLessThanOrEqual(40);
        expect(allAnswers(state)).toEqual(allAnswers(cloneState(state)));
      }
    });
  });

  it("leaves the share of a step that applied a command reading the cells to the steps after it, on the same ready tick (#602)", () => {
    withSettlesPerTick(40, () => {
      /** The grid with an avenue added, eleven steps into its rebuild: past the start, the rows building a share a step. */
      const rebuilding = (): SimState => {
        const state = createBareState(1);
        const ids = grid(state.roads, 1010, 1010, 16, 11, 100);
        prepareTravelTimes(state);
        addSegment(state.roads, ids[0] ?? 0, ids[ids.length - 1] ?? 0, { type: AVENUE });
        markRoadsChanged(state);
        for (let k = 0; k < 11; k++) step(state);
        return state;
      };
      const state = rebuilding();
      const plain = rebuilding();
      expect(travelStepSettled(state)).toBe(40);
      const readyAt = state.travelReadyAt;
      // A step that applied a ZoneCells, as `applyPending` counts it, settles nothing.
      state.cellReads = 1;
      step(state);
      step(plain);
      expect(travelStepSettled(state)).toBe(0);
      expect(travelStepSettled(plain)).toBe(40);
      // A second while one is owed leaves its share too: two may be owed (#1014).
      state.cellReads = 1;
      step(state);
      step(plain);
      expect(travelStepSettled(state)).toBe(0);
      // A third while two are owed settles its share as any step does: an eighth of a share more, until they are made up.
      state.cellReads = 1;
      step(state);
      step(plain);
      const made = [travelStepSettled(state)];
      for (let k = 0; k < 16; k++) {
        step(state);
        step(plain);
        made.push(travelStepSettled(state));
      }
      expect(made).toEqual([...Array<number>(16).fill(45), 40]);
      // Ready on the same tick, with the same table and the same city.
      stepUntilReady(state);
      stepUntilReady(plain);
      expect(state.travelReadyAt).toBe(readyAt);
      expect(plain.tick).toBe(state.tick);
      expect(allAnswers(state)).toEqual(allAnswers(plain));
      expect(hashState(state)).toBe(hashState(plain));
    });
  });

  it("leaves the share of a step that lands a job's last part to the steps after it, on the same ready tick (#1014)", () => {
    withSettlesPerTick(40, () => {
      /** The grid with an avenue added and a test job asked for, eleven steps into its rebuild, as in the test above. */
      const rebuilding = (): SimState => {
        const state = createBareState(1);
        const ids = grid(state.roads, 1010, 1010, 16, 11, 100);
        prepareTravelTimes(state);
        addSegment(state.roads, ids[0] ?? 0, ids[ids.length - 1] ?? 0, { type: AVENUE });
        markRoadsChanged(state);
        state.jobs = { ...state.jobs, sumAsked: 10 };
        for (let k = 0; k < 11; k++) step(state);
        return state;
      };
      const state = rebuilding();
      const plain = rebuilding();
      const job = state.jobs.flight.find((j) => j.kind === "sum");
      const landsOn = job?.land ?? 0;
      expect(landsOn).toBeLessThan(state.travelReadyAt - 2);
      // `plain` lands the same job, but builds its rows as if it did not.
      plain.jobs = { ...plain.jobs, flight: plain.jobs.flight.map((j) => (j.kind === "sum" ? { ...j, start: j.start + 1, land: j.land + 1 } : j)) };
      while (state.tick < landsOn) {
        expect(jobEndsLandingNext(state)).toBe(false);
        step(state);
        step(plain);
      }
      expect(jobEndsLandingNext(state)).toBe(true);
      expect(jobEndsLandingNext(plain)).toBe(false);
      const readyAt = state.travelReadyAt;
      step(state);
      step(plain);
      expect(state.jobs.flight.some((j) => j.kind === "sum")).toBe(false);
      expect(travelStepSettled(state)).toBe(0);
      expect(travelStepSettled(plain)).toBe(40);
      const made: number[] = [];
      for (let k = 0; k < 8; k++) {
        step(state);
        made.push(travelStepSettled(state));
      }
      expect(made).toEqual([45, 45, 45, 45, 45, 45, 45, 45]);
      stepUntilReady(state);
      stepUntilReady(plain);
      expect(state.travelReadyAt).toBe(readyAt);
      expect(allAnswers(state)).toEqual(allAnswers(plain));
    });
  });

  it("opens a row from a small island of road for the nodes it reaches, and still matches a fresh city (#326)", () => {
    // The grid and a dozen short streets apart from it, each its own zone:
    // most rows reach two nodes, and the table must still be the fresh one.
    withSettlesPerTick(40, () => {
      const state = createBareState(1);
      const net = state.roads;
      grid(net, 1010, 1010, 16, 11, 100);
      prepareTravelTimes(state);
      for (let k = 0; k < 12; k++) {
        const x = 3000 + (k % 6) * CHUNK_SIZE;
        const z = 4000 + Math.floor(k / 6) * CHUNK_SIZE;
        addSegment(net, addNode(net, x, z, 0), addNode(net, x + 100, z, 0), { type: STREET });
      }
      markRoadsChanged(state);
      step(state);
      stepUntilReady(state);
      const fresh = cloneState(state);
      expect(allAnswers(state)).toEqual(allAnswers(fresh));
      expect(travelZoneSources(state)).toEqual(travelZoneSources(fresh));
    });
  });

  it("refuses to answer while a change of roads is being rebuilt, and answers from the tick it is ready by", () => {
    withSettlesPerTick(2_000, () => {
      const state = createBareState(1);
      const ids = grid(state.roads, 1010, 1010, 16, 11, 100);
      prepareTravelTimes(state);
      addSegment(state.roads, ids[0] ?? 0, ids[17] ?? 0, { type: STREET });
      markRoadsChanged(state);
      step(state);
      // Zones with a road times road nodes over the nodes a tick, and as many
      // again for the bike's rows, whose longest ride reaches every zone
      // (M6-11): 2 * 12 * 176 / 2000, 3 ticks of rows after the step of the
      // change and the three steps the rebuild takes to start: one left to
      // the cells, one that finds the sources, one that compacts the graph (#496).
      expect(state.travelReadyAt).toBe(state.tick - 1 + 3 + 4);
      expect(() => zoneTravelTime(state, 0, 0)).toThrow(/still being rebuilt/);
      for (let i = 0; i < 5; i++) {
        step(state);
        // No row is built in the three steps of the start, and nothing reads the table before it is whole.
        if (i < 3) expect(travelStepSettled(state)).toBe(0);
        expect(travelTimesReady(state)).toBe(false);
      }
      expect(travelStepSettled(state)).toBeGreaterThan(0);
      step(state);
      expect(travelTimesReady(state)).toBe(true);
      expect(zoneTravelTime(state, 2 * CHUNKS_PER_SIDE + 2, 4 * CHUNKS_PER_SIDE + 5)).toBeGreaterThan(0);
    });
  });

  it("rebuilds a small city in the step that changed it", () => {
    const state = createBareState(1);
    const ids = grid(state.roads, 1010, 1010, 4, 4, 100);
    prepareTravelTimes(state);
    const before = zoneTravelTime(state, chunkAt(1010, 1010), chunkAt(1010, 1010));
    addSegment(state.roads, ids[0] ?? 0, ids[5] ?? 0, { type: STREET });
    markRoadsChanged(state);
    step(state);
    expect(state.travelReadyAt).toBe(0);
    expect(state.tick).toBe(1);
    expect(travelTimesReady(state)).toBe(true);
    expect(zoneTravelTime(state, chunkAt(1010, 1010), chunkAt(1010, 1010))).toBe(before);
  });
});

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000)
// (build-road.test.ts), across the line between zones at x = 4500.
const SEED = 2026;
const WEST = chunkAt(4300, 4600);
const EAST = chunkAt(4600, 4600);

/** Sends one command from p1 and steps once. */
function send(state: SimState, seq: number, type: string, payload: unknown): void {
  expect(submit(state, { seq, playerId: "p1", type, payload })).toEqual({ ok: true });
  step(state);
}

/** A town in two halves either side of x = 4500, joined by one street. Returns the joining street's segment. */
function twoHalves(state: SimState): number {
  send(state, 1, "BuildRoad", { from: { x: 4150, z: 4600 }, to: { x: 4450, z: 4600 }, type: "street" });
  send(state, 2, "BuildRoad", { from: { x: 4300, z: 4450 }, to: { x: 4300, z: 4750 }, type: "street" });
  send(state, 3, "BuildRoad", { from: { x: 4550, z: 4600 }, to: { x: 4690, z: 4600 }, type: "street" });
  send(state, 4, "BuildRoad", { from: { x: 4600, z: 4450 }, to: { x: 4600, z: 4750 }, type: "street" });
  send(state, 5, "BuildRoad", { from: { x: 4450, z: 4600 }, to: { x: 4550, z: 4600 }, type: "street" });
  const record = state.undo[state.undo.length - 1];
  const joins = record?.ops.filter((op) => op.op === "addSeg").map((op) => op.id) ?? [];
  expect(joins).toHaveLength(1);
  return joins[0] ?? NONE;
}

describe("a town in two halves", () => {
  it("finds no route between the halves once the only road between them is bulldozed", () => {
    const state = createState(SEED);
    prepareDerived(state);
    const join = twoHalves(state);
    stepUntilReady(state);
    expect(zoneTravelTime(state, WEST, EAST)).toBeGreaterThan(0);
    expect(zoneTravelTime(state, EAST, WEST)).toBeGreaterThan(0);
    send(state, 6, "BulldozeRoad", { segments: [join] });
    stepUntilReady(state);
    expect(zoneTravelTime(state, WEST, EAST)).toBeNull();
    expect(zoneTravelTime(state, EAST, WEST)).toBeNull();
    // Each half still reaches itself.
    expect(zoneTravelTime(state, WEST, WEST)).toBe(ROUTING_BALANCE.travelTimes.sameZoneSeconds);
    expect(zoneTravelTime(state, EAST, EAST)).toBe(ROUTING_BALANCE.travelTimes.sameZoneSeconds);
  });

  it("resumes a city saved while the table rebuilds to the same answers on the same ticks, and replays to the same state", () => {
    withSettlesPerTick(5, () => {
      const live = createState(SEED);
      prepareDerived(live);
      const join = twoHalves(live);
      stepUntilReady(live);
      send(live, 6, "BulldozeRoad", { segments: [join] });
      expect(live.travelReadyAt).toBeGreaterThan(live.tick + 1);
      step(live);
      expect(travelTimesReady(live)).toBe(false);
      const loaded = deserialize(serialize(live)).state;
      prepareDerived(loaded);
      expect(hashState(loaded)).toBe(hashState(live));
      let readyOn = -1;
      for (let i = 0; i < 40; i++) {
        // A street rejoins the halves while the bulldoze still rebuilds, in both cities.
        if (i === 3) for (const s of [live, loaded]) send(s, 7, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
        else for (const s of [live, loaded]) step(s);
        expect(hashState(loaded)).toBe(hashState(live));
        expect(travelTimesReady(loaded)).toBe(travelTimesReady(live));
        if (travelTimesReady(live)) {
          if (readyOn < 0) readyOn = live.tick;
          expect(answersWithin(loaded, [WEST, EAST])).toEqual(answersWithin(live, [WEST, EAST]));
        }
      }
      expect(readyOn).toBeGreaterThan(0);
      // The bulldoze's rebuild came in dirty, so the street's is the one after it (#605).
      expect(live.travelDirty).toBe(false);
      stepUntilReady(live);
      stepUntilReady(loaded);
      expect(hashState(loaded)).toBe(hashState(live));
      expect(zoneTravelTime(live, WEST, EAST)).toBeGreaterThan(0);
      expect(answersWithin(loaded, [WEST, EAST])).toEqual(answersWithin(live, [WEST, EAST]));
      const replayed = replay(live.seed, live.log, live.tick);
      expect(hashState(replayed)).toBe(hashState(live));
    });
  });
});

/** What a reader that cannot wait reads from `from` to `to`: seconds, null for no route, or "none" while the city holds no table it may read. */
function readable(state: SimState, from: number, to: number): number | null | "none" {
  const r = readableTravelTimes(state);
  if (!r) return "none";
  const seconds = r.table[from * TRAVEL_ZONES + to] ?? NO_ROUTE_SECONDS;
  return seconds === NO_ROUTE_SECONDS ? null : seconds;
}

describe("a change while the table rebuilds (#605)", () => {
  /** The town in two halves, its table built, rebuilding at `settles` nodes a tick. */
  const town = (): SimState => {
    const state = createState(SEED);
    prepareDerived(state);
    twoHalves(state);
    stepUntilReady(state);
    return state;
  };
  const STREET_AT = { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" };

  it("completes a table at least every two rebuilds while the roads change every 40 ticks", () => {
    withSettlesPerTick(1, () => {
      const state = town();
      let seq = 10;
      // A street, then its undo, every 40 ticks: each a change of roads.
      const change = () => send(state, seq++, (seq & 1) === 0 ? "BuildRoad" : "Undo", (seq & 1) === 0 ? STREET_AT : {});
      change();
      const length = state.travelReadyAt - state.tick;
      // Longer than the 40 ticks between changes: until #605 each change started it again and none ever finished.
      expect(length).toBeGreaterThan(80);
      const completed: number[] = [];
      const end = state.tick + 8 * length;
      while (state.tick < end) {
        if (state.tick % 40 === 0) change();
        else step(state);
        // The tick a rebuild is ready on, which a dirty one's successor leaves on the next step.
        if (state.tick === state.travelReadyAt || (state.travelDirty && state.tick >= state.travelReadyAt)) completed.push(state.tick);
        // A reader that cannot wait always has a whole table.
        expect(readableTravelTimes(state)).not.toBeNull();
      }
      expect(completed.length).toBeGreaterThan(3);
      const gaps = completed.slice(1).map((t, i) => t - (completed[i] as number));
      // One rebuild for the roads it began from, then one for every change since, each a rebuild's length and its start steps.
      for (const gap of gaps) expect(gap).toBeLessThanOrEqual(2 * (length + 4));
    });
  });

  it("gives the same city saved and loaded on any tick of a dirty rebuild as the one never saved", () => {
    withSettlesPerTick(5, () => {
      const live = town();
      send(live, 10, "BuildRoad", STREET_AT);
      for (let k = 0; k < 6; k++) step(live);
      // A second change on a later tick: dirty, on the same ready tick.
      const readyAt = live.travelReadyAt;
      send(live, 11, "Undo", {});
      expect(live.travelDirty).toBe(true);
      expect(live.travelReadyAt).toBe(readyAt);
      // Every tick from here until the rebuild after the dirty one is ready.
      const saves: { tick: number; bytes: Uint8Array }[] = [];
      const ticks: number[] = [];
      const hashes: string[] = [];
      const answers: (number | null | "none")[] = [];
      while (live.travelDirty || !travelTimesReady(live)) {
        saves.push({ tick: live.tick, bytes: serialize(live) });
        step(live);
        ticks.push(live.tick);
        hashes.push(hashState(live));
        answers.push(readable(live, WEST, EAST));
      }
      expect(saves.length).toBeGreaterThan(20);
      // The saves while it was dirty carry the graph it builds on, which a loaded city builds the table from.
      const dirtySaves = saves.filter(({ bytes }) => deserialize(bytes).state.travelGraph !== null).length;
      expect(dirtySaves).toBeGreaterThan(10);
      // The street came and went: the table after the dirty one is the town's again, and it was built.
      expect(live.travelDirty).toBe(false);
      for (const { tick, bytes } of saves) {
        const loaded = deserialize(bytes).state;
        if (tick % 2 === 0) prepareDerived(loaded);
        let at = ticks.indexOf(tick + 1);
        while (at < ticks.length) {
          step(loaded);
          expect(hashState(loaded), `saved on tick ${tick}, at tick ${loaded.tick}`).toBe(hashes[at]);
          expect(readable(loaded, WEST, EAST), `saved on tick ${tick}, at tick ${loaded.tick}`).toBe(answers[at]);
          at++;
        }
      }
    });
  });
});

describe("a dirty rebuild, copied or loaded (#605)", () => {
  /** The town in two halves with a dirty rebuild: a street, then its undo past the start steps. */
  const dirtyTown = (): SimState => {
    const live = createState(SEED);
    prepareDerived(live);
    twoHalves(live);
    stepUntilReady(live);
    send(live, 10, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
    for (let k = 0; k < 6; k++) step(live);
    send(live, 11, "Undo", {});
    expect(live.travelDirty).toBe(true);
    // The step of the change builds no rows: the steps after it make its share up (#602, #605).
    expect(travelStepSettled(live)).toBe(0);
    step(live);
    expect(travelStepSettled(live)).toBeGreaterThan(0);
    return live;
  };

  it("reads the dirty rebuild's table on its ready tick in a city loaded without its derived data, a command on that tick included", () => {
    withSettlesPerTick(5, () => {
      const live = dirtyTown();
      const loaded = deserialize(serialize(live)).state;
      while (live.tick < live.travelReadyAt) {
        step(live);
        step(loaded);
      }
      // On the ready tick, before its step: a command reads the table first (startTravelWatch).
      for (const s of [live, loaded]) send(s, 12, "SetSpeed", { speed: 2 });
      expect(hashState(loaded)).toBe(hashState(live));
      stepUntilReady(live);
      stepUntilReady(loaded);
      expect(hashState(loaded)).toBe(hashState(live));
      expect(readable(loaded, WEST, EAST)).toBe(readable(live, WEST, EAST));
    });
  });

  it("saves and steps a copy of a dirty city, as a replay that paused makes one, to the same city", () => {
    withSettlesPerTick(5, () => {
      const live = dirtyTown();
      send(live, 12, "SetSpeed", { speed: 0 });
      send(live, 13, "BuildRoad", { from: { x: 4300, z: 4800 }, to: { x: 4600, z: 4800 }, type: "street" });
      const replayed = replay(live.seed, live.log, live.tick);
      expect(hashState(replayed)).toBe(hashState(live));
      // The copy holds the graph, so it saves, and loaded steps on as the live city does.
      const loaded = deserialize(serialize(replayed)).state;
      for (const s of [live, replayed, loaded]) send(s, 14, "SetSpeed", { speed: 1 });
      for (const s of [live, replayed, loaded]) stepUntilReady(s);
      expect(hashState(replayed)).toBe(hashState(live));
      expect(hashState(loaded)).toBe(hashState(live));
    });
  });
});

describe("a dirty rebuild in a save (#605)", () => {
  it("will not write or load a save whose rebuild is dirty with no graph, has a graph with none dirty, or a graph that is not one", () => {
    withSettlesPerTick(5, () => {
      const state = createState(SEED);
      prepareDerived(state);
      twoHalves(state);
      stepUntilReady(state);
      send(state, 10, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
      for (let k = 0; k < 6; k++) step(state);
      send(state, 11, "Undo", {});
      expect(state.travelDirty).toBe(true);
      const good = deserialize(serialize(state)).state;
      const graph = good.travelGraph as NonNullable<SimState["travelGraph"]>;
      expect(graph).not.toBeNull();
      const breaks: SimState[] = [
        { ...good, travelGraph: null },
        { ...good, travelDirty: false },
        { ...good, travelStart: good.tick + 1 },
        { ...good, travelGraph: { ...graph, first: graph.first.slice(1) } },
        { ...good, travelGraph: { ...graph, to: Int32Array.from(graph.to, () => graph.zoneOf.length) } },
        { ...good, travelGraph: { ...graph, time: Float64Array.from(graph.time, () => -1) } },
        { ...good, travelGraph: { ...graph, compactSources: new Int32Array(3) } },
      ];
      for (const bad of breaks) expect(() => deserialize(serialize(bad))).toThrow(/travel rebuild/);
    });
  });
});

describe("the last whole table (#313)", () => {
  it("is read while a change of roads rebuilds, through further changes, and let go once the rebuild is ready", () => {
    withSettlesPerTick(5, () => {
      const state = createState(SEED);
      prepareDerived(state);
      const join = twoHalves(state);
      stepUntilReady(state);
      const across = zoneTravelTime(state, WEST, EAST);
      expect(across).toBeGreaterThan(0);
      // The streets' own rebuild held a copy up to its ready tick, and the step after lets it go.
      step(state);
      expect(state.travelLast).toBeNull();
      send(state, 6, "BulldozeRoad", { segments: [join] });
      expect(travelTimesReady(state)).toBe(false);
      const held = state.travelLast;
      expect(held?.tick).toBe(state.tick - 1);
      // The halves are apart, but the table being read is the one from before.
      expect(readable(state, WEST, EAST)).toBe(across);
      for (let i = 0; i < 3; i++) step(state);
      // A change while it rebuilds keeps the table from before the first.
      send(state, 7, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
      expect(state.travelLast).toBe(held);
      expect(readable(state, WEST, EAST)).toBe(across);
      stepUntilReady(state);
      // Ready: the reader reads the roads as they are, and the copy goes on the next step.
      const rejoined = zoneTravelTime(state, WEST, EAST);
      expect(rejoined).toBeGreaterThan(0);
      expect(rejoined).not.toBe(across);
      expect(readable(state, WEST, EAST)).toBe(rejoined);
      step(state);
      expect(state.travelLast).toBeNull();
      expect(hashState(replay(state.seed, state.log, state.tick))).toBe(hashState(state));
    });
  });

  it("is not held by a city whose rebuild began before it could be, as one saved before version 27", () => {
    withSettlesPerTick(5, () => {
      const state = createState(SEED);
      prepareDerived(state);
      const join = twoHalves(state);
      stepUntilReady(state);
      send(state, 6, "BulldozeRoad", { segments: [join] });
      state.travelLast = null;
      expect(readable(state, WEST, EAST)).toBe("none");
      send(state, 7, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
      expect(state.travelLast).toBeNull();
    });
  });
});

describe("what counts as a change of roads", () => {
  it("is only a command the step applies: a check that builds a grid and takes it back moves nothing", () => {
    withSettlesPerTick(5, () => {
      const state = createState(SEED);
      prepareDerived(state);
      twoHalves(state);
      stepUntilReady(state);
      const readyAt = state.travelReadyAt;
      // validateCommand rehearses a grid by building it and taking it back, as submit does.
      const grid = { origin: { x: 4150, z: 4800 }, along: { x: 4450, z: 4800 }, across: { x: 4150, z: 4950 }, depth: 84, width: 84, type: "street" };
      expect(validateCommand(state, { seq: 9, playerId: "p1", type: "BuildRoadGrid", payload: grid })).toEqual({ ok: true });
      step(state);
      expect(state.travelReadyAt).toBe(readyAt);
      expect(travelTimesReady(state)).toBe(true);
      expect(hashState(replay(state.seed, state.log, state.tick))).toBe(hashState(state));
      // The same grid sent as a command is a change.
      send(state, 9, "BuildRoadGrid", grid);
      expect(state.travelReadyAt).toBeGreaterThan(state.tick);
      expect(hashState(replay(state.seed, state.log, state.tick))).toBe(hashState(state));
    });
  });
});

describe("paused steps", () => {
  it("give the ready tick a replay gives, when a tick's commands applied over several paused steps", () => {
    withSettlesPerTick(1, () => {
      const live = createState(SEED);
      prepareDerived(live);
      twoHalves(live);
      stepUntilReady(live);
      // Exactly one tick's work, so the street pushes it over and its undo brings it back.
      const net = live.roads;
      let nodes = 0;
      for (let n = 0; n < nodeIdLimit(net); n++) if (isNode(net, n) && net.nodeFirstSeg[n] !== NONE) nodes++;
      const rows = travelZoneSources(live).filter((z) => z !== NONE).length;
      // With the most the bike's rows may settle (M6-11).
      ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = rows * nodes + travelRebuildSize(live).bikeMost;
      for (let i = 0; i < 5; i++) step(live);
      send(live, 20, "SetSpeed", { speed: 0 });
      const tick = live.tick;
      send(live, 21, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
      const pushed = live.travelReadyAt;
      for (let i = 0; i < 3; i++) step(live);
      send(live, 22, "Undo", {});
      expect(live.tick).toBe(tick);
      send(live, 23, "SetSpeed", { speed: 1 });
      expect(pushed).toBeGreaterThan(tick);
      // The undo was a small change again: readable at once, from the tick it applied on.
      expect(live.travelReadyAt).toBe(tick);
      // On past the first assignment's landing, which starts a rebuild of its own (#479).
      for (let i = 0; i < 20; i++) step(live);
      expect(hashState(replay(live.seed, live.log, live.tick))).toBe(hashState(live));
    });
  });

  it("hold the table from before a tick's first command, when a small change and then a big one applied over paused steps (#313)", () => {
    withSettlesPerTick(1, () => {
      const live = createState(SEED);
      prepareDerived(live);
      twoHalves(live);
      stepUntilReady(live);
      const net = live.roads;
      let nodes = 0;
      for (let n = 0; n < nodeIdLimit(net); n++) if (isNode(net, n) && net.nodeFirstSeg[n] !== NONE) nodes++;
      const rows = travelZoneSources(live).filter((z) => z !== NONE).length;
      // With the most the bike's rows may settle (M6-11).
      ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = rows * nodes + travelRebuildSize(live).bikeMost;
      for (let i = 0; i < 5; i++) step(live);
      const across = zoneTravelTime(live, WEST, EAST);
      send(live, 20, "SetSpeed", { speed: 0 });
      const tick = live.tick;
      // Undoing the street that joins the halves leaves less to rebuild: ready at once.
      send(live, 21, "Undo", {});
      expect(live.travelReadyAt).toBe(tick);
      expect(zoneTravelTime(live, WEST, EAST)).toBeNull();
      expect(live.travelLast?.tick).toBe(tick);
      // Saved between the paused steps, as an autosave may.
      const loaded = deserialize(serialize(live)).state;
      prepareDerived(loaded);
      for (const s of [live, loaded]) {
        // A longer street, on the same tick: more than a tick's work.
        send(s, 22, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
        expect(s.travelReadyAt).toBeGreaterThan(tick);
        // The table from before the tick's first command, which joined the halves.
        expect(readable(s, WEST, EAST)).toBe(across);
        send(s, 23, "SetSpeed", { speed: 1 });
      }
      expect(hashState(loaded)).toBe(hashState(live));
      expect(hashState(replay(live.seed, live.log, live.tick))).toBe(hashState(live));
      for (let i = 0; i < 10; i++) for (const s of [live, loaded]) step(s);
      expect(hashState(loaded)).toBe(hashState(live));
      expect(hashState(replay(live.seed, live.log, live.tick))).toBe(hashState(live));
    });
  });

  it("keep the copy a replay keeps, when a small change part way through a rebuild brings the ready tick back on a paused tick (#313)", () => {
    withSettlesPerTick(1, () => {
      const live = createState(SEED);
      prepareDerived(live);
      const join = twoHalves(live);
      stepUntilReady(live);
      const net = live.roads;
      let nodes = 0;
      for (let n = 0; n < nodeIdLimit(net); n++) if (isNode(net, n) && net.nodeFirstSeg[n] !== NONE) nodes++;
      const rows = travelZoneSources(live).filter((z) => z !== NONE).length;
      // With the most the bike's rows may settle (M6-11).
      ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = rows * nodes + travelRebuildSize(live).bikeMost;
      for (let i = 0; i < 5; i++) step(live);
      const across = zoneTravelTime(live, WEST, EAST);
      // A longer street, unpaused: more than a tick's work, so the copy is taken.
      send(live, 20, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
      expect(live.travelReadyAt).toBeGreaterThan(live.tick);
      send(live, 21, "SetSpeed", { speed: 0 });
      const tick = live.tick;
      expect(live.travelReadyAt).toBeGreaterThan(tick);
      // Paused, part way through: the street and the join go, which leaves less to rebuild than before either.
      // A tick after the street's, in the rebuild's start steps, so it starts again rather than turn dirty (#605).
      send(live, 22, "Undo", {});
      send(live, 23, "BulldozeRoad", { segments: [join] });
      expect(live.travelDirty).toBe(false);
      expect(live.travelReadyAt).toBe(tick);
      const loaded = deserialize(serialize(live)).state;
      prepareDerived(loaded);
      for (const s of [live, loaded]) {
        // Another change on the same paused tick keeps the copy from before the first street.
        send(s, 24, "BuildRoad", { from: { x: 4300, z: 4700 }, to: { x: 4600, z: 4700 }, type: "street" });
        expect(readable(s, WEST, EAST)).toBe(across);
        send(s, 25, "SetSpeed", { speed: 1 });
      }
      expect(hashState(loaded)).toBe(hashState(live));
      expect(hashState(replay(live.seed, live.log, live.tick))).toBe(hashState(live));
      for (let i = 0; i < 10; i++) for (const s of [live, loaded]) step(s);
      expect(hashState(loaded)).toBe(hashState(live));
      expect(hashState(replay(live.seed, live.log, live.tick))).toBe(hashState(live));
    });
  });

  it("refuse a read between a command that changed the roads and the step's catch-up", () => {
    const state = createBareState(1);
    const ids = grid(state.roads, 1010, 1010, 4, 4, 100);
    prepareTravelTimes(state);
    addSegment(state.roads, ids[0] ?? 0, ids[5] ?? 0, { type: STREET });
    markRoadsChanged(state);
    expect(() => zoneTravelTime(state, 0, 0)).toThrow(/not caught up/);
    step(state);
    expect(zoneTravelTime(state, 0, 0)).toBeNull();
  });
});

describe("between buildings", () => {
  it("reads two buildings' time from their zones, and gives two in one zone the short fixed time", () => {
    const { state } = runFixture(growthFixture);
    const ids = [...state.buildings.flags.keys()].filter((id) => buildingInfo(state, id) !== null);
    expect(ids.length).toBeGreaterThan(1);
    const [a = 0, b = 0] = ids;
    expect(buildingTravelZone(state, a)).toBe(buildingInfo(state, a)?.chunk);
    expect(buildingTravelTime(state, a, b)).toBe(zoneTravelTime(state, buildingTravelZone(state, a), buildingTravelZone(state, b)));
    expect(buildingTravelTime(state, a, a)).toBe(ROUTING_BALANCE.travelTimes.sameZoneSeconds);
    expect(() => buildingTravelTime(state, a, 99_999)).toThrow(/does not exist/);
  });
});
