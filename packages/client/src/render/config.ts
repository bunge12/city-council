// Renderer settings. These are presentation, not game balance, so they live
// with the client and not under packages/sim/balance.

/** Side of a chunk in metres. The sim owns it: its spatial index uses the same grid. */
export { CHUNK_SIZE } from "@city-council/sim";

/**
 * Detail levels for a chunk, nearest first. `segments` is the number of
 * quads along each side; `from` is the camera distance in metres to the
 * chunk centre at which the level takes over. Segment counts are powers of
 * two so that every coarse vertex is also a fine vertex.
 */
export const TERRAIN_LODS: readonly { segments: number; from: number }[] = [
  { segments: 32, from: 0 },
  { segments: 16, from: 1800 },
  { segments: 8, from: 4500 },
];

/** Share of a level's switch distance used as hysteresis, so chunks do not flicker. */
export const LOD_HYSTERESIS = 0.1;

/** How far below the lowest edge vertex a chunk's skirt reaches, in metres. */
export const SKIRT_DEPTH = 20;

/**
 * How far a skirt's bottom edge reaches outward, under the neighbouring
 * chunk, in metres. A flared skirt catches a view ray that slips through a
 * seam from either side; a vertical one only catches it at its very top.
 */
export const SKIRT_FLARE = 8;

/** Skirts on the outer edge of the map drop to this height, so the map has a solid base. */
export const MAP_BASE_HEIGHT = -40;

/** Upper bound on device pixel ratio. Integrated graphics cannot fill a 2x laptop panel at 60 fps. */
export const MAX_PIXEL_RATIO = 1.5;

/** Bound the 3D targets even when the CSS viewport itself is larger than the budget. */
export const MAX_FRAME_PIXELS = {
  low: 1920 * 1080,
  balanced: 2560 * 1440,
  high: 2880 * 1620,
} as const satisfies Record<Preset, number>;

/** Milliseconds a frame spends on each build queue behind the loading screen (`View.setCovered`), where play gives it 2 to 6. */
export const COVERED_BUILD_MS = 40;

/** Frames averaged for the frame-time readout. */
export const FRAME_TIME_WINDOW = 60;

/**
 * Decoration: trees and grass tufts. Presentation only, never in sim state.
 * Placement is a pure function of the seed, so the same tree stands in the
 * same place on every load and for every player.
 */
export const DECOR = {
  trees: {
    /** Side of the jitter cell in metres. One tree at most per cell. */
    cell: 14,
    /** Chance of a tree in a cell on forest land. */
    forestChance: 0.7,
    /** Spacing of the forest density samples and reach of the edge taper, in metres. */
    groveSpacing: 84,
    edgeReach: 28,
    /** Chance of a tree in a cell on other open land, for scattered single trees. */
    scatterChance: 0.012,
    /** Tallest and shortest tree, in metres. */
    minHeight: 7,
    maxHeight: 16,
    /** Above this height over the water, trees are conifers only. */
    coniferAbove: 120,
    /** Steepest ground a tree stands on, as rise over run. */
    maxSlope: 0.6,
    /** Lowest and highest ground a tree stands on, in metres above the water. */
    minAbove: 3,
    maxAbove: 330,
    /** Camera distance in metres to a chunk's centre beyond which its trees are not drawn. */
    drawDistance: 3500,
  },
  /**
   * The stand-in for trees too far away to draw: the terrain under forest
   * takes the canopy colour, so a forest still reads as green from the city
   * band. It fades in from `fadeFrom` metres from the camera and is full at
   * `fadeTo`, which matches the trees' draw distance so the two hand over.
   * `cover` is how much of the ground colour the canopy hides at full.
   */
  canopy: {
    colour: 0x4a7436,
    fadeFrom: 1500,
    fadeTo: 3500,
    cover: 0.85,
  },
  grass: {
    /** Side of the jitter cell in metres. */
    cell: 5,
    /** Chance of a tuft in a cell on grassland. */
    chance: 0.45,
    /** Tallest and shortest tuft, in metres. */
    minHeight: 0.5,
    maxHeight: 1.1,
    maxSlope: 0.35,
    minAbove: 3,
    maxAbove: 140,
    /** Camera distance in metres to a chunk's centre beyond which its grass is not drawn. */
    drawDistance: 650,
  },
} as const;

/**
 * The ground's cover at Balanced and High (`groundCover` in
 * VISUAL_FEATURES, M5.5-08): the terrain material picks sand, meadow,
 * scrub or rock from the height above the water, the slope and the
 * distance to the water, blended at the edges and broken up by noise
 * (ground-cover.ts). Low keeps the height and slope colours of
 * terrain-material.ts. Colours are sRGB hex.
 */
export const GROUND_COVER = {
  colours: {
    /** Meadow on flat ground, between its two by a broad noise, so a field has drier and greener patches. */
    meadow: 0x7c9c4c,
    meadowDry: 0x9aa860,
    meadowDamp: 0x577f50,
    /** Scrub on gentle slopes: low bushes, darker and browner than the meadow. */
    scrub: 0x66703f,
    scrubDark: 0x525d34,
    scrubDry: 0x917844,
    /** Bare rock on steep slopes, between its two by a fine noise. */
    rock: 0x8b857b,
    rockDark: 0x6c665e,
    /** Sand at the shore. */
    sand: 0xd8ca9c,
  },
  /**
   * The ground's slope, as the up part of its normal (1 is flat): at or
   * above `to` it is none of the cover, at or below `from` all of it, and
   * blended between. 0.93 is about 22 degrees, 0.98 about 11, 0.86 about 31.
   */
  scrub: { from: 0.93, to: 0.98 },
  rock: { from: 0.78, to: 0.86 },
  /**
   * Sand: all of it within `from` metres of the water and none past `to`,
   * on ground no higher than `topFrom` metres over the water, fading out by
   * `topTo`. A cliff at the shore is rock: rock covers sand.
   */
  sand: { from: 16, to: 40, topFrom: 2.5, topTo: 6 },
  /** Metres above water over which damp sand and lowland greens fade, and exposed scrub dries. */
  tones: { wetSandTop: 2.5, lowlandTop: 32, dryFrom: 24, dryTo: 100 },
  /** Distances to the water past this, in metres, read as this: the texture holds no more. */
  shoreReach: 64,
  /**
   * How far the noise moves each edge: the slope edges by this much of the
   * normal's up part, the sand's by this many metres, either way.
   */
  jitter: { slope: 0.025, shore: 10 },
  /** Metres across a patch of the broad noise, and of the fine noise that breaks the edges. */
  patchMetres: 180,
  detailMetres: 30,
  /** Camera distance in metres over which the fine noise fades out, so it does not shimmer from far away. */
  detailFade: { from: 900, to: 2600 },
  /** Grass tufts' tints, between which each tuft picks by its shade: the meadow's greens. Low keeps `DECOR`'s. */
  grassTints: [0x6f9142, 0x9cac5f],
} as const;

/**
 * The trees with canopies at Balanced and High (`canopyTrees` in
 * VISUAL_FEATURES, M5.5-08, ported from Slop New York's js/trees.js): bark
 * tubes and leaf cards in three levels of detail (trees.ts). A chunk draws
 * all its trees at one level, by the camera's distance to its centre. Low
 * keeps the low-poly trees of decor-meshes.ts.
 */
export const CANOPY_TREES = {
  /** Camera distance in metres to a chunk's centre within which its trees draw at the first, then the second level. Past both they draw as cards round the crown. */
  levels: [250, 700],
  /** Share of the distance used as hysteresis, so a chunk on a line does not flicker between levels. */
  hysteresis: 0.06,
  /** Which species a broadleaf tree on forest or open land is, by weight (trees.ts `TREE_SPECIES`). The honey locust is a street tree. */
  forestBroadleaf: { plane: 0.5, elm: 0.5 },
  /** How far the tint of one tree strays from its species' tints, either way, as a share. */
  tintSpread: 0.18,
  /**
   * The trees in a house's yard (`yardTrees` in VISUAL_FEATURES, M5.5-09): one
   * to `most` of the spots its model leaves (theme/model.ts, `treeSpots`),
   * each a conifer by the chance `conifer`, its height `heightPerRadius` times
   * the spot's radius, so a broadleaf crown, about 0.4 of the tree's height
   * across, overhangs the spot a little and a spruce's, about 0.25, fills it,
   * give or take `spread` as a share.
   */
  yard: { most: 3, conifer: 0.25, heightPerRadius: { broadleaf: 3.2, conifer: 4 }, spread: 0.15 },
} as const;

/**
 * The street props (M5.5-10, street-props.ts): street trees, fire hydrants
 * and parked cars, placed by a hash of the seed and the segment or the lot,
 * never by Math.random, so every player sees the same street and the look
 * lab draws the same picture twice. Lengths are metres.
 *
 * Along a road they stand at places fixed from its node A, every `spacing`
 * metres for its type, as the street lights do (`ROADS.lamps`), on both
 * sidewalks, and none within `clear` metres past a junction's cut or its
 * crossing, before a tunnel's mouth, in a ramp's gore, on a bridge, nor
 * within `drive` metres of where a drive, lane or path meets the road
 * (theme/model.ts, `driveMouths`). A type not listed has none: highways and
 * their ramps have no sidewalks. `balanced` and `high` are the figures at
 * each preset (`denseProps` in VISUAL_FEATURES).
 */
export const STREET_PROPS = {
  /** Past a junction's cut, or its crossing where it has one. */
  clear: 5,
  /** Either side of a drive's mouth, and how far from the lot's edge a mouth keeps props clear, across the sidewalk and the kerb lane. */
  drive: { margin: 1, reach: 6 },
  /**
   * Street trees, from the canopy trees' model (trees.ts), `inset` metres onto the sidewalk from the kerb and at
   * least `fromLamp` along the road from a street light or a hydrant on the same side. Each is a species by
   * `species`' weights, `height` metres tall, by its dice.
   */
  trees: {
    /** Metres between trees by the road's width class (M5.6-03). */
    spacing: {
      balanced: { small: 15, medium: 12, large: 12 } as Readonly<Record<string, number>>,
      high: { small: 10, medium: 8, large: 8 } as Readonly<Record<string, number>>,
    },
    /** In a verge a whole slot wide, a tree stands in its middle; with none, `inset` onto the sidewalk. */
    inset: 0.8,
    fromLamp: 3,
    species: { locust: 0.6, plane: 0.4 },
    height: { least: 7, most: 10.5 },
    /**
     * Drawn in the chunks with any of their square within this many metres of the camera across the ground, as the
     * sidewalks they stand on are (`ROADS.sidewalks.drawWithin`): further out they would double the trees drawn.
     */
    drawWithin: 600,
  },
  /** Fire hydrants, `inset` metres onto the sidewalk from the kerb, at least `fromLamp` along the road from a street light. */
  hydrants: {
    /** Metres between hydrants, on any road with a sidewalk, and only on a sidewalk. */
    spacing: 76,
    /** Where the first stands from node A, a share of the spacing, so they do not line up with the lights. */
    phase: 0.6,
    inset: 0.35,
    fromLamp: 1.5,
    /** The barrel, its bonnet and the caps of its outlets, sRGB hex. */
    body: 0xb3261e,
    cap: 0xd9d4c4,
    height: 0.85,
  },
  /**
   * Parked cars, a share of the spaces at each preset: on a drive or a pad (`drive`), in a car park's bay (`bay`),
   * and along the kerb (`kerb`), in a bay `kerbSlot` metres long in the middle of a road's parking slot. A road
   * with no parking slot parks no car along its kerb (M5.6-03), and no built-in type has one. Each is a model of
   * `CARS.models` by its share and a paint of the theme's `cars.paints`.
   */
  parked: {
    share: {
      balanced: { drive: 0.55, bay: 0.35, kerb: 0.3 },
      high: { drive: 0.7, bay: 0.55, kerb: 0.45 },
    },
    kerbSlot: 6.5,
  },
  /** Built in chunks within `buildWithin` of the camera, and drawn within `drawWithin`, in the street band only. */
  buildWithin: 650,
  drawWithin: 500,
  /** Milliseconds a frame may spend building chunks, past its first. */
  buildBudgetMs: 3,
  /**
   * Each part's finish where the materials are physically based: the poles and arms painted metal, the street
   * lights' heads and the signal housings powder-coated, lenses glass, and a hydrant's enamel.
   */
  finishes: {
    pole: { roughness: 0.5, metalness: 0.55 },
    housing: { roughness: 0.4, metalness: 0.2 },
    lens: { roughness: 0.08, metalness: 0.3 },
    sign: { roughness: 0.35, metalness: 0.1 },
    enamel: { roughness: 0.35, metalness: 0.05 },
  },
} as const;

/**
 * A bus stop as drawn (M6-05, render/bus-stops.ts): a sign and a shelter on
 * the sidewalk to the right of its road, and on a two-way road a sign
 * across it. In the street and district bands. Lengths are metres, colours
 * sRGB hex. The sign and the shelter are a little larger than life, since
 * the camera is never nearer than 60 m.
 */
export const BUS_STOPS = {
  /** The most metres the pieces slide along the road from the stop's own point to stand clear of drives and street lights. */
  slide: 12,
  /** Past a junction's cut, or its crossing where it has one, and past a street light. */
  clear: 1.5,
  fromLamp: 1,
  /** `long` along the road, `deep` across the sidewalk, `backGap` between its back and the lots. */
  shelter: { long: 4.6, deep: 1.35, high: 2.7 },
  backGap: 0.12,
  /** The sign stands `ahead` of the shelter's end toward where the buses go, `inset` onto the sidewalk from the kerb. */
  sign: { high: 3.4, size: 0.9, ahead: 1.3, inset: 0.6 },
  /** How far a tool's mark reaches past the pieces along the road, and how wide it is beside a road with no sidewalk. */
  pad: 1.4,
  shoulder: 2,
  /** The pointer picks a piece this share of its distance from the camera past its own size, so one far off can still be pointed at. */
  pickGrow: 0.004,
  /** The top of a building's box a stop is seen past, since the roof slopes away inside it. */
  roofSlope: 3,
  colours: { sign: 0x1b5fae, white: 0xf4f6f8, pole: 0x6a6e75, frame: 0x33383e, roof: 0x1b5fae, glass: 0xb7ced6, bench: 0x9a6b3f, panel: 0xe9ecef },
  /** The shelter's thickest part, for the shadow maps: a cascade with wider texels leaves it out. */
  thickness: 1.35,
  /** The ghost under the stop tool and those sent, over everything: green where the sim would take it, red where it would not. */
  ghost: { ok: 0x5be37c, refused: 0xe0533d, opacity: 0.85, pendingOpacity: 0.45, padOpacity: 0.55, padLift: 0.35 },
} as const;

/**
 * The ground a bus stop serves, shown with the stop tool and for a stop
 * under the pointer (render/stop-areas.ts). Lengths are metres.
 */
export const STOP_AREAS = {
  /** Corners of a circle. The radius is the sim's walk to a stop, `modes.bus.accessMetres` (M6-09). */
  sides: 96,
  /** The widest ring of triangles, for the tint to follow the hills. */
  step: 40,
  lift: 0.35,
  /** The line round the outside, inward from the rim. */
  edge: 5,
  colour: 0x3f97f0,
  /** Opacities: every stop's ground, and over it the ghost's or the one under the pointer. */
  all: { fill: 0.13, edge: 0.65 },
  one: { fill: 0.16, edge: 0.95 },
} as const;

/**
 * The cars' paint and glass at Balanced and High (`carPaint` in
 * VISUAL_FEATURES, M5.5-10, ported from Slop New York's js/cars.js): a lofted
 * body of `CARS.models`' size with a raked glasshouse, lamps and four wheels,
 * drawn by one material. The paint is a satin clear coat that takes the sky
 * without mirroring the sun; a metallic paint (`metallic` in the theme's car
 * paints) is a little rougher and flops darker at a glancing view, and a light
 * paint is held back from white. The glass shows a dark cabin tinted
 * green-grey, giving way to the reflection at a glancing view.
 */
export const CAR_LOOK = {
  paint: {
    /**
     * A clear coat seen from a city camera, 60 m off at the least: rough enough that the sun's highlight spreads into
     * a sheen and does not flare when the camera looks toward the sun. Slop New York's 0.11 and 0.16 suit a street
     * level camera a few metres from the car.
     */
    roughness: 0.38,
    metallicRoughness: 0.42,
    /** Metal enough that what the paint reflects takes its colour, so a sheen of sun does not wash it out to white. */
    metalness: 0.2,
    metallicMetalness: 0.32,
    /** Metalness added toward a glancing view, by the Fresnel term. */
    glancingMetalness: 0.04,
    /** A paint's colour is scaled by `white.most` up to luma `white.from` and by `white.least` from `white.to`. */
    white: { most: 0.98, least: 0.84, from: 0.6, to: 0.92 },
    /** A metallic paint's colour at a glancing view: `flop` of it, rising by `flopRise` as the view comes square on. */
    flop: 0.82,
    flopRise: 0.22,
  },
  glass: {
    /** The cabin seen through it, linear, and the glass's tint over it. */
    cabin: 0.02,
    tint: [0.6, 0.66, 0.64],
    /** How much of the cabin gives way to the reflection toward a glancing view. */
    glancing: 0.6,
    roughness: 0.24,
    metalness: { square: 0.04, glancing: 0.16 },
  },
  /** The Fresnel term's power, of one less the cosine of the view to the surface. */
  fresnelPower: 3.2,
  /** Tyres, bumpers and the seals round the glass. */
  trim: { colour: 0x16181b, roughness: 0.78, metalness: 0.04 },
  /** The head lamps' lenses and the tail lamps', sRGB, lit as the trim is: by day they show as colour, not light. */
  lamps: { head: 0xd9dde0, tail: 0x9a1418, roughness: 0.3 },
  /** The wheels' rims, sRGB: brushed alloy. */
  wheels: { colour: 0x8e949a, roughness: 0.45, metalness: 0.5 },
} as const;

/**
 * Roads on screen. Presentation only: widths and lane counts come from the
 * sim's road types in `packages/sim/balance/roads.json`; this sets how they
 * look. Colours are sRGB hex.
 */
