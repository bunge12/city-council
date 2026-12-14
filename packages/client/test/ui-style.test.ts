import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GROUND_COVER, LIGHTING, PRESETS, ROADS, WATER, featureOn, type Preset } from "../src/render/config";
import { skyColours, type Rgb } from "../src/render/sky";
import { TERRAIN_COLOURS } from "../src/render/terrain-material";
import { NORTH_AMERICAN } from "../src/theme/north-american";

// Issue M5.5-16 (#669): the interface's colours, read from ui.css, are
// readable over the bright sky and over the ground at every preset. Every
// panel, bar and readout is drawn in `--panel-bg`, which lets the city show
// through a little, so its colour is worked out over each colour behind it:
// the sky's, from sky.ts, and the ground's and the water's, from the render
// config, with black and white as the bounds of anything else behind it
// (roads, roofs, canopy). Text needs 4.5:1 against it (WCAG AA), and an
// icon 3:1 (WCAG's non-text contrast). Today the panel is opaque enough that
// the bounds decide it; the named colours say which backdrop failed if a
// lighter, clearer panel is tried. Since M5.5-17 the ground also holds the
// new ground the city is built on: the road surfaces, the sidewalks and the
// lots' lawns, paving, concrete and car parks.

const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
const root = /:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";

/** A custom property set on `:root` in ui.css. */
function property(name: string): string {
  const m = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(root);
  if (!m?.[1]) throw new Error(`ui.css sets no --${name} on :root`);
  return m[1].trim();
}

type Rgba = readonly [number, number, number, number];

/** A CSS colour, `#rgb`, `#rrggbb` or `rgb(r g b / a)`, as sRGB 0 to 255 and alpha 0 to 1. */
function parse(colour: string): Rgba {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour);
  if (hex?.[1]) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const rgb = /^rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+)\s*)?\)$/.exec(colour);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  throw new Error(`cannot read the colour ${colour}`);
}

/** A colour property, following `var(--x)` to what it names. */
function colour(name: string): Rgba {
  const value = property(name);
  const v = /^var\(--([a-z0-9-]+)\)$/.exec(value);
  return v?.[1] ? colour(v[1]) : parse(value);
}

const hex = (h: number): Rgb => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
/** Linear light, 0 to 1, as the sky's colours are given, to sRGB 0 to 255. */
const encode = (c: Rgb): Rgb => c.map((v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.min(v, 1), 1 / 2.4) - 0.055)) as unknown as Rgb;
/** `top` laid over `under`. */
const over = (top: Rgba, under: Rgb): Rgb => [0, 1, 2].map((k) => (top[k] ?? 0) * top[3] + (under[k] ?? 0) * (1 - top[3])) as unknown as Rgb;

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The sky's colours as drawn at every preset: Low's gradient is made from the same ones (sky.ts). */
const sky = (() => {
  const c = skyColours(LIGHTING.sun.direction);
  return { zenith: c.zenith, toward: c.toward, away: c.away, highToward: c.highToward, highAway: c.highAway };
})();

/** The ground and the water each preset draws. */
function ground(preset: Preset): Record<string, number> {
  // Ground cover replaces the meadow and the scrub; the terrain's own bands still show past it, such as upland and snow.
  const cover = featureOn("groundCover", preset, "webgl2") ? { ...TERRAIN_COLOURS, ...GROUND_COVER.colours } : TERRAIN_COLOURS;
  const roads = Object.fromEntries(Object.entries(ROADS.surface).map(([k, v]) => [`road ${k}`, v]));
  const lot = NORTH_AMERICAN.fixed;
  const built = { sidewalk: ROADS.sidewalks.top, kerb: ROADS.sidewalks.kerb, lawn: lot.lawn, paving: lot.paving, concrete: lot.concrete, parking: lot.asphalt };
  return { ...cover, ...roads, ...built, black: 0x000000, white: 0xffffff, waterLow: WATER.low.colour, waterShallow: WATER.shallow, waterDeep: WATER.deep };
}

/** Everything a panel can sit over at `preset`, by name, in sRGB. */
function backdrops(preset: Preset): [string, Rgb][] {
  return [
    ...Object.entries(sky).map(([k, v]): [string, Rgb] => [`sky ${k}`, encode(v)]),
    ...Object.entries(ground(preset)).map(([k, v]): [string, Rgb] => [`ground ${k}`, hex(v)]),
  ];
}

const opaque = (c: Rgba): Rgb => [c[0], c[1], c[2]];

describe("the interface's colours over the sky and the ground (M5.5-16)", () => {
  const panel = colour("panel-bg");
  const text = { ink: colour("ink"), "ink-soft": colour("ink-soft"), "bad-ink": colour("bad-ink") };

  it("has a panel that lets the city show through, but only a little", () => {
    expect(panel[3]).toBeGreaterThanOrEqual(0.8);
    expect(panel[3]).toBeLessThan(1);
  });

  it("checks the backdrops of every preset, the sky's and the ground's", () => {
    for (const preset of PRESETS) {
      const names = backdrops(preset).map(([n]) => n);
      expect(names.filter((n) => n.startsWith("sky")).length).toBe(5);
      expect(names.filter((n) => n.startsWith("ground")).length).toBeGreaterThan(5);
      expect(names).toContain("ground black");
      expect(names).toContain("ground white");
    }
  });

  for (const preset of PRESETS) {
    it(`keeps text at 4.5:1 on a panel at ${preset}, whatever is behind it`, () => {
      for (const [where, behind] of backdrops(preset)) {
        const bg = over(panel, behind);
        for (const [name, c] of Object.entries(text)) {
          const ratio = contrast(opaque(c), bg);
          expect(ratio, `--${name} on a panel over the ${where}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`keeps icons at 3:1 and a button's words and keys at 4.5:1 at ${preset}, whatever is behind the panel`, () => {
      for (const [where, behind] of backdrops(preset)) {
        const bg = over(panel, behind);
        const button = over(colour("control-bg"), bg);
        // An icon outside a button is drawn in --icon; one in a button, like its words, in the button's --ink.
        const icon = contrast(opaque(colour("icon")), bg);
        expect(icon, `--icon on a panel over the ${where}: ${icon.toFixed(2)}`).toBeGreaterThanOrEqual(3);
        const words = contrast(opaque(colour("ink")), button);
        expect(words, `--ink on a button over the ${where}: ${words.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
        const key = contrast(opaque(colour("ink-soft")), over(colour("kbd-bg"), button));
        expect(key, `--ink-soft on a key over the ${where}: ${key.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it("keeps the words, icon and key of a pressed button, and a tooltip's text, at 4.5:1", () => {
    expect(contrast(opaque(colour("accent-ink")), opaque(colour("accent")))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(opaque(colour("tip-ink")), opaque(colour("tip-bg")))).toBeGreaterThanOrEqual(4.5);
  });

  it("sets each part of the panel style as a custom property", () => {
    for (const name of ["panel-bg", "panel-border", "panel-radius", "panel-shadow", "panel-pad", "panel-gap", "heading-size", "heading-weight"]) {
      expect(() => property(name), name).not.toThrow();
    }
  });
});
