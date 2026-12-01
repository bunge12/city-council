import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, parseToSimMessage } from "../src/index";

describe("parseToSimMessage", () => {
  it("refuses other protocol versions and unknown types", () => {
    expect(parseToSimMessage({ v: 1, type: "requestSnapshot" })).toMatch(`version 1 is not supported, expected ${PROTOCOL_VERSION}`);
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "explode" })).toMatch(/unknown/);
    expect(parseToSimMessage(null)).toMatch(/object/);
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "command" })).toMatch(/command object/);
  });

  it("keeps only the known fields of a command", () => {
    expect(
      parseToSimMessage({
        v: PROTOCOL_VERSION,
        type: "command",
        extra: 1,
        command: { seq: 1, playerId: "p", type: "NoOp", payload: {}, admin: true },
      }),
    ).toEqual({
      v: PROTOCOL_VERSION,
      type: "command",
      command: { seq: 1, playerId: "p", type: "NoOp", payload: {} },
    });
  });

  it("takes a deltaAck with the delta's seq and refuses one without (issue #345)", () => {
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "deltaAck", seq: 4, extra: 1 })).toEqual({ v: PROTOCOL_VERSION, type: "deltaAck", seq: 4 });
    for (const seq of [undefined, "4", -1, 1.5, Number.NaN]) {
      expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "deltaAck", seq })).toMatch(/seq/);
    }
  });

  it("takes a rehearsePlan with its id, a plan and optional item ids, and refuses a malformed one (M5-02)", () => {
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: 3, plan: 0, extra: 1 })).toEqual({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: 3, plan: 0 });
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: 3, plan: 2, items: [4, 5] })).toEqual({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: 3, plan: 2, items: [4, 5] });
    for (const bad of [{ id: -1, plan: 0 }, { id: 1, plan: "0" }, { id: 1.5, plan: 0 }, { plan: 0 }]) {
      expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "rehearsePlan", ...bad })).toMatch(/id/);
    }
    for (const items of [4, [1, -2], ["1"], [0.5]]) {
      expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: 1, plan: 0, items })).toMatch(/items/);
    }
  });
});
