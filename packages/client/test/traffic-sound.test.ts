// Issue #620: the traffic layer sounds like cars, not static or the sea, and
// #756: not waves on a beach either. Each car's pitch, level and brightness
// from where it is, the mix of loops from the cars on screen and their
// congestion, and the loops themselves: made the same each time, without a
// seam, tonal where the old noise was flat, a car going by dropping in pitch
// as it passes, its tyres hissing only briefly, and made a little each frame
// so no frame waits for them.
import { describe, expect, it } from "vitest";
import { zoomBand } from "../src/camera/zoom-band";
import { Ambience, type AmbientView, type CityHeard } from "../src/sound/ambience";
import { startTraffic } from "../src/sound/city-layers";
import { TRAFFIC_SOUND } from "../src/sound/config";
import type { SoundContext } from "../src/sound/engine";
import { cutoffAt, doppler, firingHz, flowCars, forgetTrafficLoops, jamCars, levelAt, makeTrafficLoops, renderFlow, renderJam, revShare, seeded, trafficMix, type PassBy } from "../src/sound/traffic-synth";
import { engineWith, FakeContext, first, type FakeGain, type FakeSource } from "./fake-audio";

const T = TRAFFIC_SOUND;
const RATE = 8000;

/** Power at each of `size / 2` frequencies of `data` from `from`, Hann-windowed, by a plain radix-2 FFT. `size` is a power of two. */
function power(data: Float32Array, from: number, size: number): Float64Array {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < size; i++) re[i] = (data[from + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] ?? 0, re[i] ?? 0];
      [im[i], im[j]] = [im[j] ?? 0, im[i] ?? 0];
    }
  }
  for (let len = 2; len <= size; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    for (let i = 0; i < size; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(angle * k);
        const wi = Math.sin(angle * k);
        const a = i + k;
        const b = a + len / 2;
        const xr = (re[b] ?? 0) * wr - (im[b] ?? 0) * wi;
        const xi = (re[b] ?? 0) * wi + (im[b] ?? 0) * wr;
        re[b] = (re[a] ?? 0) - xr;
        im[b] = (im[a] ?? 0) - xi;
        re[a] = (re[a] ?? 0) + xr;
        im[a] = (im[a] ?? 0) + xi;
      }
    }
  }
  const out = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) out[i] = (re[i] ?? 0) ** 2 + (im[i] ?? 0) ** 2;
  return out;
}

/** Spectral flatness from `lo` to `hi` Hz, the median over frames of `data`: near 1 for noise, near 0 for tones. */
function flatness(data: Float32Array, rate: number, lo = 100, hi = 2000): number {
  const size = 1024;
  const values: number[] = [];
  for (let from = 0; from + size <= data.length; from += size) {
    const p = power(data, from, size);
    let logs = 0;
    let sum = 0;
    let n = 0;
    for (let i = Math.ceil((lo * size) / rate); i < (hi * size) / rate; i++) {
      const v = (p[i] ?? 0) + 1e-20;
      logs += Math.log(v);
      sum += v;
      n++;
    }
    values.push(Math.exp(logs / n) / (sum / n));
  }
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? 0;
}

/** The fundamental, Hz, of the strongest periodic sound in `data` from `from`, by autocorrelation between `lo` and `hi` Hz. */
function pitch(data: Float32Array, from: number, size: number, rate: number, lo: number, hi: number): number {
  let best = 0;
  let bestLag = 0;
  for (let lag = Math.floor(rate / hi); lag <= Math.ceil(rate / lo); lag++) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += (data[from + i] ?? 0) * (data[from + i + lag] ?? 0);
    if (sum > best) {
      best = sum;
      bestLag = lag;
    }
  }
  return rate / bestLag;
}

function rms(data: Float32Array, from = 0, to = data.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += (data[i] ?? 0) ** 2;
  return Math.sqrt(sum / (to - from));
}

