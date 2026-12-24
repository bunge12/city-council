// Issue #482: the traffic overlay. Its colour scale, the period picker's
// state, where it sits among the overlays, the colours the mirror writes for
// the road shaders, and the panel's breakdown of where a road's traffic
// comes from and goes to.
import { afterEach, describe, expect, it } from "vitest";
import { BACKWARD, FORWARD, OUTSIDE_DESTINATION, PERIODS, ROAD_TYPES, TRAFFIC_FIGURES, TRAFFIC_PERIODS, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, createState, step, submit, trafficCapacity, trafficIndex, type SegmentTrips, type SimState } from "@city-council/sim";
import { TRAFFIC_SCALE } from "../src/render/config";
import { DEFAULT_PERIOD, PERIOD_LABELS, isPeriod, trafficColour, trafficRatio, trafficRgb, trafficStep } from "../src/render/traffic-colours";
import { linearRgb } from "../src/render/road-geometry";
import { boundOf, headingDirection, segmentLoad, segmentWays, trafficColours } from "../src/protocol/traffic-load";
import { OVERLAYS, showsCells, toggledOverlay } from "../src/ui/overlays";
import { SHORTCUTS } from "../src/ui/shortcuts";
import { setTrafficPeriod, setTrafficSegment, toggleOverlay, useUi } from "../src/ui/store";
import { compassTo, formatReach, placeWhere, summariseTrips, zoneCorners } from "../src/ui/traffic-trips";
import { stepRanges } from "../src/ui/Traffic";

const rgb = (hex: number) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
const light = (hex: number) => {
  const [r, g, b] = rgb(hex);
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
};

describe("the traffic colour scale", () => {
  it("puts volume over capacity on the step whose start it reaches, free below half and over capacity from 1", () => {
    expect(trafficStep(0).label).toBe("free");
    expect(trafficStep(0.49).label).toBe("free");
    expect(trafficStep(0.5).label).toBe("busy");
    expect(trafficStep(0.79).label).toBe("busy");
    expect(trafficStep(0.8).label).toBe("heavy");
    expect(trafficStep(0.999).label).toBe("heavy");
    expect(trafficStep(1).label).toBe("over capacity");
    expect(trafficStep(1.49).label).toBe("over capacity");
    expect(trafficStep(1.5).label).toBe("far over capacity");
    expect(trafficStep(40).label).toBe("far over capacity");
    // Below the scale, as a road with no cars at all, it is free.
    expect(trafficStep(-1).label).toBe("free");
    for (const s of TRAFFIC_SCALE.steps) expect(trafficColour(s.from)).toBe(s.colour);
  });

  it("darkens at every step up the scale, so a fuller road never reads lighter", () => {
    const steps = TRAFFIC_SCALE.steps;
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i]?.from).toBeGreaterThan(steps[i - 1]?.from ?? Infinity);
      if (i >= 2) expect(light(steps[i]?.colour ?? 0)).toBeLessThan(light(steps[i - 1]?.colour ?? 0));
    }
    // Each step a colour of its own.
    expect(new Set(steps.map((s) => s.colour)).size).toBe(steps.length);
  });

  it("gives the shaders each step's colour in linear RGB, and the legend each step's range", () => {
    expect(trafficRgb(1.2)).toEqual(linearRgb(trafficColour(1.2)));
    expect(stepRanges().map((s) => s.range)).toEqual(["0% to 50%", "50% to 80%", "80% to 100%", "100% to 150%", "150% and over"]);
  });

  it("works out volume over capacity, and none for a road that carries nothing", () => {
    expect(trafficRatio(5400, 10800)).toBe(0.5);
    expect(trafficRatio(12, 0)).toBe(0);
  });
});

