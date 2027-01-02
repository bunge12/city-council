// Traffic, industry and the city hum (M5-20), buses and street life (M6-20). What each layer's level is from
// what is in view, and the one looped source each plays. The view counts
// the cars drawn on screen, the factories on screen and the people round the
// point the camera looks at (main.ts); nothing here asks the sim.
//
// Each layer is a fixed set of sources whose gain and pan follow the view
// (one each for industry, the hum and the buses, a few looped copies for
// traffic and street life), never one sound per car, bus, person or factory, so their cost on the audio thread
// stays flat however busy the city is.

import { ZOOM_BANDS } from "../camera/config";
import { BUS_SOUND, HUM, INDUSTRY_SOUND, STREET_BLEND, STREET_LIFE, TRAFFIC_SOUND } from "./config";
import { levelEnds, panAt } from "./ambience";
import type { SoundContext } from "./engine";
import { streetLoops, streetMix, type StreetMix } from "./street-synth";
import { makeTrafficLoops, trafficMix, type TrafficMix } from "./traffic-synth";

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/**
 * How much of traffic and industry is heard at camera `height`: all of it up
 * to `STREET_BLEND.from`, none at the street band's top, a straight fade
 * between. The hum takes over over the same stretch.
 */
export function streetShare(height: number, bands: { streetBelow: number } = ZOOM_BANDS): number {
  return 1 - clamp01((height - STREET_BLEND.from) / (bands.streetBelow - STREET_BLEND.from));
}

/** The hum's share at camera `height`: none close in, rising as traffic and industry fade, full in the district band, falling to `HUM.city` at the city band. */
export function humShare(height: number, bands: { streetBelow: number; districtBelow: number } = ZOOM_BANDS): number {
  const rise = 1 - streetShare(height, bands);
  const fall = clamp01((height - HUM.fadeFrom) / (bands.districtBelow - HUM.fadeFrom));
  return rise * (1 - (1 - HUM.city) * fall);
}

/**
 * The traffic layer's level with `cars` drawn on screen whose roads carry,
 * on average, `load` times their capacity, at camera `height`.
 */
export function trafficLevel(cars: number, load: number, height: number): number {
  if (cars <= 0) return 0;
  const crowd = Math.sqrt(clamp01(cars / TRAFFIC_SOUND.fullCars));
  const jam = clamp01(load / TRAFFIC_SOUND.jamLoad);
  return TRAFFIC_SOUND.level * crowd * (TRAFFIC_SOUND.calm + (1 - TRAFFIC_SOUND.calm) * jam) * streetShare(height);
}

/** The industry layer's level with factories on screen holding `filled` jobs filled, at camera `height`. */
export function industryLevel(filled: number, height: number): number {
  if (filled <= 0) return 0;
  return INDUSTRY_SOUND.level * Math.sqrt(clamp01(filled / INDUSTRY_SOUND.fullJobs)) * streetShare(height);
}

/** The hum's level with `density` people and jobs filled per hectare round the view, at camera `height`. */
export function humLevel(density: number, height: number): number {
  if (density <= 0) return 0;
  return HUM.level * Math.sqrt(clamp01(density / HUM.fullDensity)) * humShare(height);
}

/** Metres round the point the camera looks at that the hum counts, from the camera's height. */
export function humRadius(height: number): number {
  return Math.min(HUM.mostRadius, Math.max(HUM.leastRadius, height * HUM.radiusPerHeight));
}

/** Where a layer heard from sources at screen `xs`, weighted by `weights` (all 1 without), is placed, on a screen `width` wide: their weighted middle, at most `spread` either way. */
export function panOf(xs: readonly number[], width: number, spread: number, weights?: readonly number[]): number {
  let sum = 0;
  let total = 0;
  for (let i = 0; i < xs.length; i++) {
    const w = weights ? (weights[i] ?? 0) : 1;
    sum += (xs[i] ?? 0) * w;
    total += w;
  }
  return total > 0 ? panAt(sum / total, width, spread) : 0;
}

