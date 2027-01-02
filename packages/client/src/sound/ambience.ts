// The ambient layers (issue M3-19): wind and open air, always, strongest in
// the city zoom band; construction while buildings go up in view, in the
// street band only. M5-20 adds traffic, industry and the city hum
// (city-layers.ts), and M6-20 buses and street life. All are synthesised (config.ts); there are no audio
// files. The view calls `update` once a frame with the camera's height,
// where on screen the buildings the renderer is drawing under construction
// sit, and what the city layers hear, so the sim is never asked.

import { ZOOM_BANDS } from "../camera/config";
import type { ZoomBand } from "../camera/zoom-band";
import { BUS_SOUND, HUM, INDUSTRY_SOUND, CONSTRUCTION_SOUND, STREET_LIFE, TRAFFIC_SOUND, WIND } from "./config";
import {
  busLayer,
  humLevel,
  industryLevel,
  panOf,
  startBuses,
  startHum,
  startIndustry,
  startStreetLife,
  startTraffic,
  streetLifeLevel,
  trafficLevel,
  type BusHeard,
  type BusSource,
  type StreetSource,
  type TrafficSource,
} from "./city-layers";
import { streetLoops, streetMix, type StreetMix } from "./street-synth";
import { makeTrafficLoops, trafficMix, type TrafficMix } from "./traffic-synth";
import type { AmbienceBlock, CueOutcome, SoundContext, SoundEngine } from "./engine";

/** The wind layer's level for a camera `height` metres above the ground: faint in the street band, rising through the district band, full in the city band. */
export function windLevel(height: number, bands: { streetBelow: number; districtBelow: number } = ZOOM_BANDS): number {
  const t = Math.min(1, Math.max(0, (height - bands.streetBelow) / (bands.districtBelow - bands.streetBelow)));
  return WIND.street + (WIND.city - WIND.street) * t;
}

/** The construction layer's level in zoom band `band`: heard in the street band only. */
export function constructionLevel(band: ZoomBand): number {
  return band === "street" ? CONSTRUCTION_SOUND.level : 0;
}

/** Where a sound from `x` pixels across a screen `width` wide is placed: -spread at the left edge, 0 in the middle, spread at the right. */
export function panAt(x: number, width: number, spread: number = CONSTRUCTION_SOUND.panSpread): number {
  if (!(width > 0)) return 0;
  const across = Math.min(1, Math.max(-1, (x / width) * 2 - 1));
  return across * spread;
}

/** Seconds to the next construction sound with `sites` buildings going up in view, for a `roll` from 0 to 1. */
export function constructionGap(sites: number, roll: number): number {
  const base = CONSTRUCTION_SOUND.gapMin + (CONSTRUCTION_SOUND.gapMax - CONSTRUCTION_SOUND.gapMin) * roll;
  return base / Math.min(CONSTRUCTION_SOUND.busiest, Math.sqrt(Math.max(1, sites)));
}

/** What the ambience reads from the view each frame. */
export interface AmbientView {
  /** The camera's height above the ground below it, metres. */
  height: number;
  band: ZoomBand;
  /** Seconds since the last frame. */
  seconds: number;
  /** How far across the screen, in pixels, each building going up in view sits. */
  sites: readonly number[];
  /** The screen's width in pixels. */
  width: number;
  /** Whether game time runs. A paused city's buildings stand still, and so does their noise. */
  running: boolean;
  /** What traffic, industry and the hum hear (M5-20). Without it they are silent. */
  city?: CityHeard;
}

/** What the city layers hear from the view (M5-20). */
export interface CityHeard {
  /** How far across the screen, in pixels, each car drawn on screen is. */
  cars: readonly number[];
  /** Volume over capacity of the roads those cars are on, on average. */
  load: number;
  /** How far across the screen each factory on screen is, and its jobs filled, in the same order. */
  factories: readonly number[];
  filled: readonly number[];
  /** People and jobs filled per hectare round the point the camera looks at. */
  density: number;
  /** The buses drawn on screen (M6-20). Without them no bus is heard. */
  buses?: readonly BusHeard[];
  /** How far across the screen, in pixels, each person on foot drawn on screen is (M6-20). */
  people?: readonly number[];
}

/** A held city layer, for the test hook. */
export interface CityLayerReport {
  /** The level heard: what the view asks for while the source runs, else 0. Muted, or at zero ambience volume, it is 0. */
  level: number;
  /** The level the view asks for from what is in view, heard or not. */
  wanted: number;
  /** Whether it is heard: its source runs, with a level above zero. The source runs on a moment at zero before it stops. */
  playing: boolean;
  /** Where it is placed, -1 left to 1 right. */
  pan: number;
}

