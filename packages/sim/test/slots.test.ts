// M5.6-01: width classes and rows of slots.

import { describe, expect, it } from "vitest";
import { checkRoadBalance, classSlots, classWidth, ROAD_BALANCE, ROAD_TYPES, ROAD_WIDTH_CLASSES } from "../src/roads/balance";
import { checkSlotRow, parseSlot, slotRowLanes, slotSpelling, type Slot } from "../src/roads/slots";

/** A row from its spellings, failing the test on one that names no slot. */
function row(...spellings: string[]): Slot[] {
  return spellings.map((spelling) => {
    const slot = parseSlot(spelling);
    if (slot === undefined) throw new Error(`no slot ${spelling}`);
    return slot;
  });
}

/** Which lane kind each built-in type's lanes must be. */
const LANE_KIND_OF: Record<string, string> = { highway: "highwayLane", highwayRamp: "rampLane", highwayOneWay: "highwayLane", roundabout1: "ringLane", roundabout2: "ringLane", roundabout3: "ringLane" };

describe("width classes", () => {
  it("are small 12 m with 4 slots, medium 18 m with 6 and large 24 m with 8", () => {
    expect(ROAD_WIDTH_CLASSES.slotWidth).toBe(3);
    expect([classSlots("small"), classSlots("medium"), classSlots("large")]).toEqual([4, 6, 8]);
    expect([classWidth("small"), classWidth("medium"), classWidth("large")]).toEqual([12, 18, 24]);
    expect(() => classWidth("huge")).toThrow(/no width class/);
  });

  it("put each built-in type in the class the PRD gives it", () => {
    const classOf = Object.fromEntries(ROAD_TYPES.map((t) => [t.id, t.class]));
    expect(classOf).toEqual({ street: "small", avenue: "medium", oneWay: "small", highway: "large", highwayRamp: "small", largeAvenue: "large", oneWay3: "small", highwayOneWay: "small", roundabout1: "small", roundabout2: "small", roundabout3: "small", streetBike: "small", avenueBus: "medium", avenueBike: "medium" });
  });
});

describe("parseSlot", () => {
  it("reads whole slots, halves and lanes with a direction, and spells them back", () => {
    for (const spelling of ["sidewalk", "verge-half", "parking", "lane-forward", "highwayLane-backward", "rampLane-forward", "median-half"]) {
      const slot = parseSlot(spelling);
      expect(slot, spelling).toBeDefined();
      expect(slotSpelling(slot as Slot)).toBe(spelling);
    }
  });

  it("names no slot for a half lane or parking lane, a lane with no direction, or an unknown kind", () => {
    for (const spelling of ["lane-half", "parking-half", "lane", "highwayLane-left", "sidewalk-forward", "tramTrack", "", "sidewalk-half-half"]) {
      expect(parseSlot(spelling), spelling).toBeUndefined();
    }
  });
});

