// M5.6-02 (#813): a road type's numbers come from its class and its row of
// slots, so a type a player builds works exactly as a built-in one does.

import { describe, expect, it } from "vitest";
import {
  CELL_NO_SIDEWALK,
  ROAD_BALANCE,
  ROAD_TYPES,
  ZONING_BALANCE,
  buildingIdLimit,
  cellAt,
  cellStatuses,
  createState,
  deriveRoadType,
  isBuilding,
  junctionOfTypes,
  parseSlot,
  planRoad,
  roadEffects,
  roadRowProblems,
  roadTypeIndex,
  step,
  type Command,
  type RoadNumbers,
  type RoadType,
  type SimState,
  type Slot,
} from "../src/index";
import { checkRoadBalance, escalate, type BalancePrice } from "../src/roads/balance";
import { CELL_OPEN } from "../src/zoning/cell-index";
import { directionLanes } from "../src/traffic/traffic";
import { terrainOf } from "../src/terrain/cache";
import { submit } from "./seen-ends";
import { FULL_DEMAND, holdDemand } from "./demand-helper";

const row = (...spellings: string[]): Slot[] =>
  spellings.map((s) => {
    const slot = parseSlot(s);
    if (!slot) throw new Error(`no slot ${s}`);
    return slot;
  });

/** Every built-in type as it was before this issue, from roads.json and traffic.json on main. */
const BEFORE = {
  street: { lanes: 2, oneWay: false, speedKmh: 50, capacityPerLane: 800, maxSlope: 0.16, minCurveRadius: 12, zonable: true, signals: false, priority: true, merge: false, joinsZones: true },
  avenue: { lanes: 4, oneWay: false, speedKmh: 60, capacityPerLane: 900, maxSlope: 0.13, minCurveRadius: 25, zonable: true, signals: true, priority: false, merge: false, joinsZones: true },
  oneWay: { lanes: 2, oneWay: true, speedKmh: 50, capacityPerLane: 800, maxSlope: 0.16, minCurveRadius: 12, zonable: true, signals: false, priority: true, merge: false, joinsZones: true },
  highway: { lanes: 6, oneWay: false, speedKmh: 100, capacityPerLane: 2000, maxSlope: 0.13, minCurveRadius: 25, zonable: false, signals: false, priority: false, merge: true, joinsZones: false },
  highwayRamp: { lanes: 1, oneWay: true, speedKmh: 60, capacityPerLane: 1800, maxSlope: 0.16, minCurveRadius: 12, zonable: false, signals: false, priority: true, merge: true, joinsZones: false },
} as const;

/** Each built-in type's prices a metre before this issue, in 2026 dollars: build, demolition. */
const PRICES_BEFORE = {
  street: { build: 1907, demolition: 300 },
  avenue: { build: 3814, demolition: 540 },
  oneWay: { build: 1907, demolition: 240 },
  highway: { build: 18000, demolition: 900 },
  highwayRamp: { build: 3000, demolition: 240 },
} as const;

const typeOf = (id: string): RoadType => ROAD_TYPES[roadTypeIndex(id)] as RoadType;

describe("the built-in types, from their slots", () => {
  it("are a name, a class and a row in roads.json, and nothing else", () => {
    for (const type of ROAD_BALANCE.types) expect(Object.keys(type).sort()).toEqual(["class", "id", "name", "slots"]);
  });

  it.each(Object.keys(BEFORE))("%s keeps its lanes, direction, speed, capacity, grade, radius, zoning and junction rule", (id) => {
    expect(typeOf(id)).toMatchObject(BEFORE[id as keyof typeof BEFORE]);
  });

  it.each(Object.keys(PRICES_BEFORE))("%s keeps its price within a tenth, and its demolition follows its width", (id) => {
    const type = typeOf(id);
    const before = PRICES_BEFORE[id as keyof typeof PRICES_BEFORE];
    expect(type.buildCostPerMetre / before.build).toBeGreaterThanOrEqual(1);
    expect(type.buildCostPerMetre / before.build).toBeLessThan(1.1);
    expect(type.demolitionCostPerMetre).toBe(30 * type.width);
  });

  it("moves demolition by the widths: a street up a fifth, a one-way and a ramp up a half, a highway down a fifth", () => {
    expect(typeOf("street").demolitionCostPerMetre / PRICES_BEFORE.street.demolition).toBeCloseTo(1.2, 9);
    expect(typeOf("oneWay").demolitionCostPerMetre / PRICES_BEFORE.oneWay.demolition).toBeCloseTo(1.5, 9);
    expect(typeOf("highwayRamp").demolitionCostPerMetre / PRICES_BEFORE.highwayRamp.demolition).toBeCloseTo(1.5, 9);
    expect(typeOf("highway").demolitionCostPerMetre / PRICES_BEFORE.highway.demolition).toBeCloseTo(0.8, 9);
    expect(typeOf("avenue").demolitionCostPerMetre).toBe(PRICES_BEFORE.avenue.demolition);
  });

  it("derives the same numbers again from the same class and row", () => {
    for (const type of ROAD_TYPES) {
      const again = deriveRoadType(type.class, type.slots);
      expect({ ...type, id: undefined, name: undefined, index: undefined }).toEqual({ ...again, id: undefined, name: undefined, index: undefined });
    }
  });
});

