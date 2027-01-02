// M6-16 (#1070): the cycling overlay. Its scale, its place in the overlay
// list, the zones' bike trips it colours the cells by, and the roads it
// colours by their bike lanes.
import { describe, expect, it } from "vitest";
import { CELL_OPEN, LEVEL_TUNNEL, TRAFFIC_ZONES, TRAFFIC_ZONE_SIZE, createBikeTrips, createState, roadTypeIndex, type BikeTripState, type ChunkCellShapes } from "@city-council/sim";
import { bikeLaneColours, bikeLanesOf, cyclingBytesOfShapes, zoneBikeTrips } from "../src/protocol/bike-trips";
import { CYCLING_STEPS, cyclingByte, cyclingColour, cyclingPlace, buildCityCells, drawsUnderBuildings, paintCells } from "../src/render/cell-geometry";
import { CYCLING_SCALE } from "../src/render/config";
import { linearRgb } from "../src/render/road-geometry";
import { bikeLaneLine, formatBikeTrips } from "../src/ui/Cycling";
import { OVERLAYS, colouringOf, showsCells } from "../src/ui/overlays";
import { SHORTCUTS } from "../src/ui/shortcuts";

const light = (hex: number) => 0.2126 * ((hex >> 16) & 255) + 0.7152 * ((hex >> 8) & 255) + 0.0722 * (hex & 255);

/** Trips by bike in whole people, as the sim keeps them: pairs by origin, in thousandths. */
function tripsOf(pairs: readonly [o: number, d: number, people: number][]): BikeTripState {
  const sorted = [...pairs].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (const [o] of sorted) for (let z = o + 1; z <= TRAFFIC_ZONES; z++) first[z] = (first[z] ?? 0) + 1;
  return { from: 0, first, to: Int32Array.from(sorted, (p) => p[1]), people: Float64Array.from(sorted, (p) => p[2] * 1000) };
}

describe("the cycling colour scale", () => {
  it("places trips by their log between its first stop and its last, and keeps its grey for no trips", () => {
    expect(cyclingPlace(1)).toBe(0);
    expect(cyclingPlace(100)).toBeCloseTo(0.5, 12);
    expect(cyclingPlace(10_000)).toBe(1);
    expect(cyclingPlace(1_000_000)).toBe(1);
    expect(cyclingByte(0)).toBe(0);
    expect(cyclingByte(0.001)).toBe(1);
    expect(cyclingByte(1e9)).toBe(CYCLING_STEPS);
    for (const s of CYCLING_SCALE.stops) expect(cyclingColour(cyclingPlace(s.trips))).toBe(s.colour);
  });

  it("darkens at every step", () => {
    let before = Infinity;
    for (let v = 0; v <= CYCLING_STEPS; v++) {
      const l = light(cyclingColour(v / CYCLING_STEPS));
      expect(l, `step ${v}`).toBeLessThanOrEqual(before);
      before = l;
    }
  });
});

describe("choosing the cycling overlay", () => {
  it("is in the overlay list with a key no other shortcut has, and colours the cells, those under buildings too", () => {
    const entry = OVERLAYS.find((o) => o.id === "cycling");
    expect(entry?.key).toBe(";");
    expect(SHORTCUTS.filter((k) => k.codes.includes(entry?.code ?? "")).map((k) => k.action)).toEqual([{ kind: "overlay", id: "cycling" }]);
    expect(colouringOf("cycling")).toBe("cycling");
    expect(showsCells("cycling")).toBe(true);
    expect(drawsUnderBuildings("cycling")).toBe(true);
    expect(drawsUnderBuildings("landValue")).toBe(false);
  });
});

describe("the zones' bike trips", () => {
  const trips = tripsOf([[5, 9, 12], [5, 5, 3], [9, 5, 10.5]]);

  it("adds each pair to the zone it leaves and the zone it reaches, and a trip inside a zone to that zone once", () => {
    const zones = zoneBikeTrips(trips);
    expect([zones.from[5], zones.to[5], zones.all[5]]).toEqual([15, 13.5, 25.5]);
    expect([zones.from[9], zones.to[9], zones.all[9]]).toEqual([10.5, 12, 22.5]);
    expect(zones.all.reduce((a, b) => a + b, 0)).toBe(48);
    expect(zoneBikeTrips(createBikeTrips()).all.every((v) => v === 0)).toBe(true);
  });

  it("colours a cell by the zone its middle is in, and by the grey where nobody rides", () => {
    // Three cells of 8 m: one in zone 5, one in zone 9 and one in zone 6, which has no trips.
    const at = [5, 9, 6].map((zone) => zone * TRAFFIC_ZONE_SIZE + 20);
    const corners = new Float64Array(at.flatMap((x) => [x, 20, x + 8, 20, x + 8, 28, x, 28]));
    const shapes = { slots: Int32Array.of(0, 1, 2), statuses: new Uint8Array(3), corners } as ChunkCellShapes;
    const bytes = cyclingBytesOfShapes(zoneBikeTrips(trips), shapes);
    expect([...bytes]).toEqual([cyclingByte(25.5), cyclingByte(22.5), 0]);
    const fills = new Uint8Array(3 * 16);
    paintCells(fills, Int32Array.of(0, 1, 2), shapes, new Uint8Array(3), new Uint8Array(3), "cycling", bytes);
    const grey = CYCLING_SCALE.none;
    expect([...fills.subarray(32, 36)]).toEqual([(grey >> 16) & 255, (grey >> 8) & 255, grey & 255, 255]);
    expect([...fills.subarray(0, 4)]).not.toEqual([...fills.subarray(32, 36)]);
  });
});