/** Looped noise for each layer, made once per audio context. */
const loops = new WeakMap<SoundContext, Map<string, AudioBuffer>>();

/** `seconds` of white noise (`brown` false) or brown noise, looped without a seam, kept for `key`. */
function noiseLoop(ctx: SoundContext, key: string, seconds: number, brown: boolean): AudioBuffer {
  let kept = loops.get(ctx);
  if (!kept) {
    kept = new Map();
    loops.set(ctx, kept);
  }
  const have = kept.get(key);
  if (have) return have;
  const frames = Math.max(2, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < frames; i++) {
    const white = Math.random() * 2 - 1;
    if (brown) {
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.5;
    } else data[i] = white * 0.5;
  }
  levelEnds(data);
  kept.set(key, buffer);
  return buffer;
}

/** A gain at `value`, made at the context's time now. */
function gainAt(ctx: SoundContext, value: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(value, ctx.currentTime);
  return g;
}

/** A filter of `type` at `hz`. */
function filterAt(ctx: SoundContext, type: BiquadFilterType, hz: number): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(hz, ctx.currentTime);
  return f;
}

/** What stops a held source: a short fade on `fade`, then every source stops. */
function stopper(ctx: SoundContext, fade: GainNode, sources: readonly AudioScheduledSourceNode[]): () => void {
  return () => {
    const end = ctx.currentTime + 0.05;
    fade.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
    for (const s of sources) s.stop(end);
  };
}

/** The loops made in code (#620, M6-20) as audio buffers, made once per audio context from the samples made once a page. */
const madeBuffers = new WeakMap<SoundContext, WeakMap<Float32Array, AudioBuffer>>();

function bufferOf(ctx: SoundContext, data: Float32Array, rate: number): AudioBuffer {
  let kept = madeBuffers.get(ctx);
  if (!kept) madeBuffers.set(ctx, (kept = new WeakMap()));
  let buffer = kept.get(data);
  if (!buffer) {
    buffer = ctx.createBuffer(1, data.length, rate);
    buffer.getChannelData(0).set(data);
    kept.set(data, buffer);
  }
  return buffer;
}

/** One looped buffer of a source: played from `offset` of the way through at `rate` times its speed, at `gain` of the mix. */
interface LoopPart {
  buffer: AudioBuffer;
  rate: number;
  offset: number;
  gain: number;
}

/** Loops playing together: what stops them, and what changes the mix. */
interface Loops {
  sources: readonly AudioBufferSourceNode[];
  stop(): void;
  setGains(gains: readonly number[], smoothing: number): void;
}

/**
 * Starts `parts` together, each through its own gain, at `gain` under the
 * layer's level. Loops start part way through a sound, so they fade in over
 * `fadeIn` seconds rather than start on a step.
 */
function startLoops(ctx: SoundContext, out: AudioNode, gain: number, fadeIn: number, parts: readonly LoopPart[]): Loops {
  const level = gainAt(ctx, gain);
  const fade = gainAt(ctx, 0);
  fade.gain.linearRampToValueAtTime(1, ctx.currentTime + fadeIn);
  level.connect(fade);
  fade.connect(out);
  const now = ctx.currentTime;
  const loops = parts.map((part) => {
    const source = ctx.createBufferSource();
    source.buffer = part.buffer;
    source.loop = true;
    source.playbackRate.setValueAtTime(part.rate, now);
    const g = gainAt(ctx, part.gain);
    source.connect(g);
    g.connect(level);
    source.start(now, part.offset * part.buffer.duration);
    return { source, gain: g };
  });
  const sources = loops.map((l) => l.source);
  return {
    sources,
    stop: stopper(ctx, fade, sources),
    setGains(gains, smoothing) {
      loops.forEach((l, i) => l.gain.gain.setTargetAtTime(gains[i] ?? 0, ctx.currentTime, smoothing / 3));
    },
  };
}

/** A running traffic source: what stops it, and what changes its mix of loops as the view changes. */
export interface TrafficSource {
  stop(): void;
  setMix(mix: TrafficMix): void;
}