describe("rows no built-in type has", () => {
  it("one lane each way on 18 m, with parking either side: a medium road, so signals", () => {
    const t = deriveRoadType("medium", row("sidewalk", "parking", "lane-backward", "lane-forward", "parking", "sidewalk"));
    expect(t).toMatchObject({ kind: "road", width: 18, lanes: 2, oneWay: false, speedKmh: 60, capacityPerLane: 900, zoneLeft: true, zoneRight: true, signals: true, priority: false, merge: false });
    // Two lanes, two parking lanes and two sidewalks: dearer than a street, cheaper than an avenue.
    expect(t.buildCostPerMetre).toBeGreaterThan(typeOf("street").buildCostPerMetre);
    expect(t.buildCostPerMetre).toBeLessThan(typeOf("avenue").buildCostPerMetre);
  });

  it("three lanes one way on 12 m: a one-way that signals, since it has three lanes", () => {
    const t = deriveRoadType("small", row("sidewalk-half", "lane-forward", "lane-forward", "lane-forward", "sidewalk-half"));
    expect(t).toMatchObject({ kind: "road", width: 12, lanes: 3, oneWay: true, speedKmh: 50, zonable: true, signals: true, priority: false });
  });

  it("a highway on 18 m: the highway's numbers in the medium class, a merge type only, never zoned", () => {
    const t = deriveRoadType("medium", row("shoulder-half", "highwayLane-backward", "highwayLane-backward", "median", "highwayLane-forward", "highwayLane-forward", "shoulder-half"));
    expect(t).toMatchObject({ kind: "highway", width: 18, lanes: 4, oneWay: false, speedKmh: 100, capacityPerLane: 2000, zonable: false, merge: true, signals: false, priority: false, joinsZones: false });
  });

  it("prices a row as the sum of its slots, each half at its own price", () => {
    const sidewalks = deriveRoadType("small", row("sidewalk-half", "lane-forward", "lane-forward", "lane-forward", "sidewalk-half"));
    const verges = deriveRoadType("small", row("verge-half", "lane-forward", "lane-forward", "lane-forward", "verge-half"));
    const p = ROAD_BALANCE.slotPrices;
    const esc = (price: BalancePrice) => escalate(price, ROAD_BALANCE.escalation);
    expect(sidewalks.buildCostPerMetre - verges.buildCostPerMetre).toBe(2 * (esc(p.sidewalk.half as BalancePrice) - esc(p.verge.half as BalancePrice)));
    expect(verges.buildCostPerMetre).toBe(3 * esc(p.lane.whole) + 2 * esc(p.verge.half as BalancePrice));
  });
});

describe("zoning needs a sidewalk", () => {
  it("zones both sides of a road with two sidewalks, one side of a road with one, and neither with verges outside", () => {
    expect(deriveRoadType("small", row("sidewalk", "lane-backward", "lane-forward", "sidewalk"))).toMatchObject({ zoneLeft: true, zoneRight: true, zonable: true });
    expect(deriveRoadType("small", row("sidewalk", "lane-backward", "lane-forward", "shoulder"))).toMatchObject({ zoneLeft: true, zoneRight: false, zonable: true });
    expect(deriveRoadType("small", row("shoulder", "lane-backward", "lane-forward", "sidewalk"))).toMatchObject({ zoneLeft: false, zoneRight: true, zonable: true });
    expect(deriveRoadType("small", row("verge", "lane-backward", "lane-forward", "verge"))).toMatchObject({ zoneLeft: false, zoneRight: false, zonable: false });
    // A sidewalk inside the edge does not count: the outermost slot does.
    expect(deriveRoadType("medium", row("verge", "sidewalk", "lane-backward", "lane-forward", "sidewalk", "verge"))).toMatchObject({ zonable: false });
  });

  it("never zones a highway or a ramp, whatever their slots", () => {
    expect(deriveRoadType("small", row("sidewalk", "highwayLane-backward", "highwayLane-forward", "sidewalk"))).toMatchObject({ kind: "highway", zonable: false });
    expect(deriveRoadType("small", row("sidewalk", "shoulder", "rampLane-forward", "sidewalk"))).toMatchObject({ kind: "highwayRamp", zonable: false });
  });
});

