// Where the street props stand (M5.5-10): street trees and fire hydrants
// along the sidewalks, and cars parked on drives, in parking bays and along
// the kerb. Plain typed arrays and no three.js, so placement can be tested
// in Node.
//
// The props are decoration, as the trees are (decor.ts): not sim state,
// never saved, and nothing in the game reads them. Parked cars are not
// traffic. They come from the lots and the roads, not from the traffic's
// assignment, and change nothing a player can read. Every one is placed by
// a hash of the seed and its segment or lot, never by Math.random, so the
// same street has the same props on every load and for every player.
//
// Along a road the places are fixed from its node A, as the street lights'
// are (road-geometry.ts, `lampStations`), and each is kept or left out by
// the clear ends at A and B, so a change at a junction only takes away or
// brings back the props near it: none moves.

import { ROAD_WIDTH_CLASSES, heightAt, type Terrain } from "@city-council/sim";
import { CARS, ROADS, STREET_PROPS } from "./config";
import { parkedFacing, roadside } from "./road-strips";
import { DECOR_STRIDE, cellHash, type DecorInstances } from "./decor";
import { PROP_STRIDE, chunkAt, type DeckLine, type KerbRun } from "./road-geometry";

/** Floats per lot car spot (render/building-meshes.ts, `parking`): the building's id, x, the ground under its lot, z, the way a car's nose points, and the spot's kind (theme/model.ts, `CAR_SPOT`). */
export const LOT_CAR_STRIDE = 6;
/** Floats per drive mouth: the x and z of its two ends along the lot's edge. */
export const MOUTH_STRIDE = 4;
/** Floats per parked car: x, y, z, the way its nose points (radians from +x toward +z), its model in `CARS.models` and its paint in the theme's car paints. */
export const PARKED_STRIDE = 6;

/** The props along the sidewalks of one chunk. */
export interface StreetProps {
  /** Street trees, `DECOR_STRIDE` floats each, as the decoration's trees (decor.ts). */
  trees: DecorInstances;
  /** Fire hydrants, `PROP_STRIDE` floats each, as the road props (road-geometry.ts). */
  hydrants: Float32Array;
  /** Cars parked along the kerb, `PARKED_STRIDE` floats each. */
  kerbCars: Float32Array;
}

/** How dense the props are: Balanced's figures, or High's (`denseProps` in VISUAL_FEATURES). */
export type Density = "balanced" | "high";

// Salts that give each kind of prop its own dice from one hash.
const SALT_TREE = 0x2b71;
const SALT_ROW = 0x65e3;
const SALT_KERB = 0x6c19;
const SALT_LOT = 0x4fd3;

