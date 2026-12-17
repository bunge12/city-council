// The road tray's cards (#669): the road types grouped by size under tabs,
// after Cities: Skylines' road menu, so the tray stays narrow as types are
// added, and what each card says about its type. Display only.

import { ROAD_TYPES, ROAD_WIDTH_CLASSES, type LaneDirection, type RoadType } from "@city-council/sim";
import { TOOL_ROAD_TYPES, type ToolRoadType } from "../tools/road-tool";
import { sectionOfRow, type SectionPiece } from "./road-builder";

export const ROAD_SIZES = ["small", "medium", "large", "ring", "custom"] as const;
export type RoadSize = (typeof ROAD_SIZES)[number];

export const SIZE_LABELS: Record<RoadSize, string> = { small: "Small", medium: "Medium", large: "Large", ring: "Ring", custom: "Custom" };

/** The tab each type sits under: the narrow roads, then the avenues, then the highways and the ramp, then the roundabout rings. The large avenue sits with the avenue so no tab holds more than three cards and the tray keeps its height (M5.6-04). */
const SIZE_OF: Record<ToolRoadType, RoadSize> = {
  street: "small",
  oneWay: "small",
  oneWay3: "small",
  avenue: "medium",
  largeAvenue: "medium",
  highway: "large",
  highwayOneWay: "large",
  highwayRamp: "large",
  // A roundabout's three rings under a tab of their own, the small one being full (M5.6-11).
  roundabout1: "ring",
  roundabout2: "ring",
  roundabout3: "ring",
};

/** The tab type `id` sits under. The city's own types sit under Custom, after the built-in ones, until the build bar groups types by class (M5.6-07). */
export function sizeOf(id: string): RoadSize {
  return SIZE_OF[id as ToolRoadType] ?? "custom";
}

/** The types under tab `size`, in the tool's order; under Custom, the city's own types `custom` in the order they were made. */
export function typesOf(size: RoadSize, custom: readonly RoadType[] = []): string[] {
  if (size === "custom") return custom.map((t) => t.id);
  return TOOL_ROAD_TYPES.filter((t) => SIZE_OF[t] === size);
}

/** The tabs the tray shows: Custom only once the city has a type of its own. */
export function sizesShown(custom: readonly RoadType[]): RoadSize[] {
  return ROAD_SIZES.filter((size) => size !== "custom" || custom.length > 0);
}

/** "2 lanes · 50 km/h", or "1 lane one way · 60 km/h". A two-way road with a different count each way says both: "3 lanes, 2 + 1 · 50 km/h". */
export function roadSpec(type: RoadType | undefined): string {
  if (!type) return "";
  const split = !type.oneWay && type.lanesForward !== type.lanesBackward ? `, ${type.lanesForward} + ${type.lanesBackward}` : "";
  const lanes = `${type.lanes} ${type.lanes === 1 ? "lane" : "lanes"}${type.oneWay ? " one way" : split}`;
  return `${lanes} · ${type.speedKmh} km/h`;
}

/** "$1,400/m", in whole dollars a metre. */
export function roadPrice(type: RoadType | undefined): string {
  if (!type) return "";
  return `$${Math.round(type.buildCostPerMetre).toLocaleString("en-US")}/m`;
}

/** A built-in type by id, for the cards and tests that name one. */
export function builtInType(id: string): RoadType | undefined {
  return ROAD_TYPES.find((t) => t.id === id);
}

/** One slot of a card's picture, across the road in metres from the picture's left edge. */
export interface PictureStripe {
  x: number;
  width: number;
  kind: NonNullable<SectionPiece["kind"]>;
  /** A lane's way, looking along the road as drawn. Null for anything else. */
  direction: LaneDirection | null;
}

/** A card's picture of a type: its slots in order, to scale, centred in a frame as wide as the widest class. */
export interface RoadPictureShape {
  /** The frame's width, metres: the widest class, so a narrower type draws narrower. */
  frame: number;
  /** The type's own width, kerb to kerb. */
  width: number;
  stripes: PictureStripe[];
  /** Painted lines between two lanes side by side, at metres from the left edge: a dashed lane line between lanes going the same way, a centre line between lanes going opposite ways. */
  lines: { x: number; kind: "lane" | "centre" }[];
}

const HALF_SLOT = ROAD_WIDTH_CLASSES.slotWidth / 2;
const FRAME = Math.max(...ROAD_WIDTH_CLASSES.classes.map((c) => c.slots)) * ROAD_WIDTH_CLASSES.slotWidth;

/**
 * The picture on a type's card, drawn from its row as the renderer reads
 * it (M5.6-07), so two types that differ by one slot look different in the
 * picker without opening the builder.
 */
export function roadPicture(type: Pick<RoadType, "class" | "slots">): RoadPictureShape {
  const pieces = sectionOfRow(type.class, type.slots);
  const halves = pieces.reduce((m, p) => Math.max(m, p.at + p.span), 0);
  const width = halves * HALF_SLOT;
  const left = (FRAME - width) / 2;
  const stripes = pieces.flatMap((p): PictureStripe[] => (p.kind === null ? [] : [{ x: left + p.at * HALF_SLOT, width: p.span * HALF_SLOT, kind: p.kind, direction: p.direction }]));
  const lines: RoadPictureShape["lines"] = [];
  stripes.forEach((a, i) => {
    const b = stripes[i + 1];
    if (!b || a.direction === null || b.direction === null) return;
    lines.push({ x: b.x, kind: a.direction === b.direction ? "lane" : "centre" });
  });
  return { frame: FRAME, width, stripes, lines };
}
