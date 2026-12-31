// M6-11 (#1065): the bike's search on hand-built roads. A segment costs its
// length over the bike's speed, times 1 plus its comfort penalty, by the
// bike lane ridden beside at the road's speed, and its hill penalty, by the
// grade climbed. Highways, ramps and tunnels are not ridden; a one-way only
// with the traffic.

import { describe, expect, it } from "vitest";
import { roadTypeIndex } from "../src/roads/balance";
import { LEVEL_GROUND, LEVEL_TUNNEL, NETWORK_ROAD, SEG_ALIVE } from "../src/roads/network";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { CyclingSearch, comfortPenalty, cyclingNetworkOf, hillPenalty, type CyclingInput } from "../src/traffic/cycling";
import { MODE_CYCLING, MODES, NOT_OFFERED, bikeScale, splitPairModes, type ModeSplitter } from "../src/traffic/modes";
import { STREET_SECONDS_PER_METRE, TRAFFIC_ZONES, type TrafficZones } from "../src/traffic/zones";

const C = TRAFFIC_BALANCE.modes.cycling;

interface Road {
  a: number;
  b: number;
  type: string;
  length: number;
  level?: number;
}

/** A network of `heights.length` nodes and `roads`, with zone `k` joined at node `joins[k]`, right at its centre. */
function town(heights: number[], roads: Road[], joins: number[]): { input: CyclingInput; zones: TrafficZones } {
  const n = roads.length;
  const input: CyclingInput = {
    typeClass: new Uint8Array(0),
    typeSlots: new Uint8Array(0),
    typeNumber: new Int32Array(0),
    nodeHeight: Float64Array.from(heights),
    segA: Int32Array.from(roads, (r) => r.a),
    segB: Int32Array.from(roads, (r) => r.b),
    segType: Uint8Array.from(roads, (r) => roadTypeIndex(r.type)),
    segNetwork: new Uint8Array(n).fill(NETWORK_ROAD),
    segLevelA: Uint8Array.from(roads, (r) => r.level ?? LEVEL_GROUND),
    segLevelB: Uint8Array.from(roads, (r) => r.level ?? LEVEL_GROUND),
    segFlags: new Uint8Array(n).fill(SEG_ALIVE),
    segLength: Float64Array.from(roads, (r) => r.length),
  };
  const first = new Int32Array(TRAFFIC_ZONES + 1);
  for (let z = 0; z < TRAFFIC_ZONES; z++) first[z + 1] = (first[z] ?? 0) + (z < joins.length ? 1 : 0);
  const zones = {
    buildingZone: new Int32Array(0),
    buildings: new Int32Array(TRAFFIC_ZONES),
    centreX: new Float64Array(TRAFFIC_ZONES),
    centreZ: new Float64Array(TRAFFIC_ZONES),
    outside: new Uint8Array(TRAFFIC_ZONES),
    first,
    node: Int32Array.from(joins),
    weight: new Int32Array(joins.length).fill(1),
    startSeconds: new Float64Array(joins.length),
  } as TrafficZones;
  return { input, zones };
}

/** Seconds riding from zone `o` to zone `d`. */
function ride(t: { input: CyclingInput; zones: TrafficZones }, o: number, d: number): number {
  const search = new CyclingSearch(cyclingNetworkOf(t.input, t.zones));
  search.from(o);
  return search.secondsTo(d);
}

const speed = C.speed.value;