/** A small stream of dice from one starting hash. Each call returns a number in [0, 1). */
function dice(start: number): () => number {
  let h = start;
  return () => {
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) + 0x6b43a9b5;
    h = Math.imul(h ^ (h >>> 13), 0x45d9f3b);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

/** The first index of `weights` whose running total passes `roll` times their sum. */
function pickWeighted(weights: readonly number[], roll: number): number {
  const total = weights.reduce((sum, w) => sum + w, 0);
  let left = roll * total;
  for (let k = 0; k < weights.length; k++) {
    left -= weights[k] ?? 0;
    if (left < 0) return k;
  }
  return weights.length - 1;
}

/**
 * Places every `spacing` metres along a run's road, the first at `phase` of
 * the spacing from node A, between its clear ends, `clear` past `from` and
 * short of `to`. Each comes with its count from node A, which its dice are
 * keyed by.
 */
function stations(run: KerbRun, spacing: number, phase: number, clear: number): { t: number; k: number }[] {
  const out: { t: number; k: number }[] = [];
  if (!(spacing > 0)) return out;
  const length = run.f.length;
  for (let k = 0, t = phase * spacing; t < length; k++, t += spacing) {
    if (t < run.from + clear || t > run.to - clear) continue;
    if (run.gores.some(([a, b]) => t > a - clear && t < b + clear)) continue;
    out.push({ t, k });
  }
  return out;
}

/**
 * Whether something `half` metres long along the road, centred on (x, z),
 * stands in front of a drive's mouth in `mouths` (`MOUTH_STRIDE` floats
 * each): within the mouth's ends and `STREET_PROPS.drive.margin` along the
 * lot's edge, and within `STREET_PROPS.drive.reach` of it across.
 */
export function inFrontOfDrive(mouths: Float32Array | null, x: number, z: number, half = 0): boolean {
  if (!mouths) return false;
  const { margin, reach } = STREET_PROPS.drive;
  const lines = mouthLines(mouths);
  for (let k = 0; k + MOUTH_LINE <= lines.length; k += MOUTH_LINE) {
    const px = x - (lines[k] ?? 0);
    const pz = z - (lines[k + 1] ?? 0);
    const along = (lines[k + 4] ?? 0) + margin + half;
    // Further off than the box's corner: outside it whichever way it is turned. Most mouths of a chunk are, for any one point.
    if (px * px + pz * pz > (along * along + reach * reach) * FAR) continue;
    const ux = lines[k + 2] ?? 0;
    const uz = lines[k + 3] ?? 0;
    if (Math.abs(px * ux + pz * uz) < along && Math.abs(px * uz - pz * ux) < reach) return true;
  }
  return false;
}

/** Numbers a mouth has in `mouthLines`: its middle's x and z, the unit vector along it, and half its length. */
const MOUTH_LINE = 5;
/** A hair over one, so rounding never takes a mouth for out of reach when the test along and across would not. */
const FAR = 1.001;
/** Each array of mouths worked out once: a chunk's props ask about every station along its kerbs. */
const mouthLinesOf = new WeakMap<Float32Array, Float64Array>();

/** `mouths` (`MOUTH_STRIDE` floats each) as `MOUTH_LINE` numbers each, leaving out a mouth of no length. */
function mouthLines(mouths: Float32Array): Float64Array {
  const kept = mouthLinesOf.get(mouths);
  if (kept) return kept;
  const out = new Float64Array(Math.floor(mouths.length / MOUTH_STRIDE) * MOUTH_LINE);
  let n = 0;
  for (let k = 0; k + MOUTH_STRIDE <= mouths.length; k += MOUTH_STRIDE) {
    const x0 = mouths[k] ?? 0;
    const z0 = mouths[k + 1] ?? 0;
    const x1 = mouths[k + 2] ?? 0;
    const z1 = mouths[k + 3] ?? 0;
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 1e-6) continue;
    out[n] = (x0 + x1) / 2;
    out[n + 1] = (z0 + z1) / 2;
    out[n + 2] = (x1 - x0) / len;
    out[n + 3] = (z1 - z0) / len;
    out[n + 4] = len / 2;
    n += MOUTH_LINE;
  }
  const lines = out.subarray(0, n);
  mouthLinesOf.set(mouths, lines);
  return lines;
}

/** How far past a deck's edge a street tree's crown may reach, metres: no tree stands nearer a bridge or a raised road over its street. */
const CROWN_REACH = 3.5;

/** Whether (x, z) is within `reach` of the deck of any of `decks`, across. */
export function underDeck(decks: readonly DeckLine[], x: number, z: number, reach: number): boolean {
  for (const d of decks) {
    const p = d.points;
    const r = d.half + reach;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const ax = p[k] ?? 0;
      const az = p[k + 1] ?? 0;
      const ex = (p[k + 2] ?? 0) - ax;
      const ez = (p[k + 3] ?? 0) - az;
      const len2 = ex * ex + ez * ez;
      const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / len2)) : 0;
      const dx = x - (ax + ex * u);
      const dz = z - (az + ez * u);
      if (dx * dx + dz * dz < r * r) return true;
    }
  }
  return false;
}

