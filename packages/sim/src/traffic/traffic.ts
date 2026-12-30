// The traffic on the roads, as state (M5-13, PRD "Assignment"): for each
// road segment, period and direction (M5-29, #568), the blended volume, the
// freight part of it, the congested time, and the time the last pass routed
// on, and for each segment the tick it last changed.
//
// A direction is the way a car drives the segment: `FORWARD`, from node A to
// node B, or `BACKWARD`. Each has its own lanes, half a two-way road's, and
// so its own capacity and time, and a full inbound side reads full while the
// outbound side stays clear. A one-way has one direction, A to B: its other
// direction carries nothing and keeps its free-flow time. The figures of a
// segment, period and direction are at `trafficIndex(seg, period, dir)`.
//
// The assignment job (assign.ts) writes the four per-period arrays on its
// land tick and nothing else writes them, so between two landings they
// stay as the last one left them. A road changes in the meantime: a
// segment is built, split, restyled, removed or put back by an undo, and an
// id freed by one road can be handed to another. Each segment therefore has
// a stamp, the tick of the last command that touched it, and a segment's
// figures hold only while its stamp is older than `from`, the start tick of
// the job whose output they are. A segment stamped since reads as an empty
// road at its free-flow time (`trafficVolume`, `trafficTime`), whatever
// the arrays hold for its id, until the first job that starts after its
// stamp lands. Since #478 a job routes one period and carries the other
// three through as it read them, so such a segment stays empty at free-flow
// time in each period until the first job that routes that period after
// its stamp lands: up to four game days. So a stale volume never lands on a different road, and
// nothing has to be written into the per-period arrays between landings
// (M5.md, "Roads that change while a job runs").
//
// The stamps are set around each command the step applies, from the
// segments the network reports touched while it ran (`startTrafficWatch`,
// `endTrafficWatch`), as the travel times watch them. A command that was
// dropped stamps nothing, so a replay, which never sees it, gives the same
// stamps. A check that builds and takes back outside a command, as a plan's
// preview does, stamps nothing either.
//
// Each period also has an age (M5.7-10): the passes of it blended since a
// command last changed a road. The job blends its pass at `blendShareOf`
// the age as it was on its start tick, a half at first and less as the
// figures age, so near-equal routes stop taking turns. The stamps' watch
// starts every age again with the tick of the change, `blendFrom`, and a
// landing whose job started at or before it leaves them at zero.
//
// Everything here is plain typed arrays (CLAUDE.md rule 7). The stamps are
// replaced, never changed in place. A landing writes the figures into the
// arrays it finds where they still fit (assign.ts), and always into a new
// object with the job's start as `from`, so a host tells a landing by
// `from`. Nothing outside the sim holds the arrays: a delta, a snapshot and
// a save each copy them.

import { NETWORK_ROAD, isSegment, observeNetwork, segmentIdLimit, type RoadNetwork } from "../roads/network";
import { ROAD_TYPES } from "../roads/balance";
import { roadTypeOf } from "../roads/types";
import { freeFlowTime } from "../roads/routing";
import type { SimState } from "../state";
import type { JobsState } from "../jobs/jobs";
import { PERIODS, TRAFFIC_BALANCE } from "./balance";
import { TRAFFIC_ZONES } from "./zones";
import { TRADE_FIGURES, wholeFigures } from "./trade-figures";
import { MODES } from "./mode-list";
import { DerivedCache } from "../derived-cache";

/**
 * Passes whose routes state keeps the times of (#1001): the last, the one
 * before and the one before that. Two near-equal routes take turns carrying
 * a whole pass, so the last pass alone can put nobody on a road the blend
 * keeps busy; three passes catch a turn of two or three days.
 */
export const ROUTED_PASSES = 3;

/** Periods a segment has figures for. */
export const TRAFFIC_PERIODS = PERIODS.length;

/** Directions a segment has figures for in each period (#568): `FORWARD`, A to B, and `BACKWARD`, B to A. */
export const TRAFFIC_DIRECTIONS = 2;
export const FORWARD = 0;
export const BACKWARD = 1;

/** Figures a segment has in the per-period arrays: one for each period and direction. */
export const TRAFFIC_FIGURES = TRAFFIC_PERIODS * TRAFFIC_DIRECTIONS;
/**
 * Hundredths of a second in a second: the step the delay spilled back is
 * kept in (`TrafficState.spill`, M5.7-12). Hundredths, not thousandths, so
 * the most a way may gain fits 16 bits: a 64-bit array pushed the scale
 * cities' saves past their memory bounds, as junction factors did.
 */
export const SPILL_STEPS = 100;
/** The most steps a 16-bit spill figure holds. */
export const SPILL_MOST_STEPS = 0xffff;

/**
 * Segment ids the per-period arrays make room for at a time (#592). A
 * landing sizes them to the segment id limit rounded up to a multiple of
 * this (`trafficSlots`), so they are made again only when the limit passes
 * one, not each time a command adds a segment id. Sized to the limit
 * itself, the 200,000 city's soak made four new arrays of about 2 MB each
 * on three morning landings in ten, and sent them whole to the client: a
 * share of the garbage whose full collections landed in idle steps. The
 * ids past the limit hold no figures.
 */
export const TRAFFIC_ROOM = 1024;

/** The segment ids the per-period arrays hold figures for on roads of `segs` segment ids: `segs` rounded up to a multiple of `TRAFFIC_ROOM`. */
export function trafficSlots(segs: number): number {
  return Math.ceil(segs / TRAFFIC_ROOM) * TRAFFIC_ROOM;
}

/** Where segment `seg`'s figure in period `period` and direction `dir` is in the per-period arrays. */
export function trafficIndex(seg: number, period: number, dir: number): number {
  return (seg * TRAFFIC_PERIODS + period) * TRAFFIC_DIRECTIONS + dir;
}

/** The morning peak's period id: the times the travel table and a pop's commute read (#479). */
export const MORNING_PEAK = PERIODS.indexOf("morningPeak");

/**
 * Lanes a road of type `type` has in direction `dir` (#568): its lane
 * slots that run that way (M5.6-02), so all of a one-way's from A to B and
 * none back.
 */
export function directionLanes(type: Readonly<{ lanesForward: number; lanesBackward: number }>, dir: number): number {
  return dir === FORWARD ? type.lanesForward : type.lanesBackward;
}

