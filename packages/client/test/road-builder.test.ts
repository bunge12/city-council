// The road builder's draft (M5.6-07): filling, flipping and splitting slots,
// each rule's message, and the figures following the row, all from the sim's
// own functions.
import { describe, expect, it } from "vitest";
import { ROAD_TYPES, deriveRoadType } from "@city-council/sim";
import {
  clear,
  draftOf,
  emptyDraft,
  figuresOf,
  fill,
  flip,
  join,
  junctionRule,
  kindProblem,
  pickClass,
  problemsOf,
  rowOf,
  sectionOf,
  sectionOfRow,
  spellingsOf,
  split,
  splitProblem,
  zoningText,
  type BuilderDraft,
  type BuilderKind,
} from "../src/ui/road-builder";

/** `value`, which the test expects to be there. */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

/** A draft of `classId` filled left to right with `kinds`. */
function filled(classId: string, kinds: BuilderKind[]): BuilderDraft {
  let d = emptyDraft(classId);
  kinds.forEach((k, i) => (d = fill(d, i, k)));
  return d;
}

/** The exit test's type: sidewalk, parking, lane, lane, parking, sidewalk on 18 m. */
const EXIT: BuilderKind[] = ["sidewalk", "parking", "lane", "lane", "parking", "sidewalk"];

describe("filling a row", () => {
  it("starts empty, one cell a slot of the class, and says how much is left", () => {
    const d = emptyDraft("small");
    expect(d.cells).toHaveLength(4);
    expect(rowOf(d)).toBeNull();
    expect(problemsOf(d)).toEqual(["Fill the class: 4 slots still empty", "A road needs at least one lane"]);
    expect(figuresOf(d)).toBeNull();
  });

  it("fills the exit test's row, lanes keeping right, and works out its figures with the sim", () => {
    const d = filled("medium", EXIT);
    expect(problemsOf(d)).toEqual([]);
    expect(spellingsOf(d)).toEqual(["sidewalk", "parking", "lane-backward", "lane-forward", "parking", "sidewalk"]);
    const n = figuresOf(d);
    expect(n).toEqual(deriveRoadType("medium", rowOf(d) ?? []));
    expect(n).toMatchObject({ width: 18, lanes: 2, lanesForward: 1, lanesBackward: 1, oneWay: false, zoneLeft: true, zoneRight: true, kind: "road" });
    expect(zoningText(must(n))).toBe("Both sides");
    expect(junctionRule(must(n))).toBe("Signals where it meets another road");
  });

  it("follows the row: a shoulder for the right sidewalk zones the left side only, and the price moves", () => {
    const d = filled("medium", EXIT);
    const before = must(figuresOf(d));
    const after = must(figuresOf(fill(d, 5, "shoulder")));
    expect(zoningText(after)).toBe("The left side only");
    // Parking for a lane: a lane more, and the price moves.
    const three = must(figuresOf(fill(d, 4, "lane")));
    expect(three.lanes).toBe(before.lanes + 1);
    expect(three.buildCostPerMetre).not.toBe(before.buildCostPerMetre);
  });

  it("a street's row is a street's figures, and a small two-lane road yields", () => {
    const d = filled("small", ["sidewalk", "lane", "lane", "sidewalk"]);
    const street = must(ROAD_TYPES.find((t) => t.id === "street"));
    const n = must(figuresOf(d));
    expect(n.slots).toEqual(street.slots);
    expect(n.buildCostPerMetre).toBe(street.buildCostPerMetre);
    expect(junctionRule(n)).toBe("Yields at junctions, stop-free where every road yields");
  });

  it("keeps the slots from the left when the class changes", () => {
    const d = pickClass(filled("medium", EXIT), "small");
    expect(d.cells).toHaveLength(4);
    expect(spellingsOf(d)).toEqual(["sidewalk", "parking", "lane-backward", "lane-forward"]);
    expect(pickClass(d, "large").cells.slice(4).every((c) => c.kind === null && !c.half)).toBe(true);
  });

  it("clears a slot", () => {
    const d = clear(filled("small", ["sidewalk", "lane", "lane", "sidewalk"]), 0);
    expect(d.cells[0]).toEqual({ kind: null, half: false, direction: null });
  });
});

