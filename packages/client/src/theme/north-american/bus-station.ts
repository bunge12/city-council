// The bus stations (M6-24): a yard of bays under canopies with a hall behind
// them, built in code like every model of this theme. A bay is a lane along
// the road for one bus, with a platform beside it under a canopy, and the
// bays stand in rows from the road back to the hall. A bus comes in from the
// road by a lane at one end of its row and goes out by a lane at the other,
// whichever way it arrived, so it never backs up. The large station has two
// banks of rows with their own lanes side by side.
//
// Where the bays and lanes are is one table, `stationYard`, which the
// buses are driven by too (cars/station-bays.ts), so a bus stands where its
// bay is painted. All in metres on the lot of the station's kind, 32 by 32
// and 56 by 40. No lettering: the sign is a bus on a blue board, as at a stop.

import { BUS_STATIONS, ZONING_BALANCE } from "@city-council/sim";
import { FACADE, ModelBuilder, SURFACE, type ModelArrays } from "../model";
import { stationTypeId, type StationBay, type StationYard } from "../theme";
import { BASE_DEPTH, type Generator, type Lot } from "./generators";

const { wall: WALL, roof: ROOF, trim: TRIM, paving: PAVING, asphalt: ASPHALT, concrete: CONCRETE } = SURFACE;

/** A bay's lane and the platform beside it, across the rows. */
const LANE = 2.9;
const PLATFORM = 1.5;
const PITCH = LANE + PLATFORM;
/** Rows of bays, from the road back. */
const ROWS = 6;
/** From the lot's front to the middle of the first row. */
const FIRST = 1.75;
/** Half the length of a bay, its platform and its canopy along the road, a little past a bus each way. */
const HALF_BAY = 7;
/** Heights: the asphalt, its painted lines, a platform and a canopy's top. */
const TOP = 0.04;
const PAINT = 0.08;
const PLATFORM_TOP = 0.3;
const CANOPY = 4.3;
/** Metres wide of the lanes in and out, and of the marked way across the bays' lanes. */
const DRIVE = 5;
const WALK = 2;

/** A bank of bays: the x of a standing bus and of its lanes in and out. */
interface Bank {
  x: number;
  inX: number;
  outX: number;
}

/** What a kind's station is besides its rows: its banks, and its hall's height and depth behind the last platform. */
interface Plan {
  banks: readonly Bank[];
  hall: { high: number; gap: number };
}

const SMALL: Plan = { banks: [{ x: 0, inX: 14, outX: -14 }], hall: { high: 5, gap: 0.3 } };
// The two inner lanes run side by side: the right bank goes out by one and the left comes in by the other.
const LARGE: Plan = {
  banks: [
    { x: 14, inX: 26.2, outX: 1.7 },
    { x: -14, inX: -1.7, outX: -26.2 },
  ],
  hall: { high: 7.5, gap: 1.2 },
};

const PLANS: Readonly<Record<string, Plan>> = { [stationTypeId("busStation6")]: SMALL, [stationTypeId("busStation12")]: LARGE };

const rowZ = (depth: number, row: number): number => depth / 2 - FIRST - row * PITCH;
/** The x of the marked way from the sidewalk to the hall: past the noses of the last bank's buses. */
const walkX = (plan: Plan): number => (plan.banks[plan.banks.length - 1] as Bank).x - HALF_BAY - WALK / 2;
/** The z of the hall's front. */
const hallFront = (plan: Plan, depth: number): number => rowZ(depth, ROWS - 1) - LANE / 2 - PLATFORM - plan.hall.gap;

function yardOf(plan: Plan, width: number, depth: number): StationYard {
  const bays: StationBay[] = [];
  for (let row = 0; row < ROWS; row++) for (const b of plan.banks) bays.push({ x: b.x, z: rowZ(depth, row), inX: b.inX, outX: b.outX, slant: row === 0 ? 2.5 : 0 });
  return { width, depth, bays, top: TOP, door: { x: walkX(plan), z: hallFront(plan, depth) } };
}

const YARDS: ReadonlyMap<string, StationYard> = new Map(
  BUS_STATIONS.flatMap((k) => {
    const id = stationTypeId(k.id);
    const plan = PLANS[id];
    return plan ? [[id, yardOf(plan, k.width * ZONING_BALANCE.cellSize, k.depth * ZONING_BALANCE.cellSize)] as const] : [];
  }),
);

/** The yard of the station type `typeId`, or null. */
export function stationYard(typeId: string): StationYard | null {
  return YARDS.get(typeId) ?? null;
}

/** A flat sheet of `surface` at `y` over x0..x1, z0..z1: paint on the asphalt. */
function sheet(b: ModelBuilder, x0: number, x1: number, z0: number, z1: number, y: number, surface: typeof TRIM | typeof PAVING): void {
  b.face([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], surface, [(x0 + x1) / 2, y - 1, (z0 + z1) / 2]);
}

/** A canopy over the platform whose middle is at z, `half` metres each way along the road from x: a blue roof with a pale rim on posts. */
function canopy(b: ModelBuilder, x: number, z: number, half: number): void {
  const deep = PLATFORM / 2 + 0.3;
  for (const px of [-half + 1.2, 0, half - 1.2]) b.box(x + px - 0.09, x + px + 0.09, PLATFORM_TOP, CANOPY - 0.3, z - 0.09, z + 0.09, TRIM, null);
  b.box(x - half, x + half, CANOPY - 0.3, CANOPY, z - deep, z + deep, TRIM, ROOF);
  // Seen from a platform, its underside.
  b.face([[x - half, CANOPY - 0.3, z - deep], [x + half, CANOPY - 0.3, z - deep], [x + half, CANOPY - 0.3, z + deep], [x - half, CANOPY - 0.3, z + deep]], TRIM, [x, CANOPY, z]);
}