export const ROADS = {
  /** Most metres between two cross-sections along a road, so it follows the ground. */
  sampleStep: 8,
  /**
   * Longest a junction may cut back a road, in metres. A corner that would
   * need more, which only very sharp angles do, is bevelled instead. The
   * renderer also uses it to find the chunks a changed junction reaches.
   */
  maxTrim: 80,
  /** A reflex corner is mitred when the miter point is within this many half-widths of the node, and bevelled otherwise. */
  miterLimit: 2.5,
  /**
   * How finely a curved road is cut into straight pieces. A piece turns
   * through at most `surfaceTurn` radians on the surface and its paint,
   * which the street band sees up close, and `lineTurn` in the city band's
   * lines, seen from kilometres up. `minPiece` is the shortest piece, metres.
   * `tableStep` is the spacing, metres, of the polyline that measures a
   * curve's length, up to `maxTableSteps` points.
   */
  curves: { surfaceTurn: 0.05, lineTurn: 0.25, minPiece: 0.25, tableStep: 0.5, maxTableSteps: 4096 },
  /**
   * How far road surfaces sit above the terrain mesh, in metres: `base`
   * plus `perMetre` for each metre from the camera. The terrain's coarser
   * levels of detail cut corners the road does not, and depth precision
   * falls with distance, so the gap grows with distance. Applied in the
   * vertex shader, so it costs no rebuild when the camera moves.
   */
  lift: { base: 0.25, perMetre: 0.0012 },
  /**
   * The underground view (M5-09): roads that stay above the ground are
   * drawn as their kerbs in `outline`, and the terrain washed out
   * `terrainFade` of the way to `terrainFadeTo`, a pale grey, still lit so
   * the ground's line reads. Tunnels are drawn over it. A see-through
   * terrain was tried first: the sky showed through it, and where chunks
   * overlap at their edges it was drawn twice, in dark bands.
   */
  underground: { outline: 0x3d4650, terrainFade: 0.65, terrainFadeTo: 0xe4e7ea },
  /** Extra height of lane markings over the surface, in metres. */
  markingLift: 0.06,
  /**
   * Lane markings and arrows show while the camera is lower than this many
   * metres over the ground: all of the street band and the low part of the
   * district band. Higher up a line is under a pixel wide and shimmers.
   */
  markingsBelow: 1400,
  /** Surface colour by road type id. */
  surface: {
    street: 0x6d6f73,
    avenue: 0x4f5156,
    oneWay: 0x657284,
    highway: 0x45474b,
    highwayRamp: 0x4a4c50,
    largeAvenue: 0x4f5156,
    oneWay3: 0x657284,
    highwayOneWay: 0x45474b,
    roundabout1: 0x5d5f63,
    roundabout2: 0x5d5f63,
    roundabout3: 0x5d5f63,
  } as Readonly<Record<string, number>>,
  /** Surface colour of a type not listed above. */
  surfaceDefault: 0x6d6f73,
  /**
   * Surfaces drawn from a road's slots that are not asphalt (road-strips.ts,
   * M5.6-03): a median a whole slot wide in concrete, and a verge in grass.
   * A bus lane is red asphalt and a bike lane green (M6-02, the project
   * owner's colours), both dull so they sit beside the grey.
   * The road surfaces at Balanced and High know them by these colours.
   */
  strips: { median: 0xa9a59b, verge: 0x5f7a3e, busLane: 0x8c4238, bikeLane: 0x3f7a58 },
  /**
   * What marks a bus lane and a bike lane beside its colour (M6-02,
   * `sideLanes` in road-strips.ts). "BUS" and a bicycle are painted along
   * the lane every `spacing` metres, to be read by the traffic in it, with
   * the lane's side lines: at Balanced and High, in the street band
   * (`laneMarks` in VISUAL_FEATURES). Lengths run along the road, stretched
   * as painted words are, and widths across it. The bicycle's figures are
   * for a painted lane 1.5 m wide, and it grows with the lane up to `most`
   * times. A protected bike lane has a raised kerb `kerbWidth` wide on its
   * cars' side, as high as a sidewalk's, drawn with the sidewalks at every
   * preset.
   */
  sideLanes: {
    kerbWidth: 0.4,
    spacing: 36,
    bus: { length: 3.6, letter: 0.7, gap: 0.18, stroke: 0.2 },
    bike: { length: 1.9, width: 1.1, stroke: 0.09, most: 1.6 },
  },
  /**
   * The island in a closed ring of roundabout road (ring-islands.ts, M5.6-17): grass, in the verge's colour, behind a
   * kerb `sidewalks.kerbHeight` high, over any verge on the ring's inner side. The outline is the inner edge of the
   * ring's paving sampled every `sampleStep` metres (10 m from the middle on the smallest ring); a ring
   * whose inner edge comes nearer its centre than `leastRadius` gets none. An island at least `trees.leastRadius`
   * across to its kerb gets trees: one in the middle and rings of them `trees.spacing` apart, `trees.inset` in from
   * the kerb, as street trees are drawn.
   */
  islands: {
    sampleStep: 2,
    leastRadius: 1.5,
    /** No island in a ring whose centre line runs further than this from its middle: the generator's largest ring is 40 m. */
    mostRadius: 45,
    trees: { leastRadius: 12, inset: 3, spacing: 7, height: { least: 5, most: 9 } },
  },
  markings: {
    white: 0xe4e4dc,
    yellow: 0xe0b83c,
    /** Width of a painted line, metres. */
    width: 0.18,
    /** Gap between the two lines of a double centre line, metres. */
    doubleGap: 0.25,
    /** Dashed lines: paint and gap lengths, metres. */
    dash: 3,
    gap: 6,
    /** How far a solid edge line sits in from the kerb, metres. */
    edgeInset: 0.4,
    /**
     * Which lines a road gets comes from its row of slots (road-strips.ts,
     * M5.6-03). Where a road with an edge line beside a shoulder, such as a
     * highway ramp, leaves or joins a highway across a gore, a white
     * channelizing line `channel` times a line's width runs from the ramp's
     * edge line along the gore's outer edge to its tip (MUTCD figure 3B-8).
     */
    channel: 2,
    /**
     * The painted gore where a road with edge lines leaves or joins a highway (#828): the wedge between the through
     * road's edge line and the narrow road's, carried back from the narrow road's cut at most `reach` metres until the
     * two meet, outlined in white and filled with chevrons (MUTCD 3B.24) `width` wide, `spacing` metres apart along its
     * middle from `first` metres past the tip, each arm `angle` radians off that middle. Lines are drawn in pieces of
     * at most `step` metres, so a long one follows the ground or the deck under it.
     */
    gore: { reach: 120, width: 0.4, spacing: 3, first: 1.5, angle: Math.PI / 4, step: 2 },
    /**
     * Yield teeth where a road joins a ring (MUTCD 3B.16, #828): white triangles `base` wide and `depth` long, `gap`
     * apart, across each lane `laneWidth` wide that brings traffic in, their points toward that traffic.
     */
    yieldTeeth: { base: 0.6, depth: 0.9, gap: 0.3, laneWidth: 2.8 },
    /** One-way arrows: metres between arrows, and the arrow's shaft and head. */
    arrowSpacing: 36,
    arrowShaft: { length: 3, width: 0.35 },
    arrowHead: { length: 2.2, width: 1.5 },
    /**
     * Merge arrows, in each lane that ends where a road narrows into a
     * taper, for the traffic driving into it on the right. Metres: the tip
     * stands `before` short of the taper; the shaft runs `straight` along the
     * lane, then `bend` more turned `turn` radians toward the lane that goes on.
     */
    mergeArrow: { before: 8, straight: 3.5, bend: 1.5, turn: 0.3 },
  },
  /**
   * The city band draws only these types, as lines of a fixed screen
   * width. `perMetre` is the line's half-width for each metre from the
   * camera; a line is never thinner than the road.
   */
  cityLines: {
    /**
     * By kind and class, not by slots (M5.6-03, `cityLineColour`): a highway or a ramp draws as a highway line, any
     * other road of the medium or large class as an avenue line, and a small road draws none.
     */
    colours: { avenue: 0x5c5e63, highway: 0xe0563a },
    perMetre: 0.0013,
    /**
     * Most metres between two points along a line. Coarser than the surface:
     * the city band starts 3 km up, where the lift is several metres.
     */
    sampleStep: 40,
    /** Sides of the cap that rounds a line's joint at a node. */
    capSides: 8,
  },
  /**
   * Trees and grass are not placed within this many metres of a road's
   * edge. Trees get more room, since their crowns spread.
   */
  decorClearance: { trees: 3, grass: 0.5 },
  /** Side of a cell in the road mask that decoration checks, metres. */
  maskCell: 2,
  /**
   * Bridges. Sizes are metres: the deck's depth under its surface, the
   * railing along each edge, and the piers, which stand at most
   * `pierSpacing` apart under the level deck, are `pierThickness` along the
   * road and `pierWidthShare` of its width across, and reach `pierFooting`
   * into the ground.
   */
  bridges: {
    deckDepth: 1.2,
    railingHeight: 1.1,
    railingThickness: 0.35,
    pierSpacing: 36,
    pierThickness: 1.6,
    pierWidthShare: 0.7,
    pierFooting: 1,
    railing: 0xc9c5ba,
    underside: 0x8e8a82,
    pier: 0xa7a296,
  },
  /**
   * A tunnel's portal (M5-09), where a ramp down into a tunnel meets the
   * ground: a concrete headwall across the road, `height` metres over the
   * ground and `thickness` deep, with an opening `opening` metres high, as
   * wide as the road, dark inside so the road is seen to go in rather than
   * sink into the grass. Each side stands `wing` metres beyond the road,
   * and a wing wall runs `wingLength` metres out along the approach,
   * sloping down to the ground. Where the road coming in starts at a
   * junction, the wings stop at the junction's cut, shorter or gone, so
   * they never stand out over it. `footing` is how far it reaches below the
   * ground, so it never floats on a slope. No street light stands within
   * `lampClear` metres of a portal along the road leading up to it.
   *
   * Behind the portal is a mound of earth, `cover`, drawn with the
   * terrain's own material so it reads as ground. It stands `below` metres
   * under the headwall's top, level for `plateau` metres behind it, then
   * falls to the ground where the ramp behind is `hideDepth` metres under
   * it, so the shallow ramp, which is lifted over the grass to draw, never
   * shows through. That is at least `minLength` and at most `maxLength`
   * metres behind the headwall, with a row every `step` metres. It is only
   * as wide as the headwall: no earth slopes away beside the road. A side
   * wall each side, `wingThickness` thick, holds it in, its top `below`
   * metres over the earth and stepping down with it, and its edges end
   * `sink` metres into the ground so they meet it cleanly.
   */
  portals: {
    height: 7,
    opening: 5.4,
    thickness: 1.2,
    wing: 1.4,
    wingThickness: 0.6,
    wingLength: 16,
    footing: 2,
    lampClear: 20,
    concrete: 0xb7b2a6,
    cap: 0x9d988c,
    inside: 0x16181b,
    cover: { below: 0.4, plateau: 5, hideDepth: 1.5, minLength: 32, maxLength: 120, sink: 0.4, step: 4 },
  },
  /**
   * Rounded kerb corners (issue 87). Where two roads meet at under 180
   * degrees, the kerbs turn through an arc of about `radius` metres, the
   * smaller of the two roads' radii by type id. Each road is cut back
   * further to make room, by at most `maxCut` metres past the sharp corner.
   * The arc is drawn as `steps` straight pieces.
   */
  corners: {
    /** By width class (M5.6-03): a wider road turns its corner on a wider kerb. */
    radius: { small: 6, medium: 9, large: 12 } as Readonly<Record<string, number>>,
    radiusDefault: 6,
    maxCut: 14,
    steps: 6,
  },
  /**
   * Where a road of one width runs on into a road of another, bent by at
   * most `maxBend` radians, the narrow road widens into the wide one over
   * `ratio` metres for each metre of difference in half-width (issue 87),
   * along an S-curve on the narrow road's own centre line, with its lane
   * lines carried through and its surface colour fading into the wide road's.
   * Two roads of one width laid out differently across, as a highway and a
   * large avenue, change from one to the other over `sameWidthRatio` metres
   * for each metre a kerb or a side of the median moves: longer, since every
   * lane runs on through it at speed.
   */
  taper: { ratio: 5, sameWidthRatio: 10, maxBend: 0.8 },
  /**
   * Where narrower roads with no sidewalks, such as highway ramps, leave a
   * road that runs on through the node, the through road is not cut back:
   * its lanes and railings run on, and each narrow road leaves from its
   * kerb across a gore, the space between the two kerbs. The through road
   * may bend at the node by up to `maxBend` radians, as one drawn in pieces
   * does, or `maxForkBend` where narrow roads leave it there, so a ramp
   * leaving where a highway bends still meets it from the side; past `straight` its halves are mitred, each cut back to where its
   * inner kerbs meet with a wedge filling the outside of the bend, which a
   * road of no sidewalks gets with no narrow road leaving too. A gore that
   * starts before its half's cut there is measured against that half's
   * kerb run on straight, and only while that strays from the other half's
   * by at most `bendSlack` metres. The wedge's railing is cut into pieces
   * of at most `railStep` metres, so it stops near where a gore opens it.
   * A narrow road's gore runs on past nodes where it bends by at most
   * `chainBend`, as one drawn in short pieces does, whose nodes the sim's
   * grid can kink: an interchange template's ramps, which start on a 15 m
   * piece, by up to about 1 degree on straight highways and 5 on bent ones. A narrow road leaving at an angle whose
   * sine is under `minSine` would need too long a gore, and gets the usual
   * junction. An elevated ramp whose side a gore opens stays level along the
   * opening, then climbs or drops the rest of its way at no more than
   * `maxGrade`, rise over run. Where the two decks still differ at the
   * gore's end by over `smallStep` metres, a concrete wall stands between.
   */
  gores: { maxBend: 0.35, maxForkBend: 0.8, chainBend: 0.1, straight: 0.001, bendSlack: 0.3, railStep: 0.25, minSine: 0.2, maxGrade: 0.25, smallStep: 0.3 },
  /**
   * Zebra crossings, on each road at a junction of three or more (issue 87).
   * Metres: the crossing starts `gap` past the junction and is `length`
   * long; its bars are `bar` wide with `space` between, and stop `margin`
   * short of each kerb. Lane lines stop `gap` short of it. None on types
   * not in `types`, or on a road too short to have room at both ends.
   */
  crossings: {
    gap: 0.8,
    length: 3,
    bar: 0.5,
    space: 0.55,
    margin: 0.5,
    types: ["street", "avenue", "oneWay", "largeAvenue", "oneWay3", "streetBike", "avenueBus", "avenueBike"] as readonly string[],
  },
  /**
   * Signals and signs at junctions (issue 87). Drawn in the street band
   * only. The sim's `junctionTypeOf` says which junctions get them (#488,
   * from `junctions` in the sim's traffic.json): a traffic light on each
   * road that brings traffic in at signals, and a yield sign on each at
   * priority, or on each but the main road's two where there is one (M6-25). They stand `kerbGap` metres outside the kerb on the right of
   * the incoming traffic, `setback` metres back from the crossing.
   */
  props: {
    kerbGap: 1,
    setback: 1.5,
    signal: { poleHeight: 6.2, mast: 5.5, pole: 0x5d6168, head: 0x2b2d30, housing: 0xd2a72a, red: 0xe03a2c, amber: 0xf2a33a, green: 0x39c46a },
    yield: { poleHeight: 2.1, size: 0.9, pole: 0x8d9198, red: 0xc8262b, white: 0xf2f2ee, back: 0x9da1a6 },
  },
  /**
   * Sidewalks (issue 151), on every type whose row of slots has a sidewalk
   * at its edges (road-strips.ts, M5.6-03), so highways and ramps have none.
   * A road's width is its whole right of way, so a sidewalk takes its slot
   * of it on each side and the carriageway, its lanes and its crossings get
   * what is left. The sidewalk stands
   * `kerbHeight` metres over the carriageway, follows the kerb round every
   * corner of a junction, and narrows from one road's width to the next's
   * round a corner between two types. Drawn in the street band, and the
   * district band below `markingsBelow`, over the road surface.
   *
   * Sidewalks and street lights are built only for chunks whose nearest
   * point is within `buildWithin` metres of the camera across the ground,
   * nearest first, for up to `buildBudgetMs` of a frame, and freed past
   * `keepWithin`, so a chunk on the line does not build and free by turns.
   * Of a chunk built, only what is within `drawWithin` metres is drawn:
   * the street lights standing that near, and the sidewalks in square
   * tiles `tile` metres on a side with any of their square that near.
   * Drawn out to 1.5 km, they made a software-drawn street-band frame in
   * the 30,000 segment city about 60% slower (issue 264), and from the
   * street band's height a sidewalk or a 7.5 m pole past 600 m is a pixel
   * or two.
   */
  sidewalks: {
    buildWithin: 650,
    keepWithin: 800,
    drawWithin: 600,
    tile: 100,
    buildBudgetMs: 4,
    kerbHeight: 0.15,
    top: 0xb3b0a8,
    kerb: 0xd6d3ca,
  },
  /**
   * Street lights (issue 151), on every road type on the ground and on
   * bridges, none in tunnels. A light stands every `spacing` metres along a
   * segment by type id, at places fixed from node A so a change at one end
   * moves none at the other. Types in `bothSides` get one on each side at
   * every place; the others alternate sides. A light stands `inset` metres
   * onto the sidewalk from the kerb, or `shoulder` metres outside the edge
   * of a road with no sidewalk, with its arm over the road. None stand
   * within `clear` metres of a junction's cut or its crossing. Built with
   * the sidewalks, in the chunks near the camera, and drawn in the street
   * band only. They cast no shadows, to keep the shadow pass as it was.
   * Decoration only: the screen is in daylight in v1, so the lamps are not
   * lit.
   */
  lamps: {
    /**
     * Metres between lights by class, and on a highway or a ramp (M5.6-03, `lampStations`). They stand on both
     * sides of a road of a class in `bothSides` and of a highway, and on alternate sides of a small road and a ramp.
     */
    spacing: { small: 34, medium: 30, large: 30, highway: 50 } as Readonly<Record<string, number>>,
    bothSides: ["medium", "large"] as readonly string[],
    inset: 0.45,
    shoulder: 1.2,
    clear: 5,
    poleHeight: 7.5,
    arm: 1.8,
    pole: 0x6a6e75,
    head: 0x3d4045,
    lens: 0xf3efd9,
  },
} as const;

/**
 * The road surfaces at Balanced and High (`roadSurfaces` in VISUAL_FEATURES,
 * M5.5-07, ported from Slop New York's asphalt, sidewalk and paint):
 * road-materials.ts. The asphalt takes each road type's `ROADS.surface`
 * colour as its mean, the sidewalk flags `ROADS.sidewalks.top` and the kerbs
 * `ROADS.sidewalks.kerb`, and the bridges and portals their own colours in
 * `ROADS.bridges` and `ROADS.portals`. Low keeps those colours flat.
 * Lengths are metres. Colours are sRGB hex.
 */
