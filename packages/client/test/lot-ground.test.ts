// The lot ground and yard trees (M5.5-09, #662): no building stands on bare
// grass, a drive meets the road the lot faces, a car park's verge is broken
// where its drive comes in, from both roads on a through-lot, and a building
// gets the same yard every time it is drawn.

import { describe, expect, it } from "vitest";
import { BUILDING_TYPES, LANDMARKS, ZONING_BALANCE } from "@city-council/sim";
import { VISUAL_FEATURES, featureOn } from "../src/render/config";
import { YARD_STRIDE, yardTrees } from "../src/render/decor";
import { DETAIL_SURFACES, FACADE, GROUND_SURFACES, SURFACE, detailLast, simplify, type ModelArrays } from "../src/theme/model";
import { landmarkTypeId } from "../src/theme/theme";
import { NORTH_AMERICAN as theme } from "../src/theme/north-american";

const CELL = ZONING_BALANCE.cellSize;

/** Every type's and landmark's id, with the widths in cells its lots come in. */
const TYPES: { id: string; widths: number[] }[] = [
  ...BUILDING_TYPES.map((t) => ({ id: t.id, widths: [...new Set([t.width[0], t.width[1]])] })),
  ...LANDMARKS.map((l) => ({ id: landmarkTypeId(l.id), widths: [l.width] })),
];

/** Each model of each type at each of its widths, with its lot in metres. */
function* everyModel(): Generator<{ label: string; id: string; m: ModelArrays; w: number; d: number }> {
  for (const { id, widths } of TYPES) {
    for (const width of widths) {
      for (let k = 0; k < theme.modelCount(id); k++) {
        const depth = theme.modelDepth(id);
        yield { label: `${id} model ${k} width ${width}`, id, m: theme.model(id, k, width, depth), w: width * CELL, d: depth * CELL };
      }
    }
  }
}

/** The triangles of `m` that face up, at or over the ground, with their vertices' surface. */
function upward(m: ModelArrays, keep: (surface: number) => boolean = () => true): number[][] {
  const out: number[][] = [];
  const p = (v: number, k: number) => m.positions[v * 3 + k] ?? 0;
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const [a, b, c] = [m.indices[i] ?? 0, m.indices[i + 1] ?? 0, m.indices[i + 2] ?? 0];
    if ((m.normals[a * 3 + 1] ?? 0) < 0.5 || !keep(m.surfaces[a] ?? 0)) continue;
    if (Math.min(p(a, 1), p(b, 1), p(c, 1)) < 0) continue;
    out.push([p(a, 0), p(a, 2), p(b, 0), p(b, 2), p(c, 0), p(c, 2)]);
  }
  return out;
}

/** Whether (x, z) lies in the triangle `t`, seen from above. */
function inside(t: number[], x: number, z: number): boolean {
  const [ax, az, bx, bz, cx, cz] = t as [number, number, number, number, number, number];
  const s = (px: number, pz: number, qx: number, qz: number) => (qx - px) * (z - pz) - (qz - pz) * (x - px);
  const d1 = s(ax, az, bx, bz);
  const d2 = s(bx, bz, cx, cz);
  const d3 = s(cx, cz, ax, az);
  return !((d1 < -1e-6 || d2 < -1e-6 || d3 < -1e-6) && (d1 > 1e-6 || d2 > 1e-6 || d3 > 1e-6));
}

/** The longest run of x across a lot `w` wide at `z` that triangles of `tris` cover, or with `covered` false that none covers, sampled every 10 cm. */
function longestRun(tris: number[][], w: number, z: number, covered: boolean): number {
  let best = 0;
  let run = 0;
  for (let x = -w / 2 + 0.05; x < w / 2; x += 0.1) {
    if (tris.some((t) => inside(t, x, z)) !== covered) run = 0;
    else best = Math.max(best, (run += 0.1));
  }
  return best;
}

const longestGap = (tris: number[][], w: number, z: number) => longestRun(tris, w, z, false);

