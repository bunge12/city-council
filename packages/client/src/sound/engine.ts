// The audio engine (issue M3-02), on Web Audio. Every sound is synthesised
// here from the recipes in config.ts: there are no audio files.
//
// Browsers block audio until the player first clicks or presses a key, so the
// engine makes no audio context until `unlock` is called from one, and
// schedules nothing before then.
//
// The graph is master <- interface bus <- cues, and master <- ambience bus <-
// layers. Mute zeroes the master, so it silences both. A layer's level is
// set by the view (ambience.ts, issue M3-19). A layer plays two kinds of
// sound: one held source, such as the wind, kept running only while the
// ambience may be heard, and short sounds placed left or right, such as a
// hammer, which take voices from the same cap as the cues. A held source
// can take a voice too, for as long as it runs (M5-20), and a panned layer
// places its held source left or right as the view sets it.
//
// A context can also be held paused: a touch the browser does not count as a
// gesture, or a tab it put to sleep. Its clock stops, so nothing is
// scheduled on it; the cue is recorded as `suspended` and the engine asks it
// to resume.
//
// Every cue asked for is recorded with what became of it, for the test hook.

import { ATTACK, CUES, CUE_HISTORY, HELD_VOICES, MASTER_GAIN, MAX_VOICES, type Cue, type CueRecipe } from "./config";
import type { SoundSettings } from "./settings";

/** The parts of an AudioContext the engine uses, so a test can hand it a fake. */
export type SoundContext = Pick<
  AudioContext,
  "currentTime" | "state" | "destination" | "sampleRate" | "resume" | "createGain" | "createOscillator" | "createBufferSource" | "createBuffer" | "createBiquadFilter" | "createStereoPanner" | "suspend"
>;

/**
 * What became of a cue the engine was asked to play: `played`, or why not.
 * `locked` before the first click or key, `suspended` while the browser
 * holds the audio context paused, `unavailable` when the browser
 * gave no audio context, `muted`, `silent` with the interface volume at
 * zero, and `capped` with every voice in use.
 */
export type CueOutcome = "played" | "locked" | "suspended" | "unavailable" | "muted" | "silent" | "capped";

/** Why the ambience may not be scheduled now: the reasons a cue may not, with `silent` for the ambience volume at zero. */
export type AmbienceBlock = Exclude<CueOutcome, "played" | "capped">;

/** Starts a held source feeding `out` and returns what stops it. */
export type HeldSource = (ctx: SoundContext, out: AudioNode) => () => void;

export interface CueRecord {
  cue: Cue;
  outcome: CueOutcome;
}

/** An ambient layer: a level the view sets, under the ambience volume. */
export interface AmbientLayer {
  readonly name: string;
  /** The level the view last set, 0 to 1. */
  readonly level: number;
  setLevel(level: number): void;
  /** Where a panned layer sits, -1 left to 1 right; always 0 for one that is not. */
  readonly pan: number;
  /** Moves a panned layer's held source left or right. Does nothing on a layer that is not panned. */
  setPan(pan: number): void;
  /** Where the layer's sources connect, or null until the engine has started. */
  input(): AudioNode | null;
}

export interface SoundEngineOptions {
  /** Makes the audio context. Called once, from the first click or key. */
  createContext: () => SoundContext;
  settings: SoundSettings;
  maxVoices?: number;
  /** Voices on top of `maxVoices` for held sources that take one. */
  heldVoices?: number;
}

const QUIET = 0.0001;
/** Seconds a layer's level takes to settle on a new value, so a zoom does not click. */
const LEVEL_SMOOTHING = 0.15;
/** Seconds ahead of now a cue is scheduled, so its first sample is not late. */
const LEAD = 0.005;

interface Started {
  ctx: SoundContext;
  master: GainNode;
  interfaceBus: GainNode;
  ambienceBus: GainNode;
  noise: AudioBuffer;
}

