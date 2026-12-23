// The shapes a theme's building generators are made of (issue M2-12): boxes,
// gable and hip roofs and prisms, written into flat arrays a BufferGeometry
// takes as they are. No mesh or texture files: every model is built here,
// in code, from the numbers its generator passes.
//
// A model stands on a lot with its origin at the middle of the lot, on the
// ground. +x runs along the road, +z points at the road, so the front of a
// building faces +z, and y is up. All in metres.
//
// Each vertex says which surface it belongs to, so a building can tint its
// walls, its roof and its trim on their own (PRD, "Art direction"), and
// where it is on its facade, from which the shader draws a window pattern
// (render/building-meshes.ts). Each face lays out its own windows: a whole
// number of bays from one end of the face to the other, so no window is
// cut in two at a corner. Faces are flat shaded: a face has vertices
// of its own, with the face's normal.

/**
 * The surfaces of a model. Wall, roof and trim take the building's tints;
 * the rest are the theme's: glass, and the lot's ground round the building
 * (M5.5-09): paving for drives, paths and plazas, a hedge, a lawn, asphalt
 * for a car park, concrete for a yard, and a fence.
 */
export const SURFACE = { wall: 0, roof: 1, trim: 2, glass: 3, paving: 4, hedge: 5, lawn: 6, asphalt: 7, concrete: 8, fence: 9 } as const;
export type Surface = (typeof SURFACE)[keyof typeof SURFACE];

/**
 * The surfaces of the lot and not of the building (M5.5-09). A model's
 * extent leaves them out, so the box form, the scaffolding and picking take
 * the building, and `simplify` drops a part made only of them: the far
 * forms draw no lot ground.
 */
export const GROUND_SURFACES: readonly number[] = [SURFACE.paving, SURFACE.hedge, SURFACE.lawn, SURFACE.asphalt, SURFACE.concrete, SURFACE.fence];

/**
 * The shopfronts' surfaces (M5.5-11): the canvas of an awning and a sign board. Both draw with the shop's facade
 * (`FACADE.shop`, render/facades.ts), which picks each shop's colours and its sign's shape, and both are trim where
 * no facade shader draws. Only Balanced and High draw them (`shopfronts` in VISUAL_FEATURES): they are among the
 * `DETAIL_SURFACES`, a model's extent leaves them out, and `simplify` drops them, so the far forms are unchanged.
 */
export const SHOP_CODES = { awning: 15, sign: 16 } as const;
export const SHOP_SURFACE = SHOP_CODES as unknown as Record<keyof typeof SHOP_CODES, Surface>;

/**
 * The building materials' surfaces (M5.5-12): a house's cladding and pitched roof, a factory's metal walls and
 * roof, and a tank's painted steel. Each draws as the surface in `MATERIAL_BASE` everywhere but the materials'
 * shader at Balanced and High (render/building-materials.ts): in its tint, its finish and its window pattern, so
 * Low, the far forms and picking see the wall or roof they always did. A tank takes the theme's `fixed.tank`.
 * `cladding` is siding, brick or stucco and `shingles` shingles or standing-seam metal, by the building's materials
 * (render/building-tint.ts, `materialsFor`). City Hall's walls are cut `stone` and its domes and tower roof `copper`
 * (M5.5-14), drawn with the house materials.
 */
export const MATERIAL_CODES = { cladding: 10, shingles: 11, metalWall: 12, metalRoof: 13, tank: 14, stone: 18, copper: 19 } as const;
export const MATERIAL_SURFACE = MATERIAL_CODES as unknown as Record<keyof typeof MATERIAL_CODES, Surface>;

/** The surface each material code draws as where the materials do not draw: its colour, its finish and its facade. */
export const MATERIAL_BASE: Readonly<Record<number, Surface>> = {
  [MATERIAL_CODES.cladding]: SURFACE.wall,
  [MATERIAL_CODES.shingles]: SURFACE.roof,
  [MATERIAL_CODES.metalWall]: SURFACE.wall,
  [MATERIAL_CODES.metalRoof]: SURFACE.roof,
  [MATERIAL_CODES.tank]: SURFACE.wall,
  [MATERIAL_CODES.stone]: SURFACE.wall,
  [MATERIAL_CODES.copper]: SURFACE.roof,
};

/** The surface `code` draws as where no material draws: a material code's wall or roof, and any other code itself. */
export function baseSurface(code: number): number {
  return MATERIAL_BASE[code] ?? code;
}

/**
 * A house's porch steps and a factory's loading dock (M5.5-12), in the lot's concrete. Only Balanced and High
 * draw them, with the fences and the shopfronts (`DETAIL_SURFACES`), and the far forms leave them out.
 */
