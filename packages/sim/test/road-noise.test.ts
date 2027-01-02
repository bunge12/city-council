import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  LAND_VALUE_BALANCE,
  ROAD_TYPES,
  TIME_BALANCE,
  ZONING_BALANCE,
  cellAt,
  checkLandValueBalance,
  createState,
  deserialize,
  landValueAt,
  landValueAtPoint,
  serialize,
  step,
  type CellRef,
  type Command,
  type SimState,
  type SystemTimer,
} from "../src/index";
import landValueJson from "../balance/landvalue.json" with { type: "json" };
import { buildingValues } from "../src/landvalue/land-value";
import { congestionPoints, noiseStrength, stampNoise } from "../src/landvalue/road-noise";
import { createPollutionGrid, pollutionSide } from "../src/landvalue/pollution";
import { landGrids, landGridsBehind, roadNoiseSets } from "../src/buildings/where";
import { isBuilding } from "../src/buildings/buildings";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { builtInLike } from "../src/roads/types";
import { assignmentLanding, MORNING_PEAK, TRAFFIC_FIGURES, directionLanes, isRoadSegment, trafficIndex } from "../src/traffic/traffic";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { AVENUE_NORTH, AVENUE_SOUTH, commuteTown, send as sendTown } from "./commute-town";
import { untilPeriodLanded } from "./assignment-quarter";
import { assignmentOn } from "./assignment-switch";
import { submit } from "./seen-ends";
import { credited } from "./credited";
import { funded } from "./funds";

// M5-17: congestion and road noise in land value.

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000)
// (build-road.test.ts).
const SEED = 2026;
const CELL = ZONING_BALANCE.cellSize;
const LV = LAND_VALUE_BALANCE;
const PEAK_HOURS = TRAFFIC_BALANCE.periods.hours.morningPeak;
const typeIndex = (id: string) => ROAD_TYPES.findIndex((t) => t.id === id);
const capacity = (id: string) => {
  const t = ROAD_TYPES[typeIndex(id)];
  return (t?.lanes ?? 0) * (t?.capacityPerLane ?? 0);
};

