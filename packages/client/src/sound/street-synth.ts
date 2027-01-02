// The loops of the bus and street life layers (M6-20), made in code: a bus's
// diesel engine, people's footsteps, and the murmur of people talking. The
// numbers are in config.ts (`BUS_SOUND` and `STREET_LIFE`).
//
// None is made of filtered noise, which the player hears as static or the sea
// (#620, #756). The engine is a row of firings, each a knock that rings and
// dies away. A footstep is a heel and a toe. The murmur is people speaking: a
// voice for each, with its own pitch, saying syllables whose vowels glide from
// one to the next, in phrases with pauses between, and no words.
//
// Like the traffic's, the loops come from a fixed seed, and every sound is
// added with its sample index wrapped round the loop, so there is no seam.

import { BUS_SOUND, STREET_LIFE } from "./config";
import { LoopMaker, drain } from "./loop-maker";
import { between, normalise, seeded } from "./traffic-synth";

/** A sound that rings at `hz` and dies to 1/e in `decay` seconds, from `level`. */
export interface Ring {
  hz: number;
  decay: number;
  level: number;
}

/** Time constants a ring is added for: past them it is a thousandth of its start. */
const RING_LASTS = 7;

/** Adds `ring` to the loop `out` from sample `at`, at `level` and `pitch` times its own. It starts from zero, so it does not click. */
function addRing(out: Float32Array, rate: number, at: number, ring: Ring, level: number, pitch: number): void {
  const n = out.length;
  const turn = (2 * Math.PI * ring.hz * pitch) / rate;
  const fall = Math.exp(-1 / (ring.decay * rate));
  // A decaying sine, each sample from the two before it.
  const k1 = 2 * fall * Math.cos(turn);
  const k2 = -fall * fall;
  let y1 = ring.level * level * fall * Math.sin(turn);
  let y2 = 0;
  const samples = Math.min(n, Math.ceil(RING_LASTS * ring.decay * rate));
  let w = ((Math.floor(at) % n) + n) % n;
  for (let i = 0; i < samples; i++) {
    out[w] = (out[w] as number) + y2;
    const y = k1 * y1 + k2 * y2;
    y2 = y1;
    y1 = y;
    if (++w === n) w = 0;
  }
}

/** A puff of noise round `hz`, `q` narrow, dying to 1/e in `decay` seconds. */
export interface Puff extends Ring {
  q: number;
}

/** Adds `puff` to the loop `out` from sample `at`: a step's scuff, a firing's gas or a consonant, each over in a few hundredths of a second. `rise` seconds to reach its level. */
function addPuff(out: Float32Array, rate: number, at: number, puff: Puff, level: number, random: () => number, rise: number = 0.001): void {
  const n = out.length;
  const tune = 2 * Math.sin((Math.PI * Math.min(puff.hz, rate / 6.5)) / rate);
  const damping = 1 / puff.q;
  const fall = Math.exp(-1 / (puff.decay * rate));
  const climb = Math.max(1, rise * rate);
  let low = 0;
  let band = 0;
  let env = puff.level * level;
  const samples = Math.min(n, Math.ceil(climb + PUFF_LASTS * puff.decay * rate));
  let w = ((Math.floor(at) % n) + n) % n;
  for (let i = 0; i < samples; i++) {
    low += tune * band;
    band += tune * (random() * 2 - 1 - low - damping * band);
    if (i < climb) out[w] = (out[w] as number) + band * env * (i / climb);
    else {
      out[w] = (out[w] as number) + band * env;
      env *= fall;
    }
    if (++w === n) w = 0;
  }
}

/** Time constants a puff is added for. */
const PUFF_LASTS = 5;

/** Adds to `data` its own sound coming back off the buildings, each echo `after` seconds late at `level`. The loop wraps, so its echoes do too. */
function* addEchoes(data: Float32Array, rate: number, echoes: readonly { after: number; level: number }[]): Generator<void, Float32Array> {
  const n = data.length;
  const out = data.slice();
  yield;
  for (const echo of echoes) {
    const late = Math.round(echo.after * rate) % n;
    for (let from = 0; from < n; from += SLICE) {
      const to = Math.min(n, from + SLICE);
      for (let i = from; i < to; i++) out[i] = (out[i] as number) + echo.level * (data[i >= late ? i - late : i - late + n] as number);
      yield;
    }
  }
  return out;
}

