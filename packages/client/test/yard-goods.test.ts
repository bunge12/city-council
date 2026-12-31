// Issue M5.7-16 (#958): trailers, containers and steam. The meshes are
// checked in the browser (e2e/yard-goods.spec.ts and the look lab); here,
// where the industrial models put trailers and containers, how many a
// building's freight stands, that they do not change unless its figures do,
// and that a stack smokes only while someone works there.
import { describe, expect, it } from "vitest";
import { Scene } from "three/webgpu";
import { BUILDING_TYPES, CHUNKS_PER_SIDE, CHUNK_SIZE, TRADE_FIGURES, TRAFFIC_BALANCE, TRAFFIC_ZONES, ZONING_BALANCE, tradeIndex, trafficZoneAt, type BuildingInfo, type SimState } from "@city-council/sim";
import { createBuildingLayer, type BuildingSource } from "../src/render/building-meshes";
import { YARD_LOOK } from "../src/render/config";
import { YARD_GOOD_STRIDE, YARD_STACK_STRIDE, YARD_TRAILER_STRIDE, placeYardGoods, yardCount, type YardSpots } from "../src/render/yard-goods";
import { buildingLoads } from "../src/protocol/freight";
import { CONTAINER_SPOT_STRIDE, TRAILER_SPOT_STRIDE, YARD_GOODS } from "../src/theme/model";
import { NORTH_AMERICAN } from "../src/theme/north-american";

const theme = NORTH_AMERICAN;
const CELL = ZONING_BALANCE.cellSize;
const typeIndex = (id: string) => BUILDING_TYPES.findIndex((t) => t.id === id);

describe("where the industrial models put trailers and containers", () => {
  it("names trailer spots on factories and plants, inside the lot, and none on homes, shops or tank farms", () => {
    const withTrailers = new Set<string>();
    const withContainers = new Set<string>();
    for (const t of BUILDING_TYPES) {
      const depth = theme.modelDepth(t.id);
      for (let model = 0; model < theme.modelCount(t.id); model++) {
        for (let w = t.width[0]; w <= t.width[1]; w++) {
          const m = theme.model(t.id, model, w, depth);
          const half = { x: (w * CELL) / 2, z: (depth * CELL) / 2 };
          const label = `${t.id} model ${model} width ${w}`;
          const spots = m.trailerSpots ?? new Float32Array(0);
          for (let k = 0; k + TRAILER_SPOT_STRIDE <= spots.length; k += TRAILER_SPOT_STRIDE) {
            withTrailers.add(t.id);
            // The whole trailer, its length along its heading, stands on the lot.
            const along = Math.abs(Math.cos(spots[k + 2] ?? 0)) > 0.5;
            const hx = along ? YARD_GOODS.trailer.long / 2 : YARD_GOODS.trailer.wide / 2;
            const hz = along ? YARD_GOODS.trailer.wide / 2 : YARD_GOODS.trailer.long / 2;
            expect(Math.abs(spots[k] ?? 0) + hx, label).toBeLessThanOrEqual(half.x);
            expect(Math.abs(spots[k + 1] ?? 0) + hz, label).toBeLessThanOrEqual(half.z);
          }
          const stacks = m.containerSpots ?? new Float32Array(0);
          for (let k = 0; k + CONTAINER_SPOT_STRIDE <= stacks.length; k += CONTAINER_SPOT_STRIDE) {
            withContainers.add(t.id);
            expect(Math.abs(stacks[k] ?? 0) + YARD_GOODS.container.wide / 2, label).toBeLessThanOrEqual(half.x);
            expect(Math.abs(stacks[k + 1] ?? 0) + YARD_GOODS.container.long / 2, label).toBeLessThanOrEqual(half.z);
            expect(stacks[k + 3], label).toBeGreaterThanOrEqual(1);
          }
        }
      }
    }
    for (const id of withTrailers) expect(BUILDING_TYPES.find((t) => t.id === id)?.makes, id).toBeDefined();
    for (const id of withContainers) expect(BUILDING_TYPES.find((t) => t.id === id)?.makes, id).toBe("goods");
    expect(withTrailers.has("large-factory")).toBe(true);
    expect(withContainers.has("large-factory")).toBe(true);
    expect(withTrailers.has("tank-farm")).toBe(false);
    expect([...withTrailers].some((id) => BUILDING_TYPES.find((t) => t.id === id)?.makes === "materials")).toBe(true);
  });
});

