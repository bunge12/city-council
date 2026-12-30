// The road surfaces at Balanced and High (M5.5-07, `roadSurfaces` in
// VISUAL_FEATURES, `ROAD_LOOK` in the render config): worn asphalt with wheel
// tracks, utility patches, cracks and tar snakes; lane paint that has lost
// some of itself, by a hash of its segment; concrete sidewalk flags with
// tooled joints and kerbs with a face and a top; and the bridges, elevated
// decks, piers and tunnel portals in weathered concrete, with a steel rail on
// the railings. Each takes the colour the road layer gave it at Low as its
// mean, so each road type keeps its shade.
//
// One uniform switches them all, as the ground cover's does (M5.5-08): each
// shader holds both looks and skips the new one's branch at Low, so a preset
// switch compiles no road shader, and Low draws what it drew before. Every
// value that needs a screen derivative is taken before the branch.
//
// The vertical slice (M5.5-02) drew the asphalt, the flags and the paint
// with `?look=slice` only; they serve every road now.
//
// The asphalt's patches, cracks and tar snakes, the sidewalk's flags and the
// paint's wear are ported from Slop New York
// (https://github.com/mrdoob/slop-newyork), js/tsl-materials.js, MIT License,
// Copyright (c) 2026 Mr.doob (the license in full in slop-newyork-license.txt). Changed:
// typed for three.js 0.187's TSL; its noise2D and hash2D (a hash through sin)
// replaced by the noise table (noise.ts), which needs no sin; no wetness,
// puddles, potholes, manholes, chewing gum, stone chips, relief or bump
// normals; the asphalt round the road's own colour; wheel tracks across each
// lane, read from how far across the road a fragment is; paint that fades
// toward the asphalt rather than turning see-through, so it stays opaque. The
// kerbs and the concrete of the bridges and portals are written here.

import { Fn, If, abs, clamp, dot, float, floor, fract, fwidth, length, max, min, mix, normalWorld, positionWorld, smoothstep, step, uniform, vec2, vec3, vec4 } from "three/tsl";
import { Color, type Node } from "three/webgpu";
import { MATERIALS, ROADS, ROAD_LOOK } from "./config";
import { gridLineD, tableCell, tableNoise } from "./noise";

type F = Node<"float">;
type V2 = Node<"vec2">;
type V3 = Node<"vec3">;
type V4 = Node<"vec4">;

/** 1 while the road surfaces are drawn, 0 while the roads keep Low's flat colours. A uniform: a switch changes no shader. */
const surfacesOn = uniform(0);

/** Draws the road surfaces, or Low's flat colours. */
export function setRoadSurfaces(on: boolean): void {
  surfacesOn.value = on ? 1 : 0;
}

/** Whether the road surfaces are drawn now. */
export function roadSurfaces(): boolean {
  return surfacesOn.value === 1;
}

/** 1 while the road surfaces are drawn, as a node, for a material that switches more than its colour. */
export function roadSurfacesNode(): F {
  return surfacesOn as unknown as F;
}

/** A colour as a vec3 node, in the linear working space. */
function lin(hex: number): V3 {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
}

/** 1 where `c` is the colour `hex`, 0 elsewhere. Vertex colours on a face of one colour interpolate to it exactly. */
function isColour(c: V3, hex: number): F {
  const d = c.sub(lin(hex));
  return step(dot(d, d), 1e-5);
}

/**
 * One family of cracks along v, one in each band `spacing` metres wide across u, meandering, broken into runs;
 * `sealedShare` of them carry tar sealant. Returns (open crack, sealant) coverage. `fu` and `fv` are the screen
 * derivatives of u and v, taken before any branch.
 */
