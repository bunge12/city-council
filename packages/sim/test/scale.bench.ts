// Timings on the M1 scale network (issue M1-17): the city `buildScaleCity`
// makes through commands on seed 2026, 30,000 segments of street grids,
// curves and bridges on real terrain. Run with `pnpm bench`, kept out of
// `pnpm test`. Vitest does the timing; nothing here reads the clock
// (CLAUDE.md rule 3).
//
// The other benches time one thing each on a flat synthetic grid. This one
// takes the measurements M1's close-out asks for on one generated city and
// reports them together, for the pull request and the PRD. Since M2-03 it
// also times the zoning cells: generating all of them, and keeping them
// current through one BuildRoad. Since M2-04, one ZoneCells at the cap.

import { expect, test, vi } from "vitest";
import { collect, hold } from "./budget";
import { budgetFigure } from "../src/budgets";
import {
  COMMANDS,
  NETWORKS_ROAD,
  ZONING_BALANCE,
  deserialize,
  draftInterchange,
  planItems,
  findRouteBetween,
  gridEffects,
  planRoad,
  planRoadGrid,
  planZoneCells,
  pricePlan,
  prepareDerived,
  parallelPair,
  previewBuildRoadPair,
  previewPlan,
  rehearsePlan,
  segmentEnds,
  roadEffects,
  routingGraphOf,
  serialize,
  serializeDetached,
  serializeDetachedSteps,
  step,
  type BuildRoadPayload,
  type BuildRoadGridPayload,
  type Command,
  type PlanItemInput,
  type ZoneCellsPayload,
} from "../src/index";
import { loadScaleCity } from "./scale-fixture";
import { beforeTheRule } from "./same-level-rule";
import { blockById, blockIndexOf, buildBlockIndex, listBlocks } from "../src/roads/blocks";
import { buildRoad, type RoadPlan } from "../src/roads/build";
import { buildRoadGrid, checkRoadGrid } from "../src/roads/grid";
import { endJournal, isSegment, reverseOps, segmentCount, startJournal, type NetworkOp, type RoadNetwork } from "../src/roads/network";
import { roadIndexOf } from "../src/roads/spatial";
import { diamondInterchange } from "../src/roads/interchange";
import { ROAD_BUILD, ROAD_CUSTOM_TYPES } from "../src/roads/balance";
import { terrainOf } from "../src/terrain/cache";
import { buildCellIndex, settleCells, stepCells, syncCells } from "../src/zoning/cell-index";

// The trumpet case builds a highway ending on another at one level, as a city saved before M5.6-14 could (#825).
vi.mock("../src/roads/same-level", async (importOriginal) => (await import("./same-level-rule")).sameLevelRuleMock(await importOriginal()));

const LINE = 96;
const SPAN = 6 * LINE;

const { state, counts, grids } = loadScaleCity();
const net = state.roads;
const terrain = terrainOf(state.seed);
// Everything a host keeps current, so each change pays for all of it.
prepareDerived(state);

/** A straight street a quarter of the way into a row of blocks that splits exactly `n` segments. */
function roadCrossing(n: number): { payload: BuildRoadPayload; plan: RoadPlan } {
  for (const g of grids) {
    for (let row = 0; row < 6; row++) {
      const z = g.z + row * LINE + 24;
      for (let end = g.x + 24; end <= g.x + SPAN + 2 * LINE; end += 24) {
        const payload = { from: { x: g.x - 24, z }, to: { x: end, z }, type: "street" };
        const result = planRoad(net, terrain, payload);
        if (!result.ok) continue;
        const splits = result.plan.stops.reduce((sum, s) => sum + s.splits.length, 0);
        if (splits === n) return { payload, plan: result.plan };
        if (splits > n) break;
      }
    }
  }
  throw new Error(`no road splits ${n} segments`);
}

/**
 * A grid at the cap laid over one of the city's own grids, offset so its
 * streets cross the city's: 5 by 6 lines, each of its 49 sections splitting
 * one of the city's streets, which comes to 343 of the 360 the cap allows
 * (issue 88). Of the grids that fit, the one with the most work.
 */
function gridOverStreets(): BuildRoadGridPayload {
  let best: { payload: BuildRoadGridPayload; work: number } | null = null;
  for (const g of grids) {
    for (const off of [24, 72]) {
      const o = { x: g.x + off, z: g.z + off };
      const payload = { origin: o, along: { x: o.x + 4 * LINE, z: o.z }, across: { x: o.x, z: o.z + 5 * LINE }, depth: 84, width: 84, type: "street" };
      const result = planRoadGrid(net, terrain, payload);
      if (!result.ok || (best && result.plan.work <= best.work)) continue;
      if (checkRoadGrid(net, terrain, result.plan) === null) best = { payload, work: result.plan.work };
    }
    if (best && best.work * 1.1 > ROAD_BUILD.gridMaxSections) break;
  }
  if (!best) throw new Error("no grid at the cap fits over the city's streets");
  return best.payload;
}

/** Builds `plan` on `on` with the journal open, as the step does. */
function buildOn(on: RoadNetwork, plan: RoadPlan): NetworkOp[] {
  startJournal(on);
  buildRoad(on, terrain, plan);
  return endJournal(on);
}
const build = (plan: RoadPlan): NetworkOp[] => buildOn(net, plan);
const round = (v: number): number => Math.round(v * 1000) / 1000;

