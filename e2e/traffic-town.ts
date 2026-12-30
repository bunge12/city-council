// The traffic overlay's town (issue #482), built and grown in Node with the
// sim and handed to the page as a city file. Seed 2026's north outside
// connection, an avenue south from its stub into a district of offices,
// and one avenue on south of that into a district of towers, both 10 by 4
// street blocks zoned at density 3. Grown with every bar held full and the
// daily assignment job on, so every period has been routed many times over.
// Every commute from the towers crosses the one avenue between the two
// districts, which is over capacity in the morning peak, while the back
// streets of the towers' district are nearly empty. Each direction has its
// own figures (#568): the avenue's northbound lanes, toward the offices, fill
// in the morning while its southbound ones stay clear.

import {
  TIME_BALANCE,
  createState,
  creditMilestones,
  isRoadSegment,
  serialize,
  step,
  submit,
  BACKWARD,
  FORWARD,
  trafficCapacity,
  trafficHolds,
  trafficVolume,
  type SimState,
} from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";

export const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
/** Game days the town grows before it is saved: long enough for the link avenue to pass its capacity in the morning peak. */
export const GROWN_DAYS = 210;
const STUB = { x: 5592, z: 200 };
const GATE = { x: 5592, z: 960 };
const SPACING = 96;
const COLS = 10;
const ROWS = 4;
const X0 = GATE.x - (COLS / 2) * SPACING;
/**
 * The gap between the offices' district and the towers'. Past the longest
 * walk from one to the other (M6-07): the nearest zones are more than
 * `longestWalkMetres` / `detourFactor` apart (2000 / 1.3, about 1540 m), so the towers' commutes drive: at
 * 300 m most of them walked, and the avenue between was nearly empty.
 */
export const GAP = 1600;
/** The offices' district's north edge, and the towers' district's, `GAP` south of the offices'. */
export const OFFICES_Z = GATE.z;
export const TOWERS_Z = GATE.z + ROWS * SPACING + GAP;
/** The avenue between the two districts: its ends. */
export const LINK = { from: { x: GATE.x, z: OFFICES_Z + ROWS * SPACING }, to: { x: GATE.x, z: TOWERS_Z } };

let seq = 0;
function send(state: SimState, type: string, payload: unknown): void {
  const result = submit(state, { seq: ++seq, playerId: "fixture", type, payload });
  if (!result.ok) throw new Error(`${type} refused: ${result.reason}`);
  step(state);
  while (state.pending.length > 0) step(state);
}

function grid(state: SimState, z0: number): void {
  send(state, "BuildRoadGrid", {
    origin: { x: X0, z: z0 },
    along: { x: X0 + COLS * SPACING, z: z0 },
    across: { x: X0, z: z0 + ROWS * SPACING },
    depth: SPACING - 12,
    width: SPACING - 12,
    type: "street",
  });
}

function zone(state: SimState, z0: number, kind: string): void {
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const bx = X0 + col * SPACING;
      const mid = z0 + row * SPACING + SPACING / 2;
      send(state, "ZoneCells", { zone: kind, density: 3, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] });
    }
  }
}

/** The live road segment whose middle is nearest (x, z). */
export function segmentNear(state: SimState, x: number, z: number): number {
  const r = state.roads;
  let best = -1;
  let bestD = Infinity;
  for (let seg = 0; seg < r.segFlags.length; seg++) {
    if (!isRoadSegment(r, seg)) continue;
    const a = r.segA[seg] ?? 0;
    const b = r.segB[seg] ?? 0;
    const d = Math.hypot(((r.nodeX[a] ?? 0) + (r.nodeX[b] ?? 0)) / 2 - x, ((r.nodeZ[a] ?? 0) + (r.nodeZ[b] ?? 0)) / 2 - z);
    if (d < bestD) {
      best = seg;
      bestD = d;
    }
  }
  return best;
}

/** Segment `seg`'s middle. */
export function middleOf(state: SimState, seg: number): { x: number; z: number } {
  const r = state.roads;
  const a = r.segA[seg] ?? 0;
  const b = r.segB[seg] ?? 0;
  return { x: ((r.nodeX[a] ?? 0) + (r.nodeX[b] ?? 0)) / 2, z: ((r.nodeZ[a] ?? 0) + (r.nodeZ[b] ?? 0)) / 2 };
}

/**
 * Volume over capacity of segment `seg` in `period`, or null without
 * figures: in direction `dir`, or without it in the fuller of the two, as
 * the readout gives it (#568).
 */