/** One building's spots, `trailers` trailer spots and `stacks` stacks of three, all with `loads`. */
function spotsFor(id: number, loads: number, trailers: number, stacks: number): YardSpots {
  const t: number[] = [];
  const s: number[] = [];
  for (let k = 0; k < trailers; k++) t.push(id, 100 + k * 13, 5, 200, Math.PI / 2, loads);
  for (let k = 0; k < stacks; k++) s.push(id, 300, 5, 200 + k * 7, Math.PI / 2, 3, loads);
  return { trailers: Float32Array.from(t), stacks: Float32Array.from(s) };
}

const count = (a: Float32Array) => a.length / YARD_GOOD_STRIDE;

describe("how many trailers and containers a building stands", () => {
  it("stands none with no freight, and more as its freight rises, up to what its model has room for", () => {
    const none = placeYardGoods(7, spotsFor(3, 0, 4, 6));
    expect(count(none.trailers)).toBe(0);
    expect(count(none.containers)).toBe(0);
    let trailers = 0;
    let containers = 0;
    for (let loads = 0.5; loads <= 40; loads += 0.5) {
      const g = placeYardGoods(7, spotsFor(3, loads, 4, 6));
      expect(count(g.trailers)).toBeGreaterThanOrEqual(trailers);
      expect(count(g.containers)).toBeGreaterThanOrEqual(containers);
      trailers = count(g.trailers);
      containers = count(g.containers);
    }
    expect(trailers).toBe(4);
    expect(containers).toBe(18);
    expect(yardCount(10, YARD_LOOK.trailersPerLoad, 0.99, 100)).toBe(Math.floor(10 * YARD_LOOK.trailersPerLoad + 0.99));
  });

  it("stacks the bottom of every stack before the tier above", () => {
    const g = placeYardGoods(7, spotsFor(3, 6 / YARD_LOOK.containersPerLoad, 0, 6));
    const n = count(g.containers);
    expect(n).toBeGreaterThanOrEqual(6);
    expect(n).toBeLessThanOrEqual(7);
    const ground = 5 + 0.12;
    for (let k = 0; k < 6; k++) expect(g.containers[k * YARD_GOOD_STRIDE + 1]).toBeCloseTo(ground, 5);
    if (n === 7) expect(g.containers[6 * YARD_GOOD_STRIDE + 1]).toBeCloseTo(ground + YARD_GOODS.container.high, 5);
  });

  it("stands the same trailers and containers for the same building and figures, every time and after a reload", () => {
    const a = placeYardGoods(11, spotsFor(9, 7.5, 4, 6));
    // New arrays, as after a reload: nothing is kept between calls.
    const b = placeYardGoods(11, { trailers: spotsFor(9, 7.5, 4, 6).trailers.slice(), stacks: spotsFor(9, 7.5, 4, 6).stacks.slice() });
    expect([...b.trailers]).toEqual([...a.trailers]);
    expect([...b.containers]).toEqual([...a.containers]);
    // Two buildings side by side are placed apart: one's goods do not move the other's.
    const both = spotsFor(9, 7.5, 4, 6);
    const other = spotsFor(12, 3, 2, 2);
    const joined = placeYardGoods(11, { trailers: Float32Array.from([...both.trailers, ...other.trailers]), stacks: Float32Array.from([...both.stacks, ...other.stacks]) });
    expect([...joined.trailers.subarray(0, a.trailers.length)]).toEqual([...a.trailers]);
    expect([...joined.containers.subarray(0, a.containers.length)]).toEqual([...a.containers]);
  });
});

