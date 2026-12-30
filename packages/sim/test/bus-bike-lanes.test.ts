// Bus lanes and bike lanes as slots of a road (M6-01, #1055): the rules
// their slots keep, what each direction of a type has, the three built-in
// types with them, and an upgrade to one, which takes no lots.

import { describe, expect, it } from "vitest";
import {
  CONNECTION_BALANCE,
  CUSTOM_TYPE_BASE,
  FORWARD,
  NONE,
  ROAD_BALANCE,
  ROAD_TYPES,
  SLOT_CODES,
  SLOT_KINDS,
  TIME_BALANCE,
  ZONING_BALANCE,
  connectionEnd,
  createState,
  deriveRoadType,
  deserialize,
  hashState,
  isBuilding,
  parseSlot,
  previewUpgradeRoad,
  roadTypeById,
  roadTypeIndex,
  serialize,
  slotSpelling,
  step,
  trafficCapacity,
  type Command,
  type RoadType,
  type SimState,
  type Slot,
} from "../src/index";
import landValueJson from "../balance/landvalue.json";
import { checkLandValueBalance } from "../src/landvalue/balance";
import { checkRoadBalance, escalate, roadRowProblems, type BalancePrice } from "../src/roads/balance";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { builtInLike } from "../src/roads/types";
import { credited } from "./credited";
import { holdDemand } from "./demand-helper";
import { funded } from "./funds";
import { submit, withEnds } from "./seen-ends";

const row = (...spellings: string[]): Slot[] =>
  spellings.map((s) => {
    const slot = parseSlot(s);
    if (slot === undefined) throw new Error(`no slot ${s}`);
    return slot;
  });
const typeOf = (id: string) => ROAD_TYPES[roadTypeIndex(id)] as RoadType;

/** What each direction of a small row has, forward then backward. */
function lanesOf(classId: string, ...spellings: string[]) {
  const t = deriveRoadType(classId, row(...spellings));
  return { bus: [t.busLaneForward, t.busLaneBackward], bike: [t.bikeLaneForward, t.bikeLaneBackward] };
}

const small = (...spellings: string[]) => roadRowProblems("small", row(...spellings));
const medium = (...spellings: string[]) => roadRowProblems("medium", row(...spellings));

describe("the slots", () => {
  it("spell a bus lane one way and whole, and a bike lane whole or half with no direction", () => {
    for (const s of ["busLane-forward", "busLane-backward", "bikeLane", "bikeLane-half"]) expect(slotSpelling(row(s)[0] as Slot)).toBe(s);
    for (const s of ["busLane", "busLane-half", "bikeLane-forward"]) expect(parseSlot(s), s).toBeUndefined();
  });

  it("have a saved code each, after every code there was", () => {
    expect(SLOT_CODES.slice(0, 15)).toEqual(["lane-forward", "lane-backward", "highwayLane-forward", "highwayLane-backward", "rampLane-forward", "rampLane-backward", "sidewalk", "sidewalk-half", "shoulder", "shoulder-half", "median", "median-half", "parking", "verge", "verge-half"]);
    expect(SLOT_CODES.slice(15)).toEqual(["busLane-forward", "busLane-backward", "bikeLane", "bikeLane-half"]);
  });
});