const NOTHING_HEARD: CityHeard = { cars: [], load: 0, factories: [], filled: [], density: 0 };

/** What the ambience is doing, for the test hook. */
export interface AmbienceReport {
  wind: { level: number; playing: boolean };
  construction: {
    level: number;
    /** Buildings going up in view. */
    sites: number;
    /** Whether the layer is heard: in the street band, with buildings going up in view, game time running, and the ambience audible. */
    playing: boolean;
    /** Sounds the layer has played, and what became of the last it asked for. */
    played: number;
    last: CueOutcome | null;
    /** Where the last sound played was placed, -1 left to 1 right. */
    pan: number | null;
  };
  /** Cars drawn on screen, and the congestion of their roads. Paused, the cars stand still and the layer is silent. */
  traffic: CityLayerReport & { cars: number; load: number };
  /** Factories on screen and their jobs filled. */
  industry: CityLayerReport & { factories: number; filled: number };
  /** Buses on screen, those of them standing, the engine's revs, and the hisses of brakes and doors played as buses pulled up, with what became of the last asked for. Paused, the buses stand still and the layer is silent. */
  buses: CityLayerReport & { buses: number; standing: number; revs: number; hisses: number; last: CueOutcome | null };
  /** People on foot on screen. Paused, they stand still and the layer is silent. */
  street: CityLayerReport & { people: number };
  /** People and jobs filled per hectare round the view. */
  hum: CityLayerReport & { density: number };
  /** Voices in use, of the cap the cues share. */
  voices: number;
  /** Why nothing is scheduled, or null when the ambience may be heard. */
  blocked: AmbienceBlock | null;
}

/** Whether a mix moved enough to be worth setting again: not on every frame's small change. */
function gainsMoved(a: readonly number[], b: readonly number[]): boolean {
  return b.some((g, i) => Math.abs(g - (a[i] ?? 0)) > 0.01);
}

/** The longest frame the construction timer counts, so a tab coming back from the background does not owe a burst. */
const LONGEST_FRAME = 0.5;

export class Ambience {
  private readonly wind;
  private readonly construction;
  private readonly traffic;
  private readonly industry;
  private readonly hum;
  private readonly buses;
  private readonly street;
  /** Seconds until the next construction sound, while the layer plays. */
  private untilNext = 0;
  private constructionOn = false;
  /** Seconds each city layer has been at zero, so its source runs on a little before it stops. */
  private readonly quiet = { traffic: Infinity, industry: Infinity, hum: Infinity, buses: Infinity, street: Infinity };
  /** The traffic's mix of loops from what is in view (#620), and the running source it is set on. */
  private mix: TrafficMix = trafficMix(0, 0);
  private trafficSource: TrafficSource | null = null;
  /** Starts the traffic with the mix the view last asked for, and keeps it so later changes reach it. */
  private readonly startTrafficHeld = (ctx: SoundContext, out: AudioNode): (() => void) => {
    const source = startTraffic(ctx, out, this.mix);
    this.trafficSource = source;
    return () => {
      source.stop();
      if (this.trafficSource === source) this.trafficSource = null;
    };
  };
  /** The engine's revs from the buses in view (M6-20), and the running source they are set on. */
  private revs: number = BUS_SOUND.idleRevs;
  private busSource: BusSource | null = null;
  private readonly startBusesHeld = (ctx: SoundContext, out: AudioNode): (() => void) => {
    const source = startBuses(ctx, out, this.revs);
    this.busSource = source;
    return () => {
      source.stop();
      if (this.busSource === source) this.busSource = null;
    };
  };
  /** The buses that were on screen and driving last frame: one of them now standing has just pulled up. */
  private driving = new Set<number>();
  /** Seconds since the last hiss. */
  private sinceHiss = Infinity;
  /** The mix of footsteps and voices from the people in view (M6-20), and the running source it is set on. */
  private crowd: StreetMix = streetMix(0);
  private streetSource: StreetSource | null = null;
  private readonly startStreetHeld = (ctx: SoundContext, out: AudioNode): (() => void) => {
    const source = startStreetLife(ctx, out, this.crowd);
    this.streetSource = source;
    return () => {
      source.stop();
      if (this.streetSource === source) this.streetSource = null;
    };
  };
  /** Set when a Web Audio call threw: the ambience stays silent rather than stop the frame loop it runs in. */
  private failed = false;
  private report_: AmbienceReport = {
    wind: { level: 0, playing: false },
    construction: { level: 0, sites: 0, playing: false, played: 0, last: null, pan: null },
    traffic: { level: 0, wanted: 0, playing: false, pan: 0, cars: 0, load: 0 },
    industry: { level: 0, wanted: 0, playing: false, pan: 0, factories: 0, filled: 0 },
    buses: { level: 0, wanted: 0, playing: false, pan: 0, buses: 0, standing: 0, revs: BUS_SOUND.idleRevs, hisses: 0, last: null },
    street: { level: 0, wanted: 0, playing: false, pan: 0, people: 0 },
    hum: { level: 0, wanted: 0, playing: false, pan: 0, density: 0 },
    voices: 0,
    blocked: "locked",
  };

