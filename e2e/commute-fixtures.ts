// The commute town of the statistics walkthrough (#485): on seed 2026 a
// street runs from the north outside connection's stub to a grid of homes,
// and an avenue runs `AVENUE_LENGTH` south from the homes to a grid of
// offices, shops and factories, so every commute drives along it, and the
// freight its plants and factories trade through the connection
// (M5.7-07). Built in Node with commands, grown for a month
// with every bar held full, then run on its own bars to the next month's
// sample on clear roads. The avenue's capacity is then cut, as a city's
// traffic would leave it, for `congestedDays` game days, so the commutes
// along it lengthen and the next monthly sample of the average commute is
// above the one before. It opens paused.

import { ROAD_TYPES, TIME_BALANCE, createState, creditMilestones, isMonthStart, step, submit, type Command, type SimState } from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";

export const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
export const STUB = { x: 5592, z: 200 };
export const GATE = { x: 5592, z: 960 };
const SPACING = 96;
const BLOCKS = 4;
export const AVENUE_LENGTH = 1200;
/** Where the avenue leaves the homes and reaches the workplaces. */
export const AVENUE_NORTH = { x: GATE.x, z: GATE.z + BLOCKS * SPACING };
export const AVENUE_SOUTH = { x: GATE.x, z: AVENUE_NORTH.z + AVENUE_LENGTH };
/** The workplaces' grid, a row of blocks a line: office, commercial and industrial. */
const WORK = ["oico", "icoi", "ocio", "ciic"];
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };

/** The avenue's capacity a lane while it is congested, vehicles an hour. */
export const CUT_CAPACITY = 20;

let seq = 0;
function apply(state: SimState, type: string, payload: unknown): void {
  const c: Command = { seq: ++seq, playerId: "fixture", type, payload };
  const result = submit(state, c);
  if (!result.ok) throw new Error(`${type}: ${result.reason}`);
  for (let i = 0; i < 2000 && state.log.at(-1)?.seq !== c.seq; i++) step(state);
  if (state.log.at(-1)?.seq !== c.seq) throw new Error(`${type} did not apply`);
}

function grid(state: SimState, x: number, z: number): void {
  apply(state, "BuildRoadGrid", { origin: { x, z }, along: { x: x + BLOCKS * SPACING, z }, across: { x, z: z + BLOCKS * SPACING }, depth: SPACING - 12, width: SPACING - 12, type: "street" });
}

function zoneBlock(state: SimState, x: number, z: number, zone: string): void {
  const mid = z + SPACING / 2;
  apply(state, "ZoneCells", { zone, density: 1, rects: [{ from: { x: x + 3, z: mid }, to: { x: x + SPACING - 3, z: mid }, width: SPACING - 6 }] });
}

/** Steps `state` to the first tick of the next month, past the step that takes its sample. */
function toNextSample(state: SimState): void {
  step(state);
  while (!isMonthStart(state.tick)) step(state);
  step(state);
}

/** The avenue's road type, whose capacity the congested days cut. */
function avenueType(): (typeof ROAD_TYPES)[number] {
  const avenue = ROAD_TYPES.find((t) => t.id === "avenue");
  if (!avenue) throw new Error("no avenue");
  return avenue;
}

/** The commute town, as above. `congestedDays` of a cut avenue after the sample on clear roads; at least long enough for the next sample. */
export function commuteTown(congestedDays = 40, cutTo = CUT_CAPACITY): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  state.budget.treasury = 1e9;
  const x = GATE.x - (BLOCKS / 2) * SPACING;
  apply(state, "BuildRoad", { from: STUB, to: GATE, type: "street" });
  grid(state, x, GATE.z);
  apply(state, "BuildRoad", { from: AVENUE_NORTH, to: AVENUE_SOUTH, type: "avenue" });
  grid(state, x, AVENUE_SOUTH.z);
  for (let row = 0; row < BLOCKS; row++) {
    for (let col = 0; col < BLOCKS; col++) {
      zoneBlock(state, x + col * SPACING, GATE.z + row * SPACING, "residential");
      zoneBlock(state, x + col * SPACING, AVENUE_SOUTH.z + row * SPACING, LETTER[WORK[row]?.[col] ?? "o"] ?? "office");
    }
  }
  holdDemand(FULL_DEMAND, () => {
    for (let k = 0; k < 30 * DAY; k++) step(state);
  });
  // A sample on clear roads, then a month and more on a cut avenue.
  toNextSample(state);
  const avenue = avenueType();
  const capacity = avenue.capacityPerLane;
  avenue.capacityPerLane = cutTo;
  try {
    for (let k = 0; k < congestedDays * DAY; k++) step(state);
  } finally {
    avenue.capacityPerLane = capacity;
  }
  apply(state, "SetSpeed", { speed: 0 });
  return state;
}