describe("a lane's first direction", () => {
  it("runs forward when the lane sits in the middle, so a one-lane road between half slots is a one-way the sim takes", () => {
    let d = draftOf("small", [
      { kind: "sidewalk", half: false },
      { kind: "sidewalk", half: true },
      { kind: "verge", half: false },
      { kind: "sidewalk", half: true },
      { kind: "sidewalk", half: false },
    ]);
    d = fill(d, 2, "lane");
    expect(d.cells[2]?.direction).toBe("forward");
    expect(problemsOf(d)).toEqual([]);
  });
});

describe("a row copied from a highway before highways open", () => {
  it("cannot be saved, and says why", () => {
    const highway = must(ROAD_TYPES.find((t) => t.kind === "highway"));
    const d = draftOf(highway.class, highway.slots);
    expect(problemsOf(d)).toEqual([]);
    expect(problemsOf(d, "Highways are locked until the Town milestone")).toEqual(["Highways are locked until the Town milestone"]);
  });
});

describe("flipping a lane", () => {
  it("turns a lane round and leaves anything else alone", () => {
    const d = filled("small", ["sidewalk", "lane", "lane", "sidewalk"]);
    const one = flip(d, 1);
    expect(spellingsOf(one)).toEqual(["sidewalk", "lane-forward", "lane-forward", "sidewalk"]);
    expect(figuresOf(one)).toMatchObject({ oneWay: true, lanes: 2 });
    expect(flip(d, 0)).toBe(d);
  });
});

describe("splitting a slot", () => {
  it("splits a sidewalk, shoulder, median or verge, or an empty slot, into two halves, and joins them back", () => {
    const d = filled("small", ["sidewalk", "lane", "lane", "sidewalk"]);
    const s = split(d, 0);
    expect(s.cells.slice(0, 2)).toEqual([
      { kind: "sidewalk", half: true, direction: null },
      { kind: "sidewalk", half: true, direction: null },
    ]);
    const mixed = fill(s, 0, "verge");
    expect(spellingsOf(mixed)).toEqual(["verge-half", "sidewalk-half", "lane-backward", "lane-forward", "sidewalk"]);
    expect(join(s, 0).cells[0]).toEqual({ kind: "sidewalk", half: false, direction: null });
    expect(join(s, 1).cells).toEqual(d.cells);
    // Four halves: the second joins with the first, not the third, so the whole slot sits on a slot line.
    const four = split(split(emptyDraft(), 0), 2);
    expect(join(four, 1).cells.map((c) => c.half)).toEqual([false, true, true, false, false]);
    expect(join(mixed, 0).cells[0]).toEqual({ kind: null, half: false, direction: null });
    expect(split(emptyDraft(), 0).cells.slice(0, 2)).toEqual([
      { kind: null, half: true, direction: null },
      { kind: null, half: true, direction: null },
    ]);
  });

  it("refuses to split a lane or parking, and puts no lane in a half", () => {
    const d = filled("small", ["parking", "lane", "lane", "sidewalk"]);
    expect(splitProblem(d, 0)).toBe("A parking is always a whole slot");
    expect(splitProblem(d, 1)).toBe("A lane is always a whole slot");
    expect(split(d, 1)).toBe(d);
    const s = split(d, 3);
    expect(fill(s, 3, "lane")).toBe(s);
    expect(fill(s, 3, "parking")).toBe(s);
  });

  it("counts an empty half in what is left to fill", () => {
    const d = filled("small", ["sidewalk", "lane", "lane", "sidewalk"]);
    const halves = split(clear(d, 0), 0);
    expect(problemsOf(halves)[0]).toBe("Fill the class: 1 slot still empty");
    expect(problemsOf(fill(halves, 0, "verge"))[0]).toBe("Fill the class: a half slot still empty");
    expect(problemsOf(fill(fill(halves, 0, "verge"), 1, "sidewalk"))).toEqual([]);
  });

  it("holds a half that is not beside another, as the 3-lane one-way's row has, with its lanes half a slot in", () => {
    const t = must(ROAD_TYPES.find((r) => r.id === "oneWay3"));
    const d = draftOf(t.class, t.slots);
    expect(rowOf(d)).toEqual(t.slots);
    expect(sectionOf(d).map((p) => p.at)).toEqual([0, 1, 3, 5, 7]);
    // Each edge half has no half beside it to join.
    expect(join(d, 0)).toBe(d);
  });

  it("cuts a row to a narrower class, leaving an empty half where a whole slot would not fit", () => {
    const lane = { kind: "lane", half: false, direction: "forward" } as const;
    const edge = { kind: "sidewalk", half: true } as const;
    const d = pickClass(draftOf("medium", [edge, lane, lane, lane, lane, lane, edge]), "small");
    expect(d.cells.map((c) => [c.kind, c.half])).toEqual([
      ["sidewalk", true],
      ["lane", false],
      ["lane", false],
      ["lane", false],
      [null, true],
    ]);
  });
});

