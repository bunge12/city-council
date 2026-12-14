import { describe, expect, it } from "vitest";
import {
  BUILDING_MARKS,
  CONNECTION_MARKS,
  GROUND_COVER,
  LANDMARK_PREVIEW,
  MAP_PINS,
  MARK_CONTRAST,
  PLAN_OUTLINES,
  PRESETS,
  ROADS,
  ROAD_PREVIEW,
  ROUTE_LINE,
  SNAP_MARKS,
  WATER,
  ZONE_PREVIEW,
  featureOn,
  type Preset,
} from "../src/render/config";
import { TERRAIN_COLOURS } from "../src/render/terrain-material";
import { NORTH_AMERICAN } from "../src/theme/north-american";
import { buildZoneMarks } from "../src/render/zone-preview";
import { linearRgb } from "../src/render/road-geometry";

// Issue M5.5-17 (#670): every tool preview and mark stands apart from the
// ground it is drawn over, at every preset. The marks are drawn over the
// tone mapping and the grade, and are not hazed (pipeline.ts, `hazeLess`),
// so a mark is the colour its config gives at every preset. What changes
// between presets is the ground under it: Low's terrain bands against
// Balanced's and High's ground cover, Low's flat water against the water
// material's shallows and depths. Each ground is taken in full sun and in
// shade (`MARK_CONTRAST.light`), and the mark laid over it at its opacity
// in linear light. That is an approximation: at Balanced and High the ground
// is tone mapped and graded before the mark goes over it, which is more than
// a scale, and the sun and shade bounds stand in for it. The mark must then differ from the
// bare ground by at least `MARK_CONTRAST.least` in OKLab, a perceptual
// colour space where 0.1 is a plain difference and 0.02 about the least an
// eye tells apart. The zone preview's cells are drawn in the zones'
// legend colours, some of them close to the ground by design (the darkest
// green to a meadow), so each cell is framed in a colour that is checked.

type Rgb = readonly [number, number, number];

const hex = (h: number): Rgb => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
const toLinear = (c: Rgb): Rgb => c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as unknown as Rgb;