function applyGrid(payload: BuildRoadGridPayload): NetworkOp[] {
  const result = planRoadGrid(net, terrain, payload);
  if (!result.ok) throw new Error(result.reason);
  startJournal(net);
  const problem = buildRoadGrid(net, terrain, result.plan);
  const ops = endJournal(net);
  if (problem) throw new Error(problem.reason);
  return ops;
}

/**
 * A ZoneCells at the cap: as many rectangles as one command takes, each as
 * big as one may be, laid side by side in a square over the part of the
 * city where that square covers the most open cells.
 */
function zoningAtCap(): { command: Command; cells: number } {
  const side = ZONING_BALANCE.maxRectSide;
  const count = ZONING_BALANCE.maxRectsPerCommand;
  const perRow = Math.ceil(Math.sqrt(count));
  let best: { command: Command; cells: number } | null = null;
  for (const g of grids) {
    const rects: ZoneCellsPayload["rects"] = [];
    for (let k = 0; k < count; k++) {
      const x = g.x + (k % perRow) * side;
      const z = g.z + Math.floor(k / perRow) * side + side / 2;
      rects.push({ from: { x, z }, to: { x: x + side, z }, width: side });
    }
    const payload: ZoneCellsPayload = { zone: "residential", density: 1, rects };
    const result = planZoneCells(state, payload);
    if (result.ok && (!best || result.plan.cells.length > best.cells)) {
      best = { command: { seq: 0, playerId: "bench", type: "ZoneCells", payload }, cells: result.plan.cells.length };
    }
  }
  if (!best) throw new Error("no ground to zone");
  return best;
}

const crossing = roadCrossing(10);
const zoning = zoningAtCap();
const grid = gridOverStreets();
// A street through one block, for the block update on its own.
const blockStreet = roadCrossing(1);
// The same city with the spatial index and the routing graph but no blocks.
const bare = deserialize(serialize(state)).state.roads;
roadIndexOf(bare);
routingGraphOf(bare);
const first = grids[0];
const last = grids.at(-1);

