// What a land value is read from beyond the cell's own road, water and the
// centre: derived data the building index keeps (buildings/where.ts).

/** The grids a land value reads, each current with state when handed out. */
export interface LandGrids {
  /** Pollution from industry by square (pollution.ts, M3-13). */
  pollution: Int32Array;
  /** Road noise by square, on the same squares (road-noise.ts, M5-17). */
  noise: Int32Array;
  /** By segment id: the points a cell fronting it loses to congestion (road-noise.ts, M5-17). */
  congestion: Uint8Array;
  /** Points of the nearest served bus stop by square, on the same squares (bus-stops.ts, M6-13). */
  busStop: Uint8Array;
}