function crackFamily(u: F, v: F, fu: F, fv: F, spacing: number, seed: number, sealedShare: number, runShare: number): V2 {
  const band = floor(u.div(spacing));
  const line = tableCell(vec2(band, seed));
  const course = tableNoise(vec2(v.mul(0.22), band.mul(7.13).add(seed)))
    .x.sub(0.5)
    .mul(spacing * 0.1)
    .add(tableNoise(vec2(v.mul(3.1), band.mul(3.71).add(seed + 0.5))).y.sub(0.5).mul(0.04));
  const dist = abs(u.sub(band.add(line.x.mul(0.6).add(0.2)).mul(spacing)).sub(course));
  const run = smoothstep(0.5 - runShare * 0.5, 0.56 - runShare * 0.5, tableNoise(vec2(v.mul(0.14), band.mul(5.31).add(seed + 0.75))).w);
  const sealed = step(1 - sealedShare, line.y);
  const halfWidth = mix(line.z.mul(0.002).add(0.001), line.z.mul(0.015).add(0.015), sealed);
  const across = fu.add(fv.mul(0.3));
  const eff = max(halfWidth, across.mul(0.6));
  const cover = float(1).sub(smoothstep(eff, eff.add(across), dist)).mul(halfWidth.div(eff)).mul(run);
  return vec2(cover.mul(float(1).sub(sealed)), cover.mul(sealed));
}

/** Screen derivatives of the world position, taken outside every branch. */
interface Footprint {
  /** fwidth of world x and z. */
  foot: V2;
  /** Metres a pixel covers on the ground, about. */
  pixel: F;
  /** fwidth of world y. */
  footY: F;
}

/** Takes the derivatives into variables. Called first in a shader function, so they are worked out before its branches. */
function footprint(): Footprint {
  const foot = fwidth(positionWorld.xz).toVar();
  return { foot, pixel: length(foot).toVar(), footY: fwidth(positionWorld.y).toVar() };
}

/**
 * Asphalt round the road's own colour `base`, as colour and roughness: grit and mottling, worn stretches, dark
 * wheel tracks and an oil stain down each lane `lateral` metres from the centre line, utility-cut patches with
 * tar-sealed edges, and transverse and longitudinal cracks and tar snakes near the camera. `tint` is how much of
 * `own`'s colour it keeps, from none to all.
 */
