import { describe, expect, it } from "vitest";
import { TRAFFIC_BALANCE, checkTrafficBalance } from "../src/traffic/balance";
import { MODES, MODE_BUS, MODE_CYCLING, MODE_DRIVING, MODE_WALKING, NOT_OFFERED, SHARE_UNITS, modeSplitterOf, parkingAt, splitPair, splitPairBands, splitShares, type ModeSplitter } from "../src/traffic/modes";
import { TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, type TrafficZones } from "../src/traffic/zones";
import trafficJson from "../balance/traffic.json";
import { ECONOMY } from "../src/economy/balance";

// M6-07: the split between modes, on its own and on a row of zones made by
// hand, each zone's centre in the middle of its square, with no travel
// table, so every drive is read along the streets at street speed.

const M = TRAFFIC_BALANCE.modes;

function costs(driving: number, walking: number, bus = NOT_OFFERED, cycling = NOT_OFFERED): Float64Array {
  const c = new Float64Array(MODES.length);
  c[MODE_DRIVING] = driving;
  c[MODE_BUS] = bus;
  c[MODE_CYCLING] = cycling;
  c[MODE_WALKING] = walking;
  return c;
}

function shares(cost: Float64Array): Uint16Array {
  const out = new Uint16Array(MODES.length);
  splitShares(cost, out);
  return out;
}

const sum = (s: Uint16Array): number => s.reduce((a, b) => a + b, 0);

