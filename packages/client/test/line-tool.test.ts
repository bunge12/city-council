// M6-06 (#1060): the bus line tool and what the line panel says, run on a
// sim state the way the page runs them on the mirror's copy.
import { describe, expect, it } from "vitest";
import {
  LINES_BALANCE,
  applyAssignment,
  assignmentInput,
  createBareState,
  creditMilestones,
  fundCity,
  leastUsedColour,
  lineRows,
  linesAtStop,
  lineWait,
  planPlaceStop,
  runAssignment,
  segmentEnds,
  segmentTypeId,
  step,
  submit,
  type CommandResult,
  type SimState,
} from "@city-council/sim";
import { segPath, type RoadNet } from "../src/render/road-geometry";
import { LineRoutes, hopCentreLine, linePoints, openStops } from "../src/tools/line-routes";
import { INITIAL_LINE_TOOL, LineToolController, TOO_FEW_STOPS, clickOnStop, draftColour, nearestStop, stopFull, type LineDraft, type LineHover, type LineToolState } from "../src/tools/line-tool";
import { INITIAL_ROAD_TOOL, type RoadToolState } from "../src/tools/road-tool";
import { placeStation } from "./bus-town";
import { LINE_COLOURS, brokenText, dropIndex, lineEntries, lineFigures, lineToolLines, moved, stopsToSend, turnsBackText, whyNotRunning } from "../src/ui/line-rows";

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000) (road-geometry.test.ts).
const SEED = 2026;
let seq = 0;
function run(state: SimState, type: string, payload: unknown): CommandResult {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (result.ok) do step(state);
    while (state.pending.length > 0);
  return result;
}
function must(state: SimState, type: string, payload: unknown): void {
  const result = run(state, type, payload);
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
}

/** A block 240 m by 200 m: streets on three sides and a one-way running west along the south one, with a stop in the middle of each side: 0 north, 1 east, 2 south, 3 west. */
function block(): SimState {
  const state = createBareState(SEED);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  const road = (type: string, from: [number, number], to: [number, number]) => must(state, "BuildRoad", { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type });
  road("street", [4200, 4500], [4440, 4500]);
  road("street", [4440, 4500], [4440, 4700]);
  road("oneWay", [4440, 4700], [4200, 4700]);
  road("street", [4200, 4700], [4200, 4500]);
  for (const [x, z] of [[4320, 4500], [4440, 4600], [4320, 4700], [4200, 4600]] as const) must(state, "PlaceStop", { x, z });
  return state;
}

const routesOf = (state: SimState, version = () => 0) => new LineRoutes(() => state.roads as unknown as RoadNet, version);

/** Lands an assignment job run on `state` as it is, as a game day's does. */
const land = (state: SimState) => applyAssignment(state, runAssignment(assignmentInput(state)));

/** The tool on `state`. Commands wait in `held` until `flush`, as they do for a tick in the page. */
function toolOn(state: SimState) {
  let ui: RoadToolState & LineToolState = { ...INITIAL_ROAD_TOOL, ...INITIAL_LINE_TOOL };
  const held: { type: string; payload: unknown; done: (r: CommandResult) => void }[] = [];
  const sent: string[] = [];
  const made: number[] = [];
  let version = 0;
  const tool = new LineToolController({
    get: () => ui,
    set: (patch) => void (ui = { ...ui, ...patch }),
    city: () => state,
    version: () => version,
    plan: (p) => planPlaceStop(state, p),
    send: (type, payload) => {
      sent.push(type);
      return new Promise((done) => held.push({ type, payload, done }));
    },
    started: () => undefined,
    done: (id) => void made.push(id),
  });
  return {
    tool,
    sent,
    made,
    ui: () => ui,
    set: (patch: Partial<RoadToolState & LineToolState>) => void (ui = { ...ui, ...patch }),
    /** The sim answers what was sent, and the copy changes before the answers are heard. */
    async flush() {
      for (const c of held.splice(0)) {
        const result = run(state, c.type, c.payload);
        version++;
        tool.refresh();
        c.done(result);
        await Promise.resolve();
        await Promise.resolve();
      }
    },
  };
}
const over = (stop: number): LineHover => ({ stop, ground: null, segment: -1 });
const on = (x: number, z: number): LineHover => ({ stop: -1, ground: { x, z }, segment: -1 });