  constructor(
    private readonly engine: SoundEngine,
    private readonly random: () => number = Math.random,
  ) {
    this.wind = engine.layer("wind");
    this.construction = engine.layer("construction");
    this.traffic = engine.layer("traffic", { panned: true });
    this.industry = engine.layer("industry", { panned: true });
    this.hum = engine.layer("hum");
    this.buses = engine.layer("buses", { panned: true });
    this.street = engine.layer("street", { panned: true });
  }

  update(view: AmbientView): void {
    if (this.failed) return;
    try {
      this.step(view);
    } catch (error) {
      this.failed = true;
      console.warn("Ambient sound stopped after an error", error);
      try {
        this.engine.hold("wind", false, startWind);
        this.engine.hold("traffic", false, this.startTrafficHeld);
        this.engine.hold("industry", false, startIndustry);
        this.engine.hold("hum", false, startHum);
        this.engine.hold("buses", false, this.startBusesHeld);
        this.engine.hold("street", false, this.startStreetHeld);
      } catch {
        // Nothing more to stop.
      }
    }
  }

  private step(view: AmbientView): void {
    const blocked = this.engine.ambienceBlock();
    const wind = windLevel(view.height);
    this.wind.setLevel(wind);
    const windPlaying = this.engine.hold("wind", true, startWind);

    const level = constructionLevel(view.band);
    this.construction.setLevel(level);
    const on = blocked === null && level > 0 && view.running && view.sites.length > 0;
    const c = this.report_.construction;
    if (on && !this.constructionOn) this.untilNext = CONSTRUCTION_SOUND.gapMin * this.random();
    this.constructionOn = on;
    if (on) {
      this.untilNext -= Math.min(LONGEST_FRAME, Math.max(0, view.seconds));
      if (this.untilNext <= 0) {
        const site = view.sites[Math.floor(this.random() * view.sites.length)] ?? view.width / 2;
        const sounds = CONSTRUCTION_SOUND.sounds;
        const recipe = sounds[Math.floor(this.random() * sounds.length)] ?? sounds[0];
        const pan = panAt(site, view.width);
        const outcome = this.engine.playOnLayer("construction", recipe, pan, CONSTRUCTION_SOUND.voices);
        c.last = outcome;
        if (outcome === "played") {
          c.played++;
          c.pan = pan;
        }
        this.untilNext = constructionGap(view.sites.length, this.random());
      }
    }
    const city = view.city ?? NOTHING_HEARD;
    const traffic = view.running ? trafficLevel(city.cars.length, city.load, view.height) : 0;
    const trafficPan = panOf(city.cars, view.width, TRAFFIC_SOUND.panSpread);
    let filled = 0;
    for (const f of city.filled) filled += f;
    const industry = industryLevel(filled, view.height);
    const industryPan = panOf(city.factories, view.width, INDUSTRY_SOUND.panSpread, city.filled);
    const hum = humLevel(city.density, view.height);
    this.traffic.setLevel(traffic);
    this.traffic.setPan(trafficPan);
    const mix = trafficMix(city.cars.length, city.load);
    if (gainsMoved([...this.mix.copies, this.mix.jam], [...mix.copies, mix.jam])) {
      this.mix = mix;
      this.trafficSource?.setMix(mix);
    }
    this.industry.setLevel(industry);
    this.industry.setPan(industryPan);
    this.hum.setLevel(hum);
    const busesHeard = city.buses ?? [];
    const bus = busLayer(view.running ? busesHeard : [], view.height, view.width);
    this.buses.setLevel(bus.level);
    this.buses.setPan(bus.pan);
    if (Math.abs(bus.revs - this.revs) > 0.005) {
      this.revs = bus.revs;
      this.busSource?.setRevs(bus.revs);
    }
    const people = city.people ?? [];
    const street = view.running ? streetLifeLevel(people.length, view.height) : 0;
    const streetPan = panOf(people, view.width, STREET_LIFE.panSpread);
    this.street.setLevel(street);
    this.street.setPan(streetPan);
    const crowd = streetMix(people.length);
    if (gainsMoved([...this.crowd.steps, ...this.crowd.murmur], [...crowd.steps, ...crowd.murmur])) {
      this.crowd = crowd;
      this.streetSource?.setMix(crowd);
    }
    // Each runs only while it can be heard, and a moment after, so a layer at zero costs the audio thread nothing and holds no voice.
    const frame = Math.min(LONGEST_FRAME, Math.max(0, view.seconds));
    const wanted = (name: keyof typeof this.quiet, level: number): boolean => {
      this.quiet[name] = level > 0 ? 0 : this.quiet[name] + frame;
      return this.quiet[name] < HUM.linger;
    };
    // Traffic waits for its loops, made a couple of milliseconds a frame while the ambience can be heard (#620), so no frame waits for all of them.
    // The buses' and the street life's are made after them, in later frames, so no frame does the work of both (M6-20).
    const streetWaits = makeTrafficLoops(0) === null;
    const loopsMade = blocked === null && makeTrafficLoops(Infinity, TRAFFIC_SOUND.msPerFrame) !== null;
    const streetMade = blocked === null && !streetWaits && streetLoops.make(Infinity, TRAFFIC_SOUND.msPerFrame) !== null;
    const trafficPlaying = this.engine.hold("traffic", wanted("traffic", traffic) && loopsMade, this.startTrafficHeld, true);
    const industryPlaying = this.engine.hold("industry", wanted("industry", industry), startIndustry, true);
    const humPlaying = this.engine.hold("hum", wanted("hum", hum), startHum, true);
    const busPlaying = this.engine.hold("buses", wanted("buses", bus.level) && streetMade, this.startBusesHeld, true);
    const streetPlaying = this.engine.hold("street", wanted("street", street) && streetMade, this.startStreetHeld, true);
    this.pullUps(view, busesHeard, bus.level > 0, frame);

    this.report_ = {
      wind: { level: wind, playing: windPlaying },
      construction: { ...c, level, sites: view.sites.length, playing: on },
      traffic: { level: trafficPlaying ? traffic : 0, wanted: traffic, playing: trafficPlaying && traffic > 0, pan: trafficPan, cars: city.cars.length, load: city.load },
      industry: { level: industryPlaying ? industry : 0, wanted: industry, playing: industryPlaying && industry > 0, pan: industryPan, factories: city.factories.length, filled },
      buses: {
        level: busPlaying ? bus.level : 0,
        wanted: bus.level,
        playing: busPlaying && bus.level > 0,
        pan: bus.pan,
        buses: busesHeard.length,
        standing: busesHeard.filter((b) => b.standing).length,
        revs: bus.revs,
        hisses: this.report_.buses.hisses,
        last: this.report_.buses.last,
      },
      street: { level: streetPlaying ? street : 0, wanted: street, playing: streetPlaying && street > 0, pan: streetPan, people: people.length },
      hum: { level: humPlaying ? hum : 0, wanted: hum, playing: humPlaying && hum > 0, pan: 0, density: city.density },
      voices: this.engine.voices,
      blocked,
    };
  }