describe("where a bus lane goes", () => {
  it("on the kerb side of its direction's lanes, with a median or a bike lane between or not", () => {
    expect(medium("sidewalk", "busLane-backward", "lane-backward", "lane-forward", "busLane-forward", "sidewalk")).toEqual([]);
    expect(small("sidewalk", "lane-forward", "busLane-forward", "sidewalk")).toEqual([]);
    expect(small("sidewalk-half", "lane-forward", "median-half", "busLane-forward", "sidewalk")).toEqual([]);
    expect(medium("sidewalk", "bikeLane-half", "busLane-backward", "lane-backward", "lane-forward", "bikeLane-half", "sidewalk")).toEqual([]);
  });

  it("not between two car lanes, nor in the middle of the road", () => {
    const kerb = "a forward bus lane goes on the kerb side of the forward lanes";
    expect(medium("sidewalk", "lane-backward", "lane-forward", "busLane-forward", "lane-forward", "sidewalk")).toContain(kerb);
    expect(medium("sidewalk", "lane-backward", "busLane-forward", "lane-forward", "sidewalk", "verge")).toEqual([kerb]);
    expect(small("sidewalk", "busLane-forward", "lane-forward", "sidewalk")).toEqual([kerb]);
    expect(medium("sidewalk", "lane-backward", "busLane-backward", "lane-forward", "sidewalk", "verge")).toEqual(["a backward bus lane goes on the kerb side of the backward lanes"]);
  });

  it("not outside the sidewalk, nor against a one-way", () => {
    expect(small("sidewalk", "lane-forward", "sidewalk", "busLane-forward")).toEqual(["a bus lane goes between the lanes and the sidewalk"]);
    expect(small("busLane-backward", "lane-forward", "lane-forward", "sidewalk")).toEqual(["a backward bus lane needs a backward lane beside it"]);
  });

  it("not on a road of buses only", () => {
    expect(small("sidewalk", "busLane-backward", "busLane-forward", "sidewalk")).toEqual(["a road needs at least one lane"]);
  });
});

describe("where a bike lane goes", () => {
  it("between the lanes and the sidewalk, on either side", () => {
    expect(small("sidewalk-half", "bikeLane-half", "lane-backward", "lane-forward", "bikeLane-half", "sidewalk-half")).toEqual([]);
    expect(small("sidewalk", "bikeLane", "lane-forward", "sidewalk")).toEqual([]);
    const reason = "a bike lane goes between the lanes and the sidewalk";
    expect(small("sidewalk", "lane-backward", "bikeLane", "lane-forward")).toEqual([reason]);
    expect(small("bikeLane", "sidewalk", "lane-forward", "sidewalk")).toEqual([reason]);
  });

  it("not on a highway, a ramp or a ring, and nor does a bus lane", () => {
    const on = (name: string) => `a ${name} goes on a road only, not on a highway, a ramp or a roundabout`;
    expect(small("bikeLane", "highwayLane-forward", "highwayLane-forward", "shoulder")).toEqual([on("bike lane")]);
    expect(small("verge", "rampLane-forward", "bikeLane", "verge")).toEqual([on("bike lane")]);
    expect(small("shoulder", "ringLane-forward", "bikeLane", "sidewalk")).toEqual([on("bike lane")]);
    expect(small("shoulder", "highwayLane-forward", "highwayLane-forward", "busLane-forward")).toEqual([on("bus lane")]);
  });
});

describe("what each direction has", () => {
  it("a bike lane serves the lanes it is beside, a half painted and a whole slot protected", () => {
    expect(lanesOf("small", "bikeLane", "lane-backward", "lane-forward", "sidewalk").bike).toEqual(["none", "protected"]);
    expect(lanesOf("small", "sidewalk", "lane-backward", "lane-forward", "bikeLane-half", "sidewalk-half").bike).toEqual(["painted", "none"]);
    // On the left of a one-way, it still runs the way the lanes do.
    expect(lanesOf("small", "sidewalk-half", "bikeLane-half", "lane-forward", "lane-forward", "sidewalk").bike).toEqual(["painted", "none"]);
  });

  it("two halves side by side are one whole slot, and a protected lane outranks a painted one", () => {
    expect(lanesOf("small", "sidewalk", "lane-forward", "bikeLane-half", "bikeLane-half", "sidewalk").bike).toEqual(["protected", "none"]);
    expect(lanesOf("small", "bikeLane", "lane-forward", "lane-forward", "bikeLane-half", "verge-half").bike).toEqual(["protected", "none"]);
  });

  it("a bus lane is on its own direction, and is not one of its lanes", () => {
    const t = deriveRoadType("medium", row("sidewalk", "lane-backward", "lane-forward", "lane-forward", "busLane-forward", "sidewalk"));
    expect(t).toMatchObject({ lanes: 3, lanesForward: 2, lanesBackward: 1, busLaneForward: true, busLaneBackward: false });
    expect(lanesOf("small", "sidewalk", "lane-backward", "lane-forward", "sidewalk")).toEqual({ bus: [false, false], bike: ["none", "none"] });
  });
});