/** Samples of work between yields: a few tenths of a millisecond. */
const SLICE = 8192;

/** The loop of a bus's engine at full revs, a whole number of turns of its cylinders, at `rate` samples a second. */
export function* engineLoop(rate: number = BUS_SOUND.renderRate): Generator<void, Float32Array> {
  const E = BUS_SOUND.engine;
  const random = seeded(BUS_SOUND.seed);
  const turns = Math.round((BUS_SOUND.loopSeconds * E.firingHz) / E.cylinders.length);
  const firings = turns * E.cylinders.length;
  const gap = rate / E.firingHz;
  const out = new Float32Array(Math.round(firings * gap));
  for (let k = 0; k < firings; k++) {
    const level = 1 + (E.cylinders[k % E.cylinders.length] as number) + E.roughness * (random() * 2 - 1);
    const at = (k + E.jitter * (random() * 2 - 1)) * gap;
    for (const ring of E.rings) addRing(out, rate, at, ring, level * (1 + E.ringSpread * (random() * 2 - 1)), 1);
    for (const puff of E.puffs) addPuff(out, rate, at, puff, level * (1 + E.ringSpread * (random() * 2 - 1)), random);
    yield;
  }
  yield* normalise(out);
  return out;
}

/** The loop of a few people walking by, each at their own pace on their own shoes. */
export function* stepsLoop(rate: number = STREET_LIFE.steps.renderRate): Generator<void, Float32Array> {
  const S = STREET_LIFE.steps;
  const random = seeded(STREET_LIFE.seed);
  const dry = new Float32Array(Math.round(S.loopSeconds * rate));
  for (let p = 0; p < S.people; p++) {
    const start = ((p + 0.5 * random()) / S.people) * S.loopSeconds;
    const lasts = between(random, S.passSeconds);
    const pace = between(random, S.perSecond);
    const shoe = between(random, S.shoe);
    const near = between(random, S.near);
    const steps = Math.floor(lasts * pace);
    for (let k = 0; k < steps; k++) {
      // Someone walking by: louder as they come, softer as they go.
      const by = Math.sin((Math.PI * (k + 0.5)) / steps) * near;
      const at = start + (k + S.uneven * (random() * 2 - 1)) / pace;
      // The left foot is a little softer than the right, as most people's is.
      const level = by * (1 + S.spread * (random() * 2 - 1)) * (k % 2 === 0 ? 1 : 0.85);
      const pitch = shoe * (1 + 0.5 * S.spread * (random() * 2 - 1));
      for (const ring of S.heel) addRing(dry, rate, at * rate, ring, level * (1 + S.spread * (random() * 2 - 1)), pitch);
      for (const part of S.grit) {
        // Grit and sole meet at many small points, a little apart in time: no two steps are the same, and none is a drum.
        const grains = Math.round(part.grains * (1 + S.spread * (random() * 2 - 1)));
        for (let g = 0; g < grains; g++) {
          const u = (g + random()) / grains;
          const puff = { hz: between(random, part.hz) * shoe, q: part.q, decay: between(random, part.decay), level: part.level };
          // Each part of the step swells and dies away across its length.
          addPuff(dry, rate, (at + part.after + u * part.lasts) * rate, puff, level * random() * (1 - u) * Math.min(1, u * 6 + 0.3), random);
        }
      }
      yield;
    }
  }
  const out = yield* addEchoes(dry, rate, STREET_LIFE.echoes);
  yield* normalise(out, S.rms);
  return out;
}

const TABLE = 1024;
/** One cycle of a voice before the mouth shapes it: harmonics falling off as a voice's do. One extra sample to read past the end. */
function* voiceTable(): Generator<void, Float32Array> {
  const table = new Float32Array(TABLE + 1);
  for (let k = 1; k <= STREET_LIFE.murmur.harmonics; k++) {
    for (let i = 0; i <= TABLE; i++) table[i] = (table[i] as number) + Math.sin((2 * Math.PI * k * i) / TABLE) / k;
    yield;
  }
  return table;
}

