// Levels and grade separation (issue 22, PRD "Levels and grade separation").
//
// Every segment stores a level at each end. Ground, tunnel and the two
// elevated levels sit a fixed height above or below the ground under the
// segment, from `levels` in roads.json, so an elevated road follows the
// ground at a set height. A bridge keeps its own level: its deck height
// comes from the water and its bank nodes (bridge.ts). Where a segment's two
// ends differ it is a ramp (issue #471), and its height above the ground
// runs evenly from one end's level to the other's along its length. A ramp
// is at least as long as its type's slope limit needs for that change of
// height (`rampLength`).
//
// Two segments on the same network that cross are compared by their heights
// at the crossing. With at least `levels.clearance` between the surfaces they
// pass with no junction. At the same level they split and join as before.
// Anything else is refused.
//
// Feeds command validation, so only exact arithmetic (CLAUDE.md rule 6).

import { ROAD_LEVELS, ROAD_LEVEL_COSTS, type RoadType } from "./balance";
import { roadTypeOf } from "./types";
import { bridgeDeckHeight, bridgeDeckLevel } from "./bridge";
import { isStraight, segmentQuad, subQuad, type Quad } from "./curve";
import {
  LEVEL_BORE,
  LEVEL_BRIDGE,
  LEVEL_ELEVATED_1,
  LEVEL_ELEVATED_2,
  LEVEL_GROUND,
  LEVEL_TUNNEL,
  LEVEL_VIADUCT,
  NONE,
  curveLength,
  isSpanLevel,
  type RoadNetwork,
} from "./network";
import { heightAt, type Terrain } from "../terrain/terrain";

/** A level filter bit for each level. Combine with `|`. */
export const LEVELS_GROUND = 1 << LEVEL_GROUND;
export const LEVELS_BRIDGE = 1 << LEVEL_BRIDGE;
export const LEVELS_TUNNEL = 1 << LEVEL_TUNNEL;
export const LEVELS_ELEVATED_1 = 1 << LEVEL_ELEVATED_1;
export const LEVELS_ELEVATED_2 = 1 << LEVEL_ELEVATED_2;
export const LEVELS_VIADUCT = 1 << LEVEL_VIADUCT;
export const LEVELS_BORE = 1 << LEVEL_BORE;
/** The spans: bridges over water, and bridges and tunnels on an even grade (#967). */
export const LEVELS_SPAN = LEVELS_BRIDGE | LEVELS_VIADUCT | LEVELS_BORE;
/** Everything on the ground's surface: ground roads, and the spans, whose end nodes sit on the ground. */
export const LEVELS_SURFACE = LEVELS_GROUND | LEVELS_SPAN;
/** Every level. */
export const LEVELS_ALL = LEVELS_GROUND | LEVELS_SPAN | LEVELS_TUNNEL | LEVELS_ELEVATED_1 | LEVELS_ELEVATED_2;

/**
 * The names a BuildRoad payload uses for the levels a road can be built at.
 * A bridge is not one: the sim makes bridges itself over water.
 */
export const BUILD_LEVELS: Readonly<Record<string, number>> = Object.freeze({
  ground: LEVEL_GROUND,
  tunnel: LEVEL_TUNNEL,
  elevated1: LEVEL_ELEVATED_1,
  elevated2: LEVEL_ELEVATED_2,
});

/** Height above the ground under it of a segment end at `level`, metres. Not for a bridge. */
export function levelOffset(level: number): number {
  switch (level) {
    case LEVEL_TUNNEL:
      return ROAD_LEVELS.tunnel;
    case LEVEL_ELEVATED_1:
      return ROAD_LEVELS.elevated1;
    case LEVEL_ELEVATED_2:
      return ROAD_LEVELS.elevated2;
    default:
      return ROAD_LEVELS.ground;
  }
}

/**
 * How many times a metre of `type` on the ground a metre of it at `level`
 * costs to build, to take up and so to keep (M5-06): a bridge's type's own
 * multiplier, `levelCosts` in roads.json for the elevated levels, a
 * tunnel and an Auto road's bridge (#967), and 1 on the ground.
 */
export function levelCostMultiplier(level: number, type: Pick<RoadType, "bridge">): number {
  switch (level) {
    case LEVEL_BRIDGE:
      return type.bridge.costMultiplier;
    case LEVEL_VIADUCT:
      return ROAD_LEVEL_COSTS.landBridge.multiplier;
    case LEVEL_TUNNEL:
    case LEVEL_BORE:
      return ROAD_LEVEL_COSTS.tunnel.multiplier;
    case LEVEL_ELEVATED_1:
    case LEVEL_ELEVATED_2:
      return ROAD_LEVEL_COSTS.elevated.multiplier;
    default:
      return 1;
  }
}

