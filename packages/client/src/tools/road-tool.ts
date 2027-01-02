// The road tool (issues M1-07 and M1-10). It draws in three modes:
//
//   straight    click the start, click the end
//   curved      click the start, click a point that sets the direction (the
//               curve's control point), click the end. A curve started from
//               the end of a road leaves in line with it unless the
//               free-hand key is held
//   continuous  straight segments end to end: each click ends one segment
//               and starts the next, until Escape, a right-click or a
//               double click
//
// Escape or a right-click drops the road being drawn; leaving the tool does
// too. Switching mode keeps its start, so the road carries on in the new
// mode without finding the start again; a curve's control point goes. Each segment is its own `BuildRoad` command.
// A continuous road also ends at a click back on the end just built, which
// is what the second click of a double click is, and at a segment the
// preview or the sim refuses, keeping the segments built before it.
//
// Two keys step the level the road is drawn at (M5-08): tunnel, ground,
// elevated 1 and elevated 2. The start takes the level it was clicked at,
// and the end the level when it is placed, so stepping part way through a
// road makes it a ramp, which the sim starts where the road does.
//
// The preview is checked with `planRoad`, the same function the sim
// validates `BuildRoad` with, run against the mirror's read-only copy of the
// roads, and priced with the sim's `roadPrice` on the copy: the road's cost
// plus the compensation for the buildings it takes, and why the treasury
// cannot pay it (M4-16). A road the treasury cannot pay is still sent, so
// the sim refuses it and the page plays its "rejected" cue, as for any
// command the sim turns down. The sim still has the final say. Tool state lives in the UI store
// (ui/store.ts); nothing here writes sim state.
//
// A sent road stays on screen as an in-flight preview until the sim has
// built it or refused it. A refusal removes it and shows the reason. The sim
// can refuse a road when the command arrives, or accept it into the queue
// and drop it at the step, because a command ahead of it in the same tick,
// perhaps another player's, made it invalid (issue 94). Both come back the
// same way, with the reason. A server answers later than a worker does; the
// same states cover both.
//
// In continuous mode a segment is not sent until the one before it is
// built. The sim validates a command against the city as it is, so the next
// segment has to see the last one to be checked against it, for the angle
// where they meet among other things. Until then it waits as "queued", and
// is checked again before it goes. A segment the sim refuses or drops ends
// the road there: the segments before it stay built and any queued after it
// are dropped, so the road never carries on from a segment that is not
// there.

import {
  AUTO_LEVEL,
  BUILD_LEVELS,
  LEVEL_BORE,
  LEVEL_BRIDGE,
  LEVEL_GROUND,
  LEVEL_VIADUCT,
  NONE,
  levelOffset,
  rampLength,
  ROAD_BUILD,
  SAME_LEVEL_HIGHWAYS,
  ROAD_WIDTH_CLASSES,
  curveLength,
  heightAt,
  isLane,
  pairEndNear,
  parallelPair,
  planRoad,
  readPlannedJunction,
  snapToGrid,
  subControl,
  type BuildPoint,
  type BuildRoadPairPayload,
  type BuildRoadPayload,
  type BuildingsInTheWay,
  type CommandResult,
  type PairEnd,
  type Quad,
  type RampPlan,
  type RoadNetwork,
  type RoadPlan,
  type RoadType,
  type Terrain,
} from "@city-council/sim";
import { liveNode, roadTypeNamed, type RoadNet } from "../render/road-geometry";
import type { PreviewShape } from "../render/road-preview-geometry";
import { DEFAULT_GUIDES, PAIR_GAPS, SNAP, type GuideId, type GuideToggles } from "./config";
import type { CellLookup } from "./cell-snap";
import { roadItem, type PlanSink } from "./plan-mode";
import { roadEnd, snapPoint, startSource, type Snap, type SnapSource, type StartSource } from "./snap";

/** The road types the tool offers, in toolbar order. The highways and the ramp open at a milestone (M5-06, M5-26, M5.6-04). */
export const TOOL_ROAD_TYPES = ["street", "avenue", "oneWay", "oneWay3", "largeAvenue", "streetBike", "avenueBus", "avenueBike", "highway", "highwayOneWay", "highwayRamp", "roundabout1", "roundabout2", "roundabout3"] as const;
export type ToolRoadType = (typeof TOOL_ROAD_TYPES)[number];

/** The drawing modes, in toolbar order. */
export const DRAW_MODES = ["straight", "curved", "continuous"] as const;
export type DrawMode = (typeof DRAW_MODES)[number];

/** The levels a road can be drawn at, lowest first: the order the level keys step through (M5-08). Keys of the sim's BUILD_LEVELS. */
export const ROAD_LEVELS_ORDER = ["tunnel", "ground", "elevated1", "elevated2"] as const;

/** The level `by` steps up (1) or down (-1) from `level`, held to the lowest and highest. */
export function steppedLevel(level: string, by: number): string {
  const at = ROAD_LEVELS_ORDER.indexOf(level as (typeof ROAD_LEVELS_ORDER)[number]);
  const from = at < 0 ? ROAD_LEVELS_ORDER.indexOf("ground") : at;
  const to = Math.min(ROAD_LEVELS_ORDER.length - 1, Math.max(0, from + Math.sign(by)));
  return ROAD_LEVELS_ORDER[to] ?? "ground";
}

/**
 * Whether the underground view should be on after the road level steps
 * from `from` to `to`: on when the step goes down into a tunnel, off when
 * it comes back up out of one, and left as the player set it otherwise.
 */
export function undergroundAfterStep(from: string, to: string, underground: boolean): boolean {
  if (to === from) return underground;
  if (to === "tunnel") return true;
  if (from === "tunnel") return false;
  return underground;
}

/** What the road menu and the readout call each level. */
export const LEVEL_LABELS: Readonly<Record<string, string>> = {
  tunnel: "Tunnel",
  ground: "Ground",
  elevated1: "Elevated 1",
  elevated2: "Elevated 2",
  [AUTO_LEVEL]: "Auto",
};

/** The sim's number for a level key, the ground for one it does not know. */
export function levelValue(level: string): number {
  return BUILD_LEVELS[level] ?? LEVEL_GROUND;
}

/** A piece of a previewed road between two of its stops, with the level at each end: the same at both but on a ramp (M5-08). */
export interface PreviewPiece extends PreviewSpan {
  levelA: number;
  levelB: number;
  /** A bridge or tunnel on an even grade (#967): its surface height at each end, metres. */
  line?: { hA: number; hB: number; length: number };
}

