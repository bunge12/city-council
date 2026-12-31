// A full line (M6-10, PRD "M6 Public transport: buses"). A line has a
// capacity, and a line asked to carry more than it can costs its riders
// more waiting on the next pass, so some go back to their cars.
//
// A hop's capacity in a period is the buses that pass in it, the period's
// hours over the line's wait, times the riders a bus carries
// (`modes.bus.capacity`). The buses pass every period at the same wait, so
// the hop and period where the riders over capacity are most are the ones
// with the most riders an hour: the line's load. After each landing, a line
// whose figures came from that job blends the pass's load into what it had,
// at the share the road volumes are blended at (`blendShareOf`), by the
// line's own age: the landings since its buses or its stops last changed,
// as a road change starts the roads' age again. Its crowding
// is that load over the riders its buses carry an hour, at the buses it
// runs now, and a line over 1 waits more: its wait times the factor at its
// crowding on the curve `modes.bus.crowding`, 0 at 1 and below.
//
// So the riders are blended as the cars on a road are, and the extra wait
// follows from them as a road's time follows from its volume: a line near
// its capacity settles as the roads do, and a line given more buses has the
// room for its riders at once, and sheds its extra wait at the next landing.
//
// The next job's search adds the extra wait at every boarding of the line
// (bus-trips.ts), the first and a change. No rider is left at the stop and
// no trip fails. The busiest period sets one extra wait for the whole day,
// because the split is made once a day.
//
// A line changed since the job started keeps what it had, as its paths do
// (`landedLinePaths`): the job's riders are for the line as it was. Flat
// arrays by line id (CLAUDE.md rule 7), replaced, never changed in place.
// Exact arithmetic only (rule 6): the crowding is kept in whole thousandths
// and the extra wait in whole seconds.

import type { SimState } from "../state";
import { PERIODS, TRAFFIC_BALANCE } from "../traffic/balance";
import { MORNING_PEAK, TRAFFIC_PERIODS, blendShareOf } from "../traffic/traffic";
import { LINES_BALANCE, isLine, type LineState } from "./lines";
import type { LinePathState } from "./line-paths";

const P = TRAFFIC_PERIODS;

/** The most landings a line's age counts: the blend reaches its floor long before. */
const OLDEST = 255;

/** Each line's crowding and extra wait, in flat arrays by line id. Replaced, never changed in place. */
export interface LineCrowdState {
  /** The `made` of the line the figures are for (lines.ts), -1 where they are for none. */
  made: Float64Array;
  /** The buses the line ran at the last landing that counted it: a change starts its age again. */
  buses: Uint16Array;
  /** The landings blended into its load since its buses or its stops last changed, up to 255. */
  age: Uint8Array;
  /** Its fullest hop's riders an hour in the busiest period, blended, in whole thousandths of a person. */
  load: Float64Array;
  /** Its load over the riders its buses carry an hour, in whole thousandths. */
  crowding: Float64Array;
  /** The seconds added to its wait at each boarding, whole. */
  extraWait: Float64Array;
}

/** No line is full. */
export function createLineCrowds(): LineCrowdState {
  return lineCrowdsSized(0);
}

/** Room for `n` lines, holding none. */
function lineCrowdsSized(n: number): LineCrowdState {
  return { made: new Float64Array(n).fill(-1), buses: new Uint16Array(n), age: new Uint8Array(n), load: new Float64Array(n), crowding: new Float64Array(n), extraWait: new Float64Array(n) };
}

/** The factor on a line's wait at crowding `crowding`: the curve's points joined by straight lines, 0 up to the first and the last factor past the last. Read from the balance on each call, so a test may change it. */
export function crowdFactor(crowding: number): number {
  const { loads, factors } = TRAFFIC_BALANCE.modes.bus.crowding;
  if (!(crowding > (loads[0] ?? 1))) return factors[0] ?? 0;
  for (let i = 1; i < loads.length; i++) {
    const hi = loads[i] as number;
    if (crowding > hi) continue;
    const lo = loads[i - 1] as number;
    const from = factors[i - 1] as number;
    return from + ((factors[i] as number) - from) * ((crowding - lo) / (hi - lo));
  }
  return factors[factors.length - 1] ?? 0;
}

/** A line's wait from its paths' morning round trip and `buses`, in whole seconds, as `lineWait` reads it. 0 where it drives no hop. */
function waitOf(paths: LinePathState, id: number, buses: number): number {
  const first = paths.hopFirst[id] ?? 0;
  const count = paths.hopCount[id] ?? 0;
  if (count === 0 || buses < 1) return 0;
  let trip = 0;
  for (let h = first; h < first + count; h++) trip += paths.hopTime[h * P + MORNING_PEAK] ?? 0;
  return Math.floor(trip / buses + 0.5);
}