describe("the way a line runs", () => {
  it("measures a hop between two stops along the roads, and goes round where a one-way will not have it", () => {
    const state = block();
    const routes = routesOf(state);
    const at = (...stops: number[]) => linePoints(state, stops);
    // North to east: half of one side and half of the next.
    expect(routes.measure(at(0, 1).points, false).metres).toBeCloseTo(120 + 100, 0);
    // East to south with the one-way, and back the long way round.
    const [there, back] = routes.drive(at(1, 2).points, false);
    expect(there?.distance).toBeCloseTo(100 + 120, 0);
    expect(back?.distance).toBeCloseTo(120 + 200 + 240 + 100, 0);
    // A loop's length comes back to its first stop.
    const loop = at(0, 1, 2, 3, 0);
    expect(loop).toMatchObject({ loop: true });
    expect(loop.points).toHaveLength(4);
    expect(routes.measure(loop.points, true).metres).toBeCloseTo(2 * 240 + 2 * 200, 0);
    expect(routes.drive(loop.points, true)).toHaveLength(4);
  });

  it("draws from stop to stop, in the order driven, with no point twice", () => {
    const state = block();
    const net = state.roads as unknown as RoadNet;
    const [hop] = routesOf(state).out(linePoints(state, [0, 1]).points, false);
    if (!hop) throw new Error("no hop");
    const line = hopCentreLine(net, hop, () => () => 0, 25);
    const n = line.length;
    expect([line[0], line[2]]).toEqual([4320, 4500]);
    expect([line[n - 3], line[n - 1]]).toEqual([4440, 4600]);
    let metres = 0;
    for (let i = 3; i < n; i += 3) {
      const d = Math.hypot((line[i] ?? 0) - (line[i - 3] ?? 0), (line[i + 2] ?? 0) - (line[i - 1] ?? 0));
      expect(d).toBeGreaterThan(0);
      metres += d;
    }
    expect(metres).toBeCloseTo(hop.distance, 3);
    // One segment, driven backward: only the piece between the two stops.
    const west = segPath(net, 0);
    expect(west.length).toBeCloseTo(240, 0);
  });

  it("keeps a hop until the roads change, and says which hop has no road", () => {
    const state = block();
    must(state, "BuildRoad", { from: { x: 4560, z: 4500 }, to: { x: 4680, z: 4500 }, type: "street" });
    must(state, "PlaceStop", { x: 4620, z: 4500 });
    let version = 0;
    const routes = routesOf(state, () => version);
    const { points } = linePoints(state, [0, 1, 4]);
    expect(routes.measure(points, false).broken).toEqual([2, 3]);
    must(state, "BuildRoad", { from: { x: 4440, z: 4500 }, to: { x: 4560, z: 4500 }, type: "street" });
    expect(routes.measure(points, false).broken).toEqual([2, 3]);
    version++;
    expect(routes.measure(points, false).broken).toBeNull();
  });
});

