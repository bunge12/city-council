// The traffic layer's two loops (#620), made in code: cars going by at speed,
// and cars idling in a jam. Each car is an engine, harmonics of its firing
// rate with a little roughness from firing to firing, and, going by, the
// whine of its tyres (#756), with a level, a brightness and a pitch that
// follow where it is. The numbers are in config.ts (`TRAFFIC_SOUND`).
//
// The loops are drawn from a fixed seed, so they are the same every time
// and a test can render them and look at them. Every car is added in with its
// sample index wrapped round the loop's length, so a car still going by at the
// end is heard at the start and the loop has no seam.

import { TRAFFIC_SOUND } from "./config";

const T = TRAFFIC_SOUND;
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** A small seeded random number generator (mulberry32): numbers from 0 to 1. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (random: () => number, range: readonly [number, number]): number => range[0] + (range[1] - range[0]) * random();

/** A car going by: closest at `at` seconds into the loop, `distance` metres away, at `speed` m/s, its engine at `rpm`. */
export interface PassBy {
  at: number;
  distance: number;
  speed: number;
  rpm: number;
  wobbleHz: number;
}

/** A car in a jam, `distance` metres away, idling at `idleRpm` and pulling away once a loop from `revAt` seconds, up to `revRpm`. */
export interface Idler {
  distance: number;
  idleRpm: number;
  revRpm: number;
  revAt: number;
}

/** The cars going by in one loop of the flowing traffic, each group spread over the loop with a little give. */
export function flowCars(seed: number = T.seed): PassBy[] {
  const random = seeded(seed);
  const cars: PassBy[] = [];
  for (const group of [T.flow.near, T.flow.far]) {
    for (let i = 0; i < group.count; i++) {
      cars.push({
        at: ((i + 0.15 + 0.7 * random()) / group.count) * T.flow.loopSeconds,
        distance: between(random, group.distance),
        speed: between(random, group.speed),
        rpm: between(random, T.engine.rpm),
        wobbleHz: between(random, T.engine.wobble.hz),
      });
    }
  }
  return cars;
}

/** The cars in one loop of the jam, each pulling away at its own time. */
export function jamCars(seed: number = T.seed + 1): Idler[] {
  const random = seeded(seed);
  const cars: Idler[] = [];
  for (let i = 0; i < T.jam.count; i++) {
    cars.push({
      distance: between(random, T.jam.distance),
      idleRpm: between(random, T.jam.idleRpm),
      revRpm: between(random, T.jam.revRpm),
      revAt: ((i + 0.2 + 0.6 * random()) / T.jam.count) * T.jam.loopSeconds,
    });
  }
  return cars;
}

/**
 * How much higher than its engine a car sounds `x` metres along its lane
 * from the point nearest the listener, `distance` metres off, at `speed` m/s:
 * above 1 coming (x below 0), below 1 going.
 */
export function doppler(x: number, distance: number, speed: number, soundSpeed: number = T.soundSpeed): number {
  const r = Math.sqrt(x * x + distance * distance);
  const away = r > 0 ? (speed * x) / r : 0;
  return soundSpeed / (soundSpeed + away);
}

/** A car's level `r` metres away, 1 at `nearMetres` and closer. */
export function levelAt(r: number): number {
  return T.nearMetres / Math.max(T.nearMetres, r);
}

/** The low-pass cut-off, Hz, for a car `r` metres away: bright close in, dull far off. */
export function cutoffAt(r: number): number {
  return Math.max(T.cutoff.far, T.cutoff.near * levelAt(r));
}

/** The firing rate, Hz, of an engine at `rpm`. */
export const firingHz = (rpm: number): number => (rpm / 60) * T.engine.firingsPerRev;

const TABLE = 1024;
/** Samples the loops' work goes in between yields: the noise table, normalising, and (as `SLICE_BLOCKS` blocks) each car. */
const CHUNK = 4096;
/** One cycle of the engine's harmonics, starting at zero so a change of roughness at the cycle's start does not click. One extra sample to read past the end. */
let engineTable_: Float32Array | null = null;
function engineTable(): Float32Array {
  if (engineTable_) return engineTable_;
  const table = new Float32Array(TABLE + 1);
  let most = 0;
  for (let i = 0; i <= TABLE; i++) {
    let v = 0;
    T.engine.harmonics.forEach((a, k) => {
      v += a * Math.sin((2 * Math.PI * (k + 1) * i) / TABLE);
    });
    table[i] = v;
    most = Math.max(most, Math.abs(v));
  }
  for (let i = 0; i <= TABLE; i++) table[i] = (table[i] ?? 0) / most;
  engineTable_ = table;
  return table;
}

/** Samples of white noise every car reads its tyres from, a power of two. */
const NOISE = 1 << 17;
let noiseTable_: Float32Array | null = null;
let noiseMaking: Generator<void, Float32Array> | null = null;

