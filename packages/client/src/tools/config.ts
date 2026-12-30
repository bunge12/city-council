// Settings for the drawing tools: how near the cursor must be for each snap
// to catch, and the steps the guides snap to. Feel, not game balance, so it
// lives in the client rather than under packages/sim/balance. The zoning
// cell size and depth are the exception: they are sim balance
// (`balance/zoning.json`), and the steps here are read from them.
//
// Distances in pixels are CSS pixels on screen, turned into metres at the
// cursor each frame, so a snap feels the same in every zoom band.

import { ZONING_BALANCE } from "@city-council/sim";

/** The route tool in the debug panel (issue M1-15). */
export const ROUTE_TOOL = {
  /** A clicked point joins the nearest road no further than this, in metres. */
  attachRadius: 300,
  /** The highlight's width as a share of the road's, so the road shows at its edges. */
  widthScale: 1.25,
} as const;

/** The block overlay in the debug panel (issue M1-18). */
export const BLOCK_OVERLAY = {
  /** The outline's width as a share of the road's, so it reads as a line down the middle. */
  widthScale: 0.35,
  /** Points each curve is followed through when placing a block's label. */
  labelCurveSteps: 8,
} as const;

/** The grid tool (issue M1-21). */
export const GRID_TOOL = {
  /**
   * Block depth to start with, cells between road edges: two zoning strips
   * of `SNAP.zoneDepthCells` back to back, so every lot faces a street.
   */
  defaultDepthCells: 2 * ZONING_BALANCE.zoneDepthCells,
  /** Block width to start with, cells between road edges along the first side. */
  defaultWidthCells: 24,
  /** The block size fields take whole cells in this range. The sim refuses blocks under 10 m. */
  minBlockCells: 2,
  maxBlockCells: 100,
  /**
   * Metres around the rectangle within which a building that comes or goes
   * makes the preview count the buildings in the way again (issue M2-15):
   * more than the diagonal of the largest through-lot, 12 by 12 cells of
   * 8 m, so a lot crossing the rectangle has a corner inside this reach.
   */
  clearsReachMetres: 140,
} as const;

export const SNAP = {
  /** An existing node catches the cursor this near. */
  nodePx: 16,
  /** A point on an existing segment catches the cursor this near. */
  segmentPx: 12,
  /** The point where the road would meet a segment at a right angle catches the cursor this near. */
  perpendicularPx: 14,
  /** The strong angle steps: straight on, 45 and 90 degrees. They catch from further away and win when close. */
  strongAngleStep: 45,
  strongAnglePx: 14,
  /** The lighter angle steps. */
  lightAngleStep: 15,
  lightAnglePx: 6,
  /**
   * Length snap step, metres. One zoning cell, so a road's frontage holds
   * a whole number of cells. From `zoning.json`.
   */
  cellSize: ZONING_BALANCE.cellSize,
  /**
   * How deep zoning reaches from a road's edge, in cells. The parallel
   * offsets are strips of this depth, so they follow it. From `zoning.json`.
   */
  zoneDepthCells: ZONING_BALANCE.zoneDepthCells,
} as const;

/** Guide lines from nearby nodes (issue M1-19). */
export const GUIDE_LINES = {
  /** Nodes this near the cursor, in metres, give guide lines: a little over two blocks of twelve cells. */
  searchMetres: 260,
  /**
   * The search starts at these shares of `searchMetres` and grows until it
   * finds `enoughNodes` nodes, so a dense network costs no more than a sparse one.
   */
  searchSteps: [0.125, 0.25, 0.5, 1],
  enoughNodes: 40,
  /** At most this many lines are tried, nearest the cursor first. */
  maxLines: 4,
  /** A guide line catches the cursor this near. */
  linePx: 10,
  /** Where two guides cross, the crossing catches the cursor this near. */
  crossingPx: 14,
} as const;

/** Parallel offset beside an existing straight road (issue M1-19). */
export const PARALLEL = {
  /**
   * The gaps offered between the two roads' edges, in zoning strips of
   * `SNAP.zoneDepthCells`, main first. Two strips back to back is the main
   * one; one strip is the lighter one.
   */
  strips: [2, 1],
  /** The main offset catches the cursor this near... */
  mainPx: 14,
  /** ...and the lighter ones this near. The main one wins when both reach. */
  lightPx: 8,
  /** The cursor counts as beside a road this far past either end of it, metres. */
  pastEndMetres: 48,
} as const;

/**
 * Snapping to zoning cells (issue M2-08). Only zoned, open cells catch: an
 * unzoned cell is not drawn outside the zone tool, and the parallel offset
 * already lines a road up behind an unzoned strip.
 */