export const ROAD_LOOK = {
  /**
   * Wear along the wheel tracks: lanes `lane` metres wide, a slot (M5.6-03),
   * laid out from the centre line, or from a median's edge, each with two tracks `track` metres either side of its
   * middle, `trackWidth` wide, darkened by `trackDarken` and smoothed to
   * `trackRoughness`, and an oil stain `oilWidth` wide down its middle,
   * darkened by `oilDarken`.
   */
  wheels: { lane: 3, track: 0.9, trackWidth: 0.55, trackDarken: 0.1, trackRoughness: 0.5, oilWidth: 0.7, oilDarken: 0.12 },
  /** How much of the road type's own tint the asphalt keeps: asphalt is a neutral grey whatever tint the flat look gave it. */
  tint: 0.3,
  /** How much of its red or green a bus or bike lane keeps (M6-02): most of it, dulled a little, since the light above Low brings colours out. */
  sideLaneTint: 0.7,
  /** Peak-to-peak variation in linear asphalt brightness over the wear grid (about 22 m). */
  asphaltToneRange: 0.32,
  /** Roughness of open asphalt, and of the tar in sealed cracks and round patches. */
  roughness: { asphalt: 0.62, tar: 0.45 },
  /**
   * Paint: each segment's markings lose a share of their paint between
   * `least` and `most`, picked by a hash of the segment's id, so streets
   * vary with no state. Highways and their ramps have their own, newer
   * paint (thermoplastic, renewed more often), so they wear less. Where
   * paint is lost the asphalt `fadeTo` shows through. Lit at Balanced and
   * High, with `roughness`.
   */
  paintWear: {
    street: { least: 0.15, most: 0.65 },
    avenue: { least: 0.2, most: 0.6 },
    oneWay: { least: 0.15, most: 0.65 },
    highway: { least: 0.05, most: 0.3 },
    highwayRamp: { least: 0.05, most: 0.35 },
    largeAvenue: { least: 0.2, most: 0.6 },
    oneWay3: { least: 0.15, most: 0.65 },
    highwayOneWay: { least: 0.05, most: 0.3 },
    // A ring's lane lines take every car turning in and out, as an avenue's do.
    roundabout1: { least: 0.2, most: 0.6 },
    roundabout2: { least: 0.2, most: 0.6 },
    roundabout3: { least: 0.2, most: 0.6 },
  } as Readonly<Record<string, { least: number; most: number }>>,
  paintWearDefault: { least: 0.15, most: 0.6 },
  paint: { fadeTo: 0x5b5d60, roughness: 0.6 },
  /**
   * Sidewalks: concrete flags `flag` metres square with tooled joints. The
   * kerb's top is the strip of the sidewalk's top within `kerbTop` of its
   * width from the kerb's edge, from 1.5 m to 2.5 m wide a sidewalk that is
   * 0.15 m to 0.25 m, and kerb stones are `kerbStone` metres long.
   */
  sidewalk: { flag: 1.524, kerbTop: 0.1, kerbStone: 0.91, roughness: { flags: 0.9, kerb: 0.8 } },
  /**
   * Concrete of bridges, elevated decks, their piers and the tunnel
   * portals: formwork lifts `lift` metres high and panels `panel` metres
   * long, with rain stains running down, `roughness`. The railing's top is
   * a galvanised steel rail, `rail`, with its own finish.
   */
  concrete: { lift: 1.2, panel: 3, roughness: 0.88 },
  rail: { colour: 0x8f969d, roughness: 0.45, metalness: 0.6 },
} as const;

/**
 * How the road tool draws its previews. Colours are sRGB hex. The preview
 * is drawn over the terrain, not into it, so a hill cannot hide it.
 */
export const ROAD_PREVIEW = {
  colours: {
    /** A road the sim would build. */
    ok: 0x4da3ff,
    /** A road the sim would refuse. */
    refused: 0xe0453a,
    /** Sent, waiting for the sim. */
    pending: 0x7ea6d6,
    /** Where the road would meet another. */
    junction: 0xffe833,
    /** The part of a road that would be a bridge. */
    bridge: 0xb48cff,
    /** A road the bulldoze tool would remove (issue M1-13). */
    bulldoze: 0xff8a1f,
    /** A route the debug panel's route tool found (issue M1-15). */
    route: 0x2ee06f,
    /** The outline of a block the debug panel's block overlay shows (issue M1-18). */
    block: 0xff4fd8,
    /** The marks across a ramp where it starts and lands (M5-08). */
    ramp: 0x3ee6c4,
    /** A tunnel's mouth, where the road meets the ground (M5-08). */
    mouth: 0xff9a2e,
    /** The arrows along a one-way of a pair being drawn, the way it runs (M5.6-10). */
    arrow: 0xffffff,
  },
  /**
   * The pillars under a road drawn above the ground (M5-08), at most a pier
   * spacing apart as the built road's: none where the deck is less than
   * `minHeight` metres up; `widthShare` of the road's half width across,
   * `thickness` metres along it, and the deck's colour times `shade`.
   */
  pillar: { minHeight: 1.5, widthShare: 0.7, thickness: 1.6, shade: 0.45 },
  /**
   * A road drawn below the ground (M5-08): its edges as dashes `dash` metres
   * long with `gap` between, each `edge` wide, and its mouth an upright
   * frame `scale` times the road's half width across, `height` metres tall
   * with posts and lintel `post` metres thick.
   */
  tunnel: { dash: 6, gap: 4, edge: 1.5, mouth: { height: 6, post: 1.2, scale: 1.25 } },
  /** The arrows along a one-way of a pair being drawn (M5.6-10): one every `spacing` metres, at least one, each `length` metres long and `widthShare` of the road wide, `lift` metres over it. */
  arrow: { spacing: 30, length: 6, widthShare: 0.5, lift: 0.15 },
  /** The lines between a road's lanes on a preview on the ground (M5.6-07): `width` metres wide, `lift` metres over the strip, in the arrows' colour. */
  laneLine: { width: 0.3, lift: 0.12 },
  /** The marks across a ramp where it starts and lands (M5-08): `depth` metres along it, `widthScale` times the road's width, `lift` metres over it. */
  rampMark: { depth: 3, widthScale: 1.5, lift: 0.15 },
  /** The bridge strip: width as a share of the road's, and extra height over the strip. */
  bridgeScale: 0.6,
  bridgeLift: 0.05,
  /** 0.72 until M5.5-17: at that the junction's yellow and the tunnel mouth's orange did not stand apart from the sand at the shore. */
  opacity: 0.85,
  /** Metres above the ground. */
  lift: 0.6,
  /** Most pieces a curved preview is cut into, so a very tight refused curve stays cheap. */
  maxCurvePieces: 400,
  /** Junction markers: radius as a share of the road width, sides, and extra height. */
  junctionScale: 0.75,
  junctionSides: 20,
  junctionLift: 0.1,
} as const;

/**
 * How the plans are drawn (M5-04): each planned road, upgrade and removal
 * as a dashed outline at the width it would have, over a faint fill so a
 * plan still reads at district zoom, where a dash is under a pixel wide.
 * Planned roads and upgrades take a colour of their own; removals the
 * bulldoze orange. Colours are sRGB hex. Lengths are metres.
 */
export const PLAN_OUTLINES = {
  colours: {
    /** A planned road, or the road an upgrade would make. */
    road: 0x73e3ff,
    /** A road or building a plan removes: the bulldozer's orange. */
    remove: 0xff8a1f,
    /** An item picked in the plan panel for a build of part of the plan (M5-05). */
    selected: 0xffe14d,
  },
  /** Each dash and the gap after it, along the outline. */
  dash: 7,
  gap: 4,
  /** How wide a dash is drawn. */
  lineWidth: 1.4,
  /** Over the ground, under the road preview's strips, so a road being drawn over a plan reads on top. */
  lift: 0.5,
  lineOpacity: 0.95,
  fillOpacity: 0.22,
  /** The outline follows a curve in pieces no longer than this. */
  sampleStep: 4,
  /** How far outside an item, in CSS pixels, a click or drag still picks it in the plan panel (M5-05). */
  pickPixels: 6,
} as const;

/** The road tool's snap markers. Sizes are CSS pixels on screen, turned into metres at the cursor. */
export const SNAP_MARKS = {
  colours: {
    /** Caught an existing node. */
    node: 0xffe833,
    /** Caught a point on an existing segment. */
    segment: 0x3fe0c5,
    /** An angle guide line from the start. */
    angle: 0xffffff,
    /** The right-angle marker. */
    square: 0xffffff,
    /** Caught the terrain grid. */
    grid: 0x98c8ff,
    /** A guide line from a nearby node, faint blue. */
    line: 0x8fc7ff,
    /** A parallel offset beside a road, and the gap it measures. */
    offset: 0xff9a3a,
    /** Where water or steep ground cuts a street of the grid tool's preview (issue M1-21). */
    cut: 0xff5a4a,
    /** Caught a corner or edge of zoned cells, and the cell edges it came from (issue M2-08). */
    cell: 0xff7ad9,
  },
  opacity: 0.95,
  /** Metres above the ground, over the road preview. */
  lift: 0.9,
  nodeRingPx: { inner: 10, outer: 15 },
  segmentDiamondPx: 13,
  /** The guide line runs from the start this far past the cursor. */
  guideOvershootPx: 120,
  guideWidthPx: 1.5,
  squarePx: 26,
  squareWidthPx: 3,
  gridCrossPx: 7,
  gridWidthPx: 2,
  /** Ground samples along a guide line at most this far apart, metres. */
  sampleStep: 8,
} as const;

/**
 * The marks on each outside connection (issue M1-16): a disc with an arrow
 * pointing into the map, on the edge node. Sizes are CSS pixels on screen,
 * turned into metres where each mark stands, so a connection is as easy to
 * find from the city band as from the street.
 */
export const CONNECTION_MARKS = {
  /** The disc, a road-sign blue, and the arrow on it. */
  disc: 0x1f6fd1,
  arrow: 0xffffff,
  opacity: 0.95,
  /** Metres above the ground, over the roads. */
  lift: 1.2,
  discPx: 15,
  discSides: 28,
  /** The arrow's length and width, and its stroke. */
  arrowPx: 16,
  arrowWidthPx: 14,
  arrowStrokePx: 3.5,
} as const;

/**
 * The contrast check on the tool previews and marks (M5.5-17,
 * test/mark-contrast.test.ts). Each mark, laid over asphalt, sidewalk,
 * grass, sand and water at its opacity, must differ from the bare ground by
 * at least `least` in OKLab, a perceptual colour space where 0.02 is about
 * the least an eye tells apart and 0.1 a plain difference. Each ground is
 * taken lit at `sun` and at `shade`, shares of its colour in linear light,
 * as bounds: in the look lab's shore and house street pictures (#670) flat
 * meadow in the sun drew at 0.7 to 0.8 of its colour at Low and Balanced,
 * and ground in a building's shadow well under half. A scale stands in for
 * the tone mapping and grade the ground goes through at Balanced and High,
 * which the marks drawn over them do not. `faint` marks stand back on
 * purpose and are held to half of `least`: the hover over a lot, the faint
 * guide lines from nearby nodes, and each mark at its dimmed opacity, sent
 * and waiting for the sim, or behind a building (the route). A plan's fill
 * is a wash under its dashes and is not checked; its dashes are.
 */
export const MARK_CONTRAST = {
  least: 0.1,
  light: { sun: 1, shade: 0.3 },
  faint: [
    "BUILDING_MARKS.hover",
    "SNAP_MARKS.line",
    "ROAD_PREVIEW.pending",
    "ZONE_PREVIEW.pending",
    "LANDMARK_PREVIEW.pending",
    "BUILDING_MARKS.pending",
    "ROUTE_LINE.hidden",
  ],
} as const;

/** The graphics presets, cheapest first. Presentation only: no preset changes the sim. */
export const PRESETS = ["low", "balanced", "high"] as const;
export type Preset = (typeof PRESETS)[number];

/** The preset a player gets when nothing else decides. */
export const DEFAULT_PRESET: Preset = "balanced";

/** The renderer's backend: WebGPU, or the WebGL 2 fallback. */
export type Backend = "webgpu" | "webgl2";

/**
 * A visual feature's entry: the cheapest preset that turns it on, or that
 * and `webgpu: true` for a feature only the WebGPU backend draws (M5.5-01),
 * which is off on the WebGL 2 fallback whatever the preset.
 */
export type FeatureEntry = Preset | { preset: Preset; webgpu: true };

/**
 * Every visual feature and the cheapest preset that turns it on. A preset
 * draws a feature when it is this one or a later one in `PRESETS`, and on
 * the WebGL 2 fallback only if the feature does not need WebGPU. A new
 * feature goes in this list, so nothing costly lands in Low by accident.
 */
export const VISUAL_FEATURES = {
  /** Terrain chunks with their levels of detail, and the water plane. */
  terrain: "low",
  /** Road surfaces, bridges, and the city band's lines. */
  roads: "low",
  /** Lane markings, one-way arrows and zebra crossings, in the street and low district bands, and the chevrons in a ramp's gore (#828), flat paint at every preset. */
  roadMarkings: "low",
  /** Rounded kerbs and tapers where roads meet. */
  roadKerbs: "low",
  /**
   * Traffic lights and yield signs at junctions, and street lights along the roads (issue 151), in the street band.
   * Where the materials are physically based (`physicalMaterials`) each part takes its own finish from
   * `STREET_PROPS.finishes`, painted or galvanised metal and glass (M5.5-10); Low draws them as before.
   */
  roadProps: "low",
  /**
   * Street trees along the sidewalks of streets and avenues (`STREET_PROPS.trees`, M5.5-10), from the canopy trees'
   * model, clear of junctions, crossings, drives and the street lights, by a hash of the seed and the segment.
   */
  streetTrees: "balanced",
  /**
   * The island in a closed ring of roundabout road (`ROADS.islands`, M5.6-17) in the grass look of a verge, with trees
   * on a large one, by a hash of the seed and the ring: the road surfaces' and the street trees' switches. Low draws
   * the island as flat grass behind its kerb, with no trees.
   */
  ringIslands: "balanced",
  /** Fire hydrants on the sidewalks (`STREET_PROPS.hydrants`, M5.5-10), in the street band. */
  hydrants: "balanced",
  /**
   * Cars parked on drives and in parking bays, and along the kerb where a road has room beside its traffic, a share
   * of the spaces by a hash of the seed and the lot or segment (`STREET_PROPS.parked`, M5.5-10), in the street band.
   * Decoration: they come from the lots and the roads, not from the traffic.
   */
  parkedCars: "balanced",
  /** A bus stop's shelter beside its sign (`BUS_STOPS`, M6-05). Low draws the sign alone, which every preset has. */
  busShelters: "balanced",
  /** Street trees closer together and a larger share of the spaces parked (`STREET_PROPS`'s `high` figures, M5.5-10). */
  denseProps: "high",
  /**
   * Every car, parked or driving, drawn as a body, a glasshouse and wheels, with paint and glass that take the sky's
   * light (`CAR_LOOK`, M5.5-10, ported from Slop New York). Low keeps the traffic's flat two-box cars.
   */
  carPaint: "balanced",
  /**
   * Worn asphalt with wheel tracks, patches and cracks, paint that fades by a hash of its segment, concrete sidewalk
   * flags with kerbs, and bridges, piers and tunnel portals in weathered concrete (`ROAD_LOOK`, M5.5-07, ported from
   * Slop New York). Low keeps the roads' flat colours.
   */
  roadSurfaces: "balanced",
  /** "BUS" in the bus lanes, a bicycle in the bike lanes and the lines beside both, in the street band (`ROADS.sideLanes`, M6-02). Low draws the lanes' colours alone. */
  laneMarks: "balanced",
  /** Decorative trees near the camera, and the canopy colour further out. */
  trees: "low",
  /** Grass tufts near the camera. */
  grass: "low",
  /** The terrain's cover picked from height, slope and distance to the water: sand at the shore, meadow, scrub on gentle slopes and rock on steep ones, and the grass tufts in the meadow's greens (`GROUND_COVER`, M5.5-08). */
  groundCover: "balanced",
  /** Trees with bark and a canopy of leaf cards, in three levels of detail, in place of the low-poly trees (`CANOPY_TREES`, M5.5-08, ported from Slop New York). */
  canopyTrees: "balanced",
  /** Buildings as instanced meshes from the theme's generators near the camera, boxes further out and flat blocks in the city band (issue M2-13). */
  buildings: "low",
  /**
   * The ground of every lot in the street band, part of its building's model (`BUILDINGS.ground`, M5.5-09): a lawn,
   * drive and path round a house, asphalt with painted bays for shops and offices, a concrete yard for a factory, a
   * paved plaza round a tower, and grass verges along the sidewalk. Flat colours at Low.
   */
  lotGround: "low",
  /** Fences and hedges round house and townhome yards, part of the full model, which Low draws without them (M5.5-09). */
  yardDetail: "balanced",
  /**
   * Shopfronts on commercial and mixed ground floors (M5.5-11, ported from Slop New York): canvas awnings and sign
   * boards, each shop's colours and its sign's shape from a hash of the building and the shop and the theme's
   * `shopfronts` palette, and no words (`FACADES.shop`). Part of the full model with the fences and hedges, so
   * Low draws the model without them: at the same preset as `yardDetail`, whose draw range they share. Nothing
   * reads this entry: `yardDetail` switches both, and a test holds the two equal.
   */
  shopfronts: "balanced",
  /** One to three trees in each house's yard, from the canopy trees' model, by a hash of the seed and the building's id (M5.5-09). */
  yardTrees: "balanced",
  /**
   * Facade shaders over the window pattern (`FACADES`, M5.5-11, ported from Slop New York): masonry walls with windows
   * set in under a head and over a sill, curtain walls and ribbons of glass with mullions and a spandrel at each floor,
   * shopfront glass in metal frames over a stall riser, and framed doors. Low keeps the flat window pattern.
   */
  facades: "balanced",
  /**
   * Wider tint palettes for shops, stores, offices, towers and factories: brick reds, sandstone and cream walls, and
   * dark green and blue glass (the theme's `palettes.json`, M5.5-12). Colours picked per building on the CPU, so they
   * cost no frame time. Nothing reads this entry: the palettes are the theme's data at every preset.
   */
  widerPalettes: "low",
  /**
   * Houses, plexes and townhomes in lap siding, brick or stucco under shingles or standing-seam metal, with painted
   * garage doors, and steps down from their porches and stoops (`BUILDING_MATERIALS`, M5.5-12). The steps are part of
   * the full model with the fences and the shopfronts, so they ride `yardDetail`'s draw range.
   */
  houseMaterials: "balanced",
  /**
   * Factories in ribbed metal cladding and roofing with roller doors and a loading dock on the yard, and tanks in
   * painted steel with welded seams (`BUILDING_MATERIALS`, M5.5-12). The docks ride `yardDetail`'s draw range.
   */
  industrialMaterials: "balanced",
  /** Rooms behind the glass, from the shader, varied by a hash of the building and the window, and never lit (`FACADES.rooms`, M5.5-11, ported from Slop New York). */
  rooms: "high",
  /**
   * Flat roofs in tan gravel, a white membrane in sheets or dark tar with patches, each building's by a hash of its id
   * and its family's weights in the theme's `roofs` (`BUILDING_PARTS.roofs`, M5.5-13). Low keeps the roof tint.
   */
  flatRoofs: "balanced",
  /**
   * A roof kit on every flat roof near the camera in the street band: mechanical units with fans, vents, a parapet
   * and skylights, placed by a hash of the building clear of the roof's edges and of what stands on it
   * (`BUILDING_PARTS.kits`, M5.5-13, from the vertical slice's). Faded in and out by distance, so none pops.
   */
  roofKits: "balanced",
  /**
   * Cornices, balconies and entrances on the buildings nearest the camera, following each wall's floors and window
   * bays (`BUILDING_PARTS.facade`, M5.5-13). Faded in and out by distance, so none pops. At Balanced since #760:
   * balconies are what tell flats from offices, and Balanced is the default.
   */
  facadeParts: "balanced",
  /** One fixed sun, lighting terrain, roads and trees from one side. */
  sunLight: "low",
  /** The atmospheric sky lights the scene from an environment baked from it once a switch, with the sun and the fill retuned to it (`LIGHTING.skyLit`, M5.5-05), in place of one flat fill. */
  skyLight: "balanced",
  /** Every lit surface drawn as a physically based material with its roughness and metalness, in place of Lambert (`MATERIALS` and the theme's `surfaces`, M5.5-05). */
  physicalMaterials: "balanced",
  /** The sun casts shadows in two cascades ahead of the camera, out to 800 m (`SHADOWS.cascades.balanced`, M5.5-05). */
  sunShadows: "balanced",
  /** A third, wider cascade, out to 2,400 m (`SHADOWS.cascades.high`). */
  longShadows: "high",
  /** The sky as a gradient from the atmospheric sky's colours: overhead, and at the horizon toward the sun and away from it (M5.5-03). */
  skyGradient: "low",
  /** Haze by distance from the camera and height above the ground, in the sky's horizon colour, on everything drawn (M5.5-03). */
  haze: "low",
  /** The atmospheric sky in place of the gradient, worked out for each pixel from the sun (M5.5-03, ported from Slop New York). */
  atmosphericSky: "balanced",
  /** Ambient occlusion over the frame, with a denoiser, from the depth and normals the scene pass writes (M5.5-04, ported from Slop New York). Overlays are drawn over it. */
  ambientOcclusion: "balanced",
  /** Filmic tone mapping of the frame's light, with `PIPELINE.exposure` (M5.5-04). Overlays keep their own colours. */
  toneMapping: "balanced",
  /** One colour grade before the tone mapping: contrast, saturation, cool shadows and warm highlights (M5.5-04, ported from Slop New York). Overlays keep their own colours. */
  colourGrade: "balanced",
  /** Bloom round the brightest of the frame's light (M5.5-04, ported from Slop New York). */
  bloom: "high",
  /**
   * Water tinted by its depth over the terrain, clearer near the shore, with a lighter band where it meets the shore and
   * a wake round each bridge pier, a small ripple and the sun's glint, lit by the sky's environment (`WATER`, M5.5-06,
   * ported from Slop New York). Low keeps the flat water.
   */
  waterMaterial: "balanced",
  /**
   * Clouds in the atmospheric sky, drifting on the wind, and their shadows: the sun's light on every lit surface dimmed
   * where a cloud stands between it and the sun, a pattern that drifts across the ground, buildings and water in every
   * band (`CLOUDS`, M5.5-15). They move with the motion clock and stand still with it.
   */
  clouds: "balanced",
  /**
   * Smoke from industrial stacks (none from storage tanks, #778), as a few soft rising puffs per source, within
   * `SMOKE.range` of the camera (`SMOKE`, M5.5-15), drifting on the wind with the motion clock.
   */
  smoke: "balanced",
  /** Canopy, yard and street trees that bend and flutter in the wind in the street band, in the vertex shader (`SWAY`, M5.5-15). */
  swayingTrees: "high",
  /** Wind waves on the water, moving with the motion clock, in place of Balanced's small ripple (`WATER.waves`, M5.5-06, ported from Slop New York). */
  waves: { preset: "high", webgpu: true },
  /**
   * Screen space reflections on water, glass and any smooth surface, as far as its roughness and metalness let it
   * reflect, with the sky's environment where the screen has nothing to reflect (`PIPELINE.reflections`, M5.5-06,
   * ported from Slop New York).
   */
  reflections: { preset: "high", webgpu: true },
} as const satisfies Record<string, FeatureEntry>;
export type VisualFeature = keyof typeof VISUAL_FEATURES;

