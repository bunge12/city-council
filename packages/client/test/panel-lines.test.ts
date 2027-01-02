// #1135: every bus line on the map while the line panel is open. On a sim
// state the way the page runs it on the mirror's copy.
import { describe, expect, it } from "vitest";
import { applyAssignment, assignmentInput, createBareState, creditMilestones, fundCity, runAssignment, step, submit, type SimState } from "@city-council/sim";
import { LINE_LOOK, TRANSIT_LOOK } from "../src/render/config";
import type { RoadNet } from "../src/render/road-geometry";
import { LineRoutes } from "../src/tools/line-routes";
import { NO_PANEL_RIBBONS, PanelLines, type PanelView } from "../src/tools/panel-lines";
import { TransitUse } from "../src/tools/transit-use";

let seq = 0;
function must(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  do step(state);
  while (state.pending.length > 0);
}
const land = (state: SimState) => applyAssignment(state, runAssignment(assignmentInput(state)));

/** One street of 480 m with three stops, line 0 through all three and line 1 between the first two. Seed 2026 is nearly flat here (road-geometry.test.ts). */
function street(): SimState {
  const state = createBareState(2026);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  must(state, "BuildRoad", { from: { x: 4150, z: 4600 }, to: { x: 4630, z: 4600 }, type: "street" });
  for (const x of [4210, 4390, 4570]) must(state, "PlaceStop", { x, z: 4600 });
  must(state, "CreateLine", { stops: [0, 1, 2] });
  must(state, "CreateLine", { stops: [0, 1] });
  return state;
}

function panelOf(state: SimState, clock: () => number = () => 0) {
  const routes = new LineRoutes(() => state.roads as unknown as RoadNet, () => 0);
  const panel = new PanelLines(routes, new TransitUse(routes), clock);
  return (view: Partial<PanelView> = {}) => panel.drawing(state, state.roads as unknown as RoadNet, { selected: -1, editing: -1, overlay: false, ...view }, (c) => c, () => () => 0);
}
const ALL = [[0, 0], [0, 1], [0, 2], [0, 3], [1, 0], [1, 1]];
const hops = (d: ReturnType<ReturnType<typeof panelOf>>) => d.ribbons.map((r) => [r.line, r.hop]);

describe("every line while the panel is open", () => {
  it("draws every hop of every line, out and back, before a landing and after it", () => {
    const state = street();
    const draw = panelOf(state);
    const before = draw();
    expect(hops(before)).toEqual(ALL);
    expect(draw()).toBe(before);
    land(state);
    const after = draw();
    expect(hops(after)).toEqual(ALL);
    expect(after.version).not.toBe(before.version);
  });

  it("lays two lines on one road side by side, in the lines' colours", () => {
    const state = street();
    const { ribbons } = panelOf(state)();
    const [a, b] = [ribbons[0], ribbons[4]];
    expect([a?.colour, b?.colour]).toEqual([0, 1]);
    expect([a?.widthPx, b?.widthPx]).toEqual([LINE_LOOK.widthPx, LINE_LOOK.widthPx]);
    const gap = TRANSIT_LOOK.ribbon.gapPx;
    expect(a?.across?.[0]).toBe(gap);
    expect(b?.across?.[0]).toBe(gap + LINE_LOOK.widthPx + gap);
  });

  it("keeps the selected line's width, thins the others and draws it last", () => {
    const state = street();
    const { ribbons } = panelOf(state)({ selected: 0 });
    expect(ribbons.map((r) => r.line)).toEqual([1, 1, 0, 0, 0, 0]);
    expect(ribbons[0]?.widthPx).toBe(LINE_LOOK.otherPx);
    expect(ribbons[5]?.widthPx).toBe(LINE_LOOK.widthPx);
    // In the places they had: a selection moves no line on its road.
    const gap = TRANSIT_LOOK.ribbon.gapPx;
    expect([ribbons[2]?.across?.[0], ribbons[0]?.across?.[0]]).toEqual([gap, 2 * gap + LINE_LOOK.widthPx]);
  });

  it("leaves out the line being changed, and with the transit overlay on every line that overlay draws", () => {
    const state = street();
    const draw = panelOf(state);
    expect(hops(draw({ editing: 0 }))).toEqual([[1, 0], [1, 1]]);
    expect(hops(draw({ overlay: true }))).toEqual(ALL);
    land(state);
    expect(draw({ overlay: true })).toBe(NO_PANEL_RIBBONS);
    expect(hops(draw())).toEqual(ALL);
  });

  it("lays the lines over several calls where they take long, and keeps what it drew until it has them all", () => {
    const state = street();
    // Each look at the clock is 10 ms on, past a call's time: one line a call.
    let ms = 0;
    const draw = panelOf(state, () => (ms += 10));
    expect(draw()).toBe(NO_PANEL_RIBBONS);
    expect(hops(draw())).toEqual(ALL);
    // Another selection or colour lays nothing again, so it shows at once.
    expect(draw({ selected: 1 }).ribbons.at(-1)?.line).toBe(1);
    must(state, "SetLineColour", { line: 0, colour: 7 });
    expect(draw().ribbons[0]?.colour).toBe(7);
    // New stops do: what was drawn stays until both lines' are laid.
    must(state, "SetLineStops", { line: 0, stops: [0, 2] });
    must(state, "SetLineStops", { line: 1, stops: [1, 2] });
    expect(hops(draw())).toEqual(ALL);
    expect(hops(draw())).toEqual([[0, 0], [0, 1], [1, 0], [1, 1]]);
  });
});