function asphalt(own: V3, lateral: F, fp: Footprint, tint: F): V4 {
  const wxz = positionWorld.xz;
  const { foot, pixel } = fp;
  const grit = tableNoise(vec2(wxz.x.mul(0.8).sub(wxz.y.mul(0.6)), wxz.x.mul(0.6).add(wxz.y.mul(0.8))).mul(14)).x;
  const broad = tableNoise(wxz.mul(0.18));
  const mottle = tableNoise(wxz.mul(0.9).add(41)).x.mul(0.65).add(tableNoise(wxz.mul(2.3).add(7)).y.mul(0.35));
  // The same sample supplies independent wear and asphalt tone. World metres
  // keep the tone continuous across junctions, chunk edges and road edits.
  const wear = tableNoise(wxz.mul(0.045).add(71));
  const worn = smoothstep(0.5, 0.78, wear.x);
  const g = own.r.mul(0.2126).add(own.g.mul(0.7152)).add(own.b.mul(0.0722));
  const base = mix(vec3(g, g, g), own, tint);
  // Wheel tracks: lanes from the centre line out; each lane's two tracks, and an oil stain between them.
  const w = ROAD_LOOK.wheels;
  const across = abs(lateral);
  const inLane = abs(fract(across.div(w.lane)).mul(w.lane).sub(w.lane / 2));
  const sharp = smoothstep(0.12, 0.04, pixel);
  const trackAlong = tableNoise(vec2(wxz.x.add(wxz.y).mul(0.07), across.mul(0.5))).y.mul(0.6).add(0.4);
  const track = smoothstep(w.trackWidth / 2, w.trackWidth / 6, abs(inLane.sub(w.track))).mul(trackAlong).mul(sharp.mul(0.6).add(0.4));
  const oil = smoothstep(w.oilWidth / 2, 0, inLane).mul(broad.w.mul(0.6).add(0.4));
  const tone = float(1 - ROAD_LOOK.asphaltToneRange / 2)
    .add(wear.y.mul(ROAD_LOOK.asphaltToneRange))
    .add(grit.sub(0.5).mul(0.18).mul(sharp))
    .add(broad.z.sub(0.5).mul(0.16))
    .add(smoothstep(0.3, 0.7, mottle).sub(0.5).mul(0.14))
    .add(worn.mul(0.12))
    .sub(track.mul(w.trackDarken))
    .sub(oil.mul(w.oilDarken));
  const road = base.mul(tone);
  // Rectangular utility cuts, one 11 m cell in two, some long trenches.
  const cell = floor(wxz.div(11));
  const pa = tableCell(cell);
  const pb = tableCell(cell.add(vec2(101, 37)));
  const hasPatch = step(0.5, pa.x);
  const trench = step(0.6, pa.y);
  const alongX = step(0.5, pa.z);
  const centre = cell.add(0.5).add(vec2(pa.w, pb.x).sub(0.5).mul(mix(float(0.4), float(0.08), trench))).mul(11);
  const cutHalf = vec2(pb.y.mul(1.8).add(0.6), pb.z.mul(1.4).add(0.5));
  const long = pb.w.mul(2).add(2.4);
  const narrow = fract(pa.x.mul(7.31).add(pb.w.mul(3.17))).mul(0.25).add(0.3);
  const trenchHalf = mix(vec2(narrow, long), vec2(long, narrow), alongX);
  const q = abs(wxz.sub(centre)).sub(mix(cutHalf, trenchHalf, trench));
  const patchDist = max(q.x, q.y);
  const patchCover = smoothstep(pixel, pixel.negate(), patchDist).mul(hasPatch);
  const sealWidth = max(float(0.022), pixel.mul(0.75));
  const patchSeal = float(1).sub(smoothstep(sealWidth, sealWidth.add(pixel), abs(patchDist))).mul(float(0.022).div(sealWidth)).mul(hasPatch);
  const fresh = step(0.55, pb.x);
  const patchColour = mix(mix(road, lin(0x77787a), 0.45).mul(1.08), base.mul(0.82), fresh);
  const repaired = mix(road, patchColour, patchCover).mul(float(1).sub(patchSeal.mul(0.5)));
  const r = ROAD_LOOK.roughness;
  const out = vec4(repaired, mix(float(r.asphalt).add(worn.mul(0.06)), float(ROAD_LOOK.wheels.trackRoughness), track.mul(0.5))).toVar();
  // Cracks and tar snakes, none in the patches, traced only near the camera.
  If(min(foot.x, foot.y).lessThan(0.3), () => {
    const cracks = max(crackFamily(wxz.y, wxz.x, foot.y, foot.x, 6.5, 11, 0.55, 0.45), crackFamily(wxz.x, wxz.y, foot.x, foot.y, 7.5, 151, 0.55, 0.45)).mul(
      float(1).sub(patchCover),
    );
    const colour = mix(out.xyz, lin(0x343537), cracks.y).mul(float(1).sub(cracks.x.mul(0.75)));
    out.assign(vec4(colour, mix(out.w, float(r.tar), cracks.y)));
  });
  out.assign(vec4(out.xyz, mix(out.w, float(r.tar), patchSeal)));
  return out;
}

/**
 * Cast concrete round `base`, as colour and roughness: formwork lifts and panel joints on its walls, rain stains
 * running down them, damp patches under a deck, and a mottle everywhere.
 */
function concrete(base: V3, fp: Footprint): V4 {
  const wp = positionWorld;
  const n = normalWorld;
  const k = ROAD_LOOK.concrete;
  const wall = smoothstep(0.7, 0.3, abs(n.y));
  // Along a wall: the horizontal distance, as near as a sum of x and z tells it on a wall of any heading.
  const along = wp.x.mul(abs(n.z)).add(wp.z.mul(abs(n.x)));
  const footAlong = fp.foot.x.mul(abs(n.z)).add(fp.foot.y.mul(abs(n.x)));
  const mottle = tableNoise(vec2(along, wp.y).mul(0.7).add(vec2(wp.x, wp.z).mul(0.3))).x;
  const streaks = tableNoise(vec2(along.mul(1.7), wp.y.mul(0.09))).y;
  const runs = smoothstep(0.55, 0.85, streaks).mul(tableNoise(vec2(along.mul(0.2), 3)).z.mul(0.7).add(0.3));
  const joints = max(gridLineD(wp.y, fp.footY, k.lift, 0.012), gridLineD(along, footAlong, k.panel, 0.01)).mul(wall);
  const damp = smoothstep(0.45, 0.8, tableNoise(wp.xz.mul(0.3).add(23)).x).mul(step(n.y, -0.5));
  const colour = base
    .mul(float(0.93).add(mottle.mul(0.14)))
    .mul(float(1).sub(runs.mul(0.2).mul(wall)))
    .mul(float(1).sub(joints.mul(0.3)))
    .mul(float(1).sub(damp.mul(0.15)));
  return vec4(colour, float(k.roughness).sub(joints.mul(0.1)));
}