/** Line `id`'s load in the riders `paths` holds for it: its fullest hop's riders an hour in the period where that is most, in whole thousandths of a person. */
export function loadOf(paths: LinePathState, id: number): number {
  const first = paths.hopFirst[id] ?? 0;
  const count = paths.hopCount[id] ?? 0;
  let most = 0;
  for (let p = 0; p < P; p++) {
    const hours = TRAFFIC_BALANCE.periods.hours[PERIODS[p] ?? "morningPeak"];
    for (let h = first; h < first + count; h++) {
      const load = (paths.hopRiders[h * P + p] ?? 0) / hours;
      if (load > most) most = load;
    }
  }
  return Math.floor(most + 0.5);
}

/** The crowding, in whole thousandths, of a line carrying `load` thousandths of a person an hour at a wait of `wait` seconds: 0 where it waits no time. */
export function crowdingAt(load: number, wait: number): number {
  if (wait <= 0) return 0;
  // The riders its buses carry an hour, in thousandths of a person as the load is.
  const capacity = (3600 / wait) * TRAFFIC_BALANCE.modes.bus.capacity.value * 1000;
  return Math.floor((load / capacity) * 1000 + 0.5);
}

/** Whether line `id` holds figures in both `p` and `q` for the same list of stops. */
function sameStops(p: LinePathState, q: LinePathState, id: number): boolean {
  if (id >= p.from.length || id >= q.from.length || (p.from[id] ?? -1) < 0 || (q.from[id] ?? -1) < 0 || p.made[id] !== q.made[id]) return false;
  const n = p.stopCount[id] ?? 0;
  if (n !== q.stopCount[id]) return false;
  const a = p.stopFirst[id] ?? 0;
  const b = q.stopFirst[id] ?? 0;
  for (let i = 0; i < n; i++) if (p.stops[a + i] !== q.stops[b + i]) return false;
  return true;
}

/**
 * Each line's load, crowding and extra wait once a job that started on
 * tick `start` has landed, `paths` the lines' figures as they landed and
 * `heldPaths` those they replaced. A line whose buses or stops changed since
 * the landing before starts its age again. A
 * line that took the job's figures blends its load in and is counted
 * again, a line changed since keeps what it had, and a line deleted, or
 * made again under its id, has none.
 */
export function landedCrowds(lines: LineState, paths: LinePathState, heldPaths: LinePathState, old: LineCrowdState, start: number): LineCrowdState {
  const n = lines.flags.length;
  const out = lineCrowdsSized(n);
  let used = 0;
  for (let id = 0; id < n; id++) {
    if (!isLine(lines, id)) continue;
    const made = lines.made[id] ?? 0;
    const held = id < old.made.length && old.made[id] === made;
    const buses = lines.buses[id] ?? 0;
    if ((paths.from[id] ?? -1) === start && paths.made[id] === made) {
      const was = held ? (old.load[id] ?? 0) : 0;
      const age = held && old.buses[id] === buses && sameStops(paths, heldPaths, id) ? (old.age[id] ?? 0) : 0;
      const load = Math.floor(was + blendShareOf(age) * (loadOf(paths, id) - was) + 0.5);
      const wait = waitOf(paths, id, buses);
      const crowding = crowdingAt(load, wait);
      out.made[id] = made;
      out.buses[id] = buses;
      out.age[id] = Math.min(age + 1, OLDEST);
      out.load[id] = load;
      out.crowding[id] = crowding;
      out.extraWait[id] = Math.floor(wait * crowdFactor(crowding / 1000) + 0.5);
    } else if (held) {
      out.made[id] = made;
      out.buses[id] = old.buses[id] ?? 0;
      out.age[id] = old.age[id] ?? 0;
      out.load[id] = old.load[id] ?? 0;
      out.crowding[id] = old.crowding[id] ?? 0;
      out.extraWait[id] = old.extraWait[id] ?? 0;
    } else continue;
    used = id + 1;
  }
  if (used === n) return out;
  // Up to the last line that holds figures, as the paths are.
  return { made: out.made.slice(0, used), buses: out.buses.slice(0, used), age: out.age.slice(0, used), load: out.load.slice(0, used), crowding: out.crowding.slice(0, used), extraWait: out.extraWait.slice(0, used) };
}