test("the M1 scale network", async ({ bench, annotate }) => {
  if (!first || !last) throw new Error("no grids");
  const plannedGrid = planRoadGrid(net, terrain, grid);
  if (!plannedGrid.ok) throw new Error(plannedGrid.reason);
  const gridPlan = plannedGrid.plan;
  const segments = segmentCount(net);
  expect(segments).toBeGreaterThanOrEqual(30_000);
  const blocks = blockIndexOf(net);
  const blockCount = listBlocks(blocks).length;
  const graph = routingGraphOf(net);
  const route = findRouteBetween(graph, first.x, first.z, last.x, last.z, { networks: NETWORKS_ROAD });
  if (!route.ok) throw new Error(route.reason);

  // Each run changes the network and takes the change back, so every run
  // starts from the same city. Taking back costs about what building does,
  // so the build times are up to twice what the step itself spends.
  // A grid at the cap over the city's streets is too big a change to walk
  // its cells in one tick, so they settle over the next few (M2-03). These
  // cases time one step each: the one that applies the grid, the one that
  // takes it back, and one slice of the walk in between. Hooks outside the
  // timing put the city back.
  let gridOps: NetworkOp[] = [];
  const hooked: Record<string, { fn: () => void; beforeEach?: () => void; afterEach?: () => void }> = {
    "the step that applies one BuildRoadGrid at the cap over existing streets, its cells left to settle": {
      // What step() does: the command, then the cells (step.ts). The step
      // that lays a big change out walks none of it, but it is timed here
      // so a step that starts to is caught.
      fn: () => {
        gridOps = applyGrid(grid);
        blockById(blocks, 0);
        stepCells(state);
        settleCells(state);
      },
      afterEach: () => {
        syncCells(state);
        reverseOps(net, gridOps);
        blockById(blocks, 0);
        syncCells(state);
      },
    },
    "the step that takes that grid back, its cells left to settle": {
      beforeEach: () => {
        gridOps = applyGrid(grid);
        blockById(blocks, 0);
        syncCells(state);
      },
      fn: () => {
        reverseOps(net, gridOps);
        blockById(blocks, 0);
        stepCells(state);
      },
      afterEach: () => void syncCells(state),
    },
    "one step's slice of that grid's cells settling": {
      beforeEach: () => {
        gridOps = applyGrid(grid);
        stepCells(state);
        // The step that applied it walks none of it: the next one walks the first slice.
        settleCells(state);
      },
      fn: () => settleCells(state),
      afterEach: () => {
        syncCells(state);
        reverseOps(net, gridOps);
        syncCells(state);
      },
    },
    // M2-04. Every cell under the rectangles changes, which is the most
    // work the command can do. The hook unzones them again.
    "the step that applies one ZoneCells at the cap, every open cell under it changing": {
      fn: () => {
        if (COMMANDS["ZoneCells"]?.applyIfValid?.(state, zoning.command) !== null) throw new Error("the ZoneCells was refused");
      },
      afterEach: () => {
        state.cells.zone.fill(0);
        state.cells.density.fill(0);
      },
    },
  };
  // An autosave is written a part at a time, one part between two ticks
  // (issue #83, snapshot.ts), so each part is what holds a tick up. Each
  // part is timed on its own: the hook writes the parts before it, and
  // finishes the save after.
  let save: ReturnType<typeof serializeDetachedSteps> | null = null;
  const saveParts = (() => {
    const steps = serializeDetachedSteps(state);
    let n = 1;
    while (!steps.next().done) n++;
    return n;
  })();
  const partNames: string[] = [];
  for (let part = 0; part < saveParts; part++) {
    const name = `part ${part + 1} of ${saveParts} of an autosave, written between two ticks`;
    partNames.push(name);
    hooked[name] = {
      beforeEach: () => {
        save = serializeDetachedSteps(state);
        for (let i = 0; i < part; i++) save.next();
      },
      fn: () => void save?.next(),
      afterEach: () => {
        while (save && !save.next().done);
        save = null;
      },
    };
  }
  const cases: Record<string, () => void> = {
    // Plan and build, with the spatial index, the routing graph, the
    // blocks and the zoning cells kept current, then the take-back.
    "the step that applies one BuildRoad crossing ten segments, and taking it back": () => {
      const result = planRoad(net, terrain, crossing.payload);
      if (!result.ok) throw new Error(result.reason);
      const ops = build(result.plan);
      blockById(blocks, 0);
      stepCells(state);
      reverseOps(net, ops);
      blockById(blocks, 0);
      stepCells(state);
    },
    "one BuildRoadGrid at the cap over existing streets with every cell settled, and taking it back, for comparison": () => {
      const ops = applyGrid(grid);
      blockById(blocks, 0);
      syncCells(state);
      reverseOps(net, ops);
      blockById(blocks, 0);
      syncCells(state);
    },
    // M2-03: the zoning cells on their own, the same road built and taken
    // back with only the cells brought up to date.
    "one BuildRoad crossing ten segments with the zoning cells kept current, and taking it back": () => {
      const ops = build(crossing.plan);
      syncCells(state);
      reverseOps(net, ops);
      syncCells(state);
    },
    // #323: what the road tool's preview pays for the same road, on the main
    // thread while the pointer moves: one rehearsal that finds the buildings
    // it clears and the cells it opens, taken back.
    "the road tool's preview of one BuildRoad crossing ten segments: the buildings it clears and the cells it opens": () =>
      void roadEffects(state, crossing.plan),
    // The same for the grid tool once a grid at the cap over the city's streets is placed.
    "the grid tool's preview of that grid at the cap, once placed: the buildings it clears and the cells it opens": () =>
      void gridEffects(state, gridPlan),
    "generate every zoning cell of the city from scratch, as a load does": () => void buildCellIndex(net, terrain),
    // M2-04: what the zone tool's preview pays for the same stroke.
    "planZoneCells for one ZoneCells at the cap": () => void planZoneCells(state, zoning.command.payload),
    "a route across the map, north-west grid to south-east grid": () =>
      void findRouteBetween(graph, first.x, first.z, last.x, last.z, { networks: NETWORKS_ROAD }),
    // The blocks bring themselves up to date when read. The same street
    // through a block on the city and on a copy with no blocks, built and
    // taken back: the difference is two block updates.
    "one BuildRoad through a block, blocks brought up to date, and taking it back": () => {
      const ops = build(blockStreet.plan);
      blockById(blocks, 0);
      reverseOps(net, ops);
      blockById(blocks, 0);
    },
    "the same BuildRoad on a copy with no blocks": () => {
      const ops = buildOn(bare, blockStreet.plan);
      reverseOps(bare, ops);
    },
    "one tick with nothing queued": () => step(state),
    "rebuild every block, for comparison": () => void buildBlockIndex(net),
    "serialize the whole city in one go, for comparison with the parts of an autosave": () => void serializeDetached(state),
    "serialize the city with its log inside, as a city file": () => void serialize(state),
  };
  // Fixed run counts for the slow cases. By default a case runs at least
  // 64 times, which is five minutes of generating cells, and a hooked case
  // runs until its timed part adds up to a second, with a full settle of
  // the grid's cells in its hooks each time, which is far longer. CI gives
  // the whole job ten minutes.
  const fixedRuns = (runs: number) => ({ iterations: runs, time: 0, warmupIterations: 1, warmupTime: 0 });
  const runsOf: Record<string, ReturnType<typeof fixedRuns>> = {
    "generate every zoning cell of the city from scratch, as a load does": fixedRuns(5),
    "one BuildRoadGrid at the cap over existing streets with every cell settled, and taking it back, for comparison": fixedRuns(10),
    "the grid tool's preview of that grid at the cap, once placed: the buildings it clears and the cells it opens": fixedRuns(20),
  };
  for (const name of Object.keys(hooked)) runsOf[name] = fixedRuns(30);
  const meanMs: Record<string, number> = {};
  const p99Ms: Record<string, number> = {};
  const all: [string, { fn: () => void; beforeEach?: () => void; afterEach?: () => void }][] = [
    ...Object.entries(cases).map(([name, fn]) => [name, { fn }] as [string, { fn: () => void }]),
    ...Object.entries(hooked),
  ];
  for (const [name, { fn, ...hooks }] of all) {
    const file = `bench-results/scale-${name.replace(/[^a-z0-9]+/gi, "-")}.json`;
    // `async: false` because tinybench otherwise calls the case once, outside
    // its hooks, to find out, and a grid applied then is never taken back.
    collect();
    const result = await bench(name, { writeResult: file, async: false, ...hooks }, fn).run(runsOf[name]);
    meanMs[name] = result.latency.mean;
    p99Ms[name] = result.latency.p99;
  }
  expect(segmentCount(net)).toBe(segments);
  expect(listBlocks(blockIndexOf(net))).toHaveLength(blockCount);

  const report = {
    city: { ...counts, blocks: blockCount, cells: state.cells.zone.length, snapshotBytes: serialize(state).byteLength },
    zoning: { rects: ZONING_BALANCE.maxRectsPerCommand, side: ZONING_BALANCE.maxRectSide, cellsChanged: zoning.cells },
    road: { splits: 10, length: Math.round(crossing.payload.to.x - crossing.payload.from.x) },
    route: { metres: Math.round(route.route.distance), segments: route.route.segments.length },
    meanMs: Object.fromEntries(Object.entries(meanMs).map(([k, v]) => [k, round(v)])),
    p99Ms: Object.fromEntries(Object.entries(p99Ms).map(([k, v]) => [k, round(v)])),
    blockUpdateMs: round(
      ((meanMs["one BuildRoad through a block, blocks brought up to date, and taking it back"] ?? 0) -
        (meanMs["the same BuildRoad on a copy with no blocks"] ?? 0)) /
        2,
    ),
    budgetMs: budgetFigure("scale.step").budget,
  };
  // The reporter prints the annotation; each case's own numbers are in
  // its file under bench-results/.
  await annotate(JSON.stringify(report, null, 2), "M1 scale network");

  // Each thing a tick does must fit inside the tick budget
  // (balance/budgets.json). These times include the take-back, which costs
  // about as much again, so a road command gets twice the budget here. The soak run (`pnpm soak`) hosts
  // this city and times the step that applies each command on its own, and
  // holds every step to the budget itself.
  for (const name of [
    "the step that applies one BuildRoad crossing ten segments, and taking it back",
    "one BuildRoad through a block, blocks brought up to date, and taking it back",
    "one BuildRoad crossing ten segments with the zoning cells kept current, and taking it back",
  ]) {
    hold("scale.road-command-and-take-back", name, { mean: meanMs[name] });
  }
  hold("scale.step", "one tick with nothing queued", { mean: meanMs["one tick with nothing queued"] });
  // A big grid's steps, each on its own: applying it, taking it back, and a slice of its cells settling.
  // A part of an autosave runs between two ticks and holds up the next one
  // (issue #83). The whole save is reported above, for comparison: it no
  // longer runs in one go, so it is not held to the budget.
  for (const name of Object.keys(hooked)) hold(partNames.includes(name) ? "scale.autosave-part" : "scale.step", name, { mean: meanMs[name] });
}, 600_000);