/** How a road would be built, or why it would be refused. */
export interface RoadPreview {
  /** The ends as the sim would build them: on the build grid, or at the node an end joins. */
  from: BuildPoint;
  to: BuildPoint;
  /** The control point of a curved road, on the build grid, or null for a straight one. */
  control: BuildPoint | null;
  type: RoadType;
  ok: boolean;
  /** Why the sim would refuse it, or null when it would build it. */
  reason: string | null;
  /**
   * Refused as a highway ending on another at its level, where the end (or
   * the start) lands on that highway: Make interchange can take it (M5.6-14).
   */
  interchange?: boolean;
  /**
   * Where `interchange` is set, why the interchange generator fits none
   * there, or null where one fits. Left out where nothing asked it (#968):
   * the click is offered only where an interchange fits.
   */
  interchangeWhy?: string | null;
  /** Plan length in metres, along the curve for a curved road. */
  length: number;
  /** Build cost in whole dollars: the length times the type's price. Zero when refused. */
  cost: number;
  /**
   * What the command would charge in whole dollars: `cost` plus the
   * compensation for the buildings it clears, from the sim's `roadPrice` on
   * the mirror (M4-16). `cost` when nothing gave a way to price it, and zero when refused.
   */
  price: number;
  /** Why the treasury cannot pay `price`, as the sim would refuse it, or null. Null when refused for another reason. */
  refusal: string | null;
  /** Where the road would meet another road: a split, or an existing node it joins or passes. */
  junctions: BuildPoint[];
  /** The parts that would be bridges, bank to bank, each with its control point or null. */
  bridges: PreviewSpan[];
  /** Metres of `length` that would be bridge. */
  bridgeLength: number;
  /** Metres of `length` that would be tunnel on an even grade, from the Auto level (#967). */
  tunnelLength: number;
  /** The level at the start and at the end, the sim's numbers. They differ on a ramp (M5-08). */
  level: number;
  levelTo: number;
  /**
   * The road piece by piece, from stop to stop, with each piece's levels, as
   * the sim would build it. A refused road is one piece from end to end.
   */
  pieces: PreviewPiece[];
  /** The ramp from `planRoad`: where it starts and lands and its height along it. Null with both ends at one level, or when refused. */
  ramp: RampPlan | null;
  /**
   * The buildings the road would clear and their residents, from the sim's
   * `roadClears` on the mirror (issue M2-15). Null when refused, or when
   * nothing gave a way to find them.
   */
  clears: BuildingsInTheWay | null;
  /**
   * The cells the road would open on its own segments, eight corner
   * numbers a cell, from the sim's `roadEffects` on the mirror: the ground a
   * player could zone once it is built. Null when refused, or when nothing
   * gave a way to find them.
   */
  newCells: Float64Array | null;
  /**
   * Set when the Pair switch drew two roads (M5.6-10). The preview's own
   * ends, pieces and junctions are the right-hand road's; this holds the
   * left-hand one. `ok`, `reason`, `length`, `cost`, `price`, `refusal` and
   * `clears` are the pair's together.
   */
  pair?: { second: RoadPreview; gap: number; swap: boolean };
}

/**
 * What the sim would make of a `BuildRoadPair` on the mirror: the price of
 * both roads and the buildings either clears, or why it is refused. The
 * sim's `previewBuildRoadPair` on the copy.
 */
export type PairCheck = (payload: BuildRoadPairPayload) => { ok: true; cost: number; price: number; refusal: string | null; clears: BuildingsInTheWay } | { ok: false; reason: string };

/** Finds the buildings a planned road would clear: the sim's `roadClears` on the mirror. */
export type RoadClears = (plan: RoadPlan) => BuildingsInTheWay;

/** Finds the cells a planned road would open: the sim's `roadEffects` on the mirror. */
export type RoadCells = (plan: RoadPlan) => Float64Array;

/**
 * Prices a planned road command: the sim's `roadPrice` on the mirror. The
 * grid and upgrade tools use it too. `type`, the road type built or
 * upgraded to as an index into ROAD_TYPES, lets an open cost-sharing
 * program take its share off (M5-06).
 */
export type RoadPricer = (cost: number, clears: BuildingsInTheWay | null, type?: number) => { price: number; refusal: string | null };

/** A part of a previewed road between two of its stops. */
export interface PreviewSpan {
  from: BuildPoint;
  to: BuildPoint;
  control: BuildPoint | null;
}

function onGrid(p: BuildPoint): BuildPoint {
  return { x: snapToGrid(p.x), z: snapToGrid(p.z) };
}

/**
 * A BuildRoad payload. The start's level is left out on the ground, and the
 * end's unless it differs from the start's, when the road is a ramp (M5-08).
 */
export function roadPayload(from: BuildPoint, to: BuildPoint, type: string, control: BuildPoint | null, level: string, toLevel: string = level): BuildRoadPayload {
  const payload: BuildRoadPayload = control ? { from, to, type, control } : { from, to, type };
  // Auto at the end being placed builds the whole road on an even grade (#967), from the ground.
  if (toLevel === AUTO_LEVEL) {
    payload.level = AUTO_LEVEL;
    return payload;
  }
  // A road started on Auto and stepped to another level before its end is placed starts on the ground.
  if (level === AUTO_LEVEL) level = "ground";
  if (level !== "ground") payload.level = level;
  if (toLevel !== level) payload.toLevel = toLevel;
  return payload;
}

/**
 * What the sim would do with `BuildRoad` from `from` to `to`, through
 * `control` for a curve, checked against the mirror's roads. Changes nothing.
 */
