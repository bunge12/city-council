// Issue M6-20 (#1074): the sound of buses and street life. What each layer's
// level, place and revs are from the buses and people on screen, the loops
// made in code (the same each time, without a seam, made a slice at a time,
// and not the filtered noise players heard as static), and what the ambience
// schedules on a fake audio context: a layer starts with its source in view
// and stops without it, and a bus pulling up hisses once.
import { beforeAll, describe, expect, it } from "vitest";
import { ZOOM_BANDS } from "../src/camera/config";
import { zoomBand } from "../src/camera/zoom-band";
import { Ambience, type AmbientView, type CityHeard } from "../src/sound/ambience";
import { busLayer, busRevs, busWeight, streetLifeLevel, type BusHeard } from "../src/sound/city-layers";
import { BUS_SOUND, DEFAULT_SOUND, HELD_VOICES, HUM, MAX_VOICES, STREET_LIFE, TRAFFIC_SOUND } from "../src/sound/config";
import { renderEngine, renderMurmur, renderSteps, streetLoops, streetMix } from "../src/sound/street-synth";
import { firingHz, forgetTrafficLoops, makeTrafficLoops } from "../src/sound/traffic-synth";
import { engineWith, first, type FakeContext } from "./fake-audio";

const STREET = 150;
const DISTRICT = 1500;
const CITY = 6000;

beforeAll(() => {
  makeTrafficLoops(Infinity);
  streetLoops.make(Infinity);
});

const bus = (over: Partial<BusHeard> = {}): BusHeard => ({ id: 1, x: 500, off: 0, speed: 10, standing: false, ...over });
const heard = (buses: BusHeard[], people: number[] = []): CityHeard => ({ cars: [], load: 0, factories: [], filled: [], density: 0, buses, people });
const viewAt = (height: number, city: CityHeard, extra: Partial<AmbientView> = {}): AmbientView => ({ height, band: zoomBand(height), seconds: 1 / 60, sites: [], width: 1000, running: true, city, ...extra });
const crowd = (n: number, x = 500): number[] => Array.from({ length: n }, () => x);

function playing(): { ambience: Ambience; ctx: FakeContext; engine: ReturnType<typeof engineWith>["engine"] } {
  const { engine, contexts } = engineWith();
  const ambience = new Ambience(engine);
  engine.unlock();
  return { ambience, ctx: first(contexts), engine };
}

/** Updates `ambience` for `seconds` at 60 frames a second, moving the clock. */
function run(ambience: Ambience, ctx: FakeContext, seconds: number, view: AmbientView): void {
  for (let i = 0; i < seconds * 60; i++) {
    ctx.currentTime += 1 / 60;
    ambience.update(view);
  }
}

describe("the bus layer", () => {
  it("is silent with no bus, louder nearer the middle of the screen and with more buses, and softer for one standing", () => {
    expect(busLayer([], STREET, 1000).level).toBe(0);
    const level = (...buses: BusHeard[]): number => busLayer(buses, STREET, 1000).level;
    expect(level(bus({ off: 1 }))).toBeGreaterThan(0);
    expect(level(bus())).toBeGreaterThan(level(bus({ off: 0.8 })));
    expect(level(bus(), bus({ id: 2 }))).toBeGreaterThan(level(bus()));
    expect(level(bus({ standing: true }))).toBeLessThan(level(bus()));
    expect(level(...Array.from({ length: 50 }, (_, id) => bus({ id })))).toBeCloseTo(BUS_SOUND.level);
    expect(busWeight(bus())).toBe(1);
  });

  it("is placed left or right where the buses are, the nearest counting most", () => {
    const pan = (...buses: BusHeard[]): number => busLayer(buses, STREET, 1000).pan;
    expect(pan(bus({ x: 0, off: 1 }))).toBeCloseTo(-BUS_SOUND.panSpread);
    expect(pan(bus({ x: 1000, off: 1 }))).toBeCloseTo(BUS_SOUND.panSpread);
    expect(pan(bus({ x: 300, off: 0.4 }), bus({ id: 2, x: 1000, off: 1 }))).toBeLessThan(0);
  });

  it("has an engine that idles at a stop, climbs in each gear and drops as it changes", () => {
    expect(busRevs(0)).toBe(BUS_SOUND.idleRevs);
    let falls = 0;
    for (let v = 0.1; v < 40; v += 0.1) {
      const [was, now] = [busRevs(v - 0.1), busRevs(v)];
      expect(now).toBeGreaterThanOrEqual(BUS_SOUND.idleRevs);
      expect(now).toBeLessThanOrEqual(1);
      if (now < was - 0.05) falls++;
    }
    expect(falls).toBe(BUS_SOUND.gears.length - 1);
    expect(busLayer([bus({ standing: true })], STREET, 1000).revs).toBeCloseTo(BUS_SOUND.idleRevs);
  });

  it("fires lower than any car, even at full revs", () => {
    expect(BUS_SOUND.engine.firingHz).toBeLessThan(firingHz(TRAFFIC_SOUND.engine.rpm[0]));
  });
});

