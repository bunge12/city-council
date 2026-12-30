import { describe, expect, it } from "vitest";
import { ROAD_TYPES, ROAD_WIDTH_CLASSES, deriveRoadType, type RoadType, type Slot } from "@city-council/sim";
import { TOOL_ROAD_TYPES } from "../src/tools/road-tool";
import { ROAD_SIZES, builtInType, roadPicture, roadPrice, roadSpec, sizeLabel, sizeOf, typesOf } from "../src/ui/road-cards";

function type(id: string): RoadType {
  const t = builtInType(id);
  if (!t) throw new Error(`no ${id} in the balance data`);
  return t;
}

/** A custom type as the sim works one out from its row, numbered `n`. */
function custom(n: number, name: string, classId: string, slots: readonly Slot[]): RoadType {
  return { id: `custom:${n}`, name, index: 63 + n, ...deriveRoadType(classId, [...slots]) };
}

const lane = (direction: "forward" | "backward"): Slot => ({ kind: "lane", half: false, direction });
const edge = (kind: "sidewalk" | "parking" | "median" | "verge" | "shoulder", half = false): Slot => ({ kind, half }) as Slot;

/** A picture's slots, as the card's `data-slots` spells them. */
function spelled(t: Pick<RoadType, "class" | "slots">): string[] {
  return roadPicture(t).stripes.map((p) => p.kind + (p.width < ROAD_WIDTH_CLASSES.slotWidth ? "-half" : "") + (p.direction ? `-${p.direction}` : ""));
}

describe("the road tray's cards (#669)", () => {
  it("has one tab a width class, narrowest first", () => {
    expect(ROAD_SIZES).toEqual(ROAD_WIDTH_CLASSES.classes.map((c) => c.id));
    expect(ROAD_SIZES.map(sizeLabel)).toEqual(["Small", "Medium", "Large"]);
  });

  it("puts every type the tool draws under the tab of its own width class, in the tool's order (M5.6-08)", () => {
    const listed = ROAD_SIZES.flatMap((size) => typesOf(size));
    expect([...listed].sort()).toEqual([...TOOL_ROAD_TYPES].sort());
    for (const size of ROAD_SIZES) for (const id of typesOf(size)) expect(type(id).class).toBe(size);
    for (const id of TOOL_ROAD_TYPES) expect(sizeOf(id)).toBe(type(id).class);
    // The large avenue is 24 m, so it sits with the highway, not beside the 18 m avenue.
    expect(sizeOf("avenue")).toBe("medium");
    expect(sizeOf("largeAvenue")).toBe("large");
    // The roundabout rings have no tab of their own: each sits under its width.
    for (const id of ["roundabout1", "roundabout2", "roundabout3"]) expect(typesOf(type(id).class)).toContain(id);
    expect(roadSpec(type("roundabout2"))).toBe("2 lanes one way · 30 km/h");
    // The three types with bus and bike lanes sit beside the road they are a kind of (M6-02).
    expect(typesOf("small")).toContain("streetBike");
    expect(typesOf("medium")).toEqual(["avenue", "avenueBus", "avenueBike"]);
    expect(sizeOf("nothing")).toBeUndefined();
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

  it("files the city's own types under their width class, after the built-in ones, in the order they were made (M5.6-08)", () => {
    const narrow = custom(3, "Narrow", "small", [edge("sidewalk"), lane("backward"), lane("forward"), edge("sidewalk")]);
    const all = [parked, narrow, verged];
    const medium = typesOf("medium", all);
    expect(medium.slice(-2)).toEqual(["custom:1", "custom:2"]);
    expect(medium.slice(0, -2)).toEqual(typesOf("medium"));
    expect(typesOf("small", all).at(-1)).toBe("custom:3");
    expect(typesOf("large", all)).toEqual(typesOf("large"));
    expect(sizeOf("custom:1", all)).toBe("medium");
    expect(sizeOf("custom:3", all)).toBe("small");
    // 32 types of the city's own all land in a tab.
    const many = Array.from({ length: 32 }, (_, i) => custom(10 + i, `Type ${i}`, ROAD_SIZES[i % 3] ?? "small", i % 3 === 0 ? narrow.slots : i % 3 === 1 ? parked.slots : type("largeAvenue").slots));
    expect(ROAD_SIZES.flatMap((size) => typesOf(size, many)).filter((id) => id.startsWith("custom:")).length).toBe(32);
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

    // A bus lane has its direction and a bike lane its half, and neither has a car lane's line beside it (M6-02).
    expect(spelled(type("avenueBus"))).toEqual(["sidewalk", "busLane-backward", "lane-backward", "lane-forward", "busLane-forward", "sidewalk"]);
    expect(spelled(type("streetBike"))).toEqual(["sidewalk-half", "bikeLane-half", "lane-backward", "lane-forward", "bikeLane-half", "sidewalk-half"]);
    for (const id of ["avenueBus", "avenueBike", "streetBike"]) expect(roadPicture(type(id)).lines.map((l) => l.kind), id).toEqual(["centre"]);

    // Two types that differ by one slot draw differently.
    expect(spelled(parked)).not.toEqual(spelled(verged));
  });
});