/** The noise table, a slice of `CHUNK` samples at a time. Made on first use, not when the module loads, so a page that never plays the traffic never makes it. */
function* makeNoise(): Generator<void, Float32Array> {
  const random = seeded(T.seed + 4);
  const table = new Float32Array(NOISE);
  for (let from = 0; from < NOISE; from += CHUNK) {
    const to = Math.min(NOISE, from + CHUNK);
    for (let i = from; i < to; i++) table[i] = random() * 2 - 1;
    if (to < NOISE) yield;
  }
  return table;
}

/** Makes what is left of the noise table a slice at a time. */
function* noiseSlices(): Generator<void, Float32Array> {
  if (noiseTable_) return noiseTable_;
  noiseMaking ??= makeNoise();
  noiseTable_ = yield* noiseMaking;
  noiseMaking = null;
  return noiseTable_;
}

/** The noise table, made now if it was not made a slice at a time. */
function noiseTable(): Float32Array {
  return noiseTable_ ?? drain(noiseSlices());
}

/** What one car sounds like at a moment: engine level and pitch, tyre level, brightness. */
interface Moment {
  engine: number;
  hz: number;
  tyres: number;
  cutoff: number;
  /** Pitch, Hz, of the tyres' whine. */
  tyreHz: number;
}

/** Samples between updates of a car's level, pitch and brightness. Short enough not to be heard as steps. */
const BLOCK = 32;
/** Blocks a car adds before the work stops for the frame, when the loops are made a little each frame. */
const SLICE_BLOCKS = CHUNK / BLOCK;

/** Where one car's sound has got to, carried from one slice of work to the next. */
interface CarState {
  out: Float32Array;
  rate: number;
  roughness: number;
  random: () => number;
  at: (t: number) => Moment;
  /** The next sample to add, counted from the loop's start (it may lie outside the loop), and where it goes in `out`. */
  s: number;
  w: number;
  ni: number;
  phase: number;
  rough: number;
  /** The cylinder that fires next. */
  cylinder: number;
  lp1: number;
  lp2: number;
  wLow: number;
  wBand: number;
  now: Moment;
}

/**
 * Adds one car to `out`, at `rate` samples a second, from `from` to `to`
 * seconds into the loop (either may lie outside it: the index wraps). `at`
 * gives the car at a moment; `roughness` how uneven its firings are. Yields
 * every `SLICE_BLOCKS` blocks, so the work can be spread over frames.
 */
function* addCar(out: Float32Array, rate: number, from: number, to: number, roughness: number, random: () => number, at: (t: number) => Moment): Generator<void, void> {
  const n = out.length;
  const first = Math.floor(from * rate);
  const last = Math.ceil(to * rate);
  const car: CarState = {
    out,
    rate,
    roughness,
    random,
    at,
    s: first,
    w: ((first % n) + n) % n,
    // Each car reads the shared noise from its own place in it.
    ni: Math.floor(random() * NOISE),
    phase: random(),
    rough: 1,
    cylinder: 0,
    lp1: 0,
    lp2: 0,
    wLow: 0,
    wBand: 0,
    now: at(first / rate),
  };
  for (;;) {
    addBlocks(car, Math.min(last, car.s + SLICE_BLOCKS * BLOCK));
    if (car.s >= last) return;
    yield;
  }
}

/** Adds `car` to its loop up to sample `until`. A plain function, not a generator, so the engine optimises its loop. */
function addBlocks(car: CarState, until: number): void {
  const { out, rate, roughness, random, at } = car;
  const n = out.length;
  const table = engineTable();
  const noise = noiseTable();
  const cylinders = T.engine.cylinders;
  let { w, ni, phase, rough, cylinder, lp1, lp2, wLow, wBand, now } = car;
  const damping = 1 / T.tyres.q;
  let s = car.s;
  for (; s < until; s += BLOCK) {
    const next = at((s + BLOCK) / rate);
    const k = 1 - Math.exp((-2 * Math.PI * now.cutoff) / rate);
    const step = now.hz / rate;
    // The whine's band-pass (a state-variable filter), tuned once a block.
    const tune = 2 * Math.sin((Math.PI * Math.min(now.tyreHz, rate / 6)) / rate);
    const end = Math.min(until, s + BLOCK);
    // Levels move in a straight line across the block, so they do not step.
    let engine = now.engine;
    let tyres = now.tyres;
    const dEngine = (next.engine - now.engine) / BLOCK;
    const dTyres = (next.tyres - now.tyres) / BLOCK;
    for (let i = s; i < end; i++) {
      phase += step;
      if (phase >= 1) {
        phase -= 1;
        cylinder = (cylinder + 1) % cylinders.length;
        rough = 1 + (cylinders[cylinder] as number) + roughness * (random() * 2 - 1);
      }
      const p = phase * TABLE;
      const j = p | 0;
      const a = table[j] as number;
      const e = a + ((table[j + 1] as number) - a) * (p - j);
      const white = noise[ni] as number;
      ni = (ni + 1) & (NOISE - 1);
      wLow += tune * wBand;
      wBand += tune * (white - wLow - damping * wBand);
      lp1 += k * (e * engine * rough + wBand * tyres - lp1);
      lp2 += k * (lp1 - lp2);
      out[w] = (out[w] as number) + lp2;
      if (++w === n) w = 0;
      engine += dEngine;
      tyres += dTyres;
    }
    now = next;
  }
  Object.assign(car, { s, w, ni, phase, rough, cylinder, lp1, lp2, wLow, wBand, now });
}