/** The traffic part of state. */
export interface TrafficState {
  /**
   * By segment id: the tick of the last command that added, split,
   * restyled, removed or put back the segment, 0 for one no command has
   * touched since version 44. An id past its end reads 0. A command grows it
   * to the segment id limit, and it never shrinks.
   */
  stamp: Float64Array;
  /** The start tick of the assignment job whose output the arrays below hold, or -1 before any landed. */
  from: number;
  /**
   * By period: the start tick of the last landed job that routed it, -1 for
   * one none has (#569). The periods `from`'s job routed hold `from`, as its
   * output named them, so a schedule changed since does not change what the
   * city says landed.
   */
  periodFrom: Float64Array;
  /**
   * By period (M5.7-10): the passes of it blended since the blend last
   * started again, its age. The next job blends its pass of the period at
   * `blendShareOf` this age. A landing adds one for each period it routed,
   * unless a road changed since its job started.
   */
  blendAge: Float64Array;
  /**
   * The tick of the last command that changed a road, which started every
   * period's age again (M5.7-10): -1 for none since version 56.
   */
  blendFrom: number;
  /**
   * By segment, period and direction (`trafficIndex`): cars' worth in the
   * period, the pass blended into the volumes before it. A truck counts as
   * `CARS_PER_TRUCK` cars (M5.7-08), so this is what fills a road: the BPR
   * curve, the overlay, road noise and land value's congestion read it. A
   * save from before M5.7-08 holds vehicles here, which the blend of each
   * landing turns into cars' worth over a few game days.
   */
  volume: Float64Array;
  /** By segment, period and direction: the trucks among `volume`, in vehicles, not cars' worth, blended apart (#480). */
  freight: Float64Array;
  /** By segment, period and direction: seconds to travel the segment that way, from that direction's `volume` with the BPR curve. A junction's delay is not in it. */
  time: Float64Array;
  /**
   * By segment, period and direction: the seconds the last pass routed on,
   * the times in state when its job started (#489), with the delay spilled
   * back onto it then (`spill`, M5.7-12).
   */
  routed: Float64Array;
  /**
   * By segment, period and direction: the seconds the pass before the last
   * routed on, and the one before that (#1001). The cars on screen drive the
   * routes of all `ROUTED_PASSES` passes, each by its weight in the blend
   * (`passWeight`), so a road the blend keeps busy has cars on it on a day
   * the last pass routed nobody there. A segment a landing did not hold
   * reads its free-flow time in both.
   */
  routedEarlier: Float64Array;
  routedEarliest: Float64Array;
  /**
   * By pass and period, `pass * TRAFFIC_PERIODS + period`, pass 0 the last
   * (#1001): the share of the period's volumes that pass's routes make up,
   * the share it was blended at times what each later pass left of it. 0
   * for a pass not landed, and for the earlier passes of a save from before
   * version 57.
   */
  passWeight: Float64Array;
  /**
   * By traffic zone (#480): shopping cars a day, in thousandths, bound for
   * the zone's shops, from the last job's trip table, and the shop jobs
   * filled in the zone when it landed, its commercial and mixed buildings'
   * commercial jobs, whose share of the zone's trips each shop job takes.
   * Empty before any job landed.
   */
  shopTrips: Float64Array;
  shopWorkers: Float64Array;
  /**
   * The city's shopping cars a day, in thousandths, from the last job's trip
   * table: those bound for a shop, those with no shop in reach and those
   * with no road. Each shop's sales are its share of these (#480).
   */
  shopTripsMade: number;
  /**
   * By traffic zone and mode, `zone * MODES.length + mode` (M6-07): the
   * trips a day out of the zone, commutes both ways and shopping, made by
   * each mode, in thousandths of a person, from the last job's trip table.
   * The city's trips by mode are every zone's added up (`modeSample`). Empty
   * before any job landed, and in a city saved before version 63 until its
   * first landing.
   */
  modeTrips: Float64Array;
  /**
   * By traffic zone and period, `zone * TRAFFIC_PERIODS + period`: the
   * freight from the zone's workplaces, in vehicle-seconds, on its routes at
   * the congested times the period's last pass routed on, and on the same
   * routes at free-flow times (#480). Their ratio is the zone's freight
   * delay. Empty before any job landed; a period no job has routed since is 0.
   */
  freightCongested: Float64Array;
  freightFree: Float64Array;
  /**
   * The last landed day's balance (M5.7-06, trade.ts): by traffic zone,
   * `TRADE_FIGURES` each as trade-figures.ts lays them out, the raw
   * materials and goods its buildings needed and made, and how much of
   * each was met or taken locally, imported, exported, unmet or unsold, in
   * whole thousandths of a truck load a day. `tradeTotals` is the city's,
   * every zone's added up. Both empty before any job landed one: a city
   * saved before version 53 until its first landing.
   */
  trade: Float64Array;
  tradeTotals: Float64Array;
  /**
   * By node and period, `node * TRAFFIC_PERIODS + period` (M5.7-11): the
   * factor on the delay of the junction at the node, from the load the
   * blended volumes put into it (junction-load.ts), as the last job that
   * routed the period worked it out. The next job routes on it, and the
   * travel table reads the morning's. A node past its end reads 1, as does
   * every node of a city before its first landing and of one saved before
   * version 57. Kept in whole steps over 1 (`packFactor` in
   * junction-load.ts), 0 for a factor of 1: two figures a node and period
   * as 64-bit floats put the 50,000 scale city's save past what it may hold
   * in memory, and even 32-bit ones did.
   */
  junctionFactor: Uint16Array;
  /**
   * By node and period, as `junctionFactor`: the factors the last pass of
   * each period routed on, `junctionFactor` as its job started, kept beside
   * `routed` so the routes it gave can be found again once a landing has
   * moved the volumes that priced them (routes.ts).
   */
  routedFactor: Uint16Array;
  /**
   * By segment, period and direction (M5.7-12): the delay the jams ahead
   * hand back onto the segment driven that way, in whole thousandths of a
   * second, as the last job that routed the period worked it out from its
   * blended volumes (spill-back.ts). Kept apart from `time`, the BPR time,
   * so the overlay can show a road slowed by the road ahead and the readout
   * can say why. The next job routes on `time` plus this, and the travel
   * table reads the morning's. 0 where nothing over capacity feeds back,
   * and everywhere while it is empty: a city's saved before version 59,
   * until a landing sizes it to the other figures.
   */
  spill: Uint16Array;
}

/** The periods the job whose figures the city holds routed, ascending, as its output named them: none before any landed (#569). */
export function landedPeriods(traffic: Readonly<Pick<TrafficState, "from" | "periodFrom">>): number[] {
  const periods: number[] = [];
  if (traffic.from < 0) return periods;
  for (let p = 0; p < TRAFFIC_PERIODS; p++) if (traffic.periodFrom[p] === traffic.from) periods.push(p);
  return periods;
}

/** No traffic yet: every segment of a network with `segments` ids empty at its free-flow time, and none stamped. */
export function createTraffic(segments: number): TrafficState {
  return {
    stamp: new Float64Array(segments),
    from: -1,
    periodFrom: new Float64Array(TRAFFIC_PERIODS).fill(-1),
    volume: new Float64Array(0),
    freight: new Float64Array(0),
    time: new Float64Array(0),
    routed: new Float64Array(0),
    ...noZoneFigures(),
    ...noTradeFigures(),
    ...noBlendAge(),
    ...noJunctionFactors(),
    ...earlierPasses(new Float64Array(0)),
    ...noSpill(),
    ...noModeTrips(),
  };
}

/** No delay spilled back yet (M5.7-12): a new city's, and a save's from before version 59, until a landing sizes it to the other figures. */
export function noSpill(): Pick<TrafficState, "spill"> {
  return { spill: new Uint16Array(0) };
}

/** No junction's load worked out yet (M5.7-11): every factor reads 1. A new city's, and a save's from before version 57. */
export function noJunctionFactors(): Pick<TrafficState, "junctionFactor" | "routedFactor"> {
  return { junctionFactor: new Uint16Array(0), routedFactor: new Uint16Array(0) };
}