/**
 * A plan of 200 items over the city's grids (M5-02): 160 avenues through
 * the middle of the blocks, each across three or four streets, in pairs
 * that meet end to end, and 20 upgrades and 20 removals of whole streets
 * spread over the city. Each road is one `planRoad` accepts on the city as
 * it is; the rehearsal may still flag some, where avenues cross each other
 * too close to a junction.
 */
function bigPlan(): PlanItemInput[] {
  const roads: PlanItemInput[] = [];
  const offer = (from: { x: number; z: number }, to: { x: number; z: number }) => {
    const payload = { from, to, type: "avenue" };
    if (roads.length < 160 && planRoad(net, terrain, payload).ok) roads.push({ kind: "road", ...payload });
  };
  for (const g of grids) {
    // Mid-block, along each row and down each column, in two halves that meet end to end.
    for (let k = 0; k < 6; k++) {
      const z = g.z + k * LINE + 48;
      offer({ x: g.x - 24, z }, { x: g.x + 3 * LINE + 48, z });
      offer({ x: g.x + 3 * LINE + 48, z }, { x: g.x + SPAN + 24, z });
      const x = g.x + k * LINE + 48;
      offer({ x, z: g.z - 24 }, { x, z: g.z + 3 * LINE + 48 });
      offer({ x, z: g.z + 3 * LINE + 48 }, { x, z: g.z + SPAN + 24 });
    }
    if (roads.length >= 160) break;
  }
  const stretches: PlanItemInput[] = [];
  const used = new Set<number>();
  for (let seg = 0; seg < net.segFlags.length && stretches.length < 40; seg += 97) {
    if (!isSegment(net, seg) || net.segType[seg] !== 0 || used.has(seg)) continue;
    used.add(seg);
    const ends = segmentEnds(net, seg);
    stretches.push(stretches.length % 2 === 0 ? { kind: "upgrade", segment: seg, ends, seen: "street", type: "avenue" } : { kind: "removeRoad", segment: seg, ends, seen: "street" });
  }
  if (roads.length < 160 || stretches.length < 40) throw new Error(`only ${roads.length} roads and ${stretches.length} stretches for the plan`);
  return [...roads, ...stretches];
}

/**
 * The interchange generator (M5.6-12) where the tool asks it, on hover. The
 * scale city has no highway over its streets, so a copy of it gets the
 * street and highway of the scale cities' interchanges (#478) at a gap
 * crossing, with no ramps. It times the draft there, where a diamond
 * fits, then builds that diamond and times the draft again, which its own
 * ramps now refuse. Then a trumpet, on a raised highway ending on another.
 */
