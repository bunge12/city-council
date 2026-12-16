import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, TRIP_POPS_PAIRS_LIMIT, parseToSimMessage } from "../src/index";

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

  it("takes a rehearsePlan of a draft, items that are not stored, in place of a plan (M5.6-13)", () => {
    const draft = [{ kind: "road", from: { x: 0, z: 0 }, to: { x: 50, z: 0 }, type: "street" }];
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: 2, draft })).toEqual({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: 2, draft });
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: 2, draft: "x" })).toMatch(/draft/);
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "rehearsePlan", id: -1, draft })).toMatch(/id/);
  });

  it("takes a question about many pairs with its pairs, and refuses a malformed one (#541)", () => {
    const ask = { v: PROTOCOL_VERSION, type: "askTripPopsMany", id: 3, pairs: [[5, 9], [2, 2]], period: 1, count: 20 };
    expect(parseToSimMessage({ ...ask, extra: 1 })).toEqual(ask);
    // Any numbers pass, as many as sent: the sim says in its answer which it refuses.
    expect(parseToSimMessage({ ...ask, pairs: [[-1, 0.5]], count: 0 })).toMatchObject({ pairs: [[-1, 0.5]], count: 0 });
    for (const id of [undefined, -1, 1.5, "1"]) expect(parseToSimMessage({ ...ask, id })).toMatch(/id/);
    for (const pairs of [undefined, 4, [5, 9], [[5]], [[5, 9, 1]], [["5", 9]]]) expect(parseToSimMessage({ ...ask, pairs })).toMatch(/pairs/);
    expect(parseToSimMessage({ ...ask, period: undefined })).toMatch(/period/);
    // A hole in a sparse list is refused; a list too long is passed on unread, for the sim to refuse.
    const sparse: unknown[] = [[5, 9]];
    sparse[2] = [1, 2];
    expect(parseToSimMessage({ ...ask, pairs: sparse })).toMatch(/pairs/);
    const long = Array.from({ length: TRIP_POPS_PAIRS_LIMIT + 1 }, () => "x");
    expect(parseToSimMessage({ ...ask, pairs: long })).toMatchObject({ pairs: { length: TRIP_POPS_PAIRS_LIMIT + 1 } });
  });

  it("takes a question about a home's commute with its id and a building id, and refuses a malformed one (#485)", () => {
    const ask = { v: PROTOCOL_VERSION, type: "askHomeCommute", id: 4, building: 12 };
    expect(parseToSimMessage({ ...ask, extra: 1 })).toEqual(ask);
    // Any number passes: whether it names a building is the sim's to say.
    expect(parseToSimMessage({ ...ask, building: -3.5 })).toMatchObject({ building: -3.5 });
    for (const id of [undefined, -1, 1.5, "1"]) expect(parseToSimMessage({ ...ask, id })).toMatch(/id/);
    for (const building of [undefined, "12", null]) expect(parseToSimMessage({ ...ask, building })).toMatch(/building/);
  });

  it("takes the two trip questions with their id and numbers, and refuses a malformed one (M5-25)", () => {
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askSegmentTrips", id: 2, segment: 40, period: 0, extra: 1 })).toEqual({ v: PROTOCOL_VERSION, type: "askSegmentTrips", id: 2, segment: 40, period: 0 });
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askTripPops", id: 2, origin: 5, destination: 9, period: 2, count: 4 })).toEqual({
      v: PROTOCOL_VERSION,
      type: "askTripPops",
      id: 2,
      origin: 5,
      destination: 9,
      period: 2,
      count: 4,
    });
    for (const id of [undefined, -1, 1.5, "1"]) {
      expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askSegmentTrips", id, segment: 0, period: 0 })).toMatch(/id/);
      expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askTripPops", id, origin: 0, destination: 1, period: 0, count: 1 })).toMatch(/id/);
    }
    // Any number passes, so the sim answers it with why it is refused rather than leave the question unanswered.
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askSegmentTrips", id: 1, segment: 1.5, period: -1 })).toMatchObject({ type: "askSegmentTrips", segment: 1.5, period: -1 });
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askTripPops", id: 1, origin: 0, destination: 1, period: 0, count: 0.5 })).toMatchObject({ type: "askTripPops", count: 0.5 });
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askSegmentTrips", id: 1, segment: "3", period: 0 })).toMatch(/segment/);
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askSegmentTrips", id: 1, segment: 3 })).toMatch(/period/);
    expect(parseToSimMessage({ v: PROTOCOL_VERSION, type: "askTripPops", id: 1, origin: 0, period: 0, count: 1 })).toMatch(/destination/);
  });
});