describe("the lot ground (M5.5-09)", () => {
  it("covers every lot of every type, landmarks included, so no building stands on bare grass", () => {
    for (const { label, m, w, d } of everyModel()) {
      const tris = upward(m);
      for (let x = -w / 2 + 0.5; x < w / 2; x += 1) {
        for (let z = -d / 2 + 0.5; z < d / 2; z += 1) {
          expect(
            tris.some((t) => inside(t, x, z)),
            `${label}: bare grass at ${x}, ${z}`,
          ).toBe(true);
        }
      }
    }
  });

  it("gives every house and plex a drive from the road the lot faces", () => {
    for (const { label, id, m, w, d } of everyModel()) {
      if (id !== "single-family-home" && id !== "plex") continue;
      // Paving wide enough for a car reaches the lot's front edge, where the sidewalk is.
      const drives = upward(m, (s) => s === SURFACE.paving);
      expect(longestRun(drives, w, d / 2 - 0.05, true), `${label}: no drive wide enough for a car meets the road`).toBeGreaterThanOrEqual(1.9);
    }
  });

  it("gives townhomes a parking pad in front of each wide unit, and townhomes and apartments spots for yard trees", () => {
    for (const { label, id, m } of everyModel()) {
      if (id !== "townhomes" && id !== "apartments") continue;
      expect(m.treeSpots?.length ?? 0, `${label}: no spot for a yard tree`).toBeGreaterThan(0);
    }
    // Two units 7.2 m wide on a lot two cells wide, each with a pad wide enough for a car at the sidewalk.
    const m = theme.model("townhomes", 2, 2, theme.modelDepth("townhomes"));
    const d = theme.modelDepth("townhomes") * CELL;
    const pads = upward(m, (s) => s === SURFACE.paving);
    expect(longestRun(pads, 2 * CELL, d / 2 - 0.05, true)).toBeGreaterThanOrEqual(2.4);
  });

  it("paints bays behind a block only where a lane down its side reaches them", () => {
    for (const { label, m, w } of everyModel()) {
      let bays = 0;
      for (let v = 0; v < m.surfaces.length; v++) if (m.surfaces[v] === SURFACE.asphalt && m.facades[v * 4 + 3] === FACADE.bays) bays++;
      if (bays > 0 && /^(corner-store|restaurant|retail-block|department-store|low-office-block|mid-rise-office|office-slab|apartments)\b/.test(label)) {
        expect(w, `${label}: bays with no lane`).toBeGreaterThanOrEqual(24);
      }
    }
  });

  it("breaks the verge along the road for a drive into every car park and yard, and from both roads on a through-lot", () => {
    const through = new Set(BUILDING_TYPES.filter((t) => t.throughLot).map((t) => t.id));
    let verged = 0;
    for (const { label, id, m, w, d } of everyModel()) {
      const lawn = upward(m, (s) => s === SURFACE.lawn);
      if (upward(m, (s) => s === SURFACE.asphalt || s === SURFACE.concrete).length === 0) continue;
      // A lot paved out to the sidewalk, as a main street's is, has no verge to break.
      if (lawn.length === 0) continue;
      verged++;
      const room = Math.min(6.5, w - 2) - 0.2;
      expect(longestGap(lawn, w, d / 2 - 0.75), `${label}: no way in from the front road`).toBeGreaterThanOrEqual(room);
      if (through.has(id)) {
        expect(longestGap(lawn, w, -d / 2 + 0.75), `${label}: no way in from the back road`).toBeGreaterThanOrEqual(room);
        // And the verge is there either side of the way in, where the lot is wide enough for one.
        expect(longestGap(lawn, w, -d / 2 + 0.75), `${label}: no verge along the back road`).toBeLessThan(w - 1);
      }
    }
    expect(verged).toBeGreaterThan(50);
  });

  it("paints parking bays on the car parks of shops, offices and malls", () => {
    for (const id of ["strip-mall", "big-box-store", "office-pavilion", "regional-mall"]) {
      for (let k = 0; k < theme.modelCount(id); k++) {
        const m = theme.model(id, k, 6, theme.modelDepth(id));
        let bays = 0;
        for (let v = 0; v < m.surfaces.length; v++) if (m.surfaces[v] === SURFACE.asphalt && m.facades[v * 4 + 3] === FACADE.bays) bays++;
        expect(bays, `${id} model ${k}`).toBeGreaterThan(0);
      }
    }
  });

  it("builds the same lot every time", () => {
    for (const id of ["single-family-home", "plex", "townhomes", "strip-mall", "warehouse"]) {
      const a = theme.model(id, 1, 2, theme.modelDepth(id));
      const b = theme.model(id, 1, 2, theme.modelDepth(id));
      expect([...b.positions]).toEqual([...a.positions]);
      expect([...(b.treeSpots ?? [])]).toEqual([...(a.treeSpots ?? [])]);
    }
  });

  it("puts fences and hedges last, so Low draws the model without them", () => {
    let detailed = 0;
    for (const { label, m } of everyModel()) {
      const { model, solid } = detailLast(m);
      expect(model.indices.length, label).toBe(m.indices.length);
      for (let i = 0; i < model.indices.length; i += 3) {
        const detail = DETAIL_SURFACES.includes(model.surfaces[model.indices[i] ?? 0] ?? 0);
        expect(detail, `${label}: triangle ${i / 3}`).toBe(i >= solid);
      }
      if (solid < m.indices.length) detailed++;
    }
    expect(detailed).toBeGreaterThan(10);
  });

  it("leaves the ground out of the far forms", () => {
    for (const { label, m } of everyModel()) {
      const s = simplify(m, { minSpan: 1.5, minSize: 3, keepHeight: 6 });
      if (s === m) continue;
      for (let v = 0; v < s.surfaces.length; v++) expect(GROUND_SURFACES.includes(s.surfaces[v] ?? 0), label).toBe(false);
    }
  });

  it("is in VISUAL_FEATURES: the ground at Low, the fences, hedges and yard trees from Balanced", () => {
    expect(VISUAL_FEATURES.lotGround).toBe("low");
    expect(VISUAL_FEATURES.yardDetail).toBe("balanced");
    expect(VISUAL_FEATURES.yardTrees).toBe("balanced");
    for (const backend of ["webgpu", "webgl2"] as const) {
      expect(featureOn("yardDetail", "low", backend)).toBe(false);
      expect(featureOn("yardTrees", "balanced", backend)).toBe(true);
    }
  });
});