let seq = 0;
function ok(state: SimState, type: string, payload: unknown): void {
  const c: Command = { seq: ++seq, playerId: "p1", type, payload };
  expect(submit(state, c), type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${type} should apply`).toBe(c.seq);
}

function road(state: SimState, from: [number, number], to: [number, number], type: string, level = "ground", toLevel = level): void {
  ok(state, "BuildRoad", { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type, level, toLevel });
}

/**
 * Lands figures in state as an assignment would: each live road segment
 * carries `perHour(seg)` cars an hour in the morning peak and nothing in
 * the other periods. Its job "started" after every command so far.
 */
function landTraffic(state: SimState, perHour: (seg: number) => number): void {
  const n = segmentIdLimit(state.roads);
  const volume = new Float64Array(n * TRAFFIC_FIGURES);
  for (let seg = 0; seg < n; seg++) {
    if (!isRoadSegment(state.roads, seg)) continue;
    // Shared between the directions by their lanes (#568), so each is as full as the road.
    const t = ROAD_TYPES[state.roads.segType[seg] ?? 0] as { lanes: number; lanesForward: number; lanesBackward: number };
    for (let dir = 0; dir < 2; dir++) volume[trafficIndex(seg, MORNING_PEAK, dir)] = (perHour(seg) * PEAK_HOURS * directionLanes(t, dir)) / t.lanes;
  }
  const empty = () => new Float64Array(n * TRAFFIC_FIGURES);

  state.traffic = { ...state.traffic, from: state.tick + 1, volume, freight: empty(), time: empty(), routed: empty() };
}

/** Every live segment of type `id`. */
function segmentsOf(state: SimState, id: string): Set<number> {
  const out = new Set<number>();
  const t = typeIndex(id);
  for (let seg = 0; seg < segmentIdLimit(state.roads); seg++) if (isSegment(state.roads, seg) && state.roads.segType[seg] === t) out.add(seg);
  return out;
}

/** The front cell nearest the road at z `zRoad` going north (-1) or south (1) from it at `x`. */
function frontCell(state: SimState, x: number, zRoad: number, sign: -1 | 1 = -1): CellRef {
  for (let d = 0; d < 40; d += 0.5) {
    const cell = cellAt(state, x, zRoad + sign * d);
    if (cell && cell.depth === 0) return { segment: cell.segment, side: cell.side, place: cell.place, depth: 0 };
  }
  throw new Error(`no front cell beside (${x}, ${zRoad})`);
}

/** The cell at depth `depth` behind front cell `front`. */
function deeper(front: CellRef, depth: number): CellRef {
  return { ...front, depth };
}

function valueOf(state: SimState, cell: CellRef) {
  const v = landValueAt(state, cell);
  if (!v) throw new Error("no such cell");
  return v;
}

describe("the congestion and noise balance", () => {
  it("is well formed, gives every road type a noise, and a highway is worse than an avenue", () => {
    expect(checkLandValueBalance(landValueJson)).toEqual([]);
    for (const t of ROAD_TYPES) expect(LV.noise.byType[builtInLike(t).id], t.id).toBeDefined();
    const highway = LV.noise.byType["highway"];
    const avenue = LV.noise.byType["avenue"];
    expect(highway?.points).toBeGreaterThan(avenue?.points ?? 0);
    expect(highway?.radius).toBeGreaterThan(avenue?.radius ?? 0);
    expect(LV.noise.elevatedReach).toBeGreaterThan(1);
  });

  it("refuses a missing road type, a reach past a chunk's neighbours and a backward congestion band", () => {
    const bad = structuredClone(landValueJson) as Record<string, unknown> & { noise: { byType: Record<string, unknown>; elevatedReach: number }; congestion: { from: number; full: number } };
    delete bad.noise.byType["highway"];
    bad.noise.elevatedReach = 4;
    bad.congestion.full = bad.congestion.from;
    const errors = checkLandValueBalance(bad);
    expect(errors).toContain("noise.byType.highway is missing");
    expect(errors).toContain("noise.byType.highwayRamp.radius times noise.elevatedReach must be at most 500");
    expect(errors).toContain("congestion.full must be more than congestion.from");
  });

  it("takes congestion points only past the threshold and noise by the square root of the volume", () => {
    expect(congestionPoints(LV.congestion.from)).toBe(0);
    expect(congestionPoints((LV.congestion.from + LV.congestion.full) / 2)).toBe(Math.floor(LV.congestion.points / 2));
    expect(congestionPoints(LV.congestion.full * 2)).toBe(LV.congestion.points);
    const avenue = typeIndex("avenue");
    const full = LV.noise.byType["avenue"]?.fullVolume ?? 0;
    const points = LV.noise.byType["avenue"]?.points ?? 0;
    expect(noiseStrength(createState(1).roads, avenue, 0)).toBe(0);
    expect(noiseStrength(createState(1).roads, avenue, full / 4)).toBe(Math.floor(points / 2));
    expect(noiseStrength(createState(1).roads, avenue, full * 3)).toBe(points);
  });
});

describe("a segment's stamp", () => {
  it("comes off exactly as it went on, and every square it touched, whole, is inside the box it reports", () => {
    const q = LV.squareSize;
    const side = pollutionSide();
    // Straight, along a square's edge, and curved, ending off the squares' lines, at a few strengths and reaches.
    const shapes = [
      [4499, 4600, 4499, 4700, 4499, 4800, 0, 1, 48],
      [4103, 4207, 4251.5, 4100, 4390, 4333, 0.2, 0.9, 96],
    ];
    for (const [k, values] of shapes.entries()) {
      for (const strength of [4, 10, 20]) {
        const grid = createPollutionGrid();
        const shape = Float64Array.from(values as number[]);
        const box = stampNoise(grid, shape, 0, strength, 1);
        let touched = 0;
        grid.forEach((v, n) => {
          if (v === 0) return;
          touched++;
          const i = n % side;
          const j = Math.floor(n / side);
          expect(i * q, `shape ${k}`).toBeGreaterThanOrEqual(box[0]);
          expect((i + 1) * q, `shape ${k}`).toBeLessThanOrEqual(box[2]);
          expect(j * q, `shape ${k}`).toBeGreaterThanOrEqual(box[1]);
          expect((j + 1) * q, `shape ${k}`).toBeLessThanOrEqual(box[3]);
        });
        expect(touched).toBeGreaterThan(0);
        stampNoise(grid, shape, 0, strength, -1);
        expect(grid.every((v) => v === 0)).toBe(true);
      }
    }
  });
});

describe("congestion and noise beside an avenue", () => {
  it("leave a cell beside an overloaded avenue worth less than the same cell on a quiet one", () => {
    const state = credited(createState(SEED));
    road(state, [4200, 4600], [4200 + CELL * 24, 4600], "avenue");
    const avenue = segmentsOf(state, "avenue");
    const cell = frontCell(state, 4300, 4600);
    const before = valueOf(state, cell);
    expect(before.congestion).toBe(0);
    expect(before.noise).toBe(0);

    landTraffic(state, (seg) => (avenue.has(seg) ? capacity("avenue") * 0.2 : 0));
    const quiet = valueOf(state, cell);
    expect(quiet.congestion).toBe(0);

    landTraffic(state, (seg) => (avenue.has(seg) ? capacity("avenue") * 1.6 : 0));
    const overloaded = valueOf(state, cell);
    expect(overloaded.congestion).toBe(LV.congestion.points);
    expect(overloaded.noise).toBeGreaterThan(quiet.noise);
    expect(overloaded.value).toBeLessThan(quiet.value);
    expect(quiet.value - overloaded.value).toBe(overloaded.congestion + overloaded.noise - quiet.noise);
    // The other parts are the road's, the water's and the centre's, untouched.
    expect({ ...overloaded, value: 0, congestion: 0, noise: 0 }).toEqual({ ...quiet, value: 0, congestion: 0, noise: 0 });
    // Noise falls with distance from the road: the back of the strip loses less.
    expect(valueOf(state, deeper(cell, ZONING_BALANCE.zoneDepthCells - 1)).noise).toBeLessThan(overloaded.noise);
  });

  it("takes congestion only from the cells fronting the jammed segment, and noise from the ground near it", () => {
    const state = credited(createState(SEED));
    road(state, [4200, 4600], [4200 + CELL * 24, 4600], "avenue");
    // A quiet street parallel, 120 m north: out of the avenue's noise, and fronting no jam.
    road(state, [4200, 4480], [4200 + CELL * 24, 4480], "street");
    const avenue = segmentsOf(state, "avenue");
    landTraffic(state, (seg) => (avenue.has(seg) ? capacity("avenue") * 1.6 : 0));
    const onStreet = valueOf(state, frontCell(state, 4300, 4480, -1));
    expect(onStreet.congestion).toBe(0);
    expect(onStreet.noise).toBe(0);
  });
});

describe("noise by the level a road is built at", () => {
  /** A street at z 4600 with an avenue 140 m south of it at `level`, the avenue carrying its capacity. */
  function streetBeside(level: string): { state: SimState; cell: CellRef } {
    const state = credited(funded(createState(SEED)));
    road(state, [4150, 4600], [4150 + CELL * 60, 4600], "street");
    road(state, [4100, 4740], [4100 + CELL * 75, 4740], "avenue", level);
    const avenue = segmentsOf(state, "avenue");
    landTraffic(state, (seg) => (avenue.has(seg) ? capacity("avenue") : 0));
    // The street's cells on its south side, facing the avenue.
    return { state, cell: frontCell(state, 4400, 4600, 1) };
  }

  it("reaches farther from an elevated road than from the same road on the ground", () => {
    const ground = streetBeside("ground");
    const raised = streetBeside("elevated1");
    const depth = ZONING_BALANCE.zoneDepthCells;
    let groundLoss = 0;
    let raisedLoss = 0;
    for (let d = 0; d < depth; d++) {
      const g = valueOf(ground.state, deeper(ground.cell, d));
      const r = valueOf(raised.state, deeper(raised.cell, d));
      expect(r.noise, `depth ${d}`).toBeGreaterThanOrEqual(g.noise);
      groundLoss += g.noise;
      raisedLoss += r.noise;
    }
    expect(raisedLoss).toBeGreaterThan(groundLoss);
    // The deepest cell, nearest the avenue, is in reach of both, but loses more beside the elevated one.
    const g = valueOf(ground.state, deeper(ground.cell, depth - 1));
    const r = valueOf(raised.state, deeper(raised.cell, depth - 1));
    expect(r.value).toBeLessThan(g.value);
  });
});

describe("noise from a road in a tunnel", () => {
  // An avenue at z 4800 running east: a ramp down from the ground at x 4150,
  // a tunnel, and a ramp up from x 4550 reaching the ground at about 4627.
  // A street 40 m north of it, at z 4760, has cells along all of it.
  function tunnelTown(): { state: SimState; tunnel: Set<number>; cellAt: (x: number) => CellRef } {
    const state = credited(funded(createState(SEED)));
    road(state, [4100, 4760], [4100 + CELL * 72, 4760], "street");
    road(state, [4150, 4800], [4350, 4800], "avenue", "ground", "tunnel");
    road(state, [4350, 4800], [4550, 4800], "avenue", "tunnel");
    road(state, [4550, 4800], [4650, 4800], "avenue", "tunnel", "ground");
    const tunnel = segmentsOf(state, "avenue");
    return { state, tunnel, cellAt: (x) => frontCell(state, x, 4760, -1) };
  }

  it("leaves the cells over the tunnel as they were and lowers those at its mouths", () => {
    const { state, tunnel, cellAt: at } = tunnelTown();
    const over = [4300, 4350, 4400, 4450].map(at);
    const mouths = [4160, 4600].map(at);
    const before = [...over, ...mouths].map((c) => valueOf(state, c));
    landTraffic(state, (seg) => (tunnel.has(seg) ? capacity("avenue") : 0));
    const after = [...over, ...mouths].map((c) => valueOf(state, c));
    for (let k = 0; k < over.length; k++) expect(after[k], `cell over the tunnel ${k}`).toEqual(before[k]);
    for (let k = over.length; k < after.length; k++) {
      expect(after[k]?.noise, `cell at mouth ${k - over.length}`).toBeGreaterThan(0);
      expect(after[k]?.value).toBeLessThan(before[k]?.value ?? 0);
    }
  });

  it("makes no noise along a tunnel's length even where the same avenue on the ground would", () => {
    const { state, tunnel } = tunnelTown();
    landTraffic(state, (seg) => (tunnel.has(seg) ? capacity("avenue") : 0));
    expect(landValueAtPoint(state, 4400, 4800, typeIndex("street")).noise).toBe(0);
    expect(landValueAtPoint(state, 4170, 4800, typeIndex("street")).noise).toBeGreaterThan(0);
  });
});

describe("the grids through a session and at load", () => {
  let restore: () => void = () => undefined;
  beforeAll(() => void (restore = assignmentOn()));
  afterAll(() => restore());

  it("are caught up on the step a landing's part lands, before any system reads a land value (#626)", () => {
    const state = commuteTown();
    untilPeriodLanded(state, MORNING_PEAK);
    // Built, so the step has grids to keep up.
    landGrids(state);
    let parts = 0;
    let behindAtSystems = 0;
    let before = state.traffic;
    const timer: SystemTimer = {
      start: (name) => {
        // The first system after the background jobs: the tax sweep was the first to read a land value.
        if (name !== "stats") return;
        if (state.traffic !== before && assignmentLanding(state)) parts++;
        if (landGridsBehind(state)) behindAtSystems++;
      },
      end: () => undefined,
    };
    let checked = 0;
    for (let k = 0; k < 2 * TIME_BALANCE.ticksPerDay; k++) {
      before = state.traffic;
      step(state, timer);
      // Each part is walked once, on the step that lands it (#1049): what the step kept is what a fresh build gives, on every tick of the landing.
      if (state.traffic !== before) {
        const sets = roadNoiseSets(state);
        expect(sets.kept, `tick ${state.tick - 1}`).toEqual(sets.fresh);
        checked++;
      }
    }
    expect(parts).toBeGreaterThan(1);
    expect(checked).toBeGreaterThan(parts);
    expect(behindAtSystems).toBe(0);
    const sets = roadNoiseSets(state);
    expect(sets.kept).toEqual(sets.fresh);
  }, 600_000);

  it("are the same kept through landings and road changes as built afresh, and after a save and reload", () => {
    const state = commuteTown();
    // The first morning job started while the town was being built, before it had people.
    untilPeriodLanded(state, MORNING_PEAK);
    untilPeriodLanded(state, MORNING_PEAK);
    const first = roadNoiseSets(state);
    expect(first.kept).toEqual(first.fresh);
    // The commute town's avenue carries every commute: the ground beside it is noisy.
    expect(first.kept.noise.some((n) => n > 0)).toBe(true);
    const mid = { x: AVENUE_NORTH.x, z: (AVENUE_NORTH.z + AVENUE_SOUTH.z) / 2 };
    expect(landValueAtPoint(state, mid.x + 20, mid.z, typeIndex("street")).noise).toBeGreaterThan(0);

    // A road across the avenue splits it, which empties the pieces until the next landing.
    sendTown(state, "BuildRoad", { from: { x: mid.x - 150, z: mid.z }, to: { x: mid.x + 150, z: mid.z }, type: "street" });
    const split = roadNoiseSets(state);
    expect(split.kept).toEqual(split.fresh);
    expect(split.kept.noise).not.toEqual(first.kept.noise);
    // A command looks again only at the segments whose stamps moved (#583): an undo, which puts the avenue's pieces back, and the road again.
    sendTown(state, "Undo", {});
    const undone = roadNoiseSets(state);
    expect(undone.kept).toEqual(undone.fresh);
    sendTown(state, "BuildRoad", { from: { x: mid.x - 150, z: mid.z }, to: { x: mid.x + 150, z: mid.z }, type: "street" });
    const rebuilt = roadNoiseSets(state);
    expect(rebuilt.kept).toEqual(rebuilt.fresh);
    untilPeriodLanded(state, MORNING_PEAK);
    const again = roadNoiseSets(state);
    expect(again.kept).toEqual(again.fresh);

    // A building's kept value follows the grids: each is what it would be worked out afresh.
    const ids: number[] = [];
    for (let id = 0; id < state.buildings.flags.length; id++) if (isBuilding(state.buildings, id)) ids.push(id);
    const kept = Array.from(buildingValues(state, ids));
    const loaded = deserialize(serialize(state)).state;
    expect(Array.from(buildingValues(loaded, ids))).toEqual(kept);
    const reloaded = roadNoiseSets(loaded);
    expect(reloaded.kept.noise).toEqual(again.kept.noise);
    expect(reloaded.kept.congestion.subarray(0, segmentIdLimit(loaded.roads))).toEqual(again.kept.congestion.subarray(0, segmentIdLimit(state.roads)));
    expect(landGrids(loaded).noise).toEqual(landGrids(state).noise);

    // And the two run on alike.
    for (let k = 0; k < TIME_BALANCE.ticksPerDay; k++) {
      step(state);
      step(loaded);
    }
    expect(roadNoiseSets(loaded).kept.noise).toEqual(roadNoiseSets(state).kept.noise);
  }, 600_000);
});
