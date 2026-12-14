// M5 review (#652): save and resume against an uninterrupted run on the
// scale city of 50,000, with its economy furnished as the benches have it and
// the daily assignment running in the step. 1,000 ticks straight; again 500,
// save, load, 500 more. Tick 500 falls between an assignment's start (410)
// and its landing (506 to 509), so the save holds a job in flight. Along the
// way the player draws a plan that upgrades a street, reserves its corridor,
// builds it, and draws a second plan, so plans, the reserve and a road change
// stamped mid-job all have state at the save. Both runs must end on the same
// hash. This catches state that did not make it into the snapshot, which the
// replay tests alone miss.

import { beforeAll, expect, it } from "vitest";
import { TIME_BALANCE, deserialize, furnishEconomy, hashState, isPlan, planItems, planName, recountTotals, roadTypeIndex, serialize, step, type SimState } from "../src/index";
import { isSegment, segmentIdLimit } from "../src/roads/network";
import { segmentEnds } from "../src/roads/edit";
import { TRAFFIC_BALANCE } from "../src/traffic/balance";
import { generate } from "./scale-cities";
import { submit } from "./seen-ends";

const RESIDENTS = 50_000;
const STEPS = 1_000;
const DAY = TIME_BALANCE.ticksPerDay;
const START = TRAFFIC_BALANCE.assignment.startTick.value;
const LAND = TRAFFIC_BALANCE.assignment.landAfterTicks.value;
const PARTS = TRAFFIC_BALANCE.assignment.landTicks.value;

let start: Uint8Array;
/** The street the first plan upgrades: the lowest id among the city's streets past the first hundred. */
let street = -1;
beforeAll(() => {
  const city = generate(RESIDENTS);
  furnishEconomy(city.state, RESIDENTS);
  const net = city.state.roads;
  const type = roadTypeIndex("street");
  for (let seg = 100; seg < segmentIdLimit(net) && street < 0; seg++) if (isSegment(net, seg) && net.segType[seg] === type) street = seg;
  start = serialize(city.state);
}, 180_000);

function planNamed(state: SimState, name: string): number {
  for (let id = 0; id < state.plans.planFlags.length; id++) if (isPlan(state.plans, id) && planName(state.plans, id) === name) return id;
  throw new Error(`no plan named ${name}`);
}

/** Step `i`: a command picked from `i` and the state as it stands, then a step. */
function drive(state: SimState, i: number): void {
  const send = (type: string, payload: unknown) => {
    const result = submit(state, { seq: 900_000 + i, playerId: i % 2 ? "p1" : "p2", type, payload });
    if (!result.ok) throw new Error(`${type} at ${i} refused: ${JSON.stringify(result)}`);
  };
  if (i === 120) send("CreatePlan", { name: "Upgrade" });
  if (i === 121) send("AddPlanItems", { plan: planNamed(state, "Upgrade"), items: [{ kind: "upgrade", segment: street, ends: segmentEnds(state.roads, street), seen: "street", type: "avenue" }] });
  if (i === 340) send("SetPlanReserved", { plan: planNamed(state, "Upgrade"), reserved: true });
  // Inside the job that starts on tick 410: the upgrade changes a segment the job routes over.
  if (i === 450) {
    const plan = planNamed(state, "Upgrade");
    send("BuildPlan", { plan, items: planItems(state.plans, plan) });
  }
  if (i === 499) send("CreatePlan", { name: "Second" });
  if (i === 650) send("SetTaxRate", { zone: "commercial", rate: 0.05 });
  step(state);
}

function run(state: SimState, from: number, to: number): SimState {
  for (let i = from; i < to; i++) drive(state, i);
  return state;
}

// Half way, as the review asks; just after the job starts; just after the
// plan builds mid-job; on the first and last land ticks.
const SAVES = [STEPS / 2, 4 * DAY + START + 1, 451, 4 * DAY + START + LAND - PARTS + 1, 4 * DAY + START + LAND];

// The straight run writes a save at each point on its way (#751). `serialize`
// only reads the state, so the saves are those a run stopped there would
// write, and each test runs only the ticks after its save, not the whole
// prefix again.
let straight: SimState;
const saves = new Map<number, Uint8Array>();
beforeAll(() => {
  straight = deserialize(start).state;
  for (let i = 0; i < STEPS; i++) {
    if (SAVES.includes(i)) saves.set(i, serialize(straight));
    drive(straight, i);
  }
}, 300_000);

it("tick 500 is inside an assignment, and the straight run landed one a day and built the plan", () => {
  const job = 4 * DAY + START;
  expect(job).toBeLessThan(STEPS / 2);
  expect(job + LAND - PARTS + 1).toBeGreaterThan(STEPS / 2);
  expect(street).toBeGreaterThanOrEqual(0);
  expect(straight.roads.segType[street]).toBe(roadTypeIndex("avenue"));
  expect(straight.log.filter((e) => e.type === "BuildPlan")).toHaveLength(1);
  expect(straight.traffic.from, "the last assignment landed after tick 900").toBeGreaterThan(9 * DAY);
  let volume = 0;
  for (const v of straight.traffic.volume) volume += v;
  expect(volume, "cars on the roads").toBeGreaterThan(0);
  expect(straight.stats.totals).toEqual(recountTotals(straight));
});

for (const at of SAVES) {
  it(`${at} ticks, save, load, ${STEPS - at} more end on the straight hash`, () => {
    const saved = saves.get(at);
    if (!saved) throw new Error(`no save at ${at}`);
    const resumed = run(deserialize(saved).state, at, STEPS);
    expect(resumed.budget.treasury).toBe(straight.budget.treasury);
    expect(resumed.traffic.volume).toEqual(straight.traffic.volume);
    expect(hashState(resumed)).toBe(hashState(straight));
  }, 300_000);
}
