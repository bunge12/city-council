// Sound settings for the client (issue M3-02). Presentation numbers, not game
// balance: sound never touches the sim (PRD, "Sound").

/** The most cues and short ambient sounds at once. One asked for while this many are still sounding is dropped. */
export const MAX_VOICES = 6;

/**
 * Voices on top of `MAX_VOICES` for the held traffic, industry and hum
 * (M5-20), buses and street life (M6-20), one each while it plays. A held layer may also take a voice the
 * short sounds leave free, but never more than both caps together.
 */
export const HELD_VOICES = 5;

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

/** A burst of white noise through a filter: low-pass for the bulldozer's rumble, or with a `q` band-pass, for the hiss of a bus's brakes. */
export interface NoiseRecipe {
  at: number;
  length: number;
  peak: number;
  /** Low-pass cut-off, or the middle of the band, in Hz. */
  cutoff: number;
  /** How narrow the band is: its centre over its width. */
  q?: number;
}

export interface CueRecipe {
  tones: readonly ToneRecipe[];
  noise?: NoiseRecipe | readonly NoiseRecipe[];
}

/** Seconds an envelope takes to reach its peak. Short enough to feel instant, long enough not to click. */
export const ATTACK = 0.006;

/**
 * The interface cues, each synthesised from these. All but the milestone
 * are under a quarter of a second. A road and a zone rise, an undo falls
 * back, a refusal is a low double buzz that never sounds like the others.
 * A bus line made is two notes of a door chime up, one deleted is two down.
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
  line: {
    tones: [
      { wave: "triangle", from: 659, to: 659, at: 0, length: 0.1, peak: 0.4 },
      { wave: "triangle", from: 988, to: 988, at: 0.08, length: 0.15, peak: 0.35 },
    ],
  },
  lineGone: {
    tones: [
      { wave: "triangle", from: 988, to: 988, at: 0, length: 0.1, peak: 0.35 },
      { wave: "triangle", from: 494, to: 494, at: 0.08, length: 0.15, peak: 0.4 },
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
 * Traffic: cars going by (#620). Louder with the cars drawn on screen, and
 * with how congested their roads are, placed where on screen they are on
 * average.
 *
 * Each car is an engine, a row of harmonics of its firing rate, a little
 * rough from one firing to the next, under the rush of its tyres, which is
 * noise. It is loud and bright as it passes and dull far off, and its pitch
 * drops as it goes by, from the Doppler shift. Before #620 the layer was
 * noise through one band-pass with a slow swell, which sounded like static or
 * the sea.
 *
 * Two loops are made once in code (traffic-synth.ts): cars going by at speed,
 * and cars stuck in a jam, idling and pulling away a few metres at a time.
 * The flowing loop plays up to `flow.copies` times at once, each from its own
 * point and at its own speed, so more cars on screen sound like more cars;
 * congestion fades it toward the jam.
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
  /** Samples a second the loops are made at. Nothing in them is above a few kHz, and half the usual rate halves the time to make them. */
  renderRate: 22_050,
  /** Each loop is scaled to this RMS level, so the two mix as set, and kept under `peak`. */
  rms: 0.1,
  peak: 0.98,
  /** The seed the loops' cars are drawn from, so every player hears the same loops and a test can render them again. */
  seed: 620,
  /** Speed of sound, m/s, for the Doppler shift. */
  soundSpeed: 343,
  /** A car at this many metres is heard at full level; further off its level falls with the distance. */
  nearMetres: 5,
  /** A car is heard while its level is above this share of full, to keep the time to make the loops short. */
  quietest: 0.07,
  engine: {
    /** Engine speed of a car going by, revolutions a minute. A four-cylinder four-stroke fires `firingsPerRev` times a revolution: 2,000 rpm fires at 67 Hz. */
    rpm: [1700, 2700],
    firingsPerRev: 2,
    /** Level of each harmonic of the firing rate, from the first. The first two are kept down: small speakers lose them, and a strong fundamental is a drone, not a car. */
    harmonics: [0.5, 0.75, 1, 0.85, 0.7, 0.55, 0.42, 0.32, 0.24, 0.17, 0.12, 0.08],
    /** Each firing's strength is off by up to this share, as a real engine's is, so it rumbles and does not hum. */
    roughness: 0.25,
    /** How much stronger or weaker each cylinder fires than the average, in firing order. The uneven beat they make is what makes an engine sound like one. */
    cylinders: [0.12, -0.08, 0.05, -0.09],
    /** The engine speed wavers by up to `depth` of itself, `hz` times a second, as a driver's foot does. */
    wobble: { hz: [0.7, 2.2], depth: 0.02 },
  },
  tyres: {
    /**
     * The tyres' whine (#756): the hum tread makes on asphalt, noise through
     * a narrow band at `hz` for a car at `speed` metres a second, higher for
     * a faster car and dropping as it passes, as the engine does. Its level
     * beside the engine at `speed` grows with speed. The tyres were a rush of
     * broadband noise until #756, which rose and fell as each car passed and
     * was heard as waves on a beach.
     */
    level: 0.3,
    speed: 14,
    hz: 800,
    /** How narrow the band is: its centre over its width. A narrow band is a tone, a wide one a rush. */
    q: 6,
    /** A car going by's tyres fall off with this power of its engine's level, so only the nearest are heard. */
    falloff: 2,
  },
  /** Air and the car's own body take the highs off a car further away: low-pass cut-off `near` Hz at `nearMetres`, falling with distance, never under `far`. */
  cutoff: { near: 4200, far: 380 },
  /** Cars going by at speed. */
  flow: {
    loopSeconds: 16,
    /** Near cars go by one at a time; far ones make a softer bed under them. Distances are from the listener to the car's lane, metres; speeds m/s. */
    near: { count: 5, distance: [4, 12], speed: [11, 17] },
    far: { count: 5, distance: [25, 60], speed: [12, 19] },
    /**
     * The loop played this many times at once, each from `offset` of the way
     * through it at `rate` times its speed, so the cars differ. The first
     * always plays; each other joins from `from` cars on screen, fully
     * `ramp` cars later.
     */
    copies: [
      { rate: 1, offset: 0, from: 0 },
      { rate: 0.93, offset: 0.37, from: 4 },
      { rate: 1.07, offset: 0.71, from: 14 },
    ],
    ramp: 8,
  },
  /** Cars stuck in a jam: idling, each pulling away a few metres once a loop. */
  jam: {
    loopSeconds: 13,
    count: 6,
    distance: [4, 14],
    idleRpm: [750, 1000],
    revRpm: [1700, 2600],
    /** Seconds the engine takes to rise to `revRpm`, holds there, and falls back to idle. */
    rise: 0.7,
    hold: 0.5,
    fall: 1.6,
    /** An idling engine's level, a share of its level pulling away. */
    idle: 0.35,
    /** Seconds over which the end of a car's sound in the jam fades into its start, where the loop wraps. */
    seam: 0.5,
    /** Idling engines are rougher. */
    roughness: 0.5,
    /** Low-pass cut-off at idle and pulling away, Hz. */
    cutoff: [900, 2200],
    /** Volume over capacity of the cars' roads at which the jam starts to be heard, and at which it is all there is but `flowAtJam` of the flowing cars. */
    from: 0.6,
    full: 1.05,
    flowAtJam: 0.35,
  },
  /** Milliseconds a frame spends making the loops until they are made (traffic-synth.ts). A slice already begun runs on past it: a few tenths of a millisecond, several the first time the code runs. */
  msPerFrame: 2,
  /** Seconds the traffic takes to fade in when it starts. */
  fadeIn: 0.02,
  /** Seconds a change in the mix of the loops takes to settle. */
  mixSmoothing: 0.4,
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