export const STEP_CODE = 17 as Surface;

/**
 * The surfaces only Balanced and High draw (`yardDetail` and `shopfronts` in
 * VISUAL_FEATURES): fences and hedges, awnings and signs, steps and docks. `detailLast` puts
 * their triangles at the end of a model's, so Low draws the model without them.
 */
export const DETAIL_SURFACES: readonly number[] = [SURFACE.hedge, SURFACE.fence, SHOP_CODES.awning, SHOP_CODES.sign, STEP_CODE];

/**
 * What a wall face shows. `windows` is a grid of windows, one per floor and
 * per `spacing` metres; `storefront` large panes of glass at street level;
 * `curtain` a glass wall with thin frames; `doors` wide loading or garage
 * doors; `bands` a ribbon of glass along each floor, broken only by thin
 * mullions every `spacing` metres. The shapes of the panes vary from one
 * building to the next by its look (render/building-meshes.ts). `bays` is
 * not a wall's: it paints the lines between parking bays `spacing` metres
 * wide across a car park's asphalt (M5.5-09). `shop` is an awning's canvas or a
 * sign board along a row of shops, one shop every `spacing` metres (M5.5-11).
 */
export const FACADE = { none: 0, windows: 1, storefront: 2, curtain: 3, doors: 4, bands: 5, bays: 6, shop: 7 } as const;
export type FacadeKind = (typeof FACADE)[keyof typeof FACADE];

/**
 * Added to the `FACADE` kind of a box's front and back faces where its walls take balconies (`WALL_PARTS.balconies`),
 * so the facade shader paints them on flats too far away for the balconies near the camera (#764): once where the box
 * stands on the ground and its ground floor takes none, twice where it stands higher and its first floor takes them
 * too, as render/building-parts.ts places them. Every reader of a face's kind takes it off with `facadeKind`.
 */
export const BALCONY_FACE = 8;

/** A face's `FACADE` kind, without `BALCONY_FACE`. */
export function facadeKind(stored: number): number {
  return stored - BALCONY_FACE * balconyOf(stored);
}

/** How many times a face's stored kind carries `BALCONY_FACE`: 0 none, 1 above the ground floor, 2 from its first floor. */
export function balconyOf(stored: number): number {
  return Math.floor((stored + 0.5) / BALCONY_FACE);
}

/** How a box's walls are drawn: the pattern and its rhythm in metres. */
export interface Facade {
  kind: FacadeKind;
  /** Metres from one window to the next along the wall. */
  spacing: number;
  /** Metres from one floor to the next. */
  floor: number;
  /**
   * The cells before this face's first, where it carries on a count begun on another face: each unit of a row of
   * shops counting its shop from its place in the row (M5.5-11). None if left out.
   */
  first?: number;
}