/**
 * The wind that moves the clouds, the smoke and the trees (M5.5-15): one
 * fixed direction across the ground, x and z, of unit length. Real seconds
 * of the motion clock (render/motion-clock.ts), never game time.
 */
export const WIND = {
  direction: [0.92, 0.39],
} as const;

/**
 * The clouds (`clouds` in VISUAL_FEATURES, render/clouds.ts): one layer at
 * `height` metres, its cover from value noise of `cellMetres` a cell in
 * three octaves, drifting at `speed` metres a second. A point is under
 * cloud where the noise passes `cover`, blended over `softness` either way.
 * The sky draws them out to `fade.to` metres along the view, fading from
 * `fade.from`, so the far layer does not shimmer at the horizon. A lit
 * surface under a cloud, seen from the sun, takes `shadow` less of the
 * sun's direct light; the sky's light, which comes from every side, is not
 * dimmed. Colours are linear, in the sky's output range.
 */
export const CLOUDS = {
  height: 2200,
  cellMetres: 1700,
  cover: 0.56,
  softness: 0.13,
  speed: 9,
  opacity: 0.9,
  fade: { from: 14_000, to: 42_000 },
  shadow: 0.42,
  lit: [0.97, 0.97, 0.98],
  shade: [0.62, 0.66, 0.74],
} as const;

/**
 * The trailers and shipping containers in industrial yards (M5.7-16, render/yard-goods.ts): a building stands
 * `trailersPerLoad` trailers and `containersPerLoad` containers for each truck load a day it ships and takes in
 * (protocol/freight.ts), up to the spots its model names, a dice of its own deciding the last one. Built in chunks
 * within `buildWithin` metres of the camera and drawn within `drawWithin`, in the street band only, at every preset.
 * A trailer is a white box on dark wheels; a container takes one of `containerPaints`. Colours are sRGB. The rates
 * are a look, not a figure anything reads: a 40-foot trailer stands about half a day at a dock, and a yard keeps
 * about half a day's boxes.
 */
export const YARD_LOOK = {
  trailersPerLoad: 0.5,
  containersPerLoad: 0.6,
  buildWithin: 650,
  drawWithin: 500,
  redrawEvery: 20,
  trailer: { body: 0xe8e8e4, frame: 0x2b2b2d, paints: [0xe8e8e4, 0xd9dde2, 0xc9372c, 0x2f5d8c, 0xf0f0ec] },
  containerPaints: [0xb03a2e, 0x2e6f9e, 0x3f7f3a, 0xd08a2c, 0x7a7d82, 0x8c3b6e, 0xc8c3b4, 0x1f4e79],
} as const;

/**
 * The smoke and steam (`smoke` in VISUAL_FEATURES, render/smoke.ts): each
 * source the industrial models name (theme/model.ts, `smokeSpots`) gives
 * `puffs` soft puffs, each rising from it for `life` seconds of the motion
 * clock at `rise` metres a second, drifting `drift` metres a second down
 * the wind, wandering up to `scatter` metres a second to either side, and
 * swelling from `size.from` to `size.to` metres across as it thins out. Sources within `range` metres of the camera are drawn, the
 * nearest `most` of them; the layer looks again every `refresh` seconds or
 * when the camera moves `moved` metres. Colours are sRGB.
 */
export const SMOKE = {
  puffs: 14,
  life: 12,
  rise: 2.2,
  drift: 1.4,
  scatter: 0.35,
  size: { from: 2.5, to: 13 },
  opacity: { smoke: 0.38, steam: 0.5 },
  colour: { smoke: 0x8d8a86, steam: 0xf2f2f0 },
  range: 1600,
  most: 240,
  refresh: 2,
  moved: 120,
} as const;

/**
 * The trees' sway (`swayingTrees` in VISUAL_FEATURES, render/trees.ts):
 * the crown bends down the wind by up to `bend` metres at `height` metres
 * up, as the square of the height, back and forth over `period` seconds,
 * and each leaf card flutters `flutter` metres over `flutterPeriod`. Each
 * tree's phase comes from where it stands. Faded out between `fade.from`
 * and `fade.to` metres from the camera, the street band's reach.
 */
export const SWAY = {
  bend: 0.32,
  height: 14,
  period: 4.2,
  flutter: 0.05,
  flutterPeriod: 0.9,
  fade: { from: 220, to: 320 },
} as const;

/** Whether a feature is on, and if not, why: the preset is below its own, or it needs WebGPU and the backend is WebGL 2. */
export type FeatureState = "on" | "offAtPreset" | "offOnWebGL2";

/** What `entry` comes to at `preset` on `backend`. A feature below the preset says so first, whatever the backend. */
export function featureState(entry: FeatureEntry, preset: Preset, backend: Backend): FeatureState {
  const least = typeof entry === "string" ? entry : entry.preset;
  if (PRESETS.indexOf(preset) < PRESETS.indexOf(least)) return "offAtPreset";
  if (typeof entry !== "string" && entry.webgpu && backend !== "webgpu") return "offOnWebGL2";
  return "on";
}

/** True when `preset` draws `feature` on `backend`. */
export function featureOn(feature: VisualFeature, preset: Preset, backend: Backend): boolean {
  return featureState(VISUAL_FEATURES[feature], preset, backend) === "on";
}

/**
 * How many cars each preset draws in the street band (M5-19, PRD "Graphics
 * presets": fewer cars at Low). `share` is the cars drawn for each vehicle
 * on the roads in view: a segment carries its volume over its period, so at
 * any moment about `volume × seconds to cross ÷ period seconds` vehicles are
 * on it. Real traffic is sparse at street level (an avenue at 500 vehicles
 * an hour has one every 100 m), so a share above 1 thickens it until the
 * pattern reads, in proportion still. `most` caps the cars on screen, which
 * is what a big city meets.
 * `segments` is how many of the busiest segments in view the client asks the
 * sim which pairs of zones cross them, and `pairs` how many of those pairs
 * with pops it wants. Each `segmentTrips` question holds up the sim worker's
 * steps while it is answered (#489: about 1 s on the 500,000 city here), so
 * `segments` stays small. The pops on every pair picked come in one
 * `tripPopsMany` question of up to twice `pairs` pairs, which costs about
 * what one pair does (#541: 0.19 s for 40 pairs on the 500,000 city, where
 * 40 single questions took 4.9 s). A pair over that city's busiest highway
 * has 2 to 5 households, so the pairs are what let the view reach its
 * target there.
 */
export const CAR_COUNTS = {
  low: { share: 1, most: 120, segments: 2, pairs: 24 },
  balanced: { share: 2, most: 300, segments: 3, pairs: 48 },
  high: { share: 3, most: 600, segments: 4, pairs: 64 },
} as const satisfies Record<Preset, { share: number; most: number; segments: number; pairs: number }>;

/**
 * The cars on screen (M5-19). They run on a clock of their own, real seconds
 * from the page's frames, never the game's: at 1x a game day is 10 s, so a
 * car at game speed would cross the map in a tick. A car drives each road
 * at its congested speed in the period shown, the segment's length over the
 * traffic's time for it, times `carTimeScale`, at any speed but pause,
 * where the cars stand still.
 */
export const CARS = {
  /** Real metres a car covers for each metre the traffic's congested speed would take it in a second. */
  carTimeScale: 2,
  /** The period the cars drive in until a picker chooses another (PRD: the morning peak by default). */
  period: 0,
  /** Metres from the point the camera looks at that count as in view, roads, spawns and despawns, at the least: it grows with height. */
  viewRadius: 450,
  /** A car leaving the view this far past `viewRadius` is taken off, unless it is followed. */
  leaveMargin: 150,
  /** Real seconds the camera must hold still in the street band before the client asks the sim about the view. */
  settleSeconds: 0.6,
  /** A settled view this far, in metres, from the one last asked about is asked about again. */
  askAgainMetres: 200,
  /** Most cars one pop shows as at once: a pop of 80 people is a few cars, not 80. */
  mostPerPop: 3,
  /** Pops asked for on each pair, of at most the sim's TRIP_POPS_LIMIT. */
  popsPerPair: 20,
  /** Most cars spawned in one frame, so a new view fills over a few frames. */
  spawnsPerFrame: 12,
  /** Milliseconds of a frame spawning may take, past its first car: on the 500,000 city a route takes about 3 ms to work out (#489). */
  spawnBudgetMs: 4,
  /** Metres between points of a car's path, straight or curved, so it keeps to the ground between nodes. */
  pathStep: 6,
  /** A piece of a car's trip shorter than this, in metres, is a meeting of two legs at a node, not road driven. */
  leastPiece: 1,
  /** Metres between points of a car's turn through a junction. */
  turnStep: 1.5,
  /** A turn's curve leaves and arrives along the roads, its handles this share of the gap between them. */
  turnHandle: 0.45,
  /** Metres a second squared of sideways pull a car takes a turn at, at the traffic's speeds: sqrt(grip × radius) times `carTimeScale` is its speed. */
  turnGrip: 3,
  /** Two roads meeting closer to straight than this (the cosine of the angle between them) are a straight run: the car changes lane along the next road. */
  straightCos: 0.94,
  /** Metres of road a lane change takes, at most half the road. */
  laneChangeMetres: 40,
  /** Metres each side of the node over which a car rounds the bend where a taper meets the road it widens into (#1007). */
  taperRound: 6,
  /** Real metres a second squared a car speeds up at, and brakes at. Real, so at `carTimeScale` 2 about four times a real car's. */
  accel: 8,
  brake: 14,
  /** Real seconds of gap a car keeps behind the car ahead in its lane, past `minGap`. */
  headway: 0.7,
  /** Real seconds over which a car closes or opens the gap to the one it keeps. */
  relax: 1,
  /** Real seconds a car held near still behind another waits before it drives on regardless. */
  mostWait: 4,
  /** Metres between a car's back and the nose of the car behind when stopped. */
  minGap: 2.5,
  /** Metres ahead a car looks for a car in its lane. */
  lookAhead: 60,
  /** Metres sideways two cars may be apart and be in one lane. */
  laneTolerance: 1.4,
  /** Metres before a junction's stop line within which a car joins its turn there. */
  junctionApproach: 30,
  /** How far before the stop line a car on a main road counts as coming, for the cars that yield to it (M6-25), metres: what it drives while one of them starts off and gets across. */
  mainRoadApproach: 80,
  /** Metres short of the stop line a held car stops, past half its length. */
  stopShort: 1,
  /** Real seconds a car held at a junction waits before it goes regardless, so no junction stops for good. */
  junctionMostWait: 20,
  /** Two roads at a junction this close to straight across (cosine below the negative of this) share a phase: a green at signals, a turn at yield signs. */
  signalOppositeCos: 0.85,
  /** Real seconds of green, amber and all-red in each phase of a signal junction. */
  signalGreen: 9,
  signalAmber: 2,
  signalAllRed: 1,
  /** A car spawns no nearer than this, in metres, to a car on screen. */
  spawnClear: 9,
  /** Camera height, metres, at and above which no cars are drawn. */
  highest: 900,
  /** Camera height, metres, above which the cars fade out towards `highest`. */
  fadeFrom: 700,
  /** Metres of view radius for each metre of camera height, between `viewRadius` and `mostViewRadius`. */
  radiusPerHeight: 1,
  mostViewRadius: 1000,
  /** Real seconds after the answer about a new view, a new place or period, in which its cars come in anywhere along their routes in it. Past them, or once the view carries its target, cars set out from their lots or come in at its edge (#643). */
  fillSeconds: 3,
  /**
   * With the motion clock standing still (render/motion-clock.ts, M5.5-01),
   * the spawn tries each answer gives a view, per car of its target. A try
   * places a car or finds no clear place for it; once they are spent no car
   * comes in, so a still view keeps its cars and draws the same picture
   * twice. Four is enough for a view at its target to fill.
   */
  frozenTriesPerCar: 4,
  /** Once the view is full a car whose lot is out of view comes in at one of the first this many points of its path in view, so cars on one route do not stack. */
  entryPoints: 8,
  /** Most real seconds the cars move on in one frame: after a hidden tab they go on, not jump. */
  mostSecondsPerFrame: 0.25,
  /** Seconds to wait for the sim's answer to a question before asking about the view again. */
  answerSeconds: 30,
  /** How far, in metres, a car's path may be from a lot's front to start or end there. */
  attachRadius: 120,
  /** Height of a car's body above the road, metres, so it does not sink into it. */
  lift: 0.15,
  /** The models, instanced one mesh each: length, width and height in metres, and their share of the cars. */
  models: [
    { name: "sedan", length: 4.6, width: 1.8, height: 1.4, share: 0.55 },
    { name: "suv", length: 4.8, width: 1.9, height: 1.8, share: 0.3 },
    { name: "van", length: 5.4, width: 2.0, height: 2.3, share: 0.15 },
  ],
  /** Screen pixels around a car a click still picks it within. */
  pickPixels: 10,
  /**
   * A road over capacity drawn as a queue (M5.7-04, #946). Spread evenly
   * over a three hour peak, the trips on a two-lane street at 150% of
   * capacity are about four cars per 100 m each way, where a real queue is
   * about 14 per 100 m in each lane. From 100% of capacity upward the cars
   * drawn on each way of a road rise from that even spread toward a full
   * queue by `curve`, each standing for a real pop's trip. Where the trips
   * given run out the queue stays short.
   */
  queue: {
    /** Cars per 100 m in each lane of a full queue: a car's length and the gap behind it, about 7 m. */
    perHundredMetres: 14,
    /** The share of the way from the even spread to a full queue drawn at each load (volume over capacity), straight between the points: none at 100%, all at 300%. */
    curve: [
      [1, 0],
      [1.5, 0.45],
      [2, 0.75],
      [3, 1],
    ],
    /**
     * A way under capacity that the jams ahead slow (M5.7-12, the sim's
     * spill) is drawn as a queue too, from `TRAFFIC_SCALE.spill.least`
     * seconds of delay up, at the load of a road over capacity by a whole
     * capacity for each `spillSeconds` of it: the sim hands back 60 s for
     * each whole capacity a bottleneck is over, so a feeder that takes all
     * of it queues about as the bottleneck does, less by distance.
     */
    spillSeconds: 60,
    /** Most share of the preset's cap on drawn cars that queues take, filled first, worst load first. The cap does not rise. */
    share: 0.6,
    /** Most real metres a second any drawn car drives at least, so a road at three times capacity does not crawl at walking pace: the gap and junction rules make the queue stop and go. */
    leastSpeed: 5,
    /** Metres along its lane a car coming into a queue keeps from the car in front or behind, nose to nose: a car's length and the least gap, about 100 m over `perHundredMetres`. */
    clear: 7.2,
    /** Metres between the places a filling queue tries for its next car, back from its head. */
    step: 1.5,
    /** Cars a filling queue finds no room for before it is taken as full until the view is asked about again. */
    misses: 3,
    /** Most cars that came into a queue still on screen, anywhere, over its cars: the cars that have driven off it do not take the cap from the roads under capacity. */
    carry: 1.25,
    /** Real seconds before a queue whose start was taken is tried again, so a jammed queue costs no frame time. */
    rest: 0.5,
  },
} as const;

