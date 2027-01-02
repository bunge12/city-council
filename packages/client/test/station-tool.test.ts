// The bus station tool (M6-24) on a sim state, the way the page runs it on
// the mirror's copy, and what its readout and a station's own say.
import { describe, expect, it } from "vitest";
import { createBareState, creditMilestones, fundCity, isStationStop, planPlaceBusStation, step, stopCount, submit, type CommandResult, type SimState } from "@city-council/sim";
import { INITIAL_ROAD_TOOL, type RoadToolState } from "../src/tools/road-tool";
import { INITIAL_STATION_TOOL, StationToolController, type StationHover, type StationToolState } from "../src/tools/station-tool";
import { stationToolLines } from "../src/ui/StationReadout";
import { stationRoomText } from "../src/ui/StopReadout";

let seq = 0;
function run(state: SimState, type: string, payload: unknown): CommandResult {
  const result = submit(state, { seq: ++seq, playerId: "p1", type, payload });
  if (result.ok) do step(state);
    while (state.pending.length > 0);
  return result;
}

/** One street, 240 m west to east, and a short one of 30 m, with `money` in the treasury. */
function city(money = 1_000_000_000): SimState {
  const state = createBareState(2026);
  creditMilestones(state);
  fundCity(state, 1_000_000_000);
  for (const [x0, x1, z] of [[4200, 4440, 4600], [4200, 4230, 4800]] as const) {
    const r = run(state, "BuildRoad", { from: { x: x0, z }, to: { x: x1, z }, type: "street" });
    if (!r.ok) throw new Error(r.reason);
  }
  fundCity(state, money);
  return state;
}

function toolOn(state: SimState) {
  let ui: RoadToolState & StationToolState = { ...INITIAL_ROAD_TOOL, ...INITIAL_STATION_TOOL };
  let version = 0;
  const sent: unknown[] = [];
  const held: (() => void)[] = [];
  const tool = new StationToolController({
    get: () => ui,
    set: (patch) => void (ui = { ...ui, ...patch }),
    city: () => state,
    version: () => version,
    plan: (p) => planPlaceBusStation(state, p),
    send: (payload) => {
      sent.push(payload);
      return new Promise((done) => held.push(() => {
        const result = run(state, "PlaceBusStation", payload);
        version++;
        done(result);
      }));
    },
  });
  const flush = async () => {
    for (const go of held.splice(0)) go();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { tool, sent, flush, ui: () => ui };
}
const at = (x: number, z: number): StationHover => ({ ground: { x, z }, segment: -1 });

describe("the bus station tool", () => {
  it("turns on with the station picked, changes to the other, and off with the same one again", () => {
    const { tool, ui } = toolOn(city());
    tool.toggle("busStation6");
    expect([ui().tool, ui().stationPick]).toEqual(["station", "busStation6"]);
    tool.toggle("busStation12");
    expect([ui().tool, ui().stationPick]).toEqual(["station", "busStation12"]);
    tool.toggle("busStation12");
    expect([ui().tool, tool.escape()]).toEqual([null, false]);
    tool.toggle("no such station");
    expect(ui().tool).toBeNull();
  });

  it("snaps the lot to the side of the road the pointer is on, and places what it shows", async () => {
    const state = city();
    const { tool, sent, flush, ui } = toolOn(state);
    tool.toggle("busStation12");
    const [north, south] = [tool.preview(at(4320, 4580)), tool.preview(at(4320, 4620))];
    expect(north).toMatchObject({ ok: true, reason: null, price: expect.any(Number) as number });
    expect(north?.cells).toHaveLength(35);
    expect([north?.payload.side === south?.payload.side, tool.preview(at(4320, 5200))]).toEqual([false, null]);
    // The lot's front is at the road and its back is away from it.
    const z = (north?.corners ?? []).filter((_, k) => k % 2 === 1);
    expect(z).toHaveLength(4);
    expect(Math.max(...z)).toBeLessThan(4600);
    tool.click(at(4320, 4580));
    expect(ui().stationPending).toHaveLength(1);
    // A second click on the lot before the sim answers sends nothing; the other side of the road is free.
    tool.click(at(4320, 4580));
    expect([sent.length, ui().stationNote]).toEqual([1, "A bus station is being built here already"]);
    expect(tool.preview(at(4320, 4620))?.ok).toBe(true);
    await flush();
    expect(sent).toEqual([north?.payload]);
    expect([ui().stationPending.length, ui().tool]).toEqual([0, "station"]);
    expect([stopCount(state.stops), isStationStop(state.stops, 0), state.stops.x[0]]).toEqual([1, true, north?.stop?.x]);
    // On top of the one that stands now: the sim's reason, and nothing sent.
    const again = tool.preview(at(4320, 4580));
    expect(again).toMatchObject({ ok: false });
    tool.click(at(4320, 4580));
    expect([sent.length, ui().stationNote]).toEqual([1, again?.reason]);
  });

  it("shows a refused ghost where the road has too little frontage", () => {
    const { tool, sent } = toolOn(city());
    tool.toggle("busStation12");
    const p = tool.preview(at(4215, 4785));
    expect(p).toMatchObject({ ok: false, corners: null });
    expect(p?.reason).toBeTruthy();
    tool.click(at(4215, 4785));
    expect(sent).toEqual([]);
  });

  it("shows the sim's reason when the treasury cannot pay, and lets the sim refuse it", async () => {
    const state = city(1000);
    const { tool, sent, flush, ui } = toolOn(state);
    tool.toggle("busStation6");
    const p = tool.preview(at(4320, 4580));
    if (!p) throw new Error("no preview");
    expect(p).toMatchObject({ ok: true, reason: null });
    expect(p.refusal).toBeTruthy();
    expect(stationToolLines(p)).toMatchObject({ title: "Place a bus station", reason: p.refusal });
    expect(stationToolLines(p).detail).toContain("4 × 4 lot · room for 6 lines");
    tool.click(at(4320, 4580));
    await flush();
    expect(sent).toHaveLength(1);
    expect([stopCount(state.stops), ui().stationNote]).toEqual([0, p.refusal]);
  });
});

it("says how many more lines a station takes", () => {
  expect([stationRoomText(0, 6), stationRoomText(5, 6), stationRoomText(6, 6)]).toEqual(["Takes 6 more lines", "Takes 1 more line", "Full: it takes 6 lines"]);
});