const NEW_TYPES = [
  { id: "streetBike", from: "street", bus: false, bike: "painted", index: 11 },
  { id: "avenueBus", from: "avenue", bus: true, bike: "none", index: 12 },
  { id: "avenueBike", from: "avenue", bus: false, bike: "protected", index: 13 },
] as const;

describe("the three built-in types", () => {
  it.each(NEW_TYPES)("$id has one car lane each way, its bus or bike lanes, and the rest of the $from", ({ id, from, bus, bike, index }) => {
    const t = typeOf(id);
    const like = typeOf(from);
    expect(t).toMatchObject({ index, lanes: 2, oneWay: false, lanesForward: 1, lanesBackward: 1, busLaneForward: bus, busLaneBackward: bus, bikeLaneForward: bike, bikeLaneBackward: bike, zoneLeft: true, zoneRight: true });
    for (const key of ["class", "kind", "width", "speedKmh", "capacityPerLane", "maxSlope", "minCurveRadius", "signals", "priority", "merge", "joinsZones", "demolitionCostPerMetre"] as const) expect(t[key], key).toEqual(like[key]);
    expect(builtInLike(t)).toBe(like);
  });

  it.each(NEW_TYPES)("$id costs the sum of its slots", ({ id }) => {
    const p = ROAD_BALANCE.slotPrices;
    const price = (x: BalancePrice | undefined) => escalate(x as BalancePrice, ROAD_BALANCE.escalation);
    const sides = {
      streetBike: price(p.sidewalk.half) + price(p.bikeLane.half),
      avenueBus: price(p.sidewalk.whole) + price(p.busLane.whole),
      avenueBike: price(p.sidewalk.whole) + price(p.bikeLane.whole),
    };
    expect(typeOf(id).buildCostPerMetre).toBe(2 * sides[id] + 2 * price(p.lane.whole));
  });
});

describe("the balance files", () => {
  it("price every kind of slot, and refuse a kind they do not know in a price or a row", () => {
    const copy = () => structuredClone(ROAD_BALANCE) as unknown as { slotPrices: Record<string, unknown>; types: { slots: string[] }[] };
    for (const kind of SLOT_KINDS) {
      const data = copy();
      Reflect.deleteProperty(data.slotPrices, kind);
      expect(checkRoadBalance(data).join(), kind).toContain(`slotPrices.${kind} is missing`);
    }
    const priced = copy();
    priced.slotPrices["tramTrack"] = priced.slotPrices["lane"];
    expect(checkRoadBalance(priced)).toEqual(["slotPrices.tramTrack names no kind of slot"]);
    const laid = copy();
    laid.types[0]?.slots.splice(1, 1, "tramTrack-forward");
    expect(checkRoadBalance(laid)).toEqual(['types[0].slots[1] names no slot: "tramTrack-forward"']);
  });

  it("refuse land value numbers of its own for a type that reads another's", () => {
    const data = structuredClone(landValueJson) as { roadAccess: Record<string, number>; noise: { byType: Record<string, unknown> } };
    expect(checkLandValueBalance(data)).toEqual([]);
    data.roadAccess["avenueBus"] = 15;
    data.noise.byType["avenueBus"] = data.noise.byType["avenue"];
    const problems = checkLandValueBalance(data).join();
    expect(problems).toContain("roadAccess");
    expect(problems).toContain("noise.byType");
  });
});

const CELL = ZONING_BALANCE.cellSize;
const DAY = TIME_BALANCE.ticksPerDay;
let seq = 0;
const command = (type: string, payload: unknown): Command => ({ seq: ++seq, playerId: "p1", type, payload });

function ok(state: SimState, c: Command): void {
  expect(submit(state, c), c.type).toEqual({ ok: true });
  const dropped = step(state);
  while (state.pending.length > 0) dropped.push(...step(state));
  expect(dropped).toEqual([]);
}

const live = (state: SimState) => Array.from(state.buildings.flags.keys()).filter((id) => isBuilding(state.buildings, id));