/**
 * `levelCostMultiplier` for a segment with ends at `levelA` and `levelB`.
 * A ramp (issue #471) is priced by the share of its length above the ground
 * at the elevated multiplier and the share below it at the tunnel's, and
 * the rest at the ground's. Its height runs evenly along its length, so the
 * shares are those of the heights at its two ends: a ramp from the ground
 * up to either elevated level is raised over all its length, one down to a
 * tunnel is buried over all of it, and one from a tunnel to an elevated
 * level is buried for the part below the ground and raised for the rest.
 */
export function segmentCostMultiplier(levelA: number, levelB: number, type: Pick<RoadType, "bridge">): number {
  if (levelA === levelB || isSpanLevel(levelA) || isSpanLevel(levelB)) return levelCostMultiplier(levelA, type);
  const a = levelOffset(levelA);
  const b = levelOffset(levelB);
  const low = a < b ? a : b;
  const high = a < b ? b : a;
  const span = high - low;
  if (span <= 0) return levelCostMultiplier(levelA, type);
  const raised = high > 0 ? (high - (low > 0 ? low : 0)) / span : 0;
  const buried = low < 0 ? ((high < 0 ? high : 0) - low) / span : 0;
  const ground = 1 - raised - buried;
  return raised * ROAD_LEVEL_COSTS.elevated.multiplier + buried * ROAD_LEVEL_COSTS.tunnel.multiplier + (ground > 0 ? ground : 0);
}

/**
 * The shortest ramp of `type` between `levelA` and `levelB`, metres along
 * it: the change of height between the two levels at the type's slope
 * limit (issue #471). 0 when the two are the same. Not for a bridge.
 */
export function rampLength(levelA: number, levelB: number, type: Pick<RoadType, "maxSlope">): number {
  const rise = levelOffset(levelB) - levelOffset(levelA);
  return (rise < 0 ? -rise : rise) / type.maxSlope;
}

/** How far a ramp may fall short of `rampLength` and still pass, metres: float rounding in placing its landing. */
const RAMP_SLACK = 1e-6;

/** The words a player reads for a level a road can be built at. */
export function levelName(level: number): string {
  switch (level) {
    case LEVEL_TUNNEL:
      return "a tunnel";
    case LEVEL_ELEVATED_1:
      return "elevated level 1";
    case LEVEL_ELEVATED_2:
      return "elevated level 2";
    case LEVEL_BRIDGE:
    case LEVEL_VIADUCT:
      return "a bridge";
    case LEVEL_BORE:
      return "a tunnel";
    default:
      return "the ground";
  }
}

/**
 * Why a ramp of `type` from `levelA` to `levelB` may not be `length` metres
 * long, or null: shorter than `rampLength`, it would be steeper than the
 * type's slope limit. The reason names the shortest length that would do.
 */
export function rampTooShort(type: Pick<RoadType, "maxSlope" | "name">, levelA: number, levelB: number, length: number): string | null {
  const need = rampLength(levelA, levelB, type);
  if (length + RAMP_SLACK >= need) return null;
  const limit = `${Math.round(type.maxSlope * 100)}%`;
  return (
    `Too short for its ramp: ${/^[aeiou]/i.test(type.name) ? "an" : "a"} ${type.name.toLowerCase()} needs at least ${Math.ceil(need)} m to go from ${levelName(levelA)} to ` +
    `${levelName(levelB)} at its ${limit} limit, and this one is ${Math.floor(length)} m`
  );
}

/** The level filter bits a segment matches: one for each of its ends' levels. */
export function segmentLevelBits(net: RoadNetwork, seg: number): number {
  return (1 << (net.segLevelA[seg] ?? 0)) | (1 << (net.segLevelB[seg] ?? 0));
}

/** The level of segment `seg` at its end on node `node`. */
export function levelAtNode(net: RoadNetwork, seg: number, node: number): number {
  return (net.segA[seg] === node ? net.segLevelA[seg] : net.segLevelB[seg]) ?? 0;
}

/** A segment's shape and ends, enough to give its height anywhere along it. */
export interface LevelledShape {
  q: Quad;
  levelA: number;
  levelB: number;
  /** Ground height at each end node. */
  hA: number;
  hB: number;
  /** Plan length, metres, measured as `addSegment` measures it. */
  length: number;
  /** The road type's steepest grade (`maxSlope`), for a bridge's ramps. */
  grade: number;
}