/** One model's geometry, ready for a BufferGeometry. */
export interface ModelArrays {
  /** x, y, z per vertex. */
  positions: Float32Array;
  normals: Float32Array;
  /** The vertex's `SURFACE`. */
  surfaces: Float32Array;
  /**
   * Per vertex: where it sits along its face, 0 at one end and 1 at the
   * other; how high, in floors from the bottom of its box; how long the
   * face is in windows, positive for a wall along x and negative for one
   * along z, so the shader can take in a stretch of the lot along that axis
   * (`baysOn`); and its `FACADE`, plus `BALCONY_FACE` on the front and back of a box with balconies.
   */
  facades: Float32Array;
  indices: Uint16Array | Uint32Array;
  /**
   * The first vertex of each part of the model, in order. A part is one
   * shape a generator asked for: a box, a roof, a prism or a lone face. Its
   * vertices run to the next part's first, and its triangles use only them.
   * `simplify` drops whole parts. A model without it is one part.
   */
  parts?: Uint32Array;
  /**
   * Where a yard tree may stand on the lot (M5.5-09): x, z and the most
   * metres its crown may reach, for each spot, in the model's frame, clear
   * of the building, its drives and its paths. The decoration picks which
   * spots take a tree, by the building's id (render/decor.ts, `yardTrees`).
   */
  treeSpots?: Float32Array;
  /**
   * Where smoke or steam rises from the model (M5.5-15): x, the height of
   * the stack's or vent's top, z and its `SMOKE_KIND`, for each, in the
   * model's frame. The smoke layer draws a few puffs from each
   * (render/smoke.ts).
   */
  smokeSpots?: Float32Array;
  /**
   * Where a car may park on the lot (M5.5-10): x, z, the way its nose
   * points, radians from +x toward +z, and its `CAR_SPOT` kind, for each
   * spot, in the model's frame, on a drive or a parking pad. The street props
   * park cars in a share of them, by a hash of the seed and the building's id
   * (render/street-props.ts, `lotCars`).
   */
  carSpots?: Float32Array;
  /**
   * The rows of parking bays (M5.5-10): x0, x1 and z of the row's middle, the
   * way a parked car's nose points, and the width the bays were asked for,
   * for each, in the model's frame. The row has as many bays as its painted
   * lines on the stretched lot (`baysAlong`), each a car spot of kind
   * `CAR_SPOT.bay`.
   */
  bayRows?: Float32Array;
  /**
   * Where a drive, a lane or a path meets the lot's edge at a road (M5.5-10):
   * x0, x1 and the z of that edge, for each, in the model's frame. No street
   * tree, hydrant or parked car stands in front of one.
   */
  driveMouths?: Float32Array;
  /**
   * Where a trailer may stand at a loading dock or along a loading wall
   * (M5.7-16): x and z of its middle and the way its front points, radians
   * from +x toward +z, `TRAILER_SPOT_STRIDE` floats each, in the model's
   * frame, in the order they fill: the first is taken first. The yard goods
   * near the camera stand a trailer in as many as the building's freight
   * asks for (render/yard-goods.ts).
   */
  trailerSpots?: Float32Array;
  /**
   * Where a stack of shipping containers may stand in a yard (M5.7-16): x
   * and z of its middle, the way its doors face, radians from +x toward +z,
   * and the most containers the stack holds, one on another,
   * `CONTAINER_SPOT_STRIDE` floats each, in the model's frame, in the order
   * they fill.
   */
  containerSpots?: Float32Array;
  /**
   * The flat roofs a roof kit may stand on (M5.5-13): x0, x1, z0, z1 and the
   * height of the roof's top, `ROOF_STRIDE` floats each, in the model's
   * frame. The parts near the camera place each one's kit by a hash of the
   * building (render/building-parts.ts), clear of its edges and of `solids`.
   */
  roofs?: Float32Array;
  /**
   * What stands on or over the roofs (M5.5-13): x0, x1, y0, y1, z0, z1 of
   * every box, prism and pitched roof reaching above the ground floor,
   * `SOLID_STRIDE` floats each: a tower on its podium, a plant room, a
   * chimney, the floors over a terrace. No kit part stands in one.
   */
  solids?: Float32Array;
  /**
   * The walls that take parts near the camera at Balanced and High (M5.5-13): x0, x1, y0,
   * y1, z0, z1 of the box, its floor height, its window spacing, its
   * `FACADE` kind and its `WALL_PARTS`, `WALL_STRIDE` floats each.
   */
  walls?: Float32Array;
}

/** Floats per flat roof in `roofs`. */
export const ROOF_STRIDE = 5;
/** Floats per box in `solids`. */
export const SOLID_STRIDE = 6;
/** Floats per wall in `walls`. */
export const WALL_STRIDE = 10;

/**
 * The parts a box's walls take near the camera at Balanced and High (M5.5-13), as bits:
 * a cornice round its top, balconies on its front and back at each floor
 * above the ground, and an entrance in the middle of its front at the
 * ground. The generator says which, since it knows what the building is.
 */
export const WALL_PARTS = { cornice: 1, balconies: 2, entrance: 4 } as const;

/**
 * Metres a box's balconies can reach out from its front and back (render/building-parts.ts): its solid is grown by
 * this along z, so no roof kit stands under a balcony on a roof below it.
 */
export const BALCONY_REACH = 1.5;

/** A box whose foot is lower than this stands on the ground: its ground floor is at the street and takes no balcony. */
export const BALCONY_GROUND = 1.5;

/** Solids no higher than this over the ground are left out of `solids`: a kit stands on a roof, never this low. */
const SOLID_FLOOR = 1;

/** What a car spot is (`carSpots`): on a drive or a parking pad, or in a car park's bay. */
export const CAR_SPOT = { drive: 0, bay: 1 } as const;

/** What rises from a smoke spot (M5.5-15): grey smoke from a stack, or white steam from a vent. */
export const SMOKE_KIND = { smoke: 0, steam: 1 } as const;
export type SmokeKind = keyof typeof SMOKE_KIND;
/** Floats per smoke spot: x, the top's height, z and the `SMOKE_KIND`. */
export const SMOKE_SPOT_STRIDE = 4;
export type CarSpotKind = (typeof CAR_SPOT)[keyof typeof CAR_SPOT];
/** Floats per car spot in `carSpots`. */
export const CAR_SPOT_STRIDE = 4;
/** Floats per row in `bayRows`. */
export const BAY_ROW_STRIDE = 5;
/**
 * The trailers and shipping containers standing in industrial yards (M5.7-16), metres: a 40-foot box trailer and a
 * 20-foot ISO container (ISO 668), the most containers a stack holds, and the gap left round each. The models place
 * their spots by these, and the yard goods draw them at this size (render/yard-goods-meshes.ts).
 */