export function previewRoad(
  net: RoadNet,
  terrain: Terrain,
  from: BuildPoint,
  to: BuildPoint,
  typeId: string,
  control: BuildPoint | null = null,
  level: string = "ground",
  toLevel: string = level,
  clearsOf: RoadClears | null = null,
  cellsOf: RoadCells | null = null,
  priceOf: RoadPricer | null = null,
): RoadPreview {
  const type = roadTypeNamed(net, typeId);
  const payload = roadPayload(from, to, typeId, control, level, toLevel);
  // The planner only reads the network. It takes the mutable type because
  // the sim calls it on live state; the copy here is never written.
  const result = planRoad(net as unknown as RoadNetwork, terrain, payload);
  if (!result.ok) {
    const a = onGrid(from);
    const b = onGrid(to);
    const c = control ? onGrid(control) : null;
    const length = c ? curveLength(a.x, a.z, c.x, c.z, b.x, b.z) : Math.hypot(b.x - a.x, b.z - a.z);
    const levelA = levelValue(level);
    const levelB = levelValue(toLevel);
    return {
      from: a,
      to: b,
      control: c,
      type,
      ok: false,
      reason: result.reason,
      ...(result.reason === SAME_LEVEL_HIGHWAYS && endsOnHighway(net, payload) ? { interchange: true } : {}),
      length,
      cost: 0,
      price: 0,
      refusal: null,
      junctions: [],
      bridges: [],
      bridgeLength: 0,
      tunnelLength: 0,
      level: levelA,
      levelTo: levelB,
      pieces: refusedPieces(a, b, c, length, levelA, levelB, type),
      ramp: null,
      clears: null,
      newCells: null,
    };
  }
  const { stops, length, cost, levels, bridgeLength, tunnelLength, ramp } = result.plan;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) throw new Error("a road plan has at least two stops");
  const junctions = stops.filter((s) => s.node !== NONE || s.splits.length > 0).map((s) => ({ x: s.x, z: s.z }));
  const bridges: PreviewSpan[] = [];
  const pieces: PreviewPiece[] = [];
  const planned = result.plan.control;
  levels.forEach((pieceLevel, i) => {
    const a = stops[i];
    const b = stops[i + 1];
    if (!a || !b) return;
    // A piece of a curve takes the control point of its part of the curve, as the sim builds it.
    const c = planned ? subControl(roadQuad(first, last, planned), a.t, b.t) : null;
    const span = { from: { x: a.x, z: a.z }, to: { x: b.x, z: b.z }, control: c };
    // The ramp's piece runs from the start's level to the end's.
    const levelB = ramp && ramp.piece === i ? result.plan.levelTo : pieceLevel;
    if (pieceLevel === LEVEL_VIADUCT || pieceLevel === LEVEL_BORE) {
      // A bridge or tunnel on an even grade (#967) runs straight between the heights of its ends, which stand on the ground.
      const h = (stop: typeof a): number => (stop.node !== NONE ? (net.nodeHeight[stop.node] ?? 0) : heightAt(terrain, stop.x, stop.z));
      const pieceLength = c ? curveLength(a.x, a.z, c.x, c.z, b.x, b.z) : Math.hypot(b.x - a.x, b.z - a.z);
      pieces.push({ ...span, levelA: pieceLevel, levelB, line: { hA: h(a), hB: h(b), length: pieceLength } });
    } else pieces.push({ ...span, levelA: pieceLevel, levelB });
    if (pieceLevel === LEVEL_BRIDGE || pieceLevel === LEVEL_VIADUCT) bridges.push(span);
  });
  const clears = clearsOf ? clearsOf(result.plan) : null;
  const { price, refusal } = priceOf ? priceOf(cost, clears, type.index) : { price: cost, refusal: null };
  return {
    from: { x: first.x, z: first.z },
    to: { x: last.x, z: last.z },
    control: planned,
    type,
    ok: true,
    reason: null,
    length,
    cost,
    price,
    refusal,
    junctions,
    bridges,
    bridgeLength,
    tunnelLength,
    level: result.plan.level,
    levelTo: result.plan.levelTo,
    pieces,
    ramp,
    clears,
    newCells: cellsOf ? cellsOf(result.plan) : null,
  };
}

/**
 * Why the road being drawn cannot go on Auto (#967), or null: it is drawn
 * from the ground, as one road, and built now. Plan mode and the Parallel
 * tool do not take it yet, and a road started off the ground cannot end on it.
 */
export function autoRefusal(s: Pick<RoadToolState, "roadLevel" | "roadStartLevel" | "roadPair" | "roadMode">, planning: boolean): string | null {
  if (s.roadLevel !== AUTO_LEVEL) return null;
  if (pairing(s)) return "Parallel roads cannot be built on Auto yet: turn Parallel or Auto off";
  if (planning) return "A plan cannot hold a road on Auto yet: turn the Plan switch or Auto off";
  if (s.roadStartLevel !== AUTO_LEVEL && s.roadStartLevel !== "ground") return "A road on Auto starts on the ground: start it again, or pick its level with Lower and Raise";
  return null;
}

/** Which side of the drawn direction a road of a pair is on, as the sim names it in a refusal. */
const PAIR_SIDE = ["right-hand", "left-hand"] as const;

/** The `BuildRoadPair` the tool would send for a centre line, with gap preset `gap` and the sides swapped or not. */
export function pairPayload(from: BuildPoint, to: BuildPoint, type: string, control: BuildPoint | null, level: string, toLevel: string, gap: number, swap: boolean): BuildRoadPairPayload {
  const payload: BuildRoadPairPayload = { ...roadPayload(from, to, type, control, level, toLevel), gap: pairGapMetres(gap) };
  if (swap) payload.swap = true;
  return payload;
}

/** Metres between a pair's facing edges for preset `index` of `PAIR_GAPS`, the first for one out of range. */
export function pairGapMetres(index: number): number {
  return (PAIR_GAPS[index] ?? PAIR_GAPS[0])?.metres ?? 2;
}

/**
 * What the sim would do with `BuildRoadPair` for `payload` on the mirror
 * (M5.6-10): both roads from the sim's `parallelPair`, each previewed as one
 * road for its shape, and `check`, the sim's own preview of the command, for
 * whether the pair builds, its price and what it clears. A refused side
 * makes the whole pair refused, and the reason names the side.
 */
export function previewPair(
  net: RoadNet,
  terrain: Terrain,
  payload: BuildRoadPairPayload,
  check: PairCheck | null = null,
  cellsOf: RoadCells | null = null,
): RoadPreview {
  const level = payload.level ?? "ground";
  const toLevel = payload.toLevel ?? level;
  const pair = parallelPair(net as unknown as RoadNetwork, payload);
  const swap = payload.swap === true;
  if (!pair.ok) {
    const centre = previewRoad(net, terrain, payload.from, payload.to, payload.type, payload.control ?? null, level, toLevel);
    return { ...centre, ok: false, reason: pair.reason, cost: 0, price: 0, refusal: null, clears: null, newCells: null };
  }
  const [right, left] = pair.pair.roads.map((r) =>
    previewRoad(net, terrain, r.from, r.to, r.type, r.control ?? null, r.level ?? "ground", r.toLevel ?? r.level ?? "ground", null, cellsOf),
  ) as [RoadPreview, RoadPreview];
  const both = { second: left, gap: payload.gap, swap };
  const failed = [right, left].findIndex((r) => !r.ok);
  if (failed >= 0) {
    const side = [right, left][failed] as RoadPreview;
    return { ...right, ok: false, reason: `The ${PAIR_SIDE[failed]} road: ${side.reason ?? ""}`, length: right.length + left.length, cost: 0, price: 0, refusal: null, clears: null, newCells: null, pair: both };
  }
  const cells = right.newCells && left.newCells ? concat(right.newCells, left.newCells) : null;
  const checked = check ? check(payload) : null;
  if (checked && !checked.ok) {
    return { ...right, ok: false, reason: checked.reason, length: right.length + left.length, cost: 0, price: 0, refusal: null, clears: null, newCells: null, pair: both };
  }
  const cost = checked ? checked.cost : right.cost + left.cost;
  return {
    ...right,
    length: right.length + left.length,
    cost,
    price: checked ? checked.price : cost,
    refusal: checked ? checked.refusal : null,
    clears: checked ? checked.clears : null,
    newCells: cells,
    pair: both,
  };
}