/**
 * Starts the traffic (#620): the loop of cars going by, played as several
 * copies, and the loop of a jam, each through its own gain, mixed by `mix`.
 * However many cars are on screen, it is these few sources.
 */
export function startTraffic(ctx: SoundContext, out: AudioNode, mix: TrafficMix = trafficMix(0, 0)): TrafficSource {
  // In play the ambience has made the loops a little each frame before it starts the traffic; anything else makes them now.
  const made = makeTrafficLoops(Infinity);
  if (!made) throw new Error("the traffic's loops were not made");
  const flow = bufferOf(ctx, made.flow, TRAFFIC_SOUND.renderRate);
  const jam = bufferOf(ctx, made.jam, TRAFFIC_SOUND.renderRate);
  const loops = startLoops(ctx, out, TRAFFIC_SOUND.gain, TRAFFIC_SOUND.fadeIn, [
    ...TRAFFIC_SOUND.flow.copies.map((c, i) => ({ buffer: flow, rate: c.rate, offset: c.offset, gain: mix.copies[i] ?? 0 })),
    { buffer: jam, rate: 1, offset: 0, gain: mix.jam },
  ]);
  return {
    stop: loops.stop,
    setMix: (next) => loops.setGains([...next.copies, next.jam], TRAFFIC_SOUND.mixSmoothing),
  };
}

/** A bus drawn on screen, as the ambience hears it (M6-20). */
export interface BusHeard {
  id: number;
  /** How far across the screen it is, in pixels. */
  x: number;
  /** How far it is from the middle of the screen: 0 there, 1 at an edge. */
  off: number;
  /** Real metres a second it drives at. */
  speed: number;
  /** Whether it stands at a stop. */
  standing: boolean;
}

/** An engine's revs, a share of full, on a bus driving at `speed`: they climb to full in each gear and drop as the next picks up. */
export function busRevs(speed: number): number {
  const { gears, gearRevs, idleRevs } = BUS_SOUND;
  let from = 0;
  for (const [i, top] of gears.entries()) {
    const least = i === 0 ? idleRevs : gearRevs;
    if (speed < top) return least + (1 - least) * Math.max(0, (speed - from) / (top - from));
    from = top;
  }
  return 1;
}

/** What `bus` counts for among the buses heard: 1 driving in the middle of the screen, less toward its edge and standing at a stop. */
export function busWeight(bus: Pick<BusHeard, "off" | "standing">): number {
  const { edge, idle } = BUS_SOUND;
  return (edge + (1 - edge) * (1 - clamp01(bus.off))) * (bus.standing ? idle : 1);
}

/** The bus layer over `buses` on screen, at camera `height`: its level, where it is placed on a screen `width` wide, and its engine's revs. */
export function busLayer(buses: readonly BusHeard[], height: number, width: number): { level: number; pan: number; revs: number } {
  const weights = buses.map(busWeight);
  let sum = 0;
  let revs = 0;
  buses.forEach((b, i) => {
    const w = weights[i] as number;
    sum += w;
    revs += w * busRevs(b.standing ? 0 : b.speed);
  });
  if (sum <= 0) return { level: 0, pan: 0, revs: BUS_SOUND.idleRevs };
  return {
    level: BUS_SOUND.level * Math.sqrt(clamp01(sum / BUS_SOUND.fullBuses)) * streetShare(height),
    pan: panOf(
      buses.map((b) => b.x),
      width,
      BUS_SOUND.panSpread,
      weights,
    ),
    revs: revs / sum,
  };
}

/** The street life layer's level with `people` drawn on screen, at camera `height`. */
export function streetLifeLevel(people: number, height: number): number {
  if (people <= 0) return 0;
  return STREET_LIFE.level * Math.sqrt(clamp01(people / STREET_LIFE.fullPeople)) * streetShare(height);
}

/** A running engine: what stops it, and what changes its revs, a share of full. */
export interface BusSource {
  stop(): void;
  setRevs(revs: number): void;
}