/**
 * The people on foot drawn at each preset (M6-15): at most `most`, and of
 * each trip's people those out walking at once, `share` times over. A
 * trip's people set out evenly through the period and are out for as long as
 * the walk takes, and the sim counts a commute and a trip to the shops and
 * none of a day's other walks, so drawn one for one a village of 600 has
 * one person out. Never more are drawn than are on the trip in the period.
 * None at Low.
 */
export const WALKER_COUNTS = {
  low: { share: 0, most: 0 },
  balanced: { share: 12, most: 200 },
  high: { share: 24, most: 400 },
} as const satisfies Record<Preset, { share: number; most: number }>;

/**
 * The people on the sidewalks (M6-15, PRD "Pedestrians"), in the street
 * band only. Like the cars they run on the motion clock, not the game's.
 */
export const WALKERS = {
  /** Metres from the point the camera looks at that people are asked for and drawn within, and how far past it one walks before it is taken off. */
  viewRadius: 350,
  leaveMargin: 60,
  /** Picks asked of the sim for a view (`zoneWalks`), each standing for the same number of people. */
  picks: 800,
  /** Real seconds the camera must hold still before the client asks, metres it moves before a settled view is asked about again, and real seconds at least between asking about one view as the city changes. */
  settleSeconds: 0.6,
  askAgainMetres: 100,
  askAgainSeconds: 30,
  /** Seconds to wait for the sim's answer before asking again. */
  answerSeconds: 30,
  /** Most figures one pop shows as at once: a pop of 80 people is a few, not 80. */
  mostPerPop: 3,
  /** How much faster than the sim's walking speed they are drawn, so a street looks busy without looking hurried; each keeps a pace this share either way of it. */
  timeScale: 1.2,
  paceSpread: 0.15,
  /** Milliseconds of a frame finding their ways may take, past the first, and the most tried in a frame. */
  spawnBudgetMs: 2,
  triesPerFrame: 40,
  /** The most road ends a search for a way looks at. */
  searchMost: 4000,
  /** What the search adds, in metres, for rounding a corner, and for crossing a road on top of its width: a walker crosses no more than they need to. */
  cornerMetres: 4,
  crossingMetres: 12,
  /** Metres between points of a path along a road, and round a corner. */
  pathStep: 6,
  cornerStep: 1.2,
  /** Metres either side of the corner on the outside of a bend that they round it over. */
  outerCorner: 2,
  /** Metres past a junction's cut a road with no zebra is crossed at. */
  pastCut: 2,
  /** Where across a sidewalk they walk, shares of its width from the kerb: past the street trees and lights. Beside a bus shelter they pass on its kerb side. On a road with no sidewalk they walk `shoulder` metres past its edge. */
  across: { from: 0.42, to: 0.88, pastShelter: 0.36, shoulder: 0.8 },
  /** Metres a step takes: the two poses change over every half of one. */
  step: 0.75,
  /** A figure's height in metres, and how much a person's own varies either way, as a share. */
  height: 1.74,
  heightSpread: 0.07,
  /** Screen pixels round a figure a click still picks it within. */
  pickPixels: 9,
} as const;

/**
 * The people on bikes drawn in the street band (M6-16), by preset: each
 * ride out at once is drawn `share` times over, the same share as the walks,
 * and at most `most` are on screen. That is fewer than the people on foot: a
 * bike and its rider have about twice a walker's triangles, and the street
 * band is near its budget.
 */
export const CYCLIST_COUNTS = {
  low: { share: 0, most: 0 },
  balanced: { share: 12, most: 70 },
  high: { share: 24, most: 140 },
} as const satisfies Record<Preset, { share: number; most: number }>;

/** How cyclists are found, moved and drawn (M6-16, cars/cyclists.ts). The fields a walker has too mean what they do there (`WALKERS`). */
export const CYCLISTS = {
  viewRadius: 350,
  leaveMargin: 60,
  /** Picks asked of the sim for a view (`pairRides`): each has a way to find over up to `longestRideMetres` of streets, a few milliseconds on a big city. */
  picks: 300,
  settleSeconds: 0.6,
  askAgainMetres: 100,
  askAgainSeconds: 30,
  answerSeconds: 30,
  mostPerPop: 3,
  spawnBudgetMs: 2,
  triesPerFrame: 40,
  /** How much further a way through the streets is than the straight line, about, and how far off that line, as a share of its length, it may pass: what is taken into account before the way is found. */
  detour: 1.3,
  astray: 0.3,
  /** How much faster than the sim's cycling speed they are drawn. The cars are drawn at twice theirs (`CARS.carTimeScale`) and the people on foot at 1.2 times. */
  timeScale: 1.5,
  /** Real metres a second squared they speed up and brake at. */
  accel: 2.5,
  brake: 6,
  /** A bike's length and its handlebar's width, metres. */
  length: 1.8,
  width: 0.56,
  /** Metres from the edge of the road, or of the lane beside the parked cars, to the bike's middle where there is no bike lane. A car in the middle of a 3 m lane passes it there with a few centimetres to spare. */
  fromEdge: 0.2,
  /** Metres a turn of the pedals takes it: the two poses change over every half of one. */
  pedalTurn: 5,
  /** The head's height, metres: what a click is measured to. */
  height: 1.75,
  pickPixels: 10,
  /** Where a bike's way and another vehicle's cross in a junction: metres kept clear of the crossing point past their widths, the real seconds one must be past it before the other comes, and how far ahead of the junction they look. One that has waited `GIVE_WAY.mostWait` goes, but waits up to `standing` for one that stands on the point. */
  crossing: { clear: 0.5, seconds: 0.4, ahead: 20, standing: 20 },
} as const;

/** A bike's model number, beside the cars' and trucks' `VEHICLE_MODELS`: it has no mesh in the car layer. */
export const BIKE_MODEL = -1;

/** How the people and the cars on screen give way to each other at a crossing (#1119, cars/give-way.ts). Metres and real seconds. */
export const GIVE_WAY = {
  /** From a crossing's middle line to its edge, where a car stops: half a zebra's depth. */
  halfWidth: ROADS.crossings.length / 2,
  /** A car's front or back this near the line is on the crossing. */
  clear: 0.6,
  /** Someone this near the middle of a car's lane is in its way: half a truck's width and room to pass. */
  lane: 1.9,
  /** Past its stopping distance, how far ahead a car looks for people. */
  notice: 8,
  /** The share of its full braking a car may be asked for by someone stepping out. */
  gentle: 0.6,
  /** A car held this long for people takes its turn. */
  mostWait: 5,
  /** How far ahead on its way a bus is looked for, and the real seconds someone wants to be out of its lane before it. */
  busAhead: 250,
  busRoom: 1,
  /** A road too wide to cross in one red is started on in the first seconds of it. */
  freshRed: 4,
  /** Someone waiting stands this far back from the kerb, and each one after them this much further. */
  kerb: 0.3,
  spacing: 0.7,
  /** The most that wait one behind another: the rest stand among them. */
  deep: 6,
} as const;

/**
 * The trucks on screen (M5.7-15, PRD "Trucks"). A truck stands for a freight
 * trip as a car stands for a commute, and takes a place in the preset's cap
 * on drawn cars (`CAR_COUNTS`). Two models, each its share of the trucks:
 * a box truck, after a 26 ft box on a Freightliner M2 106 (about 10.4 m
 * long, 2.5 m wide and 3.8 m high), and a tractor with a 53 ft trailer, a
 * day cab after the Freightliner Cascadia (about 6.8 m long, 4 m high) and
 * the 16.2 m, 2.6 m wide, 4.1 m high trailer the US federal size rules
 * allow, coupled `coupling` metres over the tractor's back. The tractor and
 * trailer are drawn apart, the trailer following the path behind the
 * tractor, so the pair bends through a turn. A truck pulls away and brakes
 * more gently than a car: `accel` and `brake`, real metres a second
 * squared like `CARS.accel` and `CARS.brake`, about two fifths of a car's
 * pull and two thirds of its braking, as a loaded truck's are of a car's.
 * The gap rules space a truck by its whole length.
 */
export const TRUCKS = {
  models: [
    { name: "box truck", length: 10.4, width: 2.5, height: 3.8, share: 0.45 },
    { name: "tractor trailer", length: 21, width: 2.6, height: 4.1, share: 0.55 },
  ],
  /** The tractor and the trailer of the tractor trailer, drawn apart: length, width and height in metres. */
  tractor: { length: 6.8, width: 2.5, height: 4 },
  trailer: { length: 16.2, width: 2.6, height: 4.1 },
  accel: 3.2,
  brake: 9,
} as const;

/** By a drawn vehicle's model: the cars' `CARS.models`, then the trucks' `TRUCKS.models`. Its length, metres, and how hard it speeds up and brakes. */
export const VEHICLE_MODELS: readonly { name: string; length: number; accel: number; brake: number; truck: boolean }[] = [
  ...CARS.models.map((m) => ({ name: m.name, length: m.length, accel: CARS.accel, brake: CARS.brake, truck: false })),
  ...TRUCKS.models.map((m) => ({ name: m.name, length: m.length, accel: TRUCKS.accel, brake: TRUCKS.brake, truck: true })),
];

/** The model index of truck model `k` of `TRUCKS.models`. */
export const TRUCK_MODEL = CARS.models.length;
/** The tractor trailer's model, drawn as a tractor and a trailer apart. */
export const TRACTOR_TRAILER = TRUCK_MODEL + TRUCKS.models.findIndex((m) => m.name === "tractor trailer");
/** The trailer's mesh in the car layer, after one for each of `VEHICLE_MODELS`, a tractor trailer's being its tractor's. */
export const TRAILER_MESH = VEHICLE_MODELS.length;
/** Half the length of the longest car, metres: how much room a car about to come in is given before its model is drawn. */
export const LONGEST_CAR_HALF = Math.max(...CARS.models.map((m) => m.length)) / 2;

/** The most buses drawn at each preset (M6-14): `street`, as buses in the street band, and `district`, as bars above it. Nearest the point looked at first. */
export const BUS_COUNTS = {
  low: { street: 24, district: 150 },
  balanced: { street: 60, district: 400 },
  high: { street: 120, district: 800 },
} as const satisfies Record<Preset, { street: number; district: number }>;

/**
 * The buses on screen (M6-14, cars/buses.ts). They run on the cars' clock, at
 * `CARS.carTimeScale` as cars do, and so do their waits at the stops. Metres
 * and real seconds.
 */
export const BUSES = {
  /** Real metres a second squared a bus speeds up and brakes at: gentler than a truck, for the people standing in it. */
  accel: 2.8,
  brake: 5,
  /** A bus stands with its nose this far past the stop's sign. */
  pastSign: 0.5,
  /** A bus stands no nearer its road's end than this, where the road is long enough. */
  fromEnd: 5,
  /** Where a line turns back at a stop, a bus drives on this far before it turns round. */
  turnAhead: 3,
  /** The share of its pace a bus gains or loses to get back to its even place among its line's, after a landing or a bus more. */
  catchUp: 0.25,
  /** Each way from its middle to the points of its path its two ends follow, so it bends through a turn as its axles do. */
  axle: 3.6,
  /** Drawn within this of the point looked at, or `radiusPerHeight` for each metre of camera height. */
  viewRadius: 1000,
  radiusPerHeight: 3,
  /** Most milliseconds a frame lays out paths for, past its first. */
  layoutBudgetMs: 3,
  /** On a bus station's lot (M6-24): real metres a second it drives at, and metres from a corner it starts and ends its turn. */
  yard: { speed: 8, round: 6.5 },
  /** The bar a bus is in the district band: its length, width and dark edge in CSS pixels, never shorter than a bus. */
  bar: { long: 15, wide: 6, edge: 1.5, edgeColour: 0x14191f, lift: 1 },
  /** The pointer picks a bus this share of its distance from the camera past its own size, and a bar within `pickPixels`. */
  pickGrow: 0.006,
  pickPixels: 10,
} as const;

/**
 * A route drawn on the roads (#619): a blue core on a white casing, like a
 * satnav's, with white chevrons pointing the way it is driven. Widths and
 * spacing are CSS pixels on screen, turned into metres at the car, so the
 * line reads the same at every zoom in the street band. Colours are sRGB hex.
 */
export const ROUTE_LINE = {
  coreColour: 0x2f7df6,
  casingColour: 0xffffff,
  arrowColour: 0xffffff,
  /** Width of the core, CSS pixels, and never less than `leastWidth` metres, nor more than `mostWidth`. */
  widthPx: 7,
  leastWidth: 1.2,
  mostWidth: 14,
  /** The casing's width over the core's. */
  casing: 1.45,
  /** CSS pixels between chevrons. */
  arrowEveryPx: 70,
  /** A chevron's size over the core's width, and its arms' thickness over its size. */
  arrowSize: 0.9,
  arrowThickness: 0.28,
  /** Metres the ribbon floats over the road surface, past the surface's own lift (ROADS.lift), so it is over the lane markings. */
  lift: 0.1,
  /** Opacity of the line where a building or a hill stands in front of it. */
  hiddenOpacity: 0.3,
  /** The line is built once per car, and again only when the scale at the car changes by this share; the part driven is hidden without a rebuild. */
  rebuildScale: 0.15,
} as const;

/**
 * Map pins (#619): a ball on a downward cone, over the car the panel shows
 * and over its origin and destination. Drawn through the buildings and the
 * terrain, so a pin is never hidden, and sized in CSS pixels on screen.
 * Colours are sRGB hex: the car's pin is the route's blue, so the two read as
 * one, the origin green and the destination red, as the panel's dots are.
 */
export const MAP_PINS = {
  car: 0x2f7df6,
  origin: 0x22c55e,
  destination: 0xd64545,
  /** The ball's inner dot. */
  dot: 0xffffff,
  /** Height from tip to the ball's top, CSS pixels. */
  heightPx: 40,
  /** Metres above the car's roof, or the lot's ground, that the tip stands. */
  carLift: 2.6,
  lotLift: 0.5,
} as const;

/**
 * The fixed daylight: one sun and one ambient light. No day and night cycle.
 * Colours are sRGB hex. `sun.direction` points from the scene towards the sun.
 * At Low the fill is one flat colour, `ambient.flat`. `sky` is the colour the
 * frame is cleared to, under the sky drawn over it (`SKY`), and the page's
 * behind it. The loading screen was this colour too until M5.5-17 drew it in
 * the interface's dark slate.
 *
 * `skyLit` is the light at a preset with `skyLight` (M5.5-05): the vertical
 * slice's midday (M5.5-02, after Slop New York's js/lighting.js), tuned
 * together under the render pipeline's tone mapping (`PIPELINE.exposure`
 * and `PIPELINE.sky`). The atmospheric sky (`SKY`) is baked into an
 * environment, without the sun's disc and at `bake.saturation` of its
 * colour, its light taken in at `bake.exposure`, over ground in `ground`
 * colour below the horizon, so glass looking down reflects sunlit ground and
 * not the sky's dark underside. The physically based materials read it for
 * their ambient and specular light at `environment`. A warm sun, brighter
 * than Low's since the tone mapping rolls it off, and a weak fill of sky blue
 * above and earth below, which lifts what neither the sun nor the
 * environment reaches, such as the inside of a shadow on a wall facing away
 * from the sky. Lambert at Low takes none of it.
 */
export const LIGHTING = {
  sky: 0xb7cfe0,
  sun: { colour: 0xfff4e0, intensity: 2.2, direction: [0.55, 0.55, 0.3] as const },
  ambient: { flat: 0xbec3c8, intensity: 1.1 },
  skyLit: {
    sun: { colour: 0xfff5e8, intensity: 6.6 },
    fill: { sky: 0xaad2ff, ground: 0xb89678, intensity: 0.5 },
    environment: 1,
    ground: 0xd8cbb6,
    bake: { exposure: 0.14, saturation: 0.55 },
  },
} as const;

/**
 * The sky's environment (M5.5-05): the side of each face of the cube the
 * sky is drawn into, in texels, before three.js's PMREM blurs it into the
 * levels of roughness. Built once when a preset with `skyLight` is switched
 * to, since the sun does not move, and freed when Low is. Never drawn per
 * frame. `near` and `far` are the cube camera's planes, metres.
 */
export const SKY_ENVIRONMENT = { size: 256, near: 0.1, far: 1000 } as const;

/**
 * How each lit surface that is not a building's is finished at a preset with
 * `physicalMaterials` (materials.ts): `roughness` from 0, a mirror, to 1,
 * fully diffuse, and `metalness` from 0 to 1. A building's surfaces take
 * theirs from the theme (`surfaces` in palettes.json). Lambert at Low has
 * neither. Detail inside a surface, such as asphalt wear, is for the ground
 * and building issues; these are each surface's mean.
 */
export const MATERIALS = {
  terrain: { roughness: 0.95, metalness: 0 },
  /** Low's flat water, smooth enough to take the sky's light at a glance. Above Low the water material (`WATER`) works its own out from its waves. */
  water: { roughness: 0.12, metalness: 0 },
  roadSurface: { roughness: 0.9, metalness: 0 },
  sidewalks: { roughness: 0.85, metalness: 0 },
  tunnelPortals: { roughness: 0.85, metalness: 0 },
  trees: { roughness: 0.8, metalness: 0 },
  grass: { roughness: 0.9, metalness: 0 },
  /** Car paint: a clear coat over colour, as the slice's paint (M5.5-02). */
  cars: { roughness: 0.3, metalness: 0.5 },
  scaffolding: { roughness: 0.7, metalness: 0.2 },
  /** Cloth, mostly (M6-15). */
  walkers: { roughness: 0.9, metalness: 0 },
} as const satisfies Record<string, { roughness: number; metalness: number }>;