describe("the path the sim landed for a line (M6-08)", () => {
  it("is null until a landing, then has the same hops and metres as the client's own route here", () => {
    const state = block();
    must(state, "CreateLine", { stops: [0, 1, 2] });
    must(state, "CreateLine", { stops: [0, 1, 2, 3, 0] });
    const routes = routesOf(state);
    expect(routes.landed(state, 0)).toBeNull();
    land(state);
    for (const [id, list] of [[0, [0, 1, 2]], [1, [0, 1, 2, 3, 0]]] as const) {
      const landed = routes.landed(state, id);
      const { points, loop } = linePoints(state, list);
      const own = routes.drive(points, loop);
      expect(landed).toMatchObject({ broken: false });
      expect(landed?.hops.map((h) => h.segments)).toEqual(own.map((h) => h?.segments));
      landed?.hops.forEach((h, i) => expect(h.distance).toBeCloseTo(own[i]?.distance ?? -1, 0));
    }
    // Read again with nothing changed, it is the same answer and not a new one.
    expect(routes.landed(state, 0)).toBe(routes.landed(state, 0));
  });

  it("draws a hop on a bend from stop to stop", () => {
    const state = createBareState(SEED);
    creditMilestones(state);
    fundCity(state, 1_000_000_000);
    must(state, "BuildRoad", { from: { x: 4200, z: 4500 }, to: { x: 4600, z: 4800 }, control: { x: 4600, z: 4500 }, type: "street" });
    for (const [x, z] of [[4320, 4515], [4585, 4680]] as const) must(state, "PlaceStop", { x, z });
    must(state, "CreateLine", { stops: [0, 1] });
    land(state);
    const [hop] = routesOf(state).landed(state, 0)?.hops ?? [];
    if (!hop) throw new Error("no hop");
    const line = hopCentreLine(state.roads as unknown as RoadNet, hop, () => () => 0, 25);
    const n = line.length;
    // Within the eighth of a metre a stop's place is kept to.
    expect(Math.hypot((line[0] ?? 0) - (state.stops.x[0] ?? 0), (line[2] ?? 0) - (state.stops.z[0] ?? 0))).toBeLessThan(0.3);
    expect(Math.hypot((line[n - 3] ?? 0) - (state.stops.x[1] ?? 0), (line[n - 1] ?? 0) - (state.stops.z[1] ?? 0))).toBeLessThan(0.3);
  });

  it("is given up when a road on it goes, until the next landing finds another way, and when the line's stops change", () => {
    const state = block();
    must(state, "CreateLine", { stops: [0, 1] });
    land(state);
    let version = 0;
    const routes = routesOf(state, () => version);
    expect(routes.landed(state, 0)).not.toBeNull();
    // A street up from the corner splits nothing on the path, and leaves it as it was.
    must(state, "BuildRoad", { from: { x: 4440, z: 4500 }, to: { x: 4440, z: 4400 }, type: "street" });
    version++;
    expect(routes.landed(state, 0)?.hops[0]?.distance).toBeCloseTo(220, 0);
    must(state, "SetLineStops", { line: 0, stops: [0, 3] });
    expect(routes.landed(state, 0)).toBeNull();
    land(state);
    expect(routes.landed(state, 0)?.hops[0]?.distance).toBeCloseTo(220, 0);
    // From the north street to the south one, the east street goes: the path no longer joins up.
    must(state, "SetLineStops", { line: 0, stops: [0, 2] });
    land(state);
    const across = routes.landed(state, 0)?.hops[0]?.segments[1] ?? -1;
    must(state, "BulldozeRoad", { segments: [across], ends: [segmentEnds(state.roads, across)], types: [segmentTypeId(state.roads, across)] });
    version++;
    expect(routes.landed(state, 0)).toBeNull();
    // The one-way is reached only from its east end, so the next landing finds no way.
    land(state);
    expect(routes.landed(state, 0)).toMatchObject({ broken: true, hops: [] });
  });
});