/** The levelled shape of existing segment `seg`. */
export function segmentShape(net: RoadNetwork, seg: number): LevelledShape {
  return {
    q: segmentQuad(net, seg),
    levelA: net.segLevelA[seg] ?? 0,
    levelB: net.segLevelB[seg] ?? 0,
    hA: net.nodeHeight[net.segA[seg] ?? NONE] ?? 0,
    hB: net.nodeHeight[net.segB[seg] ?? NONE] ?? 0,
    length: net.segLength[seg] ?? 0,
    grade: roadTypeOf(net, net.segType[seg] ?? 0)?.maxSlope ?? 1,
  };
}

/**
 * The height of the road surface at parameter `u` along a segment, in
 * metres. On a bridge, the deck `bridgeDeckHeight` gives at that distance
 * along it; elsewhere the ground under that point plus the level's height,
 * which on a ramp runs evenly from one end's level to the other's by the
 * distance along it, not by the curve's parameter (issue #471).
 */
export function heightAlong(terrain: Terrain, shape: LevelledShape, u: number): number {
  const { q } = shape;
  const bridge = shape.levelA === LEVEL_BRIDGE;
  const graded = shape.levelA === LEVEL_VIADUCT || shape.levelA === LEVEL_BORE;
  const ramp = !bridge && !graded && shape.levelA !== shape.levelB;
  let s = shape.length * u;
  if ((bridge || graded || (ramp && u < 1)) && !isStraight(q) && u > 0) {
    const part = subQuad(q, 0, u);
    s = curveLength(part.ax, part.az, part.cx, part.cz, part.bx, part.bz);
  }
  if (graded) return evenGradeHeight(shape.hA, shape.hB, shape.length, s);
  if (bridge) {
    const grade = shape.grade;
    return bridgeDeckHeight(shape.hA, shape.hB, shape.length, s, bridgeDeckLevel(terrain.waterLevel), grade);
  }
  const v = 1 - u;
  const x = v * v * q.ax + 2 * v * u * q.cx + u * u * q.bx;
  const z = v * v * q.az + 2 * v * u * q.cz + u * u * q.bz;
  const offsetA = levelOffset(shape.levelA);
  if (!ramp) return heightAt(terrain, x, z) + offsetA;
  const offsetB = levelOffset(shape.levelB);
  // The share of its length behind this point, held to 0 to 1 where a curve's measured length rounds.
  const share = u >= 1 || shape.length <= 0 ? 1 : s >= shape.length ? 1 : s / shape.length;
  return heightAt(terrain, x, z) + offsetA + (offsetB - offsetA) * share;
}

/**
 * Height of a bridge or tunnel on an even grade (#967) at `s` metres along
 * it from node A: the straight line between its nodes' heights `hA` and
 * `hB` over its `length`.
 */
export function evenGradeHeight(hA: number, hB: number, length: number, s: number): number {
  if (s <= 0 || length <= 0) return hA;
  if (s >= length) return hB;
  return hA + ((hB - hA) * s) / length;
}

/** A short description of a segment with these end levels, for a reason a player reads. */
export function levelWords(levelA: number, levelB: number = levelA): string {
  if (levelA !== levelB) return "a ramp";
  switch (levelA) {
    case LEVEL_BRIDGE:
    case LEVEL_VIADUCT:
      return "a bridge";
    case LEVEL_TUNNEL:
    case LEVEL_BORE:
      return "a tunnel";
    case LEVEL_ELEVATED_1:
    case LEVEL_ELEVATED_2:
      return "an elevated road";
    default:
      return "a road";
  }
}

/** Rounded to a tenth of a metre, for a reason a player reads. */
function metres(m: number): string {
  return `${Math.round(m * 10) / 10} m`;
}

/**
 * The reason a new road may not cross an existing one with `gap` metres
 * between their surfaces, the new one above when `gap` is positive. The
 * existing road has levels `levelA` and `levelB` at its ends.
 */
export function clearanceReason(gap: number, levelA: number, levelB: number): string {
  const what = levelWords(levelA, levelB);
  const need = `roads need ${metres(ROAD_LEVELS.clearance)} between them to cross without a junction`;
  if (gap === 0) return `The road would meet ${what} at the same height but cannot join it there, and ${need}`;
  const size = gap > 0 ? gap : -gap;
  return `The road would pass only ${metres(size)} ${gap > 0 ? "over" : "under"} ${what}, and ${need}`;
}