/**
 * The atmospheric sky (M5.5-03): Slop New York's midday sky, the Preetham
 * model as three.js's SkyMesh draws it, with its settings, for the sun in
 * `LIGHTING`. `exposure` scales its light into the output's range, and
 * `shoulder` rolls the brightest of it off toward white, as
 * `1 - exp(-exposure * light)`, so the glow round the sun does not clip
 * while there is no tone mapping; with tone mapping on, `PIPELINE.sky`
 * takes its place (M5.5-04). The gradient at
 * Low and the haze take their colours from the same sky: overhead, and at
 * the horizon toward the sun and away from it. Between those two, the
 * horizon's colour goes by `towardPower` of how far the view turns to the
 * sun, from 0 facing away to 1 facing it: 1.6 matches the model's colour side
 * on to the sun. Low's gradient goes up from the horizon's colour to the
 * sky's colour `high.elevation` degrees up, mixed toward the sun and away
 * from it by `high.towardPower` the same way, then on to the zenith's, in a
 * straight line by the sine of the elevation between them: the model's sky
 * is bluer in its middle band than a blend of the horizon and the zenith.
 */
export const SKY = {
  turbidity: 2,
  rayleigh: 2,
  mieCoefficient: 0.02,
  mieDirectionalG: 0.7,
  exposure: 0.26,
  shoulder: true,
  towardPower: 1.6,
  high: { elevation: 20, towardPower: 2.4 },
} as const;

/**
 * Haze (M5.5-03), after Slop New York's aerial fog: thicker with distance
 * from the camera and thinner with height above the ground, in the sky's
 * horizon colour toward the sun and away from it, on every material. Past
 * `start` metres from the camera, the optical depth along a view is
 * `density` per metre times the distance, times the mean of
 * `exp(-height / height)` along it, height above sea level in metres, and
 * the haze covers `1 - exp(-depth²)` of what is behind it. The street band
 * stays clear; the city's far edge fades into the sky. An overlay's colours
 * (zoning, land value, budget, traffic, the tools' marks and lines) take
 * `overlayShare` of the haze, so they stay readable against their legends.
 */
export const HAZE = {
  start: 400,
  density: 0.00025,
  height: 900,
  overlayShare: 0.35,
} as const;

/**
 * The render pipeline (M5.5-04): what a frame goes through at a preset with
 * any of `ambientOcclusion`, `toneMapping`, `colourGrade` or `bloom` on.
 * Ported from Slop New York's midday post-processing (js/post-processing.js),
 * tuned with the physically based materials and the sky's light
 * (`LIGHTING.skyLit`, M5.5-05), which are on wherever the tone mapping is.
 *
 * The scene pass writes the frame's light, its normals for the occlusion,
 * and the overlays' own colours apart (pipeline.ts). The light is darkened
 * by the occlusion, times `exposure`, given the bloom, graded, then tone
 * mapped by ACES filmic; the overlays go over that last, so a legend's
 * swatch is its colour on the map at every preset.
 *
 * `exposure` takes the sky-lit scene, whose sun is three times Low's, to
 * about the brightness Low draws: the vertical slice's tuning (M5.5-02),
 * which the project owner approved. Under it a sunlit wall is a little
 * brighter than at Low and the shade a little darker, the filmic look.
 * `sky.exposure` is the atmospheric sky's light into the tone-mapped frame:
 * linear, with no shoulder of its own. The frame's `exposure` scales it too,
 * so 0.53 keeps the sky on screen where M5.5-04 tuned it against Low's (0.21
 * under an exposure of 0.85; 0.53 × 0.34 is the same 0.18). The haze takes
 * its colours from the same sky, so the far city fades into the same colour.
 * The environment baked from the sky takes its own, lower exposure
 * (`LIGHTING.skyLit.bake`): it is the light on the city, tuned with the sun
 * in the vertical slice, and not the sky as it is seen.
 *
 * The grade: `contrast` about middle grey (0.18), every channel together;
 * `saturation`, plus `vibrance` more on the greyest colours; and a tint by
 * multiplying, so black stays black: `shadowTint` below `shadowTo` of
 * luminance, fading out from `shadowFrom`, and `highlightTint` above
 * `highlightTo`, fading in from `highlightFrom`; `balance` over everything.
 *
 * The bloom takes the light past `threshold`, with `smoothWidth` of soft
 * edge, capped at `ceiling` so the sun's disc does not bloom the whole sky,
 * at `strength` and `radius`, drawn at `resolution` of the frame.
 *
 * The occlusion (three.js's GTAO): `radius` metres around each point,
 * `thickness` metres of what is in front taken as solid, `scale` its
 * strength, `samples` per pixel, drawn at `resolution` of the frame, then
 * the denoiser's settings, which blur it along surfaces and not across
 * their edges. Its cost grows with the pixels, not the city: at High with
 * the `MAX_PIXEL_RATIO` cap of 1.5, a 1080p screen at a ratio of 1.5 draws
 * 2.25 times the pixels; `resolution` 0.5 draws a quarter of them.
 */
export const PIPELINE = {
  exposure: 0.34,
  sky: { exposure: 0.53 },
  grade: {
    contrast: 1.1,
    saturation: 0.96,
    vibrance: 0.1,
    shadowTint: [0.965, 1.005, 1.045] as const,
    shadowFrom: 0.02,
    shadowTo: 0.6,
    highlightTint: [1.035, 1.005, 0.965] as const,
    highlightFrom: 0.6,
    highlightTo: 3,
    balance: [1.015, 1, 0.985] as const,
  },
  bloom: { strength: 0.18, radius: 0.4, threshold: 1.35, smoothWidth: 0.3, ceiling: 8, resolution: 0.35 },
  occlusion: {
    radius: 2,
    thickness: 1,
    scale: 1,
    samples: 16,
    resolution: 0.5,
    denoise: { lumaPhi: 5, depthPhi: 5, normalPhi: 5, radius: 5 },
  },
  /**
   * Screen space reflections (M5.5-06, three.js's SSRNode as Slop New York
   * sets it up in js/main.js): each pixel's ray is marched through the scene
   * pass's depth, up to `maxDistance` metres, in `quality` steps for each
   * texel the ray crosses on screen (SSRNode's mirror mode does not cap
   * them), and refined by a binary search at the hit, taking anything within
   * `thickness` metres behind the depth as a hit. A surface reflects as far as
   * its metalness says, so the water's Fresnel, the glass's 0.8 and car paint's
   * 0.5, and only below `maxRoughness`, fading out from `roughFrom`, so a matte
   * wall reflects nothing; a rough one's reflection is blurred by its
   * roughness (`blur` is the kernel's size). Reflections fade out with depth
   * from `fadeFrom` to `fadeTo` metres, where the haze takes over, and with
   * the square of how far along the ray they are. Where the ray finds
   * something, it takes the place of that share of the light, which held the
   * sky's environment; where it finds nothing on screen the light is left as
   * it is. `intensity` scales what it found. Drawn at `resolution` of the
   * frame. There is no fade at the screen's edge: SSRNode fades only its
   * stochastic mode's.
   */
  reflections: {
    maxDistance: 400,
    thickness: 2,
    quality: 0.2,
    maxRoughness: 0.6,
    roughFrom: 0.4,
    fadeFrom: 900,
    fadeTo: 1800,
    intensity: 1,
    blur: 1,
    resolution: 0.5,
  },
} as const;

/**
 * The water (M5.5-06), above Low; Low keeps the flat `low` water. Ported
 * from Slop New York's estuary water (js/tsl-materials.js).
 *
 * Colour: `shallow` where the water is `clearTo` metres deep or less, going
 * to `deep` at `deepAt` metres, the depth read from the terrain under the
 * water plane. The water lets the bed show through where it is shallow:
 * `opacity.shore` at the shore, `opacity.deep` from `clearTo` down. Where it
 * meets the shore, a band `shore.width` metres of depth wide is lighter,
 * `shore.colour` mixed in at `shore.strength`, breaking up with the waves.
 *
 * Waves: slopes from a tileable wind-sea texture of `texture.size` texels,
 * made once from a wind-wave spectrum peaking at `texture.peak` waves a tile
 * and cut softly at `texture.cut`, the wind at `texture.wind` radians.
 * Each layer is `[tile metres, turn in radians, RMS slope]`, drifting with
 * the wind at about the speed of its own waves times `speed`; the energy
 * swells between `energy[0]` and `energy[1]` in patches `gust` metres
 * across that drift too: two samples of the texture's heights, at
 * `gust.size` metres a tile and `gust.second` of it, drifting at
 * `gust.drift` tiles a second. Slopes too small for a pixel become
 * roughness, so far water glitters rather than shimmers, as do capillary
 * ripples of `capillary` times the energy squared; `roughness` clamps it.
 * The depth texture holds `depthRange`, metres, past which nothing changes
 * on screen. At High
 * (`waves`) four layers; at Balanced (`ripple`) the two smallest, weaker and
 * slower, a still surface with a small ripple. Both move with the motion
 * clock.
 *
 * The water's metalness carries its Fresnel, so it reflects the sky's
 * environment and the reflections more at a glance than straight down:
 * `fresnel.gain` times Schlick's term from an F0 of 0.02, up to
 * `fresnel.most`.
 *
 * A wake round each bridge pier that stands in water, sized by the pier: a
 * foam ring `wake.ring` of the pier's radius out from the circle round its
 * footprint, strongest upstream, and two arms and a trail reaching
 * `wake.length` radii downstream with the current, which runs toward
 * `wake.current` radians (the wind's way), their foam drifting at
 * `wake.speed` radii a second, `wake.colour` at up to `wake.opacity`. Drawn
 * `wake.lift` metres over the water, at Balanced and High.
 */
export const WATER = {
  low: { colour: 0x3a6f8f, opacity: 0.82 },
  shallow: 0x4f8a92,
  deep: 0x173a4c,
  clearTo: 2,
  deepAt: 16,
  opacity: { shore: 0.45, deep: 0.96 },
  shore: { colour: 0xd6e4dc, width: 0.9, strength: 0.55 },
  texture: { size: 256, peak: 5, cut: 56, wind: 0.3, seed: 0x2f6b9d1 },
  waves: {
    layers: [
      [61, 0, 0.052],
      [23.3, 1.93, 0.06],
      [8.7, 4.07, 0.064],
      [3.3, 2.71, 0.064],
    ],
    speed: 1,
    energy: [0.45, 1.3],
  },
  ripple: {
    layers: [
      [8.7, 4.07, 0.03],
      [3.3, 2.71, 0.03],
    ],
    speed: 0.35,
    energy: [0.5, 0.9],
  },
  gust: { size: 1400, second: 0.37, drift: [0.004, 0.003] },
  capillary: 0.0022,
  depthRange: { above: -8, below: 64 },
  roughness: [0.06, 0.6],
  fresnel: { gain: 1.6, most: 0.9 },
  wake: { ring: 0.6, length: 9, current: 0.3, speed: 0.25, colour: 0xeef3ef, opacity: 0.75, lift: 0.06 },
} as const;

/**
 * Sun shadows, as cascades: square shadow maps, one inside the next, each
 * centred ahead of the camera on its own texel grid (lighting.ts). A
 * fragment takes its shadow from the smallest cascade that holds it. `range`
 * is the half-width of the square a cascade covers, in metres, and `mapSize`
 * its side in texels, so a texel is 2 * range / mapSize metres. Each preset
 * lists its own, smallest first; `cascades.high` is also the most any preset
 * draws, which the shader is built for (a preset with fewer leaves the rest
 * off). `depth` is how far each shadow camera stands back along the sun's
 * direction, metres: past the highest ground over the focus. `bias` is in
 * the shadow map's depth. `normalBiasTexels` is how far a receiver is pushed
 * out along its normal before the lookup, in texels of its cascade, so trees
 * do not shadow themselves in stripes at any size of texel.
 *
 * A cascade's map is kept until it would come out different
 * (shadow-cascades.ts). `risingReach` is how far outside a cascade's square,
 * across the sun's view, a building going up still counts as in it, metres:
 * past its lot and its shadow, so the cascade is drawn again each frame the
 * building rises. `keepAlong` is how far, metres, a cascade's centre may move
 * along the sun's direction before its map is drawn again: such a move
 * changes no shadow, and the shadow camera's `depth` either side holds it.
 * `slackTexels` is the margin each map is drawn with on every side, in its
 * own texels, so its side is `mapSize` plus twice that at the same texel
 * size: the map is kept while its square moves less than the margin across
 * the sun's view, and a fragment still takes the cascade only inside the
 * square (#741). 128 texels is 10 m at High's nearest cascade and 150 m at
 * its furthest, so a pan across a downtown at street level draws the far
 * map about once a second rather than every frame.
 */
export const SHADOWS = {
  cascades: {
    balanced: [
      { range: 80, mapSize: 2048 },
      { range: 400, mapSize: 2048 },
    ],
    high: [
      { range: 80, mapSize: 2048 },
      { range: 300, mapSize: 2048 },
      { range: 1200, mapSize: 2048 },
    ],
  },
  depth: 1500,
  risingReach: 300,
  keepAlong: 100,
  slackTexels: 128,
  bias: -0.0004,
  normalBiasTexels: 1.1,
} as const;

/** The benchmark's rule: over `lowAbove` milliseconds a draw picks Low, under `highBelow` picks High. */
export interface BenchmarkThresholds {
  lowAbove: number;
  highBelow: number;
}

/** `base`'s thresholds for a draw that costs `ratio` times as much: a machine keeps the pick it had. */
export function scaledThresholds(base: BenchmarkThresholds, ratio: number): BenchmarkThresholds {
  return { lowAbove: base.lowAbove * ratio, highBelow: base.highBelow * ratio };
}

/**
 * The first-run benchmark's thresholds before the render pipeline (M2-02),
 * a first guess until they are measured on the reference classes. A software
 * adapter, as on a CI runner, takes hundreds of milliseconds per draw. A
 * recent laptop GPU takes a few.
 */
export const BENCHMARK_BASE: BenchmarkThresholds = { lowAbove: 12, highBelow: 4 };

/**
 * What the render pipeline (M5.5-04) adds to the benchmark's draw at
 * Balanced, as a ratio of after to before. Measured on the development
 * container's software adapters, the start view of a new city at 1920 x 1080,
 * the median of five runs of eight draws, two runs each way (December 2026):
 * WebGPU 1,186 and 1,191 ms before against 1,423 and 1,433 ms after, 1.20 both
 * times; WebGL 2 244 and 258 ms against 295 and 295 ms, 1.21 and 1.14. Until
 * the thresholds are measured on the reference classes, they are scaled by
 * this. It is a placeholder: on a software adapter the scene's geometry
 * dominates, while on a real GPU ambient occlusion at 1080p adds a roughly
 * fixed time, so a fast machine near the High line can now land on Balanced.
 */
export const BENCHMARK_PIPELINE_RATIO = 1.2;

/**
 * The first-run benchmark. After the first frame with terrain, the game
 * switches to Balanced, draws the start view `renders` times into an
 * offscreen target through the render pipeline, as Balanced draws it, and
 * waits for the GPU to finish, after `warmup` untimed draws. The mean
 * milliseconds per draw picks the preset: over `lowAbove` gives Low, under
 * `highBelow` gives High, and anything between gives Balanced. It runs once
 * per browser; the choice is kept with the setting.
 *
 * The thresholds are `BENCHMARK_BASE` scaled by `BENCHMARK_PIPELINE_RATIO`,
 * 14.4 and 4.8 ms, until they are measured on the reference classes.
 */
export const PRESET_BENCHMARK = {
  warmup: 2,
  renders: 8,
  ...scaledThresholds(BENCHMARK_BASE, BENCHMARK_PIPELINE_RATIO),
} as const;

/**
 * The zoning overlay (issue M2-06): the cells along every street, coloured by
 * what they are zoned for. Colours are sRGB hex, keyed by the zone ids in the
 * sim's `zoning.json`, one per density from 1 to 3. The legend in the UI
 * reads them from here.
 *
 * Each zone has its own hue and density changes lightness only: 1 is the
 * lightest. Residential is green and industrial yellow, as players know
 * them from other city builders; commercial is blue, office cyan and mixed
 * magenta. The shades were then picked so that two cells of one zone, or of
 * one density, stay apart from each other and from the grass, sand and
 * road greys under normal vision and under simulated protanopia,
 * deuteranopia and tritanopia. Green is the hardest: it is the closest of
 * the five to the grass. The test in `test/cell-geometry.test.ts` holds
 * them to that.
 */
export const CELLS = {
  zones: {
    residential: [0x8adc54, 0x61b11f, 0x458507],
    commercial: [0x78a5fe, 0x3f77ed, 0x1a4dc0],
    office: [0x60dbfd, 0x18b1d3, 0x16859f],
    industrial: [0xf5e100, 0xc6b60f, 0x998d13],
    mixed: [0xec7eea, 0xc054bf, 0x942894],
  } as Readonly<Record<string, readonly [number, number, number]>>,
  /** The outline of a cell nobody has zoned. */
  unzoned: 0xf4f4ec,
  /** A zoned cell's lines are its own colour times this, so they read on every hue. */
  lineShade: 0.55,
  /**
   * Width of a cell line in screen pixels, in the street and district bands.
   * Where a cell is only a few pixels across, a line takes at most
   * `lineMaxShare` of it, so the colour still shows. The city band has no lines.
   */
  linePx: 1.25,
  lineMaxShare: 0.1,
  /**
   * Free zoned ground where no building type fits (issue M2-15): stripes of
   * `colour` across the cell, `stripeMetres` apart along x + z, each
   * `stripeShare` of that wide. None in the city band, where the cells have no lines.
   */
  noLot: { colour: 0x1f2a16, stripeMetres: 3, stripeShare: 0.4 },
  /** Ground a plan's reserved corridor keeps (M5-05): the other diagonal, in a deep shade of the plan colour, on zoned and unzoned cells alike. */
  reserved: { colour: 0x1d6f8a, stripeMetres: 2.5, stripeShare: 0.5 },
  /**
   * Height over the ground, as the roads have it (`ROADS.lift`) but lower at
   * every distance, so a cell lies over the terrain without flicker and
   * under the road beside it.
   */
  lift: { base: 0.12, perMetre: 0.0009 },
  /**
   * Milliseconds a frame may spend building cell chunks. A big change, such
   * as turning the overlay on over a whole city, is spread over frames.
   */
  buildBudgetMs: 6,
  /**
   * The city band draws the overlay coarser (issue #133): no lines, no
   * unzoned cells, one quad per straight run of cells of one colour along a
   * road, and one mesh per `cityGroup` × `cityGroup` chunks. Two cells join
   * a run when they share an edge and the run's sides turn by less than
   * `runTurn`, the sine of the angle, so a run on a curve breaks before it
   * cuts the corner by more than a few centimetres. A run is at most
   * `runMaxCells` long, and breaks where the ground under a joint between
   * two of its cells stands more than `runSag` metres above the straight
   * quad, so a run over a rise does not sink into the terrain.
   */
  cityGroup: 4,
  runTurn: 1e-4,
  runMaxCells: 16,
  runSag: 0.25,
} as const;

