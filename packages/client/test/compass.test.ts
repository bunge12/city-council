import { describe, expect, it } from "vitest";
import { facing } from "../src/ui/Compass";

describe("the way the compass says the camera faces (#1005)", () => {
  it("reads the camera's bearing from its target, so it faces the other way", () => {
    expect(facing(0)).toBe("north");
    expect(facing(Math.PI / 2)).toBe("west");
    expect(facing(-Math.PI / 2)).toBe("east");
    expect(facing(Math.PI)).toBe("south");
    expect(facing(-Math.PI)).toBe("south");
    expect(facing(-Math.PI / 4)).toBe("north-east");
  });
});