class Layer implements AmbientLayer {
  level = 0;
  pan = 0;
  gain: GainNode | null = null;
  /** Ahead of `gain` on a panned layer: where its sources connect. */
  panner: StereoPannerNode | null = null;
  ctx: SoundContext | null = null;
  /** Whether its held source takes a voice from the cap while it runs. */
  heldVoice = false;
  /** What stops the layer's held source, while one runs. */
  stopHeld: (() => void) | null = null;
  /** When each of the layer's short sounds ends, in the context's seconds. */
  voiceEnds: number[] = [];
  constructor(
    readonly name: string,
    readonly panned: boolean,
  ) {}
  setPan(pan: number): void {
    if (!this.panned) return;
    const next = Math.min(1, Math.max(-1, pan));
    if (next === this.pan) return;
    this.pan = next;
    if (this.panner && this.ctx) this.panner.pan.setTargetAtTime(this.pan, this.ctx.currentTime, LEVEL_SMOOTHING / 3);
  }
  setLevel(level: number): void {
    const next = Math.min(1, Math.max(0, level));
    if (next === this.level) return;
    this.level = next;
    if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(this.level, this.ctx.currentTime, LEVEL_SMOOTHING / 3);
  }
  input(): AudioNode | null {
    return this.panner ?? this.gain;
  }
}

export class SoundEngine {
  private readonly createContext: () => SoundContext;
  private readonly maxVoices: number;
  private readonly heldVoices: number;
  private settings: SoundSettings;
  private started: Started | null = null;
  private failed = false;
  /** Whether the page is hidden: the context is held paused, and nothing resumes it until the page shows again. */
  private hidden = false;
  /** When each sounding cue ends, in the context's seconds. */
  private voiceEnds: number[] = [];
  private readonly records: CueRecord[] = [];
  private readonly layers = new Map<string, Layer>();

  constructor(options: SoundEngineOptions) {
    this.createContext = options.createContext;
    this.settings = { ...options.settings };
    this.maxVoices = options.maxVoices ?? MAX_VOICES;
    this.heldVoices = options.heldVoices ?? HELD_VOICES;
  }

  /** Whether audio is running: started by a click or key, and not held paused by the browser. */
  get unlocked(): boolean {
    return this.started?.ctx.state === "running";
  }

  /** Sounds from the voice cap sounding now: cues, the ambience's short sounds, and the held sources that take a voice. */
  get voices(): number {
    this.pruneVoices();
    return this.busy();
  }

  /** Starts audio. Call it from a click or key handler; later calls only resume a suspended context. */
  unlock(): void {
    if (this.failed) return;
    if (this.started) {
      if (!this.hidden) void this.started.ctx.resume().catch(() => undefined);
      return;
    }
    let ctx: SoundContext;
    try {
      ctx = this.createContext();
    } catch {
      this.failed = true;
      return;
    }
    const master = ctx.createGain();
    const interfaceBus = ctx.createGain();
    const ambienceBus = ctx.createGain();
    interfaceBus.connect(master);
    ambienceBus.connect(master);
    master.connect(ctx.destination);
    this.started = { ctx, master, interfaceBus, ambienceBus, noise: noiseBuffer(ctx) };
    for (const layer of this.layers.values()) this.wireLayer(layer);
    this.applyGains();
    void ctx.resume().catch(() => undefined);
  }

