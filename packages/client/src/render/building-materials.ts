// The house and industrial materials at Balanced and High (M5.5-12,
// `houseMaterials` and `industrialMaterials` in VISUAL_FEATURES,
// `BUILDING_MATERIALS` in the render config). A house's walls are lap
// siding, brick or stucco and its pitched roof shingles or standing-seam
// metal, by the building's materials (building-tint.ts, `materialsFor`); a
// factory's walls and pitched roofs are ribbed metal; a tank is painted
// steel with welded seams. Each is drawn over the colour Low draws, from
// where the fragment is in the world, and settles to its mean where it
// shrinks below a couple of pixels, so a far wall has no moire. The window
// pattern and the facade shaders draw over them (building-meshes.ts,
// facades.ts).
//
// The surfaces are the theme's material codes (theme/model.ts,
// `MATERIAL_CODES`), which draw as a wall or a roof everywhere else. Two
// uniforms switch them, as the facades' do: a preset switch compiles no
// building shader, and Low's Lambert shader leaves them out altogether
// (materials.ts, `physicalOnly`). Every screen derivative is taken before
// the branch.
//
// The house cladding and the shingles began in the vertical slice
// (M5.5-02, look-slice-materials.ts) with `?look=slice` only; they serve
// every house now. Slop New York has no suburbs and no factories: written
// here.

import { Fn, If, abs, clamp, dot, float, floor, fract, fwidth, max, mix, mod, normalWorld, normalize, positionWorld, select, smoothstep, uniform, vec2, vec3, vec4 } from "three/tsl";
import { Color, type Node } from "three/webgpu";
import { BUILDING_MATERIALS } from "./config";
import { physicalOnly } from "./materials";
import { MATERIAL_CODES } from "../theme/model";
import type { Finish, MaterialFinish, Theme } from "../theme/theme";
import { WALL_MATERIALS } from "../theme/theme";
import { gridLineD, tableCell, tableNoise } from "./noise";

type F = Node<"float">;
type V3 = Node<"vec3">;

/** 1 while the house materials draw. A uniform: a switch changes no shader. */
const houseOn = uniform(0);
/** 1 while the industrial materials draw. */
const industrialOn = uniform(0);

/** Draws the house and the industrial materials, or the walls and roofs Low draws. */
export function setBuildingMaterials(house: boolean, industrial: boolean): void {
  houseOn.value = house ? 1 : 0;
  industrialOn.value = industrial ? 1 : 0;
}

/** Whether the house and industrial materials draw now. */
export function buildingMaterialsNow(): { house: boolean; industrial: boolean } {
  return { house: houseOn.value === 1, industrial: industrialOn.value === 1 };
}

/** A colour as a vec3 node, in the linear working space. */
function lin(hex: number): V3 {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
}

/** 1 where `code`, a whole number carried as a float, is `k`. */
function is(code: F, k: number): Node<"bool"> {
  return code.greaterThan(k - 0.5).and(code.lessThan(k + 0.5));
}

/** Roughness and metalness, each 0 to 1, in one float: exact in a float32 (facades.ts packs the same way). */
function packFinish(roughness: F, metalness: F): F {
  return floor(clamp(roughness, 0, 1).mul(1023).add(0.5))
    .mul(1024)
    .add(floor(clamp(metalness, 0, 1).mul(1023).add(0.5)));
}

/** Which shader a facade over a material draws its doors and courses as (facades.ts): none, a house's, a factory's. */
export const DOOR_STYLE = { none: 0, house: 1, factory: 2 } as const;

/** What the materials need of a building's fragment. */
export interface MaterialInput {
  /** The vertex's surface as the model stores it: a material code, or any other. */
  stored: F;
  /** What Low draws there, linear: the wall's, the roof's or the tank's colour. */
  colour: V3;
  /** The building's materials, packed (building-tint.ts, `packMaterials`), a whole number. */
  materials: F;
  /** A whole number for the building, that its bricks, tabs and pans vary by. */
  seed: F;
  /** Its surface's finish where no material draws. */
  finish: { roughness: F; metalness: F };
  /** How far the building is sunk while it goes up (construction.ts): its courses keep to the building, not the world. */
  sink: F;
  /**
   * Each pattern at its mean, as a wall far off draws it, whatever the pixel covers: a city band block (M5.5-14), flat
   * on the ground, stands for walls and roofs its own slope says nothing of.
   */
  far?: boolean;
}

/** A fragment's material: its colour, its finish, and how its facade draws its doors (`DOOR_STYLE`). */
export interface MaterialLook {
  colour: V3;
  roughness: F;
  metalness: F;
  doors: F;
}

