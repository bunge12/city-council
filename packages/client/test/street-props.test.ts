// The street props (M5.5-10, #663): street trees, hydrants and parked cars
// keep clear of junctions, crossings and drives, a street gets the same
// props every time they are placed, and a lot parks the same cars.

import { beforeAll, describe, expect, it } from "vitest";
import { BUILDING_TYPES, CHUNKS_PER_SIDE, ROAD_TYPES, ZONING_BALANCE, createBareState, generateTerrain, step, submit, type RoadNetwork, type SimState, type Terrain } from "@city-council/sim";
import { CARS, ROADS, STREET_PROPS, VISUAL_FEATURES, featureOn } from "../src/render/config";
import { DECOR_STRIDE } from "../src/render/decor";
import { PROP_STRIDE, RoadChunks, crossingsOf, junctionAt, kerbRuns, segPath, type DeckLine, type RoadNet } from "../src/render/road-geometry";
import { LOT_CAR_STRIDE, MOUTH_STRIDE, PARKED_STRIDE, inFrontOfDrive, kerbRoom, lotCars, parksAlongKerb, placeStreetProps, underDeck, type Density, type StreetProps } from "../src/render/street-props";
import { BAY_ROW_STRIDE, CAR_SPOT_STRIDE, FACADE, baysAlong, baysOn } from "../src/theme/model";
import { NORTH_AMERICAN as theme } from "../src/theme/north-american";

// Seed 2026 has a dry, nearly flat square from (4100, 4400) to (4700, 5000) (road-geometry.test.ts).
const SEED = 2026;
let terrain: Terrain;
beforeAll(() => {
  terrain = generateTerrain(SEED);
});

let seq = 0;
function city(roads: [from: [number, number], to: [number, number], type?: string][]): RoadNetwork {
  const state: SimState = createBareState(SEED);
  for (const [from, to, type] of roads) {
    const result = submit(state, { seq: ++seq, playerId: "p1", type: "BuildRoad", payload: { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type: type ?? "street" } });
    if (!result.ok) throw new Error(`road refused: ${result.reason}`);
    step(state);
  }
  return state.roads;
}

const PAINTS = theme.carPaints.length;

/** Every chunk's props, placed from scratch, each chunk from the runs of the segments reaching it. */
function allProps(net: RoadNet, density: Density = "balanced", mouths: Float32Array | null = null, parks?: () => boolean, decks: DeckLine[] = []): StreetProps[] {
  const index = new RoadChunks();
  index.reset(net);
  const out: StreetProps[] = [];
  for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
    const segs = index.chunkSegs[c];
    if (!segs || segs.size === 0) continue;
    out.push(placeStreetProps(SEED, terrain, c, kerbRuns(net, terrain, segs), mouths, density, PAINTS, parks, decks));
  }
  return out;
}

/** The x and z of each prop of one kind in `all`, `stride` floats each. */
function points(all: StreetProps[], kind: "trees" | "hydrants" | "kerbCars"): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (const p of all) {
    const data = kind === "trees" ? p.trees.data : p[kind];
    const stride = kind === "trees" ? DECOR_STRIDE : kind === "hydrants" ? PROP_STRIDE : PARKED_STRIDE;
    for (let o = 0; o + stride <= data.length; o += stride) out.push({ x: data[o] ?? 0, z: data[o + 2] ?? 0 });
  }
  return out;
}