export const YARD_GOODS = {
  trailer: { long: 12.2, wide: 2.6, high: 4 },
  container: { long: 6.06, wide: 2.44, high: 2.59, tiers: 2 },
  gap: 0.6,
} as const;
/** Floats per spot in `trailerSpots`: x, z and the way its front points. */
export const TRAILER_SPOT_STRIDE = 3;
/** Floats per spot in `containerSpots`: x, z, the way its doors face and the most containers in the stack. */
export const CONTAINER_SPOT_STRIDE = 4;

/** How many bays a row of `bayRows` over x0..x1, of bays `wide` metres, holds on a lot stretched by `sx` along x: as many as its painted lines (`baysOn`). */
export function baysAlong(x0: number, x1: number, wide: number, sx: number): number {
  return Math.floor(((x1 - x0) / wide) * sx + 0.5);
}

type Vec3 = readonly [number, number, number];

/**
 * How many window bays vertex `v`'s face of `m` takes, on a lot stretched
 * by `sx` along x and `sz` along z: its length in windows, rounded, so each
 * bay is a little wider or narrower than the generator asked and every
 * window is whole. A face under half a window long has none. The shader
 * works the same out (render/building-meshes.ts).
 */
export function baysOn(m: Pick<ModelArrays, "facades">, v: number, sx: number, sz: number): number {
  const span = m.facades[v * 4 + 2] ?? 0;
  return Math.floor(Math.abs(span) * (span >= 0 ? sx : sz) + 0.5);
}

const NO_FACADE: Facade = { kind: FACADE.none, spacing: 1, floor: 1 };

