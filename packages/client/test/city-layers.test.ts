// Issue M5-20: traffic, industry and the city hum. Each layer's level from
// what is in view, how pulling out blends traffic and industry into the
// hum, where each is placed, and what the ambience schedules on a fake audio
// context: one source per layer however many cars or factories, nothing
// muted, and a voice from the cap for each layer playing.
import { beforeAll, describe, expect, it } from "vitest";
import { ZOOM_BANDS } from "../src/camera/config";
import { zoomBand } from "../src/camera/zoom-band";
import { Ambience, type AmbientView, type CityHeard } from "../src/sound/ambience";
import { humLevel, humRadius, humShare, industryLevel, panOf, streetShare, trafficLevel } from "../src/sound/city-layers";
import { DEFAULT_SOUND, HUM, INDUSTRY_SOUND, MAX_VOICES, STREET_BLEND, TRAFFIC_SOUND } from "../src/sound/config";
import { makeTrafficLoops } from "../src/sound/traffic-synth";
import { engineWith, first, type FakeGain } from "./fake-audio";

/** The traffic's loops a source plays (#620): copies of the flowing cars, and the jam. */
const TRAFFIC_LOOPS = TRAFFIC_SOUND.flow.copies.length + 1;

// In play the traffic waits for its loops, made a little each frame (#620); here they are made before any test.
beforeAll(() => {
  makeTrafficLoops(Infinity);
});

const STREET = 200;
const DISTRICT = 1500;
const CITY = 6000;

/** A busy avenue at street zoom: cars across the screen on jammed roads, two factories left of middle, a dense view. */
const BUSY: CityHeard = {
  cars: Array.from({ length: 60 }, (_, i) => 100 + i * 10),
  load: 1.2,
  factories: [200, 300],
  filled: [300, 300],
  density: 400,
};

const NO_CARS: CityHeard = { ...BUSY, cars: [] };

function viewAt(height: number, city: CityHeard = BUSY, extra: Partial<AmbientView> = {}): AmbientView {
  return { height, band: zoomBand(height), seconds: 1 / 60, sites: [], width: 1000, running: true, city, ...extra };
}

describe("traffic level", () => {
  it("is silent with no car on screen, and grows with the cars drawn up to a limit", () => {
    expect(trafficLevel(0, 1, STREET)).toBe(0);
    expect(trafficLevel(5, 0.5, STREET)).toBeGreaterThan(0);
    expect(trafficLevel(20, 0.5, STREET)).toBeGreaterThan(trafficLevel(5, 0.5, STREET));
    expect(trafficLevel(TRAFFIC_SOUND.fullCars, 0.5, STREET)).toBe(trafficLevel(TRAFFIC_SOUND.fullCars * 5, 0.5, STREET));
  });

  it("is louder on congested roads than on clear ones, by up to the share congestion adds", () => {
    const clear = trafficLevel(TRAFFIC_SOUND.fullCars, 0, STREET);
    const jammed = trafficLevel(TRAFFIC_SOUND.fullCars, TRAFFIC_SOUND.jamLoad, STREET);
    expect(clear).toBeCloseTo(TRAFFIC_SOUND.level * TRAFFIC_SOUND.calm);
    expect(jammed).toBeCloseTo(TRAFFIC_SOUND.level);
    expect(trafficLevel(TRAFFIC_SOUND.fullCars, 0.5, STREET)).toBeGreaterThan(clear);
    expect(trafficLevel(TRAFFIC_SOUND.fullCars, 0.5, STREET)).toBeLessThan(jammed);
    expect(trafficLevel(TRAFFIC_SOUND.fullCars, 3, STREET)).toBeCloseTo(jammed);
  });

  it("is heard in the street band only", () => {
    expect(trafficLevel(30, 1, DISTRICT)).toBe(0);
    expect(trafficLevel(30, 1, CITY)).toBe(0);
    expect(trafficLevel(30, 1, ZOOM_BANDS.streetBelow)).toBe(0);
  });
});

describe("industry level", () => {
  it("follows the jobs filled in factories on screen, up to a limit, in the street band", () => {
    expect(industryLevel(0, STREET)).toBe(0);
    expect(industryLevel(50, STREET)).toBeGreaterThan(0);
    expect(industryLevel(200, STREET)).toBeGreaterThan(industryLevel(50, STREET));
    expect(industryLevel(INDUSTRY_SOUND.fullJobs, STREET)).toBeCloseTo(INDUSTRY_SOUND.level);
    expect(industryLevel(INDUSTRY_SOUND.fullJobs * 4, STREET)).toBeCloseTo(INDUSTRY_SOUND.level);
    expect(industryLevel(400, DISTRICT)).toBe(0);
  });
});