describe("the street life layer", () => {
  it("grows with the people on screen up to a limit", () => {
    expect(streetLifeLevel(0, STREET)).toBe(0);
    expect(streetLifeLevel(5, STREET)).toBeGreaterThan(0);
    expect(streetLifeLevel(30, STREET)).toBeGreaterThan(streetLifeLevel(5, STREET));
    expect(streetLifeLevel(1000, STREET)).toBeCloseTo(STREET_LIFE.level);
  });

  it("is footsteps alone for a person or two, with voices as a crowd gathers, always as loud together", () => {
    expect(streetMix(1).murmur.every((g) => g === 0)).toBe(true);
    expect(streetMix(1).steps[0]).toBe(1);
    expect(streetMix(20).murmur[0]).toBeGreaterThan(0);
    for (const people of [0, 1, 5, 12, 40, 200]) {
      const mix = streetMix(people);
      expect([...mix.steps, ...mix.murmur].reduce((s, g) => s + g * g, 0)).toBeCloseTo(1);
    }
  });
});

describe("pulling out", () => {
  it("fades both out by the street band's top, where the hum has taken over", () => {
    for (const height of [ZOOM_BANDS.streetBelow, DISTRICT, CITY]) {
      expect(busLayer([bus()], height, 1000).level).toBe(0);
      expect(streetLifeLevel(50, height)).toBe(0);
    }
    const between = (STREET + ZOOM_BANDS.streetBelow) / 2 + 100;
    expect(streetLifeLevel(50, between)).toBeLessThan(streetLifeLevel(50, STREET));
    expect(busLayer([bus()], between, 1000).level).toBeLessThan(busLayer([bus()], STREET, 1000).level);
  });
});