describe("the line tool", () => {
  it("adds the stops clicked in order, and Enter sends them", async () => {
    const state = block();
    const t = toolOn(state);
    t.tool.toggle();
    for (const id of [0, 1, 2]) t.tool.click(over(id));
    expect(t.ui().lineDraft).toMatchObject({ stops: [0, 1, 2], loop: false, line: null });
    t.tool.finish();
    expect(t.ui()).toMatchObject({ tool: "line", lineDraft: null });
    expect(t.ui().lineSent).toHaveLength(1);
    await t.flush();
    expect(t.ui().lineSent).toHaveLength(0);
    expect(lineRows(state.lines)).toMatchObject([{ stops: [0, 1, 2], name: "Line 1", colour: 0 }]);
    expect(t.made).toEqual([0]);
  });

  it("closes a loop on the first stop, and takes more stops before it closes", async () => {
    const state = block();
    const t = toolOn(state);
    t.tool.toggle();
    for (const id of [0, 1, 0]) t.tool.click(over(id));
    expect(t.ui().lineDraft).toMatchObject({ stops: [0, 1], loop: true });
    t.tool.click(over(2));
    t.tool.finish();
    await t.flush();
    expect(lineRows(state.lines)[0]?.stops).toEqual([0, 1, 2, 0]);
  });

  it("takes the second click of a double click as the same one, and refuses a stop the line has", () => {
    const t = toolOn(block());
    t.tool.toggle();
    for (const id of [0, 1, 1, 2]) t.tool.click(over(id));
    expect(t.ui().lineDraft?.stops).toEqual([0, 1, 2]);
    expect(t.ui().lineNote).toBeNull();
    t.tool.click(over(1));
    expect(t.ui().lineDraft?.stops).toEqual([0, 1, 2]);
    expect(t.ui().lineNote).toBe("The line already stops here");
  });

  it("places a stop on the way, keeps it in its place while the sim answers, and sends the line once it stands", async () => {
    const state = block();
    must(state, "RemoveStop", { stop: 1 });
    const t = toolOn(state);
    t.tool.toggle();
    t.tool.click(over(0));
    t.tool.click(on(4441, 4600));
    // The double click's second press, on the stop not yet placed, adds nothing.
    t.tool.click(on(4441, 4600));
    t.tool.click(over(2));
    expect(t.sent).toEqual(["PlaceStop"]);
    expect(t.ui().lineDraft?.stops).toEqual([0, -1, 2]);
    t.tool.finish();
    expect(t.sent).toEqual(["PlaceStop"]);
    await t.flush();
    expect(t.sent).toEqual(["PlaceStop", "CreateLine"]);
    await t.flush();
    expect(lineRows(state.lines)[0]?.stops).toEqual([0, 1, 2]);
    expect(state.stops.x[1]).toBe(4440);
  });

  it("leaves a stop the sim refuses out, says why, and does not send the line", async () => {
    const state = block();
    must(state, "RemoveStop", { stop: 1 });
    const t = toolOn(state);
    t.tool.toggle();
    t.tool.click(over(0));
    t.tool.click(on(4440, 4600));
    t.tool.click(over(2));
    t.tool.finish();
    // Another player's stop takes the ground first.
    must(state, "PlaceStop", { x: 4440, z: 4640 });
    await t.flush();
    expect(t.ui().lineDraft).toMatchObject({ stops: [0, 2], finishing: false });
    expect(t.ui().lineNote).toBe("Another stop stands within 100 m");
    expect(t.sent).toEqual(["PlaceStop"]);
  });

  it("refuses a place off the roads with the sim's reason, and a line of one stop", () => {
    const t = toolOn(block());
    t.tool.toggle();
    t.tool.click(on(4320, 4600));
    expect(t.ui().lineNote).toBe("A stop must stand on a road. There is none in reach here");
    t.tool.click(over(0));
    t.tool.finish();
    expect(t.ui().lineNote).toBe(TOO_FEW_STOPS);
    expect(t.sent).toEqual([]);
  });

  it("gives the draft back with the reason when the sim refuses the line", async () => {
    const state = block();
    const t = toolOn(state);
    t.tool.toggle();
    t.tool.click(over(0));
    t.tool.click(over(1));
    t.tool.finish();
    state.budget.treasury = -1e12;
    await t.flush();
    expect(t.ui().lineDraft?.stops).toEqual([0, 1]);
    expect(t.ui().lineNote).not.toBeNull();
    expect(t.made).toEqual([]);
  });

  it("takes a step back on a right click: the loop first, then the last stop", () => {
    const t = toolOn(block());
    t.tool.toggle();
    for (const id of [0, 1, 0]) t.tool.click(over(id));
    t.tool.back();
    expect(t.ui().lineDraft).toMatchObject({ stops: [0, 1], loop: false });
    t.tool.back();
    t.tool.back();
    expect(t.ui().lineDraft).toBeNull();
    expect(t.tool.active()).toBe(true);
  });

  it("drops the draft on Escape, then leaves", () => {
    const t = toolOn(block());
    t.tool.toggle();
    t.tool.click(over(0));
    expect(t.tool.escape()).toBe(true);
    expect(t.ui()).toMatchObject({ tool: "line", lineDraft: null });
    expect(t.tool.escape()).toBe(true);
    expect(t.ui().tool).toBeNull();
    expect(t.tool.escape()).toBe(false);
  });

  it("adds stops to a line the city has, a loop staying a loop, and goes when the line does", async () => {
    const state = block();
    must(state, "CreateLine", { stops: [0, 1, 0] });
    const t = toolOn(state);
    t.tool.edit(0);
    expect(t.ui().lineDraft).toMatchObject({ stops: [0, 1], loop: true, line: { id: 0 } });
    t.tool.click(over(2));
    t.tool.finish();
    expect(t.sent).toEqual(["SetLineStops"]);
    await t.flush();
    expect(t.ui().tool).toBeNull();
    expect(lineRows(state.lines)[0]?.stops).toEqual([0, 1, 2, 0]);
    t.tool.edit(0);
    must(state, "DeleteLine", { line: 0 });
    t.tool.refresh();
    expect(t.ui()).toMatchObject({ tool: null, lineDraft: null });
  });

  it("takes in a change made to the line while stops are being added, keeping the ones added", async () => {
    const state = block();
    must(state, "CreateLine", { stops: [0, 1, 2] });
    const t = toolOn(state);
    t.tool.edit(0);
    t.tool.click(over(3));
    // In the panel: stop 1 taken off and the rest turned round.
    must(state, "SetLineStops", { line: 0, stops: [2, 0] });
    t.tool.refresh();
    expect(t.ui().lineDraft?.stops).toEqual([2, 0, 3]);
    t.tool.finish();
    await t.flush();
    expect(lineRows(state.lines)[0]?.stops).toEqual([2, 0, 3]);
  });

  it("gives a refused draft back without a stop that went while it was out", async () => {
    const state = block();
    const t = toolOn(state);
    t.tool.toggle();
    for (const id of [0, 1, 2]) t.tool.click(over(id));
    t.tool.finish();
    must(state, "RemoveStop", { stop: 1 });
    await t.flush();
    expect(t.ui().lineDraft?.stops).toEqual([0, 2]);
    expect(t.ui().lineNote).toBe("A stop on the line was removed");
  });

  it("waits for another Enter when a stop is clicked after one", async () => {
    const state = block();
    must(state, "RemoveStop", { stop: 1 });
    const t = toolOn(state);
    t.tool.toggle();
    t.tool.click(over(0));
    t.tool.click(on(4440, 4600));
    t.tool.finish();
    t.tool.click(over(2));
    await t.flush();
    expect(t.sent).toEqual(["PlaceStop"]);
    expect(t.ui().lineDraft?.stops).toEqual([0, 1, 2]);
  });

  it("takes a stop that is removed out of the draft", () => {
    const state = block();
    const t = toolOn(state);
    t.tool.toggle();
    for (const id of [0, 1, 2]) t.tool.click(over(id));
    must(state, "RemoveStop", { stop: 1 });
    t.tool.refresh();
    expect(t.ui().lineDraft?.stops).toEqual([0, 2]);
    expect(t.ui().lineNote).toBe("A stop on the line was removed");
  });

  it("stops at the most stops the sim takes, a loop's first counted twice", () => {
    const full = { stops: Array.from({ length: LINES_BALANCE.maxStops }, (_, i) => i), loop: false, line: null, finishing: false };
    expect(clickOnStop(full, 99).does).toBe("refused");
    expect(clickOnStop(full, 0).does).toBe("refused");
    const one = { ...full, stops: full.stops.slice(1) };
    expect(clickOnStop(one, 99).does).toBe("add");
    expect(clickOnStop(one, 1).does).toBe("close");
    expect(clickOnStop({ ...one, loop: true }, 99).does).toBe("refused");
  });

  it("draws a draft in the colour the sim will give it, and an edited line in its own", () => {
    const state = block();
    must(state, "CreateLine", { stops: [0, 1] });
    must(state, "SetLineColour", { line: 0, colour: 5 });
    const draft = { stops: [1, 2], loop: false, line: null, finishing: false };
    expect(draftColour(state.lines, draft)).toBe(leastUsedColour(state.lines));
    expect(draftColour(state.lines, { ...draft, line: { id: 0, made: state.lines.made[0] ?? 0, base: [0, 1] } })).toBe(5);
  });

  it("finds the nearest stop within reach", () => {
    const state = block();
    expect(nearestStop(state.stops, 4330, 4505, 20)).toBe(0);
    expect(nearestStop(state.stops, 4380, 4505, 20)).toBe(-1);
    expect(nearestStop(state.stops, 4420, 4590, 500)).toBe(1);
  });
});