/** Scales `data` to the loops' RMS level, kept under their peak: one pass to measure it, one to scale it, each `CHUNK` samples a slice. */
function* normalise(data: Float32Array): Generator<void, void> {
  let sum = 0;
  let most = 0;
  for (let from = 0; from < data.length; from += CHUNK) {
    const to = Math.min(data.length, from + CHUNK);
    for (let i = from; i < to; i++) {
      const v = data[i] as number;
      sum += v * v;
      most = Math.max(most, Math.abs(v));
    }
    yield;
  }
  if (sum <= 0) return;
  const rms = Math.sqrt(sum / data.length);
  const scale = Math.min(T.rms / rms, T.peak / most);
  for (let from = 0; from < data.length; from += CHUNK) {
    const to = Math.min(data.length, from + CHUNK);
    for (let i = from; i < to; i++) data[i] = (data[i] as number) * scale;
    yield;
  }
}

/** Runs `work` to its end at once. */
function drain<R>(work: Generator<void, R>): R {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/** The loop of cars going by at speed, `seconds` long at `rate` samples a second. */
export function renderFlow(rate: number = T.renderRate, cars: readonly PassBy[] = flowCars(), seconds: number = T.flow.loopSeconds): Float32Array {
  return drain(flowLoop(rate, cars, seconds));
}

/** The loop of cars idling in a jam, `seconds` long at `rate` samples a second. */
export function renderJam(rate: number = T.renderRate, cars: readonly Idler[] = jamCars(), seconds: number = T.jam.loopSeconds): Float32Array {
  return drain(jamLoop(rate, cars, seconds));
}

function* flowLoop(rate: number, cars: readonly PassBy[], length: number): Generator<void, Float32Array> {
  const out = new Float32Array(Math.max(2, Math.floor(rate * length)));
  const random = seeded(T.seed + 2);
  for (const car of cars) {
    // Heard while closer than this.
    const reach = T.nearMetres / T.quietest;
    if (car.distance >= reach) continue;
    const half = Math.sqrt(reach * reach - car.distance * car.distance) / car.speed;
    const hz = firingHz(car.rpm);
    const tyres = T.tyres.level * (car.speed / T.tyres.speed);
    const whine = T.tyres.hz * (car.speed / T.tyres.speed);
    yield* addCar(out, rate, car.at - half, car.at + half, T.engine.roughness, random, (t) => {
      const x = car.speed * (t - car.at);
      const r = Math.sqrt(x * x + car.distance * car.distance);
      // The level fades to nothing at the edge of the window, so a car does not start or stop with a click.
      const edge = clamp01((reach - r) / (reach * 0.2));
      const near = levelAt(r);
      const level = near * edge;
      const shift = doppler(x, car.distance, car.speed);
      const wobble = 1 + T.engine.wobble.depth * Math.sin(2 * Math.PI * car.wobbleHz * t);
      return { engine: level, tyres: near ** T.tyres.falloff * edge * tyres, hz: hz * wobble * shift, cutoff: cutoffAt(r), tyreHz: whine * shift };
    });
    // Each car starts a slice of its own, so no slice runs on into the next car's.
    yield;
  }
  yield* normalise(out);
  return out;
}

/** How far an idling car has pulled away, 0 to 1, `t` seconds after it starts to. */
export function revShare(t: number): number {
  const { rise, hold, fall } = T.jam;
  if (t <= 0) return 0;
  if (t < rise) {
    const u = t / rise;
    return u * u * (3 - 2 * u);
  }
  if (t < rise + hold) return 1;
  if (t < rise + hold + fall) {
    const u = 1 - (t - rise - hold) / fall;
    return u * u * (3 - 2 * u);
  }
  return 0;
}

function* jamLoop(rate: number, cars: readonly Idler[], length: number): Generator<void, Float32Array> {
  const out = new Float32Array(Math.max(2, Math.floor(rate * length)));
  // The loop's length as made, a whole number of samples, so the revs wrap exactly where the loop does.
  const seconds = out.length / rate;
  const random = seeded(T.seed + 3);
  const fade = T.jam.seam;
  for (const car of cars) {
    const level = levelAt(car.distance);
    // A car in a jam is heard the whole loop, so its sound runs a little past a loop's length, fading in at the start and out at the end; the two ends overlap, wrapped round, and cross-fade. It starts and ends while the car idles.
    const start = car.revAt + T.jam.rise + T.jam.hold + T.jam.fall;
    const end = start + seconds + fade;
    // Measured from the car's rev, round the loop, so the loop is seamless.
    const revAt = (t: number): number => revShare((((t - car.revAt) % seconds) + seconds) % seconds);
    const hzAt = (t: number): number => firingHz(car.idleRpm + (car.revRpm - car.idleRpm) * revAt(t));
    // The engine turns a whole number of times a loop, so where the two ends overlap they are in step and cross-fade without a dip. Counted block by block, as addCar steps its pitch.
    let cycles = 0;
    const first = Math.floor(start * rate);
    for (let i = 0; i < out.length; i += BLOCK) cycles += (hzAt((first + i) / rate) * Math.min(BLOCK, out.length - i)) / rate;
    const inStep = Math.max(1, Math.round(cycles)) / cycles;
    yield* addCar(out, rate, start, end, T.jam.roughness, random, (t) => {
      const rev = revAt(t);
      // A straight cross-fade, for the two ends are the same engine in step.
      const ends = clamp01(Math.min(t - start, end - t) / fade);
      return {
        engine: ends * level * (T.jam.idle + (1 - T.jam.idle) * rev),
        // A car pulling away a few metres is too slow for its tyres to be heard.
        tyres: 0,
        tyreHz: T.tyres.hz,
        hz: hzAt(t) * inStep,
        cutoff: T.jam.cutoff[0] + (T.jam.cutoff[1] - T.jam.cutoff[0]) * rev,
      };
    });
    yield;
  }
  yield* normalise(out);
  return out;
}

/** How loud each copy of the flowing loop and the jam's loop play, together at one level: their squares add to 1. */
export interface TrafficMix {
  copies: number[];
  jam: number;
}

/** The mix for `cars` drawn on screen on roads at `load` times their capacity on average. */
export function trafficMix(cars: number, load: number): TrafficMix {
  const jam = clamp01((load - T.jam.from) / (T.jam.full - T.jam.from));
  const flow = 1 - (1 - T.jam.flowAtJam) * jam;
  const copies = T.flow.copies.map((c, i) => (i === 0 ? 1 : clamp01((cars - c.from) / T.flow.ramp)) * flow);
  let sum = jam * jam;
  for (const c of copies) sum += c * c;
  const norm = Math.sqrt(sum);
  return { copies: copies.map((c) => c / norm), jam: jam / norm };
}

/** The two loops, at `TRAFFIC_SOUND.renderRate`. */
export interface TrafficLoops {
  flow: Float32Array;
  jam: Float32Array;
}

/** The loops being made, a little each frame, and the loops once made. Made once a page: they are the same every time. */
let making: Generator<void, TrafficLoops> | null = null;
let made: TrafficLoops | null = null;

function* makeLoops(): Generator<void, TrafficLoops> {
  engineTable();
  yield;
  yield* noiseSlices();
  yield;
  const flow = yield* flowLoop(T.renderRate, flowCars(), T.flow.loopSeconds);
  const jam = yield* jamLoop(T.renderRate, jamCars(), T.jam.loopSeconds);
  return { flow, jam };
}

/** Forgets the loops made and half made, so a test can watch them made from the start. */
export function forgetTrafficLoops(): void {
  made = null;
  making = null;
}

/**
 * Makes up to `slices` more slices of the traffic's loops, stopping once
 * `ms` milliseconds have gone, so making them all (50 to 150 ms of work, by
 * how warm the code is) is spread over frames. A slice is at most `CHUNK`
 * samples of work: a few tenths of a millisecond once warm, up to several
 * milliseconds while the engine first compiles it. Returns the loops once
 * they are made, else null.
 */
export function makeTrafficLoops(slices: number = 1, ms: number = Infinity): TrafficLoops | null {
  if (made) return made;
  making ??= makeLoops();
  // The clock only decides how much is made this frame, never what: the loops come out the same however it is split.
  const from = Number.isFinite(ms) ? performance.now() : 0;
  for (let i = 0; i < slices; i++) {
    if (i > 0 && Number.isFinite(ms) && performance.now() - from >= ms) return null;
    let step: IteratorResult<void, TrafficLoops>;
    try {
      step = making.next();
    } catch (error) {
      // A generator that threw is finished: start again from nothing next time.
      making = null;
      throw error;
    }
    if (step.done) {
      made = step.value;
      making = null;
      return made;
    }
  }
  return null;
}