/** A verge's mown grass round `base`, as colour and roughness: mottled in patches and blades, never shiny (M5.6-03). */
function grassVerge(base: V3): V4 {
  const xz = positionWorld.xz;
  const patches = tableNoise(xz.mul(0.35).add(53)).x;
  const blades = tableNoise(xz.mul(6.1).add(9)).y;
  const colour = base.mul(float(0.82).add(patches.mul(0.26))).mul(float(0.93).add(blades.mul(0.14)));
  return vec4(colour, float(0.95));
}

/** A road surface's look: its colour, and how rough and how metal it is. */
export interface RoadLook {
  colour: V3;
  roughness: F;
  metalness: F;
}

/**
 * The road surface mesh's look from its vertex colour `own` and `lateral`, how far across the road a vertex is
 * from the centre line (the `trafficSide` attribute, M5.5-07): asphalt on the decks and junctions; concrete on
 * the bridges' railings, fascias, undersides and piers, which keep their colours from `ROADS.bridges`; and a steel
 * rail on each railing's top. Low's flat `own` while the surfaces are off.
 */
export function roadSurfaceLook(own: V3, lateral: F): RoadLook {
  const b = ROADS.bridges;
  const railing = isColour(own, b.railing);
  // A median a whole slot wide is concrete, like the structures (M5.6-03).
  const structure = max(max(max(railing, isColour(own, b.underside)), isColour(own, b.pier)), isColour(own, ROADS.strips.median));
  const verge = isColour(own, ROADS.strips.verge);
  // A bus lane's red and a bike lane's green are the colour of the asphalt itself, so they keep most of it (M6-02).
  const coloured = max(isColour(own, ROADS.strips.busLane), isColour(own, ROADS.strips.bikeLane));
  const tint = mix(float(ROAD_LOOK.tint), float(ROAD_LOOK.sideLaneTint), coloured);
  const rail = railing.mul(step(0.5, normalWorld.y));
  const look = Fn(() => {
    const fp = footprint();
    const out = vec4(own, MATERIALS.roadSurface.roughness).toVar();
    If(surfacesOn.greaterThan(0.5), () => {
      If(verge.greaterThan(0.5), () => {
        out.assign(grassVerge(own));
      })
        .ElseIf(structure.lessThan(0.5), () => {
          out.assign(asphalt(own, lateral, fp, tint));
        })
        .Else(() => {
          const c = concrete(own, fp);
          out.assign(mix(c, vec4(lin(ROAD_LOOK.rail.colour), ROAD_LOOK.rail.roughness), rail));
        });
    });
    return out;
  })();
  return { colour: look.xyz, roughness: look.w, metalness: rail.mul(surfacesOn).mul(ROAD_LOOK.rail.metalness) };
}

/** The tunnel portals' look: their concrete, cap and dark inside, cast and weathered. Low's flat `own` while the surfaces are off. */
export function portalLook(own: V3): RoadLook {
  const look = Fn(() => {
    const fp = footprint();
    const out = vec4(own, MATERIALS.tunnelPortals.roughness).toVar();
    If(surfacesOn.greaterThan(0.5), () => {
      out.assign(concrete(own, fp));
    });
    return out;
  })();
  return { colour: look.xyz, roughness: look.w, metalness: float(0) };
}

/**
 * The sidewalks' look from their vertex colour `own`. The road layer draws a sidewalk's top from
 * `ROADS.sidewalks.top` at its outer edge to `ROADS.sidewalks.kerb` at the kerb, and the kerb's face in the kerb's
 * colour: how far `own` is from one to the other says how far across the top a fragment is, so the strip next to
 * the kerb's edge is the kerb's top. The rest of the top is concrete flags with tooled joints, each flag its own
 * shade; the kerb is stones with joints, its face a little grimed. Low's flat `own` while the surfaces are off.
 */