function concat(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/**
 * The shapes the preview of `p` is drawn with (M5-08). A road on the ground
 * is one strip, its bridges on top. Off the ground each piece is drawn at
 * its level: raised with pillars, below the ground as a dashed outline, and
 * a ramp along the surface heights `planRoad` gave, with a mark where it
 * starts and lands. Each junction goes on the piece it ends, so its marker
 * sits at that piece's height.
 */
export function previewShapes(p: RoadPreview, look: PreviewShape["look"]): PreviewShape[] {
  if (!p.pair) return roadShapes(p, look);
  // A pair: both roads, with arrows along a one-way type so the way each runs shows before the click (M5.6-10).
  const arrows = p.type.oneWay;
  return [p, p.pair.second].flatMap((road) => roadShapes(road, look).map((shape) => (arrows ? { ...shape, arrows: true } : shape)));
}

/**
 * Where the lines between a type's lanes sit, in metres left of its centre
 * line looking along the road as drawn, from its row (M5.6-07): what the
 * preview on the ground draws so a type's lanes show before the click.
 */
export function laneLines(type: Pick<RoadType, "slots" | "width">): number[] {
  const lines: number[] = [];
  let x = 0;
  let lane = false;
  for (const slot of type.slots) {
    const isLaneSlot = isLane(slot);
    if (isLaneSlot && lane) lines.push(type.width / 2 - x);
    lane = isLaneSlot;
    x += slot.half ? ROAD_WIDTH_CLASSES.slotWidth / 2 : ROAD_WIDTH_CLASSES.slotWidth;
  }
  return lines;
}

function roadShapes(p: RoadPreview, look: PreviewShape["look"]): PreviewShape[] {
  const refused = look === "refused";
  const span = (s: PreviewSpan): Pick<PreviewShape, "ax" | "az" | "bx" | "bz" | "control"> => ({ ax: s.from.x, az: s.from.z, bx: s.to.x, bz: s.to.z, control: s.control });
  const onGround = p.pieces.every((piece) => piece.levelA === piece.levelB && (piece.levelA === LEVEL_GROUND || piece.levelA === LEVEL_BRIDGE));
  if (onGround) {
    return [
      {
        ...span(p),
        width: p.type.width,
        look,
        junctions: refused ? [] : p.junctions,
        bridges: refused ? [] : p.bridges.map((b) => span(b)),
        lanes: laneLines(p.type),
      },
    ];
  }
  const out: PreviewShape[] = [];
  const left = refused ? [] : [...p.junctions];
  p.pieces.forEach((piece, i) => {
    const bridge = piece.levelA === LEVEL_BRIDGE;
    const a = bridge ? 0 : levelOffset(piece.levelA);
    const b = bridge ? 0 : levelOffset(piece.levelB);
    const isRamp = piece.levelA !== piece.levelB;
    // A junction at either end of this piece is drawn on it; the start's on the first piece.
    const mine = left.filter((j) => (j.x === piece.to.x && j.z === piece.to.z) || (i === 0 && j.x === piece.from.x && j.z === piece.from.z));
    for (const j of mine) left.splice(left.indexOf(j), 1);
    const shape: PreviewShape = { ...span(piece), width: p.type.width, look, junctions: mine, bridges: bridge && !refused ? [span(piece)] : [] };
    if (piece.line) {
      // A bridge or tunnel on an even grade (#967): along its line, on pillars over the ground or dashed under it.
      shape.profile = [
        { s: 0, height: piece.line.hA },
        { s: piece.line.length, height: piece.line.hB },
      ];
      if (piece.levelA === LEVEL_VIADUCT) {
        shape.pillars = true;
        if (!refused) shape.bridges = [span(piece)];
      } else shape.buried = true;
    } else if (a !== 0 || b !== 0) {
      const profile = isRamp && p.ramp && p.ramp.piece === i ? p.ramp.profile : null;
      if (profile) shape.profile = profile.map((q) => ({ s: q.s, height: q.height }));
      else shape.raise = { a, b };
      if (a > 0 || b > 0) shape.pillars = true;
      if (a < 0 || b < 0) shape.buried = true;
    }
    if (isRamp && !refused) shape.rampMarks = true;
    out.push(shape);
  });
  // Any junction on no piece's end, which should not happen, still shows on the first.
  if (left.length > 0 && out[0]) out[0].junctions = [...out[0].junctions, ...left];
  return out;
}

/**
 * The pieces a refused road is drawn in: one from end to end, or for a road
 * whose ends differ, a ramp as long as the type's slope limit needs from
 * its start and the rest at the end's level, as the sim would place it.
 */
function refusedPieces(a: BuildPoint, b: BuildPoint, c: BuildPoint | null, length: number, levelA: number, levelB: number, type: RoadType): PreviewPiece[] {
  const need = levelA === levelB ? 0 : rampLength(levelA, levelB, type);
  if (need <= 0 || length - need < ROAD_BUILD.minLength) return [{ from: a, to: b, control: c, levelA, levelB }];
  if (!c) {
    const k = need / length;
    const at = { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k };
    return [
      { from: a, to: at, control: null, levelA, levelB },
      { from: at, to: b, control: null, levelA: levelB, levelB },
    ];
  }
  // On a curve, the parameter whose part of it measures `need`, found by halving.
  const q = roadQuad(a, b, c);
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    const part = subControl(q, 0, mid);
    const end = curvePoint(q, mid);
    if (curveLength(a.x, a.z, part.x, part.z, end.x, end.z) >= need) hi = mid;
    else lo = mid;
  }
  const at = curvePoint(q, hi);
  return [
    { from: a, to: at, control: subControl(q, 0, hi), levelA, levelB },
    { from: at, to: b, control: subControl(q, hi, 1), levelA: levelB, levelB },
  ];
}

/** The point at parameter `t` on the quadratic curve `q`. */
function curvePoint(q: Quad, t: number): BuildPoint {
  const v = 1 - t;
  return { x: v * v * q.ax + 2 * v * t * q.cx + t * t * q.bx, z: v * v * q.az + 2 * v * t * q.cz + t * t * q.bz };
}

function roadQuad(a: BuildPoint, b: BuildPoint, c: BuildPoint): Quad {
  return { ax: a.x, az: a.z, cx: c.x, cz: c.z, bx: b.x, bz: b.z };
}

/** A road the tool has sent, or will send, and the sim has not yet built or refused. */
export interface PendingRoad {
  /** Local to this page, for keys. Not a sim id. */
  id: number;
  preview: RoadPreview;
  payload: BuildRoadPayload;
  /** The continuous road it is part of, or 0. */
  chain: number;
  /**
   * "queued" while it waits for the segment before it in a continuous road
   * to be built; "sending" until the sim has built or refused it.
   */
  status: "queued" | "sending";
  /** Drawn with the Plan switch on: it goes to a plan as `AddPlanItems`, and nothing waits for it to be built (M5-04). */
  plan?: boolean;
  /**
   * Set for a pair (M5.6-10): it goes as one `BuildRoadPair`, or with the
   * Plan switch on as `pairRoads`, the two roads `parallelPair` placed at the
   * click. `payload` is the centre line. A pair never waits in a chain.
   */
  pair?: BuildRoadPairPayload;
  pairRoads?: BuildRoadPayload[];
}

/** The tools: the road tool here, the grid tool in grid-tool.ts, bulldoze and upgrade in edit-tool.ts, the zone tool in zone-tool.ts, and the debug route tool in route-tool.ts. */
export type ToolId = "road" | "grid" | "bulldoze" | "upgrade" | "route" | "zone" | "landmark" | "stop" | "station" | "line" | "interchange" | "roundabout" | "junction";

