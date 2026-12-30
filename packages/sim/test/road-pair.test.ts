// M5.6-09: two parallel roads from one centre line, `parallelPair` and the
// `BuildRoadPair` command.

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BALANCE_STAMP,
  ROAD_BUILD,
  ZONING_BALANCE,
  available,
  cellCorners,
  cellStatuses,
  connectionEnd,
  CONNECTION_BALANCE,
  createBareState,
  createState,
  fundCity,
  hashState,
  isBuilding,
  NONE,
  pairEndNear,
  pairMinGap,
  parallelPair,
  planRoad,
  previewBuildRoad,
  previewBuildRoadPair,
  roadClears,
  step,
  TIME_BALANCE,
  tookReason,
  type BuildRoadPayload,
  type Command,
  type SimState,
} from "../src/index";
import { ROAD_TYPES } from "../src/roads/balance";
import { segmentQuad, quadPoint } from "../src/roads/curve";
import { isSegment, segmentCount, segmentIdLimit, segmentsAt } from "../src/roads/network";
import { terrainOf } from "../src/terrain/cache";
import { CELL_OPEN, cellsSettled } from "../src/zoning/cell-index";
import { cloneState } from "../src/state";
import { credited } from "./credited";
import { holdDemand } from "./demand-helper";
import { funded } from "./funds";
import { expectReplay, type ReplayFixture } from "./replay-helper";
import { submit } from "./seen-ends";
import fixtureJson from "./fixtures/replay/road-pair.json";

const fixture = fixtureJson as ReplayFixture;

// Places on seed 2026 (build-road.test.ts): a dry, nearly flat square from
// (4100, 4400) to (4700, 5000); a shore running south-west near (3436, 6650),
// where a line east ending at x 3430 has water 7 m south of its end and dry
// ground 7 m north; and a hillside at (1760, 1540) where a street 7 m south
// of a line east is buildable and one 7 m north is too steep.
const SEED = 2026;
const CELL = ZONING_BALANCE.cellSize;
const DEPTH = ZONING_BALANCE.zoneDepthCells;
const GAPS = [2, 6, 6 * CELL, 12 * CELL];

let seq = 0;
function command(type: string, payload: unknown, playerId = "p1"): Command {
  return { seq: ++seq, playerId, type, payload };
}

