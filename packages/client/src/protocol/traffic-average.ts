// The traffic overlay's average (M5.7-02, PRD "Traffic fixes in the
// client"): for each road segment, period and direction, the average of the
// cars of the last few game days, and the step of `TRAFFIC_SCALE` the
// overlay colours it in. A road near a step's edge flipped from one game
// day to the next when the overlay coloured by the day's figures alone.
//
// The figures come from the mirror's copy of the city. Each landing of an
// assignment (a new `traffic.from`) adds one day to the periods its job
// routed, `landedPeriods`, and nothing to the rest: midday and night are
// routed on alternate days (#569). A segment a command touched since the
// last landing, by the stamp the sim keeps for it, starts again, so a road
// built, split or restyled, or an id handed to another road, never carries
// the old road's days. A new copy of the city, as a snapshot brings,
// starts everything again from the figures it holds: the average is the
// page's, never state (CLAUDE.md rule 8), and a reload loses it.
//
// The days sit in a ring per segment and period, beside a running sum, all
// typed arrays indexed by segment id: five days of four periods and two
// directions is 40 floats a segment, under 5 MB on the 30,000 segment city.

import { TRAFFIC_DIRECTIONS, TRAFFIC_PERIODS, isRoadSegment, landedPeriods, trafficCapacity, trafficHolds, trafficIndex, trafficStamp, type SimState } from "@city-council/sim";
import { TRAFFIC_SCALE, type TrafficStep } from "../render/config";
import { trafficRatio, trafficStep } from "../render/traffic-colours";

/**
 * The index in `steps` of the step a road at volume over capacity `ratio`
 * is shown in, when it was shown in step `current`, -1 for none yet: it
 * moves up only to a step whose start `ratio` is past by `margin`, and down
 * only to one whose end `ratio` is under by `margin`, so a road whose
 * average sits on an edge keeps the colour it has.
 */
export function stepWithMargin(ratio: number, current: number, margin: number = TRAFFIC_SCALE.average.margin, steps: readonly TrafficStep[] = TRAFFIC_SCALE.steps): number {
  const plain = steps.indexOf(trafficStep(ratio, steps));
  if (current < 0 || current >= steps.length || plain === current) return plain;
  let at = plain;
  if (plain > current) {
    // Up: the highest step whose start the ratio is clearly past, no lower than the one it was in.
    while (at > current && ratio < (steps[at]?.from ?? 0) + margin) at--;
  } else {
    // Down: the lowest step whose end the ratio is clearly under, no higher than the one it was in.
    while (at < current && ratio >= (steps[at + 1]?.from ?? Infinity) - margin) at++;
  }
  return at;
}

const P = TRAFFIC_PERIODS;
const D = TRAFFIC_DIRECTIONS;

export class TrafficAverage {
  readonly days: number;
  private readonly margin: number;
  /** The copy of the city the figures below came from, and the `traffic.from` last added. */
  private seen: Readonly<SimState> | null = null;
  private from = -1;
  /** Segment ids the arrays have room for. */
  private room = 0;
  /** By segment, period, day slot and direction: cars that day. */
  private ring = new Float32Array(0);
  /** By segment, period and direction: the sum of the days in the ring. */
  private sum = new Float64Array(0);
  /** By segment and period: days in the ring, and the slot the next goes in. */
  private count = new Uint8Array(0);
  private head = new Uint8Array(0);
  /** By segment, period and direction: the index of the step it is shown in, -1 for none. */
  private shown = new Int8Array(0);
  /** By segment: the stamp it had when its days were last added. */
  private stamps = new Float64Array(0);

  constructor(days: number = TRAFFIC_SCALE.average.days, margin: number = TRAFFIC_SCALE.average.margin) {
    if (!Number.isInteger(days) || days < 1 || days > 255) throw new Error(`days must be a whole number from 1 to 255, not ${days}`);
    this.days = days;
    this.margin = margin;
  }

  /**
   * Takes in what changed on `state` since the last call: a landing adds a
   * day to the periods its job routed, a new copy of the city starts again
   * from the figures it holds. True when anything was added.
   */
  observe(state: Readonly<SimState>): boolean {
    const traffic = state.traffic;
    if (state !== this.seen || traffic.from < this.from) {
      this.clear();
      this.seen = state;
      if (traffic.from < 0) return false;
      // The figures the city holds: one day for each period any job has
      // routed, but not for a period of a segment touched since the job that
      // last routed it began, which a later landing zeroed and has not routed yet.
      const periods: number[] = [];
      for (let p = 0; p < P; p++) if ((traffic.periodFrom[p] ?? -1) >= 0) periods.push(p);
      this.add(state, periods);
      this.from = traffic.from;
      return true;
    }
    if (traffic.from === this.from) return false;
    // The periods every job that landed since the last call routed: two
    // landings that came in one delta, as at 4x on a busy page, add one day
    // between them, and each period either routed gets it.
    const periods = landedPeriods(traffic);
    for (let p = 0; p < P; p++) if (!periods.includes(p) && (traffic.periodFrom[p] ?? -1) > this.from) periods.push(p);
    this.add(state, periods);
    this.from = traffic.from;
    return true;
  }