/** The tool's part of the UI store. */
export interface RoadToolState {
  /** The active tool, or null for none. */
  tool: ToolId | null;
  /** A built-in type's id, or a custom type's (`custom:N`, M5.6-07). */
  roadType: string;
  roadMode: DrawMode;
  /** Where the road being drawn starts, or null before the first click. */
  roadStart: BuildPoint | null;
  /** Curved mode: the control point, once the second click has set it. */
  roadControl: BuildPoint | null;
  /**
   * The continuous road being drawn, or 0. A road whose mode was switched
   * away from continuous keeps it, so its one segment waits for the chain's
   * last segment, which it starts from, and goes with the chain if that one
   * is refused.
   */
  roadChain: number;
  roadPending: readonly PendingRoad[];
  /** The last refusal, from the preview check at the click or from the sim. Null when there is none. */
  roadNote: string | null;
  /** Which snapping guides are on. Kept for the page's life. */
  guides: GuideToggles;
  /**
   * The level the end being placed is drawn at, a key of the sim's
   * BUILD_LEVELS. The level keys step it (M5-08), and it stays for the next
   * road.
   */
  roadLevel: string;
  /** The level the road being drawn starts at: `roadLevel` when its start was set. Read only while `roadStart` is set. */
  roadStartLevel: string;
  /** How many times a road type was picked, by key or card, so the road tray's tab follows a pick of the type already picked (#669). */
  roadTypePicks: number;
  /** The Pair switch (M5.6-10): one line draws two parallel roads. Works in straight and curved modes; continuous mode ignores it. */
  roadPair: boolean;
  /** Which of `PAIR_GAPS` the pair is drawn with. */
  roadPairGap: number;
  /** The pair's one-ways turned round: the left-hand road runs forward. */
  roadPairSwap: boolean;
}

export const INITIAL_ROAD_TOOL: RoadToolState = {
  tool: null,
  roadType: "street",
  roadMode: "straight",
  roadStart: null,
  roadControl: null,
  roadChain: 0,
  roadPending: [],
  roadNote: null,
  guides: DEFAULT_GUIDES,
  roadLevel: "ground",
  roadStartLevel: "ground",
  roadTypePicks: 0,
  roadPair: false,
  roadPairGap: 0,
  roadPairSwap: false,
};

/** Nothing being drawn. */
const IDLE = { roadStart: null, roadControl: null, roadChain: 0 } as const;

/** Why the Pair switch does nothing in continuous mode (M5.6-10), for the switch's title. */
export const PAIR_NOT_CONTINUOUS = "Parallel roads are drawn in straight or curved mode: two straight pairs meeting at a kink would need mitred joints";

/** Whether the road being drawn is a pair: the switch on, in straight or curved mode. */
export function pairing(s: Pick<RoadToolState, "roadPair" | "roadMode">): boolean {
  return s.roadPair && s.roadMode !== "continuous";
}

/** What the snap needs from the view at the cursor. */
export interface SnapView {
  /** Metres one CSS pixel covers at the cursor. */
  metresPerPixel: number;
  /** The free-hand key is held. */
  free: boolean;
}

/** What the controller needs from the page. */
export interface RoadToolHost {
  get(): RoadToolState;
  set(patch: Partial<RoadToolState>): void;
  /**
   * The mirror's roads and the map, its zoned cells for the snap, and a way
   * to find the buildings a road would clear and to price it, or null
   * before the first snapshot.
   */
  world(): { net: RoadNet; terrain: Terrain; cells?: CellLookup; clears?: RoadClears; newCells?: RoadCells; price?: RoadPricer; pair?: PairCheck } | null;
  /** Sends `BuildRoad` and resolves once the sim has built it, or with why it did not. */
  send(payload: BuildRoadPayload): Promise<CommandResult>;
  /** Sends `BuildRoadPair` (M5.6-10). Left out, the Pair switch draws nothing. */
  sendPair?(payload: BuildRoadPairPayload): Promise<CommandResult>;
  /**
   * Why road type `type` cannot be built yet, the sim's `roadTypeLock` on
   * the copy (M5-06), or null. Left out, every type is open.
   */
  lock?(type: string): string | null;
  /** The Plan switch (M5-04). Left out, every road is built. */
  plan?: PlanSink;
  /** The ends of the roads in the plans shown, which the cursor catches as it does a road's end while the Plan switch is on. */
  planEnds?(): readonly BuildPoint[];
  /**
   * Make interchange (M5.6-14): opens the interchange tool's draft for a
   * highway refused for ending on another at its level, the highway in it.
   * Null when it did, or why no interchange fits. Left out, the click shows
   * the refusal.
   */
  makeInterchange?(payload: BuildRoadPayload): string | null;
  /** Why no interchange fits for highway `payload`, or null where one does, so a refused preview offers Make interchange only where it can (#968). */
  interchangeFits?(payload: BuildRoadPayload): string | null;
}

/** Whether Make interchange can take a refused preview (M5.6-14): a single highway ending on another at its level. A pair is not offered it. */
export function offersInterchange(preview: RoadPreview): boolean {
  return !preview.ok && preview.interchange === true && !preview.pair && (preview.interchangeWhy ?? null) === null;
}

/** Whether highway `payload`'s end, or its start, lands on another highway at its level, as the interchange generator reads it. */
function endsOnHighway(net: RoadNet, payload: BuildRoadPayload): boolean {
  const roads = net as unknown as RoadNetwork;
  if (typeof readPlannedJunction(roads, payload) !== "string") return true;
  const back: BuildRoadPayload = { ...payload, from: payload.to, to: payload.from, level: payload.toLevel ?? payload.level ?? "ground", toLevel: payload.level ?? "ground" };
  return typeof readPlannedJunction(roads, back) !== "string";
}

/** The nearest a curve's control point may sit to its start, metres. */
const MIN_CONTROL_DISTANCE = ROAD_BUILD.minLength;

/** The tool's input handling. Holds no state of its own beyond counters for ids. */
export class RoadToolController {
  private readonly host: RoadToolHost;
  private nextId = 1;
  private nextChain = 1;

  constructor(host: RoadToolHost) {
    this.host = host;
  }

  /** Turns the road tool on, or off when it is on. Off drops a road being drawn. */
  toggle(): void {
    if (this.host.get().tool === "road") this.leave();
    else this.host.set({ tool: "road", roadNote: null });
  }

  /**
   * Picks a road type and turns the road tool on, unless the upgrade tool is
   * on, which upgrades to the type picked, or the grid tool, which lays its
   * streets in it. A road being drawn keeps going in the new type.
   */
  pickType(type: string): void {
    // A type locked until its milestone cannot be picked (M5-06), as a locked density cannot (zone-tool.ts).
    if (this.host.lock?.(type)) return;
    const current = this.host.get().tool;
    const tool = current === "upgrade" || current === "grid" ? current : "road";
    this.host.set({ tool, roadType: type, roadNote: null, roadTypePicks: this.host.get().roadTypePicks + 1 });
  }