describe("checkSlotRow", () => {
  it("passes every built-in row", () => {
    for (const type of ROAD_TYPES) expect(checkSlotRow(type.slots, classSlots(type.class)), type.id).toEqual([]);
  });

  it("holds each built-in row to the type's lanes, oneWay and lane kind", () => {
    for (const type of ROAD_TYPES) {
      const lanes = slotRowLanes(type.slots);
      expect(lanes, type.id).toEqual({ lanes: type.lanes, oneWay: type.oneWay, laneKind: LANE_KIND_OF[type.id] ?? "lane" });
    }
  });

  it("lets halves sit apart: the highway and the ramp have one at each end", () => {
    const highway = ROAD_TYPES.find((t) => t.id === "highway");
    const ramp = ROAD_TYPES.find((t) => t.id === "highwayRamp");
    expect(highway?.slots[0]?.half).toBe(true);
    expect(highway?.slots.at(-1)?.half).toBe(true);
    expect(ramp?.slots[0]?.half).toBe(true);
    expect(ramp?.slots.at(-1)?.half).toBe(true);
  });

  it("refuses a row with no lane", () => {
    expect(checkSlotRow(row("sidewalk", "verge", "parking", "sidewalk"), 4)).toEqual(["a road needs at least one lane"]);
  });

  it("refuses lanes of two kinds", () => {
    expect(checkSlotRow(row("sidewalk", "lane-backward", "highwayLane-forward", "sidewalk"), 4)).toEqual(["every lane of a road must be of one kind"]);
  });

  it("refuses a direction's lanes apart", () => {
    expect(checkSlotRow(row("lane-forward", "median", "lane-forward", "sidewalk"), 4)).toEqual(["the forward lanes must sit together"]);
    expect(checkSlotRow(row("lane-backward", "parking", "lane-backward", "lane-forward"), 4)).toEqual(["the backward lanes must sit together"]);
  });

  it("refuses traffic that keeps left", () => {
    expect(checkSlotRow(row("sidewalk", "lane-forward", "lane-backward", "sidewalk"), 4)).toEqual([
      "traffic keeps right: the backward lanes go left of the forward ones",
    ]);
  });

  it("refuses a row that does not fill its class, too short or too long", () => {
    expect(checkSlotRow(row("sidewalk", "lane-backward", "lane-forward"), 4)).toEqual(["the row fills 3 slots, and its class holds 4"]);
    expect(checkSlotRow(row("sidewalk", "lane-backward", "lane-forward", "sidewalk", "verge"), 4)).toEqual(["the row fills 5 slots, and its class holds 4"]);
  });

  it("refuses an odd number of halves, which cannot fill a class", () => {
    expect(checkSlotRow(row("sidewalk-half", "lane-backward", "lane-forward", "sidewalk"), 4)).toEqual(["the row fills 3 and a half slots, and its class holds 4"]);
  });

  it("passes a one-way of a single lane, and a median between two directions", () => {
    expect(checkSlotRow(row("shoulder", "lane-forward", "shoulder", "verge"), 4)).toEqual([]);
    expect(checkSlotRow(row("lane-backward", "median-half", "median-half", "lane-forward", "shoulder"), 4)).toEqual([]);
  });
});

describe("the balance check", () => {
  /** A copy of the road balance to break. */
  function copy(): Record<string, unknown> & { types: Record<string, unknown>[]; widthClasses: Record<string, unknown> } {
    return structuredClone(ROAD_BALANCE) as never;
  }

  it("passes the balance file", () => {
    expect(checkRoadBalance(ROAD_BALANCE)).toEqual([]);
  });

  it("refuses a type with no class, an unknown class, or a slot it cannot read", () => {
    const data = copy();
    delete data.types[0]?.["class"];
    (data.types[1] as Record<string, unknown>)["class"] = "huge";
    (data.types[2] as Record<string, unknown>)["slots"] = ["sidewalk", "lane-forward", "lane-sideways", "sidewalk"];
    expect(checkRoadBalance(data)).toEqual([
      "types[0].class must name one of widthClasses.classes",
      "types[1].class must name one of widthClasses.classes",
      'types[2].slots[2] names no slot: "lane-sideways"',
    ]);
  });

  it("refuses a built-in row that breaks a rule, naming the type", () => {
    const data = copy();
    (data.types[0] as Record<string, unknown>)["slots"] = ["sidewalk", "lane-forward", "lane-backward", "sidewalk"];
    expect(checkRoadBalance(data)).toEqual(["types[0].slots: traffic keeps right: the backward lanes go left of the forward ones"]);
  });

  it("refuses a missing or broken class list", () => {
    const none = copy();
    delete (none as Record<string, unknown>)["widthClasses"];
    expect(checkRoadBalance(none)).toContain("widthClasses is missing");
    const twice = copy();
    twice.widthClasses["classes"] = [
      { id: "small", slots: 4 },
      { id: "small", slots: 5 },
      { id: "medium", slots: 0 },
    ];
    expect(checkRoadBalance(twice)).toEqual(expect.arrayContaining(['widthClasses.classes[1].id "small" appears twice', "widthClasses.classes[2].slots must be a whole number of at least 1"]));
  });
});