  /** The hiss of brakes and doors (M6-20) for a bus on screen that drove last frame and stands now, placed where it is. */
  private pullUps(view: AmbientView, buses: readonly BusHeard[], heard: boolean, frame: number): void {
    this.sinceHiss += frame;
    // Paused, no bus moves: those driving are still the ones that will pull up.
    if (!view.running) return;
    const r = this.report_.buses;
    for (const b of buses) {
      if (!b.standing || !this.driving.has(b.id) || !heard || this.sinceHiss < BUS_SOUND.hissGap) continue;
      r.last = this.engine.playOnLayer("buses", BUS_SOUND.hiss, panAt(b.x, view.width, BUS_SOUND.panSpread), BUS_SOUND.hissVoices);
      if (r.last !== "played") continue;
      r.hisses++;
      this.sinceHiss = 0;
    }
    this.driving = new Set(buses.filter((b) => !b.standing).map((b) => b.id));
  }

  /** The traffic's mix of loops the view last asked for (#620). */
  trafficMix(): TrafficMix {
    return { copies: [...this.mix.copies], jam: this.mix.jam };
  }

  report(): AmbienceReport {
    const r = this.report_;
    return {
      wind: { ...r.wind },
      construction: { ...r.construction },
      traffic: { ...r.traffic },
      industry: { ...r.industry },
      buses: { ...r.buses },
      street: { ...r.street },
      hum: { ...r.hum },
      voices: r.voices,
      blocked: r.blocked,
    };
  }
}