test("draftInterchange on the 30,000 segment city", async ({ bench, annotate }) => {
  const city = loadScaleCity().state;
  const roads = city.roads;
  const send = (type: string, payload: unknown) => {
    const reason = COMMANDS[type]?.applyIfValid?.(city, { seq: 0, playerId: "bench", type, payload });
    if (reason !== null) throw new Error(`${type}: ${String(reason)}`);
  };
  // Where the gap row between tiles 7 and 8 meets the gap column, as generateScaleCity's highway does.
  const centre = LINE + 8 * (SPAN + 2 * LINE) + SPAN + LINE;
  for (const { payload: p } of diamondInterchange(centre, centre)) {
    if (p.type === "highwayRamp") continue;
    // The highway comes down from its ground end, so it does not land on a street past its end.
    send("BuildRoad", p.toLevel === "ground" ? { ...p, from: p.to, to: p.from, level: "ground", toLevel: p.level } : p);
  }
  const fresh = draftInterchange(city, centre, centre);
  if (!fresh.ok) throw new Error(`no diamond fits on the scale city's highway: ${fresh.reason}`);
  const segments = segmentCount(roads);
  const time = async (name: string, fn: () => void): Promise<number> => {
    collect();
    const result = await bench(name, { writeResult: `bench-results/scale-${name.replace(/[^a-z0-9]+/gi, "-")}.json`, async: false }, fn).run({ iterations: 30, time: 0, warmupIterations: 2, warmupTime: 0 });
    return result.latency.mean;
  };
  const meanMs: Record<string, number> = {};
  const fits = "draftInterchange where a diamond fits";
  meanMs[fits] = await time(fits, () => void draftInterchange(city, centre, centre));
  // A draft builds nothing.
  expect(segmentCount(roads)).toBe(segments);
  send("CreatePlan", { name: "Interchange" });
  const plan = city.plans.planFlags.length - 1;
  send("AddPlanItems", { plan, items: fresh.items });
  send("BuildPlan", { plan, items: planItems(city.plans, plan) });
  const taken = draftInterchange(city, centre, centre);
  if (taken.ok) throw new Error("a second diamond drafted over the first");
  const refused = "draftInterchange at a diamond already built, refused";
  meanMs[refused] = await time(refused, () => void draftInterchange(city, centre, centre));
  // A trumpet four tiles east on the same gap row: a raised highway along the row with a raised highway ending on it down
  // the gap column, each coming down to the ground short of the next avenue across. Its ramps cross over, at elevated level 2,
  // since the grid's streets are on the ground below.
  const tee = LINE + 12 * (SPAN + 2 * LINE) + SPAN + LINE;
  send("BuildRoad", { from: { x: tee - 700, z: centre }, to: { x: tee - 600, z: centre }, type: "highway", level: "ground", toLevel: "elevated1" });
  send("BuildRoad", { from: { x: tee - 600, z: centre }, to: { x: tee + 600, z: centre }, type: "highway", level: "elevated1", toLevel: "elevated1" });
  send("BuildRoad", { from: { x: tee + 700, z: centre }, to: { x: tee + 600, z: centre }, type: "highway", level: "ground", toLevel: "elevated1" });
  // A highway ending on another at one level is refused since M5.6-14: built as a city saved before it was.
  beforeTheRule(() => send("BuildRoad", { from: { x: tee, z: centre }, to: { x: tee, z: centre + 600 }, type: "highway", level: "elevated1", toLevel: "elevated1" }));
  send("BuildRoad", { from: { x: tee, z: centre + 700 }, to: { x: tee, z: centre + 600 }, type: "highway", level: "ground", toLevel: "elevated1" });
  const trumpet = draftInterchange(city, tee, centre, { cross: "over" });
  if (!trumpet.ok) throw new Error(`no trumpet fits on the scale city's highways: ${trumpet.reason}`);
  const fitsTrumpet = "draftInterchange where a trumpet fits";
  meanMs[fitsTrumpet] = await time(fitsTrumpet, () => void draftInterchange(city, tee, centre, { cross: "over" }));
  await annotate(JSON.stringify({ centre, tee, refusal: taken.reason, meanMs: Object.fromEntries(Object.entries(meanMs).map(([k, v]) => [k, round(v)])) }, null, 2), "M5.6-12 interchange draft");
  for (const [name, mean] of Object.entries(meanMs)) hold("interchange.draft", name, { mean });
}, 600_000);

/**
 * The parallel road tool's command (M5.6-09) on the city: a one-way pair
 * 2 m apart halfway between two streets of a grid, from west of the grid to
 * the gap past it, so both roads cross every street of the grid on their
 * way, and the same pair as far east as `BuildRoadPair` accepts it, tile
 * by tile, which crosses the map. Its right-hand road alone, as a
 * `BuildRoad`, is timed beside it: neither command caps how many roads it
 * meets, and the pair costs about two of its roads alone. The step that
 * applies a pair rehearses both roads, builds both and keeps the derived
 * data current, held to the tick. Each run's undo takes it back, untimed.
 * A copy of the city, since each run charges and refunds the treasury.
 */