/**
 * The earlier passes of a city whose last pass routed on `routed` (#1001):
 * its times again, with no weight, so its cars drive the last pass's routes
 * alone until the next landings move them back. A new city's, and a save's
 * from before version 58.
 */
export function earlierPasses(routed: Float64Array): Pick<TrafficState, "routedEarlier" | "routedEarliest" | "passWeight"> {
  const passWeight = new Float64Array(ROUTED_PASSES * TRAFFIC_PERIODS);
  if (routed.length > 0) passWeight.fill(1, 0, TRAFFIC_PERIODS);
  return { routedEarlier: routed.slice(), routedEarliest: routed.slice(), passWeight };
}

/** Every period's age at zero, and no road change since (M5.7-10): a new city's, and a save's from before version 56. */
export function noBlendAge(): Pick<TrafficState, "blendAge" | "blendFrom"> {
  return { blendAge: new Float64Array(TRAFFIC_PERIODS), blendFrom: -1 };
}

/**
 * The share of a pass blended into a period's volumes whose age is `age`
 * (M5.7-10, PRD "Traffic that settles and queues"): `blendShare` while the
 * age is under `blendHold`, then half as much each pass after, a quarter,
 * an eighth and so on from a starting half, never under `blendFloor`. Two
 * near-equal routes that took turns carrying a whole pass's load then move
 * a little less each day, and a city that grows with no road change still
 * loads its new trips at the floor's pace. Read from the balance on each
 * call, so a test may change one. Halving is exact (CLAUDE.md rule 6).
 */
export function blendShareOf(age: number): number {
  const a = TRAFFIC_BALANCE.assignment;
  let share = a.blendShare.value;
  const floor = a.blendFloor.value;
  // Halved once a pass from the hold on, until it reaches the floor: a few dozen times at most.
  for (let k = a.blendHold.value; k <= age && share > floor; k++) share *= 0.5;
  return share > floor ? share : floor;
}

/** The per-zone figures before any job landed (#480). */
export function noZoneFigures(): Pick<TrafficState, Exclude<ZoneFigure, "trade" | "modeTrips"> | "shopTripsMade"> {
  return { shopTrips: new Float64Array(0), shopWorkers: new Float64Array(0), shopTripsMade: 0, freightCongested: new Float64Array(0), freightFree: new Float64Array(0) };
}

/** No trips by mode (M6-07): a city's before its first landing, and a save's from before version 63. */
export function noModeTrips(): Pick<TrafficState, "modeTrips"> {
  return { modeTrips: new Float64Array(0) };
}

/** The daily balance's figures before any job landed one (M5.7-06). */
export function noTradeFigures(): Pick<TrafficState, "trade" | "tradeTotals"> {
  return { trade: new Float64Array(0), tradeTotals: new Float64Array(0) };
}

/**
 * Null when `trade` and `tradeTotals` are a day's balance (M5.7-06), or
 * what is wrong with them: both empty, or one set of figures a traffic zone
 * and one for the city, every figure a whole number of thousandths of at
 * least 0, and the totals the zones' added up.
 */
export function tradeProblem(trade: unknown, tradeTotals: unknown): string | null {
  if (!(trade instanceof Float64Array) || !(tradeTotals instanceof Float64Array)) return "its trade figures are not Float64Arrays";
  if (trade.length === 0 && tradeTotals.length === 0) return null;
  if (trade.length !== TRAFFIC_ZONES * TRADE_FIGURES || tradeTotals.length !== TRADE_FIGURES) return "its trade figures are not one set a traffic zone and one for the city";
  if (!wholeFigures(trade) || !wholeFigures(tradeTotals)) return "its trade figures are not whole numbers of at least 0";
  for (let i = 0; i < TRADE_FIGURES; i++) {
    let sum = 0;
    for (let z = 0; z < TRAFFIC_ZONES; z++) sum += trade[z * TRADE_FIGURES + i] as number;
    if (sum !== tradeTotals[i]) return "its trade totals are not its zones' added up";
  }
  return null;
}

/**
 * Zone `zone`'s freight delay (#480): the freight's time on its routes at
 * congested times over the time at free-flow times, in every period
 * together, so a period with more freight counts for more. 1 where it ships
 * nothing or no job has routed it.
 */
export function zoneFreightDelay(traffic: Readonly<TrafficState>, zone: number): number {
  const { freightCongested, freightFree } = traffic;
  if (zone < 0 || (zone + 1) * TRAFFIC_PERIODS > freightFree.length) return 1;
  let congested = 0;
  let free = 0;
  for (let i = zone * TRAFFIC_PERIODS; i < (zone + 1) * TRAFFIC_PERIODS; i++) {
    congested += freightCongested[i] ?? 0;
    free += freightFree[i] ?? 0;
  }
  return free > 0 && congested > free ? congested / free : 1;
}

/** The city's freight delay (#480): every zone's freight time at congested times over its time at free-flow times, weighted by freight. 1 with none. A trip between two zones is in both, the one that ships it and the one that receives it (M5.7-07), so it weighs twice what an import or an export does. */
export function cityFreightDelay(traffic: Readonly<TrafficState>): number {
  let congested = 0;
  let free = 0;
  const { freightCongested, freightFree } = traffic;
  for (let i = 0; i < freightFree.length; i++) {
    congested += freightCongested[i] ?? 0;
    free += freightFree[i] ?? 0;
  }
  return free > 0 && congested > free ? congested / free : 1;
}

/** The tick segment `seg` was last touched by a command, 0 past the end of the stamps. */
export function trafficStamp(traffic: Readonly<TrafficState>, seg: number): number {
  return seg < traffic.stamp.length ? (traffic.stamp[seg] ?? 0) : 0;
}

/**
 * Whether the figures in `traffic` for segment `seg` are its own: a job has
 * landed, its output covers the id, and no command has touched the segment
 * since that job started.
 */
export function trafficHolds(traffic: Readonly<TrafficState>, seg: number): boolean {
  return traffic.from >= 0 && (seg + 1) * TRAFFIC_FIGURES <= traffic.volume.length && trafficStamp(traffic, seg) < traffic.from;
}

/** Cars' worth on live road segment `seg` in period `period` driving it in direction `dir`, as the last assignment left them, a truck `CARS_PER_TRUCK` cars (M5.7-08): 0 for one changed since its job started. */
export function trafficVolume(state: Readonly<SimState>, seg: number, period: number, dir: number): number {
  return trafficHolds(state.traffic, seg) ? (state.traffic.volume[trafficIndex(seg, period, dir)] ?? 0) : 0;
}

/** Cars' worth on live road segment `seg` in period `period`, both directions together: what makes its noise (M5-17), so a truck makes as much as `CARS_PER_TRUCK` cars (M5.7-08). */
export function trafficRoadVolume(state: Readonly<SimState>, seg: number, period: number): number {
  return trafficVolume(state, seg, period, FORWARD) + trafficVolume(state, seg, period, BACKWARD);
}