/** One stop on the land value overlay's scale: the colour, as sRGB hex, of land worth `value`. */
export interface LandValueStop {
  value: number;
  colour: number;
}

/**
 * The land value overlay's colour scale (issue M3-18): one hue, violet,
 * light for land worth little and dark for land worth a lot, mixed in a
 * straight line between the stops. Violet, so it reads against the blue of
 * the water and the greens and browns of the ground, and against none of
 * the zones' colours. The steps were checked with the dataviz skill's
 * palette validator as an ordinal ramp: lightness falls at every step,
 * each gap is visible, and the hue spreads by 10°. The legend shows the
 * stops. Presentation only, so not balance data.
 */
export const LAND_VALUE_SCALE = {
  stops: [
    { value: 0, colour: 0xa99cee },
    { value: 25, colour: 0x8577e6 },
    { value: 50, colour: 0x6250d6 },
    { value: 75, colour: 0x4535b5 },
    { value: 100, colour: 0x2a1d7a },
  ] as readonly LandValueStop[],
} as const;

/** One step of the traffic scale: the colour, as sRGB hex, of a road whose volume over capacity is at least `from`, and what the legend and readouts call it. */
export interface TrafficStep {
  from: number;
  colour: number;
  label: string;
}

/**
 * The traffic overlay's scale (issue #482): a road segment's volume over
 * its capacity in the chosen period, in steps rather than a smooth ramp, so
 * a road over capacity reads as one at a glance and the legend names each
 * step. Green to dark red, darker as it fills. The road's own colour shows
 * where no car uses it in the period, or where the sim has no figures for it
 * yet: no assignment has landed, or the segment changed since the job that
 * would give them started. Presentation
 * only, so not balance data.
 */
export const TRAFFIC_SCALE = {
  steps: [
    { from: 0, colour: 0x3a9b4f, label: "free" },
    { from: 0.5, colour: 0xd8b62a, label: "busy" },
    { from: 0.8, colour: 0xe0761f, label: "heavy" },
    { from: 1, colour: 0xc62a28, label: "over capacity" },
    { from: 1.5, colour: 0x6e0f1c, label: "far over capacity" },
  ] as readonly TrafficStep[],
  /** The zones the panel marks on the map (issue #482): where a segment's traffic comes from, goes to, or both, as sRGB hex. */
  marks: { origin: 0x2f7fd8, destination: 0xd9468f, both: 0x8b5cf6, opacity: 0.45 },
  /** Zones the panel lists, and marks, on each side, the most cars first. */
  listed: 8,
  /** Metres a side of the square an outside connection is marked by. */
  outsideMark: 120,
  /**
   * The routes through the panel's road drawn on the map (#621): the `most`
   * pairs of zones with the most cars each way it is driven, each a line in its direction's
   * colour on the road (`FORWARD`, node A to B, first), to the right of the
   * way it is driven. A line's width runs from `minPx` to `maxPx` by the
   * square root of its cars over the busiest pair's, at the scale of the
   * road clicked: a part of a route much nearer the camera draws wider.
   * `step` is metres between points along a straight. The panel names each
   * direction by its colour, `names`, since the map shows no north.
   */
  routes: { most: 12, colours: [0x0fb5c9, 0xffffff], names: ["teal", "white"], minPx: 1.5, maxPx: 6, gapPx: 1.5, lift: 0.5, opacity: 0.75, step: 25 },
  /** The texture the road shaders read each segment's colour from is this many segments wide. */
  textureWidth: 1024,
  /**
   * The overlay colours each road by the average of its last `days` game
   * days' figures for the period, each direction on its own (M5.7-02,
   * protocol/traffic-average.ts), so it does not change colour faster than a
   * player can act. A road moves to another step only once its average is
   * past that step's edge by `margin`, in volume over capacity, so one
   * sitting on an edge keeps its colour. Not state: a reload starts again.
   */
  average: { days: 5, margin: 0.05 },
  /**
   * A way the jams ahead slow by at least `least` game seconds in the period
   * (M5.7-12, the sim's `TrafficState.spill`) is drawn in its step's colour
   * with stripes of `colour` across it, `metres` apart along the map's
   * diagonal, each `width` of the gap: a road under capacity that a queue
   * backs onto. By today's figure, not the average.
   */
  spill: { least: 5, colour: 0x6e0f1c, metres: 14, width: 0.4, label: "jam ahead" },
  /**
   * The readout names the junction at a road's end, with its delay in the
   * period shown (M5.7-11), while the pointer is within this many metres of
   * it and within a quarter of the road's length, and the road otherwise.
   */
  junctionReach: 20,
} as const;

/**
 * The bottleneck list's entries on the map (M5.7-03): the stretch picked is
 * marked by a wide ribbon in `colour` on the side of the road it is driven
 * on, `widthPx` wide, `gapPx` off the centre line and `lift` metres above
 * the road, so the way it is over capacity shows. A click on an entry moves
 * the camera over it, `distancePerMetre` times its extent away and no
 * nearer than `leastDistance` metres. Presentation only.
 */
export const BOTTLENECK_LOOK = { colour: 0xff4fd8, widthPx: 7, gapPx: 1, lift: 0.6, opacity: 0.95, step: 25, leastDistance: 600, distancePerMetre: 1.4 } as const;

/**
 * A bus line as the page draws it (M6-06): a ribbon to the right of the way
 * the buses drive, so out and back lie side by side on a two-way road, laid
 * as the traffic panel's routes are. `widthPx` is a line in the city and
 * `draftPx` the one being drawn. While the line tool is on, a click within
 * `catchPx` of a stop on the screen, or `catchMetres` of it on the ground,
 * takes the stop: its sign is a few pixels wide from high up.
 */
export const LINE_LOOK = { widthPx: 5, draftPx: 6, gapPx: 1, lift: 0.7, opacity: 0.92, step: 25, catchPx: 18, catchMetres: 20 } as const;

/**
 * The transit overlay (M6-17). A hop's ribbon runs from `minPx` wide with
 * nobody on it to `maxPx` at `fullAt` riders an hour, by the square root, so
 * both a quiet line and one that needs forty buses can be read; `gapPx`
 * stands between the centre line and the first line on a road, and between
 * one line and the next. A stop's disc runs from `minPx` to `maxPx` in
 * radius at `fullAt` people a day the same way, so its area follows them. The legend
 * draws `samples` of each. A click or the pointer takes what is within
 * `catchPx` of it. Presentation only.
 */
export const TRANSIT_LOOK = {
  ribbon: { minPx: 2.5, maxPx: 18, fullAt: 5000, gapPx: 1, lift: 0.65, step: 25, samples: [100, 1000, 5000] },
  disc: { minPx: 3.5, maxPx: 17, fullAt: 20_000, rimPx: 1.5, fill: 0xffffff, rim: 0x1c2733, lift: 0.8, sides: 28, samples: [100, 2000, 20_000] },
  catchPx: 4,
} as const;

/**
 * Each way to travel's colour, as sRGB hex, wherever a picture or a graph
 * tells them apart (M6-19): the statistics panel's graph, and the cycling
 * overlay's hue (M6-16). The bus is red and the bike green, as their lanes
 * are (`ROADS.strips`). Checked with the dataviz validator on the panel's
 * dark surface, every pair against every other.
 */
export const MODE_COLOURS = { driving: 0x3987e5, bus: 0xd1443a, cycling: 0x35b07c, walking: 0xc79410 } as const;

/** One stop on the budget overlay's scale: the colour, as sRGB hex, at place `at` from -1, the largest loss, to 1, the largest gain. */
export interface BudgetStop {
  at: number;
  colour: number;
}

/**
 * The budget overlay's colour scale (issue M4-18): diverging, red for an
 * area that costs the city more than it pays and blue for one that pays
 * more, with a neutral grey in the middle so an area near break-even does
 * not read as a loss. Net income a year is placed on it by its size on a
 * log scale: `neutral` dollars either way or less is the grey, and
 * `full` or more is the end of its arm. Each arm has the same steps, and
 * lightness rises at every step toward the grey, as the dataviz skill asks
 * of a diverging scale. Presentation only, so not balance data.
 */
export const BUDGET_SCALE = {
  neutral: 1_000,
  full: 1_000_000,
  stops: [
    { at: -1, colour: 0x9b1c1c },
    { at: -0.5, colour: 0xe0524f },
    { at: -0.15, colour: 0xf2b8b5 },
    { at: 0, colour: 0xe6e6e6 },
    { at: 0.15, colour: 0xb6cff2 },
    { at: 0.5, colour: 0x4b8ee6 },
    { at: 1, colour: 0x1a4f9c },
  ] as readonly BudgetStop[],
} as const;

/** One stop on the cycling overlay's scale: the colour, as sRGB hex, of a zone with `trips` bike trips a day. */
export interface CyclingStop {
  trips: number;
  colour: number;
}

/**
 * The cycling overlay's colours (M6-16). `stops` is one sequential scale,
 * green as the bike lanes are, light for a traffic zone with one bike trip
 * a day and dark for one with 10,000 or more, placed by the log of the
 * trips: half the zones of a scale city have under 20 and the busiest about
 * 1,000. A zone nobody rides from or to takes `none`, a grey. The roads
 * with a bike lane are drawn over it in `lanes`, two steps of blue, the
 * protected lane darker, and every other road keeps its own colour, so the
 * lane network shows where it stops. Checked with the dataviz skill's
 * palette validator: each ramp keeps one hue and darkens at every step, and
 * the blues are apart from the green for colour-blind players. Presentation only, so not balance data.
 */
export const CYCLING_SCALE = {
  none: 0xdedede,
  stops: [
    { trips: 1, colour: 0xc9eed9 },
    { trips: 10, colour: 0x8fd9b3 },
    { trips: 100, colour: 0x35b07c },
    { trips: 1_000, colour: 0x1c7a55 },
    { trips: 10_000, colour: 0x0c4a34 },
  ] as readonly CyclingStop[],
  lanes: { painted: 0x8fb3ff, protected: 0x2446c8 },
} as const;

/**
 * Buildings on screen (issues M2-12 and M2-13). `buildBudgetMs` is how long
 * a frame may spend reading chunks of buildings from the mirror, writing
 * their instances and building their merged meshes, so a snapshot of a big
 * city fills in over frames, nearest the camera first. At least one chunk
 * is read, and one chunk's form built, a frame.
 *
 * Levels of detail (render/building-lod.ts, PRD "Zoom bands"): in the
 * street band a chunk whose nearest point is within `fullRadius` metres of
 * the camera, across the ground, draws its buildings in full, and one that
 * was near stays near until `fullRadius + fullHysteresis`. Beyond that, a
 * chunk within `simpleRadius` draws its buildings simplified, and keeps them
 * until `simpleRadius + simpleHysteresis`; further chunks draw boxes. The
 * city band draws flat blocks. A chunk changing form fades over
 * `fadeSeconds`. The flat blocks are lifted in the shader by
 * `flatLift`, as the zoning cells are by `CELLS.lift` but a little higher,
 * so a block lies over the cells and the terrain at every distance.
 *
 * The city band shows every chunk at once, so its flat blocks are merged
 * into one mesh per `flatGroup` × `flatGroup` chunks (issue #133), not one
 * per chunk: 36 meshes on the 12 km map, not 576. Each chunk keeps its own
 * fade inside the group's mesh.
 */
export const BUILDINGS = {
  buildBudgetMs: 4,
  fullRadius: 600,
  fullHysteresis: 150,
  simpleRadius: 2000,
  simpleHysteresis: 250,
  fadeSeconds: 0.35,
  flatLift: { base: 0.4, perMetre: 0.0012 },
  flatGroup: 4,
  /**
   * The pitch a block's roof share is worked out for (building-lod.ts, `roofShare`, M5.5-14): the camera's opening
   * pitch above the horizon (camera/config.ts), 55 degrees, in radians.
   */
  blockPitch: (55 * Math.PI) / 180,
  /**
   * How much less light a block's walls take than it is lit by (M5.5-14): a block lights its walls' share as one wall
   * facing the camera, but a box shows the camera two walls at 45 degrees to it, which take about 1 / sqrt(2) of that
   * wall's sunlight each, one of them often none.
   */
  blockWallLight: 0.7,
  /**
   * How much darker a block draws at each preset (M5.5-14): at Balanced and High the boxes it stands for shade each
   * other with ambient occlusion, and at High, whose shadow cascades reach 2.4 km, cast shadows on each other where
   * the city band begins; a block on the ground takes none of either. Measured by e2e/building-colour.spec.ts:
   * without it the blocks read about 15 of 255 lighter than the boxes at Balanced and 25 at High, and as light as
   * them at Low. With the exposed roof area bound (#865), Balanced blocks still averaged about ten levels
   * lighter than the district boxes at 0.88 in the downtown comparison, so use the same shade as High.
   */
  blockShade: { low: 1, balanced: 0.8, high: 0.8 },
  /** What the simple form leaves out of a model, in metres (theme/model.ts, `simplify`). */
  simplify: { minSpan: 1.5, minSize: 3, keepHeight: 6 },
  /**
   * The lot ground round a building (M5.5-09, `lotGround` in VISUAL_FEATURES),
   * which only the full form draws. `bayLine` is the width of the painted line
   * between two parking bays, as a share of a bay's width: 0.046 of a 2.6 m bay
   * is 12 cm. At Balanced and High a lawn is mown
   * in stripes `stripeMetres` wide, `stripe` lighter and darker either way, and
   * lawns, asphalt and concrete vary by `patch` over patches `patchMetres`
   * across and by `grain` over `grainMetres`; the stripes and the grain fade
   * out as a pixel grows towards half their size. Low draws them flat.
   */
  ground: { bayLine: 0.046, stripeMetres: 1.2, stripe: 0.12, patchMetres: 9, patch: 0.16, grainMetres: 0.35, grain: 0.1 },
  /**
   * How the box form cuts a simplified model into boxes, one a storey of its
   * shape (issue #507, building-lod.ts, `massesOf`): at most `most` a
   * building, the largest kept; a part reaching `reach` metres past what it
   * stands on, as a cornice or an eave does, still stands on it; and one
   * covering `similar` of that footprint carries its box up, where a smaller
   * one, a tower on its podium or a set-back, starts its own. A box standing
   * under `low` metres above the ground or under `thin` wide goes: a stoop,
   * a porch roof, a spire, each under a pixel past `simpleRadius`. Every box
   * on the ground stays, each unit of a row and each tank of a plant, and at
   * most `most` boxes standing on others, the largest: a podium tower's
   * three tiers, City Hall's tower and portico roof.
   */
  boxes: { most: 3, reach: 0.6, similar: 0.8, low: 1, thin: 1 },
  /**
   * How windows draw their glass (issue #137, building-meshes.ts,
   * `patterned`): each pane's shade varies by up to `variation` of its
   * tint, the top of a pane takes up to `skyMix` of the sky's colour,
   * and the glass gives off `reflection` of the sky's colour whatever light falls on the wall.
   */
  glass: { variation: 0.3, skyMix: 0.35, reflection: 0.16 },
  /**
   * How a building nobody uses looks (issue M3-17), in every form: its
   * colours move `grey` of the way to their own grey and are scaled by
   * `dark`, and its glass gives off `glass` of its usual reflection. An
   * abandoned building's panes are boarded, in `boards` (sRGB), which
   * are not dulled, so they stand out against its darkened walls. Every tint dulls the same way, so the look holds
   * whatever colours a building's id gave it. Presentation only.
   */
  disuse: {
    vacant: { grey: 0.6, dark: 0.78, glass: 0.25 },
    abandoned: { grey: 0.8, dark: 0.5, glass: 0 },
    boards: 0x8c7a5b,
  },
  /**
   * Metres round a building's lot kept clear of trees, so no crown pokes
   * through a wall or a roof (issue #137): the widest crown, 0.3 of the
   * tallest tree's height (decor-meshes.ts), with some to spare.
   */
  treeClearance: 5,
  /**
   * The flat block a landmark is drawn as in the city band (M4-17), sRGB: a
   * brick red that no zone's colour is near, so City Hall reads as
   * civic when every building is a block of its zone's colour.
   */
  landmarkFlat: 0xc0583f,
  /** The bus stations' (M6-24), the blue of a bus stop's sign. */
  stationFlat: 0x1b5fae,
} as const;

/**
 * Flat roofs, roof kits and the parts near the camera (M5.5-13, render/roofs.ts, render/building-parts.ts and
 * render/building-part-meshes.ts). Every size is in metres; a pair is the least and the most, a part's size picked
 * between them by a hash of the building. The colours are the theme's (`roofs` in palettes.json), and trim parts take
 * the building's trim tint.
 *
 * `roofs` is how the flat roof finishes are drawn: gravel's grain and its coarser mottle, the membrane's sheets and
 * the darker line at each seam and its broad stains, and tar's darker patches.
 *
 * `kits` and `facade` are where the two kinds of part are built and drawn: chunks within `buildWithin` of the camera,
 * across the ground, are placed, a few a frame in `buildBudgetMs`; each part within `drawWithin` is drawn, dithered
 * out over the last `fade` metres, so a part comes and goes with no pop as the camera moves. The parts drawn are
 * chosen again each `redrawEvery` metres the camera moves, so `buildWithin` is at least `drawWithin` and that.
 *
 * `kit` is a roof kit: kept `edge` in from the roof's edges and `gap` from every solid and from each other; a parapet
 * round the edge on a `parapet.share` of roofs at least `parapet.least` across; mechanical units, one per
 * `units.perArea` square metres up to `units.most`, a fan on top of a `fan.share` of them; vents one per
 * `vents.perArea` up to `vents.most`; and skylights on a `skylights.share` of roofs at least `skylights.least`
 * across. A part is tried `tries` times before it is left out.
 *
 * `cornice` is two bands round a wall box's top, `under` metres below it, so the roof's own lip still caps them: a
 * fascia and a corona that stands further out. `balconies` stand at each floor above the ground on a box's front and
 * back, in columns of window bays at least `span` metres wide (one bay, or two or more where the bays are narrow, as
 * on glass and banded walls), in a pattern picked by a hash of the building from `patterns` (every column, every other
 * one, or pairs), each a `width` share of its column, at most `most` wide, a slab and a railing in metal or, on a `glass` share of buildings,
 * glass, and always glass on a glass wall. `entrance` is a canopy over a door in the middle bay of a box's front at the ground, between two jambs, with a
 * step before it.
 */
