// #812: the note a save from before M5.6's wider roads opens with.

import { describe, expect, it } from "vitest";
import { widthsNotice } from "../src/save/load";

describe("widthsNotice", () => {
  it("says nothing when no building was lost", () => {
    expect(widthsNotice(0)).toBeNull();
  });

  it("names how many buildings went, why, and that it cost nothing", () => {
    expect(widthsNotice(1)).toBe(
      "Roads are wider now: streets, one-ways and ramps are 12 m and highways 24 m. This city was saved before, and 1 building no longer fit beside the wider roads, so it was cleared at no cost. Its residents are looking for new homes.",
    );
    expect(widthsNotice(1070)).toContain("1,070 buildings no longer fit beside the wider roads, so they were cleared at no cost. Their residents");
  });
});