/** Whether `t` is within `gap` of any of `others`. */
const near = (t: number, others: readonly number[], gap: number) => others.some((o) => Math.abs(o - t) < gap);

/**
 * The street props of chunk `chunk`, along the roadsides in `runs` (road-geometry.ts, `kerbRuns`), clear of the drive
 * mouths near it (`MOUTH_STRIDE` floats each). Only props standing in `chunk` are kept, so each chunk places its own
 * and a prop on a road through two chunks stands in one. Where each stands comes from the road's row of slots
 * (road-strips.ts, `roadside`, M5.6-03): hydrants on a sidewalk; street trees in a verge a whole slot wide, or with
 * none on the sidewalk; cars along the kerb only in a parking slot, one to a bay. No tree stands under the bridges
 * and raised roads in `decks` (road-geometry.ts, `deckLines`).
 */
export function placeStreetProps(
  seed: number,
  terrain: Terrain,
  chunk: number,
  runs: readonly KerbRun[],
  mouths: Float32Array | null,
  density: Density,
  paints: number,
  decks: readonly DeckLine[] = [],
): StreetProps {
  const P = STREET_PROPS;
  const kerbHeight = ROADS.sidewalks.kerbHeight;
  const trees: number[] = [];
  const hydrants: number[] = [];
  const kerbCars: number[] = [];
  const share = P.parked.share[density];
  for (const run of runs) {
    const f = run.f;
    const side = roadside(f.type, run.side);
    /** The point `o` metres out from the centre line on this run's side at `t`, its frame, and whether it stands in this chunk clear of every drive. */
    const at = (t: number, o: number, along = 0) => {
      const c = f.frame(t);
      const x = c.x + c.nx * o * run.side;
      const z = c.z + c.nz * o * run.side;
      const ok = chunkAt(x, z) === chunk && !inFrontOfDrive(mouths, x, z, along);
      return { c, x, z, ok };
    };
    const placed: number[] = [];
    if (side.sidewalk > 0) {
      for (const { t } of stations(run, P.hydrants.spacing, P.hydrants.phase, P.clear)) {
        if (near(t, run.lamps, P.hydrants.fromLamp)) continue;
        const { c, x, z, ok } = at(t, side.kerb + P.hydrants.inset);
        placed.push(t);
        if (!ok) continue;
        // Its pumper outlet, on the model's +z, faces the road: three.js turns +z to (sin, cos) of the angle.
        hydrants.push(x, heightAt(terrain, x, z) + kerbHeight, z, Math.atan2(-c.nx * run.side, -c.nz * run.side));
      }
    }
    // In a whole verge's middle, on the grass; with none, onto the sidewalk from its kerb.
    const verge = side.verge && side.verge.width >= ROAD_WIDTH_CLASSES.slotWidth - 1e-9 ? side.verge.middle : null;
    const treeAt = verge ?? (side.sidewalk > 0 ? side.kerb + P.trees.inset : null);
    const treeSpacing = P.trees.spacing[density][f.type.class] ?? 0;
    if (treeAt !== null) {
      // A straight planting row takes its shade from the centre line, independent
      // of the kerb, chunk, segment id and which end was drawn first. Orient
      // every line eastward, or southward on a north-south road.
      const sign = (f.dx || f.dz) < 0 ? -1 : 1;
      const offset = Math.round(sign * (f.dx * f.az - f.dz * f.ax));
      const heading = Math.round(sign * f.dz * 1000);
      const row = cellHash(seed, offset, heading, SALT_ROW) / 4294967296;
      for (const { t, k } of stations(run, treeSpacing, 0.5, P.clear)) {
        if (near(t, run.lamps, P.trees.fromLamp) || near(t, placed, P.trees.fromLamp)) continue;
        const { c, x, z, ok } = at(t, treeAt);
        if (!ok || underDeck(decks, x, z, CROWN_REACH)) continue;
        const roll = dice(cellHash(seed, run.seg, 2 * k + (run.side > 0 ? 1 : 0), SALT_TREE));
        const height = P.trees.height.least + (P.trees.height.most - P.trees.height.least) * roll();
        // On a bend follow the local bearing, which also survives a split.
        const shade = f.curved ? c.dx * c.dx : row;
        // Sunk a little, so its base meets the sidewalk or the grass.
        trees.push(x, heightAt(terrain, x, z) + (verge === null ? kerbHeight : 0) - 0.1, z, height, roll() * 2 * Math.PI, shade);
      }
    }
    const slot = P.parked.kerbSlot;
    const facing = parkedFacing(f.type, run.side);
    side.parking.forEach((middle, row) => {
      // One car to a bay, in the middle of the bay marks (road-geometry.ts, `bayMarks`).
      for (const { t, k } of stations(run, slot, 0.5, P.clear + slot / 2)) {
        const roll = dice(cellHash(seed, run.seg, 2 * (k * 8 + row) + (run.side > 0 ? 1 : 0), SALT_KERB));
        if (roll() >= share.kerb) continue;
        const model = pickWeighted(
          CARS.models.map((m) => m.share),
          roll(),
        );
        const { c, x, z, ok } = at(t, middle, slot / 2);
        if (!ok) continue;
        // With the traffic in the lane beside it.
        const heading = facing > 0 ? Math.atan2(c.dz, c.dx) : Math.atan2(-c.dz, -c.dx);
        kerbCars.push(x, heightAt(terrain, x, z), z, heading, model, Math.floor(roll() * paints));
      }
    });
  }
  return {
    trees: { count: trees.length / DECOR_STRIDE, data: Float32Array.from(trees) },
    hydrants: Float32Array.from(hydrants),
    kerbCars: Float32Array.from(kerbCars),
  };
}

