// M6-11 (#1065): the bike's rows of the travel table on hand-built roads. A
// segment costs its length over the bike's speed, times 1 plus its comfort
// penalty, by the bike lane ridden beside at the road's speed, and its hill
// penalty, by the grade climbed. Highways, ramps and tunnels are not
// ridden; a one-way only with the traffic. Rows stop at the longest ride.

import { describe, expect, it } from "vitest";
import { TRAVEL_ZONES, createBareState, step, travelTimesReady, type SimState } from "../src/index";
import { CHUNKS_PER_SIDE, CHUNK_SIZE } from "../src/chunks";
import { roadTypeIndex } from "../src/roads/balance";
import { LEVEL_TUNNEL, NONE, addNode, addSegment, type RoadNetwork } from "../src/roads/network";
import { ROUTING_BALANCE } from "../src/roads/routing";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { comfortPenalty, hillPenalty } from "../src/traffic/cycling";
import { MODE_CYCLING, MODES, NOT_OFFERED, bikeScale, splitPairModes, type ModeSplitter } from "../src/traffic/modes";
import { STREET_SECONDS_PER_METRE, TRAFFIC_ZONES, type TrafficZones } from "../src/traffic/zones";
import { NO_ROUTE_SECONDS, bikeZoneSources, markRoadsChanged, zoneRideTime, zoneTravelTime } from "../src/travel-times";

const C = TRAFFIC_BALANCE.modes.cycling;
const speed = C.speed.value;
const STREET_KMH = 50;
const AVENUE_KMH = 60;

/** The travel zone of column `i` and row `j`, and its middle. */
const zone = (i: number, j: number): number => j * CHUNKS_PER_SIDE + i;
const middle = (i: number): number => (i + 0.5) * CHUNK_SIZE;

/** A node at the middle of zone (`i`, `j`), `dx` and `dz` off it, `height` up. */
function at(net: RoadNetwork, i: number, j: number, height = 0, dx = 0, dz = 0): number {
  return addNode(net, middle(i) + dx, middle(j) + dz, height);
}

function road(net: RoadNetwork, a: number, b: number, type: string, level?: number): void {
  addSegment(net, a, b, level === undefined ? { type: roadTypeIndex(type) } : { type: roadTypeIndex(type), level });
}

/** Seconds riding between two zones, as the table holds them: rounded to the second. */
const ride = (state: SimState, from: number, to: number): number | null => zoneRideTime(state, from, to);

