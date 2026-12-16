// The road types of the city this page shows, built-in and custom (#817),
// for readouts that hold only a type number: the plan labels, the land value
// and traffic readouts. The mirror notes them whenever its copy's table
// changes. A page shows one city, so one list serves every readout.

import { ROAD_TYPES, roadTypesOf, type RoadType, type RoadTypeTable } from "@city-council/sim";

let shown: readonly (RoadType | undefined)[] = ROAD_TYPES;

/** Notes the road type table of the city being shown. */
export function noteShownRoadTypes(types: RoadTypeTable): void {
  shown = roadTypesOf({ types });
}

/** Type number `index` of the city being shown, or undefined if it has none. */
export function shownRoadType(index: number): RoadType | undefined {
  return shown[index];
}
