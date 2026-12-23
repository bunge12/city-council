// #812: the note a save from before M5.6's wider roads opens with, and
// M5.7-14's on a city with industry saved before imports cost money.

import { describe, expect, it } from "vitest";
import { importsNotice, openingNotice, widthsNotice } from "../src/save/load";

describe("widthsNotice", () => {
  it("says nothing when no building was lost", () => {
    expect(widthsNotice(0)).toBeNull();
  });

  it("names how many buildings went, why, and that it cost nothing", () => {
    expect(widthsNotice(1)).toBe(
      "Roads are wider now: streets, one-ways and ramps are 12 m, avenues 18 m and highways 24 m. This city was saved before, and 1 building no longer fits beside the wider roads, so it was cleared at no cost. Anyone who lived there is looking for a new home.",
    );
    expect(widthsNotice(1070)).toContain("1,070 buildings no longer fit beside the wider roads, so they were cleared at no cost. Anyone who lived there");
  });
});

describe("importsNotice (M5.7-14)", () => {
  it("says nothing for a city saved since, or one with no industry", () => {
    expect(importsNotice(false)).toBeNull();
    expect(openingNotice(0, false)).toBeNull();
  });

  it("says the factories import their raw materials until plants grow, and what imports cost", () => {
    const note = importsNotice(true);
    expect(note).toContain("import their raw materials until plants grow");
    expect(note).toContain("imports take a share of what a factory or a shop earns");
    expect(openingNotice(0, true)).toBe(note);
  });

  it("follows the wider roads' note when a save has both to say", () => {
    expect(openingNotice(3, true)).toBe(`${widthsNotice(3) ?? ""} ${importsNotice(true) ?? ""}`);
  });
});
