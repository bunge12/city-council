// Issue M3-17: what the building readout and the bulldozer's tag say about
// who is in a building, from its row in each state.
import { describe, expect, it } from "vitest";
import { BUILDING_TYPES, type BuildingInfo } from "@city-council/sim";
import { buildingLines, industryKind, minutesText, shipsFreight, trafficLine, useName } from "../src/ui/BuildingReadout";

/** A building row as the mirror gives it, of type `typeId`, in use unless `over` says otherwise. */
function row(typeId: string, over: Partial<BuildingInfo> = {}): BuildingInfo {
  const type = BUILDING_TYPES.findIndex((t) => t.id === typeId);
  const t = BUILDING_TYPES[type];
  return {
    id: 7,
    firstSeg: 0,
    firstSide: 0,
    firstPlace: 0,
    dir: 0,
    width: 2,
    depth: 4,
    backSeg: 0,
    backSide: 0,
    backPlace: 0,
    backDir: 0,
    backDepth: 0,
    zone: 1,
    density: t?.density ?? 1,
    type,
    residents: 4,
    jobs: 0,
    value: 0,
    variant: 0,
    builtAt: 0,
    corners: null,
    chunk: 0,
    vacant: false,
    abandoned: false,
    landmark: false,
    station: false,
    ...over,
  };
}

/** A type of `zone` that houses people and offers jobs too, if the data has one. */
const mixed = BUILDING_TYPES.find((t) => (t.residents[1] ?? 0) > 0 && t.jobsPerCell > 0);
const shop = BUILDING_TYPES.find((t) => t.zone === "commercial" && (t.residents[1] ?? 0) === 0 && t.jobsPerCell > 0);

describe("the building readout's lines (issue M3-17)", () => {
  it("gives a lived-in home's people against its room, and no state", () => {
    const lines = buildingLines(row("single-family-home"), { people: 3, filled: 0, why: null });
    expect(lines.title).toBe("Single family home");
    expect(lines.detail).toBe("Residential R1 (2 × 4 lot) · 3/4 residents");
    expect(lines.state).toBeNull();
  });

  it("says one resident in the singular", () => {
    expect(buildingLines(row("single-family-home"), { people: 1 }).detail).toMatch(/ · 1\/4 residents$/);
  });

  it("says a home built and empty is empty, and why no newcomer comes", () => {
    expect(buildingLines(row("single-family-home"), { people: 0, why: "noRoute" })).toMatchObject({
      detail: "Residential R1 (2 × 4 lot) · 0/4 residents",
      state: "Empty · no road to an outside connection",
    });
    expect(buildingLines(row("single-family-home"), { people: 0, why: "noDemand" }).state).toBe("Empty · nobody is moving to the city");
    // Empty with newcomers on their way: nothing to explain.
    expect(buildingLines(row("single-family-home"), { people: 0, why: null }).state).toBeNull();
  });

  it("says a vacant home is vacant, with the reason when there is one", () => {
    const vacant = row("single-family-home", { vacant: true });
    expect(buildingLines(vacant, { people: 0, why: null })).toMatchObject({ detail: "Residential R1 (2 × 4 lot) · 0/4 residents", state: "Vacant" });
    expect(buildingLines(vacant, { people: 0, why: "noRoute" }).state).toBe("Vacant · no road to an outside connection");
  });

  it("says an abandoned home is abandoned and leaves out its residents, whatever reason the mirror gives", () => {
    const lines = buildingLines(row("single-family-home", { abandoned: true }), { people: 0, why: "abandoned" });
    expect(lines.detail).toBe("Residential R1 (2 × 4 lot)");
    expect(lines.state).toBe("Abandoned");
  });

  it("gives a workplace's jobs filled against its jobs offered", () => {
    expect(shop).toBeDefined();
    const b = row(shop?.id ?? "", { zone: 2, residents: 0, jobs: 12 });
    expect(buildingLines(b, { people: 0, filled: 5, why: null })).toMatchObject({ detail: expect.stringMatching(/^Commercial C\d \(2 × 4 lot\) · 5\/12 jobs$/), state: null });
    expect(buildingLines(row(shop?.id ?? "", { zone: 2, residents: 0, jobs: 1 }), { people: 0, filled: 0 }).detail).toMatch(/ · 0\/1 job$/);
    expect(buildingLines({ ...b, vacant: true }, { people: 0, filled: 0 }).state).toBe("Vacant");
  });

  it("leaves out an abandoned workplace's jobs", () => {
    const b = row(shop?.id ?? "", { zone: 2, residents: 0, jobs: 0, abandoned: true });
    expect(buildingLines(b, { people: 0, filled: 0 })).toMatchObject({ detail: expect.stringMatching(/^Commercial C\d \(2 × 4 lot\)$/), state: "Abandoned" });
  });

  it("gives both for a building that is a home and a workplace", () => {
    expect(mixed).toBeDefined();
    const b = row(mixed?.id ?? "", { residents: 40, jobs: 6 });
    expect(buildingLines(b, { people: 12, filled: 2 }).detail).toMatch(/ \(2 × 4 lot\) · 12\/40 residents · 2\/6 jobs$/);
    // Nobody living there but people at work: not empty.
    expect(buildingLines(b, { people: 0, filled: 2, why: "noRoute" }).state).toBeNull();
    expect(buildingLines(b, { people: 0, filled: 0, why: "noRoute" }).state).toBe("Empty · no road to an outside connection");
  });

  it("gives a home's room alone, and a workplace's jobs, where who is in it is not known", () => {
    expect(buildingLines(row("single-family-home")).detail).toMatch(/· 4 residents$/);
    expect(buildingLines(row(shop?.id ?? "", { zone: 2, residents: 0, jobs: 12 })).detail).toMatch(/· 12 jobs$/);
  });

  it("leaves out both parts for a building with neither residents nor jobs", () => {
    const plain = BUILDING_TYPES.find((t) => (t.residents[1] ?? 0) === 0 && t.jobsPerCell === 0);
    if (!plain) return;
    expect(buildingLines(row(plain.id, { residents: 0, jobs: 0 }), { people: 0, filled: 0 }).detail).toMatch(/^\S+ \S+ \(2 × 4 lot\)$/);
  });

  it("puts thousands separators in large figures", () => {
    const b = row(mixed?.id ?? "", { residents: 1200, jobs: 54 });
    expect(buildingLines(b, { people: 1191, filled: 48 }).detail).toMatch(/ · 1,191\/1,200 residents · 48\/54 jobs$/);
  });

  it("says whether an industrial building is a materials plant or a factory (M5.7-05)", () => {
    expect(buildingLines(row("sawmill", { zone: 4, residents: 0, jobs: 4 }), { people: 0, filled: 3 }).detail).toBe("Industrial I1 (2 × 4 lot) · Materials plant · 3/4 jobs");
    expect(buildingLines(row("small-factory", { zone: 4, residents: 0, jobs: 4 }), { people: 0, filled: 4 }).detail).toBe("Industrial I1 (2 × 4 lot) · Factory · 4/4 jobs");
    // An abandoned plant still says what it was.
    expect(buildingLines(row("steelworks", { zone: 4, residents: 0, jobs: 0, abandoned: true })).detail).toBe("Industrial I3 (2 × 4 lot) · Materials plant");
    for (const t of BUILDING_TYPES) expect(industryKind(t.index) !== null, t.id).toBe(t.zone === "industrial");
  });

  it("names the state for the data attribute", () => {
    expect(useName(row("single-family-home"))).toBe("inUse");
    expect(useName(row("single-family-home", { vacant: true }))).toBe("vacant");
    expect(useName(row("single-family-home", { abandoned: true }))).toBe("abandoned");
  });
});

