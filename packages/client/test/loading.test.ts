import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DERIVED_STAGES } from "@city-council/sim";
import { LOAD_STAGES, LoadingProgress, progressAt } from "../src/ui/loading";

// The loading screen while a city opens (issue #327).
describe("the loading screen's stages", () => {
  it("run the start, the save, every stage prepareDerived names in its order, then the page's own", () => {
    expect(LOAD_STAGES.map((s) => s.stage)).toEqual(["start", "reading", ...DERIVED_STAGES, "map", "view", "graphics", "detail"]);
  });

  it("start the bar at 0 and move it forward, short of the end", () => {
    const starts = LOAD_STAGES.map((s) => progressAt(s.stage));
    expect(starts[0]).toBe(0);
    for (let i = 1; i < starts.length; i++) expect(starts[i]).toBeGreaterThan(starts[i - 1] ?? 1);
    expect(starts[starts.length - 1]).toBeLessThan(1);
  });
});

describe("index.html", () => {
  it("holds the loading screen over an interface that takes no focus, at the first stage as the script shows it", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain('<div id="ui" inert>');
    expect(html).toContain('<div class="loading"');
    expect(html).toContain(`<p class="loading-step">${LOAD_STAGES[0]?.label}…</p>`);
    // The interface's styles come with the page and not with the script, or the first paint has an unstyled screen.
    expect(html).toContain('<link rel="stylesheet" href="/src/ui/ui.css" />');
  });
});

describe("LoadingProgress", () => {
  const clock = () => {
    let t = 0;
    return () => (t += 10);
  };

  it("stays down until something puts it up, and advance alone does not", () => {
    const p = new LoadingProgress(clock());
    expect(p.advance("cells")).toBe(false);
    expect(p.visible).toBe(false);
    expect(p.shown).toBeNull();
    expect(p.show("start")).toBe(true);
    expect(p.shown).toEqual({ stage: "start", label: "Starting the game", progress: 0 });
  });

  it("moves only forward, so a stage that comes late at a seam changes nothing", () => {
    const p = new LoadingProgress(clock());
    p.show("reading");
    expect(p.advance("travel")).toBe(true);
    expect(p.advance("cells")).toBe(false);
    expect(p.show("reading")).toBe(false);
    expect(p.shown?.stage).toBe("travel");
    expect(p.times).toEqual([
      { stage: "reading", at: 10 },
      { stage: "travel", at: 20 },
    ]);
  });

  it("comes down for good, and says whether it was up", () => {
    const p = new LoadingProgress(clock());
    p.show("reading");
    p.advance("view");
    expect(p.done()).toBe(true);
    expect(p.visible).toBe(false);
    expect(p.doneAt).toBe(30);
    expect(p.show("reading")).toBe(false);
    expect(p.done()).toBe(false);
  });

  it("a page that never put it up takes nothing down", () => {
    const p = new LoadingProgress(clock());
    expect(p.done()).toBe(false);
    expect(p.doneAt).toBeNull();
    expect(p.show("reading")).toBe(false);
  });
});