/** Submits `c`, which must be accepted, and steps until it has applied. */
function ok(state: SimState, c: Command): void {
  expect(submit(state, c), c.type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
  expect(state.log.at(-1)?.seq, `${c.type} should apply`).toBe(c.seq);
}

function refused(state: SimState, c: Command): string {
  const result = submit(state, c);
  expect(result.ok, `${c.type} should be refused`).toBe(false);
  return result.ok ? "" : result.reason;
}

const pt = (x: number, z: number) => ({ x, z });
const pair = (from: [number, number], to: [number, number], type: string, gap: number, extra: Record<string, unknown> = {}) => ({
  from: pt(from[0], from[1]),
  to: pt(to[0], to[1]),
  type,
  gap,
  ...extra,
});
const widthOf = (id: string) => ROAD_TYPES.find((t) => t.id === id)?.width ?? 0;

/** The pair's two roads, which must be found. */
function roadsOf(state: SimState, payload: unknown): [BuildRoadPayload, BuildRoadPayload] {
  const result = parallelPair(state.roads, payload);
  if (!result.ok) throw new Error(result.reason);
  return result.pair.roads;
}

/** Every live segment, with its ends. */
function segments(state: SimState): { seg: number; ax: number; az: number; bx: number; bz: number }[] {
  const net = state.roads;
  const out = [];
  for (let seg = 0; seg < segmentIdLimit(net); seg++) {
    if (!isSegment(net, seg)) continue;
    const q = segmentQuad(net, seg);
    out.push({ seg, ax: q.ax, az: q.az, bx: q.bx, bz: q.bz });
  }
  return out;
}

describe("parallelPair", () => {
  const state = createBareState(SEED);

  it("moves a straight line out along its normal, the right-hand road first", () => {
    const [right, left] = roadsOf(state, pair([4200, 4500], [4600, 4500], "street", 2));
    // East, so the right of travel is south (+z). A street is 12 m: centres 7 m out.
    expect(right).toEqual({
      from: pt(4200, 4507),
      to: pt(4600, 4507),
      type: "street",
    });
    expect(left).toEqual({
      from: pt(4200, 4493),
      to: pt(4600, 4493),
      type: "street",
    });
  });

  it("runs a one-way pair opposite ways, the right-hand one forward, and swaps them on the flag", () => {
    const [right, left] = roadsOf(state, pair([4200, 4500], [4600, 4500], "oneWay", 2));
    expect(right).toEqual({
      from: pt(4200, 4507),
      to: pt(4600, 4507),
      type: "oneWay",
    });
    expect(left).toEqual({
      from: pt(4600, 4493),
      to: pt(4200, 4493),
      type: "oneWay",
    });
    const [r2, l2] = roadsOf(state, pair([4200, 4500], [4600, 4500], "oneWay", 2, { swap: true }));
    expect(r2).toEqual({
      from: pt(4600, 4507),
      to: pt(4200, 4507),
      type: "oneWay",
    });
    expect(l2).toEqual({
      from: pt(4200, 4493),
      to: pt(4600, 4493),
      type: "oneWay",
    });
  });

  it("puts each of the four gaps between the roads' edges, for a small and a medium type", () => {
    for (const type of ["oneWay", "avenue"]) {
      for (const gap of GAPS) {
        const [right, left] = roadsOf(state, pair([4200, 4600], [4200, 4300], type, gap));
        // North, so the right of travel is east.
        const apart = right.from.x - (type === "oneWay" ? left.to.x : left.from.x);
        expect(apart - widthOf(type), `${type} at ${gap} m`).toBeCloseTo(gap, 9);
      }
    }
  });

  it("refuses a gap under the floor, and the floor never lets a crossing road's piece between the two fall under the shortest segment", () => {
    for (const t of ROAD_TYPES) expect(t.width + pairMinGap(t)).toBeGreaterThanOrEqual(ROAD_BUILD.minLength);
    expect(pairMinGap({ width: 12 })).toBe(ROAD_BUILD.pairMinGap);
    expect(parallelPair(state.roads, pair([4200, 4500], [4600, 4500], "street", 1.5))).toEqual({
      ok: false,
      reason: `The gap between the two roads must be at least ${ROAD_BUILD.pairMinGap} m`,
    });
    expect(parallelPair(state.roads, pair([4200, 4500], [4600, 4500], "nope", 2))).toEqual({ ok: false, reason: 'There is no road type "nope"' });
    expect(
      parallelPair(state.roads, {
        from: pt(0, 0),
        to: pt(1, 1),
        type: "street",
      }).ok,
    ).toBe(false);
  });

  it("gives a curve on each side whose ends sit on the end normals and whose control point is where the offset tangents cross", () => {
    const a = pt(4200, 4800);
    const c = pt(4400, 4800);
    const b = pt(4400, 4600);
    const [right, left] = roadsOf(state, {
      from: a,
      to: b,
      control: c,
      type: "street",
      gap: 6,
    });
    const d = (12 + 6) / 2;
    // East, then north: right of east is south, right of north is east.
    expect(right).toEqual({
      from: pt(4200, 4800 + d),
      to: pt(4400 + d, 4600),
      control: pt(4400 + d, 4800 + d),
      type: "street",
    });
    expect(left).toEqual({
      from: pt(4200, 4800 - d),
      to: pt(4400 - d, 4600),
      control: pt(4400 - d, 4800 - d),
      type: "street",
    });
  });

  it("pins how far the gap drifts at the middle of the tightest quarter turn each built-in type allows", () => {
    const drift: Record<string, number> = {};
    for (const t of ROAD_TYPES) {
      // A symmetric quarter turn, its tightest radius at its middle, is its half chord. The tightest one a pair of this
      // type can build puts its inside road at the type's tightest radius, so the centre line runs that plus half the
      // distance between the roads' centre lines outside it.
      const gap = 6;
      const r = t.minCurveRadius + (t.width + gap) / 2;
      const a = pt(5000 - r, 5000);
      const c = pt(5000, 5000 - r);
      const b = pt(5000 + r, 5000);
      const [right, left] = roadsOf(state, {
        from: a,
        to: b,
        control: c,
        type: t.id,
        gap,
      });
      const quad = (p: BuildRoadPayload) => ({
        ax: p.from.x,
        az: p.from.z,
        cx: p.control?.x ?? 0,
        cz: p.control?.z ?? 0,
        bx: p.to.x,
        bz: p.to.z,
      });
      const m1 = quadPoint(quad(right), 0.5);
      const m2 = quadPoint(quad(left), 0.5);
      const between = Math.sqrt((m1.x - m2.x) ** 2 + (m1.z - m2.z) ** 2) - t.width;
      drift[t.id] = Math.round((between - gap) * 100) / 100;
    }
    expect(drift).toMatchInlineSnapshot(`
      {
        "avenue": 1.46,
        "avenueBike": 1.46,
        "avenueBus": 1.46,
        "highway": 1.82,
        "highwayOneWay": 1.09,
        "highwayRamp": 1.09,
        "largeAvenue": 1.82,
        "oneWay": 1.09,
        "oneWay3": 1.09,
        "roundabout1": 1.09,
        "roundabout2": 1.09,
        "roundabout3": 1.09,
        "street": 1.09,
        "streetBike": 1.09,
      }
    `);
  });

  it("ends each side where its own line meets a street the centre line ends on", () => {
    const s = createBareState(SEED);
    ok(
      s,
      command("BuildRoad", {
        from: pt(4200, 4500),
        to: pt(4600, 4500),
        type: "street",
      }),
    );
    // From the south at 60 degrees to the street, ending on it.
    const dx = 100;
    const dz = 100 * Math.sqrt(3);
    const [right, left] = roadsOf(s, pair([4400 - dx, 4500 + dz], [4400, 4500], "street", 2));
    expect(right.to.z).toBeCloseTo(4500, 9);
    expect(left.to.z).toBeCloseTo(4500, 9);
    // Each moved along its own line, so the two ends are 14 m apart across the pair, 14 / sin 60 along the street.
    expect(Math.abs(right.to.x - left.to.x)).toBeCloseTo(14 / (Math.sqrt(3) / 2), 9);
  });
});

describe("BuildRoadPair", () => {
  it("builds both roads for the sum of their costs, in one log entry, and one undo takes both back", () => {
    const state = createBareState(SEED);
    // Paused, so no upkeep moves the treasury between the build and its undo.
    state.speed = 0;
    const payload = pair([4200, 4500], [4600, 4500], "oneWay", 2);
    const [right, left] = roadsOf(state, payload);
    const preview = previewBuildRoadPair(state, payload);
    if (!preview.ok) throw new Error(preview.reason);
    const one = planRoad(state.roads, terrainOf(SEED), right);
    const two = planRoad(state.roads, terrainOf(SEED), left);
    if (!one.ok || !two.ok) throw new Error("each road on its own should plan");
    expect(preview.plan.cost).toBe(one.plan.cost + two.plan.cost);
    const before = state.budget.treasury;
    const entries = state.log.length;
    ok(state, command("BuildRoadPair", payload));
    expect(state.log.length).toBe(entries + 1);
    expect(state.budget.treasury).toBe(before - preview.price);
    expect(segmentCount(state.roads)).toBe(2);
    // The right-hand one-way runs east, the left-hand one west.
    expect(segments(state)).toEqual([
      { seg: 0, ax: 4200, az: 4507, bx: 4600, bz: 4507 },
      { seg: 1, ax: 4600, az: 4493, bx: 4200, bz: 4493 },
    ]);
    ok(state, command("Undo", {}));
    expect(segmentCount(state.roads)).toBe(0);
    expect(state.budget.treasury).toBe(before);
  });

  it("builds neither road when one side ends in water", () => {
    const state = createBareState(SEED);
    const payload = pair([3250, 6650], [3430, 6650], "street", 2);
    const [right, left] = roadsOf(state, payload);
    expect(planRoad(state.roads, terrainOf(SEED), left).ok).toBe(true);
    expect(refused(state, command("BuildRoadPair", payload))).toBe("The right-hand road: A road cannot start or end in water");
    expect(planRoad(state.roads, terrainOf(SEED), right).ok).toBe(false);
    expect(segmentCount(state.roads)).toBe(0);
  });

  it("builds neither road when the second side is too steep, after the first was rehearsed", () => {
    const state = createBareState(SEED);
    const payload = pair([1760, 1540], [1820, 1540], "street", 2);
    const [right] = roadsOf(state, payload);
    expect(planRoad(state.roads, terrainOf(SEED), right).ok).toBe(true);
    state.speed = 0;
    const before = hashState(state);
    expect(refused(state, command("BuildRoadPair", payload))).toMatch(/^The left-hand road: Too steep: /);
    // The rehearsal built the first road and took it back: nothing of it is left.
    expect(hashState(state)).toBe(before);
    step(state);
    expect(segmentCount(state.roads)).toBe(0);
  });

  it("builds neither road when the inside of a curve is too tight", () => {
    const state = createBareState(SEED);
    const street = ROAD_TYPES.find((t) => t.id === "street");
    const r = (street?.minCurveRadius ?? 0) + 4;
    // A symmetric quarter turn to the right, whose tightest radius, at its middle, is r: the right-hand road is on the inside, 7 m in.
    const payload = {
      from: pt(4400 - r, 4900),
      control: pt(4400, 4900 - r),
      to: pt(4400 + r, 4900),
      type: "street",
      gap: 2,
    };
    expect(
      planRoad(state.roads, terrainOf(SEED), {
        from: payload.from,
        to: payload.to,
        control: payload.control,
        type: "street",
      }).ok,
    ).toBe(true);
    expect(refused(state, command("BuildRoadPair", payload))).toMatch(/^The right-hand road: .*tight/i);
    expect(segmentCount(state.roads)).toBe(0);
  });

  it("is refused whole when the treasury covers one road and not two", () => {
    const state = createState(SEED);
    const payload = pair([4200, 4500], [4600, 4500], "street", 2);
    const [right] = roadsOf(state, payload);
    const one = previewBuildRoad(state, right);
    if (!one.ok) throw new Error(one.reason);
    fundCity(state, state.budget.treasury - available(state) + one.price + 1000);
    expect(one.refusal).toBe(null);
    const before = state.budget.treasury;
    const reason = refused(state, command("BuildRoadPair", payload));
    expect(reason).toMatch(/^Costs /);
    step(state);
    expect(state.budget.treasury).toBe(before);
    expect(segments(state).filter((s) => s.az === 4507 || s.az === 4493)).toEqual([]);
  });

  for (const degrees of [90, 60]) {
    it(`ends a pair on a straight street at ${degrees} degrees in two T junctions, with no stub`, () => {
      const state = createBareState(SEED);
      ok(
        state,
        command("BuildRoad", {
          from: pt(4200, 4500),
          to: pt(4600, 4500),
          type: "street",
        }),
      );
      const along = degrees === 90 ? 0 : 100;
      const across = degrees === 90 ? 200 : 100 * Math.sqrt(3);
      ok(state, command("BuildRoadPair", pair([4400 - along, 4500 + across], [4400, 4500], "oneWay", 2)));
      // The street is in three pieces, the pair's two roads end on its two junctions, and nothing crosses it.
      const net = state.roads;
      expect(segmentCount(net)).toBe(5);
      const onStreet = segments(state).filter((s) => s.az === 4500 && s.bz === 4500);
      expect(onStreet).toHaveLength(3);
      for (const s of segments(state)) {
        if (s.az === 4500 && s.bz === 4500) continue;
        // Each road of the pair ends on the street and none crosses to its north.
        expect(Math.min(s.az, s.bz)).toBe(4500);
      }
      let tees = 0;
      for (let node = 0; node < net.nodeX.length; node++) if (segmentsAt(net, node).length === 3) tees++;
      expect(tees).toBe(2);
    });
  }

  it("ends both sides on the street when a junction lies between the centre's end and a side's meeting", () => {
    const state = createBareState(SEED);
    ok(state, command("BuildRoad", { from: pt(4200, 4500), to: pt(4600, 4500), type: "street" }));
    // A street north off it 10 m east of where the pair lands, so the right-hand side meets the next piece of the street.
    ok(state, command("BuildRoad", { from: pt(4410, 4500), to: pt(4410, 4300), type: "street" }));
    const along = 100;
    const across = 100 * Math.sqrt(3);
    const [right, left] = roadsOf(state, pair([4400 - along, 4500 + across], [4400, 4500], "street", 6 * CELL));
    expect(right.to.z).toBeCloseTo(4500, 9);
    expect(left.to.z).toBeCloseTo(4500, 9);
    expect(right.to.x).toBeGreaterThan(4410);
    ok(state, command("BuildRoadPair", pair([4400 - along, 4500 + across], [4400, 4500], "street", 6 * CELL)));
    for (const s of segments(state)) expect(Math.min(s.az, s.bz), "nothing crosses north of the street but the side street").toBeGreaterThanOrEqual(s.ax === 4410 && s.bx === 4410 ? 4300 : 4500);
  });

  it("carries a pair on from the free ends of an earlier pair drawn straight on", () => {
    const state = createBareState(SEED);
    ok(state, command("BuildRoadPair", pair([4200, 4500], [4400, 4500], "oneWay", 2)));
    ok(state, command("BuildRoadPair", pair([4400, 4500], [4600, 4500], "oneWay", 2)));
    const net = state.roads;
    // Two straight one-ways of two pieces each, joined end to end: four segments on three nodes a side.
    expect(segmentCount(net)).toBe(4);
    let joints = 0;
    for (let node = 0; node < net.nodeX.length; node++) if (segmentsAt(net, node).length === 2) joints++;
    expect(joints).toBe(2);
  });

  it("finds an earlier pair's free ends by their midpoint, facing out of the roads, and not a lone end", () => {
    const state = createBareState(SEED);
    ok(state, command("BuildRoadPair", pair([4200, 4500], [4400, 4500], "oneWay", 2)));
    const d = (widthOf("oneWay") + 2) / 2;
    const found = pairEndNear(state.roads, 4401, 4500, ROAD_BUILD.mergeDistance, 0, 4 * d);
    expect(found).not.toBeNull();
    expect(found?.x).toBeCloseTo(4400, 9);
    expect(found?.z).toBeCloseTo(4500, 9);
    expect(found?.dx).toBeCloseTo(1, 9);
    expect(found?.dz).toBeCloseTo(0, 9);
    // The far end faces west.
    expect(pairEndNear(state.roads, 4200, 4500, ROAD_BUILD.mergeDistance, 0, 4 * d)?.dx).toBeCloseTo(-1, 9);
    // Standing on one road's end is not the pair's midpoint.
    expect(pairEndNear(state.roads, 4400, 4500 + d, ROAD_BUILD.mergeDistance, 0, 4 * d)).toBeNull();
    // Too far apart for the spread asked.
    expect(pairEndNear(state.roads, 4400, 4500, ROAD_BUILD.mergeDistance, 0, d)).toBeNull();
  });

  it("takes two ends of different types for no pair, and a pair turning across the ends joins neither", () => {
    const state = createBareState(SEED);
    ok(state, command("BuildRoad", { from: pt(4200, 4507), to: pt(4400, 4507), type: "oneWay" }));
    ok(state, command("BuildRoad", { from: pt(4200, 4493), to: pt(4400, 4493), type: "street" }));
    expect(pairEndNear(state.roads, 4400, 4500, ROAD_BUILD.mergeDistance, 0, 100)).toBeNull();

    const turned = createBareState(SEED);
    ok(turned, command("BuildRoadPair", pair([4200, 4500], [4400, 4500], "oneWay", 2)));
    // North from between the ends: square across the earlier pair, so its sides are not pulled onto the old ends.
    const [right, left] = roadsOf(turned, pair([4400, 4500], [4400, 4300], "oneWay", 2));
    const d = (widthOf("oneWay") + 2) / 2;
    expect(right.from).toEqual(pt(4400 + d, 4500));
    expect(left.to).toEqual(pt(4400 - d, 4500));
  });

  it("joins each side to the earlier pair's end on its side when the new pair has a different gap", () => {
    const state = createBareState(SEED);
    ok(state, command("BuildRoadPair", pair([4200, 4500], [4400, 4500], "oneWay", 2)));
    const [right, left] = roadsOf(state, pair([4400, 4500], [4600, 4500], "oneWay", 6, { control: pt(4500, 4500) }));
    const d = (widthOf("oneWay") + 2) / 2;
    // The right-hand side runs forward from the old right-hand end; the left-hand one runs back to the old left-hand end.
    expect(right.from).toEqual(pt(4400, 4500 + d));
    expect(left.to).toEqual(pt(4400, 4500 - d));
    ok(state, command("BuildRoadPair", pair([4400, 4500], [4600, 4500], "oneWay", 6)));
    let joints = 0;
    for (let node = 0; node < state.roads.nodeX.length; node++) if (segmentsAt(state.roads, node).length === 2) joints++;
    expect(joints).toBe(2);
  });

  it("carries a curved pair of one-ways on from an earlier pair's ends, with no stubs", () => {
    const state = createBareState(SEED);
    ok(state, command("BuildRoadPair", pair([4400, 4900], [4400, 4700], "oneWay", 2)));
    // North, then bending east, starting between the two free ends.
    ok(state, command("BuildRoadPair", pair([4400, 4700], [4550, 4500], "oneWay", 2, { control: pt(4400, 4550) })));
    const net = state.roads;
    let ends = 0;
    let joints = 0;
    for (let node = 0; node < net.nodeX.length; node++) {
      const n = segmentsAt(net, node).length;
      if (n === 1) ends++;
      if (n === 2) joints++;
    }
    expect(joints).toBe(2);
    expect(ends).toBe(4);
  });

  it("splits both one-ways where a street crosses a 2 m median pair, leaving a piece over the shortest segment between them", () => {
    const state = createBareState(SEED);
    ok(state, command("BuildRoadPair", pair([4200, 4500], [4600, 4500], "oneWay", 2)));
    ok(
      state,
      command("BuildRoad", {
        from: pt(4400, 4400),
        to: pt(4400, 4600),
        type: "street",
      }),
    );
    const cross = segments(state).filter((s) => s.ax === 4400 && s.bx === 4400);
    expect(cross).toHaveLength(3);
    const middle = cross.find((s) => Math.min(s.az, s.bz) === 4493);
    expect(middle && Math.abs(middle.bz - middle.az)).toBe(14);
    expect(14 >= ROAD_BUILD.minLength, "the piece between the pair's two junctions is a whole segment").toBe(true);
    expect(segmentCount(state.roads)).toBe(7);
  });

  it("leaves no zoning cells between the roads of a narrow median, and zones both sides of each road 12 cells apart", () => {
    /** The open cells of each segment by side, and their centres. */
    const openCells = (state: SimState) => {
      while (!cellsSettled(state)) step(state);
      const statuses = cellStatuses(state);
      const out: { seg: number; side: number; z: number }[] = [];
      for (const { seg } of segments(state)) {
        const start = state.cells.offset[seg] ?? 0;
        const count = (state.cells.offset[seg + 1] ?? 0) - start;
        for (let local = 0; local < count; local++) {
          if (statuses[start + local] !== CELL_OPEN) continue;
          const depth = local % DEPTH;
          const rest = (local - depth) / DEPTH;
          const c =
            cellCorners(state, {
              segment: seg,
              side: rest & 1,
              place: rest >> 1,
              depth,
            }) ?? [];
          out.push({
            seg,
            side: rest & 1,
            z: ((c[1] ?? 0) + (c[3] ?? 0) + (c[5] ?? 0) + (c[7] ?? 0)) / 4,
          });
        }
      }
      return out;
    };
    const narrow = createState(SEED);
    ok(narrow, command("BuildRoadPair", pair([4200, 4700], [4600, 4700], "street", 2)));
    const cells = openCells(narrow);
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.filter((c) => c.z > 4693 && c.z < 4707)).toEqual([]);

    const wide = createState(SEED);
    ok(wide, command("BuildRoadPair", pair([4200, 4700], [4600, 4700], "street", 12 * CELL)));
    const wideCells = openCells(wide);
    // Not the outside connections' stubs, which createState lays.
    const pairSegs = segments(wide).filter((s) => s.az > 4600 && s.az < 4800);
    expect(pairSegs).toHaveLength(2);
    for (const { seg } of pairSegs) {
      for (const side of [0, 1]) expect(wideCells.filter((c) => c.seg === seg && c.side === side).length, `segment ${seg} side ${side}`).toBeGreaterThan(0);
    }
  });
});