/** Collects faces and writes them out as a `ModelArrays`. */
export class ModelBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly surfaces: number[] = [];
  private readonly facades: number[] = [];
  private readonly indices: number[] = [];
  private readonly parts: number[] = [];
  private readonly spots: number[] = [];
  private readonly smokes: number[] = [];
  private readonly cars: number[] = [];
  private readonly mouths: number[] = [];
  private readonly bays: number[] = [];
  private readonly trailers: number[] = [];
  private readonly containers: number[] = [];
  private readonly roofList: number[] = [];
  private readonly solidList: number[] = [];
  private readonly wallList: number[] = [];
  /** Above zero while a shape adds its faces, so they make one part. */
  private depth = 0;

  /** Starts a part, unless a shape that started one is adding its faces. */
  private open(): void {
    if (this.depth++ === 0) this.parts.push(this.positions.length / 3);
  }

  private close(): void {
    this.depth--;
  }

  /**
   * One flat face, a triangle or a convex quad, wound so its normal points
   * away from `inside`. Its facade coordinates come from `facade`, measured
   * from the bottom at `base`.
   */
  face(points: readonly Vec3[], surface: Surface, inside: Vec3, facade: Facade = NO_FACADE, base = 0): void {
    this.open();
    this.addFace(points, surface, inside, facade, base);
    this.close();
  }

  private addFace(points: readonly Vec3[], surface: Surface, inside: Vec3, facade: Facade, base: number): void {
    let pts = points;
    const [a, b, c] = pts as [Vec3, Vec3, Vec3];
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len;
    ny /= len;
    nz /= len;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of pts) {
      cx += p[0] / pts.length;
      cy += p[1] / pts.length;
      cz += p[2] / pts.length;
    }
    if ((cx - inside[0]) * nx + (cy - inside[1]) * ny + (cz - inside[2]) * nz < 0) {
      pts = [...pts].reverse();
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    // A wall runs along x when it faces ±z, and along z when it faces ±x.
    const axis = Math.abs(nz) >= Math.abs(nx) ? 0 : 1;
    let from = Infinity;
    let to = -Infinity;
    for (const p of pts) {
      from = Math.min(from, axis === 0 ? p[0] : p[2]);
      to = Math.max(to, axis === 0 ? p[0] : p[2]);
    }
    const length = to - from;
    const span = length / facade.spacing;
    const start = this.positions.length / 3;
    for (const p of pts) {
      this.positions.push(p[0], p[1], p[2]);
      this.normals.push(nx, ny, nz);
      this.surfaces.push(surface);
      // `first` rides on `along`: the shader counts cells as `along` times the span rounded (render/building-meshes.ts).
      const along = (length > 1e-9 ? ((axis === 0 ? p[0] : p[2]) - from) / length : 0) + (facade.first ?? 0) / Math.max(1, Math.round(span));
      this.facades.push(along, (p[1] - base) / facade.floor, axis === 0 ? span : -span, facade.kind);
    }
    for (let k = 1; k + 1 < pts.length; k++) this.indices.push(start, start + k, start + k + 1);
  }

  /**
   * A box from (x0, y0, z0) to (x1, y1, z1). Its four walls are `wall` with
   * `facade`; its top is `top`, or left open when null. No bottom: it stands
   * on something.
   */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, wall: Surface, top: Surface | null, facade: Facade = NO_FACADE, parts = 0): void {
    if (x1 - x0 < 1e-6 || y1 - y0 < 1e-6 || z1 - z0 < 1e-6) return;
    const reach = parts & WALL_PARTS.balconies ? BALCONY_REACH : 0;
    this.solid(x0, x1, y0, y1, z0 - reach, z1 + reach);
    if (parts !== 0) this.wallList.push(x0, x1, y0, y1, z0, z1, facade.floor, facade.spacing, facade.kind, parts);
    this.open();
    const mid: Vec3 = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    // The front and back carry the balconies' flag, so the facade shader paints them far from the camera (#764).
    const level = y0 < BALCONY_GROUND ? 1 : 2;
    const fronts = parts & WALL_PARTS.balconies && facade.kind !== FACADE.none ? { ...facade, kind: (facade.kind + BALCONY_FACE * level) as FacadeKind } : facade;
    this.face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], wall, mid, fronts, y0);
    this.face([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], wall, mid, fronts, y0);
    this.face([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], wall, mid, facade, y0);
    this.face([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], wall, mid, facade, y0);
    if (top !== null) this.face([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], top, [mid[0], y0, mid[2]]);
    this.close();
  }

  /**
   * A gable roof over x0..x1, z0..z1 from height `y`, rising `rise` metres
   * to a ridge along x (`alongX`) or along z, overhanging by `eave`. The
   * slopes are `roof` and the gable ends `wall`. The gable ends stand at the
   * edge of the overhang, over a soffit under it, so no ray from above gets
   * under a slope where it overhangs a gable end (issue #503).
   */
  gable(x0: number, x1: number, z0: number, z1: number, y: number, rise: number, alongX: boolean, roof: Surface, wall: Surface, eave = 0.4): void {
    const top = y + rise;
    this.solid(x0 - eave, x1 + eave, y, top, z0 - eave, z1 + eave);
    this.open();
    if (alongX) {
      const zm = (z0 + z1) / 2;
      const inside: Vec3 = [(x0 + x1) / 2, y, zm];
      const e0 = x0 - eave;
      const e1 = x1 + eave;
      this.face([[e0, y, z1 + eave], [e1, y, z1 + eave], [e1, top, zm], [e0, top, zm]], roof, inside);
      this.face([[e1, y, z0 - eave], [e0, y, z0 - eave], [e0, top, zm], [e1, top, zm]], roof, inside);
      // The gable ends reach out under the eaves, so no gap is left between an end and the slopes to see into the roof through.
      this.face([[e0, y, z0 - eave], [e0, y, z1 + eave], [e0, top, zm]], wall, inside);
      this.face([[e1, y, z1 + eave], [e1, y, z0 - eave], [e1, top, zm]], wall, inside);
      if (eave > 0) {
        const above: Vec3 = [(x0 + x1) / 2, y + 1, zm];
        this.face([[e0, y, z0 - eave], [x0, y, z0 - eave], [x0, y, z1 + eave], [e0, y, z1 + eave]], wall, above);
        this.face([[x1, y, z0 - eave], [e1, y, z0 - eave], [e1, y, z1 + eave], [x1, y, z1 + eave]], wall, above);
      }
    } else {
      const xm = (x0 + x1) / 2;
      const inside: Vec3 = [xm, y, (z0 + z1) / 2];
      const e0 = z0 - eave;
      const e1 = z1 + eave;
      this.face([[x1 + eave, y, e1], [x1 + eave, y, e0], [xm, top, e0], [xm, top, e1]], roof, inside);
      this.face([[x0 - eave, y, e0], [x0 - eave, y, e1], [xm, top, e1], [xm, top, e0]], roof, inside);
      this.face([[x0 - eave, y, e1], [x1 + eave, y, e1], [xm, top, e1]], wall, inside);
      this.face([[x1 + eave, y, e0], [x0 - eave, y, e0], [xm, top, e0]], wall, inside);
      if (eave > 0) {
        const above: Vec3 = [xm, y + 1, (z0 + z1) / 2];
        this.face([[x0 - eave, y, e0], [x1 + eave, y, e0], [x1 + eave, y, z0], [x0 - eave, y, z0]], wall, above);
        this.face([[x0 - eave, y, z1], [x1 + eave, y, z1], [x1 + eave, y, e1], [x0 - eave, y, e1]], wall, above);
      }
    }
    this.close();
  }

  /**
   * A hip roof over x0..x1, z0..z1 from height `y`, rising `rise` metres to
   * a ridge along the longer side, or to a point over a square.
   */
  hip(x0: number, x1: number, z0: number, z1: number, y: number, rise: number, roof: Surface, eave = 0.4): void {
    this.solid(x0 - eave, x1 + eave, y, y + rise, z0 - eave, z1 + eave);
    const a0 = x0 - eave;
    const a1 = x1 + eave;
    const b0 = z0 - eave;
    const b1 = z1 + eave;
    const w = a1 - a0;
    const d = b1 - b0;
    const top = y + rise;
    const inside: Vec3 = [(x0 + x1) / 2, y, (z0 + z1) / 2];
    this.open();
    if (w >= d) {
      const zm = (b0 + b1) / 2;
      const r0 = a0 + d / 2;
      const r1 = Math.max(r0, a1 - d / 2);
      this.face([[a0, y, b1], [a1, y, b1], [r1, top, zm], [r0, top, zm]], roof, inside);
      this.face([[a1, y, b0], [a0, y, b0], [r0, top, zm], [r1, top, zm]], roof, inside);
      this.face([[a0, y, b0], [a0, y, b1], [r0, top, zm]], roof, inside);
      this.face([[a1, y, b1], [a1, y, b0], [r1, top, zm]], roof, inside);
    } else {
      const xm = (a0 + a1) / 2;
      const r0 = b0 + w / 2;
      const r1 = Math.max(r0, b1 - w / 2);
      this.face([[a1, y, b1], [a1, y, b0], [xm, top, r0], [xm, top, r1]], roof, inside);
      this.face([[a0, y, b0], [a0, y, b1], [xm, top, r1], [xm, top, r0]], roof, inside);
      this.face([[a0, y, b1], [a1, y, b1], [xm, top, r1]], roof, inside);
      this.face([[a1, y, b0], [a0, y, b0], [xm, top, r0]], roof, inside);
    }
    this.close();
  }

  /** An upright prism of `sides` sides around (x, z), radius `r`, from y0 to y1, with a lid of `top`. */
  prism(x: number, z: number, r: number, y0: number, y1: number, sides: number, wall: Surface, top: Surface | null): void {
    const inside: Vec3 = [x, (y0 + y1) / 2, z];
    this.solid(x - r, x + r, y0, y1, z - r, z + r);
    this.open();
    const ring: Vec3[] = [];
    for (let k = 0; k < sides; k++) {
      const a = ((k + 0.5) / sides) * Math.PI * 2;
      ring.push([x + Math.cos(a) * r, 0, z + Math.sin(a) * r]);
    }
    for (let k = 0; k < sides; k++) {
      const p = ring[k] as Vec3;
      const q = ring[(k + 1) % sides] as Vec3;
      this.face([[p[0], y0, p[2]], [q[0], y0, q[2]], [q[0], y1, q[2]], [p[0], y1, p[2]]], wall, inside);
    }
    if (top !== null) this.lid(x, z, y0, y1, ring, sides, top);
    this.close();
  }

  /**
   * A dome of `sides` sides around (x, z): radius `r` at height `y`, rising
   * `rise` metres to a point, in `rings` bands that bend in towards the top
   * as a quarter circle does. Each band is flat faced, so it reads as
   * stylised as the rest. All `surface`.
   */
  dome(x: number, z: number, r: number, y: number, rise: number, sides: number, rings: number, surface: Surface): void {
    const inside: Vec3 = [x, y, z];
    this.solid(x - r, x + r, y, y + rise, z - r, z + r);
    this.open();
    const at = (ring: number, k: number): Vec3 => {
      const t = (ring / rings) * (Math.PI / 2);
      const a = ((k + 0.5) / sides) * Math.PI * 2;
      const rr = r * Math.cos(t);
      return [x + Math.cos(a) * rr, y + rise * Math.sin(t), z + Math.sin(a) * rr];
    };
    for (let ring = 0; ring < rings - 1; ring++) {
      for (let k = 0; k < sides; k++) this.face([at(ring, k), at(ring, k + 1), at(ring + 1, k + 1), at(ring + 1, k)], surface, inside);
    }
    const apex: Vec3 = [x, y + rise, z];
    for (let k = 0; k < sides; k++) this.face([at(rings - 1, k), at(rings - 1, k + 1), apex], surface, inside);
    this.close();
  }

  private lid(x: number, z: number, y0: number, y1: number, ring: readonly Vec3[], sides: number, top: Surface): void {
    // A fan from the middle, so the lid is a convex set of triangles.
    for (let k = 0; k < sides; k++) {
      const p = ring[k] as Vec3;
      const q = ring[(k + 1) % sides] as Vec3;
      this.face([[x, y1, z], [p[0], y1, p[2]], [q[0], y1, q[2]]], top, [x, y0, z]);
    }
  }

  /** A stack or vent at (x, z) whose top is `y` up, from which smoke or steam rises (M5.5-15). */
  smokeSpot(x: number, y: number, z: number, kind: SmokeKind): void {
    this.smokes.push(x, y, z, SMOKE_KIND[kind]);
  }

  /** A spot where a yard tree may stand, its crown reaching at most `r` metres from (x, z). */
  treeSpot(x: number, z: number, r: number): void {
    this.spots.push(x, z, r);
  }

  /** A spot of kind `kind` where a car may park, centred on (x, z), its nose pointing `heading` radians from +x toward +z. */
  carSpot(x: number, z: number, heading: number, kind: CarSpotKind): void {
    this.cars.push(x, z, heading, kind);
  }

  /** A row of parking bays `wide` metres each over x0..x1, its middle at z, a car parked there pointing `heading`. */
  bayRow(x0: number, x1: number, z: number, heading: number, wide: number): void {
    this.bays.push(Math.min(x0, x1), Math.max(x0, x1), z, heading, wide);
  }

  /** A spot where a trailer may stand, centred on (x, z), its front pointing `heading` radians from +x toward +z (M5.7-16). */
  trailerSpot(x: number, z: number, heading: number): void {
    this.trailers.push(x, z, heading);
  }

  /** A spot in a yard where up to `tiers` shipping containers may stand one on another, centred on (x, z), along `heading` (M5.7-16). */
  containerSpot(x: number, z: number, heading: number, tiers: number): void {
    this.containers.push(x, z, heading, tiers);
  }

  /** A drive, lane or path over x0..x1 meeting the lot's edge at z, where it reaches a road. */
  driveMouth(x0: number, x1: number, z: number): void {
    this.mouths.push(Math.min(x0, x1), Math.max(x0, x1), z);
  }

  /** A flat roof over x0..x1, z0..z1 whose top is at `y`, where a roof kit may stand (M5.5-13). */
  flatRoof(x0: number, x1: number, z0: number, z1: number, y: number): void {
    this.roofList.push(x0, x1, z0, z1, y);
  }

  /** Something standing over x0..x1, y0..y1, z0..z1 that no roof kit part may stand in, if it reaches above the ground floor. */
  solid(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
    if (y1 > SOLID_FLOOR) this.solidList.push(x0, x1, y0, y1, z0, z1);
  }

  /** Vertices so far. */
  get vertexCount(): number {
    return this.positions.length / 3;
  }

  build(): ModelArrays {
    const n = this.vertexCount;
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      surfaces: new Float32Array(this.surfaces),
      facades: new Float32Array(this.facades),
      indices: n > 0xffff ? new Uint32Array(this.indices) : new Uint16Array(this.indices),
      parts: Uint32Array.from(this.parts),
      ...(this.spots.length > 0 ? { treeSpots: new Float32Array(this.spots) } : {}),
      ...(this.smokes.length > 0 ? { smokeSpots: new Float32Array(this.smokes) } : {}),
      ...(this.cars.length > 0 ? { carSpots: new Float32Array(this.cars) } : {}),
      ...(this.mouths.length > 0 ? { driveMouths: new Float32Array(this.mouths) } : {}),
      ...(this.bays.length > 0 ? { bayRows: new Float32Array(this.bays) } : {}),
      ...(this.trailers.length > 0 ? { trailerSpots: new Float32Array(this.trailers) } : {}),
      ...(this.containers.length > 0 ? { containerSpots: new Float32Array(this.containers) } : {}),
      ...(this.roofList.length > 0 ? { roofs: new Float32Array(this.roofList), solids: new Float32Array(this.solidList) } : {}),
      ...(this.wallList.length > 0 ? { walls: new Float32Array(this.wallList) } : {}),
    };
  }
}