describe("the building readout's traffic line (#485)", () => {
  const typeOf = (id: string) => BUILDING_TYPES.findIndex((t) => t.id === id);

  it("gives a home's average commute in whole minutes, once the sim has answered", () => {
    const home = row("apartments", { residents: 40 });
    expect(trafficLine(home, { people: 30 })).toBeNull();
    expect(trafficLine(home, { people: 30, commute: { ok: true, workers: 12, seconds: 554.4 } })).toBe("Commute 9 min on average");
    // None of its workers commutes: nothing to say.
    expect(trafficLine(home, { people: 30, commute: { ok: true, workers: 0, seconds: 0 } })).toBeNull();
    expect(trafficLine({ ...home, abandoned: true }, { people: 0, commute: { ok: true, workers: 3, seconds: 600 } })).toBeNull();
  });

  it("gives a factory's freight delay to one decimal, and says when its freight moves freely", () => {
    const factory = row("small-factory", { zone: 4, residents: 0, jobs: 6 });
    expect(trafficLine(factory, { people: 0, freightDelay: 1.4812 })).toBe("Freight takes 1.5× as long as on empty roads");
    expect(trafficLine(factory, { people: 0, freightDelay: 1.02 })).toBe("Freight moves at free-flow speed");
    expect(trafficLine(factory, { people: 0 })).toBeNull();
  });

  it("says nothing of freight for a shop or an office, which ship none", () => {
    expect(shipsFreight(typeOf("small-factory"))).toBe(true);
    expect(shipsFreight(typeOf("tank-farm"))).toBe(true);
    for (const id of ["corner-store", "office-tower", "apartments", "walk-up-over-shops"]) expect(shipsFreight(typeOf(id)), id).toBe(false);
    expect(trafficLine(row("office-tower", { zone: 3, residents: 0, jobs: 200 }), { people: 0, freightDelay: 2 })).toBeNull();
  });

  it("writes minutes whole, and under a minute as such", () => {
    expect(minutesText(29)).toBe("under 1 min");
    expect(minutesText(30)).toBe("1 min");
    expect(minutesText(3600)).toBe("60 min");
  });
});
