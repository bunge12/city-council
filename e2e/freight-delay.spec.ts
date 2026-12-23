import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { ROAD_TYPES, TIME_BALANCE, TRAFFIC_BALANCE, cityFreightDelay, createState, creditMilestones, generateTerrain, heightAt, step, submit, type Command, type SimState } from "../packages/sim/src/index";
import { FULL_DEMAND, holdDemand } from "../packages/sim/test/demand-helper";
import { frames, openCity, settle } from "./helpers";

// M5-16 (#480): freight stuck in traffic lowers the industrial and
// commercial bars, and their tooltips say so. The assignment town of the
// sim's tests (packages/sim/test/assignment-quarter.ts): on seed 2026 an
// avenue runs 760 m south from the north outside connection's stub to a
// quarter of 4 by 4 street blocks of homes, shops, offices and factories,
// grown for a month with every bar held full. The town is small, so the
// avenue's capacity is cut, while it is built in Node, to what a city's
// traffic would leave its freight: the factories' freight to the
// connection crawls along it. Its plants and factories would come near to
// supplying its shops and each other, and send little over the avenue
// (M5.7-07), so while it is built they make three times what the chain
// gives a job, and export the rest. It then runs three game weeks on its
// own bars, so they read the delay, and opens paused.

const SEED = 2026;
const DAY = TIME_BALANCE.ticksPerDay;
const SCREENSHOTS = join("test-results", "freight-delay");
const STUB = { x: 5592, z: 200 };
const GATE = { x: 5592, z: 960 };
const SPACING = 96;
const QUARTER = ["rcri", "rorr", "rrcr", "orri"];
const LETTER: Readonly<Record<string, string>> = { r: "residential", c: "commercial", o: "office", i: "industrial" };

type Vec3 = readonly [number, number, number];
declare const window: { cityCouncil: { camera: Promise<{ rig: { setPose(position: Vec3, target: Vec3): void } }> } };

let seq = 0;
function apply(state: SimState, type: string, payload: unknown): void {
  const c: Command = { seq: ++seq, playerId: "fixture", type, payload };
  const result = submit(state, c);
  if (!result.ok) throw new Error(`${type}: ${result.reason}`);
  for (let i = 0; i < 2000 && state.log.at(-1)?.seq !== c.seq; i++) step(state);
  if (state.log.at(-1)?.seq !== c.seq) throw new Error(`${type} did not apply`);
}

function buildCity(): SimState {
  const state = createState(SEED);
  creditMilestones(state);
  state.budget.treasury = 1e9;
  apply(state, "BuildRoad", { from: STUB, to: GATE, type: "avenue" });
  const x = GATE.x - 2 * SPACING;
  const z = GATE.z;
  apply(state, "BuildRoadGrid", { origin: { x, z }, along: { x: x + 4 * SPACING, z }, across: { x, z: z + 4 * SPACING }, depth: SPACING - 12, width: SPACING - 12, type: "street" });
  QUARTER.forEach((line, row) =>
    [...line].forEach((letter, col) => {
      const bx = x + col * SPACING;
      const mid = z + row * SPACING + SPACING / 2;
      apply(state, "ZoneCells", { zone: LETTER[letter], density: 1, rects: [{ from: { x: bx + 3, z: mid }, to: { x: bx + SPACING - 3, z: mid }, width: SPACING - 6 }] });
    }),
  );
  const avenue = ROAD_TYPES.find((t) => t.id === "avenue");
  if (!avenue) throw new Error("no avenue");
  const capacity = avenue.capacityPerLane;
  avenue.capacityPerLane = 0.1;
  const rates = TRAFFIC_BALANCE.chain.perJob.values;
  const made = { plantMakes: rates.plantMakes, factoryMakes: rates.factoryMakes };
  rates.plantMakes = 3 * made.plantMakes;
  rates.factoryMakes = 3 * made.factoryMakes;
  try {
    holdDemand(FULL_DEMAND, () => {
      for (let k = 0; k < 30 * DAY; k++) step(state);
    });
    for (let k = 0; k < 21 * DAY; k++) step(state);
  } finally {
    avenue.capacityPerLane = capacity;
    Object.assign(rates, made);
  }
  apply(state, "SetSpeed", { speed: 0 });
  return state;
}

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  await settle(page, { timeout: 60_000 });
  mkdirSync(SCREENSHOTS, { recursive: true });
  const body = await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
  await info.attach(name, { body, contentType: "image/png" });
}

/** The part a bar's tooltip gives freight stuck in traffic, a signed whole number. */
async function freightInTip(page: Page, bar: string, words: string): Promise<number> {
  await page.locator(`#demand-${bar}`).hover();
  const tip = page.locator(`#demand-${bar} [role=tooltip]`);
  await expect(tip).toContainText(words);
  const m = new RegExp(`${words} ([+-]\\d+)`).exec((await tip.textContent()) ?? "");
  if (!m) throw new Error(`no freight part in the ${bar} bar's tooltip`);
  return Number(m[1]);
}

test.use({ viewport: { width: 1280, height: 800 } });

test("the industrial and commercial bars say freight stuck in traffic holds them down", async ({ page }, info) => {
  test.setTimeout(240_000);
  const city = buildCity();
  const delay = cityFreightDelay(city.traffic);
  expect(delay).toBeGreaterThan(1.1);
  const parts = { industrial: Math.round(city.demand.industrial.parts["freightDelay"] ?? 0), commercial: Math.round(city.demand.commercial.parts["freightDelay"] ?? 0) };
  expect(parts.industrial).toBeLessThan(0);
  expect(parts.commercial).toBeLessThan(0);
  await openCity(page, city, { query: "webgl", name: "freight delay" });
  const g = heightAt(generateTerrain(SEED), GATE.x, GATE.z);
  await page.evaluate(async ([p, t]) => (await window.cityCouncil.camera).rig.setPose(p, t), [
    [GATE.x - 300, g + 700, GATE.z + 700],
    [GATE.x, g, GATE.z - 100],
  ] as const);
  await frames(page);

  // The tooltips read the parts the city was saved with: it opens paused.
  expect(await freightInTip(page, "industrial", "Freight stuck in traffic")).toBe(parts.industrial);
  await shot(page, info, "1-industrial-bar");
  expect(await freightInTip(page, "commercial", "Deliveries stuck in traffic")).toBe(parts.commercial);
  await shot(page, info, "2-commercial-bar");
  await info.attach("freight", { body: JSON.stringify({ cityFreightDelay: delay, parts }), contentType: "application/json" });
});
