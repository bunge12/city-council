import { describe, expect, it } from "vitest";
import { ROAD_TYPES } from "@city-council/sim";
import { TOOL_ROAD_TYPES } from "../src/tools/road-tool";
import { ROAD_SIZES, roadPrice, roadSpec, sizeOf, typesOf } from "../src/ui/road-cards";

describe("the road tray's cards (#669)", () => {
  it("puts every type the tool draws under exactly one size tab, in the tool's order", () => {
    const listed = ROAD_SIZES.flatMap((size) => typesOf(size));
    expect([...listed].sort()).toEqual([...TOOL_ROAD_TYPES].sort());
    for (const size of ROAD_SIZES) expect(typesOf(size).length).toBeGreaterThan(0);
    expect(typesOf("small")).toEqual(["street", "oneWay", "oneWay3"]);
    expect(typesOf("medium")).toEqual(["avenue", "largeAvenue"]);
    expect(typesOf("large")).toEqual(["highway", "highwayOneWay", "highwayRamp"]);
    // A roundabout's rings have a tab of their own (M5.6-11).
    expect(typesOf("ring")).toEqual(["roundabout1", "roundabout2", "roundabout3"]);
    expect(roadSpec("roundabout2")).toBe("2 lanes one way · 30 km/h");
    for (const size of ROAD_SIZES) expect(typesOf(size).length).toBeLessThanOrEqual(3);
    expect(sizeOf("avenue")).toBe("medium");
    expect(sizeOf("highwayRamp")).toBe("large");
  });

  it("says a type's lanes, speed and price per metre from the balance data", () => {
    const street = ROAD_TYPES.find((t) => t.id === "street");
    const ramp = ROAD_TYPES.find((t) => t.id === "highwayRamp");
    if (!street || !ramp) throw new Error("no street or ramp in the balance data");
    expect(roadSpec("street")).toBe(`${street.lanes} lanes · ${street.speedKmh} km/h`);
    expect(roadSpec("highwayRamp")).toBe(`1 lane one way · ${ramp.speedKmh} km/h`);
    expect(roadPrice("street")).toBe(`$${Math.round(street.buildCostPerMetre).toLocaleString("en-US")}/m`);
    expect(roadSpec("nothing")).toBe("");
  });
});