  /** Forgets every day. */
  clear(): void {
    this.seen = null;
    this.from = -1;
    this.count.fill(0);
    this.head.fill(0);
    this.sum.fill(0);
    this.shown.fill(-1);
    this.stamps.fill(0);
  }

  /** The average cars on segment `seg` in `period` driving it in `dir` over the days kept, or null with none. */
  volume(seg: number, period: number, dir: number): number | null {
    if (seg < 0 || seg >= this.room) return null;
    const c = this.count[seg * P + period] ?? 0;
    return c > 0 ? (this.sum[(seg * P + period) * D + dir] ?? 0) / c : null;
  }

  /** The days the average of segment `seg` in `period` is over. */
  daysKept(seg: number, period: number): number {
    return seg >= 0 && seg < this.room ? (this.count[seg * P + period] ?? 0) : 0;
  }

  /** The step segment `seg` is shown in for `period` and `dir`, or null with no days kept. */
  step(seg: number, period: number, dir: number): TrafficStep | null {
    if (seg < 0 || seg >= this.room || (this.count[seg * P + period] ?? 0) === 0) return null;
    return TRAFFIC_SCALE.steps[this.shown[(seg * P + period) * D + dir] ?? -1] ?? null;
  }

  /** The step's index, as `step`, or -1. For the colouring loop, which reads it for every segment. */
  stepIndex(seg: number, period: number, dir: number): number {
    if (seg >= this.room || (this.count[seg * P + period] ?? 0) === 0) return -1;
    return this.shown[(seg * P + period) * D + dir] ?? -1;
  }

  /** Adds a day of `periods` for every road segment whose figures hold, a segment touched since its last day first starting again. */
  private add(state: Readonly<SimState>, periods: readonly number[]): void {
    const segments = state.roads.segFlags.length;
    this.grow(segments);
    const traffic = state.traffic;
    const volume = traffic.volume;
    const days = this.days;
    for (let seg = 0; seg < segments; seg++) {
      const stamp = trafficStamp(traffic, seg);
      if (stamp !== this.stamps[seg]) {
        this.forget(seg);
        this.stamps[seg] = stamp;
      }
      if (periods.length === 0 || !isRoadSegment(state.roads, seg) || !trafficHolds(traffic, seg)) continue;
      for (const p of periods) {
        // A period last routed by a job that began before the segment's stamp holds no figures of its own: the landing zeroed it.
        if (stamp >= (traffic.periodFrom[p] ?? -1)) continue;
        const key = seg * P + p;
        const c = this.count[key] ?? 0;
        const slot = this.head[key] ?? 0;
        for (let dir = 0; dir < D; dir++) {
          const at = (key * days + slot) * D + dir;
          const k = key * D + dir;
          let sum = this.sum[k] ?? 0;
          if (c === days) sum -= this.ring[at] ?? 0;
          this.ring[at] = volume[trafficIndex(seg, p, dir)] ?? 0;
          // The stored, rounded figure, so the sum takes back exactly what it added.
          sum += this.ring[at] ?? 0;
          this.sum[k] = sum > 0 ? sum : 0;
        }
        const n = c < days ? c + 1 : days;
        this.count[key] = n;
        this.head[key] = (slot + 1) % days;
        for (let dir = 0; dir < D; dir++) {
          const k = key * D + dir;
          const ratio = trafficRatio((this.sum[k] ?? 0) / n, trafficCapacity(state.roads, seg, p, dir));
          this.shown[k] = stepWithMargin(ratio, this.shown[k] ?? -1, this.margin);
        }
      }
    }
  }

  /** Forgets segment `seg`'s days in every period. */
  private forget(seg: number): void {
    for (let p = 0; p < P; p++) {
      const key = seg * P + p;
      this.count[key] = 0;
      this.head[key] = 0;
      for (let dir = 0; dir < D; dir++) {
        this.sum[key * D + dir] = 0;
        this.shown[key * D + dir] = -1;
      }
    }
  }

  /** Room for `segments` ids, keeping what is there. */
  private grow(segments: number): void {
    if (segments <= this.room) return;
    const room = Math.max(segments, Math.ceil(this.room * 1.5), 1024);
    const keep = <T extends Float32Array | Float64Array | Uint8Array | Int8Array>(old: T, size: number, make: (n: number) => T, fill = 0): T => {
      const out = make(size);
      if (fill !== 0) out.fill(fill);
      out.set(old);
      return out;
    };
    this.ring = keep(this.ring, room * P * this.days * D, (n) => new Float32Array(n));
    this.sum = keep(this.sum, room * P * D, (n) => new Float64Array(n));
    this.count = keep(this.count, room * P, (n) => new Uint8Array(n));
    this.head = keep(this.head, room * P, (n) => new Uint8Array(n));
    this.shown = keep(this.shown, room * P * D, (n) => new Int8Array(n), -1);
    this.stamps = keep(this.stamps, room, (n) => new Float64Array(n));
    this.room = room;
  }
}