describe("a car going by", () => {
  it("sounds higher coming, lower going, and as its engine at the point nearest", () => {
    expect(doppler(-50, 5, 14)).toBeGreaterThan(1);
    expect(doppler(50, 5, 14)).toBeLessThan(1);
    expect(doppler(0, 5, 14)).toBe(1);
    // Far down the road both ways, the drop is the whole Doppler shift.
    expect(doppler(-1e6, 5, 14) / doppler(1e6, 5, 14)).toBeCloseTo((T.soundSpeed + 14) / (T.soundSpeed - 14), 4);
    // A faster car drops further.
    expect(doppler(-50, 5, 20)).toBeGreaterThan(doppler(-50, 5, 10));
  });

  it("is loud and bright close in, quiet and dull far off", () => {
    expect(levelAt(1)).toBe(1);
    expect(levelAt(T.nearMetres)).toBe(1);
    expect(levelAt(T.nearMetres * 4)).toBeCloseTo(0.25);
    expect(cutoffAt(T.nearMetres)).toBe(T.cutoff.near);
    expect(cutoffAt(T.nearMetres * 2)).toBeLessThan(T.cutoff.near);
    expect(cutoffAt(10_000)).toBe(T.cutoff.far);
  });

  it("fires at a rate from its engine speed", () => {
    expect(firingHz(2000)).toBeCloseTo(66.7, 1);
  });

  it("is loudest as it passes and drops in pitch from coming to going", () => {
    const car: PassBy = { at: 4, distance: 4, speed: 17, rpm: 2400, wobbleHz: 1 };
    const seconds = 8;
    const sound = renderFlow(RATE, [car], seconds);
    const second = (t: number): [number, number] => [Math.floor((t - 0.25) * RATE), Math.floor((t + 0.25) * RATE)];
    const near = rms(sound, ...second(4));
    expect(near).toBeGreaterThan(2 * rms(sound, ...second(1.5)));
    expect(near).toBeGreaterThan(2 * rms(sound, ...second(6.5)));
    // The firing rate, about 80 Hz, measured a second and a half before and after it passes.
    const hz = firingHz(car.rpm);
    const size = Math.floor(0.4 * RATE);
    const coming = pitch(sound, Math.floor(2.3 * RATE), size, RATE, hz * 0.85, hz * 1.15);
    const going = pitch(sound, Math.floor(5.3 * RATE), size, RATE, hz * 0.85, hz * 1.15);
    expect(coming).toBeGreaterThan(going * 1.04);
    expect(coming / going).toBeLessThan(((T.soundSpeed + car.speed) / (T.soundSpeed - car.speed)) * 1.03);
  });
});

