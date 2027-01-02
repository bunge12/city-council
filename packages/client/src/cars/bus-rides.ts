// Which buses someone on screen rides (M6-18, PRD "Pedestrians"). The sim
// says at which stop a rider boards first and at which they leave last
// (`zoneWalks`); the way between the two is worked out here on the client's
// copy of the lines, by the search the split uses (`busRidesBetween`), so a
// figure changes lines where the riders counted on them do. Kept until the
// lines, their paths, their crowds or the stops change.

import { busRidesBetween, hopIndices, linePathOf, type BusRide, type LinePathRow } from "@city-council/sim";
import type { ReadonlyDeep } from "../protocol/mirror";
import type { Side } from "./walk-path";

type SimState = Parameters<typeof busRidesBetween>[0];
type RidesState = ReadonlyDeep<Pick<SimState, "linePaths" | "lines" | "stops" | "lineCrowds">>;

/** One bus ridden, with what drawing it needs. */
export interface RideOn extends BusRide {
  /** The hop that ends at the stop it is boarded at: a bus standing at its end is the one to board. */
  before: number;
  /** The side of its road a bus stands on at each stop, from node A to B as `WalkEnd` has it. */
  boardSide: Side;
  leaveSide: Side;
}

export interface BusRides {
  /** Another number each time a way may have changed. */
  version(): number;
  /**
   * The buses from stop `board` to stop `leave`, first to last: none where no bus goes now. The search makes a change
   * before any ride, by a walk to another stop near, as a whole circle of a line back to where it set out. That circle
   * is left out, so the first may be boarded at another stop than `board`.
   */
  between(board: number, leave: number): readonly RideOn[];
  /** The first hop of `line` from `hop` on that ends at stop `stop`, or -1 where the line no longer calls there. */
  hopTo(line: number, hop: number, stop: number): number;
  /** The side of its road a bus of `line` stands on at the end of hop `hop`. */
  sideAt(line: number, hop: number): Side;
}

/** The side of its road a bus is on at the end of hop `hop`: on the right, the way it came. */
function sideAfter(row: LinePathRow, hop: number): Side {
  const path = row.hops[hop]?.path ?? [];
  return ((path[path.length - 1] ?? 0) & 1) === 0 ? 1 : -1;
}

export function createBusRides(state: () => RidesState | null): BusRides {
  let seen: readonly unknown[] = [];
  let count = 0;
  /** Undefined until asked for since the last change. */
  let find: ReturnType<typeof busRidesBetween> | undefined;
  const known = new Map<string, readonly RideOn[]>();
  const rows = new Map<number, LinePathRow | null>();

  const look = (): SimState | null => {
    const s = state();
    const now = [s?.linePaths, s?.lines, s?.stops, s?.lineCrowds];
    if (now.some((v, i) => v !== seen[i])) {
      seen = now;
      count++;
      find = undefined;
      known.clear();
      rows.clear();
    }
    return s as SimState | null;
  };
  const rowOf = (s: SimState, line: number): LinePathRow | null => {
    let row = rows.get(line);
    if (row === undefined) rows.set(line, (row = linePathOf(s, line)));
    return row;
  };

  return {
    version() {
      look();
      return count;
    },
    between(board, leave) {
      const s = look();
      if (!s) return [];
      const key = `${board}|${leave}`;
      let way = known.get(key);
      if (way) return way;
      if (find === undefined) find = busRidesBetween(s);
      const rides = (find?.(board, leave) ?? []).filter((ride) => ride.board !== ride.leave);
      const out: RideOn[] = [];
      for (const ride of rides) {
        const row = rowOf(s, ride.line);
        if (!row || row.hops.length === 0) break;
        const before = (ride.first + row.hops.length - 1) % row.hops.length;
        out.push({ ...ride, before, boardSide: sideAfter(row, before), leaveSide: sideAfter(row, ride.last) });
      }
      // A line changed since its landing runs no bus to ride.
      way = out.length === rides.length ? out : [];
      known.set(key, way);
      return way;
    },
    hopTo(line, hop, stop) {
      const s = look();
      const row = s ? rowOf(s, line) : null;
      if (!row) return -1;
      const hops = hopIndices(row.stops.length, row.served, row.loop);
      for (let k = 0; k < hops.length; k++) {
        const h = (hop + k) % hops.length;
        if (row.stops[hops[h]?.[1] ?? -1] === stop) return h;
      }
      return -1;
    },
    sideAt(line, hop) {
      const s = look();
      const row = s ? rowOf(s, line) : null;
      return row ? sideAfter(row, hop) : 1;
    },
  };
}

/** The legs of a rider's trip: the walk to the first stop, each ride, a walk between two stops or across the road to change, and the walk from the last. */
export function legsOf(rides: readonly RideOn[]): number {
  let legs = rides.length + 2;
  rides.forEach((ride, k) => {
    const next = rides[k + 1];
    if (next && walksToChange(ride, next)) legs++;
  });
  return legs;
}

/** Whether changing from `ride` to `next` is a walk of its own, and not a wait where the last bus left them. */
export function walksToChange(ride: RideOn, next: RideOn): boolean {
  return ride.leave !== next.board || ride.leaveSide !== next.boardSide;
}