describe("street props along a road", () => {
  it("line a street on both sidewalks, trees, hydrants and none along a kerb with no room beside the traffic", () => {
    const net = city([[[4150, 4450], [4450, 4450]]]);
    const all = allProps(net);
    const trees = points(all, "trees");
    const hydrants = points(all, "hydrants");
    expect(trees.filter((t) => t.z > 4450).length).toBeGreaterThan(5);
    expect(trees.filter((t) => t.z < 4450).length).toBeGreaterThan(5);
    expect(hydrants.length).toBeGreaterThan(0);
    // On the sidewalk: past the kerb, inside the road's edge.
    const street = ROAD_TYPES.find((t) => t.id === "street");
    if (!street) throw new Error("no street type");
    for (const t of trees) {
      const off = Math.abs(t.z - 4450);
      expect(off).toBeGreaterThan(street.width / 2 - (ROADS.sidewalks.width.street ?? 0));
      expect(off).toBeLessThan(street.width / 2);
    }
    expect(points(all, "kerbCars")).toEqual([]);
  });

  it("place the same props on the same street every time, and in a second city with the same roads", () => {
    const roads: [[number, number], [number, number], string?][] = [
      [[4150, 4450], [4650, 4450]],
      [[4400, 4450], [4400, 4700], "avenue"],
    ];
    const a = allProps(city(roads), "high");
    const b = allProps(city(roads), "high");
    expect(b.length).toBe(a.length);
    a.forEach((p, k) => {
      expect(Array.from(b[k]?.trees.data ?? [])).toEqual(Array.from(p.trees.data));
      expect(Array.from(b[k]?.hydrants ?? [])).toEqual(Array.from(p.hydrants));
    });
  });

  it.each([
    ["a long street", 150, "street"],
    ["a short street off an avenue, past its middle", 40, "avenue"],
  ] as const)("keep clear of a junction's cut and its crossings on %s", (_, stem, through) => {
    const x = 4400;
    const z = 4500;
    const net = city([
      [[x - 200, z], [x + 200, z], through],
      [[x, z], [x, z + stem]],
    ]);
    const node = [0, 1, 2, 3, 4].find((n) => net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;
    const j = junctionAt(net, node);
    expect(j).not.toBeNull();
    // Every arm's crossing ends this far from the node at most; no prop stands before it, and the clear past it.
    let reach = 0;
    for (const seg of j?.segs ?? []) {
      const f = segPath(net, seg);
      const cross = crossingsOf(net, seg, f, 0, f.length, (n) => junctionAt(net, n));
      const at = net.segA[seg] === node ? cross.a?.[1] : cross.b ? f.length - cross.b[0] : undefined;
      expect(at).toBeDefined();
      reach = Math.max(reach, at ?? 0);
    }
    const all = allProps(net, "high");
    const props = [...points(all, "trees"), ...points(all, "hydrants")];
    expect(props.length).toBeGreaterThan(10);
    // The short stem's other end is a dead end: its props stand past the junction's half of it all the same.
    if (stem < 100) expect(props.some((p) => Math.abs(p.x - x) < 8 && p.z > z + stem / 2)).toBe(true);
    for (const p of props) {
      // Along the arm a prop stands on: the through road east and west, the stem north.
      const along = Math.abs(p.x - x) < 8 ? p.z - z : Math.abs(p.x - x);
      expect(along, `prop at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`).toBeGreaterThanOrEqual(reach + STREET_PROPS.clear - 0.5);
    }
  });

  it("turn each hydrant's pumper outlet, on the model's +z, toward the road", () => {
    const net = city([
      [[4150, 4450], [4650, 4450]],
      [[4400, 4450], [4400, 4900], "avenue"],
    ]);
    let n = 0;
    for (const p of allProps(net, "high")) {
      for (let o = 0; o + PROP_STRIDE <= p.hydrants.length; o += PROP_STRIDE) {
        const x = p.hydrants[o] ?? 0;
        const z = p.hydrants[o + 2] ?? 0;
        const a = p.hydrants[o + 3] ?? 0;
        // three.js turns +z to (sin a, cos a); the road's middle is across, at z 4450 or x 4400.
        const toRoad = Math.abs(z - 4450) < 10 ? { x: 0, z: Math.sign(4450 - z) } : { x: Math.sign(4400 - x), z: 0 };
        expect(Math.sin(a) * toRoad.x + Math.cos(a) * toRoad.z, `hydrant at ${x.toFixed(1)}, ${z.toFixed(1)}`).toBeCloseTo(1, 5);
        n++;
      }
    }
    expect(n).toBeGreaterThan(4);
  });

  it("plant no street tree under a bridge or a raised road, nor where its crown would reach the deck", () => {
    const net = city([[[4150, 4450], [4650, 4450]]]);
    const deck: DeckLine = { points: Float32Array.of(4400, 4350, 4400, 4550), half: 5 };
    const before = points(allProps(net, "high"), "trees");
    const after = points(allProps(net, "high", null, undefined, [deck]), "trees");
    expect(before.some((t) => underDeck([deck], t.x, t.z, 3.5))).toBe(true);
    for (const t of after) expect(Math.abs(t.x - 4400), `tree at ${t.x.toFixed(1)}`).toBeGreaterThanOrEqual(8.5);
    // The rest stand where they did.
    expect(after.length).toBe(before.filter((t) => !underDeck([deck], t.x, t.z, 3.5)).length);
  });

  it("stand only along the types with sidewalks: none on a highway or its ramps", () => {
    for (const t of ROAD_TYPES) {
      const walk = ROADS.sidewalks.width[t.id] ?? 0;
      expect(STREET_PROPS.trees.spacing.balanced[t.id] !== undefined, t.id).toBe(walk > 0);
      expect(STREET_PROPS.hydrants.spacing[t.id] !== undefined, t.id).toBe(walk > 0);
    }
  });

  it("keep clear of a drive's mouth, and stand there again without it", () => {
    const net = city([[[4150, 4450], [4450, 4450]]]);
    const before = points(allProps(net, "high"), "trees").filter((t) => t.z > 4450);
    // A drive 3 m wide meeting the road's north edge where a tree stood.
    const tree = before[Math.floor(before.length / 2)];
    if (!tree) throw new Error("no tree");
    const edge = 4450 + 5;
    const mouths = Float32Array.of(tree.x - 1.5, edge, tree.x + 1.5, edge);
    expect(inFrontOfDrive(mouths, tree.x, tree.z)).toBe(true);
    const after = points(allProps(net, "high", mouths), "trees");
    for (const t of after) expect(inFrontOfDrive(mouths, t.x, t.z), `tree at ${t.x}`).toBe(false);
    expect(after.some((t) => Math.abs(t.x - tree.x) < 1e-3 && Math.abs(t.z - tree.z) < 1e-3)).toBe(false);
    // The other trees stand where they did.
    const key = (t: { x: number; z: number }) => `${t.x.toFixed(3)},${t.z.toFixed(3)}`;
    const kept = new Set(after.map(key));
    for (const t of before) if (Math.abs(t.x - tree.x) > (STREET_PROPS.trees.spacing.high["street"] ?? 0)) expect(kept.has(key(t))).toBe(true);
  });

  it("finds a point in front of a drive exactly where the test along and across each mouth does", () => {
    // Mouths at every angle and length, one of no length, and points round them: a seeded run, the same each time.
    let state = 12345;
    const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
    const mouths = new Float32Array(60 * MOUTH_STRIDE);
    for (let k = 0; k < 60; k++) {
      const x = next() * 120;
      const z = next() * 120;
      const turn = next() * 2 * Math.PI;
      const half = k === 7 ? 0 : 1 + next() * 4;
      mouths.set([x - Math.cos(turn) * half, z - Math.sin(turn) * half, x + Math.cos(turn) * half, z + Math.sin(turn) * half], k * MOUTH_STRIDE);
    }
    const { margin, reach } = STREET_PROPS.drive;
    const plain = (x: number, z: number, half: number): boolean => {
      for (let k = 0; k < mouths.length; k += MOUTH_STRIDE) {
        const [x0 = 0, z0 = 0, x1 = 0, z1 = 0] = mouths.subarray(k, k + MOUTH_STRIDE);
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len < 1e-6) continue;
        const px = x - (x0 + x1) / 2;
        const pz = z - (z0 + z1) / 2;
        if (Math.abs((px * (x1 - x0) + pz * (z1 - z0)) / len) < len / 2 + margin + half && Math.abs((px * (z1 - z0) - pz * (x1 - x0)) / len) < reach) return true;
      }
      return false;
    };
    let inFront = 0;
    for (let n = 0; n < 4000; n++) {
      const x = next() * 120;
      const z = next() * 120;
      const half = n % 3 === 0 ? 0 : next() * 3;
      const want = plain(x, z, half);
      if (want) inFront++;
      expect(inFrontOfDrive(mouths, x, z, half), `point ${n}`).toBe(want);
    }
    // Both answers come up, or the run proves little.
    expect(inFront).toBeGreaterThan(100);
    expect(inFront).toBeLessThan(3900);
  });

  it("stand more trees at High than at Balanced", () => {
    const net = city([[[4150, 4450], [4650, 4450], "avenue"]]);
    expect(points(allProps(net, "high"), "trees").length).toBeGreaterThan(points(allProps(net, "balanced"), "trees").length);
  });

  it("place a prop on a road through two chunks once, in the chunk it stands in", () => {
    // Across the chunk line x = 4500.
    const net = city([[[4150, 4450], [4650, 4450]]]);
    const trees = points(allProps(net), "trees");
    const keys = trees.map((t) => `${t.x.toFixed(3)},${t.z.toFixed(3)}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(trees.some((t) => t.x < 4500) && trees.some((t) => t.x > 4500)).toBe(true);
  });
});

describe("cars parked along the kerb", () => {
  it("park on no road type today: each leaves no room beside its outer lane's traffic", () => {
    for (const t of ROAD_TYPES) expect(parksAlongKerb(t), `${t.id} leaves ${kerbRoom(t).toFixed(2)} m`).toBe(false);
  });

  it("where a road had room, stand along the kerb with the traffic, clear of junctions and drives", () => {
    const x = 4400;
    const z = 4500;
    const net = city([
      [[x - 200, z], [x + 200, z]],
      [[x, z], [x, z + 150]],
    ]);
    const all = allProps(net, "high", null, () => true);
    const cars = all.flatMap((p) => Array.from({ length: p.kerbCars.length / PARKED_STRIDE }, (_, k) => Array.from(p.kerbCars.subarray(k * PARKED_STRIDE, (k + 1) * PARKED_STRIDE))));
    expect(cars.length).toBeGreaterThan(5);
    const slot = STREET_PROPS.parked.kerbSlot;
    for (const [cx = 0, , cz = 0, heading = 0, model = 0, paint = 0] of cars) {
      expect(Number.isInteger(model) && model < CARS.models.length).toBe(true);
      expect(Number.isInteger(paint) && paint < PAINTS).toBe(true);
      const onStem = Math.abs(cx - x) < 8;
      // In the carriageway beside the kerb, nose along the road with the traffic on its side.
      if (onStem) {
        expect(Math.abs(Math.cos(heading))).toBeLessThan(1e-6);
        expect(cz - z).toBeGreaterThan(slot / 2 + STREET_PROPS.clear);
      } else {
        expect(Math.abs(Math.sin(heading))).toBeLessThan(1e-6);
        // Right-hand traffic: east on the +z side's... whichever side, the car points the way its side drives.
        expect(Math.abs(cx - x)).toBeGreaterThan(slot / 2 + STREET_PROPS.clear);
      }
    }
    // A drive's mouth takes the car in front of it, and a car's length either side.
    const car = cars.find(([cx = 0]) => Math.abs(cx - x) > 60);
    if (!car) throw new Error("no car");
    const [cx = 0, , cz = 0] = car;
    const edge = cz > z ? z + 5 : z - 5;
    const mouths = Float32Array.of(cx - 1.5, edge, cx + 1.5, edge);
    const clear = allProps(net, "high", mouths, () => true).flatMap((p) => Array.from({ length: p.kerbCars.length / PARKED_STRIDE }, (_, k) => [p.kerbCars[k * PARKED_STRIDE] ?? 0, p.kerbCars[k * PARKED_STRIDE + 2] ?? 0]));
    for (const [px = 0, pz = 0] of clear) expect(inFrontOfDrive(mouths, px, pz, slot / 2), `car at ${px}, ${pz}`).toBe(false);
  });
});

describe("cars parked on lots", () => {
  const CELL = ZONING_BALANCE.cellSize;
  const houseId = BUILDING_TYPES.find((t) => t.id === "single-family-home")?.id ?? "single-family-home";

  it("every house with a garage or a pad has a car spot on its drive and a mouth where the drive meets the road", () => {
    let spots = 0;
    for (let k = 0; k < theme.modelCount(houseId); k++) {
      const depth = theme.modelDepth(houseId);
      const m = theme.model(houseId, k, 2, depth);
      const d = depth * CELL;
      const mouths = m.driveMouths ?? new Float32Array(0);
      expect(mouths.length, `model ${k}`).toBeGreaterThan(0);
      for (let o = 0; o + 2 < mouths.length; o += 3) expect(mouths[o + 2]).toBeCloseTo(d / 2, 5);
      const cars = m.carSpots ?? new Float32Array(0);
      for (let o = 0; o + CAR_SPOT_STRIDE <= cars.length; o += CAR_SPOT_STRIDE) {
        spots++;
        // On the lot, nose toward the back: the car drove in.
        expect(Math.abs(cars[o] ?? 0)).toBeLessThan((2 * CELL) / 2);
        expect(Math.abs(cars[o + 1] ?? 0)).toBeLessThan(d / 2);
        expect(Math.sin(cars[o + 2] ?? 0)).toBeCloseTo(-1, 5);
        // Within the mouth of its drive, along the road.
        let inMouth = false;
        for (let q = 0; q + 2 < mouths.length; q += 3) inMouth ||= (cars[o] ?? 0) > (mouths[q] ?? 0) && (cars[o] ?? 0) < (mouths[q + 1] ?? 0);
        expect(inMouth, `model ${k}`).toBe(true);
      }
    }
    expect(spots).toBeGreaterThan(0);
  });

  it("a car park's rows hold as many bays as their painted lines, however the lot stretches", () => {
    const ids = BUILDING_TYPES.map((t) => t.id).filter((id) => ["big-box-centre", "regional-mall"].includes(id));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const t = BUILDING_TYPES.find((b) => b.id === id);
      const m = theme.model(id, 0, t?.width[1] ?? 8, theme.modelDepth(id));
      const rows = m.bayRows ?? new Float32Array(0);
      expect(rows.length / BAY_ROW_STRIDE, id).toBeGreaterThanOrEqual(1);
      for (const sx of [0.9, 1, 1.13]) {
        let bays = 0;
        for (let o = 0; o + BAY_ROW_STRIDE <= rows.length; o += BAY_ROW_STRIDE) bays += baysAlong(rows[o] ?? 0, rows[o + 1] ?? 0, rows[o + 4] ?? 1, sx);
        // Each row's asphalt is a face of four corners whose window bays are its painted bays (theme/model.ts, `baysOn`).
        let corners = 0;
        let painted = 0;
        for (let v = 0; v * 4 < m.facades.length; v++) {
          if (m.facades[v * 4 + 3] !== FACADE.bays) continue;
          corners++;
          painted += baysOn(m, v, sx, 1);
        }
        expect(corners, id).toBe((4 * rows.length) / BAY_ROW_STRIDE);
        expect(bays, `${id} at ${sx}`).toBeGreaterThan(20);
        expect(bays, `${id} at ${sx}`).toBe(painted / 4);
      }
    }
  });

  it("park the same cars on the same lots every time, a share of the spots by kind", () => {
    const spots: number[] = [];
    for (let id = 0; id < 400; id++) for (let k = 0; k < 3; k++) spots.push(id, id * 20 + k * 3, 1, 50, Math.PI / 2, id % 2);
    const data = Float32Array.from(spots);
    const a = lotCars(SEED, data, "balanced", PAINTS);
    expect(Array.from(lotCars(SEED, data, "balanced", PAINTS))).toEqual(Array.from(a));
    const parked = a.length / PARKED_STRIDE;
    const share = STREET_PROPS.parked.share.balanced;
    const expected = 600 * share.drive + 600 * share.bay;
    expect(Math.abs(parked - expected)).toBeLessThan(expected * 0.15);
    expect(lotCars(SEED, data, "high", PAINTS).length / PARKED_STRIDE).toBeGreaterThan(parked);
    // A building's cars do not hang on the others': the same spots alone park the same cars.
    const alone = lotCars(SEED, data.subarray(30 * LOT_CAR_STRIDE, 33 * LOT_CAR_STRIDE), "balanced", PAINTS);
    const fromAll = Array.from(a).filter((_, i) => {
      const o = i - (i % PARKED_STRIDE);
      const x = a[o] ?? 0;
      return x >= 200 && x < 220;
    });
    expect(Array.from(alone)).toEqual(fromAll);
  });

  it("a mirrored model keeps its car spots and mouths on its drives", () => {
    const depth = theme.modelDepth(houseId);
    for (let k = 0; k < theme.modelCount(houseId); k++) {
      const m = theme.model(houseId, k, 2, depth);
      const cars = m.carSpots ?? new Float32Array(0);
      const mouths = m.driveMouths ?? new Float32Array(0);
      for (let o = 0; o + 2 < mouths.length; o += 3) expect(mouths[o] ?? 0).toBeLessThan(mouths[o + 1] ?? 0);
      for (let o = 0; o + CAR_SPOT_STRIDE <= cars.length; o += CAR_SPOT_STRIDE) expect(Math.cos(cars[o + 2] ?? 0)).toBeCloseTo(0, 5);
    }
    expect(MOUTH_STRIDE).toBe(4);
  });
});

describe("the street props' features", () => {
  it("draw street trees, hydrants and parked cars from Balanced, the denser props at High, and the lamps at Low as before", () => {
    expect(VISUAL_FEATURES.streetTrees).toBe("balanced");
    expect(VISUAL_FEATURES.hydrants).toBe("balanced");
    expect(VISUAL_FEATURES.parkedCars).toBe("balanced");
    expect(VISUAL_FEATURES.carPaint).toBe("balanced");
    expect(VISUAL_FEATURES.denseProps).toBe("high");
    expect(VISUAL_FEATURES.roadProps).toBe("low");
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(featureOn("streetTrees", "low", backend)).toBe(false);
      expect(featureOn("parkedCars", "balanced", backend)).toBe(true);
      expect(featureOn("denseProps", "balanced", backend)).toBe(false);
      expect(featureOn("roadProps", "low", backend)).toBe(true);
    }
  });
});