  /**
   * The page was hidden or shown. Hidden, the context is paused, so the
   * wind does not play on in a background tab where no frame comes to
   * stop it; shown, it resumes.
   */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    const s = this.started;
    if (!s) return;
    if (hidden) void s.ctx.suspend().catch(() => undefined);
    else void s.ctx.resume().catch(() => undefined);
  }

  setSettings(settings: SoundSettings): void {
    this.settings = { ...settings };
    this.applyGains();
  }

  /** Plays a cue now, if it can, and records what became of it. */
  play(cue: Cue): CueOutcome {
    const outcome = this.schedule(cue);
    this.records.push({ cue, outcome });
    if (this.records.length > CUE_HISTORY) this.records.splice(0, this.records.length - CUE_HISTORY);
    return outcome;
  }

  /** Why the ambience may not be scheduled now, or null when it may. */
  ambienceBlock(): AmbienceBlock | null {
    if (this.failed) return "unavailable";
    const s = this.started;
    if (!s) return "locked";
    if (s.ctx.state !== "running") return "suspended";
    if (this.settings.muted) return "muted";
    if (this.settings.ambience <= 0) return "silent";
    return null;
  }

  /**
   * Keeps layer `name`'s held source running while `on` and the ambience may
   * be heard, starting it with `start` when it is not, and stops it
   * otherwise, so nothing is scheduled while it is muted or at zero.
   * With `voice`, the source takes a voice from the cap while it runs, and
   * does not start while every voice is in use. Returns whether it runs.
   */
  hold(name: string, on: boolean, start: HeldSource, voice = false): boolean {
    const layer = this.layerOf(name);
    const s = this.started;
    const may = on && this.ambienceBlock() === null && s !== null && layer.gain !== null;
    if (!may) {
      layer.stopHeld?.();
      layer.stopHeld = null;
      return false;
    }
    if (!layer.stopHeld) {
      if (voice) {
        this.pruneVoices();
        if (this.busy() >= this.maxVoices + this.heldVoices) return false;
      }
      layer.heldVoice = voice;
      layer.stopHeld = start(s.ctx, this.sourceInput(layer, s.ctx));
    }
    return true;
  }

  /**
   * Plays `recipe` once on layer `name`, placed at `pan` (-1 left to 1
   * right). It takes a voice from the cap the cues share, and no more than
   * `limit` of the layer's sounds play at once.
   */
  playOnLayer(name: string, recipe: CueRecipe, pan: number, limit: number): CueOutcome {
    const block = this.ambienceBlock();
    if (block) return block;
    const s = this.started;
    const layer = this.layerOf(name);
    if (!s || !layer.gain) return "locked";
    this.pruneVoices();
    const now = s.ctx.currentTime;
    layer.voiceEnds = layer.voiceEnds.filter((end) => end > now);
    if (this.shortFull() || layer.voiceEnds.length >= limit) return "capped";
    const start = now + LEAD;
    const panner = s.ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.min(1, Math.max(-1, pan)), start);
    panner.connect(layer.gain);
    const end = start + synthesise(s, recipe, start, panner);
    this.voiceEnds.push(end);
    layer.voiceEnds.push(end);
    return "played";
  }

  /** The cues asked for, oldest first, with what became of each. */
  requests(): CueRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  clearRequests(): void {
    this.records.length = 0;
  }

  /** The ambient layer named `name`, made on first use. Its level starts at zero. A `panned` layer can be moved left or right. */
  layer(name: string, options: { panned?: boolean } = {}): AmbientLayer {
    return this.layerOf(name, options.panned ?? false);
  }

  private layerOf(name: string, panned = false): Layer {
    let layer = this.layers.get(name);
    if (!layer) {
      layer = new Layer(name, panned);
      this.layers.set(name, layer);
      this.wireLayer(layer);
    }
    return layer;
  }

  private wireLayer(layer: Layer): void {
    if (!this.started || layer.gain) return;
    const gain = this.started.ctx.createGain();
    gain.gain.value = layer.level;
    gain.connect(this.started.ambienceBus);
    layer.gain = gain;
    layer.ctx = this.started.ctx;
  }

  /** Where layer `layer`'s held source connects: its gain, or on a panned layer a panner ahead of it, made when the source first starts. */
  private sourceInput(layer: Layer, ctx: SoundContext): AudioNode {
    if (!layer.gain) throw new Error(`layer ${layer.name} has no gain`);
    if (!layer.panned) return layer.gain;
    if (!layer.panner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = layer.pan;
      panner.connect(layer.gain);
      layer.panner = panner;
    }
    return layer.panner;
  }

  /** Whether a cue or short sound would go over its own cap, or over both caps together. */
  private shortFull(): boolean {
    return this.voiceEnds.length >= this.maxVoices || this.busy() >= this.maxVoices + this.heldVoices;
  }

  /** Voices in use: sounds still sounding, and held sources that take one. */
  private busy(): number {
    let held = 0;
    for (const layer of this.layers.values()) if (layer.heldVoice && layer.stopHeld) held++;
    return this.voiceEnds.length + held;
  }

  private applyGains(): void {
    const s = this.started;
    if (!s) return;
    const now = s.ctx.currentTime;
    s.master.gain.setValueAtTime(this.settings.muted ? 0 : MASTER_GAIN, now);
    s.interfaceBus.gain.setValueAtTime(this.settings.interface, now);
    s.ambienceBus.gain.setValueAtTime(this.settings.ambience, now);
  }

  private pruneVoices(): void {
    const now = this.started?.ctx.currentTime ?? 0;
    this.voiceEnds = this.voiceEnds.filter((end) => end > now);
  }

  private schedule(cue: Cue): CueOutcome {
    if (this.failed) return "unavailable";
    const s = this.started;
    if (!s) return "locked";
    if (s.ctx.state !== "running") {
      // A stopped clock would hold every voice forever, so nothing is scheduled on it.
      if (!this.hidden) void s.ctx.resume().catch(() => undefined);
      return "suspended";
    }
    if (this.settings.muted) return "muted";
    if (this.settings.interface <= 0) return "silent";
    this.pruneVoices();
    if (this.shortFull()) return "capped";
    const start = s.ctx.currentTime + LEAD;
    this.voiceEnds.push(start + synthesise(s, CUES[cue], start, s.interfaceBus));
    return "played";
  }
}