/** The trucks among `trafficVolume`, counted as vehicles, not cars' worth. */
export function trafficFreight(state: Readonly<SimState>, seg: number, period: number, dir: number): number {
  return trafficHolds(state.traffic, seg) ? (state.traffic.freight[trafficIndex(seg, period, dir)] ?? 0) : 0;
}

/** Cars' worth of road a truck takes (traffic.json `trips.carsPerTruck`, M5.7-08): a whole number. */
export const CARS_PER_TRUCK = TRAFFIC_BALANCE.trips.carsPerTruck.value;

/**
 * The cars' worth of road `vehicles` take, `freight` of them trucks: each
 * truck takes `CARS_PER_TRUCK` cars' worth (M5.7-08). Whole thousandths in,
 * whole thousandths out.
 */
export function carsWorth(vehicles: number, freight: number): number {
  return vehicles + (CARS_PER_TRUCK - 1) * freight;
}

/**
 * The vehicles behind `volume` cars' worth, `freight` of them trucks: each
 * truck once, not as the cars' worth it takes. Never below the trucks, for
 * a save from before M5.7-08 whose volume still counts vehicles.
 */
export function vehiclesOf(volume: number, freight: number): number {
  return Math.max(freight, volume - (CARS_PER_TRUCK - 1) * freight);
}

/** The vehicles on live road segment `seg` in period `period` driving it in direction `dir`, cars and trucks once each: what the client draws (M5.7-08). */
export function trafficVehicles(state: Readonly<SimState>, seg: number, period: number, dir: number): number {
  return vehiclesOf(trafficVolume(state, seg, period, dir), trafficFreight(state, seg, period, dir));
}

/**
 * The seconds the jams ahead add to live road segment `seg` in period
 * `period` in direction `dir` (M5.7-12): 0 for one changed since its job
 * started, which holds no figures.
 */
export function trafficSpill(state: Readonly<SimState>, seg: number, period: number, dir: number): number {
  return trafficHolds(state.traffic, seg) ? (state.traffic.spill[trafficIndex(seg, period, dir)] ?? 0) / SPILL_STEPS : 0;
}

/** Seconds to travel live road segment `seg` in period `period` in direction `dir`: the congested time, or the free-flow time for one changed since its job started. Not the delay spilled back onto it (`trafficSpill`). */
export function trafficTime(state: Readonly<SimState>, seg: number, period: number, dir: number): number {
  return trafficHolds(state.traffic, seg) ? (state.traffic.time[trafficIndex(seg, period, dir)] ?? 0) : freeFlowTime(state.roads, seg, true);
}

/**
 * Volume over capacity on live road segment `seg` in period `period` in
 * direction `dir`: that direction's cars over its capacity across the
 * period's hours, as the BPR curve reads them (assign.ts). 0 for one changed
 * since its job started, and for the way back along a one-way.
 */
export function trafficLoad(state: Readonly<SimState>, seg: number, period: number, dir: number): number {
  return loadOf(state.roads, seg, period, dir, trafficVolume(state, seg, period, dir));
}

/**
 * By road type and direction, `2 * type + dir`: vehicles an hour over the
 * lanes that way, `directionLanes` times `capacityPerLane` (#568). Worked
 * out on first use rather than at load, where the modules that import each
 * other may not all be ready.
 */
let capacityPerHour: Float64Array | null = null;
/** By period: its length in hours. */
let periodHours: number[] | null = null;

/**
 * `trafficLoad` for segment `seg` carrying `volume` cars in period `period`
 * in direction `dir`, for a caller that has read the volume already. The
 * capacity is `trafficCapacity`'s, multiplied in the same order, so the two
 * agree to the bit; 0 the way back along a one-way.
 */
export function loadOf(net: Readonly<RoadNetwork>, seg: number, period: number, dir: number, volume: number): number {
  if (volume === 0) return 0;
  capacityPerHour ??= Float64Array.from({ length: 2 * ROAD_TYPES.length }, (_, k) => {
    const t = ROAD_TYPES[k >> 1];
    return t ? directionLanes(t, k & 1) * t.capacityPerLane : 0;
  });
  periodHours ??= PERIODS.map((p) => TRAFFIC_BALANCE.periods.hours[p]);
  const type = net.segType[seg] ?? 0;
  // A custom type's lanes are worked out from its row; the built-in ones' are kept.
  const perHour = type < ROAD_TYPES.length ? (capacityPerHour[2 * type + dir] ?? 0) : directionCapacity(net, type, dir);
  const capacity = perHour * (periodHours[period] ?? 1);
  return capacity > 0 ? volume / capacity : 0;
}

/**
 * The fuller of the two directions' `trafficLoad`: how jammed segment
 * `seg` is in period `period` to someone beside it, who lives or trades
 * there and is held up whichever way the jam runs (M5-17, #568).
 */
export function trafficWorstLoad(state: Readonly<SimState>, seg: number, period: number): number {
  const forward = trafficLoad(state, seg, period, FORWARD);
  const backward = trafficLoad(state, seg, period, BACKWARD);
  return forward > backward ? forward : backward;
}

/** The seconds the last pass routed segment `seg` on in period `period` in direction `dir`, or its free-flow time where it did not (#489). */
export function trafficRoutedTime(state: Readonly<SimState>, seg: number, period: number, dir: number, pass = 0): number {
  return trafficHolds(state.traffic, seg) ? (routedOf(state.traffic, pass)[trafficIndex(seg, period, dir)] ?? 0) : freeFlowTime(state.roads, seg, true);
}

/** The times pass `pass` routed on (#1001): 0 the last, `routed`, then `routedEarlier` and `routedEarliest`. */
export function routedOf(traffic: Readonly<TrafficState>, pass: number): Float64Array {
  return pass === 0 ? traffic.routed : pass === 1 ? traffic.routedEarlier : traffic.routedEarliest;
}

/** Pass `pass`'s weight in period `period`'s volumes (#1001, `TrafficState.passWeight`). */
export function passWeightOf(traffic: Readonly<TrafficState>, pass: number, period: number): number {
  return traffic.passWeight[pass * TRAFFIC_PERIODS + period] ?? 0;
}

/**
 * Vehicles live road segment `seg` can carry over period `period` in
 * direction `dir`: the lanes that way times `capacityPerLane` times the
 * period's hours, what the assignment sets that direction's volume against
 * in the BPR curve (#482, #568). 0 the way back along a one-way.
 */
export function trafficCapacity(net: Readonly<RoadNetwork>, seg: number, period: number, dir: number): number {
  // Read from the balance on each call, as the assignment reads it, so a test that changes a capacity sees it here too.
  const type = roadTypeOf(net, net.segType[seg] ?? 0);
  const name = PERIODS[period];
  return type && name ? directionLanes(type, dir) * type.capacityPerLane * TRAFFIC_BALANCE.periods.hours[name] : 0;
}

/** Vehicles an hour type number `type` of `net` carries in direction `dir`: its lanes that way times `capacityPerLane`. */
function directionCapacity(net: Readonly<RoadNetwork>, type: number, dir: number): number {
  const t = roadTypeOf(net, type);
  return t ? directionLanes(t, dir) * t.capacityPerLane : 0;
}

/** An assignment landing in parts (assign.ts, #592): its job's start and land tick, and the parts it lands in, one a tick from the land tick. */
export interface AssignmentLanding {
  start: number;
  land: number;
  parts: number;
}

