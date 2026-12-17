import { describe, expect, it } from "vitest";
import { ROAD_TYPES, ROAD_WIDTH_CLASSES, deriveRoadType, type RoadType, type Slot } from "@city-council/sim";
import { TOOL_ROAD_TYPES } from "../src/tools/road-tool";
import { ROAD_SIZES, builtInType, roadPicture, roadPrice, roadSpec, sizeOf, sizesShown, typesOf } from "../src/ui/road-cards";

const BUILT_IN = ROAD_SIZES.filter((size) => size !== "custom");

function type(id: string): RoadType {
  const t = builtInType(id);
  if (!t) throw new Error(`no ${id} in the balance data`);
  return t;
}

/** A custom type as the sim works one out from its row, numbered `n`. */
function custom(n: number, name: string, classId: string, slots: Slot[]): RoadType {
  return { id: `custom:${n}`, name, index: 63 + n, ...deriveRoadType(classId, slots) };
}

const lane = (direction: "forward" | "backward"): Slot => ({ kind: "lane", half: false, direction });
const edge = (kind: "sidewalk" | "parking" | "median" | "verge" | "shoulder", half = false): Slot => ({ kind, half }) as Slot;

/** A picture's slots, as the card's `data-slots` spells them. */
function spelled(t: Pick<RoadType, "class" | "slots">): string[] {
  return roadPicture(t).stripes.map((p) => p.kind + (p.width < ROAD_WIDTH_CLASSES.slotWidth ? "-half" : "") + (p.direction ? `-${p.direction}` : ""));
}

describe("the road tray's cards (#669)", () => {
  it("puts every type the tool draws under exactly one size tab, in the tool's order", () => {
    const listed = BUILT_IN.flatMap((size) => typesOf(size));
    expect([...listed].sort()).toEqual([...TOOL_ROAD_TYPES].sort());
    for (const size of BUILT_IN) expect(typesOf(size).length).toBeGreaterThan(0);
    expect(typesOf("small")).toEqual(["street", "oneWay", "oneWay3"]);
    expect(typesOf("medium")).toEqual(["avenue", "largeAvenue"]);
    expect(typesOf("large")).toEqual(["highway", "highwayOneWay", "highwayRamp"]);
    // A roundabout's rings have a tab of their own (M5.6-11).
    expect(typesOf("ring")).toEqual(["roundabout1", "roundabout2", "roundabout3"]);
    expect(roadSpec(type("roundabout2"))).toBe("2 lanes one way · 30 km/h");
    for (const size of BUILT_IN) expect(typesOf(size).length).toBeLessThanOrEqual(3);
    expect(sizeOf("avenue")).toBe("medium");
    expect(sizeOf("highwayRamp")).toBe("large");
  });

  it("says a type's lanes, speed and price per metre from the balance data", () => {
    const street = type("street");
    const ramp = type("highwayRamp");
    expect(roadSpec(street)).toBe(`${street.lanes} lanes · ${street.speedKmh} km/h`);
    expect(roadSpec(ramp)).toBe(`1 lane one way · ${ramp.speedKmh} km/h`);
    expect(roadPrice(street)).toBe(`$${Math.round(street.buildCostPerMetre).toLocaleString("en-US")}/m`);
    expect(roadSpec(undefined)).toBe("");
  });
});