describe("the traffic's loops", () => {
  it("are the same each time they are made", () => {
    expect(flowCars()).toEqual(flowCars());
    expect(jamCars()).toEqual(jamCars());
    expect(renderFlow(RATE)).toEqual(renderFlow(RATE));
  });

  it("are their set length and level, and loop without a seam", () => {
    for (const [sound, seconds] of [
      [renderFlow(RATE), T.flow.loopSeconds],
      [renderJam(RATE), T.jam.loopSeconds],
      // A length that is not a whole number of samples still wraps where the loop does.
      [renderJam(RATE, jamCars(), 13.00007), 13.00007],
    ] as const) {
      expect(sound.length).toBe(Math.floor(RATE * seconds));
      expect(rms(sound)).toBeCloseTo(T.rms, 2);
      let most = 0;
      let step = 0;
      for (let i = 1; i < sound.length; i++) {
        most = Math.max(most, Math.abs(sound[i] ?? 0));
        step += Math.abs((sound[i] ?? 0) - (sound[i - 1] ?? 0));
      }
      expect(most).toBeLessThanOrEqual(T.peak + 1e-6);
      // The jump from the last sample back to the first is no bigger than a usual step between neighbours.
      const seam = Math.abs((sound[0] ?? 0) - (sound[sound.length - 1] ?? 0));
      expect(seam).toBeLessThan((4 * step) / (sound.length - 1));
    }
  });

  it("are tones with noise under them, where the layer before #620 was flat noise", () => {
    const random = seeded(1);
    const noise = new Float32Array(RATE * 4).map(() => random() * 2 - 1);
    expect(flatness(noise, RATE)).toBeGreaterThan(0.5);
    expect(flatness(renderFlow(RATE), RATE)).toBeLessThan(0.25);
    expect(flatness(renderJam(RATE), RATE)).toBeLessThan(0.25);
  });

  it("swell and fall as cars go by, where the old swell moved by a third", () => {
    const sound = renderFlow(RATE);
    const levels: number[] = [];
    for (let from = 0; from + RATE / 4 <= sound.length; from += RATE / 4) levels.push(rms(sound, from, from + RATE / 4));
    levels.sort((a, b) => a - b);
    const quiet = levels[Math.floor(levels.length * 0.1)] ?? 0;
    const loud = levels[Math.floor(levels.length * 0.9)] ?? 0;
    expect(loud / quiet).toBeGreaterThan(2);
  });

  it("hiss only briefly, as the nearest cars pass, and not in long swells heard as waves", () => {
    const sound = renderFlow(RATE);
    // The tyres' hiss: power above the engines' harmonics, a frame at a time.
    const size = 512;
    const hiss: number[] = [];
    for (let from = 0; from + size <= sound.length; from += size) {
      const p = power(sound, from, size);
      let sum = 0;
      for (let i = Math.ceil((1500 * size) / RATE); i < size / 2; i++) sum += p[i] ?? 0;
      hiss.push(sum);
    }
    const loudest = Math.max(...hiss);
    // Before, every car's tyres swelled for seconds as it passed, and the hiss was within 12 dB of its loudest for 30% of the loop. Now it is for about 16%.
    expect(hiss.filter((h) => h > loudest / 16).length / hiss.length).toBeLessThan(0.22);
  });

  it("have a jam whose cars do not dip in level where their sound wraps round the loop", () => {
    const car = jamCars()[0];
    if (!car) throw new Error("no car in the jam");
    const seconds = T.jam.loopSeconds;
    const sound = renderJam(RATE, [car], seconds);
    // The wrap is where the car's sound starts, as it settles back to idle, and it cross-fades for `seam` seconds.
    const seam = (car.revAt + T.jam.rise + T.jam.hold + T.jam.fall) % seconds;
    const at = (from: number, to: number): number => rms(sound, Math.floor(from * RATE), Math.floor(to * RATE));
    const across = at(seam + 0.05, seam + T.jam.seam - 0.05);
    const after = at(seam + T.jam.seam + 0.1, seam + T.jam.seam + 0.6);
    expect(seam + T.jam.seam + 0.6).toBeLessThan(seconds);
    expect(across / after).toBeGreaterThan(0.9);
    expect(across / after).toBeLessThan(1.1);
  });

  it("have a jam whose engines idle and pull away by turns", () => {
    expect(revShare(-1)).toBe(0);
    expect(revShare(T.jam.rise / 2)).toBeCloseTo(0.5);
    expect(revShare(T.jam.rise + T.jam.hold / 2)).toBe(1);
    expect(revShare(T.jam.rise + T.jam.hold + T.jam.fall + 0.01)).toBe(0);
    const revs = jamCars().map((c) => c.revAt);
    expect(new Set(revs).size).toBe(T.jam.count);
    for (const at of revs) expect(at).toBeLessThan(T.jam.loopSeconds);
  });

  it("are made a slice at a time, and come out as made at once", () => {
    // Making both loops is some tens of milliseconds; a slice is a small part of it.
    forgetTrafficLoops();
    expect(makeTrafficLoops(1)).toBeNull();
    let loops = null;
    let slices = 1;
    while (!loops) {
      loops = makeTrafficLoops(1);
      slices++;
    }
    expect(slices).toBeGreaterThan(100);
    expect(loops.flow).toEqual(renderFlow());
    expect(loops.jam).toEqual(renderJam());
    expect(makeTrafficLoops(1)).toBe(loops);
  });
});

