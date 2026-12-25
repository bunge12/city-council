// Delay by turn (M5.7-13, #955): what kind of turn a car makes at a node,
// from the way it arrives to the way it leaves.
//
// The kind comes from the geometry of the two segments at the node, their
// directions there: a segment is a quadratic curve, so its direction at an
// end is from its control point to that end. Traffic keeps right, so a left
// crosses the oncoming side. With north toward -z, the right of a direction
// (dx, dz) is (-dz, dx) (roads/carriageways.ts), so the cross product of the
// way in and the way out, inX * outZ - inZ * outX, is positive for a right.
//
// - straight on: the way out within 45 degrees of the way in, either side;
// - right and left: any other way out, by the side it leaves to. A way out
//   that doubles back on another segment is a sharp turn, a left or a right
//   by its side, and one exactly back along the way in, on another road, is
//   a left, since it crosses the oncoming side;
// - back: the way back along the same segment, a U-turn, which a car makes
//   only at a dead end.
//
// Only add, subtract and multiply (CLAUDE.md rule 6).

/** The kinds of turn, by the number kept in `RouteRows.turnKind`. */
export const TURN_STRAIGHT = 0;
export const TURN_RIGHT = 1;
export const TURN_LEFT = 2;
export const TURN_BACK = 3;
export type TurnKind = typeof TURN_STRAIGHT | typeof TURN_RIGHT | typeof TURN_LEFT | typeof TURN_BACK;

/**
 * The kind of turn from a way arriving in direction (inX, inZ) to one
 * leaving in direction (outX, outZ), on different segments. Neither need
 * be of unit length.
 */
export function turnKind(inX: number, inZ: number, outX: number, outZ: number): TurnKind {
  const cross = inX * outZ - inZ * outX;
  const dot = inX * outX + inZ * outZ;
  // Within 45 degrees: the way out leans forward more than to either side.
  if (dot > 0 && dot * dot > cross * cross) return TURN_STRAIGHT;
  return cross > 0 ? TURN_RIGHT : TURN_LEFT;
}

/** The fields `turnAt` reads: where the nodes are, and each segment's ends and control point. */
export interface TurnRoads {
  nodeX: Float64Array;
  nodeZ: Float64Array;
  segA: Int32Array;
  segB: Int32Array;
  segCX: Float64Array;
  segCZ: Float64Array;
}

/**
 * The kind of turn at node `node` from segment `inSeg`, arriving there, to
 * segment `outSeg`, leaving it. The same segment is the way back.
 */
export function turnAt(roads: TurnRoads, node: number, inSeg: number, outSeg: number): TurnKind {
  if (inSeg === outSeg) return TURN_BACK;
  const x = roads.nodeX[node] ?? 0;
  const z = roads.nodeZ[node] ?? 0;
  return turnKind(x - (roads.segCX[inSeg] ?? 0), z - (roads.segCZ[inSeg] ?? 0), (roads.segCX[outSeg] ?? 0) - x, (roads.segCZ[outSeg] ?? 0) - z);
}