/** A syllable: when it starts and how long it lasts, in seconds from its phrase's start, its vowel, its stress and its pitch. */
interface Syllable {
  at: number;
  length: number;
  vowel: readonly [number, number, number];
  level: number;
  pitch: number;
  /** How far the pitch rises (or, below 0, falls) across it, a share of itself. */
  bend: number;
}

/** What someone says between two pauses, and how long it takes. */
function phrase(random: () => number): { syllables: Syllable[]; seconds: number } {
  const M = STREET_LIFE.murmur;
  const count = Math.round(between(random, M.syllables));
  const syllables: Syllable[] = [];
  let at = 0;
  // The voice falls over a phrase, and now and then rises at its end, as for a question.
  const asks = random() < M.asks;
  for (let i = 0; i < count; i++) {
    const last = i === count - 1;
    const stress = random() < M.stressed;
    const length = between(random, M.syllableSeconds) * (stress ? 1.2 : 1) * (last ? 1.4 : 1);
    const along = count > 1 ? i / (count - 1) : 0;
    const pitch = (1 + M.fall * (0.5 - along)) * (stress ? 1 + M.lift : 1) * (1 + M.spread * (random() * 2 - 1)) * (last && asks ? 1.35 : 1);
    syllables.push({ at, length, vowel: M.vowels[Math.floor(random() * M.vowels.length)] ?? M.vowels[0], level: stress ? 1 : between(random, M.unstressed), pitch, bend: M.bend * (random() * 2 - 1) });
    at += length;
  }
  return { syllables, seconds: at };
}

/** Samples between updates of a voice's pitch, level and mouth. */
const BLOCK = 32;
/** Blocks of a voice made before the work may stop for the frame. */
const PHRASE_BLOCKS = 16;

/** Adds one voice saying `syllables` from `start` seconds into the loop `out`. Yields every `PHRASE_BLOCKS` blocks. */
function* addPhrase(out: Float32Array, rate: number, start: number, syllables: readonly Syllable[], seconds: number, voice: { hz: number; mouth: number; level: number }, table: Float32Array, random: () => number): Generator<void, void> {
  const M = STREET_LIFE.murmur;
  const n = out.length;
  let w = Math.floor(start * rate) % n;
  let phase = random();
  let index = 0;
  let level = 0;
  let hz = voice.hz * (syllables[0]?.pitch ?? 1);
  const formant = [...(syllables[0]?.vowel ?? M.vowels[0])];
  // Three resonators side by side: the mouth's formants.
  const k1 = [0, 0, 0];
  const k2 = [0, 0, 0];
  const y1 = [0, 0, 0];
  const y2 = [0, 0, 0];
  const gain = [0, 0, 0];
  let low = 0;
  let drift = 0;
  const soften = 1 - Math.exp((-2 * Math.PI * M.cutoff) / rate);
  const glide = 1 - Math.exp(-BLOCK / (M.glideSeconds * rate));
  const total = Math.ceil((seconds + 0.1) * rate);
  for (let s = 0; s < total; s += BLOCK) {
    const t = s / rate;
    if (s > 0 && (s / BLOCK) % PHRASE_BLOCKS === 0) yield;
    while (index < syllables.length - 1 && t >= (syllables[index + 1]?.at ?? Infinity)) {
      index++;
      const next = syllables[index] as Syllable;
      const kind = M.consonants[Math.floor(random() * M.consonants.length)];
      if (kind) addPuff(out, rate, (start + t) * rate - kind.lead * rate, kind, next.level * voice.level, random, kind.rise);
    }
    const now = syllables[index] as Syllable;
    const into = (t - now.at) / now.length;
    // Each syllable swells and closes: the consonant between two vowels is the dip.
    const want = into >= 1 ? 0 : now.level * Math.sin(Math.PI * Math.min(1, into)) ** 0.6;
    // A voice is never quite steady: its pitch wanders a little from moment to moment.
    drift += 0.15 * (random() * 2 - 1) - 0.05 * drift;
    hz += glide * (voice.hz * now.pitch * (1 + M.waver * drift + now.bend * (into - 0.5)) - hz);
    for (let f = 0; f < 3; f++) {
      formant[f] = (formant[f] as number) + glide * ((now.vowel[f] as number) * voice.mouth - (formant[f] as number));
      const r = Math.exp((-Math.PI * (M.bandwidths[f] as number)) / rate);
      const turn = (2 * Math.PI * (formant[f] as number)) / rate;
      k1[f] = 2 * r * Math.cos(turn);
      k2[f] = -r * r;
      gain[f] = (M.formantLevels[f] as number) * (1 - r);
    }
    const step = hz / rate;
    const rise = (want - level) / BLOCK;
    for (let i = 0; i < BLOCK; i++) {
      phase += step;
      if (phase >= 1) phase -= 1;
      const p = phase * TABLE;
      const j = p | 0;
      const a = table[j] as number;
      const x = (a + ((table[j + 1] as number) - a) * (p - j) + M.breath * (random() * 2 - 1) * (1 - phase)) * level;
      level += rise;
      let v = 0;
      for (let f = 0; f < 3; f++) {
        const y = (gain[f] as number) * x + (k1[f] as number) * (y1[f] as number) + (k2[f] as number) * (y2[f] as number);
        y2[f] = y1[f] as number;
        y1[f] = y;
        v += y;
      }
      low += soften * (v - low);
      out[w] = (out[w] as number) + low * voice.level;
      if (++w === n) w = 0;
    }
  }
}

