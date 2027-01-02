// Random junctions of every kind of road, judged from the triangles drawn (junction-audit.ts), so a new way for roads to
// meet is caught here rather than in someone's city.
import { describe, expect, it } from "vitest";
import {
  CHUNKS_PER_SIDE,
  applyRoadDelta,
  createBareState,
  creditMilestones,
  drainRoadChanges,
  encodeRoadDelta,
  fundCity,
  generateTerrain,
  recordRoadChanges,
  roadTypeIndex,
  step,
  submit,
  unlockMilestone,
  type SimState,
} from "@city-council/sim";
import {
  PROP_STRIDE,
  RoadChunks,
  buildRoadChunk,
  buildStreetChunk,
  junctionAt,
  liveNode,
  liveRoadSegment,
  roadSegmentsAt,
  roadTypeOf,
  segPath,
  trimAt,
  type Junction,
  type RoadNet,
} from "../src/render/road-geometry";
import { auditJunctions, depthIn } from "./junction-audit";

const SEED = 2026;
const terrain = generateTerrain(SEED);

type Place = [x: number, z: number];

const HIGHWAYS = ["highway", "highwayRamp", "highwayOneWay"];
const STREETS = ["street", "avenue", "oneWay", "largeAvenue", "oneWay3"];
const KINDS = { highways: HIGHWAYS, streets: STREETS, both: [...HIGHWAYS, ...STREETS] };