/** The wind's loop, made once per audio context: restarting the wind after a mute does not make it again. */
const windBuffers = new WeakMap<SoundContext, AudioBuffer>();

/**
 * Brown noise, a running sum of white noise kept from wandering off: softer
 * than white, more like air. A straight line is taken off it so it ends
 * where it starts, and the loop has no seam.
 */
function windBuffer(ctx: SoundContext): AudioBuffer {
  const kept = windBuffers.get(ctx);
  if (kept) return kept;
  const frames = Math.max(2, Math.floor(ctx.sampleRate * WIND.loopSeconds));
  const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < frames; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    data[i] = last * 3.5;
  }
  levelEnds(data);
  windBuffers.set(ctx, buffer);
  return buffer;
}

/** Takes a straight line off `data` so its last sample equals its first, and a loop of it does not jump. */
export function levelEnds(data: Float32Array): void {
  const n = data.length;
  if (n < 2) return;
  const first = data[0] ?? 0;
  const drift = (data[n - 1] ?? 0) - first;
  for (let i = 0; i < n; i++) data[i] = (data[i] ?? 0) - (drift * i) / (n - 1);
}

/** Starts the wind: looped noise, low-passed, its level drifting slowly. Returns what stops it. */
function startWind(ctx: SoundContext, out: AudioNode): () => void {
  const source = ctx.createBufferSource();
  source.buffer = windBuffer(ctx);
  source.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(WIND.cutoff, ctx.currentTime);
  const level = ctx.createGain();
  level.gain.setValueAtTime(WIND.gain, ctx.currentTime);
  // The drifts move `level`, so stopping fades this one, after it.
  const fade = ctx.createGain();
  fade.gain.setValueAtTime(1, ctx.currentTime);
  source.connect(filter);
  filter.connect(level);
  level.connect(fade);
  fade.connect(out);
  const drifts = WIND.drifts.map((d) => {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(d.hz, ctx.currentTime);
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(WIND.gain * d.depth, ctx.currentTime);
    osc.connect(depth);
    depth.connect(level.gain);
    osc.start(ctx.currentTime);
    return osc;
  });
  source.start(ctx.currentTime);
  return () => {
    const end = ctx.currentTime + 0.05;
    // A short fade, so stopping does not click.
    fade.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
    source.stop(end);
    for (const osc of drifts) osc.stop(end);
  };
}

/** What `layersCost` measured: milliseconds to render `seconds` of sound, and that as a share of the sound's own length. */
export interface LayersCost {
  seconds: number;
  /** The wind alone, as before M5-20. */
  wind: { ms: number; share: number };
  /** The wind, traffic, industry, buses, street life and hum together, each panned as in play. */
  all: { ms: number; share: number };
}

/**
 * The audio thread's cost of the held layers (M5-20): renders `seconds` of
 * the wind alone, then of every held layer at once, on offline contexts,
 * and times each. Rendering offline runs the same nodes as the audio thread
 * as fast as it can, so the share is the part of the audio thread they take.
 * For the test hook; nothing in play calls it.
 */
export async function layersCost(seconds = 20, sampleRate = 48_000): Promise<LayersCost> {
  const render = async (all: boolean): Promise<{ ms: number; share: number }> => {
    const offline = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
    const ctx = offline as unknown as SoundContext;
    startWind(ctx, offline.destination);
    if (all) {
      // Traffic as busy as it gets: every copy of its loop and the jam playing.
      const busyTraffic = (c: SoundContext, out: AudioNode): (() => void) => startTraffic(c, out, trafficMix(Infinity, 0.8)).stop;
      const busyStreet = (c: SoundContext, out: AudioNode): (() => void) => startStreetLife(c, out, streetMix(Infinity)).stop;
      const bus = (c: SoundContext, out: AudioNode): (() => void) => startBuses(c, out, 1).stop;
      for (const start of [busyTraffic, startIndustry, bus, busyStreet]) {
        const pan = offline.createStereoPanner();
        pan.pan.value = 0.4;
        pan.connect(offline.destination);
        start(ctx, pan);
      }
      startHum(ctx, offline.destination);
    }
    const from = performance.now();
    await offline.startRendering();
    const ms = performance.now() - from;
    return { ms, share: ms / (seconds * 1000) };
  };
  const wind = await render(false);
  const all = await render(true);
  return { seconds, wind, all };
}