describe("the loops", () => {
  const loops = [
    ["engine", renderEngine, BUS_SOUND.renderRate, TRAFFIC_SOUND.rms],
    ["steps", renderSteps, STREET_LIFE.steps.renderRate, STREET_LIFE.steps.rms],
    ["murmur", renderMurmur, STREET_LIFE.murmur.renderRate, STREET_LIFE.murmur.rms],
  ] as const;

  it.each(loops)("%s comes out the same each time, loud enough, unclipped and without a seam", (_name, render, _rate, rms) => {
    const sound = render();
    expect(render()).toEqual(sound);
    let most = 0;
    let sum = 0;
    let step = 0;
    for (let i = 0; i < sound.length; i++) {
      const v = sound[i] as number;
      most = Math.max(most, Math.abs(v));
      sum += v * v;
      if (i > 0) step = Math.max(step, Math.abs(v - (sound[i - 1] as number)));
    }
    expect(most).toBeLessThanOrEqual(TRAFFIC_SOUND.peak + 1e-6);
    // Its set level is reached, not cut short by its peak.
    expect(Math.sqrt(sum / sound.length)).toBeCloseTo(rms, 3);
    expect(Math.abs((sound[0] as number) - (sound[sound.length - 1] as number))).toBeLessThanOrEqual(step);
  });

  /** RMS of each `seconds` of `data`. */
  const levels = (data: Float32Array, rate: number, seconds: number): number[] => {
    const size = Math.floor(rate * seconds);
    const out: number[] = [];
    for (let from = 0; from + size <= data.length; from += size) {
      let sum = 0;
      for (let i = from; i < from + size; i++) sum += (data[i] as number) ** 2;
      out.push(Math.sqrt(sum / size));
    }
    return out.sort((a, b) => a - b);
  };

  it("has an engine that runs steadily, so the view alone makes it swell, and repeats with its firings", () => {
    const sound = renderEngine();
    const level = levels(sound, BUS_SOUND.renderRate, 0.5);
    expect((level.at(-1) ?? 0) / (level[0] ?? 1)).toBeLessThan(1.5);
    // Noise is no more like itself one firing later than at any other time.
    const like = (lag: number): number => {
      let [xy, xx] = [0, 0];
      for (let i = 0; i + lag < sound.length; i++) {
        xy += (sound[i] as number) * (sound[i + lag] as number);
        xx += (sound[i] as number) ** 2;
      }
      return xy / xx;
    };
    const firing = BUS_SOUND.renderRate / BUS_SOUND.engine.firingHz;
    expect(like(Math.round(firing))).toBeGreaterThan(0.3);
    expect(like(Math.round(firing))).toBeGreaterThan(like(Math.round(firing / 2)) + 0.3);
  });

  it("has footsteps that are short taps with quiet between them, and voices that start and stop", () => {
    const steps = levels(renderSteps(), STREET_LIFE.steps.renderRate, 0.02);
    const middle = steps[Math.floor(steps.length / 2)] ?? 1;
    expect((steps[Math.floor(steps.length * 0.98)] ?? 0) / middle).toBeGreaterThan(5);
    const voices = levels(renderMurmur(), STREET_LIFE.murmur.renderRate, 0.05);
    expect((voices[Math.floor(voices.length * 0.9)] ?? 0) / (voices[Math.floor(voices.length * 0.2)] ?? 1)).toBeGreaterThan(2);
  });

  it("are made a slice at a time, and come out as made at once", () => {
    streetLoops.forget();
    let slices = 1;
    let made = streetLoops.make(1);
    expect(made).toBeNull();
    while (!made) {
      made = streetLoops.make(1);
      slices++;
    }
    // Some 90 ms of work in all, so a slice is a small part of a frame's 2 ms.
    expect(slices).toBeGreaterThan(1000);
    expect(made.engine).toEqual(renderEngine());
    expect(made.steps).toEqual(renderSteps());
    expect(made.murmur).toEqual(renderMurmur());
  });
});