/** Linear sRGB to OKLab (Björn Ottosson, 2020). */
function oklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** OKLab distance between two linear colours. */
function difference(a: Rgb, b: Rgb): number {
  const [x, y] = [oklab(a), oklab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** The ground of each kind that `preset` draws, by name, as sRGB hex. */
function grounds(preset: Preset): Record<string, Record<string, number>> {
  const cover = featureOn("groundCover", preset, "webgl2");
  const waterLook = featureOn("waterMaterial", preset, "webgl2");
  const lot = NORTH_AMERICAN.fixed;
  return {
    asphalt: { ...ROADS.surface, parking: lot.asphalt },
    sidewalk: { top: ROADS.sidewalks.top, kerb: ROADS.sidewalks.kerb, paving: lot.paving, concrete: lot.concrete },
    grass: cover
      ? { meadow: GROUND_COVER.colours.meadow, meadowDry: GROUND_COVER.colours.meadowDry, scrub: GROUND_COVER.colours.scrub, lawn: lot.lawn }
      : { grass: TERRAIN_COLOURS.grass, lawn: lot.lawn },
    sand: cover ? { sand: GROUND_COVER.colours.sand, wetSand: TERRAIN_COLOURS.wetSand } : { sand: TERRAIN_COLOURS.sand, wetSand: TERRAIN_COLOURS.wetSand },
    water: waterLook ? { shallow: WATER.shallow, deep: WATER.deep } : { water: WATER.low.colour },
  };
}

interface Mark {
  name: string;
  colour: number;
  opacity: number;
}

/** Every tool preview and mark, at each opacity it is drawn at. */
function marks(): Mark[] {
  const out: Mark[] = [];
  const add = (group: string, colours: Record<string, number>, opacity: number) => {
    for (const [k, v] of Object.entries(colours)) out.push({ name: `${group}.${k}`, colour: v, opacity });
  };
  add("ROAD_PREVIEW", ROAD_PREVIEW.colours, ROAD_PREVIEW.opacity);
  add("PLAN_OUTLINES", PLAN_OUTLINES.colours, PLAN_OUTLINES.lineOpacity);
  add("SNAP_MARKS", SNAP_MARKS.colours, SNAP_MARKS.opacity);
  // A zone's cells are framed (ZONE_PREVIEW.edge): the frame is what must stand apart, the colour inside it is the legend's.
  add("ZONE_PREVIEW", { erase: ZONE_PREVIEW.erase, edge: ZONE_PREVIEW.edge.colour }, ZONE_PREVIEW.opacity);
  add("LANDMARK_PREVIEW", { ok: LANDMARK_PREVIEW.ok, refused: LANDMARK_PREVIEW.refused }, LANDMARK_PREVIEW.opacity);
  add("BUILDING_MARKS", { clear: BUILDING_MARKS.clear }, BUILDING_MARKS.clearOpacity);
  add("BUILDING_MARKS", { hover: BUILDING_MARKS.hover }, BUILDING_MARKS.hoverOpacity);
  add("BUILDING_MARKS", { bulldoze: BUILDING_MARKS.bulldoze }, BUILDING_MARKS.bulldozeOpacity);
  add("ROUTE_LINE", { core: ROUTE_LINE.coreColour, casing: ROUTE_LINE.casingColour }, 1);
  add("MAP_PINS", { car: MAP_PINS.car, origin: MAP_PINS.origin, destination: MAP_PINS.destination }, 1);
  add("CONNECTION_MARKS", { disc: CONNECTION_MARKS.disc }, CONNECTION_MARKS.opacity);
  // Dimmed on purpose, and held to half the figure (MARK_CONTRAST.faint): what is sent and waiting for the sim, and the
  // route where something stands in front of it. A plan's fill, at PLAN_OUTLINES.fillOpacity, is a wash under its
  // dashes that keeps the plan's place at district zoom: the dashes over it are the mark, and are checked.
  add("ZONE_PREVIEW.pending", { erase: ZONE_PREVIEW.erase, edge: ZONE_PREVIEW.edge.colour }, ZONE_PREVIEW.pendingOpacity);
  add("LANDMARK_PREVIEW.pending", { ok: LANDMARK_PREVIEW.ok, refused: LANDMARK_PREVIEW.refused }, LANDMARK_PREVIEW.pendingOpacity);
  add("BUILDING_MARKS.pending", { clear: BUILDING_MARKS.clear }, BUILDING_MARKS.pendingOpacity);
  add("ROUTE_LINE.hidden", { core: ROUTE_LINE.coreColour }, ROUTE_LINE.hiddenOpacity);
  return out;
}

/** Whether `mark` stands back on purpose: named in `MARK_CONTRAST.faint`, or a group of it is. */
const isFaint = (mark: Mark): boolean => MARK_CONTRAST.faint.some((f) => mark.name === f || mark.name.startsWith(`${f}.`));

/** How far `mark` drawn over `ground` lit by `light` stands from the ground alone. */
function standsApart(mark: Mark, ground: number, light: number): number {
  const under = toLinear(hex(ground)).map((v) => v * light) as unknown as Rgb;
  const top = toLinear(hex(mark.colour));
  const shown = top.map((v, k) => v * mark.opacity + (under[k] ?? 0) * (1 - mark.opacity)) as unknown as Rgb;
  return difference(shown, under);
}

describe("the tool marks against the ground at every preset (M5.5-17)", () => {
  it("checks the five grounds of every preset, and every mark", () => {
    for (const preset of PRESETS) expect(Object.keys(grounds(preset))).toEqual(["asphalt", "sidewalk", "grass", "sand", "water"]);
    expect(marks().length).toBeGreaterThan(30);
  });

  it("frames each cell of the zone preview, and the frame leaves room for the zone's colour", () => {
    expect(ZONE_PREVIEW.edge.width).toBeGreaterThan(0);
    expect(ZONE_PREVIEW.inset - 2 * ZONE_PREVIEW.edge.width).toBeGreaterThan(0.5);
  });

  it("draws a cell's frame as a ring round its colour, and a lot with no frame as before", () => {
    const cell = { corners: [0, 0, 10, 0, 10, 10, 0, 10], colour: 0x458507 };
    const framed = buildZoneMarks([cell], () => 0, 0.9, 0.3, ZONE_PREVIEW.edge);
    // Eight triangles of ring and two of colour, none of them over another.
    expect(framed.indices.length).toBe(30);
    expect(framed.positions.length).toBe(36);
    const inner = 5 - 5 * (0.9 - 2 * ZONE_PREVIEW.edge.width);
    expect([...framed.colours.slice(0, 3)]).toEqual([...new Float32Array(linearRgb(ZONE_PREVIEW.edge.colour))]);
    expect(framed.positions[0]).toBeCloseTo(0.5);
    expect(framed.positions[12]).toBeCloseTo(inner);
    expect([...framed.colours.slice(24, 27)]).toEqual([...new Float32Array(linearRgb(cell.colour))]);
    expect(framed.positions[24]).toBeCloseTo(inner);
    // The colour's two triangles use only its own corners, 8 to 11.
    expect([...framed.indices.slice(24)].every((i) => i >= 8)).toBe(true);
    expect([...framed.indices.slice(0, 24)].every((i) => i < 8)).toBe(true);
    const plain = buildZoneMarks([cell], () => 0, 0.9, 0.3);
    expect(plain.indices.length).toBe(6);
    expect(plain.positions[0]).toBeCloseTo(0.5);
  });

  it("puts the light's range and the least difference in the config", () => {
    expect(MARK_CONTRAST.light.shade).toBeGreaterThan(0);
    expect(MARK_CONTRAST.light.shade).toBeLessThan(MARK_CONTRAST.light.sun);
    expect(MARK_CONTRAST.least).toBeGreaterThanOrEqual(0.08);
  });

  for (const preset of PRESETS) {
    it(`keeps every mark apart from asphalt, sidewalk, grass, sand and water at ${preset}`, () => {
      const failures: string[] = [];
      for (const mark of marks()) {
        if (isFaint(mark)) continue;
        for (const [kind, colours] of Object.entries(grounds(preset))) {
          for (const [name, ground] of Object.entries(colours)) {
            for (const [lit, light] of Object.entries(MARK_CONTRAST.light)) {
              const d = standsApart(mark, ground, light);
              if (d < MARK_CONTRAST.least) failures.push(`${mark.name} over ${kind} (${name}) in ${lit}: ${d.toFixed(3)}`);
            }
          }
        }
      }
      expect(failures).toEqual([]);
    });
  }

  it("holds the faint and dimmed marks, which stand back on purpose, to half the least", () => {
    for (const preset of PRESETS) {
      for (const mark of marks().filter(isFaint)) {
        for (const colours of Object.values(grounds(preset))) {
          for (const ground of Object.values(colours)) {
            for (const light of Object.values(MARK_CONTRAST.light)) {
              expect(standsApart(mark, ground, light), `${mark.name} at ${preset}`).toBeGreaterThanOrEqual(MARK_CONTRAST.least / 2);
            }
          }
        }
      }
    }
  });
});