/** By line id of `lines`: the extra wait at each boarding, in seconds, where the figures are for that line, else 0. For the job's input and the trip questions. */
export function lineExtraWaits(lines: LineState, crowds: LineCrowdState): Float64Array {
  const out = new Float64Array(lines.flags.length);
  for (let id = 0; id < out.length && id < crowds.made.length; id++) if (isLine(lines, id) && crowds.made[id] === lines.made[id]) out[id] = crowds.extraWait[id] ?? 0;
  return out;
}

/** Line `id`'s crowding at the last landing that counted it, riders over capacity in its busiest period; 0 where it has none. */
export function lineCrowding(state: Pick<SimState, "lines" | "lineCrowds">, id: number): number {
  const { lines, lineCrowds } = state;
  if (!isLine(lines, id) || id >= lineCrowds.made.length || lineCrowds.made[id] !== lines.made[id]) return 0;
  return (lineCrowds.crowding[id] ?? 0) / 1000;
}

/** The seconds line `id` adds to its wait at each boarding because it is full; 0 where it is not. */
export function lineExtraWait(state: Pick<SimState, "lines" | "lineCrowds">, id: number): number {
  const { lines, lineCrowds } = state;
  if (!isLine(lines, id) || id >= lineCrowds.made.length || lineCrowds.made[id] !== lines.made[id]) return 0;
  return lineCrowds.extraWait[id] ?? 0;
}

/** What line `id` carries against what it can, for a readout. */
export interface LineLoad {
  /** People an hour on its fullest hop in the busiest period, blended over its landings. */
  load: number;
  /** People an hour its buses can carry past a stop. */
  capacity: number;
  /** The one over the other. Over 1 the line is full. */
  crowding: number;
  /** Seconds a full line adds to its wait at each boarding, 0 where it is not. */
  extraWait: number;
}

/**
 * Line `id`'s load against its capacity at the buses it runs now, or null
 * where no landing has counted it. As `lineWait` does, it follows a bus
 * bought or taken off at once: right after a landing it is what
 * `lineCrowding` and `lineExtraWait` hold, and after the buses change it is
 * what the next landing would make of the same riders.
 */
export function lineLoad(state: Pick<SimState, "lines" | "linePaths" | "lineCrowds">, id: number): LineLoad | null {
  const { lines, linePaths, lineCrowds } = state;
  if (!isLine(lines, id) || id >= lineCrowds.made.length || lineCrowds.made[id] !== lines.made[id] || linePaths.made[id] !== lines.made[id]) return null;
  const wait = waitOf(linePaths, id, lines.buses[id] ?? 0);
  if (wait <= 0) return null;
  const load = lineCrowds.load[id] ?? 0;
  const crowding = crowdingAt(load, wait) / 1000;
  return { load: load / 1000, capacity: (3600 / wait) * TRAFFIC_BALANCE.modes.bus.capacity.value, crowding, extraWait: Math.floor(wait * crowdFactor(crowding) + 0.5) };
}

/** Why `value` is not a city's line crowding, or null: typed arrays of the right kinds and one length up to `lines.max`, and whole figures of at least 0. */
export function checkLineCrowds(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return "they are not an object";
  const v = value as Record<string, unknown>;
  const kinds: [keyof LineCrowdState, new (n: number) => unknown][] = [
    ["made", Float64Array],
    ["buses", Uint16Array],
    ["age", Uint8Array],
    ["load", Float64Array],
    ["crowding", Float64Array],
    ["extraWait", Float64Array],
  ];
  if (Object.keys(v).length !== kinds.length) return "they do not have the arrays of the lines' crowding";
  for (const [key, kind] of kinds) if (!(v[key] instanceof kind)) return `their ${key} is not the right kind of typed array`;
  const c = value as LineCrowdState;
  const n = c.made.length;
  if (n > LINES_BALANCE.max) return `they hold ${n} ids, more than ${LINES_BALANCE.max}`;
  if (c.buses.length !== n || c.age.length !== n || c.load.length !== n || c.crowding.length !== n || c.extraWait.length !== n) return "their arrays by line differ in length";
  for (let id = 0; id < n; id++) {
    const made = c.made[id] as number;
    if (!(made === -1 || (Number.isSafeInteger(made) && made >= 0))) return `line ${id}'s figures have no entry its line was made by`;
    for (const figure of [c.load[id], c.crowding[id], c.extraWait[id]] as number[]) if (!(Number.isSafeInteger(figure) && figure >= 0)) return `line ${id}'s figures are not whole numbers of at least 0`;
    if (made === -1 && (c.buses[id] !== 0 || c.age[id] !== 0 || c.load[id] !== 0 || c.crowding[id] !== 0 || c.extraWait[id] !== 0)) return `line ${id} holds no figures but has some`;
  }
  if (n > 0 && c.made[n - 1] === -1) return "they end with a line that holds none";
  return null;
}