/**
 * The assignment job in flight whose land tick `state` has reached, which
 * is landing part by part, or null. Between its land tick and its last, a
 * part lands in each step, so at a given tick the step may or may not have
 * landed that tick's part yet.
 */
export function assignmentLanding(state: Readonly<SimState>): AssignmentLanding | null {
  const last = TRAFFIC_BALANCE.assignment.landAfterTicks.value;
  for (const job of state.jobs.flight) {
    if (job.kind === "assignment" && job.land <= state.tick) return { start: job.start, land: job.land, parts: job.start + last - job.land + 1 };
  }
  return null;
}

/** Whether `seg` is a live road segment, the only kind that carries traffic. */
export function isRoadSegment(net: RoadNetwork, seg: number): boolean {
  return isSegment(net, seg) && net.segNetwork[seg] === NETWORK_ROAD;
}

// ---- Stamps ----

/** Segments the network reported touched since the watch began, and the nodes at their ends or added or removed. Not state. */
interface Watch {
  touched: Set<number>;
  nodes: Set<number>;
  /** Junctions the player switched between lights and yield signs (M5.7-20). */
  switched: Set<number>;
}

const watches = new DerivedCache<RoadNetwork, Watch>();

function watched(net: RoadNetwork): Watch {
  let watch = watches.get(net);
  if (!watch) {
    const w: Watch = { touched: new Set(), nodes: new Set(), switched: new Set() };
    const node = (id: number): void => void w.nodes.add(id);
    // Read as it is added and before it goes, while its ends are still its own.
    const touch = (id: number): void => {
      w.touched.add(id);
      node(net.segA[id] as number);
      node(net.segB[id] as number);
    };
    observeNetwork(net, { nodeAdded: node, nodeRemoving: node, segmentAdded: touch, segmentRemoving: touch, nodeSwitched: (id) => void w.switched.add(id) });
    watches.set(net, w);
    watch = w;
  }
  return watch;
}

/** Before a command applies: forget what was touched since the last one, a check outside a command included. */
export function startTrafficWatch(state: SimState): void {
  const watch = watched(state.roads);
  watch.touched.clear();
  watch.nodes.clear();
  watch.switched.clear();
}

/**
 * After a command: if it applied, stamps every segment it touched with the
 * tick, on a new stamp array grown to the segment id limit. A command that
 * touched nothing, or was dropped, leaves the stamps as they were.
 *
 * A command that switched a junction (M5.7-20) stamps nothing, since its
 * roads and their figures stand, but starts every period's blend again as a
 * new road does, so traffic answers it in a few days. Returns the junctions
 * switched, for `refactorJunctions`, which works out their new delays.
 */
export function endTrafficWatch(state: SimState, applied: boolean): number[] {
  const watch = watched(state.roads);
  if (applied && watch.touched.size > 0) {
    const old = state.traffic.stamp;
    const stamp = new Float64Array(Math.max(old.length, segmentIdLimit(state.roads)));
    stamp.set(old);
    for (const id of watch.touched) if (id < stamp.length) stamp[id] = state.tick;
    // A road changed: every period's blend starts again (M5.7-10).
    state.traffic = { ...state.traffic, stamp, blendAge: new Float64Array(TRAFFIC_PERIODS), blendFrom: state.tick, ...factorsReset(state.traffic, watch.nodes) };
  }
  const switched = applied ? [...watch.switched].sort((a, b) => a - b) : [];
  if (switched.length > 0) state.traffic = { ...state.traffic, blendAge: new Float64Array(TRAFFIC_PERIODS), blendFrom: state.tick };
  watch.touched.clear();
  watch.nodes.clear();
  watch.switched.clear();
  return switched;
}

/**
 * Both factors at 1 at `nodes` in every period (M5.7-11), in new arrays, or
 * nothing when they are 1 there already. A junction that gained or lost an
 * approach, or a node id taken again by a new one, does not keep a load the
 * pass found on other roads.
 */
function factorsReset(traffic: Readonly<TrafficState>, nodes: ReadonlySet<number>): Partial<Pick<TrafficState, "junctionFactor" | "routedFactor">> {
  const out: Partial<Pick<TrafficState, "junctionFactor" | "routedFactor">> = {};
  for (const key of ["junctionFactor", "routedFactor"] as const) {
    const old = traffic[key];
    let copy: Uint16Array | null = null;
    for (const node of nodes) {
      for (let p = 0; p < TRAFFIC_PERIODS; p++) {
        const i = node * TRAFFIC_PERIODS + p;
        if (i >= old.length || old[i] === 0) continue;
        copy ??= old.slice();
        copy[i] = 0;
      }
    }
    if (copy !== null) out[key] = copy;
  }
  return out;
}

// ---- Checking a save ----

const PER_PERIOD = ["volume", "freight", "time", "routed", "routedEarlier", "routedEarliest", "spill"] as const;
/** The per-zone figures (#480), and how many each holds a zone. */
const ZONE_FIGURES = { shopTrips: 1, shopWorkers: 1, modeTrips: MODES.length, freightCongested: TRAFFIC_PERIODS, freightFree: TRAFFIC_PERIODS } as const;
/** The figures by zone that land with a job's last part: those above, and the daily balance's (M5.7-06), checked apart. */
type ZoneFigure = keyof typeof ZONE_FIGURES | "trade";
/** The factors on the junctions' delays by node and period (M5.7-11), which land with a job's last part. */
const NODE_FIGURES = ["junctionFactor", "routedFactor"] as const;
const FIELDS: readonly string[] = ["stamp", "from", "periodFrom", "blendAge", "blendFrom", ...PER_PERIOD, "passWeight", ...Object.keys(ZONE_FIGURES), "shopTripsMade", "trade", "tradeTotals", ...NODE_FIGURES];

/**
 * Null when `value` is traffic a city at `tick` can hold, or what is wrong
 * with it. `landing` says an assignment's landing is part way through, so
 * the per-period arrays may hold its first parts while `from` is still -1,
 * before any job has landed (#592); otherwise a figure from no job is
 * refused.
 */