/** Metres a parked car stands over the ground under its lot: on a drive's paving, or the asphalt of a bay. */
const ON_LOT = 0.12;

/**
 * The cars parked on the lots whose spots `spots` holds (`LOT_CAR_STRIDE`
 * floats each, every building's together), `PARKED_STRIDE` floats each. A
 * spot takes a car by the share of its kind at `density`, and the car's
 * model, its paint and whether it backed into a bay by dice from a hash of
 * the seed, the building's id and the spot's place among the building's:
 * the same lot parks the same cars every time it is drawn.
 */
export function lotCars(seed: number, spots: Float32Array | null, density: Density, paints: number): Float32Array {
  const out: number[] = [];
  if (!spots) return new Float32Array(0);
  const share = STREET_PROPS.parked.share[density];
  let id = -1;
  let k = 0;
  for (let o = 0; o + LOT_CAR_STRIDE <= spots.length; o += LOT_CAR_STRIDE) {
    const building = spots[o] ?? 0;
    k = building === id ? k + 1 : 0;
    id = building;
    const roll = dice(cellHash(seed, building, k, SALT_LOT));
    const bay = (spots[o + 5] ?? 0) > 0.5;
    if (roll() >= (bay ? share.bay : share.drive)) continue;
    const model = pickWeighted(
      CARS.models.map((m) => m.share),
      roll(),
    );
    const paint = Math.floor(roll() * paints);
    // One car in four backs into its bay.
    const turn = bay && roll() < 0.25 ? Math.PI : 0;
    out.push(spots[o + 1] ?? 0, (spots[o + 2] ?? 0) + ON_LOT, spots[o + 3] ?? 0, (spots[o + 4] ?? 0) + turn, model, paint);
  }
  return Float32Array.from(out);
}

/** Every tree, hydrant and parked car in `props` and `lot` drawn as a count, for the debug panel and tests. */
export function propCounts(props: StreetProps, lot: Float32Array): { trees: number; hydrants: number; parkedCars: number } {
  return { trees: props.trees.count, hydrants: props.hydrants.length / PROP_STRIDE, parkedCars: (props.kerbCars.length + lot.length) / PARKED_STRIDE };
}