describe("the traffic's mix", () => {
  const power2 = (m: { copies: number[]; jam: number }): number => m.copies.reduce((s, c) => s + c * c, m.jam * m.jam);

  it("keeps the same loudness whatever the mix, which the layer's level sets", () => {
    for (const cars of [0, 1, 5, 12, 20, 60]) for (const load of [0, 0.5, 0.8, 1, 2]) expect(power2(trafficMix(cars, load))).toBeCloseTo(1);
  });

  it("plays one copy of the flowing loop for a car or two, more as cars fill the screen", () => {
    expect(trafficMix(1, 0).copies).toEqual([1, 0, 0]);
    const some = trafficMix(T.flow.copies[1].from + T.flow.ramp, 0).copies;
    expect(some[1]).toBeCloseTo(some[0] ?? 0);
    expect(some[2]).toBe(0);
    const many = trafficMix(100, 0).copies;
    expect(many.every((c) => c > 0.5)).toBe(true);
  });

  it("fades the flowing cars toward the jam as the roads fill", () => {
    expect(trafficMix(40, 0).jam).toBe(0);
    expect(trafficMix(40, T.jam.from).jam).toBe(0);
    const half = trafficMix(40, (T.jam.from + T.jam.full) / 2);
    const full = trafficMix(40, T.jam.full);
    expect(half.jam).toBeGreaterThan(0);
    expect(full.jam).toBeGreaterThan(half.jam);
    expect(full.copies[0]).toBeLessThan(half.copies[0] ?? 0);
    // Even in a jam some cars still go by.
    expect(full.copies[0]).toBeGreaterThan(0);
    expect(trafficMix(40, 5)).toEqual(full);
  });
});

describe("the traffic source", () => {
  it("plays each copy of the flowing loop from its own point at its own speed, and the jam, at the mix given, and changes the mix", () => {
    const ctx = new FakeContext();
    const source = startTraffic(ctx as unknown as SoundContext, ctx.destination as unknown as AudioNode, trafficMix(1, 0));
    const loops = ctx.sources.filter((s) => s.loop);
    expect(loops).toHaveLength(T.flow.copies.length + 1);
    const gainOf = (s: FakeSource): number => (s.outputs[0] as FakeGain).gain.value;
    expect(loops.map((s) => s.playbackRate.value)).toEqual([...T.flow.copies.map((c) => c.rate), 1]);
    expect(loops.map(gainOf)).toEqual([1, 0, 0, 0]);
    // It fades in, as the loops start part way through a car.
    const fade = ctx.gains.find((g) => g.gain.events.includes("linear"));
    expect(fade?.gain.events).toEqual(["set", "linear"]);
    expect(fade?.outputs).toContain(ctx.destination);
    // The copies share one loop; the jam has its own.
    expect(loops[1]?.buffer).toBe(loops[0]?.buffer);
    expect(loops[3]?.buffer).not.toBe(loops[0]?.buffer);
    const busy = trafficMix(100, 2);
    source.setMix(busy);
    expect(loops.map(gainOf)).toEqual([...busy.copies, busy.jam]);
    source.stop();
    for (const s of loops) expect(s.stopped).not.toBeNull();
  });
});

describe("Ambience and the traffic's loops", () => {
  const city = (cars: number, load: number): CityHeard => ({ cars: Array.from({ length: cars }, (_, i) => 100 + i), load, factories: [], filled: [], density: 0 });
  const view = (heard: CityHeard): AmbientView => ({ height: 100, band: zoomBand(100), seconds: 1 / 60, sites: [], width: 1000, running: true, city: heard });

  it("waits for the loops, made a little each frame, then starts the traffic and follows the cars and the congestion with its mix", () => {
    const { engine, contexts } = engineWith();
    const ambience = new Ambience(engine);
    engine.unlock();
    const ctx = first(contexts);
    // From nothing made, a frame makes only part of the loops, and the traffic waits.
    forgetTrafficLoops();
    ambience.update(view(city(3, 0.2)));
    expect(ambience.report().traffic).toMatchObject({ playing: false });
    expect(ambience.report().traffic.wanted).toBeGreaterThan(0);
    expect(ctx.sources.filter((s) => s.loop && s.playbackRate.value !== 1)).toHaveLength(0);
    // Once they are made, the next frame starts it.
    makeTrafficLoops(Infinity);
    ambience.update(view(city(3, 0.2)));
    expect(ambience.report().traffic.playing).toBe(true);
    const loops = ctx.sources.filter((s) => s.loop && s.playbackRate.value !== 1);
    expect(loops).toHaveLength(2);
    const gainOf = (s: FakeSource | undefined): number => (s?.outputs[0] as FakeGain).gain.value;
    expect(gainOf(loops[0])).toBe(0);
    ambience.update(view(city(60, 1.2)));
    expect(ambience.trafficMix()).toEqual(trafficMix(60, 1.2));
    expect(gainOf(loops[0])).toBeCloseTo(trafficMix(60, 1.2).copies[1] ?? 0);
  });
});