describe("the period picker's state", () => {
  afterEach(() => useUi.setState({ trafficPeriod: DEFAULT_PERIOD, trafficSegment: null, overlay: null, tool: null }));

  it("starts on the morning peak and names the four periods in order", () => {
    expect(DEFAULT_PERIOD).toBe(PERIODS.indexOf("morningPeak"));
    expect(useUi.getState().trafficPeriod).toBe(DEFAULT_PERIOD);
    expect(PERIOD_LABELS).toEqual(["Morning peak", "Midday", "Evening peak", "Night"]);
    expect(PERIOD_LABELS.length).toBe(TRAFFIC_PERIODS);
  });

  it("takes any period's index and nothing else", () => {
    setTrafficPeriod(2);
    expect(useUi.getState().trafficPeriod).toBe(2);
    for (const bad of [-1, 4, 1.5, Number.NaN]) {
      setTrafficPeriod(bad);
      expect(useUi.getState().trafficPeriod).toBe(2);
    }
    setTrafficPeriod(3);
    expect(useUi.getState().trafficPeriod).toBe(3);
    expect(isPeriod(0) && isPeriod(3) && !isPeriod(4) && !isPeriod("1")).toBe(true);
  });

  it("keeps the period when the overlay goes and comes back, and closes the road's panel with the overlay", () => {
    toggleOverlay("traffic");
    setTrafficPeriod(1);
    setTrafficSegment(7);
    expect(useUi.getState().trafficSegment).toBe(7);
    toggleOverlay("traffic");
    expect(useUi.getState().overlay).toBe(null);
    expect(useUi.getState().trafficSegment).toBe(null);
    toggleOverlay("traffic");
    expect(useUi.getState().trafficPeriod).toBe(1);
  });
});

describe("the traffic overlay among the others", () => {
  it("has its own button and key, and hides the cells, which it does not colour", () => {
    const entry = OVERLAYS.find((o) => o.id === "traffic");
    expect(entry?.colouring).toBe(null);
    expect(entry?.code).toBe("Digit7");
    const codes = SHORTCUTS.flatMap((s) => s.codes.map((c) => (s.shift === true ? `Shift ${c}` : c)));
    expect(codes.filter((c) => c === "Digit7").length).toBe(1);
    expect(new Set(codes).size).toBe(codes.length);
    expect(showsCells("traffic")).toBe(false);
    expect(showsCells("landValue")).toBe(true);
    expect(showsCells("zoning")).toBe(true);
    expect(showsCells(null)).toBe(false);
    // Turning it on puts land value away, as any overlay does.
    expect(toggledOverlay("landValue", "traffic", null)).toBe("traffic");
    expect(toggledOverlay("traffic", "traffic", "road")).toBe("zoning");
  });
});

/** A city with a street, an avenue and a one-way, and traffic figures of our own on them, as a landing leaves them. */
function trafficCity(): { state: SimState; street: number; avenue: number; oneWay: number } {
  const state = createState(2026);
  let seq = 0;
  for (const [type, z] of [
    ["street", 960],
    ["avenue", 1200],
    ["oneWay", 1440],
  ] as const) {
    const result = submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5400, z }, to: { x: 5700, z }, type } });
    expect(result.ok).toBe(true);
    step(state);
  }
  const segs = state.roads.segFlags.length;
  const live = [...Array(segs).keys()].filter((s) => ((state.roads.segFlags[s] ?? 0) & 1) !== 0);
  const street = live.find((s) => ROAD_TYPES[state.roads.segType[s] ?? 0]?.id === "street") ?? -1;
  const avenue = live.find((s) => ROAD_TYPES[state.roads.segType[s] ?? 0]?.id === "avenue") ?? -1;
  const oneWay = live.find((s) => ROAD_TYPES[state.roads.segType[s] ?? 0]?.id === "oneWay") ?? -1;
  const F = TRAFFIC_FIGURES;
  const volume = new Float64Array(segs * F);
  const set = (seg: number, period: number, dir: number, share: number) => (volume[trafficIndex(seg, period, dir)] = trafficCapacity(state.roads, seg, period, dir) * share);
  // The street a quarter full one way in the morning; the avenue over capacity from A to B in the morning and nearly empty back, the other way round in the evening (#568); the one-way busy.
  set(street, 0, FORWARD, 0.25);
  set(avenue, 0, FORWARD, 1.2);
  set(avenue, 0, BACKWARD, 0.1);
  set(avenue, 2, FORWARD, 0.1);
  set(avenue, 2, BACKWARD, 1.2);
  set(oneWay, 0, FORWARD, 0.6);
  state.traffic = { ...state.traffic, from: state.tick + 1, volume, freight: new Float64Array(segs * F), time: new Float64Array(segs * F), routed: new Float64Array(segs * F) };
  return { state, street, avenue, oneWay };
}