describe("a building's freight", () => {
  const state = (type: number, trade = new Float64Array(0)) => ({ buildings: { type: Uint16Array.of(type) }, traffic: { trade } }) as unknown as Pick<SimState, "buildings" | "traffic">;
  const rates = TRAFFIC_BALANCE.chain.perJob.values;
  const factory = typeIndex("large-factory");
  const plant = BUILDING_TYPES.findIndex((t) => t.makes === "materials");

  it("is nothing with no jobs filled, and the chain's loads a job before any balance", () => {
    expect(buildingLoads(state(factory), 0, 0, 100, 100)).toBe(0);
    expect(buildingLoads(state(factory), 10, 0, 100, 100)).toBeCloseTo(10 * (rates.factoryMakes + rates.factoryTakes), 9);
    expect(buildingLoads(state(plant), 10, 0, 100, 100)).toBeCloseTo(10 * rates.plantMakes, 9);
    expect(buildingLoads(state(typeIndex("single-family-home")), 10, 0, 100, 100)).toBe(0);
  });

  it("drops what its zone could not sell, and makes goods only from the raw materials it got", () => {
    const trade = new Float64Array(TRAFFIC_ZONES * TRADE_FIGURES);
    const zone = trafficZoneAt(100, 100);
    trade[tradeIndex(zone, "goods", "made")] = 4000;
    trade[tradeIndex(zone, "goods", "unsold")] = 3000;
    trade[tradeIndex(zone, "materials", "need")] = 2000;
    trade[tradeIndex(zone, "materials", "unmet")] = 1000;
    expect(buildingLoads(state(factory, trade), 10, 0, 100, 100)).toBeCloseTo(10 * (rates.factoryMakes * 0.5 * 0.25 + rates.factoryTakes * 0.5), 9);
    // A zone with a balance that made nothing and got nothing ships nothing: its factories stand idle for want of materials.
    const none = new Float64Array(TRAFFIC_ZONES * TRADE_FIGURES);
    none[tradeIndex(zone, "materials", "need")] = 2000;
    none[tradeIndex(zone, "materials", "unmet")] = 2000;
    expect(buildingLoads(state(factory, none), 10, 0, 100, 100)).toBe(0);
  });
});

describe("the building layer's stacks and yards", () => {
  const large = typeIndex("large-factory");
  function factoryLayer(filled: number) {
    const x = 4000;
    const z = 4000;
    const info: BuildingInfo = {
      id: 1,
      firstSeg: 0,
      firstSide: 0,
      firstPlace: 0,
      dir: 0,
      width: 6,
      depth: theme.modelDepth("large-factory"),
      backSeg: 0,
      backSide: 0,
      backPlace: 0,
      backDir: 0,
      backDepth: 0,
      zone: 3,
      density: 3,
      type: large,
      residents: 0,
      jobs: 30,
      value: 0,
      // The first model: a saw-tooth shed with three stacks and a yard.
      variant: 0,
      builtAt: -1e9,
      corners: [x, z, x, z + 6 * CELL, x + 6 * CELL, z + 6 * CELL, x + 6 * CELL, z],
      chunk: Math.floor(z / CHUNK_SIZE) * CHUNKS_PER_SIDE + Math.floor(x / CHUNK_SIZE),
      vacant: filled === 0,
      abandoned: false,
      landmark: false,
      station: false,
    };
    const source: BuildingSource = {
      buildingsInChunk: (chunk) => (chunk === info.chunk ? [info] : []),
      buildingChunk: (id) => (id === 1 ? info.chunk : -1),
      jobsFilled: () => filled,
      loadsOf: () => filled * (TRAFFIC_BALANCE.chain.perJob.values.factoryMakes + TRAFFIC_BALANCE.chain.perJob.values.factoryTakes),
    };
    const layer = createBuildingLayer(new Scene(), source, theme, () => 0);
    layer.reset();
    const camera = { x: x + 24, z: z + 24 };
    for (let k = 0; k < 1000 && (k === 0 || layer.stats().pending > 0 || layer.stats().waiting > 0); k++) layer.update(camera, 1000);
    return { layer, chunk: info.chunk };
  }

  it("lights no stack and stands no trailer at a building with no jobs filled", () => {
    const { layer, chunk } = factoryLayer(0);
    expect(layer.smokeSpots(chunk)).toBeNull();
    const goods = placeYardGoods(1, layer.yardGoods(chunk));
    expect(goods.trailers.length + goods.containers.length).toBe(0);
    layer.dispose();
  });

  it("lights its stacks and fills its dock and yard once people work there", () => {
    const { layer, chunk } = factoryLayer(30);
    expect(layer.smokeSpots(chunk)?.length ?? 0).toBeGreaterThan(0);
    const spots = layer.yardGoods(chunk);
    expect(spots?.trailers.length ?? 0).toBeGreaterThan(0);
    expect((spots?.trailers.length ?? 0) % YARD_TRAILER_STRIDE).toBe(0);
    expect((spots?.stacks.length ?? 0) % YARD_STACK_STRIDE).toBe(0);
    const goods = placeYardGoods(1, spots);
    expect(goods.trailers.length).toBeGreaterThan(0);
    expect(goods.containers.length).toBeGreaterThan(0);
    layer.dispose();
  });
});