  /**
   * Goes back to streets when the type picked is locked, in a new or loaded
   * city that has not reached its milestone, or is a custom type the city no
   * longer has (M5.6-07): `gone` when the caller has seen it go, else as the
   * tool's own copy of the roads says.
   */
  dropLockedType(gone = false): void {
    const id = this.host.get().roadType;
    const net = this.host.world()?.net ?? null;
    const missing = gone || (net !== null && roadTypeNamed(net, id).id !== id);
    if (missing || this.host.lock?.(id)) this.host.set({ roadType: "street" });
  }

  /**
   * Picks a drawing mode and turns the tool on. A road being drawn keeps its
   * start and carries on in the new mode; a curve's control point is dropped,
   * so a curve picked part way asks for its direction again.
   */
  pickMode(mode: DrawMode): void {
    const s = this.host.get();
    const roadStart = s.tool === "road" ? s.roadStart : null;
    if (!roadStart) {
      this.host.set({ tool: "road", roadMode: mode, roadNote: null, ...IDLE });
      return;
    }
    // A continuous road keeps its chain through a switch, and a road switched
    // to continuous starts one.
    const roadChain = mode === "continuous" && s.roadChain === 0 ? this.nextChain++ : s.roadChain;
    this.host.set({ tool: "road", roadMode: mode, roadNote: null, roadStart, roadControl: null, roadChain });
  }

  leave(): void {
    this.host.set({ tool: null, roadNote: null, ...IDLE });
  }

  /**
   * A level key: steps the level up (1) or down (-1) through tunnel, ground,
   * elevated 1 and elevated 2, and turns the road tool on (M5-08). While a
   * road is being drawn it sets the level of the end being placed, so the
   * road becomes a ramp from its start's level.
   */
  stepLevel(by: number): void {
    const s = this.host.get();
    const roadLevel = steppedLevel(s.roadLevel, by);
    if (s.tool === "road") {
      this.host.set({ roadLevel, roadNote: null });
      return;
    }
    this.host.set({ tool: "road", roadLevel, roadNote: null, ...IDLE });
  }

  /**
   * The Auto button (#967): the road is built on an even grade between its
   * ends, with tunnels and bridges where that line leaves the ground, or
   * back on the ground when Auto is on already. Turns the road tool on,
   * and while a road is being drawn makes the whole road Auto.
   */
  toggleAuto(): void {
    const s = this.host.get();
    const roadLevel = s.roadLevel === AUTO_LEVEL ? "ground" : AUTO_LEVEL;
    if (s.tool === "road") {
      this.host.set({ roadLevel, roadNote: null });
      return;
    }
    this.host.set({ tool: "road", roadLevel, roadNote: null, ...IDLE });
  }

  /**
   * The Plan switch was flipped. A continuous road being drawn carries on
   * from where it got to as a new chain, so its next segment never waits
   * on one that went to the other side of the switch (M5-04).
   */
  planSwitched(): void {
    const s = this.host.get();
    if (s.roadChain !== 0) this.host.set({ roadChain: this.nextChain++ });
  }

  /**
   * Escape: drops the road being drawn, or leaves the tool when nothing is
   * being drawn. Returns whether it did anything. In continuous mode the
   * segments already clicked stay; only the one at the cursor goes.
   */
  escape(): boolean {
    const s = this.host.get();
    if (s.tool !== "road") return false;
    if (s.roadStart) this.host.set({ roadNote: null, ...IDLE });
    else this.leave();
    return true;
  }

  /** A right-click without a drag: drops the road being drawn. */
  cancel(): void {
    if (this.host.get().roadStart) this.host.set({ roadNote: null, ...IDLE });
  }

  /**
   * A double click: ends a continuous road where the last segment ended.
   * Its second click has already gone to `click`, which ends the road when
   * it lands on the end just built, so this only catches a second click the
   * cursor moved away between.
   */
  finish(): void {
    const s = this.host.get();
    if (s.tool === "road" && s.roadMode === "continuous" && s.roadStart) this.host.set({ roadNote: null, ...IDLE });
  }

  /** Turns a snapping guide on or off. */
  toggleGuide(id: GuideId): void {
    const guides = this.host.get().guides;
    this.host.set({ guides: { ...guides, [id]: !guides[id] } });
  }

  /**
   * Turns the Pair switch on or off (M5.6-10), and the road tool on. A road
   * being drawn keeps going. In continuous mode and in the grid, where the
   * switch is disabled, the key does nothing but say why in continuous mode.
   */
  togglePair(): void {
    const s = this.host.get();
    if (s.tool === "grid") return;
    if (s.roadMode === "continuous") {
      if (s.tool === "road") this.host.set({ roadNote: PAIR_NOT_CONTINUOUS });
      return;
    }
    this.host.set({ roadPair: !s.roadPair, roadNote: null, ...(s.tool === "road" ? {} : { tool: "road", ...IDLE }) });
  }

  /** Steps the pair's gap to the next preset, round to the first after the last. */
  stepPairGap(): void {
    const s = this.host.get();
    this.host.set({ roadPairGap: (s.roadPairGap + 1) % PAIR_GAPS.length, roadNote: null });
  }

  /** Swaps which road of the pair runs forward. */
  swapPair(): void {
    this.host.set({ roadPairSwap: !this.host.get().roadPairSwap, roadNote: null });
  }

  /**
   * The point the next click's guides measure from: the start, or a curve's
   * control point once it is set. Null before the first click.
   */
  anchor(): BuildPoint | null {
    const s = this.host.get();
    return s.roadControl ?? s.roadStart;
  }