describe("yard trees (M5.5-09)", () => {
  /** Four spots on each of `ids`' lots, around (x, z), in `yardSpots`' layout. */
  const spots = (ids: number[]) =>
    Float32Array.from(ids.flatMap((id) => [0, 1, 2, 3].flatMap((k) => [id, id * 40 + k * 6, 12, 500 + k * 3, 2.2]))) as Float32Array;

  it("plants one to three of a building's spots, the same ones every time", () => {
    const ids = Array.from({ length: 60 }, (_, k) => k + 1);
    const a = yardTrees(2026, spots(ids));
    const b = yardTrees(2026, spots(ids));
    expect([...b.broadleaf.data]).toEqual([...a.broadleaf.data]);
    expect([...b.conifer.data]).toEqual([...a.conifer.data]);
    const counts = new Map<number, number>();
    for (const set of [a.broadleaf, a.conifer]) {
      for (let k = 0; k < set.count; k++) {
        const id = Math.round((set.data[k * 6] ?? 0) / 40);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    expect(counts.size).toBe(ids.length);
    for (const n of counts.values()) expect(n >= 1 && n <= 3).toBe(true);
    expect(new Set(counts.values()).size).toBe(3);
    // Some conifers, mostly broadleaf.
    expect(a.conifer.count).toBeGreaterThan(0);
    expect(a.broadleaf.count).toBeGreaterThan(a.conifer.count);
  });

  it("gives a building the same yard whatever else is in its chunk", () => {
    const alone = yardTrees(7, spots([5]));
    const crowded = yardTrees(7, spots([1, 2, 5, 9]));
    const of5 = (set: { count: number; data: Float32Array }) => {
      const out: number[] = [];
      for (let k = 0; k < set.count; k++) if (Math.round((set.data[k * 6] ?? 0) / 40) === 5) out.push(...set.data.subarray(k * 6, k * 6 + 6));
      return out;
    };
    expect(of5(crowded.broadleaf)).toEqual(of5(alone.broadleaf));
    expect(of5(crowded.conifer)).toEqual(of5(alone.conifer));
  });

  it("stands each tree on its spot, at the lot's ground, a little sunk", () => {
    const { broadleaf, conifer } = yardTrees(1, spots([3]));
    for (const set of [broadleaf, conifer]) {
      for (let k = 0; k < set.count; k++) {
        expect(set.data[k * 6 + 1]).toBeCloseTo(11.7, 5);
        expect(set.data[k * 6 + 3]).toBeGreaterThan(4);
      }
    }
    expect(YARD_STRIDE).toBe(5);
    expect(yardTrees(1, null).broadleaf.count).toBe(0);
  });
});
