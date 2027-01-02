// M5.7-05: materials plants are new types appended to buildings.json, so a
// city saved before them opens with every building the type it was, and its
// factories stay factories. No snapshot version moved for them. Version 53
// (M5.7-06, #948) added the daily balance: the save opens with its figures
// empty, and the first landing fills them. Version 55 (M5.7-14, #956) made
// imports cost money: the save says so once, on its first opening. Version
// 56 (M5.7-10, #952) gave each period's blend an age, at zero in a save,
// version 57 (M5.7-11, #953) the junctions' factors, none in a save, and
// version 59 (M5.7-12, #954) the delay spilled back, none in a save.
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BUILDING_TYPES, SNAPSHOT_VERSION, deserialize, hashState, serialize, step } from "../src/index";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { TRADE_FIGURES, tradeIndex } from "../src/traffic/trade-figures";
import { TRAFFIC_ZONES } from "../src/traffic/zones";
import { withoutTrade } from "./before-trade";
import fixture from "./fixtures/snapshots/v52-industry.json";

describe("a version 52 save with industry (M5.7-05)", () => {
  const bytes = new Uint8Array(gunzipSync(Buffer.from(fixture.gzip, "base64")));

  it("was written at version 52: plants needed no new version, the daily balance the next two (#948), the imports part of the industrial bar the one after (#956), the blend's age the next (#952), the junctions' factors the next (#953), the earlier passes' routes the next (#1001), the delay spilled back the next (#954), the junctions' coarser factors the next (#1031), the bus stops the next (#1057), the bus lines the next (#1058), the trips by mode the next (#1061), the wider node flags the next (#1098), the lines' paths the next (#1062), the bus trips the next (#1063), a full line the next (#1064), the bus stations the next (#1079), the fares the next (#1066), and the trips by bike and the travel table's bike rows the next (#1065)", () => {
    expect(SNAPSHOT_VERSION).toBe(70);
    expect(fixture.stateVersion).toBe(52);
  });

  it("opens with every building the type it was, every industrial one a factory", () => {
    const { state, header } = deserialize(bytes);
    expect(header.stateVersion).toBe(52);
    expect(hashState(withoutTrade(state, 52))).toBe(fixture.hash);
    const b = state.buildings;
    const types: Record<string, string> = {};
    for (let id = 0; id < b.flags.length; id++) if (b.flags[id]) types[String(id)] = BUILDING_TYPES[b.type[id] ?? 0]?.id ?? "?";
    expect(types).toEqual(fixture.types);
    const industrial = Object.values(types).filter((id) => BUILDING_TYPES.find((t) => t.id === id)?.zone === "industrial");
    expect(new Set(industrial).size).toBeGreaterThan(3);
    for (const id of industrial) expect(BUILDING_TYPES.find((t) => t.id === id)?.makes, id).toBe("goods");
  });

  it("opens with the daily balance empty, and its first landing fills it (#948)", () => {
    const { state } = deserialize(bytes);
    expect(state.traffic.trade.length).toBe(0);
    expect(state.traffic.tradeTotals.length).toBe(0);
    const history = state.stats.history["population"]?.length ?? 0;
    expect(state.stats.trade.materialsImported).toEqual(new Int32Array(history));
    const day = 100;
    const lastPart = TRAFFIC_BALANCE.assignment.startTick.value + TRAFFIC_BALANCE.assignment.landAfterTicks.value;
    // Past the next job's last part.
    const until = (Math.floor(state.tick / day) + 1) * day + lastPart + 1;
    while (state.tick < until) step(state);
    expect(state.traffic.trade.length).toBe(TRAFFIC_ZONES * TRADE_FIGURES);
    expect(state.traffic.tradeTotals.length).toBe(TRADE_FIGURES);
    // The street has factories and no homes, so nobody works in them, and an empty factory needs and makes nothing.
    expect(state.traffic.tradeTotals[tradeIndex(0, "materials", "need")]).toBe(0);
    expect(state.traffic.tradeTotals[tradeIndex(0, "goods", "made")]).toBe(0);
  });

  it("says once, on opening, that its factories now import their raw materials (#956)", () => {
    const opened = deserialize(bytes);
    expect(opened.savedBeforeImportCosts).toBe(true);
    expect(opened.state.demand.industrial.parts["imports"]).toBe(0);
    expect("goodsNeeded" in opened.state.demand.industrial.parts).toBe(false);
    // Saved again, it is at this version, and opening it says nothing more.
    const again = deserialize(serialize(opened.state));
    expect(again.header.stateVersion).toBe(SNAPSHOT_VERSION);
    expect(again.savedBeforeImportCosts).toBe(false);
  });
});
