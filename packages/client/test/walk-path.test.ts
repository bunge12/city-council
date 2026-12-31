// The way a person on foot takes on screen (M6-15, #1069): along the
// sidewalks, over a road only at a junction, and never along a highway.
import { beforeAll, describe, expect, it } from "vitest";
import { createBareState, creditMilestones, fundCity, generateTerrain, heightAt, step, submit, type SimState, type Terrain } from "@city-council/sim";
import { WalkFinder, WALKING_SPEED, walkPath, walkable, type Side, type WalkEnd, type WalkRoute } from "../src/cars/walk-path";
import type { CarPath } from "../src/render/car-path";
import { placeAt } from "../src/render/car-path";
import { ROADS } from "../src/render/config";
import { junctionAt, liveRoadSegment, roadSegmentsAt, roadTypeOf, segPath, type RoadNet } from "../src/render/road-geometry";
import { roadside } from "../src/render/road-strips";

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000) (road-geometry.test.ts).
const SEED = 2026;
let terrain: Terrain;
beforeAll(() => {
  terrain = generateTerrain(SEED);
});

let seq = 0;
type Road = [type: string, from: [number, number], to: [number, number]];
function city(roads: Road[]): SimState {
  const state = createBareState(SEED);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  for (const [type, from, to] of roads) {
    const result = submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type } });
    if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
    do step(state);
    while (state.pending.length > 0);
  }
  return state;
}

/** The road nearest (x, z), the metres along it and the side the point is on. */
function beside(net: RoadNet, x: number, z: number): WalkEnd & { off: number } {
  let best = { seg: -1, side: 1 as Side, along: 0, off: Infinity };
  for (let seg = 0; seg < net.segFlags.length; seg++) {
    if (!liveRoadSegment(net, seg)) continue;
    const f = segPath(net, seg);
    for (let s = 0; s <= f.length; s += 0.25) {
      const c = f.frame(s);
      const off = Math.hypot(x - c.x, z - c.z);
      if (off < best.off) best = { seg, side: (x - c.x) * c.nx + (z - c.z) * c.nz >= 0 ? 1 : -1, along: s, off };
    }
  }
  return best;
}

interface Walk {
  net: RoadNet;
  route: WalkRoute;
  path: CarPath;
}
function walk(state: SimState, from: [number, number], to: [number, number], across = 0.5): Walk | null {
  const net = state.roads as RoadNet;
  const end = ([x, z]: [number, number]): WalkEnd => ({ ...beside(net, x, z), door: { x, z } });
  const [a, b] = [end(from), end(to)];
  const route = new WalkFinder().find(net, a, b);
  return route && { net, route, path: walkPath(net, terrain, route, a, b, { junction: (n) => junctionAt(net, n), across, speed: WALKING_SPEED }) };
}

/** Holds every half metre of `w` to the rules: off the carriageway but where it crosses one, and crossings at junctions only. */
function keepsToSidewalks({ net, path }: Walk): void {
  for (const c of path.crossings) {
    expect(roadSegmentsAt(net, c.node).length).toBeGreaterThanOrEqual(3);
    expect(c.exit).toBeGreaterThan(c.entry);
    // Square over the road, near the junction.
    expect(c.exit - c.entry).toBeLessThan(roadTypeOf(net, c.from).width + 1);
  }
  const at = { x: 0, y: 0, z: 0, heading: 0, seg: -1 };
  for (let d = 0; d <= path.length; d += 0.5) {
    placeAt(path, d / WALKING_SPEED, at);
    if (path.crossings.some((c) => d >= c.entry - 0.01 && d <= c.exit + 0.01)) continue;
    for (let seg = 0; seg < net.segFlags.length; seg++) {
      if (!liveRoadSegment(net, seg)) continue;
      const f = segPath(net, seg);
      const [a, b] = [f.point(0), f.point(f.length)];
      if (Math.min(Math.hypot(at.x - a.x, at.z - a.z), Math.hypot(at.x - b.x, at.z - b.z)) > f.length + 30) continue;
      for (let s = 0; s <= f.length; s += 1) {
        const c = f.frame(s);
        const along = (at.x - c.x) * c.dx + (at.z - c.z) * c.dz;
        if (Math.abs(along) > 0.5) continue;
        const off = (at.x - c.x) * c.nx + (at.z - c.z) * c.nz;
        const kerb = roadside(f.type, off >= 0 ? 1 : -1).kerb;
        if (Math.abs(off) < kerb - 0.2) throw new Error(`on road ${seg} at (${at.x.toFixed(1)}, ${at.z.toFixed(1)}), ${off.toFixed(2)} m off its middle, ${d.toFixed(1)} of ${path.length.toFixed(1)} m along`);
      }
    }
  }
}