test("BuildRoadPair on the 30,000 segment city", async ({
  bench,
  annotate,
}) => {
  const city = loadScaleCity().state;
  prepareDerived(city);
  const blocks = blockIndexOf(city.roads);
  const g = grids[0];
  if (!g) throw new Error("the scale city has no grid");
  // Halfway between two streets of the grid, which run every half line.
  const z = g.z + 2 * LINE + 24;
  const payloadTo = (x: number) => ({
    from: { x: g.x - 24, z },
    to: { x, z },
    type: "oneWay",
    gap: 2,
  });
  // Each end in the middle of the gap between two tiles.
  const oneGrid = payloadTo(g.x + SPAN + LINE);
  let longest: ReturnType<typeof payloadTo> | null = null;
  for (let x = oneGrid.to.x; ; x += SPAN + 2 * LINE) {
    const p = previewBuildRoadPair(city, payloadTo(x));
    if (!p.ok || p.refusal !== null) break;
    longest = payloadTo(x);
  }
  if (!longest) throw new Error("no pair fits across the scale city's grid");
  const splitsOf = (payload: unknown): number => {
    const preview = previewBuildRoadPair(city, payload);
    if (!preview.ok) throw new Error(preview.reason);
    return preview.plan.first.stops.reduce((n, s) => n + s.splits.length, 0);
  };
  const segments = segmentCount(city.roads);
  const send = (type: string, body: unknown) => {
    const reason = COMMANDS[type]?.applyIfValid?.(city, {
      seq: 0,
      playerId: "bench",
      type,
      payload: body,
    });
    if (reason !== null) throw new Error(`${type}: ${String(reason)}`);
  };
  // The step that applies the command is timed on its own, with the derived data brought up to date; the undo after it is not.
  const time = async (
    name: string,
    type: string,
    payload: unknown,
  ): Promise<number> => {
    collect();
    const result = await bench(
      name,
      {
        writeResult: `bench-results/scale-${name.replace(/[^a-z0-9]+/gi, "-")}.json`,
        async: false,
        afterEach: () => {
          send("Undo", {});
          blockById(blocks, 0);
          stepCells(city);
        },
      },
      () => {
        send(type, payload);
        blockById(blocks, 0);
        stepCells(city);
      },
    ).run({ iterations: 10, time: 0, warmupIterations: 1, warmupTime: 0 });
    expect(segmentCount(city.roads)).toBe(segments);
    return result.latency.mean;
  };
  const meanMs: Record<string, number> = {};
  const grid = "the step that applies a BuildRoadPair across a grid";
  meanMs[grid] = await time(grid, "BuildRoadPair", oneGrid);
  const pairAcross =
    "the step that applies the longest BuildRoadPair, across the map, for comparison";
  meanMs[pairAcross] = await time(pairAcross, "BuildRoadPair", longest);
  const roadAcross =
    "the step that applies that pair's right-hand road alone as a BuildRoad, for comparison";
  const right = parallelPair(city.roads, longest);
  if (!right.ok) throw new Error(right.reason);
  meanMs[roadAcross] = await time(roadAcross, "BuildRoad", right.pair.roads[0]);
  const report = {
    acrossAGrid: {
      metres: oneGrid.to.x - oneGrid.from.x,
      splitsEachRoad: splitsOf(oneGrid),
    },
    longest: {
      metres: longest.to.x - longest.from.x,
      splitsEachRoad: splitsOf(longest),
    },
    meanMs: Object.fromEntries(
      Object.entries(meanMs).map(([k, v]) => [k, round(v)]),
    ),
  };
  await annotate(JSON.stringify(report, null, 2), "M5.6-09 BuildRoadPair");
  hold("scale.step", grid, { mean: meanMs[grid] });
}, 600_000);

test("previewPlan on a plan of 200 items", async ({ bench, annotate }) => {
  const items = bigPlan();
  const send = (type: string, payload: unknown) => {
    const reason = COMMANDS[type]?.applyIfValid?.(state, { seq: 0, playerId: "bench", type, payload });
    if (reason !== null) throw new Error(`${type}: ${String(reason)}`);
  };
  send("CreatePlan", { name: "Bench" });
  const plan = state.plans.planFlags.length - 1;
  send("AddPlanItems", { plan, items });
  const segments = segmentCount(net);
  const once = previewPlan(state, plan);
  if (!once.ok) throw new Error(once.reason);
  const rehearsal = rehearsePlan(state, plan);
  if (!rehearsal.ok) throw new Error(rehearsal.reason);
  const cases: Record<string, () => void> = {
    "previewPlan on a plan of 200 items: the rehearsal and the price": () => void previewPlan(state, plan),
    "pricePlan alone on the same plan, as a client prices it again when only the treasury changed": () => void pricePlan(state, rehearsal),
  };
  const meanMs: Record<string, number> = {};
  const worstMs: Record<string, number> = {};
  for (const [name, fn] of Object.entries(cases)) {
    collect();
    const result = await bench(name, { writeResult: `bench-results/scale-${name.replace(/[^a-z0-9]+/gi, "-")}.json`, async: false }, fn).run({ iterations: 30, time: 0, warmupIterations: 2, warmupTime: 0 });
    meanMs[name] = result.latency.mean;
    worstMs[name] = result.latency.max;
  }
  expect(segmentCount(net)).toBe(segments);
  const report = {
    items: items.length,
    buildable: once.items.filter((i) => i.reason === null).length,
    flagged: [...new Set(once.items.flatMap((i) => (i.reason === null ? [] : [i.reason])))],
    constructionLines: once.construction.lines.length,
    buildings: once.eminentDomain.buildings.length,
    chunks: once.chunks.length,
    meanMs: Object.fromEntries(Object.entries(meanMs).map(([k, v]) => [k, round(v)])),
    worstMs: Object.fromEntries(Object.entries(worstMs).map(([k, v]) => [k, round(v)])),
  };
  await annotate(JSON.stringify(report, null, 2), "M5-02 plan preview");
  hold("plans.preview", "previewPlan on a plan of 200 items: the rehearsal and the price", { mean: meanMs["previewPlan on a plan of 200 items: the rehearsal and the price"] });
}, 600_000);