/** Houses grown for 30 days on both sides of a road of `type` from the first outside connection. */
function grown(type: string): { state: SimState; segs: number[] } {
  const state = credited(funded(createState(2026)));
  const r = state.roads;
  const edge = state.connections[0] ?? NONE;
  const inner = connectionEnd(r, edge);
  const x = r.nodeX[inner] ?? 0;
  const z = r.nodeZ[inner] ?? 0;
  const dx = (x - (r.nodeX[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
  const dz = (z - (r.nodeZ[edge] ?? 0)) / CONNECTION_BALANCE.stubLength;
  const at = (along: number, off: number) => ({ x: x + dx * along - dz * off, z: z + dz * along + dx * off });
  const before = segmentIdLimit(r);
  ok(state, command("BuildRoad", { from: { x, z }, to: at(CELL * 20, 0), type }));
  const segs: number[] = [];
  for (let seg = before; seg < segmentIdLimit(r); seg++) if (isSegment(r, seg)) segs.push(seg);
  const off = typeOf(type).width / 2 + CELL * 2;
  for (const side of [off, -off]) ok(state, command("ZoneCells", { zone: "residential", density: 1, rects: [{ from: at(2, side), to: at(CELL * 20 - 2, side), width: CELL * 4 - 4 }] }));
  holdDemand({ residential: 80, commercial: 80, office: 80, industrial: 80 }, () => {
    for (let i = 0; i < 30 * DAY; i++) step(state);
  });
  return { state, segs };
}

describe("an upgrade inside the class", () => {
  it.each([["street", ["streetBike"]], ["avenue", ["avenueBus", "avenueBike"]]] as const)("from a %s keeps the road's edge and takes no lots", (from, to) => {
    const { state, segs } = grown(from);
    const homes = live(state);
    const zone = state.cells.zone.slice();
    expect(homes.length).toBeGreaterThan(4);
    for (const type of to) {
      const payload = withEnds(state.roads, { segments: segs, type });
      const preview = previewUpgradeRoad(state, payload);
      if (!preview.ok) throw new Error(preview.reason);
      expect(preview.clears.ids, type).toEqual([]);
      expect(preview.clears.compensation.total, type).toBe(0);
      ok(state, command("UpgradeRoad", payload));
      for (const seg of segs) expect(state.roads.segType[seg]).toBe(roadTypeIndex(type));
      expect(live(state), type).toEqual(homes);
      expect(state.cells.zone, type).toEqual(zone);
    }
  });
});

describe("a custom type with a bus lane", () => {
  it("is made by the same rules, builds, counts its car lanes only, and saves and loads", () => {
    const state = credited(funded(createState(2026)));
    const create = (name: string, slots: string[]) => command("CreateRoadType", { name, class: "small", slots });
    const bad = submit(state, create("Busway", ["sidewalk", "busLane-forward", "lane-forward", "sidewalk"]));
    expect(bad.ok ? "" : bad.reason).toBe("That row of slots is not a road: a forward bus lane goes on the kerb side of the forward lanes");
    ok(state, create("Bus street", ["bikeLane-half", "lane-forward", "busLane-forward", "bikeLane-half", "sidewalk"]));
    const before = segmentIdLimit(state.roads);
    ok(state, command("BuildRoad", { from: { x: 4200, z: 4500 }, to: { x: 4500, z: 4500 }, type: "custom:1" }));
    const back = deserialize(serialize(state)).state;
    expect(hashState(back)).toBe(hashState(state));
    const type = roadTypeById(back.roads, "custom:1");
    expect(type).toMatchObject({ index: CUSTOM_TYPE_BASE, lanes: 1, busLaneForward: true, bikeLaneForward: "painted", oneWay: true });
    expect(type?.slots).toEqual(roadTypeById(state.roads, "custom:1")?.slots);
    expect(back.roads.segType[before]).toBe(CUSTOM_TYPE_BASE);
    // One lane's cars: half what the two lanes of a one-way carry.
    const lane = trafficCapacity(back.roads, before, 0, FORWARD);
    ok(state, command("UpgradeRoad", withEnds(state.roads, { segments: [before], type: "oneWay" })));
    expect(lane).toBeGreaterThan(0);
    expect(trafficCapacity(state.roads, before, 0, FORWARD)).toBe(2 * lane);
  });
});