describe("city hum level", () => {
  it("scales with how dense the view is", () => {
    expect(humLevel(0, DISTRICT)).toBe(0);
    expect(humLevel(20, DISTRICT)).toBeGreaterThan(0);
    expect(humLevel(100, DISTRICT)).toBeGreaterThan(humLevel(20, DISTRICT));
    expect(humLevel(HUM.fullDensity, DISTRICT)).toBeCloseTo(HUM.level);
    expect(humLevel(HUM.fullDensity * 3, DISTRICT)).toBeCloseTo(HUM.level);
  });

  it("is full in the district band, faint in the city band, and not heard close in at street zoom", () => {
    expect(humLevel(HUM.fullDensity, STREET)).toBe(0);
    expect(humLevel(HUM.fullDensity, DISTRICT)).toBeCloseTo(HUM.level);
    expect(humLevel(HUM.fullDensity, CITY)).toBeCloseTo(HUM.level * HUM.city);
    expect(humLevel(HUM.fullDensity, CITY)).toBeGreaterThan(0);
  });

  it("counts a wider circle of ground the higher the camera, within limits", () => {
    expect(humRadius(10)).toBe(HUM.leastRadius);
    expect(humRadius(DISTRICT)).toBeGreaterThan(humRadius(STREET));
    expect(humRadius(100_000)).toBe(HUM.mostRadius);
  });
});

describe("pulling out blends traffic and industry into the hum", () => {
  it("fades traffic and industry out over the street band's top while the hum fades in, with no jump", () => {
    expect(streetShare(STREET_BLEND.from)).toBe(1);
    expect(streetShare(ZOOM_BANDS.streetBelow)).toBe(0);
    let last = { street: 1, hum: 0 };
    for (let h = 50; h <= 8000; h += 25) {
      const now = { street: streetShare(h), hum: humShare(h) };
      expect(now.street).toBeLessThanOrEqual(last.street);
      expect(Math.abs(now.street - last.street)).toBeLessThan(0.2);
      expect(Math.abs(now.hum - last.hum)).toBeLessThan(0.2);
      // Over the blend, what traffic and industry lose the hum gains.
      if (h <= ZOOM_BANDS.streetBelow) expect(now.street + now.hum).toBeCloseTo(1);
      last = now;
    }
  });
});

describe("pan", () => {
  it("places a layer where its sources are on average, weighted by how loud each is", () => {
    expect(panOf([], 1000, 0.6)).toBe(0);
    expect(panOf([500], 1000, 0.6)).toBeCloseTo(0);
    expect(panOf([0, 100], 1000, 0.6)).toBeLessThan(-0.4);
    expect(panOf([900, 1000], 1000, 0.6)).toBeGreaterThan(0.4);
    expect(panOf([0, 1000], 1000, 0.7, [1, 3])).toBeCloseTo(0.35);
  });
});

