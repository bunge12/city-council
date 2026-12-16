// The strips, surfaces and paint a road is drawn with, from its row of slots (M5.6-03).

import { describe, expect, it } from "vitest";
import { ROAD_TYPES, parseSlot, type RoadType, type Slot } from "@city-council/sim";
import { allForward, drivingOffsets, edgeSidewalk, laneCentres, slotPaint, stripsOf, surfaceBands } from "../src/render/road-strips";
import { ROADS } from "../src/render/config";

function builtIn(id: string): RoadType {
  const t = ROAD_TYPES.find((r) => r.id === id);
  if (!t) throw new Error(`no road type ${id}`);
  return t;
}

/** A road type with the row `spellings`, as the road builder (#818) will make one: a built-in's numbers, its own row. */
function withRow(spellings: string[]): RoadType {
  const slots = spellings.map((s) => {
    const slot = parseSlot(s);
    if (!slot) throw new Error(`no slot ${s}`);
    return slot;
  }) as Slot[];
  const width = slots.reduce((sum, s) => sum + (s.half ? 1.5 : 3), 0);
  return { ...builtIn("avenue"), id: "custom", slots, width };
}

const W = ROADS.markings.width / 2;

describe("a road's strips from its row of slots", () => {
  it("lays every kind of slot across the road, left to right from A to B, 3 m each", () => {
    const t = withRow(["verge", "sidewalk", "parking", "lane-backward", "median", "lane-forward", "shoulder", "sidewalk"]);
    expect(stripsOf(t).map((s) => [s.kind, s.from, s.to, s.direction])).toEqual([
      ["verge", -12, -9, undefined],
      ["sidewalk", -9, -6, undefined],
      ["parking", -6, -3, undefined],
      ["lane", -3, 0, "backward"],
      ["median", 0, 3, undefined],
      ["lane", 3, 6, "forward"],
      ["shoulder", 6, 9, undefined],
      ["sidewalk", 9, 12, undefined],
    ]);
  });

  it("makes one strip of two halves of a kind, and keeps halves of two kinds apart", () => {
    const t = withRow(["sidewalk-half", "sidewalk-half", "lane-backward", "lane-forward", "verge-half", "shoulder-half"]);
    expect(stripsOf(t).map((s) => [s.kind, s.from, s.to])).toEqual([
      ["sidewalk", -6, -3],
      ["lane", -3, 0],
      ["lane", 0, 3],
      ["verge", 3, 4.5],
      ["shoulder", 4.5, 6],
    ]);
    expect(edgeSidewalk(t, -1)).toBe(3);
    // The right edge is a shoulder: no sidewalk there.
    expect(edgeSidewalk(t, 1)).toBe(0);
  });

  it("lays the built-in rows at their class widths", () => {
    expect(stripsOf(builtIn("street")).map((s) => [s.from, s.to])).toEqual([
      [-6, -3],
      [-3, 0],
      [0, 3],
      [3, 6],
    ]);
    // The ramp: half verges, whole shoulders and one lane on the centre line.
    expect(stripsOf(builtIn("highwayRamp")).map((s) => [s.kind, s.from, s.to])).toEqual([
      ["verge", -6, -4.5],
      ["shoulder", -4.5, -1.5],
      ["rampLane", -1.5, 1.5],
      ["shoulder", 1.5, 4.5],
      ["verge", 4.5, 6],
    ]);
  });
});

describe("a road's surfaces", () => {
  it("draws asphalt under lanes, shoulders, parking and sidewalks, concrete for a whole median, grass for a verge", () => {
    const t = withRow(["verge", "sidewalk", "parking", "lane-backward", "median", "lane-forward", "shoulder", "sidewalk"]);
    expect(surfaceBands(t)).toEqual([
      { surface: "verge", from: -12, to: -9 },
      { surface: "asphalt", from: -9, to: 0 },
      { surface: "median", from: 0, to: 3 },
      { surface: "asphalt", from: 3, to: 12 },
    ]);
  });

  it("paints a half median on the asphalt rather than building one", () => {
    const t = withRow(["sidewalk", "lane-backward", "median-half", "shoulder-half", "lane-forward", "sidewalk"]);
    expect(surfaceBands(t)).toEqual([{ surface: "asphalt", from: -7.5, to: 7.5 }]);
  });

  it("keeps a street, an avenue and a one-way one band of asphalt, as they were", () => {
    for (const id of ["street", "avenue", "oneWay"]) expect(surfaceBands(builtIn(id))).toHaveLength(1);
    expect(surfaceBands(builtIn("highway")).map((b) => b.surface)).toEqual(["asphalt", "median", "asphalt"]);
    expect(surfaceBands(builtIn("highwayRamp")).map((b) => b.surface)).toEqual(["verge", "asphalt", "verge"]);
  });
});