export const CELL_SNAP = {
  /** A corner of the zoned area, or where a cell line meets it or the road, catches the cursor this near... */
  cornerPx: 12,
  /** ...but never further than this many metres, so most of a cell stays free when zoomed out. */
  cornerMaxMetres: 3,
  /** The back or end of a zoned area, or a cell line across it, catches the cursor this near... */
  edgePx: 10,
  /** ...but never further than this many metres: a quarter of a cell. */
  edgeMaxMetres: 2,
  /**
   * A road drawn along the outside of a zoned area keeps this many metres
   * between its edge and the cells, so rounding to the sim's build grid
   * cannot push its surface onto them. Over twice the grid's diagonal.
   */
  clearance: 0.25,
  /** Zoomed out past this, metres a pixel, a cell is a few pixels across and the source is off. */
  maxMetresPerPixel: 1,
} as const;

/**
 * The gaps the road tool's Pair switch steps through (M5.6-10), between the
 * two roads' facing edges: a 2 m and a 6 m median, then the offset guide's
 * 6 and 12 cells. The sim's `pairMinGap` is the floor.
 */
export const PAIR_GAPS: readonly { id: string; label: string; metres: number }[] = [
  { id: "median2", label: "2 m median", metres: 2 },
  { id: "median6", label: "6 m median", metres: 6 },
  { id: "cells6", label: "6 cells", metres: 6 * ZONING_BALANCE.cellSize },
  { id: "cells12", label: "12 cells", metres: 12 * ZONING_BALANCE.cellSize },
];

/** The edge-to-edge gaps the parallel offset snaps to, in cells, main first. */
export const PARALLEL_GAP_CELLS: readonly number[] = PARALLEL.strips.map((n) => n * SNAP.zoneDepthCells);

/** The guides the road tool offers, in toolbar order. */
export const GUIDES = [
  { id: "angle", label: "Angle", title: "Snap to 90, 45 and 15 degree steps from the road you start on" },
  { id: "length", label: "Length", title: `Snap the length to whole ${SNAP.cellSize} m cells` },
  { id: "grid", label: "Grid", title: "Snap to the 16 m terrain grid" },
  { id: "lines", label: "Lines", title: "Snap to lines running square and in line from nearby road ends and junctions" },
  { id: "offset", label: "Offset", title: `Snap beside a road at ${PARALLEL_GAP_CELLS.join(" or ")} cells, edge to edge` },
  { id: "cells", label: "Cells", title: "Snap to the corners and edges of zoned cells, keeping a road off the cells it runs beside" },
] as const;

export type GuideId = (typeof GUIDES)[number]["id"];

/** Which guides are on. */
export type GuideToggles = Record<GuideId, boolean>;

/** Everything on but the terrain grid. */
export const DEFAULT_GUIDES: GuideToggles = { angle: true, length: true, grid: false, lines: true, offset: true, cells: true };

/** How the key that, held, suspends every guide for a free-hand segment is written. The camera controls track it. */
export const FREE_HAND_KEY_LABEL = "Alt";

/** Picking a segment for the bulldoze and upgrade tools (issue M1-13). */
export const PICK = {
  /** A segment is picked when the pointer is this near its drawn edge, CSS pixels. */
  segmentPx: 10,
  /** A drag is sampled this often along the pointer's path, CSS pixels, so a fast drag skips no segment. */
  dragStepPx: 4,
  /** Points looked at along a segment when measuring its distance on screen: one every this many metres... */
  sampleStep: 4,
  /** ...and never fewer or more than these. */
  minSamples: 8,
  maxSamples: 160,
} as const;

/** Bulldozing and upgrading part of a road (issue 86). */
export const EDIT_SECTION = {
  /**
   * Metres of road the pointer marks, centred on it. A drag along a road
   * takes everything it passes over, so this only needs to be short. The
   * sim moves an end within its minimum road length of a junction or a dead
   * end onto it, so a short segment is taken whole.
   */
  metres: 20,
  /** Points a curve is followed through to measure along it. */
  curveSteps: 64,
} as const;

/** The interchange tool (M5.6-13). */
export const INTERCHANGE_TOOL = {
  /** How near a handle, in CSS pixels, a press grabs it rather than moving the camera: a little wider than the ring drawn. */
  handlePx: 18,
} as const;

/** The road signs tool (M5.7-20, M6-25). */
export const JUNCTION_TOOL = {
  /** The pointer picks the nearest junction no further than this, in metres: about across the largest one. */
  reachMetres: 30,
  /** How far along each road from the junction the main road is marked, in metres. */
  mainMetres: 45,
  /** How wide that mark is, in metres: a ribbon down the middle, so the road, its cars and the signs show beside it. */
  mainWidth: 4,
  /** The card beside a clicked junction, CSS pixels: its size with a main road, its largest, how far from the junction it stands, and what it keeps clear of the page's edge and of the dock below with the road tray open on it. */
  card: { width: 250, height: 260, gap: 70, margin: 12, dock: 280 },
};