/** The house and industrial materials over Low's colour where they draw, and Low's colour and finish everywhere else. */
export function materialLook(theme: Theme, i: MaterialInput): MaterialLook {
  const M = BUILDING_MATERIALS;
  const finishes = theme.materials.finishes;
  const fin = (name: MaterialFinish): Finish => finishes[name];
  const C = MATERIAL_CODES;
  const look = Fn(() => {
    // Where the fragment is on the building as it stands when built, so its courses do not slide up as it rises.
    const wp = positionWorld.add(vec3(0, i.sink, 0));
    // The surface's horizontal direction in the world, and where the fragment is along it: up a wall or a roof
    // its courses follow the height, along it its boards, bricks and ribs. Every derivative before the branch.
    const n = normalWorld;
    const across = normalize(vec3(n.z.negate(), 0, n.x.add(1e-5)));
    const along = dot(wp, across).toVar();
    // Far off, a noise is its mean too: a block would take it at one point of the building for all of it.
    const noise = (p: Node<"vec2">) => (i.far ? vec4(0.5, 0.5, 0.5, 0.5) : tableNoise(p));
    const fAlong = (i.far ? float(1e4) : fwidth(along)).toVar();
    const fUp = (i.far ? float(1e4) : fwidth(wp.y)).toVar();
    const out = vec4(i.colour, packFinish(i.finish.roughness, i.finish.metalness)).toVar();
    const doors = float(DOOR_STYLE.none).toVar();
    const house = is(i.stored, C.cladding).or(is(i.stored, C.shingles));
    const industrial = is(i.stored, C.metalWall).or(is(i.stored, C.metalRoof)).or(is(i.stored, C.tank));
    // City Hall's stone and copper (M5.5-14) draw where the house materials do.
    const civic = is(i.stored, C.stone).or(is(i.stored, C.copper));
    If(house.or(civic).and(houseOn.greaterThan(0.5)).or(industrial.and(industrialOn.greaterThan(0.5))), () => {
      /** How far a pattern `period` metres a repeat has settled to its mean, by the pixel's share of it. */
      const blurOf = (dCoord: F, period: number) => smoothstep(M.fade[0], M.fade[1], dCoord.div(period));
      const seed = floor(i.seed.add(0.5));
      const materials = floor(i.materials.add(0.5));
      const wallKind = mod(materials, WALL_MATERIALS.length);
      const roofKind = floor(materials.add(0.5).div(WALL_MATERIALS.length));
      const base = i.colour;
      const colour = vec3(base).toVar();
      const rough = float(0).toVar();
      const metal = float(0).toVar();
      const set = (c: V3, f: Finish) => {
        colour.assign(c);
        rough.assign(float(f.roughness));
        metal.assign(float(f.metalness));
      };

      If(is(i.stored, C.cladding), () => {
        doors.assign(float(DOOR_STYLE.house));
        If(wallKind.lessThan(0.5), () => {
          // Lap siding: each board lighter towards its foot, where it laps out over the one below, with a shadow under the lap.
          const S = M.siding;
          const y = wp.y.div(S.board);
          const f = fract(y);
          const shade = float(1).add(float(S.tone).mul(f.sub(0.5))).mul(float(1).sub(smoothstep(float(S.lip), float(0), f).mul(S.lipDark)));
          const mean = 1 - (S.lip / 2) * S.lipDark;
          set(base.mul(mix(shade, float(mean), blurOf(fUp, S.board))), fin("siding"));
        })
          .ElseIf(wallKind.lessThan(1.5), () => {
            // Brick: courses of bricks, each its own shade, a half brick offset a course, in light mortar.
            const B = M.brick;
            const row = floor(wp.y.div(B.course));
            const bx = along.div(B.length).add(row.mul(0.5));
            const blur = max(blurOf(fUp, B.course), blurOf(fAlong, B.length));
            const tone = mix(tableCell(vec2(floor(bx), row).add(seed.mul(5))).x, float(0.5), blur);
            const brick = base.mul(float(1).add(tone.sub(0.5).mul(B.tone)));
            const mortarShare = (B.mortar * 2) / B.course + (B.mortar * 2) / B.length;
            const mortar = mix(max(gridLineD(wp.y, fUp, B.course, B.mortar), gridLineD(bx, fAlong.div(B.length), 1, B.mortar / B.length)), float(mortarShare), blur);
            set(mix(brick, lin(theme.materials.mortar), clamp(mortar, 0, 1)), fin("brick"));
          })
          .Else(() => {
            // Stucco: a trowelled finish in broad patches and a fine grain, no pattern to settle.
            const S = M.stucco;
            const p = vec2(along, wp.y);
            const patch = noise(p.div(S.patch).add(seed.mul(0.37))).x.sub(0.5);
            const grain = noise(p.div(S.grain)).y.sub(0.5).mul(float(1).sub(blurOf(max(fAlong, fUp), S.grain)));
            set(base.mul(float(1).add(patch.mul(S.tone)).add(grain.mul(S.grainTone))), fin("stucco"));
          });
      })
        .ElseIf(is(i.stored, C.shingles), () => {
          doors.assign(float(DOOR_STYLE.house));
          If(roofKind.lessThan(0.5), () => {
            // Shingles: courses up the roof, each tab its own shade, a shadow under each course.
            const S = M.shingles;
            const up = wp.y.div(S.course);
            const course = floor(up);
            const blur = max(blurOf(fUp, S.course), blurOf(fAlong, S.tab));
            const tab = mix(tableCell(vec2(floor(along.div(S.tab).add(course.mul(0.5))), course).add(seed.mul(7))).x, float(0.5), blur);
            const line = mix(smoothstep(float(S.line), float(0), fract(up)), float(S.line / 2), blur);
            set(base.mul(float(1).add(tab.sub(0.5).mul(S.tone))).mul(float(1).sub(line.mul(S.lineDark))), fin("shingles"));
          }).Else(() => {
            // Standing-seam metal: a raised seam down the slope every pan, each pan its own shade.
            const S = M.standingSeam;
            const seam = gridLineD(along, fAlong, S.seam, S.width);
            const pan = tableCell(vec2(floor(along.div(S.seam)), seed)).y.sub(0.5).mul(float(1).sub(blurOf(fAlong, S.seam)));
            set(base.mul(float(1).add(pan.mul(S.tone)).add(seam.mul(S.bright))), fin("standingSeam"));
          });
        })
        .ElseIf(is(i.stored, C.stone), () => {
          // Cut stone: courses of long blocks, each its own shade, a half block offset a course, in thin dark joints.
          const S = M.stone;
          const row = floor(wp.y.div(S.course));
          const bx = along.div(S.block).add(row.mul(0.5));
          const blur = max(blurOf(fUp, S.course), blurOf(fAlong, S.block));
          const tone = mix(tableCell(vec2(floor(bx), row).add(seed.mul(3))).y, float(0.5), blur);
          const block = base.mul(float(1).add(tone.sub(0.5).mul(S.tone)));
          const jointShare = (S.joint * 2) / S.course + (S.joint * 2) / S.block;
          const joint = mix(max(gridLineD(wp.y, fUp, S.course, S.joint), gridLineD(bx, fAlong.div(S.block), 1, S.joint / S.block)), float(jointShare), blur);
          set(block.mul(float(1).sub(clamp(joint, 0, 1).mul(S.jointDark))), fin("stucco"));
        })
        .ElseIf(is(i.stored, C.copper), () => {
          // Copper: standing seams, weathered to a green patina in patches and streaks washed down it.
          const S = M.copper;
          const seam = gridLineD(along, fAlong, S.seam, S.width);
          const patch = noise(vec2(along, wp.y).div(S.patch).add(seed.mul(0.43))).x;
          const streak = mix(noise(vec2(along.mul(1.3), wp.y.mul(0.15))).y, float(0.5), blurOf(fAlong, 0.8));
          const patina = mix(base, lin(S.patina), clamp(patch.mul(S.patinaShare * 2), 0, S.patinaShare));
          set(patina.mul(float(1).add(seam.mul(S.bright))).mul(float(1).sub(streak.mul(S.streaks))), fin("standingSeam"));
        })
        .ElseIf(is(i.stored, C.tank), () => {
          // Painted steel: welded courses and plates, and rust streaks washed down it.
          const T = M.tank;
          const seams = max(gridLineD(wp.y, fUp, T.course, 0.02), gridLineD(along, fAlong, T.plate, 0.02));
          const streak = mix(noise(vec2(along.mul(1.6), wp.y.mul(0.12)).add(seed.mul(3))).x, float(0.5), blurOf(fAlong, 0.6));
          set(base.mul(float(1).sub(seams.mul(T.seamDark))).mul(float(1).sub(streak.mul(T.streaks))), fin("tank"));
        })
        .Else(() => {
          // Ribbed metal on a factory's walls and roofs: a crest and a web each rib, sheets lapped up a wall, weathered in patches.
          doors.assign(float(DOOR_STYLE.factory));
          const S = M.metal;
          const ribU = along.div(S.rib);
          const profile = abs(fract(ribU).sub(0.5)).mul(2).sub(0.5);
          const rib = mix(profile, float(0), blurOf(fAlong, S.rib));
          const onWall = is(i.stored, C.metalWall);
          const lap = select(onWall, gridLineD(wp.y, fUp, S.sheet, 0.015), float(0));
          const weather = noise(vec2(along, wp.y).div(S.weather).add(seed.mul(0.21))).z.sub(0.5);
          const c = base.mul(float(1).add(rib.mul(S.ribTone * 2))).mul(float(1).sub(lap.mul(S.lapDark))).mul(float(1).add(weather.mul(S.weatherTone)));
          // A wall's finish is the cladding's, a roof's the roofing's.
          set(c, fin("metalWall"));
          If(onWall.not(), () => {
            rough.assign(float(fin("metalRoof").roughness));
            metal.assign(float(fin("metalRoof").metalness));
          });
        });
      out.assign(vec4(colour, packFinish(rough, metal)));
    });
    return vec4(out.xyz, out.w.add(doors.mul(1024 * 1024)));
  })();
  const packed = look.w;
  const doors = floor(packed.div(1024 * 1024));
  const finish = packed.sub(doors.mul(1024 * 1024));
  const r = floor(finish.div(1024));
  return {
    colour: physicalOnly(i.colour, look.xyz),
    roughness: physicalOnly(i.finish.roughness, r.div(1023)),
    metalness: physicalOnly(i.finish.metalness, finish.sub(r.mul(1024)).div(1023)),
    doors: physicalOnly(float(DOOR_STYLE.none), doors),
  };
}