describe("a pair over built ground", () => {
  /** Houses on both sides of a street from the first outside connection, grown with demand held up. */
  const town = (() => {
    const state = credited(funded(createState(SEED)));
    const r = state.roads;
    const edge = state.connections[0] ?? NONE;
    const inner = connectionEnd(r, edge);
    const dx = ((r.nodeX[inner] ?? 0) - (r.nodeX[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
    const dz = ((r.nodeZ[inner] ?? 0) - (r.nodeZ[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
    const x = r.nodeX[inner] ?? 0;
    const z = r.nodeZ[inner] ?? 0;
    const length = CELL * 24;
    ok(
      state,
      command("BuildRoad", {
        from: pt(x, z),
        to: pt(x + dx * length, z + dz * length),
        type: "street",
      }),
    );
    for (const side of [1, -1]) {
      const off = side * (6 + (CELL * DEPTH) / 2);
      const rect = {
        from: pt(x + dx * 2 - dz * off, z + dz * 2 + dx * off),
        to: pt(x + dx * (length - 2) - dz * off, z + dz * (length - 2) + dx * off),
        width: CELL * DEPTH - 4,
      };
      ok(
        state,
        command("ZoneCells", {
          zone: "residential",
          density: 1,
          rects: [rect],
        }),
      );
    }
    holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
      for (let i = 0; i < 20 * TIME_BALANCE.ticksPerDay; i++) step(state);
    });
    // Across the street, 12 cells from its start: a pair whose roads both run through the houses.
    const at = CELL * 12;
    const reach = 90;
    const payload = pair([x + dx * at - dz * reach, z + dz * at + dx * reach], [x + dx * at + dz * reach, z + dz * at - dx * reach], "street", 6);
    return { state, payload };
  })();

  it("takes and charges the buildings of both roads, and its undo is refused as one road's is", () => {
    const state = cloneState(town.state);
    const [right, left] = roadsOf(state, town.payload);
    const takes = (road: BuildRoadPayload) => {
      const planned = planRoad(state.roads, terrainOf(SEED), road);
      if (!planned.ok) throw new Error(planned.reason);
      return roadClears(state, planned.plan).ids;
    };
    const rightTakes = takes(right);
    const leftTakes = takes(left);
    expect(rightTakes.length).toBeGreaterThan(0);
    expect(leftTakes.length).toBeGreaterThan(0);
    const preview = previewBuildRoadPair(state, town.payload);
    if (!preview.ok) throw new Error(preview.reason);
    expect([...preview.clears.ids].sort((p, q) => p - q)).toEqual([...new Set([...rightTakes, ...leftTakes])].sort((p, q) => p - q));
    expect(preview.price).toBe(preview.plan.cost + preview.clears.compensation.total);
    const before = state.budget.treasury;
    state.speed = 0;
    ok(state, command("BuildRoadPair", town.payload));
    expect(state.budget.treasury).toBe(before - preview.price);
    for (const id of preview.clears.ids) expect(isBuilding(state.buildings, id)).toBe(false);
    const took = state.undo.at(-1)?.took ?? 0;
    expect(took).toBe(preview.clears.ids.length);
    expect(submit(state, command("Undo", {}))).toEqual({
      ok: false,
      reason: tookReason(took),
    });
  });
});

/** The fixture's session: a straight one-way pair, a curved avenue pair, a third pair taken back. */
function playSession(): SimState {
  // The log keeps each command's seq, so the session numbers its own.
  seq = 0;
  const state = createState(SEED);
  const at = (tick: number) => {
    while (state.tick < tick) step(state);
  };
  ok(state, command("BuildRoadPair", pair([4200, 4500], [4600, 4500], "oneWay", 2)));
  at(10);
  ok(
    state,
    command(
      "BuildRoadPair",
      {
        from: pt(4200, 4800),
        control: pt(4500, 4800),
        to: pt(4500, 4600),
        type: "avenue",
        gap: 6,
      },
      "p2",
    ),
  );
  at(20);
  ok(state, command("BuildRoadPair", pair([4250, 4450], [4250, 4650], "street", 6 * CELL)));
  at(25);
  ok(state, command("Undo", {}));
  at(40);
  return state;
}

/** Records the fixture again: `WRITE_PAIR_FIXTURE=1 pnpm exec vitest run test/road-pair.test.ts`. */
function writeFixture(): void {
  const state = playSession();
  const out: ReplayFixture = {
    description:
      "Pairs of roads on seed 2026 (M5.6-09, #820). p1 builds a one-way pair 2 m apart, p2 a curved avenue pair 6 m apart, and p1 a street pair 6 cells apart across the first pair, which it then undoes in one step.",
    seed: SEED,
    untilTick: state.tick,
    log: state.log,
    balance: BALANCE_STAMP,
    hash: hashState(state),
  };
  writeFileSync(new URL("./fixtures/replay/road-pair.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
}

describe("replay fixture road-pair", () => {
  it("replays to its recorded hash", () => {
    if (process.env["WRITE_PAIR_FIXTURE"]) writeFixture();
    const state = expectReplay(fixture);
    expect(state.log.filter((e) => e.type === "BuildRoadPair")).toHaveLength(3);
  });

  it("matches the same commands played live", () => {
    expect(hashState(playSession())).toBe(fixture.hash);
  });
});