describe("Ambience with the city layers", () => {
  it("plays one source for traffic, one for industry and none for the hum over a busy avenue at street zoom, however many cars", () => {
    const { engine, contexts } = engineWith();
    const ambience = new Ambience(engine);
    engine.unlock();
    const ctx = first(contexts);
    for (let i = 0; i < 30; i++) ambience.update(viewAt(STREET));
    const r = ambience.report();
    expect(r.traffic).toMatchObject({ playing: true, cars: 60 });
    expect(r.traffic.level).toBeCloseTo(TRAFFIC_SOUND.level);
    expect(r.industry).toMatchObject({ playing: true, factories: 2, filled: 600 });
    expect(r.industry.level).toBeCloseTo(INDUSTRY_SOUND.level);
    expect(r.industry.pan).toBeLessThan(0);
    expect(r.hum).toMatchObject({ level: 0, playing: false });
    // The wind and industry, each one loop, and traffic's few loops, each started once.
    expect(ctx.sources.filter((s) => s.loop)).toHaveLength(2 + TRAFFIC_LOOPS);
    // Two held layers take a voice each.
    expect(r.voices).toBe(2);
    // Each panned layer has one panner, following the view.
    const traffic = engine.layer("traffic").input() as unknown as { pan: { value: number } };
    expect(traffic.pan.value).toBeCloseTo(r.traffic.pan);
  });

  it("plays the hum in the district band, and traffic and industry not at all", () => {
    const { engine, contexts } = engineWith();
    const ambience = new Ambience(engine);
    engine.unlock();
    ambience.update(viewAt(DISTRICT));
    const r = ambience.report();
    expect(r.hum.playing).toBe(true);
    expect(r.hum.level).toBeCloseTo(HUM.level);
    expect(r.traffic).toMatchObject({ level: 0, playing: false });
    expect(r.industry).toMatchObject({ level: 0, playing: false });
    const hum = engine.layer("hum").input() as unknown as FakeGain;
    expect(hum.gain.value).toBeCloseTo(HUM.level);
    // Pulling back in, the hum is not heard, and its source stops a moment later.
    const ctx = first(contexts);
    const humSource = ctx.sources.filter((s) => s.loop).at(-1);
    ambience.update(viewAt(STREET));
    expect(ambience.report().hum).toMatchObject({ level: 0, playing: false });
    for (let i = 0; i < (HUM.linger + 0.5) * 60; i++) ambience.update(viewAt(STREET));
    expect(humSource?.stopped).not.toBeNull();
  });

  it("keeps the hum faint beside the wind in the city band", () => {
    const { engine } = engineWith();
    const ambience = new Ambience(engine);
    engine.unlock();
    ambience.update(viewAt(CITY));
    const r = ambience.report();
    expect(r.hum.level).toBeCloseTo(HUM.level * HUM.city);
    expect(r.hum.level).toBeLessThan(r.wind.level);
  });

  it("stops traffic while the city is paused, as the cars stand still", () => {
    const { engine } = engineWith();
    const ambience = new Ambience(engine);
    engine.unlock();
    ambience.update(viewAt(STREET, BUSY, { running: false }));
    expect(ambience.report().traffic).toMatchObject({ level: 0, playing: false });
    expect(ambience.report().industry.playing).toBe(true);
  });

  it("muted, or at zero ambience volume, schedules no layer and reports every one at zero", () => {
    for (const settings of [{ ...DEFAULT_SOUND, muted: true }, { ...DEFAULT_SOUND, ambience: 0 }]) {
      const { engine, contexts } = engineWith(settings);
      const ambience = new Ambience(engine);
      engine.unlock();
      const ctx = first(contexts);
      for (const h of [CITY, DISTRICT, STREET]) ambience.update(viewAt(h));
      const r = ambience.report();
      expect(ctx.sources).toHaveLength(0);
      expect(ctx.panners).toHaveLength(0);
      for (const layer of [r.traffic, r.industry, r.hum]) expect(layer).toMatchObject({ level: 0, playing: false });
      expect(r.traffic.wanted).toBeGreaterThan(0);
      expect(r.voices).toBe(0);
    }
  });

  it("stops every layer when the player mutes, and starts them again on unmute", () => {
    const { engine, contexts } = engineWith();
    const ambience = new Ambience(engine);
    engine.unlock();
    const ctx = first(contexts);
    ambience.update(viewAt(STREET));
    const running = ctx.sources.filter((s) => s.loop);
    engine.setSettings({ ...DEFAULT_SOUND, muted: true });
    ambience.update(viewAt(STREET));
    for (const s of running) expect(s.stopped).not.toBeNull();
    expect(ambience.report().voices).toBe(0);
    engine.setSettings({ ...DEFAULT_SOUND });
    ambience.update(viewAt(STREET));
    expect(ambience.report().traffic.playing).toBe(true);
  });

  it("counts each layer toward the voice cap, and does not start one while every voice is in use", () => {
    // Two voices for cues and one more for the held layers.
    const { engine } = engineWith(undefined, 2, 1);
    const ambience = new Ambience(engine);
    engine.unlock();
    expect(engine.play("bulldoze")).toBe("played");
    expect(engine.play("bulldoze")).toBe("played");
    // Traffic takes the last voice; industry finds none.
    ambience.update(viewAt(STREET));
    const r = ambience.report();
    expect(r.voices).toBe(3);
    expect(r.traffic.playing).toBe(true);
    expect(r.industry).toMatchObject({ playing: false, level: 0 });
    expect(engine.play("road")).toBe("capped");
  });

  it("does not give the cues more voices than before while the layers are silent", () => {
    const { engine } = engineWith();
    engine.unlock();
    for (let i = 0; i < MAX_VOICES; i++) expect(engine.play("road")).toBe("played");
    expect(engine.play("road")).toBe("capped");
  });

  it("keeps traffic's source running a moment after the last car leaves the screen, so cars at the edge do not restart it", () => {
    const { engine, contexts } = engineWith();
    const ambience = new Ambience(engine);
    engine.unlock();
    const ctx = first(contexts);
    ambience.update(viewAt(STREET));
    const started = ctx.sources.filter((s) => s.loop).length;
    // Cars come and go faster than the linger: the one source runs on.
    for (let k = 0; k < 10; k++) {
      for (let i = 0; i < 20; i++) ambience.update(viewAt(STREET, NO_CARS));
      expect(ambience.report().traffic.playing).toBe(false);
      ambience.update(viewAt(STREET));
      expect(ambience.report().traffic.playing).toBe(true);
    }
    expect(ctx.sources.filter((s) => s.loop)).toHaveLength(started);
    // Gone for longer, it stops and frees its voice.
    for (let i = 0; i < (HUM.linger + 0.5) * 60; i++) ambience.update(viewAt(STREET, NO_CARS));
    expect(ctx.sources.filter((s) => s.loop && s.stopped === null)).toHaveLength(started - TRAFFIC_LOOPS);
  });

  it("leaves the cues their voices with every layer playing", () => {
    const { engine } = engineWith();
    const ambience = new Ambience(engine);
    engine.unlock();
    ambience.update(viewAt(STREET));
    ambience.update(viewAt(400));
    const r = ambience.report();
    // Between the street band's middle and top all three play at once.
    expect([r.traffic.playing, r.industry.playing, r.hum.playing]).toEqual([true, true, true]);
    // The cues keep every voice they had before the layers came.
    for (let i = 0; i < MAX_VOICES; i++) expect(engine.play("road")).toBe("played");
  });
});