/**
 * A plan as large as one grid may be (M5-03): the grid at the cap over the
 * city's streets above, drawn in plan mode, so each link of each of its
 * streets is one item marked as from a grid, as the grid tool's preview
 * rehearses them (plans/preview.ts).
 */
function gridAsPlan(): PlanItemInput[] {
  const result = planRoadGrid(net, terrain, grid);
  if (!result.ok) throw new Error(result.reason);
  const items: PlanItemInput[] = [];
  for (const street of result.plan.streets) {
    for (let k = 1; k < street.points.length; k++) {
      const a = street.points[k - 1] ?? { x: 0, z: 0 };
      const b = street.points[k] ?? { x: 0, z: 0 };
      items.push({ kind: "road", from: a, to: b, type: result.plan.type.id, grid: true });
    }
  }
  return items;
}

test("BuildPlan on a plan as large as a grid at the cap", async ({ bench, annotate }) => {
  const items = gridAsPlan();
  const send = (type: string, payload: unknown): string | null => {
    const def = COMMANDS[type];
    if (!def?.applyIfValid) return "no such command";
    return def.applyIfValid(state, { seq: 0, playerId: "bench-build", type, payload });
  };
  const must = (type: string, payload: unknown) => {
    const reason = send(type, payload);
    if (reason !== null) throw new Error(`${type}: ${reason}`);
  };
  must("CreatePlan", { name: "Grid plan" });
  const plan = state.plans.planFlags.length - 1;
  must("AddPlanItems", { plan, items });
  const once = previewPlan(state, plan);
  if (!once.ok) throw new Error(once.reason);
  const flagged = once.items.filter((i) => i.reason !== null);
  if (flagged.length > 0) throw new Error(`${flagged.length} items flagged: ${flagged[0]?.reason ?? ""}`);
  const segments = segmentCount(net);
  collect();
  const name = "the step that applies one BuildPlan of a grid at the cap over existing streets, its cells left to settle";
  const result = await bench(
    name,
    {
      writeResult: `bench-results/scale-${name.replace(/[^a-z0-9]+/gi, "-")}.json`,
      async: false,
      // What the step does for it: the command, then the cells (step.ts).
      beforeEach: () => void syncCells(state),
      afterEach: () => {
        syncCells(state);
        must("Undo", {});
        syncCells(state);
      },
    },
    () => {
      must("BuildPlan", { plan });
      blockById(blockIndexOf(net), 0);
      stepCells(state);
      settleCells(state);
    },
  ).run({ iterations: 20, time: 0, warmupIterations: 2, warmupTime: 0 });
  expect(segmentCount(net)).toBe(segments);
  const report = { items: items.length, construction: once.construction.total, meanMs: round(result.latency.mean), worstMs: round(result.latency.max) };
  await annotate(JSON.stringify(report, null, 2), "M5-03 BuildPlan at the grid cap");
  hold("plans.build-step", name, { mean: result.latency.mean });
}, 600_000);

/** A medium road of the player's own: a boulevard with parking. */
const BENCH_SLOTS = ["sidewalk", "parking", "lane-backward", "lane-forward", "parking", "sidewalk"];

/**
 * The commands of M5.6 not timed above, on the city: the step that applies a
 * `CreateRoadType` with the table one short of its cap, since each one copies
 * the whole table into a new one, and the step that builds a cloverleaf from
 * its plan, with the generator's draft on hover beside it. The cloverleaf
 * sits where a gap row crosses a gap column, the first such crossing out from
 * the middle of the map where its highways can be built: one on elevated level
 * 1 along the row and one on elevated level 2 down the column, on a copy of the
 * city. Each run's undo or delete puts the city back, untimed.
 */