/**
 * Buses (M6-20): the diesel engine of the buses drawn on screen in the street
 * band, placed left or right where they are, and the hiss of one's brakes and
 * doors as it pulls up at a stop.
 *
 * The engine is one loop, made once in code (street-synth.ts), however many
 * buses there are. It plays faster and slower with the buses' revs, which
 * climb and drop through the gears with their speed. The nearer the middle of
 * the screen a bus is, the more it is heard.
 */
export const BUS_SOUND = {
  /** The layer's level, 0 to 1, with `fullBuses` in the middle of the screen. */
  level: 0.75,
  fullBuses: 2.5,
  /** What a bus at the screen's edge counts for, where one in the middle counts for 1. */
  edge: 0.15,
  /** What a bus standing at a stop counts for beside one driving. */
  idle: 0.4,
  panSpread: 0.8,
  /** The source's level under the layer's, before the ambience volume. */
  gain: 0.5,
  renderRate: 22_050,
  seed: 1074,
  loopSeconds: 6,
  engine: {
    /** Firings a second at full revs: a six-cylinder diesel at about 1,000 rpm. The cars' fire at 57 to 90. */
    firingHz: 50,
    /** How much stronger or weaker each cylinder fires than the average. */
    cylinders: [0.16, -0.12, 0.07, -0.05, 0.1, -0.16],
    roughness: 0.2,
    /** How far off its time a firing comes, a share of the gap between two. */
    jitter: 0.03,
    /** What each firing sets ringing: the exhaust and the body low down, and the knock that makes a diesel a diesel. */
    rings: [
      { hz: 74, decay: 0.03, level: 0.7 },
      { hz: 148, decay: 0.024, level: 1 },
      { hz: 265, decay: 0.016, level: 0.8 },
      { hz: 430, decay: 0.01, level: 0.6 },
      { hz: 1250, decay: 0.004, level: 0.4 },
      { hz: 2150, decay: 0.0025, level: 0.25 },
    ],
    ringSpread: 0.25,
    /** The gas each firing lets go. Each is over before the next, so it is a rattle and not a rush. */
    puffs: [
      { hz: 320, q: 1, decay: 0.009, level: 1.6 },
      { hz: 1500, q: 1, decay: 0.004, level: 1 },
    ],
  },
  /** Revs as a share of full: standing, and where each gear after the first picks up. Each gear runs to full revs at its top speed, real metres a second as drawn. */
  idleRevs: 0.56,
  gearRevs: 0.72,
  gears: [7, 14, 22, 34],
  /** Seconds the revs take to settle, as the engine picks up or a gear changes. */
  revSmoothing: 0.35,
  fadeIn: 0.05,
  /** The brakes let go of their air, then the doors open. */
  hiss: {
    tones: [{ wave: "sine", from: 120, to: 80, at: 1.25, length: 0.1, peak: 0.25 }],
    noise: [
      { at: 0, length: 0.8, peak: 0.34, cutoff: 3800, q: 0.9 },
      { at: 0.9, length: 0.6, peak: 0.18, cutoff: 2600, q: 1.4 },
    ],
  },
  /** The most hisses at once, and the fewest seconds between two, however many buses pull up. */
  hissVoices: 2,
  hissGap: 0.8,
} as const satisfies { hiss: CueRecipe } & Record<string, unknown>;