/**
 * `m` with the triangles of its `DETAIL_SURFACES`, its fences and hedges,
 * moved to the end of its indices, and how many indices come before them:
 * drawing only those leaves the detail out (`yardDetail` in VISUAL_FEATURES,
 * M5.5-09). The vertices are unchanged and the other triangles keep their order.
 */
export function detailLast(m: ModelArrays): { model: ModelArrays; solid: number } {
  const solid: number[] = [];
  const detail: number[] = [];
  for (let k = 0; k + 2 < m.indices.length; k += 3) {
    const a = m.indices[k] ?? 0;
    (DETAIL_SURFACES.includes(m.surfaces[a] ?? 0) ? detail : solid).push(a, m.indices[k + 1] ?? 0, m.indices[k + 2] ?? 0);
  }
  if (detail.length === 0) return { model: m, solid: m.indices.length };
  const indices = m.indices instanceof Uint32Array ? new Uint32Array(m.indices.length) : new Uint16Array(m.indices.length);
  indices.set(solid);
  indices.set(detail, solid.length);
  return { model: { ...m, indices }, solid: solid.length };
}

/**
 * What `simplify` drops, in metres. A part's size is measured above the
 * ground, so a base that reaches down to meet a slope counts only what shows.
 */
export interface SimplifyLimits {
  /** A part whose middle size is under this is a post, a mast, a stoop or a canopy. */
  minSpan: number;
  /** A part whose largest size is under this is a small fitting. */
  minSize: number;
  /** A part at least this tall above the ground stays whatever its other sizes, so masts and chimneys keep the skyline. */
  keepHeight: number;
}

