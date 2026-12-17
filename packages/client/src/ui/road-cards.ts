// The road tray's cards (#669): the road types grouped by size under tabs,
// after Cities: Skylines' road menu, so the tray stays narrow as types are
// added, and what each card says about its type. Display only.

import { ROAD_TYPES, type RoadType } from "@city-council/sim";
import { TOOL_ROAD_TYPES, type ToolRoadType } from "../tools/road-tool";

export const ROAD_SIZES = ["small", "medium", "large", "ring"] as const;
export type RoadSize = (typeof ROAD_SIZES)[number];

export const SIZE_LABELS: Record<RoadSize, string> = { small: "Small", medium: "Medium", large: "Large", ring: "Ring" };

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

export function sizeOf(type: ToolRoadType): RoadSize {
  return SIZE_OF[type];
}

/** The types under tab `size`, in the tool's order. */
export function typesOf(size: RoadSize): ToolRoadType[] {
  return TOOL_ROAD_TYPES.filter((t) => SIZE_OF[t] === size);
}

function roadType(id: string): RoadType | undefined {
  return ROAD_TYPES.find((t) => t.id === id);
}

/** "2 lanes · 50 km/h", or "1 lane one way · 60 km/h". */
export function roadSpec(id: string): string {
  const t = roadType(id);
  if (!t) return "";
  const lanes = `${t.lanes} ${t.lanes === 1 ? "lane" : "lanes"}${t.oneWay ? " one way" : ""}`;
  return `${lanes} · ${t.speedKmh} km/h`;
}

/** "$1,400/m", in whole dollars a metre. */
export function roadPrice(id: string): string {
  const t = roadType(id);
  if (!t) return "";
  return `$${Math.round(t.buildCostPerMetre).toLocaleString("en-US")}/m`;
}

/** The road's width in metres, kerb to kerb, for its picture. */
export function roadWidth(id: string): number {
  return roadType(id)?.width ?? 8;
}
