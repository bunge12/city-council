// Traffic, industry and the city hum (M5-20). What each layer's level is from
// what is in view, and the one looped source each plays. The view counts
// the cars drawn on screen, the factories on screen and the people round the
// point the camera looks at (main.ts); nothing here asks the sim.
//
// Each layer is a fixed set of sources whose gain and pan follow the view
// (one each for industry and the hum, a few looped copies for traffic),
// never one sound per car or factory, so their cost on the audio thread
// stays flat however busy the city is.

import { ZOOM_BANDS } from "../camera/config";
import { HUM, INDUSTRY_SOUND, STREET_BLEND, TRAFFIC_SOUND } from "./config";
import { levelEnds, panAt } from "./ambience";
import type { SoundContext } from "./engine";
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

/** The traffic's two loops (#620) as audio buffers, made once per audio context from the loops made once a page. */
const trafficLoops = new WeakMap<SoundContext, { flow: AudioBuffer; jam: AudioBuffer }>();

function trafficBuffers(ctx: SoundContext): { flow: AudioBuffer; jam: AudioBuffer } {
  const kept = trafficLoops.get(ctx);
  if (kept) return kept;
  // In play the ambience has made the loops a little each frame before it starts the traffic; anything else makes them now.
  const loops = makeTrafficLoops(Infinity);
  if (!loops) throw new Error("the traffic's loops were not made");
  const buffer = (data: Float32Array): AudioBuffer => {
    const b = ctx.createBuffer(1, data.length, TRAFFIC_SOUND.renderRate);
    b.getChannelData(0).set(data);
    return b;
  };
  const made = { flow: buffer(loops.flow), jam: buffer(loops.jam) };
  trafficLoops.set(ctx, made);
  return made;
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
  const { flow, jam } = trafficBuffers(ctx);
  const level = gainAt(ctx, TRAFFIC_SOUND.gain);
  // The loops start part way through a car, so the traffic fades in rather than start on a step.
  const fade = gainAt(ctx, 0);
  fade.gain.linearRampToValueAtTime(1, ctx.currentTime + TRAFFIC_SOUND.fadeIn);
  level.connect(fade);
  fade.connect(out);
  const now = ctx.currentTime;
  const loop = (buffer: AudioBuffer, rate: number, offset: number, gain: number): { source: AudioBufferSourceNode; gain: GainNode } => {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.setValueAtTime(rate, now);
    const g = gainAt(ctx, gain);
    source.connect(g);
    g.connect(level);
    source.start(now, offset);
    return { source, gain: g };
  };
  const copies = TRAFFIC_SOUND.flow.copies.map((c, i) => loop(flow, c.rate, c.offset * TRAFFIC_SOUND.flow.loopSeconds, mix.copies[i] ?? 0));
  const jammed = loop(jam, 1, 0, mix.jam);
  const set = (g: GainNode, v: number): void => {
    g.gain.setTargetAtTime(v, ctx.currentTime, TRAFFIC_SOUND.mixSmoothing / 3);
  };
  return {
    stop: stopper(ctx, fade, [...copies.map((c) => c.source), jammed.source]),
    setMix(next) {
      copies.forEach((c, i) => set(c.gain, next.copies[i] ?? 0));
      set(jammed.gain, next.jam);
    },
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