describe("each rule's message", () => {
  it("a road needs a lane", () => {
    expect(problemsOf(filled("small", ["sidewalk", "verge", "verge", "sidewalk"]))).toEqual(["A road needs at least one lane"]);
  });

  it("a direction's lanes sit together", () => {
    const d = filled("medium", ["sidewalk", "lane", "lane", "median", "lane", "sidewalk"]);
    // Lanes at 1 and 2 run backward and the one at 4 forward: move the forward lane between them.
    const apart = flip(flip(d, 2), 4);
    expect(problemsOf(apart)).toContain("The backward lanes must sit together");
  });

  it("traffic keeps right", () => {
    const d = flip(flip(filled("small", ["sidewalk", "lane", "lane", "sidewalk"]), 1), 2);
    expect(problemsOf(d)).toEqual(["Traffic keeps right: the backward lanes go left of the forward ones"]);
  });

  it("a one-way's lanes run forward", () => {
    const d = flip(filled("small", ["sidewalk", "lane", "lane", "sidewalk"]), 2);
    expect(problemsOf(d)).toEqual(["A one-way's lanes run forward, the way the road is drawn"]);
  });

  it("lanes of one kind: the first lane sets the kind, and the others are refused with the reason", () => {
    const d = filled("medium", ["shoulder", "highwayLane", "highwayLane", "highwayLane", "highwayLane", "shoulder"]);
    expect(kindProblem(d, "lane")).toBe("This road's lanes are highway lanes: every lane of a road is of one kind");
    expect(fill(d, 0, "lane")).toBe(d);
    // Refilling the only lane changes the kind freely.
    const one = filled("small", ["shoulder", "highwayLane", "shoulder", "shoulder"]);
    expect(kindProblem(one, "lane", true, 1)).toBeNull();
  });

  it("a highway ramp lane is the small class only, and highway lanes wait for highways", () => {
    expect(kindProblem(emptyDraft("medium"), "rampLane")).toBe("A highway ramp comes in the small class only");
    expect(kindProblem(emptyDraft("small"), "rampLane")).toBeNull();
    expect(kindProblem(emptyDraft("small"), "highwayLane", "Highways are locked until the Town milestone")).toBe("Highways are locked until the Town milestone");
    expect(kindProblem(emptyDraft("small"), "lane", "Highways are locked until the Town milestone")).toBeNull();
    expect(kindProblem(emptyDraft("small"), "sidewalk")).toBeNull();
  });
});