export function sidewalkLook(own: V3): RoadLook {
  const S = ROAD_LOOK.sidewalk;
  const top = lin(ROADS.sidewalks.top);
  const kerb = lin(ROADS.sidewalks.kerb);
  const span = kerb.sub(top);
  const t = clamp(dot(own.sub(top), span).div(dot(span, span)), 0, 1);
  // The kerb's face: wholly the kerb's colour, where the top only reaches it at its very edge. Its top corner
  // shares the top's upward normal, so the normal alone would mark only the lower part of the face.
  const face = step(0.995, t).mul(step(normalWorld.y, 0.985));
  const isKerb = max(face, smoothstep(1 - S.kerbTop - 0.01, 1 - S.kerbTop + 0.01, t));
  const wx = positionWorld.x;
  const wz = positionWorld.z;
  const look = Fn(() => {
    const fp = footprint();
    const out = vec4(own, MATERIALS.sidewalks.roughness).toVar();
    If(surfacesOn.greaterThan(0.5), () => {
      const flagId = floor(positionWorld.xz.div(S.flag));
      const flag = tableCell(flagId.add(vec2(13, 29))).x;
      const replaced = step(0.86, flag);
      const band = (hw: number, period: number) => max(gridLineD(wx, fp.foot.x, period, hw), gridLineD(wz, fp.foot.y, period, hw));
      const joints = band(0.003, S.flag);
      const grime = band(0.018, S.flag);
      const tooled = max(band(0.045, S.flag).sub(grime), 0);
      const tone = tableNoise(positionWorld.xz.mul(0.48)).x;
      const stain = smoothstep(0.52, 0.86, tableNoise(positionWorld.xz.mul(0.8).add(17)).y).mul(mix(float(0.24), float(0.08), replaced));
      const flagTone = flag.sub(0.5).mul(0.2).add(1).mul(mix(float(1), float(1.1), replaced));
      const flags = top
        .mul(mix(float(0.92), float(1.06), tone))
        .mul(flagTone)
        .mul(float(1).sub(stain))
        .mul(tooled.mul(0.06).add(1))
        .mul(float(1).sub(grime.mul(0.18)))
        .mul(float(1).sub(joints.mul(0.55)));
      // Kerb stones: their joints across the kerb, from the same grid as the flags at the stones' length.
      const stone = band(0.004, S.kerbStone);
      const kerbTone = tableCell(floor(positionWorld.xz.div(S.kerbStone)).add(vec2(71, 5))).x;
      const kerbs = kerb
        .mul(float(0.95).add(kerbTone.mul(0.08)))
        .mul(float(1).sub(face.mul(0.1)))
        .mul(float(1).sub(stone.mul(0.4)))
        .mul(float(1).sub(stain.mul(0.5)));
      const rough = mix(float(S.roughness.flags).sub(flag.mul(0.06)).sub(tooled.mul(0.1)), float(S.roughness.kerb), isKerb);
      out.assign(vec4(mix(flags, kerbs, isKerb), rough));
    });
    return out;
  })();
  return { colour: look.xyz, roughness: look.w, metalness: float(0) };
}

/**
 * Lane paint `own`, of a segment that has lost `wear` of its paint (`paintWear` in road-geometry.ts): lost in
 * patches, more where the noise says, the asphalt's grey showing through. `own` while the surfaces are off.
 */
export function paintLook(own: V3, wear: F): V3 {
  const look = Fn(() => {
    const out = vec3(own).toVar();
    If(surfacesOn.greaterThan(0.5), () => {
      const xz = positionWorld.xz;
      const patchy = tableNoise(xz.mul(0.8)).x.mul(0.6).add(tableNoise(xz.mul(2.3)).y.mul(0.4));
      const lost = clamp(wear.add(patchy.sub(0.5).mul(0.9)), 0, 1);
      out.assign(mix(own, lin(ROAD_LOOK.paint.fadeTo), lost.mul(0.9)));
    });
    return out;
  })();
  return look;
}