  /**
   * Where the cursor at (x, z) lands with the guides that are on, for the
   * click it would be: a road's start, a curve's control point, or an end.
   * Null with the tool off or before the first snapshot.
   */
  snap(cursor: BuildPoint | null, view: SnapView): Snap | null {
    const s = this.host.get();
    const world = this.host.world();
    if (s.tool !== "road" || !cursor || !world) return null;
    const base = {
      net: world.net,
      metresPerPixel: view.metresPerPixel,
      free: view.free,
      gridStep: world.terrain.spacing,
      roadWidth: roadTypeNamed(world.net, s.roadType).width,
      // Zoned cells line ground roads, so their guides would mislead a road drawn off the ground.
      cells: s.roadLevel === "ground" ? (world.cells ?? null) : null,
      planEnds: this.host.plan?.planning() ? (this.host.planEnds?.() ?? null) : null,
      level: levelValue(s.roadLevel),
    };
    // A pair drawn on from an earlier pair's free ends (M5.6-10): the centre
    // line catches the point halfway between them, where the sim joins each
    // side to the end on its own side, and not either road's own end, which
    // would put the new pair off to one side of the old.
    const pairNear = pairing(s) ? this.pairEndsNear(world.net, s) : null;
    // The cursor near the midpoint or near either end catches it.
    const pairCaught = (radius: number): PairEnd | null => {
      const found = pairNear?.(cursor.x, cursor.z, radius + this.pairSpread(world.net, s) / 2, levelValue(s.roadLevel));
      if (!found) return null;
      const near = (x: number, z: number) => (x - cursor.x) * (x - cursor.x) + (z - cursor.z) * (z - cursor.z) <= radius * radius;
      const ends = found.ends.some((node) => near(world.net.nodeX[node] ?? 0, world.net.nodeZ[node] ?? 0));
      return ends || near(found.x, found.z) ? found : null;
    };
    const pairReach = view.free ? ROAD_BUILD.mergeDistance : SNAP.nodePx * view.metresPerPixel;
    if (s.roadControl) {
      const caught = pairCaught(pairReach);
      if (caught) return snapPoint(cursor.x, cursor.z, { ...base, start: s.roadControl, source: null, guides: s.guides }, [pairEndSource(caught)]);
      // A curve's end. The angle and length guides measure a straight road
      // from its start, which a curve's end is not, so only the points that
      // fix an end catch it: nodes, segments, guide lines and the grid. A
      // parallel offset runs beside a road, which a curve does not, and the
      // cell snap's setback assumes one (issue M2-08).
      return snapPoint(cursor.x, cursor.z, {
        ...base,
        start: s.roadControl,
        source: null,
        guides: { ...s.guides, angle: false, length: false, offset: false, cells: false },
      });
    }
    const start = s.roadStart;
    const startLevel = levelValue(s.roadStartLevel);
    const startPair = start ? (pairNear?.(start.x, start.z, ROAD_BUILD.mergeDistance, startLevel) ?? null) : null;
    const source = startPair ? pairSource(startPair) : start ? startSource(world.net, start, startLevel) : null;
    if (start && s.roadMode === "curved" && !view.free) {
      const end = startPair ?? roadEnd(world.net, source);
      if (end) return tangentSnap(cursor, end, source);
    }
    const caught = pairCaught(pairReach);
    if (caught) return snapPoint(cursor.x, cursor.z, { ...base, start, source, guides: s.guides }, [pairEndSource(caught)]);
    return snapPoint(cursor.x, cursor.z, { ...base, start, source, guides: s.guides });
  }

  /**
   * Finds the free ends of an earlier pair for the pair being drawn: their
   * midpoint within a radius of a point, at a level. Ends up to twice this
   * pair's spacing apart count, as the sim's `parallelPair` takes them.
   */
  private pairEndsNear(net: RoadNet, s: RoadToolState): (x: number, z: number, radius: number, level: number) => PairEnd | null {
    const spread = this.pairSpread(net, s);
    return (x, z, radius, level) => pairEndNear(net as unknown as RoadNetwork, x, z, radius, level, spread);
  }

  /** How far apart an earlier pair's free ends may be for the pair being drawn to carry on from them: twice its own spacing, as in the sim. */
  private pairSpread(net: RoadNet, s: RoadToolState): number {
    return 2 * (roadTypeNamed(net, s.roadType).width + pairGapMetres(s.roadPairGap));
  }

  /**
   * The preview from the start to `cursor`, or null when no road is being
   * drawn yet. A curve has none until its control point is set.
   */
  preview(cursor: BuildPoint | null): RoadPreview | null {
    const s = this.host.get();
    const world = this.host.world();
    if (s.tool !== "road" || !s.roadStart || !cursor || !world) return null;
    if (s.roadMode === "curved" && !s.roadControl) return null;
    const auto = autoRefusal(s, this.host.plan?.planning() ?? false);
    if (auto !== null) {
      const refused = previewRoad(world.net, world.terrain, s.roadStart, cursor, s.roadType, s.roadControl, "ground", "ground");
      return { ...refused, ok: false, reason: auto, cost: 0, price: 0, refusal: null, junctions: [], bridges: [], bridgeLength: 0, tunnelLength: 0, ramp: null, clears: null, newCells: null };
    }
    if (pairing(s)) {
      const payload = pairPayload(s.roadStart, cursor, s.roadType, s.roadControl, s.roadStartLevel, s.roadLevel, s.roadPairGap, s.roadPairSwap);
      return previewPair(world.net, world.terrain, payload, world.pair ?? null, world.newCells ?? null);
    }
    const preview = previewRoad(
      world.net,
      world.terrain,
      s.roadStart,
      cursor,
      s.roadType,
      s.roadControl,
      s.roadStartLevel,
      s.roadLevel,
      world.clears ?? null,
      world.newCells ?? null,
      world.price ?? null,
    );
    // Make interchange is offered only where the generator fits one; elsewhere the preview says why not (#968).
    if (preview.interchange && this.host.interchangeFits)
      preview.interchangeWhy = this.host.interchangeFits(roadPayload(s.roadStart, cursor, s.roadType, s.roadControl, s.roadStartLevel, s.roadLevel));
    return preview;
  }

  /**
   * A left click on the ground, or on the sky (null), already snapped. It
   * sets the start, then a curve's control point, then sends the road if
   * the preview passes. A click the preview refuses keeps the road going and
   * shows the reason.
   */
  click(hit: BuildPoint | null): void {
    const s = this.host.get();
    if (s.tool !== "road" || !hit) return;
    // On the build grid, as the sim would round it, so the command and the
    // log carry the point the preview showed.
    const point = onGrid(hit);
    if (!s.roadStart) {
      const roadChain = s.roadMode === "continuous" ? this.nextChain++ : 0;
      this.host.set({ roadStart: point, roadStartLevel: s.roadLevel, roadControl: null, roadChain, roadNote: null });
      return;
    }
    if (s.roadMode === "curved" && !s.roadControl) {
      if (Math.hypot(point.x - s.roadStart.x, point.z - s.roadStart.z) < MIN_CONTROL_DISTANCE) return;
      this.host.set({ roadControl: point, roadNote: null });
      return;
    }
    const continuous = s.roadMode === "continuous";
    // A click back on the end just built, as the second click of a double
    // click is, ends a continuous road. It would be too short to build.
    if (continuous && Math.hypot(point.x - s.roadStart.x, point.z - s.roadStart.z) < ROAD_BUILD.minLength) {
      this.host.set({ roadNote: null, ...IDLE });
      return;
    }
    const preview = this.preview(point);
    if (!preview) return;
    if (offersInterchange(preview) && this.host.makeInterchange && !pairing(s)) {
      // Make interchange: a highway ending on another at its level goes in with the interchange draft instead.
      const why = this.host.makeInterchange(roadPayload(s.roadStart, point, s.roadType, s.roadControl, s.roadStartLevel, s.roadLevel));
      this.host.set(why === null ? { roadNote: null, ...IDLE } : { roadNote: `No interchange fits here: ${why}` });
      return;
    }
    if (!preview.ok && typeof preview.interchangeWhy === "string") {
      this.host.set({ roadNote: `No interchange fits here: ${preview.interchangeWhy}` });
      return;
    }
    if (!preview.ok) {
      // A continuous road stops at a segment that cannot be built; a single road waits for another try.
      this.host.set(continuous ? { roadNote: preview.reason, ...IDLE } : { roadNote: preview.reason });
      return;
    }
    const payload = roadPayload(s.roadStart, point, s.roadType, s.roadControl, s.roadStartLevel, s.roadLevel);
    const pair = pairing(s) ? pairPayload(s.roadStart, point, s.roadType, s.roadControl, s.roadStartLevel, s.roadLevel, s.roadPairGap, s.roadPairSwap) : null;
    // With the Plan switch on the road goes to a plan, which builds nothing,
    // so the next segment of a continuous road has nothing to wait for: the
    // sim joins planned ends by position.
    const plan = this.host.plan?.planning() ?? false;
    // A continuous road's segment, or a road switched out of continuous
    // mode part way, waits for the one before it to be built.
    // A pair is never part of one: it is not drawn in continuous mode.
    const chain = pair ? 0 : s.roadChain;
    const waits = !plan && chain !== 0 && s.roadPending.some((p) => p.chain === chain && !p.plan);
    // A planned pair drafts the two roads the preview showed, placed now, not when the draft goes.
    const world = pair && plan ? this.host.world() : null;
    const placed = pair && world ? parallelPair(world.net as unknown as RoadNetwork, pair) : null;
    const pairRoads = placed?.ok ? { pairRoads: placed.pair.roads } : {};
    const pending: PendingRoad = { id: this.nextId++, preview, payload, chain, status: waits ? "queued" : "sending", ...(plan ? { plan } : {}), ...(pair ? { pair, ...pairRoads } : {}) };
    // A continuous road carries on from where this segment ends, at the node it joins if it joins one, and at its level.
    const next = continuous ? { roadStart: preview.to, roadStartLevel: s.roadLevel, roadControl: null } : IDLE;
    this.host.set({ ...next, roadNote: null, roadPending: [...s.roadPending, pending] });
    if (!waits) this.sendPending(pending);
  }

