// Where the bus stops are drawn, for the people walking to and past them
// (M6-15): each stop's place along its road and the stretch of sidewalk its
// shelter takes, with the stops of each road listed again when they change.

import { isStop, type StopState } from "@city-council/sim";
import { BUS_STOPS } from "../render/config";
import type { StopPlace } from "../render/bus-stops";
import type { StationSite } from "./station-bays";
import type { StopSpot, WalkersHost, WalkersState } from "./walkers";

const EMPTY: readonly StopSpot[] = [];

/** `placeOf` is where the renderer draws a stop, and `stationOf` the bus station a stop belongs to, whose people come and go by its hall's door (M6-24). */
export function createStopSpots(state: () => Pick<WalkersState, "stops"> | null, placeOf: (id: number) => StopPlace | null, stationOf: (id: number) => StationSite | null = () => null): Pick<WalkersHost, "stop" | "stopsOn"> {
  let seen: unknown = null;
  const bySeg = new Map<number, number[]>();

  /** The stations' spots, each worked out once while the stops stay as they are: every rider's walk asks for one. */
  const stations = new Map<number, StopSpot>();
  let stationsOf: unknown = null;

  const stop = (id: number): StopSpot | null => {
    const stops = state()?.stops;
    if (stops !== stationsOf) {
      stationsOf = stops;
      stations.clear();
    }
    const known = stations.get(id);
    if (known) return known;
    const station = (stops?.building[id] ?? -1) >= 0 ? stationOf(id) : null;
    if (station) {
      const spot: StopSpot = { seg: station.seg, along: station.doorAlong, stands: [], side: station.side, door: station.door };
      stations.set(id, spot);
      return spot;
    }
    const place = placeOf(id);
    if (!place) return null;
    const half = BUS_STOPS.shelter.long / 2 + 0.3;
    return { seg: place.seg, along: place.t, stands: [{ side: 1, from: place.t - half, to: place.t + half }] };
  };
  return {
    stop,
    stopsOn(seg) {
      const stops = state()?.stops as StopState | undefined;
      if (!stops) return EMPTY;
      if (stops !== seen) {
        seen = stops;
        bySeg.clear();
        for (let id = 0; id < stops.flags.length; id++) {
          if (!isStop(stops, id)) continue;
          const on = stops.seg[id] ?? -1;
          bySeg.set(on, [...(bySeg.get(on) ?? []), id]);
        }
      }
      return bySeg.get(seg)?.flatMap((id) => stop(id) ?? []) ?? EMPTY;
    },
  };
}