/**
 * Street life (M6-20): footsteps, and the murmur of people talking, louder
 * with the people drawn on screen in the street band and placed where they
 * are on average. Both are loops made once in code (street-synth.ts). More
 * people play more copies of each. Voices are hard to make in code, so
 * `murmur.level` at 0 leaves the footsteps alone.
 */
export const STREET_LIFE = {
  /** The layer's level, 0 to 1, with `fullPeople` on screen: it grows with the square root of their number up to here. */
  level: 0.6,
  fullPeople: 60,
  panSpread: 0.5,
  gain: 0.85,
  seed: 1076,
  /** The sound coming back off the buildings. */
  echoes: [
    { after: 0.043, level: 0.15 },
    { after: 0.071, level: 0.12 },
    { after: 0.113, level: 0.08 },
  ],
  steps: {
    renderRate: 22_050,
    /**
     * The loop played this many times at once, each from `offset` of the way
     * through it at `rate` times its speed. The first always plays; each
     * other joins from `from` people on screen, up to `most`, `ramp` people
     * later. Too many at full level blur into hooves.
     */
    copies: [
      { rate: 1, offset: 0, from: 0, most: 1 },
      { rate: 0.94, offset: 0.41, from: 4, most: 0.7 },
      { rate: 1.06, offset: 0.73, from: 16, most: 0.5 },
    ],
    ramp: 10,
    /** As loud as the loop goes: a tap is all peak, so its RMS is low. The murmur's is the same, so the two mix as set. */
    rms: 0.033,
    loopSeconds: 12,
    people: 2,
    passSeconds: [5, 8],
    /** Steps a second. */
    perSecond: [1.65, 1.95],
    /** How much higher or lower each person's shoes sound, and how loud they are. */
    shoe: [0.65, 1.02],
    near: [0.45, 1],
    /** How far off its time a step comes, and how much one differs from the next. */
    uneven: 0.05,
    spread: 0.41,
    /** The thump of the heel. */
    heel: [
      { hz: 87, decay: 0.019, level: 0.59 },
      { hz: 224, decay: 0.006, level: 0.86 },
      { hz: 1465, decay: 0.004, level: 0.48 },
    ],
    /** The sole on the sidewalk, the heel and then the toe rolling off it: each `grains` small puffs of noise over `lasts` seconds, from `after` seconds into the step. */
    grit: [
      { after: 0, lasts: 0.034, grains: 5, hz: [315, 2040], q: 1.2, decay: [0.002, 0.0145], level: 1 },
      { after: 0.086, lasts: 0.11, grains: 9, hz: [1100, 2565], q: 1.6, decay: [0.002, 0.0135], level: 0.39 },
    ],
  },
  murmur: {
    seed: 1070,
    /** Beside the footsteps, 0 to 1. At 0 none is heard. */
    level: 1,
    /** As the footsteps': voices are heard once a few people are on screen. More than these two together are heard as a chord. */
    copies: [
      { rate: 1, offset: 0, from: 3, most: 1 },
      { rate: 0.95, offset: 0.43, from: 25, most: 0.6 },
    ],
    ramp: 20,
    renderRate: 16_000,
    rms: 0.033,
    loopSeconds: 14,
    people: 4,
    /** Each voice's pitch, Hz, low ones and high ones by turns. */
    lowHz: [95, 135],
    highHz: [170, 225],
    near: [0.35, 1],
    harmonics: 30,
    syllables: [4, 11],
    syllableSeconds: [0.11, 0.2],
    pauseSeconds: [1.15, 2.7],
    stressed: 0.3,
    asks: 0.2,
    /** How a phrase is tuned, as shares of the voice's pitch: how far it falls from start to end, how far a stressed syllable lifts, how much one syllable differs from the next, and how far each slides as it is said. Voices that held a note would be a choir. */
    fall: 0.38,
    lift: 0.17,
    spread: 0.16,
    bend: 0.6,
    unstressed: [0.3, 0.7],
    /** How far a voice's pitch wanders, and the breath in it. */
    waver: 0.05,
    breath: 1,
    /** What a syllable may open with: an "s" or "sh", a "t" or "k", or (the empty ones) a soft consonant that is only the dip between two vowels. */
    consonants: [
      { hz: 2600, q: 1.5, decay: 0.03, level: 0.5, rise: 0.04, lead: 0.05 },
      { hz: 2000, q: 1.2, decay: 0.008, level: 0.9, rise: 0.001, lead: 0.01 },
      { hz: 1300, q: 1.2, decay: 0.008, level: 0.9, rise: 0.001, lead: 0.01 },
      null,
      null,
    ],
    /** Seconds the mouth and the pitch take to move on to the next syllable's. */
    glideSeconds: 0.035,
    /** Each vowel's three formants, Hz. */
    vowels: [
      [700, 1200, 2500],
      [530, 1800, 2500],
      [320, 2200, 2900],
      [480, 900, 2500],
      [340, 950, 2300],
      [500, 1450, 2450],
    ],
    bandwidths: [90, 120, 180],
    formantLevels: [1, 1.5, 1.5],
    /** Low-pass cut-off, Hz: people talking a little way off. */
    cutoff: 3000,
  },
  fadeIn: 0.05,
  mixSmoothing: 0.4,
} as const;
