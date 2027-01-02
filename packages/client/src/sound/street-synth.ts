// The loops of the bus and street life layers (M6-20), made in code: a bus's
// diesel engine, and people's footsteps. The numbers are in config.ts
// (`BUS_SOUND` and `STREET_LIFE`).
//
// None is made of filtered noise, which the player hears as static or the sea
// (#620, #756). The engine is a row of firings, each a knock that rings and
// dies away. A footstep is a heel and a toe.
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

/** Adds `puff` to the loop `out` from sample `at`: a step's scuff or a firing's gas, each over in a few hundredths of a second. `rise` seconds to reach its level. */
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

export const renderEngine = (rate?: number): Float32Array => drain(engineLoop(rate));
export const renderSteps = (rate?: number): Float32Array => drain(stepsLoop(rate));

/** The loops of the bus and street life layers. */
export interface StreetLoops {
  engine: Float32Array;
  steps: Float32Array;
}

/** Made once a page, a slice at a time. */
export const streetLoops = new LoopMaker(function* (): Generator<void, StreetLoops> {
  const engine = yield* engineLoop();
  const steps = yield* stepsLoop();
  return { engine, steps };
});

/** How loud each copy of the footsteps' loop plays with `people` drawn on screen, together at one level: their squares add to 1. */
export function streetMix(people: number): number[] {
  const { copies, ramp } = STREET_LIFE.steps;
  const gains = copies.map((c, i) => c.most * (i === 0 ? 1 : Math.min(1, Math.max(0, (people - c.from) / ramp))));
  const norm = Math.sqrt(gains.reduce((sum, g) => sum + g * g, 0));
  return gains.map((g) => g / norm);
}