/**
 * A model with its small parts and its lot ground left out, for drawing far
 * from the camera (render/building-lod.ts). What stays is the model's own
 * geometry, so its shape, colours and window pattern are the full model's.
 * A part goes when it is all lot ground (`GROUND_SURFACES`) or all shopfront (`SHOP_CODES`, drawn near the camera at
 * Balanced and High only) or steps and docks (`STEP_CODE`), or small by `limits` and not tall. A model with
 * no parts, or with nothing left, is returned as it is.
 */
export function simplify(m: ModelArrays, limits: SimplifyLimits): ModelArrays {
  const total = m.surfaces.length;
  const starts = m.parts && m.parts.length > 0 ? m.parts : Uint32Array.of(0);
  const keep = new Uint8Array(total);
  for (let p = 0; p < starts.length; p++) {
    const from = starts[p] ?? 0;
    const to = p + 1 < starts.length ? (starts[p + 1] ?? total) : total;
    if (!m.parts || keepPart(m, from, to, limits)) keep.fill(1, from, to);
  }
  const map = new Int32Array(total).fill(-1);
  let n = 0;
  for (let v = 0; v < total; v++) if (keep[v]) map[v] = n++;
  if (n === total || n === 0) return m;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const surfaces = new Float32Array(n);
  const facades = new Float32Array(n * 4);
  for (let v = 0; v < total; v++) {
    const to = map[v] ?? -1;
    if (to < 0) continue;
    positions.set(m.positions.subarray(v * 3, v * 3 + 3), to * 3);
    normals.set(m.normals.subarray(v * 3, v * 3 + 3), to * 3);
    surfaces[to] = m.surfaces[v] ?? 0;
    facades.set(m.facades.subarray(v * 4, v * 4 + 4), to * 4);
  }
  const indices: number[] = [];
  for (let k = 0; k + 2 < m.indices.length; k += 3) {
    const a = map[m.indices[k] ?? 0] ?? -1;
    const b = map[m.indices[k + 1] ?? 0] ?? -1;
    const c = map[m.indices[k + 2] ?? 0] ?? -1;
    if (a >= 0 && b >= 0 && c >= 0) indices.push(a, b, c);
  }
  return {
    positions,
    normals,
    surfaces,
    facades,
    indices: n > 0xffff ? Uint32Array.from(indices) : Uint16Array.from(indices),
    parts: Uint32Array.from(starts.filter((s) => keep[s] === 1 && s < total).map((s) => map[s] ?? 0)),
  };
}

/** The surfaces a far form leaves out: the lot's ground, the shopfronts, and steps and docks. */
const AWAY: readonly number[] = [...GROUND_SURFACES, ...DETAIL_SURFACES];

/** Whether vertices `from` to `to` of a model make a part worth drawing far away. */
function keepPart(m: ModelArrays, from: number, to: number, limits: SimplifyLimits): boolean {
  if (to <= from) return false;
  let ground = true;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let v = from; v < to; v++) {
    if (!AWAY.includes(m.surfaces[v] ?? 0)) ground = false;
    const x = m.positions[v * 3] ?? 0;
    const y = m.positions[v * 3 + 1] ?? 0;
    const z = m.positions[v * 3 + 2] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  if (ground || maxY <= 0) return false;
  const height = maxY - Math.max(minY, 0);
  if (height >= limits.keepHeight) return true;
  const sizes = [maxX - minX, height, maxZ - minZ].sort((a, b) => a - b);
  return (sizes[1] ?? 0) >= limits.minSpan && (sizes[2] ?? 0) >= limits.minSize;
}