describe("the line panel", () => {
  it("has a colour for each of the sim's, no two alike", () => {
    expect(LINE_COLOURS).toHaveLength(LINES_BALANCE.colours);
    const parts = (h: number) => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
    LINE_COLOURS.forEach((a, i) =>
      LINE_COLOURS.slice(i + 1).forEach((b) => {
        const [p, q] = [parts(a.hex), parts(b.hex)];
        const apart = Math.hypot(...p.map((v, k) => v - (q[k] ?? 0)));
        expect(apart, `${a.name} and ${b.name}`).toBeGreaterThan(60);
      }),
    );
  });

  it("lists each line's figures, and says why one is not running", () => {
    const state = block();
    must(state, "CreateLine", { stops: [0, 1, 2, 3, 0] });
    must(state, "CreateLine", { stops: [0, 1] });
    must(state, "SetLineBuses", { line: 0, buses: 3 });
    must(state, "RemoveStop", { stop: 1 });
    const [loop, short] = lineEntries(state, routesOf(state)).entries;
    if (!loop || !short) throw new Error("two lines expected");
    expect(lineFigures(loop)).toBe("3 stops, loop · 880 m · 3 buses · wait –");
    expect(whyNotRunning(loop)).toBeNull();
    expect(lineFigures(short)).toBe("1 stop · 0 m · 1 bus · wait –");
    expect(whyNotRunning(short)).toBe("Not running: it has one stop left");
    must(state, "RemoveStop", { stop: 0 });
    expect(whyNotRunning(lineEntries(state, routesOf(state)).entries[1] ?? short)).toBe("Not running: it has no stops left");
  });

  it("shows the wait from a line's first landing, halved by a second bus at once, and a dash once the line does not run", () => {
    const state = block();
    must(state, "CreateLine", { stops: [0, 1, 2, 3, 0] });
    let version = 0;
    const routes = routesOf(state, () => version);
    const figures = () => {
      const [line] = lineEntries(state, routes).entries;
      if (!line) throw new Error("a line expected");
      return line;
    };
    expect(figures().wait).toBeNull();
    land(state);
    const one = figures();
    expect(one.wait).toBe(lineWait(state, 0));
    expect(one.wait).toBeGreaterThan(80);
    expect(lineFigures(one)).toMatch(/^4 stops, loop · 880 m · 1 bus · wait \d+ min \d\d s$/);
    must(state, "SetLineBuses", { line: 0, buses: 2 });
    expect(Math.abs((figures().wait ?? 0) - (one.wait ?? 0) / 2)).toBeLessThanOrEqual(0.5);
    // Other stops, another trip: the old wait would not be theirs.
    must(state, "SetLineStops", { line: 0, stops: [0, 1] });
    expect(figures()).toMatchObject({ running: true, wait: null });
    must(state, "SetLineStops", { line: 0, stops: [0, 1, 2, 3, 0] });
    expect(figures().wait).toBe(lineWait(state, 0));
    // Left with one stop, it does not run, and the wait it had goes at once.
    must(state, "RemoveStop", { stop: 1 });
    must(state, "RemoveStop", { stop: 2 });
    must(state, "RemoveStop", { stop: 3 });
    version++;
    expect(figures()).toMatchObject({ running: false, wait: null });
  });

  it("says where the buses turn back when the sim found no way on and the copy's roads have one", () => {
    const state = block();
    must(state, "BuildRoad", { from: { x: 4560, z: 4500 }, to: { x: 4680, z: 4500 }, type: "street" });
    must(state, "PlaceStop", { x: 4620, z: 4500 });
    must(state, "CreateLine", { stops: [0, 1, 4] });
    land(state);
    let version = 0;
    const routes = routesOf(state, () => version);
    const [cut] = lineEntries(state, routes).entries;
    expect(cut).toMatchObject({ broken: [2, 3], wait: null, turnsBack: null });
    // Joined up: the buses still turn back until the next landing.
    must(state, "BuildRoad", { from: { x: 4440, z: 4500 }, to: { x: 4560, z: 4500 }, type: "street" });
    version++;
    const [joined] = lineEntries(state, routes).entries;
    expect(joined).toMatchObject({ broken: null, wait: null, turnsBack: 2 });
    expect(turnsBackText(joined?.turnsBack ?? null)).toBe("Buses turn back at stop 2: the way on is too long, or not open yet");
    land(state);
    const [whole] = lineEntries(state, routes).entries;
    expect(whole).toMatchObject({ broken: null, turnsBack: null });
    expect(whole?.wait).toBeGreaterThan(0);
  });

  it("routes a few lines at a time, showing each one's last length until its turn", () => {
    const state = block();
    must(state, "CreateLine", { stops: [0, 1] });
    must(state, "CreateLine", { stops: [1, 2] });
    let version = 0;
    const routes = routesOf(state, () => version);
    const lengths = new Map();
    // Out of time from the start: one line still gets its turn, so a slow machine gets there too.
    const late = () => false;
    const metres = (r: ReturnType<typeof lineEntries>) => r.entries.map((l) => Math.round(l.metres));
    const first = lineEntries(state, routes, lengths, late);
    expect([metres(first), first.whole]).toEqual([[220, 0], false]);
    const second = lineEntries(state, routes, lengths, late);
    expect([metres(second), second.whole]).toEqual([[220, 220], true]);
    version++;
    const third = lineEntries(state, routes, lengths, late);
    expect([metres(third), third.whole]).toEqual([[220, 220], false]);
  });

  it("names the two stops with no road between them, a loop's last back to its first, and one way only", () => {
    const state = createBareState(SEED);
    creditMilestones(state);
    fundCity(state, 1_000_000_000);
    must(state, "BuildRoad", { from: { x: 4200, z: 4500 }, to: { x: 4600, z: 4500 }, type: "oneWay" });
    for (const x of [4240, 4400, 4560]) must(state, "PlaceStop", { x, z: 4500 });
    const routes = routesOf(state);
    const broken = (points: ReturnType<typeof linePoints>) => brokenText(routes.measure(points.points, points.loop).broken);
    // Out along the one-way, and no way back from the last stop.
    expect(broken(linePoints(state, [0, 1, 2]))).toBe("No road leads from stop 3 to stop 2");
    expect(broken(linePoints(state, [0, 1, 2, 0]))).toBe("No road leads from stop 3 to stop 1");
    expect(broken(linePoints(state, [1, 0]))).toBe("No road leads from stop 1 to stop 2");
    expect(broken(linePoints(state, [0]))).toBeNull();
  });

  it("moves a stop where it is dropped, and closes a loop on the stop that is first then", () => {
    const middles = [10, 30, 50, 70];
    expect(dropIndex(middles, 0, 55)).toBe(2);
    expect(dropIndex(middles, 3, 5)).toBe(0);
    expect(dropIndex(middles, 1, 32)).toBe(1);
    expect(moved([7, 8, 9], 0, 2)).toEqual([8, 9, 7]);
    expect(moved([7, 8, 9], 2, 0)).toEqual([9, 7, 8]);
    expect(stopsToSend(moved(openStops([7, 8, 9, 7]).stops, 0, 2), true)).toEqual([8, 9, 7, 8]);
  });

  it("says in the tool's readout what a click does and what is drawn", () => {
    const draft = { stops: [1, 2], loop: false, line: null, finishing: false };
    expect(lineToolLines(null, 0, null, { does: "add", stop: 3, place: null, reason: null })).toMatchObject({ title: "Start a bus line here", detail: "" });
    expect(lineToolLines(draft, 1234, null, { does: "close", stop: 1, place: null, reason: null })).toMatchObject({ title: "Close the loop", reason: null });
    const lines = lineToolLines(draft, 1234, null, { does: "add", stop: 3, place: null, reason: null });
    expect(lines.title).toBe("Add stop 3");
    expect(lines.detail).toMatch(/^2 stops · 1\.23 km · Enter makes the line, first bus \$/);
    expect(lineToolLines(draft, 500, [1, 2], null).reason).toBe("No road leads from stop 1 to stop 2");
  });
});