describe("the city's own types in the picker (M5.6-07)", () => {
  const parked = custom(1, "Parked street", "medium", [edge("sidewalk"), edge("parking"), lane("backward"), lane("forward"), edge("parking"), edge("sidewalk")]);
  const verged = custom(2, "Verged street", "medium", [edge("sidewalk"), edge("verge"), lane("backward"), lane("forward"), edge("parking"), edge("sidewalk")]);

  it("shows a Custom tab once the city has a type of its own, holding them in the order they were made", () => {
    expect(sizesShown([])).toEqual(["small", "medium", "large", "ring"]);
    expect(sizesShown([parked, verged])).toEqual(["small", "medium", "large", "ring", "custom"]);
    expect(typesOf("custom", [parked, verged])).toEqual(["custom:1", "custom:2"]);
    expect(typesOf("custom")).toEqual([]);
    expect(sizeOf("custom:1")).toBe("custom");
  });

  it("says a custom type's lanes and price as a built-in one's, and a two-way road's lanes each way when they differ", () => {
    expect(roadSpec(parked)).toBe(`2 lanes · ${parked.speedKmh} km/h`);
    expect(roadPrice(parked)).toBe(`$${Math.round(parked.buildCostPerMetre).toLocaleString("en-US")}/m`);
    // Parking costs more than a verge a metre, so the two say different prices.
    expect(roadPrice(parked)).not.toBe(roadPrice(verged));
    const lopsided = custom(3, "Lopsided", "medium", [edge("sidewalk"), lane("backward"), lane("forward"), lane("forward"), edge("parking"), edge("sidewalk")]);
    expect(roadSpec(lopsided)).toBe(`3 lanes, 2 + 1 · ${lopsided.speedKmh} km/h`);
  });

  it("draws every built-in type's row in order, to scale, filling its class", () => {
    const frame = Math.max(...ROAD_WIDTH_CLASSES.classes.map((c) => c.slots)) * ROAD_WIDTH_CLASSES.slotWidth;
    for (const t of ROAD_TYPES) {
      const shape = roadPicture(t);
      expect(shape.frame, t.id).toBe(frame);
      expect(shape.width, t.id).toBe(t.width);
      // One stripe a slot, in the row's order, side by side across the type's width, centred.
      expect(spelled(t), t.id).toEqual(t.slots.map((s) => s.kind + (s.half ? "-half" : "") + ("direction" in s ? `-${s.direction}` : "")));
      let x = (frame - t.width) / 2;
      for (const [i, p] of shape.stripes.entries()) {
        expect(p.x, `${t.id} slot ${i}`).toBeCloseTo(x, 9);
        expect(p.width, `${t.id} slot ${i}`).toBe(t.slots[i]?.half ? ROAD_WIDTH_CLASSES.slotWidth / 2 : ROAD_WIDTH_CLASSES.slotWidth);
        x += p.width;
      }
      expect(x, t.id).toBeCloseTo((frame + t.width) / 2, 9);
    }
    // A wider class draws wider.
    expect(roadPicture(type("street")).width).toBeLessThan(roadPicture(type("avenue")).width);
    expect(roadPicture(type("avenue")).width).toBeLessThan(roadPicture(type("highway")).width);
  });

  it("draws parking, a median, halves and a one-way as their slots, with lines only between lanes", () => {
    expect(spelled(parked)).toEqual(["sidewalk", "parking", "lane-backward", "lane-forward", "parking", "sidewalk"]);
    // Two ways meet at a centre line.
    expect(roadPicture(parked).lines).toEqual([{ x: roadPicture(parked).stripes[3]?.x, kind: "centre" }]);

    const median = custom(4, "Boulevard", "large", [edge("sidewalk"), lane("backward"), lane("backward"), edge("median"), lane("forward"), lane("forward"), edge("verge"), edge("sidewalk")]);
    expect(spelled(median)).toEqual(["sidewalk", "lane-backward", "lane-backward", "median", "lane-forward", "lane-forward", "verge", "sidewalk"]);
    // A median between the two ways leaves no centre line, only a lane line each side.
    expect(roadPicture(median).lines.map((l) => l.kind)).toEqual(["lane", "lane"]);

    const halves = custom(5, "Halves", "small", [edge("sidewalk", true), edge("verge", true), lane("backward"), lane("forward"), edge("verge", true), edge("sidewalk", true)]);
    expect(spelled(halves)).toEqual(["sidewalk-half", "verge-half", "lane-backward", "lane-forward", "verge-half", "sidewalk-half"]);
    expect(roadPicture(halves).stripes.map((p) => p.width)).toEqual([1.5, 1.5, 3, 3, 1.5, 1.5]);

    const oneWay = custom(6, "One way", "small", [edge("sidewalk"), lane("forward"), lane("forward"), edge("sidewalk")]);
    expect(spelled(oneWay)).toEqual(["sidewalk", "lane-forward", "lane-forward", "sidewalk"]);
    expect(roadPicture(oneWay).lines.map((l) => l.kind)).toEqual(["lane"]);

    // Two types that differ by one slot draw differently.
    expect(spelled(parked)).not.toEqual(spelled(verged));
  });
});