describe("the travel table's bike rows (M6-11)", () => {
  it("costs a flat street its length over the speed, times 1 plus the street's comfort penalty, both ways", () => {
    const state = createBareState(1);
    const net = state.roads;
    road(net, at(net, 2, 2), at(net, 4, 2), "street");
    expect(ride(state, zone(2, 2), zone(4, 2))).toBeCloseTo((1000 / speed) * (1 + comfortPenalty("none", STREET_KMH)), 0);
    expect(ride(state, zone(4, 2), zone(2, 2))).toBe(ride(state, zone(2, 2), zone(4, 2)));
    // The car's rows are as they were.
    expect(zoneTravelTime(state, zone(2, 2), zone(4, 2))).not.toBeNull();
  });

  it("takes an avenue with protected lanes over a shorter avenue with none", () => {
    const state = createBareState(1);
    const net = state.roads;
    const a = at(net, 2, 2);
    const b = at(net, 4, 2);
    road(net, a, b, "avenue");
    // Round by a node 600 m from each: 1,200 m on avenues with protected lanes.
    const c = at(net, 3, 2, 0, 0, -Math.sqrt(600 * 600 - 500 * 500));
    road(net, a, c, "avenueBike");
    road(net, c, b, "avenueBike");
    expect(comfortPenalty("protected", AVENUE_KMH)).toBeLessThan(comfortPenalty("none", AVENUE_KMH));
    const seconds = ride(state, zone(2, 2), zone(4, 2)) ?? Infinity;
    expect(seconds).toBeCloseTo((1200 / speed) * (1 + comfortPenalty("protected", AVENUE_KMH)), 0);
    expect(seconds).toBeLessThan((1000 / speed) * (1 + comfortPenalty("none", AVENUE_KMH)));
  });

  it("costs a steep street more than a flat one, uphill only", () => {
    const flat = createBareState(1);
    road(flat.roads, at(flat.roads, 2, 2), at(flat.roads, 3, 2), "street");
    const steep = createBareState(1);
    road(steep.roads, at(steep.roads, 2, 2, 0), at(steep.roads, 3, 2, 40), "street");
    expect(hillPenalty(40 / 500)).toBeGreaterThan(0);
    const up = ride(steep, zone(2, 2), zone(3, 2)) ?? Infinity;
    expect(up).toBeGreaterThan(ride(flat, zone(2, 2), zone(3, 2)) ?? Infinity);
    expect(up).toBeCloseTo((500 / speed) * (1 + comfortPenalty("none", STREET_KMH) + hillPenalty(0.08)), 0);
    // Down the same hill costs what the flat does.
    expect(ride(steep, zone(3, 2), zone(2, 2))).toBe(ride(flat, zone(3, 2), zone(2, 2)));
  });

  it("rides no highway, ramp or tunnel, and a one-way and a ring only with the traffic", () => {
    for (const [type, level] of [["highway", undefined], ["highwayRamp", undefined], ["street", LEVEL_TUNNEL]] as const) {
      const state = createBareState(1);
      road(state.roads, at(state.roads, 2, 2), at(state.roads, 3, 2), type, level);
      expect(ride(state, zone(2, 2), zone(3, 2)), `${type} ${level ?? ""}`).toBeNull();
      expect(bikeZoneSources(state)[zone(2, 2)], `${type}: no bike source`).toBe(NONE);
      // The car still drives it.
      expect(zoneTravelTime(state, zone(2, 2), zone(3, 2)), type).not.toBeNull();
    }
    const oneWay = createBareState(1);
    road(oneWay.roads, at(oneWay.roads, 2, 2), at(oneWay.roads, 3, 2), "oneWay");
    expect(ride(oneWay, zone(2, 2), zone(3, 2))).not.toBeNull();
    expect(ride(oneWay, zone(3, 2), zone(2, 2))).toBeNull();
    const ring = createBareState(1);
    road(ring.roads, at(ring.roads, 2, 2), at(ring.roads, 3, 2), "roundabout1");
    expect(ride(ring, zone(2, 2), zone(3, 2))).toBeCloseTo((500 / speed) * (1 + comfortPenalty("none", STREET_KMH)), 0);
    expect(ride(ring, zone(3, 2), zone(2, 2))).toBeNull();
  });

  it("stops at the longest ride, and gives nothing within one zone", () => {
    const longest = C.longestRideMetres.value;
    const state = createBareState(1);
    const net = state.roads;
    // 4,500 m and then 1,000 m more, with protected lanes all the way.
    const a = at(net, 1, 1);
    const b = at(net, 10, 1);
    const c = at(net, 12, 1);
    road(net, a, b, "avenueBike");
    road(net, b, c, "avenueBike");
    expect(4500 * (1 + comfortPenalty("protected", AVENUE_KMH))).toBeLessThan(longest);
    expect(5500 * (1 + comfortPenalty("protected", AVENUE_KMH))).toBeGreaterThan(longest);
    expect(ride(state, zone(1, 1), zone(10, 1))).not.toBeNull();
    expect(ride(state, zone(1, 1), zone(12, 1))).toBeNull();
    expect(ride(state, zone(1, 1), zone(1, 1))).toBeNull();
    // The drive is not cut short.
    expect(zoneTravelTime(state, zone(1, 1), zone(12, 1))).not.toBeNull();
  });

  it("builds the same bike rows over ticks after a change of roads as a city built afresh", () => {
    const was = ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick;
    ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = 20;
    try {
      /** A hilly grid of streets, one row with painted lanes, and avenues down it. */
      const town = (): { state: SimState; ids: number[] } => {
        const state = createBareState(1);
        const net = state.roads;
        const ids: number[] = [];
        for (let j = 0; j < 4; j++) for (let i = 0; i < 6; i++) ids.push(at(net, 2 + i, 2 + j, 5 * i));
        for (let j = 0; j < 4; j++) {
          for (let i = 0; i < 6; i++) {
            if (i + 1 < 6) road(net, ids[j * 6 + i] ?? 0, ids[j * 6 + i + 1] ?? 0, j === 1 ? "streetBike" : "street");
            if (j + 1 < 4) road(net, ids[j * 6 + i] ?? 0, ids[(j + 1) * 6 + i] ?? 0, "avenue");
          }
        }
        return { state, ids };
      };
      const { state, ids } = town();
      const before = ride(state, zone(2, 2), zone(4, 3)) ?? Infinity;
      expect(before).toBeLessThan(Infinity);
      // A diagonal avenue with protected lanes, built while the table stands.
      road(state.roads, ids[0] ?? 0, ids[8] ?? 0, "avenueBike");
      markRoadsChanged(state);
      step(state);
      expect(travelTimesReady(state)).toBe(false);
      let steps = 0;
      while (!travelTimesReady(state)) {
        step(state);
        if (++steps > 10_000) throw new Error("never ready");
      }
      const fresh = town();
      road(fresh.state.roads, fresh.ids[0] ?? 0, fresh.ids[8] ?? 0, "avenueBike");
      const answers = (s: SimState): (number | null)[] => {
        const out: (number | null)[] = [];
        for (let a = 0; a < TRAVEL_ZONES; a++) for (let b = 0; b < TRAVEL_ZONES; b++) if (a !== b) out.push(zoneRideTime(s, a, b));
        return out;
      };
      expect(answers(state)).toEqual(answers(fresh.state));
      expect(bikeZoneSources(state)).toEqual(bikeZoneSources(fresh.state));
      expect(ride(state, zone(2, 2), zone(4, 3)) ?? Infinity).toBeLessThan(before);
    } finally {
      ROUTING_BALANCE.travelTimes.rebuildSettlesPerTick = was;
    }
  });
});