export const BUILDING_PARTS = {
  buildBudgetMs: 2,
  redrawEvery: 20,
  roofs: {
    gravel: { grainMetres: 0.18, grain: 0.22, mottleMetres: 2.5, mottle: 0.1 },
    membrane: { sheetMetres: 1.8, seam: 0.035, seamDark: 0.12, stainMetres: 9, stain: 0.12 },
    tar: { patchMetres: 4, patch: 0.16 },
    /** A repair sheet and its flashing, metres. Fade with the metres covered by a pixel. */
    repair: { halfWidth: 2.8, halfDepth: 1.8, flashing: 0.26, fadeStart: 0.6, fadeEnd: 1.8 },
  },
  kits: { buildWithin: 560, drawWithin: 440, fade: 110 },
  facade: { buildWithin: 330, drawWithin: 260, fade: 80 },
  kit: {
    edge: 1.2,
    gap: 0.6,
    tries: 6,
    parapet: { share: 0.55, least: 6, height: [0.6, 1.0], thick: 0.25 },
    units: { perArea: 80, most: 8, w: [1.6, 3.4], d: [1.2, 2.2], h: [0.9, 1.8], fan: { share: 0.6, radius: [0.35, 0.6], h: 0.28 } },
    vents: { perArea: 40, most: 10, radius: [0.12, 0.22], h: [0.5, 1.1] },
    skylights: { share: 0.5, least: 12, most: 3, w: [1.4, 3], d: [1, 2], h: 0.35 },
  },
  cornice: { under: 0.5, fascia: { height: 0.35, out: 0.18 }, corona: { height: 0.3, out: 0.5 } },
  balconies: { patterns: { every: 2, alternate: 2, pairs: 1 }, span: 2.4, width: 0.78, least: 1.2, most: 3.6, depth: 1.1, slab: 0.16, rail: { height: 1.0, thick: 0.05 }, glass: 0.4 },
  entrance: { width: 3.4, opening: 2.2, canopy: { depth: 1.8, thick: 0.22, at: 0.82, most: 3.6 }, jamb: { width: 0.35, depth: 0.3 }, door: 0.08, step: { depth: 1.2, height: 0.15 } },
} as const;

/**
 * The facade shaders at Balanced and High (`facades` in VISUAL_FEATURES,
 * M5.5-11, facades.ts, ported from Slop New York's curtain wall and masonry
 * materials), and the rooms behind the glass at High (`rooms`). Each draws
 * over the window pattern Low draws (building-meshes.ts, `patterned`), so a
 * window stays where Low has it. Sizes are shares of a window bay across and
 * of a floor up, so they keep each building's spacing and floor height.
 * Colours are sRGB hex.
 *
 * Where a bay or a floor comes to less than `detailFade` pixels' worth (from
 * the first number to the second, in bays or floors a pixel), the detail
 * fades to Low's pattern, so a far facade has no moiré.
 */
export const FACADES = {
  detailFade: [0.08, 0.3] as readonly [number, number],
  /**
   * Masonry, the `windows` kind: each window set into the wall with a frame
   * `frame` thick, a recess whose head and one jamb are in shadow (`lintel`
   * and `jamb` of the opening, darkened by up to `recessDark`), a sill
   * `sill` high reaching `sillReach` past the opening each side, in `sillColour`,
   * with its shadow `sillShadow` high below it, darkened by `sillShadowDark`, and a head `head` high over
   * the opening in the wall's colour times `headTone`. Sashes meet at the
   * middle in a rail `sash` thick. The wall has stone courses `courses` a
   * floor, and its blocks vary by `blockTone`; it is darker towards the
   * foot of each floor's band under the windows by `streaks`.
   */
  masonry: {
    frame: 0.03,
    frameColours: [0xeeebe2, 0x3a3631, 0x5b5f55, 0xd9d2c3],
    frameRoughness: 0.55,
    lintel: 0.16,
    jamb: 0.09,
    recessDark: 0.55,
    sill: 0.035,
    sillReach: 0.04,
    sillColour: 0xd8d1c1,
    sillShadow: 0.035,
    sillShadowDark: 0.35,
    head: 0.05,
    headTone: 0.9,
    sash: 0.012,
    courses: 10,
    courseDark: 0.12,
    blockTone: 0.08,
    streaks: 0.14,
  },
  /**
   * Curtain walls (`curtain`) and ribbons of glass (`bands`): the frame
   * round each pane is aluminium in `frameColour`, mixed `frameMix` of the
   * way from the wall's colour, and the band of wall at each floor
   * (the spandrel) is the frame's colour times `spandrelTone`. Each mullion
   * shows a bright cap `cap` wide on its edge. One floor in `plantEvery`,
   * above the first `plantFrom`, picked by the building's seed, is a plant
   * floor of louvres `louvres` to the floor on curtain walls. Each pane is
   * a little rougher or smoother than the next, by `warble`.
   */
  curtain: {
    frameColour: 0x8f969d,
    frameMix: 0.6,
    spandrelTone: 0.62,
    cap: 0.015,
    plantEvery: 16,
    plantFrom: 4,
    louvres: 9,
    frameRoughness: 0.35,
    frameMetalness: 0.6,
    warble: 0.08,
  },
  /**
   * Balconies painted on the front and back of flats (#764), for walls too far away for the balconies near the camera
   * (`BUILDING_PARTS.balconies`, whose columns, widths and railing height they share, and whose fade they take over
   * from: they come in as the parts go). They stay where the rest of a wall's detail has faded to Low's. At each floor
   * that takes one a slab in `slabColour`, a railing over `railCover` of what is behind it, metal in `railColour` or, on a glass wall, glass in `glassRail`, with
   * `railRoughness` and `railMetalness`, and a shadow `shadow` metres deep under each slab, darker by `shadowDark`.
   */
  balconies: { slabColour: 0xd8d3ca, slabRoughness: 0.85, railColour: 0x3b3f44, glassRail: 0xa8c0c9, railCover: 0.6, railRoughness: 0.4, railMetalness: 0.5, shadow: 0.4, shadowDark: 0.4 },
  /**
   * Shopfronts (`storefront`): the glass in a dark metal frame `frame`
   * thick, with a mullion down the middle of each bay and a transom bar
   * `transom` of the way up the glass, over a stall riser in the wall's
   * colour times `riserTone`, at least `riser` of the floor high.
   */
  storefront: {
    frame: 0.025,
    frameColour: 0x2a2c2e,
    transom: 0.78,
    riser: 0.08,
    riserTone: 0.7,
    frameRoughness: 0.4,
    frameMetalness: 0.5,
  },
  /**
   * Loading and garage doors (`doors`): a frame `frame` thick in the wall's
   * colour times `frameTone`, and panel joints `panels` to the door's
   * height, each darkened by `jointDark`. A house's garage doors and a
   * factory's roller doors are drawn as `BUILDING_MATERIALS.doors` says (M5.5-12).
   */
  doors: { frame: 0.04, frameTone: 0.75, panels: 6, jointDark: 0.3 },
  /**
   * A row of shops, the `shop` kind (M5.5-11): each shop's awning in one of the theme's canvas colours, on about half
   * the shops in `stripes` stripes of `cream` across each shop, with a seam `seam` of a shop wide between shops,
   * `seamDark` darker, and the canvas darker towards its foot, to `foot`, in a canvas `canvasRoughness` rough. Each
   * shop's sign on the board over it, measured in the board's height whatever the shop's width: a sign `high` of
   * the board's height from its middle, and `wide`, `short` or a `pill` of the board's width from its middle, its
   * corners `corner` round, a `border` and a disc `logo` in radius, or a band `band` from the middle, in
   * the shop's mark colour, `signRoughness` rough. Far off, where the sign is under a couple of pixels, the board
   * takes the sign's colour over `cover` of it.
   */
  shop: {
    stripes: 8,
    hem: 0.24,
    cream: 0xf1e9d6,
    seam: 0.008,
    seamDark: 0.35,
    foot: 0.82,
    canvasRoughness: 0.82,
    high: 0.34,
    wide: 0.42,
    short: 0.26,
    pill: 0.36,
    corner: 0.04,
    border: 0.07,
    logo: 0.2,
    band: 0.07,
    cover: 0.6,
    signRoughness: 0.45,
  },
  /**
   * The glass at Balanced takes the theme's glass finish; with the rooms on,
   * at High, it takes `rooms.glass`, less metal, so the room behind it
   * shows. `grime` of a pane is its own tint over the room, and
   * `sillGrime` more towards its sill.
   */
  glass: { grime: 0.3, sillGrime: 0.2 },
  /**
   * The rooms behind the glass at High (`rooms` in VISUAL_FEATURES, ported
   * from Slop New York's apartment interiors): each room two or three
   * window bays wide and a floor high, `depth` floors deep, `setback`
   * metres behind the glass. Never lit: there is no night. Its walls, floor,
   * rug, ceiling, door and picture take colours from the lists below by a
   * hash of the building and the room, and its curtains one of
   * `curtainColours` by a hash of the window. The whole room is darker than
   * the street by `brightness`, darker into its corners by `corner` and
   * towards the back by `backDark`, and fades to `mean` where a cell or a floor comes to more
   * than `meanFade` of it a pixel, from the first number to the second.
   * Metres per bay and per floor come from the screen, and are held within
   * `bayMetres` and `floorMetres`.
   */
  rooms: {
    glass: { roughness: 0.06, metalness: 0.25 },
    depth: 1.55,
    setback: 0.12,
    brightness: 0.78,
    backDark: 0.55,
    corner: 0.34,
    bayMetres: [0.8, 8] as readonly [number, number],
    floorMetres: [2.4, 6] as readonly [number, number],
    walls: [0x9a8b73, 0x6f7a82, 0xb9ad97],
    floors: [0x4a3320, 0x6a4c30],
    rugs: [0x7a3b32, 0x3a5760],
    ceiling: 0xe8e2d5,
    doors: [0x5a4631, 0x39383c],
    pictures: [0x2c3a4a, 0x7a5a3a],
    pictureFrame: 0x141210,
    curtainColours: [0xcabfa6, 0x8a7a64, 0x5f7079, 0x6c7558, 0x8c5a44],
    mean: 0x5c564d,
    meanFade: [0.05, 0.2] as readonly [number, number],
  },
} as const;

/**
 * The house and industrial materials at Balanced and High (`houseMaterials` and `industrialMaterials` in
 * VISUAL_FEATURES, M5.5-12, render/building-materials.ts), in metres and shares of the surface's colour. Their
 * colours and finishes are the theme's (`materials` in palettes.json). Each pattern settles to its mean where it
 * comes to less than a couple of pixels, between the shares of a pixel in `fade`, so a far wall has no moire.
 */
export const BUILDING_MATERIALS = {
  fade: [0.25, 0.6] as readonly [number, number],
  /** Lap siding: boards `board` high, each lighter towards its foot by `tone`, with a shadow `lip` of a board under each lap, `lipDark` darker. */
  siding: { board: 0.2, tone: 0.16, lip: 0.12, lipDark: 0.35 },
  /** Brick: courses `course` high of bricks `length` long, each its own shade by `tone`, in mortar `mortar` thick. */
  brick: { course: 0.075, length: 0.22, tone: 0.3, mortar: 0.006 },
  /** Stucco: a patchy trowelled finish, patches `patch` across varying by `tone`, and a grain `grain` across by `grainTone`. */
  stucco: { patch: 0.9, tone: 0.07, grain: 0.11, grainTone: 0.06 },
  /** Shingles: courses `course` up the roof, tabs `tab` wide, each its own shade by `tone`, with a shadow line under each course `lineDark` darker. */
  shingles: { course: 0.22, tab: 0.34, tone: 0.3, line: 0.12, lineDark: 0.35 },
  /** Standing-seam metal: a seam every `seam` down the slope, `width` either side, lighter by `bright`, and each pan its own shade by `tone`. */
  standingSeam: { seam: 0.45, width: 0.02, bright: 0.3, tone: 0.06 },
  /**
   * Ribbed metal cladding on a factory's walls and roof: a rib every `rib`, its crest lighter and its web darker by
   * `ribTone` either way, sheets `sheet` high on a wall with a lap between them `lapDark` darker, and patches of
   * weathering `weather` across varying by `weatherTone`.
   */
  metal: { rib: 0.25, ribTone: 0.14, sheet: 3, lapDark: 0.25, weather: 6, weatherTone: 0.08 },
  /** A tank's painted steel: welded courses `course` high and plates `plate` long, the seams `seamDark` darker, and rust streaks down it by `streaks`. */
  tank: { course: 2.4, plate: 3.2, seamDark: 0.2, streaks: 0.1 },
  /** City Hall's cut stone (M5.5-14): courses `course` high of blocks `block` long, each its own shade by `tone`, in joints `joint` thick `jointDark` darker. */
  stone: { course: 0.6, block: 1.4, tone: 0.08, joint: 0.012, jointDark: 0.3 },
  /** City Hall's copper (M5.5-14): a seam every `seam`, `width` either side, lighter by `bright`, and a patina in patches `patch` across, from the roof's colour towards `patina` by up to `patinaShare`, streaked down by `streaks`. */
  copper: { seam: 0.55, width: 0.025, bright: 0.25, patch: 3, patina: 0x5d9a84, patinaShare: 0.45, streaks: 0.12 },
  /** A house's garage door: sections up the door, in the theme's garage door paint. A factory's roller door: slats up the door, in its steel. */
  doors: { garageSections: 4, rollerSlats: 24, jointDark: 0.35 },
} as const;

/**
 * Construction on screen (issue 136). A building younger than `ticks` of
 * game time draws in three stages: scaffolding rises round its lot over the
 * first `scaffoldUp` share, the building rises inside it over the middle,
 * and the scaffolding comes down over the last `scaffoldDown` share. Game
 * ticks, so it runs 4x faster at 4x and stops when paused. 120 ticks is 12
 * seconds at 1x and 3 at 4x. Presentation only: the sim never reads these,
 * so they are not balance data.
 *
 * Only the full form draws scaffolding. The simple form and boxes rise over
 * the middle stage with nothing round them, and the flat blocks of the city
 * band, which have no height, dither in over it.
 *
 * The scaffolding stands `margin` metres out from the building and `over`
 * metres above its roof: poles about `poleSpacing` apart and `pole` thick,
 * boards every `lift` metres of height and `board` deep.
 *
 * Round it (M5.5-14), a site hoarding of painted boards `fence.out` metres
 * outside the scaffolding, still on the lot, and `fence.height` tall. A
 * building `crane.from` metres tall or more gets a tower crane: its mast
 * `crane.mast` square, `crane.aside` metres in from the scaffolding's corner and `crane.over` metres above
 * it, a jib `crane.jib` metres long over the building, a counter-jib of
 * `crane.counter` with its weight, and a cab. Colours are sRGB.
 */
export const CONSTRUCTION = {
  ticks: 120,
  scaffoldUp: 0.25,
  scaffoldDown: 0.2,
  margin: 0.8,
  over: 1.2,
  poleSpacing: 2.4,
  pole: 0.14,
  lift: 2,
  board: 0.22,
  poleColour: 0x8d939a,
  boardColour: 0xb98a4e,
  fence: { out: 0.4, height: 2.4, colour: 0x3f5a48 },
  crane: { from: 15, over: 12, aside: 3, mast: 1.5, boom: 1.1, jib: 40, counter: 12, colour: 0xd9a619 },
} as const;

/**
 * The cells a road or grid would open (the road tools' preview), drawn
 * with the zone tool's marks (zone-preview.ts) over the zoning overlay. In
 * the overlay's unzoned colour, since that is what they are when built,
 * but filled, so they read apart from the outlines of the cells already
 * there.
 */
export const ROAD_CELLS = {
  colour: CELLS.unzoned,
  /** Opacity of the cells the road under the pointer would open. */
  opacity: 0.45,
  /** Opacity of the cells of a road or grid sent and not yet built. */
  pendingOpacity: 0.3,
} as const;

/**
 * The zone tool's marks (issue M2-07): the cells a click would change, in
 * the colour they would take, and the cells of a stroke sent and not yet
 * painted. Drawn through the terrain over the overlay, like the road
 * preview. An erase shows the cells it would clear in `erase`.
 */
export const ZONE_PREVIEW = {
  /** Opacity of the cells the click would change. */
  opacity: 0.9,
  /** Opacity of the cells of a stroke waiting for the sim. */
  pendingOpacity: 0.65,
  /** The colour of cells an erase would clear. */
  erase: 0xffffff,
  /** Metres over the ground, so the marks sit on top of the overlay's cells. */
  lift: 0.3,
  /** Each cell is drawn this share of its size, around its centre, so neighbouring cells stay apart. */
  inset: 0.9,
  /**
   * A white frame round each cell, `width` of its size on each side, the
   * zone's colour inside it (M5.5-17). The zone's own colours are the
   * legend's, and some are close to the ground: the darkest green to the
   * meadow, the darkest teal to the shallows. The frame stands apart from
   * every ground (test/mark-contrast.test.ts).
   */
  edge: { colour: 0xffffff, width: 0.08 },
} as const;

/**
 * The landmark tool's lot (M4-17): the cells it would take, drawn as the
 * zone tool's are, green where the sim would build it and red where it
 * would not or the treasury cannot pay. sRGB.
 */
export const LANDMARK_PREVIEW = {
  ok: 0x5be37c,
  refused: 0xe0533d,
  opacity: 0.75,
  pendingOpacity: 0.5,
} as const;

/**
 * The lots of buildings the tools point at (issue M2-15): those a road or a
 * grid would clear, and the one under the pointer. Drawn through the
 * terrain and the buildings, like the road preview, so a lot shows behind
 * the building standing on it.
 */
export const BUILDING_MARKS = {
  /** The lots a click would clear. */
  clear: 0xe5372b,
  clearOpacity: 0.7,
  /** The lots of a road or grid sent and not yet built. */
  pendingOpacity: 0.45,
  /** The lot of the building under the pointer. */
  hover: 0xffffff,
  hoverOpacity: 0.4,
  /** The lots the bulldozer would remove (issue 116), in the orange it marks roads in. */
  bulldoze: 0xff8a1f,
  bulldozeOpacity: 0.75,
  /** Share of the lot's size each mark is drawn at, around its centre, so neighbouring lots read apart. */
  inset: 0.94,
  /** Metres over the ground. */
  lift: 0.35,
} as const;