/** Three streets by three, the middle row an avenue, 120 m apart. */
const GRID: Road[] = [
  ["street", [4200, 4500], [4200, 4740]],
  ["street", [4320, 4500], [4320, 4740]],
  ["street", [4440, 4500], [4440, 4740]],
  ["street", [4200, 4500], [4440, 4500]],
  ["avenue", [4200, 4620], [4440, 4620]],
  ["street", [4200, 4740], [4440, 4740]],
];

describe("a walker's way", () => {
  it("runs along one side of a road, crossing nothing, from door to door", () => {
    const w = walk(city(GRID), [4230, 4493], [4290, 4493]) as Walk;
    expect(w.route.steps).toHaveLength(1);
    expect(w.path.crossings).toEqual([]);
    keepsToSidewalks(w);
    expect([w.path.x[0], w.path.z[0]]).toEqual([4230, 4493]);
    const n = w.path.x.length - 1;
    expect([w.path.x[n], w.path.z[n]]).toEqual([4290, 4493]);
    expect(w.path.length).toBeGreaterThan(59);
    expect(w.path.length).toBeLessThan(66);
    // The sim's pace, and the kerb's height over the ground.
    expect(w.path.duration).toBeCloseTo(w.path.length / WALKING_SPEED, 6);
    expect((w.path.y[2] ?? 0) - heightAt(terrain, w.path.x[2] ?? 0, w.path.z[2] ?? 0)).toBeCloseTo(ROADS.sidewalks.kerbHeight, 3);
  });

  it("goes round a block without crossing a road", () => {
    // Inside the north-west block, from its north street to the avenue's near side.
    const w = walk(city(GRID), [4260, 4507], [4260, 4610]) as Walk;
    expect(w.path.crossings).toEqual([]);
    keepsToSidewalks(w);
    expect(w.path.length).toBeLessThan(230);
  });

  it("crosses at a junction to a door over the road", () => {
    const w = walk(city(GRID), [4260, 4610], [4260, 4630]) as Walk;
    expect(w.path.crossings.length).toBeGreaterThanOrEqual(1);
    keepsToSidewalks(w);
    // Not over the avenue between the junctions, 20 m from door to door.
    expect(w.path.length).toBeGreaterThan(100);
  });

  it("keeps to the sidewalks between any two doors of the grid, either edge of them", () => {
    const state = city(GRID);
    const doors: [number, number][] = [[4193, 4530], [4230, 4493], [4313, 4560], [4327, 4680], [4400, 4610], [4380, 4630], [4447, 4700], [4350, 4747], [4207, 4735], [4250, 4733]];
    for (const across of [0, 1]) for (const a of doors) for (const b of doors) if (a !== b) keepsToSidewalks(walk(state, a, b, across) as Walk);
  });

  it("rounds bends, sharp corners and a dead end", () => {
    const state = city([
      ["street", [4200, 4500], [4320, 4500]],
      ["street", [4320, 4500], [4380, 4580]],
      ["street", [4320, 4500], [4440, 4470]],
      ["avenue", [4380, 4580], [4380, 4720]],
      ["street", [4380, 4660], [4280, 4700]],
    ]);
    const doors: [number, number][] = [[4240, 4493], [4240, 4507], [4350, 4552], [4400, 4470], [4405, 4490], [4367, 4620], [4394, 4600], [4320, 4674], [4330, 4690]];
    for (const a of doors) for (const b of doors) if (a !== b) keepsToSidewalks(walk(state, a, b) as Walk);
    // From one side of a dead end to the other near its end: round it, not back to the junction.
    const round = walk(state, [4205, 4493], [4205, 4507]) as Walk;
    expect(round.path.crossings).toEqual([]);
    expect(round.path.length).toBeLessThan(60);
  });

  it("walks beside a road with no sidewalk, past its edge, and never along a highway", () => {
    const state = city([
      ["street", [4200, 4500], [4320, 4500]],
      ["highway", [4320, 4500], [4500, 4500]],
      ["street", [4500, 4500], [4600, 4500]],
    ]);
    const net = state.roads as RoadNet;
    expect(walkable(net, beside(net, 4400, 4500).seg)).toBe(false);
    expect(walk(state, [4260, 4493], [4550, 4493])).toBeNull();
    expect(walk(state, [4260, 4493], [4290, 4507])).not.toBeNull();
  });

  it("finds nothing between roads that do not join", () => {
    expect(walk(city([["street", [4200, 4500], [4300, 4500]], ["street", [4200, 4700], [4300, 4700]]]), [4250, 4493], [4250, 4693])).toBeNull();
  });
});