describe("the bike in the split (M6-11)", () => {
  /** A splitter for zones 0 and 1, `metres` apart along the streets, in travel zones 0 and 1, riding at `pace` seconds a metre from zone 0, and `tableSeconds` between the travel zones. */
  function splitter(metres: number, pace: number, tableSeconds = NO_ROUTE_SECONDS): ModeSplitter {
    const zones = { centreX: new Float64Array(TRAFFIC_ZONES), centreZ: new Float64Array(TRAFFIC_ZONES) } as TrafficZones;
    zones.centreX[1] = metres / TRAFFIC_BALANCE.modes.detourFactor.value;
    const travelOf = new Int32Array(TRAFFIC_ZONES);
    travelOf[1] = 1;
    const travelTable = new Uint16Array(2 * TRAVEL_ZONES * TRAVEL_ZONES).fill(NO_ROUTE_SECONDS);
    travelTable[TRAVEL_ZONES * TRAVEL_ZONES + 1] = tableSeconds;
    return {
      zones,
      travelOf,
      travelTable,
      travelSources: new Int32Array(2 * TRAVEL_ZONES).fill(NONE),
      localPerMetre: new Float64Array(TRAVEL_ZONES).fill(STREET_SECONDS_PER_METRE),
      bikePerMetre: new Float64Array(TRAVEL_ZONES).fill(pace),
      parkSeconds: new Float64Array(TRAFFIC_ZONES).fill(300),
      parkPrice: new Float64Array(TRAFFIC_ZONES),
      fare: 1,
    };
  }
  const bikeShare = (s: ModeSplitter, o = 0, d = 1): number => {
    const out = new Uint16Array(3 * MODES.length);
    splitPairModes(s, o, d, NOT_OFFERED, out);
    return out[MODE_CYCLING] ?? 0;
  };

  it("gives a quicker short ride a larger share, none where no bike rides from the origin, and little within one zone", () => {
    const metres = 1500;
    const plain = (1 + comfortPenalty("none", STREET_KMH)) / speed;
    const kept = (1 + comfortPenalty("protected", STREET_KMH)) / speed;
    expect(bikeShare(splitter(metres, kept))).toBeGreaterThan(bikeShare(splitter(metres, plain)));
    expect(bikeShare(splitter(metres, Infinity))).toBe(0);
    // Within one zone the ride is the walk's few metres, and its ends make it dearer than the walk.
    expect(bikeShare(splitter(metres, kept), 0, 0)).toBeGreaterThan(0);
    expect(bikeShare(splitter(metres, kept), 0, 0)).toBeLessThan(50);
  });

  it("reads a longer ride from the table's bike row, and none past the longest ride", () => {
    const metres = 3000;
    const quick = Math.round((metres / speed) * 1.05);
    const slow = Math.round((metres / speed) * 1.6);
    expect(bikeShare(splitter(metres, 1 / speed, quick))).toBeGreaterThan(bikeShare(splitter(metres, 1 / speed, slow)));
    expect(bikeShare(splitter(metres, 1 / speed))).toBe(0);
    expect(bikeScale((C.longestRideMetres.value + 1) / speed)).toBe(0);
  });

  it("changes little for a pair 8 km apart, whatever its lanes: past the longest ride, the bike is not offered", () => {
    const metres = 8000;
    expect(bikeShare(splitter(metres, 1 / speed, Math.round(metres / speed)))).toBe(0);
    expect(bikeShare(splitter(metres, 1 / speed, Math.round((metres / speed) * (1 + comfortPenalty("none", AVENUE_KMH)))))).toBe(0);
  });

  it("fades out over the last stretch of the longest ride, with no step", () => {
    const longest = C.longestRideMetres.value;
    const fade = C.rideFadeMetres.value;
    expect(bikeScale((longest - fade - 1) / speed)).toBe(1);
    expect(bikeScale((longest - fade / 2) / speed)).toBeCloseTo(0.5, 6);
    expect(bikeScale((longest - 1) / speed)).toBeGreaterThan(0);
    expect(bikeScale((longest - 1) / speed)).toBeLessThan(0.01);
  });
});