  private sendPending(pending: PendingRoad): void {
    const sink = this.host.plan;
    const answer = pending.pair ? this.sendPair(pending) : pending.plan && sink ? sink.draft([roadItem(pending.payload)]) : this.host.send(pending.payload);
    void answer.then((result) => this.answered(pending.id, result));
  }

  /**
   * A pair (M5.6-10): one `BuildRoadPair`, or with the Plan switch on its two
   * roads as two plan items, the right-hand one first, as the sim places them.
   */
  private sendPair(pending: PendingRoad): Promise<CommandResult> {
    const sink = this.host.plan;
    if (pending.plan && sink) {
      if (!pending.pairRoads) return Promise.resolve({ ok: false, reason: "The pair could not be placed" });
      return sink.draft(pending.pairRoads.map(roadItem));
    }
    if (!pending.pair) return Promise.resolve({ ok: false, reason: "No pair to build" });
    return this.host.sendPair ? this.host.sendPair(pending.pair) : Promise.resolve({ ok: false, reason: "Pairs cannot be built here" });
  }

  /**
   * The sim built the road, and the copy shows it, or refused it. Either way
   * its preview goes. A refusal shows the reason and ends a continuous road;
   * a build lets the road's next queued segment go.
   */
  private answered(id: number, result: CommandResult): void {
    const pending = this.host.get().roadPending;
    const rest = pending.filter((p) => p.id !== id);
    if (result.ok) {
      this.host.set({ roadPending: rest });
      this.sendNext();
      return;
    }
    const refused = pending.find((p) => p.id === id);
    this.stopChain(rest, refused?.chain ?? 0, result.reason);
  }

  /**
   * Shows `reason` and, for a continuous road, ends it: segments queued
   * after the refused one are dropped, and the road at the cursor goes too.
   */
  private stopChain(pending: readonly PendingRoad[], chain: number, reason: string): void {
    if (chain === 0) {
      this.host.set({ roadPending: pending, roadNote: reason });
      return;
    }
    const kept = pending.filter((p) => p.chain !== chain || p.status !== "queued");
    const drawing = this.host.get().roadChain === chain ? IDLE : {};
    this.host.set({ ...drawing, roadPending: kept, roadNote: reason });
  }

  /**
   * Sends each continuous road's next queued segment, if nothing of its
   * road is still in flight, after checking it against the roads as they
   * now are.
   */
  private sendNext(): void {
    let pending = this.host.get().roadPending;
    const world = this.host.world();
    if (!world) return;
    for (const chain of new Set(pending.map((p) => p.chain))) {
      if (chain === 0) continue;
      const mine = pending.filter((p) => p.chain === chain);
      const next = mine[0];
      if (!next || next.status !== "queued") continue;
      const { from, to, type, control, level, toLevel } = next.payload;
      pending = this.host.get().roadPending;
      // The segment before it was built, but something since, such as an
      // undo in the same step, may have taken it away again.
      const preview = nodeAt(world.net, from)
        ? previewRoad(world.net, world.terrain, from, to, type, control ?? null, level, toLevel ?? level)
        : null;
      if (!preview?.ok) {
        this.stopChain(
          pending.filter((p) => p.id !== next.id),
          chain,
          preview ? (preview.reason ?? "") : ROAD_GONE,
        );
        pending = this.host.get().roadPending;
        continue;
      }
      const sending: PendingRoad = { ...next, preview, status: "sending" };
      pending = pending.map((p) => (p.id === next.id ? sending : p));
      this.host.set({ roadPending: pending });
      this.sendPending(sending);
    }
  }
}

/** Why a continuous road stops when the segment it carries on from is gone. */
export const ROAD_GONE = "The road this one carries on from is gone";

/** Whether a live node stands exactly at `p`. */
function nodeAt(net: RoadNet, p: BuildPoint): boolean {
  for (let node = 0; node < net.nodeFlags.length; node++) {
    if (liveNode(net, node) && net.nodeX[node] === p.x && net.nodeZ[node] === p.z) return true;
  }
  return false;
}

/**
 * The control point of a curve leaving the end of a road: on the line the
 * road carries straight on along, at the cursor's distance along it, and no
 * nearer the start than `MIN_CONTROL_DISTANCE`. A curve's direction at its
 * start points at its control point, so this curve leaves without a kink.
 */
/** A snap source that catches only the midpoint of an earlier pair's free ends, shown as a node is. */
function pairEndSource(end: PairEnd): SnapSource {
  return { id: "pair-end", find: () => ({ kind: "node", x: end.x, z: end.z }) };
}

/** A road starting between an earlier pair's free ends starts from that pair: its guides measure from the way the pair runs. */
function pairSource(end: PairEnd): StartSource {
  return { kind: "node", id: end.ends[0], dirs: [{ dx: -end.dx, dz: -end.dz }] };
}

function tangentSnap(cursor: BuildPoint, end: { x: number; z: number; dx: number; dz: number }, source: Snap["source"]): Snap {
  const along = (cursor.x - end.x) * end.dx + (cursor.z - end.z) * end.dz;
  const t = Math.max(MIN_CONTROL_DISTANCE, along);
  return {
    kind: "tangent",
    x: end.x + end.dx * t,
    z: end.z + end.dz * t,
    ray: { dx: end.dx, dz: end.dz },
    lengthSnapped: false,
    source,
    angle: null,
    square: false,
    squareTo: null,
  };
}