describe("Ambience with buses and street life", () => {
  it("starts each layer with its source in view and stops it without", () => {
    const { ambience, ctx } = playing();
    ambience.update(viewAt(STREET, heard([])));
    expect(ambience.report().buses).toMatchObject({ playing: false, level: 0, buses: 0 });
    expect(ambience.report().street).toMatchObject({ playing: false, level: 0, people: 0 });
    const before = ctx.sources.length;
    ambience.update(viewAt(STREET, heard([bus({ x: 100, off: 0.8 })])));
    let r = ambience.report();
    expect(r.buses).toMatchObject({ playing: true, buses: 1, standing: 0 });
    expect(r.buses.pan).toBeLessThan(0);
    expect(r.street.playing).toBe(false);
    expect(ctx.sources.length).toBe(before + 1);
    ambience.update(viewAt(STREET, heard([], crowd(20, 900))));
    r = ambience.report();
    expect(r.buses).toMatchObject({ playing: false, level: 0 });
    expect(r.street).toMatchObject({ playing: true, people: 20 });
    expect(r.street.pan).toBeGreaterThan(0);
    run(ambience, ctx, HUM.linger + 0.5, viewAt(STREET, heard([])));
    expect(ambience.report().street.playing).toBe(false);
    expect(ctx.sources.slice(before).every((s) => s.stopped !== null)).toBe(true);
  });

  it("plays one engine however many buses, its speed following their revs", () => {
    const { ambience, ctx, engine } = playing();
    const many = Array.from({ length: 40 }, (_, id) => bus({ id, standing: true }));
    ambience.update(viewAt(STREET, heard(many)));
    expect(ctx.sources.filter((s) => s.playbackRate.value === BUS_SOUND.idleRevs)).toHaveLength(1);
    const source = ctx.sources.find((s) => s.playbackRate.value === BUS_SOUND.idleRevs);
    ambience.update(viewAt(STREET, heard(many.map((b) => ({ ...b, standing: false, speed: BUS_SOUND.gears[0] - 0.01 })))));
    expect(source?.playbackRate.value).toBeCloseTo(1, 1);
    expect(engine.voices).toBe(1);
  });

  it("hisses once as a bus that was driving pulls up, where it is, and not for one already standing or one come into view", () => {
    const { ambience, ctx } = playing();
    run(ambience, ctx, 1, viewAt(STREET, heard([bus({ standing: true, speed: 0 })])));
    expect(ambience.report().buses.hisses).toBe(0);
    run(ambience, ctx, 1, viewAt(STREET, heard([bus({ x: 200 })])));
    expect(ambience.report().buses.hisses).toBe(0);
    run(ambience, ctx, 3, viewAt(STREET, heard([bus({ x: 200, standing: true, speed: 0 })])));
    expect(ambience.report().buses).toMatchObject({ hisses: 1, last: "played" });
    expect(ctx.panners.at(-1)?.pan.value).toBeLessThan(0);
  });

  it("does not hiss for every one of many buses pulling up at once", () => {
    const { ambience, ctx } = playing();
    const many = Array.from({ length: 30 }, (_, id) => bus({ id }));
    ambience.update(viewAt(STREET, heard(many)));
    run(ambience, ctx, 1, viewAt(STREET, heard(many.map((b) => ({ ...b, standing: true })))));
    expect(ambience.report().buses.hisses).toBe(1);
  });

  it("is silent while paused, in the district band and the city band, and a bus pulls up once the game runs again", () => {
    const { ambience, ctx } = playing();
    const city = heard([bus()], crowd(30));
    ambience.update(viewAt(STREET, city));
    for (const view of [viewAt(STREET, city, { running: false }), viewAt(DISTRICT, city), viewAt(CITY, city)]) {
      ambience.update(view);
      expect(ambience.report().buses).toMatchObject({ playing: false, level: 0 });
      expect(ambience.report().street).toMatchObject({ playing: false, level: 0 });
    }
    ambience.update(viewAt(STREET, heard([bus({ standing: true })])));
    expect(ambience.report().buses.hisses).toBe(1);
    expect(ctx.sources.length).toBeGreaterThan(0);
  });

  it("schedules nothing muted or at zero ambience volume", () => {
    for (const settings of [{ ...DEFAULT_SOUND, muted: true }, { ...DEFAULT_SOUND, ambience: 0 }]) {
      const { engine, contexts } = engineWith(settings);
      const ambience = new Ambience(engine);
      engine.unlock();
      ambience.update(viewAt(STREET, heard([bus()], crowd(30))));
      ambience.update(viewAt(STREET, heard([bus({ standing: true })], crowd(30))));
      expect(first(contexts).sources).toHaveLength(0);
      expect(ambience.report().buses).toMatchObject({ playing: false, hisses: 0 });
      expect(ambience.report().street.playing).toBe(false);
    }
  });

  it("takes a voice for each layer and leaves the cues theirs", () => {
    const { ambience, engine } = playing();
    // Between the street band's middle and its top every held layer plays.
    const all: CityHeard = { ...heard([bus()], crowd(30)), cars: crowd(20), factories: [500], filled: [100], density: 200 };
    ambience.update(viewAt(450, all));
    expect(engine.voices).toBe(HELD_VOICES);
    for (let i = 0; i < MAX_VOICES; i++) expect(engine.play("road")).toBe("played");
    expect(engine.play("road")).toBe("capped");
  });

  it("waits for the loops, made in frames of their own after the traffic's", () => {
    forgetTrafficLoops();
    streetLoops.forget();
    const { ambience } = playing();
    const view = viewAt(STREET, heard([bus()], crowd(30)));
    ambience.update(view);
    expect(ambience.report().buses).toMatchObject({ playing: false });
    expect(ambience.report().buses.wanted).toBeGreaterThan(0);
    makeTrafficLoops(Infinity);
    streetLoops.make(Infinity);
    ambience.update(view);
    expect(ambience.report().buses.playing).toBe(true);
    expect(ambience.report().street.playing).toBe(true);
  });
});