/** The loop of people talking a little way off: several voices, each in phrases with pauses between, blurred by the street's echoes so no word is made out. */
export function* murmurLoop(rate: number = STREET_LIFE.murmur.renderRate): Generator<void, Float32Array> {
  const M = STREET_LIFE.murmur;
  const random = seeded(M.seed);
  const table = yield* voiceTable();
  const dry = new Float32Array(Math.round(M.loopSeconds * rate));
  for (let p = 0; p < M.people; p++) {
    // Low voices and high ones by turns; a higher voice has a smaller mouth.
    const high = p % 2 === 1;
    const voice = { hz: between(random, high ? M.highHz : M.lowHz), mouth: high ? 1.14 : 1, level: between(random, M.near) };
    const begins = random() * M.loopSeconds;
    let at = 0;
    for (;;) {
      const say = phrase(random);
      // A voice says no more than fits before its first phrase comes round again.
      if (at + say.seconds > M.loopSeconds) break;
      yield* addPhrase(dry, rate, begins + at, say.syllables, say.seconds, voice, table, random);
      at += say.seconds + between(random, M.pauseSeconds);
    }
  }
  const out = yield* addEchoes(dry, rate, STREET_LIFE.echoes);
  yield* normalise(out, M.rms);
  return out;
}

export const renderEngine = (rate?: number): Float32Array => drain(engineLoop(rate));
export const renderSteps = (rate?: number): Float32Array => drain(stepsLoop(rate));
export const renderMurmur = (rate?: number): Float32Array => drain(murmurLoop(rate));

/** The loops of the bus and street life layers. */
export interface StreetLoops {
  engine: Float32Array;
  steps: Float32Array;
  murmur: Float32Array;
}

/** Made once a page, a slice at a time. */
export const streetLoops = new LoopMaker(function* (): Generator<void, StreetLoops> {
  const engine = yield* engineLoop();
  const steps = yield* stepsLoop();
  const murmur = yield* murmurLoop();
  return { engine, steps, murmur };
});

/** How loud each copy of the footsteps' loop and of the murmur's plays, together at one level: their squares add to 1. */
export interface StreetMix {
  steps: number[];
  murmur: number[];
}

/** The mix for `people` drawn on screen. */
export function streetMix(people: number): StreetMix {
  const { steps, murmur } = STREET_LIFE;
  const joined = (c: { from: number; most: number }, ramp: number): number => c.most * Math.min(1, Math.max(0, (people - c.from) / ramp));
  const walk = steps.copies.map((c, i) => (i === 0 ? c.most : joined(c, steps.ramp)));
  const talk = murmur.copies.map((c) => murmur.level * joined(c, murmur.ramp));
  let sum = 0;
  for (const g of [...walk, ...talk]) sum += g * g;
  const norm = Math.sqrt(sum);
  return { steps: walk.map((g) => g / norm), murmur: talk.map((g) => g / norm) };
}