describe("rows the sim refuses", () => {
  it("a highway ramp outside the small class", () => {
    expect(roadRowProblems("medium", row("shoulder", "shoulder", "rampLane-forward", "rampLane-forward", "shoulder", "shoulder"))).toEqual(["a highway ramp comes in the small class only"]);
    expect(() => deriveRoadType("medium", row("shoulder", "shoulder", "rampLane-forward", "rampLane-forward", "shoulder", "shoulder"))).toThrow(/small class only/);
  });

  it("a row that mixes lane kinds, and one whose lanes all run backward", () => {
    expect(roadRowProblems("small", row("sidewalk", "lane-backward", "highwayLane-forward", "sidewalk"))).toContain("every lane of a road must be of one kind");
    expect(roadRowProblems("small", row("sidewalk", "lane-backward", "lane-backward", "sidewalk"))).toEqual(["a one-way's lanes run forward, the way the road is drawn"]);
    expect(roadRowProblems("huge", row("sidewalk"))).toEqual(['there is no width class "huge"']);
  });

  it("a built-in type in roads.json that breaks a rule", () => {
    const data = JSON.parse(JSON.stringify(ROAD_BALANCE)) as { types: { class: string; slots: string[] }[] };
    const ramp = data.types.find((t) => t.slots.some((s) => s.startsWith("rampLane"))) as { class: string; slots: string[] };
    ramp.class = "medium";
    ramp.slots = ["shoulder", "shoulder", "rampLane-forward", "rampLane-forward", "shoulder", "shoulder"];
    expect(checkRoadBalance(data).join()).toContain("a highway ramp comes in the small class only");
  });
});

describe("the junction rule, by kind and lane count", () => {
  const small2 = deriveRoadType("small", row("sidewalk", "lane-backward", "lane-forward", "sidewalk"));
  const small1 = deriveRoadType("small", row("sidewalk", "verge", "lane-forward", "sidewalk"));
  const small3 = deriveRoadType("small", row("sidewalk-half", "lane-forward", "lane-forward", "lane-forward", "sidewalk-half"));
  const medium2 = deriveRoadType("medium", row("sidewalk", "parking", "lane-backward", "lane-forward", "parking", "sidewalk"));
  const large = deriveRoadType("large", row("sidewalk", "lane-backward", "lane-backward", "lane-backward", "lane-forward", "lane-forward", "lane-forward", "sidewalk"));
  const highway = typeOf("highway");
  const ramp = typeOf("highwayRamp");
  const cases: [string, RoadNumbers[], boolean, string][] = [
    ["three small two-lane roads", [small2, small2, small2], true, "priority"],
    ["a one-lane road among them", [small1, small2, small2], true, "priority"],
    ["a small three-lane road among them", [small3, small2, small2], true, "signals"],
    ["a medium two-lane road among them", [medium2, small2, small2], true, "signals"],
    ["a large road among them", [large, small2, small2], true, "signals"],
    ["a ramp landing on two streets", [ramp, small2, small2], true, "priority"],
    ["a ramp landing on a medium road", [ramp, medium2, small2], true, "signals"],
    ["highways and ramps", [highway, ramp, ramp], true, "merge"],
    ["highways and ramps off the ground", [highway, highway, ramp], false, "merge"],
    ["a highway and two streets", [highway, small2, small2], true, "none"],
    ["streets off the ground", [small2, small2, small2], false, "none"],
    ["two roads", [small2, small2], true, "none"],
  ];
  it.each(cases)("%s", (_name, types, ground, want) => {
    expect(junctionOfTypes(types, ground)).toBe(want);
  });

  it("gives the built-in types the junctions they had", () => {
    const [street, avenue, oneWay] = ["street", "avenue", "oneWay"].map(typeOf) as [RoadType, RoadType, RoadType];
    expect(junctionOfTypes([street, street, oneWay])).toBe("priority");
    expect(junctionOfTypes([street, avenue, oneWay])).toBe("signals");
    expect(junctionOfTypes([highway, highway, ramp])).toBe("merge");
    expect(junctionOfTypes([ramp, street, street])).toBe("priority");
  });
});

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000).
const SEED = 2026;
const R = ZONING_BALANCE.zones.findIndex((z) => z.id === "residential") + 1;
const zoneAt = (state: SimState, x: number, z: number): number => {
  const c = cellAt(state, x, z);
  return c ? (state.cells.zone[c.index] ?? 0) : 0;
};

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const c: Command = { seq: ++seq, playerId: "p1", type, payload };
  expect(submit(state, c), type).toEqual({ ok: true });
  step(state);
  while (state.pending.length > 0) step(state);
}