describe("the colours the mirror writes for the road shaders", () => {
  it("colours each side of a road by its own direction's step in the period, and leaves the road's own colour where there are no figures", () => {
    const { state, street, avenue, oneWay } = trafficCity();
    const morning = trafficColours(state, 0);
    expect(morning.segments).toBe(state.roads.segFlags.length);
    // Two texels a segment, A to B first (#568).
    const texel = (c: Float32Array, seg: number, dir = FORWARD) => Array.from(c.subarray((seg * 2 + dir) * 4, (seg * 2 + dir) * 4 + 4));
    const expectRgb = (c: Float32Array, seg: number, dir: number, ratio: number) => {
      const t = texel(c, seg, dir);
      const want = trafficRgb(ratio);
      for (let k = 0; k < 3; k++) expect(t[k]).toBeCloseTo(want[k] ?? 0, 6);
      expect(t[3]).toBe(1);
    };
    expectRgb(morning.colours, street, FORWARD, 0.25);
    // The street's other side carries nobody: its own colour.
    expect(texel(morning.colours, street, BACKWARD)).toEqual([0, 0, 0, 0]);
    expectRgb(morning.colours, avenue, FORWARD, 1.2);
    expectRgb(morning.colours, avenue, BACKWARD, 0.1);
    expect(segmentLoad(state, avenue, 0, FORWARD)?.step.label).toBe("over capacity");
    expect(segmentLoad(state, avenue, 0, BACKWARD)?.step.label).toBe("free");
    expect(segmentLoad(state, street, 0, FORWARD)?.step.label).toBe("free");
    // A one-way's one direction colours the whole road, and it has no way back.
    expectRgb(morning.colours, oneWay, FORWARD, 0.6);
    expectRgb(morning.colours, oneWay, BACKWARD, 0.6);
    expect(segmentLoad(state, oneWay, 0, BACKWARD)).toBe(null);
    const evening = trafficColours(state, 2, morning.colours);
    // The same array, written again, the avenue's sides the other way round.
    expect(evening.colours).toBe(morning.colours);
    expectRgb(evening.colours, avenue, FORWARD, 0.1);
    expectRgb(evening.colours, avenue, BACKWARD, 1.2);
    expect(segmentLoad(state, avenue, 2, BACKWARD)?.step.label).toBe("over capacity");

    // Before any landing, every road keeps its own colour.
    const none = { ...state, traffic: { ...state.traffic, from: -1 } };
    expect(Array.from(trafficColours(none, 0).colours).every((v) => v === 0)).toBe(true);
    expect(segmentLoad(none, avenue, 0, FORWARD)).toBe(null);
    // A segment a command touched since the job started reads no figures either.
    const stamp = new Float64Array(state.roads.segFlags.length);
    stamp[avenue] = state.traffic.from + 5;
    const touched = { ...state, traffic: { ...state.traffic, stamp } };
    expect(texel(trafficColours(touched, 0).colours, avenue)).toEqual([0, 0, 0, 0]);
    expect(texel(trafficColours(touched, 0).colours, avenue, BACKWARD)).toEqual([0, 0, 0, 0]);
    expect(texel(trafficColours(touched, 0).colours, street)[3]).toBe(1);
    // Nor does a road no car uses in the period, though the overlay's readout gives it as free.
    expect(texel(trafficColours(state, 1).colours, avenue)).toEqual([0, 0, 0, 0]);
    expect(segmentLoad(state, avenue, 1, FORWARD)?.step.label).toBe("free");
  });

  it("names each way a road is driven by the compass, A to B first, with its cars and capacity", () => {
    const { state, avenue, oneWay } = trafficCity();
    // Both roads run from x 5400 east to x 5700.
    const ways = segmentWays(state, avenue, 0);
    expect(ways.map((w) => w.bound)).toEqual(["eastbound", "westbound"]);
    expect(ways[0]?.volume).toBe(trafficCapacity(state.roads, avenue, 0, FORWARD) * 1.2);
    expect(ways[1]?.capacity).toBe(trafficCapacity(state.roads, avenue, 0, BACKWARD));
    expect(segmentWays(state, oneWay, 0).map((w) => w.bound)).toEqual(["eastbound"]);
    expect(boundOf(0, -10)).toBe("northbound");
    expect(boundOf(0, 10)).toBe("southbound");
    expect(boundOf(-10, 3)).toBe("westbound");
  });

  it("reads a car's direction from the road's tangent where the car is, so a hairpin's far leg reads right", () => {
    // A hairpin from A (0, 0) out east round the control point (200, 50) and back to B (0, 100): B lies due south of A.
    const roads = { segA: [0], segB: [1], nodeX: [0, 0], nodeZ: [0, 100], segCX: [200], segCZ: [50] };
    const state = { roads } as unknown as SimState;
    // Near A, A-to-B traffic heads east, away from B as the chord has it.
    expect(headingDirection(state, 0, 0, 10, 2)).toBe(FORWARD);
    expect(headingDirection(state, 0, Math.PI, 10, 2)).toBe(BACKWARD);
    // Near B it heads west, back toward the start.
    expect(headingDirection(state, 0, Math.PI, 10, 98)).toBe(FORWARD);
    expect(headingDirection(state, 0, 0, 10, 98)).toBe(BACKWARD);
    // On a straight road the tangent is the chord.
    const straight = { roads: { ...roads, segCX: [0], segCZ: [50] } } as unknown as SimState;
    expect(headingDirection(straight, 0, Math.PI / 2, 1, 40)).toBe(FORWARD);
    expect(headingDirection(straight, 0, -Math.PI / 2, 1, 40)).toBe(BACKWARD);
  });
});