export function checkTraffic(value: unknown, tick: number, landing = false): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "it is not an object";
  const t = value as Record<string, unknown>;
  const extra = Object.keys(t).find((key) => !FIELDS.includes(key));
  if (extra !== undefined) return `it has an unknown field "${extra}"`;
  const missing = FIELDS.find((key) => !(key in t));
  if (missing !== undefined) return `it has no field "${missing}"`;
  const { stamp, from } = t;
  if (!(stamp instanceof Float64Array)) return "its stamps are not a Float64Array";
  for (const s of stamp) if (!Number.isSafeInteger(s) || s < 0 || s > tick) return "a stamp is not a tick up to this one";
  if (from !== -1 && (!Number.isSafeInteger(from) || (from as number) < 0 || (from as number) >= tick)) return "the tick its traffic is from is not one before this";
  const periodFrom = t["periodFrom"];
  if (!(periodFrom instanceof Float64Array) || periodFrom.length !== TRAFFIC_PERIODS) return "the ticks its periods are from are not a Float64Array of one a period";
  for (let p = 0; p < TRAFFIC_PERIODS; p++) {
    const f = periodFrom[p] as number;
    if (f !== -1 && (!Number.isSafeInteger(f) || f < 0 || f > (from as number))) return "a period is from a tick that is not -1 or one up to the traffic's";
  }
  if (from !== -1 && !periodFrom.includes(from as number)) return "no period is from the job its traffic is from";
  const blend = blendProblem(t["blendAge"], t["blendFrom"], tick);
  if (blend !== null) return blend;
  let length = -1;
  for (const key of PER_PERIOD) {
    const array = t[key];
    if (key === "spill" ? !(array instanceof Uint16Array) : !(array instanceof Float64Array)) return `its ${key} is not a ${key === "spill" ? "Uint16Array" : "Float64Array"}`;
    const figures = array as Float64Array | Uint16Array;
    // No delay spilled back (M5.7-12) may be empty: a city's before its first landing since version 59.
    if (key === "spill" && figures.length === 0) continue;
    if (length === -1) length = figures.length;
    if (figures.length !== length || length % TRAFFIC_FIGURES !== 0) return "its per-period arrays differ in length or are not whole segments";
    if (figures instanceof Float64Array && !finiteFigures(figures)) return `its ${key} holds a figure that is not a finite number of at least 0`;
  }
  if (from === -1 && length !== 0 && !landing) return "it has figures from no job";
  const weight = passWeightProblem(t["passWeight"]);
  if (weight !== null) return weight;
  for (const [key, per] of Object.entries(ZONE_FIGURES)) {
    const array = t[key];
    if (!(array instanceof Float64Array)) return `its ${key} is not a Float64Array`;
    if (array.length !== 0 && array.length !== TRAFFIC_ZONES * per) return `its ${key} is not one figure set a traffic zone`;
    if (from === -1 && array.length !== 0) return "it has figures from no job";
    if (!finiteFigures(array)) return `its ${key} holds a figure that is not a finite number of at least 0`;
  }
  const made = t["shopTripsMade"];
  if (typeof made !== "number" || !(made >= 0 && made < Infinity)) return "its shopping trips made are not a finite number of at least 0";
  const trade = tradeProblem(t["trade"], t["tradeTotals"]);
  if (trade !== null) return trade;
  if (from === -1 && (t["trade"] as Float64Array).length !== 0) return "it has figures from no job";
  return factorsProblem(t["junctionFactor"], t["routedFactor"]);
}

/** Null when `junctionFactor` and `routedFactor` are factors on the junctions' delays, by node and period (M5.7-11), or what is wrong with them. Any whole step is a factor. */
function factorsProblem(junctionFactor: unknown, routedFactor: unknown): string | null {
  for (const [name, array] of [["junctions' factors", junctionFactor], ["junctions' routed factors", routedFactor]] as const) {
    if (!(array instanceof Uint16Array) || array.length % TRAFFIC_PERIODS !== 0) return `its ${name} are not a Uint16Array of one a node and period`;
  }
  return null;
}

/** Null when `passWeight` is each kept pass's share of each period's volumes (#1001), or what is wrong with it. */
function passWeightProblem(weight: unknown): string | null {
  if (!(weight instanceof Float64Array) || weight.length !== ROUTED_PASSES * TRAFFIC_PERIODS) return "its passes' weights are not a Float64Array of one a pass and period";
  for (let p = 0; p < TRAFFIC_PERIODS; p++) {
    let sum = 0;
    for (let pass = 0; pass < ROUTED_PASSES; pass++) {
      const w = weight[pass * TRAFFIC_PERIODS + p] as number;
      if (!(w >= 0 && w <= 1)) return "a pass's weight is not a share from 0 to 1";
      sum += w;
    }
    if (sum > 1 + 1e-9) return "a period's passes' weights add up to more than 1";
  }
  return null;
}

/** Null when `blendAge` and `blendFrom` are each period's age and the tick of the last road change, at `tick` (M5.7-10), or what is wrong with them. */
function blendProblem(blendAge: unknown, blendFrom: unknown, tick: number): string | null {
  if (!(blendAge instanceof Float64Array) || blendAge.length !== TRAFFIC_PERIODS) return "its periods' ages are not a Float64Array of one a period";
  for (let p = 0; p < TRAFFIC_PERIODS; p++) {
    const age = blendAge[p] as number;
    if (!Number.isSafeInteger(age) || age < 0) return "a period's age is not a whole number of at least 0";
  }
  if (blendFrom !== -1 && (!Number.isSafeInteger(blendFrom) || (blendFrom as number) < 0 || (blendFrom as number) > tick)) return "the tick of its last road change is not -1 or a tick up to this one";
  return null;
}

/**
 * Whether every figure in `array` is a finite number of at least 0. An
 * indexed loop: `for...of` over a typed array boxed each figure, and on the
 * sim thread the check of each landing's output alone came to about a
 * gigabyte of garbage an hour of the soak once the figures went by
 * direction, enough to add a third more full collections (#568).
 */
export function finiteFigures(array: Float64Array): boolean {
  for (let i = 0; i < array.length; i++) {
    const v = array[i] as number;
    if (!(v >= 0 && v < Infinity)) return false;
  }
  return true;
}

// ---- Deltas ----

/**
 * How the traffic changed since a host last sent it (M5-13, protocol
 * version 37, each direction's figures since version 43, #568, a
 * landing's parts since version 44, #592): the stamps
 * that changed, and the figures a landing wrote since. A whole landing, or
 * one whose arrays were made new, sends every figure, the per-zone ones too
 * since protocol version 39 (#480). A landing in parts (#592) sends each
 * part's segments' figures alone, and with its last part `from` and the
 * zones' figures. Plain typed arrays: the stamps and a part's figures
 * copies, the whole figures state's own, which the next landing writes
 * into, so they must not be moved: the transport copies them as it sends
 * the delta.
 */
export interface TrafficDelta {
  /** The stamp array's length now. */
  stampLength: number;
  /** Segment ids whose stamp changed, ascending, and their stamps. */
  stampIds: Int32Array;
  stampTicks: Float64Array;
  /** Each period's age and the tick of the last road change (M5.7-10, protocol version 51), when either changed since. */
  blend?: Pick<TrafficState, "blendAge" | "blendFrom">;
  /** The junctions' factors (M5.7-11, protocol version 52), when a road command reset some since and no landing below carries them. */
  factors?: Pick<TrafficState, "junctionFactor" | "routedFactor">;
  /** Every per-period figure, the passes' weights and `from`, when a job landed since and the parts below cannot carry it. */
  landed?: Omit<TrafficState, "stamp" | "blendAge" | "blendFrom">;
  /** The parts of a landing landed since, when `landed` is not sent. */
  parts?: TrafficPartsDelta;
}