describe("the bike's search (M6-11)", () => {
  it("costs a flat street its length over the speed, times 1 plus the street's comfort penalty", () => {
    const t = town([0, 0], [{ a: 0, b: 1, type: "street", length: 900 }], [0, 1]);
    expect(ride(t, 0, 1)).toBeCloseTo((900 / speed) * (1 + comfortPenalty("none", 50)), 0);
    expect(ride(t, 1, 0)).toBeCloseTo(ride(t, 0, 1), 6);
  });

  it("takes an avenue with protected lanes over a shorter avenue with none", () => {
    // Zone 0 at node 0, zone 1 at node 1: straight down an avenue of 1,000 m, or 1,200 m round by node 2 on avenues with bike lanes.
    const t = town(
      [0, 0, 0],
      [
        { a: 0, b: 1, type: "avenue", length: 1000 },
        { a: 0, b: 2, type: "avenueBike", length: 600 },
        { a: 2, b: 1, type: "avenueBike", length: 600 },
      ],
      [0, 1],
    );
    expect(comfortPenalty("protected", 60)).toBeLessThan(comfortPenalty("none", 60));
    const seconds = ride(t, 0, 1);
    expect(seconds).toBeCloseTo((1200 / speed) * (1 + comfortPenalty("protected", 60)), 0);
    expect(seconds).toBeLessThan((1000 / speed) * (1 + comfortPenalty("none", 60)));
    // A painted half lane on a street beats a plain street a little shorter, too.
    const painted = town(
      [0, 0, 0],
      [
        { a: 0, b: 1, type: "street", length: 1000 },
        { a: 0, b: 2, type: "streetBike", length: 520 },
        { a: 2, b: 1, type: "streetBike", length: 520 },
      ],
      [0, 1],
    );
    expect(ride(painted, 0, 1)).toBeCloseTo((1040 / speed) * (1 + comfortPenalty("painted", 50)), 0);
  });

  it("costs a steep street more than a flat one, uphill only", () => {
    const flat = town([0, 0], [{ a: 0, b: 1, type: "street", length: 500 }], [0, 1]);
    const steep = town([0, 40], [{ a: 0, b: 1, type: "street", length: 500 }], [0, 1]);
    expect(hillPenalty(40 / 500)).toBeGreaterThan(0);
    expect(ride(steep, 0, 1)).toBeGreaterThan(ride(flat, 0, 1));
    expect(ride(steep, 0, 1)).toBeCloseTo((500 / speed) * (1 + comfortPenalty("none", 50) + hillPenalty(0.08)), 0);
    // Down the same hill costs what the flat does.
    expect(ride(steep, 1, 0)).toBeCloseTo(ride(flat, 1, 0), 6);
    // A hill round the side beats a climb straight over it.
    const round = town(
      [0, 60, 0, 0],
      [
        { a: 0, b: 1, type: "street", length: 400 },
        { a: 1, b: 2, type: "street", length: 400 },
        { a: 0, b: 3, type: "street", length: 600 },
        { a: 3, b: 2, type: "street", length: 600 },
      ],
      [0, 2],
    );
    expect(ride(round, 0, 1)).toBeCloseTo((1200 / speed) * (1 + comfortPenalty("none", 50)), 0);
  });

  it("rides no highway, ramp or tunnel, and a one-way only with the traffic", () => {
    expect(ride(town([0, 0], [{ a: 0, b: 1, type: "highway", length: 500 }], [0, 1]), 0, 1)).toBe(Infinity);
    expect(ride(town([0, 0], [{ a: 0, b: 1, type: "highwayRamp", length: 500 }], [0, 1]), 0, 1)).toBe(Infinity);
    expect(ride(town([0, 0], [{ a: 0, b: 1, type: "street", length: 500, level: LEVEL_TUNNEL }], [0, 1]), 0, 1)).toBe(Infinity);
    const oneWay = town([0, 0], [{ a: 0, b: 1, type: "oneWay", length: 500 }], [0, 1]);
    expect(ride(oneWay, 0, 1)).toBeLessThan(Infinity);
    expect(ride(oneWay, 1, 0)).toBe(Infinity);
    // A ring with the traffic, as a street with no bike lane.
    const ring = town([0, 0], [{ a: 0, b: 1, type: "roundabout1", length: 100 }], [0, 1]);
    expect(ride(ring, 0, 1)).toBeCloseTo((100 / speed) * (1 + comfortPenalty("none", 50)), 0);
    expect(ride(ring, 1, 0)).toBe(Infinity);
  });

  it("stops at the longest ride, and the zone it starts from is not a ride", () => {
    const longest = C.longestRideMetres.value;
    const t = town([0, 0, 0], [{ a: 0, b: 1, type: "avenueBike", length: longest - 100 }, { a: 1, b: 2, type: "avenueBike", length: 200 }], [0, 1, 2]);
    expect(ride(t, 0, 1)).toBeLessThan(Infinity);
    expect(ride(t, 0, 2)).toBe(Infinity);
    expect(ride(t, 0, 0)).toBe(Infinity);
  });

  it("adds the ride between a zone's centre and its join at each end", () => {
    const t = town([0, 0], [{ a: 0, b: 1, type: "avenueBike", length: 1000 }], [0, 1]);
    t.zones.startSeconds[0] = 100 * STREET_SECONDS_PER_METRE;
    t.zones.startSeconds[1] = 50 * STREET_SECONDS_PER_METRE;
    expect(ride(t, 0, 1)).toBeCloseTo((1000 / speed) * (1 + comfortPenalty("protected", 60)) + 150 / speed, 0);
  });
});

describe("the bike in the split (M6-11)", () => {
  /** A splitter for two zones `metres` apart, with a fixed drive and no parking. */
  function splitter(metres: number): ModeSplitter {
    const zones = { centreX: new Float64Array(TRAFFIC_ZONES), centreZ: new Float64Array(TRAFFIC_ZONES) } as TrafficZones;
    zones.centreX[1] = metres / TRAFFIC_BALANCE.modes.detourFactor.value;
    return {
      zones,
      travelOf: new Int32Array(TRAFFIC_ZONES),
      travelTable: new Uint16Array(0),
      travelSources: new Int32Array(0),
      localPerMetre: new Float64Array(TRAFFIC_ZONES).fill(STREET_SECONDS_PER_METRE),
      parkSeconds: new Float64Array(TRAFFIC_ZONES).fill(300),
      parkPrice: new Float64Array(TRAFFIC_ZONES),
    };
  }
  const bikeShare = (metres: number, seconds: number): number => {
    const out = new Uint16Array(3 * MODES.length);
    splitPairModes(splitter(metres), 0, 1, NOT_OFFERED, seconds, out);
    return out[MODE_CYCLING] ?? 0;
  };

  it("gives a quicker ride a larger share, and none past the longest ride", () => {
    const metres = 3000;
    const painted = (metres / speed) * (1 + comfortPenalty("none", 50));
    const kept = (metres / speed) * (1 + comfortPenalty("protected", 50));
    expect(bikeShare(metres, kept)).toBeGreaterThan(bikeShare(metres, painted));
    expect(bikeShare(metres, NOT_OFFERED)).toBe(0);
    expect(bikeScale((C.longestRideMetres.value + 1) / speed)).toBe(0);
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
