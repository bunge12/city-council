// Hand-built towns for the daily balance (#948) and the freight it sends
// (#949): zones along a row of the traffic grid, each joined to the roads at
// one node at its middle: the main road, which an outside connection is on,
// or an island road that reaches none. Each building has as many pops of
// one person working there as it has people working, and the balance reads
// its drives as straight lines at street speed, as a copy with no travel
// table does.

import { BUILDING_TYPES } from "../src/buildings/balance";
import { BUILDING_ALIVE } from "../src/buildings/buildings";
import { NO_HOME, POP_ALIVE } from "../src/pops/pops";
import { NETWORK_ROAD, NODE_ALIVE, SEG_ALIVE } from "../src/roads/network";
import { roadTypeIndex } from "../src/roads/balance";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { ECONOMY } from "../src/economy/balance";
import type { TripsInput } from "../src/traffic/trips";
import { TRAVEL_ZONES } from "../src/travel-times";
import { TRAFFIC_ZONES, TRAFFIC_ZONES_PER_SIDE, TRAFFIC_ZONE_SIZE, type TrafficZones } from "../src/traffic/zones";

export const RATES = TRAFFIC_BALANCE.chain.perJob.values;
export const PLANT = BUILDING_TYPES.findIndex((t) => t.makes === "materials");
export const FACTORY = BUILDING_TYPES.findIndex((t) => t.makes === "goods");
export const SHOP = BUILDING_TYPES.findIndex((t) => t.zone === "commercial");
/** A mixed building at density 3, whose jobs are half shop and half office. */
export const TOWER = BUILDING_TYPES.findIndex((t) => t.zone === "mixed" && t.density === 3);
const STREET = roadTypeIndex("street");
/** The row of the grid the zones are on, in the middle of the map. */
export const ROW = TRAFFIC_ZONES_PER_SIDE / 2;

/** A zone of the town: its column on the row, the people working at its plant, factory and shop, and whether it is on the island road. */
export interface Place {
  col: number;
  plant?: number;
  factory?: number;
  shop?: number;
  tower?: number;
  island?: boolean;
}

export const zoneAt = (col: number): number => ROW * TRAFFIC_ZONES_PER_SIDE + col;

/** The assignment job's copy of a town of `places`, and its traffic zones. With `outside` false the main road reaches no connection either. */
export function town(places: readonly Place[], outside = true, travelSeconds?: number): { input: TripsInput; zones: TrafficZones } {
  const nodeX: number[] = [];
  const nodeZ: number[] = [];
  const segA: number[] = [];
  const segB: number[] = [];
  const node = (x: number, z: number): number => {
    nodeX.push(x);
    nodeZ.push(z);
    return nodeX.length - 1;
  };
  const centre = (col: number): number => (col + 0.5) * TRAFFIC_ZONE_SIZE;
  const middle = centre(ROW);
  // The outside connection, on the main road, west of every zone.
  const connection = node(1, middle);
  const last: Record<"main" | "island", number> = { main: connection, island: -1 };
  const joinOf = new Map<number, number>();
  for (const place of [...places].sort((a, b) => a.col - b.col)) {
    const n = node(centre(place.col), middle);
    joinOf.set(place.col, n);
    const road = place.island ? "island" : "main";
    if (last[road] >= 0) {
      segA.push(last[road]);
      segB.push(n);
    }
    last[road] = n;
  }
  const segs = segA.length;

  const buildingType: number[] = [];
  const buildingZone: number[] = [];
  const popWork: number[] = [];
  for (const place of places) {
    for (const [type, people] of [
      [PLANT, place.plant ?? 0],
      [FACTORY, place.factory ?? 0],
      [SHOP, place.shop ?? 0],
      [TOWER, place.tower ?? 0],
    ] as const) {
      if (people === 0) continue;
      const id = buildingType.length;
      buildingType.push(type);
      buildingZone.push(zoneAt(place.col));
      for (let k = 0; k < people; k++) popWork.push(id);
    }
  }
  const buildings = buildingType.length;
  const pops = popWork.length;

  const first = new Int32Array(TRAFFIC_ZONES + 1);
  const joinNode: number[] = [];
  const centreX = new Float64Array(TRAFFIC_ZONES);
  const centreZ = new Float64Array(TRAFFIC_ZONES);
  const perZone = new Int32Array(TRAFFIC_ZONES);
  for (const z of buildingZone) perZone[z] = (perZone[z] ?? 0) + 1;
  for (let z = 0; z < TRAFFIC_ZONES; z++) {
    const col = z - ROW * TRAFFIC_ZONES_PER_SIDE;
    const n = z >= ROW * TRAFFIC_ZONES_PER_SIDE && z < (ROW + 1) * TRAFFIC_ZONES_PER_SIDE ? joinOf.get(col) : undefined;
    if (n !== undefined) {
      joinNode.push(n);
      centreX[z] = centre(col);
      centreZ[z] = middle;
    }
    first[z + 1] = joinNode.length;
  }
  const zones: TrafficZones = {
    buildingZone: Int32Array.from(buildingZone),
    buildings: perZone,
    centreX,
    centreZ,
    outside: new Uint8Array(TRAFFIC_ZONES),
    first,
    node: Int32Array.from(joinNode),
    weight: new Int32Array(joinNode.length).fill(1),
    startSeconds: new Float64Array(joinNode.length),
  };
  const nodes = nodeX.length;
  const input: TripsInput = {
    nodeX: Float64Array.from(nodeX),
    nodeZ: Float64Array.from(nodeZ),
    nodeFlags: new Int32Array(nodes).fill(NODE_ALIVE),
    segA: Int32Array.from(segA),
    segB: Int32Array.from(segB),
    segType: new Uint8Array(segs).fill(STREET),
    segNetwork: new Uint8Array(segs).fill(NETWORK_ROAD),
    segLevelA: new Uint8Array(segs),
    segLevelB: new Uint8Array(segs),
    segFlags: new Uint8Array(segs).fill(SEG_ALIVE),
    typeClass: new Uint8Array(0),
    typeSlots: new Uint8Array(0),
    typeNumber: new Int32Array(0),
    lotPlaced: new Uint8Array(buildings).fill(1),
    lotX: new Float64Array(buildings),
    lotZ: new Float64Array(buildings),
    lotFirstSeg: new Int32Array(buildings),
    buildingFlags: new Uint8Array(buildings).fill(BUILDING_ALIVE),
    buildingType: Uint16Array.from(buildingType),
    popFlags: new Uint8Array(pops).fill(POP_ALIVE),
    popHome: new Int32Array(pops).fill(NO_HOME),
    popWork: Int32Array.from(popWork),
    popSize: new Uint8Array(pops).fill(1),
    popChildren: new Uint8Array(pops),
    popWealth: new Uint8Array(pops),
    connections: outside ? Int32Array.of(connection) : new Int32Array(0),
    // With `travelSeconds`, a travel table that puts every pair of 500 m zones that far apart.
    travelTable: travelSeconds === undefined ? new Uint16Array(0) : new Uint16Array(TRAVEL_ZONES * TRAVEL_ZONES).fill(travelSeconds),
    travelSources: travelSeconds === undefined ? new Int32Array(0) : new Int32Array(TRAVEL_ZONES).fill(connection),
    fare: Float64Array.of(ECONOMY.transit.fareCents),
  };
  return { input, zones };
}