describe("the city band's runs", () => {
  it("end where the traffic zone does, so each is one zone's colour", () => {
    // Ten cells of 8 m in a row along x, the fifth's middle the last before the border between zones 5 and 6.
    const border = 6 * TRAFFIC_ZONE_SIZE;
    const corners = new Float64Array(Array.from({ length: 10 }, (_, k) => border - 40 + k * 8).flatMap((x) => [x, 20, x + 8, 20, x + 8, 28, x, 28]));
    const shapes = { slots: Int32Array.from({ length: 10 }, (_, k) => k), statuses: new Uint8Array(10).fill(CELL_OPEN), corners } as ChunkCellShapes;
    const ones = new Uint8Array(10).fill(1);
    expect(buildCityCells(shapes, ones, ones, () => 0).runs).toBe(1);
    const run = buildCityCells(shapes, ones, ones, () => 0, null, undefined, true);
    expect(run.runs).toBe(2);
    expect([...run.firsts].sort((a, b) => a - b)).toEqual([0, 5]);
  });
});

describe("the roads with bike lanes", () => {
  it("colours each direction that has one by its kind, and leaves the others their own colour", () => {
    const state = createState(1);
    // Only the columns read: a street, a street with painted lanes and an avenue with protected ones.
    state.roads.segFlags = new Uint8Array(3).fill(1);
    state.roads.segType = Uint8Array.from(["street", "streetBike", "avenueBike"].map(roadTypeIndex));
    for (const column of ["segNetwork", "segLevelA", "segLevelB"] as const) state.roads[column] = new Uint8Array(3);
    expect([0, 1, 2].map((seg) => bikeLanesOf(state, seg))).toEqual([["none", "none"], ["painted", "painted"], ["protected", "protected"]]);
    const { colours, segments } = bikeLaneColours(state);
    expect(segments).toBe(3);
    expect([...colours.subarray(0, 8)]).toEqual(new Array(8).fill(0));
    for (const seg of [1, 2]) {
      for (const [dir, lane] of bikeLanesOf(state, seg).entries()) {
        const want = [...linearRgb(CYCLING_SCALE.lanes[lane as "painted" | "protected"]), 1];
        want.forEach((v, c) => expect(colours[(seg * 2 + dir) * 4 + c]).toBeCloseTo(v, 6));
      }
    }
    // A tunnel's lanes are no part of the network: no bike rides one.
    state.roads.segLevelA = Uint8Array.of(0, 0, LEVEL_TUNNEL);
    state.roads.segLevelB = Uint8Array.of(0, 0, LEVEL_TUNNEL);
    expect(bikeLanesOf(state, 2)).toEqual(["none", "none"]);
    // An array large enough is written again, its old figures cleared.
    const old = new Float32Array(64).fill(7);
    expect(bikeLaneColours(state, old).colours).toBe(old);
    expect(old[3]).toBe(0);
  });
});

describe("the readout's words", () => {
  it("says a road's lanes by direction", () => {
    expect(bikeLaneLine(["none", "none"])).toBe("No bike lane");
    expect(bikeLaneLine(["painted", "painted"])).toBe("Painted bike lanes both ways");
    expect(bikeLaneLine(["none", "protected"])).toBe("Protected bike lane one way only");
    expect(bikeLaneLine(["painted", "protected"])).toBe("Protected bike lane one way, painted the other");
    expect(bikeLaneLine(["painted"])).toBe("Painted bike lane");
  });

  it("says part of a trip as under 1", () => {
    expect([0, 0.4, 1.2, 1234.5].map(formatBikeTrips)).toEqual(["none", "under 1", "1", "1,235"]);
  });
});