/**
 * Runs `body` with the street's right side, looking forward, given a
 * shoulder in place of its sidewalk, as a type the road builder (issue 07)
 * could make. No built-in type is zoned on one side only.
 */
function withOneSidedStreet<T>(body: () => T): T {
  const street = typeOf("street") as { zoneRight: boolean };
  street.zoneRight = false;
  try {
    return body();
  } finally {
    street.zoneRight = true;
  }
}

describe("lanes each way", () => {
  it("come from the lane slots, also on a road with more lanes one way", () => {
    const uneven = deriveRoadType("small", row("sidewalk-half", "lane-backward", "lane-forward", "lane-forward", "sidewalk-half"));
    expect([uneven.lanesForward, uneven.lanesBackward, uneven.oneWay]).toEqual([2, 1, false]);
    expect([directionLanes(uneven, 0), directionLanes(uneven, 1)]).toEqual([2, 1]);
    const street = typeOf("street");
    expect([directionLanes(street, 0), directionLanes(street, 1)]).toEqual([1, 1]);
    const oneWay = typeOf("oneWay");
    expect([directionLanes(oneWay, 0), directionLanes(oneWay, 1)]).toEqual([2, 0]);
  });
});

describe("a road zoned on one side only", () => {
  it("has open cells on its sidewalk's side and none on the other, and the zone tool and the grower hold", () => {
    withOneSidedStreet(() =>
      holdDemand(FULL_DEMAND, () => {
        const state = createState(SEED);
        // Drawn east, so its left is north (smaller z) and its right south.
        send(state, "BuildRoad", { from: { x: 4200, z: 4600 }, to: { x: 4500, z: 4600 }, type: "street" });
        const north = cellAt(state, 4300, 4600 - 6 - 4);
        const south = cellAt(state, 4300, 4600 + 6 + 4);
        expect(north?.status).toBe(0);
        expect(south?.status).toBe(CELL_NO_SIDEWALK);
        // A stroke over both sides zones only the open side.
        send(state, "ZoneCells", { zone: "residential", density: 1, rects: [{ from: { x: 4220, z: 4600 }, to: { x: 4460, z: 4600 }, width: 100 }] });
        expect(zoneAt(state, 4300, 4600 - 6 - 4)).toBe(R);
        expect(zoneAt(state, 4300, 4600 + 6 + 4)).toBe(0);
        while (state.tick < 3000) step(state);
        const b = state.buildings;
        let grown = 0;
        for (let id = 0; id < buildingIdLimit(b); id++) if (isBuilding(b, id)) grown++;
        expect(grown).toBeGreaterThan(0);
        // Nothing grew south of the street: its cells there are still unzoned and blocked.
        expect(cellAt(state, 4300, 4600 + 6 + 4)).toMatchObject({ status: CELL_NO_SIDEWALK });
        expect(zoneAt(state, 4300, 4600 + 6 + 4)).toBe(0);
      }),
    );
  });

  it("shows the road tool the cells of its sidewalk's side only", () => {
    const payload = { from: { x: 4200, z: 4600 }, to: { x: 4500, z: 4600 }, type: "street" };
    const preview = (): number => {
      const state = createState(SEED);
      const plan = planRoad(state.roads, terrainOf(state.seed), payload);
      if (!plan.ok) throw new Error(plan.reason);
      return roadEffects(state, plan.plan).cells.length / 8;
    };
    const both = preview();
    withOneSidedStreet(() => {
      expect(preview()).toBe(both / 2);
      const state = createState(SEED);
      send(state, "BuildRoad", payload);
      expect(cellStatuses(state).filter((s) => s === CELL_OPEN).length).toBe(both / 2);
    });
  });

  it("can be laid as a grid, whose streets have cells on their sidewalk's side only", () => {
    withOneSidedStreet(() => {
      const state = createState(SEED);
      send(state, "BuildRoadGrid", { origin: { x: 4200, z: 4500 }, along: { x: 4392, z: 4500 }, across: { x: 4200, z: 4692 }, depth: 84, width: 84, type: "street" });
      // Across a block between two of its east-west streets, each side of each street: a cell on a street's right is blocked, on its left open.
      let left = 0;
      let right = 0;
      for (let z = 4506; z < 4692; z += 4) {
        const c = cellAt(state, 4250, z);
        if (!c || c.depth !== 0) continue;
        if (c.side === 1) {
          right++;
          expect(c.status, `z ${z}`).toBe(CELL_NO_SIDEWALK);
        } else {
          left++;
          expect(c.status, `z ${z}`).not.toBe(CELL_NO_SIDEWALK);
        }
      }
      expect(left).toBeGreaterThan(0);
      expect(right).toBeGreaterThan(0);
    });
  });
});