describe("a road's paint", () => {
  it("paints a two-way road's centre line, white and dashed on two lanes, double yellow on four", () => {
    expect(slotPaint(builtIn("street"))).toEqual([{ offset: 0, colour: "white", dashed: true, role: "centre" }]);
    const avenue = slotPaint(builtIn("avenue"));
    const o = ROADS.markings.doubleGap / 2 + W;
    expect(avenue.filter((p) => p.role === "centre")).toEqual([
      { offset: -o, colour: "yellow", dashed: false, role: "centre" },
      { offset: o, colour: "yellow", dashed: false, role: "centre" },
    ]);
  });

  it("paints a one-way's lane lines and no centre line, and arrows go on a road whose lanes all run forward", () => {
    const oneWay = builtIn("oneWay");
    expect(slotPaint(oneWay)).toEqual([{ offset: 0, colour: "white", dashed: true, role: "lane" }]);
    expect(allForward(oneWay)).toBe(true);
    expect(allForward(builtIn("street"))).toBe(false);
    // Three lanes one way with a shoulder on the right: two lane lines, and a white edge line on the shoulder.
    const t = withRow(["sidewalk", "lane-forward", "lane-forward", "lane-forward", "shoulder", "sidewalk"]);
    expect(slotPaint(t)).toEqual([
      { offset: -3, colour: "white", dashed: true, role: "lane" },
      { offset: 0, colour: "white", dashed: true, role: "lane" },
      { offset: 3 + W, colour: "white", dashed: false, role: "edge" },
    ]);
    expect(laneCentres(t).map((l) => l.offset)).toEqual([-4.5, -1.5, 1.5]);
  });

  it("paints a divided road's edge lines yellow by the median, on each direction's left, and white by its shoulders", () => {
    const highway = slotPaint(builtIn("highway"));
    const edges = highway.filter((p) => p.role === "edge").sort((a, b) => a.offset - b.offset);
    expect(edges.map((p) => [p.offset, p.colour])).toEqual([
      [-10.5 - W, "white"],
      [-1.5 + W, "yellow"],
      [1.5 - W, "yellow"],
      [10.5 + W, "white"],
    ]);
    // No centre line: the median parts the two directions.
    expect(highway.filter((p) => p.role === "centre")).toEqual([]);
  });

  it("marks a parking lane's edge on the parking lane, and gives a lane by a kerb or a verge no line", () => {
    const t = withRow(["sidewalk", "parking", "lane-backward", "lane-forward", "verge", "sidewalk"]);
    expect(slotPaint(t)).toEqual([
      { offset: -3 - W, colour: "white", dashed: false, role: "edge" },
      { offset: 0, colour: "white", dashed: true, role: "centre" },
    ]);
  });
});

describe("where cars drive", () => {
  it("puts each car in the middle of a lane of its way, nearest the centre line first", () => {
    expect(drivingOffsets(builtIn("street"), true)).toEqual([1.5]);
    expect(drivingOffsets(builtIn("street"), false)).toEqual([1.5]);
    expect(drivingOffsets(builtIn("avenue"), false)).toEqual([1.5, 4.5]);
    expect(drivingOffsets(builtIn("highway"), true)).toEqual([3, 6, 9]);
    expect(drivingOffsets(builtIn("oneWay"), true)).toEqual([-1.5, 1.5]);
    // A row with more lanes one way than the other, and a parking lane: each way keeps to its own lanes.
    const t = withRow(["sidewalk", "parking", "lane-backward", "lane-forward", "lane-forward", "sidewalk"]);
    expect(drivingOffsets(t, true)).toEqual([1.5, 4.5]);
    expect(drivingOffsets(t, false)).toEqual([1.5]);
  });
});