/** The parts of an assignment's landing that landed since a host last sent the traffic (#592). */
export interface TrafficPartsDelta {
  /** How many parts the landing lands in: part `p` holds every segment id `seg` with `seg % parts === p`. */
  parts: number;
  /** The parts landed since, ascending. */
  landed: Int32Array;
  /** The length of the per-period arrays, which a part never changes when it goes this way. */
  size: number;
  /** Each landed part's segments' figures, `TRAFFIC_FIGURES` a segment, part by part and in id order within a part. */
  volume: Float64Array;
  freight: Float64Array;
  time: Float64Array;
  routed: Float64Array;
  routedEarlier: Float64Array;
  routedEarliest: Float64Array;
  /** The delay spilled back (M5.7-12, protocol version 54). */
  spill: Uint16Array;
  /** With the last part: the tick the figures are from, the tick each period is from (#569), the passes' weights (#1001), and the zones' figures. */
  zones?: Pick<TrafficState, "from" | "periodFrom" | "passWeight" | ZoneFigure | "shopTripsMade" | "tradeTotals" | "junctionFactor" | "routedFactor">;
}

/** Which parts of an assignment's landing landed in the steps since a host last sent the traffic: one job's, or `whole` for anything else. */
export type LandedParts = { parts: number; landed: readonly number[] } | "whole";

/**
 * The parts of an assignment's landing (assign.ts, #592) that landed in the
 * steps since the city was at `sentTick` with the jobs `sentJobs`, or null
 * when none did. A step on tick `t` lands part `t - land` of a job between
 * its land tick and its last, which leaves the jobs in flight after that
 * step, so a job is looked for in the jobs sent as well as those now. Two
 * landings in that time give `whole`.
 */
export function trafficPartsLanded(sentJobs: Readonly<JobsState>, state: Readonly<SimState>, sentTick: number): LandedParts | null {
  if (state.tick <= sentTick) return null;
  const after = TRAFFIC_BALANCE.assignment.landAfterTicks.value;
  let found: LandedParts | null = null;
  const seen = new Set<number>();
  for (const job of [...sentJobs.flight, ...state.jobs.flight]) {
    if (job.kind !== "assignment" || seen.has(job.id)) continue;
    seen.add(job.id);
    const last = job.start + after;
    const first = Math.max(sentTick, job.land);
    const end = Math.min(state.tick - 1, last);
    if (first > end) continue;
    if (found !== null) return "whole";
    const landed: number[] = [];
    for (let t = first; t <= end; t++) landed.push(t - job.land);
    found = { parts: last - job.land + 1, landed };
  }
  return found;
}

/** How many segment ids of `segs` part `part` of `parts` holds. */
function partSegments(segs: number, part: number, parts: number): number {
  return part < segs ? Math.floor((segs - part - 1) / parts) + 1 : 0;
}

/**
 * How `now` differs from `sent`, or undefined when it does not. Both are
 * state's own traffic objects, each landing a new one with a new `from`. A
 * part of a landing writes the figures in place and keeps `from` until the
 * last (#592), so `landedParts` says which parts landed since
 * (`trafficPartsLanded`), and only their segments' figures go. Without it a
 * change of `from` sends every figure.
 */
export function trafficDelta(sent: Readonly<TrafficState>, now: Readonly<TrafficState>, landedParts: LandedParts | null = null): TrafficDelta | undefined {
  if (sent === now) return undefined;
  const ids: number[] = [];
  if (sent.stamp !== now.stamp) {
    for (let i = 0; i < now.stamp.length; i++) if (i >= sent.stamp.length || sent.stamp[i] !== now.stamp[i]) ids.push(i);
  }
  const moved = sent.from !== now.from;
  const newArrays = PER_PERIOD.some((key) => sent[key] !== now[key]);
  const whole = newArrays || landedParts === "whole" || (moved && landedParts === null);
  const partly = whole ? null : landedParts;
  const blended = sent.blendAge !== now.blendAge || sent.blendFrom !== now.blendFrom;
  const factored = sent.junctionFactor !== now.junctionFactor || sent.routedFactor !== now.routedFactor;
  if (ids.length === 0 && !whole && partly === null && !blended && !factored && sent.stamp.length === now.stamp.length) return undefined;
  const stampIds = Int32Array.from(ids);
  const delta: TrafficDelta = { stampLength: now.stamp.length, stampIds, stampTicks: Float64Array.from(stampIds, (id) => now.stamp[id] ?? 0) };
  if (blended) delta.blend = { blendAge: now.blendAge.slice(), blendFrom: now.blendFrom };
  if (whole) {
    // State's own arrays, not copies: a host does not move them, so postMessage copies them on its way, before the next landing writes into them (#478).
    delta.landed = {
      from: now.from,
      periodFrom: now.periodFrom,
      volume: now.volume,
      freight: now.freight,
      time: now.time,
      routed: now.routed,
      routedEarlier: now.routedEarlier,
      routedEarliest: now.routedEarliest,
      passWeight: now.passWeight,
      spill: now.spill,
      shopTrips: now.shopTrips,
      shopWorkers: now.shopWorkers,
      shopTripsMade: now.shopTripsMade,
      modeTrips: now.modeTrips,
      freightCongested: now.freightCongested,
      freightFree: now.freightFree,
      trade: now.trade,
      tradeTotals: now.tradeTotals,
      junctionFactor: now.junctionFactor,
      routedFactor: now.routedFactor,
    };
  } else if (partly !== null) delta.parts = partsDelta(now, partly, moved);
  // New arrays each time, never written in place, so state's own go as the landing's do.
  if (factored && !whole && !(partly !== null && moved)) delta.factors = { junctionFactor: now.junctionFactor, routedFactor: now.routedFactor };
  return delta;
}

/** The figures of the segments of the parts `landedParts` names, copied out of `now`, and its zones' figures when `from` moved. */
function partsDelta(now: Readonly<TrafficState>, landedParts: { parts: number; landed: readonly number[] }, moved: boolean): TrafficPartsDelta {
  const { parts } = landedParts;
  const size = now.volume.length;
  const segs = size / TRAFFIC_FIGURES;
  const landed = Int32Array.from([...landedParts.landed].sort((a, b) => a - b));
  let count = 0;
  for (const part of landed) count += partSegments(segs, part, parts);
  const n = count * TRAFFIC_FIGURES;
  const out = { volume: new Float64Array(n), freight: new Float64Array(n), time: new Float64Array(n), routed: new Float64Array(n), routedEarlier: new Float64Array(n), routedEarliest: new Float64Array(n), spill: new Uint16Array(n) };
  // An index loop, not four subarray views a segment: those were about 33,000 objects a part on the scale cities (M5 review, #652).
  const { volume, freight, time, routed, routedEarlier, routedEarliest, spill } = now;
  let at = 0;
  for (const part of landed) {
    for (let seg = part; seg < segs; seg += parts) {
      const from = seg * TRAFFIC_FIGURES;
      for (let k = 0; k < TRAFFIC_FIGURES; k++) {
        out.volume[at + k] = volume[from + k] ?? 0;
        out.freight[at + k] = freight[from + k] ?? 0;
        out.time[at + k] = time[from + k] ?? 0;
        out.routed[at + k] = routed[from + k] ?? 0;
        out.routedEarlier[at + k] = routedEarlier[from + k] ?? 0;
        out.routedEarliest[at + k] = routedEarliest[from + k] ?? 0;
        out.spill[at + k] = spill[from + k] ?? 0;
      }
      at += TRAFFIC_FIGURES;
    }
  }
  const zones = moved
    ? {
        from: now.from,
        periodFrom: now.periodFrom,
        passWeight: now.passWeight,
        shopTrips: now.shopTrips,
        shopWorkers: now.shopWorkers,
        shopTripsMade: now.shopTripsMade,
        modeTrips: now.modeTrips,
        freightCongested: now.freightCongested,
        freightFree: now.freightFree,
        trade: now.trade,
        tradeTotals: now.tradeTotals,
        junctionFactor: now.junctionFactor,
        routedFactor: now.routedFactor,
      }
    : undefined;
  return { parts, landed, size, ...out, ...(zones ? { zones } : {}) };
}