export function ratioOf(state: SimState, seg: number, period: number, dir?: number): number | null {
  if (!trafficHolds(state.traffic, seg)) return null;
  const of = (d: number) => {
    const c = trafficCapacity(state.roads, seg, period, d);
    return c > 0 ? trafficVolume(state, seg, period, d) / c : 0;
  };
  return dir === undefined ? Math.max(of(FORWARD), of(BACKWARD)) : of(dir);
}

/** The direction of segment `seg` that drives it north, toward lower z: A to B where B is the northern end. */
export function northboundOf(state: SimState, seg: number): number {
  const r = state.roads;
  return (r.nodeZ[r.segB[seg] ?? 0] ?? 0) < (r.nodeZ[r.segA[seg] ?? 0] ?? 0) ? FORWARD : BACKWARD;
}


/** A fixture's money, not a player's: two districts of towers and offices are dear, and the test is about traffic. */
function fund(state: SimState): void {
  state.budget = { ...state.budget, treasury: Math.max(state.budget.treasury, 1e9) };
}

/** The town, grown, with its funds topped up so growth never waits for money. */
export function trafficTown(): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  fund(state);
  send(state, "BuildRoad", { from: STUB, to: GATE, type: "avenue" });
  grid(state, OFFICES_Z);
  grid(state, TOWERS_Z);
  // In pieces of 400 m, about as long as the whole avenue was before M6-07: a queue builds back from the head of
  // its piece and fills the one the specs read, and every travel zone it crosses has a node to measure from.
  for (let z = LINK.from.z; z < LINK.to.z; z += 400) send(state, "BuildRoad", { from: { x: LINK.from.x, z }, to: { x: LINK.from.x, z: Math.min(z + 400, LINK.to.z) }, type: "avenue" });
  zone(state, OFFICES_Z, "office");
  zone(state, TOWERS_Z, "residential");
  holdDemand(FULL_DEMAND, () => {
    for (let d = 0; d < GROWN_DAYS; d++) {
      fund(state);
      for (let k = 0; k < DAY; k++) step(state);
    }
  });
  return state;
}

/** Volume over capacity that the quiet street has at least, in the direction the spec reads, in the morning and the evening peak. */
const MIN_RATIO = 0.002;

/**
 * The town as a city file, and the segments the test reads: the link
 * avenue, and the quietest street in the towers' district with figures in
 * both peaks, and the direction it has them in.
 */
export function trafficTownFile(): { bytes: Buffer; state: SimState; avenue: number; street: number; streetDir: number } {
  const state = trafficTown();
  // Of the avenue's pieces, the one over capacity the most in the morning, the lower id on a tie: the client fills
  // the queues in view in that order (`fillQueues`), so the piece a spec looks at gets its whole queue first.
  let avenue = segmentNear(state, (LINK.from.x + LINK.to.x) / 2, (LINK.from.z + LINK.to.z) / 2);
  let fullest = ratioOf(state, avenue, 0) ?? 0;
  for (let seg = 0; seg < state.roads.segFlags.length; seg++) {
    if (!isRoadSegment(state.roads, seg)) continue;
    const m = middleOf(state, seg);
    if (Math.abs(m.x - LINK.from.x) > 1 || m.z < LINK.from.z || m.z > LINK.to.z) continue;
    const load = ratioOf(state, seg, 0) ?? 0;
    if (load > fullest || (load === fullest && seg < avenue)) {
      avenue = seg;
      fullest = load;
    }
  }
  let street = -1;
  let streetDir = FORWARD;
  let quietest = Infinity;
  const r = state.roads;
  for (let seg = 0; seg < r.segFlags.length; seg++) {
    if (!isRoadSegment(r, seg) || seg === avenue) continue;
    const m = middleOf(state, seg);
    // A street inside the towers' district, away from its edges, so it is on screen with the avenue.
    if (m.z < TOWERS_Z + SPACING || m.z > TOWERS_Z + (ROWS - 1) * SPACING || Math.abs(m.x - GATE.x) > 3 * SPACING) continue;
    // Some cars in one direction in both peaks, so that side is drawn on the scale and not in its own colour: enough that the day the spec runs in the page cannot blend them away (#569).
    const dir = [FORWARD, BACKWARD].find((d) => (ratioOf(state, seg, 0, d) ?? 0) >= MIN_RATIO && (ratioOf(state, seg, 2, d) ?? 0) >= MIN_RATIO);
    if (dir === undefined) continue;
    // Quietest both ways.
    const most = Math.max(ratioOf(state, seg, 0) ?? 0, ratioOf(state, seg, 2) ?? 0);
    if (most < quietest) {
      quietest = most;
      street = seg;
      streetDir = dir;
    }
  }
  return { bytes: Buffer.from(serialize(state)), state, avenue, street, streetDir };
}
