// M5.7-05: materials plants are new types appended to buildings.json, so a
// city saved before them opens with every building the type it was, and its
// factories stay factories. No snapshot version moved for them.
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BUILDING_TYPES, SNAPSHOT_VERSION, deserialize, hashState } from "../src/index";
import fixture from "./fixtures/snapshots/v52-industry.json";

describe("a version 52 save with industry (M5.7-05)", () => {
  const bytes = new Uint8Array(gunzipSync(Buffer.from(fixture.gzip, "base64")));

  it("is still the version the sim writes: plants needed no new version", () => {
    expect(SNAPSHOT_VERSION).toBe(52);
    expect(fixture.stateVersion).toBe(52);
  });

  it("opens with every building the type it was, every industrial one a factory", () => {
    const { state, header } = deserialize(bytes);
    expect(header.stateVersion).toBe(52);
    expect(hashState(state)).toBe(fixture.hash);
    const b = state.buildings;
    const types: Record<string, string> = {};
    for (let id = 0; id < b.flags.length; id++) if (b.flags[id]) types[String(id)] = BUILDING_TYPES[b.type[id] ?? 0]?.id ?? "?";
    expect(types).toEqual(fixture.types);
    const industrial = Object.values(types).filter((id) => BUILDING_TYPES.find((t) => t.id === id)?.zone === "industrial");
    expect(new Set(industrial).size).toBeGreaterThan(3);
    for (const id of industrial) expect(BUILDING_TYPES.find((t) => t.id === id)?.makes, id).toBe("goods");
  });
});