/** Schedules one sound into `out` at `start`. Returns how long it sounds, in seconds. */
function synthesise(s: Started, recipe: CueRecipe, start: number, out: AudioNode): number {
  const { ctx } = s;
  let length = 0;
  for (const tone of recipe.tones) {
    const t = start + tone.at;
    const osc = ctx.createOscillator();
    osc.type = tone.wave;
    osc.frequency.setValueAtTime(tone.from, t);
    if (tone.to !== tone.from) osc.frequency.exponentialRampToValueAtTime(tone.to, t + tone.length);
    const env = envelope(ctx, t, tone.length, tone.peak);
    osc.connect(env);
    env.connect(out);
    osc.start(t);
    osc.stop(t + tone.length + 0.02);
    length = Math.max(length, tone.at + tone.length);
  }
  for (const n of recipe.noise ? [recipe.noise].flat() : []) {
    const t = start + n.at;
    const source = ctx.createBufferSource();
    source.buffer = s.noise;
    // A burst longer than the noise kept plays it round again.
    source.loop = n.length + 0.02 > NOISE_SECONDS;
    const filter = ctx.createBiquadFilter();
    filter.type = n.q === undefined ? "lowpass" : "bandpass";
    filter.frequency.setValueAtTime(n.cutoff, t);
    if (n.q !== undefined) filter.Q.setValueAtTime(n.q, t);
    const env = envelope(ctx, t, n.length, n.peak);
    source.connect(filter);
    filter.connect(env);
    env.connect(out);
    source.start(t);
    source.stop(t + n.length + 0.02);
    length = Math.max(length, n.at + n.length);
  }
  return length;
}

/** A gain that rises to `peak` in ATTACK seconds and dies away by `length`. */
function envelope(ctx: SoundContext, t: number, length: number, peak: number): GainNode {
  const env = ctx.createGain();
  env.gain.setValueAtTime(QUIET, t);
  env.gain.linearRampToValueAtTime(peak, t + ATTACK);
  env.gain.exponentialRampToValueAtTime(QUIET, t + length);
  return env;
}

/** Seconds of white noise kept. */
const NOISE_SECONDS = 0.25;

/** A quarter of a second of white noise, made once, for every rumble and hiss. */
function noiseBuffer(ctx: SoundContext): AudioBuffer {
  const frames = Math.max(1, Math.floor(ctx.sampleRate * NOISE_SECONDS));
  const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}
