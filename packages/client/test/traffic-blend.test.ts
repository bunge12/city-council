// M5.7-10 (#952): the debug panel's line for each period's blend, its age
// and the share of the next pass that age blends in.
import { describe, expect, it } from "vitest";
import { TRAFFIC_BALANCE } from "@city-council/sim";
import { blendLine } from "../src/ui/DebugPanel";

describe("the traffic blend's debug lines (#952)", () => {
  it("gives each period's age and the share its next pass is blended at, a half through the hold and less after", () => {
    const hold = TRAFFIC_BALANCE.assignment.blendHold.value;
    expect(blendLine(0, 0)).toBe("Morning peak: age 0, next pass blended at 50.0%");
    expect(blendLine(2, hold)).toBe(`Evening peak: age ${hold}, next pass blended at 25.0%`);
    expect(blendLine(3, 1000)).toBe(`Night: age 1000, next pass blended at ${(TRAFFIC_BALANCE.assignment.blendFloor.value * 100).toFixed(1)}%`);
  });
});
