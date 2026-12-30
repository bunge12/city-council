// Where a bus stop's sign and shelter stand (M6-05). The sim keeps a stop as
// a point on its road's centre line, served both ways (transit/stops.ts in
// the sim); on screen it is a shelter and a sign on the sidewalk to the
// right of the road from its node A, and on a two-way road a sign on the
// sidewalk across it. A one-way has the first alone. Typed numbers and no
// three.js, so placement can be tested in Node.
//
// This is a drawing of the stop and not where it is: nothing in the game
// reads it. The point can lie inside a junction, on a crossing, in front of
// a drive or at a street light, where a shelter cannot stand, so the pieces
// slide along the road to the nearest place clear of them, no further than
// `BUS_STOPS.slide`.

import { heightAt, type Terrain } from "@city-council/sim";
import { BUS_STOPS, ROADS } from "./config";
import { roadsideSpan, type RoadNet } from "./road-geometry";
import { allForward, roadside } from "./road-strips";
import { inFrontOfDrive } from "./street-props";

/** One thing a stop is drawn as: where it stands and its turn about y, its model's +z toward the road and -x the way the buses go. */
export interface StopPiece {
  kind: "sign" | "shelter";
  x: number;
  y: number;
  z: number;
  angle: number;
}

/** A stop as drawn. */
export interface StopPlace {
  seg: number;
  /** Metres from node A its pieces stand at. */
  t: number;
  /** The near side's shelter and sign, then the sign across the road, where there is one. */
  pieces: readonly StopPiece[];
  /** The sidewalk each side takes, as corners x0, z0, ..., x3, z3, for the tools' marks. */
  pads: readonly (readonly number[])[];
  /** A line on each pad along the road, x0, z0, x1, z1 (`MOUTH_STRIDE` in street-props.ts): street props keep clear of it as of a drive's mouth. */
  clear: readonly number[];
}

/** Places to try along the road, nearest the stop first: 0, 1, -1, 2, -2, ... metres off. */
const SLIDES = [0, ...Array.from({ length: BUS_STOPS.slide }, (_, k) => [k + 1, -(k + 1)]).flat()];

/** What stands on one side: its reach along the road each way from the stop's place, toward A and toward B, and its pieces' offsets. */
interface Side {
  side: -1 | 1;
  /** Metres toward A and toward B its pieces reach. */
  back: number;
  front: number;
  shelter: boolean;
}

/**
 * Where the stop `along` eighths of a metre from node A of segment `seg` is
 * drawn, clear of the drives in `mouths` (`MOUTH_STRIDE` floats each,
 * several arrays), or null where no road on the ground runs. A place clear
 * of everything wins, then one clear of the drives alone, then the stop's
 * own, kept off the junctions where the road is long enough.
 */
export function placeStopPieces(net: RoadNet, terrain: Terrain, seg: number, along: number, mouths: readonly (Float32Array | null)[] = []): StopPlace | null {
  const span = roadsideSpan(net, terrain, seg);
  if (!span) return null;
  const { f } = span;
  const S = BUS_STOPS.shelter;
  const half = S.long / 2;
  // The sign stands ahead of the shelter, where a bus's front door stops. On the right side buses go toward B.
  const near: Side = { side: 1, back: half, front: half + BUS_STOPS.sign.ahead, shelter: true };
  const sides: Side[] = [near];
  if (!allForward(f.type)) sides.push({ side: -1, back: half + BUS_STOPS.sign.ahead, front: 0, shelter: false });
  const reachBack = Math.max(...sides.map((s) => s.back)) + BUS_STOPS.clear;
  const reachFront = Math.max(...sides.map((s) => s.front)) + BUS_STOPS.clear;
  const lo = span.from + reachBack;
  const hi = span.to - reachFront;
  const kept = (t: number): number => (lo <= hi ? Math.max(lo, Math.min(hi, t)) : Math.max(0, Math.min(f.length, (span.from + span.to) / 2)));
  const own = kept(along / 8);

  /** The point `o` metres out from the centre line on `side` at `t`. */
  const at = (t: number, side: number, o: number) => {
    const c = f.frame(t);
    return { x: c.x + c.nx * o * side, z: c.z + c.nz * o * side };
  };
  /** Along the road, the middle of what stands on side `s` with the stop at `t`, and half its length. */
  const middle = (s: Side, t: number) => ({ t: t + (s.front - s.back) / 2, half: (s.front + s.back) / 2 });
  const offDrives = (t: number): boolean =>
    sides.every((s) => {
      const m = s.shelter ? middle(s, t) : { t: t - s.back, half: BUS_STOPS.sign.size / 2 };
      const p = at(m.t, s.side, roadside(f.type, s.side).kerb + 1);
      return !mouths.some((list) => inFrontOfDrive(list, p.x, p.z, m.half));
    });
  const offLamps = (t: number): boolean =>
    sides.every((s) => {
      const m = s.shelter ? middle(s, t) : { t: t - s.back, half: BUS_STOPS.sign.size / 2 };
      return !span.lamps.some((l) => l.side === s.side && Math.abs(l.t - m.t) < m.half + BUS_STOPS.fromLamp);
    });
  const tries = [...new Set(SLIDES.map((d) => kept(own + d)))];
  const t = tries.find((v) => offDrives(v) && offLamps(v)) ?? tries.find(offDrives) ?? own;

  const pieces: StopPiece[] = [];
  const pads: number[][] = [];
  const clear: number[] = [];
  for (const s of sides) {
    const { kerb, sidewalk } = roadside(f.type, s.side);
    const lift = sidewalk > 0 ? ROADS.sidewalks.kerbHeight : 0;
    const width = sidewalk > 0 ? sidewalk : BUS_STOPS.shoulder;
    const put = (kind: StopPiece["kind"], along: number, o: number) => {
      const c = f.frame(along);
      const p = at(along, s.side, o);
      pieces.push({ kind, x: p.x, y: heightAt(terrain, p.x, p.z) + lift, z: p.z, angle: Math.atan2(-c.nx * s.side, -c.nz * s.side) });
    };
    // The shelter's back to the lots, leaving the walk between it and the kerb; in the middle of a walk too narrow for both.
    if (s.shelter) put("shelter", t, kerb + Math.max(width / 2, width - S.deep / 2 - BUS_STOPS.backGap));
    const signAt = t + (s.side > 0 ? s.front : -s.back);
    put("sign", signAt, kerb + BUS_STOPS.sign.inset);
    const a = s.shelter ? t - s.back - BUS_STOPS.pad : signAt - BUS_STOPS.pad;
    const b = signAt + BUS_STOPS.pad;
    const corners = [at(a, s.side, kerb), at(b, s.side, kerb), at(b, s.side, kerb + width), at(a, s.side, kerb + width)];
    pads.push(corners.flatMap((p) => [p.x, p.z]));
    const from = at(a, s.side, kerb + width / 2);
    const to = at(b, s.side, kerb + width / 2);
    clear.push(from.x, from.z, to.x, to.z);
  }
  return { seg, t, pieces, pads, clear };
}