/** Every zone's centre in the middle of its square, with no travel table, and `people` living and working in each zone. */
function splitter(people: (zone: number) => number = () => 0): ModeSplitter {
  const centreX = Float64Array.from({ length: TRAFFIC_ZONES }, (_, z) => ((z % TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE);
  const centreZ = Float64Array.from({ length: TRAFFIC_ZONES }, (_, z) => (Math.floor(z / TRAFFIC_ZONES_PER_SIDE) + 0.5) * TRAFFIC_ZONE_SIZE);
  const zones = { centreX, centreZ } as unknown as TrafficZones;
  return modeSplitterOf(zones, new Int32Array(TRAFFIC_ZONES), { travelTable: new Uint16Array(0), travelSources: new Int32Array(0), nodeX: new Float64Array(0), nodeZ: new Float64Array(0) }, Float64Array.from({ length: TRAFFIC_ZONES }, (_, z) => people(z)), ECONOMY.transit.fareCents / 100);
}

/** Zone `steps` zones east of zone `from`. */
const east = (from: number, steps: number): number => from + steps;
const ORIGIN = 20 * TRAFFIC_ZONES_PER_SIDE + 4;

function walkShare(s: ModeSplitter, o: number, d: number, band: number): number {
  const out = new Uint16Array(MODES.length);
  splitPair(s, o, d, band, out);
  expect(sum(out)).toBe(SHARE_UNITS);
  return out[MODE_WALKING] ?? 0;
}

describe("the modes' balance (M6-07)", () => {
  it("is checked: a weight of 0, a falling parking curve and an unknown field are refused", () => {
    expect(checkTrafficBalance(trafficJson)).toEqual([]);
    const bad = structuredClone(trafficJson) as unknown as { modes: Record<string, Record<string, unknown>> };
    (bad.modes["perceivedWeight"]?.["values"] as Record<string, number>)["walking"] = 0;
    (bad.modes["parking"] as Record<string, unknown>)["price"] = [0, 0, 1, 4, 3];
    (bad.modes as Record<string, unknown>)["bikeSpeed"] = 1;
    const problems = checkTrafficBalance(bad).join("\n");
    expect(problems).toContain("modes.perceivedWeight.values.walking");
    expect(problems).toContain("modes.parking's seconds and prices must never fall");
    expect(problems).toContain('modes has an unknown field "bikeSpeed"');
  });

  /** The bike's figures (M6-11): a group, its comfort and hill penalties each a group of curves with one source. */
  function cyclingFigures(group: Record<string, unknown>): [string, unknown][] {
    return Object.entries(group).filter(([name]) => !name.startsWith("_"));
  }

  it("gives every figure a source, and the walking share no US survey", () => {
    for (const [key, figure] of Object.entries(M)) {
      if (key.startsWith("_")) continue;
      // A bus's numbers (M6-08) are a group of figures, each with its own source.
      const figures = key === "bus" ? Object.entries(figure as Record<string, unknown>) : key === "cycling" ? cyclingFigures(figure as Record<string, unknown>) : [[key, figure] as const];
      for (const [name, one] of figures) expect((one as { source: string }).source.length, name).toBeGreaterThan(20);
    }
    expect(JSON.stringify(M)).not.toMatch(/NHTS|National Household Travel Survey/);
  });
});

describe("the split (M6-07)", () => {
  it("gives two modes at the same cost half each", () => {
    expect([...shares(costs(600, 600))]).toEqual([500, 0, 0, 500]);
  });

  it("gives a mode at twice the cheapest cost a small share", () => {
    const s = shares(costs(400, 800));
    expect(s[MODE_WALKING]).toBeGreaterThan(0);
    expect(s[MODE_WALKING]).toBeLessThan(150);
    expect(s[MODE_DRIVING]).toBe(SHARE_UNITS - (s[MODE_WALKING] ?? 0));
  });

  it("adds up to 1,000 exactly, the largest share taking the remainder, the lower mode on a tie", () => {
    // Three modes at one cost: 333 each, and the remainder to driving.
    expect([...shares(costs(300, 300, 300))]).toEqual([334, 333, 0, 333]);
    for (let i = 0; i < 500; i++) {
      const s = shares(costs(100 + ((i * 37) % 900), 100 + ((i * 53) % 900), i % 3 === 0 ? 100 + ((i * 71) % 900) : NOT_OFFERED));
      expect(sum(s)).toBe(SHARE_UNITS);
      if (i % 3 !== 0) expect(s[MODE_BUS]).toBe(0);
    }
  });

  it("gives a mode not offered nothing, and driving everything when none is", () => {
    expect([...shares(costs(900, NOT_OFFERED))]).toEqual([1000, 0, 0, 0]);
    expect([...shares(costs(NOT_OFFERED, NOT_OFFERED))]).toEqual([1000, 0, 0, 0]);
  });

  it("gives the same shares on a second run", () => {
    const first = Array.from({ length: 200 }, (_, i) => [...shares(costs(50 + i * 7, 2000 - i * 9))]);
    const again = Array.from({ length: 200 }, (_, i) => [...shares(costs(50 + i * 7, 2000 - i * 9))]);
    expect(again).toEqual(first);
  });

  it("falls with cost by multiplications alone, never a step", () => {
    let last = SHARE_UNITS;
    for (let walk = 100; walk <= 4000; walk += 10) {
      const s = shares(costs(400, walk))[MODE_WALKING] ?? 0;
      expect(s).toBeLessThanOrEqual(last);
      expect(last - s).toBeLessThanOrEqual(40);
      last = s;
    }
  });
});

describe("parking (M6-07)", () => {
  it("rises with the people in a zone along the curve's points, flat past the last", () => {
    const p = M.parking;
    for (let i = 0; i < p.people.length; i++) expect(parkingAt(p.people[i] ?? 0)).toEqual({ seconds: p.searchSeconds[i], price: p.price[i] });
    const mid = parkingAt(((p.people[1] ?? 0) + (p.people[2] ?? 0)) / 2);
    expect(mid.seconds).toBe(((p.searchSeconds[1] ?? 0) + (p.searchSeconds[2] ?? 0)) / 2);
    expect(parkingAt(1e9)).toEqual(parkingAt(p.people[p.people.length - 1] ?? 0));
  });
});

describe("the split of a pair of zones (M6-07)", () => {
  it("walks nearly every trip inside one zone and next door, and almost none past the longest walk", () => {
    const s = splitter();
    expect(walkShare(s, ORIGIN, ORIGIN, 1)).toBeGreaterThan(800);
    expect(walkShare(s, ORIGIN, east(ORIGIN, 1), 1)).toBeGreaterThan(500);
    const far = Math.ceil(M.longestWalkMetres.value / M.detourFactor.value / TRAFFIC_ZONE_SIZE) + 1;
    expect(walkShare(s, ORIGIN, east(ORIGIN, far), 1)).toBe(0);
    expect(walkShare(s, ORIGIN, east(ORIGIN, far - 2), 1)).toBeLessThan(50);
  });

  it("drives more from a high wealth pair than a low wealth one on the same trip", () => {
    // A destination dense enough to charge for parking, so money counts.
    const s = splitter(() => 8000);
    let rich = 0;
    let poor = 0;
    for (let steps = 1; steps <= 6; steps++) {
      const low = walkShare(s, ORIGIN, east(ORIGIN, steps), 0);
      const high = walkShare(s, ORIGIN, east(ORIGIN, steps), 2);
      expect(high, `${steps} zones`).toBeLessThanOrEqual(low);
      rich += SHARE_UNITS - high;
      poor += SHARE_UNITS - low;
    }
    expect(rich).toBeGreaterThan(poor);
  });

  it("walks more and drives less to a zone full of jobs than to an empty one the same distance away", () => {
    const busy = east(ORIGIN, 3);
    const s = splitter((z) => (z === busy ? 15000 : 0));
    // The empty zone is as far as the busy one, three zones north.
    const emptyZone = ORIGIN - 3 * TRAFFIC_ZONES_PER_SIDE;
    for (let band = 0; band < 3; band++) expect(walkShare(s, ORIGIN, busy, band)).toBeGreaterThan(walkShare(s, ORIGIN, emptyZone, band));
  });

  it("gives every band at once the shares splitPair gives each", () => {
    const s = splitter((z) => (z % 7) * 1500);
    const one = new Uint16Array(MODES.length);
    const all = new Uint16Array(6);
    for (let steps = 0; steps <= 14; steps++) {
      for (const d of [east(ORIGIN, steps), ORIGIN - steps * TRAFFIC_ZONES_PER_SIDE + steps]) {
        splitPairBands(s, ORIGIN, d, all);
        for (let band = 0; band < 3; band++) {
          splitPair(s, ORIGIN, d, band, one);
          expect([all[2 * band], all[2 * band + 1]], `${steps} zones, band ${band}`).toEqual([one[MODE_DRIVING], one[MODE_WALKING]]);
        }
      }
    }
  });

  it("falls with distance", () => {
    const s = splitter();
    let last = SHARE_UNITS;
    for (let steps = 0; steps <= 10; steps++) {
      const w = walkShare(s, ORIGIN, east(ORIGIN, steps), 1);
      expect(w, `${steps} zones`).toBeLessThanOrEqual(last);
      last = w;
    }
  });
});