/** A bus on a board `size` wide facing the road, its middle at (x, y) on the face at z: a pale body, its window and its two wheels. */
function busSign(b: ModelBuilder, x: number, y: number, z: number, size: number): void {
  const at = (x0: number, x1: number, y0: number, y1: number, out: number, surface: typeof TRIM | typeof ROOF) => b.face([[x + x0 * size, y + y0 * size, z + out], [x + x1 * size, y + y0 * size, z + out], [x + x1 * size, y + y1 * size, z + out], [x + x0 * size, y + y1 * size, z + out]], surface, [x, y, z - 1]);
  at(-0.3, 0.3, -0.24, 0.34, 0.03, TRIM);
  at(-0.22, 0.22, 0, 0.24, 0.05, ROOF);
  for (const s of [-1, 1]) at(s * 0.2 - 0.06, s * 0.2 + 0.06, -0.34, -0.22, 0.03, TRIM);
}

/** The station planned by `plan` on `lot`. */
function station(lot: Lot, plan: Plan): ModelArrays {
  const b = new ModelBuilder();
  const [w, d] = [lot.w / 2, lot.d / 2];
  // Asphalt over the whole lot, on concrete down to the ground as every lot's cover.
  b.box(-w, w, -BASE_DEPTH, TOP, -d, d, CONCRETE, ASPHALT);
  for (const bank of plan.banks) {
    for (let row = 0; row < ROWS; row++) {
      const z = rowZ(lot.d, row);
      const p1 = z - LANE / 2;
      const p0 = p1 - PLATFORM;
      b.box(bank.x - HALF_BAY, bank.x + HALF_BAY, TOP, PLATFORM_TOP, p0, p1, CONCRETE, PAVING);
      canopy(b, bank.x, (p0 + p1) / 2, HALF_BAY);
      // The line a bus stops at, and the one along its lane's far side.
      sheet(b, bank.x - HALF_BAY, bank.x - HALF_BAY + 0.25, p1 + 0.1, z + LANE / 2 - 0.1, PAINT, TRIM);
      if (row > 0) continue;
      sheet(b, bank.x - HALF_BAY, bank.x + HALF_BAY, z + LANE / 2 + 0.05, z + LANE / 2 + 0.2, PAINT, TRIM);
    }
  }
  // Where the lanes meet the road: neighbours share one opening.
  const mouths = plan.banks.flatMap((k) => [k.inX, k.outX]).sort((p, q) => p - q);
  for (let i = 0; i < mouths.length; i++) {
    const from = mouths[i] as number;
    let to = from;
    while (i + 1 < mouths.length && (mouths[i + 1] as number) - to < DRIVE) to = mouths[++i] as number;
    b.driveMouth(Math.max(-w, from - DRIVE / 2), Math.min(w, to + DRIVE / 2), d);
  }
  // The marked way from the sidewalk to the hall, in bars as a crossing is.
  const wx = walkX(plan);
  const front = hallFront(plan, lot.d);
  for (let z = front + 0.6; z + 0.6 <= d; z += 1.2) sheet(b, wx - WALK / 2, wx + WALK / 2, z, z + 0.6, PAINT, TRIM);
  // The hall: glass along the platforms, a flat roof that reaches over the last of them, and a blue band the sign stands on.
  const { high } = plan.hall;
  const [x0, x1] = [-w + 2.2, w - 2.2];
  const back = -d + 0.5;
  sheet(b, x0, x1, front, rowZ(lot.d, ROWS - 1) - LANE / 2 - PLATFORM, PAINT, PAVING);
  b.box(x0, x1, -BASE_DEPTH, 0.35, back, front, CONCRETE, null);
  // A whole number of panes along it: the shader rounds the count at each fragment, and one half way between two would speckle.
  const spacing = (x1 - x0) / Math.round((x1 - x0) / 2.3);
  b.box(x0, x1, 0.35, high - 1.2, back, front, WALL, null, { kind: FACADE.storefront, spacing, floor: high > 6 ? (high - 1.55) / 2 : high - 1.55 });
  b.box(x0 - 0.15, x1 + 0.15, high - 1.2, high - 0.3, back - 0.15, front + 0.15, ROOF, null);
  b.box(x0 - 0.5, x1 + 0.5, high - 0.3, high, back - 0.4, front + 0.5, TRIM, TRIM);
  // The sign: a board on the hall's roof over its door, and a tall one at the road, seen down the street.
  const sx = wx;
  b.box(sx - 1.5, sx + 1.5, high, high + 2.8, front - 0.35, front - 0.1, ROOF, ROOF);
  busSign(b, sx, high + 1.4, front - 0.1, 2.8);
  const px = (plan.banks[0] as Bank).x + HALF_BAY + 1.2;
  b.box(px - 0.75, px + 0.75, TOP, 6, d - 0.3, d - 0.08, ROOF, ROOF);
  busSign(b, px, 5.1, d - 0.08, 1.4);
  return b.build();
}

/** Every bus station's generator, by `stationTypeId` of its id in economy.json (M6-24). */
export const STATION_GENERATORS: Readonly<Record<string, { generate: Generator; models: number }>> = Object.fromEntries(
  Object.entries(PLANS).map(([id, plan]) => [id, { generate: (lot: Lot) => station(lot, plan), models: 1 }]),
);