describe("where a road's traffic comes from and goes to", () => {
  const trips: SegmentTrips = {
    ok: true,
    origin: Int32Array.of(10, 10, 12, 30),
    destination: Int32Array.of(40, OUTSIDE_DESTINATION + 1, 40, 10),
    cars: Float64Array.of(5, 20, 7, 3),
    freight: Float64Array.of(0, 2, 0, 0),
    // Cars' worth: the two trucks count as two cars each (M5.7-08).
    load: Float64Array.of(5, 22, 7, 3),
    dir: Uint8Array.of(0, 1, 0, 1),
    pass: new Uint8Array(4),
  };

  it("sums each direction's pairs by origin and by destination, the most cars first", () => {
    const s = summariseTrips(trips);
    // Cars' worth, as the road's volume counts them, and the trucks each once.
    expect(s.cars).toBe(37);
    expect(s.freight).toBe(2);
    expect(s.pairs).toBe(4);
    const [ahead, back] = s.ways;
    expect(ahead?.dir).toBe(FORWARD);
    expect(ahead?.cars).toBe(12);
    expect(ahead?.trucks).toBe(0);
    expect(ahead?.origins).toEqual([
      { place: { kind: "zone", zone: 12 }, cars: 7 },
      { place: { kind: "zone", zone: 10 }, cars: 5 },
    ]);
    expect(ahead?.destinations).toEqual([{ place: { kind: "zone", zone: 40 }, cars: 12 }]);
    expect(back?.dir).toBe(BACKWARD);
    expect(back?.cars).toBe(25);
    expect(back?.trucks).toBe(2);
    expect(back?.origins).toEqual([
      { place: { kind: "zone", zone: 10 }, cars: 22 },
      { place: { kind: "zone", zone: 30 }, cars: 3 },
    ]);
    expect(back?.destinations).toEqual([
      { place: { kind: "outside", connection: 1 }, cars: 22 },
      { place: { kind: "zone", zone: 10 }, cars: 3 },
    ]);
    // Every car is on one side and the other.
    for (const w of s.ways) {
      expect(w.origins.reduce((n, e) => n + e.cars, 0)).toBe(w.cars);
      expect(w.destinations.reduce((n, e) => n + e.cars, 0)).toBe(w.cars);
    }
  });

  it("marks a zone by its square and says where it lies from the road", () => {
    const n = TRAFFIC_ZONES_PER_SIDE;
    const size = TRAFFIC_ZONE_SIZE;
    expect(zoneCorners(n + 2)).toEqual([2 * size, size, 3 * size, size, 3 * size, 2 * size, 2 * size, 2 * size]);
    expect(compassTo(0, 0, 0, -10)).toBe("north");
    expect(compassTo(0, 0, 10, 10)).toBe("south-east");
    expect(compassTo(0, 0, -10, 0)).toBe("west");
    expect(formatReach(130)).toBe("150 m");
    expect(formatReach(1460)).toBe("1.5 km");
    const at = { x: 2.5 * size, z: 1.5 * size };
    expect(placeWhere({ kind: "zone", zone: n + 2 }, at.x, at.z, () => null)).toBe("this zone");
    expect(placeWhere({ kind: "zone", zone: n + 6 }, at.x, at.z, () => null)).toBe(`${formatReach(4 * size)} east`);
    expect(placeWhere({ kind: "outside", connection: 0 }, at.x, at.z, () => ({ x: at.x, z: 0 }))).toBe(`Outside connection 1, ${formatReach(1.5 * size)} north`);
  });
});