/** Starts the buses' engine (M6-20): one loop however many buses are on screen, played faster with their revs. */
export function startBuses(ctx: SoundContext, out: AudioNode, revs: number = BUS_SOUND.idleRevs): BusSource {
  const buffer = bufferOf(ctx, streetLoops.now().engine, BUS_SOUND.renderRate);
  const loops = startLoops(ctx, out, BUS_SOUND.gain, BUS_SOUND.fadeIn, [{ buffer, rate: revs, offset: 0, gain: 1 }]);
  return {
    stop: loops.stop,
    setRevs(next) {
      for (const s of loops.sources) s.playbackRate.setTargetAtTime(next, ctx.currentTime, BUS_SOUND.revSmoothing / 3);
    },
  };
}

/** A running street life source: what stops it, and what changes its mix of footsteps and voices. */
export interface StreetSource {
  stop(): void;
  setMix(mix: StreetMix): void;
}

/** Starts the street life (M6-20): copies of the footsteps' loop and of the murmur's, mixed by `mix`. */
export function startStreetLife(ctx: SoundContext, out: AudioNode, mix: StreetMix = streetMix(0)): StreetSource {
  const made = streetLoops.now();
  const { steps, murmur } = STREET_LIFE;
  const walk = bufferOf(ctx, made.steps, steps.renderRate);
  const talk = bufferOf(ctx, made.murmur, murmur.renderRate);
  const loops = startLoops(ctx, out, STREET_LIFE.gain, STREET_LIFE.fadeIn, [
    ...steps.copies.map((c, i) => ({ buffer: walk, rate: c.rate, offset: c.offset, gain: mix.steps[i] ?? 0 })),
    ...murmur.copies.map((c, i) => ({ buffer: talk, rate: c.rate, offset: c.offset, gain: mix.murmur[i] ?? 0 })),
  ]);
  return {
    stop: loops.stop,
    setMix: (next) => loops.setGains([...next.steps, ...next.murmur], STREET_LIFE.mixSmoothing),
  };
}

/** Starts industry: low-passed brown noise with a saw drone under it. */
export function startIndustry(ctx: SoundContext, out: AudioNode): () => void {
  const source = ctx.createBufferSource();
  source.buffer = noiseLoop(ctx, "industry", INDUSTRY_SOUND.loopSeconds, true);
  source.loop = true;
  const low = filterAt(ctx, "lowpass", INDUSTRY_SOUND.cutoff);
  const fade = gainAt(ctx, 1);
  const level = gainAt(ctx, INDUSTRY_SOUND.gain);
  source.connect(low);
  low.connect(level);
  const drone = ctx.createOscillator();
  drone.type = "sawtooth";
  drone.frequency.setValueAtTime(INDUSTRY_SOUND.droneHz, ctx.currentTime);
  const droneLow = filterAt(ctx, "lowpass", INDUSTRY_SOUND.droneCutoff);
  const droneLevel = gainAt(ctx, INDUSTRY_SOUND.droneGain);
  drone.connect(droneLow);
  droneLow.connect(droneLevel);
  droneLevel.connect(level);
  level.connect(fade);
  fade.connect(out);
  source.start(ctx.currentTime);
  drone.start(ctx.currentTime);
  return stopper(ctx, fade, [source, drone]);
}

/** Starts the hum: brown noise, low-passed, steady. */
export function startHum(ctx: SoundContext, out: AudioNode): () => void {
  const source = ctx.createBufferSource();
  source.buffer = noiseLoop(ctx, "hum", HUM.loopSeconds, true);
  source.loop = true;
  const low = filterAt(ctx, "lowpass", HUM.cutoff);
  const level = gainAt(ctx, HUM.gain);
  const fade = gainAt(ctx, 1);
  source.connect(low);
  low.connect(level);
  level.connect(fade);
  fade.connect(out);
  source.start(ctx.currentTime);
  return stopper(ctx, fade, [source]);
}