/** Repeatable numbers in [0, 1), the same on every machine. */
function numbers(seed: number): () => number {
  let a = Math.imul(seed, 0x9e3779b1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Eighths of a metre, which the sim keeps exactly. */
const eighth = (v: number) => Math.round(v * 8) / 8;

function start(): SimState {
  const state = createBareState(SEED);
  creditMilestones(state, unlockMilestone("highways") + 1);
  fundCity(state, 1_000_000_000);
  return state;
}

let seq = 0;

/** Sends one command; false where the sim refuses it. */
function send(state: SimState, type: string, payload: Record<string, unknown>): boolean {
  if (!submit(state, { seq: ++seq, playerId: "p1", type, payload } as Parameters<typeof submit>[1]).ok) return false;
  step(state);
  return true;
}

const build = (state: SimState, from: Place, to: Place, type: string, level: string, toLevel = level) =>
  send(state, "BuildRoad", { from: { x: from[0], z: from[1] }, to: { x: to[0], z: to[1] }, type, level, toLevel });

const nodeAt = (net: RoadNet, x: number, z: number) => [...Array(net.nodeX.length).keys()].find((n) => liveNode(net, n) && net.nodeX[n] === x && net.nodeZ[n] === z) ?? -1;

const CENTRE: Place = [4400, 4600];

/**
 * Two to five roads meeting at `CENTRE` at random angles, half of them
 * starting on one or two short pieces that may bend off or be of another
 * type, and what they are. Null where the sim refuses one.
 */
function randomJunction(seed: number, types: readonly string[]): { net: RoadNet; roads: string[] } | null {
  const r = numbers(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(r() * from.length)] as T;
  const state = start();
  const level = types === STREETS ? "ground" : pick(["ground", "elevated1"]);
  const count = 2 + Math.floor(r() * 3.3);
  const first = r() * 2 * Math.PI;
  const roads: string[] = [];
  for (let i = 0; i < count; i++) {
    let angle = first + (i === 0 ? 0 : Math.PI + (i === 1 && r() < 0.6 ? 0 : (r() - 0.5) * (r() < 0.6 ? 2.6 : 5)));
    const inward = r() < 0.5;
    const pieces = r() < 0.5 ? 1 : pick([2, 3]);
    const type = pick(types);
    let at = CENTRE;
    for (let k = 0; k < pieces; k++) {
      const last = k === pieces - 1;
      const length = last ? 70 + r() * 60 : pick([11, 14, 20, 30, 45]);
      const to: Place = [eighth(at[0] + Math.cos(angle) * length), eighth(at[1] + Math.sin(angle) * length)];
      const kind = k > 0 && r() < 0.4 ? pick(types) : type;
      const down = last && level !== "ground" && r() < 0.4 ? "ground" : level;
      roads.push(`${kind} ${inward ? "from" : "to"} ${to.join(",")}${down === level ? "" : " down"}`);
      if (!(inward ? build(state, to, at, kind, down, level) : build(state, at, to, kind, level, down))) return null;
      at = to;
      angle += pick([0, 0, 0.05, -0.09, 0.3, -0.4]);
    }
  }
  return { net: state.roads, roads };
}

/** Samples, a metre apart, that may be off: a few at a sharp tip, or where a sidewalk narrows away into a highway's shoulder. A junction that looks wrong has dozens. */
const TRACE = 15;

describe("every junction (#1100)", () => {
  for (const [kind, types] of Object.entries(KINDS)) {
    it(`of ${kind} at random angles, on short pieces or not, has one surface under every lane and nothing standing on it`, () => {
      const flawed: string[] = [];
      let judged = 0;
      for (let seed = 1; seed <= 120; seed++) {
        const made = randomJunction(seed, types);
        if (!made) continue;
        judged++;
        for (const f of auditJunctions(made.net, terrain, [nodeAt(made.net, ...CENTRE)], 60)) {
          if (f.gap + f.double + f.wall > TRACE) flawed.push(`#${seed} gap ${f.gap} double ${f.double} wall ${f.wall}, ${f.at}: ${made.roads.join("; ")}`);
        }
      }
      expect(judged).toBeGreaterThan(50);
      expect(flawed).toEqual([]);
    });
  }

  it("standing close to another has one surface under every lane and nothing standing on it, round both (#1102)", () => {
    const flawed: string[] = [];
    let judged = 0;
    const pairs = [
      ["street", "street"],
      ["avenue", "avenue"],
      ["largeAvenue", "street"],
      ["highwayOneWay", "highwayRamp"],
    ] as const;
    const turns = [30, 45, 90, 120, 150];
    for (const [through, side] of pairs) {
      for (const apart of [12, 20, 30, 45]) {
        for (const first of turns) {
          for (const second of turns) {
            for (const across of [1, -1]) {
              // Two roads off one side at one angle lie over each other all the way, not only at the junctions.
              if (across === 1 && first === second) continue;
              const state = start();
              const [x, z] = CENTRE;
              const off = (from: number, turn: number, way: number): Place => [
                eighth(x + from + 100 * Math.cos((turn * Math.PI) / 180)),
                eighth(z + 100 * way * Math.sin((turn * Math.PI) / 180)),
              ];
              const built =
                build(state, [x - 120, z], [x + 120 + apart, z], through, "ground") &&
                build(state, CENTRE, off(0, first, 1), side, "ground") &&
                build(state, [x + apart, z], off(apart, second, across), side, "ground");
              if (!built) continue;
              judged++;
              for (const f of auditJunctions(state.roads, terrain, [nodeAt(state.roads, x, z)], 60)) {
                if (f.gap + f.double + f.wall > TRACE)
                  flawed.push(`${side}s off ${through} ${apart} m apart at ${first} and ${second * across} degrees: gap ${f.gap} double ${f.double} wall ${f.wall}, ${f.at}`);
              }
            }
          }
        }
      }
    }
    expect(judged).toBeGreaterThan(500);
    expect(flawed).toEqual([]);
  }, 60_000);

  it("shares a road with the junction at its other end, neither's cut lying over the other's", () => {
    const over: string[] = [];
    let judged = 0;
    /** Notes every road whose two ends are cut back further than it is long. */
    const judge = (net: RoadNet, what: string) => {
      judged++;
      for (let seg = 0; seg < net.segFlags.length; seg++) {
        if (!liveRoadSegment(net, seg)) continue;
        const [a, b] = [net.segA[seg] ?? -1, net.segB[seg] ?? -1].map((n) => trimAt(junctionAt(net, n), seg)) as [number, number];
        const { length } = segPath(net, seg);
        if (a + b > length + 0.01) over.push(`${what}: ${roadTypeOf(net, seg).id} of ${length.toFixed(1)} m cut ${a.toFixed(1)} and ${b.toFixed(1)}`);
      }
    };
    for (const types of Object.values(KINDS)) {
      for (let seed = 1; seed <= 150; seed++) {
        // Two junctions joined by a road of one to three pieces, each of any type, with two or three more roads at either end.
        const r = numbers(seed);
        const pick = <T>(from: readonly T[]): T => from[Math.floor(r() * from.length)] as T;
        const state = start();
        let at = CENTRE;
        let angle = r() * 2 * Math.PI;
        for (let k = pick([1, 2, 3]); k > 0; k--) {
          const length = pick([12, 20, 35, 60, 90]);
          const to: Place = [eighth(at[0] + Math.cos(angle) * length), eighth(at[1] + Math.sin(angle) * length)];
          build(state, at, to, pick(types), "ground");
          at = to;
          angle += pick([0, 0, 0.1, -0.5]);
        }
        for (const end of [CENTRE, at]) {
          for (let k = pick([2, 3]); k > 0; k--) {
            const away = r() * 2 * Math.PI;
            build(state, end, [eighth(end[0] + Math.cos(away) * 110), eighth(end[1] + Math.sin(away) * 110)], pick(types), "ground");
          }
        }
        judge(state.roads, `#${seed}`);
      }
    }
    // A run longer than one cut can go, with a road forking back over it at either end.
    for (const type of ["largeAvenue", "avenue"]) {
      for (const pieces of [
        [12, 70, 12],
        [70, 10, 15],
      ]) {
        const state = start();
        let x = CENTRE[0];
        const z = CENTRE[1];
        for (const length of pieces) build(state, [x, z], [(x += length), z], type, "ground");
        build(state, CENTRE, [CENTRE[0] + 104, z + 60], type, "ground");
        build(state, CENTRE, [CENTRE[0] - 100, z - 20], type, "ground");
        build(state, [x, z], [x - 104, z - 60], type, "ground");
        build(state, [x, z], [x + 100, z + 20], type, "ground");
        judge(state.roads, `${type} ${pieces.join(", ")}`);
      }
    }
    // Two junctions close enough to be drawn as one, or three, at either end of one road.
    for (const type of ["street", "avenue"]) {
      for (const between of [30, 40, 50, 60]) {
        for (const close of [12, 16]) {
          for (const lean of [40, 60, 90, 130]) {
            const state = start();
            const [x, z] = CENTRE;
            const stops = [0, close, close + between, 2 * close + between];
            build(state, [x - 100, z], [x + (stops[3] ?? 0) + 100, z], type, "ground");
            stops.forEach((s, k) =>
              build(
                state,
                [x + s, z],
                [eighth(x + s + 100 * Math.cos((lean * Math.PI) / 180)), eighth(z + (k % 2 ? -100 : 100) * Math.sin((lean * Math.PI) / 180))],
                type,
                "ground",
              ),
            );
            judge(state.roads, `${type}s at ${lean} degrees, ${close} m apart in pairs ${between} m apart`);
          }
        }
      }
    }
    expect(judged).toBeGreaterThan(400);
    expect(over).toEqual([]);
  });

  it("drawn as one with others has no traffic light or sign standing in it (#1102)", () => {
    const inside: string[] = [];
    let lights = 0;
    for (const between of [[14], [20], [12, 16], [12, 28]]) {
      for (const side of ["street", "avenue"]) {
        const state = start();
        let at = CENTRE;
        build(state, [at[0] - 120, at[1]], at, "avenue", "ground");
        for (const length of between) {
          const to: Place = [at[0] + length, at[1] + 3];
          build(state, at, to, "avenue", "ground");
          at = to;
        }
        build(state, at, [at[0] + 120, at[1]], "avenue", "ground");
        for (const [end, way] of [
          [CENTRE, 1],
          [at, -1],
        ] as const)
          build(state, end, [end[0] + 90 * way, end[1] + 90 * way], side, "ground");
        const net = state.roads;
        const lead = junctionAt(net, junctionAt(net, nodeAt(net, ...CENTRE))?.partOf?.lead ?? -1);
        expect(lead?.joined?.members).toHaveLength(2);
        const index = new RoadChunks();
        index.reset(net);
        for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
          const nodes = index.chunkNodes[c];
          if (!nodes?.size) continue;
          const g = buildRoadChunk(net, terrain, c, index.chunkSegs[c] ?? [], nodes, (n) => junctionAt(net, n));
          for (const props of [g.signals, g.yields]) {
            for (let o = 0; o < props.length; o += PROP_STRIDE) {
              lights++;
              if (depthIn(lead?.ring ?? [], props[o] ?? 0, props[o + 2] ?? 0) > 0) inside.push(`${side} ${between.join(", ")}: ${props[o]},${props[o + 2]}`);
            }
          }
        }
      }
    }
    expect(lights).toBeGreaterThan(8);
    expect(inside).toEqual([]);
  });

  it("of a highway and three ramps stays sound whichever pieces of the middle ramp are upgraded", () => {
    const [x, z] = CENTRE;
    for (const level of ["ground", "elevated1"]) {
      for (const kinds of [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => [0, 1, 2].map((k) => (bits & (1 << k) ? "highwayOneWay" : "highwayRamp")))) {
        const state = start();
        const stops: Place[] = [CENTRE, [x + 11.875, z + 1], [x + 58.5, z - 2], [x + 170, z - 10]];
        const built = [
          build(state, [x - 150, z], CENTRE, "highway", level),
          build(state, [x + 100, z - 60], CENTRE, "highwayRamp", level),
          build(state, CENTRE, [x + 100, z + 60], "highwayRamp", level),
          ...kinds.map(() => true),
        ];
        kinds.forEach((_, k) => (built[3 + k] = build(state, stops[k + 1] as Place, stops[k] as Place, "highwayRamp", level)));
        expect(built).not.toContain(false);
        // Upgraded after it was built, as a player does it.
        const net = state.roads;
        kinds.forEach((type, k) => {
          const [a, b] = [nodeAt(net, ...(stops[k] as Place)), nodeAt(net, ...(stops[k + 1] as Place))];
          const seg = roadSegmentsAt(net, a).find((s) => net.segA[s] === b || net.segB[s] === b) ?? -1;
          net.segType[seg] = roadTypeIndex(type);
        });
        const flaws = auditJunctions(net, terrain, [nodeAt(net, x, z)], 60).filter((f) => f.gap + f.double + f.wall > TRACE);
        expect(flaws, `${level} ${kinds.join(", ")}`).toEqual([]);
      }
    }
  });

  it("is drawn again wherever an edit near it moves it", () => {
    // Towns grown road by road across the corner of four chunks, with upgrades and bulldozing between.
    const missed: string[] = [];
    let edits = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const r = numbers(seed);
      const pick = <T>(from: readonly T[]): T => from[Math.floor(r() * from.length)] as T;
      const state = start();
      recordRoadChanges(state.roads);
      const copy = structuredClone(state.roads);
      const index = new RoadChunks();
      index.reset(copy);
      const types = pick(Object.values(KINDS));
      const level = types === STREETS ? "ground" : pick(["ground", "elevated1"]);
      const drawn = new Map<number, string>();
      const draw = (from: RoadChunks, c: number, junctions: (n: number) => Junction | null) => {
        const [segs, nodes] = [from.chunkSegs[c] ?? [], from.chunkNodes[c] ?? []];
        const g = buildRoadChunk(copy, terrain, c, segs, nodes, junctions);
        const w = buildStreetChunk(copy, terrain, c, segs, nodes, junctions);
        return JSON.stringify([g.surface.positions, g.markings.positions, g.lines.positions, g.signals, g.yields, w.sidewalks.positions, w.lamps].map((p) => Array.from(p)));
      };
      const place = (n: number): Place => [copy.nodeX[n] ?? 0, copy.nodeZ[n] ?? 0];
      for (let i = 0; i < 14; i++) {
        const nodes = [...Array(copy.nodeX.length).keys()].filter((n) => liveNode(copy, n));
        const segs = [...Array(copy.segFlags.length).keys()].filter((s) => liveRoadSegment(copy, s));
        const kind = r();
        let sent: boolean;
        if (segs.length > 3 && kind < 0.3) {
          const seg = pick(segs);
          const named = { segments: [seg], ends: [[...place(copy.segA[seg] ?? -1), ...place(copy.segB[seg] ?? -1)]], types: [roadTypeOf(copy, seg).id] };
          sent = kind < 0.2 ? send(state, "UpgradeRoad", { ...named, type: pick(types) }) : send(state, "BulldozeRoad", named);
        } else {
          const from: Place = nodes.length === 0 || r() < 0.1 ? [Math.round(4480 + r() * 40), Math.round(4480 + r() * 40)] : place(pick(nodes));
          const [angle, length] = [r() * 2 * Math.PI, pick([12, 16, 25, 40, 70, 110])];
          const to: Place = nodes.length > 1 && r() < 0.25 ? place(pick(nodes)) : [eighth(from[0] + Math.cos(angle) * length), eighth(from[1] + Math.sin(angle) * length)];
          sent = r() < 0.4 ? build(state, to, from, pick(types), level) : build(state, from, to, pick(types), level);
        }
        const changes = sent ? drainRoadChanges(state.roads) : null;
        if (!changes) continue;
        edits++;
        const delta = encodeRoadDelta(state.roads, changes);
        expect(applyRoadDelta(copy, delta)).not.toBeTypeOf("string");
        const cache = new Map<number, Junction | null>();
        const junctions = (n: number) => {
          let j = cache.get(n);
          if (j === undefined) cache.set(n, (j = junctionAt(copy, n)));
          return j;
        };
        for (const c of index.apply(copy, delta.nodeIds, delta.segIds)) drawn.set(c, draw(index, c, junctions));
        const fresh = new RoadChunks();
        fresh.reset(copy);
        for (let c = 0; c < CHUNKS_PER_SIDE * CHUNKS_PER_SIDE; c++) {
          if ((fresh.chunkSegs[c]?.size ?? 0) + (fresh.chunkNodes[c]?.size ?? 0) > 0 && drawn.get(c) !== draw(fresh, c, junctions)) missed.push(`#${seed} edit ${i} chunk ${c}`);
        }
      }
    }
    expect(edits).toBeGreaterThan(200);
    expect(missed).toEqual([]);
  });
});
