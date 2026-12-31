// Fares and the buses' running cost (M6-12, PRD "M4 Economy" and "M6
// Public transport: buses").
//
// The city has one fare, whole cents a trip however many lines the trip
// rides, set by the player with `SetFare` from 0 to `transit.fare.maxMultiple`
// times the default in economy.json. It lives in the budget, beside the tax
// rates. The assignment job copies it on its start tick and the split turns
// it into minutes by each wealth band's value of time (traffic/modes.ts), so
// a dearer fare loses riders, the poorest first.
//
// On each day's first tick, with the upkeep:
//
// - The fares: the last landing's trips by bus a day (`state.busTrips`,
//   whole thousandths of a person, commutes both ways and shopping) times
//   the fare, onto the transit fares line. The day's figure is the exact
//   daily share of the same figure for a year (`dailyShare`), so no
//   fraction of a dollar is kept between days.
// - The running cost: each running line's buses times `transit.busPerDay`,
//   whole dollars, and the day's share of every stop's yearly upkeep, onto
//   the transit operating line. A line that does not run, with fewer than
//   two different stops, costs nothing for its buses. A stop costs its
//   upkeep whether a line calls at it or not.
// - Each line's own figures for the month, kept beside the ledger for the
//   line panel: its buses' cost, and its share of the day's fares by its
//   riders (`chargeLines`). They add up to the two ledger lines, less the
//   stops' upkeep.
//
// Only whole numbers, products and one floored division (CLAUDE.md rule 6).

import { TIME_BALANCE, yearDays } from "../calendar";
import type { SimState } from "../state";
import { isLine, lineRunning } from "../transit/lines";
import { stopCount } from "../transit/stops";
import { ECONOMY } from "./balance";
import { addLineMoney, dailyShare, moveMoney } from "./budget";

/** Whole thousandths of a person a trip by bus is counted in (transit/bus-trips.ts), times the cents in a dollar. */
const THOUSANDTH_CENTS = 1000 * 100;

/** The trips by bus a day the last landing found, in whole thousandths of a person. */
export function busTripsPerDay(state: Pick<SimState, "busTrips">): number {
  let sum = 0;
  for (const people of state.busTrips.people) sum += people;
  return sum;
}

/**
 * What the fares take in a year, whole dollars, at the trips by bus a day
 * of the last landing and the fare in state: floor(trips × fare × days / 100,000),
 * trips in thousandths and the fare in cents. 0 at a fare of 0.
 */
export function faresPerYear(state: Pick<SimState, "busTrips" | "budget">): number {
  const fare = state.budget.fare;
  if (fare <= 0) return 0;
  return Math.floor((busTripsPerDay(state) * fare * yearDays()) / THOUSANDTH_CENTS);
}

/** What line `id`'s buses cost a game day to run, whole dollars: its buses times `transit.busPerDay`, or 0 for a line that does not run. */
export function lineCostPerDay(state: Pick<SimState, "lines">, id: number): number {
  if (!lineRunning(state.lines, id)) return 0;
  return (state.lines.buses[id] ?? 0) * ECONOMY.transit.busPerDay;
}

/** What every running line's buses cost a game day, whole dollars. */
export function busesCostPerDay(state: Pick<SimState, "lines">): number {
  let sum = 0;
  for (let id = 0; id < state.lines.flags.length; id++) if (isLine(state.lines, id)) sum += lineCostPerDay(state, id);
  return sum;
}

/** What the city's stops cost a year to keep, whole dollars: each its `stops.upkeepPerYear`. */
export function stopsUpkeepPerYear(state: Pick<SimState, "stops">): number {
  return stopCount(state.stops) * ECONOMY.stops.upkeepPerYear;
}

/**
 * On a day's first tick, moves the day's fares onto the transit fares line
 * and the day's running cost onto the transit operating line, as the header
 * says. Does nothing on any other tick. Runs past the overdraft too: a
 * broke city still runs its buses.
 */
export function chargeTransit(state: SimState): void {
  const perDay = TIME_BALANCE.ticksPerDay;
  if (state.tick % perDay !== 0) return;
  const day = Math.floor(state.tick / perDay) % yearDays();
  const fares = dailyShare(faresPerYear(state), day);
  if (fares !== 0) moveMoney(state, "transitFares", fares);
  const operating = busesCostPerDay(state) + dailyShare(stopsUpkeepPerYear(state), day);
  if (operating !== 0) moveMoney(state, "transitOperating", operating);
  chargeLines(state, fares);
}

/** Line `id`'s riders a day as the last landing put them, whole thousandths, boardings, a rider changing onto it among them. 0 for a line changed since. */
export function lineRidersLanded(state: Pick<SimState, "lines" | "linePaths">, id: number): number {
  const paths = state.linePaths;
  if (id >= paths.from.length || (paths.from[id] ?? -1) < 0 || paths.made[id] !== state.lines.made[id]) return 0;
  return paths.riders[id] ?? 0;
}

/**
 * Puts the day's `fares` and each running line's buses' cost on the lines'
 * own figures for the month (`BudgetState.lineMonth`). A trip pays one fare
 * however many lines it rides, so the fares are shared by each line's
 * riders as the last landing counted them, boardings, a change counted on
 * the line changed onto: line k of n takes floor(F × R(k) / R) less
 * floor(F × R(k - 1) / R), R(k) the riders of the lines up to k, so the
 * shares add up to the day's fares exactly. With no riders on any line,
 * as after the lines that carried them were deleted, the day's fares are
 * on no line.
 */
function chargeLines(state: SimState, fares: number): void {
  const lines = state.lines;
  let riders = 0;
  for (let id = 0; id < lines.flags.length; id++) if (isLine(lines, id)) riders += lineRidersLanded(state, id);
  let before = 0;
  let given = 0;
  for (let id = 0; id < lines.flags.length; id++) {
    if (!isLine(lines, id)) continue;
    let share = 0;
    const r = lineRidersLanded(state, id);
    if (fares > 0 && riders > 0 && r > 0) {
      before += r;
      // Exact while F × R stays below 2^53: a day's fares in dollars times a day's boardings in thousandths.
      const upTo = Math.floor((fares * before) / riders);
      share = upTo - given;
      given = upTo;
    }
    addLineMoney(state.budget, id, share, lineCostPerDay(state, id));
  }
}

// ---- SetFare ----

/** A `SetFare` payload: the fare in whole cents. */
export interface SetFarePayload {
  cents: number;
}

/** The checked payload of a `SetFare`, or why it is refused: whole cents from 0 to the top of the range in economy.json. */
export function farePayload(payload: unknown): SetFarePayload | string {
  if (typeof payload !== "object" || payload === null) return "SetFare needs the fare in cents";
  const { cents } = payload as { cents?: unknown };
  const top = ECONOMY.transit.maxFareCents;
  if (typeof cents !== "number" || !Number.isSafeInteger(cents)) return "SetFare payload.cents must be a whole number of cents";
  if (cents < 0 || cents > top) return `The fare runs from $0.00 to ${dollars(top)}`;
  // -0 is a whole number in range, but a JSON log turns it into 0 and the hash reads the bytes.
  return { cents: cents === 0 ? 0 : cents };
}

/** `cents` as dollars for a reason: 750 as "$7.50". */
function dollars(cents: number): string {
  return `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** Sets the city's fare. The next assignment job's split reads it, and the next day's fares charge it. */
export function setFare(state: SimState, payload: SetFarePayload): void {
  state.budget.fare = payload.cents;
}