/**
 * `traffic` with `delta` applied: a new object. Changed stamps and a whole
 * landing's figures come in new arrays. A part's figures are written into
 * `traffic`'s own per-period arrays, as the sim writes them (#592): a
 * client's copy owns them, the transport having copied what it sent.
 */
export function applyTrafficDelta(traffic: Readonly<TrafficState>, delta: TrafficDelta): TrafficState {
  let stamp = traffic.stamp;
  if (delta.stampLength !== stamp.length || delta.stampIds.length > 0) {
    stamp = new Float64Array(delta.stampLength);
    stamp.set(traffic.stamp.length > delta.stampLength ? traffic.stamp.subarray(0, delta.stampLength) : traffic.stamp);
    delta.stampIds.forEach((id, i) => (stamp[id] = delta.stampTicks[i] ?? 0));
  }
  const blend = delta.blend ?? { blendAge: traffic.blendAge, blendFrom: traffic.blendFrom };
  if (delta.landed) return { stamp, ...blend, ...delta.landed };
  const factors = delta.factors ?? {};
  const p = delta.parts;
  if (!p) return { ...traffic, stamp, ...blend, ...factors };
  const { volume, freight, time, routed, routedEarlier, routedEarliest, spill } = traffic;
  // Empty before a landing sized it (M5.7-12): the sim's is too, since a landing that sizes it sends it whole.
  const spilled = spill.length >= p.size;
  const segs = p.size / TRAFFIC_FIGURES;
  let at = 0;
  for (const part of p.landed) {
    for (let seg = part; seg < segs; seg += p.parts) {
      const to = seg * TRAFFIC_FIGURES;
      volume.set(p.volume.subarray(at, at + TRAFFIC_FIGURES), to);
      freight.set(p.freight.subarray(at, at + TRAFFIC_FIGURES), to);
      time.set(p.time.subarray(at, at + TRAFFIC_FIGURES), to);
      routed.set(p.routed.subarray(at, at + TRAFFIC_FIGURES), to);
      routedEarlier.set(p.routedEarlier.subarray(at, at + TRAFFIC_FIGURES), to);
      routedEarliest.set(p.routedEarliest.subarray(at, at + TRAFFIC_FIGURES), to);
      if (spilled) spill.set(p.spill.subarray(at, at + TRAFFIC_FIGURES), to);
      at += TRAFFIC_FIGURES;
    }
  }
  return { ...traffic, stamp, ...blend, ...factors, ...(p.zones ?? {}) };
}

/**
 * Null when `delta` is a traffic delta a client can apply, or what is wrong
 * with it. With `current`, the traffic the client holds, the parts of a
 * landing must also fit its arrays.
 */
export function checkTrafficDelta(delta: unknown, tick: number, current?: Readonly<TrafficState>): string | null {
  if (typeof delta !== "object" || delta === null) return "it is not an object";
  const { stampLength, stampIds, stampTicks, landed, parts, blend, factors } = delta as Record<string, unknown>;
  if (!Number.isSafeInteger(stampLength) || (stampLength as number) < 0) return "its stamp length is not a whole number";
  if (!(stampIds instanceof Int32Array) || !(stampTicks instanceof Float64Array) || stampIds.length !== stampTicks.length) return "its stamps are malformed";
  for (const id of stampIds) if (id < 0 || id >= (stampLength as number)) return "a stamp's id is out of range";
  for (const s of stampTicks) if (!Number.isSafeInteger(s) || s < 0 || s > tick) return "a stamp is not a tick up to this one";
  if (landed !== undefined && parts !== undefined) return "it has both a whole landing and parts of one";
  if (blend !== undefined) {
    if (typeof blend !== "object" || blend === null) return "its blend is not an object";
    const b = blend as Record<string, unknown>;
    const problem = blendProblem(b["blendAge"], b["blendFrom"], tick);
    if (problem !== null) return problem;
  }
  if (factors !== undefined) {
    if (typeof factors !== "object" || factors === null) return "its junctions' factors are not an object";
    const f = factors as Record<string, unknown>;
    const problem = factorsProblem(f["junctionFactor"], f["routedFactor"]);
    if (problem !== null) return problem;
  }
  // A whole landing's figures may come before `from` moves, while a city's first landing is landing in parts (#592).
  if (landed !== undefined) return checkTraffic({ stamp: new Float64Array(0), ...noBlendAge(), ...(landed as object) }, tick, true);
  if (parts === undefined) return null;
  return checkPartsDelta(parts, tick, current);
}

/** What is wrong with the parts of a landing in a traffic delta, or null. */
function checkPartsDelta(value: unknown, tick: number, current: Readonly<TrafficState> | undefined): string | null {
  if (typeof value !== "object" || value === null) return "its parts are not an object";
  const p = value as Record<string, unknown>;
  const { parts, landed, size, zones } = p;
  if (!Number.isSafeInteger(parts) || (parts as number) < 1) return "its number of parts is not a whole number of at least 1";
  if (!(landed instanceof Int32Array) || landed.length === 0) return "its parts landed are malformed";
  for (let i = 0; i < landed.length; i++) {
    const part = landed[i] as number;
    if (part < 0 || part >= (parts as number) || (i > 0 && part <= (landed[i - 1] as number))) return "its parts landed are not ascending parts of the landing";
  }
  if (!Number.isSafeInteger(size) || (size as number) < 0 || (size as number) % TRAFFIC_FIGURES !== 0) return "its figures' length is not whole segments";
  if (current && current.volume.length !== size) return "its parts do not fit the figures held";
  const segs = (size as number) / TRAFFIC_FIGURES;
  let count = 0;
  for (const part of landed) count += partSegments(segs, part, parts as number);
  for (const key of PER_PERIOD) {
    const array = p[key];
    if (key === "spill" ? !(array instanceof Uint16Array) : !(array instanceof Float64Array)) return `its parts' ${key} is not a ${key === "spill" ? "Uint16Array" : "Float64Array"}`;
    const figures = array as Float64Array | Uint16Array;
    if (figures.length !== count * TRAFFIC_FIGURES) return `its parts' ${key} is not the figures of their segments`;
    if (figures instanceof Float64Array && !finiteFigures(figures)) return `its parts' ${key} holds a figure that is not a finite number of at least 0`;
  }
  if (zones === undefined) return null;
  if (typeof zones !== "object" || zones === null) return "its zones' figures are not an object";
  const empty = new Float64Array(0);
  return checkTraffic({ stamp: empty, volume: empty, freight: empty, time: empty, routed: empty, routedEarlier: empty, routedEarliest: empty, spill: new Uint16Array(0), ...noBlendAge(), ...(zones as object) }, tick, true);
}