test("CreateRoadType and a cloverleaf on the 30,000 segment city", async ({ bench, annotate }) => {
  const city = loadScaleCity().state;
  prepareDerived(city);
  const blocks = blockIndexOf(city.roads);
  // The type commands have no applyIfValid: validate, then apply, as the step does.
  const send = (type: string, payload: unknown) => {
    const def = COMMANDS[type];
    const command = { seq: 0, playerId: "bench", type, payload };
    if (!def) throw new Error(`no command ${type}`);
    const reason = def.applyIfValid ? def.applyIfValid(city, command) : def.validate(city, command);
    if (reason !== null) throw new Error(`${type}: ${reason}`);
    if (!def.applyIfValid) def.apply(city, command);
  };
  const time = async (name: string, fn: () => void, afterEach: () => void, iterations = 10): Promise<number> => {
    collect();
    const result = await bench(name, { writeResult: `bench-results/scale-${name.replace(/[^a-z0-9]+/gi, "-")}.json`, async: false, afterEach }, fn).run({
      iterations,
      time: 0,
      warmupIterations: 1,
      warmupTime: 0,
    });
    return result.latency.mean;
  };
  const meanMs: Record<string, number> = {};

  const max = ROAD_CUSTOM_TYPES.max;
  for (let k = 1; k < max; k++) send("CreateRoadType", { name: `Bench ${k}`, class: "medium", slots: BENCH_SLOTS });
  expect(city.roads.types.typeName.filter((n) => n !== "").length).toBe(max - 1);
  const create = `the step that applies a CreateRoadType, ${max - 1} custom types already made`;
  let made = max - 1;
  meanMs[create] = await time(
    create,
    () => {
      send("CreateRoadType", { name: "Bench last", class: "medium", slots: BENCH_SLOTS });
      made++;
    },
    () => send("DeleteRoadType", { type: `custom:${made}` }),
  );

  // Where a gap row crosses a gap column: the gap row carries a highway on elevated level 1 and the gap column one on
  // elevated level 2 over it, each coming down to the ground short of the next tile: streets cross both gaps between
  // tiles, so neither highway can stay on the ground. The first crossing, from the middle of
  // the map out, where all four roads can be built: some gap columns cross water, and the inlet's bridges are too low.
  const gapAt = (k: number) => LINE + k * (SPAN + 2 * LINE) + SPAN + LINE;
  const roadsAt = (x: number, z: number) => [
    { from: { x: x - 700, z }, to: { x: x - 600, z }, type: "highway", level: "ground", toLevel: "elevated1" },
    { from: { x: x - 600, z }, to: { x: x + 600, z }, type: "highway", level: "elevated1", toLevel: "elevated1" },
    { from: { x: x + 700, z }, to: { x: x + 600, z }, type: "highway", level: "ground", toLevel: "elevated1" },
    { from: { x, z: z - 700 }, to: { x, z: z - 600 }, type: "highway", level: "ground", toLevel: "elevated1" },
    { from: { x, z: z - 600 }, to: { x, z: z - 500 }, type: "highway", level: "elevated1", toLevel: "elevated2" },
    { from: { x, z: z - 500 }, to: { x, z: z + 500 }, type: "highway", level: "elevated2", toLevel: "elevated2" },
    { from: { x, z: z + 600 }, to: { x, z: z + 500 }, type: "highway", level: "elevated1", toLevel: "elevated2" },
    { from: { x, z: z + 700 }, to: { x, z: z + 600 }, type: "highway", level: "ground", toLevel: "elevated1" },
  ];
  const order = [7, 6, 8, 5, 9, 4, 10, 3, 11];
  const site = order.flatMap((col) => order.map((row) => ({ x: gapAt(col), z: gapAt(row) }))).find((c) => roadsAt(c.x, c.z).every((p) => planRoad(city.roads, terrain, p).ok));
  if (!site) throw new Error("no gap crossing on the scale city takes a cloverleaf's highways");
  const { x, z } = site;
  for (const payload of roadsAt(x, z)) send("BuildRoad", payload);
  const draft = draftInterchange(city, x, z, { template: "cloverleaf" });
  if (!draft.ok) throw new Error(`no cloverleaf fits on the scale city's highways: ${draft.reason}`);
  const hover = "draftInterchange where a cloverleaf fits";
  meanMs[hover] = await time(hover, () => void draftInterchange(city, x, z, { template: "cloverleaf" }), () => {}, 30);
  send("CreatePlan", { name: "Cloverleaf" });
  const plan = city.plans.planFlags.length - 1;
  send("AddPlanItems", { plan, items: draft.items });
  const preview = previewPlan(city, plan);
  if (!preview.ok) throw new Error(preview.reason);
  const flagged = preview.items.find((i) => i.reason !== null);
  if (flagged) throw new Error(`a cloverleaf item is refused: ${String(flagged.reason)}`);
  const segments = segmentCount(city.roads);
  const build = "the step that applies a BuildPlan of a whole cloverleaf";
  meanMs[build] = await time(
    build,
    () => {
      // The undo puts the plan's items back under new ids, so each run reads them again.
      send("BuildPlan", { plan, items: planItems(city.plans, plan) });
      blockById(blocks, 0);
      stepCells(city);
    },
    () => {
      send("Undo", {});
      blockById(blocks, 0);
      stepCells(city);
    },
  );
  expect(segmentCount(city.roads)).toBe(segments);
  const report = {
    cloverleaf: { x, z, items: draft.items.length, netCost: preview.netCost },
    meanMs: Object.fromEntries(Object.entries(meanMs).map(([k, v]) => [k, round(v)])),
  };
  await annotate(JSON.stringify(report, null, 2), "M5.6-18 new commands");
  hold("scale.step", create, { mean: meanMs[create] });
  // The cloverleaf's build is reported, not held: 11.7 ms on the development container leaves too little room under the
  // tick for the slowest runners, and the step that builds a plan as large as a grid at the cap holds the plans' budget.
  hold("interchange.draft", hover, { mean: meanMs[hover] });
}, 600_000);
