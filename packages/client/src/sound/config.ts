// Sound settings for the client (issue M3-02). Presentation numbers, not game
// balance: sound never touches the sim (PRD, "Sound").

/** The most cues and short ambient sounds at once. One asked for while this many are still sounding is dropped. */
export const MAX_VOICES = 6;

/**
 * Voices on top of `MAX_VOICES` for the held traffic, industry and hum
 * (M5-20), one each while it plays. A held layer may also take a voice the
 * short sounds leave free, but never more than both caps together.
 */
export const HELD_VOICES = 3;

/** How many of the latest cue requests the test hook keeps. */
export const CUE_HISTORY = 200;

/** What a browser with nothing kept starts with. Volumes run from 0 to 1. */
export const DEFAULT_SOUND = { interface: 0.5, ambience: 0.5, muted: false } as const;

/** The whole mix sits this far under full scale, so cues stay quiet at full volume. */
export const MASTER_GAIN = 0.35;

/** One oscillator in a cue: a wave that glides from one pitch to another under a short envelope. */
export interface ToneRecipe {
  wave: OscillatorType;
  /** Hz at the start and the end of the tone. */
  from: number;
  to: number;
  /** Seconds after the cue starts. */
  at: number;
  /** Seconds the tone lasts, attack and release included. */
  length: number;
  /** Peak level, 0 to 1, before the interface volume. */
  peak: number;
}

/** A burst of white noise through a low-pass filter, for the bulldozer's rumble. */
export interface NoiseRecipe {
  at: number;
  length: number;
  peak: number;
  /** Low-pass cut-off in Hz. */
  cutoff: number;
}

export interface CueRecipe {
  tones: readonly ToneRecipe[];
  noise?: NoiseRecipe;
}

/** Seconds an envelope takes to reach its peak. Short enough to feel instant, long enough not to click. */
export const ATTACK = 0.006;

/**
 * The interface cues, each synthesised from these. All but the milestone
 * are under a quarter of a second. A road and a zone rise, an undo falls
 * back, a refusal is a low double buzz that never sounds like the others.
 * Money spent is two bright clinks, a little late so it follows the cue of
 * the command that spent it (M4-14). A milestone is a rising major chord,
 * the one cue that is a reward, under half a second.
 */
export const CUES = {
  road: {
    tones: [
      { wave: "sine", from: 523, to: 523, at: 0, length: 0.08, peak: 0.5 },
      { wave: "sine", from: 784, to: 784, at: 0.06, length: 0.1, peak: 0.45 },
    ],
  },
  zone: {
    tones: [{ wave: "triangle", from: 600, to: 900, at: 0, length: 0.12, peak: 0.45 }],
  },
  bulldoze: {
    tones: [{ wave: "sine", from: 140, to: 60, at: 0, length: 0.22, peak: 0.7 }],
    noise: { at: 0, length: 0.2, peak: 0.35, cutoff: 900 },
  },
  undo: {
    tones: [
      { wave: "sine", from: 698, to: 698, at: 0, length: 0.07, peak: 0.4 },
      { wave: "sine", from: 466, to: 466, at: 0.06, length: 0.1, peak: 0.4 },
    ],
  },
  reject: {
    tones: [
      { wave: "triangle", from: 196, to: 185, at: 0, length: 0.08, peak: 0.6 },
      { wave: "triangle", from: 196, to: 185, at: 0.11, length: 0.08, peak: 0.6 },
    ],
  },
  money: {
    tones: [
      { wave: "triangle", from: 1568, to: 1568, at: 0.1, length: 0.05, peak: 0.3 },
      { wave: "triangle", from: 2093, to: 2093, at: 0.15, length: 0.08, peak: 0.25 },
    ],
  },
  milestone: {
    tones: [
      { wave: "sine", from: 523, to: 523, at: 0, length: 0.14, peak: 0.4 },
      { wave: "sine", from: 659, to: 659, at: 0.1, length: 0.14, peak: 0.4 },
      { wave: "sine", from: 784, to: 784, at: 0.2, length: 0.14, peak: 0.4 },
      { wave: "sine", from: 1047, to: 1047, at: 0.3, length: 0.18, peak: 0.45 },
    ],
  },
} as const satisfies Record<string, CueRecipe>;

export type Cue = keyof typeof CUES;

/**
 * The ambient layers (issue M3-19). What is heard follows the camera's
 * height and what is on screen (PRD, "Sound"). Both are quiet enough to
 * leave on for an hour.
 *
 * Wind is a few seconds of noise, looped, through a low-pass filter, its
 * level drifting with two slow sine waves that never line up. Its layer
 * sits at `street` in the street band and climbs with the camera's height
 * through the district band to `city`.
 */
export const WIND = {
  /** The layer's level in the street band and in the city band, 0 to 1. */
  street: 0.15,
  city: 1,
  /** The source's level under the layer's, before the ambience volume. */
  gain: 0.5,
  /** Seconds of noise looped. Long enough that the loop is not heard. */
  loopSeconds: 4,
  /** Low-pass cut-off in Hz. */
  cutoff: 420,
  /** The slow drifts in level: each a sine of `hz` that moves the level by up to `depth` of it. */
  drifts: [
    { hz: 0.071, depth: 0.3 },
    { hz: 0.029, depth: 0.25 },
  ],
} as const;