describe("a stop with no room for another line (M6-24)", () => {
  /** The block with a small bus station on its north side, and `lines` lines that end there. */
  const withStation = (lines: number) => {
    const state = block();
    const station = placeStation(state, (type, payload) => must(state, type, payload), "busStation6", 4260, 4480);
    for (let k = 0; k < lines; k++) must(state, "CreateLine", { stops: [station, 1 + (k % 3)] });
    return { state, station };
  };

  it("takes a station as a stop, its sixth line and not its seventh", async () => {
    const { state, station } = withStation(5);
    const t = toolOn(state);
    t.tool.toggle();
    expect(t.tool.preview(over(station))).toMatchObject({ does: "add", reason: null });
    t.tool.click(over(station));
    t.tool.click(over(2));
    t.tool.finish();
    await t.flush();
    expect(linesAtStop(state.lines, station)).toBe(6);
    t.tool.begin();
    expect(t.tool.preview(over(station))).toMatchObject({ does: "refused", reason: "This bus station is full: it takes 6 lines" });
    t.tool.click(over(station));
    expect(t.ui().lineNote).toBe("This bus station is full: it takes 6 lines");
    expect(t.ui().lineDraft?.stops ?? []).toEqual([]);
  });

  it("is refused at a kerb stop's cap too, and a line that calls there already may call again", () => {
    const { state, station } = withStation(6);
    const calling = { line: { id: 0 }, stops: [] } as unknown as LineDraft;
    expect(stopFull(state, calling, station)).toBeNull();
    const fresh = { line: null, stops: [] } as unknown as LineDraft;
    expect(stopFull(state, fresh, station)).not.toBeNull();
    // Two of the six call at stop 1; two more fill it.
    expect(stopFull(state, fresh, 1)).toBeNull();
    must(state, "CreateLine", { stops: [1, 2] });
    must(state, "CreateLine", { stops: [1, 0] });
    expect(stopFull(state, fresh, 1)).toBe("This stop is full: it takes 4 lines. A bus station takes more");
  });
});