describe("bus lanes and bike lanes (M6-02)", () => {
  it("fills a road with each, a bus lane running the way of the lanes beside it", () => {
    const bus = filled("medium", ["sidewalk", "busLane", "lane", "lane", "busLane", "sidewalk"]);
    expect(problemsOf(bus)).toEqual([]);
    expect(spellingsOf(bus)).toEqual(["sidewalk", "busLane-backward", "lane-backward", "lane-forward", "busLane-forward", "sidewalk"]);
    expect(figuresOf(bus)).toMatchObject({ lanes: 2, busLaneForward: true, busLaneBackward: true });
    const bike = filled("medium", ["sidewalk", "bikeLane", "lane", "lane", "bikeLane", "sidewalk"]);
    expect(problemsOf(bike)).toEqual([]);
    expect(figuresOf(bike)).toMatchObject({ lanes: 2, bikeLaneForward: "protected", bikeLaneBackward: "protected" });
    // On a one-way whose lanes lie left of the middle, a bus lane beside them runs their way.
    let oneWay = filled("large", ["sidewalk", "lane"]);
    oneWay = fill(flip(oneWay, 1), 2, "busLane");
    expect(oneWay.cells[2]).toMatchObject({ kind: "busLane", direction: "forward" });
  });

  it("a bike lane comes as a half, and a bus lane does not", () => {
    let d = split(filled("small", ["sidewalk", "lane", "lane", "sidewalk"]), 3);
    d = fill(d, 3, "bikeLane");
    expect(spellingsOf(d)).toEqual(["sidewalk", "lane-backward", "lane-forward", "bikeLane-half", "sidewalk-half"]);
    expect(problemsOf(d)).toEqual([]);
    expect(figuresOf(d)).toMatchObject({ bikeLaneForward: "painted", bikeLaneBackward: "none" });
    expect(fill(d, 3, "busLane")).toBe(d);
    const whole = filled("medium", ["sidewalk", "busLane", "lane", "lane", "bikeLane", "sidewalk"]);
    expect(splitProblem(whole, 1)).toBe("A bus lane is always a whole slot");
    expect(spellingsOf(split(whole, 4))?.slice(4)).toEqual(["bikeLane-half", "bikeLane-half", "sidewalk"]);
  });

  it("each is refused in a slot with the sim's reason, for its own fault and no other lane's", () => {
    const highway = filled("medium", ["shoulder", "highwayLane", "highwayLane", "highwayLane", "highwayLane", "shoulder"]);
    expect(kindProblem(highway, "busLane", true, 0)).toBe("A bus lane goes on a road only, not on a highway, a ramp or a roundabout");
    expect(kindProblem(highway, "bikeLane", true, 0)).toBe("A bike lane goes on a road only, not on a highway, a ramp or a roundabout");
    const avenue = filled("medium", ["sidewalk", "lane", "lane", "lane", "lane", "sidewalk"]);
    expect(kindProblem(avenue, "bikeLane", true, 2)).toBe("A bike lane goes between the lanes and the sidewalk");
    expect(fill(avenue, 2, "bikeLane")).toBe(avenue);
    expect(kindProblem(avenue, "bikeLane", true, 1)).toBeNull();
    // A one-way has no lane for a bus against its traffic.
    const oneWay = flip(filled("small", ["sidewalk", "lane", "lane", "sidewalk"]), 1);
    expect(kindProblem(oneWay, "busLane", true, 0)).toBe("A backward bus lane needs a backward lane beside it");
    expect(kindProblem(oneWay, "busLane", true, 3)).toBeNull();
    // A bus lane turned round breaks a rule, which is not said of the one on the other side.
    const turned = flip(filled("medium", ["sidewalk", "busLane", "lane", "lane", "sidewalk", "sidewalk"]), 1);
    expect(problemsOf(turned)).not.toEqual([]);
    expect(kindProblem(turned, "busLane", true, 4)).toBeNull();
    // Before there is a lane, or with no slot in mind, nothing is broken yet.
    expect(kindProblem(emptyDraft("medium"), "busLane", true, 1)).toBeNull();
    expect(kindProblem(avenue, "busLane")).toBeNull();
  });
});

describe("copying a type", () => {
  it("fills the draft from each built-in row", () => {
    for (const t of ROAD_TYPES) {
      const d = draftOf(t.class, t.slots);
      expect(rowOf(d)).toEqual(t.slots);
      expect(d.classId).toBe(t.class);
    }
  });

  it("draws a section to scale, in order, with halves half as wide", () => {
    const d = split(filled("small", ["sidewalk", "lane", "lane", "sidewalk"]), 3);
    expect(sectionOf(d).map((p) => [p.at, p.span, p.kind, p.direction])).toEqual([
      [0, 2, "sidewalk", null],
      [2, 2, "lane", "backward"],
      [4, 2, "lane", "forward"],
      [6, 1, "sidewalk", null],
      [7, 1, "sidewalk", null],
    ]);
    const street = must(ROAD_TYPES.find((t) => t.id === "street"));
    expect(sectionOfRow(street.class, street.slots).reduce((n, p) => n + p.span, 0)).toBe(8);
  });
});