/**
 * Construction: short knocks and clanks at uneven times while buildings go
 * up in view, in the street band only, each placed left or right by where
 * one of the buildings sits on screen. However many go up, no more than
 * `voices` sound at once, from the cap the cues share.
 */
export const CONSTRUCTION_SOUND = {
  /** The layer's level in the street band, 0 to 1. Zero in the others. */
  level: 0.6,
  /** Seconds between sounds with one building going up: anywhere from `gapMin` to `gapMax`. */
  gapMin: 0.4,
  gapMax: 1.8,
  /** More buildings make the gaps shorter, by the square root of their count, up to this many times. */
  busiest: 2.5,
  /** The most construction sounds playing at once. */
  voices: 2,
  /** How far left or right a building at the edge of the screen is placed: 1 is all the way. */
  panSpread: 0.8,
  /** Each sound is one of these, at random. A hammer is two blows, a little uneven. */
  sounds: [
    {
      tones: [
        { wave: "triangle", from: 1150, to: 900, at: 0, length: 0.05, peak: 0.3 },
        { wave: "triangle", from: 1120, to: 880, at: 0.23, length: 0.05, peak: 0.25 },
      ],
      noise: { at: 0, length: 0.035, peak: 0.2, cutoff: 3200 },
    },
    {
      tones: [
        { wave: "sine", from: 1870, to: 1850, at: 0, length: 0.14, peak: 0.12 },
        { wave: "sine", from: 2730, to: 2700, at: 0, length: 0.09, peak: 0.07 },
      ],
    },
    {
      tones: [{ wave: "sine", from: 130, to: 70, at: 0, length: 0.14, peak: 0.4 }],
      noise: { at: 0, length: 0.09, peak: 0.2, cutoff: 600 },
    },
  ],
} as const satisfies { sounds: readonly CueRecipe[] } & Record<string, unknown>;

/**
 * Traffic, industry and the city hum (M5-20). Each is one looped source,
 * synthesised, whose level and place left or right follow the view: never
 * one sound per car or per factory.
 *
 * Traffic and industry are street-band sounds. Pulling out past
 * `STREET_BLEND.from` fades them while the hum rises, and at the street
 * band's top they are gone into it (PRD, "Sound").
 */
export const STREET_BLEND = {
  /** Camera height, metres, up to which traffic and industry are heard in full and the hum not at all. */
  from: 350,
} as const;

/**
 * Traffic: filtered noise, a road's rush, with a slow swell as cars pass.
 * Louder with the cars drawn on screen, and with how congested their roads
 * are, placed where on screen they are on average.
 */
export const TRAFFIC_SOUND = {
  /** The layer's level, 0 to 1, with `fullCars` on screen on jammed roads. */
  level: 0.7,
  /** Cars on screen at which the layer is full: it grows with the square root of their number up to here. */
  fullCars: 40,
  /** Share of the level heard with every road clear; the rest comes with congestion. */
  calm: 0.6,
  /** Volume over capacity of the cars' roads, on average, at which the layer is as loud as congestion makes it. */
  jamLoad: 1,
  /** How far left or right cars all at one edge of the screen are placed. */
  panSpread: 0.6,
  /** The source's level under the layer's, before the ambience volume. */
  gain: 0.45,
  /** Seconds of noise looped. */
  loopSeconds: 3,
  /** Band-pass centre and Q, Hz: tyres and engines, not wind. */
  centre: 520,
  q: 0.7,
  /** The swell: a sine of `hz` moving the level by up to `depth` of it. */
  swell: { hz: 0.23, depth: 0.35 },
} as const;

/**
 * Industry: a low machine drone, a saw wave under filtered noise. Heard from
 * the factories on screen, louder with their jobs filled, placed where they
 * are by their jobs filled.
 */
export const INDUSTRY_SOUND = {
  level: 0.6,
  /** Jobs filled in factories on screen at which the layer is full: it grows with their square root up to here. */
  fullJobs: 400,
  panSpread: 0.7,
  gain: 0.4,
  loopSeconds: 3,
  /** Low-pass cut-off of the noise, Hz. */
  cutoff: 320,
  /** The drone's pitch, Hz, and its level under the noise's. */
  droneHz: 55,
  droneGain: 0.12,
  /** Low-pass cut-off of the drone, Hz, so the saw is a hum and not a buzz. */
  droneCutoff: 240,
} as const;

/**
 * The city hum: low, wide noise, the sound of a city from further out.
 * Scaled by how dense the view is: people and jobs filled per hectare round
 * the point the camera looks at. Full in the district band, faint in the
 * city band beside the wind.
 */
export const HUM = {
  level: 0.6,
  /** People and jobs filled per hectare at which the hum is full: it grows with the square root up to here. */
  fullDensity: 200,
  /** The hum's share in the city band. */
  city: 0.3,
  /** Camera height, metres, from which the hum falls towards `city`, reaching it at the city band. */
  fadeFrom: 2400,
  /** The ground counted round the point the camera looks at: the camera's height times this, within `leastRadius` and `mostRadius` metres. */
  radiusPerHeight: 0.6,
  leastRadius: 300,
  mostRadius: 2000,
  /** Seconds a layer's source runs on at zero before it stops, so cars crossing the screen's edge do not restart it again and again. */
  linger: 1.5,
  /** Seconds between counts of the buildings round the view. The hum follows them slowly anyway. */
  countEvery: 0.5,
  gain: 0.5,
  loopSeconds: 4,
  cutoff: 200,
} as const;
