// Issue #482: the traffic overlay. Its colour scale, the period picker's
// state, where it sits among the overlays, the colours the mirror writes for
// the road shaders, and the panel's breakdown of where a road's traffic
// comes from and goes to.
import { afterEach, describe, expect, it } from "vitest";
import { OUTSIDE_DESTINATION, PERIODS, ROAD_TYPES, TRAFFIC_PERIODS, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, createState, step, submit, trafficCapacity, type SegmentTrips, type SimState } from "@city-council/sim";
import { TRAFFIC_SCALE } from "../src/render/config";
import { DEFAULT_PERIOD, PERIOD_LABELS, isPeriod, trafficColour, trafficRatio, trafficRgb, trafficStep } from "../src/render/traffic-colours";
import { linearRgb } from "../src/render/road-geometry";
import { segmentLoad, trafficColours } from "../src/protocol/traffic-load";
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
    const codes = SHORTCUTS.flatMap((s) => s.codes);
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

/** A city with a street and an avenue, and traffic figures of our own on them, as a landing leaves them. */
function trafficCity(): { state: SimState; street: number; avenue: number } {
  const state = createState(2026);
  let seq = 0;
  for (const [type, z] of [
    ["street", 960],
    ["avenue", 1200],
  ] as const) {
    const result = submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: 5400, z }, to: { x: 5700, z }, type } });
    expect(result.ok).toBe(true);
    step(state);
  }
  const segs = state.roads.segFlags.length;
  const live = [...Array(segs).keys()].filter((s) => ((state.roads.segFlags[s] ?? 0) & 1) !== 0);
  const street = live.find((s) => ROAD_TYPES[state.roads.segType[s] ?? 0]?.id === "street") ?? -1;
  const avenue = live.find((s) => ROAD_TYPES[state.roads.segType[s] ?? 0]?.id === "avenue") ?? -1;
  const P = TRAFFIC_PERIODS;
  const volume = new Float64Array(segs * P);
  // The street half full in the morning; the avenue over capacity in the morning and busy in the evening.
  volume[street * P] = trafficCapacity(state.roads, street, 0) * 0.25;
  volume[avenue * P] = trafficCapacity(state.roads, avenue, 0) * 1.2;
  volume[avenue * P + 2] = trafficCapacity(state.roads, avenue, 2) * 0.6;
  state.traffic = { ...state.traffic, from: state.tick + 1, volume, freight: new Float64Array(segs * P), time: new Float64Array(segs * P), routed: new Float64Array(segs * P) };
  return { state, street, avenue };
}

describe("the colours the mirror writes for the road shaders", () => {
  it("colours each road by its step in the period, and leaves the road's own colour where there are no figures", () => {
    const { state, street, avenue } = trafficCity();
    const morning = trafficColours(state, 0);
    expect(morning.segments).toBe(state.roads.segFlags.length);
    const texel = (c: Float32Array, seg: number) => Array.from(c.subarray(seg * 4, seg * 4 + 4));
    const expectRgb = (c: Float32Array, seg: number, ratio: number) => {
      const t = texel(c, seg);
      const want = trafficRgb(ratio);
      for (let k = 0; k < 3; k++) expect(t[k]).toBeCloseTo(want[k] ?? 0, 6);
      expect(t[3]).toBe(1);
    };
    expectRgb(morning.colours, street, 0.25);
    expectRgb(morning.colours, avenue, 1.2);
    expect(segmentLoad(state, avenue, 0)?.step.label).toBe("over capacity");
    expect(segmentLoad(state, street, 0)?.step.label).toBe("free");
    const evening = trafficColours(state, 2, morning.colours);
    // The same array, written again.
    expect(evening.colours).toBe(morning.colours);
    expectRgb(evening.colours, avenue, 0.6);
    expect(segmentLoad(state, avenue, 2)?.step.label).toBe("busy");

    // Before any landing, every road keeps its own colour.
    const none = { ...state, traffic: { ...state.traffic, from: -1 } };
    expect(Array.from(trafficColours(none, 0).colours).every((v) => v === 0)).toBe(true);
    expect(segmentLoad(none, avenue, 0)).toBe(null);
    // A segment a command touched since the job started reads no figures either.
    const stamp = new Float64Array(state.roads.segFlags.length);
    stamp[avenue] = state.traffic.from + 5;
    const touched = { ...state, traffic: { ...state.traffic, stamp } };
    expect(texel(trafficColours(touched, 0).colours, avenue)).toEqual([0, 0, 0, 0]);
    expect(texel(trafficColours(touched, 0).colours, street)[3]).toBe(1);
    // Nor does a road no car uses in the period, though the overlay's readout gives it as free.
    expect(texel(trafficColours(state, 1).colours, avenue)).toEqual([0, 0, 0, 0]);
    expect(segmentLoad(state, avenue, 1)?.step.label).toBe("free");
  });
});

describe("where a road's traffic comes from and goes to", () => {
  const trips: SegmentTrips = {
    ok: true,
    origin: Int32Array.of(10, 10, 12, 30),
    destination: Int32Array.of(40, OUTSIDE_DESTINATION + 1, 40, 10),
    cars: Float64Array.of(5, 20, 7, 3),
    freight: Float64Array.of(0, 2, 0, 0),
  };

  it("sums the pairs by origin and by destination, the most cars first", () => {
    const s = summariseTrips(trips);
    expect(s.cars).toBe(35);
    expect(s.freight).toBe(2);
    expect(s.pairs).toBe(4);
    expect(s.origins).toEqual([
      { place: { kind: "zone", zone: 10 }, cars: 25 },
      { place: { kind: "zone", zone: 12 }, cars: 7 },
      { place: { kind: "zone", zone: 30 }, cars: 3 },
    ]);
    expect(s.destinations).toEqual([
      { place: { kind: "outside", connection: 1 }, cars: 20 },
      { place: { kind: "zone", zone: 40 }, cars: 12 },
      { place: { kind: "zone", zone: 10 }, cars: 3 },
    ]);
    // Every car is on one side and the other.
    expect(s.origins.reduce((n, e) => n + e.cars, 0)).toBe(s.cars);
    expect(s.destinations.reduce((n, e) => n + e.cars, 0)).toBe(s.cars);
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
